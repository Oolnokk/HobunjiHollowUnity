'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('docs/js/pixel-work-yield.js','utf8');
async function run(){
  const width=256,height=128,bytes=width*height*4;
  let fallbackCount=0,dispatches=0,fail=false,invalid=false,cloneFail=false,closed=0,bitmapRequests=0;
  const canvas={width,height};
  const bitmap={close(){closed++;}};
  class Worker {
    postMessage(message,transfers){
      if(message.kind==='sprite'){queueMicrotask(()=>this.onmessage({data:{id:message.id,buffer:message.buffer,ms:1,shadeFill:{label:'fixture'}}}));return;}
      if(cloneFail)throw Error('DataCloneError');
      assert.equal(message.kind,'weaving-readback');
      assert.equal(transfers[0],bitmap);
      assert.equal(message.width,width);
      assert.equal(message.height,height);
      dispatches++;
      queueMicrotask(()=>{
        if(invalid)this.onmessage({data:{id:message.id,buffer:new ArrayBuffer(1),ms:1}});
        else if(fail)this.onmessage({data:{id:message.id,error:'unsupported canvas'}});
        else {const result=new Uint8ClampedArray(bytes);result[3]=127;this.onmessage({data:{id:message.id,buffer:result.buffer,ms:4}});}
      });
    }
    terminate(){throw Error('readback-only failure must not terminate pixel worker');}
  }
  class ImageData {constructor(data,w,h){this.data=data;this.width=w;this.height=h;}}
  const sandbox={performance:{now:()=>0},document:{currentScript:{src:'https://example.test/js/pixel-work-yield.js'}},URL,Worker,ImageData,OffscreenCanvas:class{},createImageBitmap:async(c)=>{bitmapRequests++;assert.equal(c,canvas);return bitmap;},setTimeout,clearTimeout,ArrayBuffer,Uint8ClampedArray};
  sandbox.window=sandbox;
  vm.runInNewContext(source,sandbox);
  const api=sandbox.PixelWorkYield;
  const fallback=()=>{fallbackCount++;return 'local';};
  const result=await api.readCanvasPixels(canvas,fallback,{priority:3});
  assert.equal(result.data.length,bytes);assert.equal(result.data[3],127);
  assert.equal(fallbackCount,0);assert.equal(api.hitchContext().canvasReadback.bytes,bytes);
  assert.equal(await api.readCanvasPixels({width:16,height:16},fallback),'local');
  fail=true;
  assert.deepEqual(await Promise.all([api.readCanvasPixels(canvas,fallback),api.readCanvasPixels(canvas,fallback)]),['local','local']);
  assert.equal(dispatches,2);assert.equal(fallbackCount,3);
  assert.equal(api.hitchContext().canvasReadback.disabled,true);
  assert.equal(api.hitchContext().workerSlotKind,null);
  assert.equal(api.canUseWorker(),true);
  assert.equal(bitmapRequests,2,'queued read skips preparation after preceding read disables transport');
  async function isolatedReadbackFailure(kind){
    fail=false;invalid=kind==='invalid';cloneFail=kind==='clone';
    let lateResolve,timeoutFire;
    const fresh={...sandbox,location:{search:''},ColorFill:{recordShadeFill(){throw Error('optional diagnostic failure');}},setTimeout:(fn,ms)=>{if(ms===10000&&kind==='timeout'){timeoutFire=fn;return 123;}return setTimeout(fn,ms);},
      clearTimeout:id=>{if(id!==123)clearTimeout(id);},
      createImageBitmap:kind==='timeout'?()=>new Promise(resolve=>{lateResolve=resolve;}):async()=>bitmap};
    fresh.window=fresh;
    vm.runInNewContext(source,fresh);
    const next=fresh.PixelWorkYield;
    const request=next.readCanvasPixels(canvas,fallback);
    if(kind==='timeout'){
      while(!lateResolve||!timeoutFire)await Promise.resolve();
      timeoutFire();
    }
    assert.equal(await request,'local');
    assert.equal(next.hitchContext().workerSlotKind,null);
    assert.equal(next.canUseWorker(),true);
    const rgba=new Uint8ClampedArray([1,2,3,4]);
    await next.processPixels('sprite',rgba,{},()=>{throw Error('compute worker should survive');});
    assert.equal(rgba[3],4);
    assert.equal(next.hitchContext().workerDiagnosticFailures,1,'throwing diagnostic does not strand the worker');
    assert.equal(next.hitchContext().workerSlotKind,null);
    if(kind==='timeout'){
      const before=closed;lateResolve(bitmap);await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();
      assert.equal(closed,before+1,'late bitmap is closed');
    }
  }
  await isolatedReadbackFailure('invalid');
  await isolatedReadbackFailure('clone');
  await isolatedReadbackFailure('timeout');
  console.log('PASS weaving bitmap transport, direct reply ownership, tiny fallback, isolated readback failure');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
