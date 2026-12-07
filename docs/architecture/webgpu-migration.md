# WebGPU migration

Goal: render the game with three.js `WebGPURenderer` (WebGPU, with its automatic
WebGL2 fallback on browsers without WebGPU), without changing how anything looks.

`WebGPURenderer` exists only in current three.js, runs only node materials (TSL),
and exposes no raw GL. The game was written against three.js r128 with ~130
hand-written GLSL shader sites and a few direct GL calls, so the move happens
in three stages. Every stage ships on its own.

| Stage | What | Status |
|---|---|---|
| 1 | Upgrade three.js r128 → current, still on `WebGLRenderer` | **done** (r187) |
| 2 | Port GLSL (`ShaderMaterial`, `onBeforeCompile`) and raw GL to TSL / renderer-neutral code | **done**: every game material and patch has a TSL version (a full tour draws no skipped material); stencil, colour mask, occlusion queries, pixel readback, the in-game previews and device-loss recovery work on WebGPU. Left: GPU pass timing in two debug tools (below) |
| 3 | Prefer `WebGPURenderer` for gameplay | default when the WebGPU API is exposed; classic WebGL override and WebGL2 fallback retained. Real-GPU performance and visual parity still need desktop and phone validation |
| 3b | `scene.autoUpdate` mapped onto `matrixWorldAutoUpdate` (renamed in r144). The game turns it off for passes that reuse the main pass's matrices; without the alias every extra pass (held replay, PNG depth, outline mask) re-walked the whole scene graph, about 8 ms a frame on the farm in headless Chromium, and checks of `scene.autoUpdate === true` skipped the reuse paths entirely | Stage 3: rename to `matrixWorldAutoUpdate` in game code |

## Stage 1 — how three.js is loaded now

three.js no longer ships a global (UMD) build, and the game is ~1000 classic
scripts that read `window.THREE`. So `scripts/three-vendor/` bundles the
ES-module build with esbuild into one classic script:

- `docs/vendor/three/three.global.min.js` — generated, committed, loaded first by
  `docs/index.html`. Never edit it by hand.
- `scripts/three-vendor/entry.js` — what goes in: all of `three`, plus
  `THREE.GLTFLoader` and `THREE.TransformControls` (the old `examples/js` copies
  are gone from `index.html`). `THREE` is a plain mutable object, because game
  modules replace `THREE.WebGLRenderer`, `THREE.Mesh` and `THREE.CanvasTexture`.
- `scripts/three-vendor/r128-compat.js` — the r128 compatibility layer (below).

To rebuild (for example to move to a newer three.js):

```bash
cd scripts/three-vendor && npm ci && node build.mjs
```

then bump the `?v=` token on the `index.html` script tag
(`node scripts/check-cache-busts.js --fix`), and headless-test (the
`headless-game-test` skill; no CDN workaround is needed any more for the game
page). `r128-compat.js` throws at load if a shader chunk it patches has
changed, so a three.js update that moves those lines fails loudly.

The standalone tool pages under `docs/tools/` still load r128 from the CDN.
They share `docs/js` modules with the game, which is one reason the compat
layer exists: shared modules keep working under both versions. Moving each tool
to the vendored script is follow-up work. `desktop/game-protocol.cjs` keeps its
r128 URL rewrites for those tool pages; the matching rewrites in
`android/app/build.gradle` no longer match anything in `index.html` and can be
removed with the tools.

## The r128 compatibility layer

Each item restores an r128 behavior that later three.js changed. All of it is
transitional: GLSL chunk patches do nothing under `WebGPURenderer`, so stage 2/3
replaces each one with the real thing.

