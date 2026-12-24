#!/usr/bin/env node
'use strict';
// The town ground must really rise under its buildings. config.js raises it
// from a setter on window.TownZoneBuildings; js/building-grass-suppression.js
// installs its own setter afterwards and must chain that one, not drop it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = { TerrainPreview: { sampleVisualHeight: () => 2 }, THREE: { Matrix4: class {}, Vector3: class {} } };
Object.assign(window, { window, self: window, console, document: {}, location: { href: 'https://game.test/' }, URL, setTimeout, clearTimeout });
const context = vm.createContext(window);
for (const file of ['docs/config/config.js', 'docs/js/building-grass-suppression.js']) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });

const heights = new Float32Array(12); // Used to observe the lifted ground.
const position = { count: 12, getX: i => i, getZ: i => i, getY: i => heights[i], setY: (i, y) => { heights[i] = y; } };
const ground = {
  isMesh: true, visible: true, userData: {}, position: { x: 0, z: 0 }, material: { isMeshLambertMaterial: true, opacity: 1 },
  geometry: { getAttribute: () => position, boundingBox: { min: { x: 0, z: 0 }, max: { x: 11, z: 11 } } },
};
const scene = { children: [ground], userData: {}, add() {}, traverse(visit) { visit(ground); } };
let spawned = 0;
window.TownZoneBuildings = { init() {}, spawnTownBuildings() { spawned++; } };
window.TownZoneBuildings.init({ getTownScene: () => scene, getTownZone: () => ({ cols: 12, rows: 12, visualHeights: { '1,1': 3 }, buildings: [] }) });
window.TownZoneBuildings.spawnTownBuildings();
window.TownZoneBuildings.spawnTownBuildings();

assert.equal(spawned, 2);
assert(window.TownZoneBuildings.__hobunjiBuildingGrassPatched, 'grass suppression still patches the town');
assert([...heights].every(y => y === 2), 'the ground rises once to the authored height');
console.log('town ground follows its building mounds: passed');
