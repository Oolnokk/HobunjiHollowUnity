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
  COLS, ROWS, TileType: { GRASS:'grass', PATH:'path', ROCK:'rock', TILLED:'tilled' }, CropType: { NONE:'' },
  getGrid:()=>grid, getHousePieces:()=>pieces, setHousePieces:value=>{pieces=value;}, getFarmBuildings:()=>[],
  getPlayerData:()=>profile, hasFarmPermission:access.hasFarmPermission, getPieceCatalog:()=>catalog,
  getHousePieceCatalog:()=>catalog, inventory, clampInventoryStack(){},
  threeContainer:{addEventListener(){}}, scene, worldObjects:objects, loadHousePieceFaceTexture:()=>new THREE.MeshLambertMaterial(),
  debugLog(){}, markTileDirty(){}, recomputeWater(){}, saveMemberWorldData(){return !rejectMemberSave;},
  getShippingBoxObject:()=>null, getSupplyBoxObject:()=>null, createDayOneTile:()=>({type:'grass'}),
  DECORATIVE_FURNITURE_DEFS:{basicBed:{}}, getInteriorScene:()=>scene, getScene:()=>scene, getBarnTiers:()=>({}),
  makeDecorativeFurnitureMesh:()=>({mesh:new THREE.Group()}), registerChairNpcStation(){return null;}, normalizeNpcArea:area=>area,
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
assert.equal(house.placeCabin('b',6,4).ok,true); // touching cabins: still two isolated homes
assert.equal(house.placeCabin('c',8,4).ok,true);
assert.deepEqual(Array.from(pieces.filter(p=>p.homeId),p=>p.cabinSlot),[0,1,2]);
assert.deepEqual(Array.from(a._mesh.scale.toArray()),[.5,1,.5]);
assert.deepEqual(Array.from(a._mesh.position.toArray()),[4,0,4]);
const compressed = new THREE.Box3().setFromObject(a._mesh).getSize(new THREE.Vector3());
a._mesh.scale.set(1,1,1);
const authored = new THREE.Box3().setFromObject(a._mesh).getSize(new THREE.Vector3());
a._mesh.scale.set(.5,1,.5);
for (const axis of ['x','z']) assert.ok(Math.abs(compressed[axis]-authored[axis]*.5)<1e-6);
assert.ok(Math.abs(compressed.y-authored.y)<1e-6,'height preserved on real generated geometry');

