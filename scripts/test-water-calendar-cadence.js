'use strict';

const assert = require('node:assert/strict'); // Water must stay in step with actual calendar progression.
const fs = require('node:fs'); // Read the shipped calendar, simulation and call site together.
const vm = require('node:vm'); // Execute both full modules with presentation-only DOM stubs.
const calendarSource = fs.readFileSync('docs/js/calendar-system.js', 'utf8'); // Natural clock owner under test.
const waterSource = fs.readFileSync('docs/js/water-system.js', 'utf8'); // Existing simulation accumulator under test.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Ensures gameplay passes the same rate the test exercises.
const waterRateExpression = gameSource.match(/gameHoursPerSecond:\s*([^,\n]+)/)?.[1]; // Evaluate the real expression rather than copying its clock constants.

function element() {
  const children = new Map(), classes = new Set(), listeners = new Map(); // Enough DOM state to open/close the actual Sleep/Wait menu.
  return { style: {}, dataset: {}, appendChild() {}, setAttribute() {}, focus() {},
    classList: { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)), contains: name => classes.has(name) },
    querySelector: selector => { if (!children.has(selector)) children.set(selector, element()); return children.get(selector); },
    addEventListener: (name, listener) => listeners.set(name, listener), listeners };
}

function fixture() {
  const calendar = { day: 1, time01: 0, weather: 'clear' }; // Live clock object; the world clock (tickNatural) is its only writer.
  const panels = new Map(), roots = []; // Capture the real dev speed control and time-passage cancel button.
  const document = { body: null, head: { appendChild() {} }, documentElement: { dataset: {} },
    getElementById: () => null, addEventListener() {}, createElement: () => element() }; // Init can run before any calendar UI exists.
  const window = { __hobunjiGameStarted: true, addEventListener() {}, __farmLog() {},
    DevCompanion: { registerPanel: panel => panels.set(panel.id, panel) } }; // Uses the same public speed control as the mobile companion.
  class Color { setHSL() { return this; } } // Season colors do not affect clock behavior.
  const context = vm.createContext({ window, document, THREE: { Color }, console,
    MORNING_HOUR: 6, NIGHT_HOUR: 22,
    setInterval: () => 1, clearInterval() {}, requestAnimationFrame: callback => callback() }); // Menu timers are presentation-only in this fixture.
  vm.runInContext(calendarSource, context);
  const clock = window.CalendarSystem; // Public owner exposes the same rate before/after its init.
  clock.init({ calendar, MORNING_HOUR: 6, NIGHT_HOUR: 22 });
  vm.runInContext(waterSource, context);
  const water = window.WaterSystem; // Keep the real cadence; count only the expensive simulation callbacks.
  let ticks = 0; // Number of actual farm/town simulation steps.
  water.init({ getTownZone: () => null, getTownGrid: () => [] });
  water.recomputeWater = () => ticks++;
  function advance(seconds, area = 'farm') {
    const frames = Math.round(seconds * 60); // The same per-frame tick the game loop makes.
    for (let frame = 0; frame < frames; frame++) {
      clock.tickNatural(1 / 60);
      water.tickSimulation(1 / 60, area, { gameHoursPerSecond: vm.runInContext(waterRateExpression, context) });
    }
  }
  return { clock, calendar, advance, ticks: () => ticks, context, window, water,
    setSpeed: speed => panels.get('time-weather').onAction('speed', { speed }),
    openSleep(bed) { document.body = { appendChild: root => roots.push(root) }; return clock.openTimePassage('sleep', {bed}); },
    openWait() {
      document.body = { appendChild: root => roots.push(root) };
      assert.equal(clock.openTimePassage('wait'), true);
    },
    closeWait: () => roots.find(root => root.className === 'time-passage-backdrop').querySelector('#timePassageCancel').listeners.get('click')(),
  };
}

for (const speed of [0.25, 1, 2, 60]) {
  const game = fixture(); // Independent accumulators avoid carrying fractional ticks between clock-speed cases.
  assert.equal(game.setSpeed(speed).ok, true);
  game.advance(60 / speed + 1 / 60);
  assert(Math.abs(game.calendar.time01 * 24 - 1) < 0.03, 'one represented hour (1/24 of the 24-hour day) elapsed through the world clock');
  assert.equal(game.ticks(), 8, `water ticks eight times per actual game hour at ${speed}× clock speed`);
}

const paused = fixture(); // Pausing the dev clock freezes calendar-driven water work too.
paused.setSpeed(0); paused.advance(60);
assert.equal(paused.calendar.time01, 0);
assert.equal(paused.ticks(), 0);

const modal = fixture(); // Selecting Sleep/Wait must not drain or irrigate against a frozen clock.
modal.openWait(); modal.advance(20);
assert.equal(modal.calendar.time01, 0);
assert.equal(modal.ticks(), 0);
modal.closeWait(); modal.advance(60 + 1 / 60, 'town');
assert.equal(modal.ticks(), 8, 'closing the menu resumes the same clock-owned cadence in town');

