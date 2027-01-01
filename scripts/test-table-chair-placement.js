'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
class Vector3{constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}clone(){return new Vector3(this.x,this.y,this.z);}}
const window={THREE:{Vector3}};
vm.runInNewContext(fs.readFileSync('docs/js/table-chair-placement.js','utf8'),{window,Map,Math,Number,Object,Array});
const api=window.TableChairPlacement;
assert.ok(api);
assert.deepEqual(JSON.parse(JSON.stringify(api.normalize({mode:'orbit',angleDeg:450,distance:.8}))),{mode:'orbit',angleDeg:90,distance:.8});
assert.equal(api.normalize({mode:'edge',side:'diagonal'}),null);
assert.deepEqual(JSON.parse(JSON.stringify(api.localPosition({mode:'orbit',angleDeg:0,distance:.5},2,2))),{x:0,z:1.5});
assert.ok(Math.abs(api.localPosition({mode:'orbit',angleDeg:90,distance:.5},2,2).x-1.5)<1e-9);
assert.deepEqual(JSON.parse(JSON.stringify(api.localPosition({mode:'edge',side:'front',along:0,distance:.25},4,2))),{x:-2,z:1.25});
assert.deepEqual(JSON.parse(JSON.stringify(api.localPosition({mode:'edge',side:'right',along:1,distance:.25},4,2))),{x:2.25,z:1});
const table={position:{x:10,y:0,z:20},rotation:{y:Math.PI/2},updateWorldMatrix(){},localToWorld(v){const c=Math.cos(this.rotation.y),s=Math.sin(this.rotation.y);return new Vector3(this.position.x+c*v.x+s*v.z,v.y,this.position.z-s*v.x+c*v.z);},getWorldPosition(){return new Vector3(this.position.x,this.position.y,this.position.z);}};
const chair={position:{x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;}},rotation:{y:0},updateWorldMatrix(){}};
assert.equal(api.apply(chair,table,{mode:'orbit',angleDeg:0,distance:.5},{width:2,depth:2}),true);
assert.ok(Math.abs(chair.position.x-11.5)<1e-9);
assert.ok(Math.abs(chair.position.z-20)<1e-9);
const forward={x:Math.sin(chair.rotation.y),z:Math.cos(chair.rotation.y)},toTable={x:10-chair.position.x,z:20-chair.position.z};
assert.ok(forward.x*toTable.x+forward.z*toTable.z>0,'chair front faces table centroid');
const parent={position:{x:5,y:0,z:5},rotation:{y:Math.PI/2},updateWorldMatrix(){},worldToLocal(v){const dx=v.x-this.position.x,dz=v.z-this.position.z,c=Math.cos(this.rotation.y),s=Math.sin(this.rotation.y);return new Vector3(c*dx-s*dz,v.y-this.position.y,s*dx+c*dz);}};
const nestedChair={parent,position:{x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z;}},rotation:{y:0},getWorldPosition(){return new Vector3(parent.position.x,parent.position.y,parent.position.z);},updateWorldMatrix(){}};
assert.equal(api.apply(nestedChair,table,{mode:'orbit',angleDeg:0,distance:.5},{width:2,depth:2}),true);
const nestedForward={x:Math.sin(parent.rotation.y+nestedChair.rotation.y),z:Math.cos(parent.rotation.y+nestedChair.rotation.y)};
const nestedWorld={x:parent.position.x+Math.cos(parent.rotation.y)*nestedChair.position.x+Math.sin(parent.rotation.y)*nestedChair.position.z,z:parent.position.z-Math.sin(parent.rotation.y)*nestedChair.position.x+Math.cos(parent.rotation.y)*nestedChair.position.z};
assert.ok(nestedForward.x*(10-nestedWorld.x)+nestedForward.z*(20-nestedWorld.z)>0,'nested chair parent transform preserves world-facing direction');
const farm=fs.readFileSync('docs/js/farm-editor.js','utf8');
assert.match(farm,/tableAttachment: obj\.tableAttachment/);
assert.match(farm,/tuckIn\?\.\(tableAttachment\)/);
assert.match(farm,/npcStationId: obj\.npcStationId/);
const tableSystem=fs.readFileSync('docs/js/furniture-table-system.js','utf8');
assert.match(tableSystem,/seat\.furnitureId/);
// Execute the farm restore loop with the real table registry and transform code.
const decorRestoreStart = farm.indexOf('(layout.decor || []).forEach'); // Exact start of the decor loop in FarmEditor.
const decorRestoreEnd = farm.indexOf('// Manual entrances/chimneys recovered by removal', decorRestoreStart); // End marker remains after the decor loop even when house setup moves earlier.
assert.ok(decorRestoreStart >= 0 && decorRestoreEnd > decorRestoreStart, 'decor restore section can be isolated from farm-editor');
const decorRecordSource = farm.match(/  function restoreDecorRecord\([\s\S]*?\n  \}\n/); // One record of that loop; co-op guests use it too.
assert.ok(decorRecordSource, 'decor record restore can be isolated from farm-editor');
const restoreDecor = new vm.Script(decorRecordSource[0] + farm.slice(decorRestoreStart, decorRestoreEnd));
for (const tableFirst of [true, false]) {
  const restoreWindow = { THREE: { Vector3 } };
  const context = vm.createContext({ window: restoreWindow });
  vm.runInContext(fs.readFileSync('docs/js/table-chair-placement.js', 'utf8'), context);
  vm.runInContext(tableSystem, context);
  const restored = []; // Published records let a moved child resolve its parent during load.
  const stations = new Map(); // Captures the final navigation tile and stable station identity.
  const register = (key, x, z, yaw, area, roles, lookAt, id, stationId) => {
    if (key !== 'chair') return null;
    stations.set(stationId, [Math.floor(x), Math.floor(z)]);
    return stationId;
  };
  restoreWindow.HobunjiFurnitureTableAttachmentMoved = record => {
    assert.ok(restored.some(parent => parent.id === record.tableId), 'parent is visible during child refresh');
    register(record.key, record.mesh.position.x, record.mesh.position.z, 0, record.area,
      null, null, record.id, record.npcStationId);
  };
  const tableRecord = { id: 'table', key: 'tableRound', area: 'interior', col: 4, row: 5, ownerPieceId: 'room' };
  const chairRecord = { id: 'chair', key: 'chair', area: 'interior', col: 4.75, row: 6.75,
    rotYDeg: 180, ownerPieceId: 'room', tableId: 'table', npcStationId: 'saved-chair',
    tableAttachment: { mode: 'orbit', angleDeg: 0, distance: .75 } };
  // Chair-first starts with a stale saved position so adding the parent must refresh the station.
  if (!tableFirst) chairRecord.row -= 1;
  context.layout = { decor: tableFirst ? [tableRecord, chairRecord] : [chairRecord, tableRecord] };
  context.deps = {
    DECORATIVE_FURNITURE_DEFS: { tableRound: { fw: 2, fd: 1 }, chair: { sit: true } },
    getInteriorScene() {},
    makeDecorativeFurnitureMesh(col, row, key, scene, area, yaw) {
      const position = new Vector3(key === 'chair' ? col + .5 : 5.25, 0, key === 'chair' ? row + .5 : 5.5);
      position.set = function (x, y, z) { Object.assign(this, { x, y, z }); };
      const mesh = {
        position, parent: {}, rotation: { y: yaw * Math.PI / 180 },
        getWorldPosition() { return position.clone(); },
        localToWorld(v) { return new Vector3(position.x + v.x, v.y, position.z + v.z); },
      };
      return { mesh };
    },
    interiorFurnitureObjects: restored,
    normalizeNpcArea: area => area,
    registerChairNpcStation: register,
  };
  restoreDecor.runInContext(context);
  assert.deepEqual([...stations], [['saved-chair', [5, 6]]], 'restored station uses the tucked-in chair center in either load order');
}
const game=fs.readFileSync('docs/game.js','utf8');
assert.match(game,/stationId = null/);
assert.match(game,/HobunjiFurnitureTableAttachmentMoved/);
assert.match(game,/const linkedChairs =/);
const grid=fs.readFileSync('docs/js/interior-furniture-grid.js','utf8');
assert.match(grid,/isValidTableAttachment/);
const mapEditor=fs.readFileSync('docs/tools/map-editor/index.html','utf8');
assert.match(mapEditor,/id="propTableMode"/);
assert.match(mapEditor,/if\(tableAttachment\) record\.tableAttachment=tableAttachment/);
const interiorAuthor=fs.readFileSync('docs/tools/building-interior-author/index.html','utf8');
assert.match(interiorAuthor,/if\(tableAttachment\)f\.tableAttachment=tableAttachment/);
assert.match(interiorAuthor,/TableChairPlacement\?\.apply/);
// Physical collision is independent of tile occupancy.
const collisionA={x:0,z:0,width:1,depth:1,yaw:0};
assert.equal(api.overlapsFootprints(collisionA,{x:.5,z:0,width:1,depth:1,yaw:0}),true);
assert.equal(api.overlapsFootprints(collisionA,{x:1,z:0,width:1,depth:1,yaw:0}),false);
assert.equal(api.overlapsFootprints(collisionA,{x:.5,z:0,width:1,depth:1,yaw:Math.PI/4}),true);
assert.equal(api.modeForTable('tableRound'),'orbit');
assert.equal(api.modeForTable('tableLong'),'edge');

