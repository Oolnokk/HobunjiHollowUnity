(() => {
  'use strict';

  // Perk trees for Combat, Alchemy, Foraging, Fishing, Mining, Farming, and Cooking. Point entitlement
  // is derived from the current tree itself rather than stored as a separate
  // balance: at max skill level, a character can buy about half of that
  // tree's total purchasable ranks. The entitlement is distributed across
  // the skill's 20 levels, so adding/removing perk ranks automatically changes
  // how many points that skill awards over its level curve. Because earned
  // points are derived from current skill level, existing characters also
  // receive any newly-earned points automatically when a tree grows — no save
  // migration or one-time grant is required.
  //
  // This is intentionally a bridge while the smaller trees are built out.
  // Combat currently has 80 purchasable ranks, so its 50% target is 40 points
  // at level 20 — exactly 2 per level. The intended end state is for the other
  // trees to grow to similar breadth, naturally converging on that same pacing.
  //
  // Points are spent only within that same skill's tree — a Fishing point can
  // only buy a Fishing perk, etc. Every perk's actual gameplay effect is read
  // directly by the system it affects (combat/resource-system.js,
  // combat-progression.js, alchemy-system.js, reagent-plants.js,
  // fishing-minigame.js, fishing-events.js, cooking-system.js/game.js's
  // campfire flow, skill-system.js) via rank(skillKey, perkId) — this module
  // only owns the tree data, point/tier bookkeeping, save/load, and the UI.
  //
  // Each perk carries a `tier` (1 = most generic/broadly useful, rising to
  // the tree's most specific/niche perks). A perk in tier N> 1 can't take
  // its first rank until the player has already spent at least
  // TIER_THRESHOLDS[skillKey][N-2] points elsewhere in that same tree —
  // see canAllocateTier()/tierLocked() and TIER_THRESHOLDS below. Once
  // unlocked a perk stays allocatable even if points are later refunded
  // out of an earlier tier.
  const TEMP_TARGET_TREE_FRACTION = 0.5; // Used to derive current max-level perk entitlement from the total number of ranks that can actually be purchased.

  // Indexed by tier-2 (tier 1 is always unlocked, so it has no threshold):
  // tier 2 needs TIER_THRESHOLDS[skillKey][0] points already spent in the
  // tree, tier 3 needs [1], tier 4 (combat only) needs [2].
  const TIER_THRESHOLDS = {
    combat: [10, 20, 30],
    alchemy: [4, 7],
    foraging: [6, 10],
    fishing: [6, 12],
    farming: [8, 16],
    cooking: [], // Cooking currently has only a Tier-1 foundation perk; later tiers can add thresholds here without changing saves.
  };

  const TREES = {
    // Tier 1: broad survivability/power everyone wants. Tier 2: mechanical
    // modifiers (footing, range, stamina economy). Tier 3: attack-type-
    // specific empowerment. Tier 4: affliction-family-specific empowerment
    // — the most specialized, build-defining perks in the tree.
    combat: [
      { id: 'increaseHealth', name: 'Increase Health', tier: 1, maxRank: 5, desc: r => `Maximum Health is increased ${r * 8}%.` },
      { id: 'increaseStamina', name: 'Increase Stamina', tier: 1, maxRank: 5, desc: r => `Maximum Stamina is increased ${r * 8}%.` },
      { id: 'empowerRawDamage', name: 'Empower Raw Damage', tier: 1, maxRank: 5, desc: r => `All outgoing damage is increased ${r * 8}%.` },
      { id: 'increaseLootQuality', name: 'Increase Loot Quality', tier: 1, maxRank: 5, desc: r => `Meat and other combat loot is noticeably higher quality (rank ${r}/5).` },
      { id: 'reduceStaminaUse', name: 'Reduce Stamina Use', tier: 2, maxRank: 5, desc: r => `Stamina costs are reduced ${r * 8}%.` },
      { id: 'increaseFootingDamage', name: 'Increase Footing Damage', tier: 2, maxRank: 5, desc: r => `Outgoing Footing damage is increased ${r * 10}%.` },
      { id: 'increaseFootingResistance', name: 'Increase Footing Resistance', tier: 2, maxRank: 5, desc: r => `Incoming Footing damage is reduced ${r * 8}%.` },
      { id: 'increaseLungeDistance', name: 'Increase Lunge Distance', tier: 2, maxRank: 5, desc: r => `Attack lunge distance is increased ${r * 12}%.` },
      { id: 'increaseAoe', name: 'Increase AoE', tier: 2, maxRank: 5, desc: r => `Melee attack cone width is increased ${r * 10}%; reach is unchanged.` },
      { id: 'empowerQuickAttacks', name: 'Empower Quick Attacks', tier: 3, maxRank: 5, desc: r => `Quick Attack damage is increased ${r * 8}%.` },
      { id: 'empowerDefensiveAttacks', name: 'Empower Defensive Attacks', tier: 3, maxRank: 5, desc: r => `Defensive (Counter Shield) attack damage is increased ${r * 8}%.` },
      { id: 'empowerHeavyAttacks', name: 'Empower Heavy Attacks', tier: 3, maxRank: 5, desc: r => `Heavy attack damage is increased ${r * 8}%.` },
      { id: 'empowerControlEffects', name: 'Empower Control Effects', tier: 4, maxRank: 5, desc: r => `Control-family effects (stagger/wind) are ${r * 12}% stronger.` },
      { id: 'empowerDamageEffects', name: 'Empower Damage Effects', tier: 4, maxRank: 5, desc: r => `Damage-family effects (bleed, burning, ...) are ${r * 12}% stronger.` },
      { id: 'empowerOffensiveDebuffs', name: 'Empower Offensive Debuffs', tier: 4, maxRank: 5, desc: r => `Offensive-debuff effects (including poison) are ${r * 12}% stronger.` },
      { id: 'empowerDefensiveDebuffs', name: 'Empower Defensive Debuffs', tier: 4, maxRank: 5, desc: r => `Defensive-debuff effects are ${r * 12}% stronger.` },
    ],
    // Tier 1: broad brewing reliability. Tier 2: Herbalist's new campfire
    // location unlock. Tier 3: category-specific empowerment (only touches
    // one kind of potion/flask) — the most specialized.
    alchemy: [
      { id: 'increasePrecision', name: 'Increase Precision', tier: 1, maxRank: 3, desc: r => `Odds of brewing a specifically targeted potion are increased ${r * 3}%.` },
      { id: 'increasePotionDuration', name: 'Increase Potion Duration', tier: 1, maxRank: 3, desc: r => `Timed potion/flask effects last ${r * 15}% longer.` },
      { id: 'herbalist', name: 'Herbalist', tier: 2, maxRank: 5, desc: r => `You can mix potions at any campfire, at ${r * 20}% of your precision level.` },
      { id: 'empowerFlasks', name: 'Empower Flasks', tier: 3, maxRank: 2, desc: r => `Flasks are ${r * 15}% stronger, splash ${r * 10}% wider, and each brew yields ${r === 1 ? 'double' : 'triple'} the flasks. Shattercasks gain ${r * 7.5}% strength and ${r * 5}% reach.` },
      { id: 'empowerHealingCures', name: 'Empower Healing Potions and Cures', tier: 3, maxRank: 2, desc: r => `Healing potions and cures are ${r * 15}% stronger, and each brew yields ${r === 1 ? 'double' : 'triple'} the potions.` },
      { id: 'empowerBuffPotions', name: 'Empower Buff Potions', tier: 3, maxRank: 3, desc: r => `Buff potions are ${r * 15}% stronger.` },
    ],
    // Tier 1: broad gathering improvements. Tier 2: Double Forageables'
    // strong flat proc. Tier 3: Survivalist's situational campfire-cooking
    // unlock — the most niche.
    foraging: [
      { id: 'increaseYieldChance', name: 'Increase Yield Chance', tier: 1, maxRank: 5, desc: r => `Chance of an extra herb/log per gather is increased (rank ${r}/5).` },
      { id: 'increaseForagingSpeed', name: 'Increase Foraging Speed', tier: 1, maxRank: 5, desc: r => `Axe swing speed while foraging is increased ${r * 10}%.` },
      { id: 'increaseForagingQuality', name: 'Increase Foraging Quality', tier: 1, maxRank: 5, desc: r => `Foraged wood/herb quality is noticeably higher (rank ${r}/5).` },
      { id: 'doubleForageables', name: 'Double Forageables', tier: 2, maxRank: 1, desc: () => 'Picking a wild forageable plant yields double.' },
      { id: 'survivalist', name: 'Survivalist', tier: 3, maxRank: 5, desc: r => `You can cook recipes with up to ${r} ingredient${r === 1 ? '' : 's'} at any campfire.` },
    ],
    // Tier 1: broad fishing improvements. Tier 2: reel-in mechanics. Tier 3:
    // Gullet Fish and Footing-cost specifics — the most situational.
    fishing: [
      { id: 'increaseBiteRate', name: 'Increased Bite Rate', tier: 1, maxRank: 3, desc: r => `Fish bite ${r * 12}% sooner after casting.` },
      { id: 'increaseFishQuality', name: 'Increase Fish Quality', tier: 1, maxRank: 5, desc: r => `Caught fish are noticeably higher quality (rank ${r}/5).` },
      { id: 'increaseRareFishChance', name: 'Increased Chance of Rare Fish', tier: 1, maxRank: 5, desc: r => `Uncommon and rare fish are noticeably more likely (rank ${r}/5).` },
      { id: 'extraHarpoonTries', name: 'Extra Harpoon Tries', tier: 2, maxRank: 5, desc: r => `Gain ${r} extra harpoon ${r === 1 ? 'try' : 'tries'} before a catch escapes.` },
      { id: 'doubleCatchChance', name: 'Chance to Get Double Catches', tier: 2, maxRank: 3, desc: r => `${Math.min(50, r * 12)}% chance to land two catches at once.` },
      { id: 'decreaseGulletDriftSpeed', name: 'Decrease Gullet Fish Drift Speed', tier: 3, maxRank: 3, desc: r => `Gullet Fish drift ${r * 12}% slower.` },
      { id: 'increaseGulletSpawnRate', name: 'Increase Gullet Fish Spawn Rate', tier: 3, maxRank: 3, desc: r => `Gullet Fish spawn chance is increased ${r * 35}%.` },
      { id: 'amphibiousFish', name: 'Amphibious Fish', tier: 3, maxRank: 4, desc: r => `Reeling in a catch only costs ${[80, 60, 40, 20][Math.min(3, r - 1)]}% as much Footing.` },
    ],
    mining: [
      { id: 'increaseMiningYield', name: 'Increase Mining Yield', tier: 1, maxRank: 5, desc: r => `Chance of an extra Stone or ore per mined rock is increased ${r * 7}%.` },
      { id: 'increaseMiningSpeed', name: 'Increase Mining Speed', tier: 1, maxRank: 5, desc: r => `Pick mining speed is increased ${r * 10}%.` },
      { id: 'weakRockSense', name: 'Weak Rock Sense', tier: 1, maxRank: 5, desc: r => `Breaking a mine rock has an additional ${r * 1.5}% chance to reveal the way down.` },
      { id: 'collapsingBlows', name: 'Collapsing Blows', tier: 1, maxRank: 5, desc: r => `Killing a mine enemy has an additional ${r * 3}% chance to expose weak rock beneath it.` },
    ],
    // Tier 1: better/more of what you grow, added on top of Farming's
    // existing automatic level-based quality curve (see SkillSystem.
    // qualityPower) so specializing here never nerfs an existing save.
    // Tier 2: processing craftsmanship — how well a farmer's own goods hold
    // up (or improve) when pressed, ground, or churned (see SkillSystem.
    // rollProcessingQuality). Tier 3: artisan specialties for the two
    // slow "long" processing methods — the most specialized, build-defining
    // perks in the tree.
    farming: [
      { id: 'selectiveHarvest', name: 'Selective Harvest', tier: 1, maxRank: 5, desc: r => `Crop and animal-product quality rolls are noticeably better, on top of Farming's existing bonus (rank ${r}/5).` },
      { id: 'bountifulHarvest', name: 'Bountiful Harvest', tier: 1, maxRank: 5, desc: r => `Chance of an additional harvested crop is increased ${r * 6}%.` },
      { id: 'husbandry', name: 'Husbandry', tier: 1, maxRank: 5, desc: r => `A well-cared-for animal's hearts push its product quality even further (rank ${r}/5).` },
      { id: 'farmhand', name: 'Farmhand', tier: 1, maxRank: 5, desc: r => `Digging, planting, and harvesting are faster, on top of Farming's existing bonus (rank ${r}/5).` },
      { id: 'artisan', name: 'Artisan', tier: 2, maxRank: 5, desc: r => `Processing craftsmanship is shifted toward preserving or improving quality (rank ${r}/5)${r >= 5 ? ' — ★★★★★ inputs can never lose quality' : ''}.` },
      { id: 'carefulBatches', name: 'Careful Batches', tier: 2, maxRank: 3, desc: r => `Improves the minimum processing result (rank ${r}/3)${r >= 3 ? ' — ordinary quick-processing never lowers quality' : ''}.` },
      { id: 'efficientProcessing', name: 'Efficient Processing', tier: 2, maxRank: 5, desc: r => `Chance to produce an extra processed unit without consuming another ingredient is increased ${r * 3}%.` },
      { id: 'workingAnimals', name: 'Working Animals', tier: 2, maxRank: 3, desc: r => `Animal-operated processing (assigned squeezing-vat livestock) draws on that animal's own hearts instead of behaving like an anonymous machine (rank ${r}/3).` },
      { id: 'cellarmaster', name: 'Cellarmaster', tier: 3, maxRank: 5, desc: r => `Barrel/vase aging is noticeably more likely to improve quality (rank ${r}/5).` },
      { id: 'preserver', name: 'Preserver', tier: 3, maxRank: 5, desc: r => `Drying/smoking is noticeably more likely to preserve or improve quality (rank ${r}/5).` },
    ],
    // Cooking is already a real character skill. Start its perk tree with one
    // broad yield choice; more specialized recipe/effect perks can branch from
    // here later without moving Cooking progression into world Crafting Mastery.
    cooking: [
      { id: 'increaseCookingYield', name: 'Increase Cooking Yield', tier: 1, maxRank: 1, desc: () => '25% chance for each cooking action to produce one extra serving without consuming extra ingredients.' },
    ],
  };

  let deps = null;
  const ranks = { combat: {}, alchemy: {}, foraging: {}, fishing: {}, mining: {}, farming: {}, cooking: {} }; // skillKey -> perkId -> rank

  const preferredOrder = {}; // Character-owned purchase sequence, including ranks not yet earned in this world.
  const activeOrder = {}; // Tracks the actually applied subset for manual editing and refunds.
  let worldBuild = false; // Only the world-save handoff uses budget-limited preference replay.

  function init(injectedDeps = {}) { deps = injectedDeps; render(); }

  function findPerk(skillKey, perkId) { return (TREES[skillKey] || []).find(p => p.id === perkId) || null; }

  // Purchased ranks are what the player spent points on; rank() is the
  // effective value every consumer reads, which also includes bonus ranks
  // from registered equipment sources (Harlyao trinkets — see
  // js/trinket-system.js). Bonus ranks never cost or refund perk points and
  // may exceed maxRank.
  const bonusRankProviders = new Set(); // Used by rank() to add equipment-granted ranks without a second stat vocabulary.
  function registerBonusRankProvider(provider) {
    if (typeof provider !== 'function') return () => {};
    bonusRankProviders.add(provider);
    return () => bonusRankProviders.delete(provider);
  }
  function bonusRank(skillKey, perkId) {
    let bonus = 0;
    for (const provider of bonusRankProviders) {
      let value = 0;
      try { value = Number(provider(skillKey, perkId)); } catch (_) { value = 0; }
      if (Number.isFinite(value) && value > 0) bonus += value;
    }
    return bonus;
  }
  function purchasedRank(skillKey, perkId) { return ranks[skillKey]?.[perkId] || 0; }
  function rank(skillKey, perkId) { return purchasedRank(skillKey, perkId) + bonusRank(skillKey, perkId); }

  function totalRankCapacity(skillKey) {
    return (TREES[skillKey] || []).reduce((sum, perk) => sum + Math.max(0, Math.floor(Number(perk.maxRank) || 0)), 0);
  }

  function maxPointsForSkill(skillKey) {
    return Math.ceil(totalRankCapacity(skillKey) * TEMP_TARGET_TREE_FRACTION);
  }

  function pointEntitlementAtLevel(skillKey, level) {
    const maxLevel = Math.max(1, Number(window.SkillSystem?.MAX_LEVEL) || 20); // Used to distribute this tree's current max-point entitlement across the full skill progression.
    const safeLevel = Math.max(0, Math.min(maxLevel, Math.floor(Number(level) || 0))); // Used to keep entitlement queries inside the real skill-level range.
    const maxPoints = maxPointsForSkill(skillKey); // Used so any tree-data change immediately alters both future and retroactive point entitlement.
    return Math.min(maxPoints, Math.round((safeLevel / maxLevel) * maxPoints));
  }

  function pointsEarned(skillKey) {
    return pointEntitlementAtLevel(skillKey, window.SkillSystem?.level?.(skillKey) || 0);
  }

  function pointsGrantedAtLevel(skillKey, level) {
    const safeLevel = Math.max(0, Math.floor(Number(level) || 0)); // Used to report the exact number of perk points a particular skill level contributes under the current tree shape.
    if (!safeLevel) return 0;
    return Math.max(0, pointEntitlementAtLevel(skillKey, safeLevel) - pointEntitlementAtLevel(skillKey, safeLevel - 1));
  }

  function pointsSpent(skillKey) { return Object.values(ranks[skillKey] || {}).reduce((sum, r) => sum + r, 0); }

  function pointsAvailable(skillKey) { return Math.max(0, pointsEarned(skillKey) - pointsSpent(skillKey)); }

  // A tier > 1 perk needs the tree's cumulative spent points to have
  // already reached that tier's threshold (spent anywhere in the tree —
  // typically in earlier, more generic tiers) before its first rank can be
  // bought. Tier 1 is always open.
  function tierThreshold(skillKey, tier) { return (TIER_THRESHOLDS[skillKey] || [0])[Math.max(0, tier - 2)] ?? Infinity; }

  function tierLocked(skillKey, tier) { return tier > 1 && pointsSpent(skillKey) < tierThreshold(skillKey, tier); }

  function increase(skillKey, perkId) {
    const perk = findPerk(skillKey, perkId);
    if (!perk || pointsAvailable(skillKey) <= 0 || purchasedRank(skillKey, perkId) >= perk.maxRank) return false;
    if (purchasedRank(skillKey, perkId) === 0 && tierLocked(skillKey, perk.tier)) return false;
    if (worldBuild) {
      preferredOrder[skillKey] = [...(activeOrder[skillKey] || []), perkId];
      reconcileTree(skillKey);
    } else ranks[skillKey][perkId] = purchasedRank(skillKey, perkId) + 1;
    persist();
    render();
    return true;
  }

  function decrease(skillKey, perkId) {
    if (purchasedRank(skillKey, perkId) <= 0) return false;
    if (worldBuild) {
      const order = [...(activeOrder[skillKey] || [])]; // A manual refund authors a new plan from the currently affordable tree.
      order.splice(order.lastIndexOf(perkId), 1);
      preferredOrder[skillKey] = order;
      reconcileTree(skillKey);
      preferredOrder[skillKey] = [...activeOrder[skillKey]]; // Discard ranks made ineligible by this refund.
    } else ranks[skillKey][perkId] -= 1;
    persist();
    render();
    return true;
  }

  function resetTree(skillKey) {
    if (!ranks[skillKey]) return;
    ranks[skillKey] = {};
    preferredOrder[skillKey] = [];
    activeOrder[skillKey] = [];
    persist();
    render();
  }

  // ── Combat helper consumed directly by game.js's damageCreature ──────
  function combatDamageMultiplier(dmgOpts = {}, readRank) {
    const explicitReader = typeof readRank === 'function'; // NPC profiles supply their own rank reader; never borrow the local loadout.
    if (!explicitReader) readRank = id => purchasedRank('combat', id);
    let mul = 1 + readRank('empowerRawDamage') * 0.08;
    if (dmgOpts?.category === 'quickAttack') mul *= 1 + readRank('empowerQuickAttacks') * 0.08;
    if (dmgOpts?.category === 'defensiveHold') mul *= 1 + readRank('empowerDefensiveAttacks') * 0.08;
    if (dmgOpts?.heavy) mul *= 1 + readRank('empowerHeavyAttacks') * 0.08;
    if (!explicitReader && !dmgOpts?.trinketAttackPerksApplied) {
      const trinkets = window.TrinketSystem; // Direct-hit adapter may have already grouped these ranks with direct trinkets.
      const keys = trinkets?.damagePerkChannels?.(dmgOpts);
      if (keys) mul *= trinkets.combinedStatMultiplier(window.Combat?.deps?.player, keys);
    }
    return mul;
  }

  function footingDamageMultiplier(dmgOpts = {}) {
    const purchased = 1 + purchasedRank('combat', 'increaseFootingDamage') * .10;
    if (dmgOpts?.trinketAttackPerksApplied) return purchased; // The hit already carries its complete additive equipment Footing factor.
    const trinkets = window.TrinketSystem;
    const keys = trinkets?.damagePerkChannels?.(dmgOpts);
    if (!keys) return purchased;
    const player = window.Combat?.deps?.player;
    const healthGear = trinkets.combinedStatMultiplier(player, keys); // Unwrapped hits already inherited this part through combatDamageMultiplier.
    return purchased * trinkets.combinedStatMultiplier(player, [...keys, 'perk:increaseFootingDamage']) / healthGear;
  }


  // Enemy combat builds use the live player tree, point budget and tier gates.
  // Priority lists are highest-first: locked perks are skipped until affordable.
  const ENEMY_COMBAT_CLASSES = Object.freeze({
    bruiser: {
      quick: ["exhaustCutter","crushingCorner","balanceBreaker","bloodiedResolve"], chargeChance: 0.65, counterChance: 0.10,
      comboPools: [["comboStandardOpener","comboBroadStrike","comboBroadStrike"],["comboWhirl","comboDoubleStrike","comboWhirl"],["comboGroundbreaker","comboCrushingStrike","comboCyclone"]], wool: 'heavy', clothingCoverage: 0.87,
      masteryStats: ["damageMul","knockbackMul"], masteryAfflictions: ["bruisedHealth","congealedHealth","shatteredStamina","woundedStamina","bleedingHealth"],
      priority: ['empowerOffensiveDebuffs', 'empowerDamageEffects', 'empowerHeavyAttacks', 'empowerQuickAttacks', 'increaseFootingDamage', 'increaseAoe', 'increaseFootingResistance', 'empowerRawDamage', 'increaseHealth', 'increaseStamina'],
    },
    assassin: {
      quick: ["backstabFlick","backstabFlick","backstabFlick","mercySpike","opportunistJab"], chargeChance: 0.15, counterChance: 0.25, flurryShare: 0.85, flurryChance: 0.65,
      comboPools: [["comboRapidOpener","comboRapidOpener","comboAdvancingStrike"],["comboTripleStrike","comboDoubleStrike","comboDrivingStrike"],["comboFinalBarrage","comboFinalBarrage","comboStandardFinisher"]], wool: 'light', clothingCoverage: 0.25,
      masteryStats: ["lungeMul","staminaCostMul","rangeMul"], masteryAfflictions: ["bleedingHealth","poisonedHealth","infectedStamina","windedStamina","shatteredStamina"],
      priority: ['empowerDamageEffects', 'empowerOffensiveDebuffs', 'empowerQuickAttacks', 'increaseLungeDistance', 'reduceStaminaUse', 'increaseFootingDamage', 'empowerRawDamage', 'increaseStamina', 'increaseHealth'],
    },
    guardian: {
      quick: ["retaliator","groundingStrike","balanceBreaker","exhaustCutter"], chargeChance: 0.3, counterChance: 0.85,
      comboPools: [["comboBroadStrike","comboStandardOpener"],["comboWhirl","comboStandardFollowUp","comboDrivingStrike"],["comboGroundbreaker","comboCyclone","comboGroundbreaker"]], wool: 'heavy', clothingCoverage: 0.92,
      masteryStats: ["staminaCostMul","knockbackMul","rangeMul"], masteryAfflictions: ["windedStamina","shatteredStamina","woundedStamina","infectedStamina","bruisedHealth"],
      priority: ['empowerOffensiveDebuffs', 'empowerDamageEffects', 'empowerDefensiveAttacks', 'empowerHeavyAttacks', 'increaseFootingResistance', 'reduceStaminaUse', 'increaseFootingDamage', 'increaseHealth', 'increaseStamina', 'empowerRawDamage'],
    },
    duelist: {
      quick: ["mercySpike","opportunistJab","crossStrike","reelingStrike","backstabFlick","retaliator"], chargeChance: 0.35, counterChance: 0.50, flurryShare: 0.45, flurryChance: 0.42,
      comboPools: [["comboStandardOpener","comboRapidOpener","comboAdvancingStrike"],["comboDoubleStrike","comboStandardFollowUp","comboDrivingStrike"],["comboCrushingStrike","comboFinalBarrage","comboStandardFinisher"]], wool: 'light', clothingCoverage: 0.55,
      masteryStats: ["rangeMul","staminaCostMul","damageMul"], masteryAfflictions: ["bleedingHealth","woundedStamina","windedStamina","bruisedHealth"],
      priority: ['empowerDamageEffects', 'empowerOffensiveDebuffs', 'empowerQuickAttacks', 'empowerDefensiveAttacks', 'reduceStaminaUse', 'increaseLungeDistance', 'increaseFootingResistance', 'increaseStamina', 'empowerRawDamage', 'increaseHealth'],
    },
    vanguard: {
      quick: ["exhaustCutter","momentumBreaker","groundingStrike","crushingCorner","balanceBreaker"], chargeChance: 0.5, counterChance: 0.20,
      comboPools: [["comboAdvancingStrike","comboBroadStrike","comboBroadStrike"],["comboDrivingStrike","comboWhirl","comboWhirl"],["comboCyclone","comboCyclone","comboGroundbreaker"]], wool: 'heavy', clothingCoverage: 0.83,
      masteryStats: ["lungeMul","knockbackMul","damageMul"], masteryAfflictions: ["bruisedHealth","woundedStamina","shatteredStamina","congealedHealth"],
      priority: ['empowerOffensiveDebuffs', 'empowerDamageEffects', 'empowerHeavyAttacks', 'increaseAoe', 'increaseLungeDistance', 'increaseFootingDamage', 'increaseHealth', 'empowerRawDamage', 'increaseStamina'],
    },
  }); // Shared class templates used only during enemy generation.

  function enemyCombatLevel(rankName, dangerTier, mineEnemy = false) {
    const tier = Math.max(0, Math.min(mineEnemy ? 10 : 7, Math.floor(Number(dangerTier) || 0))); // Uses the existing danger rating, not the player's current level.
    const rankBonus = rankName === 'captain' ? 4 : rankName === 'lieutenant' ? 2 : rankName === 'flasker' ? 1 : 0; // Rank remains independent of combat class.
    const cap = Math.max(1, Number(window.SkillSystem?.MAX_LEVEL) || 20); // Same level ceiling as the player.
    const progress = Math.min(20, 2 + Math.round(tier * (mineEnemy ? 1.4 : 2)) + rankBonus);
    return Math.max(1, Math.min(cap, Math.round(progress * cap / 20)));
  }

  function enemyCombatRandom(seed, fallback = Math.random) {
    if (seed == null) return fallback;
    const seedText = 'enemy-combat:' + String(seed); // Separate from terrain and appearance randomness.
    const shared = window.WildernessMapGenerator?.makeRng?.(seedText) || window.EnemyLoadoutRules?.seedRandom?.(seedText); // Reuse the existing deterministic world RNG.
    if (typeof shared === 'function') return shared;
    let state = 2166136261; // Deterministic fallback for standalone tools and tests without the map generator.
    for (const ch of seedText) state = Math.imul(state ^ ch.charCodeAt(0), 16777619) >>> 0;
    return () => {
      state = (state + 0x6D2B79F5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), state | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rollEnemyCombatClass(random = Math.random) {
    const ids = Object.keys(ENEMY_COMBAT_CLASSES); // Uniform class roll per fighter, independent of faction or rank.
    return ids[Math.min(ids.length - 1, Math.max(0, Math.floor((Number(random()) || 0) * ids.length)))];
  }

  function enemyQuickAttack(combatClass, random = Math.random) {
    const pool = ENEMY_COMBAT_CLASSES[combatClass]?.quick; // Only existing executable NPC techniques are included.
    if (!pool) return null;
    return pool[Math.min(pool.length - 1, Math.max(0, Math.floor((Number(random()) || 0) * pool.length)))];
  }

  function enemyComboManeuvers(combatClass, random = Math.random) {
    const catalog = window.ComboManeuvers, template = ENEMY_COMBAT_CLASSES[combatClass]; // Selection occurs once during generation, never in combat AI.
    if (!catalog || !template) return null;
    return catalog.roles.map((role, index) => {
      const pool = template.comboPools[index].filter(id => catalog.get(id)?.role === role);
      return pool[Math.min(pool.length-1,Math.max(0,Math.floor((Number(random())||0)*pool.length)))] || catalog.defaults[index];
    });
  }

  function enemyHeldAttack(combatClass, random = Math.random) {
    const template = ENEMY_COMBAT_CLASSES[combatClass] || ENEMY_COMBAT_CLASSES.duelist; // A single unlocked held slot is filled by the class's weighted choice.
    const roll=random(); // Single spawn-time roll; the offensive remainder is split by the class.
    if (roll < template.counterChance) return 'counterShield';
    return roll < template.counterChance+(1-template.counterChance)*(template.flurryShare||0) ? 'acceleratingFlurry' : 'chargedBreaker';
  }

  function buildEnemyCombatProfile(combatClass, level, loadout = {}, attackTag = '', rangedWeaponKey = null) {
    const template = Object.hasOwn(ENEMY_COMBAT_CLASSES, combatClass) ? ENEMY_COMBAT_CLASSES[combatClass] : ENEMY_COMBAT_CLASSES.duelist; // Unknown authored classes use the versatile default.
    const budget = pointEntitlementAtLevel('combat', level); // Same entitlement as a player of this level.
    const owned = {}; // Purchased enemy ranks; never written to the player's ranks object.
    const resources = window.ResourceSystem; // Real melee and projectile status definitions, not duplicate affliction tables.
    const meleeBonuses = resources?.afflictionBonusesForTag?.(attackTag) || {};
    const ranged = rangedWeaponKey && window.RangedWeapons?.config?.[rangedWeaponKey]; // Only registered, equipped ranged weapons can contribute another affliction family.
    const rangedBonuses = ranged ? (ranged.afflictionBonuses || resources?.afflictionBonusesForTag?.(ranged.damageType || 'sharp') || {}) : {};
    const attackFamilies = new Set([...Object.keys(meleeBonuses), ...Object.keys(rangedBonuses)].map(id => {
      const definition = resources?.AFFLICTIONS?.[id]; // Alias projectiles use the real stored status family.
      return resources?.AFFLICTIONS?.[definition?.rangedAliasFor]?.family || definition?.family;
    }));
    const combo = window.Combat?.comboData?.[loadout.tap1]; // Player-authored combo finishers can also be Heavy attacks.
    const hasHeavyCombo = Array.isArray(combo) ? combo.some(step => step.heavy === true) : ['swingCombo', 'pokeCombo'].includes(loadout.tap1);
    const usable = perk => {
      if (perk.id === 'increaseLootQuality') return false;
      if (perk.id === 'empowerQuickAttacks') return Object.values(ENEMY_COMBAT_CLASSES).some(template => template.quick.includes(loadout.tap2)) || !!window.Combat?.quickAttackData?.TECHNIQUES?.[loadout.tap2];
      if (perk.id === 'empowerDefensiveAttacks') return loadout.hold2 === 'counterShield';
      if (perk.id === 'empowerHeavyAttacks') return ['chargedBreaker','acceleratingFlurry'].includes(loadout.hold1) || hasHeavyCombo;
      const family = {empowerDamageEffects:'damage', empowerControlEffects:'control', empowerOffensiveDebuffs:'offensiveDebuff', empowerDefensiveDebuffs:'defensiveDebuff'}[perk.id];
      return !family || attackFamilies.has(family);
    };
    const order = [...new Set([...template.priority, ...TREES.combat.map(perk => perk.id)])]
      .map(id => findPerk('combat', id)).filter(perk => perk && usable(perk)); // Fall back to other useful legal ranks once a preferred path is exhausted.
    let spent = 0; // Used for the exact same tier thresholds as player purchases.
    while (spent < budget) {
      const perk = order.find(p => (owned[p.id] || 0) < p.maxRank && (p.tier === 1 || spent >= tierThreshold('combat', p.tier)));
      if (!perk) break;
      owned[perk.id] = (owned[perk.id] || 0) + 1;
      spent++;
    }
    const getRank = id => owned[id] || 0; // Spawn-time rank reader for cached geometry and resource modifiers.
    return {
      combatClass: Object.hasOwn(ENEMY_COMBAT_CLASSES, combatClass) ? combatClass : 'duelist',
      combatLevel: level, combatPerks: Object.freeze(owned), combatPerkPointsSpent: spent,
      combatPerkModifiers: Object.freeze({
        health: 1 + getRank('increaseHealth') * 0.08,
        stamina: 1 + getRank('increaseStamina') * 0.08,
        staminaCost: 1 - Math.min(0.6, getRank('reduceStaminaUse') * 0.08),
        footingDamage: 1 + getRank('increaseFootingDamage') * 0.10,
        footingResistance: 1 - Math.min(0.6, getRank('increaseFootingResistance') * 0.08),
        lunge: 1 + getRank('increaseLungeDistance') * 0.12,
        aoe: 1 + getRank('increaseAoe') * 0.10,
        chargeChance: template.chargeChance,
        flurryChance: template.flurryChance ?? template.chargeChance,
        comboDamage: combatDamageMultiplier({}, getRank),
        quickDamage: combatDamageMultiplier({category:'quickAttack'}, getRank),
        heavyDamage: combatDamageMultiplier({heavy:true}, getRank),
        defensiveDamage: combatDamageMultiplier({category:'defensiveHold'}, getRank),
      }),
    };
  }

  // All explicit NPC-origin direct hits (including arrows and faction fights)
  // enter the same gameplay hit adapters. Only the attacker's own build applies.
  function scaleEnemyCombatHit(attacker, amount, options = {}) {
    const mods = attacker?.def?.combatPerkModifiers; // Cached spawn profile, absent for ordinary animals and authored bosses.
    if (!mods || attacker === window.Combat?.deps?.player) return null;
    options ||= {}; // Some legacy damage callers explicitly pass null instead of omitting options.
    let damageMul = options.enchantmentSlot === 'tap2' || options.category === 'quickAttack' ? mods.quickDamage
      : options.enchantmentSlot === 'hold2' || options.category === 'defensiveHold' ? mods.defensiveDamage : mods.comboDamage;
    if (options.heavy || options.perkHeavy) damageMul *= mods.heavyDamage / mods.comboDamage; // Heavy is an independent perk channel, as in the player's damage helper.
    const priorFooting = Number(options.footingDamageMultiplier); // Preserve zero for arrows and other explicitly footing-free attacks.
    return { amount: amount * damageMul, options: { ...options, footingDamageMultiplier: (Number.isFinite(priorFooting) ? priorFooting : 1) * mods.footingDamage } };
  }

  // ── Save/load — the character remembers choices, the world earns points ──
  function serialize() { return JSON.parse(JSON.stringify(ranks)); }

  function serializePlan() {
    return Object.fromEntries(Object.keys(TREES).map(key => [key, [...(preferredOrder[key] || [])]]));
  }

  function persist() {
    window.Combat?.playerAttackReach?.invalidate?.();
    if (!worldBuild) return deps?.savePerkProgress?.(serialize());
    const desiredRanks = {}; // Keep the old rank-map field compatible without truncating the future build.
    for (const key of Object.keys(TREES)) {
      desiredRanks[key] = {};
      for (const id of preferredOrder[key] || []) desiredRanks[key][id] = (desiredRanks[key][id] || 0) + 1;
    }
    deps?.savePerkProgress?.(desiredRanks, serializePlan());
  }

  function normalizePlan(skillKey, plan, legacyRanks) {
    const tree = TREES[skillKey]; // Current catalog validates both legacy rank maps and ordered plans.
    const source = Array.isArray(plan) ? plan : [...tree].sort((a, b) => a.tier - b.tier).flatMap(perk =>
      Array(Math.max(0, Math.min(perk.maxRank, Math.floor(Number(legacyRanks?.[perk.id]) || 0)))).fill(perk.id));
    const counts = new Map(); // Cap each saved choice at the currently authored maximum.
    const order = [];
    for (const id of source) {
      const perk = findPerk(skillKey, id);
      if (!perk || (counts.get(id) || 0) >= perk.maxRank) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
      order.push(id);
    }
    return order;
  }

  function reconcileTree(skillKey) {
    window.Combat?.playerAttackReach?.invalidate?.();
    if (!TREES[skillKey]) return;
    ranks[skillKey] = {};
    activeOrder[skillKey] = [];
    const budget = pointsEarned(skillKey); // Never apply more purchased ranks than the current world's earned points.
    const remaining = [...(preferredOrder[skillKey] || [])]; // Recheck the earliest blocked choice after each prerequisite purchase.
    while (remaining.length && activeOrder[skillKey].length < budget) {
      const index = remaining.findIndex(id => {
        const perk = findPerk(skillKey, id);
        return perk && purchasedRank(skillKey, id) < perk.maxRank &&
          (purchasedRank(skillKey, id) > 0 || !tierLocked(skillKey, perk.tier));
      });
      if (index < 0) break;
      const [id] = remaining.splice(index, 1); // A budget increase extends the same deterministic sequence, even for outdated plans.
      ranks[skillKey][id] = purchasedRank(skillKey, id) + 1;
      activeOrder[skillKey].push(id);
    }
  }

  function reconcileEarnedPoints(skillKey) {
    if (!worldBuild || !TREES[skillKey]) return;
    reconcileTree(skillKey);
    render();
  }

  function restorePreferredBuild(playerData = {}) {
    worldBuild = true;
    for (const key of Object.keys(TREES)) {
      preferredOrder[key] = normalizePlan(key, playerData.perkPlan?.[key], playerData.perkRanks?.[key]);
      reconcileTree(key);
    }
    render(); // Merely entering a lower-level world must never overwrite the character's full plan.
  }

  // Raw rank restoration remains available for standalone simulation/test fixtures.
  // Live world loading always calls restorePreferredBuild instead.
  function restore(playerData = {}) {
    window.Combat?.playerAttackReach?.invalidate?.();
    worldBuild = false;
    const saved = playerData.perkRanks && typeof playerData.perkRanks === 'object' ? playerData.perkRanks : {};
    for (const skillKey of Object.keys(TREES)) {
      ranks[skillKey] = {};
      const savedSkill = saved[skillKey] && typeof saved[skillKey] === 'object' ? saved[skillKey] : {};
      TREES[skillKey].forEach(perk => {
        const value = Math.max(0, Math.min(perk.maxRank, Math.floor(Number(savedSkill[perk.id]) || 0)));
        if (value > 0) ranks[skillKey][perk.id] = value;
      });
    }
    render(); // Not persisted here — the caller's own load already has the authoritative save.
  }

  // ── UI ─────────────────────────────────────────────────────────────
  const TREE_META = {
    combat: { label: 'Combat', icon: '⚔️' },
    alchemy: { label: 'Alchemy', icon: '⚗️' },
    foraging: { label: 'Foraging', icon: '🌿' },
    fishing: { label: 'Fishing', icon: '🎣' },
    mining: { label: 'Mining', icon: '⛏️' },
    farming: { label: 'Farming', icon: '🌾' },
    cooking: { label: 'Cooking', icon: '🍲' },
  };
  const openTrees = new Set();

  function confirmPlanReplacement(skillKey) {
    const deferred = worldBuild ? (preferredOrder[skillKey]?.length || 0) - pointsSpent(skillKey) : 0; // Protect ranks that are invisible at this world's current level.
    return deferred <= 0 || !window.confirm || window.confirm(
      `Replace this character's remembered ${TREE_META[skillKey].label} build? This discards ${deferred} not-yet-earned rank(s) in every world.`);
  }

  function render() {
    const container = document.getElementById('perkTrees');
    if (!container) return;
    container.innerHTML = Object.keys(TREES).map(skillKey => {
      const meta = TREE_META[skillKey];
      const earned = pointsEarned(skillKey), spent = pointsSpent(skillKey), available = pointsAvailable(skillKey);
      const isOpen = openTrees.has(skillKey);
      const remembered = worldBuild ? Math.max(0, (preferredOrder[skillKey]?.length || 0) - spent) : 0; // Mobile-visible deferred build diagnostics.
      const tiers = [...new Set(TREES[skillKey].map(p => p.tier))].sort((a, b) => a - b);
      const body = tiers.map(tier => {
        const locked = tierLocked(skillKey, tier);
        const perkRows = TREES[skillKey].filter(p => p.tier === tier).map(perk => {
          const current = purchasedRank(skillKey, perk.id);
          const bonus = bonusRank(skillKey, perk.id); // Shown separately so equipment ranks never look like spent points.
          const pending = worldBuild ? Math.max(0, (preferredOrder[skillKey] || []).filter(id => id === perk.id).length - current) : 0; // Reveal the specific remembered choices on mobile.
          const maxed = current >= perk.maxRank;
          const rowLocked = locked && current === 0;
          return `<div class="perk-row${maxed ? ' maxed' : ''}${rowLocked ? ' locked' : ''}" data-perk="${perk.id}">
            <div class="perk-copy"><div class="perk-name">${perk.name}</div><div class="perk-desc">${current > 0 ? perk.desc(current) : `Rank 1: ${perk.desc(1)}`}</div></div>
            <button type="button" class="perk-btn" data-perk-action="dec" data-skill="${skillKey}" data-perk-id="${perk.id}" ${current <= 0 ? 'disabled' : ''}>−</button>
            <span class="perk-rank">${current}/${perk.maxRank}${bonus > 0 ? ` <span title="Bonus ranks from equipped trinkets">+${bonus}</span>` : ''}${pending ? ` <small title="Remembered, not yet earned">(+${pending} planned)</small>` : ''}</span>
            <button type="button" class="perk-btn" data-perk-action="inc" data-skill="${skillKey}" data-perk-id="${perk.id}" ${(maxed || available <= 0 || rowLocked) ? 'disabled' : ''}>+</button>
          </div>`;
        }).join('');
        const tierLabel = tier === 1 ? 'Tier 1 — Foundations' : `Tier ${tier}${locked ? ` — locked (spend ${tierThreshold(skillKey, tier)} points in this tree)` : ''}`;
        return `<div class="perk-tier${locked ? ' locked' : ''}"><div class="perk-tier-label">${tierLabel}</div>${perkRows}</div>`;
      }).join('');
      return `<div class="perk-tree${isOpen ? ' open' : ''}" data-tree="${skillKey}">
        <button type="button" class="perk-tree-head" data-perk-toggle="${skillKey}" data-ctrl-group-open aria-expanded="${isOpen}">
          <span class="skill-icon">${meta.icon}</span>
          <span class="perk-tree-title">${meta.label} Perks</span>
          <span class="perk-tree-points">${available} pt${available === 1 ? '' : 's'} available (${spent}/${earned} spent)</span>
          <span class="perk-tree-caret">▶</span>
        </button>
        <div class="perk-tree-body">${remembered ? `<div class="perk-tier-label">${remembered} remembered rank(s) will unlock automatically. Editing this tree replaces its remembered setup.</div>` : ''}${body}<button type="button" class="perk-tree-reset" data-perk-reset="${skillKey}">Reset ${meta.label} perks</button></div>
      </div>`;
    }).join('');
    container.querySelectorAll('[data-perk-toggle]').forEach(button => button.addEventListener('click', () => {
      const key = button.dataset.perkToggle;
      openTrees.has(key) ? openTrees.delete(key) : openTrees.add(key);
      render();
    }));
    container.querySelectorAll('[data-perk-action]').forEach(button => button.addEventListener('click', () => {
      const { perkAction, skill, perkId } = button.dataset;
      if (!confirmPlanReplacement(skill)) return;
      if (perkAction === 'inc') increase(skill, perkId); else decrease(skill, perkId);
    }));
    container.querySelectorAll('[data-perk-reset]').forEach(button => button.addEventListener('click', () => {
      const skill = button.dataset.perkReset;
      if (confirmPlanReplacement(skill)) resetTree(skill);
    }));
  }

  window.PerkSystem = {
    TREES,
    init, restore, restorePreferredBuild, reconcileEarnedPoints, serialize, serializePlan,
    rank, purchasedRank, bonusRank, registerBonusRankProvider, totalRankCapacity, maxPointsForSkill, pointEntitlementAtLevel, pointsGrantedAtLevel,
    pointsEarned, pointsSpent, pointsAvailable,
    increase, decrease, resetTree,
    combatDamageMultiplier, footingDamageMultiplier,
    ENEMY_COMBAT_CLASSES, enemyCombatLevel, enemyCombatRandom, rollEnemyCombatClass, enemyQuickAttack, enemyComboManeuvers, enemyHeldAttack, buildEnemyCombatProfile, scaleEnemyCombatHit,
    render,
  };
})();
