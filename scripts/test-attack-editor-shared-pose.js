#!/usr/bin/env node
'use strict';

// The attack-animation editor must play poses through the same SharedAttackPose timeline, rest poses and
// mirroring rule the game uses for the player and every enemy. Executes the editor's real poseAt /
// STYLE_NEUTRAL_POSE / flipPose against the real module.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
assert.match(html, /js\/combat\/shared-attack-pose\.js\?v=[A-Za-z0-9_-]+/, 'editor loads the shared module');

const slice = (from, to) => { const a = html.indexOf(from); const b = html.indexOf(to, a); assert.ok(a > 0 && b > a, `${from} block`); return html.slice(a, b); };
const sandbox = { window: {} };
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('docs/js/combat/shared-attack-pose.js', 'utf8'), sandbox);
const SAP = sandbox.window.SharedAttackPose;
const wholeFunction = name => { const a = html.indexOf(`function ${name}(`); const b = html.indexOf('\n}\n', a); assert.ok(a > 0 && b > a, `${name} source`); return html.slice(a, b + 2); };
vm.runInContext(`
const SharedAttackPose = window.SharedAttackPose;
const toolBaseSideX = () => -0.25, currentPoseCentroidY = 0.4, editorUnscaledToolBaseY = () => 0.4;
${slice('function defaultPose(', '\n') }
${slice('const STYLE_NEUTRAL_POSE', 'function neutralPoseFor')}
${wholeFunction('flipPose')}
${wholeFunction('sinkPctForPhase')}
var anim;
`, sandbox);
// Extract only the two pure timeline helpers, not the editor's unrelated Three.js ground-fit scratch objects.
vm.runInContext(wholeFunction('poseAt') + '\n' + wholeFunction('poseChannelsAt'), sandbox);
vm.runInContext('globalThis.__editor = { STYLE_NEUTRAL_POSE, poseAt, flipPose, setAnim(a) { anim = a; } };', sandbox);
const editor = sandbox.__editor;

// Rest poses are the game's (plus the editor-only drink preview), as independent copies.
for (const [style, pose] of Object.entries(SAP.STYLE_NEUTRAL_POSE)) {
  assert.deepEqual({ ...editor.STYLE_NEUTRAL_POSE[style] }, { ...pose }, `${style} rest pose matches the game`);
  assert.ok(!Object.isFrozen(editor.STYLE_NEUTRAL_POSE[style]) && editor.STYLE_NEUTRAL_POSE[style] !== pose, `${style} is an editable copy`);
}
assert.ok(editor.STYLE_NEUTRAL_POSE.drink, 'editor-only drink preview rest pose remains');

// Every phase of poseAt equals the game's sampled channels (degrees) for the same timeline.
const authored = {
  neutral: { x: 0.1, y: 0, z: 0.16, pitch: 0, yaw: 10, bodyYaw: 0, roll: 20, scale: 1, bodySink: 6 },
  windup: { x: 0.3, y: 0.1, z: 0.2, pitch: 30, yaw: 40, bodyYaw: -60, roll: 50, bodySink: 14 },
  strike: { x: -0.2, y: 0.2, z: 0.4, pitch: -30, yaw: -40, bodyYaw: 70, roll: -50, bodySink: 3 },
};
const out = SAP.createSample();
for (const sequence of ['attack', 'load', 'fire']) {
  editor.setAnim({ sequence, windupFrac: 0.2, strikeFrac: 0.4, holdFrac: 0.6, poses: authored });
  for (const t of [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1]) {
    const { pose, phase } = editor.poseAt(t);
    assert.ok(phase, 'phase label');
    SAP.samplePose(out, { neutral: authored.neutral, windup: authored.windup, strike: authored.strike }, SAP.STYLE_NEUTRAL_POSE.sweep, t, 0.2, 0.4, 0.6, 1, 1, sequence);
    const close = (a, b, key) => assert.ok(Math.abs(a - b) < 1e-9, `${sequence}@${t} ${key}: editor ${a} vs game ${b}`);
    close(pose.x, out.x, 'x'); close(pose.y, out.y, 'y'); close(pose.z, out.z, 'z');
    close(pose.pitch * Math.PI / 180, out.pitchRad, 'pitch'); close(pose.yaw * Math.PI / 180, out.yawRad, 'yaw');
    close(pose.roll * Math.PI / 180, out.rollRad, 'roll'); close(pose.bodyYaw * Math.PI / 180, out.bodyYawRad, 'bodyYaw');
    close(pose.bodySink, out.bodySink, 'bodySink'); // The legs fold on the same lerp the game plays.
  }
}
editor.setAnim({ sequence: 'attack', windupFrac: 0.2, strikeFrac: 0.4, holdFrac: 0.6, poses: { ...authored, strike: { ...authored.strike, secondaryGrip: { enabled: true } } } });
assert.deepEqual(editor.poseAt(0.5).pose.secondaryGrip, { enabled: true }, 'hold phase keeps the strike pose object (grip fields)');
assert.equal(editor.poseAt(0.5).phase, 'hold');

