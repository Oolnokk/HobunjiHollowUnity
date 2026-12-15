const assert = require('node:assert/strict');
const terrain = require('../docs/js/terrain-preview.js');
const settings = { height: 0.42, weatherFollowsTerrain: false, excludeSnowSlush: true };
const index = terrain.compileLocaleElevation([{ footprint: {x: 3, y: 4, w: 1, h: 1}, subtleElevation: settings }], 12, 12);
assert.equal(index.size, 1);
assert.equal(index.get(4*12+3).excludeSnowSlush, true);
assert.equal(terrain.sampleLocaleElevation(index,12,12,3.5,4.5),0.42);
assert.equal(terrain.sampleLocaleElevation(index,12,12,3,4.5),0);
assert.equal(terrain.sampleLocaleElevation(index,12,12,4,4.5),0);
assert.equal(terrain.sampleLocaleElevation(index,12,12,2.9,4.5),0);
assert.equal(terrain.compileLocaleElevation([{x:1,y:1,w:2,h:2}],12,12).size,0);
const follow = terrain.compileLocaleElevation([{x:0,y:0,w:2,h:2,subtleElevation:{height:.3,weatherFollowsTerrain:true}}],12,12);
assert.equal(follow.size,4);
assert.equal(terrain.sampleLocaleElevation(follow,12,12,1,1),.3);
assert.equal(follow.get(0).weatherFollowsTerrain,true);
assert.equal(follow.get(0).excludeSnowSlush,false);
assert.equal(terrain.normalizeLocaleElevation({height:Infinity}).height,0);
assert.equal(terrain.normalizeLocaleElevation({height:-1}).height,0);
console.log('locale subtle elevation: passed');

// The broad summit supports the basin and never extends outside.
assert.equal(terrain.sampleLocaleElevation(index,12,12,3.25,4.5),0.42);
assert.equal(terrain.sampleLocaleElevation(index,12,12,3.125,4.5),0.21);
const overlap=terrain.compileLocaleElevation([
  {x:1,y:1,w:1,h:1,subtleElevation:{height:.4}},
  {x:1,y:1,w:1,h:1,subtleElevation:{excludeSnowSlush:true}}
],12,12);
assert.equal(overlap.get(13).height,.4);
assert.equal(overlap.get(13).excludeSnowSlush,true);
const generator=require('../docs/js/wilderness-map-generator.js');
const ws={rootTotems:[{id:'checkpoint',x:4,y:5,pathAnchor:{x:5,y:5}}],localeInstances:[{localeId:'other'}]};
const authored={name:'Life Totem',placement:{subtleElevation:{height:.31,excludeSnowSlush:true}}};
generator.withLifeTotemLocales(ws,'zone',authored);
ws.rootTotems[0].x=7;
generator.withLifeTotemLocales(ws,'zone');
assert.equal(ws.localeInstances.length,2);
assert.deepEqual(ws.localeInstances[1].footprint,{x:6,y:4,w:3,h:3});
assert.equal(ws.localeInstances[1].x,7);
assert.equal(ws.localeInstances[1].y,5);
assert.equal(ws.localeInstances[1].w,1); // The marker/furniture is still one tile.
const hillIndex=terrain.compileLocaleElevation(ws.localeInstances,12,12);
assert.equal(hillIndex.size,9);
assert.equal(terrain.sampleLocaleElevation(hillIndex,12,12,7.5,5.5),.31);
assert.equal(terrain.sampleLocaleElevation(hillIndex,12,12,6,5.5),0);
assert.equal(terrain.sampleLocaleElevation(hillIndex,12,12,9,5.5),0);
assert.ok([...hillIndex.values()].every(tile=>tile.excludeSnowSlush));
assert.ok(terrain.sampleLocaleElevation(hillIndex,12,12,6.5,5.5)>0);
assert.equal(ws.localeInstances[1].subtleElevation.height,.31);
assert.equal(ws.rootTotems[0].pathAnchor.x,5);

// Exercise the actual live ground sampler, not just the hill's standalone math.
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync(require('node:path').join(__dirname,'../docs/game.js'),'utf8');
const samplerStart = game.indexOf('      function tileSurfaceYInArea(');
const samplerEnd = game.indexOf('      // Runtime counterpart to TerrainPreview',samplerStart);
assert.ok(samplerStart >= 0 && samplerEnd > samplerStart);
const tileTypes = { GRASS:'grass', ROCK:'rock', RAMP:'ramp' };
const grid = Array.from({length:12},()=>Array.from({length:12},()=>({type:'grass',elevTier:2})));
grid[5][7] = {type:'rock',rockKind:'rootTotem',elevTier:2};
grid[5][6] = {type:'rock',rockKind:'ore',elevTier:2};
const layout = {cols:12,rows:12,localeElevationIndex:hillIndex};
const sampler = vm.runInNewContext(game.slice(samplerStart,samplerEnd)+'\n({tileSurfaceYInArea,surfaceYAtWorld})', {
  TileType:tileTypes, NORMAL_TOP:0, PLATEAU_UNIT:1,
  tileSurfaceY:type=>type==='rock'?.75:0,
  _zoneScenes:new Map(), _zoneLayouts:new Map([['zone',layout]]),
  window:{TerrainPreview:terrain},
});
// The rock marker has no mound; preserve plateau and the exact hill sample once.
assert.equal(sampler.surfaceYAtWorld('zone',7.5,5.5,grid),2.31);
assert.equal(sampler.tileSurfaceYInArea(grid[5][6],'zone'),2.75);
assert.equal(sampler.tileSurfaceYInArea({type:'grass',elevTier:2},'zone'),2);
assert.equal(sampler.tileSurfaceYInArea({type:'ramp',rampElevation:1.5},'zone'),1.5);
assert.equal(sampler.tileSurfaceYInArea({type:'rock',rockKind:'rootTotem',surfaceY:4},'zone'),4);
console.log('root totem live surface grounding: passed');
