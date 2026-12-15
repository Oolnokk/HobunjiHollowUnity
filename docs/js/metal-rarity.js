// Single rarity authority for ordinary structural-metal sources (buried chests,
// Gullet fish, Slagothim caravans, bandit weapons). Structural metals are combat
// sidegrades, so nothing is gated: every metal always has a nonzero chance, and
// progression only flattens the curve so the rarer alloys turn up more often.
(function (global) {
  'use strict';

  // Weights by rarity index (METAL_DEFS tier order: copper ... leaded bronze).
  const EARLY_WEIGHTS = Object.freeze([45, 25, 15, 8, 5, 2]);
  const LATE_WEIGHTS = Object.freeze([24, 19, 17, 15, 13, 12]);
  const MINE_TIER_SHARE = 0.5; // Progress blends deepest unlocked mine tier and Town Value equally.
  const MAX_PROGRESS_TIER = 9; // Mine tiers 1..10 and Town Value 0..9 both map onto 0..1.
  const BONUS_PROGRESS = 0.35; // "Bonus" rolls (lockpick bonuses, rare stock) behave as if this much further along.

  const clamp01 = v => Math.max(0, Math.min(1, Number(v) || 0));

  // 0 = fresh world, 1 = deepest planar tiers and full Town Value.
  function worldProgress(ctx = {}) {
    if (Number.isFinite(ctx.progress)) return clamp01(ctx.progress);
    const mine = global.TownMine;
    const mineTier = Number.isFinite(ctx.mineTier) ? ctx.mineTier : (mine?.unlockedMineTier?.() ?? 1);
    const townValue = Number.isFinite(ctx.townValue) ? ctx.townValue : (mine?.getTownValue?.() ?? 0);
    return clamp01(MINE_TIER_SHARE * (mineTier - 1) / MAX_PROGRESS_TIER + (1 - MINE_TIER_SHARE) * townValue / MAX_PROGRESS_TIER);
  }

  function weightAt(index, count, progress) {
    // Stretch the six-entry tables over any catalog length so an edited metal list still works.
    const pos = count > 1 ? index * (EARLY_WEIGHTS.length - 1) / (count - 1) : 0;
    const lo = Math.floor(pos), hi = Math.min(EARLY_WEIGHTS.length - 1, lo + 1), f = pos - lo;
    const early = EARLY_WEIGHTS[lo] + (EARLY_WEIGHTS[hi] - EARLY_WEIGHTS[lo]) * f;
    const late = LATE_WEIGHTS[lo] + (LATE_WEIGHTS[hi] - LATE_WEIGHTS[lo]) * f;
    return early + (late - early) * progress;
  }

  // metalKeys must be in rarity order (VERDIGRIS_METAL_KEYS).
  function weights(metalKeys, ctx = {}) {
    const keys = Array.isArray(metalKeys) ? metalKeys : [];
    const progress = clamp01(worldProgress(ctx) + (ctx.bonus ? BONUS_PROGRESS : 0));
    return keys.map((key, i) => [key, weightAt(i, keys.length, progress)]);
  }
  function chances(metalKeys, ctx = {}) {
    const w = weights(metalKeys, ctx);
    const total = w.reduce((s, [, v]) => s + v, 0) || 1;
    return Object.fromEntries(w.map(([k, v]) => [k, v / total]));
  }
  function pick(rnd, metalKeys, ctx = {}) {
    const w = weights(metalKeys, ctx);
    if (!w.length) return null;
    const total = w.reduce((s, [, v]) => s + v, 0);
    let roll = (typeof rnd === 'function' ? rnd() : Math.random()) * total;
    for (const [key, v] of w) { if ((roll -= v) < 0) return key; }
    return w[w.length - 1][0];
  }

  global.MetalRarity = Object.freeze({ EARLY_WEIGHTS, LATE_WEIGHTS, BONUS_PROGRESS, worldProgress, weights, chances, pick });
})(window);
