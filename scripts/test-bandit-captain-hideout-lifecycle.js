'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
async function main(){
 const zone='map_test_zone', map='map_i_den_test';
 let area=zone, clock=100, nextId=0, fail=false, builds=0;
 let civilDay=10; // Control the midnight boundary without advancing the rendering clock.
 const hostileObjects=new Set(), inventory={gold:0}, quests={};
 const rapport=new Map();let saves=0; // Record exact social gains and save scheduling.
 const cfg={speciesWeights:{'mao-ao':1},gangComposition:{gruntsMin:4,gruntsMax:4,lieutenantsMin:1,lieutenantsMax:1,captains:1},campLifecycle:{tentEscapeReserveFraction:.5,tentEscapeBurningFraction:.35}};
 const profile={mapId:map,zoneId:zone,denId:'den1',signature:'test-hideout',contents:'ore_mine',inhabitant:'bandit_hideout',schema:4};
 const layouts=new Map([[zone,{dens:[{id:'den1',x:7,y:8,caveSite:profile}]}]]);
 const window={__hobunjiPlayerProfile:{worldId:'test'},performance:{now:()=>clock},
   CalendarSystem:{civilDayForRawDay:()=>civilDay},
   BanditCombat:{loadGangConfig:async()=>cfg,loadCampLocaleDefs:async()=>[],makeEntity:async(config,rank,tier,x,y,opts)=>{
     builds++; if(fail){fail=false;return null;}
     if(opts.prepareCampSpawn){
       const placement=await opts.prepareCampSpawn({canvasBytes:800000});
       if(!placement)return null;
       x=placement.x;y=placement.y;opts={...opts,extra:{...opts.extra,...placement.extra}};
     }
     return {id:'b'+(++nextId),health:100,maxHealth:100,x,y,areaId:opts.zoneId,name:opts.nameOverride||rank,
       banditRank:rank,rosterRecord:{appearance:{speciesId:'mao-ao',gender:config._enemyLoadoutGender||'male'}},...opts.extra};
   }},
   ResourceSystem:{addAffliction(actor,id,amount){actor.burning=amount;return amount;}},
   PlayerDowned:{isTeamKill:()=>true,recordDamageContribution(actor,opts,n){actor.credited=n;}},
   NpcRapport:{adjust(id,amount){rapport.set(id,(rapport.get(id)||0)+amount);}},
   WildlifeSpawn:{init(){}},DevSpawner:{init(){}},__farmLog(){}};
 const env={window,console,fetch:()=>new Promise(()=>{}),performance:window.performance,setTimeout:()=>0,
   document:{addEventListener(){},getElementById(){return null;}}};
 window.WildernessPlacementRules=require('../docs/js/wilderness-placement-rules.js');
 for(const file of ['bandit-camps','bounty-board','cave-site-system','activity-events','slagothim-traders'])
   vm.runInNewContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),env,{filename:file});
 const camps=window.BanditCamps,board=window.BountyBoard,cave=window.CaveSiteSystem;
 const deps={TILE:1,rnd:()=>.25,clamp:(v,min,max)=>Math.max(min,Math.min(max,v)),getCurrentArea:()=>area,
   isZoneArea:a=>a===zone,hostileObjects,zoneLayouts:layouts,zoneScenes:new Map(),player:{x:0,y:0},
   activeBountyForZone:z=>board.activeBountyForZone(z),debugLog(){},showToast(){},scheduleLootMemberSave(){saves++;}};
 camps.init(deps); window.WildlifeSpawn.init({...deps,_isZoneArea:deps.isZoneArea}); window.DevSpawner.init({despawnCreature(){}});
 board.init({getQuestProgress:()=>quests,setQuestStatus(id,status,patch){quests[id]||={progress:{}};quests[id].status=status;Object.assign(quests[id].progress,patch);},
   inventory,showToast(){},debugLog(){},WMAP_ZONE_LABELS:{[zone]:'Test'},calendar:{day:1},makeTaskId:()=> 'wanted'});
 cave.__test.sitesByMapId.set(map,profile); cave.__test.sitesByZone.set(zone,[profile]);
 const state=cave.__test.stateFor(profile),site={x:7,y:8,w:1,h:1};
 quests.wanted={status:'available',progress:{kind:'bounty',zoneId:zone,captainName:'Captain Test',captainSpeciesId:'mao-ao',captainGender:'female',tier:2,rewardGold:200}};
 const rec=camps.registerHideout(profile,state,site,cfg);
 assert.equal(rec.captainName,'Captain Test'); assert.equal(rec.tier,2);
 assert.equal(state.hideoutGang.ranks.length,7,'full configured gang');
 board.updateTracking();assert.equal(board.markers.get('wanted').col,7.5,'cave-mouth marker');
 const plan={banditSpawns:[{col:3,row:3},{col:5,row:5}]};cave.__test.plansByMapId.set(map,plan);area=map;
 const settle=async()=>{for(let i=0;i<40;i++)await Promise.resolve();};
 cave.__test.ensureOccupants(profile,plan,state);await settle();
 assert.equal(hostileObjects.size,2,'compact cave stages safe positions');
 const cap=[...hostileObjects].find(a=>a.banditRank==='captain');assert.ok(cap);assert.equal(cap.rosterRecord.appearance.gender,'female');
 cap.health=0;window.HobunjiActivityEvents.emitCreatureKilled(cap);hostileObjects.delete(cap);
 assert.equal(quests.wanted.status,'completed');assert.equal(inventory.gold,200,'captain pays immediately');
 assert.equal(state.occupantsCleared,false);
 window.HobunjiActivityEvents.emitCreatureKilled(cap);board.updateTracking();assert.equal(inventory.gold,200,'no duplicate payment');
 cave.__test.ensureOccupants(profile,plan,state);await settle();
 assert.equal(hostileObjects.size,2,'death releases reserve position');assert.ok([...hostileObjects].every(a=>a.banditRank!=='captain'));
 const before=builds;cave.__test.ensureOccupants(profile,plan,state);await settle();assert.equal(builds,before);
 hostileObjects.clear();camps.forgetZoneState(map);
 cave.__test.ensureOccupants(profile,plan,state);await settle();assert.equal(hostileObjects.size,2,'eviction rematerializes survivors');
 assert.ok([...hostileObjects].every(a=>a.banditRank!=='captain'));
 area=zone;
 const tentA={type:'tent',x:2,y:2,w:2,h:2,burning:true},tentB={type:'tent',x:4,y:4,w:2,h:2,burning:false};
 const outdoor={zoneId:zone,instance:{id:'outdoor'},cfg,tier:1,props:[tentA,tentB],homeX:1,homeY:1,gangIds:new Set(),
   activeRanksById:new Map(),reserveByRank:{grunt:4,flasker:0,lieutenant:0,captain:1},captainName:'Outdoor captain'};
 const hydra=camps._simpleHydra;fail=true;await hydra.queueTentEscape(outdoor,tentA);
 assert.equal(outdoor.reserveByRank.grunt,4,'failed build restores reserve');assert.equal(outdoor.fireEscapeQueue[0].remaining,2,'failed build retains quota');
 clock+=600;await hydra.drainTentEscapes(outdoor);assert.equal(outdoor.reserveByRank.grunt,2);
 const escaped=[...hostileObjects].filter(a=>a.banditCampInstanceId==='outdoor');assert.equal(escaped.length,2);
 assert.ok(escaped.every(a=>a.burning===35&&a.credited===35),'fire and participation');
 tentB.burning=true;clock+=600;await hydra.queueTentEscape(outdoor,tentB);
 assert.equal(outdoor.reserveByRank.grunt,0);assert.equal(outdoor.reserveByRank.captain,0);assert.equal(outdoor.fireEscapeQueue.length,0);
 assert.equal([...hostileObjects].filter(a=>a.banditCampInstanceId==='outdoor').length,5);assert.equal(outdoor.captainSpawned,true);
 // Block the entire perimeter, then free a valid tile two steps from the tent.
 const blockedTent={id:'blocked-tent',temporaryLocaleInstanceId:'blocked',type:'tent',x:4,y:4,w:2,h:2,burning:true};
 const blocked={zoneId:zone,instance:{id:'blocked'},cfg,tier:1,props:[blockedTent],homeX:5,homeY:5,gangIds:new Set(),activeRanksById:new Map(),reserveByRank:{grunt:1,flasker:0,lieutenant:0,captain:0}};
 hydra.campInstances.set(zone,[blocked]);
 const tiles=Array.from({length:11},()=>Array.from({length:11},()=>({height:0,occupiedBy:'rock'})));
 hydra.zoneViews.set(zone,{tiles,objects:[blockedTent]});
 await hydra.queueTentEscape(blocked,blockedTent);
 assert.equal(blocked.reserveByRank.grunt,1,'solid perimeter must not consume the reserve or spawn inside the tent');
 tiles[2][4].occupiedBy=null;
 clock+=600;await hydra.drainTentEscapes(blocked);
 assert.equal(blocked.reserveByRank.grunt,0);
 const escape=[...hostileObjects].find(a=>a.banditCampInstanceId==='blocked');
 assert.equal(escape.x,4.5);assert.equal(escape.y,2.5,'expanded search uses a genuinely free tile');

 // Real tent completion and real caravan relationship adapter: a second
 // completion callback must not duplicate rewards, even across faction types.
 const traders=window.SlagothimTraders;
 traders.__test.state.caravans.push({id:'caravan-test',members:[{index:0},{index:1}]});
 hydra.finishBurnBanditTent(zone,blockedTent);
 hydra.finishBurnBanditTent(zone,blockedTent);
 for(const id of ['spearhead_unumanuk','porakaneki_chief','omgurku_chief','slagothim_trader:caravan-test:0','slagothim_trader:caravan-test:1'])
   assert.equal(rapport.get(id),10,'one rapport award to '+id);
 assert.equal(saves,1,'one deferred save for the destruction');
 traders.__test.state.caravans.length=0;
 traders.awardBanditTentRapport(10);
 const pending=traders.serialize();
 assert.equal(pending.pendingTentRapport,10);
 traders.restore(pending);
 assert.equal(traders.serialize().pendingTentRapport,10,'unavailable traders retain their pending award');

 // Count real roster iteration, not elapsed time: idle/empty camps must do no global scan.
 const originalIterator=hostileObjects[Symbol.iterator];let rosterScans=0;
 hostileObjects[Symbol.iterator]=function(){rosterScans++;return originalIterator.call(this);};
 const idleCamp={zoneId:zone,instance:{id:'idle'},props:[{type:'tent'}],
   activeRanksById:new Map(),reserveByRank:{grunt:0,flasker:0,lieutenant:0,captain:0}};
 hydra.campInstances.set(zone,[idleCamp]);
 for(let frame=0;frame<120;frame++)await hydra.update(1/60);
 assert.equal(rosterScans,0,'empty outdoor camps never scan the global hostile roster');
 const liveActor={id:'live-guard',banditCampInstanceId:'idle',health:100};
 hostileObjects.add(liveActor);
 idleCamp.activeRanksById.set('live-guard','grunt');
 idleCamp.activeRanksById.set('dead-guard','grunt');
 idleCamp.activeRanksById.set('dead-captain','captain');
 const otherCamp={...idleCamp,instance:{id:'other'},activeRanksById:new Map([['missing-other','grunt']])};
 hydra.campInstances.set(zone,[idleCamp,otherCamp]);
 await hydra.update(1/60);
 assert.equal(rosterScans,1,'active camps share one synchronous roster scan');
 assert.deepEqual([...idleCamp.activeRanksById.keys()],['live-guard'],'delete consecutive dead entries without losing live ones');
 assert.equal(otherCamp.activeRanksById.size,0);
 liveActor.health=0;
 await hydra.update(1/60);
 assert.equal(idleCamp.activeRanksById.size,0,'health changes are noticed even when roster size is unchanged');
 const settledScans=rosterScans;
 await hydra.update(1/60);
 assert.equal(rosterScans,settledScans,'settled camps stop scanning immediately');
 delete hostileObjects[Symbol.iterator];
 hydra.campInstances.set(zone,[blocked]);

 // Restore must release old registry references while retaining confirmed deaths.
 const snapshot=cave.serialize();
 cave.restore(snapshot);
 assert.equal(camps.campInstances.get(zone).some(r=>r.hideoutMapId===map),false,'restored registry must not retain prior state references');
 const restored=cave.__test.stateFor(profile);
 assert.ok(restored.hideoutGang.captainDefeated,'captain death survives serialization');
 assert.ok(restored.hideoutGang.deadSlots.includes(0));
 // Outdoor turnover: captain death alone arms next midnight, not tent destruction.
 const corpseObjects=new Set(),companionObjects=new Set(),removed=[],released=[];
 deps.corpseObjects=corpseObjects;deps.companionObjects=companionObjects;
 deps.despawnCreature=a=>removed.push(a.id);
 window.TemporaryLocales={release:(view,instance)=>released.push(instance.id),livingTents:()=>[{}]};
 const defeated={zoneId:zone,instance:{id:'defeated',site:{x:1,y:1,w:2,h:2},stampedObjectIds:[],removedObjectSnapshots:[]},
   props:[{type:'tent'}],captainName:'Defeated',discoveryKey:'camp:defeated',reserveByRank:{grunt:2},activeRanksById:new Map()};
 const untouched={...defeated,instance:{...defeated.instance,id:'untouched'},captainName:'Untouched',discoveryKey:'camp:untouched'};
 const deadCaptain={id:'dead-cap',banditCampInstanceId:'defeated',banditCampZoneId:zone,banditCampRank:'captain',health:0};
 const guard={id:'survivor',banditCampInstanceId:'defeated',health:100};
 const hound={id:'hound',banditCampInstanceId:'defeated',health:100};
 const other={id:'other',banditCampInstanceId:'untouched',health:100};
 hostileObjects.clear();hostileObjects.add(guard);hostileObjects.add(other);corpseObjects.add(deadCaptain);companionObjects.add(hound);
 hydra.campInstances.set(zone,[defeated,untouched]);area=zone;
 assert.equal(camps.recordDeath(deadCaptain),true);
 assert.equal(defeated.collapseCivilDay,11);
 assert.equal(camps.recordDeath(deadCaptain),false,'duplicate death must not postpone deadline');
 assert.equal(camps.hasPendingCampCollapse(zone),true);
 area='town';camps.updateCampBanners(.5);
 assert.equal(released.length,0,'leaving before midnight does not collapse camp');
 civilDay=11;area=zone;
 deps.showZoneBanner=()=>{};camps.updateCampBanners(.5);
 assert.equal(released.length,0,'midnight while in zone is deferred');
 area='town';window.ActorRegistry={occupiedAreas:()=>new Set([zone])};camps.updateCampBanners(.5);
 assert.equal(released.length,0,'guest occupancy also defers collapse');
 window.ActorRegistry={occupiedAreas:()=>new Set()};camps.updateCampBanners(.5);
 assert.deepEqual(released,['defeated']);
 assert.deepEqual(removed.sort(),['dead-cap','hound','survivor']);
 assert.equal(hostileObjects.has(other),true);
 assert.equal(camps.hasPendingCampCollapse(zone),false);
 camps.updateCampBanners(.5);assert.equal(released.length,1,'collapse is idempotent');
 // Prepare an entire nearby reserve without publishing actors or claiming ranks.
 area=zone;window.BanditCombat.supportsPreparedCampSpawn=true;
 const warmTent={id:'warm-tent',type:'tent',x:2,y:2,w:2,h:2,burning:false};
 const warm={zoneId:zone,instance:{id:'warm'},cfg,tier:1,props:[warmTent],homeX:1,homeY:1,
   gangIds:new Set(),activeRanksById:new Map(),reserveByRank:{grunt:2,flasker:1,lieutenant:1,captain:1},captainName:'Warm captain'};
 hydra.campInstances.set(zone,[warm]);hydra.zoneViews.delete(zone);
 const prewarmBuilds=builds,prewarmActors=hostileObjects.size;
 for(let i=0;i<5;i++){
   clock+=1500;hydra.updatePreparedCamp();await settle();
   const baked=builds;hydra.updatePreparedCamp();await settle();
   assert.equal(builds,baked,'no extra speculative bake within the pacing window');
 }
 assert.equal(builds-prewarmBuilds,5,'one preparation per remaining rank slot');
 assert.equal(hostileObjects.size,prewarmActors,'prepared reserves never enter live combat');
 assert.deepEqual(warm.reserveByRank,{grunt:2,flasker:1,lieutenant:1,captain:1},'preparation does not consume reserves');
 assert.equal(camps.preparedReserveSnapshot().prepared.filter(s=>s.ready).length,5);
 assert.equal(camps.preparedReserveSnapshot().retainedCanvasBytes,4000000);
 warmTent.burning=true;const warmBuilds=builds;
 await hydra.queueTentEscape(warm,warmTent);
 assert.equal(builds,warmBuilds,'mass release never requests fresh portrait builds');
 const warmActors=[...hostileObjects].filter(a=>a.banditCampInstanceId==='warm');
 assert.equal(warmActors.length,5);assert.ok(warmActors.every(a=>a.burning===35&&a.credited===35));
 assert.deepEqual(warm.reserveByRank,{grunt:0,flasker:0,lieutenant:0,captain:0});
 assert.equal(warm.captainSpawned,true);
 // A prepared but unused camp releases its gate on travel without spending ranks.
 const cancelled={...warm,instance:{id:'cancelled'},props:[{type:'tent'}],
   reserveByRank:{grunt:1,flasker:0,lieutenant:0,captain:0},activeRanksById:new Map(),preparedReserve:[]};
 hydra.campInstances.set(zone,[cancelled]);clock+=1500;
 window.GameplayInputRouter={isInCombat:()=>true};hydra.updatePreparedCamp();await settle();
 assert.equal(camps.preparedReserveSnapshot().prepared.length,0,'no speculative preparation while fighting');
 window.GameplayInputRouter={isInCombat:()=>false};
 hydra.updatePreparedCamp();await settle();
 assert.equal(camps.preparedReserveSnapshot().prepared.length,1);
 const beforeCancel=hostileObjects.size;area='town';hydra.updatePreparedCamp();await settle();
 assert.equal(hostileObjects.size,beforeCancel);assert.equal(cancelled.reserveByRank.grunt,1);
 assert.equal(camps.preparedReserveSnapshot().prepared.length,0);
 assert.equal(camps.preparedReserveSnapshot().retainedCanvasBytes,0);
 // Idle admission is single-ticket, refuses insufficient budget and invalidates stale travel callbacks.
 area=zone;clock+=1500;let idleCallback=null,idleRequests=0;
 window.requestIdleCallback=callback=>{idleCallback=callback;return ++idleRequests;};
 window.cancelIdleCallback=()=>{};
 hydra.updatePreparedCamp();hydra.updatePreparedCamp();
 assert.equal(idleRequests,1,'only one pending idle request');
 const beforeIdle=builds;idleCallback({timeRemaining:()=>2});await settle();
 assert.equal(builds,beforeIdle,'insufficient idle budget does not start a bake');
 hydra.updatePreparedCamp();const staleIdle=idleCallback;
 area='town';hydra.updatePreparedCamp();staleIdle({timeRemaining:()=>20});await settle();
 assert.equal(builds,beforeIdle,'stale callback cannot prepare after travel');
 area=zone;hydra.updatePreparedCamp();idleCallback({timeRemaining:()=>20});await settle();
 assert.equal(builds,beforeIdle+1,'one bake is admitted with spare idle time');
 hydra.clearPreparedCamp();await settle();
 delete window.requestIdleCallback;delete window.cancelIdleCallback;
 // Actual production split: baking returns before any avatar model can be constructed.
 const banditSource=fs.readFileSync('docs/js/combat/combat-bandit.js','utf8');
 const bakeStart=banditSource.indexOf('async function buildBanditAvatar(');
 const finishStart=banditSource.indexOf('async function finishBanditAvatar(');
 assert.ok(bakeStart>=0&&finishStart>bakeStart);
 const bakeSource=banditSource.slice(bakeStart,finishStart);
 assert.match(bakeSource,/return bakeOnly \? baked : finishBanditAvatar/);
 assert.ok(!bakeSource.includes('buildSinglePlaneAvatarModel('),'dormant canvases never register a model or hand rig');
 console.log('Captain bounty, cave gang persistence, safe tent escapes, faction rapport and midnight camp turnover regression passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
