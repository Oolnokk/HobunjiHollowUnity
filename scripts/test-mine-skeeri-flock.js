#!/usr/bin/env node
'use strict';

// Stage 6: planebent Town Mine Skeeri flocks. Real TownMine carves (production
// sculptor + generator) feed MineSkeeriFlock.plan; the cave adapter is checked
// against the carve; SkeeriRuins' shared engine mounts the flock with three
// genotypes, a reference-counted genotype texture cache, staggered dives and
// carved-floor corpse landings.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');

const config = JSON.parse(read('docs/config/town-mine.json'));
const ctx = { console, Date, Math, setTimeout, performance, fetch: async () => ({ ok: true, json: async () => config }) };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['player-air-motion-config', 'planar-surfaces', 'underground-environment', 'metal-reinforcement', 'cavern-sculptor', 'cavern-generator',
  'mine-keystone-chamber', 'mine-planar-environment', 'mine-skeeri-flock', 'town-mine']) vm.runInContext(read(`docs/js/${file}.js`), ctx, { filename: `${file}.js` });
const mine = ctx.TownMine, flockApi = ctx.MineSkeeriFlock;

// ── Static wiring ─────────────────────────────────────────────────────────
const game = read('docs/game.js'), html = read('docs/index.html'), fog = read('docs/js/cloud-forest-fog.js');
assert(html.indexOf('js/mine-skeeri-flock.js') > html.indexOf('js/mine-planar-environment.js') && html.indexOf('js/mine-skeeri-flock.js') < html.indexOf('js/town-mine.js?'), 'flock planner loads before TownMine');
const encounters = read('docs/js/mine-floor-encounters.js');
assert(game.includes('const spawnedMineEnemyCount = await window.MineFloorEncounters.spawn({') && game.includes('remainingEnemies: spawnedMineEnemyCount,'), 'game spawns mine encounters through MineFloorEncounters and counts them toward descent');
assert(encounters.includes('global.MineSkeeriFlock?.build?.({') && encounters.includes('return roster + mountFlock(context);'), 'the flock is mounted and counted with the roster');
assert(game.includes('window.MineSkeeriFlock?.dispose?.(mapId);'), 'discarding a generated floor disposes the flock');
assert(game.includes('window.SkeeriRuins?.flightLandingY?.(entity.x / TILE'), 'airborne falls ask SkeeriRuins for a real landing (mine floor or ruin deck)');
assert(read('docs/js/creature-death.js').includes('window.SkeeriRuins?.flightLandingY?.('), 'killed Skeeri corpses land on a reachable surface');
assert(fog.includes("(currentArea === 'map_i_dev_random_ruin' || isPlanarMineArea(currentArea)) drawRuinTraditionLightMasks(window.SkeeriRuins?.eyeLights?.()"), 'mine flock eyes pierce the fog-backed darkness');

