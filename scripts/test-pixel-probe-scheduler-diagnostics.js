#!/usr/bin/env node
'use strict';

// Execute the complete module and its formatter/render-scope behavior.
// Keep the structural wiring guards until the full tap handler is covered
// by an end-to-end renderer fixture.
const assert = require('node:assert/strict');
const { buildPixelProbe, source } = require('./lib/pixel-probe-fixture');

assert(source.includes('const schedulerLines = _pixelProbeSchedulerLines();'), 'the probe report must request scheduler diagnostics');
assert(source.includes('if (schedulerLines) lines.push(...schedulerLines);'), 'scheduler diagnostics must reach the copyable report');
assert(source.includes('const animalSleepLines = _pixelProbeAnimalSleepLines();'), 'the probe report must request animal-sleep diagnostics');
assert(source.includes('if (animalSleepLines) lines.push(...animalSleepLines);'), 'animal-sleep diagnostics must reach the copyable report');
assert(source.includes('window.BandageSystem?.debugSnapshot?.()'), 'Pixel Probe must include live bandage runtime diagnostics');
assert(source.includes('Bandage: ${bandageDebug.active'), 'Pixel Probe must emit a copyable Bandage status line');
assert(source.includes('window.ContextualPotionSelector?.diagnostics?.()'), 'Pixel Probe must expose Potion Select tap classification');
assert(source.includes('Potion Select bandage tap:'), 'Pixel Probe must report the most recent tap-to-bandage routing result');
assert(!source.includes('WebGLRenderer.prototype.render ='), 'Pixel Probe must not recreate a global renderer monkey-patch');

function run(getDebugResult) {
  const { hooks } = buildPixelProbe({ window: {
    RuntimeFrameScheduler: getDebugResult === undefined ? undefined : { getDebug: () => getDebugResult },
  } });
  return hooks.schedulerLines();
}

function runSleep(getDebugResult) {
  const { hooks } = buildPixelProbe({ window: {
    AnimalSleepPresentation: getDebugResult === undefined ? undefined : { getDebug: () => getDebugResult },
  } });
  return hooks.animalSleepLines();
}

// --- Scheduler unavailable (e.g. an editor tool page) -> no section -------
assert.equal(run(undefined), null, 'returns null when RuntimeFrameScheduler is not present, so the report simply omits this section');

// --- Healthy scheduler: summary line only, no error line ------------------
{
  const lines = run({
    registered: 12, enabled: 9, scheduled: true, hasFrameDriver: true,
    frameDriverErrorCount: 0, frameDriverLastError: null,
    entries: [
      { id: 'a', owner: 'A', errorCount: 0, lastError: null },
      { id: 'b', owner: 'B', errorCount: 0, lastError: null },
    ],
  });
  assert.equal(lines.length, 1, 'a healthy scheduler reports exactly one summary line, no error line');
  assert.equal(lines[0], 'Frame scheduler: registered=12 enabled=9 scheduled=1 frameDriver=attached');
}

// --- Missing frame driver + a failing subscriber -> both surfaced ---------
{
  const lines = run({
    registered: 5, enabled: 4, scheduled: true, hasFrameDriver: false,
    frameDriverErrorCount: 0, frameDriverLastError: null,
    entries: [
      { id: 'broken-thing', owner: 'BrokenOwner', errorCount: 3, lastError: 'TypeError: x is not a function\n    at foo.js:12' },
      { id: 'fine-thing', owner: 'FineOwner', errorCount: 0, lastError: null },
    ],
  });
  assert.equal(lines.length, 2, 'a missing frame driver plus a failing subscriber add exactly one summary line and one error line');
  assert(lines[0].includes('frameDriver=MISSING'), 'a missing frame driver must be flagged, not silently omitted');
  assert.equal(lines[1], '>>> Frame scheduler subscriber errors: broken-thing(BrokenOwner) x3: TypeError: x is not a function', 'the error line names the failing subscriber, its owner, error count, and first line of its last error - and only that healthy subscriber is excluded');
}

// --- Frame driver itself erroring is surfaced in the summary line ---------
{
  const lines = run({
    registered: 1, enabled: 1, scheduled: true, hasFrameDriver: true,
    frameDriverErrorCount: 2, frameDriverLastError: 'ReferenceError: y is not defined',
    entries: [],
  });
  assert(lines[0].includes('driverErrors=2 lastDriverError=ReferenceError: y is not defined'), 'a failing frame driver (gameLoop) must be visible in the summary line');
}

