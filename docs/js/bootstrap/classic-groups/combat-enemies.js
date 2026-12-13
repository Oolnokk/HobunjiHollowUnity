(() => {
  'use strict';
  // combat-enemies: feature-owned classic scripts in the original parser execution order.
  // Shared presentation teardown precedes its combat consumers.
  const scriptUrls = [
    "js/combat/ranged-weapons.js?v=20261213tacticsRangedMerge1",
    "js/combat/ranged-hud-reticle.js?v=20261212utilityCircle2",
    "js/combat/melee-hud-reticle.js?v=20261130flurryGrowth3",
    "js/combat/enemy-loadout-rules.js?v=20261213materialColors2",
    "js/combat/npc-duel-staging.js?v=20261213comboCycle1",
    "js/combat/npc-combat-profiles.js?v=20261210conditionMasteriesAudit1",
    "js/creature-presentation-disposal.js?v=20261203step2Disposal1",
    "js/combat/combat-bandit.js?v=20261213tacticCpuAudit1",
    "js/combat/ghoul-special-variants.js?v=20261127formulaAudit4",
    "js/combat/bandit-rank-wardrobe.js?v=20261031rankwardrobe1",
    "js/combat/combat-ghoul-wyrm-witches.js?v=20261207quickFinish9",
    "js/combat/combat-minion.js?v=20261205h6894f77",
    "js/combat/combat-maskbound-guardian.js?v=20261031headtakerguardian6",
    "js/combat/combat-enemy-dodge.js?v=20261210movementComposer3",
    "js/combat/combat-maskbound-headtaker.js?v=20261202rigCombatGrowth1",
    "js/combat/combat-lich.js?v=20261210afflictionMasteries3",
    "js/combat/combat-special-liches.js?v=20261210ruinImpactHeight1"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
