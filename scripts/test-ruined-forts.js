#!/usr/bin/env node
'use strict';
// Ruined forts: every layout has a walkable courtyard reachable through the
// gate, the interior is connected, and casualties survive a save round trip.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = { __hobunjiPlayerProfile: { worldId: 'w1' } };
for (const file of ['ruined-fort-damage.js', 'ruined-fort-interior.js', 'ruined-fort-dungeon.js', 'ruined-fort-furnishing.js', 'ruined-fort-loot.js', 'ruined-forts.js']) {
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

// Walkers collide with the wall planes as drawn: wonked, flared and leaning.
for (const variant of ['fort', 'tower']) for (let seed = 1; seed <= 20; seed++) {
  const plan = forts._test.planFor(variant, seed, 0), solid = forts._test.wallCollision(plan), built = forts._test.exteriorPieces(plan);
  for (const piece of built) for (const quad of piece.surfaces.outline || []) {
    const [a, b, c, d] = quad;
    if (Math.min(a[1], b[1]) > 0.6 || Math.max(c[1], d[1]) < 0.6) continue;
    const at = (low, high) => { const t = (0.6 - low[1]) / (high[1] - low[1]); return low.map((v, i) => v + (high[i] - v) * t); };
    const p = at(a, d), q = at(b, c), length = Math.hypot(q[0] - p[0], q[2] - p[2]);
    const x = (p[0] + q[0]) / 2, z = (p[2] + q[2]) / 2, nx = -(q[2] - p[2]) / length, nz = (q[0] - p[0]) / length; // Outward.
    if (Math.abs(x - plan.door.x - 0.5) < 1.5 && z > plan.door.y - 1) continue; // The doorway is closed off separately.
    const out = [x + nx * 0.06, z + nz * 0.06];
    const buried = built.some(o => o !== piece && o.surfaces.outline
      && plan.pieces.some(m => m.id === o.id && out[0] > m.x - 0.3 && out[0] < m.x + m.w + 0.3 && out[1] > m.y - 0.3 && out[1] < m.y + m.h + 0.3));
    assert(solid(x - nx * 0.06, z - nz * 0.06), `${variant} ${seed}: walk into the wall of ${piece.id}`);
    const rubble = (piece.surfaces.rubble || []).some(stone => { const v = stone.flat(); // Fallen stones block too.
      return out[0] > Math.min(...v.map(p => p[0])) - 0.02 && out[0] < Math.max(...v.map(p => p[0])) + 0.02
        && out[1] > Math.min(...v.map(p => p[2])) - 0.02 && out[1] < Math.max(...v.map(p => p[2])) + 0.02; });
    if (!buried && !rubble) assert(!solid(out[0], out[1]), `${variant} ${seed}: invisible wall outside ${piece.id}`);
  }
  assert(!solid(plan.door.x + 0.5, plan.door.y + 0.5, 0.2), `${variant} ${seed}: the door tile is standable`);
  // Parapets are railings: they stop a walker on that roof, not one below, and a jump clears them.
  for (const piece of built) for (const rail of piece.surfaces.rails || []) {
    const all = rail.flat(), mid = i => all.reduce((s, v) => s + v[i], 0) / all.length;
    const deck = Math.min(...all.map(v => v[1])), top = Math.max(...all.map(v => v[1]));
    const quad = rail[0], x = (quad[0][0] + quad[1][0] + mid(0) * 2) / 4, z = (quad[0][2] + quad[1][2] + mid(2) * 2) / 4;
    assert(solid(x, z, 0.1, deck + 0.1), `${variant} ${seed}: walk through a parapet on ${piece.id}`);
    assert(!solid(mid(0), mid(2), 0, top + 0.1), `${variant} ${seed}: parapet cannot be jumped on ${piece.id}`);
  }
  const top = variant === 'tower' ? 4.8 : 2.6;
  assert(!solid(3.5, 3, 0.2, top + 0.1), `${variant} ${seed}: roofs are walked on from above`);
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

// Furnishing: full footprints block, doorways stay clear, and nothing seals off
// a room, a lever or a doorway whatever the fort's seed.
const furnishing = window.RuinedFortFurnishing;
// Purposes move about: every fort has all of them, towers get every mix, and each
// one given to a room actually gets its furniture there.
const WANT = { larder: ['fortFoodShelfFurniture', 'fortCaskStackFurniture'], armory: ['fortWeaponTableFurniture'], alchemy: ['alchemyTableFurniture'], kitchen: ['campfireFurniture'] };
const mixes = { fort: new Set(), tower: new Set() };
for (let n = 0; n < 400; n++) for (const tower of [false, true]) {
  const mapId = `map_i_fort_${tower ? 'tower-' : ''}${(n * 7919 + 5).toString(36)}`;
  const uses = forts._test.purposesFor(mapId), rooms = (tower ? forts._test.TOWER_INTERIOR : INTERIOR).rooms;
  const pieces = forts._test.furnitureFor(mapId);
  mixes[tower ? 'tower' : 'fort'].add(JSON.stringify(uses));
  if (!tower) assert(new Set(Object.values(uses)).size === 4 && Object.values(uses).every(r => r !== null), `${mapId}: a fort has every room, each its own`);
  if (uses.kitchen !== null) assert(['armory', 'larder', 'alchemy'].every(use => uses[use] !== uses.kitchen), `${mapId}: the kitchen is its own room`);
  const fires = pieces.filter(p => p.itemKey === 'campfireFurniture');
  assert.strictEqual(fires.length, uses.kitchen === null ? 0 : 1, `${mapId}: only a kitchen has a fire`);
  for (const f of fires) {
    const [x0, y0, x1, y1] = rooms[uses.kitchen];
    assert(f.col === x0 || f.col === x1 || f.row === y0 || f.row === y1, `${mapId}: the fire stands clear of the walls`);
  }
  for (const [use, keys] of Object.entries(WANT)) {
    if (uses[use] === null) continue;
    const [x0, y0, x1, y1] = rooms[uses[use]];
    for (const key of keys) assert(pieces.some(p => p.itemKey === key && p.col >= x0 && p.col <= x1 && p.row >= y0 && p.row <= y1), `${mapId}: ${use} lacks ${key}`);
  }
}
for (const use of Object.keys(WANT)) assert.strictEqual(new Set([...mixes.fort].map(m => JSON.parse(m)[use])).size, 5, `a fort's ${use} moves among all five spare rooms`);
const towerMixes = new Set([...mixes.tower].map(m => Object.values(JSON.parse(m)).map(v => (v === null ? 0 : 1)).join('')));
assert.strictEqual(towerMixes.size, 15, 'every mix of tower rooms happens');
for (let n = 0; n < 600; n++) for (const tower of [false, true]) {
  const mapId = `map_i_fort_${tower ? 'tower-' : ''}${(n * 7919 + 5).toString(36)}`;
  const data = forts.makeMapData(mapId), plan = tower ? forts._test.TOWER_INTERIOR : INTERIOR;
  const clear = furnishing.clearTiles([...plan.doors, plan.exit], plan.rooms);
  const tiles = new Set(data.floor.map(t => t.join(',')));
  const solid = new Set(data.colliders.map(t => t.join(',')));
  const pieces = forts._test.furnitureFor(mapId); // Includes the larder, cask and weapon-table pieces js/ruined-fort-loot.js draws.
  assert(pieces.length >= (tower ? 8 : 36), `${mapId}: only ${pieces.length} pieces`);
  for (const f of data.furniture) { // Seats face into the room; chairs sit at something.
    if (!/^(chairSimple|benchLong)Furniture$/.test(f.itemKey)) continue;
    const dx = Math.round(Math.sin(f.rotY * Math.PI / 180)), dy = Math.round(Math.cos(f.rotY * Math.PI / 180));
    const ahead = furnishing.tilesOf(f).map(([c, r]) => [c + dx, r + dy].join(','));
    assert(ahead.some(spot => tiles.has(spot)), `${mapId}: ${f.itemKey} at ${f.col},${f.row} faces a wall`);
    if (f.itemKey === 'chairSimpleFurniture') assert(data.furniture.some(t => /tableSmall|desk/.test(t.itemKey)
      && furnishing.tilesOf(t).some(spot => ahead.includes(spot.join(',')))), `${mapId}: chair at ${f.col},${f.row} faces no table`);
  }
  const torches = forts._test.torchSpots(mapId);
  assert(torches.length >= plan.rooms.length - 1, `${mapId}: only ${torches.length} torches`);
  for (const t of torches) assert(tiles.has(`${t.col},${t.row}`) && !plan.doors.some(([c, r]) => c === t.col && r === t.row), `${mapId}: torch at ${t.col},${t.row}`);
  const stashes = forts._test.indoorStashes(mapId).map(String);
  assert(stashes.length <= 3, `${mapId}: indoor chests`);
  for (const spot of stashes) assert(tiles.has(spot), `${mapId}: chest ${spot} off the floor`);
  for (const spot of solid) if (spot !== plan.chest.join(',') && !stashes.includes(spot)) assert(!clear.has(spot), `${mapId}: ${spot} blocks a doorway`);
  const open = reach(plan.exit.join(','), key => tiles.has(key) && !solid.has(key));
  for (const key of tiles) if (!solid.has(key)) assert(open.has(key), `${mapId}: ${key} walled in by furniture`);
  for (const [c, r] of [plan.captain, ...plan.spawns, ...plan.levers, ...plan.ladderSpots.map(l => l.at)]) assert(open.has(`${c},${r}`), `${mapId}: ${c},${r} unreachable`);
  // Every lever can be reached without passing the barred door.
  const before = reach(plan.exit.join(','), key => tiles.has(key) && !solid.has(key) && key !== plan.barred.join(','));
  for (const [c, r] of plan.levers.concat(plan.ladderSpots.map(l => l.at))) assert(before.has(`${c},${r}`), `${mapId}: lever ${c},${r} is behind the bars`);
  assert(!before.has(plan.captain.join(',')), `${mapId}: bars do not protect the captain`);
}

for (const plan of [INTERIOR, forts._test.TOWER_INTERIOR]) {
  const taken = [plan.captain, plan.chest, ...plan.spawns, ...plan.levers.map(l => l.slice(0, 2)), ...plan.ladderSpots.map(l => l.at)].map(String);
  for (const spot of plan.stashes) assert(!taken.includes(String(spot)), `chest stash ${spot} is already used`);
}

// The vault's upgrade metals follow the garrison's stars (gang tier is stars - 1).
const asked = [];
window.DevRandomRuinDungeonChests = { rollUpgradeOre: chest => (asked.push(`${chest.formulaTier}:${chest.rewardRole}`), {}) };
for (const tier of [4, 5, 6, 7]) forts._test.vaultOre({ hideoutGang: { tier } });
assert.deepStrictEqual(asked, ['1:central', '2:central', '2:central', '3:central']);
delete window.DevRandomRuinDungeonChests;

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

// Tilted floors: visible but never deep in any one room, and continuous from
// room to room.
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
{ // Guards are only made for a fort some player is near; an area with no scene never holds the loading screen.
  const at = x => ({ TILE: 32, save() {}, showToast() {}, zoneScenes: new Map(), getPlayer: () => ({ x: x * 32, y: 15 * 32 }) });
  forts.init(at(50));
  assert(forts._test.playerNear({ anchorX: 10, anchorY: 10 }, 'zone'));
  assert.strictEqual(forts.preparingArrival('zone'), false);
  forts.init(at(60));
  assert(!forts._test.playerNear({ anchorX: 10, anchorY: 10 }, 'zone'));
  forts.init({ TILE: 32, save: () => saves++, showToast: () => {} });
}
const stamp = () => ({ site: { x: 10, y: 10, w: 15, h: 15 }, anchorX: 10, anchorY: 10 });
assert.strictEqual(forts.sitesForZone('zone', 0, stamp).length, 0, 'zero forts places nothing');
const [hideout] = forts.sitesForZone('zone', 1, stamp);
assert(forts.isFortMapId(hideout.profile.mapId) && saves === 1);
hideout.state.hideoutGang = { ranks: ['captain', 'grunt', 'grunt', 'grunt', 'grunt', 'grunt'], deadSlots: [] };
const outside = spawnPoints(hideout.state, false), indoors = spawnPoints(hideout.state, true);
assert.strictEqual(outside.length + indoors.length, 6);
assert(indoors.some(p => p.slot === 0), 'captain waits inside');
const actor = { fortMapId: hideout.profile.mapId, hideoutSlot: 0 };
const vault = INTERIOR.vault, hideoutMap = hideout.profile.mapId, isTower = hideoutMap.includes('tower');
const [vc, vr] = isTower ? TOWER_INTERIOR.vault : vault;
assert(forts.doorLocked(hideoutMap, vc, vr), 'vault locked while the captain lives');
const plan = isTower ? TOWER_INTERIOR : INTERIOR, [bc, br] = plan.barred;
assert(/Barred/.test(forts.doorLock(hideoutMap, bc, br).label), "captain's door starts barred");
Array.from({ length: plan.levers.length + plan.roofLevers.length }, (_, i) => i).forEach((i, _, all) => {
  assert.strictEqual(forts._test.pullLever(hideoutMap, i), all.length - i - 1);
  assert.strictEqual(forts._test.pullLever(hideoutMap, i), null, 'a lever pulls once');
  assert.strictEqual(forts.doorLocked(hideoutMap, bc, br), i < all.length - 1, 'door opens with the last bar');
});
assert.strictEqual(forts.recordDeath(actor), true);
assert(!forts.doorLocked(hideoutMap, vc, vr), 'vault opens when the captain dies');
assert.strictEqual(forts.recordDeath(actor), false, 'a death is counted once');
const sentry = { fortMapId: hideout.profile.mapId, fortSentry: 1 };
assert.strictEqual(forts.recordDeath(sentry), true);
assert.strictEqual(forts.recordDeath(sentry), false);
assert.deepStrictEqual(JSON.parse(JSON.stringify(hideout.state.hideoutGang.deadSlots)), [0], 'sentries are outside the gang');
forts.restore(JSON.parse(JSON.stringify(forts.serialize())));
const [again] = forts.sitesForZone('zone', 0, stamp); // A saved fort returns even if the count drops.
assert.strictEqual(again.profile.mapId, hideout.profile.mapId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(again.state.hideoutGang.deadSlots)), [0]);
assert.strictEqual(again.state.leversPulled.length, (p => p.levers.length + p.roofLevers.length)(isTower ? TOWER_INTERIOR : INTERIOR), 'pulled levers are saved');

// Every zone asks for several forts; one that cannot fit a fort becomes a tower.
const several = forts.sitesForZone('pair', 2, stamp);
assert.strictEqual(several.length, 2);
assert.notStrictEqual(several[0].profile.mapId, several[1].profile.mapId);
assert(several.every(f => f.state.variant === 'fort'), 'forts first when they fit');
const cramped = forts.sitesForZone('cramped', 2, locale => (locale.cols > 7 ? null : stamp())); // Forts, torn ones included, are 8+ tiles wide; towers 7.
assert.strictEqual(cramped.map(f => f.state.variant).join(), 'tower,tower', 'towers where no fort fits');
assert.strictEqual(forts.sitesForZone('full', 2, () => null).length, 0, 'no room, no fort');
assert.strictEqual(forts.openSeatTier('full', 2), null, 'a zone that could not fit a fort promises none');

// A saved fort that stands too close to another moves, keeping its state; with
// nowhere else to go it stays put.
const at = x => ({ site: { x, y: 0, w: 15, h: 15 }, anchorX: x, anchorY: 0 });
const [kept] = forts.sitesForZone('near', 1, () => at(0));
const spaced = (locale, rng, savedSite, key, crowded) => (savedSite ? (crowded ? at(savedSite.x) : null) : at(100));
const [moved] = forts.sitesForZone('near', 1, spaced);
assert.strictEqual(moved.profile.mapId, kept.profile.mapId);
assert.strictEqual(moved.state.anchorX, 100, 'a crowded saved fort moves');
const [stayed] = forts.sitesForZone('near', 1, (locale, rng, savedSite, key, crowded) => (savedSite && crowded ? at(savedSite.x) : null));
assert.strictEqual(stayed.state.anchorX, 100, 'no spaced ground: it stays');

// Roof access: every run of roof has exactly one way up, inside or out, from
// ground the player can reach or from a lower roof.
let indoorWays = 0, outdoorWays = 0;
const checkAccess = (plan, spots, label) => {
  const access = forts._test.accessPlan(plan, spots), ways = access.interior.concat(access.exterior);
  // Walking the ladders out from the ground reaches every run of roof.
  const reached = new Set();
  for (let more = true; more;) {
    more = false;
    for (const run of access.runs) if (!reached.has(run) && ways.some(w => {
      const other = run.includes(w.piece) ? w.from : run.includes(w.from) ? w.piece : undefined;
      if (run.includes(w.piece) && !w.from) return true; // Indoor ladder or one from the ground.
      return other && [...reached].some(r => r.includes(other));
    })) { reached.add(run); more = true; }
  }
  assert.strictEqual(reached.size, access.runs.length, `${label}: a roof run has no way up`);
  for (const w of access.exterior) {
    assert.strictEqual(Math.abs(w.top[0] - w.foot[0]) + Math.abs(w.top[1] - w.foot[1]), 1, `${label}: ladder foot beside its top`);
    if (w.from) assert(w.from.height < w.piece.height, `${label}: climbs from a lower roof`);
    else assert(plan.courtyard.some(t => t.x === w.foot[0] && t.y === w.foot[1]), `${label}: ladder stands on open ground`);
  }
  indoorWays += access.interior.length; outdoorWays += access.exterior.length;
  // No parapet (which does not collide) stands where a ladder crosses a roof edge.
  const built = forts._test.exteriorPieces(plan);
  for (const w of access.exterior) for (const [piece, tile, to] of [[w.piece, w.top, w.foot], [w.from, w.foot, w.top]]) {
    if (!piece) continue;
    const x = tile[0] + 0.5 + (to[0] - tile[0]) * 0.39, z = tile[1] + 0.5 + (to[1] - tile[1]) * 0.39; // Middle of the parapet's thickness.
    const faces = built.find(p => p.id === (plan.variant === 'tower' ? 'tower' : piece.id === 'gatehouse' ? 'gate_arch' : piece.id)).surfaces.faces;
    const blocking = faces.some(f => {
      if (f.tag !== 'wall') return false;
      const [xs, ys, zs] = [0, 1, 2].map(i => f.v.map(v => v[i]));
      // The tower leans, so compare in its unleaned frame.
      const lean = plan.variant === 'tower' ? Math.min(...ys) * plan.leanAmount : 0;
      const px = x + lean * (plan.lean?.x || 0), pz = z + lean * (plan.lean?.z || 0);
      return Math.min(...ys) > piece.height - 0.2 && Math.max(...ys) > piece.height + 0.2
        && px > Math.min(...xs) && px < Math.max(...xs) && pz > Math.min(...zs) - 0.05 && pz < Math.max(...zs) + 0.05
        && (to[1] !== tile[1] || (px > Math.min(...xs) - 0.05 && px < Math.max(...xs) + 0.05));
    });
    assert(!blocking, `${label}: parapet across the ladder on ${piece.id}`);
  }
  const stash = forts._test.stashPlan(plan, spots === INTERIOR.ladderSpots ? INTERIOR : TOWER_INTERIOR);
  assert.strictEqual(stash.roof.length + stash.indoor.length, 3, `${label}: three hidden chests`);
  const taken = access.interior.flatMap(w => [w.hatch, w.arrive]).concat(access.exterior.flatMap(w => [w.top, w.foot])).map(String);
  for (const s of stash.roof) assert(!taken.includes(String(s.tile)), `${label}: chest on a ladder`);
  const chosen = stash.roof.concat(stash.spots.filter(s => !s.piece && stash.indoor.includes(s.tile)));
  assert(chosen.some(s => s.cost === Math.max(...stash.spots.map(p => p.cost))), `${label}: one chest is as deep as the fort goes`);
  const places = stash.spots.reduce((set, s) => set.add(s.at), new Set());
  assert(new Set(chosen.map(s => s.at)).size >= Math.min(3, places.size), `${label}: chests are spread out`);
};
for (let seed = 1; seed <= 40; seed++) for (let size = 0; size < SIZES.length; size++) checkAccess(layout(seed, size), INTERIOR.ladderSpots, `fort ${seed}/${size}`);
for (let seed = 1; seed <= 60; seed++) { const plan = towerLayout(seed); if (plan.roofed) checkAccess(plan, TOWER_INTERIOR.ladderSpots, `tower ${seed}`); }
assert(indoorWays > 50 && outdoorWays > 50, `ladders are a mix: ${indoorWays} indoors, ${outdoorWays} outdoors`);

// Indoor and rooftop hidden chests use the same lock and reward handoff, even in combat.
{
  let area, combat = true, options = null, rewards = 0, saves = 0, collisionRemovals = 0;
  const parent = { add(mesh) { mesh.parent = this; } };
  forts.init({ getCurrentArea: () => area, inventory: {}, save: () => saves++ });
  const [{ state }] = forts.sitesForZone('zone_locktest', 1, stamp); // Use the real current fort lifecycle.
  saves = 0;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/world-action-input-claims.js'), 'utf8'), { window, console });
  window.GameplayInputRouter.configure({ isInCombat: () => combat });
  window.WildTreasure = {
    buildChestMesh: () => ({ position: { set() {} } }),
    registerChestCollision: () => () => collisionRemovals++,
  };
  window.ChestLockpicking = { open: next => { options = next; return true; } };
  window.BanditCamps = { awardChest: ({ award }) => { assert.strictEqual(award.bonusDrops, 1); rewards++; } };
  for (const [key, targetArea] of [['in0', state.mapId], ['roof0', state.zoneId]]) {
    area = targetArea;
    const chest = forts._test.hiddenChest(parent, state, key, { area, col: 1, row: 1, x: 1.5, y: 0, z: 1.5 });
    const button = chest.getButtons()[0];
    assert(window.GameplayInputRouter.isChestAction(button), 'fort lock has chest-specific ownership');
    assert(window.GameplayInputRouter.canOfferWorldAction(button), 'fort lock is offered in combat');
    const before = rewards;
    const result = chest.onAction(button.action);
    assert(result.deferMemberSave && !result.ok, 'interaction starts the lock, not loot');
    assert(options && options.valid());
    assert.strictEqual(options.resumeCompleted, false, 'a sealed chest cannot replay a completed historical lock');
    assert.strictEqual(rewards, before, 'starting or reopening a lock never grants loot');
    assert(chest.mesh.visible && !state.openedStashes?.includes(key));
    combat = false;
    assert(options.valid(), 'leaving combat does not invalidate the lock');
    combat = true;
    assert(options.valid(), 'entering combat does not bypass or invalidate the lock');
    area = 'other';
    options.onSuccess({ bonusDrops: 1 });
    assert.strictEqual(rewards, before, 'an invalid target cannot award loot');
    area = targetArea;
    options.onSuccess({ bonusDrops: 1 });
    assert.strictEqual(rewards, before + 1);
    assert(state.openedStashes.includes(key) && !chest.mesh.visible);
    assert.strictEqual(chest.getButtons().length, 0);
    options.onSuccess({ bonusDrops: 1 });
    assert.strictEqual(rewards, before + 1, 'a stale success cannot pay twice');
  }
  assert.strictEqual(saves, 2);
  assert.strictEqual(collisionRemovals, 1, 'only the indoor chest owns collision');
  delete window.WildTreasure;
  delete window.ChestLockpicking;
  delete window.BanditCamps;
  delete window.GameplayInputRouter;
  delete window.WorldActionInputClaims;
}

// Barricade Boards: rolled for fort chests only, and never again once owned or used.
{
  const key = 'battleTacticBarricade', inventory = {}, { rollBoards, BOARDS_CHANCE } = forts._test;
  let roll = 0, known = false;
  forts.init({ inventory });
  window.GameRandom = { random: () => roll };
  window.BattleTactics = { UNLOCK_ITEMS: { barricade: { key } } };
  window.TechniqueScrolls = { isBattleTacticUnlocked: () => known };
  for (const kind of ['vault', 'hidden']) {
    roll = BOARDS_CHANCE[kind] - 0.01; assert.strictEqual(rollBoards(kind)[key], 1);
    roll = BOARDS_CHANCE[kind]; assert.strictEqual(rollBoards(kind), null);
  }
  roll = 0; inventory[key] = 1; assert.strictEqual(rollBoards('vault'), null);
  inventory[key] = 0; known = true; assert.strictEqual(rollBoards('vault'), null);
  assert(!fs.readFileSync(path.join(__dirname, '../docs/config/shops/shop-stock.json'), 'utf8').includes(key), 'not sold');
}
// Severe damage: every kind is its own silhouette, torn ones take less ground,
// and what is left still works.
const damage = window.RuinedFortDamage;
for (let size = 0; size < SIZES.length; size++) {
  const silhouettes = new Set();
  for (let kind = 0; kind < damage.KINDS.length; kind++) for (let seed = 1; seed <= 6; seed++) {
    const plan = forts._test.planFor('fort', seed, size, kind), label = `${damage.KINDS[kind].id} ${seed}/${size}`;
    const torn = kind >= damage.WHOLE, area = plan.W * (plan.H + 1), full = SIZES[size][0] * (SIZES[size][1] + 1);
    assert(torn ? area < full * 0.8 : area === full, `${label}: footprint ${plan.W}x${plan.H}`);
    silhouettes.add(plan.pieces.map(p => [p.id, p.x, p.y, p.w, p.h].join(':')).sort().join() + JSON.stringify(plan.settle));
    assert(plan.pieces.some(p => p.id === 'keep' && p.w >= 5 && p.h === 4), `${label}: the keep stands`);
    assert(plan.courtyard.length >= 8, `${label}: courtyard ${plan.courtyard.length}`);
    for (const p of plan.pieces) assert(p.x >= 0 && p.y >= 0 && p.x + p.w <= plan.W && p.y + p.h <= plan.H, `${label}: ${p.id} inside`);
    // Each segment sinks by itself: none floats, none vanishes into the dirt, and they differ.
    const tips = new Set(), depths = [];
    for (const q of plan.sections) {
      const plane = damage.planeOf(q);
      tips.add(plane.gx.toFixed(3) + ',' + plane.gz.toFixed(3));
      for (const [x, z] of [[q.x, q.y], [q.x + q.w, q.y], [q.x, q.y + q.h], [q.x + q.w, q.y + q.h]]) depths.push(damage.sunk(plan, x, z, q));
    }
    assert(Math.max(...depths) < 0 && Math.min(...depths) > -damage.DEEPEST - 0.01, `${label}: depth ${Math.min(...depths)}..${Math.max(...depths)}`);
    assert(Math.max(...depths) - Math.min(...depths) > 0.4 && tips.size > 2, `${label}: segments tip differently`);
    for (const w of forts._test.accessPlan(plan, INTERIOR.ladderSpots).exterior) {
      if (!w.from) continue;
      const at = (piece, [x, z]) => damage.settle(plan, [x + 0.5, piece.height + piece.tilt.sx * (x + 0.5 - piece.tilt.cx) + piece.tilt.sz * (z + 0.5 - piece.tilt.cz), z + 0.5], piece)[1];
      assert(at(w.piece, w.top) - at(w.from, w.foot) > 0.1, `${label}: ladder from ${w.from.id} to ${w.piece.id} still climbs`);
    }
    // Rooms tip on their own too, and nothing tall stands under a wall that leans in.
    const lies = damage.rooms(plan, INTERIOR.rooms);
    assert(new Set(lies.map(l => l.sx.toFixed(3) + ',' + l.sz.toFixed(3))).size > 5, `${label}: rooms tip differently`);
    lies.forEach((l, i) => {
      const [x0, y0, x1, y1] = INTERIOR.rooms[i];
      assert(Math.abs(l.sx) * (x1 - x0 + 1) + Math.abs(l.sz) * (y1 - y0 + 1) <= 0.56, `${label}: room ${i} too deep`);
    });
    const furnished = window.RuinedFortFurnishing.furnish({ ...INTERIOR, overhang: lies.map(l => l.overhang) }, false, seed);
    for (const piece of furnished) {
      if (!/wardrobe|bookshelf|crateStack|copperBarrel|standingLamp|FoodShelf|CaskStack/.test(piece.itemKey)) continue;
      const i = INTERIOR.rooms.findIndex(([x0, y0, x1, y1]) => piece.col >= x0 && piece.col <= x1 && piece.row >= y0 && piece.row <= y1);
      const [x0, y0, x1, y1] = INTERIOR.rooms[i], side = lies[i].overhang;
      for (const [c, r] of window.RuinedFortFurnishing.tilesOf(piece)) {
        assert(!(side === 'w' && c === x0 || side === 'e' && c === x1 || side === 'n' && r === y0 || side === 's' && r === y1), `${label}: ${piece.itemKey} under the ${side} wall of room ${i}`);
      }
    }
    assert.strictEqual(forts._test.stashPlan(plan, INTERIOR).roof.length + forts._test.stashPlan(plan, INTERIOR).indoor.length, 3, label);
    const access = forts._test.accessPlan(plan, INTERIOR.ladderSpots), ways = access.interior.concat(access.exterior);
    for (const lever of INTERIOR.roofLevers) {
      const site = forts._test.leverSite(plan, access, lever);
      if (site) assert(ways.some(w => access.runs.find(r => r.includes(site.piece)).includes(w.piece)), `${label}: no way up to ${lever.tower}`);
    }
    const solid = forts._test.wallCollision(plan);
    assert(!solid(plan.door.x + 0.5, plan.door.y + 0.5, 0.2), `${label}: door tile standable`);
    for (const { surfaces } of forts._test.exteriorPieces(plan)) assert(surfaces.faces.every(f => f.v.flat().every(Number.isFinite)), label);
  }
  assert(silhouettes.size >= damage.KINDS.length, 'kinds differ');
}

// Tight ground: no whole fort fits, so a slot takes two ragged ones.
forts.restore(null);
const narrow = locale => (locale.cols >= 11 && locale.rows >= 12 ? null : { site: { x: 10, y: 10, w: locale.cols, h: locale.rows }, anchorX: 10, anchorY: 10 });
const ragged = forts.sitesForZone('tight', 1, narrow);
assert.strictEqual(ragged.length, 2, 'two ragged forts where one whole one will not go');
assert(ragged.every(f => f.state.variant === 'fort' && f.state.damage >= damage.WHOLE));
assert.notStrictEqual(ragged[0].state.damage, ragged[1].state.damage);
assert.notStrictEqual(ragged[0].state.mapId, ragged[1].state.mapId);
forts.restore(JSON.parse(JSON.stringify(forts.serialize())));
assert.strictEqual(forts.sitesForZone('tight', 1, narrow).map(f => f.state.mapId).join(), ragged.map(f => f.state.mapId).join(), 'both return');
// Roomy ground: whole-footprint forts, neighbours damaged differently.
const roomy = forts.sitesForZone('roomy', 2, stamp);
assert(roomy.every(f => f.state.damage < damage.WHOLE) && roomy[0].state.damage !== roomy[1].state.damage, 'neighbours differ');
// Banners: one per outer tower side plus two beside the door, fewer as towers fall.
{
  vm.runInNewContext(fs.readFileSync('docs/js/ruined-fort-banners.js', 'utf8'), { window });
  const banners = window.RuinedFortBanners;
  const whole = banners.sites(forts._test.planFor('fort', 7, 0, null), 3.6);
  assert.equal(whole.length, 10, 'four towers with two outer sides each, and the door');
  assert.equal(banners.sites(forts._test.planFor('tower', 7, 0, null), 3.6).length, 5);
  assert(banners.sites(forts._test.planFor('fort', 7, 0, 0), 3.6).length < whole.length, 'no banner for a fallen tower');
  // A wall tipped out over the banner frees it to swing; one tipped under it holds it out.
  const over = banners.swing(d => -banners.STANDOFF - 0.25 * d, banners.HEIGHT);
  const plumb = banners.swing(() => -banners.STANDOFF, banners.HEIGHT);
  const under = banners.swing(d => -banners.STANDOFF + 0.25 * d, banners.HEIGHT);
  assert(over.high - over.low > plumb.high - plumb.low + 0.15 && over.rest === 0, `overhang swings wide ${JSON.stringify([over, plumb])}`);
  const battered = banners.swing(d => -banners.STANDOFF + 0.25 * d / 2.5, banners.HEIGHT); // An upright fort wall.
  assert.equal(battered.rest, 0, 'an untipped wall leaves the banner plumb');
  assert(under.rest > 0.1 && under.low > 0.1, `it lies against a wall that juts out ${JSON.stringify(under)}`);
  // A tilted rod takes the corner under its lower end off the plumb cloth; a level one takes nothing.
  assert.equal(banners.wedge(0, 1, 2, 100, 200), null);
  assert.deepEqual(JSON.parse(JSON.stringify(banners.wedge(0.1, 1, 2, 100, 200))), [[0, 10], [100, 0], [0, 0]]);
  assert.deepEqual(JSON.parse(JSON.stringify(banners.wedge(-0.1, 1, 2, 100, 200))), [[100, 10], [0, 0], [100, 0]]);
  const edge = banners.ragEdge(Math.random, 100, 400);
  assert(edge.every(([x, y]) => x >= -5 && x <= 105 && y > 200 && y <= 400), 'only the foot is torn');
  // The cloth turns after frustum culling looked, so its sphere sits on the rod and holds it at every angle.
  const T = { Vector3: class { constructor() { this.x = this.y = this.z = 0; } }, Sphere: class { constructor(center, radius) { Object.assign(this, { center, radius }); } } };
  const corners = [[-0.5, 0.1], [0.5, 0.1], [-0.5, -2], [0.5, -2]];
  const at = axis => i => axis < 2 ? corners[i][axis] : 0;
  const sphere = banners.turningSphere(T, { attributes: { position: { count: 4, getX: at(0), getY: at(1), getZ: at(2) } } });
  for (let angle = -1.5; angle <= 1.5; angle += 0.1) for (const [x, y] of corners) {
    assert(Math.hypot(x - sphere.center.x, y * Math.cos(angle) - sphere.center.y, y * Math.sin(angle) - sphere.center.z) <= sphere.radius + 1e-9);
  }
  assert(sphere.radius < 2.1, 'and no wider than the cloth reaches');
}
console.log('ruined forts OK');

// A roof lever with no roof hangs indoors: off the other fittings, clear of
// doorways and reachable without passing the barred door.
{
  const tiles = new Set();
  for (const [x0, y0, x1, y1] of INTERIOR.rooms) for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) tiles.add(`${c},${r}`);
  for (const spot of INTERIOR.doors) tiles.add(String(spot));
  const taken = [INTERIOR.captain, ...INTERIOR.spawns, ...INTERIOR.levers.map(l => l.slice(0, 2)), ...INTERIOR.ladderSpots.map(l => l.at), ...INTERIOR.stashes].map(String);
  for (const { tower, indoors: [c, r] } of INTERIOR.roofLevers) {
    assert(tiles.has(`${c},${r}`) && !taken.includes(`${c},${r}`), `${tower}: indoor lever tile`);
    assert(INTERIOR.doors.every(([x, y]) => Math.abs(x - c) + Math.abs(y - r) > 1), `${tower}: indoor lever beside a door`);
  }
  let moved = 0;
  for (let kind = 0; kind < damage.KINDS.length; kind++) for (let seed = 1; seed <= 12; seed++) {
    const mapId = 'map_i_fort_' + (seed + kind * 100).toString(36), plan = forts._test.planForMap(mapId);
    const levers = forts._test.indoorLevers(mapId), access = forts._test.accessPlan(plan, INTERIOR.ladderSpots);
    const roofSites = INTERIOR.roofLevers.filter(lever => forts._test.leverSite(plan, access, lever)).length;
    assert.strictEqual(levers.length + roofSites, INTERIOR.levers.length + INTERIOR.roofLevers.length, `${mapId}: every lever is somewhere`);
    moved += levers.length - INTERIOR.levers.length;
  }
  assert(moved > 0, 'some roofs lose their lever indoors');
}

