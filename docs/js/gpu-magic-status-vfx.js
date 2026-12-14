// GPU-only procedural artwork for magical status cues. One bounded instanced
// billboard batch; the CPU supplies live anatomical anchors, never particles.
(function(global){
'use strict';
const HANDS=Object.freeze(['leftHand','rightHand']),FEET=Object.freeze(['leftFoot','rightFoot']),HEAD=Object.freeze(['head']),EYES=Object.freeze(['leftEye','rightEye']),EXTREMITIES=Object.freeze([...HANDS,...FEET]);
const profile=(anchors,tint,shape,frequency,speed,size)=>Object.freeze({anchors,tint,shape,frequency,speed,size});
// Palette and anatomical metaphors originate in the existing editor recipes.
// Shape 0: wind arcs; 1: seals; 2: sparks; 3: hanging/ascending threads;
// 4: crystalline glints; 5: illusory double pulses.
const profiles=Object.freeze({
 furiousStamina:profile(HANDS,0xff8850,2,7,2.8,.54),
 unshackledStamina:profile(HANDS,0xdac1ff,0,3,1.9,.57),
 weightlessStamina:profile(FEET,0xc5efff,3,4,-1.8,.62),
 moralizedStamina:profile(HEAD,0xc9effb,0,4,-.85,.64),
 resoluteFooting:profile(FEET,0xe7bc62,1,6,.35,.62),
 resoluteHealth:profile(HEAD,0xf2ca76,1,5,.45,.74),
 mirroredHealth:profile(HANDS,0xdbeaff,4,4,.65,.55),
 windblownStamina:profile(FEET,0xb5dfff,0,3,2.7,.65),
 leadboundStamina:profile(FEET,0x8092ac,1,3,-.35,.62),
 soulweightedHealth:profile(HEAD,0x9274bb,3,3,.8,.75),
 veilmarkedHealth:profile(HEAD,0xe9baff,4,5,1.35,.70),
 currentStamina:profile(FEET,0x7ad9ff,0,5,3.7,.58),
 temperedFooting:profile(FEET,0xecae6c,2,6,.65,.58),
 pactHealth:profile(HEAD,0x976ec9,1,8,-.75,.73),
 guardianHealth:profile(HEAD,0xf4f0e7,1,4,-.4,.68),
 dementedStamina:profile(HEAD,0xc493de,5,3,-2.1,.80),
 panickedStamina:profile(HEAD,0xffae55,2,9,3.9,.72),
 hypedStamina:profile(HANDS,0xffef9b,5,4,3.6,.63),
 entrancedHealth:profile(EYES,0xd2a0ee,5,6,.9,.57),
 frostbittenStamina:profile(EXTREMITIES,0xc9eaff,4,6,.65,.46),
 burningHealth:profile(HANDS,0xffad4e,2,8,2.1,.53), // Sparks, not a replacement flame renderer.
 kindlingHealth:profile(HANDS,0xe5a246,2,3,.38,.46),
 rentHealth:profile(HEAD,0x8c80af,4,3,-.45,.68),
 sicced:profile(HEAD,0x9b77df,1,3,1.2,.62),
 falseBearing:profile(HEAD,0xd2a3ed,0,2,-2.7,.73),
 dread:profile(HANDS,0x9d7ab9,3,3,.95,.53),
 lingering:profile(FEET,0x91a4ba,3,4,.5,.55),
 aggravated:profile(HANDS,0xe77e83,2,5,1.75,.54)
});
const ids=Object.freeze(Object.keys(profiles)),capacity=128; // One scene-wide draw, with player admission first.
const vertexShader='attribute vec3 magicTint; attribute vec4 magicStyle; varying vec2 vMagicUv; varying vec3 vMagicTint; varying vec4 vMagicStyle; void main(){vMagicUv=uv;vMagicTint=magicTint;vMagicStyle=magicStyle;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}';
const fragmentShader=`uniform float uTime;
varying vec2 vMagicUv; varying vec3 vMagicTint; varying vec4 vMagicStyle;
float band(float d,float width){return 1.0-smoothstep(width*.35,width,abs(d));}
void main(){
 vec2 p=vMagicUv*2.0-1.0; float r=length(p); float a=atan(p.y,p.x);
 float style=vMagicStyle.x,n=vMagicStyle.y,t=uTime*vMagicStyle.z+vMagicStyle.w;
 float wave=sin(a*n+t), pulse=.7+.3*sin(t*2.0);
 float arcs=band(r-(.56+.12*wave),.065)*smoothstep(-.25,.7,sin(a*n+t*1.7));
 float seals=max(band(r-.63,.045),band(r-.45,.035)*smoothstep(-.2,.7,cos(a*n-t)));
 float sparks=pow(max(0.0,cos(a*n+t)),14.0)*band(r-(.52+.17*sin(a*n-t*2.0)),.22);
 float threads=pow(max(0.0,cos(p.x*n*3.5+sin(p.y*5.0+t)*1.5+t)),12.0)*smoothstep(.06,.45,r);
 float crystals=pow(max(0.0,cos(a*n+t*.65)),20.0)*band(r-.58,.27)+band(abs(p.x)+abs(p.y)-.60,.025)*.58;
 float echoes=max(band(r-(.42+.09*sin(t)),.07),band(r-(.72+.06*sin(t+1.4)),.045))*(.55+.45*cos(a*n+t));
 float ink=style<.5?arcs:style<1.5?seals:style<2.5?sparks:style<3.5?threads:style<4.5?crystals:echoes;
 float alpha=clamp(ink*pulse*(1.0-smoothstep(.78,1.0,r)),0.0,.87);
 gl_FragColor=vec4(mix(vMagicTint,vec3(1.0),min(1.0,ink)*.22),alpha);
}`;
function makeMaterial(T){
 const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false,blending:T.AdditiveBlending,side:T.DoubleSide};
 if(global.HobunjiRenderer?.nodeMaterials&&T.TSL&&T.NodeMaterial){
   const N=T.TSL,{uv,attribute,varying,uniform,vec3,vec4,length,atan,sin,cos,abs,pow,max,min,smoothstep,mix,clamp,step}=N;
   const m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_status_tsl';
   const clock=uniform(0);m.uniforms={uTime:clock};
   const p=uv().mul(2).sub(1),r=length(p),a=atan(p.y,p.x);
   const style=varying(attribute('magicStyle','vec4'),'vMagicStyle'),tint=varying(attribute('magicTint','vec3'),'vMagicTint');
   const n=style.y,t=clock.mul(style.z).add(style.w),wave=sin(a.mul(n).add(t)),pulse=sin(t.mul(2)).mul(.3).add(.7);
   const band=(d,w)=>smoothstep(w*.35,w,abs(d)).oneMinus();
   const arcs=band(r.sub(wave.mul(.12).add(.56)),.065).mul(smoothstep(-.25,.7,sin(a.mul(n).add(t.mul(1.7)))));
   const seals=max(band(r.sub(.63),.045),band(r.sub(.45),.035).mul(smoothstep(-.2,.7,cos(a.mul(n).sub(t)))));
   const sparks=pow(max(0,cos(a.mul(n).add(t))),14).mul(band(r.sub(sin(a.mul(n).sub(t.mul(2))).mul(.17).add(.52)),.22));
   const threads=pow(max(0,cos(p.x.mul(n).mul(3.5).add(sin(p.y.mul(5).add(t)).mul(1.5)).add(t))),12).mul(smoothstep(.06,.45,r));
   const crystals=pow(max(0,cos(a.mul(n).add(t.mul(.65)))),20).mul(band(r.sub(.58),.27)).add(band(abs(p.x).add(abs(p.y)).sub(.60),.025).mul(.58));
   const echoes=max(band(r.sub(sin(t).mul(.09).add(.42)),.07),band(r.sub(sin(t.add(1.4)).mul(.06).add(.72)),.045)).mul(cos(a.mul(n).add(t)).mul(.45).add(.55));
   // The instance's style selects the same six expressions as GLSL, without CPU simulation.
   let ink=arcs;
   for(const [i,shape] of [seals,sparks,threads,crystals,echoes].entries())ink=mix(ink,shape,step(i+.5,style.x));
   const alpha=clamp(ink.mul(pulse).mul(smoothstep(.78,1,r).oneMinus()),0,.87);
   m.fragmentNode=vec4(mix(tint,vec3(1),min(1,ink).mul(.22)),alpha);
   return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_status_glsl',uniforms:{uTime:{value:0}},vertexShader,fragmentShader});
}
function createBatch(scene,limit=capacity){
 const T=global.THREE;if(!scene||!T?.InstancedMesh||!T?.InstancedBufferAttribute)return null;
 const cap=Math.max(1,Math.min(capacity,Math.floor(limit)||capacity));
 const geo=new T.PlaneGeometry(1,1);
 let mat;
 try{mat=makeMaterial(T);}catch(error){geo.dispose();throw error;}
 const colors=new T.InstancedBufferAttribute(new Float32Array(cap*3),3),styles=new T.InstancedBufferAttribute(new Float32Array(cap*4),4);
 colors.setUsage(T.DynamicDrawUsage);styles.setUsage(T.DynamicDrawUsage);
 geo.setAttribute('magicTint',colors);geo.setAttribute('magicStyle',styles);
 const mesh=new T.InstancedMesh(geo,mat,cap);
 mesh.name='gpu_magic_status_batch';mesh.count=0;mesh.frustumCulled=false;mesh.visible=false;mesh.raycast=()=>{};
 mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;
 mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
 scene.add(mesh);
 const position=new T.Vector3(),scale=new T.Vector3(),toward=new T.Vector3(),cameraRotation=new T.Quaternion(),sceneRotation=new T.Quaternion(),matrix=new T.Matrix4(),inverse=new T.Matrix4(),tint=new T.Color();
 const slotProfiles=new Array(cap),slotPhases=new Float32Array(cap); // Palette/style buffers change only when slot ownership changes.
 let count=0,dropped=0,ready=false,disposed=false,appearanceDirty=false,uploadBytes=0;
 function begin(camera,time){
   count=0;dropped=0;appearanceDirty=false;uploadBytes=0;ready=!!camera&&!disposed;
   if(!ready)return;
   scene.updateWorldMatrix(true,false);inverse.copy(scene.matrixWorld).invert();
   camera.getWorldQuaternion(cameraRotation);toward.set(0,0,1).applyQuaternion(cameraRotation);
   scene.getWorldQuaternion(sceneRotation);cameraRotation.premultiply(sceneRotation.invert());
   mat.uniforms.uTime.value=Number.isFinite(time)?time%4096:0;
 }
 function add(id,anatomy,phase=0){
   const p=profiles[id];if(!ready||!p||!anatomy?.resolve)return;
   for(let i=0;i<p.anchors.length;i++){
     if(count>=cap){dropped++;continue;}
     if(!anatomy.resolve(p.anchors[i],position)||!Number.isFinite(position.x+position.y+position.z))continue;
     // A tiny camera-facing offset avoids burying a cue inside the hand/portrait,
     // but normal world depth still occludes it behind walls and other actors.
     position.addScaledVector(toward,.055).applyMatrix4(inverse);
     scale.set(p.size,p.size,1);matrix.compose(position,cameraRotation,scale);
     mesh.setMatrixAt(count,matrix);
     const slotPhase=Math.fround(phase+i*.87);
     if(slotProfiles[count]!==p||slotPhases[count]!==slotPhase){
       slotProfiles[count]=p;slotPhases[count]=slotPhase;appearanceDirty=true;
       tint.setHex(p.tint);colors.setXYZ(count,tint.r,tint.g,tint.b);
       styles.setXYZW(count,p.shape,p.frequency,p.speed,slotPhase);
     }
     count++;
   }
 }
 function upload(attr,n){if(attr.clearUpdateRanges){attr.clearUpdateRanges();attr.addUpdateRange(0,n);}else if(attr.updateRange){attr.updateRange.offset=0;attr.updateRange.count=n;}attr.needsUpdate=true;}
 function end(){
   if(disposed)return;
   mesh.count=count;mesh.visible=ready&&count>0;
   if(count){upload(mesh.instanceMatrix,count*16);uploadBytes=count*64;if(appearanceDirty){upload(colors,count*3);upload(styles,count*4);uploadBytes+=count*28;}}
 }
 function dispose(){if(disposed)return;disposed=true;scene.remove(mesh);mesh.dispose?.();geo.dispose();mat.dispose();}
 return Object.freeze({scene,begin,add,end,dispose,remaining:()=>cap-count,debugSnapshot:()=>({anchors:count,dropped,capacity:cap,uploadBytes,drawCalls:count?1:0,backend:mat.isNodeMaterial?'webgpu-tsl':'webgl-glsl'})});
}
global.GpuMagicStatusVfx=Object.freeze({ids,profiles,has:id=>Object.prototype.hasOwnProperty.call(profiles,id),createBatch});
})(window);
