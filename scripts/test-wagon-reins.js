'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  // Inject only a spawned rig and player dependencies; exercise the actual public
  // interaction, action dispatch and passenger wheel without the renderer.
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  // Identity-matrix THREE stand-in: enough for WagonDeck.stance to place the deck body.
  class Vector3 {
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    copy(v) { return this.set(v.x, v.y, v.z); }
    applyMatrix4() { return this; }
  }
  class Group {
    constructor() { this.children = []; this.position = new Vector3(); this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }; this.parent = null; }
    add(child) { child.parent = this; this.children.push(child); return this; }
    remove(child) { this.children = this.children.filter(c => c !== child); if (child) child.parent = null; return this; }
    traverse(fn) { fn(this); for (const c of this.children) c.traverse?.(fn); }
    updateWorldMatrix() {}
  }
  class Box3 {
    constructor() { this.min = new Vector3().set(-0.1, 0, -0.1); this.max = new Vector3().set(0.1, 0.1, 0.1); }
    copy(other) { this.min.copy(other.min); this.max.copy(other.max); return this; }
    applyMatrix4() { return this; }
  }
  const THREE = { Vector3, Group, Box3, Quaternion: class {}, Euler: class {} };
  const window = { Mounts: { rideState: 'none' }, THREE,
    ProceduralFurniture: { buildPartMesh: () => { const m = new Group(); m.isMesh = true; m.matrix = {}; m.updateMatrix = () => {}; m.geometry = { dispose() {}, computeBoundingBox() { this.boundingBox = new Box3(); } }; m.material = { dispose() {} }; return m; } } };
  let aim = null, wheel = null, currentArea = 'farm', ended = 0, claims = null, failSeat = false;
  let followers = [], followersVersion = 0, combat = false;
  const walkers = new Map();
  const pending = [];
  const context = vm.createContext({
    window, THREE, performance, structuredClone, setTimeout: callback => (pending.push(callback), pending.length),
    clearTimeout() {},
  });
  for (const file of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body']) {
    vm.runInContext(read('docs/js/vehicles/' + file + '.js'), context);
  }
  const source = read('docs/js/vehicles/wagon-prototype.js');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, 'window.attachTestRig = (d, r) => { deps = d; rig = r; }; window.setTestCrossing = c => { crossing = c; }; window.finishTestCrossing = () => finishCrossing();\n})();'), context);
  const api = window.WagonPrototype;
  api.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
  const def = window.VehicleDefs.wagon;
  const sim = window.WagonSim.create(10, 10, 0, def, window.VehicleDefs.drafts.uumkaoii);
  const marks = def.seats.map(() => ({}));
  const player = { x: 10, y: 10 };
  // Side boards either side of the bed (top 1.3, bed surface 0.62), wagon group at (10, 0, 10) facing +x.
  const board = side => ({ minU: -0.8, maxU: 0.5, minW: side * 0.42, maxW: side * 0.5, minY: 0.62, maxY: 1.3 });
  const scene = new Group();
  const rig = {
    sim, area: 'farm', seatMarks: marks, world: 'test', cargo: [], anchors: [], scene,
    group: new Group(), fx: { root: new Group(), marks: [], puffs: [], mark: 0, puff: 0, since: 0 },
    audio: { stop() {}, update() {} },
    parts: {
      wagon: { rotation: { z: 0, set() {} }, position: new Vector3().set(10, 0, 10), updateWorldMatrix() {}, matrixWorld: {} },
      wheels: [], radius: 0.47,
      drop: 0, body: [board(1), { ...board(-1), minW: -0.5, maxW: -0.42 }],
    },
  };
  scene.add(rig.group); scene.add(rig.fx.root);
  window.attachTestRig({
    TILE: 1, player, surfaceY: () => 0, getCurrentArea: () => currentArea, hipHeight: () => 0.5,
    aimPoint: () => aim, worldId: () => 'test',
    findWalker: id => walkers.get(id) || null, isCombatActive: () => combat,
    getActiveScene: () => scene, getActiveGrid: () => Array.from({ length: 40 }, () => Array.from({ length: 40 }, () => ({}))), roadExits: () => [],
    faceCameraAlong() {}, snapCamera() {}, showToast() {}, canOccupyAt: () => true,
    isDeepTile: () => false, isRoadTile: () => false,
    makeGenotype: () => ({}), makeCreatureEntity: () => null, despawnCreature() {},
    updateCreatureAnimFrame() {}, updateCreatureMesh() {},
    beginMovingSeat: () => { if (failSeat) { failSeat = false; return { ok: false, message: 'busy' }; } return { ok: true }; }, endMovingSeat: () => { ended++; },
  }, rig);
  window.NpcFollowing = {
    followers: () => followers.map(f => ({ ...f })),
    get followersVersion() { return followersVersion; },
  };
  window.WagonAudio = { create: () => ({ stop() {}, update() {} }) };
  window.WagonRoadCrossing = {
    inward: () => 0,
    arrivalPose: () => ({ x: 20, z: 20, heading: 0 }),
  };
  window.NpcCommandWheel = { openCustom: source => { wheel = source; } };
  window.WorldActionInputClaims = {
    setClaims: (owner, list) => { claims = list; },
    clearClaims: () => { claims = null; },
  };
  const driver = def.seats.findIndex(s => s.drives);
  const passenger = def.seats.findIndex(s => !s.drives);
  // Emulate a camera ray that selects a supplied seat candidate.
  window.InteractionTargeting = { focusCandidates: candidates => ({ candidate: candidates.find(c => c.index === aim) }) };
  return {
    api, sim, player, marks, driver, passenger, window,
    aimAt(index) { aim = index; },
    setArea(area) { currentArea = area; },
    transfer() {
      api.passengerWheel('wagon_wheel', 'press');
      pending.shift()();
      return wheel.options().find(option => option.id === 'reins').run();
    },
    ended: () => ended,
    failNextSeat() { failSeat = true; },
    rig,
    addFollower(id, x = 9, z = 11, mode = 'follow', kind = 'companion') {
      const walker = {
        rec: { id }, area: 'farm', catchup: 1.6, _wagonSeatIndex: null,
        root: { position: { x, y: 0, z }, rotation: { y: 0 } },
        legs: { standingPosteriorY: 0.5, update() {} },
        applyFacingDeadzone() {}, resetRouteState() {},
        transferToArea(area, spot) { this.area = area; this.root.position.x = spot.c + 0.5; this.root.position.z = spot.r + 0.5; },
      };
      walkers.set(id, walker);
      followers.push({ id, mode, kind });
      followersVersion++;
      return walker;
    },
    setFollowerMode(id, mode) {
      const f = followers.find(f => f.id === id);
      if (mode === 'dismiss') followers = followers.filter(f => f.id !== id);
      else if (f) f.mode = mode;
      followersVersion++;
    },
    setCombat(value) { combat = value; },
    walker: id => walkers.get(id),
    // Open the hold-X wheel through whichever route the current seat uses.
    options() {
      wheel = null;
      if (api.passenger !== null) api.passengerWheel('wagon_wheel', 'press');
      else claims.find(c => c.actionId === 'action3').onPress();
      pending.shift()();
      return wheel.options();
    },
  };
}

