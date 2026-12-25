#!/usr/bin/env node
'use strict';

// The in-game Kurraya hold: left hand on the neck, right hand plucking, neck parallel to the portrait and in front. The two hand
// models carry different built-in turns, so the neck hand is checked as RENDERED, not just by socket angles.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const sandbox = { console, setTimeout, clearTimeout, performance };
sandbox.window = sandbox.self = sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const file of ['docs/vendor/three/three.global.min.js', 'docs/js/kurraya-instrument.js'])
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, { filename: file });
const { THREE, KurrayaInstrument: kurraya } = sandbox;

const halfTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.2, -0.4));
const authored = { x: -0.13, y: 0.07, z: 0.085, pitch: 12, yaw: -20, roll: 52 };
const calibrationPosition = { x: 0.011, y: -0.009, z: 0.023 };

// The plucking hand is the authored free RIGHT hand, not a reflection of it.
const pluck = kurraya.pluckHandPose(THREE, authored, calibrationPosition);
const socketAt = pluck.rendered.clone().sub(new THREE.Vector3(0.011, -0.009, 0.023).applyQuaternion(pluck.quaternion));
assert(socketAt.distanceTo(new THREE.Vector3(authored.x, authored.y, authored.z)) < 1e-9);

// The fretting hand is the LEFT hand: it must render as the exact reflection (across the holder) of a right hand seated on the neck.
const holder = new THREE.Group(), assembly = new THREE.Group();
assembly.userData.kurrayaNeckY = 0.2;
holder.add(assembly);
const neck = new THREE.Vector3(0, 0.2, 0);
const gripSocket = () => ({ position: new THREE.Vector3(), quaternion: tilt.clone() });
for (const calibration of [new THREE.Quaternion(), halfTurn.clone(), tilt]) {
  const rightBasis = calibration.clone().multiply(halfTurn), leftBasis = calibration.clone(); // Same rule as rig.copyGripWristBasis.
  const offsetFor = q => new THREE.Vector3(0.011, -0.009, 0.023).applyQuaternion(q);
  const left = gripSocket();
  assert.equal(kurraya.seatFretHand(THREE, holder, left, 0.1, rightBasis, leftBasis, offsetFor), true);
  const seatQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(25 * Math.PI / 180, 0, 0, 'YXZ'));
  const rightQ = tilt.clone().multiply(seatQ);
  const rightSocket = neck.clone().add(new THREE.Vector3(0, 0.2, -0.7).multiplyScalar(0.1).applyQuaternion(rightQ));
  const render = (position, quaternion, basis, scaleX, point) => point.clone().multiply(new THREE.Vector3(scaleX, 1, 1))
    .applyQuaternion(basis).add(new THREE.Vector3(0.011, -0.009, 0.023)).applyQuaternion(quaternion).add(position);
  for (const [x, y, z] of [[0, 0, 0], [0.05, 0, 0], [0, 0.05, 0], [0, 0, 0.05]]) {
    const point = new THREE.Vector3(x, y, z);
    const expected = render(rightSocket, rightQ, rightBasis, -1, new THREE.Vector3(-x, y, -z)); // Right model = left flipped in X; then a half-roll about the fingers (model Y).
    const actual = render(left.position, left.quaternion, leftBasis, 1, point);
    assert(actual.distanceTo(new THREE.Vector3(-expected.x, expected.y, expected.z)) < 1e-6, 'the neck hand must be the seated right hand mirrored, palm turned up into the neck');
  }
}

// The fretting hand's middle must not sit on the flat neck, or the neck slices through the palm.
const identity = new THREE.Quaternion();
const seated = unit => {
  const socket = gripSocket();
  kurraya.seatFretHand(THREE, holder, socket, unit, identity, identity);
  return socket.position.distanceTo(neck);
};
assert(seated(0.1) > 0.03, 'the fretting hand must be seated clear of the neck plane');
assert(Math.abs(seated(0.2) - 2 * seated(0.1)) < 1e-9, 'the fretting hand seat must scale with the hand');
assert.equal(kurraya.seatFretHand(THREE, new THREE.Group(), gripSocket(), 0.1, identity, identity), false,
  'without a live Kurraya the ordinary grip must be left alone');

