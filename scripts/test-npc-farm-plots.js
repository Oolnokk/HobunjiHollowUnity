#!/usr/bin/env node
'use strict';

// Executes js/npc-farm-plots.js against stubbed game state (no browser): managed-tile detection, the lineup + backup rules,
// till → seed → grow → harvest and dig upkeep, rain filling dug tiles, silting, hours, targets and save/restore.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..', 'docs');
const intervals = [];
const overrides = {};
const hour = { value: 10 };
const date = { npcId: null };
let spouse = null;
const companions = new Set();
const win = {
  SCRATCHBONES_CONFIG: { game: {} },
  CalendarSystem: { getHour: () => hour.value },
  NpcScheduling: { registerTargetOverride: (id, fn) => { overrides[id] = fn; return true; } },
  RomanceSystem: { isOnDateWith: id => date.npcId === id, getSpouse: () => spouse },
  NpcFollowing: { isCompanion: id => companions.has(id) },
  NpcPathfinding: { isNpcTileWalkable: () => true },
  ToolActivityStages: { toolKeyFor: () => 'pickshovel' },
};
win.window = win;
const context = vm.createContext({ window: win, console, setInterval: fn => { intervals.push(fn); return intervals.length; }, setTimeout: () => 0, Math, Date, Number, JSON, Set, Map, Object, Array, Infinity, performance: { now: () => Date.now() } });
vm.runInContext(fs.readFileSync(path.join(root, 'js/npc-farm-plots.js'), 'utf8'), context, { filename: 'npc-farm-plots.js' });

const walkers = {};
let raining = false;
let saves = 0;
const api = win.NpcFarmPlots;
api.init({
  findWalker: id => walkers[id] || null, getCurrentArea: () => 'town', normalizeNpcArea: id => id === 'map_hobunji_town' ? 'town' : id,
  cropData: { needlegrain: { growDays: 3 } }, isRaining: () => raining, surfaceY: () => 0, getAreaScene: () => null, buildCropMesh: () => null,
  saveMemberWorldData: () => { saves += 1; },
});
const tick = intervals[0];

const field = { id: 'plot_a', label: 'Field', kind: 'till', tiles: [[5, 5], [6, 5]], crop: 'needlegrain', tillers: ['aliri', 'backup'], seeders: ['seedy'], harvesters: ['reaper'], hours: [8, 16], startWorked: false };
const trench = { id: 'plot_b', label: 'Trench', kind: 'dig', tiles: [[10, 10]], diggers: ['digger'], startWorked: false };
const plain = { id: 'plot_c', label: 'Plain', kind: 'till', tiles: [[20, 20]], tillers: [] };
api.registerMap('map_hobunji_town', [field, trench, plain]);

// Plots authored as already worked start that way (the painted look) until upkeep lapses.
api.registerMap('map_x', [{ id: 'plot_w', kind: 'till', tiles: [[1, 1]], crop: 'needlegrain', tillers: ['w'], hours: [0, 24] }]);
assert.equal(api._test.jobsFor(api.plots().find(p => p.id === 'plot_w'), 'w').length, 0, 'painted tiles start tilled');
api.registerMap('map_x', []);
api.registerMap('map_hobunji_town', [field, trench, plain]);
// Managed tiles start as grass; unassigned plots stay plain painted tiles.
assert.equal(api.isManagedTile('map_hobunji_town', 5, 5), true);
assert.equal(api.isManagedTile('map_hobunji_town', 10, 10), true);
assert.equal(api.isManagedTile('map_hobunji_town', 20, 20), false);
assert.equal(api.isManagedTile('map_hobunji_town', 1, 1), false);
api.registerMap('map_seed_only', [{ id: 'seeder_only', kind: 'till', crop: 'needlegrain', tiles: [[22, 22]], tillers: [], seeders: ['seedy'] }]);
assert.equal(api.isManagedTile('map_seed_only', 22, 22), true, 'plots with seeders but no tillers remain managed');
api.registerMap('map_seed_only', []);

const rec = id => ({ id });
const target = id => overrides['farm-plots'](rec(id));
walkers.aliri = { area: 'town', rec: rec('aliri'), root: { position: { x: 5.5, z: 7.5 } } };

