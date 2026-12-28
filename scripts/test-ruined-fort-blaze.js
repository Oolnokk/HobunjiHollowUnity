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

// A burning fort crackles from its nearest wall, quieter each day, until its zone is torn down.
{
  const source = fs.readFileSync(path.join(__dirname, '../docs/js/ruined-forts.js'), 'utf8');
  const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
  const sources = new Set();
  const root = { Music: {
    resolveFurnitureSfx: () => ({ url: 'fire.wav', rangeTiles: 6, volume: 0.65 }),
    registerFurnitureSfxSource: (area, x, z, sfx) => { const s = { area, x, z, ...sfx }; sources.add(s); return s; },
    unregisterFurnitureSfxSource: s => sources.delete(s),
  } };
  const player = { x: 20 * 32, y: 5 * 32 };
  const BLAZE_DAYS = vm.runInNewContext('(' + slice('const BLAZE_DAYS = ', 'const SENTRY_WEAPONS').replace('const BLAZE_DAYS = ', '').replace(/;\s*$/, '') + ')');
  const api = new Function('root', 'deps', slice('  // The fireplace\'s own loop', '  // Lights and feeds the blaze') + 'return { fireCrackle, followFire, douse };')(
    root, { TILE: 32, getPlayer: () => player });
  const entry = { zoneId: 'z', key: 'k', center: { x: 0, z: 0 }, firePoints: [{ x: 1, z: 1 }, { x: 12, z: 5 }] };
  entry.crackle = api.fireCrackle(entry, BLAZE_DAYS[0]);
  api.followFire(entry);
  assert.deepStrictEqual([entry.crackle.x, entry.crackle.z], [12, 5], 'heard from the nearest wall');
  assert(BLAZE_DAYS.every((d, i) => !i || (d.volume < BLAZE_DAYS[i - 1].volume && d.range < BLAZE_DAYS[i - 1].range)), 'quieter each day');
  api.douse(entry);
  assert.strictEqual(sources.size, 0, 'silenced with the blaze');
}
console.log('ok - fort fire crackles');
