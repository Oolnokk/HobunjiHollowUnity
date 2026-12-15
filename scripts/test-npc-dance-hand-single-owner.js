#!/usr/bin/env node
'use strict';

// NPC dance hands have one owner: NpcDancePresentationRuntime's late sentinel.
// npc-social-inhibition-runtime.js used to add the same overhead punch on its
// render hook first; the late runtime then re-based from that already-posed
// socket and added the punch again, lifting hands ~2 arm lengths overhead.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'npc-social-inhibition-runtime.js'), 'utf8');

function vec(x = 0, y = 0, z = 0) {
  return { x, y, z, clone() { return vec(this.x, this.y, this.z); }, copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } };
}
function quat() {
  return { x: 0, y: 0, z: 0, w: 1, clone() { return quat(); }, copy() { return this; } };
}
function node(name, children = []) {
  const n = {
    name, children, position: vec(name.includes('left') ? -0.2 : 0.2, 0.1, 0), quaternion: quat(), rotation: { y: 0 },
    rotateX() {}, rotateY() {}, rotateZ() {}, updateMatrix() {}, updateMatrixWorld() {},
    traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); },
  };
  return n;
}

async function run(presentationInstalled, poseLocked = false) {
  class Renderer {}
  Renderer.prototype.render = function render() {};
  const left = node('left_hand_socket');
  const right = node('right_hand_socket');
  const root = node('npc_root', [left, right]);
  root.position = vec(3.5, 0, 4.5);
  const walker = {
    rec: { id: 'festival-partner' }, // Shared CharacterActionLocks participant whose authored body pose must survive late social rendering.
    root, state: 'idle', area: 'test', avatarHeight: 0.72, avatarWidth: 0.6,
    avatarGroup: { userData: { proceduralHandRig: { armLengthForSide: () => 0.34 } } },
    currentScheduleTarget: { socialLookAt: { x: 5, z: 4.5 }, socialDance: { stimulusId: 'probe', style: 'loose-sway', armStyle: 'overhead-punch', sourceX: 5, sourceZ: 4.5 } },
  };
  const windowObject = {
    THREE: { WebGLRenderer: Renderer },
    NpcActivityPlanner: { init() {}, resolveNpcTarget: () => null },
    SocialRhythmClock: { dancerBeatAt: () => 0.5 }, // Mid-beat: the left punch is at full extension.
    CharacterActionLocks: { isLocked: (id, channel) => poseLocked && id === 'npc:festival-partner' && channel === 'pose' },
    performance: { now: () => 0 },
    setInterval: () => 0,
  };
  if (presentationInstalled) windowObject.NpcDancePresentationRuntime = { installed: true };
  const context = { window: windowObject, performance: windowObject.performance, console, setInterval: () => 0, Promise };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'rig-transform-layers.js'), 'utf8'), context);
  vm.runInContext(source, context, { filename: 'npc-social-inhibition-runtime.js' });
  windowObject.NpcActivityPlanner.init({ listNpcWalkersInArea: () => [walker], getCurrentArea: () => 'test' });

  const before = left.position.y;
  const beforeYaw = root.rotation.y; // The autonomous facing helper used to rewrite the logical root even while paired.
  const beforeBody = { x: root.position.x, y: root.position.y, z: root.position.z }; // Snapshot of the NPC's real paired-dance root before rendering.
  windowObject.THREE.WebGLRenderer.prototype.render.call({}, {}, {});
  const duringClaims = windowObject.ActorRigCompositor.getDebug().activeRenderPoses; // During-render ownership must be visible to diagnostics.
  const during = left.position.y;
  const duringYaw = root.rotation.y; // Checks both render-time dance and facing writers during the actual draw.
  const duringBody = { x: root.position.x, y: root.position.y, z: root.position.z }; // Detects a late body transform during the *actual* world render, not only after cleanup.
  await Promise.resolve();
  await Promise.resolve();
  const afterBody = { x: root.position.x, y: root.position.y, z: root.position.z }; // The social render hook also must not strand a pose across frames.
  assert.equal(windowObject.ActorRigCompositor.getDebug().activeRenderPoses, 0, 'all dance render claims roll back');
  return { duringClaims, before, during, after: left.position.y, beforeYaw, duringYaw, afterYaw: root.rotation.y, logicalYaw: walker.rot, beforeBody, duringBody, afterBody, debug: windowObject.NpcSocialInhibition.getDebug() };
}

(async () => {
  const owned = await run(true);
  assert.equal(owned.duringClaims, 1, 'ordinary NPC dance body is compositor-owned');
  assert.ok(owned.debug.danceApplications >= 1, 'the inhibition runtime still applies the rest of the dance presentation');
  assert.equal(owned.during, owned.before, 'with the late presentation runtime installed, the inhibition hook leaves hand sockets alone');

  const legacy = await run(false);
  assert.equal(legacy.duringClaims, 3, 'legacy dance hands and body are compositor-owned');
  assert.ok(legacy.during > legacy.before + 0.3, 'without the presentation runtime, the inhibition hook still lifts the hands itself');
  assert.equal(legacy.after, legacy.before, 'its hand pose is restored after the frame');

  const paired = await run(true, true);
  assert.equal(paired.debug.poseOwnedSkips, 1, 'a paired NPC with a stale social dance target skips the complete render-time social pose');
  assert.equal(paired.debug.danceApplications, 0, 'the autonomous dance never reaches the paired actor');
  assert.equal(paired.debug.facingApplications, 0, 'the autonomous facing writer also yields to the paired pose lock');
  assert.equal(paired.duringYaw, paired.beforeYaw, 'the rendered paired-facing yaw is untouched');
  assert.equal(paired.logicalYaw, undefined, 'autonomous facing never overwrites the paired NPC logical yaw');
  assert.deepEqual(paired.duringBody, paired.beforeBody, 'the paired dancer root is unchanged *during* actual rendering');
  assert.deepEqual(paired.afterBody, paired.beforeBody, 'the paired dancer root is unchanged after render cleanup');
  assert.equal(paired.during, paired.before, 'the paired dancer hand sockets also remain exclusive');
  assert.ok(owned.debug.danceApplications >= 1, 'ordinary NPC social animation remains active without a pose lock');
  assert.ok(owned.debug.facingApplications >= 1, 'the normal social facing writer still runs for unlocked NPCs');
  assert.notEqual(owned.duringYaw, owned.beforeYaw, 'unlocked NPCs still face their social partner');
  assert.notDeepEqual(owned.duringBody, owned.beforeBody, 'ordinary dance still animates the body while rendering');
  assert.deepEqual(owned.afterBody, owned.beforeBody, 'ordinary dance still returns to the previous pose after rendering');

  console.log('NPC social render hook yields to paired body/leg/facing ownership: ok');
})().catch(error => { console.error(error); process.exit(1); });