// Only lineup NPCs get work, and only inside the plot's hours.
assert.equal(target('stranger'), null);
hour.value = 7; assert.equal(target('aliri'), null, 'before farming hours');
hour.value = 10;
let t = target('aliri');
assert.equal(t.area, 'town');
assert.equal(t.toolKey, 'bronzehoe');
assert.match(t.activity, /tilling/);
assert.ok(Math.abs(t.c - 5) <= 1 && Math.abs(t.r - 5) <= 1);
assert.equal(target('aliri').id, t.id, 'the claim is sticky between planner ticks');
// Plot overrides must yield before festivals and flood evacuation, including in-flight jobs.
win.FestivalSystem = { festivalHours: () => true };
assert.equal(target('aliri'), null, 'festival attendance takes precedence over Ginju farmwork');
assert.ok(!api.snapshot().claims.some(c => c.npc === 'aliri'), 'festival releases claimed field tiles');
win.FestivalSystem.festivalHours = () => false;
t = target('aliri');
win.WaterSystem = { isTownFloodEmergency: () => true };
tick(); // A flood interrupts ongoing work even before the next target lookup.
assert.ok(!api.snapshot().claims.some(c => c.npc === 'aliri'), 'flood interrupts in-flight crop work');
assert.equal(target('aliri'), null, 'flood shelter takes precedence over Ginju farmwork');
win.WaterSystem.isTownFloodEmergency = () => false;
t = target('aliri');


// Do the till job (NPC stands at the spot).
walkers.aliri.root.position.x = t.c + 0.5; walkers.aliri.root.position.z = t.r + 0.5;
for (let i = 0; i < 12; i += 1) tick();
assert.equal(api.snapshot().debug.jobsDone, 1);
assert.ok(saves === 0, 'saves are debounced');

// Seeders / harvesters have their own jobs; a tilled tile with no seeder is simply left tilled.
assert.equal(target('seedy').activity, 'sowing seeds');
const tile = (id, c, r) => api._test.states()[id][`${c},${r}`];
const tilledKey = Object.entries(api._test.states().plot_a)[0][0].split(',').map(Number);
assert.equal(tile('plot_a', tilledKey[0], tilledKey[1]).tilled, true);

// Complete the seeding of that tile, then growth over days until ready, then harvest.
const plotObj = api.plots().find(p => p.id === 'plot_a');
const seedJob = api.snapshot().claims.find(c => c.npc === 'seedy'); // Claimed by the target() call above.
assert.equal(seedJob.job, 'seed');
api._test.applyJob(plotObj, { c: seedJob.c, r: seedJob.r, job: 'seed' });
assert.equal(tile('plot_a', seedJob.c, seedJob.r).crop, 'needlegrain');
assert.ok(target('seedy') === null || target('seedy').id !== `farm-seed-plot_a-${seedJob.c},${seedJob.r}`, 'the finished job is not re-issued'); // Also drops the stale claim.
assert.equal(api._test.pickJob('reaper', null), null, 'nothing to harvest yet');
win.__x = 0;
for (let d = 0; d < 3; d += 1) api.onNewDay();
assert.equal(tile('plot_a', seedJob.c, seedJob.r).ready, true);
const harvest = api._test.pickJob('reaper', null);
assert.equal(harvest.job, 'harvest');
api._test.applyJob(plotObj, { c: harvest.c, r: harvest.r, job: 'harvest' });
assert.equal(tile('plot_a', seedJob.c, seedJob.r).crop, '');

// Bare tilled soil that nobody sows overgrows after two days.
const other = [[5, 5], [6, 5]].find(([c, r]) => !(c === seedJob.c && r === seedJob.r));
api._test.applyJob(plotObj, { c: other[0], r: other[1], job: 'till' });
api.onNewDay(); api.onNewDay();
assert.equal(tile('plot_a', other[0], other[1]).tilled, false);

