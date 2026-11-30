#!/usr/bin/env node
'use strict';
// The passage completion record (js/calendar-system.js "Passage completion", issue #2191): ONE record per finished Sleep / Wait /
// dev passage, carrying requested vs actual hours, the result, and a participant entry per player with the bed, seat and location
// they captured when they lay down. Runs the shipped CalendarSystem through its real modal with virtual timers, including a co-op
// vote another player wins (the superseded sleeper still appears, with their own bed).
const assert = require('node:assert/strict');
const { fixture, H } = require('./lib/calendar-system-fixture');

const plain = value => JSON.parse(JSON.stringify(value)); // Values built inside the vm have another realm's prototypes; compare their data.
const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); await new Promise(r => setImmediate(r)); };
const BED = Object.freeze({ id: 'decor_bed1', key: 'basicBed', areaId: 'interior', col: 4, row: 3, ownerPieceId: 'room_1' });
const slider = (backdrop, hours) => backdrop.querySelector('#timePassageSlider').listeners.get('input')({ target: { value: String(hours) } });
const confirm = backdrop => backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
const cancel = backdrop => backdrop.querySelector('#timePassageCancel').listeners.get('click')({});

(async () => {
  // ── A bed sleep: the record says which bed, who, where, and how long it REALLY was ────────────────────────
  {
    const f = fixture({ time01: H(22), day: 4 });
    const received = [];
    f.clock.onPassageComplete(record => received.push(record));
    const backdrop = f.openPassage('sleep', { bed: BED });
    slider(backdrop, 3);
    f.player.x = 321; f.player.y = 87; f.player.health = 10;
    await confirm(backdrop); await settle();
    assert.equal(f.dispatched.length, 1, 'one passage emits exactly one completion event');
    const d = f.dispatched[0].detail;
    assert.equal(f.dispatched[0].type, 'hobunji-time-passage');
    assert.equal(received.length, 1);
    assert.equal(received[0], d, 'onPassageComplete hands listeners the same record the DOM event carries');
    assert.deepEqual([d.version, d.kind, d.source, d.requestedHours, d.actualHours, d.result], [1, 'sleep', 'menu', 3, 3, 'completed']);
    assert.deepEqual(plain(d.from), { day: 4, time01: H(22) });
    assert.equal(d.to.day, 4);
    assert.ok(Math.abs(d.to.time01 - H(25)) < 1e-9, 'three hours from 22:00 is 01:00');
    assert.equal(d.participants.length, 1);
    const me = d.participants[0];
    assert.equal(me.local, true);
    assert.equal(me.kind, 'sleep');
    assert.equal(me.characterId, 'char-1', 'the participant is attributed to the character who slept');
    assert.deepEqual(plain(me.bed), plain(BED), 'and to the bed they used');
    assert.equal(me.seat, null);
    assert.deepEqual(plain(me.location), { areaId: null, x: 321, y: 87 }, 'location is captured at confirmation (area unknown without the game)');
    assert.equal(f.player.health, f.player.maxHealth, 'a real sleep restores the local sleeper');
    assert.ok(Object.isFrozen(d) && Object.isFrozen(d.participants) && Object.isFrozen(me), 'the record is immutable');
    assert.throws(() => { d.actualHours = 99; }, TypeError, 'a consumer cannot rewrite it for the next consumer');
    assert.deepEqual(plain(f.clock.timeDebugSnapshot().lastCompletion), { id: d.id, kind: 'sleep', source: 'menu', actualHours: 3, result: 'completed', participants: 1 });
  }

  // ── Context is captured at initiation and cannot be changed afterwards ───────────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    const bed = { id: 'b1', key: 'doubleBed', area: 'interior', col: 1, row: 2, ownerPieceId: 'r1' }; // game.js hands `areaId`; `area` is accepted too
    const backdrop = f.openPassage('sleep', { bed });
    bed.key = 'tampered'; bed.id = 'someone-elses-bed'; // mutate the caller's object after opening
    slider(backdrop, 1);
    await confirm(backdrop); await settle();
    const me = f.dispatched[0].detail.participants[0];
    assert.equal(me.bed.key, 'doubleBed');
    assert.equal(me.bed.id, 'b1', 'the bed is the one the passage was opened with, whatever the caller does to its object later');
    assert.equal(me.bed.areaId, 'interior');
  }

  // ── A closed menu leaks nothing into a later, unrelated sleep ────────────────────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    cancel(f.openPassage('sleep', { bed: BED }));
    const backdrop = f.openPassage('sleep'); // a sleep that did not start at a bed
    slider(backdrop, 2);
    await confirm(backdrop); await settle();
    const me = f.dispatched.at(-1).detail.participants[0];
    assert.equal(me.bed, null, 'the earlier menu\'s bed does not carry over');
    assert.equal(f.dispatched.length, 1, 'closing a menu without confirming emits no completion');
  }

  // ── A seated Wait records the seat; it is not a sleep and restores nothing ───────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    f.furnitureDebug.sitState = { phase: 'active', furnitureKey: 'chairSimple', furnitureId: 'decor_chair9', col: 2, row: 6, seatIndex: 0 };
    f.player.health = 10;
    const backdrop = f.openPassage('wait');
    slider(backdrop, 2);
    await confirm(backdrop); await settle();
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.kind, d.actualHours, d.result], ['wait', 2, 'completed']);
    const me = d.participants[0];
    assert.equal(me.kind, 'wait');
    assert.equal(me.bed, null);
    assert.deepEqual(plain(me.seat), { furnitureKey: 'chairSimple', furnitureId: 'decor_chair9', col: 2, row: 6, seatIndex: 0 });
    assert.equal(f.player.health, 10, 'waiting does not heal');
  }

  // ── Cancelling: a partial keeps its real hours; a zero-hour cancel is a no-op ────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    const backdrop = f.openPassage('sleep', { bed: BED });
    slider(backdrop, 8);
    let hours = 0;
    f.clock.registerClockHandlers({ onHour: () => { if (++hours === 3) cancel(backdrop); } });
    f.player.health = 10;
    await confirm(backdrop); await settle();
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.requestedHours, d.actualHours, d.result], [8, 3, 'cancelled'], 'a cancelled sleep reports the three hours that really elapsed');
    assert.equal(d.participants[0].bed.id, 'decor_bed1', 'a partial sleep still knows its bed');
    assert.equal(f.player.health, f.player.maxHealth, 'a genuine partial sleep still restores');
  }
  {
    const f = fixture({ time01: H(10) });
    const backdrop = f.openPassage('sleep', { bed: BED });
    f.context.setTimeout = fn => { cancel(backdrop); Promise.resolve().then(fn); return 1; }; // cancelled during the first hour's hold
    f.player.health = 10;
    await confirm(backdrop); await settle();
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.actualHours, d.result], [0, 'cancelled']);
    assert.equal(f.calendar.time01, H(10), 'a zero-hour cancel moved the clock nowhere');
    assert.equal(f.player.health, 10, 'and restored nothing');
  }

  // ── A dev skip: same record, no participants, no benefits ────────────────────────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    f.player.health = 10;
    const result = await f.clock.devAdvanceHours(2);
    assert.equal(result.ok, true);
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.kind, d.source, d.actualHours, d.result, d.participants.length], ['dev', 'dev', 2, 'completed', 0]);
    assert.equal(f.player.health, 10, 'a developer skip heals nobody');
  }

  // ── Each passage has its own id (the dedupe key) ─────────────────────────────────────────────────────────
  {
    const f = fixture({ time01: H(10) });
    await f.clock.devAdvanceHours(1);
    await f.clock.devAdvanceHours(1);
    const ids = f.dispatched.map(event => event.detail.id);
    assert.equal(new Set(ids).size, 2);
    assert.ok(ids[1] > ids[0], 'ids increase');
  }

  // ── Co-op: the vote carries each player's own context, and a superseded sleeper is still credited ───────
  {
    const f = fixture({ coop: true, time01: H(22), day: 2 });
    const reg = f.window.ActorRegistry, tc = f.window.TimeConsensus;
    const other = { x: 10, y: 0, health: 100, maxHealth: 100, name: 'Dummy' };
    reg.registerPlayer(f.player, { playerId: 'host', local: true });
    reg.registerPlayer(other, { playerId: 'dummy-player' });
    f.player.health = 10;
    const backdrop = f.openPassage('sleep', { bed: BED });
    slider(backdrop, 8);
    await confirm(backdrop); await settle();
    assert.equal(f.dispatched.length, 0, 'one player asleep: nothing happens on their say-so');
    // The other player lies down for LONGER, so their skip is the one that happens (the local vote is superseded).
    tc.requestRest(other, { kind: 'sleep', source: 'dummy', minutes: 12 * 60, run: resolution => { void f.clock.devAdvanceHours(12, { resolution }); } });
    await settle();
    assert.equal(f.dispatched.length, 1, 'one passage happens, once');
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.kind, d.source, d.actualHours], ['sleep', 'dummy', 12], 'the winning vote\'s passage');
    assert.equal(d.participants.length, 2, 'everyone who took part is on the record');
    const mine = d.participants.find(p => p.local), theirs = d.participants.find(p => !p.local);
    assert.equal(mine.playerId, 'host');
    assert.deepEqual(plain(mine.bed), plain(BED), 'the superseded sleeper keeps THEIR bed, captured when they confirmed');
    assert.equal(mine.kind, 'sleep');
    assert.equal(theirs.playerId, 'dummy-player');
    assert.equal(theirs.bed, null, 'the other player\'s context is theirs alone');
    assert.equal(f.player.health, f.player.maxHealth, 'the sleeper whose vote lost still wakes restored (it used to be only the winner)');
  }
  { // The local vote wins: still one passage, both players on the record.
    const f = fixture({ coop: true, time01: H(22), day: 2 });
    const reg = f.window.ActorRegistry, tc = f.window.TimeConsensus;
    const other = { x: 10, y: 0, health: 100, maxHealth: 100 };
    reg.registerPlayer(f.player, { playerId: 'host', local: true });
    reg.registerPlayer(other, { playerId: 'guest' });
    tc.requestRest(other, { kind: 'wait', source: 'guest-menu', minutes: 60, context: { kind: 'wait', playerId: 'guest', characterId: 'char-guest', location: { areaId: 'interior', x: 1, y: 2 }, bed: null, seat: { furnitureKey: 'bench' } }, run() { throw new Error('the shorter vote must not run'); } });
    const backdrop = f.openPassage('sleep', { bed: BED });
    slider(backdrop, 4);
    await confirm(backdrop); await settle();
    assert.equal(f.dispatched.length, 1);
    const d = f.dispatched[0].detail;
    assert.deepEqual([d.kind, d.actualHours, d.participants.length], ['sleep', 4, 2]);
    const guest = d.participants.find(p => !p.local);
    assert.equal(guest.playerId, 'guest');
    assert.equal(guest.characterId, 'char-guest', 'a remote participant\'s own attribution comes from their own vote');
    assert.equal(guest.kind, 'wait', 'a participant may have waited while the owner slept; each keeps their own kind');
    assert.deepEqual(plain(guest.seat), { furnitureKey: 'bench' });
    assert.equal(d.participants.find(p => p.local).bed.id, 'decor_bed1');
  }

  console.log('test-passage-completion: ok');
})().catch(error => { console.error(error); process.exit(1); });
