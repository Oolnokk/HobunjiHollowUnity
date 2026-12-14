#!/usr/bin/env node
'use strict';

// Regression: resource HUD silhouettes are tied to fourfold slower brittles
// and 25%-longer-lived starves. DoT conversion speeds must remain unchanged.
// Run: node scripts/test-affliction-recovery-balance.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx = {
  console, performance: { now: () => 0 },
  CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
  dispatchEvent: () => {},
  GameRandom: { random: () => 1 },
};
ctx.window = ctx;
vm.createContext(ctx);
for (const filename of [
  'docs/js/combat/resource-system.js',
  'docs/js/combat/combat-corroded-health.js',
]) vm.runInContext(fs.readFileSync(filename, 'utf8'), ctx, { filename });

const rs = ctx.ResourceSystem;
assert(rs, 'real ResourceSystem is installed');
const approx = (actual, expected, tolerance = .13) =>
  assert(Math.abs(actual - expected) <= tolerance,
    'expected ' + expected + '±' + tolerance + ', got ' + actual);
function actor() {
  const entity = {
    health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
    footing: 100, maxFooting: 100, afflictions: {},
    lastAttackAttemptAt: 0, lastAttackReceivedAt: 0,
  };
  rs.initEntity(entity);
  return entity;
}
function recoverOver(id, seconds, framesPerSecond = 60) {
  const entity = actor();
  rs.addAffliction(entity, id, 40);
  const initial = rs.getAffliction(entity, id);
  for (let i = 0; i < seconds * framesPerSecond; i++) rs.tick(entity, 1 / framesPerSecond);
  return { recovered: initial - rs.getAffliction(entity, id), entity };
}

for (const id of [
  'bruisedHealth', 'corrodedHealth', 'woundedStamina', 'infectedStamina',
  'frostbittenStamina', 'shatteredStamina', 'scentMarkedHealth', 'drunkenHealth', 'windblownStamina',
]) assert.equal(rs.getAfflictionNaturalRecoveryScale(id), .25, id + ' recovers at quarter speed');
for (const id of [
  'congealedHealth', 'woundedHealth', 'windedStamina', 'drunkenFooting', 'shamblingFooting',
]) assert.equal(rs.getAfflictionNaturalRecoveryScale(id), .8, id + ' has 25% longer recovery time');
for (const id of ['bleedingHealth', 'burningHealth', 'kindlingHealth', 'poisonedHealth'])
  assert.equal(rs.getAfflictionNaturalRecoveryScale(id), 1, id + ' DoT conversion is unchanged');

approx(recoverOver('bruisedHealth', 1).recovered, .9);
approx(recoverOver('congealedHealth', 1).recovered, 2.88);
approx(recoverOver('windedStamina', 1).recovered, 3.6);
approx(recoverOver('windblownStamina', 4).recovered, 4.5, .00001);

// Amphibious Fish installs Wounded Health after ResourceSystem initialized.
// It must still be in the cached generic-recovery loop.
rs.AFFLICTIONS.woundedHealth = {
  name: 'Wounded Health', resource: 'health', extend: 'zero',
  priority: 58, recovers: true, reducesEffectiveMax: true,
};
approx(recoverOver('woundedHealth', 1).recovered, 2.88);
delete rs.AFFLICTIONS.woundedHealth;

// Stamina-spend vulnerability keeps its action-avoidance multiplier, but
// the final recovered amount is reduced to a quarter, as intended.
const e = actor();
approx(rs.getAfflictionRecoveryMultiplier(e, 'woundedStamina', false), 1.25);
approx(recoverOver('woundedStamina', 1).recovered, 4.5);

// Slowly recovering Corroded Health requires fractional carry-forward.
// Previously its tiny frame update rounded to zero forever.
approx(recoverOver('corrodedHealth', 25).recovered, .1, .051);

const dotActor = actor();
rs.addAffliction(dotActor, 'bleedingHealth', 30);
rs.tick(dotActor, 1);
approx(30 - rs.getAffliction(dotActor, 'bleedingHealth'), rs.config().bleedTickPerSec, .11);


// Damage-over-time must consume and damage identical tenths at every FPS.
for (const [id, rate] of [
  ['bleedingHealth', rs.config().bleedTickPerSec],
  ['burningHealth', rs.config().burnTickPerSec],
  ['poisonedHealth', rs.config().poisonTickPerSec],
  ['kindlingHealth', .75],
]) {
  for (const fps of [15, 30, 60, 120, 144, 240]) {
    const target = actor();
    rs.addAffliction(target, id, 40);
    for (let frame = 0; frame < fps * 2; frame++) rs.tick(target, 1 / fps, { healthRegenPerSec: 0 });
    approx(40 - rs.getAffliction(target, id), rate * 2, .00001);
    approx(100 - target.health, rate * 2, .00001);
  }
  const tiny = actor();
  rs.addAffliction(tiny, id, .1);
  for (let frame = 0; frame < 240; frame++) rs.tick(tiny, 1 / 240, { healthRegenPerSec: 0 });
  assert.equal(rs.getAffliction(tiny, id), 0, id + ' fully depletes');
  approx(tiny.health, 99.9, .00001);
}

