const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const temporaryLocalesSource = fs.readFileSync('docs/js/temporary-locales.js', 'utf8'); // Real generic locale placement engine exercised below.
const policySource = fs.readFileSync('docs/js/porakaneki-camp-placement-policy.js', 'utf8'); // Real Porakaneki clutter/fallback adapter under test.
const banditCampSource = fs.readFileSync('docs/js/bandit-camps.js', 'utf8'); // Guards every bandit fallback retaining the hard chunk exclusion.
const loaderSource = fs.readFileSync('docs/js/house-pieces.js', 'utf8'); // Production parser-time ordering contract.

function makeDenseZone(cols = 30, rows = 30) {
  const tiles = Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => ({ // Contiguous left-side boulder must be removed as one shell if a large camp touches it.
    height: 0,
    water: false,
    path: false,
    ramp: false,
    waterfall: false,
    terrain: (col >= 15) ? 'shrub' : 'rock',
    rockKind: (col >= 15) ? null : 'undiggableBoulder', // Shared fixture boulder should disappear as one shell, even beyond a stamped footprint.
    boulderId: (col >= 15) ? null : 'test-boulder', // Identifies the whole artificial rock component across the dense zone.
    generatedObjectId: (col >= 15) ? null : 'test-boulder', // Tests cleanup of the source collider metadata.
    generatedObjectType: (col >= 15) ? null : 'undiggableBoulder',
    occupiedBy: `porakaneki_clutter_${col}_${row}`,
  })));
  const objects = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
    objects.push({
      id: `porakaneki_clutter_${col}_${row}`,
      type: 'unique',
      x: col,
      y: row,
      w: 1,
      h: 1,
      localeMeta: true,
    });
  }
  return { cols, rows, tiles, objects, entry: { x: 0, y: 0 } };
}

function makeChiefLocale() {
  return {
    id: 'locale_porakaneki_camp_chief',
    tiles: {
      '0,0': { type: 'grass' },
      '12,0': { type: 'grass' },
      '0,10': { type: 'grass' },
      '12,10': { type: 'grass' },
      '6,5': { type: 'grass' },
    },
    objects: [
      { id: 'tent', kind: 'tent', key: 'tent', label: 'Tent', col: 1, row: 1, w: 2, h: 2 },
    ],
    placement: {
      clearanceTiles: 3,
      requiresFlatGround: true,
      minDistanceFromEntry: 14,
    },
  };
}

let currentArea = 'map_western_slope';
let campSnapshot = { zones: { map_western_slope: { camps: [] } } };
let liveGrid = Array.from({ length: 30 }, (_, row) => Array.from({ length: 30 }, (_, col) => ({
  type: (col >= 15) ? 'shrub' : 'rock',
  ...((col >= 15) ? {} : { rockKind: 'undiggableBoulder', boulderId: 'map_western_slope:test-boulder', generatedObjectId: 'test-boulder', generatedObjectType: 'undiggableBoulder' }),
})));
let refreshCount = 0;
let banditTickCount = 0;
let boulderCacheInvalidations = 0; // Verifies that clearing live rock tiles invalidates the cached welded shell index.

const contextWindow = {
  BanditCamps: {
    updateCampBanners() { banditTickCount += 1; return 'bandit-tick'; },
  },
  GridTileAccessors: {
    getCurrentArea: () => currentArea,
    getActiveGrid: () => liveGrid,
  },
  ZoneRegrowth: {
    refreshZoneGroundVisuals(zoneId) {
      assert.equal(zoneId, currentArea);
      refreshCount += 1;
    },
  },
  PorakanekiCamps: {
    debugSnapshot: () => campSnapshot,
  },
  ZoneTerrainFeatures: {
    invalidateBoulderIndex(grid) { assert.equal(grid, liveGrid); boulderCacheInvalidations++; },
  },
};
contextWindow.WildernessObjectFootprints = require('../docs/js/wilderness-object-footprints.js'); // Use the production whole-boulder footprint policy during VM camp placement.
contextWindow.window = contextWindow;
const context = vm.createContext({
  window: contextWindow,
  globalThis: contextWindow,
  console,
  Math,
  Date,
  Set,
  Map,
  Object,
  Number,
  String,
});

context.window.WildernessPlacementRules = require('../docs/js/wilderness-placement-rules.js');
vm.runInContext(temporaryLocalesSource, context, { filename: 'temporary-locales.js' });
vm.runInContext(policySource, context, { filename: 'porakaneki-camp-placement-policy.js' });

