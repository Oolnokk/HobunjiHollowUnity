#!/usr/bin/env node
'use strict';
// The carried-burden rear overlay (docs/js/shattercasks.js) copies its source
// portrait's matrix in onBeforeRender. Unpublished, that hook made every held
// replay with the player in view redraw the whole screen ("skinned-draw-hook").
// The overlay publishes its two possible poses, so the replay scissor bounds it.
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
const slice = (a, b) => { const i = source.indexOf(a), j = source.indexOf(b, i + a.length); assert.ok(i > 0 && j > i, a); return source.slice(i, j); };
const api = new Function('THREE', [
  'let lastReplayScissorCoverage = 1, lastScissorFailureReason = "none";',
  'let scissorMinimumWorldY = Infinity;',
  slice('  const scissorBox = new THREE.Box3();', '  function restoreRendererScissor('),
  'return { replayScissorRect, reason: () => lastScissorFailureReason };',
].join('\n'))(THREE);

const W = 800, H = 600;
const camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 200);
camera.position.set(0, 1.5, 4); camera.lookAt(0, 1, 0); camera.updateMatrixWorld(true);
const renderer = { getRenderTarget: () => null, getDrawingBufferSize: v => v.set(W, H), getCurrentViewport: v => v.set(0, 0, W, H) };

function skinnedPortrait() { // A one-bone skinned plane, like the neck-rigged portrait.
  const geometry = new THREE.PlaneGeometry(0.6, 0.8);
  const n = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
  const bone = new THREE.Bone();
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.add(bone); mesh.bind(new THREE.Skeleton([bone]));
  mesh.position.set(0, 1, 0); mesh.updateMatrixWorld(true); mesh.skeleton.update();
  return mesh;
}
const portrait = skinnedPortrait();
// The overlay as shattercasks.js builds it: shared skeleton, a matrix-copy hook, a wrapping parity hook.
const overlay = new THREE.SkinnedMesh(portrait.geometry, portrait.material);
overlay.bind(portrait.skeleton, portrait.bindMatrix);
overlay.matrixAutoUpdate = false;
const copy = () => { overlay.matrix.copy(portrait.matrix); overlay.matrixWorld.copy(portrait.matrixWorld); };
overlay.onBeforeRender = function portraitOutlineParityBefore() { copy(); };
copy();

assert.equal(api.replayScissorRect(renderer, camera, [overlay], new THREE.Vector4()), false, 'an unknown draw hook forces a full-screen replay');
assert.equal(api.reason(), 'skinned-draw-hook');

Object.defineProperty(overlay, '__hobunjiXrayBoundParity', { configurable: true, value: { hook: overlay.onBeforeRender, visibleMatrixWorld: portrait.matrixWorld, isFresh: () => true } });
const rect = new THREE.Vector4();
assert.equal(api.replayScissorRect(renderer, camera, [overlay], rect), true, 'published poses bound the overlay');
assert.ok(rect.z < W && rect.w < H, 'scissor smaller than the screen');

// shattercasks.js publishes exactly that pair on the overlay it builds.
const shattercasks = fs.readFileSync(path.join(root, 'docs/js/shattercasks.js'), 'utf8');
assert.match(shattercasks, /defineProperty\(overlay,'__hobunjiXrayBoundParity',\{[\s\S]{0,80}hook:overlay\.onBeforeRender,visibleMatrixWorld:mesh\.matrixWorld/);
console.log('shattercask rear overlay bounds checks passed');
