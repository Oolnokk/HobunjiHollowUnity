'use strict';
// Shared immutable icon encoding must remain async, deduplicated and retryable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = vm.createContext({ FileReader: class {
  readAsDataURL(blob) { this.result = blob.url; queueMicrotask(() => this.onload()); }
} });
ctx.window = ctx;
vm.runInContext(fs.readFileSync('docs/js/sprite-recolor.js','utf8'),ctx);
const api=ctx.SpriteRecolor;
(async()=>{
  let encodes=0, complete;
  const canvas={toBlob(cb,type){assert.equal(type,'image/png');encodes++;complete=cb;},toDataURL(){throw Error('must not synchronously encode');}};
  const requests=Array.from({length:20},()=>api.iconUrlForCanvas(canvas)); // HUD and Pack request the same immutable canvas.
  assert(requests.every(p=>p===requests[0]));assert.equal(encodes,0);
  await Promise.resolve();assert.equal(encodes,1);
  complete({url:'data:image/png;base64,AA=='});
  assert((await Promise.all(requests)).every(v=>v==='data:image/png;base64,AA=='));
  assert.equal(await api.iconUrlForCanvas(canvas),'data:image/png;base64,AA==');assert.equal(encodes,1);
  let attempts=0;
  const retry={toBlob(cb){attempts++;cb(attempts===1?null:{url:'ok'});}};
  await assert.rejects(api.iconUrlForCanvas(retry),/encoding failed/);assert.equal(await api.iconUrlForCanvas(retry),'ok');assert.equal(attempts,2);
  let fallback=0;
  const legacy={toDataURL(type){assert.equal(type,'image/png');fallback++;return 'legacy';}};
  assert.equal(await api.iconUrlForCanvas(legacy),'legacy');assert.equal(await api.iconUrlForCanvas(legacy),'legacy');assert.equal(fallback,1);
  assert.equal(api.iconEncodeStats().async,3);assert.equal(api.iconEncodeStats().failed,1);assert.equal(api.iconEncodeStats().fallback,1);
  console.log('Shared asynchronous PNG encoding, failure recovery and legacy fallback PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
