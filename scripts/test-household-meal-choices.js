'use strict';
// Household meal choices, run through the real cooking, meal and pot modules: pantry stock in the player's own
// cooking, the spouse keeping favorite ingredients aside and asking before making a favorite, the bowl's
// "new buff or reset mine" choice, and leftovers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let hour = 9, absolute = 100, store = {}, members = [], prompt = null, onFarm = true;
const calendar = { day: 1 };
class Vector3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } copy(v) { return Object.assign(this, { x: v.x, y: v.y, z: v.z }); } }
const table = { id: 't', key: 'tableLong', area: 'interior', col: 2, row: 2, mesh: { position: new Vector3(3, 0, 2.5) } };
const chair = { id: 'c', key: 'stool', area: 'interior', col: 2, row: 3, mesh: { position: new Vector3(2.5, 0, 3.5), rotation: { y: Math.PI } } };
const floorPot = { id: 'p', key: 'mealPot', area: 'interior', mesh: { position: new Vector3(8.5, 0, 3.5) } };
const spouseWalker = { area: 'interior', root: { position: new Vector3() } };
const win = {
  THREE: { Box3: class { setFromObject() { return { max: { y: 1 } }; } } },
  AuthoredFurniture: { load: () => ({ then: done => done({}) }), buildGroup: () => ({ position: new Vector3(), scale: { setScalar() {} } }) },
  CalendarSystem: { getHour: () => hour, getAbsoluteGameHour: () => absolute, isInitialized: () => true },
  RomanceSystem: { getSpouse: () => ({ npcId: 'spouse' }) },
  RomanceFamily: { snapshot: () => ({ children: [] }) },
  FurnitureTableSystem: { members: () => members, isSeatTaken: () => false, setSeatTarget() {} },
  EffectBuffBar: { refresh() {}, registerProvider() {} },
  MealPrompt: { isOpen: () => !!prompt, open: spec => { if (prompt) return false; prompt = spec; return true; } },
};
const answer = (index, value) => { const spec = prompt; prompt = null; (index < 0 ? spec.onCancel : spec.choices[index].run)?.(value); };
const element = () => ({ setAttribute() {}, addEventListener() {}, querySelector: () => null, classList: { add() {}, remove() {}, contains: () => false } });
const context = vm.createContext({ window: win, console, Date, document: { getElementById: () => element(), querySelector: () => null }, setTimeout, clearTimeout });
for (const file of ['cooking-data', 'cooking-system', 'family-meals']) vm.runInContext(fs.readFileSync(`docs/js/${file}.js`, 'utf8'), context, { filename: file });
const cooking = win.CookingSystem, meals = win.FamilyMeals;

const ITEM_DEFS = {}, inventory = {};
cooking.init({ ITEM_DEFS, inventory, inventoryItems: [], clampInventoryStack() {}, showToast() {}, saveMemberWorldData() {}, random: () => 0.5 });
meals.init({
  calendar, inventory, loadStore: () => store, saveStore: next => { store = next; return true; }, commitStore: next => { store = next; return true; },
  saveNow() {}, showToast() {}, itemDefs: () => ITEM_DEFS, furniture: () => [table, chair, floorPot], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: () => true,
  playerId: () => 'me', placeFixture: () => null, onFarm: () => onFarm,
  walker: () => spouseWalker, sceneFor: () => ({ add: bowl => { bowl.parent = { remove() {} }; } }),
});
// Sits the player down and walks the spouse to the pot, then to the marked place.
const sitAndBeServed = () => {
  meals.tick();
  for (let leg = 0; leg < 2; leg++) {
    const target = meals.targetFor({ id: 'spouse' });
    if (!target) return;
    spouseWalker.root.position = new Vector3(target.c + 0.5, 0, target.r + 0.5);
    meals.tick(); meals.tick();
  }
};

// A recipe the player favorites, and a different one its ingredients do not reach.
const data = win.HobunjiCookingData;
const fill = recipe => Object.fromEntries(recipe.slots.filter(slot => slot.required).map(slot => [slot.id,
  Object.keys(ITEM_DEFS).find(key => ITEM_DEFS[key].cookingCategories?.some(category => slot.accepts.includes(category)))]));
