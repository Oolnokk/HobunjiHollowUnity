'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const adapterSource = fs.readFileSync('docs/js/projectile-cover-pixel-probe.js', 'utf8'); // Production adapter under test.
const bootstrapSource = fs.readFileSync('docs/js/dev-random-ruin-bootstrap.js', 'utf8'); // Confirms normal ruin runtime loads the adapter before game.js init.
assert(/projectile-cover-pixel-probe\.js\?v=[A-Za-z0-9_-]+/.test(bootstrapSource), 'runtime bootstrap loads versioned semantic cover Pixel Probe adapter');

const platform = { key:'floating-platform', kind:'furniture', source:'authored-parts', shape:'aabb', x:5, z:0, halfX:2, halfZ:2, bottomY:2, topY:3 }; // Deliberately has no mesh/material; models the reported floating ruin platform volume.
const highCircle = { key:'circle-cover', kind:'furniture', source:'explicit-metadata', shape:'circle', x:9, z:0, radius:1, bottomY:2, topY:4 }; // Second semantic collider verifies ordered multi-hit reporting.
const lowMiss = { key:'low-table', kind:'furniture', source:'explicit-metadata', shape:'circle', x:6, z:0, radius:1, bottomY:0, topY:1 }; // Same X/Z ray but below camera height; must not be reported.
const probe = { init() { throw new Error('A report provider must not wrap Pixel Probe init'); } };
const window = { NearbyVolumeCollision: { debugVolumes: () => [highCircle, lowMiss, platform] }, PixelProbe: probe };
const sandbox = { window }; // No DOM, MutationObserver, canvas or extra Raycaster is needed.
vm.runInNewContext(fs.readFileSync('docs/js/pixel-probe-reports.js', 'utf8'), sandbox);
vm.runInNewContext(adapterSource, sandbox);
const ray = { origin: {x:0,y:2.5,z:0}, direction: {x:1,y:0,z:0} }; // The existing Pixel Probe ray.

const hits = window.ProjectileCoverPixelProbe.debugRayHits({x:0,y:2.5,z:0}, {x:1,y:0,z:0}, 20);
assert.equal(hits.map(hit => hit.key).join(','), 'floating-platform,circle-cover', 'semantic cover hits stay nearest-first and do not require render meshes');
assert.ok(Math.abs(hits[0].distanceWorld - 3) < 1e-9, 'AABB entry uses the actual near face');
assert.ok(Math.abs(hits[1].distanceWorld - 8) < 1e-9, 'circle entry uses the actual near arc');
assert.equal(hits.some(hit => hit.key === 'low-table'), false, 'vertical span rejects semantic cover below the clicked camera ray');

assert.equal(window.PixelProbe, probe);
const finish = window.PixelProbeReports.begin({ ray, hits: [] });
ray.origin.y = 6; // Simulate a height change before the delayed report is published.
const report = finish().join('\n');
assert.match(report, /=== Semantic projectile-cover ray hits ===/);
assert.match(report, /mesh\/material not required/);
assert.match(report, /furniture:floating-platform/);
assert.match(report, /source=authored-parts shape=aabb dist=3\.000u/);
assert.match(report, /y=2\.000\.\.3\.000 half=\(2\.000,2\.000\)/);
assert.deepEqual(finish().join('\n'), report, 'report formatting reuses the captured ray sample');
console.log('Pixel Probe semantic projectile-cover ray regression passed.');
