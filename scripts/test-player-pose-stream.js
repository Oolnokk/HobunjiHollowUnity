#!/usr/bin/env node
'use strict';
// A drawn pose read in one "window" and put on a walker in another, with the real three.js bundle:
// hands and weapon must land in the same place relative to the body, whatever way the body faces there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ctx = vm.createContext({ console, URL, performance });
ctx.window = ctx;
for (const f of ['vendor/three/three.global.min.js', 'js/player-pose-stream.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', f), 'utf8'), ctx);
const { THREE, PlayerPoseStream: stream } = ctx;
const near = (a, b, message, tolerance = 0.004) => assert(a.distanceTo(b) < tolerance, `${message}: ${a.toArray()} vs ${b.toArray()}`);

function makeTool(key, { flip = false } = {}) {
  const group = new THREE.Group(), plane = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 1), new THREE.MeshBasicMaterial());
  plane.rotation.set(-Math.PI / 2, 0, flip ? Math.PI : 0);
  group.add(plane); group.userData = { toolPlane: plane, itemKey: key, toolEndFlipBase: flip };
  return group;
}

// Sender.
const scene = new THREE.Scene(), body = new THREE.Group(), holder = new THREE.Group(), hands = {};
scene.add(body, holder);
for (const side of ['left', 'right']) { hands[side] = new THREE.Object3D(); body.add(hands[side]); }
hands.left.position.set(-0.3, 0.5, 0.2); hands.right.position.set(0.3, 0.6, 0.1); hands.right.rotation.set(0.4, 1, 0.2);
const player = { x: 550, y: 275 }, tool = makeTool('hatchet', { flip: true });
holder.add(tool); holder.position.set(10.4, 2.1, 5.2); holder.rotation.set(0.3, 1.1, -0.6); holder.scale.setScalar(1.4);
body.position.set(10.02, 1.5, 5); body.rotation.set(0.25, 2, 0, 'YXZ');
let drawn = null, item = null;
ctx.PlayerBodyTransformComposer = { captureNextRenderTransforms(fn) { if (drawn) return false; drawn = fn; return true; } };
const made = [];
stream.init({
  TILE: 55, getPlayer: () => player, getPlayerMesh: () => body, getHandRig: () => ({ getHandPoseNode: side => hands[side] }),
  getToolMesh: () => (item ? null : tool), getHeldItemPlane: () => item, getHeldItemKey: () => 'berry', getToolKeys: () => ['hatchet', null], getToolLook: () => ({ mastery: 3 }),
  makeHeldItemPlane: key => { made.push(key); return new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial()); }, disposeHeldItemPlane: plane => made.push('dispose ' + plane.type),
});
const draw = () => { scene.updateMatrixWorld(true); const fn = drawn; drawn = null; fn(); };
let pose = null;
assert.equal(stream.request(p => { pose = p; }), true);
assert.equal(stream.request(() => assert.fail('one at a time')), false);
assert.equal(pose, null, 'nothing until the frame is drawn');
draw();
pose = JSON.parse(JSON.stringify(pose));
assert(stream.valid(pose)); assert(JSON.stringify(pose).length < 400, 'small');
stream.request(() => assert.fail('cancelled')); stream.cancel(); draw();
// Drawn less often than asked (an open menu): the newest request gets the next drawn frame.
let answered = 0;
assert.equal(stream.request(() => assert.fail('cancelled')), true); assert.equal(stream.cancel(), true);
assert.equal(stream.request(p => { assert(p.k); answered++; }), true, 'a cancelled request does not block the next one');
draw(); assert.equal(answered, 1); assert.equal(stream.cancel(), false, 'nothing waits any more');
assert.deepEqual({ ...stream.gearLooks() }, { hatchet: { mastery: 3 } });

// Receiver: a walker in its own scene.
let handAt = {}, released = 0, owner = null;
ctx.CharacterHeldTools = { makeToolPlaneMesh: (key, opts) => { owner = opts.holder; return key === 'unknown' ? null : makeTool(key, opts); }, loadedToolTextures: {} };
ctx.NpcHeldEquipment = { poseHand: (_w, side, p, q) => { handAt[side] = { p, q }; }, releaseScriptedHands: () => { released++; } };
const scene2 = new THREE.Scene(), root = new THREE.Group(), rig = new THREE.Group(); root.add(rig); scene2.add(root);
const walker = { root, _npcCharacterRigRoot: rig, rec: { id: 'x' } };
const show = (p, yaw = p.w) => { root.position.set(player.x / 55 + p.o[0], p.o[1], player.y / 55 + p.o[2]); root.rotation.y = yaw; stream.apply(walker, p, { hatchet: { mastery: 3 } }); scene2.updateMatrixWorld(true); };
const world = node => { node.updateWorldMatrix(true, false); return new THREE.Vector3().setFromMatrixPosition(node.matrixWorld); };
const corner = plane => { plane.updateWorldMatrix(true, false); return new THREE.Vector3(0.25, 0.5, 0).applyMatrix4(plane.matrixWorld); };
const remotePlane = () => scene2.children.find(c => c.name === 'remote_player_held').children[0].userData.toolPlane;
show(pose);
near(world(root), body.position, 'body');
near(new THREE.Vector3(0, 1, 0).applyMatrix4(rig.matrixWorld), new THREE.Vector3(0, 1, 0).applyMatrix4(body.matrixWorld), 'lean');
near(handAt.left.p, world(hands.left), 'left hand'); near(handAt.right.p, world(hands.right), 'right hand');
near(corner(remotePlane()), corner(tool.userData.toolPlane), 'weapon tip');
assert.equal(owner.weaponMasteryLevel(), 3, 'its own mastery, not the local player\'s');

