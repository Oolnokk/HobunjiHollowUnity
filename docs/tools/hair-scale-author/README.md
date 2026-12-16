# Hair Scale Author

Open index.html through the dev tools hub or its direct served URL. This is an editor-only authoring tool; it does not yet register new hairstyles in gameplay.

- Select a real NPC from the starter NPC database (or a species/gender preview). The editor uses the native front and rear PNG-plane avatar, including the neck/head-scale joint. Garanki Gabu is the initial reference. The chosen hair slot is removed from the baked portrait; other existing slots remain. Headwear can be hidden to make authoring easier.
- The four slots mirror the existing cosmetic slots: hairFront, hairBack, hairSide, hairSideL. Front/right begin on the positive Z side, back/left on the negative Z side, matching the front-view portrait compositing order. Each project represents one slot.
- Import transparent PNG locks, roots at top and tips down. Mix shapes by relative weight. Root X/Y anchors are normalized image coordinates. The native getBodyTintedCanvas helper automatically colors preview sprites using the selected NPC's bodyColors.A and species.
- Generate staggered patches in the flat head XY plane. Root X/Y are fractions of measured base-head bounds, with 0 at center and ±0.5 at the edges. Lift rotates the tip out of the plane; flow sets the in-plane direction. No spherical surface is involved.
- Add patches, stamp/erase, select individual locks, edit width, length, root coordinates, flow, lift, depth, and mirroring. Undo/redo covers authored changes. Actual head alpha bounds are measured on avatar selection; the game portrait flip is mirrored in preview, while authored coordinates remain canonical.
- Save version-2 project JSON to retain individual transforms, source PNGs and generator settings. The older experimental ellipsoid JSON is intentionally not imported. Export GLB to retain separate flat lock geometry in one indexed mesh, one untinted atlas, double-sided alpha mask and KHR_materials_unlit. GLB node extras identify the hair slot, body-color A tint target, and head bounds. The avatar itself is not exported.
- Runtime handoff still requires catalog registration, attachment loading and body-A tinting of the source atlas, as well as headwear visibility and portrait rendering parity. No procedural generation is required in-game.
- Preview uses bundled Three.js, rebuilds geometry on edits and draws on demand. Limit: 1,500 locks and 32 sprite types.
