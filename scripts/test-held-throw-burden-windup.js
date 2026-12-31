// Held throw windup for carried Burdens: holding Action 1 must lift the
// burden back in the shared throw windup even though pickup stowed held
// equipment (heldMode 'none') and activeTool is whatever was last out.
// Executes the real game.js pose-owner functions (extracted verbatim) and
// the real RangedWeapons.triggerPlayerVisual gate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const gameCode = fs.readFileSync(path.join(root, 'docs/game.js'), 'utf8');
const rangedCode = fs.readFileSync(path.join(root, 'docs/js/combat/ranged-weapons.js'), 'utf8');

// Extract a top-level-ish function by brace matching from its declaration.
function extract(code, signature) {
  const start = code.indexOf(signature);
  assert(start >= 0, 'found ' + signature);
  let depth = 0, i = code.indexOf('{', start + signature.length); // Skip default-parameter braces in the signature.
  const bodyStart = i;
  for (; i < code.length; i++) {
    if (code[i] === '{') depth++;
    else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1);
  }
  throw new Error('unbalanced ' + signature + ' from ' + bodyStart);
}

const anim = {
  durationS: 1.04, windupFrac: 0.49, strikeFrac: 0.57, holdFrac: 0.82,
  poses: {
    neutral: { x: -0.04, y: 0.29, z: -0.1, pitch: 47, yaw: 107, bodyYaw: -55, roll: 88 },
    windup: { x: 0.41, y: 0.37, z: 0.42, pitch: -180, yaw: 139, bodyYaw: -152, roll: -92 },
    strike: { x: -0.57, y: 0.33, z: 0.17, pitch: -25, yaw: -65, bodyYaw: 63, roll: -88 },
  },
};

function makePoseOwner(activeTool) {
  const applied = []; // Progress values sampled onto the burden socket.
  const ctx = {
    console, performance,
    activeTool, heldMode: 'none', // Carry state: gear stowed at pickup.
    toolSwingT: 0, toolSwingDur: 0, toolSwingStartedAtMs: 0,
    combatSwingAnim: null, combatSwingPose: null, combatSwingSign: 1,
    combatSwingPower: 1, combatSwingAlignToReticle: false,
    combatSwingAimTargetOverride: null, combatSwingToolEndFlip: false,
    combatSwingWindupFrac: 0.16, combatSwingStrikeFrac: 0.28,
    combatSwingHoldS: 0, combatSwingHeld: false,
    combatSwingWindupSlowdown: 0, combatSwingWindupPoseProgress: 0,
    combatSwingWindupDriver: null, combatSwingSequence: 'attack',
    combatSwingSequenceHoldFrac: null,
    combatSwingBurdenCarry: false, combatSwingBurdenAnimation: null,
    fishingThrowSpinVisual: null,
    toolHolder: { visible: true, userData: {} },
    heldItemHolder: { visible: true },
    toolMeshMap: {}, // Pre-fix tool branch early-returns here; the burden branch must preempt it.
    _heldDrinkPhase: null,
    heldItemHolderUpdates: 0,
    updateHeldItemHolder() { this.heldItemHolderUpdates++; },
    _toolPoseCentroidDebug: {},
    applyHeldDrinkPose(animation, progress) { applied.push({ animation, progress }); },
  };
  ctx.window = {
    FormatUtils: { clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)) },
    Combat: { windupPoseProgress: t => t },
    ProceduralHandGripRuntime: { clear() {} },
  };
  vm.createContext(ctx);
  for (const sig of [
    'function triggerPoseDrivenToolVisual(requiredTool, durationS, opts = {})',
    'function triggerRangedWeaponVisual(durationS, opts = {})',
    'function getWeaponSwingWindupPoseProgress()',
    'function partialCombatPoseAtCharge(pose, poseProgress)',
    'function releaseWeaponSwingHold(options = {})',
    'function cancelWeaponSwingHold()',
    'function advanceCombatSwingClock(swingDt)',
    'function updateToolMesh(dt)',
  ]) vm.runInContext(extract(gameCode, sig), ctx, { filename: sig });
  return { ctx, applied };
}

