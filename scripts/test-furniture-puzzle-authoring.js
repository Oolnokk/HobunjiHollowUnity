#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

const context = { window:{} };
vm.createContext(context);
vm.runInContext(read('docs/js/furniture-puzzle-properties.js'), context);
const api = context.window.FurniturePuzzleProperties;
assert.ok(api, 'shared puzzle schema should install');

const activator = { id:'plate', puzzle:{ role:'activator', behavior:'pressurePlate', channel:'door-a' } };
const mechanism = { id:'door', puzzle:{ role:'mechanism', behavior:'stoneDoor', channel:'door-a', motion:{ axis:'y', distance:1.5 } } };
const result = api.validateWiring([activator, mechanism], [{ id:'wire-a', fromId:'plate', toId:'door' }]);
assert.equal(result.valid, true, JSON.stringify(result));
assert.equal(result.wiring.length, 1);
const migratedMechanism = api.normalizePuzzle(mechanism.puzzle);
assert.equal(migratedMechanism.version, 3);
assert.equal(migratedMechanism.motion.on.position.y, 1.5, 'legacy axis/distance should migrate into the ON transform');
assert.deepEqual(JSON.parse(JSON.stringify(migratedMechanism.motion.off.position)), { x:0, y:0, z:0 });
assert.equal(api.normalizeWiring([...result.wiring, ...result.wiring]).length, 1, 'duplicate graph edges should collapse');

const debrisApi = read('docs/tools/debris-ifier/debrisifier-v50-api.js');
assert.match(debrisApi, /generateOutdoorLocale/);
assert.match(debrisApi, /tagPuzzleFurniture/);
assert.match(read('docs/js/random-outdoor-ruins.js'), /generateLocaleDefs/);

for (const editor of ['docs/tools/locale-editor/index.html', 'docs/tools/map-editor/index.html']) {
  const html = read(editor);
  assert.match(html, /PuzzleWiringEditorAdapter/, `${editor} should expose a wiring adapter`);
  assert.match(html, /puzzle-wiring-editor\.js/, `${editor} should load shared wiring mode`);
  assert.match(html, /puzzleWiring/, `${editor} should persist wiring`);
}
const furnitureEditor = read('docs/tools/furniture-avatar-author/index.html');
assert.match(furnitureEditor, /puzzle-properties\.js/);
const puzzleEditor = read('docs/tools/furniture-avatar-author/puzzle-properties.js');
assert.match(puzzleEditor, /Puzzle Furniture/);
assert.match(puzzleEditor, /puzzleEditOff/, 'furniture editor should provide an OFF-state visual authoring mode');
assert.match(puzzleEditor, /puzzleEditOn/, 'furniture editor should provide an ON-state visual authoring mode');
assert.match(puzzleEditor, /playTransition/, 'furniture editor should preview the authored OFF-to-ON lerp');
assert.match(puzzleEditor, /puzzlePreviewStatus/, 'mobile-visible diagnostics should report transition and collision state');
assert.match(puzzleEditor, /preview\.selectedPartId/, 'OFF/ON state authoring should target individual furniture pieces');
assert.match(puzzleEditor, /scale:\{ x:1, y:1, z:1 \}/, 'new OFF/ON states should begin at identity scale');
assert.match(puzzleEditor, /particleRateScale, opacity:1/, 'new OFF/ON states should begin fully visible');
assert.match(puzzleEditor, /raw === '' \? fallback/, 'blank transition fields must retain identity defaults instead of coercing to zero');
assert.match(puzzleEditor, /importRepoFurnitureBtn'\)\.onclick = \(\) => importRepoFurniture\(\)/, 'repository import button must dynamically invoke the puzzle-aware wrapper');
assert.match(furnitureEditor, /FurniturePuzzleAuthorPreview/, 'editor particle loop should consume the puzzle preview rate multiplier');
const pinnedFurnitureList = furnitureEditor.match(/CURRENT_BUILD_FURNITURE_JSON\s*=\s*(\[[^\]]*\])/);
assert.ok(pinnedFurnitureList, 'commit-pinned fallback furniture catalog exists');
const pinnedFurniturePaths = vm.runInNewContext(pinnedFurnitureList[1]); // Membership matters, not catalog insertion order.
for (const key of ['woodenDoor','trapdoor','ruinGreatDoor','traderSack']) {
  assert.ok(pinnedFurniturePaths.includes('docs/config/furniture-authored/'+key+'.json'), key+' must remain discoverable without GitHub tree discovery');
}
assert.match(read('docs/js/furniture-puzzle-runtime.js'), /registerMap/);
assert.match(read('docs/js/furniture-puzzle-runtime.js'), /particleRateScale/);
const door = JSON.parse(read('docs/config/furniture-authored/woodenDoor.json'));
assert.equal(door.key, 'woodenDoor', 'animated Wooden Door must not overwrite the entry-tunnel door asset');
assert.equal(door.puzzle.directInteraction, true);
assert.equal(door.puzzle.blocksMovement, true);
assert.equal(door.name, 'Wooden Door');
assert.equal(Object.keys(door.puzzle.motion.parts).length, 5, 'wooden door should preserve an OFF/ON transform for every uploaded piece');
const doorSlab = door.parts.find(part => part.name === 'Wooden Door Slab');
assert.ok(doorSlab, 'uploaded moving door slab should be retained');
assert.notDeepEqual(door.puzzle.motion.parts[doorSlab.id].off, door.puzzle.motion.parts[doorSlab.id].on, 'door slab should move between uploaded closed/open poses');
assert.equal(door.puzzle.motion.parts[doorSlab.id].off.rz, 0.985, 'file (11) closed slab transform should be preserved exactly');
assert.equal(door.puzzle.motion.parts[doorSlab.id].on.rz, 91.599, 'file (10) open slab transform should be preserved exactly');
assert.equal(api.normalizePuzzle(door.puzzle).motion.parts[doorSlab.id].on.rz, 91.599, 'shared schema must retain per-piece transforms');


