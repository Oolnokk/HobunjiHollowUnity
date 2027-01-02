# Visual render pipeline — read this before any visual change

This is the map of how a gameplay frame gets drawn, who owns each step, and
what you must not break. It exists so a change to one visual (an outline, a
billboard, a pose, a cull) does not silently change another. If you add or move
a visual owner, update this file in the same change.

It pairs with [`visual-authoring.md`](visual-authoring.md), the repository's
contract for what each visible component may look like: authored ink on PNG
portraits/pants/billboards (never a generated outline), one inked PNG stretched
over each detected hard-edged surface, generated outlines only on curved 3D
parts (hands, feet, trees), and the player campfire as the only flame source.
That document says *what* is drawn; this one says *how and when* it is drawn
and how to check it. Read both before a visual change.

## 1. One frame, end to end

```
gameLoop (game.js)
 ├─ simulation, camera (updateCameraPosition), vegetation cull tick
 │    (ZoneVegetationCull.tick, ~7 Hz), mesh/visual updates
 ├─ RuntimeFrameScheduler.checkpoint('pre-render')   ← pose/hand/stance writers
 ├─ WorldRenderPipeline.renderFrame(now)             ← js/world-render-pipeline.js
 │    1. DynamicSurfaces.runBeforeRender, then render scopes suspend
 │       (update scene mechanisms once, then hide/merge draw-only objects)
 │    2. RenderHooks.beginWorldFrame  ('frame' presentation hooks armed)
 │    3. ActorRenderOcclusion.beginFrame
 │    4. passes (below)
 │    5. finally: ActorRenderOcclusion.endFrame → RenderHooks.endWorldFrame
 │                → scopes restore in reverse order
 └─ 2D overlays, lighting overlay, HUD (canvas, not WebGL)
```

Everything between steps 1 and 5 is **render-only**: by the time `renderFrame`
returns, every visibility toggle, merged batch, composed pose and swapped
material is back to its gameplay state. Gameplay, raycasts, saves and the next
frame never see render-only state. Keep it that way.

### Passes (outlines on — the default)

| # | Pass (capture label) | Draws | Layers | Into | Owner |
|---|---|---|---|---|---|
| 1 | `main` | the whole active scene | all | `mainRT` (colour + depth/stencil) | world-render-pipeline.js |
| 1a | ↳ held-object replays | ground depth, held items, hands, feet, water | `GROUND_REPLAY`, `HELD_OVERLAY`, … | `mainRT` | held-object-render-order.js (wraps the main render call) |
| 2 | `pngDepth` | PNG avatars, depth only | `PNG_OCCLUDER` | `mainRT` | png-plane-outline-occluder.js |
| 3 | `actorProbes` | nothing (GPU queries on existing depth) | — | — | actor-render-occlusion.js |
| 4 | `shell` / `screenOutlineMask` | inverted-hull ink or selective curved geometry depth mask | `SHELL_OUTLINE` | `mainRT` / `shellMaskRT` | world-render-pipeline.js |
| 5 | `target` | reticle target highlight (only with a target) | `TARGET_HIGHLIGHT` | `mainRT` | world-render-pipeline.js |
| 6a | `screenInkBeforeAtmosphere`, `screenInkCopy` | screen ink before active mist or GPU Kanthic darkness | fullscreen | color-only scratch → `mainRT` (depth/stencil preserved) | world-render-pipeline.js |
| 6b | `mist` | Cloud Forest / blizzard mist redraw (when active) | `MIST_REDRAW` | `mainRT` | cloud-forest-fog.js |
| 6c | `kanthicEngraving` | GPU darkness, then depth-tested emissive room glyphs | glyph proxies | `mainRT` | cloud-forest-fog.js |
| 6d | `impactRefraction` | localized air refraction at impact face/edge (only while an impact is live) | private scene | scratch copy of `mainRT` colour → `mainRT` | impact-refraction.js |
| 7 | `seamId` | material-ID buffer (off by default) | `MATERIAL_SEAM_ID` | `seamIdRT` | world-render-pipeline.js |
| 8 | `composite` | `mainRT` → canvas, with painterly if enabled | — | canvas | outline-composite-material.js, painterly-postprocess.js |
| 9 | `perception` | Perception Mode silhouettes | `PERCEPTION_MODE` | canvas | perception-mode.js |
| 10 | `worldText` | popup/dialogue + active Scratchbone ink and halos; only notes use actor depth | `WORLD_TEXT_OVERLAY`, `SCORE_ACTOR_DEPTH` | canvas | outline-render-performance.js |

Outline strength is per object: `userData.hobunjiOutlineInk` (0..1, absent = 1). The screen mask writes it to its red channel, which the composite multiplies into the ink; the shell hull is thinned by it. `js/zone-tree-fade.js` owns it for Cloud Forest trees (time ramp × fade opacity × distance ramp inside the outline radius, set by `zone-vegetation-cull.js`).

In screen mode with active atmosphere, the early ink resolve disables painterly and seams temporarily, copies only color back, and turns off duplicate screen ink in final presentation. Kanthic glyphs and brazier flame particles still use untouched scene depth. Braziers replay the original authored particle geometry in the existing room-local emission pass, without a broad halo; their local light pools cap at 0.95 tiles, with full proximity strength inside 1.1 tiles and a smooth fade to zero at 3.2 tiles (including vertical separation). The scratch target is lazy and reused; no extra draws in ordinary clear areas or shell/none modes. The explicit paint-first Render A/B override bypasses the early resolve for comparison. Frame captures expose both draws and `snapshot().lastFrame.screenInkBeforeAtmosphere` reports the path.

Two independent, default-off experiments live under Settings → Render optimizations → Experimental depth outlines. Distance taper scales the existing 12-texel inward sampling radius from full width at view depth 5 to 35% at depth 30. Wobble uses two smooth world-space waves reconstructed from the existing center depth and a reused camera clip-to-world matrix; it varies the four symmetric offsets by up to 32% nearby and fades completely by depth 30, skipping world reconstruction at that distance. Both affect only the screen-depth mode and preserve the visible-curve mask, authored PNG ink, target highlights, atmosphere and painterly ordering. They add no depth samples or draw passes. Pixel Probe reports requested/active state and the early-atmosphere path; Render A/B includes independent and combined experiment variants without altering saved preferences. Actual GPU cost and visual tuning still need device A/B.

Outlines off: `main` straight to the canvas, `actorProbes`, `target`,
`perception`. A quiet Western Slope frame is **17 native renders, ~160 draws**
(80 of them the main pass); most of the extra draws are the held-object
replays (`WorldRenderPipeline.captureFrame()` shows the exact list).

### Shoulder-pet paired color ordering

The shoulder pet stays upright with its grip on the authored perch. It switches between two poses 180° apart, with independent head glances. The existing post-head composer hook pins the grip and resolves the heading against the final owner pose in the same frame. Both poses keep the original directional coverage: viewed from the front, the inward pet covers the owner portrait and the outward pet peeks out from behind it. The rear view reverses that order.

The base world draw sorts just the owner and pet as a pair, including their actual auxiliary and split cards. Paired color writes test against scene depth. The draw temporarily suppresses depth writes within the pair and restores the original material flags before the existing PNG outline-occlusion and mist depth work. Actor X-ray categories and terrain replays are independent of shoulder-pet coverage.

### Volumetric growth and ruin fixtures

