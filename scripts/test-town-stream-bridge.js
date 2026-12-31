// Run: node scripts/test-town-stream-bridge.js
'use strict';
const assert = require('node:assert/strict'); // Guards the only town stream crossing while preserving the approved map.
const fs = require('node:fs'); // Loads production map data and the real pathfinder module.
const vm = require('node:vm'); // Executes the pathfinder in a lightweight browser-like context.

const map = JSON.parse(fs.readFileSync('docs/config/maps/hobunji_hollow_town.map.json','utf8')); // The live town map.
const workspace = JSON.parse(fs.readFileSync('docs/config/town-workspace-v1.json','utf8')); // The editor's authoritative town representation.
const town = workspace.maps.find(m => m.id === 'map_hobunji_town'); // Paired map entry for every crossing check.
const recipe = JSON.parse(fs.readFileSync('docs/config/furniture-authored/townStairBridge.json','utf8')); // Exact placed authored bridge.
const index = JSON.parse(fs.readFileSync('docs/config/furniture-authored/index.json','utf8')); // Runtime furniture catalog.
const repaired = ['25,15','26,15','27,15','28,15','23,19','24,19','25,19']; // Seven old path cells that cut across flowing water.
const crossing = ['26,15','27,15','26,16','27,16','25,17','26,17','25,18','26,18','24,19','25,19',
  '25,15','25,16','24,17','24,18','23,19']; // Five additional stream cells are traversable beneath the widened west side.
assert(town, 'Town is missing from the workspace');
assert.equal(Object.keys(map.visualHeights).length,665,'Keep the latest main town elevation map after placing the bridge');
assert.deepEqual(town.visualHeights,map.visualHeights,'Editor must retain the updated town elevations');
const ikmc=map.buildings.find(b=>b.id==='bldg_ikmc_outpost'); // Latest main relocation must survive the bridge cherry-pick.
assert(ikmc&&ikmc.gridX===4&&ikmc.gridZ===40,'Preserve the moved IKMC outpost and its porch footprint');
assert.deepEqual(town.buildings.find(b=>b.id==='bldg_ikmc_outpost'),ikmc,'Runtime and editor must share the relocated outpost');
assert.equal(workspace.maps.length,15,'Unrelated town workspace maps must survive the crossing edit');
const workspaceTiles = new Map(town.tiles.map(t=>[t.c+','+t.r,t])); // Match editor and runtime tile coordinates.
for (const key of repaired) {
  assert.equal(map.tiles[key]?.type,'stream','Old road must be replaced by water at '+key);
  assert.equal(workspaceTiles.get(key)?.type,'stream','Editor must show the same water at '+key);
}
for (const key of crossing) {
  assert.equal(map.visualHeights[key],undefined,'Current main cleared raised terrain beneath the bridge at '+key);
  assert.equal(map.tiles[key]?.type,'stream','Bridge must leave water at '+key);
  assert.equal(map.tiles[key]?.bridgeCrossing,true,'Bridge must mark its deck over water at '+key);
  assert.equal(workspaceTiles.get(key)?.bridgeCrossing,true,'Editor must preserve walkable water flag at '+key);
}
assert.equal(map.tiles['28,15']?.bridgeCrossing,undefined,'Water beside the bridge must remain impassable');
assert.equal(map.tiles['26,19']?.bridgeCrossing,undefined,'Water beyond the wide bridge remains impassable');
for (const key of ['27,14','24,21'])
  assert.equal(map.tiles[key]?.type,'path','Bridge must land on the original path at '+key);
const bridges=map.furniture.filter(entry=>entry.bridgeCrossing); // Other town furniture (e.g. the Watchhouse banners) is unrelated to the stream.
assert.equal(bridges.length,1,'Exactly one authored bridge spans the repaired stream');
assert.deepEqual(town.furniture,map.furniture,'Editor and game must place the same bridge');
const placement=bridges[0]; // Source position, yaw and length used by both renderers and the path test.
assert.equal(placement.key,'townStairBridge');
assert.equal(placement.authoredFurnitureKey,'townStairBridge');
assert.equal(placement.bridgeCrossing,true);
assert.equal(placement.walkableElevation,true,'Characters must stand on the bridge rather than on water');
assert.equal(placement.tileSpanTiles,8);
assert(index.furniture.some(f=>f.key==='townStairBridge'&&f.file==='config/furniture-authored/townStairBridge.json'),
  'Town bridge must be loadable through the shared authored furniture catalog');
