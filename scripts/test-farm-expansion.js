'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = { addEventListener() {} }; // Keep the real topology and water simulation in one isolated world.
const context = vm.createContext({ window });
const load = name => vm.runInContext(fs.readFileSync(`docs/js/${name}.js`, 'utf8'), context);
load('farm-expansion');

const farm = window.FarmExpansion;
const snapshot = () => JSON.parse(JSON.stringify(farm.serialize()));
const ids = () => Array.from(farm.options(), section => section.id);
const wallet = { gold: 75000 };
const startTile = { type: 'grass', water: 0 };
const grid = Array.from({ length: 26 }, () => Array.from({ length: 36 }, () => ({ ...startTile })));
const tile = (c, r) => grid[r]?.[c];
const completed = [];
let saved, now = 250.5, owner = false, fail = false, writes = 0;
let schedule;
window.NpcScheduling = { registerTargetOverride: (_key, provider) => { schedule = provider; } };
farm.init({
  isOwner: () => owner,
  canStand: (c, r) => !!tile(c, r) && r !== 12,
  now: () => now,
  inventory: wallet,
  save: () => {
    writes++;
    if (fail) return false;
    saved = { gold: wallet.gold, state: snapshot() };
    return true;
  },
  onComplete: section => {
    completed.push(section.id);
    farm.populateSection(grid, section, () => ({ ...startTile }));
  },
});

assert.deepEqual(ids(), ['nw', 'ne', 's']);
assert.equal(farm.buy('nw').ok, false);
owner = true;
assert.equal(farm.buy('sw').ok, false);
fail = true;
assert.equal(farm.buy('nw').ok, false);
assert.equal(wallet.gold, 75000);
assert.equal(farm.active, false);
fail = false;
assert.equal(farm.buy('nw').ok, true);
assert.deepEqual(saved, { gold: 70000, state: { open: [], job: { id: 'nw', start: 250.5 } } });
assert.equal(farm.buy('s').ok, false);
assert.equal(tile(-1, 8), undefined);

const workers = [{ id: 'dzibim_khibu' }, { id: 'nashka_khibu' }];
let prior = workers.map(schedule);
for (let hour = 251; hour < 322; hour++) {
  farm.tick(hour);
  const current = workers.map(schedule);
  assert.notEqual(current[0].r, current[1].r);
  current.forEach((target, index) => {
    assert.equal(target.c, 0);
    assert.notEqual(target.r, prior[index].r);
    assert.notEqual(target.r, 12);
    assert.equal(target.rotY, -90);
    assert.equal(target.toolKey, 'pickshovel');
  });
  farm.tick(hour + 0.1);
  assert.equal(schedule(workers[0]), current[0], 'targets change only when the hour changes');
  prior = current;
}

farm.restore(saved.state);
assert.equal(farm.active, true);
farm.tick(322.499);
assert.deepEqual(completed, []);
fail = true;
farm.tick(322.5);
assert.equal(farm.active, true);
assert.deepEqual(completed, []);
const attempts = writes;
farm.tick(322.8);
assert.equal(writes, attempts, 'a failed completion write retries at the next hour');
fail = false;
farm.tick(323);
assert.deepEqual(completed, ['nw']);
assert.equal(schedule, null);
assert.equal(farm.price, 10000);
assert.equal(farm.bounds.minCol, -36);
assert.ok(tile(-1, 8), 'the western section adjoins the original farm');
assert.equal(tile(-1, 26), undefined, 'a diagonal section stays unexcavated');

assert.equal(farm.buy('s').ok, true);
const oldStart = snapshot().job.start;
farm.rebaseClock(300, 30);
assert.equal(snapshot().job.start, oldStart - 270);
farm.restore(snapshot());
assert.equal(farm.active, true, 'a clock reset can rebase the original start before the first day');
farm.tick(oldStart - 270 + 72);
assert.deepEqual(completed, ['nw', 's']);
assert.equal(farm.bounds.rows, 52);
assert.equal(tile(-1, 26), undefined, 'the L-shaped farm still has a cliff in its inside corner');

