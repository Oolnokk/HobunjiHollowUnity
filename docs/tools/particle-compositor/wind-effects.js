// Shader-only wind layers and shared scene-color refraction capture for the
// isolated particle editor. No gameplay render hook or CPU particle simulation.
(function(global){
'use strict';
const vertex='varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const copyVertex='varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy*2.0,0.0,1.0);}';
const copyFragment='uniform sampler2D sceneColor;varying vec2 vUv;void main(){gl_FragColor=texture2D(sceneColor,vUv);\n#include <encodings_fragment>\n}';
const windFragment=[
'varying vec2 vUv; uniform float age,clock,opacity,lineCount,lineLength,curvature,lineWidth,scroll; uniform vec3 tint;',
'float hash(float n){return fract(sin(n*127.1)*43758.5453);}',
'void main(){float ink=0.0;',
'for(int i=0;i<12;i++){float j=float(i);if(j>=lineCount)break;',
'float seed=hash(j+1.0);float x=fract(seed+clock*scroll*(.7+.6*seed));',
'float dx=(vUv.x-x)/lineLength;float y=(j+.5)/lineCount+(seed-.5)*.065;',
'float bend=curvature*(sin(dx*3.14159+seed*2.0)*.09+dx*dx*.1);',
'float taper=sin(clamp(dx+.5,0.0,1.0)*3.14159);',
'float stroke=(1.0-smoothstep(lineWidth*.42,lineWidth,max(0.0,abs(vUv.y-y-bend))/max(.15,taper)))*taper;',
'ink=max(ink,stroke);}',
'float edge=smoothstep(0.0,.08,vUv.x)*(1.0-smoothstep(.92,1.0,vUv.x))*smoothstep(0.0,.06,vUv.y)*(1.0-smoothstep(.94,1.0,vUv.y));',
'gl_FragColor=vec4(tint,ink*edge*opacity);',
'#include <encodings_fragment>',
'}'].join('\n');
function refractionFragment(mode){
 // Low: one displaced scene-color lookup. Medium adds a second ripple/turbulence
 // calculation. High adds two chromatic lookups, still one scene capture.
 const high=mode==='heavy',medium=mode==='medium'||high,pulse=mode==='pulse';
 return [
 'varying vec2 vUv;uniform sampler2D sceneColor,sceneDepth;uniform vec2 resolution,direction;',
 'uniform float age,strength,ringWidth,turbulence,chromatic,opacity;',
 'void main(){vec2 screen=gl_FragCoord.xy/resolution;vec2 p=vUv*2.0-1.0;',
 'float depth=texture2D(sceneDepth,screen).x;if(gl_FragCoord.z>depth+.00015)discard;',
 pulse?'float r=length(p);float edge=r-(.18+.64*age);vec2 normal=p/max(.001,r);':
 medium?'float r=length(vec2(p.x*.8,p.y*1.24));float edge=r-(.22+.58*age);vec2 normal=normalize(vec2(p.x*.8,p.y*1.24)+vec2(.0001));':
 'float r=length(p);float edge=r-(.2+.62*age);vec2 normal=p/max(.001,r);',
 'float scaledEdge=edge/max(.015,ringWidth);float wave=sin(scaledEdge*3.14159)*exp(-scaledEdge*scaledEdge*2.4);',
 medium?'float wake=(edge+.17)*5.0;wave+=.38*sin((edge+.17)*21.0)*exp(-wake*wake)*sin(p.y*17.0+age*10.0)*turbulence;':'',
 'float boundary=1.0-smoothstep(.82,1.0,length(p));',
 medium?'boundary*=smoothstep(-.75,.15,p.x);normal=normalize(normal+vec2(.55,0.0));':'',
 'vec2 rotated=vec2(normal.x*direction.x-normal.y*direction.y,normal.x*direction.y+normal.y*direction.x);',
 'vec2 shift=rotated*wave*strength*opacity*boundary/resolution;',
 'vec2 uv=clamp(screen+shift,vec2(.001),vec2(.999));',
 high?'vec3 c=vec3(texture2D(sceneColor,clamp(uv+shift*chromatic,vec2(.001),vec2(.999))).r,texture2D(sceneColor,uv).g,texture2D(sceneColor,clamp(uv-shift*chromatic,vec2(.001),vec2(.999))).b);':'vec3 c=texture2D(sceneColor,uv).rgb;',
 'float mask=smoothstep(.008,.12,abs(wave))*boundary;if(mask<.005)discard;',
 'gl_FragColor=vec4(c,mask);',
 '#include <encodings_fragment>',
 '}'].join('\n');
}
function create(T,renderer,scene){
 const distortionScene=new T.Scene(),copyScene=new T.Scene(),copyCamera=new T.Camera(),geometry=new T.PlaneGeometry(1,1); // Shared quad geometry.
 const depthSupported=!!(renderer.capabilities?.isWebGL2||renderer.extensions?.has?.('WEBGL_depth_texture'));
 const resolution=new T.Vector2(1,1),size=new T.Vector2(),active=new Set(),orientations=new Set(); // Capture is lazy; wind-only previews never allocate a target.
 let capture=null,copyMaterial=null,copyMesh=null,disposed=false,last={captures:0,draws:0,samples:0,width:0,height:0};
 function ensureCapture(){
   if(!depthSupported)throw Error('Real refraction requires depth-texture support; wind lines remain available.');
   renderer.getDrawingBufferSize(size);
   const w=Math.max(1,size.x|0),h=Math.max(1,size.y|0);
   if(!capture){
     capture=new T.WebGLRenderTarget(w,h,{minFilter:T.LinearFilter,magFilter:T.LinearFilter,depthBuffer:true,stencilBuffer:false});
     capture.depthTexture=new T.DepthTexture(w,h);capture.depthTexture.minFilter=T.NearestFilter;capture.depthTexture.magFilter=T.NearestFilter;
     copyMaterial=new T.ShaderMaterial({uniforms:{sceneColor:{value:capture.texture}},vertexShader:copyVertex,fragmentShader:copyFragment,depthTest:false,depthWrite:false,toneMapped:false});
     copyMesh=new T.Mesh(geometry,copyMaterial);copyMesh.frustumCulled=false;copyScene.add(copyMesh);
   }else if(capture.width!==w||capture.height!==h)capture.setSize(w,h);
   resolution.set(w,h);return capture;
 }
 function resolve(value,out){
   if(value?.getWorldPosition)return !!value.getWorldPosition(out);
   if(Array.isArray(value)){out.set(...value);return true;}
   if(value&&Number.isFinite(value.x)){out.copy(value);return true;}return false;
 }
 function layer(root,l,options,anchorValue,targetValue,sampleCurve){
   if(disposed)throw Error('Wind context already disposed.');
   const refract=l.type==='refraction',mode=l.windMode;
   if(refract&&!depthSupported)throw Error('This device cannot sample scene depth for refraction.');
   const u={age:{value:0},clock:{value:0},opacity:{value:0},lineCount:{value:l.lineCount},lineLength:{value:l.lineLength},curvature:{value:l.curvature},lineWidth:{value:l.lineWidth},scroll:{value:l.scroll},tint:{value:new T.Color(l.colorA)},sceneColor:{value:null},sceneDepth:{value:null},resolution:{value:resolution},direction:{value:new T.Vector2(1,0)},strength:{value:l.distortionStrength},ringWidth:{value:l.ringWidth},turbulence:{value:l.turbulence},chromatic:{value:l.chromatic}};
   const mat=new T.ShaderMaterial({uniforms:u,vertexShader:vertex,fragmentShader:refract?refractionFragment(mode):windFragment,transparent:true,depthTest:!refract,depthWrite:false,side:T.DoubleSide,toneMapped:false});
   const mesh=new T.Mesh(geometry,mat);mesh.name='particle_'+l.type;mesh.visible=false;mesh.frustumCulled=false;mesh.raycast=()=>{};mesh.userData.noOutline=true;mesh.userData.hobunjiNoOutline=true;mesh.userData.particleCompositor=true;
   (refract?distortionScene:root).add(mesh);if(refract)active.add(mesh);
   const origin=new T.Vector3(),dest=new T.Vector3(),dir=new T.Vector3(),viewDir=new T.Vector3(),offset=new T.Vector3(...l.offset),q=new T.Quaternion(),rootQ=new T.Quaternion(),axis=new T.Vector3(0,0,1);
   const theta=l.windDirection*Math.PI/180;let captured=false,previous=-1,retired=false;
   function orient(camera){
     if(!mesh.visible||!camera)return;
     camera.getWorldQuaternion(q);viewDir.copy(dir).applyQuaternion(rootQ.copy(q).invert());
     const angle=Math.atan2(viewDir.y,viewDir.x);u.direction.value.set(Math.cos(angle),Math.sin(angle));
     if(!refract){root.getWorldQuaternion(rootQ);q.premultiply(rootQ.invert());}
     mesh.quaternion.copy(q).multiply(rootQ.setFromAxisAngle(axis,angle));
   }
   orientations.add(orient);
   function update(dt,phase,camera){
     const elapsed=phase-l.start,total=l.duration+l.life;
     if(phase<previous)captured=false;previous=phase;
     if(retired||!camera||elapsed<0||elapsed>=total){mesh.visible=false;return 0;}
     if(!captured||l.space==='attached'){
       if(!resolve(anchorValue,origin)){mesh.visible=false;return 0;}
       if(l.windDirectionMode==='target'&&resolve(targetValue,dest)){dir.subVectors(dest,origin);dir.y=0;if(dir.lengthSq()<1e-8)dir.set(Math.cos(theta),0,Math.sin(theta));else dir.normalize();}
       else dir.set(Math.cos(theta),0,Math.sin(theta));
       origin.add(offset);captured=true;
     }
     const age=Math.min(1,elapsed/total);
     // World-space travel is independent of the orbit camera; the quad is
     // aligned to the projected flow so streaks point in the selected direction.
     mesh.position.copy(origin).addScaledVector(dir,l.speed*elapsed);
     if(!refract)root.worldToLocal(mesh.position);
     const scale=l.size*Math.max(.01,sampleCurve(l.sizeCurve,age));
     mesh.scale.set(scale*l.stretch,scale,1);
     u.age.value=age;u.clock.value=elapsed;u.opacity.value=l.opacity*sampleCurve(l.opacityCurve,age);
     mesh.visible=u.opacity.value>.001;return mesh.visible?1:0;
   }
   return {update,dispose(){if(retired)return;retired=true;active.delete(mesh);orientations.delete(orient);mesh.parent?.remove(mesh);mat.dispose();}};
 }
 function render(camera){
   if(orientations.size){camera.updateWorldMatrix(true,false);for(const orient of orientations)orient(camera);}
   const previousTarget=renderer.getRenderTarget(),previousClear=renderer.autoClear,previousReset=renderer.info.autoReset;
   let count=0,samples=0;
   for(const mesh of active)if(mesh.visible){count++;samples+=mesh.material.fragmentShader.includes('uv+shift*chromatic')?3:1;}
   last={captures:0,draws:0,samples:0,width:0,height:0};
   if(!count){renderer.render(scene,camera);return;}
   const rt=ensureCapture();
   try{
     renderer.info.autoReset=false;renderer.info.reset();renderer.autoClear=true;
     renderer.setRenderTarget(rt);renderer.render(scene,camera);
     for(const mesh of active)if(mesh.visible){mesh.material.uniforms.sceneColor.value=rt.texture;mesh.material.uniforms.sceneDepth.value=rt.depthTexture;mesh.material.uniforms.resolution.value=resolution;}
     renderer.setRenderTarget(previousTarget);renderer.render(copyScene,copyCamera);
     renderer.autoClear=false;renderer.render(distortionScene,camera);
     last={captures:1,draws:1+count,samples,width:rt.width,height:rt.height};
   }finally{renderer.setRenderTarget(previousTarget);renderer.autoClear=previousClear;renderer.info.autoReset=previousReset;}
 }
 return Object.freeze({layer,render,canRefraction:depthSupported,registerRefractionMesh(mesh){if(!depthSupported)throw Error('Scene depth unavailable');distortionScene.add(mesh);active.add(mesh);return ()=>{active.delete(mesh);mesh.parent?.remove(mesh);};},debugSnapshot:()=>({...last,depthSupported}),dispose(){if(disposed)return;disposed=true;capture?.dispose();copyMaterial?.dispose();geometry.dispose();}});
}
global.ParticleWindEffects=Object.freeze({create,refractionFragment,windFragment});
})(window);