(async () => {
  // ── Generator: population, regions, genotypes, validated roosts ─────────
  const ranges = { 65: [9, 15], 75: [12, 18], 85: [15, 21] };
  for (const floorNumber of [65, 75, 85]) {
    const data = await mine.synthesizeFloorMapData(mine.mapIdForFloor(floorNumber));
    const flock = data.skeeriFlock;
    assert(flock, `floor ${floorNumber} has a flock`);
    assert.deepEqual([...flock.population], ranges[floorNumber], `floor ${floorNumber} population band`);
    assert(flock.target >= ranges[floorNumber][0] && flock.target <= ranges[floorNumber][1], `target ${flock.target} within band`);
    assert(flock.birds.length >= Math.min(flock.target, ranges[floorNumber][0]) - 2, `floor ${floorNumber} placed ${flock.birds.length}/${flock.target}`);
    assert.equal(data.mineEnemySpawns.length, 0, 'planebent floors replace the ghoul roster with the flock');
    assert(flock.regions.length >= 2, `flock spread over ${flock.regions.length} regions`);
    assert(new Set(flock.birds.map(b => b.region)).size >= 2, 'birds occupy multiple regions');
    const genotypes = [0, 1, 2].map(g => flock.birds.filter(b => b.genotype === g).length);
    assert(genotypes.every(n => n > 0), `three genotypes all present: ${genotypes}`);
    assert(flock.birds.every(b => [0, 1, 2].includes(b.genotype)), 'exactly three genotypes');
    const adapter = flockApi.createAdapter(flock.clearance);
    const floorKeys = new Set(data.floor.map(([c, r]) => `${c},${r}`));
    const H = flockApi.BODY.height;
    for (const bird of flock.birds) {
      assert(floorKeys.has(`${bird.col},${bird.row}`), 'roost over carved floor');
      assert(Math.hypot(bird.col - data.exitCol, bird.row - data.exitRow) >= 9, 'no roost beside the arrival tile');
      const [ground, roof] = flock.clearance.get(`${bird.col},${bird.row}`);
      assert(bird.y > ground + .2 && bird.y + 2 * H < roof, 'hover point between floor and local roof');
      const home = flock.regions[bird.region];
      assert(adapter.flightClear(bird.x, bird.y + H, bird.z, home.x, home.y + H, home.z), 'clear line from roost to its region');
    }
    // Solid rock: a straight segment between two floor tiles separated by rock must be refused.
    let wallProbe = null;
    for (const [c, r] of data.floor) {
      if (floorKeys.has(`${c + 1},${r}`)) continue;
      for (let gap = 2; gap <= 8 && !wallProbe; gap++) if (floorKeys.has(`${c + gap},${r}`)) wallProbe = [c, r, gap];
      if (wallProbe) break;
    }
    assert(wallProbe, 'carve has a rock wall between two passages to probe');
    const [wc, wr, gap] = wallProbe, wy = flock.clearance.get(`${wc},${wr}`)[0] + .8;
    assert.equal(adapter.flightClear(wc + .5, wy, wr + .5, wc + gap + .5, wy, wr + .5), false, 'no flight through a passage wall');
    // Roof: a vertical climb into the sculpted roof is refused; the clamp keeps orbit points under it.
    const b0 = flock.birds[0], [, roof0] = flock.clearance.get(`${b0.col},${b0.row}`);
    assert.equal(adapter.flightClear(b0.x, b0.y + H, b0.z, b0.x, roof0 + .5, b0.z), false, 'no flight into the roof');
    assert(adapter.clampFlightY(b0.x, b0.z, roof0 + 3) + 2 * H < roof0, 'orbit height clamp stays under the roof');
    // Recovery and landing.
    assert.equal(adapter.landingY(b0.x, b0.z), flock.clearance.get(`${b0.col},${b0.row}`)[0], 'corpse lands on the carved floor beneath');
    const rescue = adapter.safeRecovery(wc + 1.5, wr + .5);
    assert(rescue && floorKeys.has(`${Math.floor(rescue.x)},${Math.floor(rescue.z)}`), 'safe recovery leaves the rock for a carved tile');
    assert(Number.isFinite(adapter.landingY(wc + 1.5, wr + .5)), 'a bird over rock still lands on the nearest floor');
  }
  assert.equal((await mine.synthesizeFloorMapData(mine.mapIdForFloor(55))).skeeriFlock, null, 'no flock above the planar bands');

  // ── SkeeriRuins: genotype cache, mount, staggered dives ─────────────────
  const sctx = { console, Math, Date, performance, Promise };
  sctx.window = sctx;
  sctx.THREE = {};
  const canvases = [];
  sctx.document = { createElement: () => { const c = { width: 0, height: 0, getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }) }; canvases.push(c); return c; } };
  const textures = [];
  sctx.HobunjiSpritePngSurface = { makeCanvasTexture: (THREE, image, name) => { const t = { image, name, disposed: false, dispose() { this.disposed = true; } }; textures.push(t); return t; } };
  const rigs = [];
  sctx.FlyingAnimalRig = { normalize: x => x, create: (rig, images) => { const r = { images, setPalette() {}, dispose() { images.onDispose?.(); } }; rigs.push(r); return r; } };
  vm.createContext(sctx);
  vm.runInContext(read('docs/js/skeeri-ruins.js'), sctx, { filename: 'skeeri-ruins.js' });
  const SR = sctx.SkeeriRuins;
  const palettes = SR.flockPalettes('kanthic', 'seed-x', 3);
  assert.equal(new Set(palettes.map(SR.genotypeKey)).size, 3, 'three distinct genotype palettes per floor');
  assert.deepEqual(SR.flockPalettes('kanthic', 'seed-x', 3).map(SR.genotypeKey), palettes.map(SR.genotypeKey), 'palettes are deterministic per floor seed');
  const pose = () => ({ source: new Uint8ClampedArray(16), mask: new Uint8Array(4), width: 2, height: 2, glow: null });
  const assets = { rig: {}, poses: { flying: pose(), perched: pose(), wings: pose() } };
  // createReadyRig bakes only from resolved assets; inject them through the internal promise path.
  sctx.fetch = async () => ({ ok: true, json: async () => ({}) });
  sctx.Image = class { set src(v) { this.width = this.naturalWidth = 2; this.height = this.naturalHeight = 2; queueMicrotask(() => this.onload()); } };
  sctx.document.createElement = () => { const c = { width: 2, height: 2, getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {}, set filter(v) {}, set globalAlpha(v) {} }) }; canvases.push(c); return c; };
  await SR.prewarm();
  const before = textures.length;
  const rA1 = SR.createReadyRig({ skeeriPalette: palettes[0] }), rA2 = SR.createReadyRig({ skeeriPalette: palettes[0] });
  const rB = SR.createReadyRig({ skeeriPalette: palettes[1] });
  assert.equal(textures.length - before, 6, 'one texture per genotype+pose (two genotypes x three poses)');
  assert.equal(rA1.images.flying, rA2.images.flying, 'birds sharing a genotype share the baked sprite');
  assert.equal(rA1.images.sharedTextures.flying, rA2.images.sharedTextures.flying, '... and the GPU texture');
  assert.notEqual(rA1.images.flying, rB.images.flying, 'different genotypes bake separately');
  const entryA = SR.genotypeCacheSnapshot().find(e => e.key === SR.genotypeKey(palettes[0]));
  assert.equal(entryA.refs, 2, 'reference counted');
  rA1.dispose(); rA1.dispose();
  assert.equal(SR.genotypeCacheSnapshot().find(e => e.key === SR.genotypeKey(palettes[0])).refs, 1, 'double dispose releases once');
  assert(!rA2.images.sharedTextures.flying.disposed, 'shared texture survives while a bird still uses it');
  rA2.dispose();
  assert(rA2.images.sharedTextures.flying.disposed && !SR.genotypeCacheSnapshot().some(e => e.key === SR.genotypeKey(palettes[0])), 'last release frees the genotype textures');
  rB.dispose();
  assert.equal(SR.genotypeCacheSnapshot().length, 0, 'cache empties when no bird remains');
  assert(read('docs/js/flying-animal-rig.js').includes('const disposeMap = map => { if (map && !sharedMaps.has(map)) map.dispose(); };'), 'rig never disposes caller-shared textures');

  // Mount a flock with a stub world and step it.
  const TILE = 64, hostile = new Set();
  let area = 'map_i_town_mine_f_085';
  const player = { x: 10.5 * TILE, y: 10.5 * TILE, health: 100 };
  const perches = new Map();
  sctx.PerchSupport = { point: (id, x, y, worldY) => ({ id, x, y, worldY }), attach: (a, p) => { a.onPerch = p; a.onBranch = p; a.branchSurfaceY = p.worldY; return true; }, release() {}, forget() {} };
  sctx.FlyingAnimalFlight = {
    start: (actor, id, from, to, opt) => ({ id, from, to, elapsed: 0, duration: Math.max(opt.minDuration, Math.hypot(to.x - from.x, to.y - from.y) / opt.unit / opt.speed) }),
    progress: (leg, dt) => { leg.elapsed += dt; return Math.min(1, leg.elapsed / leg.duration); },
    move: (actor, leg, t) => { actor.x = leg.from.x + (leg.to.x - leg.from.x) * t; actor.y = leg.from.y + (leg.to.y - leg.from.y) * t; actor.branchSurfaceY = leg.from.worldY + (leg.to.worldY - leg.from.worldY) * t; return true; },
  };
  sctx.FlyingCombatOrbit = { waypoint: () => null };
  SR.init({ TILE, player, hostileObjects: hostile, getCurrentArea: () => area,
    makeCreatureEntity: (key, x, y) => ({ key, x, y, health: 18, def: { modelWidth: .65 } }) });
  // Open flat test cave: 20x20 floor, ground 0, roof 4.
  const clearance = new Map();
  for (let c = 0; c < 20; c++) for (let r = 0; r < 20; r++) clearance.set(`${c},${r}`, [0, 4]);
  const adapter = flockApi.createAdapter(clearance);
  const birds = Array.from({ length: 15 }, (_, i) => ({ x: 6 + (i % 5) * .8 + .5, z: 6 + Math.floor(i / 5) * .8 + .5, y: 1.45, genotype: i % 3, slot: i, region: i % 3 }));
  let spawnedReport = null;
  const session = SR.mountFlock({ mapId: area, seed: 7, theme: 'kanthic', palettes, birds, adapter, getPlayerY: () => 0, onSpawned: (s, p) => { spawnedReport = [s, p]; } });
  assert(session && SR.flock === session, 'flock session mounted alongside (not replacing) the ruin owner slot');
  area = 'map_i_other';
  SR.update(.05);
  assert.equal(session.actors.size, 0, 'no spawn while the floor is not the active area');
  area = 'map_i_town_mine_f_085';
  SR.update(.05);
  assert.deepEqual(spawnedReport, [15, 15], 'all planned birds spawned and reported');
  assert.equal(hostile.size, 15, 'birds are ordinary hostiles (targetable, counted on death)');
  const coats = new Set([...session.actors].map(s => SR.genotypeKey(s.actor.skeeriPalette)));
  assert.equal(coats.size, 3, 'each bird wears one of the three genotypes');
  assert([...session.actors].every(s => s.actor.isRuinSkeeri && s.size === 'small'), 'small aerial Skeeri only (ground AI skipped via isRuinSkeeri)');
  let maxDiving = 0, starts = [], clock = 0;
  for (let i = 0; i < 400; i++) {
    clock += .05;
    const before = new Set([...session.actors].filter(s => s.phase === 'dive' && s.segment));
    SR.update(.05);
    const now = [...session.actors].filter(s => s.phase === 'dive' && s.segment);
    for (const s of now) if (!before.has(s)) starts.push(clock);
    maxDiving = Math.max(maxDiving, now.length);
  }
  assert(starts.length >= 6, `flock attacks (${starts.length} dives)`);
  assert(maxDiving <= 3, `at most three simultaneous divers (saw ${maxDiving})`);
  for (let i = 1; i < starts.length; i++) assert(starts[i] - starts[i - 1] >= .45 - 1e-6, 'dive starts are staggered');
  // Every leg respected the adapter (no bird ever left the carved volume).
  for (const s of session.actors) {
    const x = s.actor.x / TILE, z = s.actor.y / TILE;
    assert(adapter.groundY(x, z) !== null, 'bird stays over carved floor');
  }
  assert.equal(SR.flightLandingY(8, 8, 1.4), 0, 'mine landings use the carved floor');
  assert(SR.eyeLights().length === 15, 'every live flock bird contributes an eye light');
  session.dispose();
  assert.equal(hostile.size, 0, 'disposal removes the flock');
  assert.equal(SR.flock, null);
  console.log('mine Skeeri flock: ok');
})().catch(error => { console.error(error); process.exit(1); });
