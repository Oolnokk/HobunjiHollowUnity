'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const config = JSON.parse(fs.readFileSync('docs/config/combat/weapon-idle-stances.json', 'utf8'));
const runtime = fs.readFileSync('docs/js/weapon-tool-stances.js', 'utf8');
const editor = fs.readFileSync('docs/js/attack-idle-stance-editor.js', 'utf8');
const grips = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8');
const dual = fs.readFileSync('docs/js/dual-wield-weapon-visuals.js', 'utf8');

assert.equal(config.version, 2, 'dual idle authoring upgrades the stance schema');
assert.notEqual(config.stances.dualWieldMain.y, config.stances.lightWeapon.y, 'dual main and Light are independently authored');
assert.equal(config.stances.dualWieldMain.y, 0, 'uploaded dual main height');
assert.equal(config.stances.lightWeapon.y, -0.3274569678039015, 'uploaded Light height');
const main = config.stances.dualWieldMain;
const off = config.stances.dualWieldOffhand;
// The committed offhand is an independently authored pose (not a mirror of main): it only has to be a complete pose
// that shares the body yaw. The editor's Mirror Main -> Offhand action still produces the mirrored starting point.
for (const key of ['x', 'y', 'z', 'pitch', 'yaw', 'roll']) assert.ok(Number.isFinite(off[key]), `authored offhand ${key} is a number`);
assert.equal(off.bodyYaw, main.bodyYaw, 'both idle weapons share the normal body yaw');

assert.match(editor, /dualWieldMain: 'Dual Wield — Main hand'/, 'idle editor exposes a dedicated main-hand preset');
assert.match(editor, /dualWieldOffhand: 'Dual Wield — Offhand'/, 'idle editor exposes a dedicated offhand preset');
assert.match(editor, /Mirror Main → Offhand/, 'idle editor exposes an explicit Mirror Animation-style main-to-offhand authoring action');
assert.match(editor, /mirrorDualWieldMainToOffhand/, 'idle editor saves the mirrored result as a normal editable offhand pose');
assert.match(editor, /bodyYaw: Number\(main\.bodyYaw\) \|\| 0/, 'main-to-offhand mirror deliberately preserves body yaw');
assert.match(editor, /Preview Dual Wield Pair/, 'idle editor can preview both explicitly authored poses together');
assert.match(editor, /if \(dualPairPreviewActive\(\)\) setDualPairPreview\(false\)/, 'offhand gizmo editing isolates the explicit offhand weapon');
assert.match(editor, /previewDualWieldMain/, 'attack hand-mode UI can switch Neutral preview to the shared dual idle main pose');
assert.match(editor, /input\.disabled = selectedKey === 'dualWieldOffhand' && field\.key === 'bodyYaw'/, 'offhand pose shares main body yaw instead of inventing a second body rotation');

