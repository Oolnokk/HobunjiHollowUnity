'use strict';

// Exercises the real cooking and processing authorities with independent character registries,
// a persisted world-storage snapshot, and the actual farm-production transaction closures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const read = path => fs.readFileSync(path, 'utf8');
const copy = value => JSON.parse(JSON.stringify(value)); // Simulate localStorage round trips.
function character(initial = {}) {
  const window = { InventoryStacks: { MAX_TOTAL: 10 } };
  const document = { getElementById: () => ({}) };
  for (const file of ['cooking-data', 'cooking-system', 'item-processing', 'food-processing']) {
    new Function('window', 'document', read('docs/js/' + file + '.js'))(window, document);
  }
  const inventory = { ...initial };
  const ITEM_DEFS = {
    fruitTest: { label: 'Test Fruit', cat: 'crop', cookingDefaultStars: 3, cookingCategories: ['fruit'] },
    mootMilk: { label: 'Moot Milk', cat: 'food', tags: ['Milk'], cookingCategories: ['whiteMilk'], cookingPrimaryEffect: 'fortitude', cookingBaseBoost: 2 },
    testWine: { label: 'Test Wine', cat: 'processed', cookingDefaultStars: 3 },
    plank: { label: 'Plank', cat: 'material' },
  };
  window.ItemProcessing.init({ ITEM_DEFS, cropData: {} });
  const owner = window.CookingSystem;
  owner.init({ ITEM_DEFS, inventory, inventoryItems: [], clampInventoryStack() {} });
  return { window, inventory, ITEM_DEFS, owner };
}

let world = { fruitTest: 2, plank: 2 }; // Old count-only storage is migrated lazily.
let writable = true;
const save = next => { if (!writable) return false; world = copy(next); return true; };
const alice = character({ fruitTest: 5, testWine: 2, plank: 1 });
alice.owner.recordItemQuality('fruitTest', 1, 2);
alice.owner.recordItemQuality('fruitTest', 4, 1);
alice.owner.recordItemQuality('fruitTest', 5, 2);
const move = (person, key, amount, direction, stars = null) => person.owner.transferFarmFood(copy(world), key, amount, direction, save, stars);
assert.deepEqual(alice.owner.storageQualityEntries(world, 'fruitTest'), [{ stars: 3, count: 2 }]);
assert.equal(move(alice, 'fruitTest', 2, 'deposit', 5).ok, true);
assert.equal(world.fruitTest, 4);
assert.deepEqual(world.__foodStock.fruitTest.quality, { 3: 2, 5: 2 });
assert.deepEqual(alice.owner.availableQualityEntries('fruitTest'), [{ stars: 4, count: 1 }, { stars: 1, count: 2 }]);
assert.equal(move(alice, 'fruitTest', 2, 'deposit', 4).ok, false, 'an exact tier cannot silently consume a different tier');
assert.equal(move(alice, 'fruitTest', 2, 'deposit').ok, true);
assert.deepEqual(world.__foodStock.fruitTest.quality, { 1: 2, 3: 2, 5: 2 });
assert.equal(alice.inventory.fruitTest, 1);
const before = copy(world);
writable = false;
assert.equal(move(alice, 'fruitTest', 1, 'deposit', 4).ok, false);
assert.equal(move(alice, 'fruitTest', 1, 'withdraw', 5).ok, false);
assert.deepEqual(world, before);
assert.deepEqual(alice.owner.availableQualityEntries('fruitTest'), [{ stars: 4, count: 1 }]);
writable = true;
const bob = character({ fruitTest: 7 });
assert.equal(move(bob, 'fruitTest', 4, 'withdraw').ok, false, 'full-stack overflow must not debit storage');
assert.deepEqual(world, before);
assert.equal(move(bob, 'fruitTest', 2, 'withdraw', 5).ok, true);
assert.deepEqual(bob.owner.availableQualityEntries('fruitTest'), [{ stars: 5, count: 2 }, { stars: 3, count: 7 }]);
assert.equal(move(bob, 'fruitTest', 1, 'withdraw', 1).ok, true);
assert.equal(bob.inventory.fruitTest, 10);
assert.equal(move(bob, 'fruitTest', 1, 'withdraw', 3).ok, false);
assert.equal(move(alice, 'plank', 1, 'deposit'), null, 'ordinary inventory remains on its existing path');
alice.window.AlchemySystem = { parseBrewedItemKey: key => key === 'potionTest' ? {} : null };
alice.ITEM_DEFS.potionTest = { label: 'Potion', cat: 'processed' };
assert.equal(move(alice, 'potionTest', 1, 'deposit'), null, 'alchemy provenance must not be captured by food storage');

