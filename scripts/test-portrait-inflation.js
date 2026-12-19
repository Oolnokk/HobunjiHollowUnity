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
// Item-level default, species variants and behind images.
assert.equal(I.registerCosmeticJson({ inflation: { scale: 1.2, falloff: 0.8 }, parts: {}, speciesVariants: {
  a: { parts: { head: { layers: { front: { image: { url: './x/hood_a.png' }, behindImage: { url: './x/hood_a-behind.png' } },
    trim: { image: { url: './x/hood_trim.png' }, inflation: { add: 0.02 } } } } } } } }), 3);
assert.deepEqual(JSON.parse(JSON.stringify(I.effective('hood_a-behind.png', 'inflate'))), { scale: 1.2, seam: 1, falloff: 0.8, add: 0 });
assert.equal(I.effective('hood_trim.png', 'inflate').add, 0.02);
assert.equal(I.effective('hood_trim.png', 'inflate').scale, 1.2, 'layer spec merges over the item default');
assert.equal(I.registerCosmeticJson({ slot: 'overwear', parts: { torso: { layers: { front: { image: { url: './x/cloak_front.png' } } } } } }), 1);
assert.equal(I.effective('cloak_front.png', 'inflate').add, 0.15, 'thin overwear (the slot default) is 15% additive');
assert.equal(I.registerCosmeticJson({ slot: 'pauldron', parts: { torso: { layers: { front: { image: { url: './x/pd_front.png' } } } } } }, './config/cosmetics/x/pd.json'), 1);
assert.equal(I.effective('pd_front.png', 'inflate').add, 0.25, 'pauldrons 25%');
assert.equal(JSON.stringify(I.spriteSources('pd_front')), '["./config/cosmetics/x/pd.json"]', 'the item file a sprite came from is remembered');
assert.equal(I.registerCosmeticJson({ slot: 'hairSide', parts: { head: { layers: { front: { image: { url: './x/plain_braid.png' } } } } } }, './h.json'), 0);
assert.equal(JSON.stringify(I.spriteSources('plain_braid')), '["./h.json"]', 'even without inflation data');
assert.equal(I.registerCosmeticJson({ type: 'appearance', parts: { head: { inflation: { add: 0.3 }, image: { url: './x/beard_part.png' } } } }, './b.json'), 1, 'appearance cosmetics: image on the part');
assert.equal(I.effective('beard_part.png', 'flat', 'facialHair').add, 0.3);
assert.equal(I.registerCosmeticJson({ slot: 'overwear', inflation: { add: 0.1 }, parts: { torso: { layers: { front: { image: { url: './x/thin_front.png' } } } } } }), 1);
assert.equal(I.effective('thin_front.png', 'inflate').add, 0.1, 'item data overrides the standard');
assert.equal(I.effective('pants', 'inflate').add, 0.2, 'pants garment 20%');
assert.equal(I.registerCosmeticJson({ slot: 'pants', parts: { legs: { layers: { front: { image: { url: './x/p_front.png' } } } } } }), 1);
assert.equal(I.effective('p_front.png', 'inflate').add, 0.2);
assert.equal(I.registerCosmeticJson({ slot: 'torso', parts: { torso: { layers: { front: { image: { url: './x/t_front.png' } } } } } }), 1);
assert.equal(I.effective('t_front.png', 'inflate').add, 0.1, 'torso clothing 10%');
assert.equal(I.effective('beard_x.png', 'flat', 'facialHair').add, 0.25, 'facial hair 25%');
assert.equal(I.effective('braid_x.png', 'inflate', 'sideHair').add, 0, 'side hair offset defaults to 0');
I.setParams({ sideHairAdd: 0.05, beardAdd: 0.2 });
assert.equal(I.effective('braid_x.png', 'inflate', 'sideHair').add, 0.05, 'side hair offset on top of what it inherits');
assert.equal(I.effective('beard_x.png', 'flat', 'facialHair').add, 0.2, 'beard offset');
I.setParams({ sideHairAdd: 0, beardAdd: 0.25 });
assert.equal(I.effective('fringe_x.png', 'flat', 'frontHair').add, 0);
assert.equal(I.effective('ponytail_x.png', 'flat', 'backHair').add, 0);
I.setSpriteInflation('beard_x', { mode: 'flat', add: 0.1 });
assert.equal(I.effective('beard_x.png', 'flat', 'facialHair').add, 0.1, 'item data overrides the role default');
assert.equal(I.effective('anything.png', 'flat', null).add, 0);
assert.equal(I.getParams().headAdd, 0.05, 'the base head is 5% over the body by default');
assert.equal(I.effective('head_m.png', 'flat', 'head').add, 0.05, 'head role takes headAdd');
assert.equal(I.effective('mouth_open.png', 'flat', null).add, 0, 'expressions add nothing of their own: they stack on the head under them');
assert.equal(I.effective('torso_m.png', 'flat', null).add, 0, 'other body sprites stay');
I.setSpriteInflation('ponytail_y', { add: 0.25, addSide: 'rear' }); I.setSpriteInflation('fringe_y', { add: 0.25, addSide: 'front' });
assert.equal(I.effective('ponytail_y.png', 'flat', 'backHair', 1).add, 0.25, 'back hair adds on the rear half');
assert.equal(I.effective('ponytail_y.png', 'flat', 'backHair', 0).add, 0, 'and not on the front half');
assert.equal(I.effective('fringe_y.png', 'flat', 'frontHair', 0).add, 0.25, 'front hair adds on the front half');
assert.equal(I.effective('fringe_y.png', 'flat', 'frontHair', 1).add, 0, 'and not on the rear half');
const cfg = {}; vm.runInNewContext(fs.readFileSync(__dirname + '/../docs/config/scratchbones-config.js', 'utf8'), { window: cfg, globalThis: cfg });
assert.ok(I.registerBehindView(cfg.SCRATCHBONES_CONFIG) >= 2, 'behind-view hair replacements carry their inflation');
assert.equal(I.effective('cosmetics/appearance/shared/longponytail-behind.png', 'flat', 'backHair', 1).add, 0.25, 'the rear ponytail sprite adds 25% on the rear');
const cosmetics = __dirname + '/../docs/config/cosmetics/';
for (const [file, add, side] of [['clothes/masks/festivalmask_grehlr.json', 0.25], ['clothes/masks/hachutu_binding_mask_ii.json', 0.25], ['fur_hood.json', 0.2], ['simple_hood.json', 0.2],
  ['appearance/mao-ao/long_ponytail.json', 0.25, 'rear'], ['appearance/tletingan/forwardtuft_long.json', 0.25, 'front']]) {
  const spec = JSON.parse(fs.readFileSync(cosmetics + file, 'utf8')).inflation;
  assert.ok(spec && spec.add === add && spec.addSide === side, file + ' carries its authored add: ' + JSON.stringify(spec));
}
console.log('portrait inflation: item data registration passed');

