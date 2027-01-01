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

test('it starts braked, then runs on by itself until braked or backed', () => {
  assert.equal(run(make(), {}, open, 2).speed, 0);
  for (const stop of [{ brake: true }, { reverse: true }]) {
    const s = run(make(), drive, open, 2);
    run(s, {}, open, 2);
    assert.ok(Math.abs(s.speed - cruise) < 0.01, 'still running with the stick let go');
    run(s, stop, open, 0.3);
    run(s, {}, open, 2);
    assert.ok(s.speed <= 0.01 && !s.cruising);
  }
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

test('a dead end stops the wagon with one bump, and reversing gets it away', () => {
  const wall = { blocked: (x, z, r) => x + r > 6 || Math.abs(z) + r > 0.75, onRoad: () => true }; // Dead end: no way round.
  const s = run(make(), drive, wall, 0.5);
  run(s, drive, wall, 5);
  run(s, {}, wall, 1);
  assert.ok(s.speed < 0.6 && s.cruising, 'autorun stays on');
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

test('walls stop the animal; a drift with no room grips instead', () => {
  const s = cruising();
  const lane = { blocked: (x, z, r) => Math.abs(z) + r > 0.9, onRoad: () => true };
  run(s, { steer: 1, drive: true }, lane, 1);
  const [animal] = sim.circles(s.def, s.x, s.z, s.heading, s.wagonHeading, s.roll);
  assert.ok(Math.abs(animal.z) + animal.r <= 0.9 + 1e-9);
  assert.equal(s.drifting, false);
});

const rows = (...blocked) => { // Tile walls: [col, row] pairs, colliding exactly as their squares.
  const has = (c, r) => blocked.some(t => t[0] === c && t[1] === r);
  return { ...solid((x, z, rad) => blocked.some(([c, r]) => Math.hypot(x - Math.max(c, Math.min(c + 1, x)), z - Math.max(r, Math.min(r + 1, z))) < rad)), wall: has };
};
const solid = test_ => ({ blocked: (x, z, r, fx, fz, airY, rocksOk) => test_(x, z, r, rocksOk), onRoad: () => true, ground: () => 0 });
const post = (px, pz) => (x, z, r) => Math.hypot(x - px, z - pz) < r + 0.15;

test('it steers itself round a post in the way', () => {
  const s = run(make(), drive, solid(post(8, 0.35)), 4);
  assert.ok(s.x > 10, `got past, at ${s.x}`);
  assert.equal(s.bumps, 0);
  assert.ok(s.z < -0.1, 'swerved away from it');
});

const drive4 = (env, s = make()) => { let most = 0; for (let i = 0; i < 360; i++) { sim.step(s, drive, env, 1 / 60); most = Math.max(most, Math.abs(s.roll)); } return { s, most }; };
const at = (z, heading = 0) => sim.create(0, z, heading, defs.wagon, defs.drafts.uumkaoii);

test('a one-tile gap between blocked tiles tips it, lines it up, and lets it drop back after', () => {
  const gap = rows([7, -1], [7, 1]);
  for (const [z, heading] of [[0.5, 0], [0.1, 0], [0.9, 0], [-0.4, 0.15], [1.4, -0.15]]) {
    const { s, most } = drive4(gap, at(z, heading));
    assert.ok(most > 1.4 && s.x > 11, `from ${z}/${heading}: rolled ${most.toFixed(2)}, reached ${s.x.toFixed(2)}`);
    assert.ok(Math.abs(s.roll) < 0.05);
  }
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

test('an obstacle on one side only is steered round, never rolled for', () => {
  for (const z of [0.3, 0.5, 0.7]) {
    const wallSide = solid((x, bz, r) => x + r > 7 && x - r < 8 && bz + r > z);
    assert.equal(drive4(wallSide).most, 0);
  }
});

test('a two-tile gap is wide enough to drive flat', () => {
  assert.equal(drive4(rows([7, -2], [7, 1]), at(0)).most, 0);
});

test('tip holds it on its side anywhere', () => {
  const s = make();
  for (let i = 0; i < 60; i++) sim.step(s, { tip: true }, solid(() => false), 1 / 60);
  assert.ok(Math.abs(s.roll) > 1.5);
});

test('only the animal can stop it: the wagon never wedges on anything', () => {
  // Solid for everything except a one-tile lane the animal has already walked down.
  const lane = rows(...[...Array(30)].flatMap((_, c) => [[c, -1], [c, 1]]));
  const s = drive4(lane, at(0.5)).s;
  assert.ok(s.x > 15 && s.bumps === 0, `reached ${s.x}`);
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < 40; t++) {
    const posts = Array.from({ length: 60 }, () => [rnd() * 24 - 12, rnd() * 24 - 12, 0.3 + rnd() * 0.3])
      .filter(p => Math.hypot(p[0], p[1]) > 2.5);
    const env = solid((x, z, r) => posts.some(p => Math.hypot(x - p[0], z - p[1]) < r + p[2]));
    const car = make(), steer = rnd() * 1.6 - 0.8;
    for (let i = 0; i < 300; i++) sim.step(car, { drive: true, steer }, env, 1 / 60);
    for (let i = 0; i < 60; i++) sim.step(car, { brake: true }, env, 1 / 60);
    const before = car.travelled;
    for (let i = 0; i < 90; i++) sim.step(car, { reverse: true }, env, 1 / 60);
    assert.ok(car.travelled - before > 0.6, `trial ${t}: backed only ${car.travelled - before}`);
  }
});

test('threading, the cart walks the exact line the animal did, round a one-tile corner', () => {
  const s = make(), walked = [];
  let worst = 0;
  for (let i = 0; i < 300; i++) {
    sim.step(s, { drive: true, tip: true, steer: i > 90 && i < 105 ? 1 : 0 }, solid(() => false), 1 / 60);
    walked.push([s.x + Math.cos(s.heading) * defs.wagon.hitchToAnimal, s.z + Math.sin(s.heading) * defs.wagon.hitchToAnimal]);
    if (i < 90 || Math.abs(s.roll) < 1) continue;
    const axle = [s.x - Math.cos(s.wagonHeading) * defs.wagon.hitchToAxle, s.z - Math.sin(s.wagonHeading) * defs.wagon.hitchToAxle];
    worst = Math.max(worst, Math.min(...walked.map(p => Math.hypot(p[0] - axle[0], p[1] - axle[1]))));
  }
  assert.ok(worst < 0.25, `cart strayed ${worst.toFixed(2)} from the line`);
});

test('it moves every frame at any frame rate, and ends up in the same place', () => {
  const ends = [30, 60, 144].map(hz => {
    const s = make();
    for (let i = 0; i < hz * 2; i++) {
      const before = s.x;
      sim.step(s, drive, open, 1 / hz);
      assert.ok(s.x > before, `stood still on a frame at ${hz} Hz`);
    }
    return s.x;
  });
  assert.ok(Math.max(...ends) - Math.min(...ends) < 0.15, String(ends));
});

test('a detour comes back to the course, without the heading ever snapping', () => {
  const env = solid((x, z, r) => Math.hypot(x - 8, z - 0.2) < r + 0.3);
  const s = make();
  let last = s.heading, jump = 0;
  for (let i = 0; i < 420; i++) {
    sim.step(s, { drive: true, course: 0, hands: false }, env, 1 / 60);
    jump = Math.max(jump, Math.abs(s.heading - last));
    last = s.heading;
  }
  assert.ok(s.x > 12 && Math.abs(s.heading) < 0.05, `x ${s.x}, heading ${s.heading}`);
  assert.ok(jump < 0.2, `snapped ${jump}`);
});


test('the map edge is never crossed, jumping, squeezing or walking out included', () => {
  const sealed = x => x > 6;
  // Everything is "blocked", so the walking-out exemption is wide open; the edge still holds.
  for (const blocked of [() => false, () => true]) {
    const env = { blocked, onRoad: () => true, sealed: (x, z, r) => sealed(x + r) };
    const s = make();
    for (let i = 0; i < 600; i++) sim.step(s, { drive: true, jump: i % 90 === 0 }, env, 1 / 60);
    const head = sim.circles(defs.wagon, s.x, s.z, s.heading, s.wagonHeading)[0];
    assert.ok(head.x + head.r <= 6 + 1e-6, `crossed to ${head.x + head.r}`);
  }
});

// The workshop is a separate main-branch module; both assets must be loaded by the real game entry point.
test('wagon workshop startup assets survive feature-branch integration', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname,'../docs/index.html'),'utf8');
  assert.match(html, /href="wagon-workshop\.css\?v=[^"]+"/);
  const workshop = html.search(/src="js\/vehicles\/wagon-workshop\.js\?v=[^"]+"/);
  const game = html.search(/src="game\.js\?v=[^"]+"/);
  assert.ok(workshop >= 0 && game > workshop, 'workshop runtime is loaded before game initialization');
});

// Actual square tile footprint (the game's canOccupyAt), not a circle against the tile.
function squareWoods(tiles) {
  return { blocked: (x, z, r) => tiles.some(([c, t]) => x + r > c && x - r < c + 1 && z + r > t && z - r < t + 1),
    wall: (c, t) => tiles.some(([x, z]) => x === c && z === t), ground: () => 0, onRoad: () => false };
}

test('the longer new chassis cannot leave the animal stuck while the rear is still tipped', () => {
  const env = squareWoods([[8, -1], [8, 1], [11, 1], [12, -1]]);
  // Old 1.9-tail wagon cleared this at the old draft settings. Extending the probe to 2.15
  // kept it rolled, disabled the animal's steering, and left it stuck at x=11.24.
  for (const draft of [defs.drafts.uumkaoii, defs.draftFor('ordinary')]) {
    for (const speed of [238 / 55 * 0.6, defs.wagon.cruiseSpeed, 238 / 55 * 1.32]) {
      const s = sim.create(0, 0.51, -0.11, defs.wagon, draft);
      let roll = 0;
      for (let i = 0; i < 720; i++) {
        sim.step(s, { drive: i === 0, course: -0.11, hands: false, cruiseSpeed: speed }, env, 1 / 60);
        roll = Math.max(roll, Math.abs(s.roll));
      }
      assert.ok(s.x > 16 && roll > 1.4 && Math.abs(s.roll) < 0.05, `speed ${speed}: x=${s.x}, roll=${roll}`);
    }
  }
});

test('stock neutral draft gets through the gap the old species handling used to find, reins held or released', () => {
  const env = squareWoods([[5, 0], [6, 2], [8, 0], [12, 1], [12, 3]]);
  const course = 0.03;
  for (const held of [false, true]) for (const speed of [238 / 55 * 0.6, defs.wagon.cruiseSpeed, 238 / 55 * 1.32]) {
    const s = sim.create(0, 0.7, course, defs.wagon, defs.draftFor('ordinary'));
    let roll = 0;
    for (let i = 0; i < 720; i++) {
      const input = held ? sim.courseReins(s, course, course, { drive: true, cruiseSpeed: speed })
        : { drive: i === 0, course, hands: false, cruiseSpeed: speed };
      sim.step(s, input, env, 1 / 60);
      roll = Math.max(roll, Math.abs(s.roll));
    }
    assert.ok(s.x > 16 && roll > 1.4 && s.bumps === 0, `held ${held}, speed ${speed}: x=${s.x}, roll=${roll}, bumps=${s.bumps}`);
  }
});

test('holding a bearing through a squeeze does not fight the AI, but a new direction takes over', () => {
  const s = make();
  s.threading = true;
  s.heading = 0.6;
  assert.deepEqual(sim.courseReins(s, 0, 0, {}), { course: 0, hands: false, steer: 0 });
  assert.deepEqual(sim.courseReins(s, 1.5, 0, {}), { course: 1.5, steer: 1 });
});

test('a gap hidden behind another obstacle does not trap the animal trying to line up', () => {
  const env = squareWoods([[5, 0], [8, -1], [8, 1]]);
  const s = sim.create(0, 0.09, 0.12, defs.wagon, defs.draftFor('ordinary'));
  run(s, { drive: true, course: 0.12, hands: false }, env, 12);
  assert.ok(s.x > 16 && s.bumps === 0, `x=${s.x}, bumps=${s.bumps}`);
});

test('a narrow pocket with a wall at its far end is not a passage', () => {
  const env = squareWoods([[5, -1], [5, 1], [6, 0]]);
  const s = sim.create(0, 0.5, 0, defs.wagon, defs.draftFor('ordinary'));
  let pocket = false;
  for (let i = 0; i < 720; i++) {
    sim.step(s, { drive: true, course: 0, hands: false }, env, 1 / 60);
    pocket ||= s.rail?.entry === 5 && s.rail?.centre === 0.5;
  }
  assert.equal(pocket, false, 'do not capture the blind pocket');
  assert.ok(s.x > 16, `detoured to x=${s.x}`);
});

test('corner recovery lets the animal thread a narrow side route, even without a tile gap', () => {
  const env = squareWoods([[5, -3], [7, -1], [7, 2]]);
  const s = sim.create(0, -0.39, -0.21, defs.wagon, defs.draftFor('ordinary'));
  run(s, { drive: true, course: -0.21, hands: false }, env, 12);
  assert.ok(s.x > 16 && Math.abs(s.roll) < 0.05, `x=${s.x}, roll=${s.roll}`);
});

test('jump, reverse and a hard rein pull release the active gap rail immediately', () => {
  const env = squareWoods([[7, -1], [7, 1]]);
  for (const action of ['jump', 'reverse', 'steer']) {
    const s = sim.create(0, 0.3, 0, defs.wagon, defs.draftFor('ordinary'));
    for (let i = 0; i < 240 && !s.rail; i++) sim.step(s, { drive: true, course: 0, hands: false }, env, 1 / 60);
    assert.ok(s.rail, 'already aligned to a gap');
    if (action === 'jump') {
      sim.step(s, { jump: true }, env, 1 / 60);
      assert.ok(s.air);
      sim.step(s, {}, env, 1 / 60);
    } else if (action === 'reverse') {
      run(s, { brake: true }, env, 1);
      sim.step(s, { reverse: true }, env, 1 / 60);
    } else sim.step(s, { drive: true, steer: 1 }, env, 1 / 60);
    assert.equal(s.rail, null, action);
  }
});