| # | r128 behavior restored | Where it is removed |
|---|---|---|
| 1 | No color management (`ColorManagement.enabled = false`): hex colors used as authored | Stage 3: decide on linear workflow, retune palette |
| 2 | `WebGLRenderer` output defaults to linear (`outputColorSpace = LinearSRGBColorSpace`) | Stage 3 |
| 3 | `texture.encoding`, `renderer.outputEncoding`, `THREE.sRGBEncoding` / `LinearEncoding` mapped onto `colorSpace` | Once tools are on the vendored build: replace with `colorSpace` everywhere |
| 4 | Legacy lighting: ×π on every punctual, ambient, hemisphere and lightmap term; linear range falloff for point/spot lights; `decay` default 1 | Stage 3: multiply intensities by π at the source, retune point lights for physical falloff |
| 5 | Shader-patch vocabulary: `vUv` / `uvTransform` / `USE_UV` alias the map's `vMapUv` / `mapTransform` on built-in materials with a map; `mapTexelToLinear()` decodes exactly when item 8 requests an in-shader sRGB decode | Stage 2: the patches become TSL |
| 6 | A texture whose image changed size is reallocated on `needsUpdate` (r150+ storage is immutable) | Stage 3 (WebGPU textures are also fixed-size; keep an equivalent) |
| 7 | Raycasts never report non-finite hits. The game hides wall bricks with NaN instance matrices; r151+ returned NaN hits for them (which put shrinkwrapped foliage and the camera boom at NaN) | When instance hiding moves to `count`/visibility instead of NaN matrices |
| 8 | sRGB textures are stored as RGBA8 and decoded in the shader (three's video-texture path, applied to every 8-bit RGBA texture), so game shaders that sample them directly read the same values as under r128. Build-time patch: `scripts/three-vendor/r128-source-patches.mjs` | Stage 2: TSL samplers state their color space |
| 9 | `THREE.SRGBColorSpace` is hidden from game code (it reads as `NoColorSpace`). It did not exist in r128, so ~90 `texture.colorSpace = THREE.SRGBColorSpace` lines were no-ops and those PNGs drew raw. Request sRGB decoding with `texture.encoding = THREE.sRGBEncoding` (item 3); `__hobunjiR128Compat.realSrgbColorSpace` is the real constant | Stage 3, together with item 1 |
| 10 | Assigning a different `texture.image` gives that texture its own `Source`; r142+ clones share one `Source`, so swapping a clone's image would also swap the original's. An already-uploaded texture releases its GPU texture first (otherwise the new `Source` re-allocates immutable storage: `glTexStorage2D: Texture is immutable`) | When the image-swapping callers build new textures instead |
| 11 | `InstancedMesh` / `SkinnedMesh` bounds come from the base geometry and every instance is raycast with no whole-mesh test, as in r128 (the game's own `js/instanced-mesh-bounds.js` and `frustumCulled` settings assume this); r151+ bounds all instances/the posed skeleton once, lazily, and a NaN-hidden instance makes them NaN. Exception: a mesh tagged by `InstancedMeshBounds.tag` reports its own live, NaN-safe all-instances sphere as `boundingSphere`, so three's frustum test (every pass) sees where the instances really are; with the base-geometry sphere, interior wall groups (at the origin, bricks ~60 units away) culled unless the origin was on screen | When instanced culling moves to three's own bounds |
| 12 | A scene object from another three.js copy (no `Object3D.intersectsFrustum`) is culled by its bounds instead of throwing every frame. Build-time patch. The game page itself no longer loads a second copy: `PNGPlaneAvatar.loadThreeModules()` returns the vendored `window.THREE`, which bundles `OrbitControls` | When the tool pages move to the vendored build |
| 13 | A transparent `DoubleSide` material draws once (`Material.forceSinglePass` reads `true`; assignments are ignored), as in r128. r146+ draws it twice, back faces then front, in both renderers: every PNG portrait, pants grid, 3D hand and foot cost two submissions per pass. Opt a material into the two-pass order with `userData.hobunjiTwoPassTransparent = true` | If a material ever needs correct self-overlapping translucency |
| 14 | `WebGLRenderer` uploads a vertex or index array made in another realm (an iframe), as r128 did. r128 never looked at the array's constructor; r187 picks the GL type with `array instanceof Float32Array` etc. and threw `Unsupported buffer data format` every frame. The random-ruin generator iframe builds path-brick and furniture UVs that way, so every generated ruin failed to render on WebGL. Build-time patch to `WebGLAttributes.createBuffer` that identifies the array by its class tag (the WebGPU path converts such arrays in `entry-webgpu.js` instead). `scripts/test-three-foreign-realm-attributes-browser.js` renders one | When geometry builders stop handing arrays across realms |

`THREE.__hobunjiR128Compat` reports which items are installed, and
`scripts/test-three-vendor-compat.js` runs the bundle and checks each one.

### How stage 1 was verified

Headless Chromium (the `headless-game-test` skill) with the same seeded world on
the r128 build and the vendored r187 build, compared at three fixed camera
views. The per-channel mean color matches within 0.2/255, and the remaining
differing pixels are animated grass, rain and idle pose. The console is clean
apart from r128-era `skinning` / `morphTargets` material flags (harmless
warnings, kept while the tool pages still run r128).

### Code changed for the upgrade (outside the compat layer)

- `js/sky-dome.js`: cloud mask `LuminanceFormat` (removed) → `RedFormat`.
- `js/map-live-preview-runtime.js`: add `TransformControls.getHelper()` to the
  scene (the control is no longer an `Object3D`).
- `js/png-plane-avatar.js`, `js/combat/combat-blink-dodge.js`:
  `SkinnedMesh.boneTransform` → `applyBoneTransform`, which skins the vector it
  is given (load the bind-pose vertex first).
- `js/weapon-sprite-assemblies.js`, `js/procedural-furniture.js`:
  `THREE.Source` → `THREE.TextureSource`.
- `js/avatar-preview-scene.js`: requests sRGB output through `outputEncoding`
  first (item 9 hides `THREE.SRGBColorSpace`).

Each keeps an r128 fallback while the tool pages still run r128.

## Stage 2 — how the WebGPU path runs

- The shared game page (browser, mobile and Windows desktop) prefers WebGPU
  when `navigator.gpu` is exposed. `index.html` loads the WebGPU bundle.
  If an adapter is unavailable, Three.js can fall back to its WebGL2 backend.
  If the API is absent, the default uses the classic WebGLRenderer bundle.
- Explicit `?renderer=webgl`, `?renderer=webgpu` or `?renderer=webgpu-webgl`
  overrides the default and any valid saved `localStorage.hobunjiRenderer`
  preference. The Windows desktop executable accepts the equivalent
  `--renderer=webgl` (or other valid mode) argument for one launch.
  View → Graphics Status reports the actual backend. Standalone authoring
  tool pages remain on their existing renderer.
- `js/renderer-backend.js` (`window.HobunjiRenderer`) creates the game renderer.
  `HobunjiRenderer.nodeMaterials` is the single switch material factories read
  to build their TSL version. WebGPURenderer gets linear output, like compat
  item 2. Its async `init()` is hidden: the bundle's subclass skips
  `render()`/`clear()` until it resolves.
- A material WebGPURenderer cannot run (any `ShaderMaterial`) is skipped, not
  drawn wrong. It is logged once as `not drawn until ported to TSL: <type>:<name>`
  and counted in `renderer.hobunjiSkippedMaterials`. That map is the to-do list.
- Headless testing needs different Chromium flags for WebGPU: see the
  headless-game-test skill, "Testing the WebGPU renderer".

### Porting a material

Keep the GLSL version for `WebGLRenderer` and add the TSL version next to it.
The TSL version gets the same `uniforms` object: names and `.value`
semantics, using TSL `uniform()` nodes, whose `.value` is assignable. Then
callers do not change. Pitfalls already met:

- **Render targets are top-row-first on WebGPU.** A fullscreen quad samples them
  at `(u, 1 - v)`. TextureNode flips that back on the WebGL2 backend.
  Reconstructing NDC from the quad still uses the geometry UV.
- **Depth is NDC z in [0, 1] on WebGPU**, against [-1, 1] on WebGL. Branch in a
  `Fn(builder => …)` on
  `builder.renderer.coordinateSystem === THREE.WebGPUCoordinateSystem`.
  Linear depth there is `n·f / (f − z(f − n))`.
- **`gl_FragCoord` → `screenUV`.** It is top-left-origin on both backends.
- **GLSL `mod` → `fract`** where the input can be negative: WGSL's float `%`
  truncates.
- A texture uniform's placeholder must be the same kind as the real texture
  (render-target / depth vs. image). TextureNode decides its V flip when the
  shader is built.

Ported so far (each GLSL/TSL pair lives in one file):

| Material | File |
|---|---|
| Outline composite (screen depth ink, seams, depth fog, painterly finish) and screen-ink copy | `js/outline-composite-material.js` |
| Painterly oil / wash / tone passes | `js/painterly-postprocess.js` (`nodeFragments`) |
| Shell outline, red/green target outlines, material-ID seam pass, target alpha fill | `js/outline-node-materials.js` |
| Sky dome, cloud shells, both cloud depth masks, sky-layer depth | `js/sky-dome-node-materials.js` (used by `js/sky-dome.js`) |
| Grass and farm-weed billboards, cuttable-weed glow, reagent plants, wind-sway shrub slabs | `js/grass-billboard-node-materials.js` |
| Merged water, waterfall curtain, water-body outline overlay | `js/merged-water-renderer.js`, `js/zone-terrain-features.js`, `js/water-body-outline-overlay.js` |
| Perception mask post, Kanthic lighting quad, counter-shield silhouettes, farmwork grid | in their own files |

### Porting an `onBeforeCompile` patch

WebGPURenderer converts a built-in material (MeshBasicMaterial, SpriteMaterial,
...) to a node material by copying its enumerable properties, own functions
included, and never runs `onBeforeCompile`. So a GLSL patch gets its twin as an
own override of a node-material setup step on the same material:
`js/node-material-ports.js` (`window.HobunjiNodePorts`). WebGLRenderer never
calls those steps, so the GLSL patch is unchanged there.

- `extend(material, 'setupDiffuseColor' | 'setupPosition' | 'setupVertex' | 'setupFog', key, fn)`
  chains like `onBeforeCompile`; `key` joins `customProgramCacheKey`.
- Helpers: `mapAlphaOnly` (the common map-alpha-only patch), `clipPosition`
  (rewrite `gl_Position`), `fogDistance` (rewrite `vFogDepth`), `ndcDepth`
  (WebGL NDC depth on either backend), `drawnMapSample`, `screenQuadMaterial`.
- **Converted materials with equal cache keys share one node graph.** A port
  must read per-material values per draw (`fromDrawn`, `textureFromDrawn`,
  `lookup`), never from a closure.
- **The texture a graph is built against decides how it is read.** three
  compiles a Nearest/Nearest (or float) texture to a sampler-less `textureLoad`
  with its wrap mode baked into the WGSL; any other texture gets a real sampler
  whose filter and wrap come from the texture bound at draw time. A texture
  swapped in per draw (`textureFromDrawn`) must therefore be built against a
  Linear placeholder, or every map it reads is clamped and nearest-sampled (that
  hid the 6x5-tiled rain sheets).
- First-use work (new render objects, node/WGSL builds, pipelines) is counted by
  `js/renderer-build-counters.js` (`RendererBuildCounters.snapshot()` /
  `since(t)`) and reported per slow frame by Pixel Probe's performance window.
- A hand-written `NodeMaterial` that builds its own uniform nodes gets its own
  cache key, so every new instance pays a full node/WGSL build. Effects that
  create materials at runtime (the combat weapon glow: 10 layers per weapon
  part) build ONE shared `fragmentNode` and read per-material values through
  `HobunjiNodePorts.fromDrawn` / `textureFromDrawn`.
- Code that copies `onBeforeCompile` to a new material (ghost, scorch, lit
  variants) calls `HobunjiNodePorts.copy(source, target)` too.
- A ported material is marked `hobunjiNodePort`. The bundle logs the rest as
  `GLSL patch ignored until ported to TSL: <type>:<name>` and counts them in
  `renderer.hobunjiIgnoredPatches`, rechecked when the material's version
  changes. `hobunjiIgnoredPatchSources` keeps the start of each patch's source.

### What the bundle adds for parity

- `scene.overrideMaterial` passes: an unsupported override is skipped and
  counted, and `object.onBeforeRender` receives the override as its material
  argument, as WebGLRenderer does (the outline thickness and target-cutout
  hooks read it there).
- A vertex attribute whose array three has no WebGPU vertex format for (a plain
  Array, Float64Array, or a typed array from another realm) is converted to
  Float32Array once and listed in `renderer.hobunjiConvertedAttributes`.
- A texture marked for update with no image yet (`image` null or undefined)
  binds three's default texture until the image arrives, the same path a
  texture still loading takes. Without this, three's uploader throws, and the
  material's bind group then fails validation every frame (seen in ruins:
  `ruin_seal_circle.png`, `motif_harlyao_glyph_entropy.png`).
- `renderer.drawObjectNow(object, material, scene, camera)` adds a draw to the
  pass in progress, from inside an `onBeforeRender` / `onAfterRender` hook. It
  is the WebGPU stand-in for `WebGLRenderer.renderBufferDirect`.
- The canvas gets a stencil buffer (WebGLRenderer's default). Material stencil
  state is re-read per draw (three's `needsRenderUpdate`), so a hook can change
  `stencilFunc` / `stencilRef` without `needsUpdate`.
- r128 legacy lights for node materials: every light colour is multiplied by
  PI (AnalyticLightNode / HemisphereLightNode updates), and point/spot lights
  use r128's linear range falloff (a build-time patch of three's
  `getDistanceAttenuation`, `r128-source-patches.mjs`). Without it every lit
  material (Lambert paths, walls, roofs) drew about a third as bright.
- Pipeline and shader reuse. three releases a render pipeline, and its shader
  modules, as soon as no render object uses it. The game's depth replays (the
  held-object compositor, `png-plane-outline-occluder`, score-note actor depth)
  flip `colorWrite`, `depthWrite`, `depthFunc` and stencil state on the same
  materials every frame and then restore them. Each flip selects a different
  pipeline (`needsRenderUpdate`), so the other state's pipeline was released
  and compiled again on the next frame. In the farmhouse interior this was 427
  shader compiles in 8 s, and it made WebGPU slower than WebGL. Releases are now
  parked, and only carried out after a pipeline or program has gone unused for
  10 s (`PIPELINE_IDLE_MS`). One that is requested again before then is found
  in three's own caches. Counts: `renderer._pipelines.hobunjiDeferredRelease`.
- One render list, and so one LightsNode, per camera layer mask. three keeps
  one LightsNode per scene and sets on it the lights the camera's layers can
  see on each `render()` call. The PNG-plane occluder, outline mask and held
  replays draw the same scene with the same camera on other layers, which see
  no lights. Each switch changed the shared node's key, so every object drawn in
  more than one of those passes had its render object, node state and bind
  groups rebuilt every frame: in the farmhouse that was 564 rebuilds in 47
  frames, and none with this change.
- WebGL's colour-mask lock. `renderer.state.buffers.color` has `setMask` and
  `setLocked`, like WebGL's colour buffer state. While the mask is off, each
  draw runs with its material's `colorWrite` off. The held-object compositor
  uses the lock to add only the needed occluders on top of the base pass's
  depth. Without the lock, WebGPU cleared depth and redrew the whole world for
  depth on every frame, then redrew the ground as well. The PNG-plane occluder
  uses the lock to keep unregistered layer-4 meshes depth-only.
- `renderer.info.render` is not a per-frame count on either backend. WebGL
  resets it at every `render()` call; WebGPU resets it only inside three's own
  animation loop, which the game does not use, so there `render.calls` counts
  `render()` calls since startup and `drawCalls` never resets.
  `js/world-render-pipeline.js` holds the reset for each world frame and
  publishes `frameDraws()`; read that (or diff the counters around one render,
  as `js/render-ab-benchmark.js`, `lastCapture().passes` and the Pixel Probe
  performance window do) instead of the raw values. Inside a world frame
  autoReset is off, so per-pass counts are always end minus start there.
- WebGL's raw scissor state and `getCurrentViewport`. `renderer.state.scissor(rect)`
  and `setScissorTest` take WebGL's bottom-left, drawing-buffer-pixel rectangle
  and set three's own scissor (top-left, logical pixels, or the render target's
  scissor); the next `setRenderTarget()` puts the renderer's scissor back, as on
  WebGL. The held-object replay clips itself to the held gear's rectangle with
  these and hides everything outside it. Without them every replay ran full
  screen: in town, 148 depth-only draws a frame instead of 80. WebGPU clears
  ignore the scissor, so `state.scissorClearsWholeTarget` is set and the
  airborne depth rebuild (which clears depth) stays full screen.

