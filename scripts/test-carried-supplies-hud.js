#!/usr/bin/env node
'use strict';
// Runs the real carried-supplies HUD against a minimal DOM: visibility, the burn clip and the jug ratio.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function element() {
  const el = { style: { setProperty(k, v) { this[k] = v; } }, attributes: {}, children: [],
    appendChild(child) { this.children.push(child); },
    setAttribute(k, v) { this.attributes[k] = v; },
    getContext: () => ({ drawImage() {} }) };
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
  RuntimeFrameScheduler: { register: (id, fn) => { sync = fn; } },
};
window.window = window;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/carried-supplies-hud.js'), 'utf8'), window);

sync();
assert.strictEqual(body.children.length, 0, 'nothing is built while there is nothing to show');

remaining = 15000;
sync();
const [jug, torch] = body.children[0].children; // Jug first, so it sits left of the torch.
const [, fresh, flame] = torch.children;
assert.strictEqual(torch.hidden, false);
assert.strictEqual(jug.hidden, true);
assert.strictEqual(fresh.style.clipPath, 'inset(0 50.0% 0 0)', 'the burnt half is on the right');
const halfSize = Number(flame.style['--cs-flame-size']);

remaining = 3000;
contents = { liquid: 'water', units: 7, capacity: 12, color: 0x89c9ff, label: 'Water jug' };
sync();
assert(Number(flame.style['--cs-flame-size']) < halfSize, 'the flame shrinks');
assert.strictEqual(jug.hidden, false);
assert.strictEqual(jug.children[1].textContent, '7/12');

remaining = 0;
contents = { liquid: null, units: 0, capacity: 0, color: null };
sync();
assert.strictEqual(torch.hidden, true);
assert.strictEqual(jug.hidden, true);
console.log('carried-supplies HUD: ok');
