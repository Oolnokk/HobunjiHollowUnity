'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const code=name=>fs.readFileSync('docs/js/'+name,'utf8');
const shared={Uint8Array,Uint8ClampedArray,Int32Array,ArrayBuffer,DataView,performance,URL,setTimeout,clearTimeout};
const pure={...shared,__hobunjiPixelWorker:true};pure.window=pure;
vm.runInNewContext(code('color-fill.js'),pure);
vm.runInNewContext(code('clothing-weaving-system.js'),pure);
assert.equal(pure.ClothingWeavingSystem,undefined,'worker must not install game hooks');
const math=pure.WeavingPixelMath;
let active=0,maxActive=0,failNext=false,transferCount=0;
class FakeWorker {
  constructor(){
    const parent=this;
    const scope={...shared,postMessage(message,transfers){
      const copied=structuredClone(message,{transfer:transfers||[]});
      active--;parent.onmessage({data:copied});
    }};
    scope.self=scope;scope.window=scope;
    scope.importScripts=(...urls)=>{
      for(const url of urls){
        const name=url.split('?')[0];
        if(name==='fish-catalog.js'){scope.FishCatalog={getPixelDebug:()=>null};continue;}
        if(name==='sprite-recolor.js')continue;
        vm.runInNewContext(code(name),scope);
      }
    };
    vm.runInNewContext(code('sprite-pixel-worker.js'),scope);
    this.scope=scope;
  }
  postMessage(message,transfers){
    transferCount+=transfers.length;
    const copied=structuredClone(message,{transfer:transfers});
    active++;maxActive=Math.max(maxActive,active);
    setTimeout(()=>{
      if(failNext){failNext=false;active--;this.onmessage({data:{id:copied.id,error:'fixture failure'}});return;}
      this.scope.onmessage({data:copied});
    },1);
  }
  terminate(){}
}
const host={...shared,document:{currentScript:{src:'https://example.test/docs/js/pixel-work-yield.js'}},Worker:FakeWorker};host.window=host;
vm.runInNewContext(code('pixel-work-yield.js'),host);
const api=host.PixelWorkYield;
async function run(){
  let seed=123456789;
  function rnd(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;}
  for(let t=0;t<24;t++){
    const width=12+rnd(9),height=11+rnd(8),n=width*height,direct=t%4===0,hasEngraving=t%3===0,pad=direct?0:hasEngraving?20:15,maskWidth=width+2*pad,maskHeight=height+2*pad;
    const engraving=hasEngraving?{cellMask:Uint8Array.from({length:n},()=>rnd(7)>0?1:0),massMask:Uint8Array.from({length:n},()=>rnd(3)===0?1:0),outline:Uint8Array.from({length:n},()=>rnd(11)===0?1:0)}:null;
    if (engraving) {
      const originalShade=Uint8ClampedArray.from({length:4*n},()=>rnd(255)); // Exercise cloneable original normalization metadata in both raster paths.
      engraving.shadeReferences={woven:pure.ColorFill.createShadeReference(originalShade,null,{sampleMask:engraving.cellMask}),direct:pure.ColorFill.createShadeReference(originalShade,i=>originalShade[i+3]>8)};
    }
    const count=direct?1:t%3===0?4:2,overpassIndex=count>1&&t%2===0?count-1:-1;
    const masks=Array.from({length:count},(_,i)=>({alpha:Uint8Array.from({length:maskWidth*maskHeight},()=>rnd(7)<3?1:0),separator:i%2===0?Uint8Array.from({length:maskWidth*maskHeight},()=>rnd(11)===0?1:0):null}));
    const recipe={width,height,pad,maskWidth,directMaskPass:direct,fusedCount:overpassIndex>=0?overpassIndex:count,overpassIndex,anchored:masks.map((_,i)=>i%2===0),continuousSurface:t%5===0,inkOnly:t%7===0,primaryRgb:[58,159,119],overpassRgb:overpassIndex>=0?[207,64,81]:null,outlineWidth:.75,clearanceWidth:3,debugLabel:'woven-motif',config:pure.ColorFill.shadeFillConfig(),engraving,shadeSourceData:t%2===0?Uint8ClampedArray.from({length:4*n},()=>rnd(255)):null,masks};
    const original=Uint8ClampedArray.from({length:4*n},()=>rnd(256));
    const actual=new Uint8ClampedArray(original),expected=new Uint8ClampedArray(original);
    await math.composeWeavingPixels(expected,{...recipe,masks:undefined},i=>masks[i],async()=>{});
    await api.processPixels('weaving-compose',actual,recipe,()=>{throw Error('unexpected worker fallback')},{waitForWorker:true,prepareArgs:async copy=>{
      const next=[];for(const m of masks)next.push({alpha:await copy(m.alpha),separator:m.separator?await copy(m.separator):null});
      return {...recipe,masks:next,engraving:engraving?{...engraving,cellMask:await copy(engraving.cellMask),massMask:await copy(engraving.massMask),outline:await copy(engraving.outline)}:null,shadeSourceData:recipe.shadeSourceData?await copy(recipe.shadeSourceData):null};
    }});
    assert.deepEqual(actual,expected,'composite parity '+t);
    assert.equal(masks[0].alpha.length,maskWidth*maskHeight,'caller masks remain attached');
    if (engraving) assert.equal(engraving.massMask.length,n,'engraving masks survive worker transfer for subsequent passes');
    const args={width,height,direct,invert:!direct&&t%4===0,fixed:t%3===0,thickness:t%7-3};
    const motif=new Uint8ClampedArray(24+2*n);for(let i=0;i<n;i++)motif[24+i]=rnd(5)<2?1:0;
    const expectedMotif=new Uint8ClampedArray(motif);math.prepareWeavingMotifBuffer(expectedMotif,args);
    await api.processPixels('weaving-motif',motif,args,()=>{throw Error('unexpected motif fallback')},{waitForWorker:true});
    assert.deepEqual(motif,expectedMotif,'packed motif parity '+t);
  }
  const a=new Uint8ClampedArray(24+2*4),b=new Uint8ClampedArray(a);a[24]=1;b[25]=1;
  const args={width:2,height:2,direct:true};
  await Promise.all([a,b].map((data,i)=>api.processPixels('weaving-motif',data,args,()=>{throw Error('busy worker fallback')},i?{}:{waitForWorker:true}))); // Ordinary callers now wait by default.
  assert.equal(maxActive,1,'shared worker slot remains serialized');
  assert.equal(api.hitchContext().weaving.compose.workerJobs,24);
  assert.equal(api.hitchContext().weaving.motif.workerJobs,26);
  assert.ok(transferCount>50,'transfers include private auxiliary mask copies');
  const failure=new Uint8ClampedArray(24+2*4);failure[24]=1;failure[27]=1;
  const expected=new Uint8ClampedArray(failure);math.prepareWeavingMotifBuffer(expected,args);
  failNext=true;
  await api.processPixels('weaving-motif',failure,args,()=>math.prepareWeavingMotifBuffer(failure,args),{waitForWorker:true});
  assert.deepEqual(failure,expected,'failure retains original input for exact local fallback');
  assert.equal(api.hitchContext().weaving.motif.fallbackJobs,1);
  assert.equal(api.hitchContext().workerState,'failed-fallback');
  assert.equal(api.hitchContext().workerSlotKind,null);
  // A single motif pixel appears at the original location and exactly +5,+5 inside an engraved mass.
  {
    const width=20,height=16,n=width*height,pad=20,maskWidth=width+2*pad;
    const at=(x,y)=>y*width+x;
    const data=new Uint8ClampedArray(n*4),shading=new Uint8ClampedArray(n*4);
    for(let p=0;p<n;p++){data.set([100,100,100,255],p*4);shading.set([180,180,180,255],p*4);}
    const engraving={cellMask:new Uint8Array(n).fill(1),massMask:new Uint8Array(n),outline:new Uint8Array(n)};
    engraving.massMask[at(9,7)]=1; engraving.massMask[at(10,7)]=1;
    engraving.outline[at(10,7)]=1; shading.set([0,0,0,255],at(10,7)*4);data.set([0,0,0,255],at(10,7)*4);
    shading.set([60,60,60,255],at(9,7)*4);data.set([60,60,60,255],at(9,7)*4);
    const alpha=new Uint8Array(maskWidth*(height+2*pad));
    alpha[(2+pad)*maskWidth+4+pad]=1; alpha[(2+pad)*maskWidth+5+pad]=1;
    const recipe={width,height,pad,maskWidth,directMaskPass:false,fusedCount:1,overpassIndex:-1,anchored:[true],continuousSurface:false,inkOnly:false,primaryRgb:[240,100,50],overpassRgb:null,outlineWidth:0,clearanceWidth:0,debugLabel:'engraving-fixture',config:pure.ColorFill.shadeFillConfig(),shadeSourceData:shading,engraving,masks:[{alpha,separator:null}]};
    await math.composeWeavingPixels(data,recipe);
    assert.equal(data[at(4,2)*4],240,'uncarved motif stays in its authored position');
    assert.equal(data[at(9,7)*4],80,'motif shifts inside and takes the darker engraved shade');
    assert.equal(data[at(10,7)*4],0,'engraved outline is not painted over');
    assert.equal(data[at(8,7)*4],100,'no displacement outside the engraved mass');
    const directAlpha=new Uint8Array(n);directAlpha[at(9,7)]=1;directAlpha[at(10,7)]=1;
    const directData=new Uint8ClampedArray(data);
    await math.composeWeavingPixels(directData,{...recipe,pad:0,maskWidth:width,directMaskPass:true,primaryRgb:[90,240,90],masks:[{alpha:directAlpha,separator:null}]});
    assert.equal(directData[at(9,7)*4+1],80,'exact authored trim is shaded but not translated');
    assert.equal(directData[at(10,7)*4],0,'exact trim also preserves carved outline');
  }
  // The carved highlight must not renormalize the dye, even when it was the only bright pixel.
  {
    const width=12,height=12,n=width*height,pad=20,maskWidth=width+2*pad;
    const original=new Uint8ClampedArray(n*4);
    for(let p=0;p<n;p++)original.set([100,100,100,255],p*4);
    const highlight=6*width+6, outside=2*width+2; // Only this cut has the brightest source tone.
    original.set([200,200,200,255],highlight*4);
    const shading=new Uint8ClampedArray(original);shading.set([80,80,80,255],highlight*4);
    const engraving={cellMask:new Uint8Array(n).fill(1),massMask:new Uint8Array(n),outline:new Uint8Array(n)};
    engraving.massMask[highlight]=1;
    engraving.shadeReferences={woven:pure.ColorFill.createShadeReference(original,null,{sampleMask:engraving.cellMask}),direct:pure.ColorFill.createShadeReference(original,i=>original[i+3]>8)};
    const alpha=new Uint8Array(maskWidth*(height+2*pad)).fill(1);
    const recipe={width,height,pad,maskWidth,directMaskPass:false,fusedCount:1,overpassIndex:-1,anchored:[true],continuousSurface:false,inkOnly:false,primaryRgb:[240,100,50],overpassRgb:null,outlineWidth:0,clearanceWidth:0,debugLabel:'normalization-fixture',config:pure.ColorFill.shadeFillConfig(),masks:[{alpha,separator:null}]};
    const plain=new Uint8ClampedArray(original),combined=new Uint8ClampedArray(shading);
    await math.composeWeavingPixels(plain,{...recipe,shadeSourceData:original});
    await math.composeWeavingPixels(combined,{...recipe,shadeSourceData:shading,engraving});
    assert.equal(plain[outside*4],120);
    assert.equal(combined[outside*4],plain[outside*4],'removing brightest source pixel must not brighten uncut weave');
    assert.equal(combined[highlight*4],96,'cut weave uses original normalization and reduced local shade');
    const direct=new Uint8ClampedArray(shading);
    await math.composeWeavingPixels(direct,{...recipe,directMaskPass:true,pad:0,maskWidth:width,masks:[{alpha:new Uint8Array(n).fill(1),separator:null}],shadeSourceData:shading,engraving});
    assert.equal(direct[outside*4],120,'direct trim keeps original normalization');
    assert.equal(direct[highlight*4],96,'direct trim inherits cut shading');
  }
  console.log('ok - weaving worker protocol, exact raster parity, contention and fallback');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
