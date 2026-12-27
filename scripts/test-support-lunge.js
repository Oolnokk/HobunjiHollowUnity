#!/usr/bin/env node
'use strict';
// Lunges on fort roofs, over every kind of damage and tilt: railings stop them
// at any pitch, and they always end on top of the masonry, never in it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8');
const TILE = 55, OFF = 6, SIZE = 34, RADIUS = 0.17, DT = 1 / 60;
const window = { __hobunjiPlayerProfile: { worldId: 'w1' }, FormatUtils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) } };
for (const file of ['ruined-fort-damage.js', 'ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-fort-furnishing.js', 'ruined-fort-loot.js', 'ruined-forts.js']) {
  vm.runInNewContext(read(file), { window, console });
}
const { planFor, wallCollision, railTops, roofPoint, exteriorPieces } = window.RuinedForts._test;

function yard(plan) {
  const solid = wallCollision(plan), grid = Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => ({ type: 'floor' })));
  const slabs = railTops(plan).map(s => ({ ...s }));
  for (const piece of plan.sections) for (let z = piece.y; z < piece.y + piece.h; z++) for (let x = piece.x; x < piece.x + piece.w; x++) {
    const [px, top, pz] = roofPoint(plan, piece, x, z);
    slabs.push({ top, minX: px - 0.5, maxX: px + 0.5, minZ: pz - 0.5, maxZ: pz + 0.5 });
  }
  const player = { x: 0, y: 0, health: 100, angle: 0, knockbackT: 0, proneThrowT: 0 }, input = { x: 0, y: 0 };
  const w = { GridTileAccessors: { getActiveMinCol: () => 0, getActiveCols: () => SIZE, getActiveRows: () => SIZE, getActiveGrid: () => grid },
    HobunjiCliffFallImpact: { resolve: () => ({}) } };
  for (const file of ['area-footprint-blockers.js', 'swept-move.js', 'player-jump.js', 'support-lunge.js']) vm.runInNewContext(read(file), { window: w, console, performance: { now: () => 1000 } });
  w.AreaFootprintBlockers.register('fort', { area: 'zone', // As ruined-forts.js registers it, plus its roof slabs.
    blocksBox: (x, z, half, y) => solid(x - OFF, z - OFF, half, y),
    railBlocks: (x, z, half, y) => solid(x - OFF, z - OFF, half, y, 'rail'),
    supportAt(x, z, maxY) {
      let best = solid.roofAt(x - OFF, z - OFF, maxY);
      for (const s of slabs) if (x - OFF > s.minX && x - OFF < s.maxX && z - OFF > s.minZ && z - OFF < s.maxZ && s.top <= maxY && !(best >= s.top)) best = s.top;
      return best === null ? null : { y: best, kind: 'roof', id: 'roof' };
    } });
  w.SweptMove.init({ stepPx: TILE * 0.25 });
  w.SupportLunge.init({ TILE });
  w.PlayerJump.init({ player, TILE, getCurrentArea: () => 'zone', getActiveGrid: () => grid, getMovementInput: () => input,
    isSolid: () => false, tileSurfaceYInArea: () => 0, worldSurfaceY: () => 0, canStartFreeJump: () => true, getMountRideState: () => 'none',
    canPlayerOccupyAtHeight: (x, y, feet) => !solid(x / TILE - OFF, y / TILE - OFF, RADIUS, feet + 0.05) });
  const { SupportLunge, PlayerJump, SweptMove } = w;
  const put = (x, z, y) => {
    player._freeJump = null;
    SupportLunge.clear(player);
    Object.assign(player, { x: (x + OFF) * TILE, y: (z + OFF) * TILE, lunging: false });
    assert(PlayerJump.enterRoofSupport({ area: 'zone', topY: y, col: Math.floor(x + OFF), row: Math.floor(z + OFF), balconyId: 'roof' }));
  };
  // The parts of game.js's lunge that move the body, frame by frame.
  function lunge(angle, tiles, rise, hop = 0, eachFrame = null) {
    const feet = SupportLunge.startFeetY(player), startX = player.x, startY = player.y, frames = 14;
    SupportLunge.begin(player, feet);
    if (feet === null) return null;
    Object.assign(player, { lunging: true, lungeVerticalTravelUnits: rise, lungeHopUnits: hop, lungeFlightWorldY: feet });
    PlayerJump.tick(DT);
    assert.equal(player._freeJump, null);
    for (let i = 1; i <= frames; i++) {
      const eased = 1 - Math.pow(1 - i / frames, 3), line = feet + rise * eased + hop * Math.sin(eased * Math.PI), prior = player.lungeFlightWorldY;
      const toX = startX + Math.cos(angle) * tiles * TILE * eased, toY = startY + Math.sin(angle) * tiles * TILE * eased;
      const moved = SweptMove.sweptMove(player.x, player.y, toX, toY, SupportLunge.sweep(player, toX, toY, line));
      player.x = moved.x; player.y = moved.y;
      SupportLunge.follow(player, line, prior);
      eachFrame?.();
    }
    player.lunging = false;
    return SupportLunge.settle(player);
  }
  function fall(eachFrame = null) { // Its gravity, until the body stands on something.
    for (let i = 0, speed = 0; i < 240 && Number.isFinite(player.lungeFlightWorldY); i++) {
      eachFrame?.();
      const floor = SupportLunge.landingFloor(player);
      speed += 22 * DT;
      SupportLunge.sink(player, floor?.y ?? 0, speed * DT);
      if (player.lungeFlightWorldY > (floor?.y ?? 0) + 0.005) continue;
      player.lungeFlightWorldY = null;
      if (floor) PlayerJump.acceptLungeLanding(floor);
    }
    return player._freeJump?.phase === 'supported' ? player._freeJump.feetY : 0;
  }
  return { solid, player, put, lunge, fall, SupportLunge, PlayerJump, SweptMove };
}

