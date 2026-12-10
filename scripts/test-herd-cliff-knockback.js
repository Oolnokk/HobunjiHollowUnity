#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/game.js', 'utf8');
function functions(first, next) {
  const start = source.indexOf('      function ' + first + '(');
  const end = source.indexOf('      function ' + next + '(', start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}

// One incline separates two shelves. Vary the approach height while keeping a
// reachable lower landing behind the wall to exercise the ledge preflight.
const TILE = 32, area = 'map_northern_cliffs';
const grid = Array.from({length: 5}, () => Array.from({length: 12}, () => ({height: 0})));
let shell = () => null;
const window = {
  GridTileAccessors: {getActiveGrid: () => grid, getActiveMinCol: () => 0, getActiveCols: () => 12, getActiveRows: () => 5},
  ZonePlateauMesa: {hasTerrain: () => true, footprintTop: (_area, x, z, radius) => shell(x + radius, z)},
};
const tileAt = (x, y) => grid[Math.floor(y / TILE)]?.[Math.floor(x / TILE)];
const ctx = vm.createContext({
  window, TILE, currentArea: area, player: {}, hostileObjects: [], companionObjects: [], animalObjects: [], corpseObjects: [],
  KNOCKBACK_LEDGE_HEIGHT_EPSILON: .08, KNOCKBACK_LEDGE_LANDING_SEARCH_TILES: 4,
  tileSurfaceYInArea: tile => tile.height,
  activeSurfaceYAtWorld: (x,z) => grid[Math.floor(z)][Math.floor(x)].height,
  tileSpeedAt: (x,y) => tileAt(x,y)?.incline ? null : 1,
  canOccupyAt: (x,y,r) => [x-r,x+r].every(sx => [y-r,y+r].every(sy => tileAt(sx,sy) && !tileAt(sx,sy).incline)),
  knockbackCollisionDescriptorAt: () => ({label: 'Cliff side'}),
  setKnockbackLedgeDebug() {}, _isBuildingArea: () => false,
});
vm.runInContext(fs.readFileSync('docs/js/swept-move.js', 'utf8'), ctx);
ctx.sweptMove = window.SweptMove.sweptMove;
window.SweptMove.init({stepPx: TILE / 4});
vm.runInContext(functions('knockbackLedgeCandidateSurface','beginKnockbackLedgeFall'), ctx);
function shove() {
  const actor = {x: 2.5*TILE, y: 2.5*TILE, _knockbackCollisionImpact: {startX: 2.5*TILE, startY: 2.5*TILE, intendedPx: 4*TILE}};
  const sweep = ctx.sweepKnockbackMotion(actor, 6.5*TILE, actor.y, .32*TILE, 400, 0,
    (x,y) => ctx.canOccupyCreatureGround(x,y,.32*TILE));
  return { actor, sweep };
}
assert.equal(shove().sweep.x, 6.5*TILE, 'full open ground shove');
shell = x => x >= 4 && x < 4.4 ? 2 : null;
assert(!ctx.canOccupyCreatureGround(3.8*TILE, 2.5*TILE,.32*TILE), 'spawn footprint intersects displaced rock on a walkable tile');
assert(shove().sweep.x < 4*TILE, 'fast shove stops at protruding mesh between endpoints');
shell = () => null;
for (const row of grid) {
  row[4].incline = true;
  for (let i=5; i<row.length; i++) row[i].height = -1;
}
grid[1][4].height = 2;
const uphill = shove();
assert(uphill.sweep.blockedX && !uphill.actor._knockbackLedgeAir, 'higher wall blocks even with a lower landing behind it');
grid[1][4].height = 0;
const downhill = shove();
assert(downhill.actor._knockbackLedgeAir && downhill.sweep.x === 6.5*TILE, 'clear downhill shove enters native ledge transit');

// The real sampler must preserve every cardinal probe, including offsets across cell boundaries.
let bucketReads = 0; // Count index lookups to verify the open-ground shortcut.
class CountingMap extends Map {
  get(key) { bucketReads++; return super.get(key); }
}
const mesaContext = {window:{},Map:CountingMap};
vm.runInNewContext(fs.readFileSync('docs/js/zone-plateau-mesa.js','utf8'),mesaContext);
const sample = mesaContext.window.ZonePlateauMesa.makeTerrainHeightSampler([{
  userData:{hobunjiGroundSurface:true},
  geometry:{getAttribute:()=>({array:[0,1,0, 2,3,0, 0,5,2, 2,2,2, 1,4,2, 2,3,0]})},
}]);
for(let x=-.4;x<2.4;x+=.13)for(let z=-.4;z<2.4;z+=.17)for(const radius of [0,.32,.55,1.1]){
  const top = Math.max(...[[x,z],[x-radius,z],[x+radius,z],[x,z-radius],[x,z+radius]].map(([sx,sz])=>sample(sx,sz)??-Infinity));
  assert.equal(sample.footprintTop(x,z,radius),Number.isFinite(top)?top:null);
}
bucketReads=0;
assert.equal(sample.footprintTop(7.5,8.5,.32),null);
assert.equal(bucketReads,1,'an empty footprint within one tile uses a single bucket lookup');
bucketReads=0;
assert.equal(sample.footprintTop(7.9,8.9,.32),null);
assert.equal(bucketReads,3,'an empty footprint near two edges reads only the three touched buckets');
