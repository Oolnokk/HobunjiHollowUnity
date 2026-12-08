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
load('docs/js/slush-fragment-tint.js');
const THREE=context.THREE, tint=context.SlushFragmentTint;
const cap=read('docs/js/environment-surface-micro-plateau.js');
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
let revision=1,sourceAvailable=true,reads=0;
context.EnvironmentSurfaceMicroPlateau={slushFragmentSource:()=>sourceAvailable?{revision,sampleTile:(x,z,out)=>{reads++;return sampleTile(x,z,out);}}:null};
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
let feetReads=0;
function prepare(){return tint.prepare(renderer,scene,player,[mesh,unrelated],()=>{feetReads++;return [mesh];});}
assert.equal(prepare(),null,'disabled mode does not prepare anything');
assert.equal(reads,0);assert.equal(feetReads,0);
tint.setEnabled(true);
let scope=prepare();assert(scope);
assert.equal(tint.snapshot().uploads,1);
assert.equal(tint.snapshot().lastMaterials,1);
assert.equal(tint.snapshot().wetTiles,2);
assert.equal(unrelatedMat.hobunjiNodePort,undefined,'unrelated actors are not patched by the pilot');
const shader={uniforms:{},vertexShader:'#include <common>\n#include <project_vertex>',fragmentShader:'#include <common>\n#include <alphatest_fragment>'};
mat.onBeforeCompile(shader,renderer);
assert.match(shader.vertexShader,/modelMatrix \* vec4\(transformed,1\.0\)/);
assert.match(shader.fragmentShader,/y-hobunjiSlushWorld\.y/);
assert.doesNotMatch(shader.fragmentShader,/discard|alphaHash/,'the new shader does not add stochastic rejection');
const u=shader.uniforms;
const data=u.hobunjiSlushHeights.value.image.data;
const {width,height}=u.hobunjiSlushHeights.value.image;
assert.equal(width,60);assert.equal(height,48);assert.equal(u.hobunjiSlushActive.value,1);
const ox=u.hobunjiSlushOrigin.value.x,oz=u.hobunjiSlushOrigin.value.y;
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
assert.equal(packedHeight(.5,.5),null,'dug hole is dry');
assert.equal(packedHeight(99,.5),null,'outside atlas is dry');
assert(packedHeight(-.5,.5)>.0,'actual wet tile has finite height');
function compile(){
  const native=renderer.library.fromMaterial(mat);
  const part=new THREE.Mesh(mesh.geometry,native);scene.add(part);
  const b=new THREE.WGSLNodeBuilder(part,renderer);b.camera=camera;b.scene=scene;b.build();
  scene.remove(part);
  assert.match(b.vertexShader,/@vertex/);
  return b.fragmentShader;
}
const wgsl=compile();
assert.match(wgsl,/v_positionWorld\.y/,'uses actual animated fragment height, not standing elevation');
assert.match(wgsl,/smoothstep\( 0\.0, 0\.012/);
assert.equal((wgsl.match(/textureLoad\(/g)||[]).length,2,'one topology and one exact height texel');
assert.equal((wgsl.match(/textureSample\(/g)||[]).length,1,'one authored mask sample');
const surface=new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial({transparent:true,depthWrite:false}));
surface.userData.environmentSurfaceMicroPlateau=true;
surface.material.userData.environmentSurfaceMicroPlateauMaterial='slush';
assert.equal(scope.surfaceFirst({object:surface,material:surface.material}),true);
assert.equal(scope.surfaceFirst({object:mesh,material:mat}),false);
scope.end();assert.equal(u.hobunjiSlushActive.value,0);
const count=reads;
player.position.y=1;scope=prepare();scope.end();
assert.equal(reads,count,'vertical movement does not rebuild the world-space atlas');
assert.equal(tint.snapshot().uploads,1);
revision++;scope=prepare();scope.end();assert.equal(tint.snapshot().uploads,2,'depth/tile edit revision refreshes atlas');
sourceAvailable=false;const footCount=feetReads;
assert.equal(prepare(),null);assert.equal(feetReads,footCount,'no dry-zone lower-body registry work');
assert.equal(tint.snapshot().wetTiles,0);
sourceAvailable=true;scope=prepare();scope.end();assert.equal(tint.snapshot().uploads,3,'returning to slush refreshes atlas');
const hook=mat.onBeforeCompile;mat.dispose();
scope=prepare();scope.end();assert.equal(mat.onBeforeCompile,hook,'reused disposed material is not patched twice');
tint.setEnabled(false);assert.doesNotMatch(compile(),/smoothstep\( 0\.0, 0\.012/,'disabled mode compiles out the tint graph');
assert.equal(prepare(),null);
console.log('Exact 4/5-point cap topology, dry holes, signed tiles, cache revision, real WGSL and disabled-mode round trip passed.');
