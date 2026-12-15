#!/usr/bin/env node
'use strict';

// Compare the shipped static box query against a revision or a local candidate.
// Usage: node scripts/benchmark-world-collision.js <baseline-ref-or-file> [candidate-ref-or-file|--visit-stamp]
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '..'); // Resolve revisions independently of the working directory.
const modulePath = 'docs/js/world-collision.js'; // Compare implementations through the production public API.
const area = 'benchmark-area'; // All fixture props go through ordinary area-local registration.
const rounds = 9; // Alternate variant order to reduce warmup and scheduling bias.
const repeats = 250; // 100,000 queries per sample with the 20×20 probe grid.

function load(source, label) {
  const exported = { exports: {} }; // Each implementation gets its own collision registry.
  new Function('module', source + '\n//# sourceURL=' + label)(exported);
  return exported.exports;
}

function readSource(refOrFile) {
  if (fs.existsSync(refOrFile)) return fs.readFileSync(refOrFile, 'utf8');
  return execFileSync('git', ['show', '--end-of-options', refOrFile + ':' + modulePath], { cwd: root, encoding: 'utf8' });
}

// Reconstruct the rejected experiment from a pinned source, never modify production files.
function visitStampPrototype(source) {
  const replaceOnce = (from, to) => {
    assert.equal(source.split(from).length, 2, 'Unsupported baseline shape: ' + from);
    source = source.replace(from, to);
  };
  replaceOnce('let segmentSerial=0;', 'let boxSerial=0; let segmentSerial=0;');
  replaceOnce('segmentVisit:0,keys:[]', 'segmentVisit:0,boxVisit:0,keys:[]');
  replaceOnce('const index=areas.get(area);if(!index)return null;\n    for(let bz=', 'const index=areas.get(area);if(!index)return null;\n    const stamp=++boxSerial;\n    for(let bz=');
  replaceOnce('          stats.staticCandidates++;', '          if(record.boxVisit===stamp)continue;record.boxVisit=stamp;\n          stats.staticCandidates++;');
  return source;
}

function grid(cell) { // Builds deterministic prop positions and matching query sets.
  return Array.from({ length: 400 }, (_, i) => cell(i % 20, Math.floor(i / 20), i));
}

const props = grid((x, z, id) => {
  const dx = x * 12 + 4; // Position a one-tile prop across a four-bucket intersection.
  const dz = z * 12 + 4;
  return { area, id: String(id), role: 'solid', bounds: {
    minX: dx - 0.5, maxX: dx + 0.5, minY: 0, maxY: 1, minZ: dz - 0.5, maxZ: dz + 0.5,
  } };
});
const fixtures = [
  ['unindexed area', grid((x, z) => ['empty', x * 12 + 4, z * 12 + 4, 0.25, 0.5])],
  ['empty buckets', grid((x, z) => [area, x * 12 + 9, z * 12 + 9, 0.25, 0.5])],
  ['single-bucket misses', grid((x, z) => [area, x * 12 + 4.25, z * 12 + 4.25, 0.2, 3])],
  ['cross-boundary hits', grid((x, z) => [area, x * 12 + 4, z * 12 + 4, 0.6, 0.5])],
  ['cross-boundary misses', grid((x, z) => [area, x * 12 + 4, z * 12 + 4, 0.6, 3])],
  ['mixed', grid((x, z, i) => {
    const offset = i % 8 === 0 ? 4 : i % 2 === 0 ? 1 : 9; // Alternate occupied and empty buckets, with occasional boundary queries.
    return [area, x * 12 + offset, z * 12 + offset, 0.35, i % 16 === 0 ? 0.5 : 3];
  })],
]; // Isolate sparse, early-return and repeated-candidate behavior.

function sweep(api, queries, count) {
  let hits = 0; // Consume results so measurements include the same work in each variant.
  for (let repeat = 0; repeat < count; repeat++) {
    for (const q of queries) hits += Number(api.blocksBox(q[0], q[1], q[2], q[3], q[4]));
  }
  return hits;
}

function sample(api, queries, expectedHits) {
  const before = api.performanceCounters(); // Keep counter snapshots out of the timed region.
  const start = performance.now();
  const hits = sweep(api, queries, repeats);
  const duration = performance.now() - start;
  const after = api.performanceCounters();
  assert.equal(hits, expectedHits * repeats);
  assert.equal(after.staticQueries - before.staticQueries, queries.length * repeats);
  return { ns: duration * 1e6 / (queries.length * repeats), visits: after.staticCandidates - before.staticCandidates };
}

