'use strict';
// Exercise the actual procedural leg contact transform with and without the
// Headtaker's opt-in extended reach. No canvas, GPU, or Unity required.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const legSource = fs.readFileSync('docs/js/procedural-leg-animation.js', 'utf8');
const headtakerSource = fs.readFileSync('docs/js/combat/combat-maskbound-headtaker.js', 'utf8');
const start = legSource.indexOf('    function applyWorldFootTargets(targets,footWorldQuaternion=null,allowExtendedReach=false,allowDeepFold=false) {');
const end = legSource.indexOf('    function setExternalFootTargets(', start); // Stop at the next function, not the relocated contact state declarations.
assert(start >= 0 && end > start, 'extract the real external foot-target solver');
assert(legSource.includes('applyWorldFootTargets(externalFootTargets, null, externalFootExtendedReach, externalFootDeepFold)'), 'runtime forwards the special reach flag and the separate deep-fold option');
assert(legSource.includes('externalFootExtendedReach = !!(externalFootTargets && options?.allowExtendedReach)'), 'disabling external foot IK also resets extended reach');
assert(headtakerSource.includes('legs.setExternalFootTargets(feet, { allowExtendedReach: true })'), 'only Headtaker explicitly requests longer contact reach');
const functionSource = legSource.slice(start, end);

class Vector3 {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  copy(p){return this.set(p.x,p.y,p.z);}
  clone(){return new Vector3(this.x,this.y,this.z);}
  sub(p){this.x-=p.x;this.y-=p.y;this.z-=p.z;return this;}
  add(p){this.x+=p.x;this.y+=p.y;this.z+=p.z;return this;}
  multiplyScalar(n){this.x*=n;this.y*=n;this.z*=n;return this;}
  distanceTo(p){return Math.hypot(this.x-p.x,this.y-p.y,this.z-p.z);}
  applyEuler(){return this;}
}
class Quaternion {
  copy(){return this;}
  invert(){return this;}
  multiply(){return this;}
}
class Euler {
  set(){return this;}
}
const THREE={Vector3,Quaternion,Euler};
const targets={left:new Vector3(-.2,-1.5,1.1),right:new Vector3(.2,-1.5,1.1)};
const measured=[];
const makeChain=()=>({
  hip:{position:new Vector3()},
  thigh:{position:new Vector3(),quaternion:new Quaternion()},
  calf:{position:new Vector3(),quaternion:new Quaternion(),userData:{},
    getWorldQuaternion(out){return out;}},
});
const leftChain=makeChain(),rightChain=makeChain();
const state={
  disposed:false, left:{position:new Vector3(),quaternion:new Quaternion()},
  right:{position:new Vector3(),quaternion:new Quaternion()},
  leftContactY:-.5,rightContactY:-.5,
  leftTarget:new Vector3(),rightTarget:new Vector3(),
};
const fakeWindow={LegBones:{solveTwoBoneLeg(_three,{foot,foldMaxLength}){
  measured.push({foot:foot.clone(),foldMaxLength});
  return {thighQuaternion:new Quaternion(),calfLocalQuaternion:new Quaternion(),thighLength:.25,calfLength:.25};
}}};
const makeFn=new Function('THREE','state','root','legChains','pairedFootLocal','pairedBend','pairedForward','legBend','posteriorY','pairedFootRotation','applyBoneGuideTransforms','window','worldQuaternionWithoutScale','prepareLegSolve','publishSolvedLegPose',
  'let pairedBendInternal=pairedBend;'+functionSource.replace('pairedBend ||=', 'pairedBendInternal ||=').replace('pairedBend.set(', 'pairedBendInternal.set(')+
  '\nreturn applyWorldFootTargets;');
const apply=makeFn(THREE,state,{updateWorldMatrix(){},worldToLocal(p){return p;}},
  {left:leftChain,right:rightChain},new Vector3(),null,new Vector3(),
  {left:{x:0,z:0},right:{x:0,z:0}},0,new Quaternion(),()=>{},fakeWindow,(node,out)=>node.getWorldQuaternion(out),
  ()=>{},()=>{}); // Only the isolated function is extracted; its compositor lifecycle helpers are exercised by the full rig tests.
assert.equal(apply(targets,null,false),true);
assert(measured.every(({foot})=>Math.hypot(foot.x,foot.y,foot.z) <= .5+.001), 'ordinary legs retain their walking reach cap');
measured.length=0;
assert.equal(apply(targets,null,true),true);
assert.equal(measured.length,2);
assert(Math.abs(measured[0].foot.distanceTo(targets.left))<1e-8,'left foot reaches exact surface');
assert(Math.abs(measured[1].foot.distanceTo(targets.right))<1e-8,'right foot reaches exact surface');
measured.length = 0;
const closeTargets={left:new Vector3(-.04,-.03,.02),right:new Vector3(.04,-.03,.02)}; // Posterior-straddle knee fold stays within normal fixed bone reach.
assert.equal(apply(closeTargets,null,false,true),true);
assert(measured.every(({foot})=>Math.hypot(foot.x,foot.y,foot.z)<.25),
  'spouse-only deep fold can plant toes near the hip without triggering Headtaker extended-reach behavior');
// The owner-local mask must never obscure an exact grapple contact.
assert(legSource.includes('(externalFootTargets && externalFootExtendedReach)'), 'render hook opts out of pants coverage on exact contacts');
const pushStart=legSource.indexOf('    const PANTS_FOOT_UNDER_COS');
const pushEnd=legSource.indexOf('    const childLimbMetadata =',pushStart);
assert(pushStart>0 && pushEnd>pushStart,'read the actual foot render hook');
const makePush=new Function('THREE','state','externalFootTargets','externalFootExtendedReach','window',
  legSource.slice(pushStart,pushEnd)+'; return installFootDepthPush;');
let stamps=0,releases=0;
const win={PantsGarmentRenderer:{beginFootOcclusion(){stamps++;return true;},finishFootOcclusion(){releases++;}}};
const matrix=(x,y,z)=>({elements:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1])});
const makeFoot=()=>({name:'left_foot',traverse(cb){cb(this)},isMesh:true,userData:{},onBeforeRender(){},onAfterRender(){},
  matrixWorld:matrix(0,0,1),parent:{matrixWorld:matrix(0,1,1)}});
const perspectiveCamera={isPerspectiveCamera:true,matrixWorld:matrix(0,2,4)};
const renderState={pantsFootOcclusion:{ready:true,mesh:{parent:{},visible:true,material:{visible:true}}}};
const fakeFoot=makeFoot();
makePush({},renderState,{left:targets.left,right:targets.right},true,win)(fakeFoot);
fakeFoot.onBeforeRender({}, {}, perspectiveCamera, {}, {});
assert.equal(stamps,0,'grapple never submits owner mask');
fakeFoot.onAfterRender();
const walkFoot=makeFoot();
makePush({},renderState,null,false,win)(walkFoot);
walkFoot.onBeforeRender({}, {}, perspectiveCamera, {}, {});
assert.equal(stamps,1,'ordinary walking requests owner mask');
assert.equal(walkFoot.matrixWorld.elements[14],1,'foot depth stays physical');
walkFoot.onAfterRender();
assert.equal(releases,1,'walking draw releases its borrowed mask');
console.log('PASS Headtaker feet reach spine/shoulder portrait contacts, bypass pants occlusion; ordinary gait unchanged');