// Backups: the primary tiller is skipped while on a date, following you, or married to you.
const claimant = id => api._test.pickJob(id, null);
api.registerMap('map_hobunji_town', [field, trench, plain]); // fresh claims/state keep the same ids
assert.equal(api.snapshot().claims.some(c => c.plotId === 'plot_a'), false, 'reloading a map releases its old plot work claims');
assert.ok(claimant('aliri'));
assert.equal(claimant('backup'), null, 'backup idle while the primary is free');
date.npcId = 'aliri'; assert.ok(claimant('backup')); assert.equal(claimant('aliri'), null); date.npcId = null;
companions.add('aliri'); assert.ok(claimant('backup')); companions.clear();
spouse = { npcId: 'aliri' }; assert.ok(claimant('backup'), 'married town worker yields to backup outside visit window');
win.RomanceSystem.spouseTownVisitNow = id => id === 'aliri';
assert.ok(claimant('aliri'), 'married Ginju can work their original plot during an authorized town visit');
win.RomanceSystem.spouseTownVisitNow = () => false;
spouse = null;

// Dig plots: the player's dig animation; rain fills the trench and the water stays; rain can silt it back in.
walkers.digger = { area: 'town', rec: rec('digger'), root: { position: { x: 10.5, z: 12.5 } } };
const digTarget = target('digger');
assert.equal(digTarget.toolActivity, 'dig');
assert.equal(digTarget.toolFlip, true);
const digPlot = api.plots().find(p => p.id === 'plot_b');
api._test.applyJob(digPlot, { c: 10, r: 10, job: 'dig' });
assert.equal(tile('plot_b', 10, 10).dug, true);
assert.ok(!tile('plot_b', 10, 10).water);
raining = true; tick(); raining = false;
assert.equal(tile('plot_b', 10, 10).water, 1);
for (let i = 0; i < 5; i += 1) tick();
assert.equal(tile('plot_b', 10, 10).water, 1, 'the water stays after the rain stops');
const realRandom = Math.random; Math.random = () => 0; // Always silts.
api.onNewDay();
Math.random = realRandom;
assert.equal(tile('plot_b', 10, 10).dug, false, 'a rained-on trench silted in and needs redigging');
assert.equal(target('digger').toolActivity, 'dig', 'the digger gets the redig job');

// Save / restore round-trips tile state.
const saved = JSON.parse(JSON.stringify(api.serialize()));
api.restore(null);
assert.equal(Object.keys(api._test.states()).length, 0);
api.restore(saved);
assert.ok(tile('plot_a', seedJob.c, seedJob.r));

