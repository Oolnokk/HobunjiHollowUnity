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
  const bindings = { desktop: { utilityMenu: device === 'mouse' ? 'Mouse2' : 'KeyC' }, controller: { utilityMenu: 'Button12' } }; // Live remap while a gesture is in flight.
  let threshold = 350; // Configurable selector threshold.
  const window = Object.assign(surface(), {
    innerWidth: 800, innerHeight: 600, ControllerInput: controller,
    InputBindings: { getCurrentBindings: () => bindings, resolveActionForButton: () => null },
    InputHoldTiming: { thresholdMs: () => threshold },
    ControllerUI: { isActive: () => false },
  });
  const view = { enabled: false }; // Character View starts off but must still be highlighted on every hold.
  const scope = vm.createContext({
    window, document, console, performance: { now: () => now },
    getComputedStyle: () => ({ getPropertyValue: () => '8px' }),
    setTimeout(fn, ms) { timers.set(++timerId, { fn, at: now + ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    desktopControlsConfig: () => ({ tapWindowMs: threshold }),
    inputBindings: bindings, areaLoadingGeneration: () => false,
    isDesktop: true, menuOpen: false, input: { keys: new Set() },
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
  const bindStart = game.indexOf('      function routeBoundGameplayPress('); // Actual viewport mouse dispatch, including world-action precedence.
  const bindEnd = game.indexOf('      function publishControllerStatus(', bindStart);
  vm.runInContext(game.slice(bindStart, bindEnd), scope);
  scope.routeGameplayInput = (id, phase, source, event) => window.GameplayInputRouter.routePhysical(id, phase, { source, event }); // Actual keyboard release forwards its original physical edge.
  const keyStart = game.indexOf("      window.addEventListener('keydown', (event) => {", game.indexOf('      let _shiftDownAt = null;'));
  const keyEnd = game.indexOf('      // Scroll wheel:', keyStart);
  assert(keyStart >= 0 && keyEnd > keyStart);
  vm.runInContext(game.slice(keyStart, keyEnd), scope); // Exercise the real remappable keyboard handler, not only its internal helper.
  vm.runInContext(read('controller-selection-ui.js'), scope);
  const advance = ms => {
    now += ms;
    for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.fn(); }
  };
  const event = { code: 'KeyC', key: 'c', pointerId: 1, clientX: 800, clientY: 520, preventDefault() {} };
  const tick = (down, fresh = false, axes = [0,0,0,0]) => subscriber({
    pad: { index: 0, axes }, now, pressed: new Set(fresh ? ['Button12'] : []),
    isDown: key => down && key === 'Button12',
  });
  const phase = edge => {
    if (device === 'touch') utility.emit({press:'pointerdown', release:'pointerup', cancel:'pointercancel'}[edge], event);
    if (device === 'desktop') {
      if (edge === 'press') window.emit('keydown', event);
      else if (edge === 'release') window.emit('keyup', event);
      else window.GameplayInputRouter.routePhysical(null, edge, { source: 'keyboard:' + event.code, event });
    }
    if (device === 'mouse') {
      if (edge === 'press') assert.equal(scope.routeBoundGameplayPress('desktop', 'Mouse2', 'mouse:2', event), true);
      else window.GameplayInputRouter.routePhysical(null, edge, { source: 'mouse:2', event });
    }
    if (device === 'controller') {
      if (edge === 'cancel') window.ControllerSelectionUI.cancel();
      else tick(edge === 'press', edge === 'press');
    }
  };
  return {
    phase, wait(ms) { advance(ms); if (device === 'controller') tick(true); },
    advance, tick, utility, event, window, bindings,
    sleepTimers(ms) { now += ms; }, setThreshold(ms) { threshold = ms; },
    selectionCount: () => elements.filter(el => !el.removed && el.className.split(' ').includes('arc-active')).length,
    stows: () => stows, viewChanges: () => viewChanges, mode: () => mode,
    arch: () => window.SharedSelectionArch.currentMode(),
    selection: () => elements.find(el => !el.removed && el.className.split(' ').includes('arc-active'))?.innerHTML,
  };
}

for (const device of ['desktop', 'controller', 'touch', 'mouse']) {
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

  const late = harness(device);
  late.phase('press'); late.sleepTimers(400); late.phase('release');
  assert.equal(late.stows(), 0, device + ' cannot classify a delayed long release as tap');
  late.wait(100);
  assert.equal(late.arch(), null, 'late release clears the unrun timer');

  const replaced = harness(device);
  replaced.phase('press'); replaced.wait(350);
  let unrelatedInvocations = 0;
  replaced.window.SharedSelectionArch.openEntries('other', [{id:'other', label:'Other', icon:'?', initial:true, onSelect:()=>unrelatedInvocations++}]);
  replaced.phase('release');
  assert.equal(unrelatedInvocations, 0, device + ' never commits a replacement arch');
  assert.equal(replaced.arch(), 'entries:other');
  assert.equal(replaced.stows(), 0);

  const competing = harness(device);
  competing.phase('press');
  competing.window.SharedSelectionArch.openEntries('other', [{id:'other', label:'Other', icon:'?', initial:true, onSelect:()=>unrelatedInvocations++}]);
  competing.wait(400); competing.phase('release');
  assert.equal(competing.arch(), 'entries:other', device + ' pending utility cannot replace another arch');
  assert.equal(unrelatedInvocations, 0);
  assert.equal(competing.stows(), 0);

  const customized = harness(device);
  customized.setThreshold(500); customized.phase('press');
  customized.wait(300); customized.setThreshold(200);
  customized.phase('release');
  assert.equal(customized.stows(), 1, device + ' uses the press-time threshold even if Settings changes mid-gesture');

  const spyglass = harness(device);
  spyglass.window.Spyglass = { isEquipped: () => true, stow() {}, endAim() {} };
  spyglass.phase('press'); spyglass.wait(350);
  assert.equal(spyglass.selectionCount(), 1, 'Character View is the only highlighted choice, even with a spyglass equipped');
  assert.match(spyglass.selection(), /Character View: Off/);
  spyglass.phase('release');
  assert.equal(spyglass.viewChanges(), 1);
  assert.equal(spyglass.stows(), 0);
}
const missed = harness('controller');
missed.phase('press'); missed.advance(400); missed.phase('release');
assert.equal(missed.stows(), 0, 'a delayed controller release cannot turn a long hold into a tap');
const remappedKey = harness('desktop');
remappedKey.bindings.desktop.utilityMenu = 'KeyM';
remappedKey.event.code = 'KeyM'; remappedKey.event.key = 'm';
remappedKey.window.QolHotkeys = {handleKey() { throw new Error('an explicitly bound Utility must win over the Map hotkey'); }};
remappedKey.phase('press'); remappedKey.wait(100);
remappedKey.bindings.desktop.utilityMenu = 'KeyC';
remappedKey.phase('release');
assert.equal(remappedKey.stows(), 1, 'remapped keyboard opener wins over menu hotkey and releases its original key');
const remapped = harness('mouse');
remapped.phase('press');
remapped.bindings.desktop.utilityMenu = 'Mouse1';
remapped.wait(100); remapped.phase('release');
assert.equal(remapped.stows(), 1, 'mouse release stays paired with original binding after remap');
const drag = harness('touch');
drag.phase('press');
drag.utility.emit('pointermove', {...drag.event, clientX: drag.event.clientX - 20});
drag.phase('release');
assert.equal(drag.stows(), 0, 'short pointer drag is not a tap');
const skippedMove = harness('touch');
skippedMove.phase('press'); skippedMove.event.clientX -= 20; skippedMove.phase('release');
assert.equal(skippedMove.stows(), 0, 'a pointerup displaced from the press cannot be a tap even without a move event');
const multi = harness('desktop');
multi.phase('press');
multi.tick(true, true);
multi.phase('release');
multi.tick(false);
assert.equal(multi.stows(), 1, 'simultaneous utility sources cannot steal the first release');
assert.equal(multi.window.GameplayInputRouter.snapshot().physicalPresses.length, 0);
console.log('Utility tap/hold and Character View selection passed on keyboard, mouse, controller and touch.');
