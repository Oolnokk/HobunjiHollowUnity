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

test('it drives only while asked: no autorun', () => {
  const s = run(make(), drive, open, 2);
  assert.ok(Math.abs(s.speed - cruise) < 0.01);
  run(s, {}, open, 2);
  assert.equal(s.speed, 0);
});

test('rough ground is slower than road', () => {
  const env = { blocked: () => false, onRoad: () => false };
  assert.ok(cruising(env).speed < cruising().speed * 0.8);
});

test('the wagon trails the animal through a turn and never jackknifes', () => {
  const s = run(make(), drive, open, 1);
  run(s, { steer: 0.3, drive: true }, open, 0.5);
  assert.ok(bend(s) < -0.1, 'wagon lags behind');
  run(s, { steer: 0.3, drive: true }, open, 6);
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
  run(s, drive, open, 2);
  assert.ok(s.speed > cruise * 1.5);
  assert.equal(s.wheat, defs.wagon.wheatMax - 1);
  for (let i = 0; i < 10; i++) tap(s, 'accelerate');
  assert.equal(s.wheat, 0);
  run(s, drive, open, 40);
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
  const wall = { blocked: (x, z, r) => x + r > 6 || Math.abs(z) + r > 0.75, onRoad: () => true }; // Dead end: no way round.
  const s = run(make(), drive, wall, 0.5);
  run(s, drive, wall, 5);
  run(s, {}, wall, 1);
  assert.equal(s.speed, 0);
  assert.equal(s.cruising, false);
  assert.ok(s.bumps >= 1);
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
  while (s.x + defs.wagon.hitchToAnimal < 8) sim.step(s, drive, env, 1 / 60);
  tap(s, 'jump', env);
  run(s, drive, env, 2);
  assert.ok(s.x > 10, `got past, at ${s.x}`);
});

test('handling does not depend on frame rate', () => {
  const a = make(), b = make();
  run(a, drive, open, 1, 1 / 60); run(b, drive, open, 1, 1 / 20);
  run(a, { steer: 0.2, drive: true }, open, 3, 1 / 60);
  run(b, { steer: 0.2, drive: true }, open, 3, 1 / 20);
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.15);
});

test('hard steering held at speed swings the rear out; a flick or a slow turn does not', () => {
  const s = cruising();
  run(s, { steer: 1, drive: true }, open, 0.8);
  assert.ok(s.drifting);
  assert.ok(bend(s) > 0.6, 'wagon points further into the turn than the animal');
  const flick = cruising();
  run(flick, { steer: 1, drive: true }, open, 0.15);
  assert.equal(flick.drifts, 0);
  const slow = run(make(), { steer: 1, drive: true }, open, 0.6);
  assert.equal(slow.drifts, 0);
});

test('letting go fishtails once and settles back into trailing', () => {
  const s = cruising();
  run(s, { steer: 1, drive: true }, open, 1);
  let lowest = 0;
  for (let i = 0; i < 120; i++) { sim.step(s, drive, open, 1 / 60); lowest = Math.min(lowest, bend(s)); }
  assert.ok(lowest < -0.08, 'overshoots the other way');
  assert.equal(s.sliding, false);
  assert.ok(Math.abs(bend(s)) < 0.1);
});

test('with no room for the rear to swing, the wagon grips instead of passing through', () => {
  const s = cruising();
  const lane = { blocked: (x, z, r) => Math.abs(z) + r > 0.9, onRoad: () => true };
  run(s, { steer: 1, drive: true }, lane, 1);
  assert.ok(sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading, s.roll).every(c => Math.abs(c.z) + c.r <= 0.9 + 1e-9));
});

const solid = test_ => ({ blocked: (x, z, r, fx, fz, airY, rocksOk) => test_(x, z, r, rocksOk), onRoad: () => true, ground: () => 0 });
const post = (px, pz) => (x, z, r) => Math.hypot(x - px, z - pz) < r + 0.15;

test('it steers itself round a post in the way', () => {
  const s = run(make(), drive, solid(post(8, 0.35)), 4);
  assert.ok(s.x > 10, `got past, at ${s.x}`);
  assert.equal(s.bumps, 0);
  assert.ok(s.z < -0.1, 'swerved away from it');
});

test('it rolls onto its side to thread a gap too narrow to drive flat, then drops back', () => {
  const gap = solid((x, z, r) => x + r > 7 && x - r < 8 && Math.abs(z) + r > 0.5);
  const s = make();
  let most = 0;
  for (let i = 0; i < 360; i++) { sim.step(s, drive, gap, 1 / 60); most = Math.max(most, Math.abs(s.roll)); }
  assert.ok(most > 1.4, `rolled to ${most}`);
  assert.ok(s.x > 11, `through, at ${s.x}`);
  assert.ok(Math.abs(s.roll) < 0.05);
});

test('a rock under one wheel tips the wagon without stopping it', () => {
  const env = { ...solid(() => false), rock: (x, z) => (x > 3 && x < 4 && z > 0.4 ? 0.4 : 0) };
  const s = make();
  let tip = 0;
  for (let i = 0; i < 300; i++) { sim.step(s, drive, env, 1 / 60); tip = Math.min(tip, s.rockRoll); }
  assert.ok(tip < -0.15, `tipped ${tip}`);
  assert.ok(Math.abs(s.rockRoll) < 0.01);
  assert.equal(s.bumps, 0);
});

test('reverse backs out the way it came, however tightly it got in', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let stuck = 0;
  for (let t = 0; t < 60; t++) {
    const posts = Array.from({ length: 45 }, () => [rnd() * 24 - 12, rnd() * 24 - 12, 0.4 + rnd() * 0.2])
      .filter(p => Math.hypot(p[0] + 1, p[1]) > 3.5);
    const env = solid((x, z, r) => posts.some(p => Math.hypot(x - p[0], z - p[1]) < r + p[2]));
    const s = make(), steer = rnd() * 1.2 - 0.6;
    for (let i = 0; i < 240; i++) sim.step(s, { drive: true, steer }, env, 1 / 60);
    for (let i = 0; i < 60; i++) sim.step(s, { brake: true }, env, 1 / 60);
    const x = s.x, z = s.z, came = s.travelled;
    for (let i = 0; i < 90; i++) sim.step(s, { reverse: true }, env, 1 / 60);
    if (came > 2 && Math.hypot(s.x - x, s.z - z) < 0.8) stuck++;
  }
  assert.equal(stuck, 0);
});
