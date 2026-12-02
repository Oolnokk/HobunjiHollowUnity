#!/usr/bin/env node
'use strict';

// Regression for the Stage 6 RAF-ownership decomposition:
// social-action-dance-runtime.js's combined frame() loop (hand-rig
// discovery, sentinel maintenance, dance-ownership lifecycle, social
// stimulus emission, and Kurraya wedge UI sync) becomes a single
// RuntimeFrameScheduler registration, since none of it has a render-order
// dependency - the actual dance-over-walk leg/hand pose application
// (applyLegLayer/applyHandLayer) stays inside the sentinel's own
// onBeforeRender hook (renderOrder -99990), with compositor-owned rollback.
// This module is only ever dynamically loaded by character-action-locks.js
// in the shipped game, never by a docs/tools/* editor page, so it needs no
// requestAnimationFrame fallback at all.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/social-action-dance-runtime.js', 'utf8');
assert(source.includes("global.RuntimeFrameScheduler.register('social-action-dance-state', maintainDanceState"), 'dance-state maintenance must register with the scheduler');
assert(source.includes('applyLegLayer(c, scope.undo);\n        applyHandLayer(c, scope.undo);'), 'the actual leg/hand pose application must remain in the onBeforeRender sentinel, not the scheduler callback');
assert(!/global\.requestAnimationFrame\(/.test(source), 'this single-context module must have no remaining raw requestAnimationFrame call');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  copy(v) { return this.set(v.x, v.y, v.z); }
}
class BufferGeometry { setAttribute() {} }
class Float32BufferAttribute {}
class MeshBasicMaterial { constructor() { this.colorWrite = true; } }
class Mesh {
  constructor(geometry, material) { this.geometry = geometry; this.material = material; this.parent = null; }
  add(child) { child.parent = this; this.children = (this.children || []).concat(child); }
  traverse(fn) { fn(this); for (const child of this.children || []) child.traverse ? child.traverse(fn) : fn(child); }
  getObjectByName(name) { let result; this.traverse(n => { if (!result && n.name === name) result = n; }); return result; }
  getWorldPosition(target) { return target.set(0, 0, 0); }
}

function buildFixture() {
  const registered = new Map(), renderHooks = new Map();
  let dancing = null, timestamp = 100;
  const player = new Mesh();
  const windowObject = {
    THREE: { Vector3, BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Mesh },
    SocialActionWheel: { getDebug() { return { dancing }; } },
    PlayerBodyTransformComposer: { getPlayerMesh() { return player; }, clearChannel() {} },
    SCRATCHBONES_CONFIG: { game: { socialActions: {} } },
    CharacterActionLocks: { getDebug() { return []; }, acquire() { return { release() {} }; } },
    RuntimeFrameScheduler: {
      register(id, fn, options) { registered.set(id, { fn, options }); },
    },
    RenderHooks: { ORDER: { PLAYER_BODY_COMPOSER: 800 }, register(spec) { renderHooks.set(spec.id, spec); } },
    setInterval() { return 0; },
  };
  const documentObject = {
    createElement() { return { textContent: '' }; },
    head: { appendChild() {} },
    getElementById() { return null; },
    querySelector() { return null; },
  };
  const sandbox = { window: windowObject, document: documentObject, performance: { now: () => timestamp } };
  vm.runInNewContext(fs.readFileSync('docs/js/rig-transform-layers.js', 'utf8'), sandbox);
  vm.runInNewContext(source, sandbox, { filename: 'social-action-dance-runtime.js' });
  return { windowObject, registered, renderHooks, player, setTime: value => { timestamp = value; }, setDancing: value => { dancing = value; } };
}

// --- Registration shape -----------------------------------------------------
{
  const { registered } = buildFixture();
  const entry = registered.get('social-action-dance-state');
  assert(entry, 'dance-state maintenance registers under a stable id');
  assert.equal(entry.options.owner, 'SocialActionDanceRuntime');
  assert.notEqual(entry.options.phase, 'pre-render', 'dance-state maintenance has no render-order dependency, so it must not claim the pre-render phase');
}

// --- Behavioral equivalence: driving the registered callback attaches the
// sentinel mesh with its onBeforeRender leg/hand layer intact. -----------
{
  const { registered, player } = buildFixture();
  registered.get('social-action-dance-state').fn({ timestamp: 0 });
  assert.equal(player.children?.length, 1, 'the sentinel mesh is attached to the player');
  const sentinel = player.children[0];
  assert.equal(sentinel.renderOrder, -99990);
  assert.equal(typeof sentinel.onBeforeRender, 'function', 'the leg/hand layer application stays in the render-order sentinel');
  assert.doesNotThrow(() => sentinel.onBeforeRender(), 'the sentinel still runs independent of the scheduler when not dancing');
}

// --- Dance ownership lifecycle still transitions from the scheduler callback
{
  const { registered, windowObject, setDancing } = buildFixture();
  windowObject.NpcSocialStimuli = { emit() {}, clear() {} };
  const debugBefore = windowObject.SocialActionDanceRuntime.getDebug();
  assert.equal(debugBefore.movementBlend, false);
  setDancing({ style: 'gentle-twirl', armStyle: 'relaxed' });
  registered.get('social-action-dance-state').fn({ timestamp: 100 });
  const debugDuring = windowObject.SocialActionDanceRuntime.getDebug();
  assert.equal(debugDuring.dancing, true);
  assert.equal(debugDuring.movementBlend, true, 'starting to dance acquires the movement-blend action lock');
  setDancing(null);
  registered.get('social-action-dance-state').fn({ timestamp: 200 });
  const debugAfter = windowObject.SocialActionDanceRuntime.getDebug();
  assert.equal(debugAfter.dancing, false);
  assert.equal(debugAfter.movementBlend, false, 'ending the dance releases the movement-blend action lock');
}

