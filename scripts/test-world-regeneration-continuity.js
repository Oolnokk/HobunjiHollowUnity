'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
// Test real regrowth with cached and scene-free zones, without a Three.js context.
{
  const changed=[], invalidated=[];
  const window={WildernessChunks:{rebuildZoneTiles:(map,tiles,reason)=>{changed.push([map,JSON.parse(JSON.stringify(tiles)),reason]);return 1;}}};
  vm.runInNewContext(fs.readFileSync('docs/js/zone-regrowth.js','utf8'),{window});
  const grid=[[{type:'grass'},{type:'grass'}]],trees=new Map([['cached',[{row:0,col:0,feltDay:1}]],['unloaded',[{row:0,col:0,feltDay:1}]]]),rocks=new Map([['cached',[{row:0,col:1,minedDay:1}]]]);
  const calendar={day:2};
  window.ZoneRegrowth.init({TileType:{SHRUB:'shrub',ROCK:'rock'},calendar,TREE_REGROWTH_DAYS:2,ROCK_REGROWTH_DAYS:2,
    _zoneScenes:new Map([['cached',{grid,chunkController:{}}]]),_zoneFelledTreePersist:trees,_zoneMinedRockPersist:rocks,
    getCurrentArea:()=> 'farm',invalidateHerdTerrain:map=>invalidated.push(map)});
  window.ZoneRegrowth.tickFelledTreeRegrowth();
  assert.equal(grid[0][0].type,'grass');assert.equal(changed.length,0);
  calendar.day=3;
  window.ZoneRegrowth.tickFelledTreeRegrowth();window.ZoneRegrowth.tickMinedRockRegrowth();
  assert.equal(grid[0][0].type,'shrub');assert.equal(grid[0][1].type,'rock');
  assert.deepEqual(changed,[['cached',[{col:0,row:0}],'resource-regrowth'],['cached',[{col:1,row:0}],'resource-regrowth']]);
  assert(invalidated.includes('unloaded'),'due offscreen resource invalidates navigation');
  assert(trees.has('unloaded'),'unloaded timers survive until their authoritative grid is built');
  assert(!trees.has('cached')&&!rocks.has('cached'),'cached regrowth is consumed exactly once');
}
// Execute game.js's actual generation-turnover owner with minimal actor/scene registries.
{
  const source=fs.readFileSync('docs/game.js','utf8');
  const a=source.indexOf('const _dirtyZoneScenes = new Set();'),b=source.indexOf('// Surface Y for a tile',a);
  assert(a>=0&&b>a);
  const zone='map_northern_cliffs',den='map_i_den_'+zone+'_1';
  const resident={areaId:zone},sleeper={areaId:zone,_wildernessLodSleeping:true},cave={areaId:den},town={areaId:'town'},ruin={areaId:'map_i_ruin_1'},pet={areaId:zone,isCompanion:true};
  const hostileObjects=new Set([resident,sleeper,cave,town,ruin,pet]),corpse={areaId:zone},corpseObjects=new Set([corpse]),disposed=[],forgot=[];
  const local={areaId:den},guest={areaId:den}; // Exercise real actor identity and unknown-area protection.
  const players=[local],oldLayout={toTownExit:{col:2,row:3}},newLayout={toTownExit:{col:8,row:9}},finalLayout={toTownExit:{col:4,row:5},tothalCycle:2};
  const _zoneLayouts=new Map([[zone,oldLayout]]),_zoneScenes=new Map([[zone,{generatedLayout:oldLayout}]]),EXTERIOR_ZONES={[zone]:{entryCol:2,entryRow:3}},stations=[],parkedNpcs=[];
  const window={ActorRegistry:{getPlayers:()=>players,areaOf:p=>p.areaId,isLocalPlayer:p=>p===local},WildlifeSpawn:{forgetZoneDenState:area=>forgot.push(area)},BanditCamps:{forgetZoneState(){}}};
  const ctx=vm.createContext({window,hostileObjects,corpseObjects,despawnCreature:c=>disposed.push(c),
    _disposeZoneScene:area=>{disposed.push(area);_zoneScenes.delete(area);},currentArea:den,_zoneScenes,_zoneLayouts,EXTERIOR_ZONES,
    parkZoneNpcs:area=>parkedNpcs.push(area),registerNpcStations:(value,area)=>stations.push([value,area])});
  vm.runInContext(source.slice(a,b)+';this.api={pending:_pendingTothalZoneTurnovers,queue:queueTothalZoneTurnover,finish:finishTothalZoneTurnover,ready:hasReadyZoneGeneration,occupied:tothalZoneOccupied,entry:resolveZoneEntry};',ctx);
  assert.equal(ctx.api.queue(zone,newLayout,['old queued']),false,'local den pins its old region');
  assert.strictEqual(_zoneLayouts.get(zone),oldLayout,'terrain is not published before it is safe to use');
  assert.equal(EXTERIOR_ZONES[zone].entryCol,2,'retained layout keeps its actual gate');
  assert.equal(ctx.api.ready(zone),true,'remote readiness recognizes the authoritative retained scene');
  assert.equal(stations.length,0,'station declarations wait with their layout');
  ctx.currentArea='farm';local.areaId='farm';players.push(guest);
  assert.equal(ctx.api.finish(zone),false,'remote den pins its old region');
  assert.equal(ctx.api.occupied(zone,true),true,'a forced local reroll also respects a remote den occupant');
  _zoneScenes.delete(zone);
  assert.equal(ctx.api.ready(zone),false,'an evicted exterior is not ready until rebuilt from its authoritative old layout');
  _zoneScenes.set(zone,{generatedLayout:oldLayout});
  assert.equal(ctx.api.ready(zone),true,'rebuilding the old exterior lets a guest exit its den');
  guest.areaId=null;
  assert.equal(ctx.api.finish(zone),false,'unknown guest location cannot be assumed unoccupied');
  assert.equal(ctx.api.queue(zone,finalLayout,['latest']),false,'a subsequent shift replaces the staged candidate only');
  assert.strictEqual(_zoneLayouts.get(zone),oldLayout);
  Object.assign(guest,{areaId:den,coopMapCycle:1});
  assert.equal(ctx.api.occupied(zone),true,'a co-op player on the old map keeps it here too');
  guest.coopMapCycle=2;
  assert.equal(ctx.api.occupied(zone),false,'one already on the new map does not hold this window back');
  players.pop();
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.api.entry(zone,2,3,{col:2,row:3}))),{col:4,row:5},'an arriving player follows the gate of the newly published layout');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.api.entry(zone,1,undefined,{col:4,row:5}))),{col:1,row:5},'an explicitly supplied coordinate remains explicit');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.api.entry(zone,undefined,undefined,{col:4,row:5}))),{col:4,row:5},'forced reentry uses the published gate');
  assert.strictEqual(_zoneLayouts.get(zone),finalLayout);
  assert.deepEqual(EXTERIOR_ZONES[zone],{entryCol:4,entryRow:5});
  assert.deepEqual(stations,[[['latest'],zone]]);
  assert.deepEqual([...hostileObjects],[town,ruin,pet],'unrelated actors and companions are preserved');
  assert.deepEqual(disposed,[resident,sleeper,cave,corpse,zone]);
  assert.equal(corpseObjects.size,0);
  assert.deepEqual(forgot,[zone]);
  assert.deepEqual(parkedNpcs,[zone],'civilian walkers are parked before their scene is disposed');
  assert.equal(ctx.api.finish(zone),false,'teardown is idempotent');
}
console.log('World regrowth + generation continuity regression passed');
