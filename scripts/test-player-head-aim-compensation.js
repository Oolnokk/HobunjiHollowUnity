'use strict';
const assert = require('assert'); // Checks the rendered gaze against its world-space target.
const fs = require('fs'); // Executes the shipped aim functions rather than duplicating their decisions.
const vm = require('vm'); // Isolates rendering and gameplay seams without a browser dependency.
const source = fs.readFileSync('docs/js/player-body-transform-composer.js', 'utf8'); // Production render-time head solver.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Production fishing/interaction target routing.
class Q {
  constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
  identity() { Object.assign(this, { x: 0, y: 0, z: 0, w: 1 }); return this; }
  clone(){return new Q(this.x,this.y,this.z,this.w);}
  copy(q){Object.assign(this,{x:q.x,y:q.y,z:q.z,w:q.w});return this;}
  multiply(b) {
    const { x, y, z, w } = this; // Standard Hamilton product used to inspect the final neck orientation.
    Object.assign(this, { x: w*b.x+x*b.w+y*b.z-z*b.y, y: w*b.y-x*b.z+y*b.w+z*b.x,
      z: w*b.z+x*b.y-y*b.x+z*b.w, w: w*b.w-x*b.x-y*b.y-z*b.z }); return this;
  }
  normalize() { const n = Math.hypot(this.x, this.y, this.z, this.w); for (const k of ['x','y','z','w']) this[k] /= n; return this; }
  invert() { this.x *= -1; this.y *= -1; this.z *= -1; return this; }
}
class V {
  constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); }
  copy(v) { Object.assign(this, { x: v.x, y: v.y, z: v.z }); return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  lengthSq() { return this.x*this.x + this.y*this.y + this.z*this.z; }
  applyQuaternion(q) {
    const v = new Q(this.x, this.y, this.z, 0); // Independent quaternion-vector product for geometry assertions.
    const result = new Q(q.x,q.y,q.z,q.w).multiply(v).multiply(new Q(-q.x,-q.y,-q.z,q.w));
    return this.copy(result);
  }
}
function rotation(x = 0, y = 0, z = 0, order = 'YXZ') {
  return { x,y,z,order, set(a,b,c,o = this.order) { Object.assign(this,{x:a,y:b,z:c,order:o}); },
    clone() { return rotation(this.x,this.y,this.z,this.order); }, copy(r) { Object.assign(this,r); } };
}
function eulerQ(x,y,z) {
  return new Q(0,Math.sin(y/2),0,Math.cos(y/2)).multiply(new Q(Math.sin(x/2),0,0,Math.cos(x/2)))
    .multiply(new Q(0,0,Math.sin(z/2),Math.cos(z/2)));
}
const root = { isObject3D: true, quaternion: new Q() }; // Models the composed player body, including arbitrary facing and run lean.
const parent = { isObject3D: true, quaternion: new Q(), parent: root }; // Includes an authored portrait-parent orientation.
const neck = { parent, rotation: rotation(0.1,0.2,0), get quaternion(){return eulerQ(this.rotation.x,this.rotation.y,this.rotation.z);}, updateWorldMatrix() {},
  getWorldPosition(out) { return out.copy(new V(0,1.4,0).applyQuaternion(root.quaternion)); } }; // Neck pivot follows the leaned body.
