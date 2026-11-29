'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
async function main(){
 const zone='map_test_zone', map='map_i_den_test';
 let area=zone, clock=100, nextId=0, fail=false, builds=0;
 const hostileObjects=new Set(), inventory={gold:0}, quests={};
 const cfg={speciesWeights:{'mao-ao':1},gangComposition:{gruntsMin:4,gruntsMax:4,lieutenantsMin:1,lieutenantsMax:1,captains:1},campLifecycle:{tentEscapeReserveFraction:.5,tentEscapeBurningFraction:.35}};
 const profile={mapId:map,zoneId:zone,denId:'den1',signature:'test-hideout',contents:'ore_mine',inhabitant:'bandit_hideout',schema:4};
 const layouts=new Map([[zone,{dens:[{id:'den1',x:7,y:8,caveSite:profile}]}]]);
 const window={__hobunjiPlayerProfile:{worldId:'test'},performance:{now:()=>clock},
   BanditCombat:{loadGangConfig:async()=>cfg,loadCampLocaleDefs:async()=>[],makeEntity:async(config,rank,tier,x,y,opts)=>{
     builds++; if(fail){fail=false;return null;}
     return {id:'b'+(++nextId),health:100,maxHealth:100,x,y,areaId:opts.zoneId,name:opts.nameOverride||rank,
       banditRank:rank,rosterRecord:{appearance:{speciesId:'mao-ao',gender:config._enemyLoadoutGender||'male'}},...opts.extra};
   }},
   ResourceSystem:{addAffliction(actor,id,amount){actor.burning=amount;return amount;}},
   PlayerDowned:{isTeamKill:()=>true,recordDamageContribution(actor,opts,n){actor.credited=n;}},
   WildlifeSpawn:{init(){}},DevSpawner:{init(){}},__farmLog(){}};
 const env={window,console,fetch:()=>new Promise(()=>{}),performance:window.performance,setTimeout:()=>0,
   document:{addEventListener(){},getElementById(){return null;}}};
 for(const file of ['bandit-camps','bounty-board','cave-site-system','activity-events'])
   vm.runInNewContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),env,{filename:file});
 const camps=window.BanditCamps,board=window.BountyBoard,cave=window.CaveSiteSystem;
 const deps={TILE:1,rnd:()=>.25,clamp:(v,min,max)=>Math.max(min,Math.min(max,v)),getCurrentArea:()=>area,
   isZoneArea:a=>a===zone,hostileObjects,zoneLayouts:layouts,zoneScenes:new Map(),player:{x:0,y:0},
   activeBountyForZone:z=>board.activeBountyForZone(z),debugLog(){},showToast(){}};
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
 console.log('Captain bounty, cave gang persistence and tent escape regression passed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
