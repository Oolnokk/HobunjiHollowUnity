#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
let now = 1000; // Controlled simulation clock for refresh and exact expiry.
let provider; // Shared HUD callback registered by Alchemy.
const discoveries = []; // Verify automatic status discovery.
global.document = { getElementById: () => null, dispatchEvent: () => {}, addEventListener: () => {} };
global.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options?.detail; } };
global.window = {
  SCRATCHBONES_CONFIG: { game: { combat: { resourceSystem: {} } } },
  SimClock: { now: () => now },
  EffectBuffBar: { registerProvider: (id, fn) => { if (id === 'alchemy') provider = fn; }, refresh: () => {} },
  CompendiumDiscovery: { playerEffect: (entity, id) => discoveries.push({ entity, id }) },
};
require('../docs/js/combat/resource-system.js');
require('../docs/js/alchemy-system.js');
const A = window.AlchemySystem;
const R = window.ResourceSystem;
const player = { health: 20, maxHealth: 100, stamina: 40, maxStamina: 100, footing: 50, maxFooting: 100 };
const other = { ...player };
R.initEntity(player);
R.initEntity(other);
const inventory = {};
A.init({ ITEM_DEFS: {}, inventory, getPlayer: () => player });
const tolerance = entity => R.getTimedDebuffs(entity).find(effect => effect.id === 'potionTolerance');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const speed = A.itemKeyForRecipe('potionOfSpeed', 0);
inventory[speed] = 10;
const base = A.RECIPE_DEFS.potionOfSpeed.magnitude * A.potencyMultiplier(0);
for (let n = 0; n < 7; n++) {
  assert.ok(A.drinkPotion(speed).ok);
  near(A.getMovementSpeedMultiplier(), 1 + base * 0.8 ** n);
  assert.equal(tolerance(player).stacks, n + 1);
  near(tolerance(player).remainingS, 30);
  near(R.timedDebuffModifier(player, 'potionEfficacy'), 0.8 ** (n + 1));
  assert.equal(tolerance(other), undefined);
  if (n < 6) now += 20000; // Every drink restarts all stacks, never extends them.
}
assert.equal(discoveries.filter(entry => entry.id === 'potionTolerance').length, 7);
assert.equal(provider().find(entry => entry.key === 'potionTolerance').kind, 'bane');
assert.equal(provider().find(entry => entry.key === 'potionTolerance').stacks, 7);
const flask = A.itemKeyForRecipe('fireFlask', 0);
inventory[flask] = 1;
assert.equal(A.drinkPotion(flask).ok, false);
assert.equal(A.drinkPotion('missing').ok, false);
assert.equal(inventory[flask], 1);
assert.equal(tolerance(player).stacks, 7);
now += 10000;
const saved = A.serializeActiveEffects();
const record = saved.find(entry => entry.recipeId === 'potionTolerance');
assert.equal(record.stacks, 7);
near(record.remainingS, 20);
A.restoreActiveEffects(saved);
near(tolerance(player).remainingS, 20);
assert.equal(tolerance(player).stacks, 7);
assert.equal(provider().find(entry => entry.key === 'potionTolerance').durationS, 30);
now += 19999;
assert.ok(tolerance(player));
now++;
assert.equal(tolerance(player), undefined);
assert.equal(provider().find(entry => entry.key === 'potionTolerance'), undefined);
assert.equal(A.serializeActiveEffects().find(entry => entry.recipeId === 'potionTolerance'), undefined);
assert.ok(A.drinkPotion(speed).ok);
near(A.getMovementSpeedMultiplier(), 1 + base);
assert.equal(tolerance(player).stacks, 1);
A.restoreActiveEffects([]);
assert.equal(tolerance(player), undefined);
const heal = Object.values(A.RECIPE_DEFS).find(def => def.application === 'restoreHealth' && def.useMode === 'drink');
const healKey = A.itemKeyForRecipe(heal.id, 0);
inventory[healKey] = 2;
player.health = 1;
assert.ok(A.drinkPotion(healKey).ok);
const first = player.health - 1;
player.health = 1;
assert.ok(A.drinkPotion(healKey).ok);
near(player.health - 1, first * 0.8);
assert.equal(tolerance(player).stacks, 2);
console.log('Potion tolerance: multiplicative efficacy, shared refresh, actor isolation, rejection, HUD, discovery and save/restore passed.');
