'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

// Integration test uses the ACTUAL RopeCore and HangingRopes pendulum runtime.
// Only the authored furniture/visuals and the Shattercasks impact receiver
// are mocked; no substitute swing or projectile physics.
class V3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  clone() { return new V3(this.x, this.y, this.z); }
  sub(v) { return this.set(this.x-v.x, this.y-v.y, this.z-v.z); }
  add(v) { return this.set(this.x+v.x, this.y+v.y, this.z+v.z); }
  multiplyScalar(n) { return this.set(this.x*n, this.y*n, this.z*n); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { return this.multiplyScalar(1 / this.length()); }
  copy(v) { return this.set(v.x, v.y, v.z); }
}
class Mesh {
  constructor(geometry, material) {
    this.geometry = geometry; this.material = material; // Observe the actual production visual arguments.
    this.position = new V3();
    this.scale = { set() {}, setScalar() {} };
    this.quaternion = { setFromUnitVectors() {}, identity() {} };
    this.userData = {};
    this.parent = null;
    this.isObject3D = true;
  }
}
const scene = {
  children: [],
  add(mesh) { if (mesh.parent !== this) this.children.push(mesh); mesh.parent = this; },
  remove(mesh) { this.children = this.children.filter(child => child !== mesh); mesh.parent = null; },
};
const THREE = { Vector3: V3, Mesh, CylinderGeometry: class {},
  MeshLambertMaterial: class {}, MeshBasicMaterial: class { constructor(options) { Object.assign(this, options); this.type = 'MeshBasicMaterial'; } } };
const mapId = 'map_i_physical_trap_test';
const impactFlights = []; // Captures the real HangingRopes.releaseBurdenWithVelocity call for assertions.
let actualBurden = null; // Last registered physical Burden, whose position the genuine pendulum updates.
const context = { THREE, console, Promise, performance, Map };
context.window = context;
context.GridTileAccessors = { getCurrentArea: () => mapId, getActiveScene: () => scene };
context.Combat = { deps: { TILE: 32, getCurrentArea: () => mapId,
  getActiveScene: () => scene } };
context.__farmLog = () => {};
context.Shattercasks = {
  createHangingShattercask: async options => {
    actualBurden = { id: options.id, mapId, group: new Mesh(), exploded: false,
      carried: false, flying: false };
    // Model the real authored cask envelope using the production cover recognizer.
    actualBurden.group.userData.authoredFurnitureKey = 'shattercaskBlasting';
    actualBurden.group.userData.partById = new Map([['cask', {transform: { x:0, y:.2, z:0, sx:.35, sy:.4, sz:.35 }}]]);
    scene.add(actualBurden.group);
    actualBurden.group.position.set(options.x, options.y, options.z);
    return actualBurden;
  },
  releaseBurdenWithVelocity(burden, velocity, cause) {
    impactFlights.push({ burden, velocity, cause, x: burden.group.position.x,
      y: burden.group.position.y, z: burden.group.position.z });
    burden.flying = true;
    return true;
  },
  discardBurden(burden) { burden.exploded = true; burden.group.parent?.remove(burden.group); },
  refreshBurdenBounds() {},
};
vm.createContext(context);
const runScript = name => vm.runInContext(
  fs.readFileSync(path.join(__dirname, '../docs/js', name), 'utf8'),
  context, { filename: name });
runScript('rope-core.js');
runScript('hanging-ropes.js');
runScript('nearby-volume-collision.js');
context.NearbyVolumeCollision.init({getActiveScene:()=>scene,getCurrentArea:()=>mapId,isCombatActive:()=>true,player:{x:0,y:0}});
runScript('cave-tripwire-traps.js');
assert(context.RopeCore && context.HangingRopes && context.CaveTripwireTraps,
  'real pendulum and trap module loaded');

const trap = { id: 'pendulum_collision', col: 2, row: 2,
  span: { axis: 'x', x1: 0, x2: 5, z1: 2.5, z2: 2.5, length: 5 } };
const cave = { caveTraps: [trap], floorSurfaceByTile: { '2,2': .2 },
  mesh: { vaultCeiling: { startY: 3.8 } } };
const state = { triggeredTraps: [] };
const enter = { x: 2.5*32, y: 1*32 };
const crossed = { x: 2.5*32, y: 4*32 };
const T = context.CaveTripwireTraps;
const save = () => {};

