'use strict';
const assert = require('assert'); // Verifies runtime foot targets and movement ownership.
const fs = require('fs'); // Loads the shipped solver into an isolated test context.
const vm = require('vm'); // Replaces asset IO while executing the real attachment/update code.

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  lengthSq() { return this.dot(this); }
  normalize() { const n = Math.sqrt(this.lengthSq()) || 1; return this.set(this.x / n, this.y / n, this.z / n); }
  lerp(v, t) { return this.set(this.x + (v.x - this.x) * t, this.y + (v.y - this.y) * t, this.z + (v.z - this.z) * t); }
  applyQuaternion(q) {
    const p = new Quaternion(this.x,this.y,this.z,0), result = new Quaternion(q.x,q.y,q.z,q.w).multiply(p).multiply(new Quaternion(q.x,q.y,q.z,q.w).invert());
    return this.set(result.x,result.y,result.z);
  }
}
class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
  copy(q) { Object.assign(this, { x: q.x, y: q.y, z: q.z, w: q.w }); return this; }
  setFromAxisAngle(axis, angle) { // Real foot-roll ownership uses this instead of retaining a stale yaw.
    const halfSin = Math.sin(angle * .5); // Sets the intended roll quaternion for subsequent gait assertions.
    return this.copy({ x: axis.x * halfSin, y: axis.y * halfSin, z: axis.z * halfSin, w: Math.cos(angle * .5) });
  }
  setFromEuler(e) {
    // Independent composition of the same YXZ order used by the actual portrait.
    const y = new Quaternion().setFromAxisAngle({x:0,y:1,z:0},e.y);
    const x = new Quaternion().setFromAxisAngle({x:1,y:0,z:0},e.x);
    const z = new Quaternion().setFromAxisAngle({x:0,y:0,z:1},e.z);
    return this.copy(y.multiply(x).multiply(z));
  }
  multiply(q) {
    const a = new Quaternion(this.x, this.y, this.z, this.w); // Snapshot the left factor before overwriting this scratch quaternion.
    return this.copy({
      x: a.w * q.x + a.x * q.w + a.y * q.z - a.z * q.y,
      y: a.w * q.y - a.x * q.z + a.y * q.w + a.z * q.x,
      z: a.w * q.z + a.x * q.y - a.y * q.x + a.z * q.w,
      w: a.w * q.w - a.x * q.x - a.y * q.y - a.z * q.z,
    });
  }
  invert() { this.x *= -1; this.y *= -1; this.z *= -1; return this; }
  slerp() { return this; }
}
class Group {
  constructor() {
    this.position = new Vector3(); this.rotation = { x: 0, y: 0, z: 0 };
    this.quaternion = new Quaternion(); this.scale = new Vector3(1, 1, 1);
    this.children = []; this.userData = {};
  }
  add(child) { child.parent = this; this.children.push(child); }
  remove(child) { this.children = this.children.filter(c => c !== child); }
  updateWorldMatrix() {}
  updateMatrixWorld() {}
  localToWorld(v) {
    const c = Math.cos(this.rotation.y), s = Math.sin(this.rotation.y), x = v.x, z = v.z; // Applies the test avatar's yaw.
    v.set(c * x + s * z + this.position.x, v.y + this.position.y, -s * x + c * z + this.position.z);
    return this.parent ? this.parent.localToWorld(v) : v;
  }
  worldToLocal(v) {
    if (this.parent) this.parent.worldToLocal(v);
    const c = Math.cos(this.rotation.y), s = Math.sin(this.rotation.y), x = v.x - this.position.x, z = v.z - this.position.z; // Inverts the same yaw and translation.
    return v.set(c * x - s * z, v.y - this.position.y, s * x + c * z);
  }
  traverse(fn) { fn(this); this.children.forEach(child => child.traverse(fn)); }
}
const THREE = { Group, Vector3, Quaternion, Euler: class { constructor(x,y,z,order){this.set(x,y,z,order);} set(x,y,z,order){Object.assign(this,{x,y,z,order});return this;} },
  Matrix4: class { copy() { return this; } invert() { return this; } },
  Box3: class { makeEmpty() { return this; } isEmpty() { return true; } },
}; // Geometry-free transforms keep this regression test independent of WebGL and network dependencies.
const context = { URL, console, location: { href: 'https://example.test/docs/' }, document: {}, window: {}, THREE }; // Hosts the actual procedural leg module.
context.window.HobunjiCharacterRigScale = { bodyScaleFactorsFor: parent => parent.userData?.testBodyScale || null }; // Exercise real world-leg-length stride and uniform foot contact rules.
context.window.LegBones = { solveTwoBoneLeg(_three, options) {
  const length = options.foldMaxLength || Math.hypot(options.hip.x - options.foot.x, options.hip.y - options.foot.y, options.hip.z - options.foot.z); // Retains the real solver's output shape.
  return { thighQuaternion: new Quaternion(), calfLocalQuaternion: new Quaternion(), thighLength: length / 2, calfLength: length / 2 };
} };
let source = fs.readFileSync('docs/js/procedural-leg-animation.js', 'utf8'); // Only rendering/asset factories are replaced; gait, lunge, airborne, and diagnostics execute unchanged.
source = source.replace('  window.ProceduralLegAnimation = {', `
  buildFallbackFoot = function (_three, options) {
    const foot = new THREE.Group(); foot.userData.contactRadiusY = 0.04;
    if (options.speciesId === 'support-test') foot.userData.groundSupportBox = { min: { x: -.08, y: -.04, z: -.12 }, max: { x: .08, y: .12, z: .24 } };
    return foot;
  };
  makeSurfaceRoleResolver = function () { return () => new Promise(() => {}); };
  makeBoneGuide = makeJointGuide = function () { return new THREE.Group(); };
  window.__groundSupportMath = { rolledSoleOffset, transformedFootBottomY, groundSafeDepthFactor };
  window.ProceduralLegAnimation = {`);
vm.runInNewContext(source, context);
function rig(height = 1, gaitProfile = null, bodyScale = null) {
  const parent = new Group();
  parent.userData.testBodyScale = bodyScale; // Source of species-scale X/Y when comparing wide and tall actors at identical anatomical leg lengths. // Moves independently from the captured world-space foot contacts.
  const legs = context.window.ProceduralLegAnimation.attach(THREE, parent, { speciesId: 'test', modelHeight: height, gaitProfile }); // Exercises the shipped attach entry point.
  return { parent, legs };
}
function tick(legs, speed, motion, count = 180) {
  for (let i = 0; i < count; i++) legs.update(1 / 60, speed, false, undefined, motion);
  return legs.getStandingPoseDebug();
}
// Verify the same precalculated shoe support and camera-relative ground limit used in the real solver.
const { rolledSoleOffset, transformedFootBottomY, groundSafeDepthFactor } = context.window.__groundSupportMath;
const shoe = { min: { x: -.08, y: 0, z: -.12 }, max: { x: .08, y: .14, z: .3 } }; // Asymmetric toe and heel of a floor-normalized GLB.
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
near(rolledSoleOffset(shoe, { y: 1, z: 1 }, 0, 1), 0);
near(rolledSoleOffset(shoe, { y: 2, z: 2 }, Math.PI / 6, 1), .3);
near(rolledSoleOffset(shoe, { y: 2, z: 2 }, -Math.PI / 6, .5), .06);
const fallbackShoe = { min: { x: -.1, y: -.1, z: -.2 }, max: { x: .1, y: .1, z: .2 } }; // Centered procedural fallback.
near(rolledSoleOffset(fallbackShoe, { y: 1.5, z: 1.5 }, Math.PI / 6, .8),
  (.1 * (Math.cos(Math.PI / 6) - 1) + .2 * Math.sin(Math.PI / 6)) * 1.5 * .8);