// The plucking hand keeps its place on the instrument wherever a body's height or ground clearance puts it.
const pose = { x: 0.079, y: 0.175, z: 0.25, roll: 7, scale: 0.85, posteriorRelative: true }, hold = new THREE.Group(), body = new THREE.Group();
assembly.rotation.set(0, 0, -72.398815421906 * Math.PI / 180); // Authored tilt: an identity read-back.
hold.add(assembly); body.add(hold);
kurraya.applyPlayerHeldPose(hold, pose, -0.205, 0.132);
pose.posteriorHandOrigin = { x: -0.014, y: 0.037, z: -0.22 };
pose.posteriorHandOrigin.spine = 0.4;
hold.position.set(-0.014 + pose.x, 0.037 + pose.y * 0.4, -0.22 + pose.z); hold.scale.setScalar(pose.scale); // The hold the hand was authored against.
const target = new THREE.Vector3(0.12, 0.06, 0.1);
assert(kurraya.pluckHandWorld(THREE, hold, target).distanceTo(target) < 1e-6, 'the reference hold must keep the authored hand position exactly');
hold.position.y -= 0.3; hold.position.x += 0.05;
assert(kurraya.pluckHandWorld(THREE, hold, target).distanceTo(target.clone().add(new THREE.Vector3(0.05, -0.3, 0))) < 1e-6,
  'the plucking hand must follow the instrument on other bodies');
assert.match(fs.readFileSync(path.join(root, 'docs/js/kurraya-instrument.js'), 'utf8'), /root: assembly, groundPoseIdle: true/,
  'ground clearance must not switch off during a note, or the instrument jumps on every pluck');

// One rendered instrument size for every body, whatever stretch the species rig puts on the holder's parent.
const near = (a, b) => Math.abs(a - b) < 1e-9;
body.scale.set(1.225, 1.225, 1.225); // Kenkari
assert(near(kurraya.bodyScale(pose, 'kenkari', 'male', null, body) * 1.225, 0.58));
body.scale.set(0.7, 0.725, 0.7); // Engh-sho
assert(near(kurraya.bodyScale(pose, 'engh-sho', 'male', null, body) * Math.sqrt(0.7 * 0.725), 0.58), 'the rig stretch must not resize the instrument');
assert.match(fs.readFileSync(path.join(root, 'docs/js/npc-held-equipment-v4.js'), 'utf8'), /instrument\.bodyScale\([\s\S]*?holder\.parent\)/, 'NPC performers use the same sizing');

// A posterior-relative pose sits at the same offset from every body's hips, with no hand or species mapping.
const avatarRoot = new THREE.Group(); body.add(avatarRoot);
avatarRoot.userData.neckRig = { spineBase: { y: 0.3 }, spinePosteriorY: -0.1 }; // A 0.4 spine.
for (const [stretch, hip] of [[1.225, 0.2], [0.85, 0.34], [0.725, 0.6]]) {
  body.scale.setScalar(stretch);
  assert(kurraya.placeFromPosterior(hold, avatarRoot, pose, hip));
  assert(near(hold.position.x, pose.x) && near(hold.position.y - hip, pose.y * 0.4) && near(hold.position.z, pose.z));
}
assert.equal(kurraya.placeFromPosterior(hold, avatarRoot, pose, undefined), false, 'bodies without legs keep the hand-derived position');
// By default the hold hangs below the shoulders, the same rendered distance on every body.
let shoulder = 0.28;
sandbox.HobunjiSpeciesPoseScale = { shoulderTargetsFor: () => ({ left: { y: shoulder }, right: { y: shoulder } }) };
for (const [stretch, y] of [[1.225, 0.28], [0.85, 0.384], [0.725, 0.692]]) {
  body.scale.setScalar(stretch); shoulder = y;
  assert(kurraya.hangFromShoulders(hold, avatarRoot, { y: 0.08 }));
  assert(near((y - hold.position.y) * stretch, 0.096), 'shoulder-to-instrument distance must match across species');
}

// The Attack Editor previews the game hold through the same code, and drops to the raw authoring space for gizmos and read-backs.
const flip = new THREE.Group(); flip.userData = { kurrayaAssembly: true, kurrayaFrontHeight: 1 };
kurraya.setAssemblyGameView(flip, true);
assert.equal(flip.scale.x, 1, 'the game hold is not mirrored'); assert(flip.userData.kurrayaNeckY > 0);
assert.equal(flip.rotation.y, 0, 'no baked y turn: the neck stays parallel to the portrait');
const gameSlant = flip.rotation.z;
kurraya.setAssemblyGameView(flip, false);
assert.equal(flip.rotation.z, gameSlant, 'the game and the raw authoring view share one tilt'); assert.equal(flip.rotation.y, 0); assert.equal(flip.userData.kurrayaNeckY, undefined);
const editor = fs.readFileSync(path.join(root, 'docs/tools/attack-animation-editor/index.html'), 'utf8');
assert.match(editor, /instrument\.applyPlayerHeldPose\(toolHolder/, 'the editor preview must use the game hold, not a copy of it');
assert.match(editor, /gizmoMode === 'off' && !kurrayaRawPreview/, 'gizmo edits must stay in the raw authoring space');
assert.match(editor, /showsGameKurraya: \(\) => kurrayaGameView/, 'the hand driver must learn which space is shown');


console.log('Kurraya hand checks passed.');
