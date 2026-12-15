'use strict';

const assert = require('node:assert/strict'); // Boundary, material, and height contracts exercised against their actual owners.
const fs = require('node:fs'); // Loads the browser renderer into an isolated context.
const vm = require('node:vm'); // Minimal scene API lets geometry/material assertions run without WebGL.

global.window = global;
require('../docs/js/cavern-sculptor.js');
require('../docs/js/cavern-generator.js');

const original = new Set(); // Wide room and a thin detached branch exercise both rim removal and reachability.
for (let row = 0; row < 9; row++) for (let col = 0; col < 12; col++) original.add(`${col},${row}`);
for (let col = 12; col < 17; col++) original.add(`${col},4`);
const inner = new Set(original); // The sculptor edits its claimed floor before generating the real boundary mesh.
const doorway = [[4, 8], [5, 8], [6, 8]]; // The exterior threshold is the only opening through the protected rim.
const rim = CavernSculptor.reserveOuterRim(inner, doorway); // Real inset operation, rather than a duplicate test implementation.
assert(inner.has('5,8') && inner.has('5,7'), 'the entrance stays connected to the interior');
assert(rim.has('0,4') && rim.has('11,3') && rim.has('16,4'), 'perimeter and severed thin branches become rock');
for (const key of rim) assert(!inner.has(key), 'solid rim cannot also be walkable');
for (const key of inner) {
  if (doorway.some(tile => tile.join(',') === key)) continue;
  const [col, row] = key.split(',').map(Number); // Inner cells must have an original cave tile in every cardinal direction.
  for (const [dc, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) assert(original.has(`${col+dc},${row+dr}`), 'the original outermost cells are all reserved');
}

const generated = CavernGenerator.generateCavernFloor('rim-integration-10', { fast:true }); // Full SDF generation must carry the reserved boundary into runtime data.
const floorKeys = new Set(generated.floor.map(tile => tile.join(','))); // Shared collision/placement membership used below.
assert(generated.outerRimTiles.length > 20 && generated.floor.length > 80);
const mouthCells = generated.mesh.exteriorMouth.footprint;
assert.equal(mouthCells.length,24,'the six-tile entrance reserves four full rows of visual-only exterior vestibule');
assert(mouthCells.every(tile=>!floorKeys.has(tile.join(','))),'the carved exterior vestibule never becomes playable');
for (const seed of ['audit-exit-1','audit-exit-2','audit-exit-3']) {
  const cave = CavernGenerator.generateCavernFloor(seed,{fast:true,cache:false});
  const keys = new Set(cave.floor.map(tile=>tile.join(',')));
  const mouth = cave.mesh.exteriorMouth;
  assert(mouth.tiles.length>0 && mouth.footprint.length===24,seed+' has a complete reserved exit locale');
  assert(mouth.footprint.every(tile=>!keys.has(tile.join(','))),seed+' does not claim the visual exit footprint');
  assert.equal(cave.disconnectedFloorTilesRemoved,0,seed+' retains entrance connectivity');
  for (let dc=0;dc<2;dc++) for(let dr=0;dr<2;dr++) assert(keys.has((cave.nestCol+dc)+','+(cave.nestRow+dr)),seed+' keeps a valid nest');
}
for (const tile of generated.outerRimTiles) assert(!floorKeys.has(tile.join(',')));
assert.equal(CavernGenerator.entranceConnectedFloor(generated.floor, generated.exitCol, generated.exitRow).removed, 0);
for (let dc=0; dc<2; dc++) for (let dr=0; dr<2; dr++) assert(floorKeys.has(`${generated.nestCol+dc},${generated.nestRow+dr}`), 'complete nest stays inside the rim');

// This seed once lost almost its entire cave when a narrow throat was consumed by the rim.
global.WildlifeSpawn={denCavernZoneOf:()=> 'test-zone',denSpeciesFor:()=> 'gar-wolf',denTurnoverStateForCavern:()=>null};
CavernGenerator.init({EXTERIOR_ZONES:{'test-zone':{packSpecies:['gar-wolf']}},DEN_MOTHER_DEFS:{'gar-wolf':{creatureKey:'gar-wolf-den-mother'}}});
require('../docs/js/cave-site-system.js');
const caveMap=CavernGenerator.synthesizeCavernMapData('rim-integration-10'); // Reuses the real carve above, including collision and native placement generation.
const plainTopY=Math.max(...caveMap.mesh.positions.filter((_,i)=>i%3===1)); // Every procedural cave is now carved at the tall height, ruin or not.
assert(plainTopY > 3 && plainTopY < 4.5,`ordinary caves are carved at 60% of the full 2.5x height (${plainTopY})`);
const nearestAbove=(mesh,x,z,fromY)=>{ // Closest shell surface above a point, and whether it faces up (rock below) or down (air below).
  const P=mesh.positions,I=mesh.indices,hits=[];
  for(let i=0;i<I.length;i+=3){const a=I[i]*3,b=I[i+1]*3,c=I[i+2]*3;const den=(P[b+2]-P[c+2])*(P[a]-P[c])+(P[c]-P[b])*(P[a+2]-P[c+2]);if(Math.abs(den)<1e-12)continue;
    const wa=((P[b+2]-P[c+2])*(x-P[c])+(P[c]-P[b])*(z-P[c+2]))/den,wb=((P[c+2]-P[a+2])*(x-P[c])+(P[a]-P[c])*(z-P[c+2]))/den,wc=1-wa-wb;if(wa<0||wb<0||wc<0)continue;
    const y=wa*P[a+1]+wb*P[b+1]+wc*P[c+1];if(y>fromY)hits.push({y,up:(P[b+2]-P[a+2])*(P[c]-P[a])-(P[b]-P[a])*(P[c+2]-P[a+2])>0});}
  hits.sort((p,q)=>p.y-q.y||p.up-q.up);
  if(!hits.length)return null;
  // A folded face just under the roof (downward roof within 0.3 above it) is covered by that roof, not rock.
  if(hits[0].up){const roof=hits.find(hit=>!hit.up&&hit.y-hits[0].y<.3);if(roof)return roof;}
  return hits[0];
};
const assertRoofed=(map,label)=>{ // Each walkable tile sits under the faceted roof, never an open shaft.
  const vault=map.mesh.vaultCeiling;
  assert(vault && vault.topY > vault.startY && vault.startY > 1.5,`${label} carves a faceted roof above full-height walls`);
  for(const [col,row] of map.floor){
    const hit=nearestAbove(map.mesh,col+.5,row+.5,1);
    assert(hit && !hit.up,`${label} tile ${col},${row} has a roof over open air`);
  }
  // Low-poly roof: downward faces in the roof band lie on a limited set of
  // shared flat planes (so the stretch mapper finds large surfaces), not a smooth curve.
  const P=map.mesh.positions,I=map.mesh.indices,planes=new Map(); let roofArea=0;
  for(let i=0;i<I.length;i+=3){const a=I[i]*3,b=I[i+1]*3,c=I[i+2]*3;
    if(Math.min(P[a+1],P[b+1],P[c+1])<vault.startY-.2)continue;
    const ux=P[b]-P[a],uy=P[b+1]-P[a+1],uz=P[b+2]-P[a+2],vx=P[c]-P[a],vy=P[c+1]-P[a+1],vz=P[c+2]-P[a+2];
    const nx=uy*vz-uz*vy,ny=uz*vx-ux*vz,nz=ux*vy-uy*vx,l=Math.hypot(nx,ny,nz);if(l<1e-9||ny/l>-.3)continue;
    const n=[nx/l,ny/l,nz/l],d=n[0]*P[a]+n[1]*P[a+1]+n[2]*P[a+2],key=[...n,d].map(v=>Math.round(v*50)).join(',');
    planes.set(key,(planes.get(key)||0)+l/2);roofArea+=l/2;}
  const facets=[...planes.values()].filter(area=>area>=2);
  assert(facets.length>=10,`${label} roof has many flat facets (${facets.length})`);
  assert(facets.reduce((sum,area)=>sum+area,0)>=roofArea*.6,`${label} most roof area lies on shared flat facets`);
  assert.equal(CavernGenerator.rockCoveredFloorTiles(map.floor,map.mesh,new Set([`${map.exitCol},${map.exitRow}`])).size,0,`${label} has no walkable tile inside rendered rock`);
};
require('../docs/js/cavern-entrance-light.js');
const assertDaylightMouth = map => {
  const exit = map.exits.find(record => !record.targetMap);
  const keys = new Set(exit.tiles.map(tile=>tile.join(',')));
  const mouth = CavernEntranceLight.__test.mouthBounds(keys,map,(c,r)=>map.floorSurfaceByTile[c+','+r]);
  assert(mouth && mouth.z > map.exitRow+1.2 && mouth.z < map.exitRow+1.4,'mouth must seal the throat of the generated south vestibule rather than sit on the floor');
  const x=map.exitCol+.5, y=(map.floorSurfaceByTile[map.exitCol+','+map.exitRow]||0)+1, startZ=map.exitRow+.5;
  assert(Math.abs(x-mouth.x)<mouth.width/2 && Math.abs(y-mouth.y)<mouth.height/2,'daylight mesh covers the actual walkable entrance at eye height');
  // The pane perimeter extends into the rock around the entire transition footprint.
  const carved=map.mesh.exteriorMouth;
  assert(carved?.tiles.length && carved.rockReturns===0,'real sculpted recess has an aperture without artificial return panels');
  const minX=Math.min(...carved.tiles.map(tile=>tile[0])), maxX=Math.max(...carved.tiles.map(tile=>tile[0]))+1;
  const left=mouth.x-mouth.width/2,right=mouth.x+mouth.width/2;
  assert(left<=minX+1e-8 && right>=maxX-1e-8,'daylight pane spans the actual sculpted doorway');
  for(const [c,r] of map.floor) if(r===map.exitRow+1) {
    assert(right<=c+1e-8 || left>=c+1-1e-8,'the recessed pane must not cross adjacent playable floor');
  }
  assert.equal(map.mesh.indices.length,carved.shellIndexCount,'no supplemental wall triangles are added to the sculpted shell');
  assert.equal(map.mesh.positions.length,carved.shellPositionCount,'no supplemental wall vertices are added to the sculpted shell');
  assert(mouth.y-mouth.height/2<(map.floorSurfaceByTile[map.exitCol+','+map.exitRow]||0),'daylight pane embeds below the walkable floor');
  // Intersect the real carved shell with the straight eye-height ray toward the aperture.
  const P=map.mesh.positions,I=map.mesh.indices;
  for(let i=0;i<I.length;i+=3){
    const a=I[i]*3,b=I[i+1]*3,c=I[i+2]*3;
    const den=(P[b+1]-P[c+1])*(P[a]-P[c])+(P[c]-P[b])*(P[a+1]-P[c+1]);
    if(Math.abs(den)<1e-9)continue;
    const wa=((P[b+1]-P[c+1])*(x-P[c])+(P[c]-P[b])*(y-P[c+1]))/den;
    const wb=((P[c+1]-P[a+1])*(x-P[c])+(P[a]-P[c])*(y-P[c+1]))/den,wc=1-wa-wb;
    if(Math.min(wa,wb,wc)<-1e-8)continue;
    const z=wa*P[a+2]+wb*P[b+2]+wc*P[c+2];
    assert(!(z>startZ+1e-5&&z<mouth.z),'carved rock occludes the aperture from the center of the actual exit');
  }
};
assertDaylightMouth(caveMap);
assertRoofed(caveMap,'ordinary cave');
{
  // Real footprint sculpt: a stone exit reserves a short recess outside playable floor and retains a back wall.
  const floor=[];for(let row=2;row<8;row++)for(let col=2;col<8;col++)floor.push([col,row]);
  const map={id:'boundary-stone-exit-regression',cols:12,rows:12,floor,exitCol:4,exitRow:7,
    exits:[{id:'den_exit',tiles:[[4,7]],puzzleCaveStoneExit:true}],
    puzzleCaveExitWall:{col:4,row:7,side:'south',dx:0,dz:1}};
  CavernGenerator.expandCavernMapData(map,[],()=>.5);
  assert.deepEqual(map.mesh.puzzleExitRecess,[[4,8],[4,9]]);
  assert(!map.mesh.exteriorMouth,'closed stone recess must not become a daylight aperture');
  assert(map.floor.some(([c,r])=>c===4&&r===7),'entrance stays on the connected floor');
  assert(map.outerRimTiles.some(([c,r])=>c===4&&r===8),'visual recess remains outside playable collision');
  assert.equal(CavernEntranceLight.__test.mouthBounds(new Set(['4,7']),map,()=>0),null);
}
{
  // Reproduce a nominal exit strip whose last tile opens into another room.
  // The far side of the visual-only vestibule must be rock, not a second
  // way to see behind the window from an adjacent playable tile.
  const shell={positions:[0,-.1,1, 3,2.5,2, 0,2.5,2],indices:[0,1,2]};
  const seal=CavernGenerator.__test.describeExteriorMouth;
  assert.equal(seal(shell,undefined,[],[[0,0]]),shell,'absent entrance metadata preserves the existing exit-footprint fallback');
  const noMouth=seal(shell,[],[],[[0,0]]);
  assert.deepEqual(noMouth.exteriorMouth.tiles,[],'an explicit empty entrance must not invent a fallback aperture');
  assert.equal(noMouth.positions,shell.positions,'an empty opening needs no new geometry');
  const sealed=seal(shell,[[0,0],[1,0],[2,0]],[[0,1],[1,1],[2,1],[0,2],[1,2],[2,2]],[[0,0],[1,0],[2,0],[2,1],[2,2]],'south',[1,0]);
  assert.deepEqual(sealed.exteriorMouth.tiles,[[0,0],[1,0]],'outward walkable tile is not part of the visual opening');
  assert.equal(sealed.exteriorMouth.rockReturns,0,'the facade, not appended rock panels, encloses the vestibule');
  assert.equal(sealed.positions,shell.positions,'metadata generation preserves the original vertex array');
  assert.equal(sealed.indices,shell.indices,'metadata generation preserves the original index array');
  assert.equal(shell.positions.length,9,'sealing must not mutate the cached shell');
  assert.equal(shell.indices.length,3);
  const pane=CavernEntranceLight.__test.mouthBounds(new Set(['0,0','1,0','2,0']),{exits:[{tiles:[[0,0],[1,0],[2,0]]}],floor:[[0,0],[1,0],[2,0],[2,1],[2,2]],mesh:sealed},()=>0);
  assert(pane.x+pane.width/2<=2+1e-8,'no part of the pane crosses the neighboring room');
  assert(pane.x-pane.width/2<0,'the opposite pane edge still embeds into rock');

}
assert(generated.rockCoveredFloorTiles <= generated.floor.length*.03,`walls land on tile edges, so few tiles need the rock-covered collision fallback (${generated.rockCoveredFloorTiles})`);
CaveSiteSystem.__test.sitesByMapId.set(caveMap.id,{mapId:caveMap.id,signature:caveMap.id,zoneId:'test-zone',denId:'den_0',contents:'ruin_entrance',inhabitant:'bandit_hideout'});
CaveSiteSystem.decorateCavernMapData(caveMap.id,caveMap);
assert(caveMap.caveRuinEntrance,'the narrow-throat regression cave must still have room for its requested ruin');
assert.equal(caveMap.cavernCarvedHeightScale,2.5,'the clearance recarve sweeps the probe 2.5x higher');
assert.equal(caveMap.mesh.wallHeightScale,undefined,'ruin height is carved, never stretched from the shorter shell');
assert(Math.max(...caveMap.mesh.positions.filter((_,i)=>i%3===1)) > 6,'the ruin recarve reaches the full 2.5x height');
assertRoofed(caveMap,'ruin cave');
assertDaylightMouth(caveMap); // The clearance recarve must derive its aperture from the newly carved connector.
assert.equal(caveMap.mesh.exteriorMouth.tiles.length,1,'clearance recarve has a one-tile sculpted connector, not the old wide transition');
{ // Tall at the ruin door, about 60% of that far from it.
  const door=caveMap.caveRuinEntrance, roofAt=(col,row)=>nearestAbove(caveMap.mesh,col+.5,row+.5,1).y;
  const byDistance=caveMap.floor.map(([col,row])=>({col,row,d:Math.hypot(col-door.col,row-door.row)}));
  const near=byDistance.filter(t=>t.d<=4), far=byDistance.filter(t=>t.d>=20);
  assert(near.length && far.length,'the test cave has floor both near and far from the door');
  const avg=list=>list.reduce((sum,t)=>sum+roofAt(t.col,t.row),0)/list.length, nearRoof=avg(near), farRoof=avg(far);
  assert(nearRoof > farRoof*1.35,`roof is tall at the door (${nearRoof.toFixed(2)}) and lower far from it (${farRoof.toFixed(2)})`);
}
assert(Math.abs(caveMap.floorSurfaceY) < 0.1,'taller carve keeps the floor at its original height');
for(const [key,y] of Object.entries(caveMap.floorSurfaceByTile)) assert(y <= 0.5,`edge tile ${key} grounds on the floor, not the rock top (${y})`);
const overheadSlabTiles=caveMap.floor.filter(([col,row])=>{ // Downward-facing rock hanging above an open tile's floor.
  const x=col+.5,z=row+.5,P=caveMap.mesh.positions,I=caveMap.mesh.indices; let floorHit=false,slab=false;
  for(let i=0;i<I.length;i+=3){const a=I[i]*3,b=I[i+1]*3,c=I[i+2]*3;const den=(P[b+2]-P[c+2])*(P[a]-P[c])+(P[c]-P[b])*(P[a+2]-P[c+2]);if(Math.abs(den)<1e-12)continue;
    const wa=((P[b+2]-P[c+2])*(x-P[c])+(P[c]-P[b])*(z-P[c+2]))/den,wb=((P[c+2]-P[a+2])*(x-P[c])+(P[a]-P[c])*(z-P[c+2]))/den,wc=1-wa-wb;if(wa<0||wb<0||wc<0)continue;
    const y=wa*P[a+1]+wb*P[b+1]+wc*P[c+1],up=(P[b+2]-P[a+2])*(P[c]-P[a])-(P[b]-P[a])*(P[c+2]-P[a+2])>0;
    if(up&&Math.abs(y)<.1)floorHit=true; else if(!up&&y>.5&&y<caveMap.mesh.vaultCeiling.startY-.3)slab=true;} // The vaulted roof itself is not a slab.
  return floorHit&&slab;
});
assert(overheadSlabTiles.length <= caveMap.floor.length*.02,`taller carve refines every column instead of leaving floating slabs (${overheadSlabTiles.length})`);
assert(caveMap.floor.length > generated.floor.length, 'door berth expands the actual floor');
{ // The approach stays open along the door's axis; only rock-rounded outer corners may become solid.
  const ruin=caveMap.caveRuinEntrance, grounded=cell=>caveMap.floorSurfaceByTile[`${cell.col},${cell.row}`] != null;
  const axis=ruin.clearanceTiles.filter(cell=>ruin.rotY%180===0 ? cell.col===ruin.col : cell.row===ruin.row);
  assert(axis.length>=5 && axis.every(grounded),'every approach cell in front of the door is grounded floor');
  assert(ruin.clearanceTiles.filter(grounded).length >= ruin.clearanceTiles.length*.9,'new approach cells have sampled grounding');
}
assert.equal(CavernGenerator.entranceConnectedFloor(caveMap.floor,caveMap.exitCol,caveMap.exitRow).removed,0,'expansion stays connected to the entrance');
const expandedFloorKeys = new Set(caveMap.floor.map(tile=>tile.join(','))); // Recarved clearances create new placement-safe floor cells.
for(const cell of caveMap.caveRuinEntrance.tunnelTiles) assert(!expandedFloorKeys.has(`${cell.col},${cell.row}`),'the entire rear tunnel stays inside rock');
const colliderKeys=new Set(caveMap.colliders.map(tile=>tile.join(','))); // Runtime collision uses the same protected rim as generation.
for(const tile of caveMap.outerRimTiles) assert(colliderKeys.has(tile.join(',')));
for(const feature of [...caveMap.oreRocks,...(caveMap.caveBanditSpawns||[]),...(caveMap.caveProps||[]).filter(prop=>!prop.embedded)]) assert(expandedFloorKeys.has(`${feature.col},${feature.row}`),'every generated floor feature remains off solid rock');

class Attribute { constructor(array, size) { this.array = new Float32Array(array); this.itemSize = size; } }
class Geometry {
  constructor() { this.attributes = {}; this.userData = {}; }
  setAttribute(key, value) { this.attributes[key] = value; }
  setIndex(value) { this.index = value; }
  computeVertexNormals() {}
}
class Mesh {
  constructor(geometry, material) { this.geometry=geometry; this.material=material; this.isMesh=true; this.userData={}; }
}
class Material { constructor(options) { Object.assign(this, options); } }
const canonical = { color:'wall-rock', map:{ repeat:{set(x,y){this.x=x;this.y=y;}}, offset:{set(){}}, center:{set(){}} } }; // Stand-in for the shared natural-surface material returned by the real game's factory.
const naturalCalls = []; // Both standalone floor and shell must choose the same preset.
const mappingCalls = []; // Verifies delegation to the wall's stretch mapper and patch size.
const three = { BufferGeometry:Geometry, Float32BufferAttribute:Attribute, BufferAttribute:Attribute, Mesh, MeshBasicMaterial:Material, FrontSide:0, ClampToEdgeWrapping:1001, Group:class {} }; // Only APIs used by these two mesh builders are needed.
const context = { console, THREE:three, NaturalSurfaceMaterials:{naturalizeMesh(mesh, family, mode){naturalCalls.push([family,mode]);mesh.material=canonical;}}, HobunjiSurfaceStretchUV:{mapMesh(mesh, options){mappingCalls.push(options);return {mapped:true};}} }; // Runs the production builder with observable material/UV owners.
context.window=context;
vm.runInNewContext(fs.readFileSync('docs/js/interior-scene-builder.js','utf8'), context);
const builder=context.InteriorSceneBuilder; // Actual shared renderer used by game.js.
const raw={positions:[0,-1,0, 1,0,0, 0,2,1],indices:[0,1,2],wallHeightBaseY:0,wallHeightScale:2.5}; // A floor, underside, and wall sample isolate upward-only growth.
const wall=builder.buildCarvedCavernMesh(three,raw);
assert.deepEqual(Array.from(wall.geometry.attributes.position.array),[0,-1,0,1,0,0,0,5,1]);
assert.equal(raw.positions[7],2,'height changes never mutate the cached generated shell');
const normal=builder.buildCarvedCavernMesh(three,{...raw,wallHeightScale:1}); // Ordinary cave height remains unchanged.
assert.equal(normal.geometry.attributes.position.array[7],2);
const floor=builder.buildCavernFloorMesh(three,[[0,0],[1,0]],{'0,0':0,'1,0':0},{wallMaterial:wall.material}); // Gameplay shares the exact material instance rather than approximating its color or lighting.
assert.equal(floor.material,wall.material);
assert.equal(floor.material.map.repeat.x,1);
assert.equal(floor.material.map.wrapS,three.ClampToEdgeWrapping);
assert.equal(floor.userData.naturalSurfaceUvOwner,'HobunjiSurfaceStretchUV');
const standalone=builder.buildCavernFloorMesh(three,[[0,0]],{},{}); // Editor/standalone builds use the same default material path even without a passed wall instance.
assert.equal(standalone.material,canonical);
assert(naturalCalls.every(([family,mode])=>family==='rocks' && mode==='planar-stretch'));
assert(mappingCalls.every(call=>call.maxPatchWorldSize===6));
{ // docs/config/cave-shape.js drives the carved height: a higher minimum re-carves ordinary caves taller.
  global.HobunjiCaveShapeConfig={fullHeightScale:2.5,minHeightFraction:.8,tallRadiusTiles:[6,16]};
  const taller=CavernGenerator.generateCavernFloor('rim-integration-10',{fast:true});
  const tallerTop=Math.max(...taller.mesh.positions.filter((_,i)=>i%3===1));
  assert(tallerTop > plainTopY*1.2,`minHeightFraction 0.8 carves ordinary caves taller (${tallerTop.toFixed(2)} vs ${plainTopY.toFixed(2)})`);
  assert.equal(CavernGenerator.caveShape().base,2,'configured minimum height is 0.8 of 2.5');
  delete global.HobunjiCaveShapeConfig;
}
// Full SDF carve regression: the original 2x sculpt volume was only 1.67x high
// at the puzzle's center after irregular roof facets were applied.
{
  const footprint=[]; // One nine-by-nine challenge room joined to the ordinary-height entrance corridor.
  for(let row=2;row<=14;row++)for(let col=5;col<=7;col++)footprint.push([col,row]);
  for(let row=14;row<=22;row++)for(let col=2;col<=10;col++)footprint.push([col,row]);
  const buildPuzzleShell=tall=>{
    const cave={id:'double-vault-actual-geometry',floor:footprint,exitCol:6,exitRow:2,cols:12,rows:25,mesh:{}};
    if(tall){
      cave.cavernTallTiles=[[6,18]]; // Same height marker that CaveSiteSystem places at the center of a puzzle chamber.
      cave.cavernPuzzleCeilingScale=CavernGenerator.caveShape().base*2.5; // Raised SDF volume supplies real twofold room after low facets.
    }
    return CavernGenerator.expandCavernMapData(cave,[],()=>.5);
  };
  const normal=buildPuzzleShell(false),tall=buildPuzzleShell(true);
  assert.equal(tall.mesh.wallHeightScale,undefined,'the double-height puzzle ceiling is actually carved rather than visually stretched');
  assert(tall.cavernCarvedHeightScale>=normal.cavernCarvedHeightScale*2,'the puzzle sculpt volume more than doubles');
  const heightAt=(map,col,row)=>{
    const hit=nearestAbove(map.mesh,col+.5,row+.5,1);
    assert(hit&&!hit.up,`puzzle geometry ${col},${row} retains a solid vaulted ceiling above playable floor`);
    return hit.y;
  };
  let minRatio=Infinity; // Worst actual roof-to-floor clearance ratio across every one of the 81 challenge tiles.
  for(let row=14;row<=22;row++)for(let col=2;col<=10;col++){
    const baseHeight=heightAt(normal,col,row),raisedHeight=heightAt(tall,col,row);
    const ratio=raisedHeight/baseHeight;
    minRatio=Math.min(minRatio,ratio);
    assert(ratio>=2,`puzzle tile ${col},${row} has only ${ratio.toFixed(2)}x the true ordinary ceiling height`);
  }
  assert(heightAt(tall,6,3)<heightAt(normal,6,3)*1.8,
    'the raised puzzle chamber ceiling tapers back toward ordinary headroom through the entrance tunnel');
  assert.equal(tall.floor.length,normal.floor.length,'vault raising never deletes or adds puzzle floor collision tiles');
  assertRoofed(tall,'double-height puzzle cave');
  // Reuse the actual carved vault above: no second expensive carve for pillars.
  require('../docs/js/cave-tripwire-traps.js');
  const originalShell=tall.mesh; // Cached SDF geometry must stay pristine.
  const pillars=CaveSiteSystem.__test.addPuzzleCavePillars(tall,{
    puzzleCave:{col:6,row:18},shattercasks:[{col:4,row:16},{col:8,row:16}],
  });
  assert.equal(pillars.length,2,'the real sculpted vault accommodates both side pillars');
  assert.equal(tall.mesh.indices.length-originalShell.indices.length,96,'only 32 column triangles join the existing cave batch');
  const solids=new Set(tall.colliders.map(cell=>cell.join(',')));
  const walkable=tall.floor.filter(cell=>!solids.has(cell.join(',')));
  assert.equal(CavernGenerator.entranceConnectedFloor(walkable,tall.exitCol,tall.exitRow).removed,0,
    'pillars preserve all remaining real cave floor connectivity');
  for(const pillar of pillars){
    assert(solids.has(pillar.col+','+pillar.row),'real column is a solid collision tile');
    for(let dx=-.5;dx<=.5;dx+=.125)for(let dz=-.5;dz<=.5;dz+=.125){
      if(Math.abs(dx)+Math.abs(dz)>.820001)continue; // Sample across the octagonal footprint, not just the center.
      const x=pillar.col+.5+dx,z=pillar.row+.5+dz;
      const roof=nearestAbove(originalShell,x,z,1);
      assert(roof && pillar.topY>roof.y,'column meets the real vaulted roof across its footprint');
      const floor=nearestAbove(originalShell,x,z,pillar.bottomY); // Ignore the underside of the cave shell beneath the pillar base.
      assert(floor && floor.up && floor.y<pillar.groundY+.25 && pillar.bottomY<floor.y,
        'column base embeds into the upward-facing playable carved floor');
    }
  }
  console.log('PASS real cave pillar roof/floor attachment, mesh budget and connected collision footprint');

  console.log('PASS puzzle cavern physical roof height >=2x over all 81 chamber tiles; minimum '+minRatio.toFixed(2)+'x');
}
console.log('PASS solid cave rim, connected floor, complete nest, shared wall/floor material and stretch, upward-only 2.5x ruin wall growth, faceted low-poly roofs and walls, ruin caves tall at the door, walls on tile edges');