const world = [1, .2, 0, 0, 0, 2, 0, 0, 0, -.5, 1, 0, 0, 3, 0, 1]; // Full affine vertical row, including independent axes and tilt.
near(transformedFootBottomY(shoe, world), 3 - .2 * .08 - .5 * .3);
near(groundSafeDepthFactor(1.2, 5, 0, 0), 1); // Planted feet may not be projected through the ground.
near(groundSafeDepthFactor(1.2, 5, .5, 0), 5 / 4.5); // Swing clearance can still cover pants.
near(groundSafeDepthFactor(1.02, 5, .5, 0), 1.02);
near(groundSafeDepthFactor(1.2, 5, 3, 3), 1); // Elevated floors use the same rule.
near(groundSafeDepthFactor(1.2, 5, 2.5, 3), 1); // A pre-existing penetration cannot be worsened by a downward depth push.
near(groundSafeDepthFactor(1.2, -1, 0, 0), 1.2); // Low camera moves the shoe upward, not through ground.
// Exercise the production IK call, not only the isolated support formula.
const supportParent = new Group(); // Geometry-free rig uses an actual cached asymmetrical shoe envelope.
const supportRig = context.window.ProceduralLegAnimation.attach(THREE, supportParent, { speciesId: 'support-test', modelHeight: 1 });
const nativeSolve = context.window.LegBones.solveTwoBoneLeg; // Observe the corrected targets without changing the existing fake solver.
const solvedTargets = [];
context.window.LegBones.solveTwoBoneLeg = function (three, options) {
  solvedTargets.push({ x: options.foot.x, y: options.foot.y, z: options.foot.z });
  return nativeSolve(three, options);
};
let maxSoleCorrection = 0;
for (let i = 0; i < 80; i++) {
  solvedTargets.length = 0;
  supportRig.update(1 / 60, 2, false, undefined, {});
  const debug = supportRig.getStandingPoseDebug();
  const last = solvedTargets.slice(-2); // The gait solver owns the final two solves.
  for (const [index, side] of ['left', 'right'].entries()) {
    const offset = debug.groundSupport[side].offsetY;
    near(last[index].y, Math.max(debug[side].contactY, debug[side].targetY) + offset);
    maxSoleCorrection = Math.max(maxSoleCorrection, offset);
  }
}
assert(maxSoleCorrection > 0.01, 'asymmetric shoe support is actually applied during gait');
supportRig.setFootScaleMultiplier(2);
supportRig.update(1 / 60, 0, false);
const planted = supportRig.getStandingPoseDebug();
near(planted.left.contactY, .08);
near(planted.left.targetY, .08);
near(planted.groundSupport.left.offsetY, 0);
context.window.LegBones.solveTwoBoneLeg = nativeSolve;
const walk = rig(), run = rig(), tall = rig(2); // Compares mode changes at identical speed and different anatomical lengths.
const walkDebug = tick(walk.legs, 2, {}), runDebug = tick(run.legs, 2, { combat: true }); // Settled walk/run cycles.
assert(runDebug.gait.strideLength > walkDebug.gait.strideLength * 1.4);
assert(runDebug.gait.runBlend > 0.99);
assert.strictEqual(runDebug.motionMode, 'run');
assert(run.legs.getRunLean() > 0, 'running leans toward local forward');
assert(Math.abs(run.legs.getRunLean()) <= 30 * Math.PI / 180);
assert.strictEqual(walk.legs.getRunLean(), 0, 'walking remains upright');
tick(run.legs, 4.3, { combat: true });
assert(Math.abs(run.legs.getRunLean() - Math.PI / 6) < 1e-9, 'full-speed running reaches thirty degrees');
const tallDebug = tick(tall.legs, 2, { combat: true }); // Stride changes exactly with measured leg length.
assert(Math.abs(tallDebug.gait.fullStride / runDebug.gait.fullStride - tallDebug.gait.legLength / runDebug.gait.legLength) < 1e-9);
const tallNarrow = rig(1, null, { x: 0.75, y: 1.5 });
const shortWide = rig(1, null, { x: 1.5, y: 0.75 });
const tallerGait = tick(tallNarrow.legs, 2, {}), widerGait = tick(shortWide.legs, 2, {});
assert(tallerGait.gait.fullStride > widerGait.gait.fullStride * 1.4, 'stride follows rendered standing leg length rather than X-only travel scale');
assert(Math.abs(tallerGait.gait.worldStrideLength - tallerGait.gait.strideLength * 0.75) < 1e-9);
assert(Math.abs(tallerGait.gait.worldLegLength - tallerGait.gait.legLength * 1.5) < 1e-9);
assert(Math.abs(tallerGait.left.contactY - .04 / 1.5) < 1e-9, 'tall narrow feet keep a constant world sole height');
assert(Math.abs(widerGait.left.contactY - .04 / .75) < 1e-9, 'wide feet keep a constant world sole height');
const measureWorldStride = gait => gait.gait.worldStrideLength / gait.gait.worldLegLength; // World reach bound cannot be tested by comparing two local distances.
assert(measureWorldStride(tallerGait) <= 1.8 + 1e-9 && measureWorldStride(widerGait) <= 1.8 + 1e-9, 'no stride overextends the scaled world leg');
// Full Character Scale adjusts ACTUAL hip-to-ankle reach, not the foot mesh or the portrait's parent scale.
const independent = rig();
const originalHip = independent.legs.standingPosteriorY; // Authored posterior/hip anchor in the same local frame as the feet.
const startContact = independent.legs.getStandingPoseDebug().left.contactY;
const restLength = originalHip - startContact;
const extendedHip = independent.legs.setLegLengthMultiplier(1.75);
assert(Math.abs(extendedHip - (startContact + restLength * 1.75)) < 1e-9,
  'Leg length extends the actual hip while keeping the existing shoe contacts at floor level');
assert(Math.abs(independent.legs.getStandingPoseDebug().left.contactY - startContact) < 1e-9,
  'Leg length alone must not make the 3D foot larger or move the planted sole');
assert(Math.abs(independent.legs.getRestStance().left.hip.y - extendedHip) < 1e-9,
  'Pants and the real limb solver see the updated hip, not a cosmetic leg-height illusion');
const revisionAfterStretch = independent.legs.anatomyRevision(); // Read the real pants/cuff refresh counter after one meaningful change.
assert.equal(independent.legs.setLegLengthMultiplier(1.75), extendedHip, 'repeated leg slider values never accumulate stretch');
assert.equal(independent.legs.anatomyRevision(), revisionAfterStretch, 'unchanged legs must not trigger any redundant IK or pants rebuild');
const sizedFoot = independent.legs.setFootScaleMultiplier(1.4);
assert.equal(sizedFoot, 1.4, 'independent Foot scale accepts the species multiplier');
const afterFootSize = independent.legs.getStandingPoseDebug();
assert(Math.abs(afterFootSize.left.contactY - startContact * 1.4) < 1e-9,
  'scaling a fallback foot recomputes sole contact without resizing the hip-to-ankle percentage');
assert(Math.abs(afterFootSize.left.targetY - afterFootSize.left.contactY) < 1e-9,
  'resizing planted feet does not drive the toes through the floor');
assert(Math.abs(independent.legs.standingPosteriorY - (afterFootSize.left.contactY
    + (originalHip - afterFootSize.left.contactY) * 1.75)) < 1e-9,
  'leg proportion survives an independently adjusted shoe size');
independent.legs.setAgeFootScaleMultiplier(1.6);
assert(Math.abs(independent.legs.getStandingPoseDebug().left.contactY - afterFootSize.left.contactY * 1.6) < 1e-9, 'age foot sizing updates actual sole contact');
independent.legs.setFootScaleMultiplier(1.2);
assert(Math.abs(independent.legs.getStandingPoseDebug().left.contactY - startContact * 1.2 * 1.6) < 1e-9, 'adult foot edits compose with age rather than replacing it');
independent.legs.setAgeFootScaleMultiplier(1);
assert(Math.abs(independent.legs.getStandingPoseDebug().left.contactY - startContact * 1.2) < 1e-9, 'adult stage restores the newly authored foot size');
independent.legs.setFootScaleMultiplier(1.4);
assert.equal(independent.legs.getStandingPoseDebug().left.contactY, afterFootSize.left.contactY,
  'reapplying foot size is idempotent, including for late asynchronous GLB replacements');
independent.legs.setLegLengthMultiplier(1);
assert(Math.abs(independent.legs.standingPosteriorY - originalHip) < 1e-9,
  'leg length resets to its authored posterior when foot size is restored to the original multiplier');
independent.legs.setFootScaleMultiplier(1);
independent.legs.setLegLengthMultiplier(1);
assert(Math.abs(independent.legs.standingPosteriorY - originalHip) < 1e-9,
  'restoring both independent controls returns the entire leg chain to the original bind pose');
