'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Real ledger + real family scheduler: points and wages limit work, and Taku'a mines only laddered floors.
let hour = 10, spouseId = 'spouse';
const calendar = { day: 1 }, inventory = { gold: 100 }, stock = { seed: 50 }, tiles = {};
const win = {
  CalendarSystem: { getHour: () => hour },
  NpcPathfinding: { isNpcTileWalkable: () => true },
  RomanceSystem: { getSpouse: () => ({ npcId: spouseId }) },
  RomanceFamily: { usefulnessInfo: id => id === 'kid' ? { level: 1 } : null, awardWork() {}, familyChores: () => null },
  TownMine: { hireableFloors: () => [10], rollHiredOre: floor => floor === 10 ? 'copper' : null },
  GameRandom: { random: () => 0 },
};
const ctx = vm.createContext({ window: win, console, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1 });
for (const name of ['work-budget', 'npc-farm-plots']) vm.runInContext(fs.readFileSync('docs/js/' + name + '.js', 'utf8'), ctx, { filename: name });
const budget = win.WorkBudget, plots = win.NpcFarmPlots, HIRED = budget.HIRED_ID;
let saves = 0;
budget.init({ calendar, inventory, saveNow: () => saves++ });
plots.init({
  getCurrentArea: () => 'town', findWalker: () => null, normalizeNpcArea: x => x, cropData: {},
  farmSeedStock: () => stock, farmTileInfo: (c, r) => ({ canTill: !tiles[c + ',' + r], tilled: !!tiles[c + ',' + r] }),
  applyFarmJob: (job, c, r) => { tiles[c + ',' + r] = job; return true; },
});
const field = Array.from({ length: 30 }, (_, i) => [i, 0]);
const work = () => { for (let i = 0; i < 1000; i++) plots.tick(); };

// Points come from meals: none until fed, and never more than the pool (30 for a level-1 child).
assert.equal(budget.remaining('kid'), 0, 'nobody works on an empty stomach');
assert.equal(budget.feed('kid', 12), 12);
assert.equal(budget.feed('kid', 99), 18);

// Tilling costs 3, so a full level-1 pool is ten tiles, then off duty.
plots.registerFarmPlots([{ id: 'p', kind: 'till', tiles: field, workers: ['kid'] }]);
for (let i = 0; i < 40; i++) { plots.targetFor({ id: 'kid' }, { familyOnly: true }); for (let t = 0; t < 20; t++) plots.tick(); }
assert.equal(Object.keys(tiles).length, 10);
assert.equal(budget.remaining('kid'), 0);
assert.equal(plots.targetFor({ id: 'kid' }, { familyOnly: true }), null, 'spent worker returns to their own schedule');
calendar.day = 2;
assert.equal(budget.remaining('kid'), 0, 'a new day alone feeds nobody');
budget.feed('kid', 7);

// Taku'a does nothing unpaid, then spends deposited wages the same way.
for (const key of Object.keys(tiles)) delete tiles[key];
plots.registerFarmPlots([{ id: 'p', kind: 'till', tiles: field, workers: [HIRED] }]);
assert.equal(plots.targetFor({ id: HIRED }), null, 'no wages, no work');
assert.equal(budget.deposit(500).ok, false);
assert.equal(budget.deposit(20).ok, true);
assert.equal(inventory.gold, 80);
assert.ok(plots.targetFor({ id: HIRED }), 'paid hand takes a farm job through the ordinary town-wide override');
work(); // No walker yet: the paid job still completes, and the scheduler claims the next one itself.
assert.equal(Object.keys(tiles).length, 3, '20g is 10 points: three tills');
assert.equal(budget.purse(), 2);

// Mining: only laddered floors, only by day, capped per day, charged per load.
plots.registerFarmPlots([]);
budget.deposit(78);
assert.equal(budget.setMining(20), false);
assert.equal(budget.setMining(10, 2), true);
assert.ok(plots.targetFor({ id: HIRED }), 'heads to the mine when there is no farm work');
assert.equal(budget.onClockHour({ hour: 3 }), null, 'no night shifts');
assert.ok(budget.onClockHour({ hour: 9 }));
assert.ok(budget.onClockHour({ hour: 10 }));
assert.equal(budget.onClockHour({ hour: 11 }), null, 'daily load cap');
assert.equal(inventory.ore_copper, 2);
assert.equal(budget.purse(), 60);

// Saved with the member's field state.
const saved = plots.serialize();
budget.restore(null);
assert.equal(budget.purse(), 0);
plots.restore(saved);
assert.equal(budget.purse(), 60);
assert.equal(budget.mining().floor, 10);
assert.equal(budget.withdraw().ok, true);
assert.equal(inventory.gold, 62);

spouseId = HIRED;
assert.equal(budget.isHired(HIRED), false, 'married, he works for points like any family member');
// Married to him: the same mining order runs on family work points instead of wages.
spouseId = HIRED;
calendar.day = 3;
const purse = budget.purse(), ore = inventory.ore_copper || 0;
assert.equal(budget.setMining(10, 2), true);
assert.equal(budget.onClockHour({ hour: 9 }), null, 'no points, no mining');
budget.feed(HIRED, 7);
assert.ok(plots.targetFor({ id: HIRED }, { familyOnly: true }), 'spouse heads to the mine');
assert.equal(plots.isWorking(HIRED), false, 'mining does not count as farm work');
assert.ok(budget.onClockHour({ hour: 10 }));
assert.ok(inventory.ore_copper > ore);
assert.equal(budget.remaining(HIRED), 2);
assert.equal(budget.purse(), purse, 'family are not paid wages');
assert.equal(budget.onClockHour({ hour: 11 }), null, 'two points cannot buy a load');

// The household's activity list keeps a week of what each member did and what it cost.
calendar.day = 20; budget.feed('kid', 30);
budget.charge('kid', 'till'); budget.charge('kid', 'till'); budget.charge('kid', 'harvest', { label: 'Harvested Heftroot' });
budget.record('kid', 'Squeezed dew at the vat');
assert.deepEqual(JSON.parse(JSON.stringify(budget.activity()[0])), { day: 20, members: { kid: [
  { what: 'Tilled soil', count: 2, points: 6 }, { what: 'Harvested Heftroot', count: 1, points: 2 }, { what: 'Squeezed dew at the vat', count: 1, points: 0 }] } });
const ledger = budget.serialize(); budget.restore({}); budget.restore(ledger);
assert.equal(budget.activity()[0].members.kid.length, 3, 'the list survives a save');
calendar.day = 26; assert.ok(budget.activity().some(entry => entry.day === 20));
calendar.day = 27; assert.ok(!budget.activity().some(entry => entry.day === 20), 'the eighth day drops off');

console.log('test-work-budget: ok');
