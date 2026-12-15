# CPU → GPU offload: what moved, what stayed, and why

This page records one pass over "move CPU work to the GPU". Read it before adding
another GPU job or before "optimising" something listed under *Left on the CPU*,
because most of the obvious candidates were measured and turned out to be
poor trades here.

## The shape of the problem

The game is limited by main-thread submission and bookkeeping, not by the GPU.
On the reference device (GTX 1060) the GPU is 8–14 % busy while the main thread
is the long pole, and earlier work already removed most per-frame micro-costs.
So the useful offload is not "draw more on the GPU"; it is **per-pixel image
work that was running on the CPU** (main thread, or the pixel worker plus its
transfer copies) and can be expressed as a fragment shader or as a canvas
composite. Two such jobs moved.

## What moved

### 1. Animal coat recolor → `js/gpu-color-fill.js` (`window.GpuColorFill`)

Every painted animal sprite (base coat, keyed recolor, belly/pattern layers
that use `ColorFill.shadeFillPixels`) used to be:
`drawImage` → `getImageData` (main thread) → pixel-worker `shade-fill` job
(per-pixel loop, plus two ~27 MB transfers for a 3000×2250 sprite) →
`putImageData`. The Stillwater logs show multi-second queues and tens of
seconds of cumulative reply-copy time from these jobs.

`CreatureGeneticsRender.paintRecolor` now asks `GpuColorFill.shadeFill(image,
targetRgb, { mask, sourceKey, sourceReferenceHex, label })` first. It returns a
normal 2D canvas, so every caller keeps drawing it with `drawImage`; `null`
means "use the old pixel-worker path", which is still there and unchanged.

Design points:

- **`ColorFill` stays the one semantic owner of the algorithm**
  (`js/color-fill.js`). The shader is generated from `ColorFill.LUMA_WEIGHTS`,
  `LUMA_UNIT`, `AUTHORED_WHITE_MIN` and `sourceKeyParams(sourceKey)`, so a change
  to the luminance weights, the authored-white cutoff or the hue-key defaults
  changes both backends.
- **Integer arithmetic, not float32 approximation.** Luminance is the exact
  integer dot product (`2126/7152/722`, unit `2,550,000`), the shade is
  `floor((2·t·v + ref) / (2·ref))` (round-half-up of `t·v/ref`, `v ≥ ref → t`),
  and the canvas's premultiplied alpha is un-/re-premultiplied the way
  `getImageData`/`putImageData` do. Only the source-hue gate is float32 (as it is
  on the CPU).
- **Auto reference = GPU reduction.** When no authored reference colour is
  given the reference is the brightest selected pixel. It is found with 8×8
  max-reduction passes into RGBA8 targets that encode the integer luminance, so
  no float render targets or `EXT_color_buffer_float` are required. A 3000×2250
  sprite reaches one texel in four passes.
- **Own WebGL2 context**, never the game renderer's (WebGL or WebGPU). Nothing
  here is a three.js material, so the GLSL/TSL twin rule in
  [webgpu-migration.md](webgpu-migration.md) does not apply.
- **Hardware only.** The context is requested with
  `failIfMajorPerformanceCaveat: true`; software GL (SwiftShader/llvmpipe) is
  refused because it is slower than the pixel worker (measured below). Tests opt
  in with `GpuColorFill.configure({ allowSoftware: true })`.
- **Self-checking.** The first use runs a five-case parity check against
  `ColorFill` itself (whole sprite, mask, key, key+reference, mask+reference).
  A mismatch switches the path off for the session and logs why. Three
  consecutive real failures also switch it off. Inputs the path declines
  (no pixels, larger than `maxPixels`, mask of the wrong size) fall back
  without counting as failures.
- **Memory.** Source and mask textures are cached (sources by `src|WxH`, masks
  by `Uint8Array` identity) under an LRU budget (160 MB desktop, 48 MB on mobile
  or `deviceMemory < 8`), and everything is released after 8 s idle. Context
  loss drops the cache and falls back until the context is recreated.

