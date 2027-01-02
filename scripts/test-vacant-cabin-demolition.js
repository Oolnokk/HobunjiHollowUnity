'use strict';
// Exercise owner-only whole-cabin demolition through the real geometry, layout
// save barrier and membership code, with injected storage failures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const storage = new Map();
let rejectKey = null; // Fail the actual storage write, not just a mock result.
const localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { if (key===rejectKey) throw new Error('quota'); storage.set(key, String(value)); },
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
load('docs/js/farm-editor.js');
load('docs/js/farm-layout-editor.js');
const { THREE, FarmAccess: access, FarmMembership: membership, HousePieces: house, FarmhouseRoomPlanner: planner, FarmEditor: editor } = ctx;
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
let pieces = [], decor = [], saves = 0, selected = null, rejectSave = false, rejectMemberSave = false, insideCabin = false, occupied = false;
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
  canPlaceCabinHearth:()=>true, canEnterCabin:access.canVisitHome, canChangeCabinGeometry:()=>!insideCabin, canEmptyCabin:()=>!occupied,
  startSceneTransition:fn=>fn(), enterInterior:(id, featureId)=>{selected={id,featureId};},
};
house.init(shared);
editor.init(shared);
ctx.FarmLayoutEditor.init(shared);
house.seedStarter(26,2);

const key = membership.farmLayoutKey('world');
const saved = () => JSON.parse(storage.get('hobunjiSaveMeta'));
const update = fn => { const meta=saved(); fn(meta.worlds[0]); storage.set('hobunjiSaveMeta',JSON.stringify(meta)); access.invalidateOtherHouseholds(); };
const owner = () => { profile={worldId:'world',characterId:'owner',isWorldOwner:true,membershipRole:'owner'}; ctx.__hobunjiPlayerProfile=profile; };
const farmhand = () => { profile={worldId:'world',characterId:'a',isWorldOwner:false,membershipRole:'farmhand',residence:{id:'home:a'},farmhandPermissions:{alterFarm:true}}; ctx.__hobunjiPlayerProfile=profile; };
assert.equal(house.placeCabin('a',4,4).ok,true);
assert.equal(house.placeCabin('b',10,4).ok,true);
assert.equal(house.placeCabin('c',14,4).ok,true);
assert.equal(house.demolishVacantCabin('home:a').ok,false,'assigned cabin is protected even from owner');
farmhand();
const wing=house.placeDeed('smallRoom',7,4);
assert.equal(wing.ok,true,wing.message);
assert.equal(house.build(wing.addition.id).ok,true);
const foundation=house.placeDeed('smallRoom',7,6);
assert.equal(foundation.ok,true,foundation.message);
assert.equal(house.placeFeature(4,4,4.5,4.01,'chimney').ok,true);
assert.equal(house.demolishVacantCabin('home:a').ok,false,'farmhands cannot demolish their entire cabin');
owner();
update(w => {
  const result=membership.departFarmhand(w,'a','evicted',editor.loadFarmLayout(),24);
  assert.equal(result.ok,true,result.message);
});
assert.equal(access.ownsHome('home:a'),true,'owner may clear furnishings in an unassigned cabin');
assert.equal(access.ownsHome('home:b'),false,'another resident’s cabin remains private');

const moveCabin=house.cabinForHome('home:a');
const beforeCabinMoveMeta=storage.get('hobunjiSaveMeta');
const moveRooms=pieces.filter(piece=>piece.homeId==='home:a').map(piece=>({piece,c:piece.col,r:piece.row,rect:piece.stage==='built' ? planner.roomRect(piece) : null}));
const moveBed=decor.find(item=>item.ownerPieceId==='cabin:home:a');
const moveBedPosition=[moveBed.col,moveBed.row];
const farmLayout=ctx.FarmLayoutEditor.createAdapter();
const vacantPiece=()=>farmLayout.getPieces().find(piece=>piece.homeId==='home:a');
farmhand();
assert.equal(!!farmLayout.canDrag(vacantPiece()),false);
assert.equal(house.moveCabin(moveCabin.id,4,10).ok,false,'former farmhand cannot move the vacant cabin');
owner();
insideCabin=true;
assert.equal(house.moveCabin(moveCabin.id,4,10).ok,false,'owner must be outside before moving cabin geometry');
insideCabin=false;
assert.equal(farmLayout.canDrag(vacantPiece()),true,'vacant cabin remains draggable in the owner layout');
const moved=farmLayout.move(vacantPiece(),4,10);
assert.equal(moved.ok,true,moved.message);
for(const {piece,c,r,rect} of moveRooms) {
  assert.equal(piece.col,c);
  assert.equal(piece.row,r+6);
  if(rect) assert.deepEqual(planner.roomRect(piece),rect,'moving a cabin does not move its internal room');
}
assert.deepEqual([moveBed.col,moveBed.row],moveBedPosition);
assert.equal(storage.get('hobunjiSaveMeta'),beforeCabinMoveMeta,'moving preserves the vacancy and household identity');
assert.equal(editor.loadFarmLayout().housePieces.find(piece=>piece.id===moveCabin.id).row,10);
assert.equal(objects.get('5,11').type,'house_entrance');
assert.equal(objects.get('5,5'),undefined);
farmLayout.refresh(); // Same refresh as the layout modal after a successful drag.
const back=farmLayout.move(vacantPiece(),4,4);
assert.equal(back.ok,true,back.message);
assert.equal(access.ownsHome('home:a'),true);

