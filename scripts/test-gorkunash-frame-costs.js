'use strict';

const assert = require('node:assert/strict'); // Behavioral assertions for the two profiled frame hotspots.
const fs = require('node:fs'); // Loads the shipped implementations rather than copies of their logic.
const vm = require('node:vm'); // Runs the owners with controlled inventory, audio, and DOM dependencies.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Inventory owner under test.
const wheelSource = game.slice(game.indexOf('      function matchesPackCategory('), game.indexOf('      function getActiveInventoryItem(')); // Both list builders and the delegation to js/inventory-wheel-list.js (which owns the cache).
const defs = { food: { label: 'Food' }, material: { label: 'Material' }, seed: { label: 'Seed' } }; // Mutable catalog exercises runtime registration.
const startingStock = { food: 2, material: 4, gold: 99 }; // Real game inventory proxy copies these starting quantities.
const catalog = [{ key: 'food' }, { key: 'material' }, { key: 'seed' }]; // Authoritative display order, including non-wheel items.
let eligibilityCalls = 0; // Counts expensive recipe classification across repeated consumers.
let wheelClock = 0; // The wheel list's safety refresh (REFRESH_MS) runs on performance.now().
const context = vm.createContext({
  STARTING_INVENTORY: startingStock, ITEM_DEFS: defs, inventoryItems: catalog, gameFrameSerial: 1, manualHeldItem: null,
  performance: { now: () => wheelClock }, Map, Object,
  window: { PackRecent: { forget() {} }, ItemProcessing: { isWheelEligible: key => { eligibilityCalls++; return key !== 'material'; } } },
}); // Shared VM exposes real frame and manual-hold mutations below.
vm.runInContext(fs.readFileSync('docs/js/inventory-wheel-list.js', 'utf8'), context); // Loaded before game.js, as in index.html.
const proxySource = game.slice(game.indexOf('      let inventoryMembershipRevision ='),game.indexOf('      let gearInventory =')); // Exercise the real revision owner, not a mock counter.
vm.runInContext(proxySource,context);
const stock = vm.runInContext('inventory',context); // Direct test mutations go through the production proxy.
vm.runInContext(wheelSource, context);
const wheelList = context.window.InventoryWheelList;
const wheel = () => vm.runInContext('getInventoryStackItems()', context); // Calls the real builder without exporting production internals.
const keys = () => Array.from(wheel(), item => item.key); // Normalizes cross-realm arrays for assertions.
assert.deepEqual(keys(), ['food']);
const first = wheel(); // Stable array reused by the same frame's read-only consumers.
for (let i = 0; i < 100; i++) assert.equal(wheel(), first);
assert.equal(eligibilityCalls, 2, 'eligibility is evaluated once per owned item per unchanged frame');
const initialRevision=vm.runInContext('inventoryMembershipRevision',context); // Verify the proxy does not mark quantity-only changes as new membership.
stock.food--;
assert.equal(vm.runInContext('inventoryMembershipRevision',context),initialRevision);
assert.equal(wheel(), first, 'changing a positive count leaves list membership intact');
stock.seed = 1;
assert.equal(vm.runInContext('inventoryMembershipRevision',context),initialRevision+1);
assert.deepEqual(keys(), ['food', 'seed'], 'a newly acquired stack is available in the same frame');
stock.food = 0;
assert.deepEqual(keys(), ['seed'], 'last-item consumption cannot leave a stale held item');
stock.food = 1;
assert.deepEqual(keys(), ['food', 'seed']);
catalog.reverse();
assert.deepEqual(keys(), ['seed', 'food'], 'same-frame catalog reorder invalidates the cache');
const beforeDefinition = wheel(); // Distinguishes definition invalidation from earlier ownership/order rebuilds.
defs.food = { label: 'Changed food' };
assert.notEqual(wheel(), beforeDefinition, 'definition replacement invalidates the cache');
defs.newFood = { label: 'New food', icon: 'F' };
stock.newFood = 1;
stock.invalid = NaN;
assert.deepEqual(keys(), ['seed', 'food', 'newFood'], 'newly registered food gets a fallback wheel entry; invalid stock stays absent');
assert.equal(wheel().find(item => item.key === 'newFood').label, 'NEW FOOD');
context.window.ItemProcessing.isWheelEligible = (key, index, list) => {
  assert(Array.isArray(list), 'eligibility retains the Array.filter callback contract used by Inventory Hold');
  return key === 'material';
};
assert.deepEqual(keys(), ['material'], 'provider replacement is visible immediately');
context.manualHeldItem = { kind: 'bagItem', key: 'food' };
const beforeHold = wheel(); // Manual hold identity changes must invalidate wrapped eligibility.
context.manualHeldItem = null;
assert.notEqual(wheel(), beforeHold);
const beforeFrame = wheel(); // Unchanged inputs: the list is reused across frames (the user's town trace rebuilt it every frame).
const callsBeforeFrames = eligibilityCalls;
for (let i = 0; i < 5; i++) { context.gameFrameSerial++; wheelClock += 16; assert.equal(wheel(), beforeFrame, 'reused on the next frames'); }
assert.equal(eligibilityCalls, callsBeforeFrames, 'without reclassifying any recipe');
context.gameFrameSerial++; wheelClock += wheelList.REFRESH_MS + 1;
assert.equal(wheel(), beforeFrame, 'unchanged answers keep the list after REFRESH_MS');
context.window.ItemProcessing.isWheelEligible = key => !!defs[key].isCookedFood;
assert.deepEqual(keys(), []);
defs.newFood.isCookedFood = true; // In-place recipe registration: no owned key, definition or catalog identity changed.
context.gameFrameSerial++; wheelClock += 16;
assert.deepEqual(keys(), [], 'not seen within the refresh window');
context.gameFrameSerial++; wheelClock += wheelList.REFRESH_MS + 1;
assert.deepEqual(keys(), ['newFood'], 'in-place recipe registration becomes eligible within REFRESH_MS');
defs.newFood.isCookedFood = false;
wheelList.setCrossFrameEnabled(false); // Settings → Render optimizations → "Reuse the item wheel list across frames" off.
context.gameFrameSerial++; wheelClock += 16;
assert.deepEqual(keys(), [], 'with cross-frame reuse off, the next frame reclassifies (the previous behaviour)');
wheelList.setCrossFrameEnabled(true);
// Inherited setters can mutate the raw target; the production proxy deliberately
// abandons revision reuse after a prototype change rather than missing edits.
context.window.ItemProcessing.isWheelEligible=()=>true;
assert(keys().includes('food'));
Object.setPrototypeOf(stock,{set hiddenWriter(value){this.food=value;}});
stock.hiddenWriter=0;
assert(Number.isNaN(vm.runInContext('inventoryMembershipRevision',context)));
assert(!keys().includes('food'),'untrackable prototype setter falls back to live enumeration');


