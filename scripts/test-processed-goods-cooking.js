'use strict';

// Processed goods (jerky, smoked/dried fish and meat, jam, juice, butter...) must
// be usable as cooking ingredients in the slots of the raw item they came from,
// and must contribute more buff than the raw ingredient (higher processing tier).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = {};
const context = vm.createContext({ window, document: { addEventListener() {}, getElementById() { return null; } }, console });
for (const file of ['cooking-data.js', 'cooking-system.js', 'item-processing.js', 'food-processing.js']) {
  vm.runInContext(fs.readFileSync(`docs/js/${file}`, 'utf8'), context, { filename: file });
}

const ITEM_DEFS = {
  garWolfMeat: { icon: '🥩', label: 'Gar-wolf Meat', cat: 'material', sellPrice: 9, tags: ['Material', 'Meat'] },
  riverFish: { icon: '🐟', label: 'River Fish', cat: 'material', sellPrice: 12, tags: ['Fish', 'Edible'], cookingCategories: ['fish'], cookingPrimaryEffect: 'fishing', cookingBaseBoost: 1, cookingProcessingTier: 'raw', cookingDefaultStars: 3 },
  cliffMollusk: { icon: '🐚', label: 'Cliff Mollusk', cat: 'material', sellPrice: 8, tags: ['Mollusk'], cookingCategories: ['mollusk'], cookingPrimaryEffect: 'fortitude', cookingBaseBoost: 1, cookingProcessingTier: 'raw', cookingDefaultStars: 3 },
  redberries: { icon: '🍓', label: 'Redberries', cat: 'crop', sellPrice: 5, tags: ['Crop'], cookingCategories: ['berry', 'fruit'], cookingPrimaryEffect: 'vigor', cookingBaseBoost: 1, cookingProcessingTier: 'raw', cookingDefaultStars: 3 },
  heftroot: { icon: '🟡', label: 'Heftroot', cat: 'crop', sellPrice: 6, tags: ['Crop'], cookingCategories: ['starchVegetable'], cookingPrimaryEffect: 'vigor', cookingBaseBoost: 1, cookingProcessingTier: 'raw', cookingDefaultStars: 3 },
  garWolfMilk: { icon: '🥛', label: 'Gar-wolf Milk', cat: 'material', sellPrice: 6, tags: ['Milk'], cookingCategories: ['whiteMilk'], cookingPrimaryEffect: 'strength', cookingBaseBoost: 1, cookingProcessingTier: 'raw', cookingDefaultStars: 3 },
};
window.ItemProcessing.init({ ITEM_DEFS, cropData: {} });

const data = window.HobunjiCookingData;
const accepted = new Set();
data.recipes.forEach(recipe => recipe.slots.forEach(slot => slot.accepts.forEach(category => accepted.add(category))));
const cooking = window.CookingSystem;
const tierMultiplier = def => data.processingTiers[def.cookingProcessingTier].multiplier;

function outputFor(method, key) {
  const output = window.ItemProcessing.getProcessingOutputs(method, key)?.[0];
  assert.ok(output, `${method} ${key} produces something`);
  return output;
}

function assertCooks(output, expectedCategory, raw) {
  assert.ok(output.cookingCategories?.includes(expectedCategory), `${output.key} is a ${expectedCategory} ingredient (got ${output.cookingCategories})`);
  assert.ok(output.cookingCategories.some(category => accepted.has(category)), `${output.key} fits an existing recipe slot`);
  assert.ok(output.cookingPrimaryEffect, `${output.key} carries a buff effect`);
  if (raw) {
    assert.ok(tierMultiplier(output) > tierMultiplier(raw), `${output.key} is processed beyond ${raw.label}`);
    assert.equal(output.cookingPrimaryEffect, raw.cookingPrimaryEffect || output.cookingPrimaryEffect, 'keeps the source effect');
    const rawBuff = Object.values(cooking.ingredientEffectTotals(raw, 3)).reduce((a, b) => a + b, 0);
    const processedBuff = Object.values(cooking.ingredientEffectTotals(output, 3)).reduce((a, b) => a + b, 0);
    assert.ok(processedBuff > rawBuff, `${output.key} contributes more buff than ${raw.label} (${processedBuff} > ${rawBuff})`);
  }
}

