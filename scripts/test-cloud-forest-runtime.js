'use strict';
const assert = require('assert');

require('../docs/js/cloud-forest-runtime.js');
require('../docs/js/wilderness-entry-corridor.js');
const Entry = globalThis.WildernessEntryCorridor;
const V2 = globalThis.CloudForestRuntimeV2;
assert(V2, 'CloudForestRuntimeV2 export missing');

function makeWorkspace() {
  const cols = 20, rows = 18;
  const tiles = {};
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) tiles[`${c},${r}`] = { type: 'grass', crop: '' };
  // Reproduce the old gate bug: six-wide clearance rectangle is all painted path.
  for (let r = 0; r < 10; r++) for (let c = 6; c <= 11; c++) tiles[`${c},${r}`].type = 'path';
  // Ordinary route takes over as a narrow strip farther inland.
  for (let r = 10; r < 16; r++) for (let c = 8; c <= 10; c++) tiles[`${c},${r}`].type = 'path';

  // One north boundary plateau group that should lose cliff semantics but keep
  // its own footprint identity. The two rows immediately inside it model the
  // generated distant-boundary apron; the first real inland group is tier 2.
  for (let c = 0; c < cols; c++) {
    tiles[`${c},0`].plateau = 'north_wall';
    tiles[`${c},0`].borderEscarpment = true;
    tiles[`${c},0`].generatedBorderEscarpment = true;
    tiles[`${c},0`].borderEscarpmentSide = 'north';
    if (tiles[`${c},0`].type !== 'path') tiles[`${c},0`].type = 'rock';
    tiles[`${c},1`].distantBoundaryLandscape = true;
    tiles[`${c},2`].distantBoundaryLandscape = true;
    tiles[`${c},3`].plateau = 'inland_high';
  }

  const root = {
    id: 'map_generated_wilderness_root', cols, rows, tiles,
    transitions: [{ id: 'sp_generated_entry', label: 'Entry north', col: 6, row: 0 }],
    routes: [{ id: 'route_map_entry_marker', label: 'Entry north', nodes: [[6,0]] }],
    generatedFrom: {},
  };
  return {
    maps: [root, { id: 'map_generated_wilderness_north_wall', isSubmap: true, parentMapId: root.id, plateauGroupId: 'north_wall', elevation: 6, tiles: {} }],
    plateauGroups: [
      { id: 'north_wall', elevation: 6 },
      { id: 'inland_high', elevation: 2 },
    ],
    generatorPreset: {},
  };
}

const workspace = makeWorkspace();
const root = workspace.maps[0];
const repair = Entry.repairEntryGate(workspace);
assert.equal(repair.repaired, true);
assert.equal(repair.originalWidth, 6);
assert(repair.trimmed > 0, 'expected over-wide path cells to be converted back to grass');
assert.equal(root.transitions[0].col, 9, 'transfer must align to final gate center');
assert.equal(root.transitions[0].row, 0);
assert.deepStrictEqual(root.routes[0].nodes, [[9,0]], 'entry route marker must align to transfer');
for (let r = 0; r < 8; r++) {
  const rowPaths = [];
  for (let c = 0; c < root.cols; c++) if (root.tiles[`${c},${r}`].type === 'path') rowPaths.push(c);
  assert.deepStrictEqual(rowPaths, [8,9,10], `gate slice ${r} should retain only the narrow road`);
}
assert.equal(root.tiles['8,12'].type, 'path', 'ordinary interior route must remain untouched');
assert.equal(root.tiles['10,12'].type, 'path', 'ordinary interior route must remain untouched');

const cliffFix = V2.removeCloudForestNorthCliffs(workspace);
assert.equal(cliffFix.removed, root.cols);
assert.equal(root.tiles['0,0'].plateau, 'north_wall', 'north footprint must keep its original group identity');
assert.equal(root.tiles['0,0'].borderEscarpment, undefined);
assert.equal(root.tiles['0,0'].type, 'grass');
assert.equal(root.tiles['0,0'].borderEntryGate, true, 'retained boundary plateau should not be reconstructed as an incline ring');
assert.equal(workspace.plateauGroups.find(g => g.id === 'north_wall').elevation, 2, 'north boundary group should normalize to inland tier');
assert.equal(workspace.maps[1].elevation, 2, 'matching boundary submap should normalize with its plateau group');

console.log(`PASS cloud forest runtime: trimmed ${repair.trimmed} path tiles, aligned entry to ${repair.centerAxis}, normalized ${cliffFix.groups} north cliff group.`);
