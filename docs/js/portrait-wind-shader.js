// One GPU UV deformation on an assembled portrait. Masks are baked/uploaded only on appearance changes.
(function(root){
'use strict';
const M=root.HobunjiPortraitWindMask;
const bindings=new WeakMap(),installed=new WeakSet(),sharedFields=new WeakMap(); // Texture identity owns the matching flexibility texture, including clone/replay materials.
const frame={x:0,z:0,time:0,strength:0,active:false}; // One atmospheric sample per world frame.
const stats={uploads:0,disposals:0,activeBindings:0,backendWebGL:0,backendWebGPU:0,error:null};
const MAX_UV_SHIFT=0.028,MAX_WIND=2,EDGE_MARGIN=1; // Maximum nominal displacement (portrait UV units) and rigid-edge falloff in source pixels.
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
function projectWind(x,z,rightX,rightY,rightZ,repeatX=1){
  const length=Math.hypot(rightX,rightY,rightZ);
  return length>1e-8?(x*rightX+z*rightZ)/length*(repeatX<0?-1:1):0;
}
// A bounded flutter travels through the whole composite, rather than restarting on every garment.
function offset(u,v,time,signedWind,flex){
  const wind=clamp(signedWind,-MAX_WIND,MAX_WIND),amount=Math.sign(wind)*MAX_UV_SHIFT*Math.min(Math.abs(wind),MAX_WIND*clamp(flex,0,1));
  const gust=.54+.28*Math.sin(time*1.45)+.18*Math.sin(time*.63+1.7);
  const wave=.78+.17*Math.sin(time*2.2+v*8+u*3)+.05*Math.sin(time*9.1+v*19-u*7);
  return [amount*gust*wave,Math.abs(amount)*gust*.13*Math.sin(time*2.8+u*7-v*4)];
}
// The identical equations used by the runtime WebGL shader and the authoring preview.
const GLSL_OFFSET=`
vec2 hobunjiWindOffset(vec2 p,float t,float w,float flexibility){
  float amount=0.028*sign(w)*min(min(abs(w),2.0),2.0*clamp(flexibility,0.0,1.0));
  float gust=0.54+0.28*sin(t*1.45)+0.18*sin(t*0.63+1.7);
  float wave=0.78+0.17*sin(t*2.2+p.y*8.0+p.x*3.0)+0.05*sin(t*9.1+p.y*19.0-p.x*7.0);
  return vec2(amount*gust*wave,abs(amount)*gust*0.13*sin(t*2.8+p.x*7.0-p.y*4.0));
}
vec2 hobunjiWindUV(sampler2D field,vec2 p,float t,float w){
  float flexibility=texture2D(field,p).a;
  // The baked distance field limits the displacement to less than the
  // distance to a solid pixel, even at maximum wind. Only one mask lookup.
  return p-hobunjiWindOffset(p,t,w,flexibility);
}
`;
function buildFlexibility(rgba,width,height){
  if(!M)throw Error('Portrait wind mask core unavailable');
  const inverse=new Uint8Array(width*height);
  for(let i=0;i<inverse.length;i++)inverse[i]=rgba[i*4+3]>M.ALPHA_THRESHOLD?0:255;
  const distance=M.distanceSquared(inverse,width,height);
  const result=new Uint8ClampedArray(width*height*4);
  // Transparent space is allowed to receive moving edges, but solid pixels remain exactly fixed.
  const limit=Math.max(1,MAX_UV_SHIFT*MAX_WIND*Math.max(width,height)*1.15); // Conservative bound on 2D displacement, including vertical flutter.
  for(let i=0;i<inverse.length;i++){
    const t=clamp((Math.sqrt(distance[i])-EDGE_MARGIN)/limit,0,1),a=Math.floor(255*t);
    result[i*4]=result[i*4+1]=result[i*4+2]=255;result[i*4+3]=a;
  }
  return result;
}
function disposeBinding(map){
  const record=bindings.get(map);
  if(record?.field){
    const entry=record.entry;stats.activeBindings--;
    if(--entry.refs===0){entry.texture.dispose();entry.owner[entry.slot]=null;stats.disposals++;}
  }
  if(record){record.field=null;record.entry=null;record.source=null;}
}
function syncTexture(THREE,map,source,flipX=false){
  if(!THREE||!map)return;
  const metadata=source?.hobunjiPortraitWindRigidity;
  const mask=metadata?.logicalCanvas||metadata?.canvas||null; // Native logical portrait resolution is enough; no full-resolution distance transform.
  let record=bindings.get(map);
  if(!record){
    record={source:null,field:null,entry:null,flipX};bindings.set(map,record);
    map.addEventListener?.('dispose',()=>{disposeBinding(map);bindings.delete(map);});
  }
  if(record.source===mask&&record.flipX===flipX)return;
  disposeBinding(map);record.flipX=flipX;
  if(!mask)return;
  try{
    let owner=sharedFields.get(mask);if(!owner){owner=[null,null];sharedFields.set(mask,owner);}
    const slot=flipX?1:0;
    if(owner[slot]){const entry=owner[slot];entry.refs++;record.source=mask;record.field=entry.texture;record.entry=entry;stats.activeBindings++;return;}
    const canvas=root.document.createElement('canvas');canvas.width=mask.width;canvas.height=mask.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.imageSmoothingEnabled=false;
    if(flipX){ctx.translate(canvas.width,0);ctx.scale(-1,1);}
    ctx.drawImage(mask,0,0);ctx.setTransform(1,0,0,1,0,0);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    pixels.data.set(buildFlexibility(pixels.data,canvas.width,canvas.height));ctx.putImageData(pixels,0,0);
    const field=new THREE.CanvasTexture(canvas);
    field.name='portrait_wind_flexibility';field.generateMipmaps=false;field.minFilter=field.magFilter=THREE.LinearFilter;
    field.wrapS=field.wrapT=THREE.ClampToEdgeWrapping;field.needsUpdate=true;
    const entry={texture:field,refs:1,owner,slot};owner[slot]=entry;
    record.source=mask;record.field=field;record.entry=entry;stats.uploads++;stats.activeBindings++;stats.error=null;
  }catch(error){stats.error=String(error?.message||error);}
}
function fieldFor(map){return bindings.get(map)?.field||null;}
function signedFor(object,map){
  const m=object?.matrixWorld?.elements;
  return frame.active&&m&&fieldFor(map)?projectWind(frame.x,frame.z,m[0],m[1],m[2],map?.repeat?.x):0;
}
function isOutdoor(deps,area){
  if(!area||area==='interior'||deps?._isBuildingArea?.(area))return false;
  return area==='farm'||area==='town'||area==='map_hobunji_town'||!!deps?._isZoneArea?.(area)||!!deps?.isZoneArea?.(area)||['map_western_slope','map_northern_cliffs','map_southern_cloud_forest','map_opening_cloud_forest','map_eastern_mire'].includes(area);
}
function sampleWorld(){
  if(!stats.activeBindings)return;
  const deps=root.WeatherFX?.getProjection?.(),area=deps?.getCurrentArea?.();
  const weather=root.WeatherWind;
  frame.active=!!(stats.activeBindings&&weather&&isOutdoor(deps,area));
  frame.time=(root.performance?.now?.()||0)/1000;
  frame.strength=frame.active?weather.strengthForArea(area,deps.calendar,frame.time):0;
  const angle=frame.active?weather.directionForArea(area,frame.time):0;
  frame.x=Math.cos(angle)*frame.strength;frame.z=Math.sin(angle)*frame.strength;
}
function endWorld(){frame.active=false;frame.x=frame.z=frame.strength=0;}
root.RenderHooks?.register({id:'portrait-wind-sample',owner:'portrait-wind-shader.js',scope:'frame',order:20,appliesTo:ctx=>!!ctx.worldScene,before:sampleWorld,after:endWorld});
let fallback=null; // A shared neutral sampler keeps inactive material uniforms valid.
function neutral(THREE){
  if(!fallback){fallback=new THREE.DataTexture(new Uint8Array([255,255,255,0]),1,1);fallback.minFilter=fallback.magFilter=THREE.LinearFilter;fallback.needsUpdate=true;}
  return fallback;
}
function install(THREE,material){
  if(!material||!bindings.has(material.map)||installed.has(material)||!root.HobunjiPortraitWindRuntime)return material;
  installed.add(material);
  const previousCompile=material.onBeforeCompile,previousKey=material.customProgramCacheKey;
  // Uniform getters follow the *current* map on clones, and the shared frame sample.
  material.onBeforeCompile=function portraitWindCompile(shader,renderer){
    previousCompile?.call(this,shader,renderer);
    const owner=this,chunk=THREE.ShaderChunk?.map_fragment;
    if(!chunk||!shader.fragmentShader.includes('#include <map_fragment>'))return;
    const uv=/\bvMapUv\b/.test(chunk)?'vMapUv':'vUv';
    const wind=new THREE.Vector2();
    shader.uniforms.hobunjiWindWorld={get value(){return wind.set(frame.x,frame.z);}};
    shader.uniforms.hobunjiWindTime={get value(){return frame.time;}};
    shader.uniforms.hobunjiWindRepeat={get value(){return owner.map?.repeat?.x<0?-1:1;}};
    shader.uniforms.hobunjiWindEnabled={get value(){return frame.active&&fieldFor(owner.map)?1:0;}};
    shader.uniforms.hobunjiWindField={get value(){return fieldFor(owner.map)||neutral(THREE);}};
    shader.vertexShader='uniform vec2 hobunjiWindWorld;\nuniform float hobunjiWindRepeat;\nvarying float hobunjiWindSigned;\n'+shader.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
      hobunjiWindSigned=dot(normalize(modelMatrix[0].xyz).xz,hobunjiWindWorld)*hobunjiWindRepeat;`);
    shader.fragmentShader='uniform sampler2D hobunjiWindField;\nuniform float hobunjiWindTime;\nuniform float hobunjiWindEnabled;\nvarying float hobunjiWindSigned;\n'+GLSL_OFFSET+shader.fragmentShader.replace('#include <map_fragment>',`
      #ifdef USE_MAP
      vec2 hobunjiSampleUV=${uv};
      if(hobunjiWindEnabled>0.5&&abs(hobunjiWindSigned)>0.0001){
        hobunjiSampleUV=hobunjiWindUV(hobunjiWindField,hobunjiSampleUV,hobunjiWindTime,hobunjiWindSigned);
        if(any(lessThan(hobunjiSampleUV,vec2(0.0)))||any(greaterThan(hobunjiSampleUV,vec2(1.0))))discard;
      }
      #endif
      ${chunk.replace(new RegExp('\\b'+uv+'\\b','g'),'hobunjiSampleUV')}
    `);
    stats.backendWebGL++;
  };
  material.customProgramCacheKey=function portraitWindKey(){return (previousKey?.call(this)||'')+'|portrait-wind-uv-v1';};
  const ports=root.HobunjiNodePorts;
  ports?.extend(material,'setupDiffuseColor','portrait-wind-uv-v1',function portraitWindNode(builder,base){
    if(!this.map||this.colorNode)return base();
    const T=THREE.TSL,{Fn,If,vec2,vec4,sin,abs,min,sign,materialReference}=T;
    const p=ports.drawnMapUv(),map=ports.drawnMap();
    const field=ports.textureFromDrawn(({material:drawn})=>fieldFor(drawn.map)||neutral(THREE));
    const wind=ports.fromDrawn(0,({object,material:drawn})=>signedFor(object,drawn.map));
    const time=ports.fromDrawn(0,()=>frame.time);
    const move=(coord,flex)=>{
      const amount=sign(wind).mul(.028).mul(min(min(abs(wind),2),flex.mul(2)));
      const gust=sin(time.mul(1.45)).mul(.28).add(sin(time.mul(.63).add(1.7)).mul(.18)).add(.54);
      const wave=sin(time.mul(2.2).add(coord.y.mul(8)).add(coord.x.mul(3))).mul(.17).add(sin(time.mul(9.1).add(coord.y.mul(19)).sub(coord.x.mul(7))).mul(.05)).add(.78);
      return vec2(amount.mul(gust).mul(wave),abs(amount).mul(gust).mul(.13).mul(sin(time.mul(2.8).add(coord.x.mul(7)).sub(coord.y.mul(4)))));
    };
    this.colorNode=Fn(()=>{
      const coord=p.toVar(),sampleUV=coord.toVar();
      If(abs(wind).greaterThan(.0001),()=>sampleUV.assign(coord.sub(move(coord,field.sample(coord).a))));
      const result=map.sample(sampleUV).toVar();
      If(abs(wind).greaterThan(.0001).and(sampleUV.x.lessThan(0).or(sampleUV.x.greaterThan(1)).or(sampleUV.y.lessThan(0)).or(sampleUV.y.greaterThan(1))),()=>result.assign(vec4(0)));
      return vec4(materialReference('color','color'),1).mul(result);
    })();
    stats.backendWebGPU++;return base();
  });
  const clone=material.clone;
  if(typeof clone==='function')material.clone=function portraitWindClone(){return install(THREE,clone.call(this));};
  return material;
}
const api=Object.freeze({syncTexture,install,fieldFor,buildFlexibility,projectWind,offset,GLSL_OFFSET,getDebugState:()=>({...stats,wind:{...frame}})});
if(typeof module==='object'&&module.exports)module.exports=api;else root.HobunjiPortraitWindShader=api;
})(typeof globalThis==='object'?globalThis:this);
