#!/usr/bin/env node
'use strict';

// Regression for the Stage 6 RAF-ownership decomposition: hand-tool-grips.js's
// combined frame() loop (idempotent install retries for the combat-capture/
// rig-blend wrappers, editor-only UI refresh, and the per-frame primary-grip
// visual correction) is split into two independent responsibilities registered
// with RuntimeFrameScheduler when it is present (the shipped game):
// installMaintenance has no render-order dependency, while
// applyPrimaryGripVisuals mutates the held tool/weapon's transform from this
// frame's runtime state and runs on the pre-render phase, alongside
// procedural-hand-frame-driver.js's poseAndSyncUpdate.
//
// This module is ALSO loaded by the standalone Attack Animation Editor and
// Animation Author tool pages, which never load RuntimeFrameScheduler; when
// it is absent, the original combined per-frame RAF loop must still run
// unchanged for that isolated editor context.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8');
const forearmSource = fs.readFileSync('docs/js/procedural-hand-forearm-alignment-runtime.js', 'utf8'); // Used by the real-wrapper interop regression below.
assert(source.includes("global.RuntimeFrameScheduler.register('hand-tool-grips-install', installMaintenance"), 'install/UI maintenance must register with the scheduler when present');
assert(source.includes("global.RuntimeFrameScheduler.register('hand-tool-grips-visuals', applyPrimaryGripVisuals"), 'the primary-grip visual correction must register with the scheduler when present');
assert(source.includes("phase: 'pre-render'"), 'the visual correction must be on the pre-render phase');
assert(source.includes('global.requestAnimationFrame(frame)'), 'the isolated-editor-context fallback loop must still exist for when the scheduler is absent');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; return this; }
}
class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; this.w = o.w; return this; }
  identity() { this.x = 0; this.y = 0; this.z = 0; this.w = 1; return this; }
  multiply(o) {
    const { x: ax, y: ay, z: az, w: aw } = this, { x: bx, y: by, z: bz, w: bw } = o;
    this.x = aw * bx + ax * bw + ay * bz - az * by;
    this.y = aw * by - ax * bz + ay * bw + az * bx;
    this.z = aw * bz + ax * by - ay * bx + az * bw;
    this.w = aw * bw - ax * bx - ay * by - az * bz;
    return this;
  }
}

function buildToolNode() {
  return {
    position: new Vector3(0, 0, 0),
    quaternion: new Quaternion(),
    scale: new Vector3(1, 1, 1),
    matrixUpdateCount: 0,
    updateMatrix() { this.matrixUpdateCount += 1; },
  };
}

function buildFixture({ withScheduler, pathname }) {
  const registered = new Map();
  const rafCalls = [];
  const combatDeps = { __weaponToolStanceVisualHooks: true, triggerWeaponSwingVisual() {}, triggerWeaponHoldVisual() {}, cancelWeaponSwingHold() {} };
  const toolNode = buildToolNode();
  const gameDeps = {
    toolHolder: { traverse() {} },
    toolMeshMap: new Map([['slot1', toolNode]]),
    equipmentSlots: { slot1: 'hatchet' },
    getActiveTool() { return 'slot1'; },
  };
  const windowObject = {
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    Combat: { deps: combatDeps },
    ProceduralHandAttachments: { attach() { return {}; }, gameDeps },
    WeaponToolStances: { getRuntimeState() { return { activeSlot: 'slot1', itemKey: 'hatchet' }; } },
    requestAnimationFrame(callback) { rafCalls.push(callback); },
  };
  if (withScheduler) {
    windowObject.RuntimeFrameScheduler = {
      register(id, fn, options) { registered.set(id, { fn, options }); },
    };
  }
  const sandbox = {
    window: windowObject,
    location: { pathname },
    localStorage: windowObject.localStorage,
    document: { getElementById() { return null; } },
    performance: { now: () => 0 },
  };
  vm.runInNewContext(source, sandbox, { filename: 'hand-tool-grips.js' });
  return { windowObject, registered, rafCalls, toolNode, combatDeps };
}

// --- Shipped game context: RuntimeFrameScheduler present -------------------
{
  const { registered, rafCalls } = buildFixture({ withScheduler: true, pathname: '/index.html' });
  assert.equal(rafCalls.length, 0, 'no raw requestAnimationFrame is used when the scheduler is present');
  const install = registered.get('hand-tool-grips-install');
  const visuals = registered.get('hand-tool-grips-visuals');
  assert(install, 'install/UI maintenance registers under a stable id');
  assert(visuals, 'primary-grip visual correction registers under a stable id');
  assert.equal(visuals.options.phase, 'pre-render');
  assert.notEqual(install.options.phase, 'pre-render', 'install/UI maintenance has no render-order dependency, so it must not share the pre-render phase');
  assert.equal(install.options.owner, 'HobunjiHandToolGrips');
  assert.equal(visuals.options.owner, 'HobunjiHandToolGrips');
}

