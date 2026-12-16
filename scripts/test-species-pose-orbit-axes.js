'use strict';
// A species/gender orbit may be one number (spherical scaling on X/Y/Z) or { x, y, z } so each axis is authored
// independently. X/Z are the pose's own lateral/forward axes (they turn with the character's facing), and Y is an
// extra multiplier on top of the rigger-derived height mapping.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sandbox = { window: {}, console, document: undefined };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('docs/js/species-pose-scaling.js', 'utf8'), sandbox);
const api = sandbox.window.HobunjiSpeciesPoseScale;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);
const plain = value => JSON.parse(JSON.stringify(value));

// Parsing: a number is the original contract; an object fills missing axes with 1; junk is rejected.
assert.deepEqual(plain(api.axesFromValue(0.5)), { x: 0.5, y: 0.5, z: 0.5 });
assert.deepEqual(plain(api.axesFromValue({ x: 0.5, y: 0.9, z: 0.7 })), { x: 0.5, y: 0.9, z: 0.7 });
assert.deepEqual(plain(api.axesFromValue({ z: 0.7 })), { x: 1, y: 1, z: 0.7 });
assert.equal(api.axesFromValue({ x: -1, y: 'a' }), null);
assert.equal(api.axesFromValue(null), null);
assert.equal(api.axesFromValue(0), null);

// Config: object entries survive normalization/export, plain numbers stay numbers, resolveScale keeps meaning X.
api.replaceConfig({ species: { tletingan: { male: { x: 0.5, y: 0.8, z: 0.3 }, female: 0.47 }, junk: { male: { x: 'no' } } } });
const exported = api.getConfig().species;
assert.deepEqual(plain(exported.tletingan.male), { x: 0.5, y: 0.8, z: 0.3 });
assert.equal(exported.tletingan.female, 0.47, 'plain numbers stay numbers');
assert.equal(exported.junk?.male, undefined, 'unusable entries are not stored');
assert.equal(api.resolveScale('tletingan', 'male', 9), 0.5, 'single-number view of an object entry is its X orbit');
assert.deepEqual(plain(api.resolveAxes('tletingan', 'male', 9)), { x: 0.5, y: 0.8, z: 0.3 });
assert.deepEqual(plain(api.resolveAxes('tletingan', 'female', 9)), { x: 0.47, y: 0.47, z: 0.47 });
assert.deepEqual(plain(api.resolveAuthored('tletingan', 'male')), { x: 0.5, y: 0.8, z: 0.3 }, 'inheritance can copy the entry without flattening it');
assert.ok(api.setScale('nuhongan', 'male', api.resolveAuthored('tletingan', 'male')));
assert.deepEqual(plain(api.resolveAxes('nuhongan', 'male')), { x: 0.5, y: 0.8, z: 0.3 });

// transformPosePoint: X, Y and Z are scaled independently (no facing yaw: coordinates are already the pose frame).
const options = axes => ({ cx: 0.1, cy: 0.5, cz: -0.2, floorY: 0, baseY: 0.4, speciesId: 'mao-ao', gender: 'male', modelHeight: 0.9, rigScaleY: 1, armLength: 99, poseOrbitScale: axes });
const raw = { x: 0.6, y: 0.7, z: -0.5 };
const uniform = api.transformPosePoint({ ...raw }, options(1));
const stretched = api.transformPosePoint({ ...raw }, options({ x: 0.5, y: 0.8, z: 2 }));
near(stretched.x - 0.1, (raw.x - 0.1) * 0.5, 'X scaled by its own factor');
near(stretched.z + 0.2, (raw.z + 0.2) * 2, 'Z scaled by its own factor');
near(stretched.y - 0.5, (uniform.y - 0.5) * 0.8, 'authored Y scales around the body centroid');

// A scalar must preserve the 3D orbit radius, not just its horizontal projection.
const scalar = api.transformPosePoint({ ...raw }, options(0.5));
near(scalar.y - 0.5, (uniform.y - 0.5) * 0.5, 'numeric orbit scales Y about the body centroid');
near(Math.hypot(scalar.x - 0.1, scalar.y - 0.5, scalar.z + 0.2),
  Math.hypot(uniform.x - 0.1, uniform.y - 0.5, uniform.z + 0.2) * 0.5, 'spherical radius invariant');
near(scalar.x - 0.1, (raw.x - 0.1) * 0.5, 'plain-number orbit scales X');
near(scalar.z + 0.2, (raw.z + 0.2) * 0.5, 'plain-number orbit scales Z');

// Facing: in world space, X/Z are the pose's lateral/forward axes. Facing +X (yaw 90deg): forward = world +X,
// right = world -Z. Doubling lateral and keeping forward must double the -Z offset and leave the +X offset alone.
const yaw = Math.PI / 2;
const world = api.transformPosePoint({ x: 1, y: 0.4, z: -1 }, { ...options({ x: 2, y: 1, z: 1 }), cx: 0, cz: 0, yawRad: yaw });
near(world.x, 1, 'forward component unchanged'); near(world.z, -2, 'lateral component doubled');
// Equal X/Z are rotation-invariant, so the facing never changes them.
const a = api.transformPosePoint({ ...raw }, { ...options(0.5), yawRad: 0.7 });
const b = api.transformPosePoint({ ...raw }, options(0.5));
for (const axis of ['x', 'y', 'z']) near(a[axis], b[axis], `isotropic ${axis} ignores facing`);

