// Back-facing portrait cards are left out of the frame's draws only when no
// triangle of theirs can face the camera (docs/js/portrait-backface-skip.js),
// with real three.js: skinned cards are checked against
// SkinnedMesh.getVertexPosition, the CPU twin of the GPU skinning.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = { console, navigator: {}, self: {}, WeakRef, performance: { now: () => 0 } };
context.window = context;
vm.createContext(context);
const run = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
run('docs/vendor/three/three.global.min.js');
const THREE = context.THREE;

let hook = null;
context.RenderHooks = { register: spec => { hook = spec; } };
const characters = [];
context.CharacterVisuals = { forEachCharacter: (_area, visit) => { for (const r of characters) if (visit('enemy', r)) return; } };
run('docs/js/portrait-backface-skip.js');
const api = context.PortraitBackfaceSkip;
assert.ok(api && hook, 'module registers its frame hook');
assert.equal(hook.scope, 'frame');
assert.ok(hook.order > 6000, 'judges cards after every presentation hook has posed them');
assert.equal(api.enabled, false, 'ships off pending a device A/B');

const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
camera.position.set(0, 1.5, 6); camera.lookAt(0, 1, 0); camera.updateMatrixWorld();

function frame() {
  const disarm = api.suspendForRender(camera, 'arena');
  const state = hook.before({ frame: { camera }, camera });
  const hidden = new Set();
  for (const r of characters) r.traverse(o => { if (o.isMesh && o.visible === false) hidden.add(o); });
  for (const o of hidden) assert.equal(o.userData.hobunjiDrawProxyHidden, true, 'Perception Mode can still mask a hidden card');
  hook.after({}, state);
  disarm?.();
  for (const r of characters) r.traverse(o => { if (o.isMesh) { assert.notEqual(o.visible, false, 'every card restored'); assert.equal(o.userData.hobunjiDrawProxyHidden, undefined); } });
  return hidden;
}

// Truth: does any triangle face the eye (three's culling, mirrored transforms included)?
function anyTriangleFaces(mesh) {
  let top = mesh; while (top.parent) top = top.parent;
  top.updateMatrixWorld(true); // As the renderer does: also refreshes an attached SkinnedMesh's bindMatrixInverse.
  const g = mesh.geometry, pos = g.attributes.position, idx = g.index;
  const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const flip = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).determinant() < 0 ? -1 : 1;
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const total = idx ? idx.count : pos.count, end = Math.min(total, g.drawRange.start + g.drawRange.count);
  if (mesh.isSkinnedMesh) mesh.skeleton.update();
  for (let i = g.drawRange.start; i + 2 < end; i += 3) {
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getX(i + k) : i + k;
      if (mesh.isSkinnedMesh) mesh.getVertexPosition(vi, v[k]); else v[k].fromBufferAttribute(pos, vi);
      v[k].applyMatrix4(mesh.matrixWorld);
    }
    const n = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0]));
    if (flip * n.dot(new THREE.Vector3().subVectors(eye, v[0])) > 0) return true;
  }
  return false;
}

function rigidPair(name, x) { // png-plane-avatar.js shape: rear card turned 180°.
  const group = new THREE.Group();
  group.position.set(x, 1, 0);
  const material = () => new THREE.MeshBasicMaterial({ side: THREE.FrontSide, transparent: true });
  const front = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1), material());
  front.name = `${name}_front_plane`;
  const back = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 1), material());
  back.name = `${name}_back_plane`;
  back.rotation.y = Math.PI;
  group.add(front, back);
  return { group, front, back };
}

function skinnedCard(name, rotationY) { // Portrait skin grid: bones are the card's own children.
  const geometry = new THREE.PlaneGeometry(0.8, 1.2, 4, 6);
  const pos = geometry.attributes.position, skinIndex = [], skinWeight = [];
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp((pos.getY(i) + 0.6) / 1.2, 0, 1); // 0 = bottom, 1 = top
    skinIndex.push(0, 1, 0, 0); skinWeight.push(1 - t, t, 0, 0);
  }
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.FrontSide }));
  mesh.name = name;
  mesh.rotation.y = rotationY;
  const base = new THREE.Bone(); base.position.set(0, -0.6, 0);
  const top = new THREE.Bone(); top.position.set(0, 0.6, 0);
  base.add(top); mesh.add(base);
  mesh.bind(new THREE.Skeleton([base, top]));
  return { mesh, top };
}

