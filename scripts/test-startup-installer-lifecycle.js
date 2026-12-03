'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=path=>fs.readFileSync(path,'utf8');
function fixture(){
  let now=0,seq=0;
  const timers=new Map(),warnings=[];
  const context={console,performance:{now:()=>now},
    setTimeout(fn,ms){timers.set(++seq,{fn,at:now+ms});return seq;},
    clearTimeout(id){timers.delete(id);},
    setInterval(){throw Error('no permanent installer interval');},
    __farmLog(message){warnings.push(message);}
  };
  context.window=context;
  vm.createContext(context);
  const run=path=>vm.runInContext(read(path),context,{filename:path});
  function advance(ms){
    const end=now+ms;
    for(;;){
      const next=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!next)break;
      now=next[1].at;timers.delete(next[0]);next[1].fn();
    }
    now=end;
  }
  run('docs/js/scene-ready-poller.js');
  return {w:context,run,advance,timers,warnings};
}
(async()=>{
  const {w,advance,timers,warnings}=fixture();
  const owner=w.SceneReadyPoller;
  let calls=0,ready=false;
  const lease=owner.installWhenReady('late',()=>{calls++;return ready;},{timeoutMs:500,intervalMs:50});
  assert.equal(calls,1);
  assert.equal(owner.installWhenReady('late',()=>{throw Error('duplicate predicate');}),lease);
  assert.equal(timers.size,1);
  advance(100);
  assert.equal(calls,3);
  ready=true;
  assert.equal(lease.checkNow(),true);
  assert.equal(timers.size,0,'explicit dependency handoff retires timer immediately');
  advance(1000);
  assert.equal(calls,4,'no attempts after success');
  assert.equal(lease.snapshot().status,'ready');
  const immediate=owner.installWhenReady('instant',()=>true);
  assert.equal(immediate.snapshot().attempts,1);
  assert.equal(timers.size,0,'already-ready installer never schedules');
  const timeout=owner.installWhenReady('timeout',()=>false,{timeoutMs:100,intervalMs:25});
  advance(100);
  assert.equal(timeout.snapshot().status,'timed-out');
  assert.equal(timers.size,0);
  const retry=owner.installWhenReady('timeout',()=>true);
  assert.equal(retry.snapshot().status,'ready');
  assert.equal(timeout.cancel(),false,'stale handle cannot cancel replacement');
  const failure=owner.installWhenReady('failure',()=>{throw Error('fixture failure');});
  assert.equal(failure.snapshot().status,'failed');
  assert.equal(failure.snapshot().error,'fixture failure');
  assert.equal(timers.size,0);
  let cancelCalls=0;
  const cancelled=owner.installWhenReady('cancelled',()=>{cancelCalls++;return false;});
  assert.equal(cancelled.cancel(),true);
  advance(1000);
  assert.equal(cancelCalls,1);
  assert.equal(owner.debugSnapshot().pending,0);
  assert(owner.debugReportLines()[0].includes('failure=failed'));
  assert.equal(warnings.length,2,'only terminal failures/timeouts warn');
  await assert.rejects(owner.pollUntilReady(()=>{throw Error('legacy exception');}),/legacy exception/);
  let done=false;
  const legacy=owner.pollUntilReady(()=>done,100,25);
  done=true;advance(25);await legacy;
  assert.equal(timers.size,0);
  let shouldThrow=false;
  const laterFailure=owner.pollUntilReady(()=>{if(shouldThrow)throw Error('later failure');return false;},100,25);
  const rejection=assert.rejects(laterFailure,/later failure/);
  shouldThrow=true;advance(25);await rejection;
  assert.equal(timers.size,0,'legacy asynchronous failure releases its timer');
  const shorter=owner.installWhenReady('shorter-than-interval',()=>false,{timeoutMs:10,intervalMs:250});
  advance(10);
  assert.equal(shorter.snapshot().status,'timed-out');
  assert.equal(timers.size,0,'deadline is honored even when shorter than interval');

  // Actual prayer/rest integration: deliberately start without game globals.
  const rest=fixture();
  const R=rest.w;
  R.document={querySelector:()=>({}),getElementById:()=>null};
  R.TemplePrayerRestBlessings={version:4,_test:{promptEligible:()=>false},movementSpeedMultiplier:()=>1.08,isWellRested:()=>true};
  R.NpcYawnRest={playerMovementMultiplier:()=>.25};
  rest.run('docs/js/devotion-rest-buffs.js');
  assert.equal(rest.timers.size,1);
  rest.advance(60000);
  assert.equal(rest.timers.size,0,'missing startup dependencies cannot poll forever');
  assert.equal(R.DevotionRestBuffs.debugSnapshot().startup.status,'timed-out');
  let baseReads=0;
  R.Combat={getMovementSpeedMul(){baseReads++;return .8;}};
  R.WorldPopupText={syncInteractionPrompts(options){return options;}};
  R.__hobunjiFurnitureDebug={sitInteraction:{phase:'active'}};
  R.__farmDebugTools={};
  R.AlchemySystem={};
  assert(R.DevotionRestBuffs.install(),'real game-init retry succeeds after timeout');
  assert.equal(rest.timers.size,0);
  assert.equal(R.__hobunjiFurnitureDebug.sitState.phase,'active');
  assert.equal(R.Combat.getMovementSpeedMul(),.8*1.08*.25);
  const movement=R.Combat.getMovementSpeedMul;
  R.Combat.getMovementSpeedMul=function(){return movement.call(this)*2;}; // Another owner composes, without forwarding marker.
  const prompt=R.WorldPopupText.syncInteractionPrompts;
  R.WorldPopupText.syncInteractionPrompts=function(options){return prompt.call(this,options);};
  const composedMovement=R.Combat.getMovementSpeedMul,composedPrompt=R.WorldPopupText.syncInteractionPrompts;
  R.DevotionRestBuffs.install();
  assert.equal(R.Combat.getMovementSpeedMul,composedMovement,'do not stack multiplier through a composing wrapper');
  assert.equal(R.WorldPopupText.syncInteractionPrompts,composedPrompt);
  assert.equal(R.Combat.getMovementSpeedMul(),.8*1.08*.25*2);
  assert.equal(baseReads,2);
  assert.equal(R.DevotionRestBuffs.potionStackScale({potencyTier:2}),4/3);
  assert.equal(R.__farmDebugTools.prayerRestIntegrationSnapshot().startup.status,'ready');
  R.Combat={getMovementSpeedMul:()=>1}; // Genuine replacement of the owner namespace.
  assert(R.DevotionRestBuffs.install());
  assert.equal(R.Combat.getMovementSpeedMul(),1.08*.25);
  assert.equal(rest.timers.size,0);

  // Banubu's real quest installer uses the same owner, with explicit init.
  const quest=fixture(), Q=quest.w;
  Q.document={};
  quest.run('docs/js/banubu-questline.js');
  assert.equal(quest.timers.size,1);
  quest.advance(20000);
  assert.equal(quest.timers.size,0);
  assert.equal(Q.SceneReadyPoller.debugSnapshot().installers.find(r=>r.id==='banubu-questline').status,'timed-out');
  const registered=[];
  Q.DialogueContent={registerTreeProvider(id){registered.push('tree:'+id);},registerActionHandler(id){registered.push('action:'+id);},registerNodeEnterHandler(id){registered.push('node:'+id);}};
  Q.CookingSystem={unlockRecipe(){}};
  Q.KeyItemSystem={defineMany(){registered.push('keys');},define(){}};
  Q.TeaGrinder={allBlendEffects(){return [];},registerItemDefs(){registered.push('tea');}};
  Q.BanubuQuestContent={NPC_ID:'banubu',ensureCookingRecipes(){registered.push('recipes');},keyItems:[],stageDefaults:[]};
  const deps={getQuestProgress:()=>({})};
  assert(Q.BanubuQuestline.init(deps),'explicit quest initialization can retry after startup timeout');
  assert.equal(quest.timers.size,0);
  assert.equal(Q.SceneReadyPoller.debugSnapshot().installers.find(r=>r.id==='banubu-questline').status,'ready');
  const count=registered.length;
  assert(count>=5,'real quest registrations happened');
  Q.BanubuQuestline.init(deps);
  quest.advance(20000);
  assert.equal(registered.length,count,'repeat initialization does not re-register quest handlers');
  assert.equal(quest.timers.size,0);

  // Music must wrap its independent owner before TownMine arrives, then retire its lease.
  const march=fixture(), M=march.w;
  M.fetch=async()=>({ok:true,json:async()=>({})});
  let musicInitDeps;
  M.Music={init(deps){musicInitDeps=deps;},updateAmbientCues(){}};
  const plainMusicInit=M.Music.init;
  march.run('docs/js/harlyao-night-march-music.js');
  assert.notEqual(M.Music.init,plainMusicInit);
  assert.equal(march.timers.size,1);
  march.advance(60000);
  assert.equal(march.timers.size,0);
  M.TownMine={bgmTracksForArea:()=>[]};
  const wrappedMusic=M.Music.init;
  assert(M.HarlyaoNightMarchMusic.install(),'real game-init retry after timeout');
  assert.equal(M.Music.init,wrappedMusic,'do not compose music twice');
  const mine=M.TownMine.bgmTracksForArea;
  M.Music.init({isPlayerInCombat:()=>true});
  assert.equal(typeof musicInitDeps.isPlayerInCombat,'function');
  assert(M.HarlyaoNightMarchMusic.install());
  assert.equal(M.TownMine.bgmTracksForArea,mine);
  assert.equal(march.timers.size,0);

  // Terror retains only the gameplay interval and must not reinstall from it.
  const terror=fixture(), T=terror.w;
  T.fetch=async()=>({ok:true,json:async()=>({})});
  let tick, intervalCount=0, combatReads=0, stage=-1, mountDeps;
  T.setInterval=(fn,ms)=>{assert.equal(ms,250);tick=fn;return ++intervalCount;};
  const combat={getMovementSpeedMul:()=>1};
  Object.defineProperty(T,'Combat',{get(){combatReads++;return combat;}});
  T.HarlyaoNightMarchMusic={debugSnapshot:()=>({active:stage>=0,stageIndex:stage})};
  terror.run('docs/js/harlyao-terror.js');
  assert.equal(intervalCount,1,'one legitimate gameplay interval');
  assert.equal(terror.timers.size,1,'separate startup retry');
  terror.advance(60000);
  assert.equal(terror.timers.size,0);
  const readsAtTimeout=combatReads;
  tick();
  assert.equal(combatReads,readsAtTimeout,'gameplay tick cannot resurrect expired startup installer');
  T.EffectBuffBar={registerProvider:()=>true,refresh(){}};
  T.Mounts={init(deps){mountDeps=deps;}};
  assert(T.HarlyaoTerror.install(),'explicit handoff retries after timeout');
  T.Mounts.init({getAlchemySpeedMul:()=>2});
  const readsAfterInstall=combatReads;
  stage=0;
  terror.advance(500);tick();
  assert.equal(T.HarlyaoTerror.getStacks(),6);
  assert(Math.abs(combat.getMovementSpeedMul()-.82)<1e-9);
  assert(Math.abs(mountDeps.getAlchemySpeedMul()-1.64)<1e-9);
  stage=-1;
  terror.advance(500);tick();
  assert.equal(T.HarlyaoTerror.getStacks(),0);
  assert.equal(combatReads,readsAfterInstall,'gameplay sampling never revisits startup hooks');
  assert.equal(terror.timers.size,0);
  assert.equal(intervalCount,1);

  const handoff=fixture(), H=handoff.w.SceneReadyPoller;
  let attempts=0, available=false;
  const predicate=()=>{attempts++;return available;};
  assert.equal(H.ensureInstalled('handoff',predicate,{timeoutMs:100,intervalMs:25}),false);
  assert.equal(attempts,1);
  available=true;
  assert(H.ensureInstalled('handoff',predicate));
  assert.equal(attempts,2);
  assert.equal(handoff.timers.size,0);
  assert(H.ensureInstalled('handoff',predicate));
  assert.equal(attempts,2,'ready handoff is a no-op');
  available=false;
  assert.equal(H.ensureInstalled('late-handoff',predicate,{timeoutMs:100,intervalMs:25}),false);
  handoff.advance(100);
  assert.equal(handoff.timers.size,0);
  available=true;
  assert(H.ensureInstalled('late-handoff',predicate));
  assert.equal(handoff.timers.size,0);
  console.log('startup lifecycle: timer retirement, duplicate leases, timeout/retry, errors, cancellation and real integrations passed');
})().catch(error=>{console.error(error);process.exitCode=1;});


