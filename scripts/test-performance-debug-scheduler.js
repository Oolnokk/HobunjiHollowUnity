#!/usr/bin/env node
'use strict';

// Regression for the RAF-ownership migration of performance-debug.js's two
// loops:
//   - frameLoop: opt-in FPS counter/profiler overlay. Registers once with
//     RuntimeFrameScheduler on first activation and is toggled via
//     setEnabled() from setFpsEnabled()/setProfilerEnabled() thereafter -
//     the event-driven setEnabled() gating pattern documented in
//     docs/architecture/runtime-frame-scheduler.md.
//   - lagWatchLoop: opt-in relative gameplay hitch recorder, no automatic cache scans.
// Both are single-context (shipped game only, dynamically loaded by
// docs/debug.js, never a docs/tools/* editor page), so neither needs a
// requestAnimationFrame fallback.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/performance-debug.js', 'utf8');
const debugSource = fs.readFileSync('docs/debug.js', 'utf8'); // Snapshot context lives in the early debug bootstrap and is source-guarded here with the performance UI.
assert(source.includes("root.RuntimeFrameScheduler.register(FRAME_LOOP_SCHEDULER_ID, frameLoop"), 'frameLoop must register with the scheduler');
assert(source.includes('root.RuntimeFrameScheduler.setEnabled(FRAME_LOOP_SCHEDULER_ID, active)'), 'frameLoop must be toggled via setEnabled once registered');
assert(source.includes("root.RuntimeFrameScheduler.register(HITCH_ID, lagWatchLoop"), 'lagWatchLoop must register with the scheduler');
assert(source.includes('root.RuntimeFrameScheduler?.setProfilingEnabled?.(profilerEnabled)'), 'Performance Profiler must toggle the scheduler\'s built-in per-subscriber timers');
assert(source.includes('scheduler: schedulerProfileSnapshot()'), 'PerfProfiler snapshots must expose the scheduler phase/subscriber breakdown');
assert(!/requestAnimationFrame\(frameLoop\)/.test(source), 'frameLoop must no longer self-schedule a raw requestAnimationFrame');
assert(!/requestAnimationFrame\(lagWatchLoop\)/.test(source), 'lagWatchLoop must no longer self-schedule a raw requestAnimationFrame');
assert(!source.includes('LAG_SNAPSHOT_FPS_THRESHOLD'), 'fixed FPS cache trigger is retired');
assert(source.includes("cacheBtn.textContent = 'Copy current'"), 'manual performance snapshots must be copyable in-game without DevTools');
assert.equal((source.match(/HobunjiCacheAudit\?\.snapshot\?\.\(\)/g) || []).length, 1, 'cache snapshot is available only on explicit manual request');
assert(debugSource.includes('harlyaoRenderComplexity: window.HarlyaoNightMarch?.visualComplexitySnapshot?.() || null'), 'copied snapshots include on-demand Harlyao scene-graph complexity');
assert(debugSource.includes("phase: isNight == null ? 'unknown' : (isNight ? 'night' : 'day')"), 'copied snapshots label day versus night');
assert(debugSource.includes('harlyaoVisible: !!harlyao?.visible'), 'copied snapshots identify a visible ghost march');

function buildFixture() {
  const registered = new Map();
  const schedulerDebug = {
    registered: 0,
    enabled: 0,
    scheduled: true,
    hasFrameDriver: true,
    profilingEnabled: false,
    entries: [],
  };
  let timingObserver = null; // Exclusive scheduler observer fixture.
  let clock = 1000;
  let cacheCalls = 0;
  let area = 'test';
  let menuOpen = false;
  const listeners = new Map();
  const player = { id: 'player', x: 0, y: 0, vx: 3, vy: 4, health: 100 };
  const windowObject = {
    Combat: { deps: { player, TILE: 16, getCurrentArea: () => area, hostileObjects: new Set([{id:'wolf', creatureKey:'wolf', x:16, y:0, health:10, _animalAttack:{id:'Pounce'}}]) } },
    WorldRenderPipeline: { frameDraws: () => ({draws: 123, triangles: 456, renderCalls: 3}) },
    HobunjiCacheAudit: { snapshot() { cacheCalls++; return {}; } },
    RuntimeFrameScheduler: {
      register(id, fn, options) { registered.set(id, { fn, options, enabled: true }); },
      setEnabled(id, enabled) {
        const entry = registered.get(id);
        if (!entry) return false;
        entry.enabled = !!enabled;
        return true;
      },
      registerTimingObserver(observer) { if(timingObserver)return null; timingObserver=observer; return ()=>{if(timingObserver===observer)timingObserver=null;}; },
      setProfilingEnabled(enabled) { schedulerDebug.profilingEnabled = !!enabled; },
      getDebug() { return schedulerDebug; },
    },
    localStorage: { getItem: () => null, setItem() {} },
    __farmLog: null,
    performance: { now: () => clock, memory: undefined },
  };
  const documentObject = {
    readyState: 'complete',
    addEventListener(name,fn) { listeners.set(name,fn); },
    getElementById: id => id === 'menuPanel' ? {classList:{contains: () => menuOpen}} : null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, appendChild(){}, addEventListener(){}, classList: { add(){}, remove(){} } }),
    body: { appendChild() {} },
  };
  const sandbox = {
    window: windowObject,
    document: documentObject,
    console,
    performance: windowObject.performance,
    location: { search: '' },
    URLSearchParams,
    setTimeout: () => 0,
    Math, Number, Object, Array, Set, Map, WeakMap, String, JSON, Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'performance-debug.js' });
  return { windowObject, registered, schedulerDebug, getTimingObserver:()=>timingObserver, api: windowObject.PerfProfiler, setClock: t => { clock = t; }, cacheCalls: () => cacheCalls, setArea: a => { area = a; }, setMenu: open => { menuOpen = open; }, documentObject, listeners };
}

