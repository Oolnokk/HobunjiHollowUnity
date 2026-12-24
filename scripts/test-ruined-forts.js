#!/usr/bin/env node
'use strict';
// Ruined forts: every layout has a walkable courtyard reachable through the
// gate, the interior is connected, and casualties survive a save round trip.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = { __hobunjiPlayerProfile: { worldId: 'w1' } };
for (const file of ['ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-forts.js']) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js', file), 'utf8'), { window, console });
}
const forts = window.RuinedForts;
const { SIZES, layout, localeDef, exteriorPieces, INTERIOR, spawnPoints } = forts._test;

function reach(start, open) {
  const seen = new Set([start]), queue = [start];
  while (queue.length) {
    const [x, y] = queue.shift().split(',').map(Number);
    for (const key of [`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`]) {
      if (!seen.has(key) && open(key)) { seen.add(key); queue.push(key); }
    }
  }
  return seen;
}

for (let size = 0; size < SIZES.length; size++) {
  for (let seed = 1; seed <= 40; seed++) {
    const plan = layout(seed, size);
    const approach = `${plan.gate.x + 1},${plan.H}`;
    const inside = reach(approach, key => {
      const [x, y] = key.split(',').map(Number);
      return x >= 0 && y >= 0 && x < plan.W && y <= plan.H && !plan.solid.has(key);
    });
    assert(inside.has(`${plan.door.x},${plan.door.y}`), `size ${size} seed ${seed}: keep door unreachable from the gate`);
    assert(plan.courtyard.length >= 8, `size ${size} seed ${seed}: courtyard too small`);
    for (const t of plan.courtyard) assert(inside.has(`${t.x},${t.y}`), `size ${size} seed ${seed}: sealed courtyard tile`);
    for (const piece of plan.pieces) assert(piece.w > 0 && piece.h > 0 && piece.x >= 0 && piece.y >= 0
      && piece.x + piece.w <= plan.W && piece.y + piece.h <= plan.H, `size ${size} seed ${seed}: bad piece ${piece.id}`);
    assert.strictEqual(Object.keys(localeDef(plan).tiles).length, plan.W * (plan.H + 1));
  }
}

// Sections that touch at one height share a roof plane; arrow cover and camera
// boxes account for every solid tile while the gate stays open.
for (let seed = 1; seed <= 40; seed++) {
  const plan = layout(seed);
  for (const a of plan.sections) for (const b of plan.sections) {
    const side = (a.x + a.w === b.x || b.x + b.w === a.x) && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
    if (side && a.height === b.height) assert.strictEqual(a.tilt, b.tilt, `seed ${seed}: ${a.id}/${b.id} joins stay closed`);
  }
  const boxes = forts._test.solidBoxes(plan);
  for (const key of plan.solid) {
    const [x, y] = key.split(',').map(Number);
    assert(boxes.some(([x0, z0, x1, z1, bottom]) => bottom === 0 && x >= x0 && x < x1 && y >= z0 && y < z1), `seed ${seed}: no cover at ${key}`);
  }
  assert(!boxes.some(([x0, z0, x1, z1, bottom]) => bottom === 0 && plan.gate.x + 1.5 > x0 && plan.gate.x + 1.5 < x1 && plan.H - 0.5 > z0 && plan.H - 0.5 < z1), 'gate is open');
}

// Wall feet spread about a quarter tile past the footprint without enlarging the locale.
for (const variant of ['fort', 'tower']) {
  const plan = forts._test.planFor(variant, 3, 0);
  const edge = variant === 'tower' ? 1 : 0; // Outline of the west face; a tower's rubble lies loose beyond it.
  const feet = forts._test.exteriorPieces(plan).flatMap(p => p.surfaces.faces).flatMap(f => f.v)
    .filter(v => v[1] < 0.01 && Math.abs(v[0] - (edge - 0.25)) < 0.1);
  assert(feet.length > 4, `${variant} wall feet spread past the footprint`);
  assert.strictEqual(forts._test.localeDef(plan).cols, plan.W);
}

