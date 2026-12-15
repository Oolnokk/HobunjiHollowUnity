#!/usr/bin/env node
'use strict';

// Planar mine bands (stage 5): the shared UndergroundEnvironment descriptor,
// the PlanarSurfaces builders extracted from the ruin lich traditions, and
// MinePlanarEnvironment's Tothium ice/icicles and Hronium lava streams on real
// TownMine carves (production sculptor, generator and planner).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

// ── Minimal THREE for the runtime half ────────────────────────────────────
class Obj { constructor() { this.children = []; this.parent = null; this.position = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
  this.rotation = { set() {} }; this.scale = { set() {} }; this.userData = {}; this.visible = true; this.layers = { enable() {} }; this.matrix = {}; }
  add(c) { c.parent = this; this.children.push(c); } remove(c) { this.children = this.children.filter(x => x !== c); c.parent = null; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); } updateMatrix() {} }
class Geometry { constructor() { this.attributes = {}; this.disposed = false; } setAttribute(n, a) { this.attributes[n] = a; } setIndex(i) { this.index = i; } computeVertexNormals() {} computeBoundingSphere() {} dispose() { this.disposed = true; } }
const THREE = {
  Group: Obj, Object3D: Obj, BufferGeometry: Geometry,
  Mesh: class extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isMesh = true; } },
  InstancedMesh: class extends Obj { constructor(g, m, n) { super(); this.geometry = g; this.material = m; this.count = n; this.isMesh = this.isInstancedMesh = true; this.instanceMatrix = {}; } setMatrixAt() {} dispose() {} },
  Float32BufferAttribute: class { constructor(a, n) { this.array = a; this.itemSize = n; } },
  MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); } dispose() { this.disposed = true; } },
  DoubleSide: 2,
};

const config = JSON.parse(read('docs/config/town-mine.json'));
const ctx = { console, Date, Math, setTimeout, performance, THREE, fetch: async () => ({ ok: true, json: async () => config }) };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['player-air-motion-config', 'planar-surfaces', 'underground-environment', 'metal-reinforcement', 'cavern-sculptor', 'cavern-generator',
  'mine-keystone-chamber', 'mine-planar-environment', 'town-mine']) vm.runInContext(read(`docs/js/${file}.js`), ctx, { filename: `${file}.js` });
const UE = ctx.UndergroundEnvironment, MPE = ctx.MinePlanarEnvironment, mine = ctx.TownMine, gen = ctx.CavernGenerator;

// ── Descriptor ────────────────────────────────────────────────────────────
const t = f => UE.describe(mine.mapIdForFloor(f)).tradition;
assert.deepEqual([1, 60, 61, 70, 71, 80, 81, 90].map(t), [null, null, 'tothal', 'tothal', 'hronal', 'hronal', 'kanthic', 'kanthic'], 'planar bands by floor');
assert.deepEqual(plain(UE.describe(mine.mapIdForFloor(65))), { kind: 'mine', areaId: 'map_i_town_mine_f_065', tradition: 'tothal', planar: true, mineFloor: 65, mineTier: 7 });
ctx.DevRandomRuinLichThemes = { activeTheme: () => 'kanthic' };
assert.equal(UE.describe('map_i_dev_random_ruin').tradition, 'kanthic', 'ruins report their lich tradition through the same descriptor');
delete ctx.DevRandomRuinLichThemes;
assert.equal(UE.describe('map_i_den_x').kind, 'den');
assert.equal(UE.describe('map_hobunji_town').kind, null);

// Darkness compositor reads the descriptor instead of the ruin map id.
const fog = read('docs/js/cloud-forest-fog.js');
assert(/function planarTradition\(area\)[\s\S]*UndergroundEnvironment\?\.traditionOf/.test(fog), 'fog resolves planar traditions through UndergroundEnvironment');
assert(/isPlanarMineArea\(area\)\) \{[\s\S]{0,300}dungeonMistProfile\(tradition\)\.overlay/.test(fog), 'planar mines use the tradition darkness, incl. the real Kanthic profile');
assert(fog.includes('const ruinTradition = planarTradition(currentArea); // Ruins and planar mine bands share the tradition lantern policy.'), 'lantern policy follows the tradition');
assert(fog.includes("const kanthicVoid = fogTradition === 'kanthic';"), 'Kanthic void darkness applies to Kanthium floors too');
assert(fog.includes('MinePlanarEnvironment?.lightSources?.(currentArea)'), 'planar mine light pools drawn by the tradition light-mask path');

