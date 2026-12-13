'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Worker: NodeWorker } = require('node:worker_threads');

const source = fs.readFileSync('docs/js/animal-voice-independent-playback.js', 'utf8')
  .replace('window.AnimalVoiceIndependentPlayback = {', 'window.testDsp = { processConstantAxes, processConstantAxesOffThread, renderBufferFor }; window.AnimalVoiceIndependentPlayback = {'); // Expose DSP only in the harness.
const workers = []; // Terminated even when an assertion fails.
const blobs = new Map(); // Browser Blob URLs resolved by the Node worker adapter.
let timerYields = 0; // Worker rendering must not wait on main-thread timer slices.
class TestBlob {
  constructor(parts) { this.code = parts.join(''); }
}
class TestURL extends URL {
  static createObjectURL(blob) { const key = `blob:test-${blobs.size}`; blobs.set(key, blob.code); return key; }
  static revokeObjectURL(key) { blobs.delete(key); }
}
class TestWorker {
  constructor(url) {
    this.worker = new NodeWorker(`const { parentPort } = require('node:worker_threads');
      global.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
      ${blobs.get(url)}
      parentPort.on('message', data => self.onmessage({ data }));`, { eval: true });
    workers.push(this.worker);
    this.worker.on('message', data => this.onmessage?.({ data }));
    this.worker.on('error', error => this.onerror?.({ message: error.message, preventDefault() {} }));
  }
  postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
  terminate() { return this.worker.terminate(); }
}
function buffer(channels, length, sampleRate) {
  const data = Array.from({ length: channels }, () => new Float32Array(length)); // AudioBuffer storage must remain intact after transfer.
  return { numberOfChannels: channels, length, sampleRate, duration: length / sampleRate,
    getChannelData: index => data[index], copyToChannel: (samples, index) => data[index].set(samples) };
}
function sandbox(Worker = TestWorker) {
  const scope = { console, URL: TestURL, Blob: TestBlob, Worker, performance,
    location: { href: 'https://example.test/', pathname: '/' },
    setTimeout(fn, ms) { timerYields++; return setTimeout(fn, ms); }, clearTimeout,
    addEventListener() {}, document: { addEventListener() {} } }; // Minimal browser host for the shipped module.
  scope.window = scope;
  vm.runInNewContext(source, scope);
  return scope;
}
(async () => {
  const scope = sandbox(); // Runs production worker generation, message handling, transfers, and DSP.
  const input = buffer(2, 12000, 44100); // Stereo signal exercises correlations and independent channel envelopes.
  for (let channel = 0; channel < 2; channel++) {
    for (let index = 0; index < input.length; index++) input.getChannelData(channel)[index] = Math.sin(index * (0.027 + channel * 0.009)) * 0.6;
  }
  const cases = [[0.7, -5], [1.6, 7], [1, 0], [24, -3]]; // Stretch, compress, unity, and opt-in fast combo playback must agree between worker and cooperative paths.
  await Promise.all(cases.map(async ([tempo, pitch]) => {
    const renderOpts = { tailPadS: 0, ...(tempo === 24 ? { minimumStretch: 1 / 256 } : {}) }; // Fast skeleton combo explicitly opts in; other voices retain the old DSP limit.
    const expected = scope.testDsp.processConstantAxes(input, tempo, pitch, 64, 24, renderOpts); // Synchronous reference.
    const actual = await scope.testDsp.processConstantAxesOffThread(input, tempo, pitch, renderOpts);
    for (let channel = 0; channel < 2; channel++) assert.deepEqual(Array.from(actual[channel]), Array.from(expected[channel]));
  }));
  assert.equal(timerYields, 0, 'worker jobs must not incur nested timer startup delays');
  assert.equal(input.getChannelData(0).length, 12000, 'transfer must preserve the cached decoded source');
  assert.equal(scope.AnimalVoiceIndependentPlayback.debugSnapshot().chargeRendering.worker.completed, 4);
  const extendedOpts = {tailPadS:0,pitchSemitones:27,pitchMaxSemitones:30,tempo:.25}; // Exercise the new worker-generated filter and stretch cap on both channels.
  const extended = await scope.AnimalVoiceIndependentPlayback.renderDecodedIndependentBuffer(input,{createBuffer:buffer},extendedOpts);
  const extendedReference = scope.testDsp.processConstantAxes(input,.25,27,64,30,extendedOpts);
  assert.equal(extended.buffer.sampleRate,11025);
  assert(Math.abs(extended.durationS-input.duration/.25)<.001);
  for(let channel=0;channel<2;channel++) assert.deepEqual(Array.from(extended.buffer.getChannelData(channel)),Array.from(extendedReference[channel]));
  const context = { createBuffer: buffer }; // Exercise production cache around the worker.
  const cached = await scope.testDsp.renderBufferFor('cached.wav', input, context, 1, 2);
  assert.equal(await scope.testDsp.renderBufferFor('cached.wav', input, context, 1, 2), cached);
  assert.equal(scope.AnimalVoiceIndependentPlayback.debugSnapshot().chargeRendering.worker.completed, 6);

  const blocked = sandbox(class { constructor() { throw new Error('CSP blocked worker'); } }); // Restricted browsers must retain correct audio.
  const fallback = await blocked.testDsp.processConstantAxesOffThread(input, 1, 0, {});
  assert.deepEqual(Array.from(fallback[0]), Array.from(blocked.testDsp.processConstantAxes(input, 1, 0)[0]));
  assert.equal(blocked.AnimalVoiceIndependentPlayback.debugSnapshot().chargeRendering.worker.failed, true);
  const extendedFallback=await blocked.AnimalVoiceIndependentPlayback.renderDecodedIndependentBuffer(input,{createBuffer:buffer},extendedOpts);
  assert.equal(extendedFallback.buffer.sampleRate,extended.buffer.sampleRate);
  for(let channel=0;channel<2;channel++)assert.deepEqual(Array.from(extendedFallback.buffer.getChannelData(channel)),Array.from(extended.buffer.getChannelData(channel)));

  const crashed = sandbox(class { // Asynchronous worker failures must settle pending jobs and use the fallback.
    postMessage() { queueMicrotask(() => this.onerror({ message: 'crashed', preventDefault() {} })); }
    terminate() {}
  });
  const recovered = await crashed.testDsp.processConstantAxesOffThread(input, 1, 0, {});
  assert.deepEqual(Array.from(recovered[0]), Array.from(fallback[0]));
  console.log('Voice worker preserves exact stereo DSP, avoids timer delays, retains decoded sources/cache, and recovers from blocked/crashed workers.');
})().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => Promise.all(workers.map(worker => worker.terminate())));
