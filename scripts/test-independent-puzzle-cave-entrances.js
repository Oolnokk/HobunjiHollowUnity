'use strict';
// Regression checks for separately counted outdoor Puzzle Caves and rock-hidden cave-to-cave doors.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { console, setTimeout, clearTimeout, Promise, Map, Set, Math, __hobunjiPlayerProfile:{worldId:'puzzle-cave-regression-world'} };
context.window = context;
context.__farmLog = () => {};
const expandFootprint = (floor, rooms=[]) => {
  const cells = new Set((floor || []).map(([col,row]) => col+','+row));
  for(const room of rooms){
    if(room.tiles)for(const [col,row] of room.tiles)cells.add(col+','+row);
    else for(let row=room.row;row<room.row+room.depth;row++)
      for(let col=room.col;col<room.col+room.width;col++)cells.add(col+','+row);
  }
  return [...cells].map(key=>key.split(',').map(Number));
}; // Headless equivalent of the footprint union needed by procedural cave placement.
context.CavernSculptor={expandFootprint};
context.CavernGenerator={
  caveShape:()=>({base:1,full:2.5}),
  expandCavernMapData(map, rooms){
    map.floor=expandFootprint(map.floor,rooms);
    map.outerRimTiles=[];
  },
};
vm.createContext(context);
for(const path of ['docs/js/cave-site-system.js','docs/js/puzzle-cave-entrances.js','docs/js/npc-pathfinding.js'])
  vm.runInContext(fs.readFileSync(path,'utf8'),context,{filename:path});
const Cave=context.CaveSiteSystem,Entrances=context.PuzzleCaveEntrances;
assert(Cave&&Entrances);

const zone='map_independent_puzzle_test';
const ordinaryDens=Array.from({length:6},(_,index)=>({
  id:'animal_den_'+index,x:12+index*8,y:14+index*5,w:3,h:3,
  mouthAnchor:{x:13+index*8,y:17+index*5},
})); // Ordinary caves remain untouched by both independent puzzle sources.
Cave.applyWorkspaceProfiles(zone,{animalDens:ordinaryDens});
const ordinary=Cave.sitesForZone(zone);
assert.equal(ordinary.length,6);
assert(ordinary.every(site=>site.contents!==Cave.TYPES.PUZZLE_CAVE));
assert.equal(Cave.debugSnapshot(zone).caveCount,6);

const shelves=Array.from({length:32},(_,index)=>({
  id:'shelf_'+index,base:{footprint:[[1,1]]},
  footprint:[{c:index*5+2,r:14},{c:index*5+3,r:14},{c:index*5+2,r:15},{c:index*5+3,r:15}],
  x:index*5+2.5,z:14.5,y:2,width:2.1,depth:1.6,
  normal:{x:0,z:1},tangent:{x:1,z:0},
})); // Non-animal mini-cliff candidates that each support a distinct entry and song plate.
const independent=Cave.registerOutdoorPuzzleSites(zone,shelves);
assert(independent.length>=4&&independent.length<=24);
assert(independent.every(site=>site.source==='independent_cliff'&&site.inhabitant==='none'));
assert.equal(JSON.stringify(Cave.registerOutdoorPuzzleSites(zone,shelves)),JSON.stringify(independent));
assert.equal(Cave.sitesForZone(zone).length,ordinary.length,'puzzle density never replaces ordinary cave sites');
assert.equal(Cave.debugSnapshot(zone).outdoorPuzzleCaveCount,independent.length);

