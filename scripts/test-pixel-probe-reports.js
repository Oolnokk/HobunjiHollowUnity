'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { expandClassicScriptGroups, scriptUrls } = require('./classic-script-group-index.js');

const scripts = scriptUrls(expandClassicScriptGroups()).map(url => url.split('?')[0]); // The normal game startup order.
const owner = scripts.indexOf('js/pixel-probe-reports.js'); // Early enough for providers that load via feature bootstraps.
assert.equal(scripts.filter(url => url === 'js/pixel-probe-reports.js').length, 1);
const rigOwner = scripts.indexOf('js/character-rig-pixel-probe-runtime.js'); // Rig diagnostics load with the debug tools.
assert(rigOwner > scripts.indexOf('js/transform-dump-utils.js'));
assert(rigOwner < scripts.indexOf('js/pixel-probe.js'));
assert.equal(scripts.filter(url => url === 'js/character-rig-pixel-probe-runtime.js').length, 1);

for (const dependent of ['js/house-pieces.js', 'js/environment-surface-pixel-probe.js', 'js/pixel-probe.js', 'js/dev-random-ruin-bootstrap.js', 'js/mine-floor-encounters.js']) {
  assert(scripts.indexOf(dependent) > owner, dependent + ' must load after the report owner');
}

const window = {};
vm.runInNewContext(fs.readFileSync('docs/js/pixel-probe-reports.js', 'utf8'), { window });
const reports = window.PixelProbeReports; // The production report registration and capture API.
let clickCalls = 0;
let lateCalls = 0;
let live = 'then'; // Changed while the report owner waits for the screenshot and temporal trace.
reports.register('tap', ({ ray }) => {
  clickCalls++;
  return 'tap ' + ray.direction.x;
}, { atClick: true });
reports.register('late', () => {
  lateCalls++;
  return [live, null];
});
reports.register('failure', () => { throw new Error('fixture failure'); }, { atClick: true });
reports.register('replace', () => 'old');
reports.register('replace', () => 'replacement');
assert.equal(clickCalls + lateCalls, 0, 'registering cannot perform background work');

const ray = { direction: { x: 3 } }; // Pixel Probe's raycaster reuses its ray object.
const finish = reports.begin({ ray, hits: [] });
assert.equal(clickCalls, 1);
assert.equal(lateCalls, 0);
const another = reports.begin({ ray: { direction: { x: 9 } }, hits: [] });
ray.direction.x = 7;
live = 'now';
reports.register('later', () => 'second tap onward');
assert.deepEqual(Array.from(finish()), ['tap 3', 'now', 'failure diagnostics unavailable: fixture failure', 'replacement']);
assert.deepEqual(Array.from(another()), ['tap 9', 'now', 'failure diagnostics unavailable: fixture failure', 'replacement']);
assert.equal(reports.begin({ ray, hits: [] })().at(-1), 'second tap onward');
console.log('Pixel Probe providers run at their capture boundary, isolate failures and preserve per-tap results.');

// Mine providers must capture the clicked floor, not the floor active when
// the async Pixel Probe report finishes.
const mineWindow = {};
const mineSandbox = { window: mineWindow };
vm.runInNewContext(fs.readFileSync('docs/js/pixel-probe-reports.js', 'utf8'), mineSandbox);
vm.runInNewContext(fs.readFileSync('docs/js/mine-floor-encounters.js', 'utf8'), mineSandbox);
const mineArea = 'mine-25'; // Fixture floor identity shared by the existing snapshot APIs.
let reads = 0; // Used to verify the provider does no work outside a mine tap.
let run = { remainingEnemies: 4, remainingRocks: 6 };
const session = { disposed: false, mineNest: { nest: { remaining: 2, loaded: 2, babies: 3 } } };
mineWindow.TownMine = { floorFromMapId: area => area === mineArea ? 25 : null, tierForFloor: () => 3 };
mineWindow.TownMineDescent = { debugStatus: area => ({ descentRevealed: false, area }) };
mineWindow.MinePlanarEnvironment = { snapshot: area => { reads++; assert.equal(area, mineArea); return null; } };
mineWindow.MineSkeeriFlock = { active: area => area === mineArea ? session : null };
mineWindow.SkeeriRuins = { debugSnapshot: () => ({ flock: { mapId: mineArea, alive: 4 }, genotypeCache: [{ refs: 4 }] }) };
mineWindow.MineFloorEncounters.init({ runStates: { get: () => run } });
const mineReports = mineWindow.PixelProbeReports;
assert.equal(reads, 0, 'mine provider does no work at registration');
assert.equal(mineReports.begin({ area: 'farm', hits: [] })().length, 0);
assert.equal(reads, 0, 'non-mine taps do not sample the mine');
const mineFinish = mineReports.begin({ area: mineArea, hits: [] });
run.remainingEnemies = 1;
session.mineNest.nest.remaining = 0;
const [mineLine] = mineFinish();
const mineData = JSON.parse(mineLine.slice('Town Mine: '.length));
assert.equal(mineData.floor, 25);
assert.equal(mineData.remainingEnemies, 4);
assert.equal(mineData.nest.remaining, 2);
assert.equal(mineData.flock.alive, 4);
assert.equal(mineData.genotypeCache[0].refs, 4);
assert.equal(reads, 1, 'mine report is sampled once at tap');
assert.equal(mineReports.begin({ area: mineArea, hits: [] })()[0].includes('"remainingEnemies":1'), true);
session.disposed = true;
const stale = JSON.parse(mineReports.begin({ area: mineArea, hits: [] })()[0].slice('Town Mine: '.length));
assert.equal(stale.flock, null, 'disposed flock cannot pollute a new tap');
assert.equal(stale.nest, null);
console.log('Town Mine diagnostic provider isolates tap-time floor, encounter, nest and descent state.');
