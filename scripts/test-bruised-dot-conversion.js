'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { console, performance: { now: () => 0 }, CustomEvent: class {}, dispatchEvent() {}, GameRandom: { random: () => 1 } };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['docs/js/combat/resource-system.js', 'docs/js/combat/combat-corroded-health.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
const rs = ctx.ResourceSystem;
function actor(bruise, extra = {}) {
  const e = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, afflictions: {} };
  rs.initEntity(e);
  rs.addAffliction(e, 'bruisedHealth', bruise);
  for (const [id, amount] of Object.entries(extra)) rs.addAffliction(e, id, amount);
  return e;
}
const get = (e, id) => rs.getAffliction(e, id);
let e = actor(40);
assert.equal(rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 10 } }), 45);
assert.equal(get(e, 'bruisedHealth'), 15);
assert.equal(get(e, 'bleedingHealth'), 30);
for (const fixedAfflictionBuildup of [{ bleedingHealth: 10, burningHealth: 20 }, { burningHealth: 20, bleedingHealth: 10 }]) {
  e = actor(30);
  rs.applyDamage(e, 15, { consumeHealthVulnerability: true, fixedAfflictionBuildup });
  assert.equal(get(e, 'bleedingHealth'), 20);
  assert.equal(get(e, 'burningHealth'), 40);
  assert.equal(get(e, 'bruisedHealth'), 0);
}
e = actor(40);
rs.applyDamage(e, 15, { heavy: true, attackPower: 10, afflictionBonuses: { bleedingHealth: 1, bruisedHealth: 2 }, fixedAfflictionBuildup: { burningHealth: 20 } });
assert.equal(get(e, 'bleedingHealth'), 26.6);
assert.equal(get(e, 'burningHealth'), 53.4);
assert.equal(get(e, 'bruisedHealth'), 20, 'Fresh Bruising is never spent');
e = actor(30, { bleedingHealth: 95 });
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 10, burningHealth: 20 } });
assert.equal(get(e, 'bleedingHealth'), 100);
assert.equal(get(e, 'burningHealth'), 50);
assert.equal(get(e, 'bruisedHealth'), 0);
e = actor(40);
rs.applyDamage(e, 15, { fixedAfflictionBuildup: { bleedingHealth: 10 } });
assert.equal(get(e, 'bleedingHealth'), 10);
assert.equal(get(e, 'bruisedHealth'), 40);
e = actor(10);
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bruisedHealth: 30, bleedingHealth: 10 } });
assert.equal(get(e, 'bruisedHealth'), 30);
assert.equal(get(e, 'bleedingHealth'), 10);
e = actor(40, { corrodedHealth: 30 });
assert.equal(rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { congealedHealth: 5, woundedStamina: 10 } }), 75);
assert.equal(get(e, 'bruisedHealth'), 25);
assert.equal(get(e, 'corrodedHealth'), 15);
assert.equal(get(e, 'congealedHealth'), 5);
e = actor(40, { kindlingHealth: 30 });
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { burningHealth: 10 } });
assert.equal(get(e, 'burningHealth'), 60, 'Old Kindling does not count as fresh DoT');
assert.equal(get(e, 'bruisedHealth'), 15);
e = actor(40);
ctx.Combat = { deps: { player: e } };
ctx.AlchemySystem = { getIncomingDamageAfflictionMultiplier: () => .5 };
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 20 } });
assert.equal(get(e, 'bleedingHealth'), 30, 'Resistance applies once; conversion is two-for-one');
assert.equal(get(e, 'bruisedHealth'), 15);
delete ctx.Combat;
delete ctx.AlchemySystem;
e = actor(40);
ctx.RomanceFamily = { isProtectedFamilyChild: () => true };
assert.equal(rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 10 } }), 0);
assert.equal(get(e, 'bruisedHealth'), 40);
assert.equal(get(e, 'bleedingHealth'), 0);
delete ctx.RomanceFamily;

// Additional boundary cases use the actual production transaction.
e = actor(30, { bleedingHealth: 100, burningHealth: 100 });
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 10, burningHealth: 10 } });
assert.equal(get(e, 'bruisedHealth'), 15, 'No capacity means no Bruising is spent on DoTs');

