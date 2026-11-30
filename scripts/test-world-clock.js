#!/usr/bin/env node
'use strict';
// The world clock (js/calendar-system.js "World clock"): ONE pipeline moves calendar.day/time01 forward, whatever
// asked for the time (natural frame, Sleep/Wait, dev skip, blackout), and every represented hour / day it reaches
// runs its world effects exactly once, in order, synchronously. Executes the shipped module in a vm; Sleep/Wait is
// driven through its real modal (virtual timers), including cancellation, the midnight gate and the co-op vote.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const close = (a, b, msg = '') => assert.ok(Math.abs(a - b) < 1e-9, `${msg} ${a} !~ ${b}`);
const plain = value => JSON.parse(JSON.stringify(value)); // Values built inside the vm have another realm's prototypes; compare their data.
const H = hour => (hour - 6) / 24; // time01 of a wall-clock hour (the day starts at 06:00).

function element() {
  const children = new Map(), classes = new Set(), listeners = new Map();
  return {
    style: {}, dataset: {}, value: '1', textContent: '', innerHTML: '', disabled: false, listeners,
    appendChild() {}, setAttribute() {}, focus() {},
    classList: { add: (...n) => n.forEach(x => classes.add(x)), remove: (...n) => n.forEach(x => classes.delete(x)), contains: n => classes.has(n) },
    querySelector(selector) { if (!children.has(selector)) children.set(selector, element()); return children.get(selector); },
    addEventListener(name, fn) { listeners.set(name, fn); },
  };
}

