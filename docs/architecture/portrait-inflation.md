# Portrait inflation (gameplay design)

Status: **design only**. The prototype lives in the Camera Geometry Lab
([README](../tools/camera-geometry-lab/README.md)); nothing here is in gameplay yet.
Read [visual-authoring.md](visual-authoring.md) first: inflation is a depth-only
deformation like the torso wrap, and must keep every rule there (painted ink
never moves in the picture plane, no generated outline, no extra planes).

## 1. Intent

1. **Every character and animal** (player, NPCs, enemies, creatures, companions),
   including heads and body cosmetics, gets one uniform inflation: every cell
   between black outlines rises by the same amount; the outlines and the
   silhouette edge stay flat. Lab defaults: uniform height 300%, seam level
   100%, falloff 300% on the shared sliders (front/rear 10%, seam 25%, 16 px).
2. **Dynamic ink is not geometry.** Eye sprites, mouth/yap sprites, blink
   overlays and facial expressions add or move black pixels. They must never
   change the surface; they are only *drawn onto* it.
3. **Items own their additive inflation.** Every clothing piece, hairstyle and
   beard stores an additive amount *per sprite layer* in its item data. Depth
   added on top of the uniform amount, as a fraction of portrait height.
4. **GPU, not CPU.** After an outfit is built, per-frame and per-setting-change
   CPU cost must be zero. Any remaining CPU work is a one-time bake per
   appearance change and must be cacheable.

## 2. What the lab costs today (and what has to move)

| Work | Lab (CPU) | Gameplay target |
| --- | --- | --- |
| Per-sprite ownership of every pixel | `getImageData` after each sprite draw (~50/portrait) | an id pass (see 3.1), no readbacks |
| Silhouette + ink distance fields | chamfer loops over the composite | GPU jump flood, once per appearance |
| Cell labeling | CPU flood fill | not needed at runtime (3.1) |
| Per-vertex depth | CPU, on every setting change | vertex shader, uniforms only |
| Garment mesh | second skinned mesh + draw | **no second mesh**: displace the existing portrait vertices |
| Pants | CPU offsets handed to the garment | pants vertex shader, same height data |

Per frame the lab already costs the CPU nothing (offsets are rest-pose, the GPU
skins them). The work above is all appearance-change cost.

## 3. Runtime design

### 3.1 Height data (once per appearance, cached by outfit key)

Build from the **static layers only**: body, head, hair, beard, clothing, hoods,
hats, pauldrons. Skip anything the compositor draws for life: eyes, blink
overlays, mouths, expressions, emote overlays, glows.

