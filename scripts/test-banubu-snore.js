const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('docs/js/banubu-snore.js', 'utf8'); // Runtime under test.
const audioSource = fs.readFileSync('docs/js/audio-system.js', 'utf8'); // Structural guard for the elevation-aware renderer seam.
const playbackSource = fs.readFileSync('docs/js/animal-voice-independent-playback.js', 'utf8'); // Structural guard for one-ninth tempo support and adapter forwarding.
const indexSource = fs.readFileSync('docs/index.html', 'utf8'); // Confirms the runtime actually ships in the game.
const pixelProbeSource = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Confirms mobile diagnostics ship with the feature.

let now = 1000; // Simulated performance clock used to verify measured snore duration and the following pause.
let phase = 'night'; // Simulated fishing time band; the snore gate must NOT follow it (00:00-08:00 is 'dawn' there).
let caveAlpha = 1; // Simulated cave facade alpha, the snore gate's actual owner (visible ~17:09-07:51).
let scheduled = null; // Captures the one shared RuntimeFrameScheduler callback registered by the runtime.
const calls = []; // Captures animal voice requests so origin/tuning/distance can be asserted without real audio.
const logs = []; // Captures status changes to ensure diagnostics do not require a browser console.

const TILE = 64; // Matches a normal game tile in the mocked runtime.
const CHUNK_TILES = 16; // Matches WildernessChunks' canonical chunk size.
const entrance = { // Authoritative live transition intentionally far from the locale anchor below.
  id: 'sp_locale_locale_banubu_shrine',
  col: 20,
  row: 21,
  targetMapId: 'map_i_den_banubu',
  generatedLocaleId: 'locale_banubu_shrine',
};
const layout = {
  transitions: [entrance],
  localeInstances: [{ localeId: 'locale_banubu_shrine', x: 80, y: 80 }],
};
const player = {
  x: (24.5) * TILE,
  y: (22.5) * TILE,
};
const playerMesh = { position: { y: 9 } }; // Live feet elevation used to make vertical separation audible.
const grid = Array.from({ length: 64 }, () => Array.from({ length: 64 }, () => ({ surfaceY: 0 })));
grid[entrance.row][entrance.col] = { surfaceY: 6 };

const windowObject = {
  Combat: {
    deps: {
      TILE,
      player,
      zoneLayouts: new Map([['map_northern_cliffs', layout]]),
      getCurrentArea: () => 'map_northern_cliffs',
      getActiveGrid: () => grid,
      tileSurfaceYInArea: tile => Number(tile?.surfaceY) || 0,
    },
  },
  WildernessChunks: { constants: { CHUNK_TILES } },
  PlayerBodyTransformComposer: { getPlayerMesh: () => playerMesh },
  Fishing: { timeOfDay: () => phase },
  ZoneDenTotemFeatures: { updateBanubuVisibility: () => caveAlpha },
  AnimalVocalizations: {
    profileForDebug: () => ({
      chatter: {
        volume: 0.31,
        utterances: [{ tempo: 0.6, pitchSemitones: -9 }],
        allowedClips: ['sfx_grunt-rattle.ogg'],
      },
      clipTuning: {},
      sizePitchSemitones: { large: 0 },
    }),
  },
  AnimalVoiceIndependentPlayback: { isInstalled: () => true },
  AudioSystem: {
    playAnimalVoiceUtterance(sourceEntity, options) {
      calls.push({ sourceEntity: { ...sourceEntity }, options });
      options.signal?.addEventListener('abort', () => options.onFinished(), { once: true }); // Mimics the independent voice renderer's cancellation callback.
      return true;
    },
  },
  RuntimeFrameScheduler: {
    register(id, callback, options) {
      assert.equal(id, 'banubu-night-snore');
      assert.equal(options.phase, 'post-game');
      scheduled = callback;
      return () => { scheduled = null; };
    },
  },
  __farmLog: message => logs.push(message),
};
windowObject.window = windowObject;

const context = {
  window: windowObject,
  performance: { now: () => now },
  Date,
  Math,
  Number,
  String,
  Array,
  Object,
  Map,
  AbortController,
  console,
};
vm.createContext(context);
vm.runInContext(source, context, { filename: 'banubu-snore.js' });

assert.equal(typeof scheduled, 'function', 'Banubu snore runtime must register with the shared frame scheduler');
scheduled({ timestamp: now });
assert.equal(calls.length, 1, 'nighttime player inside the two-chunk gate should queue a snore');

const first = calls[0];
assert.equal(first.sourceEntity.creatureKey, 'grehlr', 'snore must reuse Grehlr voice identity');
assert.equal(first.sourceEntity.x, (entrance.col + 0.5) * TILE, 'sound X must originate at the live entrance transition, not locale anchor');
assert.equal(first.sourceEntity.y, (entrance.row + 0.5) * TILE, 'sound Y must originate at the live entrance transition, not locale anchor');
assert.notEqual(first.sourceEntity.x, (layout.localeInstances[0].x + 0.5) * TILE, 'locale anchor must never be used as the snore origin');
assert.equal(first.options.tempo, 1 / 9, 'Banubu snore must request three times the previous one-third-tempo duration');
assert.deepEqual(first.options.allowedClips, ['sfx_grunt-rattle.ogg'], 'snore must use the authored Grehlr passive chatter clip');
assert.equal(first.options.pitchSemitones, -9, 'the long snore retains the authored Grehlr chatter pitch');
assert.equal(first.options.meaning, 'chatter', 'snore remains ambient chatter for the shared voice concurrency policy');