// --- Hitch recorder is off by default; steady low FPS must not trigger. ---
{
  const { registered, windowObject, setClock, cacheCalls } = buildFixture();
  const recorder = windowObject.GameplayHitchRecorder;
  assert(!recorder.isEnabled());
  assert(!registered.has('performance-debug-lag-watch'));
  recorder.setEnabled(true);
  const entry = registered.get('performance-debug-lag-watch');
  assert.equal(entry.options.phase, 'pre-game');
  const tick = timestamp => { setClock(timestamp); entry.fn({timestamp}); };
  for (let t = 1000; t <= 13000; t += 100) tick(t); // 10 FPS steady.
  assert.equal(recorder.history().length, 0);
  recorder.noteAttack({id:7,data:{meleeThreat:{source:'Test strike'}}},windowObject.Combat.deps.player,'strike');
  tick(13250);
  const result = recorder.history()[0];
  assert(result);
  assert.equal(result.baselineFps, 10);
  assert.equal(result.triggerFps, 4);
  assert.equal(result.player.speed, 5);
  assert.equal(result.enemies[0].attack, 'Pounce');
  assert.equal(result.recentAttacks[0].attack, 'Test strike');
  assert.equal(result.render.calls, 123, 'live render count with profiler off');
  tick(13500); // Self-cost exclusion.
  tick(13750); // Cooldown.
  assert.equal(recorder.history().length, 1);
  assert.equal(cacheCalls(), 0);
  recorder.setEnabled(false);
  assert.equal(entry.enabled, false);
  tick(15000);
  assert.equal(recorder.history().length, 1);
}

// --- Crowded scene: active attacks must win the row budget and expired/foreign events are excluded. ---
{
  const { registered, windowObject, setClock } = buildFixture();
  const recorder = windowObject.GameplayHitchRecorder, deps = windowObject.Combat.deps;
  deps.hostileObjects = new Set(Array.from({length:60},(_,i)=>({id:'idle'+i,x:0,y:0,health:10})));
  const attacker = {id:'active',x:1000,y:0,health:10,_animalAttack:{id:'Dive'}};
  deps.hostileObjects.add(attacker);
  deps.hostileObjects.add({id:'foreign',areaId:'other',health:10,_animalAttack:{id:'Foreign'}});
  recorder.setEnabled(true);
  const tick = t => { setClock(t); registered.get('performance-debug-lag-watch').fn({timestamp:t-25,deltaMs:100}); };
  for (let t=1000;t<=13000;t+=100) tick(t);
  setClock(13020); recorder.noteAttack(null,attacker,'animal-finish','Dive'); delete attacker._animalAttack;
  setClock(13030); recorder.noteAttack(null,{id:'foreign',areaId:'other'},'strike','Foreign');
  attacker._animalAttack = {id:'Dive'};
  deps.player.x=100;
  tick(13250);
  const h = recorder.history()[0];
  assert.equal(h.enemies.length,48);
  assert.equal(h.enemies[0].id,'active');
  assert.equal(h.enemiesInArea,61);
  assert.equal(h.enemyCounts.active,1);
  assert.equal(h.recentAttacks.length,1);
  assert.equal(h.recentAttacks[0].attack,'Dive');
  assert.equal(h.observedPlayerDisplacementPxPerSecond,400);
  assert.equal(h.rafFrameMs,100);
  h.enemies[0].id='mutated';
  assert.equal(recorder.history()[0].enemies[0].id,'active','export is detached');
}

