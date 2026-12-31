'use strict';
// Involuntary dismount (tzatzul grab, death) releases ride state in place so
// camera framing derived from it (FOV kick, target) returns to normal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const window = {};
  const context = vm.createContext({ window, performance, structuredClone, setTimeout, clearTimeout });
  const source = read('docs/js/mount-system.js');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,
    'window.attachTestRide = (d, state, entity) => { deps = d; mountRideState = state; mountRideEntity = entity; mountRushFovDeg = 6; };\n})();'), context);
  const player = { x: 100, y: 100, health: 50 };
  const mount = { x: 100, y: 100, health: 50, facing: 0 };
  const despawned = [];
  window.attachTestRide({
    player, TILE: 64, companionObjects: new Set([mount]),
    despawnCreature: m => despawned.push(m),
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  }, 'mounted', mount);
  return { api: window.Mounts, player, mount, despawned };
}

test('forceDismount releases a mounted rider in place and rushes the mount out', () => {
  const w = setup();
  assert.equal(w.api.rideState, 'mounted');
  assert.equal(w.api.cameraFovKickDeg, 6);
  assert.equal(w.api.forceDismount(), true);
  assert.equal(w.api.rideState, 'rushingOut', 'mount leaves like a dismissal, rider not lerped down');
  assert.equal(w.api.cameraFovKickDeg, 0, 'mounted FOV kick released');
  assert.equal(w.player.x, 100, 'rider position untouched (talons own it)');
  assert.equal(w.despawned.length, 0, 'live mount is not despawned in place');
});

test('forceDismount with no mount out is a no-op', () => {
  const w = setup();
  w.api.forceDismount();
  // Rushing out still counts as a ride to release; a second call settles it.
  assert.equal(w.api.forceDismount(), true);
});
