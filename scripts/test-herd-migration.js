#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const w={},store=new Map(); // Isolate the optional Mire preference from production saves.
vm.runInNewContext(fs.readFileSync('docs/js/herd-migration.js','utf8'),{window:w,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}});
const M=w.HerdMigration,N='map_northern_cliffs',W='map_western_slope',C='map_southern_cloud_forest',E='map_eastern_mire';
const zones=Object.fromEntries([N,W,C,E].map(z=>[z,{entryCol:10,entryRow:10,herbivoreSpecies:['uumkaoii-wild','puktuk'],denSpecies:['puktuk','nelk'],packSpecies:['nelk']}]));
const actors=new Set(),layouts=new Map([N,W,C,E].map(z=>[z,{toTownExit:{col:10,row:10}}])),scenes=new Map([N,W,C,E].map(z=>[z,{scene:{},grid:[[]],cols:100,rows:100}]));
let area=W,spawned=0,released=0; // Track duplicate materialization and source rig retirement.
const deps={EXTERIOR_ZONES:zones,hostileObjects:actors,zoneLayouts:layouts,zoneScenes:scenes,TILE:10,getCurrentArea:()=>area,releaseCreatureVisuals:()=>released++,despawnCreature:c=>actors.delete(c)};
M.init(deps);M.sync('world|1',1);
assert.equal(zones[W].herbivoreSpecies.length,0);
assert.equal(zones[W].denSpecies.join(),'nelk','unrelated predators retain their native dens');
const spawn=(z,i,k,kind,n,fixed)=>{assert(fixed,'fixed population flag');for(let j=0;j<8;j++)actors.add({areaId:z,herdKey:k,creatureKey:kind,health:100,x:50,y:50,homeX:50,homeY:50,genotype:{seed:++spawned},isHerdMother:j===0});return 8;};
const resolve=(x,y)=>({x,y}),tick=(placement=resolve)=>M.tick(area,spawn,placement);
tick();const moot=[...actors].find(c=>c.creatureKey==='moot');
assert(moot);assert.equal([...actors].filter(c=>c.creatureKey==='puktuk').length,8);
moot.health=17;const seed=moot.genotype.seed;
M.sync('world|1',2);tick();assert(!moot._herdMigrationGoal,'no migration before two days');
M.sync('world|1',3);tick();assert(moot._herdMigrationGoal&&moot.areaId===W,'walk to gate before leaving');
for(const c of actors)if(c.herdKey===moot.herdKey){c.x=105;c.y=105;}
tick();assert(moot.areaId.startsWith('herd-transit:'));assert.equal(released,8,'retire each source rig once');
area=N;tick(()=>null);assert(moot.areaId.startsWith('herd-transit:'),'blocked destination must not partially materialize the group');
tick();assert.equal(moot.areaId,N);assert.equal(moot.health,17);assert.equal(moot.genotype.seed,seed);assert.equal(moot._herdInitialSize,8);
assert(M.census(N).herds.some(h=>h.herdKey===moot.herdKey&&h.adults===8),'census follows actual herd');
const before=spawned;tick();assert.equal(spawned,before,'no duplicate on repeated population checks');
area=W;M.sync('world|1',5);tick();assert(moot.areaId.startsWith('herd-transit:'),'unoccupied source parks without building another scene');tick();assert.equal(moot.areaId,W,'next destination population pass materializes the same herd');
assert.equal(moot.health,17);
M.setMire(true);assert(M.definitions.filter(d=>d.kind==='uumkaoii-wild').some(d=>M.scheduledZone(d,5)===E));
assert(M.definitions.filter(d=>d.kind==='puktuk').every(d=>[1,3,5,7].every(day=>M.scheduledZone(d,day)===W)));
assert(M.definitions.filter(d=>d.kind==='voorg-ass').every(d=>[1,3,5,7].every(day=>M.scheduledZone(d,day)===N)));
M.setMire(false);assert(M.definitions.filter(d=>d.kind==='uumkaoii-wild').every(d=>[1,3,5,7].every(day=>M.scheduledZone(d,day)!==E)));
M.sync('world|2',1);assert.equal(actors.size,0,'cycle clears parked and active herd actors');
const game=fs.readFileSync('docs/game.js','utf8'),sp=fs.readFileSync('docs/js/wildlife-spawn.js','utf8');
assert.match(game,/herdMigrationEnabled:true/);assert.match(game,/travelCreatureToward\(c,goal\.x,goal\.y,def\.moveSpeed,entityDt\)/);
assert.match(sp,/migration\.tick\(zoneId,spawnRoamingHerd,herdSpawnPosition,shelterOnly\)/);
console.log('PASS fixed species routes, native gate travel, atomic arrival, individual identity and health, unloaded handoff, toggle, world reset');
