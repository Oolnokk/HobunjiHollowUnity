#!/usr/bin/env node
'use strict';

// Regression for the Stage 6 RAF-ownership decomposition: procedural-hand-frame-driver.js's
// combined frame() loop (pending-avatar attachment + fallback gait/tool-sync
// update) is split into two independent responsibilities registered with
// RuntimeFrameScheduler when it is present (the shipped game): attachment
// has no ordering dependency, while the gait/sync update needs fresh
// simulation state and runs on the pre-render phase. The final exact
// tool/hand matrix stays entirely in the existing onBeforeRender sentinel,
// untouched by this migration (see
// docs/architecture/runtime-frame-scheduler.md's Stage 7 notes).
//
// This module is ALSO loaded by the standalone Attack Animation Editor and
// Animation Author tool pages, which never load RuntimeFrameScheduler; when
// it is absent, the original combined per-frame RAF loop must still run
// unchanged for that isolated editor context.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/procedural-hand-frame-driver.js', 'utf8');
// The fixture below verifies the actual registrations, phases and isolated editor RAF.
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(other) { return this.set(other.x, other.y, other.z); }
}
class BufferGeometry {
  setAttribute() {}
  setDrawRange(start, count) { this.drawRange = { start, count }; }
  dispose() {}
}
class Float32BufferAttribute {}
class MeshBasicMaterial { constructor() { this.colorWrite = true; } dispose() {} }
class Mesh { constructor(geometry, material) { this.geometry = geometry; this.material = material; this.parent = null; } }

function buildFixture({ withScheduler }) {
  const registered = new Map();
  const rafCalls = [];
  const frameIdBox = { value: 1 };
  const parent = {
    position: new Vector3(),
    children: [],
    getWorldPosition(target) { return target.copy(this.position); },
    add(child) { child.parent = this; this.children.push(child); },
    remove(child) { if (child.parent === this) { child.parent = null; this.children = this.children.filter(c => c !== child); } },
  };
  let useIdlePoseCalls = 0;
  const rig = {
    parent,
    group: { getObjectByName() { return null; } },
    setSideIdle() {},
    useIdlePose() { useIdlePoseCalls++; },
    getDebug() { return {}; },
    dispose() {},
  };
  const hands = { attach() { return rig; }, installGameRuntime() {}, gameDeps: null };
  const avatarApi = {
    buildSinglePlaneAvatarModel() {
      return { parent, name: 'fixture_avatar', userData: { portraitModelHeight: 1, handAttachX: -0.2, handAttachY: 0.5 },
        matrixWorld: { elements: Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0)) }, // Independent portrait frame consumed by the pre-render fingerprint.
        updateWorldMatrix() {} };
    },
    disposeAvatarModel() {},
  };
  const windowObject = {
    THREE: { Vector3, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Mesh },
    ProceduralHandAttachments: hands,
    HobunjiHandModelProfiles: { modelKeyForSpecies() { return 'feline'; }, effectiveScaleFor() { return 1; }, data: { handHeightFraction: 0.12 } },
    HobunjiHandToolGrips: { toolKeyFor: v => v, primaryGripForTool() { return null; }, secondaryGripForTool() { return null; }, subscribe() {} },
    PNGPlaneAvatar: avatarApi,
    requestAnimationFrame(callback) { rafCalls.push(callback); },
  };
  if (withScheduler) {
    windowObject.RuntimeFrameScheduler = {
      register(id, fn, options) { registered.set(id, { fn, options }); },
      frameId() { return frameIdBox.value; },
    };
  }
  const sandbox = { window: windowObject, location: { pathname: withScheduler ? '/index.html' : '/tools/attack-animation-editor/index.html' }, performance: { now: () => 0 }, document: { getElementById() { return null; } } };
  vm.runInNewContext(source, sandbox, { filename: 'procedural-hand-frame-driver.js' });
  return { windowObject, avatarApi, registered, rafCalls, parent, frameIdBox, getUseIdlePoseCalls: () => useIdlePoseCalls };
}

// --- Shipped game context: RuntimeFrameScheduler present -------------------
{
  const { registered, rafCalls } = buildFixture({ withScheduler: true });
  assert.equal(rafCalls.length, 0, 'no raw requestAnimationFrame is used when the scheduler is present');
  const attachment = registered.get('procedural-hand-attachment');
  const poseSync = registered.get('procedural-hand-pose-sync');
  assert(attachment, 'attachment/discovery registers under a stable id');
  assert(poseSync, 'pose/tool-sync update registers under a stable id');
  assert.equal(poseSync.options.phase, 'pre-render');
  assert.notEqual(attachment.options.phase, 'pre-render', 'attachment/discovery has no ordering dependency, so it must not share the pre-render phase');
  assert.equal(attachment.options.owner, 'ProceduralHandFrameDriver');
  assert.equal(poseSync.options.owner, 'ProceduralHandFrameDriver');
}

