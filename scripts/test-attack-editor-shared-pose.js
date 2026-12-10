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
${slice('function defaultPose(', '\n') }
${slice('const STYLE_NEUTRAL_POSE', 'function neutralPoseFor')}
${wholeFunction('flipPose')}
${wholeFunction('sinkPctForPhase')}
const editorTimelineSample = SharedAttackPose.createSample();
const editorPoseDefaults = {};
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


for(const style of ['sweep','thrust']){
 editor.setAnim({weaponIdle:true,style,sequence:'attack',windupFrac:0,strikeFrac:.4,holdFrac:.6,poses:authored});
 for(const t of [0,.1,.4,.5,.8,1]){
  const sample=editor.poseAt(t);
  assert.equal(sample.phase,'neutral');
  assert.deepEqual({...sample.pose},authored.neutral);
 }
}
assert.ok(html.includes('if(anim.weaponIdle) neutralWeight=1'));
assert.ok(html.includes('fitWeaponReach?.(toolHolder,currentToolKey,true)'));

// Backhand mirroring negates exactly the game's mirrored channels.
const flipped = editor.flipPose({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 });
for (const key of SAP.POSE_KEYS) assert.equal(flipped[key], SAP.MIRRORED_POSE_KEYS[key] ? -({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 })[key] : ({ x: 1, y: 2, z: 3, pitch: 4, yaw: 5, bodyYaw: 6, roll: 7 })[key], `flip ${key}`);

// Verify missing channels and zero windup now use the native sampler.
const sparse={neutral:{x:.17,y:.14,scale:1.3,bodySink:4},windup:{x:.5},strike:{z:.6}};
editor.setAnim({style:'sweep',sequence:'attack',windupFrac:0,strikeFrac:.4,holdFrac:.6,poses:sparse});
for(const progress of [0,.1,.4,.5,.8,1]){
  SAP.samplePose(out,sparse,SAP.STYLE_NEUTRAL_POSE.sweep,progress,0,.4,.6,1,1,'attack');
  const p=editor.poseAt(progress).pose;
  assert.ok(Math.abs(p.y-out.y)<1e-9 && Math.abs(p.x-out.x)<1e-9 && Math.abs(p.z-out.z)<1e-9);
  assert.equal(p.scale,out.scale);
  assert.equal(p.bodySink,out.bodySink);
}
assert.match(html,/window\.addEventListener\('keydown', handlePreviewSpaceKey, true\)/);
let clicks=0;
sandbox.$=()=>({click(){clicks++;}});
vm.runInContext(wholeFunction('handlePreviewSpaceKey'),sandbox);
function key(target,extra={}){
  const evt={code:'Space',key:' ',target,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...extra};
  sandbox.handlePreviewSpaceKey(evt);return evt;
}
for(const tagName of ['BUTTON','INPUT','SELECT','TEXTAREA','DIV']){
  const ev=key({tagName});
  assert.ok(ev.prevented&&ev.stopped,tagName+' must not consume playback');
}
assert.equal(clicks,5);
assert.ok(key({}, {repeat:true}).prevented);assert.equal(clicks,5);
assert.ok(!key({}, {ctrlKey:true}).prevented);assert.equal(clicks,5);
assert.ok(!key({}, {code:'KeyA',key:'a'}).prevented);assert.equal(clicks,5);

// Real native compositor, explicitly in editor mode. The standing hand
// anchor stays unchanged and its world pose inherits the body drop once.
let THREE;
try{THREE=require('three');}catch(err){if(err.code!=='MODULE_NOT_FOUND')throw err;}
if(THREE){
  const win={THREE,HobunjiPoseComposerPreviewMode:true,ProceduralLegAnimation:{attach(){}}};
  const context=vm.createContext({window:win,performance:{now:()=>100},console});
  vm.runInContext(fs.readFileSync('docs/js/rig-transform-layers.js','utf8'),context);
  vm.runInContext(fs.readFileSync('docs/js/player-body-transform-composer.js','utf8'),context);
  const composer=win.PlayerBodyTransformComposer;
  assert.equal(win.ProceduralLegAnimation.__playerBodyTransformComposerWrapped,undefined);
  assert.equal(composer.getPlayerMesh(),null);
  const scene=new THREE.Scene(),root=new THREE.Group(),body=new THREE.Group(),weapon=new THREE.Group();
  root.rotation.order='YXZ';scene.add(root);root.add(body,weapon);
  body.scale.set(.8,1.6,.9);weapon.position.set(.4,.7,.2);
  const standing=weapon.position.clone();
  for(const yaw of [2.4,-2.4,.7,0])for(const sink of [.21,0,.13]){
    root.position.set(0,0,0);root.rotation.set(0,0,0,'YXZ');
    composer.setChannel('weapon-stance-drop',{priority:4,translation:{y:-sink}});
    composer.setChannel('weapon-idle-stance-body-yaw',{priority:5,rotation:{yaw}});
    assert.equal(composer.applyPreviewChannels(root,.5),true);
    const expected=standing.clone().applyAxisAngle(new THREE.Vector3(0,1,0),yaw);expected.y-=sink;
    assert.ok(weapon.getWorldPosition(new THREE.Vector3()).distanceTo(expected)<1e-8,'weapon inherits sink and yaw exactly once');
    assert.ok(Math.abs(body.getWorldPosition(new THREE.Vector3()).y+sink)<1e-8,'body scale must not multiply the world drop');
    assert.ok(Math.abs(root.rotation.y-yaw)<1e-8,'large yaw remains the authored Euler heading');
    assert.ok(weapon.position.equals(standing),'standing hand anchor is unchanged');
  }
}
console.log('attack editor shared pose tests passed');
