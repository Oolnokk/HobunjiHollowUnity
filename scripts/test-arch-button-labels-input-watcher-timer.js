#!/usr/bin/env node
'use strict';

// Regression for the RAF-ownership conversion of arch-button-labels.js's
// watchInputDevice: a forever requestAnimationFrame loop that only checked
// whether the last-used input device (mouse vs gamepad) changed becomes a
// 250ms setInterval poll instead, since that rare change never needed
// per-frame precision.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/arch-button-labels.js', 'utf8');
assert(!/requestAnimationFrame\(watchInputDevice\)/.test(source), 'watchInputDevice must no longer self-schedule a raw requestAnimationFrame');
assert(source.includes("requestAnimationFrame(refresh)"), 'queueRefresh\'s unrelated one-shot next-paint RAF must remain untouched');
assert(source.includes('setInterval(watchInputDevice, INPUT_DEVICE_POLL_MS)'), 'watchInputDevice must be driven by a real setInterval instead');

function buildFixture() {
  const intervals = [];
  let inputDevice = 'desktop';
  const windowObject = {
    ActionPromptUI: { getLastInputDevice: () => inputDevice },
    addEventListener() {},
    matchMedia: () => ({ matches: true }),
  };
  const documentObject = {
    readyState: 'complete',
    addEventListener() {},
    querySelectorAll: () => [],
    getElementById: () => null,
    body: {},
    createElement: () => ({ style: {}, appendChild(){}, classList: { add(){}, remove(){} } }),
    head: { appendChild() {} },
  };
  const sandbox = {
    window: windowObject,
    document: documentObject,
    console,
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    requestAnimationFrame() {},
    MutationObserver: class { observe() {} disconnect() {} },
    Math, Number, Object, Array, Set, Map, String, JSON,
  };
  windowObject.window = windowObject;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'arch-button-labels.js' });
  return { windowObject, intervals, setInputDevice: value => { inputDevice = value; } };
}

// --- install() starts exactly one interval-based watcher --------------------
{
  const { intervals } = buildFixture();
  assert.equal(intervals.length, 1, 'install() starts exactly one setInterval poll for the input device watcher');
  assert.equal(intervals[0].ms, 250, 'the poll runs on the documented 250ms cadence');
}

// --- Driving the poll callback with no device change queues no refresh -----
{
  const { intervals, windowObject } = buildFixture();
  let refreshCount = 0;
  const originalRefresh = windowObject.ArchButtonLabels.refresh;
  windowObject.ArchButtonLabels.refresh = (...args) => { refreshCount++; return originalRefresh(...args); };
  assert.doesNotThrow(() => intervals[0].fn(), 'the poll callback must tolerate an unchanged device without throwing');
}

// --- A device change queues a refresh ---------------------------------------
{
  const { intervals, setInputDevice, windowObject } = buildFixture();
  setInputDevice('controller');
  intervals[0].fn();
  assert.equal(windowObject.ArchButtonLabels.getInputDevice(), 'controller', 'watchInputDevice picks up the new last-used input device');
}