assert.equal(recipe.key,'townStairBridge');
assert.equal(recipe.tileSpan.enabled,true);
assert.equal(recipe.tileSpan.axis,'x');
assert.equal(recipe.tileSpan.startTiles,1);
assert.equal(recipe.tileSpan.endTiles,1);
assert.equal(recipe.tileSpan.middleTiles,2);
assert.equal(recipe.tileSpan.totalTiles,8);
assert.deepEqual(recipe.footprint,{w:8,d:3},'Full bridge footprint must be eight by three tiles');
const stairs=recipe.parts.filter(p=>p.name?.includes('staircase')); // Eight rigid authored steps in one-tile-long flights.
const deck=recipe.parts.find(p=>p.name?.includes('bridge deck')); // Only this deck and its rails extend over added center tiles.
const rails=recipe.parts.filter(p=>p.name?.includes('Stretchable railing'));
const near=(a,b,label)=>assert.ok(Math.abs(a-b)<1e-5,label+': '+a+' != '+b);
assert.equal(stairs.length,8,'Both flights keep all four original steps');
assert.equal(rails.length,2,'The deck retains both stretchable railings');
assert.equal(deck.tileSpanRole,'stretch');
for(const side of ['start','end']){
  const parts=stairs.filter(p=>p.tileSpanRole===side);
  assert.equal(parts.length,4);
  const min=Math.min(...parts.map(p=>p.transform.x-p.transform.sx/2));
  const max=Math.max(...parts.map(p=>p.transform.x+p.transform.sx/2));
  near(max-min,1,'Four rigid '+side+' steps occupy one tile in the travel direction');
  assert(parts.every(p=>Math.abs(p.transform.sz-2.8001)<.0001),'Each full stair flight spans three tiles in width');
  assert(parts.every(p=>Math.abs(p.transform.z-.502)<.0001),'Stair tread width expands west instead of moving the eastern edge');
  assert(parts.every(p=>Math.abs(p.transform.sx-.25)<.0001),'All four steps are scaled, not removed');
  assert(parts.every(p=>p.walkableElevation===true),'Stair treads must participate in physical bridge support');
}
assert.equal(deck.walkableElevation,true,'The deck, not the railing, is physical ground');
assert(recipe.parts.filter(p=>p.walkableElevation).every(p=>p.tileSpanRole!=='none'),'Every support part belongs to the authored span');
assert(rails.every(p=>p.walkableElevation!==true),'Railings cannot become a raised invisible floor');
const railParts=recipe.parts.filter(p=>p.railingCollision===true); // Fine collision comes only from the visible posts and rails.
assert.equal(railParts.length,6,'All four posts and both stretchable rails are the exact physical blockers');
assert(railParts.every(p=>!p.walkableElevation),'No collision rail can become the raised walking floor');
assert.equal(railParts.filter(p=>p.transform.z<0).length,3,'Eastern rail has one beam and two posts');
assert(railParts.filter(p=>p.transform.z<0).every(p=>p.transform.z===-.8023),
  'Easternmost rail remains in its original world position while the bridge widens westward');
assert(railParts.filter(p=>p.transform.z>0).every(p=>p.transform.z>1.8),
  'Western rail and posts move outward with the added width');
assert.equal(deck.transform.z,.502,'Deck center shifts west by half a tile');
assert.equal(deck.transform.sz,2.8001,'Deck covers three tiles without rescaling its longitudinal span');
const start=recipe.parts.find(p=>p.id===deck.tileSpanRoots.start.partId);
const end=recipe.parts.find(p=>p.id===deck.tileSpanRoots.end.partId);
assert(start&&end,'Both deck roots must resolve');
near(start.transform.x+start.transform.sx/2,-1,'Start staircase meets base-length deck');
near(end.transform.x-end.transform.sx/2,1,'End staircase meets base-length deck');
const delta=(placement.tileSpanTiles-recipe.tileSpan.startTiles-recipe.tileSpan.endTiles-recipe.tileSpan.middleTiles)*recipe.tileSpan.tileSize;
near(delta,4,'The middle adds four tiles without changing the stairs');
near(start.transform.x-delta/2+start.transform.sx/2,-3,'Start staircase joins extended deck');
near(end.transform.x+delta/2-end.transform.sx/2,3,'End staircase joins extended deck');

