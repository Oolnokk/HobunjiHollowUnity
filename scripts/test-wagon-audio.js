'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const defs = require('../docs/js/vehicles/vehicle-defs.js');
const sim = require('../docs/js/vehicles/wagon-sim.js');
const audio = require('../docs/js/vehicles/wagon-audio.js');

const dt = 1 / 60;
const make = () => {
  const handles = [], impacts = [];
  global.AudioSystem = {
    startObjectSfxCrossfadeLoop(key, source) {
      const handle = { key, source, state: 'playing', stops: 0, stop() { this.state = 'stopped'; this.stops++; } };
      handles.push(handle);
      return handle;
    },
    playObjectSfxKeyAt(...args) { impacts.push(args); },
  };
  const state = sim.create(0, 0, 0, defs.wagon, defs.drafts.uumkaoii);
  const open = { blocked: () => false, onRoad: () => true, ground: () => 0 };
  const sound = audio.create('farm', 64);
  function pose(span = dt) {
    const x = state.x - Math.cos(state.wagonHeading) * state.def.hitchToAxle;
    const z = state.z - Math.sin(state.wagonHeading) * state.def.hitchToAxle;
    sound.update(state, x, z, state.lift[2].y ?? 0, span);
  }
  function frame(input = {}, env = open) {
    sim.step(state, input, env, dt);
    pose();
  }
  function run(input, count, env = open) {
    for (let i = 0; i < count; i++) frame(input, env);
  }
  pose(0);
  return { state, sound, handles, impacts, open, frame, run, pose };
};

test('wheel loop follows actual axle motion, not throttle, and uses one moving spatial emitter', () => {
  const w = make();
  w.run({}, 60);
  assert.equal(w.handles.length, 0);
  w.run({ drive: true }, 60);
  assert.equal(w.handles.length, 1);
  const h = w.handles[0], x = h.source.x;
  assert.equal(h.key, 'wagonWheels');
  assert.equal(h.source.areaId, 'farm');
  w.run({}, 60);
  assert.equal(w.handles.length, 1);
  assert.ok(h.source.x > x);
  assert.equal(h.source.x, (w.state.x - w.state.def.hitchToAxle) * 64);
  w.run({ brake: true }, 180);
  assert.equal(h.stops, 1);
  assert.equal(w.sound.debugSnapshot().loop, 'idle');
  w.run({ reverse: true }, 60);
  assert.equal(w.handles.length, 2);
  w.sound.stop();
  assert.equal(w.handles[1].stops, 1);
  w.sound.stop();
  assert.equal(w.handles[1].stops, 1);
});

test('jump silences wheels when axle leaves, landing sounds at axle once, rolling resumes', () => {
  const w = make();
  w.run({ drive: true }, 90);
  const first = w.handles[0];
  w.frame({ jump: true });
  assert.equal(first.state, 'playing', 'animal leaps before the wheels');
  let left = false;
  for (let i = 0; i < 180; i++) {
    w.frame();
    if (!w.state.lift[2].grounded) {
      left = true;
      assert.equal(w.sound.debugSnapshot().rolling, false);
      assert.equal(w.sound.debugSnapshot().loop, 'idle');
    }
  }
  assert.ok(left);
  assert.equal(w.impacts.length, 1);
  assert.equal(w.impacts[0][0], 'wagonLanding');
  assert.equal(w.impacts[0][3], 'farm');
  assert.equal(w.impacts[0][4], 0);
  assert.equal(first.stops, 1);
  assert.equal(w.handles.length, 2);
  assert.equal(w.sound.debugSnapshot().loop, 'playing');
});

test('a terrain fall also emits the impact without a jump press; parked and slopes do not', () => {
  const w = make();
  const ledge = { ...w.open, ground: x => x < 4 ? 1.5 : 0 };
  w.run({}, 30, ledge);
  w.run({ drive: true }, 240, ledge);
  assert.equal(w.state.jumps, 0);
  assert.equal(w.impacts.length, 1);
  assert.ok(w.impacts[0][1] >= 4);
  assert.equal(w.impacts[0][4], 0);
  const slope = make();
  slope.run({ drive: true }, 240, { ...slope.open, ground: x => -x * 0.02 });
  assert.equal(slope.impacts.length, 0);
  assert.equal(slope.handles.length, 1);
});

