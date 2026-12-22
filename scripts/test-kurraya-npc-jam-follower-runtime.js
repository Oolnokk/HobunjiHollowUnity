'use strict';
const assert = require('node:assert/strict'); // Checks real NPC-follow bridge methods, not just matching text.
const fs = require('node:fs'); // Reads the shipped instrument implementation directly.
const vm = require('node:vm'); // Executes extracted bridge methods in an isolated clock and audio fixture.
const engine = fs.readFileSync('docs/assets/minigames/lyre-performance.html','utf8'); // Keeps the test tied to the actual in-game iframe source.
function section(start,end) {
  const a=engine.indexOf(start),b=engine.indexOf(end,a+start.length); // Finds the production method block between stable signatures.
  assert(a>=0 && b>a,'missing instrument engine section: '+start);
  return engine.slice(a,b);
}
const baseIntro=[3,3,3,3],baseBody=Array(16).fill(3); // Distinguishes the original solo bars from an NPC's edited arrangement.
const state={
  ambientOnly:false,paused:false,game:{active:false,backupAccompaniment:false},
  bpm:104,harmonyBpm:96,harmonyStartTime:9500,tonicMidi:36,scaleName:'Major',
  kurrayaSongIntroSteps:baseIntro.slice(),kurrayaSongBodySteps:baseBody.slice(),
  rootPadEnabled:true,rootPadVoices:[],lastRootPadKey:'old',scheduledRootPadKey:'old',
  lastMetronomeBeat:12,scheduledMetronomeBeat:12,lastHarmonyStep:7,
  frettedSources:new Map(),pluckInputMode:'direct',leftStickSector:0,
  autoPickSlots:['direct','direct','direct','direct'],layoutPreset:'five-bank-auto',
  selectedSong:'when-the-kininjis-bloom',harmonyPattern:'4–5–3–6',
  gameTime:0
}; // Represents a player whose Kurraya is ready for Free Play before a nearby NPC starts.
let clockMs=10000,epochMs=1800000000000,stoppedRootPads=0,visualRefreshes=0;
let activeFret=null,armedTarget=null; // Records realignment of a running figure without creating a browser timer.
const sixEight={numerator:6,denominator:8,groupStarts:[0,3],quarterUnitsPerBeat:0.5,measureQuarterBeats:3,label:'6/8'};
const threeFour={numerator:3,denominator:4,groupStarts:[0],quarterUnitsPerBeat:1,measureQuarterBeats:3,label:'3/4'};
function mixedPhase(quarter) {
  const bar=Math.min(19,Math.floor(quarter/3)),intro=bar<4;
  const beatsBefore=intro?bar*6:24+(bar-4)*3;
  const beatInto=(quarter-bar*3)/(intro?.5:1);
  return {cycleIndex:0,chordWithinCycle:bar,absoluteChord:bar,meter:intro?sixEight:threeFour,
    quarterBeatIntoChord:quarter-bar*3,performanceMeterBeatFloat:beatsBefore+beatInto,
    labMeterOverride:false,absoluteStartMeterBeat:beatsBefore};
} // Predictable seam for the already-covered fixed mixed-meter helper, not a replacement for bridge methods.
const context={
  state,nowMs:()=>clockMs,Date:{now:()=>epochMs},clamp:(v,a,b)=>Math.max(a,Math.min(b,v)),
  autoPickDivision:mode=>mode.endsWith('-16')?4:2,usesAdaptiveFigure:()=>false, FRETTED_PLUCK_MODES:{'arp-forward-8':{division:2},'arp-forward-16':{division:4}}, // Used by the actual automatic-subdivision scheduler.
  automaticPlaybackFretData:()=>activeFret,canUseCompatibilitySampler:()=>false,PULSE_LOOKAHEAD_MS:90,
  armAutomaticPulseAt:target=>{armedTarget=target;state.pluckNextPulseAt=target;},
  stopRootPad:()=>{stoppedRootPads++;state.rootPadVoices=[];},
  stopSong:()=>{state.game.active=false;},
  updateHarmonyVisual:()=>visualRefreshes++,
  applyPerformanceScale:name=>{state.scaleName=name;},
  applyPerformanceTonic:note=>{state.tonicMidi=note;},
  normalizeKurrayaArrangementSteps:(steps,length)=>steps.slice(0,length),
  activeKurrayaSongArrangement:()=>({introSteps:state.kurrayaSongIntroSteps,bodySteps:state.kurrayaSongBodySteps}),
  gameTime:()=>0,gameClockElapsedMs:()=>clockMs-state.game.startTime,
  kurrayaSixEightMeter:()=>sixEight,activeKurrayaLabMeter:()=>null,
  activeSongMeter:()=>threeFour,usesFixedKurrayaHarmony:()=>true,
  fixedKurrayaMixedMeterPhase:mixedPhase,automaticPatternDefinition:()=>({short:'Single'}),
  leftStickModeIds:()=>['direct'],normalizeAutoPickSlots:()=>state.autoPickSlots,
  songTitle:()=> 'When the Kininjis Bloom',
  currentHarmonyStep:clock=>clock.mixedPhase.absoluteChord,
  currentHarmonyData:()=>({chordName:'C major'}),
  FIXED_HARMONY_CYCLE_CHORDS:20,FIXED_HARMONY_CHORD_QUARTER_BEATS:3,
  FIXED_HARMONY_SIX_EIGHT_CHORDS:4,FIXED_HARMONY_THREE_FOUR_CHORDS:16, // Authored 6/8 intro plus 3/4 melody bar guards.
  KURRAYA_DEFAULT_INTRO_STEPS:[0,1,2,3],KURRAYA_DEFAULT_BODY_STEPS:Array(16).fill(0), // Required fallback constants of the real arrangement setter.
  JAM_SYNC_HARD_RESET_MS:120,JAM_SYNC_DRIFT_TOLERANCE_MS:6,TRANSPORT_AUDIO_LOOKAHEAD_MS:90 // Production follower correction and public bridge constants.
}; // All side effects are observable counters or state changes; no real audio, DOM, or timers are created.
vm.runInNewContext(
  'let jamLeaderSync = null;\n' +
  section('  function activeClockBpm() {','  function harmonyElapsedMs() {') + '\n' +
  section('  function pluckIntervalMs(mode) {','  async function playImmediateAutomaticMelody') + '\n' +
  section('  function automaticTapTiming(','  function automaticPlaybackFretData(') + '\n' +
  section('  function nextAutomaticSubdivisionAt(','  function armAutomaticPulseAt(') + '\n' +
  'this.interval=pluckIntervalMs; this.nextSubdivision=nextAutomaticSubdivisionAt; this.tap=automaticTapTiming;\n' +
  'const bridge = {\n' +
  section('    jamLeaderSnapshot() {','    // Kept for standalone Music Lab preview compatibility') +
  section('    getState() {','  };\n\n  init();') +
  '\n}; this.bridge=bridge; this.follower=()=>jamLeaderSync;',
  context
);
const bridge=context.bridge; // Uses the real submitted NPC-follow API and state snapshot method.
const npcIntro=[0,1,2,3],npcBody=Array(16).fill(0);
npcBody[6]=4;
const leader={playing:true,songId:'when-the-kininjis-bloom',sampledEpochMs:epochMs,
  elapsedMs:15000,bpm:120,tonicMidi:48,scaleName:'Pentatonic Minor',
  countInMs:3000,countInBeats:6,introSteps:npcIntro,bodySteps:npcBody}; // NPC is 30 quarter beats into its authored performance.
