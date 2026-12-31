'use strict';
// Several wagons at once: the player's own, and wagons a driver function steers. Each keeps its own state, all are
// solid to each other, and nothing a driven wagon does reaches the player's seat, reins or saved wagon.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function setup() {
  const errors = [];
  const context = vm.createContext({ console: { ...console, error: (...a) => errors.push(a) }, performance, structuredClone, setTimeout, clearTimeout });
  context.window = context;
  vm.runInContext(read('docs/vendor/three/three.global.min.js'), context);
  const THREE = context.THREE;
  context.ProceduralFurniture = { buildPartMesh(part) {
    const t = part.transform, mesh = new THREE.Mesh(new THREE.BoxGeometry(t.sx, t.sy, t.sz), new THREE.MeshBasicMaterial());
    mesh.position.set(t.x || 0, t.y || 0, t.z || 0);
    return mesh;
  } };
  const loops = [];
  context.WagonAudio = { create: () => { const a = { on: true, stop() { a.on = false; }, update() {}, debugSnapshot: () => null }; loops.push(a); return a; } };
  context.document = { getElementById: () => null };
  vm.runInContext(read('docs/js/area-footprint-blockers.js'), context);
  vm.runInContext(read('docs/js/world-events.js'), context);
  for (const file of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body', 'wagon-combat', 'wagon-upgrades']) vm.runInContext(read(`docs/js/vehicles/${file}.js`), context);
  context.fetch = () => new Promise(() => {});
  vm.runInContext(read('docs/js/vehicles/wagon-prototype.js'), context);
  const api = context.WagonPrototype;
  let area = 'farm', scene = new THREE.Scene(), world = 'w';
  const player = { x: 5, y: 5, health: 10 }, animals = new Set(), saved = [], toasts = [];
  const grid = Array.from({ length: 60 }, () => Array.from({ length: 60 }, () => ({ type: 'grass' })));
  api.init({
    TILE: 1, player, surfaceY: () => 0, getCurrentArea: () => area, getActiveScene: () => scene, getActiveGrid: () => grid, worldId: () => world,
    isOutdoorArea: () => true, isRoadTile: () => false, isDeepTile: () => false, tileSpeedAt: () => 1, creatureLabel: k => k,
    canOccupyAt: (x, z, r) => !context.AreaFootprintBlockers.blocksBox(area, x, z, r),
    makeGenotype: () => ({}), makeCreatureEntity: (kind, x, y) => { const c = { creatureKey: kind, x, y, halfHeight: 0.5, groundLift: 0.5 }; animals.add(c); return c; },
    despawnCreature: c => animals.delete(c), updateCreatureAnimFrame() {}, updateCreatureMesh() {},
    loadParked: () => null, saveParked: p => saved.push(p), canSummon: () => true, showToast: m => toasts.push(m), closeMenu() {},
    hipHeight: () => 0.5, input: { x: 0, y: 0 }, getKeyboardVector: () => ({ active: false, x: 0, y: 0 }), isShoulderSurfMode: () => false,
    cameraFacingAngleRad: () => 0, faceCameraAlong() {}, snapCamera() {}, walkIntent: () => null, roadExits: () => [],
  });
  api.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
  const run = seconds => { for (let i = 0; i < seconds * 60; i++) { api.update(1 / 60); api.tickDriven(1 / 60); } };
  const wagonsIn = s => s.children.filter(o => o.name === 'wagonPrototype').length;
  return { context, api, player, animals, saved, errors, loops, run, wagonsIn, get scene() { return scene; }, go: a => { area = a; scene = new THREE.Scene(); }, rebuild: () => { scene = new THREE.Scene(); } };
}
const drive = course => () => ({ course, drive: true });

