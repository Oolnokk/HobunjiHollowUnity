#!/usr/bin/env node
// building-grass-suppression.js must chain, not replace, an accessor already
// waiting on a global: config.js's town-floor lift hangs off TownZoneBuildings.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
let seen;
Object.defineProperty(window, 'TownZoneBuildings', {
  configurable: true, enumerable: true,
  get() { return seen; },
  set(value) { value.firstHook = true; seen = value; },
});
const THREE = { Matrix4: class {}, Vector3: class {} }; // Only constructed at module load here.
const context = vm.createContext({ window, THREE, console, setTimeout, clearTimeout });
context.self = context.globalThis = window;
window.window = window;
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs/js/building-grass-suppression.js'), 'utf8'), context);

window.TownZoneBuildings = { init() {}, spawnTownBuildings() {}, spawnZoneBuildings() {} };
assert.equal(window.TownZoneBuildings.firstHook, true, 'the earlier hook still runs');
assert.equal(window.TownZoneBuildings.__hobunjiBuildingGrassPatched, true, 'grass suppression still installs');
console.log('town floor hook chaining test passed');
