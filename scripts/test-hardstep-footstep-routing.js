'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const audioSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'audio-system.js'), 'utf8');
const played = []; // Used below to prove hard and Western Slope snow routing select the authored recorded-footstep files.
const playedGains = []; // Captures the actual native gain of each layer at playback time.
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
    if (this.url || this.src) { played.push(this.url || this.src); playedGains.push(this.volume); }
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
  performance: { now: () => 1234 },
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
let season = 'Longpour'; // Used to exercise the real environment coverage resolver across season changes.
context.window.CalendarSystem = { currentSeason: () => ({ name: season }) };
context.window.RuntimeFrameScheduler = { register() {} }; // No render work is necessary for tile-level contact routing.
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'environment-surface-micro-plateau.js'), 'utf8'), context);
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
const wetGrass = {type:TileType.GRASS,water:8}; // A raised furniture sound must not change its real terrain.
context.window.FurnitureTableSystem = {footstepSurfaceAt:()=> 'gravel'};
const deckTile = audio.footstepTileAt('map_hobunji_town',0,0,[[wetGrass]]);
assert.equal(audio.footstepSurfaceKey('interior',deckTile.type,deckTile),'gravel');
assert.equal(audio.footstepSampleUrls('map_hobunji_town',deckTile)[0],'gravel.mp3');
assert.equal(wetGrass.footstepSurfaceOverride,undefined);
context.window.FurnitureTableSystem = {footstepSurfaceAt:()=> 'hard'};
assert.match(audio.footstepSampleUrls('map_hobunji_town',audio.footstepTileAt('map_hobunji_town',0,0,[[wetGrass]]))[0],/hardstep_1\.mp3$/);
let sampledFeetY;
context.window.FurnitureTableSystem = {footstepSurfaceAt:(area,x,z,y)=>{sampledFeetY=y;return 'snow';}};
const snowDeck = audio.footstepTileAt('map_hobunji_town',0,0,[[wetGrass]],2.5);
assert.equal(sampledFeetY,2.5,'actor height is forwarded');
played.length=0;
audio.playFootstepSfx('map_hobunji_town',snowDeck);
assert.equal(played.length,1,'authored snow contact ignores wet terrain below');
assert.match(played[0],/sfx_snowstep_1\.mp3$/);
assert.equal(audio.instrumentMusicGain({areaId:'map_hobunji_town',x:0,y:0}),1);
assert.ok(audio.instrumentMusicGain({areaId:'map_hobunji_town',x:32*12,y:0})>0);
assert.equal(audio.instrumentMusicGain({areaId:'map_hobunji_town',x:32*24,y:0}),0);
assert.equal(audio.instrumentMusicGain({areaId:'other',x:0,y:0}),0);
delete context.window.FurnitureTableSystem;
assert.strictEqual(audio.footstepSurfaceKey('map_hobunji_town', TileType.PATH), 'hard', 'roads should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('map_i_den_map_northern_cliffs_1', TileType.GRASS), 'hard', 'dens should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('map_i_town_mine_f_005', TileType.GRASS), 'hard', 'mine floors should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('map_i_town_mine_safe', TileType.GRASS), 'hard', 'mine safe room should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('building:general_store', TileType.GRASS), 'hard', 'building interiors should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('interior', TileType.GRASS), 'hard', 'generic interior areas should use hardstep');
assert.strictEqual(audio.footstepSurfaceKey('map_hobunji_town', TileType.GRASS), 'grass', 'ordinary grass should remain grassstep');
assert.strictEqual(audio.footstepSurfaceKey('map_hobunji_town', TileType.RIVER), 'water', 'water should remain waterstep');

const westernSlopeSnowTypes = [ // Mirrors EnvironmentSurfaceMicroPlateau LAND_TYPES; every entry should sound like the snow cap actually rendered above it.
  TileType.GRASS, TileType.WEEDS, TileType.PATH, TileType.TILLED, TileType.TRENCH,
  TileType.RAISED, TileType.PADDY, TileType.ROCK, TileType.SHRUB, TileType.CLIFF, TileType.RAMP,
];
for (const type of westernSlopeSnowTypes) {
  assert.strictEqual(audio.footstepSurfaceKey('map_western_slope', type), 'snow', `Western Slope ${type} should use snowstep`);
}
assert.strictEqual(audio.footstepSurfaceKey('map_western_slope', TileType.RIVER), 'water', 'Western Slope river should remain waterstep');
assert.strictEqual(audio.footstepSurfaceKey('map_western_slope', TileType.STREAM), 'water', 'Western Slope stream should remain waterstep');
assert.strictEqual(audio.footstepSurfaceKey('map_western_slope', TileType.WATERFALL), 'water', 'Western Slope waterfall should remain waterstep');
assert.strictEqual(audio.footstepSurfaceKey('map_i_den_map_western_slope_1', TileType.GRASS), 'hard', 'Western Slope den interiors should remain hardstep');

assert.match(audioSource, /HARD_FOOTSTEP_TARGET_DBFS\s*=\s*-6\b/, 'hardstep source should declare the requested -6 dBFS normalization target');
assert.match(audioSource, /hardFootstepNormalizationGainByUrl/, 'hardstep source should cache per-file normalization gains');
assert.match(audioSource, /SNOW_FOOTSTEP_URLS/, 'snowstep source should own and preload the authored Western Slope recordings');
assert.match(audioSource, /footstepAudioPools/, 'recorded footsteps should have a reusable media pool');
assert.match(audioSource, /installFootstepAudioUnlock/, 'recorded footsteps should prime their persistent voices from real user gestures');
assert.match(audioSource, /playbackFailures/, 'mobile diagnostics should expose native media playback failures instead of swallowing them');

const createdAfterInit = createdAudio.length;
played.length = 0;
audio.playFootstepSfx('map_hobunji_town', { type: TileType.PATH, water: 0 });
audio.playFootstepSfx('map_hobunji_town', { type: TileType.PATH, water: 0 });
assert.strictEqual(played.length, 2, 'two dry road steps should each issue one primary recorded-footstep playback');
assert.match(played[0], /^assets\/audio\/sfx\/footsteps\/hardstep_1\.mp3$/, 'deterministic road step should use the first authored hardstep');
assert.strictEqual(played[1], played[0], 'deterministic repeated step should request the same hardstep recording');
assert.strictEqual(createdAudio.length, createdAfterInit, 'repeated footsteps should reuse the preloaded pool instead of allocating new Audio elements');
let debug = audio.footstepSfxDebugSnapshot();
assert.strictEqual(debug.surfaceKey, 'hard', 'debug snapshot should expose the resolved hard surface');
assert.strictEqual(debug.url, played[1], 'debug snapshot should expose the selected hardstep file');
assert.ok(debug.playbackRequests >= 2, 'debug snapshot should count actual media playback requests');
assert.ok(debug.poolUrlCount >= 12, 'startup should preload snow/hard plus configured grass/gravel/water recording pools');
assert.ok(logs.some(line => line.includes('surface=hard')), 'hard surface changes should be visible in the in-game debug log');

played.length = 0;
audio.playFootstepSfx('map_western_slope', { type: TileType.GRASS, water: 8 });
assert.strictEqual(played.length, 1, 'a snow-covered Western Slope tile should play only its snow contact surface, not a water moisture layer');
assert.match(played[0], /^assets\/audio\/sfx\/footsteps\/sfx_snowstep_1\.mp3$/, 'deterministic Western Slope step should use the first authored snowstep');
assert.strictEqual(createdAudio.length, createdAfterInit, 'snow footsteps should reuse their startup-preloaded pool');
debug = audio.footstepSfxDebugSnapshot();
assert.strictEqual(debug.surfaceKey, 'snow', 'debug snapshot should expose the resolved snow surface');
assert.strictEqual(debug.url, played[0], 'debug snapshot should expose the selected snowstep file');
assert.ok(logs.some(line => line.includes('surface=snow')), 'snow surface changes should be visible in the in-game debug log');
assert.ok(debug.nativeVolume > 0, 'snow reference remains audible');
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`);
const grassTile = { type: TileType.GRASS, water: 0 }; // Dry reference for both wet crossfades.
audio.playFootstepSfx('farm', grassTile);
const baseStepVolume = audio.footstepSfxDebugSnapshot().nativeVolume; // Actual unclamped dry gain, not the clipped 3x snow gain.
assert.ok(baseStepVolume > 0 && baseStepVolume < 1);
for (const [water, expected] of [[0, ['grass.mp3']], [4, ['grass.mp3','water.mp3']], [8, ['water.mp3']]]) {
  played.length = playedGains.length = 0;
  audio.playFootstepSfx('farm', { ...grassTile, water });
  assert.deepStrictEqual(played, expected, 'rainwater crossfades the native substrate into waterstep');
  const fraction = water / 8;
  if (fraction < 1) near(playedGains[0], baseStepVolume * (1 - fraction), 'rain substrate gain');
  if (fraction > 0) near(playedGains.at(-1), baseStepVolume * fraction * 0.8, 'rain overlay gain');
}
played.length = 0;
audio.playFootstepSfx('farm', { type: TileType.RIVER, water: 8 });
assert.deepStrictEqual(played, ['water.mp3'], 'open water remains a single unattenuated surface');
near(playedGains.at(-1), baseStepVolume, 'open-water gain');

season = 'Coldmuck';
let accumulation = 0; // Drives the actual renderer-owned depth fraction during contact tests.
context.window.WeatherFX = { getSlushAccumulation: () => accumulation };
// In Coldmuck the same wet tile plays stage hardsteps at platform height,
// but slush off the platform. Walking and the instrument metronome agree.
context.window.FurnitureTableSystem = { footstepSurfaceAt: (area, _x, _z, feetY) => area === 'farm' && feetY === 2.5 ? 'hard' : null };
const coldDeck = audio.footstepTileAt('farm', 0, 0, [[wetGrass]], 2.5);
const belowDeck = audio.footstepTileAt('farm', 0, 0, [[wetGrass]], 0);
assert.equal(audio.footstepSurfaceKey('farm', coldDeck.type, coldDeck), 'hard');
assert.equal(audio.footstepSurfaceKey('farm', belowDeck.type, belowDeck), 'slush');
assert.match(audio.footstepSampleUrls('farm', coldDeck)[0], /hardstep_1\.mp3$/);
assert.match(audio.footstepSampleUrls('farm', belowDeck)[0], /sfx_slushstep_1\.mp3$/);
played.length = 0;
audio.playFootstepSfx('farm', coldDeck);
assert.equal(played.length, 1, 'performance floor must not pick up slush or a splash underneath');
assert.match(played[0], /hardstep_1\.mp3$/);
delete context.window.FurnitureTableSystem;
const substrates = { grass:'grass.mp3', path:'hardstep_1.mp3', paddy:'water.mp3', ramp:'gravel.mp3', raised:'gravel.mp3' }; // Ordinary contact for each covered tile.
for (const area of ['farm', 'town', 'map_hobunji_town', 'map_northern_cliffs']) {
  for (const type of [TileType.GRASS, TileType.PATH, TileType.PADDY, TileType.RAMP, TileType.RAISED]) {
    const tile = { type, water: 8 }; // Fully wet covered tiles must not play an extra water layer.
    assert.strictEqual(audio.footstepSurfaceKey(area, type, tile), 'slush');
    played.length = 0;
    for (const voice of createdAudio) if (voice.url.includes('sfx_slushstep_')) voice.pause(); // Simulate the preceding sample ending between independent routing cases.
    audio.playFootstepSfx(area, tile);
    assert.strictEqual(played.length, 2, 'baseline slush plays only its substrate and slush, never a third rain layer');
    assert.ok(played[0].endsWith(substrates[type]));
    assert.strictEqual(played[1], 'assets/audio/sfx/footsteps/sfx_slushstep_1.mp3');
  }
}
assert.strictEqual(createdAudio.length, createdAfterInit, 'slush uses its preloaded native voices');
assert.strictEqual(audio.footstepSfxDebugSnapshot().surfaceKey, 'slush');
for (const [level, fraction] of [[0, 0.5], [0.5, 0.75], [1, 1], [0.5, 0.75], [0, 0.5]]) {
  accumulation = level;
  for (const voice of createdAudio) voice.pause();
  played.length = playedGains.length = 0;
  audio.playFootstepSfx('farm', { ...grassTile, water: 8 });
  assert.deepStrictEqual(played, fraction < 1 ? ['grass.mp3','assets/audio/sfx/footsteps/sfx_slushstep_1.mp3'] : ['assets/audio/sfx/footsteps/sfx_slushstep_1.mp3']);
  if (fraction < 1) near(playedGains[0], baseStepVolume * (1 - fraction), 'slush substrate gain');
  near(playedGains.at(-1), baseStepVolume * fraction * 0.5, 'slush overlay gain preserves quieter mix');
  near(audio.footstepSfxDebugSnapshot().blend, fraction, 'debug blend follows buildup and melt');
}
accumulation = 1; // Full slush isolates the existing overlap and heavy-landing contracts.
assert.ok(logs.some(line => line.includes('surface=slush')));
// Long slush samples should not lose their decays merely because RNG repeats a recording.
const slushVoices = createdAudio.filter(voice => voice.url.includes('sfx_slushstep_')); // All twelve preloaded native voices.
assert.strictEqual(slushVoices.length, 12);
for (const voice of slushVoices) { voice.pause(); voice.currentTime = 0; }
played.length = 0;
for (let i = 0; i < slushVoices.length; i++) {
  audio.playFootstepSfx('farm', { type: TileType.GRASS, water: 8 });
  assert.strictEqual(slushVoices.filter(voice => !voice.paused).length, i + 1, 'free slush voices should be used before any audible tail is interrupted');
}
assert.strictEqual(new Set(played).size, 6, 'repeated RNG picks must still reach every donor recording during overlap');
assert.strictEqual(createdAudio.length, createdAfterInit, 'overlap must not allocate additional native voices');
for (const voice of slushVoices) voice.pause();
played.length = 0;
audio.playHeavyLandingSfx('farm', { type: TileType.GRASS, water: 8 });
assert.deepStrictEqual(played, ['assets/audio/sfx/footsteps/sfx_slushstep_1.mp3'], 'heavy landings reuse the slush pool without a second splash');
assert.strictEqual(audio.footstepSfxDebugSnapshot().heavy, true);
near(audio.footstepSfxDebugSnapshot().nativeVolume, baseStepVolume * 0.5 * 2 * 1.15, 'slush landing preserves the heavy gain boost on the quieter base');
accumulation = 0;
for (const voice of createdAudio) voice.pause();
played.length = playedGains.length = 0;
audio.playHeavyLandingSfx('farm', { ...grassTile, water: 8 });
assert.deepStrictEqual(played, ['grass.mp3','assets/audio/sfx/footsteps/sfx_slushstep_1.mp3']);
near(playedGains[0], baseStepVolume * 0.5 * 2 * 1.15, 'heavy substrate gain');
near(playedGains[1], baseStepVolume * 0.5 * 0.5 * 2 * 1.15, 'heavy slush overlay gain');
for (const type of [TileType.RIVER, TileType.STREAM, TileType.WATERFALL]) assert.strictEqual(audio.footstepSurfaceKey('farm', type, { type }), 'water');
assert.strictEqual(audio.footstepSurfaceKey('farm', TileType.TRENCH, { type: TileType.TRENCH }), 'gravel');
assert.strictEqual(audio.footstepSurfaceKey('farm', TileType.GRASS, { type: TileType.GRASS, localeElevation: { excludeSnowSlush: true } }), 'grass');
assert.strictEqual(audio.footstepSurfaceKey('map_i_den_1', TileType.GRASS, { type: TileType.GRASS }), 'hard');
assert.strictEqual(audio.footstepSurfaceKey('map_western_slope', TileType.GRASS, { type: TileType.GRASS }), 'snow');
context.window.TothalBlizzard = { snowCoverageFor: () => 1 }; // Snow replaces slush, never the other way around.
assert.notStrictEqual(audio.footstepSurfaceKey('farm', TileType.GRASS, { type: TileType.GRASS }), 'slush');
delete context.window.TothalBlizzard;
season = 'Longpour';
assert.strictEqual(audio.footstepSurfaceKey('farm', TileType.GRASS, { type: TileType.GRASS }), 'grass');
// Muting or invalid caller gain must not consume pooled voices or produce either layer.
const footstepSettings = context.window.SCRATCHBONES_CONFIG.game.audio.footsteps; // Live mixer used by the production path.
played.length = 0;
footstepSettings.volume = 0;
audio.playFootstepSfx('farm', { ...grassTile, water: 4 });
assert.equal(played.length, 0, 'zero footstep mixer gain must mute both layers');
footstepSettings.volume = 1;
audio.playFootstepSfx('farm', { ...grassTile, water: 4 }, NaN);
assert.equal(played.length, 0, 'invalid gain must not start either layer');
audio.playFootstepSfx('farm', { ...grassTile, water: -4 });
assert.deepStrictEqual(played, ['grass.mp3'], 'negative water clamps to dry');
played.length = 0;
audio.playFootstepSfx('farm', { ...grassTile, water: 100 });
assert.deepStrictEqual(played, ['water.mp3'], 'excess water clamps to full wet');
const strideState = {}; // Used to prove the player cadence accumulator still reaches a footfall after enough actual distance.
assert.strictEqual(audio.footstepAdvance(strideState, 20, 50), false, 'partial stride should not fire early');
assert.strictEqual(audio.footstepAdvance(strideState, 31, 50), true, 'crossing the stride distance should fire a footstep');

console.log('Hardstep/snowstep/slushstep footstep routing/playback regression: PASS');
// Approved file bytes must be preserved; no re-encoding, placeholder or alternate mix may silently replace them.
const approvedSlushSha256 = [
  'ae9e673c7c5564bdcd68d253ab3460577811e358445ec24856b9b11526ce5872',
  '9fe2b65c06acdc1949e942e82e65dbd4e22e2207d78047911f02bd0c7127f6ea',
  '49af8102ca0e40dfd1777b00d9ccc76cbfe4fdbba8698cda6439cd3594f0a88e',
  '3e7b18555ec522b831ce7fcd479079383362386e87cb3683c9504dd175ffd3f7',
  'd81420f39eac04fe0a7999f853dab948e73645af606348f2921cf34dca185b9d',
  '180947f3a97d68a2386a94af1bdbcbe3367a847b06018ef974b5bdc8e4dd7849',
];
for (const [index, hash] of approvedSlushSha256.entries()) {
  const file = path.join(__dirname, '..', 'docs', 'assets', 'audio', 'sfx', 'footsteps', `sfx_slushstep_${index + 1}.mp3`);
  assert.ok(fs.existsSync(file), `Missing approved slush recording: ${file}`);
  assert.strictEqual(require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex'), hash, `Approved slush audio changed: ${file}`);
}
console.log('Six approved slush recordings match uploaded SHA-256 checksums: PASS');