const staticPreview = rig(1, null, { x: 1, y: 1 });
staticPreview.legs.setLegLengthMultiplier(1.5);
staticPreview.legs.setAgeFootScaleMultiplier(1.6);
staticPreview.parent.userData.testBodyScale = { x: 1.5, y: .75 };
staticPreview.legs.syncPreviewFootContact();
const staticContact = staticPreview.legs.getStandingPoseDebug();
assert(Math.abs(staticContact.left.contactY - .04 * 1.6 / .75) < 1e-9, 'static preview contact updates after nonuniform body resize without a gait tick');
assert(Math.abs(staticContact.left.targetY - staticContact.left.contactY) < 1e-9, 'static preview remains planted');
const staticRevision = staticPreview.legs.anatomyRevision();
staticPreview.legs.syncPreviewFootContact();
assert.equal(staticPreview.legs.anatomyRevision(), staticRevision, 'unchanged static contact does not trigger extra IK');
const explicitlyScaledParent = new Group(); // Tests a hostile/game caller that authors a unique scale on its parent before attaching feet.
explicitlyScaledParent.userData.hobunjiCharacterRigScaleState = { factor: { x: 1.1, y: .8 }, legLength: 1.6 };
const explicitlyScaledLegs = context.window.ProceduralLegAnimation.attach(THREE, explicitlyScaledParent, { speciesId: 'test', modelHeight: 1 });
assert.equal(explicitlyScaledLegs.legLengthMultiplier, 2,
  'first procedural leg attachment honors the character parent\'s authored leg-to-portrait ratio, even if species defaults differ');
explicitlyScaledLegs.dispose(); // Real root registry must release one-off hostile previews after disposal.
const independentAspect = rig(1, null, { x: 1, y: 1 }); // Independent leg slider remains meaningful when Portrait height changes during an idle preview.
independentAspect.legs.setLegLengthMultiplier(1.8);
independentAspect.parent.userData.testBodyScale = { x: 1.5, y: .75 };
independentAspect.legs.update(0, 0, false);
const aspectPose = independentAspect.legs.getStandingPoseDebug();
const aspectContact = aspectPose.left.contactY;
assert(Math.abs(independentAspect.legs.standingPosteriorY - (aspectContact
  + (independentAspect.legs.restPosteriorY - aspectContact) * 1.8)) < 1e-9,
  'independent hip-to-ankle reach remains correct after a non-uniform portrait aspect update');
assert(Math.abs(aspectPose.left.targetY - aspectContact) < 1e-9,
  'changing portrait height with long legs keeps both feet planted on the same floor');
independentAspect.legs.dispose();
independent.legs.dispose(); // Registry cleanup prevents hidden preview legs from receiving future global scale edits.

const aspectChanged = rig(); // Starts with square body scale, then changes width/height in-place while standing still.
tick(aspectChanged.legs, 0, {}, 1);
aspectChanged.parent.userData.testBodyScale = { x: 1.5, y: .75 };
const resizedPose = tick(aspectChanged.legs, 0, {}, 1);
assert(Math.abs(resizedPose.left.targetY - resizedPose.left.contactY) < 1e-9, 'editing the body aspect ratio never makes planted feet sink between frames');
assert(Math.abs(resizedPose.right.targetY - resizedPose.right.contactY) < 1e-9, 'both standing soles stay anchored after rescaling');
for (const actor of [tallNarrow, shortWide]) {
  const pose = tick(actor.legs, .5, {}, 180); // Low speed avoids the cadence clamp, exposing unit-mismatch foot sliding.
  const expectedCadence = Math.max(.55, Math.min(3.2, (.5 * .62) / pose.gait.worldStrideLength));
  assert(Math.abs(pose.gait.cadenceHz - expectedCadence) < 1e-9, 'planted travel and cadence must share world-unit distances');
}
const extreme = rig(1, null, { x: 4, y: .1 }); // Very wide characters must respect the *world* leg reach too, not only local IK.
const extremePose = tick(extreme.legs, 4.3, { combat: true });
assert(measureWorldStride(extremePose) <= 1.8 + 1e-9, 'extreme wide/tiny anatomy cannot overextend a world-space leg');
assert(extremePose.gait.fullStride <= extremePose.gait.legLength * 1.8 + 1e-9, 'shared local IK reach remains bounded');
const falling = tick(run.legs, 9, { combat: true, airborne: true }); // High horizontal speed must not resume running in the air.
assert.strictEqual(falling.motionMode, 'airborne');
assert.strictEqual(run.legs.getRunLean(), 0, 'airborne pose replaces the running lean');
assert.strictEqual(falling.gait.strideLength, 0);
assert(falling.left.targetY > falling.left.contactY);
assert(falling.right.targetY > falling.right.contactY);
run.legs.update(1 / 60, 9, true, undefined, { airborne: true });
assert.strictEqual(run.legs.getStandingPoseDebug().motionMode, 'suppressed');
const lunge = rig(); // Captures a non-neutral starting pose, then rotates/moves the root during the lunge.
tick(lunge.legs, 2, {});
lunge.legs.beginLunge(1, 0);
const lead = lunge.legs.getStandingPoseDebug().lungeLead; // The other foot must retain its world-space support contact.
const rear = lead === 'left' ? 'right' : 'left'; // Picks the foot that should remain planted.
const beforePose = lunge.legs.getStandingPoseDebug()[rear]; // Captures the complete support contact for a world-space lock assertion.
const beforeWorld = lunge.legs.group.localToWorld(new Vector3(beforePose.targetX, beforePose.targetY, beforePose.targetZ));
const before = beforePose.targetY; // Retains the current vertical phase rather than resetting to idle.
lunge.parent.position.x += 0.03;
lunge.parent.rotation.y = 0.5;
lunge.legs.update(0, 2, false, undefined, { lunging: true, directionX: 1, directionZ: 0 });
assert.strictEqual(lunge.legs.getStandingPoseDebug().motionMode, 'lunge');
assert.strictEqual(lunge.legs.getRunLean(), 0, 'lunge body pose is independent of running');
assert(Math.abs(lunge.legs.getStandingPoseDebug()[rear].targetY - before) < 1e-9);
const afterPose = lunge.legs.getStandingPoseDebug()[rear]; // The support foot remains fixed even as the root translates and rotates.
const afterWorld = lunge.legs.group.localToWorld(new Vector3(afterPose.targetX, afterPose.targetY, afterPose.targetZ));
assert(Math.hypot(afterWorld.x - beforeWorld.x, afterWorld.z - beforeWorld.z) < 1e-9);
for (let i = 0; i < 90; i++) {
  lunge.parent.position.x += 0.01;
  lunge.legs.update(1 / 60, 2, false, undefined, { lunging: true, directionX: 1, directionZ: 0 });
  assert(Number.isFinite(lunge.legs.getStandingPoseDebug().left.targetY));
}
for (const height of [0.5, 1, 2]) {
  for (const direction of [{ x: 1, z: 0 }, { x: 0, z: -1 }, { x: -0.6, z: 0.8 }]) {
    const bounded = rig(height); // Exercises short/long anatomy and attacks along multiple world headings.
    const stance = bounded.legs.getRestStance(); // Supplies each foot's own hip and contact coordinates.
    bounded.legs.beginLunge(direction.x, direction.z);
    const support = bounded.legs.getStandingPoseDebug().lungeLead === 'left' ? 'right' : 'left'; // Identifies the grounded rear foot while the lead is swinging.
    for (const dt of [0, 1 / 60, 0.1]) {
      for (let frame = 0; frame < 24; frame++) {
        bounded.parent.position.x += direction.x * height * 0.3;
        bounded.parent.position.z += direction.z * height * 0.3;
        bounded.parent.rotation.y += 0.07;
        bounded.legs.update(dt, 12, false, undefined, { lunging: true });
        const pose = bounded.legs.getStandingPoseDebug(); // Checks the final targets used by both the leg bones and bound pant legs.
        for (const side of ['left', 'right']) {
          const reach = Math.hypot(pose[side].targetX - stance[side].hip.x, pose[side].targetZ); // Root-local horizontal reach must be bounded even while the other foot swings.
          const limit = (stance[side].hip.y - stance[side].ankle.y) * 0.65; // Matches the anatomy-derived recovery threshold.
          assert(reach <= limit + 1e-9, `${side} exceeded lunge reach at height ${height}, dt ${dt}`);
        }
        if (dt === 0) assert(Math.abs(pose[support].targetY - pose[support].contactY) < 1e-9, 'sliding rear foot stays grounded');
      }
    }
    bounded.legs.update(1 / 60, 12, false, undefined, { lunging: true, airborne: true });
    assert.strictEqual(bounded.legs.getStandingPoseDebug().motionMode, 'airborne', 'airborne lunges still use dangling legs');
  }
}
const lurch = rig(1, { style: 'maskbound-lurch', dragSide: 'left', cadence: 0.78, stance: 0.69, dragLift: 0.1, lurchDegrees: 16 }); // Isolated puppet gait over the same shared foot and bone solver.
const maxLift = { left: 0, right: 0 }; // Accumulates lifted-foot height to prove a true dragging foot rather than ordinary run pacing.
for (let i = 0; i < 240; i++) {
  lurch.legs.update(1 / 60, 2, false, undefined, { combat: true });
  const pose = lurch.legs.getStandingPoseDebug();
  maxLift.left = Math.max(maxLift.left, pose.left.targetY - pose.left.contactY);
  maxLift.right = Math.max(maxLift.right, pose.right.targetY - pose.right.contactY);
}
const lurchDebug = lurch.legs.getStandingPoseDebug(); // Existing mobile debug snapshot must identify the creature-only style and phase.
assert.equal(lurchDebug.motionMode, 'maskbound-lurch');
assert.equal(lurchDebug.gait.style, 'maskbound-lurch');
assert.equal(lurchDebug.gait.dragSide, 'left');
assert(maxLift.right > maxLift.left * 1.4, 'supporting foot lifts much higher than the scraping foot');
assert(lurch.legs.getRunLean() > 0.05, 'wooden puppet visually lurches forward even at ordinary walking speed');
const longoranRoot = new Group(); // Real Longoran species is needed to select its non-oscillating torso branch.
const longoranLegs = context.window.ProceduralLegAnimation.attach(THREE, longoranRoot, {
  speciesId: 'longoran', modelHeight: 1,
  gaitProfile: { style: 'maskbound-lurch', dragSide: 'right', cadence: .66, stance: .74, dragLift: .09, lurchDegrees: 19 }
});
const longoranAngles = [];
for(let i=0;i<160;i++) {
  longoranLegs.update(1/60, 4.3, false, undefined, {});
  if(i>30) longoranAngles.push(longoranLegs.getRunLean());
}
assert(Math.max(...longoranAngles)-Math.min(...longoranAngles)<1e-9,'Longoran walks must never rotate the torso backward during the step cycle');
assert(lurchDebug.gait.runBlend < 0.25, 'combat movement does not switch into normal humanoid sprinting');
lurch.legs.update(1 / 60, 0, false);
assert.equal(lurch.legs.getStandingPoseDebug().motionMode, 'idle', 'lurch stops without vibrating in place');
assert.equal(lurch.legs.getRunLean(), 0, 'torso snaps back to neutral on stopping');
lurch.legs.beginLunge(1, 0);
lurch.legs.update(1 / 60, 2, false, undefined, { lunging: true });
assert.equal(lurch.legs.getStandingPoseDebug().motionMode, 'lunge', 'attack lunges override the puppet walk');
lurch.legs.update(1 / 60, 2, true);
assert.equal(lurch.legs.getStandingPoseDebug().motionMode, 'suppressed', 'death/knockdown suppresses puppet walk');