// Samplers: the CPU surface copy answers hand/pet/seated queries with the depth the vertex shader draws.
{
  const ctx2 = Object.assign({}, ctx); // Fresh module instance so earlier overrides and traces do not interfere.
  const c2 = { console, performance, URLSearchParams, Math, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint8ClampedArray, WeakMap, WeakSet, Map, Number, JSON, String, Array, Object, Error, Promise };
  c2.globalThis = c2; c2.window = c2; vm.createContext(c2);
  vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/portrait-inflation.js', 'utf8'), c2);
  const J = c2.HobunjiPortraitInflation;
  class Vec4 { constructor() { this.x = this.y = this.z = this.w = 0; } set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } clone() { return Object.assign(new Vec4(), this); } }
  class DataTexture { constructor(data, w, h) { this.image = { data, width: w, height: h }; } dispose() {} }
  const THREE = { DataTexture, Vector4: Vec4, RGBAFormat: 1, HalfFloatType: 2, UnsignedByteType: 3, LinearFilter: 4, NearestFilter: 5, ClampToEdgeWrapping: 6, DataUtils: { toHalfFloat: v => v } };
  const W = 64, H = 64, rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, on = x >= 8 && x < 56 && y >= 8 && y < 56; rgba[i] = rgba[i + 1] = rgba[i + 2] = 200; rgba[i + 3] = on ? 255 : 0; }
  const canvas = { width: W, height: H, getContext: () => ({ getImageData: () => ({ data: rgba }) }) };
  const map = { image: canvas, version: 1, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } };
  const mat = { map, onBeforeCompile() {}, customProgramCacheKey() { return ''; }, clone() { return Object.assign({}, this); } };
  const mesh = { material: [mat] };
  J.setParams({ enabled: true });
  assert.equal(J.attach(THREE, mesh, { width: 1, height: 1 }), true);
  assert.equal(J.offsetZ(mesh, 0, 0), 0, 'before the first draw there is no surface');
  const shader = { vertexShader: '#include <begin_vertex>\n#include <skinning_vertex>\n#include <project_vertex>', uniforms: {} };
  mat.onBeforeCompile(shader);
  assert.ok(shader.vertexShader.includes('texture2D( hobunjiInflateTex, vMapUv )'));
  void shader.uniforms.hobunjiInflateTex.value; // The first draw builds the textures (refresh).
  const centre = J.offsetZ(mesh, 0, 0), edge = J.offsetZ(mesh, 0.46, 0), outside = J.offsetZ(mesh, 0.62, 0);
  const p = J.getParams(), fall = p.falloff * p.falloffScale * H / 200; // Body sprite: shared uniform settings.
  const expected = J.depthFor(25, 1000, [p.front * p.scale, 1, fall]); // Centre pixel is ~25 px from the nearest transparent pixel.
  assert.ok(Math.abs(centre - expected) < 0.1 * expected, 'centre matches the shader formula: ' + centre + ' vs ' + expected);
  assert.ok(edge < centre * 0.6, 'near the silhouette it is lower');
  assert.ok(outside < 1e-4, 'outside the sprite it is flat');
  assert.equal(J.stateKey(mesh) > 0, true);
  const key = J.stateKey(mesh); J.setParams({ front: 0.2 });
  assert.notEqual(J.stateKey(mesh), key, 'settings change invalidates samplers');
  assert.ok(J.offsetZ(mesh, 0, 0) > centre * 1.5, 'new amount reaches the sampler without a rebuild');
  J.setParams({ enabled: false });
  assert.equal(J.offsetZ(mesh, 0, 0), 0);
  void ctx2;
  console.log('portrait inflation: sampler copy matches the drawn surface');
}