Parity (what is guaranteed and what is not): opaque and fully transparent
pixels are **byte-identical** to the CPU path. Translucent edge pixels agree to
within one premultiplied level, because the browser's own un-premultiply rounding
is not reproducible from a shader. On the production sprites that differ
(gar-wolf and dabinggi composites) that is 1–34 pixels of 825,000 (≤ 0.004 %,
max delta ≤ 5); the keyed grehlr composite is bit-identical.

Where to look when it matters:

| Question | Where |
| --- | --- |
| Is the GPU path being used? | `GpuColorFill.status()` (`state`, `selfTestPassed`, `jobs`, `fallbacks`, `declined`, `failures`, `lastError`, `lastRefusal`), also under `CreatureGeneticsRender.memorySnapshot().gpuRecolor` |
| Texture traffic | `status()`: `uploadedBytes`, `sourceHits/Misses`, `maskHits/Misses`, `evictions`, `cachedBytes` |
| GPU time per job | `status()`: `drawMs`, `maxDrawMs`; main-thread cost is the `animal recolor gpu` step in `PixelWorkYield` main-step measurements |
| Did the pixel worker stop seeing animal recolors? | `PixelWorkYield` worker job counters: a GPU run submits no `shade-fill` jobs for them |
| A/B against the old path | open the page with `?gpuRecolor=0` (page-local, never persisted) |

### 2. Portrait silhouette → canvas composite (`js/png-plane-avatar.js`)

`PNGPlaneAvatar.drawVariantCanvas` painted the black "silhouette" variant with a
`getImageData` loop that zeroed RGB of every pixel. It is now
`globalCompositeOperation = 'source-in'` + a black `fillRect`, which the browser
runs as one raster operation (GPU-accelerated when the canvas is), with no
readback. `drawVariantCanvas` is exported on `window.PNGPlaneAvatar` so the
browser test can compare it pixel-for-pixel with the old loop. The canvas keeps
`willReadFrequently` deliberately: other callers still read it back and the flag
decides whether the browser keeps the canvas in CPU memory.

## Left on the CPU, with the reason

| Candidate | Measured / found | Decision |
| --- | --- | --- |
| Authored emitter particles (`authored-furniture-runtime.js` `createEmitterVisual`) | about 0.054 ms/frame with a 40-particle cap | Not worth a GPU particle system; also governed by the single-campfire-VFX rule in [visual-authoring.md](visual-authoring.md). |
| NPC portrait shade fill (`portrait-utils.js` `getShadeFillCanvas`) | synchronous, result must land in a CPU-readable canvas that other code reads back | Would trade the loop for a sync readback; cannot be proven faster without a real GPU. |
| Weaving / item recolor readbacks | 65–76 ms readbacks in the Stillwater logs, already moved to a worker (SW-01E) | The readback is the cost, and a shader still has to read back to a canvas the weaving code samples. Revisit only together with a GPU-resident weaving surface. |
| `maskedRegionCanvas` composite | would need an extra 4 B/px mask canvas per sprite | Memory cost outweighs the saving; only painted animals use it. |
| Tree instancing | measured a net loss on device (main-thread bound) | Stays opt-in (`treeInstancingOn` variant). |
| `willReadFrequently` flags | the browser keeps those canvases in CPU memory for readbacks | Left as is; changing it moves cost, not removes it. |

## Structural levers that are documented, not implemented

These move submission work, which is what actually limits the frame, but each is
a large or visual-risk change and none could be validated in a sandbox without a
real GPU. They are recorded so the next pass starts from the finding instead of
repeating the survey.

