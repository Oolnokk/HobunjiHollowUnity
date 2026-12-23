#!/usr/bin/env node
'use strict';
// RuinEncounters against the real WorldEvents and fakes for everything the game provides:
// MinionCombat, Combat.deps.hostileObjects, the burden plinth node, Shattercasks and the witch bombs.
const assert = require('node:assert/strict');
globalThis.window = globalThis;
window.WorldEvents = require('../docs/js/world-events.js');
require('../docs/js/ruin-encounters.js');
const RE = window.RuinEncounters;
const MAP = 'map_test';
const flush = () => new Promise(r => setImmediate(r));

// ---------------------------------------------------------------- fakes
const hostileObjects = new Set();
window.Combat = { deps: { TILE: 64, hostileObjects } };
window.GridTileAccessors = { getCurrentArea: () => MAP, getActiveScene: () => ({}), getActiveGrid: () => [], getActiveCols: () => 10, getActiveRows: () => 10 };
let entityId = 0;
const made = [];
const baseEntity = (o, extra) => ({ id: 'e' + (++entityId), x: o.x, y: o.y, health: 10, ...o.extra, ...extra, avatarRef: { group: { parent: {}, }, dispose() { this.disposed = true; } } });
let bombFuseSeen = null;
window.MinionCombat = {
  async makeEntity(o) { const e = baseEntity(o, { kind: 'skeleton', def: o.defOverride }); made.push(e); return e; },
  async makeDemolitionist(o) { bombFuseSeen = o.witchBombFuseSeconds; const e = baseEntity(o, { kind: 'demolitionist', ruinEncounter: o.ruinEncounter }); made.push(e); return e; },
};
const bombs = [];
let dropped = [];
window.Shattercasks = {
  activeBurdenRecords: () => bombs.filter(b => !b.gone),
  discardBurden(b) { discarded.push(b); b.gone = true; b.exploded = true; b.enemyCarrier = null; b.onLost?.(b); if (b === payload) { payload = null; node.userData.burdenPlatePayload = null; } },
};
const discarded = [];
let deferBomb = null; // Allows controlled asynchronous loading across movement and encounter teardown.
window.HronalWitchBombs = {
  ENEMY_FUSE_SECONDS:28,
  async spawnCarriedByEnemy(e,o) {
    if (deferBomb) await new Promise(resolve => deferBomb.push(resolve));
    if (o.canAttach?.() === false) return null;
    const b = { id:'b'+bombs.length, enemyCarrier:e, exploded:false, fuseSeconds:o.fuseSeconds, spawnedAtMs:performance.now(), onLost:o.onLost, onPickup:o.onPickup };
    bombs.push(b); return b;
  },
  dropEnemyBomb(b) { if (!b.enemyCarrier) return false; b.enemyCarrier = null; dropped.push(b); return true; },
};
// the plinth node + a seated statue (world position in tile units)
let payload = null;
const anchor = {};
const node = { userData: { burdenPlateAnchor: anchor, burdenPlatePayload: null, burdenPlateComplete: false, puzzleProgress: 0 } };
window.FurniturePuzzleRuntime = { getNode: (m, id) => (m === MAP && id === 'plinth' ? node : null) };
const seat = (x = 5, z = 5, y = 0) => { payload = { id: 'statue', exploded: false, group: { parent: anchor, getWorldPosition: v => Object.assign(v, { x, y, z }), position: { x, y, z } } }; node.userData.burdenPlatePayload = payload; };
const reset = () => { RE.clearScope(MAP); hostileObjects.clear(); made.length = 0; bombs.length = 0; dropped = []; discarded.length = 0; payload = null; Object.assign(node.userData, { burdenPlatePayload: null, burdenPlateComplete: false, puzzleProgress: 0 }); };
const events = [];
for (const type of ['encounter:armed', 'encounter:start', 'encounter:spawn', 'encounter:plant', 'encounter:statue-destroyed', 'encounter:success', 'encounter:failed']) window.WorldEvents.on(type, p => events.push(type));
const types = () => [...events];
const run = async (seconds, step = 0.1) => { for (let t = 0; t < seconds - 1e-9; t += step) { RE.tick(step); await flush(); } };

