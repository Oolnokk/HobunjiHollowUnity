#!/usr/bin/env node
'use strict';
// Shoulder-rested Heavy Neutral, positional head clearance
// (docs/js/combat/shared-attack-pose.js applyShoulderRest, pinned path).
// Runs the shipping solver against the vendored three.js bundle with a flat
// head card on a neck joint and a transverse haft pinned behind the neck:
//  - the unturned head leaves the authored pose exactly untouched,
//  - a backward head tilt never lets the haft pass through the head card,
//  - the weapon is a smooth, history-free function of the head pose
//    (a baked blend space: no ~180 degree swings, no jitter),
//  - the shoulder pin stays fixed while the haft clears the head,
//  - returning the head to rest restores the authored pose exactly.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { console, navigator: {}, self: {} };
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/vendor/three/three.global.min.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'docs/js/combat/shared-attack-pose.js'), 'utf8'), context);
const THREE = context.THREE, SAP = context.SharedAttackPose;
const rad = d => d * Math.PI / 180;

// Body faces +Z. The head card spans x in [-.2,.2], from the neck up 0.4.
const body = new THREE.Object3D();
const neck = new THREE.Object3D(); neck.position.set(0, 1.5, 0); body.add(neck);
const toolBase = new THREE.Object3D(); body.add(toolBase);
const holder = new THREE.Object3D(); toolBase.add(holder);
const mesh = new THREE.Object3D(); holder.add(mesh);
const half = Math.hypot(.7, .2) / 2;
const plane = new THREE.Mesh(new THREE.BufferGeometry());
plane.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-.02, -half, 0), new THREE.Vector3(.02, half, 0));
mesh.add(plane); mesh.userData.toolPlane = plane;
// Haft behind the neck (z=-.06), rising toward the head side.
const haftA = new THREE.Vector3(.45, 1.45, -.06), haftB = new THREE.Vector3(-.25, 1.65, -.06);
const authoredQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), haftB.clone().sub(haftA).normalize());
const authoredP = haftA.clone().add(haftB).multiplyScalar(.5);
const shoulder = new THREE.Vector3(.25, 1.5, -.06);
const avatar = new THREE.Object3D(); avatar.add(body);
avatar.userData = {
  neckRig: { neckJoint: neck, headBoundsPx: { left: 0, right: 100, top: 0, bottom: 100 }, neckLocal: { x: 0, y: -.2, z: 0 } },
  sourceCanvas: { width: 100, height: 100 }, portraitModelWidth: .4, portraitModelHeight: .4,
  proceduralHandRig: { shoulderRestWorldPoints(fraction, neutral, live, pixel) {
    neutral.copy(shoulder); live.copy(shoulder); pixel.x = 50; pixel.y = 90; pixel.source = 'test'; return true;
  } },
};
const pose = { shoulderRested: true, shoulderLeadDeg: 5, shoulderPivotPercent: 70, bodyYaw: 0, x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, scale: 1 };

const frame = (pitchDeg, yawDeg = 0) => { // One editor/game frame: authored pose, then the solver.
  neck.rotation.set(rad(pitchDeg), rad(yawDeg), 0, 'YXZ');
  holder.position.copy(authoredP); holder.quaternion.copy(authoredQ);
  avatar.updateMatrixWorld(true);
  SAP.applyShoulderRest(THREE, holder, mesh, avatar, body, pose, 0, null, null, null);
  avatar.updateMatrixWorld(true);
  return holder.quaternion.clone();
};
const haftWorld = () => {
  const a = new THREE.Vector3(0, -half, 0), b = new THREE.Vector3(0, half, 0);
  return [plane.localToWorld(a), plane.localToWorld(b)];
};
// Over the head ellipse, every haft point must be behind the card.
const throughHead = () => {
  const [a, b] = haftWorld(), inv = neck.matrixWorld.clone().invert();
  let worst = -Infinity;
  for (let i = 0; i <= 60; i++) {
    const p = a.clone().lerp(b, i / 60).applyMatrix4(inv); // Neck-local: card is z=0, x in [-.2,.2], y in [0,.4].
    if ((p.x / .2) ** 2 + ((p.y - .2) / .2) ** 2 < 1) worst = Math.max(worst, p.z);
  }
  return worst;
};
const angle = (q1, q2) => 2 * Math.acos(Math.min(1, Math.abs(q1.dot(q2)))) * 180 / Math.PI;

