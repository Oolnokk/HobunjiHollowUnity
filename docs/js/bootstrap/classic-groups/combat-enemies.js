(() => {
  'use strict';
  // combat-enemies: feature-owned classic scripts in the original parser execution order.
  // Shared presentation teardown precedes its combat consumers.
  const scriptUrls = [
    "js/combat/projectile-broadphase.js?v=script-97b5faf4d99d309f",
    "js/combat/projectile-trail-renderer.js?v=script-e7e557a62b13f590",
    "js/combat/ranged-weapons.js?v=20261231h21d4a98",
    "js/combat/ranged-hud-reticle.js?v=20261228hfbe1f96",
    "js/combat/melee-hud-reticle.js?v=20261215reticleReach1",
    "js/combat/enemy-loadout-rules.js?v=20261213classFlurry1",
    "js/combat/npc-duel-staging.js?v=20261219hfd58e16",
    "js/combat/npc-combat-profiles.js?v=20261213comboDeepRepair1",
    "js/creature-presentation-disposal.js?v=20261203step2Disposal1",
    "js/combat/bandit-equipment-pools.js?v=20261215statueRevival1",
    "js/combat/combat-bandit.js?v=20261231h76335d3",
    "js/combat/ghoul-special-variants.js?v=20261127formulaAudit4",
    "js/combat/bandit-rank-wardrobe.js?v=20261031rankwardrobe1",
    "js/combat/combat-ghoul-wyrm-witches.js?v=20261224h9cebee5",
    "js/combat/combat-minion.js?v=20261223h1cb9966",
    "js/combat/combat-maskbound-guardian.js?v=20261031headtakerguardian6",
    "js/combat/combat-enemy-dodge.js?v=20261231hecf01cf",
    "js/combat/combat-maskbound-headtaker.js?v=20261227he5f2128",
    "js/combat/combat-lich.js?v=20261231h6fec402",
    "js/combat/combat-special-liches.js?v=20261231h8eb07a1",
    "js/enemy-target-gaze.js?v=script-85304fc8500df3a4"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
