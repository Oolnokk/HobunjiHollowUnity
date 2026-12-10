#!/usr/bin/env node
'use strict';
// Runs js/render-optimization-settings.js (Settings → Render optimizations) against fake render owners and a small DOM:
// stored choices are applied at load, the section lands after Performance with one live toggle per available switch,
// toggling calls the owner and persists only non-default values, owners that persist themselves are left to it,
// draw-only hiders restore what they hide, and Set to Defaults puts everything back.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// --- Minimal DOM -----------------------------------------------------------
const all = [];
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null; this.attributes = {}; this.listeners = {}; this.style = {}; this.className = ''; this.textContent = ''; this.id = ''; this.checked = false; this.type = ''; all.push(this); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  hasAttribute(k) { return k in this.attributes; }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  appendChild(n) { n.parentElement = this; this.children.push(n); return n; }
  insertAdjacentElement(where, n) { assert.equal(where, 'afterend'); const p = this.parentElement; n.parentElement = p; p.children.splice(p.children.indexOf(this) + 1, 0, n); return n; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type) { for (const fn of this.listeners[type] || []) fn({ type, target: this, preventDefault() {} }); }
  closest() { return null; }
}
const pane = new El('div'); pane.className = 'settings-pane';
const performanceSection = new El('div'); performanceSection.id = 'settingsSection8';
const painterlySection = new El('div'); painterlySection.id = 'settingsSection9';
pane.append(performanceSection, painterlySection);
const actorXrayDefaults = { animals: true, enemies: false, player: true }; // Shipped renderer defaults.
const actorXray = { ...actorXrayDefaults }; // Mock owner state for the regular Performance controls.
for (const group of Object.keys(actorXray)) {
  const control = new El('input');
  control.id = 'settingActorXray-' + group;
  performanceSection.appendChild(control);
}
const connected = node => { for (let n = node; n; n = n.parentElement) if (n === pane) return true; return false; };
const document = {
  readyState: 'complete',
  createElement: tag => new El(tag),
  getElementById: id => all.find(n => n.id === id && connected(n)) || null,
  querySelector: sel => (sel === '.settings-pane' ? pane : null),
  addEventListener() {},
};