test('no wheel sound when position is unchanged despite nonzero simulated speed; stopped audio can restart', () => {
  const w = make();
  w.run({ drive: true }, 60);
  w.pose(); // Physical movement was blocked this frame.
  assert.equal(w.sound.debugSnapshot().rolling, false);
  assert.equal(w.handles[0].stops, 1);
  w.frame();
  const second = w.handles[1];
  second.stop(); // E.g. audio mixer cancels sources during loading.
  w.run({}, 60);
  assert.equal(w.handles.length, 3);
  assert.equal(w.sound.debugSnapshot().loop, 'playing');
});

test('both authored assets are registered and exist', () => {
  const config = fs.readFileSync('docs/config/scratchbones-config.js', 'utf8');
  for (const name of ['sfx_wagon_wheels.mp3', 'sfx_wagon_landing.mp3']) {
    assert.ok(config.includes(name));
    assert.ok(fs.statSync('docs/assets/audio/sfx/' + name).size > 0);
  }
});

test('shared audio engine uses one cached Web Audio loop, follows the wagon, and cancels pending loads', async () => {
  const vm = require('node:vm');
  const sources = [], panners = [], gains = [], voices = [];
  let audioTick, area = 'farm', frameId = 1; // Same browser-frame clock used by the wagon motion owner.
  const param = () => ({ value: 0, setTargetAtTime(value) { this.value = value; }, cancelScheduledValues() {} });
  const node = () => ({ connect(next) { return next; }, disconnect() {} });
  class Media {
    constructor(url) { this.url = url; this.dataset = {}; this.volume = 1; this.paused = true; }
    load() {}
    cloneNode() { return new Media(this.url); }
    addEventListener() {}
    play() { this.paused = false; voices.push(this); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  class Context {
    constructor() { this.state = 'running'; this.currentTime = 1; this.destination = {}; }
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, getChannelData: i => data[i] };
    }
    decodeAudioData() { return Promise.resolve(this.createBuffer(1, 1000, 1000)); }
    createBufferSource() {
      const source = { ...node(), start() { sources.push(this); }, stop() { this.onended?.(); } };
      return source;
    }
    createGain() { const gain = { ...node(), gain: param() }; gains.push(gain); return gain; }
    createPanner() {
      const p = { ...node(), positionX: param(), positionY: param(), positionZ: param() };
      panners.push(p);
      return p;
    }
  }
  const config = { enabled: true, sfxVolume: 1, objectSfx: {
    enabled: true, wagonWheels: { url: 'wheels.mp3', volume: 0.8, preload: true },
  } };
  const window = { AudioContext: Context, SCRATCHBONES_CONFIG: { game: { audio: config } },
    RuntimeFrameScheduler: { frameId: () => frameId, register(name, fn) { if (name === 'combat-spatial-listener') audioTick = fn; } },
  };
  const fetch = async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) });
  vm.runInNewContext(fs.readFileSync('docs/js/audio-system.js', 'utf8'), {
    window, Audio: Media, fetch, performance: { now: () => 0 }, setTimeout, clearTimeout,
  });
  const engine = window.AudioSystem;
  engine.init({ TILE: 64, player: { x: 0, y: 0, worldY: 0 }, getCurrentArea: () => area, audioUrlFailed: () => false });
  const emitter = { x: 64, y: 0, worldY: 0, areaId: area };
  const pending = engine.startObjectSfxCrossfadeLoop('wagonWheels', emitter);
  assert.equal(pending.state, 'loading');
  engine.stopWorldAudioForLoading();
  assert.equal(pending.state, 'stopped');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sources.length, 0, 'cancelled pending audio never starts after decode');

  const first = engine.startObjectSfxCrossfadeLoop('wagonWheels', emitter);
  assert.equal(first.state, 'playing');
  assert.equal(first.backend, 'baked-crossfade');
  assert.equal(sources.length, 1);
  assert.equal(sources[0].loopStart, 0.5);
  assert.equal(sources[0].loopEnd, 1);
  const gain = gains.at(-1).gain, panner = panners.at(-1);
  const near = gain.value;
  emitter.x = 64 * 6;
  audioTick({ timestamp: 100 });
  assert.equal(panner.positionX.value, 6);
  assert.ok(gain.value < near);
  config.sfxVolume = 0.3;
  audioTick({ timestamp: 200 });
  assert.ok(gain.value < 0.3);
  first.stop();
  const second = engine.startObjectSfxCrossfadeLoop('wagonWheels', emitter);
  assert.equal(sources[0].buffer, sources[1].buffer, 'reuse the preblended buffer on restart');
  area = 'town';
  audioTick({ timestamp: 300 });
  assert.equal(second.state, 'stopped');
  assert.equal(engine.objectSfxDebugSnapshot().crossfadeLoops.active, 0);
  assert.equal(voices.length, 0);

  // Execute the actual wagon controller and audio engine together. When the game
  // skips the wagon's simulation for a menu or dialogue the post-game tick still runs.
  area = 'farm';
  vm.runInNewContext(fs.readFileSync('docs/js/vehicles/wagon-audio.js', 'utf8'), { window });
  const wagon = window.WagonAudio.create(area, 64);
  const state = sim.create(0, 0, 0, defs.wagon, defs.drafts.uumkaoii);
  wagon.update(state, 0, 0, 0, 0);
  wagon.update(state, 1, 0, 0, dt);
  assert.equal(wagon.debugSnapshot().loop, 'playing');
  audioTick({ timestamp: 400 });
  assert.equal(wagon.debugSnapshot().loop, 'playing');
  frameId++;
  audioTick({ timestamp: 500 }); // No wagon.update: movement was suspended.
  assert.equal(wagon.debugSnapshot().loop, 'stopped');
  assert.equal(wagon.debugSnapshot().rolling, false);
  assert.equal(engine.objectSfxDebugSnapshot().crossfadeLoops.active, 0);
  frameId++;
  wagon.update(state, 2, 0, 0, dt);
  audioTick({ timestamp: 600 });
  assert.equal(wagon.debugSnapshot().loop, 'playing', 'resuming movement immediately restarts the wheels');
  wagon.stop();
});

