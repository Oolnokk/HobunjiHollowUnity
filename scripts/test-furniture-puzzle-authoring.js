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


const trapdoor = JSON.parse(read('docs/config/furniture-authored/trapdoor.json')); // Real editable asset and its complete transition.
const trapIndex = JSON.parse(read('docs/config/furniture-authored/index.json')).furniture;
assert.equal(trapIndex.filter(entry => entry.key === 'trapdoor' && entry.file === 'config/furniture-authored/trapdoor.json').length, 1);
assert.deepEqual(trapdoor.footprint, { w:1, d:1 });
assert.equal(trapdoor.name, 'Trapdoor');
assert.equal(trapdoor.parts.length, door.parts.length);
const trapPuzzle = api.normalizePuzzle(trapdoor.puzzle);
assert.equal(trapPuzzle.directInteraction, true);
assert.equal(trapPuzzle.blocksMovement, false, 'a closed floor hatch is not an upright wall');
assert.notEqual(trapPuzzle.channel, door.puzzle.channel);
assert.equal(trapPuzzle.motion.durationSeconds, door.puzzle.motion.durationSeconds);
assert.equal(trapPuzzle.motion.reversalSeconds, api.normalizePuzzle(door.puzzle).motion.reversalSeconds);
const plain = value => JSON.parse(JSON.stringify(value));
const rad = Math.PI / 180;
function rotationMatrix(t) {
  const a=t.rx*rad,b=t.ry*rad,c=t.rz*rad;
  const A=Math.cos(a),B=Math.sin(a),C=Math.cos(b),D=Math.sin(b),E=Math.cos(c),F=Math.sin(c);
  return [[C*E,-C*F,D],[A*F+B*D*E,A*E-B*D*F,-B*C],[B*F-A*D*E,B*E+A*D*F,A*C]];
}
function poseBounds(poses) {
  const min=[Infinity,Infinity,Infinity], max=[-Infinity,-Infinity,-Infinity];
  for (const t of poses) {
    const m=rotationMatrix(t), p=[t.x,t.y,t.z], s=[t.sx,t.sy,t.sz];
    for(let i=0;i<3;i++){
      const half=m[i].reduce((sum,value,j)=>sum+Math.abs(value)*s[j]/2,0);
      min[i]=Math.min(min[i],p[i]-half); max[i]=Math.max(max[i],p[i]+half);
    }
  }
  return {min,max};
}
for (const part of trapdoor.parts) {
  const original=door.parts.find(p=>p.id===part.id);
  assert.ok(original,'reuse every original authored part');
  assert.equal(part.materialTexture,original.materialTexture);
  const states=trapPuzzle.motion.parts[part.id], source=door.puzzle.motion.parts[part.id];
  assert.deepEqual(plain(states.off),part.transform,'closed motion must match authored rest geometry');
  for(const state of ['off','on']){
    const m=rotationMatrix(source[state]), expected=[m[1].map(v=>-v),m[2].map(v=>-v),m[0]];
    const actual=rotationMatrix(states[state]);
    assert.ok(actual.every((row,i)=>row.every((v,j)=>Math.abs(v-expected[i][j])<1e-6)),'pitch followed by clockwise furniture-space yaw must transform both endpoints');
  }
  if(!/Slab|Latch/.test(part.name)) assert.deepEqual(plain(states.off),plain(states.on),'frame does not move');
}
const closedBounds=poseBounds(trapdoor.parts.map(p=>p.transform));
for(const axis of [0,2]){
  assert.ok(closedBounds.min[axis]>=-.5 && closedBounds.max[axis]<=.5,'closed frame remains inside its centered tile');
  assert.ok(closedBounds.max[axis]-closedBounds.min[axis]>.96,'closed frame fits snugly in both horizontal dimensions');
}
assert.ok(Math.abs(closedBounds.max[1]-.006)<.00001,'closed surface is flush with a tiny anti-z-fighting clearance');
const trapSlab=trapdoor.parts.find(p=>p.name==='Trapdoor Slab');
assert.ok(Math.abs(poseBounds([trapSlab.transform]).max[1]-.006)<.00001,'closed leaf is flush too');
assert.ok(poseBounds([trapPuzzle.motion.parts[trapSlab.id].on]).max[1]>.4,'the open leaf lifts above the ground');

const immutableSha = require('node:crypto').createHash('sha256').update(read('docs/tools/debris-ifier/debrisifier-v50-source.js')).digest('hex');
assert.equal(immutableSha, '038a5d54c66b0ae2a9ceeb66967b9e5c32b616040f40b503eec59d5331885f40');
console.log('Furniture puzzle authoring and outdoor ruin integration audit passed.');
