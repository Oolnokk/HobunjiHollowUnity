#!/usr/bin/env node
'use strict';
// A co-op guest tending the host's animals: the shipped farm-animals.js, coop-farm-animals.js and coop-farm-objects.js in a
// host and a guest window, joined by a message queue that can lose a request or an answer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'docs/js', name), 'utf8');
const same = (a, b, note) => assert.equal(JSON.stringify(a), JSON.stringify(b), note);

function makeWindow(isHost) {
  const t = { sent: [], toasts: [], names: [], calls: [], fields: { livestock: [], breedingPairs: [] }, bag: {}, grades: [], xp: 0, bagSaves: 0, barns: [], may: true, revision: 1, joined: !isHost, lineages: [] };
  const w = {
    __hobunjiGameStarted: true, __hobunjiPlayerProfile: { worldId: 'w1' }, InventoryStacks: { MAX_TOTAL: 99 },
    SCRATCHBONES_CONFIG: { game: { livestock: { additionalResources: { naz: [{ itemKey: 'nazMilk', cooldownDays: 1 }] } } } },
    CreatureTextureCache: { create: () => ({}) }, CreatureGenetics: { makeDefaultGenotype: () => ({ plain: 1 }), defaultLivestockName: kind => kind },
    AlchemySystem: { POTION_ITEMS: { grow: { recipeId: 'big' }, fert: { recipeId: 'fert' } }, RECIPE_DEFS: { big: { useMode: 'livestock', application: 'nextOffspringSize', sizeShift: 1, icon: '', label: 'Big' }, fert: { useMode: 'livestock', application: 'reduceBreedingDays', daysReduced: 1 } } },
    HobunjiStorageQuota: { getSaveMetaRevision: () => t.revision },
    WorldMetaStore: { readField: (_, name) => t.fields[name] && structuredClone(t.fields[name]), saveField: (_, name, value) => { t.fields[name] = structuredClone(value); t.revision++; return true; } },
    FarmEditor: { placedRecords: () => ({ furniture: [], decor: [], buildings: structuredClone(t.barns), production: [], house: {}, objects: {} }), demolishedCabins: () => [], isRestoringLayout: () => false, whileRestoring: work => work(), storePlaced() {}, saveFarmLayout: () => true, restoreHousePieces() {}, rebuildInterior() {} },
    HousePieces: { loadFixtureInventory() {} }, FarmBuildings: { removeShared: id => { t.barns = t.barns.filter(b => b.id !== id); }, spawnEntry() {}, refreshConnections() {} }, FarmTroughs: { refreshVisual() {}, refreshPanel() {} },
    CoopWorld: { isGuest: () => t.joined }, FarmAccess: { hasFarmPermission: () => t.may, ownCabinHomeId: () => null },
    DewVats: { assignToVat: (id, vat) => { t.calls.push(['vat', id, vat]); return { ok: true, message: 'works' }; }, unassignFromVat: () => ({ ok: true, message: 'off' }) },
    AnimalGrowth: { CONFIG: { item: { key: 'tonic', label: 'Tonic' } } },
    LivestockNursery: { growBaby: (id, options) => { t.calls.push(['grow', id, options?.given]); return { ok: false, message: 'no room' }; } },
    PendingAnimalSales: { pendingFor: record => record.pendingAnimalSale || null },
    FarmPanel: { render() {}, setBreedingPair: (a, b) => { t.calls.push(['pair', a, b]); assert.equal(w.CoopFarmAnimals.serving, true); return { ok: true, message: 'paired' }; } },
    AnimalBabyArrival: { requestName: (entry, options) => { t.names.push(entry.id); t.commit = options.commit; } },
  };
  const ctx = vm.createContext({ window: w, console, structuredClone, performance: { now: () => 0 }, document: { getElementById: () => null } });
  for (const file of ['farm-animals.js', 'coop-farm-animals.js', 'coop-farm-objects.js']) vm.runInContext(read(file), ctx, { filename: file });
  const clampInventoryStack = key => { if (!(t.bag[key] > 0)) delete t.bag[key]; };
  w.FarmAnimals.init({
    LIVESTOCK_RESOURCE_DEFS: { naz: { itemKey: 'egg', cooldownDays: 2 } }, LIVESTOCK_DIET: { naz: 'prey' }, LIVESTOCK_ITEM_KINDS: { nazEgg: 'naz' }, LIVESTOCK_RESOURCE_VERB: {},
    ITEM_DEFS: { egg: { label: 'Egg' }, nazMilk: { label: 'Milk' }, plantFodder: { label: 'Fodder' } }, inventory: t.bag, clampInventoryStack, calendar: { day: 7 }, getCurrentArea: () => 'town',
    loadWorldLivestock: () => w.WorldMetaStore.readField('w1', 'livestock'), saveWorldLivestock: list => w.WorldMetaStore.saveField('w1', 'livestock', list),
    _loadWorldBreedingPairs: () => w.WorldMetaStore.readField('w1', 'breedingPairs'), _saveWorldBreedingPairs: list => w.WorldMetaStore.saveField('w1', 'breedingPairs', list),
    hasFarmPermission: () => t.may, getFarmBuildings: () => t.barns, getBarnTiers: () => ({ small: { slots: 2, label: 'Small Barn' } }), saveFarmLayout: () => true, saveMemberWorldData: () => { t.bagSaves++; return true; },
    rollItemStars: () => 3, recordItemQuality: (key, stars) => t.grades.push(key + stars), awardFarmingXp: () => { t.xp++; }, animalObjects: new Set(), worldObjects: new Map(), findOpenTileNearBarn: () => null,
    getHeldItemKey: () => null, showToast() {},
  });
  const addCore = w.FarmAnimals.addFromItem; // The Nursery's wrapper returns the new record.
  w.FarmAnimals.addFromItem = (...args) => { const before = t.fields.livestock.length, result = addCore(...args); return { ...result, entry: t.fields.livestock[before] }; };
  w.CoopFarmAnimals.init({ inventory: t.bag, clampInventoryStack, refreshBag() {} });
  w.CoopFarmObjects.init({ processingFurnitureObjects: new Set(), interiorFurnitureObjects: [], animalObjects: new Set(), worldObjects: new Map(), getFarmBuildings: () => t.barns, getCurrentArea: () => 'town', getShippingBox: () => null, getSupplyBox: () => null,
    isMovingBetweenAreas: () => false, discardBarnInteriors() {}, refreshActionBar() {}, showToast: m => t.toasts.push(m) });
  return Object.assign(t, { w, api: w.CoopFarmObjects, animals: w.FarmAnimals, join: () => w.CoopFarmObjects.begin({ isHost, hostId: 'h', peers: () => [].values(), areaOf: () => null, send: body => t.sent.push(JSON.parse(JSON.stringify(body))) }) });
}

