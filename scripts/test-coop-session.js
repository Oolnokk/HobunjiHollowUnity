#!/usr/bin/env node
'use strict';
// Two (or more) real CoopSession windows talking over an in-memory BroadcastChannel, each with the
// shipped ActorRegistry, TimeConsensus and RemotePlayerState.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

let nowMs = 1000;
const channels = new Set();
class FakeChannel {
  constructor(name) { this.name = name; channels.add(this); }
  postMessage(data) { for (const c of Array.from(channels)) if (c !== this && c.name === this.name) c.onmessage?.({ data: structuredClone(data) }); }
  close() { channels.delete(this); }
}

function makeWindow({ name, guest = false, world = 'w1', area = 'farm', characterId = name, search = '' }) {
  const timers = new Map(), frames = new Map(), listeners = {};
  const w = {
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); }, removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter(x => x !== fn); }, location: { search },
    __hobunjiGameStarted: true,
    __hobunjiPlayerProfile: { nickname: name, worldId: world, worldLabel: 'Farm ' + world, characterId, appearance: { speciesId: name } },
    RuntimeFrameScheduler: { register: (id, fn) => frames.set(id, fn), unregister: id => frames.delete(id) },
    rebuilt: [], said: [], log: [], down: null, pulses: [], passages: [], toasts: [], clock: { day: guest ? 1 : 5, time01: guest ? 0 : 0.25 }, role: 'host', advanced: 0,
  };
  w.ToastNotifications = { showToast: text => w.toasts.push(text) };
  w.RemotePlayerAvatar = { rebuild: p => w.rebuilt.push(p.name), sync() {}, say: (p, text) => { w.said.push([p.name, text]); return true; } };
  w.PlayerChat = { addLog: entry => w.log.push([entry.name, entry.text]) };
  w.PlayerDowned = { bleedOut: () => w.down, applyRevivePulses: pulses => { w.pulses.push(pulses); w.down.remainingS += pulses; if (w.down.remainingS >= w.down.totalS) w.down = null; } };
  const passageListeners = [];
  w.CalendarSystem = {
    getRawDay: () => w.clock.day, getRawTime01: () => w.clock.time01,
    setClockAuthority: role => { w.role = role; }, restoreClock: c => { w.clock = { day: c.day, time01: c.time01 }; },
    onPassageComplete: fn => { passageListeners.push(fn); return () => passageListeners.splice(passageListeners.indexOf(fn), 1); },
    receiveRemotePassage: (record, id) => w.passages.push({ record, id }),
    async devAdvanceHours(hours, { resolution }) {
      w.advanced += hours; w.clock.day += 1;
      for (const fn of passageListeners) fn({ id: 1, kind: 'sleep', actualHours: hours, to: { ...w.clock }, participants: resolution.participants.map(p => ({ playerId: p.id, kind: p.kind, context: p.context })) });
    },
  };
  if (guest) w.HobunjiCoopGuest = {};
  const ctx = { window: w, performance: { now: () => nowMs }, document: { hidden: false }, console, structuredClone, BroadcastChannel: FakeChannel, URLSearchParams,
    setInterval: fn => { const id = timers.size + 1; timers.set(id, fn); return id; }, clearInterval: id => timers.delete(id), setTimeout };
  vm.createContext(ctx);
  for (const f of ['actor-registry', 'time-consensus', 'remote-player-state', 'coop-transport', 'coop-session']) vm.runInContext(read(`docs/js/${f}.js`), ctx);
  const me = { x: 100, y: 100, angle: 0, health: 90, maxHealth: 100 };
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => area);
  return { w, me, ctx, coop: w.CoopSession, setArea: a => { area = a; },
    beat: () => { for (const fn of Array.from(timers.values())) fn(); }, frame: () => { for (const fn of Array.from(frames.values())) fn({}); },
    emit: (type, detail) => { for (const fn of listeners[type] || []) fn({ detail }); },
    others: () => Array.from(w.ActorRegistry.getPlayers()).filter(p => p !== me) };
}
const run = (windows, frames, ms = 16) => { for (let i = 0; i < frames; i++) { nowMs += ms; for (const x of windows) x.frame(); } };