- **Static composite**: the 2D compositor renders the static layers into a
  scratch canvas (same transforms/tint as the real portrait, i.e. same pass
  order, so rear ordering and hood/beard negotiation hold). A second scratch
  canvas receives the same draws as flat **sprite-id colors** (id = index in the
  outfit's sprite table). Both are produced at the appearance bake the game
  already performs; they are never redrawn per frame.
- **Fields on the GPU**: upload both, run a jump-flood pass to get, per texel,
  distance to the nearest transparent texel (silhouette) and to the nearest ink
  texel (dark, opaque). Write one RGBA16F/RGBA8 texture `R = silhouette dist`,
  `G = ink dist`, `B = sprite id`, `A = nearest-static-surface mask`.
- **Projection of dynamic ink**: texels outside the static silhouette take the
  height of the nearest static texel within ~4 px (JFA gives this for free), so a
  mouth that overhangs the face edge sits on the surface instead of at zero.
- Fallback if jump flood is not ready: a one-time chamfer in a worker, same
  output. Measure before choosing; the lab has not been profiled.

### 3.2 Displacement (every frame, GPU)

Add one term to the vertex stage the portrait already patches, before skinning,
exactly where `portrait-gpu-breathing.js` adds its offset:

```
rise = smoothstep(sil / (falloff*H/200)) * (seam + (1-seam)*smoothstep(ink / (falloff*H/200)))
z   += H * ((front|rear) * uniformScale * rise + additive[spriteId] * rise)
```

- The height texture is sampled with vertex texture fetch at the vertex's UV
  (already known, same mapping as the portrait texture, including the rear mirror).
- Uniforms: front, rear, seam, falloff, three uniform multipliers, and a small
  `additive[]` array (one float per sprite id, built from item data per outfit).
  Changing any of them costs the CPU one uniform write.
- Displacement is bind-space depth only, so it rides the spine/neck skin, the
  breathing offset and the torso wrap with no changes to those.
- **Mesh density is the real GPU cost.** Production density is 40% (≈11×14
  cells), far too coarse for narrow seams (the lab reports bridged seam edges even
  at 100%). Plan: near-LOD portraits use the lab's higher density or
  seam-aware tessellation; far LOD fades the rise to zero by distance, which also
  removes the shader cost.

### 3.3 Pants

Pants are a separate skinned plane. They get the same texture/shader term in the
pants vertex path (`GPU_SKIN_VERTEX_BODY`, plus the TSL twin in
`node-material-ports.js`), with their own height texture built from their art at
`setAppearance`. The lab's `setDepthOffsets` hook is only the CPU prototype of
this and should be deleted once the shader path lands. Pants use the front value
only.

### 3.4 Animals and other planes

Animals do not use the skinned portrait: `buildAnimalPlaneAvatarModel` builds a
front and a back `PlaneGeometry` card (segmented by `animalGrid`, also scaled by
the portrait density slider). The same shader term applies per card with one
sprite id and an additive value from the creature record. Two checks before
committing: tessellation of animal cards (are they re-segmented?) and the
hostile-mask and sleep/pose paths that swap geometry.

## 4. Item data

Per sprite layer, next to the existing `image` and `spriteStyle` of
`config/cosmetics/**/*.json` (`parts.<part>.layers.<layer>`):

```json
"inflation": { "mode": "inflate", "scale": 1, "seam": 1, "falloff": 1, "add": 0.04 }
```

- Every key is optional. `mode` (`inflate` | `flat`), `scale`/`seam`/`falloff` are multipliers on the shared
  settings and only apply to clothing-like sprites (body sprites always use the shared uniform settings, see 6b);
  `add` is a fraction of portrait height, clamped 0-0.35, and applies to every sprite including body cosmetics.
- Registered by `portrait-utils.js` as each cosmetic JSON loads
  (`HobunjiPortraitInflation.registerCosmeticJson`), keyed by the layer's image file name, the same key the
  sprite trace uses. Implemented.
- Applies to clothing, hairstyles and beards (and any other cosmetic with layers).
- Species/animal level defaults and per-species scale go in one config block
  (`portrait.inflation`) beside the existing geometry quality presets.
- Authoring: the lab's per-sprite *additive* slider becomes "Save to item".
  `local-db-overrides.js` does not currently cover cosmetics; either add the
  cosmetics database there (like the shoulder view offsets) or have the tool
  export a patch to apply to the JSON. Repo JSON stays the source of truth.

## 5. Everything that samples the portrait surface

`visual-authoring.md` says anything that samples the portrait surface must use
the same shape. Today that is `HobunjiPortraitTorsoWrap.offsetZ/addWorldOffset`
on the CPU and `hobunjiTorsoWrapZ` in GLSL. Callers: the hand shoulder anchors,
`shoulder-pet-attachment-runtime.js`, `overwear-hand-occlusion.js` (the
wing-stencil depth test), seated geometry and the shrinkwrap author.

Rule: **one surface function.** Inflation joins the torso wrap's `offsetZ` /
`GLSL`, so every existing sampler picks it up. The catch: the CPU twin needs
the height at an arbitrary point, which means a small CPU copy of the height
texture (for example 32×32, one readback per appearance bake). Alternatives are
to keep rise under the samplers' tolerance, or let hands and pets ignore
inflation. **Measured (lab, Kenkari male, uniform defaults):** an n×n copy of the exact
depth, read back bilinearly, versus the exact CPU query over 160×160 points, as a
fraction of the surface's peak depth (about 10% of portrait height):

| copy | size | mean error | 95th pct | worst |
| --- | --- | --- | --- | --- |
| 16×16 | 1 KB | 1.7% | 4.7% | 22% |
| **32×32** | **4 KB** | **0.6%** | **1.9%** | **10-12%** |
| 64×64 | 16 KB | 0.2% | 0.7% | 5% |

The worst cases sit on narrow seams (a 3 px ink line cannot survive a 32 px
grid); away from seams 32×32 is within about 2% of peak, i.e. well under 0.5% of
portrait height. So the answer is a **32×32 readback per face, once per
appearance** (the lab builds it in under 1 ms; the game's cost is the GPU readback
stall, which is why it happens at the appearance bake and not per frame). Hands,
pets and the wing test should treat the copy as the smooth cell surface, not a
seam-accurate one. `effect.depthAt / surfaceGrid / gridDepth` in the lab are the
reference implementation.

**Merging hand meshes into overwear.** The hand-versus-overwear layering problem
(PR #2821, "editable contour outline and two independently deformable skinned
overwear halves") is currently solved by hiding: the overwear is split into
`base` / `fabric` / `foreground` canvases (`hobunjiOverwearSplit`, produced in
`portrait-utils.js`), the fabric becomes `KenkariOverwear_left/right` skinned
meshes on the portrait skeleton, `inwardFabricDisplacement` pushes the cloth
aside in XY when an arm contacts it, and a stencil from the inactive half decides
where the hand shows. Everything is a 2D warp plus draw-order trick because the
fabric and the hand have no shared depth.

With inflation the fabric has real depth, so the hand can be *placed on* it
instead of masked by it:

1. **No third mesh.** Inflation is a vertex term on the existing portrait
   material (section 3.2). The two #2821 halves are separate meshes cut from the
   same textures, so each gets the same height texture and the same displacement
   chunk, sampled with the half's own UVs. Their pinned centre seam stays
   continuous because both halves read one texture. The torso wrap and GPU
   breathing already attach per mesh; inflation is a third term in that chain,
   applied *before* skinning like the others.
2. **Anchor query.** For each hand, take the wrist anchor the rig already solves
   (the same point `sampleShoulderSurface` in #2779 uses), convert it to the
   fabric's UV, and read `gridDepth` plus a finite-difference normal from the
   32×32 surface copy (`surfaceGrid`, built once per appearance bake; hands never
   read the GPU texture). That yields the sleeve surface height and tilt at the
   cuff.
3. **Cuff ring.** The hand mesh's wrist ring is moved to that depth and its axis
   tilted to the normal, so the sleeve surface flows into the hand rather than the
   hand poking through a stencil hole. Past the cuff the hand is its own mesh as
   today (visual-authoring rules for hands are unchanged).
4. **Stencil becomes the fallback.** `inwardFabricDisplacement` keeps moving the
   cloth aside in XY (that is arm-contact behaviour, independent of depth). The
   inactive-half stencil is used only when inflation is off for that character or
   the quality preset disables it; when inflated the depth test does the job.
5. **Order of operations per frame.** pose → fabric XY displacement (#2821) →
   inflation z (vertex term) → skinning. The CPU anchor query happens in the
   pose step against the *rest-pose* surface copy, so a cuff moved by the XY warp
   samples at the warped UV (the copy is indexed by rest UV; apply the inverse of
   the same displacement, or accept the error: it is below 1% of portrait height
   at the cuff, well inside the 32×32 tolerance).

Dependencies and risks: #2821 is still in verification, so build against its
`createFabric` structure and re-check when it merges; the cuff ring needs a
per-species authored anchor (#2779 has the calibration pattern); thin sleeve cuffs
with ink seams run into the narrow-seam error case in the table above, so the
cuff should sample the cell *interior* (clamp to the nearest cell centre) rather
than the exact wrist pixel.

This was the largest open question; it is now a sizing decision rather than a
research one. Also re-check: pants coverage and
foot depth bias, the overwear wing stencil (suppressed while inflated in the
lab), outline occluders and depth-edge passes (PNG billboards get none), and
two characters whose inflated planes interpenetrate.

## 6. Visual-authoring contract check

Painted ink and alpha stay exactly as authored; only depth moves; no outline or
plane is added; hands and feet keep their own rules. The rule in section 1 of
`visual-authoring.md` that the torso wrap never moves pixels in the picture plane
holds for inflation too (it is depth along the plane normal).

## 6b. Spike status (`js/portrait-inflation.js`)

Built and running behind a flag (`?portraitInflation=1`, or `localStorage.hobunjiPortraitInflation = '1'`;
`HobunjiPortraitInflation.setParams({enabled})` at runtime). Off by default until it has been checked on a real
GPU and under WebGPU.

**Which settings apply where (decided):** *body* sprites and body cosmetics (everything the portrait compositor
traces as kind `flat`: skin, face, hair other than side hair, appearance cosmetics) inflate **as one** with the
shared whole-body settings (height x1, seam level x1, falloff x1, seam inflation 20%, front/rear 10%, edge
falloff 40 px: the lab's per-sprite source with the head sprites set to Inflate, as tuned 2026-12-17; it was 300%/300%
before). *Clothing-like* sprites (kind `inflate`: overwear, torso clothing, hoods, pauldrons, hats, side hair)
use **per-sprite mode and multipliers** (`mode`, `scale`, `seam`, `falloff`, plus `add`), defaulting to
inflate x1 x1 x1, add 0. `add` also applies to body sprites (the tusks case). Eyes, blinks, mouths and other
expression marks never seed seams (they are vetoed by name); they project onto the surface.

How it runs: appearance bakes get a sprite trace from `portrait-utils.js` (`traceFor`/`noteTrace`, only when the
outfit changed; life refreshes reuse it), `drawVariantCanvas` carries the link from the texture to its source
canvas (and the rear mirror). Per face one half-float texture (silhouette and ink distance), one nearest 8-bit
owner-id texture, and a 256-entry parameter table (amount, seam level, falloff px) that is rewritten only when
settings change. Vertex shader: three texture fetches and a few ALU ops, before skinning, in GLSL and as a TSL
`setupPosition` port. Per-sprite values enter through `HobunjiPortraitInflation.setSpriteInflation(match, spec)`
(match = layer URL, file name; later the item data in section 4).

Measured in headless Chromium (software GL): height + owner build **2.6-4.2 ms for a 200x200 portrait**, once per
appearance, on the CPU (a chamfer pass; the GPU jump-flood replacement keeps the same texture contract and is the next
step if this shows up on phones). Per frame there is no CPU cost. The trace adds a readback per drawn sprite at
bake time; measure it on a real device before enabling for crowds.

Pictures over 256 px across (500 px portraits, pants, overwear) build their distance fields on a reduced copy (`FIELD_MAX`,
an integer step: 500 -> 250): a block is opaque when half its pixels are, and ink when any of its opaque, un-vetoed pixels is
dark, so 1-px outlines survive; distances are scaled back to full-size pixels. The fields pass drops from ~8.4 ms to ~3.9 ms
on a 500x500 picture, for shapes softened by about one source pixel (pants depth: max 4-9%, mean 0.15% of full-size bake).

The pants rear shell is attached with `shareFrom: <front material>`: it brings the front up to date and reuses the front's
measured surface (distance fields, texel loop, hair fill), adding only its own sign, flat hem and shading. A shell that is
shared from keeps its measured surface too, so a hem refit (`setFlatDepth`) alone skips the measure on both shells.
`debug().shared` counts the bakes that reused a measure.

A picture can be measured from another one: `texture.userData.hobunjiInflationMeasure` or `image.hobunjiInflationMeasure`
(drawn at the shown picture's size, part of the bake key). A shoulder pet with an authored split frame (the grehlr: run1 right
half on the card, idle left half on a cloned overlay card, split at `frameShiftX`) used to bake two domes that each closed at
the split line and parted there. `player-body-attachment-bridge.js` now measures both cards from the combined silhouette
(`companion.__hobunjiShoulderSplitMeasure`, built only while inflation is on), so the halves form one dome. The shoulder
spline only moves card vertices within the plane and the baby head warp produces a new picture (re-baked), so neither
needed an ordering change.

Full game boot (headless, `?portraitInflation=1`): 41 portraits and 82 materials patched, 14 height builds in the first minute (only portraits that draw build), 0 untraced faces, 49 ms total build time, no page errors.

**Pants and animals (spike).** Pants: each garment material is attached with `attachMaterial(..., {early:true,
defaultKind:'inflate', defaultKey:'pants'})`; the depth is added in rest space right after `begin_vertex`, before
the garment's own GPU skin, so it rides the leg bones (the lab's `setDepthOffsets` CPU path is no longer needed in
game). The pants art has no sprite trace, so the whole garment is one clothing-like sprite named `pants`
(item data / `setSpriteInflation('pants', ...)`). Animals: the front/back cards of `buildAnimalPlaneAvatarModel`
are tessellated 14x14 (only while inflation is on) and each card's material is attached as a body sprite (shared
uniform settings; both cards bulge along their own +z, unlike the portrait's single front/back mesh). Game boot:
36 garment and 32 card materials attached, no page errors; in the lab both built their height data (pants 500x500
about 12-15 ms, animal sprite 831 px wide about 16 ms, once per appearance). I did not get a clear screenshot of
either (the lab framing hides the animal), so the look is not yet reviewed.

**Sampler audit (done for the CPU consumers).** Everything that asks "where is the portrait surface at bind-space
(x, y)" goes through the torso wrap's `offsetZ` / `addWorldOffset`; there were exactly three call sites. Each now adds
`HobunjiPortraitInflation.offsetZ / addWorldOffset` on top:

| Consumer | Where | Status |
|---|---|---|
| Hand shoulder anchors, any landmark (`resolveSkinnedPixelWorldPosition`, both the grid and the analytic path) | `png-plane-avatar.js` | adds inflation |
| Seated geometry (per-vertex posed surface; re-solves when the inflation `stateKey` changes) | `png-plane-avatar.js` | adds inflation |
| Shoulder pets / perches (`terms` loop) | `shoulder-pet-attachment-runtime.js` | adds inflation |
| Overwear wing mask (fragment gate against the curved surface) | `overwear-hand-occlusion.js` | **not changed**: it still compares against the torso curve only, so a hand can sit a few percent of portrait height proud of an inflated cell without being gated. #2821 rewrites this gate; reuse `hobunjiInflateZ` and the same textures there rather than patching the old one. |
| Outline occluders / depth-edge passes | render pipeline | PNG billboards get none; unchanged |
| Two inflated characters interpenetrating | scene | cosmetic only, not addressed |

The CPU twin is a 32x32 copy of the depth per face (`surfaceGrid`), built lazily from the distance fields the bake
already holds, so there is **no GPU readback** at all (the readback in the earlier sizing estimate is unnecessary
while the fields are built on the CPU; it comes back only if the build moves to a GPU jump-flood). It follows the
camera side exactly like the torso curve (`bendSign`), applies the same uv transform as the shader (portrait flip,
rear mirror) and re-reads the live settings, so tuning needs no rebuild. Unit-tested to match the shader formula.

**Animal amount multiplier.** Visual review showed animal cards rising about 4x less than humanoid portraits under the
same settings (their small outlined cells sit under an image-height falloff). Cards now carry `cardScale` (default 4,
0-12, `HobunjiPortraitInflation.setParams({cardScale})`) which multiplies the shared amount only; authored `add` is
never multiplied. Edge-on, the card's lens shape is now clearly thick instead of a sliver.

Not done yet: WebGPU path untested (TSL port written for portraits and cards; the pants garment's TSL skin overrides `positionNode`, so pants need their own TSL port); hostiles and any animal whose head rig replaces the cards; rear inflation for pants; sampler audit.

## 7. Phases

1. **Spike in the lab**: replace the extra mesh with the vertex term on the real
   portrait material, fed by a JFA height texture; measure bake time and frame
   cost. Delete the CPU depth path.
2. **Data**: add `inflation.add` to the cosmetic schema and loader; lab "Save to
   item"; fill in starting values.
3. **Characters**: wire into `png-plane-avatar.js` for player/NPC/enemy; surface
   function shared with the torso wrap; LOD fade; quality preset switch.
4. **Pants** vertex path (replace `setDepthOffsets`).
5. **Animals** cards.
6. **Samplers** audit and fixes (hands, pets, wing stencil, seated).
7. **Hand merge** on top of #2821's halves (section 5): anchor query, cuff ring,
   stencil fallback.

## 8. Open questions

- CPU surface copy for the samplers vs. tolerating inflation there (section 5).
- Whether breathing/emote warps apply to the composite before or after the
  height is derived; the height must be built in the same space that is drawn.
- Production mesh density for inflated characters, or seam-aware tessellation.
- Where the per-species/animal defaults live, and whether any species is exempt.
- Whether additive amounts are per layer or per item with layers inheriting.

### 6c. WebGPU checks

* The shader is now a single fetch of a **baked signed-depth texture** (128², half-float, one per face, written on the CPU when the
  appearance, a setting or the on/off state changes). No per-draw uniforms, tables or id textures: the GLSL patch is
  `transformed.z += texture2D(hobunjiInflateTex, vMapUv).r` and the TSL port is `positionLocal.addAssign(vec3(0, 0, tex.sample(drawnMapUv()).level(0).r))`.
  The earlier uniform/table design evaluated to zero under `WebGPURenderer`'s WebGL2 backend (products of baked-table values and
  distance samples came out ~0); the texture design displaces identically on both paths.
* Verified here with `?renderer=webgpu-webgl` (the only way to run the node/TSL path in this sandbox; headless Chromium has no
  `navigator.gpu`): a test card inflates by the same +44.65 px centroid shift as the GLSL path, and the game boots with 36 portraits /
  31 garments / 34 cards patched and no errors on both renderers.
* **Re-bakes reach the GPU** (toggle, setting, outfit change; verified both directions on the forced WebGPU path) because the TSL
  port is installed as the material's `positionNode` at patch time. The same nodes referenced from inside a `ports.extend(...,
  'setupPosition', ...)` override froze at their first-draw value (bisected with plain materials: texture and `fromDrawn` uniform
  alike; a pre-set `positionNode` updates every frame). `portrait-gpu-breathing.js` and the other `extend` ports use that pattern, so
  they likely have the same limitation in this mode: worth checking on real WebGPU. **Confirmed on a breathing-shaped test**
  (`extend` on `setupPosition`, a `fromDrawn` value read from `object.userData`, `positionLocal.addAssign`): changing the value after
  the first draw does nothing in `webgpu-webgl`, while the same value feeding a pre-set `material.positionNode` moves the card at
  once. Not changed, because the fix is not a drop-in: three assigns `positionNode` AFTER skinning (`setupPosition` order: morph,
  skin, displacement, instancing, positionNode), whereas breathing's GLSL and TSL offset is applied BEFORE skinning. Same pattern
  (candidates to check): honeyfuzzle, furniture banner/patterns, cloud-forest-fog fade. Pants (`early`) get the same pre-set `positionNode`
  (`positionGeometry` + depth); `pants-garment-renderer.js`'s TSL skin starts from `this.positionNode || positionGeometry`, so the
  depth is applied in rest space ahead of the skin, as in GLSL. Verified on a pants-shaped test material (an `extend`ed skin over the
  pre-set node), toggling both ways; the real pants garment itself is never visible in-game (underwear hides it), so it is untested
  as a drawn garment.
* Still untested: real WebGPU hardware and phones.

### 6d. On-device probe (`js/portrait-inflation-probe.js`)

Open the game with `?portraitInflation=1&inflationProbe=1` (or call `HobunjiInflationProbe.show()`). After ~6 s a box at the bottom left
shows PASS / FAIL / ERROR, the renderer class, the backend (`WebGPU` or `WebGL2 (fallback)`) and the pixel counts of a test card drawn
plain vs with inflation attached (PASS = at least 15% more pixels). It is the check to run on a real WebGPU device or a phone.

### 6e. Baked shading

The bake's G channel holds a shade value: a light from the upper left front (lambert on the depth gradient, 0 on flat areas) minus a cavity
term (depth below its neighbourhood average: seams, creases, overlaps). The fragment shader multiplies the colour by `1 + G`
(`params.shade`, default 0.5, 0 = off, up to 1.5; part of the same re-bake, no extra per-frame CPU). GLSL: after `map_fragment`'s
neighbour `alphatest_fragment`; TSL: the material's `outputNode` (`diffuseColor.rgb * (1 + G)`), set before the build like the
`positionNode` because `ports.extend` nodes do not receive texture updates. Verified in the lab (shade 0/0.5/1 at an oblique view) and on
the test card on both renderers (mean luminance 230 flat to 199 at shade 1.5, toggling both ways). Side effect: the TSL path no longer
applies fog on inflated sprites.

### 6f. Order of operations (skin vs inflation)

The GLSL patch adds the depth BEFORE three's skinning (`#include <skinning_vertex>` anchor), so it rides with the bones. The TSL
`positionNode` runs AFTER skinning, so it used to add a fixed local +Z: bones that rotate a plane (neck/torso twists, head rigs) left
the halves of a pillow offset along the wrong axis. The TSL port now pushes along the skinned normal (flipped where the bind normal
points -Z), which equals the bone-rotated bind +Z. Verified on a skinned test plane with the bone at 1.0, 0, -1.0 and 1.3 rad: GLSL
and the node path give identical pixel counts and centroids (e.g. 25869 px @ x 233 at 1.0 rad on both).

Why humanoids do not show the pillow seam: they are never presented edge-on. `perp-rotation.js` keeps a person within the dead zone
(40°, 20° with inflation on) of facing the camera, creatures 27.5° (13.75°). An animal card seen edge-on is a lens whose two mirrored
halves meet at a centre line; that line is the seam seen in mounts from above. Halving the dead zone lets planes turn closer to edge-on.

### 6g. Seam fill

Animal cards are double-sided while inflation is on (`attachMaterial`, card state) and the inside of a dome renders black
(`gl_FrontFacing` in GLSL, `frontFacing` in the TSL `outputNode`), so where the two halves part (steep slopes, neck/yaw folds of head-rig
cards, edge-on views) you see a dark filled seam instead of the world behind. The silhouette also fades to black over ~3 px at
`params.rim` (default 0.4, lowered from 0.8 because in game it read too dark; 0 = off) through the bake's G channel. Humanoid portraits are unchanged (their two groups share one
geometry and stay single-sided).

### 6h. Lab parity (2026-12-17)

Checked in the Camera Geometry Lab with "Game facing deadzone" off, at five orbit angles, against the lab's own module set
up the way it was tuned: per-sprite source, every sprite on Inflate at x1, scalp hair 0% additive, bodywraps and pauldrons
15% additive (item data), overwear and pants 25%. The silhouettes and bulges match from front, oblique, edge-on and back.
Changes that got there: body multipliers 3/3 -> 1/1 (`scale`, `falloffScale`); `ROLE_ADD` side/front/back hair 0 (facial
hair stays 25%); animal cards keep their old depth through `cardScale` 12 and `cardFalloff` 3. The one intended difference
is shading (`shade`, now 0.35; the lab is unlit), whose light term now reads the blurred depth so it no longer streaks.

### 6i. Distance from seams, not cell size (2026-12-17)

The original curve rises with distance from the nearest black line over the long edge falloff (40 px per 200), so a cell's
height depends on its size: the rough cloth poncho's one broad cell domed to ~21% of portrait height with a slope too gentle
to read as a step, while the tankan wrap's narrow strips never got far from a line and sat as one lifted slab (~8%) with a
crisp shelf at its edge (from its additive). Clothing now rises by distance from seams: from the seam level at a line, over
`shelf` px (default 6 per 200), to `plateau` (default 25%) of full height, then level. Broad and narrow cells end at the same
height; the poncho now peaks ~8.8% and reads like the wrap. Body sprites keep the original curve. The lab module has the same
formula (`Clothing shelf width` / `Clothing plateau` sliders, both sources); in the lab's Game source the two sliders drive
the game module live. Verified lab vs game at three angles on both outfits, shelf on and off.

Animal cards (one big body cell whose outline is its silhouette) use the same idea on both distances: outline and inner lines
climb over `cardShelf` px (default 10 per 200 of card height) to `cardDepth` (default 7% of card height). Tails, legs and ears
now get the torso's thickness instead of a torso lens with flat limbs (drenkirra, voorg-ass, grehlr checked edge-on).
`cardShelf: 40` restores the older `cardScale`/`cardFalloff` curve.

### 6j. Hair inheritance and per-piece settings (2026-12-18)

Side hair and beards (trace roles `sideHair`, `facialHair`) no longer carve their own outline into the face. With
`hairInherit` (default on), the bake (1) keeps their outlines out of the seam field for everything else, so the face around a
braid does not crease; (2) fills each hair texel with the surface around it (row/column interpolation weighted to the
shorter crossing, then relaxation; transparent counts as 0), and (3) adds the hair's own shelf on top, ramped in from the
hair's edge over `hairBlend` px per 200 (default 10; 0 = a hard step). A braid therefore starts level with the face and rises
like a ramp to its shelf. Unit test: synthetic body with an outlined braid (scripts/test-portrait-inflation.js).

Item data (`"inflation"` on a cosmetic or a layer) now also takes `shelf` (px per 200; 40 = the original curve), `plateau`
(0-1) and `blend` (px per 200, hair only), each optional. Clothing takes the shared shelf; body sprites and appearance
cosmetics keep the original curve unless they set their own. Height/seam/falloff multipliers still apply to clothing only
(the body inflates as one). `HobunjiPortraitInflation.shapeFor(key, kind, role)` and `getSpriteInflation(key)` expose the
resolved values.

The Camera Geometry Lab's **Game** source has a per-piece panel for every traced piece on the character (clothing and
appearance cosmetics) and the hair controls. Edits go straight into the game module, and the panel prints the matching
`"inflation": {...}` item data to paste into the cosmetic's JSON.

### Standard additive by garment weight (reusable pattern)

When a garment's art is authored, give it the additive (`"inflation": { "add": ... }`, percent of portrait height) for its
weight class. The slot default covers the common case, so most items need nothing in their file:

| Class | Additive | Examples | Where it is set |
| --- | --- | --- | --- |
| Torso clothing | 10% | tunics, bandoliers | slot `torso` default |
| Thin overwear | 15% | fine poncho, rugged poncho base, rough cloth poncho, fine poncho trim | slot `overwear` default |
| Thick overwear | 20% | rugged shoulders (layer), tankan / fine bodywrap (item) | item or layer `inflation` |
| Pauldrons | 25% | rounded pauldron | slot `pauldron` default |
| Pants | 20% | pants garment | `STANDARD_ADD.pants` |
| Masks | 25% | festival masks, Hachutu binding mask | item `inflation` |
| Hoods | 20% | simple, fine, fur, fur-lined, ragged, Anuri's hood | item `inflation` |
| Back hairstyles | 25%, rear half only | ponytails, splayed knots | item `inflation` with `"addSide": "rear"`; behind-view replacements in `scratchbones-config.js` (`layerReplacements[].inflation`) |
| Front hairstyles | 25%, front half only | forward tufts, fringes | item `inflation` with `"addSide": "front"` |
| Body pieces | head 5%, torso/arms 0% | head sprite, species head overlays (ur-head), rear skull; torso; each arm | species JSON `inflation.body` (default head = `params.headAdd`) |

Overrides are keyed by the sprite's file name, so art shared by several items (`poncho1_mao_m.png` is in three ponchos)
gets one value: keep shared art in one class. A thick layer inside a thin item (rugged shoulders in the rugged poncho) is set
on the layer, which merges over the item. Side hair (0%) and beards (25%) take `sideHairAdd` / `beardAdd` on top of the
surface they inherit; a piece's own `inflation` (on the item, layer, or for appearance cosmetics on the part) overrides that.
`addSide` (`front` | `rear`) limits a piece's add to one half of the portrait: back hair on the front plane stays at the body
level while the base head sits 5% above it, and the same hairstyle's rear art takes its 25% on the back of the head.

### Layering: body pieces set the level, everything else stacks on it (2026-12-18)

The portrait trace records every layer's coverage (`trace.cover[id-1]`, a 128-square bitset in image space, hidden parts
included) and the species (`trace.species`). Body pieces carry trace roles `head` / `torso` / `armL` / `armR`.

