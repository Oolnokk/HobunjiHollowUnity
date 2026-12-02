'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const window={};const ctx={window};
for(const n of ['rig-transform-layers','npc-character-state'])vm.runInNewContext(fs.readFileSync('docs/js/'+n+'.js','utf8'),ctx);
class Q {
 constructor(x=0,y=0,z=0,w=1){this.set(x,y,z,w);this.isQuaternion=true;}
 set(x,y,z,w){Object.assign(this,{x,y,z,w});return this;}
 clone(){return new Q(this.x,this.y,this.z,this.w);}
 copy(q){return this.set(q.x,q.y,q.z,q.w);}
 multiply(q){const a=this.clone();return this.set(a.w*q.x+a.x*q.w+a.y*q.z-a.z*q.y,a.w*q.y-a.x*q.z+a.y*q.w+a.z*q.x,a.w*q.z+a.x*q.y-a.y*q.x+a.z*q.w,a.w*q.w-a.x*q.x-a.y*q.y-a.z*q.z);}
}
const ledger=window.ActorRigCompositor,api=window.NpcCharacterState;
const pivot={quaternion:new Q()},walker={rec:{id:'test'},root:{position:{x:0,y:0,z:0}},_npcRunLeanPivot:pivot,
 alcoholPoseGroup:{position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0}},avatarHeight:1,legs:{group:{visible:true}}};
const near=(a,b)=>assert(Math.abs(a-b)<1e-8);
const other=new Q(Math.sin(.1),0,0,Math.cos(.1));ledger.setQuaternion(pivot,'independent',other);
for(let i=0;i<100;i++)assert(api.setRunLean(walker,.3,.7));
const expected=other.clone().multiply(new Q(Math.cos(.7)*Math.sin(.15),0,-Math.sin(.7)*Math.sin(.15),Math.cos(.15)));
near(pivot.quaternion.x,expected.x);near(pivot.quaternion.z,expected.z);
api.clearRunLean(walker);near(pivot.quaternion.x,other.x);near(pivot.quaternion.z,0);
ledger.clear(pivot,'independent');
let blackout=true;window.HobunjiDrunkGameplayBridge={isNpcBlackedOut:()=>blackout};
ledger.setAxis(walker.alcoholPoseGroup,'other-pose','position','y',.2);
assert(api.update(walker,.016,{surfaceY:()=>0}));
near(walker.alcoholPoseGroup.position.y,.26);near(walker.alcoholPoseGroup.rotation.z,-Math.PI/2);
assert.equal(walker.legs.group.visible,false);
const before=ledger.getDebug().writes;api.update(walker,.016,{surfaceY:()=>0});assert.equal(ledger.getDebug().writes,before,'unchanged blackout never rewrites rig');
blackout=false;api.update(walker,.016,{surfaceY:()=>0});near(walker.alcoholPoseGroup.position.y,.2);near(walker.alcoholPoseGroup.rotation.z,0);
assert.equal(walker.legs.group.visible,true);
ledger.clear(walker.alcoholPoseGroup,'other-pose');assert.equal(ledger.getDebug().activeLayers,0);
console.log('NPC run lean and blackout composition/cleanup PASS');
