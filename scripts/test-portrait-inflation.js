'use strict';
// Game-side portrait inflation: distance fields must equal the lab's, body inflates as one with the shared
// uniform settings, clothing follows its own per-sprite mode/multipliers, expression sprites never seed seams.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const lab = require('../docs/tools/camera-geometry-lab/overwear-inflation.js');

const ctx = { console, performance, URLSearchParams, Math, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint8ClampedArray, WeakMap, WeakSet, Map, Number, JSON, String, Array, Object, Error, Promise };
ctx.globalThis = ctx; ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/portrait-inflation.js', 'utf8'), ctx);
const I = ctx.HobunjiPortraitInflation;
assert.ok(I, 'module registered');
assert.equal(I.getParams().enabled, false, 'off by default while a spike');

// Fields equal the lab's (silhouette field and ink field), including the guard band.
const w = 24, h = 20, px = new Uint8ClampedArray(w * h * 4);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const i = (y * w + x) * 4, on = x >= 2 && x < 21 && y >= 2 && y < 18 && !(x === 9 && y === 9), ink = on && (x === 11 || y === 10);
  px[i] = px[i + 1] = px[i + 2] = ink ? 0 : 230; px[i + 3] = on ? 255 : 0;
}
const mine = I.buildFields(px, w, h), sil = lab.distanceField(px, w, h, 0.35), inkF = lab.distanceField(px, w, h, 0.35, 56);
assert.equal(mine.count, sil.count);
for (let i = 0; i < sil.d.length; i++) {
  assert.ok(Math.abs(mine.sil[i] - sil.d[i]) < 1e-6, 'silhouette field ' + i);
  assert.ok(Math.abs(mine.ink[i] - inkF.d[i]) < 1e-6, 'ink field ' + i);
}
// A veto (expression sprites, silhouette-only faces) removes ink seeds but keeps the silhouette.
const noInk = I.buildFields(px, w, h, true);
assert.ok(noInk.ink.every(v => v >= 1), 'no seeds');
assert.ok(noInk.ink[10 * (w + 2) + 12] > 3, 'distance from a former seam is large');
const partial = I.buildFields(px, w, h, i => i % w === 11);
assert.ok(partial.ink[5 * (w + 2) + 12] > 0.5 && partial.sil[5 * (w + 2) + 12] > 0);

// Which sprites are expression marks.
for (const k of ['kenk_m_eye.png', 'x/blink_a.png', 'mouth_yap2.png', 'brows.png', 'a/pupil.png']) assert.ok(I.isExpression(k), k);
for (const k of ['kenk_m_eyedisks.png', 'poncho1_kenk_m.png', 'head.png', 'torso.png']) assert.ok(!I.isExpression(k), k);

// Per-sprite settings: body (kind flat) = shared uniform; clothing (kind inflate) = own mode + multipliers + add.
const P = I.getParams();
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('torso.png', 'flat'))), { scale: P.scale, seam: P.seamLevel, falloff: P.falloffScale, add: 0 });
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('poncho1_kenk_m.png', 'inflate'))), { scale: 1, seam: 1, falloff: 1, add: 0 });
I.setSpriteInflation('poncho1_kenk_m', { scale: 2, seam: 0.5, falloff: 1.5, add: 0.04 });
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('http://x/art/poncho1_kenk_m.png?v=3', 'inflate'))), { scale: 2, seam: 0.5, falloff: 1.5, add: 0.04 });
I.setSpriteInflation('poncho1_kenk_m', { mode: 'flat', add: 0.02 });
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('poncho1_kenk_m.png', 'inflate'))), { scale: 0, seam: 1, falloff: 1, add: 0.02 });
I.setSpriteInflation('tusks', { add: 0.05 });
assert.equal(I.effective('ur-head_tusks.png', 'flat').add, 0, 'fragments do not match partially');
I.setSpriteInflation('ur-head_tusks', { add: 0.05 });
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('ur-head_tusks.png', 'flat'))), { scale: P.scale, seam: P.seamLevel, falloff: P.falloffScale, add: 0.05 });
I.setSpriteInflation('poncho1_kenk_m', null);
assert.equal(I.effective('poncho1_kenk_m.png', 'inflate').scale, 1, 'override removed');

// depthFor: flat at the silhouette, seam rises less than the cell, interior plateau = full amount.
const row = [0.3, 0.2, 40];
assert.equal(I.depthFor(1, 100, row), 0);
assert.ok(Math.abs(I.depthFor(500, 1, row) - 0.3 * 0.2) < 1e-9, 'on a seam: seam level of full');
assert.ok(Math.abs(I.depthFor(500, 500, row) - 0.3) < 1e-9, 'plateau: full');

// Tracing is asked for only when enabled, only on an appearance change, and never twice for the same outfit.
const canvas = { width: 200, height: 200 }, profile = { id: 1 };
assert.equal(I.traceFor(canvas, profile, {}), null, 'disabled: no trace');
I.setParams({ enabled: true });
const t1 = I.traceFor(canvas, profile, {});
assert.ok(t1 && t1.owner.length === 40000);
t1.ready = true; I.noteTrace(canvas, t1);
assert.equal(I.traceFor(canvas, profile, {}), null, 'same outfit reuses owners');
assert.ok(I.traceFor(canvas, { id: 2 }, {}), 'new outfit traces again');
assert.equal(I.traceFor(canvas, { id: 3 }, { onlyOverwear: true }), null, 'auxiliary composites are not traced');
console.log('portrait inflation: fields match the lab, body uniform, per-sprite clothing, expression veto, trace gating passed');

// Item data: layers carrying `inflation` register under their image file name.
const registered = I.registerCosmeticJson({ parts: { torso: { layers: {
  front: { image: { url: './assets/cosmetics/clothes/overwear/anuri_poncho-front.png' }, inflation: { scale: 1.5, add: 0.03 } },
  back: { image: { url: './assets/cosmetics/clothes/overwear/anuri_poncho-back.png' } } } } } });
assert.equal(registered, 1);
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('http://h/assets/cosmetics/clothes/overwear/anuri_poncho-front.png?v=2', 'inflate'))), { scale: 1.5, seam: 1, falloff: 1, add: 0.03 });
assert.equal(I.effective('anuri_poncho-back.png', 'inflate').add, 0);
console.log('portrait inflation: item data registration passed');
