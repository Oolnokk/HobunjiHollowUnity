'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/mounted-camera-follow.js', 'utf8');
const toRad = deg => deg * Math.PI / 180;
const wrap = (n, half) => ((n + half) % (2 * half) + 2 * half) % (2 * half) - half;

for (const fps of [30, 60, 120]) {
  const dt = 1 / fps;
  const window = { Mounts: { rideState: 'mounted', rideEntity: {}, cameraFollowManualSteering: true, intendedHeading: toRad(150) } };
  vm.runInNewContext(source, { window });
  const { init, sync, debug } = window.MountedCameraFollow;
  let gameplayCamera = true, rebase = false;
  let azimuth = -160, writes = 0, invalidations = 0;
  let previousHeading = 150;
  window.Mounts.consumeHeadingRebase = () => {
    const value = rebase;
    rebase = false;
    return value;
  };
  init({
    isGameplayCamera: () => gameplayCamera,
    angleDiff: (a, b) => wrap(a - b, Math.PI),
    getAzimuthOffsetDeg: () => azimuth,
    setAzimuthOffsetDeg: value => { azimuth = value; writes++; },
    wrapAzimuthDeg: value => wrap(value, 180),
    invalidatePerspective: () => invalidations++,
  });

  sync(dt);
  assert.equal(writes, 0, 'boarding must not recenter free-look');
  for (const heading of [-120, 165, -155]) {
    window.Mounts.intendedHeading = toRad(heading);
    const priorWrites = writes;
    const target = wrap(azimuth - wrap(heading - previousHeading, 180), 180);
    sync(0);
    assert.equal(writes, priorWrites, 'no time elapsed: leave the pending turn untouched');
    sync(dt);
    assert(writes > priorWrites && Math.abs(wrap(azimuth - target, 180)) > 0.01, 'ordinary turns still ease');
    for (let i = 0; i < fps; i++) sync(dt);
    assert(Math.abs(wrap(azimuth - target, 180)) < 1e-9, 'full turn preserves the free-look offset at the wrap seam');
    assert.equal(debug().pendingDeg, 0, 'the completed turn consumes its whole remainder');
    const settledWrites = writes;
    for (let i = 0; i < 10 * fps; i++) sync(dt);
    assert.equal(writes, settledWrites, 'a settled turn must not write to the camera again');
    assert.equal(invalidations, settledWrites, 'only actual camera writes invalidate perspective');
    previousHeading = heading;
  }

  // An automatic turn can cross the angular seam at any frame rate, but never enters the follow queue.
  const beforeAuto = azimuth, autoWrites = writes;
  window.Mounts.cameraFollowManualSteering = false;
  for (const heading of [170, -170, 45, -90]) {
    window.Mounts.intendedHeading = toRad(heading);
    for (let i = 0; i < fps; i++) sync(dt);
    assert.equal(azimuth, beforeAuto);
    assert.equal(writes, autoWrites);
    assert.equal(debug().pendingDeg, 0);
  }
  window.Mounts.cameraFollowManualSteering = true;
  sync(dt);
  assert.equal(writes, autoWrites, 'returning to manual control never replays automatic heading changes');

  const settled = writes;
  window.Mounts.intendedHeading = toRad(-100);
  sync(0);
  gameplayCamera = false;
  sync(dt);
  gameplayCamera = true;
  sync(dt);
  assert.equal(writes, settled, 'a scripted camera handoff drops the pending turn');

  window.Mounts.intendedHeading = toRad(0);
  rebase = true;
  sync(dt);
  sync(dt);
  assert.equal(writes, settled, 'a camera-aligned vault rebase does not rotate twice');

  window.Mounts.intendedHeading = toRad(45);
  sync(0);
  window.Mounts.rideState = 'idle';
  sync(dt);
  window.Mounts.rideState = 'mounted';
  sync(dt);
  assert.equal(writes, settled, 'dismounting drops the old turn rather than catching up');
}

console.log('mounted camera yaw settles without idle perspective invalidation at 30, 60, and 120 Hz');