load('water-system');
const tileTypes = { GRASS: 'grass', ROCK: 'rock', TRENCH: 'trench', RAISED: 'raised', RIVER: 'river', STREAM: 'stream' };
window.WaterSystem.init({
  ROWS: 26, COLS: 36, calendar: { isRaining: false }, TileType: tileTypes, MAX_WATER: 1, RAIN_RATE: 0.1,
  isSolid: type => type === 'rock', clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  getGrid: () => grid, getTownGrid: () => null,
});
tile(0, 8).water = 0.9;
Object.assign(tile(-1, 8), { type: 'trench', depth: 1, water: 0 });
window.WaterSystem.recomputeWater(false);
assert.ok(tile(-1, 8).water > 0.1 && tile(-1, 8).flow, 'water flows across the cleared cliff seam');

// Daily advancement and the ordinary farm serializer both use signed tile coordinates.
load('crop-growth');
window.CropGrowth.init({
  COLS: 36, ROWS: 26, getGrid: () => grid, getCalendar: () => ({}), TileType: tileTypes, MAX_WATER: 1,
  cropData: { grain: { idealMin: 0, idealMax: 1, growDays: 2, needsAdjacentDitch: true } },
  cardinalNeighbors: (c, r) => [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]]
    .filter(([col, row]) => tile(col, row)).map(([col, row]) => ({ col, row })),
});
Object.assign(tile(-2, 8), { type: 'tilled', crop: 'grain', cropAge: 1, water: 0.5 });
window.CropGrowth.tickCropDay();
assert.equal(tile(-2, 8).cropAge, 2);
assert.equal(tile(-2, 8).cropReady, true);
load('farm-editor');
window.FormatUtils = { clamp: (value, min, max) => Math.max(min, Math.min(max, value)) };
window.HousePieces = { getFixtureInventory: () => [] };
window.FarmEditor.init({
  COLS: 36, ROWS: 26, getGrid: () => grid, getPlayerData: () => ({ worldId: 'farm' }),
  createDayOneTile: () => ({ ...startTile }), getShippingBoxObject: () => null, getSupplyBoxObject: () => null,
  getHousePieces: () => [], getFarmBuildings: () => [], getWorldRoutes: () => [],
  getWorldNpcPaths: () => [], getWorldTransitions: () => [], threeContainer: { addEventListener() {} },
  TileType: tileTypes, CropType: { NONE: '' }, processingFurnitureObjects: new Set(), interiorFurnitureObjects: [],
});
const layout = window.FarmEditor.captureFarmLayout(null);
assert.equal(layout.tiles.find(record => record.c === -2 && record.r === 8).cropReady, true);
Object.assign(tile(-2, 8), { ...startTile, crop: '', cropReady: false });
window.FarmEditor.applyFarmLayoutToGrid(layout);
assert.equal(tile(-2, 8).crop, 'grain');
assert.equal(tile(-2, 8).cropReady, true);

for (const [id, price] of [['sw', 15000], ['ne', 20000], ['se', 25000]]) {
  assert.equal(farm.price, price);
  now += 100;
  assert.equal(farm.buy(id).ok, true);
  farm.tick(now + 72);
}
assert.equal(wallet.gold, 0);
assert.equal(farm.bounds.cols - farm.bounds.minCol, 108);
assert.equal(farm.bounds.rows, 52);
assert.equal(farm.bounds.tileCount, 5616);
assert.deepEqual(ids(), []);
assert.equal(farm.buy('s').ok, false);
const indices = new Set();
for (let r = 0; r < 52; r++) for (let c = -36; c < 72; c++) {
  const index = farm.tileIndex(c, r);
  indices.add(index);
  assert.equal(farm.indexCol(index), c);
  assert.equal(farm.indexRow(index), r);
}
assert.equal(indices.size, 5616);
farm.restore({ open: ['sw', 'se', 'nw', 'foo', 'nw'] });
assert.deepEqual(snapshot(), { open: ['nw', 'sw'], job: null }, 'ignore disconnected, unknown, and duplicate sections');
console.log('Farm purchase, hourly targets, save recovery, seam irrigation, and full expansion passed.');