- **Body piece** (topmost at a texel): its full dome at its offset, per species:
  `"inflation": { "body": { "head": 0.05, "torso": 0, "armL": 0, "armR": 0 } }` in `config/species/<id>.json`
  (registered by portrait-utils.js through `registerSpeciesJson`; missing roles: head = `params.headAdd`, others 0).
  A sprite's own item data (`setSpriteInflation`) still overrides its piece.
- **Anything else** (clothing, hair, eyes, expressions, masks, hoods): the level of everything under it, plus its own rise
  (its additive, shaped by its own shelf and seams, so clothing still quilts). The level walks the layers beneath in draw
  order: a body piece sets it to that piece's real surface (the mean depth of its visible interior; a fully hidden piece
  uses its seam level), anything else adds its interior level (additive x plateau for clothing, the additive for body-like
  sprites). So a pauldron over a poncho over a tunic over the torso rises over all three.
- The level from hidden layers is blurred over 3 texels (opaque texels only): a hidden tunic hem under a poncho is a swell,
  not a ridge. The topmost sprite's own rise stays crisp. The level is multiplied by the outline falloff, so the front and
  rear halves still close at the silhouette.
- Side hair and beards keep their inherit fill (they take the surface around them, which now includes the layering).
- Pants, animal cards and traces without coverage keep the old per-sprite behaviour.
- Lab (Game source): **Body pieces (this species)** sliders set head / torso / arms for the species shown, live, with the
  species-file snippet and a reset to what the file says. The lab picks every appearance and headwear slot (front/back/side
  hair, beard, eye mark, upper face, hat, hood, mask). Masks are traced as clothing (they quilt on the clothing shelf).

