#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const files = ['render-optimization-settings', 'render-ab-benchmark'].map(name => fs.readFileSync('docs/js/' + name + '.js', 'utf8'));
function fixture({ initialSlush = false, saved = null, opaqueOwner = false, unifiedOwner = false } = {}) {
  let observer, stamp = 0, area = 'map_southern_cloud_forest', governor = true, outline = 'screen';
  let trees = true, slush = initialSlush, slushDraws = 0, visual = false;
  let mixed = false, mixedFrames = 0; // Synthetic mixed-water traversal.
  let opaque = false, replayMode = 'full'; // Optional master mode owner, initially standalone Full.
  let wet = 0, rejected = 0, proofMs = 0, rejectSlush = false, dry = false, missingCounters = false; // Synthetic wet transactions and eligibility counters.
  let compareWet = false, sparseSide = null, sparseRenders = 0, frameWet = true;
  const changes = [], storageWrites = [], listeners = new Map();
  const scene = {}, renderer = {};
  const document = {
    readyState: 'loading', hidden: false, getElementById: () => null,
    addEventListener(name, cb) { listeners.set(name, cb); },
    removeEventListener(name, cb) { if (listeners.get(name) === cb) listeners.delete(name); },
  };
  const pipeline = {
    getGeneratedOutlineMode: () => outline, renderFrame() {
      if (dry || opaque || ['material','none','depth'].includes(replayMode) || (compareWet && !frameWet)) return;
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
      ...(opaqueOwner || unifiedOwner ? { isOpaqueWaterNoReplays: () => opaque, setOpaqueWaterNoReplays: v => { opaque = v; } } : {}),
      ...(unifiedOwner ? {
        getReplayMode: () => opaque ? 'opaque' : replayMode,
        setReplayMode: mode => { opaque=mode==='opaque'; replayMode=opaque?'full':mode; return mode; },
      } : {}),
      snapshot: () => ({ slushSinglePassEnabled: slush, mixedWaterBranchPruneEnabled: mixed }),
      setMixedWaterBranchPruneEnabled(v) { mixed = v; },
      setSlushSinglePassEnabled(v) { slush = v; changes.push(['slush', v]); },
      performanceCounters: () => missingCounters ? undefined : ({ waterReplayCount: wet, slushSinglePassDraws: slushDraws,
        slushSinglePassFallbacks: rejected, slushEligibilityMs: proofMs, slushRejectionCounts: { 'uneven slush': rejected },
        mixedWaterVisited: mixedFrames * 12, mixedWaterPrunedFrames: mixedFrames, mixedWaterPrunedBranches: mixedFrames * 3,
        mixedWaterPruneFallbacks: 0, mixedWaterBudgetFallbacks: 0, mixedWaterCooldownFallbacks: 0, mixedWaterAttempts: mixedFrames, mixedWaterPrepMs: mixedFrames * 0.25 }),
    },
    WorldRenderPipeline: pipeline,
    RuntimeFrameScheduler: {
      registerTimingObserver(o) { if (observer) return null; observer = o; return () => { observer = null; }; },
    },
  };
  const localStorage = {
    getItem: () => saved == null ? null : JSON.stringify(saved), setItem(...args) { storageWrites.push(args); }, removeItem(...args) { storageWrites.push(args); },
  };
  const context = vm.createContext({window, document, localStorage, setTimeout, clearTimeout, performance: {now: () => stamp}});
  for (const source of files) vm.runInContext(source, context);
  const frame = (render = true) => {
    if (!observer) return;
    if (compareWet && render) frameWet = slush !== sparseSide || ++sparseRenders % 16 === 5;
    stamp += compareWet ? (frameWet ? 25 : 15) : slush ? 15 : 20;
    observer.beginFrame(stamp);
    if (render) pipeline.renderFrame();
    observer.driver(compareWet ? (frameWet ? 6 : 4) : slush ? 4 : 6, true);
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
    useWetTiming(sparse) { compareWet = true; sparseSide = sparse; },
    dry() { dry = true; }, missingCounters() { missingCounters = true; } };
}

