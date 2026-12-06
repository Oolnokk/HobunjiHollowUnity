// js/renderer-build-counters.js: counts first-use render objects, node builds,
// shader modules and pipelines on a WebGPURenderer, and reports them per span.
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

let now = 0;
const window = { performance: { now: () => now } };
window.window = window;
vm.runInNewContext(fs.readFileSync('docs/js/renderer-build-counters.js', 'utf8'), { window, performance: window.performance });
const C = window.RendererBuildCounters;

let builderCalls = 0;
const nodes = {
  cache: new Map(),
  _createNodeBuilder() { builderCalls++; return {}; },
  getForRender(ro) { now += 1; if (!this.cache.has(ro.material.type)) { this._createNodeBuilder(); now += 5; this.cache.set(ro.material.type, 1); } return ro; },
};
const objects = { createRenderObject(n, g, r, object, material) { now += 0.5; return { object, material }; } };
const backend = { createProgram() { now += 0.25; }, createRenderPipeline() { now += 2; } };
const renderer = { isWebGPURenderer: true, _objects: objects, _nodes: nodes, backend };

assert.strictEqual(C.install({ isWebGPURenderer: false }), false, 'WebGL renderers are not instrumented');
assert.strictEqual(C.install({ isWebGPURenderer: true }), false, 'an uninitialised WebGPURenderer waits for init()');
assert.strictEqual(C.install(renderer), true);
assert.strictEqual(C.install(renderer), false, 'installs once');

const start = now;
const mat = { type: 'MeshBasicMaterial', name: 'hit' }, obj = { name: 'bandit_body' };
const ro = objects.createRenderObject(null, null, renderer, obj, mat);
nodes.getForRender(ro); // build
nodes.getForRender(ro); // cache hit: not a build
backend.createProgram({ stage: 'fragment', name: 'hit' });
backend.createRenderPipeline(ro);

const snap = C.snapshot();
assert.deepStrictEqual([snap.renderObjects, snap.nodeBuilds, snap.programs, snap.pipelines], [1, 1, 1, 1]);
assert.strictEqual(builderCalls, 1);
const span = C.since(start);
assert.strictEqual(span.nodeBuilds, 1);
assert.ok(span.nodeBuildsMs >= 5, 'node build time is recorded');
assert.ok(span.costliest[0].label.includes('MeshBasicMaterial:hit') && span.costliest[0].label.includes('bandit_body'));
assert.strictEqual(C.since(now + 1).nodeBuilds, 0, 'later spans start empty');
assert.strictEqual(C.eventsSince(start).length, 4);
console.log('Renderer build counters: render objects, node builds (not cache hits), programs, pipelines and labelled spans passed');
