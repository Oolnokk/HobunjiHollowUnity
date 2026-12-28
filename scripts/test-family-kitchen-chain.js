'use strict';
// The family food chain: "Any …" station orders, and which stock the spouse may cook from.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const load = (context, name) => vm.runInContext(fs.readFileSync('docs/js/' + name + '.js', 'utf8'), context, { filename: name });

// ── Station orders resolve to whatever matching item Farm Storage currently holds ──
{
  const stock = {};
  const ITEM_DEFS = {
    coalbar: { label: 'Coalbar', tags: ['Fish'] },
    ashfin: { label: 'Ashfin', tags: ['Fish'] },
    coalbarSmoked: { label: 'Smoked Coalbar', tags: ['Fish', 'Smoked', 'Processed'] },
    heftroot: { label: 'Heftroot', tags: [] },
    cv_big: { label: 'Big Heftroot', tags: [] },
    cv_bigSeeds: { label: 'Big Heftroot Seeds', tags: [] },
  };
  const station = (id, method, accepted) => ({ id, label: id, col: 1, row: 1, method, familyEligible: true,
    familyRecipe: key => accepted.includes(key) ? [{ key: key + '_out' }] : null, familyCanLoad: () => true, getJob: () => null, familyReady: () => false });
  const smoker = station('smoker', 'smoking', ['coalbar', 'ashfin']);
  const mill = station('mill', 'grinding', ['heftroot', 'cv_big']);
  const window = { CreatureTextureCache: { create: () => ({}) }, CropVarieties: { produceFamily: () => 'heftroot' }, FARM_SPECIALIZATIONS_CONFIG: { buildings: {} } };
  const context = vm.createContext({ window, console, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, performance: { now: () => 0 } });
  load(context, 'farm-production');
  window.FarmProduction.init({ ITEM_DEFS, inventory: {}, worldObjects: new Map(), processingFurnitureObjects: new Set([smoker, mill]),
    hasFarmPermission: () => true, loadStorage: () => stock, saveStorage: () => true, getCurrentArea: () => 'farm', debugLog() {} });
  const api = window.FarmProduction;
  const rawFish = () => api.familyStations().find(entry => entry.id === 'smoker').inputs.find(input => input.key === 'any:raw-fish');

  assert.equal(rawFish().count, 0, 'an ingredient order can be assigned before anything is in stock');
  assert.equal(api.familyJob('smoker', 'any:raw-fish'), null, 'with no fish there is no chore');
  assert.equal(api.isFamilyStation('mill', 'any:raw-fish'), false, 'an order only fits stations that run its method');

  stock.coalbarSmoked = 4;
  assert.equal(api.familyJob('smoker', 'any:raw-fish'), null, 'already smoked fish is not raw fish');
  stock.coalbar = 2; stock.ashfin = 1;
  assert.equal(api.familyJob('smoker', 'any:raw-fish').inputKey, 'ashfin', 'the job names one concrete item, the same each time');
  assert.equal(rawFish().count, 3);
  delete stock.ashfin;
  assert.equal(api.familyJob('smoker', 'any:raw-fish').inputKey, 'coalbar');

  // A priority list: the first order with something in stock wins.
  const list = ['coalbar', 'ashfin', 'any:raw-fish'];
  Object.assign(stock, { coalbar: 1, ashfin: 1, coalbarSmoked: 0 });
  assert.equal(api.familyJob('smoker', list).inputKey, 'coalbar');
  delete stock.coalbar;
  assert.equal(api.familyJob('smoker', list).inputKey, 'ashfin', 'the next choice covers a missing one');
  delete stock.ashfin;
  assert.equal(api.familyJob('smoker', list), null);
  assert.equal(api.isFamilyStation('smoker', list), true);
  assert.equal(api.isFamilyStation('mill', list), false, 'every order in a list must fit the station');

  // "Any …" leaves alone what a saved recipe needs as it is; a named choice is taken at its word.
  window.CookingSystem = { favoriteRecipes: [{ ingredients: { a: 'ashfin' } }] };
  Object.assign(stock, { ashfin: 1, coalbar: 1 });
  assert.equal(api.familyJob('smoker', 'any:raw-fish').inputKey, 'coalbar');
  assert.equal(api.familyJob('smoker', ['ashfin', 'any:raw-fish']).inputKey, 'ashfin');
  delete window.CookingSystem;
  delete stock.ashfin;

  stock.cv_bigSeeds = 9;
  assert.equal(api.familyJob('mill', 'any:heftroot'), null, 'variety seeds are never ground');
  stock.cv_big = 1;
  assert.equal(api.familyJob('mill', 'any:heftroot').inputKey, 'cv_big', 'bred varieties count as their crop');
}

