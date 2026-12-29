#!/usr/bin/env node
'use strict';
// Mounts and wagons catch on to a path they are travelling along and keep to
// it through bends once the reins are let go. See docs/js/path-follow.js.
const assert = require('node:assert/strict');
require('../docs/js/path-follow.js');
require('../docs/js/vehicles/wagon-sim.js');
const { PathFollow } = globalThis;

// A 3-wide road: east, then a 90-degree bend south, then a diagonal south-east.
const line = [[2.5, 10.5], [30.5, 10.5], [30.5, 30.5], [45.5, 45.5]];
function distance(x, z) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1], [bx, bz] = line[i], dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}
const onPath = (x, z) => distance(Math.floor(x) + 0.5, Math.floor(z) + 0.5) <= 1.2; // Three tiles wide, as generated roads are.

function ride(x, z, heading, speed, seconds) {
  const state = PathFollow.create(), dt = 1 / 60;
  let off = 0, caught = false;
  for (let t = 0; t < seconds; t += dt) {
    const want = PathFollow.course(state, onPath, x, z, heading, 3 + speed * 0.25);
    if (want !== null) {
      const diff = Math.atan2(Math.sin(want - heading), Math.cos(want - heading));
      heading += Math.max(-2.8 * dt, Math.min(2.8 * dt, diff));
      caught = true;
    }
    x += Math.cos(heading) * speed * dt; z += Math.sin(heading) * speed * dt;
    if (caught) off = Math.max(off, distance(x, z));
    if (Math.hypot(x - 45, z - 45) < 3) break;
  }
  return { x, z, heading, off, caught };
}

// Slightly off the road's line and off its middle, at a walk and at a gallop.
for (const speed of [4, 10]) {
  const end = ride(4.5, 11.4, 0.4, speed, 30);
  assert.ok(end.caught, 'it catches on');
  assert.ok(Math.hypot(end.x - 45, end.z - 45) < 3, `speed ${speed} reaches the far end (${end.x.toFixed(1)}, ${end.z.toFixed(1)})`);
  assert.ok(end.off < 1.8, `speed ${speed} stays on the road (strayed ${end.off.toFixed(2)})`);
}

// Riding across it, squarely or steeply aslant, never catches.
for (const heading of [Math.PI / 2, -Math.PI / 2, Math.PI / 3]) {
  const state = PathFollow.create();
  for (let d = -4; d < 4; d += 0.2) {
    assert.equal(PathFollow.course(state, onPath, 15 + Math.cos(heading) * d, 10.5 + Math.sin(heading) * d, heading), null, `crossing at ${heading.toFixed(2)}`);
  }
}
assert.equal(PathFollow.course(PathFollow.create(), onPath, 15, 20, 0), null, 'open ground has no path');

// The wagon, pulled by the real sim, takes the same bends with nobody steering.
const def = {
  cruiseSpeed: 4, accel: 3, coast: 2, brake: 8, reverseSpeed: 1, offRoadSpeed: 1, boostRatio: 1.8, boostSeconds: 2,
  wheatMax: 5, wheatRecoverSeconds: 8, turnRateStill: 1.2, turnRateFast: 2.2, maxArticulation: 1.2, hitchToAxle: 1.6, hitchToAnimal: 1.4,
  wheelTrack: 1, body: [{ at: -1.4, r: 0.4 }], assist: { reach: 1, rate: 1, hold: 0.5, rollSpeed: 3, narrowRadius: 0.3 },
  drift: { minSpeed: 9, steer: 9, hold: 1, keepSteer: 1, speed: 1, angle: 0.5, stiffness: 1, grip: 1, recover: 1 },
  jump: { speed: 4, gravity: 12, bounce: 0.2, hitchDelay: 0.1, axleDelay: 0.2, impulse: 0 },
};
const sim = globalThis.WagonSim.create(5, 10.5, 0, def, { speed: 1, accel: 1, turn: 1 });
const env = { blocked: () => false, onRoad: onPath };
const follower = PathFollow.create();
sim.cruising = true;
let off = 0;
for (let i = 0; i < 1800 && Math.hypot(sim.x - 45, sim.z - 45) > 4; i++) {
  const ax = sim.x + Math.cos(sim.heading) * 1.4, az = sim.z + Math.sin(sim.heading) * 1.4;
  const want = PathFollow.course(follower, onPath, ax, az, sim.heading, 3 + sim.speed * 0.25);
  globalThis.WagonSim.step(sim, want === null ? {} : { course: want, hands: false }, env, 1 / 60);
  off = Math.max(off, distance(sim.x, sim.z));
}
assert.ok(Math.hypot(sim.x - 45, sim.z - 45) <= 4, `the wagon reaches the far end (${sim.x.toFixed(1)}, ${sim.z.toFixed(1)})`);
assert.ok(off < 2.2, `the wagon stays on the road (strayed ${off.toFixed(2)})`);
console.log('path follow tests passed');