console.log('ok - npc farm plots');
// ── The player's farm: family plots work the real grid, seeds come from Farm Storage ────────────────────────────
const farm = { tiles: {}, storage: { needlegrainSeed: 1 }, jobs: [], calls: [] };
const key = (c, r) => `${c},${r}`;
const farmTile = (c, r) => farm.tiles[key(c, r)] || (farm.tiles[key(c, r)] = { type: 'grass', crop: '', depth: 0 });
const farmApi = {
  farmTileInfo: (c, r) => {
    const t = farmTile(c, r);
    return { tilled: t.type === 'tilled', crop: t.crop, ready: !!t.ready, dug: t.type === 'trench' && t.depth >= 0.6, canTill: ['grass', 'trench'].includes(t.type) && !t.crop, canDig: !t.crop && (t.type === 'trench' ? t.depth < 1 : true) };
  },
  seedAvailable: crop => (farm.storage[crop + 'Seed'] || 0) > 0,
  applyFarmJob: (job, c, r, crop, plotId) => {
    const t = farmTile(c, r);
    if (job === 'till') { t.type = 'tilled'; t.depth = 0; t.water = 0; }
    else if (job === 'dig') { t.type = 'trench'; t.depth = 1; }
    else if (job === 'seed') { if (!(farm.storage[crop + 'Seed'] > 0) || t.type !== 'tilled') return false; farm.storage[crop + 'Seed'] -= 1; t.crop = crop; }
    else if (job === 'harvest') { if (!t.crop || !t.ready) return false; t.crop = ''; t.ready = false; }
    farm.calls.push({ job, c, r, plotId }); // Assert actions stay on their owned alternating rows.
    farm.jobs.push(job);
    return true;
  },
};
api.init({
  findWalker: id => walkers[id] || null, getCurrentArea: () => 'farm', normalizeNpcArea: id => id, cropData: { needlegrain: { growDays: 3 } }, isRaining: () => false,
  surfaceY: () => 0, getAreaScene: () => null, buildCropMesh: () => null, saveMemberWorldData() {}, ...farmApi,
});
api.registerFarmPlots([
  { id: 'fam_field', kind: 'till', tiles: [[2, 2], [3, 2]], crop: 'needlegrain', workers: ['spouse1', 'kid1'], hours: [8, 17] },
  { id: 'fam_trench', kind: 'dig', tiles: [[6, 6]], workers: ['kid1'], hours: [8, 17] },
  { id: 'fam_none', kind: 'till', tiles: [[9, 9]], workers: [] },
]);
spouse = { npcId: 'spouse1' };
hour.value = 10;
walkers.spouse1 = { area: 'farm', rec: rec('spouse1'), root: { position: { x: 2.5, z: 4.5 } } };
walkers.kid1 = { area: 'farm', rec: rec('kid1'), root: { position: { x: 6.5, z: 8.5 } } };
assert.equal(target('spouse1'), null, 'global plot override must not preempt family scheduling');
let fam = api.targetFor(rec('spouse1'), { familyOnly: true });
assert.ok(fam, 'a married spouse still works the family plots (unlike town hands)');
assert.equal(fam.area, 'farm');
assert.equal(api.targetFor(rec('stranger')), null);
assert.equal(target('kid1'), null, 'global plot override must not preempt child sleeping or vat work');
assert.equal(api.targetFor(rec('kid1'), { familyOnly: true }).toolActivity, 'dig', 'the child digs the trench group');
// Tick through: spouse tills both tiles, then seeds one (only one seed in storage), then has nothing more to do.
const claimFam = id => api.snapshot().claims.find(c => c.npc === id);
for (let step = 0; step < 6; step += 1) {
  const c = claimFam('spouse1') || (api.targetFor(rec('spouse1'), { familyOnly: true }), claimFam('spouse1'));
  if (!c) break;
  walkers.spouse1.root.position.x = c.standC + 0.5; walkers.spouse1.root.position.z = c.standR + 0.5;
  for (let i = 0; i < 10; i += 1) tick();
  api.targetFor(rec('spouse1'), { familyOnly: true });
}
assert.equal(farm.jobs.filter(j => j === 'till').length, 2);
assert.equal(farm.jobs.filter(j => j === 'seed').length, 1, 'only the one seed in storage is sown');
assert.equal(farm.storage.needlegrainSeed, 0);
assert.equal(api.targetFor(rec('spouse1'), { familyOnly: true }), null, 'no seeds left: nothing more to do');
// The spouse yields to a backup only while on a date / following you.
date.npcId = 'spouse1';
assert.equal(api.targetFor(rec('spouse1'), { familyOnly: true }), null);
date.npcId = null;
// Trenches silted below the threshold get redug.
farmTile(6, 6).type = 'trench'; farmTile(6, 6).depth = 0.3;
assert.equal(api.targetFor(rec('kid1'), { familyOnly: true }).toolActivity, 'dig');
assert.equal(api.targetFor(rec('stranger')), null);
console.log('ok - farm family plots');

// Alternating trench and planting rows share a footprint, but not individual tile ownership.
const trenchRows = [[30, 30], [31, 30], [30, 32], [31, 32]];
const fieldRows = [[30, 31], [31, 31]];
api.registerFarmPlots([
  { id: 'intermesh_dig', kind: 'dig', tiles: trenchRows, workers: ['spouse1'] },
  { id: 'intermesh_field', kind: 'till', tiles: fieldRows, workers: ['spouse1'], crop: '' },
]);
const trenchGroup = api.plots().find(p => p.id === 'intermesh_dig');
const fieldGroup = api.plots().find(p => p.id === 'intermesh_field');
assert.deepEqual(Array.from(api._test.jobsFor(trenchGroup, 'spouse1'), j => key(j.c, j.r)).sort(), trenchRows.map(([c, r]) => key(c, r)).sort());
assert.deepEqual(Array.from(api._test.jobsFor(fieldGroup, 'spouse1'), j => key(j.c, j.r)).sort(), fieldRows.map(([c, r]) => key(c, r)).sort());
for (const job of api._test.jobsFor(trenchGroup, 'spouse1')) api._test.applyJob(trenchGroup, job);
assert.ok(fieldRows.every(([c, r]) => farmTile(c, r).type === 'grass'), 'digging both trench rows leaves the interleaved planting row untouched');
for (const job of api._test.jobsFor(fieldGroup, 'spouse1')) api._test.applyJob(fieldGroup, job);
assert.ok(fieldRows.every(([c, r]) => farmTile(c, r).type === 'tilled'), 'spouse tills only the planting row');
assert.ok(trenchRows.every(([c, r]) => farmTile(c, r).type === 'trench'), 'the trench rows stay excavated');
const callsBeforeStale = farm.calls.length;
api._test.applyJob(trenchGroup, { c: 30, r: 31, job: 'dig' });
assert.equal(farm.calls.length, callsBeforeStale, 'a stale dig claim cannot excavate the planting plot');
farmTile(30, 31).type = 'trench'; farmTile(30, 31).depth = 1; farmTile(30, 31).water = 1;
assert.equal(api._test.jobsFor(fieldGroup, 'spouse1').some(j => j.c === 30 && j.r === 31 && j.job === 'till'), true, 'field worker can repair an incorrectly dug planting tile');
api._test.applyJob(fieldGroup, { c: 30, r: 31, job: 'till' });
assert.equal(farmTile(30, 31).type, 'tilled');
assert.equal(farmTile(30, 31).depth, 0);
assert.equal(farmTile(30, 31).water, 0);
console.log('ok - intermeshed family trench and planting rows');

