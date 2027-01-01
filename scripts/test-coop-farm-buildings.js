#!/usr/bin/env node
'use strict';
// A co-op guest working the larger farm buildings: the shipped farm-production.js, coop-farm-buildings.js and
// coop-farm-objects.js in a host and a guest window, joined by a message queue that can lose a request or an answer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const docs = name => fs.readFileSync(path.join(__dirname, '..', 'docs', name), 'utf8');
const same = (a, b, note) => assert.equal(JSON.stringify(a), JSON.stringify(b), note);

function makeWindow(isHost) {
  const t = { sent: [], toasts: [], bag: {}, grades: {}, storage: {}, bagSaves: 0, saveFails: false, may: { storage: true, plant: true }, joined: !isHost, grid: [[{ crop: 'a' }, { crop: 'b' }, { crop: 'c', cropReady: true }, {}]] };
  const mark = (key, stars, n) => { const g = t.grades[key] ||= {}; g[stars] = (g[stars] || 0) + n; if (!g[stars]) delete g[stars]; if (!Object.keys(g).length) delete t.grades[key]; t.bag[key] = (t.bag[key] || 0) + n; if (!t.bag[key]) delete t.bag[key]; };
  const defs = { grain: { label: 'Grain' }, ...(isHost ? {} : { soup: { label: 'Soup' } }) };
  const w = {
    __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId: 'w1' }, InventoryStacks: { MAX_TOTAL: 99 },
    HobunjiStorageQuota: { getSaveMetaRevision: () => 1 }, WorldMetaStore: { readField: () => [], saveField: () => true },
    FarmWorldSettings: { current: () => ({}), read: () => ({ meta: {}, world: {} }) }, AuthoredFurniture: { load: () => new Promise(() => {}) },
    ItemProcessing: { getProcessingOutputs: (method, key) => (method === 'grinding' && defs[key] && key !== 'rock' ? [{ key: key + 'Flour', label: defs[key].label + ' Flour' }] : null), ensureProcessedItemDef: out => { defs[out.key] ||= { label: out.label }; } },
    CookingSystem: {
      addQualityStock: (key, stars, n) => { const fits = Math.min(n, 99 - (t.bag[key] || 0)); if (fits > 0) mark(key, stars, fits); return fits; },
      consumeQualityByPolicy: (key, n) => { const groups = []; for (const stars of [1, 2, 3, 4, 5]) { const amount = Math.min(n, t.grades[key]?.[stars] || 0); if (amount) { groups.push({ stars, amount }); n -= amount; } } if (n) return null; for (const g of groups) mark(key, g.stars, -g.amount); return { stars: 3, groups }; },
      stageStorageOutput: (stock, key, stars, n) => { stock[key] = (stock[key] || 0) + n; return true; },
    },
    CropVarieties: { attach() {}, ensure: key => (/^cv_/.test(key) ? { id: key, seedKey: key + 'Seeds', label: key } : null), refreshBrushes() {}, produceFamily: key => (/Seeds$/.test(key) ? null : key.replace(/^cv_/, '').replace(/\d/, '')), breed: (a, b) => ({ id: 'cv_grain9', seedKey: 'cv_grain9Seeds', label: 'Nine' }) },
    FarmEditor: { placedRecords: () => ({ furniture: [], decor: [], buildings: [], production: w.FarmProduction.serialize(), house: {}, objects: {} }), demolishedCabins: () => [], isRestoringLayout: () => false, whileRestoring: work => work(), storePlaced() {}, saveFarmLayout: () => true, restoreHousePieces() {}, rebuildInterior() {} },
    HousePieces: { loadFixtureInventory() {} }, FarmBuildings: { removeShared() {}, spawnEntry() {}, refreshConnections() {}, ensureStarterBarn: () => ({}) }, FarmTroughs: { refreshVisual() {} },
    FarmAnimals: { respawnWorldLivestock() {}, setHerdFollowed() {}, followTo() {} }, CoopWorld: { isGuest: () => t.joined }, FarmAccess: { hasFarmPermission: name => t.may[name] === true, ownCabinHomeId: () => null },
  };
  const ctx = vm.createContext({ window: w, console, structuredClone, setInterval: () => 1, clearInterval() {}, performance: { now: () => 0 }, document: { getElementById: () => null } });
  for (const file of ['config/farm-specializations.js', 'js/farm-production.js', 'js/coop-farm-buildings.js', 'js/coop-farm-objects.js']) vm.runInContext(docs(file), ctx, { filename: file });
  const clampInventoryStack = key => { if (!(t.bag[key] > 0)) delete t.bag[key]; };
  t.calendar = { day: 1, time01: 0 };
  w.FarmProduction.init({ calendar: t.calendar, inventory: t.bag, ITEM_DEFS: defs, cropData: { grain: { seedKey: 'grainSeeds', label: 'Grain' } }, COLS: 30, ROWS: 30, scene: {}, worldObjects: new Map(), processingFurnitureObjects: new Set(), hasFarmPermission: name => t.may[name] === true, isFarmOwner: () => isHost,
    showToast: m => t.toasts.push(m), debugLog() {}, getGrid: () => t.grid, loadStorage: () => ({ ...t.storage }), saveStorage: next => { if (t.joined) throw new Error('a guest wrote Farm Storage'); t.storage = { ...next }; return true; },
    consumeInput: key => w.CookingSystem.consumeQualityByPolicy(key, 1).groups[0].stars, surfaceY: () => 0, saveFarmLayout: () => !t.saveFails, saveMemberWorldData: () => { t.bagSaves++; return true; } });
  w.CoopFarmBuildings.init({ inventory: t.bag, clampInventoryStack, refreshBag() {} });
  w.CoopFarmObjects.init({ processingFurnitureObjects: new Set(), interiorFurnitureObjects: [], animalObjects: new Set(), worldObjects: new Map(), getFarmBuildings: () => [], getCurrentArea: () => 'town', getShippingBox: () => null, getSupplyBox: () => null,
    isMovingBetweenAreas: () => false, discardBarnInteriors() {}, refreshActionBar() {}, showToast: m => t.toasts.push(m) });
  return Object.assign(t, { w, mark, farm: w.FarmProduction, api: w.CoopFarmObjects, at: id => w.FarmProduction.entries().find(entry => entry.id === id), join: () => w.CoopFarmObjects.begin({ isHost, hostId: 'h', peers: () => [].values(), areaOf: () => null, send: body => t.sent.push(JSON.parse(JSON.stringify(body))) }) });
}

