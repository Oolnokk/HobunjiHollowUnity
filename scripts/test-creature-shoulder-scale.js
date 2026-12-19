#!/usr/bin/env node
'use strict';
// Shoulder-pet-only size multiplier (profile field shoulderScale): present for the fitted Small pets, defaults to 1 elsewhere,
// and never touches the ground size class.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = { console, addEventListener() {} };
context.window = context; context.globalThis = context;
context.SCRATCHBONES_CONFIG = { game: { creatureGenetics: { palettes: { default: [{ id: 'test', name: 'Test', hex: '#888888', weight: 1 }] } } } };
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/config/attachment-rig-profiles.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/creature-genetics.js', 'utf8'), context);
context.CreatureGenetics.init({ CREATURE_DB: { drenkirra: { defaultSizeClass: 'small' }, nelk: { defaultSizeClass: 'medium' } }, clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)) });
const profiles = context.HOBUNJI_ATTACHMENT_RIG_PROFILES.creatures;
// Drenkirra is the anchor (shoulderScale 1); the other fitted species fold the old shoulder-only multiplier into their Small class.
for (const kind of ['drenkirra', 'skeeri', 'skeeri-small', 'skeeri-medium', 'skeeri-large', 'tzatzul']) {
  const value = profiles[kind].shoulderScale;
  assert.ok(Number.isFinite(value) && value >= 0.25 && value < 3, `${kind} has a sane shoulderScale`);
  assert.equal(context.CreatureGenetics.creatureShoulderScale(kind), value, `${kind} helper matches profile`);
}
assert.equal(profiles.drenkirra.shoulderScale, 1, 'Drenkirra is the unchanged anchor');
assert.equal(profiles.drenkirra.sizeScales.small.x, 0.9, 'Drenkirra Small is unchanged');
for (const kind of ['grehlr', 'gar-wolf', 'dabinggi-hound', 'uumkaoii', 'puktuk', 'voorg-ass', 'nelk', 'nazgraku', 'moot', 'pingdort', 'tzatzul-hatchling']) {
  assert.equal(profiles[kind].shoulderScale, undefined, `${kind} has no separate shoulderScale`);
  assert.equal(context.CreatureGenetics.creatureShoulderScale(kind), 1, `${kind} helper defaults to 1`);
}
assert.equal(profiles.grehlr.sizeScales.small.x, 0.3007, 'Grehlr Small carries the folded shoulder fit');
assert.equal(context.CreatureGenetics.creatureShoulderScale('unknown-kind'), 1, 'unknown species default to 1');
assert.equal(context.CreatureGenetics.creatureSizeScale('nelk', 'small').x, 0.5967, 'Nelk Small carries the folded shoulder fit');
console.log('ok creature shoulder scale');
