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
const editorFallback = vm.runInNewContext(`(${fallbackMatch[1]})`, { Object, window: runtime });
for (const [key, pose] of Object.entries(config.stances)) assertPoseMatches(editorFallback.stances[key], pose, `editor FALLBACK_CONFIG.${key}`);

assert.equal(editorFallback.stances.heavyWeapon.shoulderPivotPercent,75,'editor Heavy fallback');
assert.deepEqual(JSON.parse(JSON.stringify(runtime.SharedAttackPose.HEAVY_IDLE_STANCE)), config.stances.heavyWeapon, 'all heavy metadata matches the authored stance');
const oldHeavy = {x:-.03,y:.27,z:.02,pitch:-23,yaw:104,bodyYaw:-15,roll:89}; // Pre-export transform found in browser drafts.
const migrate = runtime.SharedAttackPose.migrateHeavyIdle;
assertPoseMatches(migrate(oldHeavy), config.stances.heavyWeapon, 'old heavy migration');
const withCustomLead = migrate({...oldHeavy, shoulderLeadDeg:13, shoulderPivotPercent:82, shoulderRested:false, flailLengthScale:.72}); // Metadata-only edits must survive.
assertPoseMatches(withCustomLead, config.stances.heavyWeapon, 'metadata-only old heavy migration');
assert.equal(withCustomLead.shoulderLeadDeg,13);
assert.equal(withCustomLead.shoulderPivotPercent,82);
assert.equal(withCustomLead.shoulderRested,false);
assert.equal(withCustomLead.flailLengthScale,.72);
const custom = {...oldHeavy, y:.35}; // Transform edits must not be replaced.
assert.equal(migrate(custom), custom);
assert.equal(migrate(null),null);

// Recompute the expected XYZ through the real importer using the authored
// percent-space Neutral, rather than treating rounded legacy constants as proof.
const scalerWindow = run(['docs/js/species-pose-scaling.js']); // No render context is needed for the pure migration.
const calibration = {
  space:'shoulder-orbit-grip-percent.v1',
  primaryGrip:{x:-.04,y:-.04,z:-.08},
  renderedUnitsPerPercent:.00477141511585378,
  originPercent:{x:-26.65230237260702,y:-42.455710314753695,z:0},
  unitsPerPercent:.00477141511585378,
}; // Values from Heavy_Weapon_Idle.json.
const sourcePercent = {...oldHeavy,x:-64.7,y:-10.600000000000001,z:-10.26098075911916}; // Uploaded Neutral coordinates and unchanged rotation.
const imported = scalerWindow.HobunjiSpeciesPoseScale.orbitPercentToLegacyPose(sourcePercent,calibration);
for (const axis of ['x','y','z']) assert.ok(Math.abs(imported[axis]-poses.heavyWeapon[axis])<1e-12, 'Heavy import round trip '+axis);

// Exercise actual runtime browser storage application, including the no-network fallback.
const local = {...config,stances:{heavyWeapon:{...oldHeavy,shoulderRested:false,shoulderLeadDeg:13,shoulderPivotPercent:82,flailLengthScale:.72}}}; // Old transform with intentional metadata edits.
const browser = {};
const context = vm.createContext({
  window:browser, localStorage:{getItem:()=>JSON.stringify(local)},
  fetch:()=>new Promise(()=>{}), setTimeout:()=>1, clearTimeout(){},
});
for(const file of ['docs/js/combat/shared-attack-pose.js','docs/js/weapon-tool-stances.js']) vm.runInContext(fs.readFileSync(file,'utf8'),context);
browser.WeaponToolStances.init({TOOL_ITEM_DEFS:{}});
const saved = browser.WeaponToolStances.poses.heavyWeapon; // Actual offline game pose after migration.
assertPoseMatches(saved,config.stances.heavyWeapon,'runtime saved heavy');
assert.equal(saved.shoulderRested,false);
assert.equal(saved.shoulderLeadDeg,13);
assert.equal(saved.shoulderPivotPercent,82);
assert.equal(saved.flailLengthScale,.72);

// Evaluate the editor's real normalizer without constructing its DOM controls.
const editorInit = editorSource.slice(0,editorSource.indexOf('  function whenReady('));
const editorWindow = {SharedAttackPose:runtime.SharedAttackPose};
vm.runInNewContext(editorInit+'\nwindow.normalizeIdleConfig=normalizeConfig;})();',{window:editorWindow});
const savedEditor = editorWindow.normalizeIdleConfig(local,undefined,true).stances.heavyWeapon; // Same old browser draft through the authoring path.
assertPoseMatches(savedEditor,config.stances.heavyWeapon,'editor saved heavy');
for(const field of ['shoulderRested','shoulderLeadDeg','shoulderPivotPercent','flailLengthScale']) assert.equal(savedEditor[field],saved[field],field);
assertPoseMatches(editorWindow.normalizeIdleConfig(local).stances.heavyWeapon,oldHeavy,'live authoring does not remigrate edited data');


console.log('weapon idle stance fallbacks match committed config');
