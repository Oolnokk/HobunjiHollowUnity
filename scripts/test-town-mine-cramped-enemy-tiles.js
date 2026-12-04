'use strict';

// A cramped mine cave (few wall-clear tiles) must still spawn every planned humanoid: ordinary rocks used to take the
// whole wall-clear pool, leaving a natural floor planned with ghouls with none (flaky "ghouls share natural floors" in
// test-mine-skeeri-flock.js). Roomy caves must place rocks and enemies exactly as before.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = p => fs.readFileSync(p, 'utf8');
const mineConfig = JSON.parse(read('docs/config/town-mine.json'));
const key = ([col, row]) => `${col},${row}`;

function loadMine(source, floorTiles, exit, rngValues) {
  let index = 0;
  const context = {
    console, Date, Math, setTimeout, fetch: async () => ({ ok: true, json: async () => mineConfig }),
    window: {
      WildernessMapGenerator: { makeRng: () => () => rngValues[index++ % rngValues.length] },
      CavernGenerator: { generateCavernFloor: () => ({
        cols: 40, rows: 40, floor: floorTiles, exitTiles: [exit], exitCol: exit[0], exitRow: exit[1], mesh: {},
      }) },
    },
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  context.window.TownMine.init({});
  return context.window.TownMine;
}

const rngValues = [0.18, 0.73, 0.41, 0.92, 0.05, 0.66, 0.29, 0.84, 0.57, 0.12];
const current = read('docs/js/town-mine.js');

(async () => {
  // A 3x4 room (2 wall-clear tiles) at the end of a long one-tile corridor.
  const cramped = [];
  for (let col = 2; col <= 30; col++) cramped.push([col, 10]);
  for (let row = 9; row <= 12; row++) for (let col = 31; col <= 33; col++) if (!(row === 10 && col === 31)) cramped.push([col, row]);
  cramped.push([31, 10]);
  for (const floorNumber of [12, 25, 38, 55]) {
    const mine = loadMine(current, cramped, [2, 10], rngValues);
    const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floorNumber));
    const planned = data.mineEncounterMix.humanoids;
    assert(planned >= 1, `floor ${floorNumber} plans humanoids`);
    assert(data.minePlacementSafeTileCount <= 8, 'the fixture is a cramped cave');
    assert.equal(data.mineEnemySpawns.length, planned, `floor ${floorNumber}: every planned humanoid spawns in a cramped cave`);
    assert(data.mineEnemySpawns.every(s => /^ghoul/.test(s.kind)), 'natural floors field ghouls');
    const floorKeys = new Set(cramped.map(key));
    const spawnKeys = data.mineEnemySpawns.map(s => key([s.col, s.row]));
    assert(spawnKeys.every(k => floorKeys.has(k)), 'spawns stay on walkable floor');
    assert.equal(new Set(spawnKeys).size, spawnKeys.length, 'no two enemies share a tile');
    assert(!spawnKeys.includes('2,10'), 'the arrival tile stays clear');
    const rockKeys = new Set(data.oreRocks.map(r => key([r.col, r.row])));
    assert(!spawnKeys.some(k => rockKeys.has(k)), 'no enemy inside a rock');
  }

  // Roomy caves: identical rocks and spawns to the previous generator.
  const roomy = [];
  for (let row = 1; row <= 22; row++) for (let col = 1; col <= 22; col++) roomy.push([col, row]);
  const fillCall = '    fillCrampedEnemyTiles(rng, enemyTiles, enemyKinds.length, enemyExcluded, safePlacementFloor, generated.floor, oreRocks);\n';
  assert(current.includes(fillCall), 'the shortfall fill runs right after the separated enemy pick');
  const before = current.replace(fillCall, ''); // The generator as it was before the fill.
  for (const floorNumber of [12, 38, 55]) {
    const mine = loadMine(current, roomy, [12, 12], rngValues);
    const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floorNumber));
    assert.equal(data.mineEnemySpawns.length, data.mineEncounterMix.humanoids);
    {
      const old = loadMine(before, roomy, [12, 12], rngValues);
      const baseline = await old.synthesizeFloorMapData(old.mapIdForFloor(floorNumber));
      assert.deepEqual(JSON.parse(JSON.stringify(data.mineEnemySpawns)), JSON.parse(JSON.stringify(baseline.mineEnemySpawns)), `floor ${floorNumber}: roomy spawns unchanged`);
      assert.deepEqual(JSON.parse(JSON.stringify(data.oreRocks)), JSON.parse(JSON.stringify(baseline.oreRocks)), `floor ${floorNumber}: roomy rocks unchanged`);
    }
  }
  console.log('town mine cramped enemy tiles: ok');
})().catch(error => { console.error(error); process.exit(1); });