const side = (p, a, b) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const crosses = (p, q, a, b) => side(p, a, b) * side(q, a, b) < 0 && side(a, p, q) * side(b, p, q) < 0;
let lunges = 0, stopped = 0, jumped = 0, walked = 0;
const plans = [];
for (const seed of [1, 3, 5, 8, 10, 12]) for (const damage of [undefined, seed % window.RuinedFortDamage.KINDS.length]) plans.push([`fort ${seed}/${damage}`, planFor('fort', seed, seed % 3, damage)]);

for (const [label, plan] of plans) {
  const y = yard(plan), { player, solid } = y;
  const rails = exteriorPieces(plan).flatMap(({ id, surfaces }) => (surfaces.rails || []).map(rail => {
    const [x0, z0, x1, z1] = rail.box, alongX = x1 - x0 > z1 - z0, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
    const ends = alongX ? [[x0, mz], [x1, mz]] : [[mx, z0], [mx, z1]];
    for (const [x, z] of [...ends, [mx, mz]]) { // One tilted railing blocks along its whole length.
      const inX = x + Math.sign(mx - x) * 0.3, inZ = z + Math.sign(mz - z) * 0.3, foot = rail.deckAt(inX, inZ);
      assert(solid(foot[0], foot[2], RADIUS, foot[1] + 0.055), `${label}: the railing of ${id} has a gap`);
    }
    return { run: plan.sections.find(s => s.id === (id === 'gate_arch' ? 'gatehouse' : id)).tilt, ends: ends.map(([x, z]) => { const p = rail.deckAt(x + Math.sign(mx - x) * 0.35, z + Math.sign(mz - z) * 0.35); // Rounding its end is no crossing.
      return [p[0], p[2]]; }) };
  }));
  const roofs = new Map(); // Each run of joined roof, as its tiles' middles.
  for (const s of plan.sections) for (let z = s.y; z < s.y + s.h; z++) for (let x = s.x; x < s.x + s.w; x++) roofs.set(s.tilt, [...roofs.get(s.tilt) || [], roofPoint(plan, s, x, z)]);
  for (const piece of plan.sections) for (let k = 0; k < piece.w * piece.h; k += 7) {
    const x = piece.x + k % piece.w, z = piece.y + Math.floor(k / piece.w), [px, py, pz] = roofPoint(plan, piece, x, z);
    if (piece.id !== 'gatehouse') assert(solid(px, pz, 0, py - 0.5), `${label}: ${piece.id} is hollow under its roof`);
    if (solid(px, pz, RADIUS, py + 0.055)) continue; // A taller neighbour leans over this tile.
    for (let turn = 0; turn < 8; turn++) {
      const angle = turn * Math.PI / 4 + 0.1, [rise, hop] = [[0, 0], [0.5, 0], [1.6, 0], [0, 0.6]][(turn + k) % 4], where = `${label}: ${piece.id} ${k} turn ${turn} rise ${rise} hop ${hop}`;
      let last = [px, pz], left = false; // Past an open edge it is a leap, and may sail over the next roof's railings.
      const watch = () => {
        const at = [player.x / TILE - OFF, player.y / TILE - OFF];
        left ||= !roofs.get(piece.tilt).some(p => Math.abs(p[0] - last[0]) <= 0.51 && Math.abs(p[2] - last[1]) <= 0.51);
        if (!left) for (const rail of rails) if (rail.run === piece.tilt) assert(!crosses(last, at, ...rail.ends), `${where}: goes over a railing`);
        last = at;
      };
      y.put(px, pz, py);
      const ended = y.lunge(angle, 3.5, rise, hop, watch);
      if (rise === 0 && hop === 0 && ended === 'supported') assert(!Number.isFinite(player.lungeFlightWorldY) && player._freeJump, `${where}: stands on the roof the moment it ends`);
      const feet = y.fall(watch), at = [player.x / TILE - OFF, player.y / TILE - OFF];
      assert(!solid(at[0], at[1], 0, feet + 0.055), `${where}: ends inside the masonry (${at.map(v => v.toFixed(2))}, feet ${feet.toFixed(2)})`);
      lunges++;
      if (player._lungeRailed) stopped++;

      // From a jump over the same tile the railings can be cleared, but the masonry still holds.
      y.put(px, pz, py);
      assert(y.PlayerJump.start(), where);
      for (let i = 0; i < 8; i++) y.PlayerJump.tick(DT);
      assert(y.lunge(angle, 3.5, 0), `${where}: a lunge from a jump keeps its height`);
      // Walking on while it comes down is done at that height too.
      for (let i = 0; i < 4 && y.SupportLunge.aloftY(player) !== null; i++) {
        const next = [player.x + Math.cos(angle) * 6, player.y + Math.sin(angle) * 6];
        if (y.SupportLunge.canOccupyAloft(player, ...next)) { [player.x, player.y] = next; walked++; }
      }
      const low = y.fall(), end = [player.x / TILE - OFF, player.y / TILE - OFF];
      assert(!solid(end[0], end[1], 0, low + 0.055), `${where}: a jumping lunge ends inside the masonry (${end.map(v => v.toFixed(2))}, feet ${low.toFixed(2)})`);
      jumped++;
    }
  }
}
assert(lunges > 1000 && stopped > 300 && walked > 200, `${lunges} lunges, ${stopped} stopped, ${walked} steps`);
console.log(`Support lunges: ${lunges} off fort roofs (${stopped} held by railings) and ${jumped} from jumps all ended on top of the masonry.`);
