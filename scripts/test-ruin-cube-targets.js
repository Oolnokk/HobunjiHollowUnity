'use strict';
// js/ruin-cube-targets.js: a shot picks the one cube it reaches first, only a player's shot turns it,
// and a scatter volley cannot turn the same cube again.
const assert = require('node:assert/strict');
const Targets = require('../docs/js/ruin-cube-targets.js');

const v = (x, y, z) => ({ x, y, z });
const box = { minX:0, maxX:1, minY:0, maxY:1, minZ:0, maxZ:1 };
assert.equal(Targets.entry(v(-1, .5, .5), v(1, .5, .5), box), .5);
assert.equal(Targets.entry(v(-1, 2, .5), v(1, 2, .5), box), null);

let turns = 0;
const control = { object:{ traverse() {} }, rangedHit:() => { turns++; return true; } };
assert.equal(Targets.strike(control, { team:'enemy' }), false);
assert.equal(turns, 0, 'enemy projectiles leave puzzles alone');
assert.equal(Targets.strike(control, { team:'player' }), true);
const volley = { team:'player', attackOutcomeGroup:{} };
assert.equal(Targets.strike(control, volley), true);
assert.equal(Targets.strike(control, { ...volley }), false, 'later pellets of one volley do not turn it again');
assert.equal(turns, 2);

assert.equal(Targets.strength(-1), 0);
assert(Targets.strength(.2) > .5);
assert.equal(Targets.strength(Targets.PULSE_S), 0);
console.log('ruin cube target tests passed');
