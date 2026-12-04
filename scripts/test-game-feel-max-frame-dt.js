#!/usr/bin/env node
'use strict';

// GameFeel owns the per-frame dt cap gameLoop reads (default 40 ms, per-device override, bounded and persisted).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../docs/js/game-feel.js'), 'utf8');

function load(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const win = {};
  const context = {
    window: win,
    performance: { now: () => 0 },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { readyState: 'loading', addEventListener() {}, getElementById: () => null, body: null },
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(source, context, { filename: 'game-feel.js' });
  return { feel: win.GameFeel, store };
}

// Default: unchanged from the previous hard-coded 0.04.
{
  const { feel, store } = load();
  assert.equal(feel.maxFrameDt(), 0.04, 'default cap is 40 ms');
  assert.equal(store.size, 0, 'reading the default writes nothing');
}

// The lever: persisted, bounded, and restoring the default removes the key.
{
  const { feel, store } = load();
  assert.equal(feel.setMaxFrameDtMs(100), 100);
  assert.equal(feel.maxFrameDt(), 0.1);
  assert.equal(store.get('hobunjiMaxFrameDtMs'), '100');
  assert.equal(feel.setMaxFrameDtMs(1), 25, 'too small is held at 25 ms (above 40 fps, the cap can never throttle normal play)');
  assert.equal(feel.setMaxFrameDtMs(5000), 250, 'too large is held at 250 ms (a tab-switch hitch must not become one giant step)');
  assert.equal(feel.setMaxFrameDtMs('abc'), 40, 'garbage restores the default');
  assert.equal(store.has('hobunjiMaxFrameDtMs'), false, 'the default is not pinned in storage');
}

// A stored value is applied on load, and a corrupt one is ignored.
assert.equal(load({ hobunjiMaxFrameDtMs: '100' }).feel.maxFrameDt(), 0.1);
assert.equal(load({ hobunjiMaxFrameDtMs: 'nope' }).feel.maxFrameDt(), 0.04);
assert.equal(load({ hobunjiMaxFrameDtMs: '9999' }).feel.maxFrameDt(), 0.25);

// game.js feeds the cap into the clamp (execute the expression it ships rather than matching source text).
const gameSource = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const frameTiming = gameSource.match(/const elapsedFrameDt =[^;]+;[^\n]*\n\s*const rawFrameDt =[^;]+;/)?.[0];
assert.ok(frameTiming, 'gameLoop derives both wall time and capped simulation time');
const timing = (win, now, lastTime) => vm.runInNewContext(
  frameTiming + '\n({ elapsedFrameDt, rawFrameDt });', { window: win, Math, now, lastTime });
const clamp = (win, now, last) => timing(win, now, last).rawFrameDt;
assert.equal(timing({}, 1000, 0).elapsedFrameDt, 1, 'scene transitions can use the uncapped wall time');
assert.equal(timing({}, 20, 30).elapsedFrameDt, 0, 'backwards timestamps never rewind a transition');
assert.equal(clamp({}, 1000, 0), 0.04, 'without GameFeel the old 40 ms clamp applies');
assert.equal(clamp({ GameFeel: { maxFrameDt: () => 0.1 } }, 1000, 0), 0.1, 'a raised cap lets a 1 s frame advance 100 ms');
assert.equal(clamp({ GameFeel: { maxFrameDt: () => 0.1 } }, 20, 0), 0.02, 'a normal 20 ms frame is untouched by the cap');

console.log('GameFeel max frame dt test passed');