Depth-mask participation is a construction-time choice: the shared ice/stone growth generator and the independent Tothal falling icicle builder enroll their depth-writing geometry with outward-facing triangles. Skinned skeleton growth retains the owner's front-portrait stencil in both outline modes so hidden spikes do not ink the portrait. The legacy shell shader uses Three's skinning chunks for normals and positions; interrupted draws release the owner stencil before switching render targets. Rounded basin walls, brazier bodies/rings and physical rods also use the existing generated outline layer. Flat water, flames, contact hitboxes, glyphs, and inked hard-edge masonry are excluded. No additional full-scene pass or frame scan is required; additional eligible mesh submissions occur only in the existing outline pass.

## 2. The owners

| Concern | Owner | Global |
|---|---|---|
| Pass order, outline materials, render targets, composite, target highlight, render scopes | `js/world-render-pipeline.js` | `WorldRenderPipeline` |
| Render-time presentation hooks (poses/transforms applied only while drawing) | `js/render-hooks.js` | `RenderHooks` |
| Names of every `THREE.Layers` bit | `js/render-layers.js` | `HobunjiRenderLayers` |
| Outline tuning (thickness, ally/hostile colours, seam thresholds) | `docs/config/outline-rendering.json` | applied by the pipeline |
| Composite shader | `js/outline-composite-material.js` | `OutlineCompositeMaterial` |
| Held items / hands / feet / pants over ground, x-ray, water tint | `js/held-object-render-order.js`, rules in `js/xray-hierarchy.js` | `HeldObjectRenderOrder`, `XrayHierarchy` |
| Ready ranged weapon card reduces end-on viewing (bounded view-only world-up yaw about the trigger grip, preserves elevation; target 15° cone when feasible) | `js/ranged-held-view-deadzone.js`, called from game.js `updateToolMesh` ranged branch | `RangedHeldViewDeadzone` |
| Matrix reuse between passes, world-text overlay | `js/outline-render-performance.js` | `OutlineRenderPerformance` |
| PNG sprite material/texture path | `js/portrait-utils.js` | `HobunjiSpritePngSurface` (see AGENTS.md) |
| Which characters exist (player, NPCs, enemies, creatures, companions, mounts, shoulder pets, corpses, farm animals) and which visual systems cover which kind | `js/character-visuals.js` | `CharacterVisuals` |
| Held tool/weapon planes for any holder (mastery/metal from the holder) | `js/character-held-tools.js` | `CharacterHeldTools` |
| Condition movement streaks (buff/debuff/enhanced-resource trails) | `js/movement-streak-renderer.js` | `MovementStreakRenderer` |
| Impact air refraction (shockwave distortion) | `js/impact-refraction.js` | `ImpactRefraction` |
| Weapon silhouette glow (condition extra strikes, held swings) | `js/combat/weapon-glow.js` | `WeaponGlow` |
| Which conditions streak/glow, colors, action leases | `js/combat/condition-visuals.js` | `ConditionVisuals` |
| Frozen Tzizkhanash-style Ghost Army sculpture on skeleton-defense Key Statues (stone portrait/weapon + fitted size; original Burden physics unchanged) | `js/key-statue-figures.js` via `js/festival-ancestor-figures.js`; attached/removed by `js/key-statues.js` | `KeyStatueFigures` |
| Shoulder-pet perch/grip solver (one instance per owner) | `js/shoulder-pet-attachment-runtime.js` | `ShoulderPetAttachmentRuntime` |
| Mist depth silhouettes for characters in Cloud Forest mist / blizzard | `js/cloud-forest-avatar-depth-occluder.js` | `CloudForestAvatarDepthOccluder` |
| Wilderness vegetation corridor cull + tree fade targets | `js/zone-vegetation-cull.js`, `js/zone-tree-fade.js` | `ZoneVegetationCull`, `ZoneTreeFade` |
| Procedural wilderness trees drawn in one batch per material (render scope) | `js/wilderness-tree-instancer.js` | `WildernessTreeInstancer` |
| Sky dome, clouds, celestial sprites | `js/sky-dome.js` | `HobunjiSkyDome` |
| Rain / blizzard planes | `js/rain-planes.js` | `RainPlanes` |
| Cloud Forest mist, blizzard mist | `js/cloud-forest-fog.js` | `CloudForestFog` |
| Grass (farm/town) and crops | `js/vegetation-crop-rendering.js` | `VegetationCropRendering` |
| Wilderness grass billboards | `js/zone-grass-billboards.js` | |
| Snow / moss on the up-facing sides of exterior bricks and shingle roofs (Western Slope forts and buildings, houses and barns during a Tothal Shift, Southern Cloud Forest forts); builders pass `topCoat: BrickTopCoat.kindFor(area, { fort })` to `HousePieceGen` | `js/brick-top-coat.js` | `BrickTopCoat` |
| Terrain tile materials, terrain chunks | `js/terrain-tile-materials.js`, `js/terrain-render-chunks.js`, `js/terrain-geometry.js` | |
| Wilderness streaming chunks | `js/wilderness-chunks.js` | `WildernessChunks` |
| Interior/building lighting | `js/farmhouse-flat-lighting.js`, `js/furniture-light-registry.js` | |
| Pixel ratio / mobile budget | `js/mobile-render-budget.js` | `MobileRenderBudget` |
| Static-scenery roots hidden for the PNG-depth and outline passes, and for the held-gear-only / water-only replay draws in `held-object-render-order.js` (cached layer unions, fail open, never nested) | `js/aux-pass-root-prune.js` | `AuxPassRootPrune` |
| Frame-time reaction: lowers animal X-ray replays, then the player's X-ray under sustained load; restores with backoff; never overrides depth outlines (Settings → Render optimizations → Adaptive render quality) | `js/render-quality-governor.js` | `RenderQualityGovernor` |
| Per-frame `dt` cap (default 40 ms; per-device lever `GameFeel.setMaxFrameDtMs`) | `js/game-feel.js` | `GameFeel` |
| Shadow map refresh cadence | `js/shadow-map-refresh-throttle.js` | |
| Camera-relative hand geometry: free-hand shoulder tilt (applied per hand draw inside `procedural-hand-outline-parity.js`, before its shell snapshot) and the parrot hand's far-wing vertex rewrite (off by default since it tore the wing at some angles; the camera geometry lab can switch it on for comparison). Wing/clothing occlusion itself is the screen-space stencil in `js/overwear-hand-occlusion.js`: the rugged shoulder-wrap mask on both wings, only under overwear. Per-overwear fit and the portrait-space grip-direction gate are in `config/overwear-shoulder-wrap-fit.json`, authored in `tools/clothing-species-fit`. Shared by the game and every tool that loads the `held-action-animations.js` hand list; tuned in `tools/camera-geometry-lab` | `js/camera-relative-hand-geometry.js` | `HobunjiCameraRelativeHandGeometry` |
| Shoulder view offsets: an authored 12-key view-angle blendspace (front / ±90° / back × below / level / above) that moves each hand's shoulder target in character-space out / up / forward units (the view only weights the keys), applied in the one shoulder solve (`aimSide` in `js/procedural-hand-shoulder-aim.js`) so the elbow, parrot wing aim, paper arm guide and camera-relative tilt all follow it, for every character with procedural hands. Data: `config/shoulder-view-offsets.json` or the LocalDBOverrides `shoulderViewOffsets` copy; authored in `tools/camera-geometry-lab` (view grid, camera lock, draggable shoulder markers). Reads the local camera only, so co-op clients each pose for their own view | `js/shoulder-view-offsets.js` | `HobunjiShoulderViewOffsets` |
| Portrait torso wrap: depth-only curve of every skinned humanoid portrait (sides bend away from the camera, more along the shoulder line; the side flips only inside the edge-on band the facing deadzone never shows). A vertex-shader offset chained onto the portrait materials and their clones, in bind space before skinning; `PNGPlaneAvatar.resolveSkinnedPixelWorldPosition`, the shoulder-pet perch sampler, the portrait anchor tracker and the overwear wing mask apply the same shape. Tuned in `tools/camera-geometry-lab`; WebGPU draws the portrait flat for now | `js/portrait-torso-wrap.js` | `HobunjiPortraitTorsoWrap` |
| Adult head size: head and arm art sized while the one portrait texture is painted; the head bone only holds the numbers | `js/portrait-head-resize.js`, called by `js/png-plane-avatar.js`, recorded by `js/portrait-utils.js` | rules in visual-authoring.md |
| Portrait shrinkwrap spheres: per-side spheres keyed per view (same 12-key blend as the shoulder view offsets) that the torso wrap's one surface formula applies on top of the curve, so the shader, CPU samplers and wing mask agree. Data `config/portrait-shrinkwrap.json` / LocalDBOverrides `portraitShrinkwrap`, authored in `tools/camera-geometry-lab` | `js/portrait-shrinkwrap.js` | `HobunjiPortraitShrinkwrap` |