lunge.legs.update(NaN, Infinity, false);
assert.strictEqual(lunge.legs.getStandingPoseDebug().motionMode, 'idle');
assert.strictEqual(lunge.legs.getStandingPoseDebug().gait.strideLength, 0);
// At impact, the actual solved ankle (including sole clearance) must be a full anatomical leg length from the rotated hip.
function assertKickExtended(pose, side) {
  const foot = pose[side], hip = pose.footOrientation.kickHipAnchors[side];
  const length = Math.max(.001, pose.posteriorY - foot.contactY);
  near(Math.hypot(foot.targetX - hip.x, foot.targetY + pose.groundSupport[side].offsetY - hip.y, foot.targetZ - hip.z), length);
}
// Kick footwork uses the same live rig and external combat clock, without a new animation timer.
for (const height of [0.5, 1, 2]) {
  for (const side of ['left', 'right']) {
    const actor = rig(height), support = side === 'left' ? 'right' : 'left'; // Both anatomical sides and multiple species proportions.
    const before = tick(actor.legs, 2, { combat: true }, 80);
    const sample = (progress, extra = {}) => tick(actor.legs, 2, { combat: true, kick: { side, progress, ...extra } }, 1);
    const entry = sample(0);
    assert.equal(entry.motionMode, 'kick');
    near(entry[side].targetY, before[side].targetY);
    near(entry[side].targetZ, before[side].targetZ);
    const chamber = sample(.30);
    const strike = sample(.48);
    assertKickExtended(strike, side);
    assert(strike[side].targetZ > chamber[side].targetZ);
    assert(strike[side].targetY > chamber[side].targetY);
    near(strike[support].targetY, strike[support].contactY);
    near(strike.gait.cadenceHz, 0);
    near(actor.legs.getRunLean(), 0);
    const hold = sample(.62);
    assertKickExtended(hold, side);
    near(hold[side].targetZ, strike[side].targetZ);
    const retracted = sample(.65 + (1 - .65) * .55);
    near(retracted[side].targetY, chamber[side].targetY); // Re-chamber before planting.
    near(retracted[side].targetZ, chamber[side].targetZ);
    near(retracted[support].targetY, retracted[support].contactY);
    const recovery = sample(.95);
    assert(recovery[side].targetZ < strike[side].targetZ);
    const resumed = sample(1);
    assert.equal(resumed.motionMode, 'run');
    assert.equal(resumed.kick.active, false);
    assert.equal(resumed.kick.side, null);
    assert(resumed.gait.cadenceHz > 0);
    sample(.3);
    const custom = sample(.7, { wf: .5, sf: .7, hf: .8, height: .6, reach: .7 });
    assertKickExtended(custom, side);
    actor.legs.update(1 / 60, 0, false);
    const idle = actor.legs.getStandingPoseDebug();
    assert.equal(idle.motionMode, 'idle');
    near(idle[side].targetY, idle[side].contactY);
    near(idle[side].targetZ, 0);
    sample(.48);
    actor.legs.update(1 / 60, 2, true, undefined, { kick: { side, progress: .48 } });
    assert.equal(actor.legs.getStandingPoseDebug().motionMode, 'suppressed');
    assert.equal(actor.legs.getStandingPoseDebug().kick.side, null);
    sample(.48);
    assert.equal(tick(actor.legs, 2, { airborne: true, kick: { side, progress: .48 } }, 1).motionMode, 'airborne');
    assert.equal(tick(actor.legs, 2, { kick: { side: 'invalid', progress: .48 } }, 1).motionMode, 'walk');
    assert.equal(tick(actor.legs, 2, { kick: { side, progress: NaN } }, 1).motionMode, 'walk');
    assert.equal(tick(actor.legs, 2, { kick: { style: 'off', side, progress: .48 } }, 1).motionMode, 'walk');
    actor.legs.dispose();
  }
}
// Exercise the actual player/enemy clock adapters, including an offscreen enemy's cosmetic tail.
function extractFunction(source, name, nextName) {
  const start = source.indexOf('function ' + name + '('), end = source.indexOf('function ' + nextName + '(', start);
  assert(start >= 0 && end > start, 'expected runtime adapter functions');
  return source.slice(start, end);
}
const gameSource = fs.readFileSync('docs/game.js', 'utf8');
const banditSource = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8');
const sharedWindow = {};
vm.runInNewContext(fs.readFileSync('docs/js/combat/shared-attack-pose.js', 'utf8'), { window: sharedWindow });
const SAP = sharedWindow.SharedAttackPose;
const playerAdapter = new Function('combatSwingPose', 'combatSwingAnim', 'toolSwingT', 'toolSwingDur', 'activeTool', 'player', 'window',
  'combatSwingWindupFrac', 'combatSwingStrikeFrac', 'combatSwingHoldS', 'SharedAttackPose',
  extractFunction(gameSource, 'getPlayerKickSample', 'getWeaponAttackTimeline') + '\nreturn getPlayerKickSample();');
let now = 1000;
const enemyAdapter = new Function('window', 'banditTimeline', 'performance',
  extractFunction(banditSource, 'getBanditKickSample', 'updateBanditToolMesh') + '\nreturn getBanditKickSample;')(
  sharedWindow, {}, { now: () => now });
const profile = { side: 'right', height: .6, reach: .7 };
const clock = SAP.swingTimeline({}, .5, .6, 1, .2);
const playerSample = (elapsed, player = {}, pose = { kick: profile }) =>
  playerAdapter(pose, 'thrust', clock.totalS - elapsed, clock.totalS, 'weapon', player, {}, clock.wf, clock.sf, .2, SAP);
const enemy = { health: 10, _banditSwingPose: { kick: profile }, _banditSwingHoldS: .2,
  _banditAction: { windupS: .3, strikeS: .2, t: .3 } };
