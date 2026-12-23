#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname,'../docs/assets/minigames/lyre-performance.html'),'utf8');
const start = source.indexOf('  function scheduleSuccessfulPreviewContinuation(');
const end = source.indexOf('  function performSuccessfulPreviewEvent(');
assert.ok(start >= 0 && end > start);

const scheduled = []; // Captures the attacks handed to the Web Audio sampler.
const painted = []; // Captures note events sent to NPC animation.
const timers = new Map(); // Lets the audio clock advance without a browser frame or JS timer.
const audio = {state:'running',currentTime:10};
const document = {hidden:false};
let now = 0;
let timerId = 0;
let regenerated = 0;
let loops = 0;
const notifications = []; // Transport changes must immediately resynchronize the host.
let lastCarry = null; // Captures the exact loop boundary and transferred audio sources.
const state = {
  game:{active:true,demoMode:'direct',startTime:0,pauseAccum:0,endAt:700,proceduralAmbient:true,
    events:[100,175,225,350,480].map((time,noteIndex) => ({time,noteIndex}))},
  audioContext:audio,auditoryPulseCount:0,demoGeneration:1,rootPadVoices:[],
};
const sandbox = {
  state,document,autoPickDivision:()=>4,ACCOMPANIMENT_GAIN:0.8,usesAdaptiveFigure:()=>false, FRETTED_PLUCK_MODES:{direct:{kind:'direct'},brush:{kind:'strum',division:4}},
  STRUM_NOTE_DELAY_MS:9,AMBIENT_AUDIO_LOOKAHEAD_MS:180,AMBIENT_AUDIO_POLL_MS:25,
  log:message => assert.fail(message),nowMs:() => now,
  parent:{postMessage(message){notifications.push(message);}},
  setTimeout(fn,delay) { timers.set(++timerId,{fn,delay}); return timerId; },
  clearTimeout(id) { timers.delete(id); },
  noteMidi:index => 60 + index,
  sharedTransportData:at => ({at}),
  rootPadAudioKey:() => 'C',syncRootPad() {},
  scheduleTransportAudioAhead() {},
  currentHarmonyBeatData:clock => clock,
  playMetronomeClick() {},
  startReadySamplerVoice(midi,voiceKey,gain,when) {
    const voice = {midi,voiceKey,gain,when,startedAt:state.ambientPlayback.audioOffset + when / 1000,
      released:false, source:{stop() { voice.stopped = true; }}};
    scheduled.push(voice);
    return voice;
  },
  registerVoice(_key,_voice,reportSound) { assert.equal(reportSound,false,'queuing audio must not animate early'); },
  removeVoiceFromGroup() {},
  reportSoundedNote(_key,voice) { painted.push(voice.midi); },
  randomizeKurrayaSongMelody() { regenerated++; },
  randomNpcAutoPickPattern:() => 'brush',
  startSong(_song,options) {
    assert.equal(options.demoMode,'brush');
    assert.equal(options.proceduralAmbient,true);
    loops++;
    lastCarry = options.ambientCarry;
  },
  demoAutomaticPattern:() => ({melodyMidi:60,fret:{}}),
  automaticPatternSteps:() => ({steps:[{type:'strum',direction:'up',velocity:1}]}),
  melodyTopStrumMidis:() => [48,52,55],
};
const api = vm.runInNewContext(source.slice(start,end) +
  '\n({startAmbientPlayback,suspendAmbientPlayback,pollAmbientPlayback,updateAmbientNoteAnimation,refreshAmbientPlayback,reanchorAmbientClock})',sandbox);

function advance(ms) {
  now = ms;
  audio.currentTime = 10 + ms / 1000;
}
function tickAt(ms) {
  advance(ms);
  const timer = timers.get(state.ambientPlayback.timer);
  assert.equal(timer.delay,25);
  timers.delete(state.ambientPlayback.timer);
  timer.fn();
}
function attackTimes() { return scheduled.map(voice => voice.when); }

