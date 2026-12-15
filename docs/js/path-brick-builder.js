// Shared WallBuilder for every paved-path brick surface: playable path chunks
// (game.js / terrain-geometry.js / farm-path-bricks.js), town background-scenery
// route continuations (border-terrain.js) and the Cloud Forest entrance road
// (cloud-forest-runtime.js). They all pave with wallrecipe2.json under the same
// carved-stone tint, so one builder, one GLB load and one recipe fetch serve them.
// Building walls keep their own WallBuilder (different tint; see game.js's
// houseWallBuilder): build() hands every instance the builder's one material.
(function (root) {
  'use strict';
  if (!root || root.PathBrickBuilder) return;

  const RECIPE_ID = 'town_path_surface';
  const RECIPE_URL = 'assets/models/recipes/walls/wallrecipe2.json';
  const STYLE = Object.freeze({
    pathWidth: 3.25,
    edgeTolerance: 0.05,
    wallRecipeId: RECIPE_ID,
    unitMult: 0.55,
    densityMult: 1,
    rockScale: 1.15,
    preScale: Object.freeze([1, 1, 0.32]),
    brickJitter: Object.freeze({ rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 }),
    texture: 'assets/textures/carved_smooth.png',
    tint: '#545039',
  });

  let builder = null;
  let readyPromise = null;

  function getBuilder() {
    if (builder) return builder;
    const WB = root.WallBuilder;
    if (typeof WB !== 'function') return null;
    builder = new WB({ glbBasePath: 'assets/models/' });
    return builder;
  }

  // Resolves with the builder once its GLB, recipe and tint are in place. A
  // failure clears the cache so the next caller retries.
  function ensureReady() {
    if (readyPromise) return readyPromise;
    const b = getBuilder();
    if (!b) return Promise.reject(new Error('WallBuilder unavailable'));
    readyPromise = Promise.all([
      b.loadDefaultGlb(),
      fetch(RECIPE_URL).then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status} fetching wallrecipe2.json`);
        return r.json();
      }),
    ]).then(([, recipe]) => {
      b.addRecipe(RECIPE_ID, recipe);
      b.tintDefaultGlb(STYLE.texture, STYLE.tint);
      return b;
    }).catch(error => {
      readyPromise = null;
      throw error;
    });
    return readyPromise;
  }

  function buildOptions(style = STYLE) {
    return {
      usePlaceholder: true,
      unitMult: style.unitMult ?? STYLE.unitMult,
      densityMult: style.densityMult ?? STYLE.densityMult,
      rockScale: style.rockScale ?? STYLE.rockScale,
      preScale: (style.preScale || STYLE.preScale).slice(),
      brickJitter: { ...(style.brickJitter || STYLE.brickJitter) },
    };
  }

  // Paves a world-space rectangle in chunkSize squares, keeps the bricks whose
  // centre passes keep(x, z), and lifts each kept brick by lift(x, z) so it
  // rides the terrain. Returns the non-empty chunk groups; the caller adds them
  // to its scene and owns their disposal (WallBuilder.disposeGroup).
  // Call only after ensureReady() has resolved.
  function buildProjectedChunks({ minX, maxX, minZ, maxZ, baseY = 0.01, keep, lift, name = 'PathBrickSurfaceChunk', panelId = 'path_surface_chunk', chunkSize = 10, style = STYLE }) {
    const THREE = root.THREE;
    const b = getBuilder();
    if (!THREE || !b) return [];
    const groups = [];
    const opts = buildOptions(style);
    const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    const size = chunkSize, y = baseY;
    for (let cz = Math.floor(minZ / size) * size; cz < maxZ; cz += size) {
      for (let cx = Math.floor(minX / size) * size; cx < maxX; cx += size) {
        const panel = {
          id: panelId, width: size, height: size, wallRecipeId: RECIPE_ID,
          position: [cx + size / 2, y, cz + size / 2], rotationDeg: [0, 0, 0],
          corners: [[cx, y, cz + size], [cx + size, y, cz + size], [cx + size, y, cz], [cx, y, cz]],
        };
        const group = b.build([panel], { ...opts, preScale: opts.preScale.slice(), brickJitter: { ...opts.brickJitter } });
        group.name = name;
        let anyKept = false;
        group.traverse(o => {
          if (!o?.isInstancedMesh) return;
          const n = o.count;
          let kept = 0;
          for (let i = 0; i < n; i++) {
            o.getMatrixAt(i, m); m.decompose(p, q, s);
            if (keep && !keep(p.x, p.z)) continue;
            if (lift) p.y += lift(p.x, p.z);
            m.compose(p, q, s);
            if (kept !== i) o.setMatrixAt(kept, m);
            kept++;
          }
          o.count = kept;
          o.instanceMatrix.needsUpdate = true;
          o.castShadow = true;
          o.receiveShadow = true;
          if (kept) anyKept = true;
        });
        if (!anyKept) {
          try { root.WallBuilder.disposeGroup(group); } catch (_) {}
          continue;
        }
        groups.push(group);
      }
    }
    return groups;
  }

  root.PathBrickBuilder = Object.freeze({
    RECIPE_ID,
    STYLE,
    builder: getBuilder,
    ensureReady,
    buildOptions,
    buildProjectedChunks,
  });
})(typeof window !== 'undefined' ? window : globalThis);