const horizontalPx = Math.hypot(first.sourceEntity.x - player.x, first.sourceEntity.y - player.y);
assert(first.options.acousticDistancePx > horizontalPx, 'elevation must increase acoustic distance beyond flat tile distance');
assert.equal(first.options.earshotTiles, CHUNK_TILES * 10, 'snore attenuation must double with the four-chunk activation gate');

first.options.onStarted();
now = 11500;
first.options.onFinished();
const completed = windowObject.BanubuSnore.debugSnapshot();
assert.equal(completed.originSource, 'entrance transition', 'mobile diagnostics must identify the authoritative entrance origin');
assert.equal(completed.chunkDistance, 0, 'mock player and entrance begin in the same chunk');
assert.equal(Math.round(completed.lastDurationMs), 10500, 'diagnostics measure the actual rendered slowed-call duration');
assert.equal(completed.phase, 'short next', 'the second breath follows the long call immediately');
assert.equal(completed.lastPauseMs, null, 'there is no pause between the long and short snores');

now = 11501;
scheduled({ timestamp: now });
assert.equal(calls.length, 2, 'the short snore begins immediately after the long one');
assert.equal(calls[1].options.tempo, 2 / 3, 'the second snore is 50% longer than the original utterance duration');
assert.equal(calls[1].options.pitchSemitones, -7, 'the short snore remains two semitones above the long one');
calls[1].options.onStarted();
now = 14501;
calls[1].options.onFinished();
assert.equal(windowObject.BanubuSnore.debugSnapshot().lastPauseMs, 6750, 'silence lasts half the combined audible duration');
now = 21250;
scheduled({ timestamp: now });
assert.equal(calls.length, 2, 'the next pair cannot begin before the shortened silence');
now = 21251;
scheduled({ timestamp: now });
assert.equal(calls.length, 3, 'the next pair begins with a long snore after the summed pause');
assert.equal(calls[2].options.tempo, 1 / 9);

calls[2].options.onStarted();
phase = 'day';
caveAlpha = 0;
now = 28100;
calls[2].options.onFinished();
now = 28200;
scheduled({ timestamp: now });
assert.equal(calls.length, 3, 'daytime must suppress Banubu snoring outdoors');
assert.equal(entrance.target, 'banubu_cave_hidden', 'daytime must deactivate the vanished exterior cave transition');
assert.equal(windowObject.BanubuSnore.debugSnapshot().gatedEntrances, 1, 'mobile debug must identify the gated entrance');

let talking = false; // Simulates Banubu dialogue while the player is indoors.
windowObject.Combat.deps.isDialogueOpen = () => talking;
windowObject.Combat.deps.getCurrentArea = () => 'map_i_den_banubu';
player.x = 6.5 * TILE;
player.y = 6.5 * TILE;
now = 28450;
scheduled({ timestamp: now });
assert.equal(calls.length, 4, 'Banubu should snore indoors even during daytime');
assert.equal(calls[3].sourceEntity.x, 6.5 * TILE, 'indoor snoring comes from his sleeping station');
assert.equal(calls[3].sourceEntity.y, 5.5 * TILE, 'indoor snoring comes from his sleeping station');
assert.equal(calls[3].options.earshotTiles, 16, 'indoor snoring uses a room-scale earshot');
assert.equal(calls[3].options.tempo, 2 / 3, 'the 50%-longer short follow-up resumes indoors when daylight interrupted it outdoors');
talking = true;
now = 28550;
scheduled({ timestamp: now });
assert(calls[3].options.signal.aborted, 'starting dialogue must cancel a snore already in progress');
calls[3].options.onFinished(); // A stale audio completion must not turn the cancelled short snore into a pause.
assert.match(windowObject.BanubuSnore.debugSnapshot().status, /paused for dialogue/);
windowObject.Combat.deps.getCurrentArea = () => 'map_northern_cliffs';
talking = false;