const yaw=placement.rotY*Math.PI/180, cx=placement.col+.5+(placement.postX||0), cz=placement.row+.5+(placement.postZ||0); // Rotated bridge center in actual tile world space.
const cos=Math.cos(yaw),sin=Math.sin(yaw); // THREE Y rotation maps local +X to (cos, -sin) in world XZ.
function worldAt(x,z=0) { return {x:cx+x*cos+z*sin,z:cz-x*sin+z*cos}; }
for(const [x,key] of [[-4,'27,14'],[4,'24,21']]) {
  const point=worldAt(x);
  const [col,row]=key.split(',').map(Number);
  assert(Math.hypot(point.x-(col+.5),point.z-(row+.5))<.7,
    'Bridge stair landing '+x+' must reach existing path tile '+key);
}
for(const key of crossing) {
  const [col,row]=key.split(',').map(Number),dx=col+.5-cx,dz=row+.5-cz;
  const localX=dx*cos-dz*sin,localZ=dx*sin+dz*cos;
  assert(Math.abs(localX)<=4.01&&localZ>=-.91&&localZ<=1.91,'Walkable crossing tile must lie under the actual rotated 3-wide bridge: '+key);
}
// Terrain crossing stays connected as a water body: the river is not replaced by an invisible road surface.
const water=(col,row)=>map.tiles[col+','+row]?.type==='stream';
const queue=[[24,15]],visited=new Set(['24,15']); // River-side upstream and downstream check points.
for(let i=0;i<queue.length;i++){
  const [col,row]=queue[i];
  for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const x=col+dc,z=row+dr,k=x+','+z;
    if(x<20||x>34||z<13||z>23||visited.has(k)||!water(x,z))continue;
    visited.add(k);queue.push([x,z]);
  }
}
assert(visited.has('29,16'),'The stream remains continuous across the former road cut');

// End-to-end NPC crossing through the live town-grid construction, not a
// hand-built grid: game.js once dropped bridgeCrossing while converting the
// authored map into layout tiles and again stamping townGrid, so the deck
// tiles stayed plain stream, the route graph lost its bridge edge, A*
// returned no crossing at all, and NPCs stalled at the steps. Execute the
// shipped conversion helpers (extracted like test-walkable-physical-grounding)
// for both authored shapes, then the real pathfinder, route graph, rail
// blockers and elevation owner over that grid.
const gameSource=fs.readFileSync('docs/game.js','utf8');
function extractFn(start,end){
  const first=gameSource.indexOf(start), last=gameSource.indexOf(end,first+start.length);
  assert(first>=0&&last>first,'missing production function: '+start);
  return gameSource.slice(first,last);
}
const townTiles=new Function('window','TileType',
  extractFn('      function townLayoutTilesFromMap(','      async function _loadTownFromWorkspace(')+
  '\nreturn {townLayoutTilesFromMap,stampTownGridTiles};')({},{GRASS:'grass'});
function liveTownGrid(townMap){
  const layoutTiles=townTiles.townLayoutTilesFromMap(townMap); // Authored map -> layout tiles, as _loadTownFromWorkspace does.
  const grid=Array.from({length:map.rows},()=>Array.from({length:map.cols},()=>({type:'grass',water:0,crop:''})));
  townTiles.stampTownGridTiles(grid,layoutTiles); // Layout tiles -> live townGrid, as initTownTravel does.
  return grid;
}
for(const [label,townMap] of [['map file',map],['workspace',town]]){
  const g=liveTownGrid(townMap);
  for(const key of crossing){const [c,r]=key.split(',').map(Number);
    assert.equal(g[r][c].bridgeCrossing,true,label+': live town grid keeps bridgeCrossing at '+key);}
  assert.equal(g[15][28].bridgeCrossing,undefined,label+': exposed stream beside the bridge stays unflagged');
  assert.equal(g[14][27].type,'path',label+': north landing survives conversion');
  assert.equal(g[21][24].type,'path',label+': south landing survives conversion');
}
const grid=liveTownGrid(map);