// --- Fake owners -------------------------------------------------------------
const calls = [];
const log = (name, v) => { calls.push(name + ':' + v); return v; };
let denMemo = true, wheelCross = true, leanSync = true, propOn = true, gearOnce = true, ownerLink = true, weaponLimit = 0, frameScope = true, treeOn = false, faceted = true;
let terrainGpuUpload=true; // Streamed terrain GPU upload independent rollback.
let sliceFinalization=true; // Terrain output and detached wrapper rollback.
let sliceUv=true; // Streamed UV independent rollback.
let sliceTerrain = true; // B.3 runtime terrain planning rollback.
let reuseProxy = true; // C.4 compatible render-object reuse.
let gpuUpload = true; // C.3 independent rollback.
let slicedProp = true; // C.2 independent rollback.
let stagedProp = true; // Independent staged prop group scheduling rollback.
let mixedWaterPrune = false, replayRegistryMemo = false, slowClassificationFallback = false; // Independent replay pilots.
let opaqueWaterNoReplays = false; // Standalone renderer initially uses legacy mode; game settings select the default master mode at startup.
let staticWallMatrices = false; // Independent experimental matrix branch owner.
let localRing = true, realTimeShadows = false; // Owner state for the two new performance policies.
const registered = [];
const storage = new Map([['hobunjiRenderOptimizations', JSON.stringify({ propBatches: false, gearParticlesOnce: false, rainSheets: false, 'xray-enemies': true, unknownSwitch: false })]]);
const rain = { name: 'world_rain_planes', visible: true, parent: null };
const scene = { isScene: true, getObjectByName: name => (name === 'world_rain_planes' ? rain : null) };
rain.parent = scene;
let outlineMode = 'screen'; // Fake pipeline owner for the experimental selector.
let replayMode = 'full'; // Fake held replay owner for persistent mode testing.
let taper = false, wobble = false; // Independent screen ink experiments.
const win = {
  TerrainJigsawUV:{snapshot:()=>({stagedUvEnabled:sliceUv,stagedUvGpuUploadEnabled:terrainGpuUpload}),setStagedEnabled:v=>sliceUv=log('sliceUv',v!==false),setStagedGpuUploadEnabled:v=>terrainGpuUpload=log('terrainGpuUpload',v!==false)},
  TerrainRenderChunks:{preparationSnapshot:()=>({runtimeSlicingEnabled:sliceTerrain,finalizationSlicingEnabled:sliceFinalization}),setRuntimeSlicingEnabled:v=>sliceTerrain=log('sliceTerrain',v!==false),setFinalizationSlicingEnabled:v=>sliceFinalization=log('sliceFinalization',v!==false)},
  WorldRenderPipeline:{defaultGeneratedOutlineMode:'screen',getGeneratedOutlineMode:()=>outlineMode,setGeneratedOutlineMode:v=>outlineMode=v,
    getDepthOutlineDistanceTaper:()=>taper,setDepthOutlineDistanceTaper:v=>taper=v===true,
    getDepthOutlineWobble:()=>wobble,setDepthOutlineWobble:v=>wobble=v===true},
  DenseForestWallBatches: { staticMatrixSnapshot:()=>({enabled:staticWallMatrices}), setStaticMatrixEnabled:v=>{staticWallMatrices=log('staticWallMatrices',v===true);return staticWallMatrices;} },
  ZonePropRenderBatches: { snapshot: () => ({ enabled: propOn, stagedEnabled: stagedProp, slicedEnabled: slicedProp, gpuUploadEnabled:gpuUpload, reuseProxyEnabled:reuseProxy }), setEnabled: v => { propOn = log('prop', v !== false); return propOn; }, setStagedEnabled: v => stagedProp = log('stagedProp', v !== false), setSlicedEnabled: v => slicedProp = log('slicedProp',v!==false),setGpuUploadEnabled:v=>gpuUpload=log('gpuUpload',v!==false),setReuseProxyEnabled:v=>reuseProxy=log('reuseProxy',v!==false) },
  HeldObjectRenderOrder: {
    isOpaqueWaterNoReplays: () => opaqueWaterNoReplays,
    setOpaqueWaterNoReplays: v => opaqueWaterNoReplays = log('opaqueWaterNoReplays',v === true),
    snapshot: () => ({ slowClassificationFallbackEnabled:slowClassificationFallback,mixedWaterBranchPruneEnabled:mixedWaterPrune, replayRegistryMemoEnabled:replayRegistryMemo, localReplayRingEnabled: localRing, gearParticlesOnceEnabled: gearOnce, heldOwnerLinkEnabled: ownerLink, otherWeaponXrayLimit: weaponLimit, replayScissorEnabled: true }),
    setSlowClassificationFallbackEnabled:v=>slowClassificationFallback=log('slowClassificationFallback',v===true),
    setMixedWaterBranchPruneEnabled:v=>mixedWaterPrune=log('mixedWaterPrune',v===true),
    setReplayRegistryMemoEnabled:v=>replayRegistryMemo=log('replayRegistryMemo',v===true),
    setLocalReplayRingEnabled: v => { localRing = log('localRing', v !== false); },
    setGearParticlesOnceEnabled: v => { gearOnce = log('gear', v !== false); return gearOnce; },
    setHeldOwnerLinkEnabled: v => { ownerLink = log('link', v !== false); return ownerLink; },
    setOtherWeaponXrayLimit: n => { weaponLimit = log('limit', n); return weaponLimit; },
    setReplayScissorEnabled: v => log('scissor', v),
    actorXrayDefaults,
    getReplayMode: () => opaqueWaterNoReplays ? 'opaque' : replayMode,
    setReplayMode: value => {
      if (!['full','water','none','material','depth','opaque'].includes(value)) return null;
      opaqueWaterNoReplays = value === 'opaque';
      if (!opaqueWaterNoReplays) replayMode = value;
      return value;
    },
    getActorXrayEnabled: group => actorXray[group],
    setActorXrayEnabled: (group, on) => { actorXray[group] = on; },
  },
  ShadowMapRefreshThrottle: { snapshot: () => ({ shadowRenderingEnabled:realTimeShadows }), setShadowRenderingEnabled: v => { realTimeShadows = log('shadows', v === true); } },
  RenderHooks: {
    register: hook => { registered.push(hook); return () => registered.splice(registered.indexOf(hook), 1); },
    getDebug: () => ({ frameScopeEnabled: frameScope }),
    setFrameScopeEnabled: v => { frameScope = log('frameScope', v !== false); },
  },
  WildernessTreeInstancer: { enabled: () => treeOn, setEnabled: (v, opts) => { treeOn = log('tree', v !== false); calls.push('treePersist:' + !!opts?.persist); return treeOn; } },
  InventoryWheelList: { crossFrameEnabled: () => wheelCross, setCrossFrameEnabled: v => { wheelCross = log('wheelCross', v !== false); return wheelCross; } },
  HobunjiDualWieldWeaponVisuals: { leanSyncEnabled: () => leanSync, setLeanSyncEnabled: v => { leanSync = log('leanSync', v !== false); return leanSync; } },
  FacetedRocks: { enabled: () => faceted, setEnabled: v => { faceted = log('faceted', v !== false); return faceted; } },
  GridTileAccessors: { getActiveScene: () => scene, denStateMemoEnabled: () => denMemo, setDenStateMemoEnabled: v => { denMemo = log('denMemo', v !== false); return denMemo; } },
  addEventListener() {},
};
win.window = win;
const context = vm.createContext({
  window: win, globalThis: win, document, console, JSON, Map, Object, Number, String,
  performance: { now: () => 0 },
  localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: k => storage.delete(k) },
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js/render-optimization-settings.js'), 'utf8'), context, { filename: 'render-optimization-settings.js' });
const S = win.RenderOptimizationSettings;
const outlineSelect = document.getElementById('settingRenderOpt_generatedOutlineMode');
assert.equal(outlineSelect.value,'screen');
outlineSelect.value='shell'; outlineSelect.dispatch('change');
assert.equal(outlineMode,'shell');
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).generatedOutlineMode,'shell');
outlineSelect.value='none'; outlineSelect.dispatch('change');
assert.equal(outlineMode,'none');
replayMode='none'; S.applyStored();
assert.equal(win.HeldObjectRenderOrder.getReplayMode(),'material','missing stored mode selects Per-pixel by default');