// Backhand mirroring negates exactly the game's mirrored channels.
const flipped = editor.flipPose({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 });
for (const key of SAP.POSE_KEYS) assert.equal(flipped[key], SAP.MIRRORED_POSE_KEYS[key] ? -({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 })[key] : ({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 })[key], `flip ${key}`);

console.log('attack editor shared pose tests passed');

// The opt-in Bronze Hoe fixture uses the same endpoints the live player branch
// samples. An overhead lift must clear the straight chord without changing the
// impact pose, orientation, or any other authored phase.
const overhead = SAP.BRONZE_HOE_CHOP_POSE;
const linear = SAP.LEGACY_CHOP_POSE;
const sample = (p, t, sign = 1, power = 1, sequence = 'attack', sf = 0.6) =>
  SAP.samplePose(SAP.createSample(), p, SAP.STYLE_NEUTRAL_POSE.chop, t, 0.2, sf, 0.72, sign, power, sequence);
for (const t of [0, 0.2, 0.6, 0.7, 0.85, 1]) {
  assert.deepEqual(sample(overhead, t), sample(linear, t), 'only strike travel changes at ' + t);
}
const crest = sample(overhead, 0.35);
const chord = sample(linear, 0.35);
assert(crest.y > sample(overhead, 0.2).y && crest.y > sample(overhead, 0.6).y, 'prototype travels up above both endpoints then comes down');
assert.deepEqual({ ...crest, y: chord.y }, { ...chord }, 'arc adds no extra independent translation or rotation channels');
assert.equal(sample(overhead, 0.35, -1).y, crest.y, 'mirrored strikes take the same overhead route');
assert.equal(editor.flipPose(overhead.strike).path, SAP.OVERHEAD_STRIKE_ARC, 'mirroring the authored pose keeps the path hint');
assert.deepEqual(sample(overhead, 0.35, 1, 1, 'fire'), sample(linear, 0.35, 1, 1, 'fire'), 'ranged release is unchanged');
assert.deepEqual(sample(overhead, 0.35, 1, 1, 'attack', 0.2), sample(linear, 0.35, 1, 1, 'attack', 0.2), 'zero strike travel safely has no arc');
assert.deepEqual(sample({ ...overhead, headRelative: true }, 0.35),
  sample({ ...linear, headRelative: true }, 0.35), 'head-relative actions retain their existing path');

editor.setAnim({ sequence: 'attack', windupFrac: 0.2, strikeFrac: 0.6, holdFrac: 0.72, poses: overhead });
for (const t of [0.2, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7]) {
  assert(Math.abs(editor.poseAt(t).pose.y - sample(overhead, t).y) < 1e-9, 'editor and runtime sample the same arc at ' + t);
}
const baked = SAP.bakeStanceSequence('chop', overhead, -1, 0.75, overhead.neutral, { alternatesHeavyNeutral: true });
assert.equal(baked.strike.path, SAP.OVERHEAD_STRIKE_ARC, 'stance baking preserves opt-in path metadata');
const adjusted = t => sample(baked, t, -1);
assert(adjusted(0.4).y > sample({ ...baked, strike: { ...baked.strike, path: undefined } }, 0.4, -1).y);
assert.equal(SAP.strikeArcLift('overhead', 'attack', 0.5, 0, 1, 0.4, -0.2, 20, 0, 0.2, 20), 0, 'no pitch travel gives no lift');
assert(SAP.strikeArcLift('overhead', 'attack', 0.5, 0, 1, 0.4, -0.2, -90, 0, 0.2, 90)
  > SAP.strikeArcLift('overhead', 'attack', 0.5, 0, 1, 0.4, -0.2, -30, 0, 0.2, 30), 'authored pitch controls the arc height');
