'use strict';
// The idle stances are fetched from weapon-idle-stances.json after the game
// starts; until that fetch lands, the built-in fallbacks are what renders. If
// the fallbacks drift from the JSON, a freshly authored stance visibly pops
// from the old pose to the new one on load. Execute both modules and compare.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const config = JSON.parse(fs.readFileSync('docs/config/combat/weapon-idle-stances.json', 'utf8'));

function run(files, extra = {}) {
  const window = { ...extra };
  const context = vm.createContext({ window, console, Math, Number, Object, JSON, Array, Map, Set, Symbol, Error });
  for (const file of files) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return window;
}

const close = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-9;
function assertPoseMatches(actual, expected, label) {
  assert.ok(actual, `${label} has a built-in fallback`);
  for (const key of ['x', 'y', 'z', 'pitch', 'yaw', 'roll', 'bodyYaw']) {
    assert.ok(close(actual[key], expected[key] ?? 0), `${label}.${key}: fallback ${actual[key]} != config ${expected[key]}`);
  }
}

const runtime = run(['docs/js/combat/shared-attack-pose.js', 'docs/js/weapon-tool-stances.js']);
const poses = runtime.WeaponToolStances.poses;
for (const [key, pose] of Object.entries(config.stances)) assertPoseMatches(poses[key], pose, `WeaponToolStances.poses.${key}`);
assert.equal(poses.heavyWeapon.shoulderPivotPercent,75,'runtime Heavy pivot');
assert.equal(config.stances.heavyWeapon.shoulderPivotPercent,75,'committed Heavy pivot');
assert.ok(Math.abs(config.stances.heavyWeapon.x-(-0.1160092339655024))<1e-12,'exported Heavy grip X converted from orbit-percent space');
assert.ok(Math.abs(config.stances.heavyWeapon.y-0.22071249523860237)<1e-12,'exported Heavy grip Y converted from orbit-percent space');
assert.ok(Math.abs(config.stances.heavyWeapon.z-(-0.02479959374124781))<1e-12,'exported Heavy grip Z converted from orbit-percent space');
assert.equal(config.stances.heavyWeapon.shoulderLeadDeg,5,'exported Heavy shoulder lead retained');
assert.equal(runtime.SharedAttackPose.shoulderPivotPercent(undefined),75,'shared Heavy fallback');
assert.deepEqual(Object.keys(poses).sort(), Object.keys(config.stances).sort(), 'runtime and config cover the same stances');

const editorSource = fs.readFileSync('docs/js/attack-idle-stance-editor.js', 'utf8');
const fallbackMatch = editorSource.match(/const FALLBACK_CONFIG = (Object\.freeze\(\{[\s\S]*?\n  \}\));/);
assert.ok(fallbackMatch, 'idle stance editor still declares FALLBACK_CONFIG');
const editorFallback = vm.runInNewContext(`(${fallbackMatch[1]})`, { Object });
for (const [key, pose] of Object.entries(config.stances)) assertPoseMatches(editorFallback.stances[key], pose, `editor FALLBACK_CONFIG.${key}`);

assert.equal(editorFallback.stances.heavyWeapon.shoulderPivotPercent,75,'editor Heavy fallback');
console.log('weapon idle stance fallbacks match committed config');