// Stored choices were applied at load (unknown ids ignored).
assert.equal(propOn, false, 'stored propBatches:false applied');
assert.equal(gearOnce, false, 'stored gearParticlesOnce:false applied');
assert.equal(registered.length, 1, 'stored rainSheets:false installs the draw-only hider');

// The section sits right after Performance, dev-only, a controller subtab, one row per available switch.
const section = document.getElementById('settingsSectionRenderOptimizations');
assert.ok(section, 'section inserted');
assert.equal(pane.children.indexOf(section), pane.children.indexOf(performanceSection) + 1, 'after Performance');
assert.ok(section.hasAttribute('data-dev-only') && section.hasAttribute('data-ctrl-subtab'));
const input = id => document.getElementById('settingRenderOpt_' + id);
for (const id of ['propBatches', 'denStateMemo', 'wheelListCrossFrame', 'leanDualWieldSync', 'gearParticlesOnce', 'npcWeaponsBasePass', 'replayScissor', 'frameScopedHooks', 'treeInstancing', 'facetedRocks', 'rainSheets', 'skyClouds']) assert.ok(input(id), id + ' has a toggle');
for (const id of ['farmTileBatches', 'grassChunks', 'wildernessDistanceCull', 'hideFadedTrees', 'replayCull']) assert.equal(input(id), null, id + ': no owner here, no row');
assert.equal(input('propBatches').checked, false, 'reflects the applied stored value');
assert.equal(input('stagedPropBatches').checked,true,'staging on by default');
input('stagedPropBatches').checked=false;input('stagedPropBatches').dispatch('change');
assert.equal(stagedProp,false,'staging can be rolled back independently');
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).stagedPropBatches,false);
stagedProp=true;S.applyStored();assert.equal(stagedProp,false,'stored rollback applies on reload');
assert.ok(S.benchmarkOptIns().some(t=>t.id==='stagedPropBatches'),'staging participates in automatic A/B testing');
assert.equal(input('slicedPropBatches').checked,true,'slice scheduling on by default');
input('slicedPropBatches').checked=false;input('slicedPropBatches').dispatch('change');
assert.equal(slicedProp,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).slicedPropBatches,false);
slicedProp=true;S.applyStored();assert.equal(slicedProp,false);
assert.ok(S.benchmarkOptIns().some(t=>t.id==='slicedPropBatches'));
assert.equal(input('stagedPropGpuUpload').checked,true);
input('stagedPropGpuUpload').checked=false;input('stagedPropGpuUpload').dispatch('change');assert.equal(gpuUpload,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).stagedPropGpuUpload,false);
gpuUpload=true;S.applyStored();assert.equal(gpuUpload,false);
assert.ok(S.benchmarkOptIns().some(t=>t.id==='stagedPropGpuUpload'));
assert.equal(input('stagedTerrainGpuUpload').checked,true);input('stagedTerrainGpuUpload').checked=false;input('stagedTerrainGpuUpload').dispatch('change');assert.equal(terrainGpuUpload,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).stagedTerrainGpuUpload,false);terrainGpuUpload=true;S.applyStored();assert.equal(terrainGpuUpload,false);assert.ok(S.benchmarkOptIns().some(t=>t.id==='stagedTerrainGpuUpload'));
assert.equal(input('sliceTerrainFinalization').checked,true);input('sliceTerrainFinalization').checked=false;input('sliceTerrainFinalization').dispatch('change');assert.equal(sliceFinalization,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).sliceTerrainFinalization,false);sliceFinalization=true;S.applyStored();assert.equal(sliceFinalization,false);assert.ok(S.benchmarkOptIns().some(t=>t.id==='sliceTerrainFinalization'));
assert.equal(input('sliceStreamedUv').checked,true);input('sliceStreamedUv').checked=false;input('sliceStreamedUv').dispatch('change');assert.equal(sliceUv,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).sliceStreamedUv,false);sliceUv=true;S.applyStored();assert.equal(sliceUv,false);assert.ok(S.benchmarkOptIns().some(t=>t.id==='sliceStreamedUv'));
assert.equal(input('sliceRuntimeTerrain').checked,true);input('sliceRuntimeTerrain').checked=false;input('sliceRuntimeTerrain').dispatch('change');assert.equal(sliceTerrain,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).sliceRuntimeTerrain,false);sliceTerrain=true;S.applyStored();assert.equal(sliceTerrain,false);assert.ok(S.benchmarkOptIns().some(t=>t.id==='sliceRuntimeTerrain'));
assert.equal(input('reusePropProxy').checked,true);input('reusePropProxy').checked=false;input('reusePropProxy').dispatch('change');assert.equal(reuseProxy,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).reusePropProxy,false);reuseProxy=true;S.applyStored();assert.equal(reuseProxy,false);assert.ok(S.benchmarkOptIns().some(t=>t.id==='reusePropProxy'));
assert.equal(opaqueWaterNoReplays,false,'game startup uses translucent Per-pixel without a stored override');
assert.equal(input('opaqueWaterNoReplays'),null,'legacy checkbox is not rendered');
assert.ok(S.benchmarkOptIns().some(t => t.id === 'opaqueWaterNoReplays'),'legacy A/B remains available');
const replaySelect = document.getElementById('settingRenderOpt_heldReplayMode');
assert.equal(replaySelect.value,'material');
assert.equal(replaySelect.children.find(o=>o.value==='material').textContent,'Per-pixel water and slush (default)');
assert.deepEqual(replaySelect.children.map(o=>o.value),['opaque','full','water','none','material','depth']);
const storageKey='hobunjiRenderOptimizations';
const initialStored=JSON.parse(storage.get(storageKey));
for (const [legacy,expected] of [
  [{opaqueWaterNoReplays:false},'full'],
  [{opaqueWaterNoReplays:true,heldReplayMode:'material'},'opaque'],
  [{opaqueWaterNoReplays:false,heldReplayMode:'depth'},'depth'],
  [{heldReplayMode:'water'},'water'],
  [{heldReplayMode:'opaque'},'opaque'],
  [{heldReplayMode:'material'},'material'],
  [{heldReplayMode:'invalid'},'material']
]){
  storage.set(storageKey,JSON.stringify({...initialStored,...legacy}));
  S.applyStored();
  assert.equal(replaySelect.value,expected,'legacy preference migrated');
  assert.equal(opaqueWaterNoReplays,expected==='opaque');
  const migrated=JSON.parse(storage.get(storageKey));
  assert.equal(migrated.opaqueWaterNoReplays,undefined);
  if(legacy.opaqueWaterNoReplays===true)assert.equal(migrated.heldReplayMode,'opaque','explicit legacy opaque survives the new default');
  S.applyStored();assert.equal(replaySelect.value,expected,'migration survives reload');
}
for(const mode of ['full','water','none','material','depth','opaque']){
  replaySelect.value=mode;replaySelect.dispatch('change');
  assert.equal(win.HeldObjectRenderOrder.getReplayMode(),mode);
  assert.equal(opaqueWaterNoReplays,mode==='opaque');
  const saved=JSON.parse(storage.get(storageKey));
  assert.equal(saved.heldReplayMode,mode==='material'?undefined:mode);
  assert.equal(saved.opaqueWaterNoReplays,undefined);
  opaqueWaterNoReplays=!opaqueWaterNoReplays;replayMode='full';S.applyStored();
  assert.equal(replaySelect.value,mode,'reload restores '+mode);
}
assert.equal(S.setHeldReplayMode('invalid'),null);
assert.equal(replaySelect.value,'opaque');
assert.equal(S.set('opaqueWaterNoReplays',false),false,'legacy settings call selects Full');
assert.equal(replaySelect.value,'full');
assert.equal(S.set('opaqueWaterNoReplays',true),true,'legacy settings call selects Opaque');
assert.equal(replaySelect.value,'opaque');
assert.equal(input('depthOutlineDistanceTaper').checked, false);
assert.equal(input('depthOutlineWobble').checked, false);
input('depthOutlineDistanceTaper').checked = true; input('depthOutlineDistanceTaper').dispatch('change');
assert.equal(taper, true); assert.equal(wobble, false);
input('depthOutlineWobble').checked = true; input('depthOutlineWobble').dispatch('change');
assert.equal(wobble, true);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).depthOutlineDistanceTaper, true);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).depthOutlineWobble, true);
taper = false; wobble = false;
S.applyStored();
assert.equal(taper, true); assert.equal(wobble, true);
assert.equal(input('depthOutlineDistanceTaper').checked, true);
assert.equal(input('depthOutlineWobble').checked, true);
assert.equal(input('replayScissor').checked, true);
assert.equal(input('treeInstancing').checked, false, 'tree instancing is off by default');
assert.equal(input('staticWallMatrices').checked,false,'static wall experiment is off by default');
input('staticWallMatrices').checked=true; input('staticWallMatrices').dispatch('change');
assert.equal(staticWallMatrices,true);
for(const id of ['mixedWaterPrune','replayRegistryMemo','slowClassificationFallback']) {assert.equal(input(id).checked,false);input(id).checked=true;input(id).dispatch('change');assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations'))[id],true);}
assert.equal(mixedWaterPrune,true);assert.equal(replayRegistryMemo,true);assert.equal(slowClassificationFallback,true);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).staticWallMatrices,true);
assert.equal(input('npcWeaponsBasePass').checked, true, 'NPC weapons in the base pass by default');

