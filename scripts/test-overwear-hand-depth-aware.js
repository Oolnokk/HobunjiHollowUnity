'use strict';
// The overwear wing mask is depth-aware: after the overwear stamp, one colourless
// pass of the wing (WebGL only) zeroes the stencil bit on the camera side of the
// owner's portrait plane, so only wing fragments behind the portrait are cut.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console,performance:{now:()=>0}};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
const THREE=ctx.THREE;
const scene=new THREE.Scene(),root=new THREE.Group();scene.add(root);
const frontTex=new THREE.Texture(),backTex=new THREE.Texture();
const portrait=new THREE.Mesh(new THREE.PlaneGeometry(1,2),[new THREE.MeshBasicMaterial({map:frontTex}),new THREE.MeshBasicMaterial({map:backTex})]);
portrait.geometry.addGroup(0,3,0);portrait.geometry.addGroup(3,3,1);
portrait.rotation.y=.4;root.add(portrait); // Portrait plane through the origin, turned 0.4 rad.
root.userData={sourceCanvas:{width:2,height:2},frontTexture:frontTex,backTexture:backTex};
const wing=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());root.add(wing);
const canvas=()=>({width:2,height:2,getContext(){return {getImageData:()=>({data:Uint8Array.of(0,0,0,255)})};}});
Object.assign(ctx,{document:{createElement:canvas},
  PNGPlaneAvatar:{makePortraitTexture:()=>new THREE.Texture(),makeVariantCanvas:c=>c,portraitFaceMeshes:()=>[portrait]},
  NpcAvatarPreview:{renderProfileToCanvas(c){c.hobunjiOverwearOnly=true;return Promise.resolve();}}});
vm.runInContext(fs.readFileSync('docs/js/overwear-hand-occlusion.js','utf8'),ctx);
const M=ctx.HobunjiOverwearHandOcclusion;
M.setMaskLayers({overwear:true,pauldron:false});M.setGripGate({enabled:false});M.setDepthAware(true); // The depth-aware overwear path (lab comparison since the game went pauldron-only, screen-space, grip-gated).
const camera=new THREE.PerspectiveCamera(40,1,.01,100);
const draws=[];
const gl={renderBufferDirect(_camera,_scene,_geometry,material,object,group){draws.push({material,object,group});},
  getContext:()=>({getContextAttributes:()=>({stencil:true})}),state:{buffers:{stencil:{}}},getRenderTarget:()=>null};