const away = fixture(); // Time spent outside farm/town must not accumulate water catch-up work.
away.advance(120, 'wilderness');
assert.equal(away.ticks(), 0);
away.advance(1);
assert.equal(away.ticks(), 0);

// Real authoritative clock cursor advances the farm equally offscreen and on the farm.
{
  const window = {};
  const context = vm.createContext({window,console});
  vm.runInContext(waterSource,context);
  const water=window.WaterSystem; let count=0;
  water.init({getGrid:()=>[[{}]],getTownZone:()=>null,getTownGrid:()=>[]});
  water.recomputeWater=()=>count++;
  water.resetFarmClock(30.25);
  water.tickSimulation(0,'wilderness',{absoluteHour:30.5});
  assert.equal(count,2);
  water.advanceFarmClock(31);
  assert.equal(count,6);
  water.tickSimulation(0,'farm',{absoluteHour:31});
  assert.equal(count,6,'returning does not replay elapsed ticks');
  water.advanceFarmClock(33);
  assert.equal(count,22,'skipping two hours advances sixteen real water steps');
  water.resetFarmClock(10);
  water.advanceFarmClock(10.125);
  assert.equal(count,23,'world reset does not bank old elapsed time');
}

console.log('water/calendar cadence: eight ticks per game hour across speed changes; paused clocks, Sleep/Wait locks and off-map gating passed');

// The farm and town still share a cursor, but an absent town advances cheap representatives.
{
  const window={};const context=vm.createContext({window,console});
  vm.runInContext(waterSource,context);
  const water=window.WaterSystem,farm=[[{type:'grass',water:0}]],town=[[{type:'grass',water:0}]];let farmTicks=0,townTicks=0;
  let area='mine';
  water.init({getGrid:()=>farm,getTownGrid:()=>town,getTownZone:()=>({rows:1,cols:1}),getCurrentArea:()=>area,
    calendar:{isRaining:false},MAX_WATER:3,RAIN_RATE:.018,TileType:{GRASS:'grass',RIVER:'river',STREAM:'stream',TRENCH:'trench',PADDY:'paddy'},
    isSolid:()=>false,clamp:(v,a,b)=>Math.max(a,Math.min(v,b)),getTownSouthLevel:()=>[0]});
  water.recomputeWater=(decay,grid)=>{if(grid===town)townTicks++;else farmTicks++;};
  water.resetFarmClock(30);
  water.tickSimulation(0,'mine',{absoluteHour:31});
  assert.equal(farmTicks,8);assert.equal(townTicks,0,'no full town-grid solver while absent');
  assert.equal(water.farmClockDebug().townCoarseSteps,8);
  area='town';
  water.tickSimulation(1,'town',{absoluteHour:31,gameHoursPerSecond:.125});
  assert.equal(townTicks,0,'arrival materializes but does not replay elapsed ticks');
  assert.equal(water.farmClockDebug().townMaterializations,1);
  water.advanceFarmClock(33);
  assert.equal(farmTicks,24);assert.equal(townTicks,16);
  assert.equal(water.farmClockDebug().townSteps,16);
  assert.equal(water.farmClockDebug().townCoarseSteps,8);
}

// Integrate the actual game.js clock listener instead of manually invoking resetFarmClock.
{
  const {clock,context,water}=fixture();
  water.init({getGrid:()=>[[{}]],getTownGrid:()=>[]});
  let solves=0;water.recomputeWater=()=>solves++;
  context.farmExpansion={active:false};
  const start=gameSource.indexOf('      window.CalendarSystem?.onClockAdvance?.(record => {');
  const end=gameSource.indexOf('\n      });',start);
  assert(start>=0&&end>start);
  vm.runInContext(gameSource.slice(start,end+9),context);
  water.resetFarmClock(clock.getAbsoluteGameHour());
  clock.restoreClock({day:20,time01:.5,source:'debug-jump'});
  water.advanceFarmClock(clock.getAbsoluteGameHour());
  assert.equal(solves,0,'forward restore may not simulate the skipped weeks');
  clock.advanceClock({minutes:15,source:'test'});
  assert.equal(solves,2,'a true fractional skip advances water immediately, without needing a rendered frame');
  clock.restoreClock({day:1,time01:0,source:'debug-jump'});
  water.advanceFarmClock(clock.getAbsoluteGameHour());
  assert.equal(solves,2,'backward restore also does no work');
}

// The actual shared calendar entry point is also used by the intercepted keyboard/controller Sleep action.
const sleepingVisitor=fixture();
sleepingVisitor.window.FarmAccess={ownsHome: id=>id==='home:local'};
assert.equal(sleepingVisitor.openSleep({areaId:'interior',homeId:'home:other',id:'foreign-bed'}),false);
assert.equal(sleepingVisitor.openSleep({areaId:'interior',id:'owner-bed'}),false);
assert.equal(sleepingVisitor.openSleep({areaId:'interior',homeId:'home:local',id:'own-bed'}),true);
sleepingVisitor.closeWait();
assert.equal(sleepingVisitor.openSleep({areaId:'map_i_inn',id:'inn-bed'}),true,'public bed sleep unaffected');
sleepingVisitor.closeWait();
