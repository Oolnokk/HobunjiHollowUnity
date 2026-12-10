#!/usr/bin/env node
'use strict';

// Regression guard for loading-screen-runtime.js: newer show() calls must win
// over stale predecessors, explicit hide() must still win, the minimum duration
// stays five seconds, and only world-map transitions (not building entry/exit)
// request a loading screen.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'docs/js/loading-screen-runtime.js'), 'utf8');

function makeEl() {
  const el = {
    style: {
      _props: Object.create(null),
      setProperty(name, value) { this._props[name] = String(value); },
      getPropertyValue(name) { return this._props[name] || ''; },
    },
    dataset: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        const enabled = force === undefined ? !this._set.has(c) : !!force;
        if (enabled) this._set.add(c); else this._set.delete(c);
        return enabled;
      },
      contains(c) { return this._set.has(c); },
    },
    children: [],
    appendChild(child) {
      this.children.push(child);
      if (typeof child.onload === 'function') Promise.resolve().then(() => child.onload());
      return child;
    },
    addEventListener() {},
    querySelector(sel) {
      const id = sel.replace('#', '');
      const find = node => (node.id === id ? node : (node.children || []).reduce((found, c) => found || find(c), null));
      return this.children.reduce((found, c) => found || find(c), null);
    },
    querySelectorAll() { return []; },
    set innerHTML(html) {
      this.children = Array.from(html.matchAll(/id="([^"]+)"/g)).map(m => { const child = makeEl(); child.id = m[1]; return child; });
    },
  };
  return el;
}

let rafQueue = [];
function flushRaf() {
  const batch = rafQueue;
  rafQueue = [];
  for (const cb of batch) cb(0);
}

const documentStub = {
  head: makeEl(),
  body: makeEl(),
  fonts: null,
  querySelector() { return null; },
  createTextNode(text) { const node = makeEl(); node.textContent = text; return node; },
  createElement() { return makeEl(); },
};

const fakeTransitionModule = {
  init(deps) { this.deps = deps; },
}; // Used to verify pre-game init interception wraps captured transition dependencies.

let resolvePendingFetch = null, rejectPendingFetch = null; // Controlled fetch outcomes exercise the shared in-flight request API.
const windowStub = {
  document: documentStub,
  FakeTransitionModule: fakeTransitionModule,
  fetch: input => {
    if (String(input).includes('delayed-model')) return new Promise(resolve => { resolvePendingFetch = resolve; });
    if (String(input).includes('delayed-error')) return new Promise((_, reject) => { rejectPendingFetch = reject; });
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ settings: { columnSpacing: -0.42 }, entries: [{ id: 'a', lore: '', script: '' }] }) });
  },
  requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
  cancelAnimationFrame() {},
  performance: { now: () => 0 },
  innerWidth: 800,
  innerHeight: 600,
};
windowStub.window = windowStub;
windowStub.document.defaultView = windowStub;

const context = vm.createContext(windowStub);
vm.runInContext(source, context, { filename: 'loading-screen-runtime.js' });
const runtime = context.window.LoadingScreenRuntime;
assert(runtime, 'LoadingScreenRuntime must install');

// Drives both microtasks and queued rAF callbacks until the given promise
// settles. Timers are intentionally absent from this VM so hide() uses its
// immediate non-browser fallback rather than making this unit test wait 5 s.
async function settle(promise) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  for (let round = 0; round < 50 && !settled; round++) {
    for (let i = 0; i < 10; i++) await Promise.resolve();
    flushRaf();
  }
  assert.ok(settled, 'promise did not settle within the round budget');
}

