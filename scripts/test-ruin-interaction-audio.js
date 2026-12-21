#!/usr/bin/env node
'use strict';
// Regression: the four uploaded recordings share one pitch-scaled, edge-triggered audio adapter.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
let now=0; // Simulates successive render frames and idle intervals for deduplication.
const calls=[]; // Captures semantic SFX keys and playback-rate multipliers without needing a browser sound device.
class Vec3 {constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}}
class Bounds {
  setFromObject(object){this.size=object.worldSize;return this;}
  isEmpty(){return !this.size;}
  getSize(result){Object.assign(result,this.size);return result;}
}
const sandbox={console,Map,WeakMap,Date,Math,Number,performance:{now:()=>now},
  THREE:{Box3:Bounds,Vector3:Vec3},
  AudioSystem:{playObjectSfxKey:(key,volume,pitch)=>calls.push({key,volume,pitch})}};
sandbox.globalThis=sandbox;
sandbox.module={exports:{}};
vm.runInNewContext(read('docs/js/ruin-interaction-audio.js'),sandbox,
  {filename:'ruin-interaction-audio.js'});
const audio=sandbox.module.exports;
const stone=(span)=>({isObject3D:true,worldSize:{x:span,y:span,z:span},scale:{x:1,y:1,z:1}});
const near=(v,w)=>Math.abs(v-w)<1e-8;
const door=stone(4),smallDoor=stone(2),largeDoor=stone(8);
const block=stone(.82),smallBlock=stone(.41),largeBlock=stone(1.64);
assert(near(audio.pitchFor('mechanism',door),1),'large ruin door keeps the original recording pitch');
assert(near(audio.pitchFor('activator',block),1),'standard push block keeps the original recording pitch');
assert(audio.pitchFor('mechanism',smallDoor)>1,'smaller stone mechanisms sound higher');
assert(audio.pitchFor('mechanism',largeDoor)<1,'larger stone mechanisms sound lower');
assert(audio.pitchFor('activator',smallBlock)>1,'small stone blocks sound higher');
assert(audio.pitchFor('activator',largeBlock)<1,'large stone blocks sound lower');
assert(audio.pitchFor('mechanism',stone(.01))<=1.6,'maximum playback pitch is bounded');
assert(audio.pitchFor('mechanism',stone(300))>=.67,'minimum playback pitch is bounded');
assert(near(audio.pitchFor('mechanism',null),1),'unknown size leaves the recording untouched');
assert.equal(audio.watchMovement(door,0),false,'initial closed pose should be silent');
now+=16;
assert(audio.watchMovement(door,.2),'initial stone movement starts the mechanism sound');
assert.equal(calls.at(-1).key,'stoneMechanism');
const afterStart=calls.length;
assert(!audio.watchMovement(door,.2),'a second frame reader at the same pose must stay silent');
now+=16;
assert(!audio.watchMovement(door,.5),'one continuous opening has one sound');
now+=16;
assert(!audio.watchMovement(door,.5),'a stationary sample within 150ms must preserve the movement direction');
now+=16;
assert(!audio.watchMovement(door,.6),'the next frame after a short pause must not replay the door recording');
assert.equal(calls.length,afterStart);
now+=16;
assert(audio.watchMovement(door,.4),'reversing direction restarts the stone movement sound');
assert.equal(calls.length,afterStart+1);
now+=200;
audio.watchMovement(door,.4);
now+=16;
assert(audio.watchMovement(door,.6),'a later, distinct stone movement gets its own sound');
const descending=stone(4); // A first mid-motion observation can be a closing door; the next negative delta must not double-play.
now+=16;
assert(audio.watchMovement(descending,.8),'a first sampled in-progress closing mechanism has one sound');
const descendingStarted=calls.length;
now+=16;
assert(!audio.watchMovement(descending,.7),'the first observed direction is already sounding');
assert.equal(calls.length,descendingStarted,'no duplicate sound on initial descending movement');
now+=16;
assert(audio.watchMovement(descending,.85),'genuine reversal after a descending motion starts another recording');
const plate=stone(1);
assert(!audio.watchPlate(plate,false),'initial unpressed plate is silent');
assert(audio.watchPlate(plate,true),'a plate press clicks once');
assert(!audio.watchPlate(plate,true),'held pressure plates do not spam sound');
assert(audio.watchPlate(plate,false),'stone plate release clicks');
assert(audio.activator(block),'a successful physical block push should sound');
assert(near(calls.at(-1).pitch,1),'standard block push uses original activator pitch');
audio.igniteTorch();audio.igniteAmmo();
assert.deepEqual(calls.slice(-2).map(c=>c.key),['igniteLarge','igniteSmall']);
const config=read('docs/config/scratchbones-config.js');
for(const filename of ['sfx_ignite_big.m4a','sfx_ignite_small.m4a','sfx_stone_activator.m4a','sfx_stone_mechanism.m4a']){
  assert(config.includes(filename),'game audio manifest should include '+filename);
  assert(fs.existsSync(path.join(__dirname,'..','docs','assets','audio','sfx',filename)),
    'referenced recording must exist: '+filename);
}
const melodyCalls=[]; // Captures both stonebeat buses without starting actual audio.
sandbox.AudioSystem.objectSfxConfig=()=>({enabled:true,stoneBeat1:{url:'beat1.mp3'},stoneBeat2:{url:'beat2.mp3'}});
sandbox.AudioSystem.playObjectSfxKeyMetronome=(...args)=>{melodyCalls.push(args);return true;};
assert(audio.metronomeTick({downbeat:true,beatIndex:0,whenMs:1000}),'normal downbeat remains available');
assert(audio.melodyPercussionTick({whenMs:1100}),'melody receives a separate pitched strike');
assert.equal(melodyCalls[0][0],0.72,'original four-beat meter is not amplified');
assert.equal(melodyCalls[1][0],1,'+9 semitone melody percussion is substantially louder');
assert.equal(melodyCalls[1][3],9,'melody pitch remains +9 semitones');
assert.equal(audio.debugSnapshot().lastPercussionVolume,1,'mobile debug reports the new percussion level');
// A 60-second key-statue pedestal owns one continuous slide handle, never an SFX start per progress tick.
const slideHandles=[]; // Captures the idempotent start/stop lifecycle without requiring an audio device.
sandbox.AudioSystem.startObjectSfxCrossfadeLoop=(key,source)=>{
  const h={key,source,stops:0,stop(){this.stops++;}};slideHandles.push(h);return h;
};
const pedestal=stone(2);
assert(audio.startPedestalSlide(pedestal),'placing a statue requests the overlapping stone mechanism recording');
assert(audio.startPedestalSlide(pedestal),'repeated encounter-start observation reuses the same sound handle');
assert.equal(slideHandles.length,1,'one continuous pedestal grind is owned at a time');
assert.equal(slideHandles[0].key,'stoneActivator','the same recording used on a successful stone push is reused');
assert(audio.stopPedestalSlide(pedestal),'removing the statue stops its sound');
assert.equal(slideHandles[0].stops,1,'the audio source is stopped exactly once');
assert(!audio.stopPedestalSlide(pedestal),'extra teardown is idempotent');
assert(audio.startPedestalSlide(pedestal),'a new attempt starts a fresh loop');
assert.equal(slideHandles.length,2);
assert(audio.stopPedestalSlide(pedestal));
assert.equal(audio.debugSnapshot().activePedestalSlides,0,'mobile diagnostics expose active pedestal loop ownership');

