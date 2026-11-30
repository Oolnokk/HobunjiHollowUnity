'use strict';
// Shared harness for tests of CalendarSystem: runs the shipped docs/js/calendar-system.js (and, with { coop: true }, the real
// SimClock + ActorRegistry + TimeConsensus) in a vm with virtual timers, so a whole Sleep/Wait runs through its REAL modal in one
// test tick. Used by test-world-clock.js and test-passage-completion.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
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
  const furnitureDebug = { sitState: null }; // Set by a test to put the player in a seat (phase !== 'out').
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
    __hobunjiPlayerProfile: { characterId: 'char-1', worldId: null },
    __hobunjiFurnitureDebug: furnitureDebug,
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
  function openPassage(kind, context = null) {
    document.body = { appendChild() {} };
    assert.equal(clock.openTimePassage(kind, context), true);
    return made.find(el => el.querySelector('#timePassageConfirm')?.listeners.has('click'));
  }
  return { clock, calendar, deps, events, dispatched, window, player, panels, context, openPassage, furnitureDebug };
}

module.exports = { fixture, element, H };
