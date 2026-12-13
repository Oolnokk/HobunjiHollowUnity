'use strict';
// The three one-shot helpers align actual mount axes, including under non-uniform hand scaling.
const assert=require('node:assert/strict'),fs=require('node:fs');
let THREE;
try{THREE=require('three');}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;console.log('skip - shield forearm alignment (three not installed)');process.exit(0);}
(async()=>{
  const scene=new THREE.Group(),frame=new THREE.Group(),socket=new THREE.Group(),hand=new THREE.Group(),shield=new THREE.Group();
  scene.add(frame);frame.add(socket);socket.add(hand);
  frame.rotation.set(.2,-.7,.3);frame.scale.set(.7,1.3,1.1);socket.rotation.set(.4,.6,-.1);hand.rotation.set(-.3,.2,.5);hand.scale.set(.9,1.2,.8);
  const calibration={x:0,y:0,z:.045,pitch:31,yaw:45,roll:11,scale:1};
  const wrist=new THREE.Vector3(.03,.2,.06),elbow=new THREE.Vector3(.17,-.04,.3);
  const rig={handVisual:()=>hand,handSocket:()=>socket,getDebug:()=>({shoulderCompass:{sides:{left:{wrist,elbow}}}})};
  const root={HobunjiAttackEditorToolContext:{buildOffhandVisual:async()=>shield,disposeOffhandVisual(){}},HobunjiHandToolGrips:{offhandAttachmentForTool:()=>calibration}};
  new Function('window',fs.readFileSync('docs/js/shield-visuals.js','utf8'))(root);
  const V=root.HobunjiShieldVisuals,record={rig,THREE},state={key:'roundshield',profile:{animation:'hand'},preview:true};
  V.sync(record,state);await Promise.resolve();await Promise.resolve();
  V.sync(record,state);assert.equal(shield.parent,hand);
  for(const axis of ['x','y','z']){
    Object.assign(calibration,{pitch:31,yaw:45,roll:11});
    V.sync(record,state);
    const before=shield.quaternion.clone(),rotation=V.forearmAlignedRotation(axis);
    assert.ok(rotation&&Object.values(rotation).every(Number.isFinite));
    assert.ok(shield.quaternion.angleTo(before)<1e-8,'one-shot solver does not write the live object');
    Object.assign(calibration,rotation);V.sync(record,state);scene.updateMatrixWorld(true);
    const expected=frame.localToWorld(elbow.clone()).sub(frame.localToWorld(wrist.clone())).normalize();
    const unit=new THREE.Vector3(axis==='x'?1:0,axis==='y'?1:0,axis==='z'?1:0);
    const actual=shield.localToWorld(unit).sub(shield.localToWorld(new THREE.Vector3())).normalize();
    assert.ok(actual.dot(expected)>1-1e-8,axis+' axis matches actual forearm under anisotropic scaling');
    assert.equal(calibration.z,.045,'position unchanged');
  }
  assert.equal(V.forearmAlignedRotation('invalid'),null);
  elbow.copy(wrist);assert.equal(V.forearmAlignedRotation('x'),null);
  V.clear();assert.equal(V.forearmAlignedRotation('x'),null);
  console.log('shield forearm alignment: passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
