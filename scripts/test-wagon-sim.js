'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const defs = require('../docs/js/vehicles/vehicle-defs.js');
const sim = require('../docs/js/vehicles/wagon-sim.js');

const open = { blocked: () => false, onRoad: () => true };
const make = () => sim.create(0, 0, 0, defs.wagon, defs.drafts.uumkaoii);
function run(state, input, env, seconds, frame = 1 / 60) {
  for (let t = 0; t < seconds - 1e-9; t += frame) sim.step(state, input, env, frame);
  return state;
}
const press = (state, key, times, env = open) => { for (let i = 0; i < times; i++) sim.step(state, { [key]: true }, env, 1 / 60); };

test('gaits climb one per press and the wagon holds them with the stick released', () => {
  const s = make();
  press(s, 'gaitUp', 2);
  run(s, {}, open, 4);
  assert.equal(s.gait, 2);
  assert.ok(Math.abs(s.speed - defs.wagon.gaitSpeed[2] * defs.drafts.uumkaoii.speed) < 0.01);
});

test('rough ground is slower than road', () => {
  const road = make(), rough = make();
  press(road, 'gaitUp', 1);
  press(rough, 'gaitUp', 1, { blocked: () => false, onRoad: () => false });
  run(road, {}, open, 4);
  run(rough, {}, { blocked: () => false, onRoad: () => false }, 4);
  assert.ok(rough.speed < road.speed * 0.8);
});

test('the wagon trails the animal through a turn and never jackknifes', () => {
  const s = make();
  press(s, 'gaitUp', 2);
  run(s, {}, open, 2);
  run(s, { steer: 1 }, open, 0.5);
  const bend = Math.atan2(Math.sin(s.heading - s.wagonHeading), Math.cos(s.heading - s.wagonHeading));
  assert.ok(bend > 0.1, 'wagon lags behind');
  run(s, { steer: 1 }, open, 6);
  const late = Math.atan2(Math.sin(s.heading - s.wagonHeading), Math.cos(s.heading - s.wagonHeading));
  assert.ok(Math.abs(late) <= defs.wagon.maxArticulation + 1e-6);
});

test('turning at a standstill stops at the shafts', () => {
  const s = run(make(), { steer: 1 }, open, 5);
  assert.ok(Math.abs(s.heading - s.wagonHeading) <= defs.wagon.maxArticulation + 1e-6);
  assert.equal(s.x, 0);
});

test('canter spends stamina, drops to trot when empty, and cannot be re-entered while spent', () => {
  const s = make();
  press(s, 'gaitUp', 3);
  run(s, {}, open, 30);
  assert.equal(s.gait, 2);
  assert.equal(s.stamina, 0);
  press(s, 'gaitUp', 1);
  assert.equal(s.gait, 2);
});

test('a wall stops the wagon with a bump, and reversing gets it away', () => {
  const wall = { blocked: (x, z, r) => x + r > 6, onRoad: () => true };
  const s = make();
  press(s, 'gaitUp', 2, wall);
  run(s, {}, wall, 5);
  assert.equal(s.speed, 0);
  assert.equal(s.gait, 0);
  assert.equal(s.bumps, 1);
  assert.ok(sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading).every(c => c.x + c.r <= 6));
  const stoppedAt = s.x;
  press(s, 'gaitDown', 1, wall);
  run(s, {}, wall, 2);
  assert.ok(s.x < stoppedAt - 1);
});

test('a wagon that starts overlapping something can still drive out', () => {
  const env = { blocked: (x, z, r) => x - r < -1.5, onRoad: () => true };
  const s = make();
  press(s, 'gaitUp', 1, env);
  run(s, {}, env, 2);
  assert.ok(s.x > 1);
});

test('holding brake stops quickly', () => {
  const s = make();
  press(s, 'gaitUp', 2);
  run(s, {}, open, 3);
  run(s, { brake: true }, open, 1);
  assert.equal(s.speed, 0);
});

test('handling does not depend on frame rate', () => {
  const a = make(), b = make();
  press(a, 'gaitUp', 1); press(b, 'gaitUp', 1);
  run(a, { steer: 0.5 }, open, 3, 1 / 60);
  run(b, { steer: 0.5 }, open, 3, 1 / 20);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.1);
});

const bend = s => Math.atan2(Math.sin(s.wagonHeading - s.heading), Math.cos(s.wagonHeading - s.heading));
function cantering(env = open) {
  const s = make();
  press(s, 'gaitUp', 3, env);
  run(s, {}, env, 3);
  return s;
}

test('hard steering held at a canter swings the rear out; a tap or a trot does not', () => {
  const s = cantering();
  run(s, { steer: 1 }, open, 0.8);
  assert.ok(s.drifting);
  assert.ok(bend(s) > 0.6, 'wagon points further into the turn than the animal');
  const tap = cantering();
  run(tap, { steer: 1 }, open, 0.15);
  assert.equal(tap.drifts, 0);
  const trot = make();
  press(trot, 'gaitUp', 2);
  run(trot, {}, open, 3);
  run(trot, { steer: 1 }, open, 2);
  assert.equal(trot.drifts, 0);
  assert.ok(bend(trot) < 0, 'an ordinary trailer lags');
});

test('letting go fishtails once and settles back into trailing', () => {
  const s = cantering();
  run(s, { steer: 1 }, open, 1);
  let lowest = 0;
  for (let i = 0; i < 120; i++) { sim.step(s, {}, open, 1 / 60); lowest = Math.min(lowest, bend(s)); }
  assert.ok(lowest < -0.08, 'overshoots the other way');
  assert.equal(s.sliding, false);
  assert.ok(Math.abs(bend(s)) < 0.1);
});

test('with no room for the rear to swing, the wagon grips instead of passing through', () => {
  const s = cantering();
  // Walls close either side of the line being driven.
  const lane = { blocked: (x, z, r) => Math.abs(z) + r > 0.9, onRoad: () => true };
  run(s, { steer: 1 }, lane, 1);
  assert.ok(sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading).every(c => Math.abs(c.z) + c.r <= 0.9 + 1e-9));
});
