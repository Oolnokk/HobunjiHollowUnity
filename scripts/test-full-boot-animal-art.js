'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const game=fs.readFileSync('docs/game.js','utf8'); // Execute the actual full-boot planner and cache reservations.
const start=game.indexOf('      async function prepareFullBootCreatureArt(');
const end=game.indexOf('      async function prepareCutsceneAssets(',start);
assert(start>=0&&end>start);
const make=new Function('deps', 'const {window,player,currentArea,shoulderPetObjects,companionObjects,hostileObjects,syncCompanionFromWhistle,fullBootArtPins,_genotypeTextureResidency,_genotypeTexCache,_genotypeTexPending,_getGenotypeTextures,renderGenotypeFor}=deps;\n'+game.slice(start,end)+'\nreturn prepareFullBootCreatureArt;');

function fixture({cost=0,failKey=null,cancelKey=null,existingKey=null,artBudgetBytes}={}){
  let active=true; // Generation lifetime controlled by the fake loader.
  const calls=[],events=[],released=[]; // Observable order and ownership.
  const cache={front:new Map()},pending=new Map(),pins=new Map(),held=new Map(),warm=new Set();
  const player={x:0,y:0},currentArea='local';
  const actor=(id,areaId,x,extras={})=>({creatureKey:'wolf',genotype:{sig:id},health:1,areaId,x,y:0,def:{sprites:{idle:'idle.png',run:['run.png']}},...extras});
  const shoulder=actor('shoulder','local',0,{stableRole:'shoulderPet',master:player});
  const companion=actor('companion','local',1,{stableRole:'companion',master:player});
  const shoulderPetObjects=new Set(),companionObjects=new Set(); // Pets deliberately do not exist before synchronization.
  const hostileObjects=new Set([
    actor('far','local',100),
    actor('veteran','remote',0,{_veteranRenderGenotype:{sig:'scarred'}}),
    actor('near','local',3),
    actor('near','local',4), // Same visible genotype, must not compose twice.
    actor('nelk','remote',0,{creatureKey:'nelk'}),
    actor('dead','local',0,{health:0}),
    actor('humanoid','local',0,{def:{}}),
    actor('swarm','local',0,{avatarRef:{swarm:true}}),
  ]);
  const eyeStateKey=eye=>typeof eye==='string'?'eye-'+eye:eye?'b':'o';
  const renderer={SPECIES:{wolf:{},nelk:{}},genotypeSignature:(_kind,g)=>g.sig,eyeStateKey,
    eyeStatesForKind:kind=>kind==='nelk'?['A','B','C','D']:[false,true]};
  const window={CreatureGenetics:{SPECIES_ALIAS:{}},CreatureGeneticsRender:renderer,
    FullPreloadRuntime:{isActive:g=>g===1&&active,artBudgetBytes},
    PlayerBodyAttachmentBridge:{prepareArrivalAppearance:c=>events.push('shoulder:'+c.genotype.sig)}};
  if(existingKey)cache.front.set(existingKey,{});
  const deps={window,player,currentArea,shoulderPetObjects,companionObjects,hostileObjects,
    syncCompanionFromWhistle(){events.push('sync');shoulderPetObjects.add(shoulder);companionObjects.add(companion);},
    fullBootArtPins:pins,_genotypeTexCache:cache,_genotypeTexPending:pending,
    _genotypeTextureResidency:{snapshot:()=>({estimatedBytes:cache.front.size*cost}),
      retain:(pin,key)=>held.set(pin,key),release:pin=>{if(held.has(pin))released.push(held.get(pin));held.delete(pin);},releaseWarm:pin=>{warm.add(held.get(pin));held.delete(pin);}},
    renderGenotypeFor:c=>c._veteranRenderGenotype||c.genotype, // Same owner contract as game.js deps.
    _getGenotypeTextures(kind,frame,g,eye,priority){
      const key=kind+'|'+frame+'|'+g.sig+'|'+eyeStateKey(eye);
      calls.push({key,priority});assert([...held.values()].includes(key),'reserve before composition');
      if(!cache.front.has(key))pending.set(key,Promise.resolve().then(()=>{
        if(key===cancelKey)active=false;
        if(key!==failKey)cache.front.set(key,{});
      }));
    }};
  return {run:()=>make(deps)(1),calls,events,pins,held,released,cache,warm};
}

(async()=>{
  const expected=['wolf|idle|shoulder|o','wolf|idle|companion|o','wolf|idle|near|o','wolf|idle|far|o','wolf|idle|scarred|o','nelk|idle|nelk|o'];
  const all=fixture();const result=await all.run();
  assert.deepEqual(all.events,['sync','shoulder:shoulder']);
  assert.deepEqual(all.calls.slice(0,expected.length).map(c=>c.key),expected,'all first frames precede optional variants, nearest local actors first');
  assert.equal(all.calls[0].priority,'shoulder-initial');
  assert.equal(all.calls[1].priority,'pet-initial');
  assert.equal(result.firstPrepared,expected.length);
  assert.equal(result.prepared,all.warm.size);assert.equal(all.pins.size,0);assert.equal(all.held.size,0,'successful preload retains no permanent live pins');
  assert.equal(result.failed,0);
  assert.equal(new Set(all.calls.map(c=>c.key)).size,all.calls.length,'deduplicate exact texture keys');
  assert(!all.calls.some(c=>/\|(?:dead|humanoid|swarm|veteran)\|/.test(c.key)),'skip dead/non-sprite actors and use veteran render genotype');
  assert(all.calls.some(c=>c.key==='nelk|idle|nelk|eye-A'),'normal cycle variants remain prepared');

  const tight=fixture({cost:64*1024*1024});const limited=await tight.run();
  assert.deepEqual(tight.calls.map(c=>c.key),expected,'limited budget pays for first appearances before extras');
  assert.equal(limited.firstSkipped,0);assert.equal(limited.extraPrepared,0);assert(limited.extraSkipped>0);

  const roomy=fixture({cost:64*1024*1024,artBudgetBytes:768*1024*1024});
  const roomyResult=await roomy.run();
  assert.equal(roomyResult.budgetBytes,768*1024*1024);
  assert.equal(roomyResult.firstSkipped,0);
  assert(roomyResult.extraPrepared>0,'desktop budget retains more animation variants');

  const missing=fixture({failKey:expected[2]});const failed=await missing.run();
  assert.equal(failed.firstFailed,1);assert.equal(failed.failed,1);
  assert(missing.released.includes(expected[2]));assert(!missing.warm.has(expected[2]));
  assert(missing.warm.has(expected[3]),'failure does not strand following animals');

  const cancelled=fixture({cancelKey:expected[1]});await cancelled.run();
  assert.deepEqual(cancelled.calls.map(c=>c.key),expected.slice(0,2));
  assert.deepEqual(cancelled.released,[expected[1]],'in-flight cancellation releases its pin');
  assert.equal(cancelled.held.size,0,'cancelled generation retains no reservations');assert(cancelled.warm.has(expected[0]),'completed art remains evictable');

  const cached=fixture({existingKey:expected[0]});const reused=await cached.run();
  assert.equal(reused.cached,1);assert(cached.warm.has(expected[0]));
  console.log('Full boot animal art: actual pet synchronization, first-frame priority, genotype identity, budget, deduplication and cancellation passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