// Inverse round-trips for any axes and facing, including the authored Y multiplier.
for (const axes of [{ x: 0.5, y: 0.8, z: 2 }, { x: 1.3, y: 1, z: 0.4 }, 0.65]) {
  for (const yawRad of [0, 0.9, -2.2]) {
    const forward = api.transformPosePoint({ ...raw }, { ...options(axes), yawRad });
    const back = api.untransformPosePoint({ ...forward }, { ...options(axes), yawRad });
    for (const axis of ['x', 'y', 'z']) near(back[axis], raw[axis], `round trip ${axis} axes=${JSON.stringify(axes)} yaw=${yawRad}`);
  }
}

// The legacy centroid helper honours the same axes.
const legacy = api.scalePointAroundCentroid({ ...raw }, 0, 0.3, 0, 9, { x: 0.5, y: 0.5, z: 2 });
const scalarLegacy = api.scalePointAroundCentroid({ ...raw }, 0, 0.3, 0, 9, 0.5);
near(scalarLegacy.y, 0.3 + (raw.y - 0.3) * 0.5, 'legacy scalar orbit scales Y');
near(legacy.x, 0.3, 'legacy X'); near(legacy.z, -1, 'legacy Z'); near(legacy.y, 0.3 + (0.7 - 0.3) * 0.5, 'legacy Y around the centroid');

// With the actual attachment shoulder pair available, the orbit's centre and
// diameter come from rendered anatomy, not the old per-species scalar table.
const anchors = (left, right) => ({
  anchors: { leftHandShoulder: { position: left }, rightHandShoulder: { position: right } },
  anatomy: { portraitScale: 1, portraitVerticalPlacementRatio: 0.5 },
});
const mao = anchors({ x: -0.3, y: 0.65, z: 0 }, { x: 0.3, y: 0.65, z: 0 });
const eng = anchors({ x: -0.2, y: 0.7, z: -0.15 }, { x: 0.4, y: 0.9, z: 0.25 });
sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES = {
  characters: { 'mao-ao::male': mao, 'engh-sho::male': eng },
};
sandbox.window.HOBUNJI_ATTACHMENT_RIG_MATH = { characterArmLength: () => 0.5 };
sandbox.window.HobunjiCharacterRigScale = {
  scaleFor: (species) => species === 'engh-sho' ? { x: 1.5, y: 1.2 } : { x: 1, y: 1 },
};
const shoulderOpts = {
  cx: 2, cy: 99, cz: -3, floorY: 0.3, baseY: 0.4, speciesId: 'engh-sho',
  gender: 'male', modelHeight: 1.1, armLength: 0.45, poseOrbitScale: 0.01,
};
const geometry = api.shoulderOrbitGeometry(shoulderOpts);
assert.ok(geometry, 'the shoulder pair enables geometry-led orbit mapping');
const expectedGap = Math.hypot((eng.anchors.leftHandShoulder.position.x - eng.anchors.rightHandShoulder.position.x) * 1.5,
  (eng.anchors.leftHandShoulder.position.y - eng.anchors.rightHandShoulder.position.y) * 1.2,
  (eng.anchors.leftHandShoulder.position.z - eng.anchors.rightHandShoulder.position.z) * 1.5);
near(geometry.shoulderGap, expectedGap, '3D shoulder distance in final rig space');
near(geometry.finalArmLength, 0.45 * 1.2, 'final arm length includes the render rig scale');
near(geometry.diameter, 2 * 0.45 * 1.2 + expectedGap, 'diameter is twice arm reach plus shoulder separation');
near(geometry.center.x, 2 + 0.1 * 1.5, 'sphere X is midway between rendered shoulders');
near(geometry.center.y, 0.3 + 0.8 * 1.2, 'sphere Y is midway between rendered shoulders');
near(geometry.center.z, -3 + 0.05 * 1.5, 'sphere Z is midway between rendered shoulders');
near(geometry.referenceRadius, 0.5 + 0.6 / 2, 'Mao-ao male shoulder envelope defines original authored radius');
for (const axis of ['x', 'y', 'z']) {
  const authored = { ...geometry.rawCenter, [axis]: geometry.rawCenter[axis] + geometry.referenceRadius };
  const finished = api.transformPosePoint({ ...authored }, shoulderOpts);
  for (const other of ['x', 'y', 'z']) {
    near(finished[other], geometry.center[other] + (other === axis ? geometry.radius : 0),
      `spherical ${axis} orbit has computed final radius on ${other}`);
  }
  const oldAxesIgnored = api.transformPosePoint({ ...authored }, { ...shoulderOpts, poseOrbitScale: { x: 3, y: 0.1, z: 2 } });
  for (const other of ['x', 'y', 'z']) near(oldAxesIgnored[other], finished[other], 'automatic shoulder orbit overrides old authored axes');
  const undone = api.untransformPosePoint({ ...finished }, shoulderOpts);
  for (const other of ['x', 'y', 'z']) near(undone[other], authored[other], 'geometry-led inverse round-trip');
}
for (const yawRad of [0, Math.PI / 2, -2.3]) {
  const opts = { ...shoulderOpts, yawRad, orbitOffset: { x: 0.17, y: -0.08, z: 0.13 } };
  const sphere = api.shoulderOrbitGeometry(opts);
  const uprightSphere = api.shoulderOrbitGeometry({ ...opts, orbitOffset: null });
  near(sphere.center.x - uprightSphere.center.x, 0.17 * Math.cos(yawRad) + 0.13 * Math.sin(yawRad), 'reported orbit centre follows turned spine X');
  near(sphere.center.y - uprightSphere.center.y, -0.08, 'reported orbit centre follows lowered shoulders Y');
  near(sphere.center.z - uprightSphere.center.z, -0.17 * Math.sin(yawRad) + 0.13 * Math.cos(yawRad), 'reported orbit centre follows turned spine Z');
  const rawPoint = { x: sphere.rawCenter.x + 0.25, y: sphere.rawCenter.y - 0.14, z: sphere.rawCenter.z + 0.31 };
  const transformed = api.transformPosePoint({ ...rawPoint }, opts);
  const roundTrip = api.untransformPosePoint({ ...transformed }, opts);
  for (const axis of ['x', 'y', 'z']) near(roundTrip[axis], rawPoint[axis], `turned spine pose round-trip ${axis}`);
}
// Shoulder edits affect the very next sample, without reloading a cached orbit
// scalar; missing shoulder geometry retains the documented compatibility path.
eng.anchors.leftHandShoulder.position.x -= 0.1;
assert.notEqual(api.shoulderOrbitGeometry(shoulderOpts).diameter, geometry.diameter, 'live shoulder spacing changes the orbit immediately');
assert.equal(api.shoulderOrbitGeometry({ ...shoulderOpts, speciesId: 'no-such-species' }), null, 'unknown rig uses the legacy fallback');
const oldFallback = api.transformPosePoint({ x: 1, y: 0.4, z: 0 }, { ...shoulderOpts, speciesId: 'no-such-species', cx: 0, cz: 0, poseOrbitScale: 0.5 });
near(oldFallback.x, 0.5, 'a missing shoulder pair still respects the old config multiplier');

