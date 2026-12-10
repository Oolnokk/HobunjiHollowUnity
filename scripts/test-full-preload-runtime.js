'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('docs/js/full-preload-runtime.js','utf8');
const manifest={schema:'hobunji-full-preload/v1',entries:[['assets/audio/sfx/a.ogg',5],['assets/audio/music/bgm/b.ogg',5],['assets/models/a.glb',5]]};
const requests=[],events=[];
let clock=0,nextTimer=0;
const timers=new Map();
const sandbox={URL,AbortController,Response,Blob,document:{baseURI:'https://example.test/game/index.html'},performance:{now:()=>clock},
  setTimeout(fn,delay){const id=++nextTimer;timers.set(id,{fn,time:clock+delay});return id;},clearTimeout(id){timers.delete(id);},
  fetch:async(url)=>{requests.push(String(url));return String(url).includes('manifest.json')?{ok:true,json:async()=>manifest}:new Response(new Blob(['12345']));},
  AudioSystem:{preloadFullSfx:async(path)=>{events.push('decode:'+path);return true;}}
};
sandbox.window=sandbox;vm.runInNewContext(source,sandbox);
const api=sandbox.FullPreloadRuntime;
async function advance(){
  for(let i=0;i<20;i++)await Promise.resolve();
  clock+=1;
  for(const [id,t] of [...timers])if(t.time<=clock&&timers.delete(id))t.fn();
}
async function complete(){for(let i=0;i<1000&&api.snapshot()?.status==='preparing';i++)await advance();}
(async()=>{
  const builds=new Map();
  api.start(1,{zoneIds:['A','B'],prepareWorld:async()=>events.push('layout'),prepareZone:id=>{const count=(builds.get(id)||0)+1;builds.set(id,count);events.push('zone:'+id);return count===2;},
    zoneStatus:id=>({mapId:id,status:'ready'}),prepareZoneExtras:()=>true,prepareArt:async()=>({prepared:2,failed:0,skipped:0})});
  await complete();
  const s=api.snapshot();assert.equal(s.status,'ready');assert.equal(s.completed,3);assert.equal(s.sourceBytes,15);assert.equal(s.shortAudio.ready,1);assert.equal(s.zoneReports.length,2);
  assert.ok(events.indexOf('layout')<events.indexOf('zone:A'),'layout must be ready before building map');
  const count=requests.length;assert.equal(await (await api.fetchAsset('assets/audio/sfx/a.ogg')).text(),'12345');
  assert.equal(requests.length,count,'real decoders read retained bytes without network');
  api.cancel(1);assert.equal(api.snapshot().status,'ready','closing finished loader preserves resident bytes');
  api.start(2,{zoneIds:[],prepareZone:()=>true,zoneStatus:()=>null});
  api.cancel(2);await advance();assert.equal(api.snapshot().status,'cancelled');
  assert.equal(api.isActive(2),false);
  console.log('Full preload inventory, short audio, terrain order, cache reuse, and cancellation passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