// Side hair inherits the surface it lies on, then its own shelf ramps in from its edges.
{
  const c4 = { console, performance, URLSearchParams, Math, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint8ClampedArray, WeakMap, WeakSet, Map, Set, Number, JSON, String, Array, Object, Error, Promise };
  c4.globalThis = c4; c4.window = c4; vm.createContext(c4);
  vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/portrait-inflation.js', 'utf8'), c4);
  const Q = c4.HobunjiPortraitInflation;
  class DataTexture { constructor(data, w, h) { this.image = { data, width: w, height: h }; } dispose() {} }
  const THREE = { DataTexture, RGBAFormat: 1, HalfFloatType: 2, LinearFilter: 4, ClampToEdgeWrapping: 6, DataUtils: { toHalfFloat: v => v } };
  const W = 128, H = 128, rgba = new Uint8ClampedArray(W * H * 4), owner = new Int32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, body = x >= 8 && x < 120 && y >= 8 && y < 120, braid = body && x >= 54 && x < 74, line = braid && (x === 54 || x === 73);
    const v = line ? 0 : 200; rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = body ? 255 : 0; owner[i] = braid ? 2 : body ? 1 : 0;
  }
  const canvas = { width: W, height: H, getContext: () => ({ getImageData: () => ({ data: rgba }) }) };
  canvas.hobunjiTraceSource = canvas;
  Q.noteTrace(canvas, { width: W, height: H, keys: ['skin.png', 'braid.png'], kinds: ['flat', 'inflate'], roles: [null, 'sideHair'], owner, ready: true });
  const mat = { map: { image: canvas, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } };
  const mesh = { material: [mat] };
  Q.setParams({ enabled: true });
  Q.attach(THREE, mesh, { width: 1, height: 1 });
  const shader = { vertexShader: '#include <begin_vertex>\n#include <skinning_vertex>\n#include <project_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} };
  mat.onBeforeCompile(shader); void shader.uniforms.hobunjiInflateTex.value;
  const z = x => Q.offsetZ(mesh, x / W - 0.5, 0); // Along the middle row, x in image pixels.
  const beside = z(50), edge = z(55), mid = z(64), far = z(30);
  assert.ok(Math.abs(edge - beside) < 0.25 * beside, 'the braid starts at the height of the face beside it: ' + edge + ' vs ' + beside);
  assert.ok(mid > beside * 1.05, 'and ramps up to its own shelf on top: ' + mid + ' vs ' + beside);
  assert.ok(beside > far * 0.5, 'the face around the braid does not crease at its outline: ' + beside + ' vs ' + far);
  Q.setParams({ hairBlend: 0 }); void shader.uniforms.hobunjiInflateTex.value;
  assert.ok(Q.offsetZ(mesh, 55 / W - 0.5, 0) > edge, 'blend 0: a step at the braid edge');
  Q.setParams({ hairInherit: false, hairBlend: 10 }); void shader.uniforms.hobunjiInflateTex.value;
  assert.ok(Q.offsetZ(mesh, 50 / W - 0.5, 0) < beside, 'without inheritance the outline creases the face again');
  console.log('portrait inflation: hair inherits the surface under it passed');
}

// Animal cards multiply the shared amount (not the authored additive).
{
  const c3 = { console, performance, URLSearchParams, Math, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint8ClampedArray, WeakMap, WeakSet, Map, Number, JSON, String, Array, Object, Error, Promise };
  c3.globalThis = c3; c3.window = c3; vm.createContext(c3);
  vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/portrait-inflation.js', 'utf8'), c3);
  const K = c3.HobunjiPortraitInflation;
  // Default: the card shelf (distance from seams). Every cell levels at cardDepth after cardShelf px.
  const P0 = K.getParams(), shelfRow = K.rowsFor({ side: 0, height: 1, card: true, keys: [], kinds: [], imgH: 200 });
  assert.ok(Math.abs(shelfRow[0] - P0.cardDepth) < 1e-6 && shelfRow[2] === P0.cardShelf && shelfRow[3] === P0.cardShelf, 'card shelf row');
  assert.ok(Math.abs(K.depthFor(50, 50, [shelfRow[0], shelfRow[1], shelfRow[2], shelfRow[3]], 1) - P0.cardDepth) < 1e-6, 'a broad cell levels at cardDepth');
  assert.ok(Math.abs(K.depthFor(P0.cardShelf + 1, P0.cardShelf + 1, [shelfRow[0], shelfRow[1], shelfRow[2], shelfRow[3]], 1) - P0.cardDepth) < 1e-6, 'so does a narrow one, one shelf in');
  // Clothing shelf: a broad and a shelf-wide cell reach the same plateau.
  const cloth = K.rowsFor({ side: 0, height: 1, keys: ['coat.png'], kinds: ['inflate'], imgH: 200 }).slice(4, 8);
  assert.ok(Math.abs(K.depthFor(80, 80, cloth, P0.plateau) - K.depthFor(80, P0.shelf + 1, cloth, P0.plateau)) < 1e-9, 'clothing plateau ignores cell size');
  K.setParams({ cardShelf: 40 }); // Off: the older cardScale / cardFalloff curve.
  assert.equal(K.getParams().cardScale, 12);
  assert.equal(K.getParams().scale * K.getParams().cardScale, 12, 'card depth unchanged from 3x height x 4');
  assert.equal(K.rowsFor({ side: 0, height: 1, card: true, keys: [], kinds: [], imgH: 200 })[2], K.getParams().falloff * 3, 'cards keep the 300% falloff');
  assert.equal(K.setParams({ cardScale: 99 }).cardScale, 12, 'clamped');
  assert.equal(K.setParams({ cardScale: 2 }).cardScale, 2);
  const rows = K.rowsFor({ side: 0, height: 1, card: true, keys: [], kinds: [], imgH: 200 }), body = K.rowsFor({ side: 0, height: 1, keys: [], kinds: [], imgH: 200 });
  assert.ok(Math.abs(rows[0] - 2 * body[0]) < 1e-9, 'card amount is cardScale x the body amount');
  K.setSpriteInflation('furry', { add: 0.05 });
  const withAdd = K.rowsFor({ side: 0, height: 1, card: true, keys: ['furry.png'], kinds: ['flat'], imgH: 200 });
  assert.ok(Math.abs(withAdd[4] - (rows[0] + 0.05)) < 1e-6, 'additive is not multiplied ' + withAdd[4] + ' ' + rows[0]);
  console.log('portrait inflation: animal card multiplier passed');
}

