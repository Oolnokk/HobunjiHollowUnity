// Executes js/camera-tile-collision.js (the grid half of the camera boom
// collision extracted from game.js) against a small hand-built grid.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync('docs/js/world-collision.js', 'utf8'), context); // Shared analytical geometry dependency.
vm.runInContext(fs.readFileSync('docs/js/camera-tile-collision.js', 'utf8'), context);
const api = context.window.CameraTileCollision;

const grid = [];
for (let r = 0; r < 3; r++) grid.push(Array.from({ length: 8 }, () => ({ type: 'floor' })));
grid[1][4] = { type: 'rock' }; // Structural wall on the boom's row.
grid[1][2] = { type: 'floor', npcFurnitureCollider: true }; // Furniture footprint: NPC-blocking, not structural.
let area = 'map_i_test_room';
api.init({
  getCurrentArea: () => area,
  npcGridForArea: () => grid,
  isSolid: type => type === 'rock',
  isNpcTileWalkable: (_, c, r) => !!grid[r]?.[c] && grid[r][c].type !== 'rock' && !grid[r][c].npcFurnitureCollider,
  tileSurfaceYInArea: () => 0,
  isBuildingArea: id => id.startsWith('map_i_'),
  interiorWallHeight: () => 1.75,
});

// Full walkability stops at the furniture footprint entered at x = 2.
const hitFurniture = api.distance(0.5, 1, 1.5, 7.5, 1, 1.5);
assert.ok(Math.abs(hitFurniture - 1.5) < 0.02, `furniture footprint blocks the boom at its tile edge (got ${hitFurniture})`);

// Structural-only probes ignore the furniture and stop at the rock wall at x = 4.
const hitWall = api.distance(0.5, 1, 1.5, 7.5, 1, 1.5, true);
assert.ok(Math.abs(hitWall - 3.5) < 0.02, `structural probe passes furniture and stops at the wall (got ${hitWall})`);

// Furniture footprints are only 1.45 tall: a boom passing above them is clear.
assert.equal(api.distance(0.5, 2, 1.5, 3.5, 2, 1.5), null, 'boom above a furniture footprint is unobstructed');

// No grid (e.g. an unloaded area) and degenerate segments report no collision.
area = 'farm';
api.init({ getCurrentArea: () => area, npcGridForArea: () => null });
assert.equal(api.distance(0, 1, 0, 5, 1, 0), null, 'missing grid reports no collision');

// Exact crossings, reverse traversal, height entry within a cell and corner grazing.
const close=(a,b,msg)=>assert.ok(a!==null&&Math.abs(a-b)<1e-9,msg+' got '+a);
area='map_i_test_room';
let walkability=0; // Actual provider calls.
api.init({
  getCurrentArea:()=>area,npcGridForArea:()=>grid,isSolid:t=>t==='rock',
  isNpcTileWalkable:(_,c,r)=>{walkability++;return !!grid[r]?.[c]&&grid[r][c].type!=='rock'&&!grid[r][c].npcFurnitureCollider;},
  tileSurfaceYInArea:()=>0,isBuildingArea:()=>true,interiorWallHeight:()=>1.75,
});
close(api.distance(.5,1,1.5,7.5,1,1.5),1.5,'exact furniture edge');
assert.equal(walkability,3,'one walkability call per cell');
close(api.distance(7.5,1,1.5,.5,1,1.5,true),2.5,'reverse wall entry');
close(api.distance(3.5,3,1.5,4.5,2,1.5,true),Math.SQRT2*.5,'descending boom enters wall boundary');
close(api.distance(4.1,3,1.5,4.9,2,1.5,true),Math.hypot(.8,1)*.4,'descending boom enters wall roof');
close(api.distance(3.5,1,1.5,4,1,1.5,true),.5,'endpoint on wall boundary');
close(api.distance(4.1,1,1.5,4.9,1,1.5,true),0,'origin within wall');
assert.equal(api.distance(NaN,1,1,4,1,1),null,'invalid ray');
const math=context.window.WorldCollision;
let seen=[]; // Actual grid sequence.
math.gridSegmentFirst(.5,.5,2.5,2.5,(x,z)=>{seen.push([x,z]);return null;});
assert.equal(JSON.stringify(seen),JSON.stringify([[0,0],[1,1],[2,2]]),'true corner skips zero-duration side cells');
seen=[];
math.gridSegmentFirst(1,1,0,1,(x,z)=>{seen.push([x,z]);return null;});
assert.equal(JSON.stringify(seen),JSON.stringify([[0,1]]),'negative motion from exact boundary');
assert.ok(math.gridSegmentFirst(.1,.1,2.1,2.1002,(x,z,t)=>x===0&&z===1?t:null)!==null,'thin corner crossing cannot be skipped');
const before=math.performanceCounters();
math.gridSegmentFirst(.5,.5,100.5,.5,()=>null);
assert.equal(math.performanceCounters().gridCells-before.gridCells,101,'long ray visits exact cells without sample cap');
console.log('camera-tile-collision: ok');