// --- Sustained slowdown, recovery, long visible freeze, and baseline reset. ---
{
  const { registered, windowObject, setClock, setArea, setMenu, documentObject, listeners } = buildFixture();
  const recorder = windowObject.GameplayHitchRecorder;
  recorder.setEnabled(true);
  const tick = t => { setClock(t); registered.get('performance-debug-lag-watch').fn({timestamp:t}); };
  for(let t=1000;t<=13000;t+=100) tick(t);
  tick(13250);
  for(let t=13500;t<=23250;t+=250) tick(t);
  assert.equal(recorder.history().length,1,'persistent lower FPS does not spam captures');
  for(let t=23350;t<=35350;t+=100) tick(t);
  tick(41350);
  assert.equal(recorder.history().length,2,'very long visible freeze is retained');
  setMenu(true); tick(42000); setMenu(false); tick(43000); tick(45000);
  assert.equal(recorder.history().length,2,'menu pause invalidates the baseline');
  for(let t=45100;t<=56100;t+=100) tick(t);
  setArea('other'); tick(56350);
  assert.equal(recorder.history().length,2,'scene transition cannot trigger a hitch from old baseline');
  for(let t=56450;t<=68450;t+=100) tick(t);
  windowObject.ProbePerformanceCapture={active:true}; tick(69000);
  windowObject.ProbePerformanceCapture.active=false; tick(70000); tick(71000);
  assert.equal(recorder.history().length,2,'active performance probe resets baseline');
  documentObject.hidden=true; listeners.get('visibilitychange')(); tick(72000);
  documentObject.hidden=false; listeners.get('visibilitychange')(); tick(80000);
  assert.equal(recorder.history().length,2,'background interval is excluded');
}

// --- Warmup first-frame outlier must not poison the steady baseline. ---
{
  const { registered, windowObject, setClock } = buildFixture();
  const recorder=windowObject.GameplayHitchRecorder;
  recorder.setEnabled(true);
  const tick=t=>{setClock(t);registered.get('performance-debug-lag-watch').fn({timestamp:t});};
  tick(1000);tick(2000);
  for(let t=2100;t<=15000;t+=100) tick(t);
  tick(15250);
  assert.equal(recorder.history().length,1);
  assert.ok(recorder.history()[0].baselineFps>9,'first slow frame does not anchor baseline');
}

// --- History and event storage remain bounded in repeated episodes. ---
{
  const { registered, windowObject, setClock } = buildFixture();
  const recorder=windowObject.GameplayHitchRecorder, player=windowObject.Combat.deps.player;
  recorder.setEnabled(true);
  const tick=t=>{setClock(t);registered.get('performance-debug-lag-watch').fn({timestamp:t});};
  let t=1000;
  for(let i=0;i<130;i++) {tick(t);t+=100;}
  for(let episode=0;episode<12;episode++){
    for(let i=0;i<70;i++) {tick(t);t+=100;}
    for(let i=0;i<100;i++) recorder.noteAttack(null,player,'animal-start','attack'+i);
    t+=200;tick(t);t+=100;
  }
  const history=recorder.history();
  assert.equal(history.length,10);
  assert.equal(history.at(-1).recentAttacks.length,64);
  assert.equal(history.at(-1).recentAttacks.at(-1).attack,'attack99');
}

// --- frameLoop: setFpsEnabled(true) registers and enables it ---------------
{
  const { registered, api } = buildFixture();
  assert(!registered.has('performance-debug-frame-loop'), 'frameLoop must not register before fps/profiler is ever enabled');
  api.setFpsEnabled(true);
  const entry = registered.get('performance-debug-frame-loop');
  assert(entry, 'enabling the FPS counter registers frameLoop with the scheduler');
  assert.equal(entry.enabled, true);
  assert.doesNotThrow(() => entry.fn({ timestamp: 1500 }), 'frameLoop must tolerate a normal frame context without throwing');
}

// --- frameLoop: disabling both toggles it off rather than unregistering ----
{
  const { registered, schedulerDebug, api } = buildFixture();
  api.setFpsEnabled(true);
  const entry = registered.get('performance-debug-frame-loop');
  assert.equal(entry.enabled, true);
  api.setFpsEnabled(false);
  assert.equal(entry.enabled, false, 'disabling the FPS counter (with the profiler also off) must disable the scheduler subscription');
  api.setEnabled(true); // PerfProfiler.setEnabled maps to the internal setProfilerEnabled.
  assert.equal(entry.enabled, true, 'enabling the profiler alone must re-enable the same subscription');
  assert.equal(schedulerDebug.profilingEnabled, true, 'enabling the Performance Profiler enables RuntimeFrameScheduler per-subscriber timing');
  api.setEnabled(false);
  assert.equal(schedulerDebug.profilingEnabled, false, 'disabling the Performance Profiler disables RuntimeFrameScheduler timing overhead');
}

