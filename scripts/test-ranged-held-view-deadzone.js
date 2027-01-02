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

 // Load and Fire keep their gestures, but their neutral endpoints must match
 // the actual unloaded/loaded states for both player and NPC playback.
const rangedContext = vm.createContext({ console, Math, Number, Object, Array, Map, Set, WeakMap, JSON, THREE });
rangedContext.window = rangedContext;
vm.runInContext(rangedSource.replace(/\}\)\(\);\s*$/, 'window.__testPoseAtAction = poseAtAction; window.__testIdlePose = idlePose; })();'), rangedContext);
const api = rangedContext.RangedWeapons;
const channels = ['x', 'y', 'z', 'pitch', 'yaw', 'bodyYaw', 'roll'];
const values = p => channels.map(k => p[k]);
const ready = [-.14, .45, .08, -8, 0, 0, 0]; // Posterior-relative: hip-held, stock outside the shoulder.
const empty = [-.05, .55, .19, 16, 65, -52, 50]; // Canted so the limbs clear the bladed torso.
const same = (actual, expected, message) => {
  assert.equal(actual.length, expected.length, message);
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-8, message + ': ' + channels[i]));
};
const editorSource = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
for (const key of ['crossbow', 'scatterbow']) {
  const def = api.config[key];
  api.setLoaded(key, true);
  same(values(api.playerIdlePose(key)), ready, key + ' loaded player aim');
  api.setLoaded(key, false);
  same(values(api.playerIdlePose(key)), empty, key + ' unloaded player rest');
  same(values(rangedContext.__testIdlePose(key, {_rangedLoaded: true})), ready, key + ' loaded NPC aim');
  same(values(rangedContext.__testIdlePose(key, {_rangedLoaded: false})), empty, key + ' unloaded NPC rest');
  for (const [kind, start, end] of [['fire', ready, empty], ['load', empty, ready]]) {
    same(values(rangedContext.__testPoseAtAction(def, kind, 0)), start, key + ' ' + kind + ' starts at correct state');
    same(values(rangedContext.__testPoseAtAction(def, kind, 1)), end, key + ' ' + kind + ' ends at correct state');
    const preset = editorSource.match(new RegExp("id: '" + key + "_" + kind + "'[^\\n]*\\n\\s*neutral: \\{ \\.\\.\\.defaultPose\\(([^)]+)\\)"));
    assert.ok(preset, key + ' ' + kind + ' editor preset exists');
    same(preset[1].split(',').map(Number), start, key + ' ' + kind + ' editor neutral matches runtime');
  }
  same(values(def.firePose.windup), [-.06, .5, .2, -9, 86, -76, 60], key + ' exported fire windup');
  same(values(def.firePose.strike), [-.06, .5, .2, -9, 84, -109, 60], key + ' exported fire strike');
  same(values(def.loadPose.windup), [-.06, .1, .1, 77, 0, -10, 0], key + ' reload windup');
  same(values(def.loadPose.strike), [-.14, .5, .08, -11, 0, 7, 0], key + ' reload strike');
  for (const kind of ['load', 'fire']) {
    const header = editorSource.split('\n').findIndex(line => line.includes("{ id: '" + key + "_" + kind + "', label:"));
    assert.ok(header >= 0);
    const line = editorSource.split('\n')[header + 1];
    for (const phase of ['windup', 'strike']) {
      const args = line.match(new RegExp(phase + ': \\{ \\.\\.\\.defaultPose\\(([^)]+)\\)'));
      assert.ok(args, key + ' ' + kind + ' editor ' + phase);
      same(args[1].split(',').map(Number), values(def[kind + 'Pose'][phase]), key + ' ' + kind + ' ' + phase + ' editor/runtime parity');
    }
  }
  for (const kind of ['load', 'fire']) for (const t of [0, .03, .07, .3, .6, .9, 1]) {
    assert.equal(rangedContext.__testPoseAtAction(def, kind, t).posteriorRelative, true, key + ' ' + kind + ' stays hip-anchored at ' + t);
  }
  assert.equal(def.firePose.windup.yaw, 86, 'fire windup preserved');
  assert.equal(def.firePose.strike.yaw, 84, 'fire strike preserved');
  assert.equal(def.loadPose.windup.pitch, 77, 'reload windup preserved');
  assert.equal(def.loadPose.strike.pitch, -11, 'reload strike preserved');
}
console.log('ranged loaded/unloaded neutral state and recovery: ok');
