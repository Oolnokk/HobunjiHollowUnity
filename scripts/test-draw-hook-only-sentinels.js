// Draw-hook sentinels (colorless one-triangle meshes that exist only for their
// onBeforeRender) run their hook but submit no draw: docs/js/renderer-backend.js
// wraps each renderer's per-object draw, and every sentinel builder marks its mesh.
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/renderer-backend.js'), 'utf8');

function load(choice) {
  const drawn = [];
  class WebGLRenderer { // Like r187: renderBufferDirect is an instance property the renderer calls after onBeforeRender.
    constructor() { this.renderBufferDirect = (camera, scene, geometry, material, object) => drawn.push(object.name); }
  }
  class WebGPURenderer {
    constructor() { this.isWebGPURenderer = true; this.backend = {}; }
    init() { return Promise.resolve(); }
    _renderObjectDirect(object) { drawn.push(object.name); }
    renderObject(object) { object.onBeforeRender(); this._handleObjectFunction = this._renderObjectDirect; this._handleObjectFunction(object); }
  }
  const context = { console, Promise, WeakMap, THREE: { WebGLRenderer, WebGPURenderer, LinearSRGBColorSpace: 'linear' }, __hobunjiRendererChoice: choice };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  return { api: context.HobunjiRenderer, drawn };
}

const sentinel = (name, calls) => ({ name, userData: { hobunjiDrawHookOnly: true }, onBeforeRender: () => calls.push(name) });
const mesh = name => ({ name, userData: {}, onBeforeRender() {} });

{ // WebGL
  const { api, drawn } = load('webgl');
  const renderer = api.create({});
  const hooks = [];
  renderer.renderBufferDirect(null, null, null, null, mesh('hand'));
  const s = sentinel('hand_sync', hooks);
  s.onBeforeRender();
  renderer.renderBufferDirect(null, null, null, null, s);
  assert.deepEqual(drawn, ['hand'], 'WebGL: sentinel hook ran, no draw submitted');
  assert.deepEqual(hooks, ['hand_sync']);
  assert.equal(api.drawHookOnlyStats.skipped, 1);
  assert.equal(api.markDrawHookOnly({ userData: {} }).userData.hobunjiDrawHookOnly, true);
}
{ // WebGPU: the renderer re-reads this._renderObjectDirect each render.
  const { api, drawn } = load('webgpu');
  const renderer = api.create({});
  const hooks = [];
  renderer.renderObject(sentinel('forearm_align', hooks));
  renderer.renderObject(mesh('portrait'));
  assert.deepEqual(hooks, ['forearm_align'], 'WebGPU: hook still runs in render order');
  assert.deepEqual(drawn, ['portrait'], 'WebGPU: only the real mesh is submitted');
}

// Every sentinel builder (the 3-vertex 0.0001 triangle with colorWrite off) marks its mesh.
const jsDir = path.join(root, 'docs/js');
const builders = [];
for (const file of fs.readdirSync(jsDir).filter(f => f.endsWith('.js'))) {
  const text = fs.readFileSync(path.join(jsDir, file), 'utf8');
  if (!/0(\.0)?,\s*0\.0001,\s*0\b/.test(text) || !/colorWrite\s*=\s*false/.test(text) || !/onBeforeRender/.test(text)) continue;
  builders.push(file);
  assert.ok(/\.userData( \|\|= \{\}\))?\.hobunjiDrawHookOnly = true/.test(text), `${file} builds a draw-hook sentinel without userData.hobunjiDrawHookOnly`);
}
assert.ok(builders.length >= 7, `found the sentinel builders (${builders.join(', ')})`);

console.log(`draw-hook-only sentinel checks passed (${builders.length} builders)`);
