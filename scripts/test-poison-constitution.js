'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { console, performance: { now: () => 0 }, CustomEvent: class {}, dispatchEvent() {} };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['docs/js/combat/resource-system.js', 'docs/js/combat/combat-corroded-health.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
const rs = ctx.ResourceSystem;
const actor = () => rs.initEntity({ health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, lastAttackReceivedAt: 0, lastAttackAttemptAt: 0 });
const get = (e,id) => rs.getAffliction(e,id);
rs.AFFLICTIONS.testFooting = { resource: 'footing', family: 'control', recovers: true, extend: 'currentBack' }; // Test generic Footing buildup independently of late adapters.
for (const [poison, harm] of [['poisonedHealth','bleedingHealth'], ['poisonedStamina','woundedStamina'], ['poisonedFooting','testFooting']]) {
  const e = actor(), control = actor();
  rs.addAffliction(control, harm, 10);
  rs.addAffliction(control, harm, 10);
  rs.addAffliction(e, poison, 10);
  assert.equal(rs.addAffliction(e, harm, 10), 30);
  assert(get(e, harm) > get(control, harm), 'setup plus exploitation beats two normal applications');
  assert.equal(get(e, poison), 5, 'per-hit bonus cap leaves unused poison for later');
  const cap = actor();
  rs.addAffliction(cap, harm, 95);
  rs.addAffliction(cap, poison, 20);
  assert.equal(rs.addAffliction(cap, harm, 3), 5);
  assert.equal(get(cap, poison), 19.5);
  assert.equal(rs.addAffliction(cap, harm, 10), 0);
  assert.equal(get(cap, poison), 19.5);
  const idle = actor();
  rs.addAffliction(idle, poison, 20);
  rs.addAffliction(idle, poison, 10);
  assert.equal(get(idle, poison), 30, 'poison does not amplify itself');
  rs.tick(idle, 1, { healthRegenPerSec: 0 });
  assert.equal(idle.health, 100, 'poison is not a DoT');
  assert(get(idle, poison) < 30, 'poison recovers naturally');
  assert(rs.afflictionIdsByTag('toxin').includes(poison));
}
// Real authored ratios: animal poison 0.28, base mastery 0.42, strong congeal 1.00.
for (const amount of [2.8, 4.2]) {
  const combo = actor(), plain = actor();
  rs.addAffliction(combo, 'poisonedHealth', amount);
  rs.addAffliction(combo, 'congealedHealth', 10);
  rs.addAffliction(plain, 'congealedHealth', 10);
  rs.addAffliction(plain, 'congealedHealth', 10);
  assert(get(combo, 'congealedHealth') > get(plain, 'congealedHealth'), 'authored poison ratio beats repeating even a strong affliction');
}
const e = actor();
rs.addAffliction(e, 'poisonedHealth', 30);
rs.addAffliction(e, 'poisonedStamina', 20);
rs.addAffliction(e, 'resoluteHealth', 10);
rs.addAffliction(e, 'woundedStamina', 5);
assert.equal(get(e, 'resoluteHealth'), 10);
assert.equal(get(e, 'poisonedHealth'), 30);
assert.equal(get(e, 'poisonedStamina'), 17.5);
rs.applyDamage(e, 5);
assert.equal(get(e, 'poisonedHealth'), 30, 'direct damage does not consume poison');
rs.addAffliction(e, 'bleedingHealth', 5);
assert.equal(get(e, 'bleedingHealth'), 15);
assert.equal(get(e, 'poisonedHealth'), 27.5);
for (const id of ['bruisedHealth','corrodedHealth']) {
  const target = actor();
  rs.addAffliction(target, id, 10);
  assert.equal(rs.applyDamage(target, 10, { heavy: true }), 30);
  assert.equal(get(target, id), 0);
}
console.log('Poison constitution and vulnerability payoff tests passed');