// Parent changes update only its children, never NPCs belonging to unrelated furniture.
const refreshChair={
  position:new Vector3(0,0,0),rotation:{y:0},parent:{},
  getWorldPosition(){return this.position.clone();},updateWorldMatrix(){},
};
refreshChair.position.set=function(x,y,z){this.x=x;this.y=y;this.z=z;};
refreshChair.position.distanceToSquared=function(v){return (this.x-v.x)**2+(this.y-v.y)**2+(this.z-v.z)**2;};
table.parent={};
let npcMoved=0;
window.HobunjiFurnitureTableAttachmentMoved=()=>npcMoved++;
const entries=[
 {id:'table',root:table,def:{fw:2,fd:2},record:{id:'table'}},
 {id:'chair',root:refreshChair,def:{fw:1,fd:1},record:{id:'chair',tableId:'table',tableAttachment:{mode:'orbit',angleDeg:0,distance:.5}}},
];
assert.equal(api.refreshArea('interior',entries,'unrelated'),0);
assert.equal(api.refreshArea('interior',entries,'table'),1);
assert.equal(api.refreshArea('interior',entries,'table'),0);
assert.equal(npcMoved,1);
table.rotation.y+=Math.PI/2;
assert.equal(api.refreshArea('interior',entries,'table'),1);
assert.equal(npcMoved,2);
assert.equal(api.refreshArea('preview:map',entries,'table'),0);
table.rotation.y+=Math.PI/2;
assert.equal(api.refreshArea('preview:map',entries,'table'),1);
assert.equal(npcMoved,2,'preview must not touch NPC station registry');

