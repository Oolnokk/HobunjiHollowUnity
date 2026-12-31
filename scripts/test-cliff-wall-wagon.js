'use strict';
// Wagon cliff-wall travel: drive-into-face entry, staged lip geometry,
// mid-wall gates, driverless slide to base, lifecycle clearing, and the
// spatial/throttled entry probe. Executes wagon-prototype.js against the
// real CliffWallTravel session rules with a stub rig (test-wagon-reins
// harness shape).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup(opts = {}) {
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    applyMatrix4(m) {
      const e = m.elements, { x, y, z } = this;
      return this.set(
        e[0] * x + e[4] * y + e[8] * z + e[12],
        e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14]);
    }
  }
  class Group {
    constructor() {
      this.children = []; this.parent = null; this.position = new Vector3();
      this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
      this.scale = { setScalar() {} }; this.visible = true;
    }
    add(child) { child.parent = this; this.children.push(child); return this; }
    remove(child) { this.children = this.children.filter(c => c !== child); if (child) child.parent = null; return this; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse?.(fn); }
    updateWorldMatrix() { this.updateMatrixWorld?.(); }
  }
  class WagonGroup extends Group {
    constructor() { super(); this.matrixWorld = { elements: new Array(16).fill(0) }; this.matrixCount = 0; }
    updateMatrixWorld() {
      this.matrixCount++;
      const { x: rx, y: ry, z: rz } = this.rotation, p = this.position;
      const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
      // Column-major Ry * Rx * Rz.
      this.matrixWorld.elements = [
        cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz, 0,
        -cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz, 0,
        sy * cx, -sx, cy * cx, 0,
        p.x, p.y, p.z, 1];
    }
  }
  class Box3 {
    constructor() { this.min = new Vector3(-0.1, 0, -0.1); this.max = new Vector3(0.1, 0.1, 0.1); }
    copy(o) { this.min.copy(o.min); this.max.copy(o.max); return this; }
    applyMatrix4() { return this; }
  }
  class Mesh extends Group {
    constructor(geometry, material) { super(); this.isMesh = true; this.geometry = geometry; this.material = material; }
  }
  const THREE = {
    Vector3, Group, Box3, Mesh, Quaternion: class {}, Euler: class {},
    PlaneGeometry: class { rotateX() { return this; } dispose() {} },
    SphereGeometry: class { dispose() {} },
    MeshBasicMaterial: class { dispose() {} },
  };
  const window = {
    THREE, Mounts: { rideState: 'none', showWheat() {}, applyVaultTilt() {}, clearVaultTilt() {}, mountedTopSpeedPxS: () => 3 },
    ProceduralFurniture: {
      buildPartMesh: () => {
        const m = new Group(); m.isMesh = true; m.matrix = {}; m.updateMatrix = () => {};
        m.geometry = { dispose() {}, computeBoundingBox() { this.boundingBox = new Box3(); } };
        m.material = { dispose() {} }; return m;
      },
    },
  };
  let area = 'farm', keyboard = { active: false, x: 0, y: 0 }, shoulder = false, camera = 0;
  let surface = x => (x >= 10 ? 2 : 0);
  let followers = [], followersVersion = 0, claims = null, wheel = null;
  const pending = [], saves = [], walkers = new Map();
  const context = vm.createContext({
    window, THREE, performance: { now: () => 100000 }, structuredClone,
    setTimeout: cb => (pending.push(cb), pending.length), clearTimeout() {},
  });
  for (const file of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body', 'wagon-combat', 'wagon-road-crossing']) {
    vm.runInContext(read('docs/js/vehicles/' + file + '.js'), context);
  }
  vm.runInContext(read('docs/js/cliff-wall-travel.js'), context);
  window.CliffWallTravel = context.CliffWallTravel;
  const source = read('docs/js/vehicles/wagon-prototype.js');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `
    window.attachTestRig = (d, r) => { deps = d; rig = r; };
    window.setTestCrossing = c => { crossing = c; };
    window.finishTestCrossing = () => finishCrossing();
  })();`), context);
  const api = window.WagonPrototype;
  api.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
  const def = window.VehicleDefs.wagon;
  const heading = opts.heading ?? 0;
  const sim = window.WagonSim.create(opts.x ?? 7.85, opts.z ?? 10, heading, def, window.VehicleDefs.drafts.uumkaoii);
  if (opts.cruising) { sim.cruising = true; sim.speed = opts.speed ?? 2.5; }
  const player = { x: sim.x, y: sim.z, health: 10 };
  const scene = new Group();
  const wagon = new WagonGroup();
  const anchors = [0, 1, 2, 3].map(() => { const a = new Group(); wagon.add(a); return a; });
  const makeAnimal = () => ({
    wagonLead: 1.05, x: 0, y: 0, groundLift: 0.5, halfHeight: 0.5, creatureKey: 'uumkaoii',
    avatarRef: { group: { position: new Vector3(), visible: true } }, _ringHud: { visible: true },
  });
  const board = side => ({ minU: -0.8, maxU: 0.5, minW: side * 0.42, maxW: side * 0.5, minY: 0.62, maxY: 1.3 });
  const rig = {
    sim, area: 'farm', world: 'test', scene, group: new Group(),
    seatMarks: def.seats.map(() => new Group()),
    shafts: new Group(), animal: makeAnimal(),
    fx: { root: new Group(), marks: [], puffs: [], mark: 0, puff: 0, since: 0 },
    audio: { stop() {}, update() {}, debugSnapshot: () => null },
    cargo: [null, null, null, null], cargoData: [null, null, null, null],
    cargoRestoring: new Set(), anchors, record: opts.record || null, livestock: opts.livestock || null,
    parts: {
      wagon, wheels: [], radius: 0.47, drop: opts.drop ?? 0, cameraObstacles: [],
      body: [board(1), { ...board(-1), minW: -0.5, maxW: -0.42 }],
    },
  };
  scene.add(rig.group); scene.add(rig.fx.root);
  const grid = Array.from({ length: 80 }, () => Array.from({ length: 80 }, () => ({})));
  const input = { x: 0, y: 0 };
  window.attachTestRig({
    TILE: 1, player, input, surfaceY: (x, z) => surface(x, z),
    getCurrentArea: () => area, hipHeight: () => 0.5, aimPoint: () => null, worldId: () => 'test',
    findWalker: id => walkers.get(id) || null, isCombatActive: () => false,
    getActiveScene: () => scene, getActiveGrid: () => grid,
    roadExits: () => [], travelByRoad: () => false, faceCameraAlong() {}, snapCamera() {},
    showToast() {}, canOccupyAt: () => true, closeMenu() {},
    loadParked: () => null, saveParked: v => saves.push(v && { ...v }), canSummon: () => true,
    getKeyboardVector: () => keyboard, isShoulderSurfMode: () => shoulder,
    cameraFacingAngleRad: () => camera, walkIntent: () => null, tileSpeedAt: () => 1,
    creatureLabel: k => k, isOutdoorArea: () => true, isPavedRoadAt: () => false,
    isDeepTile: () => false, isRoadTile: () => false,
    makeGenotype: () => ({}), makeCreatureEntity: () => makeAnimal(), despawnCreature() {},
    updateCreatureAnimFrame() {}, updateCreatureMesh() {},
    beginMovingSeat: () => ({ ok: true }), endMovingSeat() {},
  }, rig);
  // Route: base tile centre (9.5,0,10), plateau (10.5,2,10), face normal west.
  const route = {
    id: 1, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 }, upperNode: 4,
    nodes: [0, 0.5, 1, 1.5, 2].map((y, id) => ({ id, x: id === 4 ? 10.5 : 9.5, y, z: 10, links: [] })),
    resetPoints: [0, 0.5, 1, 1.5, 2].map((y, id) => ({ id, x: id === 4 ? 10.5 : 9.5, y, z: 10, lateral: 0 })),
  };
  let routes = [route];
  window.CliffRouteNetwork = {
    forArea: () => ({ routes }),
    feasibleForBudget: r => {
      const ys = (r.resetPoints || r.nodes).map(n => n.y).sort((a, b) => a - b);
      return ys.every((y, i) => i === 0 || y - ys[i - 1] <= 1.1 + 1e-9);
    },
  };
  window.NpcFollowing = { followers: () => followers.map(f => ({ ...f })), get followersVersion() { return followersVersion; } };
  window.WagonAudio = { create: () => ({ stop() {}, update() {}, debugSnapshot: () => null }) };
  window.NpcCommandWheel = { openCustom: s => { wheel = s; }, activeSource: () => null, close() {} };
  window.WorldActionInputClaims = { setClaims: (o, list) => { claims = list; }, clearClaims: () => { claims = null; } };
  window.InteractionTargeting = { focusCandidates: c => ({ candidate: c[0] }) };
  const driver = def.seats.findIndex(s => s.drives);
  return {
    api, sim, player, rig, wagon, window, driver, saves, input, route,
    setKeyboard(x, y) { keyboard = { active: x !== 0 || y !== 0, x, y }; },
    setShoulder(v) { shoulder = v; }, setCamera(v) { camera = v; },
    setSurface(fn) { surface = fn; }, setArea(v) { area = v; },
    setRoutes(r) { routes = r; },
    wall: () => api.debugSnapshot().wall,
    drive() { assert.equal(api.takeSeat(driver).ok, true); },
    run(frames, dt = 0.05) { for (let i = 0; i < frames; i++) api.update(dt); },
    runUntilClear(max = 400, dt = 0.05) {
      let frames = 0;
      while (api.wallSession && frames < max) { api.update(dt); frames++; }
      return frames;
    },
    options() {
      wheel = null;
      claims.find(c => c.actionId === 'action3').onPress();
      pending.shift()();
      return wheel.options();
    },
    addFollower(id, x = 7, z = 11) {
      const walker = {
        rec: { id }, area: 'farm', _wagonSeatIndex: null,
        root: { position: { x, y: 0, z } }, legs: { standingPosteriorY: 0.5, update() {} },
        applyFacingDeadzone() {}, resetRouteState() {},
      };
      walkers.set(id, walker);
      followers.push({ id, mode: 'follow', kind: 'companion' }); followersVersion++;
      return walker;
    },
    dismissFollower(id) { followers = followers.filter(f => f.id !== id); followersVersion++; },
  };
}
const near = (a, b, eps = 0.06) => Math.abs(a - b) <= eps;

