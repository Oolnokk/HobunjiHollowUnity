'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const game = read('docs/game.js');
function between(src, start, end) {
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a, 'production function anchors: ' + start);
  return src.slice(a, b);
}
const plain = x => JSON.parse(JSON.stringify(x));
const bounds = { minCol: -36, cols: 72, rows: 52 };
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const window = { GridTileAccessors: { getActiveMinCol: () => bounds.minCol } };
const mount = read('docs/js/mount-system.js');
const deps = { TILE: 55, PLAYER_RADIUS: 15, player: { x: -18 * 55, y: 10 * 55, angle: 0 },
  getActiveCols: () => bounds.cols, getActiveRows: () => bounds.rows, rnd: () => .5, clamp,
  creatureTileWalkable: (c, r) => c >= -36 && c < 0 && r >= 0 && r < 26 };
const mountContext = { window, deps, MOUNT_SPAWN_DIST_TILES: 10 };
vm.runInNewContext(between(mount, '  function pickMountSpawnPoint()', '  function beginSummonMount()') +
  '\nthis.spawnPoint = pickMountSpawnPoint;', mountContext);
const point = mountContext.spawnPoint();
assert.ok(point.x < 0 && point.x !== deps.player.x, 'summon chooses a real western tile rather than the old positive boundary or player fallback');
const motionBlock = between(mount, '      const minX = (window.GridTileAccessors', '\n    }\n\n    ridingDebug.coasting');
const rider = { x: -18 * 55, y: 10 * 55 };
// Each production movement sample gets a fresh lexical scope, as it does in the live tick.
const runRideStep = new vm.Script('{\n' + motionBlock + '\n}', { filename: 'mounted-movement-fixture.js' });
let occupancyCalls = 0, collisionNotes = 0; // Verify the normal fast path and swept collision reporting.
window.GroundObstacleAvoidance = { noteMountCollision: () => { collisionNotes++; } };
let blockingX = null; // A thin obstruction with a clear endpoint for sweep fixtures.
const rideContext = vm.createContext({ window, deps: { ...deps, canPlayerOccupy: x => {
  occupancyCalls++;
  return blockingX === null || Math.abs(x - blockingX) > 6;
} }, m: rider, relativeReins: true, windy: false, forwardNudgeRad: 0, dt: 1/60, mountCurrentSpeedPxS: 100 });
function rideStep(dx, dy = 0, assistedGroundTravel = false) {
  // The fixture starts after the live tick's travel/direction calculation.
  Object.assign(rideContext, { dx, dy, travel: Math.hypot(dx, dy), assistedGroundTravel,
    desiredX: rider.x + dx, desiredY: rider.y + dy });
  occupancyCalls = 0;
  runRideStep.runInContext(rideContext);
}
rideStep(-20);
assert.equal(rider.x, -18 * 55 - 20, 'riding west cannot snap to col zero');
assert.equal(occupancyCalls, 1, 'ordinary short unassisted travel retains a single occupancy sample');
rideStep(-100 * 55 - rider.x);
assert.equal(rider.x, -36 * 55 + 15, 'mounted movement still clamps to the real outer boundary');
rider.x = -18 * 55;
blockingX = rider.x + 20;
rideStep(40);
assert.equal(rider.x, -18 * 55, 'long unassisted step cannot cross an intervening obstruction');
assert(occupancyCalls > 1 && collisionNotes === 1, 'long step sweeps and reports native collision');
blockingX = rider.x + 10;
rideStep(20, 0, true);
assert.equal(rider.x, -18 * 55, 'short assisted step also sweeps the detour');
assert(occupancyCalls >= 1 && collisionNotes === 2, 'detour collision is reported');
blockingX = null;
rideStep(40);
assert.equal(rider.x, -18 * 55 + 40, 'clear swept travel still advances by the full requested distance');
// Entering the farm while mounted must read the actual western tile for the mount and shadow.
const mountedGrid = [];
mountedGrid[10] = [];
mountedGrid[10][-18] = { surfaceY: 3 };
mountedGrid[10][0] = { surfaceY: 0 };
const moved = [];
const scene = { add() {}, remove() {} };
const returningMount = { avatarRef: { group: { position: { set: (...xyz) => moved.push(xyz) } } }, groundLift: 0.5, _mountHop: { manual: true }, _mountVaultPitch: .4 };
const relocation = { window, mountRockScanS: 0, mountFootstepDebug: {}, deps: { ...deps, scene,
  getCurrentArea: () => 'farm', getActiveScene: () => scene, getActiveGrid: () => mountedGrid,
  tileSurfaceYInArea: tile => tile.surfaceY } };
vm.runInNewContext(between(mount, '  function clearCliffWall(', '  function wallWorldIntent(') +
  between(mount, '  function removeMountVaultTilt(', '  function applyMountVaultTilt(') +
  between(mount, '  function relocateMountForAreaChange(', '  // Player mounts use the very same') +
  '\nthis.relocateMount = relocateMountForAreaChange;', relocation);
