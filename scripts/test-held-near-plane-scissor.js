#!/usr/bin/env node
'use strict';

// Held replay scissor for bounds that cross the camera near plane. With the
// shoulder camera pulled in, the player's own held gear sits across the near
// plane; replayScissorRect used to give up ("near-plane-intersection") and the
// held replay redrew the whole screen (device report: 448 of 554 replays full
// screen). It now clips each box to the near plane the way the GPU clips its
// triangles. This runs the shipping replayScissorRect against real three.js
// and checks that every point of each box in front of the near plane projects
// inside the rectangle, that boxes wholly behind the plane add nothing, and
// that the rectangle is smaller than the screen for gear beside the camera.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let THREE;
try {
  THREE = require('three');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('SKIPPED held near-plane scissor: three is unavailable.');
  process.exit(0);
}

const source = fs.readFileSync(path.resolve(__dirname, '..', 'docs/js/held-object-render-order.js'), 'utf8');
const slice = (startMarker, endMarker) => {
  const a = source.indexOf(startMarker), b = source.indexOf(endMarker, a + startMarker.length);
  assert.ok(a > 0 && b > a, 'found ' + startMarker);
  return source.slice(a, b);
};
const api = new Function('THREE', [
  'let lastReplayScissorCoverage = 1, lastScissorFailureReason = "none";',
  'const scissorViewport = new THREE.Vector4(), scissorDrawingSize = new THREE.Vector2(), SCISSOR_MARGIN_PX = 4;',
  'let scissorTargetWidth = 0, scissorTargetHeight = 0, scissorMinimumWorldY = Infinity;',
  'const needsParticleBounds = () => false;',
  slice('  const scissorBox = new THREE.Box3();', '  const scissorRect = new THREE.Vector4();'),
  slice('  function replayScissorRect(', '  function restoreRendererScissor('),
  'return { replayScissorRect, reason: () => lastScissorFailureReason };',
].join('\n'))(THREE);

const W = 800, H = 600;
const renderer = {
  getRenderTarget: () => null,
  getDrawingBufferSize: v => v.set(W, H),
  getCurrentViewport: v => v.set(0, 0, W, H),
};
const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 200);
camera.position.set(0, 1, 2);
camera.lookAt(0, 1, 0);
camera.updateMatrixWorld(true);

function boxMesh(min, max) {
  const geometry = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  geometry.translate((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.updateMatrixWorld(true);
  return mesh;
}

// Every in-front point of the box must land inside the rectangle.
function assertContains(rect, mesh, label) {
  const box = new THREE.Box3().setFromObject(mesh);
  const p = new THREE.Vector3(), v = new THREE.Vector3();
  let checked = 0;
  const N = 24;
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) for (let k = 0; k <= N; k++) {
    p.set(box.min.x + (box.max.x - box.min.x) * i / N, box.min.y + (box.max.y - box.min.y) * j / N, box.min.z + (box.max.z - box.min.z) * k / N);
    v.copy(p).applyMatrix4(camera.matrixWorldInverse);
    if (v.z > -camera.near) continue; // Clipped by the GPU.
    p.project(camera);
    if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) continue; // Off screen.
    const px = (p.x * 0.5 + 0.5) * W, py = (p.y * 0.5 + 0.5) * H;
    assert.ok(px >= rect.x - 1e-6 && px <= rect.x + rect.z + 1e-6 && py >= rect.y - 1e-6 && py <= rect.y + rect.w + 1e-6,
      `${label}: point (${px.toFixed(1)},${py.toFixed(1)}) outside rect ${rect.x},${rect.y},${rect.z},${rect.w}`);
    checked++;
  }
  return checked;
}

const rect = new THREE.Vector4();
let crossing = 0;

// A blade beside the camera, reaching from behind it to in front of it.
const blade = boxMesh([0.25, 0.7, 1.4], [0.4, 0.9, 2.3]);
assert.equal(api.replayScissorRect(renderer, camera, [blade], rect), true, 'a box crossing the near plane is bounded, not full screen');
assert.ok(assertContains(rect, blade, 'blade') > 100, 'blade has visible points');
assert.ok(rect.z * rect.w < W * H * 0.5, `blade rectangle is well under the screen (${rect.z}x${rect.w})`);
crossing++;

// A box wholly behind the camera's near plane adds nothing.
const behind = boxMesh([-0.2, 0.8, 2.05], [0.2, 1.2, 2.6]);
assert.equal(api.replayScissorRect(renderer, camera, [behind], rect), true);
assert.equal(rect.z * rect.w, 0, 'a box behind the near plane draws nothing');

// Random boxes crossing the near plane, from every side.
let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let n = 0; n < 200; n++) {
  const cx = (rnd() - 0.5) * 1.6, cy = 1 + (rnd() - 0.5) * 1.2, cz = 2 - camera.near + (rnd() - 0.5) * 0.6;
  const sx = 0.02 + rnd() * 0.6, sy = 0.02 + rnd() * 0.6, sz = 0.02 + rnd() * 0.8;
  const mesh = boxMesh([cx - sx, cy - sy, cz - sz], [cx + sx, cy + sy, cz + sz]);
  mesh.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
  mesh.updateMatrixWorld(true);
  assert.equal(api.replayScissorRect(renderer, camera, [mesh], rect), true, 'random box ' + n + ' is bounded: ' + api.reason());
  // setFromObject on a rotated mesh gives the world AABB of the geometry, the same box replayScissorRect projects.
  assertContains(rect, mesh, 'random box ' + n);
  crossing++;
}
console.log(`held near-plane scissor: ${crossing} near-plane-crossing boxes bounded; every visible point inside its rectangle; boxes behind the camera add nothing`);