// Real elevation owner + rail blockers from the authored recipe/placement.
// Only THREE is faked (box math); tile-span deformation mirrors
// js/furniture-tile-span.js (ends translate rigidly, stretch parts lengthen).
class Vector3{
  constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
  applyMatrix4(m){const e=m.elements,x=this.x,y=this.y,z=this.z;
    this.x=e[0]*x+e[4]*y+e[8]*z+e[12];this.y=e[1]*x+e[5]*y+e[9]*z+e[13];this.z=e[2]*x+e[6]*y+e[10]*z+e[14];return this;}
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
}
class Box3{
  setFromObject(obj){this.makeEmpty();for(const o of obj.__meshes||[obj])this.expandByObject(o);return this;}
  expandByObject(mesh){const b=mesh.geometry.boundingBox;
    for(const x of [b.min.x,b.max.x])for(const y of [b.min.y,b.max.y])for(const z of [b.min.z,b.max.z]){
      const v=new Vector3(x,y,z).applyMatrix4(mesh.matrixWorld);
      this.min.x=Math.min(this.min.x,v.x);this.min.y=Math.min(this.min.y,v.y);this.min.z=Math.min(this.min.z,v.z);
      this.max.x=Math.max(this.max.x,v.x);this.max.y=Math.max(this.max.y,v.y);this.max.z=Math.max(this.max.z,v.z);}
    return this;}
  makeEmpty(){this.min={x:Infinity,y:Infinity,z:Infinity};this.max={x:-Infinity,y:-Infinity,z:-Infinity};return this;}
  isEmpty(){return this.max.x<this.min.x;}
}
const scene={};
const groupMatrix={elements:[cos,0,-sin,0,0,1,0,0,sin,0,cos,0,cx,0,cz,1]}; // Placement yaw/centre computed above.
const meshById=new Map();
for(const part of recipe.parts){
  const t={...part.transform};
  if(part.tileSpanRole==='start')t.x-=delta/2;
  else if(part.tileSpanRole==='end')t.x+=delta/2;
  else if(part.tileSpanRole==='stretch')t.sx+=delta;
  meshById.set(part.id,{isMesh:true,parent:null,userData:{authoredPart:part},matrixWorld:groupMatrix,
    geometry:{boundingBox:{min:{x:t.x-t.sx/2,y:t.y-t.sy/2,z:t.z-t.sz/2},max:{x:t.x+t.sx/2,y:t.y+t.sy/2,z:t.z+t.sz/2}},computeBoundingBox(){}}});
}
const bridgeGroup={parent:scene,__meshes:[...meshById.values()],
  userData:{meshById,townBridgeCrossing:true},updateWorldMatrix(){},
  getWorldPosition(v){return v.set(cx,0,cz);}};
for(const mesh of meshById.values())mesh.parent=bridgeGroup;
const context={console,Math,Number,String,Object,Array,JSON,Map,Set,Promise,Date,performance,
  location:{search:'',pathname:'/docs/index.html'},
  document:{readyState:'complete',getElementById(){return null;}},
  window:{THREE:{Vector3,Box3},
    PlayerBodyTransformComposer:{clearChannel(){},getVisualRoots(){return[];},getPlayerMesh(){return null;}},
    HobunjiTownSubtleElevation:{sampleHeightAt(){return 0;}},
    GridTileAccessors:{getActiveScene(){return scene;}},
    PlayerJump:{config:{maxStepUp:.25}}}};
context.window.window=context.window;
context.THREE=context.window.THREE;
context.globalThis=context;
for(const file of ['docs/js/area-footprint-blockers.js','docs/js/town-player-body-elevation-bridge.js',
    'docs/js/npc-pathfinding.js','docs/js/npc-route-graph.js'])
  vm.runInNewContext(fs.readFileSync(file,'utf8'),context,{filename:file});
