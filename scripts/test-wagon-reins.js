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
  const window = { Mounts: { rideState: 'none' } };
  let aim = null, wheel = null, currentArea = 'farm', ended = 0;
  const pending = [];
  const context = vm.createContext({
    window, setTimeout: callback => (pending.push(callback), pending.length),
    clearTimeout() {},
  });
  for (const file of ['vehicle-defs', 'wagon-sim', 'wagon-deck']) {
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
  const rig = { sim, area: 'farm', parts: { wagon: { rotation: { z: 0 } }, drop: 0 }, seatMarks: marks };
  window.attachTestRig({
    TILE: 1, player, surfaceY: () => 0, getCurrentArea: () => currentArea,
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
