// The farm teleport's indoor placement (FarmhouseLoginSpawn.standBesideBed).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/farmhouse-login-spawn.js'), 'utf8'), { window });
const { standBesideBed } = window.FarmhouseLoginSpawn;

function run(furniture, blocked = () => false) {
  const player = { x: 90, y: 90, angle: 0 };
  const placed = standBesideBed({
    player, TILE: 1, furniture,
    footprint: () => ({ fw: 1, fd: 2 }),
    sameRoom: (bed, c, r) => c >= 0 && c < 8 && r >= 0 && r < 8,
    canStandAt: (x, y) => !blocked(Math.floor(x), Math.floor(y)),
  });
  return { placed, player };
}

const starter = { id: 'decor_starter_bed', key: 'basicBed', area: 'interior', col: 1, row: 1 };
const double = { id: 'decor_double', key: 'doubleBed', area: 'interior', col: 5, row: 5 };
const nextTo = (player, bed) => Math.hypot(player.x - (bed.col + 0.5), player.y - (bed.row + 1)) < 1.6;

let result = run([starter]);
assert(result.placed && nextTo(result.player, starter), 'stands next to the starter bed');
assert(result.player.x > starter.col + 1, 'keeps open room behind the player for the chase camera');
assert(Math.abs(result.player.angle - Math.atan2(starter.row + 1 - result.player.y, starter.col + 0.5 - result.player.x)) < 1e-9, 'faces the bed');

assert(nextTo(run([starter, double]).player, double), 'the household double bed wins');
assert(nextTo(run([starter, double], c => c >= 4).player, starter), 'a walled-in bed falls through to the next one');

result = run([{ ...starter, area: 'farm' }]);
assert(!result.placed && result.player.x === 90, 'no indoor bed leaves the player at the door');
console.log('farm teleport bedside: ok');