test('base entry stages animal, hitch, axle over the lip with no snap, camera rises', () => {
  const w = setup({ drop: 0.2, record: { id: 'w1', name: 'Wagon' }, livestock: { id: 'a1' } });
  w.drive();
  w.setKeyboard(0, -1); // W, camera facing east into the face.
  const seatHeight = w.window.VehicleDefs.wagon.seats[w.driver].height;
  let prev = null, sawAnimalFirst = false, sawPitch = false, maxPitch = 0, focusRose = false;
  for (let i = 0; i < 300 && (i === 0 || w.api.wallSession); i++) {
    w.api.update(0.05);
    const wall = w.wall();
    if (!wall) break;
    if (prev) {
      assert.ok(Math.hypot(w.sim.x - prev.x, w.sim.z - prev.z) < 0.12, 'hitch XZ continuity');
      assert.ok(Math.abs(wall.hitchY - prev.hitchY) < 0.12, 'hitch height continuity');
      assert.ok(Math.abs(wall.pitch - prev.pitch) < 0.12, 'pitch continuity, no snap');
      assert.ok(Math.abs(wall.animalY - prev.animalY) < 0.12, 'animal height continuity');
    }
    if (wall.animalY > 0.05 && wall.axleY === 0 && wall.pitch === 0) sawAnimalFirst = true;
    if (wall.pitch > 0.3) sawPitch = true;
    maxPitch = Math.max(maxPitch, wall.pitch);
    if (w.api.cameraTarget.y > 0.5) focusRose = true;
    if (wall.phase === 'approach' && wall.pitch === 0) {
      // Seat local height carries drop once: wagon origin is axleY-drop.
      assert.ok(near(w.api.seatedPose().seatY, wall.axleY - 0.2 + seatHeight, 0.02),
        `seat drop counted once: ${w.api.seatedPose().seatY}`);
    }
    assert.equal(w.saves.length, 0, 'parked record retained, never saved mid-wall');
    prev = { x: w.sim.x, z: w.sim.z, ...wall };
  }
  assert.equal(w.api.wallSession, null, 'exit staging completed on the plateau');
  assert.ok(sawAnimalFirst, 'animal rises before hitch/axle pitch');
  assert.ok(sawPitch && maxPitch <= 1.35 + 1e-9, 'flush pitch capped');
  assert.ok(focusRose, 'camera focus rises with the wall');
  assert.ok(near(w.sim.x, 11.45, 0.1), `hitch fully on plateau, x=${w.sim.x}`);
  assert.equal(w.sim.cruising, false, 'manual entry does not invent cruise');
  assert.equal(w.saves.length, 1, 'settled save written once on solid ground');
  assert.ok(near(w.saves[0].x, w.sim.x, 0.01) && w.saves[0].areaId === 'farm');
});

