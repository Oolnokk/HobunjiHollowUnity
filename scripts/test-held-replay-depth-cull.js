#!/usr/bin/env node
'use strict';
// Held-replay depth cull (docs/js/held-object-render-order.js): in a supplement
// replay (base depth kept) an occluder wholly beyond the farthest point of the
// group's gear cannot cover it, so cullReplayGroup hides it for that group's
// colorless depth draw. replayScissorRect reports that farthest view depth.
// Runs the shipping functions against the vendored three.js bundle.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { console, navigator: {}, self: {} };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/vendor/three/three.global.min.js'), 'utf8'), context);
const THREE = context.THREE;

const source = fs.readFileSync(path.join(root, 'docs/js/held-object-render-order.js'), 'utf8');
const slice = (a, b) => {
  const i = source.indexOf(a), j = source.indexOf(b, i + a.length);
  assert.ok(i > 0 && j > i, 'found ' + a);
  return source.slice(i, j);
};

const W = 800, H = 600;
const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 200);
camera.position.set(0, 2, 6); camera.lookAt(0, 0.5, 0); camera.updateMatrixWorld(true);

// 1. replayScissorRect reports the gear's farthest view depth.
const scissor = new Function('THREE', [
  'let lastReplayScissorCoverage = 1, lastScissorFailureReason = "none";',
  'const scissorViewport = new THREE.Vector4(), scissorDrawingSize = new THREE.Vector2(), SCISSOR_MARGIN_PX = 4;',
  'let scissorTargetWidth = 0, scissorTargetHeight = 0, scissorMinimumWorldY = Infinity;',
  'const needsParticleBounds = () => false;',
  slice('  const scissorBox = new THREE.Box3();', '  const scissorRect = new THREE.Vector4();'),
  slice('  function replayScissorRect(', '  function restoreRendererScissor('),
  'return replayScissorRect;',
].join('\n'))(THREE);
const renderer = { getRenderTarget: () => null, getDrawingBufferSize: v => v.set(W, H), getCurrentViewport: v => v.set(0, 0, W, H) };
const gear = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1, 0.4)); gear.position.set(0.3, 1, 0); gear.updateMatrixWorld(true);
assert.ok(scissor(renderer, camera, [gear], new THREE.Vector4()));
const corners = new THREE.Box3().setFromObject(gear);
let expected = -Infinity;
for (let c = 0; c < 8; c++) {
  const p = new THREE.Vector3(c & 1 ? corners.max.x : corners.min.x, c & 2 ? corners.max.y : corners.min.y, c & 4 ? corners.max.z : corners.min.z).applyMatrix4(camera.matrixWorldInverse);
  expected = Math.max(expected, -p.z);
}
assert.ok(Math.abs(scissor.maxViewDepth - expected) < 1e-9, 'maxViewDepth is the farthest gear corner');

// 2. cullReplayGroup hides only candidates wholly beyond that depth.
const alwaysInside = { setFromProjectionMatrix() {}, intersectsObject: () => true, intersectsSprite: () => true, intersectsSphere: () => true };
const cull = new Function('h', [
  'const {THREE,isReplayCullable,participantProjection,participantFrustum,replayCullFrustum,setReplayCullFrustum,elevationScissorRect,scissorTargetWidth,scissorTargetHeight}=h;',
  'let lastReplayCulledCount=0,lastReplayKeptCount=0,lastReplayInstancedCulled=0,lastReplayInstancedKept=0,lastReplayInertCount=0;',
  slice('  function hasAlternateReplayPose(', '  function applyElevationScissor('),
  'return { cullReplayGroup, counts: () => ({ total: replayDepthCulled, last: lastReplayDepthCulled }) };',
].join('\n'))({ THREE, isReplayCullable: () => true, participantProjection: {}, participantFrustum: alwaysInside,
  replayCullFrustum: alwaysInside, setReplayCullFrustum: () => true, elevationScissorRect: { x: 0, y: 0, z: 1, w: 1 }, scissorTargetWidth: W, scissorTargetHeight: H });
context.InstancedMeshBounds = undefined;

const plane = (z, size = 1) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size)); m.rotation.x = -Math.PI / 2; m.position.set(0, 0, z); m.updateMatrixWorld(true); return m; };
const front = plane(2), behindGear = plane(-6), straddling = plane(-1.2, 4), sprite = new THREE.Sprite();
sprite.position.set(0, 0, -20); sprite.updateMatrixWorld(true);
const limit = scissor.maxViewDepth;
let hidden = cull.cullReplayGroup(camera, [front, behindGear, straddling, sprite], limit);
assert.equal(hidden.has(behindGear), true, 'an occluder wholly behind the gear leaves the depth draw');
assert.equal(behindGear.visible, false);
assert.equal(hidden.has(front), false, 'an occluder in front of the gear stays');
assert.equal(hidden.has(straddling), false, 'an occluder reaching the gear depth stays');
assert.equal(hidden.has(sprite), false, 'sprites are never depth-culled (unknown screen extent)');
assert.deepEqual(cull.counts(), { total: 1, last: 1 });
for (const o of hidden.keys()) o.visible = true;

// Infinite limit (a full depth rebuild, or no group scissor): no depth cull.
hidden = cull.cullReplayGroup(camera, [front, behindGear], Infinity);
assert.equal(hidden.size, 0, 'no depth limit, no depth cull');

// An InstancedMesh bounded only by its base geometry has unknown extent: kept.
const inst = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial(), 4);
inst.position.set(0, 0, -30); inst.updateMatrixWorld(true);
hidden = cull.cullReplayGroup(camera, [inst], limit);
assert.equal(hidden.size, 0, 'untagged instanced meshes are not depth-culled');

// A draw-only tree batch is judged by the source meshes it stands in for.
const batch = members => { const m = new THREE.BatchedMesh(4, 16, 24, new THREE.MeshBasicMaterial()); m.frustumCulled = false; m.userData.hobunjiBatchMembers = members; return m; };
let mixed = batch([front, behindGear]), far = batch([behindGear, plane(-9)]);
hidden = cull.cullReplayGroup(camera, [mixed, far], limit);
assert.deepEqual([hidden.has(mixed), hidden.has(far)], [false, true], 'kept while one member may cover the gear, hidden when all lie beyond it');
const inScissor = new Set([behindGear]);
alwaysInside.intersectsObject = object => inScissor.has(object);
mixed = batch([front, plane(1)]); far = batch([front, behindGear]);
hidden = cull.cullReplayGroup(camera, [mixed, far], Infinity);
assert.deepEqual([hidden.has(mixed), hidden.has(far)], [true, false], 'hidden when no member is in the replay region');
far.visible = true;
hidden = cull.cullReplayGroup(camera, [far], limit);
assert.equal(hidden.has(far), true, 'a member outside the region does not keep a batch whose only member inside lies beyond the gear');

console.log('held replay depth cull checks passed');
