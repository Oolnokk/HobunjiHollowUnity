// Resource system — Health/Stamina afflictions + Exhausted/black-stamina
// debt, ported from the "Resource Afflictions Battle Demo" prototype into
// this game's real player/creature combat. Works directly on the flat
// health/maxHealth/stamina/maxStamina fields game.js already reads
// everywhere (player, hostiles, companions) instead of introducing a
// nested resource object, so nothing outside this file has to change how
// it reads those fields.
//
// Usage (see game.js + docs/js/combat/*.js for real call sites):
//   ResourceSystem.initEntity(entity)               — once, on spawn
//   ResourceSystem.tick(entity, dt, opts)            — every frame
//   ResourceSystem.spendStamina(entity, cost, why)   — ability costs
//   ResourceSystem.applyDamage(entity, amount, opts) — instead of raw health -=
//   ResourceSystem.spendFooting(entity, amount, why) — balance loss on a hit
//   ResourceSystem.getEffectiveMax(entity, 'health'|'stamina'|'footing')
//
// AFFLICTIONS/tuning below are intentionally config-backed the same way
// combatConfig().weaponAbilities is, so damage/recovery rates can be tuned
// without touching code — see scratchbones-config.js's
// game.combat.resourceSystem.
(() => {
  "use strict";

  const DEFAULT_ATTACK_POWER = 12; // Neutral outgoing status potency for attacks without an authored Attack Power stat; never inherited from Health damage.

  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round1 = value => Math.round(value * 10) / 10;
  const nowMs = () => (window.SimClock ? window.SimClock.now() : performance.now()); // Shared sim clock (js/sim-clock.js).
  const STAMINA_RECOVERY_MULTIPLIER = 1.25; // Used by every time-based Stamina recovery path: ordinary regen, Exhausted debt, and Stamina-affliction recovery.
  // Action-punishing recovery: how badly the player needs the punished action
  // versus how hard the punishment hits. Recovery is 1 + action × penalty once
  // the action has been avoided. Dodging cannot be put off, walking nearly so,
  // attacking can wait, and an optional tactical choice earns no bonus at all.
  const PUNISHED_ACTION_WEIGHT = Object.freeze({ dodge: 5, movement: 4, attack: 2.5, tactical: 0 });
  const PUNISHMENT_PENALTY_WEIGHT = Object.freeze({ damage: 1, affliction: 0.6 }); // Direct resource loss vs. a follow-on status.
  const punishmentRecoveryMultiplier = punishment => 1 + (PUNISHED_ACTION_WEIGHT[punishment?.action] || 0) * (PUNISHMENT_PENALTY_WEIGHT[punishment?.penalty] || 0);
  const ACTION_PUNISHMENT_RECOVERY_GRACE_MS = 750; // Used to require a short pause after the punished action before the accelerated recovery engages.
  const punishedActionTimes = new WeakMap(); // Used to keep session-relative action timestamps off saveable entities while action-punishing afflictions decide whether avoidance recovery is active.
  const staminaRegenBlockers = new WeakMap(); // Used by held actions to compose temporary Stamina-regeneration locks without storing transient Sets on saveable entities.
  const staminaPaymentSubscribers = new Set(); // Presentation subscribers (condition-visuals.js) notified after each spendStamina payment settles; never gameplay authorities.

  // Subscribe to settled Stamina payments: fn(entity, payment, transaction).
  // payment.conditionIds retains the condition ids the payment consumed or
  // crossed (enhanced reserves, panic, spend-through bands, Leadbound,
  // Demented) so visuals can still name them after the balances are gone;
  // payment.conditionAmounts retains the same as {id, amount} pairs so
  // two-tone presentation keeps the exact paid proportion.
  function subscribeStaminaPayment(fn) {
    if (typeof fn !== "function") return () => false;
    staminaPaymentSubscribers.add(fn);
    return () => staminaPaymentSubscribers.delete(fn);
  }

  function setStaminaRegenBlocked(entity, source, blocked) {
    if (!entity) return false;
    const sourceKey = String(source || '').trim(); // Used as the stable per-system key so one hold cannot accidentally clear another hold's regeneration lock.
    if (!sourceKey) return false;
    let blockers = staminaRegenBlockers.get(entity); // Used to mutate only this entity's active regeneration-blocking sources.
    if (blocked) {
      if (!blockers) {
        blockers = new Set();
        staminaRegenBlockers.set(entity, blockers);
      }
      blockers.add(sourceKey);
    } else if (blockers) {
      blockers.delete(sourceKey);
      if (!blockers.size) staminaRegenBlockers.delete(entity);
    }
    return !!staminaRegenBlockers.get(entity)?.size;
  }

  function isStaminaRegenBlocked(entity) {
    return !!entity && !!staminaRegenBlockers.get(entity)?.size;
  }

  function getStaminaRegenBlockers(entity) {
    return entity ? Array.from(staminaRegenBlockers.get(entity) || []) : [];
  }

  // Seedable RNG for gameplay-affecting rolls (affliction procs, creature AI
  // decisions, pack spawns, loot quantities, etc.) — everything that two
  // peers would eventually need to agree on, as opposed to purely cosmetic
  // randomness (particle FX, audio pitch variance) which can stay on the
  // browser's own unseeded Math.random(). Not networked yet — there's no
  // networking in this repo at all today — but centralizing these rolls
  // behind one seedable source is the precondition for a future
  // authoritative host to either seed this deterministically or resolve+
  // broadcast individual rolls instead of each peer rolling independently.
  // Mulberry32: tiny, fast, statistically fine for gameplay (not
  // cryptographic).
  function mulberry32(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  let _rngSeed = (Math.random() * 0xffffffff) >>> 0;
  let _rng = mulberry32(_rngSeed);
  window.GameRandom = {
    random: () => _rng(),
    seed: (seed) => { _rngSeed = seed >>> 0; _rng = mulberry32(_rngSeed); },
    getSeed: () => _rngSeed,
  };

  // Footing (balance) lives as its own flat entity.footing/maxFooting pair,
  // set up in initEntity/tick alongside health/stamina below. Most afflictions
  // still target Health/Stamina; Shambling Footing is the permanent Footing
  // reservation used by Minion-class undead.
  // Buffs that help attacks are one per attack type, so no weapon can feed an
  // attack from its own Flourish (see combat-enchantments.js's allowedSlots).
  const ATTACK_TYPES = Object.freeze({
    Combo: Object.freeze({ label: "Combo", kinds: /^combatCombo$/ }),
    Quick: Object.freeze({ label: "Quick Attack", kinds: /^combatQuickAttack$/ }),
    Held: Object.freeze({ label: "Held attack", kinds: /^offensiveHeld(Charge|Flurry)$/ }),
  });
  // Older saves and configs used one all-attack reserve; keep those ids readable.
  const LEGACY_AFFLICTION_IDS = Object.freeze({ moralizedStamina: "unshackledStamina", moralizedComboStamina: "unshackledStamina", moralizedQuickStamina: "unshackledStamina", moralizedHeldStamina: "furiousStamina", temperedFooting: "tempered", temperedCombo: "tempered", temperedQuick: "tempered", temperedHeld: "tempered", hypedCombo: "hypedStamina", hypedQuick: "echoedStamina", hypedHeld: "echoedStamina" });
  // Each strike a paying attack makes becomes two. Both reserves only pay attacks, never movement or dodges.
  const HYPED_IDS = Object.freeze(["hypedStamina", "echoedStamina"]);

  const AFFLICTIONS = {
    shamblingFooting: {
      name: "Shambling Footing", resource: "footing", extend: "maxBack", priority: 105, recovers: false, immutable: true, reducesEffectiveMax: true,
      family: "control", tags: ["undead", "shambling"],
      desc: "Permanent reserved Footing carried by Minions; it cannot be added to, cleansed, reduced, or recovered. While prone, refilling all remaining unshambled Footing is enough to stand."
    },
    woundedStamina: {
      name: "Wounded Stamina", resource: "stamina", extend: "zero", priority: 55, recovers: true, punishedAction: "staminaSpend", punishment: { action: "dodge", penalty: "damage" },
      family: "damage", tags: ["physical", "breath"],
      desc: "Application only converts Stamina into Wounded buildup; spending through that afflicted Stamina later deals lethal Health damage. Avoiding Stamina spend makes it recover much faster."
    },
    bleedingHealth: {
      name: "Bleeding Health", resource: "health", extend: "currentBack", priority: 70, recovers: false,
      family: "damage", tags: ["physical", "blood"],
      desc: "Converts Health into Bleeding buildup without damaging on application; during combat, ticks consume that buildup as lethal Health damage, while quiet/rested ticks heal instead."
    },
    congealedHealth: {
      name: "Congealed Health", resource: "health", extend: "zero", priority: 50, recovers: false, reducesEffectiveMax: true,
      family: "damage", tags: ["physical", "blood"],
      desc: "Temporarily lowers effective Health max without reducing it below 1, then recovers its own points every tick."
    },
    rentHealth: {
      name: "Rent Health", resource: "health", extend: "zero", priority: 57, recovers: false, reducesEffectiveMax: true,
      family: "damage", tags: ["wyrm", "sacred-cleansable"],
      desc: "Rended life permanently reserves maximum Health until the bearer enters sacred ground (such as a Root Totem or the Life Temple)."
    },
    infectedStamina: {
      name: "Infected Stamina", resource: "stamina", extend: "zero", priority: 65, recovers: true, punishedAction: "staminaSpend", punishment: { action: "dodge", penalty: "damage" },
      family: "damage", tags: ["toxin", "infection"],
      desc: "Application only converts Stamina into Infected buildup; spending through it later deals lethal Health damage. Avoiding Stamina spend makes it recover much faster; it can also cause vomiting, adding Winded Stamina and Poisoned Health."
    },
    windedStamina: {
      name: "Winded Stamina", resource: "stamina", extend: "zero", priority: 95, recovers: true, reducesEffectiveMax: true,
      family: "control", tags: ["breath"],
      desc: "Lowers effective maximum Stamina and makes Exhausted easier to enter."
    },
    frostbittenStamina: {
      name: "Frostbitten Stamina", resource: "stamina", extend: "zero", priority: 92, recovers: true, punishedAction: "staminaSpend", punishment: { action: "dodge", penalty: "damage" },
      family: "control", tags: ["cold", "frost"],
      desc: "Cold-stiffened Stamina. Application only converts Stamina into Frostbitten buildup; spending through that frosted Stamina later deals the same amount as Footing damage."
    },
    entrancedHealth: {
      name: "Entranced Health", resource: "health", extend: "currentBack", priority: 88, recovers: false,
      family: "control", tags: ["mind", "entrancement"],
      desc: "A referential command affliction. Moving against the latest entrancer's Approach/Flee command converts buildup into Health damage; obeying or standing still clears it quickly."
    },
    bruisedHealth: {
      name: "Bruised Health", resource: "health", extend: "currentBack", priority: 60, recovers: true,
      family: "offensiveDebuff", tags: ["physical"],
      desc: "Power hits spend Bruising for two bonus damage per point, up to twice normal damage as a bonus; remaining old Bruising can add twice its value to newly applied damaging Health afflictions."
    },
    shatteredStamina: {
      name: "Shattered Stamina", resource: "stamina", extend: "zero", priority: 62, recovers: true, punishedAction: "staminaSpend", punishment: { action: "dodge", penalty: "affliction" },
      family: "damage", tags: ["physical"],
      desc: "Application only converts Stamina into Shattered buildup; spending through it later applies Bleeding Health rather than immediate Health damage. Avoiding Stamina spend makes it recover much faster."
    },
    poisonedHealth: {
      name: "Poisoned Health", resource: "health", extend: "currentBack", priority: 80, recovers: true,
      family: "offensiveDebuff", tags: ["toxin", "poison"],
      desc: "Weakens constitution. Subsequent harmful Health afflictions spend Poison at four bonus buildup per point, up to twice the normal application in extra buildup. Naturally recovers and does not directly damage resources."
    },
    poisonedStamina: {
      name: "Poisoned Stamina", resource: "stamina", extend: "currentBack", priority: 80, recovers: true,
      family: "offensiveDebuff", tags: ["toxin", "poison"],
      desc: "Weakens constitution. Subsequent harmful Stamina afflictions spend Poison at four bonus buildup per point, up to twice the normal application in extra buildup. Naturally recovers and does not directly damage resources."
    },
    poisonedFooting: {
      name: "Poisoned Footing", resource: "footing", extend: "currentBack", priority: 80, recovers: true,
      family: "offensiveDebuff", tags: ["toxin", "poison"],
      desc: "Weakens constitution. Subsequent harmful Footing afflictions spend Poison at four bonus buildup per point, up to twice the normal application in extra buildup. Naturally recovers and does not directly damage resources."
    },
    burningHealth: {
      name: "Burning Health", resource: "health", extend: "currentBack", priority: 90, recovers: false,
      family: "damage", tags: ["fire", "physical"],
      desc: "Converts Health into Burning buildup without damaging on application; ticks consume that buildup as lethal Health damage. Roll dodges cool part of it; entering water extinguishes it completely."
    },
    kindlingHealth: {
      name: "Kindling Health", resource: "health", extend: "currentBack", priority: 89, recovers: false,
      family: "damage", tags: ["fire", "kindling"],
      desc: "Slow-burning Health buildup from Living Flame. Additional Kindling can ignite the whole stack, and ordinary Burning always converts it into equivalent Burning Health."
    },
    tempered: {
      name: "Tempered", resource: null, stack: true, maxStacks: 50, priority: 38, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "hronal"],
      desc: "Stacking buff. Every attack gains +2% Attack Power (affliction buildup) per stack, up to +100%. Attacking does not use it up; each point of Footing you lose removes one stack.",
    },
    furiousStamina: {
      name: "Furious Stamina", resource: "stamina", extend: "currentBack", priority: 36, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "fury"],
      desc: "Enhanced Stamina that only Held attacks spend, worth three ordinary Stamina per point. Held attacks also gain +2% speed per point held, up to +200%.",
    },
    unshackledStamina: {
      name: "Unshackled Stamina", resource: "stamina", extend: "currentBack", priority: 37, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "ohthic", "tempo"],
      desc: "Enhanced Stamina that only Combos spend, worth three ordinary Stamina per point. Combos also gain +2% speed per point held, up to +200%.",
    },
    weightlessStamina: {
      name: "Weightless", resource: null, staminaPaced: true, stack: true, maxStacks: 100, priority: 32, recovers: true, enhanced: true,
      family: "enhanced", tags: ["enhanced", "ohthic"],
      desc: "Stacking buff. Each stack grants +2% movement and dodge speed and attack lunge distance, up to +200%. Naturally fades."
    },
    resoluteFooting: {
      name: "Resolute Footing", resource: "footing", extend: "currentBack", priority: 35, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "resolve"],
      desc: "Enhanced Footing worth three ordinary Footing per point when absorbing loss."
    },
    resoluteHealth: {
      name: "Resolute Health", resource: "health", extend: "currentBack", priority: 35, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "resolve"],
      desc: "Enhanced Health worth three ordinary Health per point when absorbing damage."
    },
    mirroredHealth: {
      name: "Mirrored Health", resource: "health", extend: "currentBack", priority: 34, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "mirror"],
      desc: "Enhanced Health generated from actual damage dealt; it absorbs incoming Health loss before ordinary Health."
    },
    windblownStamina: {
      name: "Windblown", resource: null, staminaPaced: true, stack: true, maxStacks: 100, priority: 91, recovers: true, punishedAction: "windwardMove", punishment: { action: "movement", penalty: "damage" },
      family: "control", tags: ["tothal", "wind"],
      desc: "Stacking debuff. Each application changes the world-space wind direction. Additive movement reaches 133.3% of available speed on the ground and 200% in midair at 100 stacks; direct full-speed movement against the wind stops at 50 stacks in midair or 75 on the ground; voluntary movement with the wind rapidly costs Footing (also 50% stronger in midair); any knockdown while Windblown spins the victim downwind until recovery. Tothal storms build it in gusts; fire and interiors accelerate recovery."
    },
    leadboundStamina: {
      name: "Leadbound", resource: null, staminaPaced: true, stack: true, maxStacks: 100, priority: 96, recovers: true,
      family: "control", tags: ["hronal", "earth"],
      desc: "Stacking debuff. Each stack reduces movement speed, dodge speed and lunge distance by 0.75%, up to 75%. Spending Stamina removes a stack per point; it also naturally recovers."
    },
    soulweightedHealth: {
      name: "Soulweighted Health", resource: "health", extend: "currentBack", priority: 84, recovers: true,
      family: "control", tags: ["kanthic", "soul"],
      desc: "Ordinary direct Health loss discharges up to an equal amount of Soulweight, draining that much ordinary Stamina without triggering Exhaustion."
    },
    veilmarkedHealth: {
      name: "Veilmarked Health", resource: "health", extend: "currentBack", priority: 85, recovers: true,
      family: "offensiveDebuff", tags: ["ohthic", "spirit"],
      desc: "Direct damage consumes up to an equal amount of Veilmark and that portion bypasses enhanced Health protection."
    },
    currentStamina: {
      name: "Current Stamina", resource: "stamina", extend: "currentBack", priority: 38, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "tothal"],
      desc: "A reserve only dodges may spend. Each point pays for two ordinary Stamina."
    },
    pactHealth: {
      name: "Pact Health", resource: "health", extend: "currentBack", priority: 38, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "kanthic"],
      desc: "Absorbs direct Health damage at two for one. Each point consumed adds one Soulweighted Health to its owner; the debt takes effect on subsequent hits."
    },
    guardianHealth: {
      name: "Guardian Health", resource: "health", extend: "currentBack", priority: 39, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "ohthic"],
      desc: "Absorbs damage dealt through the Health-affliction damage channel at two for one. Direct weapon damage cannot spend it."
    },
    dementedStamina: {
      name: "Demented Stamina", resource: "stamina", extend: "currentBack", priority: 32, recovers: true, punishedAction: "staminaSpend", punishment: { action: "dodge", penalty: "affliction" },
      family: "control", tags: ["fey", "illusion", "vertigo"],
      desc: "Each point of Stamina spent rotates perceived movement/facing eight degrees in a random direction, eased across the action."
    },
    panickedStamina: {
      name: "Panicked Stamina", resource: "stamina", extend: "currentBack", priority: 33, recovers: true, punishedAction: "dodge", punishment: { action: "dodge", penalty: "affliction" },
      family: "control", tags: ["fey", "illusion", "panic"],
      desc: "Spared during normal exertion. The next dodge spends all of it on top of its normal cost, gaining 35% reach per point (up to 12× travel) and potentially colliding with allies or walls."
    },
    hypedStamina: {
      name: "Hyped Stamina", resource: "stamina", extend: "currentBack", priority: 37, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "fey", "illusion", "hype"],
      desc: "Pays for combos, only when it covers the full cost or no other usable Stamina remains. Every strike lands twice at double speed; the pair deals the strike plus 2% of it per point spent."
    },
    echoedStamina: {
      name: "Echoed Stamina", resource: "stamina", extend: "currentBack", priority: 37, recovers: false, enhanced: true,
      family: "enhanced", tags: ["enhanced", "fey", "illusion", "hype"],
      desc: "Pays for quick and held attacks, only when it covers the full cost or no other usable Stamina remains. Every strike lands twice at double speed; the pair deals the strike plus 2% of it per point spent."
    }
  };

  // Stamina that only one attack type spends, three points of cost per point, and that speeds that type while held.
  const enhancedTempo = type => Object.freeze({
    resource: "stamina", conversionRate: 3, normalPriority: 5, beneficialPriority: 130, tempoMultiplier: 3,
    requiresBeneficialTransaction: true, benefitsTransaction: tx => ATTACK_TYPES[type].kinds.test(String(tx?.tempoActionKind || tx?.actionKind || "")),
  });
  // NPC and animal strikes have no slot, so either reserve doubles them.
  const hypedReserve = kinds => Object.freeze({
    resource: "stamina", conversionRate: 1, normalPriority: 10, beneficialPriority: 110, hyped: true, requiresBeneficialTransaction: true,
    benefitsTransaction: tx => kinds.test(String(tx?.actionKind || "")) && String(tx?.abilityId || "") !== "thrownWeapon", // Thrown/ranged shots use a separate projectile pipeline and cannot swing twice.
  });
  const ENHANCED_RESOURCE_DEFS = Object.freeze({
    hypedStamina: hypedReserve(/^(combatCombo|combatWeaponAttack|combatNpcMelee|combatCreatureSpecial)$/),
    echoedStamina: hypedReserve(/^(combatQuickAttack|offensiveHeldCharge|offensiveHeldFlurry|combatWeaponAttack|combatNpcMelee|combatCreatureSpecial)$/),
    furiousStamina: enhancedTempo("Held"),
    unshackledStamina: enhancedTempo("Combo"),
    resoluteFooting: Object.freeze({ resource: "footing", conversionRate: 3, normalPriority: 50 }),
    resoluteHealth: Object.freeze({ resource: "health", conversionRate: 3, normalPriority: 50 }),
    mirroredHealth: Object.freeze({ resource: "health", conversionRate: 1, normalPriority: 30 }),
    currentStamina: Object.freeze({
      resource: "stamina", conversionRate: 2, normalPriority: 5, beneficialPriority: 120,
      requiresBeneficialTransaction: true, benefitsTransaction: isDodgeTransaction,
    }),
    pactHealth: Object.freeze({
      resource: "health", conversionRate: 2, normalPriority: 5, beneficialPriority: 90,
      requiresBeneficialTransaction: true, benefitsTransaction: tx => tx?.source === "directDamage",
    }),
    guardianHealth: Object.freeze({
      resource: "health", conversionRate: 2, normalPriority: 5, beneficialPriority: 100,
      requiresBeneficialTransaction: true, benefitsTransaction: tx => tx?.source === "afflictionTick",
    }),
  });
  const enhancedByResource = Object.create(null); // Immutable definition groups used by resource transactions; never cache live amounts.
  for (const entry of Object.entries(ENHANCED_RESOURCE_DEFS)) (enhancedByResource[entry[1].resource] ||= []).push(entry);
  // Short-lived combat debuffs are deliberately separate from resource-ring
  // afflictions: they change combat math for a duration without occupying
  // Health/Stamina/Footing bar segments. Quick Attack mastery choices are the
  // first author, but the API is generic so later systems can reuse it.
  // Fine-grained severity stacks: eight new stacks equal one former stack; caps and modifier clamps preserve maximum strength.
  const TIMED_DEBUFFS = Object.freeze({
    exposed: Object.freeze({
      name: "Exposed", maxStacks: 40, maxModifier: 2,
      modifiers: Object.freeze({ incomingDamage: 1.009375 }),
      desc: "Takes more direct Health damage per stack."
    }),
    sapped: Object.freeze({
      name: "Sapped", maxStacks: 40, minModifier: 0.2,
      modifiers: Object.freeze({ staminaRegen: 0.9875 }),
      desc: "Recovers Stamina more slowly per stack."
    }),
    unsteady: Object.freeze({
      name: "Unsteady", maxStacks: 40, minModifier: 0.2,
      modifiers: Object.freeze({ footingRegen: 0.9875 }),
      desc: "Recovers Footing more slowly per stack."
    }),
    reeling: Object.freeze({
      name: "Reeling", maxStacks: 40, maxModifier: 3,
      modifiers: Object.freeze({ knockbackTaken: 1.01875 }),
      desc: "Receives more knockback per stack."
    }),
    heavy: Object.freeze({
      name: "Heavy", maxStacks: 40, minModifier: 0.25,
      modifiers: Object.freeze({ moveSpeed: 0.990625, dodgeLungeDistance: 0.990625 }),
      desc: "Moves more slowly and covers less distance with dodges and lunges per stack."
    }),
    sluggish: Object.freeze({
      name: "Sluggish", maxStacks: 40, minModifier: 0.25,
      modifiers: Object.freeze({ attackSpeed: 0.990625 }),
      desc: "Attacks more slowly per stack."
    }),
    brittle: Object.freeze({
      name: "Brittle", maxStacks: 40, maxModifier: 2.5,
      modifiers: Object.freeze({ footingDamageTaken: 1.0125 }),
      desc: "Receives more Footing damage per stack."
    }),
    taxed: Object.freeze({
      name: "Taxed", maxStacks: 40, maxModifier: 2,
      modifiers: Object.freeze({ staminaCost: 1.009375 }),
      desc: "Pays more Stamina for actions per stack."
    }),
    enfeebled: Object.freeze({
      name: "Enfeebled", maxStacks: 40, minModifier: 0.25,
      modifiers: Object.freeze({ outgoingDamage: 0.990625 }),
      desc: "Deals less direct damage per stack."
    }),
    inhibited: Object.freeze({
      name: "Inhibited", maxStacks: 40, minModifier: 0.2,
      modifiers: Object.freeze({ healingReceived: 0.9875 }),
      desc: "Receives less Health recovery per stack."
    }),
    sicced: Object.freeze({
      name: "Sicced", maxStacks: 40, maxModifier: 2,
      modifiers: Object.freeze({ companionOffenseTaken: 1.025 }),
      desc: "Marked for a companion; receives 2.5% more companion offensive power per stack, up to +100%."
    }),
    falseBearing: Object.freeze({
      name: "False Bearing", maxStacks: 40, maxModifier: 2,
      modifiers: Object.freeze({ bearingDistortion: 1.025 }),
      desc: "Steering twists 1.5 degrees per stack, up to 60 degrees. Hits at 32 stacks or more can briefly reverse steering, once per 3 seconds."
    }),
    lingering: Object.freeze({
      name: "Lingering", maxStacks: 40, minModifier: 0.5,
      modifiers: Object.freeze({ afflictionRecoveryRate: 0.9875 }),
      desc: "Harmful non-DoT afflictions naturally recover 1.25% more slowly per stack. Does not impede enhanced reserves, active cleansing or damage conversion."
    }),
    aggravated: Object.freeze({
      name: "Aggravated", maxStacks: 40, maxModifier: 2,
      modifiers: Object.freeze({ dotDepletionRate: 1.025 }),
      desc: "Existing damaging Health afflictions convert into Health loss 2.5% faster per stack. Does not create extra buildup or accelerate rested Bleeding healing."
    }),
    disoriented: Object.freeze({
      name: "Disoriented", maxStacks: 32, minModifier: 0.45,
      modifiers: Object.freeze({ moveSpeed: 0.99125, dodgeLungeDistance: 0.98625 }),
      desc: "Fey vertigo makes distances and direction feel wrong, reducing walking and evasive travel without physical injury."
    }),
    trembling: Object.freeze({
      name: "Trembling", maxStacks: 32, minModifier: 0.50,
      modifiers: Object.freeze({ attackSpeed: 0.99, dodgeLungeDistance: 0.9925 }),
      desc: "Phantom pain causes involuntary hesitation and shorter evasive movement, without real trauma."
    }),
    startled: Object.freeze({
      name: "Startled", maxStacks: 32, minModifier: 0.50, maxModifier: 1.9,
      modifiers: Object.freeze({ outgoingDamage: 0.99, staminaCost: 1.0125 }),
      desc: "Illusory fear weakens committed strikes and makes exertion feel more costly."
    }),
    potionTolerance: Object.freeze({
      name: "Potion Tolerance", unlimitedStacks: true, multiplicativeStacks: true,
      modifiers: Object.freeze({ potionEfficacy: 0.8 }),
      desc: "Every potion drunk adds a stack and refreshes a 30-second timer. Each existing stack multiplies the next potion’s effect by 80%. All stacks expire together."
    }),
    tarred: Object.freeze({
      name: "Tarred", maxStacks: 1, minModifier: 0.65,
      modifiers: Object.freeze({ moveSpeed: 0.65, dodgeLungeDistance: 0.65 }),
      desc: "Caked in tar: moves and dodges 35% shorter. Stacks with Heavy and Sticky."
    }),
    cracked: Object.freeze({
      name: "Cracked", maxStacks: 1, maxModifier: 1.25,
      modifiers: Object.freeze({ footingDamageTaken: 1.25, knockbackTaken: 1.2 }),
      desc: "Guard split open: more Footing damage and knockback. Stacks with Brittle and Reeling."
    }),
    knockdown: Object.freeze({
      name: "Knockdown", maxStacks: 1, durationStacksInstead: true,
      modifiers: Object.freeze({}),
      desc: "Drops prone in the full break-throw animation. Further applications extend time instead of stacks; Footing stays unchanged."
    })
  });

  function timedDebuffStore(entity, create = false) {
    if (!entity) return null;
    if (!entity._timedCombatDebuffs && create) entity._timedCombatDebuffs = {}; // Runtime-only timed status state read by applyDamage()/tick() and mobile diagnostics.
    return entity._timedCombatDebuffs || null;
  }

  function scaledTimedDebuffModifier(baseModifier, power = 1, stacks = 1, minModifier = 0.05, maxModifier = Infinity) {
    const base = Number(baseModifier); // Per-stack authored multiplier converted into an additive distance from neutral below.
    const scale = Math.max(0, Number.isFinite(Number(power)) ? Number(power) : 1); // Mastery/Immundanity strength scales each stack without changing the visible stack count.
    const stackCount = Math.max(0, Number.isFinite(Number(stacks)) ? Number(stacks) : 1); // Used to make same-name stacks additive rather than multiplicative.
    if (!Number.isFinite(base) || !(base > 0)) return 1;
    const unclamped = 1 + (base - 1) * scale * stackCount; // Three -10% stacks resolve to -30%, not 0.9³.
    return clamp(unclamped, Number.isFinite(Number(minModifier)) ? Number(minModifier) : 0.05, Number.isFinite(Number(maxModifier)) ? Number(maxModifier) : Infinity);
  }

  function cleanupTimedDebuffs(entity, atMs) {
    const store = timedDebuffStore(entity); // Existing runtime store; null is the steady-state path for almost every actor.
    if (!store) return null;
    if (atMs === undefined) atMs = nowMs(); // No clock read for actors without timed statuses.
    let hasLive = false; // Tracks whether the object can stay attached without allocating Object.keys/Object.entries every frame.
    for (const id in store) {
      const entry = store[id]; // Current timed status checked against the shared monotonic combat clock.
      if (!(Number(entry?.expiresAtMs) > atMs)) delete store[id];
      else hasLive = true;
    }
    if (!hasLive) {
      delete entity._timedCombatDebuffs;
      return null;
    }
    return store;
  }

  function applyTimedDebuff(entity, id, durationS, options = {}) {
    if (entity?.stableRole === 'shoulderPet') return null; // Presentation-only attachments do not own combat resources.
    const def = TIMED_DEBUFFS[id]; // Registry controls normal stack-bearing effects and duration-only knockdown.
    const duration = Math.max(0, Number(durationS) || 0); // Base seconds contributed by each application or stack-granting perk.
    if (!entity || !def || !(duration > 0)) return null;
    if (id === 'knockdown' && (!(Number(entity.health) > 0) || entity._downed)) return null;
    const incomingPower = Math.max(0, Number.isFinite(Number(options.power)) ? Number(options.power) : 1); // For knockdown, mastery power scales duration.
    const durationOnly = def.durationStacksInstead === true; // Repeated knockdown applies additional seconds, not increased severity.
    if (!(incomingPower > 0) && (durationOnly || !def.multiplicativeStacks)) return null; // Zero-power status grants must not borrow a previous application's stronger potency or refresh its duration.
    if (entity.coopOwner && window.CoopCreatures && options.mirrored !== true) { // Another co-op window runs them: it applies the effect, a copy here shows it until that window's own word arrives.
      const stacks = durationOnly ? 1 : Math.max(1, Math.floor(Number(options.stacks) || 1));
      if (!window.CoopCreatures.sendEffect(entity, 'status', { id, s: duration, c: Math.max(1, Math.floor(Number(options.stacks) || 1)), p: incomingPower, x: options.fromX, y: options.fromY, by: options.source })) return null;
      if (durationOnly || !entity.coopCopy) return { id, name: def.name, durationS: duration, remainingS: duration, power: incomingPower, stacks, maxStacks: Number(def.maxStacks) || 1, modifiers: {}, source: options.source || null };
    }
    const appliedAtMs = nowMs(); // Statuses use one monotonic runtime clock.
    cleanupTimedDebuffs(entity, appliedAtMs);
    const store = timedDebuffStore(entity, true); // Existing runtime-only status store.
    const previous = store[id]; // Captures active remaining duration or normal stacks.
    const addedStacks = Math.max(1, Math.floor(Number(options.stacks) || 1)); // Stack-granting perks count as extra duration units for knockdown.
    const maxStacks = def.unlimitedStacks ? Number.MAX_SAFE_INTEGER : Math.max(1, Math.floor(Number(def.maxStacks) || 1)); // Normal stack cap; knockdown displays just one.
    const stacks = durationOnly ? 1 : Math.min(maxStacks, Math.max(0, Number(previous?.stacks) || 0) + addedStacks);
    const power = durationOnly ? 1 : Math.max(incomingPower, Number(previous?.power) || 0); // A weaker refresh never downgrades normal debuffs.
    const modifiers = Object.fromEntries(Object.entries(def.modifiers || {}).map(([key, value]) => [
      key,
      def.multiplicativeStacks ? Math.max(Number.MIN_VALUE, value ** stacks) : scaledTimedDebuffModifier(value, power, stacks, def.minModifier, def.maxModifier),
    ])); // Every runtime consumer can read cheap materialized modifiers.
    const expiresAtMs = durationOnly
      ? Math.max(appliedAtMs, Number(previous?.expiresAtMs) || 0) + duration * addedStacks * incomingPower * 1000
      : Math.max(Number(previous?.expiresAtMs) || 0, appliedAtMs + duration * 1000); // Existing named debuffs still refresh their shared window.
    const entry = {
      id, name: def.name, appliedAtMs, expiresAtMs,
      durationS: durationOnly ? (expiresAtMs - appliedAtMs) / 1000 : Math.max(duration, Number(previous?.durationS) || 0),
      power, stacks, maxStacks, modifiers,
      source: options.source || previous?.source || null,
    };
    store[id] = entry;
    window.CompendiumDiscovery?.playerEffect?.(entity, id);
    if (id === 'knockdown' && !previous) window.HobunjiKnockdown?.enter?.(entity, options); // First application alone throws, cancels, and enters faux-ragdoll.
    return { ...entry, remainingS: Math.max(0, (expiresAtMs - appliedAtMs) / 1000) };
  }

  // A co-op copy's effects as the window that runs the creature last said: `list` is [[id, stacks, power, seconds left]].
  function mirrorTimedDebuffs(entity, list) {
    for (const [id, stacks, power, remainingS] of list) {
      if (!Object.hasOwn(TIMED_DEBUFFS, id) || id === 'knockdown') continue; // Prone is sent as a pose.
      if (entity._timedCombatDebuffs) delete entity._timedCombatDebuffs[id];
      applyTimedDebuff(entity, id, remainingS, { stacks, power, mirrored: true });
    }
  }

  // Health a hit will probably take from a creature another co-op window runs, so "damage dealt" effects work at once here.
  function estimateHealthLoss(entity, amount, opts = {}) {
    if (!(amount > 0) || !(entity?.health > 0)) return 0;
    let loss = amount * timedDebuffModifier(entity, 'incomingDamage') * exhaustionIncomingMultiplier(entity) * statModifier(entity, 'incomingHealthDamage');
    if (opts.heavy) loss += Math.min(getAffliction(entity, 'bruisedHealth'), amount) * VULNERABILITY_CONVERSION_RATE;
    for (const id in entity.afflictions) { const def = ENHANCED_RESOURCE_DEFS[id]; if (def?.resource === 'health') loss -= getAffliction(entity, id) * def.conversionRate; } // Reserves pay first.
    return round1(clamp(loss, 0, entity.health));
  }

  // Read one materialized modifier without scanning, allocating or changing state.
  // Movement prediction supplies a future offset; normal combat reads use zero.
  function sampleTimedDebuffModifier(entity, id, key, offsetS = 0) {
    const entry = entity?._timedCombatDebuffs?.[id]; // A missing named status is the hot-path fast exit.
    if (!entry || !(entry.expiresAtMs > nowMs() + Math.max(0, Number(offsetS) || 0) * 1000)) return 1;
    const value = entry.modifiers?.[key]; // The registry already capped the materialized value on application.
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  function getTimedDebuff(entity, id) {
    if (!timedDebuffStore(entity)?.[id]) return null; // HUD reads one status without allocating a full status list or reading the clock when absent.
    const atMs = nowMs(); // Use the same clock for expiry and the returned countdown.
    const entry = cleanupTimedDebuffs(entity, atMs)?.[id]; // The existing store remains the sole authority.
    return entry ? { ...entry, modifiers: { ...entry.modifiers }, remainingS: (entry.expiresAtMs - atMs) / 1000 } : null;
  }

  function getTimedDebuffs(entity) {
    const atMs = nowMs();
    cleanupTimedDebuffs(entity, atMs);
    return Object.values(timedDebuffStore(entity) || {}).map(entry => ({
      ...entry,
      modifiers: { ...(entry.modifiers || {}) },
      remainingS: Math.max(0, (Number(entry.expiresAtMs) - atMs) / 1000),
    }));
  }

  // Active resource-free stack buffs/debuffs, for status strips and diagnostics.
  function getStackEffects(entity) {
    const out = [];
    for (const id in entity?.afflictions) {
      const def = AFFLICTIONS[id];
      const stacks = def?.stack ? Math.ceil(getAffliction(entity, id)) : 0;
      if (stacks > 0) out.push({ id, name: def.name, stacks, maxStacks: def.maxStacks, buff: def.enhanced === true, desc: def.desc });
    }
    return out;
  }

  // Hyped/Echoed Stamina an attack of this actionKind could spend.
  function getHypedReserve(entity, actionKind) {
    let total = 0;
    for (const id of HYPED_IDS) if (ENHANCED_RESOURCE_DEFS[id].benefitsTransaction({ actionKind })) total += getAffliction(entity, id);
    return total;
  }

  function hasTimedDebuff(entity, id) {
    cleanupTimedDebuffs(entity);
    return !!timedDebuffStore(entity)?.[id];
  }

  function clearTimedDebuff(entity, id) {
    const store = timedDebuffStore(entity); // Respawn cleanup avoids carrying one life\'s knockdown into the next.
    if (!store || !Object.prototype.hasOwnProperty.call(store, id)) return false;
    delete store[id];
    cleanupTimedDebuffs(entity);
    return true;
  }

  function getProneAttackMultiplier(entity) {
    if (!entity?.prone) return 1;
    return entity._temporaryKnockdownProne === true ? 1.75 : 2.5; // Footing-break prone stays stronger while Footing refills.
  }

  function planarAmountMultiplier(entity, id) {
    return 1 + Math.min(100, Math.max(0, getAffliction(entity, id))) * 0.02; // Planar stack buffs cap at 3×.
  }

  function attackTempoMultiplier(entity, actionKind) {
    if (actionKind === "combatCombo") return planarAmountMultiplier(entity, "unshackledStamina");
    if (actionKind === "offensiveHeldCharge" || actionKind === "offensiveHeldFlurry") return planarAmountMultiplier(entity, "furiousStamina");
    return 1;
  }

  // Single scalar movement compositor for all resource-driven mobility effects.
  // Existing locomotion and swept collision owners apply this once to their
  // native speed/distance budgets; attack timing and forced knockback stay separate.
  function movementMultiplier(entity, mode = "walk") {
    const key = mode === "walk" ? "moveSpeed" : "dodgeLungeDistance"; // Walking versus committed dodge/lunge travel.
    const weightless = planarAmountMultiplier(entity, "weightlessStamina"); // Ohthic positive mobility.
    const leadbound = 1 - Math.min(100, Math.max(0, getAffliction(entity, "leadboundStamina"))) * 0.0075; // Hronal opposing mobility.
    return weightless * leadbound * timedStatusMultiplier(entity, key) * (window.HipGrip?.movementMultiplier(entity)??1); // Grip slowdown joins the native movement compositor.
  }

  // Directional and scalar movement effects share this owner. Callers supply
  // an authored displacement/velocity and let their original collision owner
  // resolve the composed vector; no status writes actor coordinates itself.
  const windMotionFrames = new WeakSet(); // Used to suppress an idle drift pass when a native movement path already handled wind.
  const windProneStates = new WeakMap(); // Windblown knockdowns retain their last gust until normal prone recovery.
  const windFootingRemainders = new WeakMap(); // Sub-tenth Footing costs accumulate across frames, never round up every frame.
  const windDirections = new WeakMap(); // Runtime direction; loaded afflictions receive one seeded direction on first use.
  const windDirectionEntries = new Set(); // Weak entry references let rendering skip the entire roster in calm weather.
  const stormWindExposure = new WeakMap(); // Per-actor gust phase and fractional buildup, never serialized.
  const windFireSnapshots = new WeakMap(); // One short-lived fire-source sample per active scene, shared across actors.
  const STORM_WIND = Object.freeze({ gustS: 4, lullS: .5, pointsPerS: 8, warmRecovery: 3, fireSampleMs: 150 }); // Real simulation seconds; peak storm builds 8 points/s.

  let movementClockS = 0; // Advanced once by the native world update; shared by all movement and camera samples.
  function advanceMovementClock(dt) { if (Number.isFinite(dt) && dt > 0) movementClockS += dt; }
  function movementClockSeconds() { return movementClockS; }
  function movementRotationRad(entity, sampleTime) { return Number(window.FeyIllusions?.movementRotationRad?.(entity, sampleTime)) || 0; }

  function movementIntent(entity, x, y, alreadyRotated = false, rotationBaseline, sampleTime) {
    const yaw = Number.isFinite(rotationBaseline) ? movementRotationRad(entity, sampleTime) - rotationBaseline
      : alreadyRotated ? 0 : movementRotationRad(entity, sampleTime); // Captured steering receives only subsequent changes.
    if (Math.abs(yaw) <= 1e-8) return { x, y, rotated: false };
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    return { x: x * cos - y * sin, y: x * sin + y * cos, rotated: true };
  }

  // Integrate curved steering in native distance-space; two Gaussian nodes
  // avoid assigning the frame's entire distance to its final heading.
  function composedSteering(entity, x, y, options) {
    const baseline = options.rotationBaseline;
    const applied = options.rotationApplied === true;
    const interval = Math.max(0, Number(options.rotationIntervalS) || 0);
    if ((!x && !y) || !interval || (applied && !Number.isFinite(baseline)) ||
        !window.FeyIllusions?.hasRotationEnvelope?.(entity)) return movementIntent(entity, x, y, applied, baseline);
    const start = movementClockS + Math.max(0, Number(options.rotationStartOffsetS) || 0); // Native substeps may begin later in the frame.
    const remaining = Number(options.rotationEaseRemainingS); // Invert the cubic distance curve for time samples.
    const ease = Number.isFinite(remaining) && remaining + 1e-9 >= interval && remaining > 0;
    const timeAt = q => {
      if (!ease) return start + interval * q;
      const end = Math.max(0, remaining - interval);
      return start + remaining - Math.cbrt((1 - q) * remaining ** 3 + q * end ** 3);
    };
    movementRotationRad(entity); // Cleanup against the actual clock, not future samples.
    if (!window.FeyIllusions.hasRotationEnvelope(entity)) return movementIntent(entity, x, y, applied, baseline);
    const first = movementIntent(entity, x, y, applied, baseline, timeAt(.21132486540518713));
    const second = movementIntent(entity, x, y, applied, baseline, timeAt(.7886751345948129));
    return { x: (first.x + second.x) * .5, y: (first.y + second.y) * .5, rotated: first.rotated || second.rotated };
  }

  function windblownDirection(entity, refresh = false) {
    let direction = windDirections.get(entity); // Gameplay and render gating share the same direction entry.
    if (!direction) {
      direction = { ref: typeof WeakRef === "function" ? new WeakRef(entity) : null };
      windDirections.set(entity, direction);
      if (direction.ref) windDirectionEntries.add(direction);
      refresh = true;
    }
    if (refresh) {
      const angle = (window.GameRandom?.random?.() ?? Math.random()) * Math.PI * 2;
      direction.x = Math.cos(angle);
      direction.y = Math.sin(angle);
      direction.angle = angle;
    }
    return direction;
  }

  function clearWindblownDirection(entity) {
    const direction = windDirections.get(entity);
    if (!direction) return;
    windDirectionEntries.delete(direction);
    windDirections.delete(entity);
  }

  // Expose the existing weak direction registry to presentation owners. No
  // second actor roster, and no strong references to despawned combatants.
  function forEachWindblownActor(visit) {
    for (const direction of windDirectionEntries) {
      const entity = direction.ref.deref();
      if (!entity) { windDirectionEntries.delete(direction); continue; }
      if (entity.health > 0 && hasWindblown(entity)) visit(entity);
    }
  }

  function hasOtherWindblown(area) {
    if (typeof WeakRef !== "function") return true; // Older hosts keep the original enumeration without retaining actors.
    const localPlayer = window.Combat?.deps?.player;
    let present = false; // Prune retired weak entries even when another affected actor is still visible.
    for (const direction of windDirectionEntries) {
      const entity = direction.ref.deref();
      if (!entity) { windDirectionEntries.delete(direction); continue; }
      if (entity === localPlayer || entity.health <= 0 || !hasWindblown(entity)) continue;
      const actorArea = window.ActorRegistry?.areaOf?.(entity) || entity.areaId || entity.zoneId || entity.area;
      if (!actorArea || actorArea === area) present = true;
    }
    return present;
  }

  function hasWindblown(entity) { return getAffliction(entity, "windblownStamina") > 0; }

  function windblownAmount(entity) {
    return Math.min(100, Math.max(0, getAffliction(entity, "windblownStamina"))); // One severity cap for movement and presentation.
  }

  // Read the movement compositor's actual wind, without selecting a new random
  // direction during drawing. Initialization and affliction writes own RNG.
  function sampleWindblown(entity, out) {
    const amount = windblownAmount(entity);
    if (!(amount > 0) || !entity || !out) return false;
    const direction = windDirections.get(entity);
    if (!direction) return false;
    out.x = direction.x;
    out.y = direction.y;
    out.amount = amount;
    return true;
  }

  function beginWindblownProne(entity) {
    if (!entity?.prone || !(entity.health > 0) || entity._downed || entity.somersaultRecovering) return false;
    if (windProneStates.has(entity)) return true; // Preserve the collision run-up if the movement depletion callback also reports this fall.
    const amount = windblownAmount(entity); // Only a live gust at prone entry can start a spin.
    if (!(amount > 0)) return false;
    const direction = windblownDirection(entity); // Use the existing world-space gust; initialize only if missing.
    windProneStates.set(entity, { direction, amount, travel: 0, blocked: false });
    windFootingRemainders.delete(entity);
    return true;
  }

  function isWindblownProne(entity) {
    if (!entity?.prone || !(entity.health > 0) || entity._downed || entity.somersaultRecovering || !windProneStates.has(entity)) return false;
    if (hasTimedDebuff(entity, 'knockdown')) return true; // A timed knockdown can keep a victim prone even at full Footing.
    return entity._temporaryKnockdownProne === true
      ? !(entity.footing > 0)
      : entity.footing < getProneRecoveryFootingTarget(entity);
  }

  function sampleWindblownProne(entity, out) {
    if (!out || !isWindblownProne(entity)) return false;
    const state = windProneStates.get(entity); // Last gust survives a cleanse during the knockdown.
    const direction = windDirections.get(entity) || state.direction;
    const current = windblownAmount(entity); // Remember the last live gust, including a reapplication after a cleanse.
    if (current > 0) { state.direction = direction; state.amount = current; }
    out.x = direction.x;
    out.y = direction.y;
    out.amount = current || state.amount;
    return true;
  }

  function recordWindblownProneTravel(entity, startX, startY, traveled, blocked, tile, area) {
    const state = windProneStates.get(entity); // The same lifetime as the windblown knockdown.
    if (!state || !(tile > 0)) return false;
    if (state.area !== area || state.endX !== startX || state.endY !== startY) {
      state.travel = 0; state.blocked = false; // Teleports, ledge landings and area transitions cannot bank a previous run-up.
    }
    state.area = area; state.endX = entity.x; state.endY = entity.y;
    state.travel = (state.travel || 0) + Math.max(0, Number(traveled) || 0);
    const impact = !!blocked && !state.blocked && state.travel >= tile - 1e-6;
    state.blocked = !!blocked;
    if (blocked) state.travel = 0; // Every contact resets run-up, including harmless grazes.
    return impact;
  }

  const WINDBLOWN_FOOTING_COST = .4; // Four times the previous aligned movement cost; resistance and actual travel still apply.
  const WINDBLOWN_AIR_MULTIPLIER = 1.5; // Shared tuning for airborne horizontal drift and associated assisted-travel Footing cost.

  function windAirMultiplier(entity, airborne) {
    // Explicit native solver state wins; the fallback covers player dodges and
    // committed lunges that already expose their active flight state.
    const inAir = typeof airborne === "boolean" ? airborne : !!(
      entity?._freeJump?.phase === "air" ||
      entity?._mountHop ||
      (entity === window.Combat?.deps?.player && window.Mounts?.rideState === "mounted" && window.Mounts?.rideEntity?._mountHop) ||
      (entity?.lunging && (entity.lungeHopUnits > .01 || entity.lungeDirectFlightStrength > .01)) ||
      (entity?._banditLunging && entity._banditLungeAirborne)
    );
    return inAir ? WINDBLOWN_AIR_MULTIPLIER : 1;
  }

  function composeMovement(entity, x, y, options = {}) {
    const mode = options.mode || "walk"; // Used to select the existing scalar mobility budget.
    const scalar = options.scalarApplied ? 1 : movementMultiplier(entity, mode);
    const intended = composedSteering(entity, Number(x) || 0, Number(y) || 0, options);
    const baseX = intended.x * scalar, baseY = intended.y * scalar;
    const amount = windblownAmount(entity);
    if (!amount || !entity || options.wind === false) return { x: baseX, y: baseY, footingCost: 0, wind: false, rotated: intended.rotated };
    const direction = windblownDirection(entity); // Shared world-space wind, never camera-relative.
    const suppliedReference = Number(options.reference); // An explicitly halted action has a zero budget, not an implicit replacement speed.
    const reference = Math.max(0, Number.isFinite(suppliedReference) ? suppliedReference : Math.hypot(baseX, baseY)); // In the same units as the caller's vector (velocity or displacement).
    const airMultiplier = windAirMultiplier(entity, options.airborne); // Only wind changes, never authored steering or vertical physics.
    const strength = reference * (amount * airMultiplier / 75); // Opposing full-speed movement cancels at 75 on the ground or 50 in midair; Footing cost is independent.
    const voluntary = options.voluntary === false ? 0 : Math.hypot(baseX, baseY);
    const dot = voluntary > 1e-8 ? (baseX * direction.x + baseY * direction.y) / voluntary : 0;
    const alignment = Math.max(0, Math.min(1, dot));
    const duration = Math.max(0, Number(options.dt) || 0);
    return { x: baseX + direction.x * strength, y: baseY + direction.y * strength,
      footingCost: amount * WINDBLOWN_FOOTING_COST * alignment * duration * airMultiplier, wind: true, rotated: intended.rotated, windX: direction.x, windY: direction.y, windStrength: strength }; // Actual additive displacement in caller units; zero budget must not authorize a fall.
  }

  // A mounted pair shares one physical trajectory, not two successive moves.
  // Both afflictions evaluate the same already-scaled native heading so one
  // actor's wind cannot masquerade as the other's voluntary movement.
  function composeMountedMovement(rider, carrier, x, y, options = {}) {
    const opts = { ...options, airborne: typeof options.airborne === "boolean" ? options.airborne : !!carrier?._mountHop, mode: "walk", scalarApplied: true, rotationApplied: true }; // Rider and carrier share the same airborne state.
    const riderMotion = hasWindblown(rider) ? composeMovement(rider, x, y, opts) : null;
    const carrierMotion = carrier !== rider && hasWindblown(carrier) ? composeMovement(carrier, x, y, opts) : null;
    return {
      x: (riderMotion?.x ?? x) + (carrierMotion ? carrierMotion.x - x : 0),
      y: (riderMotion?.y ?? y) + (carrierMotion ? carrierMotion.y - y : 0),
      riderMotion, carrierMotion,
    };
  }

  function commitMountedMovement(rider, carrier, motion, fraction, onDepleted) {
    if (!motion) return;
    commitMovement(rider, motion.riderMotion, fraction, onDepleted);
    if (carrier !== rider) commitMovement(carrier, motion.carrierMotion, fraction, onDepleted);
  }

  function beginMovementFrame(entity) { if (entity) windMotionFrames.delete(entity); }
  function windMovementHandled(entity) { return !!entity && windMotionFrames.has(entity); }

  function commitMovement(entity, motion, fraction = 1, onDepleted) {
    if (!entity || !motion?.wind) return;
    windMotionFrames.add(entity);
    const cost = Math.max(0, Number(motion.footingCost) || 0) * Math.max(0, Math.min(1, Number(fraction) || 0));
    if (cost > 0) recordPunishedAction(entity, "windwardMove"); // Walking with the wind is what Windblown punishes.
    if (!cost || entity.prone || !Number.isFinite(entity.footing)) return;
    // Accumulate effective cost AFTER resistance. Quantize against the next
    // enhanced pool's conversion rate, so 0.1-point updates cannot bypass a
    // 3:1 shield or round resistance away at high frame rates.
    const total = (windFootingRemainders.get(entity) || 0) + cost * footingLossMultiplier(entity);
    const spend = quantizedWindFootingCost(entity, total);
    windFootingRemainders.set(entity, Math.max(0, total - spend));
    if (spend > 0) {
      const lost = (window.ResourceSystem?.spendFooting || spendFooting)(entity, spend, "Windblown movement", { effectiveCost: true }); // Preserve recovery-delay and any later transaction observers.
      if (lost > 0) window.CombatVocalizations?.playAfflictionPunishment?.(entity, lost, "windblownStamina"); // Only committed, unabsorbed movement Footing loss can vocalize.
      if (lost > 0 && entity.footing <= 0 && !entity.prone) {
        windFootingRemainders.delete(entity); // A prior fall never lends a fractional charge to the next recovery.
        (onDepleted || window.Combat?.deps?.movementFootingDepleted)?.(entity, motion.windX, motion.windY);
        beginWindblownProne(entity); // Idempotent fallback for movement owners that enter prone outside game.js.
      }
    }
  }

  function quantizedWindFootingCost(entity, total) {
    // Only consult the enhanced priority table when an enhanced reserve is
    // actually present; ordinary Windblown movement stays allocation-free.
    const pools = getAffliction(entity, "resoluteFooting") > 0
      ? getEnhancedResources(entity, "footing", { kind: "loss", reason: "Windblown movement" }) : [];
    let remaining = total;
    for (const entry of pools) {
      const rate = entry.def.conversionRate;
      const capacity = entry.amount * rate;
      if (remaining + 1e-9 < capacity) {
        return round1(total - remaining + Math.floor((remaining + 1e-9) * 10 / rate) * rate / 10);
      }
      remaining = Math.max(0, remaining - capacity);
    }
    return round1(total - remaining + Math.floor((remaining + 1e-9) * 10) / 10);
  }

  function timedDebuffModifier(entity, key) {
    // Preserve the established game.js, NPC and diagnostics callers without
    // allowing a second formula or a second application of the resource effects.
    if (key === "moveSpeed") return movementMultiplier(entity, "walk");
    if (key === "dodgeLungeDistance") return movementMultiplier(entity, "dodge");
    return timedStatusMultiplier(entity, key);
  }

  function timedStatusMultiplier(entity, key) {
    const store = timedDebuffStore(entity); // Fast no-status path used by per-frame movement/combat loops.
    if (!store) return 1;
    const liveStore = cleanupTimedDebuffs(entity); // Expiration cleanup stays allocation-free and only scans actors that actually have timed statuses.
    if (!liveStore) return 1;
    let multiplier = 1; // Combined named-debuff multiplier returned to the shared stat choke point.
    for (const id in liveStore) {
      const entry = liveStore[id]; // Existing materialized modifier avoids rebuilding percentage math in hot loops.
      const value = Number(entry?.modifiers?.[key]); // Only the requested stat key participates in this lookup.
      if (Number.isFinite(value) && value > 0) multiplier *= value;
    }
    return multiplier;
  }

  // The natural recovery scalars are shared by base and late-installed status
  // modules; DoTs deliberately retain their original damage/tick semantics.
  const PASSIVE_RECOVERY_SCALES = Object.freeze({
    bruisedHealth: .25, corrodedHealth: .25,
    poisonedHealth: .25, poisonedStamina: .25, poisonedFooting: .25, // Constitution vulnerability fades rather than turning into damage.
    woundedStamina: .25, infectedStamina: .25,
    frostbittenStamina: .25, shatteredStamina: .25,
    windblownStamina: .25, // Shared passive recovery scale for combat Windblown, storm lulls and warmth.
    scentMarkedHealth: .25, drunkenHealth: .25,
    congealedHealth: .8, woundedHealth: .8,
    windedStamina: .8, drunkenFooting: .8,
    shamblingFooting: .8, // Immutable; it cannot naturally recover.
  });
  const getAfflictionNaturalRecoveryScale = id => PASSIVE_RECOVERY_SCALES[id] ?? 1;
  const recoveryRemainders = new WeakMap(); // Fractional tenths carried by time-based affliction removal, including damage-over-time.
  const passiveRecoveryRemainders = new WeakMap(); // Per-life fractions for passive resource regeneration, never serialized.
  function recoveryTarget(entity, key, current, gain, max) {
    let fractions = passiveRecoveryRemainders.get(entity); // Shared by Health, Stamina, black Stamina and Footing.
    if (!(current < max)) {
      if (fractions) delete fractions[key];
      return max;
    }
    if (!(gain > 0)) return current;
    if (!fractions) passiveRecoveryRemainders.set(entity, fractions = Object.create(null));
    const total = gain + (fractions[key] || 0); // Accumulate before quantizing, not once per frame.
    const whole = Math.floor(total * 10 + 1e-7) / 10;
    const result = Math.min(max, round1(current + whole));
    fractions[key] = result >= max ? 0 : Math.max(0, total - whole);
    return Math.max(current, result);
  }
  const nonlethalWildlifeDots = new WeakMap(); // Only the bleeding amount from an explicitly nonlethal wildlife hit; independent lethal buildup stays lethal.
  const dotDamageRemainders = new WeakMap(); // Already-incurred ordinary Health damage below the displayed tenth, after equipment and shield effects.
  const preciseHealthShield = value => Math.round(value * 1e9) / 1e9; // Keeps two-/three-for-one Health shield payments accurate without floating-point dust.
  function harmfulRecoveryModifier(entity, id) {
    if (!entity?._timedCombatDebuffs?.lingering) return 1; // No status lookup, clock read or definition read for the usual actor.
    const def = AFFLICTIONS[id]; // Used to keep enhanced reserves, permanent afflictions and DoTs out of Lingering.
    if (!def || def.enhanced || def.immutable || BRUISED_DOT_IDS.has(id)) return 1;
    return timedDebuffModifier(entity, "afflictionRecoveryRate");
  }

  function recoverAfflictionNaturally(entity, id, amount, mode = "recovery") {
    if (!(amount > 0) || !entity || !(getAffliction(entity, id) > 0)) return 0;
    // Modify the existing fractional clock, never the subsequent Health transaction.
    if (mode === "damage") {
      if (entity._timedCombatDebuffs?.aggravated) amount *= timedDebuffModifier(entity, "dotDepletionRate");
    } else if (mode === "recovery") amount *= harmfulRecoveryModifier(entity, id);
    let balances = recoveryRemainders.get(entity);
    if (!balances) { balances = new Map(); recoveryRemainders.set(entity, balances); }
    const total = (balances.get(id) || 0) + amount;
    const steps = Math.floor(total * 10 + 1e-7);
    if (!steps) { balances.set(id, total); return 0; }
    balances.set(id, Math.max(0, total - steps / 10));
    const actual = (window.ResourceSystem?.removeAffliction || removeAffliction)(entity, id, steps / 10);
    if (!(getAffliction(entity, id) > 0)) balances.delete(id);
    return actual;
  }
  const RECOVERING_AFFLICTIONS = Object.entries(AFFLICTIONS)
    .filter(([id, def]) => def.recovers && id !== "bleedingHealth" && id !== "congealedHealth")
    .map(([id]) => id);
  // Wounded Health is registered later by amphibious-fishing.js.
  RECOVERING_AFFLICTIONS.push('woundedHealth');

  // Baseline afflictions a creature's plain attackTag applies (see game.js's
  // CREATURE_DB attackTag field — gar-wolves 'sharp', dabinggi-hounds
  // 'poison', Uumkao'ii 'blunt' — and combat-animal-attacks.js's Pounce/
  // Guard Charge, which both read this so every one of a species'
  // interchangeable attacks, the generic bite telegraph included, afflicts
  // consistently instead of each attack guessing its own). One straight
  // affliction per tag, at roughly the strength of the player's own first
  // (unearned) upgrade pick for that same affliction (see combat-
  // progression.js's BLEED/BRUISE/POISON) — a creature has no progression
  // tree to grow into, so it just always lands at that baseline.
  const ATTACK_TAG_AFFLICTIONS = {
    sharp:  { bleedingHealth: 0.35 },
    blunt:  { bruisedHealth: 0.5 },
    poison: { poisonedHealth: 0.28 },
  };

  function afflictionBonusesForTag(tag) {
    return ATTACK_TAG_AFFLICTIONS[tag] || null;
  }

  function defaultAfflictions() {
    const out = {};
    for (const id of Object.keys(AFFLICTIONS)) out[id] = 0;
    return out;
  }

  function resourceSystemConfig() {
    const cfg = window.SCRATCHBONES_CONFIG?.game?.combat?.resourceSystem || {};
    return {
      quietSeconds: Number(cfg.quietSeconds) || 3,
      staminaRegenPerSec: Number(cfg.staminaRegenPerSec) || 14,
      healthRegenPerSec: Number(cfg.healthRegenPerSec) || 1.2,
      afflictionRecoveryPerSec: Number(cfg.afflictionRecoveryPerSec) || 3.6,
      bleedTickPerSec: Number(cfg.bleedTickPerSec) || 5,
      burnTickPerSec: Number(cfg.burnTickPerSec) || 18,
      exhaustionRegenPerSec: Number(cfg.exhaustionRegenPerSec) || 24,
      pukeChancePerSec: cfg.pukeChancePerSec ?? 0.16,
      footingMax: Math.max(100, Number(cfg.footingMax) || 100), // Minimum unmodified combatant capacity; afflictions still reduce effective Footing.
      footingRegenPerSec: Number(cfg.footingRegenPerSec) || 6,
      // Prone-only delay; standing post-hit recovery is owned by the Footing bridge.
      // Full refill still gates the normal get-up arc in game.js.
      proneRecoveryDelayS: Number(cfg.proneRecoveryDelayS) || 1,
    };
  }

  function initEntity(entity) {
    nonlethalWildlifeDots.delete(entity); // A fresh actor life must not inherit another encounter's transient buildup provenance.
    if (entity?.stableRole === 'shoulderPet') return entity; // Presentation-only attachments do not own combat resources.
    window.PlayerDowned?.clearTeamParticipation?.(entity); // Fresh/reused spawn state cannot inherit a previous life’s kill eligibility.
    recoveryRemainders.delete(entity); // Reused actors must not inherit fractional recovery or damage from a previous life.
    dotDamageRemainders.delete(entity); // Already-incurred sub-tenth damage is also life-local.
    clearCombatHistory(entity); // Reused spawn/player objects must not inherit an opportunity from the previous life.
    window.FeyIllusions?.clearRuntime?.(entity); // Reused actors must not inherit a prior life’s steering or pending Hyped payment.
    stormWindExposure.delete(entity); window.Music?.clearWindblownSource?.(entity);
    windProneStates.delete(entity);
    clearWindblownDirection(entity); windFootingRemainders.delete(entity); windMotionFrames.delete(entity); // Reused player/spawn objects cannot carry a prior member's motion runtime.
    entity.afflictions = { ...defaultAfflictions(), ...(entity.afflictions || {}) };
    if (hasWindblown(entity)) windblownDirection(entity); // Restored stacks are ready before an idle movement solver runs.
    // Old sensory-only Fey segments are not carried over into the new exertion-based afflictions.
    for (const obsolete of ["phantomWoundsHealth", "phantomBloodHealth", "phantomPainFooting", "undertowStamina", "calcifiedFooting", "hearthstoneFooting"]) delete entity.afflictions[obsolete];
    if (Object.prototype.hasOwnProperty.call(entity, "_timedCombatDebuffs")) delete entity._timedCombatDebuffs; // Timed combat statuses are runtime-only and must never survive a fresh spawn/profile initialization.
    entity.exhaustion = { active: false, blackStamina: 100, ...(entity.exhaustion || {}) };
    if (entity.exhaustion.active) entity.stamina = 0; // Normalize stale saves/spawns before any action can observe regular Stamina during Black-Stamina debt.
    if (!Number.isFinite(entity.lastAttackAttemptAt)) entity.lastAttackAttemptAt = -1e9;
    if (!Number.isFinite(entity.lastAttackReceivedAt)) entity.lastAttackReceivedAt = -1e9;
    if (Object.prototype.hasOwnProperty.call(entity, "lastStaminaSpendAt")) delete entity.lastStaminaSpendAt; // Migrates the briefly-shipped session-relative clock off saveable entity state; runtime timing now lives in punishedActionTimes.
    entity.maxFooting = Number.isFinite(entity.maxFooting) ? Math.max(100, entity.maxFooting) : resourceSystemConfig().footingMax; // Enforce base capacity only at initialization, not on current Footing or effective capacity.
    if (!Number.isFinite(entity.footing)) entity.footing = entity.maxFooting;
    // prone: full-ragdoll knockdown state entered at 0 Footing (see game.js's
    // updateMovement/performDodge and impact-ragdoll-playback.js) — immune to
    // further Footing loss (spendFooting below) until the somersault recovery
    // clears it. staggered: the shared lockout combat-core.js's
    // isStaggered/beginStagger read to block starting new staged actions.
    if (entity.prone === undefined) entity.prone = false;
    entity._temporaryKnockdownProne = false; // Spawn/profile initialization resets session-only prone-source metadata.
    entity.staggered = { active: false, direction: null, endsAt: 0, ...(entity.staggered || {}) };
    window.StatusVfx?.initialize?.(entity);
    return entity;
  }

  function getAffliction(entity, id) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    const locked = entity?._immutableAfflictions?.[id]; // Permanent afflictions stay gameplay-fixed even if outside code writes their display field.
    return Number.isFinite(locked) ? locked : (entity?.afflictions?.[id] ?? 0);
  }

  function maxAfflictionAmount(entity, def) {
    if (def?.stack) return def.maxStacks; // Stack buffs and debuffs occupy no resource bar.
    if (def?.resource === "health") return entity?.maxHealth || 0; // Health afflictions clamp against Health.
    if (def?.resource === "footing") return entity?.maxFooting || 0; // Footing afflictions clamp against Footing.
    return entity?.maxStamina || 0; // Existing non-Health afflictions default to Stamina.
  }

  function setAffliction(entity, id, amount, precise = false, refreshWindDirection = false) {
    if (entity?.stableRole === 'shoulderPet') return; // Presentation-only attachments do not own combat resources.
    const def = AFFLICTIONS[id];
    if (!def) return;
    const locked = entity?._immutableAfflictions?.[id]; // Makes ordinary add/remove/cleanse calls no-ops after an immutable amount is installed.
    if (Number.isFinite(locked)) {
      entity.afflictions ||= {};
      entity.afflictions[id] = locked;
      return;
    }
    const previousAmount = entity.afflictions[id] || 0; // Only a genuine increase can discover a status.
    const cap = maxAfflictionAmount(entity, def); // Shared authored cap for rounded and exact shield transactions.
    if (ENHANCED_RESOURCE_DEFS[id]?.resource === 'health') {
      // Preserve an existing fractional shield balance across ordinary grants/cleanses; only exact payment opts into finer decrements.
      const next = precise || amount <= 0 ? amount : previousAmount + round1(amount - previousAmount);
      entity.afflictions[id] = preciseHealthShield(clamp(next, 0, cap));
    } else entity.afflictions[id] = round1(clamp(amount, 0, cap));
    if (entity.afflictions[id]<previousAmount&&(id==='bleedingHealth'))reduceWildlifeDot(entity,id,previousAmount-entity.afflictions[id]);
    if (id === 'bleedingHealth' && (previousAmount > 0) !== (entity.afflictions[id] > 0)) window.StatusVfx?.changed?.(entity,id,entity.afflictions[id]); // Only presentation start/stop, not every bleed tick.
    if (id === "dementedStamina" && (previousAmount > 0) !== (entity.afflictions[id] > 0)) window.FeyIllusions?.onDementedChanged?.(entity, previousAmount, entity.afflictions[id]); // Record the transition only.
    if (previousAmount > 0 && entity.afflictions[id] <= 0) recoveryRemainders.get(entity)?.delete(id); // Cleanses, ignition and depletion end this affliction's fractional clock.
    if (entity.afflictions[id] > previousAmount && entity === window.Combat?.deps?.player) window.CompendiumDiscovery?.playerEffect?.(entity, id);
    if (id === "windblownStamina") {
      if (entity.afflictions[id] <= 0) { clearWindblownDirection(entity); windFootingRemainders.delete(entity); window.Music?.clearWindblownSource?.(entity); } // All depletion paths reset the same state.
      else {
        windblownDirection(entity, refreshWindDirection); // Direct grants and recovery reuse a direction; a new gust renews it even at cap.
        if (refreshWindDirection || previousAmount <= 0) {
          window.Music?.restartWindblownSource?.(entity); // Existing sources restart; newly afflicted actors acquire immediately.
          window.Music?.syncWindblownSource?.(entity); // Do not wait for a creature's next AI/resource tick (airborne and scripted actors may skip it).
        }
      }
    }
  }

  function setImmutableAffliction(entity, id, amount) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    const def = AFFLICTIONS[id]; // Only explicitly immutable definitions may use this permanent-lock path.
    if (!entity || !def?.immutable) return 0;
    const locked = round1(clamp(amount, 0, maxAfflictionAmount(entity, def)));
    entity.afflictions ||= {};
    entity._immutableAfflictions ||= {}; // Runtime lock table used by get/set/add/remove and cap enforcement.
    entity._immutableAfflictions[id] = locked;
    entity.afflictions[id] = locked;
    if (locked > 0 && entity === window.Combat?.deps?.player) window.CompendiumDiscovery?.playerEffect?.(entity, id);
    return locked;
  }

  function reassertImmutableAfflictions(entity) {
    if (!entity?._immutableAfflictions) return;
    entity.afflictions ||= {};
    for (const [id, amount] of Object.entries(entity._immutableAfflictions)) {
      const def = AFFLICTIONS[id];
      if (!def?.immutable) continue;
      const locked = round1(clamp(amount, 0, maxAfflictionAmount(entity, def)));
      entity._immutableAfflictions[id] = locked;
      entity.afflictions[id] = locked;
    }
  }

  function convertKindlingToBurning(entity, reason = "ignited") {
    const kindling = getAffliction(entity, "kindlingHealth"); // Existing Kindling amount moved one-for-one into the canonical Burning affliction.
    if (!(kindling > 0)) return 0;
    const beforeBurning = getAffliction(entity, "burningHealth");
    setAffliction(entity, "kindlingHealth", 0);
    setAffliction(entity, "burningHealth", beforeBurning + kindling);
    const converted = round1(getAffliction(entity, "burningHealth") - beforeBurning);
    if (converted > 0) window.EnchantmentSystem?.logEvent?.(`Kindling converted to Burning (${converted}, ${reason})`);
    return converted;
  }

  function quantizeCombatGrant(ledger, entity, id, amount, quantum = .1) {
    if (!ledger || !entity || !(amount > 0)) return amount;
    let residual = ledger.get(entity); // Per-recipient residuals belong only to the current paid maneuver.
    if (!residual) { residual = new Map(); ledger.set(entity, residual); }
    const total = amount + (residual.get(id) || 0);
    const grant = Math.max(0, Math.round((total + 1e-9) / quantum) * quantum);
    residual.set(id, total - grant); // Signed remainder compensates for both upward and downward rounding.
    return grant;
  }
  function addAffliction(entity, id, amount, options) {
    id = LEGACY_AFFLICTION_IDS[id] || id;
    if (entity?._away && !entity.coopOwner) return 0; // Our own player while the co-op window is hidden: nothing harms them.
    return applyAfflictionAmount(entity, id, amount, true, false, options); // Preserve the existing public three-argument contract and hit wrappers.
  }

  const VULNERABILITY_CONVERSION_RATE = 2; // Shared setup payoff: every spent point yields two bonus points, capped by the exploiting application.
  const POISON_CONVERSION_RATE = 4; // Weaker authored poison applications still beat a second ordinary affliction application.
  const POISON_BY_RESOURCE = Object.freeze({ health: "poisonedHealth", stamina: "poisonedStamina", footing: "poisonedFooting" }); // Used only on accepted harmful affliction grants.

  function spendVulnerability(entity, id, normalAmount, bonusHeadroom = Infinity, rate = VULNERABILITY_CONVERSION_RATE) {
    if (!(normalAmount > 0) || !(bonusHeadroom > 0)) return 0;
    const available = getAffliction(entity, id); // No extra work on a clean target.
    if (!(available > 0)) return 0;
    const spend = Math.floor(Math.min(available, normalAmount, bonusHeadroom / rate, normalAmount * VULNERABILITY_CONVERSION_RATE / rate) * 10 + 1e-7) / 10; // Never overspend or grant more than the target can accept.
    return round1(removeAffliction(entity, id, spend) * rate);
  }

  function consumePoisonForBuildup(entity, id, accepted, grantBonus) {
    const def = AFFLICTIONS[id]; // Permanent reservations, enhancements and poison itself cannot exploit poison.
    if (!(accepted > 0) || !def || def.enhanced || def.immutable || id === "rentHealth" || def.tags?.includes("poison") || !(entity?.health > 0)) return 0;
    const poisonId = POISON_BY_RESOURCE[def.resource]; // Match the afflicted resource, never another poison pool.
    if (!poisonId || !(getAffliction(entity, poisonId) > 0)) return 0;
    const before = getAffliction(entity, id); // Bonus is bounded by accepted buildup and free segment capacity.
    const bonus = spendVulnerability(entity, poisonId, accepted, Math.max(0, maxAfflictionAmount(entity, def) - before), POISON_CONVERSION_RATE);
    if (!(bonus > 0)) return 0;
    if (grantBonus) return grantBonus(bonus);
    setAffliction(entity, id, before + bonus);
    return round1(getAffliction(entity, id) - before);
  }

  function applyAfflictionAmount(entity, id, amount, refreshWind, alreadyScaled = false, options = null) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    if (!(amount > 0)) return 0;
    if (entity?.coopOwner && window.CoopCreatures) return window.CoopCreatures.afflict(entity, id, amount); // Another co-op window owns this creature or player.
    const family = AFFLICTIONS[id]?.family; // Used to apply Thickblood once at the central buildup path.
    const player = window.Combat?.deps?.player; // Used to restrict the player's active potion modifier to the player.
    if (!alreadyScaled) {
      if (family === "damage" && entity === player) amount *= window.AlchemySystem?.getIncomingDamageAfflictionMultiplier?.() || 1;
      if (entity === player && !AFFLICTIONS[id]?.immutable && ['damage', 'control', 'offensiveDebuff', 'defensiveDebuff'].includes(family)) amount *= statModifier(entity, 'incomingAffliction'); // Existing incoming hit modifiers.
    } // Venomous Blood magnifies harmful buildup only, never enhancements or immutable Shambling Footing.
    if (options?.roundingLedger) amount = quantizeCombatGrant(options.roundingLedger, entity, id, amount);
    if (!(amount > 0)) return 0;
    const before = getAffliction(entity, id);
    setAffliction(entity, id, before + amount, false, id === "windblownStamina" && refreshWind);
    let added = round1(getAffliction(entity, id) - before); // Base amount after resistance and quantization.
    added = round1(added + consumePoisonForBuildup(entity, id, added)); // Transfer constitution vulnerability once, without applying resistance twice.

    if (id === "burningHealth" && added > 0 && getAffliction(entity, "kindlingHealth") > 0) {
      convertKindlingToBurning(entity, "ordinary Burning applied");
    } else if (id === "kindlingHealth" && added > 0) {
      const baseChance = clamp(Number(window.EnchantmentSystem?.TUNING?.LIVING_FLAME_KINDLING_CONVERSION_CHANCE ?? .12), 0, 1);
      const weight = options?.kindlingChanceScale ?? 1; // Fractional hazards compose to the authored single-hit probability.
      const chance = weight === 1 ? baseChance : 1 - Math.pow(1 - baseChance, Math.max(0, weight));
      const receipt = options?.ignitionReceipt; // A paid multi-impact action cannot spontaneously ignite itself twice.
      if (!receipt?.ignited && chance > 0 && getAffliction(entity, "kindlingHealth") > added && window.GameRandom.random() < chance) {
        if (receipt) receipt.ignited = true;
        convertKindlingToBurning(entity, "spontaneous ignition");
      }
    }
    return added;
  }

  function removeAffliction(entity, id, amount, precise = false) {
    if (!(amount > 0)) return 0;
    if (id === 'rentHealth' && !window.HobunjiSacredGround?.contains?.(entity)) return 0; // Generic cleanses and passive recovery cannot remove a sacred-only wound.
    const before = getAffliction(entity, id);
    setAffliction(entity, id, before - amount, precise);
    const remaining = getAffliction(entity, id);
    return precise ? preciseHealthShield(before - remaining) : round1(before - remaining);
  }

  function bleedOut(entity, amount, options = {}) {
    const requested = Math.max(0, Number(amount) || 0); // Requested Bleeding Health conversion shown in Quick Attack diagnostics.
    const available = getAffliction(entity, "bleedingHealth"); // Existing buildup is the only legal source; Bleedout never invents Bleeding.
    if (entity?.coopOwner && window.CoopCreatures) {
      const sent = window.CoopCreatures.sendEffect(entity, 'bleedout', { a: requested }) ? round1(Math.min(requested, available)) : 0;
      return { requested: round1(requested), available: round1(available), consumed: sent, damage: sent, source: options.source || null };
    }
    const safe=wildlifeDotRecord(entity,'bleedingHealth'),safeBefore=safe?.amount||0,safeFloor=safe?.floor||0;
    const consumed = removeAffliction(entity, "bleedingHealth", Math.min(requested, available)); // Exact buildup removed before its normal gradual tick can resolve it.
    const damage = consumed > 0 ? applySplitWildlifeDot(entity,'bleedingHealth',consumed,safeBefore,safeFloor,false) : 0; // Realizes consumed Bleeding immediately through the same enhanced-Health-aware damage path as normal Bleeding ticks.
    return { requested: round1(requested), available: round1(available), consumed: round1(consumed), damage: round1(damage), source: options.source || null };
  }

  function afflictionHasTag(id, tag) {
    return !!tag && (AFFLICTIONS[id]?.tags || []).includes(tag);
  }

  function afflictionIdsByFamily(family) {
    return Object.keys(AFFLICTIONS).filter(id => AFFLICTIONS[id].family === family);
  }

  function afflictionIdsByTag(tag) {
    return Object.keys(AFFLICTIONS).filter(id => afflictionHasTag(id, tag));
  }

  function afflictionTotal(entity, ids) {
    return round1((ids || []).reduce((sum, id) => sum + getAffliction(entity, id), 0));
  }

  function removeAfflictions(entity, ids, amount) {
    let remaining = Math.max(0, Number(amount) || 0); // Used to cap the total cleanse across the queried group.
    let removed = 0; // Used as the caller-visible total removed.
    const ordered = [...new Set(ids || [])].filter(id => AFFLICTIONS[id]).sort((a, b) => (AFFLICTIONS[b].priority || 0) - (AFFLICTIONS[a].priority || 0)); // Used to cleanse the most urgent buildup first.
    for (const id of ordered) {
      if (!(remaining > 0)) break;
      const delta = (window.ResourceSystem?.removeAffliction || removeAffliction)(entity, id, remaining); // Honors later alcohol/resource wrappers too.
      remaining -= delta;
      removed += delta;
    }
    (window.ResourceSystem?.enforceCaps || enforceCaps)(entity);
    return round1(removed);
  }

  const afflictionTotalByFamily = (entity, family) => afflictionTotal(entity, afflictionIdsByFamily(family));
  const afflictionTotalByTag = (entity, tag) => afflictionTotal(entity, afflictionIdsByTag(tag));
  const removeAfflictionsByFamily = (entity, family, amount) => removeAfflictions(entity, afflictionIdsByFamily(family), amount);
  const removeAfflictionsByTag = (entity, tag, amount) => removeAfflictions(entity, afflictionIdsByTag(tag), amount);

  // Equipment-style stat sources (trinkets first) register one provider
  // instead of editing each max/regen formula. A provider returns a
  // multiplier for (entity, key); keys: maxHealth, maxStamina, maxFooting,
  // healthRegen, healthRegenInCombat, staminaRegen, footingRegen.
  const statModifierProviders = new Set(); // Used by getEffectiveMax/tick to compose every registered stat source multiplicatively.

  const groupedStatProviders = new Map(); // Opt-in grouping for sources whose overlapping channels add internally.
  function registerStatModifierProvider(provider, groupedProvider) {
    if (typeof provider !== "function") return () => {};
    statModifierProviders.add(provider);
    if (typeof groupedProvider === "function") groupedStatProviders.set(provider, groupedProvider);
    return () => {
      groupedStatProviders.delete(provider);
      return statModifierProviders.delete(provider);
    };
  }

  function statModifier(entity, key) {
    let mul = 1;
    for (const provider of statModifierProviders) {
      let value = 1;
      try { value = Number(provider(entity, key)); } catch (_) { value = 1; }
      if (Number.isFinite(value) && value > 0) mul *= value;
    }
    return mul;
  }

  // The incoming displacement stat is sampled only when an impulse is accepted.
  // Authored species resistance is independent of health, Footing, level and mastery.
  function getKnockbackTakenMultiplier(entity) {
    const speciesResistance = Number(entity?.def?.knockbackResistance); // Authored species definition, not a level-scaled stat.
    const speciesMul = Number.isFinite(speciesResistance) ? 1 - Math.max(0, Math.min(0.95, speciesResistance)) : 1;
    const outfitMul = window.ClothingWeavingSystem?.armorStatsForEntity?.(entity)?.knockbackTakenMul ?? 1; // Shared wearer/roster weight authority.
    return speciesMul * outfitMul * statModifier(entity, 'knockbackDistance');
  }

  // Group conditional trinket channels additively, but preserve multiplication
  // between distinct systems (clothing, spouse buffs, companion training, etc.).
  function combinedStatModifier(entity, keys, sampled) {
    let mul = 1; // Product of the independent stat sources.
    for (const provider of statModifierProviders) {
      const group = groupedStatProviders.get(provider);
      try {
        if (group) {
          const value = Number(group(entity, keys, sampled));
          if (Number.isFinite(value) && value > 0) mul *= value;
        } else {
          for (const key of keys) {
            if (key.startsWith('perk:')) continue; // Synthetic equipment-only channels are not external stat keys.
            let value = 1;
            try { value = Number(provider(entity, key)); } catch (_) {} // One unsupported channel must not hide the provider's other valid effects.
            if (Number.isFinite(value) && value > 0) mul *= value; // The launch snapshot replaces only the grouped equipment source.
          }
        }
      } catch (_) {}
    }
    return mul;
  }

  function purchasedCombatRank(id) {
    const perks = window.PerkSystem; // Rank() remains a UI/legacy effective-rank read; runtime formulas use purchased points only.
    return perks?.purchasedRank?.('combat', id) ?? perks?.rank?.('combat', id) ?? 0;
  }

  function playerStaminaCostMultiplier(entity, keys = []) {
    const purchased = 1 - Math.min(0.6, purchasedCombatRank('reduceStaminaUse') * .08);
    return purchased * combinedStatModifier(entity, ['perk:reduceStaminaUse', ...keys]); // All eligible equipment discounts and taxes add first.
  }

  function getProneRecoveryFootingTarget(entity) {
    const player = window.Combat?.deps?.player; // Player-only Poise capacity participates in the same unshambled recovery target as ordinary Footing capacity.
    const footingMul = (entity === player ? window.AlchemySystem?.getMaxFootingMultiplier?.() || 1 : 1) * statModifier(entity, "maxFooting"); // Full capacity before permanent Shambling Footing is reserved.
    const fullFootingMax = Math.max(0, (entity?.maxFooting || 0) * footingMul);
    return clamp(fullFootingMax - getAffliction(entity, "shamblingFooting"), 0, fullFootingMax); // Shambling's positive side: prone recovery only needs to refill the Footing that still exists.
  }

  function getEffectiveMax(entity, key) {
    const player = window.Combat?.deps?.player; // Used to apply maximum-resource potion/perk buffs only to their consumer.
    const isPlayer = entity === player;
    if (key === "stamina") {
      const staminaMul = (isPlayer ? (window.AlchemySystem?.getMaxStaminaMultiplier?.() || 1) * (1 + purchasedCombatRank('increaseStamina') * 0.08) : 1) * (isPlayer ? combinedStatModifier(entity, ["maxStamina", "perk:increaseStamina"]) : statModifier(entity, "maxStamina")); // Only Stamina queries need Endurance / Increase Stamina / trinkets.
      const full = (entity.maxStamina || 0) * staminaMul; // Shared capacity and clamp ceiling.
      return clamp(full - getAffliction(entity, "windedStamina"), 0, full);
    }
    if (key === "health") {
      const healthMul = (isPlayer ? 1 + purchasedCombatRank('increaseHealth') * 0.08 : 1) * (isPlayer ? combinedStatModifier(entity, ["maxHealth", "perk:increaseHealth"]) : statModifier(entity, "maxHealth")); // Only Health queries need Increase Health / trinkets.
      const fullHealthMax = Math.max(0, (entity.maxHealth || 0) * healthMul); // Used to keep capacity afflictions nonlethal without inventing Health on entities whose authored maximum is zero.
      const rentHealth = Math.max(0, getAffliction(entity, "rentHealth")); // Persistent Wyrm-witch capacity loss; cleared only by shared sacred-ground detection.
      const afflictedHealthMax = clamp(fullHealthMax - getAffliction(entity, "congealedHealth") - rentHealth, 0, fullHealthMax); // Used as the raw Congealed-Health-reduced capacity before the living-target floor.
      return fullHealthMax > 0 ? Math.max(Math.min(1, fullHealthMax), afflictedHealthMax) : 0;
    }
    if (key === "footing") return getProneRecoveryFootingTarget(entity); // Standing usable max and prone recovery target share the same permanent Shambling reservation.
    return 0;
  }

  // Resource-threshold attacks (Exhaust Cutter / Mercy Spike) should read
  // the bar the player actually sees. Affliction buildup never removes points
  // from entity.health/stamina — its ring segments sit INSIDE [0, current]
  // ("currentBack" always, "zero" whenever its amount <= current) — so it must
  // never be added on top of current, or afflicted-but-low targets read as
  // healthy. The only extra visible fill is a zero-based band that extends
  // past current (applied while the pool was already lower), so the result is
  // max(current, furthest non-cap band end). Explicit capacity reducers
  // (Winded/Congealed/Wounded Health) stay excluded and the result is capped
  // at the live effective maximum, so they can still make a target "low".
  function getDepletionEquivalentCurrent(entity, resourceKey) {
    if (!entity || (resourceKey !== "health" && resourceKey !== "stamina")) return 0;
    const authoredMax = Math.max(0, Number(resourceKey === "health" ? entity.maxHealth : entity.maxStamina) || 0); // Used by Quick Attack thresholds, which have always been authored as fractions of the normal bar.
    const rawCurrent = Math.max(0, Number(entity[resourceKey]) || 0); // Already includes any affliction-colored points that sit inside the fill.
    const api = window.ResourceSystem; // Used at call time so later wrappers (drunken bands, amphibious Wounded Health) participate instead of being bypassed.
    const effectiveMaxResolver = api?.getEffectiveMax || getEffectiveMax; // Used to preserve explicit max-reducing afflictions as real depletion for threshold attacks.
    const liveEffectiveMax = Math.max(0, Number(effectiveMaxResolver(entity, resourceKey)) || 0); // Caps any band extension below the capacity the entity can currently use.
    if (!(authoredMax > 0) || !(liveEffectiveMax > 0)) return 0;

    const defs = api?.AFFLICTIONS || AFFLICTIONS; // Used below so afflictions installed after ResourceSystem startup are included automatically.
    const getAmount = api?.getAffliction || getAffliction; // Used below so wrapped/custom affliction storage stays authoritative.
    const getBox = api?.getSegmentBox || getSegmentBox; // Used below to read the same visual resource segments the rings actually draw.
    let visibleEnd = rawCurrent; // Furthest filled point on the ring, whether normal-colored or affliction-colored.
    for (const [id, def] of Object.entries(defs)) {
      if (def?.resource !== resourceKey || def?.reducesEffectiveMax === true) continue;
      if (!(Number(getAmount(entity, id)) > 0)) continue;
      const box = getBox(entity, resourceKey, id);
      if (!box) continue;
      const left = clamp(Number(box.leftPoints) || 0, 0, authoredMax);
      const right = clamp(left + Math.max(0, Number(box.widthPoints) || 0), 0, authoredMax);
      if (right > visibleEnd) visibleEnd = right;
    }

    return round1(clamp(visibleEnd, 0, Math.min(authoredMax, liveEffectiveMax)));
  }

  function getLiveEffectiveHealthMax(entity) {
    const effectiveMaxResolver = window.ResourceSystem?.getEffectiveMax; // Used to include later-installed max-Health reducers such as Wounded Health instead of bypassing their wrapper.
    return Math.max(0, Number(typeof effectiveMaxResolver === "function"
      ? effectiveMaxResolver(entity, "health")
      : getEffectiveMax(entity, "health")) || 0);
  }

  function applyHealthRecovery(entity, amount, regenerationKeys) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    if (!(entity?.health > 0)) return 0;
    if (entity.coopOwner && window.CoopCreatures) { // Their own co-op window heals them.
      const healed = Math.min(Math.max(0, Number(amount) || 0), Math.max(0, (Number(entity.maxHealth) || 0) - entity.health));
      return healed > 0 && window.CoopCreatures.sendEffect(entity, 'heal', { a: Math.max(0, Number(amount) || 0) }) ? round1(healed) : 0;
    }
    const before = Number(entity.health) || 0; // Used to keep resource-tick recovery from resurrecting dead actors or rounding tiny living Health to zero.
    const effectiveMax = getLiveEffectiveHealthMax(entity); // Used so recovery and cap maintenance honor every installed maximum-Health reducer.
    const livingFloor = Math.min(before, effectiveMax); // Used to allow a lowered max-Health cap to reduce current Health while never reducing it further merely because recovery is rounded to tenths.
    const lowHealthThreshold = effectiveMax * 0.35; // Berserker's Bargain tests current Health before healing, preventing a potion from dodging its penalty when it crosses the threshold.
    const lowHealth = before < lowHealthThreshold; // Evaluated before the recovery transaction.
    const lowHealthHealMultiplier = regenerationKeys
      ? combinedStatModifier(entity, lowHealth ? [...regenerationKeys, 'lowHealthHealing'] : regenerationKeys)
      : (lowHealth ? statModifier(entity, 'lowHealthHealing') : 1); // Passive healing groups its applicable equipment deltas; direct healing has only the low-Health channel.
    const recoveryAmount = Math.max(0, Number(amount) || 0) * timedDebuffModifier(entity, "healingReceived") * lowHealthHealMultiplier; // Inhibited scales recovery percentage without altering Health-affliction state.
    const target = regenerationKeys ? recoveryTarget(entity, "health", before, recoveryAmount, effectiveMax) : clamp(before + recoveryAmount, 0, effectiveMax); // Used as the unrounded recovery target before the living floor is reapplied.
    entity.health = clamp(round1(target), livingFloor, effectiveMax);
    return round1(entity.health - before);
  }

  function wildlifeHealthFloor(entity, floor, upper) {
    return Number.isFinite(floor) && floor > 0 ? Math.max(0, Math.min(Number(entity.health)||0, upper, Math.ceil(floor*10-1e-7)/10)) : 0;
  }

  function wildlifeDotRecord(entity,id) { return nonlethalWildlifeDots.get(entity)?.[id]; }
  function rememberWildlifeDot(entity,id,amount,floor) {
    if (id!=='bleedingHealth' || !(amount>0) || !(floor>0)) return;
    let records=nonlethalWildlifeDots.get(entity); // No allocation on ordinary combat.
    if(!records){records={};nonlethalWildlifeDots.set(entity,records);}
    const old=records[id];
    records[id]={amount:Math.min(getAffliction(entity,id),round1((old?.amount||0)+amount)),floor:Math.max(floor,old?.floor||0)};
  }
  function reduceWildlifeDot(entity,id,removed) {
    const records=nonlethalWildlifeDots.get(entity), entry=records?.[id];
    if(!entry||!(removed>0))return;
    entry.amount=Math.max(0,round1(entry.amount-removed)); // Cleanses and ticks consume the nonlethal portion first.
    if(!entry.amount){delete records[id];if(!records.bleedingHealth)nonlethalWildlifeDots.delete(entity);}
  }
  function applySplitWildlifeDot(entity,id,amount,nonlethalBefore,floor,periodic) {
    const safe=Math.min(amount,Math.max(0,round1(nonlethalBefore-(wildlifeDotRecord(entity,id)?.amount||0))));
    const lethal=round1(amount-safe); // A separate player/faction wound must never inherit an ambient skirmish floor.
    let lost=lethal>0?applyHealthAfflictionDamage(entity,lethal,id,periodic):0;
    if(safe>0)lost+=applyHealthAfflictionDamage(entity,safe,id,false,floor);
    return round1(lost);
  }

  function applyHealthAfflictionDamage(entity, amount, cause = 'affliction', periodic = false, nonlethalFloor = 0) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    if ((window.RomanceFamily?.isProtectedFamilyChild?.(entity?.rec?.id || entity?.id) ?? window.RomanceFamily?.isBasketBaby?.(entity?.rec?.id || entity?.id))) return 0; // No bleed/poison can hurt a newborn hidden under its physical carry proxy.
    if (!(amount > 0) || !(entity?.health > 0)) return 0;
    const enhanced = resolveEnhancedResourceTransaction(entity, "health", amount * statModifier(entity, 'incomingHealthDamage'), { kind: "damage", source: "afflictionTick" }); // Glass Fang / False Courage change actual DoT Health loss without creating extra affliction buildup. // Enhanced Health absorbs DoT through the same transaction path as direct damage.
    let remaining = enhanced.ordinaryRemaining; // Actual unshielded, equipment-adjusted loss before display rounding.
    if (!(remaining > 0)) return 0;
    if (periodic) {
      const total = remaining + (dotDamageRemainders.get(entity) || 0); // Preserve fractional damage already incurred, even across different active DoTs.
      remaining = Math.max(0, round1(total + 1e-9));
      const remainder = total - remaining; // Signed residual corrects both rounding up and rounding down on the next tick.
      if (Math.abs(remainder) > 1e-8) dotDamageRemainders.set(entity, remainder);
      else dotDamageRemainders.delete(entity);
      if (!(remaining > 0)) return 0;
    }
    const before = Number(entity.health) || 0; // Used to report actual Health lost when an already-applied DoT buildup ticks.
    const effectiveMax = getLiveEffectiveHealthMax(entity); // Used only as the current upper cap; DoT damage itself remains fully lethal down to zero.
    entity.health = round1(clamp(before - remaining, wildlifeHealthFloor(entity,nonlethalFloor,effectiveMax), effectiveMax));
    // Only the transaction that actually exhausted ordinary Health owns the death visual.
    // A second DoT later in the same tick must not overwrite the first lethal cause.
    if (before > 0 && entity.health <= 0) {
      entity._lethalDamageCause = cause;
      dotDamageRemainders.delete(entity);
    }
    return round1(before - entity.health);
  }

  function enforceCaps(entity) {
    if (entity?.stableRole === 'shoulderPet') return; // Presentation-only attachments do not own combat resources.
    reassertImmutableAfflictions(entity); // Keeps permanent-affliction storage identical to its locked gameplay amount.
    if (entity.health > 0) applyHealthRecovery(entity, 0);
    else entity.health = round1(clamp(Number(entity.health) || 0, 0, getLiveEffectiveHealthMax(entity)));
    entity.stamina = entity.exhaustion.active
      ? 0
      : round1(clamp(entity.stamina, 0, getEffectiveMax(entity, "stamina"))); // While Exhausted, black Stamina is the only live stamina pool.
    entity.exhaustion.blackStamina = round1(clamp(entity.exhaustion.blackStamina, 0, 100));
    if (Number.isFinite(entity.footing)) entity.footing = round1(clamp(entity.footing, 0, getEffectiveMax(entity, "footing")));
  }

  // Floor on how far Exhausted can slow an in-flight attack's own
  // windup/strike (and the gap before the next one — see combat-flurry.js,
  // combat-combo.js, combat-charged-breaker.js's timeScale). This used to
  // bottom out at .01 (a 100x stretch): a strike already committed right as
  // black-Stamina bottomed out could balloon its own short windup/strike
  // into 10+ seconds of still playing out — releasing the hold button stops
  // *new* strikes immediately (see combat-flurry.js's onHoldEnd) but can't
  // un-stretch one already in flight, so it read as "still attacking a long
  // while after letting go." .2 keeps the intended "grinds to a crawl"
  // feel without that runaway tail.
  const EXHAUSTION_SPEED_FLOOR = 0.2;

  // Black Stamina stores remaining recovery capacity, not debt. No debt means no penalty.
  function exhaustionStatMultiplier(entity) {
    if (!entity?.exhaustion?.active || entity.exhaustion.blackStamina >= 100) return 1;
    return 0.75 * clamp(Number(entity.exhaustion.blackStamina) || 0, 0, 100) / 100;
  }

  function exhaustionIncomingMultiplier(entity) {
    return 2 - exhaustionStatMultiplier(entity); // 1 normally, 1.25–2 while Exhausted.
  }

  function getExhaustionSpeed(entity) {
    const alchemySpeed = entity === window.Combat?.deps?.player ? window.AlchemySystem?.getAttackSpeedMultiplier?.() || 1 : 1; // Central Quickness/Frenzy timing hook.
    const debuffSpeed = timedDebuffModifier(entity, "attackSpeed"); // Sluggish composes with exhaustion/alchemy instead of replacing either timing system.
    return Math.max(EXHAUSTION_SPEED_FLOOR, exhaustionStatMultiplier(entity)) * alchemySpeed * debuffSpeed; // Finite attack playback even at zero remaining Black Stamina.
  }

  // A tiny overspend (e.g. just barely tipping over your last sliver of
  // Stamina) used to produce almost no black-Stamina debt, which
  // regenerates back to 100 (see tick()'s exhaustionRegenPerSec, up to
  // 48/sec while rested) in a fraction of a second — Exhausted would clear
  // itself before the player could even perceive it, reading as "my
  // Stamina just went back to full" instead of actually entering Exhausted.
  // Flooring the debt guarantees entering Exhausted always costs a real,
  // felt recovery window regardless of how small the triggering overspend
  // was.
  const MIN_EXHAUSTION_DEBT = 20;

  function enterExhausted(entity, excessCost) {
    entity.exhaustion.active = true;
    const debt = Math.max(excessCost, MIN_EXHAUSTION_DEBT);
    entity.exhaustion.blackStamina = round1(clamp(100 - debt, 0, 100));
    entity.stamina = 0;
    window.StatusVfx?.changed?.(entity,'exhausted',99);
  }

  function clearExhaustedIfFull(entity) {
    if (!entity.exhaustion.active || entity.exhaustion.blackStamina < 100) return false;
    entity.exhaustion.active = false;
    const fractions = passiveRecoveryRemainders.get(entity); // A later debt starts with no banked recovery.
    if (fractions) delete fractions.blackStamina;
    entity.exhaustion.blackStamina = 100;
    window.StatusVfx?.changed?.(entity,'exhausted',0);
    entity.stamina = 0; // Clearing black-Stamina debt re-enables ordinary Stamina recovery from empty instead of refilling the bar.
    return true;
  }

  // Central instant-Stamina restoration path. Ordinary Stamina can only be
  // restored while not Exhausted. Effects that explicitly heal black-Stamina
  // debt pass exhaustionAmount; if that reaches 100, Exhausted clears with
  // ordinary Stamina still at exactly 0. No same-call spillover is allowed.
  function restoreStamina(entity, amount, options = {}) {
    if (!entity || entity.stableRole === 'shoulderPet') return { stamina: 0, blackStamina: 0, exhaustionCleared: false };
    const normalAmount = Math.max(0, Number(amount) || 0);
    const exhaustionAmount = Math.max(0, Number(options.exhaustionAmount) || 0);
    let restoredStamina = 0;
    let restoredBlackStamina = 0;
    let exhaustionCleared = false;

    if (entity.exhaustion?.active) {
      entity.stamina = 0;
      if (exhaustionAmount > 0) {
        const beforeBlack = clamp(Number(entity.exhaustion.blackStamina) || 0, 0, 100);
        entity.exhaustion.blackStamina = round1(clamp(beforeBlack + exhaustionAmount, 0, 100));
        restoredBlackStamina = round1(entity.exhaustion.blackStamina - beforeBlack);
        exhaustionCleared = clearExhaustedIfFull(entity);
      }
      enforceCaps(entity);
      return { stamina: 0, blackStamina: restoredBlackStamina, exhaustionCleared };
    }

    const beforeStamina = clamp(Number(entity.stamina) || 0, 0, getEffectiveMax(entity, "stamina"));
    entity.stamina = round1(clamp(beforeStamina + normalAmount, 0, getEffectiveMax(entity, "stamina")));
    restoredStamina = round1(entity.stamina - beforeStamina);
    enforceCaps(entity);
    return { stamina: restoredStamina, blackStamina: 0, exhaustionCleared: false };
  }

  // Overspending Stamina never blocks the action — the excess becomes
  // Exhausted black-stamina debt (see getExhaustionSpeed) instead. Callers
  // that still want a hard "too winded" refusal should keep checking
  // entity.stamina/maxStamina themselves before calling this; while
  // Exhausted, entity.stamina reads 0, so those checks keep working.
  function recordPunishedAction(entity, actionId) {
    if (!entity || !actionId) return;
    let times = punishedActionTimes.get(entity); // Used to retain only this runtime entity's latest punished-action clocks.
    if (!times) {
      times = new Map();
      punishedActionTimes.set(entity, times);
    }
    times.set(actionId, nowMs());
  }

  function getPunishedActionElapsedMs(entity, actionId) {
    const last = punishedActionTimes.get(entity)?.get(actionId);
    return Number.isFinite(last) ? Math.max(0, nowMs() - last) : Infinity;
  }

  function getEnhancedResources(entity, resourceKey, transaction = {}) {
    const pools = []; // Only positive reserves of the requested resource enter the priority sort.
    const definitions = enhancedByResource[resourceKey];
    if (!definitions) return pools;
    for (const [id, def] of definitions) {
      const amount = getAffliction(entity, id); // Current balance, sampled once per eligible pool.
      if (!(amount > 0)) continue;
      const benefitsTransaction = typeof def.benefitsTransaction === "function" && def.benefitsTransaction(transaction); // Same predicate controls priority and eligibility.
      const priority = benefitsTransaction ? Number(def.beneficialPriority ?? def.normalPriority) || 0 : Number(def.normalPriority) || 0;
      pools.push({ id, def, amount, priority, benefitsTransaction });
    }
    if (pools.length > 1) pools.sort((a, b) => b.priority - a.priority || b.def.conversionRate - a.def.conversionRate);
    return pools;
  }

  function resolveEnhancedResourceTransaction(entity, resourceKey, amount, transaction = {}) {
    const requested = Math.max(0, Number(amount) || 0); // Effective ordinary-resource points the transaction wants to pay/absorb.
    let remaining = requested; // Effective amount left after each enhanced pool contributes through its conversion rate.
    const consumed = []; // Detailed raw/effective contributions used by debug and offensive-Held tempo calculations.
    const tempoSnapshot = resourceKey === "stamina" ? attackTempoMultiplier(entity, transaction.tempoActionKind || transaction.actionKind) : 1; // Read before any payment mutates the reserve.

    const pools = getEnhancedResources(entity, resourceKey, transaction); // Snapshot usable reserves before any payment mutates them.
    const hypedRequired = round1(Math.max(requested, Number(transaction.hypedMinimumCost) || 0)); // Held charge supplies its full funding threshold rather than its tiny frame debit.
    const otherStamina = resourceKey === "stamina" && (!entity?.exhaustion?.active && (Number(entity?.stamina) || 0) > 0 || pools.some(pool => !pool.def.hyped && (!pool.def.requiresBeneficialTransaction || pool.benefitsTransaction))); // Only eligible reserves count as other Stamina.
    for (const entry of pools) {
      if (!(remaining > 0)) break;
      if (entry.def.requiresBeneficialTransaction && !entry.benefitsTransaction) continue; // Protects authored action-conditional enhancements until their eligible action.
      if (entry.def.hyped && (transaction.hypedDisabled === true || (otherStamina && entry.amount + 1e-8 < hypedRequired))) continue; // Never chip away at an underfunded reserve while other Stamina is available.
      const rate = Math.max(0.0001, Number(entry.def.conversionRate) || 1);
      const effectiveAvailable = entry.amount * rate;
      const effectivePaid = Math.min(remaining, effectiveAvailable);
      const exactHealthPayment = resourceKey === 'health' && (transaction.source === 'afflictionTick' || Math.abs(entry.amount - round1(entry.amount)) > 1e-8); // DoTs and direct hits against a partially spent Health shield must not bypass or overpay tiny shield debits.
      const rawConsumed = exactHealthPayment ? preciseHealthShield(effectivePaid / rate) : round1(effectivePaid / rate);
      if (!(rawConsumed > 0)) continue;
      const removed = removeAffliction(entity, entry.id, rawConsumed, exactHealthPayment);
      const actualEffectivePaid = Math.min(remaining, removed * rate);
      if (!(actualEffectivePaid > 0)) continue;
      const tempo = entry.benefitsTransaction && entry.def.tempoMultiplier ? tempoSnapshot : 1;
      consumed.push({
        id: entry.id,
        rawConsumed: removed,
        effectivePaid: round1(actualEffectivePaid),
        conversionRate: rate,
        tempoMultiplier: tempo,
        benefitsTransaction: entry.benefitsTransaction,
      });
      remaining = Math.max(0, remaining - actualEffectivePaid);


      if (entry.id === "pactHealth") {
        addAffliction(entity, "soulweightedHealth", removed); // The borrowed shield's debt is charged only when it is actually consumed.
      }
      if (tempo > 1) window.EnchantmentSystem?.logEvent?.(`${AFFLICTIONS[entry.id].name} paid ${round1(actualEffectivePaid)} Stamina and sped up ${transaction.actionKind} ×${tempo}`);
    }

    const enhancedPaid = round1(requested - remaining);
    const tempoMultiplier = tempoSnapshot;
    return {
      resourceKey,
      requested: round1(requested),
      enhancedPaid,
      ordinaryRemaining: resourceKey === 'health' && transaction.source === 'afflictionTick' ? remaining : round1(remaining),
      consumed,
      tempoMultiplier,
    };
  }

  function addEnhancedResource(entity, id, amount, options = {}) {
    id = LEGACY_AFFLICTION_IDS[id] || id;
    if (!ENHANCED_RESOURCE_DEFS[id] && id !== "tempered") return 0;
    return addAffliction(entity, id, amount, options);
  }

  function isDodgeTransaction(tx = {}) {
    const kind = String(tx.actionKind || ""); // Explicit action classifications take precedence over legacy reason labels.
    const reason = String(tx.reason || "");
    return kind === "combatDodge" || (!kind && /\bdodge\b/i.test(reason) && !/\bpassive\b/i.test(reason));
  }

  function spendStamina(entity, amount, reason = "action", transaction = {}) {
    if (!entity || entity.stableRole === 'shoulderPet') return { spent: 0, excess: 0, enhancedPaid: 0, consumed: [], tempoMultiplier: 1, panicSpent: 0 };
    entity.lastAttackAttemptAt = nowMs();
    const actionKind = String(transaction?.actionKind || ''); // Structured action kind shared by resource-specific stamina spending.
    const label = String(reason || ''); // Legacy reason labels preserve dodge detection for untyped actions.
    const dodge = isDodgeTransaction({ actionKind, reason: label }); // Legacy somersaults still qualify; passive Blink upkeep does not.
    const baseAmount = Math.max(0, Number(amount) || 0); // Pre-modifier cost used to scale the full held-charge funding threshold consistently.
    const dementedBefore = getAffliction(entity, "dementedStamina"); // A spend that clears the final affliction still triggers its direction change.
    amount = baseAmount * timedDebuffModifier(entity, "staminaCost");
    if (entity === window.Combat?.deps?.player) {
      const attacking = !dodge && (/^(combatCombo|combatQuickAttack|offensiveHeldCharge|offensiveHeldFlurry|rangedWeaponLoad|rangedWeaponFire|combatWeaponAttack)$/.test(actionKind) || (!actionKind && /attack|swing|strike|breaker|flurry|quick|jab|stab|shot|reload|heavy/i.test(label)));
      const heavy = transaction?.heavy === true || (actionKind === 'offensiveHeldCharge' && transaction?.abilityId === 'chargedBreaker') || (actionKind === 'offensiveHeldFlurry' && transaction?.abilityId === 'acceleratingFlurry');
      const keys = dodge ? ['dodgeStaminaCost'] : attacking ? (heavy ? ['attackStaminaCost', 'heavyAttackStaminaCost'] : ['attackStaminaCost']) : [];
      amount *= playerStaminaCostMultiplier(entity, keys);
      amount *= window.AlchemySystem?.getStaminaSpendMultiplier?.() || 1;
    } else if (actionKind !== 'combatNpcMelee') {
      amount *= entity?.def?.combatPerkModifiers?.staminaCost ?? 1; // Melee's definition already includes this discount; dodge/throws and other actions do not.
    }
    // Panicked Stamina is a reserved affliction, not an ordinary enhanced
    // resource. Other Stamina pays for ordinary actions first. A dodge draws
    // the ENTIRE panic reserve as an additional cost, never a substitute.
    const panicSpent = dodge ? removeAffliction(entity, "panickedStamina", getAffliction(entity, "panickedStamina")) : 0;
    let panicConsumed = panicSpent; // Non-dodge overdraw can consume panic too; retained for condition visuals.
    let leadboundRemoved = 0; // Exertion shakes Leadbound off below; retained likewise.
    let spentThrough = []; // Zero-based bands this payment crossed ({id, amount}), filled by resolveSpentAfflictions.
    const finish = result => {
      // Retain every condition this payment consumed or crossed, by id,
      // before subscribers/renderers look: the balances themselves may
      // already be zero (a fully spent Hyped reserve, a crossed band).
      const conditionAmounts = [];
      const retainCondition = (id, amount) => {
        if (!id || !(amount > 0)) return;
        const existing = conditionAmounts.find(line => line.id === id);
        if (existing) existing.amount = Math.max(existing.amount, amount);
        else conditionAmounts.push({ id, amount });
      };
      for (const line of result.consumed || []) retainCondition(line.id, line.rawConsumed);
      retainCondition("panickedStamina", panicConsumed);
      retainCondition("leadboundStamina", leadboundRemoved);
      if (dementedBefore > 0 && (result.spent > 0 || result.enhancedPaid > 0 || result.excess > 0)) {
        retainCondition("dementedStamina", dementedBefore);
      }
      for (const line of spentThrough) retainCondition(line.id, line.amount);
      const conditionIds = conditionAmounts.map(line => line.id);
      const payment = { ...result, panicSpent, dementedBefore, conditionIds, conditionAmounts }; // Shared with FeyIllusions's direction, roll and ally-impact reactions.
      if ((payment.spent>0||payment.enhancedPaid>0||payment.excess>0)&&getAffliction(entity,'woundedHealth')>0) window.StatusVfx?.trigger?.(entity,'woundedHealth');
      window.FeyIllusions?.onStaminaSpent?.(entity, payment, { ...transaction, actionKind, reason, dodge });
      if (staminaPaymentSubscribers.size) {
        const tx = { ...transaction, actionKind, reason, dodge };
        for (const fn of staminaPaymentSubscribers) {
          try { fn(entity, payment, tx); }
          catch (error) { window.__farmLog?.(`[resource-system] stamina payment subscriber failed: ${error.message}`, 'error'); }
        }
      }
      return payment;
    };
    if (!(amount > 0) && !(panicSpent > 0)) return finish({ spent: 0, excess: 0, enhancedPaid: 0, consumed: [], tempoMultiplier: 1 });
    recordPunishedAction(entity, "staminaSpend");
    if (dodge) recordPunishedAction(entity, "dodge");
    const hypedMinimumCost = baseAmount > 0 ? Math.max(0, Number(transaction.hypedMinimumCost) || 0) * amount / baseAmount : 0; // Same effective discounts/taxes as the actual debit.
    const enhanced = resolveEnhancedResourceTransaction(entity, "stamina", amount, { ...transaction, hypedMinimumCost, reason });
    const ordinaryCost = enhanced.ordinaryRemaining + panicSpent; // Enhanced points do not cover the panic surcharge.
    if (entity.exhaustion.active) {
      entity.stamina = 0;
      entity.exhaustion.blackStamina = round1(clamp(entity.exhaustion.blackStamina - ordinaryCost, 0, 100));
      return finish({ spent: 0, excess: ordinaryCost, enhancedPaid: enhanced.enhancedPaid, consumed: enhanced.consumed, tempoMultiplier: enhanced.tempoMultiplier });
    }
    const before = entity.stamina;
    const after = clamp(before - ordinaryCost, 0, entity.maxStamina || 0);
    const normalSpent = round1(before - after);
    const excess = round1(ordinaryCost - normalSpent);
    // Unlike the dodge surcharge, ordinary exertion spends the unpanicked
    // remainder first. Only an overdraw past that remainder consumes panic.
    if (!dodge && normalSpent > 0) {
      const panicReserved = Math.min(before, getAffliction(entity, "panickedStamina")); // Anchored to current Stamina until actual expenditure crosses its segment.
      const consumedPanic = Math.max(0, normalSpent - Math.max(0, before - panicReserved)); // Remaining portion after non-panic Stamina paid.
      if (consumedPanic > 0) panicConsumed += removeAffliction(entity, "panickedStamina", consumedPanic);
    }
    if (normalSpent > 0) leadboundRemoved = removeAffliction(entity, "leadboundStamina", normalSpent); // Exertion shakes Leadbound off, one stack per ordinary point spent.
    entity.stamina = after;
    if (normalSpent > 0) spentThrough = resolveSpentAfflictions(entity, after, before);
    if (excess > 0) enterExhausted(entity, excess, reason);
    enforceCaps(entity);
    return finish({ spent: normalSpent, excess, enhancedPaid: enhanced.enhancedPaid, consumed: enhanced.consumed, tempoMultiplier: enhanced.tempoMultiplier });
  }

  // Balance loss from being hit (see game.js's damagePlayer/damageCreature,
  // which call this right after applying knockback and before starting the
  // stagger via combat-core.js's beginStagger). Unlike spendStamina there's
  // no black-debt overspend branch — Footing simply floors at 0, and hitting
  // 0 is what the caller uses as its signal to enter prone (see initEntity's
  // comment) rather than anything tracked in here. A prone entity is immune
  // to further loss until it recovers, per the feature's own rule.
  function footingLossMultiplier(entity) {
    const isPlayer = entity === window.Combat?.deps?.player;
    const resistance = isPlayer ? 1 - Math.min(0.6, purchasedCombatRank('increaseFootingResistance') * 0.08) : (entity?.def?.combatPerkModifiers?.footingResistance ?? 1); // Purchased perk or the enemy's own profile is a separate source.
    const gear = isPlayer ? combinedStatModifier(entity, ['incomingFootingDamage', 'perk:increaseFootingResistance']) : statModifier(entity, 'incomingFootingDamage');
    return timedDebuffModifier(entity, "footingDamageTaken") * gear * resistance;
  }

  function spendFooting(entity, amount, reason = "hit", options = {}) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    if ((window.RomanceFamily?.isProtectedFamilyChild?.(entity?.rec?.id || entity?.id) ?? window.RomanceFamily?.isBasketBaby?.(entity?.rec?.id || entity?.id))) return 0; // Newborns do not enter prone/footing damage from combat.
    if (entity.prone || (entity._away && !entity.coopOwner)) return 0;
    if (entity.coopOwner && window.CoopCreatures) return amount > 0 && window.CoopCreatures.sendEffect(entity, 'footing', { a: amount, why: reason }) ? round1(amount) : 0; // Taken in the co-op window that runs them.
    if (!(amount > 0) || !Number.isFinite(entity.footing)) return 0;
    if (!options.effectiveCost) {
      amount *= footingLossMultiplier(entity); // Wind's accumulator already contains the mitigated cost; never apply resistance twice.
      if (reason === 'hit' || /impact|collision/i.test(reason)) amount *= exhaustionIncomingMultiplier(entity);
    }
    if (options.roundingLedger) amount = quantizeCombatGrant(options.roundingLedger, entity, 'footing:livingGust', amount);
    if (!(amount > 0)) return 0;
    const enhanced = resolveEnhancedResourceTransaction(entity, "footing", amount, { kind: "loss", reason }); // Resolute Footing absorbs at its authored 3:1 effective value.
    const ordinaryLoss = enhanced.ordinaryRemaining;
    const before = entity.footing;
    entity.footing = round1(clamp(before - ordinaryLoss, 0, getEffectiveMax(entity, "footing")));
    const lost = round1(before - entity.footing);
    if (lost > 0) removeAffliction(entity, "tempered", lost); // Being knocked off balance is what wears Tempered off.
    return lost;
  }

  // Spending through the [0, afflictionAmount] band of a zero-based stamina
  // affliction triggers that affliction's on-spend effect (see AFFLICTIONS
  // docs above) proportional to how much of the band the spend crossed.
  function resolveSpentAfflictions(entity, spendEnd, spendStart) {
    const woundedOverlap = consumeZeroBasedSpend(entity, "woundedStamina", spendEnd, spendStart);
    const woundedLoss = woundedOverlap > 0 ? applyDamage(entity, woundedOverlap, { reason: "spent Wounded Stamina", source: "afflictionTick", actionPunishment: true }) : 0; // Actual Health damage after protection.
    if (woundedLoss > 0) window.StatusVfx?.trigger?.(entity,'woundedStamina');

    const infectedOverlap = consumeZeroBasedSpend(entity, "infectedStamina", spendEnd, spendStart);
    const infectedLoss = infectedOverlap > 0 ? applyDamage(entity, infectedOverlap, { reason: "spent Infected Stamina", source: "afflictionTick", actionPunishment: true }) : 0; // Actual Health damage after protection.
    if (infectedLoss > 0) window.StatusVfx?.trigger?.(entity,'infectedStamina');

    const shatteredOverlap = consumeZeroBasedSpend(entity, "shatteredStamina", spendEnd, spendStart);
    const bleedingAdded = shatteredOverlap > 0 ? addAffliction(entity, "bleedingHealth", shatteredOverlap * 1.6) : 0; // Actual new Bleeding, excluding already capped buildup.
    if (bleedingAdded > 0) window.StatusVfx?.trigger?.(entity,'shatteredStamina');

    const frostbittenOverlap = consumeZeroBasedSpend(entity, "frostbittenStamina", spendEnd, spendStart); // Frostbitten Stamina converts only the spent overlap into equal Footing damage.
    const footingLost = frostbittenOverlap > 0 ? spendFooting(entity, frostbittenOverlap, "spent Frostbitten Stamina") : 0; // Actual unabsorbed Footing damage.
    if (footingLost > 0) window.StatusVfx?.trigger?.(entity,'frostbittenStamina');
    const punishedAmount = Math.max(0, woundedLoss) + Math.max(0, infectedLoss) + Math.max(0, bleedingAdded) + Math.max(0, footingLost); // One cry per expenditure even when several afflicted bands overlap.
    if (punishedAmount > 0) window.CombatVocalizations?.playAfflictionPunishment?.(entity, punishedAmount, 'staminaSpend');
    // Crossed bands with exact overlap amounts, retained on the payment
    // for condition visuals: after this call the bands are smaller or
    // gone, so presence alone cannot reconstruct the paid proportion.
    const crossed = [];
    if (woundedOverlap > 0) crossed.push({ id: "woundedStamina", amount: woundedOverlap });
    if (infectedOverlap > 0) crossed.push({ id: "infectedStamina", amount: infectedOverlap });
    if (shatteredOverlap > 0) crossed.push({ id: "shatteredStamina", amount: shatteredOverlap });
    if (frostbittenOverlap > 0) crossed.push({ id: "frostbittenStamina", amount: frostbittenOverlap });
    return crossed;
  }

  function consumeZeroBasedSpend(entity, id, spendEnd, spendStart) {
    const amount = getAffliction(entity, id);
    const overlap = getRangeOverlap(spendEnd, spendStart, 0, amount);
    if (overlap <= 0) return 0;
    removeAffliction(entity, id, overlap);
    return round1(overlap);
  }

  function getRangeOverlap(aStart, aEnd, bStart, bEnd) {
    const left = Math.max(aStart, bStart);
    const right = Math.min(aEnd, bEnd);
    return round1(Math.max(0, right - left));
  }

  // Replaces a raw `entity.health -= amount`. opts.heavy consumes any
  // existing Bruised Health for bonus damage first, mirroring the demo's
  // Heavy Attack rule. opts.tag ('sharp'|'blunt'|'poison') no longer applies
  // any affliction on its own — every attack starts affliction-free; what it
  // actually inflicts comes entirely from opts.afflictionBonuses, a map of
  // {afflictionId: multiplier} the caller builds from its own chosen
  // upgrades (see combat-progression.js's getEffects()). tag is kept only
  // for the heavy-consumption rule above and any caller-side flavor (hit
  // SFX, UI labels) — it no longer implies any specific affliction. Returns
  // the actual Health lost.
  function attackPowerForAttack(opts = {}) {
    const raw = Number(opts.attackPower ?? opts.attacker?.def?.attackPower ?? opts.attacker?.def?.weaponShapeStats?.attackPower ?? (opts.attacker === window.Combat?.deps?.player ? window.WeaponShapeStats?.current?.()?.attackPower : null) ?? DEFAULT_ATTACK_POWER); // Player shape, NPC shape, or ranged weapon declares offensive status strength.
    const basePower = Number.isFinite(raw) ? Math.max(0, Math.min(500, raw)) : DEFAULT_ATTACK_POWER; // Retain the authored base limit, then apply the enhanced reserve.
    return basePower * (1 + Math.min(50, Math.max(0, getAffliction(opts.attacker, "tempered"))) * 0.02); // Tempered: buildup only, never direct Health or Footing damage.
  }

  // Both the core damage path and the Drunken Health compatibility adapter use this single owner.
  function resolvePlanarHealthTransaction(entity, amount, opts = {}) {
    const damage = Math.max(0, Number(amount) || 0); // Damage remaining after ordinary attack modifiers / Drunken Health conversion.
    const direct = opts.source !== "afflictionTick"; // Wounded/Infected expenditure is affliction damage, not a weapon strike.
    const soulweightBefore = direct ? getAffliction(entity, "soulweightedHealth") : 0; // Snapshot old debt before Pact consumption adds new debt.
    const bypass = direct ? removeAffliction(entity, "veilmarkedHealth", Math.min(damage, Math.max(0, entity.health), getAffliction(entity, "veilmarkedHealth"))) : 0;
    const enhanced = resolveEnhancedResourceTransaction(entity, "health", Math.max(0, damage - bypass), {
      kind: "damage", source: direct ? "directDamage" : "afflictionTick", reason: opts.reason || "damage",
    });
    return { ordinaryRemaining: round1(enhanced.ordinaryRemaining + bypass), soulweightBefore, enhancedPaid: enhanced.enhancedPaid };
  }

  function settleSoulweight(entity, lost, transaction) {
    const oldDebt = transaction?.soulweightBefore || 0; // Only the debt present before the hit may discharge.
    if (!(lost > 0 && oldDebt > 0 && !entity.exhaustion?.active && entity.stamina > 0)) return;
    const drained = removeAffliction(entity, "soulweightedHealth", Math.min(lost, oldDebt, entity.stamina));
    entity.stamina = round1(Math.max(0, entity.stamina - drained)); // A drain, not a paid action: no action triggers or Black-Stamina debt.
  }

  function showAttackEffect(entity, id, amount, opts = {}) {
    if (!opts.attacker || opts.environmentalImpact || !(amount > 0)) return;
    const popup = window.WorldPopupText; // Reuses authored damage animation and ownership filter.
    popup?.showCombatEffect?.(entity, id, amount, popup.isLocalCombatSource?.(opts.attacker));
  }

  // Only buildup that actually ticks into lethal Health damage is eligible.
  const BRUISED_DOT_IDS = new Set(["bleedingHealth", "burningHealth", "kindlingHealth"]); // Shared damaging Health classification for Bruising conversion and Lingering exclusion.

  function recordBruisedDotBuildup(entity, id, added, beforeFire, buildup) {
    if (!BRUISED_DOT_IDS.has(id) || !(added > 0)) return;
    // Burning can ignite old Kindling; only count new buildup from this hit.
    if (beforeFire !== null) {
      const kindling = getAffliction(entity, "kindlingHealth");
      const burning = getAffliction(entity, "burningHealth");
      added = Math.max(0, Math.min(added, round1(kindling + burning - beforeFire)));
      if (kindling === 0) {
        const earlierKindling = buildup.get("kindlingHealth") || 0;
        if (earlierKindling > 0) {
          buildup.delete("kindlingHealth");
          buildup.set("burningHealth", round1((buildup.get("burningHealth") || 0) + earlierKindling));
        }
        id = "burningHealth";
      }
    }
    if (added > 0) buildup.set(id, round1((buildup.get(id) || 0) + added));
  }

  function convertBruisedDotBuildup(entity, availableBruising, buildup, opts) {
    if (!(entity?.health > 0) || !buildup?.size) return 0;
    // Allocate in tenths, matching ResourceSystem storage, to conserve buildup.
    const entries = [...buildup].filter(([id]) => BRUISED_DOT_IDS.has(id)).map(([id, amount]) => {
      const weight = Math.max(0, Math.round(amount * 10)); // Actual accepted buildup determines the ratio.
      const capacity = Math.max(0, Math.floor((maxAfflictionAmount(entity, AFFLICTIONS[id]) - getAffliction(entity, id)) * 10 / VULNERABILITY_CONVERSION_RATE + 1e-7)); // Available DoT space measured in spendable Bruising tenths.
      return { id, weight, cap: Math.min(weight, capacity), units: 0, remainder: 0 };
    }).filter(entry => entry.cap > 0);
    let remaining = Math.min(
      Math.max(0, Math.round(Math.min(availableBruising, getAffliction(entity, "bruisedHealth")) * 10)),
      entries.reduce((sum, entry) => sum + entry.cap, 0)
    ); // Pre-hit Bruising budget, limited by accepted DoT capacity.
    let active = entries;
    while (remaining > 0 && active.length) {
      const totalWeight = active.reduce((sum, entry) => sum + entry.weight, 0);
      const saturated = active.filter(entry => remaining * entry.weight / totalWeight >= entry.cap);
      if (saturated.length) {
        for (const entry of saturated) { entry.units = entry.cap; remaining -= entry.cap; }
        active = active.filter(entry => !saturated.includes(entry));
        continue;
      }
      const budget = remaining;
      for (const entry of active) {
        const ideal = budget * entry.weight / totalWeight;
        entry.units = Math.floor(ideal);
        entry.remainder = ideal - entry.units;
        remaining -= entry.units;
      }
      // Largest remainder and stable ID tie break make input order irrelevant.
      active.sort((a, b) => b.remainder - a.remainder || a.id.localeCompare(b.id));
      for (const entry of active) {
        if (remaining <= 0) break;
        if (entry.units < entry.cap) { entry.units++; remaining--; }
      }
      break;
    }
    let converted = 0;
    for (const { id, units } of entries) {
      if (!units) continue;
      const before = getAffliction(entity, id);
      // Transfer existing accepted buildup, not another incoming attack.
      // Do not apply resistance, exhaustion, or ignition RNG a second time.
      setAffliction(entity, id, before + units / 10 * VULNERABILITY_CONVERSION_RATE);
      const added = round1(getAffliction(entity, id) - before);
      if (!(added > 0)) continue;
      removeAffliction(entity, "bruisedHealth", units / 10);
      converted = round1(converted + added);
      window.PlayerDowned?.recordDamageContribution?.(entity, opts, added);
      showAttackEffect(entity, id, added, opts);
    }
    return converted;
  }

  function addAttackAffliction(entity, id, amount, opts) {
    const vulnerability = AFFLICTIONS[id]?.family === 'enhanced' || AFFLICTIONS[id]?.immutable ? 1 : exhaustionIncomingMultiplier(entity); // Beneficial and immutable reserves are not incoming harmful buildup.
    const buildup = opts?.bruisedDotBuildup; // Per-hit collector supplied only when old Bruising remains after direct consumption.
    const beforeFire = buildup && (id === 'kindlingHealth' || id === 'burningHealth') ? getAffliction(entity, 'kindlingHealth') + getAffliction(entity, 'burningHealth') : null; // Exclude preexisting fire from new buildup.
    const gripVulnerability=AFFLICTIONS[id]?.family==='enhanced'||AFFLICTIONS[id]?.immutable?1:(window.HipGrip?.incomingMultiplier(entity,opts)??1);
    const added = window.ResourceSystem.addAffliction(entity, id, amount * vulnerability * gripVulnerability, opts?.roundingLedger ? opts : undefined); // Incoming hit buildup only; do not amplify self-inflicted or beneficial resource grants.
    if(opts?.wildlifeSkirmishFloor>0)rememberWildlifeDot(entity,id,added,opts.wildlifeSkirmishFloor);
    if (buildup) recordBruisedDotBuildup(entity, id, added, beforeFire, buildup);
    if (AFFLICTIONS[id]?.family && AFFLICTIONS[id].family !== 'enhanced') recordCombatImpact(entity, opts, added); // Initial harmful buildup only; DoT ticks use other APIs.
    if (added > 0 && (AFFLICTIONS[id]?.family === 'damage' || AFFLICTIONS[id]?.tags?.includes('poison') || id === 'entrancedHealth' || id === 'bruisedHealth' || id === 'frostbittenStamina')) {
      window.PlayerDowned?.recordDamageContribution?.(entity, opts, added); // Damaging buildup and constitution setup both count as participation; later exploitation need not guess who helped.
    }
    showAttackEffect(entity, id, added, opts);
    return added;
  }

  const AFFLICTION_FAMILY_PERK = Object.freeze({ damage: 'empowerDamageEffects', control: 'empowerControlEffects', offensiveDebuff: 'empowerOffensiveDebuffs', defensiveDebuff: 'empowerDefensiveDebuffs' }); // Shared by normal hits, contact mastery and Gear.
  function attackAfflictionMultiplier(family, opts = {}, entity) {
    const perkId = AFFLICTION_FAMILY_PERK[family];
    const player = window.Combat?.deps?.player;
    const playerSource = opts.attacker ? opts.attacker === player : !Object.hasOwn(opts, 'attacker') && entity !== player;
    const rank = perkId ? (playerSource ? purchasedCombatRank(perkId) : opts.attacker?.def?.combatPerks?.[perkId] || 0) : 0;
    let multiplier = 1 + rank * 0.12;
    if (playerSource && opts.unscaledWeaponAfflictions) {
      // Contact bonuses bypass the weapon damage adapter, so apply the complete group here.
      multiplier *= combinedStatModifier(player, perkId ? ['outgoingAffliction', 'perk:' + perkId] : ['outgoingAffliction']);
    } else if (perkId && playerSource) {
      const direct = Number(opts.trinketAfflictionMultiplier); // The weapon adapter already applied the direct channel.
      const hasDirect = Number.isFinite(direct) && direct > 0;
      const keys = hasDirect ? ['outgoingAffliction', 'perk:' + perkId] : ['perk:' + perkId];
      const gear = window.TrinketSystem?.combinedStatMultiplier?.(player, keys, hasDirect ? { outgoingAffliction: direct } : undefined) ?? 1;
      multiplier *= gear / (hasDirect ? direct : 1);
    }
    return multiplier;
  }

  function applyAttackAfflictions(entity, opts = {}) {
    if (entity?.stableRole === 'shoulderPet') return; // Presentation-only attachments do not own combat resources.
    if (opts.afflictionBonuses) {
      const buildupAttackPower = attackPowerForAttack(opts); // One shared attack-power basis for all live hit adapters.
      for (const [id, mul] of Object.entries(opts.afflictionBonuses)) {
        const definition = AFFLICTIONS[id]; // Ranged weapon archetypes may register a 40× buildup alias for B'shuakauitl darts.
        if (!definition || !(mul > 0)) continue;
        const actualId = definition.rangedAliasFor && AFFLICTIONS[definition.rangedAliasFor] ? definition.rangedAliasFor : id; // Never store an internal alias as a separate, unspendable status.
        const aliasScale = actualId !== id ? Math.max(1, Number(definition.rangedScale) || 1) : 1; // Converts authored alias into the real affliction exactly once.
        const familyMul = attackAfflictionMultiplier(AFFLICTIONS[actualId].family, opts, entity);
        addAttackAffliction(entity, actualId, buildupAttackPower * mul * aliasScale * familyMul, opts); // Status buildup follows Attack Power, not the dart/club's Health damage.
      }
    }
  }

  // Runtime-only attribution; no saved actor references, timers or per-frame scans.
  const recentCombatImpacts = new WeakMap(); // Two distinct sources are enough for Cross Strike even after a self-authored follow-up.
  const impactTimesBySource = new WeakMap(); // Retaliator queries any recent source without scanning combatants.
  const directImpactSources = new WeakMap(); // Physical carrier-hit triggers use the source of this exact impact, not older affliction history.
  function periodicImpact(opts = {}) {
    return opts.source === 'afflictionTick' || opts.attachTick === true || opts.environmentalImpact === true;
  }
  function responsibleActor(opts = {}) {
    if (Object.hasOwn(opts, 'responsibleActor')) return opts.responsibleActor;
    if (Object.hasOwn(opts, 'attacker')) return opts.attacker;
    if (opts.killCreditLegacyAttack === true) return window.Combat?.deps?.player || null;
    return !opts.environmental && !periodicImpact(opts) ? activeStrike?.actor || null : null;
  }
  function sameCombatActor(a, b) {
    return a === b || !!(a && b && a.id != null && b.id != null && a.id === b.id);
  }
  const lastAttackOutcome = new WeakMap(); // Latest completed tracked strike per actor.
  const lifeVersions = new WeakMap(); // Pending attacks cannot publish outcomes into a reused actor's new life.
  function clearCombatHistory(entity) {
    passiveRecoveryRemainders.delete(entity); // Respawn also resets accumulated passive recovery.
    recentCombatImpacts.delete(entity);
    impactTimesBySource.delete(entity);
    directImpactSources.delete(entity);
    lastAttackOutcome.delete(entity);
    window.KnockbackCollisionImpact?.clearRecentObstacleImpact?.(entity); // A respawned actor cannot inherit Crushing Corner from its previous life.
    lifeVersions.set(entity, (lifeVersions.get(entity) || 0) + 1);
  }
  let activeStrike = null; // Synchronous damage callbacks report contact without scanning actors.
  function noteStrikeContact(actor = null) {
    if (activeStrike && (!actor || sameCombatActor(actor, activeStrike.actor))) activeStrike.contact = true;
  }
  function noteStrikeTarget(target, strike = activeStrike) {
    if (!strike || strike.finished || !target || typeof target !== 'object' || sameCombatActor(strike.actor, target)) return;
    const targets = strike.targets ||= new Map(); // Allocate only when the strike has a real target.
    if (!targets.has(target)) targets.set(target, lifeVersions.get(target) || 0); // Only explicitly aimed-at/evading actors, never unrelated bystanders.
  }
  function createAttackOutcome(actor, target = null) {
    if (!actor || typeof actor !== 'object') return null;
    const strike = { actor, contact: false, finished: false, life: lifeVersions.get(actor) || 0 }; // One record per committed attack or volley.
    noteStrikeTarget(target, strike);
    return strike;
  }
  function withAttackOutcome(strike, callback) {
    if (!strike || strike.finished) return callback();
    const previous = activeStrike; // Nested counterattacks restore the enclosing attack context.
    activeStrike = strike;
    try { return callback(); }
    finally { activeStrike = previous; }
  }
  function finishAttackOutcome(strike, cancelled = false) {
    if (!strike || strike.finished) return;
    strike.finished = true;
    if (cancelled || strike.life !== (lifeVersions.get(strike.actor) || 0)) return;
    lastAttackOutcome.set(strike.actor, { missed: !strike.contact, at: performance.now() }); // Same completed outcome as Opportunist Strike.
    if (!strike.contact) {
      try { window.WorldPopupText?.showMissCallout?.(strike.actor); } catch (_) { /* Cosmetic only. */ }
      if (strike.targets) for (const [target, life] of strike.targets) {
        if (life !== (lifeVersions.get(target) || 0) || target.health <= 0 || target._downed
            || (target.areaId && strike.actor.areaId && target.areaId !== strike.actor.areaId)) continue;
        try { window.WorldPopupText?.showEvadeCallout?.(target); } catch (_) { /* Cosmetic only. */ }
      }
    }
  }
  function resolveTrackedStrike(actor, callback, cancelled = null, target = null) {
    const strike = createAttackOutcome(actor, target);
    const result = withAttackOutcome(strike, callback);
    finishAttackOutcome(strike, !!cancelled?.() && !strike?.contact);
    return result;
  }
  function hasRecentAttackMiss(actor, windowMs = 1500, at = performance.now()) {
    const outcome = actor && lastAttackOutcome.get(actor);
    return !!outcome?.missed && outcome.at <= at && at - outcome.at <= windowMs;
  }
  function recordCombatImpact(entity, opts = {}, amount = 0, at = performance.now()) {
    if (periodicImpact(opts)) return; // Initial application only, not attachment ticks or environmental rebounds.
    const actor = responsibleActor(opts); // Environmental reward ownership is intentionally not a fallback.
    if (!(amount > 0) || !entity || !actor || sameCombatActor(actor, entity) || !Number.isFinite(at)) return;
    noteStrikeContact(actor);
    const entry = { actor, at, source: opts.damageSource || opts.reason || opts.tag || 'attack' }; // Accepted incoming impact, not periodic damage.
    let bySource = impactTimesBySource.get(entity); // Weak keys avoid retaining departed combatants.
    if (!bySource) { bySource = new WeakMap(); impactTimesBySource.set(entity, bySource); }
    if (typeof actor === 'object') bySource.set(actor, at);
    const previous = recentCombatImpacts.get(entity);
    const other = previous?.[0] && !sameCombatActor(previous[0].actor, actor) ? previous[0] : previous?.[1];
    recentCombatImpacts.set(entity, other && !sameCombatActor(other.actor, actor) ? [entry, other] : [entry]);
  }
  function recordDirectImpactSource(entity, opts = {}) {
    const direct = opts.source !== 'afflictionTick' && opts.attachTick !== true; // A damage-over-time transaction may write the old recovery clock but must not trigger a carried cask.
    const actor = direct && !opts.environmentalImpact ? responsibleActor(opts) : null;
    if (actor && !sameCombatActor(actor, entity)) noteStrikeContact(actor);
    directImpactSources.set(entity, { actor, direct, at: entity.lastAttackReceivedAt }); // An anonymous direct hit also invalidates stale ownership.
  }
  function getLastDirectImpactActor(entity) {
    const entry = entity && directImpactSources.get(entity);
    return entry && entry.direct && entry.at === entity.lastAttackReceivedAt ? entry.actor : null;
  }
  function isLastReceivedDirectImpact(entity) {
    const entry = entity && directImpactSources.get(entity);
    return entry && entry.at === entity.lastAttackReceivedAt ? entry.direct : null; // Null lets preexisting callers with legacy clocks retain normal impact behavior.
  }
  function hasRecentOtherCombatImpact(entity, attacker, windowMs = 1000, at = performance.now()) {
    return !!attacker && (recentCombatImpacts.get(entity) || []).some(hit =>
      hit.at <= at && at - hit.at <= windowMs && !sameCombatActor(hit.actor, attacker));
  }
  function hasRecentCombatImpactFrom(entity, attacker, windowMs = 2000, at = performance.now()) {
    if (!attacker) return false;
    const hitAt = impactTimesBySource.get(entity)?.get(attacker); // Exact actor lookup; two-source history is a stable-ID fallback.
    return Number.isFinite(hitAt) && hitAt <= at && at - hitAt <= windowMs || !!recentCombatImpacts.get(entity)?.some(hit =>
      hit.at <= at && at - hit.at <= windowMs && sameCombatActor(hit.actor, attacker));
  }
  function recentCombatImpactSnapshot(entity) {
    return (recentCombatImpacts.get(entity) || []).map(hit => ({ actorId: hit.actor.id ?? hit.actor.name ?? null, at: hit.at, source: hit.source }));
  }

  // Only an accepted direct hit reaches this helper. Bleedout consumes
  // existing buildup before this projectile's own afflictions are applied.
  function applyRangedHeadshotMastery(entity, opts, phase) {
    const mastery = opts.ranged === true && opts.headshot === true && !opts.environmentalImpact && opts.rangedHeadshotMastery;
    if (!mastery || !(entity.health > 0)) return;
    const pronePower = getProneAttackMultiplier(entity);
    if (phase === 'before') {
      for (const effect of mastery.quickBonusInstantEffects || []) if (effect.id === 'bleedout') {
        bleedOut(entity, Math.max(0, (Number(effect.amount) || 0) * (effect.power ?? 1) * 2 * pronePower), { source: 'Ranged: Headshot' });
      }
    } else {
      for (const debuff of mastery.quickBonusDebuffs || []) applyTimedDebuff(entity, debuff.id, debuff.durationS, {
        stacks: window.Combat?.quickAttackData?.STANDARD_MASTERY_STACKS ?? 16,
        power: (debuff.power ?? 1) * pronePower,
        fromX: opts.attacker?.x, fromY: opts.attacker?.y, source: 'Ranged: Headshot',
      });
    }
  }

  function applyDamage(entity, amount, opts = {}) {
    if (entity?.stableRole === 'shoulderPet') return 0; // Presentation-only attachments do not own combat resources.
    if ((window.RomanceFamily?.isProtectedFamilyChild?.(entity?.rec?.id || entity?.id) ?? window.RomanceFamily?.isBasketBaby?.(entity?.rec?.id || entity?.id))) return 0; // Preserve the saved family member through every shared NPC damage path.
    if (entity?.coopCopy) return 0; // Another co-op window owns its Health (js/coop-creatures.js).
    if (!(amount > 0)) { const actor = responsibleActor(opts); if (actor && !sameCombatActor(actor, entity) && !periodicImpact(opts)) noteStrikeContact(actor); window.AnimalAttackMastery?.applyAccepted(entity, opts, 0); return 0; } // Guard Charge can land without direct Health damage.
    entity.lastAttackReceivedAt = nowMs();
    recordDirectImpactSource(entity, opts); // Retain the actual source before a carrier-hit explosion can run.

    let finalDamage = amount * timedDebuffModifier(entity, "incomingDamage") * (window.HipGrip?.incomingMultiplier(entity,opts)??1); // Exposed and future timed vulnerability effects amplify the actual incoming direct-damage transaction.
    if (opts.heavy) {
      finalDamage += spendVulnerability(entity, "bruisedHealth", amount);
    }

    finalDamage *= exhaustionIncomingMultiplier(entity) * statModifier(entity, 'incomingHealthDamage'); // Player trade-offs apply to actual direct Health damage (including heavy Bruised consumption), not raw affliction chances.
    const transaction = resolvePlanarHealthTransaction(entity, finalDamage, opts);
    const before = entity.health;
    const healthMax=getEffectiveMax(entity,"health"); // The floor is applied AFTER every incoming multiplier, shield and direct-damage conversion.
    entity.health = round1(clamp(entity.health - transaction.ordinaryRemaining, wildlifeHealthFloor(entity,opts.wildlifeSkirmishFloor,healthMax), healthMax));
    const lost = round1(before - entity.health);
    recordCombatImpact(entity, opts, Math.max(0, lost) + transaction.enhancedPaid); // Only real Health/reserve loss qualifies.
    window.PlayerDowned?.recordDamageContribution?.(entity, opts, Math.max(0, lost) + transaction.enhancedPaid); // Only actual Health/reserve loss qualifies.
    settleSoulweight(entity, lost, transaction);
    // Shared player/NPC damage path: retain the real lethal weapon type, not a
    // currently-active bleed/poison buildup that may have come from an older hit.
    if (before > 0 && entity.health <= 0) entity._lethalDamageCause = String(opts.tag || opts.damageType || opts.reason || 'impact').toLowerCase();

    if (opts.rangedHeadshotMastery) applyRangedHeadshotMastery(entity, opts, 'before');
    applyAttackAfflictions(entity, opts);
    const gripBuildup=window.HipGrip?.buildupForLoss(entity,opts,lost); // Based on actual health lost, not requested damage or Attack Power.
    if(gripBuildup)addAttackAffliction(entity,gripBuildup.id,gripBuildup.amount,opts);
    if (opts.rangedHeadshotMastery) applyRangedHeadshotMastery(entity, opts, 'after');
    window.AnimalAttackMastery?.applyAccepted(entity, opts, amount); // Only accepted resource hits can grant mastery statuses.
    if (opts.fixedAfflictionBuildup) {
      // On-hit flat buildup belongs inside the authoritative damage transaction: invulnerability,
      // blocked attacks and intercepted damage never call applyDamage. Unlike percentage-based
      // afflictions, flat buildup cannot inherit prone vulnerability from the scaled hit amount.
      const flatProneMul = opts.environmentalImpact === true ? 1 : getProneAttackMultiplier(entity); // Applies 1.75x/2.5x to authored flat attack effects only, never ambient collision damage.
      for (const [id, amount] of Object.entries(opts.fixedAfflictionBuildup)) {
        if (AFFLICTIONS[id] && Number.isFinite(amount) && amount > 0) addAttackAffliction(entity, id, amount * flatProneMul, opts);
      }
    }

    enforceCaps(entity);
    showAttackEffect(entity, 'health', lost, opts);
    if (opts.ranged === true && opts.headshot === true && !opts.environmentalImpact) window.WorldPopupText?.showHeadshotCallout?.(entity, opts.attacker); // Accepted direct hit, once even if Health was absorbed or converted.
    if (lost > 0) window.dispatchEvent(new CustomEvent('hobunji-resource-change', { detail: { entity, delta: -lost, reason: opts.reason || 'damage', immediate: true, actionPunishment: opts.actionPunishment === true } }));
    return lost;
  }

  function getRestInfo(entity, cfg) {
    const t = nowMs();
    const last = Math.max(entity.lastAttackAttemptAt ?? -1e9, entity.lastAttackReceivedAt ?? -1e9);
    const elapsedSeconds = (t - last) / 1000;
    return {
      rested: elapsedSeconds >= cfg.quietSeconds,
      remainingSeconds: clamp(cfg.quietSeconds - elapsedSeconds, 0, cfg.quietSeconds)
    };
  }

  // Called every frame for the player and every live creature. opts can
  // override the base regen rates (e.g. creatures keep their existing
  // species-relative stamina regen instead of the player's flat rate).
  // Returns { puked: {windedAmount, poisonAmount} | null } so a caller can
  // surface a "you feel queasy" cue for the player without this module
  // needing to know about toasts/VFX.
  function tick(entity, dt, opts = {}) {
    if (entity?.stableRole === 'shoulderPet') return { puked: false }; // Presentation-only attachments do not own combat resources.
    if (hasWindblown(entity) && !windDirections.has(entity)) windblownDirection(entity); // Handles save hydration that replaces afflictions after initEntity.
    const healthBeforeTick = entity.health; // Used below to aggregate passive healing and DoT popup text.
    const cfg = resourceSystemConfig();
    const rest = getRestInfo(entity, cfg);
    const mul = rest.rested ? 2 : 1;
    const isPlayer = entity === window.Combat?.deps?.player; // Used to apply the consumer's central regeneration modifiers.
    const staminaRegenMultiplier = timedDebuffModifier(entity, "staminaRegen"); // Sapped remains an independent multiplier for both ordinary and Exhausted Stamina.
    const healthRecoveryBlocked = opts.healthRecoveryBlocked === true; // Used by the shared combat-recovery policy to suppress automatic current-Health gains without disabling the rest of ResourceSystem maintenance.
    const healthRate = healthRecoveryBlocked ? 0 : (opts.healthRegenPerSec ?? cfg.healthRegenPerSec) * (isPlayer ? window.AlchemySystem?.getHealthRegenMultiplier?.() || 1 : 1)
      * timedDebuffModifier(entity, "healthRegen"); // In-combat = not yet rested (the same quietSeconds rule that doubles out-of-combat regen).
    const staminaRegenBlocked = isStaminaRegenBlocked(entity); // Used to pause both ordinary and Exhausted Stamina regeneration while any held-action blocker is active.

    if (entity.exhaustion.active) {
      const fractions = passiveRecoveryRemainders.get(entity); // Discard the ordinary pool fraction while indebted.
      if (fractions) delete fractions.stamina;
      entity.stamina = 0; // Black Stamina recovery owns the stamina channel until the debt is completely cleared.
      if (!staminaRegenBlocked) {
        entity.exhaustion.blackStamina = recoveryTarget(entity, "blackStamina", entity.exhaustion.blackStamina, cfg.exhaustionRegenPerSec * STAMINA_RECOVERY_MULTIPLIER * staminaRegenMultiplier * combinedStatModifier(entity, ['staminaRegen', 'exhaustionRecovery']) * mul * dt, 100);
      }
      clearExhaustedIfFull(entity);
    } else if (!staminaRegenBlocked) {
      const staminaRate = (opts.staminaRegenPerSec ?? cfg.staminaRegenPerSec) * STAMINA_RECOVERY_MULTIPLIER * (isPlayer ? window.AlchemySystem?.getStaminaRegenMultiplier?.() || 1 : 1) * staminaRegenMultiplier * combinedStatModifier(entity, ['staminaRegen', 'ordinaryStaminaRegen']); // Only ordinary recovery uses Death's Momentum.
      entity.stamina = recoveryTarget(entity, "stamina", entity.stamina, staminaRate * mul * dt, getEffectiveMax(entity, "stamina"));
    }

    if (entity.health > 0) applyHealthRecovery(entity, healthRate * mul * dt, rest.rested ? ["healthRegen"] : ["healthRegen", "healthRegenInCombat"]);

    if (!entity.prone || entity.health <= 0 || entity._downed) windProneStates.delete(entity); // Retire the break lease before a later unrelated knockdown.
    const previousProneT = entity.proneT || 0; // Used to integrate only the part of the current tick after the prone recovery delay.
    entity.proneT = entity.prone ? previousProneT + dt : 0;
    const footingRegenDt = entity.prone ? clamp(entity.proneT - cfg.proneRecoveryDelayS, 0, dt) : dt;
    if (footingRegenDt > 0 && Number.isFinite(entity.footing)) {
      const footingRate = (opts.footingRegenPerSec ?? cfg.footingRegenPerSec) * statModifier(entity, "footingRegen") * timedDebuffModifier(entity, "footingRegen");
      const footingMax = getEffectiveMax(entity, "footing");
      entity.footing = recoveryTarget(entity, "footing", entity.footing, footingRate * mul * footingRegenDt, footingMax);
    }

    resolveBleedingTick(entity, dt, rest, cfg, healthRecoveryBlocked);
    resolveBurningTick(entity, dt, cfg);
    resolveKindlingTick(entity, dt);
    resolveCongealedTick(entity, dt, rest, cfg, healthRecoveryBlocked);
    const windHandled = resolveWindblownEnvironment(entity, dt, rest, cfg); // Same resource tick owns storm grants and accelerated recovery.
    resolveGenericRecovery(entity, dt, rest, cfg, windHandled);
    if (hasWindblown(entity)) window.Music?.syncWindblownSource?.(entity);
    if (getAffliction(entity, 'rentHealth') > 0) window.HobunjiSacredGround?.cleanseRentHealth?.(entity); // All gameplay healing reads the reusable location registry.
    const puked = maybeTriggerPuke(entity, dt, cfg);

    enforceCaps(entity);
    const healthDelta = round1(entity.health - healthBeforeTick);
    if (healthDelta) window.dispatchEvent(new CustomEvent('hobunji-resource-change', { detail: { entity, delta: healthDelta, reason: 'resource-tick', immediate: false } }));
    return { puked };
  }

  function resolveBleedingTick(entity, dt, rest, cfg, healthRecoveryBlocked = false) {
    const bleed = getAffliction(entity, "bleedingHealth");
    if (bleed <= 0) return;
    const safe=wildlifeDotRecord(entity,'bleedingHealth'),safeBefore=safe?.amount||0,safeFloor=safe?.floor||0;
    const amount = recoverAfflictionNaturally(entity, "bleedingHealth", cfg.bleedTickPerSec * dt, rest.rested && !healthRecoveryBlocked ? "neutral" : "damage"); // Resolve only the actual tenths removed; retain sub-tenth progress between frames.
    if (!(amount > 0)) return;
    if (rest.rested && !healthRecoveryBlocked) applyHealthRecovery(entity, amount);
    else applySplitWildlifeDot(entity,'bleedingHealth',amount,safeBefore,safeFloor,true);
  }

  function resolveBurningTick(entity, dt, cfg) {
    const burning = getAffliction(entity, "burningHealth");
    if (burning <= 0) return;
    const amount = recoverAfflictionNaturally(entity, "burningHealth", cfg.burnTickPerSec * dt, "damage"); // Resolve only the actual tenths removed; retain sub-tenth progress between frames.
    if (!(amount > 0)) return;
    applyHealthAfflictionDamage(entity, amount, 'burningHealth', true);
  }

  function resolveKindlingTick(entity, dt) {
    const kindling = getAffliction(entity, "kindlingHealth");
    if (kindling <= 0) return;
    const rate = Math.max(0, Number(window.EnchantmentSystem?.TUNING?.LIVING_FLAME_KINDLING_TICK_PER_SEC) || 0.75); // Living Flame owns the balance constant; ResourceSystem owns the actual Health-loss transaction.
    const amount = recoverAfflictionNaturally(entity, "kindlingHealth", rate * Math.max(0, Number(dt) || 0), "damage"); // Resolve only the actual tenths removed; retain sub-tenth progress between frames.
    if (!(amount > 0)) return;
    applyHealthAfflictionDamage(entity, amount, 'kindlingHealth', true);
  }

  function resolveCongealedTick(entity, dt, rest, cfg, healthRecoveryBlocked = false) {
    const congealed = getAffliction(entity, "congealedHealth");
    if (congealed <= 0) return;
    const amount = cfg.afflictionRecoveryPerSec * getAfflictionNaturalRecoveryScale('congealedHealth') * statModifier(entity, 'afflictionRecovery') * (rest.rested ? 2 : 1) * dt;
    const recovered = recoverAfflictionNaturally(entity, "congealedHealth", amount);
    if (!healthRecoveryBlocked && recovered > 0) applyHealthRecovery(entity, recovered);
  }

  function getAfflictionRecoveryMultiplier(entity, id, rested = false, includeTimed = true, punisherPace = true) {
    const def = AFFLICTIONS[id];
    if (!def?.recovers) return 0;
    let multiplier = rested ? 2 : 1; // Used by diagnostics/tests and the real recovery loop so displayed tuning cannot drift from gameplay.
    if (def.resource === "stamina" || def.staminaPaced) multiplier *= STAMINA_RECOVERY_MULTIPLIER; // Stacks that used to ride the Stamina bar keep its pace.
    if (def.punishedAction && punisherPace) {
      const forcedAvoidanceRecovery = entity?.prone === true; // Used so prone actors recover action-punishing afflictions quickly even when ineffectual held/input paths keep attempting the punished action.
      const elapsedSinceActionMs = getPunishedActionElapsedMs(entity, def.punishedAction); // Used after prone ends to reward refraining from whichever action this affliction explicitly punishes.
      if (forcedAvoidanceRecovery || elapsedSinceActionMs >= ACTION_PUNISHMENT_RECOVERY_GRACE_MS) multiplier *= punishmentRecoveryMultiplier(def.punishment);
    }
    return multiplier * getAfflictionNaturalRecoveryScale(id) * statModifier(entity, 'afflictionRecovery') * (includeTimed ? harmfulRecoveryModifier(entity, id) : 1);
  }

  function nearWindClearingFire(entity, deps, area) {
    const scene = deps.getActiveScene?.(); // Cache by live scene, not by actor or a global area that remote ticks can swap.
    const sourceReader = window.PersistentGroundFire?.plasmFireSources;
    if (!scene || !sourceReader) return false;
    const tile = Number(deps.TILE) || 64;
    const now = performance.now();
    let sample = windFireSnapshots.get(scene);
    if (!sample || sample.area !== area || now - sample.at >= STORM_WIND.fireSampleMs) {
      const player = deps.player;
      const torchOwner = player && (window.ActorRegistry?.areaOf?.(player) || deps.getCurrentArea?.()) === area ? player : null;
      const feet = torchOwner ? (torchOwner.physicalFeetY ?? deps.worldSurfaceY?.(torchOwner.x, torchOwner.y)) : null;
      sample = { area, at: now, sources: sourceReader(area, scene, torchOwner, tile, feet) || [] };
      windFireSnapshots.set(scene, sample);
    }
    if (!sample.sources.length) return false;
    const x = entity.x / tile, z = entity.y / tile;
    if (!Number.isFinite(x + z)) return false;
    let feet; // Resolve terrain height only if the actor is horizontally inside a fire radius.
    for (const fire of sample.sources) {
      const dx = x - fire.x, dz = z - fire.z;
      if (dx * dx + dz * dz > fire.radius * fire.radius) continue;
      feet ??= entity.physicalFeetY ?? entity.shaftSupportY ?? entity.surfaceYOverride?.() ?? entity.surfaceY ?? deps.worldSurfaceY?.(entity.x, entity.y);
      if (!Number.isFinite(feet)) return false;
      if (Math.abs(feet - fire.y) <= 1.2) return true;
    }
    return false;
  }

  function resolveWindblownEnvironment(entity, dt, rest, cfg) {
    const deps = window.Combat?.deps; // Live area scope and terrain adapter, including multiplayer area ticks.
    const current = deps?.getCurrentArea?.();
    if (!current || !(dt > 0) || !Number.isFinite(dt) || !(entity.health > 0)) { stormWindExposure.delete(entity); return false; }
    const indoor = current === 'interior' || current.startsWith('map_i_'); // Matches game.js's authoritative building classification without allocating an acoustics object.
    const intensity = indoor ? 0 : clamp(Number(window.TothalBlizzard?.stormIntensityFor?.(current)) || 0, 0, 1);
    const wind = hasWindblown(entity);
    if (!wind && !intensity) { stormWindExposure.delete(entity); return false; } // Clear weather/unafflicted fast path, before actor or fire queries.
    const area = entity === deps.player ? (window.ActorRegistry?.areaOf?.(entity) || current)
      : (window.ActorRegistry?.areaOf?.(entity) || entity.areaId || entity.zoneId || entity.area);
    if (area !== current) { stormWindExposure.delete(entity); return false; } // Never apply the listener's weather to an off-area actor.
    if (indoor || nearWindClearingFire(entity, deps, area)) {
      stormWindExposure.delete(entity); // Leaving shelter starts a new gust, never inherits its old direction.
      recoverWindblown(entity, dt * STORM_WIND.warmRecovery, rest, cfg);
      return true;
    }
    if (!intensity) { stormWindExposure.delete(entity); return false; }
    let state = stormWindExposure.get(entity);
    if (!state || state.area !== area) {
      state = { area, phase: 0, carry: 0, applied: false }; // Fractional tenths and direction lease persist for one gust.
      stormWindExposure.set(entity, state);
    }
    const cycle = STORM_WIND.gustS + STORM_WIND.lullS;
    const windCap = round1(maxAfflictionAmount(entity, AFFLICTIONS.windblownStamina)); // Matches the rounded resource balance.
    const rate = STORM_WIND.pointsPerS * intensity * (entity === deps.player ? statModifier(entity, "incomingAffliction") : 1); // Scale before fractional accumulation, independent of actor tick frequency.
    let left = Math.min(dt, 60); // Native ticks already bound catch-up; defensive cap prevents pathological caller deltas from looping indefinitely.
    while (left > 1e-8) {
      const gust = state.phase < STORM_WIND.gustS;
      const span = Math.min(left, (gust ? STORM_WIND.gustS : cycle) - state.phase);
      if (gust) {
        const accrued = state.carry + rate * span;
        const amount = Math.floor(accrued * 10 + 1e-7) / 10;
        state.carry = Math.max(0, accrued - amount);
        if (amount > 0 && (!state.applied || getAffliction(entity, "windblownStamina") !== windCap)) {
          // Renew each new gust and reclamp after capacity changes. Skip only identical writes at the current cap.
          applyAfflictionAmount(entity, "windblownStamina", amount, !state.applied, true);
          state.applied = hasWindblown(entity); // A rounded/blocked grant must not consume the gust application.
        }
      } else recoverWindblown(entity, span, rest, cfg);
      state.phase += span;
      left -= span;
      if (state.phase >= cycle - 1e-8) {
        state.phase = 0; state.applied = false;
      } else if (gust && state.phase >= STORM_WIND.gustS - 1e-8) state.phase = STORM_WIND.gustS;
    }
    return true; // Active gust suspends ordinary Windblown recovery; brief lulls resume it.
  }

  // Weather keeps its own authored build/clear rhythm; only Windblown left over in clear weather sheds at punisher pace.
  function recoverWindblown(entity, seconds, rest, cfg) {
    if (!hasWindblown(entity)) return;
    recoverAfflictionNaturally(entity, "windblownStamina", cfg.afflictionRecoveryPerSec * getAfflictionRecoveryMultiplier(entity, "windblownStamina", rest.rested, false, false) * seconds);
  }

  function resolveGenericRecovery(entity, dt, rest, cfg, windHandled = false) {
    for (const id of RECOVERING_AFFLICTIONS) {
      if (windHandled && id === "windblownStamina") continue;
      if (getAffliction(entity, id) <= 0) continue;
      const recoveryMultiplier = getAfflictionRecoveryMultiplier(entity, id, rest.rested, false); // Fractional recovery applies Lingering once. Keeps ordinary recovery unchanged while action-punishing afflictions accelerate after their punished action is avoided.
      recoverAfflictionNaturally(entity, id, cfg.afflictionRecoveryPerSec * recoveryMultiplier * dt);
    }
  }

  function maybeTriggerPuke(entity, dt, cfg) {
    const infected = getAffliction(entity, "infectedStamina");
    if (infected <= 0) return null;
    const chancePerSec = clamp(cfg.pukeChancePerSec * (.35 + infected / 100), 0, .9);
    if (window.GameRandom.random() > chancePerSec * dt) return null;
    const windedAmount = round1(clamp(2 + window.GameRandom.random() * infected * .28, 1, 14));
    const poisonAmount = round1(clamp(windedAmount * .22, .2, 4));
    addAffliction(entity, "windedStamina", windedAmount);
    addAffliction(entity, "poisonedHealth", poisonAmount);
    return { windedAmount, poisonAmount };
  }

  // ── Ring-HUD support (docs/js/combat/resource-rings.js) ───────────────
  function maxFieldFor(entity, resourceKey) {
    if (resourceKey === "health") return entity.maxHealth;
    if (resourceKey === "footing") return entity.maxFooting;
    return entity.maxStamina;
  }

  function getRingFillFraction(entity, resourceKey) {
    if (resourceKey === "stamina" && entity.exhaustion.active) return clamp(entity.exhaustion.blackStamina / 100, 0, 1);
    const max = maxFieldFor(entity, resourceKey);
    return max ? clamp(entity[resourceKey] / max, 0, 1) : 0;
  }

  function getSegmentBox(entity, resourceKey, id) {
    const def = AFFLICTIONS[id];
    if (def?.stack) return null; // Stack effects are status icons, not bar segments.
    const max = maxFieldFor(entity, resourceKey);
    const current = resourceKey === "health" ? entity.health : resourceKey === "footing" ? entity.footing : entity.stamina;
    const amount = clamp(getAffliction(entity, id), 0, max || 0);
    let leftPoints = 0;
    let widthPoints = amount;

    if (def.extend === "maxBack") {
      leftPoints = clamp((max || 0) - amount, 0, max || 0); // Footing reservations occupy the unavailable end of the ring.
      widthPoints = clamp(amount, 0, max || 0);
    } else if (resourceKey === "stamina" && ["woundedStamina", "infectedStamina", "shatteredStamina", "frostbittenStamina"].includes(id)) {
      widthPoints = clamp(amount, 0, max || 0); // Spend-punishing bands sit at the bottom of the bar.
    } else if (def.extend === "currentBack") {
      const right = clamp(current, 0, max || 0);
      leftPoints = clamp(right - amount, 0, max || 0);
      widthPoints = clamp(right - leftPoints, 0, max || 0);
    }

    return { leftPoints, widthPoints, max: max || 0 };
  }

  window.ResourceSystem = {
    AFFLICTIONS,
    ENHANCED_RESOURCE_DEFS,
    HYPED_IDS,
    ATTACK_TYPE_IDS: Object.keys(ATTACK_TYPES),
    punishmentRecoveryMultiplier,
    getStackEffects,
    getHypedReserve,
    TIMED_DEBUFFS,
    applyTimedDebuff, mirrorTimedDebuffs, estimateHealthLoss,
    getTimedDebuff,
    sampleTimedDebuffModifier,
    getTimedDebuffs,
    hasTimedDebuff,
    clearTimedDebuff,
    getProneAttackMultiplier,
    timedDebuffModifier,
    movementMultiplier,
    advanceMovementClock, movementClockSeconds, movementRotationRad,
    movementIntent,
    composeMovement,
    commitMovement,
    composeMountedMovement,
    commitMountedMovement,
    beginMovementFrame,
    windMovementHandled,
    hasWindblown,
    sampleWindblown, hasOtherWindblown, forEachWindblownActor, beginWindblownProne, isWindblownProne, sampleWindblownProne, recordWindblownProneTravel,
    clearWindblownProne: entity => windProneStates.delete(entity), // Native get-up transitions retire the unique prone state.
    movementDebug: entity => ({ // Mobile diagnostics; no per-frame DOM work.
      walk: movementMultiplier(entity, 'walk'), dodgeLunge: movementMultiplier(entity, 'dodge'),
      windblown: getAffliction(entity, 'windblownStamina'),
      windblownProne: isWindblownProne(entity),
      windProneTravelPx: windProneStates.get(entity)?.travel || 0, // Actual accepted distance toward the next collision.
      stormWindPhaseS: stormWindExposure.get(entity)?.phase ?? null, // Mobile movement diagnostics expose the current gust/lull.
      windAirMultiplier: windAirMultiplier(entity), // Mobile diagnostics show the active flight modifier.
      windYawDeg: hasWindblown(entity) && windDirections.has(entity) ? windDirections.get(entity).angle * 180 / Math.PI : null, // Debug sampling must not consume gameplay RNG.
      dementedYawDeg: (Number(window.FeyIllusions?.movementRotationRad?.(entity)) || 0) * 180 / Math.PI,
    }),
    attackTempoMultiplier,
    planarAmountMultiplier,
    registerStatModifierProvider,
    statModifier,
    getKnockbackTakenMultiplier,
    combinedStatModifier,
    playerStaminaCostMultiplier,
    afflictionBonusesForTag,
    config: resourceSystemConfig,
    initEntity,
    getAffliction,
    addAffliction,
    spendVulnerability, consumePoisonForBuildup, // Shared setup payout and late resource adapters.
    vulnerabilityDebug: entity => ({ rate: VULNERABILITY_CONVERSION_RATE, poisonRate: POISON_CONVERSION_RATE, poison: Object.fromEntries(Object.entries(POISON_BY_RESOURCE).map(([key,id]) => [key,getAffliction(entity,id)])) }), // On-demand mobile-readable diagnostics.
    quantizeCombatGrant,
    removeAffliction,
    bleedOut,
    applyHealthRecovery,
    setImmutableAffliction,
    afflictionHasTag,
    afflictionIdsByFamily,
    afflictionIdsByTag,
    afflictionTotalByFamily,
    afflictionTotalByTag,
    removeAfflictionsByFamily,
    removeAfflictionsByTag,
    getEffectiveMax,
    getDepletionEquivalentCurrent,
    getProneRecoveryFootingTarget,
    applyHealthAfflictionDamage,
    getExhaustionSpeed,
    exhaustionStatMultiplier, exhaustionIncomingMultiplier,
    getAfflictionRecoveryMultiplier,
    getAfflictionNaturalRecoveryScale,
    recoverAfflictionNaturally,
    getPunishedActionElapsedMs,
    setStaminaRegenBlocked,
    isStaminaRegenBlocked,
    getStaminaRegenBlockers,
    restoreStamina,
    getEnhancedResources,
    resolveEnhancedResourceTransaction,
    resolvePlanarHealthTransaction,
    settleSoulweight,
    addEnhancedResource,
    convertKindlingToBurning,
    spendStamina,
    subscribeStaminaPayment,
    spendFooting,
    applyDamage,
    combatLifeVersion: actor => lifeVersions.get(actor) || 0, // Shared life token for pending combat opportunities.
    createAttackOutcome, withAttackOutcome, finishAttackOutcome, resolveTrackedStrike, noteStrikeContact, noteStrikeTarget, hasRecentAttackMiss,
    recordCombatImpact, recordDirectImpactSource, getLastDirectImpactActor, isLastReceivedDirectImpact, hasRecentOtherCombatImpact, hasRecentCombatImpactFrom, recentCombatImpactSnapshot,
    applyAttackAfflictions, attackAfflictionMultiplier, footingLossMultiplier, addAttackAffliction, showAttackEffect, applyRangedHeadshotMastery, // Shared with the Drunken Health live damage adapter.
    convertBruisedDotBuildup, // Power-hit vulnerability owner transfers old Bruising using actual applied DoT buildup.
    attackPowerForAttack, // Shared by the Drunken Health adapter and mobile combat diagnostics.
    tick,
    getRestInfo,
    getRingFillFraction,
    getSegmentBox,
    enforceCaps,
  };
})();