// --- scheduler snapshot separates outside-gameLoop from pre-render ----------
{
  const { schedulerDebug, api } = buildFixture();
  schedulerDebug.profilingEnabled = true;
  schedulerDebug.entries = [
    { id: 'controller', owner: 'ControllerInput', phase: 'input', enabled: true, averageDurationMs: 0.2, lastDurationMs: 0.3, callCount: 10 },
    { id: 'quick', owner: 'Quick', phase: 'pre-game', enabled: true, averageDurationMs: 0.4, lastDurationMs: 0.5, callCount: 10 },
    { id: 'sleep', owner: 'Sleep', phase: 'pre-render', enabled: true, averageDurationMs: 1.5, lastDurationMs: 1.2, callCount: 10 },
    { id: 'stable', owner: 'Stable', phase: 'post-game', enabled: true, averageDurationMs: 2.0, lastDurationMs: 2.2, callCount: 10 },
    { id: 'disabled', owner: 'Disabled', phase: 'post-game', enabled: false, averageDurationMs: 99, lastDurationMs: 99, callCount: 1 },
  ];
  const snap = api.snapshot().scheduler;
  assert(snap, 'PerfProfiler snapshot exposes scheduler timing data');
  assert.ok(Math.abs(snap.phases.input - 0.2) < 1e-9);
  assert.ok(Math.abs(snap.phases['pre-game'] - 0.4) < 1e-9);
  assert.ok(Math.abs(snap.phases['pre-render'] - 1.5) < 1e-9);
  assert.ok(Math.abs(snap.phases['post-game'] - 2.0) < 1e-9);
  assert.ok(Math.abs(snap.outsideGameLoopMs - 2.6) < 1e-9, 'outside-gameLoop total excludes pre-render because checkpoint work is already inside gameLoop');
  assert.equal(snap.subscribers[0].id, 'stable', 'subscriber list is sorted heaviest-first');
  assert.equal(snap.measuredSubscribers, 4, 'disabled subscribers are excluded from measured scheduler totals');
}


// Browser attribution uses actual interval overlap, including deferred observer records.
{
  const {registered,windowObject,setClock,setMenu,cacheCalls}=buildFixture();
  const observers=new Map();
  windowObject.PerformanceObserver=class {
    static supportedEntryTypes=['longtask','long-animation-frame'];
    constructor(callback){this.callback=callback;this.pending=[];}
    observe({type,buffered}){assert.equal(buffered,false);observers.set(type,this);}
    takeRecords(){return this.pending.splice(0);}
    disconnect(){this.disconnected=true;}
    deliver(entries){this.callback({getEntries:()=>entries});}
  };
  const recorder=windowObject.GameplayHitchRecorder;
  assert.equal(observers.size,0);
  recorder.setEnabled(true);
  const pre=registered.get('performance-debug-lag-watch'),post=registered.get('performance-debug-lag-watch-post');
  assert.equal(post.options.phase,'post-game');
  const tick=t=>{setClock(t);pre.fn({timestamp:t});setClock(t+12);post.fn();};
  for(let t=1000;t<=12900;t+=100)tick(t);
  const task=observers.get('longtask'),loaf=observers.get('long-animation-frame');
  let scriptReads=0;
  // A completed entry genuinely overlaps the unfinished interval, but normal
  // 100 ms frame spacing must not cause its script list to be read.
  setClock(12995);
  loaf.deliver([{startTime:12910,duration:80,get scripts(){scriptReads++;return [];}}]);
  assert.equal(scriptReads,0);
  tick(13000);
  assert.equal(recorder.history().length,0);
  assert.equal(scriptReads,0);

  setClock(13240);
  task.deliver([{startTime:12900,duration:100},{startTime:13020,duration:80}]);
  task.pending.push({startTime:13120,duration:60});
  // A matching entry must be decoded once, only once the hitch is captured.
  loaf.deliver([{startTime:13100,duration:60,get scripts(){scriptReads++;return [];}}]);
  assert.equal(scriptReads,0);
  windowObject.RangedWeapons={hitchContext:area=>{assert.equal(area,'test');return {trackedProjectiles:5,embeddedProjectiles:2,trailMeshes:1};}};
  windowObject.__rangedDebug={snapshot:()=>{throw Error('must not normalize ammo from hitch capture');}};
  windowObject.HobunjiAutosaveScheduler={getStatus:()=>({requests:4,forced:1})};
  windowObject.WildernessChunks={hitchContext:area=>{assert.equal(area,'test');return {mapId:'test',loaded:9,queued:2,builds:5,lastBuildMs:7,pendingRetirements:2,maxStageMs:12,lastStage:{checkpoint:'floor tiles',ms:12,startMs:13001,endMs:13013}};},snapshot:()=>{throw Error('do not census all zones');}};
  windowObject.WildernessDistanceCull={snapshot:()=>({rootReuses:6,geometryBoxReuses:7})};
  windowObject.EnvironmentSurfaceMicroPlateau={hitchContext:()=>({area:'test',mode:'slush',depth:.12,depthUpdates:4,
    depthArea:'test',depthStartMs:13015,depthEndMs:13045,depthVertices:12000,depthFootprintCells:2400,
    buildArea:'test',buildStartMs:12950,buildEndMs:13010,grassArea:'other',grassStartMs:13100,grassEndMs:13120}),
    debugSnapshot:()=>{throw Error('do not invoke expensive surface debug');}};
  windowObject.PixelWorkYield={hitchContext:()=>({workerState:'ready',weaving:{compose:{workerJobs:3,fallbackJobs:0}}})};
  windowObject.RainPlanes={hitchContext:()=>({area:'test',raining:true,content:'sleet'}),
    getDebugState:()=>{throw Error('do not traverse scene for weather capture');}};
  tick(13250);
  let h=recorder.history()[0];
  assert.equal(h.intervalStartMs,13000);assert.equal(h.intervalEndMs,13250);
  assert.equal(h.previousPreToPostMs,12);
  assert.equal(h.browser.longtask.count,2);
  assert.equal(scriptReads,1);
  assert.equal(h.browser.longtask.entries[0].overlapMs,80);
  assert.equal(h.activity.ranged.trackedProjectiles,5);
  assert.equal(h.activity.autosave.forced,1);
  assert.equal(h.activity.chunks.loaded,9);
  assert.equal(h.activity.chunks.pendingRetirements,2);
  assert.equal(h.activity.chunks.lastStage.checkpoint,'floor tiles');
  assert.equal(h.activity.distanceCull.rootReuses,6);
  assert.equal(h.activity.seasonalSurface.depthOverlapMs,30);
  assert.equal(h.activity.seasonalSurface.buildOverlapMs,10);
  assert.equal(h.activity.seasonalSurface.grassOverlapMs,0);
  assert.equal(h.activity.seasonalSurface.depthFootprintCells,2400);
  assert.equal(h.activity.precipitation.content,'sleet');
  assert.equal(h.activity.pixelWork.weaving.compose.workerJobs,3);
  setClock(13300);
  loaf.pending.push({startTime:13200,duration:80,renderStart:13230,blockingDuration:30,
    scripts:Array.from({length:9},(_,i)=>({sourceURL:'https://example.test/docs/js/attack.js?secret=1#fragment',sourceFunctionName:'attack'+i,duration:i+1}))});
  h=recorder.history()[0];
  const detail=h.browser['long-animation-frame'].entries.find(e=>e.startMs===13200);
  assert.equal(detail.overlapMs,50);assert.equal(detail.preRenderMs,30);
  assert.equal(detail.scripts.length,5);assert.equal(detail.scripts[0].functionName,'attack8');
  assert.equal(detail.scripts[0].source,'js/attack.js');
  assert.equal(recorder.history()[0].browser['long-animation-frame'].count,2);
  task.deliver(Array.from({length:20},(_,i)=>({startTime:13001+i,duration:60})));
  h=recorder.history()[0];
  assert.equal(h.browser.longtask.count,22);assert.equal(h.browser.longtask.entries.length,8);
  setMenu(true);tick(13400);assert(task.disconnected&&loaf.disconnected);
  setMenu(false);tick(14000);
  const newTask=observers.get('longtask');assert(newTask!==task);
  task.deliver([{startTime:13010,duration:60}]);
  assert.equal(recorder.history()[0].browser.longtask.count,22);
  windowObject.ProbePerformanceCapture={active:true};tick(14100);assert(newTask.disconnected);
  recorder.setEnabled(false);assert.equal(pre.enabled,false);assert.equal(post.enabled,false);
  assert.equal(cacheCalls(),0);
}

