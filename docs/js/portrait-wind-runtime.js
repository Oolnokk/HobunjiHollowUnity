// Compose native sprite rigidity in portrait space, once per appearance.
// No wind-related pixel processing is performed for an empty catalog or unmatched avatar.
(function(root){
'use strict';
const M=root.HobunjiPortraitWindMask;
if(!M)return;
let catalog={version:1,sprites:Object.create(null)},generation=0,request=0,loadedUrl='',pending=null;
let sourceMasks=new WeakMap(),sourceIds=new WeakMap(),nextId=1;
const appearances=new Map();let appearancePixels=0;const MAX_APPEARANCE_PIXELS=2000000; // Bounded cross-canvas reuse for detached blinking/expression bakes.
const stats={catalogRecords:0,composed:0,cacheHits:0,sourceBakes:0,dimensionMismatches:0,error:null}; // Readable in mobile diagnostics and tests.
function setCatalog(raw){
  catalog=M.normalizeCatalog(raw);
  generation++;sourceMasks=new WeakMap();appearances.clear();appearancePixels=0;
  stats.catalogRecords=Object.keys(catalog.sprites).length;stats.error=null;
}
function loadCatalog(url,fetcher){
  if(url===loadedUrl&&pending)return pending;
  if(url===loadedUrl)return Promise.resolve();
  const ticket=++request;loadedUrl=url;
  setCatalog({version:1,sprites:{}}); // A new repository must never reuse the previous revision's asset-path records.
  pending=Promise.resolve().then(()=>fetcher(url)).then(raw=>{if(ticket===request)setCatalog(raw);})
    .catch(error=>{if(ticket===request){setCatalog({version:1,sprites:{}});stats.error=String(error?.message||error);loadedUrl='';}})
    .finally(()=>{if(ticket===request)pending=null;});
  return pending;
}
function hasAny(urls){
  if(!stats.catalogRecords)return false;
  for(const url of urls)if(catalog.sprites[M.assetKey(url)])return true;
  return false;
}
function canvas(w,h){return Object.assign(document.createElement('canvas'),{width:w,height:h});}
function id(image){let value=sourceIds.get(image);if(!value){value=nextId++;sourceIds.set(image,value);}return value;}
function sourceMask(image,path,hardness){
  const width=image.naturalWidth||image.width,height=image.naturalHeight||image.height;
  const record=catalog.sprites[M.assetKey(path)]||null;
  const key=record||hardness; // Numeric policy keys share implicit default bakes across appearances.
  let byRecord=sourceMasks.get(image);
  if(!byRecord){byRecord=new Map();sourceMasks.set(image,byRecord);}
  if(byRecord.has(key))return byRecord.get(key);
  // Automatic defaults use original source colors; dimension mismatches remain fully rigid.
  const out=canvas(width,height),ctx=out.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  const rgba=ctx.getImageData(0,0,width,height);
  const alpha=M.alphaFromRGBA(rgba.data,width,height);
  const valid=record&&record.width===width&&record.height===height;
  if(record&&!valid)stats.dimensionMismatches++;
  const effective=valid?record:!record&&hardness===95?M.defaultRecord(width,height,95):null;
  const mask=effective?M.buildMask(rgba.data,width,height,effective):null;
  for(let i=0;i<alpha.length;i++){
    const o=i*4;rgba.data[o]=rgba.data[o+1]=rgba.data[o+2]=255;
    rgba.data[o+3]=mask?mask[i]:(alpha[i]>M.ALPHA_THRESHOLD?255:0);
  }
  ctx.putImageData(rgba,0,0);byRecord.set(key,out);stats.sourceBakes++;
  return out;
}
function clear(target){if(target.hobunjiPortraitWindRigidity)target.hobunjiPortraitWindRigidity=null;}
function compose(target,layers,logicalWidth,logicalHeight,poseKey,project){
  if(!layers.some(layer=>layer.hardness===95||catalog.sprites[M.assetKey(layer.path)])){clear(target);return null;}
  try{
  // Cache is tied to the actual destination, source identities and canonical layer transforms.
  // Tinting and expression-only refreshes do not force a second source-pixel scan.
  const signature=JSON.stringify([generation,target.width,target.height,logicalWidth,logicalHeight,poseKey,layers.map(layer=>[layer.path,id(layer.image),layer.xform,layer.warp,layer.clip,layer.hardness])]);
  const existing=target.hobunjiPortraitWindRigidity;
  if(existing?.signature===signature){stats.cacheHits++;return existing.canvas;}
  const shared=appearances.get(signature);
  if(shared){appearances.delete(signature);appearances.set(signature,shared);target.hobunjiPortraitWindRigidity=shared;stats.cacheHits++;return shared.canvas;}
    const logical=canvas(logicalWidth,logicalHeight),ctx=logical.getContext('2d');
    ctx.imageSmoothingEnabled=false;
    for(const layer of layers){
      const mask=sourceMask(layer.image,layer.path,layer.hardness===95?95:100);
      ctx.save();
      // Source-over white/alpha is the union of solid regions. Flexible paint
      // on one layer never erases another layer's rigid contribution.
      if(layer.clip){ctx.beginPath();ctx.rect(...layer.clip);ctx.clip();}
      project(ctx,mask,layer);ctx.restore();
    }
    const output=canvas(target.width,target.height),out=output.getContext('2d');
    out.imageSmoothingEnabled=false;out.drawImage(logical,0,0,output.width,output.height);
    const metadata={canvas:output,logicalCanvas:logical,signature,layerCount:layers.length};
    target.hobunjiPortraitWindRigidity=metadata;
    const pixels=output.width*output.height+logical.width*logical.height;
    if(pixels<=MAX_APPEARANCE_PIXELS){
      appearances.set(signature,metadata);appearancePixels+=pixels;
      while(appearancePixels>MAX_APPEARANCE_PIXELS){
        const first=appearances.keys().next().value,entry=appearances.get(first);
        appearances.delete(first);appearancePixels-=entry.canvas.width*entry.canvas.height+entry.logicalCanvas.width*entry.logicalCanvas.height;
      }
    }
    stats.composed++;stats.error=null;return output;
  }catch(error){clear(target);stats.error=String(error?.message||error);return null;}
}
root.HobunjiPortraitWindRuntime=Object.freeze({setCatalog,loadCatalog,hasAny,hasRecords:()=>stats.catalogRecords>0,compose,clear,getDebugState:()=>({...stats,appearanceCache:appearances.size,appearancePixels})});
})(typeof globalThis==='object'?globalThis:this);
