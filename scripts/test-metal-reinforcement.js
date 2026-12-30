#!/usr/bin/env node
'use strict';

// Exercises the reforge-rank module, structural-metal combat profiles, the game.js
// save/damage bridge and the smithy's transactional reforge — all from production source.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = name => fs.readFileSync(name, 'utf8');
const game = read('docs/game.js');
const shop = read('docs/js/metal-craft-shop.js');
const html = read('docs/index.html');
const window = {};
vm.runInNewContext(read('docs/js/metal-reinforcement.js'), { window });
const R = window.MetalReinforcement;
assert(R, 'reinforcement module loads');

const keys = ['nativeCopper', 'lowTinBronze', 'tinBronze', 'highTinBronze', 'arsenicalBronze', 'leadedBronze'];
const metalDefs = Object.fromEntries(keys.map((key, index) => [key, { tier: index + 1, label: key }]));
const near = (actual, expected, label) => assert(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);

// ── Rank curve and catalog ───────────────────────────────────────────────
assert.equal(R.MAX_RANK, 23, '24 displayed ranks');
near(R.multiplierAtRank(0), 0.75, 'unreforged power');
near(R.multiplierAtRank(23), 1.50, 'final rank power');
assert.equal(R.REFORGE_MATERIALS.length, 10, 'ten reforge materials');
const plain = value => JSON.parse(JSON.stringify(value)); // VM-realm arrays/objects compared structurally.
const covered = plain(R.REFORGE_MATERIALS.flatMap(m => m.ranks)).sort((a, b) => a - b);
assert.deepEqual(covered, Array.from({ length: 23 }, (_, i) => i + 1), 'every rank 2–24 is reforged by exactly one material');
for (const m of R.REFORGE_MATERIALS) {
  assert.equal(m.ranks.length, m.orePerRank.length, `${m.key}: one ore cost per rank`);
  assert.equal(m.floors[1] - m.floors[0], 9, `${m.key}: ten-floor band`);
}
assert.deepEqual(plain(R.MATERIAL_BY_KEY.tothium.orePerRank), [5, 10, 15], 'planar tiers have three ranks');
assert.equal(R.totalOreToRank(23), 195, 'full reforge of one weapon needs 195 upgrade ore');
assert.equal(R.MAX_OBTAINABLE_RANK, 21, 'Adamaercium sealed: max obtainable display rank is 22');
assert.equal(R.MATERIAL_BY_KEY.adamaercium.obtainable, false);

// Walk every purchasable reforge from rank 1.
let status = R.status('nativeCopper', { version: 3, rank: 0 }, keys);
let steps = 0, ore = 0, labor = 0; // Sum all attainable upgrade fees for the economy regression.
for (let next; (next = R.next(status, { baseBars: 3 }));) {
  assert.equal(next.rank, status.rank + 1, 'never skips a rank');
  assert(next.multiplier > status.multiplier, 'each reforge improves power');
  assert.equal(next.bars, 3, 'each reforge consumes the original forge bar cost');
  assert(next.oreCount > 0 && next.gold > 0, 'each reforge costs ore and labor');
  assert.equal(R.materialForRank(next.rank).key, next.oreKey);
  assert.equal(next.gold, Math.round(100 * 1.15 ** steps), 'each individual reforge compounds by 15%, rounded only at purchase');
  labor += next.gold;
  ore += next.oreCount; steps++;
  status = R.status('nativeCopper', { version: 3, rank: next.rank }, keys);
}
assert.equal(labor, 11882, 'all attainable reforges cost 11,882 ganang in labor');
assert.equal(steps, 21, 'rank 1 → 22 is 21 reforges while Adamaercium is sealed');
assert.equal(ore, 195 - 15, 'Adamaercium ore (5 + 10) is the only unobtainable cost');
assert.equal(status.displayRank, 22);
assert(R.next(status, { maxRank: 23, baseBars: 3 }), 'the full curve still exists once the cap is lifted');

