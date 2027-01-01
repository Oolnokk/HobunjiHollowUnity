'use strict';

// Real matrices from the sampled grip timeline into the production dual-copy owner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let THREE;
try { THREE = require('three'); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip - dual-wield attack motion (three not installed)');
  process.exit(0);
}
const load = (path, scope) => vm.runInNewContext(fs.readFileSync('docs/js/' + path + '.js', 'utf8'), scope);
const vec = (x=0,y=0,z=0) => new THREE.Vector3(x,y,z);
const wpos = (mesh,point=vec()) => point.clone().applyMatrix4(mesh.matrixWorld);
const close = (a,b,eps=1e-7) => assert.ok(a.distanceTo(b)<eps, `${a.toArray()} != ${b.toArray()}`);
const poses = { neutral:{dualWield:true}, windup:{dualWield:true}, strike:{dualWield:true} };
const timing = { windupFrac:.2,strikeFrac:.6,holdFrac:.75 };
let now = 0;
const window = { THREE, performance:{now:()=>now}, location:{pathname:'/index.html'}, RuntimeFrameScheduler:{register(){}} };
const scope = { window, location:window.location, URL, document:{getElementById:()=>null}, performance:window.performance };
load('hand-tool-grips',scope);
const grips = window.HobunjiHandToolGrips;
const sample = (p,sequence='attack') => grips.animationGripAt(p,timing,poses,sequence,'dagger');

function weaponFixture(yaw) {
  const scene = new THREE.Scene(), body = new THREE.Group(), holder = new THREE.Group(), visual = new THREE.Group();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial());
  visual.userData.toolPlane = plane; visual.add(plane); holder.add(visual); scene.add(body,holder);
  body.rotation.y=yaw; body.position.set(.4,.8,-.15);
  holder.position.copy(body.position).add(vec(.35,.2,.4).applyQuaternion(body.quaternion));
  holder.quaternion.copy(body.quaternion);
  scene.updateMatrixWorld(true);
  return { scene,body,holder,visual,plane };
}
const p=weaponFixture(.45);
let runtimeGrip=sample(0);
grips.currentDualWieldAnimationState=()=>({
  influence:runtimeGrip.dualWieldInfluence,idleBlend:runtimeGrip.dualWieldIdleBlend,attack:runtimeGrip.dualWieldAttack,
  offhandIdle:runtimeGrip.offhandIdleBlend,source:runtimeGrip.source,
});
window.PlayerBodyTransformComposer={getPlayerMesh:()=>p.body,getPosteriorY:()=>0};
window.ProceduralHandAttachments={gameDeps:{toolHolder:p.holder,playerMesh:p.body,getActiveTool:()=> 'weapon'}};
window.WeaponToolStances={getRuntimeState:()=>({activeSlot:'weapon'})};
let clearanceMode;
window.HeldGroundPose={constrainDualCopies(current,prepareOffhand){clearanceMode=current.mirrorOffhand?'mirror':'both';prepareOffhand?.(current);}};
load('dual-wield-weapon-visuals',scope);
const api=window.HobunjiDualWieldWeaponVisuals;
const step=(progress,time,sequence='attack')=>{
  now=time; runtimeGrip=sample(progress,sequence); p.scene.updateMatrixWorld(true);
  return api.syncNow();
};
const side=vec(1,0,0).applyQuaternion(p.body.quaternion);
const reflect=point=>point.clone().addScaledVector(side,-2*point.clone().sub(p.body.position).dot(side));
let current=step(0,0);
assert.equal(current.mirrorOffhand,true); assert.equal(clearanceMode,'mirror');
for(const point of [vec(-.5,-.5),vec(.5,.5),vec(.5,-.5)])close(wpos(current.offMesh,point),reflect(wpos(current.mainMesh,point)));
const neutralOff=wpos(current.offMesh,vec(.5,.5));
const prevMain=wpos(current.mainMesh);
const handRecord={rig:{copyGripWristBasis(side,out){out.identity();return true;}}};
function sockets(){
  const solve={}; // The production hand driver uses a shared per-rig solve.
  const rawQ=new THREE.Quaternion().setFromEuler(new THREE.Euler(.2,.6,-.1));
  const main=api.transformSocketForHand(handRecord,'right',{position:wpos(p.plane,vec(.1,.03,.02)),quaternion:rawQ},solve);
  const off=api.transformSocketForHand(handRecord,'left',{position:wpos(p.plane,vec(.05,-.02,.03)),quaternion:rawQ},solve);
  api.mirrorPairedWristOrientation(handRecord,solve,main.quaternion,off.quaternion);
  return {main,off};
}
const neutralSockets=sockets();
close(neutralSockets.off.position,reflect(neutralSockets.main.position));

// A tiny step into the windup keeps the actual reflected artwork continuous.
current=step(.0001,10);
assert.equal(current.parallelAttack,true); assert.equal(clearanceMode,'both');
close(wpos(current.offMesh,vec(.5,.5)),neutralOff,.003);
const transitionSockets=sockets();
close(transitionSockets.off.position,neutralSockets.off.position,.003);
assert.ok(1-Math.abs(transitionSockets.off.quaternion.dot(neutralSockets.off.quaternion))<.001,'anatomical wrist orientation stays continuous toward neutral');
assert.ok(current.offRoot.matrixWorld.determinant()>0,'proper rotation through the transition');