const view=(x,y,z)=>{camera.position.set(x,y,z);camera.lookAt(0,0,0);scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);};
(async()=>{
  const rig=M.create(THREE,root,{armCosmetic:{id:'coat'}});
  assert.equal(await rig.refresh({armCosmetic:{id:'coat'}}),true);
  rig.attach(wing);
  const normal=new THREE.Vector3(0,0,1).applyQuaternion(portrait.quaternion);
  const frame=()=>{draws.length=0;wing.onBeforeRender(gl,scene,camera,wing.geometry,wing.material,null);wing.onAfterRender();return draws.slice();};
  // Camera on the portrait's front side.
  view(normal.x*3,.2,normal.z*3);
  let d=frame();
  const clears=d.filter(e=>e.material.name==='overwear_wing_front_clear');
  assert.equal(clears.length,1,'one front-clear pass per wing draw');
  assert.equal(clears[0].object,wing,'the clear pass is the wing itself');
  const order=d.map(e=>e.material.name==='overwear_wing_front_clear'?'clear':e.material.stencilZPass===THREE.ReplaceStencilOp?'stamp':'release');
  assert.deepEqual(order,['stamp','stamp','clear','release','release'],'stamp, clear, then release after the draw');
  const clear=clears[0].material;
  assert.equal(clear.colorWrite,false);assert.equal(clear.stencilZPass,THREE.ZeroStencilOp);assert.equal(clear.stencilWriteMask,2);
  const shader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
  clear.onBeforeCompile(shader);
  assert.match(shader.fragmentShader,/discard/);assert.match(shader.vertexShader,/vHobunjiWorld=/);
  const plane=shader.uniforms.hobunjiFrontPlane.value;
  const side=p=>plane.x*p.x+plane.y*p.y+plane.z*p.z+plane.w; // >=0: kept (in front, unmasked).
  // Default clothing thickness: 4% of the 0.9 default portrait height = 3.6cm.
  assert(side(normal.clone().multiplyScalar(.05))>0,'a point 5cm toward the camera is in front');
  assert(side(normal.clone().multiplyScalar(.02))<0,'a point 2cm in front is inside the clothing: masked');
  assert(side(normal.clone().multiplyScalar(-.05))<0,'a point behind the portrait stays masked');
  // Camera behind: the kept side flips with it.
  view(-normal.x*3,.2,-normal.z*3);frame();
  assert(side(normal.clone().multiplyScalar(-.05))>0&&side(normal.clone().multiplyScalar(.05))<0,'kept side follows the camera');
  M.setClothingThickness(0);frame();
  assert(side(normal.clone().multiplyScalar(-.01))>0,'zero thickness: anything clearly off the plane toward the camera escapes');
  M.setClothingThickness(.04);
  assert.equal(rig.debug().frontClears,3);
  // Developer switch: the previous screen-space mask.
  M.setDepthAware(false);d=frame();M.setDepthAware(true);
  assert.equal(d.filter(e=>e.material.name==='overwear_wing_front_clear').length,0,'switch off: no clear pass');
  // WebGPU direct-draw bridge cannot run the GLSL clip: falls back to the full mask.
  const gpu={stencil:true,drawObjectNow(object,material){draws.push({material,object});return true;}};
  draws.length=0;wing.onBeforeRender(gpu,scene,camera,wing.geometry,wing.material,null);wing.onAfterRender();
  assert.equal(draws.filter(e=>e.material.name==='overwear_wing_front_clear').length,0);
  assert.equal(rig.debug().depthAwareFallbacks,1);
  // Torso wrap (js/portrait-torso-wrap.js): the clear pass tests against the same curved surface the portrait draws.
  ctx.SharedAttackPose={getCameraPosition:()=>camera.position};
  vm.runInContext(fs.readFileSync('docs/js/portrait-torso-wrap.js','utf8'),ctx);
  const wrap=ctx.HobunjiPortraitTorsoWrap;
  assert.equal(wrap.attach(THREE,portrait,{width:1,height:2,neckY:.5,shoulderY:.4}),true);
  view(normal.x*3,.2,normal.z*3);frame();
  const curved={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
  clear.onBeforeCompile(curved);
  assert.match(curved.fragmentShader,/float hobunjiTorsoWrapZ/,'the mask compiles the shared wrap shape');
  assert.equal(curved.uniforms.hobunjiCurved.value,1,'curved test on while the wrap is attached');
  const sideUniform=curved.uniforms.hobunjiCurveSide.value;
  assert.equal(sideUniform.x,1,'camera on the front');
  // Re-evaluate the shader's test in JS: kept when side*(local z - surface z) >= thickness.
  const kept=(x,y,z)=>sideUniform.x*(z-wrap.offsetZ(portrait,x,y))>=sideUniform.y;
  assert.equal(kept(0,-.8,.02),false,'centre line: 2cm in front is still inside the clothing');
  assert.equal(kept(.3,-.8,0),true,'torso side: a point on the old flat plane is now in front of the bent-back surface');
  assert(side(portrait.localToWorld(new THREE.Vector3(.3,-.8,0)))<0,'...where the flat test masked it');
  wrap.setParams({enabled:false});frame();
  assert.equal(curved.uniforms.hobunjiCurved.value,0,'wrap off: back to the flat plane');
  wrap.setParams({enabled:true});
  rig.dispose();
  console.log('Depth-aware overwear wing mask (front clear pass, camera side, dev switch, WebGPU fallback, torso wrap): PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