assert.equal(input('localReplayRing').checked,true);
assert.equal(input('realTimeShadows').checked,false);
input('localReplayRing').checked = false; input('localReplayRing').dispatch('change');
input('realTimeShadows').checked = true; input('realTimeShadows').dispatch('change');
assert.equal(localRing,false); assert.equal(realTimeShadows,true);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).localReplayRing,false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).realTimeShadows,true);

// Regular Performance controls apply the stored choice and persist independently.
const animalXray = document.getElementById('settingActorXray-animals');
const enemyXray = document.getElementById('settingActorXray-enemies');
const playerXray = document.getElementById('settingActorXray-player');
assert.deepEqual([animalXray.checked, enemyXray.checked, playerXray.checked], [true, true, true]);
assert.ok([animalXray, enemyXray, playerXray].every(control => control.parentElement === performanceSection));
animalXray.checked = false;
animalXray.dispatch('change');
assert.deepEqual(actorXray, { animals: false, enemies: true, player: true });
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations'))['xray-animals'], false);

// Toggling calls the owner and stores only values that differ from the default.
input('propBatches').checked = true; input('propBatches').dispatch('change');
assert.equal(propOn, true);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).propBatches, undefined, 'back to default: not pinned');
input('npcWeaponsBasePass').checked = false; input('npcWeaponsBasePass').dispatch('change');
assert.deepEqual([ownerLink, weaponLimit], [false, Infinity], 'off: every weapon x-rays again (no owner link, no budget)');
assert.equal(input('npcWeaponsBasePass').checked, false);
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).npcWeaponsBasePass, false, 'the non-default choice is remembered');
input('frameScopedHooks').checked = false; input('frameScopedHooks').dispatch('change');
assert.equal(frameScope, false);