const layout={dens:ordinaryDens,transitions:[]},scene={transitions:[]};
const zoneLayouts=new Map([[zone,layout]]),zoneScenes=new Map([[zone,scene]]);
const player={x:0,y:0}; // Same mobile/controller player coordinates drive the actual exterior plate and transition.
Entrances.init({zoneLayouts,zoneScenes,TILE:1,getCurrentArea:()=>zone,player});
const gates=Entrances.mount(zone,{balconies:shelves},{add(){},getObjectByName(){return null;}});
assert.equal(gates.length,independent.length);
assert.equal(layout.transitions.length,gates.length);
assert.equal(scene.transitions.length,gates.length);
assert(layout.transitions.every(t=>t.puzzleCaveOnly&&t.target==='puzzle_cave_locked'&&t.targetSpotId==='den_exit'),
  'every independent outdoor transition points to its cavern\'s real entrance, including cached re-entry');
let npcPreloads=0; // Counts forbidden synthetic cavern preloads requested by NPC path planning.
context.NpcPathfinding.init({
  npcTransitionPool:area=>area===zone?layout.transitions:[],
  buildingScenes:new Map(),buildingSpawnFromExit:()=>({col:2,row:2}),
  loadBuildingScene(){npcPreloads++;},
  isBuildingArea:()=>false,
});
assert.equal(context.NpcPathfinding.areaLinksFrom(zone).length,0,
  'wildlife and barbarians cannot pathfind through any independent outdoor Puzzle Cave entrances');
assert.equal(npcPreloads,0,'NPC planning never preloads independently generated cave scenes');
assert.equal(context.NpcPathfinding.areaLinksFrom('map_parent_cave',{warmBuildings:false}).length,0);
assert.equal(layout.dens.length,ordinaryDens.length,'independent doors never become pack or barbarian home anchors');
assert(gates.every(gate=>!gate.solved&&gate.rise===0),'music-unavailable entrances use a closed physical plate gate, never an automatic opening');
const gate=gates[0]; // Real portal occupancy, save, collision and re-entry path for a single-step exterior puzzle.
assert.equal(Entrances.debugSnapshot().areas[0].portals[0].challengeKind,'cavePressurePlate');
player.onCliffBalcony=gate.shelf.id;
player.x=gate.plate.x;player.y=gate.plate.z;
Entrances.update(.016,zone);
assert(gate.solved,'stepping on the fallback plate latches its door open');
assert.equal(Cave.exteriorPuzzleState(gate.mapId).solved,true,'the exterior plate shares the world-save solution flag');
player.x=gate.entry.c+.5;player.y=gate.entry.r+.5;
Entrances.update(1,zone);
assert(layout.transitions.find(transition=>transition.targetMapId===gate.mapId)?.target==='building',
  'the gate transition is enabled only after its slab rises and the player approaches');
const saved=Cave.serialize(); // Persisted world state should survive a complete cave/portal reconstruction.
assert(saved?.sites?.[gate.site.signature]?.outdoorPuzzleSolved,'the one-step plate writes the standard exterior solved record');
Entrances.clear(zone);
assert.equal(layout.transitions.length,0);
assert.equal(scene.transitions.length,0,'teardown removes the scene transition copies too');
Cave.restore(saved);
const restoredSites=Cave.registerOutdoorPuzzleSites(zone,shelves);
const restored=Entrances.mount(zone,{balconies:shelves},{add(){},getObjectByName(){return null;}},restoredSites);
const reopened=restored.find(portal=>portal.mapId===gate.mapId); // Must be the same authored stone door and raised slab after saved reload.
assert(reopened?.solved&&reopened.rise===1,'completed exterior plate does not demand a new solve after re-entry or world restore');
player.onCliffBalcony=reopened.shelf.id;
player.x=reopened.entry.c+.5;player.y=reopened.entry.r+.5;
Entrances.update(.016,zone);
assert(layout.transitions.find(transition=>transition.targetMapId===gate.mapId)?.target==='building',
  'restored solved gate is immediately traversable, without touching its plate');
Entrances.clear(zone);