update(w=>{w.pendingInactivePlotJob={id:'pending'};});
assert.equal(house.demolishVacantCabin('home:a').ok,false,'pending farm job blocks membership/layout change');
update(w=>{delete w.pendingInactivePlotJob;});
assert.equal(house.demolishVacantCabin('home:a').ok,false,'starter bed blocks destruction');
const bed=decor.find(item=>item.ownerPieceId==='cabin:home:a');
decor.splice(decor.indexOf(bed),1);
assert.equal(house.demolishVacantCabin('home:a').ok,false,'saved bed still blocks demolition until its removal is saved');
assert.equal(editor.saveFarmLayout(),true);

const beforeUnknown=storage.get(key);
const hidden=JSON.parse(beforeUnknown); hidden.decor.push({id:'unknown-future',key:'futureFurniture',area:'interior',ownerPieceId:wing.addition.id});
storage.set(key,JSON.stringify(hidden));
assert.equal(house.demolishVacantCabin('home:a').ok,false,'unsupported saved furniture is protected');
storage.set(key,beforeUnknown);
const wallStore={futureMount:{cabinWallMount:{pieceId:wing.addition.id}}};
ctx.WallOrnamentPlacement={getAllPlayerPlacements:()=>wallStore};
assert.equal(house.demolishVacantCabin('home:a').ok,false,'unrestored exterior wall sidecar blocks destruction');
delete wallStore.futureMount;
wallStore.futureIndoor={wallPoint:[planner.roomRect(wing.addition).col,1,planner.roomRect(wing.addition).row]};
assert.equal(house.demolishVacantCabin('home:a').ok,false,'unresolved indoor wall sidecar blocks destruction');
delete wallStore.futureIndoor;
assert.throws(()=>editor.captureFarmLayout(editor.loadFarmLayout(),{removeVacantCabin:{homeId:'home:a'}}),/not prepared/);

