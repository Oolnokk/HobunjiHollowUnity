// Both bow shapes use their respective exported trigger grip across loaded/unloaded variants.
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
for (const [key, z] of [['crossbow', -0.01], ['scatterbow', -0.04]]) {
  for (const alias of [key, key + 'Loaded', key + '-loaded', key + '-tinbronze']) {
    for (const contextName of ['melee', 'ranged']) {
      const grip = grips.authoredPrimaryGripForTool(alias, contextName);
      assert.deepEqual(plain(grip.position), contextName === 'ranged' ? { x: -0.02, y: -0.04, z } : { x: -0.04, y: -0.04, z: -0.11 });
      assert.deepEqual(plain(grip.rotationDeg), { pitch: 0, yaw: -90, roll: contextName === 'ranged' ? 97 : 90 });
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
  const active = { grip: 1, palmNormal: 0 };
  action = null;
  assert.deepEqual(plain(runtime.currentWeights('right', root, true)), idle);
  assert.deepEqual(plain(runtime.currentWeights('left', root, false)), { grip: 1, palmNormal: 1 });
  for (const kind of ['load', 'fire']) {
    const p = profiles.forKey('ranged:' + key + ':' + kind);
    assert.deepEqual(plain(p.neutral.shoulderAim), { grip: true, palmNormal: false });
    assert.deepEqual(plain(p.windup.shoulderAim), { grip: true, palmNormal: false });
    assert.deepEqual(plain(p.strike.shoulderAim), { grip: true, palmNormal: false });
    for (const t of [0, .01, .05, .08, .17, .4, .55, .56, .692, .9, 1]) {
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
// An authored elbow offset on the player's bow must not affect a different actor.
window.RangedWeapons.config.crossbow.firePose = {
  neutral: { elbows: { right: { x: 1, y: 2, z: 3 } } },
  strike: { elbows: { right: { x: 2, y: 3, z: 4 } } }
};
window.RangedWeapons.config.scatterbow.firePose = {
  neutral: { elbows: { right: { x: 4, y: 5, z: 6 } } }
};
action = { itemKey: 'crossbow', kind: 'fire', durationS: 1, t: 0 };
assert.deepEqual(plain(runtime.currentElbow('right',root)),{x:1,y:2,z:3});
assert.equal(runtime.currentElbow('right',{parent:{}}),null);
const otherBow = {userData:{proceduralHandGripContext:'ranged',proceduralHandToolKey:'scatterbow',proceduralHandRangedAction:{kind:'fire',durationS:1,t:0}}};
assert.deepEqual(plain(runtime.currentElbow('right',otherBow)),{x:4,y:5,z:6});
otherBow.userData.proceduralHandRangedAction=null;
assert.equal(runtime.currentElbow('right',otherBow),null);
delete window.RangedWeapons.config.crossbow.firePose;
delete window.RangedWeapons.config.scatterbow.firePose;
action = null;
snapshot.activeSlot = 'weapon';
assert.deepEqual(plain(runtime.currentWeights('right', root, true)), { grip: 1, palmNormal: 1 });
assert.deepEqual(plain(profiles.forKey('melee:thrust').neutral.shoulderAim), { grip: true, palmNormal: true });
// Existing v2/v3 drafts receive the new ranged calibration without losing melee edits.
const priorV2 = grips.clone();
priorV2.singleHandBowPreset = 'one-hand-bow-grips-20261215-v2';
priorV2.tools.crossbow.rangedPrimaryGrip.position.z = -0.13;
priorV2.tools.crossbow.primaryGrip.position.z = -0.14;
for (const key of ['crossbow','scatterbow']) for (const field of ['primaryGrip','rangedPrimaryGrip']) {
  priorV2.tools[key][field].rotationDeg = {pitch:90,yaw:-90,roll:0};
}
grips.replace(priorV2);
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z,-0.01,'v2 upgrades to the newly authored ranged position');
assert.equal(grips.data.tools.crossbow.primaryGrip.position.z,-0.14,'v2 melee position edits survive');
for (const key of ['crossbow','scatterbow']) for (const contextName of ['melee','ranged']) {
  assert.deepEqual(plain(grips.primaryGripForTool(key, contextName).rotationDeg),{pitch:0,yaw:-90,roll:contextName === 'ranged' ? 97 : 90});
}
assert.equal(grips.data.tools.hatchet.primaryGrip.position.z,0.123,'no other weapon is migrated');
const priorV3 = grips.clone();
priorV3.singleHandBowPreset = 'one-hand-bow-grips-20261215-v3';
priorV3.tools.crossbow.primaryGrip.rotationDeg.roll = 85;
priorV3.tools.crossbow.rangedPrimaryGrip.position.z = -0.11;
priorV3.tools.scatterbow.rangedPrimaryGrip.position.z = -0.11;
grips.replace(priorV3);
assert.equal(grips.data.tools.crossbow.primaryGrip.rotationDeg.roll,85,'v3 melee rotation edits survive');
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z,-0.01);
assert.equal(grips.data.tools.scatterbow.rangedPrimaryGrip.position.z,-0.04);
grips.mutate(draft => { draft.tools.crossbow.rangedPrimaryGrip.position.z = -0.12; });
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z, -0.12, 'current revision remains authorable');
// Load the real editor presets and the actual hand-control adapter, including its
// checkboxes, export and core-backed interpolation. This catches the old duplicate state.
const editor = read('docs/tools/attack-animation-editor/index.html');
const rangedSource = read('docs/js/combat/ranged-weapons.js');
const defaultPose = (x,y,z,pitch,yaw,bodyYaw,roll) => ({x,y,z,pitch,yaw,bodyYaw,roll});
const nodes = new Map();
function node(id) {
  if (!nodes.has(id)) nodes.set(id, { id, value: '', checked: false, style: {}, children:[], addEventListener() {}, closest() { return card; }, append(...children){this.children.push(...children);} });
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
assert.equal(node('poseHandFollowMount').children.length,2,'pose-specific hand follow and preview controls share the new pose mount');
// Execute the actual runtime config constructor and the editor's template/selection
// code, not just a literal Neutral pose or isolated checkbox assignment.
const configSource = rangedSource.slice(rangedSource.indexOf('const AUTHORED_FIRE_POSE'), rangedSource.indexOf('  function init(injectedDeps)'));
const liveConfig = new Function('DEFAULT_RANGED_LOAD_STAMINA_FRACTION', configSource+';return CONFIG;')(.85);
const presets = [];
for (const key of ['crossbow', 'scatterbow']) for (const kind of ['load', 'fire']) {
  const id = key + '_' + kind;
  const line = editor.split('\n').findIndex(l => l.includes("{ id: '" + id + "', label:"));
  assert.ok(line >= 0);
  const presetSource = editor.split('\n').slice(line,line+2).join('\n').trim().replace(/,$/,'');
  presets.push(new Function('defaultPose', 'return (' + presetSource + ')')(defaultPose));
}
const templateSource = editor.slice(editor.indexOf('function clonePoseData('),editor.indexOf('function syncTimingControlsFromAnim('));
const recoverySource = editor.slice(editor.indexOf('function rangedPreviewReturnNeutral('),editor.indexOf('function poseAt('));
const applySource = editor.slice(editor.indexOf('function applyPreset(preset)'),editor.indexOf('// ── Playback / auto-lerp preview'));
const selectedSource = editor.slice(editor.indexOf('function applySelectedAction('),editor.indexOf('function populateActionSelect('));
node('handGripContextSelect').value='ranged';
const editorHarness = new Function('window','TOOL_PRESETS','defaultPose','$','setCore',`
  let currentActionId='', selected=null, gizmoMode='off', playing=false, previewT=0, editPhase='neutral';
  const anim={poses:{}}, toolBase={position:{}},toolPlaneMesh=null;
  const neutralPoseFor=()=>({}), safeNum=(v,d)=>Number.isFinite(Number(v))?Number(v):d;
  const SharedAttackPose={validFlailLength:()=>1},toolBaseSideX=()=>0;
  const actionStatsEntry=()=>null,currentAction=()=>selected;
  const setGizmoMode=()=>{},syncToolEndFlipUi=()=>{},clampFracs=()=>{},syncStrikePathUi=()=>{},
    updateTimelineSegments=()=>{},syncPosePanelFromState=()=>{},setToolSprite=()=>Promise.resolve(),
    updateTimelineMarker=()=>{},refreshJsonView=()=>{},logDebug=()=>{},applyRuntimeTimingForAction=()=>{},
    renderStatFields=()=>{},updateHitboxWedge=()=>{},selectEditPhase=()=>{};
  let toolMirrored=false, pendingGripReauthor=null; // The fixture has no measured avatar; the geometry-dependent endpoint pass is covered by its own tests.
  const queueGripReauthor=()=>{};
  ${recoverySource}
  ${templateSource}
  ${applySource}
  ${selectedSource}
  return id=>{currentActionId=id;selected={id,templateId:id,label:id};setCore(anim.poses);applySelectedAction({play:false});return anim.poses;};
`)(window,presets,defaultPose,node,p=>{core=p;});
for(const preset of presets){
  const id=preset.id,[key,kind]=id.split('_'),expected={grip:true,palmNormal:false};
  const actual=liveConfig[key][kind+'Pose'];
  for (const phase of ['neutral','windup','strike']) {
    assert.deepEqual(plain(preset[phase].shoulderAim),expected,id+' '+phase+' authored metadata');
    assert.deepEqual(plain(actual[phase].shoulderAim),expected,id+' '+phase+' runtime metadata');
  }
  // Real Action selection applies the template, sets the core pose, and
  // reloads the production adapter, with the DOM and unrelated UI mocked.
  window.HobunjiHandToolGrips=undefined; // The unrelated grip UI has its own coverage above.
  editorHarness(id);
  for(const phase of ['neutral','windup','strike']){
    assert.equal(node('handShoulderAim_'+phase+'_grip').checked,true,id+' '+phase+' Local X');
    assert.equal(node('handShoulderAim_'+phase+'_palmNormal').checked,false,id+' '+phase+' Local -Z');
    assert.deepEqual(plain(editorControls.decorateAnimationObject({}).poses[phase].shoulderAim),expected);
  }
  for(const t of [0,.01,.05,.08,.17,.4,.55,.56,.692,.9,1]){
    node('timelineMarker').style.left=(100*t)+'%';
    assert.deepEqual(plain(editorControls.currentWeights()),{grip:1,palmNormal:0},id+' editor playback '+t);
    assert.deepEqual(plain(runtime.weightsAt(t,{},actual,'attack')),{grip:1,palmNormal:0},id+' gameplay pose '+t);
  }
  node('timelineMarker').style.left='0%';
  core.neutral.shoulderAim={grip:false,palmNormal:true};
  assert.deepEqual(plain(editorControls.currentWeights()),{grip:0,palmNormal:1},'core edits are still authorable');
  editorHarness(id);
  assert.deepEqual(plain(editorControls.currentWeights()),{grip:1,palmNormal:0},'reselect restores authored defaults');
}
assert.ok(editor.includes('raw?.shoulderAim ?? actionSource?.[phase]?.shoulderAim'), 'legacy animation import defaults to the selected action');
console.log('one-handed crossbow/scatterbow: all 12 authored pose follow settings and actual Action loading: ok');
