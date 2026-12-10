#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const reverbSource = fs.readFileSync(path.join(root, 'docs/js/environmental-reverb.js'), 'utf8');
const vocalSource = fs.readFileSync(path.join(root, 'docs/js/animal-vocalizations.js'), 'utf8');
const playbackSource = fs.readFileSync(path.join(root, 'docs/js/animal-voice-independent-playback.js'), 'utf8');

assert.doesNotThrow(() => new vm.Script(reverbSource), 'environmental reverb module parses');
assert.match(vocalSource, /environmental-reverb\.js/, 'animal vocal bootstrap loads environmental reverb');
assert.match(reverbSource, /parallel wet-only layer/, 'dry playback is intentionally left untouched');
assert.match(reverbSource, /\/music\\\/|\\\/bgm\\\//, 'score is excluded from world reverb routing');
assert.match(reverbSource, /ANIMAL_EXTRA_WET/, 'environmental reverb retains its animal-tail tuning');
assert.match(playbackSource, /EnvironmentalReverb\?\.connectWetNode/, 'fixed Web Audio animal playback sends directly into the map reverb bus');

let resolveWetFetch; // Delays the real wet-only decoder until native playback has moved or ended.
const wetFetch = () => new Promise(resolve => { resolveWetFetch = resolve; });
const window = {
  SCRATCHBONES_CONFIG: { game: { audio: { environmentalReverb: {} } } },
};
vm.runInNewContext(reverbSource, {
  window,
  document: undefined,
  console,
  Math,
  Number,
  String,
  Object,
  Map,
  WeakMap,
  Set,
  WeakRef,
  Promise,
  URL,
  fetch: wetFetch,
  setTimeout,
  clearTimeout,
}, { filename: 'environmental-reverb.js' });

const R = window.EnvironmentalReverb;
assert.ok(R, 'module exports EnvironmentalReverb');
const town = R.profileForArea('map_hobunji_town');
const forest = R.profileForArea('cloud-forest-wilderness');
const interior = R.profileForArea('map_i_general_store');
const temple = R.profileForArea('map_i_temple');
const basement = R.profileForArea('map_i_temple_basement');
const cavern = R.profileForArea('wilderness_cavern_01');
const tent = R.profileForArea('map_i_researchers_tent');

assert.equal(town.preset, 'outdoor');
assert.equal(forest.preset, 'forest');
assert.equal(interior.preset, 'interior');
assert.equal(temple.preset, 'temple');
assert.equal(basement.preset, 'basement');
assert.equal(cavern.preset, 'cavern');
assert.equal(tent.preset, 'tent');
assert.ok(forest.wet > town.wet, 'forest reflections are slightly stronger than open town');
assert.ok(interior.wet > forest.wet, 'ordinary rooms are wetter than forest');
assert.ok(temple.wet > interior.wet, 'large temple is more reverberant than an ordinary room');
assert.ok(basement.wet > temple.wet, 'basement is wetter than temple hall');
assert.ok(cavern.wet > basement.wet, 'cavern is the strongest built-in reverb space');
assert.ok(tent.wet < interior.wet, 'fabric tent remains relatively dry');

window.SCRATCHBONES_CONFIG.game.audio.environmentalReverb.byArea = {
  map_hobunji_town: { wet: 0.1, decayS: 1.1 },
};
const authoredTown = R.profileForArea('map_hobunji_town');
assert.equal(authoredTown.wet, 0.1, 'exact per-map authoring overrides built-in wet amount');
assert.equal(authoredTown.decayS, 1.1, 'exact per-map authoring overrides decay');

// Exercise the real wet-only asynchronous API used by the native wingflap fallback.
const graphNodes = []; // Retains the shared reverb bus and source lifetimes for assertions.
const makeNode = kind => {
  const node = { kind, connected: [], disconnects: 0,
    connect(target) { this.connected.push(target); return target; },
    disconnect() { this.disconnects++; this.connected.length = 0; } };
  graphNodes.push(node);
  return node;
};
const starts = [];
const ctx = {
  state: 'running', currentTime: 0, sampleRate: 32, destination: makeNode('destination'),
  decodeAudioData: () => Promise.resolve({ duration: 1 }),
  createGain() { return Object.assign(makeNode('gain'), { gain: { value: 1 } }); },
  createDelay() { return Object.assign(makeNode('delay'), { delayTime: { value: 0 } }); },
  createBiquadFilter() { return Object.assign(makeNode('filter'), { frequency: { value: 0 } }); },
  createConvolver() { return makeNode('convolver'); },
  createBuffer(channels, length) { return { getChannelData: () => new Float32Array(length) }; },
  createBufferSource() { return Object.assign(makeNode('source'), { playbackRate: { value: 1 },
    start(at, offset) { starts.push({ source: this, at, offset }); }, stop() { this.stopped = true; } }); },
};
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
(async () => {
  let offset = 0.1; // Native playback advances while its reflected buffer is decoding.
  const cancelled = R.playWetUrl('wing.mp3', { context: ctx, area: 'cavern', getOffsetS: () => null });
  let observedSend = null; // Assert outside the optional callback, whose errors must not interrupt sound.
  const live = R.playWetUrl('wing.mp3', { context: ctx, area: 'cavern', playbackRate: 1.25,
    extraWet: 0.05, volume: 0.5, getOffsetS: () => offset,
    onStarted(send) { observedSend = send; } });
  offset = 0.4;
  live.setVolume(0.25); // The owner can move before the real wet buffer is ready.
  resolveWetFetch({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(16)) });
  await flush();
  assert.equal(observedSend?.profile.preset, 'cavern');
  assert(observedSend.wet > 0.235, 'native reflection applies the authored distance wet boost');
  assert.equal(starts.length, 1, 'a stale native wingbeat must not start when its delayed wet decode resolves');
  assert.equal(starts[0].offset, 0.4, 'live wet source uses current rather than requested native offset');
  assert.equal(starts[0].source.playbackRate.value, 1.25, 'reflected audio retains the dry size pitch');
  assert.equal(R.debugSnapshot().activeWetSources, 1, 'stale wet handle releases itself');
  assert.equal(observedSend.send.gain.value, .25 * observedSend.wet, 'first wet sample uses the latest volume');
  live.setVolume(0);
  assert.equal(observedSend.send.gain.value, 0, 'moving out of range stops fresh wet input');
  live.setVolume(.75);
  assert.equal(observedSend.send.gain.value, .75 * observedSend.wet, 'moving back updates only the owned wet gain');
  const bus = graphNodes.find(node => node.kind === 'convolver');
  assert(bus?.buffer, 'the shared cavern impulse exists');
  live.stop();
  cancelled.stop(); // Repeated cancellation is harmless.
  assert.equal(starts[0].source.stopped, true);
  assert.equal(R.debugSnapshot().activeWetSources, 0);
  assert.equal(bus.disconnects, 0, 'stopping wet input cannot cut the shared convolver tail');
  // Even a fully decoded clip must not start if the native voice already passed its end.
  R.playWetUrl('wing.mp3', { context: ctx, getOffsetS: () => 1 });
  await flush();
  assert.equal(starts.length, 1);
  assert.equal(R.debugSnapshot().activeWetSources, 0);

  // Room switches reuse buses and impulses instead of re-running the convolver
  // FFT inside a sound call; a second context shares the impulse buffer.
  const convolvers = () => graphNodes.filter(node => node.kind === 'convolver');
  const gainNode = () => ctx.createGain();
  const before = R.debugSnapshot();
  R.connectWetNode(ctx, gainNode(), { area: 'cloud-forest-wilderness' });
  R.connectWetNode(ctx, gainNode(), { area: 'wilderness_cavern_01' });
  R.connectWetNode(ctx, gainNode(), { area: 'cloud-forest-wilderness' });
  const afterSwitches = R.debugSnapshot();
  assert.equal(afterSwitches.busBuilds - before.busBuilds, 1, 'returning to a room reuses its bus');
  assert.equal(convolvers().filter(node => node.buffer).length, convolvers().length, 'every bus got its impulse once');
  const ctx2 = { ...ctx, destination: makeNode('destination') };
  R.connectWetNode(ctx2, gainNode(), { area: 'wilderness_cavern_01' });
  const shared = convolvers().filter(node => node.buffer === bus.buffer);
  assert.equal(shared.length, 2, 'a second context reuses the cached cavern impulse buffer');
  assert.equal(R.debugSnapshot().impulseBuilds, afterSwitches.impulseBuilds, 'no new impulse for an already-built room shape');
  // Entering a new area prewarms its bus for every known context in idle time.
  const builtBeforePrewarm = R.debugSnapshot().busBuilds;
  R.setArea('map_i_temple');
  await new Promise(resolve => setTimeout(resolve, 300));
  const prewarmed = R.debugSnapshot();
  assert.equal(prewarmed.busBuilds - builtBeforePrewarm, 2, 'both contexts got the temple bus before any temple sound');
  assert.equal(prewarmed.prewarmedBuses, 2);
  R.connectWetNode(ctx, gainNode(), {});
  assert.equal(R.debugSnapshot().busBuilds, prewarmed.busBuilds, 'the first temple sound finds its prewarmed bus');
  console.log('environmental reverb checks passed, including delayed native wingflap ownership and bus reuse');
})().catch(error => { console.error(error); process.exitCode = 1; });


