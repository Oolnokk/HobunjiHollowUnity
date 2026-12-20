// Combat Blink Dodge — the weapon tool's other hold-slot defensive option.
// The first movement input produces one invulnerable hop, then uninterrupted
// movement builds into a speed boost instead of auto-repeating hops. A sudden
// >90° input reversal while the hold remains active earns another hop without
// resetting that speed buildup. Registers under the 'hold' slot family beside
// combat-counter-shield.js so either can occupy hold1 or hold2.
(() => {
  "use strict";
  if (!window.Combat?.abilities) { console.error('combat-blink-dodge.js requires combat-core.js + combat-loadout.js to load first'); return; }

  const PASSIVE_DRAIN_BASE_PER_S = 2.2; // Used by passiveDrainPerS() as Blink's stamina drain at normal 1.0x movement speed.
  const STAMINA_REGEN_BLOCK_SOURCE = 'blink-dodge-hold'; // Used to own only Blink Dodge's entry in ResourceSystem's composable Stamina-regeneration blocker registry.
  const PASSIVE_DRAIN_QUANTUM = 0.1; // Used by spendPassiveDrain() to survive ResourceSystem's tenth-point stamina rounding without frame-rate-dependent loss.
  const ZIP_COST = 20;
  const ZIP_DISTANCE_PX = 82;
  const ZIP_INVULN_S = 0.16;
  const ZIP_COOLDOWN_S = 0.18;
  const MOVE_SPEED_MAX_MUL = 1.7; // Used by speedMul() as the fully-built Blink movement ceiling before mastery bonuses.
  const MOVE_SPEED_BUILD_S = 1.5; // Used by onHoldUpdate() to reach the movement-speed ceiling during one uninterrupted input.
  const REVERSAL_DOT_THRESHOLD = 0; // Used by onHoldUpdate() so crossing into the opposite (>90°) input hemisphere counts as a reversal.
  const MOVE_INPUT_EPSILON = 0.001; // Used by movementInput() to reject stick noise and zero-length directions.
  const AFTERIMAGE_LIFETIME_S = 0.28; // Used by updateBlinkAfterimages() to fade each frozen portrait quickly enough to read as motion, not a duplicate actor.
  const AFTERIMAGE_MOVE_INTERVAL_S = 0.075; // Used by maybeSpawnMovementAfterimage() to sample continuous Blink locomotion without creating one mesh every frame.
  const AFTERIMAGE_FORCED_MOVE_INTERVAL_S = 0.055; // Used by updateForcedMovementAfterimages() for the denser short trails on ordinary dodges and melee lunges.
  const AFTERIMAGE_BASE_OPACITY = 0.34; // Used by cloneAfterimageMaterial() as the strongest alpha at spawn before the short fade.
  const AFTERIMAGE_REGULAR_INTENSITY_PER_TILE = 0.5; // Used by rolls and lunges; Blink hops retain full intensity per tile.
  let afterimageTravelByActor = new WeakMap(); // Per-actor movement snapshots; reset when re-enabling so disabled movement never becomes a fake dash.
  const AFTERIMAGE_HOP_SAMPLES = 3; // Used by spawnHopAfterimages() to bridge the instantaneous Blink hop with frozen portraits along its traveled path.
  const AFTERIMAGE_MAX_ACTIVE = 24; // Shared cap sized for simultaneous player/enemy dodge-lunge bursts while still bounding transient portrait GPU objects.
  const AFTERIMAGE_MAX_PER_ROOT = 3; // Live snapshots per actor: with the 0.28 s fade the oldest of five were nearly invisible, yet each is a full portrait mesh in every scene pass.
  const AFTERIMAGE_DECIMATE_CELLS = 2; // A ghost merges NxN cells of the portrait's skinned grid into one quad (28x36 cells -> 14x18): a quarter of the triangles and of the per-snapshot skinning work.
  const AFTERIMAGE_MAX_POOLED_ENTRIES = 24; // Maximum detached portrait mesh/material/texture sets retained for reuse between short combat movements.
  const AFTERIMAGE_POOL_IDLE_S = 4; // Maximum time an unused snapshot remains GPU-resident after the last dodge, lunge, or Blink burst.
  const AFTERIMAGE_TEXTURE_SLOTS = ['map', 'alphaMap', 'emissiveMap']; // Shared texture slots checked and refreshed when reusing a frozen portrait.
  const AFTERIMAGE_SETTING_KEY = 'hobunjiCombatAfterimages'; // Saved by the Visual Effects checkbox; no missing-key migration enables costly ghosts.
  let afterimagesEnabled = false; // Read once at startup and updated only when the Settings checkbox changes.
  try { afterimagesEnabled = localStorage.getItem(AFTERIMAGE_SETTING_KEY) === '1'; } catch (_) { /* Private storage/isolated tests: off. */ }


  const blinkRuntimeDebug = { // Updated by the hold state machine and exposed through HobunjiDodgeFeedback for mobile-readable diagnostics.
    active: false,
    movementHeld: false,
    speedBuildS: 0,
    speedBuildProgress: 0,
    speedMul: 1,
    passiveDrainPerS: PASSIVE_DRAIN_BASE_PER_S,
    passiveDrainCarry: 0,
    hopCount: 0,
    lastHopReason: null,
    lastHopAtMs: null,
    inputDot: null,
    pendingReversal: false,
  };

  // Base dodge polish. game.js already charges 18 stamina and grants a real
  // 380 ms invulnerability window; this module only adds the requested
  // somersault presentation and raises the effective cost to 30 without
  // duplicating or replacing the existing i-frame path.
  const BASE_DODGE_EXTRA_STAMINA_COST = 12; // Used on each ordinary dodge start; 18 + 12 = 30 total stamina.
  const BASE_DODGE_SOMERSAULT_DUR_S = 0.22; // Used by the prone-recovery roll playback so it ends with dodge movement.
  let baseDodgeWasActive = false; // Used by updateBaseDodgeEnhancements to detect only the rising edge of player.dodging.
  let defensiveHoldActive = false; // Used by the shared iframe-miss seam so only near-hits dodged while Blink Dodge is actually held can trigger its Flourish.
  let iframeMissCount = 0; // Used by HobunjiDodgeFeedback.getDebug() to confirm iframe-hit attempts reached this shared combat seam.
  let lastIframeMissAtMs = null; // Used by HobunjiDodgeFeedback.getDebug() to timestamp the most recent visible miss popup.
  const blinkAfterimages = []; // Used by updateBlinkAfterimages() as the complete bounded set of live frozen portrait snapshots.
  const afterimageEntryPool = []; // Detached frozen portrait entries reused across player/NPC lunges instead of reallocating meshes, canvases, GPU textures, and materials.
  let lastAfterimagePoolPruneAtS = -Infinity; // Throttles idle-pool disposal to once per second while combat updates are running.
  const cachedAfterimagePortraits = new WeakMap(); // Root -> portrait meshes cache reused by player and humanoid-enemy trail samples without re-traversing unchanged rigs.
  let enemyAfterimageMotion = new WeakMap(); // Enemy -> independent sample state; reset on preference changes to avoid stale motion.
  let lastMoveAfterimageAtS = -Infinity; // Used by maybeSpawnMovementAfterimage() to rate-limit normal Blink locomotion samples.
  let lastDodgeAfterimageAtS = -Infinity; // Used by updateForcedMovementAfterimages() to rate-limit ordinary-dodge portrait snapshots independently of Blink locomotion.
  let lastLungeAfterimageAtS = -Infinity; // Used by updateForcedMovementAfterimages() to rate-limit melee-lunge portrait snapshots independently of Dodge/Blink.
  let dodgeAfterimageWasActive = false; // Used by updateForcedMovementAfterimages() to guarantee an immediate first ghost on each new ordinary dodge.
  let lungeAfterimageWasActive = false; // Used by updateForcedMovementAfterimages() to guarantee an immediate first ghost on each new melee lunge.
  const afterimageRuntimeDebug = { // Updated by spawn/dispose paths and exposed through HobunjiDodgeFeedback for mobile-readable verification.
    active: 0,
    spawned: 0,
    disposed: 0,
    lastReason: null,
    lastSourceName: null,
    lastSpawnAtMs: null,
    portraitFound: false,
    enemySnapshots: 0,
    enemyCombatants: 0,
    playerCombatFrown: false,
    pooled: 0,
    entriesCreated: 0,
    entriesReused: 0,
    textureRefreshes: 0,
    poolEvictions: 0,
    gpuPoseSamples: 0,
    gpuBoneMatrices: 0,
    cpuSkinVerticesAvoided: 0,
    frozenGeometryReuses: 0,
    textureCopiesAvoided: 0,
  };

  function now() { return performance.now() / 1000; }

  function distanceAfterimageIntensity(distanceTiles, blink = false) {
    const distance = Number(distanceTiles); // Validated tile distance used by all character trail paths.
    const intensity = Number.isFinite(distance) ? Math.max(0, distance) * (blink ? 1 : AFTERIMAGE_REGULAR_INTENSITY_PER_TILE) : 0; // Linear scale before the material's existing opacity clamp.
    afterimageRuntimeDebug.lastDistanceTiles = Number.isFinite(distance) ? Math.max(0, distance) : 0;
    afterimageRuntimeDebug.lastIntensityScale = intensity;
    return intensity;
  }

  function updateAfterimageTravel(actor, dodging, lunging) {
    let travel = afterimageTravelByActor.get(actor); // Persistent actor-local measurements shared by player/enemy sampling.
    if (!travel) {
      travel = { x: actor.x, y: actor.y, dodgeTiles: 0, lungeTiles: 0 };
      afterimageTravelByActor.set(actor, travel);
    }
    if (!dodging && !lunging) {
      // All idle humanoids pass through this once per combat frame. Preserve
      // their previous position for accurate first-frame motion snapshots,
      // but avoid the expensive hypot and numeric conversion for stationary actors.
      travel.dodgeTiles = 0;
      travel.lungeTiles = 0;
      travel.x = actor.x;
      travel.y = actor.y;
      return travel;
    }
    const tilePx = Math.max(1, Number(window.Combat?.deps?.TILE) || 64); // Same pixel-to-tile conversion used by Blink hops.
    const stepTiles = Math.hypot(Number(actor.x) - Number(travel.x), Number(actor.y) - Number(travel.y)) / tilePx; // Actual travel includes collision clamping rather than intended velocity.
    const distance = Number.isFinite(stepTiles) ? stepTiles : 0; // Missing coordinates cannot poison future samples.
    travel.dodgeTiles = dodging ? travel.dodgeTiles + distance : 0;
    travel.lungeTiles = lunging ? travel.lungeTiles + distance : 0;
    travel.x = actor.x;
    travel.y = actor.y;
    return travel;
  }

  function afterimageMaterialsOf(mesh) {
    if (!mesh?.material) return [];
    return (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean);
  }

  function afterimagePlayerRoot() {
    return window.PlayerBodyTransformComposer?.getPlayerMesh?.()
      || window.Combat?.deps?.playerMesh
      || window.ProceduralHandAttachments?.gameDeps?.playerMesh
      || null;
  }

  function belongsToAfterimageRoot(object, root) {
    for (let node = object; node; node = node.parent) if (node === root) return true;
    return false;
  }

  function portraitMeshScore(object) {
    if ((!object?.isMesh && !object?.isSkinnedMesh) || object.userData?.blinkAfterimage) return -1;
    const materials = afterimageMaterialsOf(object);
    if (!materials.length) return -1;
    let score = 0;
    for (const material of materials) {
      const name = String(material?.name || '');
      if (name.includes('npc_avatar_skinned_')) score += 8;
      else if (name.includes('npc_avatar_')) score += 4;
      if (material?.map) score += 1;
    }
    return score;
  }

  function findPortraitMeshes(root) {
    if (!root?.traverse) return [];
    const cached = cachedAfterimagePortraits.get(root);
    if (cached?.length && cached.every(object => belongsToAfterimageRoot(object, root))) return cached;
    const matches = [];
    root.traverse(object => {
      const score = portraitMeshScore(object);
      if (score >= 4) matches.push({ object, score }); // Includes both front/back PNG portrait planes while excluding hands, weapons, shadows, and effect meshes.
    });
    const bestScore = matches.reduce((best, entry) => Math.max(best, entry.score), -1);
    const portraits = matches.filter(entry => entry.score >= bestScore - 1).map(entry => entry.object); // Keeps equivalent front/back planes but drops lower-confidence incidental mapped meshes.
    cachedAfterimagePortraits.set(root, portraits);
    return portraits;
  }

  function findPlayerPortraitMeshes() {
    const portraits = findPortraitMeshes(afterimagePlayerRoot());
    afterimageRuntimeDebug.portraitFound = portraits.length > 0;
    return portraits;
  }

  function afterimageSceneFor(source) {
    for (let node = source; node; node = node.parent) if (node.isScene) return node;
    return window.GridTileAccessors?.getActiveScene?.() || null;
  }

  function refreshStaticAfterimageGeometry(sourceGeometry, frozenGeometry) {
    // Ordinary Mesh portraits can update vertex buffers in place, even when
    // their geometry identity stays unchanged. A pooled ghost must capture
    // those new vertices/UVs/colors just like a fresh geometry clone would.
    const attributes = sourceGeometry.attributes; // Source attributes are checked before touching any pooled buffers.
    if (!attributes) return true;
    for (const [name, source] of Object.entries(attributes)) {
      const target = frozenGeometry.getAttribute?.(name); // Destination of the next frozen static-portrait snapshot.
      if (!target?.array?.set || target.count !== source.count || target.itemSize !== source.itemSize
        || target.array.length !== source.array?.length) return false;
    }
    const sourceIndex = sourceGeometry.getIndex?.(); // Optional draw index validated and refreshed if it changes in place.
    const targetIndex = frozenGeometry.getIndex?.();
    if (!!sourceIndex !== !!targetIndex || (sourceIndex && (
      !targetIndex?.array?.set || sourceIndex.array?.length !== targetIndex.array.length
    ))) return false;
    for (const [name, source] of Object.entries(attributes)) {
      const target = frozenGeometry.getAttribute(name);
      target.array.set(source.array);
      target.needsUpdate = true;
    }
    if (sourceIndex) {
      targetIndex.array.set(sourceIndex.array);
      targetIndex.needsUpdate = true;
    }
    return true;
  }

  // The skinned portrait plane (png-plane-avatar.js buildSkinnedPlaneGeometry) is a NON-indexed grid: segmentsX x
  // segmentsY cells, 6 vertices per cell (two triangles), front face then optional back face. A 0.34-opacity ghost that
  // fades in 0.28 s does not need that density, so the ghost is rebuilt from the four corner vertices of every
  // NxN block of cells: same UVs and same skinned positions at those corners, a quarter of the triangles (4,032 -> 1,008)
  // and a quarter of the boneTransform calls per snapshot. Returns null for any geometry that is not that grid, and the
  // caller falls back to the old full clone.
  const decimationPlans = new WeakMap(); // Identity plus topology signature -> decimated source vertex map.
  function decimationPlanFor(sourceGeometry) {
    let plan = null;
    const segX = Number(sourceGeometry?.userData?.segmentsX), segY = Number(sourceGeometry?.userData?.segmentsY);
    const position = sourceGeometry?.getAttribute?.('position');
    const groups = sourceGeometry?.groups || []; // Custom or live-edited rigs must never retain an outdated corner map.
    const faceGroups = groups.length, index = sourceGeometry.getIndex?.();
    const topology = [segX,segY,position?.count,!!index,sourceGeometry.drawRange?.start,sourceGeometry.drawRange?.count,...groups.flatMap(group=>[group.start,group.count,group.materialIndex])].join('|');
    const previous = decimationPlans.get(sourceGeometry);
    if (previous?.topology === topology) return previous.plan;
    if (AFTERIMAGE_DECIMATE_CELLS > 1 && segX >= 2 && segY >= 2 && position && !index && (faceGroups === 1 || faceGroups === 2) && (sourceGeometry.drawRange?.start ?? 0) === 0 && (sourceGeometry.drawRange?.count ?? Infinity) >= position.count) {
      const cellsPerFace = segX * segY;
      const faces = position.count / (cellsPerFace * 6);
      if (Number.isInteger(faces) && faces === faceGroups && groups.every((group,i)=>group.start===i*cellsPerFace*6 && group.count===cellsPerFace*6)) {
        const k = AFTERIMAGE_DECIMATE_CELLS;
        const blocks = [];
        for (let r = 0; r < segY; r += k) for (let c = 0; c < segX; c += k) blocks.push([c, r, Math.min(k, segX - c), Math.min(k, segY - r)]);
        const perFace = blocks.length * 6;
        const src = new Uint32Array(perFace * faces);
        for (let face = 0; face < faces; face += 1) {
          const faceBase = face * cellsPerFace * 6;
          // Original cell order is v0=(x0,y1) v1=(x1,y1) v2=(x0,y0) v3=(x1,y1) v4=(x1,y0) v5=(x0,y0); the back face is the same list reversed.
          const at = (c, r, i) => faceBase + (r * segX + c) * 6 + (face === 0 ? i : 5 - i);
          let out = face * perFace;
          for (const [c, r, w, h] of blocks) {
            const A = at(c, r + h - 1, 0), B = at(c + w - 1, r + h - 1, 1), C = at(c, r, 2), D = at(c + w - 1, r, 4);
            const quad = face === 0 ? [A, B, C, B, D, C] : [C, D, B, C, B, A];
            for (const index of quad) src[out++] = index;
          }
        }
        plan = { src, count: src.length, faces, perFace };
      }
    }
    decimationPlans.set(sourceGeometry, {topology,plan});
    return plan;
  }

  function buildDecimatedGhostGeometry(THREE, sourceGeometry, plan) {
    const geometry = new THREE.BufferGeometry();
    const uv = sourceGeometry.getAttribute('uv');
    const normal = sourceGeometry.getAttribute('normal');
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(plan.count * 3), 3));
    if (uv) {
      const out = new Float32Array(plan.count * 2);
      for (let i = 0; i < plan.count; i += 1) { out[i * 2] = uv.getX(plan.src[i]); out[i * 2 + 1] = uv.getY(plan.src[i]); }
      geometry.setAttribute('uv', new THREE.BufferAttribute(out, 2));
    }
    if (normal) {
      const out = new Float32Array(plan.count * 3);
      for (let i = 0; i < plan.count; i += 1) { out[i * 3] = normal.getX(plan.src[i]); out[i * 3 + 1] = normal.getY(plan.src[i]); out[i * 3 + 2] = normal.getZ(plan.src[i]); }
      geometry.setAttribute('normal', new THREE.BufferAttribute(out, 3));
    }
    for (let face = 0; face < plan.faces; face += 1) geometry.addGroup(face * plan.perFace, plan.perFace, sourceGeometry.groups[face]?.materialIndex ?? face);
    geometry.userData = { afterimageDecimated: true, sourceVertexCount: sourceGeometry.getAttribute('position').count };
    return geometry;
  }

  // vertex already holds the bind-pose position: r151+ applyBoneTransform skins it in place; r128 boneTransform re-reads the same vertex.
  function skinVertex(source, index, vertex) {
    if (source.applyBoneTransform) source.applyBoneTransform(index, vertex); else source.boneTransform(index, vertex);
  }

  function bakePortraitGeometry(source, reusableGeometry = null) {
    const THREE = window.THREE;
    const sourceGeometry = source?.geometry;
    if (!THREE || !sourceGeometry?.clone) return null;
    const plan = source.isSkinnedMesh && typeof (source.applyBoneTransform || source.boneTransform) === 'function' && THREE.BufferGeometry ? decimationPlanFor(sourceGeometry) : null;
    if (plan) {
      // A pooled ghost is only reusable for the same decimated topology; anything else is rebuilt by the caller.
      if (reusableGeometry && reusableGeometry.userData?.afterimageDecimated !== true) return null;
      const sourcePositions = sourceGeometry.getAttribute('position');
      if (reusableGeometry && reusableGeometry.getAttribute('position')?.count !== plan.count) return null;
      const geometry = reusableGeometry || buildDecimatedGhostGeometry(THREE, sourceGeometry, plan);
      const bakedPositions = geometry.getAttribute('position');
      source.skeleton?.update?.();
      const vertex = new THREE.Vector3();
      for (let i = 0; i < plan.count; i += 1) {
        const index = plan.src[i];
        vertex.fromBufferAttribute(sourcePositions, index);
        skinVertex(source, index, vertex);
        bakedPositions.setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
      bakedPositions.needsUpdate = true;
      return geometry;
    }
    const geometry = reusableGeometry || sourceGeometry.clone(); // Reuses the same ghost buffer on later lunges while keeping it independent of the actor.
    if (reusableGeometry && reusableGeometry.userData?.afterimageDecimated === true) return null; // Source stopped matching the grid: do not reuse the quarter-density ghost for it.
    if (reusableGeometry && !source.isSkinnedMesh && !refreshStaticAfterimageGeometry(sourceGeometry, geometry)) return null;
    if (source.isSkinnedMesh && typeof (source.applyBoneTransform || source.boneTransform) === 'function') {
      const sourcePositions = sourceGeometry.getAttribute?.('position');
      const bakedPositions = geometry.getAttribute?.('position');
      if (!sourcePositions || !bakedPositions) return geometry; // Preserve the old fallback for unconventional portrait geometries without position attributes.
      if (sourcePositions.count !== bakedPositions.count) {
        if (!reusableGeometry) geometry.dispose?.(); // A stale pooled topology must not leak its abandoned fresh replacement.
        return null;
      }
      source.skeleton?.update?.();
      const vertex = new THREE.Vector3(); // Reused across all vertices in this one pose-bake pass.
      for (let i = 0; i < sourcePositions.count; i += 1) {
        vertex.fromBufferAttribute(sourcePositions, i);
        skinVertex(source, i, vertex);
        bakedPositions.setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
      bakedPositions.needsUpdate = true;
      geometry.deleteAttribute?.('skinIndex');
      geometry.deleteAttribute?.('skinWeight');
      // These ghosts opt out of frustum culling because their parent transforms
      // are frozen. Skipping per-sample bounding-volume recomputation is safe.
    }
    return geometry;
  }

  // Real portrait rigs can freeze the *pose* rather than baking thousands of
  // positions. Each ghost has its own detached skeleton, in bind-local space,
  // with no references to live bones. The native Three skinning shader (both
  // WebGL and WebGPU) reconstructs the exact same decimated portrait vertices.
  function supportsFrozenGpuPose(source) {
    const THREE = window.THREE;
    const skeleton = source.skeleton;
    const geometry = source.geometry;
    const position = geometry?.getAttribute?.('position'); // The retained stream copier supports ordinary typed-array vertex attributes.
    const supportedAttribute = attribute => !!(attribute?.array && ArrayBuffer.isView(attribute.array) && !attribute.isInterleavedBufferAttribute && !attribute.isFloat16BufferAttribute);
    return !!(source.isSkinnedMesh && THREE?.SkinnedMesh && THREE.Skeleton && THREE.Bone && THREE.Matrix4
      && source.bindMatrix?.isMatrix4 && source.bindMatrixInverse?.isMatrix4
      && skeleton?.bones?.length && skeleton.boneInverses?.length === skeleton.bones.length
      && skeleton.bones.every(bone => bone?.matrixWorld?.isMatrix4) && skeleton.boneInverses.every(inverse => inverse?.isMatrix4)
      && position?.itemSize === 3 && geometry.getAttribute('skinIndex')?.itemSize === 4 && geometry.getAttribute('skinWeight')?.itemSize === 4
      && Object.values(geometry.attributes).every(attribute => supportedAttribute(attribute) && attribute.count === position.count)
      && (!geometry.getIndex?.() || supportedAttribute(geometry.getIndex())));
  }

  function makeFrozenGpuSkeleton(source) {
    const THREE = window.THREE;
    const bones = source.skeleton.bones.map(() => {
      const bone = new THREE.Bone(); // Detached, never added to a live actor or the scene graph.
      bone.matrixAutoUpdate = false;
      bone.matrixWorldAutoUpdate = false;
      return bone;
    });
    const skeleton = new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())); // Identity inverses: matrices already include the source inverses.
    // Native renderers call update on every draw/frame. A detached pose is
    // immutable until this pooled entry is acquired again, so upload once at capture.
    skeleton.update = () => {};
    return skeleton;
  }

  function refreshFrozenGpuPose(source, skeleton) {
    if (!skeleton || skeleton.bones.length !== source.skeleton.bones.length) return false;
    for (let i = 0; i < skeleton.bones.length; i++) {
      const bone = source.skeleton.bones[i];
      if (!bone) return false;
      // Source skinning = inverse bind * boneWorld * boneInverse * bind.
      // Bake the small local-space palette, NOT the much larger vertex grid.
      skeleton.bones[i].matrixWorld.copy(source.bindMatrixInverse).multiply(bone.matrixWorld)
        .multiply(source.skeleton.boneInverses[i]).multiply(source.bindMatrix);
    }
    window.THREE.Skeleton.prototype.update.call(skeleton); // Upload only on capture, also valid before the first draw.
    afterimageRuntimeDebug.gpuPoseSamples++;
    afterimageRuntimeDebug.gpuBoneMatrices += skeleton.bones.length;
    return true;
  }

  function copyDecimatedGpuAttribute(attribute, plan, target = null) {
    // Real skinned PNG planes use non-interleaved typed-array BufferAttributes.
    if (!attribute?.array || attribute.isInterleavedBufferAttribute) return null;
    const THREE = window.THREE, size = attribute.itemSize;
    const output = target || new THREE.BufferAttribute(new attribute.array.constructor(plan.count * size), size, attribute.normalized);
    if (output.count !== plan.count || output.itemSize !== size || output.array.constructor !== attribute.array.constructor || output.normalized !== attribute.normalized) return null;
    const src = attribute.array, dst = output.array;
    for (let i = 0; i < plan.count; i++) {
      const offset = plan.src[i] * size;
      for (let j = 0; j < size; j++) dst[i * size + j] = src[offset + j];
    }
    output.needsUpdate = true;
    return output;
  }

  const frozenGpuGeometryState = new WeakMap(); // Ghost-local source attribute revisions; no active ghost shares mutable geometry.
  function refreshFrozenGpuGeometry(source, reusable = null) {
    const THREE = window.THREE, original = source.geometry;
    const plan = decimationPlanFor(original);
    const geometry = reusable || (plan ? new THREE.BufferGeometry() : original.clone());
    const previous = frozenGpuGeometryState.get(geometry);
    const names = plan ? ['position', 'uv', 'normal', 'skinIndex', 'skinWeight', window.PortraitGpuBreathing?.ATTRIBUTE].filter(name => name && original.getAttribute(name)) : Object.keys(original.attributes);
    if (previous && (previous.plan !== plan || previous.names.length !== names.length || names.some((name,i)=>name!==previous.names[i]))) return null;
    const index = original.getIndex?.(); // Changes to topology are not eligible for the existing pooled entry.
    const groups = original.groups || [];
    const drawRange = original.drawRange;
    if (previous && (previous.index !== index || previous.drawStart !== drawRange?.start || previous.drawCount !== drawRange?.count
      || previous.groups.length !== groups.length || groups.some((group,i)=>group.start!==previous.groups[i].start || group.count!==previous.groups[i].count || group.materialIndex!==previous.groups[i].materialIndex))) return null;
    let changed = !previous;
    for (const name of names) {
      const attribute = original.getAttribute(name);
      if (previous?.attributes[name]?.attribute === attribute && previous.attributes[name].version === attribute.version && previous.attributes[name].array === attribute.array && previous.attributes[name].normalized === attribute.normalized) continue;
      if (plan) {
        const output = copyDecimatedGpuAttribute(attribute, plan, geometry.getAttribute(name));
        if (!output) { if (!reusable) geometry.dispose(); return null; }
        if (!geometry.getAttribute(name)) geometry.setAttribute(name, output);
      } else if (previous) {
        const output=geometry.getAttribute(name); // Full-density custom rigs copy only the revised stream, not every attribute for each change.
        if(!output?.array?.set || output.array.length!==attribute.array?.length || output.itemSize!==attribute.itemSize || output.normalized!==attribute.normalized || output.array.constructor!==attribute.array.constructor)return null;
        output.array.set(attribute.array);output.needsUpdate=true;
      }
      changed = true;
    }
    if (previous && index && previous.indexVersion !== index.version) {
      const output=geometry.getIndex();
      if(!output?.array?.set || output.array.length!==index.array?.length)return null;
      output.array.set(index.array);output.needsUpdate=true;
      changed = true;
    }
    if (!previous && plan) {
      for (let face = 0; face < plan.faces; face++) geometry.addGroup(face * plan.perFace, plan.perFace, original.groups[face]?.materialIndex ?? face);
      geometry.userData = { afterimageDecimated: true, sourceVertexCount: original.getAttribute('position').count };
    }
    if (changed) frozenGpuGeometryState.set(geometry, { plan, names, attributes: Object.fromEntries(names.map(name=>{
      const attribute=original.getAttribute(name); return [name,{attribute,version:attribute.version,array:attribute.array,normalized:attribute.normalized}];
    })), index, indexVersion: index?.version, groups: groups.map(group=>({...group})), drawStart: drawRange?.start, drawCount: drawRange?.count });
    else afterimageRuntimeDebug.frozenGeometryReuses++;
    return geometry;
  }

  const frozenTextureRevisions = new WeakMap(); // Snapshot revision for safe no-op refresh on unchanged versioned PNGs.
  function textureRevision(texture) {
    return Number.isFinite(texture?.version) ? [texture.image, texture.version, texture.source?.version] : null;
  }
  function rememberTextureRevision(frozen, source) { frozenTextureRevisions.set(frozen, textureRevision(source)); }
  function sameFrozenTextureRevision(frozen, source) {
    const snapshot = frozenTextureRevisions.get(frozen);
    return !!snapshot && snapshot[0] === source.image && snapshot[1] === source.version && snapshot[2] === source.source?.version;
  }

  function freezeAfterimageTexture(sourceTexture) {
    if (!sourceTexture?.clone || typeof document === 'undefined') return null;
    const image = sourceTexture.image; // Portrait textures are canvas-backed variant images; copy those pixels so later live face/breathing refreshes cannot mutate this ghost.
    const width = Number(image?.width || image?.videoWidth || image?.naturalWidth) || 0;
    const height = Number(image?.height || image?.videoHeight || image?.naturalHeight) || 0;
    if (!(width > 0 && height > 0)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext?.('2d');
    if (!ctx?.drawImage) return null;
    try { ctx.drawImage(image, 0, 0, width, height); }
    catch (_) { return null; }
    const texture = sourceTexture.clone(); // Retains UV flip/filter/wrap/color-space settings while replacing only the mutable pixel source.
    // Modern Three Texture.clone() shares its Source object. Replace the Source
    // before assigning the image, or freezing a ghost changes the live portrait.
    const TextureSource = window.THREE?.TextureSource || window.THREE?.Source; // Modern vendor renamed Source; retain older editor compatibility.
    if (TextureSource) texture.source = new TextureSource(canvas);
    texture.image = canvas;
    texture.needsUpdate = true;
    rememberTextureRevision(texture, sourceTexture);
    return texture;
  }

  function cloneAfterimageMaterial(sourceMaterial, opacityScale = 1, gpuSkinning = false) {
    if (!sourceMaterial?.clone) return null;
    const material = sourceMaterial.clone();
    const frozenTextures = [];
    const textureCopies = new Map(); // Reuses one frozen clone if a material points map/alphaMap at the same underlying portrait texture.
    for (const slot of ['map', 'alphaMap', 'emissiveMap']) {
      const sourceTexture = sourceMaterial[slot];
      if (!sourceTexture) continue;
      let frozen = textureCopies.get(sourceTexture);
      if (!frozen) {
        frozen = freezeAfterimageTexture(sourceTexture);
        if (!frozen) {
          for (const texture of frozenTextures) texture?.dispose?.();
          material.dispose?.();
          return null;
        }
        textureCopies.set(sourceTexture, frozen);
        frozenTextures.push(frozen);
      }
      material[slot] = frozen;
    }
    const sourceOpacity = Number.isFinite(Number(sourceMaterial.opacity)) ? Number(sourceMaterial.opacity) : 1;
    material.name = `${sourceMaterial.name || 'avatar'}_blink_afterimage`;
    material.transparent = true;
    material.opacity = Math.max(0, Math.min(1, AFTERIMAGE_BASE_OPACITY * opacityScale * sourceOpacity));
    material.depthWrite = false;
    material.depthTest = true;
    // The solid PNG mask can exceed this afterimage's 0.34 maximum opacity.
    // A depth-disabled ghost needs the soft visible cutoff, or it disappears.
    if (material.map && Number(material.alphaTest) > 0) {
      const softCutoff = Number(window.HobunjiSpritePngSurface?.alphaTest?.()) || 0.001; // Reuses the canonical alpha threshold for translucent sprite-only rendering.
      material.alphaTest = Math.min(material.alphaTest, softCutoff);
    }
    if (gpuSkinning || 'skinning' in material) material.skinning = gpuSkinning;
    material.needsUpdate = true;
    return { material, frozenTextures };
  }

  function disposeAfterimage(record) {
    if (!record) return;
    for (const entry of record.entries || []) {
      entry.mesh?.parent?.remove?.(entry.mesh);
      entry.geometry?.dispose?.();
      entry.mesh?.skeleton?.dispose?.(); // Native skinning owns a bone texture / palette per ghost.
      for (const material of entry.materials || []) material?.dispose?.();
      for (const texture of entry.frozenTextures || []) texture?.dispose?.();
    }
    afterimageRuntimeDebug.disposed += 1;
    afterimageRuntimeDebug.active = blinkAfterimages.length;
  }

  function recycleAfterimage(record) {
    if (!record) return;
    const pooledAtS = now(); // Starts each detached entry's short idle-retention window.
    for (const entry of record.entries || []) {
      entry.mesh?.parent?.remove?.(entry.mesh);
      entry.pooledAtS = pooledAtS;
      if (afterimageEntryPool.length >= AFTERIMAGE_MAX_POOLED_ENTRIES) {
        const evicted = afterimageEntryPool.shift(); // Bounded FIFO prevents inactive NPCs from retaining GPU resources indefinitely.
        disposeAfterimage({ entries: [evicted] });
        afterimageRuntimeDebug.poolEvictions += 1;
      }
      afterimageEntryPool.push(entry);
    }
    afterimageRuntimeDebug.pooled = afterimageEntryPool.length;
  }

  function pruneAfterimagePool() {
    if (!afterimageEntryPool.length) return;
    const t = now(); // Used to expire detached GPU resources even after combat activity stops.
    if (t - lastAfterimagePoolPruneAtS < 1) return;
    lastAfterimagePoolPruneAtS = t;
    for (let i = afterimageEntryPool.length - 1; i >= 0; i -= 1) {
      if (t - afterimageEntryPool[i].pooledAtS < AFTERIMAGE_POOL_IDLE_S) continue;
      const entry = afterimageEntryPool.splice(i, 1)[0];
      disposeAfterimage({ entries: [entry] });
      afterimageRuntimeDebug.poolEvictions += 1;
    }
    afterimageRuntimeDebug.pooled = afterimageEntryPool.length;
  }

  function takePooledAfterimageEntry(source, sourceMaterials, gpuSkinning) {
    for (let i = afterimageEntryPool.length - 1; i >= 0; i -= 1) {
      const entry = afterimageEntryPool[i];
      if (entry.sourceGeometry !== source.geometry || entry.sourceSkinned !== !!source.isSkinnedMesh || entry.gpuSkinning !== gpuSkinning) continue;
      if (entry.sourceMaterials.length !== sourceMaterials.length) continue;
      if (!sourceMaterials.every((material, m) => (
        material === entry.sourceMaterials[m]
        && AFTERIMAGE_TEXTURE_SLOTS.every((slot, j) => material[slot] === entry.sourceTextures[m][j])
      ))) continue; // A swapped outfit, face map or material never inherits a stale snapshot.
      afterimageEntryPool.splice(i, 1);
      afterimageRuntimeDebug.pooled = afterimageEntryPool.length;
      return entry;
    }
    return null;
  }

  const AFTERIMAGE_SAMPLER_FIELDS = ['mapping', 'channel', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'format', 'internalFormat', 'type', 'colorSpace', 'encoding', 'generateMipmaps', 'premultiplyAlpha', 'flipY', 'unpackAlignment']; // Texture sampling state may change without changing the pixel revision.
  function refreshFrozenTextureSettings(frozen, source) {
    let upload = false;
    for (const field of AFTERIMAGE_SAMPLER_FIELDS) {
      if (!(field in source) || frozen[field] === source[field]) continue;
      frozen[field] = source[field];
      upload = true;
    }
    frozen.offset?.copy?.(source.offset);
    frozen.repeat?.copy?.(source.repeat);
    frozen.center?.copy?.(source.center);
    frozen.rotation = source.rotation;
    frozen.matrixAutoUpdate = source.matrixAutoUpdate;
    frozen.matrix?.copy?.(source.matrix);
    if (upload) frozen.needsUpdate = true; // Upload only the frozen source; never dirty or replace the live texture.
    return upload;
  }

  function refreshPooledAfterimageTextures(entry, sourceMaterials) {
    // Check all destinations first: a resized/replaced image invalidates the
    // pooled texture rather than silently drawing a stretched or stale portrait.
    for (let m = 0; m < sourceMaterials.length; m += 1) {
      for (const slot of AFTERIMAGE_TEXTURE_SLOTS) {
        const texture = sourceMaterials[m][slot];
        if (!texture) continue;
        const image = texture.image;
        const canvas = entry.materials[m]?.[slot]?.image;
        const width = Number(image?.width || image?.videoWidth || image?.naturalWidth) || 0;
        const height = Number(image?.height || image?.videoHeight || image?.naturalHeight) || 0;
        if (!image || !canvas?.getContext || canvas.width !== width || canvas.height !== height) return false;
      }
    }
    try {
      const refreshed = new Set(); // Avoid repainting the same frozen map when map/alphaMap/emissiveMap alias it.
      for (let m = 0; m < sourceMaterials.length; m += 1) {
        for (const slot of AFTERIMAGE_TEXTURE_SLOTS) {
          const sourceTexture = sourceMaterials[m][slot];
          if (!sourceTexture) continue;
          const frozen = entry.materials[m][slot];
          if (refreshed.has(frozen)) continue;
          refreshed.add(frozen);
          if (refreshFrozenTextureSettings(frozen, sourceTexture)) entry.materials[m].needsUpdate = true;
          if (sameFrozenTextureRevision(frozen, sourceTexture)) { afterimageRuntimeDebug.textureCopiesAvoided++; continue; }
          const canvas = frozen.image;
          const context = canvas.getContext('2d');
          if (!context) return false;
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(sourceTexture.image, 0, 0, canvas.width, canvas.height);
          frozen.needsUpdate = true;
          rememberTextureRevision(frozen, sourceTexture);
          afterimageRuntimeDebug.textureRefreshes += 1;
        }
      }
    } catch (_) { return false; }
    return true;
  }

  function trimAfterimagesToLimit(root) {
    if (root) { // One actor's trail never keeps more than AFTERIMAGE_MAX_PER_ROOT ghosts alive, whatever the global cap allows.
      let mine = 0;
      for (const record of blinkAfterimages) if (record.root === root) mine += 1;
      for (let i = 0; mine >= AFTERIMAGE_MAX_PER_ROOT && i < blinkAfterimages.length;) {
        if (blinkAfterimages[i].root !== root) { i += 1; continue; }
        recycleAfterimage(blinkAfterimages.splice(i, 1)[0]);
        mine -= 1;
      }
    }
    while (blinkAfterimages.length >= AFTERIMAGE_MAX_ACTIVE) {
      const oldest = blinkAfterimages.shift();
      recycleAfterimage(oldest);
    }
  }

  function spawnAfterimageForRoot(root, reason, worldOffsetX = 0, worldOffsetZ = 0, opacityScale = 1) {
    if (!afterimagesEnabled) return false; // Disabled means no portrait scans, skinning, geometry, canvas work, or GPU allocations.
    if (!(opacityScale > 0) || !Number.isFinite(opacityScale)) return false; // Stationary or fully blocked actions produce no visible blur.
    const THREE = window.THREE;
    const sources = findPortraitMeshes(root);
    const scene = sources.length ? afterimageSceneFor(sources[0]) : null;
    if (!THREE || !sources.length || !scene) return false;
    scene.updateWorldMatrix?.(true, false);
    const worldToScene = scene.matrixWorld?.clone?.()?.invert?.() || null; // One parent-space conversion per snapshot, not one per portrait plane.
    trimAfterimagesToLimit(root); // Free the oldest live record before snapshotting: a full pool can immediately reuse its resources.
    const entries = [];
    for (const source of sources) {
      source.updateWorldMatrix?.(true, !!source.isSkinnedMesh); // Refresh parent transforms and, for skinned rigs, the child bones before freezing the pose.
      const sourceMaterials = afterimageMaterialsOf(source);
      let gpuSkinning = supportsFrozenGpuPose(source); // Keep the old CPU-only path for unsupported/custom rigs and isolated tools.
      let entry = takePooledAfterimageEntry(source, sourceMaterials, gpuSkinning);
      if (entry && (!refreshPooledAfterimageTextures(entry, sourceMaterials) || !(gpuSkinning
        ? refreshFrozenGpuGeometry(source, entry.geometry) && refreshFrozenGpuPose(source, entry.mesh.skeleton)
        : bakePortraitGeometry(source, entry.geometry)))) {
        disposeAfterimage({ entries: [entry] });
        entry = null;
      }
      if (!entry) {
        let geometry = gpuSkinning ? refreshFrozenGpuGeometry(source) : null;
        if (!geometry) { gpuSkinning = false; geometry = bakePortraitGeometry(source); }
        if (!geometry) continue;
        const clones = sourceMaterials.map(material => cloneAfterimageMaterial(material, opacityScale, gpuSkinning)); // New entries freeze independent canvases; later samples draw into those same canvases.
        if (!clones.length || clones.some(clone => !clone?.material)) {
          geometry.dispose?.();
          for (const clone of clones) {
            clone?.material?.dispose?.();
            for (const texture of clone?.frozenTextures || []) texture?.dispose?.();
          }
          continue;
        }
        const materials = clones.map(clone => clone.material);
        const frozenTextures = clones.flatMap(clone => clone.frozenTextures || []);
        const assignedMaterial = Array.isArray(source.material) ? materials : materials[0];
        const mesh = gpuSkinning ? new THREE.SkinnedMesh(geometry, assignedMaterial) : new THREE.Mesh(geometry, assignedMaterial);
        if (gpuSkinning) {
          const skeleton = makeFrozenGpuSkeleton(source);
          mesh.bind(skeleton, new THREE.Matrix4()); // Identity bind with precomposed local-space matrices.
          mesh.bindMode = 'detached'; // Must not derive inverse bind from the ghost's translated world matrix.
          if (!refreshFrozenGpuPose(source, skeleton)) {
            disposeAfterimage({ entries: [{ mesh, geometry, materials, frozenTextures }] });
            continue;
          }
        }
        mesh.name = 'combat_portrait_afterimage';
        mesh.userData.blinkAfterimage = true;
        mesh.userData.noOutline = true;
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.matrixAutoUpdate = false;
        entry = {
          mesh, geometry, materials, frozenTextures,
          baseOpacities: materials.map(material => material.opacity),
          sourceMaterials: sourceMaterials.slice(),
          sourceTextures: sourceMaterials.map(material => AFTERIMAGE_TEXTURE_SLOTS.map(slot => material[slot])),
          sourceGeometry: source.geometry,
          sourceSkinned: !!source.isSkinnedMesh,
          gpuSkinning,
          sourceName: source.name || source.type || null,
        };
        afterimageRuntimeDebug.entriesCreated += 1;
      } else {
        afterimageRuntimeDebug.entriesReused += 1;
      }
      for (let m = 0; m < entry.materials.length; m += 1) {
        const material = entry.materials[m];
        const original = sourceMaterials[m];
        const sourceOpacity = Number.isFinite(Number(original.opacity)) ? Number(original.opacity) : 1;
        const baseOpacity = Math.max(0, Math.min(1, AFTERIMAGE_BASE_OPACITY * opacityScale * sourceOpacity)); // Restores fresh opacity after a previous fade.
        material.opacity = baseOpacity;
        entry.baseOpacities[m] = baseOpacity;
        material.color?.copy?.(original.color);
        material.emissive?.copy?.(original.emissive);
        window.HobunjiPortraitTorsoWrap?.freezeMaterialPose?.(THREE, source, material); // Canonical depth-curve snapshot, independent of live camera/rig state.
      }
      if (entry.gpuSkinning) {
        window.PortraitGpuBreathing?.freezePose?.(THREE,source,entry.mesh);
        afterimageRuntimeDebug.cpuSkinVerticesAvoided += entry.geometry.getAttribute('position').count;
      }
      entry.mesh.renderOrder = Math.max(Number(source.renderOrder) || 0, 3);
      entry.mesh.matrix.copy(source.matrixWorld); // No extra world-matrix allocations on every portrait sample.
      entry.mesh.matrix.elements[12] += Number(worldOffsetX) || 0;
      entry.mesh.matrix.elements[14] += Number(worldOffsetZ) || 0;
      if (worldToScene) entry.mesh.matrix.multiplyMatrices(worldToScene, entry.mesh.matrix);
      entry.mesh.matrixWorldNeedsUpdate = true;
      if (source.layers) entry.mesh.layers.mask = source.layers.mask;
      entries.push(entry);
    }
    if (!entries.length) return false;

    for (const entry of entries) scene.add(entry.mesh);
    blinkAfterimages.push({ entries, ageS: 0, reason, root });
    afterimageRuntimeDebug.active = blinkAfterimages.length;
    afterimageRuntimeDebug.spawned += 1;
    if (String(reason).startsWith('enemy-')) afterimageRuntimeDebug.enemySnapshots += 1;
    afterimageRuntimeDebug.lastReason = reason;
    afterimageRuntimeDebug.lastSourceName = entries.map(entry => entry.sourceName).filter(Boolean).join(', ') || null;
    afterimageRuntimeDebug.lastSpawnAtMs = performance.now();
    return true;
  }

  function spawnAfterimage(reason, worldOffsetX = 0, worldOffsetZ = 0, opacityScale = 1) {
    if (!afterimagesEnabled) return false;
    const portraits = findPlayerPortraitMeshes();
    if (!portraits.length) return false;
    if (afterimageRuntimeDebug.playerCombatFrown && window.WorldPortraitLife?.isPlayerCombatExpressionApplied?.() === false) return false; // Never snapshot the player's pre-frown face during the brief cache/render handoff at combat entry.
    return spawnAfterimageForRoot(afterimagePlayerRoot(), reason, worldOffsetX, worldOffsetZ, opacityScale);
  }

  function spawnHopAfterimages(dxWorld, dzWorld) {
    if (!afterimagesEnabled) return; // Blink locomotion still works, without emitting the three-hop ghost burst.
    const intensity = distanceAfterimageIntensity(Math.hypot(dxWorld, dzWorld), true); // Blink keeps the original full-strength per-tile rate.
    for (let i = 0; i < AFTERIMAGE_HOP_SAMPLES; i += 1) {
      const fraction = i / AFTERIMAGE_HOP_SAMPLES; // Leaves the destination clear for the live player while bridging the instant hop from its origin.
      spawnAfterimage('blink-hop', dxWorld * fraction, dzWorld * fraction, (1 - fraction * 0.35) * intensity);
    }
  }

  function maybeSpawnMovementAfterimage(input) {
    if (!afterimagesEnabled || !defensiveHoldActive || !input?.active) return;
    const t = now();
    if (t - lastMoveAfterimageAtS < AFTERIMAGE_MOVE_INTERVAL_S) return;
    lastMoveAfterimageAtS = t;
    spawnAfterimage('blink-move');
  }

  function updateForcedMovementAfterimages() {
    if (!afterimagesEnabled) return; // Entire opt-in sampler stays off during normal combat.
    const player = window.Combat?.deps?.player;
    if (!player) return;
    const t = now(); // Shared timestamp keeps dodge/lunge sampling deterministic when both state flags change in one combat tick.
    const dodging = !!player.dodging;
    const travel = updateAfterimageTravel(player, dodging, !!player.lunging); // Measured every combat frame, independently of snapshot intervals.
    if (dodging && (!dodgeAfterimageWasActive || t - lastDodgeAfterimageAtS >= AFTERIMAGE_FORCED_MOVE_INTERVAL_S)) {
      lastDodgeAfterimageAtS = t;
      spawnAfterimage('dodge', 0, 0, distanceAfterimageIntensity(travel.dodgeTiles));
    }
    if (!dodging) lastDodgeAfterimageAtS = -Infinity;
    dodgeAfterimageWasActive = dodging;

    const lunging = !!player.lunging;
    if (lunging && (!lungeAfterimageWasActive || t - lastLungeAfterimageAtS >= AFTERIMAGE_FORCED_MOVE_INTERVAL_S)) {
      lastLungeAfterimageAtS = t;
      spawnAfterimage('lunge', 0, 0, distanceAfterimageIntensity(travel.lungeTiles));
    }
    if (!lunging) lastLungeAfterimageAtS = -Infinity;
    lungeAfterimageWasActive = lunging;
  }

  function hostileIsInPlayerCombat(entity) {
    if (!entity || entity.health <= 0 || entity._denHidden || entity.denDisplacedPrey) return false;
    const state = String(entity.state || '').toLowerCase();
    return state === 'chase' || state === 'searching'; // Exact same engagement states as game.js isPlayerInCombat(), so wildlife-vs-wildlife patrol fights cannot make the player frown.
  }

  function updateEnemyCombatPresentation() {
    const deps = window.Combat?.deps;
    const player = deps?.player;
    const hostiles = deps?.hostileObjects;
    if (!player || !hostiles) return;
    const t = afterimagesEnabled ? now() : 0; // Clock only needed for opt-in ghost sampling.
    let playerInCombat = false;
    let enemyCombatants = 0;
    for (const entity of hostiles) {
      if (!entity) continue;
      if (entity.areaId && deps.getCurrentArea?.() && entity.areaId !== deps.getCurrentArea()) continue; // Off-area cached hostiles must not frown the player or emit invisible trail meshes.
      const inCombat = hostileIsInPlayerCombat(entity);
      if (inCombat) {
        playerInCombat = true;
        enemyCombatants += 1;
      }
      if (entity.isBandit) window.BanditCombat?.setCombatExpression?.(entity, inCombat); // Bandit/Minion/Lich humanoids share this synchronous frown/resting portrait swap.
      if (!afterimagesEnabled || entity.health <= 0 || !entity.avatarRef?.group) continue; // Frown processing remains active even with ghosts off.
      const dodging = !!(entity.dodging || entity._enemyDodge); // Animals only need trail sampling while actually dodging.
      if (!entity.isBandit && !dodging) {
        if (enemyAfterimageMotion.has(entity)) {
          enemyAfterimageMotion.delete(entity);
          afterimageTravelByActor.delete(entity);
        }
        continue;
      }

      let motion = enemyAfterimageMotion.get(entity);
      if (!motion) {
        motion = { dodgeActive: false, lungeActive: false, lastDodgeAtS: -Infinity, lastLungeAtS: -Infinity };
        enemyAfterimageMotion.set(entity, motion);
      }
      const travel = updateAfterimageTravel(entity, dodging, !!entity._banditLunging); // Enemy trails use the same actual-distance scale as the player.
      if (dodging && (!motion.dodgeActive || t - motion.lastDodgeAtS >= AFTERIMAGE_FORCED_MOVE_INTERVAL_S)) {
        motion.lastDodgeAtS = t;
        spawnAfterimageForRoot(entity.avatarRef.group, 'enemy-dodge', 0, 0, distanceAfterimageIntensity(travel.dodgeTiles));
      }
      if (!dodging) motion.lastDodgeAtS = -Infinity;
      motion.dodgeActive = dodging;

      const lunging = !!entity._banditLunging;
      if (lunging && (!motion.lungeActive || t - motion.lastLungeAtS >= AFTERIMAGE_FORCED_MOVE_INTERVAL_S)) {
        motion.lastLungeAtS = t;
        spawnAfterimageForRoot(entity.avatarRef.group, 'enemy-lunge', 0, 0, distanceAfterimageIntensity(travel.lungeTiles));
      }
      if (!lunging) motion.lastLungeAtS = -Infinity;
      motion.lungeActive = lunging;
    }
    window.WorldPortraitLife?.setPlayerCombatExpression?.(playerInCombat);
    afterimageRuntimeDebug.enemyCombatants = enemyCombatants;
    afterimageRuntimeDebug.playerCombatFrown = playerInCombat;
  }

  function updateBlinkAfterimages(dt) {
    if (!afterimagesEnabled) return; // Hidden mode never runs alpha fades or pool maintenance each frame.
    const safeDt = Math.max(0, Number(dt) || 0);
    for (let i = blinkAfterimages.length - 1; i >= 0; i -= 1) {
      const record = blinkAfterimages[i];
      record.ageS += safeDt;
      if (record.ageS >= AFTERIMAGE_LIFETIME_S) {
        blinkAfterimages.splice(i, 1);
        recycleAfterimage(record);
        continue;
      }
      const fade = Math.max(0, 1 - record.ageS / AFTERIMAGE_LIFETIME_S);
      for (const entry of record.entries || []) {
        for (let m = 0; m < entry.materials.length; m += 1) entry.materials[m].opacity = entry.baseOpacities[m] * fade;
      }
    }
    afterimageRuntimeDebug.active = blinkAfterimages.length;
    pruneAfterimagePool();
  }

  function setAfterimagesEnabled(enabled) {
    const next = !!enabled; // Explicit setting choice persisted for later game launches.
    if (next === afterimagesEnabled) return afterimagesEnabled;
    afterimagesEnabled = next;
    try { localStorage.setItem(AFTERIMAGE_SETTING_KEY, next ? '1' : '0'); } catch (_) { /* Storage can be blocked. */ }
    if (!next) {
      // Off must release real resources immediately, not merely make existing ghosts invisible.
      while (blinkAfterimages.length) disposeAfterimage(blinkAfterimages.pop());
      while (afterimageEntryPool.length) disposeAfterimage({ entries: [afterimageEntryPool.pop()] });
      afterimageRuntimeDebug.active = 0;
      afterimageRuntimeDebug.pooled = 0;
      lastAfterimagePoolPruneAtS = -Infinity;
    }
    afterimageTravelByActor = new WeakMap(); // Restart velocity samples without counting all movement while disabled.
    enemyAfterimageMotion = new WeakMap(); // Restart hostile sample timers after an opt-in change.
    lastMoveAfterimageAtS = -Infinity;
    lastDodgeAfterimageAtS = -Infinity;
    lastLungeAfterimageAtS = -Infinity;
    dodgeAfterimageWasActive = false;
    lungeAfterimageWasActive = false;
    if (typeof document !== 'undefined') {
      const input = document.getElementById?.('settingCombatAfterimages');
      if (input && input.checked !== next) input.checked = next;
    }
    return next;
  }

  function bindAfterimageSettings() {
    if (typeof document === 'undefined') return;
    const input = document.getElementById?.('settingCombatAfterimages'); // Existing Visual Effects panel; available after parsing.
    if (!input) return;
    input.checked = afterimagesEnabled;
    if (input.dataset?.afterimagePreferenceBound) return;
    if (input.dataset) input.dataset.afterimagePreferenceBound = '1';
    input.addEventListener('change', () => setAfterimagesEnabled(input.checked));
  }

  function showIframeMissPopup() {
    iframeMissCount += 1;
    lastIframeMissAtMs = performance.now();
    // WorldPopupText's damage kind is the exact Float+ animation used for
    // ordinary damage numbers. A non-zero placeholder amount is required by
    // showChange's API, while `text` replaces the rendered number entirely.
    window.WorldPopupText?.showChange('damage', 1, { text: 'miss' });
  }

  function installIframeMissFeedback() {
    // Enemy combat modules all receive game.js's closure-private damagePlayer
    // through Combat.init(deps). Decorate that one injected seam before Combat
    // stores it, so a hit that intersects during invulnUntil gets the same
    // damage Float+ presentation without duplicating checks in every attack.
    const originalInit = window.Combat.init;
    if (originalInit?.__hobunjiIframeMissFeedback) return;
    const enhancedInit = function iframeMissAwareCombatInit(injectedDeps) {
      const originalDamagePlayer = injectedDeps?.damagePlayer;
      if (typeof originalDamagePlayer === 'function' && !originalDamagePlayer.__hobunjiIframeMissFeedback) {
        const iframeAwareDamagePlayer = function iframeAwareDamagePlayer(...args) {
          const player = injectedDeps.player;
          if (player && performance.now() < (Number(player.invulnUntil) || 0)) {
            showIframeMissPopup();
            if (defensiveHoldActive) {
              window.CombatAttackEvents?.defensive?.({
                attacker: player,
                weaponKey: injectedDeps.currentWeaponKey?.() || 'none',
                abilityId: 'blinkDodge',
                target: window.CombatAttackEvents?.resolveIncomingSource?.(args[1], args[2], injectedDeps) || null,
                defensiveResult: 'nearHitDodge',
                metadata: { incomingAmount: args[0], fromX: args[1], fromY: args[2] },
              }); // damagePlayer reaching this existing iframe branch is the authoritative near-hit; no second proximity test is created.
            }
            return;
          }
          return originalDamagePlayer.apply(this, args);
        };
        iframeAwareDamagePlayer.__hobunjiIframeMissFeedback = true;
        injectedDeps.damagePlayer = iframeAwareDamagePlayer;
      }
      return originalInit(injectedDeps);
    };
    enhancedInit.__hobunjiIframeMissFeedback = true;
    window.Combat.init = enhancedInit;
  }

  function updateBaseDodgeEnhancements() {
    const deps = window.Combat.deps;
    const player = deps?.player;
    if (!player) return;

    const dodging = !!player.dodging;
    if (dodging && !baseDodgeWasActive) {
      // Reuse the same non-blocking spend path as game.js's base dodge so the
      // larger cost can still overdraw into Exhausted instead of refusing the
      // action at low stamina.
      if (window.ResourceSystem) {
        window.ResourceSystem.spendStamina(player, BASE_DODGE_EXTRA_STAMINA_COST, 'dodge somersault');
      } else {
        player.stamina = Math.max(0, player.stamina - BASE_DODGE_EXTRA_STAMINA_COST);
      }

      // This is the exact procedural 360° recovery arc used when the player
      // exits prone, just time-compressed to the ordinary dodge duration so
      // the visual roll does not lengthen the dodge or increase its travel.
      window.ImpactRagdollPlayback?.beginRecoveryArc(BASE_DODGE_SOMERSAULT_DUR_S);
    }
    baseDodgeWasActive = dodging;
  }

  function installBaseDodgeEnhancements() {
    // Combat.update is already the per-frame combat seam game.js calls. Wrap
    // it once here instead of adding a second requestAnimationFrame loop or
    // reaching into game.js's closure-private performDodge implementation.
    const originalUpdate = window.Combat.update;
    if (originalUpdate?.__hobunjiBaseDodgeEnhancements) return;
    const enhancedUpdate = function enhancedCombatUpdate(dt) {
      originalUpdate(dt);
      updateBaseDodgeEnhancements();
      updateEnemyCombatPresentation();
      if (afterimagesEnabled) {
        updateForcedMovementAfterimages();
        updateBlinkAfterimages(dt);
      } // No snapshot sampling, fading or pooled-geometry pruning when disabled.
    };
    enhancedUpdate.__hobunjiBaseDodgeEnhancements = true;
    window.Combat.update = enhancedUpdate;
  }

  function register() {
    let active = false; // Used by every hold callback to distinguish an equipped hold from an inactive ability.
    let movementHeld = false; // Used to grant exactly one hop when a fresh movement input begins.
    let speedBuildS = 0; // Used by speedMul() to build speed only across one uninterrupted movement input.
    let previousInputX = 0; // Used with previousInputY to detect sudden hemisphere-crossing direction changes.
    let previousInputY = 0; // Used with previousInputX to detect sudden hemisphere-crossing direction changes.
    let pendingHop = null; // Used to preserve a reversal detected during the short anti-jitter hop cooldown.
    let nextZipAt = -99; // Used by reversal hops to retain the existing progression-controlled zip cooldown.
    let passiveDrainCarry = 0; // Used by spendPassiveDrain() to retain sub-0.1 stamina costs that ResourceSystem would otherwise round away each frame.

    // Blink Dodge deals no damage of its own, so its whole upgrade tree
    // (see combat-progression.js) is movement/stamina stat bonuses rather
    // than afflictions — read once per relevant call instead of cached,
    // same as every other ability, so a level chosen mid-hold takes effect
    // on the very next hop.
    function effects() {
      const toolKey = window.Combat.deps?.currentWeaponKey?.() || 'none';
      return window.CombatProgression?.getEffects(toolKey, 'blinkDodge') || { afflictions: {}, stats: {} };
    }

    function movementInput(deps) {
      const strength = Math.max(0, Math.min(1, Number(deps.player.inputStrength) || 0)); // Used to distinguish real movement from idle/stick noise.
      const rawX = Number(deps.player.inputX) || 0; // Used below as the game-resolved world-space movement X component.
      const rawY = Number(deps.player.inputY) || 0; // Used below as the game-resolved world-space movement Y component.
      const length = Math.hypot(rawX, rawY); // Used to normalize defensive input even if another movement system supplied a non-unit vector.
      if (strength <= MOVE_INPUT_EPSILON || length <= MOVE_INPUT_EPSILON) {
        return { active: false, x: 0, y: 0, strength: 0 };
      }
      return { active: true, x: rawX / length, y: rawY / length, strength };
    }

    function speedMul() {
      if (!active || !movementHeld) {
        blinkRuntimeDebug.speedMul = 1;
        return 1;
      }
      const stats = effects().stats; // Used to preserve the existing Brisk Footwork mastery bonus on the new speed ceiling.
      const progress = Math.min(1, speedBuildS / MOVE_SPEED_BUILD_S); // Used to map uninterrupted input time onto the authored buildup duration.
      const eased = progress * progress * (3 - 2 * progress); // Used to make the boost grow smoothly rather than snapping linearly.
      const maxMul = MOVE_SPEED_MAX_MUL * (1 + (stats.walkSpeedMul || 0)); // Used as this tool's mastery-adjusted maximum movement multiplier.
      const multiplier = 1 + (maxMul - 1) * eased; // Used by Combat.getMovementSpeedMul() in game.js's normal locomotion path.
      blinkRuntimeDebug.speedBuildProgress = progress;
      blinkRuntimeDebug.speedMul = multiplier;
      return multiplier;
    }

    function passiveDrainPerS() {
      const idleDrainMul = 1 + (effects().stats.idleDrainMul || 0); // Used to preserve the existing Blink stamina-efficiency progression choice.
      const movementMul = movementHeld ? speedMul() : 1; // Used to scale passive cost with the live built movement boost while stationary hold stays at baseline.
      const drainPerS = PASSIVE_DRAIN_BASE_PER_S * idleDrainMul * movementMul; // Used by spendPassiveDrain() as the exact continuous drain rate for this frame.
      blinkRuntimeDebug.passiveDrainPerS = drainPerS;
      return drainPerS;
    }

    function spendPassiveDrain(deps, dt) {
      const safeDt = Math.max(0, Number(dt) || 0); // Used to keep a malformed frame delta from adding negative or NaN stamina debt.
      passiveDrainCarry += passiveDrainPerS() * safeDt;
      const quanta = Math.floor((passiveDrainCarry + 1e-9) / PASSIVE_DRAIN_QUANTUM); // Used to convert accumulated fractional cost into stable tenth-point ResourceSystem spends.
      if (quanta > 0) {
        const spendAmount = quanta * PASSIVE_DRAIN_QUANTUM; // Used as the authored amount passed through normal stamina perks/alchemy/affliction handling.
        passiveDrainCarry = Math.max(0, passiveDrainCarry - spendAmount);
        if (window.ResourceSystem) {
          window.ResourceSystem.spendStamina(deps.player, Math.min(deps.player.stamina, spendAmount), 'Blink Dodge (passive)', { actionKind: 'blinkPassive' });
        } else {
          deps.player.stamina = Math.max(0, deps.player.stamina - Math.min(deps.player.stamina, spendAmount));
        }
      }
      blinkRuntimeDebug.passiveDrainCarry = passiveDrainCarry;
    }

    function resetMovementInputState() {
      movementHeld = false;
      speedBuildS = 0;
      previousInputX = 0;
      previousInputY = 0;
      pendingHop = null;
      blinkRuntimeDebug.movementHeld = false;
      blinkRuntimeDebug.speedBuildS = 0;
      blinkRuntimeDebug.speedBuildProgress = 0;
      blinkRuntimeDebug.speedMul = 1;
      blinkRuntimeDebug.passiveDrainPerS = PASSIVE_DRAIN_BASE_PER_S * (1 + (effects().stats.idleDrainMul || 0));
      blinkRuntimeDebug.inputDot = null;
      blinkRuntimeDebug.pendingReversal = false;
    }

    function performHop(deps, input, reason, ignoreCooldown = false) {
      const t = now(); // Used to enforce the old mastery-controlled zip cooldown only between continuous-input reversal hops.
      if (!ignoreCooldown && t < nextZipAt) return false;

      const stats = effects().stats; // Used for the existing Blink Dodge distance/cost/iframe/cooldown progression choices.
      const zipDistancePx = ZIP_DISTANCE_PX * (1 + (stats.zipDistanceMul || 0)); // Used as the one-hop displacement magnitude.
      const startX = deps.player.x; // Used with startY to derive the actual collision-clamped hop displacement for the frozen afterimage burst.
      const startY = deps.player.y; // Used with startX to derive the actual collision-clamped hop displacement for the frozen afterimage burst.
      const rs = window.ResourceSystem; // The hop's input already carries Demented steering; compose its dodge distance exactly once.
      const mobility = rs?.movementMultiplier?.(deps.player, 'dodge') ?? 1;
      const payment = rs?.spendStamina(deps.player, ZIP_COST * (1 + (stats.zipCostMul || 0)), 'Blink Dodge hop', { actionKind: 'combatDodge', abilityId: 'blinkDodge' }); // Pay once before computing the actual instant dodge budget.
      const panicMul = payment?.panicSpent > 0 ? (window.FeyIllusions?.dodgeTravelMultiplier?.(deps.player) || 1) : 1;
      const travelPx = zipDistancePx * mobility * panicMul; // One scalar; no additional movement loop.
      const motion = rs?.composeMovement?.(deps.player, input.x * travelPx, input.y * travelPx, { mode: 'dodge', scalarApplied: true, rotationApplied: true, reference: travelPx, dt: .2 }); // Instant hop uses a nominal 0.2-second exertion for Footing, independent of frame time.
      const desiredX = deps.player.x + (motion?.x ?? input.x * travelPx);
      const desiredY = deps.player.y + (motion?.y ?? input.y * travelPx);
      const panic = panicMul > 1 ? window.FeyIllusions : null; // Ordinary Blink keeps its authored endpoint behavior.
      if (panic && window.SweptMove?.sweptMove) {
        const swept = window.SweptMove.sweptMove(startX,startY,desiredX,desiredY,deps.canPlayerOccupy,true);
        deps.player.x=swept.x; deps.player.y=swept.y;
        panic.onDodgeStep?.(deps.player,startX,startY,swept.x,swept.y);
        if (swept.blockedX || swept.blockedY) {
          const collision=deps.describeFeyDodgeCollision?.(deps.player,swept,(Number(deps.TILE)||64)*.32,input.x,input.y)||{};
          panic.onDodgeBlocked?.(deps.player,{...collision,remainingPx:Math.hypot(desiredX-swept.x,desiredY-swept.y)});
        }
      } else {
        if (deps.canPlayerOccupy(desiredX, deps.player.y)) deps.player.x = desiredX;
        if (deps.canPlayerOccupy(deps.player.x, desiredY)) deps.player.y = desiredY;
        panic?.onDodgeStep?.(deps.player,startX,startY,deps.player.x,deps.player.y);
      }
      if (panic) panic.endDodge?.(deps.player); // Instant contact sequence has no frame-owned roll state.
      if (motion?.wind) rs.commitMovement?.(deps.player, motion, Math.min(1, Math.hypot(deps.player.x - startX, deps.player.y - startY) / Math.max(.00001, Math.hypot(motion.x, motion.y))));
      const tilePx = Math.max(1, Number(deps.TILE) || 64); // Converts the player's pixel-space hop displacement into the Three.js world-space X/Z used by the portrait mesh.
      spawnHopAfterimages((deps.player.x - startX) / tilePx, (deps.player.y - startY) / tilePx);
      const travel = afterimageTravelByActor.get(deps.player); // Exclude the instantaneous hop from a concurrent ordinary roll/lunge's distance.
      if (travel) { travel.x = deps.player.x; travel.y = deps.player.y; }
      lastMoveAfterimageAtS = t; // The hop burst already owns this instant; delay the normal locomotion sampler so it cannot stack a redundant fourth portrait at the origin.

      // Never refuses for lack of stamina — overspending pushes into
      // Exhausted instead (see resource-system.js's spendStamina), same as
      // this game's base dodge (game.js's performDodge).
      // Stamina was committed before the native hop above.
      const invulnMs = ZIP_INVULN_S * (1 + (stats.invulnMul || 0)) * 1000; // Used to extend the player's shared iframe deadline for this hop.
      deps.player.invulnUntil = Math.max(deps.player.invulnUntil || 0, performance.now() + invulnMs);
      nextZipAt = t + ZIP_COOLDOWN_S * (1 + (stats.zipCooldownMul || 0));

      window.CombatVocalizations?.playDodge?.(deps.player);
      blinkRuntimeDebug.hopCount += 1;
      window.CombatTutorial?.observe?.('blink', { abilityId: 'blinkDodge' });
      blinkRuntimeDebug.lastHopReason = reason;
      blinkRuntimeDebug.lastHopAtMs = performance.now();
      return true;
    }

    function flushPendingHop(deps) {
      if (!pendingHop || now() < nextZipAt) return;
      const hop = pendingHop; // Used once here so clearing the queue cannot discard the stored reversal vector before the hop consumes it.
      pendingHop = null;
      blinkRuntimeDebug.pendingReversal = false;
      performHop(deps, hop, hop.reason);
    }

    function stopHold(message) {
      const wasActive = active; // Used to avoid duplicate end toasts if stamina already dropped the hold on a previous frame.
      active = false;
      defensiveHoldActive = false;
      resetMovementInputState();
      passiveDrainCarry = 0;
      blinkRuntimeDebug.passiveDrainCarry = 0;
      blinkRuntimeDebug.active = false;
      lastMoveAfterimageAtS = -Infinity;
      window.ResourceSystem?.setStaminaRegenBlocked?.(window.Combat.deps?.player, STAMINA_REGEN_BLOCK_SOURCE, false);
      window.Combat.setMovementSpeedMul(null);
      if (wasActive && message) window.Combat.deps.showToast(message, false);
    }

    function onHoldStart() {
      active = true;
      defensiveHoldActive = true;
      resetMovementInputState();
      passiveDrainCarry = 0;
      nextZipAt = -99;
      blinkRuntimeDebug.passiveDrainCarry = 0;
      blinkRuntimeDebug.active = true;
      lastMoveAfterimageAtS = -Infinity;
      window.ResourceSystem?.setStaminaRegenBlocked?.(window.Combat.deps?.player, STAMINA_REGEN_BLOCK_SOURCE, true);
      window.Combat.setMovementSpeedMul(speedMul);
      window.Combat.deps.showToast('Blink Dodge active: hop, build speed, reverse sharply to hop again.', true);
    }

    function onHoldUpdate(_slot, dt) {
      if (!active) return;
      const deps = window.Combat.deps; // Used for the live player, collision checks, and toast path throughout this hold tick.
      const input = movementInput(deps); // Used by the one-hop input edge, speed buildup, and reversal detector below.
      if (!input.active) {
        resetMovementInputState();
        spendPassiveDrain(deps, dt);
        if (deps.player.stamina <= 0) stopHold('Blink Dodge dropped: stamina empty.');
        return;
      }

      if (!movementHeld) {
        movementHeld = true;
        previousInputX = input.x;
        previousInputY = input.y;
        blinkRuntimeDebug.movementHeld = true;
        blinkRuntimeDebug.inputDot = null;
        // A fresh movement press always earns its one hop. Releasing movement
        // deliberately resets the speed buildup, so rapid tapping cannot keep
        // the fast locomotion state even though each press can still blink.
        performHop(deps, input, 'input-start', true);
      } else {
        flushPendingHop(deps);
        const inputDot = previousInputX * input.x + previousInputY * input.y; // Used to detect a single-frame crossing into the opposite input hemisphere.
        blinkRuntimeDebug.inputDot = inputDot;
        if (inputDot < REVERSAL_DOT_THRESHOLD) {
          if (!performHop(deps, input, 'hemisphere-reversal')) {
            pendingHop = { x: input.x, y: input.y, reason: 'hemisphere-reversal' };
            blinkRuntimeDebug.pendingReversal = true;
          }
        }
        previousInputX = input.x;
        previousInputY = input.y;
      }

      speedBuildS = Math.min(MOVE_SPEED_BUILD_S, speedBuildS + Math.max(0, Number(dt) || 0));
      blinkRuntimeDebug.speedBuildS = speedBuildS;
      speedMul(); // Keeps the mobile debug snapshot current even before game.js asks Combat for this frame's movement multiplier.
      maybeSpawnMovementAfterimage(input);
      spendPassiveDrain(deps, dt);
      if (deps.player.stamina <= 0) stopHold('Blink Dodge dropped: stamina empty.');
    }

    function onHoldEnd() {
      stopHold('Blink Dodge ended.');
    }

    window.Combat.abilities.register('blinkDodge', { label: 'Blink Dodge', slotFamily: 'hold', category: 'defensiveHold', onHoldStart, onHoldUpdate, onHoldEnd });
  }

  window.HobunjiDodgeFeedback = Object.freeze({
    afterimagesEnabled: () => afterimagesEnabled, // Used by Settings and manual mobile performance comparisons.
    setAfterimagesEnabled, // Toggle without a reload; disabling actively disposes all previous ghosts.
    getDebug() {
      const player = window.Combat?.deps?.player;
      const remainingIframeMs = player
        ? Math.max(0, (Number(player.invulnUntil) || 0) - performance.now())
        : 0;
      return {
        iframeMissCount,
        lastIframeMissAtMs,
        remainingIframeMs,
        dodging: !!player?.dodging,
        blink: {
          ...blinkRuntimeDebug,
          afterimages: {
            ...afterimageRuntimeDebug,
            enabled: afterimagesEnabled,
            supported: !!window.THREE,
            motion: {
              dodging: dodgeAfterimageWasActive,
              lunging: lungeAfterimageWasActive,
              lastDodgeSampleAtMs: Number.isFinite(lastDodgeAfterimageAtS) ? lastDodgeAfterimageAtS * 1000 : null,
              lastLungeSampleAtMs: Number.isFinite(lastLungeAfterimageAtS) ? lastLungeAfterimageAtS * 1000 : null,
            },
          },
          tuning: {
            speedBuildS: MOVE_SPEED_BUILD_S,
            maxSpeedMul: MOVE_SPEED_MAX_MUL,
            passiveDrainBasePerS: PASSIVE_DRAIN_BASE_PER_S,
            passiveDrainQuantum: PASSIVE_DRAIN_QUANTUM,
            reversalDotThreshold: REVERSAL_DOT_THRESHOLD,
            hopCooldownS: ZIP_COOLDOWN_S,
            afterimageIntensityPerTile: AFTERIMAGE_BASE_OPACITY * AFTERIMAGE_REGULAR_INTENSITY_PER_TILE,
            blinkHopIntensityPerTile: AFTERIMAGE_BASE_OPACITY,
            afterimageLifetimeS: AFTERIMAGE_LIFETIME_S,
            afterimageMoveIntervalS: AFTERIMAGE_MOVE_INTERVAL_S,
            afterimageForcedMoveIntervalS: AFTERIMAGE_FORCED_MOVE_INTERVAL_S,
            afterimageHopSamples: AFTERIMAGE_HOP_SAMPLES,
            afterimageMaxActive: AFTERIMAGE_MAX_ACTIVE,
            afterimageMaxPerRoot: AFTERIMAGE_MAX_PER_ROOT,
            afterimageDecimateCells: AFTERIMAGE_DECIMATE_CELLS,
            afterimageMaxPooledEntries: AFTERIMAGE_MAX_POOLED_ENTRIES,
            afterimagePoolIdleS: AFTERIMAGE_POOL_IDLE_S,
          },
        },
      };
    },
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener?.('DOMContentLoaded', bindAfterimageSettings, { once: true });
    else bindAfterimageSettings();
  }
  installIframeMissFeedback();
  installBaseDodgeEnhancements();
  register();
})();
