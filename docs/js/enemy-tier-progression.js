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
  global.EnemyTierProgression = Object.freeze({ MAX_TIER, DANGER_LABELS, REFORGE_RANKS_PER_TIER, clampTier, progressionStep, dangerBand, reforgeRank, weaponMultiplier });
})(window);