const context = { THREE: { Vector3: V, Quaternion: Q, MathUtils: { radToDeg: v => v*180/Math.PI, degToRad: v => v*Math.PI/180, clamp: (v,min,max) => Math.max(min,Math.min(max,v)) } },
  headAimTarget: new V(), headAimOrigin: new V(), headAimDirection: new V(), headAimParentQuaternion: new Q(),
  headAimEnabled: false, headAimSource: null, headAimFaces: null, headAimMaxYaw: Math.PI, headAimMaxPitch: Math.PI, playerMesh: null, currentPlayerNeckJoint: () => neck }; // Supplies only IO/state; all aim math below is production code.
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('  function hierarchyWorldQuaternion('), source.indexOf('  function quaternionEulerDegrees(')), context);
vm.runInContext(source.slice(source.indexOf('  function applyPlayerNeckYawLimit('), source.indexOf('  function setHeadAimTarget(')), context);
context.window = { PerpRotation: { clampedNeckYaw() { throw new Error('Directed gaze must bypass the camera-facing clamp'); } } }; // Detects late render overrides that previously turned heads away.
vm.runInContext(fs.readFileSync('docs/js/rig-transform-layers.js','utf8'),context);
vm.runInContext(source.slice(source.indexOf('  function setHeadAimTarget('), source.indexOf('  // Diagnostics only.')), context);
for (let i = 0; i < 8; i++) {
  const yaw = i*Math.PI/4; // Every compass heading must preserve aim under a thirty-degree lean and additional roll.
  root.quaternion = eulerQ(Math.PI/6,yaw,0.12);
  parent.quaternion = eulerQ(0,0.15,0);
  for (const source of ['interaction-ray', 'fishing-water', 'npc-dialogue']) {
    const water = source === 'fishing-water'; // Dialogue uses the same camera-free aim with an anatomical range.
    root.quaternion = eulerQ(Math.PI/6,yaw + (water ? -152*Math.PI/180 : 0),0.12); // Reproduces fishing's authored backward torso twist.
    const point = new V(Math.sin(yaw)*8,water ? 0.35 : 2.1,Math.cos(yaw)*8); // Fishing looks down at the selected water surface.
    assert(context.setHeadAimTarget(point,source,source === 'npc-dialogue' ? 65 : 180,source === 'npc-dialogue' ? 45 : 180));
    const before = neck.rotation.clone(), undo = [], debug = {}; // Captures gameplay pose before temporary render compensation.
    context.applyPlayerHeadAim(undo,debug);
    assert.equal(context.window.ActorRigCompositor.getDebug().activeRenderPoses,1,'render gaze is a compositor-owned quaternion');
    if (water) { context.applyPlayerNeckYawLimit(debug, {}); assert.equal(debug.neckYaw.waterTargetLocked, true); }
    if (source === 'npc-dialogue') {
      context.applyPlayerNeckYawLimit(debug, {});
      assert.equal(debug.neckYaw.source, 'npc-dialogue');
    }
    const worldQ = new Q().multiply(root.quaternion).multiply(parent.quaternion).multiply(eulerQ(neck.rotation.x,neck.rotation.y,neck.rotation.z)); // Actual displayed head orientation.
    const actual = new V(0,0,1).applyQuaternion(worldQ);
    const expected = new V().copy(point).sub(neck.getWorldPosition(new V())); // Desired ray from the neck after body lean/translation.
    const length = Math.sqrt(expected.lengthSq());
    assert(Math.hypot(actual.x-expected.x/length,actual.y-expected.y/length,actual.z-expected.z/length) < 1e-10);
    assert.strictEqual(debug.headAim.source,source);
    undo.reverse().forEach(fn => fn());
    assert.equal(context.window.ActorRigCompositor.getDebug().activeRenderPoses,0);
    assert.deepStrictEqual([neck.rotation.x,neck.rotation.y,neck.rotation.z,neck.rotation.order],[before.x,before.y,before.z,before.order],'temporary counter-lean is restored after each draw');
  }
}
// Body transfer is progressive and symmetric; the final world ray remains exact.
const budget = 75*Math.PI/180;
assert.equal(context.dialogueYawTransfer(0,budget),0);
assert.equal(context.dialogueYawTransfer(40*Math.PI/180,budget),0);
assert(Math.abs(context.dialogueYawTransfer(150*Math.PI/180,budget)-budget)<1e-10);
assert(Math.abs(context.dialogueYawTransfer(-150*Math.PI/180,budget)+budget)<1e-10);
const actualTransfer = context.transferPlayerDialogueYaw; // Stub only the scene-graph body application.
let transfers = 0;
context.transferPlayerDialogueYaw = (yaw,undo) => {
  const before=root.quaternion.clone();undo.push(()=>{root.quaternion=before;});
  root.quaternion=eulerQ(0,yaw,0).multiply(root.quaternion);transfers+=yaw;return true;
};
root.quaternion=new Q();parent.quaternion=new Q();
const steepBehind=new V(0,12,-2);
context.setHeadAimTarget(steepBehind,'npc-dialogue',75,5);
const turnUndo=[],turnDebug={};context.applyPlayerHeadAim(turnUndo,turnDebug);
assert(Math.abs(transfers)>0,'body follows a target behind the character');
assert(Math.abs(turnDebug.headAim.yawDeg)<=75+1e-8,'neck no longer absorbs the whole horizontal turn');
assert(Math.abs(turnDebug.headAim.pitchDeg)>45,'vertical look is unrestricted');
const actualTurn=new V(0,0,1).applyQuaternion(root.quaternion.clone().multiply(eulerQ(neck.rotation.x,neck.rotation.y,0)));
const expectedTurn=new V().copy(steepBehind).sub(neck.getWorldPosition(new V()));const turnLength=Math.sqrt(expectedTurn.lengthSq());
assert(Math.hypot(actualTurn.x-expectedTurn.x/turnLength,actualTurn.y-expectedTurn.y/turnLength,actualTurn.z-expectedTurn.z/turnLength)<1e-10);
turnUndo.reverse().forEach(fn=>fn());assert.equal(root.quaternion.y,0,'temporary body yaw restores');
context.transferPlayerDialogueYaw=actualTransfer;
// Dialogue uses actual live face-to-face coordinates after render-only body transforms.
root.quaternion=new Q();parent.quaternion=new Q();
const faceOrigin=new V(.2,1.8,.1);let liveTarget=new V(1,2.1,4);
const faces={origin:()=>faceOrigin,target:()=>liveTarget};
context.setHeadAimTarget(new V(0,0,1),'npc-dialogue',65,45,faces);
const faceUndo=[],faceDebug={};context.applyPlayerHeadAim(faceUndo,faceDebug);
assert.deepStrictEqual([faceDebug.headAim.origin.x,faceDebug.headAim.origin.y,faceDebug.headAim.origin.z],[.2,1.8,.1]);
assert.deepStrictEqual([faceDebug.headAim.target.x,faceDebug.headAim.target.y,faceDebug.headAim.target.z],[1,2.1,4]);
const faceActual=new V(0,0,1).applyQuaternion(eulerQ(neck.rotation.x,neck.rotation.y,neck.rotation.z));
const faceExpected=new V().copy(liveTarget).sub(faceOrigin),faceLen=Math.sqrt(faceExpected.lengthSq());
assert(Math.hypot(faceActual.x-faceExpected.x/faceLen,faceActual.y-faceExpected.y/faceLen,faceActual.z-faceExpected.z/faceLen)<1e-10);
faceUndo.reverse().forEach(fn=>fn());liveTarget=null;
const closedUndo=[];context.applyPlayerHeadAim(closedUndo,{});assert.equal(closedUndo.length,0,'detached/closed conversation has no render target');
context.setHeadAimTarget(new V(1,2,4),'fishing-water',180,180,faces);
const fishingUndo=[],fishingDebug={};context.applyPlayerHeadAim(fishingUndo,fishingDebug);
assert.deepStrictEqual([fishingDebug.headAim.origin.x,fishingDebug.headAim.origin.y,fishingDebug.headAim.origin.z],[0,1.4,0],'non-dialogue aim still originates at neck pivot');
fishingUndo.reverse().forEach(fn=>fn());
const busy=context.window.ActorRigCompositor.createAbsoluteSession('authored-gaze');
assert(busy.capture(neck,['quaternion']));
context.setHeadAimTarget(new V(4,2,4));
const rejected=[];
context.applyPlayerHeadAim(rejected,{});
assert.equal(rejected.length,0,'render aim cannot displace authored gaze');
busy.release();
assert.strictEqual(context.setHeadAimTarget({x:NaN,y:0,z:0}),false);
const noAimUndo = []; // Invalid or cleared targets cannot overwrite an independently authored head pose.
context.applyPlayerHeadAim(noAimUndo,{});
assert.strictEqual(noAimUndo.length,0);

