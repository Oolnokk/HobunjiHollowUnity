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
    const width=12+rnd(9),height=11+rnd(8),n=width*height,direct=t%4===0,pad=direct?0:15,maskWidth=width+2*pad,maskHeight=height+2*pad;
    const count=direct?1:t%3===0?4:2,overpassIndex=count>1&&t%2===0?count-1:-1;
    const masks=Array.from({length:count},(_,i)=>({alpha:Uint8Array.from({length:maskWidth*maskHeight},()=>rnd(7)<3?1:0),separator:i%2===0?Uint8Array.from({length:maskWidth*maskHeight},()=>rnd(11)===0?1:0):null}));
    const recipe={width,height,pad,maskWidth,directMaskPass:direct,fusedCount:overpassIndex>=0?overpassIndex:count,overpassIndex,anchored:masks.map((_,i)=>i%2===0),continuousSurface:t%5===0,inkOnly:t%7===0,primaryRgb:[58,159,119],overpassRgb:overpassIndex>=0?[207,64,81]:null,outlineWidth:.75,clearanceWidth:3,debugLabel:'woven-motif',config:pure.ColorFill.shadeFillConfig(),shadeSourceData:t%2===0?Uint8ClampedArray.from({length:4*n},()=>rnd(255)):null,masks};
    const original=Uint8ClampedArray.from({length:4*n},()=>rnd(256));
    const actual=new Uint8ClampedArray(original),expected=new Uint8ClampedArray(original);
    await math.composeWeavingPixels(expected,{...recipe,masks:undefined},i=>masks[i],async()=>{});
    await api.processPixels('weaving-compose',actual,recipe,()=>{throw Error('unexpected worker fallback')},{waitForWorker:true,prepareArgs:async copy=>{
      const next=[];for(const m of masks)next.push({alpha:await copy(m.alpha),separator:m.separator?await copy(m.separator):null});
      return {...recipe,masks:next,shadeSourceData:recipe.shadeSourceData?await copy(recipe.shadeSourceData):null};
    }});
    assert.deepEqual(actual,expected,'composite parity '+t);
    assert.equal(masks[0].alpha.length,maskWidth*maskHeight,'caller masks remain attached');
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
  console.log('ok - weaving worker protocol, exact raster parity, contention and fallback');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
