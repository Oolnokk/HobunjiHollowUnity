#!/usr/bin/env node
'use strict';
// Runs the real shattercasks.js: casks and witch-bombs hurt the walking companion; other blasts and mounts are left alone.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, 'docs', f), 'utf8');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  lerpVectors(a,b,t) { return this.set(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  addScaledVector(v, k) { this.x += v.x * k; this.y += v.y * k; this.z += v.z * k; return this; }
  setScalar(k) { return this.set(k, k, k); }
  multiply(v) { return this.set(this.x * v.x, this.y * v.y, this.z * v.z); }
  multiplyScalar(k) { this.x *= k; this.y *= k; this.z *= k; return this; }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSq()); }
  normalize() { return this.multiplyScalar(1 / (this.length() || 1)); }
  crossVectors(a, b) { return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
class Quaternion { setFromUnitVectors() { return this; } setFromEuler() { return this; } multiply() { return this; } copy() { return this; } identity() { return this; } clone() { return new Quaternion(); } }
class Node {
  constructor() { this.quaternion = new Quaternion(); this.children = []; this.position = new Vector3(); this.scale = new Vector3(1, 1, 1); this.rotation = new Vector3(); this.userData = {}; this.parent = null; this.isObject3D = true; }
  add(o) { this.children.push(o); o.parent = this; }
  remove(o) { this.children = this.children.filter(c => c !== o); o.parent = null; }
  traverse(cb) { cb(this); for (const c of this.children) c.traverse(cb); }
  updateWorldMatrix() {}
  updateMatrix() {this.matrix={};} // Witch-bomb particle instances use the real Three.js updateMatrix contract.
  setMatrixAt() {}
  getWorldPosition(target) { return target.copy(this.position); }
  getWorldQuaternion(target) { return target; }
  getWorldScale(target) { return target.set(1, 1, 1); }
}
class Mesh extends Node { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isMesh = true; } }
class InstancedMesh extends Mesh {constructor(geometry,material,count){super(geometry,material);this.count=count;this.instanceMatrix={needsUpdate:false};}} // Explosion now uses the real instanced particle path.
class Geometry { dispose() {} }
class Material { constructor(o) { Object.assign(this, o); } clone() { return new Material({ ...this }); } dispose() {} }
class Raycaster { constructor() { this.near = 0; this.far = Infinity; this.ray = { origin: new Vector3(), direction: new Vector3() }; } intersectObjects() { return []; } }
const THREE = { MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  Euler: class {}, Color: class { lerp() { return this; } }, Quaternion, Group: Node, Mesh, SkinnedMesh: Mesh, InstancedMesh, Object3D: Node, Vector3, Raycaster, RingGeometry: Geometry,
  TetrahedronGeometry: Geometry, SphereGeometry: Geometry, ConeGeometry: Geometry, CylinderGeometry: Geometry, DodecahedronGeometry: Geometry,
  MeshBasicMaterial: Material, MeshLambertMaterial: Material, DoubleSide: 2, AdditiveBlending: 3, TextureLoader: class { load() { return { dispose() {} }; } } };


const area = 'map_i_ballistic_test';
const scene = new Node();
const tiles = Array.from({ length: 24 }, () => Array.from({ length: 24 }, () => ({ type: 'grass' })));
const player = { x: 3.5 * 64, y: 4.5 * 64, angle: 0, health: 100, id: 'player' };
const toasts = [];
// Ground is flat at 0, except a raised step (top at 1.0) for x >= 14: a launched burden must land on it.
const deps = { TILE: 64, player, inventory: {}, TileType: { GRASS: 'grass' }, getCurrentArea: () => area, getActiveScene: () => scene, worldSurfaceY: () => 0,
  getGroundYAtWorld: (x, z) => (x >= 14 ? 1.0 : 0), hostileObjects: new Set(), getPlayerMeleeAimPitch: () => 0, clearVegetationInAttackCone: () => 0, damagePlayer() {}, showToast: m => toasts.push(m) };
let collider = null;
const game = {
  console, THREE, performance, localStorage: { getItem: () => null, setItem() {} }, __hobunjiPlayerProfile: { worldId: 'regression' },
  Combat: { deps, init() {}, update() {}, beginStagedAction: o => o, spawnMeleeTrail() {}, meleeColliderVolume: () => collider },
  GridTileAccessors: { getActiveScene: () => scene, getActiveGrid: () => tiles, getCurrentArea: () => area },
  AuthoredFurniture: { load: async () => null, buildGroup: () => null }, DevSpawner: { init() {} }, ResourceSystem: { spendFooting() {} },
  AudioSystem: { playWeaponHitSfx() {}, playObjectSfxKey() {} }, __farmLog() {},
};
game.window = game;
vm.createContext(game);
for (const f of ['js/world-action-input-claims.js', 'js/world-events.js', 'js/targetables.js', 'js/shattercasks.js']) vm.runInContext(read(f), game, { filename: f });
const { Shattercasks: Sh, WorldEvents } = game;

function burden(id, at, extra = {}) {
  const group = new Node(); group.position.set(at.x, at.y, at.z);
  return Sh.registerHangingBurden({ id, mapId: area, scene, group, kind: 'ballisticTest', hanging: false, data: {}, ...extra });
}
const tick = (seconds, dt = 0.05) => { for (let i = 0; i < Math.round(seconds / dt); i++) Sh.tick(dt); };

tick(1); // Let the first area poll settle before registering burdens by hand.
const hurt = [];
deps.damageCreature = actor => hurt.push(actor.id);
const companion = (id, stableRole) => ({ id, stableRole, isCompanion: true, areaId: area, health: 10, x: 20 * 64, y: 20 * 64 });
deps.companionObjects = new Set([companion('pet', 'companion'), companion('mount', 'mount')]);
Sh.applyBlast(area, 20, 20, { radius: 2, y: 0.3 });
assert.deepEqual(hurt, [], 'a blast that does not opt in (crates) skips companions');
Sh.applyBlast(area, 20, 20, { radius: 2, y: 0.3, hurtsCompanions: true });
assert.deepEqual(hurt.splice(0), ['pet'], 'an opted-in blast hurts the companion through damageCreature, not the mount');
Sh.detonate(burden('petcask', { x: 20, y: .3, z: 20 }, { kind: 'shattercask' }), 'test');
assert.deepEqual(hurt, ['pet'], 'a Shattercask detonation opts in');
assert.match(read('js/hronal-witch-bombs.js'), /hurtsCompanions:\s*true/, 'witch-bombs opt in');
console.log('companion blast damage OK');
process.exit(0);
