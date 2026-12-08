#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const files = ['render-optimization-settings', 'render-ab-benchmark'].map(name => fs.readFileSync('docs/js/' + name + '.js', 'utf8'));
function fixture() {
  let observer, stamp = 0, area = 'map_southern_cloud_forest', governor = true, outline = 'screen';
  let trees = true, slush = false, slushDraws = 0, visual = false;
  const changes = [], storageWrites = [], listeners = new Map();
  const scene = {}, renderer = {};
  const document = {
    readyState: 'loading', hidden: false, getElementById: () => null,
    addEventListener(name, cb) { listeners.set(name, cb); },
    removeEventListener(name, cb) { if (listeners.get(name) === cb) listeners.delete(name); },
  };
  const pipeline = {
    getGeneratedOutlineMode: () => outline, renderFrame() { if (slush) slushDraws++; },
    getDepthOutlineDistanceTaper: () => visual, setDepthOutlineDistanceTaper(v) { visual = v; },
  };
  const initialRender = pipeline.renderFrame;
  const window = {
    GridTileAccessors: { getActiveScene: () => scene, getCurrentArea: () => area },
    __hobunjiGameRenderer: renderer,
    HobunjiRenderer: { backendOf: () => 'webgpu-webgl2' },
    RenderQualityGovernor: { isEnabled: () => governor, setEnabled(v) { governor = v; } },
    WildernessTreeInstancer: {
      enabled: () => trees,
      snapshot: () => ({ members: 0 }), // A checkbox flip does not prove actual work.
      setEnabled(v, { persist }) { trees = v; changes.push(['trees', v]); if (persist) storageWrites.push(v); },
    },
    HeldObjectRenderOrder: {
      snapshot: () => ({ slushSinglePassEnabled: slush }),
      setSlushSinglePassEnabled(v) { slush = v; changes.push(['slush', v]); },
      performanceCounters: () => ({ slushSinglePassDraws: slushDraws }),
    },
    WorldRenderPipeline: pipeline,
    RuntimeFrameScheduler: {
      registerTimingObserver(o) { if (observer) return null; observer = o; return () => { observer = null; }; },
    },
  };
  const localStorage = {
    getItem: () => null, setItem(...args) { storageWrites.push(args); }, removeItem(...args) { storageWrites.push(args); },
  };
  const context = vm.createContext({window, document, localStorage, setTimeout, clearTimeout, performance: {now: () => stamp}});
  for (const source of files) vm.runInContext(source, context);
  const frame = (render = true) => {
    if (!observer) return;
    stamp += slush ? 15 : 20;
    observer.beginFrame(stamp);
    if (render) pipeline.renderFrame();
    observer.driver(slush ? 4 : 6, true);
    observer.endFrame();
  };
  const pump = async (promise, onFrame) => {
    let complete = false;
    promise.then(() => { complete = true; }, () => { complete = true; });
    for (let i = 0; i < 600 && !complete; i++) {
      onFrame?.(i);
      frame(i % 13 !== 0); // Non-rendering callbacks must not count toward measurements.
      await new Promise(resolve => setImmediate(resolve));
    }
    assert(complete, 'benchmark completes in bounded synthetic frames');
    return promise;
  };
  function assertRestored() {
    assert.equal(trees, true);
    assert.equal(slush, false);
    assert.equal(governor, true);
    assert.equal(window.WorldRenderPipeline.renderFrame, initialRender);
    assert.equal(observer, null);
    assert.equal(listeners.has('visibilitychange'), false);
    assert.equal(window.RenderABBenchmark.isRunning(), false);
    assert.deepEqual(storageWrites, []);
  }
  return { window, pump, changes, assertRestored,
    setArea(next) { area = next; }, setOutline(next) { outline = next; } };
}

async function testCompletionNotice() {
  let current = null; // Fake document's currently mounted completion panel.
  const copied = [], toasts = [];
  let denyClipboard = true;
  function element(tag) {
    return {
      tag, children: [], style: {}, handlers: {},
      setAttribute() {}, append(...children) { this.children.push(...children); },
      addEventListener(name, cb) { this.handlers[name] = cb; },
      remove() { if (current === this) current = null; },
      focus() {}, select() { this.selected = true; },
    };
  }
  const document = { createElement: element, getElementById: () => current,
    body: { append(panel) { current = panel; } } };
  const navigator = { clipboard: { async writeText(text) {
    if (denyClipboard) throw Error('Denied');
    copied.push(text);
  } } };
  const window = { ToastNotifications: { showToast: (...args) => toasts.push(args) } };
  const source = files[1]; // Exercise the exact UI helper without running a frame benchmark.
  const context = { document, navigator, window };
  vm.runInNewContext(source.slice(source.indexOf('  function showBenchmarkResult('), source.indexOf('  function installOptInRow(')), context);
  context.showBenchmarkResult('Opt-in performance A/B', 'Complete', 'first report');
  assert.equal(current.children[0].textContent, 'Opt-in performance A/B: Complete');
  assert.equal(toasts[0][1], true);
  const panel = current;
  const [copy, dismiss] = panel.children[1].children;
  await Promise.resolve();
  copy.handlers.click();
  await Promise.resolve();
  assert.equal(panel.children[2].style.display, 'block');
  assert.equal(panel.children[2].selected, true);
  denyClipboard = false;
  copy.handlers.click();
  await Promise.resolve();
  assert.deepEqual(copied, ['first report']);
  assert.match(copy.textContent, /Copied/);
  dismiss.handlers.click();
  assert.equal(current, null);
  context.showBenchmarkResult('Opt-in performance A/B', 'Stopped — Cancelled.', 'partial report');
  assert.equal(toasts.at(-1)[1], false);
  context.showBenchmarkResult('Opt-in performance A/B', 'Failed — no scene');
  assert.equal(current.children[1].children.length, 1, 'no stale report on failure');
}

