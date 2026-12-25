#!/usr/bin/env node
'use strict';
// Enemies behind walls and closed doors count as off-screen for particles and
// the Quick Attack cue. Runs the shipped sight code with real line geometry.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  subVectors(a, b) { return this.set(a.x - b.x, a.y - b.y, a.z - b.z); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  multiplyScalar(k) { return this.set(this.x * k, this.y * k, this.z * k); }
}
class Raycaster {
  set(origin, direction) { this.origin = origin; this.direction = direction; Raycaster.rays++; }
  intersectObjects(walls, _deep, hits) { // Each wall is a plane x = wall.x spanning z0..z1 and 0..top.
    for (const wall of walls) {
      const t = (wall.x - this.origin.x) / this.direction.x;
      const z = this.origin.z + this.direction.z * t, y = this.origin.y + this.direction.y * t;
      if (t > this.near && t < this.far && z > wall.z0 && z < wall.z1 && y < wall.top) hits.push({ object: wall, distance: t });
    }
    return hits;
  }
}
Raycaster.rays = 0;
const THREE = { Vector3, Raycaster, Quaternion: class { setFromAxisAngle() { return this; } }, Matrix4: class {}, Box3: class {}, MathUtils: { degToRad: d => d * Math.PI / 180 } };

const TILE = 55;
let now = 1000, walls = [], camera = null, door = null, tree = false;
const at = (x, z) => ({ x: x * TILE, y: z * TILE, health: 10, areaId: 'room', __targetableHitbox() { return { center: new Vector3(this.x / TILE, 0.6, this.y / TILE) }; } });
const player = at(2, 5);
const window = {
  NearbyVolumeCollision: { segmentSightHit: () => (tree ? { t: 0.5, kind: 'tree' } : null) },
  InteriorDoorTiles: { blocksBox: (_a, x, _z, _r, _y, opaqueOnly) => !!door && !(opaqueOnly && door.jail) && x > 4 && x < 5 },
};
const context = { window, THREE, console, performance: { now: () => now } };
vm.runInNewContext(fs.readFileSync('docs/js/combat/ranged-weapons.js', 'utf8'), context);
const deps = { TILE, player, playerRadius: 15, hostileObjects: [], getCurrentArea: () => 'room', getSightOccluders: () => walls,
  worldSurfaceY: () => 0, canOccupyAt: () => true, getCameraPosition: () => camera };
window.RangedWeapons.init(deps);
const core = fs.readFileSync('docs/js/combat/combat-core.js', 'utf8');
const from = core.indexOf('  const COMBAT_VFX_RANGE_TILES'), to = core.indexOf('  function spawnMeleeTrail');
const particles = new Function('window', 'deps', core.slice(from, to) + 'return shouldPresentCombatVfx;')(window, deps);

const wall = { name: 'wall', x: 4.5, z0: 0, z1: 10, top: 2.6 };
const shown = (enemy = at(7, 5)) => { now += 1000; return particles(enemy); };
const eye = (x, y, z) => { camera = new Vector3(x, y, z); };

eye(0, 1.5, 5);
assert.equal(shown(), true, 'in the open');
walls = [wall];
assert.equal(shown(), false, 'behind a wall');
assert.equal(particles(player), true, 'the player\'s own effects always show');
eye(2, 9, 5);
assert.equal(shown(), true, 'a high camera that looks over the wall still sees them');
eye(0, 1.5, 5);
walls = [{ ...wall, top: 0.8 }];
assert.equal(shown(), true, 'a low wall leaves their head in view');
walls = [{ ...wall, z1: 4.7 }];
player.y = 4 * TILE; eye(0, 1.5, 3.9);
assert.equal(shown(), true, 'a shoulder past the corner is enough');
player.y = 5 * TILE;
walls = [{ ...wall, x: 1 }]; eye(0, 1.5, 5);
assert.equal(shown(), true, 'a camera caught behind a wall does not hide someone in front of the player');
walls = [];

door = { jail: false };
assert.equal(shown(), false, 'behind a closed door');
door = { jail: true };
assert.equal(shown(), true, 'jail bars can be seen through');
door = null;
assert.equal(shown(), true, 'the door opens');
tree = true;
assert.equal(shown(), true, 'a tree in between is not a wall');
tree = false;

// Asked many times a frame, answered from one check; a change shows up shortly after.
walls = [wall];
const enemy = at(7, 5);
now += 1000; Raycaster.rays = 0;
for (let i = 0; i < 50; i++) particles(enemy);
assert(Raycaster.rays <= 5, `${Raycaster.rays} rays for one enemy`);
walls = []; now += 200;
assert.equal(particles(enemy), true);
camera = null; walls = [wall];
assert.equal(shown(), false, 'without a camera the player\'s own view decides');
console.log('Hidden enemies: walls and closed doors hide them; corners, low walls, jail bars and trees do not.');
