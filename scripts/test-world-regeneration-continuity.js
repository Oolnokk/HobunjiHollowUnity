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
  let currentArea=den,guestAreas=[];
  const window={ActorRegistry:{playersInArea:area=>guestAreas.filter(a=>a===area),occupiedAreas:()=>guestAreas},WildlifeSpawn:{forgetZoneDenState:area=>forgot.push(area)},BanditCamps:{forgetZoneState(){}}};
  const ctx=vm.createContext({window,hostileObjects,corpseObjects,despawnCreature:c=>disposed.push(c),_disposeZoneScene:area=>disposed.push(area),currentArea});
  vm.runInContext(source.slice(a,b)+';this.api={pending:_pendingTothalZoneTurnovers,finish:finishTothalZoneTurnover};',ctx);
  ctx.api.pending.add(zone);
  assert.equal(ctx.api.finish(zone),false,'local den pins its old region');
  ctx.currentArea='farm';guestAreas=[den];
  assert.equal(ctx.api.finish(zone),false,'remote den pins its old region');
  guestAreas=[];
  assert.equal(ctx.api.finish(zone),true,'unoccupied old generation can retire');
  assert.deepEqual([...hostileObjects],[town,ruin,pet],'unrelated actors and companions are preserved');
  assert.deepEqual(disposed,[resident,sleeper,cave,corpse,zone]);
  assert.equal(corpseObjects.size,0);
  assert.deepEqual(forgot,[zone]);
  assert.equal(ctx.api.finish(zone),false,'teardown is idempotent');
}
console.log('World regrowth + generation continuity regression passed');