`game.js` still owns: scene/renderer/camera creation, lighting (`updateThreeLighting`),
the per-frame visual updates that move things (player, tools, reticle, NPC
walkers, farm wind), and `findTargetMeshes` (which object the reticle is on).
It calls into the owners above; it does not draw passes itself.

## 3. Layers

`js/render-layers.js` is the registry. Use the names, never a bare number:

```js
const SHELL = globalThis.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1; // fallback only for pages without the registry
```

| Bit | Name(s) | Meaning |
|---|---|---|
| 0 | `WORLD` | ordinary drawing |
| 1 | `SHELL_OUTLINE` | gets the black shell outline (`WorldRenderPipeline.markShellOutline`) |
| 2 | `TARGET_HIGHLIGHT` | reticle target (`setTargetHighlights`) |
| 3 | `MATERIAL_SEAM_ID` | material-seam ID buffer; also how batches recognise ground tiles |
| 4 | `PNG_OCCLUDER` | PNG avatars' depth-only replay |
| 5 | `MIST_REDRAW` | mist cylinders |
| 6 | `WORLD_TEXT_OVERLAY` | popups/chatheads after the composite |
| 24 | `FRONT_PORTRAIT_MASK` / `SCORE_ACTOR_DEPTH` | both transient (set and cleared inside one pass) |
| 25 | `PORTRAIT_WATER_MASK` (transient) / `PERCEPTION_MODE` | |
| 26–29 | `FOOT_WATER_MASK`, `WATER_REPLAY`, `GROUND_REPLAY`, `HELD_OVERLAY` | held-object replays |
| 30 | `TARGET_ALPHA_FILL` (transient) / `HIDDEN_HELPERS` | |
| 31 | `OVERLAY_ONLY_LIGHT` | lights kept out of WebGL's light list |

Bits 7–23 are free. A new **permanent** use of a shared bit is a bug;
`scripts/test-world-render-pipeline.js` rejects a bit with two permanent users.
`HobunjiRenderLayers.describe(camera.layers.mask)` prints names.

## 4. Render-time presentation hooks (`RenderHooks`)

A hook changes objects only while they are drawn and puts them back after.
Registered hooks, in order (lower runs first, its restore runs last):

| Order | id | Scope | Owner | What it does |
|---|---|---|---|---|
| 50 | `animal-subtle-elevation` | frame | animal-subtle-elevation-bridge.js | animal terrain/support placement and ground-following shadows, plus the separate visual hop for companions (game renderer only) |
| 100 | `death-mark-billboards` | frame | combat/combat-death-mark.js | Death-mark billboards face the camera |
| 150 | `town-body-elevation` | frame | town-player-body-elevation-bridge.js | clears the retired composer lift channel; town support diagnostics (game renderer only) |
| 200 | `drunk-prone-composition` | frame | drunk-prone-composition-bridge.js | publishes the drunk channel to the composer; bandit sway |
| 300 | `held-seed-reticle` | frame | held-seed-action-bridge.js | plant reticle material |
| 400 | `crop-ready-presentation` | frame | crop-ready-presentation.js | ready crops' resting pose |
| 500 | `crop-billboard-presentation` | frame | crop-billboard-presentation.js | crops anchored to soil under water |
| 600 | `heftroot-billboard` | frame | heftroot-billboard-bridge.js | heftroot planes face the camera |
| 700 | `crop-sprite-art` | frame | crop-sprite-art.js | crop billboards face the camera |
| 750 | `crop-billboard-batches` | frame | crop-billboard-batches.js | after the crop hooks above: visible crop billboard planes (cluster plants, heftroot) hidden and drawn as one `InstancedMesh` per texture/colour/alpha/depth state, layers and render order (transparent groups back to front, bounds via `InstancedMeshBounds`); planes restored at `endWorldFrame` |
| 800 | `player-body-composer` | frame | player-body-transform-composer.js | composed player body, deadzone, head aim, neck limit, pants re-skin; additive Windblown for live characters through the shared actor draw ledger |
| 900 | `npc-performance-reaction-lock` | frame | npc-performance-reaction-lock-runtime.js | hides social targets of instrument-locked NPCs |
| 950 | `family-baby-limbs` | frame | family-baby-limbs.js | carried baby's cloned 3D hands/feet wave and kick; rest pose restored |
| 1000 | `npc-social-inhibition` | frame | npc-social-inhibition-runtime.js | NPC social facing / dance sway |
| 5000 | `geometry-auto-lod` | render | geometry-auto-lod.js | Opt-in geometry substitutions, restored after every draw |
| 899999000 | `hidden-static-matrix-skip` | render | hidden-static-matrix-skip.js | world scene only: installs/restores a scene-instance `updateMatrixWorld` that skips hidden, already-computed subtrees inside static producer roots (wilderness chunks, dense wall, path bricks, mesa tiers, background/landmark scenery, grass chunk groups); every 30th walk is a full walk; A/B `HiddenStaticMatrixSkip.setEnabled(false)` |
| 900000000 | `dense-wall-static-matrices` | render | dense-forest-wall-batches.js | opt-in r128 owner-specific static branch matrix reuse; installs/restores only the active scene instance method during native rendering |

The opt-in `performance-debug-native-pass` hook (order 1e9, render scope) records native CPU per observed submission on the gameplay renderer only. The `render passes` timing bucket remains the whole-world-frame total. Disabling the profiler unregisters the hook; live GPU counters and active-scene reads use the renderer and pipeline owners directly.

**`frame` scope** = applied once, on the first render of the world scene in a
frame, undone once at `endWorldFrame`. Every pass (main, PNG depth, shell,
held-object replays) therefore draws the same composed state, and the work runs
once instead of ~17 times. Outside a world frame (editor previews, Pixel Probe
captures) a `frame` hook falls back to per-render behaviour.

Rules:
- **Never wrap `renderer.render` or `WebGLRenderer.prototype.render`.**
  Register a hook. A wrapper is invisible to `RenderHooks.getDebug()`, runs on
  every pass, and its nesting depends on script load order.
- `after()` restores exactly what `before()` changed. Return the restore data from `before()`.
- No per-call allocation in steady state.