insideCabin=true;
assert.equal(house.demolishVacantCabin('home:a').ok,false);
insideCabin=false; occupied=true;
assert.equal(house.demolishVacantCabin('home:a').ok,false);
occupied=false;
farmhand();
assert.equal(house.demolishVacantCabin('home:a').ok,false,'former resident cannot demolish');
owner();
ctx.CalendarSystem={getClockAuthority:()=> 'guest'};
assert.equal(house.demolishVacantCabin('home:a').ok,false,'guest cannot mutate layout');
delete ctx.CalendarSystem;
// Execute the production occupancy adapter with actual actor coordinates.
const gameSource=fs.readFileSync('docs/game.js','utf8');
const occupancySource=gameSource.match(/canEmptyCabin: (homeId => \{[\s\S]*?\n        \}),/)[1];
const actors=[], walkers=[];
ctx.ActorRegistry={getPlayers:()=>actors,areaOf:actor=>actor.area};
const canEmpty=vm.runInContext('(function(TILE,npcWalkers){return '+occupancySource+'})',ctx)(2,walkers);
const bounds=planner.cabinSlotBounds(0);
assert.equal(canEmpty('home:a'),true);
actors.push({x:2*(bounds.col+1),y:2*(bounds.row+1),area:'interior'});
assert.equal(canEmpty('home:a'),false,'actual guest actor coordinate blocks removal');
actors[0].area='farm';
assert.equal(canEmpty('home:a'),true);
walkers.push({area:'interior',root:{position:{x:bounds.col+1,z:bounds.row+1}}});
assert.equal(canEmpty('home:a'),false,'actual NPC position blocks removal');
walkers[0].root.position.x=planner.cabinSlotBounds(1).col+1;
assert.equal(canEmpty('home:a'),true,'occupants in a separate cabin are not affected');
const before=storage.get(key), metaBefore=storage.get('hobunjiSaveMeta');
const b=house.cabinForHome('home:b'), bRoom=planner.roomRect(b);
const oldCabin=house.cabinForHome('home:a'), oldRoom=planner.roomRect(oldCabin);
const doorKey='5,5', approachKey='5,6';
assert.equal(objects.get(doorKey).type,'house_entrance');
assert.equal(objects.get(approachKey).type,'house_entrance_approach');
rejectKey=key;
const failed=house.demolishVacantCabin('home:a');
assert.equal(failed.ok,false,failed.message);
assert.equal(storage.get(key),before);
assert.equal(storage.get('hobunjiSaveMeta'),metaBefore);
assert.equal(house.cabinForHome('home:a'),oldCabin);
assert.deepEqual(planner.roomRect(oldCabin),oldRoom);
assert.equal(objects.get(doorKey).type,'house_entrance');
assert.equal(objects.get(approachKey).type,'house_entrance_approach');
assert.equal(objects.get('7,6').id,foundation.addition.id);
assert.ok(foundation.addition._mesh);
assert.deepEqual(planner.roomRect(b),bRoom);
assert.equal(house.getFixtureInventory().length,0,'failed removal does not mint a recovered chimney');
rejectKey='hobunjiSaveMeta';
const removed=house.demolishVacantCabin('home:a');
assert.equal(removed.ok,true,removed.message);
assert.match(removed.message,/cleanup/);
assert.equal(house.cabinForHome('home:a'),null);
assert.equal(objects.get(doorKey),undefined);
assert.equal(objects.get(approachKey),undefined);
assert.equal(objects.get('7,6'),undefined);
assert.equal(!!planner.roomRect(oldCabin.id),false);
assert.deepEqual(planner.roomRect(b),bRoom);
assert.equal(house.getFixtureInventory(null).filter(f=>f.type==='chimney').length,1);
const receipt=editor.loadFarmLayout();
assert.deepEqual(Array.from(receipt.demolishedCabins),['home:a']);
assert.ok(!receipt.housePieces.some(p=>p.homeId==='home:a'));
assert.equal(saved().worlds[0].vacantCabins[0].id,'home:a','failed metadata cleanup retains a recoverable record');
assert.equal(membership.assignVacantResidence(saved().worlds[0],'a','home:a',receipt).ok,false);
assert.equal(house.demolishVacantCabin('home:a').ok,false,'physical demolition cannot run twice');
rejectKey=null;
assert.equal(editor.saveFarmLayout(),true,'normal save retains durable receipt');
assert.deepEqual(Array.from(editor.inspectFarmRestore().demolishedCabins),['home:a']);
assert.equal(access.finalizeCabinDemolitions(),true);
assert.equal(access.finalizeCabinDemolitions(),true,'cleanup is idempotent');
assert.deepEqual(saved().worlds[0].retiredCabinIds,['home:a']);
assert.equal(saved().worlds[0].vacantCabins.length,0);
assert.equal(access.addFarmhand('a',{alterFarm:true}).ok,true);
assert.equal(saved().worlds[0].members.a.residence.id,'home:a:2','retired cabin ID must not be reused');
assert.equal(house.placeCabin('a',4,4).ok,true);
assert.equal(house.cabinForHome('home:a:2').cabinSlot,0,'freed slot is reusable');
assert.equal(house.cabinForHome('home:b').cabinSlot,1);
const reload=editor.loadFarmLayout();
house.clearAll(); decor.length=0; house.seedStarter(26,2); editor.applyFarmLayoutObjects(reload);
assert.equal(house.cabinForHome('home:a'),null);
assert.ok(house.cabinForHome('home:a:2'));
assert.ok(house.cabinForHome('home:b'));
assert.ok(!decor.some(item=>item.ownerPieceId==='cabin:home:a'));
console.log('vacant cabin demolition: owner and occupant gates, unresolved furnishings, real quota rollback, durable receipt, ID/slot reuse and reload passed');
