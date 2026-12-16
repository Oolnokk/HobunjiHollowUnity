# Parrot Wing Shaper

`tools/parrot-wing-shaper` reshapes the parrot hand GLB (`assets/models/hands/hand_parrot.glb`, the Kenkari / Rako'an
"wing" hand) while showing it on the game's own character rig, so the wing is tuned against the real portrait, shoulder
and arm instead of in isolation. It is the first step of attaching a flat wing end to the portrait as a continuation of it
(see `visual-authoring.md`: the portrait carries its own painted ink; the hand is 3D with a generated outline).

## Owners

| Piece | File |
| --- | --- |
| Deformation + GLB read/write (pure arrays, no THREE) | `js/parrot-wing-shaper-core.js` → `window.ParrotWingShaper` / `module.exports` |
| Tool page (builds the avatar like `tools/camera-geometry-lab`, swaps the hand GLB live) | `tools/parrot-wing-shaper/` |
| Offline bake | `scripts/bake-parrot-wing.js` |
| Test (runs the real core on the real GLB) | `scripts/test-parrot-wing-shaper.js` |

## What the shaper does

All in the GLB's source units, on the palm-origin → proximal-cap "bone":

1. **Bake one Z scale** into the whole mesh (digits included) about the palm origin. The cap landmark scales with it.
2. **Widen the top** by one constant factor from `ramp0` to `ramp1` (no paddle, no bulb).
3. **Flatten** along the chosen axis from `flat0` to `flat1` (quintic ramp, zero slope at both ends).
4. **Snake-hook** pull of the end along the bone by `D` with brush radius `R`.

The mesh is subdivided once first so the hook has vertices to move. Material slots and their order are unchanged (the
body / keratin roles in `config/hand-model-profiles.js` still match). A per-vertex `_PINCH` attribute (1 = thinned)
is exported for a later portrait-attach/weighting step.

## How the game's hand pipeline sees a reshaped GLB

`procedural-hand-attachments.js` (`buildGlbHand`) reads two optional scene extras written by the shaper:

- `wristLandmark` — the (scaled) cap, used instead of `HAND_WRIST_LANDMARKS[modelKey]`, so the parrot arm solve
  (`procedural-hand-shoulder-aim.js`) still aims the right bone.
- `fitHeight` — the ORIGINAL mesh height. The hand is normalized to a target height from its bounding height, so
  geometry added by the hook must not shrink the hand; this keeps the in-game size.

The tool hands the reshaped GLB to the game by setting `HobunjiHandModelProfiles.data.models.parrot.glb` to a `blob:` URL
(the same notification the GLB Calibration tab uses); live rigs rebuild their hands. Nothing is persisted to the game's data.

## Using the result

`Copy settings` / `Copy bake command` in the tool, then e.g.

```
node scripts/bake-parrot-wing.js --out docs/assets/models/hands/hand_parrot_shaped.glb --zscale 2.8 --G 1.5 ...
```

Pointing `models.parrot.glb` in `config/hand-model-profiles.js` at the baked file ships it. Hands are mirrored on X for the
other side, so flatten along X (the default) keeps both wings symmetric.


## Attachment area, cut edges, preview toggles

* **Marking.** In the tool, "Mark mode" + a click on either wing raycasts the hand mesh and stores `S.attach = { c:[x,y,z], r }` in hand-local (GLB) space (`mesh.worldToLocal`, so the mirrored hand maps to the same spot). The core's `attachArea()` turns it into a smooth 0..1 per-vertex weight (`_ATTACH` attribute) plus `scene.extras.attachArea = { center, normal, radius, weight }` (null when nothing is marked). The tool highlights the weights on both hands with a translucent twin mesh.
* **Portrait side.** `PortraitArmCloudMask.cutEdgesFor(profile)` exposes the black cap the arm cloud-mask cuts along each base arm as an edge in 200x200 portrait coordinates: `{ layerId, side, pixels, length, centroid, axis, normal (toward the cut-away arm), samples[] }`. It is computed from masks `buildClippedArmImage` already built and rides in the cached arm clip state (`edges`). The tool maps it to the plane (rig-local X = -W/2 + px/200*W, Y = H*(0.5 + placementRatio - py/200)) and draws the polyline, centroid and normal.
* **Preview toggles.** "Hand animation" (off by default) registers a zero pose in `HobunjiFreeHandPose.providers` so the idle breathing stops; "Depth outlines" drives the page through the game's `WorldRenderPipeline` (hands get their generated outlines, the PNG portrait keeps only its painted ink).

## Shrinkwrap to the portrait (`js/parrot-wing-attach.js`)

`ParrotWingAttach.install(THREE, mesh, side, opts)` pins the marked wing area (hand-local centre + radius) to a portrait point while the rest of the wing follows the animated hand. Each vertex inside the radius moves by `weight * (portraitPoint - areaCentre)` with the same quintic falloff as `_ATTACH`, so the join is blended and keeps tracking every frame. The displacement is written into the position attribute in `mesh.onBeforeRender` and undone in `onAfterRender`: it composes with `camera-relative-hand-geometry.js` (which owns the stored far-wing positions) and every pass that draws the mesh (colour, outline shell, held replays) sees the same shape. The shaper tool enables it with "Attach" (left hand -> portrait point L, right -> R; "pin depth" also moves the area onto the portrait plane). **Not yet wired into the game**: that needs the authored mark and portrait points stored per species (e.g. in the hand model profile) and `install` called from the hand build.

`target()` may also return `{ point, normal, axis }` (world unit vectors of the portrait cut edge from `PortraitArmCloudMask.cutEdgesFor`), with `config().frame = { body, width }` (mesh-local). The area then also *rotates* onto the edge: the wing body runs along the edge normal (toward the cut-away arm) and its wide axis along the edge, choosing the edge-direction sign that turns the wing least (handedness-corrected for the mirrored hand). The rigid move is blended by the same per-vertex weights, so it only reshapes the marked radius.
