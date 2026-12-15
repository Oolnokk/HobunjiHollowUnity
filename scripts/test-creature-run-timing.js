'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const window = {};
vm.runInNewContext(read('docs/js/creature-run-timing.js'), { window, Math, Number }, { filename: 'creature-run-timing.js' });
vm.runInNewContext(read('docs/js/mount-system.js'), { window, console, Math, Number }, { filename: 'mount-system.js' });
const gait = window.CreatureGait; // Exercise the real shared runtime, not a second implementation of the ratio.
assert.equal(gait.RUN1_CYCLE_RATIO, 0.7);
assert.equal(gait.frameSpan(0, 2), 1.4);
assert.ok(Math.abs(gait.frameSpan(1, 2) - 0.6) < 1e-12);
assert.equal(gait.frameIndex(1.399, 2), 0);
assert.equal(gait.frameIndex(1.4, 2), 1);
assert.equal(gait.frameIndex(1.999, 2), 1);
assert.equal(gait.frameIndex(2, 2), 0);

function animal(frameCount = 2, speed = 100, hz = 1) {
  return { def: { sprites: { run: Array(frameCount).fill('sprite') }, gaitCyclesPerSecond: hz }, vx: speed, vy: 0, x: 0, y: 0 };
}

for (const speed of [50, 100, 300]) {
  for (const hz of [1, 6]) {
    const state = animal(2, speed, hz);
    const cycleDistance = speed / hz; // One unchanged species-specific cycle.
    gait.reset(state);
    assert.equal(gait.advance(state, cycleDistance * 0.5), 0);
    assert.equal(state.runFrame, 0, 'the old 50% boundary no longer switches poses');
    assert.equal(gait.advance(state, cycleDistance * 0.2), 1);
    assert.equal(state.runFrame, 1, 'contact and the short run2 phase start together');
    assert.equal(gait.advance(state, cycleDistance * 0.3), 0);
    assert.equal(state.runFrame, 0, 'the full cycle duration is unchanged');
    assert.equal(gait.advance(state, 0), 0, 'no movement cannot generate a contact');
    assert.equal(gait.advance(state, cycleDistance * 3.7), 4, 'long ticks count every crossed contact');
    assert.equal(state.runFrame, 1);
    assert.equal(gait.debugSnapshot(state).run1CycleRatio, 0.7);
  }
}

const single = animal(1);
assert.equal(gait.advance(single, 100), 1);
assert.equal(single.runFrame, 0);
const multi = animal(3);
assert.equal(gait.advance(multi, 100 / 3), 1, 'non-two-frame animation keeps its old equal-frame contact');
assert.equal(multi.runFrame, 1);
assert.equal(gait.advance(multi, 200 / 3), 0);
assert.equal(multi.runFrame, 0);

const game = read('docs/game.js');
assert.match(game, /CreatureGait\?\.frameSpan\(c\.runFrame, runFrameCount\)/, 'visual-only creature fallback shares the ratio');
assert.match(game, /CreatureGait\?\.frameSpan\(this\.animalRunFrame, runFrameCount\)/, 'named animal NPCs share the ratio');
assert.match(read('docs/js/farm-animals.js'), /CreatureGait\?\.frameSpan\(/, 'farm livestock share the ratio');
assert.match(read('docs/js/livestock-nursery.js'), /CreatureGait\?\.frameIndex\(/, 'nursery babies share the ratio');
const hybrid = read('docs/js/omgurku-species-runtime.js');
const hybridStart = hybrid.indexOf('  function lowerRunFrame(now) {');
const hybridEnd = hybrid.indexOf('  function renderMovingLowerBodies', hybridStart);
assert.ok(hybridStart >= 0 && hybridEnd > hybridStart);
const hybridContext = { window, FRAMES: ['idle', 'run1', 'run2'], Math };
vm.runInNewContext(hybrid.slice(hybridStart, hybridEnd), hybridContext);
assert.equal(hybridContext.lowerRunFrame(0), 'run1');
assert.equal(hybridContext.lowerRunFrame(200), 'run1');
assert.equal(hybridContext.lowerRunFrame(700 / 3), 'run2', 'hybrid contact begins at 70% of its existing 3 Hz cycle');
assert.equal(hybridContext.lowerRunFrame(300), 'run2');
assert.equal(hybridContext.lowerRunFrame(1000 / 3), 'run1');
assert.match(hybrid, /seatedMode \? 'run2' : moved \? lowerRunFrame/, 'seating retains its authored crouch');
// Exercise actual frame selection over a complete cycle, not merely two samples.
let run1Samples = 0;
for (let i = 0; i < 1000; i++) if (gait.frameIndex(i / 500, 2) === 0) run1Samples++;
assert.equal(run1Samples, 700, 'exactly 70% of uniform samples are run1');
assert.equal(gait.frameIndex(2 - Number.EPSILON, 2), 0, 'floating point residue at wrap is treated as the next cycle');
assert.equal(gait.frameIndex(-0.1, 2), 1, 'negative phase wraps safely');
assert.equal(gait.frameIndex(NaN, 2), 0);
assert.equal(gait.frameIndex(0, 0), 0);

const nursery = read('docs/js/livestock-nursery.js');
const nurseryStart = nursery.indexOf('  function updateAgentFrame(agent, moving, dt) {');
const nurseryEnd = nursery.indexOf('  function updateSwarm', nurseryStart);
assert.ok(nurseryStart >= 0 && nurseryEnd > nurseryStart);
const nurseryContext = { window, Math, applyTexturePair() {} };
vm.runInNewContext(nursery.slice(nurseryStart, nurseryEnd), nurseryContext);
const baby = { framePeriod: 0.1, runProgress: 0, frameName: 'idle', frames: { idle: {}, run1: {}, run2: {} } };
nurseryContext.updateAgentFrame(baby, true, 0.1);
assert.equal(baby.frameName, 'run1');
nurseryContext.updateAgentFrame(baby, true, 0.04);
assert.equal(baby.frameName, 'run2');
nurseryContext.updateAgentFrame(baby, true, 0.06);
assert.equal(baby.frameName, 'run1');
nurseryContext.updateAgentFrame(baby, false, 0.01);
assert.equal(baby.frameName, 'idle');
assert.equal(baby.runProgress, 0);

// Verify the editor bootstrap and the game load the exact same timing implementation.
const index = read('docs/index.html');
const timingToken = /creature-run-timing\.js\?v=([A-Za-z0-9_-]+)/.exec(index)?.[1];
assert.ok(timingToken);
assert.ok(index.indexOf('creature-run-timing.js?v=') < index.indexOf('held-action-animations.js?v='));
assert.ok(read('docs/js/attachment-rig-latest-authored-snapshot.js').includes('creature-run-timing.js?v=' + timingToken));
console.log('Shared creature run timing checks passed.');