// Pants hems: flatDepth replaces the inflation with one constant thickness near the cuff, still closed at the outline.
{
  const c5 = { console, performance, URLSearchParams, Math, Float32Array, Uint8Array, Uint16Array, Int32Array, Uint8ClampedArray, WeakMap, WeakSet, Map, Set, Number, JSON, String, Array, Object, Error, Promise };
  c5.globalThis = c5; c5.window = c5; vm.createContext(c5);
  vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/portrait-inflation.js', 'utf8'), c5);
  const Q = c5.HobunjiPortraitInflation;
  class DataTexture { constructor(data, w, h) { this.image = { data, width: w, height: h }; } dispose() {} }
  const THREE = { DataTexture, RGBAFormat: 1, HalfFloatType: 2, LinearFilter: 4, ClampToEdgeWrapping: 6, DataUtils: { toHalfFloat: v => v } };
  const W = 128, H = 128, rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x, on = x >= 24 && x < 104 && y >= 8 && y < 120; rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 200; rgba[i * 4 + 3] = on ? 255 : 0; }
  const canvas = { width: W, height: H, getContext: () => ({ getImageData: () => ({ data: rgba }) }) };
  const make = sign => ({ map: { image: canvas, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } });
  const hem = (x, y) => ({ depth: 0.3, mask: y > 0.8 ? 1 : 0 }); // Image y from the top: the bottom fifth is the hem.
  Q.setParams({ enabled: true });
  const front = make(), rear = make();
  Q.attachMaterial(THREE, front, { height: 1, early: true, defaultKind: 'inflate', defaultKey: 'pants', flatDepth: hem });
  Q.attachMaterial(THREE, rear, { height: 1, early: true, defaultKind: 'inflate', defaultKey: 'pants', sign: -1, inside: -1, flatDepth: hem });
  const at = (m, x, yTop) => { const shader = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; m.onBeforeCompile(shader); void shader.uniforms.hobunjiInflateTex.value;
    const d = Q.stateOf(m).depth, c = Math.floor(x * 128), r = Math.floor((1 - yTop) * 128); return d[r * 128 + c]; };
  const flatMid = at(front, 0.5, 0.86), flatSide = at(front, 0.33, 0.86), above = at(front, 0.5, 0.5), outside = at(front, 0.1, 0.86);
  assert.ok(Math.abs(flatMid - 0.3) < 0.01 && Math.abs(flatSide - 0.3) < 0.03, 'the hem is flat at the given thickness: ' + flatMid + ', ' + flatSide);
  assert.ok(outside < 0.01, 'and still closed at the outline (no gap between the shells): ' + outside);
  assert.ok(Math.abs(above - 0.3) > 0.01, 'above the hem the regular inflation is untouched: ' + above);
  assert.ok(Math.abs(at(rear, 0.5, 0.86) + 0.3) < 0.01, 'the rear shell mirrors it toward -z');
  const shader = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; rear.onBeforeCompile(shader);
  assert.ok(/if \( gl_FrontFacing \) diffuseColor/.test(shader.fragmentShader), 'inside -1 blackens front faces of the rear shell');
  // A rear shell that shares the front's measured surface: no second measure, the same surface mirrored, its own hem.
  const front2 = make(), shared = make(), deep = (x, y) => ({ depth: 0.5, mask: y > 0.8 ? 1 : 0 }); // Attached together, as the pants do.
  Q.attachMaterial(THREE, front2, { height: 1, early: true, defaultKind: 'inflate', defaultKey: 'pants', flatDepth: hem });
  Q.attachMaterial(THREE, shared, { height: 1, early: true, defaultKind: 'inflate', defaultKey: 'pants', sign: -1, inside: -1, flatDepth: deep, shareFrom: front2 });
  const s0 = Q.debug().shared;
  assert.ok(Math.abs(at(shared, 0.5, 0.5) + above) < 1e-6, 'the sharing shell is the front surface mirrored: ' + at(shared, 0.5, 0.5) + ' vs ' + above);
  assert.ok(Math.abs(at(shared, 0.5, 0.86) + 0.5) < 0.01, 'with its own hem thickness');
  assert.ok(Q.debug().shared === s0 + 1 && Math.abs(at(front2, 0.5, 0.86) - 0.3) < 0.01, 'and it reused the front measure, which keeps its own hem');
  const builds = Q.debug().builds; Q.setFlatDepth(front2, deep); at(front2, 0.5, 0.86);
  assert.ok(Q.debug().builds === builds + 1 && Q.debug().shared === s0 + 2, 'a hem refit alone reuses the shell\'s own measure');
  assert.ok(Q.setFlatDepth(front, null) && !Q.stateOf(front).flatDepth, 'setFlatDepth clears it');
  console.log('portrait inflation: flat pants hem passed');
  // A shoulder pet's split frame: a card showing only the left half, measured from the combined silhouette, keeps its depth at
  // the split line (one dome) instead of closing there.
  const full = new Uint8ClampedArray(W * H * 4), halfPx = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4, on = x >= 16 && x < 112 && y >= 16 && y < 112; full[i] = full[i + 1] = full[i + 2] = halfPx[i] = halfPx[i + 1] = halfPx[i + 2] = 200; full[i + 3] = on ? 255 : 0; halfPx[i + 3] = on && x < 64 ? 255 : 0; }
  let drawn = null;
  c5.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage(src) { drawn = src; }, getImageData: () => ({ data: drawn.pixels }) }) }) };
  const leftCanvas = { width: W, height: H, getContext: () => ({ getImageData: () => ({ data: halfPx }) }) }, combined = { width: W, height: H, pixels: full };
  const card = () => ({ map: { image: leftCanvas, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } });
  const own = card(), sharedDome = card();
  Q.attachMaterial(THREE, own, { height: 1, side: 0, sign: 1, card: true }); Q.attachMaterial(THREE, sharedDome, { height: 1, side: 0, sign: 1, card: true });
  sharedDome.map.userData.hobunjiInflationMeasure = combined;
  const atCard = (m, x, y) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; m.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(m).depth[Math.floor((1 - y) * 128) * 128 + Math.floor(x * 128)]; };
  const ownSeam = atCard(own, 0.49, 0.5), sharedSeam = atCard(sharedDome, 0.49, 0.5), middle = atCard(sharedDome, 0.3, 0.5);
  assert.ok(ownSeam < 0.25 * middle, 'measured alone, the half closes at the split line: ' + ownSeam);
  assert.ok(sharedSeam > 0.8 * middle, 'measured from the combined silhouette, it stays full there: ' + sharedSeam + ' vs ' + middle);
  delete c5.document;
  console.log('portrait inflation: split shoulder frame shares one dome passed');
  // Layering: a torso body piece sets the level (species offset), a tunic and a poncho each add on whatever is under them.
  {
    const N = 128, px = new Uint8ClampedArray(N * N * 4);
    for (let i = 0; i < N * N; i++) { const x = i % N, y = (i - x) / N, on = x >= 4 && x < 124 && y >= 4 && y < 124; px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 200; px[i * 4 + 3] = on ? 255 : 0; }
    const img = { width: N, height: N, getContext: () => ({ getImageData: () => ({ data: px }) }) };
    const owner = new Int32Array(N * N), cover = [1, 2, 3].map(() => new Uint32Array(N * N / 32));
    const setCover = (id, x, y) => { const t = y * N + x; cover[id - 1][t >> 5] |= 1 << (t & 31); };
    for (let y = 4; y < 124; y++) for (let x = 4; x < 124; x++) {
      setCover(1, x, y); let top = 1; // torso everywhere
      if (x < 64) { setCover(2, x, y); top = 2; } // tunic on the left
      if (y < 64) { setCover(3, x, y); top = 3; } // poncho on the top half (image y from the top)
      owner[y * N + x] = top;
    }
    const trace = { width: N, height: N, keys: ['torso_x.png', 'tunic_x.png', 'poncho_x.png'], kinds: ['flat', 'inflate', 'inflate'], roles: ['torso', null, null], owner, cover, coverSize: N, species: 'testkin', ready: true };
    Q.noteTrace(img, trace); img.hobunjiTraceSource = img;
    Q.setSpriteInflation('tunic_x', { add: 0.1 }); Q.setSpriteInflation('poncho_x', { add: 0.15 });
    Q.setSpeciesBodyOffsets('testkin', { torso: 0.02 });
    const m = { map: { image: img, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } };
    Q.attachMaterial(THREE, m, { height: 1, side: 0, sign: 1 });
    const depthAt = (x, yTop) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; m.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(m).depth[(N - 1 - yTop) * N + x]; };
    const tl = depthAt(32, 32), tr2 = depthAt(96, 32), bl = depthAt(32, 96), br = depthAt(96, 96);
    assert.ok(tl > tr2 && tr2 > bl && bl > br, 'poncho over tunic > poncho > tunic > torso: ' + [tl, tr2, bl, br].map(v => v.toFixed(3)));
    // Interior levels: torso 10% front + 2% species = 0.12 (full dome); tunic 10% x plateau 0.25 = 0.025; poncho 15% x 0.25 = 0.0375.
    assert.ok(Math.abs(br - 0.12) < 0.01, 'bare torso at its species level: ' + br.toFixed(3));
    assert.ok(Math.abs(bl - br - 0.025) < 0.006 && Math.abs(tr2 - br - 0.0375) < 0.006, 'tunic and poncho each rise by their own additive on the torso: ' + (bl - br).toFixed(4) + ', ' + (tr2 - br).toFixed(4));
    assert.ok(Math.abs((tl - tr2) - (bl - br)) < 0.006, 'the hidden tunic still lifts the poncho by its own level: ' + (tl - tr2).toFixed(4));
    Q.setSpeciesBodyOffsets('testkin', { torso: 0.08 });
    const br2 = depthAt(96, 96), tl2 = depthAt(32, 32);
    assert.ok(Math.abs(br2 - br - 0.06) < 0.02 && Math.abs(tl2 - tl - 0.06) < 0.02, 'the species torso offset lifts everything on it: ' + (br2 - br).toFixed(3) + ', ' + (tl2 - tl).toFixed(3));
    { // The baked shading (G) never darkens the interior past shadeDark; only the rim at the outline goes further.
      // The stub toHalfFloat is the identity, so a Uint16 bake would wrap negatives to 0: bake into floats instead.
      const st = Q.stateOf(m); st.baked = new Float32Array(N * N * 4); Q.setParams({ shadeDark: 0.15 }); depthAt(32, 32); let darkest = 0;
      for (let r = 12; r < N - 12; r++) for (let c = 12; c < N - 12; c++) darkest = Math.min(darkest, st.baked[(r * N + c) * 4 + 1]);
      assert.ok(darkest < -0.01 && darkest >= -Q.getParams().shadeDark - 1e-6, 'interior shading floor: ' + darkest);
      Q.setParams({ shadeDark: 0 }); depthAt(32, 32); let d0 = 0;
      for (let r = 12; r < N - 12; r++) for (let c = 12; c < N - 12; c++) d0 = Math.min(d0, Q.stateOf(m).baked[(r * N + c) * 4 + 1]);
      assert.ok(d0 >= -1e-6, 'shadeDark 0: the shading only ever lightens: ' + d0);
      Q.setParams({ shadeDark: 0.15 });
    }
    Q.setSpeciesBodyOffsets('testkin', null);
    console.log('portrait inflation: clothing stacks on the species body passed');
    // Simple mode: only overwear and pauldrons rise. The torso and the tunic go flat; the poncho (tagged overwear) keeps its
    // additive on the now-flat body, and so does a pauldron. No rim on the flat part.
    trace.roles = ['torso', null, 'overwear']; Q.noteTrace(img, trace);
    Q.setParams({ mode: 'simple' });
    assert.ok(Q.mode() === 'simple' && Q.inflates('overwear') && Q.inflates('pauldron') && !Q.inflates('pants') && !Q.inflates('card') && Q.inflates('portrait'), 'simple mode: what inflates');
    const sBr = depthAt(96, 96), sBl = depthAt(32, 96), sTr = depthAt(96, 32), sTl = depthAt(32, 32);
    assert.ok(Math.abs(sBr) < 1e-6 && Math.abs(sBl) < 1e-6, 'torso and tunic are flat: ' + sBr + ', ' + sBl);
    assert.ok(Math.abs(sTr - 0.0375) < 0.006 && Math.abs(sTl - 0.0375) < 0.006, 'the poncho rises by its own additive on the flat body: ' + sTr.toFixed(4) + ', ' + sTl.toFixed(4));
    const sg = Q.stateOf(m).baked; let flatShade = 0;
    for (let r = 0; r < 52; r++) for (let c = 0; c < N; c++) flatShade = Math.min(flatShade, sg[(r * N + c) * 4 + 1]); // Bottom rows (texture y up): torso/tunic, clear of the crease shadow at the poncho hem.
    assert.ok(flatShade > -1e-6, 'no rim or shading on the flat part: ' + flatShade);
    trace.roles = ['torso', null, null]; Q.noteTrace(img, trace);
    const none = depthAt(32, 32), b0 = Q.debug().builds;
    assert.ok(Math.abs(none) < 1e-6 && Q.stateOf(m).baked.every((v, i) => i % 4 !== 1 || v === 0), 'no garment: the whole portrait is flat and unshaded: ' + none);
    trace.roles = ['torso', null, 'pauldron']; Q.noteTrace(img, trace);
    const soloLvl = 0.15 * 0.25; // poncho_x add x plateau
    assert.ok(Math.abs(depthAt(96, 32) - soloLvl) < 0.002, 'pauldrons rise to their additive x plateau in simple mode: ' + depthAt(96, 32).toFixed(4));
    // A pauldron over an overwear: the tunic slot becomes the overwear (left half) and the poncho slot the pauldron (top half). The
    // pauldron is not stacked on the overwear: the same full height over it and past it, and a sheer step at its own edge.
    trace.roles = ['torso', 'overwear', 'pauldron']; Q.noteTrace(img, trace);
    const pOver = depthAt(32, 32), pPast = depthAt(96, 32), wearLvl = 0.1 * 0.25; // tunic_x add 0.1 x plateau
    assert.ok(Math.abs(pOver - soloLvl) < 0.002 && Math.abs(pPast - soloLvl) < 0.002, 'the pauldron stands on its own, not on the overwear: ' + pOver.toFixed(4) + ', ' + pPast.toFixed(4));
    const edgeIn = depthAt(32, 62), edgeOut = depthAt(32, 66); // Two texels either side of the pauldron's lower edge (image y 64).
    assert.ok(Math.abs(edgeIn - soloLvl) < 0.002 && Math.abs(edgeOut - wearLvl) < 0.004 && edgeIn > edgeOut, 'a sheer step at its edge, no ramp into the overwear: ' + edgeIn.toFixed(4) + ' -> ' + edgeOut.toFixed(4));
    trace.roles = ['torso', 'overwear', 'mask']; Q.noteTrace(img, trace);
    assert.ok(Math.abs(depthAt(32, 62) - soloLvl) < 0.002 && Math.abs(depthAt(32, 66) - wearLvl) < 0.004, 'face masks the same: ' + depthAt(32, 62).toFixed(4));
    // At the avatar's outline (image y 4) the pauldron closes smoothly, to meet its own sprite on the other face, over its shelf.
    assert.ok(depthAt(32, 5) < 0.5 * soloLvl && Math.abs(depthAt(32, 14) - soloLvl) < 0.002, 'smooth at the avatar outline: ' + depthAt(32, 5).toFixed(4) + ' .. ' + depthAt(32, 14).toFixed(4));
    { // Two planes: the inflating plane shows only the pauldron (top half); with the whole avatar as its outline, its lower edge (the
      // plane's edge, not the avatar's) stays a sheer step while the top (the avatar's edge) stays smooth.
      const part = new Uint8ClampedArray(px); for (let i = 0; i < N * N; i++) if (Math.floor(i / N) >= 64) part[i * 4 + 3] = 0;
      const pimg = { width: N, height: N, getContext: () => ({ getImageData: () => ({ data: part }) }) };
      pimg.hobunjiTraceSource = img; pimg.hobunjiInflationOutline = img;
      c5.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: px }) }) }) }; // readPixelsAs(outline) -> the whole avatar.
      const pm = { map: { image: pimg, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } };
      Q.attachMaterial(THREE, pm, { height: 1, side: 0, sign: 1 });
      const pAt = (x, yTop) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; pm.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(pm).depth[(N - 1 - yTop) * N + x]; };
      assert.ok(Math.abs(pAt(32, 62) - soloLvl) < 0.002 && pAt(32, 5) < 0.5 * soloLvl, 'plane edge sheer, avatar edge smooth: ' + pAt(32, 62).toFixed(4) + ', ' + pAt(32, 5).toFixed(4));
      delete c5.document;
    }
    // Hoods: their own additive (poncho_x 0.15 here), stacked on the overwear where it lies under the hood (the left half) and on the
    // flat body elsewhere.
    trace.roles = ['torso', 'overwear', 'hood']; Q.noteTrace(img, trace);
    const hoodOver = depthAt(32, 32), hoodBare = depthAt(96, 32);
    assert.ok(Math.abs(hoodBare - soloLvl) < 0.004 && Math.abs(hoodOver - soloLvl - wearLvl) < 0.006, 'hoods: their own height, additive to the overwear or to nothing: ' + hoodOver.toFixed(4) + ', ' + hoodBare.toFixed(4));
    // ...and blends into the overwear where they meet (image y 64, left half): no step, over the hair blend distance.
    const hoodEdge = depthAt(32, 63), wearEdge = depthAt(32, 64);
    assert.ok(Math.abs(hoodEdge - wearEdge) < 0.006 && Math.abs(depthAt(32, 80) - wearLvl) < 0.004, 'the hood blends into the overwear: ' + hoodEdge.toFixed(4) + ' | ' + wearEdge.toFixed(4));
    // Drawn under the overwear (the rear view draws the mask first), a mask does not lift the overwear over it.
    trace.roles = ['torso', 'mask', 'overwear']; Q.noteTrace(img, trace);
    assert.ok(Math.abs(depthAt(32, 32) - soloLvl) < 0.004, 'a mask under the overwear does not lift it: ' + depthAt(32, 32).toFixed(4) + ' vs ' + soloLvl);
    // Side hair (the top half) over an overwear (the left half): flat itself, it takes the overwear's level where the overwear lies
    // under it, stays flat beside it, and eases between the two over hairBlend.
    trace.roles = ['torso', 'overwear', 'sideHair']; Q.noteTrace(img, trace);
    const hOver = depthAt(32, 32), hPast = depthAt(100, 32), hMid = depthAt(64, 32);
    assert.ok(Math.abs(hOver - wearLvl) < 0.004 && Math.abs(hPast) < 0.002, 'side hair inherits the overwear under it and is flat elsewhere: ' + hOver.toFixed(4) + ', ' + hPast.toFixed(4));
    assert.ok(hMid > 0.2 * wearLvl && hMid < 0.8 * wearLvl, 'and blends across the overwear\'s edge: ' + hMid.toFixed(4));
    Q.setParams({ hairBlend: 0 });
    assert.ok(Math.abs(depthAt(60, 32) - wearLvl) < 0.004 && Math.abs(depthAt(68, 32)) < 0.002, 'hairBlend 0: a hard step');
    Q.setParams({ hairBlend: 10 });
    { // Hoods: a narrow band of the cell (10 px wide strip) rises nearly as high as a broad part, instead of staying low under the
      // long falloff.
      const hp = new Uint8ClampedArray(N * N * 4), hOwner = new Int32Array(N * N), hCover = [new Uint32Array(N * N / 32)];
      for (let y = 4; y < 124; y++) for (let x = 4; x < 124; x++) {
        if (!(x < 14 || x >= 40)) continue;
        const i = y * N + x; hp[i * 4] = hp[i * 4 + 1] = hp[i * 4 + 2] = 200; hp[i * 4 + 3] = 255; hOwner[i] = 1; hCover[0][i >> 5] |= 1 << (i & 31);
      }
      const himg = { width: N, height: N, getContext: () => ({ getImageData: () => ({ data: hp }) }) };
      Q.noteTrace(himg, { width: N, height: N, keys: ['hoodband_x.png'], kinds: ['inflate'], roles: ['hood'], owner: hOwner, cover: hCover, coverSize: N, species: 'testkin', ready: true }); himg.hobunjiTraceSource = himg;
      Q.setSpriteInflation('hoodband_x', { add: 0.2 });
      const hm = { map: { image: himg, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } };
      Q.attachMaterial(THREE, hm, { height: 1, side: 0, sign: 1 });
      const hAt = (x, yTop) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; hm.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(hm).depth[(N - 1 - yTop) * N + x]; };
      const band = hAt(9, 64), broad = hAt(82, 64);
      assert.ok(band > 0.75 * broad && broad > 0.04, 'a narrow hood band reaches nearly the hood\'s height: ' + band.toFixed(4) + ' vs ' + broad.toFixed(4));
    }
    { // Pauldrons on a plane of their own: on the garment plane (pauldron hidden, measured with it) the overwear carries on under the
      // pauldron instead of dipping toward its hole; on the pauldron's plane the pauldron keeps its height out to its edge.
      trace.roles = ['torso', 'overwear', 'pauldron']; Q.noteTrace(img, trace);
      const gp = new Uint8ClampedArray(px); for (let i = 0; i < N * N; i++) if (Math.floor(i / N) < 64) gp[i * 4 + 3] = 0; // Garment plane: pauldron cut out.
      const pp = new Uint8ClampedArray(px); for (let i = 0; i < N * N; i++) if (Math.floor(i / N) >= 64) pp[i * 4 + 3] = 0; // Pauldron plane: only it.
      const mk = (data, extra) => { const im = Object.assign({ width: N, height: N, getContext: () => ({ getImageData: () => ({ data }) }) }, extra); im.hobunjiTraceSource = img; return im; };
      const whole = { width: N, height: N, pixels: px };
      c5.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage(src) { this.src = src; }, getImageData() { return { data: this.src.pixels }; } }) }) };
      const gImg = mk(gp, { hobunjiInflationHide: ['pauldron'], hobunjiInflationMeasure: whole, hobunjiInflationOutline: whole });
      const pImg = mk(pp, { hobunjiInflationOwnPlane: true, hobunjiInflationOutline: whole });
      const matOf = im => { const m = { map: { image: im, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } }; Q.attachMaterial(THREE, m, { height: 1, side: 0, sign: 1 }); return m; };
      const gm = matOf(gImg), pm2 = matOf(pImg);
      const at2 = (m, x, yTop) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; m.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(m).depth[(N - 1 - yTop) * N + x]; };
      assert.ok(Math.abs(at2(gm, 32, 66) - wearLvl) < 0.004, 'garment plane: the overwear next to the pauldron keeps its height: ' + at2(gm, 32, 66).toFixed(4));
      assert.ok(Math.abs(at2(gm, 32, 40) - wearLvl) < 0.006, 'and carries on under it (out of sight): ' + at2(gm, 32, 40).toFixed(4));
      assert.ok(Math.abs(at2(pm2, 32, 63) - soloLvl) < 0.002 && at2(pm2, 32, 5) < 0.5 * soloLvl, 'pauldron plane: a cliff at its edge, smooth at the avatar outline: ' + at2(pm2, 32, 63).toFixed(4) + ', ' + at2(pm2, 32, 5).toFixed(4));
      delete c5.document;
    }
    { // Evening pass (params.smooth): a seam dent through an overwear (a black ink line at x 63-64) is shallower with it than without,
      // the level away from the dent is unchanged, and the outline stays where it was.
      const ep = new Uint8ClampedArray(px); for (let y = 4; y < 124; y++) for (const x of [63, 64]) { const i = (y * N + x) * 4; ep[i] = ep[i + 1] = ep[i + 2] = 0; }
      const eOwner = new Int32Array(N * N), eCover = [new Uint32Array(N * N / 32)];
      for (let y = 4; y < 124; y++) for (let x = 4; x < 124; x++) { const i = y * N + x; eOwner[i] = 1; eCover[0][i >> 5] |= 1 << (i & 31); }
      const eimg = { width: N, height: N, getContext: () => ({ getImageData: () => ({ data: ep }) }) };
      Q.noteTrace(eimg, { width: N, height: N, keys: ['poncho_x.png'], kinds: ['inflate'], roles: ['overwear'], owner: eOwner, cover: eCover, coverSize: N, species: 'testkin', ready: true }); eimg.hobunjiTraceSource = eimg;
      const em = { map: { image: eimg, userData: {}, matrixAutoUpdate: false, matrix: { elements: [1, 0, 0, 0, 1, 0, 0, 0, 1] } }, onBeforeCompile() {}, customProgramCacheKey() { return ''; } };
      Q.attachMaterial(THREE, em, { height: 1, side: 0, sign: 1 });
      const eAt = (x, yTop) => { const sh = { vertexShader: '#include <skinning_vertex>', fragmentShader: '#include <alphatest_fragment>', uniforms: {} }; em.onBeforeCompile(sh); void sh.uniforms.hobunjiInflateTex.value; return Q.stateOf(em).depth[(N - 1 - yTop) * N + x]; };
      Q.setParams({ smooth: 0 }); const dent0 = eAt(30, 64) - eAt(63, 64), edge0 = eAt(4, 64);
      Q.setParams({ smooth: 6 }); const dent = eAt(30, 64) - eAt(63, 64), edge = eAt(4, 64);
      assert.ok(dent0 > 0.005 && dent < 0.8 * dent0, 'the evening pass makes a seam dent shallower: ' + dent0.toFixed(4) + ' -> ' + dent.toFixed(4));
      assert.ok(Math.abs(eAt(30, 64) - 0.0375) < 0.003 && Math.abs(edge - edge0) < 1e-4, 'level and outline unchanged: ' + eAt(30, 64).toFixed(4) + ', ' + edge.toFixed(5) + ' vs ' + edge0.toFixed(5));
    }
    Q.setParams({ mode: 'full' }); trace.roles = ['torso', null, null]; Q.noteTrace(img, trace);
    assert.ok(Math.abs(depthAt(96, 96) - 0.12) > 0.05 || depthAt(96, 96) > 0.05, 'back to full: the torso dome returns');
    console.log('portrait inflation: simple mode inflates only overwear and pauldrons passed');
  }
}