vm.runInNewContext(fs.readFileSync('docs/js/interior-furniture-grid.js','utf8'),{window,Map,Math,Number,Object,Array,Set});
const child={id:'chair',itemKey:'chairSimpleFurniture',col:4,row:3,tableId:'table',
 tableAttachment:{mode:'orbit',angleDeg:0,distance:.5}};
const parentTable={id:'table',itemKey:'tableRoundFurniture',col:4,row:2};
const interiorGrid=window.InteriorFurnitureGrid;
assert.equal(interiorGrid.isValidTableAttachment(child,[child,parentTable]),true);
assert.deepEqual(JSON.parse(JSON.stringify(interiorGrid.mergedColliders({colliders:[],furniture:[child,parentTable]}).colliders)),[[4,2],[4,3],[5,2],[5,3]],
 'attached chair must not add a separate occupied tile');
const orphan={...child,tableId:'deleted-table'};
assert.equal(interiorGrid.isValidTableAttachment(orphan,[orphan]),false);
assert.deepEqual(JSON.parse(JSON.stringify(interiorGrid.mergedColliders({colliders:[],furniture:[orphan]}).colliders)),[[4,3]],
 'orphaned chair must regain its tile collision');
assert.ok(game.includes('Math.floor(col), tileRow = Math.floor(row)'), 'NPC navigation uses integer tiles');
assert.ok(game.includes('return furnitureId ?'), 'NPC station ids are unique by furniture instance');
assert.match(game,/nearestDetachedChairTile/,'table removal preserves attached chairs');
assert.match(game,/canKeepAttachedChairHere/,'gameplay validates attachment bounds');
const mapEditorCode=fs.readFileSync('docs/tools/map-editor/index.html','utf8');
assert.ok(mapEditorCode.includes('const previewRecord = { ...record'), 'preview uses copies');
assert.match(mapEditorCode,/id="propTableChoice"/,'Map Editor offers a native table selector');
const index=fs.readFileSync('docs/index.html','utf8');
assert.ok(index.includes('js/table-chair-placement.js?v='), 'shared module loads in game');