// A cleared fort stands abandoned for a few midnights, then a new gang moves in
// once nobody is there, with everything the last visit changed put back.
{
  let day = 10, occupied = false, area = 'town';
  const forgotten = [], discarded = [], removed = [];
  const lookout = { fortSentry: 0, health: 5 };
  const hostileObjects = new Set();
  window.BanditCamps = { campCivilDay: () => day, campZoneOccupied: () => occupied, forgetHideout: id => forgotten.push(id), invalidateHideoutRegistrations() {} };
  forts.init({ TILE: 32, save() {}, showToast() {}, hostileObjects, despawnCreature: c => removed.push(c), discardBuildingScene: id => discarded.push(id), getCurrentArea: () => area });
  forts.restore(null);
  const [fort] = forts.sitesForZone('quiet', 1, stamp), { state } = fort, mapId = fort.profile.mapId;
  hostileObjects.add(Object.assign(lookout, { fortMapId: mapId }));
  state.hideoutGang = { ranks: ['captain', 'grunt'], deadSlots: [] };
  Object.assign(state, { leversPulled: [0], lootTaken: { a: true }, treasureOpened: true });
  forts.recordDeath({ fortMapId: mapId, hideoutSlot: 1 });
  forts.recordDeath({ fortMapId: mapId, hideoutSlot: 0 });
  assert(state.occupantsCleared && state.clearedDay === 10, 'the clearing day is saved');
  assert(removed.includes(lookout) && !hostileObjects.has(lookout), 'lookouts flee');
  const { BLAZE_DAYS, blazeDay, ABANDONED_DAYS } = forts._test;
  assert.strictEqual(BLAZE_DAYS.length, ABANDONED_DAYS, 'one blaze size a day');
  for (let passed = 0; passed < ABANDONED_DAYS; passed++) {
    day = 10 + passed;
    assert.strictEqual(blazeDay(state), passed);
    if (passed) assert(BLAZE_DAYS[passed].scale < BLAZE_DAYS[passed - 1].scale, 'the flames die down');
  }
  day = 10;
  day = 10 + forts._test.ABANDONED_DAYS - 1;
  forts._test.sweepAbandoned();
  assert(state.occupantsCleared, 'still empty');
  day++; occupied = true;
  forts._test.sweepAbandoned();
  occupied = false; area = mapId;
  forts._test.sweepAbandoned();
  assert(state.occupantsCleared, 'nobody moves in around a player');
  area = 'town';
  forts._test.sweepAbandoned();
  assert(!state.occupantsCleared && !state.hideoutGang && !state.leversPulled && !state.lootTaken && !state.treasureOpened, 'the fort is reset');
  assert.deepStrictEqual([forgotten, discarded], [[mapId], [mapId]]);
}

