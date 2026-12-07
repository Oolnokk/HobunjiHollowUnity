'use strict';
// js/occlusion-queries.js: WebGPU batch matching, sentinel flush, timeout fail-open,
// and the fallbacks that return no adapter (culling then fails open).
const assert = require('assert');
const fs = require('fs');
const code = fs.readFileSync('docs/js/occlusion-queries.js', 'utf8');

let now = 0;
const perf = { now: () => now };
class Obj { constructor() { this.userData = {}; } add(o) { (this.children ||= []).push(o); } }
const THREE = { Scene: Obj, Mesh: class extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; } },
  BoxGeometry: class {}, MeshBasicMaterial: class { constructor(o) { Object.assign(this, o); } } };
const win = { THREE };
new Function('window', 'performance', code)(win, perf);
const Q = win.HobunjiOcclusionQueries;
assert(Q && typeof Q.forRenderer === 'function');

// No adapter: missing renderer, WebGPU on its WebGL2 fallback backend, WebGL1.
assert.equal(Q.forRenderer(null), null);
assert.equal(Q.forRenderer({ isWebGPURenderer: true, backend: { resolveOccludedAsync() {} }, hobunjiOcclusionListeners: new Set() }), null,
  'the WebGL2 fallback backend reports no per-object results');
assert.equal(Q.forRenderer({ capabilities: { isWebGL2: false }, getContext: () => ({}) }), null);

// WebGPU backend with the bundle's listener patch.
const listeners = new Set();
const deviceListeners = new Set();
const renders = [];
const renderer = {
  hobunjiDeviceListeners: deviceListeners,
  isWebGPURenderer: true, autoClear: true, shadowMap: { autoUpdate: true },
  backend: { hobunjiReportsOcclusion: true, resolveOccludedAsync: async () => {} },
  hobunjiOcclusionListeners: listeners,
  render(scene) { renders.push({ scene, autoClear: this.autoClear, shadows: this.shadowMap.autoUpdate }); },
};
const q = Q.forRenderer(renderer);
assert.equal(q.kind, 'webgpu');
assert.strictEqual(Q.forRenderer(renderer), q, 'one adapter per renderer');
const emit = (objects, passed) => { for (const l of listeners) l(objects, passed); };

const a = {}, b = {};
const ha = q.create(), hb = q.create();
q.track(a, ha); q.track(b, hb);
assert.equal(a.occlusionTest, true, 'track() turns on three\'s per-object query');
q.submitted();
assert.equal(q.result(ha), null, 'no answer before the GPU reports');

// flush draws the sentinel so the batch resolves without waiting for the next probe.
const camera = {};
q.flush(renderer, camera);
assert.equal(renders.length, 1);
assert.equal(renders[0].autoClear, false, 'sentinel render never clears the frame');
assert.equal(renders[0].shadows, false, 'sentinel render never refreshes shadows');
assert.equal(renderer.autoClear, true, 'autoClear restored');
q.flush(renderer, camera);
assert.equal(renders.length, 1, 'no second sentinel while the latest render was already one');

emit([a, b], [false, true]);
assert.equal(q.result(ha), false, 'a hidden proxy reads as occluded');
assert.equal(q.result(hb), true);
emit([renders[0].scene.children[0]], [true]); // The sentinel's own result.
assert.equal(q.snapshot().resolved, 2);
assert.equal(q.snapshot().queued, 0);

// A result that does not match the oldest batch settles it as visible (fail open).
const hc = q.create(); q.track(a, hc); q.submitted();
const hd = q.create(); q.track(b, hd); q.submitted();
emit([b], [false]);
assert.equal(q.result(hc), true, 'skipped batch fails open');
assert.equal(q.result(hd), false, 'matching later batch still resolves');
assert.equal(q.snapshot().mismatched, 1);

// An answer that never comes reads as visible after the timeout.
now = 1000;
const he = q.create(); q.track(a, he); q.submitted();
now += Q.RESULT_TIMEOUT_MS - 1;
assert.equal(q.result(he), null);
now += 2;
assert.equal(q.result(he), true);
assert.equal(q.snapshot().timeouts, 1);

// A device loss answers everything in flight as visible at once.
now = 5000;
const hf = q.create(); q.track(a, hf); q.submitted();
const hg2 = q.create(); q.track(b, hg2); // Tracked, not yet submitted.
for (const l of deviceListeners) l({ type: 'lost' });
assert.equal(q.result(hf), true, 'in-flight query fails open on device loss');
assert.equal(q.result(hg2), true, 'unsubmitted query fails open on device loss');
assert.equal(q.snapshot().queued, 0);
assert.equal(q.snapshot().deviceLosses, 1);
emit([a], [false]); // A late answer from the old device finds no batch.
assert.equal(q.result(hf), true);

// WebGL2 adapter: begin/end around the draw, non-blocking polling.
const calls = [];
let available = false;
const gl = {
  ANY_SAMPLES_PASSED_CONSERVATIVE: 0x8d6a, QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2,
  createQuery: () => ({}), beginQuery: (t) => calls.push('begin'), endQuery: () => calls.push('end'),
  getQueryParameter: (qq, p) => (p === 1 ? available : 0), deleteQuery: () => calls.push('delete'),
};
const g = Q.forRenderer({ capabilities: { isWebGL2: true }, getContext: () => gl });
assert.equal(g.kind, 'webgl2');
const hg = g.create(); g.begin(hg); g.end(hg);
assert.equal(g.result(hg), null);
available = true;
assert.equal(g.result(hg), false);
g.release(hg);
assert.deepEqual(calls, ['begin', 'end', 'delete']);

console.log('Occlusion query adapter: WebGPU batch matching, sentinel flush, timeout and WebGL2 polling passed.');
