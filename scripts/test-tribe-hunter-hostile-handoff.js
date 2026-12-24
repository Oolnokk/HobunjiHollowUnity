// A hostile tribe camp re-evaluates its hunters at 5 Hz; it must hand each one to
// the shared hostile loop once, not fight that loop's chase/return decisions.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '../docs/js/porakaneki-camps-runtime.js'), 'utf8');
const start = source.indexOf('function makeHostile(entity)');
const end = source.indexOf('function campProvoked(', start);
assert(start >= 0 && end > start);
const sandbox = { combatDeps: { TILE: 64 }, num: (v, d) => Number.isFinite(Number(v)) ? Number(v) : d };
vm.createContext(sandbox);
vm.runInContext(source.slice(start, end) + '\nglobalThis.makeHostile = makeHostile;', sandbox);

const hunter = { health: 30, x: 100, y: 200, homeX: 2000, homeY: 2000, state: 'return', _porakanekiPlannerControlled: true, def: {} };
sandbox.makeHostile(hunter);
assert.equal(hunter.state, 'chase');
assert.deepEqual([hunter.homeX, hunter.homeY], [100, 200], 'the leash anchors where the fight starts, not at the planner destination');

for (const state of ['return', 'searching', 'idle']) {
  hunter.state = state;
  sandbox.makeHostile(hunter);
  assert.equal(hunter.state, state, 'later planner ticks leave the hostile loop\'s ' + state + ' decision alone');
}
console.log('tribe hunter hostile handoff: ok');
