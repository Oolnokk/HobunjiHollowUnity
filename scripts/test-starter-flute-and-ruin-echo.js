#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Assertions cover one-time equipment grants, flute fallback audio, and the actual challenge event bridge.
const fs = require('node:fs'); // Reads shipped game modules rather than duplicating their logic.
const vm = require('node:vm'); // Provides isolated browser globals for fast headless gameplay tests.
const read = path => fs.readFileSync(path,'utf8');
const noop = () => {};

function testStarterGrant() {
  const doc = {addEventListener:noop,getElementById:()=>null};
  const makePanel = (gear,slots) => {
    const saves = {gear:0,slots:0}; // Counts persisted changes to ensure migrations cannot reissue instruments.
    const win = {InventoryUI:{init:noop},Combat:{deps:{}}};
    vm.runInNewContext(read('docs/js/equipment-panel.js'),{window:win,document:doc});
    win.EquipmentPanel.init({
      TOOL_ITEM_DEFS:{kurraya:{label:'Kurraya',slots:['instrument']}},
      equipmentSlots:slots,getGearInventory:()=>gear,
      saveGearInventory:()=>saves.gear++,
      saveEquipmentSlots:()=>saves.slots++,
      rebuildToolMeshes:noop,
    });
    return {api:win.EquipmentPanel,saves};
  };
  const freshGear = {tools:{}},freshSlots = {instrument:null};
  const fresh = makePanel(freshGear,freshSlots);
  assert.equal(fresh.api.ensureStarterFlute(),true);
  assert.equal(freshGear.tools.flute,true);
  assert.equal(freshSlots.instrument,'flute');
  assert.equal(fresh.saves.gear,1);
  assert.equal(fresh.saves.slots,1);
  freshSlots.instrument=null;
  assert.equal(fresh.api.ensureStarterFlute(),false,'deliberate unequip must be respected');
  assert.equal(freshSlots.instrument,null);
  assert.equal(fresh.saves.slots,1);
  const existingGear={tools:{kurraya:true}},existingSlots={instrument:'kurraya'};
  const old=makePanel(existingGear,existingSlots);
  assert.equal(old.api.ensureStarterFlute(),true,'older characters still own the new flute');
  assert.equal(existingGear.tools.flute,true);
  assert.equal(existingSlots.instrument,'kurraya','migration never overrides the chosen instrument');
  assert.equal(old.saves.slots,0);
  assert.match(read('docs/onboarding-core.js'),/equipmentSlots:\s*\{[^}]*\binstrument: 'flute'[^}]*\}/,'new characters start assigned');
}

function testFluteSpriteMatte() {
  const createCanvas=()=>{ // Minimal alpha-preserving 2D canvas verifies the real shared PNG preprocessing instead of merely checking its source text.
    const canvas={width:0,height:0,data:null};
    canvas.getContext=()=>({
      drawImage(...args) {
        const [image]=args;
        const sw=image.width,sh=image.height;
        const [sx,sy,cropW,cropH,dx,dy]=args.length===3 ? [0,0,sw,sh,0,0] : args.slice(1,7);
        canvas.data=new Uint8ClampedArray(canvas.width*canvas.height*4);
        for(let y=0;y<cropH;y++)for(let x=0;x<cropW;x++){
          const target=((dy+y)*canvas.width+dx+x)*4;
          const source=((sy+y)*sw+sx+x)*4;
          canvas.data.set(image.data.slice(source,source+4),target);
        }
      },
      getImageData:()=>({data:canvas.data.slice()}),
      putImageData:image=>{canvas.data=image.data.slice();},
    });
    return canvas;
  };
  const image={width:10,height:12,data:new Uint8ClampedArray(10*12*4)}; // White perimeter, opaque black rectangle touching the left image edge.
  for(let y=0;y<12;y++)for(let x=0;x<10;x++){
    const at=(y*10+x)*4,black=y>=2&&y<=9&&x<8;
    image.data.set(black?[0,0,0,255]:[255,255,255,255],at);
  }
  for(let y=3;y<=8;y++)for(let x=4;x<=5;x++)image.data.set([155,141,72,255],(y*10+x)*4);
  const win={};
  vm.runInNewContext(read('docs/js/kurraya-instrument.js'),{window:win,document:{createElement:createCanvas}});
  const cropped=win.KurrayaInstrument.prepareFluteCanvas(image);
  assert(cropped.width<image.width && cropped.height<image.height,'flute must crop away opaque black/white margins');
  assert(cropped.data.some((a,i)=>i%4===3&&a===0),'cropped flute must have actual transparent pixels');
  assert(cropped.data.some((a,i)=>i%4===0&&a===155),'gold instrument pixels survive the matte flood');
  assert.equal(cropped.data[3],0,'the upper-left pixel must no longer be the original opaque matte');
}