// Windup and Strike: the offhand follows the original immediately and the
// main uses the history sample from at least 45 ms earlier.
p.holder.position.x+=.8;
current=step(.2,50);
assert.equal(current.mirrorOffhand,false); assert.equal(current.attackMirrorBlend,0);
close(wpos(current.offMesh),wpos(p.plane,vec(0,0,.075)));
close(wpos(current.mainMesh),prevMain);
const attackSockets=sockets();
close(attackSockets.main.position,wpos(current.mainMesh,vec(.1,.03,.02)));
close(attackSockets.off.position,wpos(current.offMesh,vec(.05,-.02,.03)));
p.holder.position.x+=.4;
current=step(.6,100);
close(wpos(current.offMesh),wpos(p.plane,vec(0,0,.075)));
assert.ok(Math.abs(wpos(current.offMesh).x-wpos(current.mainMesh).x)>.35,'independent delayed main copy');
assert.equal(api.debugSnapshot().parallelAttack,true);

// Recovery returns to exact symmetry; no rest lag or positive-scale clone remains.
current=step(.9999,150);
const almost=wpos(current.offMesh,vec(.5,.5));
current=step(1,200);
assert.equal(current.parallelAttack,false); assert.equal(current.mirrorOffhand,true);
close(wpos(current.offMesh,vec(.5,.5)),almost,.005);
close(wpos(current.offMesh,vec(.5,.5)),reflect(wpos(current.mainMesh,vec(.5,.5))));

// Nonattack sequences still mirror even if their grip sampler is in a non-Neutral pose.
current=step(.6,250,'gesture');
assert.equal(current.mirrorOffhand,true); assert.equal(current.parallelAttack,false);

// Quick Throw owns its previous reflected base even if a melee sample overlaps it.
window.BattleTactics={quickThrowGesture:()=>({from:'neutral',to:'strike',t:1})};
window.Combat={deps:{currentWeaponKey:()=> 'dagger'}};
window.RangedWeapons={config:{dagger:{chargePose:{neutral:{},strike:{x:.25}}}}};
current=step(.6,300);
assert.equal(current.quickThrowGesture,true); assert.equal(current.parallelAttack,false);
delete window.BattleTactics;

// Mirrored source sprites (backhand) keep their authored attack facing.
p.visual.scale.x=-1;
current=step(.6,320);
assert.equal(current.parallelAttack,true);
for(const point of [vec(-.5,-.5),vec(.5,.5)])close(wpos(current.offMesh,point),wpos(p.plane,point.clone().add(vec(0,0,.075))));
current=step(1,330);
assert.equal(current.mirrorOffhand,true);
close(wpos(current.offMesh,vec(.5,.5)),reflect(wpos(current.mainMesh,vec(.5,.5))));

// NPC: same sampled grip metadata and actor-local holder, independent of player.
const npc=weaponFixture(-.8);
const record={avatarRoot:npc.body};
npc.body.userData.proceduralHandToolHolder=npc.holder;
npc.body.userData.proceduralHandAnimationGrip=sample(0);
current=api.syncNow(record);
assert.equal(current.mirrorOffhand,true);
npc.body.userData.proceduralHandAnimationGrip=sample(.6);
now=350;
npc.holder.position.x+=.55; npc.scene.updateMatrixWorld(true);
current=api.syncNow(record);
assert.equal(current.parallelAttack,true);
close(wpos(current.offMesh),wpos(npc.plane,vec(0,0,.075)));
assert.equal(api.debugSnapshot().parallelAttack,false,'NPC sampling does not alter local player state');
npc.body.userData.proceduralHandAnimationGrip=sample(1);
current=api.syncNow(record);
assert.equal(current.mirrorOffhand,true);
// Vertical aim can turn the sprite past edge-on to the body's lateral axis while the
// blend is part-way. Neither the offhand weapon nor its wrist may jump there.
delete window.BattleTactics;
const turn = (axis,deg) => new THREE.Quaternion().setFromAxisAngle(axis,deg*Math.PI/180);
p.visual.scale.x=1;
p.plane.rotation.x=-Math.PI/2; // The real held sprite basis: its normal is holder +Y.
handRecord.rig.copyGripWristBasis=(hand,out)=>{ out.identity(); return true; };
let clock=1000;
for(const progress of [.1,.9]){ // Windup and recovery, both part-way blended.
  for(const roll of [-150,-80,0,90]){
    let previous=null;
    for(let deg=-70;deg<=70;deg+=.5){ // The sprite normal's lateral component runs from -0.94 to +0.94.
      p.holder.quaternion.copy(p.body.quaternion).multiply(turn(vec(0,0,1),-deg)).multiply(turn(vec(0,1,0),roll));
      current=step(progress,clock+=100); step(progress,clock+=100); current=step(progress,clock+=100); // Let the main-hand lag settle.
      assert.ok(current.attackMirrorBlend>0&&current.attackMirrorBlend<1);
      const solve={};
      const socket=hand=>api.transformSocketForHand(handRecord,hand,{position:wpos(p.plane),quaternion:p.plane.getWorldQuaternion(new THREE.Quaternion())},solve);
      const main=socket('right'), off=socket('left');
      api.mirrorPairedWristOrientation(handRecord,solve,main.quaternion,off.quaternion);
      const now={corner:wpos(current.offMesh,vec(.5,.5)),wrist:off.quaternion.clone()};
      if(previous){
        assert.ok(previous.corner.distanceTo(now.corner)<.05,`offhand jumps at ${progress}/${roll}/${deg}: ${previous.corner.distanceTo(now.corner)}`);
        assert.ok(previous.wrist.angleTo(now.wrist)<.1,`wrist jumps at ${progress}/${roll}/${deg}: ${previous.wrist.angleTo(now.wrist)}`);
      }
      previous=now;
    }
  }
}
console.log('dual wield attack motion: exact neutral reflection, planar blend, clone lag, recovery, Quick Throw and per-actor parity PASS');