Terrain preparation uses the `terrain-surface-preparation` frame hook.
`TerrainRenderChunks` runs Jigsaw, natural-surface repair, spatial splitting
and revision-based terrain-owner notification in that order. It prepares
the world scene at its first draw, or prepares a standalone scene on a
standalone draw. Depth replays and unrelated scenes inside a world frame
skip preparation. Manual `TerrainJigsawUV.bakeMesh` calls use the same
natural-surface repair after baking without needing a renderer.

`WorldRenderPipeline` calls dynamic-surface mechanism clients once before
scope suspension. Registered clients retain their order and elapsed-time
logic. The pipeline passes its exact composite material to
`PainterlyPostprocess.renderComposite` for the final canvas submission.
Painterly owns its targets and temporary uniform changes. It has no
installation poll, and other renderer calls skip composite discovery.

The remaining gameplay decorators are the held-object and outline
transactions (outer to inner). Held rendering wraps the base draw and
submits stencil, depth and tint replays after it. Outline rendering
selectively suppresses complete passes, tracks camera and matrix reuse,
and restores interrupted world-text reservations. Ordinary `before` and
`after` hooks cannot replace or suppress a draw. The held replay path
bypasses the outline transaction while keeping temporary actor
presentation active. The Three r128 constructor bridge exposes the native
render function to the hook dispatcher. Preview-only adapters and
standalone fallbacks use their own renderer lifetimes.

The static dense-wall matrix experiment is an explicit producer contract, not a
visibility rule. BorderTerrain enrolls only flat wall groups after attaching
them to the scene. Their placements live in instance buffers; before any new
leaf local-transform, manual-matrix or custom-update writer, call
`DenseForestWallBatches.invalidateStaticMatrixBranch(leafOrRoot)` to retire it permanently. The existing
attachment observer retires modified hierarchies. Explicit subtree matrix
updates outside native scene recursion retain normal behavior. Pixel Probe
audits cached branches on demand; no continuous child scan. Keep this off by
default until a device comparison shows a gain.

Some presentation modules keep a fallback for isolated tools that omit
`js/render-hooks.js`. `js/camera-relative-hand-geometry.js` does not use RenderHooks at all: its
wing rewrite must run after `scene.updateMatrixWorld` and the hand's render-time
solve but before three.js uploads geometry, which only `scene.onBeforeRender`
offers in both the game and the tool pages. The chained hook is marked
`__hobunjiReplaySafeHook` (it only rewrites hand-wing vertices), so
`held-object-render-order.js` keeps pruning replay branches. The scenery author calls the terrain baker directly.

**Legacy player dance wrapper retired.** The wheel only publishes selection and spin state. The existing `SocialActionDanceRuntime` owns additive legs/hands through the compositor and its draw sentinel; `SocialActionBodyPlaneRuntime` owns the pre-render body channel. Neither the wheel nor controller polling installs a renderer/attach/dispose wrapper.

## 5. Render scopes (`WorldRenderPipeline.registerRenderScope`)

Objects hidden or merged for drawing only. `suspend(ctx)` runs before the first
pass and returns a restore function; restores run in reverse order in `finally`.

| Order | id | Owner | Effect |
|---|---|---|---|
| 100 | `farm-tile-batches` | farm-tile-render-batches.js | farm ground tiles → 8×8 merged batches; outside wilderness zones also children tagged `hobunjiStaticBatchable` of scene-level groups tagged `hobunjiStaticBatchGroup` (town NPC farm plots, authored house faces) → merged per 8×8 cell + render state, as render proxies with no terrain tags |
| 120 | `rain-sheet-merge` | rain-planes.js | visible rain/sleet sheets (up to 17, one texture, consecutive in draw order) → one mesh, back to front, sheet opacity as vertex alpha; blizzard sheets are not merged |
| 200 | `zone-prop-batches` | zone-prop-render-batches.js | still wilderness props (tents, camp furniture, berries, herbs, totems, nests, ore-rock stones and grass rims, Koma roadside hedges, fort banner rods) → merged per 8×8 cell + material. An engraved part is merged too: its layers are cleared instead of `visible`, so its engraving child keeps drawing |
| 250 | `wilderness-tree-instancing` | wilderness-tree-instancer.js | drawn procedural trees/bushes on the main camera → one `BatchedMesh` per material and draw state, whatever their shape or place. Fading trees get their own batches, opacity per instance, one per 6-tile slice of view depth so they stay back to front (`setFadingEnabled`). Partly inked trees draw themselves, colour and outline |
| 270 | `dense-forest-wall-batches` | dense-forest-wall-batches.js | Cloud Forest dense wall: opaque, on-camera chunk parts → one InstancedMesh per part across chunks (background scenery, never in a replay); trees ≥ 12 tiles from the camera draw their roots, branches and vines with `FoliageGenerator.liteTreeGeometry` twins (same spines, fewer rings/sides; a fading part is never merged: swapped in place when all its trees are far) |
| 300 | `npc-view-cull` | npc-view-frustum-cull.js | off-camera NPC walkers hidden |
| 400 | `grass-chunks` | grass-billboard-render-chunks.js | farm/town grass → spatial chunks |
| 450 | `instanced-brick-lod` | instanced-brick-lod.js | WallBuilder default-brick (`Roughbrick1.glb`) meshes whose nearest brick is ≥ 14 tiles away swap to a 12-triangle octant hull of the brick (same bounds, flat-shaded, uv copied), restored after the frame |
| 500 | `instanced-view-cull` | instanced-mesh-view-cull.js | off-camera instanced walls/grass hidden |
| 600 | `wilderness-distance-cull` | wilderness-distance-cull.js | far static wilderness geometry hidden |
| 620 | `engraving-batches` | engraving-render-batches.js | finished engravings on the stones of a tracked root (marked broken pillars) → one mesh with one packed atlas (`FurniturePatternSurfaces.mergeEngravings`); owners call `track(root)` / `release(root)` |
| 650 | `slush-distance-limit` | slush-distance-limit.js | Cloud Forest slush chunks beyond the Settings distance (default 28 tiles from player and camera) hidden; snow and other zones untouched |
| 700 | `portrait-backface-skip` | portrait-backface-skip.js | **off by default** pending device A/B. Arms the frame only; a `'frame'` render hook of the same id (order 7000, after every presentation hook) hides each single-sided portrait/body card that faces away from the camera on the drawn pose: rigid cards by their plane, skinned cards by skinning every drawn vertex on the CPU. Cards with draw-time hooks (Omgurku lower cards, shoulder pets, bipedal monsters) and shoulder-split overlays are never touched; hidden cards carry `hobunjiDrawProxyHidden` for Perception Mode |