// --- Behavioral equivalence: driving both scheduler callbacks must install
// the combat-capture wrapper and apply a real transform correction to the
// held tool visual, exactly like the old combined frame() loop did in one tick.
{
  const { registered, toolNode, combatDeps } = buildFixture({ withScheduler: true, pathname: '/index.html' });
  assert.equal(combatDeps.__hobunjiSecondarySpanCapture, undefined, 'combat capture is not installed until installMaintenance runs');
  registered.get('hand-tool-grips-install').fn();
  assert.equal(combatDeps.__hobunjiSecondarySpanCapture, true, 'installMaintenance installs the combat-capture wrapper');
  assert.equal(toolNode.matrixUpdateCount, 0, 'the tool visual is not touched until applyPrimaryGripVisuals runs');
  registered.get('hand-tool-grips-visuals').fn();
  assert.equal(toolNode.matrixUpdateCount, 1, 'applyPrimaryGripVisuals applies the runtime primary-grip correction and updates the matrix');
  // Re-running installMaintenance must stay a safe idempotent no-op.
  assert.doesNotThrow(() => registered.get('hand-tool-grips-install').fn());
}

// --- Isolated editor context: RuntimeFrameScheduler absent ----------------
{
  const { rafCalls, toolNode, combatDeps } = buildFixture({ withScheduler: false, pathname: '/tools/attack-animation-editor/index.html' });
  assert.equal(rafCalls.length, 1, 'the isolated editor context still owns exactly one private RAF chain, unchanged');
  assert.equal(combatDeps.__hobunjiSecondarySpanCapture, undefined, 'the fallback loop has not ticked yet at load time');
  const frameFn = rafCalls.shift();
  assert.doesNotThrow(() => frameFn(), 'the combined fallback loop still runs install maintenance and the visual correction in one tick');
  assert.equal(combatDeps.__hobunjiSecondarySpanCapture, true, 'the fallback loop still installs the combat-capture wrapper');
  // In the attack-animation-editor pathname, applyPrimaryGripVisuals takes the
  // editor branch, which no-ops without a HobunjiAttackEditorToolContext -
  // it must not touch the runtime toolHolder's visual.
  assert.equal(toolNode.matrixUpdateCount, 0, 'the editor branch does not mutate the runtime tool visual');
  assert.equal(rafCalls.length, 1, 'the fallback loop reschedules itself exactly like the original frame()');
}


// --- Wrapper interop regression: both real production modules retry their
// ProceduralHandAttachments.attach installation. Whichever one loads second
// becomes the outer wrapper, so it must preserve the first wrapper's marker;
// otherwise the two maintenance loops alternately re-wrap each other forever.
function assertWrapperInteropStable(loadOrder) {
  const registered = new Map(); // Captures the real hand-tool-grips scheduler callbacks used for repeated install maintenance.
  const intervalCallbacks = []; // Captures the forearm module's real 500 ms retry callback so the test can drive it synchronously.
  const rafCalls = []; // Confirms these shipped-game fixtures do not silently fall back to a private RAF loop.
  const baseAttach = function baseAttach() { return {}; }; // Represents ProceduralHandAttachments.attach before either compatibility wrapper installs.
  const combatDeps = { __weaponToolStanceVisualHooks: true, triggerWeaponSwingVisual() {}, triggerWeaponHoldVisual() {}, cancelWeaponSwingHold() {} }; // Satisfies the unrelated combat-capture installer during maintenance.
  const toolNode = buildToolNode(); // Supplies the minimal held-tool visual expected by hand-tool-grips module initialization.
  const windowObject = {
    THREE: {}, // The forearm module only needs THREE to exist until a real rig with authored shoulder data is installed.
    localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
    Combat: { deps: combatDeps },
    ProceduralHandAttachments: {
      attach: baseAttach,
      gameDeps: {
        toolHolder: { traverse() {} },
        toolMeshMap: new Map([['slot1', toolNode]]),
        equipmentSlots: { slot1: 'hatchet' },
        getActiveTool() { return 'slot1'; },
      },
    },
    WeaponToolStances: { getRuntimeState() { return { activeSlot: 'slot1', itemKey: 'hatchet' }; } },
    requestAnimationFrame(callback) { rafCalls.push(callback); },
    RuntimeFrameScheduler: {
      register(id, fn, options) { registered.set(id, { fn, options }); },
    },
    setInterval(callback) { intervalCallbacks.push(callback); return intervalCallbacks.length; },
  };
  const sandbox = {
    window: windowObject,
    location: { pathname: '/index.html' },
    localStorage: windowObject.localStorage,
    document: { getElementById() { return null; } },
    performance: { now: () => 0 },
  }; // Shared VM global used to execute both production modules in the requested load order.

  for (const moduleName of loadOrder) {
    const moduleSource = moduleName === 'grips' ? source : forearmSource; // Selects the real source file corresponding to this load-order slot.
    vm.runInNewContext(moduleSource, sandbox, { filename: moduleName === 'grips' ? 'hand-tool-grips.js' : 'procedural-hand-forearm-alignment-runtime.js' });
  }

  const installMaintenance = registered.get('hand-tool-grips-install')?.fn; // Drives the actual per-frame grip-wrapper installation retry.
  const forearmRetry = intervalCallbacks[0]; // Drives the actual forearm-wrapper retry registered by the production module.
  assert.equal(typeof installMaintenance, 'function', 'hand-tool-grips must register its real install maintenance callback');
  assert.equal(typeof forearmRetry, 'function', 'forearm alignment must register its real retry callback');
  assert.equal(rafCalls.length, 0, 'wrapper interop fixture must remain on RuntimeFrameScheduler instead of spawning a private RAF loop');

  const stableAttach = windowObject.ProceduralHandAttachments.attach; // Captures the final two-wrapper function; repeated retries must never replace it again.
  assert.equal(stableAttach.__hobunjiSecondarySpanBlend, true, `${loadOrder.join(' -> ')} must expose the secondary-span installed marker on the outer wrapper`);
  assert.equal(stableAttach.__hobunjiForearmAlignmentWrapped, true, `${loadOrder.join(' -> ')} must expose the forearm installed marker on the outer wrapper`);

  for (let i = 0; i < 1000; i++) {
    installMaintenance();
    forearmRetry();
    assert.strictEqual(windowObject.ProceduralHandAttachments.attach, stableAttach, `${loadOrder.join(' -> ')} retry cycle ${i + 1} must not add another wrapper layer`);
  }

  assert.doesNotThrow(() => windowObject.ProceduralHandAttachments.attach(), `${loadOrder.join(' -> ')} stabilized wrapper chain must still call through to the base attachment`);
}