(async () => {
  const promoted = fixture({initialSlush:true});
  assert.equal(promoted.window.RenderOptimizationSettings.list().find(t => t.id === 'slushSinglePass').default, true);
  assert.equal(promoted.window.RenderOptimizationSettings.get('slushSinglePass'), true);
  assert.equal(promoted.window.RenderOptimizationSettings.get('mixedWaterPrune'), false);
  const savedOff = fixture({initialSlush:true,saved:{slushSinglePass:false}});
  assert.equal(savedOff.window.RenderOptimizationSettings.get('slushSinglePass'), false);
  savedOff.window.RenderOptimizationSettings.reset();
  assert.equal(savedOff.window.RenderOptimizationSettings.get('slushSinglePass'), true);
  const legacyDefault = fixture({initialSlush:true,opaqueOwner:true});
  assert.equal(legacyDefault.window.RenderOptimizationSettings.get('opaqueWaterNoReplays'),false,'legacy-only owner follows the new non-opaque default');
  const opaqueFixture = fixture({initialSlush:true,opaqueOwner:true,saved:{opaqueWaterNoReplays:true}});
  assert.equal(opaqueFixture.window.RenderOptimizationSettings.get('opaqueWaterNoReplays'),true);
  const skippedWet = await opaqueFixture.pump(opaqueFixture.window.RenderABBenchmark.runOptIns({ids:['slushSinglePass','mixedWaterPrune'],framesPerWindow:12,warmupFrames:4}));
  assert.equal(skippedWet.aborted,null);
  assert.equal(skippedWet.rows.length,0);
  for (const id of ['slushSinglePass','mixedWaterPrune']) assert(skippedWet.skipped.some(row=>row.id===id && row.reason.includes('Opaque water')));
  assert.equal(opaqueFixture.window.RenderOptimizationSettings.get('opaqueWaterNoReplays'),true);
  assert.equal(opaqueFixture.window.RenderOptimizationSettings.get('slushSinglePass'),true);
  for(const mode of ['material','none','depth','opaque']) {
    const bench=fixture({initialSlush:true,unifiedOwner:true,saved:mode==='material'?null:{heldReplayMode:mode}});
    assert.equal(bench.window.HeldObjectRenderOrder.getReplayMode(),mode);
    const report=await bench.pump(bench.window.RenderABBenchmark.runOptIns({ids:['slushSinglePass','mixedWaterPrune'],framesPerWindow:12,warmupFrames:4}));
    assert.equal(report.aborted,null);
    assert.equal(report.rows.length,0,'wet replay pilots must not run in '+mode);
    for(const id of ['slushSinglePass','mixedWaterPrune'])assert(report.skipped.some(row=>row.id===id&&row.reason.includes('bypasses wet replay')));
    assert.equal(bench.window.HeldObjectRenderOrder.getReplayMode(),mode,'benchmark preserves master mode');
    assert.equal(bench.window.RenderOptimizationSettings.get('slushSinglePass'),true);
  }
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
  assert.match(f.window.RenderABBenchmark.lastText(), /share of ON wet replays combined=100%/);
  assert.equal(wet.delta.medianMs, -5);
  assert.equal(wet.delta.p95Ms, -5);
  assert.equal(wet.delta.driverMs, -2);
  assert.equal(wet.windows.map(w => w.order).join(','), 'AB,BA');
  assert.equal(trees.activity, 'not exercised');
  assert(r.skipped.some(x => x.id === 'depthOutlineDistanceTaper' && x.reason.includes('screen-space')));
  assert(r.skipped.some(x => x.id === 'missing'));
  assert.equal(f.changes.filter(x => x[0] === 'slush').map(x => x[1]).join(','), 'true,false');
  f.assertRestored();

  assert.equal(wet.screening, 'median faster in each pair'); // Equal wet work with a real synthetic timing improvement.
  for (const sparse of [true, false, null]) {
    const bench = fixture();
    bench.useWetTiming(sparse);
    const result = await bench.pump(bench.window.RenderABBenchmark.runOptIns({
      ids: ['slushSinglePass'], framesPerWindow: 30, warmupFrames: 4,
    }));
    const row = result.rows[0];
    assert.equal(result.noise.medianMs, 0);
    assert.equal(row.activity, 'observed');
    assert.equal(row.delta.medianMs, sparse === null ? 0 : sparse ? -10 : 10);
    assert.equal(row.screening, sparse === null ? 'inconclusive' : 'inconclusive: wet workload differed');
    if (sparse === null) {
      assert(row.windows.every(w => w.on.slush.wet === w.on.slushRenders && w.off.slush.wet === w.off.slushRenders));
    }
    bench.assertRestored();
  }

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
  assert.match(rejected.window.RenderABBenchmark.lastText(), /share of ON wet replays combined=0%.*uneven slush=/);
  rejected.assertRestored();

  for (const mode of ['dry', 'missingCounters']) {
    const empty = fixture();
    empty[mode]();
    const er = await empty.pump(empty.window.RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'], framesPerWindow: 12, warmupFrames: 4 }));
    assert.equal(er.aborted, null);
    assert.equal(er.rows[0].activity, mode === 'dry' ? 'not exercised' : 'not verified');
    assert.equal(er.rows[0].screening, mode === 'dry' ? 'not exercised' : 'inconclusive');
    assert.match(empty.window.RenderABBenchmark.lastText(), mode === 'dry' ? /ON wet=0.*share of ON wet replays combined=n\/a/ : /counters unavailable/);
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
  assert.equal(proofContext.slushSinglePassRejection([large, small], {}, null, 100, 100), null); // Full-frustum proof can also certify coverage.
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

  // Exercise the production finite-frustum clipper using exact synthetic
  // orthographic and perspective projections, including the horizon.
  const boundsSource = heldSource.slice(heldSource.indexOf('  function slushReplayTileBounds('),
    heldSource.indexOf('  function prepareOverlayCoverTintMaterials('));
  class V {
    set(x,y,z) { Object.assign(this,{x,y,z}); return this; }
    copy(p) { return this.set(p.x,p.y,p.z); }
    lerp(p,t) { return this.set(this.x+(p.x-this.x)*t,this.y+(p.y-this.y)*t,this.z+(p.z-this.z)*t); }
    unproject(camera) { return this.copy(camera.project(this)); }
  }
  const box = {min:new V(),max:new V(),makeEmpty(){this.min.set(Infinity,Infinity,Infinity);this.max.set(-Infinity,-Infinity,-Infinity);},
    expandByPoint(p){for(const k of ['x','y','z']){this.min[k]=Math.min(this.min[k],p[k]);this.max[k]=Math.max(this.max[k],p[k]);}},
    isEmpty(){return this.max.x<this.min.x || this.max.y<this.min.y || this.max.z<this.min.z;}};
  const boundsContext = vm.createContext({THREE:{WebGLCoordinateSystem:1,WebGPUCoordinateSystem:2},slushReplayBounds:box,
    slushFrustumCorners:Array.from({length:8},()=>new V()),slushRayPoint:new V()});
  vm.runInContext(boundsSource,boundsContext);
  const boundsFor = boundsContext.slushReplayTileBounds;
  for(const gpu of [false,true]){
    const cam={isPerspectiveCamera:true,coordinateSystem:gpu?2:1,
      project(p){const depth=1/(1-(gpu?p.z:(p.z+1)/2)*0.9);return {x:p.x*depth,y:p.y*depth,z:-depth};}};
    const r=boundsFor(cam,null,-0.5,0.5);
    assert(r && r.min.x<=-10 && r.max.x>=10 && r.min.z<=-10 && r.max.z>=-1,'horizon-crossing finite frustum stays conservative');
    assert.equal(boundsFor(cam,null,20,21),null);
  }
  const ortho={isOrthographicCamera:true,coordinateSystem:1,project:p=>({x:p.x*4,y:p.z*4,z:p.y*4})};
  const orthoBounds=boundsFor(ortho,{x:40,y:40,z:20,w:20},-1,1,100,100);
  assert(orthoBounds && orthoBounds.min.x<=-1 && orthoBounds.max.x>=1 && orthoBounds.max.x<4);
  assert.equal(boundsFor(ortho,{x:0,y:0,z:0,w:1},-1,1,100,100),null);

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
