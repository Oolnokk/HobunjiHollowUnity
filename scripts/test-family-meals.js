'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Sitting down during a meal hour serves one shared dish: players get buffs, family get its potluck score in points.
let hour = 7.4, members = [], buffs = 0, cooked = 0, store = {};
const fed = {}, calendar = { day: 1 };
class Vector3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } copy(v) { return Object.assign(this, { x: v.x, y: v.y, z: v.z }); } }
const table = { id: 't', key: 'tableLong', area: 'interior', col: 2, row: 2, mesh: { position: new Vector3(3, 0, 2.5) } };
const chair = { id: 'c', key: 'stool', area: 'interior', col: 2, row: 3, tableId: 't', mesh: { position: new Vector3(2.5, 0, 3.5), rotation: { y: Math.PI } } };
const floorPot = { id: 'p', key: 'mealPot', area: 'interior', mesh: { position: new Vector3(8.5, 0, 3.5) } };
const spouseWalker = { area: 'interior', root: { position: new Vector3(0, 0, 0) } };
const onTable = [];
const win = {
  THREE: { Box3: class { setFromObject() { return { max: { y: 1 } }; } } },
  AuthoredFurniture: { load: () => ({ then: done => done({}) }), buildGroup: () => ({ position: new Vector3(), scale: { setScalar() {} } }) },
  NpcPathfinding: { isNpcTileWalkable: (area, c, r) => !(r === 2 && c >= 1 && c <= 4) && !(c === 8 && r === 3) },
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
  itemDefs: () => ({}), furniture: () => [table, chair, floorPot], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: key => key === 'stool',
  playerId: () => 'me', placeFixture: () => null, walker: () => spouseWalker,
  sceneFor: () => ({ add: bowl => { bowl.parent = { remove: gone => onTable.splice(onTable.indexOf(gone), 1) }; onTable.push(bowl); } }),
});
// Walks the spouse through one delivery: the pot, then the marked place.
function deliver() {
  const before = onTable.length;
  for (const leg of ['pot', 'table']) {
    const target = meals.targetFor({ id: 'spouse' });
    assert.equal(target.stationId, 'family_meal_serve_' + leg);
    meals.tick(); meals.tick();
    assert.equal(onTable.length, before, 'no bowl while the spouse is still walking');
    spouseWalker.root.position = new Vector3(target.c + 0.5, 0, target.r + 0.5);
    meals.tick(); meals.tick();
  }
  assert.equal(onTable.length, before + 1, 'the bowl appears once the spouse reaches the place');
}
store = { __pantry: { pebble: 5 } };
assert.equal(meals.targetFor({ id: 'kid' }), null, 'nobody sits down to a pantry that cannot make a meal');
store = { __pantry: { root: 5 } };
meals.configure({}); // Drops the short stock cache.

assert.equal(meals.targetFor({ id: 'stranger' }), null);
assert.equal(meals.targetFor({ id: 'kid' }).furnitureId, 'c', 'family head for a chair at the table');
assert.equal(cooked, 0, 'nothing is cooked until somebody sits');
members = [{ id: 'kid', chairId: 'c' }]; meals.tick();
assert.equal(fed.kid, undefined, 'sitting down alone serves nothing');
assert.equal(onTable.length, 0);
const spot = meals.snapshot().debug.orders[0].spot;
chair.mesh.position.x = 4.5; meals.tick();
assert.deepEqual(meals.snapshot().debug.orders[0].spot, spot, 'the place is chosen once, on sitting down');
chair.mesh.position.x = 2.5;
deliver();
assert.equal(onTable[0].position.x, spot.x);
assert.equal(fed.kid, 12, 'points are the potluck score, once');
assert.equal(buffs, 0, 'family get no food buffs');
members = [{ id: 'player', chairId: 'c' }]; meals.tick();
assert.equal(buffs, 0, 'the player waits for their bowl');
deliver(); meals.tick();
assert.equal(buffs, 0, 'a delivered bowl waits to be eaten');
meals.chooseFromBowl(); meals.chooseFromBowl();
assert.equal(buffs, 1, 'a seated player is buffed once');
assert.equal(cooked, 1, 'one dish feeds everyone');
hour = 8.01; meals.onClockHour({ hour: 8 });
assert.equal(fed.spouse, 12, 'family who missed their chair are fed when the hour ends');
assert.equal(fed.kid, 12);
assert.equal(fed.baby, undefined);
assert.equal(buffs, 1, 'players must sit to be served');
meals.tick();
assert.equal(onTable.length, 2, 'even already served players get the thirty-minute eating window');
hour = 8.499; meals.tick();
assert.equal(onTable.length, 2, 'table survives until the last minute of the extension');
hour = 8.5; meals.tick();
assert.equal(onTable.length, 0, 'the table is cleared exactly after the grace period');

