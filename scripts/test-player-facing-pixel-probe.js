#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const { buildPixelProbe, source: probe } = require('./lib/pixel-probe-fixture');

// Retain the full asynchronous capture loop's structural guards; test
// individual sample generation and formatting through actual execution.
assert.ok(probe.includes('facingAtClick'), 'probe captures the visible clicked frame before diagnostic renders');
assert.ok(probe.includes('facingSamples'), 'probe samples transform state beside every framebuffer sample');
assert.ok(probe.includes('maxLogicalStep'), 'probe summarizes authoritative aim jumps');
assert.ok(probe.includes('maxRenderStep'), 'probe summarizes final rendered-yaw jumps');
assert.ok(probe.includes('hardSnapFrames'), 'probe counts dead-zone hard snaps');
assert.ok(probe.includes('portraitSideChanges'), 'probe correlates composer portrait swaps');

const rotationWindow = {};
vm.runInNewContext(fs.readFileSync('docs/js/perp-rotation.js', 'utf8'), {
  window: rotationWindow, THREE: { MathUtils: { degToRad: d => d * Math.PI / 180 } },
  performance: { now: () => 17 },
});
const rotation = rotationWindow.PerpRotation;
rotation.init({ angleDiff: (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b)) });
const state = { localPerpsOnly: true }; // Isolate the real clamp from camera/subject registries.
const perps = [0, Math.PI], dead = Math.PI / 6;
rotation.perpClamp(state, 0.1, perps, dead);
const beforeCross = state.pixelProbeDebug;
assert.equal(beforeCross.rawTargetRotY, 0.1);
assert.equal(beforeCross.effectiveTargetRotY, dead);
assert.equal(beforeCross.snapToRotY, null);
assert.equal(beforeCross.previousSide, null);
assert.equal(beforeCross.selectedSide, 1);
const crossed = rotation.perpClamp(state, -0.1, perps, dead);
const clamp = state.pixelProbeDebug;
assert.equal(crossed.snapTo, -dead);
assert.equal(clamp.rawTargetRotY, -0.1);
assert.equal(clamp.effectiveTargetRotY, crossed.effectiveTarget);
assert.equal(clamp.snapToRotY, crossed.snapTo);
assert.ok(Math.abs(clamp.nearestDeltaRad + 0.1) < 1e-9);
assert.equal(clamp.previousSide, 1);
assert.equal(clamp.selectedSide, -1);
assert.equal(clamp.wasLocked, true);
assert.equal(clamp.isLocked, true);

