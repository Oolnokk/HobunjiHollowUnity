#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{performance}=require('node:perf_hooks');
const window={},storage=new Map(),ctx={window,localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},performance,structuredClone};
for(const file of ['regional-ecology','world-meta-store','wildlife-spawn'])vm.runInNewContext(fs.readFileSync('docs/js/'+file+'.js','utf8'),ctx);
const make=window.RegionalEcology.create,zone='map_northern_cliffs',key=zone+':den_a';
const specs=[{key,kind:'nazgraku',prey:true,min:2,max:4},{key:'pred',kind:'grehlr',prey:false,min:1,max:2}];
const counts=new Map(),live=k=>counts.get(k)||0;
const plain=x=>JSON.parse(JSON.stringify(x));
const saved={version:1,cycle:1,regions:[{zone,day:4,food:100,groups:[{key,kind:'nazgraku',adults:2,capacity:4,young:1,maturity:1},{key:'pred',kind:'grehlr',adults:1,capacity:2,young:0}]}]};
const ecology=make();ecology.sync('w|1',1,saved);ecology.register(zone,specs,4,live);
assert.equal(ecology.reserve(zone,key),2);
ecology.consume(zone,key,1);counts.set(key,1);
assert.equal(ecology.snapshot(live).regions[0].groups[0].adults,2,'materialization transfers rather than duplicates a population');
const base={live,observed:false,sheltered:false,herdAdults:1,browseCapacity:48,rain:true,huntWindows:0,rivalWindows:0,banditCamps:0};
assert(ecology.advance(zone,5,base));assert.equal(ecology.reserve(zone,key),2,'juvenile becomes one latent adult');
assert(!ecology.advance(zone,5,base),'duplicate morning effect is idempotent');
const before=plain(ecology.snapshot(live));ecology.rebase(1000);
assert.equal(ecology.snapshot(live).regions[0].groups[0].maturity,before.regions[0].groups[0].maturity,'restore does not age a juvenile');
assert(ecology.advance(zone,1001,{...base,sheltered:true}));
assert.deepEqual(plain(ecology.snapshot(live).regions[0].groups),before.regions[0].groups,'shelter freezes hidden demographic changes');
const reload=make();reload.sync('w|1',1,ecology.snapshot(live));reload.register(zone,specs,1001,()=>0);
assert.equal(reload.reserve(zone,key),3,'reload retains adult count with no living actor left in the old browser');
reload.forgetGroup(zone,key);reload.register(zone,specs,1001,()=>0);assert.equal(reload.group(zone,key).young,0,'relocated family does not inherit offspring');
const occupied=make();occupied.sync('w|1',1,saved);occupied.register(zone,specs,4,()=>0);
for(let day=5;day<=50;day++)occupied.advance(zone,day,{...base,live:()=>0,observed:true,huntWindows:8,removeOrdinary:()=>assert.fail('cannot remove near player')});
assert.equal(occupied.census(()=>0)[0].losses,0);assert.equal(occupied.group(zone,key).maturity,1);
const unobserved=make();unobserved.sync('w|1',1,saved);unobserved.register(zone,specs,4,()=>0);
for(let day=5;day<25;day++)unobserved.advance(zone,day,{...base,live:()=>0,huntWindows:8});
assert(unobserved.census(()=>0)[0].losses>0,'unseen expedition opportunities change actual latent adult population');
assert(unobserved.reserve(zone,key)>=1,'abstract hunting does not eradicate wildlife');
const contest=make();contest.sync('w|1',1,saved);contest.register(zone,specs,4,()=>0);
let withdrawal=null;
for(let d=5;d<25&&!withdrawal;d++){
  contest.advance(zone,d,{...base,live:()=>0,huntWindows:4,rivalWindows:2,nextWindows:[{tribe:'omgurku',slot:1}]});
  withdrawal=contest.census(()=>0)[0].disruption;
}
assert(withdrawal,'a contested schedule produces a bounded ordinary withdrawal');
assert(contest.expeditionBlocked(zone,'omgurku',withdrawal.day,1));
assert(!contest.expeditionBlocked(zone,'porakaneki',withdrawal.day,1));
assert(!contest.expeditionBlocked(zone,'omgurku',withdrawal.day,2));
const contestReload=make();contestReload.sync('w|1',1,contest.snapshot(()=>0));contestReload.register(zone,specs,withdrawal.day,()=>0);
assert(contestReload.expeditionBlocked(zone,'omgurku',withdrawal.day,1),'withdrawal survives reload');
contestReload.rebase(1000);assert(contestReload.expeditionBlocked(zone,'omgurku',1000,1));
contestReload.advance(zone,1001,{...base,live:()=>0,sheltered:true});assert(!contestReload.expeditionBlocked(zone,'omgurku',1001,1),'no indefinite cancelled expeditions');
const scarce=make();scarce.sync('w|1',1,saved);scarce.register(zone,specs,4,()=>0);
scarce.advance(zone,5,{...base,live:()=>0,browseCapacity:8,herdAdults:40,rain:false});
assert.equal(scarce.food(zone),0,'regional food is consumed by herbivore pressure without individual tiles');
scarce.advance(zone,6,{...base,live:()=>0,browseCapacity:48,herdAdults:0,rain:true});assert(scarce.food(zone)>0,'browse recovers');
const corrupt=make();corrupt.sync('w|1',1,{version:1,cycle:1,regions:[{zone,day:3,food:Infinity,groups:[{key,kind:'nazgraku',adults:-100,capacity:1e9,young:1000,maturity:-100}]}]});
corrupt.register(zone,specs,4,()=>0);assert.equal(corrupt.reserve(zone,key),0);assert.equal(corrupt.group(zone,key).capacity,4);assert.equal(corrupt.food(zone),100);
const wrongCycle=make();wrongCycle.sync('w|2',2,saved);wrongCycle.register(zone,specs,4,()=>0);assert.equal(wrongCycle.group(zone,key).young,0,'old cycle discarded');

