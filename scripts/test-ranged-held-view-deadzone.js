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

 // Exercise the actual authored bow orientation, not just a synthetic straight-on card.
 // A camera offset can make the old normal-plane correction jump from pitching up
 // to pitching down while the reticle continues to rise.
dz.configure({ enabled: true });
const rangedSource = fs.readFileSync('docs/js/combat/ranged-weapons.js', 'utf8');
const authored = rangedSource.match(/const AUTHORED_FIRE_POSE = \{\s*neutral: (\{[^\n]+\}),/);
assert.ok(authored, 'authored fire neutral is available');
const pose = Function('return (' + authored[1] + ')')();
const rad = Math.PI / 180;
const up = new THREE.Vector3(0, 1, 0);
const xAxis = new THREE.Vector3(1, 0, 0);
const zAxis = new THREE.Vector3(0, 0, 1);
const pivot = new THREE.Vector3(0, .45, 0);
const elevation = h => Math.asin(new THREE.Vector3(0, 0, 1).applyQuaternion(h.quaternion).y);
let corrected = 0;
for (const heading of [0, 90, 180, 270]) {
  for (const offset of [-.5, -.18, .18, .5]) {
    let previous = -Infinity;
    for (let pitch = -60; pitch <= 60; pitch++) {
      const qYaw = new THREE.Quaternion().setFromAxisAngle(up, heading * rad);
      const qPitch = new THREE.Quaternion().setFromAxisAngle(xAxis, -pitch * rad);
      const ray = new THREE.Vector3(0, Math.sin(pitch * rad), Math.cos(pitch * rad));
      camera.position.copy(new THREE.Vector3(offset, .6, 0).addScaledVector(ray, -1.55).applyQuaternion(qYaw).add(pivot));
      camera.updateMatrixWorld(true);
      const bow = new THREE.Object3D();
      bow.quaternion.setFromAxisAngle(up, (pose.yaw + pose.bodyYaw) * rad)
        .multiply(new THREE.Quaternion().setFromAxisAngle(xAxis, pose.pitch * rad))
        .multiply(new THREE.Quaternion().setFromAxisAngle(zAxis, pose.roll * rad))
        .premultiply(qPitch).premultiply(qYaw);
      bow.position.set(-.45 + pose.x, pose.y, pose.z).applyAxisAngle(up, pose.bodyYaw * rad)
        .applyQuaternion(qPitch).applyQuaternion(qYaw).add(pivot);
      bow.scale.setScalar(pose.scale);
      bow.position.addScaledVector(grip.clone().applyQuaternion(bow.quaternion), 1 - pose.scale);
      const pitchBefore = elevation(bow), gripBefore = gripWorld(bow);
      if (dz.apply(bow, camera, grip)) corrected++;
      const pitchAfter = elevation(bow);
      assert.ok(Math.abs(pitchAfter - pitchBefore) < 1e-7, 'camera correction preserves authored elevation');
      assert.ok(pitchAfter >= previous - 1e-7, 'raising reticle never lowers crossbow');
      assert.ok(gripWorld(bow).distanceTo(gripBefore) < 1e-6, 'grip remains anchored through aim sweep');
      assert.ok(Math.abs(dz.getDebug().yawDeg) <= 30 + 1e-7, 'view-only yaw is bounded');
      previous = pitchAfter;
    }
  }
}
assert.ok(corrected > 0, 'sweep actually exercises camera correction');

// When the bow is vertical, rotating around world up cannot fix end-on viewing.
// Do not sacrifice intended elevation just to make the sprite more visible.
const vertical = new THREE.Object3D();
vertical.quaternion.setFromAxisAngle(xAxis, -Math.PI / 2);
camera.position.set(0, -3, 0); camera.updateMatrixWorld(true);
const verticalBefore = vertical.quaternion.clone();
assert.equal(dz.apply(vertical, camera, grip), false);
assert.ok(vertical.quaternion.equals(verticalBefore));
assert.equal(dz.getDebug().reason, 'vertical-axis');
console.log('ranged authored pitch sweeps:', corrected, 'corrected frames');

console.log('ranged held view deadzone: ok');
