'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js','utf8');
const start = game.indexOf('let pendingLootMemberSave = false;');
const end = game.indexOf('// ── Owner/farmhand content visibility',start);
const metaSource = fs.readFileSync('docs/js/character-meta-save.js','utf8');
const workerSource = fs.readFileSync('docs/js/autosave-hash-worker.js','utf8');
function fixture() {
  let raw=JSON.stringify({characters:[{id:'hero'}],worlds:[{id:'farm',members:{hero:{ore:0}}}]}), writes=0, ore=1, revision=1, gate=null, farmFails=false, farmWrites=0; // Farm and member writes may succeed independently.
  const receipts=[],listeners=new Map(),timers=new Map();let nextTimer=0;
  const localStorage={getItem:()=>raw,setItem(_key,value){writes++;raw=value;}};
  const window={__hobunjiGameStarted:true,__hobunjiPlayerProfile:{characterId:'hero',worldId:'farm'},
    BanditCamps:{getRetirementRevision:()=>revision,memberSaveCommitted(world,r=revision){receipts.push([world,r]);}},
    addEventListener:(name,fn)=>listeners.set(name,fn),
    FarmEditor:{saveFarmLayout(){farmWrites++;return !farmFails;}},
    HobunjiAutosaveScheduler:{canMergeMetadata:()=>true,wait:async()=>1,async mergeMetadata(baseline,records){
      if(gate){gate.begin();await gate.promise;}
      let answer;const self={postMessage:value=>{answer=value;}};
      vm.runInNewContext(workerSource,{self});self.onmessage({data:{id:1,raw:baseline,records}});return answer.merged;
    }},
  };
  const context=vm.createContext({window,localStorage,console,performance,document:{addEventListener(){}},
    _tothalWorldId:()=>window.__hobunjiPlayerProfile.worldId,
    captureMemberWorldData(meta){meta.worlds[0].members.hero={ore};return meta;},
    setTimeout(fn){timers.set(++nextTimer,fn);return nextTimer;},clearTimeout:id=>timers.delete(id),
  });
  vm.runInContext(metaSource,context);
  vm.runInContext(game.slice(start,end)+'\nthis.api={scheduleLootMemberSave,flushLootMemberSaveBackground,saveMemberWorldData,pending:()=>pendingLootMemberSave,farmPending:()=>pendingVegetationFarmSave};',context);
  return {api:context.api,window,receipts,listeners,writes:()=>writes,ore:()=>JSON.parse(raw).worlds[0].members.hero.ore,
    pickup(farm=false){ore++;revision++;context.api.scheduleLootMemberSave(farm);},
    farmFails(value){farmFails=value;},farmWrites:()=>farmWrites,timers,
    async runTimer(){const next=timers.entries().next().value;assert(next,'a retry timer is queued');timers.delete(next[0]);next[1]();await new Promise(resolve=>setImmediate(resolve));},
    pause(){let release,begin;const promise=new Promise(r=>{release=r;});const started=new Promise(r=>{begin=r;});return gate={promise,started,begin,release};}};
}
async function main(){
  {const f=fixture();f.pickup();const hold=f.pause();const save=f.api.flushLootMemberSaveBackground();await hold.started;
    f.pickup();hold.release();await save;
    assert.equal(f.ore(),2);assert.equal(f.writes(),1);assert(f.api.pending(),'second pickup remains dirty');
    assert.deepEqual(f.receipts,[['farm',2]],'receipt corresponds to the captured bandit generation');
    await f.api.flushLootMemberSaveBackground();assert.equal(f.ore(),3);assert.equal(f.writes(),2);assert.equal(f.api.pending(),false);}
  {const f=fixture();f.pickup();const hold=f.pause();const save=f.api.flushLootMemberSaveBackground();await hold.started;
    f.pickup();f.listeners.get('pagehide')();assert.equal(f.ore(),3);assert.equal(f.writes(),1);
    hold.release();await save;assert.equal(f.writes(),1,'pagehide wins; no stale second write');assert.equal(f.api.pending(),false);}
  {const f=fixture();f.pickup();const hold=f.pause();const save=f.api.flushLootMemberSaveBackground();await hold.started;
    f.window.__hobunjiPlayerProfile={characterId:'hero',worldId:'farm'};hold.release();await save;assert.equal(f.writes(),0,'same-ID replacement session invalidates the worker');}
  {const f=fixture();f.farmFails(true);f.pickup(true);await f.runTimer();
    assert.equal(f.api.pending(),false,'successful member save clears only member dirtiness');assert(f.api.farmPending());assert.equal(f.farmWrites(),1);
    assert.equal(f.timers.size,1,'a layout-only retry is scheduled automatically');
    f.farmFails(false);await f.runTimer();assert.equal(f.api.farmPending(),false);assert.equal(f.farmWrites(),2);assert.equal(f.writes(),1,'farm retry does not rewrite the member');}
  console.log('background loot scheduler: subsequent pickups, pagehide and owner changes preserve the canonical state');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
