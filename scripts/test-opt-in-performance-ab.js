#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const files = ['render-optimization-settings', 'render-ab-benchmark'].map(name => fs.readFileSync('docs/js/' + name + '.js', 'utf8'));
function fixture() {
  let observer, stamp = 0, area = 'map_southern_cloud_forest', governor = true, outline = 'screen';
  let trees = true, slush = false, slushDraws = 0, visual = false;
  let areaIndex = false, huntGate = false, excluded = 0, hunts = 0; // Transient simulation owners exercised by the paired sweep.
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
    ActorRegistry: { playerCount: () => 1, hostileAreaIndex: {
      available: () => true, isEnabled: () => areaIndex,
      setEnabled(v) { areaIndex = v; changes.push(['areaIndex', v]); }, snapshot: () => ({ stableExcluded: excluded }), audit: () => ({ok:true}),
    } },
    WildlifeFoodWeb: {
      get ambientHuntGateEnabled() { return huntGate; },
      setAmbientHuntGateEnabled(v) { huntGate = v; changes.push(['huntGate', v]); },
      getDebug: () => ({ ambientHuntGate: { food: hunts, grazing: 0, veteran: 0 } }),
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
    if (render) { pipeline.renderFrame(); if (areaIndex) excluded += 80; if (huntGate) hunts++; }
    observer.driver(slush ? 4 : 6, true);
    observer.endFrame();
  };
  const pump = async (promise, onFrame) => {
    let complete = false;
    promise.then(() => { complete = true; }, () => { complete = true; });
    for (let i = 0; i < 1800 && !complete; i++) {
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
    assert.equal(areaIndex, false); assert.equal(huntGate, false);
    assert.equal(window.WorldRenderPipeline.renderFrame, initialRender);
    assert.equal(observer, null);
    assert.equal(listeners.has('visibilitychange'), false);
    assert.equal(window.RenderABBenchmark.isRunning(), false);
    assert.deepEqual(storageWrites, []);
  }
  return { window, pump, changes, assertRestored,
    setArea(next) { area = next; }, setOutline(next) { outline = next; } };
}

(async () => {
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

  const sim = fixture();
  const sr = await sim.pump(sim.window.RenderABBenchmark.runOptIns({ ids: ['hostileAreaIndex', 'activityGatedWildlife'], framesPerWindow: 12, warmupFrames: 4 }));
  assert.equal(sr.aborted, null);
  for(const id of ['hostileAreaIndex','activityGatedWildlife']) {
    assert.equal(sr.rows.find(x=>x.id===id).activity, 'observed');
    assert.equal(sr.basis.find(([key])=>key===id)[1], false);
  }
  assert.equal(sr.rows[sr.rows.length-1].id,'activityGatedWildlife','ecology-changing experiment runs after parity-oriented controls');
  sim.assertRestored();
  const cancelledSim = fixture();
  const csr = await cancelledSim.pump(cancelledSim.window.RenderABBenchmark.runOptIns({ ids: ['hostileAreaIndex'], framesPerWindow: 12, warmupFrames: 4 }), () => {
    if (cancelledSim.changes.some(([key,on])=>key==='areaIndex'&&on)) cancelledSim.window.RenderABBenchmark.cancelOptIns();
  });
  assert.equal(csr.aborted,'Cancelled.');cancelledSim.assertRestored();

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