// Owners that persist themselves keep doing it; nothing of theirs goes into this module's storage.
input('treeInstancing').checked = true; input('treeInstancing').dispatch('change');
assert.ok(calls.includes('tree:true') && calls.includes('treePersist:true'), 'tree instancer persists its own choice');
input('facetedRocks').checked = false; input('facetedRocks').dispatch('change');
const stored = JSON.parse(storage.get('hobunjiRenderOptimizations'));
assert.equal('treeInstancing' in stored || 'facetedRocks' in stored, false);

// Draw-only hider: hidden inside the frame scope, restored after it.
const hook = registered[0];
assert.equal(hook.scope, 'frame');
const state = hook.before({});
assert.equal(rain.visible, false, 'rain sheets hidden while drawing');
hook.after({}, state);
assert.equal(rain.visible, true, 'and shown again after the frame');
input('rainSheets').checked = true; input('rainSheets').dispatch('change');
assert.equal(registered.length, 0, 'switching back on removes the hook');

input('denStateMemo').checked = false; input('denStateMemo').dispatch('change');
assert.equal(denMemo, false, 'den collision can go back to a per-tile lookup');
input('wheelListCrossFrame').checked = false; input('wheelListCrossFrame').dispatch('change');
assert.equal(wheelCross, false, 'the item wheel list can go back to a per-frame rebuild');
input('leanDualWieldSync').checked = false; input('leanDualWieldSync').dispatch('change');
assert.equal(leanSync, false, 'lean dual-wield sync can be switched off');
assert.equal(JSON.parse(storage.get('hobunjiRenderOptimizations')).leanDualWieldSync, false);

