#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const read=p=>fs.readFileSync(p,'utf8');
let day=1,hour=13,current='farm',now=0;
const occupied=new Set();
const W={NpcScheduling:{registerTargetOverride:(id,fn,priority)=>{assert.equal(id,'weekend-cliques');assert(priority<0);W.provider=fn}},
  FurnitureTableSystem:{isSeatTaken:(area,seat)=>occupied.has(seat.furnitureId)}};
const context=vm.createContext({window:W,THREE:{Color:class {setHSL(){return this}}},performance:{now:()=>now},URLSearchParams});
for(const file of ['calendar-system','npc-agenda','social-groups','weekend-npc-cliques','offarea-npc-tick']) vm.runInContext(read('docs/js/'+file+'.js'),context);
const weekday=W.CalendarSystem.weekdayNameForDay;
W.CalendarSystem.getRawDay=()=>day;
W.CalendarSystem.getHour=()=>hour;
const groups=W.WeekendNpcCliques.groups, venues=new Set();
const inn=JSON.parse(read('docs/config/maps/map_i_inn.json'));
const furniture=new Map(inn.furniture.map(f=>[f.id,f]));
const town=JSON.parse(read('docs/config/maps/hobunji_hollow_town.map.json')); // Real map terrain and room floor data.
const maps=new Map();
const checkedTiles=new Set();
function checkTile(target) {
  const key=target.area+':'+target.c+','+target.r;
  if(checkedTiles.has(key))return;
  checkedTiles.add(key);
  if(target.area==='town'){assert.notEqual(town.tiles[target.c+','+target.r]?.type,'stream','outdoor destinations must be on land');return;}
  if(!maps.has(target.area))maps.set(target.area,JSON.parse(read('docs/config/maps/'+target.area+'.json')));
  const map=maps.get(target.area);
  assert(map.floor.some(([c,r])=>c===target.c&&r===target.r),key+' on authored floor');
  assert(!map.colliders?.some(([c,r])=>c===target.c&&r===target.r),key+' avoids authored colliders');
}
for(day=1;day<=336;day++){
  const weekend=['Anan','Tothu','Uung'].includes(weekday(day));
  for(hour of [12,13,15,17]){
    const all=[];
    for(const group of groups){
      const targets=group.members.map(id=>W.provider({id}));
      if(!weekend||hour<13||hour>=17){assert(targets.every(t=>!t));continue;}
      assert(targets.every(Boolean));
      assert.equal(new Set(targets.map(t=>t.area)).size,1,'clique shares the venue');
      assert.equal(new Set(targets.map(t=>t.c+','+t.r)).size,targets.length,'no overlapping group tiles');
      assert.equal(W.provider({id:group.members[0]}).weekendVenue,targets[0].weekendVenue);
      venues.add(targets[0].weekendVenue);
      for(const t of targets){checkTile(t);if(t.furnitureId){const f=furniture.get(t.furnitureId);assert(f&&f.col===t.c&&f.row===t.r&&f.tableId===t.tableId,'seat ID, tile and table match inn')}}
      all.push(...targets);
    }
    assert.equal(new Set(all.map(t=>t.area+':'+t.c+','+t.r)).size,all.length,'cliques have distinct tiles when sharing a venue');
  }
}
for(const venue of ['inn','general','potions','river','fish','home:sloomi','home:namui_u_hakaru','home:nashka_khibu','home:aliri_ginju','home:tooth_hatayap','home:foroji_funji'])assert(venues.has(venue),venue);
day=1;hour=13;
while(day<336&&(!['Anan','Tothu','Uung'].includes(weekday(day))||W.WeekendNpcCliques.buildPlans(day)[0][0]!=='inn'))day++;
assert(day<336);
for(const f of inn.furniture.filter(f=>f.tableId==='fmqnw2up79w9r').slice(0,3))occupied.add(f.id);
assert(groups[0].members.map(id=>W.provider({id})).every(t=>t.tableId==='fmqj05hcf9qyj'),'prefer a table large enough for the group');
for(const f of inn.furniture.filter(f=>f.tableId))occupied.add(f.id);
assert(groups[0].members.map(id=>W.provider({id})).every(t=>t.pose==='stand'),'full inn falls back to standing');
occupied.clear();
assert.equal(W.provider({id:'sloomi',dead:true}),null);
W.WaterSystem={isTownFloodEmergency:()=>true};assert.equal(W.provider({id:'sloomi'}),null);delete W.WaterSystem;
W.RomanceSystem={getSpouse:()=>({npcId:'sloomi'})};assert.equal(W.provider({id:'sloomi'}),null);delete W.RomanceSystem;
W.FarmAccess={otherHouseholdNpc:id=>id==='sloomi'?{household:{}}:id==='nashka_khibu'?{child:{}}:null};
assert.equal(W.provider({id:'sloomi'}),null,'another resident\'s spouse stays with their household');assert.ok(W.provider({id:'nashka_khibu'}));delete W.FarmAccess;