// Real secondary-span wrapper must forward weights to the constraint owner,
// never blend its output again. Direct offhand placements are full grips.
for (const pathname of ['/index.html', '/tools/attack-animation-editor/index.html']) {
  const { windowObject, registered } = buildFixture({ withScheduler: true, pathname });
  const calls = []; // Records the exact arguments entering the final pose owner.
  const socket = { position: new Vector3(), quaternion: new Quaternion() };
  windowObject.ProceduralHandAttachments.attach = () => ({
    blendsGripBeforeShoulderAim: true,
    group: { getObjectByName() { return socket; } },
    placeHandWorld(...args) { calls.push(args); return true; },
  });
  registered.get('hand-tool-grips-install').fn();
  const rig = windowObject.ProceduralHandAttachments.attach();
  const p = new Vector3(1, 2, 3), q = new Quaternion(), calibration = {};
  for (const influence of [0, 0.5, 1, undefined]) {
    assert.equal(rig.placeHandWorld('left', p, q, calibration, influence), true);
    assert.deepEqual(calls.pop(), ['left', p, q, calibration, influence ?? 1]);
  }
  rig.placeHandWorld('right', p, q, calibration, 0.5);
  assert.deepEqual(calls.pop(), ['right', p, q, calibration, 1]);
}

assertWrapperInteropStable(['forearm', 'grips']);
assertWrapperInteropStable(['grips', 'forearm']);

console.log('hand tool grips install/visual scheduler split passed');

// --- Per-frame lookup memoization (large-battle profile) --------------------
// ensureTool/toolKeyFor run several times per hand rig per frame. A normalized entry is returned as-is until an
// edit replaces `data`; edits made through mutate() must still be visible to the very next lookup.
{
  const { windowObject } = buildFixture({ withScheduler: true, pathname: '/index.html' });
  const grips = windowObject.HobunjiHandToolGrips;
  assert.equal(grips.toolKeyFor('Iron Hatchet'), 'hatchet', 'shape keys still resolve through the memo');
  assert.equal(grips.toolKeyFor('Iron Hatchet'), 'hatchet', 'a repeated lookup returns the memoized key');
  const first = grips.ensureTool('hatchet');
  const primary = first.primaryGrip;
  const second = grips.ensureTool('hatchet');
  assert.equal(second, first, 'a normalized entry is returned unchanged');
  assert.equal(second.primaryGrip, primary, 'repeat lookups no longer reallocate the normalized grip transform');
  grips.mutate(() => { grips.ensureTool('hatchet').toolScale = 1.7; });
  const edited = grips.ensureTool('hatchet');
  assert.notEqual(edited, first, 'mutate() replaces the entry, so the memo cannot serve the pre-edit object');
  assert.equal(edited.toolScale, 1.7, 'an edit made through mutate() is visible to the next lookup');
  assert.equal(grips.toolScaleForTool('hatchet'), 1.7, 'derived lookups read the edited, normalized entry');
  console.log('hand-tool-grips per-frame lookup memo: PASS');
}
