'use strict';
// Farm Layout editor + production-building rotation, executed against the real
// farm-production.js and farm-layout-editor.js modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const COLS = 20, ROWS = 20;
const objects = new Map(); // Shared tile occupancy (FarmBuildings/worldObjects stand-in).
let allowed = true, saves = 0;
const rotations = []; // Mesh rotations applied by the production module.
const context = { console, Math, Number, JSON, setInterval: () => 1, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} } };
context.window = context;
context.FarmWorldSettings = { current: () => ({}), read: () => ({ meta: {}, world: null }) };
context.AuthoredFurniture = { load: async () => ({ parts: [] }), buildGroup: () => {
  const mesh = { userData: {}, position: { set() {} }, rotation: {}, traverse() {} };
  rotations.push(mesh); return mesh;
} };
const excluded = (id, exclude) => typeof exclude?.has === 'function' ? exclude.has(id) : id === exclude; // The module's Set comes from the vm realm.
const barns = [{ id: 'barnA', kind: 'barn', stage: 'built', tier: 'small', col: 12, row: 12, w: 4, h: 3 }];
const moves = [];
context.FarmBuildings = {
  canPlaceAt: (col, row, w, h, exclude) => Number.isInteger(col) && Number.isInteger(row) && col >= 0 && row >= 0 && col + w <= COLS && row + h <= ROWS
    && !Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => objects.get((col + c) + ',' + (row + r)))).flat().some(obj => obj && !excluded(obj.id, exclude))
    && !barns.some(b => !excluded(b.id, exclude) && col < b.col + b.w && col + w > b.col && row < b.row + b.h && row + h > b.row),
  rotateGroup(id) { moves.push({ rotate: id }); return { ok: true, message: 'Rotated barn.' }; },
  clearFootprint() {}, connectedBarnRooms: id => barns.filter(b => b.id === id), label: () => 'Little Barn',
  moveGroup(ids, dCol, dRow) { moves.push({ ids, dCol, dRow }); for (const b of barns) if (ids.includes(b.id)) { b.col += dCol; b.row += dRow; } return { ok: true, message: 'Moved the barn.' }; },
};
vm.createContext(context);
for (const file of ['docs/config/farm-specializations.js', 'docs/js/farm-production.js', 'docs/js/farm-layout-editor.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

const production = context.FarmProduction;
const inventory = {}; let rejectLayout = false;
production.init({ calendar: { day: 1, time01: 0 }, inventory, ITEM_DEFS: {}, COLS, ROWS, scene: { add() {}, remove() {} }, worldObjects: objects,
  hasFarmPermission: () => allowed, getGrid: () => [], surfaceY: () => 0, saveFarmLayout: () => { saves++; return !rejectLayout; }, saveMemberWorldData() {}, showToast() {}, debugLog() {} });

// Compost bins are shipping-box-like: width x ceil(width/2), matching their authored asset.
const defs = context.FARM_SPECIALIZATIONS_CONFIG.buildings;
assert.deepEqual([defs.compostBinSmall, defs.compostBinMedium, defs.compostBinLarge].map(d => [d.w, d.h]), [[2, 1], [3, 2], [4, 2]]);
for (const def of Object.values(defs)) { // Some structures reuse an existing authored mesh (for example, the seed maker uses the compost box).
  const assetKey = def.modelKey || def.key; // Never confuse processor family.base with an authored visual-model alias.
  const asset = JSON.parse(fs.readFileSync('docs/config/furniture-authored/' + assetKey + '.json'));
  assert.equal(asset.footprint.d, def.h, def.key + ' authored depth matches its footprint');
  assert.equal(asset.footprint.w, def.w, def.key + ' authored width matches its footprint');
}

production.load([{ id: 'compost', key: 'compostBinSmall', col: 2, row: 2 }, { id: 'mill', key: 'windmillSmall', col: 6, row: 2 }]);
assert.equal(objects.get('3,2').id, 'compost'); assert.equal(objects.get('2,3'), undefined, 'unrotated compost bin is one tile deep');

// Rotating swaps the footprint, re-registers occupancy and persists the turn.
assert.equal(production.rotate('compost').ok, true);
const compost = production.entries().find(entry => entry.id === 'compost');
assert.equal(compost.rot, 1); assert.deepEqual({ ...production.footprint(compost) }, { w: 1, h: 2 });
assert.ok(objects.get(compost.col + ',' + (compost.row + 1))?.id === 'compost', 'rotated footprint is occupied');
assert.equal(production.serialize().find(record => record.id === 'compost').rot, 1);
production.load(JSON.parse(JSON.stringify(production.serialize())));
assert.equal(production.entries().find(entry => entry.id === 'compost').rot, 1, 'rotation survives reload');
(async () => {
await new Promise(resolve => setImmediate(resolve)); // Authored meshes attach asynchronously.
assert.equal(production.entries().find(entry => entry.id === 'compost').mesh.rotation.y, -Math.PI / 2, 'mesh turns with the footprint');

// The layout adapter lists whole structures and moves them through their authorities.
context.FarmLayoutEditor.init({ getHousePieces: () => [], getFarmBuildings: () => barns, hasFarmPermission: () => allowed, showToast() {}, COLS, ROWS });
const adapter = context.FarmLayoutEditor.createAdapter();
const pieces = adapter.getPieces();
assert.deepEqual(Array.from(pieces, piece => piece.kind).sort(), ['barn', 'production', 'production']);
const mill = pieces.find(piece => piece.id === 'mill');
assert.equal(adapter.canMove(mill, 9, 6), true);
assert.equal(adapter.canMove(mill, 11, 11), false, 'mill cannot overlap the barn');
assert.equal(adapter.move(mill, 9, 6).ok, true);
assert.equal(objects.get('9,6').id, 'mill'); assert.equal(objects.get('6,2'), undefined, 'old footprint is released');
const barn = pieces.find(piece => piece.kind === 'barn');
assert.equal(adapter.canMove(barn, barn.col + 1, barn.row), true, 'a barn may overlap its own current tiles');
assert.equal(adapter.move(barn, barn.col - 2, barn.row).ok, true);
assert.deepEqual({ ...moves[0], ids: Array.from(moves[0].ids) }, { ids: ['barnA'], dCol: -2, dRow: 0 });
assert.equal(adapter.rotate(barn).ok, true);
assert.deepEqual(moves[1], { rotate: 'barnA' }, 'barn rotation goes through its domain authority');
const plan = { type: 'placeFarmPlan', kind: 'production', key: 'compostBinSmall' };
inventory[defs.compostBinSmall.planItem] = 1;
const preview = adapter.previewPlacement({x:5.5,z:8.5}, plan);
assert.equal(preview.valid,true);
rejectLayout = true;
assert.equal(adapter.place({x:5.5,z:8.5},plan).ok,false);
assert.equal(inventory[defs.compostBinSmall.planItem],1,'failed placement refunds the plan');
assert.equal(objects.get(preview.col+','+preview.row),undefined,'failed placement clears occupancy');
rejectLayout = false;
assert.equal(adapter.place({x:5.5,z:8.5},plan).ok,true);
assert.ok(objects.get(preview.col+','+preview.row));
assert.equal(inventory[defs.compostBinSmall.planItem],0);
allowed = false;
assert.equal(adapter.rotate(barn).ok, false);
adapter.refresh();
assert.equal(adapter.canMove(adapter.getPieces()[0], 0, 0), false, 'permission gates every move');
assert.equal(production.rotate('mill').ok, false);
console.log('farm layout editor ok');
})().catch(error => { console.error(error); process.exit(1); });

 
// Real barn domain: rigid connected rooms + attached incubator, blocked destinations,
// persistence-friendly orientation, canonical wall intervals and interior door/trough rotation.
{
  const roomA = { id: 'a', kind: 'barn', tier: 'small', col: 5, row: 5, stage: 'built' };
  const roomB = { id: 'b', kind: 'barn', tier: 'medium', col: 9, row: 5, stage: 'built' };
  const rooms = [roomA, roomB]; // Adjacent rooms with different dimensions.
  const tiles = new Map(), grid = Array.from({length: 30}, () => Array.from({length: 30}, () => ({type:'grass'})));
  let addition = {id:'inc',barnId:'a',col:5,row:4,w:3,h:1}, permitted = true, writes = 0, invalidations = 0;
  const ctx = { console, window:null, LivestockNursery: {} }; ctx.window = ctx; // Skip the browser-only parser bootstrap.
  ctx.BarnIncubator = { rotationParts: () => [addition], applyRotatedParts: plans => { addition = {...plans[0]}; } };
  vm.createContext(ctx);
  for (const file of ['docs/js/farm-buildings.js','docs/js/farm-troughs.js']) vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
  const api = ctx.FarmBuildings;
  const types = Object.fromEntries(['TRENCH','TILLED','RAISED','PADDY','RIVER','STREAM','WATERFALL','RAMP','ROCK','SHRUB','WEEDS','GRASS'].map(key=>[key,key.toLowerCase()]));
  api.init({ TileType:types, COLS:30, ROWS:30, getFarmBuildings:()=>rooms,getHousePieceRects:()=>[],getGrid:()=>grid,worldObjects:tiles,
    hasFarmPermission:()=>permitted, getBarnTiers:()=>({small:{slots:4},medium:{slots:6}}),
    debugLog(){},markTileDirty(){},recomputeWater(){},saveFarmLayout(){writes++;},saveMemberWorldData(){},invalidateBarnInteriors(){invalidations++;} });
  rooms.forEach(api.spawnEntry);
  ctx.FarmTroughs.init({getFarmBuildings:()=>rooms,getBarnTiers:()=>({small:{slots:4},medium:{slots:6}})});
  const before = rooms.map(({id,col,row,w,h,rot})=>({id,col,row,w,h,rot}));
  const originalAddition = {...addition};
  const additionTarget = api.rotateRect(addition,{col:5,row:4,w:8,h:6}); // Block only the turned incubator footprint.
  grid[additionTarget.row][additionTarget.col].crop = 'crop';
  assert.equal(api.rotateGroup('a').ok,false);
  assert.equal(writes,0);
  assert.deepEqual(rooms.map(({id,col,row,w,h,rot})=>({id,col,row,w,h,rot})),before);
  delete grid[additionTarget.row][additionTarget.col].crop;
  grid[4][8].type = 'trench'; // Rotated room A would occupy this tile.
  assert.equal(api.rotateGroup('a').ok,false);
  assert.equal(writes,0);
  grid[4][8].type = 'grass';
  assert.equal(api.rotateGroup('a').ok,true);
  assert.deepEqual([roomA.w,roomA.h,roomA.rot],[3,4,1]);
  assert.deepEqual([addition.w,addition.h],[1,3]);
  assert.equal(api.connectedBarnRooms('a').length,2);
  assert.equal(tiles.get(roomA.col+','+roomA.row).id,'a');
  assert.equal(tiles.get('5,5'),undefined,'old footprint tiles are released');
  assert.equal(tiles.size,32,'exact occupied room area is retained');
  const join = api.localJoin(roomA,api.sharedEdge(roomA,roomB));
  assert.equal(join.side,'east'); assert.equal(join.start,0); assert.equal(join.end,3);
  const map = ctx.FarmTroughs.synthesizeBarnInteriorMapData('map_i_barn_a');
  assert.deepEqual([map.cols,map.rows],[6,8]);
  assert.equal(map.exits[0].direction,'east');
  assert.ok(map.exits[0].tiles.every(([col])=>col===0));
  assert.equal(map.furniture.find(item=>item.troughIndex===0).rotY,0);
  const trough = map.furniture.find(item=>item.troughIndex===0);
  assert.deepEqual([trough.col,trough.row],[4,1],'canonical trough index remains tied to its rotated position');
  for(let i=0;i<3;i++) assert.equal(api.rotateGroup('a').ok,true);
  assert.deepEqual(rooms.map(({id,col,row,w,h,rot})=>({id,col,row,w,h,rot})),before,'four turns return all rooms to their original tiles');
  assert.deepEqual(addition,originalAddition,'four turns return attached incubator to its original tiles');
  assert.equal(invalidations,4);
  permitted=false;assert.equal(api.rotateGroup('a').ok,false);
  permitted=true;
  api.init({ TileType:types, COLS:30, ROWS:30, getFarmBuildings:()=>rooms,getHousePieceRects:()=>[],getGrid:()=>grid,worldObjects:tiles,
    hasFarmPermission:()=>permitted, canRotateBarn:()=>false, debugLog(){},markTileDirty(){},recomputeWater(){},saveFarmLayout(){writes++;},saveMemberWorldData(){} });
  assert.equal(api.rotateGroup('a').ok,false,'cannot rotate from inside a barn');
  assert.equal(writes,4);
  const restored={id:'saved',kind:'barn',tier:'small',col:20,row:20,rot:3,stage:'built'};
  rooms.push(restored);api.spawnEntry(restored);
  assert.deepEqual([restored.w,restored.h,restored.rot],[3,4,3]);
}
