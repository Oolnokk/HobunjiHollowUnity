# Animal Head Rig Painter

This tool authors the weighted animal head rig used by the runtime PNG-plane creature renderer, plus the optional shoulder-pet body spline used by selected species.

## Head workflow

1. Load the repo bestiary, a compatible animal JSON record, or a custom sprite.
2. Paint **Influence** between Body and Head. Brush strength controls how strongly each pass moves the current weight toward the selected target.
3. Set/refine the head pivot and preview the authored pitch range in the always-visible lower canvas.
4. Use **Compressibility** or **Stretchability** only to reduce one deformation direction below Influence. Their restore tool moves that channel back **Toward Influence**.
5. Copy/download the animal record or save the rig into browser-local game preview storage.

Head Influence is the source of truth for the **pitch/nod** neck rig. Missing head compression/stretch overrides inherit it exactly. **Yaw is a separate paper-fold turn:** the side-on sprite creases along a narrow, straight **vertical** line through the authored neck pivot. All sprite pixels **forward of that neck pivot**, at any height, rotate as one rigid paper flap, painted or unpainted; the rear/body side stays put. This is deliberately a straight geometric cut: lower pixels forward of the neck follow it too, rather than depending on pitch paint. Influence, Compressibility, and Stretchability remain exclusive to pitch. Both axes can animate simultaneously without changing the authored material maps.

## Hats tab

The second, top-level **Hats** tab is a separate workbench: the existing neck/shoulder
paint, pose, undo history, and two canvases remain intact when switching tabs.

1. Load/select an animal through either tab. Hat placement is stored on the **animal
   record** as `hatAttachment`; the **Save in-game fit preview** button writes to independent
   `hobunji_animal_hat_fits_v1` browser storage, not the complete neck-rig
   `hobunji_animal_head_rigs_v1` storage. The runtime checks hat previews before
   reading published animal hat placement; saving hats therefore cannot replace
   neck influence or shoulder deformation maps. Neck-rig exports may still
   carry a `hatAttachment` for backwards compatibility. Unedited species keep the
   runtime's default head-influence-derived hat fit.
2. Use **Load hat catalog** to inspect current repo cosmetics, choose an existing hat,
   or supply a PNG path/import a local PNG. Cosmetics with multiple front/back art
   layers remain individually selectable and exportable. The upper hat canvas previews
   the hat against the current animal and accepts pointer/touch anchor dragging.
3. Fit the hat with the **head-frame** controls. Every portrait hat is authored on the same
   234x173 canvas around a standard ~70px-wide head, so a hat keeps its authored proportion to
   the head (a headband hugs it, a kasa is about twice as wide) and only the *animal's* head has
   to be described: **Brow X/Y** (where the hat's brow point lands on the sprite; drag on the
   preview), **Head width** (sprite widths the standard head spans, i.e. how wide this animal's
   head is at the hat line), **Rotation**, and the warps below. **Front layers draw over the
   animal and back layers behind it**, through one shared transform, so a kasa's rear half stays
   registered with its front. All of these are reversible geometric transforms, not pixel edits:
   - **Vertical scale** (`heightScale`) flattens or stretches the hat. Wide hats on low heads
     need it (about 0.7 for the current fits).
   - **Bend** drops (+) or lifts (-) the hat's left and right edges relative to the brow,
     quadratically, so it wraps a rounded skull instead of floating over it.
   - **Taper** makes one side taller (+ right, - left): perspective for a head seen at an angle.
   - **Horizontal / vertical skew** shear the hat; vertical skew lifts one side without
     tilting the hat's verticals the way rotation does.
   - **Brow on hat art** moves the standard head's brow point on the hat canvas (rarely needed).
   - **Mirror** flips the hat; the warp follows the screen side, not the art side.
   The preview badge warns when the hat reaches past the sprite edge (see below). Fits saved
   in the older crop-based model (no `fit: "head-frame"`) still render for existing browser
   previews but can't be mapped onto the new model, so the tab re-derives them for you to refit.
4. Paint the lower hat canvas using **Smudge**, **Plow**, or **Restore**. The Smudge and
   Plow algorithms come from `modular-weapon-bridge-fill.js`, but the hat workbench
   classifies *all opaque hat pixels* as movable instead of filtering only metal
   colors. This preserves black outlines, fabrics and multicolored materials as pixels
   move. Restore selectively brings back the source PNG. Each pointer drag is one
   undo step, with independent history per layer. Cancelling a touch gesture rolls
   its pixels back; undo history is bounded for mobile memory usage.
