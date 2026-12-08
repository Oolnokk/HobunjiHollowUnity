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
  let distanceTiles = DEFAULT_DISTANCE_TILES;
  let cache = { scene: null, root: null, at: -Infinity };
  const hiddenHistory = new WeakMap(); // Per-chunk hysteresis, independent of logical visibility.
  let activeRestore = null;
  const stats = { frames: 0, chunks: 0, hidden: 0, hiddenTriangles: 0, area: null };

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

  function restore() {
    const release = activeRestore;
    activeRestore = null;
    release?.();
  }

  function suspendForRender(scene, camera, playerPosition, area, mistActive = true) {
    restore(); // An interrupted frame cannot leave chunks hidden.
    stats.hidden = stats.hiddenTriangles = stats.chunks = 0;
    stats.area = area || null;
    if (!enabled || !mistActive || !CLOUD_FOREST_AREAS.has(area) || !scene?.isScene) return null;
    if (!Number.isFinite(playerPosition?.x) || !Number.isFinite(playerPosition?.z)) return null;
    const root = findRoot(scene);
    if (!root || root.visible === false || root.userData?.environmentSurfaceMode !== 'slush') return null;
    const camElements = camera?.matrixWorld?.elements;
    const camX = camElements ? camElements[12] : playerPosition.x;
    const camZ = camElements ? camElements[14] : playerPosition.z;
    const hidden = [];
    const chunks = root.children;
    stats.frames++;
    stats.chunks = chunks.length;
    for (let i = 0; i < chunks.length; i++) {
      const mesh = chunks[i];
      if (!mesh.isMesh || mesh.visible === false) continue; // Never unhide something hidden by its owner.
      const box = mesh.geometry?.boundingBox; // Chunk vertices are absolute world coordinates (identity root).
      if (!box) continue;
      const limit = distanceTiles - (hiddenHistory.get(mesh) ? HYSTERESIS_TILES : 0);
      const hide = boxDistance(box, playerPosition.x, playerPosition.z) > limit && boxDistance(box, camX, camZ) > limit;
      hiddenHistory.set(mesh, hide);
      if (!hide) continue;
      mesh.visible = false;
      hidden.push(mesh);
      stats.hiddenTriangles += (mesh.geometry.attributes.position?.count || 0) / 3;
    }
    stats.hidden = hidden.length;
    if (!hidden.length) return null;
    activeRestore = () => { for (let i = 0; i < hidden.length; i++) hidden[i].visible = true; };
    return restore;
  }

  function setEnabled(value) {
    enabled = value !== false;
    if (!enabled) restore();
    return enabled;
  }

  function setDistanceTiles(value) {
    const n = Number(value);
    if (Number.isFinite(n)) distanceTiles = Math.max(MIN_DISTANCE_TILES, Math.min(MAX_DISTANCE_TILES, Math.round(n)));
    return distanceTiles;
  }

  window.SlushDistanceLimit = Object.freeze({
    suspendForRender, setEnabled, setDistanceTiles, reset: restore,
    isEnabled: () => enabled,
    getDistanceTiles: () => distanceTiles,
    DEFAULT_DISTANCE_TILES, MIN_DISTANCE_TILES, MAX_DISTANCE_TILES,
    snapshot: () => ({ ...stats, enabled, distanceTiles, hysteresisTiles: HYSTERESIS_TILES, renderOnly: true }),
  });
})();
