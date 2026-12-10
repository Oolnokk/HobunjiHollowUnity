'use strict';
// Validate production cap samples, texture packing and actual r187 WGSL without a GPUDevice.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const context={console,navigator:{},self:{}};
context.window=context;
vm.createContext(context);
const load=p=>vm.runInContext(read(p),context,{filename:p});
load('docs/vendor/three/three.webgpu.global.min.js');
context.HobunjiRenderer={nodeMaterials:true};
load('docs/js/node-material-ports.js');
load('docs/js/wet-surface-fragment-tint.js');
load('docs/js/merged-water-renderer.js');
const THREE=context.THREE, tint=context.WetSurfaceFragmentTint;
const cap=read('docs/js/environment-surface-micro-plateau.js');
const paletteDecls=cap.match(/const SLUSH_(?:MUD|ICE)_RGB = Object\.freeze\(\[[^\]]+\]\);/g).join('\n');
const {mudRGB,iceRGB}=new Function(paletteDecls+'\nreturn {mudRGB:SLUSH_MUD_RGB,iceRGB:SLUSH_ICE_RGB};')();
const start=cap.indexOf('  function interpolateCapHeight(');
const end=cap.indexOf('  // Once per experimental main draw',start);
assert(start>=0&&end>start);
const heights4=Float32Array.from({length:16},(_,i)=>Math.sin(i*2)*.08+.12);
const heights5=Float32Array.from({length:25},(_,i)=>Math.cos(i*3)*.08+.15);
const state={minCol:-1,cols:2,width:3,rows:1,depth:.06,cameraHeights:[heights4,null,heights5],
  cameraMasks:[0x0ff0,0,0x1ffffff]};
const delta=.07;
const {interpolateCapHeight:heightAt,sampleSlushFragmentTile:sampleTile}=new Function('EDGE_WIDTH','cameraSurfaceState','activeDepth',
  cap.slice(start,end)+'\nreturn {interpolateCapHeight,sampleSlushFragmentTile};')(.22,state,state.depth+delta);