assert.equal(bridge.followJamLeader({...leader,introSteps:[]}),false,'malformed bars must never override player state');
assert.equal(context.follower(),null,'rejected snapshot must not activate the jam');
assert.equal(bridge.followJamLeader(leader),true,'a valid NPC snapshot establishes the follower');
assert.equal(stoppedRootPads,1,'joining drops the original player bass rather than doubling NPC accompaniment');
assert.equal(state.tonicMidi,48,'player tonic follows the NPC without overwriting solo settings');
assert.equal(state.scaleName,'Pentatonic Minor','player note scale follows the NPC');
assert.equal(state.kurrayaSongBodySteps[6],4,'NPC authored C chord is copied into the live follower');
assert.equal(bridge.getState().bpm,120,'the public performance state advertises NPC tempo, not the old 104 BPM');
assert.equal(context.interval('arp-forward-8'),250,'Auto Pick eighths follow the NPC BPM, not the solo 96 BPM');
assert.equal(context.interval('arp-forward-16'),125,'sixteenths also follow the shared clock');
state.pluckInputMode='arp-forward-8';
assert.equal(context.nextSubdivision(clockMs+70),clockMs+250,'the next automatic pulse follows the NPC transport grid');
activeFret={beatAnchorAt:clockMs,beatMs:625,beatStopAt:clockMs+625};
state.pluckTimer=1;state.pluckStep=7; // A held arpeggio is still sounding when the NPC's clock changes.
assert.equal(bridge.getState().measureIndex,10,'the public measure index resolves the real NPC 3/4 song bar');
assert.equal(bridge.getState().measurePhaseMs,0,'joining at an exact NPC bar starts on that bar beat');
assert.equal(bridge.getState().measureDurationMs,1500,'a 3/4 bar at 120 quarter-BPM lasts 1500 ms');
clockMs+=500; epochMs+=500;
assert.equal(bridge.getState().measurePhaseMs,500,'between sync messages, the shared clock advances smoothly');
assert.equal(bridge.followJamLeader({...leader,elapsedMs:15510,sampledEpochMs:epochMs}),true);
assert.ok(Math.abs(context.follower().elapsedMs-15503.5)<.001,'a 10 ms drift smooths by 35% instead of causing a clock jump');
assert.equal(stoppedRootPads,1,'periodic drift checks must not stop and restart the bass repeatedly');
clockMs+=200;epochMs+=200;
assert.equal(bridge.followJamLeader({...leader,elapsedMs:2500,sampledEpochMs:epochMs}),true,'the song loop can reset sharply');
assert.equal(bridge.getState().measureIndex,1,'the follower resets into the NPC 6/8 intro instead of continuing a stale 3/4 bar');
assert.equal(armedTarget,clockMs+250,'NPC restart rearms a held roll on its new clock');
assert.equal(state.pluckStep,7,'resync preserves the authored arpeggio pattern index');
assert.equal(activeFret.beatMs,500,'held fret adopts the new beat duration');
assert.equal(bridge.getState().measureDurationMs,1500,'the 6/8 measure still contains three quarter-note units');
assert.equal(bridge.getState().measurePhaseMs,1000,'the mixed-meter phase resolves the intro measure offset');
clockMs+=80;epochMs+=80;
assert.equal(context.nextSubdivision(clockMs+70),clockMs+170,'subdivisions keep advancing during the NPC intro, before the melody begins');
assert.equal(bridge.stopJamFollow(),true,'leaving the NPC restores a solo instrument');
assert.equal(bridge.stopJamFollow(),false,'repeated cleanup is idempotent');
assert.equal(context.follower(),null,'no NPC time remains after closing the follower');
assert.equal(state.tonicMidi,36,'the original solo tonic is restored');
assert.equal(state.scaleName,'Major','the original solo note set is restored');
assert.deepEqual(Array.from(state.kurrayaSongIntroSteps),baseIntro,'solo authored intro bars are restored');
assert.equal(bridge.getState().bpm,96,'solo HUD reports the actual free-play harmony BPM, not the songbook BPM');
assert.equal(context.interval('arp-forward-8'),312.5,'Auto Pick resumes the solo tempo after the NPC leaves');
assert.equal(armedTarget,clockMs+312.5,'leaving the leader rephases the active roll onto the solo clock');
state.pluckTimer=null; activeFret=null;
state.game={active:true,startTime:clockMs-750,pauseAccum:0,pausedAt:0,countInBeats:4,countInMs:2400};state.bpm=100;
assert.equal(context.tap(clockMs).errorMs,150,'solo count-in still advances the signed melody-relative timing grid');
assert.equal(context.nextSubdivision(clockMs),clockMs+150,'solo count-in advances eighth-note subdivisions');
state.game={active:false};
// Judgment must precede any awaited sampler startup in the three immediate input paths.
for(const [start,end,judge] of [
  ['  async function triggerNote(','  async function triggerArpeggioStrum(','evaluateGameHit('],
  ['  async function playImmediateAutomaticMelody(','  async function playFrettedPluckPulse(','evaluateGameHit(']
]) {
  const source=section(start,end); // Exercise the actual direct and automatic melody entry points.
  assert.ok(source.indexOf(judge)>=0 && source.indexOf(judge)<source.indexOf('await ensureAudio()'),'physical input is judged before sampler startup');
}
const rotation=section('    const index = clamp(Math.round(indexOverride), 0, 7);','  async function triggerDualArpeggioNote(');
assert.ok(rotation.indexOf('evaluateArpeggioHit(index)')>=0 && rotation.indexOf('evaluateArpeggioHit(index)')<rotation.indexOf('await startSamplerVoice'),'rotation input is judged before sampler startup');
assert.equal(visualRefreshes>=2,true,'jam start and stop refresh the harmony HUD');
// Verify that the current clock, not a stale rendered rectangle, decides a Lyre hit.
const prompt={time:1000,inputType:'note',noteIndex:0,modeOffset:0,state:'pending',
  lyrePath:{topX:40,bottomX:60,topY:10,bottomY:90},
  element:{getBoundingClientRect:()=>({left:500,right:520,top:500,bottom:560,width:20,height:60})}};
