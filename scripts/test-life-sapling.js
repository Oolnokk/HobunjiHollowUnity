#!/usr/bin/env node
'use strict';
// Life Sapling: every fort and tower gets one, and a grown sapling attunes the
// player and wakes them beside it, only while its own scene is running.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = { __hobunjiPlayerProfile: { worldId: 'w1' } };
const load = (file, extra = {}) => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8'),
  { window, console, performance, ...extra });
for (const file of ['ruined-fort-damage.js', 'ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-fort-furnishing.js', 'ruined-fort-loot.js', 'ruined-forts.js']) load(file);

for (let n = 1; n <= 60; n++) for (const tower of ['', 'tower-']) {
  const mapId = `map_i_fort_${tower}${(n * 7919 + 5).toString(36)}`;
  const saplings = window.RuinedForts._test.furnitureFor(mapId).filter(p => p.itemKey === 'lifeSaplingFurniture');
  assert.strictEqual(saplings.length, 1, `${mapId}: expected one Life Sapling, got ${saplings.length}`);
}

class Node3 {
  constructor() { this.children = []; this.parent = null; this.userData = {}; this.layers = { enable() {} };
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } }; this.scale = { set() {} }; }
  remove(node) { this.children = this.children.filter(n => n !== node); node.parent = null; }
  add(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  getWorldPosition(out) { Object.assign(out, { x: this.position.x, y: this.position.y, z: this.position.z }); return out; }
}
window.THREE = {
  Group: Node3,
  Mesh: class extends Node3 { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } },
  SphereGeometry: class { addEventListener(type, fn) { this[type] = fn; } dispose() { this.dispose_?.(); } },
  MeshBasicMaterial: class {},
  Vector3: class {},
};
load('life-sapling.js');
const sapling = window.LifeSapling;

const scene = new Node3(), elsewhere = new Node3();
const player = { x: 0, y: 0, maxHealth: 100, health: 0, maxStamina: 80, stamina: 0 };
let current = scene, area = 'map_western_slope'; // Outdoors: radius rule.
sapling.init({ tileSize: 64, getPlayer: () => player, getCurrentArea: () => area, getScene: () => current });

const group = sapling.build();
group.position.set(5.5, 0, 5.5);
scene.add(group);
group.userData.lifeSaplingInstance.state = 'ready'; // Growth itself needs the real renderer.

assert.strictEqual(sapling.tryRespawn(), false, 'no respawn before attuning');
player.x = 12 * 64; player.y = 5.5 * 64;
sapling._test.tick(0.016);
assert.strictEqual(sapling.respawnPoint(area), null, 'too far to attune');
player.x = 5.5 * 64; player.y = 6.4 * 64;
sapling._test.tick(0.016);
assert.ok(sapling.respawnPoint(area), 'attunes when close');
assert.strictEqual(sapling.respawnPoint('farm'), null, 'only answers its own map');
current = elsewhere;
assert.strictEqual(sapling.respawnPoint(area), null, 'ignored while its scene is not running');
current = scene;

player.x = 0; player.y = 0;
assert.strictEqual(sapling.tryRespawn(), true);
assert.deepStrictEqual([player.x, player.y, player.health, player.stamina], [5.5 * 64, 6.4 * 64, 50, 80]);

sapling.remove(group);
assert.strictEqual(sapling.tryRespawn(), false, 'a removed sapling is forgotten');

const beside = sapling.place({ attunes: false, isLive: () => true, getPosition: () => ({ x: 0, z: 0 }), getY: () => 0 });
beside.userData.lifeSaplingInstance.state = 'ready';
player.x = 0; player.y = 0;
sapling._test.tick(0.016);
assert.strictEqual(sapling.respawnPoint(area), null, 'a ruin sapling leaves respawning to its checkpoint flame');
// In a fort the sapling's room activates it, and the wake-up spot is beside it.
const site = window.RuinedForts.saplingSite;
const mapId = 'map_i_fort_abc';
const piece = window.RuinedForts._test.furnitureFor(mapId).find(p => p.itemKey === 'lifeSaplingFurniture');
const found = site(mapId, piece.col + 0.5, piece.row + 0.5);
assert.ok(found?.stand && found.contains(found.stand.x, found.stand.z), 'wake-up spot is in the sapling room');
assert.ok(found.contains(9.5, 23.5) === (piece.row >= 19), 'stepping in at the front door counts as entering the entry hall');
const taken = window.RuinedFortFurnishing.tilesOf(piece).map(String);
assert.ok(!taken.includes(String([Math.floor(found.stand.x), Math.floor(found.stand.z)])), 'not inside the sapling');
// Two tiles, trunk tile against a room wall, bowl out in the room wherever that fits.
let inward = 0, total = 0;
for (let n = 1; n <= 300; n++) for (const tower of ['', 'tower-']) {
  const id = `map_i_fort_${tower}${(n * 7919 + 5).toString(36)}`;
  const tree = window.RuinedForts._test.furnitureFor(id).find(p => p.itemKey === 'lifeSaplingFurniture');
  const tiles = window.RuinedFortFurnishing.tilesOf(tree);
  assert.strictEqual(tiles.length, 2, `${id}: two tiles`);
  const a = tree.rotY * Math.PI / 180, dir = [Math.round(Math.sin(a)), Math.round(Math.cos(a))];
  const trunk = tiles.slice().sort((p, q) => (p[0] - q[0]) * dir[0] + (p[1] - q[1]) * dir[1])[0];
  const interior = window.RuinedForts._test[tower ? 'TOWER_INTERIOR' : 'INTERIOR'];
  const [x0, y0, x1, y1] = interior.rooms.find(([ax, ay, bx, by]) => trunk[0] >= ax && trunk[0] <= bx && trunk[1] >= ay && trunk[1] <= by);
  const walls = [trunk[0] === x0 && [1, 0], trunk[0] === x1 && [-1, 0], trunk[1] === y0 && [0, 1], trunk[1] === y1 && [0, -1]].filter(Boolean);
  assert.ok(walls.length, `${id}: trunk tile against a wall`);
  total++;
  if (walls.some(([x, z]) => x === dir[0] && z === dir[1])) inward++;
}
assert.strictEqual(inward, total, 'the bowl always reaches into the room');
for (let n = 1; n <= 300; n++) for (const [prefix, spot] of [['', [11, 19]], ['tower-', [7, 8]]]) {
  const tree = window.RuinedForts._test.furnitureFor(`map_i_fort_${prefix}${(n * 7919 + 5).toString(36)}`).find(p => p.itemKey === 'lifeSaplingFurniture');
  assert.deepStrictEqual([tree.col, tree.row, tree.rotY], [...spot, 0], 'always in the same corner');
}

window.RuinedForts.saplingSite = () => ({ contains: (x, z) => x < 20, stand: { x: 6.5, z: 5.5 } });
const roomSapling = sapling.build();
roomSapling.position.set(5.5, 0, 5.5);
scene.add(roomSapling);
roomSapling.userData.lifeSaplingInstance.state = 'ready';
player.x = 25 * 64; player.y = 5.5 * 64;
sapling._test.tick(0.016);
assert.strictEqual(sapling.respawnPoint(area), null, 'outside the room');
player.x = 18 * 64;
sapling._test.tick(0.016);
assert.strictEqual(sapling.respawnPoint(area).x, 6.5, 'entering the room activates it from across the floor');
console.log('life sapling test passed');