async function testMidiFallback() {
  const played=[]; // Captures oscillator frequencies for MIDI-pitch verification.
  class MockAudioContext {
    constructor(){this.destination={};this.currentTime=0;this.state='running';}
    createGain(){return {gain:{setValueAtTime:noop,exponentialRampToValueAtTime:noop},connect:noop,disconnect:noop};}
    createOscillator(){const voice={frequency:{value:0},connect:noop,disconnect:noop,stop:noop};voice.start=()=>played.push(voice.frequency.value);return voice;}
  }
  const win={AudioContext:MockAudioContext,fetch:async()=>({ok:false,status:404}),localStorage:{getItem:()=>null,setItem:noop}};
  vm.runInNewContext(read('docs/js/kurraya-puzzle.js'),{window:win});
  const sampler=win.KurrayaPuzzle.createSampler('../audio/music/instruments/sfx_flute_note.m4a',{useCustomSample:false,fallback:'midi'});
  assert.equal(await sampler.play(60),true);
  assert.equal(await sampler.play(72),true);
  assert.equal(sampler.diagnostics.midiFallback,true);
  assert.equal(sampler.diagnostics.ready,true);
  assert.equal(played.length,2);
  assert(Math.abs(played[1]/played[0]-2)<1e-8,'an octave must double the oscillator frequency');
}

async function testIframeEchoInput(instrument='flute') {
  const html=read('docs/assets/minigames/kurraya-puzzle.html');
  const embedded=html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1]; // Execute the shipped eight-note iframe itself, not a simplified imitation.
  assert(embedded,'eight-note puzzle iframe must contain its playable script');
  const messages=[], timers=[]; // Captures completion events and advances playback delays without a browser or waiting for real seconds.
  const audioEvents=[]; // Verifies an echo's plucked notes retain a sounding window before each stop.
  const listeners={};
  const makeNode=()=>({
    textContent:'',value:'',disabled:false,hidden:false,children:[],style:{},
    classList:{add:noop,remove:noop},
    addEventListener(name,fn){(this.events ||= {})[name]=fn;},
    appendChild(child){this.children.push(child);this.lastElementChild=child;},
    replaceChildren(){this.children=[];},
    setAttribute:noop,
    querySelector:()=>({textContent:''}),
  });
  const ids=Object.fromEntries(['notes','result','songList','debug','echoReplay','bookToggle','bookHint','diagnostics'].map(name=>[name,makeNode()]));
  const music={
    SCALES:{'Pentatonic Major':[0,2,4,7,9]},NOTE_CODES:require('../docs/js/kurraya-puzzle.js').NOTE_CODES,
    createSampler:()=>({ready:()=>Promise.resolve(),play:()=>{audioEvents.push({kind:'play'});return Promise.resolve(true);},stop:()=>audioEvents.push({kind:'stop'}),diagnostics:{ready:true}}),
    listSongs:()=>[],settings:()=>({scale:'Pentatonic Major',tonicMidi:60}),noteName:midi=>String(midi),
    pitchFor:index=>60+index,matchSuffix:()=>null,setSettings:noop,
  }; // A deterministic silent audio transport keeps this focused on the real Simon Says sequence/state machine.
  const sandbox={
    window:{KurrayaPuzzle:music,addEventListener:(name,fn)=>{listeners[name]=fn;}},
    document:{getElementById:id=>ids[id],createElement:()=>makeNode(),activeElement:{tagName:'BODY'}},
    parent:{postMessage:data=>messages.push(data)},
    location:{search:'?instrument='+instrument},URLSearchParams,
    setTimeout:(fn,ms)=>{timers.push(fn);if(ms!==850&&ms!==1800){audioEvents.push({kind:'delay',ms});queueMicrotask(fn);}return timers.length;}, // Watchdog timeouts must not fire before an immediately ready audio context in this test.
  };
  vm.runInNewContext(embedded,sandbox,{filename:'kurraya-puzzle.html inline'});
  const api=sandbox.window.HobunjiPuzzleInstrument;
  assert.equal(api.playNote(0),true);
  assert.equal(messages.filter(entry=>entry.type==='puzzle-note'&&entry.noteIndex===0).length,1,'ordinary instrument note is sent to the ruin regardless of audio loading');
  const exampleStart=audioEvents.length;
  assert(api.startEchoChallenge('test-puzzle',[0,1,7]));
  const settle=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
  await settle();
  assert.equal(api.getState().echo.phase,'input','challenge example must finish before note input is accepted');
  if(instrument!=='flute'){
    const example=audioEvents.slice(exampleStart);
    const firstPlay=example.findIndex(event=>event.kind==='play');
    const firstStop=example.findIndex((event,index)=>index>firstPlay&&event.kind==='stop');
    assert(firstPlay>=0&&firstStop>firstPlay,'the plucked echo example must start and end each note');
    assert(example.slice(firstPlay+1,firstStop).some(event=>event.kind==='delay'&&event.ms>100),
      'a plucked echo note must be audible before stop(), not silenced in its own callback');
  }
  assert.equal(api.playNote(0),true);
  assert.equal(api.playNote(3),true);
  assert.equal(api.getState().echo.phase,'retry');
  assert(messages.some(entry=>entry.type==='puzzle-echo-result'&&!entry.solved),'wrong notes must signal retry');
  assert.equal(api.playNote(2),true,'any note button restarts the sample for controller/keyboard users');
  await settle();
  assert.equal(api.getState().echo.phase,'input');
  for(const note of [0,1,7])assert.equal(api.playNote(note),true);
  assert.equal(api.getState().echo.phase,'solved');
  assert.equal(messages.filter(entry=>entry.type==='puzzle-echo-result'&&entry.solved).length,1,'the complete phrase unlocks exactly once');
  assert.equal(api.playNote(4),false,'solved challenge cannot send another unlock');
}