console.log('calculated overhead strike: phase, bounds, mirror, and editor/runtime parity passed');

const run = (p, t, sign = 1, cx = 0.25, radius = 0.15) => SAP.samplePose(SAP.createSample(),
  p, SAP.STYLE_NEUTRAL_POSE.thrust, t, 0.2, 0.6, 0.72, sign, 1, 'attack', cx, 0, radius);
const calculated = { windup: { x: 1, y: 0, z: 0, pitch: 0, yaw: 0 },
  strike: { x: 0, y: 0, z: -1, pitch: 0, yaw: 90, path: 'calculated' } };
const lateral = run(calculated, 0.4, 1, 0, 0);
assert(lateral.x > 0.5 && lateral.z < -0.5 && lateral.y === 0, 'yaw produces a sideways arc');
const lateralMirror = run(calculated, 0.4, -1, 0, 0);
assert.equal(lateralMirror.x, -lateral.x); assert.equal(lateralMirror.z, lateral.z);
const diagonal = run({ ...calculated, strike: { ...calculated.strike, pitch: 60 } }, 0.4, 1, 0, 0);
assert(Math.abs(diagonal.y) > 0.01, 'combined weapon rotations can produce a diagonal arc');
const bodyAware = { windup: { x: 0.25, y: 0, z: -0.35, pitch: 0, yaw: 0 },
  strike: { x: 0.25, y: 0, z: 0.35, pitch: 0, yaw: 0, path: 'body-clear' } };
for (let frame = 0; frame <= 100; frame++) {
  const t = 0.2 + 0.4 * frame / 100;
  const actual = run(bodyAware, t);
  assert(Math.hypot(actual.x - 0.25, actual.z) > 0.34, 'zero-rotation stab clears the torso at ' + t);
}
const clear = run(bodyAware, 0.4), clearMirrored = run(bodyAware, 0.4, -1, -0.25);
assert(Math.abs(clearMirrored.x + clear.x) < 1e-9 && Math.abs(clearMirrored.z - clear.z) < 1e-9, 'the chosen detour mirrors');
const clearLine = run({ ...bodyAware, strike: { ...bodyAware.strike, path: '' } }, 0.4);
assert(Math.hypot(clearLine.x - 0.25, clearLine.z) < 1e-9, 'the ordinary chord would pass through the torso');
const above = { windup: { ...bodyAware.windup, y: 1 }, strike: { ...bodyAware.strike, y: 1 } };
assert(Math.abs(run(above, 0.4).x - 0.25) < 1e-9, 'an already clear high stab follows the chord');
const inside = { ...bodyAware, strike: { ...bodyAware.strike, z: 0 } };
assert(Math.abs(run(inside, 0.4).x - 0.25) < 1e-9, 'invalid authored endpoint does not cause a snap');
editor.setAnim({ sequence: 'attack', windupFrac: 0.2, strikeFrac: 0.6, holdFrac: 0.72, poses: { neutral: SAP.STYLE_NEUTRAL_POSE.thrust, ...bodyAware } });
assert(Math.abs(editor.poseAt(0.4).pose.x - clear.x) < 1e-9, 'editor uses the same center-aware detour');
console.log('calculated strike paths: sideways, diagonal, mirrored and zero-rotation body clearance passed');

// A pitch/yaw-derived bulge must not turn an already-safe chord into a
// torso collision. Check the full sampled path, not just the midpoint.
const inwardBow = {
  windup: { x: 0.43, y: 0, z: -0.4, pitch: 0, yaw: 0 },
  strike: { x: 0.43, y: 0, z: 0.4, pitch: 0, yaw: 179, path: 'calculated' },
};
const unguarded = run(inwardBow, 0.4, 1, 0.25, 0);
const guarded = run(inwardBow, 0.4);
assert(guarded.x > unguarded.x, 'limit an inward-bending calculated arc');
const torsoRadius = p => Math.hypot(p.x - 0.25, p.y / 2.5, p.z);
let randomState = 0x4afbc;
const rand = () => (randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0) / 2**32;
const frame = () => ({ x: rand() - 0.25, y: rand() - 0.5, z: rand() - 0.5,
  pitch: rand()*360 - 180, yaw: rand()*360 - 180, roll: rand()*360 - 180 });
