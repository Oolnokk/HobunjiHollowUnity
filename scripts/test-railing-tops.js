#!/usr/bin/env node
'use strict';
// The tops of a fort's parapets can be stood on: every generated layout, with
// its tilt, lean and wonk, through the real jump controller. Porch and bridge
// railings are covered by test-walkable-elevation-surfaces.js.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8');
const TILE = 55, RAIL_H = 0.45, RADIUS = 0.17;
const window = { __hobunjiPlayerProfile: { worldId: 'w1' }, FormatUtils: { clamp: (v, a, b) => Math.max(a, Math.min(b, v)) } };
for (const file of ['ruined-fort-damage.js', 'ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-fort-furnishing.js', 'ruined-fort-loot.js', 'ruined-forts.js', 'swept-move.js']) {
  vm.runInNewContext(read(file), { window, console });
}
const { planFor, wallCollision, railTops } = window.RuinedForts._test;

function climber(plan) {
  const masonry = wallCollision(plan), OFF = 4; // Clear of the map's own edge.
  const solid = (x, z, half, feet) => masonry(x - OFF, z - OFF, half, feet);
  const rails = [...railTops(plan)].map(s => ({ ...s, minX: s.minX + OFF, maxX: s.maxX + OFF, minZ: s.minZ + OFF, maxZ: s.maxZ + OFF }));
  const W = 32, grid = Array.from({ length: W }, () => Array.from({ length: W }, () => ({ type: 'floor' })));
  const input = { x: 0, y: 0 };
  const player = { x: 0, y: 0, health: 100, angle: 0, knockbackT: 0, proneThrowT: 0 };
  const h = { player, input, solid, rails, deck: null };
  const w = { ...window,
    GridTileAccessors: { getActiveMinCol: () => 0, getActiveCols: () => W, getActiveRows: () => W, getActiveGrid: () => grid },
    AreaFootprintBlockers: {
      blocksBox: (_a, x, z, half, y) => solid(x, z, half, y),
      supportAt(_a, x, z, maxY) {
        let best = null;
        for (const s of rails) if (x > s.minX && x < s.maxX && z > s.minZ && z < s.maxZ && s.top <= maxY && !(best?.y > s.top)) best = { y: s.top, kind: 'rail', id: s.id };
        if (h.deck !== null && h.deck <= maxY && !(best?.y > h.deck)) best = { y: h.deck, kind: 'roof', id: 'roof' };
        return best;
      },
    },
    HobunjiCliffFallImpact: { resolve: () => ({}) },
  };
  vm.runInNewContext(read('player-jump.js'), { window: w, console, performance: { now: () => 1000 } });
  w.PlayerJump.init({ player, TILE, getCurrentArea: () => 'zone', getActiveGrid: () => grid, getMovementInput: () => input,
    isSolid: () => false, tileSurfaceYInArea: () => 0, worldSurfaceY: () => 0, canStartFreeJump: () => true, getMountRideState: () => 'none',
    canPlayerOccupyAtHeight: (x, y, feet) => !solid(x / TILE, y / TILE, 0.17, feet + 0.05) });
  h.jump = w.PlayerJump;
  h.advance = s => { for (let i = 0; i < s * 60; i++) w.PlayerJump.tick(1 / 60); };
  h.put = (x, z, topY) => {
    input.x = input.y = 0;
    Object.assign(player, { x: x * TILE, y: z * TILE });
    delete player._freeJump;
    assert(w.PlayerJump.enterRoofSupport({ area: 'zone', topY, col: Math.floor(x), row: Math.floor(z), balconyId: 'rail' }));
    Object.assign(player, { x: x * TILE, y: z * TILE });
  };
  return h;
}

let walked = 0, hopped = 0;
for (const variant of ['fort', 'tower']) for (let seed = 1; seed <= 4; seed++) {
  const plan = planFor(variant, seed, seed % 3), label = `${variant} ${seed}`;
  if (variant === 'fort') assert(railTops(plan).length > 10, `${label}: railings have tops`);
  const h = climber(plan);
  for (const [n, slab] of h.rails.entries()) {
    if (n % 2) continue; // Every other tile of railing is plenty.
    const cx = (slab.minX + slab.maxX) / 2, cz = (slab.minZ + slab.maxZ) / 2, alongX = slab.maxX - slab.minX > slab.maxZ - slab.minZ;
    if (h.solid(cx, cz, RADIUS, slab.top + 0.05)) continue; // The wall of a taller tower stands here.
    h.put(cx, cz, slab.top);
    h.advance(0.2);
    assert.equal(h.player.physicalFeetY, slab.top, `${label}: ${slab.id} holds whoever stands on it`);
    // Step off either side: never left hanging in, or stuck beside, the masonry.
    for (const side of [-1, 1]) {
      const ox = cx + (alongX ? 0 : side * 0.7), oz = cz + (alongX ? side * 0.7 : 0);
      if (h.solid(ox, oz, RADIUS, slab.top - RAIL_H + 0.05) || h.solid(ox, oz, RADIUS, slab.top + 0.05)) continue; // Masonry of the next section.
      if (h.rails.some(o => o !== slab && ox > o.minX - 0.1 && ox < o.maxX + 0.1 && oz > o.minZ - 0.1 && oz < o.maxZ + 0.1)) continue; // Another rail to walk onto.
      h.deck = slab.top - RAIL_H;
      h.put(cx, cz, slab.top);
      const travelled = () => ((alongX ? h.player.y : h.player.x) / TILE - (alongX ? cz : cx)) * side;
      h.input[alongX ? 'y' : 'x'] = side;
      for (let i = 0; i < 60 && travelled() < 0.65; i++) h.advance(1 / 60);
      h.input.x = h.input.y = 0;
      h.advance(0.6);
      const moved = travelled();
      assert(moved >= 0.65, `${label}: stepping off ${slab.id} (${side}) sticks at ${moved.toFixed(2)}`);
      assert.equal(h.player.physicalFeetY, h.deck, `${label}: stepping off ${slab.id} drops to the roof`);
      walked++;
      // From the roof beside it: walking is stopped, a jump lands on top.
      h.put(ox, oz, h.deck);
      h.input[alongX ? 'y' : 'x'] = -side;
      h.advance(0.6);
      assert.equal(h.player.physicalFeetY, h.deck, `${label}: ${slab.id} is not a step to walk up`);
      assert(h.jump.start(), `${label}: jump beside ${slab.id}`);
      h.advance(0.15);
      const run = h.input[alongX ? 'y' : 'x'];
      for (let i = 0; i < 90 && h.player._freeJump?.phase === 'air'; i++) { // Steer to stay over the railing.
        const off = (alongX ? h.player.y / TILE - cz : h.player.x / TILE - cx) * side;
        h.input[alongX ? 'y' : 'x'] = off > 0.05 ? run : 0;
        h.advance(1 / 60);
      }
      h.input.x = h.input.y = 0;
      assert(h.player.physicalFeetY > h.deck + RAIL_H - 0.12, `${label}: a jump lands on ${slab.id} (feet ${(h.player.physicalFeetY - h.deck).toFixed(2)} above the roof)`);
      hopped++;
      h.deck = null;
    }
  }
}
assert(walked > 200 && hopped > 200, `${walked} step-offs and ${hopped} jumps covered`);
console.log(`Railing tops: ${walked} step-offs and ${hopped} jumps onto fort parapets passed.`);