// Yaw-only quaternion fixture: composition is independent of reflected scale.
class YawQuaternion {
  constructor(yaw) { this.yaw = yaw; }
  clone() { return new YawQuaternion(this.yaw); }
  premultiply(parent) { this.yaw += parent.yaw; return this; }
}
class Vector3 {
  constructor(x, y, z) { Object.assign(this, { x, y, z }); }
  applyQuaternion(q) { this.x = Math.sin(q.yaw); this.z = Math.cos(q.yaw); return this; }
}
const parent = { name: 'mirrored-body', scale: { x: -1 }, quaternion: new YawQuaternion(0.4) };
const leg = { parent, rotation: { y: 0.2 }, quaternion: new YawQuaternion(0.2), getObjectByName: name => feet[name] };
const feet = {
  left_foot: { parent: leg, quaternion: new YawQuaternion(0.1) },
  right_foot: { parent: leg, quaternion: new YawQuaternion(-0.1) },
};
const facingPlayer = { angle: -0.1, vx: 10, vy: 0, perpState: state };
const { hooks: facingHooks } = buildPixelProbe({
  THREE: { Vector3 },
  window: { PlayerBodyTransformComposer: { getPlayerLegHandle: () => ({ group: leg, hasExternalFootTargets: () => true }) } },
  deps: { player: facingPlayer, playerMesh: { rotation: { y: -dead + 0.2 }, quaternion: new YawQuaternion(0.3) } },
});
const facing = facingHooks.currentFacing();
assert.equal(facing.mode, 'perp-clamp');
assert.equal(facing.logicalFacingRad, -0.1);
assert.ok(Math.abs(facing.renderVsEffectiveDeltaRad - 0.2) < 1e-9);
for (const [name, expected] of Object.entries({ rootYaw: 0.6, bodyYaw: 0.3, leftYaw: 0.7, rightYaw: 0.5, travelYaw: Math.PI / 2 })) {
  assert.ok(Math.abs(facing.legFacing[name] - expected) < 1e-9, name + ' reports world-space rotation or travel');
}
assert.equal(facing.legFacing.externalContact, true);
const sample = {
  color: [20, 30, 40, 255], facing, drunk: { pitchDeg: 4, rollDeg: -2 },
  composer: { lastRender: {
    sequence: 9,
    baseWorldEulerDeg: { pitch: 1, yaw: 2, roll: 3 },
    composedWorldEulerDeg: { pitch: 5, yaw: 6, roll: 7 },
    portraitSelections: [{ side: 'front', facingDot: 0.4, quaternionFacingDot: -0.4, worldMatrixDeterminant: -1, basisDisagrees: true }],
  } },
};
const trace = facingHooks.facingTraceLine(sample, 0);
for (const expected of ['!f00', 'rgba(20,30,40,255)', 'renderΔeff=11.46°', 'composerPYR=1.00°/2.00°/3.00°→5.00°/6.00°/7.00°',
  'matrixDot=0.4000/quatDot=-0.4000/det=-1.0000/disagree=YES', 'drunkPR=4.00°/-2.00°',
  'legsWorld=34.38°', 'feetWorld=40.11°/28.65°', 'travel=90.00°']) {
  assert.ok(trace.includes(expected), 'mobile trace includes ' + expected);
}
const stable = { ...sample, facing: { ...facing, snapToRotY: null } };
assert.ok(facingHooks.facingTraceLine(stable, 1, stable).startsWith(' f01'), 'unchanged frame is not marked as a transition');
assert.ok(facingHooks.facingTraceLine({ ...stable, color: [100, 30, 40, 255] }, 2, stable).startsWith('!f02'), 'pixel transition is marked even with unchanged yaw');
const wrappedBefore = { ...stable, facing: { ...stable.facing, renderYawRad: 179 * Math.PI / 180 } };
const wrappedAfter = { ...stable, facing: { ...stable.facing, renderYawRad: -179 * Math.PI / 180 } };
assert.ok(facingHooks.facingTraceLine(wrappedAfter, 3, wrappedBefore).includes('step=2.00°'), 'yaw trace wraps across ±180° without a false 358° jump');
delete facingPlayer.perpState;
assert.equal(facingHooks.currentFacing().mode, 'no-clamp-state');

// Check the local pet selected by the explicit rig dump without exposing a new game API.
const { window, hooks } = buildPixelProbe();
const player = {}; // Explicit local player dependency, with no ambient game globals.
const avatarRef = { group: { rotation: { y: 0.4 } } }; // Records the yaw sampled during real Pixel Probe captures.
const pet = { health: 2, areaId: 'farm', stableRole: 'shoulderPet', pngRot: 0.8, avatarRef };
const others = [
  { ...pet, master: {}, pngRot: 0.2 },
  { ...pet, areaId: 'town' },
  { ...pet, health: 0 },
  { ...pet, stableRole: 'companion' },
  { ...pet, avatarRef: null },
];
const companionObjects = new Set([...others, pet]);
window.PixelProbe.init({ player, companionObjects, getCurrentArea: () => 'farm' });
assert.equal(hooks.localShoulderPet(), pet, 'the explicit dump selects the living, local shoulder pet');
companionObjects.delete(pet);
assert.equal(hooks.localShoulderPet(), null, 'only a rendered, living local shoulder pet enters the dump');
console.log('Player-facing Pixel Probe diagnostic wiring checks passed.');
