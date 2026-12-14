// GPU-only procedural artwork for magical status cues. One bounded instanced
// billboard batch; the CPU supplies live anatomical anchors, never particles.
(function(global){
'use strict';
const HANDS=Object.freeze(['leftHand','rightHand']),FEET=Object.freeze(['leftFoot','rightFoot']),HEAD=Object.freeze(['head']),PORTRAIT=Object.freeze(['portrait']),HEAD_PARTICLES=Object.freeze(['headParticles']),SHOULDERS=Object.freeze(['leftShoulder','rightShoulder']),EYES=Object.freeze(['leftEye','rightEye']),EXTREMITIES=Object.freeze([...HANDS,...FEET]);
const EYE_SCALE=.3,EYE_DIAMETER=.13*EYE_SCALE; // Small spherical eye volumes, centered on skinned authored eye pixels.
const profile=(anchors,tint,shape,frequency,speed,size)=>Object.freeze({anchors,tint,shape,frequency,speed,size});
// Palette and anatomical metaphors originate in the existing editor recipes.
// Shape 0: wind arcs; 1: seals; 2: sparks; 3: hanging/ascending threads;
// 4: crystalline glints; 5: illusory double pulses; 6: directional wind;
// 7: contained storm volume; 8: Hronal forge/stone; 9: Kanthic inward shadow;
// 10: luminous knockout halo; 11: Ohthic ghost light; 12: Fey slow curl.
const profiles=Object.freeze({
 livingGust:profile(HANDS,0xc9effb,7,4,2.7,.54), // Presentation-only held enchantment; never a resource status.
 furiousStamina:profile(HANDS,0xff8850,8,7,2.8,.54),
 unshackledStamina:profile(HANDS,0xcde9ff,11,3,0.65,.57),
 weightlessStamina:profile(FEET,0xe0f3ff,11,4,0.55,.62),
 moralizedStamina:profile(HANDS,0xc9effb,7,4,-3.2,.64),
 resoluteFooting:profile(FEET,0xd8e7ff,11,6,0.48,.62),
 resoluteHealth:profile(PORTRAIT,0xe8efff,11,5,0.48,.74),
 mirroredHealth:profile(HANDS,0xb0c7dd,9,4,.65,.55),
 windblownStamina:profile(Object.freeze(['body']),0xe7f5ff,6,12,1.7,1.5),
 leadboundStamina:profile(FEET,0x777e88,8,3,-.35,.62),
 soulweightedHealth:profile(PORTRAIT,0x9274bb,9,3,.8,.75),
 veilmarkedHealth:profile(PORTRAIT,0xa1d8d5,11,5,1.35,.70),
 currentStamina:profile(FEET,0x7ad9ff,7,5,4.5,.58),
 temperedFooting:profile(FEET,0xecae6c,8,6,.65,.58),
 pactHealth:profile(HANDS,0x976ec9,9,8,-.75,.73),
 guardianHealth:profile(PORTRAIT,0xf4f0e7,11,4,0.5,.68),
 dementedStamina:profile(HEAD_PARTICLES,0xd2a0ee,12,4,2,1.08),
 panickedStamina:profile(HEAD_PARTICLES,0xffae55,12,9,0.68,.72),
 hypedStamina:profile(HANDS,0xffef9b,12,4,0.62,.63),
 entrancedHealth:profile(HEAD_PARTICLES,0xd2a0ee,12,6,0.55,.57),
 frostbittenStamina:profile(FEET,0xc9eaff,7,6,3.6,.46),
 burningHealth:profile(FEET,0xffad4e,8,8,2.1,.53), // Canonical localized fire only.
 kindlingHealth:profile(HANDS,0xe5a246,8,3,.38,.46),
 rentHealth:profile(PORTRAIT,0x32b4e5,11,3,-.45,.68),
 sicced:profile(PORTRAIT,0x9b77df,9,3,1.2,.62),
 falseBearing:profile(HEAD_PARTICLES,0xd2a3ed,12,2,0.7,.73),
 dread:profile(SHOULDERS,0xf0ead8,11,3,0.56,.53),
 lingering:profile(PORTRAIT,0x91a4ba,9,4,.5,.55),
 aggravated:profile(PORTRAIT,0xe77e83,8,5,1.75,.54),
 disoriented:profile(PORTRAIT,0xb9a2e9,12,4,.48,.58),
 trembling:profile(PORTRAIT,0xdca2cc,12,7,.85,.5),
 startled:profile(PORTRAIT,0xf8c49d,12,6,.95,.55),
 exposed:profile(PORTRAIT,0xb9c9df,11,4,.7,.55),
 sapped:profile(PORTRAIT,0x8b849c,9,4,.5,.55),
 unsteady:profile(FEET,0x9acfee,7,5,1.5,.48),
 reeling:profile(PORTRAIT,0xa8d7e9,7,4,2.1,.53),
 heavy:profile(FEET,0x9b806d,8,3,.5,.48),
 sluggish:profile(PORTRAIT,0x8aafc9,7,4,.8,.5),
 brittle:profile(FEET,0xc8bba2,8,6,.9,.48),
 taxed:profile(PORTRAIT,0xc68c68,8,4,1,.5),
 enfeebled:profile(PORTRAIT,0x927eb0,9,5,.65,.55),
 inhibited:profile(PORTRAIT,0xa5c5c8,11,4,.6,.55)
});
const trembleWarpProfile=Object.freeze({shape:6,frequency:0,speed:profiles.windblownStamina.speed*8}); // Reuse the wind refraction wave at eight times its normal speed.
 const replacesLegacy=id=>profiles[id]?.shape>=6; // Planar volumes and the colorless Fey halo replace old preview particles.
const nonMagicalTimed=new Set(['exposed','sapped','unsteady','reeling','heavy','sluggish','brittle','taxed','enfeebled','inhibited','lingering','aggravated']); // Retain editor recipes, but never admit mundane combat mastery statuses to gameplay VFX.
const fixedColors=new Set(['leadboundStamina','frostbittenStamina','temperedFooting']); // Authored solid casing materials are not magical light.
const isEnabled=id=>Object.hasOwn(profiles,id)&&!nonMagicalTimed.has(id);
const canTint=id=>isEnabled(id)&&!fixedColors.has(id);
const ids=Object.freeze(Object.keys(profiles).filter(id=>id!=='livingGust'&&isEnabled(id))),capacity=128; // One scene-wide draw, with player admission first.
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
 float gust=t*3.8;
 float nearBelt=band(sin(nearLat*14.0+.85*sin(front*3.0-gust*.7)+.28*sin(front*7.0+gust)),.34);
 float farBelt=band(sin(farLat*14.0+.75*sin(back*3.0-gust*.7)),.30);
 float frontFlow=smoothstep(-.35,.55,sin(front*3.0-gust+nearLat*5.0));
 float backFlow=smoothstep(-.35,.55,sin(back*3.0-gust+farLat*5.0));
 float shear=band(sin(nearLat*21.0-front*2.0+.7*sin(front*5.0+gust*1.2)),.20)*smoothstep(.0,.8,sin(front*4.0+gust*1.6));
 float blizzard=max(max(nearBelt*frontFlow,farBelt*backFlow*.48),shear*.85);
 float ghost=band(sin(a*3.0+r*5.0-t*1.3),.46)*(.45+.35*chord);
 float dream=band(sin(nearLat*10.0+1.35*sin(front*2.0-t*.42)),.31)*smoothstep(-.5,.65,sin(front*2.0-t+nearLat*4.0));
 float forge=band(sin(a*3.0+r*7.0-t*.65),.25)*.24;
 float shadow=band(sin(a*4.0-r*16.0-t*1.6),.30)*.45;
 float shell=1.0-smoothstep(.86,1.0,r);
 float rim=band(r-.78,.16)*.30;
 float volume=(.27+.30*chord+rim)*shell;
 float ink=style<.5?arcs:style<1.5?seals:style<2.5?sparks:style<3.5?threads:style<4.5?crystals:style<5.5?echoes:style<6.5?wind:style<7.5?blizzard:style<8.5?forge:style<10.5?shadow:style<11.5?ghost:dream;
 float legacyAlpha=ink*pulse*(1.0-smoothstep(.72,1.0,r));
 float interior=ink*shell;
 float alpha=clamp(style<5.5?legacyAlpha:volume+interior*.42,0.0,.94);if(style>5.5&&style<6.5)alpha=wind*(1.0-smoothstep(.75,1.0,abs(p.x)));
 vec3 rgb=mix(vMagicTint,vec3(1.0),min(1.0,ink)*.22);
 if(style>5.5)rgb=mix(vMagicTint,vec3(1.0),clamp(.18*chord+.48*interior+rim,0.0,.86));
 if(style>7.5&&style<8.5)rgb=mix(vMagicTint*.65,mix(vMagicTint,vec3(1.0),.65),clamp(chord*.62+interior*.30,0.0,1.0));
 if(style>8.5&&style<9.5)rgb=mix(vec3(.012,.007,.023),vMagicTint*.62,clamp(rim*1.7+interior*.65,0.0,.85));
 if(style>10.5&&style<11.5){rgb=mix(vMagicTint,vec3(1.0),clamp(.38+ghost*.55,0.0,1.0));alpha*=.65;}
 if(style>11.5)rgb=mix(vMagicTint,vec3(1.0),clamp(.1+dream*.65,0.0,.85));
 if(style>9.5&&style<10.5){vec2 hp=vec2(p.x,p.y*2.35);float h=1.0-smoothstep(.025,.085,abs(length(hp)-.62));for(int i=0;i<4;i++){float o=t+float(i)*1.5707963;vec2 d=p-vec2(cos(o)*.62,sin(o)*.62/2.35);h=max(h,1.0-smoothstep(0.0,.025,length(d)-(.105+.045*cos((atan(d.y,d.x)-o*.8)*5.0))));}alpha=h;rgb=mix(vMagicTint,vec3(1.0),.2);}
 if((style>7.5&&style<9.5)||style>10.5){float luminousHalo=exp(-5.0*max(0.0,r-.62))* (1.0-smoothstep(.87,1.0,r));rgb=rgb*1.28+vMagicTint*(.26*chord+.68*rim+.24*interior+.23*luminousHalo);alpha=max(clamp((.72+.31*interior+.13*rim)*shell,0.0,.99),luminousHalo*.26);}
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
   const gust=t.mul(3.8);
   const nearBelt=band(sin(nearLat.mul(14).add(sin(front.mul(3).sub(gust.mul(.7))).mul(.85)).add(sin(front.mul(7).add(gust)).mul(.28))),.34);
   const farBelt=band(sin(farLat.mul(14).add(sin(back.mul(3).sub(gust.mul(.7))).mul(.75))),.30);
   const frontFlow=smoothstep(-.35,.55,sin(front.mul(3).sub(gust).add(nearLat.mul(5)))),backFlow=smoothstep(-.35,.55,sin(back.mul(3).sub(gust).add(farLat.mul(5))));
   const shear=band(sin(nearLat.mul(21).sub(front.mul(2)).add(sin(front.mul(5).add(gust.mul(1.2))).mul(.7))),.20).mul(smoothstep(0,.8,sin(front.mul(4).add(gust.mul(1.6)))));
   const blizzard=max(max(nearBelt.mul(frontFlow),farBelt.mul(backFlow).mul(.48)),shear.mul(.85));
   const ghost=band(sin(a.mul(3).add(r.mul(5)).sub(t.mul(1.3))),.46).mul(chord.mul(.35).add(.45));
   const dream=band(sin(nearLat.mul(10).add(sin(front.mul(2).sub(t.mul(.42))).mul(1.35))),.31).mul(smoothstep(-.5,.65,sin(front.mul(2).sub(t).add(nearLat.mul(4)))));
   const forge=band(sin(a.mul(3).add(r.mul(7)).sub(t.mul(.65))),.25).mul(.24);
   const shadow=band(sin(a.mul(4).sub(r.mul(16)).sub(t.mul(1.6))),.30).mul(.45);
   const shell=smoothstep(.86,1,r).oneMinus(),rim=band(r.sub(.78),.16).mul(.30);
   const volume=chord.mul(.30).add(.27).add(rim).mul(shell);
   // All planar and legacy styles share the same bounded quad batch.
   let ink=arcs;
   for(const [i,shape] of [seals,sparks,threads,crystals,echoes,wind,blizzard,forge,shadow,shadow,ghost,dream].entries())ink=mix(ink,shape,step(i+.5,style.x));
   const interior=ink.mul(shell),legacyAlpha=ink.mul(pulse).mul(smoothstep(.72,1,r).oneMinus());
   const alpha=mix(clamp(mix(legacyAlpha,volume.add(interior.mul(.42)),step(5.5,style.x)),0,.94),wind.mul(smoothstep(.75,1,abs(p.x)).oneMinus()),step(5.5,style.x).mul(step(6.5,style.x).oneMinus()));
   const lit=mix(tint,vec3(1),min(1,ink).mul(.22));
   const glow=mix(tint,vec3(1),clamp(chord.mul(.18).add(interior.mul(.48)).add(rim),0,.86));
   const hot=mix(tint.mul(.65),mix(tint,vec3(1),.65),clamp(chord.mul(.62).add(interior.mul(.30)),0,1));
   const dark=mix(vec3(.012,.007,.023),tint.mul(.62),clamp(rim.mul(1.7).add(interior.mul(.65)),0,.85));
   let rgb=mix(mix(mix(lit,glow,step(5.5,style.x)),hot,step(7.5,style.x)),dark,step(8.5,style.x));
   rgb=mix(rgb,mix(tint,vec3(1),clamp(ghost.mul(.55).add(.38),0,1)),step(10.5,style.x));rgb=mix(rgb,mix(tint,vec3(1),clamp(dream.mul(.65).add(.1),0,.85)),step(11.5,style.x));
   const haloP=N.vec2(p.x,p.y.mul(2.35));let halo=band(length(haloP).sub(.62),.085);
   for(let i=0;i<4;i++){const o=t.add(i*Math.PI/2),d=p.sub(N.vec2(cos(o).mul(.62),sin(o).mul(.62/2.35)));halo=max(halo,smoothstep(0,.025,length(d).sub(cos(atan(d.y,d.x).sub(o.mul(.8)).mul(5)).mul(.045).add(.105))).oneMinus());}
   const isHalo=step(9.5,style.x).mul(step(10.5,style.x).oneMinus()),isGhost=step(10.5,style.x).mul(step(11.5,style.x).oneMinus());
   const luminous=step(7.5,style.x).mul(step(9.5,style.x).oneMinus()).add(step(10.5,style.x));
   const luminousHalo=exp(max(0,r.sub(.62)).mul(-5)).mul(smoothstep(.87,1,r).oneMinus());
   const glowRgb=rgb.mul(1.28).add(tint.mul(chord.mul(.26).add(rim.mul(.68)).add(interior.mul(.24)).add(luminousHalo.mul(.23))));
   const glowAlpha=max(clamp(interior.mul(.31).add(rim.mul(.13)).add(.72).mul(shell),0,.99),luminousHalo.mul(.26));
   m.fragmentNode=vec4(mix(mix(rgb,glowRgb,luminous),mix(tint,vec3(1),.2),isHalo),mix(mix(alpha.mul(mix(1,.65,isGhost)),glowAlpha,luminous),halo,isHalo));
   return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_status_glsl',uniforms:{uTime:{value:0}},vertexShader,fragmentShader});
}

// Original distortion-demo "Wind lines · directional" artwork. A separate
 // lightweight batch avoids executing the wind strokes for unrelated aura pixels.
 function directionalWindMaterial(T,node){
   const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false,side:T.DoubleSide};
   if(node){
     const N=T.TSL,{uv,attribute,varying,uniform,vec4,sin,fract,clamp,smoothstep,max,abs}=N;
     const m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_directional_wind_tsl';
     const clock=uniform(0);m.uniforms={uTime:clock};
     const style=varying(attribute('magicStyle','vec4'),'vWindStyle'),tint=varying(attribute('magicTint','vec3'),'vWindTint'),p=uv(),time=clock.add(style.w.mul(.1));
     let ink=N.float(0);
     for(let j=0;j<profiles.windblownStamina.frequency;j++){
       const seed=fract(sin(N.float((j+1)*127.1)).mul(43758.5453)),x=fract(seed.add(time.mul(style.z).mul(seed.mul(.6).add(.7))));
       const dx=p.x.sub(x).div(.35),y=seed.sub(.5).mul(.065).add((j+.5)/profiles.windblownStamina.frequency);
       const bend=sin(dx.mul(Math.PI).add(seed.mul(2))).mul(.09).add(dx.mul(dx).mul(.1)).mul(1.2);
       const taper=sin(clamp(dx.add(.5),0,1).mul(Math.PI));
       const stroke=smoothstep(.013*.42,.013,abs(p.y.sub(y).sub(bend)).div(max(.15,taper))).oneMinus().mul(taper);
       ink=max(ink,stroke);
     }
     const edge=smoothstep(0,.08,p.x).mul(smoothstep(.92,1,p.x).oneMinus()).mul(smoothstep(0,.06,p.y)).mul(smoothstep(.94,1,p.y).oneMinus());
     m.fragmentNode=vec4(tint,ink.mul(edge).mul(.92));return m;
   }
   return new T.ShaderMaterial({...common,name:'gpu_magic_directional_wind_glsl',uniforms:{uTime:{value:0}},vertexShader,
     fragmentShader:`uniform float uTime;varying vec2 vMagicUv;varying vec3 vMagicTint;varying vec4 vMagicStyle;
     float hash(float n){return fract(sin(n*127.1)*43758.5453);}
     void main(){float ink=0.0,clock=uTime+vMagicStyle.w*.1;vec2 p=vMagicUv;
       for(int i=0;i<${profiles.windblownStamina.frequency};i++){float j=float(i),seed=hash(j+1.0),x=fract(seed+clock*vMagicStyle.z*(.7+.6*seed));
         float dx=(p.x-x)/.35,y=(j+.5)/${profiles.windblownStamina.frequency}.0+(seed-.5)*.065;
         float bend=1.2*(sin(dx*3.14159265+seed*2.0)*.09+dx*dx*.1),taper=sin(clamp(dx+.5,0.0,1.0)*3.14159265);
         float stroke=(1.0-smoothstep(.013*.42,.013,abs(p.y-y-bend)/max(.15,taper)))*taper;ink=max(ink,stroke);}
       float edge=smoothstep(0.0,.08,p.x)*(1.0-smoothstep(.92,1.0,p.x))*smoothstep(0.0,.06,p.y)*(1.0-smoothstep(.94,1.0,p.y));
       gl_FragColor=vec4(vMagicTint,ink*edge*.92);
     }`});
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
   const blizzard=sin(a.mul(5).add(r.mul(18)).sub(t.mul(3.8)).add(sin(a.mul(3).add(t.mul(2))).mul(.7))).mul(15);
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
 fragmentShader:'uniform sampler2D sceneColor,sceneDepth;uniform vec2 resolution;uniform float uTime;varying vec2 vUv,vFlow;varying vec4 vStyle;void main(){vec2 screen=gl_FragCoord.xy/resolution;if(gl_FragCoord.z>texture2D(sceneDepth,screen).x+.00015)discard;vec2 p=vUv*2.0-1.0;float r=length(p),a=atan(p.y,p.x),t=uTime*vStyle.z+vStyle.w;vec2 radial=p/max(.13,r),tangent=vec2(-radial.y,radial.x);float edge=1.0-smoothstep(.55,.99,r);vec2 shift=mix(vFlow*sin(p.x*8.0-t*2.0+sin(p.y*8.0)*.8)*8.0,radial*sin(a*5.0+r*18.0-t*3.8+.7*sin(a*3.0+t*2.0))*15.0+tangent*3.0,step(6.5,vStyle.x));shift=mix(shift,radial*exp(-r*r*2.1)*27.0*smoothstep(.025,.18,r)+tangent*4.0,step(8.5,vStyle.x))*edge;float alpha=edge*mix(.55,.9,step(8.5,vStyle.x));if(vStyle.x>9.5){vec2 hp=vec2(p.x,p.y*2.35);float hr=length(hp),ring=1.0-smoothstep(.025,.085,abs(hr-.62));alpha=ring;shift=hp/max(.10,hr)*ring*10.0;for(int i=0;i<4;i++){float orbit=t+float(i)*1.5707963;vec2 d=p-vec2(cos(orbit)*.62,sin(orbit)*.62/2.35);float distance=length(d),angle=atan(d.y,d.x)-orbit*.8;float starRadius=.105+.045*cos(angle*5.0);float mask=1.0-smoothstep(0.0,.025,distance-starRadius);alpha=max(alpha,mask);shift+=d/max(.025,distance)*mask*18.0;}}if(alpha<.001)discard;gl_FragColor=vec4(texture2D(sceneColor,clamp(screen+shift/resolution,vec2(.001),vec2(.999))).rgb,alpha);\n#include <encodings_fragment>\n}'});
}
function makeAuxMesh(T,scene,geo,mat,cap,name){
 const mesh=new T.InstancedMesh(geo,mat,cap);mesh.name=name;mesh.count=0;mesh.visible=false;mesh.frustumCulled=false;mesh.raycast=()=>{};mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);scene.add(mesh);return mesh;
}
// One static, densely packed tetrahedron cloud per admitted Hronal anchor.
const PEBBLES_PER_AURA=36; // Six times the previous count; the GPU animates all 36 in a single batch.
const PEBBLE_TEXTURE_PATH='assets/textures/carved_smooth.png';
const pebbleTextures=new WeakMap(); // One shared texture per Three runtime, independent of scene/batch lifetime.
function pebbleTexture(T){
 let tex=pebbleTextures.get(T);if(tex)return tex;
 if(global.document&&T.TextureLoader){
   try{tex=new T.TextureLoader().load(PEBBLE_TEXTURE_PATH);}catch(_){}
 }
 if(!tex){tex=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);tex.needsUpdate=true;}
 if('colorSpace' in tex&&T.SRGBColorSpace)tex.colorSpace=T.SRGBColorSpace;
 else if(T.sRGBEncoding)tex.encoding=T.sRGBEncoding;
 tex.wrapS=tex.wrapT=T.ClampToEdgeWrapping;tex.name=PEBBLE_TEXTURE_PATH;pebbleTextures.set(T,tex);return tex;
}
function pebbleGeometry(T){
 // Same tetrahedron as the Hronal lich. Reuse the existing per-face
 // surface unwrap before duplicating the static geometry, preserving the
 // PNG's own ink treatment instead of generating another outline.
 const source=new T.TetrahedronGeometry(.11);
 let mapped=global.HobunjiSurfaceStretchUV?.mapGeometry?.(source,{avoidCollapsedUvs:true})||source;
 if(mapped.index){const flat=mapped.toNonIndexed();if(mapped!==source)mapped.dispose();mapped=flat;}
 const positions=mapped.attributes.position.array,normal=mapped.attributes.normal.array,uv=mapped.attributes.uv.array,n=positions.length/3;
 const vertices=new Float32Array(positions.length*PEBBLES_PER_AURA),normals=new Float32Array(normal.length*PEBBLES_PER_AURA),uvs=new Float32Array(uv.length*PEBBLES_PER_AURA),indices=new Float32Array(n*PEBBLES_PER_AURA);
 for(let i=0;i<PEBBLES_PER_AURA;i++){vertices.set(positions,i*positions.length);normals.set(normal,i*normal.length);uvs.set(uv,i*uv.length);indices.fill(i,i*n,(i+1)*n);}
 if(mapped!==source)mapped.dispose();source.dispose();
 const g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(vertices,3));g.setAttribute('normal',new T.BufferAttribute(normals,3));g.setAttribute('uv',new T.BufferAttribute(uvs,2));g.setAttribute('pebbleIndex',new T.BufferAttribute(indices,1));return g;
}
function pebbleMaterial(T,node){
 const common={depthTest:true,depthWrite:true,toneMapped:false};
 const map=pebbleTexture(T); // Shared authored texture sampled once per visible fragment.
 if(node){
   const N=T.TSL,{positionLocal,attribute,uniform,vec3,vec4,sin,cos,mix,step,fract,abs,sqrt,max,texture,uv}=N,m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_lich_pebbles_tsl';
   const time=uniform(0);m.uniforms={uTime:time};
   const i=attribute('pebbleIndex','float'),style=attribute('magicStyle','vec4'),seed=fract(i.mul(.61803399)),a=time.mul(seed.mul(.7).add(.8)).add(i.mul(2.399963)).add(style.w);
   // Stratified latitudes and radii, not one thin ring. Most particles
   // circulate just inside the light boundary, leaving room for the limb.
   const y=i.add(.5).div(PEBBLES_PER_AURA).mul(2).sub(1),horizontal=sqrt(max(0,y.mul(y).oneMinus())),radius=seed.mul(.105).add(.315),spin=a.mul(2.1);
   const q=positionLocal.mul(seed.mul(.23).add(.24));
   m.positionNode=vec3(q.x.mul(cos(spin)).sub(q.z.mul(sin(spin))),q.y,q.x.mul(sin(spin)).add(q.z.mul(cos(spin)))).add(vec3(cos(a).mul(horizontal).mul(radius),y.mul(radius).add(sin(a.mul(1.7)).mul(.018)),sin(a).mul(horizontal).mul(radius)));
   const color=mix(vec3(.58,.43,.34),vec3(1,.48,.17),step(.82,fract(i.mul(.37))));
   const art=texture(map,uv()).rgb;
   m.fragmentNode=vec4(art.mul(color).mul(abs(attribute('normal','vec3').y).mul(.32).add(.68)),1);return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_lich_pebbles_glsl',uniforms:{uTime:{value:0},stoneMap:{value:map}},
 vertexShader:'attribute float pebbleIndex;attribute vec4 magicStyle;uniform float uTime;varying vec3 vColor;varying vec2 vStoneUv;void main(){float i=pebbleIndex,seed=fract(i*.61803399),a=uTime*(seed*.7+.8)+i*2.399963+magicStyle.w,y=(i+.5)/36.0*2.0-1.0,h=sqrt(max(0.0,1.0-y*y)),r=seed*.105+.315;vec3 q=position*(seed*.23+.24);float spin=a*2.1;vec3 p=vec3(q.x*cos(spin)-q.z*sin(spin),q.y,q.x*sin(spin)+q.z*cos(spin))+vec3(cos(a)*h*r,y*r+sin(a*1.7)*.018,sin(a)*h*r);vColor=mix(vec3(.58,.43,.34),vec3(1.0,.48,.17),step(.82,fract(i*.37)))*(abs(normal.y)*.32+.68);vStoneUv=uv;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.0);}',
 fragmentShader:'uniform sampler2D stoneMap;varying vec3 vColor;varying vec2 vStoneUv;void main(){gl_FragColor=vec4(texture2D(stoneMap,vStoneUv).rgb*vColor,1.0);\n#include <encodings_fragment>\n}'});
}