// Every parapet carries flame origins, and a tower without railings burns along its walls.
for (const variant of ['fort', 'tower']) {
  const plan = forts._test.planFor(variant, 3, 0);
  const points = forts._test.parapetFirePoints(plan, 100, 200, 1);
  assert(points.length > 20, `${variant}: ${points.length} flame origins`);
  assert(points.every(p => p.x > 99 && p.x < 101 + plan.W && p.z > 199 && p.z < 201 + plan.H && p.y > 1.5), `${variant}: flames on the walls`);
}
console.log('ok - abandoned forts burn, then are reoccupied');

// Each new gang rearranges the rooms: purposes, fittings and levers move, and
// every lever stays reachable on the near side of the bars.
{
  forts.init({ TILE: 32, save() {}, showToast() {} });
  forts.restore(null);
  const [fort] = forts.sitesForZone('reroll', 1, stamp), mapId = fort.profile.mapId;
  const look = () => JSON.stringify([forts._test.purposesFor(mapId), forts._test.furnitureFor(mapId), forts._test.indoorLevers(mapId).map(l => l.at)]);
  const looks = new Set(), leverSpots = new Set();
  for (let occupation = 0; occupation < 8; occupation++) {
    fort.state.occupation = occupation;
    looks.add(look());
    const tiles = new Set();
    for (const [x0, y0, x1, y1] of INTERIOR.rooms) for (let r = y0; r <= y1; r++) for (let c = x0; c <= x1; c++) tiles.add(`${c},${r}`);
    for (const spot of INTERIOR.doors.concat([INTERIOR.exit])) tiles.add(String(spot));
    const solid = new Set(window.RuinedFortFurnishing.solidTiles(forts._test.furnitureFor(mapId)).map(String));
    const before = reach(INTERIOR.exit.join(','), key => tiles.has(key) && !solid.has(key) && key !== INTERIOR.barred.join(','));
    for (const { at: [c, r] } of forts._test.indoorLevers(mapId)) {
      assert(before.has(`${c},${r}`), `occupation ${occupation}: lever ${c},${r} unreachable`);
      leverSpots.add(`${c},${r}`);
    }
    const plan = forts._test.planForMap(mapId), access = forts._test.accessPlan(plan, INTERIOR.ladderSpots);
    const sites = forts._test.roofLeverSites(mapId, plan, access).filter(Boolean);
    assert.strictEqual(new Set(sites.map(s => String(s.tile))).size, sites.length, 'roof levers keep apart');
  }
  assert(looks.size >= 7, `occupations differ: ${looks.size}`);
  assert(leverSpots.size > 4, `levers move: ${leverSpots.size}`);
}

