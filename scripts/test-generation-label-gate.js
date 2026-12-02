'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Real game loading branch plus the real worker bridge. Stub only scheduling,
// the worker transport and the expensive geometry so failures are deterministic.
const source = fs.readFileSync('docs/game.js', 'utf8');
const generator = fs.readFileSync('docs/js/cavern-generator.js', 'utf8');
const begin = source.indexOf('const playerEntry = _currentBuildingMapId === mapId;', source.indexOf('async function buildBuildingScene('));
const end = source.indexOf("} else if (mapId.startsWith('map_i_barn_'))", begin);
assert(begin > 0 && end > begin);
const load = new Function('window', 'document', 'requestAnimationFrame', `
  let _generationLabelHolds = 0;
  return async (mapId, _currentBuildingMapId, localeCavernDefinition, ensureCurrentBuildingLoad = () => {}) => {
    let mapData, loadSource;
    ${source.slice(begin, end)} }
    return loadSource;
  };
`);

function fixture(mode) {
  const events = [];
  let display = 'none', frames = 0;
  const label = { style: { get display() { return display; }, set display(value) {
    display = value;
    events.push(value);
  } } };
  const carve = name => events.push([name, display, frames]);
  const window = {
    TownMine: { floorFromMapId: id => id === 'mine', synthesizeFloorMapData: () => carve('mine'), recordFloorReached() {} },
    CavernSculptor: { carveMazeCavern() {
      carve('fallback');
      if (mode === 'carve-throws') throw Error('carve failed');
      return { claimed: new Set(['0,0']), solidRim: new Set(), entranceTiles: [[0,0]],
        nestTile: [0,0], mesh: { positions: [], indices: [] } };
    } },
  };
  const completions = [];
  class ControlledWorker {
    constructor() { if (mode === 'constructor') throw Error('constructor failed'); }
    postMessage({ id }) {
      carve('worker');
      if (mode === 'post' || mode === 'carve-throws') throw Error('post failed');
      completions.push(() => {
        if (mode === 'onerror') this.onerror({ message: 'worker crashed' });
        else this.onmessage({ data: mode === 'reply' ? { id, error: 'worker error reply' } : { id, floorData: {} } });
      });
      if (mode !== 'manual') queueMicrotask(completions.shift());
    }
    terminate() {}
  }
  vm.runInNewContext(generator, { window, Worker: mode === 'unavailable' ? undefined : ControlledWorker,
    WildernessMapGenerator: { makeRng: () => () => 0.5 }, performance: { now: () => 1 } });
  window.CavernGenerator.synthesizeCavernMapData = () => carve('assemble');
  window.CavernGenerator.synthesizeLocaleCavernMapData = () => carve('story');
  if (mode === 'legacy') delete window.CavernGenerator.generateCavernFloorAsync;
  return { events, completions, load: load(window, { getElementById: () => label }, fn => {
    queueMicrotask(() => { frames++; fn(); });
  }) };
}

(async () => {
  for (const [map, locale] of [['mine', false], ['story', true]]) {
    const test = fixture('ok');
    await test.load(map, 'outside', locale);
    assert.deepEqual(test.events, ['flex', [map, 'flex', 2], 'none']);
  }
  for (const mode of ['unavailable', 'constructor', 'post', 'onerror', 'reply', 'legacy']) {
    const test = fixture(mode);
    await test.load('map_i_den_a', 'outside');
    assert.deepEqual(test.events.filter(event => event[0] !== 'worker'), [
      'flex', ['fallback', 'flex', 2], ['assemble', 'flex', 2], 'none',
    ], mode + ' must show and paint the label before carving, then clear it');
  }
  const test = fixture('ok');
  await test.load('map_i_den_a', 'outside');
  assert.deepEqual(test.events, [['worker', 'none', 0], ['assemble', 'none', 0]]);
  const entry = fixture('ok');
  await entry.load('map_i_den_a', 'map_i_den_a');
  assert.deepEqual(entry.events, ['flex', ['worker', 'flex', 2], ['assemble', 'flex', 2], 'none']);
  const entryFallback = fixture('reply');
  await entryFallback.load('map_i_den_a', 'map_i_den_a');
  assert.deepEqual(entryFallback.events, ['flex', ['worker', 'flex', 2], ['fallback', 'flex', 2], ['assemble', 'flex', 2], 'none']);
  const failed = fixture('carve-throws');
  await assert.rejects(failed.load('map_i_den_a', 'outside'), /carve failed/);
  assert.equal(failed.events.at(-1), 'none');

  const concurrent = fixture('manual');
  const one = concurrent.load('map_i_den_a', 'map_i_den_a');
  const two = concurrent.load('map_i_den_b', 'map_i_den_b');
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(concurrent.completions.length, 2);
  concurrent.completions.shift()();
  await one;
  assert.equal(concurrent.events.at(-1), 'flex', 'one finished build cannot hide another build’s label');
  concurrent.completions.shift()();
  await two;
  assert.equal(concurrent.events.at(-1), 'none');
  console.log('Generation label: mine, story cave, six den fallbacks, loading paint, quiet background, and overlapping cleanup passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