// New timed masteries scale the existing conversion clock, not direct damage.
for (const fps of [15, 60, 144, 240]) {
  const target = actor();
  rs.applyTimedDebuff(target, 'lingering', 12, { stacks: 40 });
  rs.addAffliction(target, 'bruisedHealth', 30);
  rs.addAffliction(target, 'congealedHealth', 30);
  for (let i = 0; i < fps * 2; i++) rs.tick(target, 1 / fps, { healthRegenPerSec: 0 });
  approx(30 - rs.getAffliction(target, 'bruisedHealth'), .9, .11);
  approx(30 - rs.getAffliction(target, 'congealedHealth'), 2.88, .11);
  approx(rs.getAfflictionRecoveryMultiplier(target, 'bruisedHealth'), .125, .00001);
  for (const [id, rate] of [
    ['bleedingHealth', rs.config().bleedTickPerSec],
    ['burningHealth', rs.config().burnTickPerSec],
    ['poisonedHealth', rs.config().poisonTickPerSec],
    ['kindlingHealth', .75],
  ]) {
    const victim = actor();
    rs.applyTimedDebuff(victim, 'lingering', 12, { stacks: 40 });
    rs.applyTimedDebuff(victim, 'aggravated', 12, { stacks: 40 });
    rs.addAffliction(victim, id, 30);
    for (let i = 0; i < fps * 2; i++) rs.tick(victim, 1 / fps, { healthRegenPerSec: 0 });
    approx(30 - rs.getAffliction(victim, id), Math.min(30, rate * 4), .00001);
    approx(100 - victim.health, Math.min(30, rate * 4), .00001);
    rs.tick(victim, 100, { healthRegenPerSec: 0 });
    approx(victim.health, 70, .00001);
  }
}
const restedBleed = actor();
restedBleed.health = 80;
restedBleed.lastAttackAttemptAt = restedBleed.lastAttackReceivedAt = -10000;
rs.applyTimedDebuff(restedBleed, 'aggravated', 12, { stacks: 40 });
rs.addAffliction(restedBleed, 'bleedingHealth', 20);
rs.tick(restedBleed, 1, { healthRegenPerSec: 0 });
approx(restedBleed.health, 85, .00001);
approx(rs.getAffliction(restedBleed, 'bleedingHealth'), 15, .00001);
const stacking = actor();
rs.applyTimedDebuff(stacking, 'lingering', 12, { stacks: 8 });
rs.applyTimedDebuff(stacking, 'lingering', 12, { stacks: 4 });
approx(rs.timedDebuffModifier(stacking, 'afflictionRecoveryRate'), .85, .00001);
rs.applyTimedDebuff(stacking, 'aggravated', 12, { stacks: 100 });
assert.equal(rs.getTimedDebuff(stacking, 'aggravated').stacks, 40);
approx(rs.timedDebuffModifier(stacking, 'dotDepletionRate'), 2, .00001);
rs.clearTimedDebuff(stacking, 'lingering');
assert.equal(rs.timedDebuffModifier(stacking, 'afflictionRecoveryRate'), 1);

// No affliction is created and direct damage is unchanged by Aggravated.
const cleanTarget = actor();
rs.applyTimedDebuff(cleanTarget, 'aggravated', 12, { stacks: 40 });
rs.tick(cleanTarget, 1, { healthRegenPerSec: 0 });
assert.equal(cleanTarget.health, 100);
approx(rs.applyDamage(cleanTarget, 5), 5, .00001);
const enhanced = actor();
rs.applyTimedDebuff(enhanced, 'lingering', 12, { stacks: 40 });
rs.addAffliction(enhanced, 'weightlessStamina', 20);
rs.tick(enhanced, 1, { healthRegenPerSec: 0 });
approx(20 - rs.getAffliction(enhanced, 'weightlessStamina'), 4.5, .11);
const expiring = actor();
rs.applyTimedDebuff(expiring, 'lingering', 1, { stacks: 40 });
rs.applyTimedDebuff(expiring, 'aggravated', 1, { stacks: 40 });
ctx.performance.now = () => 1001;
assert.equal(rs.timedDebuffModifier(expiring, 'afflictionRecoveryRate'), 1);
assert.equal(rs.timedDebuffModifier(expiring, 'dotDepletionRate'), 1);
ctx.performance.now = () => 0;

// A cleanse or reinitialization cannot transfer old sub-tenth progress to a fresh affliction.
for (const reset of [
  target => { rs.removeAffliction(target, 'poisonedHealth', 99); rs.addAffliction(target, 'poisonedHealth', 1); },
  target => rs.initEntity(target),
]) {
  const target = actor();
  rs.addAffliction(target, 'poisonedHealth', 1);
  rs.tick(target, .05, { healthRegenPerSec: 0 });
  assert.equal(target.health, 100);
  reset(target);
  rs.tick(target, .01, { healthRegenPerSec: 0 });
  assert.equal(target.health, 100);
  assert.equal(rs.getAffliction(target, 'poisonedHealth'), 1);
}

