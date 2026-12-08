#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
let now=0, queued=null, id=0, reads=0, writes=0;
const errors=[];
const observers=[];
class Observer {
  static supportedEntryTypes=['longtask','long-animation-frame'];
  constructor(callback){this.callback=callback;this.pending=[];observers.push(this);}
  observe(options){this.type=options.type;}
  takeRecords(){return this.pending.splice(0);}
  disconnect(){this.disconnected=true;}
}
class WebGLRenderer {
  constructor(){this.info={render:{calls:0,triangles:0}};}
  render(scene,camera){
    if(scene.autoUpdate)scene.updateMatrixWorld();
    now+=2;
    this.info.render.calls=camera.layers.mask===1?30:1;
    this.info.render.triangles=this.info.render.calls*100;
  }
}
const window={PerformanceObserver:Observer,THREE:{WebGLRenderer},localStorage:{getItem(){reads++;return null;},setItem(){writes++;}},
  HeldObjectRenderOrder:{replayingDepth:false}, DenseForestWallBatches:{staticMatrixSnapshot:()=>({enabled:true,skippedLeaves:wallSkips})}};
let wallSkips=0;
// Simulated lifetime owner counters: capture must subtract the pre-existing values.
let cullFrames=40, auxPasses=80;
window.WildernessDistanceCull={measurementCounters:()=>({profiledFrames:cullFrames, hideWrites:cullFrames*2})};
window.AuxPassRootPrune={measurementCounters:()=>({profiledPasses:auxPasses, representedDescendants:auxPasses*5})};
// Simulate a diagnostic reader that queries collision while snapshots are taken.
window.SceneLoadSummary={summary(){window.WorldCollision?.blocksBox('forest',0,0);return {};}};
const context=vm.createContext({window,console:{log:console.log,warn:(...a)=>errors.push(a),error:(...a)=>errors.push(a)},
  performance:{now:()=>now},document:{readyState:'loading',addEventListener(){}},
  requestAnimationFrame(fn){assert.equal(queued,null,'one scheduler RAF');queued=fn;return ++id;},cancelAnimationFrame(){queued=null;}});
const load=name=>vm.runInContext(fs.readFileSync('docs/js/'+name,'utf8'),context,{filename:name});
load('runtime-frame-scheduler.js');
load('render-layers.js');
load('render-hooks.js');
load('performance-debug.js'); // Actual public timing API; no overlay or browser instrumentation installation.
load('world-collision.js');
load('probe-performance-capture.js');
const S=window.RuntimeFrameScheduler,P=window.ProbePerformanceCapture,F=window.PerfProfiler,H=window.RenderHooks;
assert.equal(F.isEnabled(),false);
assert.equal(F.begin('inactive'),null,'normal gameplay has no profiler token');
const renderer=new WebGLRenderer(), camera={layers:{mask:1}};
const scene=Object.create({updateMatrixWorld(){now+=5;wallSkips+=10;}});
scene.autoUpdate=true;
let pass='main', fail=false, noWorld=false, extraMs=0;
window.WorldRenderPipeline={currentPass:()=>pass};
const original=scene.updateMatrixWorld;
H.register({id:'existing-static-wall-hook',order:900000000,appliesTo:ctx=>ctx.scene===scene&&scene.autoUpdate,
  before(){scene.updateMatrixWorld=function(){return original.call(this);};},
  after(){delete scene.updateMatrixWorld;}});
