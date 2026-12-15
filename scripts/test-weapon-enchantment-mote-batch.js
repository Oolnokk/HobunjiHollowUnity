'use strict';

// Enchantment motes are drawn as one batched quad mesh per emitter and texture
// (docs/js/combat/weapon-enchantment-vfx.js), not as one Sprite draw each.
// With real three.js: the pooled sprites stay as invisible logical particles,
// the batch holds one quad per live mote, centred on that mote and sized like
// the sprite it replaces (sprite scale x the group's world scale, facing the
// camera), with the dye colour and opacity in the vertex colours.
// Turning the batch off draws the sprites again.

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function fakeCanvas() {
  const context2d = new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true });
  return { width: 0, height: 0, getContext: () => context2d };
}
const gear = {};
const context = {
  console, navigator: {}, self: {}, WeakRef, URL,
  performance: { now: () => 1000 },
  document: { readyState: 'loading', createElement: fakeCanvas },
  requestAnimationFrame: () => 0, setInterval: () => 1, clearInterval: () => {},
};
context.window = context;
vm.createContext(context);
const run = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
run('docs/vendor/three/three.global.min.js');
const THREE = context.THREE;
context.Combat = { deps: { getGearInventory: () => gear, saveGearInventory() {}, currentWeaponKey: () => 'dagger_copper' } };
context.EnchantmentSystem = { PLANES: ['Tothal', 'Hronal', 'Kanthic', 'Ohthic'], planarCounts: () => ({ Tothal: 0, Hronal: 0, Kanthic: 0, Ohthic: 1 }) };
context.RuntimeFrameScheduler = { register() {} };
run('docs/js/combat/weapon-enchantment-vfx.js');
const api = context.WeaponEnchantmentVFX;
const { makeEmitter, updateEmitters, faceEmittersTowardCamera, disposeEmitter } = api._test;

const scene = new THREE.Scene();
const weapon = new THREE.Group();
weapon.scale.set(2, 2, 2); // Held weapons are scaled; quad size must include the parent scale.
weapon.position.set(3, 1, -2);
weapon.rotation.set(0.3, 0.8, -0.2);
scene.add(weapon);
const plane = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 1.2), new THREE.MeshBasicMaterial());
plane.renderOrder = 7;
weapon.add(plane);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(6, 3, 5);
camera.lookAt(3, 1, -2);
scene.updateMatrixWorld(true);
camera.updateMatrixWorld(true);

const emitter = makeEmitter(plane);
const snapshot = { mask: { indices: [0, 1, 2, 3, 4, 5, 6, 7], width: 4, height: 2 }, visual: api.stateFor('dagger_copper'), counts: { Ohthic: 1 } };
for (let frame = 0; frame < 40; frame++) {
  updateEmitters(0.05, snapshot, [emitter]);
  faceEmittersTowardCamera([emitter], camera);
}
const live = emitter.particles.filter(p => p.sprite.visible);
assert.ok(live.length >= 4, `motes are alive (${live.length})`);
assert.ok(live.every(p => p.sprite.material.visible === false), 'pooled sprites are logical only: renderers skip invisible materials');

const batches = [...emitter.batches.values()];
const drawn = batches.filter(b => b.mesh.visible);
assert.strictEqual(drawn.length, 1, 'one texture -> one batched draw for the whole emitter');
const batch = drawn[0];
assert.strictEqual(batch.mesh.parent, emitter.group, 'the batch lives in the emitter group space');
assert.strictEqual(batch.count, live.length, 'one quad per live mote');
assert.strictEqual(batch.geometry.drawRange.count, live.length * 6, 'draw range covers exactly the live quads');
assert.strictEqual(batch.mesh.renderOrder, plane.renderOrder + 4, 'batch keeps the mote render order');
assert.strictEqual(batch.mesh.frustumCulled, false);
assert.strictEqual(batch.material.depthWrite, false, 'stays colour-only so the held replay treats it as VFX');
assert.strictEqual(batch.material.map, live[0].sprite.material.map, 'shares the cached mote texture');