// Depth-offset shoulder anchors are a diagonal arm: nonuniform X/Y rig
// scaling must project Y and Z separately before sizing the final sphere.
const depthRig = anchors({ x: -0.2, y: 0.7, z: 0.3 }, { x: 0.3, y: 0.7, z: -0.3 });
depthRig.anatomy.armLengthHeightPercentOffset = 0;
sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['depth-wing::male'] = depthRig;
const previousScaleFor = sandbox.window.HobunjiCharacterRigScale.scaleFor;
sandbox.window.HobunjiCharacterRigScale.scaleFor = species =>
  species === 'depth-wing' ? { x: 2, y: 1 } : previousScaleFor(species);
sandbox.window.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY = () => 0.25;
const diagonalReach = Math.hypot(0.45, 0.3);
const depthOptions = {
  ...shoulderOpts, speciesId: 'depth-wing', modelHeight: 1, armLength: diagonalReach,
  rigScaleY: 1, baseY: 0.4,
};
const depthSphere = api.shoulderOrbitGeometry(depthOptions);
near(depthSphere.finalArmLength, Math.hypot(0.45, 0.6), 'rendered arm reach must use Y for height and X for depth');
near(depthSphere.shoulderGap, Math.hypot(0.5 * 2, 0.6 * 2), '3D shoulder gap follows nonuniform rig scale');
near(depthSphere.diameter, 2 * Math.hypot(0.45, 0.6) + Math.hypot(1, 1.2),
  'sphere diameter uses final rendered 3D arm length, not raw arm length times Y');
const depthTestPoint = { x: depthSphere.rawCenter.x + 0.13, y: depthSphere.rawCenter.y + 0.26, z: depthSphere.rawCenter.z - 0.41 };
const depthInverse = api.untransformPosePoint(api.transformPosePoint({ ...depthTestPoint }, depthOptions), depthOptions);
for (const axis of ['x', 'y', 'z']) near(depthInverse[axis], depthTestPoint[axis], `nonuniform arm rig inverse on ${axis}`);


// Normalized translations are signed percentages in the actual shoulder sphere.
// Capture the old Mao'ao hand-relative frame once; it is migration provenance,
// NOT a dependency of the new placement path.
const maoOptions = { ...shoulderOpts, speciesId:'mao-ao', cx:0, cz:0, floorY:0,
  baseY:0.41, armLength:0.5, modelHeight:0.9, rigScaleX:1, rigScaleY:1 };
const legacyAnchor = { x:-0.32, y:0.41, z:0 };
const calibration = api.captureLegacyMaoCalibration(legacyAnchor, maoOptions);
assert.ok(calibration);
const equalPoint = (a,b,label) => {
  assert.ok(a && b, label);
  for (const axis of ['x','y','z']) near(a[axis],b[axis],label+' '+axis);
};
for (const oldPose of [{x:0,y:0,z:0},{x:0.23,y:-0.4,z:0.61},{x:-0.85,y:1.4,z:-1.7}]) {
  const pct = api.legacyPoseToOrbitPercent(oldPose, calibration);
  const oldWorld = api.transformPosePoint({
    x:legacyAnchor.x+oldPose.x, y:legacyAnchor.y+oldPose.y, z:legacyAnchor.z+oldPose.z,
  },maoOptions);
  equalPoint(api.pointFromOrbitPercent(pct,maoOptions),oldWorld,'canonical Mao legacy placement parity');
  equalPoint(api.orbitPercentToLegacyPose(pct,calibration),oldPose,'legacy calibration round trip');
}
const draftPose = {x:0.15,y:0.2,z:0.1,pitch:12,scale:1.3,elbows:{right:{x:0,y:-0.1,z:0.1}}};
const originalAnimation = {version:1,kind:'hobunji_attack_animation',name:'migration example',
  returnNeutral:{...draftPose,y:0.3},
  poses:{neutral:draftPose,windup:{...draftPose,x:0.5},strike:{...draftPose,z:0.7}}};
