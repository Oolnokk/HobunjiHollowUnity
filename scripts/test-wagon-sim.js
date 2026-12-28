'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const defs = require('../docs/js/vehicles/vehicle-defs.js');
const sim = require('../docs/js/vehicles/wagon-sim.js');

const open = { blocked: () => false, onRoad: () => true };
const make = () => sim.create(0, 0, 0, defs.wagon, defs.drafts.uumkaoii);
const cruise = defs.wagon.cruiseSpeed * defs.drafts.uumkaoii.speed;
const drive = { drive: true };
function run(state, input, env, seconds, frame = 1 / 60) {
  for (let t = 0; t < seconds - 1e-9; t += frame) sim.step(state, input, env, frame);
  return state;
}
const tap = (state, key, env = open) => sim.step(state, { [key]: true }, env, 1 / 60);
const bend = s => Math.atan2(Math.sin(s.wagonHeading - s.heading), Math.cos(s.wagonHeading - s.heading));
function cruising(env = open) { return run(make(), drive, env, 4); }

test('once driving, it cruises hands-free like a mount', () => {
  const s = run(make(), drive, open, 1);
  run(s, {}, open, 4);
  assert.ok(Math.abs(s.speed - cruise) < 0.01);
});

test('rough ground is slower than road', () => {
  const env = { blocked: () => false, onRoad: () => false };
  assert.ok(cruising(env).speed < cruising().speed * 0.8);
});

test('the wagon trails the animal through a turn and never jackknifes', () => {
  const s = run(make(), drive, open, 1);
  run(s, { steer: 0.6 }, open, 0.5);
  assert.ok(bend(s) < -0.1, 'wagon lags behind');
  run(s, { steer: 0.6 }, open, 6);
  assert.ok(Math.abs(bend(s)) <= defs.wagon.maxArticulation + 1e-6);
});

test('turning at a standstill stops at the shafts', () => {
  const s = run(make(), { steer: 1 }, open, 5);
  assert.ok(Math.abs(bend(s)) <= defs.wagon.maxArticulation + 1e-6);
  assert.equal(s.x, 0);
});

test('wheat surges it past cruise, runs out, and grows back', () => {
  const s = cruising();
  tap(s, 'accelerate');
  run(s, {}, open, 2);
  assert.ok(s.speed > cruise * 1.5);
  assert.equal(s.wheat, defs.wagon.wheatMax - 1);
  for (let i = 0; i < 10; i++) tap(s, 'accelerate');
  assert.equal(s.wheat, 0);
  run(s, {}, open, 40);
  assert.equal(s.wheat, defs.wagon.wheatMax);
  assert.ok(Math.abs(s.speed - cruise) < 0.05);
});

test('brake stops and stays stopped; holding back reverses', () => {
  const s = cruising();
  run(s, { brake: true }, open, 1);
  run(s, {}, open, 1);
  assert.equal(s.speed, 0);
  const from = s.x;
  run(s, { reverse: true }, open, 2);
  assert.ok(s.x < from - 1);
});

test('a wall stops the wagon with a bump, and reversing gets it away', () => {
  const wall = { blocked: (x, z, r) => x + r > 6, onRoad: () => true };
  const s = run(make(), drive, wall, 0.5);
  run(s, {}, wall, 5);
  assert.equal(s.speed, 0);
  assert.equal(s.cruising, false);
  assert.equal(s.bumps, 1);
  assert.ok(sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading).every(c => c.x + c.r <= 6));
  const stoppedAt = s.x;
  run(s, { reverse: true }, wall, 2);
  assert.ok(s.x < stoppedAt - 1);
});

test('a wagon that starts overlapping something can still drive out', () => {
  const env = { blocked: (x, z, r) => x - r < -1.5, onRoad: () => true };
  assert.ok(run(make(), drive, env, 2).x > 1);
});

test('a jump lifts animal, hitch and axle in turn, then they all land', () => {
  const env = { ...open, ground: () => 0 };
  const s = run(make(), drive, env, 2);
  tap(s, 'jump', env);
  run(s, {}, env, 0.06);
  assert.ok(s.lift[0].y > 0.2 && s.lift[1].y === 0 && s.lift[2].y === 0, 'animal first');
  run(s, {}, env, 0.1);
  assert.ok(s.lift[1].y > 0 && s.lift[2].y === 0, 'then the hitch');
  run(s, {}, env, 0.25);
  assert.ok(s.lift.every(p => p.y > 0.5), 'all aloft');
  tap(s, 'jump', env);
  assert.equal(s.jumps, 1, 'no double jump');
  run(s, {}, env, 2);
  assert.equal(s.air, false);
  assert.ok(s.lift.every(p => p.y === 0));
  assert.equal(s.landings, 1);
});

test('a jump clears a low obstacle that stops it on the ground', () => {
  const env = { blocked: (x, z, r, fx, fz, airY) => airY === undefined && x + r > 9 && x - r < 9.3, onRoad: () => true, ground: () => 0 };
  const s = run(make(), drive, env, 1);
  while (s.x + defs.wagon.hitchToAnimal < 8) sim.step(s, {}, env, 1 / 60);
  tap(s, 'jump', env);
  run(s, {}, env, 2);
  assert.ok(s.x > 10, `got past, at ${s.x}`);
});

test('handling does not depend on frame rate', () => {
  const a = make(), b = make();
  run(a, drive, open, 1, 1 / 60); run(b, drive, open, 1, 1 / 20);
  run(a, { steer: 0.5 }, open, 3, 1 / 60);
  run(b, { steer: 0.5 }, open, 3, 1 / 20);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.15);
});

test('hard steering held at speed swings the rear out; a flick or a slow turn does not', () => {
  const s = cruising();
  run(s, { steer: 1 }, open, 0.8);
  assert.ok(s.drifting);
  assert.ok(bend(s) > 0.6, 'wagon points further into the turn than the animal');
  const flick = cruising();
  run(flick, { steer: 1 }, open, 0.15);
  assert.equal(flick.drifts, 0);
  const slow = run(make(), { steer: 1, drive: true }, open, 0.6);
  assert.equal(slow.drifts, 0);
});

test('letting go fishtails once and settles back into trailing', () => {
  const s = cruising();
  run(s, { steer: 1 }, open, 1);
  let lowest = 0;
  for (let i = 0; i < 120; i++) { sim.step(s, {}, open, 1 / 60); lowest = Math.min(lowest, bend(s)); }
  assert.ok(lowest < -0.08, 'overshoots the other way');
  assert.equal(s.sliding, false);
  assert.ok(Math.abs(bend(s)) < 0.1);
});

test('with no room for the rear to swing, the wagon grips instead of passing through', () => {
  const s = cruising();
  const lane = { blocked: (x, z, r) => Math.abs(z) + r > 0.9, onRoad: () => true };
  run(s, { steer: 1 }, lane, 1);
  assert.ok(sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading).every(c => Math.abs(c.z) + c.r <= 0.9 + 1e-9));
});