(async () => {
  const host = makeWindow({ name: 'Ana' }), guest = makeWindow({ name: 'Bo', guest: true });

  assert.throws(() => host.coop.start('join'), /protects the saves/, 'a tab on the real saves can never join');
  assert.throws(() => guest.coop.start('host'), /cannot host/);

  // The guest may start first, and the host may still be loading.
  guest.coop.start('join');
  assert.equal(guest.coop.getStatus().phase, 'searching');
  host.w.__hobunjiGameStarted = false;
  host.coop.start('host'); guest.beat();
  assert.match(guest.coop.getStatus().note, /still loading/);
  host.w.__hobunjiGameStarted = true; host.beat(); guest.beat();
  assert.equal(guest.coop.getStatus().phase, 'connected');
  assert.equal(guest.w.role, 'guest', 'the guest follows the host clock');
  assert.deepEqual(guest.w.clock, { day: 5, time01: 0.25 });

  run([host, guest], 20);
  const [bo] = host.others(), [ana] = guest.others();
  assert.equal(bo.name, 'Bo'); assert.equal(ana.name, 'Ana');
  assert.equal(bo.avatarProfile.appearance.speciesId, 'Bo', 'each window draws the other with their own look');
  assert.equal(ana.health, 90);

  // Movement is smooth and arrives.
  let last = ana.x, biggest = 0;
  for (let i = 0; i < 60; i++) { host.me.x += 2; run([host, guest], 1); biggest = Math.max(biggest, ana.x - last); assert(ana.x >= last - 1e-9, 'never steps backwards'); last = ana.x; }
  assert(biggest < 5, `no visible jumps (largest step ${biggest})`);
  run([host, guest], 20);
  assert.equal(ana.x, host.me.x);

  // Facing takes the short way round.
  host.me.angle = 3.0; run([host, guest], 20); host.me.angle = -3.0;
  for (let i = 0; i < 20; i++) { run([host, guest], 1); assert(Math.abs(Math.cos(ana.angle)) > 0.98, 'turned through the back, not through the front'); }

  // Doors: area and position change together, with no glide across the map.
  host.setArea('town'); host.me.x = 5000;
  for (let i = 0; i < 25; i++) { run([host, guest], 1); assert.equal(ana.x === 5000, guest.w.ActorRegistry.areaOf(ana) === 'town'); }
  assert.equal(ana.x, 5000);

  // Presence only: seen, but not a target and not hurt here.
  assert.equal(host.w.ActorRegistry.nearestPlayer(bo.x, bo.y), host.me);
  assert.deepEqual({ ...host.w.RemotePlayerState.applyHit(bo, 50, 0, 0, 100, {}) }, { applied: 0, lethal: false });
  assert.equal(host.w.TimeConsensus.shouldGate(), true);

  // A hidden window that is kept going: its player is away, and safe for a moment after coming back.
  let background = true;
  host.ctx.document.hidden = true;
  host.w.CoopBackground = { running: () => background, install() {}, keep() {} };
  run([host, guest], 30);
  assert.equal(ana._away, true); assert.equal(host.me._away, true);
  assert.deepEqual([guest.coop.getStatus().players[0].hidden, guest.coop.getStatus().players[0].away], [false, true]);
  background = false; host.ctx.document.hidden = false; run([host, guest], 30);
  assert.equal(ana._away, false); assert.equal(host.me._away, false);
  assert(host.me.invulnUntil > nowMs);
  delete host.w.CoopBackground;

  // The host's world is drawn less often than it sends (a menu is open): the guest keeps seeing the last pose, never none.
  {
    const old = host.w.PlayerPoseStream;
    let drawnPose = { o: [0, 0, 0], w: 0, k: 'mace', m: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] }, waiting = null;
    const pass = { valid: () => true, blend: (a, b, k) => (k < 0.5 ? a : b), isBusy: () => false, gearLooks: () => ({ mace: { mastery: 2 } }), cancel: () => false, request: () => false };
    host.w.PlayerPoseStream = { ...pass, cancel: () => { const had = !!waiting; waiting = null; return had; }, request: done => { if (waiting) return false; waiting = done; return true; } };
    guest.w.PlayerPoseStream = pass;
    const draw = () => { const done = waiting; waiting = null; nowMs += 1; done?.(drawnPose); };
    let none = 0;
    for (let i = 0; i < 120; i++) { run([host, guest], 1); if (i % 7 === 0) draw(); if (i > 30 && !ana.netPose) none++; }
    assert.equal(none, 0, 'a send between two drawn frames repeats the pose');
    assert.equal(ana.netPose.k, 'mace');
    for (let i = 0; i < 100; i++) run([host, guest], 1); // Nothing at all is drawn for longer than a second.
    assert.equal(ana.netPose, null, 'but not for ever');
    draw(); run([host, guest], 20); assert(ana.netPose);
    drawnPose = null; draw(); run([host, guest], 20); assert.equal(ana.netPose, null, 'a body that is not drawn has no pose');

    // Another tool is repaired: the look of the one in their hand is still the same object, so it is not built again.
    run([host, guest], 150); const before = ana.heldGear.mace; assert(before);
    host.w.PlayerPoseStream.gearLooks = () => ({ mace: { mastery: 2 }, bow: { mastery: 1 } }); run([host, guest], 150);
    assert(ana.heldGear.bow); assert.equal(ana.heldGear.mace, before);
    host.w.PlayerPoseStream.gearLooks = () => ({ mace: { mastery: 3 } }); run([host, guest], 150);
    assert.notEqual(ana.heldGear.mace, before);
    if (old) host.w.PlayerPoseStream = old; else delete host.w.PlayerPoseStream;
    delete guest.w.PlayerPoseStream; run([host, guest], 150);
  }

  // New clothes rebuild the body once.
  guest.w.__hobunjiPlayerProfile.equippedCosmetics = ['hat']; run([host, guest], 150);
  assert.deepEqual(host.w.rebuilt, ['Bo']);

  // Sleep: the guest waits for the host, one clock advance happens, both finish it.
  const context = { bed: { id: 'bed1' } };
  assert.equal(guest.w.TimeConsensus.requestRest(guest.me, { kind: 'sleep', minutes: 480, context, run() { assert.fail('a guest never advances the clock'); } }).state, 'waiting');
  assert.equal(host.w.TimeConsensus.stateOf(bo), 'resting');
  host.w.TimeConsensus.requestRest(host.me, { kind: 'sleep', minutes: 60, run() { assert.fail('the longer sleep wins'); } });
  assert.equal(host.w.advanced, 8);
  assert.equal(guest.w.TimeConsensus.stateOf(guest.me), 'none', 'the guest woke up');
  assert.equal(guest.w.passages.length, 1);
  const { record, id } = guest.w.passages[0];
  assert.deepEqual({ ...record.participants.find(p => p.playerId === id).context }, context, 'with their own bed');
  assert.equal(guest.w.clock.day, 6);

  // Getting up withdraws the vote.
  guest.w.TimeConsensus.requestRest(guest.me, { kind: 'wait', minutes: 60 }); guest.w.TimeConsensus.cancelRest(guest.me);
  assert.equal(host.w.TimeConsensus.stateOf(bo), 'none');

  // A third window sees everybody, through the host.
  const third = makeWindow({ name: 'Cy', guest: true }); third.coop.start('join'); run([host, guest, third], 20);
  assert.deepEqual(third.others().map(p => p.name).sort(), ['Ana', 'Bo']);
  assert.deepEqual(guest.others().map(p => p.name).sort(), ['Ana', 'Cy']);
  const [boThere] = third.others().filter(p => p.name === 'Bo');

  // Chat reaches everyone once, under the speaker's name, and not the speaker again.
  guest.emit('hobunji-player-chat-send', { text: 'hello' });
  assert.deepEqual([host.w.said, third.w.said, guest.w.said], [[['Bo', 'hello']], [['Bo', 'hello']], []]);
  host.emit('hobunji-player-chat-send', { text: 'x'.repeat(1000) });
  assert.equal(guest.w.log[0][1].length, 300);

  // Downed: everyone sees it, a guest next to them revives them through the host, and only their own window heals.
  host.setArea('farm'); host.me.x = guest.me.x; host.me.y = guest.me.y; run([host, guest, third], 20);
  const TILE = 55, hold = reviver => reviver.w.RemotePlayerState.getHoldTarget(0, 0, { player: reviver.me, TILE, getCurrentArea: () => 'farm' });
  assert.equal(hold(third), null);
  guest.w.down = { remainingS: 15, totalS: 25 }; run([host, guest, third], 20);
  for (const x of [host, third]) assert.equal(x.w.RemotePlayerState.hasDownedInArea('farm'), true);
  const target = hold(third);
  assert.match(target.holdLabel, /Bo/);
  target.onRevivePulses(1); assert.deepEqual(guest.w.pulses, [1]);
  run([host, guest, third], 20);
  assert.equal(third.w.RemotePlayerState.remainingBleedOutS(boThere), 16, 'progress comes back from their window');
  assert.equal(hold(third).reviveEpisode, target.reviveEpisode, 'still the same hold');
  third.me.x += TILE * 30; run([host, guest, third], 20); target.onRevivePulses(1);
  assert.equal(guest.w.pulses.length, 1, 'not from across the map');
  third.me.x -= TILE * 30; run([host, guest, third], 20);
  for (let i = 0; i < 9; i++) target.onRevivePulses(1);
  assert.equal(guest.w.down, null); run([host, guest, third], 20);
  assert.equal(hold(third), null); assert.equal(boThere._downed, false);
  third.emit('pagehide');
  assert.deepEqual(guest.others().map(p => p.name), ['Ana']);

  // Wrong world is refused with a reason.
  const lost = makeWindow({ name: 'Di', guest: true, world: 'w2' }); lost.coop.start('join');
  assert.equal(lost.coop.getStatus().phase, 'refused'); assert.match(lost.coop.getStatus().note, /Farm w1/);
  lost.coop.stop();

  // A hidden window goes quiet without being dropped; a vanished one is dropped.
  guest.ctx.document.hidden = true; guest.beat(); nowMs += 60000; host.beat();
  assert.equal(host.others().length, 1); assert.equal(host.coop.getStatus().players[0].hidden, true);
  guest.ctx.document.hidden = false; guest.beat(); nowMs += 11000; host.beat();
  assert.equal(host.others().length, 0);
  assert.equal(guest.coop.getStatus().phase, 'searching'); assert.equal(guest.w.role, 'host', 'the copy keeps its own time again');
  guest.beat(); run([host, guest], 20);
  assert.equal(host.others().length, 1, 'and it reconnects by itself');

  // The later of two hosts steps down.
  const second = makeWindow({ name: 'Ed' }); await new Promise(r => setTimeout(r, 5));
  second.coop.start('host'); host.beat();
  assert.equal(second.coop.getStatus().role, 'off'); assert.equal(host.coop.getStatus().role, 'host');

  host.coop.stop();
  assert.equal(guest.others().length, 0); assert.equal(host.w.ActorRegistry.playerCount(), 1);

  // A bad connection still delivers reliable messages in order.
  const got = [], rx = host.w.CoopTransport.createLocal({ room: 'sim', onMessage: m => got.push(m.n) });
  const tx = guest.w.CoopTransport.createLocal({ room: 'sim', simulate: { latencyMs: 2, jitterMs: 15, loss: 1 }, onMessage() {} });
  for (let n = 0; n < 20; n++) { tx.send({ n }); tx.send({ n: 'lost' }, { reliable: false }); }
  await new Promise(r => setTimeout(r, 120));
  assert.deepEqual(got, Array.from({ length: 20 }, (_, n) => n));
  rx.close(); tx.close();
  console.log('co-op session: join, movement, look, clock, sleep, relay, reconnect, bad connection: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
