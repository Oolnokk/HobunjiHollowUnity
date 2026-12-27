'use strict';
// Test helper: mounts the real RangedWeapons thrown-flight API (real three.js) on a test's window.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

module.exports = function loadThrownFlight(window, deps = {}) {
  const stubs = window.RangedWeapons; // A test's own stubbed methods win over the real module's.
  const context = vm.createContext({ console, performance, window });
  context.self = context;
  vm.runInContext(read('docs/vendor/three/three.global.min.js'), context);
  context.THREE = context.THREE || window.THREE;
  vm.runInContext(read('docs/js/combat/ranged-weapons.js'), context, { filename: 'ranged-weapons.js' });
  window.RangedWeapons.init({
    TILE: 64, player: {}, hostileObjects: [], players: [], companionObjects: [],
    getCurrentArea: () => 'test', getActiveScene: () => null, worldSurfaceY: () => 0, canOccupyAt: () => true,
    ...deps,
  });
  return Object.assign(window.RangedWeapons, stubs);
};
