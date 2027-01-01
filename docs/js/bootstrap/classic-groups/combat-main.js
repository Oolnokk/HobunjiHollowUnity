(() => {
  'use strict';
  // combat-main: feature-owned classic scripts in the original parser execution order.
  // Player tap/hold timing is loaded before combat input. The array stays JSON-compatible for the classic-group validator.
  const scriptUrls = [
    "js/input-hold-timing.js?v=20261116tapHoldAudit2",
    "js/combat/weapon-shape-stats.js?v=20261202hd045e53",
    "js/combat/melee-cover.js?v=1",
    "js/combat/combat-core.js?v=20270101h013bbbc",
    "js/combat/lunge-trail-renderer.js?v=script-1ac46fbfc0bfd5b3",
    "js/combat/hook-flight-collision.js?v=20261227hfc3d6f4",
    "js/combat/battle-barricades.js?v=20261229h3183bd3",
    "js/bandit-cave-barricades.js?v=1",
    "js/combat/battle-tactics.js?v=20261228h7815fd5",
    "js/combat/enemy-search-ai.js?v=20261227haa92d03",
    "js/combat/impact-blend-library.js?v=20260828b",
    "js/combat/impact-ragdoll-playback.js?v=20261215windPronePitch2",
    "js/combat/combat-enemy-telegraph.js?v=20270101h52a2268",
    "js/combat/combat-animal-attacks.js?v=20270101h04e8add",
    "js/combat/boss-radial-throw.js?v=20261231haudit2995",
    "js/combat/combat-voorg-ass-rear-kick.js?v=20261231h9d70b9d",
    "js/combat/combat-attach.js?v=20270101h65f90fe",
    "js/combat/combat-hip-grip.js?v=20261231h10daa32",
    "js/combat/combat-hip-grip-pose.js?v=20261214wildlifeCpu20",
    "js/combat/combo-maneuvers.js?v=20261227banditManuals1",
    "js/combat/combat-loadout.js?v=20261231heb24b3e",
    "js/combat/combat-progression.js?v=20261228he0e272c",
    "js/combat/combat-attack-events.js?v=20261228h33327a3",
    "js/combat/companion-offense.js?v=20261215animalBalanceAudit2",
    "js/companion-combat-response.js?v=20261231hbe216e5",
    "js/combat/enemy-pet-targeting.js?v=20261206mastery2",
    "js/combat/animal-scent-targeting.js?v=20261123companionAudit4",
    "js/combat/combat-input.js?v=20261231h82425e8",
    "js/combat/attack-commit.js?v=20261229h5179e5c",
    "js/combat/attack-pose-templates.js?v=20261210quickAimAudit1",
    "js/combat/combat-combo.js?v=20261229he863cea",
    "js/combat/combat-quickattacks.js?v=20261229h9ee60ad",
    "js/combat/combat-mounted.js?v=20261211attackTiming1",
    "js/combat/combat-counter-shield.js?v=20261219hc1de31c",
    "js/combat/combat-blink-dodge.js?v=20261220hf36351b",
    "js/combat/combat-charged-breaker.js?v=20261231h41cb755",
    "js/combat/combat-flurry.js?v=20261231h813669c",
    "js/combat/combat-loadout-ui.js?v=20261231h6f43efe",
    "js/combat/combat-enchantments.js?v=20261228h63b44f4",
    "js/combat/player-attack-reach.js?v=20261215reticleAudit4",
    "js/combat/fey-illusions.js?v=20261231h15ee4c3",
    "js/combat/fey-hyped-attacks.js?v=20270101h1544142",
    "js/combat/weapon-enchantment-vfx.js?v=20261228h496bc9b",
    "js/combat/loadout-weapon-preview.js?v=20261207companionMastery2"
]; // Versioned modules evaluated before gameplay boot.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // Parser-time writing preserves blocking evaluation and dependencies of the former inline registrations.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
