#!/usr/bin/env node
'use strict';
// Undo history of the Full Character Scale editor: one step per settled panel edit, restore returns the earlier state.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const listeners = {}, inside = { closest: () => ({}) }, outside = { closest: () => null };
let now = 0, value = 1, button;
const window = { addEventListener: (type, fn) => (listeners[type] ||= []).push(fn) };
const fire = (type, target = inside, extra = {}) => (listeners[type] || []).forEach(fn => fn({ type, target, preventDefault() {}, stopImmediatePropagation() {}, ...extra }));
vm.runInNewContext(fs.readFileSync('docs/js/character-scale-comparison-undo.js', 'utf8'),
  { window, document: { getElementById: () => ({ offsetParent: {} }) }, Date: { now: () => now }, setInterval: () => 1, clearInterval() {} });
const history = window.HobunjiScaleUndo.create({ panelId: 'p', capture: () => ({ value }), restore: state => { value = state.value; }, ready: () => true });
button = { addEventListener() {}, contains: () => false };
history.attach(button);
const settle = () => { history.tick(); now += 500; history.tick(); };

settle();
value = 2; settle(); // Loads and migrations are not steps.
assert.strictEqual(history.depth, 0);
assert(button.disabled);

fire('pointerdown'); value = 3; settle(); value = 4; settle(); // A drag that pauses is still one step.
assert.strictEqual(history.depth, 0);
fire('pointerup'); settle();
assert.strictEqual(history.depth, 1);

fire('input', outside); value = 5; settle(); // Outside the panel: not the author's edit.
assert.strictEqual(history.depth, 1);
fire('click'); history.tick(); now += 3000; history.tick(); value = 5.5; settle(); // A click that changed nothing does not claim a later drift.
assert.strictEqual(history.depth, 1);
value = 5; settle();
fire('input'); value = 6; // Undo pressed before the edit has settled.
assert(history.undo());
assert.strictEqual(value, 5);
assert(history.undo());
assert.strictEqual(value, 2);
assert.strictEqual(history.undo(), false);

fire('input'); value = 7; settle();
fire('keydown', inside, { ctrlKey: true, key: 'z' });
assert.strictEqual(value, 2, 'Ctrl+Z undoes');

const editor = fs.readFileSync('docs/js/character-scale-comparison.js', 'utf8');
assert.match(editor, /id="maaFullScaleUndo"/);
assert.match(fs.readFileSync('docs/js/attachment-rig-latest-authored-snapshot.js', 'utf8'), /character-scale-comparison-undo\.js\?v=/);
console.log('PASS full character scale undo history');