// Seed priorities are evaluated for each block independently, using shared storage at action time.
api.registerFarmPlots([
  { id: 'priority_field', kind: 'till', crop: 'needlegrain', tiles: [[40, 40], [40, 41], [41, 40], [41, 41]], workers: ['spouse1'],
    seedBlocks: [
      { id: 'north_block', tiles: [[40, 40], [40, 41]], seeds: ['needlegrain', 'heftroot', 'ongyums'] },
      { id: 'empty_block', tiles: [[41, 40]], seeds: [] },
    ] },
]);
const priorityField = api.plots().find(p => p.id === 'priority_field');
for (const [c, r] of [[40, 40], [40, 41], [41, 40], [41, 41]]) farmTile(c, r).type = 'tilled';
farm.storage.heftrootSeed = 2;
farm.storage.ongyumsSeed = 2;
assert.equal(api._test.seedForTile(priorityField, 40, 40), 'heftroot', 'empty first priority falls back to the second stored seed');
assert.equal(api._test.seedForTile(priorityField, 41, 40), null, 'an empty block never falls back to the whole-field crop');
assert.equal(api._test.seedForTile(priorityField, 41, 41), null, 'unblocked tiles use the original whole-field crop, but wait if none is stocked');
const blockJobs = api._test.jobsFor(priorityField, 'spouse1');
assert.deepEqual(Array.from(blockJobs, j => [j.c, j.r, j.crop]), [[40, 40, 'heftroot'], [40, 41, 'heftroot']]);
api._test.applyJob(priorityField, blockJobs[0]);
assert.equal(farmTile(40, 40).crop, 'heftroot');
assert.equal(farm.storage.heftrootSeed, 1, 'family seeder consumes exactly one chosen seed from storage');
farm.storage.heftrootSeed = 0;
assert.equal(api._test.seedForTile(priorityField, 40, 41), 'ongyums', 'seed priorities advance when higher-preference stock runs out');
api._test.applyJob(priorityField, { c: 40, r: 41, job: 'seed', crop: 'heftroot' }); // Simulates a job claimed before stock changed.
assert.equal(farmTile(40, 41).crop, 'ongyums', 'stale seed jobs choose currently available stock at execution');
farm.storage.needlegrainSeed = 1;
assert.equal(api._test.seedForTile(priorityField, 41, 41), 'needlegrain', 'the original field crop remains the unblocked fallback');
assert.equal(api._test.seedForTile(priorityField, 40, 40), 'needlegrain', 'restocked primary outranks a still-available lower preference');
assert.equal(api._test.jobsFor(priorityField, 'spouse1').some(j => j.c === 41 && j.r === 40 && j.job === 'seed'), false, 'an intentionally empty seed block stays unseeded');
console.log('ok - ordered seed blocks consume farm storage with priority fallback');

