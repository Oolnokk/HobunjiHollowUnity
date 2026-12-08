#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const files = ['render-optimization-settings', 'render-ab-benchmark'].map(name => fs.readFileSync('docs/js/' + name + '.js', 'utf8'));
function fixture() {
  let observer, stamp = 0, area = 'map_southern_cloud_forest', governor = true, outline = 'screen';
  let trees = true, slush = false, slushDraws = 0, visual = false;
  let mixed = false, mixedFrames = 0; // Synthetic mixed-water traversal.
  let wet = 0, rejected = 0, proofMs = 0, rejectSlush = false, dry = false, missingCounters = false; // Synthetic wet transactions and eligibility counters.
  const changes = [], storageWrites = [], listeners = new Map();
  const scene = {}, renderer = {};
  const document = {
    readyState: 'loading', hidden: false, getElementById: () => null,
    addEventListener(name, cb) { listeners.set(name, cb); },
    removeEventListener(name, cb) { if (listeners.get(name) === cb) listeners.delete(name); },
  };
  const pipeline = {
    getGeneratedOutlineMode: () => outline, renderFrame() {
      if (dry) return;
      wet++;
      if (mixed) mixedFrames++;
      if (slush) { proofMs += 0.125; if (rejectSlush) rejected++; else slushDraws++; }
    },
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
      snapshot: () => ({ slushSinglePassEnabled: slush, mixedWaterBranchPruneEnabled: mixed }),
      setMixedWaterBranchPruneEnabled(v) { mixed = v; },
      setSlushSinglePassEnabled(v) { slush = v; changes.push(['slush', v]); },
      performanceCounters: () => missingCounters ? undefined : ({ waterReplayCount: wet, slushSinglePassDraws: slushDraws,
        slushSinglePassFallbacks: rejected, slushEligibilityMs: proofMs, slushRejectionCounts: { 'uneven slush': rejected },
        mixedWaterVisited: mixedFrames * 12, mixedWaterPrunedFrames: mixedFrames, mixedWaterPrunedBranches: mixedFrames * 3,
        mixedWaterPruneFallbacks: 0, mixedWaterBudgetFallbacks: 0, mixedWaterPrepMs: mixedFrames * 0.25 }),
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
    assert.equal(mixed, false);
    assert.equal(governor, true);
    assert.equal(window.WorldRenderPipeline.renderFrame, initialRender);
    assert.equal(observer, null);
    assert.equal(listeners.has('visibilitychange'), false);
    assert.equal(window.RenderABBenchmark.isRunning(), false);
    assert.deepEqual(storageWrites, []);
  }
  return { window, pump, changes, assertRestored,
    setArea(next) { area = next; }, setOutline(next) { outline = next; }, rejectSlush() { rejectSlush = true; },
    dry() { dry = true; }, missingCounters() { missingCounters = true; } };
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
  for (const w of wet.windows) {
    assert.equal(w.on.slush.combined, w.on.slush.wet);
    assert.equal(w.on.slush.rejected, 0);
    assert.equal(w.on.slush.eligibilityMs, w.on.slush.combined * 0.125);
    assert.equal(w.off.slush.combined, 0);
    assert(w.on.slush.combined >= w.on.frames); // Non-rendering gaps can exclude intervals but not wet transactions.
  }
  assert.match(f.window.RenderABBenchmark.lastText(), /optimized=100%/);
  assert.equal(wet.delta.medianMs, -5);
  assert.equal(wet.delta.p95Ms, -5);
  assert.equal(wet.delta.driverMs, -2);
  assert.equal(wet.windows.map(w => w.order).join(','), 'AB,BA');
  assert.equal(trees.activity, 'not exercised');
  assert(r.skipped.some(x => x.id === 'depthOutlineDistanceTaper' && x.reason.includes('screen-space')));
  assert(r.skipped.some(x => x.id === 'missing'));
  assert.equal(f.changes.filter(x => x[0] === 'slush').map(x => x[1]).join(','), 'true,false');
  f.assertRestored();

  const mixed = fixture();
  const mixedReport = await mixed.pump(mixed.window.RenderABBenchmark.runOptIns({ ids: ['mixedWaterPrune'], framesPerWindow: 12, warmupFrames: 4 }));
  assert.equal(mixedReport.aborted, null);
  assert.equal(mixedReport.rows[0].activity, 'observed');
  for (const w of mixedReport.rows[0].windows) {
    assert.equal(w.on.mixed.mixedWaterVisited, w.on.mixed.mixedWaterPrunedFrames * 12);
    assert.equal(w.on.mixed.mixedWaterPrepMs, w.on.mixed.mixedWaterPrunedFrames * 0.25);
  }
  assert.match(mixed.window.RenderABBenchmark.lastText(), /Mixed water detail .*visited=/);
  mixed.assertRestored();

  const rejected = fixture();
  rejected.rejectSlush();
  const rr = await rejected.pump(rejected.window.RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'], framesPerWindow: 12, warmupFrames: 4 }));
  assert.equal(rr.rows[0].activity, 'wet replay rejected');
  assert.equal(rr.rows[0].screening, 'not exercised');
  for (const w of rr.rows[0].windows) {
    assert.equal(w.on.slush.combined, 0);
    assert.equal(w.on.slush.rejected, w.on.slush.wet);
    assert.equal(w.on.slush.reasons['uneven slush'], w.on.slush.rejected);
  }
  assert.match(rejected.window.RenderABBenchmark.lastText(), /optimized=0%.*uneven slush=/);
  rejected.assertRestored();

  for (const mode of ['dry', 'missingCounters']) {
    const empty = fixture();
    empty[mode]();
    const er = await empty.pump(empty.window.RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'], framesPerWindow: 12, warmupFrames: 4 }));
    assert.equal(er.aborted, null);
    assert.equal(er.rows[0].activity, mode === 'dry' ? 'not exercised' : 'not verified');
    assert.equal(er.rows[0].screening, mode === 'dry' ? 'not exercised' : 'inconclusive');
    assert.match(empty.window.RenderABBenchmark.lastText(), mode === 'dry' ? /ON wet=0.*optimized=n\/a/ : /counters unavailable/);
    empty.assertRestored();
  }

  // Exercise the production proof with one large certified chunk and one
  // smaller scanned chunk, without constructing a renderer.
  const heldSource = fs.readFileSync('docs/js/held-object-render-order.js', 'utf8');
  const proofSource = heldSource.slice(heldSource.indexOf('  function slushSinglePassRejection('),
    heldSource.indexOf('  function slushReplayTileBounds('));
  assert(proofSource.includes('function slushSinglePassRejection'));
  const proofContext = vm.createContext({
    slushWorldGridMatrix: {}, getSurfaceOcclusionDepthOnly: () => undefined,
    slushReplayTileBounds: () => ({ min: { x: 0, z: 0 }, max: { x: 20, z: 10 } }),
  });
  vm.runInContext(proofSource, proofContext);
  const parent = {};
  const cover = (bounds, flat, y, full = true) => {
    const size = (bounds[2] - bounds[0]) * (bounds[3] - bounds[1]);
    const heights = new Float32Array(size).fill(y);
    return { parent, matrixWorld: { equals: () => true },
      material: { isMeshBasicMaterial: true, userData: { environmentSurfaceMicroPlateauMaterial: 'slush' } },
      geometry: { boundingBox: { min: { y }, max: { y } }, userData: { hobunjiFlatSlushCap: flat },
        attributes: { position: { getY: () => y } } },
      userData: { environmentSurfaceRuntime: true, hobunjiWaterTileFootprint: {
        staticSlush: true, slushFull: full, bounds, slushTileHeights: heights, slushTileMinHeights: heights.slice(),
      } },
    };
  };
  const large = cover([0, 0, 12, 10], true, 1);
  const small = cover([12, 0, 14, 10], false, 1);
  const proof = covers => proofContext.slushSinglePassRejection(covers, {}, {});
  assert.equal(proofContext.slushSinglePassRejection([large, small], {}, null, 100, 100, 'disabled'), 'unbounded stencil region: disabled');
  assert.equal(proof([large, small]), null); // 120 flat tiles bypass the 96-tile scan budget.
  assert.equal(proof([large, cover([12, 0, 14, 10], false, 2)]), 'uneven slush');
  assert.equal(proof([small, large]), null); // Independent of chunk order.
  assert.equal(proof([cover([0, 0, 12, 10], true, 1, false), small]), 'tile budget');
  const malformed = cover([12, 0, 14, 10], false, 1);
  malformed.userData.hobunjiWaterTileFootprint.slushTileHeights = new Float32Array(0);
  assert.equal(proof([large, malformed]), 'missing tile bounds');
  const water = cover([12, 0, 14, 10], false, 1);
  water.material.userData.environmentSurfaceMicroPlateauMaterial = 'water';
  assert.equal(proof([large, water]), 'non-slush cover');
  small.userData.hobunjiWaterTileFootprint.slushTileMinHeights[0] = 0;
  assert.equal(proof([large, small]), 'uneven slush');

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
