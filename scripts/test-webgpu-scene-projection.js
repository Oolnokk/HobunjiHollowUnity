#!/usr/bin/env node
'use strict';
// The WebGPU bundle's patched scene projection (scripts/three-vendor/r128-source-patches.mjs) must list exactly what
// three's own traversal lists, in the same order. Also runs the world-text pass's shortened projection
// (js/outline-render-performance.js) through the real scene classes: same text, scene untouched afterwards.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');
const window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
const element = () => ({ style: {}, setAttribute() {}, addEventListener() {}, getContext: () => null });
const context = vm.createContext(Object.assign(window, { window, self: window, console, performance, setTimeout, clearTimeout, URL, TextDecoder, TextEncoder, navigator: { userAgent: '' },
  document: { readyState: 'complete', createElement: element, createElementNS: element, getElementById: () => null, addEventListener() {} } }));
vm.runInContext(read('vendor/three/three.webgpu.global.min.js'), context, { filename: 'three.webgpu.global.min.js' });
const T = window.THREE;
assert.equal(typeof T?.StandardDrawingPipeline, 'function', 'the bundle exposes the projection owner');

let seed = 11;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
const geometry = new T.BoxGeometry(1, 1, 1);
geometry.clearGroups(); geometry.addGroup(0, 6, 0); geometry.addGroup(6, 6, 1);
const material = new T.MeshBasicMaterial(), hiddenMaterial = new T.MeshBasicMaterial();
hiddenMaterial.visible = false;
const kinds = [
  () => new T.Mesh(geometry, material), () => new T.Mesh(geometry, [material, hiddenMaterial]), () => new T.Mesh(geometry, hiddenMaterial),
  () => new T.Group(), () => new T.Object3D(), () => new T.Sprite(new T.SpriteMaterial()), () => new T.Points(geometry, material),
  () => new T.LineSegments(geometry, material), () => new T.PointLight(), () => new T.LOD(),
];
const scene = new T.Scene();
const make = depth => {
  const node = kinds[Math.floor(random() * kinds.length)]();
  node.position.set(random() * 80 - 40, random() * 4, random() * 80 - 40);
  node.visible = random() > 0.15;
  node.renderOrder = Math.floor(random() * 4);
  node.layers.mask = random() < 0.2 ? 0 : 1 + Math.floor(random() * 3);
  if (depth < 4) for (let i = Math.floor(random() * 5); i > 0; i--) node.add(make(depth + 1));
  return node;
};
for (let i = 0; i < 120; i++) scene.add(make(1));
scene.updateMatrixWorld();
const camera = new T.PerspectiveCamera(55, 1.6, 0.1, 60);
camera.position.set(0, 8, 30); camera.updateMatrixWorld();

const pipeline = new T.StandardDrawingPipeline();
pipeline.renderer = { sortObjects: true, backend: {} };
pipeline._projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
pipeline._frustum.setFromProjectionMatrix(pipeline._projScreenMatrix);
// three r187's own rules, written out plainly.
function reference(object, order, out) {
  if (object.visible === false) return;
  if (object.layers.test(camera.layers)) {
    if (object.isGroup) order = object.renderOrder;
    else if (object.isLight) out.push(['light', object.id]);
    else if ((object.isMesh || object.isSprite || object.isLine || object.isPoints) && !pipeline.isCulled(object, camera)) {
      if (Array.isArray(object.material)) { for (const group of object.geometry.groups) if (object.material[group.materialIndex]?.visible) out.push(['item', object.id, order, group.start]); }
      else if (object.material.visible) out.push(['item', object.id, order, null]);
    }
  }
  for (const child of object.children) reference(child, order, out);
}
for (const mask of [1, 2, 3, 4]) {
  camera.layers.mask = mask;
  const actual = [], expected = [];
  pipeline.project(scene, camera, 0, { push: (object, g, m, order, z, group) => actual.push(['item', object.id, order, group ? group.start : null]), pushLight: light => actual.push(['light', light.id]) }, null);
  reference(scene, 0, expected);
  assert.deepEqual(actual, expected, 'camera mask ' + mask);
  if (mask < 4) assert(expected.length > 10, 'camera mask ' + mask + ' lists something');
}
camera.layers.mask = 1;

// World text: listed from its own meshes.
const drawn = [];
window.WebGLRenderer = T.WebGLRenderer;
const proto = T.WebGLRenderer.prototype;
proto.render = function (world, cam) {
  world.onBeforeRender(this, world, cam, null);
  let visited = 0;
  const texts = [];
  (function walk(node) { visited++; if (node.visible === false) return; if (node.isMesh && node.layers.test(cam.layers)) texts.push(node); for (const child of node.children) walk(child); })(world);
  drawn.push({ mask: cam.layers.mask, visited, texts, hookRan: world.hookRan });
};
vm.runInContext(read('js/outline-render-performance.js'), context, { filename: 'outline-render-performance.js' });
const api = window.OutlineRenderPerformance;
const text = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ depthTest: false, depthWrite: false }));
text.material.map = { isCanvasTexture: true };
text.renderOrder = 1200;
const popup = new T.Group();
popup.add(text); scene.add(popup);
scene.autoUpdate = true;
scene.onBeforeRender = function () { this.hookRan = (this.hookRan || 0) + 1; };
const hook = scene.onBeforeRender, children = scene.children, count = children.length;
const renderer = Object.assign(Object.create(proto), { autoClear: true, shadowMap: { enabled: false }, info: { render: {} }, target: null,
  getRenderTarget() { return this.target; }, setRenderTarget(target) { this.target = target; } });
const frame = () => {
  drawn.length = 0;
  const finish = api.prepareWorldTextOverlay(renderer, scene, camera);
  renderer.setRenderTarget({ texture: {}, depthTexture: {} });
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  finish(true);
  return drawn[drawn.length - 1];
};
let pass = frame();
assert.equal(api.snapshot().finalWorldTextOverlayPasses, 1);
assert.deepEqual(pass.texts, [text], 'the text is drawn');
assert.equal(api.snapshot().flatWorldTextPasses, 1);
assert.equal(pass.visited, 2, 'only the scene and its text were visited');
assert.equal(scene.children, children, 'the scene has its own children back');
assert.equal(children.length, count);
assert.equal(scene.onBeforeRender, hook, 'and its own hook');
assert.equal(scene.hookRan, 2, 'which still ran for both draws');
// A Group on the text layer would order its text, so that text takes the full walk.
popup.layers.enableAll();
pass = frame();
assert.deepEqual(pass.texts, [text]);
assert.equal(api.snapshot().flatWorldTextPasses, 1, 'full walk kept when an ancestor matters');
assert.equal(scene.children, children);
console.log('WebGPU scene projection matches three\'s own traversal; world text projects only its own meshes.');