- **Replace x-ray replays.** Held-item and limb x-ray
  (`held-object-render-order.js`, `xray-hierarchy.js`) re-submits scenery inside
  a scissor with a depth snapshot and restore. The device reports in
  [aaa-architecture-comparison.md](aaa-architecture-comparison.md) put replays
  at 60–75 % of all draws (14 Nov) and the held-overlay replay at 11–29 ms of CPU,
  and [visual-render-pipeline.md](visual-render-pipeline.md) records the GTX 1060
  frame as draw-call bound for the same reason. That comparison lists the usual
  alternatives (foot/hand IK against a terrain height query, a depth-biased limb
  layer). `RenderQualityGovernor` already lowers animal x-ray under load; this
  lever would remove the replays instead of throttling them, and it changes what
  is drawn, so it needs the visual-authoring checklist, not just a benchmark.
- **Render bundles / `BundleGroup`.** In three r187 a `BundleGroup` replay still
  iterates its render objects each frame and bypasses visible-toggle culling, so
  it does not remove the CPU walk for scenes whose members toggle visibility.
  Not worth it for the world chunks until that changes.
- **MRT consolidation.** Colour, depth and outline data are produced by separate
  passes over overlapping geometry (pass order in
  [visual-render-pipeline.md](visual-render-pipeline.md)); one multi-render-target
  pass would remove the duplicate submissions on the WebGPU backend. It needs the
  pass owners to agree on one target layout first, and the WebGL2 path has to
  keep working.

## Not GPU, but found on the way: seasonal tint re-sync

`js/seasonal-vegetation-tint.js` scans its registered leaf/grass/weed materials
once a second and, when any colour no longer matches, re-syncs every tracked
material (about 4,500 here: 7–14 ms headless, about 27 ms in a busier capture,
and each material's `needsUpdate` bump is paid again at the next draw). In
Southern Cloud Forest on the WebGPURenderer (observed on its WebGL2 backend, headless) it did that on **every** scan: the
WebGPURenderer converts a legacy `MeshBasicMaterial` to a
`MeshBasicNodeMaterial` that shares the original's `Color` object, both
registered as leaf cards, and the tint recorded the authored base colour per
*material*, so the two overwrote one colour with results a level apart.

The base is now recorded per `Color` object, so materials sharing a colour
agree, and a correction that does not hold backs the scan interval off
(1 s → 32 s) instead of repeating. `status().watch` reports
`driftReasons`, `lastDriftSample`, `driftUnresolved` and the live
`driftCheckIntervalMs`; `SeasonalVegetationTint.diagnoseLastDrift()` (off the frame
path) names the offender's target sets and any materials sharing its `Color`.
`scripts/test-seasonal-leaf-shared-color.js` reproduces both behaviours.

## How to verify a change here

- `node scripts/test-seasonal-leaf-shared-color.js` (fast suite): the shared-`Color`
  leaf twin never reports drift, and an unfixable drift backs off and recovers.
- `node scripts/test-gpu-color-fill.js` (fast suite): the shader's integer maths
  is mirrored in Node and compared to `ColorFill.shadeFillPixels` over millions
  of pixels (authored references, auto reference, masks, empty-selection
  fallback, the `1/255` floor, an exhaustive rounding grid), and
  `paintRecolor`'s GPU/fallback routing is executed against a stub.
- `node scripts/test-gpu-color-fill-browser.js` (Playwright, self-skips without
  it): real WebGL2, six production sprites, byte-exact opaque pixels, texture
  reuse, declined inputs, `enabled: false`.
- `node scripts/test-portrait-silhouette-browser.js` (Playwright, self-skips):
  silhouette composite equals the old per-pixel loop (plain, flipped, redraw).
- Both browser tests are in the `BROWSER` set of `scripts/run-tests.js`, so the
  default `node scripts/run-tests.js` skips them; run them by name.

### What the sandbox cannot tell you

The headless sandbox has only software GL. There the GPU path is correct but
about 1.5–2× **slower** per recolor than the CPU path, which is exactly why
production refuses software GL. The real-GPU speed-up was therefore **not
measured**: parity is verified, the saving is expected from the removed
readback/transfer/writeback and the unblocked pixel-worker queue, and it should
be confirmed on a device with `?gpuRecolor=0` versus the default (compare the
`animal recolor *` main-step timings and pixel-worker queue length while a
zone full of animals is composing).