// A module may advertise a melody factory yet return no usable clock/session.
// It must not leave a forever-locked gate rather than supplying the plate fallback.
context.PuzzleCaveMelody={
  generate:()=>({notes:[{index:0}],rewardTier:2}),
  createSession:()=>null,
};
const invalidSessionPortals=Entrances.mount(zone,{balconies:shelves},{add(){},getObjectByName(){return null;}},restoredSites);
const invalidMusic=invalidSessionPortals.find(portal=>Cave.exteriorPuzzleKind(portal.site)==='timedMelody'&&!portal.solved);
assert(invalidMusic,'an unopened exterior music gate is available for invalid-session fallback testing');
assert.equal(invalidMusic.requiresSong,false,'invalid music session switches to the single pressure-plate fallback');
assert.equal(invalidMusic.session,null,'failed music session is cleared rather than retaining a broken note handler');
Entrances.clear(zone);
delete context.PuzzleCaveMelody;

// Completion is distinct from the exterior plate: only an actually claimed treasure spends the cliff.
const completed=Cave.__test.runtimeStateBySignature.get(gate.site.signature);
completed.puzzleRewardClaimed=true;completed.puzzleCompletedDay=10;
Cave.__test.persistState();
const spentGates=Entrances.mount(zone,{balconies:shelves},{add(){},getObjectByName(){return null;}},restoredSites);
const spent=spentGates.find(p=>p.mapId===gate.mapId);
assert.equal(spent.spent,true,'claimed cave restores as collapsed');
Entrances.update(1,zone);
assert.equal(layout.transitions.find(t=>t.targetMapId===gate.mapId).target,'puzzle_cave_locked');
let hour=10*24+23.99; // Calendar raw day advances at 06:00, not midnight.
context.CalendarSystem={getAbsoluteGameHour:()=>hour};
let refreshes=0;
context.ZonePlateauMesa={rebuildZoneMesaMeshes(){throw Error('reward-only refresh must not rebuild terrain');},
  refreshCliffPuzzleRewards(){refreshes++;return true;}};
Entrances.update(.016,'farm');Entrances.update(.016,zone);
assert.equal(refreshes,0,'same-day re-entry cannot renew');
hour=11*24;
Entrances.update(.016,zone);
assert.equal(refreshes,0,'standing in the zone across midnight does not renew');
Entrances.update(.016,gate.mapId);Entrances.update(.016,zone);
assert.equal(refreshes,0,'leaving a cave for its own zone is not an outside-zone return');
Entrances.update(.016,'farm');Entrances.update(.016,zone);
assert.equal(refreshes,1,'the first outside-zone arrival after actual midnight renews the shelf');
delete context.ZonePlateauMesa;
delete context.CalendarSystem;
assert.equal(Cave.renewCompletedOutdoorPuzzles(zone,11),false,'repeated arrival check cannot reroll twice');
Entrances.clear(zone);
const renewed=Cave.registerOutdoorPuzzleSites(zone,shelves);
assert(!renewed.some(p=>p.mapId===gate.mapId),'old puzzle incarnation cannot return');
const replacement=renewed.find(p=>p.shelfId===gate.shelf.id);
assert(replacement ? !Cave.exteriorPuzzleState(replacement.mapId).solved :
  ['oreRock','herbCluster','buriedTreasure'].includes(shelves.find(s=>s.id===gate.shelf.id).reward),'shelf rerolls to an unopened cave or ordinary reward');
assert(restoredSites.filter(p=>p.mapId!==gate.mapId).every(p=>renewed.some(n=>n.mapId===p.mapId)),'unrelated shelves retain their identities');
const renewalSave=Cave.serialize();
Cave.restore(renewalSave);
assert.equal(JSON.stringify(Cave.registerOutdoorPuzzleSites(zone,shelves)),JSON.stringify(renewed),'renewal survives save restore');
// Restore the original fixture before testing the independent rock-door path below.
Cave.restore(saved);
delete shelves.find(s=>s.id===gate.shelf.id).reward;
Cave.registerOutdoorPuzzleSites(zone,shelves);