Add a new draw-only cull or batch by registering a scope from its own module,
not by editing `renderFrame`. Every render optimisation switch (these scopes'
`setEnabled`, the held/x-ray replay A/B setters, frame-scoped hooks, tree
instancing, faceted rocks, rain/cloud draw hiders) has a persisted toggle in
Settings → Render optimizations (perf testing), owned by
`js/render-optimization-settings.js` (dev-only; last script of the render
group). When you add a switch, add its row to that module's `TOGGLES` list. A scope that hides meshes another pass masks by
name should flag them `userData.hobunjiDrawProxyHidden` while hidden: Perception
Mode then still draws them into its glow mask (the tree instancer does). Prop batching groups by `material.id`: share one
material between identical props (as `wild-berries.js` now does per colour) or
they can never merge. A material array that repeats one material over groups
covering the whole geometry (the natural rocks' ridge-split top/side slots)
counts as that one material. Compile hooks block merging unless the material
is marked `userData.hobunjiWorldBakeSafe` or the hook itself sets
`__hobunjiWorldBakeSafe` (the held x-ray elevation hook does when what it wraps
is safe). Cells use each mesh's world-space geometry centre, since ore rocks
are built in world space under an identity transform. Batch meshes carry
`userData.hobunjiRenderProxy`, set before they are added: add-time surface
passes (natural-surface stretch runtime and runtime fixes) skip them, because
re-unwrapping a merged copy would replace its geometry. Ore-rock grass rims
each have their own jigsaw material clone (a chunk texture lease), so they merge by
equal material state instead of `material.id`; the batch owns one clone and stamps the
rims' edge-ID colour. Any other `onBeforeRender` hook still blocks merging.

## 6. Character visuals (player, NPCs, enemies, pets — one system)

A character visual is written for **any** character. The player is one
character among NPC walkers, humanoid enemies (bandits, tribes, ghouls,
skeletons, liches), creatures, companions, mounts, shoulder pets, corpses and
farm animals. Enumerate them with `CharacterVisuals.forEachCharacter(area,
visit)` (game.js registers the provider) instead of reaching for `playerMesh`
or one collection, and never read the player's state (mastery, plating,
equipment) to decorate someone else.

`CharacterVisuals.audit(area)` returns live counts by kind and this coverage
table (`CAPABILITIES` in `js/character-visuals.js`, keep it accurate):

| System | Covers | Gap |
|---|---|---|
| held tool/weapon planes (`character-held-tools.js`) | player, NPC, enemy | holder's own mastery/metal; metal variants per appearance |
| hat overflow plane (`hat-overflow-plane.js`) | player, NPC, enemy (split planes: `attachToPlanes`); resized adult head art past the square | — |
| head size painted at assembly (`portrait-head-resize.js`) | player, adult NPCs, character creator, Full Character Scale | children, Longoran, split enemy cards and statues keep the scaled rig |
| held bag-item plane (game.js; `player-pose-stream.js` for other co-op players) | player, co-op players | NPCs never hold bag items |
| held-item x-ray through grass/ground (`held-object-render-order.js`) | player, short species (porakaneki) | other NPCs/enemies: hands ordinary depth, feet within 6 tiles only, weapons/tools in the base pass by default (user decision, ~11 ms on a GTX 1060; Settings → Render optimizations restores weapon x-ray) |
| procedural hands, pants, ground shadow, outline occlusion, rig layers | all humanoids (shadow/occlusion/rig: every kind) | — |
| portrait life (blink/breath) | player, NPC | enemies keep static portraits |
| render-time body composition (`player-body-transform-composer.js`) | player (+ its pet) | NPC/enemy poses go straight through rig layers |
| terrain height | every kind (movement-owned for humanoids; render lift for animals) | — |
| water/slush tint | player, NPC, enemy, pet | — |
| mist depth silhouettes | every kind | — |
| carried family baby (`family-baby-burdens.js`, `family-baby-limbs.js`, `Shattercasks.solveCarryMount`) | player, NPC (spouse) carriers — same pose, grips, elbows, back stow | — |
| shoulder-pet perch | player | runtime is owner-generic; only the player owns a pet in gameplay |
| weather on bodies (wetness, snow, wind) | none | absent for everyone |

Rules:
- New per-character visual → take the character (or its holder/owner) as a
  parameter. If it can only serve the player for now, add a `CAPABILITIES`
  entry with a `gap`, so the audit shows it.
- Held items: build through `CharacterHeldTools.makeToolPlaneMesh(key, { holder })`.
  Omitting `holder` means the player. A holder may define
  `weaponMasteryLevel` and `weaponMetalOptions(itemKey)`; otherwise it shows
  no mastery effects and fresh base metal. Bandit definitions are passed as
  the holder, so loadout data can author both.
- Terrain/weather response that moves or re-materials a character while
  drawing belongs in a `frame` `RenderHooks` hook (see the elevation hooks),
  so every pass sees the same pose.

## 7. Cookbook

| I want to… | Do this |
|---|---|
| Change outline thickness / colours | `docs/config/outline-rendering.json` |
| Give a mesh a shell outline | `WorldRenderPipeline.markShellOutline(obj)` (game.js: `_markOutline`). Never on PNG planes or alpha-cutout cards (`userData.noOutline`). |
| Seam lines between furniture parts | `WorldRenderPipeline.markMaterialSeamId(obj)` (off unless the seam setting is on) |
| Make a new authored PNG plane | `HobunjiSpritePngSurface.makeCanvasTexture` + `makeMaterial` (AGENTS.md) |
| Pose/offset something only while drawing | `RenderHooks.register({ scope: 'frame', … })` |
| Hide or merge things only while drawing | `WorldRenderPipeline.registerRenderScope(...)` |
| Add a pass | Add it in `renderOutlinedPasses`/`renderDirectPasses` with a `pass('name')` label and a PerfProfiler bucket; add a layer to the registry; update §1 |
| Change wilderness tree culling/fade | `js/zone-vegetation-cull.js` (corridor), `js/zone-tree-fade.js` (animation). A tree whose corridor-edge fade has settled at opacity 0 (`ZoneTreeFade.isFadedOut`) is left undrawn until its target rises (A/B `ZoneVegetationCull.setHideFadedOut(false)`); the corridor hysteresis still counts it as in view. `js/wilderness-tree-instancer.js` draws opaque on-camera trees as one batch per material (on by default; benchmark variant `treeInstancingOff`) and fading ones as one batch per material and 6-tile depth slice (`setFadingEnabled`) |
| Draw held items in front of grass/water | `js/held-object-render-order.js` + `js/xray-hierarchy.js` rules |
| Give NPCs/enemies a visual the player has | §6: enumerate with `CharacterVisuals`, take the character as a parameter, update `CAPABILITIES` |
| Change how a weapon looks in an enemy's hand | its holder: `weaponMasteryLevel` / `weaponMetalOptions` on the bandit definition |
| Change loose rocks (look) | Farm rocks: `TerrainGeometry.buildRockTileGeo` mound + `NaturalSurfaceMaterials.naturalizeMesh(mesh, 'rocks')` (cliff-stretch islands, no shell). Ore rocks reuse it via `js/faceted-rocks.js` `buildOreRock` (tinted with `OreRockTextures.rockTintFor`) and are kept out of the chunk jigsaw bake (`userData.facetedRock`). Any other hard-edged stone mesh: `FacetedRocks.surfaceStone(mesh, { tint })` (visual-authoring.md §2) |
| Change what fills wilderness statue footprints | `js/statue-ruin-debris.js`: Debris-ifier V50 outdoor `tiny` ruins (topple/burial/density max) + per-piece damage pass (`SUPER_RUINED`), merged per variant and surfaced once with `FacetedRocks.surfaceStone` (inked rock PNG per detected face, no shell), placed by `game.js`'s zone floor builder on `rockKind: 'statue'` tiles |

## 8. Debugging