const migrated = api.migrateLegacyAnimation(originalAnimation,calibration);
assert.equal(migrated.translationSpace,api.ORBIT_PERCENT_SPACE);
assert.equal(migrated.kind,'hobunji_orbit_percent_animation');
assert.notEqual(migrated.poses.neutral.x,draftPose.x);
assert.equal(originalAnimation.poses.neutral.x,0.15,'migration never mutates its source');
assert.equal(migrated.poses.neutral.pitch,12);
assert.deepEqual(plain(migrated.poses.neutral.elbows),plain(draftPose.elbows));
assert.equal(api.migrateLegacyAnimation({...originalAnimation,headRelative:true},calibration),null,'mouth-relative translations remain separate');
assert.equal(api.migrateLegacyAnimation({...originalAnimation,poses:{...originalAnimation.poses,windup:{x:0}}},calibration),null,'sparse pose must be resolved before migration');
const restored = api.restoreLegacyAnimation(plain(migrated));
assert.equal(restored.kind,originalAnimation.kind);
assert.equal(restored.version,1);
equalPoint(restored.returnNeutral,originalAnimation.returnNeutral,'return endpoint round trip');
assert.notEqual(migrated.returnNeutral.y,originalAnimation.returnNeutral.y);
assert.notEqual(migrated.poses.neutral.elbows,draftPose.elbows,'draft nested metadata has independent ownership');
assert.equal(api.restoreLegacyAnimation({...migrated,sourceKind:'unknown'}),null);
assert.equal(api.migrateLegacyAnimation({...originalAnimation,version:3},calibration),null);
for(const phase of ['neutral','windup','strike']) equalPoint(restored.poses[phase],originalAnimation.poses[phase],'draft export/import '+phase);
assert.equal(api.restoreLegacyAnimation({...migrated,migrationCalibration:{...calibration,unitsPerPercent:0}}),null);
assert.equal(api.legacyPoseToOrbitPercent({x:NaN,y:0,z:0},calibration),null);
assert.equal(api.captureLegacyMaoCalibration(legacyAnchor,shoulderOpts),null,'only male Mao can supply the reference');
const percentages = {x:135,y:-40,z:60}; // Do not clamp expressive attack translations.
const normalizedCache = {};
const measuredBefore = api.measuredOrbit(shoulderOpts);
const normalizedBefore = api.pointFromOrbitPercent(percentages,shoulderOpts,null,normalizedCache);
delete sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mao-ao::male'];
assert.equal(api.shoulderOrbitGeometry(shoulderOpts),null,'legacy reference-dependent geometry now unavailable');
equalPoint(api.pointFromOrbitPercent(percentages,shoulderOpts),normalizedBefore,'normalized placement is independent of Mao reference');
for (const yawRad of [0,Math.PI/2,-1.2]) {
  const target = {...shoulderOpts,yawRad,cx:5,cz:-2,orbitOffset:{x:.15,y:-.2,z:.1}};
  const orbit = api.measuredOrbit(target);
  const position = api.pointFromOrbitPercent(percentages,target,null,normalizedCache);
  equalPoint(position,api.pointFromOrbitPercent(percentages,target),'normalized cached and uncached parity');
  equalPoint(api.pointToOrbitPercent(position,target,null,normalizedCache),percentages,'normalized yaw/spine inverse');
  equalPoint(api.pointFromOrbitPercent({x:0,y:0,z:0},target),orbit.center,'origin is shoulder midpoint');
  near(Math.hypot(position.x-orbit.center.x,position.y-orbit.center.y,position.z-orbit.center.z),
    Math.hypot(percentages.x,percentages.y,percentages.z)/100*orbit.radius,'radius scales all signed coordinates');
}
const resized = {...shoulderOpts,armLength:shoulderOpts.armLength*1.5};
const after = api.measuredOrbit(resized);
assert.ok(after.radius>measuredBefore.radius,'target anatomy drives its own radius');
equalPoint(api.pointFromOrbitPercent(percentages,resized,null,normalizedCache),
  api.pointFromOrbitPercent(percentages,resized),'reach change invalidates normalized cache');
assert.equal(api.pointFromOrbitPercent(percentages,{...shoulderOpts,speciesId:'no-such-species'}),null,'never substitute arbitrary radius for incomplete target rig');
// Switching between old and new placement on the same cache cannot reuse the wrong frame.
sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mao-ao::male']=mao;
const sharedCache={};
api.pointFromOrbitPercent(percentages,shoulderOpts,null,sharedCache);
equalPoint(api.transformPosePoint({...raw},shoulderOpts,sharedCache),api.transformPosePoint({...raw},shoulderOpts),'legacy cache after normalized placement');
equalPoint(api.pointFromOrbitPercent(percentages,shoulderOpts,null,sharedCache),api.pointFromOrbitPercent(percentages,shoulderOpts),'normalized cache after legacy placement');


// The real weapon origin is the primary grip, not the renderer's holder.
// Nonzero grip XYZ and nontrivial YXZ rotations catch incorrect axis order
// and double application of the legacy scale-pivot compensation.
const primaryGrip = {x:0.07,y:-0.11,z:0.29};
const gripCalibration = api.captureLegacyMaoCalibration(legacyAnchor,maoOptions,primaryGrip);
assert.equal(gripCalibration.space,api.GRIP_ORBIT_PERCENT_SPACE);
assert.equal(api.captureLegacyMaoCalibration(legacyAnchor,maoOptions,{x:0,y:NaN,z:0}),null);
const simpleRoll = api.rotatedGripForPose({x:1,y:0,z:0},{roll:90});
equalPoint(simpleRoll,{x:0,y:1,z:0},'roll rotates grip around local Z');
const simplePitch = api.rotatedGripForPose({x:0,y:1,z:0},{pitch:90});
equalPoint(simplePitch,{x:0,y:0,z:1},'pitch rotates grip around X');
const simpleYaw = api.rotatedGripForPose({x:0,y:0,z:1},{yaw:90});
equalPoint(simpleYaw,{x:1,y:0,z:0},'yaw rotates grip around Y');
equalPoint(api.rotatedGripForPose({x:1,y:0,z:0},{roll:90,pitch:90,yaw:90}),
  {x:1,y:0,z:0},'YXZ order applies roll then pitch then yaw');