// Partial API support and a full recent buffer cannot prevent hitch capture.
{
  const {registered,windowObject,setClock}=buildFixture();
  let observer;
  windowObject.PerformanceObserver=class {
    static supportedEntryTypes=['longtask'];
    constructor(callback){this.callback=callback;observer=this;}
    observe(){} takeRecords(){return [];} disconnect(){}
  };
  const recorder=windowObject.GameplayHitchRecorder;recorder.setEnabled(true);
  const tick=t=>{setClock(t);registered.get('performance-debug-lag-watch').fn({timestamp:t});};
  for(let t=1000;t<=13000;t+=100)tick(t);
  setClock(13240);
  observer.callback({getEntries:()=>Array.from({length:90},(_,i)=>({startTime:13001+i,duration:60}))});
  tick(13250);
  const h=recorder.history()[0];
  assert.equal(h.browser.longtask.supported,true);
  assert.equal(h.browser['long-animation-frame'].supported,false);
  assert.equal(h.browser.longtask.count,64);
  assert.equal(h.browser.longtask.entries.length,8);
  assert.equal(h.browser.recentBufferMayHaveEvictedMatches,true);
}


// Projectile capture must be bounded, local and not mutate the owning array.
{
  const ranged=fs.readFileSync('docs/js/combat/ranged-weapons.js','utf8');
  const start=ranged.indexOf('    hitchContext(area) {'),end=ranged.indexOf('    debugProjectileColliders:',start);
  assert(start>=0&&end>start);
  const projectiles=Array.from({length:150},(_,i)=>Object.freeze({itemKey:'spear',team:'enemy',areaId:i===0?'other':'test',embedded:i===1,dead:i===2,x:i,y:0,vx:1,vy:0,trailMeshes:[]}));
  Object.freeze(projectiles);
  const api=new Function('projectiles','return ({'+ranged.slice(start,end)+'})')(projectiles);
  const h=api.hitchContext('test');
  assert.equal(h.trackedProjectiles,150);assert.equal(h.inspected,128);
  assert.equal(h.truncated,true);assert.equal(h.inArea,126);
  assert.equal(h.embeddedProjectiles,1);assert.equal(h.flyingProjectiles,125);
  assert.equal(h.rows.length,24);assert.equal(h.rows[0].x,3);
}

