#!/usr/bin/env node
'use strict';

// Runs js/wilderness-tree-instancer.js (render scope 'wilderness-tree-instancing')
// and the rain sheet merge in js/rain-planes.js against the game's own bundled
// three.js. Trees are built the way FoliageGenerator places them: clones of a
// few variants whose parts share materials. Checks what is batched, that each
// batched part keeps its geometry and world matrix, that every exclusion leaves
// the tree drawing itself, and that everything is put back.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');

const storage = new Map();
const fading = new Set(), partialInk = new Set(), originalOf = new Map();
let cullables = [];
const element = () => ({ style: {}, setAttribute() {}, addEventListener() {}, getContext: () => null });
const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {}, console, performance, setTimeout, clearTimeout, URL, TextDecoder, TextEncoder,
  navigator: { userAgent: '' }, document: { readyState: 'complete', createElement: element, createElementNS: element, getElementById: () => null, addEventListener() {}, head: { appendChild() {} } },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) },
  ZoneVegetationCull: { currentCullables: () => cullables },
  ZoneTreeFade: { hasFade: tree => fading.has(tree), hasPartialInk: tree => partialInk.has(tree), originalOf: material => originalOf.get(material) } };
win.window = win.self = win;
const context = vm.createContext(win);
vm.runInContext(read('vendor/three/three.webgpu.global.min.js'), context);
vm.runInContext(read('js/wilderness-tree-instancer.js'), context);
const THREE = win.THREE, I = win.WildernessTreeInstancer;

const bark = new THREE.MeshBasicMaterial(), leaves = new THREE.MeshBasicMaterial({ alphaTest: 0.5, side: THREE.DoubleSide });
const variant = (height, radius) => {
  const group = new THREE.Group();
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 8), bark);
  const vine = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.05, 4, 8), bark);
  const leaf = new THREE.Mesh(new THREE.PlaneGeometry(radius * 4, height), leaves);
  trunk.layers.enable(1); vine.layers.enable(1); leaf.userData.noOutline = true;
  group.add(trunk, vine, leaf);
  return group;
};
const variants = [variant(3, 0.2), variant(5, 0.4), variant(2, 0.3)];
const scene = new THREE.Scene(), chunk = new THREE.Group();
chunk.position.x = 0.5;
scene.add(chunk);
const place = (kind, x, z) => {
  const tree = variants[kind].clone();
  tree.position.set(x, 0, z); tree.rotation.y = x * 0.37; tree.scale.setScalar(1 + z * 0.01);
  chunk.add(tree);
  return tree;
};
// Three shapes, spread over ~25 tiles: the case the older cell-local instancing could not merge.
const trees = [place(0, 0, 0), place(1, 12, -4), place(2, -11, -9), place(0, 4, 3)];
const parts = trees.flatMap(tree => tree.children);
const grass = new THREE.Mesh(new THREE.PlaneGeometry(), leaves);
grass.userData.isWildernessGrassChunk = true;
chunk.add(grass);
cullables = [...trees, grass, trees[0]]; // A repeated entry must not be drawn twice.
const holder = () => scene.children.find(child => child.name === 'wilderness_tree_instances');
const batches = () => holder().children.filter(mesh => mesh.visible);
const suspend = (options = {}) => I.suspendForRender(scene, { isZone: true, ...options });
const everythingBack = () => parts.every(mesh => mesh.visible && mesh.userData.hobunjiDrawProxyHidden === undefined);
// What a batch would draw: [vertices of the part, world matrix], in slot order.
function drawnBy(batch) {
  const out = [], matrix = new THREE.Matrix4(), info = batch._instanceInfo;
  for (let id = 0; id < info.length; id++) {
    if (!info[id].active || !info[id].visible) continue;
    const { start, count } = batch.getGeometryRangeAt(info[id].geometryIndex);
    const index = batch.geometry.index, position = batch.geometry.attributes.position, vertices = [];
    for (let i = start; i < start + count; i++) vertices.push(position.getX(index.getX(i)), position.getY(index.getX(i)), position.getZ(index.getX(i)));
    out.push({ vertices, matrix: [...batch.getMatrixAt(id, matrix).elements] });
  }
  return out;
}
function expected(mesh) {
  const { index, attributes: { position } } = mesh.geometry, vertices = [];
  for (let i = 0; i < index.count; i++) vertices.push(position.getX(index.getX(i)), position.getY(index.getX(i)), position.getZ(index.getX(i)));
  return { vertices, matrix: [...new Float32Array(mesh.matrixWorld.elements)] };
}