// Builds a fresh game-shaped fixture around the real calendar-system.js (and optionally the co-op modules).
function fixture({ coop = false, day = 5, time01 = H(10) } = {}) {
  const calendar = { day, time01, weather: 'clear' };
  const events = [];              // everything observable, in order
  const dispatched = [];          // hobunji-time-passage events
  const panels = new Map();
  let fakeNow = 0;
  const made = [];
  const document = {
    body: null, head: { appendChild() {} }, documentElement: { dataset: {} },
    getElementById: () => null, addEventListener() {}, querySelector: () => null,
    createElement: () => { const el = element(); made.push(el); return el; },
  };
  const player = { x: 0, y: 0, health: 10, maxHealth: 100, stamina: 1, maxStamina: 50 };
  const window = {
    __hobunjiGameStarted: true, addEventListener() {}, __farmLog() {}, innerWidth: 800, innerHeight: 600,
    matchMedia: () => ({ matches: true }),
    DevCompanion: { registerPanel: panel => panels.set(panel.id, panel) },
    PlayerSocialPoses: { getPlayerEntity: () => player },
    WeatherFX: { updateRainState() { events.push('rain-state'); } },
    dispatchEvent: event => { dispatched.push(event); return true; },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  class Color { setHSL() { return this; } }
  // Timers are virtual: delays collapse to a microtask so a whole Sleep runs in one test tick.
  const context = vm.createContext({
    window, document, THREE: { Color }, console, CustomEvent, Promise, Math, Number, JSON, localStorage: { getItem: () => null, setItem() {} },
    performance: { now: () => fakeNow }, setInterval: () => 1, clearInterval() {},
    setTimeout: fn => { Promise.resolve().then(() => { fakeNow += 1; fn(); }); return 1; },
    requestAnimationFrame: fn => { Promise.resolve().then(() => { fakeNow += 1e6; fn(fakeNow); }); return 1; },
  });
  if (coop) for (const f of ['sim-clock', 'actor-registry', 'time-consensus']) vm.runInContext(read(`docs/js/${f}.js`), context);
  vm.runInContext(read('docs/js/calendar-system.js'), context);
  const deps = { calendar, MORNING_HOUR: 6, NIGHT_HOUR: 22 }; // game.js still passes 22; CalendarSystem owns the 24-hour cycle
  window.CalendarSystem.init(deps);
  const clock = window.CalendarSystem;
  clock.registerClockHandlers({
    onHour: info => events.push(`H${info.hour}`),
    onDay: info => events.push(`D${info.day}`),
  });
  // Opens the real Sleep/Wait modal and returns the backdrop whose controls (#timePassageConfirm, ...) carry the module's own listeners.
  function openPassage(kind) {
    document.body = { appendChild() {} };
    assert.equal(clock.openTimePassage(kind), true);
    return made.find(el => el.querySelector('#timePassageConfirm')?.listeners.has('click'));
  }
  return { clock, calendar, deps, events, dispatched, window, player, panels, context, openPassage };
}

// ── The cycle is the full 24-hour day; the three old accessors are gone ──────────────────────────────────────
{
  const f = fixture({ time01: 0 });
  assert.equal(f.deps.NIGHT_HOUR, 30, 'CalendarSystem.init owns the 24-hour cycle (sky-dome no longer patches it)');
  assert.equal(f.clock.getHour(0), 6);
  assert.equal(f.clock.getHour(H(24)), 0, 'wall-clock hour wraps at midnight');
  assert.equal(f.clock.getRepresentedHour(H(24)), 24, 'the represented hour does not');
  assert.equal(f.clock.constants.TARGET_DAY_LENGTH_SECONDS, 1008);
  const desc = Object.getOwnPropertyDescriptor(f.calendar, 'time01');
  assert.ok('value' in desc && !desc.get && !desc.set, 'calendar.time01 is plain data: no accessor guesses whether a write was a frame tick');
}

// ── Natural tick: 1008 s is one represented day; every hour once, the morning rollover once, in order ────────
{
  const f = fixture({ time01: 0, day: 3 });
  for (let i = 0; i < 2016; i++) f.clock.tickNatural(0.5); // 1008 simulated seconds
  assert.equal(f.calendar.day, 4);
  close(f.calendar.time01, 0, 'back at 06:00');
  assert.deepEqual(f.events, [...Array.from({ length: 23 }, (_, i) => `H${7 + i > 23 ? 7 + i - 24 : 7 + i}`), 'D4', 'H6'],
    'hours 7..23, 0..5 then the rollover: day effects first, then the new morning hour');
  assert.equal(f.events.filter(e => e === 'D4').length, 1);
  assert.equal(f.events.filter(e => e[0] === 'H').length, 24, 'exactly 24 hourly effects a day');
}

// ── One huge natural step (a long hitch) crosses every boundary it should, none twice ────────────────────────
{
  const f = fixture({ time01: H(12), day: 1 });
  f.clock.tickNatural(1500); // 1.488 days
  assert.equal(f.events.filter(e => e[0] === 'D').length, 1);
  assert.equal(f.events.filter(e => e[0] === 'H').length, 35, '35 hour edges in 35.7 hours');
}

// ── Explicit skips use the same road: hourly AND daily effects run, exactly once ─────────────────────────────
{
  const f = fixture({ time01: H(10) });
  const r = f.clock.advanceClock({ hours: 5, source: 'dev' });
  assert.equal(r.applied, true);
  assert.deepEqual(f.events, ['H11', 'H12', 'H13', 'H14', 'H15'], 'a skip no longer omits the hourly callbacks');
  close(f.calendar.time01, H(15));
  assert.equal(r.actualMinutes, 300);
  assert.deepEqual(plain(r.boundaryHours), [11, 12, 13, 14, 15]);
}
{ // Across midnight and dawn: the skip walks the same hours the sky does.
  const f = fixture({ time01: H(22), day: 7 });
  const r = f.clock.advanceClock({ hours: 10, source: 'sleep' });
  assert.deepEqual(f.events, ['H23', 'H0', 'H1', 'H2', 'H3', 'H4', 'H5', 'D8', 'H6', 'H7', 'H8'], '10 hour edges (landing exactly on 08:00 counts) and the one rollover, in order');
  assert.equal(f.calendar.day, 8);
  close(f.calendar.time01, H(8));
  assert.equal(r.dayBoundaries, 1);
  assert.equal(r.hourBoundaries, 10);
}
{ // Several days at once.
  const f = fixture({ time01: H(13.5), day: 2 });
  const r = f.clock.advanceClock({ hours: 72, source: 'dev' });
  assert.equal(f.calendar.day, 5);
  close(f.calendar.time01, H(13.5), 'three full days land on the same time of day with no float drift');
  assert.equal(r.dayBoundaries, 3);
  assert.equal(f.events.filter(e => e[0] === 'D').length, 3);
  assert.equal(f.events.filter(e => e[0] === 'H').length, 72);
}

// ── Skipped time is the same as naturally elapsed time ────────────────────────────────────────────────────────
{
  const natural = fixture({ time01: H(20), day: 9 }), skipped = fixture({ time01: H(20), day: 9 });
  for (let i = 0; i < 1260; i++) natural.clock.tickNatural(0.5); // 630 s = 15 represented hours
  skipped.clock.advanceClock({ hours: 15, source: 'sleep' });
  assert.deepEqual(natural.events, skipped.events, 'identical effects in identical order');
  assert.equal(natural.calendar.day, skipped.calendar.day);
  close(natural.calendar.time01, skipped.calendar.time01, 'same clock');
}

// ── Edges: landing exactly, starting on an edge, fractions, float dust ───────────────────────────────────────
{
  const f = fixture({ time01: H(9) });
  f.clock.advanceClock({ hours: 1, source: 'dev' });
  assert.deepEqual(f.events, ['H10'], 'landing on an hour counts it once');
  assert.equal(f.calendar.time01, H(10), 'and lands exactly on it');
  f.events.length = 0;
  f.clock.advanceClock({ minutes: 0, source: 'dev' });
  assert.deepEqual(f.events, [], 'starting on an edge is not crossing it');
  f.clock.advanceClock({ minutes: 59, source: 'dev' });
  assert.deepEqual(f.events, [], 'an hour minus a minute crosses nothing');
  f.clock.advanceClock({ minutes: 1, source: 'dev' });
  assert.deepEqual(f.events, ['H11']);
}
{
  const f = fixture({ time01: H(10.75) });
  f.clock.advanceClock({ minutes: 30, source: 'blackout' });
  assert.deepEqual(f.events, ['H11'], 'a half hour from :45 crosses the next hour once');
  close(f.calendar.time01, H(11.25));
}
{
  const f = fixture({ time01: H(10) + 1e-12 }); // dust just above an edge: still "on" 10:00
  f.clock.advanceClock({ hours: 1, source: 'dev' });
  assert.deepEqual(f.events, ['H11']);
}

// ── Blackout: a forced skip across a day boundary used to rewrite the clock and run NOTHING ──────────────────
{
  const f = fixture({ time01: H(5), day: 3 });
  const r = f.clock.advanceClock({ minutes: 1440, source: 'blackout' });
  assert.equal(f.calendar.day, 4);
  assert.equal(f.events.filter(e => e[0] === 'D').length, 1, 'the day rollover effects run (crops, weather, regrowth...)');
  assert.equal(f.events.filter(e => e[0] === 'H').length, 24);
  assert.equal(r.source, 'blackout');
}

// ── Restoring is not time passing ─────────────────────────────────────────────────────────────────────────────
{
  const f = fixture({ time01: H(10), day: 4 });
  const seen = [];
  f.clock.onClockAdvance(record => seen.push(record));
  const r = f.clock.restoreClock({ day: 40, time01: 0.9, source: 'load' });
  assert.equal(f.calendar.day, 40);
  close(f.calendar.time01, 0.9);
  assert.deepEqual(f.events, [], 'loading a world / resetting the farm / a debug jump run no hour or day effects');
  assert.equal(r.kind, 'restore');
  assert.deepEqual(seen.map(x => x.kind), ['restore'], 'but it is announced, so a host can sync guests');
  f.clock.restoreClock({ time01: 1.25 });
  assert.equal(f.calendar.day, 41, 'a saved 1.25 is the next morning, not an out-of-range clock');
  close(f.calendar.time01, 0.25);
  assert.equal(f.clock.restoreClock({}).applied, false);
}

// ── Records: what a host would broadcast / what completion events are built from ─────────────────────────────
{
  const f = fixture({ time01: H(23), day: 2 });
  const seen = [];
  f.clock.onClockAdvance(record => seen.push(record));
  for (let i = 0; i < 10; i++) f.clock.tickNatural(0.04);
  assert.equal(seen.length, 0, 'a natural frame that crosses nothing publishes nothing (and allocates nothing)');
  const r = f.clock.advanceClock({ hours: 8, source: 'sleep' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0], r);
  assert.equal(r.source, 'sleep');
  assert.equal(r.requestedMinutes, 480);
  assert.equal(r.actualMinutes, 480);
  assert.deepEqual([r.from.day, r.to.day], [2, 3]);
  assert.ok(Math.abs(r.from.hour - 23) < 0.02, `from hour ${r.from.hour}: the 10 natural frames before it moved the clock ~35 s`);
  assert.ok(r.seq > 0);
  f.clock.tickNatural(3600 * 0.0); // zero: ignored
  const before = f.clock.getClockDebug().seq;
  f.clock.advanceClock({ hours: 1, source: 'dev' });
  assert.equal(f.clock.getClockDebug().seq, before + 1, 'every applied change gets the next sequence number');
}
{ // A natural frame that DOES cross an edge is published.
  const f = fixture({ time01: H(10) - 0.0001, day: 1 });
  const seen = [];
  f.clock.onClockAdvance(record => seen.push(record));
  f.clock.tickNatural(1.5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].source, 'natural');
  assert.deepEqual(f.events, ['H10']);
}

