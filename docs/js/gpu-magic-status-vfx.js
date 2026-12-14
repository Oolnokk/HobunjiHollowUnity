// GPU-only procedural artwork for magical status cues. One bounded instanced
// billboard batch; the CPU supplies live anatomical anchors, never particles.
(function(global){
'use strict';
const HANDS=Object.freeze(['leftHand','rightHand']),FEET=Object.freeze(['leftFoot','rightFoot']),HEAD=Object.freeze(['head']),EYES=Object.freeze(['eyes']),EXTREMITIES=Object.freeze([...HANDS,...FEET]);
const profile=(anchors,tint,shape,frequency,speed,size)=>Object.freeze({anchors,tint,shape,frequency,speed,size});
// Palette and anatomical metaphors originate in the existing editor recipes.
// Shape 0: wind arcs; 1: seals; 2: sparks; 3: hanging/ascending threads;
// 4: crystalline glints; 5: illusory double pulses; 6: directional wind;
// 7: contained storm volume; 8: Hronal forge/stone; 9: Kanthic inward shadow;
// 10: pure refraction knockout halo (never submits a tinted aura).
const profiles=Object.freeze({
 furiousStamina:profile(HANDS,0xff8850,8,7,2.8,.54),
 unshackledStamina:profile(HANDS,0xdac1ff,0,3,1.9,.57),
 weightlessStamina:profile(FEET,0xc5efff,3,4,-1.8,.62),
 moralizedStamina:profile(HEAD,0xc9effb,7,4,-.85,.64),
 resoluteFooting:profile(FEET,0xe7bc62,1,6,.35,.62),
 resoluteHealth:profile(HEAD,0xf2ca76,1,5,.45,.74),
 mirroredHealth:profile(HANDS,0xb0c7dd,9,4,.65,.55),
 windblownStamina:profile(FEET,0xcdeaff,6,3,2.7,.65),
 leadboundStamina:profile(FEET,0xbda48a,8,3,-.35,.62),
 soulweightedHealth:profile(HEAD,0x9274bb,9,3,.8,.75),
 veilmarkedHealth:profile(HEAD,0xe9baff,4,5,1.35,.70),
 currentStamina:profile(FEET,0x7ad9ff,7,5,3.7,.58),
 temperedFooting:profile(FEET,0xecae6c,8,6,.65,.58),
 pactHealth:profile(HEAD,0x976ec9,9,8,-.75,.73),
 guardianHealth:profile(HEAD,0xf4f0e7,1,4,-.4,.68),
 dementedStamina:profile(HEAD,0x000000,10,4,2.0,1.08),
 panickedStamina:profile(HEAD,0xffae55,2,9,3.9,.72),
 hypedStamina:profile(HANDS,0xffef9b,5,4,3.6,.63),
 entrancedHealth:profile(EYES,0xd2a0ee,5,6,.9,.57),
 frostbittenStamina:profile(EXTREMITIES,0xc9eaff,7,6,.65,.46),
 burningHealth:profile(HANDS,0xffad4e,8,8,2.1,.53), // Sparks, not a replacement flame renderer.
 kindlingHealth:profile(HANDS,0xe5a246,8,3,.38,.46),
 rentHealth:profile(HEAD,0x8c80af,4,3,-.45,.68),
 sicced:profile(HEAD,0x9b77df,9,3,1.2,.62),
 falseBearing:profile(HEAD,0xd2a3ed,0,2,-2.7,.73),
 dread:profile(HANDS,0x9d7ab9,3,3,.95,.53),
 lingering:profile(FEET,0x91a4ba,3,4,.5,.55),
 aggravated:profile(HANDS,0xe77e83,2,5,1.75,.54)
});
const replacesLegacy=id=>profiles[id]?.shape>=6; // Planar volumes and the colorless Fey halo replace old preview particles.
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
 float row=floor((p.y+1.0)*4.0),u=fract(p.x*.9-t*.35+sin(row*17.0)*.49);
 float curveY=fract((p.y+1.0)*4.0)-.5-.24*sin(p.x*4.0+row*1.8);
 float taper=sin(u*3.14159);
 float wind=band(curveY,.115*max(.2,taper))*smoothstep(.05,.32,taper);
 // Analytic light-volume impostor: sphere chord, near/far surfaces and a
 // soft finite boundary. The wind ribbons circulate around three latitudes.
 float chord=sqrt(max(0.0,1.0-r*r));
 // Tilt the circulation axis into depth, so the projected latitudes are
 // curved near/far arcs, rather than parallel stripes on a flat disc.
 float nearLat=p.y*.84+p.x*.22+chord*.49,farLat=p.y*.84+p.x*.22-chord*.49;
 float front=atan(p.x*.97-p.y*.25,chord*.87-p.y*.48),back=atan(p.x*.97-p.y*.25,-chord*.87-p.y*.48);
 float nearBelt=band(sin(nearLat*9.8+.25*sin(front*2.0)),.22);
 float farBelt=band(sin(farLat*9.8+.25*sin(back*2.0)),.22);
 float frontFlow=pow(max(0.0,sin(front*2.0-t+nearLat*3.0)),1.8);
 float backFlow=pow(max(0.0,sin(back*2.0-t+farLat*3.0)),1.8);
 float blizzard=max(nearBelt*frontFlow,farBelt*backFlow*.30);
 float forge=band(sin(a*3.0+r*7.0-t*.65),.25)*.24;
 float shadow=band(sin(a*4.0-r*16.0-t*1.6),.30)*.45;
 float shell=1.0-smoothstep(.86,1.0,r);
 float rim=band(r-.78,.16)*.30;
 float volume=(.27+.30*chord+rim)*shell;
 float ink=style<.5?arcs:style<1.5?seals:style<2.5?sparks:style<3.5?threads:style<4.5?crystals:style<5.5?echoes:style<6.5?wind:style<7.5?blizzard:style<8.5?forge:shadow;
 float legacyAlpha=ink*pulse*(1.0-smoothstep(.72,1.0,r));
 float interior=ink*shell;
 float alpha=clamp(style<5.5?legacyAlpha:volume+interior*.42,0.0,.94);
 vec3 rgb=mix(vMagicTint,vec3(1.0),min(1.0,ink)*.22);
 if(style>5.5)rgb=mix(vMagicTint,vec3(1.0),clamp(.18*chord+.48*interior+rim,0.0,.86));
 if(style>7.5&&style<8.5)rgb=mix(vMagicTint*.65,vec3(1.0,.85,.37),clamp(chord*.62+interior*.30,0.0,1.0));
 if(style>8.5)rgb=mix(vec3(.012,.007,.023),vMagicTint*.62,clamp(rim*1.7+interior*.65,0.0,.85));
 gl_FragColor=vec4(rgb,alpha);
}`;
function makeMaterial(T){
 const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false,blending:T.NormalBlending,side:T.DoubleSide};
 if(global.HobunjiRenderer?.nodeMaterials&&T.TSL&&T.NodeMaterial){
   const N=T.TSL,{uv,attribute,varying,uniform,vec3,vec4,length,atan,sin,cos,abs,pow,max,min,smoothstep,mix,clamp,step,fract,floor,exp,sqrt}=N;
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
   const row=floor(p.y.add(1).mul(4)),u=fract(p.x.mul(.9).sub(t.mul(.35)).add(sin(row.mul(17)).mul(.49)));
   const curveY=fract(p.y.add(1).mul(4)).sub(.5).sub(sin(p.x.mul(4).add(row.mul(1.8))).mul(.24)),taper=sin(u.mul(Math.PI));
   const wind=smoothstep(max(.2,taper).mul(.04025),max(.2,taper).mul(.115),abs(curveY)).oneMinus().mul(smoothstep(.05,.32,taper));
   const chord=sqrt(max(0,r.mul(r).oneMinus())),latitude=p.y.mul(.84).add(p.x.mul(.22));
   const nearLat=latitude.add(chord.mul(.49)),farLat=latitude.sub(chord.mul(.49)),horizontal=p.x.mul(.97).sub(p.y.mul(.25));
   const front=atan(horizontal,chord.mul(.87).sub(p.y.mul(.48))),back=atan(horizontal,chord.mul(-.87).sub(p.y.mul(.48)));
   const nearBelt=band(sin(nearLat.mul(9.8).add(sin(front.mul(2)).mul(.25))),.22);
   const farBelt=band(sin(farLat.mul(9.8).add(sin(back.mul(2)).mul(.25))),.22);
   const frontFlow=pow(max(0,sin(front.mul(2).sub(t).add(nearLat.mul(3)))),1.8),backFlow=pow(max(0,sin(back.mul(2).sub(t).add(farLat.mul(3)))),1.8);
   const blizzard=max(nearBelt.mul(frontFlow),farBelt.mul(backFlow).mul(.30));
   const forge=band(sin(a.mul(3).add(r.mul(7)).sub(t.mul(.65))),.25).mul(.24);
   const shadow=band(sin(a.mul(4).sub(r.mul(16)).sub(t.mul(1.6))),.30).mul(.45);
   const shell=smoothstep(.86,1,r).oneMinus(),rim=band(r.sub(.78),.16).mul(.30);
   const volume=chord.mul(.30).add(.27).add(rim).mul(shell);
   // All planar and legacy styles share the same bounded quad batch.
   let ink=arcs;
   for(const [i,shape] of [seals,sparks,threads,crystals,echoes,wind,blizzard,forge,shadow].entries())ink=mix(ink,shape,step(i+.5,style.x));
   const interior=ink.mul(shell),legacyAlpha=ink.mul(pulse).mul(smoothstep(.72,1,r).oneMinus());
   const alpha=clamp(mix(legacyAlpha,volume.add(interior.mul(.42)),step(5.5,style.x)),0,.94);
   const lit=mix(tint,vec3(1),min(1,ink).mul(.22));
   const glow=mix(tint,vec3(1),clamp(chord.mul(.18).add(interior.mul(.48)).add(rim),0,.86));
   const hot=mix(tint.mul(.65),vec3(1,.85,.37),clamp(chord.mul(.62).add(interior.mul(.30)),0,1));
   const dark=mix(vec3(.012,.007,.023),tint.mul(.62),clamp(rim.mul(1.7).add(interior.mul(.65)),0,.85));
   m.fragmentNode=vec4(mix(mix(mix(lit,glow,step(5.5,style.x)),hot,step(7.5,style.x)),dark,step(8.5,style.x)),alpha);
   return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_status_glsl',uniforms:{uTime:{value:0}},vertexShader,fragmentShader});
}

// Warp instances are separate: ordinary statuses never ask the GPU for a scene
// capture. Editor GLSL shares its existing color/depth capture; native Three
// uses the renderer-owned shared viewport texture. No CPU readback.
function warpMaterial(T,node){
 const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false,side:T.DoubleSide};
 if(node){
   const N=T.TSL,{uv,attribute,varying,uniform,vec2,vec4,length,atan,sin,cos,exp,max,min,abs,pow,smoothstep,mix,step,clamp,screenUV,screenSize,viewportSharedTexture}=N;
   const m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_refraction_tsl';
   const time=uniform(0);m.uniforms={uTime:time};
   const p=uv().mul(2).sub(1),r=length(p),a=atan(p.y,p.x),style=varying(attribute('magicStyle','vec4'),'vMagicWarpStyle'),flow=varying(attribute('magicFlow','vec2'),'vMagicWarpFlow');
   const t=time.mul(style.z).add(style.w),radial=p.div(max(.13,r)),tangent=vec2(radial.y.negate(),radial.x);
   const edge=smoothstep(.55,.99,r).oneMinus(),wind=sin(p.x.mul(8).sub(t.mul(2)).add(sin(p.y.mul(8)).mul(.8))).mul(8);
   const blizzard=sin(a.mul(4).add(r.mul(14)).sub(t)).mul(9);
   // Sampling farther out compresses surrounding scenery toward the center.
   const pull=exp(r.mul(r).mul(-2.1)).mul(27).mul(smoothstep(.025,.18,r));
   let shift=mix(flow.mul(wind),radial.mul(blizzard).add(tangent.mul(3)),step(6.5,style.x));
   shift=mix(shift,radial.mul(pull).add(tangent.mul(4)),step(8.5,style.x)).mul(edge);
   const haloP=vec2(p.x,p.y.mul(2.35)),haloR=length(haloP),ring=smoothstep(.025,.085,abs(haloR.sub(.62))).oneMinus();
   let lens=ring,haloShift=haloP.div(max(.10,haloR)).mul(ring.mul(10));
   for(let i=0;i<4;i++){
     const orbit=t.add(i*Math.PI/2),center=vec2(cos(orbit).mul(.62),sin(orbit).mul(.62/2.35));
     const d=p.sub(center),distance=length(d),angle=atan(d.y,d.x).sub(orbit.mul(.8));
     const starRadius=cos(angle.mul(5)).mul(.045).add(.105);
     const mask=smoothstep(.0,.025,distance.sub(starRadius)).oneMinus();
     lens=max(lens,mask);haloShift=haloShift.add(d.div(max(.025,distance)).mul(mask.mul(18)));
   }
   const pure=step(9.5,style.x);
   shift=mix(shift,haloShift,pure);
   const sample=viewportSharedTexture(clamp(screenUV.add(shift.mul(vec2(1,-1)).div(screenSize)),.001,.999)).rgb;
   m.fragmentNode=vec4(sample,mix(edge.mul(mix(.55,.9,step(8.5,style.x))),lens,pure));return m;
 }
 return new T.ShaderMaterial({...common,depthTest:false,name:'gpu_magic_refraction_glsl',uniforms:{uTime:{value:0},sceneColor:{value:null},sceneDepth:{value:null},resolution:{value:new T.Vector2(1,1)}},
 vertexShader:'attribute vec4 magicStyle;attribute vec2 magicFlow;varying vec2 vUv;varying vec4 vStyle;varying vec2 vFlow;void main(){vUv=uv;vStyle=magicStyle;vFlow=magicFlow;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}',
 fragmentShader:'uniform sampler2D sceneColor,sceneDepth;uniform vec2 resolution;uniform float uTime;varying vec2 vUv,vFlow;varying vec4 vStyle;void main(){vec2 screen=gl_FragCoord.xy/resolution;if(gl_FragCoord.z>texture2D(sceneDepth,screen).x+.00015)discard;vec2 p=vUv*2.0-1.0;float r=length(p),a=atan(p.y,p.x),t=uTime*vStyle.z+vStyle.w;vec2 radial=p/max(.13,r),tangent=vec2(-radial.y,radial.x);float edge=1.0-smoothstep(.55,.99,r);vec2 shift=mix(vFlow*sin(p.x*8.0-t*2.0+sin(p.y*8.0)*.8)*8.0,radial*sin(a*4.0+r*14.0-t)*9.0+tangent*3.0,step(6.5,vStyle.x));shift=mix(shift,radial*exp(-r*r*2.1)*27.0*smoothstep(.025,.18,r)+tangent*4.0,step(8.5,vStyle.x))*edge;float alpha=edge*mix(.55,.9,step(8.5,vStyle.x));if(vStyle.x>9.5){vec2 hp=vec2(p.x,p.y*2.35);float hr=length(hp),ring=1.0-smoothstep(.025,.085,abs(hr-.62));alpha=ring;shift=hp/max(.10,hr)*ring*10.0;for(int i=0;i<4;i++){float orbit=t+float(i)*1.5707963;vec2 d=p-vec2(cos(orbit)*.62,sin(orbit)*.62/2.35);float distance=length(d),angle=atan(d.y,d.x)-orbit*.8;float starRadius=.105+.045*cos(angle*5.0);float mask=1.0-smoothstep(0.0,.025,distance-starRadius);alpha=max(alpha,mask);shift+=d/max(.025,distance)*mask*18.0;}}if(alpha<.001)discard;gl_FragColor=vec4(texture2D(sceneColor,clamp(screen+shift/resolution,vec2(.001),vec2(.999))).rgb,alpha);\n#include <encodings_fragment>\n}'});
}
function makeAuxMesh(T,scene,geo,mat,cap,name){
 const mesh=new T.InstancedMesh(geo,mat,cap);mesh.name=name;mesh.count=0;mesh.visible=false;mesh.frustumCulled=false;mesh.raycast=()=>{};mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);scene.add(mesh);return mesh;
}
function pebbleGeometry(T){
 // Exact Hronal lich shrapnel primitive (TetrahedronGeometry(.11)); shrink
 // to pebble size and repeat six static copies. Animation is vertex-side.
 const source=new T.TetrahedronGeometry(.11),positions=source.attributes.position.array,normal=source.attributes.normal.array,n=positions.length/3,vertices=new Float32Array(positions.length*6),normals=new Float32Array(normal.length*6),indices=new Float32Array(n*6);
 for(let i=0;i<6;i++){vertices.set(positions,i*positions.length);normals.set(normal,i*normal.length);indices.fill(i,i*n,(i+1)*n);}
 source.dispose();const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(vertices,3));g.setAttribute('normal',new T.BufferAttribute(normals,3));g.setAttribute('pebbleIndex',new T.BufferAttribute(indices,1));return g;
}
function pebbleMaterial(T,node){
 const common={depthTest:true,depthWrite:true,toneMapped:false};
 if(node){
   const N=T.TSL,{positionLocal,attribute,uniform,vec3,vec4,sin,cos,mix,step,fract,abs}=N,m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_lich_pebbles_tsl';
   const time=uniform(0);m.uniforms={uTime:time};const i=attribute('pebbleIndex','float'),style=attribute('magicStyle','vec4'),a=time.mul(.7).add(i.mul(2.399963)).add(style.w),r=sin(i.mul(7.7)).mul(.07).add(.32),q=positionLocal.mul(.30),spin=a.mul(2);
   m.positionNode=vec3(q.x.mul(cos(spin)).sub(q.z.mul(sin(spin))),q.y,q.x.mul(sin(spin)).add(q.z.mul(cos(spin)))).add(vec3(cos(a).mul(r),sin(a.mul(1.6).add(i)).mul(.20),sin(a).mul(.30)));
   const color=mix(vec3(.171,.124,.100),vec3(.83,.21,.035),step(.77,fract(i.mul(.37))));m.fragmentNode=vec4(color.mul(abs(attribute('normal','vec3').y).mul(.32).add(.68)),1);return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_lich_pebbles_glsl',uniforms:{uTime:{value:0}},vertexShader:'attribute float pebbleIndex;attribute vec4 magicStyle;uniform float uTime;varying vec3 vColor;void main(){float i=pebbleIndex,a=uTime*.7+i*2.399963+magicStyle.w,r=sin(i*7.7)*.07+.32;vec3 q=position*.30;float spin=a*2.0;vec3 p=vec3(q.x*cos(spin)-q.z*sin(spin),q.y,q.x*sin(spin)+q.z*cos(spin))+vec3(cos(a)*r,sin(a*1.6+i)*.20,sin(a)*.30);vColor=mix(vec3(.171,.124,.100),vec3(.83,.21,.035),step(.77,fract(i*.37)))*(abs(normal.y)*.32+.68);gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.0);}',fragmentShader:'varying vec3 vColor;void main(){gl_FragColor=vec4(vColor,1.0);\n#include <encodings_fragment>\n}'});
}

function createBatch(scene,limit=capacity,options={}){
 const T=global.THREE;if(!scene||!T?.InstancedMesh||!T?.InstancedBufferAttribute)return null;
 const cap=Math.max(1,Math.min(capacity,Math.floor(limit)||capacity));
 const geo=new T.PlaneGeometry(1,1);
 let mat;
 try{mat=makeMaterial(T);}catch(error){geo.dispose();throw error;}
 const colors=new T.InstancedBufferAttribute(new Float32Array(cap*3),3),styles=new T.InstancedBufferAttribute(new Float32Array(cap*4),4);
 colors.setUsage(T.DynamicDrawUsage);styles.setUsage(T.DynamicDrawUsage);
 geo.setAttribute('magicTint',colors);geo.setAttribute('magicStyle',styles);
 const mesh=new T.InstancedMesh(geo,mat,cap);
 mesh.name='gpu_magic_status_batch';mesh.renderOrder=3;mesh.count=0;mesh.frustumCulled=false;mesh.visible=false;mesh.raycast=()=>{};
 mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;
 mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
 scene.add(mesh);
 const position=new T.Vector3(),scale=new T.Vector3(),toward=new T.Vector3(),cameraRotation=new T.Quaternion(),sceneRotation=new T.Quaternion(),matrix=new T.Matrix4(),inverse=new T.Matrix4(),tint=new T.Color();
 const viewRotation=new T.Quaternion(),billboardRotation=new T.Quaternion(),roll=new T.Quaternion(),axis=new T.Vector3(0,0,1),flow=new T.Vector3(); // Project actual world movement direction into the camera-facing wind artwork.
 const node=!!(global.HobunjiRenderer?.nodeMaterials&&T.TSL&&T.NodeMaterial),warpContext=options.refractionContext;
 let warp=null,pebbles=null,warpCount=0,pebbleCount=0,fireCount=0,fireSource=options.fireTemplate||null,loadingFire=false,previousTime=null,fireDelta=0;
 const fireSlots=[],MAX_FIRE_ANCHORS=8; // Canonical mini fire is capped separately; no extra ambient emitters for offscreen actors.
 function aux(kind){
   const isWarp=kind==='warp',g=isWarp?new T.PlaneGeometry(1,1):pebbleGeometry(T),m=isWarp?warpMaterial(T,node):pebbleMaterial(T,node),a=new T.InstancedBufferAttribute(new Float32Array(cap*4),4);
   a.setUsage(T.DynamicDrawUsage);g.setAttribute('magicStyle',a);
   let flowAttr=null;if(isWarp){flowAttr=new T.InstancedBufferAttribute(new Float32Array(cap*2),2);flowAttr.setUsage(T.DynamicDrawUsage);g.setAttribute('magicFlow',flowAttr);}
   const object=makeAuxMesh(T,scene,g,m,cap,'gpu_magic_'+kind+'_batch');object.renderOrder=isWarp?900:3;
   let detach=null;if(isWarp&&!node){try{detach=warpContext.registerRefractionMesh(object);}catch(e){scene.remove(object);g.dispose();m.dispose();throw e;}}
   return {object,style:a,flow:flowAttr,detach};
 }
 function destroyAux(a){if(!a)return;a.detach?.();a.object.parent?.remove(a.object);a.object.dispose?.();a.object.geometry.dispose();a.object.material.dispose();}
 function addAux(a,i,p,phase,fx,fy){a.object.setMatrixAt(i,matrix);a.style.setXYZW(i,p.shape,p.frequency,p.speed,phase);a.flow?.setXY(i,fx,fy);}
 function finishAux(a,n){if(!a)return;a.object.count=n;a.object.visible=n>0;if(n){upload(a.object.instanceMatrix,n*16);upload(a.style,n*4);if(a.flow)upload(a.flow,n*2);a.object.material.uniforms.uTime.value=mat.uniforms.uTime.value;}}
 function getFire(){
   if(fireSource)return fireSource;const owner=global.AuthoredFurniture,cached=owner?.peek?.('campfire')?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false);
   if(cached)return fireSource=cached;
   if(!loadingFire&&owner?.load){loadingFire=true;Promise.resolve(owner.load('campfire')).then(d=>{if(!disposed)fireSource=d?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;}).catch(()=>{});}
   return null;
 }
 function addFire(){
   if(fireCount>=MAX_FIRE_ANCHORS||!global.AuthoredFurniture?.createEmitterVisual)return false;
   const source=getFire();if(!source)return false;
   let slot=fireSlots[fireCount];if(!slot){
     const anchor=new T.Group();anchor.name='gpu_magic_canonical_mini_fire';anchor.userData.noOutline=true;scene.add(anchor);
     const e=JSON.parse(JSON.stringify(source));delete e.attachedPartId;delete e.emissionOrigins;e.position={x:0,y:0,z:0};
     e.size=Math.max(.018,(source.size||.19)*.24);e.radius=(source.radius||.13)*.48;e.speed=(source.speed||.7)*.30;e.spread=(source.spread||.3)*.36;e.gravity=(source.gravity||0)*.36;e.rate=Math.max(3,Math.round((source.rate||38)*.19));
     try{const visual=global.AuthoredFurniture.createEmitterVisual(anchor,e,8);if(!visual)throw Error('Canonical fire visual unavailable');if(visual.points)visual.points.renderOrder=3;slot={anchor,visual};fireSlots.push(slot);slot.visual.update?.(.05,true);}catch(e){scene.remove(anchor);return false;}
   }
   slot.anchor.position.copy(position);slot.anchor.visible=true;fireCount++;return true;
 }
 const slotProfiles=new Array(cap),slotPhases=new Float32Array(cap); // Palette/style buffers change only when slot ownership changes.
 let count=0,admitted=0,pureHalos=0,dropped=0,ready=false,disposed=false,appearanceDirty=false,uploadBytes=0;
 function begin(camera,time){
   count=0;admitted=0;pureHalos=0;dropped=0;warpCount=0;pebbleCount=0;fireCount=0;appearanceDirty=false;uploadBytes=0;ready=!!camera&&!disposed;
   fireDelta=previousTime===null?.05:Math.max(0,Math.min(.05,time-previousTime));previousTime=time;
   if(!ready)return;
   scene.updateWorldMatrix(true,false);inverse.copy(scene.matrixWorld).invert();
   camera.getWorldQuaternion(cameraRotation);viewRotation.copy(cameraRotation).invert();toward.set(0,0,1).applyQuaternion(cameraRotation);
   scene.getWorldQuaternion(sceneRotation);cameraRotation.premultiply(sceneRotation.invert());
   mat.uniforms.uTime.value=Number.isFinite(time)?time%4096:0;
 }
 function add(id,anatomy,phase=0,direction=null){
   const p=profiles[id];if(!ready||!p||!anatomy?.resolve)return false;
   let localizedFire=false,fx=1,fy=0;billboardRotation.copy(cameraRotation);
   if(p.shape===6&&direction){flow.set(Number(direction.x)||0,0,Number(direction.y)||0).applyQuaternion(viewRotation);const angle=Math.atan2(flow.y,flow.x);if(flow.x*flow.x+flow.y*flow.y>1e-8){fx=Math.cos(angle);fy=Math.sin(angle);billboardRotation.multiply(roll.setFromAxisAngle(axis,angle));}}
   for(let i=0;i<p.anchors.length;i++){
     if(admitted>=cap){dropped++;continue;}
     if(!anatomy.resolve(p.anchors[i],position)||!Number.isFinite(position.x+position.y+position.z))continue;
     // A tiny camera-facing offset avoids burying a cue inside the hand/portrait,
     // but normal world depth still occludes it behind walls and other actors.
     position.addScaledVector(toward,.055);
     if(p.shape===10)position.y+=.38; // Above the head, not painted on the face.
     position.applyMatrix4(inverse);
     scale.set(p.size*(p.shape===6?1.55:1),p.size,p.size);matrix.compose(position,billboardRotation,scale);
     const slotPhase=Math.fround(phase+i*.87);
     if(p.shape===10){
       if(node||warpContext?.canRefraction){warp??=aux('warp');addAux(warp,warpCount++,p,slotPhase,1,0);pureHalos++;admitted++;}
       continue; // No tinted quad, not even on unsupported renderers.
     }
     admitted++;mesh.setMatrixAt(count,matrix);
     if(slotProfiles[count]!==p||slotPhases[count]!==slotPhase){
       slotProfiles[count]=p;slotPhases[count]=slotPhase;appearanceDirty=true;
       tint.setHex(p.tint);colors.setXYZ(count,tint.r,tint.g,tint.b);
       styles.setXYZW(count,p.shape,p.frequency,p.speed,slotPhase);
     }
     if(p.shape===6||p.shape===7||p.shape===9){if(node||warpContext?.canRefraction){warp??=aux('warp');addAux(warp,warpCount++,p,slotPhase,fx,fy);}}
     if(p.shape===8){pebbles??=aux('pebbles');addAux(pebbles,pebbleCount++,p,slotPhase,1,0);localizedFire=addFire()||localizedFire;}
     count++;
   }
   return localizedFire;
 }
 function upload(attr,n){if(attr.clearUpdateRanges){attr.clearUpdateRanges();attr.addUpdateRange(0,n);}else if(attr.updateRange){attr.updateRange.offset=0;attr.updateRange.count=n;}attr.needsUpdate=true;}
 function end(){
   if(disposed)return;
   mesh.count=count;mesh.visible=ready&&count>0;
   if(count){upload(mesh.instanceMatrix,count*16);uploadBytes=count*64;if(appearanceDirty){upload(colors,count*3);upload(styles,count*4);uploadBytes+=count*28;}}
   finishAux(warp,warpCount);finishAux(pebbles,pebbleCount);uploadBytes+=warpCount*88+pebbleCount*80;
   for(let i=0;i<fireSlots.length;i++){const slot=fireSlots[i];slot.anchor.visible=i<fireCount;if(i<fireCount&&fireDelta>0)slot.visual.update?.(fireDelta,true);}
   while(fireSlots.length>fireCount){const slot=fireSlots.pop();slot.visual.dispose?.();scene.remove(slot.anchor);}
 }
 function dispose(){if(disposed)return;disposed=true;scene.remove(mesh);mesh.dispose?.();geo.dispose();mat.dispose();destroyAux(warp);destroyAux(pebbles);for(const slot of fireSlots){slot.visual.dispose?.();scene.remove(slot.anchor);}fireSlots.length=0;}
 return Object.freeze({scene,begin,add,end,dispose,remaining:()=>cap-admitted,debugSnapshot:()=>({anchors:admitted,lightAnchors:count,pureHalos,dropped,capacity:cap,uploadBytes,drawCalls:Number(count>0)+Number(warpCount>0)+Number(pebbleCount>0)+fireCount,warpAnchors:warpCount,pebbleAnchors:pebbleCount,canonicalFireAnchors:fireCount,refractionBackend:node?'native-viewport':warpContext?.canRefraction?'editor-capture':'unavailable',backend:mat.isNodeMaterial?'webgpu-tsl':'webgl-glsl'})});
}
global.GpuMagicStatusVfx=Object.freeze({ids,profiles,replacesLegacy,has:id=>Object.prototype.hasOwnProperty.call(profiles,id),createBatch});
})(window);