// 1. Rigid pair facing the camera: only the rear card is skipped.
const a = rigidPair('bandit', 0);
characters.push(a.group);
let hidden = frame();
assert.equal(api.enabled, false);
assert.equal(hidden.size, 0, 'disabled: nothing hidden');
api.setEnabled(true);
hidden = frame();
assert.deepEqual([...hidden].map(o => o.name), ['bandit_back_plane'], 'the rear card facing away is skipped');
assert.equal(anyTriangleFaces(a.back), false);
assert.equal(anyTriangleFaces(a.front), true);

// 2. Turned around: the front card is the one skipped.
a.group.rotation.y = Math.PI;
hidden = frame();
assert.deepEqual([...hidden].map(o => o.name), ['bandit_front_plane']);

// 3. Mirrored (negative scale) cards: three flips the front face, and so does the skip.
a.group.rotation.y = 0;
a.group.scale.set(-1, 1, 1);
hidden = frame();
for (const card of [a.front, a.back]) assert.equal(hidden.has(card), !anyTriangleFaces(card), `${card.name}: hidden only when nothing faces the eye (mirrored)`);
assert.equal(hidden.size, 1);
a.group.scale.set(1, 1, 1);

// 4. Render-time hooks and shoulder-split overlays are never touched.
a.back.onBeforeRender = function turnsItself() {};
assert.equal(frame().size, 0, 'a card that moves itself at draw time is left alone');
a.back.onBeforeRender = THREE.Object3D.prototype.onBeforeRender;
characters.length = 0;
const b = rigidPair('split', 0);
b.back.userData.hobunjiShoulderSplitOverlay = true;
characters.push(b.group);
assert.equal(frame().size, 0, 'shoulder-split overlay kept');

// 5. Skinned cards: hidden exactly when every skinned triangle faces away.
characters.length = 0;
const cases = [];
for (const [rotation, bend] of [[Math.PI, 0], [Math.PI, 0.5], [Math.PI, 1.4], [Math.PI * 0.62, -0.6], [Math.PI * 0.6, 0], [Math.PI * 0.6, 1.2], [0, 0], [Math.PI * 0.55, -0.5]]) {
  const card = skinnedCard(`npc_avatar_front_plane`, rotation);
  card.top.rotation.y = bend;
  const holder = new THREE.Group();
  holder.position.set(cases.length * 2 - 7, 1, 0);
  holder.add(card.mesh);
  characters.push(holder);
  cases.push({ rotation, bend, mesh: card.mesh });
}
hidden = frame();
let skinnedHidden = 0, bentTowardEye = 0;
const eyeWorld = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
for (const c of cases) {
  // Cards whose unbent plane faces away but whose bent top turns toward the eye: only the per-triangle test keeps them.
  const normal = new THREE.Vector3(0, 0, 1).transformDirection(c.mesh.matrixWorld);
  const center = new THREE.Vector3().setFromMatrixPosition(c.mesh.matrixWorld);
  if (normal.dot(eyeWorld.clone().sub(center)) < 0 && anyTriangleFaces(c.mesh)) bentTowardEye++;
  const faces = anyTriangleFaces(c.mesh);
  assert.equal(hidden.has(c.mesh), !faces, `skinned card rot ${c.rotation.toFixed(2)} bend ${c.bend}: hidden=${hidden.has(c.mesh)} but a triangle faces=${faces}`);
  if (hidden.has(c.mesh)) skinnedHidden++;
}
assert.ok(skinnedHidden >= 2 && skinnedHidden < cases.length, `some skinned cards skipped, bent-toward ones kept (${skinnedHidden})`);
assert.ok(bentTowardEye >= 1, `the cases include cards only the per-triangle test can keep (${bentTowardEye})`);

// 6. A two-sided skin grid (the player's reversed rear group) is never a candidate.
characters.length = 0;
const twoSided = skinnedCard('player_front_plane', Math.PI);
const flipped = twoSided.mesh.geometry.index.array;
for (let i = flipped.length / 2; i < flipped.length; i += 3) { const t = flipped[i + 1]; flipped[i + 1] = flipped[i + 2]; flipped[i + 2] = t; }
const holder = new THREE.Group(); holder.add(twoSided.mesh); characters.push(holder);
assert.equal(frame().size, 0, 'geometry with rear-facing triangles is not single-sided');

console.log('portrait back-face skip: OK');