phase = 'night';
caveAlpha = 1;
player.x = (96.5) * TILE; // Entrance chunk=1, player chunk=6 -> five chunks away.
now = 28850;
scheduled({ timestamp: now });
assert.equal(entrance.target, undefined, 'nightfall must restore the original cave transition target, including absent original values');
assert.equal(calls.length, 4, 'player more than four chunks away must not hear a new snore');
assert.match(windowObject.BanubuSnore.debugSnapshot().status, /outside four-chunk range/, 'debug state must explain the chunk-range suppression');
assert.equal(windowObject.BanubuSnore.debugSnapshot().maxChunkDistance, 4, 'public mobile diagnostics must report the doubled activation gate');
player.x = (80.5) * TILE; // Entrance chunk=1, player chunk=5: exactly the new four-chunk limit.
now = 29100;
scheduled({ timestamp: now });
assert.equal(calls.length, 5, 'nighttime snoring must remain audible at four chunks, after the previous two-chunk limit');
entrance.target = 'banubu_cave_hidden'; // Simulates a saved daytime transition whose undefined original target was discarded by JSON serialization.
delete entrance.__banubuVisibleTarget;
now = 29400;
scheduled({ timestamp: now });
assert.equal(entrance.target, undefined, 'a stale serialized daytime entrance must be restored on nightfall');

// Regression: the exterior gate follows cave alpha, not Fishing bands. Post-midnight/dawn (Fishing
// 'dawn') and dusk must still snore while the cave facade is visible; midday (alpha 0) must not.
calls[4].options.onStarted();
now = 40000;
calls[4].options.onFinished();
now = 40001;
scheduled({ timestamp: now });
assert.equal(calls.length, 6, 'short follow-up after the four-chunk long snore');
calls[5].options.onStarted();
now = 43001;
calls[5].options.onFinished();
phase = 'dawn'; // 06:30: Fishing says dawn, cave alpha is 0.5.
caveAlpha = 0.5;
player.x = (24.5) * TILE;
player.y = (22.5) * TILE;
now = 49902; // Past the pair pause (half of 10600 + 3000).
scheduled({ timestamp: now });
assert.equal(calls.length, 7, 'snore must be audible after midnight/at dawn while the cave is visible');
assert.equal(windowObject.BanubuSnore.debugSnapshot().night, true, 'debug night follows cave alpha, not Fishing bands');
calls[6].options.onStarted();
now = 59902;
calls[6].options.onFinished();
now = 59903;
scheduled({ timestamp: now });
assert.equal(calls.length, 8, 'short follow-up at dawn');
calls[7].options.onStarted();
now = 62903;
calls[7].options.onFinished();
phase = 'day';
caveAlpha = 0;
now = 70000;
scheduled({ timestamp: now });
assert.equal(calls.length, 8, 'midday alpha 0 suppresses the exterior snore');

assert(audioSource.includes('function animalVoiceAcousticDistancePx(c, opts = {})'), 'AudioSystem must accept an acoustic-distance override');
assert(audioSource.includes('const distance = animalVoiceAcousticDistancePx(c, opts);'), 'animal voice volume falloff must consume acoustic distance');
assert(playbackSource.includes('const MIN_TEMPO = 1 / 9;'), 'independent animal playback must permit exact one-ninth tempo');
assert(playbackSource.includes('const MAX_SHIFT_SEMITONES = 12;'), 'shared animal playback returns to the pre-snore-pitch clamp');
assert.match(playbackSource, /function\* wsolaStretchSteps\(channels, stretch, sampleRate, minimumStretch = 0\.25, maximumStretch = 9\)/, 'WSOLA must keep its original default stretch limit for Banubu and other non-combo voices');
assert(playbackSource.includes('creatureAudioSpatial?.(c, opts)'), 'processed animal playback must forward acoustic distance to spatial reverb');
assert(playbackSource.includes('let completed = false;'), 'animal voice adapter must guard terminal callbacks so renderer cleanup cannot double-complete a snore');
assert(playbackSource.includes('onError: error => complete(error)'), 'animal voice adapter must route playback errors through the single completion bridge');
assert(playbackSource.includes('onFinished: () => complete()'), 'animal voice adapter must forward successful processed playback completion to the caller');
assert(!playbackSource.includes('onFinished: release'), 'animal voice adapter must not swallow the caller onFinished callback');
assert.match(indexSource, /js\/banubu-snore\.js\?v=[^"']+/, 'game index must load a cache-versioned Banubu snore runtime');
assert(pixelProbeSource.includes('Banubu snore:'), 'Pixel Probe must expose Banubu snore diagnostics on mobile');
assert(logs.length > 0, 'runtime status changes should also reach the existing in-game audio log');

// The fixtures above hand the runtime a fake window.Combat.deps. In the real
// game those deps come from game.js's Combat.init call, which for 2+ days
// (#746 → this fix) never included zoneLayouts, so the exterior snore sat at
// "waiting for live zone layout" and was never audible outdoors.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Real deps wiring the runtime reads through window.Combat.deps.
const combatInit = gameSource.slice(gameSource.indexOf('window.Combat?.init({'), gameSource.indexOf('window.Combat?.init({') + 4000);
for (const dep of ['isDialogueOpen', 'zoneLayouts', 'zoneScenes', 'getActiveGrid', 'tileSurfaceYInArea', 'activeSurfaceYAtWorld']) {
  assert.match(combatInit, new RegExp(`\\b${dep}\\b`), `game.js Combat.init deps must provide ${dep} for BanubuSnore`);
}

console.log('Banubu night snore regression checks passed.');
