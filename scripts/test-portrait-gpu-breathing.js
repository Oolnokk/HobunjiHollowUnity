#!/usr/bin/env node
'use strict';
// GPU portrait breathing (docs/js/portrait-gpu-breathing.js) and the cached
// face variants world-portrait-life.js swaps in while it is active.
// 1. The authored default breathing decomposes into one field times a scalar,
//    and amount(t) * field reproduces BreathingComposer's 2D warp exactly.
// 2. Animations that are not one field times a scalar are refused.
// 3. The per-vertex field lands where the 2D grid warp would move that pixel.
// 4. A walking portrait recomposes only when its face changes; breathing alone
//    and repeated blinks reuse cached composites; emotes use the 2D path.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const defaultAnim = JSON.parse(read('docs/config/animations/breathing-default.json'));

// ── Real composer + GPU module in one context ──────────────────────────
const window = { location: { href: 'http://x/' }, SCRATCHBONES_CONFIG: {} };
const context = vm.createContext({ window, document: { readyState: 'complete', addEventListener() {}, createElement: () => makeCanvas() }, fetch: async () => ({ ok: true, json: async () => defaultAnim }), URL, console, setTimeout, Date });
vm.runInContext(read('docs/js/portrait-breathing.js'), context);
vm.runInContext(read('docs/js/portrait-gpu-breathing.js'), context);
const composer = window.portraitBreathingComposer;
composer.setDefault(defaultAnim);
const gpu = window.PortraitGpuBreathing;

// 1. decomposition reproduces the 2D points.
const decomp = gpu.decompose(defaultAnim);
assert(decomp, 'default breathing is one displacement field times a scalar');
assert.equal(decomp.cols, 4); assert.equal(decomp.rows, 6);
const neutral = [];
for (let r = 0; r < 6; r++) for (let c = 0; c < 4; c++) neutral.push([c / 3, r / 5]);
let maxErr = 0, maxDisp = 0;
for (let t = 0; t < 10000; t += 137) {
  const points = composer.getInterpolatedPoints('any', 'm', t, 0, 'seat');
  const amount = gpu.amountAt(decomp, t);
  points.forEach(([x, y], i) => {
    maxErr = Math.max(maxErr, Math.abs(x - neutral[i][0] - amount * decomp.field[i * 2]), Math.abs(y - neutral[i][1] - amount * decomp.field[i * 2 + 1]));
    maxDisp = Math.max(maxDisp, Math.abs(x - neutral[i][0]));
  });
}
assert(maxDisp > 0.01, 'the sample actually breathes');
assert(maxErr < 1e-6, `GPU amount*field matches the 2D warp (max error ${maxErr})`);
assert.equal(gpu.decompose(defaultAnim), decomp, 'decomposition is cached per animation');

// 2. a two-direction animation cannot be one field.
const twoWay = JSON.parse(JSON.stringify(defaultAnim));
twoWay.poses[3].points = twoWay.poses[3].points.map(([x, y], i) => [x, i === 0 ? y + 0.05 : y]);
assert.equal(gpu.decompose(twoWay), null, 'non-proportional poses keep the 2D path');

