// Hidden static scenery skips the per-render matrix walk (docs/js/hidden-static-matrix-skip.js),
// with real three.js: skipped subtrees keep correct matrices, newly shown nodes are walked before
// drawing, actors and visible nodes always update, and the backstop full walk catches movement.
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
run('docs/js/hidden-static-matrix-skip.js');
const api = context.HiddenStaticMatrixSkip;
assert.ok(api && hook, 'module registers its render hook');

const scene = new THREE.Scene();
const chunk = new THREE.Group();
chunk.userData.wildernessChunk = true;
scene.add(chunk);
const farTree = new THREE.Group(); farTree.position.set(30, 0, 4);
const trunk = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); trunk.position.y = 2;
farTree.add(trunk); chunk.add(farTree);
const nearBush = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); nearBush.position.set(2, 0, 1);
chunk.add(nearBush);
const actor = new THREE.Group(); actor.visible = false; scene.add(actor); // Not a static root: always native.

let localUpdates = 0;
const nativeLocal = THREE.Object3D.prototype.updateMatrix;
THREE.Object3D.prototype.updateMatrix = function countedUpdateMatrix() { localUpdates++; return nativeLocal.call(this); };
function render() { // What a world-frame renderer.render() does with the hook applied.
  const ctx = { worldScene: true, scene };
  assert.ok(hook.appliesTo(ctx));
  const state = hook.before(ctx);
  localUpdates = 0;
  scene.updateMatrixWorld();
  hook.after(ctx, state);
  assert.ok(!Object.prototype.hasOwnProperty.call(scene, 'updateMatrixWorld'), 'the scene method is restored after each render');
  return localUpdates;
}

const all = render();
assert.equal(all, 6, 'first walk visits every node');
assert.equal(trunk.matrixWorld.elements[13], 2);
farTree.visible = false;
render(); // Computed once while hidden.
const skipped = render();
assert.equal(skipped, all - 2, 'a hidden, already-computed static subtree is skipped');
assert.equal(trunk.matrixWorld.elements[12], 30, 'skipped nodes keep their true world matrix');

actor.position.x = 5;
nearBush.position.x = 3;
render();
assert.equal(actor.matrixWorld.elements[12], 5, 'hidden actors outside static roots still update');
assert.equal(nearBush.matrixWorld.elements[12], 3, 'visible static content still updates');

farTree.position.x = 31; // A producer moving hidden static content (not expected) ...
farTree.visible = true; // ... is walked as soon as it is shown again.
render();
assert.equal(trunk.matrixWorld.elements[12], 31);

const fresh = new THREE.Group(); fresh.visible = false; fresh.position.z = 9; chunk.add(fresh);
render();
assert.equal(fresh.matrixWorld.elements[14], 9, 'a hidden node is computed once before it can be skipped');

farTree.visible = false; render();
farTree.position.x = 40; // Moved while hidden: the backstop full walk corrects it within the interval.
let corrected = false;
for (let i = 0; i < 30 && !corrected; i++) { render(); corrected = trunk.matrixWorld.elements[12] === 40; }
assert.ok(corrected, 'the backstop full walk refreshes hidden static subtrees');

// Town/farm static batch groups: farm-tile-render-batches.js hides batched members for the render and draws merged
// copies, so the members are hidden during the walk and skipped once computed; an unbatched child (a door) stays visible
// and keeps updating every render.
const house = new THREE.Group(); house.userData.hobunjiStaticBatchGroup = true; house.position.set(10, 0, 10); scene.add(house);
const walls = Array.from({ length: 5 }, (_, i) => { const m = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); m.position.x = i; house.add(m); return m; });
const door = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); house.add(door);
const renderBatched = () => { for (const w of walls) w.visible = false; const n = render(); for (const w of walls) w.visible = true; return n; }; // Batcher's suspend/restore around the render.
renderBatched(); // Members computed once while hidden.
assert.equal(walls[4].matrixWorld.elements[12], 14, 'batch members get their world matrix on the first walk');
const unbatched = render(); // Every member visible: all walked.
const batched = renderBatched();
assert.equal(batched, unbatched - walls.length, 'hidden batch members are skipped on later walks');
door.rotation.y = 1; door.position.z = 0.5; // An animated, unbatched child.
renderBatched();
assert.equal(door.matrixWorld.elements[14], 10.5, 'a visible child of a static batch group still updates');
assert.ok(api.isStaticRoot(house));

// A dormant bandit: walked once after falling asleep, then passed over until it wakes.
const rig = new THREE.Group(), bone = new THREE.Object3D(); rig.add(bone); scene.add(rig);
const awake = render();
rig.position.x = 7; rig.visible = false; rig.userData.dormantActor = { walked: false };
assert.equal(render(), awake, 'the first walk after falling asleep still computes the rig');
assert.equal(bone.matrixWorld.elements[12], 7, 'so its last move is kept');
assert.equal(render(), awake - 2, 'later walks skip the whole rig');
rig.position.x = 8; rig.visible = true; rig.userData.dormantActor = null; render();
assert.equal(bone.matrixWorld.elements[12], 8, 'a woken bandit is walked before it is drawn');
rig.position.x = 9; rig.visible = false; rig.userData.dormantActor = { walked: false }; render();
assert.equal(bone.matrixWorld.elements[12], 9, 'sleeping again somewhere else starts over');

api.setEnabled(false);
assert.equal(hook.appliesTo({ worldScene: true, scene }), false, 'A/B switch restores the native walk');
assert.equal(hook.appliesTo({ worldScene: false, scene }), false);
THREE.Object3D.prototype.updateMatrix = nativeLocal;
console.log('hidden static matrix skip: ok');