// Procedural keyshape channels: three per family, composited in the same mesh.
const animations=Object.freeze(['Rising plumes','Trailing plumes','Bubble volume mitosis','Droplet volume mitosis','Chaotic warping']);
const familySeeds=Object.freeze([1.17,3.41,5.83,8.29,11.71]); // Distinct angular origins and phases, including when families share an animation.
const deformationVariants=Object.freeze(Object.fromEntries(['Tothal','Hronal','Kanthic','Ohthic','Fey'].map(f=>[f,animations])));
const variantFor=Object.freeze({livingGust:1,currentStamina:1,furiousStamina:1,unshackledStamina:0,weightlessStamina:2,resoluteFooting:4,resoluteHealth:0,moralizedStamina:0,mirroredHealth:3,pactHealth:2,guardianHealth:0,soulweightedHealth:3,veilmarkedHealth:4,rentHealth:3,sicced:1,lingering:3,aggravated:0,disoriented:4,trembling:4,startled:0,exposed:4,sapped:3,unsteady:4,reeling:1,heavy:3,sluggish:1,brittle:4,taxed:3,enfeebled:3,inhibited:3,hypedStamina:4,dread:4,panickedStamina:4,entrancedHealth:2,falseBearing:4});
const EYE_EFFECTS_ENABLED=false; // Authored eye coordinates are retained for later reactivation.
const targets=Object.freeze({hands:HANDS,feet:FEET,portrait:PORTRAIT,head:HEAD_PARTICLES});
const familyIndex=shape=>shape===7||shape===6?0:shape===8?1:shape===9?2:shape===11?3:shape===12?4:-1;
const animationIndex=v=>Math.max(0,Math.min(5,Math.floor(Number(v)||0)));
const special=id=>id==='burningHealth'||id==='kindlingHealth'||id==='leadboundStamina'||id==='windblownStamina';
// Shared authored surface textures. A one-pixel white placeholder keeps
// slow/missing assets usable and avoids one image allocation per limb.
const auraTextureCache=new WeakMap();
function auraTexture(T,name,ice=false){
 const key=ice?name+'#ice':name;
 let cache=auraTextureCache.get(T);if(!cache){cache=new Map();auraTextureCache.set(T,cache);}if(cache.has(key))return cache.get(key);
 let texture;
 if(global.document?.createElement&&T.TextureLoader){const canvas=global.document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1,1);texture=new T.Texture(canvas);texture.needsUpdate=true;new T.TextureLoader().load('assets/textures/'+name,loaded=>{let image=loaded.image;if(ice){try{const c=global.document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);const data=ctx.getImageData(0,0,c.width,c.height);for(let i=0;i<data.data.length;i+=4){const a=data.data,y=.2126*a[i]+.7152*a[i+1]+.0722*a[i+2];a[i]=a[i+1]=a[i+2]=Math.round(145+y*.43);}ctx.putImageData(data,0,0);image=c;}catch(_){/* keep the blue vertex tint if the texture cannot be read */}}texture.image=image;texture.needsUpdate=true;loaded.dispose();},undefined,()=>{});}
 else{texture=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);texture.needsUpdate=true;}
 texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.colorSpace=T.SRGBColorSpace;texture.name=key;cache.set(key,texture);return texture;
}
function limbMaterial(T,node,isWarp,daughter=false,field=false){
 const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false,side:T.FrontSide};
 const make=(value)=>({value});
 const values={uTime:0,shape:7,speed:1,phase:0,warpStrength:1,deformStrength:1,pulseAlpha:1,riseDir:new T.Vector3(0,.707,-.707),trailDir:new T.Vector3(0,0,-1),downDir:new T.Vector3(0,-1,0),riseSide:new T.Vector3(0,.707,-.707),trailSide:new T.Vector3(0,0,-1),downSide:new T.Vector3(0,-1,0),tint:new T.Color(),center:new T.Vector3(),extent:new T.Vector3(1,1,1),localFlow:new T.Vector3(1,0,0),windFlow:new T.Vector3(1,0,0),screenFlow:new T.Vector2(1,0),up:new T.Vector3(0,1,0),stack:new T.Vector4(),plumes:new T.Vector3(),trails:new T.Vector3(),blobs:new T.Vector3(),windTint:new T.Color(),stormTint:new T.Color(),rockTint:new T.Color(),shadowTint:new T.Color(),extraStack:new T.Vector2(),spiritShapes:new T.Vector3(),feyShapes:new T.Vector3(),spiritTint:new T.Color(),feyTint:new T.Color(),motion0:new T.Vector3(),motion1:new T.Vector3(),motion2:new T.Vector3(),motion3:new T.Vector3(),motion4:new T.Vector3()};
 if(node){
   const N=T.TSL,{uniform,positionLocal,normalView,varying,vec2,vec3,vec4,atan,sin,cos,abs,max,clamp,smoothstep,mix,step,screenUV,screenSize,viewportSharedTexture,normalize}=N;
   const u=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,uniform(v)])),m=new T.NodeMaterial();Object.assign(m,common);m.uniforms=u;
   const q=positionLocal.sub(u.center).div(u.extent),time=u.uTime.add(u.phase);
   const p=varying(q,'vLimbLocal'),n=normalize(normalView),edge=smoothstep(0,1,abs(n.z)).oneMinus();
   // Analytic keyshape blend: each channel has a different looping pose
   // curve, and independent channels add instead of replacing one another.
   const top=smoothstep(-.25,1,q.dot(u.up)),back=smoothstep(-.15,1,q.dot(u.localFlow).negate()),ang=atan(q.z,q.x);
   const key=(phase)=>smoothstep(-.85,.85,sin(phase));
   const plumeA=top.mul(top).mul(key(time.mul(9).add(ang.mul(3))).mul(1.05).add(.32));
   const plumeB=top.mul(abs(sin(ang.mul(2))).mul(.85).add(.15)).mul(key(time.mul(11).sub(ang.mul(4))).mul(1.15).add(.48));
   const plumeC=top.mul(smoothstep(-.7,.6,q.dot(u.localFlow))).mul(key(time.mul(5).add(ang.mul(2))).mul(.85).add(.65));
   const plume=vec3(plumeA,plumeB,plumeC).dot(u.plumes).div(max(1,u.plumes.x.add(u.plumes.y).add(u.plumes.z)));
   const wakeA=back.mul(back).mul(key(time.mul(6).add(q.y.mul(3))).mul(.65).add(1.05));
   const wakeB=back.mul(abs(sin(ang.mul(2))).mul(.90).add(.10)).mul(key(time.mul(8).add(ang.mul(3))).mul(.95).add(.80));
   const wakeC=back.mul(smoothstep(-.6,.5,q.dot(u.up))).mul(key(time.mul(4).add(q.y.mul(6))).mul(.70).add(.38));
   const wake=vec3(wakeA,wakeB,wakeC).dot(u.trails).div(max(1,u.trails.x.add(u.trails.y).add(u.trails.z)));
   const blobA=sin(time.mul(4.2).add(q.x.mul(4)).add(q.z.mul(3))).mul(.24);
   const blobB=sin(time.mul(3.1).add(q.y.mul(.6))).mul(.34);
   const blobC=sin(time.mul(5.1).add(ang.mul(5)).add(q.y.mul(4))).mul(.38);
   const blob=vec3(blobA,blobB,blobC).dot(u.blobs).div(max(1,u.blobs.x.add(u.blobs.y).add(u.blobs.z)));
   const sway=vec3(sin(time.mul(7).add(q.y.mul(5))),0,cos(time.mul(8).add(q.x.mul(4)))).mul(plume.mul(.22));
   const spirit=vec3(top.mul(key(time.mul(2.3).add(ang.mul(2))).mul(.6).add(.25)),top.mul(key(time.mul(1.5).add(q.x.mul(2))).mul(.42).add(.36)),key(time.mul(2.1)).mul(.25)).dot(u.spiritShapes).div(max(1,u.spiritShapes.x.add(u.spiritShapes.y).add(u.spiritShapes.z)));
   const dream=vec3(sin(time.mul(1.8).add(ang.mul(2))).mul(.27),sin(time.mul(2.2).add(q.y.mul(3)).add(ang)).mul(.34),sin(time.mul(1.2).add(q.y.mul(1.5))).mul(.32)).dot(u.feyShapes).div(max(1,u.feyShapes.x.add(u.feyShapes.y).add(u.feyShapes.z)));
   // Each family evaluates the same vocabulary independently before blending.
   const motion=m=>{
     const seed=m.y,t=u.uTime.mul(m.z).add(seed).add(u.phase),a=ang.add(seed),mask=sin(a.mul(2).add(seed)).mul(.35).add(.65);
     const upperBack=smoothstep(-.25,1,q.dot(u.riseSide)),rear=smoothstep(-.15,1,q.dot(u.trailSide));
     const rise=u.riseDir.mul(upperBack.mul(upperBack).mul(mask).mul(sin(t.mul(4).add(a.mul(3))).mul(.35).add(.75)));
     const trail=u.trailDir.mul(rear.mul(rear).mul(mask).mul(sin(t.mul(3).add(a.mul(2))).mul(.32).add(.72)));
     const cycle=N.fract(t.mul(.22)),grow=sin(cycle.mul(Math.PI)).mul(smoothstep(.75,1,cycle).oneMinus());
     const bubble=u.riseDir.mul(upperBack.mul(upperBack).mul(mask).mul(grow).mul(.8));
     const drop=u.downDir.mul(smoothstep(-.15,1,q.dot(u.downSide)).mul(mask).mul(grow).mul(.75));
     const wobble=q.mul(sin(t.mul(3.2).add(a.mul(3)).add(q.y.mul(5))).mul(.19).add(sin(t.mul(4.7).add(q.x.mul(7))).mul(.12)));
     const shout=u.localFlow.mul(smoothstep(0,1,q.dot(u.localFlow)).mul(m.z.mul(1.5)));
     let d=rise;for(const [i,v] of [trail,bubble,drop,wobble,shout].entries())d=mix(d,v,step(i+.5,m.x));
     return d.mul(step(-.5,m.x));
   };
   const delta=motion(u.motion0).add(motion(u.motion1)).add(motion(u.motion2)).add(motion(u.motion3)).add(motion(u.motion4));
   if(!daughter)m.positionNode=u.center.add(q.add(delta.mul(u.deformStrength)).mul(u.extent));
   // Detached instances borrow the very same surface shading, but keep their round/teardrop silhouette.
   const fieldStyle=field?N.attribute('fieldStyle','vec4'):null;
   const ds=daughter?varying(field?vec3(fieldStyle.x.add(7).add(step(2.5,fieldStyle.x)),fieldStyle.z,fieldStyle.w):N.attribute('daughterStyle','vec3'),'vDaughterStyle'):null,dt=daughter?varying(N.attribute(field?'fieldTint':'daughterTint','vec3'),'vDaughterTint'):null;
   const pick=k=>step(k-.5,ds.x).mul(step(k+.5,ds.x).oneMinus());
   const stack=daughter?vec4(pick(6),pick(7),pick(8),pick(9)):u.stack,extraStack=daughter?vec2(pick(11),pick(12)):u.extraStack;
   const phase=daughter?ds.z:u.phase,speed=daughter?ds.y:u.speed;
   const t=u.uTime.mul(speed).add(phase),gust=t.mul(3.8),angle=atan(p.z,p.x),lat=p.y.mul(.84).add(p.x.mul(.22)).add(p.z.mul(.49));
   const band=(x,w)=>smoothstep(w*.3,w,abs(x)).oneMinus();
   const belt=band(sin(lat.mul(14).add(sin(angle.mul(3).sub(gust.mul(.7))).mul(.85)).add(sin(angle.mul(7).add(gust)).mul(.28))),.34);
   const storm=max(belt.mul(smoothstep(-.35,.55,sin(angle.mul(3).sub(gust).add(lat.mul(5))))),band(sin(lat.mul(21).sub(angle.mul(2)).add(sin(angle.mul(5).add(gust.mul(1.2))).mul(.7))),.20).mul(smoothstep(0,.8,sin(angle.mul(4).add(gust.mul(1.6))))).mul(.85));
   const along=p.dot(u.localFlow),windAlong=p.dot(u.windFlow),wind=band(sin(lat.mul(13).add(sin(windAlong.mul(5)).mul(.65))),.30).mul(smoothstep(-.3,.6,sin(windAlong.mul(7).sub(t.mul(4)))));
   const hot=band(sin(angle.mul(3).add(lat.mul(7)).sub(t)),.25).mul(.4),dark=band(sin(angle.mul(4).sub(lat.mul(12)).sub(t.mul(2))),.3);
   // Spatially separate the active families instead of averaging their
   // colors into gray. Plumes stay cold, rear wakes stay hot, lobes dark.
   const topInk=smoothstep(-.45,.85,p.dot(u.up)),rearInk=smoothstep(-.45,.85,along.negate());
   const w0=stack.x.mul(wind.mul(.6).add(.35)),w1=stack.y.mul(topInk.mul(.7).add(.35)),w2=stack.z.mul(rearInk.mul(.75).add(.35)),w3=stack.w.mul(dark.mul(.50).add(.40));
   const slow=u.uTime.mul(1.15).add(phase),spiritInk=band(sin(lat.mul(6).add(angle.mul(2)).sub(slow.mul(.7))),.43);
   const feyInk=band(sin(lat.mul(10).add(sin(angle.mul(2).sub(slow.mul(.42))).mul(1.35))),.31).mul(smoothstep(-.5,.65,sin(angle.mul(2).sub(slow).add(lat.mul(4)))));
   const w4=extraStack.x.mul(spiritInk.mul(.5).add(.4)),w5=extraStack.y.mul(feyInk.mul(.6).add(.4));
   const sum=max(.001,w0.add(w1).add(w2).add(w3).add(w4).add(w5));
   const ink=wind.mul(w0).add(storm.mul(w1)).add(hot.mul(w2)).add(dark.mul(w3)).add(spiritInk.mul(w4)).add(feyInk.mul(w5)).div(sum);
   if(isWarp){
     const wave=sin(angle.mul(5).add(lat.mul(18)).sub(gust).add(sin(angle.mul(3).add(t.mul(2))).mul(.7)));
     const shift=u.screenFlow.mul(sin(windAlong.mul(8).sub(t.mul(3))).mul(9).mul(stack.x)).add(n.xy.mul(wave.mul(16).mul(stack.y).add(stack.w.mul(24)))).mul(u.warpStrength);
     const sample=viewportSharedTexture(clamp(screenUV.add(shift.mul(vec2(1,-1)).div(screenSize)),.001,.999)).rgb;
     m.fragmentNode=vec4(sample,mix(.32,.63,stack.w).mul(u.pulseAlpha));
   }else{
     const light=(tint,pattern)=>mix(tint,vec3(1),clamp(pattern.mul(.82).add(edge.mul(.24)),0,.94));
     const oil=N.texture(auraTexture(T,'dark_oil.png.png'),vec2(angle.div(2*Math.PI).add(.5),p.y.mul(.5).add(.5))).rgb;
     const fire=mix((daughter?dt:u.rockTint).mul(.65),mix((daughter?dt:u.rockTint),vec3(1),.65),hot.mul(.45).add(.4)),shadow=mix(vec3(.012,.007,.023),oil.mul(.72).add((daughter?dt:u.shadowTint).mul(.28)),clamp(edge.mul(.45).add(dark.mul(.25)).add(.35),0,.95));
     const spiritLight=mix((daughter?dt:u.spiritTint),vec3(1),clamp(spiritInk.mul(.55).add(.38),0,1));
     const rgb=light((daughter?dt:u.windTint),wind).mul(w0).add(light((daughter?dt:u.stormTint),storm).mul(w1)).add(fire.mul(w2)).add(shadow.mul(w3)).add(spiritLight.mul(w4)).add(light((daughter?dt:u.feyTint),feyInk).mul(w5)).div(sum);
     const luminous=w2.add(w3).add(w4).add(w5).div(sum);
     const glowTint=(daughter?dt:u.rockTint).mul(w2).add((daughter?dt:u.shadowTint).mul(w3)).add((daughter?dt:u.spiritTint).mul(w4)).add((daughter?dt:u.feyTint).mul(w5)).div(sum);
     const emission=glowTint.mul(edge.mul(.85).add(ink.mul(.42)).add(.18));
     const oldAlpha=clamp(ink.mul(.50).add(edge.mul(.23)).add(.36),0,.94).mul(mix(1,.65,w4.div(sum)));
     m.fragmentNode=vec4(rgb.mul(luminous.mul(.28).add(1)).add(emission),mix(oldAlpha,clamp(ink.mul(.34).add(edge.mul(.14)).add(.71),0,.99),luminous).mul(u.pulseAlpha));
   }
   m.name=daughter?'gpu_magic_daughter_aura_tsl':isWarp?'gpu_magic_limb_refraction_tsl':'gpu_magic_limb_light_tsl';return m;
 }
 const uniforms=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,make(v)]));
 if(!isWarp)uniforms.oilMap=make(auraTexture(T,'dark_oil.png.png'));
 if(isWarp)Object.assign(uniforms,{sceneColor:make(null),sceneDepth:make(null),resolution:make(new T.Vector2(1,1))});
 const vertex="uniform vec3 center,extent,up,localFlow,riseDir,trailDir,downDir,riseSide,trailSide,downSide,plumes,trails,blobs,spiritShapes,feyShapes,motion0,motion1,motion2,motion3,motion4;uniform float uTime,phase,deformStrength;varying vec3 vP,vN;float key(float p){return smoothstep(-.85,.85,sin(p));}vec3 deform(vec3 q,vec3 m,float a,float top,float back){if(m.x<-.5)return vec3(0.);float seed=m.y,t=uTime*m.z+seed+phase;a+=seed;float mask=sin(a*2.+seed)*.35+.65,cycle=fract(t*.22),grow=sin(cycle*3.14159265)*(1.-smoothstep(.75,1.,cycle));float upperBack=smoothstep(-.25,1.,dot(q,riseSide)),rear=smoothstep(-.15,1.,dot(q,trailSide));if(m.x<.5)return riseDir*upperBack*upperBack*mask*(sin(t*4.+a*3.)*.35+.75);if(m.x<1.5)return trailDir*rear*rear*mask*(sin(t*3.+a*2.)*.32+.72);if(m.x<2.5)return riseDir*upperBack*upperBack*mask*grow*.8;if(m.x<3.5)return downDir*smoothstep(-.15,1.,dot(q,downSide))*mask*grow*.75;if(m.x<4.5)return q*(sin(t*3.2+a*3.+q.y*5.)*.19+sin(t*4.7+q.x*7.)*.12);return localFlow*smoothstep(0.,1.,dot(q,localFlow))*m.z*1.5;}void main(){vec3 q=(position-center)/extent;vP=q;vN=normalize(normalMatrix*normal);float t=uTime+phase,top=smoothstep(-.25,1.0,dot(q,up)),back=smoothstep(-.15,1.0,-dot(q,localFlow)),a=atan(q.z,q.x);vec3 p=vec3(top*top*(key(t*9.0+a*3.0)*1.05+.32),top*(abs(sin(a*2.0))*.85+.15)*(key(t*11.0-a*4.0)*1.15+.48),top*smoothstep(-.7,.6,dot(q,localFlow))*(key(t*5.0+a*2.0)*.85+.65));vec3 w=vec3(back*back*(key(t*6.0+q.y*3.0)*.65+1.05),back*(abs(sin(a*2.0))*.90+.10)*(key(t*8.0+a*3.0)*.95+.80),back*smoothstep(-.6,.5,dot(q,up))*(key(t*4.0+q.y*6.0)*.70+.38));vec3 b=vec3(sin(t*4.2+q.x*4.0+q.z*3.0)*.24,sin(t*3.1+q.y*.6)*.34,sin(t*5.1+a*5.0+q.y*4.0)*.38);float plume=dot(p,plumes)/max(1.0,plumes.x+plumes.y+plumes.z),wake=dot(w,trails)/max(1.0,trails.x+trails.y+trails.z),blob=dot(b,blobs)/max(1.0,blobs.x+blobs.y+blobs.z);vec3 sway=vec3(sin(t*7.0+q.y*5.0),0.0,cos(t*8.0+q.x*4.0))*plume*.22;float spirit=dot(vec3(top*(key(t*2.3+a*2.0)*.6+.25),top*(key(t*1.5+q.x*2.0)*.42+.36),key(t*2.1)*.25),spiritShapes)/max(1.0,spiritShapes.x+spiritShapes.y+spiritShapes.z);float dream=dot(vec3(sin(t*1.8+a*2.0)*.27,sin(t*2.2+q.y*3.0+a)*.34,sin(t*1.2+q.y*1.5)*.32),feyShapes)/max(1.0,feyShapes.x+feyShapes.y+feyShapes.z);vec3 pos=center+(q+deformStrength*(deform(q,motion0,a,top,back)+deform(q,motion1,a,top,back)+deform(q,motion2,a,top,back)+deform(q,motion3,a,top,back)+deform(q,motion4,a,top,back)))*extent;gl_Position=projectionMatrix*modelViewMatrix*vec4(pos,1.0);}";
 let prefix='uniform float uTime,shape,speed,phase,warpStrength,pulseAlpha;uniform vec3 tint,localFlow,windFlow,up,windTint,stormTint,rockTint,shadowTint,spiritTint,feyTint;uniform vec2 extraStack;uniform vec4 stack;uniform vec2 screenFlow;varying vec3 vP,vN;float band(float x,float w){return 1.0-smoothstep(w*.3,w,abs(x));}void main(){vec3 p=vP,n=normalize(vN);float edge=1.0-smoothstep(0.0,1.0,abs(n.z)),t=uTime*speed+phase,gust=t*3.8,angle=atan(p.z,p.x),lat=p.y*.84+p.x*.22+p.z*.49,along=dot(p,localFlow),windAlong=dot(p,windFlow);';
 const ink='float belt=band(sin(lat*14.0+.85*sin(angle*3.0-gust*.7)+.28*sin(angle*7.0+gust)),.34);float storm=max(belt*smoothstep(-.35,.55,sin(angle*3.0-gust+lat*5.0)),band(sin(lat*21.0-angle*2.0+.7*sin(angle*5.0+gust*1.2)),.20)*smoothstep(0.0,.8,sin(angle*4.0+gust*1.6))*.85);float wind=band(sin(lat*13.0+.65*sin(windAlong*5.0)),.30)*smoothstep(-.3,.6,sin(windAlong*7.0-t*4.0));float hot=band(sin(angle*3.0+lat*7.0-t),.25)*.4,dark=band(sin(angle*4.0-lat*12.0-t*2.0),.3);float w0=stack.x*(wind*.6+.35),w1=stack.y*(smoothstep(-.45,.85,dot(p,up))*.7+.35),w2=stack.z*(smoothstep(-.45,.85,-along)*.75+.35),w3=stack.w*(dark*.50+.40),slow=uTime*1.15+phase,spiritInk=band(sin(lat*6.0+angle*2.0-slow*.7),.43),feyInk=band(sin(lat*10.0+1.35*sin(angle*2.0-slow*.42)),.31)*smoothstep(-.5,.65,sin(angle*2.0-slow+lat*4.0)),w4=extraStack.x*(spiritInk*.5+.4),w5=extraStack.y*(feyInk*.6+.4),sum=max(.001,w0+w1+w2+w3+w4+w5);float ink=(wind*w0+storm*w1+hot*w2+dark*w3+spiritInk*w4+feyInk*w5)/sum;';
 const color='vec3 cold0=mix(windTint,vec3(1.0),clamp(wind*.82+edge*.24,0.0,.94)),cold1=mix(stormTint,vec3(1.0),clamp(storm*.82+edge*.24,0.0,.94)),fire=mix(rockTint*.65,mix(rockTint,vec3(1.0),.65),.4+hot*.45),shadow=mix(vec3(.012,.007,.023),texture2D(oilMap,vec2(angle/6.2831853+.5,p.y*.5+.5)).rgb*.72+shadowTint*.28,clamp(edge*.45+dark*.25+.35,0.,.95));vec3 spirit=mix(spiritTint,vec3(1.0),clamp(.38+spiritInk*.55,0.0,1.0)),dream=mix(feyTint,vec3(1.0),clamp(feyInk*.82+edge*.24,0.0,.94));float luminous=(w2+w3+w4+w5)/sum;vec3 glowTint=(rockTint*w2+shadowTint*w3+spiritTint*w4+feyTint*w5)/sum;vec3 rgb=(cold0*w0+cold1*w1+fire*w2+shadow*w3+spirit*w4+dream*w5)/sum;float oldAlpha=clamp(.36+ink*.50+edge*.23,0.0,.94)*mix(1.0,.65,w4/sum);gl_FragColor=vec4(rgb*(1.0+luminous*.28)+glowTint*(edge*.85+ink*.42+.18),mix(oldAlpha,clamp(.71+ink*.34+edge*.14,0.0,.99),luminous)*pulseAlpha);';
 const warp='vec2 screen=gl_FragCoord.xy/resolution;if(gl_FragCoord.z>texture2D(sceneDepth,screen).x+.00015)discard;float wave=sin(angle*5.0+lat*18.0-gust+.7*sin(angle*3.0+t*2.0));vec2 shift=(screenFlow*sin(windAlong*8.0-t*3.0)*9.0*stack.x+n.xy*(wave*16.0*stack.y+24.0*stack.w))*warpStrength;gl_FragColor=vec4(texture2D(sceneColor,clamp(screen+shift/resolution,vec2(.001),vec2(.999))).rgb,mix(.32,.63,stack.w)*pulseAlpha);';
 // Instance-only vertex path; both materials use the identical planar fragment equations.
 const daughterVertex='attribute vec3 daughterTint,daughterStyle;uniform vec3 extent;varying vec3 vP,vN,vDaughterTint,vDaughterStyle;void main(){vP=position/extent;vN=normalize(normalMatrix*normal);vDaughterTint=daughterTint;vDaughterStyle=daughterStyle;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}';
 if(daughter)prefix=prefix.replace('void main(){','varying vec3 vDaughterTint,vDaughterStyle;float pick(float s,float k){return step(k-.5,s)*(1.-step(k+.5,s));}void main(){float speed=vDaughterStyle.y,phase=vDaughterStyle.z,s=vDaughterStyle.x;vec4 stack=vec4(pick(s,6.),pick(s,7.),pick(s,8.),pick(s,9.));vec2 extraStack=vec2(pick(s,11.),pick(s,12.));vec3 windTint=vDaughterTint,stormTint=vDaughterTint,rockTint=vDaughterTint,shadowTint=vDaughterTint,spiritTint=vDaughterTint,feyTint=vDaughterTint;');
 return new T.ShaderMaterial({...common,depthTest:!isWarp,name:daughter?'gpu_magic_daughter_aura_glsl':isWarp?'gpu_magic_limb_refraction_glsl':'gpu_magic_limb_light_glsl',uniforms,vertexShader:daughter?daughterVertex:vertex,fragmentShader:(isWarp?'uniform sampler2D sceneColor,sceneDepth;uniform vec2 resolution;':'uniform sampler2D oilMap;')+prefix+(isWarp?warp:ink+color)+'\n#include <encodings_fragment>\n}'});
}
// Bounded pools of surface draws; originals keep their geometry/material and
// transforms. Each admitted anchor can use multiple visible GLB primitives.
function sharedVolume(p,anchor){return (anchor==='portrait'||/(?:Hand|Foot|Eye)$/.test(anchor))&&(p.shape>=6&&p.shape<=9||p.shape>=11);}
function layoutKey(id,anchor){const p=profiles[id];return global.HobunjiGpuAuraLayout?.keyFor(id,anchor,!!p&&sharedVolume(p,anchor))||((p&&sharedVolume(p,anchor))?'shared':id)+'::'+anchor;}
function createLimbPool(T,scene,node,warpContext,limit){
 const cap=Math.min(24,limit*3),slots=[],bindings=new WeakMap(),bounds=new WeakMap(),active=new Map(),records=[]; // Reusable records, one per admitted limb. One record per live limb, shared by all planar statuses.
 const rootForward=new T.Vector3(),rootUp=new T.Vector3(),rootRise=new T.Vector3(),rootDown=new T.Vector3(),rootBack=new T.Vector3(),axisInverse=new T.Matrix4(),axisWorld=new T.Matrix4(),axisLinear=new T.Matrix3(); // Character-root axes, independent of movement and limb rotation.
 const center=new T.Vector3(),extent=new T.Vector3(),localFlow=new T.Vector3(),worldFlow=new T.Vector3(),screenFlow=new T.Vector2(),expanded=new T.Matrix4(),offset=new T.Matrix4(),inverseWorld=new T.Matrix4();
 let used=0,anchors=0,warpDraws=0,warpOnlyDraws=0,clock=0,stacked=0; // Refraction-only hits consume pool capacity but not a light draw.
 function parts(root){
   let b=bindings.get(root);if(b)return b;
   b=[];root.traverse?.(o=>{if(o.isMesh&&!o.isSkinnedMesh&&!o.isInstancedMesh&&o.geometry?.attributes?.position&&o.geometry?.attributes?.normal&&o.material&&o.userData?.particleCompositor!==true&&[].concat(o.material).some(m=>m&&m.visible!==false&&m.colorWrite!==false))b.push(o);});
   bindings.set(root,b);return b;
 }
 function visible(o,root){for(let n=o;n;n=n.parent){if(n.visible===false)return false;if(n===root)return !!o.geometry?.attributes?.position&&!!o.geometry?.attributes?.normal;}return false;}
 function geometryBounds(g){let b=bounds.get(g);if(b)return b;if(!g.boundingBox)g.computeBoundingBox?.();const box=g.userData?.portraitAura?.restBounds||g.boundingBox;if(!box||box.isEmpty())return null;box.getCenter(center);box.getSize(extent).multiplyScalar(.5);extent.set(Math.max(.0001,extent.x),Math.max(.0001,extent.y),Math.max(.0001,extent.z));b={center:center.clone(),extent:extent.clone()};bounds.set(g,b);return b;}
 function makeMesh(geometry,material){const o=new T.Mesh(geometry,material);o.name=material.name;o.matrixAutoUpdate=false;o.frustumCulled=false;o.visible=false;o.raycast=()=>{};o.renderOrder=material.name.includes('refraction')?900:3;o.userData.noOutline=true;o.userData.hobunjiNoOutline=true;o.userData.particleCompositor=true;scene.add(o);return o;}
 function slotAt(i,g,warpOnly){let s=slots[i];if(!s){s={light:null,warp:null,detach:null};slots.push(s);}if(!warpOnly&&!s.light)s.light=makeMesh(g,limbMaterial(T,node,false));if(warpOnly&&!s.warp){s.warp=makeMesh(g,limbMaterial(T,node,true));if(!node)s.detach=warpContext.registerRefractionMesh(s.warp);}return s;}
 function uniforms(m,p,phase,b){const u=m.uniforms;u.uTime.value=clock;u.shape.value=p.shape;u.speed.value=p.speed;u.phase.value=phase;u.tint.value.setHex(p.tint);u.center.value.copy(b.center);u.extent.value.copy(b.extent);u.localFlow.value.copy(localFlow);u.windFlow.value.copy(localFlow);u.screenFlow.value.copy(screenFlow);}
 function place(object,g){object.geometry=g;object.matrix.copy(expanded);object.matrixWorldNeedsUpdate=true;object.visible=true;}
 function resetChannels(m,o,b){
   const u=m.uniforms;u.warpStrength.value=o.userData?.auraTargetRings?.35:o.userData?.auraEye?EYE_SCALE:1;u.deformStrength.value=o.userData?.auraTargetRings?.035:o.userData?.auraPortrait?.24:1;u.stack.value.set(0,0,0,0);u.plumes.value.set(0,0,0);u.trails.value.set(0,0,0);u.blobs.value.set(0,0,0);u.extraStack.value.set(0,0);u.spiritShapes.value.set(0,0,0);u.feyShapes.value.set(0,0,0);
   for(let i=0;i<5;i++)u['motion'+i].value.set(-1,0,0);
   // Direction and surface-side are distinct transforms: a thin portrait
   // must move along the actual world axis, not its exaggerated normalized Z.
   const world=axisWorld.multiplyMatrices(o.matrixWorld,offset),inv=axisInverse.copy(world).invert(),e=world.elements;
   axisLinear.setFromMatrix4(inv);u.up.value.copy(rootUp).transformDirection(inv);u.localFlow.value.copy(rootForward).transformDirection(inv);
   const half=Math.max(Math.hypot(e[0],e[1],e[2])*b.extent.x,Math.hypot(e[4],e[5],e[6])*b.extent.y,Math.hypot(e[8],e[9],e[10])*b.extent.z);
   function axis(dir,side,worldDir){
     dir.copy(worldDir).applyMatrix3(axisLinear).divide(b.extent).multiplyScalar(half);
     side.set(worldDir.x*e[0]+worldDir.y*e[1]+worldDir.z*e[2],worldDir.x*e[4]+worldDir.y*e[5]+worldDir.z*e[6],worldDir.x*e[8]+worldDir.y*e[9]+worldDir.z*e[10]).multiply(b.extent).normalize();
   }
   axis(u.riseDir.value,u.riseSide.value,rootRise);axis(u.trailDir.value,u.trailSide.value,rootBack);axis(u.downDir.value,u.downSide.value,rootDown);u.pulseAlpha.value=1;
 }
 function applyChannel(m,p,variant,o,direction,fx,fy){
   const u=m.uniforms,k=p.shape-6,fi=familyIndex(p.shape);if(variant===5)u.pulseAlpha.value=Math.max(0,Math.min(1,p.shoutAmount??1));if(fi>=0)u['motion'+fi].value.set(animationIndex(variant),familySeeds[fi],variant===5?Math.max(0,Math.min(1,p.shoutAmount??1)):(p.shape===11||p.shape===12?.55:1));
   if(p.shape>=11){const spirit=p.shape===11,slot=spirit?0:1;u.extraStack.value.setComponent(slot,1);u[spirit?'spiritTint':'feyTint'].value.setHex(p.tint);u[spirit?'spiritShapes':'feyShapes'].value.setComponent(variant%3,1);return;}
   const first=u.stack.value.getComponent(k)===0;u.stack.value.setComponent(k,1);
   if(first)u[['windTint','stormTint','rockTint','shadowTint'][k]].value.setHex(p.tint);
   const channel=k<=1?u.plumes:k===2?u.trails:u.blobs;channel.value.setComponent(variant%3,1);
   if(direction){
     worldFlow.set(Number(direction.x)||0,0,Number(direction.y)||0);
     if(k===0&&worldFlow.lengthSq()>1e-8)u.windFlow.value.copy(worldFlow).transformDirection(inverseWorld.copy(o.matrixWorld).invert());
     if(k===0)u.screenFlow.value.set(fx,fy);
   }
 }
 function merge(record,p,variant,direction,fx,fy){
   const bit=1<<(p.shape-6),was=record.mask;record.mask|=bit;if(was&&!(was&bit)&&(was&(was-1))===0)stacked++;
   const v=animationIndex(variant);
   for(let i=record.start;i<record.end;i++){
     const s=slots[i];if(record.warpOnly){applyChannel(s.warp.material,p,v,s.source,direction,fx,fy);continue;}applyChannel(s.light.material,p,v,s.source,direction,fx,fy);
     const need=(record.mask&11)!==0&&(node||warpContext?.canRefraction);
     if(need){
       if(!s.warp){s.warp=makeMesh(s.source.geometry,limbMaterial(T,node,true));if(!node)s.detach=warpContext.registerRefractionMesh(s.warp);}
       if(!s.warp.visible){
         s.warp.geometry=s.source.geometry;s.warp.matrix.copy(s.light.matrix);s.warp.matrixWorldNeedsUpdate=true;s.warp.visible=true;warpDraws++;
       }
       // Same complete blend and deformation weights as the light surface.
       const a=s.light.material.uniforms,b=s.warp.material.uniforms;
       for(const k of Object.keys(a)){if(!b[k])continue;const value=a[k].value;if(value?.copy)b[k].value.copy(value);else b[k].value=value;}
     }
   }
 }
 function begin(t){used=0;anchors=0;warpDraws=0;warpOnlyDraws=0;stacked=0;clock=t;active.clear();}
 function add(root,p,phase,direction,fx,fy,sceneInverse,pebbleFrame,variant,layout,translation,characterRoot,warpOnly=false){
   if(!root||root.visible===false||warpOnly&&!(node||warpContext?.canRefraction))return false;
   const existing=active.get(root);if(existing){const freshRock=p.shape===8&&!existing.rock;merge(existing,p,variant,direction,fx,fy);if(freshRock){existing.rock=true;pebbleFrame.copy(existing.frame);return 2;}return 1;}
   const list=parts(root);let demand=0;for(const o of list)if(visible(o,root)&&geometryBounds(o.geometry))demand++;
   if(!demand||demand>cap-used)return false;
   root.updateWorldMatrix(true,true);characterRoot?.updateWorldMatrix?.(true,false);const axes=characterRoot?.matrixWorld;
   rootForward.set(0,0,1);rootUp.set(0,1,0);if(axes){rootForward.transformDirection(axes);rootUp.transformDirection(axes);}rootRise.copy(rootUp).sub(rootForward).normalize();rootDown.set(0,-1,0);rootBack.copy(rootForward).negate();
   worldFlow.set(direction?.x||0,0,direction?.y||0);if(worldFlow.lengthSq()<1e-8)worldFlow.set(1,0,0);screenFlow.set(fx,fy);
   const record=records[anchors]||(records[anchors]={frame:new T.Matrix4()});record.start=record.end=used;record.rock=p.shape===8;record.mask=0;record.fire=false;record.surface=null;record.warpOnly=warpOnly;
   let largest=0; // Use the main visible limb primitive, not the wrist socket, to fit the rock cloud.
   for(const o of list){
     if(!visible(o,root))continue;const b=geometryBounds(o.geometry);if(!b)continue;
     const s=slotAt(used++,o.geometry,warpOnly);
     // Inflate around the actual mesh's center, keeping rotations, mirrors,
     // proportions and live pose; no independent limb animation.
     const inflate=o.userData?.auraTargetRings?1:o.userData?.auraPortrait?1.045:1.38,sx=inflate*(layout?.scale[0]??1),sy=inflate*(layout?.scale[1]??1),sz=inflate*(layout?.scale[2]??1);
     offset.makeScale(sx,sy,sz);offset.setPosition(b.center.x*(1-sx),b.center.y*(1-sy),b.center.z*(1-sz));
     expanded.multiplyMatrices(sceneInverse,o.matrixWorld).multiply(offset);
     if(translation){expanded.elements[12]+=translation.x;expanded.elements[13]+=translation.y;expanded.elements[14]+=translation.z;}
     localFlow.copy(worldFlow).transformDirection(inverseWorld.copy(o.matrixWorld).invert());
     const surface=warpOnly?s.warp:s.light; // Impact uses only the refraction material, never a visible light surface.
     place(surface,o.geometry);uniforms(surface.material,p,phase,b);resetChannels(surface.material,o,b);s.source=o;s.bounds=b;
     if(warpOnly){if(s.light)s.light.visible=false;warpDraws++;warpOnlyDraws++;continue;}
     if(pebbleFrame){
       const score=b.extent.x*b.extent.y*b.extent.z*Math.abs(expanded.determinant());
       if(score>largest){
         largest=score;record.surface=s.light;
         // Map normalized cloud coordinates into the inflated limb bounds.
         // Reflect one local axis back for InstancedMesh (negative instance
         // determinants are unsupported); the cloud is symmetric in that axis.
         const mirror=expanded.determinant()<0?-1:1;
         offset.makeScale(b.extent.x*2*mirror,b.extent.y*2,b.extent.z*2);offset.setPosition(b.center);
         record.frame.multiplyMatrices(expanded,offset);
       }
     }
     const needsWarp=(p.shape===6||p.shape===7||p.shape===9)&&(node||warpContext?.canRefraction);
     if(needsWarp){if(!s.warp){s.warp=makeMesh(o.geometry,limbMaterial(T,node,true));if(!node)s.detach=warpContext.registerRefractionMesh(s.warp);}
       place(s.warp,o.geometry);uniforms(s.warp.material,p,phase,b);offset.makeScale(sx,sy,sz);offset.setPosition(b.center.x*(1-sx),b.center.y*(1-sy),b.center.z*(1-sz));resetChannels(s.warp.material,o,b);warpDraws++;
     }else if(s.warp)s.warp.visible=false;
   }
   record.end=used;active.set(root,record);merge(record,p,variant,direction,fx,fy);pebbleFrame.copy(record.frame);anchors++;return p.shape===8?2:1;
 }
 function end(){for(let i=used;i<slots.length;i++){const s=slots[i];if(s.light)s.light.visible=false;if(s.warp)s.warp.visible=false;}
   // Do not retain retired avatar geometry references in unused slots.
   for(let i=used;i<slots.length;i++){const s=slots[i];if(s.light)s.light.geometry=null;s.source=null;s.bounds=null;if(s.warp)s.warp.geometry=null;}
   return {anchors,draws:used-warpOnlyDraws,warpDraws,stacked};}
 function dispose(){for(const s of slots){s.detach?.();if(s.light){s.light.parent?.remove(s.light);s.light.material.dispose();}if(s.warp){s.warp.parent?.remove(s.warp);s.warp.material.dispose();}}slots.length=0;}
 return {begin,add,end,dispose,surface:root=>active.get(root)?.surface,markFire(root,fire){const r=active.get(root);if(r)r.fire=fire;},hasFire(root){return !!active.get(root)?.fire;}};
}