// A twice-scaled round table still leaves the requested world-space distance from its visible rim.
const scaleTable={
 position:new Vector3(0,0,0),rotation:{y:0},scale:{x:2,y:1,z:2},parent:{},updateWorldMatrix(){},
 localToWorld(v){return new Vector3(v.x*2,v.y,v.z*2);},getWorldPosition(){return this.position.clone();}
};
const scaleChair={
 position:new Vector3(0,0,0),rotation:{y:0},parent:{},updateWorldMatrix(){},
 getWorldPosition(){return this.position.clone();}
};
scaleChair.position.set=function(x,y,z){this.x=x;this.y=y;this.z=z;};
assert.equal(api.apply(scaleChair,scaleTable,{mode:'orbit',angleDeg:0,distance:.5},{width:2,depth:2}),true);
assert.equal(scaleChair.position.z,2.5,'Clearance must not double when table scale doubles');
assert.equal(api.normalize({mode:'edge',side:'front',along:'bogus'}),null);
assert.equal(api.normalize({mode:'orbit',angleDeg:Infinity}),null);
assert.equal(api.normalize({mode:'orbit',distance:NaN}),null);

// Provisional parent transforms must restore BOTH roots when an attached child fails validation.
const transformSource=game.match(/      function canTransformTableWithAttachedChairs\(table, x, y, z, rotYDeg\) \{[\s\S]*?\n      \}/)?.[0];
assert.ok(transformSource,'Table transform transaction helper exists');
const rigTable={id:'parent',key:'tableRound',area:'interior',mesh:{
 position:new Vector3(3,0,3),rotation:{y:0},scale:{x:1,z:1},parent:{},updateWorldMatrix(){},
 localToWorld(v){return new Vector3(this.position.x+v.x,this.position.y+v.y,this.position.z+v.z);},
 getWorldPosition(){return this.position.clone();}
}};
const rigChair={id:'child',key:'chairSimple',area:'interior',tableId:'parent',tableAttachment:{mode:'orbit',angleDeg:0,distance:.5},mesh:{
 position:new Vector3(3,0,4.5),rotation:{y:0},parent:{},updateWorldMatrix(){},
 getWorldPosition(){return this.position.clone();}
}};
for(const rig of [rigTable,rigChair]){
 rig.mesh.position.set=function(x,y,z){this.x=x;this.y=y;this.z=z;};
 rig.mesh.position.copy=function(v){this.x=v.x;this.y=v.y;this.z=v.z;return this;};
}
const env={
 window,Math,interiorFurnitureObjects:[rigTable,rigChair],
 DECORATIVE_FURNITURE_DEFS:{tableRound:{fw:2,fd:2}},
 canKeepAttachedChairHere:chair=>chair.mesh.position.x<10,
};
const canTransform=vm.runInNewContext(transformSource+'; canTransformTableWithAttachedChairs',env);
assert.equal(canTransform(rigTable,20,0,3,0),false);
assert.equal(rigTable.mesh.position.x,3,'Rejected parent must stay in place');
assert.equal(rigChair.mesh.position.x,3,'Rejected child must stay in place');
assert.equal(canTransform(rigTable,5,0,3,0),true);
assert.equal(rigTable.mesh.position.x,3,'Successful dry-run must also restore original parent');
assert.equal(rigChair.mesh.position.z,4.5,'Successful dry-run must restore original child');