S.register('input-fixture',()=>{now+=2;},{phase:'input'});
S.register('pre-render-fixture',()=>{now+=4;},{phase:'pre-render'});
S.register('post-fixture',()=>{now+=1;},{phase:'post-game'});
S.setFrameDriver(()=>{
  const loop=F.begin('gameLoop total');
  window.WorldCollision.blocksBox('forest',0,0); // One actual static query per scheduler frame.
  F.measure('work',()=>{now+=3+extraMs;}); F.measure('work',()=>{now+=1;});
  F.record('custom direct counter',.25);
  S.checkpoint('pre-render');
  if(!noWorld){
    if(P.active){cullFrames++;auxPasses+=2;} // One cull and two auxiliary passes in each attempted world frame.
    P.markArea('forest'); H.beginWorldFrame({renderer,scene,camera});
    try {
      renderer.render(scene,camera);
      assert.equal(scene.updateMatrixWorld,original,'native timing and earlier static wrapper restored in order');
      assert.equal(Object.hasOwn(scene,'updateMatrixWorld'),false);
      scene.autoUpdate=false; window.HeldObjectRenderOrder.replayingDepth=true;
      camera.layers.mask=1; renderer.render(scene,camera); // Same WORLD mask, different pass classification.
      if(fail)throw Error('fixture driver failure');
    }finally{
      scene.autoUpdate=true;camera.layers.mask=1;window.HeldObjectRenderOrder.replayingDepth=false;H.endWorldFrame();
    }
  }
  F.end(loop);
});
function tick(t,raf=t){now=t;const fn=queued;queued=null;assert.equal(typeof fn,'function');fn(raf);}
P.start('forest');
assert.equal(F.isEnabled(),false,'capture never enables overlay or expensive wrapper profiling');
tick(0); // Warmup/census frame excluded.
F.measure('deferred classification',()=>{now+=3;});
tick(100);tick(200);
fail=true;tick(300);fail=false;
noWorld=true;tick(400);noWorld=false;
tick(500);tick(600);
observers[0].pending.push({name:'self',startTime:30,duration:60}, {name:'outside',startTime:-10,duration:55});
observers[1].pending.push({startTime:100,duration:80,blockingDuration:30,renderStart:150,styleAndLayoutStart:170,scripts:[{sourceURL:'https://example.com/docs/js/animals.js?query=secret',sourceFunctionName:'update',duration:70,forcedStyleAndLayoutDuration:2}]});
const report=P.finish();
assert.equal(report.version,3);
assert.equal(report.worldCollision.staticQueries,7,'diagnostic snapshot queries do not enter the timed interval');
assert.equal(report.worldCollision.candidatesPerStaticQuery,0);
assert.equal(report.worldCollision.maxStaticCandidatesPerSchedulerFrame,0);
assert.equal(report.worldCollision.staticQueryTiming.calls,7,'timing and count boundaries agree');
assert.equal(report.worldCollision.staticQueryTiming.maxMs,0);
const collisionLines = window.WorldCollision.debugReportLines('forest', report.worldCollision); // The normal mobile report renders the armed window with the same counters.
assert(collisionLines.includes('Static collision capture: 7 queries, 0 visits, 0 visits/query, peak 0 visits/frame, 0 ms total / 0 ms worst'));
assert(!window.WorldCollision.debugReportLines('forest').some(line => line.startsWith('Static collision capture:')),
  'an unarmed report has no sample window');

assert.equal(report.rafTimestampIntervals.meanMs,100);
assert.equal(report.rafTimestampIntervals.p95Ms,100,'p95 survives the mobile capture export');
assert.equal(report.countersAtStart.wildernessCull.profiledFrames,40);
assert.equal(report.counterDeltas.wildernessCull.profiledFrames,6,'includes warmup and interrupted world frames');
assert.equal(report.counterDeltas.wildernessCull.hideWrites,12);
assert.equal(report.countersAtStart.auxPrune.profiledPasses,80);
assert.equal(report.counterDeltas.auxPrune.profiledPasses,12);
assert.equal(report.counterDeltas.auxPrune.representedDescendants,60);
assert.equal(report.browser.longtask.count,1);
assert.equal(report.browser.longtask.totalMs,60);
assert.equal(report.browser['long-animation-frame'].worst[0].scripts[0].source,'js/animals.js');
assert.equal(report.browser['long-animation-frame'].worst[0].styleToEndMs,10);
{ const frame = report.browser['long-animation-frame'].worst[0], total = report.browser['long-animation-frame'];
  assert.equal(frame.preRenderMs, 50, 'time before the rendering phase began'); // renderStart 150 - start 100
  assert.equal(frame.renderPhaseMs, 30, 'rendering phase: rAF callbacks, style/layout, paint, present'); // end 180 - 150
  assert.equal(frame.scriptMs, 70); assert.equal(frame.unattributedMs, 10, 'frame time no script owned');
  assert.equal(total.unattributedMs, 10); assert.equal(total.renderPhaseMs, 30); }