// The profiler no longer patches renderer.render or starts a readiness timer.
{
  const source=read('docs/js/performance-debug.js');
  const start=source.indexOf('  let removeRendererProfiler =');
  const end=source.indexOf('  function ensureLongTaskObserver()',start);
  assert(start>=0&&end>start);
  let now=0,hook=null,registrations=0,removals=0;
  const renderer={render(){},info:{render:{calls:7,triangles:14},memory:{geometries:3,textures:2}}};
  const original=renderer.render;
  const context={root:{__hobunjiGameRenderer:renderer,RenderHooks:{register(spec){registrations++;hook=spec;return()=>{removals++;hook=null;};}}},performance:{now:()=>now},perfState:{renderCpuMs:0,renderSamples:0}};
  vm.createContext(context);
  vm.runInContext(source.slice(start,end),context);
  assert.equal(context.installRendererProfiler(),true);
  assert.equal(context.installRendererProfiler(),true);
  assert.equal(registrations,1);
  assert.equal(renderer.render,original);
  assert.equal(hook.appliesTo({renderer:{}}),false);
  assert.equal(hook.appliesTo({renderer}),true);
  const timestamp=hook.before();now=4;
  hook.afterRender({renderer},timestamp);
  assert.equal(context.perfState.renderCpuMs,4);
  assert.equal(context.perfState.renderSamples,1);
  assert.equal(context.perfState.calls,7);
  context.uninstallRendererProfiler();
  context.uninstallRendererProfiler();
  assert.equal(removals,1);
  assert.equal(hook,null);
  context.installRendererProfiler();
  assert.equal(registrations,2);
  context.uninstallRendererProfiler();
  console.log('native profiler hook lifecycle passed');
}
