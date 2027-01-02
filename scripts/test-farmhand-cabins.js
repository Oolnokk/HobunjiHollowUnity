'use strict';
// Execute the real modular generator, occupancy map, room planner, layout
// serializer and local membership gates together without a WebGL context.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const storage = new Map();
const localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};
const ctx = vm.createContext({ console, localStorage, setTimeout, clearTimeout });
ctx.window = ctx; ctx.addEventListener = () => {};
const load = path => vm.runInContext(fs.readFileSync(path, 'utf8'), ctx, { filename: path });
load('docs/vendor/three/three.global.min.js');
vm.runInContext('globalThis.THREE = THREE', ctx);
load('docs/js/farm-membership.js');
load('docs/js/farm-access.js');
load('docs/js/HousePieceGen.js');
load('docs/js/farmhouse-room-planner.js');
load('docs/js/house-pieces-core.js');
load('docs/js/farmhouse-login-spawn.js');
load('docs/js/farm-editor.js');
load('docs/js/farm-layout-editor.js');
load('docs/js/npc-pathfinding.js');
const { THREE, FarmAccess: access, FarmMembership: membership, HousePieces: house, FarmhouseRoomPlanner: planner, FarmhouseLoginSpawn: spawn, FarmEditor: editor } = ctx;
const world = { id: 'world', ownerCharacterId: 'owner', farmhands: [], members: {} };
for (const id of ['a','b','c']) { membership.joinVisitor(world, id, () => ({})); membership.acceptFarmhand(world, id, {}, () => ({})); }
membership.joinVisitor(world, 'visitor', () => ({}));
storage.set('hobunjiSaveMeta', JSON.stringify({ worlds: [world], characters: ['owner','a','b','c','visitor'].map(id => ({ id, nickname:id })) }));
let profile = { worldId: 'world', characterId: 'owner', isWorldOwner:true, membershipRole:'owner' };
ctx.__hobunjiPlayerProfile = profile;
ctx.__hobunjiGameStarted = true;
ctx.DewVats = {rebuildMeshesFromGrid(){}};
access.init({getWorldId: () => profile.worldId, getPlayerData: () => profile});
const COLS=36, ROWS=26;
const grid = Array.from({length:ROWS}, () => Array.from({length:COLS}, () => ({type:'grass',crop:''})));
const scene = new THREE.Scene();
const objects = new Map();
let pieces = [], decor = [], saves = 0, selected = null, rejectSave = false, rejectMemberSave = false, insideCabin = false;
planner.init({ cabinInteriorRow: 102, interiorCols:108, interiorRows:136 });
const catalog = {starter:{w:4,h:3},smallRoom:{w:3,h:3,deedItem:'smallDeed',label:'Small Room Deed'},largeWing:{w:5,h:7,deedItem:'largeDeed',label:'Large Wing Deed'}};
const inventory = {smallDeed:5,largeDeed:2}; // Normal deed placement and rollback share one local member inventory.
const shared = {
  COLS, ROWS, TileType: { GRASS:'grass', WEEDS:'weeds', PATH:'path', ROCK:'rock', TILLED:'tilled' }, CropType: { NONE:'' },
  getGrid:()=>grid, getHousePieces:()=>pieces, setHousePieces:value=>{pieces=value;}, getFarmBuildings:()=>[],
  getPlayerData:()=>profile, hasFarmPermission:access.hasFarmPermission, getPieceCatalog:()=>catalog,
  getHousePieceCatalog:()=>catalog, inventory, clampInventoryStack(){},
  threeContainer:{addEventListener(){}}, scene, worldObjects:objects, loadHousePieceFaceTexture:()=>new THREE.MeshLambertMaterial(),
  debugLog(){}, markTileDirty(){}, recomputeWater(){}, saveMemberWorldData(){return !rejectMemberSave;},
  getShippingBoxObject:()=>null, getSupplyBoxObject:()=>null, createDayOneTile:()=>({type:'grass'}),
  DECORATIVE_FURNITURE_DEFS:{basicBed:{}}, getInteriorScene:()=>scene, getScene:()=>scene, getBarnTiers:()=>({}),
  makeDecorativeFurnitureMesh:()=>({mesh:new THREE.Group()}), registerChairNpcStation(){return null;}, normalizeNpcArea:area=>area,
  // Early construction fixture only; the actual game adapter is installed
  // below before furnished cabin edits. Missing/unknown mounts fail closed.
  beginCabinRoomEdit(entry) {
    if(ctx.HouseWindowLinkage?.hasWindowForHome?.(entry.homeId))return {ok:false,message:'Remove mounted cabin windows before editing.'};
    if(shared.hasMountedCabinDecor?.(entry.homeId))return {ok:false,message:'Remove mounted cabin decorations before editing.'};
    return {ok:true};
  },
  transformFurnitureWithHousePiece(){}, rebuildInteriorGeometry:()=>house.computeInteriorLayout(),
  processingFurnitureObjects:[], interiorFurnitureObjects:decor, getWorldRoutes:()=>[], getWorldNpcPaths:()=>[], getWorldTransitions:()=>[],
  getFarmBuildings:()=>[], seedCabinBed(entry) {
    const rect = planner.roomRect(entry);
    decor.push({ id:'bed:'+entry.homeId, key:'basicBed', area:'interior', ownerPieceId:entry.id, col:rect.col+1,row:rect.row+1,localCol:1,localRow:1 });
    return true;
  },
  removeCabinBed(entry) { const i=decor.findIndex(obj=>obj.ownerPieceId===entry.id); if(i>=0) decor.splice(i,1); },
  saveFarmLayout(options) { saves++; return !rejectSave && editor.saveFarmLayout(options); },
  onPieceGeometryChanged:()=>house.computeInteriorLayout(),
  canEnterCabin:access.canVisitHome, canChangeCabinGeometry:()=>!insideCabin,
  startSceneTransition:fn=>fn(), enterInterior:(id, featureId)=>{selected={id,featureId};},
};
house.init(shared);
editor.init(shared);
ctx.FarmLayoutEditor.init(shared);
house.seedStarter(26,2);
const original=planner.roomRect('house_starter');
const adapter=ctx.FarmLayoutEditor.createAdapter(null,{type:'placeFarmPlan',kind:'cabin',key:'a'});
assert.equal(adapter.previewPlacement({x:3,z:3},{type:'placeFarmPlan',kind:'cabin',key:'a'}).valid,true);
assert.equal(house.placeCabin('visitor',4,4).ok,false);
assert.equal(house.placeCabin('a',26,2).ok,false);
grid[5][4].type='tilled';
assert.equal(house.placeCabin('a',4,4).ok,false);
grid[5][4].type='grass';
rejectSave=true;
assert.equal(house.placeCabin('a',4,4).ok,false);
assert.equal(house.cabinForHome('home:a'),null);
assert.equal(objects.get('5,6'),undefined);
assert.equal(decor.length,0);
rejectSave=false;
assert.equal(house.placeCabin('a',4,4).ok,true);
const a=house.cabinForHome('home:a');
assert.ok(a);
assert.equal(house.placeCabin('a',10,4).ok,false);
assert.equal(house.placeCabin('b',7,4).ok,true); // touching cabins: still two isolated homes
assert.equal(house.placeCabin('c',10,4).ok,true);
assert.deepEqual(Array.from(pieces.filter(p=>p.homeId),p=>p.cabinSlot),[0,1,2]);
assert.deepEqual(Array.from(a._mesh.scale.toArray()),[.5,1,.5]);
assert.deepEqual(Array.from(a._mesh.position.toArray()),[4,0,4]);
const compressed = new THREE.Box3().setFromObject(a._mesh).getSize(new THREE.Vector3());
a._mesh.scale.set(1,1,1);
const authored = new THREE.Box3().setFromObject(a._mesh).getSize(new THREE.Vector3());
a._mesh.scale.set(.5,1,.5);
for (const axis of ['x','z']) assert.ok(Math.abs(compressed[axis]-authored[axis]*.5)<1e-6);
assert.ok(Math.abs(compressed.y-authored.y)<1e-6,'height preserved on real generated geometry');