const elev=context.window.HobunjiWalkableElevation, PF=context.window.NpcPathfinding;
assert(elev.registerObject(bridgeGroup,{id:'bridge',kind:'furniture',area:'town'}),'bridge support registers');
assert.equal(elev.registerFurnitureRails(bridgeGroup),6,'all six authored rail parts register as blockers');
const buildingTiles=new Set(); // Authored building footprints; none touch the bridge, they only bound cross-town routes.
for(const b of map.buildings)for(let r=b.gridZ;r<b.gridZ+(b.footprintD||1);r++)
  for(let c=b.gridX;c<b.gridX+(b.footprintW||1);c++)buildingTiles.add(c+','+r);
PF.init({
  TileType:{TRENCH:'trench',RIVER:'river',STREAM:'stream',RAMP:'ramp'},
  npcGridForArea:()=>grid,isBuildingArea:()=>false,isZoneArea:()=>false,
  isSolid:t=>t==='rock'||t==='shrub', // game.js isSolid; water is rejected separately by the pathfinder.
  npcMovementConfig:()=>({collisionRadiusTiles:.22,beelineSampleStepTiles:.25}),
  isTownBuildingCollisionTile:(c,r)=>buildingTiles.has(c+','+r),
  // The authored bridge never joins FurnitureTableSystem (town-zone-buildings
  // authored branch) and walkableElevation placements are non-solid there;
  // its real movement blockers are the rails registered above.
  furnitureOnlyBlocksMovementAt:()=>false,
  npcSeatTransformForTarget:()=>null,getCurrentArea:()=>'town',
  npcSurfaceY:(area,c,r)=>elev.npcSurfaceYAt(c+.5,r+.5,0,area),
  tileSurfaceYInArea:()=>0,
});
assert(PF.isNpcTileWalkable('town',26,15),'NPCs can walk over the actual bridge tile');
assert(PF.isNpcTileWalkable('town',25,19),'NPCs can leave the far bridge end');
assert(!PF.isNpcTileWalkable('town',28,15),'NPCs cannot walk off the bridge into exposed stream');
assert(!PF.isNpcTileWalkable('farm',26,15),'Bridge metadata never makes farm water passable');
// Authored Route 1 hops straight across the bridge; its edge must survive
// route-graph construction with the live grid and rails registered.
const routes=context.window.NpcRouteGraph.normalizeRoutes(map.routes.map(r=>({...r,area:'town'})),[],a=>a);
const graph=context.window.NpcRouteGraph.buildRouteGraph(routes,PF.isNpcTileWalkable);
assert(graph.nodes.get('town:24,21').edges.has('town:27,14'),'route graph keeps the south-to-north bridge edge');
assert(graph.nodes.get('town:27,14').edges.has('town:24,21'),'route graph keeps the north-to-south bridge edge');
// A* crossings: landings both ways, a cross-town schedule trip, off-centre approaches.
for(const [label,fx,fz,tc,tr] of [
  ['north landing to south landing',27.5,14.5,24,21],
  ['south landing to north landing',24.5,21.5,27,14],
  ['north home station to south market station',24.5,10.5,27,29],
  ['south market station to north home station',27.5,29.5,24,10],
  ['off-centre north approach',26.5,14.5,24,21],
  ['off-centre south approach',23.5,20.5,27,14],
]){
  const path=PF.findNpcPath('town',fx,fz,tc,tr,{padding:16,maxNodes:4000});
  assert(path?.length,label+': A* finds a crossing');
  assert(path.some(n=>grid[n.row][n.col].bridgeCrossing),label+': A* path actually uses the bridge deck tiles');
}
// Simulated walker: real collision-decorated moveToward following the grid
// path, footing through the real npcSurfaceYAt step-up ceiling with game.js's
// tracked-footing rule. Must arrive (not stall at the steps) and stand on deck.
function simulateCrossing(label,sx,sz,tc,tr){
  const walker={area:'town',state:'idle',rec:{id:'bridge-test'},
    root:{position:{x:sx,y:0,z:sz,set(x,y,z){this.x=x;this.y=y;this.z=z;}},parent:scene,visible:true},
    moveToward(tx,tz,dt){const dx=tx-this.root.position.x,dz=tz-this.root.position.z,d=Math.hypot(dx,dz);
      if(d<=Math.max(.001,1.25*dt)){this.root.position.x=tx;this.root.position.z=tz;return true;}
      this.root.position.x+=dx/d*1.25*dt;this.root.position.z+=dz/d*1.25*dt;return false;},
    _tryStartGridPath(){return false;},applyFacingDeadzone(){}};
  PF.decorateWalkerCollision(walker);
  assert(walker._tryStartGridPath({c:tc,r:tr,routeId:null}),label+': grid path starts');
  let path=walker._gridPath,maxFootY=0,stuckFor=0,lastX=sx,lastZ=sz;
  for(let t=0;t<120&&path.length;t+=1/60){
    const hop=path[0];
    const arrived=walker.moveToward(hop.col+.5,hop.row+.5,1/60);
    if(walker._gridPath&&walker._gridPath!==path)path=walker._gridPath; // Stuck-replan replacement.
    else if(arrived)path.shift();
    const {x,z}=walker.root.position;
    const near=walker._npcFootingArea==='town'&&Number.isFinite(walker._npcFootingY)
      &&Math.hypot(x-walker._npcFootingX,z-walker._npcFootingZ)<=1;
    const y=elev.npcSurfaceYAt(x,z,0,'town',near?walker._npcFootingY:undefined);
    walker._npcFootingY=y;walker._npcFootingX=x;walker._npcFootingZ=z;walker._npcFootingArea='town';
    maxFootY=Math.max(maxFootY,y);
    stuckFor=Math.hypot(x-lastX,z-lastZ)<1e-9?stuckFor+1/60:0;
    lastX=x;lastZ=z;
    assert(stuckFor<5,label+': walker must not stall at the bridge steps ('+x.toFixed(2)+','+z.toFixed(2)+')');
  }
  assert.equal(path.length,0,label+': walker arrives across the bridge');
  assert(maxFootY>.5,label+': walker footing rises onto the deck (max '+maxFootY.toFixed(3)+')');
}
simulateCrossing('north to south',27.5,14.5,24,21);
simulateCrossing('south to north',24.5,21.5,27,14);
simulateCrossing('off-centre south approach',23.5,20.5,27,14);
simulateCrossing('cross-town schedule trip',24.5,10.5,27,29);

