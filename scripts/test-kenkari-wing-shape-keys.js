// Wing shape keys: the body-colour wing shortens about the grip origin as reach drops; digits never move.
const assert = require('assert');
const fs = require('fs'), path = require('path');
global.window = global;
require('../docs/js/kenkari-wing-shape-keys.js');
const K = global.HobunjiWingShapeKeys;

// Real GLB (no loader needed): wing = vertices referenced by the second primitive.
const glb = fs.readFileSync(path.join(__dirname, '../docs/assets/models/hands/hand_parrot.glb'));
const json = JSON.parse(glb.slice(20, 20 + glb.readUInt32LE(12)).toString());
const bin = glb.slice(20 + glb.readUInt32LE(12) + 8);
const view = i => { const a = json.accessors[i], v = json.bufferViews[a.bufferView], o = (v.byteOffset || 0) + (a.byteOffset || 0);
  const n = a.type === 'VEC3' ? 3 : 1, C = a.componentType === 5126 ? Float32Array : a.componentType === 5123 ? Uint16Array : Uint32Array;
  return new C(bin.buffer.slice(bin.byteOffset + o, bin.byteOffset + o + a.count * n * C.BYTES_PER_ELEMENT)); };
const pos = view(0), wingIdx = view(3);
const geometry = { getAttribute: () => attr, getIndex: () => ({ count: wingIdx.length, getX: i => wingIdx[i] }) };
const attr = { array: Float32Array.from(pos), count: pos.length / 3, needsUpdate: false };
const mesh = { isMesh: true, userData: { hobunjiPortraitOccludedWingLayer: true }, geometry };
const visual = { userData: {}, traverse(fn) { fn(mesh); } };
const cap = { x: .07548, y: 3.2167, z: -.45405 };
const wing = [...new Set(wingIdx)];

assert(K.attach(visual, cap));
assert.deepStrictEqual(K.resolveKeys(1.4), { a: 0, b: 0, t: 0 });
assert.strictEqual(K.resolveKeys(0.01).a, K.getSettings().keys.length - 1);
const keys = K.getSettings().keys;
assert(keys.every((k, i) => i === 0 || k.reach < keys[i - 1].reach), 'derived reaches descend');
assert(K.setReach(visual, keys[2].reach) === true, 'a key reach rewrites the wing');
assert(Math.abs(K.scaleOf(visual) - keys[2].reach) < 1e-6, 'cap follows the wing');
assert.strictEqual(cap.y, 3.2167, 'shared landmark is never mutated');
// Nothing on or below the cut curve moves in ANY key: that includes the notch (-2.105, 1.46) and the lower-left lobe.
let checked = 0, notch = 0, moved = 0;
for (let k = 0; k < keys.length; k++) {
  K.setReach(visual, keys[k].reach);
  for (const i of wing) {
    const x = pos[i * 3], y = pos[i * 3 + 1], below = y - K.curveY(x) <= 0;
    const same = [0, 1, 2].every(c => attr.array[i * 3 + c] === pos[i * 3 + c]);
    if (below) { checked++; if (Math.hypot(x + 2.105, y - 1.46) < 0.02) notch++; assert(same, `curve contour vertex ${i} moved in key ${k}`); }
    else if (!same) moved++;
  }
}
assert(checked > 0 && notch > 0, 'the notch vertex was checked');
assert(Math.abs(K.curveY(-2.105) - 1.46) < 1e-9, 'the curve touches the notch');
{ // Convex by construction: above the notch→hinge chord, slope only ever steepens (no inflection), and it touches both ends.
  const c = K.getSettings().cutCurve, a = c.from, b = c.to;
  assert(Math.abs(K.curveY(a[0]) - a[1]) < 1e-9 && Math.abs(K.curveY(b[0]) - b[1]) < 1e-9, 'curve touches the notch and the hinge');
  assert(K.curveY((a[0] + b[0]) / 2) > (a[1] + b[1]) / 2 + 0.05, 'curve bows upward');
  let prev = Infinity;
  for (let x = a[0] - 0.5; x < b[0] + 0.5; x += 0.05) { const slope = (K.curveY(x + 0.01) - K.curveY(x)) / 0.01; assert(slope < prev + 1e-9, 'curve never turns concave at x=' + x.toFixed(2)); prev = slope; }
}
assert(K.getSettings().smoothing.iterations > 0, 'keys are relaxed so there are no sharp angles');
assert(moved > 0, 'the wing above the curve does move');
// Welded seams: vertices that share a source position still share a position in every key (smoothing never tears).
for (let k = 0; k < keys.length; k++) {
  K.setReach(visual, keys[k].reach);
  const seen = new Map();
  for (const i of wing) {
    const id = [0, 1, 2].map(c => Math.round(pos[i * 3 + c] * 1e4)).join(',');
    const now = [0, 1, 2].map(c => attr.array[i * 3 + c]);
    if (seen.has(id)) assert.deepStrictEqual(now, seen.get(id), 'seam torn in key ' + k); else seen.set(id, now);
  }
}
// The closed wing lies along the curve but is never flat: even the shortest key keeps real height above it.
K.setReach(visual, 0.01);
let tall = 0, top = -Infinity;
for (const i of wing) { const v = attr.array[i * 3 + 1] - K.curveY(attr.array[i * 3]); top = Math.max(top, v); if (v > 0.15) tall++; }
const fullTop = Math.max(...wing.map(i => pos[i * 3 + 1] - K.curveY(pos[i * 3])));
assert(top > 0.3 && tall > 10, 'shortest key is not flat, top ' + top);
assert(top < fullTop * 0.6, 'shortest key is much shorter than the full wing');
const f = [0, 0], g = [0, 0]; K.fanXV(f, 0, 2, { angleScale: 0, radiusScale: 1 }); K.fanXV(g, 0, 2, { angleScale: 0.2, radiusScale: 1 });
assert.deepStrictEqual(f, g, 'angle scale is floored');
K.setReach(visual, keys[2].reach);
assert(K.setReach(visual, keys[2].reach + 0.001) === false, 'idle jitter does not rewrite');
assert(K.setReach(visual, 5) === true && Math.abs(K.scaleOf(visual) - 1) < 1e-6, 'full reach restores the wing');
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'full reach is the exact source shape');
K.setReach(visual, 0.01); K.detach(visual);
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'detach restores source');
console.log('kenkari wing shape keys ok');