function summarize(samples) {
  const sorted = samples.map(sample => sample.ns).sort((a, b) => a - b); // Report latency spread, with no numeric CI gate.
  return {
    medianNs: Math.round(sorted[Math.floor(sorted.length / 2)]),
    interquartileNs: [0.25, 0.75].map(fraction => Math.round(sorted[Math.floor((sorted.length - 1) * fraction)])),
    visits: samples[0].visits,

  };
}

const [baselineRef, candidateRef = path.join(root, modulePath)] = process.argv.slice(2);
if (!baselineRef || process.argv.length > 4) {
  console.error('Usage: node scripts/benchmark-world-collision.js <baseline-ref-or-file> [candidate-ref-or-file|--visit-stamp]');
  process.exitCode = 1;
} else {
  const baseline = load(readSource(baselineRef), 'world-collision-baseline.js');
  const candidate = load(candidateRef === '--visit-stamp' ? visitStampPrototype(readSource(baselineRef)) : readSource(candidateRef), 'world-collision-candidate.js');
  for (const prop of props) {
    baseline.registerCollider(prop);
    candidate.registerCollider(prop);
  }
  console.log('Static collision benchmark:', JSON.stringify({
    node: process.version, baseline: baselineRef, candidate: candidateRef,
    props: props.length, rounds, queriesPerSample: fixtures[0][1].length * repeats,
  }));
  const expectedFixtureHits = [0, 0, 0, 400, 0, 25]; // Independent expected counts for the fixed box geometry.
  for (const [fixtureIndex, [name, queries]] of fixtures.entries()) {
    const expected = queries.map(query => baseline.blocksBox(...query)); // Check each input before comparing timings.
    assert.deepEqual(queries.map(query => candidate.blocksBox(...query)), expected, name);
    const hits = expected.filter(Boolean).length;
    assert.equal(hits, expectedFixtureHits[fixtureIndex], name + ' fixture hits');
    for (const api of [baseline, candidate]) sweep(api, queries, repeats);
    const baselineSamples = [], candidateSamples = []; // Gather each implementation's sample distribution.
    for (let i = 0; i < rounds; i++) {
      const order = i % 2 === 0 ? [[baseline, baselineSamples], [candidate, candidateSamples]]
        : [[candidate, candidateSamples], [baseline, baselineSamples]];
      for (const [api, samples] of order) samples.push(sample(api, queries, hits));
    }
    console.log(name, JSON.stringify({ baseline: summarize(baselineSamples), candidate: summarize(candidateSamples) }));
  }

  // Segment queries have their own traversal and are not counted by static box statistics.
  const segmentFixtures = [
    ['segment hit', grid((x,z) => [{x:x*12+2,y:0.5,z:z*12+4},{x:x*12+6,y:0.5,z:z*12+4}]), 400],
    ['segment miss above', grid((x,z) => [{x:x*12+2,y:3,z:z*12+4},{x:x*12+6,y:3,z:z*12+4}]), 0],
  ];
  for (const [name, queries, expectedHits] of segmentFixtures) {
    const query = (api, pair) => api.segmentHit(area, pair[0], pair[1]);
    const results = queries.map(pair => query(baseline, pair));
    assert.equal(results.filter(Boolean).length, expectedHits, name);
    assert.deepEqual(queries.map(pair => query(candidate, pair)), results, name);
    const run = api => {
      let hits = 0;
      const start = performance.now();
      for (let i=0; i<repeats; i++) for (const pair of queries) hits += Number(!!query(api, pair));
      const ns = (performance.now()-start)*1e6/(queries.length*repeats);
      assert.equal(hits, expectedHits*repeats);
      return {ns};
    };
    const a=[], c=[];
    run(baseline); run(candidate);
    for(let i=0; i<rounds; i++){
      if(i%2===0){a.push(run(baseline));c.push(run(candidate));}
      else{c.push(run(candidate));a.push(run(baseline));}
    }
    console.log(name, JSON.stringify({baseline:summarize(a),candidate:summarize(c)}));
  }
}