const placerCode=fs.readFileSync('docs/js/furniture-placer.js','utf8');
assert.match(game,/function placeTableAttachedChair\(/);
assert.match(game,/placeTableAttachedChair,/);
assert.match(placerCode,/Place at Table/);
assert.match(placerCode,/deps\.placeTableAttachedChair\(/);
assert.match(game,/o\.tableAttachment && o\.tableId === ignoreId/,'Parent table must ignore its own children on provisional moves');
const authorCode=fs.readFileSync('docs/tools/building-interior-author/index.html','utf8');
assert.match(authorCode,/function tableChildCenterOnGrid\(/);
assert.match(authorCode,/var childCenter=tableChildCenterOnGrid\(f\)/);

assert.match(game,/function decorativeFurnitureClaimsInteriorCell\(/,'Partition edit checks physical child positions');
assert.match(game,/other\.tableAttachment \? other\.mesh\.rotation\.y/,'Collision uses live child rotation during table moves');
assert.match(placerCode,/Show Table Chair Debug/,'On-screen table-child diagnostics exist');
assert.match(authorCode,/if\(tableChildCenterOnGrid\(f\)\)return true/,'Old editor origin tiles no longer delete attached chairs');
console.log('table-chair-placement: scale-aware geometry, atomic table moves, direct placement, collision, save/restore and editor integration tests passed');

// Seat slots: one per tile of each side, clockwise from the north side, no free angles.
const round = api.slots('tableRound', 2, 2);
assert.deepEqual(JSON.parse(JSON.stringify(round.map(slot => slot.id))), ['back:0', 'back:1', 'right:0', 'right:1', 'front:0', 'front:1', 'left:0', 'left:1']);
assert.deepEqual(JSON.parse(JSON.stringify(round.map(slot => slot.descriptor.angleDeg))), [202.5, 157.5, 112.5, 67.5, 22.5, 337.5, 292.5, 247.5]);
for (let i = 1; i < round.length; i++) assert.ok((round[i - 1].descriptor.angleDeg - round[i].descriptor.angleDeg + 360) % 360 === 45, 'clockwise pizza slices');
assert.equal(api.slots('tableRound', 3, 3).length, 12, 'slice count follows the footprint');
assert.equal(api.slots('tableLong', 4, 1).length, 10);
assert.equal(api.slots('tableLong', 4, 1, 3).filter(slot => slot.side === 'right').length, 0, 'a long bench does not fit a short end');
for (const slot of [...round, ...api.slots('tableLong', 4, 1)]) {
  const size = slot.descriptor.mode === 'orbit' ? [2, 2] : [4, 1];
  assert.deepEqual(JSON.parse(JSON.stringify(api.coverage(slot.descriptor, ...size))), { side: slot.side, ids: [slot.id] });
}
assert.deepEqual(JSON.parse(JSON.stringify(api.coverage(api.slots('tableRound', 2, 2, 2)[0].descriptor, 2, 2, 2).ids)), ['back:0', 'back:1']);
assert.deepEqual(JSON.parse(JSON.stringify(api.sideCells('back', 2, 2))), [{ x: -0.5, z: -1.5 }, { x: 0.5, z: -1.5 }]);
assert.deepEqual(JSON.parse(JSON.stringify(api.sideCells('left', 4, 1))), [{ x: -2.5, z: 0 }]);
console.log('table-chair-placement: seat slot tests passed');

// Player seats tuck in just behind the watchhouse desk chair, including ones saved farther out.
for (const slot of [...round, ...api.slots('tableLong', 4, 1)]) assert.equal(slot.descriptor.distance, 0.1);
assert.equal(api.tuckIn({ mode: 'edge', side: 'back', along: 0.5, distance: 0.5 }).distance, 0.1);
assert.equal(api.tuckIn({ mode: 'orbit', angleDeg: 0, distance: 0.06 }).distance, 0.06);
assert.equal(api.tuckIn(null), null);