function testChallengeHandoff() {
  const fns={},timers=[],out=[],loads={}; // Browser-like callbacks verify actual iframe-to-game result routing.
  const element=()=>({dataset:{},classList:{add:noop,remove:noop,toggle:noop},addEventListener:noop});
  const overlay=element(),body=element();
  const frame=element();
  frame.contentWindow={HobunjiPuzzleInstrument:{startEchoChallenge:(id,notes)=>{out.push(['begin',id,...notes]);return true;}}};
  frame.addEventListener=(name,callback)=>{loads[name]=callback;};
  const win={
    addEventListener:(name,callback)=>{(fns[name]||=[]).push(callback);},
    dispatchEvent:event=>out.push(['event',event.type,event.detail.id ?? event.detail.noteIndex]),
    KurrayaPuzzle:{NOTE_CODES:require('../docs/js/kurraya-puzzle.js').NOTE_CODES}, // Host-side key map must be usable even before the puzzle iframe finishes loading.
    KurrayaInstrument:{beginFlute:()=>out.push('flute-begin'),endFlute:()=>out.push('flute-end')},
  };
  class CustomEvent {constructor(type,options){this.type=type;this.detail=options.detail;}}
  const doc={body,getElementById:id=>id==='musicMinigameOverlay'?overlay:id==='musicMinigameFrame'?frame:null};
  vm.runInNewContext(read('docs/js/music-minigame.js'),{
    window:win,document:doc,CustomEvent,setTimeout:fn=>timers.push(fn),setInterval:noop,clearInterval:noop,
  });
  win.MusicMinigame.init({
    getEquippedInstrument:()=> 'flute',getCurrentArea:()=> 'ruin',
    listInstrumentPerformers:()=>[],beginMusicCamera:noop,endMusicCamera:noop,
    refreshActionBar:noop,showToast:noop,
  });
  assert.equal(win.MusicMinigame.beginPlayerSession({initialMode:'performance',echoChallenge:{id:'test-echo',notes:[7,0,2,1]}}),true);
  assert.equal(win.MusicMinigame.state.instrumentMode,'puzzle','echo sessions override a requested Performance start');
  assert.match(frame.src,/instrument=flute/);
  assert.equal(win.MusicMinigame.switchInstrumentMode('performance'),false,'challenge cannot switch to performance mode');
  loads.load();
  assert.equal(out.some(item=>Array.isArray(item)&&item[0]==='begin'&&item[1]==='test-echo'),true);
  const send=(id,solved)=>fns.message.forEach(fn=>fn({source:frame.contentWindow,data:{source:'hobunji-music-minigame',type:'puzzle-echo-result',id,solved}}));
  send('unrelated',true);
  assert.equal(win.MusicMinigame.state.active,true,'a different challenge cannot unlock this one');
  send('test-echo',false);
  assert.equal(win.MusicMinigame.state.active,true,'mistakes do not end the attempt');
  send('test-echo',true);
  assert.equal(out.some(item=>Array.isArray(item)&&item[0]==='event'&&item[1]==='hobunji-ruin-melody-result'),true);
  timers.forEach(fn=>fn());
  assert.equal(win.MusicMinigame.state,null);
  assert(out.includes('flute-end'));
  assert.equal(win.MusicMinigame.beginPlayerSession(),true,'ordinary instrument mode is independent of the ruin pressure plate');
  const sendNote=noteIndex=>fns.message.forEach(fn=>fn({source:frame.contentWindow,data:{source:'hobunji-music-minigame',type:'puzzle-note',noteIndex}}));
  sendNote(5);
  sendNote(99);
  assert.equal(out.filter(item=>Array.isArray(item)&&item[1]==='hobunji-kurraya-puzzle-note').length,1,'the bridge forwards only valid single-note events');
  assert(out.some(item=>Array.isArray(item)&&item[1]==='hobunji-kurraya-puzzle-note'&&item[2]===5));
  loads.load(); // Start the host keyboard handler with an iframe that has no playable audio function yet.
  const beforeKeyboard=out.filter(item=>Array.isArray(item)&&item[1]==='hobunji-kurraya-puzzle-note').length;
  fns.keydown.at(-1)({code:'KeyA',repeat:false,timeStamp:200,preventDefault:noop,stopImmediatePropagation:noop});
  assert.equal(out.filter(item=>Array.isArray(item)&&item[1]==='hobunji-kurraya-puzzle-note').length,beforeKeyboard+1,
    'a physical host key is judged immediately even when the iframe audio UI has not loaded');
  win.MusicMinigame.close();
}

