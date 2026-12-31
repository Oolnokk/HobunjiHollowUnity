#!/usr/bin/env node
// Run with: node scripts/test-mine-floor-config-skip-farm-hydration.js
// Behavior coverage for two console-error/perf fixes:
//  1. Procedural town-mine floors (map_i_town_mine_f_*) have no authored
//     config/maps file, so both interior config loaders must resolve their
//     null procedural fallback without fetching; authored interiors
//     (including map_i_town_mine_safe) still fetch exactly once.
//  2. A farm-layout save refused by the expected hydration guard returns
//     false and writes nothing, but logs at debug level instead of
//     console.error; genuine save failures still console.error. A Nursery
//     seeded pre-hydration retries its refused save once after hydration.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const sceneRecord = () => ({ scene: { traverse() {} } }); // Loaders only walk the scene when authored config applies.

async function testInteriorLoaders() {
  // --- interior-environment-runtime.js ---
  const envFetches = [];
  const envWindow = { THREE: {}, __farmLog() {} };
  vm.runInNewContext(read('docs/js/interior-environment-runtime.js'), {
    window: envWindow,
    location: { pathname: '/' },
    document: { getElementById: () => null },
    performance,
    setInterval: () => 0, // Startup retry timer is not under test; never run it.
    clearInterval() {},
    queueMicrotask,
    fetch: async url => {
      envFetches.push(url);
      return { ok: true, json: async () => ({ wallHeight: 2.5 }) };
    },
  }, { filename: 'interior-environment-runtime.js' });
  const env = envWindow.InteriorEnvironmentRuntime;
  assert.equal(env.installed, true);
  assert.equal(await env.applyEnvironmentToScene('map_i_town_mine_f_001', sceneRecord()), null,
    'mine floor keeps the null procedural environment fallback');
  assert.equal(await env.applyEnvironmentToScene('map_i_town_mine_f_045', sceneRecord()), null);
  assert.deepEqual(envFetches, [], 'procedural mine floors must not fetch a config that cannot exist');
  const safe = await env.applyEnvironmentToScene('map_i_town_mine_safe', sceneRecord());
  assert.equal(safe.environment.wallHeight, 2.5, 'authored mine safe room still loads its config');
  assert.deepEqual(envFetches, ['config/maps/map_i_town_mine_safe.json'],
    'only the authored interior fetches, exactly once');

  // --- interior-fire-floor-runtime.js ---
  const floorFetches = [];
  const floorWindow = {
    THREE: {},
    ProceduralFurniture: { CATALOG: {}, buildFurnitureGroup() {} },
    AuthoredFurniture: { load: async () => null, peek: () => null, buildGroup() {} },
    __farmLog() {},
  };
  vm.runInNewContext(read('docs/js/interior-fire-floor-runtime.js'), {
    window: floorWindow,
    document: { addEventListener() {} },
    performance,
    setTimeout: () => 0, // One-shot hook retries are not under test; never run them.
    queueMicrotask,
    fetch: async url => {
      floorFetches.push(url);
      return { ok: true, json: async () => ({ floorStyle: { tint: '#aabbcc' } }) };
    },
  }, { filename: 'interior-fire-floor-runtime.js' });
  const floor = floorWindow.InteriorFireFloorRuntime;
  assert.equal(floor.installed, true);
  assert.equal(await floor.applyFloorStyleToScene('map_i_town_mine_f_001', sceneRecord()), 0,
    'mine floor keeps the null procedural floor-style fallback');
  assert.equal(await floor.applyFloorStyleToScene('map_i_town_mine_f_120', sceneRecord()), 0);
  assert.deepEqual(floorFetches, [], 'procedural mine floors must not fetch a config that cannot exist');
  assert.equal(await floor.applyFloorStyleToScene('map_i_town_mine_safe', sceneRecord()), 0,
    'authored config applies (no floor materials in the stub scene)');
  assert.deepEqual(floorFetches, ['config/maps/map_i_town_mine_safe.json'],
    'only the authored interior fetches, exactly once');
}