test('Take reins is available and works on either side of a tilted wagon', () => {
  for (const roll of [0, Math.PI / 2, -Math.PI / 2]) {
    const w = setup();
    w.sim.roll = roll;
    w.aimAt(w.driver);
    const prompt = w.api.seatInteraction();
    assert.ok(prompt, 'reins prompt missing at roll ' + roll);
    assert.equal(prompt.getButtons()[0].label, 'Take reins');
    assert.equal(prompt.promptRoot, w.marks[w.driver]);
    assert.equal(prompt.onAction('obj_sit').ok, true);
    assert.equal(w.api.driving, true);
    assert.equal(w.sim.roll, roll, 'taking reins must not snap wagon upright');
    assert.equal(w.api.seatInteraction(), null, 'cannot board twice');
  }
});

test('sideways passenger transfers directly to the reins without standing in the bed', () => {
  const w = setup();
  assert.equal(w.api.takeSeat(w.passenger).ok, true);
  w.sim.roll = Math.PI / 2;
  assert.equal(w.transfer(), true);
  assert.equal(w.ended(), 1);
  assert.equal(w.api.passenger, null);
  assert.equal(w.api.driving, true);
  assert.equal(w.sim.roll, Math.PI / 2);
});

test('normal mounting restrictions and tilted passenger-seat protection remain', () => {
  const w = setup();
  w.aimAt(w.driver);
  w.sim.roll = Math.PI / 2;
  w.player.x += 100;
  assert.equal(w.api.seatInteraction(), null);
  w.player.x -= 100;
  w.setArea('town');
  assert.equal(w.api.seatInteraction(), null);
  w.setArea('farm');
  w.player._freeJump = { phase: 'air' };
  assert.equal(w.api.seatInteraction(), null);
  delete w.player._freeJump;
  w.window.Mounts.rideState = 'mounted';
  assert.equal(w.api.seatInteraction(), null);
  w.window.Mounts.rideState = 'none';
  w.aimAt(w.passenger);
  assert.equal(w.api.seatInteraction(), null);
  // Even an already-resolved action must not let a passenger sit on its side.
  w.sim.roll = 0;
  const prompt = w.api.seatInteraction();
  assert.equal(prompt.getButtons()[0].label, 'Sit');
  w.sim.roll = Math.PI / 2;
  assert.equal(prompt.onAction('obj_sit').ok, false);
});