// An idle callback must not keep retrying a failing context ahead of a
// healthy one. Drive the exact production scheduler without wall-clock waits.
function idleFixture() {
  const pending = [], settings = {};
  const stubWindow = {
    SCRATCHBONES_CONFIG: { game: { audio: { environmentalReverb: settings } } },
    requestIdleCallback(run) { pending.push(run); },
  };
  vm.runInNewContext(reverbSource, { window: stubWindow, setTimeout, clearTimeout });
  const api = stubWindow.EnvironmentalReverb;
  const calls = [0, 0];
  let failFirst = true;
  const node = () => ({ connect(target) { return target; }, disconnect() {} });
  const fakeContext = index => ({
    state: 'running', sampleRate: 32, destination: node(),
    createGain: () => ({ ...node(), gain: {} }),
    createDelay: () => ({ ...node(), delayTime: {} }),
    createBiquadFilter: () => ({ ...node(), frequency: {} }),
    createConvolver() { calls[index]++; if (index === 0 && failFirst) throw Error('fixture convolver failure'); return node(); },
    createBuffer(channels, length) { return { getChannelData: () => new Float32Array(length) }; },
  });
  const first = fakeContext(0), second = fakeContext(1);
  api.registerContext(first);
  api.registerContext(second);
  api.setArea('map_i_temple');
  return { pending, settings, calls, api, first, node, recover() { failFirst = false; } };
}
const idle = idleFixture();
assert.equal(idle.pending.length, 1, 'room transition coalesces registrations');
idle.pending.shift()();
assert.deepEqual(idle.calls, [1, 0], 'a failed build still consumes one idle slice');
assert.equal(idle.pending.length, 1, 'later context still gets its own slice');
idle.pending.shift()();
assert.deepEqual(idle.calls, [1, 1], 'failed context does not starve the healthy one');
assert.equal(idle.pending.length, 0, 'no recurring failure left queued');
assert.equal(idle.api.debugSnapshot().prewarmedBuses, 1);
idle.recover();
assert(idle.api.connectWetNode(idle.first, idle.node(), { area: 'map_i_temple' }), 'on-demand wet send can still recover');
idle.api.setArea('map_i_temple_basement');
idle.pending.shift()();
idle.pending.shift()();
assert.deepEqual(idle.calls, [3, 2], 'a fresh area permits idle prewarming both contexts again');
assert.equal(idle.pending.length, 0);
const disabled = idleFixture();
disabled.settings.enabled = false;
disabled.pending.shift()();
assert.deepEqual(disabled.calls, [0, 0], 'disabling after queueing suppresses idle builds');
assert.equal(disabled.pending.length, 0);