// ── Refusals: bad input and a guest never touch the clock; the host's time reaches a guest via restoreClock ─
{
  const f = fixture({ time01: H(10), day: 6 });
  for (const bad of [{ hours: NaN }, { hours: -1 }, { minutes: Infinity }, { minutes: 24 * 60 * 401 }, {}]) {
    const r = f.clock.advanceClock({ ...bad, source: 'dev' });
    assert.equal(r.applied, false, JSON.stringify(bad));
    assert.equal(r.reason, 'invalid');
  }
  assert.equal(f.calendar.time01, H(10));
  assert.equal(f.clock.getClockAuthority(), 'host');
  f.clock.setClockAuthority('guest');
  assert.equal(f.clock.tickNatural(30), null, 'a guest does not run a natural clock of its own');
  const refused = f.clock.advanceClock({ hours: 4, source: 'sleep' });
  assert.deepEqual([refused.applied, refused.reason], [false, 'guest']);
  assert.equal(f.calendar.time01, H(10));
  assert.deepEqual(f.events, []);
  assert.equal(f.clock.restoreClock({ day: 9, time01: H(12), source: 'host-sync' }).applied, true, 'host time arrives as a restore');
  assert.equal(f.calendar.day, 9);
  const authoritative = f.clock.advanceClock({ hours: 1, source: 'host-relay', authoritative: true });
  assert.equal(authoritative.applied, true, 'an advance the host decided can be replayed with its effects');
  f.clock.setClockAuthority('host');
  assert.equal(f.clock.advanceClock({ hours: 1, source: 'dev' }).applied, true);
}
{ // A handler cannot advance the clock it is being called for.
  const f = fixture({ time01: H(10) });
  let inner = null;
  f.clock.registerClockHandlers({ onHour: () => { inner = f.clock.advanceClock({ hours: 1, source: 'dev' }); } });
  f.clock.advanceClock({ hours: 2, source: 'dev' });
  assert.equal(inner.applied, false);
  assert.equal(inner.reason, 'reentrant');
  close(f.calendar.time01, H(12), 'no double counting');
  assert.deepEqual(f.events, ['H11', 'H12']);
}
{ // A throwing handler does not wedge the clock or skip later boundaries.
  const f = fixture({ time01: H(10) });
  const original = f.context.console.error; f.context.console.error = () => {};
  f.clock.registerClockHandlers({ onHour: info => { if (info.hour === 11) throw new Error('boom'); } });
  const r = f.clock.advanceClock({ hours: 3, source: 'dev' });
  f.context.console.error = original;
  assert.equal(r.errors, 1);
  assert.deepEqual(f.events, ['H11', 'H12', 'H13']);
  close(f.calendar.time01, H(13));
}