test('side boards are climbed from inside the bed, not from the ground', () => {
  // Outside, right against the boards: no climb footing and no wall-tumble perch into the bed.
  const outside = setup();
  outside.player.x = 10; outside.player.y = 10.9;
  assert.equal(outside.api.sideFootingAt(10, 10.9), null, 'no peek from outside the wagon');
  assert.equal(outside.api.sidePerchAt, undefined, 'thrownOut owns going over a side from the bed');

  // Standing at either edge of the bed: footing and the pinned body rise until the hips clear the boards
  // (real chassis TOP 0.465 + rise 0.395 = board top 1.3 + 0.06 - hip 0.5).
  for (const side of [1, -1]) {
    const w = setup();
    w.player.x = 10; w.player.y = 10 + side * 0.42; // Land at the bed's edge (deck.w = side * halfW).
    assert.equal(w.api.landAboard(), true);
    assert.equal(w.api.standing, true);
    assert.ok(Math.abs(w.api.sideFootingAt(w.player.x, w.player.y) - 0.86) < 1e-9, 'rise at side ' + side);
    let meshY = null;
    w.api.pinRider({ position: { set: (x, y) => { meshY = y; } } });
    assert.ok(Math.abs(meshY - 0.86) < 1e-9, 'body lifted at side ' + side);
    for (const speed of [0.7, 2, 4, -2]) { // Getting up and walking to the board while it rolls still peeks.
      w.sim.speed = speed;
      assert.ok(Math.abs(w.api.sideFootingAt(w.player.x, w.player.y) - 0.86) < 1e-9, 'peek while moving at speed ' + speed + ', side ' + side);
    }
    w.sim.speed = 0;
    w.sim.roll = 0.4;
    assert.equal(w.api.sideFootingAt(w.player.x, w.player.y), null, 'no peek while tipped/braced');
    w.sim.roll = 0;
  }

  // Mid-bed there is nothing to climb, and a seated rider does not peek either.
  const mid = setup();
  mid.player.x = 10; mid.player.y = 10;
  assert.equal(mid.api.landAboard(), true);
  assert.equal(mid.api.sideFootingAt(mid.player.x, mid.player.y), null, 'no rise mid-bed');
  const seatExit = setup();
  seatExit.player.x = 10; seatExit.player.y = 10.27; // Where intoBed leaves a rider standing up from a seat.
  assert.equal(seatExit.api.landAboard(), true);
  assert.equal(seatExit.api.sideFootingAt(seatExit.player.x, seatExit.player.y), null, 'standing up from a seat does not trigger the peek');
  seatExit.sim.speed = 3;
  assert.equal(seatExit.api.sideFootingAt(seatExit.player.x, seatExit.player.y), null, 'standing up from a seat on a moving cart still does not trigger the peek');
  const seated = setup();
  assert.equal(seated.api.takeSeat(seated.driver).ok, true);
  assert.equal(seated.api.sideFootingAt(seated.player.x, seated.player.y), null, 'no peek from a seat');
});

test('hold-X wheel offers every other seat from any seat, and swaps land there', () => {
  const ids = ['reins', 'seat:partner', 'seat:bedLeft', 'seat:bedRight'];
  for (let from = 0; from < 4; from++) {
    for (let to = 0; to < 4; to++) {
      if (from === to) continue;
      const w = setup();
      assert.equal(w.api.takeSeat(from).ok, true);
      const options = w.options();
      const seatIds = options.map(o => o.id).filter(id => id === 'reins' || id.startsWith('seat:'));
      assert.equal([...seatIds].sort().join(','), ids.filter(id => id !== ids[from]).sort().join(','),
        `from seat ${from} the wheel offers exactly the other seats`);
      assert.ok(options.some(o => o.id === 'off'), 'Hop off remains');
      const before = w.ended();
      assert.equal(options.find(o => o.id === ids[to]).run(), true, `swap ${from} -> ${to}`);
      assert.equal(w.api.driving, to === w.driver);
      assert.equal(w.api.passenger, to === w.driver ? null : to);
      assert.equal(w.ended() - before, from === w.driver ? 0 : 1, 'moving seat ended once per passenger-source swap');
    }
  }
});