assertCooks(outputFor('drying', 'garWolfMeat'), 'meat');                              // jerky
assertCooks(outputFor('smoking', 'garWolfMeat'), 'meat');
assertCooks(outputFor('smoking', 'riverFish'), 'fish', ITEM_DEFS.riverFish);
assertCooks(outputFor('drying', 'riverFish'), 'fish', ITEM_DEFS.riverFish);
assertCooks(outputFor('smoking', 'cliffMollusk'), 'mollusk', ITEM_DEFS.cliffMollusk);
assertCooks(outputFor('mashing', 'redberries'), 'sweetPaste', ITEM_DEFS.redberries);  // jam
assertCooks(outputFor('mashing', 'redberries'), 'fruit', ITEM_DEFS.redberries);
assertCooks(outputFor('squeezing', 'redberries'), 'sweetLiquid', ITEM_DEFS.redberries);
assertCooks(outputFor('drying', 'redberries'), 'fruit', ITEM_DEFS.redberries);
assertCooks(outputFor('mashing', 'heftroot'), 'starchVegetable', ITEM_DEFS.heftroot);
assertCooks(outputFor('squeezing', 'garWolfMilk'), 'butter', ITEM_DEFS.garWolfMilk);

const jerky = outputFor('drying', 'garWolfMeat');
assert.equal(jerky.key, 'garWolfMeatJerky');
assert.equal(jerky.cookingCategories.join(), 'meat');