for (const tool of ['weapon', 'adventuring', 'ranged', 'shovel']) {
  const { ctx, applied } = makePoseOwner(tool);
  // Without burdenCarry the ranged visual still refuses when ranged is not out.
  if (tool !== 'ranged') {
    assert.equal(ctx.triggerRangedWeaponVisual(1.04, { held: true, pose: anim.poses }), false,
      `ordinary ranged visual refuses with ${tool} out`);
  }
  // Burden carry entry starts regardless of the last selected tool.
  assert.equal(ctx.triggerRangedWeaponVisual(anim.durationS, {
    sequence: 'attack', pose: anim.poses, held: true, alignToReticle: true,
    burdenCarry: true, animation: anim,
    windupFrac: anim.windupFrac, strikeFrac: anim.strikeFrac, holdFrac: anim.holdFrac,
  }), true, `burden throw visual starts with ${tool} last out`);
  assert.equal(ctx.combatSwingHeld, true);
  // Holding: frames advance the windup and sample the socket pose; the tool
  // holder and held plane stay hidden.
  for (let i = 0; i < 40; i++) ctx.updateToolMesh(1 / 60);
  assert(applied.length >= 40, 'burden socket sampled every held frame');
  assert(applied[applied.length - 1].progress > 0.4,
    `windup progress advances while held with ${tool} out (got ${applied[applied.length - 1].progress})`);
  assert.equal(ctx.getWeaponSwingWindupPoseProgress(), 1, 'windup reaches its held endpoint');
  assert.equal(ctx.toolHolder.visible, false, 'no tool mesh resurrects during burden aim');
  assert.equal(ctx.heldItemHolder.visible, false, 'no held-item plane resurrects during burden aim');
  // Holding longer stays at the windup endpoint (does not strike early).
  const heldProgress = applied[applied.length - 1].progress;
  for (let i = 0; i < 60; i++) ctx.updateToolMesh(1 / 60);
  assert(Math.abs(applied[applied.length - 1].progress - heldProgress) < 1e-9,
    'held windup freezes at the endpoint until release');
  // Release plays through strike/recovery and clears the carry ownership.
  ctx.releaseWeaponSwingHold({ poseProgress: 1 });
  for (let i = 0; i < 90; i++) ctx.updateToolMesh(1 / 60);
  assert(applied[applied.length - 1].progress >= 0.99, 'release plays the strike through');
  assert.equal(ctx.combatSwingBurdenCarry, false, 'burden carry ownership clears after the throw');
}

// Early release (tap) partial-scales the burden animation instead of snapping
// to the full windup pose.
{
  const { ctx, applied } = makePoseOwner('weapon');
  ctx.triggerRangedWeaponVisual(anim.durationS, {
    pose: anim.poses, held: true, burdenCarry: true, animation: anim,
    windupFrac: anim.windupFrac, strikeFrac: anim.strikeFrac, holdFrac: anim.holdFrac,
  });
  for (let i = 0; i < 6; i++) ctx.updateToolMesh(1 / 60);
  const partial = ctx.getWeaponSwingWindupPoseProgress();
  assert(partial > 0 && partial < 1, 'tap is mid-windup at release');
  ctx.releaseWeaponSwingHold({ poseProgress: partial });
  ctx.updateToolMesh(1 / 60);
  const sampled = applied[applied.length - 1].animation;
  assert(Math.abs(sampled.poses.windup.y - (anim.poses.neutral.y +
    (anim.poses.windup.y - anim.poses.neutral.y) * partial)) < 1e-9,
    'released burden pose starts from the partial windup on screen');
}

// Cancel abandons the windup and clears ownership; no strike samples follow.
{
  const { ctx, applied } = makePoseOwner('adventuring');
  ctx.triggerRangedWeaponVisual(anim.durationS, {
    pose: anim.poses, held: true, burdenCarry: true, animation: anim,
    windupFrac: anim.windupFrac, strikeFrac: anim.strikeFrac, holdFrac: anim.holdFrac,
  });
  for (let i = 0; i < 10; i++) ctx.updateToolMesh(1 / 60);
  ctx.cancelWeaponSwingHold();
  const count = applied.length;
  for (let i = 0; i < 10; i++) ctx.updateToolMesh(1 / 60);
  assert.equal(applied.length, count, 'cancel stops burden pose sampling');
  assert.equal(ctx.combatSwingBurdenCarry, false);
}

