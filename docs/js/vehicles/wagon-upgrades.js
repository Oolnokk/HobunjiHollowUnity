// Wagon upgrades + blast health: pure catalog/rules (no THREE/DOM), Node-testable.
// Blueprint tiers track bandit danger tiers 0..7. Forts seat 4..7 (vault chest, guaranteed);
// cave hideouts and tent chests cover the lower tiers. Applying an upgrade costs bars of the
// mine level's non-upgrade metal + 25 of its upgrade ore; gold escalates +100% of the original
// price for each additional upgrade of the same tier already on that wagon (resources fixed).
(function (root) {
  'use strict';
  const RUN = 238 / 55;
  const MAX_SPEED_RUN = 1.32; // Caps gearing at a fully trained unbuffed mount (1.10 × 1.20).
  // mineTier = bandit tier + 2 (capped 9): bar metal + upgrade ore of that mine level.
  const TIER_COSTS = [
    { bar: 'bar_lowTinBronze', bars: 12, ore: 'ore_nickel', gold: 2000 },
    { bar: 'bar_tinBronze', bars: 15, ore: 'ore_cobalt', gold: 4000 },
    { bar: 'bar_highTinBronze', bars: 18, ore: 'ore_titanium', gold: 7000 },
    { bar: 'bar_arsenicalBronze', bars: 20, ore: 'ore_zirconium', gold: 12000 },
    { bar: 'bar_leadedBronze', bars: 22, ore: 'ore_beryllium', gold: 20000 },
    { bar: 'bar_arsenicalBronze', bars: 25, ore: 'ore_tothium', gold: 32000 },
    { bar: 'bar_silver', bars: 30, ore: 'ore_hronium', gold: 50000 },
    { bar: 'bar_silver', bars: 40, ore: 'ore_kanthium', gold: 75000 },
  ];
  // Each tier improves a different thing; gearing adds speed above the restored
  // 1.10xRUN base up to a fully trained mount; jump maxes above double.
  const CATALOG = [
    { id: 'cargo-racks', tier: 0, label: 'Cargo Racks', stat: 'cargoSlots', amount: 1 },
    { id: 'reinforced-bed', tier: 0, label: 'Reinforced Bed', stat: 'maxHealth', amount: 25 },
    { id: 'light-axles', tier: 0, label: 'Light Axles', stat: 'accel', amount: 0.15 },
    { id: 'gearing-1', tier: 1, label: 'Gearing I', stat: 'speedRun', amount: 0.06 },
    { id: 'wide-wheels', tier: 1, label: 'Wide Wheels', stat: 'offRoad', amount: 0.08 },
    { id: 'spring-seats', tier: 1, label: 'Spring Seats', stat: 'turn', amount: 0.12 },
    { id: 'cargo-racks-2', tier: 2, label: 'Cargo Racks II', stat: 'cargoSlots', amount: 1 },
    { id: 'brake-shoes', tier: 2, label: 'Brake Shoes', stat: 'brake', amount: 0.25 },
    { id: 'jump-springs-1', tier: 2, label: 'Jump Springs I', stat: 'jumpMul', amount: 0.35 },
    { id: 'gearing-2', tier: 3, label: 'Gearing II', stat: 'speedRun', amount: 0.04 },
    { id: 'iron-banding', tier: 3, label: 'Iron Banding', stat: 'maxHealth', amount: 50 },
    { id: 'high-clearance', tier: 3, label: 'High Clearance', stat: 'maxStep', amount: 0.12 },
    { id: 'gearing-3', tier: 4, label: 'Gearing III', stat: 'speedRun', amount: 0.04 },
    { id: 'cargo-racks-3', tier: 4, label: 'Cargo Racks III', stat: 'cargoSlots', amount: 1 },
    { id: 'blast-plating-1', tier: 4, label: 'Blast Plating I', stat: 'blastResist', amount: 0.20 },
    { id: 'jump-springs-2', tier: 5, label: 'Jump Springs II', stat: 'jumpMul', amount: 0.45 },
    { id: 'gearing-4', tier: 5, label: 'Gearing IV', stat: 'speedRun', amount: 0.03 },
    { id: 'wheat-sails', tier: 5, label: 'Wheat Sails', stat: 'wheatMax', amount: 2 },
    { id: 'gearing-5', tier: 6, label: 'Gearing V', stat: 'speedRun', amount: 0.03 },
    { id: 'blast-plating-2', tier: 6, label: 'Blast Plating II', stat: 'blastResist', amount: 0.20 },
    { id: 'boarding-spikes', tier: 6, label: 'Boarding Spikes', stat: 'boardingDefense', amount: 1 },
    { id: 'gearing-6', tier: 7, label: 'Gearing VI', stat: 'speedRun', amount: 0.02 },
    { id: 'jump-springs-3', tier: 7, label: 'Jump Springs III', stat: 'jumpMul', amount: 0.60 },
    { id: 'dread-frame', tier: 7, label: 'Dread Frame', stat: 'maxHealth', amount: 100 },
  ].map(entry => Object.freeze(entry));
  const BY_ID = Object.freeze(Object.fromEntries(CATALOG.map(e => [e.id, e])));
  const blueprintKey = id => 'wagonBlueprint_' + id;
  function blueprintForItem(key) {
    const prefix = 'wagonBlueprint_'; // Only catalog-backed physical items are readable.
    if (typeof key !== 'string' || !key.startsWith(prefix)) return null;
    const id = key.slice(prefix.length);
    return Object.hasOwn(BY_ID, id) ? BY_ID[id] : null;
  }
  const clampTier = tier => Math.max(0, Math.min(7, Math.floor(Number(tier) || 0)));

  // Prefer a blueprint the character doesn't know and isn't carrying unread; if the whole
  // tier is known/carried, any of the tier (duplicate, tradable/sellable).
  function rollBlueprint(tier, known, carried, random = Math.random) {
    const pool = CATALOG.filter(e => e.tier === clampTier(tier) && e.stat !== 'jumpMul'); // Jump blueprints are buried-chest only.
    const fresh = pool.filter(e => !known?.has?.(e.id) && !(Number(carried?.[blueprintKey(e.id)]) > 0));
    const carriedUnlearned = pool.filter(e => !known?.has?.(e.id));
    const options = fresh.length ? fresh : carriedUnlearned.length ? carriedUnlearned : pool;
    return options[Math.min(options.length - 1, Math.floor(random() * options.length))];
  }
  // Jump blueprints: super-rare buried-chest drops, tier tied to chest tier (1..4).
  const JUMP_BY_BURIED_TIER = { 1: 'jump-springs-1', 2: 'jump-springs-1', 3: 'jump-springs-2', 4: 'jump-springs-3' };
  const JUMP_CHANCE = { 1: 0.005, 2: 0.01, 3: 0.02, 4: 0.04 };
  function rollJumpBlueprint(buriedTier, known, carried, random = Math.random) {
    const tier = Math.max(1, Math.min(4, Math.floor(Number(buriedTier) || 1)));
    if (random() >= JUMP_CHANCE[tier]) return null;
    const entry = BY_ID[JUMP_BY_BURIED_TIER[tier]];
    if (known?.has?.(entry.id) && Number(carried?.[blueprintKey(entry.id)]) > 0) return entry; // duplicate tradable
    return entry;
  }
  const appliedIds = record => Array.isArray(record?.upgrades) ? record.upgrades.filter(id => BY_ID[id]) : [];
  function costFor(id, record) {
    const entry = BY_ID[id]; if (!entry) return null;
    const base = TIER_COSTS[entry.tier];
    const sameTier = appliedIds(record).filter(other => BY_ID[other].tier === entry.tier).length;
    return { gold: base.gold * (1 + sameTier), [base.bar]: base.bars, [base.ore]: 25 };
  }
  // Derived stats once per refresh; base cruise is independent of player speed buffs.
  function deriveStats(record) {
    const stats = { speedRun: 1.10, jumpMul: 1, cargoSlots: 4, maxHealth: 100, blastResist: 0,
      accel: 1, brake: 1, turn: 1, offRoad: 0.75, maxStep: 0.42, wheatMax: 6, boardingDefense: 0 };
    for (const id of appliedIds(record)) { const e = BY_ID[id]; stats[e.stat] += e.amount; }
    stats.speedRun = Math.min(MAX_SPEED_RUN, stats.speedRun);
    stats.cruiseSpeed = RUN * stats.speedRun;
    stats.blastResist = Math.min(0.6, stats.blastResist);
    return stats;
  }
  // Player-facing description: what it does, and this wagon's stat before -> after.
  // Values come from deriveStats with/without the upgrade, so caps are honoured.
  const STAT_INFO = {
    cargoSlots: ['Cargo slots', v => `${v}`, 'Adds a physical cargo slot on the bed.'],
    maxHealth: ['Wagon health', v => `${v} HP`, 'Raises the health pool that blast damage drains before the wheels shatter.'],
    accel: ['Acceleration', v => `${v.toFixed(2)}×`, 'Reaches cruise speed faster from a stop.'],
    speedRun: ['Cruise speed', v => `${v.toFixed(2)}× run`, 'Raises driven cruise speed (draft animal is cosmetic).'],
    offRoad: ['Off-road speed', v => `${Math.round(Math.min(1, v) * 100)}% of road speed`, 'Loses less speed off roads.'],
    turn: ['Turning', v => `${v.toFixed(2)}×`, 'Turns sharper, still and at speed.'],
    brake: ['Braking', v => `${v.toFixed(2)}×`, 'Stops and reverses harder.'],
    jumpMul: ['Jump height', v => `${v.toFixed(2)}×`, 'Raises how high the wagon leaps.'],
    maxStep: ['Step height', v => `${v.toFixed(2)} tiles`, 'Climbs higher ledges and banks without stopping.'],
    blastResist: ['Blast resistance', v => `${Math.round(v * 100)}%`, 'Cuts blast damage to the wagon (the only damage it takes).'],
    wheatMax: ['Wheat charges', v => `${v}`, 'Holds more wheat-boost charges.'],
    boardingDefense: ['Enemy boarders', v => `${Math.max(1, 2 - v)} at once`, 'Spikes keep one fewer enemy standing on the bed.'],
  };
  function sourceText(entry) {
    if (entry.stat === 'jumpMul') {
      const buried = { 'jump-springs-1': 'tier 1–2', 'jump-springs-2': 'tier 3', 'jump-springs-3': 'tier 4' }[entry.id];
      const chance = { 'jump-springs-1': '0.5–1%', 'jump-springs-2': '2%', 'jump-springs-3': '4%' }[entry.id];
      return `Blueprint: super-rare (${chance}) in ${buried} buried chests.`;
    }
    if (entry.tier <= 3) return `Tier ${entry.tier + 1} blueprint: guaranteed in a bandit cave hideout end chest of that tier; 33% from bandit tent chests of that tier.`;
    return `Tier ${entry.tier + 1} blueprint: guaranteed in a bandit fort vault (final) chest; 33% from bandit tent chests of that tier.`;
  }
  function describeUpgrade(id, record) {
    const entry = BY_ID[id]; if (!entry) return '';
    const info = STAT_INFO[entry.stat]; if (!info) return '';
    const applied = appliedIds(record);
    const without = deriveStats({ upgrades: applied.filter(other => other !== id) });
    const withIt = deriveStats({ upgrades: [...new Set([...applied, id])] });
    return `${info[2]} ${info[0]}: ${info[1](without[entry.stat])} → ${info[1](withIt[entry.stat])}. ${sourceText(entry)}`;
  }
  // ── Health: blast damage only ──────────────────────────────────────────
  const REPAIR_WOOD = 10;
  const healthOf = record => {
    const max = deriveStats(record).maxHealth;
    const hp = Number(record?.health);
    return { hp: Number.isFinite(hp) ? Math.max(0, Math.min(max, hp)) : max, max };
  };
  const broken = record => healthOf(record).hp <= 0;
  // Returns new record fields or null when immune/unaffected. Only blast-tagged damage counts;
  // every blast source (flask/shattercask/shattershot/future) funnels through WorldEvents 'blast'.
  function applyBlast(record, damage, dist, radius) {
    if (!record || !(damage > 0) || !(radius > 0) || dist > radius + 1.2) return null;
    const { hp, max } = healthOf(record);
    if (hp <= 0) return null;
    const falloff = Math.max(0.25, 1 - 0.55 * Math.max(0, dist - 0.6) / radius);
    const dealt = damage * falloff * (1 - deriveStats(record).blastResist);
    const next = Math.max(0, hp - dealt);
    return { health: next, max, dealt, broke: next <= 0, repairWood: next <= 0 ? (Number(record.repairWood) || 0) : 0 };
  }
  // Repair: 0/10 wood, each stage permanent. Only a broken wagon is repaired this way;
  // partial health is restored by completing the repair (documented choice).
  function repairStage(record) {
    if (!broken(record)) return null;
    const wood = Math.min(REPAIR_WOOD, (Number(record.repairWood) || 0) + 1);
    const done = wood >= REPAIR_WOOD;
    return { repairWood: done ? 0 : wood, health: done ? deriveStats(record).maxHealth : 0, done, wood };
  }
  const api = Object.freeze({ CATALOG, BY_ID, TIER_COSTS, REPAIR_WOOD, blueprintKey, blueprintForItem, clampTier,
    rollBlueprint, rollJumpBlueprint, JUMP_CHANCE, appliedIds, costFor, deriveStats, describeUpgrade, healthOf, broken, applyBlast, repairStage });
  root.WagonUpgrades = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