function testTimedRuinMelodyWiring(){
  const ruin=read('docs/js/dev-random-ruin-simple-puzzles.js'); // Exercise the shipped V50 room/hallway/compound puzzle implementation.
  const layered=read('docs/js/ruin-layer-challenges.js');
  const blocks=read('docs/js/dev-ruin-find-blocks.js');
  const plan=read('docs/js/ruin-layer-plan.js');
  assert.match(ruin,/set\.session=composer\.createSession\(song/,'each random-ruin melody uses the shared timed judge');
  assert.match(ruin,/set\.session\?\.step\(dt,down\)/,'the physical plate owns the timed note clock');
  assert.match(ruin,/set\.session\?\.note\(note,event\.detail\.pressedAtMs\)/,'input is judged by timing, pitch and plate occupancy');
  assert.doesNotMatch(ruin,/replayEchoSet|matchSuffix\?\.\(set\.heardNotes/,'the sample demo and untimed suffix matcher must not return');
  assert.match(layered,/installTimedSession\(composer,song\)/,'layered ruins use the same cave melody judge');
  assert.doesNotMatch(layered,/onMelodyResult=/,'an echo-result message must not bypass the timed score');
  assert.match(blocks,/kind:variant==='melody'\?'timedMelody'/,'Find the Blocks pillar has a timed melody');
  assert.match(blocks,/'movingTargets'\?'ceilingRailTargets':'timedMelody'/,'Find the Blocks ceiling net has a timed melody');
  assert.match(plan,/PLAYABLE_PUZZLES=.*'timedMelody'/,'wing generator selects timed melodies exclusively');
  assert.doesNotMatch(ruin,/beginPlayerSession\?\.\(\{echoChallenge:challenge\}\)/,
    'none of the timed plates forcibly opens the instrument overlay');
  const composer=require('../docs/js/puzzle-cave-melody.js'); // Verify the actual shared timing rules used by all generated ruins.
  const song=composer.generate('ruin-timed-smoke',{difficulty:2});
  let solved=0;
  const session=composer.createSession(song,{onSolved:()=>solved++});
  assert.equal(session.note(song.notes[0].index),false,'off-plate input is ignored');
  session.step(0,true);
  assert.equal(session.note((song.notes[0].index+1)%8),false,'wrong notes fail');
  session.step(0,false);
  session.step(0,true);
  let elapsed=0;
  for(const note of song.notes){
    const time=(note.startTick+.1)*song.secondsPerTick; // Each onset is within the illuminated window.
    session.step(Math.max(0,time-elapsed),true);
    elapsed=time;
    assert.equal(session.note(note.index),true,'correct timed note is accepted');
  }
  assert.equal(solved,1,'only the complete timed melody solves');
  let clockMs=0; // A stalled score tick can run after a physical note event without changing that event's original time.
  const delayed=composer.createSession(song,{clockMs:()=>clockMs});
  delayed.step(0,true);
  const first=song.notes[0],second=song.notes[1]; // Two consecutive real notes exercise the retained pre-stall progress.
  assert.equal(delayed.note(first.index,(first.startTick+.1)*song.secondsPerTick*1000),true);
  clockMs=(second.startTick+second.lengthTicks+1)*song.secondsPerTick*1000;
  delayed.step(0,true); // Simulate one blocked render/frame that jumps beyond the second note's window.
  assert.equal(delayed.snapshot().progress,0,'the displayed score may reset when its deadline passes');
  assert.equal(delayed.note(second.index,(second.startTick+.1)*song.secondsPerTick*1000),true,
    'late-delivered physical note recovers its original score slot rather than suffering render delay');
  const musicHost=read('docs/js/music-minigame.js'); // The host, not the iframe audio loop, owns the note timestamp and scoring order.
  const controller=read('docs/js/controller-input.js'); // Shared poll preserves an unclamped prior timestamp for optional hardware timing.
  assert.match(musicHost,/pad\?\.timestamp/,'Gamepad API timestamps can recover a note edge after a stalled controller poll');
  assert.match(musicHost,/controllerPuzzlePressMs\(frame\)/,'controller note dispatch keeps the measured hardware input time');
  assert.match(musicHost,/lastPuzzleDisplaySignature/,'unchanged puzzle legends do not rerender on each note');
  assert.match(controller,/frame\.previousNow = lastNow/,'controller input exposes the prior poll boundary');

  const helperStart=musicHost.indexOf('  function controllerPuzzlePressMs(frame) {'); // Run the shipped controller note timestamp helper, not a copied implementation.
  const helperEnd=musicHost.indexOf('  function publishPuzzleNote(',helperStart); // The following function boundary isolates the pure timing policy from the DOM host.
  assert(helperStart>=0&&helperEnd>helperStart,'controller puzzle timing helper is present');
  const controllerPressTime=vm.runInNewContext('(() => { const puzzlePressMs=()=>1100; '+musicHost.slice(helperStart,helperEnd)+' return controllerPuzzlePressMs; })()'); // Uses only a fixed fallback clock.
  const inputFrame={now:1100,previousNow:1000,padChanged:false,pad:{timestamp:1050}}; // Deliberately late poll with a valid hardware input update.
  assert.equal(controllerPressTime(inputFrame),1050,'hardware timestamp survives an expensive controller polling gap');
  assert.equal(controllerPressTime({...inputFrame,pad:{timestamp:900}}),1100,'previously sampled gamepad data cannot backdate a new note');
  assert.equal(controllerPressTime({...inputFrame,padChanged:true}),1100,'switching gamepads cannot borrow the previous device timestamp');
  assert.equal(controllerPressTime({...inputFrame,pad:{timestamp:1200}}),1100,'future-dated hardware samples fall back to the current poll');
  assert.equal(controllerPressTime({...inputFrame,pad:{timestamp:0}}),1100,'browsers without gamepad timestamps use the current poll');
}

(async()=>{
  testStarterGrant();
  testFluteSpriteMatte();
  await testMidiFallback();
  await testIframeEchoInput();
  await testIframeEchoInput('kurraya');
  testChallengeHandoff();
  testTimedRuinMelodyWiring();
  console.log('starter flute + timed ruin melody tests passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