let target = 'stale'; // Captures the actual game-to-renderer handoff, including early-return cleanup.
const sharedPoint = {x:0,y:2,z:20}, waterPoint = {x:4.5,y:0.35,z:2.5}; // Distinct targets make camera/raycast drift during fishing detectable.
const gameplay = { window: {PlayerBodyTransformComposer:{setHeadAimTarget(point,source){target={point,source};},resolvedYawDeltaRad:()=>0},Fishing:{state:{active:true,anchorWorld:waterPoint}}},
  playerNeckJoint:{userData:{},rotation:rotation()},player:{angle:0,prone:false},playerMesh:{rotation:{y:0}},
  activeCameraMode:'normal',SHOULDER_SURF_MODE:'shoulder',cutscenePreviewActive:false,dialogueOpen:false,characterViewMode:{enabled:false},sitInteraction:null,
  currentPlayerPerspectiveDirection:()=>({x:0,y:0,z:1}),shoulderPerspectiveFacingAngle:()=>0,currentPlayerPerspectiveTarget:()=>({point:sharedPoint}),
  activeCameraAzimuthRad:()=>0,angleDiff:(a,b)=>a-b }; // Exercises the real updatePlayerHeadAim function and its ownership rules.
vm.createContext(gameplay);
vm.runInContext(game.slice(game.indexOf('      function updatePlayerHeadAim()'),game.indexOf('      // Interactable used by both getInteriorInteractableAt')),gameplay);
gameplay.updatePlayerHeadAim();assert.strictEqual(target.point,waterPoint);assert.strictEqual(target.source,'fishing-water');
gameplay.window.Fishing.state.active=false;
gameplay.updatePlayerHeadAim();assert.strictEqual(target.point,sharedPoint);assert.strictEqual(target.source,'interaction-ray');
for (const key of ['dialogueOpen','cutscenePreviewActive']) {
  gameplay[key]=true;gameplay.updatePlayerHeadAim();assert.strictEqual(target.point,null);gameplay[key]=false;
}
gameplay.player.prone=true;gameplay.updatePlayerHeadAim();assert.strictEqual(target.point,null);gameplay.player.prone=false;
gameplay.characterViewMode.enabled=true;gameplay.updatePlayerHeadAim();assert.strictEqual(target.point,null);
console.log('player head aim: lean compensation and fishing target passed');