test('driven wagons and the player\'s own move independently', () => {
  const w = setup();
  assert.equal(w.api.spawn({ x: 20, z: 40, heading: 0 }), true);
  const east = w.api.spawnDriven({ at: { x: 20, z: 10, heading: 0 }, drive: drive(0) });
  const south = w.api.spawnDriven({ at: { x: 20, z: 20, heading: Math.PI / 2 }, drive: drive(Math.PI / 2) });
  assert.equal(w.wagonsIn(w.scene), 3);
  assert.equal(w.animals.size, 3, 'an animal each');
  w.run(1.5);
  assert.ok(east.sim.x > 22 && Math.abs(east.sim.z - 10) < 0.5, `east went east (${east.sim.x})`);
  assert.ok(south.sim.z > 22 && Math.abs(south.sim.x - 20) < 0.5, `south went south (${south.sim.z})`);
  const own = w.api.debugSnapshot().sim;
  assert.equal(own.x, 20); assert.equal(own.z, 40); assert.equal(own.speed, 0);
  assert.equal(w.api.riding, false); assert.equal(w.api.driving, false);
  assert.ok(w.saved.every(p => p === null), 'a driven wagon is never saved as the farm\'s parked one');
});

test('driving your own wagon is untouched by driven ones', () => {
  const w = setup();
  w.api.spawn({ x: 20, z: 40, heading: 0 });
  assert.equal(w.api.takeSeat(w.context.VehicleDefs.wagon.seats.findIndex(s => s.drives)).ok, true);
  let seenByDriver = null;
  const other = w.api.spawnDriven({ at: { x: 20, z: 10, heading: 0 }, drive: () => { seenByDriver = w.api.driving; return { course: 0, drive: true }; } });
  w.run(1);
  assert.equal(seenByDriver, true, 'the player is still at their reins while drivers think');
  assert.equal(w.api.driving, true);
  assert.equal(w.api.cameraSource().carrier.z, 40, 'the camera stays with the player\'s wagon');
  assert.ok(Math.abs(w.player.y - 40) < 1.5, 'and so does the player');
  assert.ok(other.sim.x > 21);
});

test('wagons are solid to each other but not to themselves', () => {
  const w = setup();
  w.api.spawn({ x: 30, z: 10, heading: Math.PI / 2 }); // Across the way.
  const ram = w.api.spawnDriven({ at: { x: 20, z: 9, heading: 0 }, drive: () => ({ course: 0, drive: true, hands: true }) });
  const B = w.context.AreaFootprintBlockers;
  const axle = ram.sim.x - w.context.VehicleDefs.wagon.hitchToAxle;
  assert.equal(B.blocksBox('farm', axle, 9, 0.1), true, 'a driven wagon stops walkers');
  assert.equal(B.blocksBox('town', axle, 9, 0.1), false);
  assert.equal(w.api.spawnDriven({ at: { x: 20, z: 9, heading: 0 }, drive: drive(0) }), null, 'no room inside another wagon');
  w.run(0.5);
  assert.ok(ram.sim.x > 20.3, 'its own body does not hold it');
  const own = w.api.debugSnapshot().sim;
  assert.equal(own.x, 30, 'the player\'s wagon is not dragged into it');
});

test('driven wagons keep going while the player cannot move, and leave when they enter a room', () => {
  const w = setup();
  const van = w.api.spawnDriven({ at: { x: 20, z: 10, heading: 0 }, drive: drive(0) });
  for (let i = 0; i < 60; i++) w.api.tickDriven(1 / 60); // Grabbed, talking or locked: update() is not reached.
  assert.ok(van.sim.x > 21);
  w.go('house');
  w.api.update(1 / 60); // Rooms have no hostile pass.
  assert.equal(van.alive, false); assert.ok(w.loops.every(l => !l.on));
});