// Each quad: centred on its sprite, world size = sprite scale x group world scale, facing the camera.
const groupWorldScale = new THREE.Vector3();
emitter.group.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), groupWorldScale);
const pos = batch.geometry.attributes.position, col = batch.geometry.attributes.color;
const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
const v = k => new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(emitter.group.matrixWorld);
live.forEach((p, i) => {
  const corners = [0, 1, 2, 3].map(k => v(i * 4 + k));
  const centre = corners.reduce((a, c) => a.add(c), new THREE.Vector3()).multiplyScalar(0.25);
  const spriteWorld = p.sprite.getWorldPosition(new THREE.Vector3());
  assert.ok(centre.distanceTo(spriteWorld) < 1e-4, `quad ${i} centred on its mote`);
  const w = corners[1].distanceTo(corners[0]), h = corners[3].distanceTo(corners[0]);
  assert.ok(Math.abs(w - p.sprite.scale.x * Math.abs(groupWorldScale.x)) < 1e-4, `quad ${i} width matches sprite world size`);
  assert.ok(Math.abs(h - p.sprite.scale.y * Math.abs(groupWorldScale.y)) < 1e-4, `quad ${i} height matches sprite world size`);
  const normal = new THREE.Vector3().subVectors(corners[1], corners[0]).cross(new THREE.Vector3().subVectors(corners[3], corners[0])).normalize();
  assert.ok(Math.abs(Math.abs(normal.dot(camDir)) - 1) < 1e-3, `quad ${i} faces the camera`);
  const c = p.sprite.material.color;
  assert.ok(Math.abs(col.getW(i * 4) - p.sprite.material.opacity) < 1e-6, `quad ${i} carries mote opacity`);
  assert.ok(Math.abs(col.getX(i * 4) - c.r) < 1e-6 && Math.abs(col.getZ(i * 4) - c.b) < 1e-6, `quad ${i} carries dye colour`);
});

// A/B switch: back to per-sprite draws, batch hidden.
api.setBatchedMotes(false);
faceEmittersTowardCamera([emitter], camera);
assert.ok(emitter.particles.every(p => p.sprite.material.visible === true), 'sprites draw themselves when batching is off');
assert.ok(batches.every(b => !b.mesh.visible), 'batches hidden when off');
api.setBatchedMotes(true);
faceEmittersTowardCamera([emitter], camera);
assert.ok(emitter.particles.every(p => p.sprite.material.visible === false));

disposeEmitter(emitter);
assert.strictEqual(emitter.batches.size, 0, 'disposing the emitter frees its batches');
assert.strictEqual(batch.mesh.parent, null);
console.log('weapon enchantment mote batch: one draw per emitter texture, quads match sprites, A/B switch, dispose');

// Gameplay calls faceEmittersTowardCamera() with no arguments: the default EMITTERS.values() iterator must
// still reach the batch writer (it was consumed by the face-flip loop, so live play drew nothing).
{
  context.Combat.deps.camera = camera;
  const plane2 = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 1.2), new THREE.MeshBasicMaterial());
  weapon.add(plane2); scene.updateMatrixWorld(true);
  const em2 = makeEmitter(plane2);
  for (let frame = 0; frame < 20; frame++) updateEmitters(0.05, snapshot, [em2]);
  // Exercise the default-iterator path through a generator, which is consumed exactly like Map#values().
  faceEmittersTowardCamera((function* () { yield em2; })(), camera);
  const drawn2 = [...em2.batches.values()].filter(b => b.mesh.visible);
  assert.strictEqual(drawn2.length, 1, 'a one-shot iterator of emitters still gets its batch written');
  assert.strictEqual(drawn2[0].count, em2.particles.filter(p => p.sprite.visible).length);
  disposeEmitter(em2);
  console.log('weapon enchantment mote batch: default iterator path writes batches');
}