// DSP math is the exact audio-system function, rather than a reimplemented mixer:
// two copies offset by half the source recording become one seamless, half-duration buffer.
const audioSource=read('docs/js/audio-system.js');
const begin=audioSource.indexOf('  function crossfadedObjectLoopBuffer(');
const end=audioSource.indexOf('  function startObjectSfxCrossfadeLoop(',begin);
assert(begin>0&&end>begin,'audio system contains the cached single-source pedestal mixer');
const cachedLoops=new Map(); // Proves a second challenge reuses the same blended audio instead of recomputing waveforms.
const bake=new Function('objectCrossfadeBuffers',audioSource.slice(begin,end)+';return crossfadedObjectLoopBuffer;')(cachedLoops);
const samples=Float32Array.from({length:1000},(_,i)=>Math.sin(i*.012));
const decoded={length:1000,sampleRate:1000,numberOfChannels:1,getChannelData:()=>samples};
const bufferContext={createBuffer(channels,length,rate){
  assert.equal(channels,1);assert.equal(rate,1000);
  const data=new Float32Array(length);
  return {length,sampleRate:rate,getChannelData:()=>data};
}};
const baked=bake('stone-mechanism',decoded,bufferContext);
assert.equal(baked.length,1000,'retain the recording onset so the first loop begins with the real stone push scrape');
const output=baked.getChannelData(0);
for(const at of [0,1,125,250,375,499])
  assert.equal(output[at],samples[at],'the natural first half of the original recording is not crossfaded');
for(const at of [0,1,125,250,375,499]){
  const t=at/500,fade=t*t*(3-2*t);
  const expected=samples[500+at]*(1-fade)+samples[at]*fade;
  assert(Math.abs(output[500+at]-expected)<1e-6,'the final half is the equivalent two-voice offset crossfade at '+at);
}
assert(Math.abs(output[999]-output[500])<.02,'the last blended sample joins the loop-start sample continuously');
assert.equal(bake('stone-mechanism',decoded,bufferContext),baked,'subsequent starts reuse the baked audio');
assert.equal(cachedLoops.size,1,'one backing audio buffer regardless of repeated plinth uses');
const index=read('docs/index.html');
assert(index.indexOf('js/ruin-interaction-audio.js')>0,'the shared audio adapter is loaded by the game');
assert(index.indexOf('js/ruin-interaction-audio.js')<index.indexOf('js/furniture-puzzle-runtime.js'),
  'puzzle scripts must be able to use the audio adapter before runtime mounting');
console.log('Ruin interaction audio: four recordings, neutral reference pitches, size scaling, press/movement edges and duplicate-frame safety PASS.');
