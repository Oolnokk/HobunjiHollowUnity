'use strict';
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

// This module has no prior regression coverage. It's exercised here because
// its install-retry loop (previously a bespoke setInterval/attempt-counter
// pair) was migrated onto the shared SceneReadyPoller alongside
// clothing-weaving-system.js's identical pattern -- this proves the
// migration preserves the original "retry until FarmAnimals installs, or
// give up after ~10s" behavior.

let storage = {};
let rejectStorage = false; // Simulates a quota error during the atomic nest pickup.
const localStorageStub = {
  getItem: key => (key in storage ? storage[key] : null),
  setItem: (key, value) => { if (rejectStorage) throw new Error('quota'); storage[key] = String(value); },
};

let now = 1000;
const listeners = {};
const documentStub = {
  documentElement: {},
  getElementById() { return null; },
  querySelectorAll() { return []; },
  addEventListener(type, fn) { listeners[type] = fn; },
};

const timeoutQueue = []; // Captures window.setTimeout calls so the retry can be stepped deterministically.
const windowStub = {
  FarmAnimals: null, // Installed mid-retry below to simulate the real boot-order race.
  setTimeout: (fn, ms) => { timeoutQueue.push({ fn, ms }); return timeoutQueue.length; },
  setInterval() { return 1; },
};

const context = vm.createContext({
  window: windowStub,
  document: documentStub,
  localStorage: localStorageStub,
  performance: { now: () => now },
  MutationObserver: class { observe() {} },
  Node: { ELEMENT_NODE: 1 },
  URL,
  console,
});
vm.runInContext(fs.readFileSync('docs/js/scene-ready-poller.js', 'utf8'), context, { filename: 'scene-ready-poller.js' });
vm.runInContext(fs.readFileSync('docs/js/livestock-item-genotype-persistence.js', 'utf8'), context, { filename: 'livestock-item-genotype-persistence.js' });

const api = windowStub.LivestockItemGenotypePersistence;
assert(api, 'LivestockItemGenotypePersistence exported');
assert.equal(api.getDebug().installed, false, 'does not install while FarmAnimals is absent');

function flushOneTimeout() {
  const next = timeoutQueue.shift();
  if (next) next.fn();
  return !!next;
}

assert.equal(timeoutQueue.length, 1, 'a not-ready boot queues a retry instead of giving up silently');
assert(flushOneTimeout(), 'first retry fires');
assert.equal(timeoutQueue.length, 1, 'still not ready: queues another retry');
assert(flushOneTimeout(), 'second retry fires');
assert.equal(timeoutQueue.length, 1, 'still not ready after two retries: keeps retrying');

windowStub.FarmAnimals = { // Becomes available mid-retry, matching the real script-order race.
  queueItemGenotype() {},
  addFromItem() {},
  addToStable() {},
};
assert(flushOneTimeout(), 'third retry fires');
assert.equal(api.getDebug().installed, true, 'installs as soon as FarmAnimals is available');
assert.equal(timeoutQueue.length, 0, 'no further retry is queued once installed');