// --- Behavioral equivalence: driving both scheduler callbacks in sequence
// must attach a pending avatar and update its fallback pose, exactly like
// the old combined frame() loop did in one tick.
{
  const { windowObject, avatarApi, registered } = buildFixture({ withScheduler: true });
  avatarApi.buildSinglePlaneAvatarModel(windowObject.THREE, {}, { speciesId: 'mao-ao', gender: 'male', profile: {} });
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug().length, 0, 'the rig is still pending before attachmentSweep runs');
  registered.get('procedural-hand-attachment').fn();
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug().length, 1, 'attachmentSweep attaches the pending rig');
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug()[0].fallback, null, 'fallback state is not computed until poseAndSyncUpdate runs');
  registered.get('procedural-hand-pose-sync').fn();
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug()[0].fallback.mode, 'idle', 'poseAndSyncUpdate computes the fallback gait state');
}

// --- Isolated editor context: RuntimeFrameScheduler absent ----------------
{
  const { avatarApi, windowObject, rafCalls } = buildFixture({ withScheduler: false });
  avatarApi.buildSinglePlaneAvatarModel(windowObject.THREE, {}, { speciesId: 'mao-ao', gender: 'male', profile: {} });
  assert.equal(rafCalls.length, 1, 'the isolated editor context still owns exactly one private RAF chain, unchanged');
  const frameFn = rafCalls.shift();
  assert.doesNotThrow(() => frameFn(), 'the combined fallback loop still runs both attachment and pose/sync work in one tick');
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug().length, 1, 'the fallback loop still attaches the pending rig');
  assert.equal(windowObject.ProceduralHandFrameDriver.getDebug()[0].fallback.mode, 'idle', 'the fallback loop still computes gait state in the same tick');
  assert.equal(rafCalls.length, 1, 'the fallback loop reschedules itself exactly like the original frame()');
}

// --- Render-time sentinel is memoized per real frame ----------------------
// THREE.WebGLRenderer.prototype.render() is shared across every renderer
// instance in the shipped game (see combat-config-loader.js's
// makeRendererPrototypeHookable) and fires more than once per real browser
// frame — pixel-probe.js's diagnostic isolation renders and farm-panel-
// core.js's house-layout preview renderer both render the same live scene
// through it. player-body-attachment-bridge.js hit this exact hazard for
// shoulder pets (frameId-memoized there); the hand sync sentinel's
// onBeforeRender must be memoized the same way, or an extra same-frame
// render() call re-running syncRigToTool/applyFallbackBoth can stomp the
// authoritative pose poseAndSyncUpdate already computed for this frame.
{
  const { windowObject, avatarApi, registered, parent, frameIdBox, getUseIdlePoseCalls } = buildFixture({ withScheduler: true });
  avatarApi.buildSinglePlaneAvatarModel(windowObject.THREE, {}, { speciesId: 'mao-ao', gender: 'male', profile: {} });
  registered.get('procedural-hand-attachment').fn();
  registered.get('procedural-hand-pose-sync').fn();
  const sentinel = parent.children.find(child => typeof child.onBeforeRender === 'function');
  assert(sentinel, 'poseAndSyncUpdate must create the render-time sync sentinel');
  assert.deepEqual(sentinel.geometry.drawRange, { start: 0, count: 0 }, 'the sync sentinel submits no triangles');
  const callsAfterPoseSync = getUseIdlePoseCalls();

  frameIdBox.value = 7;
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), callsAfterPoseSync + 1, 'the first render() call of a new real frame must run the sync');
  sentinel.onBeforeRender();
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), callsAfterPoseSync + 1, 'extra render() calls within the SAME real frame must not re-run the sync');

  frameIdBox.value = 8;
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), callsAfterPoseSync + 2, 'the next real frame (a new frameId) must run the sync again');
}