// Friends near each other follow the group's leader until the venue is reached.
day=1;hour=13;
while(!['Anan','Tothu','Uung'].includes(weekday(day))||W.WeekendNpcCliques.buildPlans(day)[0][0]!=='river')day++;
const bodies=new Map(groups[0].members.map((id,i)=>[id,{area:'town',root:{position:{x:5+i,z:5}}}]));
W.NpcActivityPlanner={walkerFor:id=>bodies.get(id)};
const ask=()=>groups[0].members.map(id=>W.provider({id}));
ask();const walking=ask(),followers=walking.filter(t=>t.groupLeaderId);
assert.equal(followers.length,2,'one leader, two followers');
assert(followers.every(t=>t.area==='town'&&t.weekendClique==='smithy-friends'&&Math.abs(t.r-5)<=1));
const lead=followers[0].groupLeaderId,goal=walking[groups[0].members.indexOf(lead)];
assert(!goal.groupLeaderId);
bodies.get(lead).root.position={x:goal.c+.5,z:goal.r+.5};
for(const body of bodies.values())body.root.position={...bodies.get(lead).root.position};
assert(ask().every(t=>!t.groupLeaderId),'arrival: everyone takes their own place');
delete W.NpcActivityPlanner;

let decisions=0,moves=0,landingSeen=null,destination={area:'town',c:2,r:3,pose:'stand'};
const walker={area:'home',rec:{id:'sloomi',agenda:[{}]},root:{position:{}}};
W.OffAreaNpcTick.init({getCurrentArea:()=>current,now:()=>now,resolveLogicalTarget:()=>{decisions++;return destination},
  relocateLogical:(w,t,landing)=>{moves++;w.area=t.area;w.currentScheduleTarget=t;landingSeen=landing;return true}});
assert(W.OffAreaNpcTick.logicalStep(walker));
assert.equal(walker.area,'town');
for(now=1;now<500;now+=16)assert(W.OffAreaNpcTick.logicalStep(walker));
assert.equal(decisions,1,'no per-frame planner or locomotion');
assert.equal(moves,1);
current='town';assert.equal(W.OffAreaNpcTick.logicalStep(walker),false,'visible walkers use real simulation');
current='farm';destination={area:'farm',c:8,r:9};
W.NpcPathfinding={findNpcAreaLink:(from,to)=>from==='town'?{toArea:'intermediate',spawn:{c:3,r:3}}:{toArea:to,spawn:{c:1,r:1}}};
now=600;assert(W.OffAreaNpcTick.logicalStep(walker));
assert.equal(walker.area,'farm');assert.equal(landingSeen.c,1);assert.equal(landingSeen.r,1);
assert.equal(W.OffAreaNpcTick.logicalStep(walker),false,'observed arrival resumes live movement');
current='elsewhere';now=1200;destination={area:'home',c:4,r:4};
W.ActorRegistry={playerCount:()=>2,isAnyPlayerInArea:area=>area==='farm'};
assert.equal(W.OffAreaNpcTick.logicalStep(walker),false,'remote player visibility retains real simulation');
delete W.ActorRegistry;
W.CharacterActionLocks={isLocked:()=>true};assert.equal(W.OffAreaNpcTick.logicalStep(walker),false);delete W.CharacterActionLocks;
assert.equal(W.OffAreaNpcTick.logicalStep({...walker,rec:{id:'visitor',visitorPresence:{},agenda:[{}]}}),false);
const game=read('docs/game.js');
assert.match(game,/npcFloorSeatTransforms = new WeakMap/,'ground-seat clearance is cached');
assert.match(game,/footprintHalfDepth:1000/,'ground seating keeps calves on the broad seat surface');
assert.match(game,/OffAreaNpcTick\.logicalStep\(w\)/,'logical schedule mode is integrated in the actual walker loop');
assert.match(game,/WeekendNpcCliques\?\.syncPresentation\?\.\(w,currentArea\)/,'visible drinking uses the actual walker loop');
const personality=JSON.parse(read('docs/config/npcs/schedule-overrides.json')).personalityOverrides;
const n=personality.find(x=>x.npcId==='namui_u_hakaru').personality,t=personality.find(x=>x.npcId==='takua_ao_hakaru').personality;
assert(n.sociability>t.sociability&&n.shyness<t.shyness&&n.inhibition<t.inhibition);
console.log('Weekend NPC clique calendar, authored destination tiles, seating, personalities and logical scheduling passed.');
