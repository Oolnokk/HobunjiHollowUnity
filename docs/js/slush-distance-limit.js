// Render scope 'slush-distance-limit' (registered in js/world-render-pipeline.js).
//
// Coldmuck slush caps every walkable tile of a zone: ~35k tiles in the Cloud
// Forest, split by js/environment-surface-micro-plateau.js into ~170 chunk
// meshes of 16x16 tiles (~175k triangles). Every one of them is walked and
// frustum-tested in each of the ~17 native renders of a frame (main pass,
// held-object/x-ray replays, depth and outline passes), and the in-view ones
// are drawn in each. In the Cloud Forest the mist hides the far slush anyway,
// so chunks farther than the draw distance from both the player and the
// camera are hidden for the whole world render and restored afterwards.
//
// Render-only: logical visibility, the camera solver (cameraSurfaceYAt),
// projections and tile edits are untouched. Snow is never limited, and
// outside the Cloud Forest nothing is hidden.
(() => {
  'use strict';
  if (window.SlushDistanceLimit) return;

  const DEFAULT_DISTANCE_TILES = 64; // Keep visible midground covered even when mist is weak.
  const MIN_DISTANCE_TILES = 48; // Also clamps older, overly aggressive persisted settings.
  const MAX_DISTANCE_TILES = 128;
  const HYSTERESIS_TILES = 4; // A hidden chunk reappears this many tiles before the hide threshold.
  const ROOT_NAME = 'hobunji_environment_surface_micro_plateau_slush'; // Built by environment-surface-micro-plateau.js.
  const ROOT_LOOKUP_MS = 500; // Root search cadence while no slush root is attached.
  const CLOUD_FOREST_AREAS = new Set(['map_southern_cloud_forest', 'map_opening_cloud_forest']); // Same maps as cloud-forest-fog.js's isCloudForestMap.

  let enabled = true;
  let predictiveEnabled = false; // Opt-in until matched native-device measurements.
  let certificate = null; // One static producer cohort, not a per-chunk expiry scan.
  let distanceTiles = DEFAULT_DISTANCE_TILES;
  let cache = { scene: null, root: null, at: -Infinity };
  const hiddenHistory = new WeakMap(); // Per-chunk hysteresis, independent of logical visibility.
  let activeRestore = null;
  const stats = { frames: 0, chunks: 0, hidden: 0, hiddenTriangles: 0, area: null,
    predictiveReuses: 0, predictiveChecksAvoided: 0, predictiveScans: 0, scopeFailures: 0 }; // Cumulative mobile counters, not GPU time.

  function findRoot(scene) {
    const now = performance.now();
    const root = cache.root;
    if (cache.scene === scene && root && root.parent === scene) return root;
    if (cache.scene === scene && !root && now - cache.at < ROOT_LOOKUP_MS) return null;
    let found = null;
    const kids = scene.children;
    for (let i = 0; i < kids.length; i++) if (kids[i].name === ROOT_NAME) { found = kids[i]; break; }
    cache = { scene, root: found, at: now };
    return found;
  }

  // Nearest XZ distance from a point to an axis-aligned box (world units are tiles).
  function boxDistance(box, x, z) {
    const dx = x < box.min.x ? box.min.x - x : x > box.max.x ? x - box.max.x : 0;
    const dz = z < box.min.z ? box.min.z - z : z > box.max.z ? z - box.max.z : 0;
    return Math.sqrt(dx * dx + dz * dz);
  }

  function restore() { activeRestore?.(); }

  function hideMesh(mesh,hidden) {
    if (mesh.visible === false) return; // Do not restore an owner-hidden chunk.
    const triangles = (mesh.geometry?.attributes?.position?.count || 0) / 3; // Read before visibility writes; the legacy owner may be incomplete.
    hidden.push(mesh);
    mesh.visible = false;
    stats.hiddenTriangles += triangles;
  }

  function finiteXZBox(box) {
    return Number.isFinite(box?.min?.x) && Number.isFinite(box?.min?.z) &&
      Number.isFinite(box?.max?.x) && Number.isFinite(box?.max?.z) &&
      box.min.x <= box.max.x && box.min.z <= box.max.z;
  }

  function withinBudget(x,z,anchorX,anchorZ,budget) {
    // Expire at the boundary; a tiny guard absorbs normal rounding in tile coordinates.
    return budget === Infinity || Math.hypot(x-anchorX,z-anchorZ) < budget - 1e-7;
  }

  function suspendForRender(scene, camera, playerPosition, area, mistActive = true) {
    restore(); // An interrupted frame cannot leave chunks hidden.
    stats.hidden = stats.hiddenTriangles = stats.chunks = 0;
    stats.area = area || null;
    if (!enabled || !mistActive || !CLOUD_FOREST_AREAS.has(area) || !scene?.isScene ||
        !Number.isFinite(playerPosition?.x) || !Number.isFinite(playerPosition?.z)) {
      certificate = null; // Do not retain disposed scene geometry through a long interior visit.
      if (cache.scene || cache.root) cache = { scene: null, root: null, at: -Infinity };
      return null;
    }
    const root = findRoot(scene);
    if (!root || root.visible === false || root.userData?.environmentSurfaceMode !== 'slush') {
      certificate = null;
      return null;
    }
    const camElements = camera?.matrixWorld?.elements;
    const camX = camElements ? camElements[12] : playerPosition.x;
    const camZ = camElements ? camElements[14] : playerPosition.z;
    const hidden = [];
    const chunks = root.children;
    stats.frames++;
    stats.chunks = chunks.length;
    // Establish recovery before any visibility writes; an exception cannot strand chunks.
    const release = () => {
      if (activeRestore !== release) return;
      activeRestore = null;
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
    };
    activeRestore = release;
    try {
      const revision = predictiveEnabled ? window.EnvironmentSurfaceMicroPlateau?.slushXZRevision?.(root) : null;
      const px = playerPosition.x, pz = playerPosition.z;
      const canCertify = Number.isSafeInteger(revision) && Number.isFinite(camX) && Number.isFinite(camZ);
      const prior = certificate;
      if (canCertify && prior && prior.root === root && prior.area === area && prior.revision === revision &&
          prior.count === chunks.length && prior.children === chunks && prior.distance === distanceTiles &&
          withinBudget(px,pz,prior.px,prior.pz,prior.playerBudget) &&
          withinBudget(camX,camZ,prior.camX,prior.camZ,prior.cameraBudget)) {
        // Hidden decisions require both centers; visible decisions need only one.
        // Visit only the chunks that may need temporary render visibility writes.
        stats.predictiveReuses++;
        stats.predictiveChecksAvoided += chunks.length;
        for (const mesh of prior.hidden) hideMesh(mesh,hidden);
      } else {
        certificate = null;
        if (predictiveEnabled) stats.predictiveScans++;
        let valid = canCertify, playerBudget = Infinity, cameraBudget = Infinity;
        for (let i = 0; i < chunks.length; i++) {
          const mesh = chunks[i];
          if (!mesh.isMesh || mesh.visible === false) { valid = false; continue; }
          const box = mesh.geometry?.boundingBox; // Absolute XZ coordinates, identity producer root.
          if (!box) { valid = false; continue; }
          if (valid && (!mesh.userData?.environmentSurfaceMicroPlateau || !finiteXZBox(box))) valid = false;
          const limit = distanceTiles - (hiddenHistory.get(mesh) ? HYSTERESIS_TILES : 0);
          const pd = boxDistance(box,px,pz);
          const cd = valid || pd > limit ? boxDistance(box,camX,camZ) : 0; // Retain legacy short-circuit without a proof.
          const hide = pd > limit && cd > limit;
          hiddenHistory.set(mesh,hide);
          if (valid) {
            // Budget against the NEXT decision's hysteresis threshold, not the current threshold.
            if (hide) {
              playerBudget = Math.min(playerBudget,pd-(distanceTiles-HYSTERESIS_TILES));
              cameraBudget = Math.min(cameraBudget,cd-(distanceTiles-HYSTERESIS_TILES));
            } else if (pd <= cd) playerBudget = Math.min(playerBudget,distanceTiles-pd);
            else cameraBudget = Math.min(cameraBudget,distanceTiles-cd);
          }
          if (hide) hideMesh(mesh,hidden);
        }
        if (valid) certificate = {root,area,revision,children:chunks,count:chunks.length,distance:distanceTiles,
          px,pz,camX,camZ,playerBudget,cameraBudget,hidden:hidden.slice()}; // Copy only on proof renewal.
      }
      stats.hidden = hidden.length;
      if (!hidden.length) { release(); return null; }
      return release;
    } catch (error) {
      certificate = null;
      stats.scopeFailures++;
      release();
      stats.hidden = stats.hiddenTriangles = 0;
      throw error; // Existing world pipeline reports the failure and continues drawing.
    }
  }

  function setEnabled(value) {
    const next = value !== false;
    if (next !== enabled) certificate = null;
    enabled = next;
    if (!enabled) restore();
    return enabled;
  }

  function setDistanceTiles(value) {
    const n = Number(value);
    if (Number.isFinite(n)) {
      const next = Math.max(MIN_DISTANCE_TILES, Math.min(MAX_DISTANCE_TILES, Math.round(n)));
      if (next !== distanceTiles) certificate = null;
      distanceTiles = next;
    }
    return distanceTiles;
  }

  window.SlushDistanceLimit = Object.freeze({
    suspendForRender, setEnabled, setDistanceTiles,
    reset() { restore(); certificate = null; cache = { scene: null, root: null, at: -Infinity }; },
    setPredictiveEnabled(value) { const next = !!value; if (next !== predictiveEnabled) certificate = null; predictiveEnabled = next; return predictiveEnabled; },
    isEnabled: () => enabled,
    getDistanceTiles: () => distanceTiles,
    DEFAULT_DISTANCE_TILES, MIN_DISTANCE_TILES, MAX_DISTANCE_TILES,
    snapshot: () => ({ ...stats, enabled, predictiveEnabled, distanceTiles, hysteresisTiles: HYSTERESIS_TILES, renderOnly: true }),
  });
})();