const trapdoor = JSON.parse(read('docs/config/furniture-authored/trapdoor.json')); // Revised six-part geometry plus the recessed black opening.
const trapIndex = JSON.parse(read('docs/config/furniture-authored/index.json')).furniture;
assert.equal(trapIndex.filter(entry => entry.key === 'trapdoor' && entry.file === 'config/furniture-authored/trapdoor.json').length, 1);
assert.deepEqual(trapdoor.footprint, { w:1, d:1 });
assert.equal(trapdoor.parts.length, 7);
const trapPuzzle = api.normalizePuzzle(trapdoor.puzzle);
const plain = value => JSON.parse(JSON.stringify(value));
assert.equal(trapPuzzle.directInteraction, true);
assert.equal(trapPuzzle.blocksMovement, false);
assert.equal(trapPuzzle.motion.durationSeconds, door.puzzle.motion.durationSeconds);
assert.equal(trapPuzzle.motion.reversalSeconds, api.normalizePuzzle(door.puzzle).motion.reversalSeconds);
assert.equal(Object.keys(trapPuzzle.motion.parts).length, trapdoor.parts.length);
const moving = [];
for(const part of trapdoor.parts) {
  const states = trapPuzzle.motion.parts[part.id];
  assert.deepEqual(plain(states.off),part.transform,'OFF must exactly match the revised static transform');
  if(/Slab|Latch/.test(part.name)) {
    moving.push(states);
    assert.deepEqual(plain(states.pitchPivot),{y:-.025,z:.302});
    assert.ok(Math.abs(states.on.rx-states.off.rx-90)<1e-9);
    for(const key of ['x','ry','rz','sx','sy','sz']) assert.equal(states.off[key],states.on[key]);
    assert.ok(states.on.y>states.off.y,'the moving pieces lift upward');
  } else {
    assert.deepEqual(plain(states.off),plain(states.on),'all four frame pieces and the black opening stay fixed');
    assert.equal(api.hingedPartPosition(states,.5),null);
  }
}
assert.equal(moving.length,2);
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const separation = distance(moving[0].off,moving[1].off);
for(let i=0;i<=100;i++){
  const t=i/100;
  const a=api.hingedPartPosition(moving[0],t), b=api.hingedPartPosition(moving[1],t);
  assert.ok(Math.abs(distance(a,b)-separation)<1e-9,'slab and latch stay rigid through the complete pitch arc');
}
for(const states of moving){
  assert.ok(distance(api.hingedPartPosition(states,0),states.off)<1e-9);
  assert.ok(distance(api.hingedPartPosition(states,1),states.on)<1e-9);
}
const invalidPitch=plain(trapdoor.puzzle);
invalidPitch.motion.parts[trapdoor.parts[0].id].on.z+=.1;
assert.equal(api.normalizePuzzle(invalidPitch).motion.parts[trapdoor.parts[0].id].pitchPivot,undefined,'incompatible edited endpoint falls back to linear motion');
assert.match(read('docs/js/furniture-puzzle-runtime.js'), /states\.yawPivot \|\| states\.pitchPivot/);
assert.match(puzzleEditor, /api\.hingedPartPosition\(puzzle\.motion\.parts\[part\.id\],t\)/);