test('the quick distance check never changes what a wagon blocks', () => {
  const w = setup();
  const van = w.api.spawnDriven({ at: { x: 20, z: 10, heading: 0.7 }, drive: () => ({ brake: true }) });
  w.run(0.1);
  const group = w.scene.children.find(o => o.name === 'wagonPrototype').children[0]; // The bed, axle at its origin.
  const { WagonBody, AreaFootprintBlockers, VehicleDefs } = w.context;
  const chassis = JSON.parse(read('docs/config/vehicles/wagon-chassis.json'));
  assert.ok(chassis.parts.length);
  const real = WagonBody.blocks;
  let pose, body;
  WagonBody.blocks = (p, b, ...rest) => { pose = p; body = b; return real(p, b, ...rest); };
  AreaFootprintBlockers.blocksBox('farm', group.position.x, group.position.z, 0.1);
  WagonBody.blocks = real;
  let hits = 0;
  for (let i = 0; i < 40000; i++) {
    const x = group.position.x + (Math.random() - 0.5) * 7, z = group.position.z + (Math.random() - 0.5) * 7, half = Math.random() * 0.7;
    const full = real(pose, body, x, z, half, -Infinity, Infinity);
    if (full) hits++;
    assert.equal(AreaFootprintBlockers.blocksBox('farm', x, z, half), !!full, `${x},${z},${half}`);
  }
  assert.ok(hits > 1000);
  assert.ok(VehicleDefs.wagon && van.alive);
});

test('every way out frees the wagon and says why', () => {
  const w = setup(), gone = [];
  const add = (z, extra = {}) => w.api.spawnDriven({ at: { x: 20, z, heading: 0 }, drive: () => ({ brake: true }), onGone: r => gone.push(r), ...extra });
  const a = add(10);
  assert.equal(a.release(), true); assert.equal(a.release(), false); assert.equal(a.alive, false);
  add(20, { drive: () => { throw new Error('boom'); } });
  const steady = add(30);
  w.run(0.1);
  assert.deepEqual(gone, ['released', 'failed']);
  assert.equal(w.errors.length, 1); assert.equal(steady.alive, true, 'one failing driver does not stop the rest');
  w.rebuild(); w.run(0.1);
  add(40); w.go('town'); w.run(0.1);
  assert.deepEqual(gone, ['released', 'failed', 'rebuilt', 'left']);
  assert.equal(w.api.drivenWagons.length, 0);
  assert.equal(w.animals.size, 0); assert.ok(w.loops.every(l => !l.on));
  assert.equal(w.context.AreaFootprintBlockers.blocksBox('farm', 18.7, 40, 0.1), false, 'no solid ghost left behind');
});

test('a blast both damages the wagon and jars it; one out of reach does neither', () => {
  const w = setup(), record = { id: 'a', name: 'Cart' };
  w.api.spawn({ x: 20, z: 10, heading: 0 }, record, { id: 'ox', kind: 'uumkaoii' });
  const van = w.api.spawnDriven({ at: { x: 20, z: 40, heading: 0 }, drive: drive(0) });
  w.run(1);
  const before = van.sim.speed;
  const blast = (z, extra) => w.context.WorldEvents.emit('blast', { scope: 'farm', x: van.sim.x, z, radius: 2, damage: 30, ...extra });
  blast(25); assert.equal(van.sim.speed, before); assert.equal(record.health, undefined);
  blast(40, { sourceId: 'smashed-crate' }); assert.equal(van.sim.speed, before, 'smashing a crate is no blast');
  blast(40); assert.ok(van.sim.speed < before * 0.5, 'jarred');
  w.context.WorldEvents.emit('blast', { scope: 'farm', x: 20, z: 10, radius: 2, damage: 30 });
  assert.ok(record.health < 100 && record.health > 0, 'damaged'); assert.equal(w.api.debugSnapshot().blastJolts, 2);
});

test('a wagon carries no drift effects until it drifts', () => {
  const w = setup();
  w.api.spawnDriven({ at: { x: 20, z: 10, heading: 0 }, drive: drive(0) });
  w.run(0.5);
  let meshes = 0; w.scene.traverse(o => { if (o.isMesh) meshes++; });
  assert.ok(meshes < 80, `only the model itself (${meshes})`);
});

test('steerToward drives at a point and stops short of it', () => {
  const w = setup();
  const chaser = w.api.spawnDriven({ at: { x: 10, z: 10, heading: 0 }, drive: ({ sim }) => w.api.steerToward(sim, 30, 25, 3) });
  w.run(12);
  const left = Math.hypot(chaser.sim.x - 30, chaser.sim.z - 25);
  assert.ok(left < 3.2 && left > 1.5 && Math.abs(chaser.sim.speed) < 0.05, `stopped ${left} tiles away`);
});
