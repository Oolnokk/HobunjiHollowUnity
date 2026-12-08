#!/usr/bin/env node
'use strict';
// Regression: gameplay's inverse anchor must rotate the CHILD, not its fixed adult preview.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync('docs/tools/furniture-avatar-author/carryable-objects.js','utf8');
const html=fs.readFileSync('docs/tools/furniture-avatar-author/index.html','utf8');
const start=source.indexOf('  function babyPoseIsBack() {'),end=source.indexOf('  function frameHoldingPreview(){',start);
assert(start>=0&&end>start,'the runtime baby preview solver is separately testable');
const portion=source.slice(start,end);
const policyStart=source.indexOf('  const previewActive='),policyEnd=source.indexOf('  // The Attack Editor',policyStart);
assert(policyStart>=0&&policyEnd>policyStart,'extract the actual retained-preview visibility helpers');
const previewPolicy=source.slice(policyStart,policyEnd);
assert.match(source,/id="carryBabyRotate">Rotate Baby<\/button>/,'baby orientation is a mobile button');
assert.match(source,/babyPoseFrame\.add\(babyReference\)/,'baby portrait is parented to gameplay-space pose');
assert.match(source,/babyPoseFrame\.add\(guideRoot\)/,'grip markers share the exact baby-local frame');
assert.match(source,/el\('carryBabyRotate'\)\.onclick=\(\)=>\{babyTransformMode='rotate';select\('baby'\);\}/,
  'Rotate Baby selects the real rotation gizmo');
assert.match(source,/el\('carryBabyMove'\)\.onclick=\(\)=>\{babyTransformMode='translate';select\('baby'\);\}/,
  'Move Baby selects the real translation gizmo');
assert.match(source,/if\(id==='baby'\)setTransformMode\(babyTransformMode\)/,
  'moving/rotating the baby share the actual movable infant gizmo');
