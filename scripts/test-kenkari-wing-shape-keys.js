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
let topY = -Infinity;
for (const i of wing) {
  if (pos[i * 3 + 1] <= 1) for (let c = 0; c < 3; c++) assert.strictEqual(attr.array[i * 3 + c], pos[i * 3 + c], 'nothing at/below the red line moves');
  topY = Math.max(topY, attr.array[i * 3 + 1]);
}
assert(topY < 2.6, 'wing above the line closed, got ' + topY);
// Never flat: even the shortest key keeps real fan width, and the angular floor cannot be configured away.
K.setReach(visual, 0.01);
let hi = -Infinity, lo = Infinity;
for (const i of wing) if (pos[i * 3 + 1] > 1.6) { hi = Math.max(hi, attr.array[i * 3 + 1]); lo = Math.min(lo, attr.array[i * 3 + 1]); }
assert(hi - lo > 0.25, 'shortest key is not flat, span ' + (hi - lo));
const f = [0, 0]; K.fanXY(f, 0, 3, { angleScale: 0, radiusScale: 1 });
const g = [0, 0]; K.fanXY(g, 0, 3, { angleScale: 0.2, radiusScale: 1 });
assert.deepStrictEqual(f, g, 'angle scale is floored');
// The notch (-2.105, 1.46) and the lower-left contour under the lowest ray never move, in any key.
{
  const A = K.getSettings(), low = Math.atan2(A.lowAnchor.y - A.pivot.y, A.lowAnchor.x - A.pivot.x);
  let protectedCount = 0, notch = 0;
  for (const k of keys.map((_, i) => i)) {
    K.setReach(visual, keys[k].reach);
    for (const i of wing) {
      const x = pos[i * 3], y = pos[i * 3 + 1], th = Math.atan2(y - A.pivot.y, x - A.pivot.x);
      if (y > A.cutY && th < low - 1e-9) continue;
      protectedCount++;
      for (let c = 0; c < 3; c++) assert.strictEqual(attr.array[i * 3 + c], pos[i * 3 + c], `contour vertex ${i} moved in key ${k}`);
      if (Math.hypot(x + 2.105, y - 1.46) < 0.02) notch++;
    }
    for (const i of wing) if (pos[i * 3] < -1.9 && pos[i * 3 + 1] <= 1.4601) for (let c = 0; c < 3; c++) assert.strictEqual(attr.array[i * 3 + c], pos[i * 3 + c], 'lower-left lobe contour moved');
  }
  assert(protectedCount > 0 && notch > 0, 'the notch vertex was checked');
}
K.setReach(visual, keys[2].reach);
assert(K.setReach(visual, keys[2].reach + 0.001) === false, 'idle jitter does not rewrite');
assert(K.setReach(visual, 5) === true && Math.abs(K.scaleOf(visual) - 1) < 1e-6, 'full reach restores the wing');
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'full reach is the exact source shape');
K.setReach(visual, 0.01); K.detach(visual);
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'detach restores source');
console.log('kenkari wing shape keys ok');
