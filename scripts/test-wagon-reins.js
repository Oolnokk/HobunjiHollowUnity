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
  const window = { Mounts: { rideState: 'none' }, THREE: { Vector3, Quaternion: class {}, Euler: class {} } };
  let aim = null, wheel = null, currentArea = 'farm', ended = 0;
  const pending = [];
  const context = vm.createContext({
    window, setTimeout: callback => (pending.push(callback), pending.length),
    clearTimeout() {},
  });
  for (const file of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body']) {
    vm.runInContext(read('docs/js/vehicles/' + file + '.js'), context);
  }
  const source = read('docs/js/vehicles/wagon-prototype.js');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, 'window.attachTestRig = (d, r) => { deps = d; rig = r; };\n})();'), context);
  const api = window.WagonPrototype;
  api.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
  const def = window.VehicleDefs.wagon;
  const sim = window.WagonSim.create(10, 10, 0, def, window.VehicleDefs.drafts.uumkaoii);
  const marks = def.seats.map(() => ({}));
  const player = { x: 10, y: 10 };
  // Side boards either side of the bed (top 1.3, bed surface 0.62), wagon group at (10, 0, 10) facing +x.
  const board = side => ({ minU: -0.8, maxU: 0.5, minW: side * 0.42, maxW: side * 0.5, minY: 0.62, maxY: 1.3 });
  const rig = {
    sim, area: 'farm', seatMarks: marks,
    parts: {
      wagon: { rotation: { z: 0 }, position: { x: 10, y: 0, z: 10 }, updateWorldMatrix() {}, matrixWorld: {} },
      drop: 0, body: [board(1), { ...board(-1), minW: -0.5, maxW: -0.42 }],
    },
  };
  window.attachTestRig({
    TILE: 1, player, surfaceY: () => 0, getCurrentArea: () => currentArea, hipHeight: () => 0.5,
    aimPoint: () => aim,
    beginMovingSeat: () => ({ ok: true }), endMovingSeat: () => { ended++; },
  }, rig);
  window.NpcCommandWheel = { openCustom: source => { wheel = source; } };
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
    w.sim.speed = 2;
    assert.equal(w.api.sideFootingAt(w.player.x, w.player.y), null, 'no peek from a moving cart');
    w.sim.speed = 0;
    assert.ok(w.api.sideFootingAt(w.player.x, w.player.y) !== null, 'peek returns when it stops');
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
  const seated = setup();
  assert.equal(seated.api.takeSeat(seated.driver).ok, true);
  assert.equal(seated.api.sideFootingAt(seated.player.x, seated.player.y), null, 'no peek from a seat');
});