test('entry rejects proximity, parallel heading, wrong side/elevation/lateral, camera-away forward', () => {
  { // Parallel to the face, stick toward it: no capture.
    const w = setup({ heading: Math.PI / 2 });
    w.drive(); w.input.x = 1;
    w.api.update(0.05);
    assert.equal(w.api.wallSession, null);
  }
  { // On the plateau pushing forward (wrong side for base, no back intent for top).
    const w = setup({ x: 10.8 });
    w.drive(); w.setKeyboard(0, -1);
    w.api.update(0.05);
    assert.equal(w.api.wallSession, null);
  }
  { // Wrong elevation at the base.
    const w = setup();
    w.setSurface(x => (x >= 10 ? 3 : 1));
    w.drive(); w.setKeyboard(0, -1);
    w.api.update(0.05);
    assert.equal(w.api.wallSession, null);
  }
  { // Lateral outside the route extent: proximity to the plane is not enough.
    const w = setup({ z: 12.5 });
    w.drive(); w.setKeyboard(0, -1);
    w.api.update(0.05);
    assert.equal(w.api.wallSession, null);
  }
  { // Camera-relative forward: W with the camera facing away does not climb.
    const w = setup();
    w.drive(); w.setKeyboard(0, -1); w.setCamera(Math.PI);
    w.api.update(0.05);
    assert.equal(w.api.wallSession, null);
  }
  { // Shoulder reins: W is rider-forward regardless of camera yaw.
    const w = setup();
    w.drive(); w.setKeyboard(0, -1); w.setCamera(Math.PI); w.setShoulder(true);
    w.api.update(0.05);
    assert.ok(w.api.wallSession, 'shoulder W enters');
    // Shoulder A/D is wall-lateral.
    const before = w.wall().lateral;
    w.setKeyboard(1, -1);
    w.run(10);
    assert.ok(w.wall().lateral > before, 'shoulder D moves right along the face');
  }
  { // World stick toward the face enters in world-axis mode.
    const w = setup();
    w.drive(); w.input.x = 1; w.setCamera(Math.PI);
    w.api.update(0.05);
    assert.ok(w.api.wallSession);
  }
});

