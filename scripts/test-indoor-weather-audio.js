#!/usr/bin/env node
'use strict';

// Mocks the real game's browser audio transport to regression-test rain, wind,
// thunder, doorway transitions and mobile-safe fallbacks in Node.
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const musicSource = read('docs/js/music-system.js');
const audioSource = read('docs/js/audio-system.js');
const weatherSource = read('docs/js/weather-fx.js');

const check = (condition, message) => { if (!condition) throw new Error(message); };
let area = 'farm'; // Changes to a real building, returns outdoors, then visits an unrelated mine.
let audioContextState = 'running'; // Models successful Web Audio and mobile suspended-context playback.
let now = 0; // Advances the original volume-fade calculations without a real game loop.
let mediaCaptures = 0; // Counts weather media-source captures to catch duplicate routing.
const filters = []; // Records low-pass filter targets during building transitions.
const sounds = []; // Stores the actual mocked HTMLAudioElement volume targets.
const captured = new WeakSet(); // A Web Audio source cannot be created twice for one audio element.
class MockAudio {
  constructor(src) { if (src) this.src = src; this.volume = 1; this.paused = true; sounds.push(this); }
  set src(value) { this._src = value; this.corsAtRequest = this.crossOrigin; }
  get src() { return this._src; }
  addEventListener() {}
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
}
const graph = {
  currentTime: 1, destination: {},
  get state() { return audioContextState; },
  resume() { return Promise.resolve(); },
  createMediaElementSource(audio) {
    check(!captured.has(audio), 'each HTML weather loop is captured only once');
    captured.add(audio); mediaCaptures++;
    // CDN redirects are silent in Web Audio unless the original request used CORS.
    audio.webAudioSilent = audio.corsAtRequest !== 'anonymous';
    return { connect(next) { return next; } };
  },
  createGain() { return { gain: { value: 1 }, connect(next) { return next; } }; },
  createBiquadFilter() {
    const filter = {
      frequency: { value: 0, cancelScheduledValues() {}, setTargetAtTime(v) { this.value = v; } },
      Q: { value: 0 },
      connect(next) { return next; },
    };
    filters.push(filter);
    return filter;
  },
};
const cfg = { enabled: true, rainVolume: 1, bgs: {
  birds: 'birds.mp3', nightbugs: 'bugs.mp3',
  wind1: 'wind1.mp3', wind2: 'wind2.mp3',
  gentlerain: 'gentle.mp3', midrain: 'mid.mp3', heavyrain: 'heavy.mp3',
} }; // Uses the game's ordinary config shape, with real authored fallback volume values.
const musicWindow = { __hobunjiGameStarted: true, _footstepAudioCtx: graph,
  AudioSystem: { gameAudioConfig: () => cfg }, addEventListener() {} };
const document = { baseURI: 'https://hobunji.test/', addEventListener() {} };
class MockURL { constructor(src, base) { this.href = base + src; } }
let autoClock = true; // Existing integration assertions advance automatically; the throttle test uses an explicit frame clock.
const performance = { now: () => autoClock ? (now += 250) : now };
const music = new Function('window','document','Audio','performance','URL',
  musicSource + '\nreturn window.Music;')(musicWindow,document,MockAudio,performance,MockURL);
const deps = { getCurrentArea: () => area, _isZoneArea: x => x === 'wild',
  _isBuildingArea: x => x === 'map_i_farmhouse', getHour: () => 12,
  calendar: { isRaining: true, rainStrength: 3 },
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)), debugLog() {} };
music.init(deps);
music.updateExteriorBgs();
music.updateRainAudio();
let mix = music.getWeatherAudioDebugState();
check(mix.loops.rainheavy.target === 0.65, 'outdoor rain intensity unchanged');
check(mix.loops.wind2.target > 0 && !mix.loops.wind2.filtered, 'outdoor wind is full fidelity');
area = 'map_i_farmhouse';
music.updateExteriorBgs();
music.updateRainAudio();
mix = music.getWeatherAudioDebugState();
check(mix.indoors && mix.cutoffHz === 780, 'building receives indoor acoustic profile');
check(Math.abs(mix.loops.rainheavy.target - 0.325) < 1e-9, 'heavy rain stays audible at 50% indoors');
check(mix.loops.wind1.target > 0 && mix.loops.wind2.target > 0, 'both weather winds audible indoors');
check(mix.loops.rainheavy.filtered && mix.loops.wind2.filtered, 'rain and wind are low-pass filtered');
check(filters.length === 5, 'all five weather layers have filters');
check(['raingentle', 'rainmid', 'rainheavy'].every(id => mix.loops[id].cutoffHz === 3200),
  'every rain recording preserves raindrop detail indoors');
