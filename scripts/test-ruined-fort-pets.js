#!/usr/bin/env node
'use strict';
// A companion follows its owner onto a fort roof by the ladder, bites an enemy
// up there, and comes back down when the owner does (js/ruined-fort-pets.js).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const T = 55;
const tiles = new Map();
for (let x = 1; x < 6; x++) for (let z = 1; z < 6; z++) tiles.set(x + ',' + z, { run: 0, y: 4 });
const map = { key: 'k', x0: 0, z0: 0, elevationY: 0, tiles,
  links: [{ from: -1, to: 0, points: [{ x: 3.5, y: 0, z: 0.5 }, { x: 3.5, y: 4, z: 1.5 }] }] };
const hostiles = new Set();
const window = { RuinedForts: { petMap: () => map } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/ruined-fort-pets.js'), 'utf8'), { window, performance });
const pets = window.RuinedFortPets;
pets.init({ TILE: T, getCurrentArea: () => 'zone', hostileObjects: hostiles });

const owner = { x: 3.5 * T, y: 4.5 * T, _freeJump: {}, physicalFeetY: 4 };
const pet = { master: owner, stableRole: 'companion', x: 1.5 * T, y: 0.5 * T, facing: 0, attackCooldownT: 0,
  def: { chaseSpeed: 3 * T, attackRangePx: T, attackCooldownS: 1 } };
const walk = (c, x, y, speed, dt) => {
  const d = Math.hypot(x - c.x, y - c.y), s = Math.min(d, speed * dt);
  if (d) { c.x += (x - c.x) / d * s; c.y += (y - c.y) / d * s; }
  return d > 0;
};
let bites = 0;
const run = (master, target, seconds) => {
  for (let t = 0; t < seconds; t += 0.05) {
    pet.attackCooldownT -= 0.05;
    pets.drive(pet, master, target, 0.05, walk, () => bites++);
  }
};

assert(pets.involves(pet, owner), 'an owner on a roof takes over the pet');
run(owner, null, 8);
assert.strictEqual(pet._fortRoof.level, 0, 'climbed to the roof');
assert.strictEqual(pet.surfaceYOverride(), 4);
assert(Math.hypot(pet.x - owner.x, pet.y - owner.y) <= 1.3 * T, 'walked over to the owner');

// An enemy on the roof, shot by an owner who is down on the ground.
const enemy = { health: 10, areaId: 'zone', x: 1.5 * T, y: 1.5 * T, rampartPost: { surfaceY: 4 } };
hostiles.add(enemy);
pets.noteRangedHit(enemy, owner);
assert.strictEqual(pets.rangedFocus(pet), enemy);
const below = { x: 10 * T, y: 10 * T };
run(below, enemy, 5);
assert(bites > 1, 'bites the enemy it was sent after');

run(below, null, 10);
assert(!pet._fortRoof && !pet.surfaceYOverride, 'climbed down and released');
assert.strictEqual(pets.drive(pet, below, null, 0.05, walk, () => {}), null, 'ordinary following resumes on the ground');

run(owner, null, 8);
pet.x += 20 * T; // Whistled away: the roof must not hold on to it.
assert.strictEqual(pets.involves(pet, below), true, 'a recent shot still counts');
assert(!pet._fortRoof, 'recall drops the roof state');
console.log('ruined fort pets OK');
