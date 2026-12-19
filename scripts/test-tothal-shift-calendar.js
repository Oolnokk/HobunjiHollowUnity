#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Blizzard = require('../docs/js/tothal-blizzard.js');
const { fixture } = require('./lib/calendar-system-fixture.js');
const calendarSource = fs.readFileSync('docs/js/calendar-system.js', 'utf8');
const festivalSource = fs.readFileSync('docs/js/festival-calendar.js', 'utf8');
function calendarFor(interval = 24) {
  const window = { __farmLog() {}, SCRATCHBONES_CONFIG: { game: { tothalShiftIntervalDays: interval } } };
  const context = vm.createContext({ window, THREE: { Color: class { setHSL() { return this; } } }, console });
  vm.runInContext(calendarSource, context);
  vm.runInContext(festivalSource, context);
  return window;
}
for (const interval of [12, 24, 36, 42, 48, 28, 25, 0]) {
  const w = calendarFor(interval), clock = w.CalendarSystem, plan = clock.getTothalSchedule();
  let day = clock.nextTothalShiftDay(1);
  const weekdays = new Set();
  for (let i = 0; i < 336; i++) {
    assert.equal(clock.isTothalShiftDay(day), true);
    assert.equal(w.FestivalCalendar.forRawDay(day), null, 'shift never falls on a festival');
    assert.equal(w.FestivalCalendar.forRawDay(day - 1), null, 'storm lead-up never falls on a festival');
    assert.equal(clock.tothalCycle(day), clock.tothalCycle(day - 1) + 1);
    assert.equal(clock.nextTothalShiftDay(day) - day, plan.intervalDays);
    assert.equal(Blizzard.stateFor(day - 2, 0, clock).phase, 'rising');
    assert.equal(Blizzard.stateFor(day - 1, 0, clock).storm, 1);
    assert.equal(Blizzard.stateFor(day, 6, clock).snow, 1);
    assert.equal(Blizzard.stateFor(day, 12, clock).active, false);
    weekdays.add(clock.weekdayNameForDay(day));
    day = clock.nextTothalShiftDay(day);
  }
  assert.equal(plan.fallback, [28, 25, 0].includes(interval));
  if (interval === 24) assert.equal(weekdays.size, 7, 'shift dates rotate through every weekday');
}
const CS = calendarFor().CalendarSystem;
assert.equal(CS.tothalCycle(23, 0.75 - 1 / 1440), 1, 'old seed at 23:59');
assert.equal(CS.tothalCycle(23, 0.75), 2, 'new seed at midnight');
assert.equal(CS.tothalCycle(23, 0.99), 2, 'new seed before dawn');
assert.equal(CS.tothalCycle(24, 0), 2, 'dawn does not increment again');
assert.equal(CS.isTothalShiftNight(23, 0.75 - 1 / 1440), false);
assert.equal(CS.isTothalShiftNight(23, 0.75), true);
assert.equal(CS.isTothalShiftNight(24, 0.75), false);
const midnight = fixture({ day: 23, time01: 0.75 - 1 / 1440 });
vm.runInContext(festivalSource, midnight.context);
const observed = []; // Record the real clock edge and the live Tothal seed at that edge.
midnight.clock.registerClockHandlers({ onHour: info => observed.push([info.hour, midnight.clock.tothalCycle()]) });
assert.equal(midnight.clock.nextTothalShiftDay(), 24);
assert.equal(midnight.clock.tothalCycle(), 1);
midnight.clock.advanceClock({ minutes: 1, source: 'test' });
assert.equal(midnight.calendar.day, 23);
assert.equal(midnight.clock.tothalCycle(), 2);
assert.equal(midnight.clock.nextTothalShiftDay(), 48);
assert.deepEqual(observed, [[0, 2]]);
midnight.clock.advanceClock({ hours: 6, source: 'test' });
assert.equal(midnight.calendar.day, 24);
assert.equal(midnight.clock.tothalCycle(), 2);
assert.deepEqual(observed.at(-1), [6, 2]);
const savedAtMidnight = fixture({ day: 23, time01: 0.75 });
vm.runInContext(festivalSource, savedAtMidnight.context);
const migratedAtMidnight = savedAtMidnight.clock.restoreTothalSchedule(null, 7);
assert.equal(savedAtMidnight.clock.tothalCycle(), 7, 'legacy save migration preserves seed');
savedAtMidnight.clock.restoreTothalSchedule(migratedAtMidnight, 7);
assert.equal(savedAtMidnight.clock.tothalCycle(), 7, 'reload at midnight keeps migrated seed');
const migrated = CS.restoreTothalSchedule(null, 7, 65);
assert.equal(CS.tothalCycle(65), 7);
assert.equal(CS.tothalCycle(72), 8);
CS.restoreTothalSchedule(migrated, 7, 72);
assert.equal(CS.tothalCycle(72), 8, 'reload does not suppress a missed shift');
CS.restoreTothalSchedule(null, null, 1);
assert.equal(CS.tothalCycle(1), 1, 'new worlds do not inherit another world offset');