check(['wind1', 'wind2'].every(id => mix.loops[id].cutoffHz === 780), 'wind retains deeper indoor muffling');
check(mix.loops.rainheavy.target > mix.loops.wind1.target + mix.loops.wind2.target,
  'indoor storm rain remains above the combined wind targets');
const weatherSounds = sounds.filter(s => captured.has(s)); // Checks browser-style CORS silencing, not just mixer targets.
check(weatherSounds.every(s => !s.webAudioSilent), 'filtered weather must request CORS before assigning its URL');
const birds = sounds.find(s => s.src.includes('birds')); // Confirms non-weather wildlife does not leak into a building.
check(birds._bgsTargetVolume === 0, 'birds remain silent indoors');
const count = mediaCaptures; // Used to verify filter nodes are reused after entering the building again.
area = 'farm';
music.updateExteriorBgs();
music.updateRainAudio();
check(filters.every(f => f.frequency.value === 18000), 'outdoor transition restores bright weather');
check(music.getWeatherAudioDebugState().loops.rainheavy.target === 0.65, 'outdoor volume recovers');
check(weatherSounds.every(s => !s.webAudioSilent), 'returning outdoors retains audible weather sources');
area = 'map_i_farmhouse';
music.updateExteriorBgs();
music.updateRainAudio();
check(mediaCaptures === count, 'no duplicate MediaElementAudioSourceNode on reentry');
deps.calendar.isRaining = false;
music.updateRainAudio();
check(music.getWeatherAudioDebugState().loops.rainheavy.target === 0, 'dry weather fades rain indoors');
area = 'mine';
deps.calendar.isRaining = true;
music.updateExteriorBgs();
music.updateRainAudio();
check(music.getWeatherAudioDebugState().loops.rainheavy.target === 0, 'unrelated mines stay dry');
check(music.getWeatherAudioDebugState().loops.wind2.target === 0, 'weather does not leak into mines');
const sfxBody = audioSource.slice(audioSource.indexOf('  function playSfxAudioElement('),
  audioSource.indexOf('\n  function playObjectSfx(')); // Executes the production filtered one-shot function.
const sfx = new Function('window',sfxBody+'\nreturn playSfxAudioElement;')({
  AudioContext: class { constructor() { return graph; } }, _footstepAudioCtx: graph,
});
audioContextState = 'running';
const thunder = new MockAudio('thunder.mp3');
sfx(thunder, 0.288, 1, 780);
check(!thunder.paused && filters.at(-1).frequency.value === 780, 'one-shot thunder is filtered and plays');
const normalSfx = new MockAudio('ordinary.mp3');
sfx(normalSfx, 0.5, 1);
check(normalSfx.volume === 0.5 && filters.length === 6, 'non-weather SFX retain direct playback');
audioContextState = 'suspended';
const fallback = new MockAudio('fallback.mp3');
sfx(fallback, 0.288, 1, 780);
check(!fallback.paused && fallback.volume === 0.288 && filters.length === 6, 'suspended audio context uses audible direct fallback');
const thunderBody = weatherSource.slice(weatherSource.indexOf('  function playThunderSfx()'),
  weatherSource.indexOf('  let debugWeatherOverride = null;')); // Executes the actual weather-system thunder routing.
const thunderCalls = []; // Records object-SFX parameters passed from weather to the shared player.
const thunderWindow = { Music: music, AudioSystem: { playObjectSfx: (...args) => thunderCalls.push(args) } };
const weatherThunder = new Function('window','deps','THUNDER_SFX','Audio','thunderPreload',
  thunderBody+'\nreturn playThunderSfx;')(thunderWindow,deps,{url:'thunder.mp3',volume:0.9},MockAudio,null);