// Forging cost is metal-independent.
assert.equal(R.forgeBarCost(3, 'nativeCopper', metalDefs), 3);
assert.equal(R.forgeBarCost(3, 'leadedBronze', metalDefs), 3, 'no higher-material surcharge');
assert.equal(R.forgeBarCost(3, 'invalid', metalDefs), Infinity);

// ── Older save records ────────────────────────────────────────────────────
for (const key of keys) {
  assert.equal(R.status(key, undefined, keys).rank, 0, 'no record is unreforged');
  assert.equal(R.status(key, { metalKey: keys[5], grade: 3 }, keys).rank, 0, 'pre-v2 grade grants no power');
  assert.equal(R.status(key, { version: 2, rank: 14 }, keys).rank, 0, 'a possibly converted rank resets');
}
assert.equal(R.status('nativeCopper', { version: 4, rank: 7 }, keys).rank, 7, 'a later format bump never resets earned ranks');
assert.equal(R.status('nativeCopper', { version: 3, rank: 14 }, keys).rank, 14, 'current records are trusted');
assert.equal(R.status('nativeCopper', { version: 3, rank: 999 }, keys).rank, 23, 'corrupt rank clamps');
assert.equal(R.status('nativeCopper', { version: 3, rank: -4 }, keys).rank, 0);
assert.equal(R.status('tin', null, keys), null, 'non-structural items have no rank');

// ── Material profiles ────────────────────────────────────────────────────
near(R.materialDamageFactor('highTinBronze', 'sharp'), 1.15, 'high-tin sharp');
near(R.materialDamageFactor('highTinBronze', 'blunt'), 0.85, 'high-tin blunt');
near(R.materialDamageFactor('nativeCopper', 'sharp'), 0.90, 'copper direct');
near(R.materialDamageFactor('tinBronze', 'blunt'), 1, 'tin bronze neutral');
assert(R.describeMaterial('tinBronze').neutral);
assert.deepEqual(plain(R.describeMaterial('nativeCopper')), { bonuses: ['−15% stamina cost'], penalties: ['−10% direct damage'], neutral: false });
assert.deepEqual(plain(R.describeMaterial('leadedBronze')), { bonuses: ['+20% footing damage'], penalties: ['+15% stamina cost'], neutral: false });

// WeaponShapeStats folds the profile into the shared combat path.
const combatWin = { MetalReinforcement: R, ResourceSystem: { AFFLICTIONS: { bleedingHealth: { resource: 'health' }, woundedStamina: { resource: 'stamina' } } } };
vm.runInNewContext(read('docs/js/combat/weapon-shape-stats.js'), { window: combatWin });
const W = combatWin.WeaponShapeStats;
const hatchet = W.forShape('hatchet');
near(W.forKey('hatchet_lowTinBronze', { metalKey: 'lowTinBronze', shapeKey: 'hatchet' }).speed, hatchet.speed * 1.15, 'low-tin attack speed');
near(W.forKey('hatchet_nativeCopper', { metalKey: 'nativeCopper', shapeKey: 'hatchet' }).efficiency, hatchet.efficiency / 0.85, 'copper stamina cost');
near(W.stamina(10, W.forKey('hatchet_leadedBronze', { metalKey: 'leadedBronze', shapeKey: 'hatchet' })), 11.5, 'leaded stamina cost');
near(W.forKey('hatchet_tinBronze', { metalKey: 'tinBronze', shapeKey: 'hatchet' }).speed, hatchet.speed, 'tin bronze neutral speed');
const player = {};
combatWin.Combat = { deps: { player, getWeaponDefinition: key => ({ metalKey: key.split('_')[1], shapeKey: 'hatchet', dmgType: 'sharp' }), weaponDamageTypeForTool: () => 'sharp' } };
const ctx = (weaponKey) => ({ attacker: player, weaponKey, modifiers: { damage: 1, footingDamage: 1, knockback: 1, affliction: 1 }, afflictionBonuses: { bleedingHealth: 1, woundedStamina: 1 } });
let c = W.applyPower(ctx('hatchet_nativeCopper'));
near(c.modifiers.damage, 0.90 * hatchet.power, 'copper direct damage');
near(c.modifiers.damage * c.modifiers.footingDamage, hatchet.power, 'direct penalty leaves footing unchanged');
c = W.applyPower(ctx('hatchet_arsenicalBronze'));
near(c.afflictionBonuses.bleedingHealth, 1.2, 'arsenical health affliction');
near(c.afflictionBonuses.woundedStamina, 1, 'arsenical leaves stamina afflictions alone');
c = W.applyPower(ctx('hatchet_leadedBronze'));
near(c.modifiers.footingDamage, 1.2, 'leaded footing');
c = W.applyPower(ctx('hatchet_highTinBronze'));
near(c.modifiers.damage, 1.15 * hatchet.power, 'high-tin sharp hit');
const hostile = { attacker: {}, weaponKey: 'hatchet_nativeCopper', modifiers: { damage: 1, footingDamage: 1, knockback: 1 } };
assert.equal(W.applyPower(hostile).modifiers.damage, 1, 'hostile contexts are left to their own executor');