assert(observers.every(o=>o.disconnected));
assert.equal(report.slowFrameIntervals[0].intervalMs,100);
assert.equal(report.slowFrameIntervals[0].betweenCallbacksMs,80);
assert.equal(report.slowSchedulerFrames.length,0);
assert.equal(report.completeFrames,4);
assert.deepEqual(JSON.parse(JSON.stringify(report.outsideFrameSubsystems)),[{name:'deferred classification',calls:1,totalMs:3,maxCallMs:3}]);
assert.equal(report.interruptedFrames,1);
assert.equal(report.skippedNonWorldFrames,1);
assert.equal(report.discardedWarmupFrames,1);
assert.equal(report.schedulerBoundaryAvailable,true);
assert.equal(report.fps,10);
assert.equal(report.gameLoop.meanMs,17);
assert.equal(report.schedulerFrame.meanMs,20);
assert.equal(report.subsystems.find(x=>x.name==='work').msPerFrame,4);
assert.equal(report.subsystems.find(x=>x.name==='work').callsPerFrame,2);
assert.equal(report.subsystems.find(x=>x.name==='scheduler: pre-render/pre-render-fixture').msPerFrame,4);
assert.equal(report.subsystems.find(x=>x.name==='custom direct counter').msPerFrame,.25);
const base=report.nativePasses.find(x=>x.name==='main/world/WORLD/matrix-walk');
const replay=report.nativePasses.find(x=>x.name==='main/held-replay/WORLD/matrix-reuse');
assert.equal(base.msPerFrame,7);
assert.equal(base.sceneMatrixMsPerFrame,5);
assert.equal(base.drawsPerFrame,30);
assert.equal(base.sceneMatrixCalls,4);
assert.equal(replay.msPerFrame,2);
assert.equal(replay.sceneMatrixCalls,0);
assert.equal(report.counterDeltas.staticWall.skippedLeaves,60,'lifetime counter delta includes warmup and failed rendered frame');
assert.equal(writes,0,'capture changes no saved settings');
assert.equal(P.active,false);assert.equal(F.begin('inactive'),null);
assert(!H.list().includes('pixel-probe-performance-window'),'capture hook removed on finish');
assert.equal(P.finish(),report,'limit/tap can retrieve the same completed report');
P.start('forest');tick(700);P.cancel();assert.equal(P.finish(),null);
const cancelledCounter=window.WorldCollision.performanceCounters().staticQueries;
window.WorldCollision.blocksBox('forest',0,0);
assert.equal(window.WorldCollision.performanceCounters().staticQueries,cancelledCounter+1,'normal collision continues after cancellation');
P.start('forest');tick(800);extraMs=60;tick(900);extraMs=0;tick(20900);
const limited=P.finish();assert.equal(limited.reason,'limit');assert.equal(limited.completeFrames,1);
assert.equal(limited.slowSchedulerFrames[0].schedulerMs,80);
assert.equal(limited.counterDeltas.wildernessCull.profiledFrames,2,'new capture excludes previous/cancelled sessions');
assert.equal(limited.counterDeltas.auxPrune.profiledPasses,4);
assert.equal(limited.terminalFrameGap.rafIntervalMs,20000);
assert.equal(limited.terminalFrameGap.sinceLastSchedulerEndMs,19920);
assert(observers.every(o=>o.disconnected));
assert.equal(P.active,false);
P.start('forest');tick(20910,1000);tick(21010,2000);const skew=P.finish();
assert.equal(skew.frameIntervals.meanMs,100,'wall-clock callback gap drives FPS');assert.equal(skew.rafTimestampIntervals.meanMs,1000,'RAF skew reported separately');
const off=S.registerTimingObserver({beginFrame(){throw Error('diagnostic error');}});
assert.equal(typeof off,'function');tick(21100);off();
assert.equal(errors.length,2,'driver and observer errors isolated');
// Passive capture never occupies the explicit probe's timing slot.
{
  const calls=[];
  let decline=false;
  const stopPassive=S.registerTimingObserver({beginFrame(){calls.push('begin');return !decline;},subscriber(){calls.push('subscriber');},driver(){calls.push('driver');},endFrame(){calls.push('end');}},{fallback:true});
  assert.equal(typeof stopPassive,'function');
  assert.equal(S.registerTimingObserver({}, {fallback:true}),null);
  tick(21200);
  assert.equal(calls[0],'begin');assert.equal(calls.at(-1),'end');
  calls.length=0;decline=true;tick(21300);
  assert.deepEqual(calls,['begin']);
  calls.length=0;decline=false;
  P.start('forest');tick(21400);tick(21500);
  const dedicated=P.finish();
  assert.equal(dedicated.schedulerBoundaryAvailable,true);
  assert.equal(dedicated.completeFrames,1);
  assert.deepEqual(calls,[],'primary observer fully owns explicit probe');
  tick(21600);assert.equal(calls.at(-1),'end');
  stopPassive();calls.length=0;tick(21700);assert.deepEqual(calls,[]);
  assert.equal(F.begin('inactive after passive'),null);
}
console.log('Pixel Probe performance window: actual scheduler/RenderHooks/PerfProfiler, native matrix/pass attribution, interval statistics, bounds and cleanup passed');