// ── Speed controls and pausing ───────────────────────────────────────────────────────────────────────────────
{
  const f = fixture({ time01: 0 });
  const panel = f.panels.get('time-weather');
  const step = () => { const before = f.calendar.time01; f.clock.tickNatural(10); return f.calendar.time01 - before; };
  close(step(), 10 / 1008, 'normal speed: 1008 s per represented day');
  assert.equal(panel.onAction('speed', { speed: 2 }).ok, true);
  close(step(), 20 / 1008, 'dev companion 2x');
  assert.equal(panel.onAction('speed', { speed: 0 }).ok, true);
  assert.equal(step(), 0, 'paused');
  assert.equal(f.clock.getNaturalGameHoursPerSecond(), 0);
  f.clock.advanceClock({ hours: 1, source: 'dev' });
  assert.equal(f.events.at(-1), 'H7', 'explicit skips still work while natural time is paused');
  for (const speed of [-1, 61, NaN, Infinity, 'x']) assert.equal(panel.onAction('speed', { speed }).ok, false);
  assert.equal(step(), 0, 'invalid requests keep the previous speed');
  panel.onAction('speed', { speed: 1 });
  close(f.clock.getNaturalGameHoursPerSecond(), 24 / 1008, 'water and the clock now share one rate (it used to be 1.5x too fast)');
  f.window.__hobunjiGameStarted = false;
  assert.equal(step(), 0, 'the clock does not run before the world has started');
}