// A player who sits at the end of the hour still gets the bowl the spouse is bringing.
calendar.day = 2; hour = 7.9; members = [{ id: 'player', chairId: 'c' }]; meals.configure({}); meals.tick();
spouseWalker.root.position = new Vector3(0, 0, 0);
hour = 8.01; meals.onClockHour({ hour: 8 });
assert.equal(meals.snapshot().debug.waitingForPlayers, true);
hour = 9.2; meals.onClockHour({ hour: 9 }); meals.tick();
assert.equal(meals.snapshot().debug.waitingForPlayers, true, 'no one-hour hard cutoff while a bowl is still coming');
deliver(); meals.chooseFromBowl();
assert.equal(meals.snapshot().debug.graceUntil, 9.7, 'the extension starts on actual delivery');
hour = 9.69; meals.tick();
assert.ok(meals.snapshot().debug.bowls.includes('player'));
assert.equal(meals.targetFor({id:'kid'}).activity, 'eating with the family', 'family meal schedule persists throughout grace');
hour = 9.7; meals.tick();
assert.equal(onTable.length, 0);
assert.equal(buffs, 2);

hour = 10; members = [{ id: 'player', chairId: 'c' }]; meals.tick();
assert.equal(buffs, 2, 'no service outside meal hours');
assert.equal(meals.targetFor({ id: 'kid' }), null);
// Seated, aiming at one's own uneaten bowl brings the question back.
{
  let asked = 0, aimX = 0, aimDirection = { x: 0, y: -1, z: 0 }, playerArea = 'interior';
  win.CookingSystem.currentFoodEffects = () => [{ key: 'vigor', stacks: 1, remainingHours: 3 }];
  win.MealPrompt = { isOpen: () => false, open: spec => { asked++; spec.onCancel?.(); return true; } };
  meals.init({
    calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
    itemDefs: () => ({}), furniture: () => [table, chair, floorPot], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: key => key === 'stool',
    playerId: () => 'me', walker: () => spouseWalker, getCurrentArea: () => playerArea, seatedAim: () => ({ pointer: false, ray: { origin: { x: aimX, y: 3, z: onTable[0].position.z }, direction: aimDirection } }),
    sceneFor: () => ({ add: bowl => { bowl.parent = { remove: gone => onTable.splice(onTable.indexOf(gone), 1) }; onTable.push(bowl); } }),
  });
  calendar.day = 3; hour = 7.2; store.__pantry = { root: 5 }; meals.configure({}); members = [{ id: 'player', chairId: 'c' }];
  meals.tick(); deliver(); meals.tick(); meals.tick();
  assert.equal(asked, 0, 'nothing is asked until the player eats');
  hour = 8.01; meals.onClockHour({ hour: 8 }); meals.tick();
  assert.equal(onTable.length > 0, true, 'an uneaten bowl stays for the thirty-minute grace period');
  aimX = 99;
  assert.equal(meals.bowlButton(), null, 'aiming elsewhere offers nothing');
  assert.equal(meals.chooseFromBowl(), false, 'a stale Eat press cannot bypass the live ray');
  aimX = onTable[0].position.x;
  aimDirection = { x: 0, y: 1, z: 0 };
  assert.equal(meals.bowlButton(), null, 'the reticle must point down to the actual bowl, not merely share its horizontal bearing');
  aimDirection = { x: 0, y: -1, z: 0 };
  assert.equal(meals.bowlButton().action, 'obj_meal_choice');
  playerArea = 'map_i_inn';
  assert.equal(meals.hasUneatenBowl(), false, 'no neutral meal sight in a different room');
  assert.equal(meals.bowlButton(), null, 'identical ray coordinates in another area cannot target the bowl');
  assert.equal(meals.chooseFromBowl(), false);
  playerArea = 'interior';
  meals.chooseFromBowl(); meals.chooseFromBowl();
  assert.equal(asked, 2, 'leaving it lets the player use Eat again');
  win.CookingSystem.currentFoodEffects = () => [];
  meals.chooseFromBowl();
  assert.equal(meals.bowlButton(), null, 'an eaten bowl offers nothing');
  win.MealPrompt = undefined;
}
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