// --- Rigs nobody is drawing skip the pre-render pose work ----------------
// The sentinel only fires when its rig is drawn, so a rig in another area's
// scene (or hidden) stops costing pre-render work after a short grace window,
// and resumes as soon as it draws again.
{
  const { windowObject, avatarApi, registered, parent, frameIdBox, getUseIdlePoseCalls } = buildFixture({ withScheduler: true });
  avatarApi.buildSinglePlaneAvatarModel(windowObject.THREE, {}, { speciesId: 'mao-ao', gender: 'male', profile: {} });
  registered.get('procedural-hand-attachment').fn();
  const poseSync = registered.get('procedural-hand-pose-sync').fn;
  poseSync();
  const sentinel = parent.children.find(child => typeof child.onBeforeRender === 'function');
  const debug = () => windowObject.ProceduralHandFrameDriver.getDebug()[0];

  frameIdBox.value = 3; // Within the grace window after creation: still posed.
  let before = getUseIdlePoseCalls();
  poseSync();
  assert.equal(getUseIdlePoseCalls(), before + 1, 'a rig is posed during the grace window');
  assert.equal(debug().poseSyncSkipped, false);

  frameIdBox.value = 4; // Never drawn for more than the grace window.
  before = getUseIdlePoseCalls();
  poseSync();
  assert.equal(getUseIdlePoseCalls(), before, 'an undrawn rig is skipped');
  assert.equal(debug().poseSyncSkipped, true);

  frameIdBox.value = 9;
  sentinel.onBeforeRender(); // Its scene renders again: the sentinel syncs it this frame...
  frameIdBox.value = 10;
  before = getUseIdlePoseCalls();
  poseSync(); // ...and pre-render owns it again from the next frame.
  assert.equal(getUseIdlePoseCalls(), before + 1, 'a rig is posed again once it draws');
  assert.equal(debug().poseSyncSkipped, false);
  assert.equal(debug().fallback.mode, 'idle', 'resumed gait sampling does not read the gap as movement');
}

// --- The render-time repeat is skipped when nothing it reads has moved ----
// The sentinel re-solves so hands follow anything posed after the pre-render
// checkpoint. With the same rig frame (and holder) as this frame's pre-render
// solve the repeat would give the same pose, so it keeps the pre-render one.
{
  const { windowObject, avatarApi, registered, parent, frameIdBox, getUseIdlePoseCalls } = buildFixture({ withScheduler: true });
  parent.matrixWorld = { elements: Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0)) };
  let worldUpdates = 0;
  parent.updateWorldMatrix = () => { worldUpdates++; };
  const portrait = avatarApi.buildSinglePlaneAvatarModel(windowObject.THREE, {}, { speciesId: 'mao-ao', gender: 'male', profile: {} }); // Change only the portrait after the checkpoint below.
  registered.get('procedural-hand-attachment').fn();
  const poseSync = registered.get('procedural-hand-pose-sync').fn;
  poseSync();
  const sentinel = parent.children.find(child => typeof child.onBeforeRender === 'function');

  frameIdBox.value = 2;
  poseSync();
  let before = getUseIdlePoseCalls();
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), before, 'unmoved since this frame\'s pre-render solve: the repeat is skipped');
  assert(worldUpdates > 0, 'the check reads a refreshed world matrix');

  frameIdBox.value = 3;
  poseSync();
  parent.matrixWorld.elements[12] += 0.25; // Moved after the checkpoint (e.g. a late pose writer).
  before = getUseIdlePoseCalls();
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), before + 1, 'a rig frame that moved after pre-render is re-solved');

  frameIdBox.value = 4;
  poseSync();
  portrait.matrixWorld.elements[14] += 0.1; // A portrait-only tilt/translation changes the shoulder frame but not the hand parent.
  before = getUseIdlePoseCalls();
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), before + 1, 'a portrait frame that moved independently is re-solved');
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), before + 1, 'extra draws do not repeat the solve');

  frameIdBox.value = 5; // No pre-render solve this frame (e.g. the rig was skipped): never reuse an older one.
  before = getUseIdlePoseCalls();
  sentinel.onBeforeRender();
  assert.equal(getUseIdlePoseCalls(), before + 1, 'a solve from an earlier frame is never reused');

}

// Solved-base publication uses the actual direct sockets, not a recursive
// search through the GLB every time. Nested/legacy editor rigs still work.
{
  const start=source.indexOf('  function publishHandSolvedBases(');
  const end=source.indexOf('  function updateManagedRigs(',start);
  const calls=[];
  const compositor={setSolvedBase:(node,key,value)=>calls.push([node,key,value])};
  const publish=new Function('global',source.slice(start,end)+'\nreturn publishHandSolvedBases;')({ActorRigCompositor:compositor});
  const group={children:[],getObjectByName(){throw Error('unnecessary recursive lookup');}};
  const left={name:'left_hand_socket',parent:group,position:{},quaternion:{}};
  const right={name:'right_hand_socket',parent:group,position:{},quaternion:{}};
  group.children=[left,right];
  publish({rig:{group}});
  assert.deepEqual(calls.map(c=>[c[0].name,c[1]]),[
    ['left_hand_socket','position'],['left_hand_socket','quaternion'],
    ['right_hand_socket','position'],['right_hand_socket','quaternion']]);
  const newLeft={...left}; group.children[0]=newLeft; calls.length=0;
  publish({rig:{group}});
  assert.equal(calls[0][0],newLeft,'replacing a socket is immediately observed');
  group.children=[]; group.getObjectByName=name=>name===left.name?left:right;
  calls.length=0; publish({rig:{group}});
  assert.equal(calls[0][0],left,'legacy nested socket lookup remains supported');
}
console.log('procedural hand frame driver attachment/pose-sync split passed');
