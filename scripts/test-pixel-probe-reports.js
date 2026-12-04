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

for (const dependent of ['js/house-pieces.js', 'js/environment-surface-pixel-probe.js', 'js/pixel-probe.js', 'js/dev-random-ruin-bootstrap.js']) {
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
