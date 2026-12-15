'use strict';
// Agenda data names chairs by tile (furniture_chair_<area>_<col>_<row>), but a
// chair with a furniture instance id registers as furniture_chair_<area>_<id>.
// resolveNpcStationTarget must map the tile form onto that chair (under its real
// id) so seats like Aliri's inn chair or Hunundi's counsel pew are found.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.resolve(__dirname, '..', 'docs/js/npc-scheduling.js'), 'utf8');
const a = source.indexOf('  const TILE_CHAIR_ID'), b = source.indexOf('  function replaceMapNpcStations(');
assert.ok(a > 0 && b > a, 'found the station lookup');
const npcStationsById = new Map();
const { resolveNpcStationTarget } = new Function('npcStationsById', source.slice(a, b) + '\nreturn { resolveNpcStationTarget };')(npcStationsById);

npcStationsById.set('furniture_chair_map_i_inn_fmqj09', { id: 'furniture_chair_map_i_inn_fmqj09', area: 'map_i_inn', c: 14, r: 9, pose: 'sit', roles: ['sit'] });
npcStationsById.set('station_inn_bar_stand', { id: 'station_inn_bar_stand', area: 'map_i_inn', c: 3, r: 4, pose: 'stand' });
npcStationsById.set('furniture_chair_map_i_temple_6_7', { id: 'furniture_chair_map_i_temple_6_7', area: 'map_i_temple', c: 6, r: 7, pose: 'sit' });

const aliased = resolveNpcStationTarget('furniture_chair_map_i_inn_14_9');
assert.equal(aliased?.stationId, 'furniture_chair_map_i_inn_fmqj09', 'the tile form resolves to the chair on that tile, under its real id');
assert.equal(resolveNpcStationTarget('furniture_chair_map_i_temple_6_7')?.stationId, 'furniture_chair_map_i_temple_6_7', 'an exact id still wins');
assert.equal(resolveNpcStationTarget('furniture_chair_map_i_inn_3_4'), null, 'a standing spot on that tile is not a chair');
assert.equal(resolveNpcStationTarget('furniture_chair_map_i_inn_1_1'), null, 'no chair on the tile: not found');
assert.equal(resolveNpcStationTarget('station_missing'), null);
console.log('npc tile chair alias: tile-form chair ids resolve to the registered chair on that tile');