test('seat swap guards: tipped, moving, cargo, area, and rollback', () => {
  // Tipped: passenger destinations vanish, reins remains reachable.
  const tipped = setup();
  assert.equal(tipped.api.takeSeat(tipped.driver).ok, true);
  tipped.sim.roll = Math.PI / 2;
  assert.equal(tipped.options().filter(o => o.id.startsWith('seat:')).length, 0,
    'no passenger destinations while sideways');
  const tippedPassenger = setup();
  assert.equal(tippedPassenger.api.takeSeat(tippedPassenger.passenger).ok, true);
  tippedPassenger.sim.roll = Math.PI / 2;
  assert.ok(tippedPassenger.options().some(o => o.id === 'reins'), 'reins reachable while sideways');

  // Moving/cruising: driver swaps to the back and the wagon carries on.
  const moving = setup();
  assert.equal(moving.api.takeSeat(moving.driver).ok, true);
  moving.sim.cruising = true; moving.sim.speed = 3;
  assert.equal(moving.options().find(o => o.id === 'seat:bedLeft').run(), true);
  assert.equal(moving.sim.cruising, true, 'cruising survives driver swap-out');
  assert.equal(moving.api.passenger, 2);

  // Rollback: beginMovingSeat refuses -> original seat restored, both directions.
  const refused = setup();
  assert.equal(refused.api.takeSeat(refused.driver).ok, true);
  refused.failNextSeat();
  assert.equal(refused.options().find(o => o.id === 'seat:partner').run(), false);
  assert.equal(refused.api.driving, true, 'driver keeps the reins when the swap is refused');
  const refusedPassenger = setup();
  assert.equal(refusedPassenger.api.takeSeat(refusedPassenger.passenger).ok, true);
  refusedPassenger.failNextSeat();
  assert.equal(refusedPassenger.options().find(o => o.id === 'seat:bedRight').run(), false);
  assert.equal(refusedPassenger.api.passenger, refusedPassenger.passenger, 'passenger restored when swap refused');

  // Wrong area: no seat options execute.
  const away = setup();
  assert.equal(away.api.takeSeat(away.passenger).ok, true);
  const opts = away.options();
  away.setArea('town');
  assert.equal(opts.find(o => o.id === 'reins').run(), false);
  assert.equal(away.api.passenger, away.passenger);
});

test('driving camera distance/lift come from the reins profile, not hidden wagon multipliers', () => {
  const w = setup();
  assert.equal(w.api.takeSeat(w.driver).ok, true);
  assert.equal(w.api.cameraDistanceScale, 1, 'no hidden 1.55 pull-back while driving');
  assert.equal(w.api.cameraLiftTiles, 0, 'no hidden +0.5 lift while driving');
});

test('forceLeave releases reins/passenger/bed state in place for involuntary exits', () => {
  for (const from of ['reins', 'passenger', 'bed']) {
    const w = setup();
    if (from === 'reins') assert.equal(w.api.takeSeat(w.driver).ok, true);
    else if (from === 'passenger') assert.equal(w.api.takeSeat(1).ok, true);
    else { w.player.x = 10; w.player.y = 10.42; assert.equal(w.api.landAboard(), true); }
    const px = w.player.x, py = w.player.y;
    assert.equal(w.api.forceLeave(), true, 'forceLeave from ' + from);
    assert.equal(w.api.driving, false, 'not driving after forceLeave from ' + from);
    assert.equal(w.api.passenger, null);
    assert.equal(w.api.standing, false);
    assert.equal(w.api.cameraTarget, null, 'camera target released from ' + from);
    assert.equal(w.player.x, px, 'player not teleported by forceLeave');
    assert.equal(w.player.y, py);
    assert.equal(w.api.forceLeave(), false, 'forceLeave is idempotent when not aboard');
  }
});