// A live two-hand and two-leg pose passes through the real compositor, not only scheduler wiring.
{
  const { windowObject: win, registered, renderHooks, player, setDancing, setTime } = buildFixture();
  class Quaternion {
    constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
    clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
    copy(q) { Object.assign(this, { x:q.x, y:q.y, z:q.z, w:q.w }); return this; }
    invert() { this.x *= -1; this.y *= -1; this.z *= -1; return this; }
    multiply(q) { const a = this.clone(); return this.copy(new Quaternion(a.w*q.x+a.x*q.w+a.y*q.z-a.z*q.y,a.w*q.y-a.x*q.z+a.y*q.w+a.z*q.x,a.w*q.z+a.x*q.y-a.y*q.x+a.z*q.w,a.w*q.w-a.x*q.x-a.y*q.y-a.z*q.z)); }
  }
  class Joint extends Mesh {
    constructor(name) { super(); this.name = name; this.position = new Vector3(); this.quaternion = new Quaternion(); this.visible = true; }
    getWorldPosition(target) { return target.copy(this.position); }
    updateMatrixWorld() {}
    rotateX(a) { this.quaternion.multiply(new Quaternion(Math.sin(a/2),0,0,Math.cos(a/2))); }
    rotateZ(a) { this.quaternion.multiply(new Quaternion(0,0,Math.sin(a/2),Math.cos(a/2))); }
  }
  const legs = new Joint('legs'); legs.worldToLocal = v => v; player.add(legs);
  const hands = new Joint('hands'); player.add(hands);
  for (const side of ['left', 'right']) {
    for (const part of ['hip','thigh','calf','foot']) {
      const joint = new Joint(side + '_' + part);
      joint.position.y = part === 'foot' ? -.2 : 0;
      legs.add(joint);
    }
    const hand = new Joint(side + '_hand_socket'); hand.position.x = side === 'left' ? -.15 : .15;
    hands.add(hand);
  }
  hands.userData = { proceduralHandRig: { group:hands, armLengthForSide:() => .3 } };
  const legHandle = { group:legs }; // Authoritative current composer rig, no attachment-hook dependency.
  win.PlayerBodyTransformComposer.getPlayerLegHandle = () => legHandle;
  win.THREE.Euler = class { setFromQuaternion() { this.x = this.z = 0; return this; } };
  win.THREE.MathUtils = { radToDeg: a => a * 180 / Math.PI };
  let solves = 0, throwOnSolve = 0;
  win.LegBones = { solveTwoBoneLeg() {
    if (++solves === throwOnSolve) throw new Error('synthetic dance IK failure');
    return { thighQuaternion:new Quaternion(.1,0,0,Math.sqrt(.99)), calfLocalQuaternion:new Quaternion(), thighLength:.21, calfLength:.31 };
  } };
  setDancing({ style:'side-step', armStyle:'overhead-punch' });
  registered.get('social-action-dance-state').fn({ timestamp:100 });
  setTime(350);
  const sentinel = player.getObjectByName('player_social_dance_blend_sync') || player.children.find(n => n.name === 'player_social_dance_blend_sync');
  const hook = renderHooks.get('player-social-dance-limbs');
  assert(hook && sentinel);
  const ledger = win.ActorRigCompositor;
  const leftHand = hands.getObjectByName('left_hand_socket'), leftFoot = legs.getObjectByName('left_foot');
  const scope = hook.before();
  sentinel.onBeforeRender();
  assert.equal(ledger.getDebug().activeRenderPoses, 8, 'six leg joints and two hands belong to one draw');
  const lifted = leftHand.position.y;
  assert(lifted > .3);
  assert.equal(leftFoot.position.y, -.31);
  sentinel.onBeforeRender();
  assert.equal(leftHand.position.y, lifted, 'same draw cannot accumulate the pose');
  const nested = hook.before();
  sentinel.onBeforeRender();
  hook.after({}, nested);
  assert.equal(ledger.getDebug().activeRenderPoses, 8, 'nested draw cannot roll back the outer scope');
  hook.after({}, scope);
  assert.equal(leftHand.position.y, 0);
  assert.equal(leftFoot.position.y, -.2);
  assert.equal(ledger.getDebug().activeRenderPoses, 0);
  const paired = ledger.createAbsoluteSession('paired-hand');
  assert(paired.capture(leftHand, ['position','quaternion']));
  const conflict = hook.before();
  sentinel.onBeforeRender();
  assert.equal(leftHand.position.y, 0, 'a competing authored hand owner prevents a partial dance arm pose');
  hook.after({}, conflict); paired.release();
  assert.equal(ledger.getDebug().activeAbsoluteClaims, 0);
  throwOnSolve = solves + 4; // First two solves derive bend; second animated leg fails after the first has changed.
  const failed = hook.before(); sentinel.onBeforeRender();
  assert.equal(ledger.getDebug().activeRenderPoses, 0, 'solver failure immediately rolls back all captured joints');
  assert.equal(leftFoot.position.y, -.2);
  hook.after({}, failed);
}
console.log('social action dance scheduler and compositor ownership passed');