assert.equal(I.enabled(), true, 'on by default');
assert.equal(I.suspendForRender(scene, { isZone: false }), null, 'wilderness only');
let restore = suspend(); // Deliberately without scene.updateMatrixWorld(): freshly streamed trees.
assert.equal(I.snapshot().members, 12);
assert.equal(I.snapshot().batches, 2, 'one batch per material and draw state, across shapes and distance');
const barkBatch = batches().find(mesh => mesh.material === bark), leafBatch = batches().find(mesh => mesh.material === leaves);
assert.equal(barkBatch.layers.mask, 3, 'outline layer carried over');
assert.equal(leafBatch.layers.mask, 1);
assert.equal(leafBatch.userData.noOutline, true);
assert(parts.every(mesh => !mesh.visible && mesh.userData.hobunjiDrawProxyHidden === true));
assert.equal(grass.visible, true);
const wood = trees.flatMap(tree => tree.children.slice(0, 2));
assert.deepEqual(drawnBy(barkBatch), wood.map(expected), 'each part keeps its own vertices and world matrix');
assert.deepEqual(drawnBy(leafBatch), trees.map(tree => expected(tree.children[2])));
restore(); restore();
assert.equal(barkBatch.userData.hobunjiBatchMembers.length, 8, 'replays can test the batch by its members');
assert(everythingBack());
assert.equal(holder().visible, false, 'nothing of it exists outside the world frame');

// Still trees write nothing; a moved one writes itself.
let { matrixWrites, keyBuilds, geometriesAdded } = I.snapshot();
suspend()();
assert.deepEqual([I.snapshot().matrixWrites, I.snapshot().keyBuilds, I.snapshot().geometriesAdded], [matrixWrites, keyBuilds, geometriesAdded]);
trees[1].position.x += 1;
restore = suspend();
assert.equal(I.snapshot().matrixWrites, matrixWrites + 3);
assert.deepEqual(drawnBy(barkBatch), wood.map(expected));
restore();
trees[1].position.x -= 1;

// Trees that must draw themselves.
I.setFadingEnabled(false);
fading.add(trees[0]); partialInk.add(trees[1]);
restore = suspend();
assert(trees[0].children.every(mesh => mesh.visible) && trees[1].children.every(mesh => mesh.visible), 'fading and partly inked trees');
assert.equal(drawnBy(barkBatch).length, 4, 'and the batch no longer shows them');
restore();
trees[1].userData._outlineEnabled = false;
restore = suspend();
assert(!trees[1].children[0].visible, 'ink does not matter to a tree without an outline');
restore();
fading.clear(); partialInk.clear(); delete trees[1].userData._outlineEnabled;
I.setFadingEnabled(true);

