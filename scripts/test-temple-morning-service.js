#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const temple = JSON.parse(fs.readFileSync('docs/config/maps/map_i_temple.json', 'utf8'));
const bench = JSON.parse(fs.readFileSync('docs/config/furniture-authored/benchLong.json', 'utf8'));
const pews = temple.npcStations.filter(station => station.roles?.includes('temple_service')); // Real authored physical slots, not synthetic backfill fixtures.
const area = 'map_i_temple'; // Runtime area key differs from the authored interior document id.
const stations = new Map(pews.map(station => [station.id, { ...station, area, stationId: station.id, c: station.col, r: station.row }]));
let playerSeat = null; // Simulates taking over an occupied pew during the service.
const clock = { weekday: 'Anan', hour: 9.5, rawDay: 7 };
let ordinaryCalls = 0;
const window = {
  CalendarSystem: {
    currentWeekdayName: () => clock.weekday,
    getHour: () => clock.hour,
    timeDebugSnapshot: () => ({ rawDay: clock.rawDay }),
  },
  FurnitureTableSystem: { isPlayerSeatTaken: (targetArea, target) => targetArea === area && target.stationId === playerSeat },
  NpcScheduling: {
    stationsById: stations,
    registerNpcStations(list, fallbackArea) {
      for (const input of list) {
        const station = { ...input, area: input.area || fallbackArea, stationId: input.id };
        stations.set(station.id, station);
      }
    },
    resolveNpcStationTarget(id) {
      const station = stations.get(id);
      return station ? { ...station, stationId: station.id } : null;
    },
  },
  NpcActivityPlanner: {
    resolveNpcTarget(rec) {
      ordinaryCalls++;
      if (rec.id === 'father_hunundi_hodu') return { area: 'map_i_temple', c: 9, r: 5, stationId: 'station_temple_altar', activity: 'leading Temple Service' };
      return { area: 'town', c: 2, r: 3, activity: 'ordinary routine' };
    },
  },
  __farmDebugTools: {},
};
window.window = window;

vm.runInNewContext(fs.readFileSync('docs/config/npcs/social-relations.js', 'utf8'), { window, console }, { filename: 'social-relations.js' });

const enghSho = { id: 'spearhead_unumanuk', speciesId: 'engh-sho', tags: ['villager'] };
const otherVillager = { id: 'test_other_villager', speciesId: 'mao-ao', tags: ['villager'] };
const excluded = { id: 'talisman_hatayap', tags: ['villager'] };
const nonVillager = { id: 'test_non_villager', tags: ['visitor'] };
const father = { id: 'father_hunundi_hodu', tags: ['villager'] };

const enghTarget = window.NpcActivityPlanner.resolveNpcTarget(enghSho, {});
assert.equal(enghTarget.area, 'map_i_temple', 'Engh-sho villagers attend the Anan morning service');
assert.equal(enghTarget.activity, 'Temple Service');
assert.match(enghTarget.stationId, /^station_temple_pew_(?:[1-9]|1[0-9]|2[0-4])$/);
assert.equal(ordinaryCalls, 0, 'community service interrupts the ordinary personal agenda');

const otherTarget = window.NpcActivityPlanner.resolveNpcTarget(otherVillager, {});
assert.equal(otherTarget.area, 'map_i_temple', 'other villagers attend the same morning service');
assert.notEqual(otherTarget.stationId, enghTarget.stationId, 'free pews are allocated without immediately stacking villagers');

assert.equal(bench.footprint.w, 3);
assert.equal(bench.footprint.d, 1);
assert.equal(bench.seatAnchors.length, 3);
assert.equal(pews.length, 24);
assert.equal(new Set(pews.map(station => `${station.sourceFurnitureId}:${station.seatIndex}`)).size, 24);
for (const piece of temple.furniture.filter(f => f.itemKey === 'benchLongFurniture')) {
  assert.equal(piece.gridW, 3); assert.equal(piece.gridD, 1); assert.equal(piece.postSX, 1);
  assert.deepEqual(pews.filter(station => station.sourceFurnitureId === piece.id).map(station => station.seatIndex).sort(), [0, 1, 2]);
}
const roster = JSON.parse(fs.readFileSync('docs/config/npcs/hobunji-starter-npc-database.json', 'utf8')).npcs; // Actual congregation, including all ordinary villagers.
const eligible = roster.filter(npc => npc.tags?.includes('villager') && !['father_hunundi_hodu', 'talisman_hatayap', 'bowstring_hatayap', 'hammerhead_tuhupnuk'].includes(npc.id));
assert(eligible.length + 1 <= pews.length, 'all eligible villagers plus the player fit');
clock.rawDay++; // Fresh allocation window for the full roster.
const targets = eligible.map(npc => window.NpcActivityPlanner.resolveNpcTarget(npc, {}));
assert(targets.every(target => target.activity === 'Temple Service'));
assert.equal(new Set(targets.map(target => target.stationId)).size, eligible.length);
playerSeat = targets[0].stationId;
const reseated = window.NpcActivityPlanner.resolveNpcTarget(eligible[0], {});
assert.notEqual(reseated.stationId, playerSeat, 'NPC whose seat was taken moves to an unoccupied pew');
assert(!targets.slice(1).some(target => target.stationId === reseated.stationId));
playerSeat = null;

const fatherTarget = window.NpcActivityPlanner.resolveNpcTarget(father, {});
assert.equal(fatherTarget.stationId, 'station_temple_altar', 'Father Hunundi keeps leading the service instead of sitting in the congregation');
assert.equal(window.NpcActivityPlanner.resolveNpcTarget(excluded, {}).activity, 'ordinary routine', 'authored service exclusions remain outside the congregation');
assert.equal(window.NpcActivityPlanner.resolveNpcTarget(nonVillager, {}).activity, 'ordinary routine', 'non-villagers are not pulled into village service');

clock.hour = 11;
assert.equal(window.NpcActivityPlanner.resolveNpcTarget(enghSho, {}).activity, 'ordinary routine', 'service ends at 11:00');
clock.hour = 9.5;
clock.weekday = 'Hodu';
assert.equal(window.NpcActivityPlanner.resolveNpcTarget(enghSho, {}).activity, 'ordinary routine', 'service only runs on Anan');

clock.weekday = 'Anan';
const debug = window.__farmDebugTools.communityScheduleSnapshot('spearhead_unumanuk');
assert.equal(debug.activeScheduleId, 'shared_temple_service', 'mobile debug snapshot reports the active service');
const scheduleDebug = debug.schedules.find(schedule => schedule.id === 'shared_temple_service');
assert.equal(scheduleDebug.registeredStationIds.length, 24, 'debug snapshot exposes all registered service pews');
assert.match(debug.latestChange, /Morning Temple Service/);

console.log('temple morning service scheduling tests passed');