// Family plots now harvest, and only actual completed family jobs train usefulness.
const workAwards = [];
win.RomanceFamily = { awardWork: (id, action) => workAwards.push({ id, action }), isAssignedToVat: id => id === 'busy_vat' };
api.registerFarmPlots([{ id: 'family_harvest', kind: 'till', tiles: [[60, 60]], workers: ['kid1'], crop: 'needlegrain', hours: [8, 17] }]);
const ripe = farmTile(60, 60); ripe.type = 'tilled'; ripe.crop = 'needlegrain'; ripe.ready = true;
const familyHarvest = api.plots().find(p => p.id === 'family_harvest');
const ripeJob = api._test.jobsFor(familyHarvest, 'kid1')[0];
assert.equal(ripeJob.job, 'harvest', 'a ripe family-field crop creates a harvest job');
api._test.applyJob(familyHarvest, { ...ripeJob, npcId: 'kid1' });
assert.equal(ripe.crop, '', 'family harvest uses the live grid job path');
assert.equal(workAwards.at(-1).action, 'harvest', 'a completed harvest gives the worker usefulness XP');
api._test.applyJob(familyHarvest, { ...ripeJob, npcId: 'kid1' });
assert.equal(workAwards.length, 1, 'a stale harvest never awards duplicate XP');
assert.ok(api._test.jobsFor(familyHarvest, 'kid1').every(job => job.job !== 'harvest'), 'ripe harvest cannot be repeated');

// Switching a worker to vat duty must cancel a partially completed plot job immediately.
api.registerFarmPlots([{ id: 'family_interrupted', kind: 'till', tiles: [[70, 70]], workers: ['kid1'], crop: 'needlegrain', hours: [8, 17] }]);
const interruptedTile = farmTile(70, 70); interruptedTile.type = 'grass'; interruptedTile.crop = '';
assert.ok(api.targetFor(rec('kid1'), { familyOnly: true }), 'child receives a plot claim before switching roles');
assert.ok(api.snapshot().claims.some(claim => claim.npc === 'kid1'), 'in-progress child plot job is tracked');
const awardsBeforeVat = workAwards.length;
win.RomanceFamily.isAssignedToVat = id => id === 'kid1';
for (let i = 0; i < 25; i++) tick();
assert.equal(api.snapshot().claims.some(claim => claim.npc === 'kid1'), false, 'vat assignment cancels the old plot claim');
assert.equal(interruptedTile.type, 'grass', 'the abandoned crop plot is not tilled in the background');
assert.equal(workAwards.length, awardsBeforeVat, 'a cancelled plot task grants no usefulness XP');
win.RomanceFamily.isAssignedToVat = () => false;


// The player's farm editor must release assignments immediately when painting over a group.
context.document = { getElementById: () => null };
vm.runInContext(fs.readFileSync(path.join(root, 'js/farm-plot-editor.js'), 'utf8'), context, { filename: 'farm-plot-editor.js' });
const editor = win.FarmPlotEditor;
editor.init({ save() {}, cropLabel: crop => crop });
editor.restore([{ id: 'painted', kind: 'till', tiles: [[12, 12]], crop: 'needlegrain', workers: ['spouse1'], hours: [8, 17] }]);
assert.ok(api.plots().some(p => p.id === 'painted'), 'restored family plot exists in runtime');
editor.onTerrainPaint(12, 12, 'grass');
assert.equal(api.plots().some(p => p.id === 'painted'), false, 'erasing the last plot tile unassigns the live worker immediately');

// Old overlapping saves are resolved before workers start; fields win to protect crops.
editor.restore([
  { id: 'legacy_dig', kind: 'dig', tiles: [[20, 20], [20, 21]], workers: ['spouse1'] },
  { id: 'legacy_field', kind: 'till', tiles: [[20, 20], [21, 20]], workers: ['spouse1'] },
]);
assert.equal(editor.plots().find(p => p.id === 'legacy_dig').tiles.some(t => t[0] === 20 && t[1] === 20), false);
assert.equal(editor.plots().find(p => p.id === 'legacy_field').tiles.some(t => t[0] === 20 && t[1] === 20), true);
const legacyDig = api.plots().find(p => p.id === 'legacy_dig');
const legacyField = api.plots().find(p => p.id === 'legacy_field');
assert.equal(api._test.jobsFor(legacyDig, 'spouse1').some(j => j.c === 20 && j.r === 20), false);
assert.equal(api._test.jobsFor(legacyField, 'spouse1').some(j => j.c === 20 && j.r === 20), true);
const beforeWrongKind = farm.calls.length;
api._test.applyJob(legacyDig, { c: 20, r: 20, job: 'dig' });
assert.equal(farm.calls.length, beforeWrongKind, 'editor ownership denies a misdirected dig even after restoration');
console.log('ok - legacy overlapping family plots and safe ownership');

