'use strict';
// Fog reveal and Sense's ore-rock sweep must do their work on tile/area transitions, not on every tick.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// ---- WildernessMap fog reveal -------------------------------------------------
let listeners = new Set();
let worldLookups = 0, now = 0;
let metadataReads = 0, sceneryChecks = 0; // Count actual storage reads and static scene revalidation calls.
let failMetaWrite = false; // Simulated failed discovery persistence.
const toasts = []; // Only canonical successful discoveries may appear here.
let worldId = 'w', year = 1, activeArea = 'zone'; // Exercise scope changes even when the player remains on the same tile.
const layouts = new Map([['zone', { cols: 40, rows: 40, tiles: [], localeInstances: [] }],
  ['other', { cols: 40, rows: 40, tiles: [], localeInstances: [{ localeId:'other-landmark', name:'Other', category:'misc', x:5, y:5 }] }]]);
const store = new Map();
const providers = new Map(); // Real Dev Companion registration replaces providers by key.
const player = { x: 5, y: 5 };
const ctx = {
  console, Map, Set, Math, Number, Object, Array, Uint8Array, JSON,
  btoa: v => Buffer.from(v, 'binary').toString('base64'), atob: v => Buffer.from(v, 'base64').toString('binary'),
  localStorage: { getItem: k => { if (k === 'hobunjiSaveMeta') metadataReads++; return store.get(k) ?? null; }, setItem: (k, v) => { if (k === 'hobunjiSaveMeta' && failMetaWrite) throw Error('fixture write failure'); store.set(k, v); } },
  WildernessLandmarkScenery: { update: () => { sceneryChecks++; } },
  document: { getElementById: () => null },
  DevCompanion: { registerStateProvider: (key, provider) => providers.set(key, provider) },
  WildernessMapGenerator: { zoneMapIds: () => ['zone', 'other'] },
  performance: { now: () => now },
  BanditCamps: { perceivedThreats: new Map() }, BountyBoard: { markers: new Map() },
  PlayerTileEvents: { subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } },
};
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/js/wilderness-map.js', 'utf8'), ctx);
const mapDeps = {
  _zoneLayouts: layouts,
  tothalWorldId: () => { worldLookups++; return worldId; }, currentTothalYear: () => year,
  _isZoneArea: a => layouts.has(a), getCurrentArea: () => activeArea, showToast(message) { toasts.push(message); }, player, TILE: 1, npcWalkers: [], WMAP_ZONE_LABELS: {},
};
ctx.WildernessMap.init(mapDeps);
assert.equal(listeners.size, 1, 'fog reveal subscribes to PlayerTileEvents');
ctx.WildernessMap.updateFogAroundPlayer();
const afterFirst = worldLookups;
const firstEncoding = providers.get('wildernessFogEncoding')(); // The initial 200-byte bitset spans two encoding blocks.
assert.equal(firstEncoding.blocksEncoded, 2);
assert.equal(firstEncoding.bytesEncoded, 200);
assert(afterFirst > 0, 'first call reveals fog');
for (let i = 0; i < 100; i++) { now += 5; ctx.WildernessMap.updateFogAroundPlayer(); }
assert.equal(worldLookups, afterFirst, 'standing still does no lookups between events');
player.x = 6; for (const l of listeners) l({});
ctx.WildernessMap.updateFogAroundPlayer();
assert(worldLookups > afterFirst, 'a tile event triggers a reveal pass');
assert.equal(sceneryChecks, 2, 'the scenery owner must check its scene/layout identity on a tile event, even within one second');
const workAfterEvent = providers.get('wildernessFogWork')();
const secondEncoding = providers.get('wildernessFogEncoding')();
assert.equal(secondEncoding.blocksEncoded - firstEncoding.blocksEncoded, 1, 'frontier dirties only its first encoding block');
assert.equal(secondEncoding.blocksReused - firstEncoding.blocksReused, 1, 'unchanged tail block is reused');
assert.deepEqual(workAfterEvent, ctx.WildernessMap.getDebug().fogWork, 'mobile counters match the map debug snapshot');
assert.equal(workAfterEvent.localeMetadataReads, 0, 'no save metadata read when no local discovery candidates exist');
assert.equal(workAfterEvent.frontier, 1, 'one ordinary movement reuses previous disk');
const expected = Buffer.alloc(200); // Independent legacy reference from a blank 40x40 map, including the first two reveals.
const readBits = () => Buffer.from(JSON.parse(store.get('hobunji_zone_fog_v1_w_zone')).bits, 'base64');
function referenceReveal(c, r) {
  for (let dr = -7; dr <= 7; dr++) for (let dc = -7; dc <= 7; dc++) {
    if (dc*dc + dr*dr > 49 || c+dc < 0 || c+dc >= 40 || r+dr < 0 || r+dr >= 40) continue;
    const i = (r+dr)*40+c+dc;
    expected[i >> 3] |= 1 << (i & 7);
  }
}
referenceReveal(5,5); referenceReveal(6,5);
assert.deepEqual(readBits(), expected, 'initial and clipped cardinal reveals match legacy');
for (const [c,r] of [[15,15],[16,15],[17,16],[15,14],[15,14],[3,3],[-2,2],[39,39],[40,40],[20,20],[20,19]]) {
  const prior = ctx.WildernessMap.getDebug().fogWork.tileChecks;
  player.x=c; player.y=r;
  for (const l of listeners) l({});
  ctx.WildernessMap.updateFogAroundPlayer();
  referenceReveal(c,r);
  assert.deepEqual(readBits(), expected, 'legacy fog parity at '+c+','+r);
  if (c===16 && r===15) assert.equal(ctx.WildernessMap.getDebug().fogWork.tileChecks-prior,15,'cardinal step visits only new frontier');
}
const beforeIdleLookups = worldLookups;
now += 1500; ctx.WildernessMap.updateFogAroundPlayer();
assert(worldLookups > beforeIdleLookups, 'idle recheck still catches world/year changes without an event');
// Same-tile world, year, area and dimensions changes must not reuse the wrong bitset.
const counters = () => providers.get('wildernessFogWork')();
function assertFreshScope(key, cols, rows, scopeYear, priorFull) {
  const entry = JSON.parse(store.get(key));
  const bits = Buffer.alloc(Math.ceil(cols * rows / 8));
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if ((c-player.x)**2+(r-player.y)**2 > 49) continue;
    const i = r*cols+c; bits[i>>3] |= 1 << (i&7);
  }
  assert.equal(entry.year, scopeYear);
  assert.deepEqual(Buffer.from(entry.bits,'base64'), bits, 'fresh scope starts with only the current disk');
  assert.equal(counters().full, priorFull+1, 'fresh scope performs a full reveal');
}
let full = counters().full;
worldId='w2'; now += 1500; ctx.WildernessMap.updateFogAroundPlayer();
assertFreshScope('hobunji_zone_fog_v1_w2_zone',40,40,1,full);
full=counters().full; year=2; now+=1500; ctx.WildernessMap.updateFogAroundPlayer();
assertFreshScope('hobunji_zone_fog_v1_w2_zone',40,40,2,full);
full=counters().full; activeArea='other'; for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
assertFreshScope('hobunji_zone_fog_v1_w2_other',40,40,2,full);
full=counters().full; layouts.get('other').cols=42; now+=1500; ctx.WildernessMap.updateFogAroundPlayer();
assertFreshScope('hobunji_zone_fog_v1_w2_other',42,40,2,full);
const beforeInvalid=counters().passes;
mapDeps.player=null; for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
mapDeps.player=player; player.x=NaN; for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(counters().passes,beforeInvalid,'invalid movement never establishes a frontier');
player.x=20; ctx.WildernessMap.init(mapDeps);
full=counters().full; ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(counters().full,full+1,'reinitialization drops previous frontier proof');
// Known locales use the storage guard's live revision; unguarded hosts retain storage reads.
store.set('hobunjiSaveMeta', JSON.stringify({worlds:[{id:'w2',discoveredLocales:{'other-landmark':{name:'Other'}}}]}));
let revision = 1; // Simulates the guard tracking locale metadata writes.
ctx.HobunjiStorageQuota = { getSaveMetaLocaleRevision: () => revision, getSaveMetaRevision: () => revision };
player.x=5; player.y=5; const beforeKnown=metadataReads;
for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(metadataReads,beforeKnown+1,'first guarded discovery reads metadata');
player.x=6; for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(metadataReads,beforeKnown+1,'repeated movement past a known locale reuses guarded metadata');
revision++; player.x=7; for(const l of listeners) l({}); ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(metadataReads,beforeKnown+2,'changed metadata revision forces a new read');
// A cross-tab write can be visible before its storage event has been delivered.
// A discovery must merge only its delta, not overwrite the newer canonical record.
const newLayout = layouts.get('other');
newLayout.localeInstances.push({localeId:'new-landmark',name:'New',category:'misc',x:7,y:5});
const fresh = JSON.parse(store.get('hobunjiSaveMeta'));
fresh.worlds[0].discoveredLocales.external = {name:'External',firstDiscoveredYear:1};
store.set('hobunjiSaveMeta',JSON.stringify(fresh)); // Revision intentionally unchanged.
const beforeWrite = toasts.length;
failMetaWrite=true; player.x=8; for(const l of listeners)l({}); ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(toasts.length,beforeWrite,'failed discovery must not announce success');
assert.equal(JSON.parse(store.get('hobunjiSaveMeta')).worlds[0].discoveredLocales['new-landmark'],undefined);
failMetaWrite=false; now+=1001; ctx.WildernessMap.updateFogAroundPlayer();
const persisted=JSON.parse(store.get('hobunjiSaveMeta')).worlds[0].discoveredLocales;
assert.equal(persisted.external.name,'External','newer canonical records survive a stale cached discovery');
assert.equal(persisted['new-landmark'].name,'New','stationary retry succeeds without another tile crossing');
assert.equal(toasts.length,beforeWrite+1,'successful retry announces exactly once');
now+=1001; ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(toasts.length,beforeWrite+1,'idle recheck must not announce duplicates');
// Same area, dimensions and tile, but the layout itself has been replaced.
layouts.set('other',{...newLayout,localeInstances:[...newLayout.localeInstances,{localeId:'replacement-landmark',name:'Replacement',category:'misc',x:8,y:5}]});
const previousSceneryChecks=sceneryChecks, previousPasses=counters().passes;
now+=1001; ctx.WildernessMap.updateFogAroundPlayer();
assert.equal(sceneryChecks,previousSceneryChecks+1,'same-area replacement revalidates collision-owning scenery');
assert.equal(counters().passes,previousPasses,'same-tile layout replacement does not re-reveal unchanged fog bits');
assert.equal(JSON.parse(store.get('hobunjiSaveMeta')).worlds[0].discoveredLocales['replacement-landmark'].name,'Replacement','same-tile replacement discovers a newly placed locale');
ctx.WildernessMap.init({ ...{}, _zoneLayouts: new Map(), tothalWorldId: () => 'w', currentTothalYear: () => 1, _isZoneArea: () => false, getCurrentArea: () => 'x', showToast() {}, player, TILE: 1, npcWalkers: [], WMAP_ZONE_LABELS: {} });
assert.equal(listeners.size, 1, 're-init replaces rather than stacks the subscription');
assert.equal(providers.size, 2, 're-init replaces both mobile fog providers');

