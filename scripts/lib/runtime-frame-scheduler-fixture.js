'use strict';

// Deterministic native-RAF delivery for the real browser scheduler, shared by
// its lifecycle, phase-order and cadence tests. Each call creates a fresh VM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..'); // Resolve production modules independently of the caller's working directory.

function buildScheduler({ now = () => 0, globals = {} } = {}) {
  const frames = new Map(); // Pending native frame callbacks, removed before delivery.
  const cancelled = []; // Records native cancellation for teardown assertions.
  const errors = []; // Keeps reported runtime failures visible to tests.
  let nextHandle = 0; // Native RAF handles must be nonzero and unique.
  const context = vm.createContext({
    ...globals,
    window: globals.window || {},
    console: { error: (...args) => errors.push(args), warn: (...args) => errors.push(args) },
    performance: { now },
    requestAnimationFrame(callback) { const id = ++nextHandle; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { cancelled.push(id); frames.delete(id); },
  });
  function load(relativePath) {
    const filename = path.resolve(root, relativePath); // Execute the whole shipped module, not a regex-extracted function.
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  }
  load('docs/js/runtime-frame-scheduler.js');
  function runFrame(timestamp) {
    assert.equal(frames.size, 1, 'exactly one pending native RAF before frame delivery');
    const [id, callback] = frames.entries().next().value;
    frames.delete(id);
    callback(timestamp);
  }
  return { scheduler: context.window.RuntimeFrameScheduler, context, frames, cancelled, errors, runFrame, load };
}

module.exports = { buildScheduler };