api.startAmbientPlayback();
assert.deepEqual(attackTimes(),[100,175],'the audio thread should get both attacks before either is due');
assert.equal(timers.size,1);
advance(90);
api.updateAmbientNoteAnimation();
assert.deepEqual(painted,[]);
advance(105);
api.updateAmbientNoteAnimation();
assert.deepEqual(painted,[60]);

tickAt(145); // Audio keeps playing through slow visual frames.
assert.deepEqual(attackTimes(),[100,175,225]);
tickAt(410); // Simulates a main-thread stall longer than the buffered window.
assert.deepEqual(attackTimes(),[100,175,225,480],'skip the missed 350 ms attack and preserve the next beat');
assert.equal(state.ambientPlayback.missed,1);
assert.equal(state.ambientPlayback.maxPollGapMs,265);
api.updateAmbientNoteAnimation();
assert.deepEqual(painted,[60,62],'draw only the latest attack after a slow frame');

advance(420);
document.hidden = true;
api.suspendAmbientPlayback(state.ambientPlayback);
assert.equal(timers.size,0);
assert.equal(scheduled.at(-1).stopped,true);

document.hidden = false;
state.game.pauseAccum = 1000;
advance(1420);
api.pollAmbientPlayback();
assert.deepEqual(attackTimes(),[100,175,225,480,1480],'resume only the cancelled note at its shifted beat');
assert.equal(scheduled.at(-1).startedAt,11.48);
tickAt(1700);
assert.equal(loops,1);
assert.equal(regenerated,1,'Foroji should compose a new melody at the loop handoff');
assert.equal(lastCarry.startTime,1700);
assert.equal(lastCarry.missed,1,'misses remain visible after the song loops');
assert.ok(lastCarry.maxPollGapMs >= 265,'worst scheduler gap survives regeneration');

api.suspendAmbientPlayback(state.ambientPlayback);
scheduled.length = 0;
state.game = {active:true,demoMode:'brush',quarterBeatMs:400,beatMs:200,countInMs:0,startTime:1800,
  pauseAccum:0,endAt:240,events:[{time:50,noteIndex:0},{time:163,noteIndex:1}]};
advance(1850); // Arrangement preparation took 50 ms before the song began.
api.startAmbientPlayback();
assert.deepEqual(attackTimes(),[1900,1950,1959,1968,2013],'preparing the arrangement must leave the full opening beat');
assert.deepEqual(scheduled.map(voice => voice.midi),[60,55,52,48,61]);
assert.equal(state.auditoryPulseCount,3,'the brush is queued as separate starts at the authored string spacing');
// At 300 quarter-BPM, the 6/8 intro footfalls are 100 ms apart.
const beatStart = source.indexOf('  function findUpcomingTransportBoundary(');
const beatEnd = source.indexOf('  function scheduleTransportAudioAhead(');
const beats = []; // Records each actual footstep source handed off by the lookahead.
sandbox.sharedTransportData = time => ({transportAbsoluteBeat:Math.floor(time / 100)});
sandbox.currentHarmonyBeatData = clock => clock;
sandbox.audioStartTimeFor = (_context,time) => 10 + time / 1000;
sandbox.playMetronomeClick = (clock,_force,time) => {
  const beat = {number:clock.transportAbsoluteBeat,time,cancelled:false};
  beats.push(beat);
  return {stop() { beat.cancelled = true; }};
};
vm.runInContext(source.slice(beatStart,beatEnd),sandbox);
const scheduleBeats = vm.runInContext('scheduleAmbientMetronome',sandbox);
api.suspendAmbientPlayback(state.ambientPlayback);
advance(80);
scheduleBeats(state.ambientPlayback,80);
assert.deepEqual(beats.map(beat => beat.number),[1,2],'queue both footfalls before a 150 ms stall can cross them');
for (const beat of beats) assert.ok(Math.abs(beat.time - beat.number * 100) < 0.2);
advance(85);
scheduleBeats(state.ambientPlayback,85);
assert.equal(beats.length,2,'polling again before an attack must not queue a duplicate');
advance(230);
scheduleBeats(state.ambientPlayback,230);
assert.deepEqual(beats.map(beat => beat.number),[1,2,3,4],'resume the footstep grid at the next scheduled beat');
api.suspendAmbientPlayback(state.ambientPlayback);
assert.deepEqual(beats.map(beat => beat.cancelled),[false,false,true,true],'pause cancels all future footfalls, including the second beat');
// Force a boundary to fall inside a timer gap, including two upcoming intro footfalls.
advance(3000);
state.game = {active:true,demoMode:'direct',quarterBeatMs:200,beatMs:100,countInMs:600,
  startTime:3000,pauseAccum:0,endAt:1000,proceduralAmbient:true,events:[]};
