'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('docs/js/procedural-hand-scale-free-world.js', 'utf8');

const hands = { attach() { return null; } };
const windowObject = {
  ProceduralHandAttachments: hands,
  location: { pathname: '/game/' },
  setInterval,
  clearInterval,
};
windowObject.window = windowObject;
const context = vm.createContext(windowObject);
vm.runInContext(source, context, { filename: 'procedural-hand-scale-free-world.js' });

const space = context.HobunjiCharacterPortraitAnchorSpace;
assert(space, 'shared portrait-anchor coordinate space must install');
assert.strictEqual(space.coordinateSpace, 'character-portrait-pre-deadzone');

const left = { x: 0.19067248465844266, y: 0.6947557240731601, z: 0 };
const profile = {
  anatomy: { portraitScale: 1, portraitVerticalPlacementRatio: 0.95 },
  anchors: {
    posterior: { position: { x: 0, y: 0, z: 0 } },
    shoulderPerch: { position: { x: -0.2006533796199832, y: 0.6234902368619534, z: 0 } },
    leftHandShoulder: { position: { ...left } },
    rightHandShoulder: { position: { x: -0.28087406205430004, y: 0.6455541403639915, z: 0 } },
  },
  posteriorRule: {},
};

const adult = { modelWidth: 0.9, modelHeight: 0.9, currentScale: 1, adultScale: 1, placementRatio: 0.95 };
space.ensureStoredBinding(profile, 'leftHandShoulder', adult);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(space.resolveAnchor(profile, 'leftHandShoulder', adult))),
  left,
  'initial portrait binding must preserve the point at the anatomy state it was authored against',
);

const childActor = { modelWidth: 0.45, modelHeight: 0.45, currentScale: 0.5, adultScale: 1, placementRatio: 0.95 };
const childLeft = space.resolveAnchor(profile, 'leftHandShoulder', childActor);
assert.strictEqual(childLeft.x, left.x * 0.5);
assert.strictEqual(childLeft.y, left.y * 0.5);
assert.strictEqual(profile.anchors.leftHandShoulder.position.x, left.x, 'child preview must not rewrite adult profile X');
assert.strictEqual(profile.anchors.leftHandShoulder.position.y, left.y, 'child preview must not rewrite adult profile Y');

const largeAdult = { modelWidth: 1.08, modelHeight: 1.08, currentScale: 1.2, adultScale: 1.2, placementRatio: 0.95 };
const largeLeft = space.resolveAnchor(profile, 'leftHandShoulder', largeAdult);
assert(Math.abs(largeLeft.x - left.x * 1.2) < 1e-12);
assert(Math.abs(largeLeft.y - left.y * 1.2) < 1e-12);

const shiftedChild = { ...childActor, placementRatio: 1.05 };
const shiftedLeft = space.resolveAnchor(profile, 'leftHandShoulder', shiftedChild);
assert(Math.abs(shiftedLeft.x - childLeft.x) < 1e-12);
assert(Math.abs(shiftedLeft.y - (childLeft.y + childActor.modelHeight * 0.10)) < 1e-12);

const dragged = { x: shiftedLeft.x + 0.031, y: shiftedLeft.y - 0.047, z: 0.012 };
space.captureBindingFromDisplayed(profile, 'leftHandShoulder', dragged, shiftedChild);
const roundTrip = space.resolveAnchor(profile, 'leftHandShoulder', shiftedChild);
for (const axis of ['x', 'y', 'z']) assert(Math.abs(roundTrip[axis] - dragged[axis]) < 1e-12, `gizmo inverse must round-trip ${axis}`);

space.bindPosteriorFromDisplayed(profile, { x: 0, y: 0.1679, z: 0 }, adult);
const posteriorAdult = space.resolveAnchor(profile, 'posterior', adult);
assert(Math.abs(posteriorAdult.y - 0.1679) < 1e-12, 'posterior migration must be visually lossless');
const shiftedAdult = { ...adult, placementRatio: 1.05 };
const posteriorShifted = space.resolveAnchor(profile, 'posterior', shiftedAdult);
assert(Math.abs(posteriorShifted.y - (0.1679 + adult.modelHeight * 0.10)) < 1e-12, 'posterior must follow portrait Y after migration');
const posteriorChild = space.resolveAnchor(profile, 'posterior', childActor);
assert(Math.abs(posteriorChild.y - 0.1679 * 0.5) < 1e-12, 'child scale must derive from the same adult portrait binding');