### Lab: hair pickers and the item-data diff (2026-12-18)

The Camera Geometry Lab picks right and left side hair and facial hair (default: the species roll). In the Game source, the
hair section has side-hair and beard offsets, and **Build diff** writes every piece edited in the per-piece panel into the
cosmetic JSON it came from (`HobunjiPortraitInflation.spriteSources(name)`, recorded when portrait-utils.js registers each
file) as a layer- or part-level `inflation` line, keeping only what differs from the item or slot standard, and prints a
unified diff against the file on disk. Pieces with no cosmetic file (body sprites, the pants garment) are listed instead.

### 6k. Pants: both directions, no foot mask, hems thickened to the foot (2026-12-18)

Only while inflation is on (`?portraitInflation=1`); with it off the pants draw exactly as before (one double-sided mesh,
foot stencil mask, foot depth push).

- **Both directions.** `pants-garment-renderer.js` draws two meshes over the one skinned grid: `PantsGarmentMesh` inflated
  toward +z and `PantsGarmentMeshRear` toward −z (`attachMaterial(..., {sign: -1})`), with the same compositor tags. Both use
  the pants' 20% standard additive. They meet at the outline: no separation, just deformation.
- **No foot masking.** `applyFootDepthBias` gives 0 (no foot depth push), `footOcclusionSuspended` is true, and the garment is
  not bound with `setPantsFootOcclusion`. The feet draw by plain depth.
