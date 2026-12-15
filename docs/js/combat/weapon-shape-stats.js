// Per-weapon melee balance: shape stats plus the structural metal's combat-only
// specialization (MetalReinforcement.MATERIAL_PROFILES). Independent of reforge rank
// and mastery, which scale raw damage elsewhere (toolMetalMultiplier).
(function (global) {
  'use strict';
  const DEFAULT = Object.freeze({ power: 1, speed: 1, range: 1, efficiency: 1, attackPower: 12 }); // Neutral fallback for unregistered and unequipped shapes.
  const SHAPES = Object.freeze(Object.fromEntries(Object.entries({
    workhammer: { power: 1.25, speed: 0.90, range: 0.90, efficiency: 0.90 },
    hatchet: { power: 1.00, speed: 1.00, range: 1.00, efficiency: 1.00 },
    hoe: { power: 0.80, speed: 1.05, range: 0.90, efficiency: 1.15 }, // Farm-tool donor; available as a Foundry head/shaft despite its non-weapon standalone slot.
    fishingmace: { power: 1.05, speed: 0.95, range: 1.00, efficiency: 0.95 },
    fishingspear: { power: 0.90, speed: 1.15, range: 1.30, efficiency: 1.05 },
    pickshovel: { power: 1.10, speed: 0.85, range: 0.85, efficiency: 0.85 },
    warhammer: { power: 1.50, speed: 0.75, range: 1.00, efficiency: 0.80 },
    porakanekiGreatclub: { power: 1.60, speed: 0.65, range: 1.25, efficiency: 0.70, attackPower: 16 }, // Heavy head donor meaningfully alters the selected shaft's stats.
    harlyaoLongsword: { power: 1.10, speed: 1.05, range: 1.20, efficiency: 1.00 },
    harlyaoBroadsword: { power: 1.25, speed: 0.90, range: 1.15, efficiency: 0.90 },
    bshuakauitl: { power: 0.50, speed: 1.75, range: 1.25, efficiency: 1.20, attackPower: 18 },
    hachutuTorchStaff: { power: 0.50, speed: 1.75, range: 1.25, efficiency: 1.20 }, // Identical initial melee timings and reach to B'shuakauitl; no blowgun ranged role.
    grappleFlail: { power: 1.00, speed: 1.00, range: 1.00, efficiency: 1.00 }, // Explicit original neutral balance: modular rope donors inherit the same baseline as the standalone Grapple-Flail.
    bgungku: { power: 1.00, speed: 1.00, range: 1.00, efficiency: 1.00 }, // Editor-only unmapped donor remains explicitly neutral until assigned a gameplay shape.
    daggerSword: { power: 0.75, speed: 1.40, range: 0.80, efficiency: 1.20 },
    plainsSword: { power: 1.30, speed: 0.85, range: 1.20, efficiency: 0.85 },
    dagger: { power: 0.50, speed: 2.00, range: 0.25, efficiency: 1.40 },
    kylie: { power: 0.85, speed: 1.15, range: 1.15, efficiency: 1.05 },
    warCleaver: { power: 1.20, speed: 0.85, range: 1.00, efficiency: 0.90 },
  }).map(([key, values]) => [key, Object.freeze({ attackPower: DEFAULT.attackPower, ...values })]))); // Authored shape stats also supply an independent Attack Power without per-hit allocation.
  const HEAD_INFLUENCE = 0.5; // Foundry: half of each head multiplier's deviation from neutral modifies the shaft baseline.
  const finitePositive = (value, fallback = 1) => Number.isFinite(value) && value > 0 ? value : fallback;
  function forShape(shape) {
    return SHAPES[shape] || DEFAULT;
  }
  const METAL_SUFFIX = /_(nativeCopper|lowTinBronze|tinBronze|highTinBronze|arsenicalBronze|leadedBronze)$/;
  function metalKeyFor(key, definition) {
    return definition?.metalKey || global.ModularWeapons?.decode?.(key)?.metal || METAL_SUFFIX.exec(String(key || ''))?.[1] || null;
  }
  // Folds a metal's attack-speed and stamina-cost multipliers into shape stats, so
  // every consumer of speed/efficiency (player abilities, bandits, ranged) agrees.
  function withMaterial(stats, metalKey) {
    const profile = metalKey && global.MetalReinforcement?.materialProfile?.(metalKey);
    if (!profile || (profile.attackSpeed === 1 && profile.staminaCost === 1)) return stats;
    return { ...stats, speed: stats.speed * profile.attackSpeed, efficiency: stats.efficiency / profile.staminaCost };
  }
  function forKey(key, definition) {
    return withMaterial(shapeStatsForKey(key, definition), metalKeyFor(key, definition));
  }
  function shapeStatsForKey(key, definition) {
    const modular = global.ModularWeapons?.decode?.(key); // Preserve shaft identity even when a Foundry head changes the damage type.
    if (modular) {
      const config = global.ModularWeapons.getConfig();
      const shaft = forShape(config.shafts[modular.shaft]?.sourceShape);
      const head = forShape(config.heads[modular.head]?.sourceShape);
      const result = {};
      for (const stat of Object.keys(DEFAULT)) {
        result[stat] = stat === 'attackPower'
          ? finitePositive(shaft[stat] * (1 + HEAD_INFLUENCE * (head[stat] / DEFAULT.attackPower - 1)), DEFAULT.attackPower)
          : finitePositive(shaft[stat] * (1 + HEAD_INFLUENCE * (head[stat] - 1))); // Blend absolute Attack Power around neutral 12 rather than multiplier 1.
      }
      return result;
    }
    const shape = definition?.shapeKey || (/^bound:harlyao:/.test(String(key || '')) ? definition?.sourceShape : null)
      || String(key || '').replace(METAL_SUFFIX, '');
    return forShape(shape);
  }
  function current() {
    const deps = global.Combat?.deps;
    const key = deps?.currentWeaponKey?.();
    return forKey(key, deps?.getWeaponDefinition?.(key));
  }
  function duration(seconds, stats = current()) {
    return Math.max(0, Number(seconds) || 0) / finitePositive(stats.speed);
  }
  function stamina(cost, stats = current()) {
    return Math.max(0, Number(cost) || 0) / finitePositive(stats.efficiency);
  }
  function geometry(rangePx, halfConeRad, stats = current()) {
    return { rangePx: rangePx * stats.range, halfConeRad: Math.min(Math.PI, halfConeRad * stats.range) };
  }
  // Health-resource afflictions (bleeding, bruised, poisoned...) for the arsenical bonus.
  function isHealthAffliction(id) {
    const def = global.ResourceSystem?.AFFLICTIONS?.[id];
    return def ? def.resource === 'health' && !def.enhanced : false;
  }
  // Metal's damage-side profile on an attack context. Shared by the player (applyPower)
  // and any executor that builds the same context shape.
  function applyMaterial(context, metalKey, dmgType) {
    const api = global.MetalReinforcement;
    if (!context?.modifiers || !metalKey || !api?.materialProfile) return context;
    const p = api.materialProfile(metalKey);
    const typeMul = dmgType === 'sharp' ? p.sharpDamage : dmgType === 'blunt' ? p.bluntDamage : 1;
    context.modifiers.damage = (Number(context.modifiers.damage) || 1) * p.directDamage * typeMul;
    // Footing derives from hit damage, so undo the health-only direct factor there and add the footing factor.
    context.modifiers.footingDamage = (Number(context.modifiers.footingDamage) || 1) * p.footingDamage / p.directDamage;
    if (p.healthAffliction !== 1 && context.afflictionBonuses) {
      for (const id of Object.keys(context.afflictionBonuses)) {
        if (isHealthAffliction(id)) context.afflictionBonuses[id] *= p.healthAffliction;
      }
    }
    return context;
  }
  function applyPower(context) {
    if (!context || context.attacker !== global.Combat?.deps?.player) return context; // Hostile attacks are handled by their own combat executor.
    const definition = global.Combat?.deps?.getWeaponDefinition?.(context.weaponKey);
    const stats = shapeStatsForKey(context.weaponKey, definition); // Speed/efficiency material factors are not damage; only shape power here.
    for (const field of ['damage', 'knockback']) {
      context.modifiers[field] = (Number(context.modifiers[field]) || 1) * stats.power;
    }
    // Footing is derived from the already Power-scaled hit damage in hitResourceDamage.
    // Applying Power again to footingDamage would square it (a 1.5× warhammer became 2.25×).
    // Footing-specific perks still use modifiers.footingDamage independently.
    // ResourceSystem reads Attack Power once; melee damage multipliers must not rescale affliction potency.
    const dmgType = global.Combat?.deps?.weaponDamageTypeForTool?.(context.weaponKey) || definition?.dmgType || null;
    return applyMaterial(context, metalKeyFor(context.weaponKey, definition), dmgType);
  }
  global.WeaponShapeStats = Object.freeze({
    SHAPES, DEFAULT, HEAD_INFLUENCE, forShape, forKey, metalKeyFor, withMaterial, applyMaterial, current, duration, stamina, geometry, applyPower,
    snapshot: () => ({ weapon: global.Combat?.deps?.currentWeaponKey?.() || null, ...current() }),
  }); // Mobile-friendly inspectable current-weapon diagnostic.
})(window);
