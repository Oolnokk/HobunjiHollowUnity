#!/usr/bin/env node
// Real executable time-boundary tests for the Tothal Shift blizzard.
const assert = require('node:assert/strict');
const B = require('../docs/js/tothal-blizzard.js');
const schedule = { nextTothalShiftDay: day => day < 29 ? 29 : 57 }; // Inject dates to isolate the existing storm curve.
const at = (day, hour) => B.stateFor(day, hour, schedule);
assert.equal(at(27, 23.99).storm, 0, 'no storm before day-28 midnight');
assert.equal(at(27, 0).phase, 'rising', 'day 28 begins at previous raw-day midnight');
assert(at(27, 0).storm > 0 && at(27, 0).storm < 0.2, 'onset is mild');
assert.equal(at(27, 0).snow, 0, 'onset begins with bare terrain');
assert(at(28, 12).storm > at(28, 6).storm, 'intensity rises through final day');
assert.equal(at(28, 0).storm, 1, 'peak at shift midnight');
assert.equal(at(28, 0).snow, 1, 'snow cover reaches full thickness at midnight');
assert(at(28, 3).storm < 1 && at(28, 3).storm > 0, 'falling action overnight');
assert.equal(at(29, 6).storm, 0, 'storm ends at 06:00 shift rollover');
assert.equal(at(29, 6).snow, 1, 'snow is still deep at storm end');
assert(at(29, 9).snow > 0 && at(29, 9).snow < 1, 'morning melt');
assert.equal(at(29, 12).snow, 0, 'snow clears at noon');
assert.equal(at(29, 12).active, false, 'event is fully over by noon');
assert.equal(at(55, 0).phase, 'rising', 'storm recurs next 28-day cycle');
assert.equal(at(56, 0).storm, 1, 'next cycle reaches its own midnight peak');
assert.equal(at(57, 6).storm, 0, 'next cycle clears after its shift');
assert.equal(at(1, 6).active, false, 'fresh new world has no phantom preceding storm');
console.log('Tothal blizzard arc passed.');

// Production clock reads stay live across discontinuous time changes, but
// ordinary days do not read the hour for each weather/AI consumer.
const fs = require('node:fs'), vm = require('node:vm');
let day = 12, hour = 6, hourReads = 0;
const calendar = { get day() { return day; } };
const win = { WeatherFX: { getProjection: () => ({calendar}) },
  CalendarSystem: { ...schedule, getHour: () => { hourReads++; return hour; } } };
vm.runInNewContext(fs.readFileSync('docs/js/tothal-blizzard.js','utf8'), {window:win});
const live = win.TothalBlizzard;
for (let i=0;i<1000;i++) assert.equal(live.stormIntensityFor('map_western_slope'),0);
assert.equal(hourReads,0);
day=27;hour=0;assert.equal(live.currentState().phase,'rising');
day=28;hour=0;assert.equal(live.currentState().storm,1);
assert(Object.isFrozen(live.currentState()));
day=29;hour=9;assert.equal(live.currentState().phase,'melting');
day=29;hour=12;assert.equal(live.currentState().active,false);
day=12;assert.equal(live.currentState().active,false);
day=56;hour=0;assert.equal(live.currentState().storm,1);
console.log('Tothal ordinary-day clock and discontinuous-time regression passed.');

// Settlements share the same visual curve without becoming wildlife zones.
for (const area of ['town', 'farm']) {
  day=28; hour=0;
  assert.equal(live.stormIntensityFor(area), 1);
  assert.equal(live.snowCoverageFor(area), 1);
  assert.equal(live.wilderness(area), false);
  assert.equal(live.ZONES.includes(area), false);
  assert.equal(live.isShelteringFor(area), false);
  assert.equal(live.debugSnapshot(area).effectiveStorm, 1);
  assert.equal(live.debugSnapshot(area).effectiveSnow, 1);
  assert.equal(live.debugSnapshot(area).visualWeather, true);
  day=29; hour=6;
  assert.equal(live.stormIntensityFor(area), 0);
  assert.equal(live.snowCoverageFor(area), 1);
  hour=9;
  assert(live.snowCoverageFor(area)>0 && live.snowCoverageFor(area)<1);
  hour=12;
  assert.equal(live.snowCoverageFor(area), 0);
}
day=28; hour=0;
assert.equal(live.isShelteringFor('map_western_slope'), true);
for (const area of ['map_i_farmhouse', 'map_i_house', 'map_opening_cloud_forest', null]) {
  assert.equal(live.stormIntensityFor(area), 0);
  assert.equal(live.snowCoverageFor(area), 0);
  assert.equal(live.isShelteringFor(area), false);
  assert.equal(live.debugSnapshot(area).visualWeather, false);
}
console.log('Settlement-only visual weather and wilderness shelter separation passed.');