// Colour and outline stay on one vertex path: a partly inked tree is never split.
partialInk.add(trees[1]);
restore = suspend();
assert(trees[1].children.every(mesh => mesh.visible) && drawnBy(barkBatch).length === 6);
restore();
partialInk.clear();
trees[2].visible = false;
restore = suspend();
assert.equal(drawnBy(barkBatch).length, 6, 'corridor-culled trees are not drawn');
restore();
trees[2].visible = true;
const odd = [
  ['transparent', mesh => { mesh.material = new THREE.MeshBasicMaterial({ transparent: true }); }],
  ['shader-hook', mesh => { mesh.material = new THREE.MeshBasicMaterial(); mesh.material.onBeforeCompile = () => {}; }],
  ['draw-hook', mesh => { mesh.onBeforeRender = () => {}; }],
  ['uncullable', mesh => { mesh.frustumCulled = false; }],
  ['draw-range', mesh => { mesh.geometry = mesh.geometry.clone(); mesh.geometry.setDrawRange(0, 6); }],
  ['mirrored-or-invalid', mesh => { mesh.scale.x = -1; }],
  ['children', mesh => { mesh.add(new THREE.Object3D()); }],
];
for (const [reason, change] of odd) {
  const tree = place(0, 1, 1), mesh = tree.children[0];
  change(mesh);
  cullables = [...trees, tree];
  restore = suspend();
  assert.equal(mesh.visible, true, reason);
  assert.equal(I.snapshot().skipped[reason], 1, reason);
  restore();
  chunk.remove(tree);
}
cullables = [...trees];
trees[3].children[0].layers.disable(1);
restore = suspend();
assert.equal(trees[3].children[0].visible, true, 'a lone part in another draw state stays an ordinary mesh');
restore();
trees[3].children[0].layers.enable(1);

// Only what the camera sees is batched; the rest is left to ordinary culling.
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(12.5, 1, 10); camera.updateMatrixWorld();
cullables = [trees[1], place(2, 12, -8), trees[2]];
restore = suspend({ camera });
assert.equal(I.snapshot().offCamera, 1);
assert(!trees[1].children[0].visible && trees[2].children[0].visible);
assert.equal(drawnBy(batches().find(mesh => mesh.material === bark)).length, 4);
restore();

// Fading trees: per-instance opacity, back to front, split by view depth.
{
  const fadeCamera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
  fadeCamera.position.set(0.5, 2, 30); fadeCamera.updateMatrixWorld();
  const viewDepth = mesh => 30 - new THREE.Sphere().copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld).center.z;
  const row = [place(0, 0, 9), place(1, 1, 7), place(2, -1, 8), place(0, 2, -14), place(1, 0, -13)]; // Two slices.
  const fade = (tree, opacity, depthWrite = true) => {
    fading.add(tree);
    for (const mesh of tree.children) {
      const original = originalOf.get(mesh.material) || mesh.material;
      if (mesh.material === original) { mesh.material = original.clone(); mesh.material.transparent = true; originalOf.set(mesh.material, original); }
      Object.assign(mesh.material, { opacity, depthWrite });
    }
  };
  row.forEach((tree, i) => fade(tree, 0.2 + i * 0.1));
  const rowParts = row.flatMap(tree => tree.children);
  const alphaOf = (batch, i) => batch._colorsTexture.image.data[i * 4 + 3];
  const shown = () => batches().flatMap(batch => batch.userData.hobunjiBatchMembers);
  const check = what => {
    for (const batch of batches()) {
      const members = [...batch.userData.hobunjiBatchMembers], drawn = drawnBy(batch);
      assert.deepEqual(drawn, members.map(expected), what + ': every part at its place, in order');
      members.forEach((mesh, i) => assert(Math.abs(alphaOf(batch, i) - mesh.material.opacity) < 1e-6, what + ': own opacity'));
      for (let i = 1; i < members.length; i++) assert(viewDepth(members[i - 1]) >= viewDepth(members[i]) - 1e-4, what + ': back to front');
      const depths = members.map(viewDepth), middle = 30 - batch.geometry.boundingSphere.center.z;
      assert(depths.every(depth => Math.abs(depth - middle) <= I.FADE_BAND / 2 + 1e-4), what + ': one slice, sorted from its middle');
      assert(batch.material.transparent && batch.material.opacity === 1 && !rowParts.some(mesh => mesh.material === batch.material));
      assert(members.every(mesh => mesh.material.depthWrite === batch.material.depthWrite && originalOf.get(mesh.material).side === batch.material.side), what + ': same draw state');
    }
  };
  cullables = row;
  const go = () => suspend({ camera: fadeCamera });
  restore = go();
  assert.equal(I.snapshot().fadingMembers, 15);
  assert(rowParts.every(mesh => !mesh.visible) && new Set(shown()).size === 15);
  check('first frame'); restore();
  assert(rowParts.every(mesh => mesh.visible));
  // Nothing changed, nothing written.
  let before = I.snapshot(); go()();
  for (const key of ['matrixWrites', 'colorWrites', 'keyBuilds', 'geometriesAdded', 'rebuilds']) assert.equal(I.snapshot()[key], before[key], key);
  // Opacity alone rewrites only opacity.
  fade(row[0], 0.75); restore = go();
  assert.equal(I.snapshot().colorWrites, before.colorWrites + 3);
  assert.equal(I.snapshot().matrixWrites, before.matrixWrites);
  check('opacity'); restore();
  // A tree in front of the player stops writing depth, so it cannot share the others' batch.
  fade(row[0], 0.25, false); fade(row[1], 0.25, false); restore = go(); check('blocking'); restore();
  fade(row[0], 0.25); fade(row[1], 0.25);
  // Walking moves trees between slices; their meshes are reused, not rebuilt (each costs a shader).
  go()();
  before = I.snapshot();
  const made = holder().children.length;
  for (const z of [25, 20, 14, 30]) {
    fadeCamera.position.z = z; fadeCamera.updateMatrixWorld();
    restore = go();
    for (const batch of batches()) {
      const depths = batch.userData.hobunjiBatchMembers.map(mesh => viewDepth(mesh) - 30 + z);
      assert(Math.max(...depths) - Math.min(...depths) <= I.FADE_BAND + 1e-4);
      assert.deepEqual(drawnBy(batch), [...batch.userData.hobunjiBatchMembers].map(expected));
    }
    restore();
  }
  assert(I.snapshot().adopted > before.adopted, 'idle meshes are taken over');
  assert(holder().children.length <= made + 2, `no pile of meshes: ${made} -> ${holder().children.length}`);
  // A mesh whose material is no fade clone draws itself; so does every fading tree when switched off.
  row[0].children[0].material = new THREE.MeshBasicMaterial({ transparent: true });
  restore = go(); assert(row[0].children[0].visible); assert.equal(I.snapshot().skipped.fading, 1); restore();
  I.setFadingEnabled(false);
  assert.equal(go(), null); assert.equal(I.snapshot().skipped.fading, 5);
  I.setFadingEnabled(true);
  fading.clear(); for (const tree of row) chunk.remove(tree);
  I.setEnabled(false); I.setEnabled(true); // Fresh batches for what follows.
  cullables = trees; suspend()();
}