for(const angles of [{pitch:0,yaw:0,roll:0},{pitch:67,yaw:-31,roll:122}]) {
  const pose={...draftPose,...angles};
  const pct=api.legacyPoseToOrbitPercent(pose,gripCalibration);
  equalPoint(api.orbitPercentToLegacyPose({...pose,...pct},gripCalibration),pose,'grip migration inverse');
  const legacyMapped=api.transformPosePoint({x:legacyAnchor.x+pose.x,y:legacyAnchor.y+pose.y,z:legacyAnchor.z+pose.z},maoOptions);
  const offset=api.rotatedGripForPose(primaryGrip,pose);
  const expectedGrip={x:legacyMapped.x+offset.x,y:legacyMapped.y+offset.y,z:legacyMapped.z+offset.z};
  equalPoint(api.pointFromOrbitPercent(pct,maoOptions),expectedGrip,'old visible grip preserved on Mao');
  for(const scale of [0.4,1,2.3]) {
    const scaled=api.rotatedGripForPose(primaryGrip,pose,scale);
    const holder=api.holderFromGripOrbitPercent(pct,maoOptions,scaled);
    equalPoint(holder,{x:legacyMapped.x-(scale-1)*offset.x,y:legacyMapped.y-(scale-1)*offset.y,z:legacyMapped.z-(scale-1)*offset.z},'old holder scale pivot preserved');
    equalPoint(api.gripOrbitPercentFromHolder(holder,maoOptions,scaled),pct,'holder to grip inverse');
  }
}
const fixedPct={x:90,y:-12,z:75};
const anotherRig={...shoulderOpts,yawRad:1.4,orbitOffset:{x:.03,y:-.06,z:.11}};
const fixedGrip=api.pointFromOrbitPercent(fixedPct,anotherRig);
for(const angles of [{pitch:45,yaw:20,roll:0},{pitch:80,yaw:-90,roll:145}]) {
  for(const scale of [.6,2.1]) {
    const offset=api.rotatedGripForPose(primaryGrip,angles,scale);
    const holder=api.holderFromGripOrbitPercent(fixedPct,anotherRig,offset);
    equalPoint({x:holder.x+offset.x,y:holder.y+offset.y,z:holder.z+offset.z},fixedGrip,'fixed authored grip survives scale and rotation');
  }
}
const gripDraft=api.migrateLegacyAnimation(originalAnimation,gripCalibration);
assert.equal(gripDraft.version,3);
assert.equal(gripDraft.translationSpace,api.GRIP_ORBIT_PERCENT_SPACE);
assert.equal(api.restoreLegacyAnimation({...gripDraft,version:2}),null,'do not misinterpret holder-origin drafts');
const gripRestored=api.restoreLegacyAnimation(plain(gripDraft));
for(const phase of ['neutral','windup','strike']) equalPoint(gripRestored.poses[phase],originalAnimation.poses[phase],'grip draft round trip '+phase);
equalPoint(gripRestored.returnNeutral,originalAnimation.returnNeutral,'grip draft return endpoint round trip');


// Live preview of another species uses the same percentage read/write map,
// without claiming it is the canonical reference for committed animations.
const otherAnchor={x:shoulderOpts.cx-0.2,y:shoulderOpts.baseY,z:shoulderOpts.cz};
const otherCalibration=api.captureLegacyOrbitCalibration(otherAnchor,shoulderOpts,primaryGrip);
assert.ok(otherCalibration);
const otherPose={x:0.32,y:-0.07,z:0.12,pitch:32,yaw:74,roll:-12};
const otherPct=api.legacyPoseToOrbitPercent(otherPose,otherCalibration);
equalPoint(api.orbitPercentToLegacyPose({...otherPose,...otherPct},otherCalibration),otherPose,'non-Mao slider inverse');
const rotated={...otherPose,pitch:80,yaw:-20};
const rotatedLegacy=api.orbitPercentToLegacyPose({...rotated,...otherPct},otherCalibration);
equalPoint(api.legacyPoseToOrbitPercent({...rotated,...rotatedLegacy},otherCalibration),otherPct,'rotation slider retains grip position');