`js/render-hooks.js` routes `WebGPURenderer.prototype.render` through the
shared `WebGLRenderer.prototype.render` chain, and the base at its bottom calls
the native render of the renderer being drawn. Before this, the modules that
wrap only the WebGL prototype never ran on WebGPU:
- held-object order and x-ray
- player body composer
- crop presentation
- held seeds
- heftroot billboards
- death marks
- NPC social / performance locks
- drunk-prone composition
- tool terrain preview
- map-editor textures

`js/outline-render-performance.js` no longer wraps the WebGPU prototype
separately.

Detection code that recognised the outline and grass passes by
`isShaderMaterial` now also accepts `isNodeMaterial` (held objects, hand/feet
outline parity, deadzone billboards, surface occlusion, seasonal tint). World
baking and tree instancing treat TSL programs as custom shaders.

With these, a tour of the farm, town, Northern Cliffs, Western Slope, Southern
Cloud Forest, Eastern Mire, the arena and a random cave ruin draws no skipped
material and ignores no GLSL patch (`hobunjiSkippedMaterials` and
`hobunjiIgnoredPatches` stay empty).

The in-game preview renderers (`onboarding-character-creation-redesign`,
`combat/loadout-weapon-preview`, `farm-panel-core`'s house layout view) are
created with `HobunjiRenderer.create`, so they are the same kind as the game
renderer and draw the same (node) materials. The onboarding shell outline uses
`OutlineNodeMaterials.shell`. `avatar-preview-scene` serves only tool pages,
which always load the WebGL bundle, and stays a `WebGLRenderer`.

Pitfall met on the grass: `positionNode` runs after three's instancing, so a
world-space offset goes back through `modelWorldMatrixInverse`. The instance
origin is `referenceAttribute('instanceMatrix', 'mat4')`, the same attribute
three instances with. Headless captures of a WebGL canvas (including the WebGL2
fallback) must read `toDataURL()` right after the final draw. Later it reads
back transparent.

`scripts/test-tsl-material-ports.js` builds every port from the WebGPU bundle
and checks its uniforms against the GLSL version.

Renderer behaviours checked in both bundles (both renderers behave the same):
- **Invisible materials are skipped at projection.** An object whose
  `material.visible === false` is not pushed to the render list. Its own
  `visible` flag, its transform updates and its children are unaffected. This
  lets a Sprite stay as an undrawn logical particle while a batch draws it
  (enchantment motes).
- **Vertex colour alpha.** A `color` attribute with itemSize 4 on a material
  with `vertexColors: true` multiplies the diffuse alpha in both renderers:
  - WebGL sets `vertexAlphas` from the itemSize;
  - the node material multiplies the vec4 vertex colour into `diffuseColor`.
  Per-vertex opacity therefore needs no custom shader.

## Stage 2 — inventory

GLSL that `WebGPURenderer` will not run (counts at the start of the
migration): 77 `ShaderMaterial` / `RawShaderMaterial` uses and 52
`onBeforeCompile` patches in ~45 files. Heaviest first:
`world-render-pipeline`, `outline-render-performance`, `zone-prop-render-batches`,
`furniture-pattern-surfaces`, `sky-dome`, `vegetation-crop-rendering`,
`surface-tint`, `procedural-feet-outline-parity`, `cloud-forest-fog`,
`procedural-hand-outline-parity`, `png-plane-avatar`, `held-object-render-order`.
Regenerate the list with:

```bash
cd docs && grep -rlc "ShaderMaterial\|onBeforeCompile" --include=*.js js game.js
```

Ported off direct GL:
- Ruin skeletons' own-front occlusion (`js/combat/combat-minion.js`). Its
  mid-draw stencil mask uses `drawObjectNow`, and it releases the bit with a
  second `ZeroStencilOp` draw instead of a mid-pass clear.
- Held-object stencil passes (`js/held-object-render-order.js`). They read the
  stencil bit count from the target's depth-stencil attachment instead of
  `gl.getParameter(STENCIL_BITS)`.
- Color-mask passes (`held-object-render-order`, `png-plane-outline-occluder`).
  These were already `material.colorWrite`, which WebGPU honours.

- Occlusion queries (`js/actor-render-occlusion.js`,
  `js/distant-scenery-view-cull.js`) go through `js/occlusion-queries.js`
  (`HobunjiOcclusionQueries.forRenderer(renderer)`). On WebGL2 that is the old
  begin/end query pair. On WebGPU a proxy gets `occlusionTest = true`, and the
  bundle reports each resolved query set as a per-object list through
  `renderer.hobunjiOcclusionListeners`. Three resolves a query set only when
  the next render with queries runs on the same camera and target, so the
  adapter draws a one-box sentinel after each probe render (`flush`). Batches
  are matched to results in submission order. An answer that is still missing
  after 2 s reads as "visible". On WebGPURenderer's WebGL2 fallback backend
  there are no per-object results, so culling fails open there (frustum only).
- Pixel readback: `HobunjiRenderer.readPixels(renderer, x, y, w, h)` (a
  Promise of RGBA bytes, top-left origin) and `captureCanvas(renderer)`. A
  WebGPU canvas can only be read in the task that drew it, so WebGPU reads copy
  the canvas's current texture right after a render, or inside
  `afterNextFrame()`. A read after the frame is presented returns a blank
  texture. `js/pixel-probe.js` uses them for the colour under the cursor, its
  screenshot, the blend check and the flicker trace. `HobunjiRenderer.gpuDone`
  replaces the forced-readPixels GPU sync in `js/performance-debug.js`. On
  WebGPU it reports when the queue finished the frame's work.
- GPU info lines come from `HobunjiRenderer.describeContext` (adapter info on
  WebGPU).
- Device loss: a WebGL context comes back by itself, but a WebGPU device never
  does, and three's default handler stops drawing for good. The bundle's
  `WebGPURenderer` rebuilds itself in place (`_onDeviceLost`,
  `hobunjiRecoverDevice` in `scripts/three-vendor/entry-webgpu.js`). It makes a
  new backend on the same canvas and runs three's `init()` again, which makes
  fresh managers. Every geometry, texture, pipeline and render target then
  re-uploads on its next draw from the CPU-side data three keeps. Nothing in
  the game frees that data, and every render target is redrawn each frame, so
  nothing needs restoring by hand. The renderer object stays the same, so
  everything holding it keeps working. Frames are skipped during the rebuild.
  It retries after 0.25, 1, 3, 8 and 15 s, then reports `failed`. On the WebGL2
  fallback backend it waits for the browser's `webglcontextrestored` first.
  The old backend is dropped, not disposed: `WebGLBackend.dispose()` would
  lose the restored context again. Listeners in
  `renderer.hobunjiDeviceListeners` get `lost` / `restored` / `failed`.
  `js/weather-fx.js` uses them for its diagnostics and runs its existing
  context-restored surface repair after `restored`. On `failed` it shows a
  toast asking for a reload. `js/occlusion-queries.js` answers queries in
  flight as visible on `lost`. Preview renderers recover the same way.
  `HobunjiRenderer.simulateDeviceLoss(renderer)` and `deviceState(renderer)`
  are there to test it.

Direct GL that still has no WebGPU path (each degrades to "feature off",
not to a wrong frame):

- GPU pass timing: `js/render-ab-benchmark.js` and `js/painterly-postprocess.js`
  use `EXT_disjoint_timer_query_webgl2`, and the benchmark's synced fallback
  uses `readPixels`. On WebGPU both report CPU time only. WebGPURenderer's
  `trackTimestamp` option is the replacement.

One three.js per page: the hidden V27 foliage-generator iframe
(`js/foliage-furniture-renderer.js`) used to import three r160 and its addons
from unpkg. Its import map now points at blob modules that re-export the game's
`window.THREE` (the bundles carry `THREE.BufferGeometryUtils` for it), and its
preview renderer and controls are inert stubs.

Smaller leftovers that do not change a frame are listed in
[known-cleanups.md](known-cleanups.md).