const runtime=fs.readFileSync('docs/js/town-zone-buildings.js','utf8'); // Async town spawn uses exactly the authored tile-span furniture.
const editor=fs.readFileSync('docs/tools/map-editor/index.html','utf8'); // Editor 2D and 3D reflect the in-game bridge.
assert(runtime.includes('window.AuthoredFurniture.load(key)'),'Town must load authored bridge data');
assert(runtime.includes('window.AuthoredFurniture.setTileSpan?.(group, f.tileSpanTiles)'),'Town must resize the middle at placement');
assert(runtime.includes('window.HobunjiWalkableElevation?.refreshFurniture?.()'),'Town must register new walkable bridge after asynchronous spawn');
assert(runtime.includes('registerFurnitureRails?.(group)'),'Town must install the fine rail collision after final placement');
assert(runtime.includes('unregisterFurnitureRails?.(mesh)'),'Town rebuild must remove stale rail blockers');
const elevation = fs.readFileSync('docs/js/town-player-body-elevation-bridge.js','utf8'); // The same existing elevation engine handles true angled bridge bounds.
assert(elevation.includes('containsBridgeFootprint(surface, x, z)'), 'Players cannot stand on water outside the diagonally rotated deck');
assert(elevation.includes('object.userData?.townBridgeCrossing'), 'Exact support is opt-in only for bridge furniture');
assert(editor.includes("townStairBridge: { icon:'🌉'"),'Map Editor must preserve and select the mapped bridge');
assert(editor.includes('ctx.fillRect(-4*z,-z,8*z,3*z)') && editor.includes('ctx.strokeRect(-4*z,-z,8*z,3*z)'),
  'Map Editor 2D must show the widened 8×3 bridge with its eastern edge in the old location');
assert(!editor.includes('ctx.fillRect(-4*z,-z,8*z,2*z)'),
  'Map Editor cannot keep drawing the previous 8×2 bridge footprint');
assert(editor.includes('window.AuthoredFurniture.load(record.authoredFurnitureKey)'),'Map Editor 3D must render actual authored geometry');
console.log('Town stream bridge: continuous water, 8×3 rotated crossing, fixed east rail, rigid stairs, editor, live-grid conversion and end-to-end NPC crossings passed.');
