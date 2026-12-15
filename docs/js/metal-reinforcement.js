// Reforge ranks (vertical power) and structural-metal combat profiles (horizontal
// specialization). Shared by the smith, foundry, gear cards, combat and enemy scaling.
//
// Four independent axes describe a crafted weapon:
//   - structural metal  -> MATERIAL_PROFILES: combat-only bonuses/penalties, never power
//   - reforge rank      -> multiplierAtRank: raw combat AND work-tool efficacy
//   - mastery           -> unchanged (game.js / combat-progression.js)
//   - plating           -> cosmetic only (metal-craft-shop.js)
// The saved record is { version: 2, rank } per item key; the forged metal is already
// encoded in the item definition, so it is never duplicated here.
(function (global) {
  'use strict';

  const RECORD_VERSION = 2; // gearInventory.toolReinforcement[itemKey] = { version: 2, rank }.
  const MIN_REINFORCEMENT_POWER = 0.75; // Rank 1 (unreforged) — the intended starting weapon and work efficacy.
  const MAX_REINFORCEMENT_POWER = 1.50; // Rank 24 (final Adamaercium reforge).
  const MAX_RANK = 23; // Zero-based internal rank; displayed as 1–24.
  const LEGACY_GRADES_PER_METAL = 4; // Pre-v2 saves stored { metalKey, grade } on a six-metal, four-grade ladder.
  const LEGACY_EPSILON = 1e-9; // Avoids floating-point rounding granting an extra step during migration.
  const REFORGE_LABOR_GOLD = 20; // Smith's fee per reforge, on top of ore and structural bars.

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
  // Smallest rank whose power is at least `multiplier` — migration never nerfs.
  function rankForMultiplier(multiplier) {
    const raw = (Number(multiplier) - MIN_REINFORCEMENT_POWER) / (MAX_REINFORCEMENT_POWER - MIN_REINFORCEMENT_POWER) * MAX_RANK;
    return clampRank(Math.ceil(raw - LEGACY_EPSILON));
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

  // Pre-v2 strength, reproduced exactly from the old six-metal ladder so it can be
  // converted. `saved` is { metalKey, grade? } or null.
  function legacyMultiplier(baseMetalKey, saved, metalDefs, metalKeys) {
    if (!Array.isArray(metalKeys) || !metalDefs || metalKeys.length < 2) return null;
    const baseIndex = metalKeys.indexOf(baseMetalKey);
    if (baseIndex < 0) return null;
    const legacyMax = metalKeys.length * LEGACY_GRADES_PER_METAL - 1;
    const atLegacyRank = r => MIN_REINFORCEMENT_POWER + (MAX_REINFORCEMENT_POWER - MIN_REINFORCEMENT_POWER) * Math.max(0, Math.min(legacyMax, r)) / legacyMax;
    const savedIndex = metalKeys.indexOf(saved?.metalKey);
    const hasGrade = saved != null && saved.grade != null;
    const grade = Number(saved?.grade);
    const validGrade = hasGrade && Number.isInteger(grade) && grade >= 0 && grade < LEGACY_GRADES_PER_METAL;
    if (savedIndex >= baseIndex && validGrade) return atLegacyRank(savedIndex * LEGACY_GRADES_PER_METAL + grade);
    if ((!hasGrade && (savedIndex >= baseIndex || !saved)) || (!saved && baseIndex > 0)) {
      const metalIndex = savedIndex >= baseIndex ? savedIndex : baseIndex; // Ungraded gear fought at its metal's old flat strength.
      return 0.85 + Number(metalDefs[metalKeys[metalIndex]]?.tier) * 0.05;
    }
    return atLegacyRank(baseIndex * LEGACY_GRADES_PER_METAL); // Malformed: the forged metal's grade I, never less.
  }

  // Normalizes any saved record into a v2 record. Returns null for non-metal items.
  function migrate(baseMetalKey, saved, metalDefs, metalKeys) {
    if (!metalDefs?.[baseMetalKey] || !Array.isArray(metalKeys) || !metalKeys.includes(baseMetalKey)) return null;
    if (saved && Number(saved.version) === RECORD_VERSION) return { version: RECORD_VERSION, rank: clampRank(saved.rank) };
    const legacy = legacyMultiplier(baseMetalKey, saved, metalDefs, metalKeys);
    return { version: RECORD_VERSION, rank: legacy == null ? 0 : rankForMultiplier(legacy), migratedFrom: saved ? 'graded' : 'ungraded' };
  }

  function status(baseMetalKey, saved, metalDefs, metalKeys) {
    const record = migrate(baseMetalKey, saved, metalDefs, metalKeys);
    if (!record) return null;
    const rank = record.rank;
    const material = materialForRank(rank);
    return {
      version: RECORD_VERSION, rank, displayRank: rank + 1, maxRank: MAX_RANK, maxObtainableRank: MAX_OBTAINABLE_RANK,
      multiplier: multiplierAtRank(rank), material: material?.key || null, label: rankLabel(rank),
      legacy: !!record.migratedFrom && Number(saved?.version) !== RECORD_VERSION && saved != null,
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
      bars: Math.max(0, Math.ceil(Number(opts.baseBars) || 0)), gold: REFORGE_LABOR_GOLD,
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

  global.MetalReinforcement = Object.freeze({
    RECORD_VERSION, MIN_REINFORCEMENT_POWER, MAX_REINFORCEMENT_POWER, MAX_RANK, MAX_OBTAINABLE_RANK, REFORGE_LABOR_GOLD,
    REFORGE_MATERIALS, MATERIAL_BY_KEY, MATERIAL_PROFILES,
    multiplierAtRank, rankForMultiplier, materialForRank, rankLabel, legacyMultiplier, migrate, status, next,
    forgeBarCost, totalOreToRank, materialProfile, materialDamageFactor, describeMaterial,
  });
})(window);
