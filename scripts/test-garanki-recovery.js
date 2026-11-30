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
const source = game.slice(start, end);
function exercise(source) {
  const id = 'garanki_gabu';
  const calls = [];
  const ctx = { npcWalkers: [], _zoneLayouts: new Map(), _tothalShiftInFlight: false,
    scheduledNpcRecords: new Map([[id, { id }]]), npcSpawnPromises: new Map(),
    npcSpawnDiagnostics: new Map([[id, { stage: 'No schedule target; retries exhausted' }]]),
    ensureScheduledNpcWalker: npcId => { calls.push(npcId); return Promise.resolve(true); },
    window: { __farmLog() {} } };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  const tick = (dt=4) => ctx._logGarankiDiagnostic(dt);
  tick(); assert.equal(calls.length, 0, 'no real camp');
  ctx._zoneLayouts.set('map_northern_cliffs', { buildings: [{ id: 'bldg_researchers_tent' }], transitions: [{ id: 'sp_ncl_tent' }] });
  ctx._tothalShiftInFlight = true; tick(); assert.equal(calls.length, 0, 'world still reshaping');
  ctx._tothalShiftInFlight = false;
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
console.log('Garanki recovery regression passed');
