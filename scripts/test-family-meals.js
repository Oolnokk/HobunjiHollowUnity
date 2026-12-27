'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Sitting down during a meal hour serves one shared dish: players get buffs, family get its potluck score in points.
let hour = 7.4, members = [], buffs = 0, cooked = 0, store = {};
const fed = {}, calendar = { day: 1 };
const table = { id: 't', key: 'tableLong', area: 'interior', col: 2, row: 2, mesh: null };
const chair = { id: 'c', key: 'stool', area: 'interior', col: 2, row: 3, tableId: 't' };
const win = {
  CalendarSystem: { getHour: () => hour },
  RomanceSystem: { getSpouse: () => ({ npcId: 'spouse' }) },
  RomanceFamily: { snapshot: () => ({ children: [{ id: 'kid', phase: 'child' }, { id: 'baby', phase: 'basket' }] }) },
  WorkBudget: { feed: (id, points) => { fed[id] = (fed[id] || 0) + points; } },
  FestivalPotluckContest: { scoreCooked: def => def.festivalContestScore },
  FurnitureTableSystem: { members: () => members, isSeatTaken: () => false, setSeatTarget() {} },
  CookingSystem: {
    favoriteRecipes: [{ recipeId: 'stew' }],
    cookFromStock: (favorite, pantry) => { if (!pantry.root) return null; pantry.root--; cooked++; return { label: 'Stew', stars: 3, effects: { vigor: 2 }, definition: { festivalContestScore: 11.6 } }; },
    canCookFromStock: (favorite, pantry) => pantry.root > 0,
    cookSpare: pantry => { const dish = win.CookingSystem.cookFromStock(null, pantry); return dish && { dish, next: 0 }; },
    canCookSpare: pantry => pantry.root > 0,
    currentFoodEffects: () => [],
    applyFoodEffects: () => { buffs++; return true; },
  },
};
vm.runInContext(fs.readFileSync('docs/js/family-meals.js', 'utf8'), vm.createContext({ window: win, console, Date }), { filename: 'family-meals' });
const meals = win.FamilyMeals;
meals.init({
  calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
  itemDefs: () => ({}), furniture: () => [table, chair], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: key => key === 'stool',
  playerId: () => 'me', placeFixture: () => null,
});
store = { __pantry: { pebble: 5 } };
assert.equal(meals.targetFor({ id: 'kid' }), null, 'nobody sits down to a pantry that cannot make a meal');
store = { __pantry: { root: 5 } };
meals.configure({}); // Drops the short stock cache.

assert.equal(meals.targetFor({ id: 'stranger' }), null);
assert.equal(meals.targetFor({ id: 'kid' }).furnitureId, 'c', 'family head for a chair at the table');
assert.equal(cooked, 0, 'nothing is cooked until somebody sits');
members = [{ id: 'kid', chairId: 'c' }]; meals.tick(); meals.tick();
assert.equal(fed.kid, 12, 'points are the potluck score, once');
assert.equal(buffs, 0, 'family get no food buffs');
members = [{ id: 'player', chairId: 'c' }]; meals.tick(); meals.tick();
assert.equal(buffs, 1, 'a seated player is buffed once');
assert.equal(cooked, 1, 'one dish feeds everyone');
hour = 8.01; meals.onClockHour({ hour: 8 });
assert.equal(fed.spouse, 12, 'family who missed their chair are fed when the hour ends');
assert.equal(fed.kid, 12);
assert.equal(fed.baby, undefined);
assert.equal(buffs, 1, 'players must sit to be served');

hour = 10; members = [{ id: 'player', chairId: 'c' }]; meals.tick();
assert.equal(buffs, 1, 'no service outside meal hours');
assert.equal(meals.targetFor({ id: 'kid' }), null);
console.log('family meals: ok');

// The pot hangs over a hearth: it takes no floor tile once one exists.
{
  const removed = [], placedFixtures = [];
  let hearthList = [], furniture = [{ id: 'old-pot', key: 'mealPot' }];
  meals.init({
    calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
    itemDefs: () => ({}), furniture: () => furniture, furnitureSize: () => ({ fw: 1, fd: 1 }), seatFurniture: () => false,
    playerId: () => 'me', placeFixture: key => { placedFixtures.push(key); return { id: 'new' }; },
    hearths: () => hearthList, removeFixture: id => { removed.push(id); furniture = furniture.filter(item => item.id !== id); },
  });
  assert.equal(meals.ensurePot(), false, 'a house with no hearth keeps its floor pot');
  assert.deepEqual(removed, []);
  hearthList = [{ id: 'h1' }];
  meals.ensurePot();
  assert.deepEqual(removed, ['old-pot']);
  assert.deepEqual(placedFixtures, []);
}
