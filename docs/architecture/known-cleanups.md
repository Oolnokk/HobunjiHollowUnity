# Known cleanups (noted, not fixed)

Redundant or wasteful code found while working on the WebGPU migration and the
wilderness entrances. None of these produce a wrong frame today. Each entry says
where it is and what the fix would be. Delete an entry when it is fixed.

## Rendering

- **The WebGL ruin mask clears the stencil twice per skeleton draw.**
  `js/combat/combat-minion.js` (`installRuinFrontOcclusion`, the
  `renderer.clear(false,false,true)` before and after the mask), and again for
  the outline pass. The WebGPU branch of the same function already releases the
  bit with a second `ZeroStencilOp` draw of the front-art silhouette, which
  touches only those pixels. The WebGL branch could do the same.
- **Textures are flagged `needsUpdate` before their image has loaded.**
  Seen on ruin seal and glyph decals. The likely places are the
  `TextureLoader().load` calls in `js/furniture-pattern-surfaces.js` (ruin
  signal texture), `js/dev-random-ruin-ceiling-target-visuals.js` and
  `js/climb-surfaces.js` (ruin ladder rune). WebGPU now binds a default texture
  while the image is missing (`scripts/three-vendor/entry-webgpu.js`), so it
  only costs a wasted upload attempt and a warning. Fix: set the flag in the
  loader's `onLoad`.
- **Leftover r128 `skinning` / `morphTargets` material options.** three r187
  derives both from the mesh and warns
  "`'skinning' is not a property of THREE.MeshBasicMaterial`" on every such
  material. Sites: `js/world-render-pipeline.js`, `js/combat/combat-minion.js`,
  `js/combat/combat-blink-dodge.js`, `js/procedural-pants-rig-apply.js`,
  `js/root-snare-player-tear.js`, `js/root-snare-toss.js`,
  `js/flying-animal-rig.js`, `js/perception-mask-renderer.js`,
  `js/png-plane-avatar.js` (`js/GLTFLoader.js` is the old vendored loader). Fix:
  delete the options; the materials still need to be cloned per skinned mesh
  where they are today.
- **Two renderer wrappers still sit above the RenderHooks base:**
  `js/held-object-render-order.js` (held-object replay passes) and
  `js/outline-render-performance.js` (matrix reuse). Every presentation hook
  already uses `RenderHooks.register`. These two draw extra passes around the
  native draw, which RenderHooks cannot express (it runs code before and after a
  draw, not around it). Moving them means adding an "around" stage to
  `js/render-hooks.js`. The other `prototype.render =` assignments in `js/` are
  fallbacks for tool pages that do not load `render-hooks.js`.
- **Raw-GL debug features with no WebGPU path:** listed under "Direct GL that
  still has no WebGPU path" in [webgpu-migration.md](webgpu-migration.md).

## Paths and terrain

- **Some path bricks sit at y = 0**, 5–7 m underground. A sampling probe found
  the first sampled brick of some chunks' second instanced mesh at height 0. The
  cause and the count are unknown; they are invisible but still drawn. Check
  after the move to `js/path-brick-builder.js`, which now builds every paved
  path.
- **Two near-copies of the Cloud Forest north-cliff removal.**
  `removeCloudForestNorthBoundaryCliffs` in `js/border-terrain.js` is exported
  only for `scripts/test-background-scenery.js`. The live one is
  `removeCloudForestNorthCliffs` in `js/cloud-forest-runtime.js`. Point the test
  at the runtime and delete the border-terrain copy.
- **Modules redefine `window.BorderTerrain` without chaining earlier hooks.**
  `js/natural-surface-materials.js`, `js/farm-cliff-rock-outline.js`,
  `js/surface-stretch-uv-furniture.js`, `js/wilderness-cliff-surface-parity.js`,
  `js/northern-cliffs-plateau-backdrop.js` and
  `js/western-slope-mountain-backdrops.js` each install their own accessor or
  deferred hook. A setter-based wrapper installed earlier is silently dropped;
  that is how the old Cloud Forest scenery wrapper never ran. A shared
  "patch when defined" helper would remove the hazard.
- **The merged-grid entrance trim logs `zoneId: null`.**
  `WildernessEntryCorridor.applyMergedTiles` is called from
  `TerrainPreview.buildMergedZoneGrid`, which does not know the zone id. Log
  text only.

## Foliage generator bridge

- `js/foliage-furniture-renderer.js` runs the V27 foliage editor page in a
  hidden iframe. It now shares the game's three.js and no longer renders, but
  the page still runs its whole editor boot: building its sidebar, building a
  preview tree, and saving its parameters to `localStorage` under its `FG_*`
  keys on the game's origin. A headless build entry point in V27, or an
  extraction of its generator into `js/`, would remove the iframe entirely.
