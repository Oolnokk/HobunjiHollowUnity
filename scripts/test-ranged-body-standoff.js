'use strict';
// Crossbows/scatterbows keep their full size on every body, so their spacing may not shrink with arm length.
// Runs the real grip projection against the shipped attachment rigs and ranged poses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const grip = { x: -0.02, y: -0.04, z: -0.01 };
const window = { HobunjiHandToolGrips: { toolKeyFor: key => key, primaryGripHolderPointForTool: () => grip, subscribe: () => () => {} } };
window.window = window;
const context = vm.createContext({ window, console, performance });
for (const file of ['docs/config/attachment-rig-profiles.js', 'docs/js/species-pose-scaling.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), context);
const api = window.HobunjiSpeciesPoseScale;
assert.equal(api.setCanonicalGripFrame({ x: -0.15, y: 0.35, cy: 0.45, modelHeight: 0.9, armLength: 0.5, poseOrbitScale: 1 }), true);
const pose = { x: 0.2, y: 0.12, z: 0.33, pitch: -8, yaw: 0, roll: 0 };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

function project(speciesId, gender, extra = {}) {
  const options = { cx: 0, cz: 0, floorY: 0, baseY: 0.35, speciesId, gender, modelHeight: 0.75, rigScaleX: 1, rigScaleY: 1, armLength: 0.3,
    gripPose: pose, gripToolKey: 'crossbow', gripContext: 'ranged', yawRad: 0, ...extra };
  const cache = {};
  const holder = api.transformPosePoint({ x: 0, y: 0, z: 0 }, options, cache);
  assert.equal(cache.gripPercentActive, true, `${speciesId}/${gender} uses the grip projection`);
  const center = api.shoulderOrbitGeometry(options).center;
  return { options, holder, reach: cache.gripReach, side: cache.gripReach.resolved.x - center.x, ahead: cache.gripReach.resolved.z - center.z };
}

// The spacing the poses were authored at on the Mao'ao rig, plus the extra room in front.
function authoredAhead(key) {
  return api.canonicalPercentForPose(pose, key, 'ranged').z * api.canonicalGripCalibrationFor(key, 'ranged').unitsPerPercent + 0.1;
}
for (const key of ['crossbow', 'scatterbow']) for (const speciesId of ['mao-ao', 'engh-sho', 'kenkari', 'tletingan', 'mashtzarr', 'rakakoan']) for (const gender of ['male', 'female']) {
  const label = `${key} ${speciesId}/${gender}`;
  for (const armLength of [0.3, 0.05]) {
    const at = project(speciesId, gender, { gripToolKey: key, armLength });
    assert.ok(at.ahead >= authoredAhead(key) - 1e-6, `${label} arm ${armLength}: ${at.ahead} is at least the authored spacing ${authoredAhead(key)}`);
    assert.equal(at.reach.clamped, false, label + ' is not pulled back in by a short arm');
  }
  // The editor's drag readback is the exact inverse.
  const at = project(speciesId, gender, { gripToolKey: key });
  const back = api.readCanonicalGripPose(at.holder, { ...pose }, at.options, {});
  for (const axis of ['x', 'y', 'z']) near(back[axis], pose[axis], label + ' round trip ' + axis);
}
// Everything else keeps the arm-reach limit.
for (const extra of [{ gripContext: 'melee' }, { gripToolKey: 'blowgun' }]) {
  assert.equal(project('kenkari', 'female', { armLength: 0.05, ...extra }).reach.clamped, true, JSON.stringify(extra) + ' still respects arm reach');
}
console.log('ranged body standoff: ok');
