#!/usr/bin/env node
'use strict';
// Executes the real module: opt-in only, coarse for unseen walkers, per-frame for everyone who needs control.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = { location: { search: '' } };
vm.runInNewContext(fs.readFileSync('docs/js/offarea-npc-tick.js', 'utf8'), { window, performance: { now: () => 0 }, URLSearchParams });
const T = window.OffAreaNpcTick;
let current = 'town', special = null;
T.init({ getCurrentArea: () => current, isDialogueOrCutsceneWalker: w => w === special });
const sim = (w, frames, dt = 1 / 60) => { let updates = 0, total = 0; for (let i = 0; i < frames; i++) { const d = T.step(w, dt); if (d !== null) { updates++; total += d; } } return { updates, total }; };

let r0;
const inn = { area: 'inn' };
assert.equal(T.isEnabled(), false, 'off by default');
r0 = sim(inn, 60);
assert.equal(r0.updates, 60, 'disabled: every frame');
assert.ok(Math.abs(r0.total - 1) < 1e-9, 'disabled: unchanged dt');

T.setEnabled(true);
let r = sim({ area: 'inn' }, 60);
assert.ok(r.updates >= 3 && r.updates <= 5, 'off-area walker updates ~4 Hz, got ' + r.updates);
assert.ok(Math.abs(r.total - 1) < 0.26, 'skipped time is accumulated, not lost: ' + r.total);
assert.equal(sim({ area: 'town' }, 60).updates, 60, 'same-area walkers update every frame');
for (const [name, w] of Object.entries({
  animal: { area: 'inn', animalDef: {} }, baby: { area: 'inn', _familyBabyFollowing: true }, climb: { area: 'inn', _npcCliffClimb: {} },
  paused: { area: 'inn', pause: Infinity }, threat: { area: 'inn', _wildlifeThreatUntil: 5 }, noArea: { area: '' },
})) assert.equal(sim(w, 30).updates, 30, name + ' keeps per-frame updates');
special = { area: 'inn' };
assert.equal(sim(special, 30).updates, 30, 'dialogue/cutscene walkers keep per-frame updates');
assert.equal(sim({ area: 'inn', _bedLieActive: true }, 60).updates < 10, true, 'sleepers are coarse too');

const mover = { area: 'inn' }; sim(mover, 5); assert.ok(mover._offAreaCoarseDt > 0);
current = 'inn'; assert.equal(T.step(mover, 1 / 60), 1 / 60, 'entering the walker\'s area resumes real dt immediately');
assert.equal(mover._offAreaCoarseDt, 0, 'accumulator cleared on resume');
const big = { area: 'inn' }; current = 'town'; assert.ok(T.step(big, 5) <= 0.5, 'a huge frame is capped');
console.log('off-area npc coarse tick passed');

// Unvisited maps have scheduled locations, never simulated social outcomes.
{
  T.setEnabled(false);
  current = 'town'; special = null;
  let minute = 600, encounters = 0, decisions = 0;
  window.CalendarSystem = { getHour: () => minute / 60, getRawDay: () => 1, getAbsoluteGameHour: () => minute / 60 };
  window.NpcActivityPlanner = { relationshipBonus: () => 8, recordEncounter: () => encounters++ };
  const a = { area: 'inn', rec: { id: 'a', agenda: [{}] }, currentScheduleTarget: { area: 'inn', c: 0, r: 0, pose: 'sit', activity: 'visiting' } };
  const b = { area: 'inn', rec: { id: 'b', agenda: [{}] }, currentScheduleTarget: { area: 'inn', c: 1, r: 0, pose: 'sit', activity: 'visiting' } };
  T.init({ getCurrentArea: () => current, resolveLogicalTarget: rec => { decisions++; return (rec.id === 'a' ? a : b).currentScheduleTarget; }, relocateLogical: () => true });
  for (let i = 0; i <= 15; i++) { minute = 600 + i; T.reconcileBatch([a, b]); }
  assert.equal(encounters, 0, 'unobserved co-presence never creates relationship progress');
  assert.equal(T.getDebug().lazyBatch.socialEncounters, 0, 'off-map social simulation remains disabled');
  assert.equal(decisions, 32, 'each NPC receives one deterministic schedule resolution per clock minute');
  minute = 800; T.reconcileBatch([a, b]);
  assert.equal(encounters, 0, 'time skips never backfill relationship progress');
  assert.equal(T.isLogicallyParked(a), true);
  current = 'inn'; T.reconcileBatch([a, b]);
  assert.equal(T.isLogicallyParked(a), false, 'observed entry restores live behavior');
}
console.log('Off-map schedule-only regression passed.');

// Spouses are never batch-relocated, but each is put in the right place once when a session starts.
{
  T.setEnabled(false);
  current = 'town'; special = null;
  const home = { area: 'interior', c: 15, r: 105, overrideOwner: 'romance' };
  let target = home, moves = [];
  const spouse = area => ({ area, rec: { id: 'wife', agenda: [{}] } });
  const start = () => { moves = []; T.init({ getCurrentArea: () => current, resolveLogicalTarget: () => target,
    relocateLogical: (w, t) => { moves.push(w.rec.id); w.area = t.area; w.currentScheduleTarget = t; return true; } }); };
  for (const who of ['active', 'resident']) {
    window.RomanceSystem = { getSpouse: () => who === 'active' ? { npcId: 'wife' } : null };
    window.FarmAccess = { otherHouseholdNpc: id => who === 'resident' && id === 'wife' ? { household: {} } : null };
    start(); let w = spouse('friend_room');
    T.reconcileBatch([w]);
    assert.deepEqual([moves, w.area], [['wife'], 'interior'], who + ' spouse starts the session at home');
    w.area = 'inn'; T.invalidateBatch(); T.reconcileBatch([w], { covered: true });
    assert.equal(moves.length, 1, who + ' spouse walks everywhere after that');
    start(); target = { ...home, area: 'farm', overrideOwner: 'farm-plots' }; w = spouse('friend_room'); T.reconcileBatch([w]);
    assert.deepEqual([moves, w.area], [['wife'], 'farm'], who + ' spouse already at work starts the session there'); target = home;
    start(); T.reconcileBatch([]); w = spouse('town'); T.reconcileBatch([w]);
    assert.equal(moves.length, 0, 'a spouse the player can see is never jumped');
    start(); target = { ...home, overrideOwner: 'festivals' }; T.reconcileBatch([spouse('friend_room')]);
    assert.equal(moves.length, 0, 'events keep their own arrivals'); target = home;
    window.ActorRegistry = { getPlayers: () => [{}], playerCount: () => 1, isLocalPlayer: () => false, areaOf: () => 'farm' };
    start(); T.reconcileBatch([spouse('friend_room')]);
    assert.equal(moves.length, 0, 'nothing jumps while another player is present');
    delete window.ActorRegistry;
  }
  window.FarmAccess = { otherHouseholdNpc: () => ({ child: {}, household: {} }) }; window.RomanceSystem = { getSpouse: () => null };
  start(); T.reconcileBatch([spouse('friend_room')]);
  assert.equal(T.getDebug().lazyBatch.spousePlacements, 4, 'children keep their own placement');
}
console.log('Spouse session-start placement passed.');