console.log('performance debug scheduler migration passed');


// Actual frame timing lease, previous-frame identity and diagnostic priority.
{
  const {windowObject:w,registered,api,setClock,getTimingObserver}=buildFixture();
  const rec=w.GameplayHitchRecorder;
  w.BanditCamps={campInstances:new Map([['test',[{instance:{id:'far'},homeX:10000,homeY:10000,props:[],gangIds:new Set()}, {instance:{id:'near'},homeX:0,homeY:0,props:[{}],gangIds:new Set(['a']),reinforcementPending:true}]]])};
  assert.equal(api.begin('normal'),null);
  assert.equal(rec.isCapturingFrame(),false);
  assert.equal(getTimingObserver(),null);
  rec.setEnabled(true);
  const pre=registered.get('performance-debug-lag-watch').fn;
  let id=0;
  const frame=(t,cost)=>{
    setClock(t);
    const o=getTimingObserver(), n=++id;
    o?.beginFrame(t,n);
    pre({timestamp:t,frameId:n,deltaMs:100});
    const token=api.begin('movement+input');
    w.Combat.deps.player.x+=1;
    w.GameplayHitchRecorder.noteRender({position:{x:w.Combat.deps.player.x,y:2,z:3}},'test',{draws:5,triangles:20,renderCalls:2},true,{rows:[{pass:'pngDepth',draws:2,matrixMs:1}],omitted:0},{geometries:9,textures:8});
    setClock(t+cost);
    api.end(token);
    o?.subscriber('vegetation-fixture','pre-render',4);
    o?.driver(cost+5,true);
    o?.endFrame();
  };
  for(let t=1000;t<13000;t+=100)frame(t,5);
  setClock(12999);rec.noteActivity('earlier','test');
  frame(13000,71);
  assert.equal(api.isEnabled(),false,'hitch timing does not enable heavyweight overlay');
  setClock(13075);rec.noteActivity('mulch','test',1,2,3);
  setClock(13080);const save=rec.beginActivity('save test');
  setClock(13095);rec.endActivity(save);
  frame(13250,9);
  const report=rec.history()[0];
  assert.equal(report.intervalBreakdown.previousSchedulerTailMs,71);
  assert.equal(report.intervalBreakdown.betweenSchedulersMs,179);
  assert.equal(report.intervalBreakdown.currentSchedulerHeadMs,0);
  assert.equal(report.intervalBreakdown.previousRecorderEndSampleMs,0);
  assert.equal(report.timeline.activityInInterval.length,2);
  assert.equal(report.timeline.activityInInterval[0].label,'mulch');
  assert.equal(report.timeline.activityInInterval[1].durationMs,15);
  assert(report.timeline.activities.some(e=>e.label==='earlier'));
  assert.equal(report.activity.banditCamps.nearest[0].id,'near');
  assert.equal(report.activity.banditCamps.nearest[0].gangCount,1);
  assert.equal(report.activity.banditCamps.nearest[0].reinforcementPending,true);
  const snap=report.previousSchedulerFrame;
  assert.equal(snap.frameId,id-1);
  assert.equal(snap.driverMs,76);
  assert.equal(snap.subsystems.find(x=>x.name==='movement+input').ms,71);
  assert.equal(snap.subscribers.find(x=>x.name==='pre-render/vegetation-fixture').ms,4);
  const timeline=rec.history()[0].timeline;
  assert.equal(timeline.preFrames.length,16);
  assert.equal(timeline.preFrames.at(-1).frameId,id-1);
  assert.equal(snap.after.x-snap.before.x,1);
  assert.equal(snap.camera.x,snap.after.x);
  assert.equal(snap.draws.calls,5);
  assert.equal(snap.draws.textures,8);
  assert.equal(snap.nativeRender.rows[0].pass,'pngDepth');
  assert.equal(snap.nativeRender.rows[0].draws,2);
  rec.noteActivity('mulch','test',2,3,4);
  for(let t=13350;t<=13850;t+=100)frame(t,5);
  const recovery=rec.history()[0].timeline;
  assert.equal(recovery.recoveryFrames.length,6);
  assert.equal(recovery.recoveryEnded,'complete');
  assert.equal(recovery.recoveryActivities[0].label,'mulch');
  assert.equal(recovery.recoveryActivities[0].count,2);
  const stale=getTimingObserver();
  rec.yieldTimingObserver();
  assert.equal(getTimingObserver(),null);
  stale.beginFrame(13300,id+1);stale.endFrame();
  assert.equal(api.begin('outside'),null);
  const release=w.RuntimeFrameScheduler.registerTimingObserver({});
  assert(release);
  w.ProbePerformanceCapture={active:true};
  setClock(13400);pre({timestamp:13400,frameId:++id});
  assert(getTimingObserver(),'hitch recorder must not steal benchmark lease');
  release();w.ProbePerformanceCapture.active=false;
  setClock(13500);pre({timestamp:13500,frameId:++id});
  assert(getTimingObserver(),'hitch recorder reacquires after probe ends');
  rec.setEnabled(false);
  assert.equal(getTimingObserver(),null);
  assert.equal(api.begin('off'),null);
}