// A newborn is set in its own chair before anyone is served, gets the last bowl and no work points.
{
  const chairs = [chair, { ...chair, id: 'c2', col: 3 }];
  const baby = { id: 'baby', carryBy: null }, babyWalker = { area: 'interior', root: { position: new Vector3(6.5, 0, 6.5) } };
  let carried = 0;
  win.RomanceFamily.careContext = () => ({ family: { children: [baby] }, phaseOf: () => 'basket', walkerFor: () => babyWalker, basketObject: () => ({ col: 7, row: 7 }), persist() {} });
  win.FamilyBabyBurdens = { spouseCarry: child => { child.carryBy = 'spouse'; carried++; return true; },
    returnToBasket: child => { child.carryBy = null; babyWalker.root.position = new Vector3(7.5, 0, 7.5); } }; // Like the real one: always the basket.
  members = []; onTable.length = 0; hour = 10; meals.tick();
  meals.init({
    calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
    itemDefs: () => ({}), furniture: () => [table, ...chairs, floorPot], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: key => key === 'stool',
    playerId: () => 'me', walker: () => spouseWalker,
    sceneFor: () => ({ add: bowl => { bowl.parent = { remove: gone => onTable.splice(onTable.indexOf(gone), 1) }; onTable.push(bowl); } }),
  });
  const arrive = () => { const at = meals.targetFor({ id: 'spouse' }); spouseWalker.root.position = new Vector3(at.c + 0.5, 0, at.r + 0.5); meals.tick(); return at; };
  calendar.day = 9; hour = 12.2; store = { __pantry: { root: 5 } }; meals.configure({}); delete fed.baby;
  meals.tick();
  assert.equal(meals.targetFor({ id: 'spouse' }).stationId, 'family_meal_baby_fetch', 'the spouse goes for the baby first');
  assert.equal(meals.tableCareFor('baby'), true);
  arrive(); assert.ok(carried > 0);
  assert.equal(arrive().stationId, 'family_meal_baby_carry');
  assert.ok(meals.babyTarget('baby').furnitureId, 'the baby sits in a chair');
  assert.equal(Math.floor(babyWalker.root.position.x), meals.babyTarget('baby').c);
  members = [{ id: 'kid', chairId: 'c' }]; meals.tick();
  for (let i = 0; i < 12 && onTable.length < 2; i++) { if (meals.targetFor({ id: 'spouse' })?.stationId?.startsWith('family_meal_serve')) arrive(); meals.tick(); }
  assert.equal(onTable.length, 2, 'the baby is brought a bowl too');
  assert.equal(fed.baby, undefined, 'and earns no work points for it');
  hour = 13.1; meals.onClockHour({ hour: 13 });
  assert.equal(meals.babyTarget('baby'), null);
  assert.equal(Math.floor(babyWalker.root.position.x), 7, 'back to the basket after the meal');
}
console.log('family meals, newborn at the table: ok');

// Sleep/Wait: a skipped meal is cooked and served as its hour starts, and waits in the pot for the player.
{
  delete win.RomanceFamily.careContext;
  meals.init({ calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
    itemDefs: () => ({}), furniture: () => [table, chair, floorPot], furnitureSize: () => ({ fw: 4, fd: 1 }), seatFurniture: key => key === 'stool', playerId: () => 'me' });
  calendar.day = 20; hour = 7; store = { __pantry: { root: 5 } }; for (const id of Object.keys(fed)) delete fed[id];
  meals.onClockHour({ hour: 7, source: 'natural' });
  assert.equal(fed.kid, undefined, 'watched meals wait for the family to sit');
  meals.onClockHour({ hour: 7, source: 'sleep' });
  assert.deepEqual([fed.spouse, fed.kid, fed.baby], [12, 12, undefined]);
  hour = 8; meals.onClockHour({ hour: 8, source: 'sleep' });
  assert.equal(fed.kid, 12, 'fed once per meal');
  assert.equal(meals.leftovers().dish.label, 'Stew', 'the pot holds what the player slept through');
  hour = 12; meals.onClockHour({ hour: 12, source: 'wait' });
  assert.equal(fed.kid, 24);
  assert.equal(store.__pantry.root, 3, 'each skipped meal is cooked from the pantry');
}
console.log('family meals during skipped hours: ok');