area = 'map_i_farmhouse';
weatherThunder();
check(thunderCalls[0][0].lowpassHz === 780 && thunderCalls[0][1] === 0.32, 'indoor thunder is muffled');
area = 'farm';
weatherThunder();
check(thunderCalls[1][0].lowpassHz === undefined && thunderCalls[1][1] === 1, 'outdoor thunder stays unchanged');

// Web Audio setup can fail AFTER createMediaElementSource has permanently
// captured a recording; retrying that capture each frame throws forever.
const priorCreateFilter = graph.createBiquadFilter; // Restores the shared mock graph after the isolated failure scenario.
let failedFilterRequests = 0; // Counts DSP setup attempts in the simulated unsupported browser.
graph.createBiquadFilter = () => { failedFilterRequests++; throw new Error('filter construction disabled'); };
area = 'map_i_farmhouse';
audioContextState = 'running';
const brokenWindow = { __hobunjiGameStarted: true, _footstepAudioCtx: graph,
  AudioSystem: { gameAudioConfig: () => cfg }, addEventListener() {} }; // Builds a separate real Music instance for fallback tests.
const brokenMusic = new Function('window','document','Audio','performance','URL',
  musicSource + '\nreturn window.Music;')(brokenWindow,document,MockAudio,performance,MockURL);
brokenMusic.init(deps);
brokenMusic.updateExteriorBgs();
brokenMusic.updateRainAudio();
const failedCaptures = mediaCaptures; // Freezes the captured-source count after the first failure for all five weather loops.
check(failedFilterRequests === 5, 'failed filtering occurs at most once per weather layer');
check(brokenMusic.getWeatherAudioDebugState().loops.rainheavy.filterFallback === true,
  'mobile diagnostic reports the unfiltered audible fallback');
check(brokenMusic.getWeatherAudioDebugState().loops.rainheavy.filtered === false,
  'broken filter is not falsely reported as working');
check(brokenMusic.getWeatherAudioDebugState().loops.rainheavy.target > 0,
  'filter failure does not mute indoor precipitation');
brokenMusic.updateExteriorBgs();
brokenMusic.updateRainAudio();
check(mediaCaptures === failedCaptures && failedFilterRequests === 5,
  'subsequent weather ticks do not retry permanently captured recordings');
graph.createBiquadFilter = priorCreateFilter;
console.log('Indoor weather audio tests passed:', { weatherFilters: count, indoorHeavyRain: 0.325, mediaCaptures });

// The same regional route applies to caves, ordinary structures and nested rooms.
let weatherRegion = 'map_western_slope'; // Simulates the exterior retained by building entry.
deps.getWeatherExteriorArea = () => weatherRegion;
area = 'map_i_slope_cave';
deps._isBuildingArea = id => id.startsWith('map_i_');
deps.calendar.rainStrength = 0.5;
for (const interior of ['map_i_slope_cave', 'map_i_slope_house', 'map_i_slope_nested_room']) {
  area = interior;
  music.updateExteriorBgs(); music.updateRainAudio();
  const slopeMix = music.getWeatherAudioDebugState(); // Actual mixer targets, independent of sound-element fade progress.
  check(slopeMix.indoors && slopeMix.precipitation === 'blizzard', 'slope interiors inherit blizzard weather');
  check(slopeMix.loops.rainheavy.target === 0 && slopeMix.loops.raingentle.target === 0 && slopeMix.loops.rainmid.target === 0, 'no liquid rain inside slope structures');
  check(Math.abs(slopeMix.loops.wind1.target - 0.20 * slopeMix.volumeScale) < 1e-9, 'blizzard uses full-strength wind with indoor attenuation');
  check(slopeMix.loops.wind1.filtered && slopeMix.loops.wind2.filtered, 'blizzard wind stays muffled indoors');
}
weatherRegion = 'map_northern_cliffs';
music.updateRainAudio();
check(music.getWeatherAudioDebugState().loops.raingentle.target > 0, 'leaving the slope restores ordinary interior rain');
weatherRegion = 'map_western_slope'; deps.calendar.isRaining = false;
music.updateExteriorBgs(); music.updateRainAudio();
check(music.getWeatherAudioDebugState().loops.wind1.target === 0, 'dry slope weather stops storm wind');
console.log('Western Slope interior weather routing passed.');