/* Every accepted player lunge records the exact input edge, even at steady FPS,
 * before baseline warmup, and without the relative-hitch cooldown. */
{
  const {registered,windowObject,setClock,getTimingObserver}=buildFixture();
  const recorder=windowObject.GameplayHitchRecorder,player=windowObject.Combat.deps.player;
  recorder.setMode('lunge');
  const pre=registered.get('performance-debug-lag-watch');
  let frameId=0;
  function frame(t,move){
    setClock(t);const observer=getTimingObserver(),id=++frameId;
    observer?.beginFrame(t,id);
    pre.fn({timestamp:t,deltaMs:20,frameId:id});
    if(move)move();
    setClock(t+5);observer?.driver(4,true);observer?.endFrame();
  }
  frame(1000);frame(1020);frame(1040);
  setClock(1051);
  const token=recorder.beginActivity('input: keyboard:KeyQ press -> action1',1049);
  player.lunging=true;player.lungeOriginMs=1052;player.lungeDistancePx=64;player._lungeSerial=1;
  setClock(1053);recorder.notePlayerLunge(player);
  setClock(1054);recorder.endActivity(token);
  frame(1060,()=>{player.x=32;});
  frame(1080,()=>{player.x=64;player.lunging=false;});
  let first=recorder.history()[0];
  assert.equal(first.kind,'player-lunge');
  assert.equal(first.lunge.input.atMs,1049);
  assert.equal(first.lunge.input.dispatchAtMs,1051);
  assert.equal(first.lunge.inputToCommitMs,3);
  assert.equal(first.lunge.input.before.x,0);
  assert.equal(first.lunge.serial,1);
  assert.equal(first.lunge.inputMatch,'same physical callback');
  assert.ok(first.timeline.inputPreFrames.length>0);
  assert.ok(first.timeline.recoveryFrames.some(f=>f.after?.x===64));
  // A second lunge inside five seconds must not supersede the first report.
  setClock(1091);
  const second=recorder.beginActivity('input: controller:X press -> action2');
  player.lunging=true;player.lungeOriginMs=1092;player._lungeSerial=2;
  setClock(1093);recorder.notePlayerLunge(player);recorder.endActivity(second);
  frame(1100,()=>{player.x=128;player.lunging=false;});
  for(let t=1120;t<=1260;t+=20)frame(t);
  const history=recorder.history();
  assert.equal(history.length,2);
  assert.ok(history.every(r=>r.timeline.recoveryEnded==='complete'));
  assert.equal(history[1].lunge.input.source,'controller:X');
  assert.ok(history[1].timeline.recoveryFrames.some(f=>f.after?.x===128));
  recorder.setMode('off');assert.equal(recorder.isEnabled(),false);
  console.log('PASS input-anchored lunge recorder, overlapping recovery and no cooldown');
}


