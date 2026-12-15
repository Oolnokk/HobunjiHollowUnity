#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const start = game.indexOf('      let _garankiDiagT = 0;');
const end = game.indexOf('      // World-space blink/breathing/default-expression', start);
assert.ok(start >= 0 && end > start);
const spawnHelpersStart = game.indexOf('      function garankiCampReady()');
const spawnHelpersEnd = game.indexOf('      async function spawnScheduledNpcs', spawnHelpersStart);
assert.ok(spawnHelpersStart >= 0 && spawnHelpersEnd > spawnHelpersStart);
const source = game.slice(spawnHelpersStart, spawnHelpersEnd) + game.slice(start, end);
function exercise(source) {
  const id = 'garanki_gabu';
  const calls = [];
  const ctx = { npcWalkers: [], _zoneLayouts: new Map(), _tothalShiftInFlight: false,
    scheduledNpcRecords: new Map([[id, { id }]]), npcSpawnPromises: new Map(),
    npcSpawnDiagnostics: new Map([[id, { stage: 'No schedule target; retries exhausted' }]]),
    resolveNpcScheduleTarget: rec => ({ area: rec.id === id ? 'map_i_researchers_tent' : 'town', c: 3, r: 2 }),
    ensureScheduledNpcWalker: npcId => { calls.push(npcId); return Promise.resolve(true); },
    window: { __farmLog() {} } };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  const tick = (dt=4) => ctx._logGarankiDiagnostic(dt);
  tick(); assert.equal(calls.length, 0, 'no real camp');
  assert.equal(ctx.resolveScheduledNpcSpawnTarget({ id }), null, 'early cot cannot spawn Garanki before camp exists');
  assert.equal(ctx.resolveScheduledNpcSpawnTarget({ id: 'ordinary' }).area, 'town', 'other NPCs are not delayed');
  ctx._zoneLayouts.set('map_northern_cliffs', { buildings: [{ id: 'bldg_researchers_tent' }], transitions: [{ id: 'sp_ncl_tent' }] });
  ctx._tothalShiftInFlight = true; tick(); assert.equal(calls.length, 0, 'world still reshaping');
  assert.equal(ctx.resolveScheduledNpcSpawnTarget({ id }), null, 'do not spawn during regeneration');
  ctx._tothalShiftInFlight = false;
  assert.equal(ctx.resolveScheduledNpcSpawnTarget({ id }).area, 'map_i_researchers_tent', 'real camp admits normal schedule');
  ctx.npcSpawnDiagnostics.set(id, { stage: 'Queued for avatar build' }); tick(); assert.equal(calls.length, 0, 'startup owns queued build');
  ctx.npcSpawnDiagnostics.set(id, { stage: 'No schedule target; retries exhausted' });
  ctx.npcSpawnPromises.set(id, Promise.resolve()); tick(); assert.equal(calls.length, 0, 'in-flight build owns spawn');
  ctx.npcSpawnPromises.clear(); tick(); assert.equal(calls.length, 1, 'recover missing NPC through authoritative factory');
  assert.equal(calls[0], id);
  tick(0.1); assert.equal(calls.length, 1, 'no frame-rate retries');
  ctx.npcWalkers.push({ rec: { id }, area: 'map_i_researchers_tent', root: { position: { x: 3, z: 2 } } });
  tick(); assert.equal(calls.length, 1, 'existing sleeper is not recreated');
}
exercise(source);
// Execute production station construction against the authored locale at
// both the original and current generation scales.
const locale = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/config/locales/locale_researchers_tent.json'), 'utf8'));
const stationStart = game.indexOf('              const researcherAnchor =');
const stationEnd = game.indexOf('              // station_researchers_tent_sleep', stationStart);
assert.ok(stationStart >= 0 && stationEnd > stationStart);
for (const scale of [1, 2]) {
  const objects = locale.objects.map(o => ({ ...o, x: 20 + o.col * scale, y: 30 + o.row * scale }));
  const desk = objects.find(o => o.id === 'obj_desk');
  const statues = objects.filter(o => /^obj_statue_/.test(o.id));
  const npcAnchors = locale.npcAnchors.map(a => ({ ...a, x: 20 + a.col * scale, y: 30 + a.row * scale }));
  const stations = [];
  vm.runInNewContext(game.slice(stationStart, stationEnd), { tentInstance: { npcAnchors }, desk, statues, stations, zoneId: 'map_northern_cliffs' });
  assert.equal(stations.length, 4);
  for (const station of stations) {
    for (const object of objects) {
      assert.ok(station.c < object.x || station.c >= object.x + object.w || station.r < object.y || station.r >= object.y + object.h, station.id + ' stands outside the actual unscaled prop footprint');
    }
  }
}
console.log('Garanki recovery and station regression passed');