// Live values: a console/benchmark change shows up on refresh.
gearOnce = true;
S.refresh();
assert.equal(input('gearParticlesOnce').checked, true);

// Set to Defaults: every switch at its shipped value, storage cleared.
document.getElementById('settingRenderOptResetDefaults').dispatch('click');
assert.deepEqual([propOn, gearOnce, ownerLink, weaponLimit, frameScope, treeOn, faceted, registered.length, leanSync, wheelCross, denMemo], [true, true, true, 0, true, false, true, 0, true, true, true]);
assert.equal(stagedProp,true,'reset restores staged group scheduling');
assert.equal(slicedProp,true,'reset restores sliced geometry scheduling');
assert.equal(gpuUpload,true,'reset restores staged GPU upload');
assert.equal(reuseProxy,true,'reset restores compatible proxy reuse');
assert.equal(sliceTerrain,true,'reset restores runtime terrain slicing');
assert.equal(sliceUv,true,'reset restores streamed UV slicing');
assert.equal(sliceFinalization,true,'reset restores finalization slicing');
assert.equal(storage.has('hobunjiRenderOptimizations'), false);
assert.equal(outlineMode,'screen');
assert.equal(outlineSelect.value,'screen');
assert.equal(taper,false); assert.equal(wobble,false);
assert.equal(input('depthOutlineDistanceTaper').checked,false);
assert.equal(input('depthOutlineWobble').checked,false);
assert.equal(localRing,true); assert.equal(realTimeShadows,false);
assert.equal(staticWallMatrices,false,'reset disables static wall experiment');
assert.equal(opaqueWaterNoReplays,false,'reset restores translucent mode');
assert.equal(replaySelect.value,'material');
assert.equal(mixedWaterPrune,false);assert.equal(replayRegistryMemo,false);assert.equal(slowClassificationFallback,false);
assert.deepEqual(actorXray, actorXrayDefaults);
assert.deepEqual([animalXray.checked, enemyXray.checked, playerXray.checked], [true, false, true]);
const html = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8'); // Verify defaults before the settings script starts.
for (const [key, value] of Object.entries(actorXrayDefaults)) {
  const input = html.match(new RegExp('<input[^>]+id="settingActorXray-' + key + '"[^>]*>'));
  assert.ok(input, key + ' ships a Performance toggle');
  assert.equal(/\bchecked\b/.test(input[0]), value, key + ' has the same HTML and renderer defaults');
}
assert.ok(S.list().every(t => t.value === t.default), 'list() reports defaults');

// Wiring: last script of the render group (after every owner), before game.js.
const group = fs.readFileSync(path.join(__dirname, '../docs/js/bootstrap/classic-groups/render.js'), 'utf8');
const urls = [...group.matchAll(/"(js\/[^"?]+)\?v=/g)].map(m => m[1]);
assert.equal(urls.at(-1), 'js/render-optimization-settings.js', 'loaded last in the render group');
console.log('render optimization settings: stored choices applied, section after Performance, live toggles, self-persisting owners, draw-only hiders, defaults');
