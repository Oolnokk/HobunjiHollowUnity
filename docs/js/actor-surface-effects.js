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
  return {name:String(r.name||'Ink surface').slice(0,80),enabled:r.enabled!==false,statusId:typeof r.statusId==='string'?r.statusId:'',mode:['frost','burn','reveal'].includes(r.mode)?r.mode:'reveal',regions:[...new Set((Array.isArray(r.regions)?r.regions:['portrait']).filter(x=>REGIONS.includes(x)))],maskA:png(r.maskA),maskB:png(r.maskB),overlay:png(r.overlay),color:color(r.color,'#a82b35'),ink:color(r.ink,'#000000'),outline:Math.round(num(r.outline,r.mode==='frost'||r.mode==='burn'?0:1,0,5)),opacity:num(r.opacity,.85,0,1),brightness:num(r.brightness,1,0,2),seed:Math.round(num(r.seed,17,0,4294967295)),shape:r.shape==='blotches'?'blotches':'strips',coverage:num(r.coverage,.45,0,1),strips:(Array.isArray(r.strips)?r.strips:[]).slice(0,16).map(s=>({x:num(s.x,.5,0,1),y:num(s.y,.5,0,1),length:num(s.length,.24,.02,1),width:num(s.width,.012,.002,.15),angle:num(s.angle,-35,-180,180)}))};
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
// Exact squared-Euclidean nearest-site transform, in two separable passes.
// Destination sites are the initial overlapping pools, with one fallback per unseeded B island.
function nearestSites(sites,w,h){
  const n=w*h,dist=new Float64Array(n),owner=new Int32Array(n),out=new Int32Array(n);
  owner.fill(-1);out.fill(-1);dist.fill(Infinity);
  const max=Math.max(w,h),v=new Int32Array(max),z=new Float64Array(max+1);
  function line(length,get,write){
    let k=-1;
    for(let q=0;q<length;q++){
      const fq=get(q);if(!Number.isFinite(fq))continue;
      let edge=-Infinity;
      while(k>=0){const p=v[k];edge=((fq+q*q)-(get(p)+p*p))/(2*(q-p));if(edge>z[k])break;k--;}
      k++;v[k]=q;z[k]=k===0?-Infinity:edge;z[k+1]=Infinity;
    }
    if(k<0)return;let j=0;
    for(let q=0;q<length;q++){while(j<k&&z[j+1]<q)j++;const p=v[j];write(q,p,(q-p)*(q-p)+get(p));}
  }
  for(let y=0;y<h;y++){const row=y*w;line(w,x=>sites[row+x]?0:Infinity,(x,p,d)=>{dist[row+x]=d;owner[row+x]=row+p;});}
  for(let x=0;x<w;x++)line(h,y=>dist[y*w+x],(y,p)=>{out[y*w+x]=owner[p*w+x];});
  return out;
}
function planMorph(a,b,w,h){
  const growth=ranks(a,b,w,h),sites=Uint8Array.from(growth.rank,r=>r===1?1:0),nearest=nearestSites(sites,w,h),travel=[];
  for(let p=0;p<a.length;p++)if(a[p]&&!b[p]&&nearest[p]>=0)travel.push([p,nearest[p]]);
  return {...growth,travel};
}
function maskAt(a,b,w,h,plan,t){
  if(t<=0)return new Uint8Array(a);
  if(t>=1)return new Uint8Array(b);
  const mask=new Uint8Array(a.length),threshold=1+t*253;
  for(let p=0;p<b.length;p++)if(plan.rank[p]&&plan.rank[p]<=threshold)mask[p]=1;
  // Each A-only pixel moves continuously to its nearest seed. Overlap pools remain fixed.
  for(const [from,to] of plan.travel){const x=Math.round((from%w)*(1-t)+(to%w)*t),y=Math.round(Math.floor(from/w)*(1-t)+Math.floor(to/w)*t);mask[y*w+x]=1;}
  // No destination exists for an empty B: fade/remove the source pixels, rather than inventing a pool.
  if(!plan.islands)for(let p=0;p<a.length;p++)if(a[p]&&noise(p%w,Math.floor(p/w),17)>=t)mask[p]=1;
  return mask;
}
function bakeAtlas(source,w,h,raw,aInput=null,bInput=null,overlay=null){
  const r=normalize(raw),n=w*h,eligible=new Uint8Array(n),ink=ruinInkMask(source,w,h),painted=new Uint8ClampedArray(source);
  for(let p=0;p<n;p++)eligible[p]=source[p*4+3]?1:0;
  const defaults=maskDefaults(eligible,w,h,r),a=new Uint8Array(aInput||defaults.a),b=new Uint8Array(bInput||defaults.b);
  for(let p=0;p<n;p++)if(!eligible[p])a[p]=b[p]=0;
  const plan=planMorph(a,b,w,h),rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)),fill=rgb(r.color),edge=rgb(r.ink);
  if(r.mode!=='reveal')paintRuinPixels({ruinSkeletonTheme:r.mode==='frost'?'tothal':'hronal',ruinSkeletonSeed:r.seed},painted,w,h);
  else for(let p=0;p<n;p++){const i=p*4,alpha=r.opacity*(overlay?overlay[i+3]/255:1);for(let c=0;c<3;c++)painted[i+c]=source[i+c]*(1-alpha)+(overlay?overlay[i+c]:fill[c])*r.brightness*alpha;}
  // Non-migrating, unoutlined surfaces (including ordinary frost) need only one rank map.
  if(!r.outline&&plan.travel.length===0&&plan.unseeded===0&&plan.islands>0){
    for(let p=0;p<n;p++)painted[p*4+3]=eligible[p]&&!ink[p]?plan.rank[p]:0;
    return {data:new Uint8Array(painted),width:w,height:h,cols:1,rows:1,frames:0,w,h,islands:plan.islands,unseeded:0,moving:0};
  }
  // Bounded immutable flipbook: 33 samples for normal 200px portraits, fewer for large textures.
  // 4096px maximum dimension; typical 200px atlas is ~5.6 MB, no per-frame texture upload.
  const frames=Math.min(33,Math.max(2,Math.floor(1500000/n)),Math.floor(4096/w)*Math.floor(4096/h));
  const cols=Math.min(Math.ceil(Math.sqrt(frames*h/w)),Math.floor(4096/w),frames),rows=Math.ceil(frames/cols);
  if(rows*h>4096||frames<2)throw Error('Surface texture too large for animated ink atlas');
  const atlasW=cols*w,atlasH=rows*h,data=new Uint8Array(atlasW*atlasH*4);
  for(let frame=0;frame<frames;frame++){
    const mask=maskAt(a,b,w,h,plan,frame/(frames-1));for(let p=0;p<n;p++)if(!eligible[p])mask[p]=0;
    const outline=r.mode==='reveal'&&r.outline?global.ToolMetalRecolor.buildOxidationOutlineMask(mask,eligible,w,h,r.outline):null;
    const ox=frame%cols*w,oy=Math.floor(frame/cols)*h;
    for(let p=0;p<n;p++){
      if(!eligible[p]||ink[p]||(!mask[p]&&!outline?.[p]))continue;
      const i=p*4,j=((oy+Math.floor(p/w))*atlasW+ox+p%w)*4;
      for(let c=0;c<3;c++)data[j+c]=outline?.[p]?edge[c]:painted[i+c];data[j+3]=255;
    }
  }
  return {data,width:atlasW,height:atlasH,cols,rows,frames,w,h,islands:plan.islands,unseeded:plan.unseeded,moving:plan.travel.length};
}
const decoded=new Map(),cache=new WeakMap(),bindings=new WeakMap();let baked=0,bakedBytes=0,lastError='',lastGrowth=null;const MAX_BAKED_BYTES=32*1024*1024; // Shared GPU memory ceiling for authored skin animations.
function image(path,base){if(!path)return Promise.resolve(null);const url=path.startsWith('data:')?path:new URL(path,base).href;if(decoded.has(url))return decoded.get(url);const promise=new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>i.width<=2048&&i.height<=2048?resolve(i):reject(Error('PNG exceeds 2048 × 2048'));i.onerror=()=>reject(Error('Unable to load surface PNG'));i.src=url;}).catch(e=>{decoded.delete(url);throw e;});if(decoded.size>=12)decoded.delete(decoded.keys().next().value);decoded.set(url,promise);return promise;}
async function bake(map,r,base){
  const src=map.image,w=src?.naturalWidth||src?.width,h=src?.naturalHeight||src?.height;if(!w||!h||w>2048||h>2048)throw Error('Invalid skin texture');
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(src,0,0,w,h);const original=ctx.getImageData(0,0,w,h).data;
  const [A,B,overlay]=await Promise.all([image(r.maskA,base),image(r.maskB,base),image(r.overlay,base)]);
  function rgba(img){if(!img)return null;ctx.clearRect(0,0,w,h);ctx.imageSmoothingEnabled=false;ctx.drawImage(img,0,0,w,h);return ctx.getImageData(0,0,w,h).data;}
  function mask(img){const pixels=rgba(img);if(!pixels)return null;const out=new Uint8Array(w*h);for(let p=0;p<out.length;p++){const i=p*4;out[p]=pixels[i+3]>16&&Math.max(pixels[i],pixels[i+1],pixels[i+2])<64?1:0;}return out;}
  const result=bakeAtlas(original,w,h,r,mask(A),mask(B),rgba(overlay));lastGrowth={islands:result.islands,unseeded:result.unseeded,moving:result.moving,frames:result.frames};
  if(bakedBytes+result.data.byteLength>MAX_BAKED_BYTES)throw Error('Actor surface texture budget reached');
  const T=global.THREE,texture=new T.DataTexture(result.data,result.width,result.height,T.RGBAFormat,T.UnsignedByteType);bakedBytes+=result.data.byteLength;
  texture.flipY=false;texture.minFilter=T.NearestFilter;texture.magFilter=T.NearestFilter;texture.generateMipmaps=false;texture.needsUpdate=true;
  texture.userData.inkAtlas={cols:result.cols,rows:result.rows,frames:result.frames,w,h,flip:map.flipY?1:0};return texture;
}
async function acquire(map,r,base){let entries=cache.get(map);if(!entries){entries=new Map();cache.set(map,entries);}const key=JSON.stringify(r)+'|'+map.version+'|'+base;let e=entries.get(key);if(!e){e={refs:0,promise:bake(map,r,base)};entries.set(key,e);e.promise.then(()=>baked++,()=>{if(entries.get(key)===e)entries.delete(key);});}e.refs++;let texture;try{texture=await e.promise;}catch(err){e.refs--;throw err;}let released=false;return {texture,release(){if(released)return;released=true;if(--e.refs===0){bakedBytes-=texture.image.data.byteLength;texture.dispose();if(entries.get(key)===e)entries.delete(key);baked--;}}};}
function progress(amount){return amount>0?(Math.min(99,Math.max(1,amount))-1)/98:-1;}
function amountFor(amount,id){return typeof amount==='object'?Number(amount?.[id])||0:amount;}
function setBuildup(root,amount){const s=bindings.get(root);if(!s)return;s.amount=amount;for(const e of s.meshes.values())e.uniform.value=progress(amountFor(amount,e.statusId));}
function clear(root){const s=bindings.get(root);if(!s)return;s.cancelled=true;for(const [mesh,e] of s.meshes){if(mesh.material===e.material)mesh.material=e.original;e.material.dispose();e.handle.release();}bindings.delete(root);}
async function apply(root,anatomy,raw,base,amount=99){
  if(!root||!anatomy)return;clear(root);const s={cancelled:false,amount,meshes:new Map()};bindings.set(root,s);
  const desired=new Map();for(const r of (raw||[]).map(normalize))if(r.enabled)for(const region of r.regions)anatomy.surfaceNode?.(region)?.traverse?.(mesh=>{if(mesh.isMesh&&!Array.isArray(mesh.material)&&mesh.material?.map?.image)desired.set(mesh,r);});
  await Promise.all([...desired].map(async ([mesh,r])=>{
    const original=mesh.material;let handle,material;try{handle=await acquire(original.map,r,base||document.baseURI);if(s.cancelled||mesh.material!==original){handle.release();return;}
      const uniform={value:progress(amountFor(s.amount,r.statusId))},oldCompile=original.onBeforeCompile,oldKey=original.customProgramCacheKey?.call(original)||'';material=original.clone();
      material.onBeforeCompile=function(shader,renderer){
        oldCompile?.call(this,shader,renderer);
        const atlas=handle.texture.userData.inkAtlas;
        shader.uniforms.hobunjiInkMap={value:handle.texture};shader.uniforms.hobunjiInkProgress=uniform;
        shader.uniforms.hobunjiInkGrid={value:new global.THREE.Vector4(atlas.cols,atlas.rows,atlas.frames,atlas.flip)};
        shader.uniforms.hobunjiInkSize={value:new global.THREE.Vector2(atlas.w,atlas.h)};
        shader.fragmentShader='uniform sampler2D hobunjiInkMap; uniform float hobunjiInkProgress; uniform vec4 hobunjiInkGrid; uniform vec2 hobunjiInkSize;\n'+shader.fragmentShader;
        const anchor='#include <map_fragment>';if(!shader.fragmentShader.includes(anchor)){lastError='Skin shader missing map_fragment';return;}
        shader.fragmentShader=shader.fragmentShader.replace(anchor,`vec3 inkTint=diffuseColor.rgb;
${anchor}
#ifdef USE_MAP
vec2 inkUV=clamp(vUv,0.0,1.0);
if(hobunjiInkGrid.w>0.5)inkUV.y=1.0-inkUV.y;
inkUV=(floor(clamp(inkUV*hobunjiInkSize,vec2(0.0),hobunjiInkSize-1.0))+.5)/hobunjiInkSize;
if(hobunjiInkGrid.z<0.5){
vec4 inkRankSample=texture2D(hobunjiInkMap,inkUV);
float inkRank=(inkRankSample.a*255.0-1.0)/253.0;
float inkReveal=step(0.001,inkRankSample.a)*step(0.0,hobunjiInkProgress)*smoothstep(inkRank-0.015,inkRank+0.015,hobunjiInkProgress+0.015);
diffuseColor.rgb=mix(diffuseColor.rgb,mapTexelToLinear(vec4(inkRankSample.rgb,1.0)).rgb*inkTint,inkReveal);
}else{
float inkFrame=clamp(hobunjiInkProgress,0.0,1.0)*(hobunjiInkGrid.z-1.0);
float inkF0=floor(inkFrame), inkF1=min(inkF0+1.0,hobunjiInkGrid.z-1.0);
vec2 inkTile0=vec2(mod(inkF0,hobunjiInkGrid.x),floor(inkF0/hobunjiInkGrid.x));
vec2 inkTile1=vec2(mod(inkF1,hobunjiInkGrid.x),floor(inkF1/hobunjiInkGrid.x));
vec4 inkA=texture2D(hobunjiInkMap,(inkTile0+inkUV)/hobunjiInkGrid.xy);
vec4 inkB=texture2D(hobunjiInkMap,(inkTile1+inkUV)/hobunjiInkGrid.xy);
vec3 inkC0=mix(diffuseColor.rgb,mapTexelToLinear(vec4(inkA.rgb,1.0)).rgb*inkTint,inkA.a);
vec3 inkC1=mix(diffuseColor.rgb,mapTexelToLinear(vec4(inkB.rgb,1.0)).rgb*inkTint,inkB.a);
diffuseColor.rgb=mix(diffuseColor.rgb,mix(inkC0,inkC1,fract(inkFrame)),step(0.0,hobunjiInkProgress));
}
#endif`);
      };material.customProgramCacheKey=()=>oldKey+'|actor-ink-atlas-v2';material.needsUpdate=true;mesh.material=material;s.meshes.set(mesh,{original,material,handle,uniform,statusId:r.statusId});
    }catch(e){material?.dispose();handle?.release();lastError=String(e.message||e);throw e;}
  }));
}
global.ActorSurfaceEffects=Object.freeze({REGIONS,normalize,ranks,nearestSites,planMorph,maskAt,bakeAtlas,paintRuinPixels,progress,apply,clear,setBuildup,debugSnapshot:()=>({baked,bakedBytes,lastError,lastGrowth})});
})(typeof window!=='undefined'?window:globalThis);