// Multiple admitted players: the late window begins after the last bowl arrives,
// and someone sitting after nominal close cannot add another order.
{
  hour = 10; meals.tick();
  const guest = {}, lateGuest = {};
  win.ActorRegistry = {isPlayer: actor => actor === guest || actor === lateGuest};
  const secondChair = {...chair, id:'c2', mesh:{position:new Vector3(3.5,0,3.5), rotation:{y:Math.PI}}};
  const thirdChair = {...chair, id:'c3', mesh:{position:new Vector3(4.5,0,3.5), rotation:{y:Math.PI}}};
  meals.init({
    calendar, loadStore: () => store, saveStore: next => { store = next; return true; }, saveNow() {}, showToast() {},
    itemDefs: () => ({}), furniture: () => [table, chair, secondChair, thirdChair, floorPot],
    furnitureSize: () => ({fw:4,fd:1}), seatFurniture: key => key === 'stool', playerId: () => 'me', walker: () => spouseWalker,
    sceneFor: () => ({add: bowl => { bowl.parent = {remove: gone => onTable.splice(onTable.indexOf(gone),1)}; onTable.push(bowl); }}),
  });
  calendar.day = 21; hour = 7.999; store = {__pantry:{root:5}}; meals.configure({});
  members = [{id:'player',chairId:'c'}, {id:'guest', actor:guest, chairId:'c2'}];
  meals.onPlayerSeated(); // The event, not the following scheduler tick, records a last-second arrival.
  assert.deepEqual(Array.from(meals.snapshot().debug.admittedPlayers), ['player','guest']);
  members = [{id:'lateGuest',actor:lateGuest,chairId:'c3'}]; // Both timely diners stand; their orders survive.
  hour = 8; meals.onClockHour({hour:8, source:'natural'});
  spouseWalker.root.position = new Vector3();
  deliver();
  assert.equal(meals.snapshot().debug.waitingForPlayers, true, 'one of two deliveries does not start the grace timer');
  hour = 8.8; deliver();
  assert.equal(meals.snapshot().debug.graceUntil, 9.3);
  assert.ok(meals.snapshot().debug.bowls.includes('player'));
  assert.ok(meals.snapshot().debug.bowls.includes('guest'));
  assert.ok(!meals.snapshot().debug.bowls.includes('lateGuest'));
  assert.equal(fed.guest, undefined, 'a registered player never receives NPC work points');
  assert.equal(meals.snapshot().debug.orders.length, 0, 'late arrival cannot join the meal');
  hour = 9.299; meals.tick(); assert.ok(meals.snapshot().debug.bowls.includes('guest'));
  hour = 9.3; meals.tick(); assert.equal(onTable.length,0);
  assert.equal(meals.snapshot().debug.waitingForPlayers,false);
}
console.log('family meals, multiple timely players and closed admission: ok');

// The advertised window opens for players already seated, including those who
// stand before the next 500 ms service tick; temporary lack of stock isn't a missed seat.
{
  hour = 10; meals.tick();
  calendar.day = 22; hour = 7; store = {__pantry:{pebble:5}}; meals.configure({});
  members = [{id:'player', chairId:'c'}];
  meals.onClockHour({hour:7, source:'natural'});
  assert.deepEqual(Array.from(meals.snapshot().debug.admittedPlayers), ['player'], 'capture a player already seated at the opening boundary');
  assert.equal(meals.targetFor({id:'spouse'}), null, 'the spouse does not walk to an empty pot');
  members = []; // Leave the chair before the first service tick.
  hour = 7.8; store.__pantry = {root:5}; meals.configure({});
  meals.tick(); spouseWalker.root.position = new Vector3();
  hour = 8; meals.onClockHour({hour:8, source:'natural'});
  assert.equal(meals.snapshot().debug.waitingForPlayers, true, 'restocked food still serves the player who sat earlier');
  deliver();
  assert.ok(meals.snapshot().debug.bowls.includes('player'));
  assert.equal(meals.snapshot().debug.graceUntil, 8.5);
  hour = 8.5; meals.tick();
  calendar.day = 23; hour = 7; store = {__pantry:{pebble:5}}; meals.configure({});
  members = [{id:'player',chairId:'c'}];
  meals.onClockHour({hour:7,source:'natural'});
  hour = 8; meals.onClockHour({hour:8,source:'natural'});
  assert.equal(meals.snapshot().debug.waitingForPlayers, false, 'a meal with no food at all does not hold the household indefinitely');
  assert.equal(meals.targetFor({id:'spouse'}), null);
}
console.log('family meals, opening-boundary admission and restocked food: ok');
