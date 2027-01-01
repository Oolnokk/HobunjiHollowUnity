const assert = require('assert');
const U = require('../docs/js/vehicles/wagon-upgrades.js');
// Catalog: 8 tiers, jump excluded from bandit pools, buried-tier tied super rare.
assert.strictEqual(new Set(U.CATALOG.map(e => e.tier)).size, 8);
for (let t = 0; t < 8; t++) assert.notStrictEqual(U.rollBlueprint(t, new Set(), {}, () => 0).stat, 'jumpMul');
assert.strictEqual(U.rollJumpBlueprint(4, new Set(), {}, () => 0).id, 'jump-springs-3');
assert.strictEqual(U.rollJumpBlueprint(1, new Set(), {}, () => 0.5), null);
assert.ok(U.JUMP_CHANCE[4] <= 0.04);
// Prefer unowned.
const known = new Set(U.CATALOG.filter(e => e.tier === 0 && e.stat !== 'jumpMul').slice(0, 2).map(e => e.id));
assert.ok(!known.has(U.rollBlueprint(0, known, {}, () => 0).id));
// Costs: 25 upgrade ore, gold escalates +100% per same-tier installed.
const c0 = U.costFor('cargo-racks', {}), c1 = U.costFor('reinforced-bed', { upgrades: ['cargo-racks'] });
assert.strictEqual(Object.values(c0).includes(25), true);
assert.strictEqual(c1.gold, c0.gold * 2);
// Speed/jump curves.
const baseStats = U.deriveStats({});
const defs = require('../docs/js/vehicles/vehicle-defs.js');
const sim = require('../docs/js/vehicles/wagon-sim.js');
assert.strictEqual(baseStats.speedRun, 1.10);
assert.strictEqual(baseStats.cruiseSpeed, defs.wagon.cruiseSpeed);
assert.ok(Math.abs(U.deriveStats({ upgrades: ['gearing-1'] }).speedRun - 1.30) < 1e-9);
const all = { upgrades: U.CATALOG.map(e => e.id) };
assert.ok(Math.abs(U.deriveStats(all).speedRun - 1.90) < 1e-9);
assert.ok(U.deriveStats(all).jumpMul >= 2.4);
// Actual motion uses the restored cruise for both ordinary and upgraded wagons.
for (const stats of [baseStats, U.deriveStats(all)]) {
  const wagonDef = { ...defs.wagon, offRoadSpeed: Math.min(1, stats.offRoad) };
  for (const onRoad of [true, false]) {
    const wagon = sim.create(0, 0, 0, wagonDef, { speed: 1, accel: 1, stamina: 1, turn: 1 });
    const env = { blocked: () => false, onRoad: () => onRoad };
    for (let i = 0; i < 240; i++) sim.step(wagon, { drive: true, cruiseSpeed: stats.cruiseSpeed }, env, 1 / 60);
    const expected = stats.cruiseSpeed * (onRoad ? 1 : wagonDef.offRoadSpeed);
    assert.ok(Math.abs(wagon.speed - expected) < 0.01);
  }
}
// Blast only via applyBlast; non-blast has no path. Falloff/resist/break.
assert.strictEqual(U.applyBlast({}, 0, 0, 2), null);
assert.strictEqual(U.applyBlast({}, 34, 99, 2), null);
const hit = U.applyBlast({ health: 100 }, 34, 0, 2); assert.ok(hit.health < 100 && !hit.broke);
const broke = U.applyBlast({ health: 10 }, 34, 0, 2); assert.ok(broke.broke && broke.health === 0);
// Repair stages permanent, 10 wood, full restore; partial not repairable.
let rec = { health: 0, repairWood: 0 };
for (let i = 1; i <= 10; i++) { const s = U.repairStage(rec); rec = { health: s.health, repairWood: s.repairWood }; assert.strictEqual(s.wood, i); }
assert.strictEqual(rec.health, U.deriveStats(rec).maxHealth);
assert.strictEqual(U.repairStage({ health: 50 }), null);
// Carried-unlearned beats known duplicate; bar metal is the mine level's ladder metal.
const tier0=U.CATALOG.filter(e=>e.tier===0&&e.stat!=='jumpMul');
const known2=new Set(tier0.slice(1).map(e=>e.id));
assert.strictEqual(U.rollBlueprint(0,known2,{[U.blueprintKey(tier0[0].id)]:1},()=>0).id,tier0[0].id);
assert.ok(U.costFor('cargo-racks',{}).bar_lowTinBronze>0,'mine-2 ladder metal bars');
assert.strictEqual(U.deriveStats(all).cargoSlots,7);
assert.ok(U.deriveStats(all).boardingDefense>=1&&U.deriveStats(all).maxStep>0.42);
console.log('wagon upgrades/health ok');
