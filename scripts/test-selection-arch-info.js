#!/usr/bin/env node
'use strict';
// The selection-arch detail card must describe each kind of highlighted slot from the data ActionArcUI passes it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/selection-arch-info.js'), 'utf8'), { window });
const { describe } = window.SelectionArchInfo;
const deps = {
  equipmentSlots: { axe: 'hatchet', hoe: null },
  TOOL_ITEM_DEFS: { hatchet: { label: 'Hatchet' } },
  ITEM_DEFS: { seed: { label: 'Seed', desc: 'Plants a crop.' }, tonic: { label: 'Tonic', desc: 'Restores.' } },
  inventory: { seed: 9, tonic: 2 },
  getInventoryStackItems: () => [{ key: 'seed', label: 'Seed', count: 4, stars: 3 }],
};

assert.strictEqual(describe('tool', 'axe', deps).title, 'Hatchet');
assert.strictEqual(describe('tool', 'hoe', deps).meta, 'Nothing equipped');
const item = describe('item', { type: 'item', index: 0, key: 'seed' }, deps);
assert.strictEqual(item.meta, '×4 · ★★★', 'the highlighted stack, not the whole-bag total');
assert.strictEqual(item.desc, 'Plants a crop.');
assert.strictEqual(describe('entries', { id: 'tonic', label: 'Tonic ×2' }, deps).meta, '', 'count is not repeated');
assert.strictEqual(describe('entries', { id: 'x', label: 'Spyglass', disabled: true }, deps).meta, 'Not available right now');
assert.strictEqual(describe('item', undefined, deps), null);
console.log('selection arch info tests passed');
