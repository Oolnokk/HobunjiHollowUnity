# Hair Scale Author

Open index.html through the dev tools hub or its direct served URL. This is an editor-only experiment; it does not register new hairstyles in the game.

- Import transparent PNG lock sprites. Default root is centered near the top; adjust each sprite's root coordinates (normalized image X/Y, Y down). Tips should point down. The included three sprites are placeholder art, not final game assets.
- Set the relative weights of the palette, then generate a full scalp or a restricted latitude/azimuth patch. Add patch preserves the existing locks; Replace all replaces them. Change seed for reproducible alternatives.
- Orbit, click a visible lock to edit, or use Stamp / Erase. Each lock has a sprite, latitude/azimuth, width/length, flow, lift, root elevation and mirroring. Undo/redo covers authored changes.
- The scalp is an adjustable ellipsoid. Optionally load a head portrait from the game species data or a local PNG as a flat reference; this is not an exact native neck rig preview. The reference is not exported.
- Save project JSON to preserve the editable transforms, embedded source PNGs and generator settings. Export GLB to get actual separate planar lock geometry, not a flattened portrait.
- GLB uses head-local coordinates (+Y up, +Z front), one indexed mesh, one texture atlas, double-sided alpha mask and KHR_materials_unlit. No procedural generation is needed at runtime. The intended future integration is a head-local attachment whose transform follows the existing neck rig; fit/scale, palette tint, headwear interactions, rendering parity and registration in the cosmetic catalog are not implemented here.
- The editor uses the bundled Three.js, rebuilds geometry on edits, and draws on demand. The preview reports lock count, triangle count and atlas dimensions. Limit: 1,500 locks and 32 sprite types.