const blackOpening=trapdoor.parts.find(p=>p.id==='trapdoor_black_opening'); // Solid black recessed visual, not a moving door leaf.
assert.equal(blackOpening.color,'#000000');
assert.equal(blackOpening.materialLighting,'unlit');
assert.ok(blackOpening.transform.y<-.2);
assert.equal(blackOpening.transform.sx,1);
assert.equal(blackOpening.transform.sz,1);
assert.deepEqual(trapPuzzle.motion.parts[blackOpening.id].off,trapPuzzle.motion.parts[blackOpening.id].on);

const temple=JSON.parse(read('docs/config/maps/map_i_temple.json')); // Actual prayer, communion, and wedding layouts.
const shrine=JSON.parse(read('docs/config/maps/map_i_temple_shrine.json'));
const workspace=JSON.parse(read('docs/config/town-workspace-v1.json'));
const mapIndex=JSON.parse(read('docs/config/maps/index.json'));
const hatchId='f_temple_shrine_trapdoor';
const down=temple.exits.find(e=>e.requiresOpenFurnitureId===hatchId);
const up=shrine.exits.find(e=>e.targetMap==='map_i_temple');
assert.ok(down && up);
assert.deepEqual(down.tiles,[[5,2]]);
assert.equal(down.targetMap,shrine.id);
assert.equal(down.generateDoor,false);
assert.equal(up.generateDoor,false);
assert.equal(down.playerOnly,true);
assert.equal(up.playerOnly,true);
const templeFloor=new Set(temple.floor.map(pair=>pair.join(',')));
assert.ok(templeFloor.has('5,2')&&!templeFloor.has('4,2')&&!templeFloor.has('5,1'),'hatch occupies the northwest interior corner');
for(const layout of [temple,...temple.layouts]){
  const hatches=layout.furniture.filter(f=>f.id===hatchId);
  assert.equal(hatches.length,1);
  const hatch=hatches[0];
  assert.deepEqual([hatch.col,hatch.row,hatch.rotY],[5,2,180]);
  assert.ok(hatch.floorHatch && hatch.nonColliding);
}
assert.ok(shrine.floor.some(([c,r])=>c===down.spawnCol&&r===down.spawnRow),'arrival is on actual shrine floor');
assert.ok(temple.floor.some(([c,r])=>c===up.spawnCol&&r===up.spawnRow),'return is on actual temple floor');
assert.ok(shrine.furniture.some(f=>f.itemKey==='mineLadderFurniture'&&f.col===up.tiles[0][0]&&f.row===up.tiles[0][1]&&f.nonColliding));
assert.ok(mapIndex.maps.some(m=>m.id===shrine.id));
const wsDown=workspace.maps.find(m=>m.id==='map_i_temple').transitions.find(t=>t.exitId===down.id);
assert.equal(wsDown.targetMapId,shrine.id);
const doorContext={window:{}};
vm.runInNewContext(read('docs/js/interior-door-tiles.js'),doorContext);
const settings=doorContext.window.InteriorDoorTiles.exitSettings(temple,wsDown,templeFloor);
assert.equal(settings.requiresOpenFurnitureId,hatchId);
assert.equal(settings.playerOnly,true);
assert.equal(settings.generateDoor,false);
const gameSource=read('docs/game.js'); // Exercise the actual common player gate, not a duplicate predicate.
const gateSource=gameSource.slice(gameSource.indexOf('function canUseHatchSpot('),gameSource.indexOf('function canUseRoofSpot('));
let liveHatch=null;
const gate=vm.runInNewContext(gateSource+';canUseHatchSpot', {window:{FurniturePuzzleRuntime:{getNode:(scope,id)=>scope==='interiorHatches:map_i_temple'&&id===hatchId?liveHatch:null}}});
assert.equal(gate({},'map_i_temple'),true);
assert.equal(gate(settings,'map_i_temple'),false);
liveHatch={userData:{puzzleActive:false,puzzleProgress:0}};
assert.equal(gate(settings,'map_i_temple'),false);
liveHatch.userData={puzzleActive:true,puzzleProgress:.5};
assert.equal(gate(settings,'map_i_temple'),false);
liveHatch.userData.puzzleProgress=1;
assert.equal(gate(settings,'map_i_temple'),true);
liveHatch.userData.puzzleActive=false;
assert.equal(gate(settings,'map_i_temple'),false,'closing invalidates travel immediately');
assert.match(gameSource,/hatchFloorKeys\.has/);
assert.match(gameSource,/canUseHatchSpot\(t, currentArea\)/);
assert.match(gameSource,/clearMap\?\.\('interiorHatches:'/);

// The shrine keeps the church's actual finishes, but has no glazing or raised roof geometry.
assert.deepEqual(shrine.floorStyle,temple.floorStyle);
assert.equal(shrine.ceiling.material,temple.ceiling.material);
assert.deepEqual(shrine.ceiling.gables,[]);
assert.equal(shrine.interiorLighting.daylightInfluence,0);
assert.ok(!shrine.furniture.some(f=>/window/i.test(f.itemKey)||f.wallOrnamentKey));
assert.equal(shrine.floor.length,12,'three by four sanctum, not a church hall');
assert.equal(new Set(shrine.floor.map(([col])=>col)).size,3);
assert.equal(new Set(shrine.floor.map(([,row])=>row)).size,4);
assert.ok(!shrine.furniture.some(f=>/bench|chair|stool/i.test(f.itemKey)),'no pews');
assert.equal(shrine.furniture.filter(f=>f.itemKey==='candleTableFurniture').length,2);
assert.ok(!shrine.furniture.some(f=>f.itemKey==='tableLongFurniture'));
const rootAltar=shrine.furniture.find(f=>f.itemKey==='rootCoffinAltarFurniture');
assert.ok(rootAltar);
assert.equal(rootAltar.rootGrowth.targetDensity,6);
assert.equal(rootAltar.rootGrowth.detailPreservation,1);
assert.equal(rootAltar.rootGrowth.showGuide,false);
const altarSource=read('docs/js/root-coffin-altar.js');
assert.match(altarSource,/ruinDisplayCoffin/);
assert.match(altarSource,/LiveRootGrowth\.createAsync/);
assert.match(altarSource,/growthSource:source/);
assert.match(altarSource,/progress:1/);
assert.match(gameSource,/rootAltarControllers/);
assert.match(read('docs/tools/building-interior-author/index.html'),/buildRootCoffinAltar/);
const shrineGridContext={window:{}};
vm.runInNewContext(read('docs/js/interior-furniture-grid.js'),shrineGridContext);
const shrineGrid=shrineGridContext.window.InteriorFurnitureGrid;
const shrineFloor=new Set(shrine.floor.map(pair=>pair.join(',')));
for(const f of shrine.furniture) assert.ok(shrineGrid.occupiedTiles(f).every(pair=>shrineFloor.has(pair.join(','))),f.id+' stays on shrine floor');
const shrineBlocked=new Set(shrineGrid.mergedColliders(shrine).colliders.map(pair=>pair.join(',')));
const shrineQueue=[[down.spawnCol,down.spawnRow]], shrineReached=new Set([shrineQueue[0].join(',')]);
assert.ok(!shrineBlocked.has(shrineQueue[0].join(',')));
for(let i=0;i<shrineQueue.length;i++){
  const [c,r]=shrineQueue[i];
  for(const pair of [[c+1,r],[c-1,r],[c,r+1],[c,r-1]]){
    const key=pair.join(',');
    if(shrineFloor.has(key)&&!shrineBlocked.has(key)&&!shrineReached.has(key)){
      shrineReached.add(key);shrineQueue.push(pair);
    }
  }
}
assert.equal(shrineReached.size,[...shrineFloor].filter(key=>!shrineBlocked.has(key)).length,'all unoccupied floor remains connected');
assert.ok(shrineReached.has(up.tiles[0].join(','))&&shrineReached.has('6,5'),'ladder and altar approach remain accessible');
const templeRootRadii=temple.surfaceGrowth.filter(layer=>layer.kind==='roots').map(layer=>layer.radius*.7);
const floorRoots=shrine.surfaceGrowth.filter(layer=>layer.target==='floors');
const wallRoots=shrine.surfaceGrowth.filter(layer=>layer.target==='walls');
assert.equal(floorRoots.length,2);
assert.equal(wallRoots.length,3);
for(const layer of shrine.surfaceGrowth){
  assert.equal(layer.kind,'roots');
  assert.ok(templeRootRadii.some(radius=>Math.abs(layer.radius-radius)<1e-9),'exactly 70% of a temple root radius');
  assert.equal(layer.density,1);
  assert.ok(layer.count>=64&&layer.strandLimit===80);
}
for(const layer of floorRoots){
  assert.equal(layer.perSurface,false,'floor density is budgeted across the entire room, not each tile');
  assert.equal(layer.style,'natural');
  assert.ok(2*layer.radius+layer.offset+layer.inset>0&&2*layer.radius+layer.offset+layer.inset<.08,'nominal exposed root height stays shallow');
}
assert.ok(wallRoots.every(layer=>layer.shrinkwrapFinal&&layer.inset<0),'wall roots nest into the finished brick geometry');

const immutableSha = require('node:crypto').createHash('sha256').update(read('docs/tools/debris-ifier/debrisifier-v50-source.js')).digest('hex');
assert.equal(immutableSha, '038a5d54c66b0ae2a9ceeb66967b9e5c32b616040f40b503eec59d5331885f40');
console.log('Furniture puzzle authoring and outdoor ruin integration audit passed.');
