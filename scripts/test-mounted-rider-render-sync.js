#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards the rider pin call after ordinary player smoothing.
const mountSource = fs.readFileSync('docs/js/mount-system.js', 'utf8'); // Guards steady-state carrier-authoritative positioning.
const pixelProbeSource = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Guards mobile-visible rider drift diagnostics.

assert.match(gameSource,
  /HOBUNJI_ATTACHMENT_RIG_MATH\?\.characterPosteriorY\(rec\.posteriorRule, modelHeight, playerToolBaseY\)/,
  'mounted riders must resolve posterior Y with the same floor-relative math as Shoulder Rig and procedural limbs');
assert.match(gameSource,
  /const smoothedY = playerMesh\.position\.y \+ \(targetY - playerMesh\.position\.y\) \* _playerMeshSmoothY;[\s\S]{0,900}Mounts\?\.pinMountedRiderMesh\(playerMesh, mountSeatLift\);/,
  'the rider is pinned after its ordinary independent render lerp');
const start = mountSource.indexOf('  function pinMountedRiderMesh(');
const end = mountSource.indexOf('  // Catch the mount up', start);
assert(start >= 0 && end > start, 'extract the production rider pin');
const player = {};
const carrier = { avatarRef: { group: { position: { x: 4, y: 2, z: 6 } } }, groundLift: 0.5 };
const mountRenderSync = {};
const ctx = {
  mountRideEntity: carrier, mountRideState: 'mounted', mountRenderSync, deps: { player },
  window: { HobunjiAnimalSubtleElevation: { totalLiftAt: () => 0.25 } },
};
const pin = vm.runInNewContext('(' + mountSource.slice(start, end).trim() + ')', ctx);
const pos = { x: -1, y: -1, z: -1, set(x,y,z) { Object.assign(this, {x,y,z}); } };
const rider = { position: pos };
const at = () => [pos.x, pos.y, pos.z];

assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3.25, 6], 'mounted rider follows final carrier position, floor-relative saddle lift and one pending terrain lift');
assert.equal(mountRenderSync.afterXzDriftTiles, 0);
ctx.mountRideState = 'climbLeap';
assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3.25, 6], 'climb leap retains the same saddle pin');
carrier._mountedTownSurfaceActive = true;
carrier._mountedTownSurfaceY = 1.75;
assert(pin(rider, 1.5));
assert.deepEqual(at(), [4, 3, 6], 'town deck is already physical, so pending terrain lift is not added');
assert.equal(player.physicalFeetY, 1.75, 'dismount and jump inherit the actual deck elevation');
ctx.mountRideState = 'none';
assert.equal(pin(rider, 1.5), false);
assert.equal(mountRenderSync.active, false);
assert.match(mountSource,
  /get renderSync\(\) \{ return \{ \.\.\.mountRenderSync \}; \}/,
  'mount render synchronization exposes a read-only diagnostic snapshot');
assert.match(pixelProbeSource, /Mount render sync: pre-pin XZ drift=/,
  'Pixel Probe includes mobile-visible mounted rider drift diagnostics');

console.log('mounted rider render sync checks passed');
