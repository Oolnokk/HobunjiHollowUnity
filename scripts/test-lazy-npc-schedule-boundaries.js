'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/offarea-npc-tick.js','utf8');
let area='town', minute=600, day=1, revision=0, players=1, decisions=0;
const targets=new Map(), moves=[]; let routeAvailable = true, brokenId = null;
const window={
  CalendarSystem:{getHour:()=>minute/60,getRawDay:()=>day},
  ActorRegistry:{playerCount:()=>players,isAnyPlayerInArea:()=>false},
  NpcScheduling:{getTargetRevision:()=>revision,hasPresenceSchedule:r=>!!r.visitorPresence},
  NpcPathfinding:{findNpcAreaLink:(from,to)=>routeAvailable ? ({toArea:to,spawn:{c:1,r:2}}) : null},
};
vm.runInNewContext(source,{window,performance:{now:()=>0},URLSearchParams});
const T=window.OffAreaNpcTick;
T.init({getCurrentArea:()=>area,resolveLogicalTarget:r=>{decisions++;if(r.id===brokenId)throw Error('broken schedule');return targets.get(r.id)},relocateLogical:(w,t,p,options)=>{
  assert.equal(options.deferLoad,true);
  w.area=t.area; w.currentScheduleTarget=t; moves.push([w.rec.id,p.c,p.r]);return true;
}});
const actor=(id,area,extra={})=>({area,rec:{id,agenda:[{}]},...extra});
const goal=(area,c=8,r=9)=>({area,c,r});
const a=actor('a','inn'), b=actor('b','farm'), c=actor('c','town'), special=actor('special','inn',{animalDef:{}});
const walkers=[a,b,c,special];
targets.set('a',goal('inn'));targets.set('b',goal('farm'));targets.set('c',goal('town'));
assert.equal(T.reconcileBatch(walkers),true);
assert.equal(decisions,2);assert.equal(T.skipDormant(a),true);assert.equal(T.skipDormant(b),true);
assert.equal(T.skipDormant(c),false);assert.equal(T.skipDormant(special),false);
for(let i=0;i<120;i++){T.reconcileBatch(walkers);assert.equal(T.skipDormant(a),true);}
assert.equal(decisions,2,'no repeated schedule decisions in the same clock minute');
minute++;targets.set('b',goal('town'));
T.reconcileBatch(walkers);
assert.equal(T.skipDormant(b),false);assert.equal(b.area,'town');
assert.deepEqual(moves.at(-1),['b',1,2],'live arrivals walk from doorway rather than materializing at the station');
area='inn';T.reconcileBatch(walkers,{covered:true,ready:false});
assert.equal(T.skipDormant(a),true,'dormant actor waits for the destination grid');
T.reconcileBatch(walkers,{covered:true,ready:true});
assert.equal(T.skipDormant(a),false);
assert.deepEqual(moves.filter(m=>m[0]==='a').at(-1),['a',8,9],'covered entry resolves directly to the schedule tile');
assert.equal(T.skipDormant(c),true);
const prior=decisions;revision++;
T.reconcileBatch(walkers);assert.ok(decisions>prior,'schedule revisions invalidate the shared boundary');
let locked = false, lockRevision = 0;
window.CharacterActionLocks={getRevision:()=>lockRevision,isLocked:id=>locked&&id==='npc:c'};
T.reconcileBatch(walkers); locked=true;lockRevision++;
T.reconcileBatch(walkers);assert.equal(T.skipDormant(c),false,'new movement owner wakes a dormant NPC immediately');
locked=false;lockRevision++;T.reconcileBatch(walkers);assert.equal(T.skipDormant(c),true);
const priorDay=decisions;day++;T.reconcileBatch(walkers);assert.ok(decisions>priorDay);
// A walker leaving the visible map must park immediately, not keep updating for a full game minute.
const departure=actor('departure','inn');walkers.push(departure);targets.set('departure',goal('town'));
T.noteDeparture(departure);departure.area='town';T.noteDeparture(departure);
assert.equal(T.skipDormant(departure),true);
T.reconcileBatch(walkers);assert.equal(T.skipDormant(departure),true);
// No authored route: never wake an unseen actor into full pathfinding or teleport it on screen.
routeAvailable=false;targets.set('departure',goal('inn'));minute++;
T.reconcileBatch(walkers);assert.equal(departure.area,'town');assert.equal(T.skipDormant(departure),true);
routeAvailable=true;minute++;T.reconcileBatch(walkers);assert.equal(departure.area,'inn');assert.equal(T.skipDormant(departure),false);
brokenId='c';minute++;T.reconcileBatch(walkers);assert.equal(T.skipDormant(c),true,'one bad logical schedule is isolated');
// Separate emergency boundaries cannot alias when one emergency is already active.
let flood=true, storm=0;
window.WaterSystem={isTownFloodEmergency:()=>flood};
window.TothalBlizzard={currentState:()=>({storm})};
T.reconcileBatch(walkers);let before=decisions;storm=1;
T.reconcileBatch(walkers);assert.ok(decisions>before,'blizzard onset during flood invalidates schedules');
before=decisions;flood=false;T.reconcileBatch(walkers);assert.ok(decisions>before,'flood ending during blizzard invalidates schedules');
// A same-area readiness cycle must not snap actively observed walkers to their schedule tiles.
const observedMoves=moves.length;
T.reconcileBatch(walkers,{covered:true,ready:false});T.reconcileBatch(walkers,{covered:true,ready:true});
assert.equal(moves.length,observedMoves,'same-area readiness does not teleport live residents');
// Ownership can change without a schedule revision.
const owned=actor('owned','farm');walkers.push(owned);targets.set('owned',goal('farm'));
T.reconcileBatch(walkers);assert.equal(T.skipDormant(owned),true);
owned.currentScheduleTarget={...goal('farm'),overrideOwner:'quest'};
assert.equal(T.skipDormant(owned),false,'quest owner immediately wakes a previously dormant NPC');
assert.equal(T.canPark(owned),false);
owned.currentScheduleTarget=goal('farm');T.reconcileBatch(walkers);assert.equal(T.skipDormant(owned),true);
let blackout=false;window.HobunjiDrunkGameplayBridge={isNpcBlackedOut:id=>blackout&&id==='owned'};
blackout=true;assert.equal(T.skipDormant(owned),false,'blackout owner wakes the NPC immediately');
blackout=false;T.reconcileBatch(walkers);assert.equal(T.skipDormant(owned),true);
owned.currentScheduleTarget={...goal('farm'),floodShelter:true};assert.equal(T.canPark(owned),false,'emergency movement cannot defer destination loading');
players=2;assert.equal(T.canParkRecord(owned.rec),false,'co-op startup cannot use dormant placement');assert.equal(T.reconcileBatch(walkers),false);assert.equal(T.skipDormant(c),false);
players=1;T.setEnabled(true);assert.equal(T.canParkRecord(owned.rec),false);assert.equal(T.reconcileBatch(walkers),false);T.setEnabled(false);
window.DevTestingSwitchbox={flags:{noNpcBehavior:true}};
assert.equal(T.reconcileBatch(walkers),false);
// The town and all its linked interiors constitute one active simulation map.
delete window.DevTestingSwitchbox;
window.NpcPathfinding.areaLinksFrom = (from, opts) => {
  assert.equal(opts.warmBuildings, false, 'map discovery must not generate off-map geometry');
  return from === 'town' ? [{ toArea: 'inn' }, { toArea: 'map_i_town_mine_safe' }] : from === 'inn' ? [{ toArea: 'inn_room' }] : [];
};
T.init({
  getCurrentArea: () => area,
  isBuildingArea: name => name === 'inn' || name === 'inn_room',
  resolveLogicalTarget: rec => targets.get(rec.id),
  relocateLogical: (w, target) => { w.area = target.area; w.currentScheduleTarget = target; return true; },
});
area = 'town';
assert.equal(T.sameSimulationMap('town', 'inn'), true);
assert.equal(T.sameSimulationMap('town', 'inn_room'), true, 'nested town rooms belong to town');
assert.equal(T.sameSimulationMap('town', 'farm'), false);
assert.equal(T.sameSimulationMap('town', 'map_i_town_mine_safe'), false, 'town mine is a separate gameplay map');
const indoorResident = actor('indoorResident', 'inn_room');
targets.set('indoorResident', goal('inn_room'));
T.reconcileBatch([indoorResident]);
assert.equal(T.skipDormant(indoorResident), false, 'town resident indoors remains active while the town is visited');
area='inn';T.reconcileBatch([indoorResident],{covered:true});
assert.equal(indoorResident.currentScheduleTarget,undefined,'entering a town building does not restage another room\'s residents');
area='town';T.reconcileBatch([indoorResident],{covered:true});
assert.equal(indoorResident.currentScheduleTarget,undefined,'returning outside retains the shared town activity commitment');
assert.equal(T.eligible(indoorResident), false, 'town interior is not an off-map actor');
area = 'farm';
T.reconcileBatch([indoorResident], { covered: true });
assert.equal(T.skipDormant(indoorResident), true, 'leaving the town suspends its interior NPC simulation');
// Performative detail tiers: schedule-only distant town NPCs, full behavior near player.
let player={x:0,z:0}, lightDecisions=0, lightMoves=0;
const far=actor('far','town',{root:{position:{x:50,z:50}},currentScheduleTarget:goal('town',50,50)});
const room=actor('room','inn_room',{root:{position:{x:3,z:3}},currentScheduleTarget:goal('inn_room',3,3)});
const near=actor('near','town',{root:{position:{x:4,z:4}},currentScheduleTarget:goal('town',4,4)});
targets.set('far',goal('town',51,51));targets.set('room',goal('inn_room',3,3));targets.set('near',goal('town',4,4));
T.init({
  getCurrentArea:()=>area,
  getPlayerPosition:()=>player,
  isBuildingArea:name=>name==='inn'||name==='inn_room',
  resolveLogicalTarget:rec=>{lightDecisions++;return targets.get(rec.id);},
  relocateLogical:(w,t,p)=>{lightMoves++;w.area=t.area;w.currentScheduleTarget=t;w.root.position.x=p.c+.5;w.root.position.z=p.r+.5;return true;},
});
area='town';
assert.equal(T.step(far,1/60),null,'far resident skips the expensive walker update');
assert.equal(T.step(room,1/60),null,'distant town interior is lightweight even though it shares the map');
assert.equal(T.step(near,1/60),1/60,'nearby resident keeps full AI');
assert.equal(T.isFullDetail(near),true,'nearby NPC may take part in live relationship progression');
assert.equal(T.isFullDetail(far),false,'distant NPC must not earn relationship progress');
assert.equal(T.isFullDetail(room),false,'another town room is not a witnessed encounter');
assert.equal(lightDecisions,2);
for(let i=0;i<60;i++){assert.equal(T.step(far,1/60),null);assert.equal(T.step(room,1/60),null);}
assert.equal(lightDecisions,2,'lightweight scheduling does not poll every rendered frame');
minute++;T.step(far,1/60);assert.equal(lightDecisions,3,'schedule reevaluates at the next game minute');
player={x:far.root.position.x-10,z:far.root.position.z};
assert.equal(T.step(far,1/60),1/60,'approaching a resident promotes it to full behavior');
player={x:far.root.position.x-25,z:far.root.position.z};
assert.equal(T.step(far,1/60),1/60,'hysteresis prevents immediate demotion inside 30 tiles');
player={x:0,z:0};
assert.equal(T.step(far,1/60),null,'moving away permits schedule-only updates again');
const approaching = actor('approaching','town',{root:{position:{x:75,z:75}},currentScheduleTarget:goal('town',75,75)});
targets.set('approaching',goal('town',1,1));
const movesBeforeApproach=lightMoves;
assert.equal(T.step(approaching,1/60),1/60,'an NPC approaching a visible destination uses native pathfinding');
assert.equal(lightMoves,movesBeforeApproach,'a visible target must never receive a logical teleport');
const quest = actor('quest','inn_room',{root:{position:{x:4,z:4}},currentScheduleTarget:{...goal('inn_room'),overrideOwner:'quest'}});
assert.equal(T.step(quest,1/60),1/60,'quest-owned residents retain their native simulation');
assert.ok(lightMoves>=1,'first distant schedule evaluation places the actor');
// A far-away NPC leaving town must not run expensive locomotion to cross map boundaries.
targets.set('far',goal('farm',6,7));minute++;
const beforeDeparture=lightMoves;
assert.equal(T.step(far,1/60),null,'distant map departure does not tick the walker');
assert.equal(far.area,'farm','distant NPC relocates to its new schedule map');
assert.equal(lightMoves,beforeDeparture+1,'the departure is one logical placement');
assert.equal(T.skipDormant(far),true,'departing resident parks immediately');
assert.ok(T.getDebug().lightweight.skippedTicks>0,'tier counters are available in the mobile debug snapshot');
console.log('Lazy NPC schedule boundaries passed');