- **Hems thickened to the foot.** `attachMaterial`'s `flatDepth(x, yTop) -> {depth, mask}`: near each leg-opening spline
  (`CUFF_CORE` .03 fully, easing out by `CUFF_FADE` .12, the same garment units as the ankle hoop) the regular inflation is
  replaced by one constant thickness, still closed by a short outline falloff (a quarter of the usual) so front and rear never
  part. The thickness is shrinkwrapped to the foot under each opening (below). `setFlatDepth(material, fn)` swaps it later.
- **Hem fitted to each foot GLB, not per frame.** `procedural-leg-animation.js` caches `foot.userData.ankleProfile` when a
  foot is built (fallback or GLB, each with its own setup): the top third of the foot, 12 bins across X, with each bin's Z
  reach in front of and behind the ankle, in neutral shoe-local units. `legHandle.getFootAnkleProfile(side)` scales it like
  `getFootWidthX` (the foot's live scale, so species/age/size settings apply, times the rig's extremity ratio; mirrored X for
  the left GLB). The pants' `alignToRest` (bind, anatomy revision or width change only) already stretches each opening to the
  foot width; it now also maps the opening's rest X span across that profile (`fitHems`) and re-bakes both shells once. Each
  hem texel takes the front (or back) reach at its fraction across the foot, plus 6% padding.