// A supplied area must resolve itself, even when the player is in another region.
area = 'map_i_slope_house';
weatherRegion = 'map_western_slope';
check(music.weatherRegionForArea('town') === 'town', 'current interior cannot override an explicitly queried exterior');
check(music.weatherRegionForArea('map_northern_cliffs') === 'map_northern_cliffs', 'explicit wilderness regions remain independent of current location');
musicWindow.WildlifeSpawn = { denCavernZoneOf: id => id === 'map_i_northern_cave' ? 'map_northern_cliffs' : null };
check(music.weatherRegionForArea('map_i_northern_cave') === 'map_northern_cliffs', 'registered cave parent wins over the current building return point');
check(music.weatherRegionForArea() === 'map_western_slope', 'omitted area queries the current scene');
const regionalCalendar = Object.freeze({ isRaining: true, rainStrength: 0.5 }); // Weather rendering must never rewrite the shared calendar to route audio.
deps.calendar = regionalCalendar;
music.updateExteriorBgs(); music.updateRainAudio();
check(regionalCalendar.isRaining && regionalCalendar.rainStrength === 0.5, 'native blizzard mixer uses read-only calendar state');
console.log('Area-specific weather lookups and read-only calendar routing passed.');


// The real wind authority, not precipitation, now drives both existing wind SFX recordings.
const windWindow = { WeatherFX: { getProjection: () => ({ calendar: deps.calendar }) } }; // Mocks the normal WeatherFX calendar dependency for this isolated audio runtime.
new Function('window', 'performance', read('docs/js/weather-wind.js'))(windWindow, performance);
musicWindow.WeatherWind = windWindow.WeatherWind;
deps.calendar = { isRaining: false, rainStrength: 0 };
deps._isZoneArea = id => ['wild', 'map_western_slope', 'map_northern_cliffs', 'map_southern_cloud_forest'].includes(id);
area = 'map_western_slope';
music.updateExteriorBgs();
let drySlopeMix = music.getWeatherAudioDebugState(); // Captures actual BGS target volumes with no snow falling.
check(drySlopeMix.wind.strength > 0.5, 'dry Western Slope reports strong katabatic wind');
check(drySlopeMix.loops.wind1.target > 0 && drySlopeMix.loops.wind2.target > 0,
  'both authored wind SFX recordings play during clear highland weather');
const drySlopeWind = drySlopeMix.loops.wind1.target + drySlopeMix.loops.wind2.target; // Benchmarks the outdoor wind mix before sheltering.

area = 'map_northern_cliffs';
music.updateExteriorBgs();
const dryNorthMix = music.getWeatherAudioDebugState(); // Confirms the second funnel region without requiring precipitation.
check(dryNorthMix.wind.strength > 0.6 && dryNorthMix.loops.wind1.target > 0,
  'Northern Cliffs also have persistent strong wind and its SFX');

area = 'map_southern_cloud_forest';
music.updateExteriorBgs();
const forestWindMix = music.getWeatherAudioDebugState();
check(forestWindMix.loops.wind1.target === 0 && forestWindMix.loops.wind2.target < drySlopeWind,
  'sheltered Cloud Forest remains substantially quieter than the highlands');

area = 'map_i_slope_house';
weatherRegion = 'map_western_slope';
music.updateExteriorBgs();
const indoorWindMix = music.getWeatherAudioDebugState();
check(indoorWindMix.indoors && indoorWindMix.wind.strength > 0.5,
  'slope interiors inherit regional wind, not generic interior wind');
check(indoorWindMix.loops.wind1.target > 0 && indoorWindMix.loops.wind1.filtered,
  'dry katabatic wind stays audible but muffled through an interior wall');
check(indoorWindMix.loops.wind1.target < drySlopeMix.loops.wind1.target,
  'indoors attenuates the same outdoor wind recording');

deps.calendar = { isRaining: true, rainStrength: 3 };
area = 'map_western_slope';
music.updateExteriorBgs();
check(music.getWeatherAudioDebugState().wind.strength === 1,
  'a proper blizzard raises wind SFX to the normalized cap without new audio loops');
check(music.getWeatherAudioDebugState().loops.wind1.target === 0.20,
  'blizzard reaches the full authored strong-wind volume');
