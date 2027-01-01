# Custom neutral eyes

Players and NPCs get their own resting eye shape. **Status: art and limits tool
are built; the portrait renderer, character creator and NPC data do not use them
yet.** The game still draws the original baked eyes.

| Family | Species | Customization |
|---|---|---|
| Lid masks | Kenkari, Rakako'an, Porakaneki, Mashtzarr, Mammakhbuur | upper lid x/y/rotation; lower lid x/y/rotation/convexity. Added on top of the expression masks |
| Drawn eyes | Mao'ao, Engh-sho (on snow goggles, no blink), Omgurku | 3 points and 2 segment curves; Engh-sho also thickness (middle, each end as a % of it); a blink is the line thinned |
| Stripes | Tletingan, Longoran, Nuhongan | stripe sprite bent on a 3-point spline, plus thickness (middle, with the tip as a % of it); root kept on the disk edge, moved as a mesh and then run out to the edge wherever it comes near (so no gap can open and nothing of the original stays behind), spine along the stripe's long axis, outline redrawn after bending |

Eyes are mirrored or shaped one by one. Rakako'ans edit only the uncovered
(screen-left) eye.

## Pieces

- `scripts/build-eye-assets.py` writes the eyeless / stripe PNGs beside the
  originals and `config/eye-geometry.json` (dot-eye positions, default splines
  fitted to the baked eyes, stripe rigs). Rerun it after changing source art.
- `config/eye-limits.json`: allowed offsets from the default, authored for the
  screen-left eye. A range may exclude 0 (the lid-mask upper lid starts at 1),
  so an uncustomized eye is 0 clamped into the range. Omgurku and the
  tletingan stripes still have placeholder ranges.
- `js/eye-shapes.js` (`window.HobunjiEyeShapes`): lid cuts, wobbly stroke,
  stripe warp, mirroring. The renderer must use this, not a second copy.
- `tools/eye-expression-editor/`: previews every species and edits the limits.

## Still to do when wiring it in

- Swap in the eyeless art only for the species above, and draw eyes in
  `portrait-utils.js` `renderProfile` (front view, including blink frames).
- Blink for lid-mask species keeps the existing `_blink` art.
- Save a look with the character (player creator, NPC database), and include it
  in portrait cache keys.
- Porakaneki have no expression masks today.