const host = makeWindow(true), guest = makeWindow(false);
const naz = (id, more = {}) => ({ id, kind: 'naz', name: id, barnId: 'b1', troughIndex: 0, heartLevel: 5, resourceReady: true, daysUntilResource: 0, lifeStage: 'adult', ...more });
host.fields.livestock = [naz('a'), naz('b', { troughIndex: 1 })];
host.barns = [{ id: 'b1', kind: 'barn', tier: 'small', stage: 'built', col: 1, row: 1, troughs: [{ slots: ['plantFodder', 'plantFodder', null, null, null, null, null] }, { slots: Array(7).fill(null) }] }];
host.join(); guest.join();
const sync = () => { guest.api.receive(JSON.parse(JSON.stringify({ k: 'w:farm', ...host.api.everything() }))); host.sent.length = 0; };
let grant = { livestock: true };
const talk = (lost = 0) => { // lost 1: the requests, 2: the answers.
  const asked = guest.sent.splice(0); if (lost === 1) return;
  for (const m of asked) if (m.k === 'w:work') host.api.takeWork('bo', grant ? 'bo' : null, m, grant);
  for (const m of host.sent.splice(0)) { if (m.k === 'w:farm') guest.api.receive(m); else if (m.k === 'w:workDone' && lost !== 2) guest.api.onWorkDone(m); }
};
const reconnect = () => { guest.api.end(); guest.join(); sync(); };
const at = (t, id) => t.fields.livestock.find(record => record.id === id);
sync(); assert.equal(guest.barns.length, 1); assert.equal(at(guest, 'a').resourceReady, true);

