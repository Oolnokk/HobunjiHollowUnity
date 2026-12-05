// Canonical planar skin painting and static authored masks.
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
    const theme=roster.ruinSkeletonTheme,seed=roster.ruinSkeletonSeed;
    const strength=Number.isFinite(roster.ruinSkeletonOpacity)?Math.max(0,Math.min(1,roster.ruinSkeletonOpacity)):1,coverage=roster.ruinSkeletonCoverage??.45,inkWidth=roster.ruinSkeletonOutline??3; // Living status channels use the same painter with bounded intensity. // The same immutable source mask protects portraits and pants.
    const ink=ruinInkMask(data,w,h),coarse=theme==='kanthic'?null:coarseRuinTexture(w,h,seed);
    let mask=null,outline=null;
    if(theme==='kanthic'){
      if(!overlay)throw new Error('Oil texture unavailable');
      const eligible=new Uint8Array(w*h);
      for(let p=0;p<eligible.length;p++)eligible[p]=data[p*4+3]?1:0; // Let a patch cross original ink; final compositing gives authored ink priority.
      const metal=global.ToolMetalRecolor;
      mask=sharedMask?new Uint8Array(sharedMask):metal?.buildOxidationMask?.(eligible,w,h,coverage,{seed,blotchCount:6,separateBlotches:true,looseBlotches:true});
      if(!mask||(inkWidth&&!metal?.buildOxidationOutlineMask))throw new Error('Verdigris mask/outline unavailable');
      for(let p=0;p<mask.length;p++)if(!eligible[p])mask[p]=0;
      outline=inkWidth?metal.buildOxidationOutlineMask(mask,eligible,w,h,inkWidth):null; // Actual verdigris outward ink boundary, not an imitation.
    }
    for(let p=0;p<w*h;p++){
      const i=p*4;
      if(!data[i+3]||ink[p])continue; // Original ink wins, including semitransparent black; no unpainted halo.
      if(theme==='kanthic'){
        if(outline?.[p]){data[i]=data[i+1]=data[i+2]=0;continue;} // Exact authored-style black; preserve original alpha.
        if(!mask[p])continue;
        const a=overlay[i+3]/255*.85*strength; // Darkened oil at 85% opacity; solid black contours remain unchanged.
        for(let c=0;c<3;c++)data[i+c]=data[i+c]*(1-a)+overlay[i+c]*.55*a;
      }else{
        const x=p%w,y=Math.floor(p/w),broad=coarse(x,y); // Smooth broad patches, no per-pixel grain.
        if(theme==='hronal'){
          const gray=(data[i]*.25+data[i+1]*.6+data[i+2]*.15)*(.22+broad*.14); // Charcoal is a 70% opacity layer over original color.
          const a=.7*strength,remain=strength===1?.3:1-a;data[i]=data[i]*remain+Math.min(data[i],gray)*a;data[i+1]=data[i+1]*remain+Math.min(data[i+1],gray*.85)*a;data[i+2]=data[i+2]*remain+Math.min(data[i+2],gray*.75)*a;
        }else if(theme==='tothal'){
          const sheen=(.29+.26*broad)*strength; // Coarse frost sheen, without pixel noise.
          data[i]=data[i]*(1-sheen)+183*sheen;data[i+1]=data[i+1]*(1-sheen)+224*sheen;data[i+2]=data[i+2]*(1-sheen)+249*sheen;
        }
      }
    }
    return mask;
  }

