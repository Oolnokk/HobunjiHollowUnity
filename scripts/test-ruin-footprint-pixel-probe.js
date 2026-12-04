'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const adapterSource = fs.readFileSync('docs/js/ruin-footprint-pixel-probe.js', 'utf8'); // Production exact-footprint Pixel Probe adapter.
const footprintSource = fs.readFileSync('docs/js/dev-random-ruin-solid-footprints.js', 'utf8'); // Source geometry liveness must gate scanned footprints.
const bootstrapSource = fs.readFileSync('docs/js/dev-random-ruin-bootstrap.js', 'utf8'); // Runtime loader coverage.
assert(/ruin-footprint-pixel-probe\.js\?v=[A-Za-z0-9_-]+/.test(bootstrapSource), 'runtime bootstrap loads the exact-footprint Pixel Probe adapter');
assert(footprintSource.includes('function stillOwnedByScanRoot(fp)'), 'scanned ruin footprints have a source-geometry liveness gate');
assert(footprintSource.includes('if (!stillOwnedByScanRoot(fp)) return false;'), 'inactive hidden/detached scanned geometry is rejected before collision');
assert(footprintSource.includes('fp.mesh = mesh;'), 'scan retains the source mesh required to invalidate ghost footprints');

const footprint = {
  source:'floating-platform-mesh', tag:'static', meshId:77,
  cx:5, cz:0, ux:1, uz:0, vx:0, vz:1,
  halfU:2, halfV:2, minY:2, maxY:3,
}; // Models the reported thick elevated platform collider with no material dependency in the probe.
const occupancy = {
  solidAt(x, z, _half, y) {
    return x >= 3 && x <= 7 && Math.abs(z) <= 2 && y >= 2 && y <= 3 ? footprint : null;
  },
};
const probe = { init() { throw new Error('A report provider must not wrap Pixel Probe init'); } };
const window = { DevRandomRuinTileOccupancy: occupancy, PixelProbe: probe };
const sandbox = { window }; // No DOM, MutationObserver, canvas or extra Raycaster is needed.
vm.runInNewContext(fs.readFileSync('docs/js/pixel-probe-reports.js', 'utf8'), sandbox);
vm.runInNewContext(adapterSource, sandbox);
const ray = { origin: {x:0,y:2.5,z:0}, direction: {x:1,y:0,z:0} }; // The existing Pixel Probe ray.

const hits = window.RuinFootprintPixelProbe.debugRayHits({x:0,y:2.5,z:0}, {x:1,y:0,z:0}, 20);
assert.equal(hits.length, 1, 'camera ray finds one exact ruin footprint');
assert.equal(hits[0].source, 'floating-platform-mesh');
assert(Math.abs(hits[0].distanceWorld - 3) < 0.01, 'ray-march refinement reports the platform near face');
assert.equal(hits[0].minY, 2);
assert.equal(hits[0].maxY, 3);
assert.equal(hits[0].halfU, 2);
assert.equal(hits[0].halfV, 2);

assert.equal(window.PixelProbe, probe);
const finish = window.PixelProbeReports.begin({ ray, hits: [] });
ray.origin.y = 6; // Simulate a height change before the delayed report is published.
const report = finish().join('\n');
assert.match(report, /=== Ruin exact-footprint ray hits ===/);
assert.match(report, /floating-platform-mesh/);
assert.match(report, /dist=3\.00/);
assert.match(report, /half=\(2\.000,2\.000\)/);
assert.match(report, /y=2\.000\.\.3\.000/);
console.log('Ruin exact-footprint Pixel Probe and ghost-footprint liveness regression passed.');
