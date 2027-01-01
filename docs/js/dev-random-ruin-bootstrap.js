// Parser-time bootstrap for the dev-only Random Test Ruin runtime (moved out of
// js/camera-look-clamp.js). Hit-driven puzzle logic loads before the
// structural/base ruin adapters because it must publish mechanism signal
// proxies before the adapter resolves moving geometry. Motion/egress
// integration loads after the base adapter so it can carry riders and repair
// missing recovery access against the final V50 scene graph. Embedded V50 now
// constructs directly with parent.THREE, so its source geometry renders in the
// game scene without a duplicate proxy graph; semantic interaction bridging names ladder parts and
// feeds all nearby ruin actions into the game's ordinary world-space
// input-list prompt workflow.
//
// Loaded for every player: wilderness ruin sites (js/ruin-sites.js) generate
// these ruins in ordinary play. Its per-render DynamicSurfaces clients return
// immediately outside the ruin map, and the V50 generator iframe is only
// booted on first entry. The Settings "Random Test Ruin" controls still
// require Dev Mode (see installSettingsButton in the interior-map module).
(() => {
  'use strict';
  if (document.readyState !== 'loading') return;
  document.write('<script src="js/projectile-cover-pixel-probe.js?v=20261204hf253939"></scr' + 'ipt>'); // One-shot Pixel Probe adapter: ray-tests semantic projectile-cover volumes even when they have no mesh/material.
  document.write('<script src="js/ruin-footprint-pixel-probe.js?v=20261204hec44bef"></scr' + 'ipt>'); // One-shot Pixel Probe adapter: ray-tests the exact oriented ruin footprints used by movement/projectile occupancy.
  if (!window.DynamicSurfaces) document.write('<script src="js/dynamic-surfaces.js?v=20261227h97c3129"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-config.js?v=20260929config1"></scr' + 'ipt>'); // docs/config/random-ruin/ruin-config.json loader, read by every ruin module below.
  if (!window.FurnitureDecalRuntime) document.write('<script src="js/furniture-decal-runtime.js?v=20261216mineRunicChord1"></scr' + 'ipt>'); // Authored decals + state glow (usually already loaded by zone features).
  document.write('<script src="js/dev-random-ruin-furniture-pieces.js?v=20261114heartRewards1"></scr' + 'ipt>'); // Door seals, glyph plaques, Great Door as authored furniture.
  document.write('<script src="js/ruin-cube-targets.js?v=1"></scr' + 'ipt>'); // Shootable rotating cubes and their sigil pulse.
  document.write('<script src="js/dev-random-ruin-hit-puzzles.js?v=20270101hfd37edf"></scr' + 'ipt>'); // Plain source (formerly nine base64 part files reassembled with eval).
  document.write('<script src="js/dev-random-ruin-prototype-hooks.js?v=20261018badge1"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-solid-footprints.js?v=20261128findBlocksCover2"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-tile-occupancy.js?v=20261130skeeriAccessAudit4"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-solvability.js?v=20261114adventRuin2"></scr' + 'ipt>');
  document.write('<script src="js/live-root-network.js?v=1"></scr' + 'ipt>');
  document.write('<script src="js/live-root-growth.js?v=20261225h1a83d29"></scr' + 'ipt>');
  document.write('<script src="js/live-root-mechanisms.js?v=20261031he2e77bc"></scr' + 'ipt>');
  document.write('<script src="js/stone-age-ruin-scenery.js?v=20261221h23d1e95"></scr' + 'ipt>'); // Same quarry floor, wall rockification and Temple vegetation as the author preview.
  document.write('<script src="js/dev-random-ruin-door-slabs.js?v=20261105slab1"></scr' + 'ipt>'); // Must precede the interior map: its material pass calls DevRandomRuinDoorSlabs.normalize.
  document.write('<script src="js/dev-random-ruin-cube-pillars.js?v=20261105cube2"></scr' + 'ipt>'); // Must precede the interior map: its material pass calls DevRandomRuinCubePillars.normalize.
  document.write('<script src="js/dev-random-ruin-interior-map.js?v=20270101hf66a8b9"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-wall-planes.js?v=20261122ha683d19"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-wall-render-proxy.js?v=20261210ruinBounds1"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-collision-precision.js?v=20261210ruinBounds1"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-motion-runtime.js?v=20261202inputMigration4"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-dungeon-chests.js?v=20261214tier1UpgradeOre2"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-ceiling-target-visuals.js?v=20261108h810cd97"></scr' + 'ipt>'); // Reused, connected stone block + four glowing decals, for fixed and moving overhead targets.
  if (!window.RopeCore) document.write('<script src="js/rope-core.js?v=20261222hf810594"></scr' + 'ipt>'); // The ruin rope runtime delegates its swing math to RopeCore (also loaded by index.html for other rope users).
  document.write('<script src="js/ruin-melody-glyph-decal.js?v=20261205h16c4c49"></scr' + 'ipt>'); // Procedural, non-interactive floor inscription for each generated melody.
  document.write('<script src="js/dev-random-ruin-simple-puzzles.js?v=20261231hfd54ead"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-rope-rewards.js?v=20261122hdfaa5d6"></scr' + 'ipt>'); // Registers rope payoffs + lava basins as a simple-puzzle composer.
  document.write('<script src="js/dev-random-ruin-rope-variants.js?v=20261106h1a72ad5"></scr' + 'ipt>'); // Pump-to-height and rope-to-rope standalone rope rooms.
  document.write('<script src="js/dev-random-ruin-rail-targets.js?v=20261220sharedSlots3"></scr' + 'ipt>'); // Ceiling-rail projectile targets that emerge from the walls while the player is in their room.
  document.write('<script src="js/ruin-hidden-secrets-native.js?v=20261130skeeriAccessAudit4"></scr' + 'ipt>'); // Optional caches and broods occupy unclaimed native V50 rooms after authored puzzles.
  document.write('<script src="js/dev-random-ruin-target-hum.js?v=20261223h476f7f2"></scr' + 'ipt>'); // Proximity hum on every unstruck projectile target.
  document.write('<script src="js/dev-random-ruin-sanctum.js?v=20261202h9fefd09"></scr' + 'ipt>'); // Braziers, Great Door, boss sanctum + vault (simple-puzzle composer).
  if(!window.RootSnareHands)document.write('<script src="js/root-snare-hands.js?v=20261101hachutu1"></scr' + 'ipt>'); // Reuse the real Root Growth Author three-digit hands for the playable Hachutu labyrinth.
  document.write('<script src="js/root-snare-runner.js?v=20261101fullbody1"></scr' + 'ipt>'); // Reuses the author preview's exact 1.5 + 1.5 + 3-second tug curve.
  document.write('<script src="js/root-snare-toss.js?v=20261101fullbody1"></scr' + 'ipt>'); // Baked renderable-only tumbling halves, no gameplay bone reparenting.
  document.write('<script src="js/root-snare-player-tear.js?v=20261101fullbody4"></scr' + 'ipt>'); // Full skinned character silhouette, dynamic cinematic view and insta-death.
  document.write('<script src="js/dev-hachutu-ruin.js?v=20261221h1b9134d"></scr' + 'ipt>'); // Separate dev-only stone-age encounters, moving vine rooms and Maskbound Temple Heart.
  document.write('<script src="js/dev-hachutu-vestibule-stone.js?v=20261102vestibulestone1"></scr' + 'ipt>'); // Re-skins the Hachutu vestibule doors the root binding did not take with stone-age rock.
  document.write('<script src="js/dev-random-ruin-lich-themes.js?v=20261207quickFinish11"></scr' + 'ipt>'); // Lich-specific floor/wall illumination and disposable ruin hazard composer.
  document.write('<script src="js/dev-random-ruin-dungeon-fire.js?v=20261220sharedSlots3"></scr' + 'ipt>'); // One-shot ranged ignition, ice/plasm mechanisms, and modular ceiling Burdens.
  document.write('<script src="js/dev-random-ruin-interactions.js?v=20261210h58f3322"></scr' + 'ipt>');
  document.write('<script src="js/dev-random-ruin-glyph-circuits.js?v=20261123hdca48af"></scr' + 'ipt>');
  document.write('<script src="js/ruin-stone-benches.js?v=20261206stoneBenchAudit4"></scr' + 'ipt>'); // Late optional seating composer.
  document.write('<script src="js/dev-random-ruin-runtime-coverage.js?v=20261114adventRuin2"></scr' + 'ipt>');
})();
