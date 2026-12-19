#!/usr/bin/env node
'use strict';
// A page that imports three only as an ES module (attack editor, animation author) has no global THREE.
// The wing whisker must then stay off (null/false) instead of throwing on every hand solve.
// Usage: node scripts/test-wing-whisker-without-global-three.js [path-to-whisker.js]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const file = process.argv[2] || 'docs/js/wing-portrait-whisker.js';
function load(extra) {
  const window = { document: {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }) }),
  }, ...extra };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, globalThis: window, console });
  return window.HobunjiWingWhisker;
}
const plane = { updateWorldMatrix() {}, matrixWorld: {} };
const makeRoot = () => ({ userData: { neckRig: { skinnedPlane: plane }, sourceCanvas: { width: 8, height: 8 }, portraitModelWidth: 1, portraitModelHeight: 1 } });
const opts = { margin: 0.03, clearance: 0.01 };
const mesh = { matrixWorld: {} };

let W = load({});
assert(W, 'whisker exported');
assert.equal(W.prepare(makeRoot(), mesh, opts, {}), null, 'prepare: whisker off without THREE');
assert.equal(W.spineFraction(makeRoot(), mesh, new Float32Array(6), opts), null, 'spineFraction: off without THREE');
assert.equal(W.tipSphere(makeRoot(), mesh, new Float32Array(6), 0.5, opts, {}), false, 'tipSphere: off without THREE');

// With a THREE global it still reaches the matrix step (the guard only trips when it is missing).
class M { constructor() { this.elements = new Array(16).fill(0); } copy() { return this; } invert() { return this; } multiplyMatrices() { return this; } multiply() { return this; } }
class V { set() { return this; } applyMatrix4() { return this; } }
W = load({ THREE: { Matrix4: M, Vector3: V } });
assert.notEqual(W.prepare(makeRoot(), mesh, opts, {}), null, 'prepare: runs when THREE exists');
console.log('wing whisker without global THREE ok');
