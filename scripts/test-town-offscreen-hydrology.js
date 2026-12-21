'use strict';

const assert = require('node:assert/strict'); // Behavioral and work-count assertions for the real solver.
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/water-system.js', 'utf8');
const types = Object.fromEntries(['grass','weeds','path','raised','tilled','trench','paddy','river','stream','rock','shrub'].map(type => [type.toUpperCase(),type])); // Production terrain keys.
const makeGrid = (rows,cols,type='grass',water=0) => Array.from({length:rows},()=>Array.from({length:cols},()=>({type,water,depth:1})));

function fixture(rows=50, cols=60, townType='grass') {
  const window = {}; // Browser API stub: no scene or Three.js needed for logical water.
  vm.runInNewContext(source,{window,console});
  const water = window.WaterSystem;
  const farm = makeGrid(2,2);
  let town = makeGrid(rows,cols,townType); // Replaceable grid to model map reloads.
  let south = new Float32Array(cols).fill(.5);
  let area = 'wilderness', guest = false; // Town is occupied when either player is present.
  const calendar = {isRaining:true,rainStrength:2};
  window.ActorRegistry = {isAnyPlayerInArea: id => id==='town'&&guest};
  water.init({calendar,TileType:types,ROWS:2,COLS:2,MAX_WATER:3,RAIN_RATE:.018,
    clamp:(n,min,max)=>Math.max(min,Math.min(max,n)),isSolid:type=>type==='rock'||type==='shrub',
    markTileDirty(){},getGrid:()=>farm,getTownGrid:()=>town,getTownSouthLevel:()=>south,
    tileSurfaceY:type=>type==='raised'?1:0,getWaterUnit:()=>1,getNormalTop:()=>0,
    getCurrentArea:()=>area,getTownScene:()=>null});
  water.resetFarmClock(0);
  return {water,window,calendar,farm,get town(){return town;},get south(){return south;},
    area(value){area=value;},guest(value){guest=value;},
    reload(type){town=makeGrid(rows,cols,type);south=new Float32Array(cols).fill(.5);water.invalidateTownHydrology();}};
}

const f = fixture(); // 3,000 authored cells: a few terrain types create a bounded set of representatives.
const w = f.water;
f.town[10][10].type='path';
f.town[10][11].type='paddy';
f.town[10][12].type='river';
f.town[10][13].type='rock';
f.town[10][14].type='trench';
f.town[10][14].depth=.0001;
w.advanceFarmClock(48);
assert.equal(w.isTownFloodEmergency(),false,'ordinary rain and isolated irrigation do not trigger town-wide shelter');
assert.equal(w.farmClockDebug().townSteps,0);
assert.equal(w.farmClockDebug().townSummaries,1);
assert.equal(w.farmClockDebug().townCoarseSteps,384);
assert.equal(w.farmClockDebug().townPoolUpdates,384*w.farmClockDebug().townPools);
assert(w.farmClockDebug().townPools<50,'uses tens of representatives, not thousands of cells');
assert.equal(f.town[20][20].water,0,'absent grid is not touched on every tick');
assert.equal(w.farmClockDebug().townMode,'coarse');
f.calendar.rainStrength=3;
w.advanceFarmClock(100);
assert(w.isTownFloodEmergency(),'a sustained severe storm triggers shelter even without a town scene');
assert(w.farmClockDebug().townWaterLevel>.85,'farm receives current broad upstream water level');
assert.equal(f.town[20][20].water,0,'no hidden fine-grid solve');
const before=w.farmClockDebug();
f.area('town');w.advanceFarmClock(100);
assert.equal(w.farmClockDebug().townMaterializations,1,'arrival on the same clock tick reconciles exactly once');
assert.equal(w.farmClockDebug().townCoarseSteps,before.townCoarseSteps);
assert.equal(w.farmClockDebug().steps,before.steps,'no time or work backlog is replayed');
assert.equal(w.farmClockDebug().townSteps,0);
assert.equal(w.farmClockDebug().townMode,'detailed');
assert(w.isTownFloodEmergency(),'shelter result is preserved through the coarse-to-detailed handoff');
assert(f.town[20][20].water>=2.64&&f.town[20][20].water<=3);
assert.equal(f.town[10][12].water,3,'permanent water remains full');
assert.equal(f.town[10][13].water,0,'solid terrain untouched');
assert.equal(f.town[10][14].type,'grass','shallow trench silts into grass');
assert(f.town[49][20].water<f.town[20][20].water,'southern drainage still has a spatial effect');
assert(f.south[20]<.5,'apron is reconciled without a tick replay');
w.materializeTownWater();
assert.equal(w.farmClockDebug().townMaterializations,1,'entry and rendering may request state repeatedly');
w.advanceFarmClock(101);
assert.equal(w.farmClockDebug().townSteps,8,'occupied town uses the detailed solver');
f.area('farm');f.calendar.isRaining=false;
w.advanceFarmClock(125);
assert.equal(w.isTownFloodEmergency(),false,'shelter clears while the town is unoccupied');
assert.equal(w.farmClockDebug().townSummaries,2);
f.guest(true);
w.advanceFarmClock(125);
assert.equal(w.farmClockDebug().townMaterializations,2,'a remote player receives updated spatial state on arrival');
assert(f.town[20][20].water<.01,'arrival after dry weather shows drained ground');
w.advanceFarmClock(126);
assert.equal(w.farmClockDebug().townSteps,16,'remote occupancy keeps full detail');
f.guest(false);
w.advanceFarmClock(127);
f.reload('river');
assert.equal(w.farmClockDebug().townMode,'detailed','map replacement discards old representatives');
w.advanceFarmClock(130);
assert.equal(w.isTownFloodEmergency(),false,'permanent rivers never count towards a flood');
assert.equal(w.farmClockDebug().townWaterLevel,1);
w.materializeTownWater();
assert.equal(f.town[20][20].water,3);
f.reload('grass');
f.window.DevTestingSwitchbox={flags:{noWaterSim:true}}; // Match the production dev switch and stub.
w.recomputeWater=()=>{};
const frozen=w.farmClockDebug();
w.advanceFarmClock(131);
assert.equal(w.farmClockDebug().townCoarseSteps,frozen.townCoarseSteps,'the dev simulation disable also covers offscreen work');
assert.equal(w.farmClockDebug().townSummaries,frozen.townSummaries);

