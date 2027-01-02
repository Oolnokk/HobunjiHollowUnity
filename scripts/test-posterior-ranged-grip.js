'use strict';
// Crossbow/scatterbow poses hang from the hip (posteriorRelative) instead of scaling a hand offset by arm reach.
// Runs the real projection against the shipped attachment rigs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const grip = { x: -0.02, y: -0.04, z: -0.01 };
const window = {
  HobunjiHandToolGrips: {
    toolKeyFor: key => key,
    primaryGripHolderPointForTool: () => grip,
    subscribe: () => () => {},
  },
};
window.window = window;
const context = vm.createContext({ window, console, performance });
for (const file of ['docs/config/attachment-rig-profiles.js', 'docs/js/species-pose-scaling.js']) {
  vm.runInContext(fs.readFileSync(file, 'utf8'), context);
}
const api = window.HobunjiSpeciesPoseScale;
const profiles = window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters;
const math = window.HOBUNJI_ATTACHMENT_RIG_MATH;
const pose = { x: -0.14, y: 0.45, z: 0.08, pitch: -8, yaw: 0, roll: 0, posteriorRelative: true };
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

// yaw 0, so world axes are the pose's own facing axes.
function optionsFor(speciesId, gender, extra = {}) {
  const modelHeight = 0.75, baseY = 0.35;
  return { cx: 0, cz: 0, floorY: 0, baseY, speciesId, gender, modelHeight, rigScaleX: 1, rigScaleY: 1, armLength: 10,
    gripPose: pose, gripToolKey: 'crossbow', gripContext: 'ranged', yawRad: 0, ...extra };
}
let checked = 0;
for (const speciesId of ['mao-ao', 'engh-sho', 'kenkari', 'tletingan', 'mashtzarr', 'rakakoan']) {
  for (const gender of ['male', 'female']) {
    const label = `${speciesId}/${gender}`, profile = profiles[`${speciesId}::${gender}`];
    assert.ok(profile, label + ' has an attachment rig');
    const shoulder = profile.anchors.rightHandShoulder.position;
    const options = optionsFor(speciesId, gender);
    const cache = {}, holder = api.transformPosePoint({ x: 0, y: 0, z: 0 }, options, cache);
    assert.equal(cache.gripPercentActive, true, label + ' is placed by the grip projection');
    const at = cache.gripReach.requested;
    near(at.x, shoulder.x - 0.14, label + ' grip sits outside its own shoulder');
    near(at.z, shoulder.z + 0.08, label + ' grip sits in front of its own shoulder');
    const hip = math.characterPosteriorY(profile.posteriorRule, options.modelHeight, options.baseY);
    near(at.y, hip + 0.45 * (shoulder.y - hip), label + ' grip height runs from the hip');
    // The editor's drag readback is the exact inverse.
    const back = api.readCanonicalGripPose(holder, { ...pose }, options, {});
    for (const axis of ['x', 'y', 'z']) near(back[axis], pose[axis], label + ' round trip ' + axis);

    // Turning the character turns the placement rigidly.
    const turned = {}; api.transformPosePoint({ x: 0, y: 0, z: 0 }, optionsFor(speciesId, gender, { yawRad: Math.PI / 2 }), turned);
    near(turned.gripReach.requested.x, at.z, label + ' yaw x'); near(turned.gripReach.requested.z, -at.x, label + ' yaw z');

    // A short arm still limits the hand.
    const short = {}; api.transformPosePoint({ x: 0, y: 0, z: 0 }, optionsFor(speciesId, gender, { armLength: 0.05 }), short);
    assert.equal(short.gripReach.clamped, true, label + ' respects arm reach');
    checked++;
  }
}
assert.equal(checked, 12);

// Only ranged grips opt in: instruments use posteriorRelative with their own placement.
assert.equal(api.projectGripPose({ x: 0, y: 0, z: 0 }, optionsFor('mao-ao', 'male', { gripContext: 'melee' }), {}), false);
console.log('posterior-relative ranged grip: ok');