relocation.relocateMount(returningMount);
assert.deepEqual(moved[0], [-18, 3.5, 10], 'mount reseats at the western landing tile height');
assert.equal(deps.player.physicalFeetY, 3, 'a vault crossing maps inherits the western tile physical height');
assert.equal(returningMount._mountHop, null, 'relocation discards the previous map flight');
assert.equal(returningMount._mountVaultPitch, 0, 'relocation resets the previous map vault pose');

const cliff = read('docs/js/creature-cliff-climb.js');
const g = [[]]; g[0][-1] = { elevTier: 0 }; g[0][-2] = { incline: true }; g[0][-3] = { elevTier: 1 };
const cliffContext = { window, deps: { ...deps, isSolid: () => false }, isBoundary: () => false, MAX_WALL_TILES: 6 };
vm.runInNewContext(between(cliff, '  function scanWall(', '  function findClimbToward(') + '\nthis.scan = scanWall;', cliffContext);
assert.equal(cliffContext.scan(g, -1, 0, { x: -1, y: 0 }).landCol, -3);
delete g[0][-3];
assert.equal(cliffContext.scan(g, -1, 0, { x: -1, y: 0 }), null);
const panel = read('docs/js/farm-panel-core.js');
window.FarmExpansion = { bounds };
const panelContext = { window, deps: { COLS: 36, ROWS: 26 }, HOUSE_LAYOUT_MARGIN: 2,
  _layoutAdapter: { kind: 'barn', getViewPieces: () => [{ col: -20, row: 40, w: 4, h: 3 }] } };
vm.runInNewContext(between(panel, '  function _houseLayoutViewBounds()', '  // Locked-camera') + '\nthis.view = _houseLayoutViewBounds;', panelContext);
assert.deepEqual(plain(panelContext.view()), { col: -22, row: 38, w: 8, h: 7 }, 'relocated barn room editor frames its actual location');

const calendar = { day: 5, time01: 4.5/24, weather: 'clear' };
let completedAt = null, saves = 0;
const w = { __hobunjiGameStarted: true, addEventListener() {}, __farmLog() {},
  WaterSystem: { advanceFarmClock(hour) { assert(Number.isFinite(hour)); }, resetFarmClock(hour) { assert(Number.isFinite(hour)); } },
  WeatherFX: { updateRainState() {}, checkForMajorStorm() {} }, FarmAnimals: { tickBreedingProgress() {} } };
const ctx = { window: w, console, document: { body: null, documentElement: { dataset: {} }, getElementById: () => null,
  addEventListener() {}, querySelector: () => null }, THREE: { Color: class { setHSL() { return this; } } },
  clearTimeout() {}, setInterval: () => 1, clearInterval() {}, performance: { now: () => 0 },
  MORNING_HOUR: 6, worldObjectMorningTick() {}, _saveWorldCalendar() {}, _saveWorldCalendarHourly() {}, checkTothalShift() {}, onNewDay() {} };
for (const f of ['calendar-system', 'farm-expansion']) vm.runInNewContext(read('docs/js/' + f + '.js'), ctx);
const clock = w.CalendarSystem, farm = w.FarmExpansion;
clock.init({ calendar, MORNING_HOUR: 6, NIGHT_HOUR: 22 });
farm.init({ isOwner: () => true, inventory: { gold: 30000 }, now: clock.getAbsoluteGameHour,
  canStand: () => true, save: () => { saves++; return true; }, onComplete: () => { completedAt = clock.getAbsoluteGameHour(); } });
ctx.farmExpansion = farm;
vm.runInNewContext(between(game, '      function updateCalendar(dt)', '      // Once per day rollover.') +
  between(game, '      window.CalendarSystem?.registerClockHandlers?.({ onHour: onClockHour, onDay: onNewDay });', '      // Harlyao relic weapons') +
  '\nthis.frameClock = updateCalendar;', ctx);
const start = clock.getAbsoluteGameHour();
assert.equal(farm.buy('nw').ok, true);
clock.advanceClock({ hours: 71.75, source: 'sleep' });
assert.equal(farm.active, true);
assert.equal(completedAt, null);
clock.advanceClock({ minutes: 15, source: 'blackout' });
assert.equal(farm.active, false, 'fractional deadline completes inside the explicit clock advance, without a rendered frame');
assert.ok(Math.abs(completedAt - start - 72) < 1e-6);
assert.equal(saves, 2, 'purchase and completion saved once each');
assert.equal(farm.buy('s').ok, true);
const pendingStart = clock.getAbsoluteGameHour();
clock.restoreClock({ day: calendar.day + 4, time01: calendar.time01, source: 'load' });
assert.equal(farm.active, true, 'restore must not execute time-passage effects');
clock.restoreClock({ day: calendar.day - 4, time01: calendar.time01, source: 'load' });
clock.advanceClock({ hours: 73, source: 'dev' });
assert.equal(farm.active, false);
assert.ok(completedAt >= pendingStart + 72 && completedAt <= pendingStart + 73, 'hour handler completes during a longer skip');
console.log('Expanded farm: signed mount movement, cliff scan, barn editor and authoritative clock integration passed.');