sandbox.sharedTransportData = time => ({transportAbsoluteBeat:Math.floor((time-state.game.startTime-state.game.pauseAccum)/100)});
sandbox.rootPadAudioKey = clock => 'root:'+clock.transportAbsoluteBeat;
const padRequests = []; // Captures the queued next-intro root.
sandbox.syncRootPad = (_force,at,clock) => { padRequests.push({at,beat:clock.transportAbsoluteBeat}); return true; };
sandbox.playMetronomeClick = (clock,_force,at) => {
  const beat={number:clock.transportAbsoluteBeat,time:at,cancelled:false};
  beats.push(beat);
  return {stop() { beat.cancelled=true; }};
};
beats.length=0;
api.startAmbientPlayback();
tickAt(3925);
const intro=beats.filter(beat=>Number.isFinite(beat.time));
assert.deepEqual(intro.map(beat=>[beat.number,beat.time]),[[0,4000],[1,4100]]);
assert.ok(padRequests.some(pad=>pad.at===4000 && pad.beat===0),'opening accompaniment is queued on the same boundary');
tickAt(4050);
assert.equal(lastCarry.startTime,4000,'a late callback must not move the next song grid');
assert.equal(lastCarry.lastBeat,1);
assert.equal(lastCarry.beatVoices.length,2);
assert.equal(lastCarry.padKey,'root:0');
assert.ok(intro.every(beat=>!beat.cancelled),'queued intro survives the handoff');
api.suspendAmbientPlayback(state.ambientPlayback,true);

// Pause must also cancel already-crossfading and future root sources.
let padStopped=0, padDisconnected=0;
state.rootPadVoices=[false,true].map(stopping=>({stopping,active:!stopping,
  gain:{disconnect(){padDisconnected++;}},filter:{disconnect(){}},
  oscillators:[{stop(){padStopped++;},disconnect(){}}]}));
state.game={active:true,demoMode:'direct',quarterBeatMs:200,beatMs:100,countInMs:600,
  startTime:5000,pauseAccum:0,endAt:1000,events:[]};
advance(5000);
api.startAmbientPlayback();
tickAt(5925);
const pendingIntro=beats.filter(beat=>beat.time===6000 || beat.time===6100);
assert.equal(pendingIntro.length,2);
api.suspendAmbientPlayback(state.ambientPlayback);
assert.ok(pendingIntro.every(beat=>beat.cancelled),'pause cancels both next-loop footfalls');
assert.equal(padStopped,2);
assert.equal(padDisconnected,2);
assert.equal(state.rootPadVoices.length,0);
// Reproduce an actual device interruption while the document stays visible.
scheduled.length=0;
advance(7000);
state.game={active:true,demoMode:'direct',startTime:7000,pauseAccum:0,endAt:1000,
  events:[{time:100,noteIndex:0},{time:200,noteIndex:1},{time:350,noteIndex:2}],proceduralAmbient:true};