// 3. field placement on a plane grid.
class BufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; }
  getX(i) { return this.array[i * this.itemSize]; }
  getY(i) { return this.array[i * this.itemSize + 1]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
}
const THREE = { BufferAttribute };
function planeGeometry(width, height, cols, rows) {
  const pos = [], uv = [], normal = [];
  for (let r = 0; r <= rows; r++) for (let c = 0; c <= cols; c++) {
    const u = c / cols, v = 1 - r / rows; // Row 0 is the canvas top.
    pos.push(-width / 2 + u * width, height / 2 - (r / rows) * height, 0);
    uv.push(u, v); normal.push(0, 0, 1);
  }
  const attributes = { position: new BufferAttribute(new Float32Array(pos), 3), uv: new BufferAttribute(new Float32Array(uv), 2), normal: new BufferAttribute(new Float32Array(normal), 3) };
  return { attributes, userData: {}, setAttribute(name, attribute) { attributes[name] = attribute; } };
}
const canvasSize = 200, modelWidth = 2, modelHeight = 2;
const rect = { x: 20, y: 40, w: 150, h: 120 }; // Body layer rect in canvas pixels.
const geometry = planeGeometry(modelWidth, modelHeight, 40, 40);
assert(gpu.buildField(THREE, geometry, decomp, rect, canvasSize, canvasSize));
const field = geometry.attributes[gpu.ATTRIBUTE];
const unitsPerPx = modelWidth / canvasSize;
// Control point (col 1, bottom row) sits at canvas px (20 + 150/3, 160) = (70, 160).
const at = (px, py) => {
  const c = Math.round(px / canvasSize * 40), r = Math.round(py / canvasSize * 40);
  return (r * 41 + c);
};
const idx = at(70, 160), cp = 5 * 4 + 1;
assert(Math.abs(field.array[idx * 2] - decomp.field[cp * 2] * rect.w * unitsPerPx) < 1e-6, 'x offset = grid delta * rect width, in model units');
assert(Math.abs(field.array[idx * 2 + 1] + decomp.field[cp * 2 + 1] * rect.h * unitsPerPx) < 1e-6, 'y offset flips (canvas y grows down, model y up)');
assert.equal(field.array[at(10, 100) * 2], 0, 'pixels outside the breathing layer rect stay put');
const top = at(70, 40);
assert(Math.abs(field.array[top * 2]) < 1e-5, 'the head end of the grid barely moves in the default animation');

// Head-weighted vertices (neck/head bones) stay still, as head layers did in 2D.
const headGeometry = planeGeometry(modelWidth, modelHeight, 40, 40);
const n = headGeometry.attributes.position.count;
const skinIndex = new Uint16Array(n * 4), skinWeight = new Float32Array(n * 4);
for (let i = 0; i < n; i++) { skinIndex.set([0, 7, 9, 1], i * 4); skinWeight.set([0.25, 0.5, 0.25, 0], i * 4); }
headGeometry.attributes.skinIndex = new BufferAttribute(skinIndex, 4);
headGeometry.attributes.skinWeight = new BufferAttribute(skinWeight, 4);
assert(gpu.buildField(THREE, headGeometry, decomp, rect, canvasSize, canvasSize, new Set([7, 9])));
assert(Math.abs(headGeometry.attributes[gpu.ATTRIBUTE].array[idx * 2] - field.array[idx * 2] * 0.25) < 1e-6, 'offset scales by the non-head skin weight');

