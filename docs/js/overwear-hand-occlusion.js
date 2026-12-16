// Cached, owner-local overwear alpha for the connected parrot hand/wing primitive.
// Reuse the live portrait mesh (including current skin, crop, and view), not a
// second rig. Only a clothed wing draw borrows stencil bit 1, then releases it.
//
// Depth-aware: the mask only cuts wing fragments that lie behind the owner's
// portrait plane or inside a thin "clothing thickness" in front of it (a resting
// arm straddles the card by a few cm and belongs under a draped poncho). After the
// overwear stamp, one colourless pass of the same wing draw, discarding fragments
// not clearly in front, zeroes the bit wherever the wing is clearly in front, so a
// hand swung in front of the chest stays whole instead of leaving floating talons. WebGL only (the clip is injected with onBeforeCompile);
// WebGPU keeps the screen-space mask.
(function(global){
  'use strict';
  if (global.HobunjiOverwearHandOcclusion) return;
  const BIT = 0x02; // Same sequential scratch bit as pants/foot occlusion.
  const unsafe = global.HobunjiOwnerStencilUnsafeRenderers ||= new WeakSet();
  const keys = ['stencilWrite','stencilWriteMask','stencilFunc','stencilRef','stencilFuncMask','stencilFail','stencilZFail','stencilZPass'];
  let pending = null; // Cleanup for the single synchronous native draw.
  let depthAware = false; // Screen-space cut in the game; the camera geometry lab can switch the depth-aware clear on.
  let clothingThickness = 0.04; // Fraction of the owner's portrait height a wing fragment must sit in front of the plane to escape the mask.
  // Which worn art the mask is cut from. The game uses overwear only; the camera geometry lab can
  // switch to pauldrons only, or both, for comparison. A change re-bakes each owner's mask lazily.
  // The game cuts it from pauldrons only, screen-space (no depth test, no gate); the lab compares the others.
  const maskLayers = { overwear: false, pauldron: true };
  // Pauldron mask source:
  //   'wrap' (game): always the Rugged Poncho's shoulder-wrap sprite (its 'wrap' layer only, never the poncho
  //          body), mirrored over the other shoulder target, whatever is worn: one universal shoulder cap per wing.
  //   'worn': only a worn pauldron.
  //   'persist': a worn pauldron, else a stand-in pauldron's shape (`fallback`).
  //   'mirror': as persist, plus the same mask flipped over the other shoulder target.
  const pauldronMask = { mode: 'wrap', fallback: 'rounded_pauldron' };
  const WRAP_SOURCE = 'rugged_poncho', WRAP_LAYER = /ruggedshoulders/i; // The wrap layer's sprite (palette key B, role 'wrap').
  const NONE = { id: 'none', layers: [] };
  // The Rugged Poncho reduced to its shoulder-wrap layer, as an overwear group for the overwear-only compositor.
  let wrapGroupCache = null;
  function wrapGroup(){
    const source=global.NpcAvatarPreview?.getCachedPortraitCosmetics?.()?.optionCache?.get?.(WRAP_SOURCE);
    if(!source)return null;
    if(wrapGroupCache?.source===source)return wrapGroupCache.group;
    const only=list=>Array.isArray(list)?list.filter(layer=>WRAP_LAYER.test(String(layer?.url||''))):list;
    const variantLayers=Object.fromEntries(Object.entries(source.variantLayers||{}).map(([key,list])=>[key,only(list)]));
    const group={...source,id:WRAP_SOURCE+'__shoulder_wrap_mask',layers:only(source.layers||[]),variantLayers};
    wrapGroupCache={source,group};
    return group;
  }
  const mirrored = () => pauldronMask.mode === 'mirror' || pauldronMask.mode === 'wrap';
  // Per-overwear fit of the shoulder-wrap mask: each poncho, coat or cloak sits on the shoulder a little
  // differently, so the wrap sprite can be moved, scaled, skewed and rotated (about its own centre) per piece.
  // Keys: "<overwear id>::<species>::<gender>", "<overwear id>::<species>", "<overwear id>", "*".
  // Units: x/y fractions of the portrait canvas, scaleX/scaleY factors, skewX/skewY/rot degrees.
  // Data: config/overwear-shoulder-wrap-fit.json, or LocalDBOverrides 'overwearShoulderWrapFit' (camera geometry lab).
  const FIT_ID = 'overwearShoulderWrapFit', FIT_PATH = 'config/overwear-shoulder-wrap-fit.json', FIT_SCHEMA = 'hobunji_overwear_shoulder_wrap_fit.v1';
  const FIT_KEYS = ['x','y','scaleX','scaleY','skewX','skewY','rot'];
  const IDENTITY_FIT = Object.freeze({x:0,y:0,scaleX:1,scaleY:1,skewX:0,skewY:0,rot:0});
  // One canonical artwork grid, independent of sprite/viewport resolution. Runs are [start,length] pairs.
  const OUTLINE_SIZE=200,OUTLINE_PIXELS=OUTLINE_SIZE*OUTLINE_SIZE;
  function cleanOutline(raw){
    if(!Array.isArray(raw)||raw.length%2||raw.length>OUTLINE_PIXELS*2)return null;
    const out=[];let end=0;
    for(let i=0;i<raw.length;i+=2){
      const start=raw[i],length=raw[i+1];
      if(!Number.isInteger(start)||!Number.isInteger(length)||start<end||length<1||start+length>OUTLINE_PIXELS)return null;
      out.push(start,length);end=start+length;
    }
    return out;
  }
  function encodeOutline(bits){
    const runs=[];
    for(let i=0;i<OUTLINE_PIXELS;){if(!bits[i]){i++;continue;}const start=i;while(i<OUTLINE_PIXELS&&bits[i])i++;runs.push(start,i-start);}
    return runs;
  }
  const decodedOutlines=new WeakMap(); // Decode once per immutable authored run array, not per wing draw.
  function decodeOutline(runs){
    if(!Array.isArray(runs))return null;
    let bits=decodedOutlines.get(runs);if(bits)return bits;
    bits=new Uint8Array(OUTLINE_PIXELS);
    for(let i=0;i<runs.length;i+=2)bits.fill(1,runs[i],runs[i]+runs[i+1]);
    decodedOutlines.set(runs,bits);return bits;
  }
  function outlineFromAlpha(alpha){
    const bits=new Uint8Array(OUTLINE_PIXELS),n=OUTLINE_SIZE;
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=y*n+x;if(alpha[i]<=24)continue;
      if(x===0||x===n-1||y===0||y===n-1||alpha[i-1]<=24||alpha[i+1]<=24||alpha[i-n]<=24||alpha[i+n]<=24)bits[i]=1;
    }
    return bits;
  }
  function outlineFromCanvas(source){
    const canvas=global.document.createElement('canvas');canvas.width=canvas.height=OUTLINE_SIZE;
    const c=canvas.getContext('2d',{willReadFrequently:true});c.imageSmoothingEnabled=false;c.drawImage(source,0,0,OUTLINE_SIZE,OUTLINE_SIZE);
    const rgba=c.getImageData(0,0,OUTLINE_SIZE,OUTLINE_SIZE).data,alpha=new Uint8Array(OUTLINE_PIXELS);
    for(let i=0;i<alpha.length;i++)alpha[i]=rgba[i*4+3];
    return outlineFromAlpha(alpha);
  }
  function outlineIntersects(bits,x0,y0,x1,y1){
    // Clip to the portrait grid before traversing; never walk off-canvas or allocate per frame.
    if(!bits||!Number.isFinite(x0)||!Number.isFinite(y0)||!Number.isFinite(x1)||!Number.isFinite(y1))return false;
    const n=OUTLINE_SIZE,dx=x1-x0,dy=y1-y0;
    if(Math.hypot(dx,dy)<1e-8)return false;
    let lo=0,hi=1;
    for(let axis=0;axis<2;axis++){
      const p=axis?y0:x0,d=axis?dy:dx;
      if(!d){if(p<0||p>=1)return false;continue;}
      const a=-p/d,b=(1-1e-10-p)/d;lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
      if(lo>hi)return false;
    }
    const ax=(x0+dx*lo)*n,ay=(y0+dy*lo)*n,bx=(x0+dx*hi)*n,by=(y0+dy*hi)*n;
    let x=Math.max(0,Math.min(n-1,Math.floor(ax))),y=Math.max(0,Math.min(n-1,Math.floor(ay)));
    const ex=Math.max(0,Math.min(n-1,Math.floor(bx))),ey=Math.max(0,Math.min(n-1,Math.floor(by)));
    const vx=bx-ax,vy=by-ay,sx=Math.sign(vx),sy=Math.sign(vy);
    const tx=vx?1/Math.abs(vx):Infinity,ty=vy?1/Math.abs(vy):Infinity;
    let nx=vx?((sx>0?x+1-ax:ax-x)*tx):Infinity,ny=vy?((sy>0?y+1-ay:ay-y)*ty):Infinity;
    const hit=(a,b)=>a>=0&&a<n&&b>=0&&b<n&&bits[b*n+a]!==0;
    for(let i=0;i<=n*2;i++){
      if(hit(x,y))return true;
      if(x===ex&&y===ey)return false;
      if(Math.abs(nx-ny)<1e-10){if(hit(x+sx,y)||hit(x,y+sy))return true;x+=sx;y+=sy;nx+=tx;ny+=ty;}
      else if(nx<ny){x+=sx;nx+=tx;}else{y+=sy;ny+=ty;}
    }
    return false;
  }
  function cleanFit(raw){
    if(!raw||typeof raw!=='object')return null;
    const n=(k,d,a,b)=>{const v=Number(raw[k]);return Number.isFinite(v)?Math.max(a,Math.min(b,Math.round(v*10000)/10000)):d;};
    const fit={x:n('x',0,-.5,.5),y:n('y',0,-.5,.5),scaleX:n('scaleX',1,.1,4),scaleY:n('scaleY',1,.1,4),skewX:n('skewX',0,-70,70),skewY:n('skewY',0,-70,70),rot:n('rot',0,-180,180)};
    if(raw.influenceRadius!=null)fit.influenceRadius=n('influenceRadius',.35,.02,1);
    const sectors=cleanSectors(raw.sectors);
    if(sectors)fit.sectors=sectors; // Present (even empty) = gated; absent = always masked.
    const outline=cleanOutline(raw.outline);if(outline){fit.outline=outline;const opening=cleanOutline(raw.outlineOpening);if(opening)fit.outlineOpening=opening;} // Explicit erased pixels survive differences between the fitter and live raster.
    else if(raw.outlineAuto===true)fit.outlineAuto=true; // Explicit automatic mode can override a generic inherited edited boundary.
    return FIT_KEYS.some(k=>fit[k]!==IDENTITY_FIT[k])||sectors||outline||fit.outlineAuto||fit.influenceRadius!=null?fit:null;
  }
  function normalizeFitConfig(raw){
    const fits={};
    for(const [key,value] of Object.entries(raw?.fits||{})){const fit=cleanFit(value);if(fit)fits[String(key).toLowerCase()]=fit;}
    return {schema:FIT_SCHEMA,fits};
  }
  let fitConfig = normalizeFitConfig(null);
  function overwearId(profile){
    const arm=profile?.armCosmetic,torso=profile?.torsoCosmetic;
    if(worn(arm))return String(arm.id||'');
    if(torso?.slot!=='torso'&&worn(torso))return String(torso.id||'');
    return '';
  }
  function fitKeys(profile,data){
    const id=overwearId(profile).toLowerCase(),species=String(data?.speciesId||'').toLowerCase().replace(/_/g,'-'),gender=String(data?.gender||'male').toLowerCase();
    return id?[id+'::'+species+'::'+gender,id+'::'+species,id,'*']:['*'];
  }
  function fitFor(profile,data){
    for(const key of fitKeys(profile,data))if(fitConfig.fits[key])return fitConfig.fits[key];
    return IDENTITY_FIT;
  }
  // Redraws a baked mask canvas with the fit, about the bounding box centre of its opaque pixels.
  function fitCanvas(canvas,fit){
    if(!fit||fit===IDENTITY_FIT||!canvas?.getContext||FIT_KEYS.every(k=>fit[k]===IDENTITY_FIT[k]))return canvas;
    const w=canvas.width,h=canvas.height;
    let x0=w,y0=h,x1=-1,y1=-1;
    try{
      const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,w,h).data;
      for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(pixels[(y*w+x)*4+3]>8){if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;}
    }catch(_){return canvas;}
    if(x1<0)return canvas;
    const cx=(x0+x1+1)/2,cy=(y0+y1+1)/2,deg=Math.PI/180;
    const out=global.document.createElement('canvas');out.width=w;out.height=h;
    const ctx=out.getContext('2d');
    ctx.translate(cx+fit.x*w,cy+fit.y*h);ctx.rotate(fit.rot*deg);
    ctx.transform(1,Math.tan(fit.skewY*deg),Math.tan(fit.skewX*deg),1,0,0);
    ctx.scale(fit.scaleX,fit.scaleY);ctx.translate(-cx,-cy);
    ctx.drawImage(canvas,0,0);
    return out;
  }
  // The shoulder-wrap mask exactly as the game bakes it (fit applied), plus its mirror about the vertical line
  // at `mirrorAxis` (fraction of the canvas width; the game mirrors about the two shoulder targets' midpoint
  // live, the portrait centre is the static approximation). For the clothing fitter's overlay.
  async function previewShoulderWrapMask({profile,size=200,view='front',fit=null,mirrorAxis=.5,mirror=true}={}){
    const group=wrapGroup(),preview=global.NpcAvatarPreview;
    if(!group||!preview?.renderProfileToCanvas||!global.document)return null;
    const canvas=global.document.createElement('canvas');canvas.width=canvas.height=size;
    const masked={...profile,armCosmetic:group,torsoCosmetic:profile?.torsoCosmetic?.slot==='torso'?profile.torsoCosmetic:NONE,pauldron:NONE};
    await preview.renderProfileToCanvas(canvas,masked,{forceEyesOpen:true,onlyOverwear:true,portraitView:view,overwearExtras:[]});
    if(canvas.hobunjiOverwearOnly!==true)return null;
    const fitted=fitCanvas(canvas,fit?cleanFit(fit)||IDENTITY_FIT:IDENTITY_FIT);
    if(!mirror)return fitted;
    const out=global.document.createElement('canvas');out.width=out.height=size;
    const ctx=out.getContext('2d');ctx.drawImage(fitted,0,0);
    ctx.save();ctx.translate(2*mirrorAxis*size,0);ctx.scale(-1,1);ctx.drawImage(fitted,0,0);ctx.restore();
    return out;
  }
  function fitRepoUrl(){
    try{return new URL('../'+FIT_PATH,global.document?.currentScript?.src||'').href;}catch{return FIT_PATH;}
  }
  const fitUrl=fitRepoUrl();
  let fitGeneration=0,fitRevision=0; // Fit edits are checked once per owner; gate-only edits reuse the existing mask textures.
  async function loadFits(){
    const id=++fitGeneration;
    try{
      const raw=global.LocalDBOverrides?.loadDatabase?await global.LocalDBOverrides.loadDatabase(FIT_ID)
        :typeof global.fetch==='function'?await global.fetch(fitUrl).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json();}):null;
      if(raw&&id===fitGeneration){fitConfig=normalizeFitConfig(raw);fitRevision++;}
    }catch(error){if(id===fitGeneration)console.warn?.('[overwear-hand-occlusion] No shoulder-wrap fits loaded; masks use the sprite as drawn.',error);}
  }
  if(global.document){
    const start=()=>{loadFits();};
    if(global.document.readyState==='loading')global.document.addEventListener('DOMContentLoaded',start,{once:true});else start();
  }
  let maskLayersVersion = 0;
  // Grip-direction gate: the mask only stamps while the hand's grip, seen from its solved shoulder target in
  // the PORTRAIT's own front artwork (X/Y, not depth), points into an authored sector. Left is mirrored
  // onto the right shoulder's artwork frame. 0 down, 90 artwork-right, 180 up, 270 artwork-left.
  // No sectors authored: always masked. Authored in tools/clothing-species-fit.
  const gate = { enabled: true };
  // Normalized [[start, end], ...] in degrees, end > start, each span within 0..360 (a span may wrap: end up to start+360).
  function cleanSectors(raw){
    if(!Array.isArray(raw))return null;
    const out=[];
    for(const pair of raw){
      if(!Array.isArray(pair)||pair.length!==2)continue;
      let a=Number(pair[0]),b=Number(pair[1]);
      if(!Number.isFinite(a)||!Number.isFinite(b))continue;
      let span=b-a;if(span===0)continue;if(span<0)span+=360; // [350, 20] wraps through 0.
      span=Math.min(360,span);a=((a%360)+360)%360;
      if(span>0)out.push([Math.round(a*100)/100,Math.round((a+span)*100)/100]);
      if(out.length>=24)break;
    }
    return out;
  }
  function portraitGripAngle(dx,dy,side,flipped){
    const horizontal=dx*(flipped?-1:1)*(side==='left'?-1:1); // Mirror the opposite hand into the right-shoulder artwork frame.
    return Math.hypot(horizontal,dy)<1e-5?null:((Math.atan2(horizontal,-dy)*180/Math.PI)+360)%360;
  }
  function angleInSectors(angle,sectors){
    for(const [a,b] of sectors){const d=((angle-a)%360+360)%360;if(d<=b-a)return true;}
    return false;
  }
  function finish(){ pending?.(); }
  function inScene(mesh,scene){
    for(let node=mesh;node;node=node.parent){ if(node.visible===false)return false; if(node===scene)return true; }
    return false;
  }
  const worn = group => !!group && group.id !== 'none' && (group.layers?.length || group.id);
  function hasOverwear(profile){
    return !!(worn(profile?.armCosmetic) || (profile?.torsoCosmetic?.slot !== 'torso' && worn(profile?.torsoCosmetic)));
  }
  // True when the selected mask layers have anything worn to cut with.
  // The pauldron the mask is cut from: the worn one, else (persist/mirror) the stand-in from the cosmetics catalog.
  function maskPauldron(profile){
    if(pauldronMask.mode==='wrap')return hasOverwear(profile)?wrapGroup():null; // Only under overwear: bare shoulders need no cap.
    if(worn(profile?.pauldron))return profile.pauldron;
    if(pauldronMask.mode==='worn')return null;
    const catalog=global.NpcAvatarPreview?.getCachedPortraitCosmetics?.()?.optionCache;
    const standIn=catalog?.get?.(pauldronMask.fallback);
    return standIn?.slot==='pauldron'&&worn(standIn)?standIn:null;
  }
  function hasMaskArt(profile){
    return !!((maskLayers.overwear && hasOverwear(profile)) || (maskLayers.pauldron && maskPauldron(profile)));
  }
  // Recover the erased boundary from the original silhouette. Each column has
  // one representative opening height; interpolate gaps between painted columns.
  function erasedOutlineProfiles(original,retained){
    const n=OUTLINE_SIZE,result=[null,null];if(!original||!retained)return result;
    for(let side=0;side<2;side++){
      const from=side*n/2,to=from+n/2,ys=new Float32Array(n);ys.fill(NaN);
      let first=-1,last=-1;
      for(let x=from;x<to;x++){
        let sum=0,count=0;
        for(let y=0;y<n;y++){const p=y*n+x;if(original[p]&&!retained[p]){sum+=y+.5;count++;}}
        if(count){ys[x]=sum/count/n;if(first<0)first=x;last=x;}
      }
      if(first<0)continue;
      let previous=first;
      for(let x=first+1;x<=last;x++)if(Number.isFinite(ys[x])){
        for(let k=previous+1;k<x;k++)ys[k]=ys[previous]+(ys[x]-ys[previous])*(k-previous)/(x-previous);
        previous=x;
      }
      ys.fill(ys[first],from,first);ys.fill(ys[last],last+1,to);
      result[side]={ys,first,last,pin:Math.max(.025,side===0?.5-(last+.5)/n:(first+.5)/n-.5)};
    }
    return result;
  }
  function openingY(profile,u){
    const n=OUTLINE_SIZE,x=Math.max(profile.first,Math.min(profile.last,u*n-.5)),i=Math.floor(x);
    return profile.ys[i]+(profile.ys[Math.min(profile.last,i+1)]-profile.ys[i])*(x-i);
  }
  // Cache the actual garment envelope in canonical artwork coordinates.
  function fabricBounds(source){
    const bits=outlineFromCanvas(source),n=OUTLINE_SIZE,lo=new Float32Array(n),hi=new Float32Array(n);
    lo.fill(NaN);hi.fill(NaN);
    for(let x=0;x<n;x++)for(let y=0;y<n;y++)if(bits[y*n+x]){
      if(!Number.isFinite(hi[x]))hi[x]=.5-y/n;
      lo[x]=.5-(y+1)/n;
    }
    return {lo,hi};
  }
  function inwardFabricDisplacement(x,y,seam,sx,sy,gx,gy,w,h,amount,out,opening,flip,bounds,radius=.35){
    out.x=out.y=0;
    if(!bounds||!opening||!(w>0&&h>0&&amount>0))return out;
    const u=.5+(flip?-x:x)/w,n=OUTLINE_SIZE,i=Math.max(0,Math.min(n-1,Math.floor(u*n)));
    const q=Math.max(0,Math.min(n-1,u*n-.5)),a=Math.floor(q),b=Math.min(n-1,a+1),tq=q-a;
    const blend=values=>Number.isFinite(values[a])&&Number.isFinite(values[b])?values[a]+(values[b]-values[a])*tq:values[i];
    const lo=blend(bounds.lo)*h,hi=blend(bounds.hi)*h;
    if(!Number.isFinite(lo)||!(hi>lo))return out;
    const anchor=(.5-openingY(opening,u))*h;
    const lower=opening.lower??(Math.abs(anchor-lo)<=Math.abs(anchor-hi));
    const edge=lower?lo:hi,opposite=lower?hi:lo;
    const rise=(gy-sy)*Math.min(1,Math.abs(x-sx)/Math.max(Math.abs(gx-sx),w*.015));
    const target=lower?Math.max(lo,Math.min(hi-(hi-lo)*.05,sy+rise)):Math.min(hi,Math.max(lo+(hi-lo)*.05,sy+rise));
    const pin=Math.max(0,Math.min(1,Math.abs(x-seam)/(w*opening.pin)));
    const gapDistance=Math.max(0,opening.first/ n-u,u-(opening.last+1)/n);
    const falloff=Math.max(0,1-gapDistance/Math.max(.02,radius));
    const weight=pin*pin*(3-2*pin)*falloff*falloff*(3-2*falloff)*Math.min(1,amount);
    // Move the opening inward, pin the opposite edge, and translate transparent
    // padding continuously so interpolation does not fold the plane.
    const t=Math.max(0,Math.min(1,(y-opposite)/(edge-opposite)));
    out.y=(target-edge)*t*weight;return out;
  }
  // Pure XY warp, x and z remain unchanged. Map the erased edge to the arm line
  // through the shoulder, and stretch/compress each vertical column monotonically
  // between fixed top/bottom bounds. No triangle can reverse in the artwork plane.
  function fabricDisplacement(x,y,seam,sx,sy,gx,gy,width,height,amount,out,opening,flipped=false){
    out.x=0;out.y=0;
    if(!(width>0&&height>0&&amount>0))return out;
    const dx=gx-sx,dy=gy-sy;if(Math.hypot(dx,dy)<1e-6)return out;
    const half=height*.5,clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
    const u=.5+(flipped?-x:x)/width;
    const anchor=clamp(opening?(.5-openingY(opening,u))*height:sy-height*.12,-half+height*.02,half-height*.02);
    // Limit travel to the arm's vertical reach; a horizontal arm aligns the gap
    // exactly with shoulder Y, rather than following the hand's distance.
    const rise=dy*Math.min(1,Math.abs(x-sx)/Math.max(Math.abs(dx),width*.015));
    const target=clamp(sy+clamp(rise,-Math.abs(dy),Math.abs(dy)),-half+height*.02,half-height*.02);
    const pin=clamp(Math.abs(x-seam)/(width*(opening?.pin||.16)),0,1);
    const weight=pin*pin*(3-2*pin)*clamp(amount,0,1);
    const mapped=y<=anchor?-half+(y+half)*(target+half)/(anchor+half):target+(y-anchor)*(half-target)/(half-anchor);
    out.y=(mapped-y)*weight;return out;
  }
  function createFabric(THREE,root,sampleArm){
    const api=global.PNGPlaneAvatar,data=root.userData;
    let records=[],plane=null,sourceGeometry=null,frontSplit=null,backSplit=null,lastFrame=-1,lastWorldFrame=null,lastRenderer=null,lastTime=0,active=false;
    let bounds=null; // Cached intersection of front and rear garment envelopes.
    let breathConfig=null,breathAmount=0; // Inherit the optional portrait GPU breathing field.
    let amounts=[0,0]; // Smoothed independently for the two physical halves.
    const contact=[{sx:0,sy:0,gx:0,gy:0},{sx:0,sy:0,gx:0,gy:0}]; // Last contacting arm direction, retained during release.
    const delta={x:0,y:0}; // Reused displacement result for each mesh vertex.
    const sideByHand={left:0,right:1}; // Current artwork half for each solved shoulder.
    const front=()=>data.sourceCanvas,back=()=>data.backCanvas;
    function restoreBase(){
      if(!active)return;
      if(front()&&data.frontTexture){api.drawVariantCanvas(data.frontTexture.image,front());data.frontTexture.needsUpdate=true;}
      if(back()&&data.backTexture){api.drawVariantCanvas(data.backTexture.image,back(),{flipX:true});data.backTexture.needsUpdate=true;}
    }
    function release(restore=true){
      if(restore)restoreBase();
      for(const rec of records){rec.mesh.parent?.remove(rec.mesh);rec.mesh.geometry.dispose();for(const pair of rec.stencil||[]){pair.stamp.dispose();pair.release.dispose();}for(const material of rec.mesh.material){material.map?.dispose();material.dispose();}}
      records=[];active=false;sourceGeometry=null;frontSplit=backSplit=null;amounts=[0,0];lastFrame=-1;lastWorldFrame=null;
    }
    function copyLayer(target,source,side,flip){
      api.drawVariantCanvas(target,source,{flipX:flip});
      if(side==null)return;
      const c=target.getContext('2d'),half=Math.floor(target.width/2);
      if(side===0)c.clearRect(half,0,target.width-half,target.height);else c.clearRect(0,0,half,target.height);
    }
    function makeLayer(name,side,offset){
      const maps=[frontSplit,backSplit].map((split,i)=>{
        const layer=side==null?split.foreground:split.fabric;
        const canvas=global.document.createElement('canvas');copyLayer(canvas,layer,side,i===1);
        return api.makePortraitTexture(THREE,canvas,'wing_fabric_'+name+'_'+i,i?'back':'front');
      });
      const mats=plane.material.map((material,i)=>{
        const m=material.clone();m.map=maps[i];m.name='wing_fabric_'+name+'_'+i;
        m.polygonOffset=true;m.polygonOffsetFactor=0;m.polygonOffsetUnits=-offset;
        m.needsUpdate=true;return m; // Preserve the canonical portrait's depth-write / blend policy.
      });
      const geometry=side==null?sourceGeometry.clone():(api.buildOverwearSurface?.(plane)||sourceGeometry.clone()),mesh=new THREE.SkinnedMesh(geometry,mats);
      mesh.name='KenkariOverwear_'+name;mesh.frustumCulled=false;mesh.renderOrder=plane.renderOrder+offset*.001;
      mesh.userData.hobunjiOverwearFabricLayer=true;mesh.userData.isPngPlane=true;mesh.userData.noOutline=true;
      mesh.layers.mask=plane.layers.mask;mesh.layers.disable(global.HobunjiRenderLayers?.SHELL_OUTLINE??1);mesh.raycast=()=>{};
      plane.add(mesh);mesh.bindMode=plane.bindMode;mesh.bind(plane.skeleton,plane.bindMatrix);
      global.PngPlaneOutlineOccluder?.registerDepthMesh?.(mesh); // PNG depth only, never a generated outline.
      // Match the portrait's depth-only torso curve, using the same authored dimensions.
      global.HobunjiPortraitTorsoWrap?.attach?.(THREE,mesh,{width:data.portraitModelWidth,height:data.portraitModelHeight,neckY:data.neckRig?.neckLocal?.y,shoulderY:data.neckRig?.shoulderLocalY});
      if(breathConfig){global.PortraitGpuBreathing?.prepare?.(THREE,mesh,...breathConfig);global.PortraitGpuBreathing?.setAmount?.(mesh,breathAmount);}
      const pos=geometry.attributes.position;
      if(side!=null)pos.setUsage?.(THREE.DynamicDrawUsage);
      const rest=side==null?null:pos.array.slice();
      // Inactive fabric itself supplies the stencil, not the old generic shoulder cap.
      const stencil=side==null?null:mats.map(m=>{
        const stamp=m.clone(),release=m.clone();
        const state={colorWrite:false,depthWrite:false,depthTest:false,transparent:false,alphaTest:global.HobunjiSpritePngSurface?.maskAlphaTest?.()||.35,
          stencilWrite:true,stencilWriteMask:BIT,stencilFunc:THREE.AlwaysStencilFunc,stencilRef:BIT,stencilFuncMask:BIT,
          stencilFail:THREE.KeepStencilOp,stencilZFail:THREE.KeepStencilOp};
        Object.assign(stamp,state,{stencilZPass:THREE.ReplaceStencilOp});Object.assign(release,state,{stencilZPass:THREE.ZeroStencilOp});
        stamp.needsUpdate=release.needsUpdate=true;return {texture:m.map,stamp,release};
      });
      const rec={mesh,side,rest,stencil,dirty:false};
      mesh.onBeforeRender=renderer=>update(renderer);
      return rec;
    }
    function sync(){
      const a=front()?.hobunjiOverwearSplit,b=back()?.hobunjiOverwearSplit;
      const next=data.neckRig?.skinnedPlane;
      if(!a||!b||!next?.isSkinnedMesh||!Array.isArray(next.material)||next.material.length!==2||!next.geometry?.attributes?.position){
        if(active)release(true);return false;
      }
      const unchanged=active&&next===plane&&next.geometry===sourceGeometry&&a===frontSplit&&b===backSplit;
      if(!active||next!==plane||next.geometry!==sourceGeometry){
        release(false);plane=next;sourceGeometry=next.geometry;frontSplit=a;backSplit=b;
        try{records.push(makeLayer('left',0,1));records.push(makeLayer('right',1,1));records.push(makeLayer('foreground',null,2));active=true;}
        catch(error){release(false);data.hobunjiOverwearFabricError=String(error?.message||error);return false;}
      }else if(!unchanged){
        frontSplit=a;backSplit=b;
        for(const rec of records)for(let i=0;i<2;i++){
          const map=rec.mesh.material[i].map,split=i?b:a;
          copyLayer(map.image,rec.side==null?split.foreground:split.fabric,rec.side,i===1);map.needsUpdate=true;
        }
      }
      if(!unchanged){bounds=fabricBounds(a.fabric);const rear=fabricBounds(b.fabric);for(let i=0;i<OUTLINE_SIZE;i++){const j=OUTLINE_SIZE-1-i;bounds.lo[i]=Math.max(bounds.lo[i],rear.lo[j]);bounds.hi[i]=Math.min(bounds.hi[i],rear.hi[j]);}}
      api.drawVariantCanvas(data.frontTexture.image,a.base);data.frontTexture.needsUpdate=true;
      api.drawVariantCanvas(data.backTexture.image,b.base,{flipX:true});data.backTexture.needsUpdate=true;
      data.hobunjiOverwearFabricError=null;return true;
    }
    function update(renderer){
      if(!active)return;
      const worldFrame=global.RenderHooks?.currentWorldFrame?.(),frame=renderer?.info?.render?.frame;
      if(renderer===lastRenderer&&(worldFrame?worldFrame===lastWorldFrame:frame!=null&&frame===lastFrame))return;
      lastRenderer=renderer;lastWorldFrame=worldFrame;lastFrame=frame;
      // Coverage edits are synchronized by refreshSinglePlaneAvatarModel, never mutate a scene during a draw.
      const now=global.performance?.now?.()||Date.now(),dt=lastTime?Math.min(.1,Math.max(0,(now-lastTime)/1000)):1/60;lastTime=now;
      const w=data.portraitModelWidth,h=data.portraitModelHeight,flip=api.getPortraitsFlipped?.()===true;
      const left=sampleArm('left'),right=sampleArm('right');
      // Map each hand to the physical half containing its own shoulder, then to canonical artwork texture half.
      if(left)sideByHand.left=(left.sx<0?0:1)^(flip?1:0);
      if(right)sideByHand.right=(right.sx<0?0:1)^(flip?1:0);
      for(const rec of records){
        if(rec.side==null)continue;
        const meshSide=flip?1-rec.side:rec.side;
        const sample=sideByHand.left===rec.side?left:sideByHand.right===rec.side?right:null;
        const target=sample?.hit?1:0,old=amounts[rec.side],amount=old+(target-old)*(1-Math.exp(-dt*(target?18:11)));
        const pose=contact[rec.side];if(target){pose.sx=sample.sx;pose.sy=sample.sy;pose.gx=sample.gx;pose.gy=sample.gy;pose.opening=sample.openings?.[rec.side]||null;pose.radius=sample.radius;if(pose.opening&&bounds){const u=(pose.opening.first+pose.opening.last+1)/(2*OUTLINE_SIZE),i=Math.floor(u*OUTLINE_SIZE),a=.5-openingY(pose.opening,u);pose.opening.lower=Math.abs(a-bounds.lo[i])<=Math.abs(a-bounds.hi[i]);}}
        amounts[rec.side]=amount<.001?0:amount>.999?1:amount;
        if(!amounts[rec.side]){
          if(rec.dirty){rec.mesh.geometry.attributes.position.array.set(rec.rest);rec.mesh.geometry.attributes.position.needsUpdate=true;rec.dirty=false;}continue;
        }
        const position=rec.mesh.geometry.attributes.position,arr=position.array,rest=rec.rest;
        for(let i=0;i<arr.length;i+=3){
          const x=rest[i],y=rest[i+1];
          if((x<0?0:1)!==meshSide){arr[i]=x;arr[i+1]=y;continue;}
          inwardFabricDisplacement(x,y,0,pose.sx,pose.sy,pose.gx,pose.gy,w,h,amounts[rec.side],delta,pose.opening,flip,bounds,pose.radius);
          arr[i]=x+delta.x;arr[i+1]=y+delta.y;
        }
        position.needsUpdate=true;rec.dirty=true;
      }
    }
    function stencilDraws(scene){
      const draws=[];
      for(const rec of records){
        if(rec.side==null||amounts[rec.side]>0||!inScene(rec.mesh,scene))continue;
        // When both sides rest, the whole coat masks. When one moves, only
        // its stationary opposite half can mask; never stamp moving fabric.
        for(const group of rec.mesh.geometry.groups){
          const index=group.materialIndex,face=rec.stencil[index],source=rec.mesh.material[index];
          if(face&&source?.visible!==false)draws.push({mesh:rec.mesh,group,face,source});
        }
      }
      return draws;
    }
    function prepareBreathing(decomp,rect,width,height){breathConfig=[decomp,rect,width,height];for(const rec of records)global.PortraitGpuBreathing?.prepare?.(THREE,rec.mesh,...breathConfig);}
    function setBreathAmount(value){breathAmount=value;for(const rec of records)global.PortraitGpuBreathing?.setAmount?.(rec.mesh,value);}
    return {sync,update,stencilDraws,prepareBreathing,setBreathAmount,dispose:()=>release(true),get active(){return active;},debug:()=>({active,amounts:amounts.slice(),error:data.hobunjiOverwearFabricError||null})};
  }
  function create(THREE, root, profile){
    if(!root)return null;
    let generation=0, disposed=false, faces=null; // Only completed wardrobe generations own GPU resources.
    const stats={status:'none',stamps:0,releases:0,maskedDraws:0,fallbacks:0,failures:0,geometricSkips:0,frontClears:0,depthAwareFallbacks:0,gated:0,gripAngle:{left:null,right:null},outlineHit:{left:null,right:null}};
    let fabric=null; // Separate drawable fabric halves, only while split portrait layers are available.
    let automaticOutline=null,outlineFabricSource=null,originalOutline=null,openingRuns=null,openings=null; // Generated from the current isolated garment, not from a full portrait.
    let lastProfile,bakedLayers=-1,seenFitRevision=-1,waitingForCatalog=false,bakedFit=null; // bakedFit: this outfit's fit (gate sectors). // Profile and mask-layer setting of the current bake.
    let frontClear=null; // Colourless wing pass that zeroes the bit on the camera side of the portrait plane.
    const frontPlane={value:null}; // vec4 (world normal toward the camera, offset); shared uniform object, updated per draw.
    // Curved test (js/portrait-torso-wrap.js): the fragment in portrait-local space against the wrapped surface.
    const curve={inverse:{value:null},side:{value:null},on:{value:0},A:{value:null},B:{value:null},S0:{value:null},S1:{value:null},SW:{value:null}};
    let planeNormal=null,planeOrigin=null,cameraPoint=null; // Scratch, created with the first clear material.
    function frontClearMaterial(){
      if(frontClear)return frontClear;
      frontPlane.value=new THREE.Vector4();
      curve.inverse.value=new THREE.Matrix4();curve.side.value=new THREE.Vector2();curve.A.value=new THREE.Vector4();curve.B.value=new THREE.Vector4();curve.S0.value=new THREE.Vector4();curve.S1.value=new THREE.Vector4();curve.SW.value=new THREE.Vector4();
      planeNormal=new THREE.Vector3();planeOrigin=new THREE.Vector3();cameraPoint=new THREE.Vector3();
      frontClear=new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:false,depthTest:false,side:THREE.DoubleSide,
        stencilWrite:true,stencilWriteMask:BIT,stencilFunc:THREE.AlwaysStencilFunc,stencilRef:0,stencilFuncMask:BIT,
        stencilFail:THREE.KeepStencilOp,stencilZFail:THREE.KeepStencilOp,stencilZPass:THREE.ZeroStencilOp});
      frontClear.name='overwear_wing_front_clear';
      frontClear.onBeforeCompile=shader=>{
        shader.uniforms.hobunjiFrontPlane=frontPlane;
        Object.assign(shader.uniforms,{hobunjiPortraitInverse:curve.inverse,hobunjiCurveSide:curve.side,hobunjiCurved:curve.on,hobunjiTorsoWrapA:curve.A,hobunjiTorsoWrapB:curve.B,hobunjiTorsoWrapS0:curve.S0,hobunjiTorsoWrapS1:curve.S1,hobunjiTorsoWrapSW:curve.SW});
        const wrapGlsl=global.HobunjiPortraitTorsoWrap?.GLSL||'uniform vec4 hobunjiTorsoWrapA;\nuniform vec4 hobunjiTorsoWrapB;\nfloat hobunjiTorsoWrapZ(vec2 p){return 0.0;}';
        shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec3 vHobunjiWorld;')
          .replace('#include <project_vertex>','#include <project_vertex>\nvHobunjiWorld=(modelMatrix*vec4(transformed,1.0)).xyz;');
        shader.fragmentShader=shader.fragmentShader.replace('#include <common>','#include <common>\nvarying vec3 vHobunjiWorld;\nuniform vec4 hobunjiFrontPlane;\nuniform mat4 hobunjiPortraitInverse;\nuniform vec2 hobunjiCurveSide;\nuniform float hobunjiCurved;\n'+wrapGlsl)
          .replace('void main() {','void main() {\n\tif(hobunjiCurved>0.5){vec3 hobunjiLocal=(hobunjiPortraitInverse*vec4(vHobunjiWorld,1.0)).xyz;'+
            'if(hobunjiCurveSide.x*(hobunjiLocal.z-hobunjiTorsoWrapZ(hobunjiLocal.xy))<hobunjiCurveSide.y)discard;}'+
            '\n\telse if(dot(hobunjiFrontPlane.xyz,vHobunjiWorld)+hobunjiFrontPlane.w<0.0)discard;');
      };
      frontClear.customProgramCacheKey=()=>'hobunjiOverwearWingFrontClear';
      return frontClear;
    }
    // The owner's portrait plane (the neck rig's skinned body plane, else its face mesh), oriented toward the camera.
    // False when the camera is edge-on, where in front/behind is undefined: the whole mask then applies.
    function updateFrontPlane(camera){
      const plane=root.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.[0];
      if(!plane?.matrixWorld||!camera?.matrixWorld)return false;
      planeNormal.set(0,0,1).transformDirection(plane.matrixWorld);
      planeOrigin.setFromMatrixPosition(plane.matrixWorld);
      if(camera.isOrthographicCamera)cameraPoint.set(0,0,1).transformDirection(camera.matrixWorld).multiplyScalar(1e3).add(planeOrigin);
      else cameraPoint.setFromMatrixPosition(camera.matrixWorld);
      const side=cameraPoint.sub(planeOrigin).dot(planeNormal);
      if(Math.abs(side)<1e-4)return false;
      if(side<0)planeNormal.negate();
      const height=(Number(root.userData?.portraitModelHeight)||.9)*(root.matrixWorld?.getMaxScaleOnAxis?.()||1); // World portrait height.
      const thickness=Math.max(.004,clothingThickness*height);
      frontPlane.value.set(planeNormal.x,planeNormal.y,planeNormal.z,-planeNormal.dot(planeOrigin)-thickness);
      // With the torso wrap, test against the curved surface instead (same shape as the portrait shader).
      const wrap=global.HobunjiPortraitTorsoWrap;
      curve.on.value=wrap?.shaderValues?.(plane,curve.A.value,curve.B.value,curve.S0.value,curve.S1.value,curve.SW.value)?1:0; // Curve + shrinkwrap spheres.
      if(curve.on.value){
        curve.inverse.value.copy(plane.matrixWorld).invert();
        const e=plane.matrixWorld.elements,zScale=Math.hypot(e[8],e[9],e[10])||1; // World length of one local z unit.
        curve.side.value.set(side>0?1:-1,thickness/zScale);
      }
      return true;
    }
    function releaseFaces(){
      finish();
      if(faces)for(const set of Object.values(faces))disposeLayer(set);
      faces=null;
      frontClear?.dispose();frontClear=null;
    }
    function disposeLayer(set){
      for(const face of Object.values(set||{})){if(!face)continue;face.texture.dispose();face.stamp.dispose();face.release.dispose();}
    }
    function makeFace(canvas,face){
      // Inspect alpha once at bake time, never on a draw. Missing artwork or
      // a fully transparent resolved outfit must not cost repeated stencil draws.
      const cutoff=global.HobunjiSpritePngSurface?.maskAlphaTest?.() || .35;
      try{
        const pixels=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,canvas.width,canvas.height).data;
        let occupied=false;
        for(let i=3;i<pixels.length;i+=4)if(pixels[i]>=cutoff*255){occupied=true;break;}
        if(!occupied)return null;
      }catch(_){ /* A readable GPU texture may still have an unavailable CPU readback. */ }
      const texture=global.PNGPlaneAvatar.makePortraitTexture(THREE,canvas,'owner_overwear_'+face,face); // Same UV flip control as the live portrait.
      const options={map:texture,side:THREE.FrontSide,alphaTest:cutoff,
        transparent:false,colorWrite:false,depthWrite:false,depthTest:false,stencilWrite:true,stencilWriteMask:BIT,
        stencilFunc:THREE.AlwaysStencilFunc,stencilRef:BIT,stencilFuncMask:BIT,stencilFail:THREE.KeepStencilOp,
        stencilZFail:THREE.KeepStencilOp,stencilZPass:THREE.ReplaceStencilOp};
      const stamp=new THREE.MeshBasicMaterial(options); // Separate immutable stencil operations for WebGPU pipeline caches.
      const release=new THREE.MeshBasicMaterial({...options,stencilZPass:THREE.ZeroStencilOp});
      return {texture,stamp,release};
    }
    // The same mask flipped about a vertical axis (set per draw: mid-way between the two solved shoulder targets),
    // so a one-shoulder pauldron's shape also covers the other shoulder.
    function mirrorFace(base){
      const texture=base.texture.clone();texture.wrapS=THREE.ClampToEdgeWrapping;texture.needsUpdate=true;
      const stamp=base.stamp.clone(),release=base.release.clone();stamp.map=texture;release.map=texture;
      return {texture,stamp,release,mirrorOf:base};
    }
    const mirrorShoulder={a:null,b:null,inv:null};
    // Mesh-UV x of the axis between the two shoulder targets (0.5 = the portrait centre line when unknown).
    function mirrorAxis(mesh){
      const left=handBySide.left,right=handBySide.right;
      const a=mirrorShoulder.a||(mirrorShoulder.a=new THREE.Vector3()),b=mirrorShoulder.b||(mirrorShoulder.b=new THREE.Vector3()),inv=mirrorShoulder.inv||(mirrorShoulder.inv=new THREE.Matrix4());
      if(!left||!right||!left.shoulderWorld(a)||!right.shoulderWorld(b))return .5;
      inv.copy(mesh.matrixWorld).invert();a.applyMatrix4(inv);b.applyMatrix4(inv);
      const box=mesh.geometry.boundingBox||(mesh.geometry.computeBoundingBox(),mesh.geometry.boundingBox);
      const width=box.max.x-box.min.x;
      return width>1e-9?((a.x+b.x)/2-box.min.x)/width:.5;
    }
    function aimMirror(face,mesh){
      const source=face.mirrorOf.texture,t=face.texture,axis=mirrorAxis(mesh);
      // Source maps mesh u to texture u' = r·u + o; sampling the mirrored point 2·axis − u gives repeat −r, offset 2·axis·r + o.
      t.repeat.set(-source.repeat.x,source.repeat.y);t.offset.set(2*axis*source.repeat.x+source.offset.x,source.offset.y);
      t.updateMatrix?.();
    }
    async function refresh(nextProfile){
      const token=++generation; // Unequip and disposal immediately invalidate a pending bake.
      releaseFaces();automaticOutline=null;outlineFabricSource=null;originalOutline=null;openingRuns=null;openings=null;
      lastProfile=nextProfile;bakedLayers=maskLayersVersion;seenFitRevision=fitRevision;bakedFit=hasOverwear(nextProfile)?fitFor(nextProfile,root.userData):null;
      if(fabric?.sync()){stats.status='fabric';return true;} // No stencil textures or extra garment bake while the split fabric is active.
      // The stand-in masks come from the cosmetics catalog: if it is not loaded yet, retry on a later wing draw.
      waitingForCatalog=maskLayers.pauldron&&pauldronMask.mode!=='worn'&&!global.NpcAvatarPreview?.getCachedPortraitCosmetics?.();
      if(disposed||!hasMaskArt(nextProfile)){stats.status=waitingForCatalog?'waiting for cosmetics':'none';return false;}
      const avatar=global.PNGPlaneAvatar, preview=global.NpcAvatarPreview, data=root.userData;
      const source=data?.sourceCanvas;
      if(!avatar?.makePortraitTexture||!avatar?.portraitFaceMeshes||!preview?.renderProfileToCanvas||!source?.width||!source?.height){
        stats.status='unavailable';return false;
      }
      stats.status='baking';
      const shoulderCap=maskLayers.pauldron?maskPauldron(nextProfile):null;
      const wrapMode=pauldronMask.mode==='wrap';
      // Wrap mode draws the reduced poncho as the only overwear (no worn coat, torso overwear or pauldron).
      const pauldronProfile=!shoulderCap?nextProfile:wrapMode?{...nextProfile,armCosmetic:shoulderCap,torsoCosmetic:nextProfile?.torsoCosmetic?.slot==='torso'?nextProfile.torsoCosmetic:NONE,pauldron:NONE}
        :{...nextProfile,pauldron:shoulderCap};
      async function bake(view,layer){
        const canvas=global.document.createElement('canvas');canvas.width=source.width;canvas.height=source.height;
        await preview.renderProfileToCanvas(canvas,layer==='pauldron'?pauldronProfile:nextProfile,{forceEyesOpen:true,onlyOverwear:true,portraitView:view,
          overwearSkipBase:layer!=='overwear'&&!(layer==='pauldron'&&wrapMode),overwearExtras:layer==='pauldron'&&!wrapMode?['pauldron']:[]});
        if(canvas.hobunjiOverwearOnly!==true)throw Error('overwear-only compositor unavailable'); // Never accidentally mask the entire body.
        return canvas;
      }
      // One mask per layer (overwear, pauldron), so the grip-depth gate can switch each on and off on its own.
      async function bakeLayer(layer){
        const explicitRear=!!data.backCanvas; // A silhouette rear uses the same source orientation as the front.
        const [front,rear]=await Promise.all([layer==='overwear'?frontOverwear():bake('front',layer),explicitRear?bake('behind',layer):null]);
        if(disposed||token!==generation)return null;
        const fit=layer==='pauldron'&&wrapMode?fitFor(nextProfile,data):null; // Per-overwear placement of the shoulder wrap.
        const frontFit=fitCanvas(front,fit),rearFit=rear?fitCanvas(rear,fit):null;
        const out={front:makeFace(frontFit,'front'),back:makeFace(rearFit?avatar.makeVariantCanvas(rearFit,{flipX:true}):frontFit,'back')};
        if(layer==='pauldron'&&mirrored())for(const side of ['front','back'])if(out[side])out[side+'Mirror']=mirrorFace(out[side]);
        return out.front||out.back?out:null;
      }
      let frontOverwearPromise=null; // Share the actual garment bake with the optional full-overwear stencil layer.
      const frontOverwear=()=>frontOverwearPromise||=(bake('front','overwear'));
      try{
        const layers=[maskLayers.overwear&&hasOverwear(nextProfile)?'overwear':null,maskLayers.pauldron&&maskPauldron(nextProfile)?'pauldron':null].filter(Boolean);
        const auto=hasOverwear(nextProfile)&&!bakedFit?.outline?frontOverwear().then(outlineFromCanvas).catch(()=>null):Promise.resolve(null);
        const [baked,generated]=await Promise.all([Promise.all(layers.map(bakeLayer)),auto]);
        if(disposed||token!==generation){for(const set of baked)disposeLayer(set);return false;}
        automaticOutline=generated;
        faces={};layers.forEach((layer,i)=>{if(baked[i])faces[layer]=baked[i];});
        if(!Object.keys(faces).length){faces=null;stats.status='empty';return false;}
        stats.status='ready';return true;
      }catch(error){
        if(!disposed&&token===generation){releaseFaces();stats.status='failed: '+String(error?.message||error).slice(0,100);}
        return false;
      }
    }
    function faceDraws(scene,layers){
      const draws=[]; // At most two material groups of the exact current owner portrait.
      const data=root.userData;
      for(const mesh of global.PNGPlaneAvatar.portraitFaceMeshes(root)){
        if(!mesh?.geometry||!inScene(mesh,scene))continue;
        const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
        for(let index=0;index<materials.length;index++){
          const source=materials[index];
          if(!source||source.visible===false)continue;
          const name=String(source.name||'');
          const side=source.map===data.frontTexture||/avatar_.*front_material/.test(name)?'front':
            source.map===data.backTexture||/avatar_.*back_material/.test(name)?'back':null;
          if(!side)continue; // Never stamp hats, other owners, or unrelated meshes.
          const groups=materials.length>1?mesh.geometry.groups.filter(group=>group.materialIndex===index):[null];
          for(const layer of layers){
            for(const face of [faces[layer]?.[side],faces[layer]?.[side+'Mirror']])
              if(face)for(const group of groups)draws.push({mesh,group,face,source});
          }
        }
      }
      return draws;
    }
    function begin(renderer,scene,camera,material,mesh,wingGroup){
      const splitFabric=fabric?.active===true;
      if(splitFabric)fabric.update(renderer); // Active fabric skips stencil, stationary halves stamp their exact art.
      if(root.userData?.hobunjiPreviewDisableOverwearStencil===true)return; // Lab-only draw isolation; ordinary gameplay never sets this flag.
      if(!splitFabric&&(stats.status==='fabric'||bakedLayers!==maskLayersVersion||waitingForCatalog&&global.NpcAvatarPreview?.getCachedPortraitCosmetics?.())&&lastProfile!==undefined){refresh(lastProfile);return;} // Mask layers changed (lab): re-bake, draw unmasked meanwhile.
      if(!splitFabric&&seenFitRevision!==fitRevision&&lastProfile!==undefined){
        seenFitRevision=fitRevision;
        const next=hasOverwear(lastProfile)?fitFor(lastProfile,root.userData):null;
        if(FIT_KEYS.some(k=>(next||IDENTITY_FIT)[k]!==(bakedFit||IDENTITY_FIT)[k])||(!next?.outline&&bakedFit?.outline&&!automaticOutline)){refresh(lastProfile);return;}
        bakedFit=next; // Same transform: the new angular gate applies immediately, even during a pending bake.
      }
      if((!splitFabric&&!faces)||disposed||!material||material.depthTest===false||unsafe.has(renderer))return;
      if(!splitFabric&&global.HobunjiCameraRelativeHandGeometry?.geometricOverwearOcclusion?.(root,mesh)){stats.geometricSkips++;return;} // The wing is really behind the portrait (js/camera-relative-hand-geometry.js); no screen-space cut.
      finish();
      global.PantsGarmentRenderer?.finishFootOcclusion?.(); // The scratch bit is never shared by overlapping draws.
      if(material.colorWrite===false&&material.depthWrite===false)return; // Nothing to occlude in this submission.
      if(scene.overrideMaterial && !(material.userData?.hobunjiGeneratedShellOutline||material.userData?.hobunjiScreenOutlineMask))return;
      if(material.stencilWrite&&material.stencilFunc!==THREE.AlwaysStencilFunc){stats.fallbacks++;return;}
      const gpu=typeof renderer.drawObjectNow==='function',target=renderer.getRenderTarget?.();
      if(target?!target.stencilBuffer:gpu?renderer.stencil===false:!renderer.getContext?.()?.getContextAttributes?.()?.stencil){
        stats.fallbacks++;return;
      }
      if(!gpu&&(!renderer.renderBufferDirect||!renderer.state?.buffers?.stencil)){stats.fallbacks++;return;}
      const layers=splitFabric?null:Object.keys(faces).filter(layer=>gateOpen(layer,mesh));
      if(!splitFabric&&!layers.length){stats.gated++;return;}
      const draws=splitFabric?fabric.stencilDraws(scene):faceDraws(scene,layers);
      if(splitFabric&&!draws.length){stats.gated++;return;}
      if(!draws.length){stats.fallbacks++;return;}
      const saved=Object.fromEntries(keys.map(key=>[key,material[key]]));
      const attempted=[]; // Release every possibly submitted mask, including one whose driver threw.
      function submit(entry,release){
        const {mesh,group,face,source}=entry,mask=release?face.release:face.stamp;
        if(face.mirrorOf&&!release)aimMirror(face,mesh); // Release reuses the stamp's transform.
        const skinning=!!(mesh.isSkinnedMesh&&mesh.geometry.attributes?.skinIndex&&source.skinning!==false);
        if(mask.skinning!==skinning){mask.skinning=skinning;mask.needsUpdate=true;}
        if(gpu)return renderer.drawObjectNow(mesh,mask,scene,camera,group)!==false;
        mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
        mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
        renderer.renderBufferDirect(camera,scene,mesh.geometry,mask,mesh,group);
        return true;
      }
      pending=()=>{
        pending=null;Object.assign(material,saved);
        let failed=false;
        for(const entry of attempted)try{if(!submit(entry,true))failed=true;else stats.releases++;}catch(_){failed=true;}
        if(failed){
          stats.failures++;
          let cleared=false;
          if(!gpu)try{const buffer=renderer.state.buffers.stencil;buffer.setMask(BIT);buffer.setClear(0);renderer.clear(false,false,true);cleared=true;}catch(_){}finally{renderer.state?.buffers?.stencil?.setMask?.(0xff);renderer.state?.buffers?.stencil?.setTest?.(false);}
          if(!cleared)unsafe.add(renderer); // Never allow pants or another owner to reuse an uncleared bit.
        }
      };
      try{
        for(const entry of draws){
          attempted.push(entry);
          if(!submit(entry,false)){attempted.pop();finish();stats.fallbacks++;return;}
          stats.stamps++;
        }
        // Unmask the wing where it is in front of the portrait plane (same mesh, group and pose as the draw that follows).
        if(depthAware&&!splitFabric){
          if(gpu)stats.depthAwareFallbacks++;
          else if(frontClearMaterial()&&updateFrontPlane(camera)){
            const clear=frontClear,skinning=!!(mesh.isSkinnedMesh&&mesh.geometry?.attributes?.skinIndex&&material.skinning!==false);
            if(clear.skinning!==skinning){clear.skinning=skinning;clear.needsUpdate=true;}
            mesh.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld);
            mesh.normalMatrix.getNormalMatrix(mesh.modelViewMatrix);
            renderer.renderBufferDirect(camera,scene,mesh.geometry,clear,mesh,wingGroup||null);
            stats.frontClears++;
          }
        }
        Object.assign(material,{stencilWrite:true,stencilWriteMask:saved.stencilWrite?(saved.stencilWriteMask&~BIT):0,
          stencilFunc:THREE.NotEqualStencilFunc,stencilRef:(saved.stencilWrite?saved.stencilRef&~BIT:0)|BIT,
          stencilFuncMask:BIT,stencilFail:THREE.KeepStencilOp,
          stencilZFail:saved.stencilWrite?saved.stencilZFail:THREE.KeepStencilOp,
          stencilZPass:saved.stencilWrite?saved.stencilZPass:THREE.KeepStencilOp});
        stats.maskedDraws++;
      }catch(_){stats.failures++;finish();}
    }
    // Grip-depth gate. `hand` (from attach): {side, shoulderWorld(out), gripWorld(out)}, each filling a world Vector3.
    const handBySide={left:null,right:null};
    const hands=new WeakMap(),gateShoulder={v:null},gateGrip={v:null},gateInverse={m:null};
    // Front-artwork angle of the grip from the shoulder, mirrored into the right shoulder frame.
    function sampleHand(hand){
      const plane=root.userData?.neckRig?.skinnedPlane||global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.[0];
      if(!hand||!plane?.matrixWorld)return null;
      const shoulder=gateShoulder.v||(gateShoulder.v=new THREE.Vector3()),grip=gateGrip.v||(gateGrip.v=new THREE.Vector3()),inverse=gateInverse.m||(gateInverse.m=new THREE.Matrix4());
      if(!hand.shoulderWorld(shoulder)||!hand.gripWorld(grip))return null;
      inverse.copy(plane.matrixWorld).invert();shoulder.applyMatrix4(inverse);grip.applyMatrix4(inverse);
      const angle=portraitGripAngle(grip.x-shoulder.x,grip.y-shoulder.y,hand.side,global.PNGPlaneAvatar?.getPortraitsFlipped?.()===true);
      stats.gripAngle[hand.side]=angle==null?null:Math.round(angle);
      const w=root.userData?.portraitModelWidth,h=root.userData?.portraitModelHeight;
      const flip=global.PNGPlaneAvatar?.getPortraitsFlipped?.()===true?-1:1;
      if(fabric?.active){
        if(seenFitRevision!==fitRevision){seenFitRevision=fitRevision;bakedFit=fitFor(lastProfile,root.userData);}
        const source=root.userData.sourceCanvas?.hobunjiOverwearSplit?.fabric;
        if(source&&source!==outlineFabricSource&&!bakedFit?.outlineOpening){outlineFabricSource=source;originalOutline=outlineFromCanvas(source);automaticOutline=originalOutline;openingRuns=null;openings=null;}
        if(bakedFit?.outline&&openingRuns!==(bakedFit.outlineOpening||bakedFit.outline)){
          openingRuns=bakedFit.outlineOpening||bakedFit.outline;
          openings=erasedOutlineProfiles(bakedFit.outlineOpening?decodeOutline(openingRuns):originalOutline,decodeOutline(bakedFit.outline));
        }
        else if(!bakedFit?.outline){openingRuns=null;openings=null;}
      }
      const bits=bakedFit?.outline?decodeOutline(bakedFit.outline):automaticOutline;
      if(bits&&w>0&&h>0){const hit=outlineIntersects(bits,.5+flip*shoulder.x/w,.5-shoulder.y/h,.5+flip*grip.x/w,.5-grip.y/h);stats.outlineHit[hand.side]=hit;return {angle,hit,sx:shoulder.x,sy:shoulder.y,gx:grip.x,gy:grip.y,openings,radius:bakedFit?.influenceRadius??.35};}
      stats.outlineHit[hand.side]=null;return {angle,hit:null,sx:shoulder.x,sy:shoulder.y,gx:grip.x,gy:grip.y};
    }
    function gateOpen(layer,mesh){
      if(!gate.enabled)return true;
      const sample=sampleHand(hands.get(mesh)),sectors=bakedFit?.sectors;
      if(sample?.hit!=null)return sample.hit;
      if(bakedFit?.outline||automaticOutline)return false; // An available outline requires a known intersection, including an erased outline.
      if(!sectors)return false; // No known boundary or legacy gate: do not mask on a failed intersection.
      if(!sectors.length)return false;
      const angle=sample?.angle;return angle==null||angleInSectors(angle,sectors);
    }
    const installed=new WeakSet(); // Each replacement visual receives exactly one hook.
    function attach(mesh,hand){
      if(hand?.side&&typeof hand.shoulderWorld==='function'&&typeof hand.gripWorld==='function'){hands.set(mesh,hand);handBySide[hand.side]=hand;}
      if(installed.has(mesh))return;installed.add(mesh);
      const before=mesh.onBeforeRender,after=mesh.onAfterRender;
      mesh.onBeforeRender=function(renderer,scene,camera,geometry,material,group){
        before?.call(this,renderer,scene,camera,geometry,material,group);
        begin(renderer,scene,camera,material,this,group);
      };
      mesh.onAfterRender=function(...args){try{finish();}finally{after?.apply(this,args);}};
    }
    fabric=createFabric(THREE,root,side=>sampleHand(handBySide[side]));
    root.userData.hobunjiOverwearFabric=fabric;fabric.sync();
    refresh(profile);
    return {attach,refresh,dispose(){disposed=true;generation++;fabric.dispose();if(root.userData.hobunjiOverwearFabric===fabric)delete root.userData.hobunjiOverwearFabric;releaseFaces();},debug:()=>({...stats,fabric:fabric.debug()})};
  }
  global.HobunjiOverwearHandOcclusion=Object.freeze({create,finish,hasOverwear,
    setDepthAware(value){depthAware=value!==false;},isDepthAware:()=>depthAware,hasMaskArt,
    // Lab comparison: {overwear, pauldron}. Each owner re-bakes on its next wing draw.
    setMaskLayers(next={}){
      const o='overwear' in next?next.overwear!==false:maskLayers.overwear,p='pauldron' in next?next.pauldron===true:maskLayers.pauldron;
      if(o!==maskLayers.overwear||p!==maskLayers.pauldron){maskLayers.overwear=o;maskLayers.pauldron=p;maskLayersVersion++;}
      return {...maskLayers};
    },
    getMaskLayers:()=>({...maskLayers}),
    // {enabled}: apply the authored grip-direction sectors (on in the game; the lab can compare without).
    setGripGate(next={}){
      if('enabled' in next)gate.enabled=next.enabled!==false;
      return {...gate};
    },
    cleanSectors,angleInSectors,portraitGripAngle,fabricDisplacement,inwardFabricDisplacement,erasedOutlineProfiles,openingY,OUTLINE_SIZE,cleanOutline,encodeOutline,decodeOutline,outlineFromAlpha,outlineFromCanvas,outlineIntersects,
    getGripGate:()=>({...gate}),
    // {mode: 'wrap' (game) | 'worn' | 'persist' | 'mirror', fallback: cosmetic id}. Owners re-bake lazily.
    setPauldronMask(next={}){
      const mode=['wrap','worn','persist','mirror'].includes(next.mode)?next.mode:pauldronMask.mode,fallback=next.fallback?String(next.fallback):pauldronMask.fallback;
      if(mode!==pauldronMask.mode||fallback!==pauldronMask.fallback){pauldronMask.mode=mode;pauldronMask.fallback=fallback;maskLayersVersion++;}
      return {...pauldronMask};
    },
    getPauldronMask:()=>({...pauldronMask}),
    // Shoulder-wrap fits (camera geometry lab): the key the profile/root would use, and live edits.
    FIT_ID,FIT_PATH,IDENTITY_FIT,normalizeFitConfig,
    wrapFitKey:(profile,data)=>fitKeys(profile,data)[0],
    overwearIdOf:overwearId,
    getWrapFitConfig:()=>JSON.parse(JSON.stringify(fitConfig)),
    previewShoulderWrapMask,cleanFit,
    setWrapFit(key,fit){
      const k=String(key||'').toLowerCase();if(!k)return null;
      const clean=cleanFit(fit);fitGeneration++; // A load still in flight must not overwrite this edit.
      if(clean)fitConfig.fits[k]=clean;else delete fitConfig.fits[k];
      fitRevision++;return clean;
    },
    setWrapFitConfig(raw){fitGeneration++;fitConfig=normalizeFitConfig(raw);fitRevision++;}, // Cancels a pending loadFits.
    reloadWrapFits:loadFits,
    setClothingThickness(value){const n=Number(value);if(Number.isFinite(n))clothingThickness=Math.max(0,Math.min(.3,n));},getClothingThickness:()=>clothingThickness});
})(window);