// ── game.js bridge (production functions) ───────────────────────────────
function productionFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert(start >= 0, `missing ${name}`);
  const body = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let i = body; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail('unclosed function ' + name);
}
let saved = 0;
const gearInventory = { toolReinforcement: { pickshovel_leadedBronze: { metalKey: 'leadedBronze', grade: 2 } }, tools: { hatchet_nativeCopper: true, pickshovel_leadedBronze: true, crossbow: true } };
const runtime = {
  gearInventory,
  TOOL_ITEM_DEFS: { hatchet_nativeCopper: { metalKey: 'nativeCopper' }, pickshovel_leadedBronze: { metalKey: 'leadedBronze' }, crossbow: {} },
  VERDIGRIS_METAL_KEYS: keys, METAL_DEFS: metalDefs, ORE_DEFS: { copper: {}, phosphorus: { source: 'reforge' } },
  window: { MetalReinforcement: R },
  saveGearInventory() { saved++; },
};
vm.runInNewContext(read('docs/js/tool-reinforcement.js'), runtime); // Extracted bridge (window.ToolReinforcement).
const bridgeBlock = game.slice(game.indexOf('      // Reforge rank bridge'), game.indexOf('      // ── Motes of Prowess')); // game.js's real init(deps) call and delegates.
assert(/ToolReinforcement\.init\(/.test(bridgeBlock), 'game.js wires the extracted bridge');
const methods = ['metalDmgMultiplier', 'isGenericOreKey'];
vm.runInNewContext(bridgeBlock + '\n' + methods.map(name => productionFunction(game, name)).join('\n'), runtime);
assert.equal(vm.runInNewContext("toolMetalMultiplier('pickshovel_leadedBronze')", runtime), R.multiplierAtRank(0), 'old graded record read as unreforged');
assert.equal(vm.runInNewContext('migrateToolReinforcementRecords(gearInventory)', runtime), 1, 'only existing records are upgraded');
assert.equal(gearInventory.toolReinforcement.pickshovel_leadedBronze.version, 3);
assert.equal(gearInventory.toolReinforcement.hatchet_nativeCopper, undefined, 'a missing record is not invented');
assert.equal(vm.runInNewContext('migrateToolReinforcementRecords(gearInventory)', runtime), 0, 'upgrade is idempotent');
assert.equal(saved, 0, 'load-time migration does not save on its own');
assert.equal(vm.runInNewContext("setToolReinforcement('hatchet_nativeCopper', 5)", runtime), true);
assert.equal(saved, 1);
near(vm.runInNewContext("toolMetalMultiplier('hatchet_nativeCopper')", runtime), R.multiplierAtRank(5), 'combat and work efficacy read the rank');
assert.equal(vm.runInNewContext("setToolReinforcement('hatchet_nativeCopper', 24)", runtime), false, 'out-of-range rank rejected');
assert.equal(vm.runInNewContext("setToolReinforcement('crossbow', 1)", runtime), false, 'non-metal items cannot be reforged');
assert.equal(saved, 1, 'rejected writes do not save');
assert.equal(vm.runInNewContext("toolEffectiveMetalKey('pickshovel_leadedBronze')", runtime), 'leadedBronze', 'reforging never changes the structural metal');
assert.equal(vm.runInNewContext("metalDmgMultiplier('leadedBronze')", runtime), 1, 'metal alone carries no power');
assert.equal(vm.runInNewContext("isGenericOreKey('phosphorus')", runtime), false, 'reforge ores stay out of generic ore rolls');
assert.equal(vm.runInNewContext("isGenericOreKey('copper')", runtime), true);

// ── Smithy reforge transaction (production body) ─────────────────────────
const smithSource = shop.slice(shop.indexOf('  function materialSummary('), shop.indexOf('  // Uses the same recolorer'));
function makeSmith({ transactionOk = true, inventory }) {
  const gear = { tools: { hatchet_nativeCopper: true }, toolReinforcement: { hatchet_nativeCopper: { version: 3, rank: 0 } } };
  const toasts = [];
  const deps = {
    TOOL_ITEM_DEFS: { hatchet_nativeCopper: { metalKey: 'nativeCopper', label: 'Copper Hatchet' } }, METAL_DEFS: metalDefs, inventory,
    getGearInventory: () => gear, metalBarItemKey: k => 'bar_' + k, metalOreItemKey: k => 'ore_' + k,
    toolReinforcementProgress: key => R.status('nativeCopper', gear.toolReinforcement[key], keys),
    clampInventoryStack() {}, saveGearInventory() {}, showToast: (msg, ok) => toasts.push([msg, ok]), buildInventoryGrid() {}, saveMemberWorldData() {},
  };
  const GearMemberTransaction = { run({ inventoryKeys, mutate }) {
    const before = JSON.stringify({ gear, bag: Object.fromEntries(['gold', ...inventoryKeys].map(k => [k, inventory[k]])) });
    const result = mutate();
    if (!transactionOk) { const b = JSON.parse(before); Object.assign(gear, b.gear); Object.assign(inventory, b.bag); return { ok: false, reason: 'save' }; }
    return result;
  } };
  const scope = { deps, window: { MetalReinforcement: R, GearMemberTransaction, ModularWeapons: null }, CRAFT_BAR_COST: 3, renderMetalCraftShopPage() {} };
  const reforge = new Function('scope', 'with (scope) { ' + smithSource + '; return reinforceMetalTool; }')(scope);
  return { reforge, gear, toasts, inventory };
}
let smith = makeSmith({ inventory: { ore_phosphorus: 4, bar_nativeCopper: 10, gold: 100 } });
smith.reforge('hatchet_nativeCopper');
assert.equal(smith.gear.toolReinforcement.hatchet_nativeCopper.rank, 0, 'not enough ore: no reforge');
assert.deepEqual([smith.inventory.ore_phosphorus, smith.inventory.bar_nativeCopper, smith.inventory.gold], [4, 10, 100], 'not enough ore: nothing spent');
smith = makeSmith({ inventory: { ore_phosphorus: 5, bar_nativeCopper: 3, gold: 100 } });
smith.reforge('hatchet_nativeCopper');
assert.equal(smith.gear.toolReinforcement.hatchet_nativeCopper.rank, 1, 'reforge advances one rank');
assert.deepEqual([smith.inventory.ore_phosphorus, smith.inventory.bar_nativeCopper, smith.inventory.gold], [0, 0, 100 - R.REFORGE_LABOR_GOLD], 'ore, own-metal bars and labor consumed');
smith = makeSmith({ inventory: { ore_phosphorus: 5, bar_nativeCopper: 3, gold: 99 } });
smith.reforge('hatchet_nativeCopper');
assert.equal(smith.gear.toolReinforcement.hatchet_nativeCopper.rank, 0, 'insufficient labor fee cannot advance rank');
assert.deepEqual([smith.inventory.ore_phosphorus, smith.inventory.bar_nativeCopper, smith.inventory.gold], [5, 3, 99], 'insufficient labor fee consumes nothing');
smith = makeSmith({ transactionOk: false, inventory: { ore_phosphorus: 5, bar_nativeCopper: 3, gold: 100 } });
smith.reforge('hatchet_nativeCopper');
assert.equal(smith.gear.toolReinforcement.hatchet_nativeCopper.rank, 0, 'failed save rolls the rank back');
assert.deepEqual([smith.inventory.ore_phosphorus, smith.inventory.bar_nativeCopper, smith.inventory.gold], [5, 3, 100], 'failed save returns every material');
smith = makeSmith({ inventory: { bar_nativeCopper: 3, gold: 100 } });
smith.reforge('hatchet_nativeCopper');
assert.equal(smith.gear.toolReinforcement.hatchet_nativeCopper.rank, 0, 'a missing ore stack counts as zero');

// Exercise the ordinary forge itself, including the exact-fee and duplicate guards.
const forgeWallet = { gold: 499, bar_nativeCopper: 3 }; // One ganang below the new ordinary labor fee.
const forgedGear = { tools: {} }; // Fresh character with no crafted weapon.
const forgeWindow = { MetalReinforcement: R, setInterval: () => 1 };
const forgeDocument = { getElementById: () => null, querySelector: () => null };
vm.runInNewContext(shop, { window: forgeWindow, document: forgeDocument });
forgeWindow.MetalCraftShop.init({
  inventory: forgeWallet, UNLOCKED_TOOL_SHAPES: ['hatchet'], VERDIGRIS_METAL_KEYS: keys, METAL_DEFS: metalDefs,
  TOOL_ITEM_DEFS: { hatchet_nativeCopper: { label: 'Copper Hatchet' } }, craftedToolItemKey: (shape, metal) => shape + '_' + metal,
  metalBarItemKey: metal => 'bar_' + metal, getGearInventory: () => forgedGear,
  clampInventoryStack() {}, setToolReinforcement() {}, saveGearInventory() {}, refreshMetalToolWorldTexture() {},
  showToast() {}, buildInventoryGrid() {}, buildEquipmentSlots() {}, saveMemberWorldData() {},
});
forgeWindow.MetalCraftShop.__test.craftMetalTool('hatchet', 'nativeCopper');
assert.deepEqual(forgeWallet, { gold: 499, bar_nativeCopper: 3 }, 'ordinary forge rejects insufficient labor');
assert.equal(forgedGear.tools.hatchet_nativeCopper, undefined);
forgeWallet.gold = 500;
forgeWindow.MetalCraftShop.__test.craftMetalTool('hatchet', 'nativeCopper');
assert.deepEqual(forgeWallet, { gold: 0, bar_nativeCopper: 0 }, 'ordinary forge consumes exactly 500 ganang and existing bars');
assert.equal(forgedGear.tools.hatchet_nativeCopper, true);
forgeWallet.gold = 500; forgeWallet.bar_nativeCopper = 3;
forgeWindow.MetalCraftShop.__test.craftMetalTool('hatchet', 'nativeCopper');
assert.deepEqual(forgeWallet, { gold: 500, bar_nativeCopper: 3 }, 'duplicate forge consumes nothing');

assert(html.indexOf('js/metal-reinforcement.js') < html.indexOf('js/metal-craft-shop.js'), 'progression module loads before shop');
assert(html.indexOf('js/metal-reinforcement.js') < html.indexOf('game.js?v='), 'progression module loads before game.js registers reforge ores');
console.log(`Metal reinforcement passed: 24 ranks, ${steps} obtainable reforges, 195 ore for a full reforge, old-record reset, material profiles, transactional smithy reforge.`);