for (const key of ['progress', 'wf', 'sf', 'hf', 'height', 'reach']) near(playerSample(.3)[key], enemyAdapter(enemy)[key]);
assert.equal(enemyAdapter(enemy).side, 'right');
enemy._banditAction.cancelled = true;
assert.equal(enemyAdapter(enemy), null);
enemy._banditAction = null;
enemy._banditToolTail = { startMs: now, baseElapsedS: .5, durationS: .5, windupFrac: .6, strikeFrac: 1, holdS: .2 };
now += 80;
near(enemyAdapter(enemy).progress, playerSample(.58).progress);
enemy.prone = true;
assert.equal(enemyAdapter(enemy), null);
enemy.prone = false;
now += 1000;
assert.equal(enemyAdapter(enemy), null);
assert.equal(playerSample(.3, { dodging: true }), null);
assert.equal(playerSample(.3, {}, {}), null);
assert.equal(playerSample(clock.totalS), null);
assert(gameSource.includes('kick: combatSwingPose?.kick ? getPlayerKickSample() : null'));
assert(gameSource.includes('kick: c._banditSwingPose?.kick ? window.BanditCombat?.getKickSample?.(c) : null'));
assert(banditSource.includes('getKickSample: getBanditKickSample'));
const comboSource = fs.readFileSync('docs/js/combat/combat-combo.js', 'utf8');
const comboAdapter = new Function('COMBO_TEMPLATE_IDS', 'window',
  extractFunction(comboSource, 'comboStepPose', 'registerCombo') + '\nreturn comboStepPose;')(
  { poke: 'template' }, { AttackPoseTemplates: { poseFor: () => ({ neutral: { x: 1 } }) } });
assert.equal(comboAdapter('poke', { kick: profile }).kick, profile);
assert.equal(comboAdapter('poke', {}).kick, undefined);
assert(fs.readFileSync('docs/js/weapon-tool-stances.js', 'utf8').includes('...(authoredPose?.kick ? { kick: authoredPose.kick } : {})'),
  'weapon stance rebaking must preserve explicit kick metadata');
// Side kicks own full portrait rotation on the same phase clock without moving the support foot.
const sideRigs = [rig(), rig()];
const sides = ['left', 'right'];
const sideSample = (index, progress, extra = {}) => {
  const legs = sideRigs[index].legs;
  legs.update(1/60, 0, false, undefined, { kick: { side: sides[index], style: 'side', progress, ...extra } });
  return legs.getStandingPoseDebug();
};
for (let i = 0; i < 2; i++) {
  const support = sides[1-i]; // Opposite leg stays solved against the floor.
  const initial = sideSample(i, 0);
  for (const axis of ['pitch', 'yaw', 'roll']) near(initial.kick.bodyRotationDeg[axis], 0);
  const chamber = sideSample(i, .3);
  const strike = sideSample(i, .48);
  const hold = sideSample(i, .62);
  assertKickExtended(strike, sides[i]);
  assertKickExtended(hold, sides[i]);
  near(strike[support].targetY, strike[support].contactY);
  for (const axis of ['pitch', 'yaw', 'roll']) {
    assert(Math.abs(strike.kick.bodyRotationDeg[axis]) > Math.abs(chamber.kick.bodyRotationDeg[axis]));
    near(hold.kick.bodyRotationDeg[axis], strike.kick.bodyRotationDeg[axis]);
  }
  near(strike.kick.bodyRotationDeg.pitch, -10);
  near(strike.kick.bodyRotationDeg.yaw, i === 0 ? 90 : -90);
  near(strike.kick.bodyRotationDeg.roll, i === 0 ? -38 : 38);
  const hipFrame = new Quaternion().setFromEuler({x:-10*Math.PI/180,y:strike.kick.bodyRotationDeg.yaw*Math.PI/180,z:strike.kick.bodyRotationDeg.roll*Math.PI/180});
  const rest = sideRigs[i].legs.getRestStance();
  for (const side of sides) {
    const expected = new Vector3(rest[side].hip.x,0,0).applyQuaternion(hipFrame);
    const hip = strike.footOrientation.kickHipAnchors[side];
    near(hip.x,expected.x); near(hip.y,rest[side].hip.y+expected.y); near(hip.z,expected.z);
    const joint = sideRigs[i].legs.group.children.find(n=>n.name===side+'_hip');
    const thigh = joint.children.find(n=>n.name===side+'_thigh');
    // Fixture solver outputs identity in root space. The local thigh must counter the hip orientation.
    const q = new Quaternion().copy(joint.quaternion).multiply(thigh.quaternion);
    near(q.x,0); near(q.y,0); near(q.z,0); near(q.w,1);
  }
  const rechamber = sideSample(i, .65 + (1 - .65) * .55);
  near(rechamber[sides[i]].targetY, chamber[sides[i]].targetY);
  near(rechamber[sides[i]].targetZ, chamber[sides[i]].targetZ);
  for (const axis of ['pitch', 'yaw', 'roll']) near(rechamber.kick.bodyRotationDeg[axis], chamber.kick.bodyRotationDeg[axis]);
  const recovering = sideSample(i, .9);
  assert(Math.abs(recovering.kick.bodyRotationDeg.roll) < 38);
  assert.equal(sideSample(i, 1).kick.bodyRotationDeg, null);
  assert.equal(sideRigs[i].legs.getKickBodyRotation(), null);
  for(const side of sides) {
    const hip=sideRigs[i].legs.group.children.find(n=>n.name===side+'_hip');
    const rest=sideRigs[i].legs.getRestStance()[side].hip;
    near(hip.position.x,rest.x); near(hip.position.z,0); near(hip.quaternion.w,1);
    near(hip.quaternion.x,0); near(hip.quaternion.y,0); near(hip.quaternion.z,0);
  }
}
const explicit = { windup: { pitch: 15, yaw: 20, roll: -5 }, strike: { pitch: 25, yaw: -30, roll: 70 } };
const authored = sideSample(0, .48, { bodyRotationDeg: explicit });
for (const axis of ['pitch', 'yaw', 'roll']) near(authored.kick.bodyRotationDeg[axis], explicit.strike[axis]);
const rig0 = sideRigs[0].legs;
rig0.update(1/60, 0, true, undefined, { kick: { side: 'left', style: 'side', progress: .48 } });
assert.equal(rig0.getKickBodyRotation(), null, 'suppression releases portrait rotation');
sideSample(0, .48);
rig0.update(1/60, 0, false, undefined, { airborne: true, kick: { side: 'left', style: 'side', progress: .48 } });
assert.equal(rig0.getKickBodyRotation(), null, 'airborne pose releases portrait rotation');
rig0.update(1/60, 0, false, undefined, { kick: { side: 'left', progress: .48 } });
const forwardRotation = rig0.getKickBodyRotation();
near(forwardRotation.pitch, -18 * Math.PI / 180);
near(forwardRotation.yaw, 0);
near(forwardRotation.roll, -9 * Math.PI / 180);
const explicitZero = { windup: { pitch: 0, yaw: 0, roll: 0 }, strike: { pitch: 0, yaw: 0, roll: 0 } };
rig0.update(1/60, 0, false, undefined, { kick: { side: 'left', progress: .48, bodyRotationDeg: explicitZero } });
for (const axis of ['pitch', 'yaw', 'roll']) near(rig0.getKickBodyRotation()[axis], 0);
for (const actor of sideRigs) actor.legs.dispose();

// Player composer consumes the real sampled three-axis rotation, preserves
// solved leg world poses and clears the named channel on interruption.
const composerSource = fs.readFileSync('docs/js/player-body-transform-composer.js', 'utf8');
let activeRotation = { pitch: -.2, yaw: -1.3, roll: .6 }, activeChannel = null;
const composerWindow = { Combat: { deps: { player: {} } }, ImpactRagdollPlayback: { isActive: () => false } };
const syncKickChannel = new Function('window','playerLegHandle','setChannel','clearChannel',
  "const KICK_PORTRAIT_CHANNEL = 'kick-portrait';\n" +
  extractFunction(composerSource, 'syncKickPortraitChannel', 'composePlayerBodyForRender') +
  '\nreturn syncKickPortraitChannel;')(
  composerWindow, { getKickBodyRotation: () => activeRotation },
  (name, value) => { assert.equal(name, 'kick-portrait'); activeChannel = value; },
  () => { activeChannel = null; });