// Collecting: once, into the guest's bag with the guest's grade; the host's bag and experience stay as they are.
const ask = (id, key = 'egg') => guest.w.CoopFarmAnimals.collect(id, key, 'naz');
assert.equal(ask('a').ok, true); assert.equal(ask('a').ok, false, 'asked twice before the answer'); same(guest.bag, {}, 'nothing before the host agrees');
talk(); same(guest.bag, { egg: 1 }); same(guest.grades, ['egg4']); assert.equal(guest.xp, 1); same(host.bag, {}); assert.equal(host.xp, 0);
assert.equal(at(host, 'a').resourceReady, false); assert.equal(at(guest, 'a').resourceReady, false); assert.equal(at(host, 'a').daysUntilResource, 1); assert.match(guest.toasts.at(-1), /Collected/); assert.equal(guest.api.takeSaveRequest(), true);
// The host was faster: no second egg.
ask('b'); host.fields.livestock[1].resourceReady = false; host.revision++; talk(); same(guest.bag, { egg: 1 }); assert.match(guest.toasts.at(-1), /Nothing to collect/);
// Lost request, then lost answer: asked again, paid once.
host.fields.livestock[1].resourceReady = true; host.revision++; ask('b'); talk(1); reconnect(); talk(2); reconnect(); talk(); same(guest.bag, { egg: 2 }); assert.equal(at(host, 'b').resourceReady, false);

// Feeding: the bag pays at once; what did not fit comes back.
guest.bag.plantFodder = 7; guest.animals.depositFeedToTrough('b1', 0, 'plantFodder', 7); assert.equal(guest.bag.plantFodder, 2, 'five free places were shown');
host.barns[0].troughs[0].slots.fill('plantFodder', 0, 5); talk(); assert.equal(guest.bag.plantFodder, 5); assert.equal(host.barns[0].troughs[0].slots.filter(Boolean).length, 7); assert.equal(guest.barns[0].troughs[0].slots.filter(Boolean).length, 7); same(host.bag, {}); assert.equal(host.bagSaves, 0);
// Emptying: as much as the guest's bag takes.
guest.bag.plantFodder = 95; guest.animals.withdrawFeedFromTrough('b1', 0, null); talk(); assert.equal(guest.bag.plantFodder, 99); assert.equal(host.barns[0].troughs[0].slots.filter(Boolean).length, 3); same(host.bag, {});

// Petting is for everybody, the rest is not.
grant = null; guest.may = false; guest.animals.petAnimal('a'); talk(); assert.equal(at(host, 'a').lastPettedDay, 7); assert.equal(at(guest, 'a').lastPettedDay, 7);
host.fields.livestock[0].resourceReady = true; host.revision++; sync(); assert.equal(ask('a').ok, false); assert.equal(guest.sent.length, 0); assert.ok(!guest.w.FarmAnimals.assignToBarn('a', 'b1').ok);
guest.may = true; guest.bag.grow = 2; ask('a'); guest.animals.administerBreedingPotion('a', 'grow'); assert.equal(guest.bag.grow, 1); talk(); // The guest's window believes it may; the host knows better.
same([guest.bag.egg, guest.bag.grow], [2, 2]); assert.equal(at(host, 'a').resourceReady, true); grant = { livestock: true };

