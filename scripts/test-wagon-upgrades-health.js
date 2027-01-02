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
const gears = U.CATALOG.filter(e => e.stat === 'speedRun').map(e => e.id); // Ordered upgrade IDs.
const expectedSpeeds = [1.10, 1.16, 1.20, 1.24, 1.27, 1.30, 1.32];
for (let i = 0; i <= gears.length; i++) {
  assert.ok(Math.abs(U.deriveStats({ upgrades: gears.slice(0, i) }).speedRun - expectedSpeeds[i]) < 1e-9);
}
const all = { upgrades: U.CATALOG.map(e => e.id) };
assert.ok(Math.abs(U.deriveStats(all).speedRun - 1.32) < 1e-9);
assert.equal(U.deriveStats({ upgrades: [...gears, ...gears] }).speedRun, 1.32, 'duplicate gearing in a save cannot exceed the speed cap');
// Compare against the real rank table, training formula, and mounted speed helpers.
const fs = require('node:fs'), vm = require('node:vm');
const progression = { trees: { companion: [], mount: [], shoulderPet: [] }, perkRank: (entry, id) => entry?.[id] || 0 };
const mountWindow = { StableAnimalProgression: progression, CompanionMovementSpeed: { playerRunningSpeed: () => 238 } };
vm.runInNewContext(fs.readFileSync(require.resolve('../docs/js/stable-animal-perk-adjustments.js'), 'utf8'), { window: mountWindow });
const maxRank = progression.trees.mount.find(perk => perk.id === 'mountSpeed').maxRank;
const mountSource = fs.readFileSync(require.resolve('../docs/js/mount-system.js'), 'utf8');
const mountStart = mountSource.indexOf('function currentPlayerRunningSpeedPxS()');
const mountEnd = mountSource.indexOf('function mountedMeleeStaminaMultiplier()', mountStart);
assert.ok(mountStart >= 0 && mountEnd > mountStart, 'real mounted speed helpers are extractable');
const mountRatio = Number(mountSource.match(/const MOUNT_PLAYER_RUN_RATIO = ([0-9.]+);/)[1]);
const boostRatio = Number(mountSource.match(/const BOOST_SPEED_RATIO = ([0-9.]+);/)[1]);
const mount = vm.runInNewContext(
  '(() => { ' + mountSource.slice(mountStart, mountEnd) + '; return { mountedTopSpeedPxS, mountedWheatPeakSpeedPxS }; })()',
  { window: mountWindow, deps: { MOVE_SPEED: 238 }, mountRideEntity: null,
    mountedTrainingModifiers: () => progression.mountRidingModifiers({ mountSpeed: maxRank }),
    MOUNT_PLAYER_RUN_RATIO: mountRatio, BOOST_SPEED_RATIO: boostRatio }
);
const maxMountCruise = mount.mountedTopSpeedPxS() / 55;
const maxMountBoost = mount.mountedWheatPeakSpeedPxS() / 55;
assert.ok(Math.abs(U.deriveStats(all).cruiseSpeed - maxMountCruise) < 1e-9);
assert.ok(U.deriveStats(all).cruiseSpeed * defs.wagon.boostRatio <= maxMountBoost, 'upgraded wagon gallop remains below the mount wheat ceiling');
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
    sim.step(wagon, { accelerate: true, cruiseSpeed: stats.cruiseSpeed }, env, 1 / 60);
    for (let i = 0; i < 120; i++) {
      sim.step(wagon, { drive: true, cruiseSpeed: stats.cruiseSpeed }, env, 1 / 60);
      assert.ok(wagon.speed <= maxMountBoost + 1e-9, 'wheat cannot exceed the maximum mount gallop');
    }
    assert.ok(Math.abs(wagon.speed - expected * defs.wagon.boostRatio) < 0.01);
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
// Workshop descriptions: every upgrade says what it does, stat before -> after, source.
for (const e of U.CATALOG) {
  const d = U.describeUpgrade(e.id, {});
  assert.ok(d.includes('→') && /blueprint/i.test(d), `${e.id} description complete: ${d}`);
}
assert.ok(U.describeUpgrade('cargo-racks', {}).includes('Cargo slots: 4 → 5'));
assert.ok(U.describeUpgrade('cargo-racks', { upgrades: ['cargo-racks'] }).includes('Cargo slots: 4 → 5'), 'installed shows without -> with');
assert.ok(U.describeUpgrade('blast-plating-2', { upgrades: ['blast-plating-1'] }).includes('Blast resistance: 20% → 40%'));
assert.ok(U.describeUpgrade('gearing-6', all).includes('Cruise speed: 1.30× run → 1.32× run'), 'cap honoured');
assert.ok(U.describeUpgrade('jump-springs-3', {}).includes('Jump height: 1.00× → 1.60×'));
assert.ok(U.describeUpgrade('jump-springs-3', {}).includes('buried chests'));
assert.ok(U.describeUpgrade('dread-frame', {}).includes('fort vault'));
assert.ok(U.describeUpgrade('cargo-racks', {}).includes('cave hideout'));
assert.ok(U.describeUpgrade('boarding-spikes', {}).includes('Enemy boarders: 2 at once → 1 at once'));
assert.strictEqual(U.describeUpgrade('nope', {}), '');
console.log('wagon upgrades/health ok');
