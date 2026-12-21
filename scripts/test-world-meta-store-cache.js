#!/usr/bin/env node
'use strict';

// Executes the real world-meta-store.js: read-only loaders must not re-parse an
// unchanged save blob, must hand out private copies, and must see every write.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const store = new Map();
const localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => { store.delete(key); },
};
let parses = 0;
const JSONCounting = { parse: (text) => { parses++; return JSON.parse(text); }, stringify: JSON.stringify };
const window = { localStorage };
const context = vm.createContext({ window, localStorage, JSON: JSONCounting, performance, console, structuredClone });
vm.runInContext(fs.readFileSync('docs/js/world-meta-store.js', 'utf8'), context);
const api = window.WorldMetaStore;
const plain = value => JSON.stringify(value); // vm-realm arrays/objects fail deepEqual's prototype check.

localStorage.setItem('hobunjiSaveMeta', JSON.stringify({
  worlds: [{ id: 'w1', livestock: [{ id: 'a', hp: 3 }], breedingPairs: [], storage: { seed: 2 }, pendingSupplyOrders: [{ id: 'o1', key: 'seed', qty: 2, arrivalDay: 4 }] }],
}));

parses = 0;
const first = api.loadLivestock('w1');
for (let i = 0; i < 50; i++) api.loadStorage('w1');
assert.equal(parses, 1, 'an unchanged blob is parsed once, not once per call');

first[0].hp = 99; // Callers mutate what they receive.
assert.equal(api.loadLivestock('w1')[0].hp, 3, 'mutating a returned value never corrupts later reads');
assert.equal(plain(api.loadBreedingPairs('missing')), JSON.stringify([]), 'unknown world falls back to the empty default');

assert.equal(api.saveStorage('w1', { seed: 7 }), true);
assert.equal(plain(api.loadStorage('w1')), JSON.stringify({ seed: 7 }), 'writes are visible to the next read');
assert.equal(api.saveLivestock('w1', [{ id: 'b' }]), true);
assert.equal(api.loadLivestock('w1')[0].id, 'b');

assert.equal(api.completeSeedSupplyOrder('w1', { id: 'o1', key: 'seed', qty: 2, arrivalDay: 4 }, { seed: 1 }), true);
assert.equal(api.loadStorage('w1').seed, 9, 'compound write commits through to cached readers');
assert.equal(plain(api.loadPendingSupplyOrders('w1')), '[]');

