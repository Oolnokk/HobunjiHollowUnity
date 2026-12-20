'use strict';
// Portrait torso wrap (docs/js/portrait-torso-wrap.js): the depth-only curve's
// shape, its bend side, the shader injection on portrait materials and their
// clones, and the CPU offset the landmark samplers add, on the real bundled three.js.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={console,performance:{now:()=>0}};ctx.window=ctx;vm.createContext(ctx);
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js','utf8'),ctx);
const THREE=ctx.THREE;
let cameraPos=null;
ctx.SharedAttackPose={getCameraPosition:()=>cameraPos};
vm.runInContext(fs.readFileSync('docs/js/portrait-torso-wrap.js','utf8'),ctx);
const W=ctx.HobunjiPortraitTorsoWrap;
const near=(a,b,eps,msg)=>assert.ok(Math.abs(a-b)<=eps,`${msg||''} ${a} vs ${b}`);

const width=.6,height=.8,neckY=.1,shoulderY=.05;
const front=new THREE.MeshBasicMaterial({name:'front'}),back=new THREE.MeshBasicMaterial({name:'back'});
const mesh=new THREE.Mesh(new THREE.PlaneGeometry(width,height),[front,back]);
mesh.position.set(2,0,-1);mesh.rotation.y=.5;mesh.updateMatrixWorld(true);
assert.equal(W.attach(THREE,mesh,{width,height,neckY,shoulderY}),true);
assert.equal(W.isAttached(mesh),true);
assert.equal(W.attach(THREE,mesh,{width:0,height}),false,'invalid dimensions are refused');
const look=(cosine)=>{ // Camera 5 units away at a given cos(angle to the portrait normal).
  const angle=Math.acos(cosine);
  cameraPos=mesh.localToWorld(new THREE.Vector3(Math.sin(angle)*5,0,Math.cos(angle)*5));
};

// --- bend side: away from the camera, blended only near edge-on ---
look(1);near(W.bendSign(mesh),1,1e-9,'front');
look(-1);near(W.bendSign(mesh),-1,1e-9,'back');
look(Math.cos(50*Math.PI/180));near(W.bendSign(mesh),1,1e-9,'game deadzone edge, front side: full bend');
look(Math.cos(130*Math.PI/180));near(W.bendSign(mesh),-1,1e-9,'game deadzone edge, back side: full bend');
look(0);near(W.bendSign(mesh),0,1e-9,'edge-on: no bend');
cameraPos=null;near(W.bendSign(mesh),1,1e-9,'no camera: front');

// --- shape: zero at the centre line, deepest at the sides, extra at the shoulder, head included ---
look(1);
const p=W.getParams();
assert.equal(p.enabled,true);assert.deepEqual({...W.DEFAULTS},{enabled:true,depth:.05,radius:.3,curl:.03,head:1});
near(W.offsetZ(mesh,0,-.2),0,1e-12,'centre line stays put');
const u=1,f=u*u/(1+.35*u*u),edgeX=p.radius*width;
near(W.offsetZ(mesh,edgeX,-.35),-height*f*p.depth,1e-6,'torso side bends back');
near(W.offsetZ(mesh,-edgeX,-.35),W.offsetZ(mesh,edgeX,-.35),1e-12,'symmetric');
near(W.offsetZ(mesh,edgeX,shoulderY),-height*f*(p.depth+p.curl),1e-6,'shoulder line (below the neck blend): depth + curl');
near(W.offsetZ(mesh,edgeX,.35),-height*f*p.depth,1e-6,'head wraps with the body by default');
W.setParams({head:0});
near(W.offsetZ(mesh,edgeX,.35),0,1e-9,'head:0 keeps the head flat');
W.setParams({head:1});
look(-1);near(W.offsetZ(mesh,edgeX,-.35),height*f*p.depth,1e-6,'from behind the sides bend the other way');
W.setParams({enabled:false});near(W.offsetZ(mesh,edgeX,-.35),0,0,'disabled');W.setParams({enabled:true});
assert.equal(W.setParams({depth:9}).depth,.3,'depth is clamped');W.setParams({depth:p.depth});

// --- CPU offset on a world sample: along the mesh's own +Z, with its scale ---
look(1);
mesh.scale.setScalar(2);mesh.updateMatrixWorld(true);
const sample=new THREE.Vector3(1,2,3),z=W.offsetZ(mesh,edgeX,-.35);
W.addWorldOffset(mesh,edgeX,-.35,sample);
const axis=new THREE.Vector3(0,0,1).transformDirection(mesh.matrixWorld);
near(sample.clone().sub(new THREE.Vector3(1,2,3)).dot(axis),z*2,1e-9,'world offset scales with the mesh');
mesh.scale.setScalar(1);mesh.updateMatrixWorld(true);