assert.deepEqual([a.w,a.h],[3,2]);
// The door is as big as the farmhouse's, alone in the middle cell, and the hole in the wall is that whole cell.
{
  const tunnel = piece => { let found; piece._mesh.updateMatrixWorld(true); piece._mesh.traverse(o=>{if(o.userData.isEntryTunnel) found=o;}); return new THREE.Box3().setFromObject(found); };
  const cabinDoor = tunnel(a), houseDoor = tunnel(pieces.find(p=>p._mesh && !p.homeId && p.features?.some(f=>f.type==='entrance'&&!f.invalid)));
  const size = box => Array.from(box.getSize(new THREE.Vector3()).toArray(), n=>+n.toFixed(4));
  assert.deepEqual(size(cabinDoor),size(houseDoor),'a cabin door is not squeezed');
  assert.deepEqual([cabinDoor.min.x,cabinDoor.max.x,cabinDoor.max.z].map(n=>+n.toFixed(4)),[5,6,6]);
}
assert.equal(objects.get('4,4').id,a.id);
assert.equal(objects.get('5,5').type,'house_entrance');
assert.equal(objects.get('5,6').type,'house_entrance_approach');
assert.equal(objects.get('4,6'),undefined);
const room=planner.roomRect(a);
assert.deepEqual([room.w,room.h],[12,8]);
assert.deepEqual(planner.roomRect('house_starter'),original);
const layout=house.computeInteriorLayout();
assert.equal(layout.doors.length,4);
assert.equal(layout.partitions.length,1,'only farmhouse rooms join; adjacent cabins never share a wall');
for (const cabin of pieces.filter(p=>p.homeId)) {
  const roof = cabin._mesh.children.find(m=>m.userData.housePieceRoofOnly);
  assert.ok(roof && roof.userData.housePieceRoofExtension===false,'adjacent separate households never extend roofs into each other');
}
assert.equal(layout.floorSet.size, 48+36+1+3*96);
assert.equal(layout.exitSet.size,4);
assert.equal(layout.floorSet.has((room.col+5)+','+(room.row+7)),true);
assert.equal(layout.floorSet.has((room.col+5)+','+(room.row+8)),false);
assert.equal(house.canMovePieceTo(a.id,10,3),false);
assert.equal(house.demolish(a.id).ok,false);
assert.equal(house.removeFeatureAt(5,5).ok,false);
assert.equal(access.removeFarmhand('a').ok,false);
const saved=JSON.parse(storage.get(membership.farmLayoutKey('world')));
assert.equal(saved.housePieces.find(p=>p.id===a.id).homeId,'home:a');
assert.equal(saved.housePieces.find(p=>p.id===a.id).cabinSlot,0);
assert.equal(saved.decor.find(o=>o.id==='bed:home:a').ownerPieceId,a.id);
assert.equal(membership.canLeave(world,'a',saved),false);
assert.equal(house.moveCabin(a.id,7,4).ok,false);
// An untended farm is mostly weeds: they never block a cabin, are cut only
// by a committed edit, and grow back when the save is rejected.
grid[4][14].type=grid[5][15].type=grid[6][15].type='weeds';
grid[5][14].water=0.47; // Rain wets every open tile for most of Stormtide.
grid[4][15].type='rock';
assert.equal(house.canPlaceCabinAt(14,4),false,'rocks still block a cabin');
grid[4][15].type='grass';
rejectSave=true;
assert.equal(house.moveCabin(a.id,14,4).ok,false);
assert.equal(a.col,4);
assert.equal(grid[4][14].type,'weeds','a rejected move restores the weeds');
rejectSave=false;
assert.equal(house.moveCabin(a.id,14,4).ok,true);
assert.equal(a.col,14);
assert.deepEqual([grid[4][14].type,grid[5][15].type,grid[6][15].type],['grass','grass','weeds'],'only the built footprint is cut');
assert.deepEqual(planner.roomRect(a),room,'cabin relocation never moves indoor coordinates');
assert.equal(house.moveHouse(24,10).ok,true);
assert.equal(a.col,14,'moving the main farmhouse does not move cabins');
const player={};
assert.equal(spawn.frontDoor().pieceId,'house_starter');
assert.equal(spawn.frontDoor('home:a').pieceId,a.id);
assert.equal(spawn.frontDoor('home:visitor'),null);
assert.equal(objects.get('15,5').onAction('obj_enter_house').ok,true,'owner can visit a built cabin');
assert.equal(selected.id,a.id);
assert.equal(access.ownsHome(null),true);
assert.equal(access.ownsHome(a.homeId),false,'entrance permission never grants ownership');
assert.equal(access.canVisitHome('home:missing'),false);
profile={worldId:'world',characterId:'visitor',membershipRole:'visitor',isWorldOwner:false};
assert.equal(access.canVisitHome(null),true,'preserve farmhouse visit access');
assert.equal(access.ownsHome(null),false);
assert.equal(access.canVisitHome(a.homeId),false,'unaccepted visitors cannot enter cabins');
assert.equal(objects.get('15,5').getButtons()[0].allowed,false);
assert.equal(objects.get('15,5').onAction('obj_enter_house').ok,false);
// Switch character without changing layout. Private door and normal login route to its real entrance.
profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:a',kind:'cabin'}};
assert.equal(access.ownsHome(a.homeId),true);
assert.equal(access.ownsHome(null),false);
assert.equal(access.ownsHome('home:b'),false);
assert.equal(access.canVisitHome('home:b'),true);
assert.equal(objects.get('8,5').onAction('obj_enter_house').ok,true,'accepted farmhand visits another resident');
assert.equal(selected.id,house.cabinForHome('home:b').id);
assert.equal(house.moveCabin(a.id,16,4).ok,false);
assert.equal(house.placeCabin('a',16,4).ok,false);
assert.equal(objects.get('15,5').onAction('obj_enter_house').ok,true);
assert.equal(selected.id,a.id);
assert.equal(spawn.placeInFarmhouse({player,TILE:1,homeId:'home:a',enterInterior:shared.enterInterior}),true);
assert.equal(player.x,15.5); assert.equal(player.y,6.5);
assert.equal(selected.id,a.id);
assert.equal(spawn.placeInFarmhouse({player,TILE:1,homeId:'home:missing',enterInterior:shared.enterInterior}),false);
// Reload serialized pieces into a new registry: physical footprint, full-size cabin and door identity survive.
const latest=editor.loadFarmLayout();
house.clearAll();
assert.throws(()=>editor.captureFarmLayout(latest),/established cabin/);
decor.length=0;
house.seedStarter(26,2);
editor.applyFarmLayoutObjects(latest); // Actual production restore, including cabin bed records.
assert.equal(decor.find(o=>o.id==='bed:home:a').ownerPieceId,a.id);
assert.equal(decor.length,3);

const restored=house.cabinForHome('home:a');
assert.equal(restored.col,14);
assert.deepEqual(planner.roomRect(restored),room);
assert.equal(spawn.frontDoor('home:a').pieceId,restored.id);
// The real restored door geometry supplies an exact walkable transition
// endpoint, distinct from the legacy owner farmhouse and adjacent cabins.
const realLinks=house.npcHouseTransitions(house.computeInteriorLayout().doors);
const pathing=ctx.NpcPathfinding;
const townLinks=[{target:'farm',col:3,row:4,targetCol:17,targetRow:0}];
pathing.init({
  npcTransitionPool: area=>area==='town'?townLinks:realLinks.filter(link=>link.area===area),
  isBuildingArea:()=>false, isZoneArea:()=>false,
  getGrid:()=>grid, TileType:shared.TileType, isSolid:type=>type==='rock', worldObjects:objects,
  isHouseFootprint:(c,r)=>pieces.some(p=>c>=p.col&&c<p.col+p.w&&r>=p.row&&r<p.row+p.h),
  furnitureBlocksMovementAt:()=>false,
});
const cabinEntrance=realLinks.find(link=>link.area==='farm'&&link.homeId==='home:a');
const ownerEntrance=realLinks.find(link=>link.area==='farm'&&!link.homeId);
assert.equal(cabinEntrance.col,15); assert.equal(cabinEntrance.row,6);
assert.equal(pathing.isNpcTileWalkable('farm',15,6),true,'reserved exterior approach is walkable to NPCs');
assert.equal(pathing.isNpcTileWalkable('farm',15,5),false,'house wall remains solid');
assert.equal(pathing.findNpcAreaLink('farm','interior',{toHomeId:'home:a'}).spawn.r,cabinEntrance.targetRow);
assert.equal(pathing.findNpcAreaLink('farm','interior').spawn.r,ownerEntrance.targetRow);
assert.equal(pathing.findNpcAreaLink('interior','farm',{fromHomeId:'home:a'}).spawn.c,15);
assert.equal(pathing.findNpcAreaLink('interior','interior',{fromHomeId:'home:a',toHomeId:'home:b'}).toArea,'farm');
assert.equal(pathing.findNpcAreaLink('interior','interior',{fromHomeId:'home:a',toHomeId:'home:a'}),null);
assert.equal(pathing.findNpcAreaLink('farm','interior',{toHomeId:'home:missing'}),null);
assert.equal(pathing.findNpcAreaLink('town','interior',{toHomeId:'home:b'}).toArea,'farm');
// The actual gameplay mutators must still deny private actions after a successful visit.
const gameplay=fs.readFileSync('docs/game.js','utf8');
const extract=(from,to)=>gameplay.slice(gameplay.indexOf('      function '+from+'('),gameplay.indexOf('      function '+to+'('));
const scope={col:room.col+1,row:room.row+1,homeId:a.homeId,area:'interior',id:'bed-a',key:'basicBed'};
let observedHome=a.homeId, sleepOpened=0;
Object.assign(ctx,{currentArea:'interior',playerCabinHomeId:()=>observedHome,homeIdAtInteriorCell:()=>observedHome,
  furnitureHomeId:obj=>obj.homeId,DECORATIVE_FURNITURE_DEFS:{},sitInteraction:null,dialogueOpen:false,
  FarmAnimals:{isHarvesting:()=>false},HobunjiSleepPassageActionBridge:{openSharedSleepPassage:()=>{sleepOpened++;return true;}}});