```js
WorldRenderPipeline.captureFrame();          // next frame: every native render
WorldRenderPipeline.lastCapture().passes     // [{ pass, worldScene, sceneAutoUpdate, layers:[names], override, target, draws, triangles, ms }] (draws/triangles are this pass's own)
WorldRenderPipeline.lastCapture().mainMatrixCensus // Draw-state graph after scopes/hooks, including hidden descendants.
WorldRenderPipeline.lastCapture().scopeTimings // One-shot scope preparation elapsed ms.
WorldRenderPipeline.snapshot()               // last frame: native renders, scopes, errors
WorldRenderPipeline.frameDraws()             // whole-frame draws/triangles/render() calls, both backends (Pixel Probe drawsPerFrame)
WorldRenderPipeline.setScopeEnabled('zone-prop-batches', false) // A/B one scope
RenderHooks.getDebug()                       // hooks in order: calls/applies/skips/errors
CharacterVisuals.audit('map_western_slope')  // characters by kind + which visual systems cover them
await CharacterVisuals.captureVisibilityReport() // "X is invisible": per character part — hidden ancestor, position, layers,
                                             // frustum, material flags, drawn in the last main pass? + hook/scope errors
                                             // (also Settings → Dev Tools → "Character visibility report", copies the text)
CharacterHeldTools.snapshot()                // player vs holder meshes, per-appearance metal variants
CloudForestAvatarDepthOccluder.snapshot()    // mist depth helpers per character part
BaseCostAB.run()                             // ON-DEVICE (~1 min; also menu → Debug → "⏱ Base cost A/B", shows a copyable report):
                                             //   removes one part of the frame per window: renderOff / halfResolution / outlinesOff / heldReplayOff
                                             //   (HeldObjectRenderOrder.setDiagnosticBypass) / npcLogicOff / npcsHidden / grassHidden / terrainHidden /
                                             //   skyHidden / rainHidden; reports fps, frame, game-loop and render ms and what each saves.
RenderABBenchmark.run()                      // ON-DEVICE (~45 s; also Settings → Dev Tools → "Render A/B benchmark", copies the report):
                                             //   variants default / outlinesOff / painterlyOff / halfResolution / nearForest / fadedTreesDrawn / treeInstancingOn / propBatchesOff / gearParticlesEveryPass / npcWeaponsXray / skinnedScissorOff / mistOff / rainOff / cloudsOff
                                             //   (+ frameScopeOff via { variants: [...] }): fps, p90, render CPU, triangles, GPU where timer queries exist;
                                             //   per-pass CPU+draws for default, plus a readPixels-synced per-pass CPU+GPU window where
                                             //   timer queries are missing. halfResolution much faster ⇒ GPU fill-bound, not JS.
                                             //   also: held/x-ray replays per frame (scissored vs fullscreen + reason) and the
                                             //   top draws per pass for one sampled frame (what actually fills each pass)
?renderContext=lean                          // reload flag: no canvas MSAA, no preserveDrawingBuffer (report shows the context attributes)
HeldObjectRenderOrder.snapshot()             // replay scissor/fullscreen counts + reasons, culled/kept, colorOnlyDepthSkips; lastReplayDecision/fullscreenReasons describe replays that actually ran; lastReplayDecision/fullscreenReasons describe replays that actually ran
HeldObjectRenderOrder.setColorOnlyDepthSkipEnabled(false) // A/B: draw no-op VFX (enchantment motes) in colourless replays again
HeldObjectRenderOrder.setGearParticlesOnceEnabled(false) // A/B: particles on held gear (enchantment motes, weapon-layer fire) drawn in the base
                                             //   pass and every replay group again; on (default) they draw once, in the overlay of the
                                             //   group holding their gear; that group's scissor and far depth include them (enchantment
                                             //   motes through their plane's aura padding). VFX parented outside its gear joins with
                                             //   linkGearParticle(particle, gearMesh) (the held dungeon-fire plume). Particles of gear that
                                             //   does not x-ray (other characters' weapons) stay out of every overlay render
HeldObjectRenderOrder.setHeldOwnerLinkEnabled(false)   // On by default: scene-sibling weapons (BanditCombat/walker tool holders) resolve to their
                                             //   bearer via userData.hobunjiHeldPortraitOwner. Off: the unowned fail-safe path, which costs
                                             //   every armed hostile on screen one extra "ordinary" held-replay group
HeldObjectRenderOrder.setOtherWeaponXrayLimit(n)       // only the n armed non-player actors nearest the camera keep weapon x-ray. Default 0: other
                                             //   characters' weapons and tools draw in the base pass with their bearer (fogged by mist like
                                             //   them, plain depth against grass). Player and short-species gear keep x-ray. Settings →
                                             //   Render optimizations → "NPC and enemy weapons in the base pass" off = link off + Infinity
HeldObjectRenderOrder.setSkinnedScissorEnabled(false)  // A/B: skinned bodies force full-screen held/x-ray replays again (reason skinned-mesh).
                                             //   On (default) they are bounded per bone; a hook that can re-pose a mesh at draw time
                                             //   still falls back ('skinned-draw-hook') unless it publishes __hobunjiXrayBoundParity
                                             //   (hand/foot/portrait outline-parity adapters do: both poses are bounded) or flags the
                                             //   hook hobunjiRotatesAboutWorldOrigin (shoulder-pet world yaw: the box widens to a sphere
                                             //   about the mesh origin). Passive wrapper hooks (read-only captures, overlay
                                             //   material sync) set hook.hobunjiDrawHookWraps = previousHook (or null) and are looked
                                             //   through. snapshot().fullscreenMeshes names the meshes that still fall back.
RenderHooks.setTiming(true)                  // per-hook ms
RenderHooks.setEnabled('crop-sprite-art', false) // A/B one hook
HobunjiRenderLayers.describe(mask)           // bits → names
PerfProfiler.setEnabled(true)                // 'render: main scene', 'render: shell outline', …
```

Pixel Probe arms the existing one-shot world frame capture and copies it alongside
the logical outside-scope census. The capture marks failed world frames incomplete
and rejects old captures from before arming or another area. Each native pass records
the r128 scene.autoUpdate flag before native rendering, not a measured matrix time.
The draw-state census runs once before the first main-camera submission, excluded
from the pass timer; its counts describe candidates, not actual visited nodes under
custom matrix updaters. Scope timing covers preparation only. Ordinary frames never
run these diagnostic walks or timing calls.

If a visual is wrong only in one pass (e.g. its outline is offset from the
sprite), capture a frame and compare which passes draw it and with which layers
before touching materials.

**Which object owns a pile of draws.** The pass totals do not say what the draws
are. Unnamed nodes show up only as their type, for example "Group [T]" for an
unnamed transparent group. To find the owners, wrap the per-object draw function
for a couple of frames:
- WebGPU: `renderer._renderObjectDirect(object, material, ...)`;
- WebGL: `renderer.renderBufferDirect(camera, scene, geometry, material, object, group)`.

Then:
1. Count only draws where `WorldRenderPipeline.currentPass() === 'main'`.
2. Walk each object up to its root under `GridTileAccessors.getActiveScene()`.
3. Group the draws by a signature string. Include the root's name and userData keys,
   the object's type and name, and the geometry and material types.

That is how the Cloud Forest "unnamed transparent" draws were traced to one held
weapon's Dead-Light Orb enchantment sprites: 96 draws over 2 frames, a single root.
Restore the original function afterwards. The wrapper costs time on every draw.

## 9. Performance notes

See `docs/architecture/performance-investigation-log.md` for measurements. In
the wilderness the frame is small in geometry; cost is draw submission plus the
JS around each render call. Per-pass JS is multiplied by ~17, which is why
presentation work belongs in `frame` hooks and why new wrappers are banned.

