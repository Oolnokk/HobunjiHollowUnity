'use strict';
const assert = require('node:assert/strict'); // Validates independent pitch without changing stone cue duration.
const fs = require('node:fs'); // Reads the shipped sound modules rather than a reimplementation.
const vm = require('node:vm'); // Executes each browser module with controllable audio backends.
const { performance: performanceClock } = require('node:perf_hooks'); // Required by the cooperative WSOLA processing timer in the browser sandbox.

const read = file => fs.readFileSync(file, 'utf8'); // Shared source reader for production fixtures.
const audioCalls = []; // Records native voices so a playback-rate regression is observable.
class FakeAudio {
  constructor(url) { this.src = url; this.playbackRate = 1; this.volume = 1; audioCalls.push(this); }
  addEventListener() {}
  play() { this.played = true; return Promise.resolve(); }
  pause() {}
}
const independentCalls = []; // Tracks independent renderer requests and their timing options.
const soundConfig = { game: { audio: { enabled: true, sfxVolume: 0.75,
  objectSfx: { enabled: true,
    stoneActivator: { url: 'stone-activator.m4a', volume: 0.8 },
    stoneMechanism: { url: 'stone-mechanism.m4a', volume: 0.86 },
    igniteLarge: { url: 'ignition.m4a', volume: 0.85 },
  },
} } }; // Mirrors the production stone cue configuration.
const windowStub = {
  SCRATCHBONES_CONFIG: soundConfig,
  AnimalVoiceIndependentPlayback: {
    playIndependent(url, options) {
      independentCalls.push({ url, options });
      return { independentPitch: true };
    },
  },
}; // Replaces only the audio device and independent DSP invocation.
const sandbox = { window: windowStub, Audio: FakeAudio, performance: { now: () => 123 }, console }; // Runs the real AudioSystem and ruin dispatcher.
const audioSource = read('docs/js/audio-system.js');
assert(audioSource.includes('let deps = null;'), 'AudioSystem dependency field remains recognizable');
vm.runInNewContext(audioSource.replace('let deps = null;', 'let deps = { audioUrlFailed: () => false };'), sandbox, { filename: 'audio-system.js' }); // The test supplies only URL health; regular game boot uses init().
sandbox.AudioSystem = windowStub.AudioSystem;
vm.runInNewContext(read('docs/js/ruin-interaction-audio.js'), sandbox, { filename: 'ruin-interaction-audio.js' });
const stone = sandbox.RuinInteractionAudio; // Public size/pitch dispatch under test.

assert(stone.pitchFor('mechanism', null, { size: 8 }) < 1, 'larger doors should sound deeper');
assert(stone.pitchFor('mechanism', null, { size: 2 }) > 1, 'smaller doors should sound higher');
assert(stone.pitchFor('activator', null, { size: 0.41 }) > 1, 'smaller stone activators should sound higher');
stone.mechanism(null, { size: 8 });
assert.equal(independentCalls.length, 1);
assert.equal(independentCalls[0].url, 'stone-mechanism.m4a');
assert.equal(independentCalls[0].options.tempo, 1, 'mechanism size never controls speed');
assert(independentCalls[0].options.pitchSemitones < 0, 'door size should change pitch');
assert.equal(independentCalls[0].options.trimSilence, false);
assert.equal(independentCalls[0].options.tailPadS, 0);
assert.equal(independentCalls[0].options.edgeFadeS, 0);
assert.equal(independentCalls[0].options.preserveDurationOnFallback, true);
assert.equal(stone.debugSnapshot().lastTempo, 1, 'mobile report separates tempo from pitch');
assert.equal(stone.debugSnapshot().lastPitchMode, 'independent');

stone.activator(null, { size: 0.41 });
assert(independentCalls[1].options.pitchSemitones > 0, 'activator size should change pitch without speed');
stone.mechanism(null, { size: 4 });
assert.equal(independentCalls.length, 2, 'the reference-size recording needs no DSP');
assert.equal(audioCalls.at(-1).playbackRate, 1, 'neutral mechanism cue plays at original speed');

// Browsers without Web Audio still get an efficient, single native loop instead of an interval of new SFX.
const oldBrowserLoop=windowStub.AudioSystem.startObjectSfxCrossfadeLoop('stoneActivator');
assert(oldBrowserLoop,'native-only devices can play the existing push-block recording continuously');
assert.equal(oldBrowserLoop.state,'playing');
assert.equal(audioCalls.at(-1).src,'stone-activator.m4a');
assert.equal(audioCalls.at(-1).loop,true,'fallback reuses one looping audio element rather than replaying it every frame');
oldBrowserLoop.stop();
assert.equal(oldBrowserLoop.state,'stopped','stopping the plinth cancels its native audio loop');