assert.equal(contextWindow.PorakanekiCampPlacementPolicy.version, 4);
assert.match(loaderSource, /\['PorakanekiCampPlacementPolicy', 'porakaneki-camp-placement-policy\.js\?v=[A-Za-z0-9_.-]+'\]/, 'placement policy is parser-loaded');
assert(loaderSource.indexOf("['PorakanekiCampPlacementPolicy'") < loaderSource.indexOf("['PorakanekiCamps'"), 'placement policy loads before camp generation');
assert(loaderSource.indexOf("['PorakanekiCamps'") < loaderSource.indexOf("['PorakanekiMapMarkers'"), 'camp state still updates before map proxies');
assert(banditCampSource.includes('avoidChunks = porakanekiAvoidChunks(zoneId)'),
  'bandit placement must derive hard chunk exclusions from the Porakaneki reservation API');
assert(/while \(!instance && \(window\.TribeCamps \|\| window\.PorakanekiCamps\)\?\.reduceHuntingCampsForBandit\?\.\(zoneId\)\)/.test(banditCampSource),
  'bandit placement must reduce hunting camps before accepting fewer bandit camps');
assert(!banditCampSource.includes('avoidChunks: []'),
  'no bandit placement fallback may explicitly drop the hard chunk exclusion');

// The shared temporary-locale finder must honor opposite-edge preferences
// without allowing that preference to bypass terrain or streamed-chunk blockers.
const directionalZone = {
  cols: 64, rows: 40,
  tiles: Array.from({ length: 40 }, () => Array.from({ length: 64 }, () => ({ height: 0, water: false }))),
  objects: [],
};
const directionalLocale = { tiles: { '0,0': { type: 'grass' }, '3,3': { type: 'grass' } }, placement: { clearanceTiles: 0, requiresFlatGround: false } };
const leftSite = contextWindow.TemporaryLocales.findSite(directionalZone, directionalLocale, { preferredPoint: { col: 0, row: 20 }, rng: () => 0.5 });
const rightSite = contextWindow.TemporaryLocales.findSite(directionalZone, directionalLocale, { preferredPoint: { col: 64, row: 20 }, rng: () => 0.5 });
assert.equal(leftSite.x, 0, 'low-end Porakaneki site is closest to the western edge');
assert.equal(rightSite.x, 60, 'high-end Omgurku site is closest to the eastern edge');
assert.equal(leftSite.y, rightSite.y, 'opposite-edge preferences use the same transverse center');
const chunkLimitedSite = contextWindow.TemporaryLocales.findSite(directionalZone, directionalLocale, {
  preferredPoint: { col: 0, row: 20 }, chunkSizeTiles: 16, avoidChunks: ['0,0', '0,1', '0,2'], rng: () => 0.5,
});
assert(chunkLimitedSite.x >= 16, 'the preferred edge must never override excluded bandit or rival streamed chunks');
directionalZone.tiles[18][0].water = true;
const blockedEdgeSite = contextWindow.TemporaryLocales.findSite(directionalZone, directionalLocale, { preferredPoint: { col: 0, row: 20 }, rng: () => 0.5 });
assert(blockedEdgeSite && !(blockedEdgeSite.x === 0 && blockedEdgeSite.y === 18), 'a preferred site still respects blocked water tiles');

// This is the production failure shape: every otherwise-valid tile has an
// ordinary procedural shrub/rock occupancy record. Before the policy, the
// large chief footprint has no legal site at all because every one of those
// records is type=unique + localeMeta=true.
const denseZone = makeDenseZone();
const chiefLocale = makeChiefLocale();
const instance = contextWindow.TemporaryLocales.stamp(denseZone, chiefLocale, {
  instanceId: 'porakaneki_chief_reservation_map_western_slope',
  clearableTypes: new Set(),
  clearanceTiles: 3,
  requiresFlatGround: true,
  minDistanceFromEntry: 14,
  rng: () => 0.5,
});
assert(instance, 'Porakaneki chief camp must still receive a site in shrub/rock-dense wilderness');
assert(instance.removedObjectSnapshots.length > 0, 'placement records the ordinary clutter displaced by the camp');
assert(instance.removedObjectSnapshots.every(snapshot => snapshot.type === 'shrub' || snapshot.srcBoulderId === 'test-boulder'), 'only procedural clutter and whole displaced boulder components become clearable');
assert(contextWindow.PorakanekiCampPlacementPolicy.debugSnapshot().placements.some(placement => placement.id === instance.id && placement.clearedTiles > instance.removedObjectSnapshots.length), 'a boulder extending beyond the stamped clearing is tracked in the full live-grid removal');
assert(instance.removedObjectSnapshots.every(snapshot => snapshot.srcType === 'shrub' || snapshot.srcType === 'rock'), 'original terrain type is retained for live-grid restoration');