const host = makeWindow(true), guest = makeWindow(false);
host.farm.load([{ id: 'mill', key: 'windmillSmall', col: 4, row: 4 }, { id: 'seeds', key: 'seedMakerSmall', col: 9, row: 4 }, { id: 'hive', key: 'honeyfuzzleHouse', col: 14, row: 4 }]);
guest.farm.load([]);
host.join(); guest.join();
const sync = () => { guest.api.receive(JSON.parse(JSON.stringify({ k: 'w:farm', ...host.api.everything() }))); host.sent.length = 0; };
let grant = { storage: true, plant: true };
const talk = (lost = 0) => { // lost 1: the requests, 2: the answers.
  const asked = guest.sent.splice(0); if (lost === 1) return;
  for (const m of asked) if (m.k === 'w:work') host.api.takeWork('bo', grant ? 'bo' : null, m, grant);
  for (const m of host.sent.splice(0)) { if (m.k === 'w:farm') guest.api.receive(m); else if (m.k === 'w:workDone' && lost !== 2) guest.api.onWorkDone(m); }
};
const reconnect = () => { guest.api.end(); guest.join(); sync(); };
const bothShow = (id, note) => same(guest.at(id).queue.concat(guest.at(id).ready), host.at(id).queue.concat(host.at(id).ready), note);
const later = (days) => { host.calendar.day += days; guest.calendar.day += days; host.farm.tick(); guest.farm.tick(); };
sync(); assert.equal(guest.farm.entries().length, 3);

// Queueing from the guest's bag keeps every grade, and touches nothing of the host's.
guest.mark('grain', 2, 1); guest.mark('grain', 5, 2); host.mark('grain', 1, 4); host.storage.grain = 6;
assert.equal(guest.farm.enqueue('mill', 'grain', 3).ok, true); same(guest.bag, {}); same(guest.at('mill').queue, [], 'the guest’s window queues nothing itself'); talk();
same(host.at('mill').queue.map(b => [b.stars, b.count]), [[2, 1], [5, 2]]); bothShow('mill'); same(host.bag, { grain: 4 }); assert.equal(host.bagSaves, 0); assert.equal(guest.api.takeSaveRequest(), true); assert.match(guest.toasts.at(-1), /Queued 3/);
// From Farm Storage: the host takes it out.
guest.storage.grain = 6; guest.farm.enqueue('mill', 'grain', 4, 'storage'); talk(); assert.equal(host.storage.grain, 2); assert.equal(host.at('mill').queue.reduce((n, b) => n + b.count, 0), 7);
guest.farm.enqueue('mill', 'grain', 5, 'storage'); talk(); assert.equal(host.storage.grain, 2, 'more than there is'); assert.match(guest.toasts.at(-1), /quantity/);
// Refused or not saved: the same grades come back.
guest.mark('grain', 1, 1); guest.mark('grain', 4, 1); host.saveFails = true; guest.farm.enqueue('mill', 'grain', 2); same(guest.bag, {}); talk(); host.saveFails = false; same(guest.grades, { grain: { 1: 1, 4: 1 } }); assert.equal(host.at('mill').queue.length, 3);
grant = null; guest.farm.enqueue('mill', 'grain', 2); talk(); same(guest.grades, { grain: { 1: 1, 4: 1 } }); grant = { storage: true, plant: true };
// Lost request, then lost answer: queued once.
guest.farm.enqueue('mill', 'grain', 2); talk(1); reconnect(); talk(2); reconnect(); talk(); same(guest.bag, {}); assert.equal(host.at('mill').queue.reduce((n, b) => n + b.count, 0), 9);
// A dish only the guest's game knows; something no mill takes; nonsense.
guest.mark('soup', 3, 1); guest.farm.enqueue('mill', 'soup', 1); talk(); assert.equal(host.at('mill').queue.at(-1).outputs[0].key, 'soupFlour');
const raw = (act, args) => { guest.api.askHost('buildings', { act, args }, () => {}); talk(); };
const queued = () => JSON.stringify(host.at('mill').queue), before = queued();
raw('queue', { id: 'mill', itemKey: 'grain', count: 5, groups: [{ stars: 5, amount: 1 }] }); raw('queue', { id: 'mill', itemKey: 'grain', count: 1, groups: [{ stars: 9, amount: 1 }] }); raw('constructor', {}); raw('queue', { id: { x: 1 } }); raw('collect', { id: 'nowhere' }); raw('seeds', { id: 'mill', parents: [{ source: 'given', itemKey: 'grain', stars: 3 }] });
assert.equal(queued(), before); assert.equal(guest.api.debug().asked, 0);