5. Export the selected PNG or all modified layers and place them at the cosmetic's
   existing sprite paths. **Raster edits do not go into animal JSON or browser local
   storage**, so saving a hat-fit preview previews the species placement but will not
   magically replace a source asset PNG. Downloading the animal JSON separately saves
   placement and geometry only. The authoring page does not overwrite repo assets. **Clear hat preview** removes
   only the currently selected animal's hat fit from the independent preview
   store; **Clear all in-game previews** clears both hat and neck previews.

### Committed species fits

Every head-rigged species in `config/creatures/hobunji-creature-bestiary.json` carries an
authored `hatAttachment` (exactly what **Download animal record** serializes), so animals wear
hats without anyone saving a browser preview. Grehlr/Drenkirra Den-Mothers and the Gar-wolf Alpha
share their base species' sprite and **inherit** its fit (`AnimalNpcHeadwear.attachmentForKind`
resolves the base species through `baseSpeciesFor`, the same way the browser previews do); don't
copy a fit onto those records.

Constraints the fits are tuned around, and that `scripts/test-animal-hat-fits.js` enforces for every
**obtainable** hat layer (hats the player can't get, like the citywatch helmet, are not fitted and
are not offered for animals; see `NOT_FOR_ANIMALS` in `animal-npc-headwear.js`):