// Open-bottle ownership: one exact grade is reserved for the remaining swigs.
alice.owner.recordItemQuality('testWine', 3, 2);
alice.window.HobunjiDrunkGameplayBridge = {
  isAlcoholDef: def => def?.label === 'Test Wine',
  getBottleSwigStatus: key => key === 'testWine' ? { stars: 3, remaining: 2, total: 4 } : null,
};
assert.equal(move(alice, 'testWine', 2, 'deposit', 3).ok, false);
assert.equal(move(alice, 'testWine', 1, 'deposit', 3).ok, true);
assert.equal(alice.inventory.testWine, 1);
assert.equal(move(alice, 'testWine', 1, 'deposit', 3).ok, false);
assert.equal(world.testWine, 1);

// Generated cooked and processed definitions survive a world round trip to a different character.
const mealKey = 'food_test_shared';
alice.owner.registerCookedDefinition(mealKey, { label: 'Test Meal', cookingDefaultStars: 4, foodEffects: { fortitude: 7 }, cookingCategories: ['bread'] });
alice.owner.addQualityStock(mealKey, 4, 2);
assert.equal(move(alice, mealKey, 2, 'deposit').ok, true);
const processed = alice.window.ItemProcessing.getProcessingOutput('churning', 'mootMilk');
assert.ok(processed?.key);
alice.window.ItemProcessing.ensureProcessedItemDef(processed);
alice.owner.addQualityStock(processed.key, 5, 2);
assert.equal(move(alice, processed.key, 2, 'deposit').ok, true);
const carol = character();
assert.equal(carol.ITEM_DEFS[mealKey], undefined);
assert.equal(carol.ITEM_DEFS[processed.key], undefined);
assert.equal(move(carol, mealKey, 1, 'withdraw').ok, true);
assert.equal(carol.ITEM_DEFS[mealKey].foodEffects.fortitude, 7);
assert.equal(carol.ITEM_DEFS[mealKey].isCookedFood, true);
assert.equal(carol.owner.availableQualityEntries(mealKey)[0].stars, 4);
assert.equal(move(carol, processed.key, 2, 'withdraw').ok, true);
assert.deepEqual(carol.window.ItemProcessing.getProcessedDefinition(processed.key), alice.window.ItemProcessing.getProcessedDefinition(processed.key));
assert.equal(carol.owner.availableQualityEntries(processed.key)[0].stars, 5);
assert.equal(world.__foodStock[processed.key], undefined, 'last withdrawal removes the stored metadata');
const saved = carol.owner.serialize();
const reloaded = character(carol.inventory);
reloaded.owner.restore(saved);
assert.equal(reloaded.ITEM_DEFS[mealKey].foodEffects.fortitude, 7);
assert.deepEqual(reloaded.owner.availableQualityEntries(processed.key), [{ stars: 5, count: 2 }]);
assert.deepEqual(reloaded.window.ItemProcessing.getProcessedDefinition(processed.key), carol.window.ItemProcessing.getProcessedDefinition(processed.key));

// Existing conflicting personal legacy identities must never be silently overwritten or merged.
const conflict = character({ [mealKey]: 1 });
conflict.owner.registerCookedDefinition(mealKey, { label: 'Different Meal', cookingDefaultStars: 4, foodEffects: { vigor: 3 } });
const conflictBefore = copy(world);
assert.equal(move(conflict, mealKey, 1, 'withdraw').ok, false);
assert.equal(move(conflict, mealKey, 1, 'deposit').ok, false);
assert.equal(conflict.ITEM_DEFS[mealKey].foodEffects.vigor, 3);
assert.deepEqual(world, conflictBefore);
assert.equal(move(carol, mealKey, 1, 'withdraw').ok, true);
assert.equal(world.__foodStock[mealKey], undefined);