// NPC town fields now use the same cached, PNG-based soil materials as the
// player's farm; no extra texture load or solid-colour field-only pipeline.
const soilMaterials = []; // Shared terrain material resolutions requested by actual NPC plot drawTile.
const soilHeights = []; // Interior/rim relief measured from the real drawTile geometry-building loop.
class FakeSoilPlane {
  constructor(width, height, segmentsX = 1, segmentsY = 1) {
    this.width = width; this.height = height; this.segmentsX = segmentsX; this.segmentsY = segmentsY;
    this.points = []; // Local vertices, heights and UV coordinates from the rotated, XZ-ground-aligned plane.
    for (let row = 0; row <= segmentsY; row++) for (let col = 0; col <= segmentsX; col++) {
      this.points.push({ x: (col / segmentsX - 0.5) * width, y: 0, z: (row / segmentsY - 0.5) * height,
        u: col / segmentsX, v: row / segmentsY });
    }
    this.position = {
      count: this.points.length,
      getX: i => this.points[i].x, getZ: i => this.points[i].z,
      setY: (i, y) => { this.points[i].y = y; soilHeights.push(y); },
    }; // Exercise the actual 9-by-9 relief sampler rather than faking four high corners.
    this.uv = {
      count: this.points.length,
      setXY: (i, u, v) => { this.points[i].u = u; this.points[i].v = v; },
    }; // World-space UVs are inspected at adjoining plot edges.
  }
  rotateX() { return this; } // points are already represented in the post-rotation XZ plane.
  getAttribute(name) { return name === 'position' ? this.position : name === 'uv' ? this.uv : null; }
  clone() {
    const copy = new FakeSoilPlane(this.width, this.height, this.segmentsX, this.segmentsY);
    copy.points = this.points.map(point => ({ ...point })); // A per-tile UV translation never mutates the shared relief mesh.
    return copy;
  }
  computeVertexNormals() {}
  dispose() { this.disposed = true; } // Ensures old tile-specific UV buffers are freed on plot removal.
}
class FakeSoilMesh {
  constructor(geometry, material) {
    this.geometry = geometry; this.material = material; this.userData = {}; this.rotation = { x: 0 };
    this.position = { set: (x, y, z) => { this.center = { x, y, z }; } };
    this.scale = { set: (x, y, z) => { this.scaling = { x, y, z }; } }; // Real water planes are stretched across connected trench boundaries.
  }
  traverse(callback) { callback(this); } // Real Three Mesh traversal includes itself for geometry cleanup.
}
class FakeSoilGroup {
  constructor() { this.children = []; this.parent = null; }
  add(obj) { this.children.push(obj); }
  remove(obj) { this.children.splice(this.children.indexOf(obj), 1); }
}
const soilScene = { children: [], add(group) { group.parent = this; this.children.push(group); } };
win.THREE = {
  Group: FakeSoilGroup, Mesh: FakeSoilMesh, PlaneGeometry: FakeSoilPlane,
  MeshLambertMaterial: class { constructor(opts) { Object.assign(this, opts); } },
  MeshBasicMaterial: class { constructor(opts) { Object.assign(this, opts); } },
};
win.TerrainTileMaterials = { resolveTileMat: (mapId, key) => {
  soilMaterials.push({ mapId, key });
  return { mapId, key };
} };
api.registerMap('map_hobunji_town', [
  { id: 'ginju_textured_bed', kind: 'till', tiles: [[4, 4]], tillers: ['gorobi_ginju'] },
  { id: 'ginju_textured_trench', kind: 'dig', tiles: [[5, 4], [6, 4]], diggers: ['gikali_ginju'] },
]);
api.init({ findWalker: () => null, normalizeNpcArea: id => id === 'map_hobunji_town' ? 'town' : id,
  getCurrentArea: () => 'town', getAreaScene: () => soilScene, surfaceY: () => 0 });
