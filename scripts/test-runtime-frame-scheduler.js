#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Verifies scheduler lifecycle, ordering, and migration contracts.
const fs = require('node:fs'); // Loads the browser modules and architecture guide under test.
const { buildScheduler } = require('./lib/runtime-frame-scheduler-fixture');

const read = path => fs.readFileSync(path, 'utf8'); // Shared source loader for runtime and structural checks.
let profileNow = 100; // Supplies deterministic opt-in profiling timestamps.
const { scheduler, frames, cancelled, errors, runFrame } = buildScheduler({ now: () => profileNow++ });
const calls = []; // Records subscriber order and shared frame-context identity.
let firstContext = null; // Proves every subscriber receives the same allocation-free context object.
let lateRegistered = false; // Ensures a callback added during dispatch becomes eligible on the following frame only.
assert.equal(frames.size, 0, 'loading the scheduler alone does not start an empty permanent RAF');

scheduler.register('first', frame => {
  firstContext = frame;
  calls.push(['first', frame.frameId, frame.timestamp]);
  if (!lateRegistered) {
    lateRegistered = true;
    scheduler.register('late', lateFrame => calls.push(['late', lateFrame.frameId]));
  }
}, {
  owner: 'FirstRuntime', description: 'first test subscriber',
});
scheduler.register('broken', () => { calls.push(['broken']); throw new Error('expected failure'); }, {
  owner: 'BrokenRuntime', description: 'error-isolation fixture',
});
scheduler.register('last', frame => { calls.push(['last', frame === firstContext]); }, {
  owner: 'LastRuntime', description: 'last test subscriber',
});
assert.equal(frames.size, 1, 'many subscribers share one pending browser RAF');

runFrame(1000);
assert.deepEqual(calls, [['first', 1, 1000], ['broken'], ['last', true]], 'stable order and error isolation preserve later subscribers');
assert.equal(errors.length, 1, 'first subscriber failure is reported once');
assert.equal(scheduler.frameId(), 1, 'shared browser-frame serial advances once per RAF');
assert.equal(scheduler.getDebug().entries.find(entry => entry.id === 'late').callCount, 0, 'mid-dispatch registration cannot join the active frame');

calls.length = 0;
scheduler.setEnabled('first', false);
runFrame(1016);
assert.deepEqual(calls, [['broken'], ['last', true], ['late', 2]], 'new subscribers begin next frame while disabled subscribers stop');
assert.equal(errors.length, 1, 'identical repeated failures are console-throttled');

scheduler.setProfilingEnabled(true);
scheduler.register('last', frame => calls.push(['replacement', frame.frameId]), { enabled: true });
assert.equal(scheduler.getDebug().registered, 4, 'registering an existing ID updates rather than duplicates it');
calls.length = 0;
runFrame(1032);
assert.deepEqual(calls, [['broken'], ['replacement', 3], ['late', 3]], 'replacement keeps the original stable registration position');
const debug = scheduler.getDebug(); // Allocated on demand to verify mobile-readable ownership and failure data.
assert.equal(debug.enabled, 3);
assert.equal(debug.entries.find(entry => entry.id === 'broken').errorCount, 3);
assert.equal(debug.entries.find(entry => entry.id === 'broken').callCount, 3, 'failed attempts remain visible in the subscriber call count');
assert(debug.entries.find(entry => entry.id === 'last').averageDurationMs >= 0, 'opt-in profiling exposes subscriber duration');

scheduler.unregister('first');
scheduler.unregister('broken');
scheduler.unregister('last');
scheduler.unregister('late');
assert.equal(frames.size, 0, 'removing the final subscriber cancels the shared RAF');
assert(cancelled.length > 0, 'final unregistration reached cancelAnimationFrame');