// ── Farm Storage is only drawn on for a favorite, never for spare meals ──
{
  const item = (categories) => ({ id: '', name: '', categories, primaryEffect: 'speed', baseBoost: 1, quality: 2 });
  const window = {
    HobunjiCookingData: {
      categoryLabels: {}, itemNameTokenOverrides: {}, identityNameRules: {}, effectPrefixVariants: {}, processingTiers: { raw: { multiplier: 1 } },
      items: {}, recipes: [{ id: 'pie', name: 'Pie', description: 'Test', outputTags: [], slots: [
        { id: 'fish', label: 'Fish', accepts: ['fish'], required: true },
        { id: 'flour', label: 'Flour', accepts: ['flour'], required: true },
        { id: 'fat', label: 'Fat', accepts: ['butter'], required: true },
      ] }],
    },
    CalendarSystem: { getAbsoluteGameHour: () => 0 }, InventoryStacks: { MAX_TOTAL: 999 }, EffectBuffBar: { registerProvider() {}, refresh() {} },
  };
  const layer = { querySelector: () => null, classList: { add() {} }, setAttribute() {} };
  const document = { getElementById: id => id === 'hobunjiCookingLayer' ? layer : null, querySelector: () => null, addEventListener() {}, dispatchEvent() {} };
  const context = vm.createContext({ window, document, console, performance: { now: () => 0 }, setTimeout: () => 1, clearTimeout() {}, CustomEvent: class {} });
  load(context, 'cooking-system');
  const ITEM_DEFS = {};
  for (const [key, categories] of Object.entries({ coalbarSmoked: ['fish'], otherSmoked: ['fish'], flour: ['flour'], margarine__pa: ['butter'], margarine__pb: ['butter'] })) {
    ITEM_DEFS[key] = { label: key, cookingCategories: categories, cookingPrimaryEffect: 'speed', cookingBaseBoost: 1, cookingDefaultStars: 3, ...item(categories) };
  }
  const cooking = window.CookingSystem;
  cooking.init({ inventory: {}, ITEM_DEFS, inventoryItems: [], saveMemberWorldData() {}, showToast() {}, refreshItemScroll() {}, buildInventoryGrid() {}, refreshActionBar() {}, clampInventoryStack() {}, random: () => 0.5 });
  const favorite = { recipeId: 'pie', ingredients: { fish: 'coalbarSmoked', flour: 'flour', fat: 'margarine__pa' } };

  const pantry = { coalbarSmoked: 1, flour: 1 };
  const store = { margarine__pb: 2 };
  assert.equal(cooking.canCookFromStock(favorite, pantry), false, 'the pantry alone lacks margarine');
  assert.equal(cooking.canCookFromStock(favorite, pantry, store), true);
  assert.deepEqual([pantry, store.margarine__pb], [{ coalbarSmoked: 1, flour: 1 }, 2], 'checking consumes nothing');
  assert.equal(cooking.cookSpare(pantry), null, 'a spare meal cannot borrow from Farm Storage');
  assert.equal(store.margarine__pb, 2);
  assert(cooking.cookFromStock(favorite, pantry, store), 'margarine from another fish still makes the favorite');
  assert.equal(store.margarine__pb, 1);
  assert.equal(pantry.coalbarSmoked, 0);
  assert.equal(pantry.flour, 0);

  // Spare meals go for the most work points, not the biggest surplus.
  window.HobunjiCookingData.recipes.push(
    { id: 'toast', name: 'Toast', description: 'Test', outputTags: [], slots: [{ id: 'flour', label: 'Flour', accepts: ['flour'], required: true }] });
  window.FestivalPotluckContest = { processingMultiplier: key => key === 'otherSmoked' ? 4 : 1, ingredientRarity: () => 1 };
  const larder = { flour: 9, otherSmoked: 1, margarine__pb: 1, __foodStock: {} };
  const spare = cooking.cookSpare(larder);
  assert.deepEqual(Array.from(spare.dish.definition.ingredientKeys), ['otherSmoked', 'flour', 'margarine__pb'], 'the richest dish wins');
  assert.equal(larder.flour, 8);
  assert.equal(larder.otherSmoked, 0);
  assert.equal(cooking.cookSpare(larder).dish.definition.recipeId, 'toast', 'then the best of what remains');
  delete window.FestivalPotluckContest;

  const wrongFish = { otherSmoked: 1, flour: 1, margarine__pa: 1 };
  assert.equal(cooking.cookFromStock(favorite, wrongFish), null, 'a different fish is not the favorite');
  assert.equal(wrongFish.flour, 1, 'a failed cook changes nothing');
}
console.log('Family kitchen chain: ingredient orders and spouse stock rules PASS');
