(() => {
  'use strict';
  // ruin-puzzles: feature-owned classic scripts in the original parser execution order.
  const scriptUrls = [
    "js/melody-camera-framing.js?v=20261114musicReticleMerge1",
    "js/puzzle-cave-melody.js?v=20261115tierMelody1",
    "js/puzzle-cave-plate-art.js?v=20261110tankanring1",
    "js/ruin-melody-glyph-decal.js?v=20261114ruinCaveParity1",
    "js/ruin-layer-challenges.js?v=20261201h6daa818",
    "js/ruin-placement-clearance.js?v=20261204fixtureClearanceAudit4",
    "js/ruin-hidden-secrets.js?v=20261204fixtureClearanceAudit3",
    "js/ruin-room-system.js?v=20261128kanthicOrientation1",
    "js/ruin-layer-playable.js?v=20261202h2b6daec",
    "js/ruin-v50-native-mechanisms.js?v=20261128ruinDoorAudit2",
    "js/ruin-v50-native-floors.js?v=20261129torchSourceAudit2",
    "js/ruin-shaft-connector.js?v=20261130wingPitClearance2",
    "js/ruin-v50-vestibule.js?v=20261122hbaa8809",
    "js/ruin-wall-coffins.js?v=20261129caveRenewalAudit1",
    "js/ruin-multifloor-v50-style.js?v=20261130spikeDepthAudit2",
    "js/ruin-water-basins.js?v=20261204fixtureClearance2",
    "js/ruin-checkpoint-travel.js?v=20261204fixtureClearanceAudit4"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