// SW-02: browser evidence from before input and after the trigger is clipped
// to each adjacent completed scheduler gap, including late observer delivery.
{
  const {registered,windowObject,setClock,getTimingObserver}=buildFixture();
  const observers=new Map();
  windowObject.PerformanceObserver=class {
    static supportedEntryTypes=['longtask','long-animation-frame'];
    constructor(callback){this.callback=callback;this.pending=[];}
    observe({type}){observers.set(type,this);}
    takeRecords(){return this.pending.splice(0);}
    disconnect(){}
    deliver(entries){this.callback({getEntries:()=>entries});}
  };
  const recorder=windowObject.GameplayHitchRecorder,player=windowObject.Combat.deps.player;
  recorder.setMode('lunge');
  const pre=registered.get('performance-debug-lag-watch');
  let id=0;
  const frame=(t,move)=>{
    setClock(t);const observer=getTimingObserver(),frameId=++id;
    observer?.beginFrame(t,frameId);
    pre.fn({timestamp:t,deltaMs:100,frameId});
    if(move)move();
    setClock(t+20);observer?.driver(20,true);observer?.endFrame();
  };
  frame(1000);frame(1100);frame(1200);
  const task=observers.get('longtask'),loaf=observers.get('long-animation-frame');
  let reads=0;
  setClock(1290);
  task.deliver([{startTime:1225,duration:60}]);
  loaf.deliver([{startTime:1210,duration:80,renderStart:1230,styleAndLayoutStart:1270,
    get scripts(){reads++;return [{sourceURL:'https://example.test/docs/js/a.js?' + 'v=1',sourceFunctionName:'tick',startTime:1215,duration:35},
      {sourceURL:'https://example.test/docs/js/a.js?' + 'v=1',sourceFunctionName:'tick',startTime:1240,duration:20}];}}]);
  assert.equal(reads,0,'steady frames do not decode browser scripts');
  frame(1300);frame(1400);
  setClock(1450);const input=recorder.beginActivity('input: keyboard:KeyQ press -> action1');
  player.lunging=true;player.lungeOriginMs=1450;recorder.notePlayerLunge(player);recorder.endActivity(input);
  frame(1500,()=>{player.lunging=false;});
  windowObject.HobunjiAutosaveScheduler={getStatus(){setClock(1625);return null;}}; // Model recorder-only sampling after schedulerEndMs.
  frame(1600);
  delete windowObject.HobunjiAutosaveScheduler;
  setClock(1690);
  const event=recorder.beginActivity('producer fixture');setClock(1695);recorder.endActivity(event);
  recorder.noteMeasuredSpan('pixel: animal recolor readback',1695,1699);
  frame(1700);
  for(let t=1800;t<=2100;t+=100)frame(t);
  setClock(2200);
  // Delivered after recovery completed; timestamp is in the 1600 -> 1700 gap.
  task.pending.push({startTime:1630,duration:60});
  let report=recorder.history()[0],gaps=report.timeline.frameGaps.gaps;
  assert.equal(reads,1,'pre-input browser entry decoded only once');
  const early=gaps.find(g=>g.startMs===1220);
  assert(early,'pre-input gap survives interval advance');
  assert.equal(early.gapMs,80);
  assert.equal(early.longTaskOverlapMs,60);
  assert.equal(early.longAnimationFrameOverlapMs,70);
  assert.equal(early.scriptOverlapMs,40,'overlapping script spans are unioned');
  assert.equal(early.renderPhaseOverlapMs,60);
  assert.equal(early.styleToEndOverlapMs,20);
  assert.equal(early.browserEnvelopeMs,70,'overlapping API envelopes are not added');
  assert.equal(early.taskScriptOrProducerOverlapMs,65);
  assert.equal(early.notCoveredByTaskScriptOrProducerMs,15,'LoAF envelope cannot masquerade as measured work');
  assert.equal(early.nextRafCallbackDelayMs,0);
  assert.equal(early.rafTimestampDeltaMs,100);
  assert.equal(early.uncoveredByReportedIntervalsMs,10);
  assert.equal(early.scriptSources[0].source,'js/a.js / tick');
  assert.equal(early.scriptSources[0].overlapMs,40);
  const late=gaps.find(g=>g.startMs===1620);
  assert(late,'recovery gap included');
  assert.equal(late.longTaskOverlapMs,60);
  assert.equal(late.producerActivityOverlapMs,9);
  assert(late.producerSources.some(s=>s.source==='pixel: animal recolor readback'&&s.overlapMs===4));
  assert.equal(late.recorderTailMs,5,'full previous recorder tail is carried into the next frame');
  assert.equal(late.uncoveredByReportedIntervalsMs,6);
  assert.equal(late.notCoveredByTaskScriptOrProducerMs,6);
  assert(report.timeline.frameGaps.evidence.some(e=>e.gapScripts?.length===2));
  assert.equal(new Set(gaps.map(g=>g.nextFrameId)).size,gaps.length,'overlapping frame snapshots are deduplicated');
  assert.equal(report.timeline.frameGaps.evidenceMayBeTruncated,false);
  assert.equal(report.timeline.recoveryEnded,'complete');
  assert.equal(recorder.history()[0].timeline.frameGaps.gaps.find(g=>g.startMs===1220).scriptOverlapMs,40);
  assert.equal(reads,1,'repeated export does not re-decode entries');
  // Compact summary: small enough to paste, and it reads the same exported shape.
  const full=recorder.history(),summary=recorder.summary();
  assert.equal(typeof summary,'string');
  assert.ok(summary.length<JSON.stringify(full).length,'summary is smaller than the export');
  assert.match(summary,/1 reports \(1 lunges/);
  assert.match(summary,/of measured wall time is BETWEEN frames/);
  assert.match(summary,/Most frame time is spent OUTSIDE game scripts/,'80 ms gaps vs 20 ms frames reads as between-frame time');
  assert.match(summary,/producer: pixel: animal recolor readback/);
  assert.match(summary,/lunge 1: input→commit/);
  assert.equal(recorder.summary(JSON.parse(JSON.stringify(full))),summary,'a saved export summarizes identically');
  assert.match(recorder.summary([]),/No hitch or lunge reports/);
  recorder.setMode('off');
  console.log('PASS SW-02 per-gap browser coverage, late recovery evidence, lazy decode and union math');
}
