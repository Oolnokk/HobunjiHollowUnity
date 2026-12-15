'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const sandbox={window:{}};
vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/camera-geometry-lab.js','utf8'),sandbox);
const {weights,blend,PRESETS,DEFAULT_PRESET}=sandbox.window.HobunjiCameraGeometryLab;
assert.equal(DEFAULT_PRESET,'stencil');
assert.equal(PRESETS.stencil.geometry,false);assert.equal(PRESETS.stencil.mask,true);
assert.equal(PRESETS.fragment.method,'fragment');
for(const key of ['geometry','shoulder','wing','mask','portrait'])assert.equal(PRESETS.stencil[key],PRESETS.fragment[key],'A/B presets differ only in mask implementation');
assert.equal(PRESETS.raw.mask,false);assert.equal(PRESETS.raw.portrait,false);
assert.equal(PRESETS.game.geometry,true);assert.equal(PRESETS.game.method,'stencil');
assert.equal(PRESETS.tilt.wing,false);assert.equal(PRESETS.deform.shoulder,false);
assert.equal(PRESETS.volumes.volumes,true);assert.equal(PRESETS.volumes.mask,false);assert.equal(PRESETS.volumes.geometry,false);
assert.equal(PRESETS.combined.articulate,true);assert.equal(PRESETS.combined.flatten,true);assert.equal(PRESETS.combined.mask,false);
vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/articulated-wing-preview.js','utf8'),sandbox);
{
  const {weightsAt,lowerContour,patchFlattenShader,visibleFace,faceSign,flattenBothSides,sleeveDistances,sleeveWeight,usedVertices,isSleevePrimitive}=sandbox.window.HobunjiArticulatedWingPreview;
  // Test the shipped GLB, not only synthetic examples. Both materials use
  // the same position accessor, but their indices reference different regions.
  const bytes=fs.readFileSync('docs/assets/models/hands/hand_parrot.glb');
  const jsonLength=bytes.readUInt32LE(12),glb=JSON.parse(bytes.subarray(20,20+jsonLength).toString('utf8'));
  const bin=28+jsonLength;
  function accessor(id){
    const a=glb.accessors[id],v=glb.bufferViews[a.bufferView],offset=bin+(v.byteOffset||0)+(a.byteOffset||0);
    return {a,offset};
  }
  const axis={x:.07548,y:3.21670,z:-.45405},origin={x:0,y:0,z:0};
  const results=glb.meshes[0].primitives.map(primitive=>{
    const {a,offset}=accessor(primitive.attributes.POSITION);
    const p={count:a.count,getX:i=>bytes.readFloatLE(offset+i*12),getY:i=>bytes.readFloatLE(offset+i*12+4),getZ:i=>bytes.readFloatLE(offset+i*12+8)};
    const idx=accessor(primitive.indices),indices=Array.from({length:idx.a.count},(_,i)=>bytes.readUInt16LE(idx.offset+i*2));
    const used=usedVertices(p,{array:indices}),wing=isSleevePrimitive(p,axis,origin,used),distances=sleeveDistances(p,axis,used,origin);
    return {wing,protected:used.filter(i=>sleeveWeight(distances[i])===0).length,affected:used.filter(i=>sleeveWeight(distances[i])>.5).length};
  });
  assert.equal(results.filter(r=>r.wing).length,1,'only the real sleeve primitive is rigged');
  assert(results[1].wing&&results[1].protected>0&&results[1].affected>0,'real sleeve has both protected tips and deformable edge');
  // Points at the arm axis, middle of the sleeve and lowest droop, at the same
  // longitudinal location, must not be confused with upper/lower arm segments.
  const points=[[0,.5,0],[.25,.5,0],[1,.5,0]];
  const pos={count:points.length,getX:i=>points[i][0],getY:i=>points[i][1],getZ:i=>points[i][2]};
  const d=sleeveDistances(pos,{x:0,y:1,z:0});
  assert.equal(d[0],0);assert.equal(d[1],.25);assert.equal(d[2],1);
  assert.equal(sleeveWeight(d[0]),1);assert.equal(sleeveWeight(d[2]),0);
  assert(sleeveWeight(d[1])>0&&sleeveWeight(d[1])<1);
  const mirroredPos={...pos,getX:i=>-points[i][0]};
  assert.deepEqual(Array.from(sleeveDistances(mirroredPos,{x:0,y:1,z:0})),Array.from(d),'mirroring does not change sleeve protection');
  assert(sleeveWeight(.4,.9)>sleeveWeight(.4,.5),'coverage slider widens bone-edge deformation');
  assert.equal(flattenBothSides('front'),false,'front preserves back feathers');assert.equal(flattenBothSides('back'),true,'rear flattens both depth sides');assert.equal(flattenBothSides(null),false);
  assert.equal(visibleFace(.8),'front');assert.equal(visibleFace(-.8),'back');assert.equal(visibleFace(0),null);
  assert.equal(faceSign('front',true),1);assert.equal(faceSign('back',true),-1);assert.equal(faceSign('back',false),1);
  assert.equal(weightsAt(.1)[0],1);assert.equal(weightsAt(.9)[2],1);assert.equal(weightsAt(.9,true)[0],1);
  for(let t=-.2;t<1.2;t+=.01){const w=weightsAt(t);assert(w.every(v=>v>=0&&v<=1));assert(Math.abs(w.reduce((a,b)=>a+b,0)-1)<1e-8);}
  const pixels=new Uint8Array(2*4*4);pixels[(2*2+0)*4+3]=255;pixels[(1*2+1)*4+3]=255;
  const data=lowerContour([{pixels,width:2,height:4}],2);
  assert.equal(data[0],64);assert.equal(data[4],128);assert.equal(data[3],255);
  const mirrored=lowerContour([{pixels,width:2,height:4,repeatX:-1,offsetX:1}],2);
  assert.equal(mirrored[0],128);assert.equal(mirrored[4],64);
  const shader={uniforms:{},vertexShader:'#include <skinning_vertex>'};
  assert.equal(patchFlattenShader(shader,{}),true);assert.match(shader.vertexShader,/hobunjiWingToPlane/);assert.match(shader.vertexShader,/attribute float hobunjiSleeveDistance/);assert.match(shader.vertexShader,/float w = sleeve \* edge.a/);assert.match(shader.vertexShader,/hobunjiFlattenBothSides > 0\.5 \|\| q\.z \* hobunjiFlattenSide > 0\.0/);assert.match(shader.vertexShader,/mix\(q\.z, -hobunjiFlattenSide \* hobunjiFlattenClearance, w\)/);
}
vm.runInNewContext(fs.readFileSync('docs/tools/camera-geometry-lab/overwear-fragment-preview.js','utf8'),sandbox);
{
  const patch=sandbox.window.HobunjiOverwearFragmentPreview.patchFragmentShader;
  const uniforms={hobunjiOverwearMask:{value:null},hobunjiOverwearMaskSize:{value:null},hobunjiOverwearMaskEnabled:{value:0}};
  const shader={uniforms:{},fragmentShader:'void main() {\n#include <clipping_planes_fragment>\n}'};
  assert.equal(patch(shader,uniforms),true);
  assert.equal(shader.uniforms.hobunjiOverwearMaskEnabled,uniforms.hobunjiOverwearMaskEnabled);
  assert.match(shader.fragmentShader,/gl_FragCoord\.xy \/ hobunjiOverwearMaskSize/);
  assert.match(shader.fragmentShader,/discard/);
  assert.equal(patch({uniforms:{},fragmentShader:'void main() {}'},uniforms),false,'unsupported shader falls back');
}
// The runtime effect is shared by the game and every hand preview tool.
const ctx={console,performance:{now:()=>0}};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('docs/js/camera-relative-hand-geometry.js','utf8'),ctx);
const geo=ctx.HobunjiCameraRelativeHandGeometry,THREE=ctx.THREE;
const {shoulderDepth,boundedShoulderDepth,farWingDistance,farWingWeight}=geo;
const close=(a,b)=>assert(Math.abs(a-b)<1e-6,a+' != '+b);
const f={4:[1,2,3,0,0,0,1],5:[3,4,5,0,0,0,2],7:[5,0,0,0,0,0,1]};
close(blend(f,0,0,8,5)[0],1);
close(blend(f,7,0,8,5)[0],1);
close(blend(f,45,0,8,5)[0],2);
close(blend(f,353,0,8,5)[0],1);
close(blend(f,315,0,8,5)[0],3);
close(blend(f,360,0,8,5)[0],1);
close(blend(f,0,30,8,5)[0],.5);
close(blend({},0,0,8,5)[6],1);
for(let y=-720;y<=720;y+=11)for(let p=-90;p<=90;p+=7){
  const w=weights(y,p,40,26);close(w.reduce((a,b)=>a+b[1],0),1);assert(w.every(([k,v])=>k>=0&&k<12&&v>=0&&v<=1));
}
close(shoulderDepth(.02,0,1,.04,15),-.04);
close(shoulderDepth(.02,0,-1,.04,15),.04);
close(shoulderDepth(.02,0,0,.04,15),.02);
assert(Math.abs(shoulderDepth(.02,0,.00001,.04,15)-.02)<1e-6);
assert(Math.abs(shoulderDepth(.02,0,-.00001,.04,15)-.02)<1e-6);
close(boundedShoulderDepth(.20,0,1,.012,15,.035),.165);
close(boundedShoulderDepth(-.20,0,-1,.012,15,.035),-.165);
close(boundedShoulderDepth(0,0,1,.012,15,.035),-.012);
close(boundedShoulderDepth(.20,0,1,.012,15,0),.20);
close(boundedShoulderDepth(.02,0,0,.012,15,.035),.02);
// Far wing: fully weighted vertices never end on the camera side of the portrait.
for(let f=-1;f<=1.0001;f+=.05)for(let d=-.3;d<=.3;d+=.01){
  const out=farWingDistance(d,f,.006,12,1);
  assert(Math.abs(f)<1e-9?Math.abs(out)<1e-9:Math.sign(f)*out<=1e-12,'far wing in front of portrait at facing '+f+' d '+d);
}
close(farWingDistance(.1,1,.006,12,1),-.006);
close(farWingDistance(-.1,1,.006,12,1),-.1);
close(farWingDistance(-.1,-1,.006,12,1),.006);
close(farWingDistance(.1,-1,.006,12,1),.1);
close(farWingDistance(.1,1,.006,12,0),.1);
assert(Math.abs(farWingDistance(.1,1e-6,.006,12,1)-farWingDistance(.1,-1e-6,.006,12,1))<1e-6,'edge-on flatten must be continuous');
close(farWingWeight(.5,.8,1.2),0);close(farWingWeight(1.3,.8,1.2),1);close(farWingWeight(1,.8,1.2),.5);close(farWingWeight(.9,.8,.8),1);
// The lab orbit uses the game's facing deadzone (camera on +Z, perps at ±90°).
{
  const perpSandbox={window:{},THREE:{MathUtils:{degToRad:d=>d*Math.PI/180}},performance:{now:()=>0}};
  perpSandbox.window.THREE=perpSandbox.THREE;
  vm.runInNewContext(fs.readFileSync('docs/js/perp-rotation.js','utf8'),perpSandbox);
  const perp=perpSandbox.window.PerpRotation;perp.init({angleDiff:(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b))});
  const deg=Math.PI/180,state={localPerpsOnly:true},perps=[Math.PI/2,-Math.PI/2];
  close(perp.perpClamp(state,30*deg,perps).effectiveTarget/deg,30);
  close(perp.perpClamp(state,80*deg,perps).effectiveTarget/deg,50);
  close(perp.perpClamp(state,120*deg,perps).effectiveTarget/deg,130);
}
// Shared module on a real three.js rig: portrait plane at the origin facing +Z,
// camera on +Z, left hand free, right hand gripping.
{
  geo.configure({wing:{mode:'band'}});
  const scene=new THREE.Scene(),root=new THREE.Group();scene.add(root);
  const plane=new THREE.Mesh(new THREE.PlaneGeometry(1,2),new THREE.MeshBasicMaterial());root.add(plane);
  root.userData.neckRig={skinnedPlane:plane};
  const group=new THREE.Group();root.add(group);
  const sockets={};
  for(const [side,x] of [['left',-.3],['right',.3]]){const s=new THREE.Group();s.name=side+'_hand_socket';s.position.set(x,.2,.05);s.rotation.set(.3,.2,.1);group.add(s);sockets[side]=s;}
  const bicepRatios={left:0,right:0}; // Independent solved bicep lengths for the two hands.
  const rig={group,handModelKey:'parrot',retractingBicepRatio:side=>bicepRatios[side],handSideIsFree:side=>side==='left',copySolvedShoulderForPreview:(side,out)=>out.set(side==='left'?-.25:.25,.6,.08)};
  const owner=geo.create(THREE,{root,rig});
  const keratin=new THREE.BufferGeometry(),wingGeo=new THREE.BufferGeometry();
  const pts=[];for(let i=0;i<40;i++)pts.push(0,i*.01,.04); // y 0..0.39 in socket space, 4cm in front of the hand
  const attr=new THREE.Float32BufferAttribute(pts,3);keratin.setAttribute('position',attr);wingGeo.setAttribute('position',attr);
  keratin.setIndex([0,1,2,3,4,5]); // Digits reach y=.05; the rest is wing.
  const kMat=new THREE.MeshBasicMaterial();kMat.userData.hobunjiHandRole='keratin';
  const visual=new THREE.Group();visual.add(new THREE.Mesh(keratin,kMat));
  const wingMesh=new THREE.Mesh(wingGeo,new THREE.MeshBasicMaterial());wingMesh.userData.hobunjiPortraitOccludedWingLayer=true;visual.add(wingMesh);
  sockets.left.add(visual);owner.attach(visual);
  const rightVisual=visual.clone();
  for(const mesh of rightVisual.children)mesh.geometry=mesh.geometry.clone();
  const rightWing=rightVisual.children[1],rightAttr=rightWing.geometry.getAttribute('position');
  sockets.right.add(rightVisual);owner.attach(rightVisual);
  const camera=new THREE.PerspectiveCamera(40,1,.01,100);camera.position.set(.3,.4,3);camera.lookAt(0,0,0);
  scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
  const pivot=new THREE.Vector3().setFromMatrixPosition(sockets.left.matrixWorld);
  const before=wingMesh.matrixWorld.clone();
  assert.equal(geo.beforeHandDraw(wingMesh,rig,'left',camera,scene),true,'free hand is tilted');
  const tilted=wingMesh.matrixWorld.clone(),q=new THREE.Quaternion(),q0=new THREE.Quaternion();
  tilted.decompose(new THREE.Vector3(),q,new THREE.Vector3());before.decompose(new THREE.Vector3(),q0,new THREE.Vector3());
  const angle=q.angleTo(q0)*180/Math.PI;
  assert(angle>.01&&angle<=10+1e-6,'tilt is non-zero and capped at maxTilt: '+angle);
  // The wrist pivot is a fixed point of the tilt: the pose's wrist never moves.
  const wrist=new THREE.Vector3().copy(pivot).applyMatrix4(new THREE.Matrix4().copy(before).invert()).applyMatrix4(tilted);
  assert(wrist.distanceTo(pivot)<1e-6,'tilt rotates about the wrist');
  geo.afterHandDraw(wingMesh);
  assert(wingMesh.matrixWorld.equals(before),'tilt is restored exactly after the draw');
  const rightMesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());sockets.right.add(rightMesh);scene.updateMatrixWorld(true);
  assert.equal(geo.beforeHandDraw(rightMesh,rig,'right',camera,scene),false,'a gripping hand is never tilted');
  // Far wing: scene.onBeforeRender (installed by create) moves the far end behind the plane.
  assert.equal(typeof scene.onBeforeRender,'function');
  scene.onBeforeRender(null,scene,camera,null);
  const world=new THREE.Vector3(),tilt=geo.tiltFor(rig,'left',camera);assert(tilt.valid);
  const matrix=new THREE.Matrix4().copy(wingMesh.matrixWorld);
  geo.beforeHandDraw(wingMesh,rig,'left',camera,scene);matrix.copy(wingMesh.matrixWorld);geo.afterHandDraw(wingMesh);
  let behind=0;
  for(let i=0;i<attr.count;i++){
    world.fromBufferAttribute(attr,i).applyMatrix4(matrix);
    if(i>=20)assert(world.z<=-.006+1e-6,'fully weighted wing vertex '+i+' behind the portrait: '+world.z);
    if(world.z<0)behind++;
  }
  for(let i=0;i<6;i++)assert.equal(attr.getZ(i),Math.fround(.04),'digits (below the keratin top) keep their modelled shape');
  assert(behind>=20);
  // A long retracting bicep bypasses only its own hand, including the stencil hand-off.
  const threshold=geo.getSettings().bicepThresholdRatio;
  bicepRatios.left=threshold+.01;
  scene.onBeforeRender(null,scene,camera,null);
  assert.equal(geo.beforeHandDraw(wingMesh,rig,'left',camera,scene),false);
  assert.equal(geo.geometricOverwearOcclusion(root,wingMesh),false);
  assert.equal(geo.geometricOverwearOcclusion(root,rightWing),true);
  for(let i=0;i<attr.count;i++)assert.equal(attr.getZ(i),Math.fround(.04),'long bicep restores source vertices');
  assert(rightAttr.getZ(39)!==Math.fround(.04),'other hand keeps its wing correction');
  bicepRatios.left=threshold-.01;bicepRatios.right=threshold+.01;
  scene.onBeforeRender(null,scene,camera,null);
  assert.equal(geo.beforeHandDraw(wingMesh,rig,'left',camera,scene),true,'retracting below the threshold immediately restores tilt');
  geo.afterHandDraw(wingMesh);
  assert(attr.getZ(39)!==Math.fround(.04),'left wing resumes correction');
  assert.equal(rightAttr.getZ(39),Math.fround(.04),'right wing now restores its source');
  assert.equal(geo.geometricOverwearOcclusion(root,rightWing),false);
  bicepRatios.right=0;bicepRatios.left=0;
  // Overwear mode with nothing worn: nothing flattens (the source shape is kept).
  geo.configure({wing:{mode:'overwear'}});scene.onBeforeRender(null,scene,camera,null);scene.onBeforeRender(null,scene,camera,null);
  for(let i=0;i<attr.count;i++)assert.equal(attr.getZ(i),Math.fround(.04),'no overwear: the wing keeps its modelled shape');
  geo.configure({wing:{mode:'band'}});scene.onBeforeRender(null,scene,camera,null);
  assert(attr.getZ(39)!==Math.fround(.04),'band mode still flattens the whole far end');
  // The developer switch restores original wing vertices and bypasses only parrot tilt.
  ctx.DevTestingSwitchbox={flags:{noKenkariSpecials:true}};
  scene.onBeforeRender(null,scene,camera,null);
  assert.equal(geo.beforeHandDraw(wingMesh,rig,'left',camera,scene),false);
  assert.equal(geo.geometricOverwearOcclusion(root),false);
  for(let i=0;i<attr.count;i++)assert.equal(attr.getZ(i),Math.fround(.04),'dev bypass restores source vertices');
  rig.handModelKey='human';
  assert.equal(geo.beforeHandDraw(wingMesh,rig,'left',camera,scene),true,'non-parrot camera tilt is unchanged');
  geo.afterHandDraw(wingMesh);
  rig.handModelKey='parrot';delete ctx.DevTestingSwitchbox;
  scene.onBeforeRender(null,scene,camera,null);
  assert(attr.getZ(39)!==Math.fround(.04),'normal wing flattening resumes');
  geo.configure({enabled:false});scene.onBeforeRender(null,scene,camera,null);
  for(let i=0;i<attr.count;i++)assert.equal(attr.getZ(i),Math.fround(.04),'disabling restores the source vertices');
  const restored=geo.inspectWingVertices(rig);
  assert.equal(restored.left.changed,0,'lab detects exact source restoration on left');
  assert.equal(restored.right.changed,0,'lab detects exact source restoration on right');
  assert.equal(restored.left.total,attr.count);assert.equal(restored.right.total,rightAttr.count);
  assert.equal(owner.debug().tilt.left,0,'disabled tilt diagnostics cannot display a stale angle');
  geo.configure({enabled:true,wing:{mode:'band'}});scene.onBeforeRender(null,scene,camera,null);
  assert(geo.inspectWingVertices(rig).left.changed>0,'lab counts actual modified source vertices');
  owner.dispose();geo.resetSettings();
}
// Exercise the actual switchbox startup and confirmation path in a minimal browser.
{
  const source=fs.readFileSync('docs/js/dev-testing-switchbox.js','utf8'); // Production flag reader and confirmation handler.
  const key='hobunji_dev_switchbox_v1'; // Existing settings store used by the developer panel.
  function boot(url, initial) {
    const store=new Map(initial===undefined?[]:[[key,initial]]); // Per-browser settings fixture.
    const location=new URL(url); // Mutable browser location for reload/replaceState checks.
    let writes=0,reloads=0; // Observes persistence and reload side effects.
    location.reload=()=>{reloads++;};
    const window={location,history:{state:null,replaceState(_state,_unused,next){location.href=next;}},localStorage:{
      getItem:name=>store.get(name)??null,setItem(name,value){writes++;store.set(name,value);}
    }};
    const document={readyState:'loading',body:null,addEventListener(){}}; // Defer DOM mounting just as parser-time game boot does.
    vm.runInNewContext(source,{window,document,location,URL,URLSearchParams,console});
    return {api:window.DevTestingSwitchbox,location,store,writes:()=>writes,reloads:()=>reloads};
  }
  const plain=boot('https://game.test/docs/index.html'); // Normal link must preserve the normal rig.
  assert.equal(plain.api.flags.noKenkariSpecials,false);
  const tagged=boot('https://game.test/docs/index.html?other=1&noKenkariSpecials=1#test',JSON.stringify({noKenkariSpecials:false,noNpcBehavior:true}));
  assert.equal(tagged.api.flags.noKenkariSpecials,true);
  assert.equal(tagged.api.flags.noNpcBehavior,true);
  assert.equal(tagged.writes(),0,'opening the tag must not persist it');
  assert.equal(tagged.api.applyFlags({...tagged.api.flags}),false,'unchanged confirmation must not reload');
  assert.equal(tagged.api.applyFlags({...tagged.api.flags,noKenkariSpecials:false}),true);
  assert.equal(tagged.location.search,'?other=1');
  assert.equal(tagged.location.hash,'#test');
  assert.equal(tagged.reloads(),1);
  assert.equal(JSON.parse(tagged.store.get(key)).noKenkariSpecials,false);
  assert.equal(JSON.parse(tagged.store.get(key)).noNpcBehavior,true);
  const saved=boot('https://game.test/docs/index.html',JSON.stringify({noKenkariSpecials:true}));
  assert.equal(saved.api.flags.noKenkariSpecials,true);
  const invalid=boot('https://game.test/docs/index.html?noKenkariSpecials=0','{bad json');
  assert.equal(invalid.api.flags.noKenkariSpecials,false);
  const enable=boot('https://game.test/docs/index.html');
  assert.equal(enable.api.applyFlags({...enable.api.flags,noKenkariSpecials:true}),true);
  assert.equal(JSON.parse(enable.store.get(key)).noKenkariSpecials,true);
}
{
  const source=fs.readFileSync('docs/js/procedural-hand-shoulder-aim.js','utf8'); // Real parrot-specific target selector.
  const a=source.indexOf('    const armAnchorAimBySide ='),b=source.indexOf('    function aimSide(',a); // Extract the complete selector and its cache.
  assert(a>=0&&b>a);
  const socket={children:[]}; // Stable side socket; swap its attached model below.
  const calibration={parent:socket,children:[]};socket.children.push(calibration);
  const window={};
  const selector=vm.runInNewContext(source.slice(a,b)+'\naimsAtArmAnchor',{window,socketFor:()=>socket});
  function setModel(key){calibration.children.forEach(v=>v.parent=null);calibration.children=[{name:'left_hand_visual',parent:calibration,userData:{handModelKey:key}}];}
  setModel('parrot');assert.equal(selector('left'),true,'ordinary parrot hand aims toward the shoulder');
  window.DevTestingSwitchbox={flags:{noKenkariSpecials:true}};
  assert.equal(selector('left'),false,'dev bypass follows the ordinary elbow');
  delete window.DevTestingSwitchbox;assert.equal(selector('left'),true);
  setModel('feline');assert.equal(selector('left'),false,'normal non-parrot behavior unchanged after model replacement');
}
const labSource=fs.readFileSync('docs/tools/camera-geometry-lab/camera-geometry-lab.js','utf8');
const sharedSource=fs.readFileSync('docs/js/camera-relative-hand-geometry.js','utf8');
for(const source of [labSource,sharedSource]){
  assert(!/\.useIdlePose\s*\(/.test(source),'camera geometry must never reset the existing rig pose');
  assert(!/socket\.(?:position|quaternion)\s*\.(?:set|add|sub|copy|premultiply|multiply)\s*\(/.test(source),'camera geometry must never write the solved socket pose');
}
console.log('Camera geometry blend weights, yaw seam, deadzones, shared wrist-pivot shoulder tilt (free hands only, restored per draw) and far wing behind portrait: PASS');
