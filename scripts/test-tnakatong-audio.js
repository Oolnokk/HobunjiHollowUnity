'use strict';
// Execute the actual shipped sampler functions without a browser audio device.
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const source=fs.readFileSync('docs/assets/minigames/lyre-performance.html','utf8');
const fn=name=>{
  const start=source.indexOf('  function '+name+'(');
  const asyncStart=source.indexOf('  async function '+name+'(');
  const offset=start>=0?start:asyncStart;
  assert(offset>=0,name);
  return source.slice(offset,source.indexOf('\n  }',offset)+4);
};
const state={tonicMidi:48,scaleName:'Dorian',sampleRootMidi:73,audioContext:{currentTime:4},deferredSampleGeneration:0,sourceChannels:1,monoStrategy:'mono',sampleNormalizationGain:1,game:{active:false},voices:new Map()};
const refs={sampleStatus:{},analysisReadout:{}};
const values=new Map([['musicSystemDemoSettingsV13',JSON.stringify({sampleRootMidi:73,autoPickSlots:['old']})]]);
let readyRoot, deferred=false, previews=0, reports=[]; // Track pitch at the first playable instant and side effects.
const noop=()=>{};
const ctx=vm.createContext({state,refs,HOSTED_TNAKATONG:true,TNAKATONG_SAMPLE_ROOT_MIDI:Number(source.match(/const TNAKATONG_SAMPLE_ROOT_MIDI = (\d+)/)[1]),GAME_OVERWORLD_MUSIC:true,GAME_INSTRUMENT_KEY:'tnakatong',gameMusicDevMode:()=>false,normalizeAutoPickSlots:()=>[],
  localStorage:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)},performance:{timeOrigin:100000,now:()=>2000},
  parent:{postMessage:v=>reports.push(v)},scalePitchClasses:()=>state.scaleName==='Dorian'?[0,2,3,5,7,9,10]:[0,3,5,7,10],
  escapeHtml:String,decodeAudioDataCompat:async()=>({duration:1}),normalizeDecodedBuffer:v=>v,clearGestureMediaChannels:noop,
  invalidatePitchCache:noop,syncMarkerSlidersFromState:noop,syncControlsFromState:noop,updateSampleUI:()=>{readyRoot=state.sampleRootMidi;},log:noop,toast:noop,
  scheduleDeferredImportWork:()=>{deferred=true;},setTimeout:()=>{previews++;},sampleRecordFromCurrentBuffer:()=>{throw new Error('Tnakatong PCM must not persist');}});
for(const name of ['tnakatongTubeIndex','tnakatongNoteEvent','reportSoundedNote','saveSettings','importMainSampleFile','persistCurrentSampleToIndexedDB'])vm.runInContext(fn(name),ctx);
(async()=>{
  const sample=await ctx.importMainSampleFile({name:'Tnakatong',arrayBuffer:async()=>new ArrayBuffer(1)},{preview:true,markAsCustomKurraya:true});
  assert.equal(sample.rootMidi,47);assert.equal(readyRoot,47);assert.equal(deferred,true);
  assert.equal(previews,0);
  assert.equal(values.has('hobunji.kurrayaCustomSample.v1'),false);
  assert.equal(JSON.parse(values.get('musicSystemDemoSettingsV13')).sampleRootMidi,73);
  await ctx.persistCurrentSampleToIndexedDB();
  assert.deepEqual([48,50,51,53,55,57,58,60,62].map(ctx.tnakatongTubeIndex),[0,1,2,3,4,5,6,7,1]);
  state.scaleName='Pentatonic Minor';
  assert.deepEqual([48,51,53,55,58,60,63,65,67].map(ctx.tnakatongTubeIndex),[0,1,2,3,4,5,6,7,3]);
  ctx.reportSoundedNote('automatic', {kind:'webaudio',midi:65,startedAt:4.125});
  assert.equal(reports[0].noteIndex,7);assert.equal(reports[0].strikeAtEpochMs,102125);
  console.log("T'nakatong: immediate sample root, cache isolation, scale-degree mapping and scheduled attack timestamps passed.");
})().catch(e=>{console.error(e);process.exitCode=1;});