assert.equal(syncKickChannel(), true);
assert.equal(activeChannel.rotation, activeRotation);
assert.equal(activeChannel.absoluteLegs, true);
assert.equal(activeChannel.order, 'YXZ');
composerWindow.Combat.deps.player.dodging = true;
assert.equal(syncKickChannel(), false);
assert.equal(activeChannel, null);
composerWindow.Combat.deps.player.dodging = false;
activeRotation = null;
assert.equal(syncKickChannel(), false);
assert(composerSource.includes('if (!kickPortraitActive) applyRenderedFacingDeadzone'));
assert(gameSource.includes('window.BanditCombat?.trackKickPortrait?.(c)'));
assert(banditSource.includes("captureRenderTransforms(roots, 'kick-portrait', undo, true"));
assert(banditSource.includes("id: 'hostile-kick-portrait'"));
// Authoring uses the shipped sampler, and seeking backward cannot carry a previous kick's chamber into Neutral.
const scrubActor = rig();
const scrubKick = progress => tick(scrubActor.legs, 0, { kick: { side: 'right', style: 'side', progress, previewFromNeutral: true, wf: .25, sf: .5, hf: .8 } }, 1);
const firstChamber = scrubKick(.125);
scrubKick(.7);
const secondChamber = scrubKick(.125);
for (const side of ['left', 'right']) for (const coordinate of ['targetX', 'targetY', 'targetZ']) near(firstChamber[side][coordinate], secondChamber[side][coordinate]);
for (const axis of ['pitch','yaw','roll']) near(firstChamber.kick.bodyRotationDeg[axis], secondChamber.kick.bodyRotationDeg[axis]);
const zeroWindup = tick(scrubActor.legs, 0, { kick: { side: 'right', style: 'side', progress: 0, wf: 0, sf: .4, hf: 1, previewFromNeutral: true } }, 1);
near(zeroWindup.kick.bodyRotationDeg.yaw, -45);
const fullHold = tick(scrubActor.legs, 0, { kick: { side: 'right', style: 'side', progress: .99, wf: 0, sf: .4, hf: 1, previewFromNeutral: true } }, 1);
near(fullHold.kick.bodyRotationDeg.yaw, -90);
// Authored ankle coordinates override only their specified endpoint; the
// other leg is still planted, and the same pose is independent of seek order.
const customProfile = { side:'right',style:'side',previewFromNeutral:true,wf:.25,sf:.5,hf:.8,
  footTargets:{windup:{x:.18,y:.55,z:-.12},strike:{x:-.25,y:.8,z:.65}} };
const sampleCustom = progress => tick(scrubActor.legs,0,{kick:{...customProfile,progress}},1);
const customNeutral = sampleCustom(0);
const customChamber = sampleCustom(.25);
const customStrike = sampleCustom(.5);
const len = customNeutral.gait.legLength; // Real shared debug anatomy, identical for the fixture's two legs.
assert(Number.isFinite(len) && len>0, 'standing length available for authored target');
near(customChamber.right.targetX-customNeutral.right.targetX,.18*len);
near(customChamber.right.targetY-customNeutral.right.targetY,.55*len);
near(customChamber.right.targetZ,-.12*len);
assertKickExtended(customStrike, 'right');
near(customStrike.right.targetY-customNeutral.right.targetY,.8*len);
const strikeHip = customStrike.footOrientation.kickHipAnchors.right; // Horizontal direction of the authored endpoint is preserved from the rotated socket.
const authoredDx = customNeutral.right.targetX - .25*len - strikeHip.x;
const authoredDz = .65*len - strikeHip.z;
near((customStrike.right.targetX-strikeHip.x)*authoredDz, (customStrike.right.targetZ-strikeHip.z)*authoredDx);
for(const key of ['targetX','targetY','targetZ']) near(customStrike.left[key],customNeutral.left[key]);
sampleCustom(.92);
const seekBack=sampleCustom(.25);
for(const key of ['targetX','targetY','targetZ']) near(seekBack.right[key],customChamber.right[key]);
const ankleWorld=scrubActor.legs.getKickFootTargetWorld('right',new Vector3());
const roundTripAnkle=scrubActor.legs.worldToKickFootTarget('right',ankleWorld);
for(const axis of ['x','y','z']) near(roundTripAnkle[axis],customProfile.footTargets.windup[axis]);
const far=scrubActor.legs.worldToKickFootTarget('right',new Vector3(1e3,1e3,-1e3));
assert(far && Object.values(far).every(Number.isFinite));
const rotatedHip = seekBack.footOrientation.kickHipAnchors.right;
const farAnkle = {x:customNeutral.right.targetX+far.x*len,y:customNeutral.right.targetY+far.y*len,z:far.z*len};
assert(Math.hypot(farAnkle.x-rotatedHip.x,farAnkle.y-rotatedHip.y,farAnkle.z-rotatedHip.z)<=len+1e-8,'drag cannot overextend the leg from its moving hip');
assert.equal(scrubActor.legs.worldToKickFootTarget('left',ankleWorld),null);
scrubActor.legs.dispose();

// Simulate non-neutral thigh and calf rotations. The actual foot ownership
// code must not counter-rotate the shin at either authored kick endpoint.
{
  const originalLegSolver = context.window.LegBones.solveTwoBoneLeg;
  context.window.LegBones.solveTwoBoneLeg = (three, options) => {
    const result = originalLegSolver(three, options);
    result.thighQuaternion.setFromAxisAngle({x:1,y:0,z:0}, .45);
    result.calfLocalQuaternion.setFromAxisAngle({x:0,y:0,z:1}, -.7);
    return result;
  };
  const shinParent = new Group();
  const shinRig = context.window.ProceduralLegAnimation.attach(THREE,shinParent,{speciesId:'support-test',modelHeight:1});
  for(const side of ['left','right']) {
    const opposite = side==='left'?'right':'left';
    const qKey = side+'LocalQuaternion', supportKey=opposite+'LocalQuaternion';
    const sample = progress => tick(shinRig,0,{kick:{side,style:'side',progress,previewFromNeutral:true,wf:.25,sf:.5,hf:.8,footTargets:{windup:{x:.1,y:.55,z:.1},strike:{x:.2,y:.8,z:.5}}}},1);
    for(const progress of [.25,.5,.7]) {
      const d=sample(progress);
      near(d.footOrientation.kickShinFollow[side],1);
      near(d.footOrientation.kickShinFollow[opposite],0);
      const q=d.footOrientation[qKey];
      q.forEach((v,i)=>near(v,i===3?1:0));
      assert(Math.abs(d.footOrientation[supportKey][0])+Math.abs(d.footOrientation[supportKey][2])>.1,'support foot counter-levels the non-neutral shin');
      near(d.groundSupport[side].offsetY,0);
      if (progress >= .5) assertKickExtended(d, side);
    }
    const landing=sample(.99999);
    assert(landing.footOrientation.kickShinFollow[side]<.001,'landing returns to floor orientation');
    const neutral=sample(0);
    near(neutral.footOrientation.kickShinFollow[side],0);
    const released=tick(shinRig,0,{},1);
    near(released.footOrientation.kickShinFollow[side],0);
  }
  shinRig.dispose();
  context.window.LegBones.solveTwoBoneLeg=originalLegSolver;
}