// The ordinary pixel probe still owns its sampling pointer, but free recording
// must leave mouse, touch, and controller-driven gameplay entirely alone.
{
  const controls = new Map(); // Fake HUD elements use the real module's event wiring.
  function element(id) {
    const listeners = new Map();
    const el = { id, style: {}, textContent: '', listeners,
      addEventListener(type, fn) { listeners.set(type, fn); },
      removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
      cloneNode() { return element(''); },
      before(other) { controls.set(other.id, other); },
      querySelector() { return label; },
      getBoundingClientRect() { return { left: 10, top: 20, width: 100, height: 50 }; }
    };
    if (id) controls.set(id, el);
    return el;
  }
  const label = element('label'), hint = element('pixelProbeHint');
  const arm = element('debugProbeArmBtn'), direct = element('debugProbeRecordBtn'), cancel = element('pixelProbeCancelBtn'), canvas = element('canvas');
  let starts = 0, cancels = 0, finishes = 0; // Capture lifecycle is observable without a GPU.
  const probeWindow = {
    PerfProfiler: {},
    ProbePerformanceCapture: { start() { starts++; }, cancel() { cancels++; }, finish() { finishes++; } },
    HobunjiRenderer: { afterNextFrame: () => new Promise(() => {}) }
  };
  const probeContext = vm.createContext({
    window: probeWindow, THREE: { Raycaster: class {} },
    document: { getElementById: id => controls.get(id) || null },
    setTimeout: fn => fn(), console
  });
  vm.runInContext(fs.readFileSync('docs/js/pixel-probe.js', 'utf8'), probeContext);
  probeWindow.PixelProbe.init({ renderer: { domElement: canvas, isWebGPURenderer: true },
    closeMenu() {}, getCurrentArea: () => 'forest' });
  const record = controls.get('pixelProbeRecordBtn'), click = { stopPropagation() {} };
  arm.listeners.get('click')();
  assert.equal(probeWindow.PixelProbe.armed, true);
  assert(canvas.listeners.has('pointerdown'));
  record.listeners.get('click')(click);
  assert.equal(probeWindow.PixelProbe.armed, false);
  assert.equal(probeWindow.PixelProbe.recording, true);
  assert(!canvas.listeners.has('pointerdown'), 'camera drag starts are not consumed in free recording');
  assert.equal(starts, 2, 'mode switch restarts the bounded recording');
  assert.equal(record.textContent, 'Finish recording');
  cancel.listeners.get('click')(click);
  assert.equal(probeWindow.PixelProbe.recording, false);
  assert.equal(cancels, 1);
  assert.equal(hint.style.display, 'none');
  direct.listeners.get('click')();
  assert.equal(probeWindow.PixelProbe.recording, true, 'Debug menu can start free recording without arming a pixel');
  assert.equal(direct.textContent, '⏱ Finish recording');
  assert(!canvas.listeners.has('pointerdown'));
  direct.listeners.get('click')();
  assert.equal(finishes, 1, 'explicit finish stops timing before pixel readback');
  assert.equal(probeWindow.PixelProbe.recording, false);
  assert.equal(record.style.display, 'none');
  assert(!canvas.listeners.has('pointerdown'));
}

// The HUD must be outside the menu's hidden ancestor, not just position:fixed.
{
  const html=fs.readFileSync('docs/index.html','utf8');
  assert(html.indexOf('id="pixelProbeHint"') > html.indexOf('<!-- /menuPanel -->'));
  assert(html.includes('id="debugProbeRecordBtn"'));
}