test('followers seat on reins take in order; extras follow on foot; occupied seats are refused', () => {
  const w = setup();
  const a = w.addFollower('a', 9, 11, 'follow', 'date');
  const b = w.addFollower('b', 9, 9);
  const c = w.addFollower('c', 11, 11);
  const d = w.addFollower('d', 11, 9);
  w.addFollower('waiting', 9, 10, 'wait');
  assert.equal(w.api.takeSeat(w.driver).ok, true);
  const occupants = w.api.seatOccupants;
  assert.deepEqual([...occupants.map(o => o?.id || null)], [null, 'a', 'b', 'c'],
    'date first, then companions in follow order, seats in def order');
  assert.equal(d._wagonSeatIndex, null, 'no room: extra keeps following on foot');
  // Boarding lerp lands in the seat with a seated pose.
  assert.equal(w.api.updatePassengerWalker(a, 0.45), true);
  assert.equal(w.api.seatOccupants[1].phase, 'seated');
  assert.ok(a._seatedPose && a._seatedStationKey === 'wagon-seat:partner');
  assert.equal(w.api.passengerSeatFor('a').activity, 'riding in the wagon');
  // Wheel offers no occupied seat; standing in the bed, prompts skip them too.
  const seatIds = w.options().map(o => o.id).filter(id => id.startsWith('seat:'));
  assert.deepEqual([...seatIds], [], 'no swap into a follower seat');
  assert.equal(w.api.standUp(), true);
  w.aimAt(1);
  assert.equal(w.api.seatInteraction(), null, 'occupied seat has no Sit prompt');
  assert.equal(w.api.takeSeat(1).ok, false, 'direct boarding refuses an occupied seat');
});

test('follower alights on dismiss at a stop, freeing the seat for the next follower', () => {
  const w = setup();
  const a = w.addFollower('a'); w.addFollower('b'); w.addFollower('c');
  const d = w.addFollower('d');
  assert.equal(w.api.takeSeat(w.driver).ok, true);
  for (const id of ['a', 'b', 'c']) w.api.updatePassengerWalker(w.walker(id), 0.45);
  // Dismissal at speed queues; the pin holds the seat.
  w.sim.speed = 3;
  w.setFollowerMode('a', 'dismiss');
  w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].queued, true, 'never eject at speed');
  const beforeX = a.root.position.x;
  w.api.updatePassengerWalker(a, 0.1);
  assert.ok(Math.abs(a.root.position.x - beforeX) < 1e-9, 'still pinned while moving');
  // Once stopped, alighting runs and the freed seat takes the extra follower.
  w.sim.speed = 0;
  w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].phase, 'alighting');
  assert.equal(w.api.updatePassengerWalker(a, 0.45), true);
  assert.equal(a._wagonSeatIndex, null);
  assert.equal(a._seatedStationKey, null);
  w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].id, 'd', 'extra follower promotes into the freed seat');
  assert.equal(d._wagonSeatIndex, 1);
});

test('player leaving the reins alights followers at a stop; combat at a stop does too', () => {
  const w = setup();
  const a = w.addFollower('a');
  assert.equal(w.api.takeSeat(w.driver).ok, true);
  w.api.updatePassengerWalker(a, 0.45);
  // Combat while moving: stay seated. Combat stopped: alight to cover.
  w.sim.speed = 3; w.setCombat(true); w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].phase, 'seated');
  w.sim.speed = 0; w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].phase, 'alighting');
  w.setCombat(false);
  w.api.updatePassengers(); // Retaking safety cancels the alight back to boarding.
  assert.equal(w.api.seatOccupants[1].phase, 'boarding');
  w.api.updatePassengerWalker(a, 0.45);
  // Hop off: follower steps down beside the stopped wagon.
  assert.equal(w.api.leave(), true);
  w.api.updatePassengers();
  assert.equal(w.api.seatOccupants[1].phase, 'alighting');
  w.api.updatePassengerWalker(a, 0.45);
  assert.equal(w.api.seatOccupants[1], null);
  assert.equal(a._wagonSeatIndex, null);
});

test('road crossing preserves seated followers', () => {
  const w = setup();
  const a = w.addFollower('a');
  assert.equal(w.api.takeSeat(w.driver).ok, true);
  w.api.updatePassengerWalker(a, 0.45);
  w.setArea('town');
  w.window.setTestCrossing({ to: 'town', from: 'farm', until: Date.now() + 10000 });
  w.window.finishTestCrossing();
  assert.equal(w.rig.area, 'town');
  assert.equal(a.area, 'town', 'follower transferred with the wagon');
  assert.equal(w.api.seatOccupants[1].id, 'a');
  assert.equal(w.api.seatOccupants[1].phase, 'seated');
  assert.equal(w.api.updatePassengerWalker(a, 0.016), true, 'pin resumes on the new map');
});