// Saves from before processed goods carried cooking metadata: held stacks whose definition is
// missing or bare, and queued production batches holding a stale output snapshot.
{
  const jerkyKey = 'garWolfMeatJerky', smokedKey = 'riverFishSmoked';
  delete ITEM_DEFS[jerkyKey];
  ITEM_DEFS[smokedKey] = { icon: '🐟', label: 'Smoked River Fish', cat: 'processed', sellPrice: 20, tags: ['Processed', 'Smoked', 'Fish'] }; // Bare definition, no cooking categories.
  assert.equal(window.ItemProcessing.repairPreservedDefs({ [jerkyKey]: 2, [smokedKey]: 1, unrelated: 4 }), 2);
  assert.equal(ITEM_DEFS[jerkyKey].cookingCategories.join(), 'meat', 'a held jerky stack with no definition is offered for meat slots');
  assert.equal(ITEM_DEFS[smokedKey].cookingCategories.join(), 'fish', 'a held smoked fish stack with a bare definition is offered for fish slots');
  assert.equal(window.ItemProcessing.repairPreservedDefs({ [jerkyKey]: 2, [smokedKey]: 1 }), 0, 'repair is idempotent');

  delete ITEM_DEFS[smokedKey];
  const { cookingCategories, cookingPrimaryEffect, cookingBaseBoost, cookingProcessingTier, cookingDefaultStars, ...staleSnapshot } = outputFor('smoking', 'riverFish');
  window.ItemProcessing.ensureProcessedItemDef(staleSnapshot);
  assert.equal(ITEM_DEFS[smokedKey].cookingCategories.join(), 'fish', 'a queued batch from an older save registers with cooking categories');
}
// Shared product names retain independent source/processing snapshots across registration and save/load.
{
  const processor = window.ItemProcessing;
  ITEM_DEFS.mootMilk = { label: 'Moot Milk', cat: 'food', tags: ['Milk'], cookingCategories: ['whiteMilk'], cookingPrimaryEffect: 'fortitude', cookingBaseBoost: 2 };
  ITEM_DEFS.butter = { label: 'Legacy Butter', cookingCategories: ['butter'], cookingPrimaryEffect: 'vigor' };
  const legacy = JSON.stringify(ITEM_DEFS.butter); // Existing generic stacks must not change when a new batch is made.
  const wolf = outputFor('churning', 'garWolfMilk');
  const moot = outputFor('churning', 'mootMilk');
  assert.notEqual(wolf.key, moot.key);
  assert.equal(processor.getProcessingOutput('churning', 'garWolfMilk').key, wolf.key);
  assert.equal(outputFor('churning', 'garWolfMilk').key, wolf.key, 'identical batches stack deterministically');
  processor.ensureProcessedItemDef(wolf);
  const first = JSON.stringify(ITEM_DEFS[wolf.key]);
  processor.ensureProcessedItemDef(moot);
  assert.equal(JSON.stringify(ITEM_DEFS[wolf.key]), first);
  assert.equal(JSON.stringify(ITEM_DEFS.butter), legacy);
  assert.ok(cooking.ingredientEffectTotals(ITEM_DEFS[wolf.key], 3).strength > 0);
  assert.ok(cooking.ingredientEffectTotals(ITEM_DEFS[moot.key], 3).fortitude > 0);
  assert.deepEqual(Array.from(ITEM_DEFS[moot.key].giftIngredientKeys), ['mootMilk']);
  ITEM_DEFS.mootMilk.cookingBaseBoost = 3;
  const changed = outputFor('churning', 'mootMilk');
  assert.notEqual(changed.key, moot.key, 'changed source metadata cannot rewrite already produced butter');
  processor.ensureProcessedItemDef(changed);
  assert.equal(ITEM_DEFS[moot.key].cookingBaseBoost, 2);
  assert.equal(ITEM_DEFS[changed.key].cookingBaseBoost, 3);
  const rawOil = outputFor('squeezing', 'riverFish');
  processor.ensureProcessedItemDef(rawOil);
  const smokedFish = outputFor('smoking', 'riverFish');
  processor.ensureProcessedItemDef(smokedFish);
  const smokedOil = outputFor('squeezing', smokedFish.key);
  processor.ensureProcessedItemDef(smokedOil);
  const rawMargarine = outputFor('churning', rawOil.key);
  const smokedMargarine = outputFor('churning', smokedOil.key);
  assert.notEqual(rawMargarine.key, smokedMargarine.key);
  assert.equal(rawMargarine.cookingProcessSteps.length, 2);
  assert.equal(smokedMargarine.cookingProcessSteps.length, 3);
  processor.ensureProcessedItemDef(rawMargarine);
  processor.ensureProcessedItemDef(smokedMargarine);
  assert.ok(cooking.ingredientEffectTotals(ITEM_DEFS[smokedMargarine.key], 3).fishing > cooking.ingredientEffectTotals(ITEM_DEFS[rawMargarine.key], 3).fishing);
  for (const [key, effect] of [['redDewCurds', 'strength'], ['blueDewCurds', 'fishing']]) {
    ITEM_DEFS[key] = { label: key, cat: 'processed', cookingCategories: ['curds'], cookingPrimaryEffect: effect, cookingBaseBoost: 2 };
  }
  const redCheese = outputFor('vaseAging', 'redDewCurds');
  const blueCheese = outputFor('vaseAging', 'blueDewCurds');
  assert.notEqual(redCheese.key, blueCheese.key);
  assert.equal(processor.getProcessingOutput('vaseAging', 'redDewCurds').key, redCheese.key);
  for (const cheese of [redCheese, blueCheese]) {
    assert(cheese.cookingCategories.includes('cheese'));
    assert(cheese.cookingCategories.includes('uumkaoiiCheese'));
    processor.ensureProcessedItemDef(cheese);
  }
  const variants = [wolf, moot, changed, rawMargarine, smokedMargarine, redCheese, blueCheese];
  const snapshot = JSON.parse(JSON.stringify(processor.serializeProcessedDefinitions()));
  const before = variants.map(output => JSON.stringify(ITEM_DEFS[output.key]));
  variants.forEach(output => delete ITEM_DEFS[output.key]);
  processor.restoreProcessedDefinitions(snapshot);
  variants.forEach((output, index) => {
    assert.equal(ITEM_DEFS[output.key].processingProductKey, output.processingProductKey);
    assert.equal(JSON.stringify(ITEM_DEFS[output.key]), before[index], 'save/load keeps the exact variant metadata');
  });
  assert.equal(JSON.stringify(ITEM_DEFS.butter), legacy);
  const { processingProductKey, ...oldButter } = wolf; // Simulate the old generic key plus the original completed output snapshot.
  oldButter.key = processingProductKey;
  const migrated = processor.migrateQueuedOutput(JSON.parse(JSON.stringify(oldButter)));
  assert.equal(migrated.key, wolf.key, 'old queued product with matching provenance joins its corresponding new stack');
  const ready = processor.migrateQueuedOutput({ ...oldButter, stars: 5, count: 42 });
  assert.equal(ready.key, migrated.key, 'grade and quantity are not part of identity');
  assert.equal(ready.stars, 5);
  assert.equal(ready.count, 42);
  assert.equal(processor.migrateQueuedOutput(ready), ready, 'migration is idempotent');
  const unknown = { key:'butter', label:'Old Butter' };
  assert.equal(processor.migrateQueuedOutput(unknown), unknown, 'unrecoverable provenance is never invented');
  const oldCheese = { ...redCheese, key:'uumkaoiiCheese', cookingCategories:['curds'] };
  delete oldCheese.processingProductKey;
  const fixedCheese = processor.migrateQueuedOutput(oldCheese);
  assert.equal(fixedCheese.key, redCheese.key);
  assert.equal(fixedCheese.cookingPrimaryEffect, redCheese.cookingPrimaryEffect);
  assert.ok(fixedCheese.cookingCategories.includes('cheese'));
  assert.equal(JSON.stringify(ITEM_DEFS.butter), legacy, 'migration itself does not modify legacy bag definitions');
}
console.log('processed goods cooking ok');
