'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const audioSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'audio-system.js'), 'utf8');
const clock = { now: 1234 }; // Advanced below to walk the rolling far-step budget window.
const played = []; // Used below to prove hard and Western Slope snow routing select the authored recorded-footstep files.
const createdAudio = []; // Used below to prove repeated footsteps reuse startup-preloaded voices instead of constructing disposable Audio elements.
const logs = []; // Used below to prove the mobile-readable surface-change diagnostic is emitted without a browser console.

class FakeAudio {
  constructor(url = '') {
    this.url = url;
    this.src = url;
    this.dataset = {};
    this.readyState = 4;
    this.networkState = 1;
    this.paused = true;
    this.ended = false;
    this.volume = 1;
    this.playbackRate = 1;
    this.currentTime = 0;
    createdAudio.push(this);
  }
  load() {}
  play() {
    this.paused = false;
    if (this.url || this.src) played.push(this.url || this.src);
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  cloneNode() { return new FakeAudio(this.url || this.src); }
  addEventListener() {}
}

const TileType = Object.freeze({
  GRASS: 'grass',
  WEEDS: 'weeds',
  PATH: 'path',
  RIVER: 'river',
  STREAM: 'stream',
  WATERFALL: 'waterfall',
  PADDY: 'paddy',
  RAMP: 'ramp',
  TILLED: 'tilled',
  RAISED: 'raised',
  TRENCH: 'trench',
  ROCK: 'rock',
  SHRUB: 'shrub',
  CLIFF: 'cliff',
});

const deterministicMath = Object.create(Math); // Forces repeated recorded footsteps to choose the first URL so pool reuse is directly testable.
deterministicMath.random = () => 0;

const context = {
  Audio: FakeAudio,
  document: { addEventListener() {} },
  performance: { now: () => clock.now },
  setTimeout,
  clearTimeout,
  console,
  Math: deterministicMath,
  window: {
    SCRATCHBONES_CONFIG: {
      game: {
        audio: {
          enabled: true,
          sfxVolume: 1,
          footsteps: {
            enabled: true,
            volume: 1,
            surfaces: {
              grass: { urls: ['grass.mp3'] },
              gravel: { urls: ['gravel.mp3'] },
              water: { urls: ['water.mp3'] },
            },
          },
          objectSfx: {},
          combatSfx: {},
        },
      },
    },
    __farmLog: message => logs.push(message),
  },
};
context.window.window = context.window;
vm.runInNewContext(audioSource, context, { filename: 'audio-system.js' });

context.window.AudioSystem.init({
  TILE: 32,
  MAX_WATER: 8,
  TileType,
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  _isBuildingArea: area => String(area).startsWith('building:'),
  npcGridForArea: () => null,
  getCurrentArea: () => 'map_hobunji_town',
  player: { x: 0, y: 0 },
  audioUrlFailed: () => false,
  isRealMediaError: () => false,
  markAudioUrlFailed: () => {},
});

const audio = context.window.AudioSystem;
const TILE = 32;
const far = i => ({ id: 'far' + i, x: 10 * TILE + i, y: 0 }); // 10 tiles away: subject to the shared crowd budget.
const near = i => ({ id: 'near' + i, x: 2 * TILE, y: i }); // Within 3 tiles: always audible gameplay cue.
const step = (source, opts = {}) => audio.playFootstepSfx('map_hobunji_town', { type: TileType.GRASS, water: 0 }, 1, 0, { source, ...opts });

played.length = 0;
for (let i = 0; i < 20; i++) step(far(i));
assert.strictEqual(played.length, 6, 'a burst of far crowd steps inside one window plays at most the six-voice budget');
assert.strictEqual(audio.footstepSfxDebugSnapshot().farCrowdStepsDropped, 14, 'dropped far steps are counted for mobile diagnostics');

played.length = 0;
for (let i = 0; i < 5; i++) step(near(i));
assert.strictEqual(played.length, 5, 'steps within three tiles always play, even with the far budget exhausted');
step(far(99), { heavy: true });
assert.strictEqual(played.length, 6, 'a heavy lunge-landing thud is a combat cue and bypasses the crowd budget');
audio.playFootstepSfx('map_hobunji_town', { type: TileType.GRASS, water: 0 });
assert.strictEqual(played.length, 7, "the player's own steps are never limited");

clock.now += 300; // Past the 250 ms window: the budget refills.
played.length = 0;
for (let i = 0; i < 3; i++) step(far(i));
assert.strictEqual(played.length, 3, 'the far-step budget refills once its rolling window passes');

// A mixed footfall costs two voices; neither rain nor slush can double the distant burst budget.
const wetStep = (source, opts = {}) => audio.playFootstepSfx('map_hobunji_town', { type: TileType.GRASS, water: 4 }, 1, 0, { source, ...opts });
for (const slushy of [false, true]) {
  clock.now += 300;
  if (slushy) context.window.EnvironmentSurfaceMicroPlateau = { surfaceModeForTile: () => 'slush', slushDepthFraction: () => 0.5 };
  played.length = 0;
  for (let i = 0; i < 20; i++) wetStep(far(i));
  assert.equal(played.length, 6, 'three distant two-layer steps exhaust the six-layer budget');
  assert.equal(audio.footstepSfxDebugSnapshot().voiceCount, 2);
  wetStep(near(0));
  assert.equal(played.length, 8, 'nearby mixed footsteps retain both layers');
  wetStep(far(99), { heavy: true });
  assert.equal(played.length, 10, 'heavy mixed landings bypass the crowd budget');
  wetStep(undefined);
  assert.equal(played.length, 12, 'player mixed footsteps are unrestricted');
  delete context.window.EnvironmentSurfaceMicroPlateau;
}
clock.now += 300;
played.length = 0;
for (let i = 0; i < 5; i++) step(far(i));
wetStep(far(6));
assert.equal(played.length, 5, 'one remaining slot must not play half of a distant crossfade');
step(far(7));
assert.equal(played.length, 6, 'remaining slot can still play a single-layer footfall');
console.log('Crowd footstep voice budget regression: PASS');
