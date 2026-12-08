(() => {
  'use strict';

  // Render-only distance culling for wilderness geometry that the vegetation
  // corridor culler does not own. Called AFTER prop batching, before any world
  // colour/depth/outline pass; gameplay visibility is restored in finally.
  if (window.WildernessDistanceCull) return;

  const DEFAULT_DISTANCE_TILES = 112; // Objects outside this distance from both player and camera may be hidden.
  const HYSTERESIS_TILES = 12; // A previously hidden mesh reappears this many tiles before the hide threshold.
  const RESCAN_MS = 750; // Fallback cadence when no chunk-residency version is available.
  const RESCAN_MIN_MS = 250; // With a residency version, a chunk load/unload rescans at most this often.
  const RESCAN_IDLE_MS = 5000; // Safety net for non-chunk scenery attached without a residency change; missing one only means it is not culled.
  const VEGETATION_NAME = /(?:^|[_\s-])(tree|trees|grass|shrub|bush|berry|berries|reagent|herb|foliage|plant|vine|leaf|leaves|weed|moss)(?:[_\s-]|$)/i;
  const ACTOR_NAME = /^(npc[_-]|player(?:[_-]|$)|animal[_-]|creature[_-]|hostile[_-]|companion[_-]|mount[_-]|portrait[_-]|shoulder[_-]|held[_-])/i;
  const WORLD_NAME = /(?:^|[_\s-])(mesa|cliff|ruin|terrain|rock|floor|campfire|crate|tent|totem)(?:[_\s-]|$)/i;
  const EFFECT_NAME = /(?:^|[_\s-])(water|river|rain|sky|cloud|fog|mist|weather|particle|effect|vfx)(?:[_\s-]|$)/i;
  const EXCLUDED_BATCH_KINDS = new Set(['berry', 'reagent']); // Those batches belong to the existing vegetation system.
  const records = new WeakMap(); // Per-scene candidate lists, never retained across a disposed scene's lifetime.
  const worldBoxes = new WeakMap(); // Last known local geometry and world-matrix bounds for static candidate meshes.
  let instanceSphere = null; // Reused target for the existing authoritative InstancedMeshBounds registry.
  let hiddenHistory = new WeakMap(); // Per-mesh hysteresis, independent of logical Object3D.visible.
  let enabled = true; // Mobile A/B setting through setEnabled; defaults on in outdoor wilderness.
  let distanceTiles = DEFAULT_DISTANCE_TILES; // Editable threshold via setDistanceTiles for device-specific comparisons.
  let predictive = false, shadow = false; // Independent session-only opt-in; legacy remains the default.
  let prediction = null; // Only the active scene/camera owns certificates and travel counters.
  let predictiveFault = null; // Sticky diagnostic for a failed shadow/owner proof; explicit re-enable clears it.
  const GROUP_SIZE = 16, MAX_TRAVEL = 1e6; // Bounded revalidation groups and numerical rebase.
  let activeRestore = null; // Recovery if the previous render scope was interrupted.
  const stats = {
    frames: 0, scans: 0, candidates: 0, tested: 0, hidden: 0,
    hiddenChunk: 0, hiddenBatch: 0, hiddenScenery: 0, hiddenInstanced: 0,
    skippedUnknownBounds: 0, scanMs: 0, enabled: true, distanceTiles,
  }; // Counts render-suppressed meshes, NOT verified GPU draw-call savings.

  const measured = {
    profiledFrames: 0, candidates: 0, ancestorRejected: 0, unknownBounds: 0,
    scans: 0, scanMs: 0, ancestorMs: 0, boundsMs: 0, distanceMs: 0, decisionMs: 0,
    hideMs: 0, restoreMs: 0, hideWrites: 0, restoreWrites: 0, staticCandidates: 0,
    fallbackCandidates: 0, hiddenSamples: 0, hiddenMarginTiles: 0, visibleSamples: 0,
    visibleMarginTiles: 0, groupSamples: 0, groupTravelBudgetTiles: 0,
    playerBudgetSamples: 0, playerBudgetTiles: 0, cameraBudgetSamples: 0, cameraBudgetTiles: 0,
    predictiveGroupChecks: 0, predictiveGroupHits: 0, predictiveExpiredGroups: 0,
    predictiveSkipped: 0, predictiveFallbackCandidates: 0, predictiveInvalidations: 0,
    predictiveShadowChecks: 0, predictiveMismatches: 0, predictiveScheduleMs: 0, predictiveCertificateMs: 0,
    predictivePlanErrors: 0, predictiveShadowExpiredGroups: 0,
  };
  let measureRestore = false;

  function prohibited(node) {
    const d = node.userData || {};
    const name = String(node.name || '');
    return d.hobunjiNeverDistanceCull === true
      || d.hobunjiDistanceCullNever === true
      || d.isBillboard === true
      || d.waterSurfaceRole != null
      || d.isCharacter === true
      || d.isActor === true
      || d.hobunjiHeldObjectPlane === true
      || d.hobunjiShoulderRest != null
      || VEGETATION_NAME.test(name) || ACTOR_NAME.test(name) || EFFECT_NAME.test(name)
      || d.vegetation === true || d.isVegetation === true
      || d.hobunjiZonePropKind === 'berry' || d.hobunjiZonePropKind === 'reagent';
  }

  function meshEligible(mesh, ownedByChunk, taggedWorld) {
    if (!ownedByChunk && !taggedWorld && mesh.userData?.hobunjiInstanceBounds !== true) return false;
    if (!mesh.isMesh || mesh.isSkinnedMesh) return false;
    // TerrainRenderChunks splits direct scene-level sources in its first
    // renderer.render() wrapper. Hiding one before that split would copy
    // visible=false into every new child permanently; cull the finished
    // terrainRenderChunk children instead, after the next candidate scan.
    if (mesh.userData?.terrainRenderChunkSource === true) return false;
    if (mesh.parent?.isScene && mesh.userData?.terrainRenderChunk !== true
      && (mesh.userData?.terrainRenderChunkEligible === true
        || mesh.userData?.hobunjiTerrainEdgeIdColor != null)) return false;
    // An InstancedMesh's base geometry box is NOT the bounds of its instances.
    if (mesh.isInstancedMesh) return mesh.userData?.hobunjiInstanceBounds === true
      && !!window.InstancedMeshBounds?.worldSphere && !!window.THREE?.Sphere;
    if (mesh.frustumCulled === false || !mesh.geometry?.attributes?.position) return false;
    if (mesh.userData?.hobunjiZonePropBatchHolder) return false;
    const originalBeforeRender = window.THREE?.Object3D?.prototype?.onBeforeRender;
    // _markTerrainEdgeId installs a render hook on world floors; the
    // TerrainRenderChunks splitter copies it to every spatial bucket.
    // Its only purpose is setting the edge-ID color when that bucket DRAWs,
    // so omitting a distant draw needs no hook. Other custom hooks remain
    // excluded because they may change geometry/matrices or game state.
    const knownTerrainEdgeHook = mesh.userData?.terrainRenderChunk === true
      && mesh.userData?.hobunjiTerrainEdgeIdColor != null;
    if (typeof mesh.onBeforeRender === 'function' && mesh.onBeforeRender !== originalBeforeRender
      && !knownTerrainEdgeHook) return false;
    return true;
  }

  function scan(scene, now) {
    const start = now;
    const candidates = []; // Derived from authoritative wilderness chunk/prop owners, never from scene-wide arbitrary actors.
    // Parallel stacks avoid allocating one record per scene node on every scan.
    const nodeStack = [scene], chunkStack = [false];
    while (nodeStack.length) {
      const node = nodeStack.pop(), chunk = chunkStack.pop(), excluded = false;
      const data = node.userData || {};
      const isChunk = chunk || data.wildernessChunk === true;
      const isBatch = data.hobunjiZonePropBatch === true && !EXCLUDED_BATCH_KINDS.has(data.hobunjiZonePropKind);
      const taggedWorld = isBatch || data.terrainRenderChunk === true
        || data.hobunjiInstanceBounds === true
        || data.hobunjiWildernessDistanceCull === true
        || (!isChunk && WORLD_NAME.test(String(node.name || '')));
      // Scene/chunk/source names often contain map IDs such as "Cloud Forest"
      // or "River". They are structural wilderness owners, not effect/plant
      // subtrees; only explicit no-cull flags may prune their descendants.
      const isStructuralOwner = node === scene || data.wildernessChunk === true
        || data.terrainRenderChunkSource === true;
      const skip = excluded || data.hobunjiNeverDistanceCull === true
        || data.hobunjiDistanceCullNever === true
        || (!isStructuralOwner && prohibited(node));
      if (skip) continue; // Prune complete tree/actor/weather subtrees instead of walking their many meshes on every scan.
      if (meshEligible(node, isChunk, taggedWorld)) {
        candidates.push({ mesh: node, kind: isBatch ? 'batch' : isChunk ? 'chunk' : 'scenery' });
      }
      const kids = node.children;
      if (kids) for (let i = 0; i < kids.length; i++) { nodeStack.push(kids[i]); chunkStack.push(isChunk); }
    }
    stats.scans++;
    stats.scanMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : now) - start);
    records.set(scene, { candidates, lastScanAt: now, version: residencyVersion(),
      batchVersion: Number(scene.userData?.hobunjiZonePropBatchRevision || 0) });
    return candidates;
  }

  function boundsFor(mesh) {
    const geometry = mesh.geometry;
    const matrix = mesh.matrixWorld?.elements;
    const position = geometry?.attributes?.position;
    if (!matrix || matrix.length !== 16 || !position) return null;
    let record = worldBoxes.get(mesh);
    const version = Number(position.version) || 0;
    const changedGeometry = !record || record.geometry !== geometry || record.version !== version;
    // TerrainRenderChunks deliberately assigns each draw-range a tight bucket
    // box. Their position attributes span the entire shared source buffer:
    // computeBoundingBox() reads ALL vertices and would inflate every bucket
    // back to whole-zone bounds, making distant terrain impossible to cull.
    const preserveSpatialBucket = mesh.userData?.terrainRenderChunk === true
      && !!geometry.boundingBox && !record;
    if (changedGeometry && !preserveSpatialBucket && typeof geometry.computeBoundingBox === 'function') {
      // A later buffer version change invalidates even a spatial bucket's
      // authored bounds; fall back to the full conservative box until rebuilt.
      geometry.computeBoundingBox();
    }
    if (!geometry.boundingBox || geometry.boundingBox.isEmpty?.()) return null;
    if (!record) {
      const Box3 = window.THREE?.Box3;
      if (!Box3) return null;
      record = { geometry: null, version: -1, matrix: new Float64Array(16), box: new Box3() };
      worldBoxes.set(mesh, record);
    }
    let moved = changedGeometry;
    if (!moved) for (let i = 0; i < 16; i++) if (record.matrix[i] !== matrix[i]) { moved = true; break; }
    if (moved) {
      record.box.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      record.matrix.set(matrix);
      record.geometry = geometry;
      record.version = version;
    }
    return record.box;
  }

  function instancedBoundsFor(mesh) {
    if (!instanceSphere) instanceSphere = new window.THREE.Sphere();
    return window.InstancedMeshBounds?.worldSphere?.(mesh, instanceSphere) || null;
  }

  function nearestInstancedXZ(sphere, x, z) {
    // Sphere union is conservative for every instance, including rotated bricks.
    return Math.max(0, Math.hypot(sphere.center.x - x, sphere.center.z - z) - sphere.radius);
  }

  function actuallyVisibleInScene(mesh, scene) {
    // Another render system may have hidden a parent; such meshes cost no draw calls.
    for (let node = mesh; node; node = node.parent) {
      if (node.visible === false) return false;
      if (node === scene) return true;
    }
    return false;
  }

  function nearestXZ(box, x, z) {
    const dx = Math.max(box.min.x - x, 0, x - box.max.x);
    const dz = Math.max(box.min.z - z, 0, z - box.max.z);
    return Math.hypot(dx, dz);
  }

  function residencyVersion() {
    const v = window.WildernessChunks?.residencyVersion?.(); // Bumped by WildernessChunks on every chunk load/unload.
    return Number.isFinite(v) ? v : null;
  }

  function needsRescan(record, now, scene) {
    if (!record) return true;
    // Prop batching ran earlier in this very frame: replacement meshes must not wait for the idle-rescan timer.
    if (record.batchVersion !== Number(scene.userData?.hobunjiZonePropBatchRevision || 0)) return true;
    const age = now - record.lastScanAt;
    const version = residencyVersion();
    if (version === null) return age >= RESCAN_MS;
    return (version !== record.version && age >= RESCAN_MIN_MS) || age >= RESCAN_IDLE_MS;
  }

  const frameChanged = []; // Reused every frame; emptied by release().
  function release() {
    const start = measureRestore ? performance.now() : 0;
    for (let i = 0; i < frameChanged.length; i++) frameChanged[i].visible = true;
    if (measureRestore) {
      measured.restoreMs += performance.now() - start;
      measured.restoreWrites += frameChanged.length;
      measureRestore = false;
    }
    frameChanged.length = 0;
    activeRestore = null;
  } // Restores exactly the render-only changes in the caller's finally.

  function restore() {
    const closure = activeRestore;
    if (closure) closure();
  }

  function invalidatePrediction() {
    if (prediction) measured.predictiveInvalidations++;
    prediction = null;
  }

  function faultPrediction(reason) {
    invalidatePrediction();
    predictive = shadow = false;
    predictiveFault = reason;
    try { window.__farmLog?.('Predictive distance disabled: ' + reason, 'warn', 'performance'); } catch (_) {}
  }

  // Actual cumulative XZ travel, rounded outward. No speed, direction or
  // frame-rate assumption; nonfinite/large values reset the certificate.
  function travelStep(x, z, oldX, oldZ) {
    const d = Math.hypot(x - oldX, z - oldZ);
    return d === 0 ? 0 : d + 1e-10 * Math.max(1, Math.abs(x), Math.abs(z), Math.abs(oldX), Math.abs(oldZ), d);
  }

  function predictivePlan(scene, camera, candidates, px, pz, cx, cz) {
    const owner = window.ZonePropRenderBatches?.predictiveCohort?.(scene);
    const residency = residencyVersion();
    const epoch = owner?.predictiveEpoch;
    if (!owner || !Number.isFinite(epoch) || !Number.isFinite(residency)
      || Math.max(Math.abs(px), Math.abs(pz), Math.abs(cx), Math.abs(cz)) > 1e9) {
      invalidatePrediction();
      return null;
    }
    const revision = Number(scene.userData?.hobunjiZonePropBatchRevision || 0);
    let state = prediction;
    if (state && (state.scene !== scene || state.camera !== camera || state.candidates !== candidates
      || state.owner !== owner || state.epoch !== epoch || state.residency !== residency || state.revision !== revision)) {
      invalidatePrediction(); state = null;
    }
    if (state) {
      const p = travelStep(px, pz, state.px, state.pz), c = travelStep(cx, cz, state.cx, state.cz);
      // Large discontinuities reset every group. Smaller snaps are still
      // conservatively covered by measured travel.
      if (!Number.isFinite(p + c) || p >= HYSTERESIS_TILES || c >= HYSTERESIS_TILES
        || state.playerTravel + p >= MAX_TRAVEL || state.cameraTravel + c >= MAX_TRAVEL) {
        invalidatePrediction(); state = null;
      } else {
        state.playerTravel += p; state.cameraTravel += c;
        state.px = px; state.pz = pz; state.cx = cx; state.cz = cz;
      }
    }
    if (!state) {
      state = { scene, camera, candidates, owner, epoch, residency, revision, px, pz, cx, cz,
        playerTravel: 0, cameraTravel: 0, fallbackCount: 0, steps: [] };
      // Build contiguous runs in the ORIGINAL scan order. Even independent
      // leaves cannot be reordered across a throwing fallback: the legacy
      // evaluator writes hysteresis history before each possible exception.
      // No candidate-by-candidate expiry scan is done in a stable frame.
      let step = null;
      for (const candidate of candidates) {
        const mesh = candidate.mesh;
        const fallback = candidate.kind !== 'batch' || mesh.parent !== owner.holder || !owner.predictiveMembers.has(mesh)
          || mesh.isInstancedMesh === true || (mesh.children?.length || 0) > 0;
        if (fallback) state.fallbackCount++;
        if (!step || step.fallback !== fallback || (!fallback && step.members.length >= GROUP_SIZE)) {
          step = fallback ? { fallback: true, members: [] }
            : { fallback: false, members: [], hidden: [], playerExpiry: -Infinity, cameraExpiry: -Infinity };
          state.steps.push(step);
        }
        step.members.push(candidate);
      }
      prediction = state;
    }
    return state;
  }

  function addCertificate(group, plan, bounds, playerDistance, cameraDistance, hide) {
    // The NEXT legacy evaluation uses the newly written history. Distance
    // to fixed bounds is 1-Lipschitz; hidden needs both outside witnesses,
    // visible needs only the stronger inside witness.
    const scale = Math.max(1, distanceTiles, Math.abs(plan.px), Math.abs(plan.pz), Math.abs(plan.cx), Math.abs(plan.cz),
      Math.abs(bounds.min.x), Math.abs(bounds.min.z), Math.abs(bounds.max.x), Math.abs(bounds.max.z),
      playerDistance, cameraDistance);
    const guard = 1e-7 * scale; // Conservative numerical allowance including absolute counter addition.
    if (!Number.isFinite(scale) || scale > 1e9) {
      group.playerExpiry = group.cameraExpiry = -Infinity; return;
    }
    if (hide) {
      const limit = distanceTiles - HYSTERESIS_TILES;
      group.playerExpiry = Math.min(group.playerExpiry, plan.playerTravel + playerDistance - limit - guard);
      group.cameraExpiry = Math.min(group.cameraExpiry, plan.cameraTravel + cameraDistance - limit - guard);
    } else if (playerDistance <= cameraDistance) {
      group.playerExpiry = Math.min(group.playerExpiry, plan.playerTravel + distanceTiles - playerDistance - guard);
    } else {
      group.cameraExpiry = Math.min(group.cameraExpiry, plan.cameraTravel + distanceTiles - cameraDistance - guard);
    }
  }

  function suspendForRender(scene, camera, playerPosition, { isZone = false } = {}) {
    if (activeRestore) invalidatePrediction(); // Interrupted or overlapping scopes must never reuse proof.
    restore(); // A renderer exception cannot leave visual objects hidden for gameplay.
    stats.hidden = stats.hiddenChunk = stats.hiddenBatch = stats.hiddenScenery = stats.hiddenInstanced = 0;
    stats.tested = stats.skippedUnknownBounds = 0;
    stats.candidates = 0;
    stats.predictiveSkipped = stats.predictiveGroups = stats.predictiveFallback = 0;
    if (!isZone && scene?.isScene) records.delete(scene); // Do not retain unloaded chunk meshes while outside the zone.
    if (!enabled || !isZone || !scene?.isScene || !camera?.isCamera
      || !Number.isFinite(playerPosition?.x) || !Number.isFinite(playerPosition?.z)) { invalidatePrediction(); return null; }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const profile = window.ProbePerformanceCapture?.active || window.PerfProfiler?.isEnabled?.();
    let candidates, cameraX, cameraZ; // Scan and camera sampling must fail open before any earlier culler can leak visibility.
    try {
      const record = records.get(scene);
      candidates = needsRescan(record, now, scene) ? scan(scene, now) : record.candidates;
      if (profile && candidates !== record?.candidates) { measured.scans++; measured.scanMs += stats.scanMs; }
      stats.frames++;
      stats.candidates = candidates.length;
      camera.updateMatrixWorld?.(true); // The view may be a cutscene camera unrelated to the player's tile.
      const elements = camera.matrixWorld?.elements;
      cameraX = elements?.[12] ?? camera.position?.x;
      cameraZ = elements?.[14] ?? camera.position?.z;
    } catch (error) {
      invalidatePrediction();
      window.__farmLog?.('Wilderness distance cull scan failed open: ' + String(error), 'warn', 'performance');
      return null;
    }
    if (!Number.isFinite(cameraX) || !Number.isFinite(cameraZ)) { invalidatePrediction(); return null; }
    const changed = frameChanged; // Only logical-true meshes; never unhide something another system intentionally hid.
    if (profile) { measured.profiledFrames++; measured.candidates += candidates.length; }
    const budgets = profile ? new Map() : null;
    measureRestore = !!profile;
    function applyHidden(candidate) {
      const { mesh, kind } = candidate;
      if (mesh.visible === false) return; // Never restore another owner's pre-existing hidden flag.
      const start = profile ? performance.now() : 0;
      mesh.visible = false;
      changed.push(mesh);
      if (profile) { measured.hideMs += performance.now() - start; measured.hideWrites++; }
      stats.hidden++;
      if (mesh.isInstancedMesh === true) stats.hiddenInstanced++;
      if (kind === 'batch') stats.hiddenBatch++;
      else if (kind === 'chunk') stats.hiddenChunk++;
      else stats.hiddenScenery++;
    }

    function evaluate(candidate, group, plan, compare) {
        const { mesh, kind } = candidate;
        const expected = compare ? hiddenHistory.get(mesh) : undefined;
        if (compare) measured.predictiveShadowChecks++;
        let start = profile ? performance.now() : 0;
        const visible = actuallyVisibleInScene(mesh, scene);
        if (profile) measured.ancestorMs += performance.now() - start;
        if (!visible) {
          if (profile) measured.ancestorRejected++;
          if (group) group.playerExpiry = group.cameraExpiry = -Infinity;
          if (compare) measured.predictiveMismatches++;
          return;
        }
        if (profile) start = performance.now();
        const isInstance = mesh.isInstancedMesh === true;
        const bounds = isInstance ? instancedBoundsFor(mesh) : boundsFor(mesh);
        if (profile) measured.boundsMs += performance.now() - start;
        if (!bounds) {
          stats.skippedUnknownBounds++; if (profile) measured.unknownBounds++;
          if (group) group.playerExpiry = group.cameraExpiry = -Infinity;
          if (compare) measured.predictiveMismatches++;
          return;
        }
        stats.tested++;
        const distance = isInstance ? nearestInstancedXZ : nearestXZ;
        if (profile) start = performance.now();
        const playerDistance = distance(bounds, playerPosition.x, playerPosition.z);
        const cameraDistance = distance(bounds, cameraX, cameraZ);
        if (profile) { measured.distanceMs += performance.now() - start; start = performance.now(); }
        const limit = distanceTiles - (hiddenHistory.get(mesh) ? HYSTERESIS_TILES : 0);
        const hide = playerDistance > limit && cameraDistance > limit;
        hiddenHistory.set(mesh, hide);
        if (compare) {
          if (expected !== hide) measured.predictiveMismatches++;
        }
        if (profile) {
          measured.decisionMs += performance.now() - start;
          // Next evaluation uses the threshold selected by the new history.
          const nearest = Math.min(playerDistance, cameraDistance);
          const margin = hide ? nearest - (distanceTiles - HYSTERESIS_TILES) : distanceTiles - nearest;
          if (hide) { measured.hiddenSamples++; measured.hiddenMarginTiles += margin; }
          else { measured.visibleSamples++; measured.visibleMarginTiles += margin; }
          // Producer-tagged, fixed local transform is a prospective cohort only.
          if (!isInstance && mesh.matrixAutoUpdate === false &&
              (kind === 'batch' || mesh.userData?.terrainRenderChunk === true)) {
            measured.staticCandidates++;
            let group = budgets.get(mesh.parent);
            if (!group) { group = { player: Infinity, camera: Infinity }; budgets.set(mesh.parent, group); }
            if (hide) {
              group.player = Math.min(group.player, playerDistance - distanceTiles + HYSTERESIS_TILES);
              group.camera = Math.min(group.camera, cameraDistance - distanceTiles + HYSTERESIS_TILES);
            } else if (playerDistance <= cameraDistance) group.player = Math.min(group.player, margin);
            else group.camera = Math.min(group.camera, margin);
          } else measured.fallbackCandidates++;
        }
        if (group) {
          const start = profile ? performance.now() : 0;
          addCertificate(group, plan, bounds, playerDistance, cameraDistance, hide);
          if (hide) group.hidden.push(candidate);
          if (profile) measured.predictiveCertificateMs += performance.now() - start;
        }
        if (hide) applyHidden(candidate);
    }
    try {
      const scheduleStart = profile && predictive ? performance.now() : null;
      let plan = null; // A broken optional proof must not suppress the real legacy evaluator.
      if (predictive) {
        try { plan = predictivePlan(scene, camera, candidates, playerPosition.x, playerPosition.z, cameraX, cameraZ); }
        catch (error) { measured.predictivePlanErrors++; faultPrediction('ownership/scheduler: ' + String(error)); }
      }
      if (scheduleStart !== null) measured.predictiveScheduleMs += performance.now() - scheduleStart;
      if (predictive) {
        stats.predictiveFallback = plan ? plan.fallbackCount : candidates.length;
        if (profile) measured.predictiveFallbackCandidates += stats.predictiveFallback;
      }
      const mismatchesBefore = measured.predictiveMismatches;
      if (!plan) {
        for (const candidate of candidates) evaluate(candidate, null, null, false);
      } else for (const group of plan.steps) {
        if (group.fallback) {
          for (const candidate of group.members) evaluate(candidate, null, null, false);
          continue;
        }
        const scheduleStart = profile ? performance.now() : 0;
        const valid = plan.playerTravel < group.playerExpiry && plan.cameraTravel < group.cameraExpiry;
        stats.predictiveGroups++;
        if (profile) {
          measured.predictiveGroupChecks++;
          if (valid) measured.predictiveGroupHits++; else measured.predictiveExpiredGroups++;
          measured.predictiveScheduleMs += performance.now() - scheduleStart;
        }
        if (valid && !shadow) {
          stats.predictiveSkipped += group.members.length;
          if (profile) measured.predictiveSkipped += group.members.length;
          // O(hidden) visibility application and finally restoration remain.
          for (const candidate of group.hidden) applyHidden(candidate);
          continue;
        }
        if (valid && shadow) {
          // Check the original certificate for its ENTIRE lifetime. Renewing
          // it here would mask accumulated travel/expiry defects in shadow mode.
          for (const candidate of group.members) evaluate(candidate, null, null, true);
          continue;
        }
        if (shadow) measured.predictiveShadowExpiredGroups++;
        group.playerExpiry = group.cameraExpiry = Infinity;
        group.hidden.length = 0;
        for (const candidate of group.members) evaluate(candidate, group, plan, false);
      }
      if (measured.predictiveMismatches !== mismatchesBefore) faultPrediction('shadow decision/history mismatch');
    } catch (error) {
      invalidatePrediction();
      release();
      stats.hidden = 0;
      window.__farmLog?.('Wilderness distance cull failed open: ' + String(error), 'warn', 'performance');
      return null;
    }
    if (budgets) for (const group of budgets.values()) {
      measured.groupSamples++;
      measured.groupTravelBudgetTiles += Math.min(group.player, group.camera);
      if (Number.isFinite(group.player)) { measured.playerBudgetSamples++; measured.playerBudgetTiles += group.player; }
      if (Number.isFinite(group.camera)) { measured.cameraBudgetSamples++; measured.cameraBudgetTiles += group.camera; }
    }
    if (!changed.length) { measureRestore = false; return null; }
    // One callback owns one suspension. A delayed finally from an interrupted
    // or reentrant scope cannot accidentally restore the next scope's meshes.
    const restoreScope = () => { if (activeRestore === restoreScope) release(); };
    activeRestore = restoreScope;
    return restoreScope;
  }

  function setEnabled(value) {
    restore();
    enabled = value !== false;
    invalidatePrediction();
    stats.enabled = enabled;
    hiddenHistory = new WeakMap(); // Reset hysteresis when toggling the comparison baseline.
    return enabled;
  }

  function setDistanceTiles(value) {
    const distance = Number(value);
    if (!Number.isFinite(distance) || distance < 32 || distance > 250) return distanceTiles;
    distanceTiles = distance;
    invalidatePrediction();
    stats.distanceTiles = distance;
    hiddenHistory = new WeakMap(); // Changing the threshold must not inherit stale hide decisions.
    return distanceTiles;
  }

  window.WildernessDistanceCull = Object.freeze({
    measurementCounters: () => ({ ...measured }),
    suspendForRender, setEnabled, setDistanceTiles,
    reset() { restore(); invalidatePrediction(); },
    predictiveEnabled: () => predictive,
    predictiveActive: () => enabled && predictive, // Producer does no guard work if master culling is off.
    setPredictiveEnabled(value) { restore(); invalidatePrediction(); predictive = value === true; if (predictive) predictiveFault = null; else shadow = false; return predictive; },
    setPredictiveShadowEnabled(value) { restore(); invalidatePrediction(); shadow = predictive && value === true; return shadow; },
    historyFor: mesh => hiddenHistory.get(mesh), // Read-only oracle for regression diagnostics.
    snapshot: () => ({ ...stats, enabled, distanceTiles, predictiveEnabled: predictive, predictiveShadow: shadow,
      predictiveMismatches: measured.predictiveMismatches, predictiveFault, hysteresisTiles: HYSTERESIS_TILES,
      scanIntervalMs: RESCAN_MS, renderOnly: true }),
  });
  window.__wildernessDistanceCullDebug = window.WildernessDistanceCull.snapshot; // Copyable from mobile in-game debug panels.
})();
