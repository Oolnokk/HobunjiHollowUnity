#!/usr/bin/env node
'use strict';
// Runs the real carried-supplies HUD against a minimal DOM: visibility, the burn clip and the jug ratio.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function element() {
  const el = { style: {}, attributes: {}, children: [],
    appendChild(child) { this.children.push(child); },
    setAttribute(k, v) { this.attributes[k] = v; },
    getContext: () => ({ drawImage() {}, clearRect() { el.motes = []; },
      fillRect(x, y, w, h) { el.motes.push({ x, y, w, h }); } }) };
  return el;
}
const body = element();
let remaining = 0, contents = null, sync = null;
const window = {
  document: { body, createElement: element },
  Image: function () {},
  AdventuringTools: { burnRemainingMs: () => remaining, burnDurationMs: 30000 },
  AdventuringJug: { contents: () => contents },
  SpriteRecolor: { getRecoloredCanvas: () => Promise.resolve({ width: 2, height: 2 }) },
  RuntimeFrameScheduler: { register: (id, fn) => { if (id === 'carried-supplies-hud') sync = fn; } },
};
window.window = window;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/carried-supplies-hud.js'), 'utf8'), window);

sync();
assert.strictEqual(body.children.length, 0, 'nothing is built while there is nothing to show');

remaining = 15000;
sync();
const [jug, torch] = body.children[0].children; // Jug first, so it sits left of the torch.
const [, fresh, seconds, flame] = torch.children;
assert.strictEqual(seconds.textContent, '15', 'seconds left');
assert.strictEqual(torch.hidden, false);
assert.strictEqual(jug.hidden, true);
assert.strictEqual(fresh.style.clipPath, 'inset(0 50.0% 0 0)', 'the burnt half is on the right');
const halfMotes = flame.motes.length, halfTop = Math.min(...flame.motes.map(m => m.y));
assert(halfMotes > 0 && flame.motes.every(m => m.w === 3 && m.h === 3), 'the flame is square pixel motes');

remaining = 3000;
contents = { liquid: 'water', units: 7, capacity: 12, color: 0x89c9ff, label: 'Water jug' };
sync();
assert(flame.motes.length < halfMotes && Math.min(...flame.motes.map(m => m.y)) > halfTop, 'the flame shrinks');
assert.strictEqual(jug.hidden, false);
const [left, max] = jug.children[1].children;
assert.strictEqual(left.textContent + max.textContent, '7/12');
const hue = () => Number(left.style.color.match(/hsl\((\d+)/)[1]);
const sevenHue = hue();
contents = { ...contents, units: 12 }; sync();
assert.strictEqual(hue(), 120, 'full is green');
contents = { ...contents, units: 1 }; sync();
assert(hue() === 0 && sevenHue > 0 && sevenHue < 120, 'the last unit is red, part-full in between');

remaining = 0;
contents = { liquid: null, units: 0, capacity: 0, color: null };
sync();
assert.strictEqual(torch.hidden, true);
assert.strictEqual(jug.hidden, true);
console.log('carried-supplies HUD: ok');
