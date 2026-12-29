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
let pieces = [], decor = [], saves = 0, selected = null, rejectSave = false;
planner.init({ cabinInteriorRow: 102, interiorCols:108, interiorRows:112 });
const shared = {
  COLS, ROWS, TileType: { GRASS:'grass', PATH:'path', ROCK:'rock', TILLED:'tilled' }, CropType: { NONE:'' },
  getGrid:()=>grid, getHousePieces:()=>pieces, setHousePieces:value=>{pieces=value;}, getFarmBuildings:()=>[],
  getPlayerData:()=>profile, hasFarmPermission:access.hasFarmPermission, getPieceCatalog:()=>({starter:{w:4,h:3}}),
  getHousePieceCatalog:()=>({starter:{w:4,h:3}}),
  threeContainer:{addEventListener(){}}, scene, worldObjects:objects, loadHousePieceFaceTexture:()=>new THREE.MeshLambertMaterial(),
  debugLog(){}, markTileDirty(){}, recomputeWater(){}, saveMemberWorldData(){},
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
  saveFarmLayout() { saves++; return !rejectSave && editor.saveFarmLayout(); },
  onPieceGeometryChanged:()=>house.computeInteriorLayout(),
  canEnterCabin:access.canVisitHome,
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
console.log('farmhand cabins: real geometry, isolated interiors, world layout, membership, resident visits, private ownership, and relocation passed');
