(() => {
  'use strict';
  // ruin-puzzles: feature-owned classic scripts in the original parser execution order.
  const scriptUrls = [
    "js/melody-camera-framing.js?v=20261114musicReticleMerge1",
    "js/puzzle-cave-melody.js?v=20261115tierMelody1",
    "js/puzzle-cave-plate-art.js?v=20261110tankanring1",
    "js/ruin-melody-glyph-decal.js?v=20261205h16c4c49",
    "js/ruin-layer-challenges.js?v=20261231he277b05",
    "js/ruin-placement-clearance.js?v=20261204fixtureClearanceAudit4",
    "js/ruin-hidden-secrets.js?v=20261231h421e5a6",
    "js/ruin-room-system.js?v=20261231h070e586",
    "js/ruin-side-treasures.js?v=20270101h2a5ffdc",
    "js/ruin-layer-playable.js?v=20261231hfabdba1",
    "js/ruin-v50-native-mechanisms.js?v=20270101hf6f2b62",
    "js/ruin-v50-native-floors.js?v=20261231h02e160e",
    "js/ruin-shaft-connector.js?v=20261211hallBounds1",
    "js/ruin-v50-vestibule.js?v=20261122hbaa8809",
    "js/ruin-wall-coffins.js?v=20261129caveRenewalAudit1",
    "js/ruin-wall-engraving.js?v=20261231a",
    "js/ruin-multifloor-v50-style.js?v=20261231h8c1b0b3",
    "js/ruin-water-basins.js?v=20261204fixtureClearance2",
    "js/ruin-checkpoint-travel.js?v=20261226h68dadc9"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