const wrongBank={...prompt,time:1200,modeOffset:4}; // A closer prompt must not steal a valid input from another bank.
const hits=[];
const judgeState={visualPreset:'lyre-view',paused:false,hitWindow:170,game:{active:true,travelMs:3000,events:[wrongBank,prompt],attempts:0}};
const judge={state:judgeState,refs:{lyreField:{getBoundingClientRect:()=>({width:400,height:400})}},
  gameTime:()=>1200,scoreGameEvent:(event,time)=>hits.push([event,time]),feedback:()=>{},reportGameplayJudgment:()=>{},updateHUD:()=>{}};
vm.runInNewContext(section('  function eventIsPlayableNow(','  function lyrePromptHasPassedTarget(')+
  section('  function evaluateGameHit(','  function evaluateArpeggioHit(')+
  '\nthis.playable=eventIsPlayableNow;this.hit=evaluateGameHit;',judge);
assert.equal(judge.playable(prompt,1200),true,'the press is inside the projected prompt despite stale visual coordinates');
assert.equal(judge.playable(prompt,1400),false,'the press is outside the projected spatial window');
judge.hit(0,0);
assert.equal(hits.length,1,'overlapping windows still produce exactly one judgment');
assert.equal(hits[0][0],prompt,'the matching bank wins over a closer wrong-bank note');
assert.equal(hits[0][1],1200,'the actual press time determines the grade');
const pausedAudio={state:{paused:true},document:{hidden:false}};
vm.runInNewContext(section('  function playMetronomeClick(','  function midiFrequency(')+'\nthis.click=playMetronomeClick;',pausedAudio);
pausedAudio.click(); // No audio context or follower lookup is allowed through the paused frame fallback.
pausedAudio.state.paused=false;pausedAudio.document.hidden=true;
pausedAudio.click(); // Hidden transport is also silent; explicit Music Lab sample previews retain their force override.
state.bpm=104;state.ambientOnly=true;state.game.active=true;
state.game.songType='when-the-kininjis-bloom';
state.game.startTime=5000;state.game.pauseAccum=0;state.game.pausedAt=0;
const ambient=bridge.jamLeaderSnapshot();
assert.equal(ambient.bpm,104,'NPC snapshots use their own active song tempo');
assert.equal(ambient.elapsedMs,clockMs-5000,'snapshot uses the NPC local monotonic game clock');
assert.equal(ambient.introSteps.length,4,'snapshot includes four authored intro bars');
assert.equal(ambient.bodySteps.length,16,'snapshot includes 16 melody bars');
assert.ok(ambient.introSteps!==state.kurrayaSongIntroSteps,'snapshot does not expose mutable NPC arrangement arrays');
console.log('Live NPC follow bridge, 6/8→3/4 HUD clock, drift correction, resync, bass handoff and solo restore passed.');
