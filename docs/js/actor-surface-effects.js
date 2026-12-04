// Canonical planar skin painting and seeded A→B ink reveal; immutable textures, scalar buildup.
(function(global){
'use strict';
  function noise(x,y,seed){
    let h=Math.imul(x+1,374761393)^Math.imul(y+1,668265263)^seed; // Deterministic portrait grain.
    h=Math.imul(h^(h>>>13),1274126177);return ((h^(h>>>16))>>>0)/4294967295;
  }
  function coarseRuinTexture(w,h,seed){
    const cell=Math.max(4,Math.round(Math.min(w,h)/14)),cols=Math.ceil(w/cell)+1,rows=Math.ceil(h/cell)+1; // Low-frequency texture samples, computed once per baked canvas.
    const grid=new Float32Array(cols*rows);
    for(let y=0;y<rows;y++)for(let x=0;x<cols;x++)grid[y*cols+x]=noise(x,y,seed);
    return (x,y)=>{
      const gx=x/cell,gy=y/cell,ix=Math.floor(gx),iy=Math.floor(gy);let u=gx-ix,v=gy-iy;
      u=u*u*(3-2*u);v=v*v*(3-2*v); // Smooth patches instead of a visible square grid or fine-grained speckling.
      const i=iy*cols+ix,a=grid[i]*(1-u)+grid[i+1]*u,b=grid[i+cols]*(1-u)+grid[i+cols+1]*u;
      return a*(1-v)+b*v;
    };
  }
  function ruinInkMask(data,w,h){
    const ink=new Uint8Array(w*h); // Protect only actual black/near-black source texels, not their neighboring colored pixels.
    for(let p=0;p<ink.length;p++){
      const i=p*4;
      if(data[i+3]&&Math.max(data[i],data[i+1],data[i+2])<=32)ink[p]=1;
    }
    return ink;
  }
  function paintRuinPixels(roster,data,w,h,overlay=null,sharedMask=null){
    const theme=roster.ruinSkeletonTheme,seed=roster.ruinSkeletonSeed; // The same immutable source mask protects portraits and pants.
    const ink=ruinInkMask(data,w,h),coarse=theme==='kanthic'?null:coarseRuinTexture(w,h,seed);
    let mask=null,outline=null;
    if(theme==='kanthic'){
      if(!overlay)throw new Error('Oil texture unavailable');
      const eligible=new Uint8Array(w*h);
      for(let p=0;p<eligible.length;p++)eligible[p]=data[p*4+3]?1:0; // Let a patch cross original ink; final compositing gives authored ink priority.
      const metal=global.ToolMetalRecolor;
      mask=sharedMask?new Uint8Array(sharedMask):metal?.buildOxidationMask?.(eligible,w,h,.45,{seed,blotchCount:6,separateBlotches:true,looseBlotches:true});
      if(!mask||!metal?.buildOxidationOutlineMask)throw new Error('Verdigris mask/outline unavailable');
      for(let p=0;p<mask.length;p++)if(!eligible[p])mask[p]=0;
      outline=metal.buildOxidationOutlineMask(mask,eligible,w,h,3); // Actual verdigris outward ink boundary, not an imitation.
    }
    for(let p=0;p<w*h;p++){
      const i=p*4;
      if(!data[i+3]||ink[p])continue; // Original ink wins, including semitransparent black; no unpainted halo.
      if(theme==='kanthic'){
        if(outline[p]){data[i]=data[i+1]=data[i+2]=0;continue;} // Exact authored-style black; preserve original alpha.
        if(!mask[p])continue;
        const a=overlay[i+3]/255*.85; // Darkened oil at 85% opacity; solid black contours remain unchanged.
        for(let c=0;c<3;c++)data[i+c]=data[i+c]*(1-a)+overlay[i+c]*.55*a;
      }else{
        const x=p%w,y=Math.floor(p/w),broad=coarse(x,y); // Smooth broad patches, no per-pixel grain.
        if(theme==='hronal'){
          const gray=(data[i]*.25+data[i+1]*.6+data[i+2]*.15)*(.22+broad*.14); // Charcoal is a 70% opacity layer over original color.
          data[i]=data[i]*.3+Math.min(data[i],gray)*.7;data[i+1]=data[i+1]*.3+Math.min(data[i+1],gray*.85)*.7;data[i+2]=data[i+2]*.3+Math.min(data[i+2],gray*.75)*.7;
        }else if(theme==='tothal'){
          const sheen=.29+.26*broad; // Coarse frost sheen, without pixel noise.
          data[i]=data[i]*(1-sheen)+183*sheen;data[i+1]=data[i+1]*(1-sheen)+224*sheen;data[i+2]=data[i+2]*(1-sheen)+249*sheen;
        }
      }
    }
    return mask;
  }

function ranks(a,b,w,h){
  const n=w*h;if(a.length!==n||b.length!==n)throw Error('Masks must share pixel coordinates');
  const rank=new Uint8Array(n),seen=new Uint8Array(n),distance=new Int32Array(n),near=new Int32Array(n),queue=new Int32Array(n),region=new Int32Array(n);near.fill(-1);distance.fill(-1);
  let tail=0;for(let p=0;p<n;p++)if(a[p]){near[p]=0;queue[tail++]=p;}
  // Unrestricted distance is used ONLY to select a fallback seed for an unseeded B island.
  function neighbors(p,fn){const x=p%w;if(x)fn(p-1);if(x+1<w)fn(p+1);if(p>=w)fn(p-w);if(p+w<n)fn(p+w);}
  for(let i=0;i<tail;i++){const p=queue[i];neighbors(p,q=>{if(near[q]<0){near[q]=near[p]+1;queue[tail++]=q;}});}
  let islands=0,unseeded=0,clipped=0;for(let p=0;p<n;p++)if(a[p]&&!b[p])clipped++;
  for(let p=0;p<n;p++){
    if(!b[p]||seen[p])continue;islands++;let count=1;region[0]=p;seen[p]=1;let seeds=0,best=p;
    for(let i=0;i<count;i++){const q=region[i];if(a[q]){distance[q]=0;queue[seeds++]=q;}if(near[q]>=0&&(near[best]<0||near[q]<near[best]))best=q;
      neighbors(q,k=>{if(b[k]&&!seen[k]){seen[k]=1;region[count++]=k;}});
    }
    if(!seeds){unseeded++;distance[best]=0;queue[seeds++]=best;}
    // Multi-source geodesic flood: a pool grows in its own B region, never across a transparent gap.
    let used=seeds,max=0;for(let i=0;i<used;i++){const q=queue[i];neighbors(q,k=>{if(b[k]&&distance[k]<0){distance[k]=distance[q]+1;max=Math.max(max,distance[k]);queue[used++]=k;}});}
    for(let i=0;i<count;i++){const q=region[i];rank[q]=distance[q]===0?1:1+Math.ceil(253*distance[q]/Math.max(1,max));}
  }
  return {rank,islands,unseeded,clipped};
}
const REGIONS=['portrait','leftHand','rightHand','leftFoot','rightFoot'];
const num=(v,d,min,max)=>Number.isFinite(Number(v))?Math.max(min,Math.min(max,Number(v))):d;
const png=v=>typeof v==='string'&&v.length<1500000&&(/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(v)||(/^assets\/[\w./ -]+\.png$/i.test(v)&&!v.includes('..')))?v:'';
const color=(v,d)=>/^#[0-9a-f]{6}$/i.test(v||'')?v:d;
function normalize(r={}){
  return {name:String(r.name||'Ink surface').slice(0,80),enabled:r.enabled!==false,mode:['frost','burn','reveal'].includes(r.mode)?r.mode:'reveal',regions:[...new Set((Array.isArray(r.regions)?r.regions:['portrait']).filter(x=>REGIONS.includes(x)))],maskA:png(r.maskA),maskB:png(r.maskB),overlay:png(r.overlay),color:color(r.color,'#a82b35'),ink:color(r.ink,'#000000'),outline:Math.round(num(r.outline,1,0,5)),opacity:num(r.opacity,.85,0,1),brightness:num(r.brightness,1,0,2),seed:Math.round(num(r.seed,17,0,4294967295)),shape:r.shape==='blotches'?'blotches':'strips',coverage:num(r.coverage,.45,0,1),strips:(Array.isArray(r.strips)?r.strips:[]).slice(0,16).map(s=>({x:num(s.x,.5,0,1),y:num(s.y,.5,0,1),length:num(s.length,.24,.02,1),width:num(s.width,.012,.002,.15),angle:num(s.angle,-35,-180,180)}))};
}
function maskDefaults(eligible,w,h,r){
  const b=new Uint8Array(w*h),a=new Uint8Array(w*h);let left=w,right=0,top=h,bottom=0;
  for(let p=0;p<b.length;p++)if(eligible[p]){const x=p%w,y=Math.floor(p/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
  if(right<=left||bottom<=top)return {a,b};const span=Math.min(right-left,bottom-top);
  if(r.mode!=='reveal'){b.set(eligible);const y=Math.floor((top+bottom)/2);for(let x=left;x<=right;x++)if(b[y*w+x])a[y*w+x]=1;return {a,b};}
  if(r.shape==='blotches'){b.set(global.ToolMetalRecolor.buildOxidationMask(eligible,w,h,r.coverage,{seed:r.seed,blotchCount:6,separateBlotches:true,looseBlotches:true}));return {a,b};}
  const strips=r.strips.length?r.strips:[{x:.32,y:.48,length:.24,width:.012,angle:-35},{x:.54,y:.63,length:.23,width:.012,angle:-42},{x:.69,y:.78,length:.16,width:.01,angle:-28}];
  for(const [j,s] of strips.entries()){
    const cx=left+(right-left)*s.x,cy=top+(bottom-top)*s.y,rad=s.angle*Math.PI/180,dx=Math.cos(rad),dy=Math.sin(rad),half=Math.max(2,span*s.length/2),width=Math.max(.65,span*s.width);
    for(let y=Math.max(0,Math.floor(cy-half-width*3));y<=Math.min(h-1,Math.ceil(cy+half+width*3));y++)for(let x=Math.max(0,Math.floor(cx-half-width*3));x<=Math.min(w-1,Math.ceil(cx+half+width*3));x++){
      const p=y*w+x;if(!eligible[p])continue;const u=(x-cx)*dx+(y-cy)*dy,v=-(x-cx)*dy+(y-cy)*dx;
      if(Math.abs(u)<=half&&Math.abs(v-(noise(Math.floor(u/2),j,r.seed)-.5)*width*.7)<=width*Math.max(.2,1-Math.abs(u)/half)){b[p]=1;if(Math.abs(u)<Math.max(1,half*.12))a[p]=1;}
    }
  }return {a,b};
}
function bakePixels(source,w,h,raw,aInput=null,bInput=null,overlay=null){
  const r=normalize(raw),eligible=new Uint8Array(w*h),ink=ruinInkMask(source,w,h),data=new Uint8Array(source);
  for(let p=0;p<eligible.length;p++)eligible[p]=source[p*4+3]?1:0;
  const defaults=maskDefaults(eligible,w,h,r),a=aInput||defaults.a,b=new Uint8Array(bInput||defaults.b);
  for(let p=0;p<b.length;p++)if(!eligible[p])b[p]=0;
  const growth=ranks(a,b,w,h),rank=growth.rank;
  if(r.mode!=='reveal')paintRuinPixels({ruinSkeletonTheme:r.mode==='frost'?'tothal':'hronal',ruinSkeletonSeed:r.seed},data,w,h);
  const outline=r.mode==='reveal'&&r.outline?global.ToolMetalRecolor.buildOxidationOutlineMask(b,eligible,w,h,r.outline):null;
  const rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)),fill=rgb(r.color),edge=rgb(r.ink);
  for(let p=0;p<b.length;p++){
    const i=p*4;let level=rank[p];
    if(eligible[p]&&!ink[p]&&outline?.[p]){
      let best=255;const x=p%w,y=Math.floor(p/w);
      for(let yy=Math.max(0,y-r.outline-1);yy<=Math.min(h-1,y+r.outline+1);yy++)for(let xx=Math.max(0,x-r.outline-1);xx<=Math.min(w-1,x+r.outline+1);xx++){const v=rank[yy*w+xx];if(v)best=Math.min(best,v);}
      if(best<255){level=best;for(let c=0;c<3;c++)data[i+c]=edge[c];}
    }else if(level&&r.mode==='reveal'){const alpha=r.opacity*(overlay?overlay[i+3]/255:1);for(let c=0;c<3;c++)data[i+c]=source[i+c]*(1-alpha)+(overlay?overlay[i+c]:fill[c])*r.brightness*alpha;}
    data[i+3]=eligible[p]&&!ink[p]?level:0;
  }return {...growth,data};
}
const decoded=new Map(),cache=new WeakMap(),bindings=new WeakMap();let baked=0,lastError='',lastGrowth=null;
function image(path,base){if(!path)return Promise.resolve(null);const url=path.startsWith('data:')?path:new URL(path,base).href;if(decoded.has(url))return decoded.get(url);const promise=new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>i.width<=2048&&i.height<=2048?resolve(i):reject(Error('PNG exceeds 2048 × 2048'));i.onerror=()=>reject(Error('Unable to load surface PNG'));i.src=url;}).catch(e=>{decoded.delete(url);throw e;});if(decoded.size>=12)decoded.delete(decoded.keys().next().value);decoded.set(url,promise);return promise;}
async function bake(map,r,base){
  const src=map.image,w=src?.naturalWidth||src?.width,h=src?.naturalHeight||src?.height;if(!w||!h||w>2048||h>2048)throw Error('Invalid skin texture');
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(src,0,0,w,h);const original=ctx.getImageData(0,0,w,h).data;
  const [A,B,overlay]=await Promise.all([image(r.maskA,base),image(r.maskB,base),image(r.overlay,base)]);
  function rgba(img){if(!img)return null;ctx.clearRect(0,0,w,h);ctx.imageSmoothingEnabled=false;ctx.drawImage(img,0,0,w,h);return ctx.getImageData(0,0,w,h).data;}
  function mask(img){const pixels=rgba(img);if(!pixels)return null;const out=new Uint8Array(w*h);for(let p=0;p<out.length;p++){const i=p*4;out[p]=pixels[i+3]>16&&Math.max(pixels[i],pixels[i+1],pixels[i+2])<64?1:0;}return out;}
  const result=bakePixels(original,w,h,r,mask(A),mask(B),rgba(overlay));lastGrowth={islands:result.islands,unseeded:result.unseeded,clipped:result.clipped};
  const T=global.THREE,texture=new T.DataTexture(result.data,w,h,T.RGBAFormat,T.UnsignedByteType);texture.flipY=map.flipY;texture.minFilter=T.NearestFilter;texture.magFilter=T.NearestFilter;texture.generateMipmaps=false;texture.needsUpdate=true;return texture;
}
async function acquire(map,r,base){let entries=cache.get(map);if(!entries){entries=new Map();cache.set(map,entries);}const key=JSON.stringify(r)+'|'+map.version+'|'+base;let e=entries.get(key);if(!e){e={refs:0,promise:bake(map,r,base)};entries.set(key,e);e.promise.then(()=>baked++,()=>{if(entries.get(key)===e)entries.delete(key);});}e.refs++;let texture;try{texture=await e.promise;}catch(err){e.refs--;throw err;}let released=false;return {texture,release(){if(released)return;released=true;if(--e.refs===0){texture.dispose();if(entries.get(key)===e)entries.delete(key);baked--;}}};}
function progress(amount){return amount>0?(Math.min(99,Math.max(1,amount))-1)/98:-1;}
function setBuildup(root,amount){const s=bindings.get(root);if(!s)return;s.amount=amount;for(const e of s.meshes.values())e.uniform.value=progress(amount);}
function clear(root){const s=bindings.get(root);if(!s)return;s.cancelled=true;for(const [mesh,e] of s.meshes){if(mesh.material===e.material)mesh.material=e.original;e.material.dispose();e.handle.release();}bindings.delete(root);}
async function apply(root,anatomy,raw,base,amount=99){
  if(!root||!anatomy)return;clear(root);const s={cancelled:false,amount,meshes:new Map()};bindings.set(root,s);
  const desired=new Map();for(const r of (raw||[]).map(normalize))if(r.enabled)for(const region of r.regions)anatomy.surfaceNode?.(region)?.traverse?.(mesh=>{if(mesh.isMesh&&!Array.isArray(mesh.material)&&mesh.material?.map?.image)desired.set(mesh,r);});
  await Promise.all([...desired].map(async ([mesh,r])=>{
    const original=mesh.material;let handle,material;try{handle=await acquire(original.map,r,base||document.baseURI);if(s.cancelled||mesh.material!==original){handle.release();return;}
      const uniform={value:progress(s.amount)},oldCompile=original.onBeforeCompile,oldKey=original.customProgramCacheKey?.call(original)||'';material=original.clone();
      material.onBeforeCompile=function(shader,renderer){
        oldCompile?.call(this,shader,renderer);shader.uniforms.hobunjiInkMap={value:handle.texture};shader.uniforms.hobunjiInkProgress=uniform;
        shader.fragmentShader='uniform sampler2D hobunjiInkMap; uniform float hobunjiInkProgress;\n'+shader.fragmentShader;
        const anchor='#include <map_fragment>';if(!shader.fragmentShader.includes(anchor)){lastError='Skin shader missing map_fragment';return;}
        shader.fragmentShader=shader.fragmentShader.replace(anchor,'vec3 inkTint=diffuseColor.rgb;\n'+anchor+'\n#ifdef USE_MAP\nvec4 inkSample=texture2D(hobunjiInkMap,vUv);\nfloat inkRank=(inkSample.a*255.0-1.0)/253.0;\nfloat inkReveal=step(0.001,inkSample.a)*step(0.0,hobunjiInkProgress)*smoothstep(inkRank-0.02,inkRank+0.02,hobunjiInkProgress+0.02);\ndiffuseColor.rgb=mix(diffuseColor.rgb,mapTexelToLinear(vec4(inkSample.rgb,1.0)).rgb*inkTint,inkReveal);\n#endif');
      };material.customProgramCacheKey=()=>oldKey+'|actor-ink-rank-v1';material.needsUpdate=true;mesh.material=material;s.meshes.set(mesh,{original,material,handle,uniform});
    }catch(e){material?.dispose();handle?.release();lastError=String(e.message||e);throw e;}
  }));
}
global.ActorSurfaceEffects=Object.freeze({REGIONS,normalize,ranks,bakePixels,paintRuinPixels,progress,apply,clear,setBuildup,debugSnapshot:()=>({baked,lastError,lastGrowth})});
})(typeof window!=='undefined'?window:globalThis);
