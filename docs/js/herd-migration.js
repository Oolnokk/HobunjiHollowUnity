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
  let deps=null,identity=null,day=1,mire=false;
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
  function init(d){deps=d;identity=null;records.clear();day=1;try{mire=localStorage.getItem('hobunjiHerdMire')==='true';}catch(_){mire=false;}configurePools();}
  function sync(worldKey,ordinal){
    if(!deps)return;
    if(identity!==worldKey){
      // Regenerated worlds must not inherit parked logical animals from a previous Tothal cycle.
      for(const c of deps.hostileObjects)if(c.herdKey?.startsWith('migrating-herd:')){deps.despawnCreature?.(c);deps.hostileObjects.delete(c);}
      records.clear();identity=worldKey;day=Math.max(1,Number(ordinal)||1);
      for(const def of DEFINITIONS)records.set(key(def),{key:key(def),def,zone:scheduledZone(def),born:false,lastSpawnDay:null,initial:0,members:[]});
    }else {const next=Math.max(day,Number(ordinal)||day);if(next===day)return;day=next;}
    for(const g of records.values())g.desired=scheduledZone(g.def);
    configurePools();
  }
  function setMire(value){mire=!!value;try{localStorage.setItem('hobunjiHerdMire',String(mire));}catch(_){}if(deps)configurePools();for(const g of records.values())g.desired=scheduledZone(g.def);return mire;}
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
  function arrive(g,resolve){
    const zone=g.zone,info=deps.zoneScenes?.get(zone);if(!info?.grid||!info.scene)return false;
    const base=gate(zone),tile=deps.TILE,positions=[];
    for(let i=0;i<g.members.length;i++){
      const angle=i*2.399963,r=tile*(.4+(i%4)*.3),p=resolve(base.x+Math.cos(angle)*r,base.y+Math.sin(angle)*r);
      if(!p)return false;positions.push(p); // Atomic placement: keep all members parked if one lacks legal ground.
    }
    for(let i=0;i<g.members.length;i++){
      const c=g.members[i],p=positions[i];c.areaId=zone;c.scene=info.scene;c.areaGrid=info.grid;c.areaCols=info.cols;c.areaRows=info.rows;
      c.x=p.x;c.y=p.y;c.homeX=p.x;c.homeY=p.y;c.herdHomeX=p.x;c.herdHomeY=p.y;c.herdSleepX=p.x;c.herdSleepY=p.y;
      c.grazingTile=null;c.grazingPatchId=null;c.waterTile=null;c.nextDrinkHour=null;c.state='idle';c._wildlifeVisualLodJustWoke=true;
      c._fleeCooldownUntil=0;c._voorgRearKickSpent=false;c._herdThreat=null;c._sharedHerd=null;cleanTravel(c);
    }
    g.parked=false;window.__farmLog?.('[herd migration] '+g.key+' arrived in '+zone,'wildlife');return true;
  }
  function tick(zone,spawn,resolve,shelterOnly=false){
    if(!deps||!records.size)return;
    const byKey=new Map(); // Scan the live roster once per existing two-second population tick.
    for(const c of deps.hostileObjects)if(c.herdKey&&records.has(c.herdKey)&&c.health>0&&!c._deathTransitionStarted&&!c.veteran){
      let list=byKey.get(c.herdKey);if(!list)byKey.set(c.herdKey,list=[]);list.push(c);
    }
    for(const g of records.values()){
      g.members=byKey.get(g.key)||[];
      if(g.born&&!g.members.length){g.born=false;g.lastSpawnDay=day;g.initial=0;g.parked=false;g.departure=null;}
      if(!g.born){g.zone=g.desired;continue;}
      if(shelterOnly||window.HarlyaoNightMarch?.suppressesExterior?.(g.zone)||g.members.some(c=>c._denHidden))continue;
      if(g.parked){g.zone=g.desired;if(g.zone===zone)arrive(g,resolve);continue;}
      if(g.zone===g.desired){for(const c of g.members)if(c._herdMigrationGoal){cleanTravel(c);if(c.state==='herd-migrating')c.state='idle';}g.departure=null;continue;}
      if(!occupied(g.zone)){if(!g.members.some(c=>c._denHidden||c._downed||c.prone||c.knockbackT>0||window.BattleTactics?.hookOwnsMovement?.(c)||window.BattleTactics?.trapOwnsMovement?.(c,c.areaId)))park(g);continue;} // An unloaded chase cannot freeze migration indefinitely; no player is observing this handoff.
      if(g.zone!==zone)continue; // A remote area has its own scoped population call.
      if(g.members.some(busy))continue;
      if(!g.departure){const p=gate(zone);g.departure=resolve(p.x,p.y);if(!g.departure)continue;}
      for(const c of g.members){if(!c._herdMigrationGoal)window.WildlifeFoodWeb?.cancelForage?.(c);c._herdMigrationGoal=g.departure;c._animalSleeping=false;c.scaleY=1;}
      if(g.members.every(c=>Math.hypot(c.x-g.departure.x,c.y-g.departure.y)<=deps.TILE*1.5))park(g);
    }
    const here=[...records.values()].filter(g=>g.zone===zone&&!g.parked);
    for(let i=0;i<here.length;i++){
      const g=here[i];if(g.born||g.lastSpawnDay===day)continue;
      const count=spawn(zone,i,g.key,g.def.kind,here.length,true);
      if(count>0){g.born=true;g.lastSpawnDay=day;g.members=[...deps.hostileObjects].filter(c=>c.herdKey===g.key&&c.health>0&&!c.veteran);g.initial=g.members.length;for(const c of g.members)c._herdInitialSize=g.initial;}
    }
  }
  function census(zone){
    const here=[...records.values()].filter(g=>g.zone===zone);
    return {zoneId:zone,configuredHerds:here.length,species:[...new Set(here.map(g=>g.def.kind))],herds:here.map(g=>({
      herdKey:g.key,species:g.def.kind,adults:g.members.filter(c=>c.health>0).length,
      mothers:g.members.filter(c=>c.health>0&&c.isHerdMother).length,
      carriedBabies:g.members.reduce((n,c)=>n+(c.health>0?Number(c.carriedBabyCount)||0:0),0),
      sleeping:g.members.filter(c=>c.health>0&&c._animalSleeping).length,wildlifeTier:g.members[0]?.wildlifeTier,
      migration:g.parked?'in transit':g.zone!==g.desired?'to '+g.desired:'grazing',desired:g.desired
    }))};
  }
  window.HerdMigration=Object.freeze({init,sync,tick,census,setMire,getMire:()=>mire,scheduledZone,definitions:DEFINITIONS,snapshot:()=>[...records.values()].map(g=>({key:g.key,zone:g.zone,desired:g.desired,born:g.born,parked:!!g.parked,living:g.members.length}))});
})();