console.log('ok - a new gang rearranges the fort');

// Parapet rails hold the follow camera: a level look across a roof edge hits one.
{
  const plan = forts._test.planFor('fort', 3, 0), rails = exteriorPieces(plan).flatMap(p => p.surfaces.rails || []);
  assert.ok(rails.length, 'a fort roof has parapet rails');
  let built = null;
  const v3 = () => ({ setAttribute(name, value) { this[name] = value; }, computeBoundingSphere() {} });
  window.THREE = { BufferGeometry: function () { return v3(); }, Float32BufferAttribute: function (array) { this.array = array; },
    MeshBasicMaterial: function (o) { Object.assign(this, o); }, Mesh: function (geometry, material) { built = this; this.geometry = geometry; this.material = material; this.updateMatrixWorld = () => {}; }, DoubleSide: 2 };
  assert.strictEqual(forts._test.parapetProxy(plan, 10, 20, 5), built);
  assert.strictEqual(built.material.visible, false);
  const at = built.geometry.position.array, first = rails[0][0][0];
  assert.strictEqual(at.length, rails.reduce((n, rail) => n + rail.length, 0) * 18, 'two triangles per rail face');
  assert.strictEqual(String(at.slice(0, 3)), String([10 + first[0], 5 + first[1], 20 + first[2]]));
}
console.log('parapet camera proxy ok');
