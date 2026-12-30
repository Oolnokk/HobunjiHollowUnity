#!/usr/bin/env node
'use strict';
// Shortcuts in the character simulation of fort interiors and town festivals:
// each must do less work and still give the answer the long way round gives.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8');
const load = (window, ...files) => { for (const file of files) vm.runInNewContext(read(file), { window, console, performance }, { filename: file }); };

// Fort floors: one layout per fort, not one per height query.
{
  const fort = () => {
    const window = { __hobunjiPlayerProfile: { worldId: 'w1' } };
    load(window, 'ruined-fort-damage.js', 'ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-fort-furnishing.js', 'ruined-fort-loot.js', 'ruined-forts.js');
    return window;
  };
  const shared = fort(), rooms = shared.RuinedFortDamage.rooms;
  let builds = 0;
  shared.RuinedFortDamage.rooms = (...args) => { builds++; return rooms(...args); };
  const ids = Array.from({ length: 12 }, (_, i) => 'map_i_fort_' + (7919 * (i + 1)).toString(36));
  const seen = new Set();
  for (let round = 0; round < 3; round++) for (const id of ids) for (let i = 0; i < 50; i++) {
    seen.add(shared.RuinedForts.floorHeightAt(id, (i * 7 % 190) / 10, (i * 13 % 170) / 10).toFixed(4));
  }
  assert.equal(builds, ids.length, 'each fort is laid out once');
  assert(seen.size > 50, 'floors do slope');
  const fresh = fort(); // Asked in another order, with nothing remembered.
  for (const id of [...ids].reverse()) assert.equal(shared.RuinedForts.floorHeightAt(id, 9.3, 14.2), fresh.RuinedForts.floorHeightAt(id, 9.3, 14.2));
}

// Building footprints: rejecting by bounds never changes an answer, and a moved or replaced building is noticed.
{
  const window = {};
  load(window, 'building-door.js', 'grid-tile-accessors.js');
  const piece = cells => ({ footprint: { cells: cells.map(([x, y]) => ({ x, y })) } });
  const L = [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2]];
  const groups = [{ bldg: { gridX: 5, gridZ: 6, rotationDeg: 90 }, piece: piece(L) }, { bldg: { gridX: 14, gridZ: 3, rotationDeg: 0 }, piece: piece(L) }];
  window.GridTileAccessors.init({ getTownBuildingGroups: () => groups, getTownBuildingDefs: () => [], getWorldTownTransitions: () => [] });
  const tiles = () => { const out = []; for (let r = -2; r < 25; r++) for (let c = -2; c < 25; c++) if (window.GridTileAccessors.isTownBuildingCollisionTile(c, r)) out.push(c + ',' + r); return out; };
  const first = tiles();
  assert.equal(first.length, 10);
  assert.deepEqual(tiles(), first, 'remembered answers match');
  groups[1].bldg.gridX = 20;
  assert(tiles().includes('22,3') && !tiles().includes('14,3'), 'a moved building blocks its new tiles only');
  groups[1].piece = piece([[0, 0], [0, 1], [0, 2], [0, 3]]);
  assert(tiles().includes('20,6') && !tiles().includes('22,3'), 'a replaced piece is used at once');
}

// Trips between maps: only the room about to be entered is built.
{
  const window = { __farmLog() {} }, scenes = new Map(), built = [];
  load(window, 'npc-pathfinding.js');
  const door = (targetMapId, col) => ({ target: 'building', targetMapId, col, row: 1, targetCol: 0, targetRow: 0 });
  const pools = { town: [door('map_i_inn', 1), door('map_i_smithy', 2), door('map_i_store', 3)], map_i_inn: [door('map_i_inn_room', 4)] };
  window.NpcPathfinding.init({
    isBuildingArea: area => area.startsWith('map_i_'), npcTransitionPool: area => pools[area] || [], buildingScenes: scenes,
    loadBuildingScene: id => built.push(id), buildingSpawnFromExit: () => ({ col: 7, row: 8 }),
  });
  const link = window.NpcPathfinding.findNpcAreaLink('town', 'map_i_inn_room');
  assert.equal(link.toArea, 'map_i_inn', 'routes through rooms that were never built');
  assert.deepEqual(built, ['map_i_inn']);
  assert.equal(window.NpcPathfinding.arrivalSpot('town', 'map_i_inn', link.exit), null, 'nothing better while it is still building');
  scenes.set('map_i_inn', { cols: 9, rows: 9 });
  assert.equal(JSON.stringify(window.NpcPathfinding.arrivalSpot('town', 'map_i_inn', link.exit)), '{"c":7,"r":8}', 'the finished room gives the real entrance');
  built.length = 0;
  window.NpcPathfinding.findNpcAreaLink('town', 'map_i_smithy', { warmBuildings: false });
  assert.deepEqual(built, []);
  assert.equal(window.NpcPathfinding.findNpcAreaLink('town', 'map_i_elsewhere'), null);
  assert(built.includes('map_i_smithy') && built.includes('map_i_store'), 'an unknown route still falls back to loading what it passes');
}
console.log('crowd simulation shortcuts: OK');