test('cruise entry climbs through and resumes cruise on the plateau; back cancels', () => {
  const w = setup({ cruising: true, speed: 2.5 });
  w.drive();
  w.api.update(0.05); // No stick: autorun into the face.
  assert.ok(w.api.wallSession, 'cruise entry');
  const frames = w.runUntilClear();
  assert.ok(frames > 10 && frames < 400, 'cruised through exit staging');
  assert.equal(w.sim.cruising, true, 'cruise resumes after top exit');
  assert.ok(w.sim.x > 11, 'on the plateau');

  const back = setup({ cruising: true, speed: 2.5 });
  back.drive();
  back.api.update(0.05);
  assert.ok(back.api.wallSession);
  back.run(30); // Up the face on cruise.
  back.setKeyboard(0, 1); // Back: cancel cruise, descend.
  back.runUntilClear();
  assert.equal(back.sim.cruising, false, 'back exit never resumes cruise into the face');
  assert.ok(back.sim.x < 9, 'back at the base');
});

test('top entry reverses over the lip, axle first, and exits at the base', () => {
  const w = setup({ x: 11.3 });
  w.drive();
  w.setKeyboard(0, 1); // Back over the edge, facing up-face.
  let sawAxleFirst = false;
  for (let i = 0; i < 300 && (i === 0 || w.api.wallSession); i++) {
    w.api.update(0.05);
    const wall = w.wall();
    if (wall && wall.axleY < 1.95 && wall.animalY === 2) sawAxleFirst = true;
  }
  assert.equal(w.api.wallSession, null);
  assert.ok(sawAxleFirst, 'axle descends before the animal');
  assert.ok(near(w.sim.x, 8.15, 0.1), `settled at base x=${w.sim.x}`);
});