// Growing past the first batch rebuilds it with everything still in place.
const many = Array.from({ length: 60 }, (_, i) => place(i % 3, i % 10, Math.floor(i / 10)));
cullables = many;
restore = suspend();
assert(I.snapshot().rebuilds >= 1);
assert.deepEqual(drawnBy(batches().find(mesh => mesh.material === bark)), many.flatMap(tree => tree.children.slice(0, 2)).map(expected));
restore();
// Trees that are gone give their places back; an idle batch is freed.
cullables = trees;
for (let i = 0; i <= I.RETIRE_AFTER_FRAMES + 1; i++) suspend()();
assert.equal(I.snapshot().slots, 12);
cullables = [trees[0]];
for (let i = 0; i <= I.RETIRE_AFTER_FRAMES + 1; i++) suspend()?.();
assert.equal(holder().children.length, 1, 'only the trunk + vine pair of the lone tree is left');

// A failure after some sources are hidden puts all of them back.
I.setEnabled(false); I.setEnabled(true);
cullables = trees;
const Original = THREE.BatchedMesh;
let created = 0;
const failing = new Proxy(Original, { construct(target, args) { if (++created === 2) throw Error('injected'); return new target(...args); } });
win.THREE = Object.create(THREE, { BatchedMesh: { value: failing } });
assert.throws(() => suspend(), /injected/);
win.THREE = THREE;
assert(everythingBack());
assert.equal(holder(), undefined);

// Leaving the scene or switching off releases everything.
suspend()();
I.suspendForRender(new THREE.Scene(), { isZone: true });
assert.equal(holder(), undefined);
I.setEnabled(false);
assert.equal(storage.get(I.STORAGE_KEY), undefined, 'a benchmark toggle is not remembered');
I.setEnabled(false, { persist: true });
assert.equal(storage.get(I.STORAGE_KEY), '0');
assert.equal(suspend(), null);