const direct=fixture(10,10);
direct.calendar.rainStrength=3;
direct.water.advanceFarmClock(5);
direct.water.recomputeWater(false,direct.town,10,10);
assert.equal(direct.water.farmClockDebug().townMaterializations,1,'a direct grid calculation reconciles first');
assert(direct.town[5][5].water>0);
direct.water.advanceFarmClock(8);
direct.water.resetFarmClock(1);
assert.equal(direct.water.farmClockDebug().townMode,'detailed','reset preserves already-computed state, not elapsed debt');
assert(direct.town[5][5].water>0);
console.log('Town hydrology: ordinary/severe rain, shelter hysteresis, weighted upstream water, no absent-grid tick, coherent arrival, guest occupancy, runoff, reload, reset and dev disable passed.');

{
  const storm=fixture();
  storm.water.invalidateTownHydrology();
  storm.calendar.rainStrength=3;storm.water.advanceFarmClock(100);
  const prior=storm.water.farmClockDebug();assert(storm.water.isTownFloodEmergency());
  const snapshot=JSON.parse(JSON.stringify(storm.water.snapshotTownHydrology()));
  assert(snapshot.packed.length===9000,'bounded three-character-per-tile checkpoint');
  assert.equal(storm.water.farmClockDebug().townMaterializations,prior.townMaterializations,'save does not materialize logical pools');
  assert.equal(storm.town[20][20].water,0,'save leaves the unobserved grid untouched');
  const loaded=fixture();loaded.water.invalidateTownHydrology();
  assert.equal(loaded.water.restoreTownHydrology(snapshot),true);
  loaded.water.resetFarmClock(100);
  assert.equal(loaded.water.isTownFloodEmergency(),true,'same-hour reload retains flood hysteresis');
  assert.equal(loaded.water.farmClockDebug().townWaterLevel,prior.townWaterLevel);
  assert.equal(loaded.water.farmClockDebug().steps,0,'load does not replay weather');
  storm.water.materializeTownWater();
  assert(Math.abs(storm.town[20][20].water-loaded.town[20][20].water)<=3/4095,'restored grid agrees with arrival projection to quantization precision');
  loaded.reload('river');
  assert.equal(loaded.water.restoreTownHydrology(snapshot),false,'unrelated authored terrain rejects the checkpoint');
  assert.equal(loaded.water.isTownFloodEmergency(),false);
}