// ── 4. world-portrait-life with the GPU path ───────────────────────────
function makeCanvas() {
  const canvas = { width: 48, height: 48, face: null };
  canvas.getContext = () => ({ clearRect() {}, drawImage(source) { canvas.face = source.face; } });
  return canvas;
}
const renders = [], uploads = [];
let blinkNow = false, incomplete = false, clockMs = 1e6;
const plane = { isSkinnedMesh: true, geometry: planeGeometry(1, 1, 8, 8), material: [{}, {}], userData: {} };
const avatar = { group: { userData: { frontTexture: {}, speciesId: 'mao', gender: 'm', neckRig: { available: true, skinnedPlane: plane } } }, frontCanvas: makeCanvas(), profile: {}, generation: 1 };
window.THREE = THREE;
window.PortraitBlink = { shouldRender: () => blinkNow };
window.NpcAvatarPreview = { renderProfileToCanvas(canvas, profile, options) {
  const fixed = options.breathingComposer;
  if (options.seatId !== 'player') return Promise.resolve(true); // The combat-frown pre-bake has its own seat and cache.
  const face = `${fixed.getExpression(options.seatId)}|${options.blinkOverride ? 1 : 0}`;
  renders.push({ face, static: fixed.getInterpolatedPoints?.() === null, legacy: fixed === composer });
  canvas.face = face;
  canvas.hobunjiBlinkHeadUrl = 'head.png';
  canvas.hobunjiBreathingRects = [{ x: 4, y: 8, w: 40, h: 36 }, { x: 4, y: 8, w: 40, h: 36 }, { x: 0, y: 0, w: 48, h: 20 }];
  return Promise.resolve(true);
} };
window.PNGPlaneAvatar = { refreshSinglePlaneAvatarModel(group, canvas) { uploads.push(canvas.face); return true; } };
vm.runInContext(read('docs/js/world-portrait-life.js'), context);
const life = window.WorldPortraitLife;
let playerAngle = 0; // Facing +x.
life.init({ getCurrentArea: () => 'farm', getPlayerTile: () => ({ x: 0, y: 0 }), getPlayerAngle: () => playerAngle, getPlayerAvatar: () => avatar, rnd: () => 0.5 });
assert.equal(life.config().gpuBreathing, false, 'the vertex method is off by default');
window.SCRATCHBONES_CONFIG = { game: { portrait: { worldLife: { gpuBreathing: true } } } };
const flush = () => new Promise(resolve => setImmediate(resolve));
(async () => {
  life.tickPlayer(1); await flush();
  assert.deepEqual(renders.map(r => r.face), ['neutral|0'], 'first tick composes the resting face once');
  assert(renders[0].static, 'the variant is composed without the 2D body warp');
  assert.deepEqual(uploads, ['neutral|0']);
  assert(gpu.isPrepared(plane), 'the plane received its breathing field from the recorded layer rects');
  for (let i = 0; i < 20; i++) { life.tickPlayer(1); await flush(); }
  assert.equal(renders.length, 1, 'breathing alone never recomposes');
  assert.equal(uploads.length, 1, 'or re-uploads the texture');
  assert(Number.isFinite(plane.userData.hobunjiBreathAmount), 'the GPU amount is set every tick');
  const ghost = {geometry:{getAttribute:name=>name===gpu.ATTRIBUTE?plane.geometry.attributes[name]:null},material:[{},{}],userData:{}};
  gpu.setAmount(plane,.43);assert(gpu.freezePose(THREE,plane,ghost));
  const frozenShader={uniforms:{},vertexShader:'#include <begin_vertex>'};ghost.material[0].onBeforeCompile(frozenShader);
  assert.equal(frozenShader.uniforms.hobunjiBreathAmount.value,.43);
  gpu.setAmount(plane,.91);assert.equal(frozenShader.uniforms.hobunjiBreathAmount.value,.43,'live breathing never changes ghost scalar');
  assert(gpu.freezePose(THREE,plane,ghost));assert.equal(frozenShader.uniforms.hobunjiBreathAmount.value,.91,'pooled ghost refreshes frozen breathing amount');


  blinkNow = true; life.tickPlayer(1); await flush();
  blinkNow = false; life.tickPlayer(1); await flush();
  blinkNow = true; life.tickPlayer(1); await flush();
  blinkNow = false; life.tickPlayer(1); await flush();
  assert.deepEqual(renders.map(r => r.face), ['neutral|0', 'neutral|1'], 'each face is composed once');
  assert.deepEqual(uploads, ['neutral|0', 'neutral|1', 'neutral|0', 'neutral|1', 'neutral|0'], 'repeat blinks swap cached composites');

  composer.setExpression('player', 'smile', 60000);
  life.tickPlayer(1); await flush();
  assert.equal(renders.at(-1).face, 'smile|0', 'a new expression gets its own composite');
  composer.clearExpression('player');
  life.tickPlayer(1); await flush();
  assert.equal(renders.length, 3, 'returning to rest reuses the cached face');
  assert.equal(uploads.at(-1), 'neutral|0');

  composer.triggerEmote('alarmed', 'player');
  life.tickPlayer(1); await flush();
  assert(renders.at(-1).legacy, 'an emote (head-layer warp) uses the 2D composer');
  assert.equal(plane.userData.hobunjiBreathAmount, 0, 'and the GPU offset is off meanwhile');
  composer.clearBodyOverlay();
  life.tickPlayer(1); await flush();
  assert.equal(uploads.at(-1), 'neutral|0', 'after the emote the cached face goes back on');

  // NPC: same caching, one composite in flight, a cache hit needs no slot.
  const npcPlane = { isSkinnedMesh: true, geometry: planeGeometry(1, 1, 8, 8), material: [{}, {}], userData: {} };
  const npc = { rec: { id: 'npc-a' }, area: 'farm', root: { position: { x: 1, z: 0 } }, profile: {}, avatarFrontCanvas: makeCanvas(),
    avatarGroup: { userData: { frontTexture: {}, speciesId: 'mao', gender: 'f', neckRig: { available: true, skinnedPlane: npcPlane } } } };
  window.DialogueContent = { dialogueSeatId: walker => walker.rec.id, ownsWorldPortrait: () => false };
  const npcRenders = () => renders.length;
  const npcStart = npcRenders();
  window.NpcAvatarPreview.renderProfileToCanvas = (canvas, profile, options) => {
    const face = `${options.breathingComposer.getExpression(options.seatId)}|${options.blinkOverride ? 1 : 0}`;
    const points = options.breathingComposer.getInterpolatedPoints('mao', 'm', clockMs, 0, options.seatId);
    renders.push({ face, seat: options.seatId, legacy: options.breathingComposer === composer, static: points === null, points, at: clockMs });
    canvas.hobunjiPortraitIncomplete = incomplete; canvas.hobunjiPortraitDrawnAtMs = clockMs;
    canvas.face = face; canvas.hobunjiBlinkHeadUrl = 'npc-head.png';
    canvas.hobunjiBreathingRects = [{ x: 4, y: 8, w: 40, h: 36 }];
    return Promise.resolve(true);
  };
  life.tickNpc(npc, 1); await flush();
  assert.deepEqual(renders.slice(npcStart).map(r => [r.seat, r.face, r.legacy]), [['npc-a', 'neutral|0', false]], 'nearby NPC composes its face without the 2D warp');
  assert(gpu.isPrepared(npcPlane), 'NPC plane breathes on the GPU');
  for (let i = 0; i < 10; i++) { life.tickNpc(npc, 1); await flush(); }
  assert.equal(renders.length, npcStart + 1, 'NPC breathing alone never recomposes');
  const amounts = new Set();
  for (let i = 0; i < 5; i++) { life.tickNpc(npc, 0.01); amounts.add(npcPlane.userData.hobunjiBreathAmount); await new Promise(r => setTimeout(r, 30)); }
  assert(amounts.size > 1, 'NPC GPU amount follows the clock every tick');
  npc.root.position.x = 50; life.tickNpc(npc, 1);
  assert.equal(npc._portraitVariants, null, 'leaving the radius frees the cached faces');

  // Default (no vertex method): the player breathes in 2D; NPCs only right in front of the player.
  window.SCRATCHBONES_CONFIG = {};
  const before = renders.length;
  // Each breath step is composed once and reused; the points are the live warp to within half a step.
  const playerFrames = () => renders.filter(r => r.seat === 'player' || !r.seat).length; // The combat-frown pre-bake has its own seat.
  const first = playerFrames();
  const realNow = context.Date.now;
  const clock = vm.runInContext('Date', context); clock.now = () => clockMs;
  const breathe = async cycles => { for (let t = 0; t < 10000 * cycles; t += 40) { clockMs += 40; life.tickPlayer(1); await flush(); } };
  await breathe(1);
  const frames = renders.slice(before).filter(r => r.seat === 'player');
  assert(frames.length > 20 && frames.length <= 33, `one breath is drawn as at most 33 frames (${frames.length})`);
  assert(frames.every(r => !r.legacy && !r.static), 'they carry the 2D body warp');
  for (const { points, at } of frames) composer.getInterpolatedPoints('mao', 'm', at, 0, 'player').forEach(([x, y], i) => {
    assert(Math.max(Math.abs(x - points[i][0]), Math.abs(y - points[i][1])) * 200 < 0.1, 'within a tenth of a portrait pixel of the exact breath');
  });
  const uploadsBefore = uploads.length;
  await breathe(2);
  assert.equal(playerFrames(), first + frames.length, 'later breaths redraw nothing');
  assert(uploads.length > uploadsBefore + 60, 'while the portrait keeps moving');
  avatar.generation++;
  clockMs += 40; life.tickPlayer(1); await flush();
  assert.equal(playerFrames(), first + frames.length + 1, 'a gear change drops the kept frames');
  incomplete = true; avatar.generation++;
  const partial = playerFrames();
  life.tickPlayer(1); await flush();
  incomplete = false;
  const twoBreaths = async () => { for (const ms of [1250, 18750]) { clockMs += ms; life.tickPlayer(1); await flush(); } }; // Away from the step and back to it.
  await twoBreaths();
  assert.equal(playerFrames(), partial + 3, 'a frame drawn without all its art is drawn again later');
  await twoBreaths();
  assert.equal(playerFrames(), partial + 3, 'and then kept');
  life.setOption('breathFrames', false);
  life.tickPlayer(1); await flush();
  assert(renders.at(-1).legacy, 'switched off: every refresh is recomposited');
  life.setOption('breathFrames', null);
  clock.now = realNow;
  const npcAt = (id, x, z) => ({ rec: { id }, area: 'farm', root: { position: { x, z } }, profile: {}, avatarFrontCanvas: makeCanvas(),
    avatarGroup: { userData: { frontTexture: {}, speciesId: 'mao', gender: 'f' } } });
  const lastFor = id => renders.filter(r => r.seat === id).at(-1);
  const front = npcAt('npc-front', 1.5, 0.2);
  life.tickNpc(front, 1); await flush();
  assert(lastFor('npc-front').legacy, 'an NPC right in front of the player breathes in 2D');
  life.tickNpc(front, 1); await flush();
  assert.equal(renders.filter(r => r.seat === 'npc-front').length, 2, 'and keeps recomposing to breathe');
  const behind = npcAt('npc-behind', -1.5, 0);
  life.tickNpc(behind, 1); await flush();
  assert(!lastFor('npc-behind').legacy, 'an NPC behind the player gets a static cached face');
  for (let i = 0; i < 5; i++) { life.tickNpc(behind, 1); await flush(); }
  assert.equal(renders.filter(r => r.seat === 'npc-behind').length, 1, 'and never recomposes while its face is unchanged');
  const ahead = npcAt('npc-ahead', 3.5, 0);
  life.tickNpc(ahead, 1); await flush();
  assert(!lastFor('npc-ahead').legacy, 'in front but beyond breathTiles: static face');
  playerAngle = Math.PI; // Turn around: the one behind is now in front.
  life.tickNpc(behind, 1); await flush();
  assert(lastFor('npc-behind').legacy, 'turning to face an NPC starts its breathing');

  // Runtime switches (Render Optimization settings) override the config block.
  playerAngle = 0;
  assert.equal(life.setOption('limitNpcBreathRange', false), false);
  life.tickNpc(ahead, 1); await flush();
  assert(lastFor('npc-ahead').legacy, 'range limit off: an NPC 3.5 tiles ahead breathes');
  life.setOption('limitNpcBreathRange', null);
  assert.equal(life.setOption('breathTiles', 4), 4);
  const ahead2 = npcAt('npc-ahead2', 3.5, 0.1);
  life.tickNpc(ahead2, 1); await flush();
  assert(lastFor('npc-ahead2').legacy, 'a wider breathTiles slider reaches it too');
  life.setOption('breathTiles', null);
  life.setOption('limitNpcBreathCone', false);
  life.tickNpc(behind, 1); await flush();
  assert(lastFor('npc-behind').legacy, 'cone limit off: an NPC behind you breathes');
  life.setOption('limitNpcBreathCone', null);
  assert.equal(life.setOption('playerBreathing', false), false);
  const playerBefore = renders.length;
  life.tickPlayer(1); await flush();
  life.tickPlayer(1); await flush();
  life.tickPlayer(1); await flush();
  const playerRenders = renders.slice(playerBefore).filter(r => r.seat === 'player');
  assert(playerRenders.every(r => !r.legacy), 'player breathing off: the player shows cached faces');
  assert(playerRenders.length <= 1, 'and stops recompositing every tick');
  life.setOption('playerBreathing', null);
  life.tickPlayer(1); await flush();
  assert(life.snapshot().playerVariantApplied.split('|').length === 3, 'player breathing back on: breath frames again');
  assert.equal(life.setOption('notAnOption', 1), undefined, 'unknown keys are refused');
  console.log('portrait GPU breathing: ok');
})().catch(error => { console.error(error); process.exit(1); });
