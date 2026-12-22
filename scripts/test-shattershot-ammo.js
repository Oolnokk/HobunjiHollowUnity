#!/usr/bin/env node
'use strict';
// Runs the real alchemy, timed-debuff and ranged-ammo owners for the Shattershot pouches and the debuff ammos.
const path = require('path');
const assert = require('assert');
const root = path.resolve(__dirname, '..');

global.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
global.document = { getElementById: () => null, querySelector: () => null, dispatchEvent: () => {}, addEventListener: () => {} };
global.addEventListener = () => {};
global.THREE = { Vector3: class {}, Matrix4: class {}, Quaternion: class { setFromAxisAngle() { return this; } }, Raycaster: class {}, MathUtils: { degToRad: d => d * Math.PI / 180 } };
global.window = { InventoryStacks: require('./lib/inventory-stacks'), SCRATCHBONES_CONFIG: { game: { combat: { resourceSystem: {} } } } };
for (const file of ['combat/resource-system.js', 'alchemy-system.js', 'combat/ranged-weapons.js']) require(path.join(root, 'docs/js', file));
const A = window.AlchemySystem, R = window.ResourceSystem, W = window.RangedWeapons;

const inventory = {}, ITEM_DEFS = {}, gear = {};
let roll = 0.5;
const player = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 };
A.init({ ITEM_DEFS, inventory, getPlayer: () => player, random: () => roll,
  clampInventoryStack: key => { if ((inventory[key] || 0) <= 0) delete inventory[key]; },
  showToast: () => {}, saveMemberWorldData: () => {} });
W.init({ getGearInventory: () => gear, saveGearInventory: () => {}, player, hostileObjects: new Set(), debugLog: () => {}, getEquippedRangedKey: () => 'crossbow', toolMasteryLevel: () => 5 });

for (const id of Object.keys(A.AMMO_POUCHES)) assert.ok(!W.isSpecialAmmoUnlocked(id), id + ' starts locked');
assert.ok(W.isSpecialAmmoUnlocked('tar') && W.isSpecialAmmoUnlocked('cracking'), 'Tar and Cracking are free');
assert.ok(!W.setSpecialSlot('crossbow', 2, 'flameShattershot'), 'a locked ammo cannot be slotted');

function brew(recipeId) {
  const keys = A.STANDARD_RECIPE_INGREDIENTS[recipeId];
  keys.forEach(key => { inventory[key] = 1; });
  const draws = A.enumerateRecipes(keys).length > 1 ? [0, roll] : [roll]; // Targeting succeeds first, then the pouch roll.
  return A.brewFrom(keys, { targetRecipeId: recipeId, random: () => draws.shift() });
}
const PAIRS = [['blastingFlask', 'blastShattershot'], ['fireFlask', 'flameShattershot'], ['venomFlask', 'venom'], ['enervatingVenomFlask', 'enervatingVenom'], ['unbalancingVenomFlask', 'unbalancingVenom']];
for (const [recipeId, ammoId] of PAIRS) {
  const pouch = A.AMMO_POUCHES[ammoId];
  roll = 0.5;
  assert.strictEqual(brew(recipeId).itemKey, A.itemKeyForRecipe(recipeId, 0), 'an ordinary roll brews the flask');
  roll = 0.05; // Above Tri-Venom's share, inside both single-pouch chances.
  assert.strictEqual(brew(recipeId).itemKey, pouch.itemKey, 'a low roll yields the pouch instead');
  assert.strictEqual(ITEM_DEFS[pouch.itemKey].label, pouch.label);
  assert.notStrictEqual(brew(recipeId).itemKey, pouch.itemKey, 'no second pouch while one is carried');
  assert.ok(A.openAmmoPouch(pouch.itemKey).ok);
  assert.ok(W.isSpecialAmmoUnlocked(ammoId) && !inventory[pouch.itemKey]);
  assert.notStrictEqual(brew(recipeId).itemKey, pouch.itemKey, 'no pouch once unlocked');
  assert.ok(W.setSpecialSlot('crossbow', 2, ammoId));
}
roll = 0.01;
assert.strictEqual(brew('venomFlask').itemKey, A.AMMO_POUCHES.triVenom.itemKey, 'the rarest roll yields Tri-Venom');
assert.strictEqual(A.pickAmmoPouch(['venom']), null, 'loot never offers an unlocked ammo');
const found = A.pickAmmoPouch(['shrapnel', 'concussive'], () => 0);
assert.strictEqual(found, A.AMMO_POUCHES.shrapnel.itemKey);

const dosed = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 };
R.initEntity(dosed);
W.applySpecialAmmoDebuff(dosed, 'triVenom', 1);
for (const id of ['poisonedHealth', 'poisonedStamina', 'poisonedFooting']) assert.strictEqual(R.getAffliction(dosed, id), 8, id);
W.applySpecialAmmoDebuff(dosed, 'venom', 1, 1 / 6);
assert.strictEqual(R.getAffliction(dosed, 'poisonedHealth'), 12, 'a volley pellet carries its share of the dose');

const target = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 };
R.initEntity(target);
R.applyTimedDebuff(target, 'brittle', 5, { stacks: 8 });
const before = R.timedDebuffModifier(target, 'footingDamageTaken');
W.applySpecialAmmoDebuff(target, 'cracking');
W.applySpecialAmmoDebuff(target, 'tar');
W.applySticky(target);
assert.ok(Math.abs(R.timedDebuffModifier(target, 'footingDamageTaken') - before * 1.25) < 1e-9, 'Cracked multiplies with Brittle');
assert.strictEqual(R.timedDebuffModifier(target, 'knockbackTaken'), 1.2);
assert.strictEqual(R.timedDebuffModifier(target, 'moveSpeed'), 0.65);
assert.strictEqual(W.movementSpeedMultiplier(target), 0.2, 'Sticky stays its own multiplier beside Tarred');
// Old saves lose the formerly free ammo exactly once; a later find sticks.
for (const key of Object.keys(gear)) delete gear[key];
Object.assign(gear, { unlockedSpecialAmmo: ['shrapnel', 'concussive', 'venom'], rangedAmmoLoadouts: { crossbow: { specialSlots: { 2: 'shrapnel', 4: 'concussive' }, activeAmmo: 'concussive' } } });
assert.ok(!W.isSpecialAmmoUnlocked('shrapnel') && !W.isSpecialAmmoUnlocked('concussive'));
assert.ok(W.isSpecialAmmoUnlocked('venom'), 'other unlocks are kept');
assert.deepStrictEqual(gear.rangedAmmoLoadouts.crossbow, { specialSlots: { 2: 'tar', 4: 'cracking' }, activeAmmo: 'basic' });
assert.ok(W.unlockSpecialAmmo('shrapnel'));
assert.ok(W.isSpecialAmmoUnlocked('shrapnel'), 'a found pouch is not stripped again');
console.log('shattershot ammo tests passed');
