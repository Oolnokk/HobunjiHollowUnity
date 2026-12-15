#!/usr/bin/env node
'use strict';
// Executes the real scheduler to prove opt-in cadence (everyMs) and perception (when) gating.
const assert = require('node:assert/strict');
const { buildScheduler } = require('./lib/runtime-frame-scheduler-fixture');
const { scheduler: S, runFrame } = buildScheduler();
let t = 0;
const frame = ms => { t += ms; runFrame(t); }; // Advance the deterministic native frame clock.

const counts = { every: 0, plain: 0, gated: 0, bad: 0 }; let visible = false; const since = [];
S.register('plain', () => counts.plain++);
S.register('every', ctx => { counts.every++; since.push(ctx.sinceLastRunMs); }, { everyMs: 100 });
S.register('gated', () => counts.gated++, { when: () => visible });
S.register('bad-gate', () => counts.bad++, { when: () => { throw new Error('gate broke'); } });

for (let i = 0; i < 30; i++) frame(16); // 480 ms of 16 ms frames.
assert.equal(counts.plain, 30, 'default subscribers still run every browser frame');
assert.ok(counts.every >= 4 && counts.every <= 6, 'everyMs:100 runs about every 100 ms, got ' + counts.every);
assert.ok(since.slice(1).every(ms => ms >= 100 && ms < 120), 'sinceLastRunMs reports accumulated time: ' + since);
assert.equal(counts.gated, 0, 'when() false skips the callback');
assert.equal(counts.bad, 30, 'a throwing when() fails open so the runtime keeps running');
visible = true; frame(16);
assert.equal(counts.gated, 1, 'when() true runs it again on the next frame');
const dbg = Object.fromEntries(S.getDebug().entries.map(e => [e.id, e]));
assert.equal(dbg.gated.skippedCalls, 30); assert.equal(dbg.every.everyMs, 100);
assert.equal(dbg.plain.skippedCalls, 0);
S.register('gated', () => counts.gated++, { everyMs: 50 }); // Re-registration keeps the earlier when() unless replaced.
visible = false;
frame(64); // Past the cadence threshold, so only the preserved perception gate can suppress execution.
assert.equal(counts.gated, 1, 're-registering cadence must retain the previous when predicate');
visible = true;
frame(16);
assert.equal(counts.gated, 2, 'the preserved gate resumes on visibility');
frame(16);
assert.equal(counts.gated, 2, 'the replacement cadence suppresses an early frame');
frame(48);
assert.equal(counts.gated, 3, 'the replacement cadence eventually dispatches');
assert.equal(S.getDebug().entries.find(e => e.id === 'gated').everyMs, 50);
console.log('runtime frame scheduler gating passed');
