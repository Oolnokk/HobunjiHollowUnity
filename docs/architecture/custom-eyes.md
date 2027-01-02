# Custom neutral eyes

Players and NPCs get their own resting eye shape, baked once into the portrait
sprites when a character loads (no runtime animation beyond the usual blink).

| Family | Species | Customization |
|---|---|---|
| Lid masks | Kenkari, Rakako'an, Porakaneki, Mashtzarr, Mammakhbuur | upper lid x/y/rotation; lower lid x/y/rotation/convexity. Added on top of the expression masks |
| Drawn eyes | Mao'ao, Engh-sho (on snow goggles, no blink), Omgurku | 3 points and one bend on the middle point (-1 arch with upright legs, +1 sharp peak); Engh-sho also thickness (middle, each end as a % of it); the blink frame is the same line, thinner |
| Stripes | Tletingan, Longoran, Nuhongan | stripe sprite bent on a 3-point spline with the same bend, plus thickness (middle, with the tip as a % of it); root kept on the disk edge, moved as a mesh and then run out to the edge wherever it comes near (so no gap can open and nothing of the original stays behind), spine along the stripe's long axis, outline redrawn after bending |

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
  stripe warp, overlay warp, mirroring. Every renderer uses this.
- `js/custom-eyes.js` (`window.HobunjiCustomEyes`): species lookup, ranges,
  random and parent-blend looks, and `bake()` (look → replacement canvases).
- `js/custom-eyes-controls.js`: the editor used by the character creator (which
  also covers the grooming station and adopted child) and the Dev Mode wardrobe.
  A setting whose range has min = max gets no slider. The host supplies its
  preview's horizontal flip; the editor labels the actual screen side and
  converts slider values/ranges via `HobunjiEyeShapes.editorDirection/editorRange`
  (positive height means up). Saved looks and limits are unchanged. The selected
  control's schematic uses the shared lid/spline math and updates on input or
  native/controller focus, without per-frame work. Eye sliders opt out of the
  generic confirm-only stepper so ControllerUI can focus and adjust them
  directly. Display step sizes divide their fractional spans into whole intervals,
  keeping both endpoints reachable. The limits tool keeps its guide attached to
  the sticky preview on mobile.
- `tools/eye-expression-editor/`: previews every species and edits the limits.

## Data and wiring

- A look is `appearance.eyeLook = { mirrored, left, right }`, offsets from the
  species default; absent means the authored art. NPC database records may set
  it (Character Studio's Custom eyes card, then Apply to NPC); none do yet.
- `portrait-utils.js` `renderProfile` swaps the baked canvases in for the
  eyeless, ur-head, stripe and eye-ring layers (blink frames too) and keys the
  tint cache by look. Lid-mask species blink with their authored `_blink` art;
  Engh-sho goggle slits do not blink.
- Mao'ao eye-ring cosmetics (`overlays` in `eye-geometry.json`) bend with the
  eyes.
- Bandits roll a random look with their roster.
- A child of two same-species parents gets the midpoint of their looks,
  snapshotted when the pregnancy is announced. Dev Mode adds an eye editor with
  a close-up to a child's wardrobe.
- The creator's face view moves the 3D camera to the head (editing eyes
  switches to it and restores front-facing resting yaw); +/- zoom from there.
- Co-op needs nothing of its own: a player's look travels as the whole
  `appearance`, and a shared bandit as its whole roster record, so both carry
  `eyeLook` and each window bakes the sprites itself. NPC eyes come from each
  window's own NPC database.
- Grooming keeps every saved cosmetic: rendered portrait ids are only used for
  slots never saved, and are mapped back to the dropdown's full ids.