// M1: equipment selection mid-aim flips heldMode to 'tool'/'item' while the
// burden stays in the throw. The burden pose must keep advancing/sampling and
// clear ownership at natural end in both modes (pre-fix: 'item' froze the
// clock before it, and the tool branch's natural end leaked the carry flags).
for (const mode of ['tool', 'item']) {
  const { ctx, applied } = makePoseOwner('weapon');
  ctx.triggerRangedWeaponVisual(anim.durationS, {
    pose: anim.poses, held: true, burdenCarry: true, animation: anim,
    windupFrac: anim.windupFrac, strikeFrac: anim.strikeFrac, holdFrac: anim.holdFrac,
  });
  for (let i = 0; i < 10; i++) ctx.updateToolMesh(1 / 60);
  ctx.heldMode = mode; // Arch/second-pointer selection during the hold.
  if (mode === 'tool') ctx.activeTool = 'shovel';
  const before = applied.length;
  for (let i = 0; i < 40; i++) ctx.updateToolMesh(1 / 60);
  assert(applied.length > before, `burden socket keeps sampling after mid-aim selection to ${mode}`);
  assert.equal(ctx.getWeaponSwingWindupPoseProgress(), 1,
    `windup still reaches its held endpoint in ${mode} mode`);
  assert.equal(ctx.toolHolder.visible, false, `no tool plane resurrects over the burden in ${mode} mode`);
  assert.equal(ctx.heldItemHolder.visible, false, `no held plane resurrects over the burden in ${mode} mode`);
  assert.equal(ctx.heldItemHolderUpdates, 0, 'held-item holder update does not steal the burden socket');
  ctx.releaseWeaponSwingHold({ poseProgress: 1 });
  for (let i = 0; i < 90; i++) ctx.updateToolMesh(1 / 60);
  assert(applied[applied.length - 1].progress >= 0.99, `release strikes through in ${mode} mode`);
  assert.equal(ctx.combatSwingBurdenCarry, false, `carry ownership clears at natural end in ${mode} mode`);
  assert.equal(ctx.combatSwingBurdenAnimation, null, `burden animation clears at natural end in ${mode} mode`);
  assert.equal(ctx.combatSwingAnim, null, `no stale ranged anim poses the absorbed selection in ${mode} mode`);
}

// heldActionPoseAt writes into a caller scratch when given one (the per-frame
// applyHeldDrinkPose path allocates no pose object or channel closure).
{
  const ctx = { console };
  ctx.window = { FormatUtils: { clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)) } };
  ctx.fourPhaseLerp = (progress, wf, sf, hf, windupV, strikeV, neutralV = 0) =>
    progress <= wf ? neutralV + (windupV - neutralV) * (progress / wf) : strikeV;
  vm.createContext(ctx);
  vm.runInContext(extract(gameCode, 'function heldActionPoseAt(animation, progress, out = null)'), ctx);
  const scratch = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, bodyYaw: 0, headRelative: false };
  const pose = ctx.heldActionPoseAt(anim, anim.windupFrac, scratch);
  assert.equal(pose, scratch, 'pose sampling reuses the caller scratch');
  assert(Math.abs(pose.y - anim.poses.windup.y) < 1e-9, 'scratch pose reaches the authored windup');
  assert.notEqual(ctx.heldActionPoseAt(anim, 0), scratch,
    'callers without a scratch still get their own pose object');
}

// RangedWeapons.triggerPlayerVisual propagates refusal and does not begin a
// held grip for a refused pose; burdenCarry options pass through untouched.
{
  let gripBegun = 0, seenOptions = null, refuse = true;
  const ctx = {
    console,
    deps: { triggerRangedWeaponVisual(durationS, options) { seenOptions = options; return !refuse; } },
  };
  ctx.window = { ProceduralHandGripRuntime: { beginHeld() { gripBegun++; }, beginTemporary() { gripBegun++; } } };
  vm.createContext(ctx);
  vm.runInContext(extract(rangedCode, 'function triggerPlayerVisual(durationS, options = {})'), ctx);
  assert.equal(ctx.triggerPlayerVisual(1.04, { held: true, burdenCarry: true }), false);
  assert.equal(gripBegun, 0, 'refused visual leaves no held grip');
  ctx.deps.triggerRangedWeaponVisual = () => undefined; // Absent/ambiguous start is not a shared pose.
  assert.equal(ctx.triggerPlayerVisual(1.04, { held: true, burdenCarry: true }), false,
    'undefined visual result is reported honestly as not started');
  assert.equal(gripBegun, 0, 'undefined visual result leaves no held grip');
  ctx.deps.triggerRangedWeaponVisual = (durationS, options) => { seenOptions = options; return true; };
  assert.equal(ctx.triggerPlayerVisual(1.04, { held: true, burdenCarry: true, animation: anim }), true);
  assert.equal(gripBegun, 1);
  assert.equal(seenOptions.burdenCarry, true, 'burdenCarry reaches the pose owner');
  assert.equal(seenOptions.animation, anim);
}

// Shattercasks wiring (burdenCarry request, honest sharedPose, socket lift,
// fallback timing) is covered behaviorally in test-shattercasks.js. The one
// wiring fact that needs a full game boot to execute stays a source check:
assert(gameCode.includes('heldItemHolder, getHeldItemHandTarget'),
  'carry deps expose the throw socket holder directly');

console.log('held-throw burden windup ok');
