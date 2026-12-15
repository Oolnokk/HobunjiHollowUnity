// Headless regression tests for the low-frequency honeyfuzzle soundscape.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const AUDIO_FILE = 'docs/assets/audio/sfx/utterances/sfx_honeyfuzzle_buzz.m4a'; // Must exist at the runtime URL, preventing silent 404 regressions after file moves.
assert.equal(fs.existsSync(AUDIO_FILE), true, 'the referenced honeyfuzzle M4A recording exists in the repository');

let now = 1000, interval = null, fetchCount = 0, startCount = 0, stopCount = 0;
let mixLevel = 1; // Simulates the existing Master/Effects bus without multiplying gains.
let cameraReads = 0; // Checks one camera lookup per audible tick.
let cameraMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]; // Mutable camera basis for pan updates.
let settings = { enabled: true, sfxVolume: 1 }; // Mutable mix for mute/background regression tests.
let requestedAudioUrl = null; // Captures the real fetch URL so the regression verifies the actual committed asset path.
const events = {}; // Keeps gesture callbacks for autoplay-unlock checks.
const world = { area: 'map_test', player: { x: 40 * 10, y: 40 * 10 }, actors: new Set() }; // Fake 40px tiles and the active world.
const sources = []; // AudioBufferSourceNode mocks reveal restarts and pitch automation.

class Param {
  constructor(value = 0) { this.value = value; this.targets = []; }
  setTargetAtTime(value) { this.value = value; this.targets.push(value); }
}
class Node {
  connect() { return this; }
  disconnect() {}
}
class Source extends Node {
  constructor() { super(); this.playbackRate = new Param(1); sources.push(this); }
  start() { startCount++; }
  stop() { stopCount++; }
}
class Gain extends Node { constructor() { super(); this.gain = new Param(0); } }
class Panner extends Node {
  constructor() { super(); this.positionX = new Param(0); this.positionY = new Param(0); this.positionZ = new Param(0); }
}
class Context {
  constructor() { this.state = 'running'; this.destination = new Node(); }
  get currentTime() { return now / 1000; } // Advances independently of parameter writes, like a running audio context.
  createBufferSource() { return new Source(); }
  createGain() { return new Gain(); }
  createPanner() { return new Panner(); }
  createBuffer(channels, length, sampleRate) {
    const samples = new Float32Array(length);
    return { length, sampleRate, numberOfChannels: channels, duration: length / sampleRate, getChannelData: () => samples };
  }
  decodeAudioData() {
    return Promise.resolve({ sampleRate: 1000, length: 2000, numberOfChannels: 1,
      getChannelData: () => Float32Array.from({ length: 2000 }, (_, i) => Math.sin(i / 10)) });
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}
const deps = { TILE: 40, player: world.player, hostileObjects: world.actors, getCurrentArea: () => world.area,
  getCamera: () => { cameraReads++; return { matrixWorld: { elements: cameraMatrix } }; } };
const fakeHives = { zoneId: world.area, excluded: false, hives: [
  { key: 'live', col: 11, row: 10, standing: true },
  { key: 'collapsed', col: 12, row: 10, standing: false },
  { key: 'distant', col: 100, row: 10, standing: true },
] };
const windowObject = {
  Combat: { deps }, AudioContext: Context,
  AudioSystem: { gameAudioConfig: () => settings },
  HobunjiAudioMix: { categoryLevel: () => mixLevel },
  HoneyfuzzleHives: {
    census: () => { throw Error('Audio must not request expensive full hive census'); },
    forEachStandingHive: visitor => {
      if (world.area !== fakeHives.zoneId) return;
      for (const hive of fakeHives.hives) if (hive.standing) visitor(hive.key, hive.col, hive.row);
    },
  }, // Fast iterator replaces an unnecessary combat/respawn census every 350 ms.
  HoneyfuzzleHouse: { forEachAudioSource: callback => callback('farm-house', 11, 10) },
};
const context = { window: windowObject, performance: { now: () => now }, document: {
  hidden: false,
  addEventListener(type, fn) { events[type] = fn; },
  removeEventListener(type, fn) { if (events[type] === fn) delete events[type]; },
}, setInterval(fn) { interval = fn; return 1; }, clearInterval() {},
  fetch: url => { requestedAudioUrl = url; fetchCount++; return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }); },
  Math, Number, String, Map, Set, Array, Promise, Float32Array };
vm.runInNewContext(fs.readFileSync('docs/js/honeyfuzzle-audio.js', 'utf8'), context);
const audio = windowObject.HoneyfuzzleAudio;
const advance = (ms = 100) => { now += ms; interval(); };