// BGS mixer runs every frame; diagnostics must not build seven verbose
// state strings each frame when their existing throttle will discard them.
let audioReadyReads = 0; // Counts evaluation of the costly debug-only ready-state label.
Object.defineProperty(MockAudio.prototype, 'readyState', {
  configurable: true, get() { audioReadyReads++; return 4; },
});
const startReadyReads = audioReadyReads; // Separates this performance check from earlier mobile diagnostic snapshots.
for (let frame = 0; frame < 20; frame++) music.updateExteriorBgs();
check(audioReadyReads - startReadyReads < 50,
  'weather mixing skips most debug-only readiness inspections between five-second trace samples');

console.log('Regional wind SFX passed: dry katabatic wind, sheltered zones, indoor filtering and blizzards.');


// The real mixer must shift pitch in both directions without creating any
// additional media elements, changing normal volumes or bypassing shelter.
area = 'map_western_slope';
deps.calendar = { isRaining: true, rainStrength: 3 };
const beforeWindVoices = sounds.length; // Existing wind loops must be reused.
const beforeWindCaptures = mediaCaptures; // No new audio graph for Doppler.
function measureWindPasses() {
  let min = 1, max = 1, minTarget = Infinity, maxTarget = 0; // Measures the actual transport and mixer across multiple gusts.
  for (let i = 0; i < 90; i++) {
    music.updateExteriorBgs();
    const loop = music.getWeatherAudioDebugState().loops.wind1;
    min = Math.min(min, loop.dopplerRate); max = Math.max(max, loop.dopplerRate);
    minTarget = Math.min(minTarget, loop.target); maxTarget = Math.max(maxTarget, loop.target);
  }
  return { min, max, minTarget, maxTarget };
}
const ordinaryPass = measureWindPasses();
check(ordinaryPass.min < 0.99 && ordinaryPass.max > 1.01, 'ordinary wind approaches and recedes audibly');
check(ordinaryPass.minTarget === 0.2 && ordinaryPass.maxTarget === 0.2, 'ordinary blizzard keeps its authored gain');
const windRecording = sounds.find(s => s.src.includes('wind1.mp3')); // Original authored recording, not a new audio source.
check(windRecording.preservesPitch === false && windRecording.webkitPreservesPitch === false, 'media pitch correction is disabled for Doppler');
musicWindow.TothalBlizzard = windWindow.TothalBlizzard = { stormIntensityFor: id => id === 'map_western_slope' ? 1 : 0 };
deps.calendar = { isRaining: false, rainStrength: 0 };
const shiftPass = measureWindPasses();
check(shiftPass.min < ordinaryPass.min - 0.08 && shiftPass.max > ordinaryPass.max + 0.08, 'Tothal gusts have much wider pitch sweeps');
check(shiftPass.minTarget > ordinaryPass.maxTarget && shiftPass.maxTarget > shiftPass.minTarget + 0.04, 'shift roars above ordinary wind with rolling gain surges');
check(shiftPass.min >= 0.65 && shiftPass.max <= 1.55, 'storm transport rates stay bounded');
check(sounds.find(s => s.src.includes('birds.mp3'))._bgsTargetVolume === 0, 'peak shift silences ambient birds');
area = 'map_i_slope_house';
weatherRegion = 'map_western_slope';
const shelteredPass = measureWindPasses();
check(shelteredPass.min > shiftPass.min && shelteredPass.max < shiftPass.max, 'indoor Doppler is attenuated');
check(shelteredPass.maxTarget < shiftPass.minTarget, 'the existing wall attenuation still applies');
check(sounds.length === beforeWindVoices && mediaCaptures === beforeWindCaptures, 'Doppler reuses existing media and filter graph');
area = 'mine';
music.updateExteriorBgs();
check(music.getWeatherAudioDebugState().loops.wind1.dopplerRate === 1, 'unrelated mine resets wind pitch');
check(music.getWeatherAudioDebugState().loops.wind1.target === 0, 'unrelated mine gets no shift audio');
delete musicWindow.TothalBlizzard;
delete windWindow.TothalBlizzard;
console.log('Wind Doppler tests passed: approaching/receding gusts, bounded shift surges, shelter, and zero new voices.');


