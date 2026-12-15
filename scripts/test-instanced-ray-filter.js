#!/usr/bin/env node
'use strict';

// Parity test for the InstancedMesh per-instance ray filter in
// docs/js/camera-occlusion-chunks.js, against the vendored three bundle.
// The bundled InstancedMesh.raycast tests every instance; the filter skips
// instances whose cached world sphere the ray (or bounded segment) cannot
// touch. Hits must be identical to three's own path, for bounded camera
// rays and unbounded picking rays, and must follow instance/world changes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const context = { console, performance: { now: () => Date.now() } };
context.window = context;
vm.createContext(context);
const run = file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
run(process.env.HOBUNJI_THREE_BUNDLE || 'docs/vendor/three/three.global.min.js');
const THREE = context.THREE;
assert.ok(THREE?.InstancedMesh, 'three bundle loaded');
run('docs/js/camera-occlusion-chunks.js');
const api = context.CameraOcclusionChunks;
assert.ok(api.instancedRayFilterStats(), 'filter installed on InstancedMesh.prototype.raycast');

let seed = 13579;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);

function wallOfBricks(count, spread) {
  const geometry = new THREE.BoxGeometry(0.4, 0.2, 0.2);
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < count; i++) {
    e.set(rand() * 0.3, rand() * Math.PI, 0);
    q.setFromEuler(e);
    const sc = 0.6 + rand() * 1.2;
    m.compose(new THREE.Vector3((rand() - 0.5) * spread, rand() * 3, (rand() - 0.5) * spread), q, new THREE.Vector3(sc, sc * (0.7 + rand() * 0.6), sc));
    mesh.setMatrixAt(i, m);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

const sig = hits => hits.map(h => `${h.instanceId}:${h.faceIndex}:${h.distance.toFixed(9)}:${h.object.uuid}`).join('|');

function compare(objects, rays, label) {
  let total = 0;
  for (const [origin, dir, near, far] of rays) {
    const rc = new THREE.Raycaster(origin, dir, near, far);
    api.setInstancedRayFilterEnabled(false);
    const expected = sig(rc.intersectObjects(objects, true));
    api.setInstancedRayFilterEnabled(true);
    const actual = sig(rc.intersectObjects(objects, true));
    assert.strictEqual(actual, expected, `${label}: filtered hits must equal three's per-instance hits`);
    total += expected ? expected.split('|').length : 0;
  }
  return total;
}

function randomRays(n, far) {
  const rays = [];
  for (let i = 0; i < n; i++) {
    const origin = new THREE.Vector3((rand() - 0.5) * 12, rand() * 3, (rand() - 0.5) * 12);
    const dir = new THREE.Vector3(rand() - 0.5, (rand() - 0.5) * 0.6, rand() - 0.5).normalize();
    rays.push([origin, dir, far === Infinity ? 0 : 0.02, far === Infinity ? Infinity : far * (0.3 + rand())]);
  }
  return rays;
}

const group = new THREE.Group();
const a = wallOfBricks(600, 14);
const b = wallOfBricks(300, 8);
b.position.set(2, 0, -3); b.rotation.y = 0.7; b.scale.set(1.3, 1, 0.8);
group.add(a, b);
group.updateMatrixWorld(true);

const before = api.instancedRayFilterStats();
const boundedHits = compare([group], randomRays(160, 3), 'bounded boom rays');
const pickHits = compare([group], randomRays(80, Infinity), 'unbounded picking rays');
assert.ok(boundedHits > 20 && pickHits > 20, `rays must actually hit bricks (bounded ${boundedHits}, picking ${pickHits})`);
const after = api.instancedRayFilterStats();
assert.ok(after.instancesSkipped > (after.instancesTested - before.instancesTested) * 5,
  'bounded rays must skip the large majority of instances');

// Instance edits, count changes and moving the mesh must invalidate the cache.
const m = new THREE.Matrix4().makeTranslation(0, 1, 0);
for (let i = 0; i < 50; i++) a.setMatrixAt(i, m);
a.instanceMatrix.needsUpdate = true;
compare([group], randomRays(60, 3).concat([[new THREE.Vector3(0, 1, -2), new THREE.Vector3(0, 0, 1), 0.02, 4]]), 'after instance edit');
a.count = 200;
compare([group], randomRays(60, 3), 'after count change');
group.position.set(1.5, 0.2, -0.7); group.rotation.y = 0.4;
group.updateMatrixWorld(true);
compare([group], randomRays(60, 3), 'after moving the parent');
assert.ok(api.instancedRayFilterStats().rebuilds >= 4, 'cache rebuilt after each change');

console.log(`PASS instanced ray filter: parity over ${boundedHits} bounded and ${pickHits} picking hits; skipped ${after.instancesSkipped} of ${after.instancesSkipped + after.instancesTested} instance tests`);

// The game loads the WebGPU bundle by default; run the same checks against it.
if (!process.env.HOBUNJI_THREE_BUNDLE) {
  require('child_process').execFileSync(process.execPath, [__filename], {
    stdio: 'inherit', env: { ...process.env, HOBUNJI_THREE_BUNDLE: 'docs/vendor/three/three.webgpu.global.min.js' },
  });
}