// ── Extraction: the ruin uses the shared builders ─────────────────────────
const lich = read('docs/js/dev-random-ruin-lich-themes.js'), puzzles = read('docs/js/dev-random-ruin-simple-puzzles.js');
assert(lich.includes('const ICE_PHYSICS = PS.ICE_PHYSICS;') && lich.includes('PS.icicleClusterGeometry(THREE') && lich.includes('PS.createIceMaterial(THREE)'), 'lich themes delegate ice/icicles');
assert(!/function curvedCapGeometry|function clusterGeometry|function createLavaMaterial|function lavaSurfaceGeometry/.test(lich + puzzles), 'no duplicate builders left in the ruin');
assert(puzzles.includes('window.PlanarSurfaces.createLavaMaterial(THREE') && puzzles.includes('window.PlanarSurfaces.lavaSurfaceGeometry(THREE'), 'ruin lava uses the shared material/geometry');
const html = read('docs/index.html');
for (const file of ['planar-surfaces', 'underground-environment', 'mine-planar-environment']) assert(html.includes(`js/${file}.js?v=`), `${file}.js is loaded`);
assert(html.indexOf('js/planar-surfaces.js') < html.indexOf('data-classic-group="ruin-runtime"') || html.indexOf('js/planar-surfaces.js') < html.indexOf('js/cloud-forest-fog.js'), 'shared builders load before the ruin runtime');
assert(html.indexOf('js/underground-environment.js') < html.indexOf('js/cloud-forest-fog.js'), 'descriptor loads before the fog compositor');
assert(html.indexOf('js/mine-planar-environment.js') < html.indexOf('js/town-mine.js'), 'planner loads before TownMine');
const game = read('docs/game.js');
assert(game.includes('window.MinePlanarEnvironment?.build?.({ THREE, scene: bScene, mapId, mapData, grid: bGrid })'), 'mine scene builds the planar environment');
assert(game.includes('window.MinePlanarEnvironment?.dispose?.(mapId)') && game.includes('window.MinePlanarEnvironment?.update?.(dt)'), 'disposed with the floor, ticked each frame');
assert(game.includes('window.MinePlanarEnvironment?.movementPhysicsAt?.(currentArea'), 'Tothium ice uses native ice traction');
assert(read('docs/js/town-mine-descent.js').includes('tile.planarHazard'), 'descent holes never open in lava');

// ── Jump reach comes from the player's base air motion ────────────────────
const base = ctx.PlayerAirMotionConfig.BASE;
const reach = base.airTilesPerSecond * 2 * base.jumpLaunchSpeed / base.jumpGravity;
assert(Math.abs(MPE.baseJumpReachTiles() - reach) < 1e-9, 'reach derives from PlayerAirMotionConfig.BASE (no buffs)');
assert.equal(MPE.maxJumpableGapTiles(), Math.floor(reach * .85 - .34));
assert(MPE.maxJumpableGapTiles() >= 1 && MPE.maxJumpableGapTiles() <= 2, `streams stay narrow (${MPE.maxJumpableGapTiles()} tiles)`);
{ // The traversal check itself.
  const floorKeys = new Set(); for (let c = 0; c < 9; c++) for (let r = 0; r < 3; r++) floorKeys.add(c + ',' + r);
  const wall = w => { const s = new Set(); for (let c = 3; c < 3 + w; c++) for (let r = 0; r < 3; r++) s.add(c + ',' + r); return s; };
  assert(MPE.hazardKeepsFloorTraversable(floorKeys, wall(2), [0, 1], 2), 'a 2-wide stream is jumpable');
  assert(!MPE.hazardKeepsFloorTraversable(floorKeys, wall(3), [0, 1], 2), 'a 3-wide stream strands the far side');
}