On real devices the GPU side matters as much: with outlines on (the default)
every pixel goes through the main pass into `_mainRT`, then the composite, and
`js/painterly-postprocess.js` (default `medium`) adds three full-resolution
filter passes (a 7×7 oil kernel spread ±10 px, two wash passes) plus a 9-tap
finish inside the composite. `outlinesOff` therefore removes painterly too and
moves the world onto the MSAA canvas, so it is not a clean "outline cost" —
use `painterlyOff` and `halfResolution` to separate fill cost from JS.

On a desktop GPU (GTX 1060 report, 20 Nov) the frame was draw-call bound: the
held-object and x-ray replays submitted more draws than the main pass. Anything
you parent to held gear (VFX sprites, glows) is drawn in the base pass and in
the held colour overlay. If its material writes no depth and no stencil it is
skipped in the colourless depth submissions (`hideColorOnlyHeldVfx`). Keep VFX
that way (`depthWrite: false`, no stencil) unless it must occlude. Every
separate sprite is a draw call in each colour pass that includes it.

**Batch many small particles into one mesh.** Weapon enchantment motes
(`js/combat/weapon-enchantment-vfx.js`) used to be up to 24 Sprites per weapon
plane, each with its own material. They are now camera-facing quads, rebuilt
every frame in one indexed `MeshBasicMaterial` mesh per emitter and texture.
- The vertex colours (itemSize 4) carry the dye colour and the per-mote opacity.
- The pooled Sprites remain, with `material.visible = false`, as logical
  particles. Positions, layers, the aura scissor padding and the tests still read
  them, and both renderers skip their draws.

The batch mesh still counts as held-gear VFX for `HeldObjectRenderOrder`:
- its parent group has `userData.weaponEnchantmentVfx`;
- its material writes no depth and no stencil;
- it has no `onBeforeRender`;
- it has `frustumCulled = false`;
- it carries the same layers as the motes.

Keep all of these on any future batch. A/B: `WeaponEnchantmentVFX.setBatchedMotes(false)`.

**Draw-hook sentinels submit no draw.** A mesh that exists only so its
`onBeforeRender` runs in render order (the colorless one-triangle sentinels of
the hand frame driver, forearm alignment, NPC and player dance, yawn, dance
camera and bandage) sets `userData.hobunjiDrawHookOnly = true`
(`HobunjiRenderer.markDrawHookOnly`). `js/renderer-backend.js` wraps each
renderer's per-object draw (WebGPU `_renderObjectDirect`, WebGL
`renderBufferDirect`); both run `onBeforeRender` first, so the hook keeps its
order and per-pass calls and only the submission is skipped
(`HobunjiRenderer.drawHookOnlyStats`). Unmarked, each was a full draw in every
pass that drew its character: about four per NPC, six on the player.
`scripts/test-draw-hook-only-sentinels.js` fails on an unmarked sentinel builder.

**Held replay depth cull.** In a supplement replay (base depth kept, protected
covers such as grass and cutouts redrawn for depth only), `cullReplayGroup`
also hides any occluder whose bounding sphere lies wholly beyond the farthest
view depth of the group's gear (`replayScissorRect.maxViewDepth`, plus a 0.5
margin): it cannot cover the gear. Sprites and instanced meshes without live
bounds (`InstancedMeshBounds.tag`) are never depth-culled. A full depth rebuild
(airborne, or no colour-mask lock) gets no limit. A/B switch:
`setReplayDepthCullEnabled`; counters `replayDepthCulled` /
`lastReplayDepthCulled` in the held-order snapshot. In a grassy scene the
depth-only replay fell from 106 to 34 draws.
`scripts/test-held-replay-depth-cull.js` covers it.

**Transparent double-sided materials draw once.** three r146+ draws a
transparent `DoubleSide` material twice (back faces, then front); r128 drew it
once, and every portrait, pants, hand and foot material was authored for that.
r128 compat item 13 (`docs/architecture/webgpu-migration.md`) makes
`forceSinglePass` true unless `material.userData.hobunjiTwoPassTransparent ===
true`. Set that flag only on a material that truly needs the back-to-front
two-pass sort.

### Kanthic engraving presentation

Kanthic only: after the main scene and (when enabled) mist/shell depth restores, `CloudForestFog` applies the existing lighting canvas as a fullscreen texture without clearing depth, then renders the occupied room/shaft's original additive glyph geometry against the same depth buffer. The DOM lighting canvas is hidden only when already applied on the GPU and restored outside the effect. Other traditions retain their existing Canvas2D radial illumination. The original scene's glow visibility is restored in the world frame's finally block. No scene-wide depth raycasts, CPU atlas triangle projection or platform silhouette clipping are used for Kanthic.

The two auxiliary draws use the named `KANTHIC_GLYPH_DEPTH` camera layer, so neither is classified as a main world draw by the held-object X-ray replay. The camera layer mask and renderer clear flag are restored even when a depth draw throws.

The Kanthic redraw selects meshes by cached world-space bounds, then clips their fragments against the occupied region's world-space planes. A wide wall may span multiple rooms; a tall shaft panel is not rejected on its center height. Source material clipping state and renderer flags are restored transactionally. Lighting uploads are bounded to 524,288 pixels with a reusable downsample canvas and tracked by paint revision rather than timestamp. The GPU darkness pass sits below the DOM gameplay overlay; during unowned corridors or transition fades the existing DOM darkness path is retained.

Before world rendering, the Kanthic owner prepares the ordinary lighting canvas; its resize-recovery path is not allowed to execute while mainRT's depth is bound. The glyph pass disables all autoClear flags (Color backgrounds otherwise force a clear) and restores them after direct PNG depth replay and glyph drawing. Camera-frustum rejection prevents empty glyph frames from invoking the GPU darkness pass.


### Generated outline modes

Settings → Render optimizations → Generated outlines selects
`screen` (default), `shell` or `none`. The ordinary Outlines
setting remains the master offscreen/composite switch. The A/B benchmark
compares `shellOutlines`, `screenDepthOutlines` and
`generatedOutlinesOff` while preserving painterly and the master setting.

Screen mode replaces the expanded-shell pass and its selective shell X-ray
replay with one unexpanded front-facing depth draw on the existing
SHELL_OUTLINE layer. The mask target is allocated only when used, resized
with the main target, and disposed when leaving screen mode. Existing
outline pass classification allows base-matrix reuse. The composite accepts
only pixels whose mask depth matches the world depth, then samples four
neighbors twelve render-target pixels away to detect an inward silhouette or
substantial depth discontinuity. Opposing raw-depth samples cancel planar slopes;
world-scaled residual thresholds reject gentle curvature. Overlapping opposite
strokes are attenuated (55% ink at full overlap) to preserve narrow-object color.
No extra neighbor reads or geometry passes are introduced. Authored PNGs and
hard-faced textured meshes are excluded by the existing shell-layer policy;
an unrestricted world-depth Sobel filter would violate that policy. Standard
scene fog fades the generated ink. With painterly active, the existing composite
first writes the outlined world into the reusable tone target, then the original
oil/wash/tone/finish stack processes both authored and generated ink together.
Oil consumes that source before tone overwrites it; no additional render target
or world draw is needed. Shell/none and painterly-off frames skip the extra
composite. The final canvas draw disables already-applied outlines temporarily,
so Perception Mode and then world text still appear after the filter. The world
pipeline explicitly reserves popup/dialogue and active score meshes in both
render modes, presents them after perception, and restores their original state
on failure. Active Scratchbone ink/halos ignore cliff depth but test against a
colorless foreground character mask; ordinary text stays above the notes. Render A/B's
`paintBeforeDepthOutlines` variant compares the previous order; the painterly
snapshot reports `outlineFirst` and `outlinedFrames`. Reticle highlights, actor probes, PNG occlusion depth, water/color
X-ray and perception overlays remain independent.

