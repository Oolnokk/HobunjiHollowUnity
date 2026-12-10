'use strict';
// Production coverage, scope, and both native shader-generation paths.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console,navigator:{},self:{}};
ctx.window=ctx;vm.createContext(ctx);
function load(path){vm.runInContext(fs.readFileSync(path,'utf8'),ctx,{filename:path});}
load('docs/vendor/three/three.webgpu.global.min.js');
ctx.HobunjiRenderer={nodeMaterials:true};ctx.RenderHooks={};load('docs/js/node-material-ports.js');
const THREE=ctx.THREE;
const source=fs.readFileSync('docs/js/environment-surface-micro-plateau.js','utf8');
const start=source.indexOf('  // Wet-ground presentation belongs'),end=source.indexOf('  function disposeRoot()',start);
assert(start>=0&&end>start);
const scene=new THREE.Scene(),other=new THREE.Scene(),root=new THREE.Group();scene.add(root);
const state={width:3,rows:2,minCol:-1,cameraHeights:[[0],null,[0],null,[0],null]};
const api=new Function('window','activeScene','root','cameraSurfaceState','activeMode',
  source.slice(start,end)+'\nreturn {refreshTerrainWetCoverage,refreshTerrainWetTile,patchTerrainWetMaterial,enrollWetTerrain,terrainWetApplies,beginTerrainWetDraw,setTerrainWetActive,terrainWetActive,terrainWetMap,terrainWetOrigin,terrainWetSize};')(ctx,scene,root,state,'slush');
