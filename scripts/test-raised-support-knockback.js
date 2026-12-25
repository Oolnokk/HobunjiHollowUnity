#!/usr/bin/env node
'use strict';

// Shoves taken on a raised support (fort roofs, decks) run the real game sweeps
// and the real PlayerJump against a real ruined-fort roof: railings stop them,
// the roof keeps holding the body, and only an open edge starts a fall.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const game = read('docs/game.js');
const run = (file, window) => new Function('window', 'globalThis', read(file))(window, window);

function between(from, to) {
  const start = game.indexOf('      function ' + from + '('), end = game.indexOf('      function ' + to + '(', start);
  assert(start >= 0 && end > start, from + ' is still a game function');
  return game.slice(start, end);
}

const TILE = 55, ROOF = 2; // Roof tiles 2..5 on both axes; fort ground is y = 0.
const RAIL = 0.22, RAIL_H = 0.45;
const onRoof = (x, z) => x >= 2 && x < 6 && z >= 2 && z < 6;

function setup({ gap = false } = {}) {
  const grid = Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => ({ type: 'floor' })));
  const player = { x: 4 * TILE, y: 4 * TILE, health: 100, angle: 0, knockbackT: 0, proneThrowT: 0 };
  const impacts = [], falls = [];
  // The parapet runs along the roof's east edge (open when `gap`); the building below is solid.
  const blocksBox = (_area, x, z, half, y) => {
    if (y == null || y < ROOF - 0.2) return x + half > 2 && x - half < 6 && z + half > 2 && z - half < 6;
    return !gap && y < ROOF + RAIL_H - 0.1 && x + half > 6 - RAIL && x - half < 6 && z + half > 2 && z - half < 6;
  };
  const window = {
    FormatUtils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) },
    GridTileAccessors: { getActiveMinCol: () => 0, getActiveCols: () => 16, getActiveRows: () => 16, getActiveGrid: () => grid },
    AreaFootprintBlockers: { blocksBox, supportAt: (_a, x, z, maxY) => (onRoof(x, z) && ROOF <= maxY ? { y: ROOF, kind: 'roof', id: 'fort-roof' } : null) },
    KnockbackCollisionImpact: { cancel() {} },
    HobunjiCliffFallImpact: { resolve: (_p, fall) => { falls.push(fall); return {}; } },
  };
  run('docs/js/player-jump.js', window);
  run('docs/js/swept-move.js', window);
  window.PlayerJump.init({ player, TILE, getCurrentArea: () => 'zone', getActiveGrid: () => grid, getMovementInput: () => ({ x: 0, y: 0 }),
    isSolid: () => false, tileSurfaceYInArea: () => 0, worldSurfaceY: () => 0, canPlayerOccupyAtHeight: () => true });
  // The ground test the game would use: embedded in the building, it lets the body out through anything.
  const api = new Function('window', 'player', 'TILE', 'PLAYER_RADIUS', 'currentArea', 'sweptMove', 'canPlayerOccupy', 'resolveKnockbackCollision',
    'beginKnockbackLedgeFall', 'clearKnockbackLedgeMotion', 'tryStartKnockbackLedgeTransit', 'hostileObjects', 'companionObjects', 'animalObjects', 'corpseObjects',
    between('sweepKnockbackMotion', 'beginKnockbackLedgeFall') + between('advancePlayerKnockback', 'updateProneState')
    + '\nreturn { advancePlayerKnockback, advancePlayerProneThrow };')(
    window, player, TILE, 15, 'zone', window.SweptMove.sweptMove, () => true, (_e, swept) => { impacts.push(swept); return null; },
    () => false, () => {}, () => { throw new Error('terrain ledges do not apply on a roof'); }, [], [], [], []);
  assert(window.PlayerJump.enterRoofSupport({ area: 'zone', topY: ROOF, col: 4, row: 4, balconyId: 'fort-roof' }));
  // One frame, in updateMovement's order.
  const frame = (dt = 1 / 60) => {
    if (player.prone) {
      if (player._freeJump?.phase === 'air') window.PlayerJump.tick(dt);
      if (player.proneThrowT > 0) api.advancePlayerProneThrow(dt);
    } else if (!window.PlayerJump.tick(dt) && player.knockbackT > 0) api.advancePlayerKnockback(dt);
  };
  return { player, impacts, falls, frame, window };
}

const shove = (player, vx, vy = 0) => Object.assign(player, player.prone
  ? { proneThrowT: 0.34, proneThrowVX: vx, proneThrowVY: vy } : { knockbackT: 0.18, knockbackVX: vx, knockbackVY: vy });

for (const prone of [false, true]) for (const dt of [1 / 60, 0.1, 0.3]) {
  const label = `${prone ? 'prone' : 'standing'} at ${dt.toFixed(3)}s frames`;
  {
    const h = setup();
    h.player.prone = prone;
    shove(h.player, -120);
    for (let t = 0; t < 1; t += dt) h.frame(dt);
    assert(h.player.x < 4 * TILE - 15, `${label}: a shove across open roof still moves the body`);
    assert.equal(h.player._freeJump?.phase, 'supported', `${label}: the roof keeps holding it`);
    assert.equal(h.player.physicalFeetY, ROOF, `${label}: it never drops through the floor`);
  }
  {
    const h = setup();
    h.player.prone = prone;
    for (let hit = 0; hit < 4; hit++) { shove(h.player, 1100, 200); for (let t = 0; t < 1; t += dt) h.frame(dt); }
    assert(h.player.x / TILE < 6 - RAIL, `${label}: the railing holds against repeated hits`);
    assert.equal(h.player.physicalFeetY, ROOF, `${label}: still up on the roof`);
    assert.equal(h.impacts.length, 4, `${label}: each hit is a wall collision`);
    assert.equal(h.falls.length, 0);
  }
  {
    const h = setup({ gap: true });
    h.player.prone = prone;
    shove(h.player, 1100);
    let highest = 0, seenAir = false;
    for (let t = 0; t < 2; t += dt) { h.frame(dt); if (h.player._freeJump?.phase === 'air') { seenAir = true; highest = Math.max(highest, h.player.physicalFeetY); } }
    assert(h.player.x / TILE > 6, `${label}: an open edge can be shoved over`);
    assert(seenAir && highest > ROOF - 0.7, `${label}: that is a fall from roof height, not a snap to the ground`);
    assert.equal(h.player._freeJump, null, `${label}: it lands`);
    assert.equal(h.player.physicalFeetY, 0);
    assert.equal(h.falls.length, 1, `${label}: one landing impact`);
    assert(Math.abs(h.falls[0].dropWorld - ROOF) < 1e-6, `${label}: charged for the real drop`);
    assert(!(h.player.knockbackT > 0) && !(h.player.proneThrowT > 0), `${label}: no shove left over after landing`);
  }
}
console.log('raised-support knockback: roofs hold, railings stop shoves, open edges fall.');