test('mid-wall gates: board/alight/swap/stand/cargo/follower/boarder; followers never alight', () => {
  const w = setup();
  const follower = w.addFollower('f1');
  w.drive(); // Follower boards a passenger seat.
  w.run(12); // Boarding hop completes on the ground.
  assert.equal(follower._wagonSeatIndex != null, true);
  w.setKeyboard(0, -1);
  w.run(45); // Approach + onto the face.
  assert.ok(w.api.wallSession && w.wall().hitchY > 0.2, 'on the wall');
  // Cargo aboard cannot be reached mid-wall.
  w.rig.cargo[0] = { displayName: 'Cask', group: { parent: w.rig.anchors[0] } };
  assert.equal(w.api.cargoInReach(), false);
  assert.equal(w.api.loadBurden(), false);
  assert.equal(w.api.unloadCargo(), false);
  // Stand / leave / swap refused.
  assert.equal(w.api.standUp(), false);
  assert.equal(w.api.leave(), false);
  assert.equal(w.api.driving, true);
  assert.ok(!w.options().some(o => o.id === 'reins' || o.id.startsWith('seat:')), 'no swap options mid-wall');
  // New follower assignment refused; existing follower does not alight when dismissed.
  const late = w.addFollower('f2');
  w.dismissFollower('f1');
  w.api.updatePassengers();
  w.run(5);
  assert.equal(late._wagonSeatIndex, null, 'no follower boarding mid-wall');
  assert.notEqual(follower._wagonSeatIndex, null, 'follower held in seat, no alight off the face');
  const seatYBefore = follower.root.position.y;
  w.api.updatePassengerWalker(follower, 0.05);
  assert.ok(follower.root.position.y >= seatYBefore - 0.01, 'follower pin rides the wall pose');
  // New enemy boarder refused.
  const enemy = { health: 10, isBandit: true, state: 'chase', areaId: 'farm', x: w.sim.x, y: w.sim.z + 1, def: { chaseSpeed: 4 }, targetPlayer: w.player };
  assert.equal(w.api.considerBoarder(enemy, w.player), false);
  // Ground player at the wall XZ cannot take the reins.
  w.api.forceLeave();
  w.player.x = w.sim.x; w.player.y = w.sim.z;
  assert.equal(w.api.seatInteraction(), null);
  assert.equal(w.api.takeSeat(w.driver).ok, false);
  assert.equal(w.api.driving, false);
});