const finished = data.recipes.filter(recipe => !recipe.lockedByDefault && !recipe.inventoryCategories?.length);
const usable = finished.map(recipe => ({ recipe, ingredients: fill(recipe) })).filter(entry => Object.values(entry.ingredients).every(Boolean));
const favorite = usable[0];
const reserved = new Set(Object.values(favorite.ingredients));
const spare = usable.find(entry => Object.values(entry.ingredients).every(key => !reserved.has(key)));
assert.ok(favorite && spare, 'the authored recipes give two ingredient-disjoint dishes');
cooking.restore({ favoriteRecipes: [{ recipeId: favorite.recipe.id, ingredients: favorite.ingredients }] });
assert.equal(cooking.favoriteRecipes.length, 1);

const stock = (entry, count) => Object.values(entry.ingredients).reduce((pantry, key) => ({ ...pantry, [key]: (pantry[key] || 0) + count }), {});

// Only favorite ingredients: the spouse leaves them alone.
store = { __pantry: stock(favorite, 3) };
assert.equal(cooking.cookSpare({ ...store.__pantry }), null, 'favorite ingredients are kept aside');
const both = { ...stock(favorite, 3), ...stock(spare, 3) };
const cooked = cooking.cookSpare({ ...both });
assert.ok(cooked, 'spare ingredients are cooked');
assert.ok(cooked.dish.definition.ingredientKeys.every(key => !reserved.has(key)));

// The pantry is reachable from home only, and spending from it keeps grades and counts.
onFarm = false;
assert.equal(meals.pantryStock(), null);
onFarm = true;
store = { __pantry: { ...both } };
const [anyKey] = Object.values(favorite.ingredients);
const [grade] = cooking.storageQualityEntries(meals.pantryStock(), anyKey);
assert.equal(meals.takeFromPantry([{ key: anyKey, stars: grade.stars }]), true);
assert.equal(store.__pantry[anyKey], both[anyKey] - 1);
assert.equal(meals.takeFromPantry([{ key: anyKey, stars: grade.stars === 5 ? 4 : 5 }]), false, 'a grade that is not there spends nothing');

// The spouse asks once per meal, then makes the chosen favorite.
store = { __pantry: { ...both } };
assert.equal(meals.maybeAsk(), true);
assert.match(prompt.text, /favorites for lunch/);
answer(0);
assert.match(prompt.text, /Which one/);
assert.equal(prompt.select.options.length, 1);
answer(0, prompt.select.options[0].value);
assert.equal(meals.maybeAsk(), false, 'not asked twice for one meal');

hour = 12; absolute = 103;
members = [{ id: 'player', chairId: 'c' }]; sitAndBeServed();
assert.equal(meals.snapshot().fed.length, 0, 'sitting does not eat');
meals.chooseFromBowl();
assert.equal(prompt, null, 'nothing to choose without a running buff');
let state = meals.snapshot();
assert.equal(state.dish.source, 'request');
assert.equal(state.request, undefined);
assert.ok(cooking.currentFoodEffects().length, 'the meal buffs the player');

// Dinner with a buff running: both options are listed, leaving it keeps the bowl for leftovers.
members = []; meals.tick();
hour = 18; absolute = 109;
members = [{ id: 'player', chairId: 'c' }]; sitAndBeServed();
assert.equal(prompt, null, 'nothing is asked before Eat');
meals.chooseFromBowl();
assert.equal(prompt.choices.length, 2);
assert.ok(prompt.choices.every(choice => choice.lines.length), 'each option lists its effects');
answer(-1); meals.tick();
assert.equal(prompt, null, 'not asked again unless Eat is used');
assert.equal(meals.leftovers(), null, 'sit down during the meal hour itself');

hour = 20; absolute = 111; members = [];
assert.ok(meals.leftovers());
const before = cooking.currentFoodEffects();
meals.eatLeftovers();
answer(1); // Reset my current buff.
const after = cooking.currentFoodEffects();
assert.equal(JSON.stringify(after.map(effect => [effect.key, effect.stacks])), JSON.stringify(before.map(effect => [effect.key, effect.stacks])));
assert.ok(after.every(effect => effect.remainingHours === 24));
assert.equal(meals.leftovers(), null, 'leftovers are eaten once');

// "Take the new buff" replaces the running one.
assert.equal(cooking.replaceFoodEffects({ mining: 2 }), true);
assert.equal(cooking.currentFoodEffects().map(effect => effect.key).join(), 'mining');
console.log('household meal choices: ok');
