# Camera Geometry Lab — overwear inflation experiment

This branch tests whether fitted overwear can live on its own depth surface
rather than relying on the Kenkari screen-space wing stencil. In the lab, pick
an outfit, enable **Separate, inflated overwear faces**, then orbit or animate
a stance. The front and rear sliders are independent percentages of portrait
height. Mesh density defaults to 100% for a smoother visual comparison; 40% is
the game default. It uses the existing shared portrait budget for both A/B
surfaces. Edge falloff is the number of logical portrait pixels over which the
garment rises to its maximum depth; narrow areas rise less. Turning the
experiment off restores the original composite. The old wing stencil is
suppressed while inflated unless **Allow existing wing stencil** is checked
(and the lab's ordinary Overwear mask is enabled).

The canonical portrait compositor optionally returns below/garment/above
slices at its actual draw boundary, including rear ordering. The lab builds a
non-garment portrait and removes pixels of the garment previously covered by
the upper slice. It maintains the normal rear-image and portrait-UV mirrors.
It uses two opposing face groups in a single skinned mesh, sharing the source
portrait's skeleton, bind space and torso-wrap material shader. Only bind-space
depth changes. The alpha distance field leaves the outermost opaque pixel
band flat and eases inward to a bulge. The source PNG supplies the ink; no
generated outline is added.

Distance fields are computed once per outfit. Changing a slider recomputes
only the garment vertices, without rebaking or reuploading textures. Changing
mesh density intentionally retessellates the portrait and its garment clone.
Ordinary frames reuse the existing buffers. The diagnostic shows the visible
pixel counts, sampled peak depth and mesh triangle count without devtools.
The experiment adds two face draw groups, not a new world render pass.

This is a **lab-only** visual experiment, not a closed cloth volume or cloth
simulation. At oblique angles, a cutout that was hidden by the head in 2D may
be seen differently due to parallax. The existing portrait tessellation limits
how closely the depth surface follows a narrow ink contour. No gameplay
clothing, save, JSON authoring or collision data is changed. There is no arm
collision response or automatic cloth squishing in this experiment.

## Quilt mode

**Quilt** (on by default) bakes a second, *ink* distance field. Opaque pixels
darker than a fixed luma (56/255) are black outlines and seed distance 0;
transparency does not, so the silhouette edge is still flat. Depth is the
silhouette weight times `seam + (1 - seam) * inkWeight`, where **Seam
inflation** (default 20%) is how much of the full rise an outline keeps. Each
colored region rises from its seams to full height on its own, like an
irregular quilt; 0% makes the seams perfectly flat. Both fields are baked once
when the outfit changes (not per frame); the checkbox and seam slider only
re-derive per-vertex depth. Front/rear sliders, falloff, density and the A/B
toggle are unchanged.

### Whole portrait and per-cell settings

**Inflated surface** (default *Whole assembled portrait*) feeds the fully
composited front and rear canvases to the same machinery, so the body, hair,
face, clothing and overwear all quilt together; the flat portrait plane is
hidden while it is on. *Overwear only* is the earlier behaviour. Switching
re-attaches the effect and restores the original maps.

Every pixel of the composite is credited to the **source sprite** that painted
it. The portrait compositor does this at the same draw boundaries as the
overwear split (`renderOptions.spriteTrace`, opt-in and absent from ordinary
bakes), so the topmost sprite wins exactly as it does on screen. Each face is
then segmented once per outfit into **cells**: 4-connected runs of opaque,
non-ink pixels that also share one sprite, so a cell never straddles two
sprites (specks under 12 px fold into a default cell; ink adopts its nearest
cell so a vertex on an outline still has an owner).

Settings are **per sprite** and apply to every cell that originates from it,
front and rear. Pick a sprite in the list (or click it in the region map) and
set its **mode** and its **height**, **seam level** and **falloff**
multipliers on top of the shared sliders. The default mode comes from the
compositor: clothing (torso clothing, overwear, hoods, pauldrons, hats), **side
hair** and pants *inflate*; skin, face, eyes, other hair and appearance
cosmetics are *flat* and keep only the base gap. Any sprite can be flipped.
Sprite settings apply with quilt mode on or off. Very dark painted areas (not
just outlines) also read as ink, which is a limitation of the luma threshold.

### Inflation source: uniform or per sprite

**Uniform** (default) ignores which sprite a cell came from: every cell, body
sprites included, uses the shared sliders times three uniform multipliers
(**height 300%, seam level 100%, falloff 300%** by default, the combination
that read well without being extreme). **Per sprite** uses each sprite's own
mode and multipliers as described above. In either source a sprite can add
**additive inflation** (0-35% of portrait height, scaled by the same cell
shape, so edges and seams stay flat) on top of whatever the cell already
gets; it applies to pants too. Uniform mode disables the per-sprite mode and
multiplier controls, since they would be ignored.

### Pants

Pick **Preview pants** to wear any garment from `config/pants-rigs.js` in the
lab (the lab does not tick the leg handle, so the app skins the garment each
frame). Pants are a separate skinned plane, not part of the portrait, so they
join the quilt as one sprite called `pants`: their art goes through the same
distance fields and cells, and the per-vertex depth is handed to the garment via
`handle.setDepthOffsets(offsets)`. The renderer adds those offsets to its rest
grid along the depth axis *before* skinning (so they follow the bones), keeps
them across rest realignments, and `null` restores the authored garment
exactly. Pants use the **front** slider only (it is a single plane); the pants
are re-baked whenever their texture changes.

A coarse mesh can span a narrow seam and lift it. On every retessellation the
lab counts mesh edges whose endpoints both rise but whose midpoint sits on a
seam and shows the count in the status line ("raise mesh density" when
non-zero). Raise **Portrait mesh density** first; seam-aware tessellation
(inserting vertices along seams) is the fallback if that is not enough.

Run `node scripts/test-overwear-inflation.js` for the alpha distance,
independent face depths, flip, skinning, wrap, toggle and disposal regression.
