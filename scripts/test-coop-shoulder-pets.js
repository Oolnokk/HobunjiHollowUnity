#!/usr/bin/env node
'use strict';
// The animal on another player's shoulder sits where their own window drew it: same authored perch (measured from the
// floor), same heading, same one of the two perches, same perch artwork. Real three.js, attachment runtime and bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = vm.createContext({ console, URL, performance, document: { readyState: 'complete', querySelector: () => ({}), head: { appendChild() {} }, createElement: () => ({ dataset: {} }) } });
ctx.window = ctx;
const load = f => vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', f), 'utf8'), ctx, { filename: f });
load('vendor/three/three.global.min.js');
const { THREE } = ctx;

const me = { id: 'me' };
ctx.PlayerBodyTransformComposer = { registerExternalRootProvider() {}, addPostHeadAimHook() {} };
ctx.HobunjiShoulderSplineProfiles = { version: 99, allows: kind => kind === 'voorg-ass' };
ctx.CreatureGeneticsRender = { headRigForKind: () => ({ shoulderRest: { authored: true, useRun1: true } }) };
const swaps = [];
ctx.Combat = { deps: { player: me, companionObjects: [], setCreatureFrame: (_avatar, url) => { swaps.push(url); return true; } } };
load('js/shoulder-pet-attachment-runtime.js'); load('js/player-body-attachment-bridge.js'); load('js/coop-shoulder-pets.js');

const scene = new THREE.Scene(), perch = { x: 0.11, y: 0.25, z: 0, rotationDeg: { y: 80 }, scale: { x: 0.8, y: 0.8, z: 0.8 },
  inwardState: { x: 0.15, y: 0.25, z: 0, rotationDeg: { y: 290 }, scale: { x: 0.8, y: 0.8, z: 0.8 } } };
const grip = { x: 0, y: -0.13, z: 0.13, localPosition: { x: 0, y: -0.13, z: 0.13 }, rotationDeg: {} };
const despawned = [], curls = [];
let own = null;
const makePet = opts => {
  const group = new THREE.Group(); group.scale.setScalar(0.8); scene.add(group);
  return { creatureKey: 'voorg-ass', health: 5, def: { sprites: { idle: 'idle.png', run: ['run1.png'] } }, avatarRef: { group, setShoulderRestEnabled: on => curls.push(on) }, ...opts };
};
ctx.CoopShoulderPets.init({ THREE, TILE: 55, makeCreatureEntity: (_k, _x, _y, opts) => makePet(opts), despawnCreature: c => { scene.remove(c.avatarRef.group); despawned.push(c); },
  updateCreatureMesh() {}, updateCreatureAnimFrame() {}, getCurrentArea: () => 'farm', ownPet: () => null, ownPetCreature: () => own, perchFor: () => perch, gripFor: () => grip,
  lookAround: c => { const s = c.shoulderCuriosity ||= { timer: 0, facingInward: false }; if (s.timer <= 0) s.timer = 2; c.__hobunjiShoulderFacingInward = s.facingInward; } });

// A walker as game.js builds it: floor-anchored rig root, portrait group half a body up.
function makeWalker(x, z, yaw) {
  const root = new THREE.Group(), rig = new THREE.Group(), avatarGroup = new THREE.Group();
  avatarGroup.position.y = 0.45; rig.add(avatarGroup); root.add(rig); scene.add(root); root.position.set(x, 1, z); root.rotation.y = yaw;
  return { root, avatarGroup, _npcCharacterRigRoot: rig };
}
const gripAt = c => { c.avatarRef.group.updateWorldMatrix(true, false); return c.avatarRef.group.localToWorld(new THREE.Vector3(0, -0.13, 0.13)); };
const petOn = i => scene.children.filter(n => n.children.length === 0)[i];
const near = (a, b, text) => assert(a.distanceTo(b) < 1e-6, `${text}: ${a.toArray()} vs ${b.toArray()}`);

const ana = { avatarProfile: { appearance: {} }, coopPet: { kind: 'voorg-ass', name: 'Pip', genotype: null }, x: 0, y: 0, netPose: null }, walker = makeWalker(3, 4, 0.7);
ctx.CoopShoulderPets.drive(ana, walker, 0.016);
const group = petOn(0), pet = { avatarRef: { group } };
near(gripAt(pet), walker.root.localToWorld(new THREE.Vector3(0.11, 0.25, 0)), 'feet on the perch, measured from the floor');
assert.equal(curls.at(-1), true, 'curled over the shoulder'); assert.equal(swaps.at(-1), 'run1.png', 'in its perch artwork');

// What their own window drew is what is shown: perch, heading, head.
ana.netPose = { p: [1, -1.2, 18, -3] };
ctx.CoopShoulderPets.drive(ana, walker, 0.016);
near(gripAt(pet), walker.root.localToWorld(new THREE.Vector3(0.15, 0.25, 0)), 'the inward perch');
const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion);
assert(Math.abs(Math.atan2(nose.x, nose.z) - (0.7 - 1.2)) < 1e-6, 'same heading on the body');
assert.equal(ctx.CoopShoulderPets.debug()[0].inward, true);

// ...and that is what the sender reads from its own drawn pet.
own = makePet({ shoulderCuriosity: { facingInward: true, currentYawDeg: 18, currentPitchDeg: -3 } });
own.avatarRef.group.rotation.y = 2; own.avatarRef.group.updateMatrixWorld(true);
assert.deepEqual(Array.from(ctx.CoopShoulderPets.drawnPose(3.2)), [1, -1.2, 18, -3]);
own.shoulderCuriosity = null; assert.equal(ctx.CoopShoulderPets.drawnPose(0), null); scene.remove(own.avatarRef.group);

// Two players, each with their own body.
const bo = { ...ana, netPose: null }, second = makeWalker(-2, 1, 0);
ctx.CoopShoulderPets.drive(bo, second, 0.016); ctx.CoopShoulderPets.drive(ana, walker, 0.016);
near(gripAt({ avatarRef: { group: petOn(1) } }), second.root.localToWorld(new THREE.Vector3(0.11, 0.25, 0)), 'the other one on the other body');

ctx.CoopShoulderPets.release(ana); ctx.CoopShoulderPets.release(bo);
assert.equal(despawned.length, 2);
// Somebody's ordinary creature is still not ours to present.
assert.equal(ctx.PlayerBodyAttachmentBridge.ownsCreatureFrame(makePet({ stableRole: 'shoulderPet', master: { id: 'x' } })), false);
console.log('co-op shoulder pets: perch, heading, pose, artwork, clean up: ok');
