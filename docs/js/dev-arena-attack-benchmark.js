// Isolated single-attacker combat captures. No scheduler or scene polling while idle.
(() => {
  'use strict';
  const AREA='map_dev_arena';
  const START={c:7.5,r:12.5}, TARGET={c:10.5,r:12.5}; // Fixed dry arena lane south of the pond.
  const FX={stampedRings:'Stamped lunge rings',attackTrails:'Melee attack trails / ribbons',projectileTrails:'Projectile trails',afterimages:'Motion blur / afterimages',hitSparks:'Impact sparks',hitFlash:'Hit flash',telegraphTint:'Windup / strike tint',resourceRings:'Resource rings (health, stamina, footing, afflictions)'};
  const preferences=Object.fromEntries(Object.keys(FX).map(k=>[k,true])); // Read only between runs; never persisted.
  let deps, run=null, last=null, status, startButton, stopButton, select, repeats, inputs=[]; // UI and one encounter owner.
  const active=()=>!!run;
  const captureReportValid=(report,minimum)=>!!report && report.reason==='arena attack benchmark' && report.schedulerBoundaryAvailable && report.completeFrames>=minimum && !report.interruptedFrames && !report.skippedNonWorldFrames && report.areaAtArm===AREA && report.areas?.length===1 && report.areas[0]===AREA; // Fail closed for auto-stopped, mixed or incomplete probe windows.
  const inArena=()=>deps?.isDevMode?.() && deps.getCurrentArea()===AREA;
  const ownsActor=c=>!!run && (c===run.attacker || c===run.dummy);
  const owns=(c,target)=>!!run && !run.cancelled && c===run.attacker && target===run.dummy && inArena();
  const animalTarget=c=>run?.attacker===c && run?.dummy && owns(c,run.dummy) ? run.dummy : null; // Native pounce gets only its owned dummy, never a player or spectator.
  const vfxOff=key=>!!run && inArena() && run.fx[key]===false;
  function catalog(){
    const list=[]; // Live authored catalogs, not a duplicated list of technique names.
    for(const id of ['swingCombo','pokeCombo']) {
      const steps=window.Combat?.comboData?.[id]||[];
      steps.forEach((_,step)=>list.push({family:'combo',id,step,label:id+' '+(step+1)}));
    }
    for(const id of Object.keys(window.Combat?.quickAttackData?.TECHNIQUES||{}))list.push({family:'quick',id,label:id});
    if(window.Combat?.chargedBreakerData)list.push({family:'charged',id:'chargedBreaker',label:'Charged Breaker (native sampled charge)'});
    if(window.Combat?.counterShieldData)list.push({family:'counter',id:'counterShield',label:'Counter Shield (riposte only)'});
    const tools=deps?.devTestLookDeps?.toolDefs||{};
    for(const [id,def] of Object.entries(window.RangedWeapons?.config||{}))
      if(id!=='torch' && tools[id] && Number(def?.fireDurationS)>0 && Number(def?.rangeTiles)>0)
        list.push({family:'ranged',id,label:'Ranged: '+id});
    // These species use the shared native pounce, not a species wrapper or flying encounter.
    for(const species of ['gar-wolf','dabinggi-hound']){
      const def=deps?.CREATURE_DB?.[species];
      if(def?.attacks?.includes('pounce') && window.Combat?.animalAttacks?.start)
        list.push({family:'animal',id:'pounce',species,label:(def.label||species)+': Pounce'});
    }
    return list;
  }
  function say(s){if(status)status.textContent=s;}
  function busy(on){if(startButton)startButton.disabled=on;if(stopButton)stopButton.disabled=!on;for(const el of [...inputs,select,repeats])if(el)el.disabled=on;}
  function assertRun(s){
    if(run!==s || s.cancelled || !inArena() || document.hidden || deps.getActiveScene()!==s.scene)throw Error('Run stopped: arena, focus or scene changed.');
    if(Math.hypot(deps.player.x-s.playerX,deps.player.y-s.playerY)>deps.TILE*.15)throw Error('Player moved; stand still during the benchmark.');
    const cam=deps.getActiveCamera?.(); if(cam&&s.camera&&(Math.hypot(cam.position.x-s.camera.x,cam.position.y-s.camera.y,cam.position.z-s.camera.z)>.15 || (cam.quaternion&&s.camera.q&&Math.abs(cam.quaternion.x*s.camera.q.x+cam.quaternion.y*s.camera.q.y+cam.quaternion.z*s.camera.q.z+cam.quaternion.w*s.camera.q.w)<.9999)))throw Error('Camera moved; keep the view fixed.');
    for(const c of deps.hostileObjects)if(c.areaId===AREA && c.health>0 && c!==s.attacker && c!==s.dummy)throw Error('Another live creature entered the test lane.');
    for(const c of deps.companionObjects||[])if(c.areaId===AREA && c.health>0)throw Error('Remove companions before benchmarking.');
  }
  // Temporary shared post-game subscriber; no independent RAF or idle polling.
  function wait(s,ms,minFrames=0,until=null,timeout=ms+15000){
    assertRun(s);
    const start=performance.now(),first=window.WorldRenderPipeline.frameCount();
    return new Promise((resolve,reject)=>{
      let off=null,timer=null,done=false;
      const finish=error=>{
        if(done)return;done=true;off?.();clearTimeout(timer);s.abortWait=null;
        if(error)reject(error);else resolve();
      };
      s.abortWait=()=>finish(Error('Run stopped.'));
      timer=setTimeout(()=>finish(Error('Capture timed out (world rendering or attack did not settle).')),timeout);
      try{off=window.RuntimeFrameScheduler.register('dev-arena-attack-wait',()=>{
        try{
          assertRun(s);
          if(s.capture && window.ProbePerformanceCapture.activeToken!==s.capture)throw Error('Performance capture ended or was replaced; trial discarded.');
          if(performance.now()-start>=ms && window.WorldRenderPipeline.frameCount()-first>=minFrames && (!until||until()))finish();
        }catch(e){finish(e);}
      },{phase:'post-game',owner:'DevArenaAttackBenchmark',description:'Bounded opt-in capture wait'});}
      catch(e){finish(e);}
    });
  }
  function stop(s){if(!s)return;s.cancelled=true;s.pending=null;s.abortWait?.();}
  function cancelCapture(s){
    if(s.capture && window.ProbePerformanceCapture.activeToken===s.capture)window.ProbePerformanceCapture.cancel();
    s.capture=false;
  }
  function retire(c){
    if(!c)return;
    window.Combat?.animalAttacks?.cancel?.(c);
    window.Combat?.cancelStagedForAttacker?.(c);
    window.RangedWeapons?.cancelBanditAction?.(c);
    window.RangedWeapons?.retireOwnerProjectiles?.(c);
    window.BanditCombat?.cancelLunge?.(c);
    deps.hostileObjects.delete(c);
    deps.corpseObjects?.delete?.(c); // A failed/lethal trial must never leave a benchmark corpse in the scene.
    if(!c._banditDisposed){c._banditDisposed=true;deps.despawnCreature(c);}
  }
  function clean(s){const a=s.attacker,d=s.dummy;s.pending=null;s.attacker=s.dummy=null;try{retire(a);}finally{retire(d);}}
  async function spawn(s,spec,role){
    const pos=role==='attacker'?START:TARGET;
    if(role==='attacker' && spec.family==='animal'){
      const c=deps.makeCreatureEntity(spec.species,pos.c*deps.TILE,pos.r*deps.TILE,{_devArenaAttackFixture:true,combatTutorialTarget:true,combatTutorialHostile:false});
      if(!c)throw Error('Could not build animal fixture: '+spec.species);
      try{assertRun(s);c.facing=0;s[role]=c;deps.hostileObjects.add(c);}catch(e){retire(c);throw e;}
      return;
    }
    const tools=deps.devTestLookDeps.toolDefs, weaponKey='fishingspear';
    if(!tools[weaponKey])throw Error('Benchmark weapon unavailable: '+weaponKey);
    const cfg={...s.cfg,_namedNpcCombat:{weaponKey,weaponMastery:0,attackTag:tools[weaponKey].dmgType||'sharp'},rangedWeaponChanceByRank:{},trinketLoadout:null,combatPursuit:null,quickAttackTuning:null};
    const loadout={tap1:'pokeCombo',tap2:null,hold1:null,hold2:null}; // Only the chosen action is forced below.
    const rangedKey=role==='attacker'&&spec.family==='ranged'?spec.id:null;
    const c=await window.BanditCombat.makeEntity(cfg,'grunt',0,pos.c*deps.TILE,pos.r*deps.TILE,{
      zoneId:AREA,scene:s.scene,grid:deps.getActiveGrid(),enemyLoadoutKind:'dev-arena-benchmark',rosterOverride:structuredClone(s.roster),preserveRoster:true,disableCombatClass:true,
      defOverride:{rangedWeaponKey:rangedKey,banditAbilityLoadout:loadout,lootPool:null,maxHealth:10000},
      extra:{_devArenaAttackFixture:true,combatTutorialTarget:true,combatTutorialHostile:false,name:role==='attacker'?'Benchmark attacker':'Benchmark dummy'}
    });
    if(!c)throw Error('Could not build '+role);
    try {
      assertRun(s);
      if(rangedKey && (c.def.rangedWeaponKey!==rangedKey||!c._banditRangedToolHolder))throw Error('Ranged loadout could not be equipped: '+rangedKey);
      c.facing=role==='attacker'?0:Math.PI; c.state='idle';
      s[role]=c;deps.hostileObjects.add(c);
    } catch(e){retire(c);throw e;}
  }
  function advanceActor(c,dt){
    const s=run;
    if(!s || !s.dummy || !owns(c,s.dummy))return false;
    if(s.pending){
      const spec=s.pending;s.pending=null;
      try{
        if(spec.family==='animal'){
          // Match the native hostile dispatcher's base payment; the named move owns its own additional cost and animation.
          window.ResourceSystem?.spendStamina(c,c.def.attackStaminaCost,'creature attack',{actionKind:'combatCreatureSpecial',abilityId:'creatureSpecial'});
          c.attackCooldownT=c.def.attackCooldownS;
          s.started=window.Combat.animalAttacks.start(c,spec.id,{target:s.dummy});
        }else s.started=window.BanditCombat.startBenchmarkAttack(c,s.dummy,spec);
      }
      catch(e){s.attackError=String(e?.message||e);}
    }
    if(!c.isBandit)return window.Combat.animalAttacks.update(c,dt);
    return window.BanditCombat.advanceBenchmarkAttack(c,dt,s.dummy);
  }
  function startCapture(s){
    if(window.ProbePerformanceCapture?.active || window.RenderABBenchmark?.isRunning?.() || window.PixelProbe?.armed || window.PixelProbe?.recording)throw Error('Another performance capture is active.');
    window.ProbePerformanceCapture.start(AREA);s.capture=window.ProbePerformanceCapture.activeToken;
    if(!s.capture)throw Error('Performance capture did not start.');
  }
  function endCapture(s,minimum){
    if(!s.capture || window.ProbePerformanceCapture.activeToken!==s.capture)throw Error('Performance capture ended before the trial completed.');
    const report=window.ProbePerformanceCapture.finish('arena attack benchmark');s.capture=false;
    if(!captureReportValid(report,minimum))throw Error('Incomplete or mixed-area performance capture; trial discarded.');
    return report;
  }
  function summary(report){return {frames:report.completeFrames,elapsedMs:report.elapsedMs,driver:report.gameLoop,interval:report.frameIntervals,scheduler:report.schedulerFrame,subsystems:report.subsystems,nativePasses:report.nativePasses,counters:report.counterDeltas,outsideFrameSubsystems:report.outsideFrameSubsystems,rendererBuilds:report.rendererBuilds,worldCollision:report.worldCollision,browser:report.browser,slowFrames:report.slowSchedulerFrames,slowIntervals:report.slowFrameIntervals};}
  async function trial(s,spec,rep){
    try {
      await spawn(s,spec,'dummy');await spawn(s,spec,'attacker');
      // Fresh transient actors, same appearance, positions, equipment, HP and stamina on every repetition.
      if(spec.family==='ranged'){s.attacker._rangedMode=true;window.RangedWeapons.setLoaded(spec.id,true,s.attacker);}
      await wait(s,1200,20);
      startCapture(s);await wait(s,1500,31);
      const idle=endCapture(s,30);
      s.started=false;s.attackError=null;
      const before=s.dummy.health;
      startCapture(s);
      await wait(s,0,2); // Probe drops its first completed frame; arm BEFORE the attack-start frame.
      s.pending=spec; // Attack is launched inside updateHostiles on the next real driver frame.
      await wait(s,100,1,()=>s.started||!!s.attackError||!s.pending);
      if(!s.started||s.attackError)throw Error(s.attackError||'Attack executor rejected selection');
      await wait(s,300,2,()=>!window.Combat?.animalAttacks?.isBusy(s.attacker)&&(!s.attacker._benchmarkCounterAction||s.attacker._benchmarkCounterAction.phase==='done')&&!s.attacker._banditAction&&!s.attacker._banditLunging&&!s.attacker._rangedAction&&!s.attacker._banditToolTail&&!(window.RangedWeapons.benchmarkFlightCount(s.attacker)>0));
      await wait(s,1500,21); // Includes a fixed residual VFX window; long-lived effects must be disclosed separately.
      const attack=endCapture(s,20);
      return {attack:spec.label,family:spec.family,species:spec.species||null,repetition:rep,damage:before-s.dummy.health,hit:s.dummy.health<before,
        verifiedFrames:true,
        idle:summary(idle),active:summary(attack),
        // Mean-based estimate only; does not assert causality or remove scheduling noise.
        estimatedExtraDriverMs: Number.isFinite(idle.gameLoop?.meanMs)&&Number.isFinite(attack.gameLoop?.meanMs)
          ? (attack.gameLoop.meanMs-idle.gameLoop.meanMs)*attack.completeFrames:null};
    } finally {
      cancelCapture(s);
      clean(s);
    }
  }
  async function start(){
    if(run||!inArena())return;
    if(!window.ProbePerformanceCapture||!window.RuntimeFrameScheduler?.register||!window.WorldRenderPipeline?.frameCount||!window.BanditCombat?.startBenchmarkAttack){say('Required combat/probe modules unavailable.');return;}
    if(window.ProbePerformanceCapture.active||window.RenderABBenchmark?.isRunning?.()||window.PixelProbe?.armed||window.PixelProbe?.recording){say('Stop the other performance capture first.');return;}
    const list=catalog(), choice=select?.value||'all', selected=choice==='all'?list:list.filter(spec=>specKey(spec)===choice);
    if(!selected.length){say('No supported attacks loaded.');return;}
    const count=Math.max(1,Math.min(5,Math.floor(Number(repeats?.value)||1)));
    const cam=deps.getActiveCamera?.();
    const s=run={fx:{...preferences},scene:deps.getActiveScene(),playerX:deps.player.x,playerY:deps.player.y,camera:cam?{x:cam.position.x,y:cam.position.y,z:cam.position.z,q:cam.quaternion?.clone?.()}:null,cancelled:false,results:[],capture:false};
    last={area:AREA,latestChange:'Scheduler-owned cancellable captures, isolated NPC and animal attacks',settings:s.fx,start:START,target:TARGET,repetitions:count,results:s.results,status:'running',limitations:['Native NPC melee/ranged executors and selected ground-animal pounces only; other animal moves, boss, flask, player-only and conditional-bonus scenarios not included.','Counter Shield measures riposte, not guard preparation. Charged Breaker samples native random charge.','Stationary dummy uses native hit resolution but no autonomous AI or knockback movement; the attacker uses scripted selection rather than natural AI.','The final 1.5-second tail is bounded; persistent effects beyond it are not measured. Embedded projectiles retire between trials.','Wall-clock CPU and frame timing, not GPU execution.']};
    const governor=window.RenderQualityGovernor, dodge=window.HobunjiDodgeFeedback;
    const oldQuality=governor?.isEnabled?.(),oldBlur=dodge?.afterimagesEnabled?.();
    const stopOnHidden=()=>{if(document.hidden)stop(s);}; // RAF may be suspended in a background tab; stop immediately rather than waiting for another frame.
    document.addEventListener('visibilitychange',stopOnHidden);
    busy(true);
    try {
      assertRun(s);
      if(Math.abs(s.playerY-TARGET.r*deps.TILE)<deps.TILE*1.25 && s.playerX>=START.c*deps.TILE-deps.TILE && s.playerX<=TARGET.c*deps.TILE+deps.TILE)throw Error('Stand outside the attack lane (south half of arena, row 12.5).');
      if(Math.hypot(s.playerX-TARGET.c*deps.TILE,s.playerY-TARGET.r*deps.TILE)>deps.TILE*5 || Math.hypot(s.playerX-START.c*deps.TILE,s.playerY-START.r*deps.TILE)>deps.TILE*5)throw Error('Stand within five tiles of both actors to avoid offscreen duel staging.');
      governor?.setEnabled(false);dodge?.setAfterimagesEnabled(s.fx.afterimages,false);
      s.cfg=await window.BanditCombat.loadGangConfig();if(!s.cfg)throw Error('Bandit config unavailable');
      s.roster=await window.BanditCombat.rollRoster(s.cfg,'grunt','Benchmark NPC');
      assertRun(s);
      for(const spec of selected)for(let rep=1;rep<=count;rep++){
        say('Testing '+spec.label+' ('+rep+'/'+count+') — '+s.results.length+'/'+selected.length*count);
        try{s.results.push(await trial(s,spec,rep));}
        catch(e){assertRun(s);s.results.push({attack:spec.label,repetition:rep,error:String(e?.message||e)});}
        await wait(s,1500,10); // Prior trails/sparks age out before building the next fixture.
      }
      const failures=s.results.filter(row=>row.error).length; // Never present executor failures as successful measurements.
      last.status=failures?'complete-with-errors':'complete';last.successfulTrials=s.results.length-failures;last.failedTrials=failures;say('Finished '+last.successfulTrials+' valid trials; '+failures+' failed. Copy report.');
    }catch(e){last.status='stopped';last.error=String(e?.message||e);say(last.error);}
    finally {
      try{cancelCapture(s);clean(s);}
      finally{document.removeEventListener('visibilitychange',stopOnHidden);try{if(oldQuality!=null)governor?.setEnabled(oldQuality);}finally{try{if(oldBlur!=null)dodge?.setAfterimagesEnabled(oldBlur,false);}finally{run=null;busy(false);}}}
    }
  }
  function specKey(spec){return [spec.family,spec.id,spec.species??'',spec.step??''].join(':');} // Stable selection even if async catalogs insert new techniques.
  function refreshCatalog(){
    if(!select||run)return;
    const prior=select.value;select.replaceChildren(new Option('All supported attacks','all'));
    catalog().forEach(spec=>select.add(new Option(spec.label,specKey(spec))));
    if([...select.options].some(o=>o.value===prior))select.value=prior;
  }
  function init(injected){
    deps=injected;
    const panel=document.getElementById('devSpawnPanel');if(!panel||document.getElementById('devArenaAttackBenchmark'))return;
    const box=document.createElement('details');box.id='devArenaAttackBenchmark';box.style.cssText='padding:8px;border-top:1px solid #888';
    const heading=document.createElement('summary');heading.textContent='Single-NPC attack benchmark';box.append(heading);
    const intro=document.createElement('p');intro.textContent='Clear other creatures and companions. Stand near the arena entry, look toward the dry south lane, then keep still. Each trial rebuilds the selected attacker and the same dummy. VFX toggles apply only during the test.';box.append(intro);
    select=document.createElement('select');box.append(select);box.addEventListener('toggle',()=>{if(box.open)refreshCatalog();});
    repeats=document.createElement('input');repeats.type='number';repeats.min='1';repeats.max='5';repeats.value='1';repeats.style.width='4em';
    const label=document.createElement('label');label.textContent=' Repetitions ';label.append(repeats);box.append(label);
    preferences.afterimages=window.HobunjiDodgeFeedback?.afterimagesEnabled?.()??false;
    for(const [key,name] of Object.entries(FX)){
      const row=document.createElement('label');row.style.display='block';const input=document.createElement('input');input.type='checkbox';input.checked=preferences[key];input.addEventListener('change',()=>{preferences[key]=input.checked;});inputs.push(input);row.append(input,' '+name);box.append(row);
    }
    const button=(name,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=name;b.addEventListener('click',fn);box.append(b);return b;};
    startButton=button('Run attacks',()=>{void start();});stopButton=button('Stop',()=>stop(run));stopButton.disabled=true;
    status=document.createElement('p');status.setAttribute('role','status');status.textContent='Ready. No measurements yet.';
    button('Copy report',async()=>{try{if(!last)throw Error('No report yet');await navigator.clipboard.writeText(JSON.stringify(last,null,2));say('Report copied.');}catch(e){say(String(e.message));}});box.append(status);
    const output=document.createElement('textarea');output.readOnly=true;output.rows=4;output.style.width='100%';button('Show report text',()=>{output.value=last?JSON.stringify(last,null,2):'No report yet';output.select();});box.append(output);
    panel.append(box);refreshCatalog();
  }
  window.DevArenaAttackBenchmark=Object.freeze({init,active,owns,ownsActor,animalTarget,vfxOff,advanceActor,catalog,captureReportValid,snapshot:()=>last});
})();