const actions=vm.runInContext(extract('editableFurnitureHome','furnitureOwnerFields')
  +extract('makePlacedBedInteractable','getInteriorInteractableAt')
  +extract('placeDecorativeFurniture','placeInteriorFixtureFurniture')
  +'\n({editableFurnitureHome,makePlacedBedInteractable,placeDecorativeFurniture})',ctx);
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
assert.equal(access.canVisitHome(a.homeId),true);
assert.equal(actions.editableFurnitureHome(scope),false);
assert.match(actions.placeDecorativeFurniture(scope.col,scope.row,'chair').message,/own household/);
assert.equal(actions.makePlacedBedInteractable(scope,'interior').getButtons()[0].allowed,false);
assert.equal(actions.makePlacedBedInteractable(scope,'interior').onAction('obj_interact').ok,false);
assert.equal(sleepOpened,0);
profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:a.homeId}};
assert.equal(actions.editableFurnitureHome(scope),true);
assert.match(actions.placeDecorativeFurniture(scope.col,scope.row,'nonexistent').message,/Unknown furniture/,'own household reaches normal placement validation');
assert.equal(actions.makePlacedBedInteractable(scope,'interior').onAction('obj_interact').ok,true);
assert.equal(sleepOpened,1);
// Expansion uses ordinary deeds only when the current accepted resident owns the home and has alterFarm.
const starter = house.cabinForHome('home:a');
assert.equal(house.placeDeed('smallRoom',17,4).ok,false); // No land alteration grant.
profile.farmhandPermissions={alterFarm:true};
assert.equal(house.placeDeed('smallRoom',8,4).ok,false,'cannot attach to B’s home');
assert.equal(house.placeDeed('smallRoom',14,6).ok,false,'cannot swallow the starter’s approach');
assert.equal(house.placeDeed('smallRoom',28,13).ok,false,'cannot attach a cabin deed to the farmhouse');
rejectSave=true;
assert.equal(house.placeDeed('smallRoom',17,4).ok,false);
assert.equal(inventory.smallDeed,5);
assert.equal(objects.get('17,4'),undefined);
rejectSave=false;
rejectMemberSave=true;
assert.equal(house.placeDeed('smallRoom',17,4).ok,false);
assert.equal(inventory.smallDeed,5,'member save failure refunds the deed');
assert.equal(objects.get('17,4'),undefined);
assert.equal(editor.loadFarmLayout().housePieces.filter(p=>p.homeId==='home:a').length,1,'compensation removed the persisted foundation');
rejectMemberSave=false;
assert.equal(house.previewDeedPlacement('smallRoom',17,4).valid,true);
assert.equal(house.previewDeedPlacement('smallRoom',14,6).valid,false);
assert.equal(house.placeDeed('smallRoom',17,4).ok,true);
const extra = pieces.find(p=>p.homeId==='home:a' && p.pieceKey==='smallRoom');
assert.equal(inventory.smallDeed,4);
assert.deepEqual([extra.w,extra.h,extra.authoredW,extra.authoredH],[2,2,3,3]);
assert.equal(extra.stage,'foundation');
assert.equal(house.cabinForHome('home:a').id,starter.id);
assert.equal(house.placeDeed('smallRoom',19,4).ok,false,'new additions must touch a built room');
const memberProfile = profile;
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
assert.equal(house.build(extra.id).ok,false,'owner cannot build a private cabin room');
profile=memberProfile;
insideCabin=true;
assert.equal(house.build(extra.id).ok,false,'building from indoors cannot strand the player');
insideCabin=false;
rejectSave=true;
assert.equal(house.build(extra.id).ok,false);
assert.equal(extra.stage,'foundation');
rejectSave=false;
ctx.HouseWindowLinkage = { hasWindowForHome: id=>id==='home:a' };
assert.match(house.build(extra.id).message,/mounted cabin windows/);
assert.equal(extra.stage,'foundation','window guard cannot mutate foundation');
delete ctx.HouseWindowLinkage;
shared.hasMountedCabinDecor = id=>id==='home:a';
assert.match(house.build(extra.id).message,/mounted cabin decorations/);
delete shared.hasMountedCabinDecor;
assert.equal(house.build(extra.id).ok,true);
assert.equal(extra._mesh.scale.y,1,'vertical dimensions remain authored');
assert.equal(extra._mesh.scale.x,.5,'all cabin roofs use the same authored lattice and horizontal scale');
assert.equal(extra._mesh.scale.z,.5);
assert.ok(extra._mesh.children.some(m=>m.userData.housePieceRoofOnly && m.userData.housePieceRoofExtension),'attached roofs penetrate across the shared edge');
let expansionLayout=house.computeInteriorLayout();
assert.deepEqual([planner.roomRect(extra).w,planner.roomRect(extra).h],[6,6]);
const seam=expansionLayout.partitions.find(s=>s.homeId==='home:a');
assert.ok(seam,'same home has a walkable indoor join');
assert.equal(planner.cabinHomeAtCell(seam.door.c,seam.door.r),'home:a');
assert.equal(expansionLayout.floorSet.has(seam.door.c+','+seam.door.r),true);
assert.equal(expansionLayout.doors.filter(d=>d.pieceId===extra.id).length,0,'extensions do not create extra exterior entrances');
assert.equal(house.placeDeed('largeWing',19,4).ok,true);
const wing = pieces.find(p=>p.homeId==='home:a' && p.pieceKey==='largeWing');
assert.deepEqual([wing.w,wing.h],[3,4]);
assert.equal(house.build(wing.id).ok,true);
assert.deepEqual([planner.roomRect(wing).w,planner.roomRect(wing).h],[10,14]);
assert.equal(house.placeDeed('smallRoom',22,4).ok,false,'bounded independent cabin slot cannot overflow');
assert.equal(house.rotatePiece('house_starter_annex').ok,false);
assert.equal(house.moveHouse(24,2).ok,false);
const wingRect=planner.roomRect(wing);
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
const farmAdapter=ctx.FarmLayoutEditor.createAdapter();
assert.equal(farmAdapter.getPieces().filter(p=>p.homeId==='home:a').length,1);
assert.equal(farmAdapter.getPieces().find(p=>p.homeId==='home:a').rooms,3);
rejectSave=true;
assert.equal(house.moveCabin(starter.id,14,15).ok,false);
assert.equal(wing.row,4);
rejectSave=false;
assert.equal(house.moveCabin(starter.id,14,15).ok,true);
assert.deepEqual([starter.row,extra.row,wing.row],[15,15,15]);
assert.deepEqual(planner.roomRect(wing),wingRect,'whole-cabin relocation keeps full indoor room coordinates');
profile={worldId:'world',characterId:'b',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:b'},farmhandPermissions:{alterFarm:true}};
const bStarter = house.cabinForHome('home:b');
assert.equal(house.placeDeed('smallRoom',bStarter.col,bStarter.row-2).ok,true);
const north = pieces.find(p=>p.homeId==='home:b' && p.pieceKey==='smallRoom');
assert.equal(house.build(north.id).ok,true);
assert.equal(house.computeInteriorLayout().partitions.filter(p=>p.homeId==='home:b').length,1);
assert.equal(planner.cabinRoomsConnected('home:b'),true);
assert.equal(planner.cabinRoomsConnected('home:a'),true);
assert.deepEqual(planner.roomRect(wing),wingRect,'another cabin’s addition never moves our indoor coordinates');
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
const expandedSave=editor.loadFarmLayout();
assert.equal(expandedSave.housePieces.find(p=>p.id===wing.id).authoredH,7);
house.clearAll(); decor.length=0;
house.seedStarter(26,2);
editor.applyFarmLayoutObjects(expandedSave);
assert.equal(house.cabinForHome('home:a').row,15);
assert.deepEqual(planner.roomRect(wing.id),wingRect);
assert.equal(house.computeInteriorLayout().partitions.filter(p=>p.homeId==='home:a').length,2);
assert.equal(decor.find(o=>o.id==='bed:home:a').ownerPieceId,starter.id);
// Exercise the exact production furniture migration and rollback adapters on real planner footprints.
const gameSource = fs.readFileSync('docs/game.js','utf8');
const transformStart = gameSource.indexOf('      function transformFurnitureWithHousePiece(');
const transformEnd = gameSource.indexOf('      function clearInteriorFurniture()', transformStart);
assert.ok(transformStart >= 0 && transformEnd > transformStart);
let editLayout = house.computeInteriorLayout();
const editGrid = Array.from({length:136},()=>Array.from({length:108},()=>({type:'rock'})));
const readRoom = piece => planner.roomRect(piece);
const roomOwner = (col,row) => pieces.find(p => {
  const rect = p.stage==='built' && readRoom(p);
  return rect && col >= rect.col && col < rect.col+rect.w && row >= rect.row && row < rect.row+rect.h;
});
const homeAt = (col,row) => roomOwner(col,row)?.homeId || planner.cabinHomeAtCell(col,row);
Object.defineProperties(ctx, {
  housePieces:{get:()=>pieces}, interiorFurnitureObjects:{get:()=>decor},
});
Object.assign(ctx, {
  interiorRoomRect:readRoom, housePieceOwningInteriorCell:roomOwner, homeIdAtInteriorCell:homeAt,
  householdFurniture:homeId=>decor.filter(o=>o.area==='interior' && (pieces.find(p=>p.id===o.ownerPieceId)?.homeId || homeAt(o.col,o.row))===homeId),
  INTERIOR_WALL_HEIGHT:1.75, TileType:{ROCK:'rock',GRASS:'grass'}, interiorGrid:editGrid, npcWalkers:[],
  _interiorRoomDoorTiles:new Set(), _interiorArrivalTiles:new Set(), _interiorExitTiles:new Set(),
  decorativeFurnitureSize:(key,yaw=0)=>['testTable','hearth'].includes(key) ? (Math.round(yaw/90)%2 ? {fw:1,fd:2} : {fw:2,fd:1}) : {fw:1,fd:1},
  DECORATIVE_FURNITURE_DEFS:{}, normalizeNpcArea:area=>area,
  registerChairNpcStation(){}, unregisterChairNpcStation(){},
});
const realEdits=vm.runInContext(gameSource.slice(transformStart,transformEnd)+'\n({transformFurnitureWithHousePiece,beginCabinRoomEdit,syncFurnitureWithIndoorRoomOrigins,canPlaceCabinHearth})',ctx);
shared.transformFurnitureWithHousePiece = realEdits.transformFurnitureWithHousePiece;
shared.beginCabinRoomEdit = realEdits.beginCabinRoomEdit;
let recoverySuppressed = false;
shared.onPieceGeometryChanged=options=>{
  recoverySuppressed = options?.skipFurnitureRecovery === true;
  editLayout=house.computeInteriorLayout();
  for (let r=0;r<editGrid.length;r++) for(let c=0;c<editGrid[r].length;c++) editGrid[r][c].type=editLayout.floorSet.has(c+','+r)?'grass':'rock';
  ctx._interiorRoomDoorTiles = new Set(editLayout.doorTiles.map(([c,r])=>c+','+r));
  ctx._interiorExitTiles = editLayout.exitSet;
  ctx._interiorArrivalTiles = new Set(editLayout.doors.map(d=>d.enter.c+','+d.enter.r));
  realEdits.syncFurnitureWithIndoorRoomOrigins();
};
for(const obj of decor) if(!obj.mesh) obj.mesh=new THREE.Group();
const liveWing=pieces.find(p=>p.id===wing.id), liveExtra=pieces.find(p=>p.id===extra.id);
const tableRect=planner.roomRect(liveWing);
const table={id:'test-table',key:'testTable',area:'interior',ownerPieceId:liveWing.id,localCol:2,localRow:3,col:tableRect.col+2,row:tableRect.row+3,rotYDeg:0,mesh:new THREE.Group()};
table.mesh.position.set(table.col+1,0,table.row+.5);decor.push(table);
const foreignRoom=planner.roomRect(north.id);
assert.equal(house.movePiece(liveWing.id,17,17).ok,false,'owner cannot rearrange another household');
profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:a'},farmhandPermissions:{alterFarm:true}};
assert.equal(house.canMovePieceTo(liveExtra.id,20,20),false,'bridge room cannot disconnect the wing');
assert.equal(house.demolish(starter.id).ok,false,'starter residence is permanent');
assert.equal(house.demolish(liveWing.id).ok,false,'furnished rooms cannot be demolished');
assert.equal(house.canMovePieceTo(liveWing.id,17,17),true);
ctx.npcWalkers.push({area:'interior',root:{position:{x:tableRect.col+.5,z:tableRect.row+.5}}});
assert.equal(house.movePiece(liveWing.id,17,17).ok,false,'occupied rooms cannot strand their residents');
ctx.npcWalkers.length=0;
rejectSave=true;
assert.equal(house.movePiece(liveWing.id,17,17).ok,false);
assert.deepEqual([liveWing.col,liveWing.row],[19,15]);
assert.deepEqual([table.col,table.row],[tableRect.col+2,tableRect.row+3]);
rejectSave=false;
assert.equal(house.movePiece(liveWing.id,17,17).ok,true);
assert.equal(recoverySuppressed,true,'temporary layout must not recover furniture to storage');
assert.equal(table.col,planner.roomRect(liveWing).col+2);
assert.equal(table.row,planner.roomRect(liveWing).row+3);
const movedRect = planner.roomRect(liveWing);
const movedTable=[table.col,table.row,table.rotYDeg];
const partitionState=planner.serialize();
partitionState.walls.push({id:'wing-local-wall',ownerPieceId:liveWing.id,a:{c:5,r:7},b:{c:5,r:10},door:{c:5,r:8}});
planner.restore(partitionState);
house.computeInteriorLayout();
rejectSave=true;
assert.equal(house.rotatePiece(liveWing.id).ok,false);
assert.deepEqual([liveWing.w,liveWing.h,liveWing.authoredW,liveWing.authoredH],[3,4,5,7]);
assert.deepEqual([table.col,table.row,table.rotYDeg],movedTable);
const restoredWall=planner.serialize().walls.find(w=>w.id==='wing-local-wall');
assert.deepEqual([restoredWall.a.c,restoredWall.a.r],[5,7]);
rejectSave=false;
assert.equal(house.rotatePiece(liveWing.id).ok,true);
assert.deepEqual([liveWing.w,liveWing.h,liveWing.authoredW,liveWing.authoredH],[4,3,7,5]);
const turnedRect=planner.roomRect(liveWing);
assert.deepEqual([turnedRect.w,turnedRect.h],[14,10]);
const turnedWall=planner.serialize().walls.find(w=>w.id==='wing-local-wall');
assert.deepEqual([turnedWall.a.c,turnedWall.a.r,turnedWall.b.c,turnedWall.b.r],[6,5,3,5],'private partitions rotate using uncompressed interior depth');
assert.deepEqual([table.localCol,table.localRow,table.rotYDeg],[movedRect.h-(3+1),2,270]);
assert.equal(table.col,turnedRect.col+table.localCol);
assert.equal(table.row,turnedRect.row+table.localRow);
const compactRect={col:liveWing.col,row:liveWing.row,w:liveWing.w,h:liveWing.h};
realEdits.transformFurnitureWithHousePiece(liveWing.id,compactRect,compactRect,false);
assert.deepEqual([table.localCol,table.localRow],[10,2],'legacy restore calls must not clamp furniture to compact exterior dimensions');
ctx.WallOrnamentPlacement={getAllPlayerPlacements:()=>({[table.id]:{}})};
assert.equal(house.rotatePiece(liveWing.id).ok,false,'wall-mounted items require removal before geometry edits');
delete ctx.WallOrnamentPlacement;
assert.deepEqual(planner.roomRect(north.id),foreignRoom,'other dwellings do not move');
assert.equal(house.demolish(liveExtra.id).ok,false,'bridge room cannot be demolished');
assert.equal(house.demolish(liveWing.id).ok,false,'furniture survives refused demolition');
const rotatedSave=editor.loadFarmLayout();
assert.equal(rotatedSave.housePieces.find(p=>p.id===liveWing.id).authoredW,7);
decor.splice(decor.indexOf(table),1);
rejectSave=true;
assert.equal(house.demolish(liveWing.id).ok,false);
assert.ok(pieces.includes(liveWing));
rejectSave=false;
assert.equal(house.demolish(liveWing.id).ok,true);
assert.ok(!editor.loadFarmLayout().housePieces.some(p=>p.id===liveWing.id));
const beforeCancel=inventory.smallDeed;
assert.equal(house.placeDeed('smallRoom',12,15).ok,true);
const foundation=pieces.find(p=>p.homeId==='home:a' && p.stage==='foundation');
assert.equal(house.canMovePieceTo(foundation.id,14,13),true);
assert.equal(house.movePiece(foundation.id,14,13).ok,true);
rejectMemberSave=true;
assert.equal(house.demolish(foundation.id).ok,false);
assert.ok(pieces.includes(foundation));
assert.equal(inventory.smallDeed,beforeCancel-1);
rejectMemberSave=false;
assert.equal(house.demolish(foundation.id).ok,true);
assert.equal(inventory.smallDeed,beforeCancel);
assert.equal(editor.loadFarmLayout().housePieces.some(p=>p.id===foundation.id),false);
// Reload the rotated, furnished layout (including its local partition) through the production layout restorer.
shared.DECORATIVE_FURNITURE_DEFS.testTable={};
shared.rebuildInteriorGeometry=()=>shared.onPieceGeometryChanged();
house.clearAll();decor.length=0;
house.seedStarter(26,2);
editor.applyFarmLayoutObjects(rotatedSave);
const reloadedWing=pieces.find(p=>p.id===liveWing.id);
assert.deepEqual([reloadedWing.authoredW,reloadedWing.authoredH],[7,5]);
const reloadedTable=decor.find(o=>o.id===table.id);
assert.ok(reloadedTable,'rotated furniture must reload');
assert.deepEqual([reloadedTable.localCol,reloadedTable.localRow],[10,2]);
assert.equal(reloadedTable.col,planner.roomRect(reloadedWing).col+10);
assert.equal(reloadedTable.row,planner.roomRect(reloadedWing).row+2);
assert.equal(planner.serialize().walls.find(w=>w.id==='wing-local-wall').a.c,6);
// Joined cabin geometry, fixtures and roof pins are persisted and private.
const liveStarter=house.cabinForHome('home:a');
const foreignStarter=house.cabinForHome('home:b');
const initialAxis=liveStarter.roofAxis;
assert.equal(house.rotateRoofAxis(foreignStarter.id).ok,false);
rejectSave=true;
assert.equal(house.rotateRoofAxis(liveStarter.id).ok,false);
assert.equal(liveStarter.roofAxis,initialAxis);
rejectSave=false;
assert.equal(house.rotateRoofAxis(liveStarter.id).ok,true);
const pinnedAxis=liveStarter.roofAxis;
assert.ok(['x','z'].includes(pinnedAxis));
assert.equal(editor.loadFarmLayout().housePieces.find(p=>p.id===liveStarter.id).roofAxis,pinnedAxis);
assert.equal(house.computeInteriorLayout().doors.filter(d=>d.pieceId===liveStarter.id).length,1);
assert.equal(house.removeFeatureAt(liveStarter.col+1,liveStarter.row+1).ok,false);
assert.equal(house.placeFeature(liveStarter.col,liveStarter.row,liveStarter.col+.5,liveStarter.row+.1,'entrance').ok,false);
// Run the production hearth clearance adapter with the same planner and occupancy data.
ctx.canPlaceDecorativeFurnitureAt=(col,row,ignore,key,yaw,area)=>{
  const size=ctx.decorativeFurnitureSize(key,yaw);
  for(let r=row;r<row+size.fd;r++) for(let c=col;c<col+size.fw;c++) {
    if(editGrid[r]?.[c]?.type!=='grass'||ctx._interiorArrivalTiles.has(c+','+r)||ctx._interiorRoomDoorTiles.has(c+','+r)) return false;
    if(decor.some(o=>o.col===c&&o.row===r)) return false;
  }
  return area==='interior';
};
ctx.furnitureOnlyBlocksMovementAt=(area,x,z)=>editLayout.hearths.some(h=>{
  const dx=x-h.cx,dz=z-h.cz,cos=Math.cos(h.yaw),sin=Math.sin(h.yaw);
  return Math.abs(dx*cos+dz*sin)<1&&Math.abs(-dx*sin+dz*cos)<.5;
});
shared.canPlaceCabinHearth=realEdits.canPlaceCabinHearth;
shared.onPieceGeometryChanged({skipFurnitureRecovery:true});
const fc=liveStarter.col,fr=liveStarter.row;
const placeChimney=()=>house.placeFeature(fc,fr,fc+.5,fr+.01,'chimney');
const starterRect=planner.roomRect(liveStarter);
ctx.npcWalkers.push({area:'interior',root:{position:{x:starterRect.col+1.5,z:starterRect.row+.5}}});
assert.equal(placeChimney().ok,false,'occupied hearth cells reject construction');
ctx.npcWalkers.length=0;
const obstruction={id:'hearth-obstruction',key:'basicBed',area:'interior',ownerPieceId:liveStarter.id,
  col:starterRect.col+1,row:starterRect.row,localCol:1,localRow:0,mesh:new THREE.Group()};
decor.push(obstruction);
assert.equal(placeChimney().ok,false,'a new hearth cannot displace a furnishing');
decor.splice(decor.indexOf(obstruction),1);
assert.equal(realEdits.canPlaceCabinHearth({cx:starterRect.col+2,cz:starterRect.row+.5,yaw:0},'home:b'),false);
rejectSave=true;
assert.equal(placeChimney().ok,false);
assert.equal(liveStarter.features.length,1);
rejectSave=false;
ctx.HouseWindowLinkage = { featureOverlapsWindow:()=>true, hasWindowForHome:id=>id==='home:a' };
assert.match(placeChimney().message,/already has a window/);
assert.match(house.rotatePiece(reloadedWing.id).message,/mounted cabin windows/);
assert.match(house.demolish(reloadedWing.id).message,/mounted cabin windows/);
const priorProfile=profile;
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
assert.match(house.moveCabin(liveStarter.id,fc+1,fr).message,/windows could not be checked/);
profile=priorProfile;
delete ctx.HouseWindowLinkage;
assert.equal(placeChimney().ok,true);
const chimney=liveStarter.features.find(f=>f.type==='chimney');
assert.ok(liveStarter._mesh.children.some(m=>m.userData.isChimney));
assert.ok(house.computeInteriorLayout().hearths.some(h=>h.featureId===chimney.id&&h.cx===starterRect.col+2&&h.cz===starterRect.row+.5));
const previousHearth = house.computeInteriorLayout().hearths.find(h=>h.featureId===chimney.id);
rejectSave=true;
assert.match(house.rotatePiece(reloadedWing.id).message,/save/i,'an unrelated fixture no longer blocks a room turn');
assert.deepEqual(house.computeInteriorLayout().hearths.find(h=>h.featureId===chimney.id),previousHearth);
rejectSave=false;
rejectSave=true;
assert.equal(house.removeFeatureAt(fc,fr).ok,false);
assert.ok(liveStarter.features.includes(chimney));
rejectSave=false;
assert.equal(house.removeFeatureAt(fc,fr).ok,true);
assert.equal(house.getFixtureInventory('home:a').find(f=>f.id===chimney.id).homeId,'home:a');
assert.equal(house.getFixtureInventory('home:b').some(f=>f.id===chimney.id),false);
assert.equal(house.getFixtureInventory(null).some(f=>f.id===chimney.id),false);
assert.equal(placeChimney().ok,true);
assert.ok(liveStarter.features.some(f=>f.id===chimney.id),'reuse the same recovered fixture ID');
const withChimney=editor.loadFarmLayout();
house.clearAll(); decor.length=0;
house.seedStarter(26,2);
editor.applyFarmLayoutObjects(withChimney);
const finalStarter=house.cabinForHome('home:a');
assert.equal(finalStarter.roofAxis,pinnedAxis);
assert.ok(finalStarter.features.some(f=>f.id===chimney.id));
assert.ok(finalStarter._mesh.children.some(m=>m.userData.isChimney));
assert.ok(house.computeInteriorLayout().hearths.some(h=>h.featureId===chimney.id));
const badChimney=JSON.parse(JSON.stringify(withChimney));
badChimney.housePieces.find(p=>p.id===finalStarter.id).features.find(f=>f.id===chimney.id).lx=99;
assert.throws(()=>editor.applyFarmLayoutObjects(badChimney),/Invalid cabin chimney/);
assert.ok(house.cabinForHome('home:a').features.some(f=>f.id===chimney.id),'malformed fixture load cannot erase a home');
const broken=JSON.parse(JSON.stringify(expandedSave));
broken.housePieces.find(p=>p.id===wing.id).cabinSlot=2;
assert.throws(()=>editor.applyFarmLayoutObjects(broken),/Invalid cabin room/);
// Exercise the actual wall sidecar, linked-window bridge, HousePieces geometry
// transaction, and FarmEditor serialization together. No browser timers run
// here: deterministic explicit restore mirrors the post-rebuild lifecycle.
// Cabins placed while they were 2×2 grow to the east when the farm has loaded, and only where nothing is in the way.
{
  const before = { pieces, decor: decor.slice(), objects: new Map(objects), layout: storage.get(editor.farmLayoutKey()) };
  house.clearAll(); objects.clear();
  for (const row of grid) for (const tile of row) { tile.type = 'grass'; tile.crop = ''; }
  const cabin = (slot, col, features = []) => ({ id:'cabin:home:'+'abc'[slot], homeId:'home:'+'abc'[slot], cabinSlot:slot, pieceKey:'starter', stage:'built', col, row:4, w:2, h:2,
    features:[{id:'door'+slot,type:'entrance',lx:1,ly:1,side:'south'},...features] });
  const old = { version:3, housePieces:[{id:'house_starter',pieceKey:'starter',stage:'built',col:26,row:2,w:4,h:3}, cabin(0,4), cabin(1,8), cabin(2,12,[{id:'ch',type:'chimney',lx:0,ly:0,side:'north'}])], decor:[] };
  const restore = (change = () => {}) => { const copy = JSON.parse(JSON.stringify(old)); change(copy); decor.length = 0; storage.set(editor.farmLayoutKey(), JSON.stringify(copy)); house.clearAll(); objects.clear(); house.seedStarter(26,2); editor.applyFarmLayoutObjects(copy); };
  const widths = () => [0,1,2].map(slot => house.cabinForHome('home:'+'abc'[slot]).w);
  restore();
  assert.deepEqual(widths(), [2,2,2], 'an old farm loads as it was saved');
  const doorAt = () => JSON.stringify(house.computeInteriorLayout().doors.find(d=>d.pieceId==='cabin:home:a'));
  const indoors = planner.roomRect('cabin:home:a'), door = doorAt(), hearth = JSON.stringify(house.computeInteriorLayout().hearths);
  grid[4][6].type = 'weeds'; grid[5][10].type = 'rock';
  assert.deepEqual(Array.from(editor.widenOldCabins()), ['cabin:home:a','cabin:home:c'], 'the rock keeps the second one small');
  assert.deepEqual(widths(), [3,2,3]); assert.equal(grid[4][6].type, 'grass');
  assert.equal(objects.get('6,5').id, 'cabin:home:a'); assert.equal(objects.get('5,5').type, 'house_entrance');
  assert.deepEqual([planner.roomRect('cabin:home:a').col,planner.roomRect('cabin:home:a').w], [indoors.col,12]);
  assert.equal(doorAt(), door, 'the way in stays where it was'); assert.equal(JSON.stringify(house.computeInteriorLayout().hearths), hearth, 'and the hearth');
  assert.deepEqual(Array.from(editor.widenOldCabins()), [], 'once');
  const now = editor.captureFarmLayout(old); restore(copy => { copy.housePieces = JSON.parse(JSON.stringify(now.housePieces)); }); assert.deepEqual(widths(), [3,2,3], 'both sizes load again');
  grid[5][10].type = 'grass';
  const east = { wallPoint:[indoors.col+8,.8,indoors.row+2], wallNormal:[-1,0,0] };
  ctx.WallOrnamentPlacement = { getAllPlayerPlacements: () => ({ picture: east }) };
  restore(copy => { copy.housePieces[2].col = 7; }); // The second cabin two cells away: one free column, which the first may take.
  assert.deepEqual(Array.from(editor.widenOldCabins()), ['cabin:home:b','cabin:home:c'], 'a picture on the wall that would move');
  ctx.WallOrnamentPlacement = { getAllPlayerPlacements: () => ({ window: { houseWindowLink:{binding:{pieceId:'cabin:home:b'}} } }) };
  restore(copy => { copy.housePieces[1].col = 6; copy.housePieces[3].features.push({id:'e',type:'chimney',lx:1,ly:0,side:'east'}); });
  assert.deepEqual(Array.from(editor.widenOldCabins()), [], 'next to another cabin, with a window, with a chimney on that side');
  delete ctx.WallOrnamentPlacement;
  ctx.HobunjiCoopGuest = {}; restore(); assert.deepEqual(Array.from(editor.widenOldCabins()), [], 'a guest shows the host’s farm'); delete ctx.HobunjiCoopGuest;
  storage.set(editor.farmLayoutKey(), before.layout); decor.length = 0; house.clearAll(); objects.clear(); house.seedStarter(26,2);
  editor.applyFarmLayoutObjects(JSON.parse(before.layout));
}
async function testCabinWindowRelocation() {
  ctx.setTimeout = () => 0;
  ctx.clearTimeout = () => {};
  ctx.location = {search:''};
  ctx.URLSearchParams = URLSearchParams;
  ctx.AuthoredFurniture = { peek: key => key==='simpleWindow' ? JSON.parse(fs.readFileSync('docs/config/furniture-authored/simpleWindow.json','utf8')) : null };
  shared.getCurrentArea = () => 'farm';
  shared.DECORATIVE_FURNITURE_DEFS.simpleWindow = {area:'any',fw:1,fd:1,itemKey:'simpleWindowFurniture'};
  shared.makeDecorativeFurnitureMesh = (col,row,key,targetScene) => {
    const mesh = new THREE.Group();
    mesh.position.set(col+.5,0,row+.5);
    if (key==='simpleWindow') {
      mesh.userData.daylightWindowVisualRoot = new THREE.Group();
      mesh.add(mesh.userData.daylightWindowVisualRoot);
    }
    targetScene?.add(mesh);
    return {mesh};
  };
  shared.furnitureOwnerFields = (col,row) => {
    const piece = pieces.find(p => p.stage==='built' && (() => {
      const rect=planner.roomRect(p);
      return col>=rect.col && col<rect.col+rect.w && row>=rect.row && row<rect.row+rect.h;
    })());
    if (!piece) return {};
    const rect=planner.roomRect(piece);
    return {ownerPieceId:piece.id,localCol:col-rect.col,localRow:row-rect.row};
  };
  load('docs/js/wall-ornament-placement.js');
  load('docs/js/house-window-linkage.js');
  load('docs/js/interior-scene-builder.js');
  editor.init(shared);
  const wall = ctx.WallOrnamentPlacement, windows = ctx.HouseWindowLinkage;
  const cabin = house.cabinForHome('home:a');
  profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:a'},
    farmhandPermissions:{alterFarm:true,placeFurniture:true}};
  // Use the south wall's first compact cell, distinct from the fixed door.
  const run=windows.__test.buildBoundaryRuns().find(r=>r.pieceId===cabin.id && r.side==='south');
  assert.ok(run);
  const binding=windows.__test.bindingFromPlacement('farm',{wallPoint:[cabin.col+.5,.7,cabin.row+cabin.h-.075],wallNormal:[0,0,1]},'simpleWindow');
  assert.equal(binding.pieceId,cabin.id);
  const placement=windows.snapExteriorPlayerPlacement('simpleWindow',{wallPoint:[cabin.col+.5,.7,cabin.row+cabin.h-.075],wallNormal:[0,0,1],
    baseTransform:{position:[cabin.col+.5,0,cabin.row+1.5],rotY:0}});
  assert.ok(placement,'fixture has an exposed slot with a separate chimney and entrance');
  const primary={id:'cabin_move_window',key:'simpleWindow',area:'farm',col:cabin.col,row:cabin.row+1,rotYDeg:0,
    mesh:shared.makeDecorativeFurnitureMesh(cabin.col,cabin.row+1,'simpleWindow',scene).mesh};
  decor.push(primary);
  await wall.setPlayerPlacement(primary.id,placement,{notify:false});
  await windows.restorePairs({rebuildAfter:false});
  const peer=decor.find(o=>o.linkedWindowPrimaryId===primary.id);
  assert.ok(peer?.derivedLinkedWindow);
  // The southwest slot can shift one full interior tile without moving
  // the exterior aperture. The same control has a bounded range.
  assert.equal(windows.canShiftInteriorWindow(primary),true);
  const centeredPrimary=wall.getPlayerPlacement(primary.id), centeredPeer=wall.getPlayerPlacement(peer.id);
  const centeredCut=windows.getExteriorWindowCuts(cabin,cabin.id);
  const centeredMesh=primary.mesh.position.toArray(), oldPeerMesh=peer.mesh.position.toArray();
  const previousLayout=storage.get(editor.farmLayoutKey());
  const originalWrite=localStorage.setItem;
  localStorage.setItem=(key,value)=>{if(key===editor.farmLayoutKey())throw Error('layout quota');originalWrite(key,value);};
  try { assert.match((await windows.shiftInteriorWindow(primary.id,-1)).message,/save/); }
  finally { localStorage.setItem=originalWrite; }
  assert.deepEqual(wall.getPlayerPlacement(primary.id),centeredPrimary);
  assert.deepEqual(wall.getPlayerPlacement(peer.id),centeredPeer);
  assert.deepEqual(peer.mesh.position.toArray(),oldPeerMesh);
  assert.equal(storage.get(editor.farmLayoutKey()),previousLayout);
  const aligned=await windows.shiftInteriorWindow(primary.id,-1);
  assert.equal(aligned.ok,true,aligned.message);
  const shiftedPeer=wall.getPlayerPlacement(peer.id), shiftedPrimary=wall.getPlayerPlacement(primary.id);
  assert.deepEqual(Array.from(shiftedPeer.wallPoint),[centeredPeer.wallPoint[0]+1,centeredPeer.wallPoint[1],centeredPeer.wallPoint[2]]);
  assert.equal(shiftedPrimary.houseWindowLink.binding.interiorShift,-1);
  assert.deepEqual(shiftedPrimary.wallPoint,centeredPrimary.wallPoint);
  assert.deepEqual(windows.getExteriorWindowCuts(cabin,cabin.id),centeredCut);
  assert.deepEqual(primary.mesh.position.toArray(),centeredMesh);
  assert.notDeepEqual(peer.mesh.position.toArray(),oldPeerMesh);
  assert.deepEqual(editor.loadFarmLayout().decor.find(o=>o.id===primary.id).wallPlacement,shiftedPrimary);
  assert.match((await windows.shiftInteriorWindow(primary.id,-1)).message,/limit/);
  // Generic exterior wall contacts use the same compact slots as windows,
  // but retain their aimed height. No derived item or aperture is created.
  const mountAt=(piece,side,key='wallTorch',id=null)=>{
    const run=windows.__test.buildBoundaryRuns().find(r=>r.pieceId===piece.id&&r.side===side);
    assert.ok(run,'expected exposed '+side+' wall');
    const binding=windows.__test.resolveRun({pieceId:piece.id,side,localStart:run.start-(side==='north'||side==='south'?piece.col:piece.row),localEnd:run.end-(side==='north'||side==='south'?piece.col:piece.row)});
    const point=windows.__test.farmWallPoint(binding,.25,.6);
    const normals={north:[0,0,-1],south:[0,0,1],east:[1,0,0],west:[-1,0,0]};
    return windows.snapCabinOrnamentPlacement(key,{wallPoint:point,wallNormal:normals[side],baseTransform:{position:[piece.col+.5,0,piece.row+.5],rotY:0},normalOffset:.012},id,piece.id);
  };
  const mount=mountAt(cabin,'west');
  assert.ok(mount,'resident can mount an authored torch on an exposed cabin wall');
  assert.equal(mount.cabinWallMount.pieceId,cabin.id);
  assert.ok(Math.abs(mount.cabinWallMount.v01-.6)<1e-6);
  const outsideTorch={id:'cabin_outside_torch',key:'wallTorch',area:'farm',col:Math.floor(mount.wallPoint[0]),row:Math.floor(mount.wallPoint[2]),rotYDeg:0,
    mesh:shared.makeDecorativeFurnitureMesh(cabin.col,cabin.row,'wallTorch',scene).mesh};
  decor.push(outsideTorch);
  await wall.setPlayerPlacement(outsideTorch.id,mount,{notify:false});
  assert.equal(mountAt(cabin,'west'),null,'a cabin slot cannot receive two primary decorations');
  assert.equal(mountAt(cabin,'south'),null,'the window occupies the same exterior slot registry');
  assert.equal(windows.getExteriorWindowCuts(cabin,cabin.id).length,1,'an ordinary ornament never creates an aperture');
  assert.equal(windows.canEditWindow(outsideTorch),true);
  assert.equal(windows.featureOverlapsWindow(cabin,{side:'west',lx:0,ly:0}),true);
  const oldOutside=wall.getPlayerPlacement(outsideTorch.id), oldOutsideMesh=outsideTorch.mesh.position.toArray();
  const before=wall.getPlayerPlacement(primary.id), peerBefore=wall.getPlayerPlacement(peer.id);
  const indoor=planner.roomRect(cabin), old=[cabin.col,cabin.row], anchor=[primary.col,primary.row];
  const meshBefore=primary.mesh.position.toArray(), hearth=house.computeInteriorLayout().hearths.find(h=>h.pieceId===cabin.id);
  const otherCabin=house.cabinForHome('home:b'), otherBefore=[otherCabin.col,otherCabin.row];
  const sidecarKey=[...storage.keys()].find(key=>key.startsWith('hobunji_wall_ornaments_v1:'));
  assert.ok(sidecarKey);
  const sidecarBefore=storage.get(sidecarKey), layoutBefore=storage.get(editor.farmLayoutKey());
  // Cover the resident's existing window by moving another cabin directly
  // against it; validation is edit-time even for cabins without any windows.
  const covered=windows.beginCabinRelocation(otherCabin.homeId,0,0);
  Object.assign(otherCabin,{col:cabin.col,row:cabin.row+cabin.h});
  assert.match(covered.stage().message,/cover an existing household window/);
  Object.assign(otherCabin,{col:otherBefore[0],row:otherBefore[1]});
  covered.rollback();
  profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
  assert.equal(windows.canEditWindow(primary),false,'moving a whole home does not grant permission to edit its furnishings');
  assert.equal(windows.canEditWindow(outsideTorch),false,'owner may move but not edit another household’s wall mount');
  assert.equal(mountAt(cabin,'west','wallTorch',outsideTorch.id),null);
  const target=[old[0],old[1]-1];
  rejectSave=true;
  const failed=house.moveCabin(cabin.id,...target);
  assert.match(failed.message,/Could not save the move/);
  assert.deepEqual([cabin.col,cabin.row],old);
  assert.deepEqual([primary.col,primary.row],anchor);
  assert.deepEqual(primary.mesh.position.toArray(),meshBefore);
  assert.deepEqual(wall.getPlayerPlacement(primary.id),before);
  assert.deepEqual(wall.getPlayerPlacement(outsideTorch.id),oldOutside);
  assert.deepEqual(outsideTorch.mesh.position.toArray(),oldOutsideMesh);
  assert.equal(storage.get(sidecarKey),sidecarBefore,'failed authoritative save never writes tentative wall metadata');
  assert.equal(storage.get(editor.farmLayoutKey()),layoutBefore);
  assert.deepEqual(planner.roomRect(cabin),indoor);
  rejectSave=false;
  const moved=house.moveCabin(cabin.id,...target);
  assert.equal(moved.ok,true,moved.message);
  const after=wall.getPlayerPlacement(primary.id);
  const movedOutside=wall.getPlayerPlacement(outsideTorch.id);
  assert.deepEqual(Array.from(movedOutside.wallPoint),[oldOutside.wallPoint[0],oldOutside.wallPoint[1],oldOutside.wallPoint[2]-1]);
  assert.deepEqual(movedOutside.cabinWallMount,oldOutside.cabinWallMount);
  assert.ok(Math.abs(outsideTorch.mesh.position.z-(oldOutsideMesh[2]-1))<1e-6);
  assert.deepEqual(Array.from(after.wallPoint),[before.wallPoint[0],before.wallPoint[1],before.wallPoint[2]-1]);
  assert.deepEqual(Array.from(after.baseTransform.position),[before.baseTransform.position[0],before.baseTransform.position[1],before.baseTransform.position[2]-1]);
  assert.deepEqual(after.houseWindowLink.binding,before.houseWindowLink.binding);
  assert.deepEqual([primary.col,primary.row],[anchor[0],anchor[1]-1]);
  assert.ok(Math.abs(primary.mesh.position.z-(meshBefore[2]-1))<1e-6,'live exterior frame translates with its saved wall');
  assert.deepEqual(wall.getPlayerPlacement(peer.id),peerBefore,'interior peer is untouched by whole-cabin movement');
  assert.deepEqual(planner.roomRect(cabin),indoor);
  assert.deepEqual(house.computeInteriorLayout().hearths.find(h=>h.pieceId===cabin.id),hearth,'private chimney/hearth keeps its exact indoor position');
  assert.deepEqual([otherCabin.col,otherCabin.row],otherBefore);
  const saved=editor.loadFarmLayout().decor.find(o=>o.id===primary.id);
  assert.deepEqual(saved.wallPlacement,after,'layout and sidecar commit one matching placement');
  assert.equal(saved.row,primary.row);
  assert.equal(windows.getExteriorWindowCuts(cabin,cabin.id).length,1);
  await windows.restorePairs({rebuildAfter:false});
  assert.equal(decor.filter(o=>o.linkedWindowPrimaryId===primary.id).length,1);
  assert.deepEqual(wall.getPlayerPlacement(peer.id),peerBefore);
  // Optional sidecar failure AFTER the authoritative farm layout succeeds is
  // not a rejected move. Retain the committed placement in memory until the
  // cache can be repaired; the embedded record survives reload independently.
  const write=localStorage.setItem;
  localStorage.setItem=(key,value)=>{if(key===sidecarKey)throw Error('sidecar quota');write(key,value);};
  try {
    assert.equal(house.moveCabin(cabin.id,...old).ok,true);
    const committed=wall.getPlayerPlacement(primary.id);
    assert.deepEqual(Array.from(committed.wallPoint),Array.from(before.wallPoint));
    assert.deepEqual(editor.loadFarmLayout().decor.find(o=>o.id===primary.id).wallPlacement,committed);
    assert.equal(wall.debugSnapshot().committedSidecarFallbackCount,1);
  } finally { localStorage.setItem=write; }
  await wall.setPlayerPlacement(primary.id,wall.getPlayerPlacement(primary.id),{notify:false});
  assert.equal(wall.debugSnapshot().committedSidecarFallbackCount,0);
  // A second household has ordinary indoor wall mounts, without a linked
  // window or chimney: run actual room geometry and the production edit adapter.
  profile={worldId:'world',characterId:'b',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:b'},
    farmhandPermissions:{alterFarm:true,placeFurniture:true}};
  const room=pieces.find(p=>p.id===north.id), rect=planner.roomRect(room);
  const torch={id:'cabin_room_torch',key:'wallTorch',area:'interior',col:rect.col+1,row:rect.row,rotYDeg:0,
    ownerPieceId:room.id,localCol:1,localRow:0,mesh:new THREE.Group()};
  decor.push(torch);
  const torchPlacement={wallPoint:[rect.col+1.5,.8,rect.row],wallNormal:[0,0,1],
    baseTransform:{position:[rect.col+1.5,0,rect.row+.5],rotY:0},normalOffset:.012};
  await wall.setPlayerPlacement(torch.id,torchPlacement,{notify:false});
  const savedTorch=wall.getPlayerPlacement(torch.id), torchMesh=torch.mesh.position.toArray();
  const initialTorchSidecar=storage.get(sidecarKey);
  assert.equal(house.demolish(room.id).ok,false,'a mounted item prevents room demolition');
  assert.equal(wall.supportsInteriorPlacement(savedTorch,ctx.InteriorSceneBuilder.buildWallPanels(editLayout.floorSet,editLayout.exitSet,1.75)),true);
  rejectSave=true;
  const failedTurn=house.rotatePiece(room.id);
  assert.match(failedTurn.message,/save/i);
  assert.deepEqual(wall.getPlayerPlacement(torch.id),savedTorch);
  assert.deepEqual(torch.mesh.position.toArray(),torchMesh);
  assert.deepEqual([torch.col,torch.row,torch.localCol,torch.localRow,torch.rotYDeg],[rect.col+1,rect.row,1,0,0]);
  assert.equal(storage.get(sidecarKey),initialTorchSidecar);
  rejectSave=false;
  const turned=house.rotatePiece(room.id);
  assert.equal(turned.ok,true,turned.message);
  const newRect=planner.roomRect(room), turnedTorch=wall.getPlayerPlacement(torch.id);
  assert.deepEqual(Array.from(turnedTorch.wallPoint),[newRect.col+rect.h,.8,newRect.row+1.5]);
  assert.deepEqual(Array.from(turnedTorch.wallNormal).map(v=>v||0),[-1,0,0]);
  assert.deepEqual([torch.localCol,torch.localRow,(torch.rotYDeg+360)%360],[newRect.w-1,1,270]);
  assert.deepEqual(editor.loadFarmLayout().decor.find(o=>o.id===torch.id).wallPlacement,turnedTorch);
  assert.notDeepEqual(torch.mesh.position.toArray(),torchMesh,'mount visual rotates with the room');
  const targetCol=room.col+1,targetRow=room.row;
  assert.equal(house.canMovePieceTo(room.id,targetCol,targetRow),true);
  const movedRoom=house.movePiece(room.id,targetCol,targetRow);
  assert.equal(movedRoom.ok,true,movedRoom.message);
  const lastRect=planner.roomRect(room), movedTorch=wall.getPlayerPlacement(torch.id);
  assert.deepEqual(Array.from(movedTorch.wallPoint),[lastRect.col+lastRect.w,.8,lastRect.row+1.5]);
  assert.equal(wall.supportsInteriorPlacement({...movedTorch,wallPoint:[0,.8,0]},ctx.InteriorSceneBuilder.buildWallPanels(editLayout.floorSet,editLayout.exitSet,1.75)),false);
  assert.deepEqual(editor.loadFarmLayout().decor.find(o=>o.id===torch.id).wallPlacement,movedTorch);
  console.log('farmhand cabins: actual indoor torch room rotation, translation and failed-save rollback passed');
  // A linked primary, its synthetic peer, a chimney and a regular wall torch
  // all share one layout transaction. Use two distinct north-wall compact cells.
  const northRun=windows.__test.buildBoundaryRuns().find(r=>r.pieceId===room.id&&r.side==='north');
  assert.ok(northRun);
  const raw={wallPoint:[room.col+.5,.7,room.row+.075],wallNormal:[0,0,-1],
    baseTransform:{position:[room.col+.5,0,room.row+.5],rotY:180}};
  const roomWindowPlacement=windows.snapExteriorPlayerPlacement('simpleWindow',raw,null,room.id);
  assert.ok(roomWindowPlacement);
  assert.equal(windows.validateExteriorWindowCommit('simpleWindow',roomWindowPlacement,null),true);
  const roomWindow={id:'cabin_room_window',key:'simpleWindow',area:'farm',col:room.col,row:room.row,rotYDeg:180,
    mesh:shared.makeDecorativeFurnitureMesh(room.col,room.row,'simpleWindow',scene).mesh};
  decor.push(roomWindow);
  await wall.setPlayerPlacement(roomWindow.id,roomWindowPlacement,{notify:false});
  await windows.restorePairs({rebuildAfter:false});
  const roomPeer=decor.find(o=>o.linkedWindowPrimaryId===roomWindow.id);
  assert.ok(roomPeer?.derivedLinkedWindow);
  const chimneyResult=house.placeFeature(room.col+1,room.row,room.col+1.5,room.row+.01,'chimney');
  assert.equal(chimneyResult.ok,true,chimneyResult.message);
  const roomChimney=room.features.find(f=>f.type==='chimney');
  assert.match((await windows.shiftInteriorWindow(roomWindow.id,-1)).message,/overlap/,'full frame cannot cross the edge of the room');
  const preShiftRoomPeer=wall.getPlayerPlacement(roomPeer.id);
  const shiftedContact=[preShiftRoomPeer.wallPoint[0]+1,preShiftRoomPeer.wallPoint[1],preShiftRoomPeer.wallPoint[2]];
  const oldTorchContact=wall.getPlayerPlacement(torch.id);
  await wall.setPlayerPlacement(torch.id,{...oldTorchContact,wallPoint:shiftedContact,wallNormal:[0,0,1]},{notify:false});
  assert.match((await windows.shiftInteriorWindow(roomWindow.id,1)).message,/overlap/,'window may not remove another mount’s supporting wall');
  await wall.setPlayerPlacement(torch.id,oldTorchContact,{notify:false});
  assert.equal((await windows.shiftInteriorWindow(roomWindow.id,1)).ok,true);
  assert.equal(wall.getPlayerPlacement(roomWindow.id).houseWindowLink.binding.interiorShift,1);
  const roomMount=mountAt(room,'west');
  assert.ok(roomMount);
  const roomOutdoor={id:'room_exterior_torch',key:'wallTorch',area:'farm',col:Math.floor(roomMount.wallPoint[0]),row:Math.floor(roomMount.wallPoint[2]),rotYDeg:0,
    mesh:shared.makeDecorativeFurnitureMesh(room.col,room.row,'wallTorch',scene).mesh};
  decor.push(roomOutdoor);
  await wall.setPlayerPlacement(roomOutdoor.id,roomMount,{notify:false});
  const roomOutdoorBefore=wall.getPlayerPlacement(roomOutdoor.id);
  const roomOutdoorMesh=roomOutdoor.mesh.position.toArray();
  const firstRoom=planner.roomRect(room), firstHearth=house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id);
  const firstWindow=wall.getPlayerPlacement(roomWindow.id), firstPeer=wall.getPlayerPlacement(roomPeer.id);
  const firstTorch=wall.getPlayerPlacement(torch.id), initialSidecar=storage.get(sidecarKey), firstLayout=storage.get(editor.farmLayoutKey());
  const firstWindowMesh=roomWindow.mesh.position.toArray(), firstPeerMesh=roomPeer.mesh.position.toArray();
  rejectSave=true;
  const rejected=house.rotatePiece(room.id);
  assert.match(rejected.message,/save/i);
  assert.equal(room.features.find(f=>f.id===roomChimney.id),roomChimney,'chimney record itself is restored');
  assert.deepEqual(wall.getPlayerPlacement(roomWindow.id),firstWindow);
  assert.deepEqual(wall.getPlayerPlacement(roomOutdoor.id),roomOutdoorBefore);
  assert.deepEqual(roomOutdoor.mesh.position.toArray(),roomOutdoorMesh);
  assert.deepEqual(wall.getPlayerPlacement(roomPeer.id),firstPeer);
  assert.deepEqual(wall.getPlayerPlacement(torch.id),firstTorch);
  assert.deepEqual(roomWindow.mesh.position.toArray(),firstWindowMesh);
  assert.deepEqual(roomPeer.mesh.position.toArray(),firstPeerMesh);
  assert.deepEqual(house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id),firstHearth);
  assert.equal(storage.get(sidecarKey),initialSidecar);
  assert.equal(storage.get(editor.farmLayoutKey()),firstLayout);
  rejectSave=false;
  const combinedTurn=house.rotatePiece(room.id);
  assert.equal(combinedTurn.ok,true,combinedTurn.message);
  const turnedOutdoor=wall.getPlayerPlacement(roomOutdoor.id);
  assert.equal(turnedOutdoor.cabinWallMount.side,'north');
  assert.deepEqual(Array.from(turnedOutdoor.wallNormal),[0,0,-1]);
  assert.ok(Math.abs(turnedOutdoor.cabinWallMount.v01-roomOutdoorBefore.cabinWallMount.v01)<1e-8);
  assert.notDeepEqual(roomOutdoor.mesh.position.toArray(),roomOutdoorMesh);
  const nextRoom=planner.roomRect(room), nextHearth=house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id);
  const nextWindow=wall.getPlayerPlacement(roomWindow.id), nextPeer=wall.getPlayerPlacement(roomPeer.id);
  assert.equal(nextWindow.houseWindowLink.binding.side,'east');
  assert.equal(nextWindow.houseWindowLink.peerId,roomPeer.id);
  assert.equal(nextPeer.houseWindowLink.role,'derived');
  assert.deepEqual(Array.from(nextPeer.wallPoint),[nextRoom.col+firstRoom.h,firstPeer.wallPoint[1],nextRoom.row+firstPeer.wallPoint[0]-firstRoom.col]);
  assert.deepEqual([roomPeer.ownerPieceId,roomPeer.localCol,roomPeer.localRow],[room.id,nextRoom.w-1,Math.floor(firstPeer.wallPoint[0]-firstRoom.col)]);
  assert.equal(house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id).yaw,-Math.PI/2);
  assert.deepEqual([nextHearth.cx,nextHearth.cz],[nextRoom.col+firstRoom.h-(firstHearth.cz-firstRoom.row),nextRoom.row+firstHearth.cx-firstRoom.col]);
  assert.equal(room.features.find(f=>f.id===roomChimney.id).side,'east');
  assert.equal(windows.getExteriorWindowCuts(room,room.id).find(c=>c.id===roomWindow.id).side,'east');
  assert.deepEqual(windows.getInteriorWallOpenings().find(c=>c.id===roomWindow.id).center,nextPeer.wallPoint);
  assert.notDeepEqual(roomWindow.mesh.position.toArray(),firstWindowMesh);
  assert.notDeepEqual(roomPeer.mesh.position.toArray(),firstPeerMesh);
  assert.deepEqual(editor.loadFarmLayout().decor.find(o=>o.id===roomWindow.id).wallPlacement,nextWindow);
  assert.equal(house.demolish(room.id).ok,false,'a fixture-bearing room may not be demolished');
  await windows.restorePairs({rebuildAfter:false});
  assert.equal(decor.filter(o=>o.linkedWindowPrimaryId===roomWindow.id).length,1);
  assert.deepEqual(wall.getPlayerPlacement(roomPeer.id),nextPeer);
  // Cover only the window cell, not the chimney further down the same
  // east wall. Both the interior aperture and the outside cut must survive.
  inventory.smallDeed=5;
  const windowOnly=house.placeDeed('smallRoom',room.col+room.w,room.row-1);
  assert.equal(windowOnly.ok,true,windowOnly.message);
  const beforeWindowOnly=storage.get(editor.farmLayoutKey());
  assert.match(house.build(windowOnly.addition.id).message,/cover a window/);
  assert.equal(storage.get(editor.farmLayoutKey()),beforeWindowOnly);
  assert.equal(house.demolish(windowOnly.addition.id).ok,true);
  // Join against the east wall: the foundation exists, but construction
  // would cover two attached fixtures, so must not mutate the saved cabin.
  inventory.smallDeed=5;
  const obstruct=house.placeDeed('smallRoom',room.col+room.w,room.row);
  assert.equal(obstruct.ok,true,obstruct.message);
  const obstructionLayout=storage.get(editor.farmLayoutKey()), obstructionSidecar=storage.get(sidecarKey);
  assert.match(house.build(obstruct.addition.id).message,/cover an existing entrance or chimney|cover a window/);
  assert.equal(obstruct.addition.stage,'foundation');
  assert.equal(storage.get(editor.farmLayoutKey()),obstructionLayout);
  assert.equal(storage.get(sidecarKey),obstructionSidecar);
  assert.equal(house.demolish(obstruct.addition.id).ok,true);
  // An otherwise valid addition on the north side would swallow only the
  // outdoor torch. Its slot must block that construction too.
  const mountObstruction=house.placeDeed('smallRoom',room.col,room.row-2);
  assert.equal(mountObstruction.ok,true,mountObstruction.message);
  assert.match(house.build(mountObstruction.addition.id).message,/cover a window|fixture|decoration|mount/);
  assert.equal(mountObstruction.addition.stage,'foundation');
  assert.equal(house.demolish(mountObstruction.addition.id).ok,true);
  // Add a clear wing westwards, which shifts the existing indoor origins.
  const added=house.placeDeed('smallRoom',room.col-2,room.row);
  assert.equal(added.ok,true,added.message);
  const additionLayout=storage.get(editor.farmLayoutKey()), additionSidecar=storage.get(sidecarKey);
  rejectSave=true;
  const failedBuild=house.build(added.addition.id);
  assert.match(failedBuild.message,/save/i);
  assert.equal(added.addition.stage,'foundation');
  assert.equal(storage.get(editor.farmLayoutKey()),additionLayout);
  assert.equal(storage.get(sidecarKey),additionSidecar);
  rejectSave=false;
  const builtWithFixtures=house.build(added.addition.id);
  assert.equal(builtWithFixtures.ok,true,builtWithFixtures.message);
  const expandedRoom=planner.roomRect(room), expandedPeer=wall.getPlayerPlacement(roomPeer.id);
  assert.notDeepEqual(expandedRoom,nextRoom,'the new west room changes the existing indoor origin');
  assert.deepEqual(Array.from(expandedPeer.wallPoint),[nextPeer.wallPoint[0]+expandedRoom.col-nextRoom.col,nextPeer.wallPoint[1],nextPeer.wallPoint[2]+expandedRoom.row-nextRoom.row]);
  assert.deepEqual(wall.getPlayerPlacement(roomWindow.id),nextWindow,'an unaffected exterior window keeps its exact slot');
  assert.equal(house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id).cx,nextHearth.cx+expandedRoom.col-nextRoom.col);
  rejectSave=true;
  const failedDemolition=house.demolish(added.addition.id);
  assert.match(failedDemolition.message,/save/i);
  assert.ok(pieces.includes(added.addition));
  assert.deepEqual(wall.getPlayerPlacement(roomPeer.id),expandedPeer);
  rejectSave=false;
  assert.equal(house.demolish(added.addition.id).ok,true);
  assert.deepEqual(wall.getPlayerPlacement(roomPeer.id),nextPeer);
  assert.deepEqual(house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id),nextHearth);
  assert.deepEqual(wall.getPlayerPlacement(primary.id),before,'other household window remains unchanged');
  // Translate the actual furnished room, then rehydrate the resulting
  // primary, peer and hearth through the normal world-layout restorer.
  const targetRoomCol=room.col-1,targetRoomRow=room.row;
  assert.equal(house.canMovePieceTo(room.id,targetRoomCol,targetRoomRow),true);
  rejectSave=true;
  assert.match(house.movePiece(room.id,targetRoomCol,targetRoomRow).message,/save/i);
  assert.deepEqual(wall.getPlayerPlacement(roomWindow.id),nextWindow);
  assert.deepEqual(wall.getPlayerPlacement(roomPeer.id),nextPeer);
  rejectSave=false;
  const combinedMove=house.movePiece(room.id,targetRoomCol,targetRoomRow);
  assert.equal(combinedMove.ok,true,combinedMove.message);
  const relocatedRoom=planner.roomRect(room), relocatedWindow=wall.getPlayerPlacement(roomWindow.id), relocatedPeer=wall.getPlayerPlacement(roomPeer.id);
  assert.ok(Math.abs(relocatedWindow.wallPoint[0]-(nextWindow.wallPoint[0]-1))<1e-6);
  assert.deepEqual(relocatedWindow.houseWindowLink.binding,nextWindow.houseWindowLink.binding);
  assert.deepEqual(Array.from(relocatedPeer.wallPoint),[nextPeer.wallPoint[0]+relocatedRoom.col-nextRoom.col,nextPeer.wallPoint[1],nextPeer.wallPoint[2]+relocatedRoom.row-nextRoom.row]);
  const relocatedHearth=house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id);
  const relocatedOutdoor=wall.getPlayerPlacement(roomOutdoor.id);
  assert.deepEqual(Array.from(relocatedOutdoor.wallPoint),[turnedOutdoor.wallPoint[0]-1,turnedOutdoor.wallPoint[1],turnedOutdoor.wallPoint[2]]);
  const relocatedLayout=editor.loadFarmLayout();
  house.clearAll();decor.length=0;
  house.seedStarter(26,2);
  editor.applyFarmLayoutObjects(relocatedLayout);
  await windows.restorePairs({rebuildAfter:false});
  const reloadedRoom=pieces.find(p=>p.id===room.id), reloadedRoomPeer=decor.find(o=>o.linkedWindowPrimaryId===roomWindow.id);
  assert.ok(reloadedRoom && reloadedRoomPeer);
  assert.deepEqual(wall.getPlayerPlacement(roomOutdoor.id),relocatedOutdoor);
  assert.ok(decor.find(o=>o.id===roomOutdoor.id),'exterior mount restores as one ordinary furnishing');
  assert.equal(wall.getPlayerPlacement(outsideTorch.id).cabinWallMount.pieceId,cabin.id);
  assert.equal(wall.getPlayerPlacement(primary.id).houseWindowLink.binding.interiorShift,-1);
  assert.deepEqual(wall.getPlayerPlacement(peer.id),peerBefore,'shift persists through whole home movement and world reload');
  assert.equal(reloadedRoomPeer.id,roomPeer.id);
  assert.equal(reloadedRoomPeer.ownerPieceId,room.id);
  assert.deepEqual(wall.getPlayerPlacement(roomWindow.id),relocatedWindow);
  assert.deepEqual(Array.from(wall.getPlayerPlacement(roomPeer.id).wallPoint),Array.from(relocatedPeer.wallPoint));
  assert.deepEqual(house.computeInteriorLayout().hearths.find(h=>h.featureId===roomChimney.id),relocatedHearth);
  assert.equal(windows.getExteriorWindowCuts(reloadedRoom,room.id).find(c=>c.id===roomWindow.id).side,'east');
  console.log('farmhand cabins: shifted windows, exterior and interior mounts, chimney, room turn, blocked construction, safe expansion and demolition with save rollback passed');

  console.log('farmhand cabins: linked-window whole-cabin movement, foreign-slot obstruction, sidecar and layout rollback, indoor fixture parity and committed sidecar recovery passed');
}
testCabinWindowRelocation().then(()=>console.log('farmhand cabins: compressed geometry, private expansion, full interiors, connected moves/turns, furniture rollback, removal, joined roofs, private chimneys and fixture save/reload passed')).catch(error=>{console.error(error);process.exitCode=1;});