// Exercise production WildlifeSpawn materialization and native-world save adapter.
const other='map_southern_cloud_forest',layout={cols:30,rows:30,dens:[{id:'a',x:10,y:10,w:1,h:1}],tiles:[],foliagePatches:[{id:'patch',centroid:{x:13,y:13},tiles:[{x:13,y:13}]}]};
const layout2={...layout,dens:[{id:'b',x:11,y:11,w:1,h:1}]};
const actors=new Set(),calendar={day:1,isRaining:false},zones={[zone]:{denSpecies:['nazgraku'],roamingForagerSpecies:['nazgraku'],roamingForagerCount:1},[other]:{denSpecies:['nazgraku']}};
let area='farm',builds=0,made=0,guestArea=null,authority='host',canBuild=false,failFactory=false;
window.__hobunjiPlayerProfile={worldId:'w'};
window.CalendarSystem={tothalCycle:()=>1,isInitialized:()=>true,getClockAuthority:()=>authority,getHour:()=>9};
window.ActorRegistry={getPlayers:()=>guestArea===null?[]:[{}],areaOf:()=>guestArea==='unknown'?null:guestArea};
window.WildernessMapGenerator={makeRng:()=>()=>.4};
window.BanditCamps={ensureCurrentZoneCamps(){},regionalPressure:()=>0};
window.TribeCamps={regionalHuntPressure:()=>({hunts:8,rivals:0})};
window.CreatureGenetics={SPECIES_ALIAS:{},makeDefaultGenotype:()=>({sizeClass:'medium'})};
storage.set('hobunjiSaveMeta',JSON.stringify({worlds:[{id:'w'}]}));
const deps={regionalEcologyEnabled:true,herdWorldReady:()=>true,calendar,CREATURE_DB:{nazgraku:{diet:'herbivore'}},EXTERIOR_ZONES:zones,
  zoneLayouts:new Map([[zone,layout],[other,layout2]]),zoneScenes:new Map(),hostileObjects:actors,denNests:new Map(),buildingScenes:new Map(),DEN_MOTHER_DEFS:{},TILE:10,
  TileType:{RIVER:'river',STREAM:'stream',ROCK:'rock',SHRUB:'shrub'},rnd:()=>.4,getCurrentArea:()=>area,_isZoneArea:a=>!!zones[a],getCutscenePreviewActive:()=>false,
  buildZoneScene:()=>{builds++;assert(canBuild,'no absent-region build');return true;},canSpawnHerdAt:()=>true,
  makeCreatureEntity(kind,x,y,opts){if(failFactory)return null;made++;return {id:'c'+made,creatureKey:kind,areaId:area,health:30,maxHealth:30,x,y,...opts};},showToast(){},despawnCreature:c=>actors.delete(c)};
const spawn=window.WildlifeSpawn;spawn.init(deps);
assert(spawn.captureRegionalEcology({id:'w'}));assert.equal(builds,0);assert.equal(made,0);
const start=plain(spawn.regionalCensus());assert.equal(start.length,2);assert(start.every(r=>r.adults===r.latent&&r.adults>0));
for(let day=2;day<=6;day++){calendar.day=day;guestArea=other;spawn.advanceRegionalDay();}
assert.equal(builds,0);assert.equal(made,0);assert.equal(spawn.regionalCensus().find(r=>r.zone===other).losses,0,'remote occupant protects region');
guestArea='unknown';calendar.day++;const protectedBefore=plain(spawn.regionalCensus()).map(r=>r.losses);spawn.advanceRegionalDay();
assert.deepEqual(plain(spawn.regionalCensus()).map(r=>r.losses),protectedBefore,'unknown guest location is conservatively protected');
guestArea=null;area=zone;canBuild=true;
const pending=spawn.regionalCensus().find(r=>r.zone===zone).latent;
failFactory=true;spawn.onZoneEntered(zone);spawn.prepareArrival();assert.equal(made,0);assert.equal(spawn.regionalCensus().find(r=>r.zone===zone).latent,pending,'failed native factory does not consume cohort');
failFactory=false;spawn.onZoneEntered(zone);spawn.prepareArrival();
assert.equal(made,pending,'arrival makes precisely the latent adults through native den and forager factories');
assert.equal(spawn.regionalCensus().find(r=>r.zone===zone).latent,0);
spawn.updateHostileSpawning(3);assert.equal(made,pending,'periodic native spawn pass cannot duplicate cohorts');
const beforeSave={id:'w'};assert(spawn.captureRegionalEcology(beforeSave));
assert(window.WorldMetaStore.saveCalendar('w',{day:calendar.day},spawn.captureRegionalEcology));
const persisted=window.WorldMetaStore.loadRegionalEcology('w');
assert.deepEqual(plain(persisted),plain(beforeSave.regionalEcology));
authority='guest';assert.equal(window.WorldMetaStore.saveCalendar('w',{day:99},spawn.captureRegionalEcology),false);
assert.equal(window.WorldMetaStore.saveTothalYear('w',1,{invalidateHerds:true}),false);
authority='host';assert(window.WorldMetaStore.saveTothalYear('w',1,{invalidateHerds:true}));assert.equal(window.WorldMetaStore.loadRegionalEcology('w'),null);
console.log('PASS regional cohorts, observed/unknown guest protection, food, maturity, deterministic hunt consequences, arrival, reload and atomic world save');