let checked = 0;
for (let i = 0; i < 320; i++) {
  const windup = frame(), strike = frame();
  if (torsoRadius(windup) <= 0.15 || torsoRadius(strike) <= 0.15) continue;
  for (const path of ['calculated', 'body-clear']) for (let j = 0; j <= 32; j++) {
    const point = run({ windup, strike: { ...strike, path } }, 0.2 + 0.4*j/32);
    assert(torsoRadius(point) >= 0.15 - 1e-9, path + ' holder entered the torso: fixture ' + i + ' sample ' + j);
    checked++;
  }
}
assert(checked > 18000);
console.log('calculated paths preserve torso clearance across ' + checked + ' deterministic samples');
const rangedAttack = { ...bodyAware, neutral: SAP.STYLE_NEUTRAL_POSE.ranged, strike: { ...bodyAware.strike, path: 'body-clear' } };
editor.setAnim({ style: 'ranged', sequence: 'attack', windupFrac: 0.2, strikeFrac: 0.6, holdFrac: 0.72, poses: rangedAttack });
const rangedSample = SAP.samplePose(SAP.createSample(), rangedAttack, SAP.STYLE_NEUTRAL_POSE.ranged, 0.4, 0.2, 0.6, 0.72, 1, 1, 'attack', 0.25, 0, 0.15);
assert(Math.abs(rangedSample.x - 0.25) < 1e-9, 'ranged Attack timeline bypasses even an imported body-clear hint');
assert(Math.abs(editor.poseAt(0.4).pose.x - rangedSample.x) < 1e-9);

// Opposite-state bow recovery uses the shared timeline, including all seven
// authored channels. Exercise the actual editor selector with paired presets.
const rangedPresetRows = html.split('\n').filter(line => /id: '(crossbow|scatterbow)_(load|fire)'/.test(line) && line.includes("style: 'ranged'")).map(line => {
  const start = html.indexOf(line);
  return html.slice(start, html.indexOf('\n', start + line.length + 1)).trim().replace(/,$/, '');
});
assert.equal(rangedPresetRows.length, 4);
vm.runInContext('const TOOL_PRESETS = [' + rangedPresetRows.join(',') + '];\n' + wholeFunction('rangedPreviewReturnNeutral') + '\n' +
  'globalThis.__bowPresets = TOOL_PRESETS; globalThis.__bowReturn = rangedPreviewReturnNeutral;', sandbox);
assert.equal(sandbox.__bowReturn('heavy_idle'), null);
for (const preset of sandbox.__bowPresets) {
  const paired = sandbox.__bowReturn(preset.id);
  assert.ok(paired, preset.id + ' has an opposite neutral');
  assert.notEqual(paired.bodyYaw, preset.neutral.bodyYaw);
  const poses = { neutral: preset.neutral, windup: preset.windup, strike: preset.strike };
  editor.setAnim({ style: 'ranged', sequence: preset.sequence, windupFrac: preset.windupFrac,
    strikeFrac: preset.strikeFrac, holdFrac: preset.holdFrac, poses, returnNeutral: paired });
  for (let step = 0; step <= 100; step++) {
    const t = step / 100;
    const { pose } = editor.poseAt(t);
    const expected = SAP.samplePose(SAP.createSample(), { ...poses, returnNeutral: paired }, SAP.STYLE_NEUTRAL_POSE.ranged,
      t, preset.windupFrac, preset.strikeFrac, preset.holdFrac, 1, 1, preset.sequence);
    for (const key of SAP.POSE_KEYS) {
      const actual = ['pitch', 'yaw', 'roll', 'bodyYaw'].includes(key) ? pose[key] * Math.PI / 180 : pose[key];
      const target = ['pitch', 'yaw', 'roll', 'bodyYaw'].includes(key) ? expected[key + 'Rad'] : expected[key];
      assert.ok(Math.abs(actual - target) < 1e-9, preset.id + ' @' + t + ' ' + key);
    }
  }
  for (const key of SAP.POSE_KEYS) assert.ok(Math.abs(editor.poseAt(1).pose[key] - paired[key]) < 1e-9);
}
console.log('crossbow and scatterbow editor recovery matches runtime for 404 sampled frames');
