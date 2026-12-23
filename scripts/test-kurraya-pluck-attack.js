'use strict';
// Low notes are the pluck recording slowed down, so playback must start at the strike, not in the quiet lead-in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = fs.readFileSync(path.join(__dirname,'../docs/assets/minigames/lyre-performance.html'),'utf8');
const from = engine.indexOf('  const pluckAttackStarts');
const to = engine.indexOf('\n  }\n',engine.indexOf('  function validatedMarkers()',from)) + 4;
const state = {markers:{trimStart:0,loopIn:.3,loopOut:.6,trimEnd:1}};
const scope = {state,HOSTED_FLUTE_PERFORMANCE:false,clamp:(v,a,b)=>Math.max(a,Math.min(b,v))};
vm.runInNewContext(engine.slice(from,to) + '\nthis.markers = validatedMarkers;',scope);
const buffer = strikeMs => { // 1 kHz samples: faint noise, then the strike.
  const data = Float32Array.from({length:1000},(_,i) => i < strikeMs ? .03 : .9);
  return {duration:1,sampleRate:1000,getChannelData:() => data};
};
state.buffer = buffer(90);
assert.equal(scope.markers().trimStart.toFixed(3),'0.087','playback starts just before the strike');
state.markers.trimStart = .2;
assert.equal(scope.markers().trimStart,.2,'a later trim chosen in the Lab is kept');
state.markers.trimStart = .043; state.buffer = buffer(600);
assert.equal(scope.markers().trimStart,.043,'slow swells are not cut');
console.log('Kurraya pluck attack trim passed.');
