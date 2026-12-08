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
  let clock = 1000;
  let cacheCalls = 0;
  let area = 'test';
  let menuOpen = false;
  let timingObserver = null; // Simulate the scheduler's exclusive passive slot.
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
      setProfilingEnabled(enabled) { schedulerDebug.profilingEnabled = !!enabled; },
      registerTimingObserver(observer, options) { assert.equal(options.fallback,true); assert.equal(timingObserver,null); timingObserver=observer; return ()=>{ if(timingObserver===observer)timingObserver=null; }; },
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
  return { windowObject, registered, schedulerDebug, api: windowObject.PerfProfiler, setClock: t => { clock = t; }, cacheCalls: () => cacheCalls, setArea: a => { area = a; }, setMenu: open => { menuOpen = open; }, documentObject, listeners, timingObserver:()=>timingObserver };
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
  windowObject.WildernessChunks={snapshot:()=>({zones:[{mapId:'test',loaded:9,queued:2,builds:5,lastBuildMs:7}]})};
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
  setClock(13300);
  loaf.pending.push({startTime:13200,duration:80,renderStart:13230,blockingDuration:30,
    scripts:Array.from({length:9},(_,i)=>({sourceURL:'https://example.test/docs/js/attack.js?secret=1#fragment',sourceFunctionName:'attack'+i,duration:i+1}))});
  h=recorder.history()[0];
  const detail=h.browser['long-animation-frame'].entries.find(e=>e.startMs===13200);
  assert.equal(detail.overlapMs,50);assert.equal(detail.preRenderMs,30);
  assert.equal(detail.scripts.length,5);assert.equal(detail.scripts[0].functionName,'attack8');
  assert.equal(detail.scripts[0].source,'js/attack.js');
  assert.equal(detail.scripts[0].overlapMs,null,'missing browser script timestamp must not fabricate overlap');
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

// --- Match the actual previous frame, not the input/driver after the hitch. ---
{
  const {registered,windowObject,api,setClock,setMenu,timingObserver}=buildFixture();
  const recorder=windowObject.GameplayHitchRecorder;
  assert.equal(timingObserver(),null);
  assert.equal(api.begin('disabled'),null);
  recorder.setEnabled(true);
  const observer=timingObserver();
  assert(observer);
  const pre=registered.get('performance-debug-lag-watch'),post=registered.get('performance-debug-lag-watch-post');
  let loafObserver;
  // This observer was not installed until the first eligible pre-game callback.
  windowObject.PerformanceObserver=class {
    static supportedEntryTypes=['long-animation-frame'];
    constructor(callback){this.callback=callback;loafObserver=this;}
    observe(){} takeRecords(){return [];} disconnect(){}
  };
  let id=0, staleToken=null;
  const tick=(t,slow=false)=>{
    setClock(t-2);
    const accepted=observer.beginFrame(t-8,++id)!==false;
    if(accepted) observer.subscriber('controller','input',2);
    setClock(t);pre.fn({timestamp:t-8,frameId:id});
    if(!accepted)return;
    const total=api.begin('gameLoop total');
    const hostile=api.begin('hostiles');
    setClock(t+(slow?70:4));api.end(hostile);
    const render=api.begin('render passes');
    const replay=api.begin('held-overlay: total replay');
    setClock(t+(slow?150:8));api.end(replay);api.end(render);
    if(slow){
      for(let i=0;i<250;i++)api.record('extra-'+i,0.01);
      staleToken=api.begin('stale asynchronous scope');
    }
    api.end(total);
    observer.driver(slow?150:8,true,t,t+(slow?150:8));
    observer.subscriber('neck','pre-render',slow?9:1);
    setClock(t+(slow?151:9));post.fn();
    observer.endFrame();
  };
  const corpse={id:'corpse-positive-health',health:38,state:'chase',x:0,y:0,_animalAttack:{id:'stale'}};
  const dying={id:'dying-positive-health',health:38,_deathTransitionStarted:true,x:0,y:0};
  windowObject.Combat.deps.hostileObjects.add(corpse);
  windowObject.Combat.deps.hostileObjects.add(dying);
  windowObject.CreatureDeath={getCorpseObjects:()=>new Set([corpse])};
  for(let t=1000;t<13000;t+=100)tick(t);
  tick(13000,true);
  setClock(13240);
  loafObserver.callback({getEntries:()=>[{startTime:12990,duration:245,scripts:[
    {sourceURL:'https://example.test/docs/js/runtime-frame-scheduler.js',duration:200,startTime:12998},
    {sourceURL:'https://example.test/docs/js/deferred.js',duration:30,startTime:13200},
    {sourceURL:'https://example.test/docs/js/before.js',duration:8,startTime:12990},
  ]}]});
  tick(13250);
  const h=recorder.history()[0], timing=h.previousFrameTiming;
  const scripts=h.browser['long-animation-frame'].entries[0].scripts;
  assert.equal(scripts[0].overlapMs,198);
  assert.equal(scripts[0].previousSchedulerOverlapMs,151);
  assert.equal(scripts[1].overlapMs,30);
  assert.equal(scripts[1].previousSchedulerOverlapMs,0);
  assert.equal(scripts[2].overlapMs,0);

  assert(timing);
  assert.equal(timing.preGameSampleMs,13000);
  assert.equal(timing.schedulerStartMs,12998);
  assert.equal(timing.schedulerEndMs,13151);
  assert.equal(timing.driverMs,150);
  assert.equal(timing.driverStartMs,13000);
  assert.equal(timing.driverEndMs,13150);
  assert.equal(timing.schedulerOverlapMs,151);
  assert.equal(timing.driverOverlapMs,150);
  assert.equal(timing.intervalOutsidePreviousSchedulerMs,99);
  assert.equal(timing.omittedSubscriberLabels,0);
  assert.equal(timing.omittedSubsystemLabels,144);
  assert.equal(timing.driverCompleted,true);
  assert.equal(timing.subsystems.find(x=>x.name==='hostiles').ms,70);
  assert.equal(timing.subsystems.find(x=>x.name==='held-overlay: total replay').ms,80);
  assert.equal(timing.subscribers.find(x=>x.name==='neck').phase,'pre-render');
  assert.equal(timing.subscribers.find(x=>x.name==='neck').ms,9);
  assert.equal(timing.subsystems.length,48);
  assert(timing.overflowScopeCalls>0);
  assert.equal(h.enemiesInArea,1);
  assert.equal(h.enemyCounts.deadExcluded,2);
  assert.equal(h.enemies[0].id,'wolf');
  assert.equal(api.isEnabled(),false,'no overlay or global profiler');
  // Two frames later reuse of the same buffer must not admit an old token.
  setClock(13348);observer.beginFrame(13340,++id);setClock(13350);pre.fn({timestamp:13340,frameId:id});
  api.end(staleToken);
  observer.driver(1,true);observer.endFrame();
  assert.equal(recorder.history()[0].previousFrameTiming.subsystems.find(x=>x.name==='hostiles').ms,70,'export is detached from rolling buffers');
  setClock(13998);assert.notEqual(observer.beginFrame(13998,++id),false);
  setMenu(true);setClock(14000);pre.fn({timestamp:14000});
  assert.equal(api.begin('menu opened by input'),null);
  observer.endFrame();
  assert.equal(observer.beginFrame(14000,++id),false);
  pre.fn({timestamp:14000});assert.equal(api.begin('menu'),null);
  setMenu(false);recorder.setEnabled(false);
  assert.equal(timingObserver(),null);
  assert.equal(api.begin('disabled again'),null);
}

console.log('performance debug scheduler migration passed');