- **Hem bound to the foot.** `installGpuSkin` gives each grid vertex a `pantsFootW` (left/right) weight once: the same cuff
  mask, limited to that leg's half. Every pose update, `updateFootTurns` works out each foot's turn relative to its standing
  orientation (leg root, avatar-local) and folds out the garment calf's own rotation (D = Rcalf⁻¹ · Rfoot, pivot at the
  garment's rest ankle). The vertex shader (GLSL and the TSL port) turns the hem by D in rest space just before the calf
  skin, so after skinning the hem carries the foot's orientation. Only two mat3/vec3 uniforms change per frame, like the bone
  uniforms; the CPU skin applies the same turn. The ankle-ring correction measures its anchor on the un-turned skin so it
  does not fight the turn. Foot-only motion (a roll while the legs hold still) also counts as a pose change. Measured in
  the lab: a fully bound hem vertex stays within ~1.5% of the foot's size in the foot's own frame under roll and yaw (the
  rest comes from the garment's flattened ankle not sitting exactly on the real ankle).
- `inside: ±1` (generalising the cards' black back faces) is set on the pants shells too, oriented from the grid's winding,
  so any place the shells do part shows black, not the world.

### Shading floor (2026-12-18)

In game the baked shading multiplies on top of the scene's own lighting, so a deep cavity at night went close to black.
`params.shadeDark` (default 0.15) caps how far the interior shading may darken: never below 85% of the art's colour. The rim
at the silhouette is separate (`params.rim`, now 0.4). The lab's "Darkest shading" slider (0–100%) sets it live;
`setParams({shadeDark: 1})` restores the old, unclamped look.

### Simple mode (2026-12-18)

`?portraitInflation=simple` (or localStorage `hobunjiPortraitInflation=simple`, or `setParams({mode: 'simple'})`) is a reduced
mode kept beside the full one while that stays in development. Only overwear and pauldrons inflate (portrait-utils tags them
with the trace roles `overwear` / `pauldron`), each by its usual additive over a flat portrait. Body pieces, torso clothing,
hoods, hats, masks, hair, pants and animal cards stay flat; layers drawn on top of a garment (head, beard, hood) still take
the garment's level under them, as in the full mode. Pants keep their normal foot masking and get no rear shell
(`inflates('pants')` is false). A portrait with no garment skips the measure entirely and bakes zero depth with no shading. The rim
darkens only where something rises. `HobunjiPortraitInflation.inflates(what)` answers per owner ('portrait', 'pants', 'card',
or a role); `mode()` gives the current mode. The lab's game panel has a Mode picker that switches it live.

### Two-plane prototype (lab, 2026-12-18)

The model under consideration for the simple mode: the avatar's main plane holds everything except overwear and pauldrons and is
never touched by inflation; a second, inflating plane holds only the overwear and pauldrons. The lab prototypes it with
Inflation source Uniform/Per sprite, "Separate, inflated overwear faces", Inflated surface "Overwear only" and "Pauldrons on
the inflating plane" (default on). The compositor's `overwearSplit` can now also take `mid` and `pauldron` canvases: it then
captures below / overwear / mid (between the overwear and pauldron stages: head, beard, hood, mask) / pauldrons / above, and
sets `split.pauldronSplit`. The base plane is below + mid + above. The inflating plane is the overwear minus mid, with the
pauldrons over it, all minus above, so each pixel shows on exactly one plane, as in the flat composite. Preview pants stay flat in this model.
Not in game yet. The open question is the layers drawn over the overwear (head, beard, hood, mask): they sit on the flat plane
behind the garment's bulge.

The game-panel "Two planes" toggle (`?portraitInflation=simple&labTwoPlanes=1`) runs this split with the game module's own
depth. The garment plane's materials are clones of the portrait's patched materials, and the slice trace is filed against the
garment picture (`noteTrace`), so the overwear and pauldrons rise from the module's defaults (shelf, plateau, seam level, falloff,
shading, rim) and each piece's item data (overwear 15–20%, pauldrons 25%, item `inflation` blocks). Pauldrons stack on the
overwear under them. It runs in simple mode, so nothing under the garment lifts it. The flat plane's picture carries
`hobunjiInflationFlat`, which the module treats as off (zero depth, no shading). The lab keeps only a 0.2% gap between the planes.

Pauldrons and face masks (simple mode, revised): they are NOT stacked on the overwear. Each rises as a sheer step to its additive × plateau
(pauldrons and masks 25% × 0.25 = 6.25% of portrait height, a tad above a thin overwear's 3.75% / thick 5% surface) at its own outline, level across the piece: no ramp, no seam dips, nothing
from beneath (`SOLO_ROLES`, `rows.solo`). The step is in the baked depth itself, the same way a flat beard used to cut through a
raised poncho, so the overwear around the piece keeps its own height. Masks join the simple mode (trace role `mask`). In the two-plane
capture, masks and pauldrons are labelled 'mask' / 'pauldron' slices, which the lab folds into the inflating plane. Lab check
(kenkari, rough poncho, rounded pauldron, grehlr festival mask): first at the full 25% (too high),
then at 6.25%, with hard steps at both outlines. Standing alone, they also add nothing to the level of what is drawn over
them. The rear view draws the mask under the poncho, and the grehlr mask's four layers had lifted the rear poncho to 16.2%; it is
now 3.1%.

Beards and side hair on the inflating plane (2026-12-18): the two-plane capture is now an ordered slice list. `overwearSplit.make`
is a canvas factory, and `split.slices = [{plane: 'base' | 'garment', canvas}]` follows the overwear stage. Overwear, pauldrons,
facial hair and side hair go to 'garment' when drawn after the overwear (front view; from behind, side hair is drawn under
the body, so it stays on the base). The lab paints garment slices onto the inflating plane, and each later base slice erases
what it covers. This replaces the mid/pauldron variant.
In simple mode, beards and side hair are flat themselves (`blendHair`). Each hair texel takes the level under it (the overwear's,
where the overwear's hidden coverage lies beneath; 0 elsewhere), smoothed together with the surface around it over the existing
`hairBlend` distance (10 px per 200; 0 = a hard step). It also eases down to its plane's outline over that distance. The full mode
keeps `inheritHair`.

Pauldron and mask edges at the avatar outline (2026-12-18): a pauldron or mask keeps its sheer step where it meets other sprites
or the edge of the inflating plane, but closes smoothly over its shelf at the avatar's own outline. That is where it meets its
own sprite on the other face. On a single plane the picture is its own outline. On two planes the owner passes the whole avatar as
`image.hobunjiInflationOutline` (same size and mirror); the lab builds it from the slices.

Hoods (simple mode): trace role `hood` (hood and hood-back layers, and the beard-negotiated '(hood)'). They inflate by their own
authored additive (20%) and stack like the overwear, on the overwear where it lies under them and on the flat body elsewhere. They
go on the inflating plane in the two-plane capture (the rear hood trim, drawn under the body, stays on the base). Where a hood
meets overwear, both sides blend into each other over the hair blend distance (`blendSeam`, `params.hairBlend`), with no step.

Pauldrons on a plane of their own (lab game depth, 2026-12-18): `OWN_PLANES = ['pauldron']` in the lab's `overwear-inflation.js`.
Each inflating plane's picture is its own slices in draw order, erased by every later slice of any other plane. So each pixel
shows on exactly one plane: base, garment, then pauldron, each one gap further forward (`gap * (k + 1)`).
The bake has two picture flags for this:
- `image.hobunjiInflationHide = ['pauldron']` on the garment plane. Hidden roles take no amount of their own and are layered, so
  the garment plane carries the overwear surface on under a pauldron (out of sight) and doesn't dip toward its hole. Its fields
  are measured from `hobunjiInflationMeasure`, the garment picture with the pauldrons painted in.
- `image.hobunjiInflationOwnPlane = true` on the pauldron plane. The solo pieces ignore the picture edge (no drop there) and only
  close smoothly at the avatar outline (`hobunjiInflationOutline`).

Narrow hood cells (simple mode): the hood's falloff is capped per texel at the half-width of its cell, `min(distance to the
outline, distance to the holes)`. `cellHalfWidth` propagates the ridge value down each texel's steepest-ascent path, so a thin band
of hood around the far side of the opening rises over its own width instead of a falloff tuned for the broad hood. A 10 px band
reaches about 90% of the broad hood's height; without the cap it reached about 7%.

### Evening pass (2026-12-19)
`evenOut`, the last step of `bake`, runs in both modes, after layering, hair, the hood seam blend and everything else. It is an
edge-preserving box filter:
- **Radius:** `params.smooth`, in px per 200 (default 6; 0 = off).
- **Which neighbours mix:** each texel averages the opaque texels around it whose depth is within `params.smoothKeep` × height of
  its own (default 1.5%). The weight is `1 - (Δ/limit)²`. A step taller than the limit isn't evened out.
- **Pauldrons and masks** (`rows.solo`) mix only with their own sprite, because their step onto the overwear (1.25%) is below the
  limit.
- **Outline:** the pass eases in from the silhouette, `smoothstep((sil - 1) / radius)`, so the outline stays at 0 and the front
  and rear still meet.
- **Simple mode:** only rising texels move, and only from each other, so the flat parts stay flat.

Lab measure (poncho + rounded pauldron + simple hood, two planes): the mean |Laplacian| of the overwear plane's depth, away from
any step, fell from 8.6 to 4.9 (front) and from 9.4 to 7.0 (rear). The pauldron plane didn't change. A radius of 12 evens no more
than 6: what's left is bigger than the 1.5% limit, so raise "Keep steps over" to even it too. The lab sliders are "Even out" and
"Keep steps over".