function caveMap(id){
  const floor=[];
  for(let row=1;row<=11;row++){
    for(let col=1;col<=11;col++)floor.push([col,row]);
    for(let col=15;col<=25;col++)floor.push([col,row]);
  }
  for(let col=12;col<=14;col++)for(let row=5;row<=6;row++)floor.push([col,row]);
  const walkable=new Set(floor.map(pair=>pair.join(','))),rim=new Set();
  for(const [col,row] of floor)for(const [dc,dr] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const key=(col+dc)+','+(row+dr);
    if(!walkable.has(key))rim.add(key);
  }
  const rimTiles=[...rim].map(key=>key.split(',').map(Number));
  return {id,cols:27,rows:13,floor,exitCol:1,exitRow:5,
    exits:[{id:'den_exit',tiles:[[1,5]],targetMap:''}],
    outerRimTiles:rimTiles,colliders:rimTiles.map(tile=>[...tile]),oreRocks:[],furniture:[],creatureSpawns:[]};
} // Two substantial chambers joined by a narrow mineable corridor, matching real cave constraints.
let hidden=0;
let sampleChild=null,sampleDoor=null,sampleParent=null;
for(let index=0;index<8;index++){
  const id='map_i_test_ordinary_'+index;
  const profile={schema:3,zoneId:zone,denId:'ordinary_'+index,mapId:id,
    signature:'ordinary-test:'+index,contents:'ore_mine',inhabitant:'none',layers:['ore_mine']};
  Cave.__test.sitesByMapId.set(id,profile);
  const map=Cave.decorateCavernMapData(id,caveMap(id));
  assert.equal(map.caveSite.contents,'ore_mine','parent keeps its ordinary contents');
  const plan=Cave.__test.plansByMapId.get(id);
  if(!plan?.puzzleDoor)continue;
  hidden++;
  const door=plan.puzzleDoor;
  const child=Cave.profileForMapId(door.targetMapId);
  const exit=map.exits.find(entry=>entry.id===door.id);
  assert(child&&child.contents==='puzzle_cave'&&child.parentMapId===id);
  assert(exit&&exit.targetMap===child.mapId&&exit.targetSpotId==='den_exit');
  const npcLinks=context.NpcPathfinding;
  npcLinks.init({npcTransitionPool:()=>[{target:'building',targetMapId:child.mapId,col:door.col,row:door.row}],
    buildingScenes:new Map(),buildingSpawnFromExit:()=>({col:2,row:2}),loadBuildingScene(){npcPreloads++;}});
  assert.equal(npcLinks.areaLinksFrom(id).length,0,'NPC route graph ignores hidden rock Puzzle Cave doors');
  assert.equal(npcPreloads,0,'hidden Puzzle Cave destinations are never preloaded by NPCs');
  assert(plan.separator.farKeys.includes(door.col+','+door.row));
  assert(map.oreRocks.some(rock=>rock.caveSeparator&&rock.caveSeparatorLayer===1));
  assert(map.caveProps.some(prop=>prop.id===door.id&&prop.key==='cliffDoor'&&prop.alwaysOpen));
  assert(map.oreRocks.length>0,'parent mine and mined separator still contain ore resources');
  sampleChild=child;sampleDoor=door;sampleParent=id;
}
assert(hidden>0,'at least one of eight eligible ordinary caves gets a rock-hidden separate Puzzle Cave');
assert.equal(Cave.debugSnapshot(zone).rockPuzzleCaveCount,hidden);
const songExterior=independent.find(site=>Cave.exteriorPuzzleKind(site)==='timedMelody'); // Both halves must honor the same deterministic exterior music assignment.
assert(songExterior,'the generated cliff set includes a music puzzle');
const songInterior=Cave.decorateCavernMapData(songExterior.mapId,caveMap(songExterior.mapId));
assert.equal(songInterior.cavePuzzle?.kind,'fireSconces','a music puzzle outside never produces another music puzzle inside');
assert(songInterior.cavernTallTiles?.some(([c,r])=>c===songInterior.cavePuzzle.col&&r===songInterior.cavePuzzle.row),
  'the single puzzle room is also the high-ceiling vault center');
