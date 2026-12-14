#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const game = fs.readFileSync('docs/game.js', 'utf8');
const jump = fs.readFileSync('docs/js/player-jump.js', 'utf8');
const climb = fs.readFileSync('docs/js/climb-system.js', 'utf8');
const extract = (source, name, next) => {
  const from = source.indexOf('function ' + name + '(');
  const to = source.indexOf('function ' + next + '(', from);
  assert(from >= 0 && to > from);
  return source.slice(from, to).trim();
};
let preflight = true, started = 0, fallen = 0;
const sweepContext = vm.createContext({ window: {} });
vm.runInContext(fs.readFileSync('docs/js/swept-move.js', 'utf8'), sweepContext);
const makeFall = new Function('sweptMove', 'tryStartKnockbackLedgeTransit', 'beginKnockbackLedgeFall',
  extract(game,'tryWindblownLedgeFall','driftIdleCreature') + '\nreturn tryWindblownLedgeFall;');
const tryFall = makeFall(sweepContext.window.SweptMove.sweptMove,
  (actor) => { started++; if (!preflight) return false; actor._knockbackLedgeAir = {}; return true; },
  (actor) => { fallen++; actor._knockbackLedgeFall = {source: actor._knockbackLedgeAir.source}; actor._knockbackLedgeAir = null; return true; });
const wind = { wind: true, windX: 1, windY: 0, windStrength: 10 };
const actor = { x: 0, y: 0 };
const clear = () => true, wall = x => x < 5;
assert.equal(tryFall(actor, {wind:false}, 10, 0, 1, wall), false);
assert.equal(tryFall(actor, {...wind, windStrength:0}, 10, 0, 1, wall), false);
assert.equal(tryFall(actor, wind, 10, 0, 1, clear), false);
assert.equal(tryFall(actor, { ...wind, windX: -1 }, 10, 0, 1, wall), false);
assert.equal(started, 0);
preflight = false;
assert.equal(tryFall(actor, wind, 10, 0, 1, wall), false);
assert.equal(actor.x, 0);
assert.equal(fallen, 0);
preflight = true;
assert.equal(tryFall(actor, wind, 10, 0, 1, wall), true);
assert.equal(actor._knockbackLedgeFall.source, 'windblown');
assert.equal(tryFall(actor, wind, 10, 0, 1, wall), false);
assert.equal(fallen, 1);
let impact;
const W = { FallSystem: {dropTiers: drop => drop / 2.5}, HobunjiCliffFallImpact: {resolve(entity, record){ impact = record; return {footing: 30}; }} };
const marks = new Function('window', extract(jump,'markWindFall','land') + '\nreturn {markWindFall, resolveUncontrolledLanding};')(W);
const state = {deliberate:true};
assert.equal(marks.resolveUncontrolledLanding(actor, state, 5), null);
marks.markWindFall(state, wind, 7);
assert.equal(state.windFall.startY, 7);
assert.equal(state.deliberate, false);
assert.equal(state.noGrab, true);
marks.resolveUncontrolledLanding(actor, state, 5);
assert.deepEqual(impact, {dropWorld:5,dropTiers:2,dirX:1,dirY:0});
assert(game.includes('tryWindblownLedgeFall(player, walkMotion'));
assert(game.includes('tryWindblownLedgeFall(c, motion'));
assert(jump.includes('markWindFall(state, supportedMotion, state.feetY)'));
assert(climb.includes("fallOffBalconyInAir({ x: dx, y: dz }, { x, z }, motion)"));
console.log('Windblown cliff falls: shared preflight, directional gate, single ownership, and landing impact passed.');


// Exercise the actual prone motion owner with controlled swept collision receipts.
{
  const from = game.indexOf('const windProneObstacleContacts');
  const to = game.indexOf('function advanceCreatureProneThrow', from);
  assert(from >= 0 && to > from);
  const hits = []; // Collision-strength receipts, independent of rendering and frame size.
  let dx = 0, blocked = false, amount = 50;
  const W = {
    ResourceSystem: {
      sampleWindblownProne: (_actor, out) => { Object.assign(out, { x: 1, y: 0, amount }); return true; },
      getAffliction: () => amount,
    },
    KnockbackCollisionImpact: { resolveStrength: (_actor, _descriptor, strength) => { hits.push(strength); } },
    FormatUtils: { clamp: (x, a, b) => Math.max(a, Math.min(x, b)) },
    GridTileAccessors: { getActiveMinCol: () => 0, getActiveCols: () => 100, getActiveRows: () => 100 },
  };
  const advance = new Function('window', 'TILE', 'PLAYER_RADIUS', 'canPlayerOccupy',
    'canOccupyCreatureGround', 'sweepKnockbackMotion', 'checkCreaturePitDeath',
    'knockbackCollisionDescriptorAt', 'knockbackImpactHooks', 'clearKnockbackLedgeMotion',
    'beginKnockbackLedgeFall', game.slice(from, to) + '\nreturn advanceWindblownProne;')(
    W, 64, 10, () => true, () => true,
    actor => ({ x: actor.x + dx, y: actor.y, blockedX: blocked }),
    () => false, () => ({ kind: 'stone' }), () => ({}), () => {}, () => {});
  for (const isPlayer of [true, false]) {
    const victim = { x: 100, y: 100 }; // Independent travel history for each actor.
    const step = (distance, hit) => { dx = distance; blocked = hit; advance(victim, .1, isPlayer); };
    const before = hits.length;
    step(30, false); step(20, true);
    assert.equal(hits.length, before, 'sub-tile contact must be harmless');
    step(0, true); step(40, false); step(24, true);
    assert.equal(hits.length, before + 1, 'exactly one tile of actual movement arms impact');
    assert.equal(hits.at(-1), 1, '50 Windblown produces one tile of collision strength');
    step(0, true); step(0, true);
    assert.equal(hits.length, before + 1, 'a pinned victim cannot repeatedly take impact damage');
    amount = 100;
    step(32, false); step(32, true);
    assert.equal(hits.length, before + 2, 'a full new tile of travel rearms impact');
    assert.equal(hits.at(-1), 2, '100 Windblown doubles collision strength');
    amount = 50;
  }
}
console.log('Windblown prone impacts: one-tile run-up, pinned contact suppression and severity scaling passed.');