// ---- Sense ore-rock sweep in game.js ------------------------------------------
const game = fs.readFileSync('docs/game.js', 'utf8');
const start = game.indexOf('const _senseOreCache');
const end = game.indexOf('\n      }\n', game.indexOf('function _nearbyOreRocksForSense')) + 9;
assert(start > 0 && end > start, 'helper present in game.js');
let area = 'zone', tick = 0, gets = 0, evListener = null;
const rocks = new Map([['10,10', { id: 'a' }], ['11,10', { id: 'b' }], ['90,90', { id: 'far' }]]);
const countingMap = new Proxy(rocks, { get(t, p) { const v = Reflect.get(t, p, t); if (p === 'get') return k => { gets++; return t.get(k); }; return typeof v === 'function' ? v.bind(t) : v; } });
const sandbox = {
  window: { PlayerTileEvents: { subscribe: fn => { evListener = fn; } }, PerceptionMode: { RANGE_TILES: 14 } },
  _zoneMineableRockMeshes: new Map([['zone', countingMap]]), performance: { now: () => tick },
  player: { x: 10, y: 10 }, TILE: 1, Infinity, Math,
};
Object.defineProperty(sandbox, 'currentArea', { get: () => area });
vm.createContext(sandbox);
vm.runInContext(game.slice(start, end) + '\nthis._fn = _nearbyOreRocksForSense;', sandbox);
const sweep = sandbox._fn;
const ids = () => Array.from(sweep(), r => r.id).join(',');
assert.equal(ids(), 'a,b', 'finds nearby rocks only');
const g1 = gets;
for (let i = 0; i < 20; i++) { tick += 20; sweep(); }
assert.equal(gets, g1, 'standing still reuses the cached sweep (no tile lookups)');
sandbox.player.x = 11; evListener({});
sweep();
assert(gets > g1, 'a tile event forces a fresh sweep');
const g2 = gets;
rocks.delete('11,10'); tick += 1500;
assert.equal(ids(), 'a', 'a mined rock disappears at the latest after the safety TTL');
assert(gets > g2, 'TTL rescan happened');
area = 'other';
assert.equal(sweep().length, 0, 'area without an index returns nothing');
console.log('PASS tile-event consumers: fog reveal and Sense ore sweep run on transitions, with idle/TTL safety nets');
