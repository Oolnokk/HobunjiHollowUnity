#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const w={},store=new Map(); // No DOM, scenes or WebGL in the logical simulation fixture.
const context={window:w,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}};
for(const path of ['tile-pathfinding','shared-herd-combat','herd-offarea-simulation','herd-migration'])vm.runInNewContext(fs.readFileSync('docs/js/'+path+'.js','utf8'),context);
const S=w.HerdOffAreaSimulation,M=w.HerdMigration,T=10,N='map_northern_cliffs',W='map_western_slope',C='map_southern_cloud_forest',E='map_eastern_mire';
const types={ROCK:'rock',SHRUB:'shrub',RAMP:'ramp',RIVER:'river',STREAM:'stream'};
const layout={cols:24,rows:12,toTownExit:{col:1,row:1},tiles:Array.from({length:8},(_,r)=>({c:8,r,type:'rock'})),foliagePatches:[
  {id:'a',centroid:{x:3,y:3},tiles:[{x:3,y:3},{x:4,y:3}]},
  {id:'b',centroid:{x:13,y:3},tiles:[{x:13,y:3},{x:14,y:3}]},
  {id:'c',centroid:{x:20,y:9},tiles:[{x:20,y:9},{x:21,y:9}]}]};
const nav=S.terrain(layout,types);
assert.equal(nav.level(8,2),0);assert.equal(nav.level(8,9),1);
assert(!S.contactClear(nav,T,{x:75,y:25},{x:95,y:25}),'cannot bite across a rock wall');
const rampLayout={cols:8,rows:3,tiles:[{c:3,r:1,type:'ramp',rampElevation:.5},{c:4,r:1,type:'ramp',rampElevation:1},{c:5,r:1,type:'grass',elevTier:1},{c:6,r:1,type:'grass',elevTier:1}],foliagePatches:[]};
const rn=S.terrain(rampLayout,types);
assert(!rn.canStep(6,0,6,1),'no raw cliff crossing');assert(rn.canStep(3,1,4,1)&&rn.canStep(4,1,5,1),'real ramp connects tiers');assert(!rn.walkable(4,0),'native ramp side curtain is blocked');
const route=w.TilePathfinding.findPath(3,1,6,1,rn.walkable,{canStep:rn.canStep});assert(route&&route.length===3,'shared pathfinder follows ramp edges');
const makeActor=(key,id,x,y,homeX=x,homeY=y)=>({id,areaId:N,herdKey:key,creatureKey:'moot',health:100,x,y,homeX,homeY,def:{moveSpeed:45,chaseSpeed:45,attackRangePx:10,attackDamage:25,attackCooldownS:1},state:'idle'});
const traveler=makeActor('a','traveler',35,35,135,35);
traveler._herdMigrationGoal={x:135,y:35};let crossed=false;
for(let sec=1;sec<=20;sec++){
  S.step(N,[traveler],nav,T,1,'path',sec,()=>{});
  const col=Math.floor(traveler.x/T),row=Math.floor(traveler.y/T);assert(nav.level(col,row)>0,'coarse path cannot occupy a rock');
  if(col>=8&&row>=8)crossed=true;
}
assert(crossed,'native tile pathfinder routes around the wall');
assert(Math.hypot(traveler.x-135,traveler.y-35)<T*.5,'travels to real destination rather than teleporting');
S.leave(traveler);assert(!traveler._herdOffAreaActive);
const stranded=makeActor('stranded','stranded',85,25,135,35); // A native-to-coarse handoff on a blocked tile.
stranded._herdMigrationGoal={x:135,y:35};
let releases=0;w.HipGrip={releaseAll(c){if(c===stranded)releases++;}};
for(let sec=1;sec<=20;sec++)S.step(N,[stranded],nav,T,1,'stranded',sec,()=>{});
assert(nav.walkable(Math.floor(stranded.x/T),Math.floor(stranded.y/T)),'blocked starting tile recovers to legal ground');
assert(Math.hypot(stranded.x-135,stranded.y-35)<T*.5,'recovered animal can continue migration');
assert.equal(releases,1,'offline handoff releases host grips once, not every simulation step');
delete w.HipGrip;
const a=Array.from({length:8},(_,j)=>makeActor('a','a'+j,35+j*.05,35)),b=Array.from({length:8},(_,j)=>makeActor('b','b'+j,36+j*.05,35));
for(const c of [...a,...b])c.grazingPatchId='a';for(const c of a)c.health=25;for(const c of b)c.health=200;
let deaths=0;const roster=[...a,...b];
S.step(N,roster,nav,T,1,'fight',1,()=>deaths++);
assert.equal(deaths,6,'exactly six losses before the eight-member herd retreats');
assert.equal(a.filter(c=>c.health>0).length,2,'remaining strikes in the coarse round cannot wipe the fleeing herd');
assert(w.SharedHerdCombat.snapshot().some(g=>g.key.endsWith('|a')&&g.mode==='retreat'),'native shared retreat engages immediately');
// Six living but immobile herd members must not turn two available combatants into a 2/8 retreat.
const held=Array.from({length:8},(_,j)=>makeActor('held','held'+j,35+j*.05,35));
const rival=Array.from({length:8},(_,j)=>makeActor('rival','rival'+j,36+j*.05,35));
for(const c of [...held,...rival]){c.grazingPatchId='a';c.def.attackDamage=1;c._herdInitialSize=8;}
for(const c of held.slice(2))c._cliffClimb={phase:'fall'};
const heldPosition=held[2].x;held[1].health=1; // Nearest participating adult is the casualty.
S.step(N,[...held,...rival],nav,T,1,'held-fight',1,()=>{});
S.step(N,[...held,...rival],nav,T,1,'held-fight',2,()=>{});
const heldGroup=w.SharedHerdCombat.snapshot().find(g=>g.key.endsWith('|held'));
assert(heldGroup&&heldGroup.mode==='fight','living immobilized adults do not trigger a false retreat');
assert.equal(heldGroup.living,7,'only the actual casualty reduces the group census');
assert.equal(held[2].x,heldPosition,'immobilized adults are never moved by the coarse simulation');
// Isolated open-ground workload; preserve the earlier combat fixture's rotation.
const direct=makeActor('direct','direct',15,105,195,105);direct._herdMigrationGoal={x:195,y:105};
const beforeDirect=S.snapshot().searches;
for(let sec=1;sec<=8;sec++)S.step(N,[direct],nav,T,1,'open',sec,()=>{});
assert.equal(S.snapshot().searches,beforeDirect,'open ground should not call A*');
assert(S.snapshot().directMoves>0&&Math.hypot(direct.x-195,direct.y-105)<T*.5);
const zones=Object.fromEntries([N,W,C,E].map(z=>[z,{entryCol:1,entryRow:1}]));
const actors=new Set(),layouts=new Map([N,W,C,E].map(z=>[z,layout])),scenes=new Map();
let area='farm',count=0,spawnCalls=0,disposed=0;
const deps={EXTERIOR_ZONES:zones,hostileObjects:actors,zoneLayouts:layouts,zoneScenes:scenes,TileType:types,TILE:T,herdOffAreaEnabled:true,getCurrentArea:()=>area,despawnCreature:c=>{disposed++;actors.delete(c);}};
const spawn=(zone,index,key,kind,total,fixed,resolve)=>{assert(fixed&&resolve,'unvisited area seeds through logical factory');spawnCalls++;for(let j=0;j<8;j++){const p=resolve(35+j*.02,35);actors.add({...makeActor(key,'seed-'+(++count),p.x,p.y),areaId:zone,creatureKey:kind,genotype:{seed:count}});}return 8;};
M.init(deps);for(let j=0;j<20;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(spawnCalls,6,'all fixed herds seeded even before any wilderness visit');
assert.equal(scenes.size,0,'no zone scene created');
assert.equal(S.snapshot().terrainBuilds,1,'shared layout only gets one navigation build');
assert(Number.isFinite(S.snapshot().peakPassMs)&&S.snapshot().peakPassMs>=0);
const before=count;const moot=[...actors].find(c=>c.herdKey==='migrating-herd:moot-0');assert(moot);moot.health=17;
area=W;const x=moot.x,y=moot.y;
for(let j=0;j<8;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(moot.x,x);assert.equal(moot.y,y);assert.equal(count,before,'occupied area is never double-ticked or respawned');
area='farm';w.ActorRegistry={playersInArea:z=>z===W?new Set([{}]):new Set()};
for(let j=0;j<8;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(moot.x,x,'guest-occupied zone also excluded');delete w.ActorRegistry;
// A single seeded herd follows the gate and keeps its individual members after reaching a new unloaded area.
actors.clear();M.init(deps);area='farm';
const loneSpawn=(zone,index,key,kind,total,fixed,resolve)=>key==='migrating-herd:moot-0'?spawn(zone,index,key,kind,total,fixed,resolve):0;
for(let j=0;j<12;j++)M.tickUnloaded(1,'migrate|1',1,loneSpawn,()=>null);
const migrant=[...actors][0];assert(migrant&&migrant.areaId===W);migrant.health=17;const migrantId=migrant.id;
for(let j=0;j<80;j++)M.tickUnloaded(1,'migrate|1',3,loneSpawn,()=>null);
assert.equal(migrant.areaId,N,'actual unobserved source travel and data-only arrival');assert.equal(migrant.id,migrantId);assert.equal(migrant.health,17);assert(actors.has(migrant));assert.equal(actors.size,8);assert.equal(scenes.size,0);
area=N;scenes.set(N,{scene:{},grid:[[]],cols:24,rows:12});M.tick(N,()=>0,(x,y)=>({x,y}));
assert(!migrant._herdOffAreaActive,'observed native AI handoff clears offline ownership');assert.equal(migrant.health,17);
const game=fs.readFileSync('docs/game.js','utf8'),spawnSource=fs.readFileSync('docs/js/wildlife-spawn.js','utf8');
assert(game.includes('updateUnloadedHerds?.(dt)'));
assert(game.includes('offArea ? optScene||null'));
assert(spawnSource.includes('offlineHerdOptions(zoneId)'));
console.log('PASS scene-free native A* routes, coarse lethal conflicts, all-zone logical seeding and occupied-zone exclusion');

// Equal represented seconds must not produce a different battle merely because
// the scheduler has a different number of eligible regions.
function cadenceBattle(interval) {
  S.reset();
  const roster = [...Array.from({length:8},(_,i)=>makeActor('cadence-a','ca'+i,35,35)),
    ...Array.from({length:8},(_,i)=>makeActor('cadence-b','cb'+i,36,35))];
  for (const c of roster) { c.health=10000; c.def.attackDamage=1; c.grazingPatchId='a'; }
  for(let sec=interval;sec<=12;sec+=interval) S.step(N,roster,nav,T,interval,'cadence-'+interval,sec,()=>{});
  return { strikes:S.snapshot().strikes,health:roster.map(c=>c.health) };
}
const cadence1=cadenceBattle(1);
assert(cadence1.strikes>0);
for(const interval of [3,4]) assert.deepEqual(cadenceBattle(interval),cadence1,'lethal simulation must not depend on area scheduling interval');

const editLayout={cols:5,rows:5,tiles:[{c:2,r:2,type:'rock'}],foliagePatches:[]};
let gathers=0;
const edited=()=>{gathers++;return [{c:2,r:2,type:'grass'},{c:3,r:2,type:'rock'}];};
let editedNav=S.terrain(editLayout,types,edited);
assert(editedNav.walkable(2,2));assert(!editedNav.walkable(3,2));
assert.equal(S.terrain(editLayout,types,edited),editedNav);
assert.equal(gathers,1,'cache hit does not scan persistent edits');
S.invalidateTerrain(editLayout);
editedNav=S.terrain(editLayout,types,()=>[]);
assert(!editedNav.walkable(2,2));assert(editedNav.walkable(3,2));

const sleeper=makeActor('sleeper','sleeper',35,35);
sleeper.herdSleepX=35;sleeper.herdSleepY=35;
S.step(N,[sleeper],nav,T,1,'sleep',1,()=>{},{night:true});
assert.equal(sleeper.state,'herd-sleeping');
assert.equal(sleeper._animalSleeping,true);
S.step(N,[sleeper],nav,T,1,'sleep',2,()=>{},{night:false});
assert.equal(sleeper._animalSleeping,false);
const shoreLayout={cols:8,rows:8,tiles:[{c:4,r:3,type:'river'}],foliagePatches:[]};
const shore=S.terrain(shoreLayout,types);
sleeper.waterTile={x:4,y:3};sleeper.nextDrinkHour=10;
for(let sec=1;sec<=4;sec++) S.step(N,[sleeper],shore,T,1,'thirst',sec,()=>{},{hour:10,drinkInterval:5,drinkDuration:4});
assert.equal(sleeper.nextDrinkHour,15,'offscreen drinking advances the same native deadline');
assert(shore.walkable(Math.floor(sleeper.x/T),Math.floor(sleeper.y/T)),'drink at a legal shore, not inside water');

area='farm';scenes.clear();actors.clear();M.init(deps);
for(let j=0;j<20;j++)M.tickUnloaded(1,'elapsed|1',1,spawn,()=>null);
M.queueElapsed({kind:'advance',source:'sleep',actualMinutes:60});
assert.equal(M.pendingElapsed()[N],60);
for(let j=0;j<15;j++) {
 const beforeSearch=S.snapshot().searches;
 M.tickUnloaded(.1,'elapsed|1',1,spawn,()=>null);
 assert(S.snapshot().searches-beforeSearch<=2,'catch-up remains within the per-pass path budget');
}
assert(M.pendingElapsed()[N]<60,'explicit skip gets drained even outside the wilderness');
area=N;M.tickUnloaded(1,'elapsed|1',1,spawn,()=>null);
assert.equal(M.pendingElapsed()[N],undefined,'observed area cannot replay retroactive invisible combat');
M.queueElapsed({kind:'restore',source:'load'});
assert.equal(Object.keys(M.pendingElapsed()).length,0,'restoring a clock cannot retain old elapsed-time debt');
console.log('PASS cadence parity, terrain invalidation, sleep/drink continuity and bounded skipped-time catch-up');

// Never bank days of invisible combat after a large dev/sleep skip.
area='farm';
M.queueElapsed({kind:'advance',source:'dev',actualMinutes:1440*28});
assert.equal(M.pendingElapsed()[N],240);
M.queueElapsed({kind:'advance',source:'dev',actualMinutes:1440*28});
assert.equal(M.pendingElapsed()[N],240,'repeated long skips cannot grow an unbounded backlog');
M.queueElapsed({kind:'advance',source:'dev',actualMinutes:Infinity});
assert.equal(M.pendingElapsed()[N],240,'invalid elapsed input cannot poison the scheduler');
M.queueElapsed({kind:'restore'});
assert.equal(Object.keys(M.pendingElapsed()).length,0);

// Real fixed-herd juvenile maturation through the existing data-only member factory.
actors.clear();scenes.clear();area='farm';M.init(deps);
for(let j=0;j<12;j++)M.tickUnloaded(1,'breed|1',1,loneSpawn,()=>null);
const breeding=[...actors].find(c=>c.herdKey==='migrating-herd:moot-0');
assert(breeding);breeding.isHerdMother=true;breeding.creatureKey='moot-herd-mother';breeding.carriedBabyCount=2;breeding.genotype={line:'original'};
const casualty=[...actors].find(c=>c!==breeding&&c.herdKey===breeding.herdKey);actors.delete(casualty);
assert.equal(actors.size,7);
M.advancePopulation(2,()=>100,()=>true,()=>false); // Observed day does not age the hidden cohort.
M.advancePopulation(3,()=>0,()=>false,()=>false);
M.advancePopulation(4,()=>100,()=>false,()=>true);
assert.equal(M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).broodDays,0);
M.advancePopulation(5,()=>100,()=>false,()=>false);
M.advancePopulation(5,()=>100,()=>false,()=>false);
assert.equal(M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).broodDays,1);
M.rebasePopulationDay(100);
M.advancePopulation(101,()=>100,()=>false,()=>false);
M.advancePopulation(102,()=>100,()=>false,()=>false);
assert(M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).recruitPending);
const herdSave={id:'breed'};assert(M.captureWorld(herdSave,1));
assert(herdSave.herdMigration.records.find(r=>r.key===breeding.herdKey).recruitPending);
let recruits=0;
const makeRecruit=(zone,key,kind,row,p,offline)=>{
  assert(offline);assert.equal(kind,'moot');assert.equal(row.creatureKey,'moot');assert.equal(row.genotype.line,'original');
  recruits++;return {...makeActor(key,row.id,p.x,p.y),areaId:zone,genotype:row.genotype};
};
breeding.mountedBy={id:'temporary-rider'};
for(let j=0;j<12;j++)M.tickUnloaded(1,'breed|1',1,loneSpawn,makeRecruit);
assert.equal(recruits,0);assert(M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).recruitPending,'busy mother retains queued juvenile');
delete breeding.mountedBy;
for(let j=0;j<12;j++)M.tickUnloaded(1,'breed|1',1,loneSpawn,()=>{throw new Error('temporary factory failure');});
assert.equal(breeding.carriedBabyCount,2);assert(M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).recruitPending);
for(let j=0;j<12;j++)M.tickUnloaded(1,'breed|1',1,loneSpawn,makeRecruit);
assert.equal(recruits,1);assert.equal(actors.size,8);assert.equal(breeding.carriedBabyCount,1);assert.equal(scenes.size,0);
assert(!M.census(W).herds.find(g=>g.herdKey===breeding.herdKey).recruitPending);
console.log('PASS herd juvenile age, observation/food/shelter gating, clock restore, persisted pending maturation and one native data-only adult');