assert(songInterior.cavernPuzzleCeilingScale>=context.CavernGenerator.caveShape().base*2,
  'the puzzle chamber requests at least double the ordinary cave ceiling');

const childMap=Cave.decorateCavernMapData(sampleChild.mapId,caveMap(sampleChild.mapId));
assert(childMap.cavePuzzle,'the secret destination has its own actual one-room puzzle');
assert.equal(childMap.entrySpots?.den_exit?.col,childMap.exitCol,'named entrance uses real generated cave column');
assert.equal(childMap.entrySpots?.den_exit?.row,childMap.exitRow,'named entrance uses real generated cave row');
assert(childMap.floor.some(([col,row])=>col===childMap.exitCol&&row===childMap.exitRow),
  'cached cave entry is a genuine walkable floor tile, not the synthetic 0,0 fallback');
assert.equal(childMap.creatureSpawns.length,0,'Puzzle Caves have no den encounters');
assert.equal(childMap.exits[0].targetMap,sampleParent,'returning goes to the parent cave, not the wilderness');
assert.equal(childMap.exits[0].targetSpotId,sampleDoor.id,'reciprocal return finds the hidden doorway');
assert.equal(childMap.exits[0].spawnCol,sampleDoor.col);
assert.equal(childMap.exits[0].spawnRow,sampleDoor.row);
// Execute the actual cached-room entry function from game.js, rather than trusting
// just the new map metadata: previously a cached Puzzle Cave spawned at solid 0,0.
{
  const gameSource=fs.readFileSync('docs/game.js','utf8'); // The production entry function is the authority for cached scene behavior.
  const start=gameSource.indexOf('      function enterBuilding(');
  const end=gameSource.indexOf('\n      // Resolves once _buildingScenes',start);
  assert(start>=0&&end>start,'production cached building-entry function is available to regression tests');
  const cached={cols:childMap.cols,rows:childMap.rows,entrySpots:childMap.entrySpots,transitions:[],grid:null,scene:null};
  const player={x:0,y:0,vx:0,vy:0};
  const runtime={
    window:{BuildingEntrySpawn:{fromExit:()=>({col:0,row:0}),arrivalAngle:()=>null},MapLayoutSystem:{resolveActiveLayout:()=>null,currentSnapshot:()=>({})}},
    _buildingScenes:new Map([[sampleChild.mapId,cached]]),_rawMapDataByMapId:new Map(),
    _activeLayoutByMap:new Map([[sampleChild.mapId,'default']]),_isBuildingArea:id=>String(id).startsWith('map_i_'),
    _isCavernBuildingArea:()=>true,
    currentArea:sampleParent,_currentBuildingMapId:'',_pendingEntrySpotId:'',
    _pendingEntrySpawnFromExit:false,_pendingArrivalFromArea:null,
    loadBuildingScene(){throw Error('cached scene unexpectedly regenerated');},
    player,TILE:1,farmPlayerSave:null,buildingSpawnFromExit:()=>({col:0,row:0}),
    setPlayerFacingInstant(){},_snapCameraTarget(){},refreshActionBar(){},logMapSwap(){},
  }; // Cached destination still has the original map's generated SDF entrance.
  vm.createContext(runtime);
  vm.runInContext(gameSource.slice(start,end)+
    '\nenterBuilding('+JSON.stringify(sampleChild.mapId)+',0,0,"den_exit");',runtime);
  assert.equal(player.x,childMap.exitCol+0.5,'cached entry ignores incorrect 0,0 override and uses the named SDF entrance');
  assert.equal(player.y,childMap.exitRow+0.5,'cached entry is positioned on the guaranteed cave entrance row');
}
console.log('Independent Puzzle Caves: ordinary counts, dense mini-cliff gates, inert NPC slots, mined secret doors, safe cached arrivals and reciprocal exits passed.');