// Finished goods: only the host works them out; the guest gets what fits, with its grades, once.
later(20); assert.equal(host.at('mill').queue.length, 0); assert.ok(guest.at('mill').queue.length > 0); sync(); bothShow('mill');
const total = () => host.at('mill').ready.reduce((n, r) => n + r.count, 0), made = total(); assert.equal(made, 30);
guest.mark('grainFlour', 3, 90); assert.equal(guest.farm.collect('mill').ok, true); assert.equal(guest.farm.collect('mill').ok, false, 'one at a time'); talk();
assert.equal(guest.bag.grainFlour, 99); assert.equal(guest.bag.soupFlour, 3); assert.equal(total(), made - 12); bothShow('mill'); same(host.bag, { grain: 4 });
guest.farm.collect('mill'); talk(); assert.match(guest.toasts.at(-1), /Nothing fits/); guest.mark('grainFlour', 3, -50);
guest.farm.collect('mill'); talk(1); reconnect(); talk(2); reconnect(); talk(); assert.equal(total(), 0); assert.equal(guest.bag.grainFlour, 49 + made - 12);
// Into Farm Storage, and a family's batch, are deliveries of the host's.
guest.mark('grain', 3, 2); guest.farm.enqueue('mill', 'grain', 1); talk(); later(1); sync(); guest.farm.collect('mill', 'storage'); talk(); assert.equal(host.storage.grainFlour, 3); assert.equal(total(), 0);
guest.farm.enqueue('mill', 'grain', 1); talk(); later(1); host.at('mill').ready[0].familyOwned = true; sync(); const held = guest.bag.grainFlour; guest.farm.collect('mill'); talk(); assert.equal(host.storage.grainFlour, 6); assert.equal(guest.bag.grainFlour, held); same(host.bag, { grain: 4 });
assert.equal(guest.farm.familyStorageAccess(), null);

// The Seed Maker: a parent from the bag and one from storage; refused, the parent comes back.
guest.mark('cv_grain1', 4, 2); host.storage.grain = guest.storage.grain = 2; guest.farm.enqueueSeeds('seeds', { source: 'bag', itemKey: 'cv_grain1' }, { source: 'storage', itemKey: 'grain' }); talk();
assert.equal(host.storage.grain, 1); same(host.at('seeds').queue.map(b => [b.outputs[0].key, b.stars]), [['cv_grain9Seeds', 3]]); assert.equal(guest.bag.cv_grain1, 1); assert.match(guest.toasts.at(-1), /Crossbreeding Nine/);
host.storage.grain = 0; guest.farm.enqueueSeeds('seeds', { source: 'bag', itemKey: 'cv_grain1' }, { source: 'storage', itemKey: 'grain' }); talk(); same(guest.grades.cv_grain1, { 4: 1 });
later(3); sync(); guest.farm.collect('seeds'); talk(); assert.equal(guest.bag.cv_grain9Seeds, 2); assert.equal(host.bag.cv_grain9Seeds, undefined);

// Compost: pays for the crops the host really fertilized.
guest.bag.compostFertilizer = 5; host.grid[0][1].fertilized = true; assert.equal(guest.farm.fertilize().ok, true); assert.equal(guest.bag.compostFertilizer, 3); talk();
assert.equal(guest.bag.compostFertilizer, 4); assert.equal(host.grid[0][0].fertilized, true); assert.equal(guest.grid[0][0].fertilized, undefined, 'the farm’s tiles come from the host'); same(host.bag, { grain: 4 });
grant = { storage: true }; guest.farm.fertilize(); talk(); assert.equal(guest.bag.compostFertilizer, 4);

// Without the grant, and the house that is still the host's.
guest.may = { plant: true }; guest.w.FarmProduction.collect('mill'); assert.equal(guest.sent.length, 0);
console.log('coop farm buildings: ok');