// ── Gates hold the natural clock (the midnight Day Review) ───────────────────────────────────────────────────
{
  const f = fixture({ time01: H(24) - 0.0001, day: 1 });
  const asked = [];
  let hold = true;
  f.clock.registerClockGate({ id: 'g', natural(ctx) { asked.push({ from: ctx.fromHour, to: ctx.toHour, day: ctx.day }); return hold && ctx.fromHour < 24 && ctx.toHour >= 24; } });
  f.clock.tickNatural(5);
  assert.equal(f.calendar.time01, H(24) - 0.0001, 'a frame that would cross midnight is dropped while the gate holds');
  assert.equal(asked.length, 1);
  assert.ok(asked[0].from < 24 && asked[0].to >= 24, 'the gate is given continuous represented hours (24 = midnight)');
  hold = false;
  f.clock.tickNatural(5);
  assert.ok(f.calendar.time01 > H(24) - 0.0001, 'released: the clock moves');
  const dbg = f.clock.getClockDebug();
  assert.deepEqual(plain(dbg.gates), ['g']);
}

(async () => {
  // ── Sleep / Wait through the real modal ──────────────────────────────────────────────────────────────────────
  const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve(); await new Promise(r => setImmediate(r)); };
  { // Sleep 3 hours: hourly effects for each skipped hour, one completion event, player restored, natural clock frozen meanwhile.
    const f = fixture({ time01: H(10), day: 2 });
    const backdrop = f.openPassage('sleep');
    const confirm = backdrop.querySelector('#timePassageConfirm'), cancel = backdrop.querySelector('#timePassageCancel'), slider = backdrop.querySelector('#timePassageSlider');
    slider.listeners.get('input')({ target: { value: '3' } });
    assert.equal(f.clock.tickNatural(30), null, 'Sleep/Wait owns the clock while its modal is open');
    f.events.length = 0;
    await confirm.listeners.get('click')();
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H' || e[0] === 'D'), ['H11', 'H12', 'H13'], 'each passage hour runs its hourly effects once');
    close(f.calendar.time01, H(13));
    assert.equal(f.dispatched.length, 1);
    const detail = f.dispatched[0].detail;
    assert.equal(f.dispatched[0].type, 'hobunji-time-passage');
    assert.deepEqual([detail.kind, detail.hours, detail.requestedHours, detail.cancelled], ['sleep', 3, 3, false]);
    assert.deepEqual(plain(detail.from), { day: 2, time01: H(10) }, 'completion reports where it began');
    assert.equal(f.player.health, f.player.maxHealth, 'sleeping restores health');
    assert.equal(f.clock.isTimePassageActive(), false, 'the passage released the clock');
    assert.ok(f.clock.tickNatural(30) === null && f.calendar.time01 > H(13), 'natural time resumes');
  }

  { // Wait across dawn: the 06:00 hour is no longer skipped, and the day rolls over exactly once.
    const f = fixture({ time01: H(28), day: 11 }); // 04:00 is late in the raw day that began at 06:00
    const backdrop = f.openPassage('wait');
    backdrop.querySelector('#timePassageSlider').listeners.get('input')({ target: { value: '4' } });
    f.events.length = 0;
    await backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H' || e[0] === 'D'), ['H5', 'D12', 'H6', 'H7', 'H8'], 'four hours from 04:00: the 05, 06 (after the rollover) and 07 edges, landing on 08');
    assert.equal(f.calendar.day, 12);
    close(f.calendar.time01, H(8));
  }

  { // Cancelling stops at the last displayed hour; the lock is held until the iris finishes; the event reports actual time.
    const f = fixture({ time01: H(10), day: 1 });
    const backdrop = f.openPassage('wait');
    backdrop.querySelector('#timePassageSlider').listeners.get('input')({ target: { value: '8' } });
    let hoursSeen = 0;
    f.clock.registerClockHandlers({ onHour: () => { hoursSeen++; if (hoursSeen === 3) backdrop.querySelector('#timePassageCancel').listeners.get('click')({}); } });
    f.events.length = 0;
    await backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H'), ['H11', 'H12', 'H13'], 'stopped before the 4th hour');
    close(f.calendar.time01, H(13));
    const detail = f.dispatched.at(-1).detail;
    assert.deepEqual([detail.hours, detail.requestedHours, detail.cancelled], [3, 8, true], 'reports actual elapsed time, not the request');
    assert.equal(f.clock.isTimePassageActive(), false);
  }

  { // Cancelling before the first hour advances nothing and reports zero hours (the 0h case #2191 cares about).
    const f = fixture({ time01: H(10), day: 1 });
    const backdrop = f.openPassage('sleep');
    f.context.setTimeout = fn => { backdrop.querySelector('#timePassageCancel').listeners.get('click')({}); Promise.resolve().then(fn); return 1; }; // cancel during the first tick's hold
    f.events.length = 0;
    f.player.health = 10;
    await backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H' || e[0] === 'D'), []);
    assert.equal(f.calendar.time01, H(10));
    const detail = f.dispatched.at(-1).detail;
    assert.deepEqual([detail.hours, detail.cancelled], [0, true]);
    assert.equal(f.player.health, 10, 'a zero-hour sleep restores nothing');
  }

  { // Passage gates are awaited, in order, before each hour (the midnight Day Review).
    const f = fixture({ time01: H(22), day: 1 });
    const order = [];
    f.clock.registerClockGate({
      id: 'review',
      async beforePassageHour(ctx) {
        const crosses = !ctx.wrapsDay && ctx.fromHour < 24 && ctx.toHour >= 24;
        order.push(`gate:${ctx.kind}:${ctx.hourIndex}${crosses ? ':midnight' : ''}`);
        if (crosses) await new Promise(resolve => setImmediate(resolve)); // a review the player reads
      },
    });
    f.clock.registerClockHandlers({ onHour: info => order.push(`hour:${info.hour}`) });
    const backdrop = f.openPassage('sleep');
    backdrop.querySelector('#timePassageSlider').listeners.get('input')({ target: { value: '3' } });
    await backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
    await settle();
    assert.deepEqual(order, ['gate:sleep:1', 'hour:23', 'gate:sleep:2:midnight', 'hour:0', 'gate:sleep:3', 'hour:1']);
  }

  // ── Co-op: the vote decides ONE passage, and it runs through the same gates and pipeline ─────────────────────
  {
    const f = fixture({ coop: true, time01: H(22), day: 1 });
    const reg = f.window.ActorRegistry, tc = f.window.TimeConsensus;
    const other = { x: 10, y: 0, health: 100, maxHealth: 100 };
    reg.registerPlayer(f.player, { playerId: 'host', local: true });
    reg.registerPlayer(other, { playerId: 'guest' });
    assert.equal(tc.shouldGate(), true);
    const gateCalls = [];
    f.clock.registerClockGate({ id: 'review', async beforePassageHour(ctx) { gateCalls.push(ctx.kind); } });
    const backdrop = f.openPassage('sleep');
    backdrop.querySelector('#timePassageSlider').listeners.get('input')({ target: { value: '4' } });
    f.events.length = 0;
    await backdrop.querySelector('#timePassageConfirm').listeners.get('click')();
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H' || e[0] === 'D'), [], 'one player asleep: the world clock does not move on their say-so');
    assert.equal(f.calendar.time01, H(22));
    tc.requestRest(other, { kind: 'sleep', source: 'bed', minutes: 240, run() {} }); // the other player lies down too
    await settle();
    assert.deepEqual(f.events.filter(e => e[0] === 'H' || e[0] === 'D'), ['H23', 'H0', 'H1', 'H2'], 'the winning vote ran once, hour by hour');
    assert.deepEqual(gateCalls, ['sleep', 'sleep', 'sleep', 'sleep'], 'a queued co-op passage also goes through the midnight gate (it used to bypass it)');
    assert.equal(f.dispatched.length, 1, 'one completion event for the one passage');
  }

  console.log('test-world-clock: ok');
})().catch(error => { console.error(error); process.exit(1); });