// Render the production calendar through the shared clock fixture.
const live = fixture({ day: 24 });
vm.runInContext(festivalSource, live.context);
function node() {
  return { style: {}, children: [], appendChild(child) { this.children.push(child); }, setAttribute(key, value) { this[key] = value; } };
}
live.context.document.createElement = node;
Object.assign(live.deps, { calToday: node(), calWeeks: node(), calMonthTitle: node() });
live.clock.renderCalendarPanel();
const cells = live.deps.calWeeks.children.flatMap(row => row.children[1].children);
assert.equal(cells.length, 28);
const marked = cells.filter(cell => cell.children.some(marker => marker.textContent === '🌪 Tothal Shift'));
assert.equal(marked.length, 1);
assert.equal(marked[0], cells[23], 'calendar marks the exact raw shift date');
assert.match(marked[0]['aria-label'], /Tothal Shift at midnight/);
assert.match(marked[0].title, /midnight \(00:00\)/);
// Exercise the real dispatcher with controllable async generation and a large clock skip.
async function testDispatcher() {
  const game = fs.readFileSync('docs/game.js', 'utf8');
  const start = game.indexOf('      function checkTothalShift(force = false) {');
  const end = game.indexOf('      window.forceTothalShift =', start);
  assert(start >= 0 && end > start);
  // Run the real game hour handler through the authoritative clock, rather than
  // just checking source text; unrelated hourly services are inert adapters.
  const hourStart = game.indexOf('      function onClockHour(info) {');
  const hourEnd = game.indexOf('      function onNewDay()', hourStart);
  assert(hourStart >= 0 && hourEnd > hourStart);
  const edge = fixture({ day: 22, time01: 0.75 - 1 / 1440 });
  vm.runInContext(festivalSource, edge.context);
  const shifts = []; // Captures exactly when game.js requests regeneration.
  const waterHours = []; // Irrigation runs through the same authoritative hour dispatch.
  Object.assign(edge.window, {
    WaterSystem: { advanceFarmClock(hour) { waterHours.push(hour); } },
    WeatherFX: { updateRainState() {}, checkForMajorStorm() {} },
    FarmAnimals: { tickBreedingProgress() {} },
  });
  const makeHour = new Function('window', 'checkTothalShift', 'farmExpansion', 'MORNING_HOUR', 'worldObjectMorningTick', '_saveWorldCalendarHourly',
    game.slice(hourStart, hourEnd) + '\nreturn onClockHour;');
  edge.clock.registerClockHandlers({ onHour: makeHour(edge.window,
    () => shifts.push([edge.calendar.day, edge.clock.getHour(), edge.clock.tothalCycle()]),
    { active: false }, 6, () => {}, () => {}) });
  edge.clock.advanceClock({ minutes: 1, source: 'test' });
  assert.deepEqual(shifts, [], 'non-shift midnight does not read or rebuild wilderness');
  edge.clock.advanceClock({ hours: 24, source: 'test' });
  assert.deepEqual(shifts, [[23, 0, 2]], 'real game hour handler fires on the scheduled midnight only');
  edge.clock.advanceClock({ hours: 6, source: 'test' });
  assert.equal(shifts.length, 1, 'morning hour handler does not repeat the shift');
  assert.equal(waterHours.length, 31, 'midnight, the following 24 hours and six morning hours each reach the water clock');
  assert(waterHours.every((hour, index) => !index || hour > waterHours[index - 1]), 'hour dispatch advances irrigation monotonically');
  // Exercise actual persistence functions against dirty/old and current scenes.
  const deltaStart = game.indexOf('      function recordWildernessChunkTileDelta(');
  const deltaEnd = game.indexOf('      function restoreWildernessChunkState(', deltaStart);
  assert(deltaStart >= 0 && deltaEnd > deltaStart);
  const makeDeltas = new Function('window', 'currentTothalYear', 'wildernessChunkTileSize', 'invalidateHerdTerrain',
    'let _tothalShiftInFlight = false, _wildernessChunkTileStateYear = 1;\n' +
    'const _dirtyZoneScenes = new Set(), _wildernessChunkTileDeltas = new Map(), _zoneScenes = new Map([["zone", {grid: [[{type:"grass"}]]}]]);\n' +
    game.slice(deltaStart, deltaEnd) +
    '\nreturn {recordWildernessChunkTileDelta, serializeWildernessChunkState, dirty: _dirtyZoneScenes, flight: v => { _tothalShiftInFlight = v; }, generation: v => { _wildernessChunkTileStateYear = v; _wildernessChunkTileDeltas.clear(); }};');
  let cycle = 1; // Simulated live seed for the real tile persistence helpers.
  const invalidated = [];
  const deltas = makeDeltas({}, () => cycle, () => 16, area => invalidated.push(area));
  assert.equal(deltas.recordWildernessChunkTileDelta('zone', 0, 0), true);
  assert.equal(Object.keys(deltas.serializeWildernessChunkState().zones).length, 1);
  assert.deepEqual(invalidated,['zone'],'an accepted terrain delta invalidates the coarse navigation grid');
  cycle = 2;
  assert.equal(deltas.recordWildernessChunkTileDelta('zone', 0, 0), false);
  assert.deepEqual(deltas.serializeWildernessChunkState().zones, {});
  deltas.generation(2);
  deltas.flight(true);
  assert.equal(deltas.recordWildernessChunkTileDelta('zone', 0, 0), false);
  deltas.flight(false);
  deltas.dirty.add('zone');
  assert.equal(deltas.recordWildernessChunkTileDelta('zone', 0, 0), false);
  deltas.dirty.delete('zone');
  assert.equal(deltas.recordWildernessChunkTileDelta('zone', 0, 0), true);
  const calendar = { day: 23, time01: 0.75 - 1 / 1440 };
  const calls = [], releases = [];
  let savedCycle = 1;
  const world = { CalendarSystem: CS };
  const make = new Function('window', 'calendar', 'currentTothalYear', '_loadTothalYear',
    'performTothalShift', 'location', 'WildernessMapGenerator', 'refreshForcedTothalActiveZone', 'debugLog',
    'let _tothalShiftPromise = null, _tothalShiftedThisSession = true, currentArea = "town";\n' +
    game.slice(start, end) + '\nreturn { checkTothalShift, pending: () => _tothalShiftPromise };');
  const dispatcher = make(world, calendar, () => CS.tothalCycle(calendar.day, calendar.time01), () => savedCycle,
    async (year, options) => {
      calls.push({ year, ...options });
      await new Promise(resolve => releases.push(resolve));
      savedCycle = year;
    }, { search: '' }, { zoneMapIds: () => [] }, async () => {}, () => {});
  await dispatcher.checkTothalShift();
  assert.equal(calls.length, 0, 'no regeneration before midnight');
  calendar.time01 = 0.75;
  const first = dispatcher.checkTothalShift();
  const pending = dispatcher.pending();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].year, 2);
  assert.equal(calls[0].silent, false);
  // Crossing an entire cycle while the first generation is still in flight
  // must not replace the promise that wilderness entry is waiting on.
  calendar.day = 49;
  calendar.time01 = 0;
  assert.equal(dispatcher.checkTothalShift(), pending);
  assert.equal(dispatcher.pending(), pending);
  releases.shift()();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].year, 3);
  assert.equal(calls[1].silent, true, 'missed shift catch-up is not a new calendar event');
  assert.equal(dispatcher.pending(), pending);
  releases.shift()();
  await first;
  assert.equal(savedCycle, 3);
  assert.equal(dispatcher.pending(), null);
  await dispatcher.checkTothalShift();
  assert.equal(calls.length, 2, 'same-cycle checks must not rebuild');
  const forced = dispatcher.checkTothalShift(true);
  assert.equal(calls[2].forceRegenerate, true);
  releases.shift()();
  await forced;
}
testDispatcher().then(() => console.log('Festival-safe cadence, weekday rotation, blizzard synchronization, calendar markers, save migration and async dispatch passed.')).catch(error => { console.error(error); process.exitCode = 1; });