// Their portrait faces away from a different camera: hand and weapon turn with the body.
const gap = handAt.right.p.distanceTo(world(remotePlane()));
show(pose, pose.w + 0.5);
assert(Math.abs(handAt.right.p.distanceTo(world(remotePlane())) - gap) < 1e-6);

// What counts is what was drawn: a stance that only the holder's own matrix update applies must be in the pose.
const plainUpdate = holder.updateMatrixWorld;
holder.updateMatrixWorld = function (force) { const z = this.rotation.z; this.rotation.z += 1; plainUpdate.call(this, force); this.rotation.z = z; };
stream.request(p => { pose = p; }); draw(); const drawnTip = new THREE.Vector3(0.25, 0.5, 0).applyMatrix4(tool.userData.toolPlane.matrixWorld);
show(pose); near(corner(remotePlane()), drawnTip, 'stance');
delete holder.updateMatrixWorld;

// Mirrored (backhand, dual-wield copy) planes survive, and are never squashed while crossing over.
tool.scale.x = -1; stream.request(p => { pose = p; }); draw(); show(pose);
near(corner(remotePlane()), corner(tool.userData.toolPlane), 'mirrored weapon tip');

// Half way between two poses: short way round, unit quaternions, buffers reused.
const a = { o: [0, 0, 0], w: 3, k: 'hatchet', m: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] };
const b = { o: [1, 2, 0], w: -3, f: 1, k: 'hatchet', m: [1, 0, 0, 0, 0, 0, -1, 1, 1, 1] }, out = {};
stream.blend(a, b, 0.5, out);
assert(Math.abs(Math.cos(out.w) + 1) < 1e-9); assert.deepEqual(Array.from(out.o), [0.5, 1, 0]);
assert.equal(Math.abs(out.m[6]), 1); assert.equal(out.f, 1);
// The animal on their shoulder: turns the short way round, and snaps between its two perches.
stream.blend({ ...a, p: [0, 3, 10, 0] }, { ...b, p: [0, -3, 20, 4] }, 0.5, out);
assert(Math.abs(Math.cos(out.p[1]) + 1) < 1e-9); assert.deepEqual(Array.from(out.p).filter((_, i) => i !== 1), [0, 15, 2]);
stream.blend({ ...a, p: [0, 3, 10, 0] }, { ...b, p: [1, -3, 20, 4] }, 0.6, out); assert.deepEqual(out.p, [1, -3, 20, 4]);
assert.equal(stream.valid({ ...a, p: [0, 1] }), false);
const kept = out.m; stream.blend(a, b, 0.6, out); assert.equal(out.m, kept);
stream.blend(a, { ...b, k: 'spear' }, 0.4, out); assert.equal(out.m, a.m, 'two different weapons are not blended');
stream.blend(a, { ...b, m: [1, 0, 0, 0, 0, 0, 1, -1, 1, 1] }, 0.4, out); assert.equal(out.m, a.m);

// Bag item replaces the tool; standing up and leaving clean everything.
item = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial()); body.add(item); item.position.set(0.1, 0.4, 0.3);
body.rotation.set(0, 1, 0); stream.request(p => { pose = p; }); draw();
assert.equal(pose.k, undefined); assert.equal(pose.t, undefined, 'upright');
show(pose);
assert.deepEqual(made, ['berry']); assert.equal(rig.quaternion.w, 1);
assert.equal(scene2.children.length, 2, 'the tool is gone');
show({ ...pose, i: null, im: null, k: 'unknown', m: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] }); // An item this window has never heard of.
stream.release(walker); stream.release(walker);
assert.equal(scene2.children.length, 1); assert.equal(released, 1); assert.equal(stream.debug().length, 0);

// Nothing malformed gets near a matrix.
for (const bad of [null, 5, {}, { o: [0, 0], w: 0 }, { o: [0, 0, NaN], w: 0 }, { o: [0, 0, 0], w: 0, m: [1] }, { o: [0, 0, 0], w: 0, k: {} }]) assert.equal(stream.valid(bad), false);
ctx.Mounts = { isMountedActor: () => true };
stream.request(p => { pose = p; }); draw(); assert.equal(pose.f & stream.FLAG.MOUNTED, stream.FLAG.MOUNTED, 'a rider is sent as one, so their legs hang still');
console.log('player pose stream: capture, place, blend, clean up: ok');