This is deliberately a selective-mask experiment, NOT a zero-geometry-pass
implementation: sampling the current depth alone cannot identify authorized
outline surfaces, and the r128 world materials have no common eligibility
channel. Depthless transparent foreground effects, restored ground depth
over X-rayed limbs, and custom mist can differ from the original shell
appearance.
Recording-renderer fixtures exercise all three modes, resize, disposal,
error restoration and persistence; real WebGL visual parity and FPS are not
yet established.


## Pixel Probe bounded gameplay timing

Arm Pixel Probe, allow 10–20 seconds of normal gameplay, then tap and copy
its report. The bounded session ends automatically at 20 seconds or 1,200
sampled frames; the tap ends it before diagnostic rerenders. A temporary
late RenderHooks hook times outer native submissions and, where enabled,
the actual scene-instance matrix walk (preserving the static-wall hook
and original property descriptor in reverse-order cleanup). It records
pass/layer/stage and matrix-walk versus matrix-reuse separately. The
one-shot main-frame static-wall audit now runs after native rendering
inside the live scopes, not after Pixel Probe rerenders. Render timings
are inclusive CPU wall time, not GPU timing, and nested native submissions
are not separately attributed. Explicit between-frame timing brackets
are reported separately. No continuous scene census is introduced.


### Gameplay window v2: stalls

Pixel Probe also records bounded worst scheduler frames and RAF
intervals, their preceding callback duration and actual gap between
callbacks, and the terminal interval if expiration occurs at the next
scheduler boundary. Browser long-task and long-animation-frame entries
are observed only during the window where supported. The worst entries
include bounded script attribution and forced layout time; page focus
and visibility transitions help distinguish background throttling.
Observer reports cover completed entries wholly inside the capture,
not necessarily every browser task. They are overlapping evidence,
not an exclusive CPU breakdown or GPU timer.

### Creature presentation disposal

`CreaturePresentationDisposal.release(actor, fallbackScene)` owns avatar generation, ground shadow, weapon assemblies, held flask sprite and trail mesh teardown for normal game despawn, wildlife visual streaming, corpse markers and the enemy workshop. It does not own logical entity removal or shared weapon caches. Avatar generations are weakly tracked so repeated release cannot double-dispose an old avatar while a new promoted rig can still retire normally. Weapon holders drop assembly records and explicitly release Counter Shield glow/trail borrowers before disposing private geometry/materials; shared tool geometry/maps remain cached, and per-instance flask maps are released. Producers still own their specialized avatar `dispose()` callbacks and scene lifecycle.

Creator camera composition now runs directly inside `renderPreviewFrame` in the creator redesign, once for both base and outline passes; camera position/quaternion and preview drag yaw restore on failure as well as success. The old global renderer patch and repeated installation check are gone. Face-view CSS projection remains creator-session scoped.

### Combat stamp and projectile batches (2026-12-19)

`js/combat/lunge-trail-renderer.js` owns decorative lunge ring instances with one
base ring and one instance draw per occupied scene. The existing game update
supplies the emission position, authored lifetime, color and surface lift. The
TSL (WebGPU / WebGPU renderer fallback) and GLSL (legacy WebGL renderer) materials
grow and fade from a shared clock uniform; per-instance attributes are rewritten
only on emission, surface lift changes, capacity growth or compaction. The
bounded pool contains no live scene references. No new RAF or gameplay ownership.
Projectile trails combine the existing colored lanes in one indexed mesh;
their extrusion still uses CPU geometry, with a circular point history.
Resource ring geometries are shared by identical shape parameters with explicit
reference ownership; gameplay values and hit admission remain CPU authoritative.

### Projectile comet ribbons and resource outline batching (2026-12-19)

`js/combat/projectile-trail-renderer.js` is the ranged subsystem's only comet
presentation owner. One mesh per projectile retains the sample-major index order
and immutable lane/edge attributes. A 14-element centerline position uniform
array and three scalar settings (oldest index, history count, width) drive the
same tangent, width and intensities in TSL and GLSL; only one center sample
changes on a moving step. Reusing a detached buffer resets its draw range and
tint. The effect has no outline, raycast, CPU collision or GPU readback in the
game loop. The explicit browser regression reads the render target only in tests.
Resource HUD outlines batch the two rims at their original draw layer and the
radial seams at the later layer, with the normal ground-projection hook; full
unselected resources own no live HUD node.

### Parametric resource HUDs and frozen portrait afterimages (2026-12-19)

`ResourceRings` still decides the visible resource intervals and exact layer
order; its native render path retains a fixed strip per draw, instanced by
start/span, inner/outer radius and height. Both GLSL and TSL compute the same
annular positions in the vertex stage. The normal surface projection hook,
blend, fog/depth rules, pulse group, and independent target halo stay intact.
Steady recovery writes only changed parameters, not replacement mesh trees or
position buffers. Unsupported runtimes retain the same CPU tessellation.

`combat-blink-dodge.js` owns the opt-in ghost lifetime and frozen portrait
snapshots. A native detached skeleton stores precomposed local bone matrices
once per snapshot and uses the existing Three GPU skinning path with immutable
bind-pose attributes; no live actor bones, deforming matrices or mutable pixels
are shared. A pooled snapshot refreshes only revised source streams. Torso
wrap/shrinkwrap and optional breathing freeze the original owners' shader
parameters. PNG ghosts keep their authored ink and never generate outlines.
Changed portrait pixels still use independent frozen texture sources; there is
no per-frame GPU readback. Gameplay trajectory, damage, and resource values
remain CPU authoritative. Browser readbacks are for regression tests only.


### Condition streaks and weapon glow (2026-12-31)

`ConditionVisuals` is the registry/lease authority for non-longterm
offensive/movement conditions: colors derive from the affliction bar
palette (timed debuffs from `resourceRings.timedDebuffColors`, also the
buff-bar `--condition-glow`), payment identity is retained through
credits, and action-start leases snapshot lanes once (no per-frame
condition polling; a bounded 4 Hz watcher owns regular-movement leases).
`MovementStreakRenderer` draws pooled instanced-quad streaks (one batch
per scene, 768 cap, TSL+GLSL, `noOutline`, Settings Off/Reduced/Full
default Reduced); `WeaponGlow` draws alpha-silhouette scaled copies of
the held weapon PNG (silhouette presentation shared in style with
Counter Shield, whose collector excludes condition-glow meshes and
whose live silhouette suppresses condition glow until it clears;
two-tone by payment proportion, no generated outline on
PNG planes). Lunge rings (ground stamps), enchantment motes (effect
trails) and condition glow/streaks are three distinct visual languages.

`ImpactRefraction` is almost entirely GPU: CPU writes one spawn record per resolved impact (position, face normal/tangent, birth, radius, strength; cap 16 ring, 8 Reduced) and the TSL/GLSL instanced-quad shader computes age, expansion, ripple and fade from a clock uniform, sampling a half-resolution scratch copy of `mainRT` colour in all modes (the `screenInkCopy` precedent; soft sample, quarter copy bandwidth) with displaced UVs, depth-tested against scene depth, pre-composite so painterly treats it as one picture. It shares the Condition Streaks Off/Reduced/Full setting and governor quality; idle cost is zero draws. Outlines-off direct frames have no `mainRT` colour to sample and deliberately skip it.
