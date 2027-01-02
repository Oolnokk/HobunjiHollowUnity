'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
const data=JSON.parse(read('docs/config/furniture-authored/tnakatong.json')); // Actual author export.
let now=1000; // Deterministic sounded-note timestamps.
const ctx={console,URL,location:{href:'https://example.test/docs/index.html',pathname:'/docs/index.html'},document:{readyState:'loading',currentScript:{src:'https://example.test/docs/js/held-action-animations.js'},write(){}},performance:{now:()=>now,timeOrigin:123456000},fetch:async url=>({ok:url.includes('tnakatong.json'),json:async()=>data})};
ctx.window=ctx;vm.createContext(ctx);
for(const file of ['docs/vendor/three/three.global.min.js','docs/js/held-action-animations.js'])vm.runInContext(read(file),ctx);
const T=ctx.THREE;
T.TextureLoader.prototype.load=function(){return new T.Texture();}; // Decode not needed to validate authored geometry.
ctx.Image=class {set src(value){this.path=value;}}; // Surface renderer assigns real materials and UVs; no browser canvas in Node.
for(const file of ['docs/js/procedural-furniture.js','docs/js/furniture-surface-png-runtime.js','docs/js/authored-furniture-runtime.js','docs/js/tool-material-keys.js','docs/js/tnakatong-style.js','docs/js/tnakatong-instrument.js'])vm.runInContext(read(file),ctx);
const api=ctx.TnakatongInstrument;
(async()=>{
  const holder=new T.Group(), avatar=new T.Group(), root=new T.Group();root.add(holder,avatar);
  const assembly=api.buildAssembly(T);holder.add(assembly);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(api.diagnostics().error,null);
  assert.equal(assembly.userData.mouths.length,8);
  const group=assembly.children[0];
  assert.equal(group.userData.meshById.size,10);
  const tubes=data.parts.filter(p=>p.name.startsWith('Pitch tube')).sort((a,b)=>b.transform.sy-a.transform.sy);
  for(const p of tubes){
    const mesh=group.userData.meshById.get(p.id), geometry=mesh.geometry;
    assert.equal(geometry.getAttribute('position').count,p.segments*24,'inner and outer walls plus two annular rims');
    const ray = new T.Raycaster(new T.Vector3(0,p.transform.sy,0),new T.Vector3(0,-1,0));
    const local = new T.Mesh(geometry,mesh.material);local.updateMatrixWorld();
    assert.equal(ray.intersectObject(local).length,0,'tube centre is open on both ends');
    if(Array.isArray(mesh.material)){
      assert(geometry.groups.length<=mesh.material.length,'one draw group per surface material');
      assert.equal(geometry.index.count,p.segments*24,'batching preserves every vertex');
    }
  }
  const style=ctx.TnakatongStyle, colour=dyes=>style.colours(data,dyes);
  assert.deepEqual(data.parts.map(style.materialOf),['grip','fiber','fiber','fiber','fiber','fiber','fiber','fiber','fiber','grip'],'tubes are fiber, the two hoops leather');
  const red=colour({fiberHex:'#800000'}), plain=colour(null);
  for(const p of data.parts){
    const id=p.id;
    if(style.materialOf(p)==='grip')assert.equal(red.get(id),plain.get(id),'a fiber dye leaves the binding alone');
    else assert(/^#[0-9a-f]{2}0000$/.test(red.get(id)),'tubes take the fiber shade');
  }
  assert.equal(group.userData.meshById.size,data.parts.length);
  const oldHoop=ctx.ProceduralFurniture.buildPartMesh({...tubes[0],hoopProfile:undefined,materialTexture:null});
  assert.equal(oldHoop.geometry.type,'TorusGeometry','legacy recipes are unchanged');
  const placed={}; // The real hand owner receives these world-space contact poses.
  const rig={THREE:T,rig:{placeHandWorld(side,point,rotation){placed[side]={point:point.clone(),rotation:rotation.clone()};}}};
  api.begin();api.applyHolder(holder,assembly,avatar,null);
  api.note({noteIndex:0});api.placeHands(rig,holder,null);
  const palmCentre=side=>new T.Vector3(0,-.23*.108,0).applyQuaternion(placed[side].rotation).add(placed[side].point); // Actual palm landmark, not the wrist.
  const assertPalm=(side,index)=>{
    const target=assembly.userData.mouths[index];
    assert(palmCentre(side).distanceTo(assembly.localToWorld(target.centre.clone()))<1e-6);
    const inward=target.normal.clone().applyMatrix3(new T.Matrix3().getNormalMatrix(assembly.matrixWorld)).normalize().negate();
    assert(new T.Vector3(0,0,-1).applyQuaternion(placed[side].rotation).dot(inward)>.999999,'palm faces directly into the tube');
  };
  const mouth=assembly.localToWorld(assembly.userData.mouths[0].centre.clone());
  assert(palmCentre('left').distanceTo(mouth)<1e-6,'first palm reaches the lowest tube at audio impact');
  assertPalm('left',0);
  now+=10;api.note({noteIndex:7});api.placeHands(rig,holder,null);
  const high=assembly.localToWorld(assembly.userData.mouths[7].centre.clone());
  assert(palmCentre('right').distanceTo(high)<1e-6,'second palm reaches highest tube without canceling first');
  assertPalm('right',7);
  assertPalm('left',0);
  assert.equal(api.diagnostics().notes,2);
  now+=1000;api.placeHands(rig,holder,null);
  assert.equal(api.diagnostics().left,false);assert.equal(api.diagnostics().right,false);
  api.end();assert.equal(api.target(),null);
  api.begin();api.applyHolder(holder,assembly,avatar,null);
  root.rotation.set(.2,.5,-.15);root.scale.set(1.2,.8,1.4);
  api.note({noteIndex:3,strikeAtEpochMs:ctx.performance.timeOrigin+now+100});
  api.placeHands(rig,holder,null);
  assert(api.handProgress('left')<.42,'lookahead does not strike early');
  now+=100;api.placeHands(rig,holder,null);assertPalm('left',3);
  api.end();
  // Test the production hand attachment hierarchy, not the uncalibrated sockets.
  // Supply a simple palm-shaped source mesh; the real loader path creates the
  // mirrored clone, right-hand half-turn, calibration child and socket.
  ctx.document.createElement=()=>({getContext:()=>({fillRect(){}})});
  ctx.HobunjiHandModelProfiles={modelKeyForSpecies:()=> 'feline',speciesScaleFor:()=>1,
    data:{handHeightFraction:.12,models:{feline:{glb:'assets/test-palm.glb',scale:1,mirrorX:true}}}};
  T.GLTFLoader=class {load(_path,done){const scene=new T.Group();scene.add(new T.Mesh(new T.BoxGeometry(.54,1,.1),new T.MeshBasicMaterial()));done({scene});}};
  vm.runInContext(read('docs/js/procedural-hand-attachments.js'),ctx);
  const actualRig=ctx.ProceduralHandAttachments.attach(T,new T.Group(),{speciesId:'mao-ao',modelHeight:.9});
  await actualRig.refreshModelProfile();
  const live={THREE:T,rig:actualRig}; // Every rotation below is read from the installed visual hierarchy.
  const neutral=ctx.HeldActionAnimations.tnakatongPlayLeft.poses.neutral;
  assert.equal(neutral.x,.212);assert.equal(neutral.y,.2220000000000019);assert.equal(neutral.z,-.042);
  assert.equal(neutral.yaw,66.08460740830934);assert.equal(neutral.bodyYaw,-11);
  for(const action of [ctx.HeldActionAnimations.tnakatongPlayLeft,ctx.HeldActionAnimations.tnakatongPlayRight]){
    for(const pose of Object.values(action.poses))assert.deepEqual(pose,neutral,'the instrument stays in the user-authored carry pose');
  }
  root.scale.set(1,1,1);root.rotation.set(.21,.55,-.14);
  api.applyPose(holder,neutral,avatar,null,false);
  for(const calibration of [null,{position:{x:.012,y:-.009,z:.018},rotationDeg:{yaw:180}},
    {position:{x:-.014,y:.011,z:.023},rotationQuaternion:{x:.2,y:.5,z:.1,w:.8}}]){
    for(const side of ['left','right']){
      api.placeHands(live,holder,calibration,{assembly,side,progress:.42,animation:ctx.HeldActionAnimations.tnakatongPlayLeft});
      for(const hand of ['left','right']){
        const visual=actualRig.getHandSocket(hand).getObjectByName(hand+'_hand_visual');
        const model=visual.children[0]; // Actual mirrored GLB clone, after calibration and right twist.
        model.updateWorldMatrix(true,false);
        const index=hand==='left'?1:6,target=assembly.userData.mouths[index];
        const inward=target.normal.clone().applyMatrix3(new T.Matrix3().getNormalMatrix(assembly.matrixWorld)).normalize().negate();
        const face=new T.Vector3(0,0,-1).applyMatrix3(new T.Matrix3().getNormalMatrix(model.matrixWorld)).normalize();
        assert(face.dot(inward)>.999999,hand+' rendered palm faces tube (including the idle hand)');
        if(hand===side)assert(model.localToWorld(new T.Vector3(0,-.23,0)).distanceTo(assembly.localToWorld(target.centre.clone()))<1e-6,hand+' calibrated palm centre meets the rim');
      }
    }
  }
  actualRig.dispose();
  const abandoned=api.buildAssembly(T);api.dispose(abandoned);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(abandoned.children.length,0,'late model load never resurrects disposed preview');
  api.dispose(assembly);
  console.log("T'nakatong: native hollow tube topology, draw grouping, palm impact, overlapping strikes and late-load teardown passed.");
})().catch(error=>{console.error(error);process.exitCode=1;});