// Exercise the real authored nest owner and the real atomic writer together.
const areaId = 'map_i_den_tzatzul_map_western_slope_0'; // The reported failing den.
const otherArea = 'map_i_den_tzatzul_map_northern_cliffs_0'; // Another nest must not be overwritten.
const denNests = new Map(); // Same live collection shared by both nest systems in gameplay.
windowStub.__hobunjiPlayerProfile = { worldId: 'w', characterId: 'c' };
vm.runInContext(fs.readFileSync('docs/js/tzatzul-nest-interior.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/tzatzul-nest-encounter.js', 'utf8'), context);
const encounter = windowStub.TzatzulNestEncounter;
const deps = { denNests }; // Only the real nest persistence and construction APIs are needed.
const data = { cavernFeatures: { tzatzulNest: { arenaCenter: { col: 13, row: 13 } } } };
const readMember = () => JSON.parse(storage.hobunjiSaveMeta).worlds[0].members.c;
const ordinaryArea = 'map_i_den_map_western_slope_animalDen_3';
storage.hobunjiSaveMeta = JSON.stringify({ worlds: [{ id: 'w', members: { c: {
  nonGearInventory: { tzatzulEgg: 18, nelkBaby: 1 }, livestockItemGenotypes: { nelkBaby: [{ old: true }] },
  tzatzulNestState: { version: 1, nests: [{ mapId: otherArea, eggs: 1, completed: true, victims: [] }] },
} }, denTurnover: { records: [{ cavernMapId: ordinaryArea, clutch: { itemKey: 'nelkBaby', remaining: 2 } }] } }] });
encounter.init(deps);
encounter.restore(readMember().tzatzulNestState);
let nest = encounter.buildNest(areaId, data, {});
const bag = { ...readMember().nonGearInventory }; // Mirrors the live Pack, including the previously held eggs.
const collect = remaining => api.acquireNestItem('tzatzulEgg', null, bag, { areaId, remaining });
const publish = remaining => { nest.remaining = remaining; nest.onEggCollected(nest); }; // Shared collector's post-commit publication.
const savedBefore = storage.hobunjiSaveMeta;
rejectStorage = true;
assert.equal(collect(2), false, 'quota failure must leave inventory and clutch intact');
assert.equal(storage.hobunjiSaveMeta, savedBefore);
assert.equal(bag.tzatzulEgg, 18);
assert.equal(nest.remaining, 3);
assert.equal(api.acquireNestItem('nelkBaby', { fresh: true }, bag, { areaId, remaining: 2 }), false, 'wrong item/genes cannot be credited from a Tzatzul clutch');
assert.equal(api.acquireNestItem('tzatzulEgg', null, bag, { areaId, liveBirth: true, remaining: 2 }), false, 'authored food eggs cannot enter the live-birth path');
assert.equal(encounter.serialize().nests.find(n => n.mapId === areaId).eggs, 3);
rejectStorage = false;
assert.equal(collect(2), true, 'first authored egg works without an ordinary turnover record');
assert.equal(api.getDebug().lastNestOwner, 'tzatzul-encounter');
assert.equal(readMember().nonGearInventory.tzatzulEgg, 19);
assert.equal(readMember().tzatzulNestState.nests.find(n => n.mapId === areaId).eggs, 2);
assert.equal(readMember().tzatzulNestState.nests.find(n => n.mapId === otherArea).eggs, 1);
assert.deepStrictEqual(readMember().livestockItemGenotypes, { nelkBaby: [{ old: true }] }, 'food eggs never modify carried genetics');
assert.equal(collect(2), false, 'a duplicate transaction cannot credit an already saved egg');
publish(2);
// Simulate a reload using the production restore and construction path.
denNests.clear();
encounter.init(deps);
encounter.restore(readMember().tzatzulNestState);
nest = encounter.buildNest(areaId, data, {});
assert.equal(nest.remaining, 2, 'the collected egg does not regenerate on reload');
assert.equal(collect(0), false, 'a mismatched live clutch is rejected');
assert.equal(collect(1), true); publish(1);
assert.equal(collect(0), true); publish(0);
assert.equal(bag.tzatzulEgg, 21);
assert.equal(collect(0), false, 'empty nest cannot grant additional eggs');
assert.equal(readMember().tzatzulNestState.nests.find(n => n.mapId === areaId).eggs, 0);
assert.equal(api.acquireNestItem('nelkBaby', { fresh: true }, bag, { areaId: ordinaryArea, liveBirth: true, remaining: 1 }), true);
assert.equal(api.getDebug().lastNestOwner, 'den-turnover');
assert.equal(JSON.parse(storage.hobunjiSaveMeta).worlds[0].denTurnover.records[0].clutch.remaining, 1);
assert.equal(readMember().livestockItemGenotypes.nelkBaby.length, 2);
assert.equal(api.acquireNestItem('nelkBaby', { fresh: true }, bag, { areaId: 'map_i_den_missing', remaining: 1 }), false,
  'unregistered ordinary caves still fail closed');
const freshArea = 'map_i_den_tzatzul_map_western_slope_1'; // A member with no saved authored encounter state at all.
const freshSave = JSON.parse(storage.hobunjiSaveMeta);
delete freshSave.worlds[0].members.c.tzatzulNestState;
storage.hobunjiSaveMeta = JSON.stringify(freshSave);
denNests.clear();
encounter.init(deps);
encounter.restore(null);
const freshNest = encounter.buildNest(freshArea, data, {});
assert.equal(api.acquireNestItem('tzatzulEgg', null, bag, { areaId: freshArea, remaining: 2 }), true);
freshNest.remaining = 2;
freshNest.onEggCollected(freshNest);
assert.equal(readMember().tzatzulNestState.nests[0].mapId, freshArea);
assert.equal(readMember().tzatzulNestState.nests[0].eggs, 2);
assert.equal(bag.tzatzulEgg, 22);