// --- shader injection: before skinning, chained, cache-keyed, clones keep it ---
const fakeShader=()=>({uniforms:{},vertexShader:'#include <common>\nvoid main(){\n#include <begin_vertex>\n#include <skinning_vertex>\n#include <project_vertex>\n}',fragmentShader:''});
let chained=0;
const pre=new THREE.MeshBasicMaterial();pre.onBeforeCompile=()=>{chained++;};pre.customProgramCacheKey=()=>'earlier';
const owner=new THREE.Mesh(new THREE.PlaneGeometry(width,height),pre);owner.updateMatrixWorld(true);
W.attach(THREE,owner,{width,height,neckY,shoulderY});
const shader=fakeShader();pre.onBeforeCompile(shader);
assert.equal(chained,1,'earlier onBeforeCompile still runs');
assert.match(shader.vertexShader,/float hobunjiTorsoWrapZ\( vec2 p \)/);
assert.ok(shader.vertexShader.indexOf('transformed.z += hobunjiTorsoWrapZ')<shader.vertexShader.indexOf('#include <skinning_vertex>'),'applied in bind space, before skinning');
assert.match(pre.customProgramCacheKey(),/^hobunji-torso-wrap\|earlier$/);
look(1);
const B=shader.uniforms.hobunjiTorsoWrapB.value;
near(B.x,height,1e-9);near(B.y,p.depth,1e-9);near(B.z,p.curl,1e-9);near(B.w,1,1e-9);
look(-1);near(shader.uniforms.hobunjiTorsoWrapB.value.y,-p.depth,1e-9,'uniform follows the live camera');
const A=shader.uniforms.hobunjiTorsoWrapA.value;near(A.y,1/(p.radius*width),1e-9);near(A.z,neckY,1e-12);near(A.w,shoulderY,1e-12);
const clone=pre.clone(),cloneShader=fakeShader();clone.onBeforeCompile(cloneShader);
assert.match(cloneShader.vertexShader,/hobunjiTorsoWrapZ/,'clones (fades, depth occluders) keep the curve');
near(cloneShader.uniforms.hobunjiTorsoWrapB.value.x,height,1e-9,'clones read their portrait');
const values=[new THREE.Vector4(),new THREE.Vector4()];
assert.equal(W.shaderValues(owner,...values),true);near(values[1].y,-p.depth,1e-9,'shaderValues for other shaders');
assert.equal(W.shaderValues(new THREE.Mesh(),...values),false);
assert(W.freezeMaterialPose(THREE,owner,clone));
const frozenDepth=cloneShader.uniforms.hobunjiTorsoWrapB.value.y;
look(1);assert.notEqual(shader.uniforms.hobunjiTorsoWrapB.value.y,frozenDepth,'live source still follows camera');
near(cloneShader.uniforms.hobunjiTorsoWrapB.value.y,frozenDepth,1e-9,'ghost depth remains captured');
assert(W.freezeMaterialPose(THREE,owner,clone));
near(cloneShader.uniforms.hobunjiTorsoWrapB.value.y,p.depth,1e-9,'pooled ghost refreshes canonical curve exactly once');

assert.match(W.GLSL,/float hobunjiTorsoWrapZ/);

// --- wiring: every portrait-building page loads the module before png-plane-avatar.js ---
const pages=['docs/index.html',...fs.readdirSync('docs/tools').map(d=>`docs/tools/${d}/index.html`)].filter(f=>fs.existsSync(f));
let checked=0;
for(const file of pages){
  const text=fs.readFileSync(file,'utf8'),tag=text.search(/<script[^>]*png-plane-avatar\.js/);
  if(tag<0)continue;
  const wrap=text.search(/<script[^>]*portrait-torso-wrap\.js/);
  assert.ok(wrap>=0&&wrap<tag,`${file} loads portrait-torso-wrap.js before png-plane-avatar.js`);checked++;
}
assert.ok(checked>=10,'checked the game and the tool pages');
const avatar=fs.readFileSync('docs/js/png-plane-avatar.js','utf8');
assert.equal((avatar.match(/HobunjiPortraitTorsoWrap\?\.attach\(/g)||[]).length,2,'both skinned portrait builders attach the wrap');
assert.match(fs.readFileSync('docs/js/shoulder-pet-attachment-runtime.js','utf8'),/wrap\.offsetZ\(mesh,t\.x,t\.y\)/,'the perch sampler follows the curve');
console.log('portrait torso wrap ok');