// Potions: paid by the guest, for an animal and for a pair.
guest.animals.administerBreedingPotion('a', 'grow'); talk(); assert.equal(at(host, 'a').pendingOffspringSizeShift, 1); assert.equal(guest.bag.grow, 1);
host.fields.breedingPairs = [{ id: 'p', parentA: { source: 'world', id: 'a' }, parentB: { source: 'world', id: 'b' }, progress: 0, startedDay: 7 }]; host.revision++; sync();
guest.bag.fert = 1; assert.equal(guest.animals.administerFertilityPotion('p', 'fert').ok, true); talk(); assert.ok(host.fields.breedingPairs[0].progress > 0); assert.equal(guest.bag.fert, undefined); same(guest.fields.breedingPairs, host.fields.breedingPairs);

// An animal from the guest's bag keeps its lineage; the guest names it, not the host. Refused, it comes back with it.
guest.animals.queueItemGenotype('nazEgg', { rare: 1 }); guest.bag.nazEgg = 1; guest.w.FarmAnimals.addFromItem('nazEgg'); assert.equal(guest.bag.nazEgg, undefined); talk();
const born = host.fields.livestock[2]; same(born.genotype, { rare: 1 }); same(guest.names, [born.id]); assert.equal(host.names.length, 0); assert.equal(guest.fields.livestock.length, 3); same(host.bag, {});
guest.commit('Fuzz'); talk(); assert.equal(at(host, born.id).name, 'Fuzz'); assert.equal(at(guest, born.id).name, 'Fuzz');
guest.animals.queueItemGenotype('nazEgg', { rare: 2 }); guest.bag.nazEgg = 1; guest.w.FarmAnimals.addFromItem('nazEgg'); grant = null; talk(); grant = { livestock: true }; assert.equal(guest.bag.nazEgg, 1); assert.equal(host.fields.livestock.length, 3);
guest.w.FarmAnimals.addFromItem('nazEgg'); talk(); same(host.fields.livestock[3].genotype, { rare: 2 });