assert.match(source, /portraitBindingPreservingNormalizer/, 'Animation Author imports must preserve portraitBinding');
assert.match(source, /portraitBoundHandleAnimationTransformChanged/, 'rig gizmo writes must use the inverse portrait transform');
assert.match(source, /dataset\?\.animationAuthorMode === 'rig'/,
  'portrait-binding inverse must never intercept ordinary multi\/single animation transforms');
assert.match(source, /const liveResolvedPosterior = profile\.resolvedPosteriorPosition;[\s\S]*const hasLiveResolvedPosterior = Number\.isFinite\(Number\(liveResolvedPosterior\?\.y\)\);[\s\S]*if \(!hasLiveResolvedPosterior\) \{/,
  'hand solves must preserve the live posterior published by the rigger and only derive a binding when no live value exists');
assert.match(source, /posterior: Number\.isFinite\(Number\(liveResolvedPosterior\?\.y\)\)[\s\S]*positionOf\(liveResolvedPosterior\)/,
  'hand debug output must report the same live posterior that placement consumes');
assert.match(source, /applyCharacterPortraitPlacementV1530/, 'portrait Y edits must resync attachment anchors immediately');
assert.match(source, /transformOrder: 'portrait binding -> body\/child scale \+ portrait Y -> deadzone\/facing rotation -> world'/,
  'export metadata must explicitly keep deadzone rotation after portrait-bound attachment placement');

console.log('Portrait-bound character anchor transform guards passed');

// Debug/anchor resolution before actor construction must not turn derived zero placeholders into physical hips at floor level.
const runtime = { ProceduralHandAttachments:{attach(){return null;}},location:{pathname:'/game/'},setInterval(){return 1;},clearInterval(){} }; // Isolate a fresh game boot from the earlier authoring fixture.
runtime.window=runtime;
vm.createContext(runtime);
vm.runInContext(fs.readFileSync('docs/config/attachment-rig-profiles.js','utf8'),runtime);
vm.runInContext(source,runtime);
for(const species of ['tletingan','mao-ao','engh-sho','mashtzarr','mammakhbuur']) {
  const rigProfile = runtime.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[species+'::male']; // Same authored definitions used by the office cast and inherited surveyor rig.
  const anatomy = rigProfile.anatomy, metrics = {modelHeight:.9*anatomy.portraitScale,currentScale:anatomy.portraitScale,adultScale:anatomy.portraitScale,placementRatio:anatomy.portraitVerticalPlacementRatio};
  const expected = runtime.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY(rigProfile.posteriorRule,metrics.modelHeight,metrics.modelHeight/2);
  rigProfile.anchors.posterior.portraitBinding = {version:1,referencePortraitScale:anatomy.portraitScale,referencePlacementRatio:anatomy.portraitVerticalPlacementRatio,referenceModelHeight:metrics.modelHeight,referencePosition:{x:0,y:0,z:0}}; // Replay a previously poisoned binding, including older saves/debug inspections.
  const resolved = runtime.HobunjiCharacterPortraitAnchorSpace.resolveAnchor(rigProfile,'posterior',metrics);
  assert(Math.abs(resolved.y-expected)<1e-9,species+' resolves its derived posterior instead of binding the zero placeholder');
  runtime.HobunjiCharacterPortraitAnchorSpace.mirrorPosteriorBindingToRule(rigProfile);
  assert(Math.abs(runtime.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY(rigProfile.posteriorRule,metrics.modelHeight,metrics.modelHeight/2)-expected)<1e-9,species+' hand debug cannot alter subsequent seating anatomy');
}

assert.strictEqual(runtime.HOBUNJI_TRANSFORM_SPECIES_ALIASES.mammakhbuur,'mashtzarr','surveyor inherits the full Mashtzarr rig calibration');
console.log('Office species posterior migration and stale zero-binding recovery passed');

// Children have independent width and height. The waistband spans fixed portrait columns, so it is drawn at
// modelWidth; arm-target to arm-target must shrink with it, keeping every growth stage at the adult ratio.
{
  const anchorSpace = runtime.HobunjiCharacterPortraitAnchorSpace;
  const rigProfile = runtime.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mao-ao::female'];
  const anatomy = rigProfile.anatomy, waistFraction = .3; // Any fixed fraction of the portrait stands in for the authored belt.
  const measure = (axes) => {
    const scale = anatomy.portraitScale * (axes?.height ?? 1);
    const metrics = anchorSpace.metricsForAvatarRoot({ userData: {
      portraitModelWidth: .9 * anatomy.portraitScale * (axes?.width ?? 1), portraitModelHeight: .9 * scale,
      portraitScaleMultiplier: scale, portraitVerticalPlacementRatio: anatomy.portraitVerticalPlacementRatio, childBodyAxes: axes,
    } }, rigProfile);
    const left = anchorSpace.resolveAnchor(rigProfile, 'leftHandShoulder', metrics), right = anchorSpace.resolveAnchor(rigProfile, 'rightHandShoulder', metrics);
    return { metrics, left, right, ratio: waistFraction * metrics.modelWidth / Math.abs(left.x - right.x) };
  };
  const adultFit = measure(null);
  for (const [stage, axes] of Object.entries({ baby: { width: .79, height: .28 }, toddler: { width: .79, height: .48 }, child: { width: .5, height: .5 }, narrow: { width: .3, height: .6 } })) {
    const fit = measure(axes);
    assert(Math.abs(fit.ratio - adultFit.ratio) < 1e-9, `${stage} keeps the adult waistband to arm-target ratio`);
    assert(Math.abs(fit.left.y - adultFit.left.y * axes.height) < 1e-9, `${stage} arm-target height still follows body height`);
    const unscaled = anchorSpace.adultMetrics(fit.metrics);
    assert(Math.abs(unscaled.modelWidth - adultFit.metrics.modelWidth) < 1e-9, `${stage} adult metrics recover the adult width`);
    const copy = JSON.parse(JSON.stringify(rigProfile)), moved = { x: fit.left.x + .02, y: fit.left.y - .01, z: .005 };
    anchorSpace.captureBindingFromDisplayed(copy, 'leftHandShoulder', moved, fit.metrics);
    const back = anchorSpace.resolveAnchor(copy, 'leftHandShoulder', fit.metrics);
    for (const axis of ['x', 'y', 'z']) assert(Math.abs(back[axis] - moved[axis]) < 1e-9, `${stage} gizmo edit round-trips ${axis}`);
  }
}
console.log('Child waistband to arm-target ratio passed');

// The drawn shoulders sit in the head-scale falloff, so a child's bigger head also widens its arm targets. The pants
// multiply the waistband by childArmSpanFactor to follow them.
{
  const anchorSpace = runtime.HobunjiCharacterPortraitAnchorSpace;
  const WEIGHT = .6, neckX = .01; // Share of each shoulder skinned to the head-scale bone in this fixture.
  runtime.PNGPlaneAvatar = { compilePortraitNeckTurnSample(root, point, out) { out.fill(0); out[4] = point.x * WEIGHT; out[7] = WEIGHT; return true; } };
  const avatar = (axes, childHeadFactorX) => ({ userData: { childBodyAxes: axes, neckRig: { neckLocal: { x: neckX, y: 0 } }, portraitModelWidth: .9 * (axes?.width ?? 1), portraitModelHeight: .9 * (axes?.height ?? 1),
    portraitScaleMultiplier: axes?.height ?? 1, portraitVerticalPlacementRatio: .95, hobunjiCharacterRigHeadRuntime: { headScale: .9, bodyScaleX: 1.2, childHeadFactorX } } });
  const factor = root => anchorSpace.childArmSpanFactor(root, 'mao-ao', 'female');
  const expected = f => (1 + (.75 * f - 1) * WEIGHT) / (1 + (.75 - 1) * WEIGHT); // .75 = adult head / body width.
  assert.strictEqual(factor(avatar(null, 1)), 1, 'adults keep their authored waistband');
  assert.strictEqual(anchorSpace.childArmSpanSignature(avatar(null, 1)), 0, 'adults never trigger a refit');
  for (const [width, height, head] of [[.5, .5, .72], [.79, .28, .65], [.28, .12, .65]])
    assert(Math.abs(factor(avatar({ width, height }, head / width)) - expected(head / width)) < 1e-9, `waistband follows the arm span of a ${width}x${height} child`);
  const preview = avatar(null, 1);
  preview.userData.hobunjiPreviewChildHeadX = { adult: .75, child: .75 * 1.44 };
  assert(Math.abs(factor(preview) - expected(1.44)) < 1e-9, 'the age preview gets the same waistband as a gameplay child');
}
console.log('Child arm-span waistband factor passed');
