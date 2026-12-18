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
assert(K.getSettings().startReach > 1, 'shortening starts before the shoulder is within one full wing');
assert(K.resolveKeys(1.2).b > 0 && K.resolveKeys(1.2).t > 0, 'the wing is already closing at reach 1.2 (before it would overlap the torso)');
assert.deepStrictEqual(K.resolveKeys(K.getSettings().startReach + 0.01), { a: 0, b: 0, t: 0 }, 'full wing beyond the start distance');
assert.strictEqual(K.resolveKeys(0.01).a, K.getSettings().keys.length - 1);
const keys = K.getSettings().keys, S = K.getSettings().startReach; // The reach input is divided by startReach.
assert(keys.every((k, i) => i === 0 || k.reach < keys[i - 1].reach), 'derived reaches descend');
assert(K.setReach(visual, S * keys[2].reach) === true, 'a key reach rewrites the wing');
assert(Math.abs(K.scaleOf(visual) - keys[2].reach) < 1e-6, 'cap follows the wing');
assert.strictEqual(cap.y, 3.2167, 'shared landmark is never mutated');
// Nothing on or below the cut curve moves in ANY key: that includes the notch (-2.105, 1.46) and the lower-left lobe.
let checked = 0, notch = 0, moved = 0;
for (let k = 0; k < keys.length; k++) {
  K.setReach(visual, S * keys[k].reach);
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
  K.setReach(visual, S * keys[k].reach);
  const seen = new Map();
  for (const i of wing) {
    const id = [0, 1, 2].map(c => Math.round(pos[i * 3 + c] * 1e4)).join(',');
    const now = [0, 1, 2].map(c => attr.array[i * 3 + c]);
    if (seen.has(id)) assert.deepStrictEqual(now, seen.get(id), 'seam torn in key ' + k); else seen.set(id, now);
  }
}
// The shortest key literally is the cut curve: every vertex that was above it ends in a thin band along it (never degenerate).
K.setReach(visual, 0.01);
const band = K.getSettings().keys.at(-1).thickness;
assert(band > 0.05 && band < 0.3, 'the shortest key has a thin but real thickness');
let top = -Infinity, bottom = Infinity, minX = Infinity, maxX = -Infinity, bandCount = 0;
for (const i of wing) {
  const x0 = pos[i * 3], y0 = pos[i * 3 + 1];
  if (y0 - K.curveY(x0) <= 0.5) continue; // Well above the curve in the source: these are the ones that must have folded down.
  const x = attr.array[i * 3], v = attr.array[i * 3 + 1] - K.curveY(x);
  top = Math.max(top, v); bottom = Math.min(bottom, v); minX = Math.min(minX, x); maxX = Math.max(maxX, x); bandCount++;
}
assert(bandCount > 20, 'enough wing folded to check');
assert(top <= band * 1.05, `tucked wing stays inside the band (top ${top.toFixed(3)} vs ${band})`);
assert(top > band * 0.3, 'band keeps real thickness, not a degenerate line, top ' + top.toFixed(3));
assert(bottom > -0.05, 'folded wing does not dip under the curve');
const A = K.getSettings().cutCurve;
assert(minX < A.from[0] + 1.2 && maxX <= A.to[0] + 0.3, `band spans the curve (${minX.toFixed(2)}..${maxX.toFixed(2)})`);
// Shortening follows the spine (the wing's centreline in the side view), not a straight drop in Y.
{
  const key = K.getSettings().keys.at(-1), out = [0, 0, 0];
  let checked = 0, worst = 0;
  for (const i of wing) {
    const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    if (p[1] - K.curveY(p[0]) <= 0.5) continue;
    K.keyedPoint(out, 0, p, key); // Pure map (no relaxation): exact.
    const expected = p[2] + K.spineZ(out[1]) - K.spineZ(p[1]);
    worst = Math.max(worst, Math.abs(out[2] - expected)); checked++;
  }
  assert(checked > 20 && worst < 1e-6, 'each vertex keeps its offset from the spine as it rides down, worst ' + worst);
  assert(K.spineZ(3.2) < K.spineZ(0) - 0.4, 'the spine drifts toward -Z going up, as the blue line');
  // The folded band sits at the spine's depth near the curve, not at the tip's depth (that was the sideways jump).
  let zs = 0, n = 0;
  for (const i of wing) if (pos[i * 3 + 1] - K.curveY(pos[i * 3]) > 0.5) { zs += attr.array[i * 3 + 2] - (pos[i * 3 + 2] - K.spineZ(pos[i * 3 + 1])); n++; }
  const meanShift = zs / n; // Mean depth shift of the folded wing relative to its own spine offset.
  assert(Math.abs(meanShift - (-0.1)) < 0.08, 'folded wing is centred on the spine near the curve, got ' + meanShift.toFixed(3));
}
const f = [0, 0], g = [0, 0]; K.fanXV(f, 0, 2, { angleScale: 0, radiusScale: 1 }); K.fanXV(g, 0, 2, { angleScale: 0.2, radiusScale: 1 });
assert.deepStrictEqual(f, g, 'angle scale is floored');
K.setReach(visual, S * keys[2].reach);
assert(K.setReach(visual, S * keys[2].reach + 0.001) === false, 'idle jitter does not rewrite');
assert(K.setReach(visual, 5) === true && Math.abs(K.scaleOf(visual) - 1) < 1e-6, 'full reach restores the wing');
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'full reach is the exact source shape');
K.setReach(visual, 0.01); K.detach(visual);
for (let i = 0; i < pos.length; i++) assert(Math.abs(attr.array[i] - pos[i]) < 1e-6, 'detach restores source');
// Portrait whisker driver: the wing length is what the whisker allows (shorten fast, lengthen gently, both eased), else the distance rule.
{
  let clock = 0; Object.defineProperty(global, 'performance', { value: { now: () => clock }, configurable: true, writable: true }); // Controllable time for the eased driver.
  K.configure({ whisker: { smoothSeconds: 0 } }); // Exact rate-limit checks first; the low-pass has its own check below.
  visual.parent = {}; // inspect() only reports visuals that are in a rig.
  K.attach(visual, cap);
  let allowed = 1; // fraction of the full wing the (stubbed) whisker allows
  global.HobunjiWingWhisker = { spineFraction: () => ({ fraction: allowed, contact: allowed < 1 }) };
  const ctx = { root: {}, restBone: 10, distance: 10 };
  mesh.matrixWorld = {};
  clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx);
  assert(Math.abs(K.scaleOf(visual) - 1) < 1e-6, 'a clear whisker gives the full wing whatever the distance');
  allowed = 0.6;
  clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx);
  const shorter = K.scaleOf(visual);
  assert(shorter < 0.9, 'contact shortens the wing at once, scale ' + shorter);
  assert(K.inspect().whisker.contact === true && Math.abs(K.inspect().whisker.ratio - 0.6) < 1e-9, 'the whisker state is inspectable');
  allowed = 1;
  clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx);
  assert(K.inspect().whisker.ratio < 1, 'lengthening is eased, not instant');
  allowed = 0.6; clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx);
  const hold = K.inspect().whisker.ratio; allowed = 0; clock += 20; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx);
  assert(K.inspect().whisker.ratio > 0 && K.inspect().whisker.ratio < hold, 'shortening is eased too: a sudden contact does not snap the wing');
  allowed = 0; for (let n = 0; n < 3; n++) { clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx); }
  assert(Math.abs(K.scaleOf(visual) - K.getSettings().keys.at(-1).reach) < 1e-6, 'a hand over the body floors at the tucked key');
  { // A contact that flickers every frame (camera turning the portrait plane under the wing) must not make the wing twitch.
    let flip = false; global.HobunjiWingWhisker = { spineFraction: () => ({ fraction: (flip = !flip) ? 1 : 0.3, contact: flip }) };
    K.configure({ whisker: { smoothSeconds: 0.15, retractPerSecond: 20, extendPerSecond: 20 } });
    const seen = [];
    for (let n = 0; n < 60; n++) { clock += 16; K.measureWhisker(visual, ctx); K.setReach(visual, 9, ctx); if (n > 30) seen.push(K.inspect().whisker.ratio); }
    const span = Math.max(...seen) - Math.min(...seen);
    assert(span < 0.12, 'flickering contact is averaged, not followed: span ' + span);
    K.configure({ whisker: { smoothSeconds: 0.15, retractPerSecond: 7, extendPerSecond: 2.5 } });
  }
  global.HobunjiWingWhisker = { spineFraction: () => null }; // No portrait yet: the distance rule.
  K.configure({ whisker: { enabled: true } });
  clock += 100; K.measureWhisker(visual, ctx); K.setReach(visual, 5, ctx);
  assert(Math.abs(K.scaleOf(visual) - 1) < 1e-6 && K.inspect().whisker === null, 'falls back to the distance rule without a portrait');
  K.configure({ whisker: { enabled: false } });
  delete global.HobunjiWingWhisker;
}
console.log('kenkari wing shape keys ok');
