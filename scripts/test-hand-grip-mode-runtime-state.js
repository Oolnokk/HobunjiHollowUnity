// The in-game grip mode is read for every hand socket of every rig, twice a frame. It must come from the
// allocation-free WeaponToolStances.getRuntimeState() view, not the diagnostic debugSnapshot(), and give the
// same answer as before; the editor/page check is answered once per page.
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync('docs/js/hand-grip-modes.js', 'utf8');

function load(pathname, stances, stored = {}, extra = {}) {
  let pathReads = 0;
  const location = { get pathname() { pathReads++; return pathname; } };
  const global = {
    ...extra,
    HobunjiHandModelProfiles: {},
    WeaponToolStances: stances,
    HobunjiHandToolGrips: { currentGripContext: () => 'melee', gripModeForTool: key => stored[key] || null },
  };
  const context = vm.createContext({ window: global, location, document: { getElementById: () => ({ value: 'hoe' }) }, console, Math, Object, Number, String, JSON });
  vm.runInContext(source, context, { filename: 'hand-grip-modes.js' });
  return { api: global.HobunjiHandGripModes, reads: () => pathReads, global, context };
}

// 1. Game page: the runtime view decides; debugSnapshot is never built.
let runtimeReads = 0;
const stances = {
  getRuntimeState() { runtimeReads++; return { itemKey: 'spear', shape: 'spear' }; },
  debugSnapshot() { throw new Error('the hot grip-mode path must not build the debug snapshot'); },
};
const game = load('/index.html', stances, { spear: 'palm-perpendicular' });
assert.equal(game.api.currentModeKey(), 'palm-perpendicular', 'the stored mode for the live item is used');
for (let i = 0; i < 50; i++) game.api.currentModeKey();
assert.equal(runtimeReads, 51);
assert.equal(game.reads(), 1, 'the page path is read once, not per call');

// 2. Same answer as the snapshot-only fallback (older WeaponToolStances without getRuntimeState).
const legacy = load('/index.html', { debugSnapshot: () => ({ itemKey: 'spear', shape: 'spear' }) }, { spear: 'palm-perpendicular' });
assert.equal(legacy.api.currentModeKey(), 'palm-perpendicular', 'falls back to debugSnapshot when the runtime view is missing');
const unset = load('/index.html', stances);
assert.equal(unset.api.currentModeKey(), 'palm-parallel', 'no stored choice keeps the default');

// 3. Attack editor page still uses the editor's own selection, not the runtime state.
const editor = load('/tools/attack-animation-editor/index.html', {
  getRuntimeState() { throw new Error('the editor must not read the game runtime state'); },
}, { hoe: 'palm-perpendicular' });
assert.equal(editor.api.currentModeKey(), 'palm-perpendicular', 'editor reads its tool selector');
editor.api.currentModeKey();
assert.equal(editor.reads(), 1);

// Actual combat bridge: ordinary swing start/hold/release must not synchronize
// all of the rigs. An authored override is visible synchronously to the
// scheduled solver; stale expiry callbacks cannot erase its replacement.
{
  let syncs = 0, swings = 0;
  const changes = [], timers = [];
  const deps = {
    __weaponToolStanceVisualHooks: true,
    triggerWeaponSwingVisual() { swings++; },
    triggerWeaponHoldVisual() {}, releaseWeaponSwingHold() {}, cancelWeaponSwingHold() {},
  };
  const f = load('/index.html', stances, {}, {
    Combat: { deps },
    RuntimeFrameScheduler: { register() {} },
    ProceduralHandFrameDriver: { syncNow() { syncs++; } },
  });
  f.context.setTimeout = fn => { timers.push(fn); };
  f.global.setTimeout = f.context.setTimeout;
  f.api.subscribe(key => changes.push(key));
  vm.runInContext(fs.readFileSync('docs/js/procedural-hand-grip-runtime.js', 'utf8'), f.context);
  for (let i = 0; i < 100; i++) deps.triggerWeaponSwingVisual(.4, {});
  assert.equal(swings, 100);
  assert.equal(syncs, 0, 'unchanged ordinary swings bypass all-rig synchronization');
  assert.equal(changes.length, 0);
  deps.triggerWeaponSwingVisual(.4, { gripMode: 'palm-perpendicular' });
  assert.equal(f.api.currentModeKey(), 'palm-perpendicular', 'authored special mode visible immediately');
  deps.triggerWeaponSwingVisual(.4, { gripMode: 'palm-perpendicular' });
  timers[0]();
  assert.equal(f.api.currentModeKey(), 'palm-perpendicular', 'old expiry cannot clear the newer swing');
  timers[1]();
  assert.equal(f.api.currentModeKey(), 'palm-parallel');
  assert.deepEqual(changes, ['palm-perpendicular', 'palm-parallel']);
  assert.equal(syncs, 0, 'changed grip is deferred to existing pre-render solver');
  assert.equal(f.api.runtimeStats().deferred, 2);
  assert.equal(f.api.runtimeStats().skipped, 101);
  deps.triggerWeaponHoldVisual(.4, { gripMode: 'palm-perpendicular' });
  deps.cancelWeaponSwingHold();
  assert.equal(f.api.currentModeKey(), 'palm-parallel');
  assert.equal(syncs, 0);
}
{
  let syncs = 0;
  const f = load('/index.html', stances, {}, { ProceduralHandFrameDriver: { syncNow() { syncs++; } } });
  f.api.setRuntimeMode('palm-perpendicular');
  f.api.clearRuntimeMode(); f.api.clearRuntimeMode();
  assert.equal(syncs, 2, 'standalone contexts keep immediate synchronization on genuine changes');
}

console.log('hand grip mode runtime state and attack synchronization: OK');