sandbox.sharedTransportData=time=>({transportAbsoluteBeat:Math.floor((time-state.game.startTime-state.game.pauseAccum)/100)});
api.startAmbientPlayback();
tickAt(7100);
const staleTimer=timers.get(state.ambientPlayback.timer).fn; // Emulates a retired callback after a device state transition.
audio.state='suspended';
now=7150; // The suspension callback is late; audio froze at 7100.
api.refreshAmbientPlayback();
assert.ok(Math.abs(state.ambientPlayback.heldAt-7100)<0.001);
assert.equal(timers.size,0,'no timer churn while device is interrupted');
assert.equal(scheduled.at(-1).stopped,true,'future attacks cancelled before audio resumes');
document.hidden=true;
now=7400;
api.refreshAmbientPlayback();
document.hidden=false;
now=7600;
api.refreshAmbientPlayback();
assert.equal(timers.size,0,'visibility restoration alone cannot resume a suspended context');
assert.equal(state.game.pauseAccum,0,'overlapping holds are not counted twice');
audio.state='running';
now=7700;
api.refreshAmbientPlayback();
assert.ok(Math.abs(state.game.pauseAccum-600)<0.001);
assert.equal(timers.size,1);
assert.equal(notifications.at(-1).type,'ambient-transport-changed');
assert.ok(Math.abs(scheduled.at(-1).startedAt-17.2)<0.001,'cancelled note resumes at its original audio-clock phase');
staleTimer();
api.refreshAmbientPlayback();
assert.equal(timers.size,1,'stale timer and duplicate resume cannot create a second owner');

// An interruption missed between two callbacks still preserves queued audio phase.
const beforeShift=state.game.pauseAccum;
const futureBeat={atMs:7900,startsAt:17.3,source:{stop(){}}};
state.ambientPlayback.beatVoices.push(futureBeat);
now=8000;
audio.currentTime=17.2;
api.reanchorAmbientClock(state.ambientPlayback,now,audio);
assert.ok(Math.abs(state.game.pauseAccum-beforeShift-200)<0.001);
assert.ok(Math.abs(futureBeat.atMs-8100)<0.001);
assert.equal(state.ambientPlayback.clockResyncs,1);
api.suspendAmbientPlayback(state.ambientPlayback);

// A long stall that skips the end of a song counts remaining unheard attacks.
advance(9000);
state.game={active:true,demoMode:'direct',startTime:9000,pauseAccum:0,endAt:500,
  proceduralAmbient:true,events:[{time:100,noteIndex:0},{time:250,noteIndex:1},{time:490,noteIndex:2}]};
api.startAmbientPlayback();
tickAt(9550);
assert.equal(lastCarry.missed,2,'loop handoff counts both unqueued attacks in the retired song');
assert.equal(lastCarry.startTime,9500);
api.suspendAmbientPlayback(state.ambientPlayback);

// Exercise the real scheduler ownership handoff, not merely the carry object.
advance(10000);
state.game={active:true,demoMode:'direct',quarterBeatMs:200,beatMs:100,countInMs:600,
  startTime:10000,pauseAccum:0,endAt:1000,proceduralAmbient:true,events:[]};
beats.length=0;
sandbox.startSong=(_song,options)=>{
  const carry=options.ambientCarry;
  api.suspendAmbientPlayback(state.ambientPlayback,true);
  state.game={...state.game,startTime:now,pauseAccum:0};
  api.startAmbientPlayback(carry);
};
api.startAmbientPlayback();
tickAt(10925);
const handoff=beats.filter(beat=>beat.time===11000 || beat.time===11100);
assert.equal(handoff.length,2);
tickAt(11050);
assert.equal(state.game.startTime,11000);
assert.equal(state.ambientPlayback.loops,1);
assert.equal(timers.size,1);
assert.ok(handoff.every(beat=>!beat.cancelled));
assert.equal(state.ambientPlayback.beatVoices.length,2);
api.suspendAmbientPlayback(state.ambientPlayback);
assert.equal(handoff[0].cancelled,false);
assert.equal(handoff[1].cancelled,true,'future intro voice transferred to the new owner and cancelled on suspension');
console.log('Ambient Kurraya queuing, stalls, animation, device interruptions, loop handoff and brush timing passed.');