windowStub.AnimalVoiceIndependentPlayback = null;
stone.activator(null, { size: 0.2 });
assert.equal(audioCalls.at(-1).playbackRate, 1, 'missing DSP must not speed up stone effects');
assert.equal(stone.debugSnapshot().lastPitchMode, 'neutral');

const voiceWindow = { addEventListener() {}, AudioSystem: { gameAudioConfig: () => ({ enabled: true }) } }; // Forces the independent renderer's native fallback, as on a locked/no-WebAudio device.
const voiceDocument = { addEventListener() {} };
vm.runInNewContext(read('docs/js/animal-voice-independent-playback.js'), {
  window: voiceWindow, document: voiceDocument, Audio: FakeAudio, console, performance: performanceClock, setTimeout, clearTimeout, setInterval, clearInterval,
}, { filename: 'animal-voice-independent-playback.js' });
voiceWindow.AnimalVoiceIndependentPlayback.playIndependent('stone-test.m4a', {
  tempo: 1, pitchSemitones: -7, preserveDurationOnFallback: true,
});
assert.equal(audioCalls.at(-1).playbackRate, 1, 'native fallback may lose pitch variation but never original duration');
const nativeYawn = voiceWindow.AnimalVoiceIndependentPlayback.playIndependent('breath-test.m4a', {
  tempo: 0.2, pitchSemitones: 7, preservePitchOnFallback: true,
}); // No AudioContext: the breath becomes five times as long (female 0.8 / 4), without being pitched down.
assert.equal(audioCalls.at(-1).playbackRate, 0.2, 'native fallback keeps the authored yawn duration stretch');
assert.equal(audioCalls.at(-1).preservesPitch, true, 'native fallback must not lower the yawn pitch');
assert.equal(nativeYawn.independentPitch, false, 'mobile diagnostics correctly disclose that native media cannot apply separate species pitch modulation');
voiceWindow.AnimalVoiceIndependentPlayback.playIndependent('breath-test.m4a', {
  tempo: 0.35, pitchSemitones: 7, preservePitchOnFallback: false,
}); // Legacy native media necessarily couples tempo and pitch when no special priority is requested.
assert(Math.abs(audioCalls.at(-1).playbackRate - 0.35 * Math.pow(2, 7 / 12)) < 1e-10,
  'default native fallback still couples authored tempo and pitch when no priority is requested');
const pitchedNativeYawn = voiceWindow.AnimalVoiceIndependentPlayback.playIndependent('breath-test.m4a', {
  tempo: 0.35, pitchSemitones: 7, preservePitchOnFallback: false, preferPitchShiftOnFallback: true,
}); // Yawns prefer the exact voice pitch, accepting a faster native recording when WSOLA is unavailable.
assert(Math.abs(audioCalls.at(-1).playbackRate - Math.pow(2, 7 / 12)) < 1e-10,
  'native-only yawns play at the actual requested +7-semitone voice pitch instead of being lowered by the 0.350x tempo');
assert.equal(audioCalls.at(-1).preservesPitch, false, 'native-only pitch variation must not be canceled by pitch preservation');
assert.equal(pitchedNativeYawn.independentPitch, false, 'native fallback correctly reports coupled pitch/tempo');

(async () => {
  const samples = Float32Array.from({ length: 48000 }, (_, index) => Math.sin(index * 0.12) * 0.3); // One second of test sound for actual DSP duration measurements.
  const decoded = { length: samples.length, sampleRate: 48000, numberOfChannels: 1, duration: 1, getChannelData: () => samples };
  const context = { createBuffer(channels, length, sampleRate) {
    const storage = Array.from({ length: channels }, () => new Float32Array(length)); // Represents a rendered AudioBuffer with inspectable length.
    return { length, sampleRate, duration: length / sampleRate, copyToChannel(data, i) { storage[i].set(data); }, getChannelData(i) { return storage[i]; } };
  } };
  for (const pitchSemitones of [-6, 6]) {
    const rendered = await voiceWindow.AnimalVoiceIndependentPlayback.renderDecodedIndependentBuffer(decoded, context, {
      tempo: 1, pitchSemitones, trimSilence: false, tailPadS: 0, edgeFadeS: 0,
    });
    assert(Math.abs(rendered.durationS - decoded.duration) < 0.002, 'up/down pitch should retain the one-second duration');
    assert.equal(rendered.tempo, 1);
  }
  console.log('stone audio: pitch only, neutral size, mobile diagnostics, missing DSP, native fallback and rendered duration pass');
})().catch(error => { console.error(error); process.exitCode = 1; });