const REGIONS=['portrait','pants','leftHand','rightHand','leftFoot','rightFoot'];
const num=(v,d,min,max)=>Number.isFinite(Number(v))?Math.max(min,Math.min(max,Number(v))):d;
const png=v=>typeof v==='string'&&v.length<1500000&&(/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(v)||(/^assets\/[\w./ -]+\.png$/i.test(v)&&!v.includes('..')))?v:'';
const color=(v,d)=>/^#[0-9a-f]{6}$/i.test(v||'')?v:d;
function normalize(r={}){
  return {name:String(r.name||'Ink surface').slice(0,80),enabled:r.enabled!==false,statusId:typeof r.statusId==='string'?r.statusId:'',mode:['frost','burn','plasm','reveal'].includes(r.mode)?r.mode:'reveal',spectral:r.spectral===true,spectralOnly:r.spectralOnly===true,randomCuts:r.randomCuts===true,fullPortraitCuts:r.fullPortraitCuts===true,bodySpaceCuts:r.bodySpaceCuts===true,appearanceOnly:r.appearanceOnly===true,priorityInk:r.priorityInk===true,regions:[...new Set((Array.isArray(r.regions)?r.regions:['portrait']).filter(x=>REGIONS.includes(x)))],maskB:png(r.maskB)||png(r.maskA),overlay:png(r.overlay),color:color(r.color,'#a82b35'),ink:color(r.ink,'#000000'),outline:Math.round(num(r.outline,r.mode==='frost'||r.mode==='burn'?0:1,0,5)),opacity:num(r.opacity,.85,0,1),brightness:num(r.brightness,1,0,2),seed:Math.round(num(r.seed,17,0,4294967295)),shape:['blotches','patches'].includes(r.shape)?r.shape:'strips',patches:(Array.isArray(r.patches)?r.patches:[]).slice(0,12).map(p=>({x:num(p?.x,.5,0,1),y:num(p?.y,.6,0,1),rx:num(p?.rx,.12,.01,1),ry:num(p?.ry,.12,.01,1)})),coverage:num(r.coverage,.45,0,1),strips:(Array.isArray(r.strips)?r.strips:[]).slice(0,16).map(s=>({x:num(s.x,.5,0,1),y:num(s.y,.5,0,1),length:num(s.length,.24,.02,1),width:num(s.width,.012,.002,.15),angle:num(s.angle,-35,-180,180)}))};
}
function maskDefaults(eligible,w,h,r,onStrip){
  const b=new Uint8Array(w*h);let left=w,right=0,top=h,bottom=0;
  for(let p=0;p<b.length;p++)if(eligible[p]){const x=p%w,y=Math.floor(p/w);left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}
  if(right<=left||bottom<=top)return b;const span=Math.min(right-left,bottom-top);
  if(r.mode!=='reveal'){b.set(eligible);return b;}
  if(r.shape==='patches'){
    // Feathered discoloration in opaque portrait bounds; one bounded bake, never an animated mask.
    const patches=r.patches.length?r.patches:[{x:.45,y:.65,rx:.17,ry:.12}];
    for(const p of patches){
      const cx=left+(right-left)*p.x,cy=top+(bottom-top)*p.y,rx=Math.max(1,(right-left)*p.rx),ry=Math.max(1,(bottom-top)*p.ry);
      for(let y=Math.max(top,Math.floor(cy-ry));y<=Math.min(bottom,Math.ceil(cy+ry));y++)for(let x=Math.max(left,Math.floor(cx-rx));x<=Math.min(right,Math.ceil(cx+rx));x++){
        const i=y*w+x;if(!eligible[i])continue;
        const q=((x-cx)/rx)**2+((y-cy)/ry)**2;
        if(q<1){const t=1-q;b[i]=Math.max(b[i],Math.round(255*t*t*(3-2*t)));}
      }
    }return b;
  }
  if(r.shape==='blotches'){b.set(global.ToolMetalRecolor.buildOxidationMask(eligible,w,h,r.coverage,{seed:r.seed,blotchCount:6,separateBlotches:true,looseBlotches:true}));return b;}
  const candidates=[]; // Sample opaque pixels once, not once per cut that misses the silhouette.
  if(r.randomCuts){let first=-1;for(let y=top;y<=bottom;y++)for(let x=left;x<=right;x++){const i=y*w+x;if(!eligible[i])continue;if(first<0)first=i;if(x%4===0&&y%4===0)candidates.push(i);}if(!candidates.length&&first>=0)candidates.push(first);}
  const strips=r.strips.length?r.strips:[{x:.32,y:.48,length:.24,width:.012,angle:-35},{x:.54,y:.63,length:.23,width:.012,angle:-42},{x:.69,y:.78,length:.16,width:.01,angle:-28}];
  for(const [j,s] of strips.entries()){
    let cx=left+(right-left)*s.x,cy=top+(bottom-top)*s.y;
    if(r.randomCuts&&!eligible[Math.round(cy)*w+Math.round(cx)]&&candidates.length){ // Seeded fallback lands on a real opaque texel, without repeated nearest-neighbor scans.
      const i=candidates[Math.min(candidates.length-1,Math.floor(noise(j,17,r.seed)*candidates.length))];cx=i%w;cy=Math.floor(i/w);
    }
    const rad=s.angle*Math.PI/180,dx=Math.cos(rad),dy=Math.sin(rad),half=Math.max(2,span*s.length/2),width=Math.max(.65,span*s.width);
    const x0=Math.max(0,Math.floor(cx-half-width*3)),x1=Math.min(w-1,Math.ceil(cx+half+width*3)),y0=Math.max(0,Math.floor(cy-half-width*3)),y1=Math.min(h-1,Math.ceil(cy+half+width*3)); // Bounded per-cut raster; reused scratch for priority composition.
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const p=y*w+x;if(!eligible[p])continue;const u=(x-cx)*dx+(y-cy)*dy,v=-(x-cx)*dy+(y-cy)*dx;
      if(Math.abs(u)<=half&&Math.abs(v-(noise(Math.floor(u/2),j,r.seed)-.5)*width*.7)<=width*Math.max(.2,1-Math.abs(u)/half)){b[p]=1;}
    }
    if(onStrip){onStrip(b,x0,y0,x1,y1);for(let y=y0;y<=y1;y++)b.fill(0,y*w+x0,y*w+x1+1);}
  }return b;
}
// Long, shared portrait-space slashes. The line field is independent of clothes
// and alpha gaps; clipping happens after rasterization, not by relocating cuts.
function fullPortraitCutMask(w,h,r){
  const mask=new Uint8Array(w*h),span=Math.min(w,h),diagonal=Math.hypot(w,h);
  for(const [j,s] of r.strips.entries()){
    const cx=s.x*(w-1),cy=s.y*(h-1),rad=s.angle*Math.PI/180,dx=Math.cos(rad),dy=Math.sin(rad);
    const half=diagonal*s.length*.5,width=Math.max(.85,span*s.width),pad=width*1.7;
    const cell=Math.max(3,span*.035); // Smooth width changes, not fine pencil noise.
    const minX=Math.max(0,Math.floor(cx-Math.abs(dx)*half-pad)),maxX=Math.min(w-1,Math.ceil(cx+Math.abs(dx)*half+pad));
    const minY=Math.max(0,Math.floor(cy-Math.abs(dy)*half-pad)),maxY=Math.min(h-1,Math.ceil(cy+Math.abs(dy)*half+pad));
    for(let y=minY;y<=maxY;y++){
      // Narrow the scan to the rotated strip's row intersection.
      const mid=Math.abs(dy)>1e-6?cx+(y-cy)*dx/dy:cx,reach=Math.abs(dy)>1e-6?pad/Math.abs(dy):w;
      const left=Math.max(minX,Math.floor(mid-reach)),right=Math.min(maxX,Math.ceil(mid+reach));
      for(let x=left;x<=right;x++){
        const u=(x-cx)*dx+(y-cy)*dy,v=-(x-cx)*dy+(y-cy)*dx;if(Math.abs(u)>half)continue;
        const q=u/cell,k=Math.floor(q);let t=q-k;t=t*t*(3-2*t);
        const n=noise(k,j,r.seed)*(1-t)+noise(k+1,j,r.seed)*t;
        const taper=Math.min(1,Math.max(.12,(1-Math.abs(u)/half)*5));
        if(Math.abs(v-(n-.5)*width*.7)<=width*(.65+.65*n)*taper)mask[y*w+x]=1;
      }
    }
  }
  return mask;
}
// Shared waist-centered body-space field: the square spans two portrait
// heights in both axes. A garment samples the same field through its fitted
// neutral UV grid (triangle interpolation matches the actual render mesh).
const BODY_FIELD_SIZE=768,bodyFields=new Map(); // Bounded shared masks for front/back, pants and spectral replay.
function bodyCutMask(w,h,r,frame,eligible){
  const size=BODY_FIELD_SIZE,key=JSON.stringify([r.seed,r.strips]);let field=bodyFields.get(key);
  if(!field){field=fullPortraitCutMask(size,size,r);if(bodyFields.size>=8)bodyFields.delete(bodyFields.keys().next().value);bodyFields.set(key,field);}
  const out=new Uint8Array(w*h),grid=frame.grid,seg=frame.segments,stride=(seg+1)*2;
  for(let y=0;y<h;y++){
    const v=(y+.5)/h,gy=v*seg,iy=Math.min(seg-1,Math.floor(gy)),fy=gy-iy;
    for(let x=0;x<w;x++){
      const p=y*w+x;if(!eligible[p])continue;
      let u=(x+.5)/w,px=u,py=v;
      if(grid){
        const gx=u*seg,ix=Math.min(seg-1,Math.floor(gx)),fx=gx-ix,i=(iy*(seg+1)+ix)*2;
        // The garment indices use triangles a,c,b and b,c,d.
        if(fx+fy<=1){px=grid[i]+fx*(grid[i+2]-grid[i])+fy*(grid[i+stride]-grid[i]);py=grid[i+1]+fx*(grid[i+3]-grid[i+1])+fy*(grid[i+stride+1]-grid[i+1]);}
        else{const j=i+stride+2;px=grid[j]+(1-fx)*(grid[j-2]-grid[j])+(1-fy)*(grid[j-stride]-grid[j]);py=grid[j+1]+(1-fx)*(grid[j-1]-grid[j+1])+(1-fy)*(grid[j-stride+1]-grid[j+1]);}
      }
      const bx=Math.floor((.5+(px-frame.waistX)*frame.aspect*.5)*size),by=Math.floor((.5+(py-frame.waistY)*.5)*size);
      if(bx>=0&&bx<size&&by>=0&&by<size)out[p]=field[by*size+bx];
    }
  }
  return out;
}
// Compose each negative family as one inked shape, using the same actual
// verdigris boundary/distance transform as weapons. Authored ink is immutable.
function paintStatusRule(result,source,w,h,raw,maskInput,overlay,appearanceMask=null,cutFrame=null){
  const r=normalize(raw),n=w*h,originalInk=ruinInkMask(source,w,h),eligible=new Uint8Array(n);
  for(let p=0;p<n;p++)eligible[p]=source[p*4+3]&&(!r.appearanceOnly||appearanceMask?.[p])?1:0;
  const fullOverlay=r.mode==='frost'||r.mode==='burn'; // Full planar sheen/charcoal, no discrete blotches or black borders.
  const coarse=fullOverlay?coarseRuinTexture(w,h,r.seed):null;
  if(r.mode==='plasm'&&!overlay)throw Error('Oil texture unavailable');
  const mask=fullOverlay?eligible:maskInput?new Uint8Array(maskInput):r.bodySpaceCuts&&cutFrame?bodyCutMask(w,h,r,cutFrame,eligible):r.fullPortraitCuts?fullPortraitCutMask(w,h,r):r.mode==='reveal'?maskDefaults(eligible,w,h,r):global.ToolMetalRecolor.buildOxidationMask(eligible,w,h,r.coverage,{seed:r.seed,blotchCount:6,separateBlotches:true,looseBlotches:true});
  if(mask.length!==n)throw Error('Mask must share skin pixel coordinates');
  for(let p=0;p<n;p++)if(!eligible[p])mask[p]=0;
  const outline=!fullOverlay&&!r.spectralOnly&&r.outline?global.ToolMetalRecolor.buildOxidationOutlineMask(mask,eligible,w,h,r.outline):null; // One optimized transform per family, never one per slash.
  const fill=[1,3,5].map(i=>parseInt(r.color.slice(i,i+2),16));
  for(let p=0;p<n;p++){
    if(!eligible[p]||originalInk[p])continue;const i=p*4;
    if(outline?.[p]&&!mask[p]){result[i]=result[i+1]=result[i+2]=0;continue;}
    if(!mask[p])continue;
    if(r.spectralOnly){for(let c=0;c<3;c++)result[i+c]=fill[c];result[i+3]=source[i+3]*r.opacity;continue;}
    if(r.mode==='frost'){
      const a=(.29+.26*coarse(p%w,Math.floor(p/w)))*r.opacity;
      result[i]=result[i]*(1-a)+183*a;result[i+1]=result[i+1]*(1-a)+224*a;result[i+2]=result[i+2]*(1-a)+249*a;
    }else if(r.mode==='burn'){
      const gray=(result[i]*.25+result[i+1]*.6+result[i+2]*.15)*(.22+coarse(p%w,Math.floor(p/w))*.14),a=.7*r.opacity;
      result[i]=result[i]*(1-a)+Math.min(result[i],gray)*a;result[i+1]=result[i+1]*(1-a)+Math.min(result[i+1],gray*.85)*a;result[i+2]=result[i+2]*(1-a)+Math.min(result[i+2],gray*.75)*a;
    }else if(r.mode==='plasm'){
      const a=overlay[i+3]/255*.85*r.opacity;
      for(let c=0;c<3;c++)result[i+c]=source[i+c]*(1-a)+overlay[i+c]*.55*a;
    }else{
      const a=r.opacity*(overlay?overlay[i+3]/255:1);
      for(let c=0;c<3;c++)result[i+c]=source[i+c]*(1-a)+(overlay?overlay[i+c]:fill[c])*r.brightness*a;
    }
  }
  return result;
}
// Bake a single final skin image, retaining original ink and transparency.
function bakeStatic(source,w,h,raw,maskInput=null,overlay=null){
  const r=normalize(raw),n=w*h,painted=new Uint8ClampedArray(r.spectralOnly&&r.priorityInk?source.length:source);
  if(r.priorityInk)return paintStatusRule(painted,source,w,h,r,maskInput,overlay);
  if(r.mode!=='reveal'){paintRuinPixels({ruinSkeletonTheme:r.mode==='frost'?'tothal':r.mode==='burn'?'hronal':'kanthic',ruinSkeletonSeed:r.seed,ruinSkeletonOpacity:r.opacity,ruinSkeletonCoverage:r.coverage,ruinSkeletonOutline:r.outline},painted,w,h,overlay,r.mode==='plasm'?maskInput:null);if(maskInput){if(maskInput.length!==n)throw Error('Mask must share skin pixel coordinates');for(let p=0;p<n;p++)if(!maskInput[p])for(let c=0;c<3;c++)painted[p*4+c]=source[p*4+c];}return painted;}
  const eligible=new Uint8Array(n),ink=ruinInkMask(source,w,h);
  for(let p=0;p<n;p++)eligible[p]=source[p*4+3]&&(!r.randomCuts||!ink[p])?1:0;
  const mask=new Uint8Array(maskInput||maskDefaults(eligible,w,h,r));
  if(mask.length!==n)throw Error('Mask must share skin pixel coordinates');
  for(let p=0;p<n;p++)if(!eligible[p])mask[p]=0;
  const rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)),fill=rgb(r.color),edge=rgb(r.ink);
  const outline=r.mode==='reveal'&&r.outline?global.ToolMetalRecolor.buildOxidationOutlineMask(mask,eligible,w,h,r.outline):null;
  if(r.spectralOnly){const result=new Uint8ClampedArray(source.length);for(let p=0;p<n;p++){const i=p*4;if(!eligible[p]||ink[p]||!mask[p])continue;for(let c=0;c<3;c++)result[i+c]=fill[c];result[i+3]=source[i+3]*r.opacity;}return result;}
  for(let p=0;p<n;p++){
    const i=p*4;
    if(!eligible[p]||ink[p]||(!mask[p]&&!outline?.[p])){for(let c=0;c<3;c++)painted[i+c]=source[i+c];continue;}
    if(outline?.[p]){for(let c=0;c<3;c++)painted[i+c]=edge[c];continue;}
    if(r.mode==='reveal'){const alpha=r.opacity*(r.shape==='patches'&&!maskInput?mask[p]/255:1)*(overlay?overlay[i+3]/255:1);for(let c=0;c<3;c++)painted[i+c]=source[i+c]*(1-alpha)+(overlay?overlay[i+c]:fill[c])*r.brightness*alpha;}
  }
  return painted;
}
const decoded=new Map(),cache=new WeakMap(),bindings=new WeakMap(),spectralMeshes=new Map(),paintedSources=new WeakMap(); // Garment GPU skinning can recognize our shader-preserving clones. // Exact cut-only materials for the existing depth-tested darkness replay.
let baked=0,bakedBytes=0,lastError='',lastGrowth=null;const MAX_BAKED_BYTES=32*1024*1024; // Shared GPU memory ceiling for static authored skins.
function image(path,base){if(!path)return Promise.resolve(null);const url=path.startsWith('data:')?path:new URL(path,base).href;if(decoded.has(url))return decoded.get(url);const promise=new Promise((resolve,reject)=>{const i=new Image();i.crossOrigin='anonymous';i.onload=()=>i.width<=2048&&i.height<=2048?resolve(i):reject(Error('PNG exceeds 2048 × 2048'));i.onerror=()=>reject(Error('Unable to load surface PNG'));i.src=url;}).catch(e=>{decoded.delete(url);throw e;});if(decoded.size>=12)decoded.delete(decoded.keys().next().value);decoded.set(url,promise);return promise;}
async function bake(map,rules,base,cutFrame){
  const src=map.image,w=src?.naturalWidth||src?.width,h=src?.naturalHeight||src?.height;if(!w||!h||w>2048||h>2048)throw Error('Invalid skin texture');
  const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(src,0,0,w,h);const original=ctx.getImageData(0,0,w,h).data;

  function rgba(img){if(!img)return null;ctx.clearRect(0,0,w,h);ctx.imageSmoothingEnabled=false;ctx.drawImage(img,0,0,w,h);return ctx.getImageData(0,0,w,h).data;}
  function mask(img){const pixels=rgba(img);if(!pixels)return null;const out=new Uint8Array(w*h);for(let p=0;p<out.length;p++){const i=p*4;out[p]=pixels[i+3]>16&&Math.max(pixels[i],pixels[i+1],pixels[i+2])<64?1:0;}return out;}
  // Compose active conditions into one final texture, never a texture or render pass per condition.
  let result=original,appearanceMask=null; // Read the clothing-aware alpha raster at most once per combined bake.
  if(rules.some(r=>r.appearanceOnly)&&src.hobunjiCutMask){const entry=src.hobunjiCutMask,maskCanvas=await entry.source.get();ctx.save();ctx.clearRect(0,0,w,h);if(entry.flipX){ctx.translate(w,0);ctx.scale(-1,1);}ctx.drawImage(maskCanvas,0,0,w,h);ctx.restore();const pixels=ctx.getImageData(0,0,w,h).data;appearanceMask=new Uint8Array(w*h);for(let p=0;p<appearanceMask.length;p++)appearanceMask[p]=pixels[p*4+3]>=128?1:0;}
  for(const r of rules){
    const [B,overlay]=await Promise.all([image(r.maskB,base),image(r.overlay,base)]);
    let cutMask=mask(B);if(r.priorityInk){if(result===original)result=new Uint8ClampedArray(r.spectralOnly?original.length:original);paintStatusRule(result,original,w,h,r,cutMask,rgba(overlay),appearanceMask,cutFrame);continue;}if(r.randomCuts&&!cutMask){const eligible=new Uint8Array(w*h),ink=ruinInkMask(original,w,h);for(let p=0;p<eligible.length;p++)eligible[p]=original[p*4+3]&&!ink[p]?1:0;cutMask=maskDefaults(eligible,w,h,r);}
    result=bakeStatic(result,w,h,r,cutMask,rgba(overlay));
  }
  lastGrowth={frames:1,moving:0};
  if(bakedBytes+result.byteLength>MAX_BAKED_BYTES)throw Error('Actor surface texture budget reached');
  const output=document.createElement('canvas');output.width=w;output.height=h;
  const outputCtx=output.getContext('2d'),pixels=outputCtx.createImageData(w,h);pixels.data.set(result);outputCtx.putImageData(pixels,0,0);
  const texture=map.clone();texture.image=output;texture.needsUpdate=true;bakedBytes+=result.byteLength;
  return texture;
}
async function acquire(map,r,base,cutFrame){let entries=cache.get(map);if(!entries){entries=new Map();cache.set(map,entries);}const key=JSON.stringify(r)+'|'+map.version+'|'+base+'|'+(cutFrame?.key||'');let e=entries.get(key);if(!e){e={refs:0,promise:bake(map,r,base,cutFrame)};entries.set(key,e);e.promise.then(()=>baked++,()=>{if(entries.get(key)===e)entries.delete(key);});}e.refs++;let texture;try{texture=await e.promise;}catch(err){e.refs--;throw err;}let released=false;return {texture,release(){if(released)return;released=true;if(--e.refs===0){bakedBytes-=texture.image.width*texture.image.height*4;texture.dispose();if(entries.get(key)===e)entries.delete(key);baked--;}}};}
function progress(amount){return amount>0?1:0;}
function amountFor(amount,id){return typeof amount==='object'?Number(amount?.[id])||0:amount;}
function setBuildup(root,amount){
  const s=bindings.get(root);if(!s)return;s.amount=amount;
  for(const e of s.meshes.values()){
    const active=e.statusIds.some(id=>progress(amountFor(amount,id)));
    for(const slot of e.slots){const map=active?slot.handle.texture:slot.original.map;if(slot.material.map!==map)slot.material.map=map;}
  }
}
function releaseSlots(slots){for(const slot of slots){slot.material?.dispose();slot.spectralMaterial?.dispose();slot.spectralHandle?.release();slot.handle.release();}}
function releaseEntry(s,mesh,e){
  e.geometry?.removeEventListener?.('dispose',e.onDispose);
  if(mesh.material===e.material)mesh.material=e.original;
  s.meshes.delete(mesh);spectralMeshes.delete(mesh);for(const m of e.spectralEmpty||[])m.dispose();releaseSlots(e.slots);
}
function clear(root){
  const s=bindings.get(root);if(!s)return;s.cancelled=true;
  for(const [mesh,e] of s.meshes)releaseEntry(s,mesh,e);
  bindings.delete(root);
}
function collectDesired(anatomy,raw){
  const desired=new Map(); // One list of static masks per mesh, including front/back skinned material slots.
  for(const r of (raw||[]).map(normalize))if(r.enabled)for(const region of r.regions)anatomy.surfaceNode?.(region)?.traverse?.(mesh=>{
    if(!mesh.isMesh||![].concat(mesh.material||[]).some(m=>m?.map?.image))return;
    const rules=desired.get(mesh)||[];if(!rules.includes(r))rules.push(r);desired.set(mesh,rules);
  });
  return desired;
}
function frameFor(anatomy,mesh,rules){return rules.some(r=>r.bodySpaceCuts)?anatomy.cutFrame?.(mesh)||null:null;}
function needsRefresh(root,anatomy,raw){
  const s=bindings.get(root);if(!s)return true;
  const desired=collectDesired(anatomy,raw);
  if(desired.size!==s.meshes.size)return true;
  for(const [mesh,rules] of desired){
    const e=s.meshes.get(mesh);if(!e||mesh.material!==e.material||e.frameKey!==(frameFor(anatomy,mesh,rules)?.key||''))return true;
    if(e.slots.some(slot=>slot.original.map!==slot.sourceMap||slot.sourceMap.version!==slot.version))return true;
    const originals=Array.isArray(e.original)?e.original:[e.original];
    if(originals.filter(m=>m?.map?.image).length!==e.slots.length)return true;
  }
  return false;
}
async function apply(root,anatomy,raw,base,amount=99){
  if(!root||!anatomy)return;
  const previous=bindings.get(root),desired=collectDesired(anatomy,raw),s={cancelled:false,amount,meshes:new Map()};
  // Transfer unchanged painted meshes rather than recreating their textures/materials on a wardrobe refresh.
  if(previous){previous.cancelled=true;for(const [mesh,e] of previous.meshes){const rules=desired.get(mesh);if(rules&&JSON.stringify(rules)===e.ruleKey&&e.frameKey===(frameFor(anatomy,mesh,rules)?.key||'')&&mesh.material===e.material&&e.slots.every(slot=>slot.original.map===slot.sourceMap&&slot.sourceMap.version===slot.version)){e.geometry?.removeEventListener?.('dispose',e.onDispose);e.onDispose=()=>{if(s.meshes.get(mesh)===e)releaseEntry(s,mesh,e);};e.geometry?.addEventListener?.('dispose',e.onDispose);s.meshes.set(mesh,e);previous.meshes.delete(mesh);desired.delete(mesh);}else releaseEntry(previous,mesh,e);}}
  bindings.set(root,s);
  await Promise.all([...desired].map(async ([mesh,rules])=>{
    const original=mesh.material,originals=Array.isArray(original)?original:[original],replacements=originals.slice(),slots=[],spectralRules=rules.filter(r=>r.spectral).map(r=>({...r,spectralOnly:true}));
    const cutFrame=frameFor(anatomy,mesh,rules),frameKey=cutFrame?.key||'';
    const statusIds=rules.map(r=>r.statusId); // A shared combined texture per original front/back image.
    const geometry=mesh.geometry;let retired=false,committed=false;
    const onDispose=()=>{retired=true;const entry=s.meshes.get(mesh);if(entry?.onDispose===onDispose)releaseEntry(s,mesh,entry);};
    // The rig's geometry-first disposal must see its original materials, not our shared paint clones.
    geometry?.addEventListener?.('dispose',onDispose);
    try{
      for(let i=0;i<originals.length;i++){
        const source=originals[i];if(!source?.map?.image)continue;
        const sourceMap=source.map,version=sourceMap.version; // Detect later wardrobe/expression changes without rerasterizing unchanged frames.
        const handle=await acquire(sourceMap,rules,base||document.baseURI,cutFrame);
        const slot={original:source,sourceMap,version,handle,material:null};slots.push(slot);
        if(s.cancelled||retired||mesh.material!==original){releaseSlots(slots);return;}
        const material=source.clone();paintedSources.set(material,source);slot.material=material;replacements[i]=material;
        material.onBeforeCompile=source.onBeforeCompile;material.customProgramCacheKey=source.customProgramCacheKey;
        material.needsUpdate=true;
        if(spectralRules.length&&global.THREE?.MeshBasicMaterial){const spectralHandle=await acquire(sourceMap,spectralRules,base||document.baseURI,cutFrame);slot.spectralHandle=spectralHandle;if(s.cancelled||retired||mesh.material!==original){releaseSlots(slots);return;}
          slot.spectralMaterial=new global.THREE.MeshBasicMaterial({map:spectralHandle.texture,transparent:true,depthTest:true,depthWrite:false,alphaTest:.03,side:source.side,skinning:!!mesh.isSkinnedMesh,toneMapped:false,fog:false});if(mesh.userData?.hobunjiPantsGarment){slot.spectralMaterial.onBeforeCompile=source.onBeforeCompile;slot.spectralMaterial.customProgramCacheKey=source.customProgramCacheKey;} // Match the live GPU garment pose and clothing coverage in darkness replay.
          slot.spectralMaterial.userData.hobunjiStatusSpectral=true;slot.spectralIndex=i;
        }
      }
      if(!slots.length)return;
      if(s.cancelled||retired||mesh.material!==original){releaseSlots(slots);return;}
      const active=statusIds.some(id=>progress(amountFor(s.amount,id))); // Use latest preview/status state after every asynchronous bake has resolved.
      for(const slot of slots)slot.material.map=active?slot.handle.texture:slot.original.map;
      // Replace the complete array atomically; preserve non-textured slots and material indices.
      const material=Array.isArray(original)?replacements:replacements[0];
      const spectralEmpty=[],spectralSlots=slots.filter(slot=>slot.spectralMaterial);
      if(spectralSlots.length){const maps=originals.map((_,i)=>{const m=spectralSlots.find(slot=>slot.spectralIndex===i)?.spectralMaterial;if(m)return m;const empty=new global.THREE.MeshBasicMaterial({visible:false});spectralEmpty.push(empty);return empty;});spectralMeshes.set(mesh,Array.isArray(original)?maps:maps[0]);}
      mesh.material=material;s.meshes.set(mesh,{original,material,slots,statusIds,geometry,onDispose,ruleKey:JSON.stringify(rules),frameKey,spectralEmpty});committed=true;
    }catch(e){releaseSlots(slots);lastError=String(e.message||e);throw e;}
    finally{if(!committed)geometry?.removeEventListener?.('dispose',onDispose);}
  }));
  if(!s.cancelled)setBuildup(root,s.amount);
}
global.ActorSurfaceEffects=Object.freeze({REGIONS,normalize,bakeStatic,paintStatusRule,paintRuinPixels,bodyCutMask,isPaintedMaterial:(material,source)=>paintedSources.get(material)===source,progress,apply,clear,setBuildup,needsRefresh,hasSpectral:()=>spectralMeshes.size>0,forEachSpectralMesh:visit=>{for(const [mesh,material] of spectralMeshes)visit(mesh,material);},debugSnapshot:()=>({baked,bakedBytes,lastError,lastGrowth,spectralMeshes:spectralMeshes.size})});
})(typeof window!=='undefined'?window:globalThis);