test('prone/grab/death leaves a driverless rig that slides to the base and parks', () => {
  for (const mode of ['prone', 'grab', 'death']) {
    const w = setup({ record: { id: 'w1', name: 'Wagon' }, livestock: { id: 'a1' } });
    w.drive();
    w.setKeyboard(0, -1);
    w.run(55);
    assert.ok(w.api.wallSession && w.wall().u > 0.5, `${mode}: up the face`);
    if (mode === 'prone') w.player.prone = true;
    if (mode === 'grab') w.player.tzatzulCapturedBy = {};
    if (mode === 'death') w.player.health = 0;
    w.setKeyboard(0, 0);
    w.api.update(0.05);
    assert.equal(w.api.driving, false, `${mode}: driver out`);
    assert.equal(w.wall()?.driverless, true, `${mode}: driverless slide`);
    const frames = w.runUntilClear();
    assert.ok(frames > 0 && frames < 200, `${mode}: reached the base`);
    assert.ok(near(w.sim.x, 8.15, 0.12), `${mode}: parked at base x=${w.sim.x}`);
    assert.equal(w.sim.speed, 0);
    assert.equal(w.saves.length, 1, `${mode}: settled save at the base`);
    assert.ok(near(w.saves[0].x, 8.15, 0.12));
  }
});

test('lifecycle clears wallTravel: unload/remove, spawn, refresh, unstick, finishCrossing', () => {
  const enter = w => { w.drive(); w.setKeyboard(0, -1); w.run(40); assert.ok(w.api.wallSession); };
  { const w = setup(); enter(w); assert.equal(w.api.remove(), true); assert.equal(w.api.wallSession, null); assert.equal(w.api.debugSnapshot().sim, null); }
  { // Spawned wagon never inherits the session.
    const w = setup(); enter(w); w.api.forceLeave();
    assert.equal(w.api.spawn({ x: 20, z: 20, heading: 0 }), true);
    assert.equal(w.api.wallSession, null);
    w.run(5);
    assert.equal(w.api.wallSession, null);
  }
  { const w = setup({ record: { id: 'w1', name: 'Wagon' }, livestock: { id: 'a1' } }); enter(w);
    w.window.WagonGarage = { dye: () => null, animalFor: () => ({ id: 'a2', kind: 'nelk' }) };
    w.api.refresh({ id: 'w1', name: 'Wagon' });
    assert.equal(w.api.wallSession, null, 'refresh clears to solid ground');
  }
  { const w = setup(); enter(w); assert.equal(w.api.unstick(), true); assert.equal(w.api.wallSession, null); }
  { const w = setup(); enter(w);
    w.window.setTestCrossing({ to: 'town', from: 'farm', until: 200000 });
    w.setArea('town'); w.player.x = 20; w.player.y = 20;
    w.window.finishTestCrossing();
    assert.equal(w.api.wallSession, null, 'road crossing clears the session');
  }
});

test('entry probe is spatial and throttled; parked matrix updates are gated', () => {
  const w = setup({ heading: Math.PI / 2 }); // Parallel: probes keep failing.
  const far = [];
  for (let i = 0; i < 200; i++) {
    far.push({
      id: 100 + i, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 }, upperNode: 1,
      nodes: [{ id: 0, x: 100 + i * 8, y: 0, z: 100, links: [] }, { id: 1, x: 101 + i * 8, y: 1, z: 100, links: [] }],
      resetPoints: [{ id: 0, x: 100 + i * 8, y: 0, z: 100, lateral: 0 }, { id: 1, x: 101 + i * 8, y: 1, z: 100, lateral: 0 }],
    });
  }
  w.setRoutes([w.route, ...far]);
  w.drive();
  w.input.x = 1;
  w.run(20, 0.016);
  const snap = w.api.debugSnapshot();
  assert.ok(snap.wallProbes <= 4, `throttled probes: ${snap.wallProbes}`);
  assert.ok(snap.wallCandidates <= 2, `spatial candidates only: ${snap.wallCandidates}`);

  const parked = setup();
  parked.run(10);
  assert.equal(parked.wagon.matrixCount, 0, 'parked wagon skips updateMatrixWorld');
  parked.drive();
  parked.setKeyboard(0, -1);
  parked.run(10);
  assert.ok(parked.wagon.matrixCount > 0, 'wall pose refreshes the matrix for seats');
});
