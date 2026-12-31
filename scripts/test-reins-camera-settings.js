'use strict';
// Reins camera profile: defaults in regular camera terms (100% / 0.70 / 0.35),
// per-field fallback, clamps, and persistence round-trip through the real module.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const profiles = require('../docs/js/camera-profiles.js');

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    map,
  };
}

test('reins defaults are 100% zoom, 0.70 horizontal, 0.35 vertical', () => {
  assert.deepEqual(profiles.loadReins(fakeStorage()), { zoom: 1, offsetH: 0.70, offsetV: 0.35 });
  assert.deepEqual({ ...profiles.REINS_DEFAULTS }, { zoom: 1, offsetH: 0.70, offsetV: 0.35 });
});

test('stored profile round-trips and clamps to regular camera ranges', () => {
  const storage = fakeStorage();
  const saved = profiles.saveReins(storage, { zoom: 1.25, offsetH: -0.4, offsetV: 0.9 });
  assert.deepEqual(saved, { zoom: 1.25, offsetH: -0.4, offsetV: 0.9 });
  assert.deepEqual(profiles.loadReins(storage), saved);
  assert.deepEqual(
    profiles.normalizeReins({ zoom: 99, offsetH: -99, offsetV: 99 }),
    { zoom: 2.5, offsetH: -1, offsetV: 1 });
  assert.deepEqual(
    profiles.normalizeReins({ zoom: 0.1, offsetH: 0, offsetV: 0 }),
    { zoom: 0.75, offsetH: 0, offsetV: 0 });
});

test('corrupt or partial stored profile falls back per field', () => {
  assert.deepEqual(
    profiles.loadReins(fakeStorage({ [profiles.REINS_STORAGE_KEY]: 'not json' })),
    { zoom: 1, offsetH: 0.70, offsetV: 0.35 });
  assert.deepEqual(
    profiles.loadReins(fakeStorage({ [profiles.REINS_STORAGE_KEY]: '{"zoom":1.75,"offsetH":"wide"}' })),
    { zoom: 1.75, offsetH: 0.70, offsetV: 0.35 });
  assert.deepEqual(profiles.loadReins(null), { zoom: 1, offsetH: 0.70, offsetV: 0.35 });
});

test('profile key is registered for all-settings reset and shipped before game.js', () => {
  const reset = fs.readFileSync(path.join(__dirname, '../docs/js/all-settings-reset.js'), 'utf8');
  assert.ok(reset.includes(`'${profiles.REINS_STORAGE_KEY}'`), 'reset must clear the reins profile');
  const index = fs.readFileSync(path.join(__dirname, '../docs/index.html'), 'utf8');
  assert.match(index, /js\/camera-profiles\.js\?v=[^"']+/, 'index loads cache-versioned camera-profiles');
  assert.ok(index.indexOf('js/camera-profiles.js') < index.indexOf('src="game.js'),
    'camera-profiles loads before game.js');
  for (const id of ['settingReinsZoom', 'settingReinsOffsetH', 'settingReinsOffsetV']) {
    assert.ok(index.includes(`id="${id}"`), `Settings -> Camera exposes ${id}`);
  }
});

// Application, not just persistence: execute the production per-frame sync
// segment from game.js (the same segment-extraction pattern as
// test-shoulder-camera-startup-terrain.js) and watch the camera's live
// zoom/offset currents move to the reins profile while driving and back to
// the regular settings on leaving.
test('reins settings are applied to the live camera while driving and restored on leave', () => {
  const vm = require('node:vm');
  const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
  const activeStart = game.indexOf('function reinsCameraActive()');
  const activeEnd = game.indexOf('\n      }', activeStart);
  const syncStart = game.indexOf('if (activeCameraMode === SHOULDER_SURF_MODE) {\n          const combatStance');
  const syncEnd = game.indexOf('// Floating camera joystick', syncStart);
  assert.ok(activeStart >= 0 && activeEnd > activeStart, 'reinsCameraActive segment must exist in game.js');
  assert.ok(syncStart >= 0 && syncEnd > syncStart, 'camera offset/zoom sync segment must exist in game.js');
  const syncBlock = game.slice(syncStart, syncEnd).replace(/\n\s*$/, '');
  // Stored custom profile: zoom 200%, offsets -0.40 / 0.90.
  const storage = fakeStorage({ [profiles.REINS_STORAGE_KEY]: '{"zoom":2,"offsetH":-0.4,"offsetV":0.9}' });
  const source = `
    const SHOULDER_SURF_MODE = 'shoulderSurf';
    let activeCameraMode = SHOULDER_SURF_MODE;
    let cutscenePreviewActive = false;
    const dialogueZoomActive = () => false;
    let combatStanceFlag = false;
    const shoulderSurfCombatStanceActive = () => combatStanceFlag;
    const s_reinsCamera = ${JSON.stringify(profiles.loadReins(storage))};
    let s_zoomScale = 1.5, s_zoomCurrent = 1.5;               // Regular zoom.
    let s_shoulderSurfOffsetH_default = 0.2, s_shoulderSurfOffsetV_default = 0.1;
    let s_shoulderSurfOffsetH_combat = 0.55, s_shoulderSurfOffsetV_combat = 0.45;
    let s_shoulderSurfOffsetH_current = 0.2, s_shoulderSurfOffsetV_current = 0.1;
    const SHOULDER_SURF_OFFSET_LERP = 6;
    let _shoulderSurfOffsetSliderCombat = false;
    const document = { getElementById: () => null };
    ${game.slice(activeStart, activeEnd + '\n      }'.length)}
    function sync(dt) { ${syncBlock} }
    ({
      sync,
      setDriving: value => { window.WagonPrototype.driving = value; },
      setCombatStance: value => { combatStanceFlag = value; },
      state: () => ({
        zoom: s_zoomCurrent,
        offsetH: s_shoulderSurfOffsetH_current,
        offsetV: s_shoulderSurfOffsetV_current,
      }),
    });`;
  const camera = vm.runInNewContext(source, { window: { WagonPrototype: { driving: false } } });
  const settle = () => { for (let i = 0; i < 60; i++) camera.sync(0.1); return camera.state(); };
  const near = (actual, expected, label) =>
    assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: ${actual} != ${expected}`);

  let state = settle();
  near(state.zoom, 1.5, 'regular zoom before boarding');
  near(state.offsetH, 0.2, 'regular horizontal offset before boarding');
  near(state.offsetV, 0.1, 'regular vertical offset before boarding');

  camera.setDriving(true);
  state = settle();
  near(state.zoom, 2, 'reins zoom applied while driving');
  near(state.offsetH, -0.4, 'reins horizontal offset applied while driving');
  near(state.offsetV, 0.9, 'reins vertical offset applied while driving');

  camera.setCombatStance(true); // Reins profile wins over the combat preset.
  state = settle();
  near(state.zoom, 2, 'reins zoom wins over combat stance');
  near(state.offsetH, -0.4, 'reins offset wins over combat stance');

  camera.setDriving(false); // Hop off: regular (combat-stance) framing returns.
  state = settle();
  near(state.zoom, 1.5, 'regular zoom restored on leave');
  near(state.offsetH, 0.55, 'combat offset restored on leave');
  near(state.offsetV, 0.45, 'combat vertical offset restored on leave');

  camera.setCombatStance(false);
  state = settle();
  near(state.offsetH, 0.2, 'default offset restored after combat');
  near(state.offsetV, 0.1, 'default vertical offset restored after combat');
});
