#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict'); // Used for behavior checks below.
const fs = require('node:fs'); // Used to load the shipped modules in loader order.
const vm = require('node:vm'); // Used to run browser modules with deterministic rewards.

function fixture(roll = 0.14, poolReady = true) {
  const callbacks = new Map(); // Used to drive the real fishing frame owner.
  const grants = []; // Used to observe the authoritative persistent gift handoff.
  const saves = []; // Captures canonical member flush after each successful Gullet reward.
  let townValue = 0;
  let reticle = {col:2,row:3};
  const ring = {appendChild(node){node.isConnected=true;}}; // Minimal SVG host; gameplay uses actual spawn eligibility and tier roll.
  function element(){return {isConnected:false,setAttribute(){},append(){},appendChild(){},remove(){this.isConnected=false;}};}
  const completed = new Set(); // Used to model durable completion across casts.
  const inventory = {}; // Used to verify the ordinary treasure still reaches inventory.
  const sandbox = { // Used as the minimal browser environment for the shipped load order.
    console, URLSearchParams, performance: { now: () => 0 },
    Math: Object.assign(Object.create(Math), { random: () => roll }),
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    document: { getElementById: id => id === 'fishRingWrap' ? {querySelector:()=>ring} : null, createElementNS:element, dispatchEvent() {} },
    location: { pathname: '/', search: '' }, setInterval() {}, requestAnimationFrame() {},
    Image: class { set src(value) { this.onload?.(); } }, // FishCatalog's presentation assets are incidental to this headless test.
    RuntimeFrameScheduler: { register(id, fn) { callbacks.set(id, fn); } },
    InventoryStacks: { MAX_TOTAL: 999 },
    TownMine: {getTownValue:()=>townValue},
    HobunjiRuntimeSave: {flushNow(opts){saves.push(opts.reason);return {ok:true,captured:true};}},
    WEAPON_TRUST_VISIT_CONFIG: { gifts: [] },
    WeaponTrustVisits: {
      giftCompleted: gate => completed.has(gate.id),
      completeGift(gate) { grants.push(gate); completed.add(gate.id); return true; },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  function load(path, transform = text => text) {
    vm.runInContext(transform(fs.readFileSync(path, 'utf8')), sandbox, { filename: path });
  }
  load('docs/config/weapon-discovery-rewards.js');
  load('docs/js/weapon-discovery-rewards.js');
  load('docs/js/fish-catalog.js');
  load('docs/js/enemy-tier-progression.js');
  load('docs/js/wild-treasure.js'); // Real shared bundle/grant authority, not a duplicated Gullet test stub.
  // Expose only encounter state to arrange a surfaced fish without graphics.
  load('docs/js/fishing-events.js', text => text.replace('  hookFishingAssignment();', '  window.testGulletState = gulletState; window.testFrenzyState = frenzyState; window.testStartGullet = startGulletEncounter;\n  hookFishingAssignment();'));
  sandbox.Fishing = { init() {}, state: null, beginCast(){this.state={phase:'cast',biteAt:4};}, refreshCatchRewards() {} };
  sandbox.Fishing.init({ getCurrentArea: () => 'map_northern_cliffs', getReticleTile:()=>reticle });
  sandbox.testFrenzyState.event = {area:'map_northern_cliffs',remainingHours:2,tiles:[{col:2,row:3,key:'map_northern_cliffs:2,3'}]};
  if (poolReady) sandbox.WildTreasure.init({
    inventory, rnd: () => 0.99,
    getLootPools: () => ({ treasureChest: { entries: ['metalBars', 'mysteryDye', 'gold', 'potion', 'combatManual', 'clothing'].map(id => ({ id, chance: 0 })) } }),
  });
  const tick = callbacks.get('fishing-events-feature-loop'); // Verifies the scheduler cannot pay the completed catch a second time.
  function startCast(frenzy=true){
    reticle=frenzy?{col:2,row:3}:{col:3,row:3};
    sandbox.FishingFeatureDebug.forceGullet();
    sandbox.Fishing.beginCast();
    sandbox.Fishing.state.phase='active';
    return sandbox.testStartGullet();
  }
  function catchGullet(mode = 'surface') {
    assert.equal(startCast(),true,'actual frenzy cast creates one Gullet');
    const cast=sandbox.Fishing.state;
    sandbox.testGulletState.mode = mode;
    sandbox.testGulletState.surfaceElapsed = 0;
    sandbox.FishingEvents.onMainCatch(cast);
    sandbox.FishingEvents.onMainCatch(cast); // Reentrant catch cannot pay again.
    cast.phase='caught';
    sandbox.Fishing.state=null; // Close immediately, before any scheduler tick.
    // The first real tick may retire the encounter, never grant again. Avoid fake marker mesh work.
    sandbox.testFrenzyState.event=null;
    tick({timestamp:30});
    sandbox.testFrenzyState.event={area:'map_northern_cliffs',remainingHours:2,tiles:[{col:2,row:3,key:'map_northern_cliffs:2,3'}]};
    return cast;
  }
  return { sandbox, grants, catchGullet, startCast, saves, setTownValue:value=>townValue=value };
}

const success = fixture(); // Used to cover a winning 15% roll after FishCatalog replaces the Fishing accessor.
const caught=success.catchGullet();
assert.equal(success.grants.length, 1);
assert.equal(success.grants[0].shapeKey, 'fishingmace');
assert.equal(success.grants[0].giftMetalKey, 'nativeCopper');
assert.deepEqual(Array.from(caught.gulletRewards), ['Fishing Mace']);
assert.match(success.sandbox.FishingFeatureDebug.status().lastGulletDiscovery, /Received Fishing Mace/);
assert.deepEqual(success.saves,['gullet-fish-retrieved'],'save is captured before the catch screen can be dismissed');
success.catchGullet();
assert.equal(success.grants.length, 1, 'a completed discovery cannot grant twice');

const miss = fixture(0.15); // Used to check the exact exclusive upper bound of the authored chance.
miss.catchGullet();
assert.equal(miss.grants.length, 0);
const escaped = fixture(); // Used to ensure an escaped Gullet never awards a weapon.
escaped.catchGullet('escaped');
assert.equal(escaped.grants.length, 0);
const unavailable = fixture(0, false); // Used to ensure failed treasure retrieval does not award a weapon.
unavailable.catchGullet();
assert.equal(unavailable.grants.length, 0);
const tiered=fixture(.50);
assert.equal(tiered.startCast(false),false,'force cannot spawn on non-frenzy water');
assert.equal(tiered.startCast(),true);
assert.equal(tiered.sandbox.FishingFeatureDebug.status().gulletTier,1);
tiered.setTownValue(12);
assert.equal(tiered.sandbox.FishingFeatureDebug.status().gulletTier,1,'live encounter never rerolls');
assert.equal(tiered.startCast(),true);
assert.equal(tiered.sandbox.FishingFeatureDebug.status().gulletTier,2,'new encounter uses the new Town Value');
assert.equal(escaped.saves.length,0);assert.equal(unavailable.saves.length,0);
console.log('Gullet frenzy-only spawning, stable tiers, synchronous catch, canonical save and discovery regression passed');