// Reauthor only out-of-range keyframe components (not the whole radial vector).
const unclampedGrip={x:-125,y:49,z:137};
const unclampedLegacy={...otherPose,...api.orbitPercentToLegacyPose({...otherPose,...unclampedGrip},gripCalibration)};
const clamped=api.clampAuthoredGripPose(unclampedLegacy,gripCalibration);
equalPoint(clamped.percent,{x:-100,y:49,z:100},'independent authored axis clamp');
equalPoint(api.legacyPoseToOrbitPercent(clamped.pose,gripCalibration),clamped.percent,'authored raw inverse reproduces clamped grip');
assert.deepEqual(plain(clamped.changedAxes),['x','z']);
assert.equal(clamped.pose.y,unclampedLegacy.y,'keep an already in-range raw channel bit-for-bit');
assert.equal(clamped.pose.pitch,unclampedLegacy.pitch);
assert.equal(api.clampAuthoredGripPose(clamped.pose,gripCalibration).pose,clamped.pose,'repeat authoring is idempotent');
const lightGrip=api.clampAuthoredGripPose(clamped.pose,gripCalibration,{y:-100});
equalPoint(api.legacyPoseToOrbitPercent(lightGrip.pose,gripCalibration),{x:-100,y:-100,z:100},'Light weapon grip Y exact lower bound');
assert.equal(api.clampAuthoredGripPose({...otherPose,headRelative:true},gripCalibration),null,'no shoulder-origin rewrite of a mouth pose');
assert.equal(api.clampAuthoredGripPose(otherPose,calibration),null,'refuse holder-origin calibration');
assert.equal(api.clampAuthoredGripPose(otherPose,gripCalibration,{y:NaN}),null,'reject non-finite explicit authoring target');


const boundedLight=api.migrateLegacyAnimation({ ...originalAnimation,actionId:'light_idle',
  poses:{neutral:unclampedLegacy,windup:unclampedLegacy,strike:unclampedLegacy},returnNeutral:unclampedLegacy
},gripCalibration,{reauthorBounds:true});
assert.ok(boundedLight);
for(const pose of [...Object.values(boundedLight.poses),boundedLight.returnNeutral]) {
  equalPoint(pose,{x:-100,y:-100,z:100},'bounded normalized Light export');
}
const boundedOther=api.migrateLegacyAnimation({...originalAnimation,
  poses:{neutral:unclampedLegacy,windup:unclampedLegacy,strike:unclampedLegacy}
},gripCalibration,{reauthorBounds:true});
equalPoint(boundedOther.poses.strike,{x:-100,y:49,z:100},'normal bounded export preserves in-range Y');


const beforeSlider={...clamped.pose,bodyYaw:42,flailLengthScale:.6,shoulderRested:true};
const sliderY=api.editGripPercentChannel(beforeSlider,gripCalibration,'y',-100);
equalPoint(api.legacyPoseToOrbitPercent(sliderY,gripCalibration),{x:-100,y:-100,z:100},'stance XYZ slider uses actual grip coordinate');
assert.equal(sliderY.x,beforeSlider.x,'unchanged X stored exactly');
assert.equal(sliderY.z,beforeSlider.z,'unchanged Z stored exactly');
assert.equal(sliderY.bodyYaw,42);
assert.equal(sliderY.flailLengthScale,.6);
assert.equal(sliderY.shoulderRested,true);
const sliderRotated=api.editGripPercentChannel(sliderY,gripCalibration,'roll',147);
equalPoint(api.legacyPoseToOrbitPercent(sliderRotated,gripCalibration),{x:-100,y:-100,z:100},'stance rotation keeps grip fixed');
assert.equal(sliderRotated.roll,147);
const sliderClamped=api.editGripPercentChannel(sliderRotated,gripCalibration,'x',250);
equalPoint(api.legacyPoseToOrbitPercent(sliderClamped,gripCalibration),{x:100,y:-100,z:100},'slider caps requested axis');
assert.equal(api.editGripPercentChannel(sliderRotated,null,'y',-100),null,'unready rig cannot accept percent edits');
assert.equal(api.editGripPercentChannel(sliderRotated,calibration,'y',-100),null,'wrong origin rejected');