- **The hat is baked into the creature sprite canvas and can't grow it.** The in-world plane and the
  head-rig weight maps are tied to the canvas' exact size, so any hat pixel past the edge is simply
  clipped. Keep at least 3px of gap. Species whose head touches the top of the sprite (Nazgraku,
  Puktuk, Moot, Uumkao'ii) are why Vertical scale and Bend exist: flatten and wrap the hat rather
  than shrinking it, so it keeps the same hat-to-head proportion as everyone else.
- **The brow point must be on the animal in every frame** (idle and both run frames), otherwise the
  hat drifts off the head while it moves.
- **Dialogue portraits.** The authored chathead crops are tight to the face, so a hat sized to the
  head is partly outside them. `composeWithHat` therefore publishes the normalized rect the hat
  covers (`__hobunjiAnimalNpcHat.bounds`) and `named-animal-npc.js` widens the portrait crop to
  include it.
- When re-fitting, check against the widest/tallest obtainable hats (the riverland kasas) as well as
  the headband and crown.

The lower image canvas rejects pictures larger than 2048 px on either axis or
2 megapixels total to bound browser memory use, especially on mobile.

## Compression vs stretch

For the current animal pitch convention, a downward head bend stretches the sprite side below the pivot and compresses the side above it; an upward bend reverses those sides. The editor and runtime share that classification.

## Shoulder spline: BEFORE → AFTER

The shoulder body rig has two explicit seven-point curves.

- **1 · BEFORE / Bind**: fit seven points to the animal exactly as it exists in the undeformed source PNG.
- **2 · AFTER / Pose**: move the corresponding seven points into the desired shoulder pose.
- Only the active curve's seven handles are draggable; both curves remain visible for comparison.
- **Reset AFTER to BEFORE** gives an identity pose without changing the bind line.
- Runtime vertices are measured against the curved BEFORE spline's local tangent/normal in actual image-plane proportions and reconstructed against AFTER.
- The complete rectangular strip participates, including transparent PNG space and pixels beyond the first/last spline tangent planes.
- **Broad AFTER pose** restores the old Whole rotation / Progressive bend / Root falloff controls as editor-only additive macros. They never replace the seven precise points; **Bake into AFTER** commits the visible macro result into those points.
- **Edit 2-point endpoints** is a simplified view of the same AFTER curve. It exposes only point 1 (beginning) and point 2 (ending); moving either edits only the corresponding first/last AFTER vertex and leaves the five middle vertices untouched.
- Two snap buttons place point 1 at the frame-shift center and point 2 at the center of the right-frame PNG's right edge.

The spline is enabled for **Grehlr, Voorg-Ass, Uumkao’ii, Puktuk, Gar-wolf, Dabinggi-hound, Moot, Nelk, Drenkirra, and Nazgraku**. Puktuk, Gar-wolf, Dabinggi-hound, Nelk, Drenkirra, and Nazgraku have separate copies of the original Puktuk shoulder pose. **Moot now has its own independent copy of the latest Voorg-Ass shoulder pose**, while Voorg-Ass and Uumkao’ii retain their separately uploaded, editable poses. Each species keeps its own head map and pivot; modifying either Moot's or Voorg-Ass's shoulder points never changes the other. Voorg-Ass appears in the standalone painter’s species picker even before its game renderer is registered; its sprite paths are known to the picker.

### Right-side shoulder paint

The shoulder spline has its **own** Influence / Compressibility / Stretchability maps. These are separate from the head maps.

- **Left source** edits the ordinary head-rig maps.
- **Right source** edits the shoulder-rig maps against whichever art the split right side actually uses.
- **Composite split** also edits the shoulder-rig maps while showing the final right-background + left-foreground artwork.

Shoulder Influence defaults to **100% on the separator-owned right side** and 0% on its left, so an untouched right half follows the BEFORE → AFTER pose completely. The separator may be rotated in Z; ownership stays a hard boundary even when old paint exists on pixels that later move to the left side. In Right/Composite mode the usual Head/Body influence targets become **Spline / Rigid**. Paint toward Rigid when a pelvis, back leg, or other area should follow the shoulder pose less strongly.

Shoulder Compressibility and Stretchability inherit Shoulder Influence and can only reduce it. The runtime determines local strain by comparing the BEFORE and AFTER curved strip at the actual pixel's offset from the spline:

- local shortening uses **Shoulder Compressibility**;
- local lengthening uses **Shoulder Stretchability**;
- neutral motion uses Shoulder Influence directly.

This means the back legs can have reduced Stretchability while the tail remains fully stretchable, without changing their head-rig Body/Head classification. Head Influence still competes with the final shoulder deformation at the neck transition, so a 100% Head pixel remains controlled by the head rig.

Bucket color sampling follows the selected paint source, so right-half/run1 pixels can be painted directly. Selecting **BEFORE / Bind** while split mode is active switches the paint view to Right source automatically because that is the art being bound for the deforming half.

### Older exports

Older shoulder exports are still accepted. Current-v6 `restGuide + splinePoints` imports become a straight seven-point BEFORE line plus the saved seven-point AFTER line. Still older A/B + `bend`, `fullRotationDeg`, `interVertexRotationDeg`, `weightFalloff`, or `curveFalloff` data is sampled into the same BEFORE/AFTER representation. Old files without shoulder paint maps simply receive the new implicit 100%-right-side Shoulder Influence default. New saves serialize `beforePoints` + `afterPoints` and only the shoulder paint maps that contain authored overrides.

## Split frame / overlap layers

The frame separator is independent of the spline. It can split idle/run1 art or use idle art on both sides, and it may be rotated in Z around the Frame shift X center. The separator can therefore serve purely as the foreground/background pixel-ownership rule.

The right/deformed half renders first and the left/foreground half renders over it when the shoulder pose curls pixels back across the seam. Both halves remain one shoulder pet for x-ray/depth purposes: the foreground overlay follows the paired base half's render order, Three.js layer mask, visibility, depth test/write/function, blending, opacity, alpha-test, polygon-offset, and related material state. Its only ordering difference is a tiny `+0.01` within-pet offset so left-half pixels beat right-half pixels without jumping above the player's normal x-ray/layer stack.

**Move both spline lines with Frame shift X** is checked by default. Moving the separator translates all fourteen BEFORE/AFTER control points by the same X delta, preserving authored seam-relative placement. Rotating the separator does not rotate either spline.

## Game preview

**Save rig for game preview** writes the complete current rig to the shared `hobunji_animal_head_rigs_v1` browser storage and immediately reads it back. The button reports success only when the saved rig round-trips exactly, including both seven-point stages and any authored shoulder material maps.

The shoulder spline/presentation activates in-game only while the animal is actually serving as the player's shoulder pet. Leaving the shoulder role restores ordinary presentation. Preview neck angle is deliberately the one authoring motion value that is not serialized.

## Preview layout

The upper canvas is undeformed and paintable. The lower canvas is read-only and shows the combined live head + shoulder deformation. On desktop the right workbench remains sticky while the left controls scroll; the canvases preserve sprite aspect ratio, and the preview/settings region below them is the portion that compresses and scrolls on short displays.
