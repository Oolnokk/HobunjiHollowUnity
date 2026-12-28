#!/usr/bin/env node
'use strict';
// A burning parapet's flames rise straight up in world space, however the wall under them tips.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
const sandbox = { window, console, self: window, performance, setTimeout, clearTimeout };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
const run = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8'), sandbox);
run('vendor/three/three.global.min.js');
const THREE = window.THREE || sandbox.THREE;
sandbox.THREE = window.THREE = THREE;
run('js/authored-furniture-runtime.js');

const parent = new THREE.Group();
const origins = [{ x: 0, y: 2, z: 0 }, { x: 1, y: 2.4, z: 0 }]; // A tipped wall top.
const emitter = { speed: 2.8, spread: 1.2, lifetime: 0.72, gravity: -0.05, size: 0.76, radius: 0.5 };
const field = window.AuthoredFurniture.createGpuEmitterField(parent, emitter, origins, 40);
parent.updateMatrixWorld(true);
assert.deepStrictEqual(field.points.matrixWorld.elements.slice(), new THREE.Matrix4().elements.slice(), 'the field is not tipped');
const velocity = field.points.geometry.getAttribute('fireVelocity');
assert.strictEqual(velocity.count, 80);
for (let i = 0; i < velocity.count; i++) {
  assert(velocity.getY(i) >= 2.2 && Math.abs(velocity.getX(i)) <= 0.6 && Math.abs(velocity.getZ(i)) <= 0.6, `particle ${i} rises`);
}
const mean = axis => Array.from({ length: velocity.count }, (_, i) => velocity[axis](i)).reduce((a, b) => a + b) / velocity.count;
assert(Math.abs(mean('getX')) < 0.3 && Math.abs(mean('getZ')) < 0.3, 'no shared lean');
console.log('ok - fort flames rise straight up');
