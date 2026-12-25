#!/usr/bin/env node
'use strict';

// The in-game Kurraya hold is the mirror of the Attack Editor's: the authored free right hand becomes the left plucking
// hand. The two hand models carry different built-in turns, so this checks the RENDERED hand, not just the socket angles.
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

for (const calibration of [new THREE.Quaternion(), halfTurn.clone(), tilt]) {
  const rightBasis = calibration.clone().multiply(halfTurn), leftBasis = calibration.clone(); // Same rule as rig.copyGripWristBasis.
  const hand = kurraya.mirrorFreeHand(THREE, authored, rightBasis, leftBasis, calibrationPosition);
  const rad = Math.PI / 180;
  const socket = hand.rendered.clone().sub(new THREE.Vector3(calibrationPosition.x, calibrationPosition.y, calibrationPosition.z).applyQuaternion(hand.quaternion)); // As the frame driver places it.
  const authoredQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(authored.pitch * rad, authored.yaw * rad, authored.roll * rad, 'YXZ'));
  const render = (position, quaternion, basis, scaleX, point) => point.clone().multiply(new THREE.Vector3(scaleX, 1, 1))
    .applyQuaternion(basis).add(new THREE.Vector3(calibrationPosition.x, calibrationPosition.y, calibrationPosition.z))
    .applyQuaternion(quaternion).add(position);
  for (const [x, y, z] of [[0, 0, 0], [0.05, 0, 0], [0, 0.05, 0], [0, 0, 0.05]]) {
    const point = new THREE.Vector3(x, y, z);
    const right = render(new THREE.Vector3(authored.x, authored.y, authored.z), authoredQ, rightBasis, -1, point); // The right model is the left one flipped in X.
    const left = render(socket, hand.quaternion, leftBasis, 1, point);
    assert(left.distanceTo(new THREE.Vector3(-right.x, right.y, right.z)) < 1e-6,
      'the plucking hand must render as the exact reflection of the authored right hand (palm to the strings)');
  }
}

// The fretting hand's middle must not sit on the flat neck, or the neck slices through the palm.
const holder = new THREE.Group(), assembly = new THREE.Group();
assembly.userData.kurrayaNeckY = 0.2;
holder.add(assembly);
const seated = unit => {
  const socket = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
  assert.equal(kurraya.seatFretHand(THREE, holder, socket, unit), true);
  return socket.position.distanceTo(new THREE.Vector3(0, 0.2, 0));
};
assert(seated(0.1) > 0.03, 'the fretting hand must be seated clear of the neck plane');
assert(Math.abs(seated(0.2) - 2 * seated(0.1)) < 1e-9, 'the fretting hand seat must scale with the hand');
assert.equal(kurraya.seatFretHand(THREE, new THREE.Group(), { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, 0.1), false,
  'without a live Kurraya the ordinary grip must be left alone');

// The plucking hand keeps its place on the instrument wherever a body's height or ground clearance puts it.
const pose = { x: 0.27, y: 0.08, z: 0.03, roll: 7, scale: 0.85 }, hold = new THREE.Group(), body = new THREE.Group();
assembly.rotation.set(0, -0.09, 1.26); assembly.scale.x = -1;
hold.add(assembly); body.add(hold);
kurraya.applyPlayerHeldPose(hold, pose, -0.205, 0.132);
hold.scale.setScalar(pose.scale); // The size the hand was authored against.
const target = new THREE.Vector3(0.12, 0.06, 0.1);
assert(kurraya.pluckHandWorld(THREE, hold, target).distanceTo(target) < 1e-6, 'the reference body must keep the authored hand position exactly');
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

// The instrument hangs the same rendered distance below every body's authored shoulders.
sandbox.HeldActionAnimations = { kurrayaPlayNote: { poses: { neutral: { y: 0.08 } } } };
let shoulder = 0.28;
sandbox.HobunjiSpeciesPoseScale = { shoulderTargetsFor: () => ({ left: { y: shoulder }, right: { y: shoulder } }) };
const avatarRoot = new THREE.Group(); body.add(avatarRoot);
for (const [stretch, y] of [[1.225, 0.28], [0.85, 0.384], [0.725, 0.692]]) {
  body.scale.setScalar(stretch); shoulder = y;
  assert(kurraya.hangFromShoulders(hold, avatarRoot, { y: 0.08 }));
  assert(near((y - hold.position.y) * stretch, 0.096), 'shoulder-to-instrument distance must match across species');
}
assert.match(fs.readFileSync(path.join(root, 'docs/js/species-pose-scaling.js'), 'utf8').split('window.HobunjiSpeciesPoseScale = ')[1], /^\s*shoulderTargetsFor,/m,
  'the shoulder lookup must be exported, or every body silently falls back');
assert.equal(kurraya.hangFromShoulders(hold, null, { y: 0.08 }), false, 'bodies without a portrait keep the hand-derived height');

// The Attack Editor previews the game hold through the same code, and drops to the raw authoring space for gizmos and read-backs.
const flip = new THREE.Group(); flip.userData = { kurrayaAssembly: true, kurrayaFrontHeight: 1 };
kurraya.setAssemblyMirrored(flip, true);
assert.equal(flip.scale.x, -1); assert(flip.userData.kurrayaNeckY > 0);
const mirroredTilt = flip.rotation.z;
kurraya.setAssemblyMirrored(flip, false);
assert.equal(flip.scale.x, 1); assert.equal(flip.rotation.z, -mirroredTilt); assert.equal(flip.userData.kurrayaNeckY, undefined);
const editor = fs.readFileSync(path.join(root, 'docs/tools/attack-animation-editor/index.html'), 'utf8');
assert.match(editor, /instrument\.applyPlayerHeldPose\(toolHolder/, 'the editor preview must use the game hold, not a copy of it');
assert.match(editor, /gizmoMode === 'off' && !kurrayaRawPreview/, 'gizmo edits must stay in the raw authoring space');
assert.match(editor, /showsGameKurraya: \(\) => kurrayaGameView/, 'the hand driver must learn which space is shown');

assert.match(editor, /\.mirroredView #pose_x,[^{]*\{direction:rtl\}/, 'mirrored sliders must drag the way the instrument moves on screen');

console.log('Kurraya mirrored hand checks passed.');