// Real Skeeri brood transaction: legacy migration, storage rejection, stale replay and reload.
windowStub.SkeeriLivestockRegistration={BABY_ITEM:'fertileSkeeriEgg'};
const broodKey='skeeri:ruin-eggs:w:145:wing-2';
storage[broodKey]='n:2';
const broodGenes={base:{color:'#627e8c'},secondary:{color:'#38708c'},skeeriEyes:'#00ffff'};
const takeBaby=remaining=>api.acquireNestItem('fertileSkeeriEgg',broodGenes,bag,{areaId:'map_i_dev_random_ruin',liveBirth:true,remaining,ruinBroodKey:broodKey});
assert.equal(takeBaby(2),false,'legacy count rejects stale initial take');
const beforeBaby=storage.hobunjiSaveMeta;
rejectStorage=true;
assert.equal(takeBaby(1),false);
assert.equal(storage.hobunjiSaveMeta,beforeBaby);
assert.equal(bag.fertileSkeeriEgg,undefined);
rejectStorage=false;
assert.equal(takeBaby(1),true);
assert.equal(api.ruinBroodRemaining(broodKey),1);
assert.equal(readMember().nonGearInventory.fertileSkeeriEgg,1);
assert.deepStrictEqual(readMember().livestockItemGenotypes.fertileSkeeriEgg,[broodGenes]);
assert.equal(takeBaby(1),false,'stale retry must not duplicate a baby');
api.reload();
assert.equal(api.ruinBroodRemaining(broodKey),1,'durable count overrides legacy storage after reload');
assert.equal(takeBaby(0),true);
assert.equal(takeBaby(0),false,'empty brood rejects replay');
assert.equal(bag.fertileSkeeriEgg,2);
assert.equal(readMember().livestockItemGenotypes.fertileSkeeriEgg.length,2);

// Moving a selected inherited juvenile into shared storage must retain exactly
// its bloodline, even when another character withdraws it later.
windowStub.SCRATCHBONES_CONFIG = { game: { livestock: { itemKinds: { nelkBaby: 'nelk' } } } };
windowStub.InventoryStacks = { genotypeKey: value => JSON.stringify(value) };
const plain = value => JSON.parse(JSON.stringify(value));
const originalGroups = api.groupsFor('nelkBaby', 2);
const chosen = originalGroups[1].variant;
let farmStock = {};
function commitStock(next, expected) {
  const meta = JSON.parse(storage.hobunjiSaveMeta);
  api.captureStagedOffering(meta.worlds[0].members.c);
  farmStock = plain(next);
  storage.hobunjiSaveMeta = JSON.stringify(meta);
  return true;
}
assert.equal(api.commitStorageTransfer('nelkBaby',1,'deposit',chosen,farmStock,{nelkBaby:1},()=>false),false);
assert.deepStrictEqual(plain(api.groupsFor('nelkBaby',2)),plain(originalGroups),'failed save retains original lineage order');
assert.equal(api.commitStorageTransfer('nelkBaby',1,'deposit',chosen,farmStock,{nelkBaby:1},commitStock),true);
assert.deepStrictEqual(plain(api.storageGroups(farmStock,'nelkBaby')[0].genotype),plain(originalGroups[1].genotype));
assert.equal(api.groupsFor('nelkBaby',1).length,1);
api.reload();
assert.equal(api.commitStorageTransfer('nelkBaby',1,'withdraw',chosen,farmStock,{nelkBaby:0},commitStock),true);
assert.deepStrictEqual(plain(api.groupsFor('nelkBaby',2)),plain(originalGroups));
assert.equal(api.storageGroups(farmStock,'nelkBaby').length,0);

// The give-up timeout is honored too: a FarmAnimals that never shows up
// stops retrying once INSTALL_RETRY_TIMEOUT_MS has elapsed.
storage = {};
timeoutQueue.length = 0;
now = 1000;
const context2 = vm.createContext({
  window: { FarmAnimals: null, setTimeout: (fn, ms) => { timeoutQueue.push({ fn, ms }); return timeoutQueue.length; }, setInterval() { return 1; } },
  document: documentStub,
  localStorage: localStorageStub,
  performance: { now: () => now },
  MutationObserver: class { observe() {} },
  Node: { ELEMENT_NODE: 1 },
  URL,
  console,
});
vm.runInContext(fs.readFileSync('docs/js/scene-ready-poller.js', 'utf8'), context2, { filename: 'scene-ready-poller.js' });
vm.runInContext(fs.readFileSync('docs/js/livestock-item-genotype-persistence.js', 'utf8'), context2, { filename: 'livestock-item-genotype-persistence.js' });
assert.equal(timeoutQueue.length, 1, 'second fixture also queues an initial retry');
now = 20000; // Past the ~10s cap.
assert(flushOneTimeout(), 'a retry past the timeout still fires once to observe the deadline');
assert.equal(timeoutQueue.length, 0, 'no further retry is queued once the timeout has elapsed');

console.log('livestock item genotype persistence tests passed');