e = actor(15.1);
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { burningHealth: 1, bleedingHealth: 1 } });
assert.equal(get(e, 'bruisedHealth'), 0);
assert.equal(get(e, 'bleedingHealth'), 1.2, 'A tied tenth has a deterministic recipient');
assert.equal(get(e, 'burningHealth'), 1);

e = actor(40);
ctx.GameRandom.random = () => 0;
rs.applyDamage(e, 15, { heavy: true, attackPower: 10, afflictionBonuses: { kindlingHealth: 1 }, fixedAfflictionBuildup: { kindlingHealth: 5 } });
assert.equal(get(e, 'kindlingHealth'), 0);
assert.equal(get(e, 'burningHealth'), 45, 'Both new Kindling applications follow their ignition into Burning');
assert.equal(get(e, 'bruisedHealth'), 10);
ctx.GameRandom.random = () => 1;

e = actor(40);
e.health = 10;
rs.applyDamage(e, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 10 } });
assert.equal(e.health, 0);
assert.equal(get(e, 'bruisedHealth'), 25, 'DoT conversion is not spent on a dead target');

// Test conservation and caps on the real allocator using deterministic cases.
for (let i = 1; i <= 400; i++) {
  const ids = ['bleedingHealth', 'burningHealth', 'kindlingHealth'];
  e = actor((i % 99 + 1) / 10);
  const weights = ids.map((_, j) => (i * (j + 3) % 101 + 1) / 10);
  const spaces = ids.map((_, j) => (i * (j + 7) % 83) / 10);
  const old = get(e, 'bruisedHealth');
  for (let j = 0; j < ids.length; j++) e.afflictions[ids[j]] = 100 - spaces[j];
  const before = ids.map(id => get(e, id));
  const expected = Math.round(Math.min(old, weights.reduce((sum, w, j) => sum + Math.min(w, Math.floor(spaces[j] * 5 + 1e-7) / 10), 0)) * 10) / 10;
  const converted = rs.convertBruisedDotBuildup(e, old, new Map(ids.map((id, j) => [id, weights[j]])), {});
  assert.equal(converted, expected * 2, 'Spend exactly the available budget and capacity');
  assert.equal(Math.round((old - get(e, 'bruisedHealth')) * 10) / 10, expected, 'Conserve Bruising');
  assert.equal(Math.round(ids.reduce((sum, id, j) => sum + get(e, id) - before[j], 0) * 10) / 10, converted, 'Conserve DoT buildup');
  for (let j = 0; j < ids.length; j++) {
    assert(get(e, ids[j]) <= 100);
    assert(Math.round((get(e, ids[j]) - before[j]) * 10) / 10 <= Math.round(weights[j] * 20) / 10);
  }
}

// Install the real alcohol adapter before the power-hit wrapper, matching
// the gameplay loader order. Its own direct-damage-to-Bleeding conversion
// must not be counted as an authored DoT from the incoming attack.
const live = { console, performance: { now: () => 0 }, CustomEvent: class {}, dispatchEvent() {}, GameRandom: { random: () => 1 } };
live.window = live;
vm.createContext(live);
vm.runInContext(fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'), live);
const core = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const adapterStart = core.lastIndexOf('(() => {', core.indexOf('RS.applyDamage = function drunkenAwareApplyDamage'));
assert(adapterStart >= 0, 'Real alcohol adapter must be discoverable');
vm.runInContext(core.slice(adapterStart), live);
vm.runInContext(fs.readFileSync('docs/js/combat/combat-corroded-health.js', 'utf8'), live);
const liveRS = live.ResourceSystem;
const drunk = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100, afflictions: {} };
liveRS.initEntity(drunk);
liveRS.addAffliction(drunk, 'bruisedHealth', 40);
liveRS.addAffliction(drunk, 'drunkenHealth', 10);
assert.equal(liveRS.applyDamage(drunk, 15, { heavy: true, fixedAfflictionBuildup: { bleedingHealth: 5, burningHealth: 10 } }), 35);
assert.equal(liveRS.getAffliction(drunk, 'bleedingHealth'), 25);
assert.equal(liveRS.getAffliction(drunk, 'burningHealth'), 30);
assert.equal(liveRS.getAffliction(drunk, 'bruisedHealth'), 10);

console.log('Bruised Health proportional DoT conversion tests passed');
