#!/usr/bin/env node
'use strict';
// Dyes are offered only for the materials a tool has, must be owned and of the
// right family, and reach the recolorer as hex options.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
for (const file of ['tool-material-keys.js', 'tool-dyes.js']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8'), { window });
const dyes = { oak: { id: 'oak', group: 'varnish', hex: '#111111' }, tan: { id: 'tan', group: 'leather', hex: '#222222' }, red: { id: 'red', hex: '#333333' }, locked: { id: 'locked', group: 'varnish', hex: '#444444' } };
dyes['dye:LEATHER:black'] = { id: 'dye:LEATHER:black', group: 'leather', hex: '#302B27' };
window.DyeSystem = { getById: id => dyes[id] || null, owns: id => id !== 'locked' };
const gear = { tools: { hoe: true, dagger: true, ring: true } };
const calls = [];
window.ToolDyes.init({
  getGearInventory: () => gear, saveGearInventory: () => calls.push('gear'), saveMemberWorldData: () => {}, onToolDyed: key => calls.push(key),
  TOOL_ITEM_DEFS: { hoe: { sprite: 'a/hoe_bronzehoe.png' }, dagger: { sprite: 'a/dagger.png' }, ring: { sprite: 'a/ring.png' } },
});
const { canDye, options, apply, channelsFor } = window.ToolDyes;
const plain = value => JSON.parse(JSON.stringify(value)); // Objects from the vm context have their own prototypes.

assert.deepStrictEqual(plain(channelsFor('hoe').map(c => c.key)), ['wood', 'grip']);
assert.deepStrictEqual(plain(channelsFor('dagger').map(c => c.key)), ['grip']);
assert(!canDye('ring'));
assert(apply('hoe', { wood: 'oak', grip: 'red' }));
assert.deepStrictEqual(plain(options('hoe')), { woodHex: '#111111', gripHex: '#333333' });
assert.deepStrictEqual(calls, ['gear', 'hoe']);
apply('hoe', { wood: 'locked', grip: 'oak' });
assert.deepStrictEqual(plain(gear.toolDyes), {}, 'unowned and wrong-family shades are dropped');
apply('dagger', { grip: 'dye:LEATHER:black' });
assert.deepStrictEqual(plain(gear.toolDyes), {}, 'picking the default shade stores nothing');
apply('dagger', { wood: 'oak', grip: 'tan' });
assert.deepStrictEqual(plain(gear.toolDyes.dagger), { grip: 'tan' });
console.log('tool dyes: ok');
