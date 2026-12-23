'use strict';
// A resume() asked for before any tap stays pending; a later tap must ask again or the instrument stays silent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = fs.readFileSync(path.join(__dirname,'../docs/assets/minigames/lyre-performance.html'),'utf8');
const from = engine.indexOf('  async function ensureAudio()');
const source = engine.slice(from,engine.indexOf('\n  }\n',from) + 4);

(async () => {
  let tapped = false;
  const waiting = [];
  const context = {state:'suspended',sampleRate:48000,resume() {
    if (!tapped) return new Promise(resolve => waiting.push(resolve)); // Browser autoplay block.
    this.state = 'running'; waiting.forEach(resolve => resolve()); return Promise.resolve();
  }};
  const scope = {state:{audioContext:context,audioPromise:null},setAudioButton(){},log(){},syncRootPad(){},setTimeout};
  vm.runInNewContext(source + '\nthis.ensure = ensureAudio;',scope);
  const early = scope.ensure(); // Before any user gesture.
  tapped = true;
  scope.ensure();
  const result = await Promise.race([early,new Promise(resolve => setTimeout(resolve,200,'stuck'))]);
  assert.notEqual(result,'stuck','a tap after a blocked request must start the audio');
  assert.equal(context.state,'running');
  console.log('Kurraya audio unlock passed.');
})().catch(error => { console.error(error); process.exit(1); });