(async () => {
  T.build(mapId, cave, scene, state);
  T.tick(mapId, state, enter, 32, .12, save);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert(actualBurden, 'real swinging burden is present');
  const rope = context.HangingRopes.ropes.find(r => r.id === trap.id + '_rope');
  assert(rope?.burden === actualBurden, 'real HangingRopes registry owns the burden');
  const materials = T.debugSnapshot(mapId).wires[0]; // Exercise the same live diagnostics available on mobile.
  assert.equal(materials.wireMaterial.type, 'MeshBasicMaterial');
  assert.equal(materials.wireMaterial.toneMapped, false);
  assert.equal(materials.wireMaterial.noOutline, true);
  assert.equal(materials.ropeMaterial.type, 'MeshBasicMaterial', 'fallback rope uses unlit material');
  assert.equal(materials.ropeMaterial.toneMapped, false);
  assert.equal(materials.ropeMaterial.noOutline, true);
  assert.equal(materials.ropeTipMaterial, null, 'the fallback has no sprite brush tip');
  assert(Math.abs(rope.anchor.y - 4) < 1e-6, 'actual sampled floor and cave-vault heights determine anchor');
  const still = new V3(rope.bob.x, rope.bob.y, rope.bob.z);
  const forward = still.clone().add(new V3(0,0,.05));
  assert.equal(context.NearbyVolumeCollision.segmentHit(still, forward, .22)?.object, actualBurden.group,
    'the cask really is its own first solid cover hit without an owner exclusion');
  T.tick(mapId, state, crossed, 32, .12, save);
  assert.deepEqual(Array.from(state.triggeredTraps), [trap.id], 'true crossing persisted');
  assert(rope.armed, 'the full pendulum integrator is now active');

  for (let frame = 0; frame < 8; frame++) context.HangingRopes.tick(1 / 60);
  assert(rope.burden === actualBurden && rope.angle > .1, 'a triggered rope visibly swings before releasing, even during combat cover checks');
  assert.equal(rope.collisionStops, 0, 'the rope does not bounce off its own cask');
  for (let frame = 0; frame < 200 && impactFlights.length === 0; frame++)
    context.HangingRopes.tick(1 / 60);
  assert.equal(impactFlights.length, 1, 'real pendulum releases the Shattercask exactly once');
  assert(/^rope-(launch|drop)$/.test(impactFlights[0].cause),
    'Shattercask receives its own real launch/drop impact, not synthetic damage');
  const velocity = impactFlights[0].velocity;
  assert(Number.isFinite(velocity.x) && Number.isFinite(velocity.y)
    && Number.isFinite(velocity.z), 'shared rope supplies a valid ballistic release velocity');
  assert(impactFlights[0].burden === actualBurden, 'the original physical Burden reaches impact owner');
  assert(Math.abs(rope.angle) > .5, 'the empty rope stays in the release pose rather than snapping vertical');
  assert(impactFlights[0].z > still.z + 1, 'the cask releases well away from the original hanging point');

  // A manual strike must take the same path, not simply detonate or dislodge the cask.
  T.dispose(mapId);
  context.NearbyVolumeCollision.invalidate();
  state.triggeredTraps = [];
  T.build(mapId, cave, scene, state);
  T.tick(mapId, state, enter, 32, .12, save);
  for (let i=0;i<8;i++) await Promise.resolve();
  const manual = context.HangingRopes.ropes.find(r=>r.id===trap.id+'_rope');
  const attacker = { x:32, y:2.5*32, lungeOriginX:-1.6*32+32, lungeOriginY:2.5*32,lungeOriginMs:performance.now() };
  assert(actualBurden.strikeHandler(actualBurden,{attacker}));
  context.HangingRopes.tick(1/60);
  assert(manual.burden && manual.angle>0, 'a sword hit initiates a real swing, not an instant drop');
  for (let frame=0;frame<200 && impactFlights.length<2;frame++) context.HangingRopes.tick(1/60);
  assert.equal(impactFlights.length,2);
  assert(Math.abs(manual.angle) >= context.RopeCore.MAX_ANGLE-.1, 'strong cave strike reaches the normal rider swing limit before letting go');
  assert(impactFlights[1].x > still.x + 1, 'manual strike launches away from attacker');
  console.log('PASS cave-tripwire-pendulum-physics: real RopeCore and HangingRopes launch actual Shattercask');
})().catch(error => { console.error(error); process.exitCode = 1; });