assert.equal(audio.dopplerRate(2, 0, -4, 0, 0, 0) > 1, true, 'approaching sources pitch up');
assert.equal(audio.dopplerRate(2, 0, 4, 0, 0, 0) < 1, true, 'receding sources pitch down');
assert.equal(audio.aggression({ _territorialBehavior: { phase: 'warning' } }), 0.48);
assert.equal(audio.aggression({ _territorialBehavior: { phase: 'fight' } }), 1);
assert.equal(audio.aggression({ _hiveTucked: true, state: 'chase' }), 0);

const actor = { id: 'swarm-one', hiveKey: 'map_test:hive:live', creatureKey: 'honeyfuzzle', health: 20, x: 12 * 40, y: 10 * 40, state: 'idle' };
const dead = { id: 'dead', creatureKey: 'honeyfuzzle', health: 0, x: 11 * 40, y: 10 * 40 };
world.actors.add(actor); world.actors.add(dead);
advance(400);
assert.equal(audio.debugSnapshot().candidateCount, 2, 'standing hive + nearby wild swarm; not dead, collapsed or distant');
(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve(); // Fetch/decode are deliberately deferred off the gameplay tick.
  assert.equal(fetchCount, 1, 'one recording fetched for all emitters');
  assert.equal(requestedAudioUrl, 'assets/audio/sfx/utterances/sfx_honeyfuzzle_buzz.m4a', 'fetches the existing M4A asset in utterances without the restored suffix');
  advance(400);
  assert.equal(audio.debugSnapshot().activeVoices, 2, 'one voice per emitter');
  assert.equal(startCount, 2, 'only two reusable sources started');
  const voice = sources[1];
  const calm = voice.playbackRate.value;
  actor._territorialBehavior = { phase: 'fight' };
  actor.x -= 40 * 0.4;
  advance(100);
  assert.equal(voice.playbackRate.value > calm, true, 'aggression and approach change live playback rate');
  assert.equal(startCount, 2, 'no loop restart on pitch change');
  world.area = 'farm';
  advance(400);
  assert.equal(audio.debugSnapshot().candidateCount, 1, 'farm occupied house becomes audible');
  advance(1000);
  assert.equal(stopCount >= 2, true, 'out-of-area voices are released');
  // Stationary sources must converge without re-enqueuing identical targets.
  advance(400);
  const settled = audio.debugSnapshot();
  advance(100); advance(100);
  assert.equal(audio.debugSnapshot().automationWrites, settled.automationWrites, 'no redundant stationary parameter writes');
  assert.ok(audio.debugSnapshot().automationSkipped > settled.automationSkipped);
  const cameraBefore = cameraReads;
  cameraMatrix = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0];
  advance(100);
  assert.equal(cameraReads - cameraBefore, 1, 'one camera read per active update');
  assert.ok(audio.debugSnapshot().automationWrites > settled.automationWrites, 'camera-only rotation still updates position');
  // Muting skips scans, fades out, and never starts silent transports.
  settings.sfxVolume = 0;
  advance(100);
  const mutedScans = audio.debugSnapshot().scanCount;
  const mutedStarts = startCount;
  advance(1000);
  assert.equal(audio.debugSnapshot().scanCount, mutedScans);
  assert.equal(startCount, mutedStarts);
  assert.equal(audio.debugSnapshot().activeVoices, 0);
  settings.sfxVolume = 1;
  advance(100);
  assert.equal(audio.debugSnapshot().activeVoices, 1, 'unmute immediately rescans');

  // The player-facing effects slider is separate from gameAudioConfig.
  mixLevel = 0;
  advance(100);
  const busMutedScans = audio.debugSnapshot().scanCount;
  advance(1000);
  assert.equal(audio.debugSnapshot().scanCount, busMutedScans);
  assert.equal(audio.debugSnapshot().activeVoices, 0);
  mixLevel = 1;
  advance(100);
  assert.equal(audio.debugSnapshot().activeVoices, 1);
  // A hidden document must stop audio even when no interval callback runs.
  context.document.hidden = true;
  events.visibilitychange();
  assert.equal(audio.debugSnapshot().activeVoices, 0);
  context.document.hidden = false;
  events.visibilitychange();
  assert.equal(audio.debugSnapshot().activeVoices, 1);
  // Fast normal travel must not turn a 350ms scan into a 100ms scan.
  advance(400);
  const travelScans = audio.debugSnapshot().scanCount;
  world.player.x += 3 * 40; advance(100);
  world.player.x += 3 * 40; advance(100);
  assert.equal(audio.debugSnapshot().scanCount, travelScans);
  // Large same-map jumps invalidate the roster on the next update.
  world.player.x += 10 * 40; advance(100);
  assert.equal(audio.debugSnapshot().scanCount, travelScans + 1);
  world.player.x = 10 * 40; advance(100);
  // Crowded and rapidly changing rosters must include fading graphs in the cap.
  world.area = 'map_test';
  world.actors.clear();
  fakeHives.hives.length = 0;
  // Deliberately unsorted, with a three-way tie at the eighth slot.
  for (const i of [11, 3, 8, 1, 9, 0, 10, 4, 6, 7, 2, 5]) world.actors.add({
    id: 'a' + i, creatureKey: 'honeyfuzzle', areaId: 'map_test', health: 20,
    x: (11 + (i >= 7 && i <= 9 ? 7 : i)) * 40, y: 10 * 40, state: 'idle',
  });
  const crowdStarts = startCount;
  advance(400);
  assert.ok(startCount - crowdStarts <= 2, 'native voice creation is limited per tick');
  const secondStarts = startCount;
  advance(1000);
  assert.ok(startCount - secondStarts <= 2, 'native voice creation remains bounded after fades');
  for(let i=0;i<4;i++) advance(100);
  let snap = audio.debugSnapshot();
  assert.equal(snap.candidateCount, 12);
  assert.equal(snap.clippedByBudget, 4);
  assert.equal(snap.activeVoices, 8);
  const legacyNearest = Array.from(world.actors).sort((a, b) => Math.hypot(a.x - world.player.x, a.y - world.player.y) - Math.hypot(b.x - world.player.x, b.y - world.player.y)).slice(0, 8).map(a => 'swarm:' + a.id); // Stable full-sort reference, including ties.
  assert.deepEqual(Array.from(snap.voices, v => v.key), legacyNearest, 'bounded selection matches the original stable full sort');
  world.actors.clear();
  for (let i = 0; i < 8; i++) world.actors.add({
    id: 'b' + i, creatureKey: 'honeyfuzzle', areaId: 'map_test', health: 20,
    x: (11 + i) * 40, y: 10 * 40, state: 'idle',
  });
  const previousStarts = startCount;
  advance(1500); // A long frame stall before the first invalid tick must not truncate a newly started fade.
  snap = audio.debugSnapshot();
  assert.equal(snap.activeVoices, 8, 'fading graphs still occupy budget');
  assert.equal(startCount, previousStarts, 'new graph creation is deferred during fade');
  assert.ok(snap.budgetDeferred > 0);
  advance(1000);
  assert.equal(audio.debugSnapshot().activeVoices, 2, 'replacement starts are spread over ticks');
  advance(100); advance(100); advance(100);
  snap = audio.debugSnapshot();
  assert.equal(snap.activeVoices, 8);
  assert.equal(snap.peakVoices, 8);
  assert.ok(snap.voices.every(v => v.key.startsWith('swarm:b')));
  assert.equal(startCount - stopCount, snap.activeVoices, 'no leaked loop transports');
  // Death and missing listener cannot keep a stale buzzing transport audible.
  const dying = Array.from(world.actors)[0];
  dying.health = 0;
  advance(100);
  assert.equal(audio.debugSnapshot().voices.find(v => v.key === 'swarm:b0').gain, 0);
  deps.player = null;
  advance(100);
  assert.equal(audio.debugSnapshot().activeVoices, 0, 'invalid listener releases every graph');
  deps.player = world.player;
  advance(100);
  assert.equal(audio.debugSnapshot().activeVoices, 2, 'restored listener starts a bounded subset of living sources');
  advance(100); advance(100); advance(100);
  assert.equal(audio.debugSnapshot().activeVoices, 7, 'remaining living sources start over subsequent ticks');
  assert.ok(audio.debugSnapshot().deferredStarts > 0);
  assert.ok(audio.debugSnapshot().phases['source discovery'].calls > 0);
  assert.ok(audio.debugSnapshot().phases['new voices'].calls > 0);
  audio.silence();
  assert.equal(audio.debugSnapshot().activeVoices, 0, 'intro silence clears every active emitter');
  audio.dispose();
  assert.equal(events.visibilitychange, undefined, 'dispose removes visibility callback');
  assert.equal(startCount - stopCount, 0, 'dispose leaves no live transports');
  console.log('Honeyfuzzle spatial buzz: all regression assertions passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
