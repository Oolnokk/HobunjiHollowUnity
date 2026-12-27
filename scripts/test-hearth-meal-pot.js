'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// The meal pot hangs on the first hearth by itself; moving it needs a second hearth.
const window = {};
vm.runInNewContext(fs.readFileSync('docs/js/hearth-meal-pot.js', 'utf8'), { window });
let saved = '', hearths = [{ id: 'a' }];
window.HearthMealPot.init({ hearths: () => hearths, savedId: () => saved, saveId: id => { saved = id; } });
const base = { getButtons: () => [{ action: 'obj_cook' }], onAction: action => ({ ok: true, message: action }) };
let opened = 0;
const on = (id, active = true) => window.HearthMealPot.interactable(id, base, { active, openMeals: () => opened++ });
const actions = id => on(id).getButtons().map(button => button.action).join();

assert.equal(window.HearthMealPot.current().id, 'a');
assert.equal(actions('a'), 'obj_cook,obj_meal');
on('a').onAction('obj_meal');
assert.equal(opened, 1);
assert.equal(on('a', false).getButtons().length, 1, 'no pot before marriage');
let ate = 0;
const withLeftovers = window.HearthMealPot.interactable('a', base, { active: true, openMeals() {}, extras: () => [{ button: { action: 'obj_leftovers' }, run: () => ++ate }] });
assert.equal(withLeftovers.getButtons().map(button => button.action).join(), 'obj_cook,obj_meal,obj_leftovers');
withLeftovers.onAction('obj_leftovers');
assert.equal(ate, 1);
hearths = [{ id: 'a' }, { id: 'b' }];
assert.equal(actions('b'), 'obj_cook,obj_pot_here');
on('b').onAction('obj_pot_here');
assert.equal(saved, 'b');
assert.equal(actions('b'), 'obj_cook,obj_meal');
assert.equal(actions('a'), 'obj_cook,obj_pot_here');
hearths = [{ id: 'a' }];
assert.equal(window.HearthMealPot.current().id, 'a', 'a removed hearth hands the pot to another');
assert.equal(saved, 'b', 'without forgetting the choice while furniture is still restoring');
console.log('hearth meal pot: ok');