let revision=1,sourceAvailable=true,reads=0,sourceMask=null; // Simulate the asynchronously loaded physical cap mask.
context.EnvironmentSurfaceMicroPlateau={slushOpacity:.75,slushFragmentSource:()=>sourceAvailable?{revision,mask:sourceMask,mudRGB,iceRGB,sampleTile:(x,z,out)=>{reads++;return sampleTile(x,z,out);}}:null};
const scene=new THREE.Scene(),player=new THREE.Group();
scene.add(player);
const mat=new THREE.MeshBasicMaterial({transparent:true,depthWrite:true,depthTest:true,alphaTest:.01});
const mesh=new THREE.Mesh(new THREE.PlaneGeometry(1,1),mat);
player.add(mesh);
const unrelatedMat=new THREE.MeshBasicMaterial({transparent:true});
const unrelated=new THREE.Mesh(mesh.geometry,unrelatedMat);scene.add(unrelated);
const canvas={width:64,height:64,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}};
const renderer=new THREE.WebGPURenderer({canvas});
renderer._bindings={getSharedBindGroup:g=>g};renderer.hasFeature=()=>false;
const camera=new THREE.PerspectiveCamera(50,1,.1,100);
// Two independent companion cards and a rebuilt player portrait bypass the
// player-owned root filter. The unrelated mesh remains an ordinary unowned part.
const companionGroup=new THREE.Group();scene.add(companionGroup);
const companionFront=new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial({transparent:true}));
const companionBack=new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial({transparent:true}));
companionGroup.add(companionFront,companionBack);
const playerPortrait=new THREE.Mesh(mesh.geometry,[new THREE.MeshBasicMaterial({transparent:true}),new THREE.MeshBasicMaterial({transparent:true})]);
player.add(playerPortrait);
player.userData.neckRig={skinnedPlane:playerPortrait};
context.WorldPortraitLife={getPlayerAvatar:()=>({group:player})};
context.Combat={deps:{companionObjects:new Set([{avatarRef:{group:companionGroup,frontPlane:companionFront,backPlane:companionBack}}])}};
let feetReads=0, water=[];
function prepare(){return tint.prepare(renderer,scene,player,[mesh,companionFront],()=>{feetReads++;return [[mesh,unrelated]];},()=>water);}
assert.equal(prepare(),null,'disabled mode does not prepare anything');
assert.equal(reads,0);assert.equal(feetReads,0);
tint.setEnabled(true);
let scope=prepare();assert(scope);
assert.equal(tint.snapshot().uploads,1);
assert.equal(tint.snapshot().lastMaterials,5);
assert.equal(tint.snapshot().portraitTargets,4);
assert.equal(tint.snapshot().portraitPatched,4);
assert(companionFront.material.hobunjiNodePort&&companionBack.material.hobunjiNodePort,'both companion faces receive world-space tint');
assert(playerPortrait.material.every(m=>m.hobunjiNodePort),'live multi-material player portrait receives the shader even if absent from registry');
assert.equal(tint.snapshot().wetTiles,2);
assert.equal(unrelatedMat.hobunjiNodePort,undefined,'unrelated actors are not patched by the pilot');
const shader={uniforms:{},vertexShader:'#include <common>\n#include <project_vertex>',fragmentShader:'#include <common>\n#include <alphatest_fragment>\n#include <specularmap_fragment>'};
mat.onBeforeCompile(shader,renderer);
assert.match(shader.vertexShader,/modelMatrix \* vec4\(transformed,1\.0\)/);
assert.match(shader.fragmentShader,/surfaceY-hobunjiWetWorld\.y/);
assert.match(shader.fragmentShader,/hobunjiWetWorld\.y >= kinds\.z/,'GLSL exits for dry upper pixels before detailed reads');
assert.match(shader.fragmentShader,/tint\.a=clamp\(tint\.a\*1\.75,0\.0,1\.0\)/,'preserve bounded ordinary water gain');
assert.match(shader.fragmentShader,/tint=texture2D\(hobunjiWetMask,.*\);/,'one sample returns macro color and double-blended coverage');
assert.match(shader.fragmentShader,/submergedDepth=surfaceY-hobunjiWetWorld\.y/);
assert.match(shader.fragmentShader,/return mix\(rgb,tint\.rgb,tint\.a\*smoothstep\(0\.0,0\.012,submergedDepth\)\);/,'wet RGB uses selected surface alpha without a second gain');
assert.doesNotMatch(shader.fragmentShader,/float ink|wetRgb\*|smoothstep\(0\.0,0\.003|smoothstep\(0\.012,0\.02/,'no separate waterline ink band');
assert.doesNotMatch(shader.fragmentShader,/diffuseColor\.a\s*=/,'preserve authored sprite alpha');
assert.doesNotMatch(shader.fragmentShader,/discard|alphaHash/,'the new shader does not add stochastic rejection');
const u=shader.uniforms;
// Execute the production deterministic slush-mask bake with its actual constants.
const maskStart=cap.indexOf('  function slushMaskNoise(');
const maskEnd=cap.indexOf('  function compileSlushMask(',maskStart);
const presetDecl=cap.slice(cap.indexOf('  const MODE_PRESETS ='),cap.indexOf('  let activeScene ='));
const rangeDecl=cap.match(/const SLUSH_ALPHA_RANGE = Object\.freeze\(\[[^\]]+\]\);/)[0];
const sizeDecl=cap.match(/const SLUSH_MASK_SIZE = \d+;/)[0];
const bakedMask=new Function('THREE',presetDecl+'\n'+rangeDecl+'\n'+sizeDecl+'\n'+cap.slice(maskStart,maskEnd)+'\nreturn bakeSlushAlphaMask(THREE);')(THREE);
const green=bakedMask.image.data.filter((_,i)=>i%4===1);
const mean=green.reduce((sum,value)=>sum+value,0)/green.length/255;
const physicalOpacity=new Function(presetDecl+'\nreturn MODE_PRESETS.slush.opacity;')();
assert.equal(physicalOpacity,.75,'requested physical opacity');
const physicalByte=Math.round(physicalOpacity*255);
const doubleByte=Math.round(255*(1-(1-physicalByte/255)**2));
assert.equal(Math.min(...green),physicalByte,'mud-rich patches retain global alpha');
assert.equal(Math.max(...green),physicalByte,'ice-rich patches retain the same global alpha');
assert.equal(mean,physicalByte/255);
const composition=bakedMask.image.data.filter((_,i)=>i%4===0);
assert.equal(Math.min(...composition),0);
assert.equal(Math.max(...composition),255);
assert.equal(u.hobunjiWetMask.value.image.data[3],doubleByte,'unloaded mask uses independent actor-tint fallback');
const originalMask=bakedMask.image.data.slice();
sourceMask=bakedMask;
scope.end();scope=prepare();assert(scope);
const privateMask=u.hobunjiWetMask.value;
const tintedGreen=privateMask.image.data.filter((_,i)=>i%4===3); // Private coverage lives in A.
const tintMean=tintedGreen.reduce((sum,value)=>sum+value,0)/tintedGreen.length/255;
assert.equal(tintMean,doubleByte/255,'uniform double-blended actor tint');
for(let i=0;i<green.length;i++){
  const expected=Math.round(255*(1-(1-green[i]/255)**2));
  assert.equal(tintedGreen[i],expected,'each texel uses the actual cap alpha twice');
  const fraction=originalMask[i*4]/255;
  for(let c=0;c<3;c++)assert.equal(privateMask.image.data[i*4+c],Math.round(255*(mudRGB[c]+(iceRGB[c]-mudRGB[c])*fraction)),'actor tint matches local mud-to-ice composition');
}
assert.equal(Math.min(...tintedGreen),doubleByte);
assert.equal(Math.max(...tintedGreen),doubleByte);
assert.deepEqual(bakedMask.image.data,originalMask,'shared physical cap remains untouched');
// Compile physical cap shaders, including opaque color-only variant.
const capMaskStart=cap.indexOf('  function compileSlushMask(');
const capMaskEnd=cap.indexOf('  function ensureSlushTexture()',capMaskStart);
const grain=new THREE.DataTexture(new Uint8Array([150,145,140,255]),1,1);
grain.minFilter=grain.magFilter=THREE.LinearFilter;grain.needsUpdate=true;
const surfaceMat=new THREE.MeshBasicMaterial({transparent:true,depthWrite:false});
const applyCapMask=new Function('window','slushTexture','slushAlphaMask',paletteDecls+'\nconst SLUSH_MASK_TILES=48;\n'+cap.slice(capMaskStart,capMaskEnd)+'\nreturn applySlushTexture;')(context,grain,bakedMask);
applyCapMask(surfaceMat);
const surfaceGL={vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
surfaceMat.onBeforeCompile(surfaceGL);
assert.match(surfaceGL.fragmentShader,/diffuseColor\.rgb = mix\(vec3\(0\.1,0\.075,0\.05\), diffuseColor\.rgb, slushMacro\.r\)/);
assert.match(surfaceGL.fragmentShader,/diffuseColor\.a \*= slushMacro\.g/);
assert.equal((surfaceGL.fragmentShader.match(/texture2D\(alphaMap, vSlushMaskUv\)/g)||[]).length,1);
const surfaceWGSL=compile(new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(surfaceMat)));
assert.match(surfaceWGSL,/0\.075/,'WebGPU surface uses the same mud palette');
assert.equal((surfaceWGSL.match(/textureSample\(/g)||[]).length,2,'one grain sample and one macro sample');
surfaceMat.userData.hobunjiOpaqueSlush=true;
const opaqueGL={vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
surfaceMat.onBeforeCompile(opaqueGL);
assert.match(opaqueGL.fragmentShader,/slushMacro\.r/);
assert.doesNotMatch(opaqueGL.fragmentShader,/diffuseColor\.a \*= slushMacro\.g/);
assert.match(compile(new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(surfaceMat))),/0\.075/,'opaque WebGPU retains composition');
grain.dispose();surfaceMat.dispose();
const maskVersion=privateMask.version;
scope.end();scope=prepare();assert(scope);
assert.equal(privateMask.version,maskVersion,'stationary frames do not remap or upload the mask');
sourceMask=null;
scope.end();scope=prepare();assert(scope);
assert.equal(privateMask.image.data[3],doubleByte,'removed source resets independent fallback');
bakedMask.dispose();
const data=u.hobunjiWetHeights.value.image.data;
const {width,height}=u.hobunjiWetHeights.value.image;
assert.equal(width,60);assert.equal(height,48);assert.equal(u.hobunjiWetActive.value,1);
const ox=u.hobunjiWetOrigin.value.x,oz=u.hobunjiWetOrigin.value.y;
function packedHeight(x,z){
  const col=Math.floor(x),row=Math.floor(z),cx=(col-ox)*5,cz=(row-oz)*4;
  if(cx<0||cz<0||cx>=width||cz>=height)return null;
  const n=data[(cz*width+cx+4)*4];if(n<3.5)return null;
  const axes=n===4?[0,.22,.78,1]:[0,.22,.5,.78,1];
  const u=x-col,v=z-row;
  const i=axes.findIndex(k=>k>u)-1,j=axes.findIndex(k=>k>v)-1;
  const a=(u-axes[i])/(axes[i+1]-axes[i]),b=(v-axes[j])/(axes[j+1]-axes[j]);
  const k=((cz+j)*width+cx+i)*4;
  return data[k]*(1-Math.max(a,b))+data[k+3]*Math.min(a,b)+data[k+(b>=a?2:1)]*Math.abs(a-b);
}
for(const [col,heights,mask] of [[-1,heights4,state.cameraMasks[0]],[1,heights5,state.cameraMasks[2]]]){
  for(let j=0;j<47;j++)for(let i=0;i<43;i++){
    const x=(i+.37)/43,z=(j+.23)/47;
    assert(Math.abs(packedHeight(col+x,z)-heightAt(heights,mask,delta,x,z))<2e-7,
      'atlas interpolation preserves the original triangle diagonal and depth mask');
  }
}
for(const col of [-1,1]){
  const header=((0-oz)*4*width+(col-ox)*5+4)*4;
  for(let j=0;j<20;j++)for(let i=0;i<20;i++)
    assert(packedHeight(col+(i+.5)/20,(j+.5)/20)<=data[header+2]+1e-7,'slush height bound is conservative');
}
assert.equal(packedHeight(.5,.5),null,'dug hole is dry');
assert.equal(packedHeight(99,.5),null,'outside atlas is dry');
assert(packedHeight(-.5,.5)>.0,'actual wet tile has finite height');
function compile(part=new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(mat))){
  scene.add(part);
  const b=new THREE.WGSLNodeBuilder(part,renderer);b.camera=camera;b.scene=scene;b.build();
  scene.remove(part);
  assert.match(b.vertexShader,/@vertex/);
  return b.fragmentShader;
}
const wgsl=compile();
assert.match(wgsl,/v_positionWorld\.y/,'uses actual animated fragment height, not standing elevation');
assert.match(wgsl,/smoothstep\( 0\.0, 0\.012/);
assert.doesNotMatch(wgsl,/smoothstep\( 0\.0, 0\.003|smoothstep\( 0\.012, 0\.02/,'WebGPU has no separate waterline ink band');
assert.equal((wgsl.match(/textureLoad\(/g)||[]).length,4,'topology, slush heights, water heights and water color lookups');
assert.equal((wgsl.match(/textureSample\(/g)||[]).length,1,'one authored mask sample');
const outlineOriginal=new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.FrontSide});
outlineOriginal.userData.hobunjiScreenOutlineMask=true;
const otherScene=new THREE.Scene();
assert.equal(tint.outlineMaterial(outlineOriginal,otherScene,renderer),outlineOriginal,'no atlas leakage to other scenes');
const otherRenderer={};
assert.equal(tint.outlineMaterial(outlineOriginal,scene,otherRenderer),outlineOriginal,'no atlas leakage to other renderers');
scope.end();
const outlineVariant=tint.outlineMaterial(outlineOriginal,scene,renderer);
assert(outlineVariant!==outlineOriginal);
assert.equal(outlineVariant.userData.hobunjiScreenOutlineMask,true);
assert.equal(tint.outlineMaterial(outlineOriginal,scene,renderer),outlineVariant,'one cached variant');
const outlineWGSL=compile(new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(outlineVariant)));
assert.match(outlineWGSL,/discard/,'wet outline mask discards submerged fragments');
assert.match(outlineWGSL,/v_positionWorld\.y/);
load('docs/js/outline-node-materials.js');
const shell=context.OutlineNodeMaterials.shell(THREE);
const wetShell=tint.outlineMaterial(shell,scene,renderer);
assert(wetShell!==shell);
assert.equal(wetShell.uniforms,shell.uniforms,'shell thickness/fog remain shared with pose parity');
assert.equal(wetShell.vertexNode,shell.vertexNode,'no change to extrusion');
assert.match(compile(new THREE.Mesh(mesh.geometry,wetShell)),/discard/);
context.HeldObjectRenderOrder={getReplayMode:()=>'opaque'};
assert.equal(tint.outlineMaterial(outlineOriginal,scene,renderer),outlineOriginal,'legacy opaque override cannot reuse wet outline');
delete context.HeldObjectRenderOrder;
scope=prepare();assert(scope);

// Original PNG coverage must precede RGB-only wet tint. Exercise the
// actual shipped basic shader and the portrait material's real callback.
const portraitUtils=read('docs/js/portrait-utils.js');
const inkStart=portraitUtils.indexOf('function installSpritePngInkCoverage(');
const inkEnd=portraitUtils.indexOf('function makeSpritePngUnlitMaterial(',inkStart);
assert(inkStart>=0&&inkEnd>inkStart);
const installAuthoredInk=new Function('window',portraitUtils.slice(inkStart,inkEnd)+'\nreturn installSpritePngInkCoverage;')(context);
const pngMap=new THREE.DataTexture(new Uint8Array([255,0,0,128]),1,1,THREE.RGBAFormat);
pngMap.needsUpdate=true;
const pngMat=new THREE.MeshBasicMaterial({transparent:true,depthWrite:true,alphaTest:.35,map:pngMap});
installAuthoredInk(pngMat,.35);
const pngMesh=new THREE.Mesh(mesh.geometry,pngMat);player.add(pngMesh);
const pngBaseline=compile(new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(pngMat)));
scope.end();scope=tint.prepare(renderer,scene,player,[pngMesh],()=>[],()=>water);assert(scope);
const realShader={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
pngMat.onBeforeCompile(realShader,renderer);
const authoredAlpha=realShader.fragmentShader.indexOf('diffuseColor.a = 1.0;');
const wetColor=realShader.fragmentShader.indexOf('diffuseColor.rgb = hobunjiWetTint(diffuseColor.rgb);');
const outgoing=realShader.fragmentShader.indexOf('reflectedLight.indirectDiffuse *= diffuseColor.rgb;');
assert(authoredAlpha>=0&&wetColor>authoredAlpha&&outgoing>wetColor,'original PNG coverage precedes wet RGB on the shipped WebGL shader');
const pngWGSL=compile(new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(pngMat)));
assert.match(pngWGSL,/smoothstep\( 0\.0, 0\.012/,'PNG retains the wet tint transition');
assert.doesNotMatch(pngWGSL,/smoothstep\( 0\.0, 0\.003|smoothstep\( 0\.012, 0\.02/,'PNG receives no added waterline ink');
const countReads=(src,pattern)=>(src.match(pattern)||[]).length;
assert.equal(countReads(pngWGSL,/textureLoad\(/g)-countReads(pngBaseline,/textureLoad\(/g),4,'only existing wet atlas reads');
assert.equal(countReads(pngWGSL,/textureSample\(/g)-countReads(pngBaseline,/textureSample\(/g),1,'only existing wet mask sample');
scope.end();player.remove(pngMesh);pngMat.dispose();pngMap.dispose();
scope=prepare();assert(scope);
const surface=new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial({transparent:true,depthWrite:false}));
surface.userData.environmentSurfaceMicroPlateau=true;
surface.material.userData.environmentSurfaceMicroPlateauMaterial='slush';
assert.equal(scope.surfaceFirst({object:surface,material:surface.material}),true);
assert.equal(scope.surfaceFirst({object:mesh,material:mat}),false);
scope.end();assert.equal(u.hobunjiWetActive.value,0);
const count=reads;
player.position.y=1;scope=prepare();scope.end();
assert.equal(reads,count,'vertical movement does not rebuild the world-space atlas');
assert.equal(tint.snapshot().uploads,1);
revision++;scope=prepare();scope.end();assert.equal(tint.snapshot().uploads,2,'depth/tile edit revision refreshes atlas');
sourceAvailable=false;const footCount=feetReads;
assert.equal(prepare(),null);assert.equal(feetReads,footCount,'no dry-zone lower-body registry work');
assert.equal(tint.snapshot().wetTiles,0);
assert.equal(tint.outlineMaterial(outlineOriginal,scene,renderer),outlineOriginal,'dry frame returns original override');
sourceAvailable=true;scope=prepare();scope.end();assert.equal(tint.snapshot().uploads,3,'returning to slush refreshes atlas');
const hook=mat.onBeforeCompile;mat.dispose();
scope=prepare();scope.end();assert.equal(mat.onBeforeCompile,hook,'reused disposed material is not patched twice');
// Test the real water mesh builder, including signed-height corners,
// compressed baseline geometry and the holes that the renderer omits.
const waterRenderer=context.MergedWaterRenderer;
const waterMaterial=waterRenderer.createMaterial(THREE,{opacity:.8});
const cells=[
  {col:0,row:0,surfaceY:.35,depth:.7,coverage:.8},
  {col:1,row:0,surfaceY:.5,depth:.6,coverage:.7},
];
const classic=waterRenderer.createMesh(THREE,waterMaterial,cells,{yOffset:.015});
const flood=waterRenderer.createMesh(THREE,waterMaterial,[],{
  mapWidePlane:true,cols:5,rows:5,baseline:{surfaceY:.1,depth:.5,coverage:.5},
  rectangles:[{col:2,row:1,width:2,height:2}],
});
const inverted=waterRenderer.createMesh(THREE,waterMaterial,[
  {col:0,row:0,surfaceY:.1,depth:.5,coverage:.5},
  {col:2,row:0,surfaceY:.6,depth:.5,coverage:.5},
], {inverted:true,cols:3,rows:1,baseline:{surfaceY:.1,depth:.5,coverage:.5}});
const near=(a,b)=>assert(Math.abs(a-b)<1e-6);
sourceAvailable=false;
water=[classic,flood,inverted];
scope=prepare();assert(scope,'water by itself activates the materials');
assert.equal(tint.snapshot().waterTiles,7);
assert.equal(tint.snapshot().slushTiles,0);
function waterAt(col,row) {
  const index=((row-oz)*4*width+(col-ox)*5+4)*4;
  return {present:data[index+1]===1,maxY:data[index+2],
    height:Array.from(data.slice(index+width*4,index+width*4+4)),
    tint:Array.from(data.slice(index+width*8,index+width*8+4))};
}
const classicTile=waterAt(0,0);
assert(classicTile.present);
assert(classicTile.maxY>=Math.max(...classicTile.height),'water maximum covers every triangle vertex');
[.365,.44,.365,.44].forEach((y,i)=>near(classicTile.height[i],y));
near(classicTile.tint[3],.8*(.075+.925*.8*.8*1.4));
assert.equal(waterAt(1,1).present,false,'water leaves a dry tile between covers');
near(waterAt(2,0).height[0],.615);
near(waterAt(3,2).height[0],.115);
assert(scope.surfaceFirst({object:classic,material:waterMaterial}));
assert(!scope.surfaceFirst({object:surface,material:surface.material}));
scope.end();
const waterUploads=tint.snapshot().uploads;
scope=prepare();scope.end();
assert.equal(tint.snapshot().uploads,waterUploads,'stationary water uses the uploaded atlas');
waterMaterial.uniforms.uOpacity.value=.4;
scope=prepare();scope.end();
assert.equal(tint.snapshot().uploads,waterUploads+1,'in-place opacity changes refresh the atlas');
near(waterAt(0,0).tint[3],.4*(.075+.925*.8*.8*1.4));
waterMaterial.uniforms.uDeepColor.value.setRGB(.1,.2,.3);
scope=prepare();scope.end();
assert.equal(tint.snapshot().uploads,waterUploads+2,'in-place color changes refresh the atlas');
water=[flood];
scope=prepare();scope.end();
assert.equal(tint.snapshot().uploads,waterUploads+3,'changing visible water meshes invalidates the atlas');
assert.equal(waterAt(0,0).present,false);
sourceAvailable=true;
scope=prepare();scope.end();
assert.equal(tint.snapshot().waterTiles,4);
assert.equal(tint.snapshot().slushTiles,2,'slush and water can share the same atlas');
// Distant water still sorts before portraits even with zero local atlas tiles.
sourceAvailable=false;
water=[waterRenderer.createMesh(THREE,waterMaterial,[{col:50,row:50,surfaceY:.5,depth:1,coverage:1}])];
const beforeDry=feetReads;
scope=prepare();assert(scope,'distant water needs a sort-only transaction');
assert.equal(tint.snapshot().wetTiles,0);
assert.equal(tint.snapshot().active,false);
assert.equal(tint.snapshot().earlyCovers,1);
assert.equal(feetReads,beforeDry,'dry sort does not collect lower-body parts');
assert.equal(prepare(),null,'sort-only transaction cannot nest');
assert(scope.surfaceFirst({object:water[0],material:waterMaterial}));
scope.end();
assert.equal(u.hobunjiWetActive.value,0);
const cacheKey=mat.customProgramCacheKey();
tint.setEnabled(false);
assert.equal(mat.customProgramCacheKey(),cacheKey,'mode changes retain the compiled sampler bindings');
assert.equal(u.hobunjiWetActive.value,0,'inactive shaders bypass atlas sampling');
assert.equal(prepare(),null);
assert.equal(tint.outlineMaterial(outlineOriginal,scene,renderer),outlineOriginal,'disabled mode uses original outline');
// Real classic material generation, including both consecutive draw flags
// and original shell shader hooks. No GL context required for this check.
sourceAvailable=true;water=[];tint.setEnabled(true);
const glRenderer={setTransparentSort(){},capabilities:{isWebGL2:true}};
scope=tint.prepare(glRenderer,scene,player,[mesh],()=>[[mesh]],()=>water);
assert(scope);scope.end();
const glMask=tint.outlineMaterial(outlineOriginal,scene,glRenderer);
assert(glMask.isShaderMaterial&&glMask!==outlineVariant);
assert.equal(glMask.userData.hobunjiScreenOutlineMask,true);
const hand=new THREE.Mesh(mesh.geometry,mat),foot=new THREE.Mesh(mesh.geometry,mat);
hand.userData.hobunjiProceduralHand=true;foot.userData.hobunjiProceduralFoot=true;
for(const [part,wanted] of [[hand,1],[unrelated,0],[foot,1],[mesh,0]]){
  glMask.onBeforeRender(glRenderer,scene,camera,part.geometry,part);
  assert.equal(glMask.uniforms.hobunjiWetActive.value,wanted);
  assert.equal(glMask.uniformsNeedUpdate,true);
}
assert.match(glMask.fragmentShader,/hobunjiWetSample\(depth,tint\) && tint\.a>0\.0\) discard/);
assert.match(glMask.vertexShader,/instanceMatrix\*wetPosition/);
const pipeline=read('docs/js/world-render-pipeline.js');
const shellStart=pipeline.indexOf('  function createShellOutlineMaterial('),shellEnd=pipeline.indexOf('  function createOutlineMaterials(',shellStart);
const classicShell=new Function('window',pipeline.slice(shellStart,shellEnd)+'\nreturn createShellOutlineMaterial;')({})(THREE);
const glShell=tint.outlineMaterial(classicShell,scene,glRenderer);
assert.equal(glShell.uniforms.uThickness,classicShell.uniforms.uThickness);
assert.match(glShell.vertexShader,/hobunjiWetWorld=\(modelMatrix\*wetPosition\)\.xyz;/);
assert.match(glShell.fragmentShader,/void main\(\) \{ hobunjiClipWetOutline\(\);/);
assert(!glShell.vertexShader.includes('\\n')&&!glMask.fragmentShader.includes('\\n'),'GLSL contains real line breaks');
assert.equal(glShell.userData.hobunjiGeneratedShellOutline,true);
tint.setEnabled(false);
// Native submission tracing is opt-in, preserves return/this/arguments and
// restores the original draw function before the probe's isolation renders.
let calls=0;
const fake={isWebGPURenderer:true,_renderObjectDirect(object,material){assert.equal(this,fake);calls++;return 42;}};
const native=fake._renderObjectDirect;
const finish=tint.beginDrawTrace(fake);
assert.equal(fake._renderObjectDirect(classic,waterMaterial),42);
assert.equal(fake._renderObjectDirect(playerPortrait,playerPortrait.material[0]),42);
const trace=finish();
assert.equal(fake._renderObjectDirect,native);
assert.equal(calls,2);
assert.equal(trace.sequence,2);
assert.equal(trace.records.get(playerPortrait.id).draws[0].wetShader,true);
assert.equal(trace.waterPasses.unknown.count,1);
assert.equal(finish(),null);
const output=tint.formatTrace(trace,[{object:playerPortrait,point:new THREE.Vector3(0,1,0)}]);
assert.equal(output.hits[0].native.draws[0].draw,2);
assert.equal(output.hits[0].native.draws[0].wetShader,true);
console.log('Slush topology, classic and compressed water, dry holes, atlas invalidation, real WGSL and mode round trip passed.');