test('native audio fallback follows moving-world distance and releases on area change', () => {
  const vm = require('node:vm');
  const voices = [];
  let area = 'farm', tick;
  class Media {
    constructor(url) { this.url = url; this.dataset = {}; this.volume = 1; this.paused = true; }
    load() {}
    cloneNode() { return new Media(this.url); }
    addEventListener() {}
    play() { this.paused = false; voices.push(this); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const window = { SCRATCHBONES_CONFIG: { game: { audio: {
    objectSfx: { wagonWheels: { url: 'wheels.mp3', preload: true } },
  } } }, RuntimeFrameScheduler: { register(name, fn) { if (name === 'combat-spatial-listener') tick = fn; } } };
  vm.runInNewContext(fs.readFileSync('docs/js/audio-system.js', 'utf8'), { window, Audio: Media, performance: { now: () => 0 } });
  window.AudioSystem.init({ TILE: 64, player: { x: 0, y: 0 }, getCurrentArea: () => area });
  const source = { x: 0, y: 0, areaId: area };
  const handle = window.AudioSystem.startObjectSfxCrossfadeLoop('wagonWheels', source);
  assert.equal(handle.backend, 'native-fallback');
  assert.equal(voices.length, 1);
  source.x = 64 * 12;
  tick({ timestamp: 100 });
  assert.equal(voices[0].volume, 0);
  source.x = 64;
  tick({ timestamp: 200 });
  assert.ok(voices[0].volume > 0);
  area = 'town';
  tick({ timestamp: 300 });
  assert.equal(handle.state, 'stopped');
  assert.equal(voices[0].paused, true);
});