// Housing, vats, growing up and pairs run on the host only; an animal that is being sold is left alone.
guest.w.FarmAnimals.assignToTrough('a', null); talk(); assert.equal(at(host, 'a').troughIndex, null); guest.w.FarmAnimals.unassignFromBarn('b'); assert.equal(at(guest, 'b').barnId, 'b1'); talk(); assert.equal(at(host, 'b').barnId, null); assert.equal(at(guest, 'b').barnId, null);
guest.w.DewVats.assignToVat('a', 'v1'); assert.equal(guest.w.LivestockNursery.growBaby('c').ok, false, 'no tonic'); guest.bag.tonic = 1; guest.w.LivestockNursery.growBaby('c'); assert.equal(guest.bag.tonic, undefined); guest.w.CoopFarmAnimals.pair({ source: 'world', id: 'a' }, { source: 'world', id: 'b' }); talk();
same(host.calls, [['vat', 'a', 'v1'], ['grow', 'c', true], ['pair', { source: 'world', id: 'a' }, { source: 'world', id: 'b' }]]); same(guest.calls, []); assert.ok(guest.toasts.includes('no room')); assert.equal(guest.bag.tonic, 1, 'refused: the tonic comes back');
assert.equal(guest.w.CoopFarmAnimals.pair({ source: 'stable', id: 's' }, { source: 'world', id: 'b' }).ok, false);
// Taking an animal the owner marked: the shipped Farm menu code in both windows. Any farmhand may, with no livestock grant.
{
  const source = read('farm-panel-core.js'), cut = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  const panel = t => {
    t.stable = []; t.stableSaves = 0;
    const deps = { _loadWorldLivestock: () => t.w.WorldMetaStore.readField('w1', 'livestock'), _saveWorldLivestock: list => t.w.WorldMetaStore.saveField('w1', 'livestock', list),
      _loadWorldBreedingPairs: () => t.w.WorldMetaStore.readField('w1', 'breedingPairs'), _saveWorldBreedingPairs: list => t.w.WorldMetaStore.saveField('w1', 'breedingPairs', list),
      animalObjects: new Set(), worldObjects: new Map(), getStable: () => t.stable, companionAiTypeForKind: () => 'guard', _autoAssignStableRole() {}, saveStable: () => { t.stableSaves++; }, showToast: m => t.toasts.push(m) };
    const ctx = vm.createContext({ window: t.w, deps, document: { getElementById: () => null }, farmPairPicks: new Map(), renderFarmLivestock() {}, renderFarmGridGlance() {} });
    vm.runInContext(cut('  function _removeWorldLivestockAndCleanup(', '  function onAnimalSalesCollected(') + cut('  function _stableEntryFromLivestock(', '  function moveLivestockToStable(') + cut('  function takeStableableLivestock(', '  function renderFarmStoragePane(')
      + 'this.take = takeStableableLivestock; this.release = releaseStableableLivestock;', ctx);
    t.w.FarmPanel.releaseStableableLivestock = ctx.release; return ctx.take;
  };
  panel(host); const take = panel(guest);
  host.fields.livestock.push(naz('pip', { name: 'Pip', genotype: { sizeClass: 'small' }, stableable: true }), naz('keep'), naz('fox', { stableable: true }));
  host.fields.breedingPairs = [{ id: 'q', parentA: { source: 'world', id: 'pip' }, parentB: { source: 'world', id: 'keep' } }]; host.revision++; sync();
  grant = null; take('pip'); talk(); same(guest.stable, []); assert.ok(at(host, 'pip'), 'a visitor is not a farmhand'); assert.match(guest.toasts.at(-1), /farmhands/);
  grant = { permissions: 1 }; guest.may = false; // A farmhand without any grant for livestock.
  take('keep'); assert.equal(guest.sent.length, 0, 'not marked');
  take('pip'); take('pip'); same(guest.stable, [], 'nothing before the host agrees'); talk(1); reconnect(); talk(2); reconnect(); talk(); // Lost request, then lost answer.
  assert.equal(guest.stable.length, 1, 'once'); same([guest.stable[0].name, guest.stable[0].kind, guest.stable[0].genotype, guest.stable[0].lifeStage], ['Pip', 'naz', { sizeClass: 'small' }, 'adult']);
  assert.equal(guest.stableSaves, 1); assert.equal(guest.api.takeSaveRequest(), true, 'their farmer is saved at once');
  assert.equal(at(host, 'pip'), undefined); assert.equal(at(guest, 'pip'), undefined); same(host.stable, []); same(host.fields.breedingPairs, []);
  // The owner changed their mind, or somebody else was faster, before the request arrived.
  take('fox'); host.fields.livestock.find(record => record.id === 'fox').stableable = false; host.revision++; talk(); assert.ok(at(host, 'fox')); assert.match(guest.toasts.at(-1), /no longer lets/);
  host.fields.livestock.find(record => record.id === 'fox').stableable = true; host.revision++; sync(); take('fox'); host.fields.livestock = host.fields.livestock.filter(record => record.id !== 'fox'); host.revision++; talk();
  assert.equal(guest.stable.length, 1); assert.match(guest.toasts.at(-1), /no longer on the farm/);
  grant = { livestock: true }; guest.may = true;
}
host.fields.livestock[0].pendingAnimalSale = { price: 5 }; host.revision++; guest.w.FarmAnimals.renameLivestock('a', 'Zed'); talk(); assert.equal(at(host, 'a').name, 'a'); assert.match(guest.toasts.at(-1), /sold/);
guest.api.askHost('animals', { act: 'constructor' }, () => {}); guest.api.askHost('animals', { act: 'rename', args: { id: { x: 1 }, name: 'q' } }, () => {}); talk(); assert.equal(guest.api.debug().asked, 0);

// The household's chores belong to the host's window, and without a host everything is the original again.
same(guest.animals.familyJobs(), []);
guest.joined = false; guest.w.FarmAnimals.assignToTrough('a', 1); assert.equal(at(guest, 'a').troughIndex, 1); assert.equal(guest.sent.length, 0);
console.log('coop farm animals: ok');