// Cosmetic casings reuse the furniture editor's faceted ice/stone geometry.
// Default rig-forward is +Z: stone tips are fixed toward local -Z, not velocity.
function leadWrapMaterial(T,node){
 const center=new T.Vector3(),extent=new T.Vector3(1,1,1),carved=auraTexture(T,'carved_smooth.png');
 const common={transparent:false,depthTest:true,depthWrite:true,side:T.DoubleSide,toneMapped:false};
 if(node){
   const N=T.TSL,{uniform,positionLocal,normalView,varying,vec3,vec4,atan,smoothstep,abs,clamp,normalize}=N;
   const u={center:uniform(center),extent:uniform(extent),progress:uniform(1)},m=new T.NodeMaterial();Object.assign(m,common);m.uniforms=u;
   const q=positionLocal.sub(u.center).div(u.extent),v=varying(q,'vLeadLocal'),a=atan(q.x,q.z).add(Math.PI).div(2*Math.PI),edge=a.sub(u.progress);
   const curl=smoothstep(0,.13,abs(edge)).oneMinus().mul(smoothstep(0,.1,u.progress)).mul(smoothstep(0,.1,u.progress.oneMinus())).mul(.12);
   m.positionNode=positionLocal.add(vec3(q.x,0,q.z).mul(u.extent).mul(curl));
   const angle=atan(v.x,v.z).add(Math.PI).div(2*Math.PI),lighting=abs(normalize(normalView).z).mul(.30).add(.70);
   m.fragmentNode=N.Fn(()=>{N.If(angle.greaterThan(u.progress),()=>N.Discard());const tex=N.texture(carved,N.vec2(angle,v.y.mul(.5).add(.5))).rgb;return vec4(vec3(.47,.50,.55).mul(lighting).mul(tex.mul(.65).add(.35)),1);})();m.name='gpu_magic_lead_wrap_tsl';return m;
 }
 return new T.ShaderMaterial({...common,name:'gpu_magic_lead_wrap_glsl',uniforms:{center:{value:center},extent:{value:extent},progress:{value:1},carved:{value:carved}},
 vertexShader:'uniform vec3 center,extent;uniform float progress;varying vec3 vQ,vN;void main(){vQ=(position-center)/extent;vN=normalize(normalMatrix*normal);float a=(atan(vQ.x,vQ.z)+3.14159265)/6.2831853;float curl=(1.-smoothstep(0.,.13,abs(a-progress)))*smoothstep(0.,.1,progress)*smoothstep(0.,.1,1.-progress)*.12;vec3 p=position+vec3(vQ.x,0.,vQ.z)*extent*curl;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}',
 fragmentShader:'uniform sampler2D carved;uniform float progress;varying vec3 vQ,vN;void main(){float a=(atan(vQ.x,vQ.z)+3.14159265)/6.2831853;if(a>progress)discard;gl_FragColor=vec4(vec3(.47,.50,.55)*(.7+.3*abs(normalize(vN).z))*(.35+.65*texture2D(carved,vec2(a,vQ.y*.5+.5)).rgb),1.);}'});
}
function createCasingPool(T,scene,limit,node){
 const slots=[],cap=Math.min(24,limit*2),geo=new T.SphereGeometry(.5,12,8),metal=new T.MeshStandardMaterial({color:0x777e88,metalness:.65,roughness:.55});
 const center=new T.Vector3(),matrix=new T.Matrix4(),offset=new T.Matrix4(),inv=new T.Matrix4(),local=new T.Matrix4(),q=new T.Quaternion(),scale=new T.Vector3(),box=new T.Box3();
 const bounds=new WeakMap(),generated=new Map();let used=0; // Fit only once per actual foot root; never scan vertices in a frame.
 // The authored source geometry is extruded once, then reused by every
 // foot sharing that geometry and fixed local backward direction.
 const carved=auraTexture(T,'carved_smooth.png'); // Vertex colors fill the shared stone texture with ice-blue or stone-brown.
 const crystalMaterials={frostbittenStamina:new T.MeshBasicMaterial({map:auraTexture(T,'carved_smooth.png',true),vertexColors:true,transparent:true,opacity:.88,depthWrite:true,side:T.DoubleSide,toneMapped:false}),temperedFooting:new T.MeshBasicMaterial({map:carved,vertexColors:true,depthWrite:true,side:T.DoubleSide})};
 const backward=new T.Vector3(0,0,-1),relative=new T.Matrix4(),shellCap=96;let frame=0;
 function crystal(kind,source,direction){
   const baseRadius=global.HobunjiGpuAuraLayout?.crystalRadius?.(kind)??.9; // Radius edits invalidate only the affected cached crystal shell.
   const key=kind+'::'+source.uuid+'::'+baseRadius+'::'+(direction?direction.toArray().map(v=>v.toFixed(2)).join(','):'ice');
   let entry=generated.get(key);if(entry){entry.frame=frame;return entry.geometry;}
   const generator=global.IceStalagmiteCoverage;
   const geometry=generator?.buildShell?.(T,source,{seed:'aura-'+kind,count:7,baseRadius,color:kind==='temperedFooting'?0xa58a72:0x65cfff,direction});
   if(!geometry)return null;generated.set(key,{geometry,frame});return geometry;
 }
 function binding(root){
   let b=bounds.get(root);if(b)return b;root.updateWorldMatrix(true,true);local.copy(root.matrixWorld).invert();box.makeEmpty();const meshes=[];
   root.traverse(o=>{if(!o.isMesh||!o.visible||!o.geometry?.attributes?.position)return;if(!o.geometry.boundingBox)o.geometry.computeBoundingBox();if(!o.geometry.boundingBox)return;meshes.push({mesh:o,back:backward.clone().transformDirection(relative.copy(o.matrixWorld).invert().multiply(root.matrixWorld))});box.union(o.geometry.boundingBox.clone().applyMatrix4(new T.Matrix4().multiplyMatrices(local,o.matrixWorld)));});
   if(box.isEmpty())return null;b={meshes,center:box.getCenter(new T.Vector3()),size:box.getSize(new T.Vector3())};bounds.set(root,b);return b;
 }
 function emit(g,m,world,sx,sy,sz,b,wrap=null){if(used>=cap)return;let o=slots[used++];if(!o){o=new T.Mesh(g,m);o.matrixAutoUpdate=false;o.frustumCulled=false;o.raycast=()=>{};o.userData.noOutline=true;scene.add(o);slots.push(o);}if(wrap!==null){const lead=o.userData.leadMaterial??=leadWrapMaterial(T,node);const u=lead.uniforms;u.progress.value=wrap;u.center.value.copy(b);if(!g.boundingBox)g.computeBoundingBox();g.boundingBox.getSize(u.extent.value).multiplyScalar(.5);u.extent.value.set(Math.max(.0001,u.extent.value.x),Math.max(.0001,u.extent.value.y),Math.max(.0001,u.extent.value.z));m=lead;}o.geometry=g;o.material=m;o.visible=true;offset.makeScale(sx,sy,sz);offset.setPosition(b.x*(1-sx),b.y*(1-sy),b.z*(1-sz));o.matrix.multiplyMatrices(world,offset);o.matrixWorldNeedsUpdate=true;}
 return {begin(){used=0;frame++;inv.copy(scene.matrixWorld).invert();},add(id,root,position,amount){
   if(used>=cap||!(amount>0))return;const t=Math.max(.001,Math.min(1,amount)),ease=t*t*(3-2*t),b=root&&binding(root);
   if(id==='leadboundStamina'){
     if(b){root.updateWorldMatrix(true,true);for(const {mesh:o} of b.meshes){if(!o.visible)continue;matrix.multiplyMatrices(inv,o.matrixWorld);const c=o.geometry.boundingBox.getCenter(center);emit(o.geometry,metal,matrix,1.07,1.08,1.07,c,ease);}return;}
     matrix.compose(position,q.identity(),scale.set(.36,.27,.42));emit(geo,metal,matrix,1,1,1,center.set(0,0,0),ease);return;
   }
   const material=crystalMaterials[id],stone=id==='temperedFooting';
   if(b){
     root.updateWorldMatrix(true,true);
     for(const {mesh:o,back} of b.meshes){if(!o.visible)continue;
       const shell=crystal(id,o.geometry,stone?back:null);if(!shell)continue;
       matrix.multiplyMatrices(inv,o.matrixWorld);
       emit(shell,material,matrix,1.07,1.08,1.07,o.geometry.boundingBox.getCenter(center));
     }
     return;
   }
   // Unrigged previews still have a shell, never detached spike primitives.
   const shell=crystal(id,geo,stone?backward:null);if(!shell)return;
   matrix.compose(position,q.identity(),scale.set(.36,.27,.42));
   emit(shell,material,matrix,1.07,1.08,1.07,center.set(0,0,0));
 },end(){for(let i=used;i<slots.length;i++){slots[i].visible=false;slots[i].geometry=geo;slots[i].material=metal;}if(generated.size>shellCap){for(const [key,e] of generated){if(generated.size<=shellCap)break;if(e.frame!==frame){e.geometry.dispose();generated.delete(key);}}}return used;},dispose(){for(const o of slots){scene.remove(o);o.userData.leadMaterial?.dispose();}for(const e of generated.values())e.geometry.dispose();for(const m of Object.values(crystalMaterials))m.dispose();geo.dispose();metal.dispose();}};
}
// A daughter remains a genuine small 3D volume after the parent neck separates.
// Two lazy instanced meshes; no independent particle simulation or per-frame allocation.
const DAUGHTER_SCALE=.15; // Relative to the previously authored bubble/drop dimensions.
function createMitosisPool(T,scene,limit,node){
 const cap=Math.min(48,limit*2);let sphere=null,drop=null,bubbles=null,drops=null,clock=0,n=0,d=0,frame=0;const detachments=new WeakMap(); // One launch snapshot per root, family and animation.
 const p=new T.Vector3(),q=new T.Quaternion(),scale=new T.Vector3(),matrix=new T.Matrix4(),color=new T.Color(),travelAxis=new T.Vector3(),forward=new T.Vector3(),up=new T.Vector3(),sample=new T.Vector3();
 function mesh(fall){const g=new T.SphereGeometry(.5,12,8);if(fall){const a=g.attributes.position;for(let i=0;i<a.count;i++){const y=a.getY(i);a.setXYZ(i,a.getX(i)*(1-.68*(y+.5)),y*1.5,a.getZ(i)*(1-.68*(y+.5)));}g.computeVertexNormals();drop=g;}else sphere=g;
   const material=limbMaterial(T,node,false,true);material.uniforms.extent.value.set(.5,fall?.75:.5,.5);
   const tints=new T.InstancedBufferAttribute(new Float32Array(cap*3),3),styles=new T.InstancedBufferAttribute(new Float32Array(cap*3),3);tints.setUsage(T.DynamicDrawUsage);styles.setUsage(T.DynamicDrawUsage);g.setAttribute('daughterTint',tints);g.setAttribute('daughterStyle',styles);
   const o=new T.InstancedMesh(g,material,cap);o.instanceMatrix.setUsage(T.DynamicDrawUsage);o.name=fall?'gpu_magic_droplet_volumes':'gpu_magic_bubble_volumes';o.count=0;o.visible=false;o.frustumCulled=false;o.renderOrder=4;o.userData.noOutline=true;o.raycast=()=>{};scene.add(o);return o;}
 return {begin(t){clock=Number.isFinite(t)?t%4096:0;n=d=0;frame++;},add(profile,phase,origin,size,variant,characterRoot,sceneInverse,limbRoot,surface){const fall=variant===3,index=fall?d:n;if(index>=cap)return;const fi=familyIndex(profile.shape);if(fi<0)return;const seed=familySeeds[fi],speed=fi>=3?.55:1;
   const elapsed=(clock*speed+seed+phase)*.22,turn=Math.floor(elapsed),cycle=elapsed-turn;if(cycle<.25||cycle>.98)return;
   const travel=(cycle-.25)/.73,rad=size*(.12+.12*Math.min(1,travel*3))*(1-.7*Math.max(0,(travel-.75)*4));
   let records=detachments.get(limbRoot);if(!records){records=[];detachments.set(limbRoot,records);}
   const key=fi*2+Number(fall);let launch=records[key];
   if(launch?.frame===frame)return; // Same family cannot duplicate detached volume on a stacked surface.
   if(!launch||launch.turn!==turn||launch.frame<frame-1){
     forward.set(0,0,1);up.set(0,1,0);if(characterRoot?.matrixWorld){forward.transformDirection(characterRoot.matrixWorld);up.transformDirection(characterRoot.matrixWorld);}
     if(fall)travelAxis.set(0,-1,0);else travelAxis.copy(up).sub(forward).normalize();
     if(sceneInverse)travelAxis.transformDirection(sceneInverse);
     p.copy(origin).addScaledVector(travelAxis,size*.32);
     // Choose a point on the actual expanded mesh, not on its rectangular
     // bounding box (the portrait can have transparent holes). Bounded work
     // only at launch; no per-frame vertex scan.
     const attr=surface?.geometry?.attributes?.position;
     if(attr?.count){let best=-Infinity;const stride=Math.max(1,Math.ceil(attr.count/512));for(let i=0;i<attr.count;i+=stride){sample.fromBufferAttribute(attr,i).applyMatrix4(surface.matrix);const score=sample.dot(travelAxis);if(score>best){best=score;p.copy(sample);}}}
     launch={turn,frame,origin:p.clone(),axis:travelAxis.clone()};records[key]=launch;
   }
   launch.frame=frame;p.copy(launch.origin).addScaledVector(launch.axis,size*(fall?travel*travel:travel)*1.65);
   scale.setScalar(Math.max(.0001,rad*2*DAUGHTER_SCALE));matrix.compose(p,q,scale);const o=fall?(drops??=mesh(true)):(bubbles??=mesh(false));o.setMatrixAt(index,matrix);color.setHex(profile.tint);o.geometry.getAttribute('daughterTint').setXYZ(index,color.r,color.g,color.b);o.geometry.getAttribute('daughterStyle').setXYZ(index,profile.shape,profile.speed,phase);if(fall)d++;else n++;
 },end(){for(const [o,count] of [[bubbles,n],[drops,d]]){if(!o)continue;o.count=count;o.visible=count>0;if(count){o.material.uniforms.uTime.value=clock;for(const [attr,length] of [[o.instanceMatrix,count*16],[o.geometry.getAttribute('daughterTint'),count*3],[o.geometry.getAttribute('daughterStyle'),count*3]]){if(attr.clearUpdateRanges){attr.clearUpdateRanges();attr.addUpdateRange(0,length);}else if(attr.updateRange){attr.updateRange.offset=0;attr.updateRange.count=length;}attr.needsUpdate=true;}}}return n+d;},drawCalls(){return Number(n>0)+Number(d>0);},dispose(){for(const o of [bubbles,drops]){if(!o)continue;scene.remove(o);o.material.dispose();o.dispose?.();}sphere?.dispose();drop?.dispose();}};
}
// Surrounding effects share a single bounded GPU draw. Each instance is an
// actor-sized field of sparse motes, not a solid portrait surface. Particle
// motion is evaluated on the GPU from clock, seed and the authored family.
const MOTES_PER_FIELD=14;
// Authored status-specific motion motifs. Separate from family/color so statuses remain recognizable.
const symbolicFields=Object.freeze({resoluteHealth:5,guardianHealth:6,soulweightedHealth:7,veilmarkedHealth:8,rentHealth:9,lingering:7,aggravated:11,disoriented:8,trembling:12,startled:11,exposed:9,sapped:7,reeling:10,sluggish:13,taxed:7,enfeebled:7,inhibited:6,entrancedHealth:14});
const fieldShapes=Object.freeze({5:'shards',6:'wards',7:'links',8:'wards',9:'shards',10:'arrows',11:'shards',12:'shards',13:'arrows',14:'links'});
const mentalMotifs=Object.freeze({dementedStamina:'fireflies',panickedStamina:'headPlume',falseBearing:'ribbon'});
function surroundingGeometry(T,kind='motes'){
 // Tiny closed shapes, reused for every field of the same motif. Sparse geometry and no new textures.
 let base;
 if(kind==='wards'){
   // Convex, rounded shield volume (rather than a flat polygonal plate).
   base=new T.SphereGeometry(.5,12,8);base.scale(.94,1.08,.48);
 }else if(kind==='links'){
   base=new T.TorusGeometry(.34,.105,8,16);base.scale(.8,1.18,1);
 }else if(kind==='arrows'){
   // Swept, tapered hook/plume with a round cross-section.
   base=new T.SphereGeometry(.5,10,8);base.scale(.48,.48,1);
   const p=base.attributes.position;for(let j=0;j<p.count;j++){const z=p.getZ(j),u=z+.5;p.setXYZ(j,p.getX(j)+.28*Math.sin(Math.PI*u),p.getY(j),z);}
   base.computeVertexNormals();
 }else{
   // Smooth closed tapered lobes for shards, sparks and default motes.
   base=new T.SphereGeometry(.5,10,8);
   if(kind==='shards'){const p=base.attributes.position;for(let j=0;j<p.count;j++){const y=p.getY(j),u=y+.5,k=.35+.65*Math.sin(Math.PI*u);p.setXYZ(j,p.getX(j)*k,y*1.35,p.getZ(j)*k);}base.computeVertexNormals();}
 }
 const p=base.attributes.position,n=base.attributes.normal,idx=base.index,positions=[],normals=[],pieces=[],indices=[];
 for(let i=0;i<MOTES_PER_FIELD;i++){
   const offset=i*p.count;
   for(let j=0;j<p.count;j++){positions.push(p.getX(j),p.getY(j),p.getZ(j));normals.push(n.getX(j),n.getY(j),n.getZ(j));pieces.push(i);}
   for(let j=0;j<(idx?.count||p.count);j++)indices.push(offset+(idx?idx.getX(j):j));
 }
 base.dispose();const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));g.setAttribute('normal',new T.Float32BufferAttribute(normals,3));g.setAttribute('moteIndex',new T.Float32BufferAttribute(pieces,1));g.setIndex(indices);return g;
}
function surroundingMaterial(T,node){
 const common={transparent:true,depthTest:true,depthWrite:false,toneMapped:false};
 if(node){
   const N=T.TSL,{attribute,uniform,varying,vec3,vec4,fract,sin,cos,mix,step,smoothstep,abs}=N,m=limbMaterial(T,true,false,true,true);m.name='gpu_magic_surrounding_tsl';
   const clock=m.uniforms.uTime;
   const i=attribute('moteIndex','float'),style=attribute('fieldStyle','vec4'),tint=varying(attribute('fieldTint','vec3'),'vFieldTint'),family=varying(style.x,'vFieldFamily');
   const seed=fract(i.mul(.61803399).add(style.w.mul(.13))),t=clock.mul(style.z.abs().mul(.18).add(.12)).add(seed).add(style.w.mul(.11)),cycle=fract(t),a=i.mul(2.399963).add(style.w).add(t.mul(2.5));
   const falling=step(2.5,style.y).mul(step(3.5,style.y).oneMinus()),trailing=step(.5,style.y).mul(step(1.5,style.y).oneMinus()),rising=step(1.5,style.y).oneMinus().add(step(1.5,style.y).mul(step(2.5,style.y).oneMinus())).mul(trailing.oneMinus());
   const radius=seed.mul(.10).add(.42),height=mix(cycle.sub(.5),N.float(.5).sub(cycle),falling),y=mix(height,sin(a.mul(.7)).mul(.4),trailing);
   let center=vec3(cos(a).mul(radius),y,sin(a).mul(radius).sub(cycle.mul(rising.mul(.18).add(trailing.mul(.36)))));
   const mode=k=>step(k-.5,style.y).mul(step(k+.5,style.y).oneMinus()),ring=mode(6).add(mode(8)).add(mode(14)),weight=mode(7),splinter=mode(9),arrow=mode(10),spark=mode(11),shake=mode(12),drag=mode(13),spire=mode(5);
   const fixedAngle=i.mul(2.399963).add(style.w),slowAngle=fixedAngle.add(t.mul(.6));
   center=mix(center,vec3(cos(slowAngle).mul(.56),sin(fixedAngle.mul(2)).mul(.22),sin(slowAngle).mul(.56)),ring);
   center=mix(center,vec3(cos(fixedAngle).mul(.47),N.float(.22).sub(cycle.mul(.70)),sin(fixedAngle).mul(.47)),weight);
   center=mix(center,vec3(cos(fixedAngle).mul(cycle.mul(.24).add(.40)),cycle.sub(.5),sin(fixedAngle).mul(cycle.mul(.24).add(.40))),splinter.add(spark));
   center=mix(center,vec3(cos(fixedAngle).mul(.44),sin(fixedAngle.mul(3)).mul(.36),cycle.mul(-.68).add(.25)),arrow.add(drag));
   center=mix(center,vec3(cos(fixedAngle).mul(.5).add(sin(t.mul(47)).mul(.035)),sin(fixedAngle.mul(2)).mul(.42),sin(fixedAngle).mul(.5)),shake);
   center=mix(center,vec3(cos(fixedAngle).mul(.50),cycle.sub(.5),sin(fixedAngle).mul(.50)),spire);
   const size=seed.mul(.070).add(.060),stretch=mix(1,2.2,step(.5,style.x).oneMinus()).add(spire.mul(2.8)).add(splinter.mul(1.8)).add(arrow.mul(.2)),q=N.positionLocal.mul(vec3(size.mul(N.float(1).add(ring.mul(1.6)).add(weight.mul(.7))),size.mul(stretch).mul(N.float(1).sub(ring.mul(.55))),size.mul(N.float(1).add(arrow.mul(3)).add(drag.mul(2)))));
   m.positionNode=center.add(q);const fade=varying(smoothstep(0,.15,cycle).mul(smoothstep(.78,1,cycle).oneMinus()),'vMoteFade');
   const surface=m.fragmentNode;
   m.fragmentNode=vec4(surface.rgb,surface.a.mul(fade));return m;
 }
 const motion=new T.ShaderMaterial({...common,name:'gpu_magic_surrounding_glsl',uniforms:{uTime:{value:0}},
 vertexShader:'attribute float moteIndex;attribute vec4 fieldStyle;attribute vec3 fieldTint;uniform float uTime;varying vec3 vTint;varying float vFade,vFamily,vEdge;void main(){float i=moteIndex,seed=fract(i*.61803399+fieldStyle.w*.13),t=uTime*(abs(fieldStyle.z)*.18+.12)+seed+fieldStyle.w*.11,c=fract(t),a=i*2.399963+fieldStyle.w+t*2.5;float fall=step(2.5,fieldStyle.y)*(1.-step(3.5,fieldStyle.y)),trail=step(.5,fieldStyle.y)*(1.-step(1.5,fieldStyle.y)),rise=(1.-step(1.5,fieldStyle.y)+step(1.5,fieldStyle.y)*(1.-step(2.5,fieldStyle.y)))*(1.-trail);float r=.42+.10*seed,y=mix(mix(c-.5,.5-c,fall),sin(a*.7)*.4,trail),sz=.060+.070*seed;vec3 center=vec3(cos(a)*r,y,sin(a)*r-c*(rise*.18+trail*.36));float k=fieldStyle.y;float ring=float(k==6.||k==8.||k==14.),weight=float(k==7.),splinter=float(k==9.),arrow=float(k==10.),spark=float(k==11.),shake=float(k==12.),drag=float(k==13.),spire=float(k==5.);float fa=i*2.399963+fieldStyle.w,sa=fa+t*.6;center=mix(center,vec3(cos(sa)*.56,sin(fa*2.)*.22,sin(sa)*.56),ring);center=mix(center,vec3(cos(fa)*.47,.22-c*.70,sin(fa)*.47),weight);center=mix(center,vec3(cos(fa)*(.40+c*.24),c-.5,sin(fa)*(.40+c*.24)),splinter+spark);center=mix(center,vec3(cos(fa)*.44,sin(fa*3.)*.36,.25-c*.68),arrow+drag);center=mix(center,vec3(cos(fa)*.5+sin(t*47.)*.035,sin(fa*2.)*.42,sin(fa)*.5),shake);center=mix(center,vec3(cos(fa)*.5,c-.5,sin(fa)*.5),spire);vec3 q=position*vec3(sz*(1.+ring*1.6+weight*.7),sz*(mix(1.,2.2,1.-step(.5,fieldStyle.x))+spire*2.8+splinter*1.8+arrow*.2)*(1.-ring*.55),sz*(1.+arrow*3.+drag*2.));vTint=fieldTint;vFamily=fieldStyle.x;vFade=smoothstep(0.,.15,c)*(1.-smoothstep(.78,1.,c));vEdge=abs(normalize(normalMatrix*normal).z);gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(center+q,1.);}',
 fragmentShader:''});
 const surface=limbMaterial(T,false,false,true);
 surface.name=motion.name;
 surface.vertexShader=motion.vertexShader.replace('varying vec3 vTint;', 'varying vec3 vTint,vP,vN,vDaughterTint,vDaughterStyle;').replace('vTint=fieldTint;', 'vP=position;vN=normalize(normalMatrix*normal);vDaughterTint=fieldTint;vDaughterStyle=vec3(fieldStyle.x+7.+step(2.5,fieldStyle.x),fieldStyle.z,fieldStyle.w);vTint=fieldTint;');
 surface.fragmentShader='varying float vFade;'+surface.fragmentShader.replace('*pulseAlpha);','*pulseAlpha*vFade);');motion.dispose();return surface;
}
// Tubular artwork is compiled once, then animated by the GPU. Fireflies
// evaluate the SAME path at earlier times along each tail, not a fake streak
// aimed at the camera. Panick's translucent plumes surround the head and bend against world motion.
const motifSpecs=Object.freeze({fireflies:{count:12,segments:12,sides:6},headPlume:{count:9,segments:12,sides:7},ribbon:{count:1,segments:96,sides:8}});
function motifGeometry(T,kind){
 const spec=motifSpecs[kind],positions=[],params=[],indices=[];
 for(let i=0;i<spec.count;i++){
   const first=positions.length/3;
   for(let j=0;j<=spec.segments;j++)for(let k=0;k<spec.sides;k++){positions.push(0,0,0);params.push(j/spec.segments,k/spec.sides*Math.PI*2,i);}
   for(let j=0;j<spec.segments;j++)for(let k=0;k<spec.sides;k++){const a=first+j*spec.sides+k,b=first+j*spec.sides+(k+1)%spec.sides,c=a+spec.sides,d=b+spec.sides;indices.push(a,b,c,b,d,c);}
 }
 const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));g.setAttribute('motifParam',new T.Float32BufferAttribute(params,3));g.setIndex(indices);return g;
}
function motifMaterial(T,node,kind){
 const common={transparent:true,depthWrite:false,depthTest:true,side:T.DoubleSide,toneMapped:false},fire=kind==='fireflies',flame=kind==='headPlume';
 if(node){
   const N=T.TSL,{attribute,uniform,varying,vec3,vec4,sin,cos,fract,mix,smoothstep,normalize,cross,max,pow}=N,m=new T.NodeMaterial();Object.assign(m,common);m.name='gpu_magic_'+kind+'_tsl';
   const clock=uniform(0);m.uniforms={uTime:clock};
   const param=attribute('motifParam','vec3'),style=attribute('fieldStyle','vec4'),tint=varying(attribute('fieldTint','vec3'),'vMotifTint');
   const u=param.x,a=param.y,i=param.z,seed=fract(i.mul(.61803399)),t=clock.mul(style.z.abs().mul(.45).add(.65)).add(style.w);
   let path,tangent,radius,alpha;
   if(fire){
     const sample=time=>{const k=time.mul(seed.mul(.8).add(.65)).add(i.mul(2.399963));return vec3(cos(k.add(sin(k.mul(2.3)).mul(.45))).mul(seed.mul(.13).add(.43)),sin(k.mul(1.7).add(i)).mul(.42),sin(k.add(sin(k.mul(1.3)).mul(.35))).mul(.47));};
     const at=t.sub(u.mul(.55));path=sample(at);tangent=sample(at.add(.012)).sub(sample(at.sub(.012)));
     radius=mix(.039,.002,smoothstep(.08,1,u)).mul(smoothstep(0,.045,u).mul(.8).add(.2));alpha=pow(u.oneMinus(),1.35).mul(sin(t.mul(3.2).add(i.mul(2))).mul(.22).add(.78));
   }else if(flame){
     // Evenly distributed roots; tips taper inward and curve opposite real movement.
     const angle=i.mul(6.28318530718/9),phase=t.mul(3.3).add(i.mul(2.399963)),length=seed.mul(.30).add(.98),wave=sin(phase.sub(u.mul(7))),rad=N.float(.34).sub(u.mul(.18)).add(wave.mul(u).mul(.045)),bend=u.mul(u).mul(.83);
     path=vec3(cos(angle).mul(rad).sub(style.x.mul(bend)),u.mul(length).sub(.38),sin(angle).mul(rad).sub(style.y.mul(bend)));
     const dr=N.float(-.18).add(wave.mul(.045)).sub(cos(phase.sub(u.mul(7))).mul(u).mul(.315));
     tangent=vec3(cos(angle).mul(dr).sub(style.x.mul(u).mul(1.66)),length,sin(angle).mul(dr).sub(style.y.mul(u).mul(1.66)));
     radius=mix(.125,.002,smoothstep(.20,1,u)).mul(seed.mul(.25).add(.85)).mul(sin(phase.sub(u.mul(5))).mul(.16).add(.84));alpha=smoothstep(0,.12,u).mul(smoothstep(.60,1,u).oneMinus()).mul(.16);
   }else{
     const angle=u.mul(Math.PI*5.4).add(t.mul(2.6)),rad=u.mul(.10).add(.47).add(sin(angle.mul(2).add(t)).mul(.045));
     path=vec3(cos(angle).mul(rad),u.sub(.5).mul(.86).add(sin(angle.mul(1.4)).mul(.09)),sin(angle).mul(rad));
     tangent=vec3(sin(angle).negate(),.18,cos(angle));radius=smoothstep(0,.08,u).mul(smoothstep(.92,1,u).oneMinus()).mul(.075).add(.002);alpha=smoothstep(0,.08,u).mul(smoothstep(.92,1,u).oneMinus()).mul(.70);
   }
   const forward=normalize(tangent.add(vec3(.0001,.0001,.0001))),axis=normalize(cross(forward,flame?vec3(1,0,0):vec3(0,1,.04)).add(vec3(.0001,0,0))),up=normalize(cross(axis,forward));
   m.positionNode=path.add(axis.mul(cos(a).mul(radius))).add(up.mul(sin(a).mul(radius).mul(kind==='ribbon'?.27:1)));
   const fade=varying(alpha,'vMotifFade'),glow=varying(cos(a).mul(.24).add(.76),'vMotifGlow'),tip=varying(u,'vMotifTip');
   m.fragmentNode=vec4(tint.mul(glow.mul(1.6).add(.4)).add(vec3(fire?.20:.10).mul(tip.oneMinus())),fade);return m;
 }
 const path=fire?`vec3 fly(float time,float i,float seed){float k=time*(seed*.8+.65)+i*2.399963;return vec3(cos(k+sin(k*2.3)*.45)*(.43+seed*.13),sin(k*1.7+i)*.42,sin(k+sin(k*1.3)*.35)*.47);} `:'';
 const body=fire?`float at=t-u*.55;vec3 p=fly(at,i,seed),tangent=fly(at+.012,i,seed)-fly(at-.012,i,seed);float r=mix(.039,.002,smoothstep(.08,1.,u))*(.2+.8*smoothstep(0.,.045,u));float alpha=pow(1.-u,1.35)*(.78+.22*sin(t*3.2+i*2.));`:flame?`float angle=i*(6.28318530718/9.),phase=t*3.3+i*2.399963,len=.98+seed*.30,wave=sin(phase-u*7.),rad=.34-u*.18+wave*u*.045,bend=u*u*.83,dr=-.18+wave*.045-cos(phase-u*7.)*u*.315;vec3 p=vec3(cos(angle)*rad-fieldStyle.x*bend,u*len-.38,sin(angle)*rad-fieldStyle.y*bend),tangent=vec3(cos(angle)*dr-fieldStyle.x*u*1.66,len,sin(angle)*dr-fieldStyle.y*u*1.66);float r=mix(.125,.002,smoothstep(.20,1.,u))*(.85+seed*.25)*(.84+.16*sin(phase-u*5.)),alpha=smoothstep(0.,.12,u)*(1.-smoothstep(.60,1.,u))*.16;`:`float angle=u*16.9646003+t*2.6,rad=.47+u*.10+sin(angle*2.+t)*.045;vec3 p=vec3(cos(angle)*rad,(u-.5)*.86+sin(angle*1.4)*.09,sin(angle)*rad),tangent=vec3(-sin(angle),.18,cos(angle));float alpha=smoothstep(0.,.08,u)*(1.-smoothstep(.92,1.,u)),r=alpha*.075+.002;alpha*=.70;`;
 return new T.ShaderMaterial({...common,name:'gpu_magic_'+kind+'_glsl',uniforms:{uTime:{value:0}},
 vertexShader:'attribute vec3 motifParam,fieldTint;attribute vec4 fieldStyle;uniform float uTime;varying vec3 vTint;varying float vFade,vGlow,vTip;'+path+'void main(){float u=motifParam.x,a=motifParam.y,i=motifParam.z,seed=fract(i*.61803399),t=uTime*(abs(fieldStyle.z)*.45+.65)+fieldStyle.w;'+body+'vec3 f=normalize(tangent+vec3(.0001)),axis=normalize(cross(f,'+(flame?'vec3(1.,0.,0.)':'vec3(0.,1.,.04)')+')+vec3(.0001,0.,0.)),up=normalize(cross(axis,f));p+=axis*cos(a)*r+up*sin(a)*r*'+(kind==='ribbon'?'0.27':'1.0')+';vTint=fieldTint;vFade=alpha;vGlow=.76+.24*cos(a);vTip=u;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.);}',
 fragmentShader:'varying vec3 vTint;varying float vFade,vGlow,vTip;void main(){gl_FragColor=vec4(vTint*(.4+1.6*vGlow)+vec3('+(fire?'0.20':'0.10')+')*(1.-vTip),vFade);}'});
}
// One shared authored feline mesh; no per-actor model loads or material copies.
const dreadAssets=new WeakMap();
function dreadGeometry(T){
 let entry=dreadAssets.get(T);if(entry)return entry.geometry;
 const Loader=T.GLTFLoader||global.GLTFLoader;if(!Loader||!global.document)return null;
 entry={geometry:null};dreadAssets.set(T,entry);
 try{new Loader().load('assets/models/hands/hand_feline.glb',gltf=>{
   const positions=[],root=gltf.scene;root.updateMatrixWorld(true);
   const v=new T.Vector3();root.traverse(o=>{if(!o.isMesh||!o.geometry?.attributes?.position)return;const p=o.geometry.attributes.position,idx=o.geometry.index;for(let i=0;i<(idx?.count||p.count);i++){v.fromBufferAttribute(p,idx?idx.getX(i):i).applyMatrix4(o.matrixWorld);positions.push(v.x,v.y,v.z);}});
   if(!positions.length)return;
   const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));g.computeBoundingBox();const c=g.boundingBox.getCenter(new T.Vector3()),size=g.boundingBox.getSize(new T.Vector3());g.translate(-c.x,-g.boundingBox.min.y,-c.z);g.scale(1/size.y,1/size.y,1/size.y);g.computeVertexNormals();g.computeBoundingBox();entry.geometry=g;
 },undefined,()=>{});}catch(_){/* No placeholder paw: wait for the authored geometry. */}return null;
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
 const worldOffset=new T.Vector3(),sceneOffset=new T.Vector3(),sceneLinear=new T.Matrix3(),fireScale=new T.Vector3(1,1,1); // Live authoring transforms shared by the aura and attachments.
 const pebbleFrame=new T.Matrix4(); // Conforming Hronal cloud transform is written by the live limb pool.
 const viewRotation=new T.Quaternion(),billboardRotation=new T.Quaternion(),roll=new T.Quaternion(),axis=new T.Vector3(0,0,1),flow=new T.Vector3(); // Project actual world movement direction into the camera-facing wind artwork.
 const node=!!(global.HobunjiRenderer?.nodeMaterials&&T.TSL&&T.NodeMaterial),warpContext=options.refractionContext;
 let wind=null,windCount=0,warp=null,pebbles=null,warpCount=0,pebbleCount=0,fireCount=0,fireSource=options.fireTemplate||null,loadingFire=false,previousTime=null,fireDelta=0;
 const limbs=createLimbPool(T,scene,node,warpContext,cap),casings=createCasingPool(T,scene,cap,node),mitosis=createMitosisPool(T,scene,cap,node);let casingCount=0,daughterCount=0;let limbStats={anchors:0,draws:0,warpDraws:0}; // Only admitted live limb meshes use the bounded surface pool.
 const fireSlots=[],MAX_FIRE_ANCHORS=8; // Canonical mini fire is capped separately; no extra ambient emitters for offscreen actors.
 function aux(kind){
   const isWarp=kind==='warp',isWind=kind==='directional_wind',g=isWarp||isWind?new T.PlaneGeometry(1,1):pebbleGeometry(T),m=isWarp?warpMaterial(T,node):isWind?directionalWindMaterial(T,node):pebbleMaterial(T,node),a=new T.InstancedBufferAttribute(new Float32Array(cap*4),4);
   a.setUsage(T.DynamicDrawUsage);g.setAttribute('magicStyle',a);
   let colorAttr=null;if(isWind){colorAttr=new T.InstancedBufferAttribute(new Float32Array(cap*3),3);colorAttr.setUsage(T.DynamicDrawUsage);g.setAttribute('magicTint',colorAttr);}
   let flowAttr=null;if(isWarp){flowAttr=new T.InstancedBufferAttribute(new Float32Array(cap*2),2);flowAttr.setUsage(T.DynamicDrawUsage);g.setAttribute('magicFlow',flowAttr);}
   const object=makeAuxMesh(T,scene,g,m,cap,'gpu_magic_'+kind+'_batch');object.renderOrder=isWarp?900:3;
   let detach=null;if(isWarp&&!node){try{detach=warpContext.registerRefractionMesh(object);}catch(e){scene.remove(object);g.dispose();m.dispose();throw e;}}
   return {object,style:a,flow:flowAttr,color:colorAttr,detach};
 }
 function destroyAux(a){if(!a)return;a.detach?.();a.object.parent?.remove(a.object);a.object.dispose?.();a.object.geometry.dispose();a.object.material.dispose();}
 function addAux(a,i,p,phase,fx,fy){a.object.setMatrixAt(i,matrix);a.style.setXYZW(i,p.shape,p.frequency,p.speed,phase);a.flow?.setXY(i,fx,fy);if(a.color){tint.setHex(p.tint);a.color.setXYZ(i,tint.r,tint.g,tint.b);}}
 function finishAux(a,n){if(!a)return;a.object.count=n;a.object.visible=n>0;if(n){upload(a.object.instanceMatrix,n*16);upload(a.style,n*4);if(a.flow)upload(a.flow,n*2);if(a.color)upload(a.color,n*3);a.object.material.uniforms.uTime.value=mat.uniforms.uTime.value;}}
 function getFire(){
   if(fireSource)return fireSource;const owner=global.AuthoredFurniture,cached=owner?.peek?.('campfire')?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false);
   if(cached)return fireSource=cached;
   if(!loadingFire&&owner?.load){loadingFire=true;Promise.resolve(owner.load('campfire')).then(d=>{if(!disposed)fireSource=d?.particleEmitters?.find(e=>e.type==='fire'&&e.enabled!==false)||null;}).catch(()=>{});}
   return null;
 }
 function addFire(short=false,colorOverride=null){
   if(fireCount>=MAX_FIRE_ANCHORS||!global.AuthoredFurniture?.createEmitterVisual)return false;
   const source=getFire();if(!source)return false;
   let slot=fireSlots[fireCount];if(!slot){
     const anchor=new T.Group();anchor.name='gpu_magic_canonical_mini_fire';anchor.userData.noOutline=true;scene.add(anchor);
     const e=JSON.parse(JSON.stringify(source));delete e.attachedPartId;delete e.emissionOrigins;e.position={x:0,y:0,z:0};
     e.size=Math.max(.018,(source.size||.19)*.24);e.radius=(source.radius||.13)*.48;e.speed=(source.speed||.7)*.30;e.spread=(source.spread||.3)*.36;e.gravity=(source.gravity||0)*.36;e.rate=Math.max(3,Math.round((source.rate||38)*.19));
     try{const visual=global.AuthoredFurniture.createEmitterVisual(anchor,e,8);if(!visual)throw Error('Canonical fire visual unavailable');if(visual.points)visual.points.renderOrder=3;slot={anchor,visual,emitter:e};fireSlots.push(slot);slot.visual.update?.(.05,true);}catch(e){scene.remove(anchor);return false;}
   }
   applyFireTint(slot.emitter,source,colorOverride);slot.anchor.position.copy(position);slot.anchor.scale.copy(fireScale);if(short)slot.anchor.scale.y*=.48;slot.anchor.visible=true;fireCount++;return true;
 }
 const slotProfiles=new Array(cap),slotPhases=new Float32Array(cap),slotTints=new Uint32Array(cap); // Palette/style buffers change only when slot ownership changes.
 let count=0,admitted=0,pureHalos=0,dropped=0,ready=false,disposed=false,appearanceDirty=false,uploadBytes=0;
 function begin(camera,time){
   fieldCount=0;bodyFields=0;headFields=0;dreadHands=0;siccedTargets=0;for(const batch of motifs.values())batch.count=0;for(const batch of fieldBatches.values())batch.count=0;impactCount=0;count=0;admitted=0;pureHalos=0;dropped=0;windCount=0;warpCount=0;pebbleCount=0;fireCount=0;appearanceDirty=false;uploadBytes=0;ready=!!camera&&!disposed;
   mitosis.begin(time);
   fireDelta=previousTime===null?.05:Math.max(0,Math.min(.05,time-previousTime));previousTime=time;
   if(!ready){limbs.begin(0);casings.begin();return;}
   scene.updateWorldMatrix(true,false);casings.begin();inverse.copy(scene.matrixWorld).invert();sceneLinear.setFromMatrix4(inverse);
   camera.getWorldQuaternion(cameraRotation);viewRotation.copy(cameraRotation).invert();toward.set(0,0,1).applyQuaternion(cameraRotation);
   scene.getWorldQuaternion(sceneRotation);cameraRotation.premultiply(sceneRotation.invert());
   mat.uniforms.uTime.value=Number.isFinite(time)?time%4096:0;limbs.begin(mat.uniforms.uTime.value);
 }
 let fieldCount=0,bodyFields=0,headFields=0,dreadHands=0,siccedTargets=0;const siccedProxies=[];let siccedGeometry=null,siccedMaterial=null; // Shared target geometry; regular Kanthic surface pool owns its rendering.
 const motifs=new Map(),fieldBatches=new Map(),dreadProxies=[];let dreadProxyMaterial=null;
 const dreadRotation=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/2); // Authored +Y top becomes character +Z; former bottom points backward (-Z).
 const fieldHead=new T.Vector3(),fieldFoot=new T.Vector3(),fieldOther=new T.Vector3(),fieldCenter=new T.Vector3(),fieldScale=new T.Vector3(),fieldQuat=new T.Quaternion(),fieldWorld=new T.Matrix4(),fieldColor=new T.Color(),fieldRootScale=new T.Vector3();
 function addField(p,anatomy,phase,variant,headOnly,layout,id,authored,direction){
   if(fieldCount>=cap)return false;
   const root=anatomy.root||anatomy.avatar,avatar=anatomy.avatar||root;
   if(!anatomy.resolve('head',fieldHead))return false;
   if(!Number.isFinite(fieldHead.x+fieldHead.y+fieldHead.z))return false;
   const h=Number(avatar?.userData?.portraitModelHeight)||1,w=Number(avatar?.userData?.portraitModelWidth)||h*.7;
   root?.getWorldScale?.(fieldRootScale)||fieldRootScale.set(1,1,1);
   const height=Math.max(.15,h*Math.abs(fieldRootScale.y)),width=Math.max(.15,w*Math.abs(fieldRootScale.x));
   root?.getWorldQuaternion?.(fieldQuat)||fieldQuat.identity();
   if(headOnly){
     const bounds=avatar?.userData?.neckRig?.headBoundsPx,canvas=avatar?.userData?.sourceCanvas;
     const validBounds=bounds&&[bounds.left,bounds.right,bounds.top,bounds.bottom].every(Number.isFinite)&&bounds.right>bounds.left&&bounds.bottom>bounds.top;
     const hw=validBounds&&canvas?.width?Math.max(.18,width*(bounds.right-bounds.left)/canvas.width):width*.65;
     const hh=validBounds&&canvas?.height?Math.max(.18,height*(bounds.bottom-bounds.top)/canvas.height):height*.42;
     fieldCenter.copy(fieldHead);fieldScale.set(hw*1.75,hh*1.6,hw*1.7);
   }else{
     const left=anatomy.resolve('leftFoot',fieldFoot),right=anatomy.resolve('rightFoot',fieldOther);
     if(left&&right)fieldFoot.add(fieldOther).multiplyScalar(.5);else if(right)fieldFoot.copy(fieldOther);else if(!left){if(!anatomy.resolve('ground',fieldFoot))fieldFoot.copy(fieldHead).add(new T.Vector3(0,-height,0));}
     fieldCenter.copy(fieldFoot).lerp(fieldHead,.53);
     const span=Math.max(height*.65,fieldFoot.distanceTo(fieldHead));
     fieldScale.set(width*1.25,span+height*.25,width*1.10);
   }
   const motif=authored?mentalMotifs[id]:null;
   if(motif==='headPlume'){fieldQuat.identity();fieldScale.z=fieldScale.x;} // World-up and equal horizontal scales follow actual motion even while turning.
   if(layout){fieldCenter.x+=layout.offset[0];fieldCenter.y+=layout.offset[1];fieldCenter.z+=layout.offset[2];fieldScale.x*=layout.scale[0];fieldScale.y*=layout.scale[1];fieldScale.z*=layout.scale[2];}
   if(motif){let batch=motifs.get(motif);if(!batch){const g=motifGeometry(T,motif),m=motifMaterial(T,node,motif),style=new T.InstancedBufferAttribute(new Float32Array(cap*4),4),color=new T.InstancedBufferAttribute(new Float32Array(cap*3),3);style.setUsage(T.DynamicDrawUsage);color.setUsage(T.DynamicDrawUsage);g.setAttribute('fieldStyle',style);g.setAttribute('fieldTint',color);batch={object:makeAuxMesh(T,scene,g,m,cap,'gpu_magic_'+motif+'_batch'),style,color,count:0};batch.object.renderOrder=4;motifs.set(motif,batch);}
     if(batch.count>=cap)return false;const index=batch.count++;fieldWorld.compose(fieldCenter,fieldQuat,fieldScale);matrix.multiplyMatrices(inverse,fieldWorld);batch.object.setMatrixAt(index,matrix);fieldColor.setHex(p.tint);batch.color.setXYZ(index,fieldColor.r,fieldColor.g,fieldColor.b);if(motif==='headPlume'){const dx=Number(direction?.x),dy=Number(direction?.y),valid=Number.isFinite(dx)&&Number.isFinite(dy),norm=valid?Math.max(1,Math.hypot(dx,dy)):1;batch.style.setXYZW(index,valid?dx/norm:0,valid?dy/norm:0,p.speed,phase);}else batch.style.setXYZW(index,4,variant,p.speed,phase);headFields++;return true;}
   const fieldMode=authored?(symbolicFields[id]??variant):variant,shape=fieldShapes[fieldMode]||'motes';
   let fields=fieldBatches.get(shape);if(!fields){const g=surroundingGeometry(T,shape),m=surroundingMaterial(T,node);const style=new T.InstancedBufferAttribute(new Float32Array(cap*4),4),color=new T.InstancedBufferAttribute(new Float32Array(cap*3),3);style.setUsage(T.DynamicDrawUsage);color.setUsage(T.DynamicDrawUsage);g.setAttribute('fieldStyle',style);g.setAttribute('fieldTint',color);fields={object:makeAuxMesh(T,scene,g,m,cap,shape==='motes'?'gpu_magic_surrounding_batch':'gpu_magic_surrounding_'+shape+'_batch'),style,color,count:0};fields.object.renderOrder=4;fieldBatches.set(shape,fields);}
   const index=fields.count++;fieldWorld.compose(fieldCenter,fieldQuat,fieldScale);matrix.multiplyMatrices(inverse,fieldWorld);fields.object.setMatrixAt(index,matrix);
   fieldColor.setHex(p.tint);fields.color.setXYZ(index,fieldColor.r,fieldColor.g,fieldColor.b);
   const family=familyIndex(p.shape);fields.style.setXYZW(index,Math.max(0,family),fieldMode,p.speed,phase+familySeeds[Math.max(0,family)]);
   if(authored&&id==='trembling'&&(node||warpContext?.canRefraction)){
     // Fixed screen-horizontal oscillation reads as shivering even when stationary. Keep the authored fragments as a visible cue on all renderers.
     position.copy(fieldCenter).addScaledVector(toward,.055).applyMatrix4(inverse);
     scale.set(fieldScale.x*1.5,fieldScale.y*1.15,1);matrix.compose(position,cameraRotation,scale);
     warp??=aux('warp');addAux(warp,warpCount++,trembleWarpProfile,phase,1,0);
   }
   fieldCount++;if(headOnly)headFields++;else bodyFields++;return true;
 }
 // Three concentric closed torus volumes in a single mesh. The regular
 // Kanthic material supplies dark-oil shading and subtle refraction.
 function makeSiccedGeometry(){
   const positions=[],normals=[];
   for(const radius of [.14,.30,.46]){
     const g=new T.TorusGeometry(radius,.022,8,48),p=g.attributes.position,n=g.attributes.normal,idx=g.index;
     for(let i=0;i<idx.count;i++){const j=idx.getX(i);positions.push(p.getX(j),p.getY(j),p.getZ(j));normals.push(n.getX(j),n.getY(j),n.getZ(j));}g.dispose();
   }
   const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(positions,3));g.setAttribute('normal',new T.Float32BufferAttribute(normals,3));g.computeBoundingBox();g.userData.siccedRings=3;return g;
 }
 function addSicced(anatomy,p,phase,layout){
   const root=anatomy.root||anatomy.avatar,avatar=anatomy.avatar||root;
   if(!anatomy.resolve('chest',fieldCenter)&&!anatomy.resolve('body',fieldCenter))return false;
   if(!Number.isFinite(fieldCenter.x+fieldCenter.y+fieldCenter.z))return false;
   root?.getWorldScale?.(fieldRootScale)||fieldRootScale.set(1,1,1);
   const size=Math.max(.15,(Number(avatar?.userData?.portraitModelWidth)||.7)*Math.abs(fieldRootScale.x)); // Diameter follows actor width.
   let proxy=siccedProxies[siccedTargets];
   if(!proxy){siccedGeometry??=makeSiccedGeometry();siccedMaterial??=new T.MeshBasicMaterial();proxy=new T.Mesh(siccedGeometry,siccedMaterial);proxy.userData.auraTargetRings=true;siccedProxies.push(proxy);}
   proxy.position.copy(fieldCenter).addScaledVector(toward,size*.24);proxy.quaternion.copy(viewRotation).invert();proxy.scale.setScalar(size);proxy.updateMatrixWorld(true);
   sceneOffset.set(layout?.offset[0]??0,layout?.offset[1]??0,layout?.offset[2]??0).applyMatrix3(sceneLinear);
   if(!limbs.add(proxy,p,phase,null,1,0,inverse,pebbleFrame,4,layout,sceneOffset,root))return false;siccedTargets++;return true;
 }
 function addDread(anatomy,anchor,p,phase,layout){
   const g=options.dreadGeometry||dreadGeometry(T);if(!g||!anatomy.resolve(anchor,fieldCenter)||!Number.isFinite(fieldCenter.x+fieldCenter.y+fieldCenter.z))return false;
   let proxy=dreadProxies[dreadHands];if(!proxy){dreadProxyMaterial??=new T.MeshBasicMaterial();proxy=new T.Mesh(g,dreadProxyMaterial);dreadProxies.push(proxy);}proxy.geometry=g;
   const root=anatomy.root||anatomy.avatar;root?.getWorldQuaternion?.(fieldQuat)||fieldQuat.identity();root?.getWorldScale?.(fieldRootScale)||fieldRootScale.set(1,1,1);
   proxy.position.copy(fieldCenter);proxy.quaternion.copy(fieldQuat).multiply(dreadRotation);
   const size=.26*.75*Math.max(.1,Math.abs(fieldRootScale.y)); // 75% of the previous shoulder-hand scale, retaining species scaling.
   proxy.scale.set(anchor==='leftShoulder'?size:-size,size,size);proxy.updateMatrixWorld(true);
   sceneOffset.set(layout?.offset[0]??0,layout?.offset[1]??0,layout?.offset[2]??0).applyMatrix3(sceneLinear);
   if(!limbs.add(proxy,p,phase,null,1,0,inverse,pebbleFrame,4,layout,sceneOffset,root))return false;dreadHands++;return true;
 }
 const impactSlots=[],impactProfile={},impactDirection=new T.Vector3(),impactCenter=new T.Vector3(),impactAxis=new T.Vector3(0,0,1);let impactGeometry=null,impactMaterial=null,impactCount=0;
 const eyeRoots=new WeakMap(),tintedProfile={},customProfile={};let eyeGeometry=null,eyeMaterial=null; // Virtual sources only; never inserted into the visible actor scene.
 function eyeRoot(anatomy,id){let pair=eyeRoots.get(anatomy);if(!pair){pair={};eyeRoots.set(anatomy,pair);}let root=pair[id];if(!root){eyeGeometry??=new T.SphereGeometry(.5,16,12);eyeMaterial??=new T.MeshBasicMaterial();root=pair[id]=new T.Mesh(eyeGeometry,eyeMaterial);root.userData.auraEye=true;}root.position.copy(position);root.quaternion.identity();root.scale.setScalar(EYE_DIAMETER);root.updateMatrixWorld(true);return root;}
 function add(id,anatomy,phase=0,direction=null,variant=variantFor[id]||0,colorOverride=null,target=null,transition=1){
   const base=profiles[id],color=typeof colorOverride==='string'&&/^#[0-9a-f]{6}$/i.test(colorOverride)?parseInt(colorOverride.slice(1),16):null;
   if(target==='eyes')target='head'; // Older editor presets now select floating head motes.
   variant=Math.min(4,animationIndex(variant));let p=base&&color!==null&&canTint(id)?Object.assign(tintedProfile,base,{tint:color}):base;if(!ready||!p||!anatomy?.resolve)return false;if(!special(id)&&targets[target])p=Object.assign(customProfile,p,{anchors:targets[target]});
   let localizedFire=false,fx=1,fy=0;billboardRotation.copy(cameraRotation);
   if(p.shape===6&&direction){flow.set(Number(direction.x)||0,0,Number(direction.y)||0).applyQuaternion(viewRotation);const angle=Math.atan2(flow.y,flow.x);if(flow.x*flow.x+flow.y*flow.y>1e-8){fx=Math.cos(angle);fy=Math.sin(angle);billboardRotation.multiply(roll.setFromAxisAngle(axis,angle));}}
   for(let i=0;i<p.anchors.length;i++){
     if(admitted>=cap){dropped++;continue;}
     const anchor=p.anchors[i],portrait=anchor==='portrait',headParticles=anchor==='headParticles';
     if(id==='sicced'&&!target){if(addSicced(anatomy,p,phase,global.HobunjiGpuAuraLayout?.get(layoutKey(id,anchor))))admitted++;else dropped++;continue;}
     if(id==='dread'&&!target){if(addDread(anatomy,anchor,p,phase,global.HobunjiGpuAuraLayout?.get(layoutKey(id,anchor))))admitted++;else dropped++;continue;}
     if(portrait||headParticles){if(addField(p,anatomy,phase,variant,headParticles,global.HobunjiGpuAuraLayout?.get(layoutKey(id,anchor)),id,!target,direction))admitted++;else dropped++;continue;}
     if(!anatomy.resolve(anchor,position)||!Number.isFinite(position.x+position.y+position.z))continue;
     // A tiny camera-facing offset avoids burying a cue inside the hand/portrait,
     // but normal world depth still occludes it behind walls and other actors.
     const eye=anchor.endsWith('Eye'),layout=global.HobunjiGpuAuraLayout?.get(layoutKey(id,anchor));
     const sx=layout?.scale[0]??1,sy=layout?.scale[1]??1,sz=layout?.scale[2]??1;
     worldOffset.set(layout?.offset[0]??0,layout?.offset[1]??0,layout?.offset[2]??0);sceneOffset.copy(worldOffset).applyMatrix3(sceneLinear);fireScale.set(sx,sy,sz);
     position.add(worldOffset);if(!eye&&!portrait)position.addScaledVector(toward,.055);
     if(p.shape===10)position.y+=.38; // Above the head, not painted on the face.
     const virtualEye=eye?eyeRoot(anatomy,anchor):null;
     position.applyMatrix4(inverse);
     const size=eye?EYE_DIAMETER:p.size;scale.set(size*sx*(p.shape===6?2.3:1),size*sy,size*sz);matrix.compose(position,billboardRotation,scale);
     const slotPhase=Math.fround(phase+i*.87);
     // Demented now draws the luminous halo in the main batch, including on fallback renderers.
     if(p.shape===10)pureHalos++;
     admitted++;
     if(id==='windblownStamina'){wind??=aux('directional_wind');addAux(wind,windCount++,p,slotPhase,fx,fy);if(node||warpContext?.canRefraction){warp??=aux('warp');addAux(warp,warpCount++,p,slotPhase,fx,fy);}continue;}
     if(id==='burningHealth'||id==='kindlingHealth'){localizedFire=addFire(id==='kindlingHealth',color!==null?colorOverride:null)||localizedFire;continue;}
     if((id==='leadboundStamina'||id==='frostbittenStamina'||id==='temperedFooting')&&!target){casings.add(id,anatomy.surfaceNode?.(anchor),position,transition);continue;}
     const limbRoot=p.shape===6?null:virtualEye||(sharedVolume(p,anchor)?anatomy.surfaceNode?.(anchor):null);
     const characterRoot=anatomy.root||anatomy.avatar||null;
     const limb=limbRoot&&limbs.add(limbRoot,p,slotPhase,direction,fx,fy,inverse,pebbleFrame,variant,layout,eye?null:sceneOffset,characterRoot);
     if(limb&&(variant===2||variant===3))mitosis.add(p,slotPhase,position,size,variant,characterRoot,inverse,limbRoot,limbs.surface(limbRoot));
     if(limb){if(limb===2&&!portrait){pebbles??=aux('pebbles');matrix.copy(pebbleFrame);addAux(pebbles,pebbleCount++,p,slotPhase,1,0);limbs.markFire(limbRoot,false);}if(p.shape===8)localizedFire=limbs.hasFire(limbRoot)||localizedFire;continue;}
     if(portrait){admitted--;dropped++;continue;} // Never replace a missing silhouette with a floating billboard.
     mesh.setMatrixAt(count,matrix);
     if(slotProfiles[count]!==base||slotPhases[count]!==slotPhase||slotTints[count]!==p.tint){
       slotProfiles[count]=base;slotPhases[count]=slotPhase;slotTints[count]=p.tint;appearanceDirty=true;
       tint.setHex(p.tint);colors.setXYZ(count,tint.r,tint.g,tint.b);
       styles.setXYZW(count,p.shape,p.frequency,p.speed,slotPhase);
     }
     if(p.shape===7||p.shape===9){if(node||warpContext?.canRefraction){warp??=aux('warp');addAux(warp,warpCount++,p,slotPhase,fx,fy);}}
     if(p.shape===8){pebbles??=aux('pebbles');addAux(pebbles,pebbleCount++,p,slotPhase,1,0);localizedFire=false;}
     count++;
   }
   return localizedFire;
 }
 // Snapshot-based world-space gust. The proxy exists only in the batch, never
 // on the attacker's body; its +Z axis is the confirmed attack aim.
 function addImpact(start,end,aim,progress){
   if(!ready||!(node||warpContext?.canRefraction)||impactCount>=12||admitted>=cap||!start||!end||!(progress>=0&&progress<1))return false;
   impactDirection.set(aim?.x||0,aim?.y||0,aim?.z||0);if(impactDirection.lengthSq()<1e-8)impactDirection.subVectors(end,start);if(impactDirection.lengthSq()<1e-8)return false;impactDirection.normalize();
   const distance=Math.max(.15,start.distanceTo(end)),envelope=Math.sin(Math.PI*Math.min(.999,Math.max(.04,progress)));
   let proxy=impactSlots[impactCount];if(!proxy){impactGeometry??=new T.SphereGeometry(.5,20,12);impactMaterial??=new T.MeshBasicMaterial();proxy=new T.Mesh(impactGeometry,impactMaterial);impactSlots.push(proxy);}
   impactCenter.copy(start).lerp(end,.40+.20*progress);proxy.position.copy(impactCenter);proxy.quaternion.setFromUnitVectors(impactAxis,impactDirection);
   proxy.scale.set(Math.min(.42,.20+distance*.14)*envelope,Math.min(.42,.20+distance*.14)*envelope,Math.max(.12,distance*.68)*envelope);proxy.updateMatrixWorld(true);
   Object.assign(impactProfile,profiles.livingGust,{shoutAmount:envelope}); // No source tint: the impact samples scene color exclusively.
   const accepted=limbs.add(proxy,impactProfile,progress*2,{x:impactDirection.x,y:impactDirection.z},1,0,inverse,pebbleFrame,5,null,null,proxy,true);
   if(!accepted)return false;impactCount++;admitted++;return true;
 }
 function upload(attr,n){if(attr.clearUpdateRanges){attr.clearUpdateRanges();attr.addUpdateRange(0,n);}else if(attr.updateRange){attr.updateRange.offset=0;attr.updateRange.count=n;}attr.needsUpdate=true;}
 function end(){
   if(disposed)return;
   mesh.count=count;mesh.visible=ready&&count>0;
   if(count){upload(mesh.instanceMatrix,count*16);uploadBytes=count*64;if(appearanceDirty){upload(colors,count*3);upload(styles,count*4);uploadBytes+=count*28;}}
   daughterCount=mitosis.end();casingCount=casings.end();limbStats=limbs.end();for(const fields of fieldBatches.values()){const n=fields.count;fields.object.count=n;fields.object.visible=ready&&n>0;if(n){upload(fields.object.instanceMatrix,n*16);upload(fields.style,n*4);upload(fields.color,n*3);fields.object.material.uniforms.uTime.value=mat.uniforms.uTime.value;uploadBytes+=n*92;}}for(const batch of motifs.values()){const n=batch.count;batch.object.count=n;batch.object.visible=ready&&n>0;if(n){upload(batch.object.instanceMatrix,n*16);upload(batch.style,n*4);upload(batch.color,n*3);batch.object.material.uniforms.uTime.value=mat.uniforms.uTime.value;uploadBytes+=n*92;}}finishAux(wind,windCount);finishAux(warp,warpCount);finishAux(pebbles,pebbleCount);uploadBytes+=windCount*92+warpCount*88+pebbleCount*80+daughterCount*88;
   for(let i=0;i<fireSlots.length;i++){const slot=fireSlots[i];slot.anchor.visible=i<fireCount;if(i<fireCount&&fireDelta>0)slot.visual.update?.(fireDelta,true);}
   while(fireSlots.length>fireCount){const slot=fireSlots.pop();slot.visual.dispose?.();scene.remove(slot.anchor);}
 }
 function dispose(){if(disposed)return;disposed=true;scene.remove(mesh);mesh.dispose?.();geo.dispose();mat.dispose();destroyAux(wind);destroyAux(warp);destroyAux(pebbles);limbs.dispose();casings.dispose();mitosis.dispose();for(const fields of fieldBatches.values())destroyAux(fields);fieldBatches.clear();for(const batch of motifs.values())destroyAux(batch);motifs.clear();dreadProxyMaterial?.dispose();dreadProxies.length=0;siccedGeometry?.dispose();siccedMaterial?.dispose();siccedProxies.length=0;eyeGeometry?.dispose();eyeMaterial?.dispose();impactGeometry?.dispose();impactMaterial?.dispose();impactSlots.length=0;for(const slot of fireSlots){slot.visual.dispose?.();scene.remove(slot.anchor);}fireSlots.length=0;}
 return Object.freeze({scene,begin,add,addImpact,end,dispose,remaining:()=>cap-admitted,debugSnapshot:()=>({anchors:admitted,lightAnchors:count+windCount+limbStats.anchors-impactCount+bodyFields+headFields,windAnchors:windCount,limbAnchors:limbStats.anchors,stackedLimbs:limbStats.stacked||0,bodyFields,headFields,dreadHands,siccedTargets,symbolicFields:Object.fromEntries([...fieldBatches].map(([k,b])=>[k,b.count])),mentalMotifs:Object.fromEntries([...motifs].map(([k,b])=>[k,b.count])),surroundingParticles:fieldCount*MOTES_PER_FIELD,impactShouts:impactCount,limbDraws:limbStats.draws,limbWarpDraws:limbStats.warpDraws,pureHalos,dropped,capacity:cap,uploadBytes,drawCalls:[...motifs.values()].filter(b=>b.count>0).length+[...fieldBatches.values()].filter(b=>b.count>0).length+casingCount+mitosis.drawCalls()+Number(count>0)+Number(windCount>0)+Number(warpCount>0)+Number(pebbleCount>0)+fireCount+limbStats.draws+limbStats.warpDraws,warpAnchors:warpCount,pebbleAnchors:pebbleCount,pebbles:pebbleCount*PEBBLES_PER_AURA,pebblesPerAura:PEBBLES_PER_AURA,canonicalFireAnchors:fireCount,casings:casingCount,daughterVolumes:daughterCount,refractionBackend:node?'native-viewport':warpContext?.canRefraction?'editor-capture':'unavailable',backend:mat.isNodeMaterial?'webgpu-tsl':'webgl-glsl'})});
}
// Shared canonical fire palette; only update an emitter when its source tint changes.
function applyFireTint(emitter,source,tint){
 const color=typeof tint==='string'&&/^#[0-9a-f]{6}$/i.test(tint)?tint:null;
 if(emitter.statusTint===color)return;
 emitter.statusTint=color;emitter.colorB=color||source.colorB;
 emitter.colorA=color&&global.THREE?.Color?'#'+new global.THREE.Color(color).lerp(new global.THREE.Color(0xffffff),.35).getHexString():color||source.colorA;
}
global.GpuMagicStatusVfx=Object.freeze({ids,profiles,deformationVariants,animations,familySeeds,targets,layoutKey,replacesLegacy,isEnabled,canTint,applyFireTint,has:id=>Object.hasOwn(profiles,id),createBatch});
})(window);