window.__hobunjiPlayerProfile={worldId:'w1'};
window.CalendarSystem={isInitialized:()=>true,getClockAuthority:()=>'host',getRawDay:()=>29,getRawTime01:()=>.4};
const receipt={cycle:1,tents:['camp:tent']}; // Destruction and Favor share one transaction.
assert.equal(api.saveTribalTentBurns('w1',receipt,meta=>{meta.worlds[0].members={hero:{favor:-5}};}),true);
assert.equal(plain(api.loadTribalTentBurns('w1')),plain(receipt));
assert.equal(JSON.parse(localStorage.getItem('hobunjiSaveMeta')).worlds[0].members.hero.favor,-5);
assert.equal(JSON.parse(localStorage.getItem('hobunjiSaveMeta')).worlds[0].calendar.day,29,'the cycle clock must survive the same write');
window.CalendarSystem.getClockAuthority=()=> 'guest';window.CalendarSystem.getRawDay=()=>30;
assert.equal(api.saveTribalTentBurns('w1',receipt),true);
assert.equal(JSON.parse(localStorage.getItem('hobunjiSaveMeta')).worlds[0].calendar.day,29,'never persist a guest clock');
assert.equal(api.saveTribalTentBurns('w1',{cycle:1,tents:['not-committed']},()=>{throw Error('capture rejected');}),false);
assert.equal(plain(api.loadTribalTentBurns('w1')),plain(receipt),'failed capture does not consume a tent');
// A force-regenerated same-cycle seed cannot resurrect the previous herd ledger on browser reload.
window.CalendarSystem.getClockAuthority=()=> 'host';
const oldMeta=JSON.parse(localStorage.getItem('hobunjiSaveMeta'));
oldMeta.worlds[0].herdMigration={version:1,cycle:2,records:[{key:'obsolete'}]};
localStorage.setItem('hobunjiSaveMeta',JSON.stringify(oldMeta));
assert(api.saveTothalYear('w1',2),'ordinary year save succeeds');
assert(api.loadHerdMigration('w1'),'ordinary same-cycle load preserves its herd ledger');
window.CalendarSystem.getClockAuthority=()=> 'guest';
assert.equal(api.saveTothalYear('w1',2,{invalidateHerds:true}),false,'guest cannot erase the world’s herds');
assert(api.loadHerdMigration('w1'));
window.CalendarSystem.getClockAuthority=()=> 'host';
assert(api.saveTothalYear('w1',2,{invalidateHerds:true}));
assert.equal(api.loadHerdMigration('w1'),null,'forced seed and obsolete ledger are committed atomically');
assert.equal(api.loadTothalYear('w1'),2);
localStorage.removeItem('hobunjiSaveMeta');
assert.equal(plain(api.loadStorage('w1')), JSON.stringify({}), 'a cleared save reads as empty');
// When the canonical storage guard supplies a trustworthy revision, repeated
// interaction/HUD reads should not even call synchronous localStorage.getItem.
const guardedValues = new Map(); // Controlled browser snapshot shared by the revision and WorldMetaStore adapters.
let guardRevision = 0, guardedReads = 0;
const guardedStorage = {
  getItem(key) { guardedReads++; return guardedValues.get(key) ?? null; },
  setItem(key,value) { guardedValues.set(key,String(value)); guardRevision++; },
  removeItem(key) { guardedValues.delete(key); guardRevision++; },
};
const guardedWindow = { HobunjiStorageQuota: { getSaveMetaRevision: () => guardRevision } };
const guardedContext = vm.createContext({
  window: guardedWindow, localStorage: guardedStorage, JSON, performance, console, structuredClone,
});
vm.runInContext(fs.readFileSync('docs/js/world-meta-store.js','utf8'), guardedContext);
const guardedApi = guardedWindow.WorldMetaStore;
const guardedMeta = list => JSON.stringify({ worlds: [{ id:'w1', livestock: list, storage:{seed:1} }] });
guardedStorage.setItem('hobunjiSaveMeta', guardedMeta([{id:'one'}]));
assert.equal(guardedApi.loadLivestock('w1')[0].id, 'one');
const initialGuardedReads = guardedReads;
for(let i=0;i<200;i++) guardedApi.loadLivestock('w1');
assert.equal(guardedReads, initialGuardedReads, 'stable guarded revisions bypass synchronous storage across 200 HUD reads');
guardedStorage.setItem('hobunjiSaveMeta', guardedMeta([{id:'two'}]));
assert.equal(guardedApi.loadLivestock('w1')[0].id, 'two', 'guarded write revision immediately loads the new animal');
assert.equal(guardedReads, initialGuardedReads+1, 'a changed save causes exactly one storage read');
assert.equal(guardedApi.saveStorage('w1',{seed:9}), true);
assert.equal(guardedApi.loadStorage('w1').seed, 9, 'writes issued by WorldMetaStore itself invalidate guarded cached metadata');
const readsAfterSave = guardedReads;
for(let i=0;i<200;i++) guardedApi.loadStorage('w1');
assert.equal(guardedReads, readsAfterSave, 'repeated post-write reads reuse the new world metadata');
guardedStorage.removeItem('hobunjiSaveMeta');
assert.equal(plain(guardedApi.loadLivestock('w1')), '[]', 'guarded deletion discards stale livestock');
// Exercise the actual blueprint reader, not merely the new store method.
guardedContext.document = {getElementById:()=>null};
vm.runInContext(fs.readFileSync('docs/js/crafting-mastery-system.js','utf8'),guardedContext);
const mastery=guardedWindow.CraftingMasterySystem;
let activeWorld='w1';
mastery.setWorldIdGetter(()=>activeWorld);
guardedStorage.setItem('hobunjiSaveMeta',JSON.stringify({worlds:[
  {id:'w1',craftingMastery:{motes:14,ranks:{efficientJoinery:2},unlocks:['legacy']}},
  {id:'w2',craftingMastery:{motes:7,ranks:{efficientJoinery:1}}},
]}));
assert.equal(mastery.rank('efficientJoinery'),2);
const readsAtMastery=guardedReads;
for(let i=0;i<200;i++)assert(mastery.hasUnlock('efficientJoinery'));
assert.equal(guardedReads,readsAtMastery,'200 blueprint checks never read the full storage blob again');
assert.equal(mastery.rank('legacy'),1,'legacy one-shot unlocks retain their migration');
const mutable=guardedApi.loadCraftingMastery('w1');mutable.ranks.efficientJoinery=99;
assert.equal(mastery.rank('efficientJoinery'),2,'store field is a private copy');
assert.equal(mastery.saveState({motes:3,ranks:{efficientJoinery:3}}),true);
assert.equal(mastery.rank('efficientJoinery'),3,'direct mastery writes invalidate the same guarded cache');
activeWorld='w2';assert.equal(mastery.rank('efficientJoinery'),1,'world switch does not share rank state');
activeWorld='missing';assert.equal(mastery.rank('efficientJoinery'),0);
guardedStorage.setItem('hobunjiSaveMeta','{invalid');
assert.equal(mastery.rank('efficientJoinery'),0,'malformed saves preserve the conservative default');
assert.match(mastery.debugSnapshot().lastError,/world-read/);
// A completed save seeds the two traced hot reads without reparsing the large blob.
const hotMeta={worlds:[{id:'w1',ruinProgress:{door:1},discoveredLocales:['cave']}]};
const hotSeed=guardedApi.captureHotReadFields(hotMeta,'w1');
guardedStorage.setItem('hobunjiSaveMeta',JSON.stringify(hotMeta));
guardedApi.primeHotReadFields(hotSeed);
hotMeta.worlds[0].ruinProgress.door=99;
const hotReads=guardedReads;
assert.equal(guardedApi.loadRuinProgress('w1').door,1);
const locales=guardedApi.loadDiscoveredLocales('w1');locales.push('not-persisted');
assert.equal(plain(guardedApi.loadDiscoveredLocales('w1')),'["cave"]');
assert.equal(guardedReads,hotReads,'seeded gameplay fields never read or parse the new metadata');
guardedStorage.setItem('hobunjiSaveMeta',JSON.stringify({worlds:[{id:'w1',ruinProgress:{door:2},discoveredLocales:['ruin']}]}));
assert.equal(guardedApi.loadRuinProgress('w1').door,2,'external write invalidates the seed');
assert.equal(plain(guardedApi.loadDiscoveredLocales('w1')),'["ruin"]');
assert.equal(guardedReads,hotReads+1);
console.log('world meta store cache and crafting mastery guarded reads: ok');
