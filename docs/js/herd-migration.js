// Fixed identities and even civil-day migration. No zone scene is built by the planner.
(() => {
  'use strict';
  const N='map_northern_cliffs', W='map_western_slope', C='map_southern_cloud_forest', E='map_eastern_mire';
  const CYCLE_DAYS=2; // Each leg lasts two civil days; migrating herds start opposite one another.
  const DEFINITIONS=Object.freeze([
    {id:'moot-0',kind:'moot',route:[W,N],phase:0},
    {id:'moot-1',kind:'moot',route:[W,N],phase:1},
    {id:'uumkaoii-0',kind:'uumkaoii-wild',route:[C,N],phase:0},
    {id:'uumkaoii-1',kind:'uumkaoii-wild',route:[C,N],phase:1},
    {id:'voorg-ass-0',kind:'voorg-ass',route:[N],phase:0},
    {id:'puktuk-0',kind:'puktuk',route:[W],phase:0},
  ]);
  const PARK_PREFIX='herd-transit:'; // Parked actors retain data/health/genes but have no active simulation area or rig.
  let deps=null,identity=null,day=1,mire=false,forcedReset=false; // Forced same-cycle regeneration discards the obsolete roster.
  const offLastStep=new Map(); // Last simulated time by zone, discarded while occupied or sheltered.
  const offSimTime=new Map(); // Monotonic per-region time for route retry deadlines.
  const MAX_PENDING_ELAPSED=240; // At most four represented hours of illustrative extra activity per unoccupied region; long skips do not replay invisible history.
  const offDebt=new Map(); // Explicitly skipped represented minutes awaiting bounded coarse processing.
  let offAccum=0,offTime=0,offCursor=0,catchupCursor=0,catchupAccum=0; // One bounded unoccupied zone pass per simulation second, independent of rendering.
  const records=new Map(); // Only six herd identities, no per-frame or per-chunk global scans.
  function route(def){return mire&&def.kind==='uumkaoii-wild'?[C,N,E,N]:def.route;}
  function scheduledZone(def,ordinal=day){
    const path=route(def),n=Math.floor((Math.max(1,ordinal)-1)/CYCLE_DAYS)+def.phase;
    return path[((n%path.length)+path.length)%path.length];
  }
  function key(def){return 'migrating-herd:'+def.id;}
  function configurePools(){
    for(const zone of [N,W,C,E]){
      const z=deps.EXTERIOR_ZONES[zone];if(!z)continue;
      // Remove the old den residents, not unrelated den/forager species.
      for(const field of ['herbivoreSpecies','denSpecies','packSpecies'])if(Array.isArray(z[field]))z[field]=z[field].filter(k=>k!=='puktuk'&&k!=='uumkaoii-wild');
      z.roamingHerdSpecies=[...new Set(DEFINITIONS.filter(d=>route(d).includes(zone)).map(d=>d.kind))];
      z.roamingHerdCount=DEFINITIONS.filter(d=>scheduledZone(d)===zone).length;
    }
  }
  function init(d){deps=d;identity=null;forcedReset=false;records.clear();day=1;offAccum=0;offTime=0;offCursor=0;catchupCursor=0;catchupAccum=0;offLastStep.clear();offSimTime.clear();offDebt.clear();window.HerdOffAreaSimulation?.reset();try{mire=localStorage.getItem('hobunjiHerdMire')==='true';}catch(_){mire=false;}configurePools();}

  // Only logical data enters the world save: never a rig, scene, attack target, or circular runtime state.
  const MEMBER_NUMBERS=['x','y','homeX','homeY','herdHomeX','herdHomeY','herdSleepX','herdSleepY','herdSleepOffsetX','herdSleepOffsetY','health','stamina','wildlifeTier','carriedBabyCount','facing','nextDrinkHour','_drinkT']; // Allowlisted fields for each herd animal.
  function copy(value){return value==null?null:JSON.parse(JSON.stringify(value));}
  function point(value){return Number.isFinite(value?.x)&&Number.isFinite(value?.y)?{x:value.x,y:value.y}:null;}
  function snapshotMember(c){
    const out={id:c.id,creatureKey:c.creatureKey,isHerdMother:c.isHerdMother===true,genotype:copy(c.genotype),masteries:copy(c._animalMasteries),masteryRank:Number(c._animalMasteryRank)||0,
      grazingTile:point(c.grazingTile),waterTile:point(c.waterTile),grazingPatchId:typeof c.grazingPatchId==='string'||Number.isFinite(c.grazingPatchId)?c.grazingPatchId:null};
    for(const field of MEMBER_NUMBERS)if(Number.isFinite(c[field]))out[field]=c[field];
    return out;
  }
  function validMember(row,def){
    if(!row||typeof row.id!=='string'||!row.id||row.id.length>180||!(row.health>0)||!Number.isFinite(row.health)||!Number.isFinite(row.x)||!Number.isFinite(row.y))return false;
    const motherKind=def.kind==='uumkaoii-wild'?'uumkaoii-wild-den-mother':def.kind==='puktuk'?'puktuk':def.kind+'-herd-mother';
    return row.creatureKey===(row.isHerdMother===true?motherKind:def.kind);
  }
  function collectLive(){
    const byKey=new Map(); // One authoritative roster scan per population pass or canonical save.
    for(const c of deps.hostileObjects)if(c.herdKey&&records.has(c.herdKey)&&c.health>0&&!c._deathTransitionStarted&&!c.veteran){
      let list=byKey.get(c.herdKey);if(!list)byKey.set(c.herdKey,list=[]);list.push(c);
    }
    return byKey;
  }
  function restoreLedger(worldKey){
    const separator=worldKey.lastIndexOf('|'),worldId=worldKey.slice(0,separator),cycle=Number(worldKey.slice(separator+1));
    if(separator<1||worldId==='session')return;
    const saved=window.WorldMetaStore?.loadHerdMigration?.(worldId); // One read per world/cycle, never per population pass.
    if(saved?.version!==1||saved.cycle!==cycle||!Array.isArray(saved.records))return;
    const usedIds=new Set(); // Reject corrupt duplicates across all herds.
    for(const row of saved.records){
      const g=records.get(row?.key);if(!g||g.loaded||!Array.isArray(row.members))continue;
      g.loaded=true;
      if(route(g.def).includes(row.zone)||g.def.kind==='uumkaoii-wild'&&row.zone===E)g.zone=row.zone;
      const valid=row.members.slice(0,32).filter(member=>{
        if(!validMember(member,g.def)||usedIds.has(member.id))return false;usedIds.add(member.id);return true;
      });
      g.savedMembers=valid.length?valid:null;
      g.born=valid.length>0;
      g.initial=g.born?Math.max(valid.length,Math.min(32,Math.floor(Number(row.initial)||0))):0;
      g.lastSpawnDay=Number.isInteger(row.lastSpawnDay)&&row.lastSpawnDay>=1?row.lastSpawnDay:null;
      if(row.born&&!g.born)g.lastSpawnDay=day;
      g.parked=g.born&&row.parked===true;
      g.populationDay=Number.isSafeInteger(row.populationDay)&&row.populationDay>=1?row.populationDay:null;
      g.broodDays=Math.max(0,Math.min(3,Math.floor(Number(row.broodDays)||0)));
      g.recruitPending=g.born&&row.recruitPending===true;
      g.recruitSerial=Number.isSafeInteger(row.recruitSerial)&&row.recruitSerial>=0?row.recruitSerial:0;
    }
    for(const zone of [N,W,C,E]){
      const seconds=Number(saved.pendingElapsed?.[zone]);
      if(Number.isFinite(seconds)&&seconds>0)offDebt.set(zone,Math.min(seconds,MAX_PENDING_ELAPSED)); // Validate old or corrupt world saves.
    }
    window.__farmLog?.('[herd migration] restored world ledger for '+worldKey,'wildlife');
  }
  function captureWorld(world,cycle){
    if(!deps||forcedReset||!records.size||!world?.id||identity!==String(world.id)+'|'+String(cycle)||
        window.CalendarSystem?.isInitialized?.()===false||window.CalendarSystem?.getClockAuthority?.()==='guest')return false; // Never overwrite another world or a guest clock's roster.
    const live=collectLive(),entries=[];
    for(const g of records.values()){
      const members=g.savedMembers?.length?g.savedMembers:(live.get(g.key)||[]).map(snapshotMember);
      const born=members.length>0,wiped=g.born&&!born;
      entries.push({key:g.key,zone:g.zone,born,parked:born&&!!g.parked,initial:born?Math.max(g.initial,members.length):0,lastSpawnDay:wiped?day:g.lastSpawnDay,members,populationDay:g.populationDay??null,broodDays:born?(g.broodDays||0):0,recruitPending:born&&!!g.recruitPending,recruitSerial:g.recruitSerial||0});
    }
    world.herdMigration={version:1,cycle:Number(cycle),records:entries,pendingElapsed:Object.fromEntries(offDebt)}; // Same canonical save transaction as other world state; no new localStorage writes.
    return true;
  }
  function sync(worldKey,ordinal){
    if(!deps)return false;
    if(identity!==worldKey||forcedReset){
      if(deps.canRekeyHerds?.()===false)return false;
      // Regenerated worlds must not inherit parked logical animals from a previous Tothal cycle.
      for(const c of deps.hostileObjects)if(c.herdKey?.startsWith('migrating-herd:')){deps.despawnCreature?.(c);deps.hostileObjects.delete(c);}
      records.clear();identity=worldKey;day=Math.max(1,Number(ordinal)||1);offCursor=0;catchupCursor=0;catchupAccum=0;offLastStep.clear();offSimTime.clear();offDebt.clear();window.HerdOffAreaSimulation?.reset();
      for(const def of DEFINITIONS)records.set(key(def),{key:key(def),def,zone:scheduledZone(def),born:false,lastSpawnDay:null,initial:0,members:[],savedMembers:null});
      if(!forcedReset)restoreLedger(worldKey);
      forcedReset=false;
    }else {const next=Math.max(day,Number(ordinal)||day);if(next===day)return true;day=next;}
    for(const g of records.values()){g.desired=scheduledZone(g.def);if(g.parked||!g.born)g.zone=g.desired;} // Parked or unborn herds follow the current route without requiring an empty source tick.
    configurePools();
    return true;
  }
  function invalidateGeneration(){forcedReset=true;}
  function setMire(value){mire=!!value;try{localStorage.setItem('hobunjiHerdMire',String(mire));}catch(_){}if(deps)configurePools();for(const g of records.values()){g.desired=scheduledZone(g.def);if(g.parked||!g.born)g.zone=g.desired;}return mire;}
  function occupied(zone){
    const players=window.ActorRegistry?.playersInArea?.(zone);
    return zone===deps.getCurrentArea()||!!(players&&(players.size||players.length));
  }
  function busy(c){
    return c.prone||c.knockbackT>0||c._denHidden||c._downed||c._cliffClimb||c._knockbackLedgeFall||c._animalSleeping||
      c.state==='chase'||c.state==='patrol-chase'||c.state==='herd-panic'||c.state==='fleeing-low-health'||
      window.SharedHerdCombat?.controlled(c)||window.Combat?.animalAttacks?.isBusy?.(c)||window.Combat?.telegraph?.isBusy?.(c)||
      window.BattleTactics?.hookOwnsMovement?.(c)||window.BattleTactics?.trapOwnsMovement?.(c,c.areaId);
  }
  function cleanTravel(c){
    c._herdMigrationGoal=null;c._travelPath=null;c._travelPathTarget=null;c._travelPathFailure=null;c._travelStuckT=0;c._travelWaypointStuckT=0;c.wanderTarget=null;
  }
  function park(g){
    for(const c of g.members){
      window.Combat?.animalAttacks?.cancel?.(c);window.Combat?.telegraph?.cancel?.(c);window.WildlifeFoodWeb?.cancelForage?.(c); // No committed source-area strike or forage pose may survive the transfer.
      deps.releaseCreatureVisuals?.(c);cleanTravel(c);
      c.areaId=PARK_PREFIX+g.key;c.scene=null;c.areaGrid=null;c.vx=0;c.vy=0;c.state='idle';
      c.targetPlayer=null;c.targetCreature=null;c._sharedHerd=null;
      c._animalSleeping=false;c.scaleY=1;
    }
    g.zone=g.desired;g.parked=true;g.departure=null;
    window.__farmLog?.('[herd migration] '+g.key+' in transit to '+g.zone+' ('+g.members.length+' adults)','wildlife');
  }
  function gate(zone){
    const z=deps.EXTERIOR_ZONES[zone],l=deps.zoneLayouts.get(zone);
    const point=l?.toTownExit;
    return {x:((Number.isFinite(point?.col)?point.col:z.entryCol)+.5)*deps.TILE,y:((Number.isFinite(point?.row)?point.row:z.entryRow)+.5)*deps.TILE};
  }
  function arrive(g,resolve,offline=false){
    const zone=g.zone,info=deps.zoneScenes?.get(zone);if(!offline&&(!info?.grid||!info.scene))return false;
    const base=gate(zone),tile=deps.TILE,positions=[];
    for(let i=0;i<g.members.length;i++){
      const angle=i*2.399963,r=tile*(.4+(i%4)*.3),p=resolve(base.x+Math.cos(angle)*r,base.y+Math.sin(angle)*r);
      if(!p)return false;positions.push(p); // Atomic placement: keep all members parked if one lacks legal ground.
    }
    for(let i=0;i<g.members.length;i++){
      const c=g.members[i],p=positions[i];c.areaId=zone;c.scene=info?.scene||null;c.areaGrid=info?.grid||null;c.areaCols=info?.cols||deps.zoneLayouts.get(zone)?.cols;c.areaRows=info?.rows||deps.zoneLayouts.get(zone)?.rows;
      c.x=p.x;c.y=p.y;c.homeX=p.x;c.homeY=p.y;c.herdHomeX=p.x;c.herdHomeY=p.y;c.herdSleepX=p.x;c.herdSleepY=p.y;
      c.grazingTile=null;c.grazingPatchId=null;c.waterTile=null;c.nextDrinkHour=null;c.state='idle';c._wildlifeVisualLodJustWoke=true;
      c._fleeCooldownUntil=0;c._voorgRearKickSpent=false;c._herdThreat=null;c._sharedHerd=null;cleanTravel(c);
    }
    g.parked=false;window.__farmLog?.('[herd migration] '+g.key+' arrived in '+zone,'wildlife');return true;
  }
  function restorePending(g,resolve,make,offline=false){
    if(typeof make!=='function'||!g.savedMembers?.length)return false;
    const zone=g.zone,info=deps.zoneScenes?.get(zone);if(!offline&&(!info?.grid||!info.scene))return false;
    const tile=deps.TILE,base=gate(zone),positions=[];
    for(let n=0;n<g.savedMembers.length;n++){
      const row=g.savedMembers[n],angle=n*2.399963,r=tile*(.4+(n%4)*.3);
      const atGate=()=>resolve(base.x+Math.cos(angle)*r,base.y+Math.sin(angle)*r);
      const p=g.parked?atGate():resolve(row.x,row.y)||atGate();
      if(!p)return false;positions.push(p);
    }
    const created=[]; // Atomic reconstruction: no partially materialized herd if terrain or definitions are unavailable.
    try{
      for(let n=0;n<g.savedMembers.length;n++){
        const row=g.savedMembers[n],p=positions[n],relocated=g.parked||Math.hypot(row.x-p.x,row.y-p.y)>tile;
        const data=relocated?{...row,homeX:p.x,homeY:p.y,herdHomeX:p.x,herdHomeY:p.y,herdSleepX:p.x,herdSleepY:p.y,grazingTile:null,grazingPatchId:null,waterTile:null}:row;
        const c=make(zone,g.key,g.def.kind,data,p,offline);if(!c)throw Error('creature definition unavailable');
        c._herdInitialSize=g.initial;created.push(c);
      }
    }catch(error){
      for(const c of created)deps.despawnCreature?.(c);
      window.__farmLog?.('[herd migration] restore deferred: '+error.message,'wildlife');return false;
    }
    for(const c of created)deps.hostileObjects.add(c);
    g.members=created;g.savedMembers=null;g.parked=false;
    window.__farmLog?.('[herd migration] restored '+g.key+' ('+created.length+' adults) in '+zone,'wildlife');return true;
  }
  function tick(zone,spawn,resolve,shelterOnly=false,restore){
    if(!deps||!records.size)return;
    const byKey=collectLive();
    const spawnSuppressed=shelterOnly||window.HarlyaoNightMarch?.suppressesExterior?.(zone); // No new or restored exterior herds during shelter-only population.
    for(const g of records.values()){
      g.members=byKey.get(g.key)||[];
      if(g.savedMembers?.length){
        if(deps.herdOffAreaEnabled&&!occupied(g.zone))continue; // Unoccupied source follows the same coarse migration path instead of jumping to the next zone.
        if(spawnSuppressed||window.HarlyaoNightMarch?.suppressesExterior?.(g.zone))continue;
        if(g.zone!==g.desired&&(g.parked||!occupied(g.zone))){g.zone=g.desired;g.parked=true;}
        if(g.zone===zone)restorePending(g,resolve,restore);
        continue;
      }
      if(g.born&&!g.members.length){g.born=false;g.lastSpawnDay=day;g.initial=0;g.parked=false;g.departure=null;g.broodDays=0;g.recruitPending=false;}
      if(g.zone===zone&&occupied(zone))for(const c of g.members)window.HerdOffAreaSimulation?.leave(c); // Resume observed AI from the same positions and identities.
      if(!g.born){g.zone=g.desired;continue;}
      if(shelterOnly||window.HarlyaoNightMarch?.suppressesExterior?.(g.zone)||g.members.some(c=>c._denHidden))continue;
      if(g.parked){g.zone=g.desired;if(g.zone===zone)arrive(g,resolve);continue;}
      if(g.zone===g.desired){for(const c of g.members)if(c._herdMigrationGoal){cleanTravel(c);if(c.state==='herd-migrating')c.state='idle';}g.departure=null;continue;}
      if(!occupied(g.zone)){if(deps.herdOffAreaEnabled)continue;if(!g.members.some(c=>c._denHidden||c._downed||c.prone||c.knockbackT>0||window.BattleTactics?.hookOwnsMovement?.(c)||window.BattleTactics?.trapOwnsMovement?.(c,c.areaId)))park(g);continue;} // An unloaded chase cannot freeze migration indefinitely; no player is observing this handoff.
      if(g.zone!==zone)continue; // A remote area has its own scoped population call.
      if(g.members.some(busy))continue;
      if(!g.departure){const p=gate(zone);g.departure=resolve(p.x,p.y);if(!g.departure)continue;}
      for(const c of g.members){if(!c._herdMigrationGoal)window.WildlifeFoodWeb?.cancelForage?.(c);c._herdMigrationGoal=g.departure;c._animalSleeping=false;c.scaleY=1;}
      if(g.members.every(c=>Math.hypot(c.x-g.departure.x,c.y-g.departure.y)<=deps.TILE*1.5))park(g);
    }
    if(spawnSuppressed)return;
    const here=[...records.values()].filter(g=>g.zone===zone&&!g.parked);
    for(let i=0;i<here.length;i++){
      const g=here[i];if(g.born||g.lastSpawnDay===day)continue;
      const count=spawn(zone,i,g.key,g.def.kind,here.length,true);
      if(count>0){g.born=true;g.lastSpawnDay=day;g.members=[...deps.hostileObjects].filter(c=>c.herdKey===g.key&&c.health>0&&!c.veteran);g.initial=g.members.length;for(const c of g.members)c._herdInitialSize=g.initial;}
    }
  }
  function advancePopulation(rawDay,food,isOccupied,isSheltered){
    if(!deps?.herdOffAreaEnabled||!Number.isSafeInteger(rawDay)||window.CalendarSystem?.getClockAuthority?.()==='guest')return;
    const live=collectLive(); // One roster census for all six identities at the morning edge.
    for(const g of records.values()){
      if(g.populationDay===rawDay||g.populationDay>rawDay)continue;
      g.populationDay=rawDay;
      if(!g.born||g.parked||isOccupied(g.zone)||isSheltered(g.zone)||!(food(g.zone)>=35))continue;
      const members=g.savedMembers||live.get(g.key)||[],mother=members.find(c=>c.isHerdMother&&c.health>0);
      if(!mother||g.recruitPending||(!g.savedMembers&&window.HerdOffAreaSimulation?.frozen(mother)))continue;
      g.broodDays=(g.broodDays||0)+1; // A representative three-day brood age, no animation or ticking individual babies.
      if(g.broodDays<3)continue;
      g.broodDays=0;
      const carried=Math.max(0,Math.min(4,Math.floor(Number(mother.carriedBabyCount)||0)));
      if(carried>0&&members.length<g.initial){g.recruitPending=true;continue;}
      if(carried<4){ // The same existing recoverable clutch/baby counter, capped at the authored maximum.
        mother.carriedBabyCount=carried+1;
        if(!g.savedMembers)deps.releaseCreatureVisuals?.(mother); // Next real promotion rebuilds the native saddle-baby presentation.
      }
    }
  }
  function rebasePopulationDay(rawDay){for(const g of records.values())g.populationDay=rawDay;}
  function materializeRecruit(g,resolve,restore) {
    if(!g.recruitPending||g.parked||g.members.length>=g.initial||deps.isRegionOccupied?.(g.zone)||typeof restore!=='function')return false;
    const mother=g.members.find(c=>c.isHerdMother&&c.health>0&&c.carriedBabyCount>0);
    if(!mother){g.recruitPending=false;return false;}
    if(simFrozen(mother))return false; // Temporary combat, sleep or other actions must not consume the pending youngster.
    const pos=resolve(mother.x+deps.TILE*.6,mother.y);
    if(!pos)return false; // Until there is legal ground, the youngster remains in the existing clutch.
    const serial=(g.recruitSerial||0)+1;
    const row={...snapshotMember(mother),id:g.key+':recruit:'+serial,creatureKey:g.def.kind,isHerdMother:false,
      x:pos.x,y:pos.y,health:Number.MAX_SAFE_INTEGER,stamina:Number.MAX_SAFE_INTEGER,carriedBabyCount:0,masteryRank:null,masteries:null};
    let c; // Native data-only factory may temporarily fail; keep the clutch until it succeeds.
    try{c=restore(g.zone,g.key,g.def.kind,row,pos,true);}catch(err){window.__farmLog?.('[herd migration] recruit restore failed: '+String(err),'wildlife');return false;}
    if(!c)return false;
    c._herdInitialSize=g.initial;deps.hostileObjects.add(c);g.members.push(c);
    deps.releaseCreatureVisuals?.(mother);mother.carriedBabyCount--;g.recruitPending=false;g.recruitSerial=serial;
    window.__farmLog?.('[herd migration] juvenile matured in '+g.key,'wildlife');
    return true;
  }
  function simFrozen(c){return window.HerdOffAreaSimulation?.frozen(c)||window.SharedHerdCombat?.controlled(c)||busy(c);}
  function queueElapsed(record){
    if(record?.kind==='restore'){offDebt.clear();return;}
    if(!deps?.herdOffAreaEnabled||record?.kind!=='advance'||record.source==='natural'||!Number.isFinite(record.actualMinutes)||!(record.actualMinutes>0)||window.CalendarSystem?.getClockAuthority?.()==='guest')return;
    // Queue only unoccupied regions. Each represented minute corresponds to one normal simulation second.
    for(const zone of [N,W,C,E])if(!occupied(zone)&&deps.zoneLayouts.has(zone))
      offDebt.set(zone,Math.min(MAX_PENDING_ELAPSED,(offDebt.get(zone)||0)+record.actualMinutes));
  }
  function tickUnloaded(dt,worldKey,ordinal,spawn,restore){
    if(!deps?.herdOffAreaEnabled||!window.HerdOffAreaSimulation||!(dt>0))return;
    offAccum+=Math.min(dt,1);offTime+=Math.min(dt,1);
    const regular=offAccum>=1; // Keep the normal cadence even while draining explicit-skip debt.
    if(regular)offAccum-=1;
    else {
      if(!offDebt.size){catchupAccum=0;return;}
      catchupAccum+=Math.min(dt,1);
      if(catchupAccum<.1)return; // At most ten additional bounded passes per real second.
      catchupAccum=0;
    }
    const started=typeof performance!=='undefined'?performance.now():Date.now(); // Includes terrain preparation, spawning and movement.
    const perf=window.PerfProfiler?.begin('unobserved herd simulation');
    try{advanceUnloaded(worldKey,ordinal,spawn,restore,regular);}
    finally{
      window.HerdOffAreaSimulation?.recordPass?.((typeof performance!=='undefined'?performance.now():Date.now())-started);
      window.PerfProfiler?.end(perf);
    }
  }
  function advanceUnloaded(worldKey,ordinal,spawn,restore,regular){
    if(typeof worldKey==='function'){const clock=worldKey();worldKey=clock.key;ordinal=clock.day;} // Inspect the clock only at the coarse cadence.
    if(!sync(worldKey,ordinal)||identity!==worldKey)return; // Regeneration cannot simulate a roster from the previous seed.
    const sim=window.HerdOffAreaSimulation;
    const workZones=new Set(); // No navigation grid or scheduler slot for empty zones, notably the disabled Mire.
    for(const g of records.values())if(g.born||g.savedMembers?.length||g.lastSpawnDay!==day)workZones.add(g.zone);
    const zones=[N,W,C,E].filter(z=>workZones.has(z)&&!occupied(z)&&deps.zoneLayouts.has(z)&&
      !window.HarlyaoNightMarch?.suppressesExterior?.(z)&&!window.TothalBlizzard?.isShelteringFor?.(z));
    for(const z of offLastStep.keys())if(!zones.includes(z))offLastStep.delete(z);
    // Never replay invisible combat in an occupied region or retain debt for a suppressed/empty area.
    for(const z of offDebt.keys())if(!zones.includes(z))offDebt.delete(z);
    const eligible=regular?zones:zones.filter(z=>offDebt.get(z)>0);
    if(!eligible.length)return;
    const zone=eligible[(regular?offCursor++:catchupCursor++)%eligible.length],layout=deps.zoneLayouts.get(zone),nav=sim.terrain(layout,deps.TileType||{},()=>deps.getHerdTerrainEdits?.(zone)||[]);
    const normal=regular?Math.min(4,Math.max(0,offTime-(offLastStep.get(zone)??offTime-1))):0;
    if(regular)offLastStep.set(zone,offTime);
    const debt=Math.min(4-normal,offDebt.get(zone)||0),elapsed=normal+debt; // One pass, one shared pathfinding budget.
    if(debt>0){const left=offDebt.get(zone)-debt;if(left>1e-6)offDebt.set(zone,left);else offDebt.delete(zone);}
    if(!(elapsed>0))return;
    if(!nav)return;
    const simTime=(offSimTime.get(zone)||0)+elapsed; // Retry deadlines progress with simulated, not rendering, time.
    offSimTime.set(zone,simTime);
    const resolve=(x,y)=>sim.resolve(nav,deps.TILE,x,y),byKey=collectLive();
    const here=[...records.values()].filter(g=>g.zone===zone);
    let seeded=false; // Limit population/restore bursts to one herd per coarse pass.
    for(let i=0;i<here.length;i++){
      const g=here[i];g.members=byKey.get(g.key)||[];
      if(g.savedMembers?.length){if(!seeded&&restorePending(g,resolve,restore,true))seeded=true;continue;}
      if(g.born&&!g.members.length){g.born=false;g.lastSpawnDay=day;g.initial=0;g.parked=false;g.departure=null;g.broodDays=0;g.recruitPending=false;}
      if(!g.born){
        g.zone=g.desired;if(g.zone!==zone||g.lastSpawnDay===day||seeded)continue;
        const count=spawn(zone,i,g.key,g.def.kind,here.length,true,resolve);
        if(count>0){g.born=true;g.lastSpawnDay=day;g.members=[...deps.hostileObjects].filter(c=>c.herdKey===g.key&&c.health>0&&!c.veteran);g.initial=g.members.length;for(const c of g.members)c._herdInitialSize=g.initial;seeded=true;}
        continue;
      }
      if(g.parked){if(!seeded&&arrive(g,resolve,true))seeded=true;continue;}
      if(g.recruitPending&&g.members.length>=g.initial)g.recruitPending=false;
      if(!seeded&&g.zone===g.desired&&materializeRecruit(g,resolve,restore))seeded=true;
      if(g.zone===g.desired){if(g.departure){g.departure=null;for(const c of g.members)cleanTravel(c);}continue;}
      if(g.members.some(c=>sim.frozen(c)||window.SharedHerdCombat?.controlled(c)))continue;
      if(!g.departure){const p=gate(zone);g.departure=resolve(p.x,p.y);}
      if(g.departure)for(const c of g.members)c._herdMigrationGoal=g.departure;
    }
    const actors=here.filter(g=>g.zone===zone&&g.born&&!g.parked&&!g.savedMembers?.length).flatMap(g=>g.members); // No legacy dens, veterans, bandits, players, or other zones.
    for(const c of actors)if(!c._herdOffAreaActive&&!sim.frozen(c))deps.releaseCreatureVisuals?.(c); // Retire the rig once, even in a cached scene.
    sim.step(zone,actors,nav,deps.TILE,elapsed,identity,simTime,c=>{
      deps.hostileObjects.delete(c);deps.despawnCreature?.(c); // Unobserved deaths consume the actual roster, never award loot/XP.
      window.__farmLog?.('[herd migration] unobserved loss '+c.id+' in '+zone,'wildlife');
    },{night:deps.isNightTime?.()===true,hour:deps.getWildlifeClockHour?.(),drinkInterval:deps.WILDLIFE_DRINK_INTERVAL_HOURS,drinkDuration:deps.WILDLIFE_DRINK_DURATION_S});
    for(const g of here){
      if(g.zone!==zone||!g.born||g.parked||g.savedMembers?.length)continue;
      g.members=g.members.filter(c=>c.health>0&&deps.hostileObjects.has(c));
      if(!g.members.length){g.born=false;g.lastSpawnDay=day;g.initial=0;g.departure=null;g.broodDays=0;g.recruitPending=false;continue;}
      if(g.zone!==g.desired&&g.departure&&g.members.every(c=>!sim.frozen(c)&&!window.SharedHerdCombat?.controlled(c)&&Math.hypot(c.x-g.departure.x,c.y-g.departure.y)<=deps.TILE*1.5))park(g);
    }
  }
  function census(zone){
    const here=[...records.values()].filter(g=>g.zone===zone);
    return {zoneId:zone,pendingElapsedSeconds:offDebt.get(zone)||0,maxPendingElapsedSeconds:MAX_PENDING_ELAPSED,configuredHerds:here.length,species:[...new Set(here.map(g=>g.def.kind))],herds:here.map(g=>({
      herdKey:g.key,species:g.def.kind,adults:(g.savedMembers||g.members).filter(c=>c.health>0).length,
      mothers:(g.savedMembers||g.members).filter(c=>c.health>0&&c.isHerdMother).length,
      carriedBabies:(g.savedMembers||g.members).reduce((n,c)=>n+(c.health>0?Number(c.carriedBabyCount)||0:0),0),
      sleeping:g.members.filter(c=>c.health>0&&c._animalSleeping).length,wildlifeTier:(g.savedMembers||g.members)[0]?.wildlifeTier,
      broodDays:g.broodDays||0,recruitPending:!!g.recruitPending,
      migration:g.parked?'in transit':g.savedMembers?.length?'saved / unloaded':g.zone!==g.desired?'to '+g.desired:g.members.some(c=>c._herdOffAreaActive)?'unobserved simulation':'grazing',desired:g.desired
    }))};
  }
  window.HerdMigration=Object.freeze({pendingElapsed:()=>Object.fromEntries(offDebt),invalidateGeneration,init,sync,tick,tickUnloaded,queueElapsed,advancePopulation,rebasePopulationDay,census,captureWorld,setMire,getMire:()=>mire,scheduledZone,definitions:DEFINITIONS,snapshot:()=>[...records.values()].map(g=>({key:g.key,zone:g.zone,desired:g.desired,born:g.born,parked:!!g.parked,living:(g.savedMembers||g.members).length,saved:!!g.savedMembers?.length}))});
})();