assert.match(runtime, /if \(dualWield !== false && window\.HobunjiHandToolGrips\?\.isDualWieldWeapon/, 'runtime holder uses authored dual main while dual wielding');
assert.match(runtime, /dualWieldIdleRequested/, 'runtime attacks select the dual idle from Neutral hand metadata');
assert.match(grips, /runtimeIdleDualWield/, 'hand-mode state persists dual idle after a dual attack ends');
assert.match(grips, /dualWieldIdleBlend/, 'Neutral-to-attack transitions expose a continuous idle-pose blend');
assert.match(grips, /const canDual = melee;/, 'Neutral Dual Wield is authorable beside the existing hand-mode controls');
assert.match(dual, /idleOffhandLocalTransform/, 'dual visuals convert the explicit body-relative offhand stance into the hidden-plane hierarchy');
assert.match(dual, /sideDistance = basePosition\.clone\(\)\.sub\(bodyPosition\)\.dot\(bodyRight\)/, 'idle offhand mirrors the actual hand-side anchor across the character midline');
assert.match(dual, /targetHolderPosition = mirroredBasePosition\.add\(offPoseOffset\)/, 'authored offhand pose is applied after the anchor has moved to the other hand');
assert.match(dual, /HALF_Z_SEPARATION = DUPLICATE_Z_GAP \* 0\.5/, 'the two sprite planes straddle the hidden original with a 0.30 total gap');


// Run the production stance-read and exit-event code against an isolated editor.
// A passive capture must not click Neutral, and a new attack must end the
// route before the core writes its new pose (all stances, not only offhand).
const readStart=editor.indexOf('    function readNeutralPose() {');
const readEnd=editor.indexOf('    function writeNeutralPose(pose)',readStart);
assert.ok(readStart>=0&&readEnd>readStart);
let authored={...config.stances.lightWeapon};
const readContext={
  window:{HobunjiAttackEditorPoseState:{getPose:()=>authored}},
  FIELD_DEFS:['x','y','z','pitch','yaw','roll','bodyYaw','flailLengthScale'].map(key=>({key})),
  numberOr:(v,d=0)=>Number.isFinite(v)?v:d,
  neutralControlsReady(){throw Error('Passive capture selected a pose tab');},
};
const readPose=vm.runInNewContext(editor.slice(readStart,readEnd)+'\nreadNeutralPose;',readContext);
assert.equal(readPose().y,config.stances.lightWeapon.y);
authored={...authored,x:NaN};
assert.equal(readPose(),null,'invalid pose must not corrupt the shared stance');
const routeStart=editor.indexOf('    const leaveStanceAuthoring = ');
const routeEnd=editor.indexOf("    $('idleMirrorDualOffhandBtn')",routeStart);
assert.ok(routeStart>=0&&routeEnd>routeStart);
const listeners=new Map();
const node=id=>({dataset:{editPhase:id},addEventListener(type,fn,capture){listeners.set(id+':'+type,{fn,capture});}});
const routingContext={
  editingNeutral:true,
  stopEditingNeutral(){routingContext.editingNeutral=false;},
  document:{getElementById:node,querySelectorAll:()=>['neutral','windup','strike'].map(node)},
};
vm.runInNewContext(editor.slice(routeStart,routeEnd),routingContext);
listeners.get('neutral:click').fn();
assert.equal(routingContext.editingNeutral,true,'Neutral keeps its explicit authoring route');
for(const event of ['actionSelect:change','windup:click','strike:click','loadFile:change','playPauseBtn:click','scrub:input']){
  routingContext.editingNeutral=true;
  const listener=listeners.get(event);
  assert.equal(listener.capture,true,'leave before core handles '+event);
  listener.fn();
  assert.equal(routingContext.editingNeutral,false,'leave stance authoring on '+event);
}
const parity=fs.readFileSync('docs/js/attack-editor-idle-hand-parity.js','utf8');
const parityStart=parity.indexOf('  function writeStillPoseFromSharedConfig(');
const parityEnd=parity.indexOf('  function patchShoulderControls()',parityStart);
assert.ok(parityStart>=0&&parityEnd>parityStart);
const writes=[];
const writeStill=vm.runInNewContext(parity.slice(parityStart,parityEnd)+'\nwriteStillPoseFromSharedConfig;',{
  STANCE_BY_ACTION:{light_idle:'lightWeapon'},
  POSE_KEYS:['x','y','z','pitch','yaw','roll','bodyYaw'],
  currentSharedStance:key=>config.stances[key],
  global:{HobunjiAttackEditorPoseState:{writeLegacyPoseChannels(phase,channels){writes.push({phase,channels});return true;}}},
  forceNeutralScrub(){},
  document:{querySelector(){throw Error('Shared stance write clicked an unrelated pose tab');}},
});
assert.equal(writeStill('light_idle'),true);
assert.deepEqual(writes.map(x=>x.phase),['neutral','windup','strike']);
for(const {channels} of writes){
  assert.equal(channels.y,config.stances.lightWeapon.y);
  assert.equal(channels.flailLengthScale,config.stances.lightWeapon.flailLengthScale);
}

// This contract intentionally covers both the mirrored default and later non-mirrored authored offhand edits.
console.log('dual wield idle stance: Mirror Animation-style other-hand default without bodyYaw flip, editable offhand pose, pair preview, and runtime persistence PASS');
