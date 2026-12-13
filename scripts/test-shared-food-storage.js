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