// Wonked surfaces: corners move, and every brick face has a stone backing.
const faces = exteriorPieces(layout(7)).flatMap(p => p.surfaces.faces);
assert(faces.some(f => f.tag === 'wall' && f.v.some(v => Math.abs(v[0] * 2 - Math.round(v[0] * 2)) > 0.01)), 'surfaces are wonked');
assert.strictEqual(faces.filter(f => f.tag === 'wall').length, faces.filter(f => f.tag === 'chimney').length);

const map = forts.makeMapData('map_i_fort_abc');
const floor = new Set(map.floor.map(t => t.join(',')));
const blocked = new Set(map.colliders.map(t => t.join(',')));
const walkable = reach(INTERIOR.exit.join(','), key => floor.has(key) && !blocked.has(key));
for (const spot of [INTERIOR.captain, ...INTERIOR.spawns]) assert(walkable.has(spot.join(',')), `interior spot ${spot} unreachable`);

// Towers: one lean, a diagonally broken top that stays above the door, a way in.
const { towerLayout, shearHeight, TOWER_INTERIOR } = forts._test;
for (let seed = 1; seed <= 40; seed++) {
  const plan = towerLayout(seed);
  const around = reach(`${plan.door.x},${plan.H}`, key => {
    const [x, y] = key.split(',').map(Number);
    return x >= 0 && y >= 0 && x < plan.W && y <= plan.H && !plan.solid.has(key);
  });
  assert(around.has(`${plan.door.x},${plan.door.y}`), 'tower door reachable');
  const tops = [[1, 1], [6, 1], [6, 6], [1, 6]].map(([x, z]) => shearHeight(plan, x, z));
  assert(Math.max(...tops) - Math.min(...tops) > 1.4, 'clear diagonal break');
  assert(plan.leanAmount > 0.1, 'visibly leaning');
}
const roofed = Array.from({ length: 200 }, (_, seed) => towerLayout(seed + 1)).filter(plan => plan.roofed);
assert(roofed.length > 110 && roofed.length < 170, `most towers keep a roof: ${roofed.length}/200`);
const canopy = forts._test.canopySections(roofed[0], 0, 0, 0);
assert(canopy.length === 1 && canopy[0].w === 5 && canopy[0].h === 5 && canopy[0].top > 4, 'one canopy across a tall tower');

// Tilted floors: visible but shallow, and continuous from room to room.
for (const mapId of ['map_i_fort_abc', 'map_i_fort_tower-abc']) {
  const data = forts.makeMapData(mapId);
  let low = Infinity, high = -Infinity, steepest = 0;
  for (const [c, r] of data.floor) for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
    const x = c + i / 4, z = r + j / 4, y = forts.floorHeightAt(mapId, x, z);
    low = Math.min(low, y); high = Math.max(high, y);
    steepest = Math.max(steepest, Math.abs(forts.floorHeightAt(mapId, x + 0.25, z) - y), Math.abs(forts.floorHeightAt(mapId, x, z + 0.25) - y));
  }
  assert(low >= -1e-6 && high > 0.15 && high < 0.6, `${mapId}: floor range ${low}..${high}`);
  assert(steepest < 0.15, `${mapId}: a step of ${steepest} in a quarter tile`);
}
assert.strictEqual(forts.floorHeightAt('map_i_house', 3, 3), 0);
const towerData = forts.makeMapData('map_i_fort_tower-abc');
const towerFloor = new Set(towerData.floor.map(t => t.join(',')));
const towerBlocked = new Set(towerData.colliders.map(t => t.join(',')));
const towerWalk = reach(TOWER_INTERIOR.exit.join(','), key => towerFloor.has(key) && !towerBlocked.has(key));
for (const spot of [TOWER_INTERIOR.captain, ...TOWER_INTERIOR.spawns]) assert(towerWalk.has(spot.join(',')), `tower spot ${spot} unreachable`);