function testLabControls() {
  const source = fs.readFileSync('docs/js/dev-spawner.js', 'utf8');
  const html = fs.readFileSync('docs/index.html', 'utf8');
  const select = html.match(/<select id="devWildernessLabSize"[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...select.matchAll(/option value="(\d+)"/g)].map(m => +m[1]), [1,4,9,16,25,36,49,64]);
  const biome = html.match(/<select id="devWildernessLabBiome"[\s\S]*?<\/select>/)[0];
  const ids = ['map_northern_cliffs', 'map_southern_cloud_forest', 'map_western_slope', 'map_eastern_mire'];
  for (const id of ids) assert(biome.includes('value="' + id + '"'));
  let selected = ids[1];
  const context = { document: { getElementById: id => ({ value: id === 'devWildernessLabSize' ? '64' : selected }) },
    window: { WildernessMapGenerator: { zoneMapIds: () => ids } } };
  vm.runInNewContext(source.slice(source.indexOf('  function _wildernessLabChunksPerSide('), source.indexOf('  function teleportToWildernessLab(')), context);
  assert.equal(context._wildernessLabChunksPerSide(), 8);
  assert.equal(context._wildernessLabOptions().sourceZoneId, ids[1]);
  selected = 'invalid';
  assert.equal(context._wildernessLabOptions().sourceZoneId, undefined);
  assert.equal(source.split('deps.regenerateWildernessLab(_wildernessLabChunksPerSide(), null, _wildernessLabOptions())').length, 3);
}

(async () => {
  await testCompletionNotice();
  testLabControls();
  const f = fixture();
  assert(f.window.RenderOptimizationSettings.benchmarkOptIns().some(t => t.id === 'slushSinglePass'));
  assert(!f.window.RenderOptimizationSettings.benchmarkOptIns().some(t => t.id === 'propBatches'));
  f.setOutline('shell');
  const options = { ids: ['slushSinglePass', 'treeInstancing', 'depthOutlineDistanceTaper', 'missing'], framesPerWindow: 12, warmupFrames: 4 };
  const run = f.window.RenderABBenchmark.runOptIns(options);
  await assert.rejects(f.window.RenderABBenchmark.runOptIns(options), /already running/);
  const r = await f.pump(run);
  assert.equal(r.aborted, null);
  assert.equal(r.backend, 'webgpu-webgl2');
  assert.equal(r.controlNoise.length, 2);
  assert.equal(r.noise.medianMs, 0);
  const wet = r.rows.find(x => x.id === 'slushSinglePass'), trees = r.rows.find(x => x.id === 'treeInstancing');
  assert.equal(wet.activity, 'observed');
  assert.equal(wet.delta.medianMs, -5);
  assert.equal(wet.delta.p95Ms, -5);
  assert.equal(wet.delta.driverMs, -2);
  assert.equal(wet.windows.map(w => w.order).join(','), 'AB,BA');
  assert.equal(trees.activity, 'not exercised');
  assert(r.skipped.some(x => x.id === 'depthOutlineDistanceTaper' && x.reason.includes('screen-space')));
  assert(r.skipped.some(x => x.id === 'missing'));
  assert.equal(f.changes.filter(x => x[0] === 'slush').map(x => x[1]).join(','), 'true,false');
  f.assertRestored();

  const cancelled = fixture();
  const cr = await cancelled.pump(cancelled.window.RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'], framesPerWindow: 12, warmupFrames: 4 }), () => {
    if (cancelled.changes.some(([key, on]) => key === 'slush' && on)) cancelled.window.RenderABBenchmark.cancelOptIns();
  });
  assert.equal(cr.aborted, 'Cancelled.');
  cancelled.assertRestored();
  const moved = fixture();
  const mr = await moved.pump(moved.window.RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'] }), i => { if (i === 3) moved.setArea('town'); });
  assert.match(mr.aborted, /scene/);
  moved.assertRestored();
  console.log('Opt-in A/B: paired timings, workload evidence, exclusions, transient restoration, and cancellation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
