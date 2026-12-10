'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('docs/js/pixel-work-yield.js','utf8');
async function run(){
  const width=256,height=128,bytes=width*height*4;
  let fallbackCount=0,dispatches=0,fail=false;
  const canvas={width,height};
  const bitmap={close(){}};
  class Worker {
    postMessage(message,transfers){
      assert.equal(message.kind,'weaving-readback');
      assert.equal(transfers[0],bitmap);
      assert.equal(message.width,width);
      assert.equal(message.height,height);
      dispatches++;
      queueMicrotask(()=>{
        if(fail)this.onmessage({data:{id:message.id,error:'unsupported canvas'}});
        else {const result=new Uint8ClampedArray(bytes);result[3]=127;this.onmessage({data:{id:message.id,buffer:result.buffer,ms:4}});}
      });
    }
    terminate(){throw Error('readback-only failure must not terminate pixel worker');}
  }
  class ImageData {constructor(data,w,h){this.data=data;this.width=w;this.height=h;}}
  const sandbox={performance:{now:()=>0},document:{currentScript:{src:'https://example.test/js/pixel-work-yield.js'}},URL,Worker,ImageData,OffscreenCanvas:class{},createImageBitmap:async(c)=>{assert.equal(c,canvas);return bitmap;},setTimeout,clearTimeout,ArrayBuffer,Uint8ClampedArray};
  sandbox.window=sandbox;
  vm.runInNewContext(source,sandbox);
  const api=sandbox.PixelWorkYield;
  const fallback=()=>{fallbackCount++;return 'local';};
  const result=await api.readCanvasPixels(canvas,fallback,{priority:3});
  assert.equal(result.data.length,bytes);assert.equal(result.data[3],127);
  assert.equal(fallbackCount,0);assert.equal(api.hitchContext().canvasReadback.bytes,bytes);
  assert.equal(await api.readCanvasPixels({width:16,height:16},fallback),'local');
  fail=true;
  assert.equal(await api.readCanvasPixels(canvas,fallback),'local');
  assert.equal(await api.readCanvasPixels(canvas,fallback),'local');
  assert.equal(dispatches,2);assert.equal(fallbackCount,3);
  assert.equal(api.hitchContext().canvasReadback.disabled,true);
  assert.equal(api.hitchContext().workerSlotKind,null);
  assert.equal(api.canUseWorker(),true);
  console.log('PASS weaving bitmap transport, direct reply ownership, tiny fallback, isolated readback failure');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
