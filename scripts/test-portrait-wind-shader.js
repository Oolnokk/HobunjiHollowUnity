// Actual shader math, texture ownership, frame sampling and WebGL material patch contracts.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const M=require('../docs/js/portrait-wind-mask.js');
const source=fs.readFileSync(path.join(__dirname,'../docs/js/portrait-wind-shader.js'),'utf8');
let hook,disposed=0;
class Tex{
  constructor(image){this.image=image;this.repeat={x:1};this.events={};}
  addEventListener(name,fn){this.events[name]=fn;}
  dispose(){disposed++;this.events.dispose?.();}
}
class Canvas {
  constructor(){this.width=1;this.height=1;}
  getContext(){
    const c=this;
    return {translate(){},scale(){},setTransform(){},drawImage(src){c.data=src.data.slice();},getImageData(){return {data:c.data.slice()};},putImageData(p){c.data=p.data.slice();}};
  }
}
const THREE={CanvasTexture:Tex,DataTexture:Tex,LinearFilter:1,ClampToEdgeWrapping:2,
  Vector2:class{set(x,y){this.x=x;this.y=y;return this;}},
  ShaderChunk:{map_fragment:'#ifdef USE_MAP\nvec4 c=texture2D(map,vMapUv);\ndiffuseColor*=c;\n#endif'}};
let area='farm',samples=0;
const host={HobunjiPortraitWindMask:M,HobunjiPortraitWindRuntime:{hasRecords:()=>true},
  document:{createElement:()=>new Canvas()},performance:{now:()=>1250},
  RenderHooks:{register(spec){hook=spec;}},
  WeatherFX:{getProjection:()=>({getCurrentArea:()=>area,calendar:{}})},
  WeatherWind:{strengthForArea:()=>{samples++;return 2;},directionForArea:()=>0}};
vm.runInNewContext(source,host);
const W=host.HobunjiPortraitWindShader;
assert.equal(W.projectWind(1,0,1,0,0),1);
assert.equal(W.projectWind(1,0,0,0,1),0);
assert.equal(W.projectWind(1,0,-1,0,0),-1);
assert.equal(W.projectWind(1,0,1,0,0,-1),-1);
assert.equal(W.projectWind(0,1,0,0,-3),-1);
const near=(a,b)=>assert(Math.abs(a-b)<1e-8);
near(W.offset(.4,.6,2,2,0)[0],0);
near(W.offset(.4,.6,2,0,1)[0],0);
near(W.offset(.4,.6,2,2,1)[0],-W.offset(.4,.6,2,-2,1)[0]);
const w=200,h=200,mask=new Canvas();mask.width=w;mask.height=h;mask.data=new Uint8ClampedArray(w*h*4);
for(let y=50;y<150;y++)for(let x=80;x<120;x++)mask.data[(y*w+x)*4+3]=255;
const field=W.buildFlexibility(mask.data,w,h);
const a=(x,y)=>field[(y*w+x)*4+3];
assert.equal(a(100,100),0);
assert.equal(a(120,100),0);
assert(a(125,100)>0);assert.equal(a(160,100),255);
for(let x=120;x<150;x++){
 const d=x-119,uv=W.offset(x/w,.5,1.25,2,a(x,100)/255);
 assert(Math.hypot(uv[0]*w,uv[1]*h)<=d,'maximum displacement cannot cross the rigid source');
}
const src={hobunjiPortraitWindRigidity:{canvas:mask,logicalCanvas:mask}},map1=new Tex({}),map2=new Tex({}),back=new Tex({});
W.syncTexture(THREE,map1,src,false);W.syncTexture(THREE,map2,src,false);W.syncTexture(THREE,back,src,true);
assert.equal(W.fieldFor(map1),W.fieldFor(map2));assert.notEqual(W.fieldFor(map1),W.fieldFor(back));
assert.equal(W.getDebugState().uploads,2);assert.equal(W.getDebugState().activeBindings,3);
W.syncTexture(THREE,map1,src,false);assert.equal(W.getDebugState().uploads,2);
const mat={map:map1,customProgramCacheKey(){return 'base';},onBeforeCompile(){},clone(){return {...this};}};
W.install(THREE,mat);
const gl={uniforms:{},vertexShader:'#include <begin_vertex>',fragmentShader:'#include <map_fragment>'};
mat.onBeforeCompile(gl);
assert.match(gl.fragmentShader,/texture2D\(map,hobunjiSampleUV\)/);assert.match(gl.vertexShader,/modelMatrix\[0\]/);
assert.equal(hook.scope,'frame');assert.equal(hook.appliesTo({worldScene:false}),false);
hook.before();assert.equal(samples,1);assert.equal(gl.uniforms.hobunjiWindEnabled.value,1);
assert.equal(gl.uniforms.hobunjiWindWorld.value.x,2);hook.after();assert.equal(gl.uniforms.hobunjiWindEnabled.value,0);
area='interior';hook.before();assert.equal(gl.uniforms.hobunjiWindEnabled.value,0);hook.after();
map1.dispose();assert.equal(W.getDebugState().disposals,0);
map2.dispose();assert.equal(W.getDebugState().disposals,1);
back.dispose();assert.equal(W.getDebugState().disposals,2);assert.equal(W.getDebugState().activeBindings,0);
console.log('Portrait wind projection, rigid boundary, shared GPU field lifetime and shader patch passed');
