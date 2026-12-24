// Attack windups drift a quarter tile toward the camera (docs/js/combat/windup-recoil.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let now = 0;
const window = { ResourceSystem: { movementClockSeconds: () => now } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/combat/windup-recoil.js'), 'utf8'), { window });
const Recoil = window.WindupRecoil;
const player = { health: 10, angle: -Math.PI / 2 }; // Facing -y, away from a camera on +y.
const camera = { matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0.6, 0.8, 0] } };
Recoil.init({ getCamera: () => camera, getPlayer: () => player, tile: 64 });

function run(entity, voluntaryY) {
  Recoil.begin(entity, { durationS: 0.3 });
  let total = 0;
  for (let i = 0; i < 30; i++) { now += 1 / 60; total += Recoil.step(entity, 0, voluntaryY, 1 / 60)?.y || 0; }
  return total;
}

assert(Math.abs(run(player, 0) - 16) < 1e-6, 'a full windup drifts a quarter tile toward the camera');
assert(Math.abs(Recoil.reachBonusPx(player) - 16) < 1e-6, 'ground lost away from the target is added to reach');
assert(Math.abs(Recoil.takeForLunge(player) - 16) < 1e-6 && Recoil.reachBonusPx(player) === 0, 'a lunge takes it back once');
const slowed = run(player, -0.5); // Walking away from the camera, slower than the drift.
assert(slowed > 0 && slowed <= 30 * 0.5, 'forward walking is slowed, never reversed');
player.angle = Math.PI / 2; // Facing the camera: the drift closes distance, so no bonus.
run(player, 0);
assert.strictEqual(Recoil.reachBonusPx(player), 0);

Recoil.begin(player, { durationS: 0.3 });
now += 0.15;
assert.strictEqual(Recoil.footwork(player).steps, 2, 'a 0.3 s windup backs up in 0.15 s: two quick steps');
assert(Math.abs(Recoil.footwork(player).progress - 1) < 1e-9, 'the last broad step completes with the windup');
now += 0.45;
assert.strictEqual(Recoil.footwork(player), null, 'and is released after the strike');
for (const [durationS, steps] of [[0.16, 1], [0.5, 3], [1.5, 3]]) {
  Recoil.begin(player, { durationS });
  assert.strictEqual(Recoil.footwork(player).steps, steps);
}

let alive = true;
Recoil.begin(player, { durationS: 0.3, live: () => alive });
alive = false;
assert.strictEqual(Recoil.pending(player), false, 'a cancelled windup stops drifting');
console.log('windup recoil: OK');