function testFarmHydrationLogDowngrade() {
  const stored = JSON.stringify({ version: 3, objects: {}, tiles: [], decor: [], buildings: [], furniture: [], housePieces: [] });
  let persisted = stored;
  let writes = 0;
  let failWrites = false;
  const consoleErrors = [];
  const debugLogs = [];
  const window = {
    __hobunjiPlayerProfile: { worldId: 'world_hydration_test' },
    __hobunjiGameStarted: false, // Saved world exists but has not hydrated yet.
    addEventListener() {},
    HousePieces: { getFixtureInventory: () => [] },
    FarmProduction: { serialize: () => [] },
  };
  vm.runInNewContext(read('docs/js/farm-editor.js'), {
    window,
    console: { error: (...args) => consoleErrors.push(args), warn() {}, log() {} },
    localStorage: {
      getItem: key => (key === 'hobunji_farm_layout_v3:world_hydration_test' ? persisted : null),
      setItem(key, value) {
        if (failWrites) throw new Error('QuotaExceededError');
        if (key === 'hobunji_farm_layout_v3:world_hydration_test') { persisted = value; writes++; }
      },
      removeItem() {},
    },
    document: { getElementById: () => null, querySelector: () => null },
  }, { filename: 'farm-editor.js' });
  window.FarmEditor.init({
    threeContainer: { addEventListener() {} },
    getPlayerData: () => window.__hobunjiPlayerProfile,
    PROCESSING_FURNITURE_DEFS: {},
    DECORATIVE_FURNITURE_DEFS: {},
    getShippingBoxObject: () => null, getSupplyBoxObject: () => null,
    getHousePieces: () => [], getFarmBuildings: () => [],
    getWorldRoutes: () => [], getWorldNpcPaths: () => [], getWorldTransitions: () => [],
    COLS: 0, ROWS: 0,
    getCurrentArea: () => 'farm', getGrid: () => [],
    worldObjects: new Map(), processingFurnitureObjects: new Set(), interiorFurnitureObjects: [],
    debugLog: (message, level) => debugLogs.push({ message, level }),
  });

  // Expected hydration block: refused, nothing written, debug log only.
  assert.equal(window.FarmEditor.saveFarmLayout(), false, 'pre-hydration save is still refused');
  assert.equal(writes, 0, 'pre-hydration save writes nothing');
  assert.equal(persisted, stored, 'stored layout is untouched');
  assert.deepEqual(consoleErrors, [], 'expected hydration block must not console.error');
  assert.equal(debugLogs.length, 1);
  assert.match(debugLogs[0].message, /deferred until hydration/);
  assert.notEqual(debugLogs[0].level, 'error', 'hydration deferral is not logged as an error');

  // Genuine failure after hydration: still a console error.
  window.__hobunjiGameStarted = true;
  failWrites = true;
  assert.equal(window.FarmEditor.saveFarmLayout(), false);
  assert.equal(consoleErrors.length, 1, 'genuine save failure still console.errors');
  assert.equal(debugLogs.at(-1).level, 'error');

  // Healthy save after hydration still succeeds.
  failWrites = false;
  assert.equal(window.FarmEditor.saveFarmLayout(), true, 'post-hydration save succeeds as before');
  assert.equal(writes, 1);
}

function testNurserySaveRetry() {
  const buildings = [];
  let saveAttempts = 0;
  let memberSaves = 0;
  const window = {
    __hobunjiGameStarted: false, // Seeding happens before the saved world hydrates.
    FarmAnimals: {
      init(deps) { this.deps = deps; },
      addFromItem() {}, assignToBarn() {}, respawnWorldLivestock() {},
      tickResources() {}, tickHearts() {}, tickBreedingProgress() {},
      resolveBreedingParent: () => null,
    },
    FarmBuildings: {
      BARN_PIECES: {},
      init(deps) { this.deps = deps; },
      canPlaceAt: () => true,
      spawnEntry(entry) { entry._worldObj = {}; },
      clearFootprint() {},
      demolish() { return { ok: true }; },
    },
    FarmTroughs: { init() {}, synthesizeBarnInteriorMapData: () => ({}) },
    FarmPanel: { init() {}, render() {} },
    __farmLog() {},
  };
  const context = {
    window,
    console,
    document: { readyState: 'complete', body: null, getElementById: () => null, addEventListener() {} },
    MutationObserver: undefined,
    queueMicrotask,
  };
  context.window.window = window;
  vm.createContext(context);
  vm.runInContext(read('docs/js/livestock-nursery.js'), context, { filename: 'livestock-nursery.js' });
  window.FarmAnimals.init({ loadWorldLivestock: () => [], saveWorldLivestock() {} });
  window.FarmBuildings.init({
    getFarmBuildings: () => buildings,
    getBarnTiers: () => ({}),
    COLS: 60, ROWS: 50,
    // Mirrors FarmEditor: refused (false) until hydration, then succeeds.
    saveFarmLayout() { saveAttempts++; return window.__hobunjiGameStarted === true; },
    saveMemberWorldData() { memberSaves++; },
    enterBuilding() {},
  });

  const nursery = window.LivestockNursery.ensureBuilding();
  assert.ok(nursery && buildings.includes(nursery), 'Nursery still seeds in memory pre-hydration');
  assert.equal(saveAttempts, 1, 'seed-time save is attempted as before');
  assert.equal(memberSaves, 1, 'member world save at seed time is unchanged');

  window.LivestockNursery.ensureBuilding();
  assert.equal(saveAttempts, 1, 'no retry spam while still hydrating');

  window.__hobunjiGameStarted = true;
  window.LivestockNursery.ensureBuilding();
  assert.equal(saveAttempts, 2, 'refused seed save is retried once after hydration');
  window.LivestockNursery.ensureBuilding();
  assert.equal(saveAttempts, 2, 'retry happens once, not on every ensure call');
}

async function main() {
  await testInteriorLoaders();
  testFarmHydrationLogDowngrade();
  testNurserySaveRetry();
  console.log('Mine-floor config fetch skip, farm hydration log downgrade, Nursery save retry: OK');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