assert.deepEqual([a.w,a.h],[2,2]);
assert.equal(objects.get('4,4').id,a.id);
assert.equal(objects.get('5,5').type,'house_entrance');
assert.equal(objects.get('5,6').type,'house_entrance_approach');
assert.equal(objects.get('4,6'),undefined);
const room=planner.roomRect(a);
assert.deepEqual([room.w,room.h],[8,8]);
assert.deepEqual(planner.roomRect('house_starter'),original);
const layout=house.computeInteriorLayout();
assert.equal(layout.doors.length,4);
assert.equal(layout.partitions.length,1,'only farmhouse rooms join; adjacent cabins never share a wall');
for (const cabin of pieces.filter(p=>p.homeId)) {
  const roof = cabin._mesh.children.find(m=>m.userData.housePieceRoofOnly);
  assert.ok(roof && roof.userData.housePieceRoofExtension===false,'adjacent separate households never extend roofs into each other');
}
assert.equal(layout.floorSet.size, 48+36+1+3*64);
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
rejectSave=true;
assert.equal(house.moveCabin(a.id,12,4).ok,false);
assert.equal(a.col,4);
rejectSave=false;
assert.equal(house.moveCabin(a.id,12,4).ok,true);
assert.equal(a.col,12);
assert.deepEqual(planner.roomRect(a),room,'cabin relocation never moves indoor coordinates');
assert.equal(house.moveHouse(24,10).ok,true);
assert.equal(a.col,12,'moving the main farmhouse does not move cabins');
const player={};
assert.equal(spawn.frontDoor().pieceId,'house_starter');
assert.equal(spawn.frontDoor('home:a').pieceId,a.id);
assert.equal(spawn.frontDoor('home:visitor'),null);
assert.equal(objects.get('13,5').onAction('obj_enter_house').ok,true,'owner can visit a built cabin');
assert.equal(selected.id,a.id);
assert.equal(access.ownsHome(null),true);
assert.equal(access.ownsHome(a.homeId),false,'entrance permission never grants ownership');
assert.equal(access.canVisitHome('home:missing'),false);
profile={worldId:'world',characterId:'visitor',membershipRole:'visitor',isWorldOwner:false};
assert.equal(access.canVisitHome(null),true,'preserve farmhouse visit access');
assert.equal(access.ownsHome(null),false);
assert.equal(access.canVisitHome(a.homeId),false,'unaccepted visitors cannot enter cabins');
assert.equal(objects.get('13,5').getButtons()[0].allowed,false);
assert.equal(objects.get('13,5').onAction('obj_enter_house').ok,false);
// Switch character without changing layout. Private door and normal login route to its real entrance.
profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:a',kind:'cabin'}};
assert.equal(access.ownsHome(a.homeId),true);
assert.equal(access.ownsHome(null),false);
assert.equal(access.ownsHome('home:b'),false);
assert.equal(access.canVisitHome('home:b'),true);
assert.equal(objects.get('7,5').onAction('obj_enter_house').ok,true,'accepted farmhand visits another resident');
assert.equal(selected.id,house.cabinForHome('home:b').id);
assert.equal(house.moveCabin(a.id,14,4).ok,false);
assert.equal(house.placeCabin('a',14,4).ok,false);
assert.equal(objects.get('13,5').onAction('obj_enter_house').ok,true);
assert.equal(selected.id,a.id);
assert.equal(spawn.placeInFarmhouse({player,TILE:1,homeId:'home:a',enterInterior:shared.enterInterior}),true);
assert.equal(player.x,13.5); assert.equal(player.y,6.5);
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
assert.equal(restored.col,12);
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
assert.equal(cabinEntrance.col,13); assert.equal(cabinEntrance.row,6);
assert.equal(pathing.isNpcTileWalkable('farm',13,6),true,'reserved exterior approach is walkable to NPCs');
assert.equal(pathing.isNpcTileWalkable('farm',13,5),false,'house wall remains solid');
assert.equal(pathing.findNpcAreaLink('farm','interior',{toHomeId:'home:a'}).spawn.r,cabinEntrance.targetRow);
assert.equal(pathing.findNpcAreaLink('farm','interior').spawn.r,ownerEntrance.targetRow);
assert.equal(pathing.findNpcAreaLink('interior','farm',{fromHomeId:'home:a'}).spawn.c,13);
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
assert.equal(house.placeDeed('smallRoom',14,4).ok,false); // No land alteration grant.
profile.farmhandPermissions={alterFarm:true};
assert.equal(house.placeDeed('smallRoom',8,4).ok,false,'cannot attach to B’s home');
assert.equal(house.placeDeed('smallRoom',12,6).ok,false,'cannot swallow the starter’s approach');
assert.equal(house.placeDeed('smallRoom',28,13).ok,false,'cannot attach a cabin deed to the farmhouse');
rejectSave=true;
assert.equal(house.placeDeed('smallRoom',14,4).ok,false);
assert.equal(inventory.smallDeed,5);
assert.equal(objects.get('14,4'),undefined);
rejectSave=false;
rejectMemberSave=true;
assert.equal(house.placeDeed('smallRoom',14,4).ok,false);
assert.equal(inventory.smallDeed,5,'member save failure refunds the deed');
assert.equal(objects.get('14,4'),undefined);
assert.equal(editor.loadFarmLayout().housePieces.filter(p=>p.homeId==='home:a').length,1,'compensation removed the persisted foundation');
rejectMemberSave=false;
assert.equal(house.previewDeedPlacement('smallRoom',14,4).valid,true);
assert.equal(house.previewDeedPlacement('smallRoom',12,6).valid,false);
assert.equal(house.placeDeed('smallRoom',14,4).ok,true);
const extra = pieces.find(p=>p.homeId==='home:a' && p.pieceKey==='smallRoom');
assert.equal(inventory.smallDeed,4);
assert.deepEqual([extra.w,extra.h,extra.authoredW,extra.authoredH],[2,2,3,3]);
assert.equal(extra.stage,'foundation');
assert.equal(house.cabinForHome('home:a').id,starter.id);
assert.equal(house.placeDeed('smallRoom',16,4).ok,false,'new additions must touch a built room');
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
assert.equal(house.placeDeed('largeWing',16,4).ok,true);
const wing = pieces.find(p=>p.homeId==='home:a' && p.pieceKey==='largeWing');
assert.deepEqual([wing.w,wing.h],[3,4]);
assert.equal(house.build(wing.id).ok,true);
assert.deepEqual([planner.roomRect(wing).w,planner.roomRect(wing).h],[10,14]);
assert.equal(house.placeDeed('smallRoom',19,4).ok,false,'bounded independent cabin slot cannot overflow');
assert.equal(house.rotatePiece('house_starter_annex').ok,false);
assert.equal(house.moveHouse(24,2).ok,false);
const wingRect=planner.roomRect(wing);
profile={worldId:'world',characterId:'owner',membershipRole:'owner',isWorldOwner:true};
const farmAdapter=ctx.FarmLayoutEditor.createAdapter();
assert.equal(farmAdapter.getPieces().filter(p=>p.homeId==='home:a').length,1);
assert.equal(farmAdapter.getPieces().find(p=>p.homeId==='home:a').rooms,3);
rejectSave=true;
assert.equal(house.moveCabin(starter.id,12,15).ok,false);
assert.equal(wing.row,4);
rejectSave=false;
assert.equal(house.moveCabin(starter.id,12,15).ok,true);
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
  TileType:{ROCK:'rock'}, interiorGrid:editGrid, npcWalkers:[],
  _interiorRoomDoorTiles:new Set(), _interiorArrivalTiles:new Set(),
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
  ctx._interiorArrivalTiles = new Set(editLayout.doors.map(d=>d.enter.c+','+d.enter.r));
  realEdits.syncFurnitureWithIndoorRoomOrigins();
};
for(const obj of decor) if(!obj.mesh) obj.mesh=new THREE.Group();
const liveWing=pieces.find(p=>p.id===wing.id), liveExtra=pieces.find(p=>p.id===extra.id);
const tableRect=planner.roomRect(liveWing);
const table={id:'test-table',key:'testTable',area:'interior',ownerPieceId:liveWing.id,localCol:2,localRow:3,col:tableRect.col+2,row:tableRect.row+3,rotYDeg:0,mesh:new THREE.Group()};
table.mesh.position.set(table.col+1,0,table.row+.5);decor.push(table);
const foreignRoom=planner.roomRect(north.id);
assert.equal(house.movePiece(liveWing.id,14,17).ok,false,'owner cannot rearrange another household');
profile={worldId:'world',characterId:'a',membershipRole:'farmhand',isWorldOwner:false,residence:{id:'home:a'},farmhandPermissions:{alterFarm:true}};
assert.equal(house.canMovePieceTo(liveExtra.id,20,20),false,'bridge room cannot disconnect the wing');
assert.equal(house.demolish(starter.id).ok,false,'starter residence is permanent');
assert.equal(house.demolish(liveWing.id).ok,false,'furnished rooms cannot be demolished');
assert.equal(house.canMovePieceTo(liveWing.id,14,17),true);
ctx.npcWalkers.push({area:'interior',root:{position:{x:tableRect.col+.5,z:tableRect.row+.5}}});
assert.equal(house.movePiece(liveWing.id,14,17).ok,false,'occupied rooms cannot strand their residents');
ctx.npcWalkers.length=0;
rejectSave=true;
assert.equal(house.movePiece(liveWing.id,14,17).ok,false);
assert.deepEqual([liveWing.col,liveWing.row],[16,15]);
assert.deepEqual([table.col,table.row],[tableRect.col+2,tableRect.row+3]);
rejectSave=false;
assert.equal(house.movePiece(liveWing.id,14,17).ok,true);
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
assert.equal(house.placeDeed('smallRoom',10,15).ok,true);
const foundation=pieces.find(p=>p.homeId==='home:a' && p.stage==='foundation');
assert.equal(house.canMovePieceTo(foundation.id,12,13),true);
assert.equal(house.movePiece(foundation.id,12,13).ok,true);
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
assert.match(house.moveCabin(liveStarter.id,fc+1,fr).message,/mounted cabin windows/);
profile=priorProfile;
delete ctx.HouseWindowLinkage;
assert.equal(placeChimney().ok,true);
const chimney=liveStarter.features.find(f=>f.type==='chimney');
assert.ok(liveStarter._mesh.children.some(m=>m.userData.isChimney));
assert.ok(house.computeInteriorLayout().hearths.some(h=>h.featureId===chimney.id&&h.cx===starterRect.col+2&&h.cz===starterRect.row+.5));
assert.equal(house.rotatePiece(reloadedWing.id).ok,false,'remove architectural hearths before editing room arrangement');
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
console.log('farmhand cabins: compressed geometry, private expansion, full interiors, connected moves/turns, furniture rollback, removal, joined roofs, private chimneys and fixture save/reload passed');