{
// Run the live shared sampler with distinct material grips and rig proportions.
vm.runInContext(fs.readFileSync('docs/js/combat/shared-attack-pose.js','utf8'), sandbox);
const targetGrip={x:-.13,y:.08,z:.21};
sandbox.window.HobunjiHandToolGrips={
  primaryGripHolderPointForTool:(key,context,identity)=>identity.speciesId==='mao-ao'?primaryGrip:targetGrip,
  offhandPrimaryGripForTool:()=>({position:primaryGrip}), toolKeyFor:key=>key,
};
assert.equal(api.setCanonicalGripFrame({...legacyAnchor,cy:.45,modelHeight:.9,armLength:.5,poseOrbitScale:1}),true);
assert.equal(api.canonicalGripReady,true);
const liveCal=api.canonicalGripCalibrationFor('fixture');
equalPoint(api.canonicalPercentForPose(otherPose,'fixture'),api.legacyPoseToOrbitPercent(otherPose,liveCal),'canonical projection');
const explicit={...otherPose,gripPercent:{x:25,y:-100,z:60}};
for(const target of [maoOptions,shoulderOpts,anotherRig]){
  const opts={...target,gripPose:explicit,gripToolKey:'fixture',gripScale:1.4};
  const holder={x:0,y:0,z:0};
  const placementCache={};
  assert.equal(api.projectGripPose(holder,opts,placementCache),true);
  const material=api.rotatedGripForPose(target.speciesId==='mao-ao'?primaryGrip:targetGrip,explicit,1.4);
  const yaw=target.yawRad||0,c=Math.cos(yaw),n=Math.sin(yaw);
  const offset={x:material.x*c+material.z*n,y:material.y,z:-material.x*n+material.z*c};
  const actual={x:holder.x+offset.x,y:holder.y+offset.y,z:holder.z+offset.z};
  equalPoint(actual,placementCache.gripReach.resolved,'weapon and corrected material grip remain together');
  equalPoint(api.canonicalPercentForPose(explicit,'fixture'),explicit.gripPercent,'reach correction never rewrites authored coordinates');
  assert.ok(placementCache.gripReach.resolvedLength<=placementCache.gripReach.armLength+1e-9);
  assert.ok(placementCache.gripReach.clamped,'diagonal extreme must exceed one arm’s reach');
  const anchor=sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[target.speciesId+'::'+target.gender].anchors.rightHandShoulder.position;
  const rigScale=sandbox.window.HobunjiCharacterRigScale.scaleFor(target.speciesId,target.gender);
  const rx=target.rigScaleX??rigScale.x,ry=target.rigScaleY??rigScale.y;
  const shoulder={x:target.cx+(anchor.x*c+anchor.z*n)*rx,y:target.floorY+anchor.y*ry,z:target.cz+(-anchor.x*n+anchor.z*c)*rx};
  const shift=target.orbitOffset||{x:0,y:0,z:0};
  shoulder.x+=(shift.x*c+shift.z*n);shoulder.y+=shift.y;shoulder.z+=(-shift.x*n+shift.z*c);
  const dx=actual.x-shoulder.x,dy=actual.y-shoulder.y,dz=actual.z-shoulder.z;
  near(Math.hypot((dx*c-dz*n)/rx,dy/ry,(dx*n+dz*c)/rx),target.armLength,'actual grip is within the owner’s unscaled arm sphere');
}
// A reachable pose must not be pulled inward, and each independent grip uses its own side.
for (const offhand of [false,true]) {
  const side=offhand?'left':'right', anchor=mao.anchors[side+'HandShoulder'].position;
  const reachable=api.pointToOrbitPercent(anchor,maoOptions);
  const pose={...otherPose,gripPercent:reachable};
  const holder={},cache={};
  assert.ok(api.projectGripPose(holder,{...maoOptions,gripPose:pose,gripToolKey:'fixture',gripOffhand:offhand},cache));
  assert.equal(cache.gripReach.side,side);
  assert.equal(cache.gripReach.clamped,false);
  equalPoint(cache.gripReach.resolved,anchor,'reachable material grip remains unchanged');
}
// Small nonuniform body with unequal authored left/right reaches. An axis-
// bounded corner must not exceed either actual arm, even after facing changes.
const small=anchors({x:.22,y:.38,z:0},{x:-.24,y:.39,z:0});
sandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['nuhongan::male']=small;
const oldArmMath=sandbox.window.HOBUNJI_ATTACHMENT_RIG_MATH.characterArmLength;
sandbox.window.HOBUNJI_ATTACHMENT_RIG_MATH.characterArmLength=(profile,h,y,side)=>profile===small?(side==='left'?.17:side==='right'?.23:.2):oldArmMath(profile,h,y,side);
for(const yawRad of [0,1.6,-2.2]) for(const offhand of [false,true]) {
  const opts={...maoOptions,speciesId:'nuhongan',rigScaleX:.612,rigScaleY:.57375,armLength:.2,yawRad,
    gripToolKey:'fixture',gripOffhand:offhand,gripPose:{...explicit,gripPercent:{x:100,y:-100,z:100}}};
  const holder={},cache={};
  assert.ok(api.projectGripPose(holder,opts,cache));
  const d=cache.gripReach, side=offhand?'left':'right', a=small.anchors[side+'HandShoulder'].position;
  const c=Math.cos(yawRad),n=Math.sin(yawRad),dx=d.resolved.x-(a.x*c+a.z*n)*opts.rigScaleX,
    dz=d.resolved.z-(-a.x*n+a.z*c)*opts.rigScaleX,dy=d.resolved.y-a.y*opts.rigScaleY;
  const measured=Math.hypot((dx*c-dz*n)/opts.rigScaleX,dy/opts.rigScaleY,(dx*n+dz*c)/opts.rigScaleX);
  near(measured,offhand?.17:.23,'small asymmetric rig stays within the correct side reach');
  assert.equal(d.clamped,true);
}
sandbox.window.HOBUNJI_ATTACHMENT_RIG_MATH.characterArmLength=oldArmMath;

// A built instance's own shoulder coordinates and side lengths supersede adult profiles.
const instance={userData:{instanceHandShoulders:{right:{x:.18,y:.22,z:.04},left:{x:-.14,y:.24,z:-.06}},armLengthBySide:{right:.11,left:.13}}};
const secondInstance={userData:{instanceHandShoulders:{right:{x:.28,y:.32,z:.09},left:{x:-.14,y:.24,z:-.06}},armLengthBySide:{right:.07,left:.13}}};
const sharedCache={};
const instanceOptions={...maoOptions,speciesId:'nuhongan',armLength:.2,rigScaleX:.612,rigScaleY:.57375,gripToolKey:'fixture',gripPose:{...explicit,gripPercent:{x:100,y:100,z:100}}};
for(const actor of [instance,secondInstance,instance]) {
  const opts={...instanceOptions,gripAvatar:actor};
  assert.ok(api.projectGripPose({},opts,sharedCache));
  const d=sharedCache.gripReach,a=actor.userData.instanceHandShoulders.right;
  near(d.armLength,actor.userData.armLengthBySide.right,'instance side length is authoritative');
  near(Math.hypot(d.resolved.x/opts.rigScaleX-a.x,d.resolved.y/opts.rigScaleY-a.y,d.resolved.z/opts.rigScaleX-a.z),d.armLength,'instance shoulder, including changed cached owner, is authoritative');
}
assert.equal(api.projectGripPose({},{...instanceOptions,gripPose:null},sharedCache),false);
assert.equal(sharedCache.gripPercentActive,false,'a failed direct projection cannot publish the previous grip');

// The editor may use a different rotated space from the anatomical parent.
class ReachVector {
  constructor(x=0,y=0,z=0){this.isVector3=true;this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  clone(){return new ReachVector(this.x,this.y,this.z);}
  copy(v){return this.set(v.x,v.y,v.z);}
}
const gripSpace={localToWorld:p=>p.set(p.z+3,p.y+2,-p.x+1),worldToLocal:p=>p.set(1-p.z,p.y-2,p.x-3)};
let invalidParent=false; // Simulate a temporarily singular preview transform during rebuild.
const liveParent={localToWorld:p=>p.set(p.x*.612+3,p.y*.57375+2,p.z*.612+1),
  worldToLocal:p=>invalidParent?p.set(NaN,NaN,NaN):p.set((p.x-3)/.612,(p.y-2)/.57375,(p.z-1)/.612)};
const liveRig={parent:liveParent,shoulderPositionLocal:(side,out)=>out.set(side==='left'?-.18:.19,.39,side==='left'?-.21:.23),armLengthForSide:side=>side==='left'?.17:.23};
for(const offhand of [false,true]) {
  const point=new ReachVector(), cache={}, side=offhand?'left':'right';
  const opts={...instanceOptions,gripRig:liveRig,gripSpace,gripOffhand:offhand};
  assert.ok(api.projectGripPose(point,opts,cache));
  const d=cache.gripReach,p=liveParent.worldToLocal(gripSpace.localToWorld(new ReachVector().copy(d.resolved))),a=liveRig.shoulderPositionLocal(side,new ReachVector());
  near(Math.hypot(p.x-a.x,p.y-a.y,p.z-a.z),liveRig.armLengthForSide(side),'live rotated frame obeys owning arm');
  assert.equal(d.source,'live-hand-rig');
  assert.ok(api.gripReachDebugFor(point)?.primary);
  api.clearGripProjection(point);
  assert.equal(api.gripReachDebugFor(point),null,'head-relative bypass invalidates the old holder frame');
}
invalidParent=true;
const badCache={};
assert.ok(api.projectGripPose(new ReachVector(),{...instanceOptions,gripRig:liveRig,gripSpace},badCache));
assert.equal(badCache.gripReach.source,'attachment-profile','singular live transform uses finite profile fallback');
const endpoints={neutral:{...otherPose},windup:{...otherPose,x:9,y:-9},strike:{...otherPose,z:9},returnNeutral:{...otherPose,y:.2}};
const opts={toolKey:'fixture'};
const compiled=api.compileGripKeyframes(endpoints,endpoints.neutral,opts);
assert.ok(compiled);
assert.equal(compiled.windup.percent.x,100);
assert.equal(compiled.windup.percent.y,-100);
assert.equal(compiled.strike.percent.z,100);
const sample={},cache={};
for(const [t,phase] of [[0,'neutral'],[.2,'windup'],[.5,'strike'],[1,'returnNeutral']]){
  api.sampleGripKeyframes(sample,endpoints,endpoints.neutral,t,.2,.5,.6,'attack',opts,cache);
  equalPoint(sample.gripPercent,compiled[phase].percent,'compiled phase '+phase);
}
// With opposite power and side, authored material coordinates must follow the same timeline.
const normalized={neutral:explicit,windup:{...explicit,gripPercent:{x:85,y:0,z:-50}},strike:explicit};
const mirrored=api.compileGripKeyframes(normalized,null,{...opts,sign:-1,power:.5});
equalPoint(mirrored.windup.percent,{x:-55,y:-50,z:5},'normalized mirror and power');
const light=JSON.parse(fs.readFileSync('docs/config/combat/weapon-idle-stances.json')).stances.lightWeapon;
assert.equal(api.canonicalPercentForPose(light,'fixture').y,-100);
const customized=api.editGripPercentChannel(light,liveCal,'y',-57);
assert.equal(api.canonicalPercentForPose(customized,'fixture').y,-57);
const mainPosition={isVector3:true}; // One holder and its separately projected counterpart.
const projection={...anotherRig,gripPose:explicit,gripToolKey:'fixture'};
assert.ok(api.projectGripPose(mainPosition,projection));
const opposite={},expected={};
assert.ok(api.projectCounterpart(opposite,mainPosition,explicit));
assert.ok(api.projectGripPose(expected,{...projection,gripOffhand:true}));
equalPoint(opposite,expected,'offhand uses the measured frame and its own grip');
assert.equal(api.projectGripPose(mainPosition,{...projection,gripPose:null}),false);
assert.equal(api.projectCounterpart(opposite,mainPosition,explicit),false,'reject stale holder frame');
const oldCompiled=cache.compiled;
endpoints.windup.x=0;
api.sampleGripKeyframes(sample,endpoints,endpoints.neutral,.2,.2,.5,.6,'attack',opts,cache);
assert.notEqual(cache.compiled,oldCompiled,'mutated held pose invalidates compiled endpoints');
endpoints.strike.headRelative=true;
assert.equal(api.sampleGripKeyframes(sample,endpoints,endpoints.neutral,.2,.2,.5,.6,'attack',opts,cache),null);
assert.equal(api.sampleGripKeyframes(sample,endpoints,endpoints.neutral,.2,.2,.5,.6,'attack',opts,cache),null);
assert.equal(api.sampleGripKeyframes(sample,null,null,0,.2,.5,.6,'attack',opts,cache),null);
assert.equal(sample.gripPercent,undefined,'reused actor sample cannot inherit previous normalized coordinates');
}

console.log('species pose orbit axes and live grip percentage migration ok');
