// A ready ranged weapon's flat card may point nearly, but never straight, along the camera ray: the deadzone
// tilts it about the grip just to the cone edge, keeps the grip fixed, and leaves poses outside the cone alone.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx = vm.createContext({ console, Math, Number, Object, Array, Float32Array, Uint8Array, Uint16Array, Uint32Array, Int32Array, Symbol, Map, Set, WeakMap, Error, JSON });
ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js', 'utf8'), ctx);
vm.runInContext(fs.readFileSync('docs/js/ranged-held-view-deadzone.js', 'utf8'), ctx);
const THREE = ctx.THREE, dz = ctx.RangedHeldViewDeadzone;
assert.ok(dz.init({ THREE }));
assert.equal(dz.configure({ minDeg: 15 }).minDeg, 15);

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
camera.position.set(0, 1.2, 3);
camera.updateMatrixWorld(true);
const grip = new THREE.Vector3(-0.04, -0.04, -0.11);
const angleToRay = holder => {
  const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(holder.quaternion);
  const view = holder.position.clone().sub(camera.position).normalize();
  return Math.acos(Math.min(1, Math.abs(axis.dot(view)))) * 180 / Math.PI;
};
const gripWorld = holder => { holder.updateMatrix(); return grip.clone().applyMatrix4(holder.matrix); };

// Straight down the ray (card lying flat, pointing away from the camera).
const holder = new THREE.Object3D();
holder.position.set(0, 1, 0);
holder.scale.setScalar(1.77);
holder.lookAt(camera.position); holder.rotateY(Math.PI); // +Z away from the camera, along the ray.
assert.ok(angleToRay(holder) < 0.5);
const before = gripWorld(holder);
assert.equal(dz.apply(holder, camera, grip), true);
assert.ok(Math.abs(angleToRay(holder) - 15) < 1.0, 'tilted to the cone edge: ' + angleToRay(holder));
assert.ok(gripWorld(holder).distanceTo(before) < 1e-6, 'the trigger-hand grip stays put');

// Already outside the cone: untouched.
const wide = new THREE.Object3D();
wide.position.set(0, 1, 0);
wide.rotation.set(0, 0.6, 0);
const q = wide.quaternion.clone(), p = wide.position.clone();
assert.equal(dz.apply(wide, camera, grip), false);
assert.ok(wide.quaternion.equals(q) && wide.position.equals(p));

// Disabled: untouched.
dz.configure({ enabled: false });
const off = new THREE.Object3D(); off.position.set(0, 1, 0); off.lookAt(camera.position); off.rotateY(Math.PI);
const q2 = off.quaternion.clone();
assert.equal(dz.apply(off, camera, grip), false);
assert.ok(off.quaternion.equals(q2));
console.log('ranged held view deadzone: ok');
