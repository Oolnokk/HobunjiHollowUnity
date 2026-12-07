// Crop billboard planes draw as one InstancedMesh per texture/state during a
// world frame (docs/js/crop-billboard-batches.js), with real three.js.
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
context.RenderHooks = { ORDER: { CROP_BILLBOARD_BATCHES: 750 }, register: spec => { hook = spec; } };
const clusterPlanes = [], heftrootPlanes = [];
context.HobunjiCropSpriteArt = { forEachBillboardPlane: fn => clusterPlanes.forEach(fn) };
context.HobunjiHeftrootBillboardBridge = { forEachPlane: fn => heftrootPlanes.forEach(fn) };
run('docs/js/instanced-mesh-bounds.js');
run('docs/js/crop-billboard-batches.js');
const api = context.CropBillboardBatches;
assert.ok(api && hook, 'module registers its frame hook');
assert.equal(hook.scope, 'frame');
assert.equal(hook.order, 750, 'runs after the crop facing/anchoring hooks (ORDER.CROP_BILLBOARD_BATCHES)');

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1.5, 0.1, 100);
camera.position.set(10, 6, 14); camera.lookAt(10, 0, 4); camera.updateMatrixWorld();
const texture = new THREE.Texture();
function cluster(x, z, aspect = 0.8) { // crop-sprite-art.js shape: invisible anchor + 3 planes, own material each.
  const anchor = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ visible: false }));
  anchor.position.set(x + 0.5, 0.2, z + 0.5);
  anchor.scale.setScalar(0.6);
  for (let i = 0; i < 3; i++) {
    const plant = new THREE.Mesh(new THREE.PlaneGeometry(aspect, 1), new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.04, side: THREE.DoubleSide }));
    plant.position.set(i * 0.2 - 0.2, 0, i % 2 ? 0.15 : -0.1);
    plant.quaternion.copy(camera.quaternion);
    plant.userData.hobunjiCropClusterMember = true;
    anchor.add(plant);
    clusterPlanes.push(plant);
  }
  scene.add(anchor);
  return anchor;
}
for (let i = 0; i < 4; i++) cluster(8 + i, 4 + (i % 2));
const heftMaterial = new THREE.MeshBasicMaterial({ map: new THREE.Texture(), transparent: true, alphaTest: 0.04 });
for (let i = 0; i < 3; i++) {
  const group = new THREE.Group(); group.position.set(12, 0.1, 2 + i * 3);
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), heftMaterial);
  group.add(plane); scene.add(group); heftrootPlanes.push(plane);
}
scene.updateMatrixWorld(true);
const expected = clusterPlanes.map(p => p.matrixWorld.clone());

// A world frame: every eligible plane hidden, one instance each.
let state = hook.before({ scene, camera });
assert.ok(state, 'batched');
assert.ok(clusterPlanes.every(p => p.visible === false) && heftrootPlanes.every(p => p.visible === false), 'sources hidden for the frame');
const holder = scene.children.find(c => c.name === 'crop_billboard_batches');
assert.ok(holder?.visible, 'batch holder shown during the frame');
const batches = holder.children.filter(c => c.visible);
assert.equal(batches.length, 2, 'one batch per texture/state (clusters, heftroot)');
const clusterBatch = batches.find(b => !b.material.transparent), heftBatch = batches.find(b => b.material.transparent);
assert.equal(clusterBatch.count, 12);
assert.equal(heftBatch.count, 3);
assert.notEqual(clusterBatch.material, clusterPlanes[0].material, 'batch owns a material copy');
assert.equal(clusterBatch.material.map, texture);

// Instance i == plane world matrix with the plane's authored size folded in.
const m = new THREE.Matrix4(), unit = new THREE.Vector3(0.5, 0.5, 0), a = new THREE.Vector3(), b = new THREE.Vector3();
for (let i = 0; i < 12; i++) {
  clusterBatch.getMatrixAt(i, m);
  a.copy(unit).applyMatrix4(m); // Unit-plane corner...
  b.set(0.4, 0.5, 0).applyMatrix4(expected[i]); // ...is the 0.8x1 plane's corner.
  assert.ok(a.distanceTo(b) < 1e-5, `instance ${i} matches its plane`);
}

// Bounds cover every instance (the r128 layer would bound only the unit plane).
const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
assert.ok(frustum.intersectsObject(clusterBatch), 'batch survives Three frustum culling');
const sphere = clusterBatch.boundingSphere;
for (const p of clusterPlanes) assert.ok(sphere.containsPoint(p.getWorldPosition(new THREE.Vector3())), 'sphere holds every plane');
assert.equal(clusterBatch.userData.hobunjiInstanceBounds, true, 'held replay cull can bound it');

// Transparent group is written back to front.
const dist = i => { heftBatch.getMatrixAt(i, m); return new THREE.Vector3().setFromMatrixPosition(m).distanceTo(camera.position); };
assert.ok(dist(0) >= dist(1) && dist(1) >= dist(2), 'transparent instances sorted far to near');

// End of the frame: everything back as it was.
hook.after({ scene, camera }, state);
assert.ok(clusterPlanes.every(p => p.visible) && heftrootPlanes.every(p => p.visible), 'sources restored');
assert.equal(holder.visible, false);

// Ineligible planes stay individual: a custom draw hook, a hidden anchor, a lone plane.
clusterPlanes[0].onBeforeRender = () => {};
clusterPlanes[3].parent.visible = false;
heftrootPlanes[1].visible = false; heftrootPlanes[2].visible = false;
state = hook.before({ scene, camera });
assert.equal(clusterPlanes[0].visible, true, 'custom draw hook keeps its own draw');
assert.equal(clusterBatch.count, 8, '12 - hooked plane - 3 under a hidden anchor');
assert.equal(heftrootPlanes[0].visible, true, 'a lone plane is not batched');
assert.equal(heftBatch.visible, false);
assert.equal(api.snapshot().rejected.drawHook, 1);
hook.after({ scene, camera }, state);
assert.equal(clusterPlanes[4].visible, true);

// A/B switch.
api.setEnabled(false);
assert.equal(hook.before({ scene, camera }), null);
api.setEnabled(true);

console.log('crop billboard batch checks passed');
