// Shared eight-step humanoid danger progression. Existing role-specific combat stays in CombatBandit.
(function (global) {
  'use strict';

  const MAX_TIER = 7; // Used by wilderness camps, bounty ratings, editor/arena selection, and shared humanoid combat.
  const DANGER_LABELS = Object.freeze(['Petty', 'Brazen', 'Notorious', 'Ruthless', 'Hardened', 'Deadly', 'Infamous', 'Dreaded']); // Eight distinct displayed camp/bounty dangers.
  const TIER_STEP_DIVISOR = 2; // Two danger tiers per new mastery rank.
  const REFORGE_RANKS_PER_TIER = 3; // Danger tier 0 = unreforged (0.75x) ... 7 = rank 22 (Kanthium III, the current obtainable cap).

  function clampTier(value) {
    const parsed = Number(value); // Sanitizes saved and editor-provided tier values before combat multipliers.
    return Number.isFinite(parsed) ? Math.max(0, Math.min(MAX_TIER, Math.floor(parsed))) : 0;
  }
  const TOWN_VALUE_AT_FULL_PROGRESS = 12; // Used by encounter and reward distributions, including the foundry's contribution.
  const BINOMIAL_COEFFICIENTS = Object.freeze([1, 7, 21, 35, 35, 21, 7, 1]); // Eight danger buckets for a seven-trial distribution.
  const RARE_TIER_SHARE = 0.01; // Uniform tail preserves every danger tier at every Town Value and distance.
  function townProgress(townValue = global.TownMine?.getTownValue?.() ?? 0) {
    const value = Number(townValue); // Invalid saves or absent progression stay at the fresh-world curve.
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value / TOWN_VALUE_AT_FULL_PROGRESS)) : 0;
  }
  function dangerWeights(baseTier, townValue) {
    const progress = townProgress(townValue); // Shift average danger, never eligibility.
    const geography = clampTier(baseTier) / MAX_TIER; // The existing entrance-distance tier remains the geographic input.
    const p = 1 - (1 - (0.08 + 0.62 * progress)) * (1 - 0.8 * geography); // Stronger town and more distant sites both increase mean danger.
    return BINOMIAL_COEFFICIENTS.map((c, i) => (1 - RARE_TIER_SHARE) * c * p ** i * (1 - p) ** (MAX_TIER - i) + RARE_TIER_SHARE / (MAX_TIER + 1));
  }
  function rollDangerTier(baseTier, random = Math.random, townValue, allowedTiers) {
    const weights = dangerWeights(baseTier, townValue); // Only evaluated when generating an encounter or posting, not on combat ticks.
    const allowed = Array.isArray(allowedTiers) ? new Set(allowedTiers.filter(t => Number.isInteger(t) && t >= 0 && t <= MAX_TIER)) : null; // Explicit easy/hard bounty slots retain their bounds.
    const choices = weights.map((weight, tier) => [tier, weight]).filter(([tier]) => !allowed || allowed.has(tier));
    if (!choices.length) return clampTier(baseTier);
    const total = choices.reduce((sum, [, weight]) => sum + weight, 0); // Normalize restricted bands without changing their relative odds.
    let roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0)) * total;
    for (const [tier, weight] of choices) { roll -= weight; if (roll < 0) return tier; }
    return choices[choices.length - 1][0];
  }
  function treasureWeights(earlyWeights, townValue) {
    const lateWeights = [0.25, 0.30, 0.28, 0.17]; // Full prosperity's Weathered / Reinforced / Ornate / Ancient probabilities.
    const progress = townProgress(townValue);
    return earlyWeights.map((weight, index) => weight + (lateWeights[index] - weight) * progress);
  }
  function rollPuzzleDifficulty(random = Math.random, townValue) {
    const progress = townProgress(townValue); // Five authored melody/trinket tiers, separate from eight combat danger tiers.
    const early = [0.48, 0.32, 0.14, 0.05, 0.01], late = [0.08, 0.17, 0.25, 0.30, 0.20];
    let roll = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
    for (let i = 0; i < early.length; i++) {
      roll -= early[i] + (late[i] - early[i]) * progress;
      if (roll < 0) return i + 1;
    }
    return 5;
  }
  function rewardProgress(encounterTier, townValue) {
    const prosperity = townProgress(townValue); // Used for non-encounter sources such as unguarded chests.
    if (!Number.isFinite(encounterTier)) return prosperity;
    const danger = clampTier(encounterTier) / MAX_TIER; // High-tier early enemies remain rewarding; easy enemies never match them.
    return danger + (1 - danger) * prosperity * 0.35;
  }
  function progressionStep(tier) { return Math.floor(clampTier(tier) / TIER_STEP_DIVISOR); }
  function dangerBand(tier) { return clampTier(tier) <= 3 ? 'easy' : 'hard'; }
  // Reforge-equivalent weapon power from danger tier alone. The weapon's metal is
  // validated (so unknown metals fall back to the caller's neutral path) but never
  // adds power: a copper and a leaded-bronze bandit of the same danger hit equally hard
  // before their metal's combat specialization is applied.
  function reforgeRank(tier) {
    const cap = global.MetalReinforcement?.MAX_OBTAINABLE_RANK ?? 21;
    return Math.min(cap, clampTier(tier) * REFORGE_RANKS_PER_TIER);
  }
  function weaponMultiplier(metalKey, tier, metalDefs, orderedMetalKeys) {
    if ((orderedMetalKeys?.indexOf?.(metalKey) ?? -1) < 0 || !metalDefs?.[metalKey]) return null;
    if (typeof global.MetalReinforcement?.multiplierAtRank !== 'function') return null;
    return global.MetalReinforcement.multiplierAtRank(reforgeRank(tier));
  }
  // Wildlife uses the same danger distribution as camps, with a bloodline rarity bias.
  const WILDLIFE_RARITY_FLOORS = Object.freeze({ Common:0, Distinctive:1, Striking:3, Rare:5, Exceptional:7 }); // Matches the existing hide/animal rarity labels.
  const CAPTAIN_RANK_CURVE = Object.freeze([1.28,1.27,1.26,1.245,1.23,1.215,1.2,1.18]); // Mirrors the authored bandit captain stat curve; no random weapon is needed.
  function wildlifeTier(kind, genotype, geographicTier, random = Math.random, townValue) {
    const genetics = global.CreatureGenetics; // Reuse the same rarity as butchered hides, including species aliases.
    const family = genetics?.SPECIES_ALIAS?.[kind] || kind;
    const rarity = genotype ? genetics?.sellValueFor?.(genotype, family)?.tier : 'Common';
    const floor = WILDLIFE_RARITY_FLOORS[rarity] ?? 0;
    return clampTier(Math.max(floor, rollDangerTier(geographicTier, random, townValue) + Math.floor((floor + 1) / 2)));
  }
  function motherHealth(tier) {
    return Math.max(1, Math.round(70 * CAPTAIN_RANK_CURVE[tier] * (1 + tier * .06))); // Shared Den/Herd-Mother baseline for ordinary mothers and veteran boss floors.
  }
  function veteranMotherHealthMultiplier(rank) {
    return 3 * Math.pow(1.4, Math.max(0, Math.min(3, Math.floor(Number(rank) || 1) - 1))); // Scarred begins at triple mother HP; subsequent ranks compound by 40%.
  }
  function wildlifeMasteryCap(tier, mother) {
    return mother ? Math.min(3, 1 + progressionStep(tier)) : Math.min(3, progressionStep(tier));
  }
  function wildlifeDefinition(def, opts, tile = 55) {
    if (!def || opts?.isCompanion || opts?.stableRole || opts?.isBandit) return def;
    const tiered = Number.isFinite(opts?.wildlifeTier); // Authored family member or a solitary veteran.
    const veteran = !!opts?.veteran;
    const mother = !veteran && !!(opts?.isDenMother || opts?.isHerdMother);
    if (!tiered && !veteran && !mother) return def;
    const tier = clampTier(opts?.wildlifeTier);
    const ground = !def.isFlyingSpecies && !def.swarm; // Guard Charge is a ground special, never an aerial or swarm move.
    const canCharge = ground && (mother || veteran || (tiered && def.attacks?.length > 0));
    if (!mother && !veteran && tier === 0 && !canCharge) return window.HipGrip?.withDefinition(opts?.creatureKey || def.creatureKey, def) || def;
    const result = { ...def }; // All changes belong to this individual, never the species catalog.
    if (!veteran && (mother || tier > 0)) {
      const captain = CAPTAIN_RANK_CURVE[tier] * (1 + tier * .06); // Captain-equivalent HP/Stamina independent of weapon.
      result.maxHealth = Math.max(1, Math.round(mother ? motherHealth(tier) : (Number(def.maxHealth) || 1) * (1 + tier * .08)));
      result.maxStamina = Math.max(1, Math.round(mother ? 46 * captain : (Number(def.maxStamina) || 1) * (1 + tier * .06)), Math.ceil((Number(def.attackStaminaCost) || 0) * 2));
      const grade = global.MetalReinforcement?.multiplierAtRank?.(reforgeRank(tier)); // Shared captain-grade offensive progression.
      const baseGrade = global.MetalReinforcement?.multiplierAtRank?.(0);
      const power = mother ? Math.max(1 + tier * .08, Number.isFinite(grade) && baseGrade > 0 ? grade / baseGrade : 1) : 1 + tier * .08;
      for (const key of Object.keys(def)) {
        if (/damage$/i.test(key) && typeof def[key] === 'number' && Number.isFinite(def[key]) && def[key] > 0) result[key] = Math.max(1, Math.round(def[key] * power));
      }
      if (mother && Number.isFinite(def.attackDamage) && def.attackDamage > 0) result.attackDamage = Math.max(result.attackDamage, Math.round(17 * captain * (1 + Math.min(5,2 + progressionStep(tier)) * .06) * (Number.isFinite(grade) ? grade : 1)));
    }
    if (veteran) {
      const multiplier = veteranMotherHealthMultiplier(opts.veteran.rank); // A floor, preserving stronger authored species/encounter HP instead of reducing it.
      result.maxHealth = Math.max(Number(def.maxHealth) || 1, Math.ceil(motherHealth(tier) * multiplier));
    }
    if (canCharge) {
      const native = Array.isArray(def.attacks) ? def.attacks : []; // Preserve every authored species attack, append only once.
      result.attacks = native.includes('guardCharge') || native.includes('mootCharge') ? native : [...native, 'guardCharge']; // Running Charge is Moot's native charge; do not dilute wild selection.
      result.attackDamage = Math.max(1, Number(result.attackDamage) || 8);
      result.attackRangePx = Math.max(1, Number(result.attackRangePx) || tile * .85);
      result.attackHalfConeRad = Math.max(.01, Number(result.attackHalfConeRad) || Math.PI / 4);
      result.attackStaminaCost = Math.max(1, Number(result.attackStaminaCost) || 10);
      result.attackCooldownS = Math.max(.1, Number(result.attackCooldownS) || 1.3);
      // Wild Guard Charge deals real damage in addition to its normal knockback.
      // A native positive value (e.g. Moot) remains authoritative; rear kick stays Footing-focused.
      if (!(Number(result.guardChargeDamage) > 0)) result.guardChargeDamage = Math.max(1, Math.round(result.attackDamage * .65)); // Only synthesize damage for a newly enabled or previously damage-less charge.
      if (mother && opts.isDenMother) {
        result.hostile = true; // The cave guardian must defend its clutch, even when its ordinary species is passive.
        result.aggroRangePx = Math.max(Number(result.aggroRangePx) || 0, tile * 4.5);
        result.leashRangePx = Math.max(Number(result.leashRangePx) || 0, tile * 4);
      }
    }
    const pooled = window.HipGrip?.withDefinition(opts?.creatureKey || def.creatureKey, result) || result;
    if (pooled !== result || pooled.attacks?.includes('hipGrip')) {
      pooled.attackDamage = Math.max(1, Number(pooled.attackDamage) || 8);
      pooled.attackRangePx = Math.max(1, Number(pooled.attackRangePx) || tile * .85);
      pooled.attackStaminaCost = Math.max(1, Number(pooled.attackStaminaCost) || 10);
      pooled.attackCooldownS = Math.max(.1, Number(pooled.attackCooldownS) || 1.3);
    }
    return pooled;
  }
  // Commit-time selector: don't fire the short ground charge at a ranged pellet target or from a tree.
  function chooseWildAttack(actor, distance, random = Math.random, target = null, options = null) {
    const attacks = actor?.def?.attacks; // No extra work on movement-only frames.
    if (!Array.isArray(attacks) || !attacks.length) return null;
    const family = Number.isFinite(actor.wildlifeTier) || actor.veteran || actor.isDenMother || actor.isHerdMother; // Do not change unrelated creature encounters.
    const canCharge = !family || (!actor.onBranch && !actor._cliffClimb && !actor.climbing && Number.isFinite(distance) && distance <= Math.max(Number(actor.def.attackRangePx) || 0, Number(actor.def.chargeEngageRangePx) || 0));
    const eligible = canCharge ? attacks : attacks.filter(id => id !== 'guardCharge' && id !== 'mootCharge'); // Both charge identities require ground engagement.
    let available=eligible.includes('hipGrip')&&(options?.excludeHipGrip||!window.HipGrip?.canStart(actor,target))?eligible.filter(id=>id!=='hipGrip'):eligible; // Full hips do not block other attacks.
    if(available.includes('rearKick')&&window.SharedHerdCombat?.fighting(actor)&&window.VoorgAssRearKick?.canUse(actor)===false)available=available.filter(id=>id!=='rearKick'); // Herd kicks share the existing signature cooldown, including player-facing fights.
    if(!available.length)return null;
    const roll = Number(random()) || 0;
    if (available.includes('hipGrip')) {
      // Prefer melee hip grip about 1-in-3 commits when a hip slot is free
      // (canStart already filtered full hips above); other attacks share rest.
      if (roll < 1/3) return 'hipGrip';
      const others = available.filter(id => id !== 'hipGrip');
      if (!others.length) return 'hipGrip';
      return others[Math.min(others.length - 1, Math.floor(((roll - 1/3) / (2/3)) * others.length))];
    }
    const index = Math.min(available.length - 1, Math.max(0, Math.floor(roll * available.length)));
    return available[index];
  }
  global.EnemyTierProgression = Object.freeze({ wildlifeTier, wildlifeMasteryCap, wildlifeDefinition, chooseWildAttack, WILDLIFE_RARITY_FLOORS, MAX_TIER, DANGER_LABELS, REFORGE_RANKS_PER_TIER, clampTier, townProgress, dangerWeights, rollDangerTier, treasureWeights, rollPuzzleDifficulty, rewardProgress, progressionStep, dangerBand, reforgeRank, weaponMultiplier });
})(window);
