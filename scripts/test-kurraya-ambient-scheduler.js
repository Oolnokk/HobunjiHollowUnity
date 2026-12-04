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
const state = {
  game:{active:true,demoMode:'direct',startTime:0,pauseAccum:0,endAt:700,proceduralAmbient:true,
    events:[100,175,225,350,480].map((time,noteIndex) => ({time,noteIndex}))},
  audioContext:audio,auditoryPulseCount:0,demoGeneration:1,
};
const sandbox = {
  state,document,FRETTED_PLUCK_MODES:{direct:{kind:'direct'},brush:{kind:'strum',division:4}},
  STRUM_NOTE_DELAY_MS:9,AMBIENT_AUDIO_LOOKAHEAD_MS:180,AMBIENT_AUDIO_POLL_MS:25,
  log:message => assert.fail(message),nowMs:() => now,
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
  },
  demoAutomaticPattern:() => ({melodyMidi:60,fret:{}}),
  automaticPatternSteps:() => ({steps:[{type:'strum',direction:'up',velocity:1}]}),
  melodyTopStrumMidis:() => [48,52,55],
};
const api = vm.runInNewContext(source.slice(start,end) +
  '\n({startAmbientPlayback,suspendAmbientPlayback,pollAmbientPlayback,updateAmbientNoteAnimation})',sandbox);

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
console.log('Ambient Kurraya queuing, stall recovery, animation, pause, loop and brush timing passed.');