// The adapter must not weaken TemporaryLocales globally. The same synthetic
// occupancy remains a hard blocker for unrelated temporary locales.
const unrelatedZone = makeDenseZone();
const unrelated = contextWindow.TemporaryLocales.stamp(unrelatedZone, chiefLocale, {
  instanceId: 'some_other_runtime_locale',
  clearableTypes: new Set(),
  clearanceTiles: 0,
  requiresFlatGround: true,
  minDistanceFromEntry: 0,
  rng: () => 0.5,
});
assert.equal(unrelated, null, 'non-Porakaneki temporary locales keep the original blocker policy');

// When the camp is actually active in the map the same saved snapshots clear
// its live grid; seasonal migration restores the old chief-camp clearing.
campSnapshot.zones.map_western_slope.camps = [{ id: instance.id }];
assert.equal(contextWindow.BanditCamps.updateCampBanners(0.2), 'bandit-tick');
assert.equal(banditTickCount, 1);
assert(refreshCount >= 1, 'active camp clearing refreshes the current wilderness visuals');
assert(boulderCacheInvalidations >= 1, 'clearing a camp invalidates cached welded boulder meshes');
assert.equal(liveGrid[0][0].type, 'grass', 'a boulder belonging to the camp but extending outside its stamped footprint is also cleared');
assert.equal(liveGrid[0][0].boulderId, undefined, 'extended boulder cells lose their collider metadata');
for (const snapshot of instance.removedObjectSnapshots.slice(0, 12)) {
  const tile = liveGrid[snapshot.y][snapshot.x]; // Cleared live terrain must not still contain an invisible rock collider.
  assert.equal(tile.type, 'grass', 'active camp removes procedural clutter from its live footprint');
  assert.equal(tile.rockKind, undefined, 'camp clearing removes rockKind so camps stay at ground height');
  assert.equal(tile.boulderId, undefined, 'camp clearing removes boulderId so rebuilt shell meshes cannot return');
  assert.equal(tile.generatedObjectId, undefined, 'camp clearing removes the old procedural resource object');
  assert.equal(tile.generatedObjectType, undefined, 'camp clearing removes the resource classification');
}

// A newly regrown rock is still not allowed to occupy an already-active tent clearing.
const regrowSnapshot = instance.removedObjectSnapshots.find(entry => entry.srcBoulderId); // Previously cleared boulder tile used to simulate live rock regrowth.
assert(regrowSnapshot, 'fixture includes a replaced boulder tile');
const regrowTile = liveGrid[regrowSnapshot.y][regrowSnapshot.x]; // Live-grid terrain may change independently via ZoneRegrowth.
regrowTile.type = 'rock';
regrowTile.rockKind = 'undiggableBoulder';
regrowTile.boulderId = 'map_western_slope:test-boulder';
contextWindow.BanditCamps.updateCampBanners(0.2);
assert.equal(regrowTile.type, 'grass', 'an active camp re-clears a regenerated rock instead of allowing it to raise the tent');
assert.equal(regrowTile.boulderId, undefined, 'regenerated boulder collision metadata is removed again');

campSnapshot.zones.map_western_slope.camps = [];
contextWindow.BanditCamps.updateCampBanners(0.2);
assert.equal(banditTickCount, 3);
assert.equal(liveGrid[0][0].type, 'rock', 'the entire boulder, including cells outside the chief camp, returns after migration');
assert.equal(liveGrid[0][0].boulderId, 'map_western_slope:test-boulder', 'restoring the full boulder preserves its exact map-prefixed live-grid identity');
for (const snapshot of instance.removedObjectSnapshots.slice(0, 12)) {
  const tile = liveGrid[snapshot.y][snapshot.x]; // Migration restores the original world terrain, not merely its visible paint.
  assert.equal(tile.type, snapshot.srcType, 'inactive seasonal chief reservation restores its prior terrain type');
  if (snapshot.srcBoulderId) assert.equal(tile.boulderId, 'map_western_slope:test-boulder', 'migration restores the real merged boulder ID rather than the placement-view ID');
  else assert.equal(tile.boulderId, undefined, 'migration keeps shrub tiles free of boulder metadata');
}