api.refreshTerrainWetCoverage(state);
const texture=api.terrainWetMap.value;
assert.deepEqual(Array.from(texture.image.data.filter((_,i)=>i%4===0)),[255,0,255,0,255,0]);
assert.equal(api.terrainWetOrigin.value.x,-1);
assert.equal(api.terrainWetSize.value.x,3);
const version=texture.version;
api.refreshTerrainWetTile(state,0);assert.equal(texture.version,version);
state.cameraHeights[0]=null;api.refreshTerrainWetTile(state,0);
assert.equal(texture.image.data[0],0);assert.equal(texture.version,version+1);
state.cameraHeights[1]=[0];api.refreshTerrainWetTile(state,1);assert.equal(texture.image.data[4],255);
const renderer=new THREE.WebGPURenderer({canvas:{width:32,height:32,style:{},addEventListener(){},removeEventListener(){},getContext(){return null;}}});
renderer._bindings={getSharedBindGroup:g=>g};renderer.hasFeature=()=>false;
const camera=new THREE.PerspectiveCamera(50,1,.1,100);
assert.equal(api.terrainWetApplies({scene}),true);
const prev=api.beginTerrainWetDraw({scene,renderer});
assert.equal(api.terrainWetActive.value,1);
const nested=api.beginTerrainWetDraw({scene:other,renderer});
assert.equal(api.terrainWetActive.value,0);api.setTerrainWetActive(nested);assert.equal(api.terrainWetActive.value,1);
api.setTerrainWetActive(prev);assert.equal(api.terrainWetActive.value,0);
ctx.HeldObjectRenderOrder={getReplayMode:()=>'opaque'};assert.equal(api.terrainWetApplies({scene}),false);
delete ctx.HeldObjectRenderOrder;
scene.overrideMaterial=new THREE.MeshBasicMaterial();assert.equal(api.terrainWetApplies({scene}),false);scene.overrideMaterial=null;
const material=new THREE.MeshBasicMaterial(),mesh=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material);
mesh.layers.enable(3);scene.add(mesh);api.enrollWetTerrain(mesh);assert(material.hobunjiNodePort);
const transparent=new THREE.MeshBasicMaterial({transparent:true});assert.equal(api.patchTerrainWetMaterial(transparent),false);
const unrelated=new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial());scene.add(unrelated);
api.enrollWetTerrain(unrelated);assert(!unrelated.material.hobunjiNodePort,'untagged scenery is not enrolled');
root.visible=false;assert.equal(api.terrainWetApplies({scene}),false);root.visible=true;
let uploads=0;
const gpu={isWebGPURenderer:true,hasInitialized:()=>true,initTexture:t=>{assert.equal(t,texture);uploads++;}};
api.setTerrainWetActive(api.beginTerrainWetDraw({scene,renderer:gpu}));
api.setTerrainWetActive(api.beginTerrainWetDraw({scene,renderer:gpu}));
assert.equal(uploads,1,'unchanged coverage is uploaded once per renderer');
state.cameraHeights[1]=null;api.refreshTerrainWetTile(state,1);
api.setTerrainWetActive(api.beginTerrainWetDraw({scene,renderer:gpu}));
assert.equal(uploads,2,'actual tile edit refreshes the GPU texture');
api.setTerrainWetActive(api.beginTerrainWetDraw({scene:other,renderer:gpu}));assert.equal(uploads,2);
const gl={uniforms:{},vertexShader:THREE.ShaderLib.basic.vertexShader,fragmentShader:THREE.ShaderLib.basic.fragmentShader};
material.onBeforeCompile(gl,renderer);
assert.match(gl.vertexShader,/hobunjiTerrainWetXZ=\(modelMatrix/);
assert.match(gl.fragmentShader,/texture2D\(hobunjiTerrainWetMap/);
assert.match(gl.fragmentShader,/gl_FragColor\.rgb=mix\(gl_FragColor\.rgb,vec3\(gray\),0\.4\)\*0\.65/);
assert(gl.fragmentShader.indexOf('gl_FragColor.rgb=mix')<gl.fragmentShader.indexOf('#include <tonemapping_fragment>'));
function compile(m){
  const part=new THREE.Mesh(mesh.geometry,renderer.library.fromMaterial(m));scene.add(part);
  const builder=new THREE.WGSLNodeBuilder(part,renderer);builder.camera=camera;builder.scene=scene;builder.build();scene.remove(part);
  return builder.fragmentShader;
}
const wgsl=compile(material);
assert.match(wgsl,/v_positionWorld/);
assert.match(wgsl,/textureLoad\(/);
assert.match(wgsl,/0\.65/);
assert.match(wgsl,/0\.4/);
const lambert=new THREE.MeshLambertMaterial({emissive:0x333333});
assert(api.patchTerrainWetMaterial(lambert));
assert.match(compile(lambert),/0\.65/);
console.log('Slush substrate coverage, tile edits, draw scope and shader generation passed.');


// Main's resident-zone preloading parks cap meshes and restores them without
// rebuilding geometry. The active wet-ground map must follow that same state.
const lifecycleStart=source.indexOf('  function dropParkedSurface(');
const lifecycleEnd=source.indexOf('  function resetForScene(',lifecycleStart);
assert(lifecycleStart>=0&&lifecycleEnd>lifecycleStart);
const residentA=new THREE.Scene(),residentB=new THREE.Scene();
const capA=new THREE.Group(),capB=new THREE.Group();residentA.add(capA);residentB.add(capB);
const gridA=[],gridB=[];
const stateA={grid:gridA,width:2,rows:1,minCol:-1,cameraHeights:[[0],null]};
const stateB={grid:gridB,width:3,rows:1,minCol:0,cameraHeights:[null,[0],[0]]};
ctx.WildernessChunks={isFullyResident:()=>true};
const residentAPI=new Function('window','sceneA','sceneB','capA','capB','stateA','stateB',
  'let activeScene=sceneA,activeArea="a",activeMode="slush",activeDepth=.1,root=capA,cameraSurfaceState=stateA,grassHiddenScene=null,grid=stateA.grid;'+
  'let builtTiles=1,compactTiles=1,detailedTiles=0,triangleCount=2,exposedEdges=0,chunkCount=1,lastReason="";'+
  'const parkedSurfaces=new Map(),currentGrid=()=>grid,setGrassHidden=()=>{};'+
  source.slice(start,end)+source.slice(lifecycleStart,lifecycleEnd)+
  'return {parkActiveSurface,restoreParkedSurface,refreshTerrainWetCoverage,terrainWetMap,terrainWetOrigin,terrainWetApplies,'+
  'switchToB(){activeScene=sceneB;activeArea="b";root=capB;cameraSurfaceState=stateB;grid=stateB.grid;refreshTerrainWetCoverage(stateB);},'+
  'switchToA(){activeScene=sceneA;activeArea="a";grid=stateA.grid;return restoreParkedSurface(sceneA,"a","slush");},'+
  'currentRoot:()=>root};'
)(ctx,residentA,residentB,capA,capB,stateA,stateB);
residentAPI.refreshTerrainWetCoverage(stateA);
assert(residentAPI.parkActiveSurface());
residentAPI.switchToB();
assert.deepEqual(Array.from(residentAPI.terrainWetMap.value.image.data.filter((_,i)=>i%4===0)),[0,255,255]);
assert(residentAPI.parkActiveSurface());
assert(residentAPI.switchToA());
assert.equal(residentAPI.currentRoot(),capA,'reuse the original resident cap');
assert.equal(residentAPI.terrainWetOrigin.value.x,-1,'restore signed terrain coordinates');
assert.deepEqual(Array.from(residentAPI.terrainWetMap.value.image.data.filter((_,i)=>i%4===0)),[255,0],'restore resident coverage, not the previous zone mask');
assert.equal(residentAPI.terrainWetApplies({scene:residentA}),true);
assert.equal(residentAPI.terrainWetApplies({scene:residentB}),false);
console.log('Resident slush cap restoration rebinds the correct wet-ground coverage.');