// 1) Unturned head: exactly the authored (shoulder-rest off) pose.
frame(0);
assert.ok(holder.position.distanceTo(authoredP) < 1e-12, 'resting head keeps the authored position');
assert.ok(angle(holder.quaternion, authoredQ) < 1e-6, 'resting head keeps the authored rotation');
assert.ok(throughHead() < 0, 'fixture starts with the haft behind the head');
const restPin = holder.localToWorld(SAP.shoulderRestAttachmentFor(holder).point.clone()); // Authored haft point nearest the shoulder.

// 2) Backward tilt: without the solver the card sweeps through the haft.
neck.rotation.set(rad(-40), 0, 0, 'YXZ'); holder.position.copy(authoredP); holder.quaternion.copy(authoredQ); avatar.updateMatrixWorld(true);
assert.ok(throughHead() > 0, 'fixture: a 40 degree back tilt puts the head card through the uncorrected haft');
frame(0);
for (let p = 0; p >= -45; p -= 1) {
  frame(p);
  assert.ok(throughHead() < 1e-9, `back tilt ${p} degrees: haft stays behind the head (${throughHead().toFixed(4)})`);
  const pin = SAP.shoulderRestAttachmentFor(holder);
  assert.ok(pin, 'pin attachment remains active');
  assert.ok(holder.localToWorld(pin.point.clone()).distanceTo(restPin) < 1e-6, 'clearance rotates about the fixed shoulder pin');
}

// 3) A blend space over the head pose: the weapon is a continuous function
//    of where the head points (no ~180 degree swings, no jitter), and the
//    same head pose always gives the same weapon pose, whatever came before.
let maxRate = 0;
for (let yaw = -80; yaw <= 80; yaw += 10) {
  let previous = frame(-45, yaw);
  for (let p = -44.5; p <= 30; p += .5) {
    const q = frame(p, yaw); maxRate = Math.max(maxRate, angle(q, previous) / .5); previous = q;
  }
}
for (let p = -40; p <= 30; p += 10) {
  let previous = frame(p, -85);
  for (let yaw = -84.5; yaw <= 85; yaw += .5) {
    const q = frame(p, yaw); maxRate = Math.max(maxRate, angle(q, previous) / .5); previous = q;
  }
}
assert.ok(maxRate <= 4, `weapon moves at most 4 degrees per degree of head motion (got ${maxRate.toFixed(2)})`);
const fresh = frame(-30, 25);
let seed = 7; const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < 200; i++) frame((rand() - .5) * 90, (rand() - .5) * 180);
{ const drift = angle(frame(-30, 25), fresh); assert.ok(drift < 1e-4, `the weapon pose depends only on the head pose, not on its history (${drift})`); }

// 4) Back at rest the authored pose returns exactly.
for (let i = 0; i < 40; i++) frame(0);
assert.ok(holder.position.distanceTo(authoredP) < 1e-9, 'rest restores the authored position');
assert.ok(angle(holder.quaternion, authoredQ) < 1e-6, 'rest restores the authored rotation');

console.log('shoulder rest head clearance: rest exact, back tilt clear, smooth blend space, pinned PASS');


