#!/usr/bin/env node
'use strict';

// Executes docs/js/health-change-popups.js with a fake clock, timers and event
// bus: immediate changes show at once, gradual ones are summed and shown 240 ms
// after the last change, with one timer per character rather than one per event.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs/js/health-change-popups.js'), 'utf8');
let now = 0;
const timers = new Map();
let nextTimerId = 1;
let timersCreated = 0;
const listeners = new Map();
const shown = [];

function runDueTimers(until) {
  for (;;) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    timers.delete(due[0]);
    now = Math.max(now, due[1].at);
    due[1].callback();
  }
  now = until;
}

const window = {
  performance: { now: () => now },
  setTimeout(callback, delay) { const id = nextTimerId++; timersCreated++; timers.set(id, { callback, at: now + delay }); return id; },
  clearTimeout(id) { timers.delete(id); },
  addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
  WorldPopupText: { showChange(kind, delta, opts) { shown.push({ kind, delta, root: opts.root, at: now }); } },
};
window.window = window;
const context = vm.createContext(window);
vm.runInContext(source, context);

const player = { id: 'player' };
const playerMesh = { name: 'playerMesh' };
const npcRoot = { name: 'npc' };
const npc = { root: npcRoot };
window.HealthChangePopups.init({ getPlayer: () => player, getPlayerMesh: () => playerMesh });
window.HealthChangePopups.init({ getPlayer: () => player, getPlayerMesh: () => playerMesh }); // Re-init must not add a second listener.
assert.strictEqual(listeners.get('hobunji-resource-change').length, 1);
const emit = detail => listeners.get('hobunji-resource-change').forEach(fn => fn({ detail }));

// Immediate change shows at once on the player's mesh.
emit({ entity: player, delta: -12, immediate: true });
assert.deepStrictEqual(shown.map(s => [s.kind, s.delta, s.root]), [['damage', -12, playerMesh]]);
shown.length = 0;

// Sixty frames of regeneration at 16 ms: one timer, one summed popup 240 ms after the last change.
timersCreated = 0;
for (let i = 0; i < 60; i++) { emit({ entity: player, delta: 0.05, immediate: false }); runDueTimers(now + 16); }
assert.strictEqual(shown.length, 0, 'no popup while regeneration continues');
const lastChangeAt = now - 16;
runDueTimers(now + 1000);
assert.strictEqual(shown.length, 1);
assert.strictEqual(shown[0].kind, 'healing');
assert(Math.abs(shown[0].delta - 3) < 1e-9);
assert.strictEqual(shown[0].root, playerMesh);
assert(shown[0].at >= lastChangeAt + 240 && shown[0].at <= lastChangeAt + 240 + 16, 'shown about 240 ms after the last change');
assert(timersCreated <= 6, `expected a handful of timers, got ${timersCreated}`);
assert.strictEqual(window.HealthChangePopups.snapshot().pending, 0);
shown.length = 0;

// Tiny summed changes stay silent; other characters' damage belongs to hit owners.
emit({ entity: player, delta: 0.2, immediate: false });
emit({ entity: npc, delta: -5, immediate: false });
runDueTimers(now + 1000);
assert.strictEqual(shown.length, 0);
emit({ entity: npc, delta: 4, immediate: false });
runDueTimers(now + 1000);
assert.deepStrictEqual(shown.map(s => [s.kind, s.delta, s.root]), [['healing', 4, npcRoot]]);

console.log('health-change-popups: ok');