assert.match(source,/babyPoseFrame\.position\.sub\(babyAnchorWorld\)/,'baby group follows gameplay posterior mount');
assert.match(source,/babyCarrierScaleFrame\.add\(babyPoseFrame\)/,'infant inherits the same anatomical scale as gameplay');
assert.match(source,/if\(editingBaby\)q\.premultiply\(babyPoseFrame\.quaternion\)/,'preview hands rotate with child pose');
assert.match(source,/if\(id==='baby'\)\{[\s\S]*?authorBabyRotation\(babyRotateProxy\.quaternion\)/,
  'gizmo sends rotation into existing gameplay anchors, without separate baby rotation data');
assert.match(source,/editingBaby=true;babyTransformMode='translate';root\.visible=false;babyReference\.visible=activeEditorMode==='carry';[\s\S]*?select\('baby'\)/,
  'opening baby editor selects the infant itself');
assert.match(html,/carryable-objects\.js\?v=[^"']+/,'editor includes a cache-busted carryable module');

const near=(a,b,epsilon=1e-5)=>Math.abs(a-b)<epsilon;
class Euler{
  constructor(x=0,y=0,z=0,order='XYZ'){this.set(x,y,z,order);}
  set(x,y,z,order='XYZ'){Object.assign(this,{x,y,z,order});return this;}
  setFromQuaternion(q,order='XYZ'){
    assert.equal(order,'XYZ');
    const {x,y,z,w}=q;
    const m11=1-2*(y*y+z*z),m12=2*(x*y-z*w),m13=2*(x*z+y*w),
      m22=1-2*(x*x+z*z),m23=2*(y*z-x*w),m32=2*(y*z+x*w),m33=1-2*(x*x+y*y);
    this.y=Math.asin(Math.max(-1,Math.min(1,m13)));
    if(Math.abs(m13)<.9999999){this.x=Math.atan2(-m23,m33);this.z=Math.atan2(-m12,m11);}
    else{this.x=Math.atan2(m32,m22);this.z=0;}
    this.order=order;return this;
  }
}
class Quaternion{
  constructor(x=0,y=0,z=0,w=1){Object.assign(this,{x,y,z,w});}
  setFromEuler(e){
    const c1=Math.cos(e.x/2),c2=Math.cos(e.y/2),c3=Math.cos(e.z/2),
      s1=Math.sin(e.x/2),s2=Math.sin(e.y/2),s3=Math.sin(e.z/2);
    this.x=s1*c2*c3+c1*s2*s3;
    this.y=c1*s2*c3-s1*c2*s3;
    this.z=c1*c2*s3+s1*s2*c3;
    this.w=c1*c2*c3-s1*s2*s3;return this;
  }
  copy(q){Object.assign(this,{x:q.x,y:q.y,z:q.z,w:q.w});return this;}
  identity(){Object.assign(this,{x:0,y:0,z:0,w:1});return this;}
  invert(){this.x=-this.x;this.y=-this.y;this.z=-this.z;return this;}
  multiply(q){
    const a=this,b=q,x=a.x,y=a.y,z=a.z,w=a.w;
    return Object.assign(this,{x:x*b.w+w*b.x+y*b.z-z*b.y,
      y:y*b.w+w*b.y+z*b.x-x*b.z,z:z*b.w+w*b.z+x*b.y-y*b.x,
      w:w*b.w-x*b.x-y*b.y-z*b.z});
  }
  premultiply(q){return this.copy(new Quaternion().copy(q).multiply(this));}
  toArray(){return [this.x,this.y,this.z,this.w];}
}
class Vector3{
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){Object.assign(this,{x,y,z});return this;}
  copy(v){return this.set(v.x,v.y,v.z);}
  add(v){this.x+=v.x;this.y+=v.y;this.z+=v.z;return this;}
  sub(v){this.x-=v.x;this.y-=v.y;this.z-=v.z;return this;}
  multiplyScalar(v){this.x*=v;this.y*=v;this.z*=v;return this;}
  multiply(v){this.x*=v.x;this.y*=v.y;this.z*=v.z;return this;}
  applyQuaternion(q){
    const v=new Quaternion(this.x,this.y,this.z,0);
    const rot=new Quaternion().copy(q).multiply(v).multiply(new Quaternion().copy(q).invert());
    return this.set(rot.x,rot.y,rot.z);
  }
  toArray(){return [this.x,this.y,this.z];}
}
const T={Euler,Quaternion,Vector3};
const vec=()=>new Vector3(),quat=()=>new Quaternion();
const pose=()=>({
  position:vec(),quaternion:quat(),scale:{x:1,y:1,z:1,set(x,y,z){Object.assign(this,{x,y,z});},setScalar(v){this.set(v,v,v);}},
  updateWorldMatrix(){},
  localToWorld(point){point.multiply(this.scale).applyQuaternion(this.quaternion).add(this.position);return this.parent?this.parent.localToWorld(point):point;},
});
const previewActor=pose(),babyPoseFrame=pose(),babyRotateProxy=pose();
const previewRig=pose(),previewPortraitModel=pose(); // Real preview hierarchy for the opt-in luggage fixture.
previewPortraitModel.parent=previewRig;previewRig.parent=previewActor;
previewPortraitModel.userData={visualCentroidLocalX:.02,visualCentroidLocalY:.31,visualCentroidLocalZ:.01};
previewPortraitModel.position.set(0,.45,0);
babyPoseFrame.parent=pose(); // Model the real scaled carrier parent, not just a translation-only mock.
const previewPosterior=new Vector3(.07,.43,-.04);
const state={selectedType:'carry',selectedId:'baby',carryable:{
  billboardAnchor:{position:{x:.05,y:.017,z:-.14},rotation:{x:0,y:55,z:-20},size:1.25,
    posteriorOffset:{x:.015,y:.025,z:.03}},
  backCarry:{position:{x:.02,y:.04,z:-.14},rotation:{x:0,y:180,z:0},size:.8,
    posteriorOffset:{x:-.02,y:.03,z:0},portraitAnchor:{x:.03,y:-.015,z:.04}},
  handTargets:{
    left:{x:-.11,y:.18,z:.04,rotation:{x:0,y:0,z:0}},
    right:{x:.11,y:.17,z:.04,rotation:{x:0,y:0,z:0}},
  },
}};
const previewPositions=[],visible=[],logged=[];
const previewHands={
  setSideVisible(side,show){visible.push([side,show]);},
  placeHandWorld(side,point,rotation){previewPositions.push({side,position:point.toArray(),quat:rotation.toArray()});},
};
const root=pose();
const window={ProceduralHandAttachments:{modelCalibrationForSpecies:()=>null}};
const flags={editingBaby:true,previewEnabled:true,activeEditorMode:'carry',transformDragging:false};
const make=new Function('THREE','ctx',`
  const {state,previewActor,babyPoseFrame,babyRotateProxy,previewPosterior,previewHands,root,window,flags,logged,previewRig,previewPortraitModel}=ctx;
  const DEG=Math.PI/180;
  const tempRotation=new THREE.Quaternion(),tempOffset=new THREE.Vector3();
  const portraitMountScratch=new THREE.Vector3(); // Mirrors the production editor scratch vector.
  const babyMountWorld=new THREE.Vector3(),babyAnchorWorld=new THREE.Vector3();
  const babyEulerScratch=new THREE.Euler(0,0,0,'XYZ'),babyRotationScratch=new THREE.Quaternion();
  const handLocalEuler=new THREE.Euler(),handLocalQuat=new THREE.Quaternion();
  const handTurn={left:new THREE.Quaternion().setFromEuler(new THREE.Euler(0,Math.PI/2,0)),
    right:new THREE.Quaternion().setFromEuler(new THREE.Euler(0,-Math.PI/2,0))};
  const heldPreview={visible:false},status=s=>logged.push(s),humanize=s=>s;
  let previewEnabled=flags.previewEnabled,activeEditorMode=flags.activeEditorMode,keepCarrierVisible=false;
  let previewSpecies='mao-ao',previewGender='male',furniturePreviewPose=null; // Mutable editor preview settings for the real policy helpers.
  const elbowGuideRoot={visible:true}; // Guide visibility is observable independently of carrier visibility.
  const posteriorMarker={position:new THREE.Vector3()},attachmentMarker={position:new THREE.Vector3()};
  const attachmentLine={geometry:{setFromPoints:()=>{}}};
  let modelH=.9,babyPoseView='anchor',previewSource='runtime-rig';
  let editingBaby=true,transformDragging=false;
  const updateBabyElbowGuides=()=>{}; // This test isolates the held/world pose; bone view is checked separately.
  ${previewPolicy}
  ${portion}
  return {syncHoldingPreview,babyOrientation,authorBabyRotation,authorBabyTranslation,babyPoseIsBack,heldPreview,
    previewActive,posteriorMarker,attachmentMarker,attachmentLine,elbowGuideRoot,
    setMode(mode){activeEditorMode=mode;},setKeep(value){keepCarrierVisible=value;},setEnabled(value){previewEnabled=value;},setFurniturePose(value){furniturePreviewPose=value;},
    setEdit(value){editingBaby=value;},setView(value){babyPoseView=value;},setDragging(value){transformDragging=value;}};
`)(T,{state,previewActor,babyPoseFrame,babyRotateProxy,previewPosterior,previewHands,root,window,flags,logged,previewRig,previewPortraitModel});

function closeVec(actual,expected,label){
  for(const axis of ['x','y','z'])assert(near(actual[axis],expected[axis],1e-4),label+' '+axis+': '+actual[axis]+' vs '+expected[axis]);
}
function sameRotation(actual,expected,label){
  const dot=Math.abs(actual.x*expected.x+actual.y*expected.y+actual.z*expected.z+actual.w*expected.w);
  assert(near(dot,1,1e-5),label+': quaternion dot='+dot);
}
// Held pose: physically position and rotate baby while adult stays put.
make.syncHoldingPreview();
closeVec(previewActor.position,new Vector3(), 'held adult remains at local origin');
sameRotation(previewActor.quaternion,new Quaternion(),'held adult has identity orientation');
const held=state.carryable.billboardAnchor;
sameRotation(babyPoseFrame.quaternion,new Quaternion().setFromEuler(new Euler(0,55*Math.PI/180,-20*Math.PI/180)).invert(),
  'actual baby rotation is the inverse authored mount');
assert(near(babyPoseFrame.scale.x,1/held.size),'baby scale matches gameplay inverse size');
const heldMount=babyPoseFrame.localToWorld(new Vector3(held.position.x,held.position.y,held.position.z));
closeVec(heldMount,new Vector3(previewPosterior.x+.015,previewPosterior.y+.025,previewPosterior.z+.03),
  'baby anchor stays on adult posterior + offset');
assert.equal(previewPositions.length,2,'the infant hand guides drive both preview hands');
const expectedLeft=babyPoseFrame.localToWorld(new Vector3(...['x','y','z'].map(a=>state.carryable.handTargets.left[a])));
assert(previewPositions.some(item=>item.side==='left'&&item.position.every((v,i)=>near(v,expectedLeft.toArray()[i]))),
  'hand follows physical baby-local coordinate frame');

// Direct authored baby quaternion round-trips into gameplay's inverse anchor and back.
const desired=new Quaternion().setFromEuler(new Euler(.23,-.4,.51));
make.authorBabyRotation(desired);
make.syncHoldingPreview();
sameRotation(babyPoseFrame.quaternion,desired,'direct baby gizmo round trips to actual gameplay pose');
closeVec(babyPoseFrame.localToWorld(new Vector3(held.position.x,held.position.y,held.position.z)),
  new Vector3(previewPosterior.x+.015,previewPosterior.y+.025,previewPosterior.z+.03),
  'rotation preserves handoff mount position');
assert.equal(babyRotateProxy.position.y,previewPosterior.y+.025,'gizmo pivot remains on posterior offset');

// Back pose uses back-only fine offsets; held pose must not change.
const heldSaved=JSON.stringify(state.carryable.billboardAnchor.rotation);
state.selectedId='back';make.setView('back');previewPositions.length=0;visible.length=0;
make.syncHoldingPreview();
assert.equal(make.babyPoseIsBack(),true);
assert.equal(previewPositions.length,0,'back carried baby hides front-hand grasp targets');
assert(visible.some(item=>item[1]===false),'back-carry mode hides hand GLBs');
const back=state.carryable.backCarry;
closeVec(babyPoseFrame.localToWorld(new Vector3(back.position.x,back.position.y,back.position.z)),
  new Vector3(previewPosterior.x-.02+.03,previewPosterior.y+.03-.015,previewPosterior.z+.04),
  'back pose uses both offset and portraitAnchor just like gameplay');
state.selectedId='baby';make.authorBabyRotation(new Quaternion().setFromEuler(new Euler(-.35,.8,.15)));
assert.equal(JSON.stringify(state.carryable.billboardAnchor.rotation),heldSaved,'back rotation does not change held orientation');

// Mobile degree inputs operate on the BABY visual quaternion, not the inverse gameplay fields.
const inputs={carryRX:{value:'20'},carryRY:{value:'-34'},carryRZ:{value:'12'},
  carryX:{value:'.22'},carryY:{value:'.47'},carryZ:{value:'.09'}};
let fieldRefreshes=0;
const inputBegin=source.indexOf('  function fromInputs() {'),inputEnd=source.indexOf('  function fromGizmo()',inputBegin);
assert(inputBegin>=0&&inputEnd>inputBegin,'baby degree fields reuse the carry editor input handler');
const fromInputs=new Function('state','babyRotateProxy','babyEulerScratch','DEG','el',
  'authorBabyRotation','authorBabyTranslation','elbowSide','THREE','syncHoldingPreview','renderControls',
  source.slice(inputBegin,inputEnd)+';return fromInputs;')(
    state,babyRotateProxy,new Euler(),Math.PI/180,id=>inputs[id],
    make.authorBabyRotation,make.authorBabyTranslation,()=>null,T,make.syncHoldingPreview,()=>fieldRefreshes++);
fromInputs();
const numericTarget=new Quaternion().setFromEuler(new Euler(20*Math.PI/180,-34*Math.PI/180,12*Math.PI/180));
sameRotation(babyPoseFrame.quaternion,numericTarget,'mobile Pitch/Yaw/Roll describe the visual baby');
closeVec(babyRotateProxy.position,new Vector3(.22,.47,.09),
  'baby numeric X/Y/Z translate the infant mount, not the fixed adult');
closeVec(previewActor.position,new Vector3(),
  'numeric baby translation does not translate the carrier');
assert.equal(fieldRefreshes,1,'mobile numeric edit refreshes the active guide controls');
assert.equal(JSON.stringify(state.carryable.billboardAnchor.rotation),heldSaved,
  'mobile back baby orientation does not modify held pose');

// Nonuniform carrier scale must transform the whole infant, not just its posterior offset.
previewActor.userData={carrierRigScale:{x:.8,y:.75,z:.8}};
state.carryable.referenceCarrierHeight=1.2; // Back mount ratio is .9 / 1.2.
make.syncHoldingPreview();
const target=new Vector3(.19,.35,.08);
make.authorBabyTranslation(target);make.syncHoldingPreview();
closeVec(babyPoseFrame.localToWorld(new Vector3(back.position.x,back.position.y,back.position.z)),target,'scaled and proportioned back anchor round trips to edited position');
closeVec(babyRotateProxy.position,target,'scaled gizmo still follows the actual world mount');
assert.deepEqual([babyPoseFrame.parent.scale.x,babyPoseFrame.parent.scale.y,babyPoseFrame.parent.scale.z],[.8,.75,.8]);
const localOrigin=babyPoseFrame.localToWorld(new Vector3());
const localX=babyPoseFrame.localToWorld(new Vector3(.1,0,0));
const expectedAxis=new Vector3(.1,0,0).multiplyScalar(babyPoseFrame.scale.x).applyQuaternion(babyPoseFrame.quaternion).multiply(babyPoseFrame.parent.scale);
closeVec(localX.sub(localOrigin),expectedAxis,'infant dimensions and rotation inherit nonuniform anatomy');
delete state.carryable.referenceCarrierHeight;delete previewActor.userData;
// Furniture mode must preserve the legacy preview where the object stays still.
make.setEdit(false);state.selectedId='anchor';
const beforePosition=new Vector3(...[held.position.x,held.position.y,held.position.z])
  .sub(new Vector3(previewPosterior.x+.015,previewPosterior.y+.025,previewPosterior.z+.03)
    .multiplyScalar(held.size)
    .applyQuaternion(new Quaternion().setFromEuler(new Euler(held.rotation.x*Math.PI/180,
      held.rotation.y*Math.PI/180,held.rotation.z*Math.PI/180))));
make.syncHoldingPreview();
closeVec(babyPoseFrame.position,new Vector3(),'non-baby editing restores identity guide frame');
closeVec(previewActor.position,beforePosition,'furniture editing retains original adult around stationary furniture');
assert(near(previewActor.scale.x,held.size),'furniture held preview retains scale');
// Non-uniform anatomical scale changes the posterior-relative offsets without
// replacing the inverse authoring transform or moving the furniture itself.
previewActor.userData={carrierRigScale:{x:.8,y:.75,z:.8}};
make.syncHoldingPreview();
const scaledMount=new Vector3(previewPosterior.x+.015*.8,previewPosterior.y+.025*.75,previewPosterior.z+.03*.8);
closeVec(previewActor.localToWorld(new Vector3(scaledMount.x,scaledMount.y,scaledMount.z)),new Vector3(held.position.x,held.position.y,held.position.z),
  'scaled anatomical posterior and offsets still meet the authored furniture anchor');
closeVec(make.attachmentMarker.position,scaledMount,'marker displays the actual scaled posterior offset');
assert(near(previewActor.scale.x,held.size),'anatomy scale must not overwrite the independent inverse mount size');
delete previewActor.userData;
// Portrait-relative luggage uses the painted centroid plus its own clearance, not the hip.
make.setFurniturePose('back');
back.coordinateSpace='portrait-relative';
state.carryable.referenceCarrierHeight=1.2;
previewRig.scale.set(.8,.75,.9);
previewActor.userData={carrierRigScale:{x:.8,y:.75,z:.9}};
previewPortraitModel.scale.set(1.1,.95,1.2);
previewPortraitModel.quaternion.setFromEuler(new Euler(0,.2,0));
make.syncHoldingPreview();
const portraitContact=new Vector3(.02,.31,.01).add(new Vector3(.03,-.015,.04).multiplyScalar(.9/1.2));
closeVec(previewPortraitModel.localToWorld(new Vector3().copy(portraitContact)),new Vector3(back.position.x,back.position.y,back.position.z),
  'portrait-relative clearance and shifted centroid meet the authored furniture anchor');
closeVec(make.attachmentMarker.position,portraitContact.multiply(previewPortraitModel.scale).applyQuaternion(previewPortraitModel.quaternion).add(previewPortraitModel.position).multiply(previewRig.scale),
  'cyan guide uses the same portrait-space contact');
assert(near(previewActor.scale.x,back.size/(.9/1.2)),'portrait luggage preserves height-relative mount size');
delete back.coordinateSpace;delete state.carryable.referenceCarrierHeight;delete previewActor.userData;
previewRig.scale.setScalar(1);previewPortraitModel.scale.setScalar(1);previewPortraitModel.quaternion.identity();
// Retained reference: leaving Carryable preserves the authored pose, not its gizmos.
make.setFurniturePose('back');make.syncHoldingPreview();
const retainedPosition=previewActor.position.toArray(),retainedRotation=previewActor.quaternion.toArray();
make.setMode('parts');make.setKeep(true);make.syncHoldingPreview();
assert.equal(make.heldPreview.visible,true,'retained carrier stays visible outside Carryable');
assert.deepEqual(previewActor.position.toArray(),retainedPosition,'retained reference keeps back mount position');
assert.deepEqual(previewActor.quaternion.toArray(),retainedRotation,'retained reference keeps back mount rotation');
for(const guide of [make.posteriorMarker,make.attachmentMarker,make.attachmentLine,make.elbowGuideRoot])assert.equal(guide.visible,false,'retained reference hides carry guides');
make.setKeep(false);make.syncHoldingPreview();assert.equal(make.heldPreview.visible,false,'retention is opt-in');
make.setMode('carry');make.syncHoldingPreview();assert.equal(make.heldPreview.visible,true,'returning to Carryable automatically shows the reference');
make.setEnabled(false);make.syncHoldingPreview();assert.equal(make.heldPreview.visible,false,'Carryable visibility toggle still works');
make.setMode('parts');make.setKeep(true);make.setEdit(true);assert.equal(make.previewActive(),false,'isolated baby preview cannot leak into other modes');
console.log('PASS inverse gameplay baby rotation, stationary adult, mount pivot, hands, back pose, furniture mode and retained carrier visibility');
