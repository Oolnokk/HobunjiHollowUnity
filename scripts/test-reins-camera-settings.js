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