// Drive the actual controls with DOM-shaped fields, not a copy of the event handlers.
const editorHtml = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
// Execute the real global key handler and playback callback against minimal focused controls.
{
  const playbackSource = editorHtml.slice(editorHtml.indexOf('function togglePreviewPlayback()'), editorHtml.indexOf("$('resetPreviewBtn').onclick"));
  const button = { textContent: '' };
  let keyHandler;
  const playback = new Function('$', 'window', 'let playing = false, gizmoMode = "translate"; function setGizmoMode(mode) { gizmoMode = mode; }\n' + playbackSource + '\nreturn () => ({ playing, gizmoMode });')(
    () => button, { addEventListener(type, callback, capture) { assert.equal(type, 'keydown'); assert.equal(capture, true); keyHandler = callback; } }
  );
  function press(overrides = {}) {
    const event = { code: 'Space', key: ' ', preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...overrides };
    keyHandler(event);
    return event;
  }
  for (const tagName of ['CANVAS', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON']) {
    const before = playback().playing;
    const event = press({ target: { tagName } });
    assert(event.prevented && event.stopped);
    assert.equal(playback().playing, !before);
    assert.equal(playback().gizmoMode, 'off');
    assert.equal(button.textContent, playback().playing ? '⏸ Pause' : '▶ Play');
    const repeat = press({ repeat: true });
    assert(repeat.prevented && repeat.stopped);
    assert.equal(playback().playing, !before);
  }
  for (const overrides of [{shiftKey:true}, {ctrlKey:true}, {altKey:true}, {metaKey:true}, {isComposing:true}, {code:'KeyA',key:'a'}]) {
    const before = playback().playing;
    assert(!press(overrides).prevented);
    assert.equal(playback().playing, before);
  }
  const before = playback().playing;
  button.onclick();
  assert.equal(playback().playing, !before);
}
const authorFields = new Map();
function authorField(id, type, dataset = {}) {
  const events = {}; // Minimal DOM event registration allows the actual bind callbacks to execute.
  const field = { id, type, dataset, value: '', hidden: false, disabled: false,
    addEventListener(event, callback) { (events[event] ||= []).push(callback); },
    emit(event) { for (const callback of events[event] || []) callback(); } };
  authorFields.set(id, field); return field;
}
for (const [id, type] of [['kickStyle','select-one'],['kickSide','select-one'],['kickHeight','number'],['kickReach','number'],['kickFields','div'],['kickAuthoringStatus','div'],['kickResetRotation','button']]) authorField(id,type);
const authorAngles = [];
for (const phase of ['windup','strike']) for (const axis of ['pitch','yaw','roll']) for (const type of ['number','range']) {
  const id = 'kick-' + phase + '-' + axis + (type === 'range' ? '-slider' : '');
  assert(editorHtml.includes('id="' + id + '"'), 'visible authoring field must exist: ' + id);
  authorAngles.push(authorField(id,type,{kickPhase:phase,kickAxis:axis}));
}
const authorButtons = ['neutral','windup','strike'].map(phase => authorField('preview-' + phase,'button',{kickPreview:phase}));
const authorDocument = { getElementById: id => authorFields.get(id), querySelectorAll: selector => selector === '[data-kick-axis]' ? authorAngles : authorButtons };
const authorWindow = { ProceduralLegAnimation: context.window.ProceduralLegAnimation };
vm.runInNewContext(fs.readFileSync('docs/js/attack-editor-kick-controls.js','utf8'), { window: authorWindow, document: authorDocument });
const kickAuthor = authorWindow.AttackEditorKickControls;
const customTargetProfile = kickAuthor.normalize({style:'side',side:'right',footTargets:{windup:{x:.2,y:.4,z:-.3},strike:{x:-.5,y:1,z:.7}}});
assert.equal(customTargetProfile.footTargets.windup.z,-.3);
const mirroredTargets=kickAuthor.mirror(customTargetProfile);
near(mirroredTargets.footTargets.windup.x,-.2);
near(mirroredTargets.footTargets.strike.x,.5);
near(mirroredTargets.footTargets.strike.y,1);
near(customTargetProfile.footTargets.windup.x,.2);
assert.equal(kickAuthor.normalize({style:'side',side:'right',footTargets:{windup:{x:NaN,y:0,z:0}}}).footTargets,undefined);
assert(editorHtml.includes('editorLegs?.worldToKickFootTarget?.(anim.kick.side, kickFootGizmo.position)'));
assert(editorHtml.includes('(profile.footTargets ||= {})[editPhase] = target'));
assert(editorHtml.includes('if (!transformControls.dragging || !anim.kick'));
const standaloneActions = kickAuthor.standaloneActions();
assert.equal(standaloneActions.length,4);
assert.equal(new Set(standaloneActions.map(a=>a.id)).size,4);
for (const action of standaloneActions) {
  assert(action.standaloneKick && !action.statsPath && !action.templateId);
  const preset=kickAuthor.standaloneTemplate(action.id);
  assert(preset.kick && preset.durationS>0 && preset.windupFrac<preset.strikeFrac && preset.strikeFrac<=preset.holdFrac && preset.holdFrac<1);
  for (const phase of ['neutral','windup','strike']) {
    assert(preset[phase].rightHand.enabled && !preset[phase].secondaryGrip.enabled && !preset[phase].dualWield.enabled);
    near(preset[phase].bodyYaw,0);
  }
  const presetRig = rig(); // Every standalone kick uses the same full-extension rule at strike and hold.
  for (const progress of [preset.strikeFrac, (preset.strikeFrac + preset.holdFrac)/2, preset.holdFrac]) {
    const pose = tick(presetRig.legs, 0, {kick: {...preset.kick, progress, wf:preset.windupFrac, sf:preset.strikeFrac, hf:preset.holdFrac, previewFromNeutral:true}}, 1);
    assertKickExtended(pose, preset.kick.side);
  }
  presetRig.legs.dispose();
  const height=preset.kick.height;
  preset.kick.height=999;
  preset.neutral.rightHand.x=999;
  near(kickAuthor.standaloneTemplate(action.id).kick.height,height);
  assert(kickAuthor.standaloneTemplate(action.id).neutral.rightHand.x!==999);
}
assert.equal(kickAuthor.standaloneTemplate('swing_forehand'),null);
assert(editorHtml.includes('...window.AttackEditorKickControls.standaloneActions()'));
assert(editorHtml.includes('if (currentAction().standaloneKick) exported.standaloneKick = true'));
assert(editorHtml.includes('toolBase.visible = !handCalibrationPresentationActive && !unarmed'));
assert(editorHtml.includes('if (standalone && currentActionId !== standalone.id)'));
assert(editorHtml.includes('if (!unarmed) applyWeaponGroundPreview()'));
assert(fs.readFileSync('docs/js/procedural-hand-frame-driver.js','utf8').includes('return syncStandaloneKickHands(record, diagnostic)'));
let authoredKick = null, focus = null, allowed = true;
const authorUi = kickAuthor.bind({ getKick: () => authoredKick, setKick: k => { authoredKick = k; }, getAvailability: () => ({allowed, live:true}), focusPhase: phase => { focus = phase; } });
const field = id => authorFields.get(id);
const edit = (id,value,event='change') => { field(id).value = String(value); field(id).emit(event); };
authorUi.sync();
assert.equal(field('kickFields').hidden,true);
edit('kickStyle','side');
assert.equal(authoredKick.side,'right');
assert.equal(field('kickFields').hidden,false);
assert.equal(field('kick-strike-yaw').placeholder,'-90');
assert.equal(focus,'strike');
edit('kickSide','left');
assert.equal(field('kick-strike-yaw').placeholder,'90');
edit('kick-windup-roll-slider',33,'input');
assert.equal(authoredKick.bodyRotationDeg.windup.roll,33);
assert.equal(field('kick-windup-roll').value,'33');
assert.equal(focus,'windup');
edit('kick-strike-pitch',0);
assert.equal(authoredKick.bodyRotationDeg.strike.pitch,0,'zero is an authored angle, not an absent field');
edit('kick-strike-yaw',-60);
const mirrored = kickAuthor.mirror(authoredKick);
assert.equal(mirrored.side,'right');
assert.equal(mirrored.bodyRotationDeg.windup.roll,-33);
assert.equal(mirrored.bodyRotationDeg.strike.yaw,60);
assert.equal(mirrored.bodyRotationDeg.strike.pitch,0);
assert.equal(authoredKick.side,'left','mirroring must not mutate the original profile');
edit('kick-windup-roll','');
assert.equal(authoredKick.bodyRotationDeg.windup,undefined);
assert.equal(field('kick-windup-roll-slider').value,'-12');
edit('kickHeight',99);
near(authoredKick.height,1);
edit('kickReach',-10);
near(authoredKick.reach,0);
field('kickResetRotation').emit('click');
assert.equal(authoredKick.bodyRotationDeg,undefined);
authorButtons[0].emit('click'); assert.equal(focus,'neutral');
allowed=false; authorUi.sync(); assert.equal(field('kickStyle').disabled,true);
allowed=true; authorUi.sync();
edit('kickStyle','off'); assert.equal(authoredKick,null);
assert.equal(kickAuthor.normalize({style:'off',side:'right'}),null);
assert.equal(kickAuthor.normalize({side:'bad'}),null);
const roundtrip = kickAuthor.normalize(JSON.parse(JSON.stringify(mirrored)));
assert.equal(roundtrip.bodyRotationDeg.strike.yaw,60);

// The core editor persists combo data immediately and exports the same metadata.
// Execute the actual setter rather than merely matching its source text.
const authoredEntry = { damageMul: 2 };
const editContext = new Function('window','actionStatsEntry','currentAction','kickAuthoringAvailability','refreshJsonView',
  'const anim = {}; const kickAuthoringUi = null;\n' + extractFunction(editorHtml,'setAuthoredKick','applySelectedAction') +
  '\nreturn { setAuthoredKick, anim };')(authorWindow,()=>authoredEntry,()=>({}),()=>({allowed:true,live:true}),()=>{});
editContext.setAuthoredKick(roundtrip);
assert.equal(authoredEntry.kick.bodyRotationDeg.strike.yaw,60);
assert.equal(authoredEntry.damageMul,2,'kick authoring does not mutate practical damage');
editContext.setAuthoredKick(null);
assert.equal(authoredEntry.kick,undefined);
assert.equal(editContext.anim.kick,null);
assert(editorHtml.includes('exported.kick = window.AttackEditorKickControls.normalize(anim.kick)'));
assert(editorHtml.includes('setAuthoredKick(data.kick)'));
assert(editorHtml.includes('source.kick = window.AttackEditorKickControls.normalize(entry?.kick)'));
assert(editorHtml.includes('kickPreview.restore(); // Start from the canonical rig'));
assert(editorHtml.includes('previewFromNeutral: true'));
assert(editorHtml.includes('window.AttackEditorKickControls.setBaseYaw(rig, baseYaw)'));
assert(!editorHtml.includes('rig.rotation.y = handCalibrationPresentationActive'), 'never retain decomposed X/Z after a kick restore');
assert(editorHtml.includes('-baseYaw * neckPreviewStrength'), 'neck counter-turn uses authored yaw rather than a decomposed Euler component');
assert(editorHtml.includes('kickPreview.apply(rig, editorLegs, neckJoint, neckPreviewStrength)'), 'kick preview preserves ordinary neck facing at the configured strength');
assert(banditSource.includes("captureRenderTransforms([frontNeck, backNeck], 'kick-portrait-head'"), 'each hostile card claims its own neck quaternion');
assert(banditSource.includes('api.counterKickHeadRotation(frontNeck, q.frontHeadWorld, q.headParent)'));
assert(banditSource.includes('api.counterKickHeadRotation(backNeck, q.backHeadWorld, q.headParent)'));
assert(composerSource.includes('syncKickPortraitChannel(); // Read the current solved kick'), 'player head yaw cannot use the previous draw’s kick channel');
// Simulate the equivalent XYZ Euler representation returned by quaternion restore for yaw >90°.
// The production setter must clear both of the inherited axes on every paused frame.
const dirtyRotation = { x: Math.PI, y: Math.PI/3, z: Math.PI, order: 'XYZ',
  set(x,y,z,order) { Object.assign(this,{x,y,z,order}); } };
for (const yaw of [2*Math.PI/3, -2*Math.PI/3, Math.PI, 0]) {
  for(let frame=0;frame<8;frame++){
    Object.assign(dirtyRotation,{x:Math.PI,y:Math.PI/3,z:Math.PI,order:'XYZ'});
    kickAuthor.setBaseYaw({rotation:dirtyRotation},yaw);
    near(dirtyRotation.x,0); near(dirtyRotation.z,0); near(dirtyRotation.y,yaw);
    assert.equal(dirtyRotation.order,'YXZ');
  }
}
kickAuthor.setBaseYaw({rotation:dirtyRotation},NaN);
near(dirtyRotation.y,0);
assert(editorHtml.indexOf('let editorLegs = null') < editorHtml.indexOf('function refreshPreviewDebug()'), 'early mobile diagnostics must not access an uninitialized binding');

// Exercise reversible three-axis preview placement without WebGL, with actual quaternion products.
class PV extends Vector3 {
  add(v) { return this.set(this.x+v.x,this.y+v.y,this.z+v.z); }
  sub(v) { return this.set(this.x-v.x,this.y-v.y,this.z-v.z); }
  multiply(v) { return this.set(this.x*v.x,this.y*v.y,this.z*v.z); }
  applyQuaternion(q) {
    const {x,y,z}=this, ix=q.w*x+q.y*z-q.z*y, iy=q.w*y+q.z*x-q.x*z, iz=q.w*z+q.x*y-q.y*x, iw=-q.x*x-q.y*y-q.z*z;
    return this.set(ix*q.w-iw*q.x-iy*q.z+iz*q.y,iy*q.w-iw*q.y-iz*q.x+ix*q.z,iz*q.w-iw*q.z-ix*q.y+iy*q.x);
  }
}
class PQ extends Quaternion {
  identity() { return this.copy({x:0,y:0,z:0,w:1}); }
  normalize() { const n=Math.hypot(this.x,this.y,this.z,this.w)||1;return this.copy({x:this.x/n,y:this.y/n,z:this.z/n,w:this.w/n}); }
  premultiply(q) { return this.copy(new PQ(q.x,q.y,q.z,q.w).multiply(this)); }
  setFromEuler(e) { return this.setFromAxisAngle({x:0,y:1,z:0},e.y).multiply(new PQ().setFromAxisAngle({x:1,y:0,z:0},e.x)).multiply(new PQ().setFromAxisAngle({x:0,y:0,z:1},e.z)); }
}
class PE { set(x,y,z,order){Object.assign(this,{x,y,z,order});return this;} }
class PN {
  constructor(parent=null){this.parent=parent;this.position=new PV();this.quaternion=new PQ();this.scale=new PV(1,1,1);}
  updateWorldMatrix(){}
  localToWorld(v){v.multiply(this.scale).applyQuaternion(this.quaternion).add(this.position);return this.parent?this.parent.localToWorld(v):v;}
  worldToLocal(v){if(this.parent)this.parent.worldToLocal(v);v.sub(this.position).applyQuaternion(new PQ().copy(this.quaternion).invert());return v.multiply(new PV(1/this.scale.x,1/this.scale.y,1/this.scale.z));}
  getWorldPosition(v){return this.localToWorld(v.set(0,0,0));}
}
const portraitRig = new PN(), bodyScale = new PN(portraitRig), legNode = new PN(bodyScale), footNode = new PN(legNode);
bodyScale.scale.set(1.2,1.2,1.2);
portraitRig.position.set(.3,0,-.2); portraitRig.quaternion.setFromAxisAngle({x:0,y:1,z:0},.4);
footNode.position.set(.15,.04,.1);
const previewController = kickAuthor.createPreview({Vector3:PV,Quaternion:PQ,Euler:PE});
let pantsUpdates=0;
const fakeLegHandle = {group:legNode,standingPosteriorY:.5,getStanceDrop:()=>0,getKickBodyRotation:()=>({pitch:.2,yaw:-1.4,roll:.6}),pants:{update:()=>pantsUpdates++}};
const footBefore=footNode.getWorldPosition(new PV()), rootBefore=portraitRig.getWorldPosition(new PV());
const hipBefore=legNode.localToWorld(new PV(0,.5,0));
const rootQBefore=new PQ().copy(portraitRig.quaternion);
for(let i=0;i<5;i++){
  assert(previewController.apply(portraitRig,fakeLegHandle));
  const footAfter=footNode.getWorldPosition(new PV()), hipAfter=legNode.localToWorld(new PV(0,.5,0));
  const portraitHip=bodyScale.localToWorld(new PV(0,.5,0));
  for(const axis of ['x','y','z']){
    near(footBefore[axis],footAfter[axis]);near(hipBefore[axis],hipAfter[axis]);near(hipBefore[axis],portraitHip[axis]);
    near(previewController.basePosition(portraitRig)[axis],rootBefore[axis]);
  }
  assert(Math.abs(portraitRig.quaternion.x)>0.01 && Math.abs(portraitRig.quaternion.z)>0.01,'pitch and roll reach the portrait, not just yaw');
  previewController.restore();
  for(const axis of ['x','y','z'])near(portraitRig.position[axis],rootBefore[axis]);
  for(const axis of ['x','y','z','w'])near(portraitRig.quaternion[axis],rootQBefore[axis]);
}
assert.equal(pantsUpdates,5);
// A neck on either front/back card keeps the exact world orientation through a
// nonzero yaw/pitch/roll kick, and every draw restores its original local rotation.
const frontCard = new PN(bodyScale), backCard = new PN(bodyScale);
frontCard.quaternion.setFromAxisAngle({x:0,y:1,z:0},Math.PI/2);
backCard.quaternion.setFromAxisAngle({x:0,y:1,z:0},-Math.PI/2);
const facingApi = context.window.ProceduralLegAnimation;
for (const card of [frontCard,backCard]) {
  const neck = new PN(card);
  neck.quaternion.setFromAxisAngle({x:0,y:1,z:0},-.4);
  const localBefore = new PQ().copy(neck.quaternion);
  const worldBefore = facingApi.worldQuaternionWithoutScale(neck,new PQ());
  for(let i=0;i<5;i++){
    assert(previewController.apply(portraitRig,fakeLegHandle,neck,1));
    const after = facingApi.worldQuaternionWithoutScale(neck,new PQ());
    for(const axis of ['x','y','z','w']) near(after[axis],worldBefore[axis]);
    previewController.restore();
    for(const axis of ['x','y','z','w']) near(neck.quaternion[axis],localBefore[axis]);
  }
  assert(previewController.apply(portraitRig,fakeLegHandle,neck,0));
  for(const axis of ['x','y','z','w']) near(neck.quaternion[axis],localBefore[axis]);
  previewController.restore();
}
// Even an accidental double apply during a frame must not accumulate the kick transform.
assert(previewController.apply(portraitRig,fakeLegHandle));
const onceQ=new PQ().copy(portraitRig.quaternion), onceP=new PV().copy(portraitRig.position);
assert(previewController.apply(portraitRig,fakeLegHandle));
for(const axis of ['x','y','z','w']) near(portraitRig.quaternion[axis],onceQ[axis]);
for(const axis of ['x','y','z']) near(portraitRig.position[axis],onceP[axis]);
previewController.restore();
for(const axis of ['x','y','z','w']) near(portraitRig.quaternion[axis],rootQBefore[axis]);
console.log('procedural combat footwork: passed');
