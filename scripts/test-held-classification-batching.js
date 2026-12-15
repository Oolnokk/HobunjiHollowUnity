#!/usr/bin/env node
'use strict';

// Executes the real held-object-render-order.js against a minimal fake THREE and
// checks that add() classification is deferred, deduplicated across nested
// adds, and still visible to the first render / snapshot.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Layers { constructor() { this.mask = 1; } enable(l) { this.mask |= (1 << l); } }
class Object3D {
  constructor() { this.children = []; this.parent = null; this.layers = new Layers(); this.userData = {}; this.renderOrder = 0; }
  add(...objects) { for (const o of objects) { o.parent = this; this.children.push(o); } return this; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
}
class Scene extends Object3D { constructor() { super(); this.isScene = true; } }
class Camera extends Object3D { constructor() { super(); this.isCamera = true; } }
class Stub {}
class WebGLRenderer { render() { renderCalls++; } }
let renderCalls = 0;

const visits = new Map();
let time=0;
function makeMesh(extra = {}) {
  const mesh = new Object3D();
  mesh.isMesh = true;
  Object.defineProperty(mesh, 'isLight', { get() { visits.set(mesh, (visits.get(mesh) || 0) + 1); return false; } }); // classifyObject reads isLight once per visit.
  Object.assign(mesh, extra);
  return mesh;
}

const window = { THREE: { Object3D, Scene, WebGLRenderer, Box3: Stub, Frustum: Stub, Matrix4: Stub, Vector2: Stub, Vector3: Stub, Vector4: Stub }, requestAnimationFrame: () => 0 };
window.window = window;
const context = vm.createContext({
  window, console, performance: { now: () => time }, queueMicrotask, Promise, Number, Math, Set, Map, WeakSet, WeakMap, Array, Object, String, JSON,
});
vm.runInContext(fs.readFileSync('docs/js/held-object-render-order.js', 'utf8'), context);
const api = window.HeldObjectRenderOrder;
assert(api?.installed, 'module installs against the fake THREE');

(async () => {
  // Build a deep tree bottom-up, the worst case for per-add subtree walks.
  const scene = new Scene();
  const root = new Object3D();
  let node = makeMesh({ name: 'leaf' });
  const meshes = [node];
  for (let depth = 0; depth < 12; depth++) {
    const parent = new Object3D();
    const sibling = makeMesh();
    meshes.push(sibling);
    parent.add(node, sibling);
    node = parent;
  }
  root.add(node);
  visits.clear();
  scene.add(root);
  assert.equal([...visits.values()].reduce((a, b) => a + b, 0), 0, 'add() no longer classifies synchronously');

  // A held plane added and snapshotted in the same tick must still be counted.
  const held = makeMesh({ renderOrder: api.LEGACY_HELD_RENDER_ORDER });
  scene.add(held);
  assert.equal(api.snapshot().heldMeshes, 1, 'snapshot flushes pending classification');

  await Promise.resolve();
  for (const mesh of meshes) assert.equal(visits.get(mesh), 1, 'each mesh in a nested bottom-up tree is classified exactly once per flush');

  // Rendering right after add() (no microtask turn) sees the tagged mesh in the registry.
  const held2 = makeMesh({ renderOrder: api.LEGACY_HELD_RENDER_ORDER });
  scene.add(held2);
  const renderer = new WebGLRenderer();
  renderer.render(scene, new Camera());
  const floorBacking = makeMesh({ isInstancedMesh: true, userData: { hobunjiGroundTopFacesOnly: true } });
  const wall = makeMesh({ isInstancedMesh: true });
  scene.add(floorBacking, wall);
  api.snapshot(); // Flush the newly added floor and wall classifications without another render.
  assert(floorBacking.layers.mask & (1 << api.GROUND_REPLAY_LAYER), 'the instanced floor repair is registered for upward-face x-ray');
  assert.equal(wall.layers.mask & (1 << api.GROUND_REPLAY_LAYER), 0, 'untagged instanced walls keep ordinary depth');
  assert.equal(renderCalls, 1);
  assert(held2.layers.mask & (1 << api.HELD_OVERLAY_LAYER), 'first render after add() has enforced the held overlay layer');
  const directBefore = api.snapshot().registryDirectScenePlacements;
  api.scanScene(scene, true);
  assert(api.snapshot().registryDirectScenePlacements > directBefore, 'full root-scene scan directly places classified members');
  assert(held2.layers.mask & (1 << api.HELD_OVERLAY_LAYER), 'direct placement preserves registered held layers');
  const pendingFloor = makeMesh({ userData: { hobunjiGroundTopFacesOnly: true } }); // Simulates geometry queued just before a generation is discarded.
  scene.add(pendingFloor);
  assert.equal(api.forgetScene(scene), 3, 'retiring the scene drops placed and unplaced replay meshes');
  renderer.render(scene, new Camera()); // The old ruin can still render while its replacement is loading.
  api.scanScene(scene, true);
  api.snapshot();
  assert.equal(api.forgetScene(scene), 0, 'a delayed classification or render cannot restore discarded meshes');
  assert.equal(pendingFloor.layers.mask & (1 << api.GROUND_REPLAY_LAYER), 0, 'queued floor classifications were canceled');
  const replacement = new Scene(); // Reused weapon meshes must still classify when moved to the next ruin.
  replacement.add(held2);
  api.scanScene(replacement, true);
  assert.equal(api.forgetScene(replacement), 1, 'moving the held mesh re-registers it in the replacement scene');

  const pilotScene = new Scene(), late=makeMesh({isInstancedMesh:true});
  pilotScene.add(late);api.scanScene(pilotScene);
  assert.equal(api.snapshot().slowClassificationFallbackEnabled,false);
  api.setSlowClassificationFallbackEnabled(true);api.scanScene(pilotScene);
  const scans=api.performanceCounters().classificationFullScans;
  time=1000;api.scanScene(pilotScene);
  assert.equal(api.performanceCounters().classificationFullScans,scans);
  late.userData.hobunjiGroundTopFacesOnly=true;
  assert(api.invalidateClassification(late));api.scanScene(pilotScene);
  assert(late.layers.mask & (1<<api.GROUND_REPLAY_LAYER),'targeted late classification bypasses the longer scan cadence');
  assert.equal(api.performanceCounters().classificationFullScans,scans);
  time=3001;api.scanScene(pilotScene);
  assert.equal(api.performanceCounters().classificationFullScans,scans+1);
  api.setSlowClassificationFallbackEnabled(false);api.scanScene(pilotScene);
  assert.equal(api.performanceCounters().classificationFullScans,scans+2,'toggle restores immediate conservative scan');
  const auxiliary = new Scene(), camera = new Camera(), previewRenderer = new WebGLRenderer();
  const auxiliaryMesh = makeMesh({ renderOrder: api.LEGACY_HELD_RENDER_ORDER });
  auxiliary.add(auxiliaryMesh);
  await Promise.resolve(); // Separate ordinary add classification from render-time repair.
  let traversals = 0;
  auxiliary.traverse = function (visit) {
    traversals++;
    Scene.prototype.traverse.call(this, visit);
  };
  const world = { renderer, scene: pilotScene }; // The same frame runs one world plus multiple offscreen passes.
  window.RenderHooks = { currentWorldFrame: () => world };
  const beforeAux = api.performanceCounters();
  const beforeWorldRenders = api.snapshot().baseWorldRenders;
  const beforeNative = renderCalls;
  renderer.render(auxiliary, camera);
  renderer.render(auxiliary, camera);
  assert.equal(renderCalls, beforeNative + 2, 'each private scene still renders once');
  assert.equal(traversals, 0, 'private draws never walk the scene for held classification');
  let afterAux = api.performanceCounters();
  assert.equal(afterAux.classificationFullScans, beforeAux.classificationFullScans);
  assert.equal(api.snapshot().baseWorldRenders, beforeWorldRenders, 'private draws skip world replay preparation');
  assert.equal(afterAux.auxiliarySceneBypassRenders, beforeAux.auxiliarySceneBypassRenders + 2);
  time = 4000;
  renderer.render(pilotScene, camera);
  afterAux = api.performanceCounters();
  assert(afterAux.classificationFullScans > beforeAux.classificationFullScans, 'world presentation still classifies the active scene');
  previewRenderer.render(auxiliary, camera);
  assert.equal(traversals, 1, 'a separate renderer inside the bracket retains standalone behavior');
  window.RenderHooks = null;
  time = 5000;
  renderer.render(auxiliary, camera);
  assert.equal(traversals, 2, 'the same renderer outside the bracket still handles standalone previews');
  console.log('held classification batching, cadence pilot and scene retirement: ok');
})().catch((error) => { console.error(error); process.exit(1); });