api.tick();
assert.deepEqual(soilMaterials.map(m => m.key).sort(), ['tilled', 'trench', 'trench'], 'town soil and trench use shared authored material keys');
assert.ok(soilMaterials.every(m => m.mapId === 'map_hobunji_town'), 'soil textures resolve in the map-specific material namespace');
const [bed, trenchLeft, trenchRight] = soilScene.children[0].children; // Three adjacent, truly rendered fields (one bed plus two trench segments).
assert.equal(soilScene.children[0].children.length, 3, 'NPC bed and paired trench cells draw once into the current scene');
assert.ok(soilHeights.some(y => y > 0.05) && soilHeights.some(y => y < 0.04), 'beds and trench banks retain measurable surface relief');
assert.equal(bed.geometry.points.length, 81, 'the sculpted soil retains all 9-by-9 vertices');
assert.equal(bed.geometry.points.find(point => point.x === 0 && point.z === 0)?.u, 4.5, 'bed centre UV matches its world X position');
const edge = (mesh, localX) => mesh.geometry.points.find(point =>
  Math.abs(point.x - localX) < 0.00001 && point.z === 0); // Compare matching local edge points across consecutive trench tiles.
const leftEdge = edge(trenchLeft, 0.5), rightEdge = edge(trenchRight, -0.5);
assert.ok(leftEdge && rightEdge, 'the two trench tiles expose both adjoining 3D edges');
assert.ok(Math.abs(rightEdge.u - leftEdge.u) < 0.00001, 'adjacent world-space trench UVs connect exactly without grassy seams');
assert.equal(leftEdge.v, rightEdge.v, 'adjoining trench edges use the same world-space texture V');
assert.ok(Math.abs(leftEdge.y - 0.016) < 0.00001 && Math.abs(rightEdge.y - 0.016) < 0.00001, 'internal joined trench edges have no raised wall');
assert.ok(edge(trenchLeft, -0.5).y > 0.08 && edge(trenchRight, 0.5).y > 0.08, 'only the exterior sides retain irrigation banks');

// Rainwater must extend to the shared tile edges, not appear as disconnected
// puddles, and must remain inside the visible soil bank at the open ends.
api._test.rainShower();
const waterTiles = soilScene.children[0].children.filter(mesh => mesh.material?.color === 0x3b6f9a); // Shared water material identifies the two pooled trench overlays.
assert.equal(waterTiles.length, 2, 'rain adds water to both connected dug cells');
assert.ok(waterTiles.every(mesh => mesh.scaling?.x > 1 && mesh.scaling.x < 1.2), 'water continues across the inner edge without spilling over the outer bank');
const liveGeometries = [bed, trenchLeft, trenchRight].map(mesh => mesh.geometry); // Per-tile cloned buffers must be disposed when map ownership changes.
api.registerMap('map_hobunji_town', []);
assert.equal(soilScene.children[0].children.length, 0, 'reloaded town removes all stale plot objects');
assert.ok(liveGeometries.every(geometry => geometry.disposed), 'reloaded town disposes every offset soil geometry without leaking buffers');
console.log('ok - Ginju soil uses continuous world UVs, sculpts beds, and disposes reloaded plot buffers');
// An unseen worker only finishes a town job their schedule actually chose.
api.init({ findWalker: id => walkers[id] || null, normalizeNpcArea: id => id, getCurrentArea: () => 'town', getAreaScene: () => null, surfaceY: () => 0 });
hour.value = 10; win.FestivalSystem.festivalHours = () => false; win.WaterSystem.isTownFloodEmergency = () => false;
api.registerMap('map_gate', [{ id: 'gate', kind: 'dig', tiles: [[30, 30]], diggers: ['gatedigger'], hours: [0, 24], startWorked: false }]);
walkers.gatedigger = { area: 'farm', rec: { id: 'gatedigger' }, root: { position: { x: 0, z: 0 } }, currentScheduleTarget: { id: 'bed' } };
const gateTarget = () => api._test.jobsFor(api.plots().find(p => p.id === 'gate'), 'gatedigger').length;
assert.ok(overrides['farm-plots']({ id: 'gatedigger' }));
for (let i = 0; i < 60; i++) tick();
assert.equal(gateTarget(), 1, 'the job waits while the worker is doing something else');
walkers.gatedigger.currentScheduleTarget = overrides['farm-plots']({ id: 'gatedigger' });
for (let i = 0; i < 60; i++) tick();
assert.equal(gateTarget(), 0, 'it completes off screen once their schedule picks it');
console.log('ok - off-screen town work follows the schedule');
process.exit(0);
