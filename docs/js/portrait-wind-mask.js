// Source-space wind rigidity masks. Shared by clothing fitter and portrait mask compositor.
(function(root){
  const createWindMaskAPI = function createWindMaskAPI(){
  'use strict';
  const MAX_PIXELS=4194304, MAX_RADIUS=128, ALPHA_THRESHOLD=12; // Limits shared by authoring/import and portrait mask baking.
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
    return {width,height,automatic:raw.automatic===true,radius:radius(raw.radius),manualRuns};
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
  function buildMask(alpha,width,height,record,preparedDistance=null,preparedManual=null){
    const n=dimensions(width,height);
    if(alpha.length!==n||record.width!==width||record.height!==height)throw new Error('Wind mask source dimensions changed');
    const manual=preparedManual||decodeManual(record);
    if(manual.length!==n)throw new Error('Wind mask manual size mismatch');
    const distance=record.automatic?(preparedDistance||distanceSquared(alpha,width,height)):null;
    if(distance&&distance.length!==n)throw new Error('Wind mask distance size mismatch');
    const limit=radius(record.radius)**2,out=new Uint8Array(n); // 255 is rigid; 0 is deformable.
    for(let i=0;i<n;i++)if(alpha[i]>ALPHA_THRESHOLD&&(manual[i]===1||(manual[i]===0&&distance&&distance[i]>limit)))out[i]=255;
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
  return Object.freeze({MAX_RADIUS,ALPHA_THRESHOLD,assetKey,normalizeRecord,normalizeCatalog,decodeManual,encodeManual,alphaFromRGBA,distanceSquared,buildMask,unionInto,stamp});
};
  const api = createWindMaskAPI();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.HobunjiPortraitWindMask=api;
})(typeof globalThis==='object'?globalThis:this);