const index = read('docs/index.html'); // Guards the shipped bootstrap/load-order contract smaller-context models depend on.
const authority = read('docs/js/controller-input.js'); // Main's current parser bootstrap when index lacks an explicit scheduler tag.
const guide = read('docs/architecture/runtime-frame-scheduler.md'); // Ensures the extension contract ships beside the runtime.
const authorityAt = index.indexOf('js/controller-input.js?v='); // Used to validate either explicit or parser-bootstrap scheduler startup.
const schedulerAt = index.indexOf('js/runtime-frame-scheduler.js?v='); // Optional explicit load path; current main uses ControllerInput's parser bootstrap.
assert(authorityAt >= 0, 'ControllerInput must remain in the shipped page');
if (schedulerAt >= 0) {
  assert(schedulerAt < authorityAt, 'an explicit scheduler tag must load before ControllerInput');
} else {
  assert(/runtime-frame-scheduler\.js\?v=[A-Za-z0-9_.-]+/.test(authority), 'ControllerInput must parser-bootstrap the scheduler when index omits the explicit tag');
  assert(authority.includes('document.write'), 'the current bootstrap must remain parser-synchronous so later HUD modules cannot race it');
}
// Execute the actual HUD installers against the real shared scheduler. The
// global RAF census still independently guards against unauthorized RAF sites.
for (const readyState of ['loading', 'complete']) {
  const readyCallbacks = []; // Parser-time installers must wait until the DOM is ready.
  const document = {
    readyState,
    getElementById: () => null, // No canvas host yet; the real callbacks must safely retry.
    addEventListener(type, callback, options) {
      assert.equal(type, 'DOMContentLoaded');
      assert.equal(options?.once, true);
      readyCallbacks.push(callback);
    },
  };
  const { scheduler: hudScheduler, frames: hudFrames, errors: hudErrors, context, load, runFrame: runHudFrame } =
    buildScheduler({ globals: { document } });
  const hudModules = [
    ['melee-hud-reticle', 'MeleeHudReticle'],
    ['ranged-hud-reticle', 'RangedHudReticle'],
  ];
  for (const [id] of hudModules) load('docs/js/combat/' + id + '.js');
  if (readyState === 'loading') {
    assert.equal(hudScheduler.getDebug().registered, 0, 'HUD installation waits for DOM readiness');
    assert.equal(hudFrames.size, 0, 'loading before DOM readiness creates no background frame');
    assert.equal(readyCallbacks.length, hudModules.length);
    document.readyState = 'complete';
    for (const callback of readyCallbacks) callback();
  } else assert.equal(readyCallbacks.length, 0, 'late installation starts immediately');
  assert.equal(hudScheduler.getDebug().registered, hudModules.length);
  assert.equal(hudFrames.size, 1, 'both HUD owners share one native RAF');
  runHudFrame(1000);
  for (const [id, owner] of hudModules) {
    const entry = hudScheduler.getDebug().entries.find(item => item.id === id);
    assert(entry, owner + ' registers under its public diagnostic ID');
    assert.equal(entry.owner, owner);
    assert.equal(entry.phase, 'post-game');
    assert.equal(entry.callCount, 1, owner + ' runs once on the shared frame');
    assert.equal(entry.errorCount, 0);
    assert.equal(context.window[owner].snapshot().visible, false, 'absent canvas/gameplay is safe');
    context.window[owner].dispose();
    assert(!hudScheduler.getDebug().entries.some(item => item.id === id), owner + ' retires its subscription');
  }
  assert.equal(hudErrors.length, 0);
  assert.equal(hudFrames.size, 0, 'disposing both HUD owners retires the shared RAF');
}
// Quick Attack phase and fallback animation are executed by
// test-quick-attack-bonus-indicator-scheduler.js, not private source spellings.
const quickAt = index.indexOf('quick-attack-bonus-indicator.js');
const popupAt = index.indexOf('world-popup-text.js');
const gameAt = index.indexOf('<script src="game.js?');
assert(quickAt > popupAt, 'Quick Attack loads only after WorldPopupText exposes avatarCentroidWorld');
assert(quickAt < gameAt, 'Quick Attack still loads before game.js so its pre-game scheduler subscription is ready for gameplay');
assert(guide.includes('No search through `game.js`'), 'architecture guide explicitly supports local subsystem comprehension');
assert(read('AGENTS.md').includes('docs/architecture/runtime-frame-scheduler.md'), 'root coding instructions route small-context models to the cadence contract');
console.log('runtime frame scheduler, current-main bootstrap, conservative HUD migration, and Quick Attack pre-game migration contracts passed');
