#!/usr/bin/env node
'use strict';
// The shipped RuntimeFrameScheduler in a hidden window: js/coop-background.js keeps it going from a worker beat.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

let now = 0, next = 1, workers = [];
const native = new Map(), listeners = {};
const ctx = {
  console, clearTimeout, setTimeout: () => 0, // A hidden window's own timers never come in this test.
  performance: { now: () => now }, document: { hidden: false, addEventListener: (type, fn) => { listeners[type] = fn; } },
  requestAnimationFrame: fn => { native.set(next, fn); return next++; }, cancelAnimationFrame: id => native.delete(id),
  Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
  Worker: class { constructor() { this.acks = 0; workers.push(this); } postMessage() { this.acks++; } terminate() { this.dead = true; } },
};
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['runtime-frame-scheduler', 'coop-background']) vm.runInContext(read(`docs/js/${file}.js`), ctx);
const { CoopBackground: bg, RuntimeFrameScheduler: scheduler } = ctx;
const draw = () => { now += 16; const due = Array.from(native); native.clear(); for (const [, fn] of due) fn(now); };
const beat = () => { now += 33; workers[workers.length - 1].onmessage({ data: 0 }); };
const hide = value => { ctx.document.hidden = value; listeners.visibilitychange(); };

let frames = 0;
scheduler.setFrameDriver(() => { frames++; });
bg.install(); bg.install();
draw(); draw();
assert.equal(frames, 2, 'a visible window draws as before');

// Alone: a hidden window pauses, no worker.
hide(true);
assert.equal(workers.length, 0);
assert.equal(bg.running(), false);
hide(false); draw();

// With company it goes on, one frame per beat.
bg.keep(true);
assert.equal(bg.running(), false, 'visible: the browser does it');
frames = 0;
hide(true);
assert.equal(bg.running(), true);
beat(); beat(); beat();
assert.equal(frames, 3);
assert.equal(native.size, 1, 'exactly one browser frame stays requested');
assert.equal(workers[0].acks, 3, 'each beat is acknowledged, so beats cannot pile up');

// Cancelled callbacks stay cancelled; a failing one does not stop the beat.
let ran = 0;
ctx.cancelAnimationFrame(ctx.requestAnimationFrame(() => ran++));
const error = console.error; console.error = () => {};
ctx.requestAnimationFrame(() => { throw new Error('x'); });
ctx.requestAnimationFrame(() => ran++);
beat();
console.error = error;
assert.equal(ran, 1); assert.equal(frames, 4);

(async () => {
  let waited = false;
  const waiting = bg.wait(50).then(() => { waited = true; });
  beat(); await null; await null;
  assert.equal(waited, false);
  beat(); await waiting;
  assert.equal(waited, true, 'delays end on time although timers do not');

  // Shown again: the worker stops and there is one frame per drawn frame, not two.
  hide(false); frames = 0;
  assert.equal(workers[0].dead, true);
  draw(); draw();
  assert.equal(frames, 2);

  // Everyone left while hidden: pause again.
  hide(true); bg.keep(false);
  assert.equal(bg.running(), false);
  assert.ok(workers.every(worker => worker.dead));
  console.log('co-op background: ok');
})().catch(problem => { console.error(problem); process.exit(1); });