// --- Profiler-enabled scheduler shows phase totals and heaviest subscribers -
{
  const lines = run({
    registered: 5, enabled: 5, scheduled: true, hasFrameDriver: true,
    frameDriverErrorCount: 0, frameDriverLastError: null,
    profilingEnabled: true,
    entries: [
      { id: 'input-a', owner: 'InputA', phase: 'input', enabled: true, errorCount: 0, averageDurationMs: 0.2, lastDurationMs: 0.3 },
      { id: 'pre-a', owner: 'PreA', phase: 'pre-game', enabled: true, errorCount: 0, averageDurationMs: 0.4, lastDurationMs: 0.5 },
      { id: 'render-a', owner: 'RenderA', phase: 'pre-render', enabled: true, errorCount: 0, averageDurationMs: 1.5, lastDurationMs: 1.2 },
      { id: 'stable', owner: 'Stable', phase: 'post-game', enabled: true, errorCount: 0, averageDurationMs: 2.0, lastDurationMs: 2.2 },
      { id: 'tiny', owner: 'Tiny', phase: 'post-game', enabled: true, errorCount: 0, averageDurationMs: 0.01, lastDurationMs: 0.02 },
    ],
  });
  assert.equal(lines.length, 3, 'profiled scheduler adds one phase-total line and one top-subscriber line');
  assert(lines[1].includes('outside-gameLoop=2.61ms'), 'outside-gameLoop total includes every enabled input + pre-game + post-game subscriber, including tiny ones hidden from the top list, but not pre-render');
  assert(lines[1].includes('pre-render*=1.50'), 'pre-render timing is surfaced separately and marked as already inside gameLoop');
  assert(lines[2].startsWith('Frame scheduler top: stable[post-game]=2.00ms'), 'heaviest subscriber is listed first with its scheduler phase');
  assert(lines[2].includes('render-a[pre-render]=1.50ms'), 'pre-render subscribers remain visible in the heaviest-subscriber list');
  assert(!lines[2].includes('tiny['), 'subscribers below the 0.1ms mobile display floor are omitted');
}

// --- Animal sleep presentation cadence/cost is actually mobile-readable ---
assert.equal(runSleep(undefined), null, 'animal-sleep diagnostics omit themselves when that feature is unavailable');

{
  const lines = runSleep({
    schedulerRegistered: true,
    schedulerCadence: 'pre-render-once/post-game-restore',
    preparedFrames: 40,
    restoredFrames: 40,
    lastPreparedFrameId: 40,
    lastRestoredFrameId: 40,
    lastPreparedBoundsScans: 0,
    boundsScans: 6,
    activeTemporaryTransforms: 0,
    staticSleepers: 1,
    cachedSleepFrames: 3,
    lastContext: 'farm:test',
  });
  assert.equal(lines.length, 1, 'healthy animal-sleep cadence reports one compact line');
  assert(lines[0].includes('frames=40/40'), 'animal-sleep probe line exposes prepare/restore cadence');
  assert(lines[0].includes('boundsLast=0 boundsTotal=6'), 'animal-sleep probe line shows warm-cache frames have zero hierarchy-bounds scans');
  assert(lines[0].includes('activeTemp=0'), 'animal-sleep probe line exposes whether a temporary render transform leaked past post-game');
}

{
  const lines = runSleep({
    schedulerRegistered: false,
    schedulerCadence: 'pre-render-once/post-game-restore',
    preparedFrames: 9,
    restoredFrames: 8,
    lastPreparedFrameId: 9,
    lastRestoredFrameId: 8,
    lastPreparedBoundsScans: 2,
    boundsScans: 18,
    activeTemporaryTransforms: 1,
    staticSleepers: 0,
    cachedSleepFrames: 1,
    lastContext: 'wild:drenkirra',
  });
  assert.equal(lines.length, 2, 'broken animal-sleep ownership adds a visible mismatch line');
  assert(lines[1].includes('scheduler=MISSING'), 'animal-sleep mismatch identifies missing scheduler ownership');
  assert(lines[1].includes('prepared=9 restored=8 activeTemp=1'), 'animal-sleep mismatch exposes an unbalanced render transform lifetime');
}

console.log('pixel probe frame-scheduler diagnostics passed');

// Execute the report owner with live-shaped dance/pathing snapshots; no console is needed.
{
  const dance={latestChange:'Scoped clothing depth and camera views',active:false,lastStartFailure:{code:'hands-not-ready',actor:'player'}}; // Failed starts must remain reportable after cleanup.
  const pathing={pathSearches:2,blockedMoves:3}; // Existing counters are copied only on request.
  const { hooks } = buildPixelProbe({ window: { RuntimeFrameScheduler: { getDebug: () => ({ entries: [] }) }, FestivalWheelDanceRuntime: { diagnostics: () => dance }, NpcPathfinding: { debugSnapshot: () => pathing } } });
  const lines = hooks.schedulerLines();
  assert.deepEqual(JSON.parse(lines.find(line => line.startsWith('Paired dance: ')).slice(14)), dance);
  assert.deepEqual(JSON.parse(lines.find(line => line.startsWith('NPC pathfinding: ')).slice(17)), pathing);
}


// Restore only a scope the probe acquired, even on a render exception.
for (const accepted of [true, false, null]) {
  const calls = []; // Observe the actual scoped render lifecycle.
  const scene = {}, camera = {}, result = {};
  const window = accepted === null ? {} : {
    AnimalSleepPresentation: {
      beginExternalRenderScope(owner) { calls.push('begin:' + owner); return accepted; },
      endExternalRenderScope() { calls.push('end'); },
    },
  };
  const { hooks } = buildPixelProbe({ window });
  const renderer = {
    render(s, c) { assert.equal(s, scene); assert.equal(c, camera); calls.push('render'); return result; },
  };
  const expected = accepted === null ? ['render'] : accepted ? ['begin:pixel-probe', 'render', 'end'] : ['begin:pixel-probe', 'render'];
  assert.equal(hooks.renderScene(renderer, scene, camera), result);
  assert.deepEqual(calls, expected);
  calls.length = 0;
  renderer.render = () => { calls.push('render'); throw new Error('fixture render failed'); };
  assert.throws(() => hooks.renderScene(renderer, scene, camera), /fixture render failed/);
  assert.deepEqual(calls, expected, 'render failure must restore only a scope the probe acquired');
}
console.log('Pixel Probe diagnostic render scope cleanup passed.');