// Execute the real processor/seed-maker transactions with the actual shared food owner.
const source = read('docs/js/farm-production.js');
function extract(name, next) {
  const start = source.indexOf('  function ' + name + '(');
  const end = source.indexOf('  function ' + next + '(', start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}
const mill = { id: 'mill', key: 'mill', queue: [], nextAt: null };
const seed = { id: 'seed', key: 'seed', queue: [], nextAt: null };
let layoutWritable = true;
world = { fruitTest: 5, __foodStock: { fruitTest: { quality: { 1: 1, 4: 2, 5: 2 } } } };
const deps = { inventory: carol.inventory, hasFarmPermission: () => true, loadStorage: () => copy(world), saveStorage: save,
  saveFarmLayout: () => layoutWritable, saveMemberWorldData() {}, consumeInput: key => carol.owner.consumeLowestQuality(key), cropData: {} };
const catalog = { mill: { daysPerInput: 2 }, seed: { family: 'seedMaker', daysPerInput: 2 } };
carol.window.RomanceFamily = { rollWorkQuality: () => 2 };
carol.window.CropVarieties = { produceFamily: key => key === 'fruitTest' ? 'fruitTest' : null, breed: () => ({ seedKey: 'fruitSeeds', label: 'Fruit' }), ensure: () => ({ seedKey: 'fruitSeeds', label: 'Fruit' }) };
const production = new Function('window', 'deps', 'buildings', 'catalog', 'copy', 'now', 'outputsFor', 'inheritedBuffLabel',
  'const coopGuest = () => null;' + // This player's own farm, not a co-op visit.
  extract('reserveStorageIngredients', 'familyStorageAccess') + extract('enqueue', 'tick') + extract('enqueueSeeds', 'openSeedMaker') + 'return { enqueue, enqueueSeeds };')
  (carol.window, deps, [mill, seed], catalog, copy, () => 10, () => [{ key: 'juiceTest' }], () => 'Test');
const storedBefore = copy(world);
layoutWritable = false;
assert.equal(production.enqueue('mill', 'fruitTest', 3, 'storage').ok, false);
assert.deepEqual(world, storedBefore, 'layout rollback restores exact shared grade groups');
assert.equal(mill.queue.length, 0);
layoutWritable = true;
assert.equal(production.enqueue('mill', 'fruitTest', 3, 'storage').ok, true);
assert.deepEqual(mill.queue.map(({ stars, count }) => ({ stars, count })), [{ stars: 1, count: 1 }, { stars: 4, count: 2 }]);
assert.deepEqual(world.__foodStock.fruitTest.quality, { 5: 2 });
assert.equal(production.enqueue('mill', 'fruitTest', 1, 'storage', 'worker').ok, true);
assert.equal(mill.queue.at(-1).stars, 2, 'worker usefulness remains the intentional output-grade authority');
assert.deepEqual(world.__foodStock.fruitTest.quality, { 5: 1 });
assert.equal(production.enqueueSeeds('seed', { source: 'storage', itemKey: 'fruitTest' }).ok, true);
assert.equal(seed.queue[0].stars, 5);
assert.equal(world.fruitTest, 0);
assert.equal(world.__foodStock.fruitTest, undefined);
console.log('Shared food storage quality, identities, transfer failures and production reservations: ok');

// Family delivery credits are direct, exact, and replay safe across both saves.
{
  const person = character({ fruitTest: 10 });
  const pending = { ready: [{ key:'fruitTest', stars:2, count:3, familyOwned:true }, { key:'fruitTest', stars:5, count:1 }, { key:'plank', stars:1, count:2, familyOwned:true }] };
  let stock = { fruitTest: 20 }, writes = 0, layoutSaves = 0, rejectLayoutAt = 2, rejectStorage = false;
  const deps = { hasFarmPermission: () => true, loadStorage: () => copy(stock),
    saveStorage(next) { writes++; if (rejectStorage) return false; stock = copy(next); return true; },
    saveFarmLayout() { return ++layoutSaves !== rejectLayoutAt; } };
  const api = new Function('window', 'deps', 'let lastError; ' + extract('familyStorageAccess', 'smallStation') +
    'return {collectShared};')(person.window, deps);
  assert.equal(api.collectShared(pending,false).ok,false,'credited receipt survives rejected final station clearance');
  assert.equal(stock.fruitTest,23);
  assert.equal(stock.plank,2);
  assert.deepEqual(stock.__foodStock.fruitTest.quality,{2:3,3:20});
  assert.equal(person.inventory.fruitTest,10,'Pack count is untouched');
  assert.equal(Object.keys(stock.__familyProcessingReceipts).length,1);
  const reloaded = copy(pending);
  assert.equal(api.collectShared(reloaded,false).ok,true);
  assert.equal(stock.fruitTest,23,'receipt blocks duplicate quantity on retry');
  assert.equal(stock.plank,2);
  assert.deepEqual(reloaded.ready,[{key:'fruitTest',stars:5,count:1}],'personal goods are left ready for personal collection');
  assert.equal(stock.__familyProcessingReceipts,undefined);
  rejectLayoutAt = layoutSaves + 1;
  assert.equal(api.collectShared(reloaded,true).ok,false,'first layout rejection cannot credit goods');
  assert.equal(stock.fruitTest,23);
  rejectStorage = true;
  assert.equal(api.collectShared(reloaded,true).ok,false);
  assert.equal(stock.fruitTest,23);
  assert.equal(reloaded.ready.length,1);
  rejectStorage = false;
  assert.equal(api.collectShared(reloaded,true).ok,true);
  assert.deepEqual(stock.__foodStock.fruitTest.quality,{2:3,3:20,5:1});
  const generated = person.window.ItemProcessing.getProcessingOutput('churning','mootMilk');
  person.window.ItemProcessing.ensureProcessedItemDef(generated);
  assert.ok(person.owner.stageStorageOutput(stock,generated.key,4,12));
  const recipient = character();
  assert.ok(recipient.owner.hydrateStorageDefinition(stock,generated.key));
  assert.deepEqual(recipient.owner.storageQualityEntries(stock,generated.key),[{stars:4,count:12}]);
  assert.equal(person.inventory[generated.key],undefined);
  assert.equal(person.owner.stageStorageOutput(stock,generated.key,0,1),false);
  assert.equal(person.owner.stageStorageOutput(stock,'__foodStock',2,1),false);
}
console.log('Family deliveries preserve grades, identities, full Pack independence and receipt replay safety: ok');

// Run the receipt transaction through the actual world metadata adapter, not only
// the detached-stock mock above. Force a storage failure, a mixed invalid batch,
// and a crash after the credit has committed but before station clearance.
{
  const person = character({ fruitTest: 10 });
  let raw = JSON.stringify({ worlds: [{ id:'farm', storage:{ fruitTest: 4 } }, { id:'other', storage:{ fruitTest:99 } }] });
  let rejectWrites = false, allowed = true, failClear = false;
  const localStorage = { getItem: () => raw, setItem: (_key,value) => { if (rejectWrites) throw new Error('quota'); raw = value; } };
  new Function('window','localStorage',read('docs/js/world-meta-store.js'))(person.window,localStorage);
  const worldMeta = person.window.WorldMetaStore;
  const makeApi = () => new Function('window','deps','let lastError; '+extract('familyStorageAccess','smallStation')+'return {collectShared};')(person.window,{
    hasFarmPermission:()=>allowed, loadStorage:()=>worldMeta.loadStorage('farm'), saveStorage:next=>worldMeta.saveStorage('farm',next),
    saveFarmLayout:()=>!failClear || !worldMeta.loadStorage('farm').__familyProcessingReceipts
  });
  const invalid = {ready:[{key:'fruitTest',stars:2,count:2,familyOwned:true},{key:'missingItem',stars:3,count:1,familyOwned:true}]};
  const first = makeApi();
  assert.equal(first.collectShared(invalid,false).ok,false,'later invalid output rejects the entire multi-product delivery');
  assert.deepEqual(worldMeta.loadStorage('farm'),{fruitTest:4});
  const pending = {ready:[{key:'fruitTest',stars:5,count:2,familyOwned:true},{key:'plank',stars:1,count:4,familyOwned:true}]};
  allowed=false; assert.equal(first.collectShared(pending,false).ok,false);
  allowed=true; rejectWrites=true; assert.equal(first.collectShared(pending,false).ok,false);
  assert.deepEqual(worldMeta.loadStorage('farm'),{fruitTest:4});
  rejectWrites=false; failClear=true;
  assert.equal(first.collectShared(pending,false).ok,false);
  assert.equal(worldMeta.loadStorage('farm').fruitTest,6);
  // A normal storage deposit while a failed station-clear receipt is outstanding
  // must preserve the receipt. The next independent transaction consumes it.
  const store = worldMeta.loadStorage('farm');
  assert.ok(person.owner.stageStorageOutput(store,'fruitTest',1,1));
  assert.ok(worldMeta.saveStorage('farm',store));
  assert.equal(Object.keys(worldMeta.loadStorage('farm').__familyProcessingReceipts).length,1);
  failClear=false;
  const restarted = copy(pending);
  assert.equal(makeApi().collectShared(restarted,false).ok,true);
  assert.equal(worldMeta.loadStorage('farm').fruitTest,7);
  assert.deepEqual(worldMeta.loadStorage('farm').__foodStock.fruitTest.quality,{1:1,3:4,5:2});
  assert.equal(worldMeta.loadStorage('farm').plank,4);
  assert.equal(worldMeta.loadStorage('farm').__familyProcessingReceipts,undefined);
  assert.deepEqual(worldMeta.loadStorage('other'),{fruitTest:99},'no stock leaked into another farm');
  assert.equal(person.inventory.fruitTest,10);
}
console.log('Actual world metadata: atomic family delivery, full Pack, permission and quota failures, replay and world isolation: ok');

// Atomic save callback must observe the staged Pack count and grade ledger,
// and a rejected or throwing commit must restore both without a second write.
{
  const person = character({ fruitTest: 2 });
  person.owner.recordItemQuality('fruitTest', 5, 2);
  let committed = { fruitTest: 1 }; // Simulates the authoritative world snapshot.
  let calls = 0;
  const commit = (next, expected) => {
    calls++;
    assert.deepEqual(expected, committed);
    assert.equal(person.inventory.fruitTest, 1, 'canonical serializer sees the staged Pack debit');
    assert.deepEqual(person.owner.availableQualityEntries('fruitTest'), [{ stars: 5, count: 1 }]);
    committed = copy(next);
    return true;
  };
  assert.equal(person.owner.transferFarmFood(copy(committed), 'fruitTest', 1, 'deposit', commit, 5).ok, true);
  assert.equal(calls, 1);
  assert.deepEqual(committed.__foodStock.fruitTest.quality, { 3: 1, 5: 1 });
  const saved = copy(committed);
  const rejected = person.owner.transferFarmFood(copy(committed), 'fruitTest', 1, 'withdraw', (next, expected) => {
    calls++;
    assert.deepEqual(expected, saved);
    assert.equal(person.inventory.fruitTest, 2);
    assert.deepEqual(person.owner.availableQualityEntries('fruitTest'), [{ stars: 5, count: 2 }]);
    return false;
  }, 5);
  assert.equal(rejected.ok, false);
  assert.equal(calls, 2, 'no compensating storage write is needed after an atomic rejection');
  assert.equal(person.inventory.fruitTest, 1);
  assert.deepEqual(person.owner.availableQualityEntries('fruitTest'), [{ stars: 5, count: 1 }]);
  assert.deepEqual(committed, saved);
  assert.equal(person.owner.transferFarmFood(copy(committed), 'fruitTest', 1, 'deposit', () => { throw new Error('quota'); }, 5).ok, false);
  assert.equal(person.inventory.fruitTest, 1);
  assert.deepEqual(person.owner.availableQualityEntries('fruitTest'), [{ stars: 5, count: 1 }]);
  const fresh = character();
  assert.equal(fresh.owner.transferFarmFood(copy(committed), 'fruitTest', 1, 'withdraw', () => false, 5).ok, false);
  assert.equal(Object.hasOwn(fresh.inventory, 'fruitTest'), false, 'failed withdrawal restores absent Pack key');
  assert.equal(Object.hasOwn(fresh.owner.serialize().qualityBuckets, 'fruitTest'), false, 'failed withdrawal does not leave phantom grade stock');
}

// Exercise the real canonical save wrapper (not a second mock implementation).
{
  const game = read('docs/game.js');
  const begin = game.indexOf('      function saveMemberWorldData(');
  const end = game.indexOf('      saveMemberWorldData.includesPendingCharacterMeta', begin);
  assert.ok(begin >= 0 && end > begin);
  const owner = character({ fruitTest: 2 });
  owner.owner.recordItemQuality('fruitTest', 4, 2);
  let raw = JSON.stringify({ worlds: [{ id: 'farm', storage: { fruitTest: 1 }, members: {} }] });
  let writes = 0, rejected = false, captureCalls = 0;
  const win = { __hobunjiGameStarted: true, CharacterMetaSave: {
    commitWithPending(meta, capture) { const result = capture(meta); storage.setItem('hobunjiSaveMeta', JSON.stringify(result)); return true; }
  } };
  const storage = { getItem: () => raw, setItem(_key, value) { if (rejected) throw new Error('quota'); raw = value; writes++; } };
  const capture = meta => {
    captureCalls++;
    meta.worlds[0].members.test = { nonGearInventory: copy(owner.inventory), cookingState: owner.owner.serialize() };
    return meta;
  };
  const saveMember = new Function('window', 'localStorage', '_tothalWorldId', 'captureMemberWorldData',
    'let pendingLootMemberSave = false, _lastWorldClockPersistAt = 0;\n' + game.slice(begin, end) + '\nreturn saveMemberWorldData;')(win, storage, () => 'farm', capture);
  const commit = (next, expected) => saveMember(false, false, { next, expected });
  const initial = { fruitTest: 1 };
  assert.equal(owner.owner.transferFarmFood(initial, 'fruitTest', 1, 'deposit', commit, 4).ok, true);
  assert.equal(writes, 1);
  let persisted = JSON.parse(raw).worlds[0];
  assert.equal(persisted.storage.fruitTest, 2);
  assert.equal(persisted.members.test.nonGearInventory.fruitTest, 1);
  assert.equal(persisted.members.test.cookingState.qualityBuckets.fruitTest[4], 1);
  assert.deepEqual(persisted.storage.__foodStock.fruitTest.quality, { 3: 1, 4: 1 });
  const before = raw;
  assert.equal(owner.owner.transferFarmFood(initial, 'fruitTest', 1, 'deposit', commit, 4).ok, false, 'stale storage snapshot is rejected');
  assert.equal(raw, before);
  assert.equal(writes, 1);
  rejected = true;
  assert.equal(owner.owner.transferFarmFood(copy(persisted.storage), 'fruitTest', 1, 'withdraw', commit, 4).ok, false);
  assert.equal(raw, before);
  assert.equal(owner.inventory.fruitTest, 1);
  assert.equal(captureCalls, 2, 'stale snapshot rejected before member capture');
  rejected = false;
  win.__hobunjiGameStarted = false;
  assert.equal(owner.owner.transferFarmFood(copy(persisted.storage), 'fruitTest', 1, 'withdraw', commit, 4).ok, false);
  assert.equal(saveMember.startupPending, null, 'rejected food transfer is never queued as a deferred startup save');
  assert.equal(writes, 1);
  assert.equal(owner.inventory.fruitTest, 1);
  win.__hobunjiGameStarted = true;
  delete win.CharacterMetaSave;
  assert.equal(owner.owner.transferFarmFood(copy(persisted.storage), 'fruitTest', 1, 'withdraw', commit, 4).ok, true);
  assert.equal(writes, 2, 'fallback canonical writer also uses one write');
  persisted = JSON.parse(raw).worlds[0];
  assert.equal(persisted.storage.fruitTest, 1);
  assert.equal(persisted.members.test.nonGearInventory.fruitTest, 2);
}
console.log('Atomic food transfers and canonical member save: ok');

// Exercise real CookingSystem + FarmCrates, including midnight versus morning,
// oldest eligible grades, persistent dynamic stock, and rejected canonical saves.
{
  const person = character({ fruitTest: 3, plank: 1 });
  person.owner.recordItemQuality('fruitTest', 1, 1);
  person.owner.recordItemQuality('fruitTest', 5, 2);
  person.ITEM_DEFS.fruitTest.sellPrice = 20;
  const win = person.window;
  const doc = { getElementById: () => null };
  win.setInterval = () => 1; win.addEventListener = () => {};
  win.ShippingPanel = { getShipPrice: key => person.ITEM_DEFS[key]?.sellPrice };
  class Vec { constructor(x=0,y=0,z=0) { this.set(x,y,z); } set(x,y,z){ Object.assign(this,{x,y,z}); } clone(){ return new Vec(this.x,this.y,this.z); } }
  const mesh = () => ({ position: new Vec(), userData: {}, add() {} });
  win.ProceduralFurniture = { CATALOG: { crateStack: [{}, {}, {}] }, buildPartMesh: mesh };
  const THREE = { Mesh: class { constructor(){ Object.assign(this,mesh()); } }, BoxGeometry: class {}, MeshLambertMaterial: class {} };
  for (const file of ['shipping-box-config','farm-crates']) new Function('window','document','THREE',read('docs/js/' + file + '.js'))(win,doc,THREE);
  const calendar = { day: 1, time01: .74 }; // Just before civil midnight.
  let writable = true, saved;
  const log = [];
  const host = { inventory: person.inventory, BASE_PRICES: { fruitTest:20, plank:2 },
    calendar, scene: { add(){},remove(){} }, TileType: { GRASS:'grass' }, tileSurfaceY: () => 0,
    hasFarmPermission: () => true, clampInventoryStack(){}, itemIconForKey: key => key,
    getDeliveryLog: () => log, showToast(){}, getMenuOpen: () => false,
    saveMemberWorldData(){ if(!writable)return false; saved=copy(win.FarmCrates.serializeShipping()); return true; } };
  win.FarmCrates.init(host);
  let box = win.FarmCrates.makeSellCrate(1,1);
  assert.equal(box.depositItem('fruitTest',1),1);
  assert.deepEqual(box.snapshot().foodLots.fruitTest,[{stars:1,amount:1}]);
  calendar.time01=.75; // The cutoff is midnight, not the 06:00 gameplay rollover.
  assert.equal(box.depositItem('fruitTest',2),2);
  assert.equal(box.getPendingSaleCountFor('fruitTest'),1);
  assert.deepEqual(box.snapshot().foodLots.fruitTest,[{stars:1,amount:1},{stars:5,amount:2}]);
  const checkpoint = copy(saved);
  box = win.FarmCrates.makeSellCrate(1,1);
  win.FarmCrates.restoreShipping(checkpoint);
  assert.equal(box.getContents().fruitTest,3);
  assert.equal(box.getPendingSaleCountFor('fruitTest'),1);
  const sale = win.FarmCrates.settlePendingShippingSale();
  assert.equal(sale.sold,1);
  assert.equal(sale.earned,Math.round(20*person.owner.valueMultiplierForStars(1)));
  assert.equal(box.getContents().fruitTest,2);
  assert.equal(box.withdrawItem('fruitTest',1),1);
  assert.deepEqual(person.owner.availableQualityEntries('fruitTest'),[{stars:5,count:1}]);
  writable=false;
  const before=box.snapshot();
  assert.equal(box.withdrawItem('fruitTest',1),0);
  assert.deepEqual(box.snapshot(),before);
  assert.deepEqual(person.owner.availableQualityEntries('fruitTest'),[{stars:5,count:1}]);
  assert.equal(box.depositItem('fruitTest',1),0);
  assert.deepEqual(box.snapshot(),before);
  assert.equal(person.inventory.fruitTest,1);
  assert.equal(box.depositItem('plank',1),0);
  assert.equal(person.inventory.plank,1);
}
console.log('Shipping cutoffs, grade FIFO, reload and failed transfers: ok');