// Exercise the actual label decorator for the dynamically inserted outer-arch button.
{
  const frames = [];
  const handlers = {};
  const intervals = [];
  let device = 'desktop';
  let classWrites = 0; // Detects unnecessary observed class mutations on repeated decoration.
  const bindings = { desktop: { socialWheel: 'Shift+KeyQ' }, controller: { socialWheel: 'Button15' } };
  function element() {
    const classes = new Set();
    return {
      children: [], dataset: {}, textContent: '',
      get className() { return [...classes].join(' '); },
      set className(value) { classes.clear(); value.split(/\s+/).forEach(name => classes.add(name)); },
      classList: { contains: name => classes.has(name), toggle(name, on) { classWrites++; if (on) classes.add(name); else classes.delete(name); } },
      setAttribute() {},
      appendChild(child) { this.children.push(child); child.remove = () => { this.children.splice(this.children.indexOf(child), 1); }; },
      querySelector(selector) { return this.children.find(child => selector === ':scope > .' + child.className) || null; },
    };
  }
  const button = element();
  button.id = 'btnSocialActions';
  let selectorSeen;
  const window = {
    InputBindings: { getCurrentBindings: () => bindings },
    ActionPromptUI: { getLastInputDevice: () => device },
    addEventListener(name, callback) { handlers[name] = callback; },
  };
  const document = {
    readyState: 'complete', getElementById: () => null, body: {},
    head: { appendChild() {} }, createElement: element,
    querySelectorAll(selector) { selectorSeen = selector; return [button]; },
  };
  vm.runInNewContext(source, {
    window, document, MutationObserver: class { observe() {} },
    requestAnimationFrame: callback => frames.push(callback),
    setInterval: callback => intervals.push(callback),
  });
  const flush = () => { while (frames.length) frames.shift()(); };
  const snapshot = () => window.ArchButtonLabels.getDebug()[0];
  flush();
  assert(selectorSeen.includes('#toolSelect button'), 'dynamic social button is covered by the outer-arch selector');
  assert.equal(snapshot().meaning, 'SOCIAL');
  assert.equal(snapshot().bindingAction, 'socialWheel');
  assert.equal(snapshot().binding, '⇧Q');
  const settledClassWrites = classWrites; // Re-decoration must not generate another observed class mutation.
  window.ArchButtonLabels.refresh();
  flush();
  assert.equal(classWrites, settledClassWrites);
  bindings.desktop.socialWheel = null;
  handlers['hobunji-input-bindings-changed']();
  flush();
  assert.equal(snapshot().binding, '—');
  bindings.desktop.socialWheel = 'KeyG';
  handlers['hobunji-input-bindings-changed']();
  flush();
  assert.equal(snapshot().binding, 'G');
  device = 'controller';
  intervals[0]();
  flush();
  assert.equal(snapshot().binding, 'D→');
  bindings.controller.socialWheel = 'Button5';
  handlers['hobunji-input-bindings-changed']();
  flush();
  assert.equal(snapshot().binding, 'RB');
  bindings.controller.socialWheel = null;
  handlers['hobunji-input-bindings-changed']();
  flush();
  assert.equal(snapshot().binding, '—');
  device = 'touch';
  intervals[0]();
  flush();
  assert.equal(snapshot().binding, null);
  assert.equal(snapshot().meaning, 'SOCIAL');
}
// Exercise the real desktop adapter's capture handler, including an explicitly unbound action.
{
  const adapterSource = fs.readFileSync('docs/js/social-action-wheel-arch-adapter.js', 'utf8');
  const handlers = {};
  const bindings = { desktop: { socialWheel: null } };
  const routed = [];
  const window = {
    InputBindings: { getCurrentBindings: () => bindings, getDefaultBindings: () => ({ socialWheel: 'Shift+KeyQ' }) },
    addEventListener(name, callback) { handlers[name] = callback; },
    GameplayInputRouter: { routePhysical(action) { routed.push(action); } },
  };
  const document = { readyState: 'loading', addEventListener() {} };
  vm.runInNewContext(adapterSource, { window, document });
  const adapter = window.SocialActionWheelArchAdapter;
  const press = (code, shiftKey = false) => handlers.keydown({
    code, shiftKey, ctrlKey: false, altKey: false, metaKey: false,
    preventDefault() {}, stopImmediatePropagation() {},
  });
  assert.equal(adapter.getDebug().desktopBinding, null);
  press('KeyQ', true);
  assert.equal(routed.length, 0, 'unbound Social Actions must not intercept the old shortcut');
  bindings.desktop.socialWheel = 'KeyG';
  press('KeyQ', true);
  press('KeyG');
  assert.deepEqual(routed, ['socialWheel']);
  delete bindings.desktop.socialWheel;
  assert.equal(adapter.getDebug().desktopBinding, 'Shift+KeyQ');
  press('KeyQ', true);
  assert.deepEqual(routed, ['socialWheel', 'socialWheel']);
}
console.log('arch button labels input-device watcher and social binding checks passed');