// A rebuilt/re-entered grid is a new object, so the policy must not assume an
// old applied-set means the clearing is still present.
liveGrid = Array.from({ length: 30 }, (_, row) => Array.from({ length: 30 }, (_, col) => ({
  type: (col >= 15) ? 'shrub' : 'rock',
  ...((col >= 15) ? {} : { rockKind: 'undiggableBoulder', boulderId: 'map_western_slope:test-boulder', generatedObjectId: 'test-boulder', generatedObjectType: 'undiggableBoulder' }),
})));
campSnapshot.zones.map_western_slope.camps = [{ id: instance.id }];
contextWindow.BanditCamps.updateCampBanners(0.2);
for (const snapshot of instance.removedObjectSnapshots.slice(0, 12)) {
  assert.equal(liveGrid[snapshot.y][snapshot.x].type, 'grass', 'camp clearing is re-applied after a wilderness grid rebuild/re-entry');
}

// Runtimes that expose activeCampIds() are never asked for a full per-frame
// debugSnapshot(); the clearing still follows the camp's active state.
contextWindow.PorakanekiCamps = {
  activeCampIds: zoneId => (campSnapshot.zones[zoneId]?.camps || []).map(camp => camp.id),
  debugSnapshot() { throw new Error('per-frame clutter sync must not build a debug snapshot'); },
};
campSnapshot.zones.map_western_slope.camps = [];
contextWindow.BanditCamps.updateCampBanners(0.2);
assert.equal(liveGrid[instance.removedObjectSnapshots[0].y][instance.removedObjectSnapshots[0].x].type, instance.removedObjectSnapshots[0].srcType, 'id-list runtime still restores a migrated camp clearing');
campSnapshot.zones.map_western_slope.camps = [{ id: instance.id }];
contextWindow.BanditCamps.updateCampBanners(0.2);
for (const snapshot of instance.removedObjectSnapshots.slice(0, 12)) {
  assert.equal(liveGrid[snapshot.y][snapshot.x].type, 'grass', 'id-list runtime re-applies an active camp clearing');
}

// avoidPoints: a generic minimum-distance-from-arbitrary-points constraint
// on TemporaryLocales.stamp itself (not Porakaneki-specific -- see its own
// comment), used by both porakaneki-camps-runtime.js and bandit-camps.js so
// neither system's camps land right next to the other's regardless of which
// one claims its site first.
function makeFlatZone(cols, rows) {
  const tiles = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({
    height: 0, water: false, path: false, ramp: false, waterfall: false, terrain: 'grass', occupiedBy: null,
  })));
  return { cols, rows, tiles, objects: [], entry: { x: 0, y: 0 } };
}
function makeSmallLocale(id = 'locale_test_small') {
  return {
    id,
    tiles: { '0,0': { type: 'grass' }, '2,0': { type: 'grass' }, '0,2': { type: 'grass' }, '2,2': { type: 'grass' } },
    objects: [],
    placement: { clearanceTiles: 0, requiresFlatGround: true, minDistanceFromEntry: 0 },
  };
}

{
  const zone = makeFlatZone(20, 20);
  const locale = makeSmallLocale();
  const avoidPoints = [{ col: 5, row: 5, minDistance: 6 }];
  const instance = contextWindow.TemporaryLocales.stamp(zone, locale, {
    instanceId: 'avoid_points_check',
    clearableTypes: new Set(),
    clearanceTiles: 0,
    requiresFlatGround: true,
    minDistanceFromEntry: 0,
    avoidPoints,
    rng: () => 0.999, // Picks from the end of the shuffled candidate list deterministically.
  });
  assert(instance, 'a site still exists plenty far from the single avoided point in an open zone');
  const cx = instance.site.x + instance.site.w / 2, cy = instance.site.y + instance.site.h / 2;
  const dist = Math.hypot(cx - avoidPoints[0].col, cy - avoidPoints[0].row);
  assert(dist >= avoidPoints[0].minDistance, `placed site (dist=${dist}) must respect avoidPoints' minDistance`);
}

