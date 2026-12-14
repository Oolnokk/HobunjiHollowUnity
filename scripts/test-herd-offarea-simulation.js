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
const a=Array.from({length:8},(_,j)=>makeActor('a','a'+j,35+j*.05,35)),b=Array.from({length:8},(_,j)=>makeActor('b','b'+j,36+j*.05,35));
for(const c of [...a,...b])c.grazingPatchId='a';for(const c of a)c.health=25;for(const c of b)c.health=200;
let deaths=0;const roster=[...a,...b];
for(let sec=1;sec<=20;sec++)S.step(N,roster,nav,T,1,'fight',sec,()=>deaths++);
assert(deaths>0,'unobserved herd fight actually removes health and kills');
assert(w.SharedHerdCombat.snapshot().some(g=>g.key.endsWith('|a')&&g.mode==='retreat')||a.filter(c=>c.health>0).length<=2,'group retreat uses native surviving-count threshold');
const zones=Object.fromEntries([N,W,C,E].map(z=>[z,{entryCol:1,entryRow:1}]));
const actors=new Set(),layouts=new Map([N,W,C,E].map(z=>[z,layout])),scenes=new Map();
let area='farm',count=0,spawnCalls=0,disposed=0;
const deps={EXTERIOR_ZONES:zones,hostileObjects:actors,zoneLayouts:layouts,zoneScenes:scenes,TileType:types,TILE:T,herdOffAreaEnabled:true,getCurrentArea:()=>area,despawnCreature:c=>{disposed++;actors.delete(c);}};
const spawn=(zone,index,key,kind,total,fixed,resolve)=>{assert(fixed&&resolve,'unvisited area seeds through logical factory');spawnCalls++;for(let j=0;j<8;j++){const p=resolve(35+j*.02,35);actors.add({...makeActor(key,'seed-'+(++count),p.x,p.y),areaId:zone,creatureKey:kind,genotype:{seed:count}});}return 8;};
M.init(deps);for(let j=0;j<20;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(spawnCalls,6,'all fixed herds seeded even before any wilderness visit');
assert.equal(scenes.size,0,'no zone scene created');
const before=count;const moot=[...actors].find(c=>c.herdKey==='migrating-herd:moot-0');assert(moot);moot.health=17;
area=W;const x=moot.x,y=moot.y;
for(let j=0;j<8;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(moot.x,x);assert.equal(moot.y,y);assert.equal(count,before,'occupied area is never double-ticked or respawned');
area='farm';w.ActorRegistry={playersInArea:z=>z===W?new Set([{}]):new Set()};
for(let j=0;j<8;j++)M.tickUnloaded(1,'world|1',1,spawn,()=>null);
assert.equal(moot.x,x,'guest-occupied zone also excluded');delete w.ActorRegistry;
const game=fs.readFileSync('docs/game.js','utf8'),spawnSource=fs.readFileSync('docs/js/wildlife-spawn.js','utf8');
assert(game.includes('updateUnloadedHerds?.(dt)'));
assert(game.includes('offArea ? optScene||null'));
assert(spawnSource.includes('offlineHerdOptions(zoneId)'));
console.log('PASS scene-free native A* routes, coarse lethal conflicts, all-zone logical seeding and occupied-zone exclusion');