// Partitioned dungeon: every room sits behind a door, and the vault is last.
for (const mapId of ['map_i_fort_abc', 'map_i_fort_tower-abc']) {
  const data = forts.makeMapData(mapId), interior = mapId.includes('tower') ? TOWER_INTERIOR : INTERIOR;
  const doors = new Set(data.doorTiles.map(t => t.join(',')));
  const tiles = new Set(data.floor.map(t => t.join(',')));
  const shut = reach(interior.exit.join(','), key => tiles.has(key) && !doors.has(key));
  assert(!shut.has(interior.captain.join(',')), `${mapId}: captain must be behind a door`);
  const grid = window.RuinedFortDungeon.makeGrid(data.cols, data.rows, data.floor, data.colliders.concat([interior.vault]));
  const beside = { x: interior.chest[0] + 0.5, z: interior.chest[1] + 1.5 };
  const from = { x: interior.exit[0] + 0.5, z: interior.exit[1] + 0.5 };
  assert.strictEqual(window.RuinedFortDungeon.path(grid, from, beside), null, `${mapId}: locked vault is sealed`);
  assert(window.RuinedFortDungeon.path(grid, from, { x: interior.captain[0] + 0.5, z: interior.captain[1] + 0.5 }), `${mapId}: route to captain`);
  const turn = window.RuinedFortDungeon.waypoint(grid, from, { x: interior.captain[0] + 0.5, z: interior.captain[1] + 0.5 });
  assert(turn === null || window.RuinedFortDungeon.clearLine(grid, from.x, from.z, turn.x, turn.z), `${mapId}: first leg is walkable`);
}

let saves = 0;
forts.init({ TILE: 32, save: () => saves++, showToast: () => {} });
const stamp = () => ({ site: { x: 10, y: 10, w: 15, h: 15 }, anchorX: 10, anchorY: 10 });
assert.strictEqual(forts.siteForZone('zone', 0, stamp), null, 'zero chance places nothing');
const hideout = forts.siteForZone('zone', 1, stamp);
assert(forts.isFortMapId(hideout.profile.mapId) && saves === 1);
hideout.state.hideoutGang = { ranks: ['captain', 'grunt', 'grunt', 'grunt', 'grunt', 'grunt'], deadSlots: [] };
const outside = spawnPoints(hideout.state, false), indoors = spawnPoints(hideout.state, true);
assert.strictEqual(outside.length + indoors.length, 6);
assert(indoors.some(p => p.slot === 0), 'captain waits inside');
const actor = { fortMapId: hideout.profile.mapId, hideoutSlot: 0 };
const vault = INTERIOR.vault, hideoutMap = hideout.profile.mapId, isTower = hideoutMap.includes('tower');
const [vc, vr] = isTower ? TOWER_INTERIOR.vault : vault;
assert(forts.doorLocked(hideoutMap, vc, vr), 'vault locked while the captain lives');
assert.strictEqual(forts.recordDeath(actor), true);
assert(!forts.doorLocked(hideoutMap, vc, vr), 'vault opens when the captain dies');
assert.strictEqual(forts.recordDeath(actor), false, 'a death is counted once');
const sentry = { fortMapId: hideout.profile.mapId, fortSentry: 1 };
assert.strictEqual(forts.recordDeath(sentry), true);
assert.strictEqual(forts.recordDeath(sentry), false);
assert.deepStrictEqual(JSON.parse(JSON.stringify(hideout.state.hideoutGang.deadSlots)), [0], 'sentries are outside the gang');
forts.restore(JSON.parse(JSON.stringify(forts.serialize())));
const again = forts.siteForZone('zone', 0, stamp); // A saved fort returns regardless of the roll.
assert.strictEqual(again.profile.mapId, hideout.profile.mapId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(again.state.hideoutGang.deadSlots)), [0]);
console.log('ruined forts OK');
