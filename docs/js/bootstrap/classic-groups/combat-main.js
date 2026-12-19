(() => {
  'use strict';
  // combat-main: feature-owned classic scripts in the original parser execution order.
  // Player tap/hold timing is loaded before combat input. The array stays JSON-compatible for the classic-group validator.
  const scriptUrls = [
    "js/input-hold-timing.js?v=20261116tapHoldAudit2",
    "js/combat/weapon-shape-stats.js?v=20261202hd045e53",
    "js/combat/combat-core.js?v=20261219hbde15ff",
    "js/combat/lunge-trail-renderer.js?v=script-1ac46fbfc0bfd5b3",
    "js/combat/hook-flight-collision.js?v=20261213hookSweep2",
    "js/combat/battle-tactics.js?v=20261215beastTrapMerge1",
    "js/combat/enemy-search-ai.js?v=20261219hdf6a1a3",
    "js/combat/impact-blend-library.js?v=20260828b",
    "js/combat/impact-ragdoll-playback.js?v=20261215windPronePitch2",
    "js/combat/combat-enemy-telegraph.js?v=20261214hcc3088f",
    "js/combat/combat-animal-attacks.js?v=20261215animalBalanceAudit2",
    "js/combat/combat-voorg-ass-rear-kick.js?v=20261214wildlifeMerge15",
    "js/combat/combat-attach.js?v=20261214wildlifeMerge15",
    "js/combat/combat-hip-grip.js?v=20261214wildlifeMerge15",
    "js/combat/combat-hip-grip-pose.js?v=20261214wildlifeCpu20",
    "js/combat/combo-maneuvers.js?v=20261213comboBalance1",
    "js/combat/combat-loadout.js?v=20261217h2833324",
    "js/combat/combat-progression.js?v=20261215reticleReach1",
    "js/combat/combat-attack-events.js?v=20261210conditionMasteries3",
    "js/combat/companion-offense.js?v=20261215animalBalanceAudit2",
    "js/companion-combat-response.js?v=20261213swarmRescue4",
    "js/combat/enemy-pet-targeting.js?v=20261206mastery2",
    "js/combat/animal-scent-targeting.js?v=20261123companionAudit4",
    "js/combat/combat-input.js?v=20261213integrationRepair2",
    "js/combat/attack-pose-templates.js?v=20261210quickAimAudit1",
    "js/combat/combat-combo.js?v=20261219hb34a295",
    "js/combat/combat-quickattacks.js?v=20261219h0782a01",
    "js/combat/combat-mounted.js?v=20261211attackTiming1",
    "js/combat/combat-counter-shield.js?v=20261219hc1de31c",
    "js/combat/combat-blink-dodge.js?v=20261210hypedFeyMotion4",
    "js/combat/combat-charged-breaker.js?v=20261219h7c4d8f9",
    "js/combat/combat-flurry.js?v=20261219h57af6b1",
    "js/combat/combat-loadout-ui.js?v=20261219contextFinal3",
    "js/combat/combat-enchantments.js?v=20261219h6b31702",
    "js/combat/player-attack-reach.js?v=20261215reticleAudit4",
    "js/combat/fey-illusions.js?v=20261213comboEnchant1",
    "js/combat/fey-hyped-attacks.js?v=20261214predictPursuit3",
    "js/combat/weapon-enchantment-vfx.js?v=20261210statusVfxAudit3",
    "js/combat/loadout-weapon-preview.js?v=20261207companionMastery2"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
