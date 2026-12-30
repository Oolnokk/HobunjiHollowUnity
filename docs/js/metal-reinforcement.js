// Reforge ranks (vertical power) and structural-metal combat profiles (horizontal
// specialization). Shared by the smith, foundry, gear cards, combat and enemy scaling.
//
// Four independent axes describe a crafted weapon:
//   - structural metal  -> MATERIAL_PROFILES: combat-only bonuses/penalties, never power
//   - reforge rank      -> multiplierAtRank: raw combat AND work-tool efficacy
//   - mastery           -> unchanged (game.js / combat-progression.js)
//   - plating           -> cosmetic only (metal-craft-shop.js)
// The saved record is { version: 3, rank } per item key; the forged metal is already
// encoded in the item definition, so it is never duplicated here. An item with no
// record is unreforged: rank only ever comes from a smith reforge.
(function (global) {
  'use strict';

  const RECORD_VERSION = 3; // gearInventory.toolReinforcement[itemKey] = { version: 3, rank }.
  const MIN_REINFORCEMENT_POWER = 0.75; // Rank 1 (unreforged) — the intended starting weapon and work efficacy.
  const MAX_REINFORCEMENT_POWER = 1.50; // Rank 24 (final Adamaercium reforge).
  const MAX_RANK = 23; // Zero-based internal rank; displayed as 1–24.
  // Records older than this may hold power granted by the removed metal-to-rank
  // conversion. Deliberately not RECORD_VERSION: a later format bump must never
  // reset ranks that players earned.
  const FIRST_TRUSTED_VERSION = 3;
  const REFORGE_LABOR_GOLD = 100; // First reforge's labor fee, on top of ore and structural bars.
  const REFORGE_LABOR_GROWTH = 1.15; // Compounds for each subsequent rank, before rounding to whole ganang.

  // One catalog entry per upgrade ore. `ranks` are zero-based internal ranks it
  // reforges into (display = rank + 1); `orePerRank` is the matching ore cost.
  // mineTier/floors/tradition are read by the mine and ruin-reward stages.
  const REFORGE_MATERIALS = Object.freeze([
    { key: 'phosphorus',  label: 'Phosphorus',  mineTier: 1,  floors: [1, 10],   ranks: [1, 2],        orePerRank: [5, 10],     tradition: null,      hex: '#D9D3B4', obtainable: true },
    { key: 'nickel',      label: 'Nickel',      mineTier: 2,  floors: [11, 20],  ranks: [3, 4],        orePerRank: [5, 10],     tradition: null,      hex: '#A9A48F', obtainable: true },
    { key: 'cobalt',      label: 'Cobalt',      mineTier: 3,  floors: [21, 30],  ranks: [5, 6],        orePerRank: [5, 10],     tradition: null,      hex: '#3D59AB', obtainable: true },
    { key: 'titanium',    label: 'Titanium',    mineTier: 4,  floors: [31, 40],  ranks: [7, 8],        orePerRank: [5, 10],     tradition: null,      hex: '#878681', obtainable: true },
    { key: 'zirconium',   label: 'Zirconium',   mineTier: 5,  floors: [41, 50],  ranks: [9, 10],       orePerRank: [5, 10],     tradition: null,      hex: '#BFB8A6', obtainable: true },
    { key: 'beryllium',   label: 'Beryllium',   mineTier: 6,  floors: [51, 60],  ranks: [11, 12],      orePerRank: [5, 10],     tradition: null,      hex: '#7FB89A', obtainable: true },
    { key: 'tothium',     label: 'Tothium',     mineTier: 7,  floors: [61, 70],  ranks: [13, 14, 15],  orePerRank: [5, 10, 15], tradition: 'tothal',  hex: '#9FD8F0', obtainable: true },
    { key: 'hronium',     label: 'Hronium',     mineTier: 8,  floors: [71, 80],  ranks: [16, 17, 18],  orePerRank: [5, 10, 15], tradition: 'hronal',  hex: '#E0602A', obtainable: true },
    { key: 'kanthium',    label: 'Kanthium',    mineTier: 9,  floors: [81, 90],  ranks: [19, 20, 21],  orePerRank: [5, 10, 15], tradition: 'kanthic', hex: '#3A2F4A', obtainable: true },
    { key: 'adamaercium', label: 'Adamaercium', mineTier: 10, floors: [91, 100], ranks: [22, 23],      orePerRank: [5, 10],     tradition: null,      hex: '#E8E2F4', obtainable: false }, // Sealed beyond floor 90.
  ].map(entry => Object.freeze({ ...entry, floors: Object.freeze(entry.floors), ranks: Object.freeze(entry.ranks), orePerRank: Object.freeze(entry.orePerRank) })));
  const MATERIAL_BY_KEY = Object.freeze(Object.fromEntries(REFORGE_MATERIALS.map(m => [m.key, m])));

  // Highest rank reachable while every obtainable ore exists (Kanthium III).
  const MAX_OBTAINABLE_RANK = Math.max(...REFORGE_MATERIALS.filter(m => m.obtainable).flatMap(m => m.ranks));

  // Structural metals: combat-only specialization. Multipliers; 1 = neutral.
  // staminaCost: attack stamina cost · attackSpeed: swing timing · directDamage:
  // health damage only (footing compensated) · footingDamage · sharpDamage/bluntDamage:
  // whole hit when the weapon's damage type matches · healthAffliction: health afflictions.
  const MATERIAL_PROFILES = Object.freeze({
    nativeCopper:    Object.freeze({ staminaCost: 0.85, directDamage: 0.90 }),
    lowTinBronze:    Object.freeze({ attackSpeed: 1.15, footingDamage: 0.85 }),
    tinBronze:       Object.freeze({}),
    highTinBronze:   Object.freeze({ sharpDamage: 1.15, bluntDamage: 0.85 }),
    arsenicalBronze: Object.freeze({ healthAffliction: 1.20, directDamage: 0.90 }),
    leadedBronze:    Object.freeze({ footingDamage: 1.20, staminaCost: 1.15 }),
  });
  const PROFILE_LABELS = Object.freeze({
    staminaCost: ['stamina cost', true], attackSpeed: ['attack speed', false], directDamage: ['direct damage', false],
    footingDamage: ['footing damage', false], sharpDamage: ['sharp damage', false], bluntDamage: ['blunt damage', false],
    healthAffliction: ['health affliction buildup', false],
  }); // [label, lowerIsBetter]

  const clampRank = rank => Math.max(0, Math.min(MAX_RANK, Math.floor(Number(rank) || 0)));
  const finitePositive = (value, fallback = 1) => (Number.isFinite(value) && value > 0 ? value : fallback);

  function multiplierAtRank(rank) {
    return MIN_REINFORCEMENT_POWER + (MAX_REINFORCEMENT_POWER - MIN_REINFORCEMENT_POWER) * clampRank(rank) / MAX_RANK;
  }
  function materialForRank(rank) {
    const r = clampRank(rank);
    return REFORGE_MATERIALS.find(m => m.ranks.includes(r)) || null; // Rank 0 = unreforged.
  }
  function rankLabel(rank) {
    const r = clampRank(rank);
    const material = materialForRank(r);
    return `Rank ${r + 1}` + (material ? ` · ${material.label}` : ' · Unreforged');
  }

  // Normalizes a saved record (or none) to the current version. Returns null for
  // non-metal items. Untrusted older records reset to unreforged.
  function normalize(baseMetalKey, saved, metalKeys) {
    if (!Array.isArray(metalKeys) || !metalKeys.includes(baseMetalKey)) return null;
    const trusted = Number(saved?.version) >= FIRST_TRUSTED_VERSION;
    return { version: RECORD_VERSION, rank: trusted ? clampRank(saved.rank) : 0 };
  }

  function status(baseMetalKey, saved, metalKeys) {
    const record = normalize(baseMetalKey, saved, metalKeys);
    if (!record) return null;
    const rank = record.rank;
    const material = materialForRank(rank);
    return {
      version: RECORD_VERSION, rank, displayRank: rank + 1, maxRank: MAX_RANK, maxObtainableRank: MAX_OBTAINABLE_RANK,
      multiplier: multiplierAtRank(rank), material: material?.key || null, label: rankLabel(rank),
    };
  }

  // The single next reforge. `baseBars` is what the item originally cost to forge;
  // the same number of the item's own structural bars is consumed on every reforge.
  function next(current, opts = {}) {
    if (!current || !Number.isInteger(current.rank)) return null;
    const cap = Math.min(MAX_RANK, Number.isInteger(opts.maxRank) ? opts.maxRank : MAX_OBTAINABLE_RANK);
    if (current.rank >= cap) return null;
    const rank = current.rank + 1; // Strictly one rank; never skip.
    const material = materialForRank(rank);
    if (!material) return null;
    const oreCount = material.orePerRank[material.ranks.indexOf(rank)];
    return {
      rank, displayRank: rank + 1, material: material.key, oreKey: material.key, oreCount,
      bars: Math.max(0, Math.ceil(Number(opts.baseBars) || 0)), gold: Math.round(REFORGE_LABOR_GOLD * REFORGE_LABOR_GROWTH ** (rank - 1)),
      multiplier: multiplierAtRank(rank), label: rankLabel(rank),
    };
  }

  // Forging cost no longer scales with metal: every structural metal is a sidegrade.
  function forgeBarCost(baseBars, metalKey, metalDefs) {
    const metalTier = Number(metalDefs?.[metalKey]?.tier);
    if (!Number.isInteger(metalTier) || metalTier < 1) return Infinity; // Non-structural metals still cannot forge tools.
    return Math.max(0, Math.ceil(Number(baseBars) || 0));
  }

  function totalOreToRank(rank) {
    let total = 0;
    for (let r = 1; r <= clampRank(rank); r++) {
      const m = materialForRank(r);
      total += m.orePerRank[m.ranks.indexOf(r)];
    }
    return total;
  }

  // ── Structural-metal combat profile ──────────────────────────────────────
  function materialProfile(metalKey) {
    const p = MATERIAL_PROFILES[metalKey] || {};
    const get = k => finitePositive(Number(p[k]), 1);
    return {
      staminaCost: get('staminaCost'), attackSpeed: get('attackSpeed'), directDamage: get('directDamage'),
      footingDamage: get('footingDamage'), sharpDamage: get('sharpDamage'), bluntDamage: get('bluntDamage'),
      healthAffliction: get('healthAffliction'),
    };
  }
  // Whole-hit multiplier for a damage type plus the health-only direct factor.
  function materialDamageFactor(metalKey, dmgType) {
    const p = materialProfile(metalKey);
    const typeMul = dmgType === 'sharp' ? p.sharpDamage : dmgType === 'blunt' ? p.bluntDamage : 1;
    return p.directDamage * typeMul;
  }
  function describeMaterial(metalKey) {
    const p = MATERIAL_PROFILES[metalKey] || {};
    const bonuses = [], penalties = [];
    for (const [key, value] of Object.entries(p)) {
      const [label, lowerIsBetter] = PROFILE_LABELS[key] || [key, false];
      const pct = Math.round((value - 1) * 100);
      if (!pct) continue;
      const text = `${pct > 0 ? '+' : '−'}${Math.abs(pct)}% ${label}`;
      ((pct < 0) === lowerIsBetter ? bonuses : penalties).push(text);
    }
    return { bonuses, penalties, neutral: !bonuses.length && !penalties.length };
  }

  // ── Lower-tier upgrade ore outside the mine and ruins ────────────────────
  // Ore-rich wilderness caves (cave-site-system.js), bandit chests
  // (bandit-camps.js) and buried treasure (wild-treasure.js) give ore from a
  // tier BELOW the unlocked mine tier, so earlier bands can be caught up on
  // without going back down. Nothing drops at mine tier 1.
  const LOWER_ORE_DROPS = Object.freeze({
    caveRocks: Object.freeze([2, 3]),    // Deposits per ore-rich cave.
    banditChest: Object.freeze({ chance: 0.35, quantity: Object.freeze([2, 4]) }),
    buriedChest: Object.freeze({ chance: 0.08, quantity: Object.freeze([2, 4]) }),
  });
  function rollLowerTierOreKey(random, mineTier = global.TownMine?.unlockedMineTier?.()) {
    const tier = Math.floor(Number(mineTier) || 1);
    const pool = REFORGE_MATERIALS.filter(m => m.obtainable && m.mineTier < tier);
    return pool.length ? pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))].key : null;
  }
  // One chest roll: { oreKey, itemKey, quantity }, or null on a miss / mine tier 1.
  function rollLowerTierOreDrop(source, random, mineTier) {
    const { chance, quantity: [min, max] } = LOWER_ORE_DROPS[source];
    if (random() >= chance) return null;
    const oreKey = rollLowerTierOreKey(random, mineTier);
    return oreKey ? { oreKey, itemKey: 'ore_' + oreKey, quantity: min + Math.floor(random() * (max - min + 1)) } : null;
  }

  global.MetalReinforcement = Object.freeze({
    LOWER_ORE_DROPS, rollLowerTierOreKey, rollLowerTierOreDrop,
    RECORD_VERSION, MIN_REINFORCEMENT_POWER, MAX_REINFORCEMENT_POWER, MAX_RANK, MAX_OBTAINABLE_RANK, REFORGE_LABOR_GOLD,
    REFORGE_MATERIALS, MATERIAL_BY_KEY, MATERIAL_PROFILES,
    multiplierAtRank, materialForRank, rankLabel, normalize, status, next,
    forgeBarCost, totalOreToRank, materialProfile, materialDamageFactor, describeMaterial,
  });
})(window);
