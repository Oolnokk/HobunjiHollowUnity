'use strict';
// Real Three.js transforms, actual shipped GLB vertex data, and the shared
// attachment/shoulder runtime. No browser or renderer is needed.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const read=path=>fs.readFileSync(path,'utf8');
const keys=['feline','sloth','parrot','pachyderm']; // Every shipped hand mesh.
const assets=Object.fromEntries(keys.map(k=>[k,'docs/assets/models/hands/hand_'+k+'.glb']));
const host={location:{href:'https://example.test/docs/index.html',pathname:'/index.html'}};
new Function('window','self',read('docs/vendor/three/three.global.min.js'))(host,host);
const THREE=host.THREE;
const models={};
const geometry={};
for(const key of keys){
  const bytes=fs.readFileSync(assets[key]);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  assert.equal(view.getUint32(0,true),0x46546c67);
  const len=view.getUint32(12,true);
  const json=JSON.parse(String.fromCharCode(...bytes.subarray(20,20+len)));
  const bin=28+len;
  const scene=new THREE.Group();
  const vertices=[];
  for(const primitive of json.meshes[0].primitives){
    const accessor=json.accessors[primitive.attributes.POSITION],buffer=json.bufferViews[accessor.bufferView];
    const positions=new Float32Array(accessor.count*3);
    for(let i=0;i<accessor.count;i++){
      const at=bin+(buffer.byteOffset||0)+(accessor.byteOffset||0)+i*(buffer.byteStride||12);
      for(let axis=0;axis<3;axis++)positions[i*3+axis]=view.getFloat32(at+axis*4,true);
      vertices.push(new THREE.Vector3(...positions.subarray(i*3,i*3+3)));
    }
    const mesh=new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(positions,3)),new THREE.MeshBasicMaterial());
    scene.add(mesh);
  }
  geometry[key]={scene,vertices};
  models[key]={glb:'assets/models/hands/hand_'+key+'.glb',scale:key==='parrot'?2.775:1.85,mirrorX:key!=='parrot'};
}
THREE.GLTFLoader=class{load(url,done){const key=keys.find(k=>url.includes('hand_'+k+'.glb'));done({scene:geometry[key].scene});}};
host.HobunjiHandModelProfiles={data:{models,handHeightFraction:.12},modelKeyForSpecies:k=>k,speciesScaleFor:()=>1};
host.HOBUNJI_ATTACHMENT_RIG_PROFILES={characters:{}};
host.HOBUNJI_ATTACHMENT_RIG_MATH={characterPosteriorY:()=>.15};
host.HobunjiCharacterRigScale={installPartScaleAxes(T,node){
  const old=node.updateMatrix,scale=new T.Matrix4().makeScale(.9,1.1,.85);
  node.updateMatrix=function(){old.call(this);this.matrix.premultiply(scale);this.matrix.setPosition(this.position);};
}};
const document={currentScript:null,createElement(){return {getContext(){return {fillRect(){}}}}}};
class Image{} // Texture placeholders remain loaded; no image request in the test.
const logger={warn(){},log(){}};
const load=path=>new Function('window','document','location','Image','URL','console',read(path))(host,document,host.location,Image,URL,logger);
load('docs/js/procedural-hand-attachments.js');
load('docs/js/procedural-hand-scale-free-world.js');
load('docs/js/procedural-hand-shoulder-aim.js');
const api=host.ProceduralHandAttachments;
const near=(a,b,label)=>assert(a.distanceTo(b)<1e-6,label+': '+a.toArray()+' vs '+b.toArray());
async function main(){
  for(const key of keys){
    const cap=api.wristLandmarks[key];
    const raw=new THREE.Vector3(cap.x,cap.y,cap.z);
    assert(geometry[key].vertices.filter(v=>v.distanceTo(raw)<.00002).length>=10,key+' cap is the actual repeated center of a mesh triangle fan');
    const bounds=new THREE.Box3().setFromObject(geometry[key].scene);
    assert(Math.abs(bounds.max.y-bounds.min.y-cap.height)<1e-6,key+' asset height matches preload normalization');
    const outer=new THREE.Group(),parent=new THREE.Group(),avatar=new THREE.Group();
    outer.scale.set(1.3,.8,1.1);outer.rotation.y=.6;outer.add(parent);
    parent.rotation.set(.16,-.4,.1);parent.position.set(.3,-.2,.4);parent.add(avatar);
    avatar.userData={portraitModelHeight:1,portraitModelWidth:1,portraitScaleMultiplier:1,portraitVerticalPlacementRatio:.5,handAttachY:.15};
    host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[key+'::male']={
      anatomy:{portraitScale:1,portraitVerticalPlacementRatio:.5,armLengthHeightPercentOffset:0},
      resolvedPosteriorPosition:{y:.15},posteriorRule:{heightPercentFromFloor:15},
      anchors:{leftHandShoulder:{position:{x:.2,y:.8,z:0}},rightHandShoulder:{position:{x:-.2,y:.8,z:0}}},
    };
    const rig=api.attach(THREE,parent,{avatarRoot:avatar,speciesId:key,gender:'male',modelHeight:1,handAttachY:.15});
    await rig.refreshModelProfile(); // Replace placeholder with a clone of the real asset geometry.
    rig.useIdlePose();
    const calibration={position:{x:.012,y:-.035,z:.022},rotationDeg:{pitch:12,yaw:180,roll:-7}};
    for(const side of ['right','left']){
      const socket=rig.group.getObjectByName(side+'_hand_socket');
      const visual=rig.group.getObjectByName(side+'_hand_visual');
      const shoulder=rig.shoulderPositionLocal(side,new THREE.Vector3());
      const restOffset=rig.copyNeutralWristOffsetLocal(side,new THREE.Vector3());
      const reference=new THREE.Vector3(shoulder.x,.15,0).add(restOffset);
      assert(Math.abs(rig.armLengthForSide(side)-reference.distanceTo(shoulder))<1e-8,key+' neutral reach is measured to the cap');
      for(const weight of side==='left'?[1,.45]:[1]){
        rig.useIdlePose();outer.updateMatrixWorld(true);
        const pos=parent.localToWorld(new THREE.Vector3(side==='right'?-.22:.18,.47,.24));
        const rot=outer.quaternion.clone().multiply(parent.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(.4,.8,-.3)));
        const predicted=rig.predictWristLocal(side,pos,rot,calibration,weight,new THREE.Vector3());
        assert(predicted,key+' prospective wrist exists');
        rig.placeHandWorld(side,pos,rot,calibration,weight);
        outer.updateMatrixWorld(true);
        const actual=rig.copyWristLocal(side,new THREE.Vector3());
        near(predicted,actual,key+' predicted vs rendered '+side+' weight '+weight);
        const meshPoint=visual.children[0].localToWorld(raw.clone());
        near(actual,parent.worldToLocal(meshPoint),key+' wrist is real calibrated mesh cap');
        if(weight===1)near(socket.position,parent.worldToLocal(pos.clone()),key+' grip translation remains exactly authored');
      }
    }
    rig.dispose();
  }
  console.log('All four hand assets: actual cap vertex, neutral arm length, mirror and scale transforms, and prospective/live wrist parity passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
