// Both crossbow shapes share their exported fixed trigger grip across loaded/unloaded variants.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const playerMesh = {};
const snapshot = { activeSlot: 'ranged', itemKey: 'crossbow' };
let action = null;
const window = {
  location: { pathname: '/index.html' },
  RuntimeFrameScheduler: { register() {} },
  Combat: { deps: { playerMesh } },
  WeaponToolStances: { getRuntimeState: () => snapshot },
  RangedWeapons: { config: { crossbow: {}, scatterbow: {} }, playerActionState: () => action },
};
const context = vm.createContext({
  window, document: { getElementById() { return null; } },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  performance: { now() { return 0; } },
});
for (const path of ['docs/js/hand-tool-grips.js', 'docs/config/hand-shoulder-pose-profiles.js', 'docs/js/hand-shoulder-pose-runtime.js']) {
  vm.runInContext(read(path), context);
}
const grips = window.HobunjiHandToolGrips;
const runtime = window.HobunjiHandShoulderPoseRuntime;
const profiles = window.HobunjiHandShoulderPoseProfiles;
const root = { parent: playerMesh };
const old = grips.clone(); // Simulate an older local draft with the legacy rail attachment and wrong trigger position.
old.singleHandBowPreset = 'one-hand-bow-grips-20261215-v1'; // Re-migrate drafts already saved by the previous PR revision.
old.tools.hatchet.primaryGrip.position.z = 0.123;
for (const key of ['crossbow', 'scatterbow']) {
  old.tools[key].rangedPrimaryGrip.position.z = 0.9;
  old.tools[key].rangedSecondaryGripSpan = { enabled: true, startZ: 0.04, endZ: 0.07 };
}
grips.replace(old);
assert.equal(grips.data.tools.hatchet.primaryGrip.position.z, 0.123, 'migration does not reset unrelated weapons');
for (const [key, z] of [['crossbow', -0.11], ['scatterbow', -0.11]]) {
  for (const alias of [key, key + 'Loaded', key + '-loaded', key + '-tinbronze']) {
    for (const contextName of ['melee', 'ranged']) {
      const grip = grips.authoredPrimaryGripForTool(alias, contextName);
      assert.deepEqual(plain(grip.position), { x: -0.04, y: -0.04, z });
      assert.deepEqual(plain(grip.rotationDeg), { pitch: 0, yaw: -90, roll: 90 });
      assert.equal(grips.secondaryGripForTool(alias, contextName), null, alias + ' has no offhand rail grip');
      assert.equal(grips.secondaryGripSpanForTool(alias, contextName), null);
      assert.equal(grips.weaponHandModeForTool(alias), 'single');
    }
  }
  // A marked current draft and direct mutation must not restore the old rail hand.
  grips.mutate(draft => { draft.tools[key].rangedSecondaryGripSpan = { enabled: true, startZ: 0.04, endZ: 0.07 }; });
  assert.equal(grips.data.tools[key].rangedSecondaryGripSpan.enabled, false);
  grips.data.tools[key].rangedSecondaryGripSpan.enabled = true;
  assert.equal(grips.secondaryGripForTool(key, 'ranged'), null);
  grips.data.tools[key].rangedSecondaryGripSpan.enabled = false;
  snapshot.itemKey = key;
  const idle = { grip: 1, palmNormal: 0 };
  const active = { grip: 0, palmNormal: 1 };
  action = null;
  assert.deepEqual(plain(runtime.currentWeights('right', root, true)), idle);
  assert.deepEqual(plain(runtime.currentWeights('left', root, false)), { grip: 1, palmNormal: 1 });
  for (const kind of ['load', 'fire']) {
    const p = profiles.forKey('ranged:' + key + ':' + kind);
    assert.deepEqual(plain(p.neutral.shoulderAim), { grip: true, palmNormal: false });
    assert.deepEqual(plain(p.windup.shoulderAim), { grip: false, palmNormal: true });
    assert.deepEqual(plain(p.strike.shoulderAim), { grip: false, palmNormal: true });
    for (const t of [0, 1]) {
      action = { itemKey: key, kind, durationS: 1, t };
      assert.deepEqual(plain(runtime.currentWeights('right', root, true)), idle);
    }
    action = { itemKey: key, kind, durationS: 1, t: kind === 'load' ? 0.56 : 0.18 };
    assert.deepEqual(plain(runtime.currentWeights('right', root, true)), active);
    assert.deepEqual(plain(runtime.currentWeights('right', { parent: {} }, true)), { grip: 1, palmNormal: 1 }, 'unrelated NPC cannot inherit player bow follow');
    const npc = { userData: { proceduralHandGripContext: 'ranged', proceduralHandToolKey: key, proceduralHandRangedAction: { kind, durationS: 1, t: 0 } } };
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), idle, 'NPC has independent timeline');
    npc.userData.proceduralHandRangedAction.t = action.t;
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), active);
    npc.userData.proceduralHandRangedAction = null;
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), idle);
  }
}
action = null;
snapshot.activeSlot = 'weapon';
assert.deepEqual(plain(runtime.currentWeights('right', root, true)), { grip: 1, palmNormal: 1 });
assert.deepEqual(plain(profiles.forKey('melee:thrust').neutral.shoulderAim), { grip: true, palmNormal: true });
// Existing v2 drafts receive the angle correction without losing position edits.
const priorV2 = grips.clone();
priorV2.singleHandBowPreset = 'one-hand-bow-grips-20261215-v2';
priorV2.tools.crossbow.rangedPrimaryGrip.position.z = -0.13;
for (const key of ['crossbow','scatterbow']) for (const field of ['primaryGrip','rangedPrimaryGrip']) {
  priorV2.tools[key][field].rotationDeg = {pitch:90,yaw:-90,roll:0};
}
grips.replace(priorV2);
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z,-0.13,'rotation-only upgrade keeps v2 position edits');
for (const key of ['crossbow','scatterbow']) for (const contextName of ['melee','ranged']) {
  assert.deepEqual(plain(grips.primaryGripForTool(key, contextName).rotationDeg),{pitch:0,yaw:-90,roll:90});
}
assert.equal(grips.data.tools.hatchet.primaryGrip.position.z,0.123,'no other weapon is migrated');
grips.mutate(draft => { draft.tools.crossbow.rangedPrimaryGrip.position.z = -0.12; });
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z, -0.12, 'current revision remains authorable');
// Load the real editor presets and the actual hand-control adapter, including its
// checkboxes, export and core-backed interpolation. This catches the old duplicate state.
const editor = read('docs/tools/attack-animation-editor/index.html');
const rangedSource = read('docs/js/combat/ranged-weapons.js');
const defaultPose = (x,y,z,pitch,yaw,bodyYaw,roll) => ({x,y,z,pitch,yaw,bodyYaw,roll});
const nodes = new Map();
function node(id) {
  if (!nodes.has(id)) nodes.set(id, { id, value: '', checked: false, style: {}, addEventListener() {}, closest() { return card; } });
  return nodes.get(id);
}
const card = { appendChild() {}, insertBefore() {} };
const doc = { getElementById: node, createElement: () => ({style:{}}) };
let core = { neutral: {}, windup: {}, strike: {} };
window.HobunjiAttackEditorPoseState = {
  getShoulderAim: phase => core[phase].shoulderAim || null,
  setShoulderAim: (phase, aim) => { core[phase].shoulderAim = { ...aim }; },
  getElbow: () => null, setElbow() {},
};
vm.runInContext(read('docs/js/attack-editor-hand-shoulder-controls.js'), vm.createContext({ window, document: doc, requestAnimationFrame() {} }));
const editorControls = window.HobunjiAttackEditorHandShoulderControls;
assert.ok(editorControls, 'real editor adapter loaded');
for (const key of ['crossbow', 'scatterbow']) for (const kind of ['load', 'fire']) {
  const id = key + '_' + kind;
  const line = editor.split('\n').findIndex(l => l.includes("{ id: '" + id + "', label:"));
  assert.ok(line >= 0);
  const presetSource = editor.split('\n').slice(line,line+2).join('\n').trim().replace(/,$/,'');
  const preset = new Function('defaultPose', 'return (' + presetSource + ')')(defaultPose);
  const expected = { grip: true, palmNormal: false };
  assert.deepEqual(plain(preset.neutral.shoulderAim), expected, id + ' authored metadata');
  const actual = rangedSource.match(new RegExp('const AUTHORED_' + kind.toUpperCase() + '_POSE = \\{\\s*neutral: (\\{[^\\n]+\\}),'));
  assert.ok(actual);
  assert.deepEqual(new Function('return (' + actual[1] + ')')().shoulderAim, expected, id + ' runtime metadata');
  core = { neutral: {...preset.neutral}, windup: {...preset.windup}, strike: {...preset.strike} };
  editorControls.loadFromAnimationObject({ poses: core });
  assert.equal(node('handShoulderAim_neutral_grip').checked, true);
  assert.equal(node('handShoulderAim_neutral_palmNormal').checked, false);
  assert.deepEqual(plain(editorControls.currentWeights()), {grip:1,palmNormal:0});
  assert.deepEqual(plain(editorControls.decorateAnimationObject({}).poses.neutral.shoulderAim), expected);
  // A core-side update must immediately change live weights, without needing a checkbox event.
  core.neutral.shoulderAim = {grip:false,palmNormal:true};
  assert.deepEqual(plain(editorControls.currentWeights()), {grip:0,palmNormal:1});
  editorControls.loadFromAnimationObject({poses:{neutral:preset.neutral,windup:preset.windup,strike:preset.strike}});
  assert.deepEqual(plain(editorControls.currentWeights()), {grip:1,palmNormal:0});
}
assert.ok(editor.includes('raw?.shoulderAim ?? actionSource?.[phase]?.shoulderAim'), 'legacy animation import defaults to the selected action');
console.log('one-handed crossbow and scatterbow grips and Neutral hand follow: ok');