// ── Rain sheets ──
let scope = null;
win.WorldRenderPipeline = { registerRenderScope: spec => { scope = spec; } };
win.HobunjiSkyDome = {};
win.document.createElement = () => ({ width: 0, height: 0, getContext: () => new Proxy({}, { get: (_, key) => key === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}, set: () => true }) });
vm.runInContext(read('js/rain-planes.js'), context);
const rainScene = new THREE.Scene();
const rainCamera = new THREE.PerspectiveCamera(55, 1.6, 0.1, 200);
rainCamera.position.set(3, 9, 14); rainCamera.lookAt(0, 0, 0); rainCamera.updateMatrixWorld();
let area = 'map_southern_cloud_forest';
win.RainPlanes.init({ THREE, camera: rainCamera, calendar: { isRaining: true, rainStrength: 2 }, getActiveScene: () => rainScene, getCurrentArea: () => area,
  isOutdoorArea: () => true, getPlayerGroundY: () => 0, getPlayerX: () => 0, getPlayerZ: () => 0, player: { x: 0, y: 0 }, TILE: 55 });
for (let i = 0; i < 20; i++) win.RainPlanes.update(1 / 30);
assert.equal(scope?.id, 'rain-sheet-merge');
const rain = rainScene.getObjectByName('world_rain_planes');
const sheets = rain.children.filter(mesh => /^world_rain_plane_/.test(mesh.name) && mesh.visible);
assert(sheets.length > 5);
rainScene.updateMatrixWorld(true);
const point = new THREE.Vector3();
sheets.sort((a, b) => a.renderOrder - b.renderOrder || point.setFromMatrixPosition(a.matrixWorld).applyMatrix4(rainCamera.matrixWorldInverse).z - point.setFromMatrixPosition(b.matrixWorld).applyMatrix4(rainCamera.matrixWorldInverse).z || a.id - b.id); // three's transparent order.
const undo = scope.suspend({ scene: rainScene, camera: rainCamera });
const visible = rain.children.filter(mesh => mesh.visible);
assert.equal(visible.map(mesh => mesh.name).join(), 'world_rain_sheets_merged');
const { geometry, material } = visible[0];
assert.equal(geometry.drawRange.count, sheets.length * 6);
assert.equal(material.map, sheets[0].material.map);
assert(material.color.equals(sheets[0].material.color));
assert.equal(material.depthWrite, false);
const near = (a, b, what) => assert(Math.abs(a - b) < 1e-3, `${what}: ${a} vs ${b}`);
sheets.forEach((sheet, s) => {
  const shader = { uniforms: {}, vertexShader: '' };
  sheet.material.onBeforeCompile(shader);
  const uvMatrix = Object.values(shader.uniforms)[0].value, uv = new THREE.Vector2();
  for (let i = 0; i < 6; i++) {
    const from = sheet.geometry.index.getX(i), to = geometry.index.getX(s * 6 + i);
    point.fromBufferAttribute(sheet.geometry.attributes.position, from).applyMatrix4(sheet.matrixWorld);
    for (const [k, axis] of ['x', 'y', 'z'].entries()) near(geometry.attributes.position.getComponent(to, k), point[axis], 'corner ' + axis);
    uv.fromBufferAttribute(sheet.geometry.attributes.uv, from).applyMatrix3(uvMatrix);
    near(geometry.attributes.uv.getX(to), uv.x, 'u'); near(geometry.attributes.uv.getY(to), uv.y, 'v');
    near(geometry.attributes.color.getW(to), sheet.material.opacity, 'opacity');
  }
});
undo();
assert(sheets.every(mesh => mesh.visible) && !visible[0].visible, 'sheets are back');
win.RainPlanes.setMergeEnabled(false);
assert.equal(scope.suspend({ scene: rainScene, camera: rainCamera }), null);
console.log('Wilderness trees batch per material and rain draws as one mesh; same geometry, matrices, order and opacity, all restored.');