{
  const zone = makeFlatZone(32, 16);
  const locale = makeSmallLocale('chunk_exclusion_test');
  const instance = contextWindow.TemporaryLocales.stamp(zone, locale, {
    instanceId: 'chunk_exclusion_direct',
    clearableTypes: new Set(),
    clearanceTiles: 0,
    requiresFlatGround: true,
    minDistanceFromEntry: 0,
    avoidChunks: ['0,0'],
    chunkSizeTiles: 16,
    rng: () => 0.999,
  });
  assert(instance, 'a legal site remains in the unreserved half of the zone');
  assert(instance.site.x >= 16, 'hard avoidChunks keeps the entire temporary locale out of reserved chunk 0,0');
}

{
  // A zone small enough that the ONLY fitting site is inside the avoided
  // radius: campStampAttempts' last-resort attempt must still place the
  // camp (better than not placing one at all) by dropping avoidPoints,
  // rather than TemporaryLocales.stamp itself ever bending the rule.
  const zone = makeFlatZone(4, 4);
  const locale = makeSmallLocale('porakaneki_tiny_test');
  const avoidPoints = [{ col: 1, row: 1, minDistance: 20 }];
  const direct = contextWindow.TemporaryLocales.stamp(zone, locale, {
    instanceId: 'other_tiny_direct', // Not porakaneki-prefixed: bypasses the wrapped retry chain entirely.
    clearableTypes: new Set(),
    clearanceTiles: 0,
    requiresFlatGround: true,
    minDistanceFromEntry: 0,
    avoidPoints,
    rng: () => 0.5,
  });
  assert.equal(direct, null, 'TemporaryLocales.stamp itself never bends avoidPoints on its own');

  const viaPolicy = contextWindow.TemporaryLocales.stamp(zone, locale, {
    instanceId: 'porakaneki_tiny_via_policy',
    clearableTypes: new Set(),
    clearanceTiles: 0,
    requiresFlatGround: true,
    minDistanceFromEntry: 0,
    avoidPoints,
    rng: () => 0.5,
  });
  assert(viaPolicy, 'the porakaneki-prefixed instanceId lets the placement policy fall back to dropping avoidPoints rather than placing nothing');

  const hardChunk = contextWindow.TemporaryLocales.stamp(makeFlatZone(4, 4), locale, {
    instanceId: 'porakaneki_tiny_hard_chunk',
    clearableTypes: new Set(),
    clearanceTiles: 0,
    requiresFlatGround: true,
    minDistanceFromEntry: 0,
    avoidPoints,
    avoidChunks: ['0,0'],
    chunkSizeTiles: 16,
    rng: () => 0.5,
  });
  assert.equal(hardChunk, null, 'Porakaneki fallback may drop soft avoidPoints but must never drop the hard same-chunk exclusion');
}

{
  const locale = JSON.parse(fs.readFileSync('docs/config/locales/locale_porakaneki_camp_small.json', 'utf8')); // Use the authored tent, fire and bench in the compact recovery path.
  const options = { instanceId: 'porakaneki_minimum_fixture', clearanceTiles: 0, minDistanceFromEntry: 0, rng: () => 0.5 }; // Matched inputs isolate the protected minimum flag.
  const stamp = (cols, rows, opts) => contextWindow.TemporaryLocales.stamp(makeFlatZone(cols, rows), locale, { ...options, ...opts }); // Each attempt gets a fresh placement view.
  assert.equal(stamp(6, 5), null, 'ordinary placement cannot compact the authored camp');
  const compact = stamp(6, 5, { minimumCampRequired: true }); // First recovery keeps the fire and rest station.
  assert.equal(compact?.site.w, 6);
  assert.equal(compact.site.h, 5);
  assert.equal(compact.stampedObjectIds.length, 3, 'compact recovery includes a shelter, fire and rest station');
  const tent = stamp(2, 2, { minimumCampRequired: true }); // Final recovery fits only the shelter.
  assert.equal(tent?.site.w, 2);
  assert.equal(tent.site.h, 2);
  assert.equal(tent.stampedObjectIds.length, 1, 'smallest recovery stamps only a shelter');
  assert.equal(stamp(2, 2, { minimumCampRequired: true, avoidChunks: ['0,0'], chunkSizeTiles: 16 }), null,
    'even the tent-only recovery cannot occupy a reserved chunk');
}

console.log('Porakaneki dense-wilderness camp placement policy regression passed.');
