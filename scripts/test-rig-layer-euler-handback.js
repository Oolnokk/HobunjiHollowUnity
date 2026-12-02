#!/usr/bin/env node
'use strict';

// Gameplay writes only `rotation.y` for a facing. A named quaternion layer on such a node composes through
// `node.quaternion`, and handing the clean pose back with `quaternion.copy()` re-derives Euler as
// (+/-PI, PI - yaw, +/-PI) for every heading past +/-90 degrees. Each later `rotation.y` write then faced the
// mirrored way. The mount vault removes its tilt layer EVERY FRAME before the native renderer writes the
// heading, so a vault facing past 90 degrees mirrored the mount for its whole flight.
//
// Runs the production rig-transform-layers.js against real three.js r128 (the fast suite skips when optional
// three is absent; the regression-suite workflow installs three@0.128.0).
const assert = require('node:assert/strict');
const fs = require('node:fs');
let THREE;
try { THREE = require('three'); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip - rig layer Euler handback (three not installed)');
  process.exit(0);
}

const clock = { t: 0 };
const win = { THREE, performance: { now: () => clock.t } };
new Function('window', 'globalThis', fs.readFileSync('docs/js/rig-transform-layers.js', 'utf8'))(win, win);
const C = win.ActorRigCompositor;
assert(C && typeof C.setQuaternion === 'function', 'production compositor loaded');

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const tilt = (angle = 0.2) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
const bearing = node => { const v = new THREE.Vector3(0, 0, 1).applyQuaternion(node.quaternion); return Math.atan2(v.x, v.z); };
const facingError = (node, yaw) => Math.abs(wrap(bearing(node) - yaw));
function assertAuthoredEuler(node, yaw, label) {
  assert(Math.abs(node.rotation.x) < 1e-6 && Math.abs(node.rotation.z) < 1e-6 && Math.abs(node.rotation.y - yaw) < 1e-6,
    `${label}: expected authored Euler (0, ${yaw}, 0), got (${node.rotation.x.toFixed(3)}, ${node.rotation.y.toFixed(3)}, ${node.rotation.z.toFixed(3)})`);
}
// Headings on both sides of +/-90 degrees, including the +/-PI seam.
const HEADINGS = [0.6, 1.2, 2.4, -2.4, 3.0, -3.0];

for (const yaw of HEADINGS) {
  // Clearing the only layer hands the authored Euler back.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'sway', tilt());
    C.clear(node, 'sway');
    assertAuthoredEuler(node, yaw, `clear @ ${yaw}`);
    node.rotation.y = yaw + 0.1; // the next gameplay write of only Y
    assert(facingError(node, yaw + 0.1) < 1e-6, `facing after clear @ ${yaw}`);
  }
  // Two layers released one after the other, and clearAll.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'a', tilt()); C.setQuaternion(node, 'b', tilt(-0.1));
    C.clear(node, 'a'); C.clear(node, 'b');
    assertAuthoredEuler(node, yaw, `two layers @ ${yaw}`);
    const all = new THREE.Object3D(); all.rotation.y = yaw;
    C.setQuaternion(all, 'a', tilt()); C.clearAll(all);
    assertAuthoredEuler(all, yaw, `clearAll @ ${yaw}`);
  }
  // A lease that expires while nothing else touches the node.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'lease', tilt(), { leaseMs: 100 });
    clock.t += 500; C.expireStale(clock.t);
    assertAuthoredEuler(node, yaw, `lease expiry @ ${yaw}`);
  }
  // Native solver publication while a layer is live: unspecified axes come from the authored Euler.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'a', tilt());
    assert.equal(C.setSolvedEulerAxes(node, undefined, yaw + 0.3, undefined), true);
    C.clear(node, 'a');
    assertAuthoredEuler(node, yaw + 0.3, `setSolvedEulerAxes @ ${yaw}`);
    const full = new THREE.Object3D(); full.rotation.y = yaw;
    C.setQuaternion(full, 'a', tilt());
    assert.equal(C.setSolvedEuler(full, 0, yaw + 0.3, 0), true);
    C.clear(full, 'a');
    assertAuthoredEuler(full, yaw + 0.3, `setSolvedEuler @ ${yaw}`);
  }
  // Absolute Euler handoff by axis.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'a', tilt());
    assert.equal(C.setAbsoluteBase(node, 'rotation', 'y', yaw + 0.3), true);
    C.clear(node, 'a');
    assertAuthoredEuler(node, yaw + 0.3, `setAbsoluteBase @ ${yaw}`);
  }
  // A scoped absolute action captured over a live layer hands back the authored Euler, not the composed one.
  {
    const node = new THREE.Object3D(); node.rotation.y = yaw;
    C.setQuaternion(node, 'a', tilt());
    const session = C.createAbsoluteSession('action');
    assert.equal(session.capture(node, ['quaternion']), true);
    node.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw + 1);
    session.stamp(); session.release(); C.clear(node, 'a');
    assertAuthoredEuler(node, yaw, `absolute session over layer @ ${yaw}`);
  }
}

// The mount vault's real per-frame sequence (mount-system.js): remove the tilt, let the native renderer write
// the heading, then re-apply the tilt. The renderer must always see a clean base facing the intended way.
for (const start of [0.6, 1.2, 2.4, -2.4, 3.0]) {
  const group = new THREE.Object3D();
  let yaw = start, applied = false, worst = 0;
  for (let frame = 0; frame < 40; frame++) {
    yaw += 0.02;
    if (applied) { C.clear(group, 'mount-vault-tilt'); applied = false; } // removeMountVaultTilt
    group.rotation.y = yaw; // updateCreatureMesh: grp.rotation.y = c.groupRot
    worst = Math.max(worst, facingError(group, yaw));
    if (frame >= 3) { // applyMountVaultTilt: world-axis stroke converted to a local postmultiply delta
      const inverse = group.quaternion.clone().invert();
      const axis = new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw));
      const delta = inverse.multiply(new THREE.Quaternion().setFromAxisAngle(axis, 0.35)).multiply(group.quaternion);
      applied = C.setQuaternion(group, 'mount-vault-tilt', delta);
    }
  }
  assert(worst < 1e-6, `vault from heading ${start}: native renderer saw a facing error of ${worst.toFixed(3)} rad`);
  C.clearAll(group);
}

// Nodes without a usable Euler (lightweight fixtures) keep the previous quaternion-only behavior.
{
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 2.4);
  const node = { quaternion: q.clone(), position: { x: 0, y: 0, z: 0 } };
  assert.equal(C.setQuaternion(node, 'fixture', tilt()), true);
  assert.equal(C.clear(node, 'fixture'), true);
  assert(Math.abs(1 - Math.abs(node.quaternion.dot(q))) < 1e-6, 'quaternion-only node returns to its clean rotation');
}

console.log('PASS rig layer Euler handback: authored heading survives every layer, solver, handoff and vault path');