// Gameplay's scene-sibling holder must match the editor's body-parented holder,
// even when it binds at a turned head pose and then walks/rotates without rebaking.
const scene = new THREE.Object3D();
scene.add(avatar);
const originalToolParent = holder.parent;
avatar.userData.proceduralHandRig.shoulderRestWorldPoints=(fraction,neutral,live,pixel)=>{
  body.localToWorld(neutral.copy(shoulder));
  live.copy(shoulder).add(new THREE.Vector3(.035*Math.sin(neck.rotation.y),.02*Math.sin(neck.rotation.x),.025*Math.sin(neck.rotation.y)));
  body.localToWorld(live);
  pixel.x=50;pixel.y=90;pixel.source='test-skinned-turn';return true;
};
function parityFrame(sibling,heading,pitch,yaw,offset=0){
  body.rotation.y=rad(heading);body.position.set(offset,0,-offset*.4);
  neck.rotation.set(rad(pitch),rad(yaw),0,'YXZ');
  (sibling?scene:originalToolParent).add(holder);
  scene.updateMatrixWorld(true);
  holder.position.copy(authoredP);holder.quaternion.copy(authoredQ);
  if(sibling){
    scene.worldToLocal(body.localToWorld(holder.position));
    holder.quaternion.premultiply(body.getWorldQuaternion(new THREE.Quaternion()));
  }
  scene.updateMatrixWorld(true);
  SAP.applyShoulderRest(THREE,holder,mesh,avatar,body,pose);
  scene.updateMatrixWorld(true);
  return {position:body.worldToLocal(holder.getWorldPosition(new THREE.Vector3())),
    quaternion:body.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(holder.getWorldQuaternion(new THREE.Quaternion())),
    debug:SAP.shoulderRestSnapshot()};
}
const parityCases=[[0,-40,0],[90,-40,0],[180,-30,25],[-90,-35,-35],[45,-40,0],[135,0,0]];
SAP.invalidateShoulderRest(holder);
parityFrame(false,0,0,0);
const editorExpected=parityCases.map(([heading,pitch,yaw])=>parityFrame(false,heading,pitch,yaw));
SAP.invalidateShoulderRest(holder);
parityFrame(true,0,-40,25);
const gameplayBinds=SAP.shoulderRestSnapshot().haftBinds;
for(let i=0;i<parityCases.length;i++){
  const actual=parityFrame(true,...parityCases[i],i*.7);
  assert.ok(actual.position.distanceTo(editorExpected[i].position)<1e-6,'world-parent position matches editor at '+parityCases[i]);
  assert.ok(angle(actual.quaternion,editorExpected[i].quaternion)<1e-4,'world-parent rotation matches editor at '+parityCases[i]);
  assert.equal(actual.debug.haftBinds,gameplayBinds,'turning or walking does not recalibrate the haft');
}
console.log('shoulder rest editor/game scene-parent parity: PASS');

// Independently composed portrait motion must never become the heavy rest's neutral reference.
{
  body.rotation.set(0,0,0);body.position.set(0,0,0);
  const shift = new THREE.Vector3(.04,.03,.02);
  let tilted = false;
  const rig = avatar.userData.proceduralHandRig;
  rig.shoulderRestWorldPoints=(fraction,neutral,live,pixel)=>{
    body.localToWorld(neutral.copy(shoulder));
    live.copy(shoulder);if(tilted)live.add(shift);body.localToWorld(live);
    pixel.x=50;pixel.y=90;pixel.source='test-composed-translation';return true;
  };
  rig.copyUncomposedShoulderBodyPoint=(body,pixel,worldPoint,out)=>{
    body.worldToLocal(out.copy(worldPoint));if(tilted)out.sub(shift);return true;
  };
  SAP.invalidateShoulderRest(holder);
  tilted=true; // Bind while a temporary portrait contribution is active.
  const initial=parityFrame(false,0,0,0);
  assert.ok(initial.position.distanceTo(authoredP.clone().add(shift))<1e-6,'first tilted bind carries the translation');
  tilted=false;
  assert.ok(parityFrame(false,0,0,0).position.distanceTo(authoredP)<1e-6,'neutral reference is restored without drift');
  tilted=true;
  assert.ok(parityFrame(false,0,0,0).position.distanceTo(initial.position)<1e-6,'repeated portrait tilt remains translational');
  assert.ok(angle(parityFrame(false,0,0,0).quaternion,authoredQ)<1e-6,'translation does not rotate the weapon');
}
