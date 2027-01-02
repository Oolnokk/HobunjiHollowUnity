#!/usr/bin/env node
'use strict';
// js/engraving-render-batches.js + FurniturePatternSurfaces.mergeEngravings against the game's own three.js: the merged
// copy has every overlay's triangles where they were, samples the same atlas texels, and steps aside on any change.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');

const draws = []; // drawImage calls of the latest atlas.
const element = tag => tag !== 'canvas' ? { style: {}, setAttribute() {}, addEventListener() {} }
  : { width: 0, height: 0, style: {}, addEventListener() {}, getContext: () => ({ drawImage: (...args) => draws.push(args) }) };
const win = { addEventListener() {}, removeEventListener() {}, console, performance, setTimeout, clearTimeout, URL, TextDecoder, TextEncoder, navigator: { userAgent: '' },
  document: { readyState: 'complete', createElement: element, createElementNS: (_, tag) => element(tag), getElementById: () => null, addEventListener() {}, head: { appendChild() {} } },
  localStorage: { getItem: () => null, setItem() {} } };
win.window = win.self = win;
vm.createContext(win);
for (const file of ['vendor/three/three.webgpu.global.min.js', 'js/furniture-pattern-surfaces.js', 'js/engraving-render-batches.js']) vm.runInContext(read(file), win, { filename: file });
const THREE = win.THREE, E = win.EngravingRenderBatches;

const scene = new THREE.Scene(), root = new THREE.Group();
root.position.set(90, 2, -40); root.rotation.y = 0.7; root.scale.setScalar(1.3); scene.add(root);
const stoneMap = new THREE.Texture({ width: 8, height: 8 });
const canvas = (width, height) => ({ width, height });
const shared = canvas(64, 32);
function overlay(x, image) {
  const stone = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial({ map: stoneMap }));
  stone.position.set(x, 1, 0); stone.rotation.z = x * 0.2; root.add(stone);
  const geometry = new THREE.BoxGeometry(1, 2, 1).toNonIndexed();
  geometry.setAttribute('patternBaseSurfaceUv', geometry.attributes.uv.clone());
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, alphaTest: 0.001, side: THREE.DoubleSide, map: new THREE.CanvasTexture(image) }));
  mesh.userData.furniturePattern = { mode: 'engraving', status: 'ready' };
  stone.add(mesh);
  return mesh;
}
const overlays = [overlay(0, canvas(128, 40)), overlay(1.5, shared), overlay(3, shared)];
assert.equal(E.track(root), 3);
const frame = () => { scene.updateMatrixWorld(true); return E.suspendForRender(scene); };
const merged = () => root.children.find(mesh => mesh.name === 'pattern:merged-engravings');

overlays[2].visible = false; // Atlas still loading.
assert.equal(frame(), null); assert.equal(frame(), null);
overlays[2].visible = true;
assert.equal(frame(), null, 'one settled frame first');
let restore = frame();
const copy = merged();
assert(copy.visible && overlays.every(mesh => !mesh.visible));
assert.deepEqual({ ...E.snapshot() }, { enabled: true, roots: 1, merged: 1, drawsSaved: 2, builds: 1, refused: 0 });
assert(copy.material.transparent && !copy.material.depthWrite && copy.material.polygonOffset && copy.material.polygonOffsetFactor === -1);
assert.equal(copy.material.side, THREE.DoubleSide); assert.equal(copy.material.alphaTest, 0.001);

// Triangles and atlas texels.
const atlas = copy.material.map.image, places = new Map();
for (const [image, sx, sy, sw, sh, dx, dy, dw, dh] of draws) if (sw === image.width && sh === image.height) { assert(dw === sw && dh === sh, 'copied at its own size'); places.set(image, [dx, dy]); }
assert.equal(places.size, 2, 'a repeated atlas is stored once'); assert.equal(draws.length, 18, 'with its edges repeated around it');
for (const [image, [x, y]] of places) assert(x >= 2 && y >= 2 && x + image.width + 2 <= atlas.width && y + image.height + 2 <= atlas.height);
scene.updateMatrixWorld(true);
const a = new THREE.Vector3(), b = new THREE.Vector3();
let v = 0;
for (const mesh of overlays) {
  const image = mesh.material.map.image, [x, y] = places.get(image), from = mesh.geometry.attributes, to = copy.geometry.attributes;
  for (let i = 0; i < from.position.count; i++, v++) {
    a.fromBufferAttribute(from.position, i).applyMatrix4(mesh.matrixWorld); b.fromBufferAttribute(to.position, v).applyMatrix4(copy.matrixWorld);
    assert(a.distanceTo(b) < 1e-4, 'same place');
    assert(Math.abs(to.uv.getX(v) * atlas.width - (x + from.uv.getX(i) * image.width)) < 1e-3);
    assert(Math.abs((1 - to.uv.getY(v)) * atlas.height - (y + (1 - from.uv.getY(i)) * image.height)) < 1e-3, 'same texel, counted from the top');
    assert.equal(to.patternBaseSurfaceUv.getX(v), from.patternBaseSurfaceUv.getX(i));
  }
}
assert.equal(v, copy.geometry.attributes.position.count);
restore(); restore();
assert(overlays.every(mesh => mesh.visible) && !copy.visible, 'overlays are back');
frame()(); assert.equal(E.snapshot().builds, 1, 'kept while nothing changes');

// Steps aside, without being thrown away, when a stone is hidden.
overlays[1].parent.visible = false;
assert.equal(frame(), null); assert(overlays.every(mesh => mesh.visible) && !copy.visible);
overlays[1].parent.visible = true; frame()(); assert.equal(merged(), copy);
// Transparent stones would sort in front of one shared mesh: only while the prop batcher draws them all.
const batched = new Set(overlays.map(mesh => mesh.parent));
win.ZonePropRenderBatches = { drawsEngraved: stone => batched.has(stone) };
for (const stone of batched) stone.material.transparent = true;
frame()(); batched.delete(overlays[0].parent);
assert.equal(frame(), null); assert(overlays.every(mesh => mesh.visible) && !copy.visible);
for (const mesh of overlays) mesh.parent.material.transparent = false;
frame()(); assert.equal(merged(), copy);
// A new atlas, place or covered texture retires it and a fresh one follows.
let builds = 1, disposed = 0;
for (const change of [() => { overlays[0].material.map = new THREE.CanvasTexture(canvas(10, 10)); }, () => { overlays[2].parent.position.y += 1; }, () => { const other = new THREE.Texture({ width: 4, height: 4 }); for (const mesh of overlays) mesh.parent.material.map = other; }]) {
  merged().geometry.addEventListener('dispose', () => disposed++);
  change();
  assert.equal(frame(), null); assert.equal(merged(), undefined);
  frame()(); assert.equal(E.snapshot().builds, ++builds); assert.equal(disposed, builds - 1);
}
// Overlays that cannot share one draw keep drawing themselves, and the merge is not retried every frame.
overlays[0].parent.material.map = stoneMap;
for (let i = 0; i < 4; i++) assert.equal(frame(), null);
assert.equal(E.snapshot().refused, 1);
for (const mesh of overlays) mesh.parent.material.map = stoneMap;
frame(); frame()();
E.setEnabled(false); assert.equal(frame(), null); E.setEnabled(true);
E.release(root); assert.equal(merged(), undefined); assert.equal(frame(), null);
console.log('Pillar engravings: one mesh with the same triangles and texels, retired on any change, all restored.');
