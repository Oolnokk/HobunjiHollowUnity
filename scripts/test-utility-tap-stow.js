'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = name => fs.readFileSync('docs/js/' + name, 'utf8');
const game = fs.readFileSync('docs/game.js', 'utf8'); // Execute the production desktop hold adapter in isolation from WebGL.

function harness(device, tool = 'weapon', mode = 'tool') {
  let now = 1000, timerId = 0, subscriber, stows = 0, viewChanges = 0; // Simulated clock and observed equipment/view mutations.
  const timers = new Map(), elements = []; // Drives the actual timeout callbacks and records visible slots.
  function surface() {
    const listeners = new Map();
    const el = {
      style: {}, className: '', removed: false,
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      emit(type, event) { for (const fn of listeners.get(type) || []) fn(event); },
      remove() { this.removed = true; },
      setPointerCapture() {},
    };
    el.classList = {
      add(name) { if (!el.className.split(' ').includes(name)) el.className += ' ' + name; },
      remove(name) { el.className = el.className.split(' ').filter(token => token !== name).join(' '); },
    };
    return el;
  }
  const utility = surface(), toolBtn = surface(); // Real touch gesture binds to these mocked DOM surfaces.
  const document = Object.assign(surface(), {
    documentElement: {}, body: { appendChild(el) { elements.push(el); } },
    createElement: surface, getElementById: id => id === 'btnUtilityMenu' ? utility : null,
  });
  const controller = {
    owner: 'gameplay', PRIORITY: { selection: 20 },
    subscribe(_name, callback) { subscriber = callback; return () => {}; },
    setOwner(owner) { this.owner = owner; },
  };
  const window = Object.assign(surface(), {
    innerWidth: 800, innerHeight: 600, ControllerInput: controller,
    InputBindings: { getCurrentBindings: () => ({ controller: { utilityMenu: 'Button12' } }) },
    ControllerUI: { isActive: () => false },
  });
  const view = { enabled: false }; // Character View starts off but must still be highlighted on every hold.
  const scope = vm.createContext({
    window, document, console, performance: { now: () => now },
    getComputedStyle: () => ({ getPropertyValue: () => '8px' }),
    setTimeout(fn, ms) { timers.set(++timerId, { fn, at: now + ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    desktopControlsConfig: () => ({ tapWindowMs: 350 }),
    heldOverflowSelection: null, releaseShoulderSurfPointerLock() {}, cursorlessMouseAimRequested: () => false,
  });
  vm.runInContext(read('world-action-input-claims.js'), scope);
  vm.runInContext(read('action-arc-ui.js'), scope);
  window.ActionArcUI.init({
    toolBtn, getHeldMode: () => mode, getActiveTool: () => tool,
    putAwayHeldEquipment() { stows++; mode = 'none'; window.SharedSelectionArch.close(); },
    getCurrentArea: () => 'home', characterViewMode: view,
    setCharacterViewMode(next) { viewChanges++; view.enabled = next; },
  });
  const start = game.indexOf('      const desktopTapWindowMs =');
  const end = game.indexOf('      const INPUT_DEFAULTS =', start);
  assert(start >= 0 && end > start);
  vm.runInContext(game.slice(start, end), scope);
  vm.runInContext(read('controller-selection-ui.js'), scope);
  const advance = ms => {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  const event = { code: 'KeyC', pointerId: 1, clientX: 800, clientY: 520, preventDefault() {} };
  const tick = (down, fresh = false, axes = [0,0,0,0]) => subscriber({
    pad: { index: 0, axes }, now, pressed: new Set(fresh ? ['Button12'] : []),
    isDown: key => down && key === 'Button12',
  });
  const phase = edge => {
    if (device === 'touch') utility.emit({press:'pointerdown', release:'pointerup', cancel:'pointercancel'}[edge], event);
    if (device === 'desktop') {
      if (edge === 'press') scope.routeDesktopHoldKey('c', event);
      else window.GameplayInputRouter.routePhysical(null, edge, { source: 'keyboard:KeyC', event });
    }
    if (device === 'controller') {
      if (edge === 'cancel') window.ControllerSelectionUI.cancel();
      else tick(edge === 'press', edge === 'press');
    }
  };
  return {
    phase, wait(ms) { advance(ms); if (device === 'controller') tick(true); },
    advance, tick, utility, event, window,
    stows: () => stows, viewChanges: () => viewChanges, mode: () => mode,
    arch: () => window.SharedSelectionArch.currentMode(),
    selection: () => elements.find(el => !el.removed && el.className.split(' ').includes('arc-active'))?.innerHTML,
  };
}

for (const device of ['desktop', 'controller', 'touch']) {
  for (const weapon of ['weapon', 'ranged']) {
    const h = harness(device, weapon);
    h.phase('press');
    h.wait(100);
    assert.equal(h.stows(), 0, device + ' must not holster on press');
    assert.equal(h.arch(), null);
    h.phase('release');
    h.phase('release');
    assert.equal(h.stows(), 1, device + ' holsters once on a short release');
    assert.equal(h.mode(), 'none');
    assert.equal(h.viewChanges(), 0);
    h.phase('press'); h.wait(100); h.phase('release');
    assert.equal(h.stows(), 1, 'already stowed remains stowed');
  }

  for (const mode of ['item', 'tool']) {
    const h = harness(device, 'axe', mode);
    h.phase('press'); h.wait(100); h.phase('release');
    assert.equal(h.stows(), 0, 'utility tap leaves farm tools and items untouched');
  }

  const h = harness(device);
  h.phase('press'); h.wait(349);
  assert.equal(h.arch(), null);
  h.wait(1);
  assert.equal(h.arch(), 'entries:utilities');
  assert.match(h.selection(), /Character View: Off/, device + ' initial entry');
  h.phase('release');
  assert.equal(h.viewChanges(), 1);
  assert.equal(h.stows(), 0);
  assert.equal(h.mode(), 'tool');
  assert.equal(h.arch(), null);
  h.phase('press'); h.wait(350);
  assert.match(h.selection(), /Character View: On/, 'reopening still selects Character View');
  h.phase('cancel');
  assert.equal(h.viewChanges(), 1, 'hold cancellation must not commit Character View');
  assert.equal(h.stows(), 0);
  assert.equal(h.arch(), null);

  const canceled = harness(device);
  canceled.phase('press'); canceled.wait(100); canceled.phase('cancel');
  canceled.wait(400); canceled.phase('release');
  assert.equal(canceled.stows(), 0);
  assert.equal(canceled.viewChanges(), 0);
  assert.equal(canceled.arch(), null, 'canceled short press never opens arch later');
}
const missed = harness('controller');
missed.phase('press'); missed.advance(400); missed.phase('release');
assert.equal(missed.stows(), 0, 'a delayed controller release cannot turn a long hold into a tap');
const drag = harness('touch');
drag.phase('press');
drag.utility.emit('pointermove', {...drag.event, clientX: drag.event.clientX - 20});
drag.phase('release');
assert.equal(drag.stows(), 0, 'short pointer drag is not a tap');
const multi = harness('desktop');
multi.phase('press');
multi.tick(true, true);
multi.phase('release');
multi.tick(false);
assert.equal(multi.stows(), 1, 'simultaneous utility sources cannot steal the first release');
assert.equal(multi.window.GameplayInputRouter.snapshot().physicalPresses.length, 0);
console.log('Utility tap/hold and Character View selection passed on keyboard, controller and touch.');