// Use a real fixed frame timestamp rather than incrementing on every now() call.
area = 'map_western_slope';
autoClock = false;
const secondWindRecording = sounds.find(s => s.src.includes('wind2.mp3')); // Other existing loop must continue working if one transport fails.
const frameStart = now += 100; // Starts a fresh Doppler sample.
music.updateExteriorBgs();
let evaluations = 0, lastSample = windRecording._windDopplerAt; // Counts actual accepted oscillator samples, not unrelated debug reads.
for (let i = 1; i <= 120; i++) {
  now = frameStart + i * (1000 / 120);
  music.updateExteriorBgs();
  if (windRecording._windDopplerAt !== lastSample) {
    check(windRecording._windDopplerAt - lastSample >= 50, 'no wind sample less than 50ms after the last');
    lastSample = windRecording._windDopplerAt;
    evaluations++;
  }
}
check(evaluations >= 16 && evaluations <= 20, '120 FPS still evaluates at most 20 Doppler samples per second');
const liveWindOwner = musicWindow.WeatherWind; // Simulates a cached/partial startup with the shift owner available but no wind module.
delete musicWindow.WeatherWind;
musicWindow.TothalBlizzard = { stormIntensityFor: id => id === 'map_western_slope' ? 1 : 0 };
now += 100;
music.updateExteriorBgs();
check(music.getWeatherAudioDebugState().loops.wind1.target > 0.2, 'dry shift remains audible without shared wind owner');
musicWindow.WeatherWind = liveWindOwner;
windWindow.TothalBlizzard = musicWindow.TothalBlizzard;
let failedRateWrites = 0, fallbackRate = windRecording.playbackRate; // Simulates browsers that reject non-neutral playback rates.
Object.defineProperty(windRecording, 'playbackRate', {
  configurable: true, get: () => fallbackRate,
  set(value) {
    if (value !== 1) { failedRateWrites++; throw new Error('unsupported playback rate'); }
    fallbackRate = value;
  },
});
for (let i = 0; i < 90; i++) { now += 100; music.updateExteriorBgs(); }
let fallbackMix = music.getWeatherAudioDebugState();
check(failedRateWrites === 1 && fallbackRate === 1, 'unsupported media rate resets once without repeated exceptions');
check(fallbackMix.loops.wind1.dopplerFallback && fallbackMix.loops.wind1.target > 0.2, 'failed Doppler keeps wind gain and audio active');
check(!fallbackMix.loops.wind2.dopplerFallback && secondWindRecording._windDopplerConfigured, 'other wind transport is independent');
area = 'mine';
now += 100; music.updateExteriorBgs();
const neutralAt = windRecording._windDopplerAt; // Silent weather must not run the gust oscillator.
for (let i = 0; i < 20; i++) { now += 100; music.updateExteriorBgs(); }
check(windRecording._windDopplerAt === neutralAt && windRecording._windDopplerGain === 1, 'silent wind stops sampling and resets gain');
delete musicWindow.TothalBlizzard; delete windWindow.TothalBlizzard;
console.log('Wind Doppler high-FPS throttle, missing-owner fallback and unsupported transport tests passed.');

// Execute the exact visual scalar functions in isolation: no GPU or geometry is needed.
const fogSource = read('docs/js/cloud-forest-fog.js'); // Production fog functions, not duplicated formulae.
const scalarSource = fogSource.slice(fogSource.indexOf('  function snowMistDriftScale('), fogSource.indexOf('  function update(dt)'));
const mist = new Function(scalarSource + '\nreturn {snowMistDriftScale,snowMistOpacityBoost};')();
check(mist.snowMistDriftScale(1, 3, 0, 1) === 6.5, 'normal full blizzard keeps its original drift');
check(mist.snowMistOpacityBoost(0, 1) === 1, 'ordinary mist opacity is unchanged');
check(mist.snowMistDriftScale(1, 6, 1, 1) === 15, 'peak shift accelerates snow with the shared gust');
check(mist.snowMistOpacityBoost(1, 1) === 1.85, 'peak gust amplifies opacity by 85 percent before clamping');
check(mist.snowMistOpacityBoost(0.5, 0.5) > 1 && mist.snowMistOpacityBoost(0.5, 0.5) < 1.85, 'visual intensity interpolates with the shift');
console.log('Tothal snow-mist scalar checks passed.');
