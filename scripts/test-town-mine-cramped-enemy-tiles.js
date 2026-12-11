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

function loadMine(source, floorTiles, exit, rngValues, hooks = {}) {
  let index = 0;
  const context = {
    console, Date, Math, setTimeout, fetch: async () => ({ ok: true, json: async () => mineConfig }),
    window: {
      WildernessMapGenerator: { makeRng: () => () => rngValues[index++ % rngValues.length] },
      CavernGenerator: { generateCavernFloor: seed => hooks.generate?.(seed) || ({
        cols: 40, rows: 40, floor: floorTiles, exitTiles: [exit], exitCol: exit[0], exitRow: exit[1], mesh: {},
      }), floorSurfaceMap: hooks.floorSurfaceMap },
      ...hooks.window,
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
  {
    const floor = [[2, 2], [3, 2]];
    let samples = 0;
    const mine = loadMine(current, floor, [2, 2], rngValues, {floorSurfaceMap(tiles, mesh) {
      samples++;
      assert.equal(tiles, floor);
      assert(mesh);
      return {byTile: {'2,2': .27, '3,2': -.11}, median: .27};
    }});
    const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(1));
    assert.equal(samples, 1, 'sample once per generated mine candidate');
    assert.equal(data.floorSurfaceByTile['2,2'], .27);
    assert.equal(data.floorSurfaceByTile['3,2'], -.11);
    assert.equal(data.floorSurfaceY, .27);
  }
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
  // The earlier fallback cannot recover a legal floor whose only non-exit tile is the natural nest.
  // Exercise the full generator's rejection/retry boundary, including persistent state ownership.
  const seeds = [], warnings = [], relocated = [];
  const recovery = loadMine(current, roomy, [12, 12], rngValues, {
    generate(seed) {
      seeds.push(seed);
      if (seeds.length === 1) return { cols: 40, rows: 40, floor: [[2, 10], [3, 10]], exitTiles: [[2, 10]], exitCol: 2, exitRow: 10, mesh: {} };
      return null;
    },
    window: {
      MineSkeeriFlock: { plan({ floor, count }) {
        const [col, row] = floor.length === 2 ? [3, 10] : [15, 15];
        return { target: count, birds: [{ col, row, region: 0 }], nest: { col, row }, tradition: 'natural' };
      } },
      WildernessCampfire: {
        previewMineFloorCampfire: (mapId, safe) => safe.length ? { mapId, x: 10.5, z: 10.5 } : null,
        relocateForGeneratedMineFloor: (mapId, safe) => relocated.push({ mapId, safe }),
      },
      __farmLog: message => warnings.push(message),
    },
  });
  const mapId = recovery.mapIdForFloor(12);
  const recovered = await recovery.synthesizeFloorMapData(mapId, { seed: 'forced-cramped' });
  assert.deepEqual(seeds, ['forced-cramped_layout', 'forced-cramped_retry_1_layout'], 'bad geometry is retried once with a replayable seed');
  assert.equal(recovered.mineGenerationAttempt, 2);
  assert.equal(recovered.mineGenerationSeed, 'forced-cramped_retry_1');
  assert.equal(recovered.mineGenerationRequestedSeed, 'forced-cramped');
  assert.equal(recovered.mineGenerationIssues.length, 0);
  assert.equal(recovered.mineEnemySpawns.length, recovered.mineEncounterMix.humanoids);
  assert(recovered.mineEnemySpawns.length >= 1);
  assert(!recovered.mineEnemySpawns.some(s => s.col === 10 && s.row === 10), 'previewed camp is reserved');
  assert.equal(relocated.length, 1, 'discarded candidate cannot relocate the camp');
  assert(relocated[0].safe.length > 8, 'only the accepted floor relocates the camp');
  assert(warnings[0].includes('forced-cramped') && warnings[0].includes('humanoids 0/'), 'rejected seed and deficiency are recorded');
  assert(warnings.some(line => line.includes('recovered forced-cramped')), 'successful recovery is logged');
  assert(recovery.bgmTracksForArea(mapId).length > 0, 'music follows accepted ghoul layout');

  // All three attempts fail: the second has usable ghouls but no flock or nest.
  // A simple issue-count comparison used to retain the first (no ghouls) instead.
  const exhaustedSeeds = [], exhaustedLogs = [], exhaustedRelocations = [];
  const exhausted = loadMine(current, roomy, [12, 12], rngValues, {
    generate(seed) {
      exhaustedSeeds.push(seed);
      if (exhaustedSeeds.length === 2) return null;
      return { cols: 40, rows: 40, floor: [[2, 10], [3, 10]], exitTiles: [[2, 10]], exitCol: 2, exitRow: 10, mesh: {} };
    },
    window: {
      MineSkeeriFlock: { plan({ floor, count }) {
        return floor.length === 2 ? { target: count, birds: [{ col: 3, row: 10, region: 0 }], nest: { col: 3, row: 10 } }
          : { target: count, birds: [], nest: null };
      } },
      WildernessCampfire: { relocateForGeneratedMineFloor: (_id, safe) => exhaustedRelocations.push(safe.length) },
      __farmLog: message => exhaustedLogs.push(message),
    },
  });
  const lastResort = await exhausted.synthesizeFloorMapData(mapId, { seed: 'all-invalid' });
  assert.deepEqual(exhaustedSeeds, ['all-invalid_layout', 'all-invalid_retry_1_layout', 'all-invalid_retry_2_layout'], 'retries are strictly bounded');
  assert.equal(lastResort.mineGenerationAttempt, 2, 'usable humanoid floor wins over an encounter with no humanoids');
  assert(lastResort.mineEnemySpawns.length > 0 && lastResort.mineGenerationIssues.length > 0, 'degraded fallback remains explicitly reported');
  assert(exhausted.bgmTracksForArea(mapId).length > 0, 'rejected final candidate cannot change accepted music');
  assert.equal(exhaustedRelocations.length, 1, 'only selected fallback commits camp placement');
  assert(exhaustedLogs.some(line => line.includes('exhausted 3 attempts') && line.includes('all-invalid_retry_1')), 'exhaustion identifies the selected seed');
  // The planar-only test harness does not load the flock system. A failed icicle
  // placement must still request a fresh cave through the same recovery loop.
  for (const counts of [[0, 8], [8], [0, 5, 2]]) {
    const seeds = [], warnings = [], relocated = [];
    let planCalls = 0; // Counts accepted and discarded planar plans independently of the encounter planner.
    const mine = loadMine(current, roomy, [12, 12], rngValues, {
      generate(seed) { seeds.push(seed); return null; },
      window: {
        UndergroundEnvironment: { mineTraditionForFloor: () => 'tothal' },
        MinePlanarEnvironment: { plan() {
          const count = counts[planCalls++];
          return { tradition: 'tothal', icicles: Array.from({length: count}, (_, i) => ({col: 2 + i, row: 2})) };
        } },
        WildernessCampfire: { relocateForGeneratedMineFloor: (_id, safe) => relocated.push(safe.length) },
        __farmLog: message => warnings.push(message),
      },
    });
    const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(65), {seed:'icicle-recovery'});
    assert.equal(seeds.length, counts.length, 'valid floors generate once; invalid icicle layouts retry at most three times');
    assert.equal(planCalls, counts.length);
    assert.equal(data.planarEnvironment.icicles.length, Math.max(...counts), 'retain the richest legal icicle plan on exhaustion');
    assert.equal(data.mineGenerationAttempt, counts.indexOf(Math.max(...counts)) + 1);
    assert.equal(relocated.length, 1, 'only the chosen cave affects persistent camps');
    if (counts[0] === 0) {
      assert(warnings.some(line => line.includes('icicles 0/8') && line.includes('icicle-recovery')), 'record failed icicle count and seed');
      assert.equal(data.mineGenerationIssues.length, counts.includes(8) ? 0 : 1);
    } else assert.equal(warnings.length, 0, 'good caves require no recovery logging');
  }
  // Kanthium and Hronium use the same bounded recovery without the flock planner.
  for (const [tradition, floor, field, minimum, label] of [
    ['kanthic', 85, 'plasmPatches', 3, 'plasm patches'],
    ['hronal', 75, 'lavaTiles', 6, 'lava tiles'],
  ]) {
    for (const counts of [[0, minimum], [minimum], [0, minimum - 1, 1]]) {
      let calls = 0; // Candidate hazard plans supplied to the production selection loop.
      const logs = [];
      const mine = loadMine(current, roomy, [12, 12], rngValues, {
        window: {
          UndergroundEnvironment: { mineTraditionForFloor: () => tradition },
          MinePlanarEnvironment: { plan() {
            const count = counts[calls++];
            return { tradition, [field]: Array.from({ length: count }, (_, i) =>
              tradition === 'kanthic' ? [[2 + i, 2, 0]] : { col: 2 + i, row: 2 }) };
          } },
          __farmLog: message => logs.push(message),
        },
      });
      const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floor), { seed: 'planar-recovery' });
      assert.equal(calls, counts.length);
      assert.equal(data.planarEnvironment[field].length, Math.max(...counts));
      assert.equal(data.mineGenerationAttempt, counts.indexOf(Math.max(...counts)) + 1);
      assert.equal(data.mineGenerationIssues.length, counts.includes(minimum) ? 0 : 1);
      if (!counts[0]) assert(logs.some(line => line.includes(label + ' 0/' + minimum)));
    }
  }
  console.log('town mine cramped enemy tiles: ok');
})().catch(error => { console.error(error); process.exit(1); });
