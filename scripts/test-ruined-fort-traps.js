// Fort beast traps: clear of fittings, caught once, jumpable, saved as sprung.
const assert = require('assert');
const path = require('path');
const load = name => require(path.join(__dirname, '..', 'docs', 'js', name));
load('ruined-fort-traps.js');
const traps = globalThis.RuinedFortTraps;

const open = new Set();
for (let c = 0; c < 20; c++) for (let r = 0; r < 4; r++) open.add(c + ',' + r);
const passages = [...open].map(k => k.split(',').map(Number));
const spots = traps.pickSpots(open, [[2, 2], [12, 2]], passages, () => 0.4, 5);
assert.equal(spots.length, 5);
assert(spots.slice(0, 2).every(([c, r], i) => Math.abs(c - [2, 12][i]) + Math.abs(r - 2) === 1), 'one beside each hidden chest');
for (const [i, a] of spots.entries()) for (const b of spots.slice(i + 1)) assert(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) >= 3, 'spread out');

const hurt = [], locks = [];
const player = { x: 0, y: 0, health: 100 };
const bandit = { x: 9999, y: 9999, health: 50, areaId: 'fort' };
globalThis.CharacterActionLocks = { acquire: o => locks.push(o) };
traps.init({ TILE: 10, getPlayer: () => player, hostileObjects: new Set([bandit]), companions: () => [],
  damagePlayer: n => hurt.push(['player', n]), damageCreature: (c, n) => hurt.push(['bandit', n]) });
let sprung = 0;
traps.build({}, {}, 'fort', [{ col: 1, row: 1, floorY: 0, spring: () => sprung++ }, { col: 5, row: 1, floorY: 0, spring: () => sprung++ }]);
Object.assign(player, { x: 15, y: 15, _freeJump: { phase: 'air' } });
traps.tick('fort', 0.1);
assert.equal(sprung, 0, 'jumping clears it');
player._freeJump = null;
traps.tick('fort', 0.1); traps.tick('fort', 0.1);
assert.equal(sprung, 1, 'snaps once');
assert.equal(locks[0].timeoutMs, 2000, 'held for two seconds');
Object.assign(bandit, { x: 55, y: 15 });
traps.tick('fort', 0.1);
assert.equal(bandit._battleTrapHeld, true, 'bandits can be lured in');
for (let i = 0; i < 21; i++) traps.tick('fort', 0.1);
assert.equal(bandit._battleTrapHeld, false, 'and let go');
assert.deepStrictEqual(hurt.map(h => h[0]), ['player', 'bandit']);
console.log('ruined fort traps OK');