(async () => {
  assert.equal(runtime.getDebug().minimumVisibleMs, 5000, 'minimum loading-screen duration is five seconds');
  const shortPlacement = runtime.show({reason:'npc-area-placement'});
  assert.equal(runtime.getDebug().minimumVisibleMs,350,'cached placement uses a short per-generation hold');
  await settle(shortPlacement);
  await runtime.hide('npc-area-ready');
  const fullLoad = runtime.show();
  assert.equal(runtime.getDebug().minimumVisibleMs,5000,'next real map loader restores its full hold');
  await settle(fullLoad);
  await runtime.hide('test-ready');
  assert.equal(runtime.shouldLoadForTransition(() => enterBuilding('shop')), false, 'building entry must not show the loader');
  assert.equal(runtime.shouldLoadForTransition(() => enterInterior('house')), false, 'farm-house interior entry must not show the loader');
  assert.equal(runtime.shouldLoadForTransition(() => enterZone('map_northern_cliffs')), true, 'zone travel should show the loader');
  assert.equal(runtime.shouldLoadForTransition(() => performTravel({ target: 'town' })), true, 'town/farm world travel should show the loader');

  windowStub.GridTileAccessors = { getCurrentArea: () => 'custom_room', isBuildingArea: () => true };
  assert.equal(runtime.shouldLoadForTransition(() => performTravel({ target: 'town' })), false, 'exiting a building must not show the loader even when its id is nonstandard');
  windowStub.GridTileAccessors = { getCurrentArea: () => 'town', isBuildingArea: () => false };

  let callbackRuns = 0;
  const capturedDeps = {
    startSceneTransition(callback) { callbackRuns += 1; return callback?.(); },
  }; // Used to verify modules initialized after the runtime receive the pre-load wrapper, not the stale original reference.
  fakeTransitionModule.init(capturedDeps);
  assert.equal(capturedDeps.startSceneTransition.__hobunjiLoadingScreenWrapped, true, 'captured transition dependency is wrapped before module init stores it');
  const beforeBuilding = runtime.getDebug().generation;
  capturedDeps.startSceneTransition(() => { if (false) enterBuilding('shop'); });
  assert.equal(runtime.getDebug().generation, beforeBuilding, 'captured building transition bypasses the loading screen');
  capturedDeps.startSceneTransition(() => { if (false) enterZone('map_southern_cloud_forest'); });
  assert.ok(runtime.getDebug().generation > beforeBuilding, 'captured world-map transition starts the loader before its callback');
  assert.equal(callbackRuns, 2, 'transition wrapper preserves callback execution for both filtered and loaded transitions');
  let finishOldTransition;
  capturedDeps.startSceneTransition(() => { if (false) enterZone('old'); return new Promise(resolve => { finishOldTransition = resolve; }); });
  const replacement = runtime.show({reason:'mine-floor-load'});
  const replacementGeneration = runtime.getDebug().generation;
  finishOldTransition();
  await settle(replacement);
  assert.equal(runtime.getDebug().generation,replacementGeneration);
  assert.equal(runtime.getDebug().visible,true,'an earlier transition may not dismiss the newer loader');
  await runtime.hide('test-ready');

  const first = runtime.show();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const second = runtime.show();
  await settle(Promise.all([first, second]));
  const rootEl = documentStub.body.children.find(c => c.id === 'hobunjiLoadScreen');
  const scriptWordsEl = rootEl.querySelector('#hlsScriptWords');
  assert(rootEl.classList.contains('visible'), 'a newer show() must remain visible even if an older stale show() resolves after it');
  assert.equal(scriptWordsEl.style.getPropertyValue('--script-column-spacing'), '-0.42em', 'authored negative Tankan column spacing must survive config loading');
  assert.equal(rootEl.style.getPropertyValue('--hls-resource-stamina'), '#d9a441', 'loading screen uses gold Stamina even without shared config');
  assert.equal(rootEl.style.getPropertyValue('--hls-resource-footing'), '#67b7ff', 'loading screen uses blue Footing even without shared config');
  assert.match(source, /\.hlsVerticalWord \+ \.hlsVerticalWord\{margin-left:var\(--script-column-spacing\)\}/, 'runtime stylesheet must apply signed spacing as adjacent-column margin');
  assert.match(source, /window\.ResourceRings\?\.AFFLICTION_COLORS\?\.\[id\]/, 'loading tips must resolve affliction colors from the resource-ring palette');
  assert.match(source, /window\.ResourceRings\?\.neonizeColor/, 'loading tips must apply the same visible-color transform as resource-ring fills');
  assert.match(source, /if \(semantic\?\.color\) span\.style\.color = semantic\.color;/, 'rich tip spans must apply resolved exact affliction colors');
  assert.match(source, /renderRichTip\(els\.loreHeader, state\.activeTipTitle \|\| 'Compendium'\)/, 'loading-tip headers must use the same rich affliction renderer as body copy');
  assert.match(source, /--hls-resource-health,#55d76f/, 'base Health fallback must match the configured resource-ring palette');
  assert.match(source, /--hls-resource-stamina,#d9a441/, 'base Stamina fallback must match the configured resource-ring palette');
  assert.match(source, /--hls-resource-footing,#67b7ff/, 'base Footing fallback must match the configured resource-ring palette');
  assert(runtime.getProgress() > 0 && runtime.getProgress() < 100, 'a visible unfinished session reports live progress instead of the authored preview percent');

  const third = runtime.show();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(runtime.coversWorld(), true, 'the opaque loading screen covers the world while visible');
  assert.equal(runtime.areaPreparationGeneration(),runtime.getDebug().generation,'real opaque map loader enables preparation');
  assert.equal(runtime.areaDestinationReady(runtime.getDebug().generation),false,'overlay alone does not signal destination readiness');
  assert.equal(runtime.markAreaPrepared(runtime.getDebug().generation),false,'cannot publish warmup before destination completion');
  assert.equal(runtime.markAreaPrepared(runtime.getDebug().generation-1),false,'stale generation cannot publish warmup');
  documentStub.documentElement = makeEl();
  documentStub.documentElement.classList.add('hobunji-preworld-sky-active');
  assert.equal(runtime.coversWorld(), false, 'the transparent pre-world-sky variant leaves the world visible');
  assert.equal(runtime.areaPreparationGeneration(),0,'transparent pre-world scene cannot suspend gameplay');
  delete documentStub.documentElement;
  await runtime.hide();
  await settle(third);
  assert.ok(!rootEl.classList.contains('visible'), 'an explicit hide() must still win when it targets the current show()');
  assert.equal(runtime.coversWorld(), false, 'a hidden loading screen must not throttle the world render');
  assert.equal(runtime.getProgress(), 100, 'completion drives the displayed percentage to 100');

  const beforePending = runtime.pendingRequestCount(); // End-of-load baseline isolates tracked gameplay requests.
  let loadEvents = 0; // Each request should notify on start and settle without per-frame updates.
  const unsubscribe = runtime.onPendingRequestsChanged(() => loadEvents++);
  const pendingModel = windowStub.fetch('assets/models/delayed-model.glb');
  assert.equal(runtime.pendingRequestCount(), beforePending + 1, 'a deferred fetch is counted while in flight');
  assert(runtime.pendingRequestNames().some(url => url.includes('delayed-model.glb')), 'pending names describe the actual request');
  resolvePendingFetch({ ok: true });
  await pendingModel;
  assert.equal(runtime.pendingRequestCount(), beforePending, 'a successful fetch releases its request token');
  const failedModel = windowStub.fetch('assets/models/delayed-error.glb');
  assert.equal(runtime.pendingRequestCount(), beforePending + 1, 'failed network requests are also tracked while unresolved');
  rejectPendingFetch(new Error('offline'));
  await assert.rejects(failedModel, /offline/);
  assert.equal(runtime.pendingRequestCount(), beforePending, 'a rejected fetch releases its request token');
  assert.equal(loadEvents, 4, 'start and completion each notify exactly once for success and failure');
  unsubscribe();

  // Real timer path: a requested full-residency job may not have started
  // when the initial settle timer fires.
  let clock=0,nextTimer=0;
  const timers=new Map();
  windowStub.performance.now=()=>clock;
  windowStub.setTimeout=(cb,ms)=>{const id=++nextTimer;timers.set(id,{cb,at:clock+ms});return id;};
  windowStub.clearTimeout=id=>timers.delete(id);
  const advance=async ms=>{
    clock+=ms;
    const due=[...timers].filter(([,timer])=>timer.at<=clock);
    for(const [id,timer] of due)if(timers.delete(id))timer.cb();
    for(let i=0;i<10;i++)await Promise.resolve();
  };
  windowStub.__hobunjiGameStarted=true;
  const audioGates=[]; // Observe the generation-owned audio sleep transitions.
  windowStub.HobunjiAudioMix={setAreaLoading:g=>audioGates.push(g)};
  let surfaceReady=false;
  windowStub.EnvironmentSurfaceMicroPlateau={prepareArrival:()=>surfaceReady};
  let residency=null,cancelled=[];
  windowStub.WildernessChunks={wantsFullArrival:()=>true,arrivalStatus:()=>residency,cancelGeneration:(g,r)=>cancelled.push([g,r])};
  await settle(runtime.show({reason:'npc-area-placement'}));
  const gen=runtime.getDebug().generation;
  const waiting=runtime.hide('npc-area-ready');
  assert.equal(runtime.hide('npc-area-ready'),waiting,'duplicate ready signal shares the settle barrier');
  await advance(21000);
  assert.equal(runtime.isVisible(),true,'full residency not yet started stays covered');
  residency={status:'preparing',loaded:5,total:9};
  await advance(30000);
  assert.equal(runtime.isVisible(),true,'active residency keeps loader open');
  residency={status:'ready',loaded:9,total:9};
  assert.equal(runtime.markAreaPrepared(gen),true);
  assert.equal(audioGates.at(-1),gen,'opaque arrival puts audio to sleep');
  await advance(120);
  await advance(1000);
  assert.equal(runtime.isVisible(),true,'unfinished snow/slush blocks dismissal even when terrain is resident');
  surfaceReady=true;
  await advance(120);
  await advance(1000);
  await waiting;
  assert.equal(audioGates.at(-1),0,'only completion wakes audio');
  assert.equal(runtime.isVisible(),false,'finished residency and quiet window dismiss loader');
  assert.equal(documentStub.body.querySelector('#hlsPreloadStatus').textContent,'Finishing arrival preparation…','ordinary arrival retains its own completion label');
  assert.ok(cancelled.some(([g,r])=>g===gen&&r==='loader closed'),'finalize notifies generation owner');
  // Art has a separate five-minute deadline even when geometry took time.
  residency={status:'preparing',loaded:1,total:9};
  windowStub.CreatureGeneticsRender={memorySnapshot:()=>({queuedInitialPets:1})};
  await settle(runtime.show({reason:'map-change'}));
  const artGen=runtime.getDebug().generation;
  const artWait=runtime.hide('map-ready');
  await advance(50000);
  residency={status:'ready',loaded:9,total:9};
  assert.equal(runtime.markAreaPrepared(artGen),true);
  await advance(120);
  await advance(299000);
  assert.equal(runtime.isVisible(),true,'pending arrival art gets almost five minutes after geometry completion');
  await advance(1120);
  assert.equal(runtime.isVisible(),true,'timeout must not silently expose gameplay');
  const fallbackButton=rootEl.querySelector('#hlsContinueStreaming');
  assert.equal(fallbackButton.style.display,'block');
  assert.equal(runtime.getDebug().settle.outcome,'awaiting-streaming-consent');
  fallbackButton.onclick();
  await artWait;
  assert.equal(runtime.isVisible(),false,'explicit consent permits fallback');
  assert.equal(runtime.getDebug().settle.outcome,'continued-with-streaming');
  await advance(120);
  assert.equal(runtime.isVisible(),false,'queued stale polling cannot reopen a completed loader');
  // A terminal residency fallback must not silently proceed even when the local frame is ready.
  residency={status:'fallback',loaded:1,total:9};
  windowStub.CreatureGeneticsRender={memorySnapshot:()=>({})};
  await settle(runtime.show({reason:'map-change'}));
  const fallbackGen=runtime.getDebug().generation;
  const fallbackWait=runtime.hide('map-ready');
  assert.equal(runtime.markAreaPrepared(fallbackGen),true);
  await advance(120);await advance(1000);
  assert.equal(runtime.isVisible(),true);assert.equal(fallbackButton.style.display,'block');
  fallbackButton.onclick();await advance(5000);await fallbackWait;
  assert.equal(runtime.isVisible(),false,'terminal fallback requires consent');
  // A slow successful arrival can still finish automatically after the deadline.
  residency={status:'ready',loaded:9,total:9};
  windowStub.CreatureGeneticsRender={memorySnapshot:()=>({queuedInitialPets:1})};
  await settle(runtime.show({reason:'map-change'}));
  const slowGen=runtime.getDebug().generation,slowWait=runtime.hide('map-ready');
  assert.equal(runtime.markAreaPrepared(slowGen),true);
  await advance(300120);assert.equal(fallbackButton.style.display,'block');
  windowStub.CreatureGeneticsRender={memorySnapshot:()=>({})};
  await advance(120);await advance(1000);await slowWait;
  assert.equal(runtime.isVisible(),false,'readiness automatically dismisses a slow arrival');
  // A full startup job may take much longer than ordinary arrival settling.
  let fullJob={status:'preparing',generation:0,stage:'building maps',fraction:.5};
  windowStub.FullPreloadRuntime={snapshot:()=>fullJob};
  windowStub.WildernessChunks.wantsFullArrival=()=>false;
  windowStub.WildernessChunks.arrivalStatus=()=>null;
  windowStub.CreatureGeneticsRender={memorySnapshot:()=>({})};
  await settle(runtime.show({reason:'map-change',contextText:'Authored destination'}));
  fullJob.generation=runtime.getDebug().generation;
  const bootWait=runtime.hide('map-ready');
  await advance(180000);
  assert.equal(runtime.isVisible(),true,'full boot is allowed to exceed ordinary 60s arrival timeout');
  const preloadLabel=documentStub.body.querySelector('#hlsPreloadStatus'); // Separate from the authored title and nested under the Compendium tip.
  assert.match(source, /<div id="hlsLoreBlock"><div id="hlsLoreHeader"><\/div><div id="hlsLore"><\/div><div id="hlsPreloadStatus"><\/div><\/div>/);
  assert.match(source, /#hlsPreloadStatus\{[^}]*font-size:\.68em/);
  assert.equal(preloadLabel.style.display,'block');
  assert.match(preloadLabel.textContent,/Full preload: building maps/);
  assert.equal(documentStub.body.querySelector('#hlsContext').textContent,'Authored destination');
  fullJob={...fullJob,status:'ready',fraction:1};
  await advance(120);
  assert.equal(runtime.isVisible(),true,'terminal boot still waits for the covered destination frame');
  assert.equal(runtime.markAreaPrepared(fullJob.generation),true);
  await advance(120);
  await advance(1000);
  await bootWait;
  assert.equal(runtime.isVisible(),false);
  assert.equal(preloadLabel.textContent,'Finishing startup preparation…');
  await settle(runtime.show({reason:'npc-area-placement'}));
  assert.equal(preloadLabel.style.display,'none','new loading generation clears old startup status');
  assert.equal(preloadLabel.textContent,'');
  console.log('Loading screen map/building timing, Tankan spacing, race, and progress guard passed.');
})().catch(err => { console.error(err); process.exit(1); });