// Rested bleeding still heals instead of harming; blocked recovery still damages.
for (const blocked of [false, true]) {
  const target = actor();
  target.health = 80;
  target.lastAttackAttemptAt = target.lastAttackReceivedAt = -10000;
  rs.addAffliction(target, 'bleedingHealth', 10);
  for (let frame = 0; frame < 120; frame++) rs.tick(target, 1 / 120, { healthRegenPerSec: 0, healthRecoveryBlocked: blocked });
  approx(target.health, blocked ? 75 : 85, .00001);
  approx(rs.getAffliction(target, 'bleedingHealth'), 5, .00001);
}


// Damage modifiers and multi-rate Health shields must not reintroduce frame-rate rounding.
for (const fps of [15, 60, 144, 240]) {
  const target = actor();
  const unregister = rs.registerStatModifierProvider((entity, key) =>
    entity === target && key === 'incomingHealthDamage' ? .48 : 1);
  rs.addAffliction(target, 'poisonedHealth', 20);
  for (let frame = 0; frame < fps * 2; frame++) rs.tick(target, 1 / fps, { healthRegenPerSec: 0 });
  approx(target.health, 98.3, .00001);
  approx(rs.getAffliction(target, 'poisonedHealth'), 16.4, .00001);
  unregister();
  for (const [shield, conversion] of [['guardianHealth', 2], ['resoluteHealth', 3], ['mirroredHealth', 1]]) {
    const protectedTarget = actor();
    rs.addAffliction(protectedTarget, shield, 10);
    rs.addAffliction(protectedTarget, 'poisonedHealth', 20);
    for (let frame = 0; frame < fps * 2; frame++) rs.tick(protectedTarget, 1 / fps, { healthRegenPerSec: 0 });
    approx(protectedTarget.health, 100, .00001);
    approx(rs.getAffliction(protectedTarget, shield), 10 - 3.6 / conversion, .00001);
  }
  const mixed = actor();
  rs.addAffliction(mixed, 'bleedingHealth', 10);
  rs.addAffliction(mixed, 'poisonedHealth', 10);
  rs.addAffliction(mixed, 'guardianHealth', 2);
  for (let frame = 0; frame < fps; frame++) rs.tick(mixed, 1 / fps, { healthRegenPerSec: 0 });
  approx(mixed.health, 97.2, .00001);
  approx(rs.getAffliction(mixed, 'guardianHealth'), 0, .00001);
  approx(rs.getAffliction(mixed, 'bleedingHealth'), 5, .00001);
  approx(rs.getAffliction(mixed, 'poisonedHealth'), 8.2, .00001);
}
// A direct hit must consume a fractional shield balance left behind by a DoT.
const partialShield = actor();
rs.addAffliction(partialShield, 'resoluteHealth', .1);
rs.addAffliction(partialShield, 'poisonedHealth', .1);
rs.tick(partialShield, 1, { healthRegenPerSec: 0 });
approx(rs.getAffliction(partialShield, 'resoluteHealth'), .1 - .1 / 3, .00001);
approx(rs.applyDamage(partialShield, 1), .8, .00001);
approx(rs.getAffliction(partialShield, 'resoluteHealth'), 0, .00001);

// Large coarse ticks and the last tenth cannot deal more than the remaining buildup.
const coarse = actor();
rs.addAffliction(coarse, 'poisonedHealth', .3);
rs.tick(coarse, 10, { healthRegenPerSec: 0 });
approx(coarse.health, 99.7, .00001);
assert.equal(rs.getAffliction(coarse, 'poisonedHealth'), 0);

const lethal = actor();
lethal.health = .1;
rs.addAffliction(lethal, 'poisonedHealth', 1);
for (let frame = 0; frame < 60; frame++) rs.tick(lethal, 1 / 60, { healthRegenPerSec: 0 });
assert.equal(lethal.health, 0);
assert.equal(lethal._lethalDamageCause, 'poisonedHealth');

// Non-standard alcohol/blackout extensions share the same rate mechanism.
const core = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const bridge = fs.readFileSync('docs/js/alcohol-gameplay-bridge.js', 'utf8');
assert(core.includes('recoverAfflictionNaturally(entity, DRUNK_FOOTING_ID'), 'Drunken Footing uses fractional recovery');
assert(core.includes('recoverAfflictionNaturally(entity, DRUNK_HEALTH_ID'), 'Drunken Health uses fractional recovery');
assert(bridge.includes('recoverAfflictionNaturally(entity, DRUNK_FOOTING_ID'), 'blackout uses Footing recovery factor');
assert(bridge.includes('recoverAfflictionNaturally(entity, DRUNK_HEALTH_ID'), 'blackout uses Health recovery factor');
const aquatic = fs.readFileSync('docs/js/amphibious-fishing.js', 'utf8');
assert(aquatic.includes("getAfflictionNaturalRecoveryScale('scentMarkedHealth')"), 'scent fade is scaled once');
console.log('affliction recovery balance tests passed');