(async () => {
  const sched = [{ t: 0.5, kind: 'skeleton', count: 2, spawner: 0 }, { t: 1, kind: 'demolitionist', count: 1, spawner: 1 }];
  const spawners = [{ x: 1, z: 1 }, { x: 9, z: 9 }];

  // ---- waits until a statue sits on the plinth
  reset(); events.length = 0;
  let enc = RE.create({ id: 'e1', mapId: MAP, objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: sched });
  assert.equal(enc.state, 'waiting'); assert.deepEqual(types(), ['encounter:armed']);
  await run(2);
  assert.equal(enc.state, 'waiting', 'nothing happens with an empty plinth'); assert.equal(made.length, 0);

  // ---- arms when the statue is seated; schedule runs on the encounter clock
  seat(5, 5); events.length = 0;
  await run(0.2);
  assert.equal(enc.state, 'running'); assert(types().includes('encounter:start'));
  await run(0.6); // clock ~0.8: the skeleton wave is out of the pillar but held, not yet in combat
  assert.equal(made.filter(e => e.kind === 'skeleton').length, 2, 'the scheduled skeleton wave spawned');
  assert.equal(hostileObjects.size, 0, 'enemies are held (no AI) while they climb out of the pillar');
  const sk = made.find(e => e.kind === 'skeleton');
  assert.equal(sk.x, 1 * 64); assert.equal(sk.y, 1 * 64); assert.equal(sk.extra, undefined); assert.equal(sk.ruinEncounterId, 'e1', 'spawn options carry the encounter id');
  await run(1.0);
  assert(hostileObjects.has(sk), 'after the emerge time the enemy joins combat');
  assert(sk.def.aggroRangePx >= 18*64 && sk.def.aggroRangePx > Math.hypot(8,8)*64,'wave aggro covers opposite spawners and the objective');
  assert(sk.def.leashRangePx > sk.def.aggroRangePx,'wave skeleton can keep pursuing across the chamber');
  assert.equal(sk.ruinWaveAwareness,true,'wave skeletons acquire visible targets from any bearing');
  assert.equal(sk.facing,Math.PI/4,'emerging skeleton initially faces the defense objective');
  assert.equal(made.filter(e => e.kind === 'demolitionist').length, 1);
  assert.equal(bombFuseSeen, 28, 'carrier uses the shared enemy fuse');
  const demo = made.find(e => e.kind === 'demolitionist');
  assert.equal(demo.ruinEncounter, true);
  assert.equal(demo.ruinEncounterOwnsBomb, true, 'encounter owns initial creation, not a duplicate BanditCombat spawn');
  assert(bombs.some(b => b.enemyCarrier === demo), 'live bomb exists before emergence');
  assert(!hostileObjects.has(demo), 'carrier has not yet joined AI');

  // ---- the demolitionist targets the statue stand-in, never the player, and plants when close
  await run(0.4); // spawned at t=1, released after the 0.9s emerge
  const spot = demo._chunkCombatTarget, firstSpot = { x: spot.x, y: spot.y };
  assert.equal(spot.creatureKey, 'encounterPlantProxy', 'steered at its own bomb spot beside the statue');
  assert(Math.abs(Math.hypot(spot.x - 5 * 64, spot.y - 5 * 64) - 1.35 * 64) < 1e-6);
  assert.equal(demo.state, 'chase', 'the actual game dispatches combat AI only in chase');
  assert.equal(sk._chunkCombatTarget, undefined, 'skeletons keep their normal target (the player)');
  assert.equal(enc.proxy.creatureKey, 'encounterStatueProxy'); assert.equal(enc.proxy.invulnUntil, Infinity);
  assert.equal(enc.proxy.x, 5 * 64); assert.equal(enc.proxy.y, 5 * 64, 'the proxy stands where the statue is');
  assert.equal(dropped.length, 0, 'far away: no planting yet');
  demo.x = 5 * 64 + 2 * 64; demo.y = 5 * 64; // Previously close enough, but the reduced blast needs a closer plant.
  await run(0.1);
  assert.equal(dropped.length,0,'carrier approaches further rather than planting outside its reliable blast reach');
  demo.x = spot.x; demo.y = spot.y;
  demo.prone = true;
  await run(0.1);
  assert.equal(dropped.length,0,'a downed demolitionist cannot plant');
  demo.prone = false;
  const first = bombs.find(b => b.enemyCarrier === demo); // Capture the real spawn timestamp before planting.
  const born = first.spawnedAtMs;
  await run(0.1);
  assert.equal(dropped.length, 1, 'planted the bomb');
  assert.equal(dropped[0], first);
  assert.equal(first.fuseSeconds, 28);
  assert.equal(first.spawnedAtMs, born, 'planting never restarts the live fuse');
  assert.equal(demo._chunkCombatTarget.isDemolitionistReturn, true);
  assert.equal(demo._chunkCombatTarget.x, 9 * 64);
  assert.equal(demo._chunkCombatTarget.y, 9 * 64);
  assert(types().includes('encounter:plant'));
  assert.equal(enc.stats.planted,1,'mobile diagnostics count actual bomb plants');
  await run(2);
  assert(enc.enemies.some(e => e.entity === demo), 'same actor persists on return');
  assert(hostileObjects.has(demo));
  assert.equal(bombs.length, 1, 'cannot rearm away from original rubble');
  demo.x = 9 * 64; demo.y = 9 * 64;
  demo.prone = true;
  await run(.2);
  assert.equal(bombs.length, 1, 'cannot rearm while downed');
  demo.prone = false;
  await run(.2);
  const second = bombs.find(b => b.enemyCarrier === demo); // Same actor receives a new live Burden.
  assert(second && second !== first);
  assert.equal(second.fuseSeconds, 28);
  assert(second.spawnedAtMs >= born);
  const secondSpot = demo._chunkCombatTarget;
  assert(Math.hypot(secondSpot.x - firstSpot.x, secondSpot.y - firstSpot.y) > 64, 'the next bomb goes somewhere clearly different');
  assert.equal(enc.stats.rearmed, 1);
  demo.x = secondSpot.x; demo.y = secondSpot.y;
  await run(.2);
  assert.equal(dropped.length, 2);
  assert.equal(dropped[1], second);
  assert.equal(enc.stats.planted, 2);
  assert.equal(demo._chunkCombatTarget.isDemolitionistReturn, true);
  first.onPickup(first); // A player-owned bomb is no longer part of the attempt's cleanup.

  // ---- a blast reaching the statue destroys it; the press reverses (plinth's own watch) and the run fails then re-arms
  events.length = 0;
  const cues = []; window.AudioSystem = { playObjectSfxKeyAt: (key, x, z, mapId, y, opts) => cues.push({ key, pitch: opts.pitch }) };
  window.WorldEvents.emit('blast', { scope: MAP, x: 8, z: 5, radius: 1.5, sourceId: 'bomb' });
  assert(!types().includes('encounter:statue-destroyed'), 'out of the blast radius: the statue is fine');
  window.WorldEvents.emit('blast', { scope: MAP, x: 5.5, z: 5, radius: 2, sourceId: 'bomb' });
  assert(types().includes('encounter:statue-destroyed')); assert.equal(discarded.at(-1)?.id, 'statue');
  assert.equal(cues.length, 1, 'only the blast that reaches the statue cracks it'); assert.equal(cues[0].key, 'breakRock'); assert(cues[0].pitch > 1, 'the statue break is the stone break pitched up');
  await run(0.2);
  assert(types().includes('encounter:failed'), 'the lost statue fails the attempt');
  assert.equal(enc.state, 'waiting', 'retry re-arms');
  assert.equal(enc.enemies.length, 0, 'enemies are cleared when the attempt ends'); assert.equal(hostileObjects.size, 0);
  assert.equal(enc.stats.failures, 1);
  assert.equal(second.exploded, true, 'unclaimed bomb from failed attempt is cleared before retry');
  assert.equal(first.exploded, false, 'player-owned bomb is not deleted by encounter cleanup');
  assert.equal(enc.liveBombs.size, 0);

  // ---- retry: seat again and it starts over with a fresh clock/schedule; success when the press completes
  seat(5, 5); events.length = 0; made.length = 0;
  await run(0.3);
  assert.equal(enc.state, 'running'); assert(enc.clock < 0.5, 'fresh clock');
  await run(1.2);
  assert(made.length >= 3, 'the schedule ran again');
  node.userData.burdenPlateComplete = true; // the plinth finished pressing
  await run(0.2);
  assert(types().includes('encounter:success')); assert.equal(enc.state, 'success'); assert.equal(enc.enemies.length, 0, 'success clears the field');
  assert.equal(enc.stats.successes, 1);
  await run(1); assert.equal(enc.state, 'success', 'stays finished');

  // ---- the plinth's own progress is the encounter's clock (a slow frame cannot let the press outrun the schedule)
  reset();
  enc = RE.create({ id: 'e1b', mapId: MAP, objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: sched });
  node.userData.furniturePuzzle = { motion: { durationSeconds: 30 } };
  seat(); await run(0.2);
  node.userData.puzzleProgress = 0.5; RE.tick(0.016); await flush();
  assert(enc.clock >= 15 - 1e-9 && enc.clock < 15.1, 'clock follows press progress: ' + enc.clock);
  assert.equal(made.length, 3, 'everything scheduled before that point has come out');
  node.userData.puzzleProgress = 0.2; RE.tick(0.016); assert(enc.clock >= 15, 'the clock never runs backwards');
  delete node.userData.furniturePuzzle; node.userData.puzzleProgress = 0;

  // ---- the player taking the statue back is not a failure
  reset(); events.length = 0;
  enc = RE.create({ id: 'e2', mapId: MAP, objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: sched });
  seat(); await run(0.5); assert.equal(enc.state, 'running');
  payload.group.parent = null; node.userData.burdenPlatePayload = null; // lifted off
  await run(0.2);
  assert.equal(enc.state, 'waiting'); assert.equal(enc.stats.failures, 0); assert(!types().includes('encounter:failed'));

  // ---- cap on enemies alive
  reset();
  enc = RE.create({ id: 'e3', mapId: MAP, objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: [{ t: 0, kind: 'skeleton', count: 20, spawner: 0 }], maxAlive: 3 });
  seat(); await run(0.5);
  assert.equal(made.length, 3, 'never more than maxAlive');

  // ---- dead enemies leave the roster and free capacity
  made[0].health = 0; await run(0.3);
  assert.equal(enc.enemies.length, 2);

  // ---- skeletons cannot fill the demolitionist's reserved slot, even when none are killed.
  reset();
  enc=RE.create({id:'reserved',mapId:MAP,maxAlive:3,objective:{plinthId:'plinth'},spawners,
    schedule:[{t:0,kind:'skeleton',count:20,spawner:0},{t:.5,kind:'demolitionist',count:1,spawner:1}]});
  seat();await run(1.2);
  assert.equal(made.filter(e=>e.kind==='skeleton').length,2);
  assert.equal(made.filter(e=>e.kind==='demolitionist').length,1);
  assert.equal(enc.enemies.length+enc.pending,3);
  assert(enc.stats.skippedForCap>0);
  // ---- native press timing never catches up from eased wall-clock progress or a long frame.
  reset();
  const drivenTimes=[]; // Captures the actual encounter's simulation clock passed to furniture.
  node.userData.encounterDrivenPress=true;
  node.userData.furniturePuzzle={motion:{durationSeconds:60}};
  window.FurniturePuzzleRuntime.advanceEncounterPress=(_map,_id,elapsed)=>drivenTimes.push(elapsed);
  enc=RE.create({id:'driven',roomId:'test-room',mapId:MAP,objective:{plinthId:'plinth'},spawners,schedule:sched});
  seat();await run(.2);
  node.userData.puzzleProgress=.9;
  RE.tick(8);
  assert(enc.clock<.31,'a hitch and stale visual progress cannot skip ahead on the encounter clock');
  assert.equal(drivenTimes.at(-1),enc.clock);
  window.RuinRoomSystem={isRoomActive:()=>false};
  RE.tick(.1);
  assert.equal(enc.state,'waiting');
  assert.equal(drivenTimes.at(-1),0,'room exit restarts the timed defense instead of finishing offscreen');
  delete window.RuinRoomSystem;
  delete window.FurniturePuzzleRuntime.advanceEncounterPress;
  delete node.userData.encounterDrivenPress;
  delete node.userData.furniturePuzzle;
  // ---- an encounter ended while an enemy is being built does not leak it
  reset(); events.length = 0;
  let release;
  RE.registerEnemyKind('slow', { spawn: () => new Promise(r => { release = () => r(baseEntity({ x: 0, y: 0 }, { kind: 'slow' })); }) });
  enc = RE.create({ id: 'e4', mapId: MAP, objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: [{ t: 0, kind: 'slow', count: 1, spawner: 0 }] });
  seat(); await run(0.3);
  assert.equal(enc.pending, 1);
  payload.group.parent = null; node.userData.burdenPlatePayload = null; await run(0.2);
  const slow = release(); await flush(); await flush();
  assert.equal(enc.enemies.length, 0, 'a late spawn is discarded once the attempt is over');

  // ---- stacked stories use the actual world height, including the sphere's diagonal boundary
  reset();
  enc = RE.create({ id: 'vertical', mapId: MAP, objective: { plinthId: 'plinth' }, schedule: [] });
  seat(5, 5, 32); await run(0.1);
  window.WorldEvents.emit('blast', { scope: MAP, x: 5, z: 5, y: 0, radius: 2 });
  assert.equal(discarded.length, 0, 'a blast on another floor cannot destroy the statue');
  window.WorldEvents.emit('blast', { scope: MAP, x: 6.5, z: 5, y: 30.5, radius: 2 });
  assert.equal(discarded.length, 0, 'horizontal and vertical distances must combine into the blast radius');
  window.WorldEvents.emit('blast', { scope: MAP, x: 5, z: 5, y: 30, radius: 2 });
  assert.equal(discarded.length, 1, 'the same statue remains vulnerable at the radius boundary');

  // ---- a restarted attempt must own its pending count and its entire multi-enemy wave
  reset();
  const releases = []; // Controlled asynchronous builds reproduce retries and replacement under asset-loading delays.
  RE.registerEnemyKind('deferred', { spawn: () => new Promise(resolve => releases.push(() => {
    const entity = baseEntity({ x: 0, y: 0 }, { kind: 'deferred' }); // Disposed stale entities never join the new attempt.
    resolve(entity); return entity;
  })) });
  enc = RE.create({ id: 'retry', mapId: MAP, maxAlive: 2, objective: { plinthId: 'plinth' }, spawners,
    schedule: [{ t: 0, kind: 'deferred', count: 3, spawner: 0 }] });
  seat(); await run(0.2);
  assert.equal(enc.pending, 1);
  node.userData.burdenPlatePayload = null; await run(0.1);
  seat(); await run(0.2);
  assert.equal(enc.pending, 1, 'the new attempt already has its own pending build');
  const stale = releases[0](); // Completes the previous attempt while the next attempt is running.
  await flush(); await flush();
  assert.equal(enc.pending, 1, 'a stale completion cannot decrement the new attempt count');
  assert.equal(enc.enemies.length, 0);
  assert.equal(stale.avatarRef.disposed, true);
  assert.equal(releases.length, 2, 'the discarded wave must not request its remaining enemies');
  releases[1](); await flush(); await flush();
  assert.equal(enc.enemies.length, 1);
  assert.equal(enc.pending, 1, 'the active wave can request its second enemy');
  releases[2](); await flush(); await flush();
  assert.equal(enc.enemies.length, 2);
  assert.equal(enc.pending, 0);
  assert.equal(releases.length, 3, 'the active wave respects maxAlive');

  // ---- removing and replacing an encounter with the same ID also invalidates pending builds
  reset(); releases.length = 0;
  enc = RE.create({ id: 'replacement', mapId: MAP, objective: { plinthId: 'plinth' }, spawners,
    schedule: [{ t: 0, kind: 'deferred', count: 2, spawner: 0 }] });
  seat(); await run(0.2);
  const replaced = enc; // Retained only to verify the old encounter cannot regain enemies.
  enc = RE.create({ id: 'replacement', mapId: MAP, objective: { plinthId: 'plinth' }, schedule: [] });
  await run(0.1);
  const obsolete = releases[0](); // A reused registry ID must not validate an obsolete encounter object.
  await flush(); await flush();
  assert.equal(obsolete.avatarRef.disposed, true);
  assert.equal(replaced.enemies.length, 0);
  assert.equal(enc.enemies.length, 0);
  assert.equal(releases.length, 1);

  // ---- delayed initial creation, rearm displacement, theft and teardown
  reset();
  enc = RE.create({id:'rearm-race',mapId:MAP,objective:{plinthId:'plinth'},spawners,
    schedule:[{t:0,kind:'demolitionist',count:1,spawner:1}]});
  deferBomb = [];
  seat(); await run(2);
  const late = made[0]; // The first bomb has not materialized; no unarmed emergence.
  assert(late && !hostileObjects.has(late));
  assert.equal(deferBomb.length,1,'one initial in-flight request');
  const releaseFirst = deferBomb[0]; deferBomb = null; releaseFirst(); await flush(); await run(.2);
  assert(hostileObjects.has(late));
  const initial = bombs.find(b => b.enemyCarrier === late);
  assert(initial);
  initial.onPickup(initial); initial.enemyCarrier = null;
  late.x=5*64; late.y=5*64; await run(.6);
  assert.equal(late._chunkCombatTarget.isDemolitionistReturn,true,'lost hand bomb sends carrier home');
  assert.equal(bombs.length,1,'no replacement near statue');
  late.x=9*64; late.y=9*64;
  deferBomb=[]; await run(.2);
  assert.equal(deferBomb.length,1,'one rearm request at rubble');
  late.x=5*64; late.y=5*64;
  const releaseDisplaced=deferBomb[0]; deferBomb=null; releaseDisplaced(); await flush(); await run(.6);
  assert.equal(bombs.length,1,'async rearm cannot attach after carrier leaves rubble');
  late.x=9*64; late.y=9*64; deferBomb=[]; await run(.2);
  assert.equal(deferBomb.length,1);
  const releaseAfterStop=deferBomb[0]; deferBomb=null;
  enc.stop('failed'); releaseAfterStop(); await flush();
  assert.equal(bombs.length,1,'stopped attempt cannot attach a delayed replacement');
  assert.equal(enc.liveBombs.size,0);
  assert(!hostileObjects.has(late));

  // ---- an expired fuse cannot be planted during the frame before the Burden tick runs.
  reset();
  enc = RE.create({id:'expired-carrier',mapId:MAP,objective:{plinthId:'plinth'},spawners,
    schedule:[{t:0,kind:'demolitionist',count:1,spawner:1}]});
  seat(); await run(2);
  const expiredCarrier = made[0], expiredBomb = bombs[0]; // Live record awaiting its expiration tick.
  expiredCarrier.x=5*64;expiredCarrier.y=5*64;
  expiredBomb.spawnedAtMs=performance.now()-28000;
  await run(.1);
  assert.equal(dropped.length,0,'expired bomb must detonate in hand rather than plant first');
  assert.equal(expiredBomb.enemyCarrier,expiredCarrier);
  window.Shattercasks.discardBurden(expiredBomb); // Shared bomb runtime resolves detonation.
  await run(.1);
  assert.equal(expiredCarrier._chunkCombatTarget.isDemolitionistReturn,true);
  expiredCarrier.x=9*64;expiredCarrier.y=9*64;
  deferBomb=[];await run(.2);
  assert.equal(deferBomb.length,1);
  const releaseAfterDeath=deferBomb[0];deferBomb=null;
  expiredCarrier.health=0;await run(.1);
  releaseAfterDeath();await flush();
  assert.equal(bombs.length,1,'dead carrier cannot receive a delayed new bomb');
  assert.equal(enc.enemies.length,0);

  // ---- scoping / disposal
  assert.equal(RE.clearScope('another'), 0); assert.equal(RE.clearScope(MAP), 1); assert.equal(RE.encounters.length, 0);
  reset();
  enc = RE.create({ id: 'e5', mapId: 'other_map', objective: { type: 'defend', plinthId: 'plinth' }, spawners, schedule: sched });
  RE.tick(1); assert.equal(enc.clock, 0, 'only the current map’s encounters tick');
  RE.remove('e5'); assert.equal(RE.debugSnapshot().encounters.length, 0);

  console.log('ok test-ruin-encounters');
})().catch(e => { console.error(e); process.exit(1); });