const lyre = fs.readFileSync('docs/assets/minigames/lyre-performance.html', 'utf8'); // Shared visible and ambient performance owner.
function functionSource(name) {
  const start = lyre.indexOf(`  function ${name}(`); // Selects one shipped function at its declaration boundary.
  assert(start >= 0, `missing ${name}`);
  const rest = lyre.slice(start + 1); // Finds the following top-level declaration without parsing nested functions.
  const next = rest.search(/^  (?:async )?function /m); // Every selected owner is followed by another top-level function.
  assert(next >= 0, `missing boundary after ${name}`);
  return lyre.slice(start, start + 1 + next);
}
let frames = 0; // Confirms the existing loop keeps its one continuation.
let transportScans = 0; // No clock or harmony scan belongs to the hidden audio frame.
const noteAnimations = []; // Records the latest attack delivered to the NPC's rig.
const ambient = vm.createContext({
  state: { ambientOnly:true, paused:false, visualPreset:'lyre-view', lastHarmonyStep:0, lastMetronomeBeat:0,
    audioContext:{state:'running',currentTime:10}, ambientPlayback:{animations:[
      {startedAt:9.9,midi:60}, {startedAt:10,midi:64}, {startedAt:10.1,midi:67},
    ]}, game:{active:true,events:[],endAt:1000} },
  refs: new Proxy({}, { get() { throw new Error('ambient frame touched the DOM'); } }),
  requestAnimationFrame() { frames++; },
  scheduleTransportAudioAhead() { transportScans++; },
  sharedTransportData: () => ({}),
  HOSTED_FLUTE_PERFORMANCE:false,jamLeaderSync:null,
  currentHarmonyStep: () => 0,
  currentHarmonyBeatData: () => ({ absoluteBeat:0 }),
  gameTime: () => 100,
  reportSoundedNote(_key,voice) { noteAnimations.push(voice.midi); },
  setTimeout() { throw new Error('ambient frame scheduled a timer'); },
}); // Any unexpected layout or timer fails this test.
for (const name of ['updateAmbientNoteAnimation', 'updateGameFrame', 'pollGamepad']) {
  vm.runInContext(functionSource(name), ambient);
}
vm.runInContext('pollGamepad()', ambient);
assert.equal(frames,1,'ambient input polling continues without touching hidden controls');
vm.runInContext('updateGameFrame()', ambient);
assert.deepEqual(noteAnimations,[64],'a slow frame animates only the last sounded note');
vm.runInContext('updateGameFrame()', ambient);
assert.deepEqual(noteAnimations,[64],'a queued future note must not animate early');
ambient.state.audioContext.currentTime = 10.1;
vm.runInContext('updateGameFrame()', ambient);
assert.deepEqual(noteAnimations,[64,67],'the next pluck animates once the audio clock reaches it');
assert.equal(transportScans,0,'the ambient frame does no audio scheduling');

let layoutReads = 0; // Visible player performances retain their stage layout and cue updates.
let cueUpdates = 0; // Confirms the ambient optimization is scoped to NPC-only playback.
ambient.state.ambientOnly = false;
ambient.state.game.events = [];
ambient.state.game.endAt = 5000;
ambient.refs = { stage: { get clientHeight() { layoutReads++; return 400; } } };
ambient.updateFreePlayCapoCue = () => { cueUpdates++; };
ambient.updateDebugState = () => {};
vm.runInContext('updateGameFrame()', ambient);
assert.equal(layoutReads, 1);
assert.equal(cueUpdates, 1);
assert.equal(transportScans,1,'the visible rhythm UI keeps its audio lookahead');
assert.equal(frames,5);
console.log('Gorkunash frame costs: wheel reuse, same-frame invalidation, and NPC note animation without layout passed.');