// ── Real floors ───────────────────────────────────────────────────────────
const keyOf = (c, r) => c + ',' + r;
const seedRoot = process.env.MINE_PLANAR_TEST_SEED || `planar-regression-${Date.now()}-${Math.floor(Math.random() * 0x7fffffff)}`; // Log the actual random seed for replay without replacing integration coverage with a cherry-picked layout.
async function floorData(floor) {
  const started = performance.now();
  const seed = `${seedRoot}-${floor}`;
  console.log(`mine planar floor ${floor}: requested seed=${seed}`);
  const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floor), {seed});
  console.log(`mine planar floor ${floor}: selected=${data.mineGenerationSeed}, attempt=${data.mineGenerationAttempt}, issues=${data.mineGenerationIssues.join('; ') || 'none'}`);
  return { data, ms: performance.now() - started };
}
(async () => {
  // Tothium.
  const { data: ice, ms: iceMs } = await floorData(65);
  const pe = ice.planarEnvironment;
  assert.equal(pe.tradition, 'tothal');
  assert.equal(pe.iceTiles.length, ice.floor.length, 'the whole Tothium floor is iced');
  assert(pe.iceTiles.every(([c,r,y])=>y===ice.floorSurfaceByTile[keyOf(c,r)]), 'ice follows exactly the same floor as the grid');
  assert(pe.icicles.length >= 8, `icicles hang across the cave (${pe.icicles.length})`);
  const exit = [ice.exitCol, ice.exitRow];
  for (const spike of pe.icicles) {
    const roof = gen.roofHeightAt(ice.mesh, spike.col + .5, spike.row + .5, 1);
    assert(Math.abs(roof - spike.roofY) < 1e-3 && spike.roofY - spike.groundY >= 2.0995, 'icicles hang from the sampled cavern roof');
    assert.equal(spike.groundY, ice.floorSurfaceByTile[keyOf(spike.col,spike.row)], 'icicle impact shares walking ground');
    assert(Math.max(Math.abs(spike.col - exit[0]), Math.abs(spike.row - exit[1])) > 3, 'no icicle over the arrival');
    assert(!ice.oreRocks.some(r => r.col === spike.col && r.row === spike.row), 'no rock under an icicle');
  }
  assert(new Set(pe.icicles.map(s => s.roofY.toFixed(1))).size > 2, 'anchors follow the uneven roof, not one fixed room height');
  assert(pe.lights.length > 3 && pe.lights.every(l => l.color[2] > l.color[0]), 'blue Tothal washes');
  assert.equal(pe.lavaTiles.length, 0);

  // Hronium.
  const { data: hot, ms: hotMs } = await floorData(75);
  const lava = hot.planarEnvironment;
  assert.equal(lava.tradition, 'hronal');
  assert(lava.stats.streams >= 1 && lava.lavaTiles.length >= 6, `lava streams carved (${lava.stats.streams} streams, ${lava.lavaTiles.length} tiles)`);
  const lavaKeys = new Set(lava.lavaTiles.map(t => keyOf(t.col, t.row)));
  const floorKeys = new Set(hot.floor.map(([c, r]) => keyOf(c, r)));
  assert(lava.lavaTiles.every(t => floorKeys.has(keyOf(t.col, t.row))), 'lava lies on carved floor');
  assert(lava.lavaTiles.every(t=>t.y===hot.floorSurfaceByTile[keyOf(t.col,t.row)]), 'lava follows authoritative floor elevations');
  assert(MPE.hazardKeepsFloorTraversable(floorKeys, lavaKeys, [hot.exitCol, hot.exitRow], MPE.maxJumpableGapTiles()), 'every dry tile is reachable with plain jumps');
  assert(!lavaKeys.has(keyOf(hot.exitCol, hot.exitRow)), 'arrival is dry');
  for (const r of hot.oreRocks) assert(!lavaKeys.has(keyOf(r.col, r.row)), 'no ore rock in lava');
  for (const e of hot.mineEnemySpawns) assert(!lavaKeys.has(keyOf(e.col, e.row)), 'no enemy spawns in lava');
  assert(lava.lights.every(l => l.color[0] === 255), 'warm lava firelight');

  // Hronium boundary: lava avoids the keystone chamber.
  const { data: gate } = await floorData(80);
  if (gate.mineKeystoneChamber?.carved) {
    const gateLava = new Set(gate.planarEnvironment.lavaTiles.map(t => keyOf(t.col, t.row)));
    const K = ctx.MineKeystoneChamber;
    const chamber = { anchor: gate.mineKeystoneChamber.anchor, forward: gate.mineKeystoneChamber.forward };
    chamber.lateral = [-chamber.forward[1], chamber.forward[0]];
    for (const f of gate.furniture) assert(!gateLava.has(keyOf(f.col, f.row)), `${f.id} is not in lava`);
    assert(K.footprint().length > 0);
  }

  // Kanthium: plasm puddles under the real Kanthic darkness.
  const { data: oil, ms: oilMs } = await floorData(85);
  const plasm = oil.planarEnvironment;
  assert.equal(plasm.tradition, 'kanthic');
  assert(plasm.plasmPatches.length >= 3, `plasm puddles laid (${plasm.plasmPatches.length})`);
  assert.equal(plasm.lights.length, 0, 'Kanthium adds no light pools');
  assert(plasm.plasmPatches.flat().every(([c,r,y])=>y===oil.floorSurfaceByTile[keyOf(c,r)]), 'plasm follows authoritative floor elevations');
  const oilKeys = MPE.hazardKeys(plasm), oilFloor = new Set(oil.floor.map(([c, r]) => keyOf(c, r)));
  assert(MPE.hazardKeepsFloorTraversable(oilFloor, oilKeys, [oil.exitCol, oil.exitRow], MPE.maxJumpableGapTiles()), 'plasm never strands dry floor');
  for (const r of oil.oreRocks) assert(!oilKeys.has(keyOf(r.col, r.row)), 'no ore rock in plasm');
  for (const e of oil.mineEnemySpawns) assert(!oilKeys.has(keyOf(e.col, e.row)), 'no enemy spawns in plasm');
  for (const patch of plasm.plasmPatches) assert(patch.length >= 1 && patch.length <= 12, 'puddle sizes stay irregular but bounded');
  assert(read('docs/js/dev-random-ruin-lich-themes.js').includes('const plasmHeightFactor = PS.plasmHeightFactor;'), 'ruin plasm shares the curved shoulder');

  // Replay the actual CI failure in addition to the random seed above.
  const replay = await mine.synthesizeFloorMapData(mine.mapIdForFloor(85), { seed: 'planar-regression-1796956070715-1501646881-85' });
  assert(replay.planarEnvironment.plasmPatches.length >= 3, `previously failing Kanthium seed recovered (${replay.mineGenerationSeed})`);
  assert(MPE.hazardKeepsFloorTraversable(new Set(replay.floor.map(([c, r]) => keyOf(c, r))), MPE.hazardKeys(replay.planarEnvironment), [replay.exitCol, replay.exitRow], MPE.maxJumpableGapTiles()));

  // ── Runtime: build, hazards, dispose ────────────────────────────────────
  const player = { x: 0, y: 0, health: 100 };
  const afflictions = [], damage = [];
  ctx.ResourceSystem = { addAffliction: (a, k, n) => afflictions.push([a === player ? 'player' : 'other', k, n]), spendFooting() {} };
  let area = ice.id;
  MPE.init({ player, hostileObjects: new Set(), TILE: 1, getCurrentArea: () => area, getPlayerFeetY: () => 0, damagePlayer: (n) => damage.push(n), damageCreature() {} });
  const scene = new Obj();
  const grid = []; for (const [c, r] of hot.floor) (grid[r] ||= [])[c] = { type: 'floor' };
  const iceEnv = MPE.build({ THREE, scene, mapId: ice.id, mapData: ice, grid: [] });
  assert(iceEnv && scene.children.length === 1, 'Tothium visuals added to the floor scene');
  const [ic, ir] = ice.floor.find(([c, r]) => !pe.icicles.some(s => s.col === c && s.row === r));
  assert.equal(MPE.movementPhysicsAt(ice.id, ic + .5, ir + .5), ctx.PlanarSurfaces.ICE_PHYSICS, 'ice traction on Tothium floor');
  const spike = pe.icicles[0];
  Object.assign(player, { x: spike.col + .5, y: spike.row + .5 });
  for (let i = 0; i < 400 && !damage.length; i++) MPE.update(1 / 30, i * 33);
  assert.deepEqual(damage, [18], 'a falling icicle hits the player standing under it');
  assert(afflictions.some(a => a[1] === 'shatteredStamina'), 'icicle impact shatters stamina like the ruin');

  area = hot.id;
  MPE.build({ THREE, scene, mapId: hot.id, mapData: hot, grid });
  const lt = lava.lavaTiles[0];
  assert.equal(grid[lt.row][lt.col].planarHazard, 'lava', 'lava marked on the scene grid for placement/descent');
  Object.assign(player, { x: lt.col + .5, y: lt.row + .5 });
  afflictions.length = 0;
  MPE.update(1 / 30, 10000);
  assert.deepEqual(afflictions, [['player', 'burningHealth', 16]], 'standing in lava burns like ruin lava');
  MPE.update(1 / 30, 10100);
  assert.equal(afflictions.length, 1, 'burns tick at the ruin interval');
  // Plasm: pull, visible sink, fatal at full immersion, torch cleansing.
  ctx.THREE.TextureLoader = class { load() { return { dispose() {} }; } };
  ctx.THREE.RepeatWrapping = 1000;
  area = oil.id;
  const deaths = [];
  MPE.init({ player, hostileObjects: new Set(), TILE: 1, getCurrentArea: () => area, getPlayerFeetY: () => 0, damagePlayer() {}, damageCreature() {}, handlePlayerDeath: r => deaths.push(r) });
  const oilGrid = []; for (const [c, r] of oil.floor) (oilGrid[r] ||= [])[c] = { type: 'floor' };
  MPE.build({ THREE, scene, mapId: oil.id, mapData: oil, grid: oilGrid });
  const [pc, pr] = plasm.plasmPatches[0][0];
  assert.equal(oilGrid[pr][pc].planarHazard, 'plasm');
  Object.assign(player, { x: pc + .9, y: pr + .5, health: 100 });
  MPE.update(.5, 20000);
  assert(MPE.presentationSink(oil.id) > 0, 'the body starts sinking');
  assert(player.x < pc + .9, 'and is pulled toward the puddle');
  for (let i = 0; i < 10 && !deaths.length; i++) MPE.update(.5, 20000 + i);
  assert.deepEqual(deaths, ['kanthic-plasm'], 'full immersion kills, as in a Kanthic ruin');
  Object.assign(player, { x: pc + .5, y: pr + .5, health: 100 });
  ctx.AdventuringTools = { isLit: () => true };
  MPE.update(.1, 30000);
  assert.equal(oilGrid[pr][pc].planarHazard, undefined, 'a lit torch burns the plasm away');
  delete ctx.AdventuringTools;
  // A ground fire / campfire (not the player's torch) also burns plasm, via the ruin's shared source list.
  const far = plasm.plasmPatches.flat().find(([c, r]) => oilGrid[r][c].planarHazard === 'plasm' && Math.hypot(c - pc, r - pr) > 4);
  assert(far, 'a second plasm tile away from the player');
  ctx.PersistentGroundFire = { plasmFireSources: (area, sceneArg, p, tile) => area === oil.id ? [{ x: far[0] + .5, z: far[1] + .5, y: 0, radius: 1.5 }] : [] };
  MPE.update(.1, 31000);
  assert.equal(oilGrid[far[1]][far[0]].planarHazard, undefined, 'a nearby ground fire burns mine plasm away');
  delete ctx.PersistentGroundFire;
  // Kanthic Mao'ao skeletons drip short-lived plasm that pulls like the floor's puddles, then evaporates.
  const dry = oil.floor.find(([c, r]) => !oilGrid[r][c].planarHazard && Math.hypot(c - pc, r - pr) > 3);
  assert(MPE.addTimedPlasm(oil.id, dry[0], dry[1], 0, 5), 'a drip lands on dry floor');
  assert.equal(MPE.addTimedPlasm(oil.id, dry[0], dry[1], 0, 5), null, 'never stacks on plasm');
  assert.equal(oilGrid[dry[1]][dry[0]].planarHazard, 'plasm');
  assert(MPE.isHazardTile(oil.id, dry[0], dry[1]));
  Object.assign(player, { x: pc + 20.5, y: pr + 20.5, health: 100 });
  for (let i = 0; i < 6; i++) MPE.update(1, 40000 + i * 1000);
  assert.equal(oilGrid[dry[1]][dry[0]].planarHazard, undefined, 'the drip evaporates');
  assert(!MPE.isHazardTile(oil.id, dry[0], dry[1]));
  MPE.dispose(oil.id);
  assert(read('docs/js/adventuring-jug-world.js').includes('MinePlanarEnvironment?.clearPlasmTile?.(t)'), 'holy water cleanses Kanthium plasm');
  assert(game.includes("MinePlanarEnvironment?.presentationSink?.(currentArea)"), 'the player mesh shows the sink');

  MPE.dispose(hot.id); MPE.dispose(ice.id);
  assert.equal(scene.children.length, 0, 'disposed with the floor');
  assert.equal(MPE.movementPhysicsAt(ice.id, ic + .5, ir + .5), null);

  console.log(`mine planar environment ok (tothium ${pe.icicles.length} icicles/${pe.lights.length} lights ${Math.round(iceMs)}ms; hronium ${lava.stats.streams} streams/${lava.lavaTiles.length} lava tiles, gap ${lava.stats.maxGap} ${Math.round(hotMs)}ms; kanthium ${plasm.plasmPatches.length} puddles ${Math.round(oilMs)}ms)`);
})().catch(error => { console.error(error); process.exit(1); });
