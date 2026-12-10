// Source-space wind rigidity masks. Shared by clothing fitter and portrait mask compositor.
(function(root){
  const createWindMaskAPI = function createWindMaskAPI(){
  'use strict';
  const MAX_PIXELS=4194304, MAX_RADIUS=128, ALPHA_THRESHOLD=12;
  const OPAQUE_THRESHOLD=230, INK_LIGHTNESS_MAX=0.12, UNREACHED=65535; // Near-black HSL lightness and nearly opaque eligibility.
  const SEAM_WIDTH=3, INK_DEPTH=16; // Native-pixel attachment guard and bounded thick/antialiased outline traversal.
  function assetKey(path){
    const key=String(path||'').replace(/^\.\//,'').replace(/^assets\//,'');
    return key&&!/^(?:[a-z]+:|\/)/i.test(key)&&!key.split('/').includes('..')?key:'';
  }
  function dimensions(width,height){
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>4096||height>4096||width*height>MAX_PIXELS)throw new Error('Invalid wind mask dimensions');
    return width*height;
  }
  function radius(value){const n=Number(value);return Number.isFinite(n)?Math.max(0,Math.min(MAX_RADIUS,Math.round(n))):0;}
  function normalizeRecord(raw){
    const width=raw?.width,height=raw?.height,n=dimensions(width,height);
    if(!Array.isArray(raw.manualRuns))throw new Error('Wind mask manualRuns must be an array');
    let end=0;
    const manualRuns=raw.manualRuns.map(run=>{
      if(!Array.isArray(run)||run.length!==3)throw new Error('Invalid wind mask run');
      const [start,length,value]=run;
      if(!Number.isInteger(start)||!Number.isInteger(length)||start<end||length<1||start+length>n||(value!==1&&value!==-1))throw new Error('Invalid or overlapping wind mask run');
      end=start+length;return [start,length,value];
    });
    return {width,height,automatic:raw.automatic===true,radius:raw.radius===null?null:radius(raw.radius),hardness:raw.hardness===100?100:95,manualRuns};
  }
  function normalizeCatalog(raw){
    if(raw?.version!==1||!raw.sprites||typeof raw.sprites!=='object'||Array.isArray(raw.sprites))throw new Error('Expected portrait wind mask catalog version 1');
    const sprites=Object.create(null);
    for(const [path,record] of Object.entries(raw.sprites)){
      const key=assetKey(path);
      if(!key||Object.prototype.hasOwnProperty.call(sprites,key))throw new Error('Invalid or duplicate sprite path: '+path);
      sprites[key]=normalizeRecord(record);
    }
    return {version:1,sprites};
  }
  function decodeManual(record){
    const out=new Int8Array(dimensions(record.width,record.height)); // Signed override: 0 inherits, +1 rigid, -1 flexible.
    for(const [start,length,value] of record.manualRuns)out.fill(value,start,start+length);
    return out;
  }
  function encodeManual(values){
    const runs=[]; // Sparse row-major runs keep authored paint independent of the automatic mask.
    for(let i=0;i<values.length;){
      const value=values[i];if(value!==1&&value!==-1){i++;continue;}
      let end=i+1;while(end<values.length&&values[end]===value)end++;
      runs.push([i,end-i,value]);i=end;
    }
    return runs;
  }
  function alphaFromRGBA(rgba,width,height){
    const n=dimensions(width,height);if(rgba.length!==n*4)throw new Error('Wind mask raster size mismatch');
    const alpha=new Uint8Array(n);for(let i=0;i<n;i++)alpha[i]=rgba[i*4+3];
    return alpha;
  }
  function distanceSquared(alpha,width,height){
    const n=dimensions(width,height);
    if(alpha.length!==n)throw new Error('Wind mask alpha size mismatch');
    // Padded transparent border makes sprites touching the edge behave like all other silhouettes.
    const w=width+2,h=height+2,inf=1e12;
    const work=new Float64Array(w*h),result=new Float64Array(n);
    const size=Math.max(w,h),f=new Float64Array(size),d=new Float64Array(size),v=new Int32Array(size),z=new Float64Array(size+1);
    function transform(count){
      let k=0;v[0]=0;z[0]=-Infinity;z[1]=Infinity;
      for(let q=1;q<count;q++){
        let s;
        do{const p=v[k];s=((f[q]+q*q)-(f[p]+p*p))/(2*(q-p));if(s>z[k])break;k--;}while(k>=0);
        v[++k]=q;z[k]=s;z[k+1]=Infinity;
      }
      k=0;for(let q=0;q<count;q++){while(z[k+1]<q)k++;const delta=q-v[k];d[q]=delta*delta+f[v[k]];}
    }
    for(let y=0;y<h;y++){
      for(let x=0;x<w;x++)f[x]=(x===0||y===0||x===w-1||y===h-1||alpha[(y-1)*width+x-1]<=ALPHA_THRESHOLD)?0:inf;
      transform(w);work.set(d.subarray(0,w),y*w);
    }
    for(let x=1;x<w-1;x++){
      for(let y=0;y<h;y++)f[y]=work[y*w+x];
      transform(h);for(let y=1;y<h-1;y++)result[(y-1)*width+x-1]=d[y];
    }
    return result;
  }
  // Shared material policy; producers supply semantic slot/material metadata, not filename guesses.
  function defaultHardness({body=false,slot='',materialKind='',materialTag='',metal=false}={}){
    const kind=String(materialKind||'').toLowerCase(),tag=String(materialTag||'').toLowerCase();
    if(slot==='hat'||kind==='metal'||(kind!=='cloth'&&(metal||tag==='metal')))return 100;
    return body||['torso','overwear','arm','hood','pauldron','clothing'].includes(slot)?95:100;
  }
  function defaultRecord(width,height,hardness=95){
    dimensions(width,height);
    return {width,height,automatic:true,radius:null,hardness:hardness===100?100:95,manualRuns:[]};
  }
  // Exposed non-ink material is a deliberate join, not a wind origin.
  // Protect its first three native pixels, regardless of soft reach. The
  // shared GPU distance field subsequently tapers movement into this anchor.
  function prepareAutomatic(rgba,width,height){
    const n=dimensions(width,height),alpha=alphaFromRGBA(rgba,width,height);
    const ink=new Uint8Array(n),distance=new Uint16Array(n).fill(UNREACHED),queue=new Int32Array(n);
    const seams=new Uint8Array(n); // 0 = not a join; 1..SEAM_WIDTH = depth from unoutlined boundary.
    const rings=new Uint32Array(MAX_RADIUS+1); // Whole-ring populations select a stable default radius.
    let tail=0,opaque=0,materialCount=0,seamCount=0;
    for(let i=0;i<n;i++){
      if(alpha[i]>ALPHA_THRESHOLD)opaque++;
      if(alpha[i]===0)continue; // Transparent RGB is meaningless; retain dark antialias pixels.
      const p=i*4,r=rgba[p],g=rgba[p+1],b=rgba[p+2];
      if(Math.max(r,g,b)+Math.min(r,g,b)<=INK_LIGHTNESS_MAX*510)ink[i]=1;
      else if(alpha[i]>=OPAQUE_THRESHOLD)materialCount++;
    }
    function neighbors(i,visit){
      const x=i%width;
      if(x>0)visit(i-1);if(x+1<width)visit(i+1);
      if(i>=width)visit(i-width);if(i+width<n)visit(i+width);
    }
    function boundary(i,x,y,diagonal=false){
      if(x===0||x===width-1||y===0||y===height-1)return true;
      if(alpha[i-1]===0||alpha[i+1]===0||alpha[i-width]===0||alpha[i+width]===0)return true;
      // Diagonal contact also identifies stair-stepped black outlines;
      // colored joins use cardinal contact to avoid false diagonal seams.
      return diagonal&&(alpha[i-width-1]===0||alpha[i-width+1]===0||alpha[i+width-1]===0||alpha[i+width+1]===0);
    }
    // Trace the colored antialias fringe before anchoring the opaque join.
    // A low-alpha colored fringe may be traversed, but it never originates softness.
    const fringe=new Uint8Array(n); // Marks only exterior-connected translucent non-ink pixels.
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;
      if(alpha[i]>0&&alpha[i]<OPAQUE_THRESHOLD&&!ink[i]&&boundary(i,x,y)){
        fringe[i]=1;queue[tail++]=i;
      }
    }
    function visitFringe(i){
      if(!fringe[i]&&alpha[i]>0&&alpha[i]<OPAQUE_THRESHOLD&&!ink[i]){fringe[i]=1;queue[tail++]=i;}
    }
    for(let head=0;head<tail;head++)neighbors(queue[head],visitFringe);
    tail=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;
      if(alpha[i]<OPAQUE_THRESHOLD||ink[i])continue;
      const join=boundary(i,x,y)||(x>0&&fringe[i-1])||(x+1<width&&fringe[i+1])||(y>0&&fringe[i-width])||(y+1<height&&fringe[i+width]);
      if(!join)continue;
      seams[i]=1;queue[tail++]=i;seamCount++;
    }
    let seamStep=0; // Reused by the join flood's neighbor visitor; no per-pixel closures.
    function visitSeam(i){
      if(seams[i]||ink[i]||alpha[i]<OPAQUE_THRESHOLD)return;
      seams[i]=seamStep;queue[tail++]=i;seamCount++;
    }
    for(let head=0;head<tail;head++){
      const i=queue[head];seamStep=seams[i]+1;
      if(seamStep<=SEAM_WIDTH)neighbors(i,visitSeam);
    }
    // Identify exterior-connected ink, not interior decoration. The outline
    // is classified separately from the slider's actual color-space origin.
    const outline=new Uint8Array(n);
    tail=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;
      if(ink[i]&&boundary(i,x,y,true)){outline[i]=1;queue[tail++]=i;}
    }
    let inkHead=0;
    function visitInk(i){
      if(!ink[i]||outline[i])return;
      outline[i]=1;queue[tail++]=i;
    }
    for(let depth=0;depth<INK_DEPTH;depth++){
      const end=tail;
      while(inkHead<end)neighbors(queue[inkHead++],visitInk);
      if(end===tail)break;
    }
    // The actual origin is the colored side of the inner ink contour.
    // First ring = one native pixel of colored material, not one pixel of ink.
    tail=0;
    let touchesOutline=false;
    function checkOutline(i){if(outline[i])touchesOutline=true;}
    for(let i=0;i<n;i++){
      if(alpha[i]<OPAQUE_THRESHOLD||ink[i]||seams[i])continue;
      touchesOutline=false;neighbors(i,checkOutline);
      if(touchesOutline){distance[i]=1;queue[tail++]=i;rings[1]++;}
    }
    const seedCount=tail;
    let next=0;
    function visitMaterial(i){
      if(distance[i]!==UNREACHED||seams[i]||ink[i]||alpha[i]<OPAQUE_THRESHOLD)return;
      distance[i]=next;queue[tail++]=i;rings[next]++;
    }
    for(let head=0;head<tail;head++){
      const i=queue[head];next=distance[i]+1;
      if(next<=MAX_RADIUS)neighbors(i,visitMaterial);
    }
    // Assign each outline pixel to its nearest inner-contour owner. Rigid
    // attachment/interior owners are queued first to win equal-distance ties.
    // Only ink attached to an active colored ring moves; ink never moves alone.
    const owners=new Uint8Array(n); // 1 = rigid owner, 2 = flexible owner.
    tail=0;
    let owner=0;
    function visitOwner(i){
      if(!outline[i]||owners[i])return;
      owners[i]=owner;queue[tail++]=i;
    }
    for(const wanted of [1,2]){
      owner=wanted;
      for(let i=0;i<n;i++){
        if(alpha[i]<OPAQUE_THRESHOLD||ink[i])continue;
        if((distance[i]===1?2:1)===wanted)neighbors(i,visitOwner);
      }
    }
    for(let head=0;head<tail;head++){
      const i=queue[head];owner=owners[i];
      if(owner===2)distance[i]=1;
      neighbors(i,visitOwner);
    }
    return {alpha,distance,rings,opaque,materialCount,ink,seedCount,seams,seamCount};
  }
  function resolveRadius(record,prepared){
    if(record.radius!==null)return radius(record.radius);
    if(record.hardness===100||!prepared.seedCount)return -1; // -1 means no automatic soft origin.
    // Hardness measures non-ink material. Attached ink follows it without spending the softness budget.
    const target=prepared.materialCount*(1-(record.hardness||95)/100);
    let best=0,count=prepared.rings[0],error=Math.abs(count-target);
    for(let r=1;r<=MAX_RADIUS;r++){
      if(!prepared.rings[r])break;
      count+=prepared.rings[r];const next=Math.abs(count-target);
      if(next<error){best=r;error=next;}else break;
    }
    return best;
  }
  function buildMask(rgba,width,height,record,prepared=null,preparedManual=null){
    const n=dimensions(width,height);
    if(rgba.length!==n*4||record.width!==width||record.height!==height)throw new Error('Wind mask source dimensions changed');
    const manual=preparedManual||decodeManual(record);
    if(manual.length!==n)throw new Error('Wind mask manual size mismatch');
    const auto=record.automatic?(prepared||prepareAutomatic(rgba,width,height)):null;
    const alpha=auto?.alpha||alphaFromRGBA(rgba,width,height);
    const limit=auto?resolveRadius(record,auto):-1,out=new Uint8Array(n);
    if(auto&&auto.distance.length!==n)throw new Error('Wind mask distance size mismatch');
    for(let i=0;i<n;i++)if(alpha[i]>ALPHA_THRESHOLD&&(manual[i]===1||(manual[i]===0&&auto&&auto.distance[i]>limit)))out[i]=255;
    return out;
  }
  function unionInto(target,source){
    if(target.length!==source.length)throw new Error('Combined wind masks must share portrait coordinates');
    for(let i=0;i<target.length;i++)if(source[i]>target[i])target[i]=source[i];
    return target;
  }
  function stamp(values,width,height,x,y,brush,value,alpha){
    if(![x,y,brush].every(Number.isFinite)||![0,1,-1].includes(value))return;
    const r=Math.max(1,Math.min(64,brush)),r2=r*r;
    for(let py=Math.max(0,Math.floor(y-r));py<=Math.min(height-1,Math.ceil(y+r));py++)for(let px=Math.max(0,Math.floor(x-r));px<=Math.min(width-1,Math.ceil(x+r));px++){
      const i=py*width+px;
      if((px-x)**2+(py-y)**2<=r2&&(!alpha||alpha[i]>ALPHA_THRESHOLD))values[i]=value;
    }
  }
  return Object.freeze({MAX_RADIUS,ALPHA_THRESHOLD,OPAQUE_THRESHOLD,INK_LIGHTNESS_MAX,SEAM_WIDTH,defaultHardness,defaultRecord,prepareAutomatic,resolveRadius,assetKey,normalizeRecord,normalizeCatalog,decodeManual,encodeManual,alphaFromRGBA,distanceSquared,buildMask,unionInto,stamp});
};
  const api = createWindMaskAPI();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.HobunjiPortraitWindMask=api;
})(typeof globalThis==='object'?globalThis:this);
