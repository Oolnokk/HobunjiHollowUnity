const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'combat', 'combat-vocalizations.js'), 'utf8');
const animalPlaybackSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'animal-voice-independent-playback.js'), 'utf8');
const voiceOwnerSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'character-voice-owner.js'), 'utf8');
const banditSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'combat', 'combat-bandit.js'), 'utf8');
let now = 0;
let scheduledBreath = null;
let stagedSpec = null;
let stagedAction = null; // Advances the actual action retained by the vocal input gate.
const played = [];
const listeners = new Map();
const docListeners = new Map();

function addListener(map, type, fn) {
  if (!map.has(type)) map.set(type, []);
  map.get(type).push(fn);
}
function emit(map, type, detail) {
  for (const fn of map.get(type) || []) fn({ type, detail });
}

const player = {
  health: 100, maxHealth: 100,
  stamina: 100, maxStamina: 100,
  exhaustion: { active: false, blackStamina: 100 },
};
let W = null;
const abilities = new Map();
function register(id, def) { abilities.set(id, { ...def, id, label: def.label || id }); }

register('swingCombo', {
  category: 'combo', slotFamily: 'tap',
  onTap() {
    W.Combat.beginStagedAction({
      windupS: 0.2, strikeS: 0.1,
      onStrike() { W.__comboStrike = (W.__comboStrike || 0) + 1; },
    });
  },
});
register('opportunistJab', {
  category: 'quickAttack', slotFamily: 'tap',
  onTap() {
    W.Combat.beginStagedAction({
      windupS: 0.07, strikeS: 0.1,
      onStrike() { W.__quickStrike = (W.__quickStrike || 0) + 1; },
    });
  },
});
register('chargedBreaker', {
  category: 'offensiveHold', slotFamily: 'hold',
  onHoldStart() {},
  onHoldEnd() {
    W.Combat.beginStagedAction({
      windupS: 0.3, strikeS: 0,
      onStrike() { W.__heldStrike = (W.__heldStrike || 0) + 1; },
    });
  },
  onHoldCancel() {},
});
register('acceleratingFlurry', {
  category: 'offensiveHold', slotFamily: 'hold',
  onHoldStart() {},
  onHoldUpdate() { // Each Flurry strike is its own staged action fired while the hold continues.
    W.Combat.beginStagedAction({ windupS: 0.05, strikeS: 0.085 });
  },
  onHoldEnd() {},
  onHoldCancel() {},
});

const context = {
  console,
  setTimeout, clearTimeout,
  Math: Object.create(Math),
  performance: { now: () => now },
  Promise,
  JSON,
  CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
  Audio: function Audio() {},
  fetch: async url => {
    if (String(url).includes('combat-vocalizations.json')) return { ok: false, status: 404, json: async () => null };
    throw new Error('audio fetch disabled in harness');
  },
};
context.Math.random = () => 0.99;
context.window = context;
W = context;
context.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
context.window.addEventListener = (type, fn) => addListener(listeners, type, fn);
context.window.dispatchEvent = event => emit(listeners, event.type, event.detail);
context.document = {
  addEventListener: (type, fn) => addListener(docListeners, type, fn),
};
let pitchBackendReady = true; // Tests startup context suspension independently of the audio mock's decoded playback.
context.window.AnimalVoiceIndependentPlayback = {
  readyForIndependentPitch: () => pitchBackendReady,
  playIndependent(url, opts = {}) {
    const entry = { url, ...opts, pitchPreserved: true, stopped: false, fadeOutS: null, handle: null };
    let finished = false;
    const finish = () => { if (finished) return; finished = true; opts.onFinished?.(); };
    const handle = {
      independentPitch: true, // Mirrors the decoded WebAudio voice path so the mobile diagnostic can verify the selected backend.
      stop(fadeOutS = 0) { entry.stopped = true; entry.fadeOutS = fadeOutS; finish(); },
      finish,
    };
    entry.handle = handle;
    played.push(entry);
    return handle;
  },
};
context.window.AudioSystem = {
  gameAudioConfig: () => ({ enabled: true, sfxVolume: 1 }),
  creatureAudioSpatial: entity => ({ panX: entity === player ? 0 : 0.5, extraWetBoost: entity === player ? 0 : 0.2, distance: entity === player ? 0 : 100 }),
  combatAudioSpatial: entity => ({ // Test the real voice engine's behavior when AudioSystem reports a distant, vertically separated NPC.
    panX: entity === player ? 0 : 0.5,
    extraWetBoost: entity === player ? 0 : 0.2,
    distance: entity === player ? 0 : 100,
    gain: entity?.id === 'npc-voice-test' ? 0.25 : 1,
  }),
  playOneShotSfx(cfg, volumeScale, pitch) {
    played.push({ url: cfg.url, volumeScale, pitch });
    return { url: cfg.url };
  },
};
context.window.RuntimeFrameScheduler = {
  register(id, fn) {
    if (id === 'combat-vocalizations-breath') scheduledBreath = fn;
    return () => {};
  },
};
context.window.Combat = {
  deps: { player },
  chargedBreakerData: { MAX_CHARGE_S: 4 },
  abilities: {
    register,
    unregister: id => abilities.delete(id),
    get: id => abilities.get(id) || null,
    listForFamily: family => [...abilities.values()].filter(def => def.slotFamily === family),
  },
  beginStagedAction(spec) {
    stagedSpec = spec;
    stagedAction = { spec, totalS:(spec.windupS||0)+(spec.strikeS||0)+(spec.recoverS||0), t:0, phase:'windup' };
    return stagedAction;
  },
};

vm.createContext(context);
vm.runInContext(voiceOwnerSource, context, { filename: 'character-voice-owner.js' });
vm.runInContext(source, context, { filename: 'combat-vocalizations.js' });

assert(context.window.CombatVocalizations, 'runtime API should install');
assert.ok(Number(context.window.CombatVocalizations.version) >= 5, 'shared combat voice runtime must satisfy the existing v5 API contract across additive version bumps');
assert.equal(typeof scheduledBreath, 'function', 'breath loop should use shared scheduler');

const chargePlan = context.window.CombatVocalizations.chargeRatePlan(1.2, 4, 1.25);
assert(Math.abs(chargePlan.stretchedTempo - 0.3) < 1e-9, 'full charge stretch must be based on clip/target duration, independent of normal voice tempo');
assert(Math.abs((1.2 / chargePlan.stretchedTempo) - 4) < 1e-9, 'full charge vocal must still span exactly 4 seconds when normal voice tempo is not 1x');
assert(Math.abs(chargePlan.catchUpTempo - 2.5) < 1e-9, 'early release must switch to 2x NORMAL tempo, not 2x stretched tempo');
assert(Math.abs(chargePlan.catchUpTempo - chargePlan.stretchedTempo * 2) > 1, 'catch-up tempo must be independent of the stretched tempo');
assert.equal(chargePlan.earlyReleaseNormalSpeedMul, 2);
assert.match(animalPlaybackSource, /renderDecodedIndependentBuffer/, 'combat should reuse the animal-call independent tempo/pitch renderer');
assert.match(animalPlaybackSource, /GENERIC_MAX_SHIFT_SEMITONES = 24/, 'combat may use +14 semitone profiles without raising the animal-call +/-12 ceiling');
assert.match(animalPlaybackSource, /function readyForIndependentPitch\(\)/, 'breathing must have a stable readiness gate for Web Audio startup');
assert.match(animalPlaybackSource, /context\.state === 'interrupted'/, 'mobile interrupted AudioContexts also try to resume before breathing');
assert.match(animalPlaybackSource, /primeAudioContext\(true\)/, 'trusted mobile or keyboard gesture must override a resume request left pending by passive breathing');
assert.match(animalPlaybackSource, /function trimDecodedSilence/, 'shared pitch-preserving playback trims decoded leading/trailing silence before combat timing');
assert.match(animalPlaybackSource, /extraWetBase/, 'generic combat one-shots route through the environmental reverb send without inheriting animal-only extra wetness');
assert.match(source, /__combatVocalWet = window\.EnvironmentalReverb\?\.connectWetNode/, 'custom charge playback also sends into the current environmental reverb space');
assert.match(animalPlaybackSource, /function stop\(fadeOutS = 0\)/, 'shared processed voice handles must support click-safe fade stops');
assert.match(banditSource, /voiceCategory: 'combo'/, 'NPC combo attacks must carry semantic vocal metadata');
assert.match(banditSource, /isComboFinisher:\s*isFinalStep\s*&&\s*finalImpact/, 'NPC combo finishers must carry the final-step and final-impact flags so interior strikes do not get finisher vocalizations');
assert.match(banditSource, /voiceCategory: 'quickAttack'/, 'NPC quick attacks must carry semantic vocal metadata');
assert.match(banditSource, /voiceCategory: 'offensiveHold'/, 'NPC charged attacks must carry semantic vocal metadata');
assert.match(source, /chargeRatePlan\(audibleBuffer\.duration/, 'charge duration math uses the silence-trimmed audible buffer');
assert.equal(context.window.CombatVocalizations.getConfig().utteranceModulation.species.nuhongan.female.pitchSemitones, 14, 'authored Nuhongan female combat voice keeps its +14 semitone profile');
assert.match(source, /AnimalVoiceIndependentPlayback\?\.playIndependent/, 'combat one-shots should route through the animal-call pitch-preserving player');
assert.equal(context.window.CombatVocalizations.liveChargeTargetDurationS('chargedBreaker'), 4, 'live charge should reuse Charged Breaker MAX_CHARGE_S');
assert.equal(context.window.CombatVocalizations.getConfig().chargeSampler, undefined, 'legacy start/middle/end sampler config should be gone');

// Full stamina fast path: no vocal playback.
now = 1000;
scheduledBreath({ timestamp: now });
assert.equal(played.length, 0, '100% stamina must perform no breath playback');

// Non-exhausted low stamina starts immediately and keeps breathing while stamina stays below max.
context.window.__hobunjiPlayerProfile = { appearance: { speciesId: 'nuhongan', gender: 'female' } };
player.stamina = 10;
const beforeBreathing = played.length;
scheduledBreath({ timestamp: 2000 });
assert.equal(played.length, beforeBreathing + 1, 'dropping below max stamina should start breathing immediately');
scheduledBreath({ timestamp: 4000 });
assert.equal(played.length, beforeBreathing + 2, 'breathing should continue on cadence while stamina remains below max without another stamina event');
assert(played.at(-1).url.includes('heavybreath_medium_intensity3'), 'non-exhausted low stamina should top out at intensity 3');
assert(!played.at(-1).url.includes('intensity4') && !played.at(-1).url.includes('intensity5'));
assert.equal(played.at(-1).pitchPreserved, true, 'breath tempo changes must use independent pitch preservation');
assert.equal(played.at(-1).tempo, 1, 'default vocal tempo remains 1x');
assert(played.at(-1).pitchSemitones > 14 && played.at(-1).pitchSemitones < 14.3, 'breathing retains its subtle variation on top of the Nuhongan female species pitch shift');
assert.equal(context.window.CombatVocalizations.debugSnapshot().lastBreath.independentPitch, true, 'breathing debug records an actual independent pitch handle');
const breathBackendHandle = played.at(-1).handle; // Simulates a decoded renderer switching to a native fallback after the call already returned.
breathBackendHandle.independentPitch = false;
assert.equal(context.window.CombatVocalizations.debugSnapshot().lastBreath.independentPitch, false, 'mobile breath diagnostic reflects asynchronous renderer fallback');
breathBackendHandle.independentPitch = true;
played.at(-1).handle.finish();
pitchBackendReady = false;
const beforeDeferredBreath = played.length; // Simulates the first breath arriving before Android/desktop AudioContext resume settles.
scheduledBreath({ timestamp: 10000 });
assert.equal(played.length, beforeDeferredBreath, 'breathing must not fall back to native unpitched playback during audio unlock');
assert.equal(W.CombatVocalizations.debugSnapshot().lastBreath.reason, 'audio-context-pending');
assert.equal(W.CombatVocalizations.debugSnapshot().lastBreath.suppressed, true);
pitchBackendReady = true;
scheduledBreath({ timestamp: 10100 });
assert.equal(played.length, beforeDeferredBreath + 1, 'breathing retries promptly after the pitch-preserving backend becomes ready');
assert(played.at(-1).pitchSemitones > 14 && played.at(-1).pitchSemitones < 14.3, 'deferred breath retains the same species pitch shift');
played.at(-1).handle.finish();
assert.equal(played.at(-1).trimSilence, true, 'combat vocals request decoded silence trimming');
assert.equal(played.at(-1).tailPadS, 0, 'combat vocals add no artificial silent tail after trimming');

// Exhausted state can reach intensity 5.
player.exhaustion.active = true;
scheduledBreath({ timestamp: 20000 });
assert(played.at(-1).url.includes('heavybreath_intensity5'), 'exhausted breathing should allow intensity 5');

// Direct damage always vocalizes immediately.
player.health = 70;
const beforeDirect = played.length;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -30, immediate: true, reason: 'damage' });
assert.equal(played.length, beforeDirect + 1);
assert(played.at(-1).url.includes('sfx_pain_'));

// Affliction pain must win against a grunt, but never duplicate its flagged damage event.
played.at(-1).handle.finish();
now = 22000;
const punishmentOwner = W.CharacterVoiceOwner.request(player, { kind: 'active', priority: W.CharacterVoiceOwner.priorities.active });
const beforePunishment = played.length;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -5, immediate: true, actionPunishment: true });
assert.equal(played.length, beforePunishment, 'tagged Wounded/Infected events do not double-play');
W.CombatVocalizations.playAfflictionPunishment(player, 5, 'staminaSpend');
assert.equal(played.length, beforePunishment + 1, 'action punishment vocalizes over the action grunt');
assert.equal(punishmentOwner.preempted, true);
assert(played.at(-1).url.includes('sfx_pain_'));
assert.equal(W.CombatVocalizations.debugSnapshot().lastPain.cause, 'staminaSpend');
W.CombatVocalizations.playAfflictionPunishment(player, 1, 'staminaSpend');
assert.equal(played.length, beforePunishment + 1, 'continuous punishment is throttled');
played.at(-1).handle.finish();
now += 501;
W.CombatVocalizations.playAfflictionPunishment(player, 2, 'windblownStamina');
assert.equal(played.length, beforePunishment + 2, 'punishment repeats at the authored cadence');
played.at(-1).handle.finish();

// DoT vocalizations throttle to the authored half-second cadence.
now = 30000;
const beforeDot = played.length;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -1, immediate: false, reason: 'resource-tick' });
now = 30499;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -1, immediate: false, reason: 'resource-tick' });
assert.equal(played.length, beforeDot + 1, 'second DoT tick inside half a second must be silent');
now = 30501;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -1, immediate: false, reason: 'resource-tick' });
assert.equal(played.length, beforeDot + 2, 'DoT pain should repeat after half a second');

// Combo strikes use attackgrunt, quick/held strikes use releasegrunt.
abilities.get('swingCombo').onTap();
assert(stagedSpec, 'wrapped combo should still stage');
const beforeCombo = played.length;
stagedSpec.onStrike();
assert.equal(context.window.__comboStrike, 1, 'original combo strike must still execute');
assert(W.CombatVocalizations.debugSnapshot().lastStrike.url.includes('sfx_attackgrunt_1'));
assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastStrike.durationS-0.1)<1e-9);

abilities.get('opportunistJab').onTap();
const beforeQuick = played.length;
stagedSpec.onStrike();
assert.equal(context.window.__quickStrike, 1, 'original quick strike must still execute');
assert(W.CombatVocalizations.debugSnapshot().lastStrike.url.includes('sfx_releasegrunt'));
assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastStrike.durationS-0.1)<1e-9);

abilities.get('chargedBreaker').onHoldStart();
abilities.get('chargedBreaker').onHoldEnd();
const beforeHeld = played.length;
stagedSpec.onStrike();
assert.equal(context.window.__heldStrike, 1, 'original held strike must still execute');
assert(W.CombatVocalizations.debugSnapshot().lastStrike.url.includes('sfx_releasegrunt'));


// Release grunts may layer through the next attack's windup without cutting off their predecessors.
W.CharacterVoiceOwner.stop(player, 0); // Earlier timed strike fixtures deliberately leave claims active; isolate this overlap probe.
const releaseA = W.CombatVocalizations.playStrikeGrunt(player, 'quickAttack', 'overlap-a');
const releaseEntryA = played.at(-1);
const releaseB = W.CombatVocalizations.playStrikeGrunt(player, 'offensiveHold', 'overlap-b');
const releaseEntryB = played.at(-1);
assert(releaseA?.claim && releaseB?.claim, 'each release starts an owned voice');
assert.equal(releaseEntryA.stopped, false, 'second release must not interrupt first release');
assert.equal(W.CombatVocalizations.debugSnapshot().activeReleaseGrunts, 2);
const followupWindup = W.CombatVocalizations.beginCharge({ entity: player, abilityId: 'overlap-windup', targetDurationS: 0.2, preserveGroup: 'release-grunt' });
assert.equal(releaseEntryA.stopped, false, 'next attack windup must preserve the first release');
assert.equal(releaseEntryB.stopped, false, 'next attack windup must preserve the second release');
const releaseC = W.CombatVocalizations.playStrikeGrunt(player, 'quickAttack', 'overlap-c');
const releaseEntryC = played.at(-1);
assert(releaseC?.claim);
assert.equal(followupWindup.cancelled, true, 'release preempts the charge windup');
assert.equal(releaseEntryA.stopped, false);
assert.equal(releaseEntryB.stopped, false);
assert.equal(W.CombatVocalizations.debugSnapshot().activeReleaseGrunts, 3);
releaseEntryA.handle.finish();
assert.equal(W.CombatVocalizations.debugSnapshot().activeReleaseGrunts, 2, 'finishing older release does not free younger voices');
releaseEntryB.handle.finish();
releaseEntryC.handle.finish();
assert.equal(W.CombatVocalizations.debugSnapshot().activeReleaseGrunts, 0);

// One owned voice per character: active grunts beat pain and breathing.
const priorityPlayer = context.window.CombatVocalizations.playStrikeGrunt(player, 'combo', 'priority-test');
const activeEntry = played.at(-1);
const beforeSuppressedPain = played.length;
emit(listeners, 'hobunji-resource-change', { entity: player, delta: -3, immediate: true, reason: 'priority-test-hit' });
assert.equal(played.length, beforeSuppressedPain, 'damage vocal must not overlap an active grunt from the same character');
player.stamina = 5;
scheduledBreath({ timestamp: 41000 });
assert.equal(played.length, beforeSuppressedPain, 'breathing must not overlap an active grunt from the same character');
activeEntry.handle.finish();
scheduledBreath({ timestamp: 41150 });
assert.equal(played.length, beforeSuppressedPain + 1, 'suppressed breathing should retry promptly after the active voice releases');
played.at(-1).handle.finish();

// NPCs use the same species/gender modulation, spatial acoustics, damage voice,
// breathing loop, and staged attack grunts as the player.
const npc = {
  id: 'npc-voice-test', name: 'NPC Voice Test', x: 12, y: 7, areaId: 'test-area',
  health: 80, maxHealth: 100, stamina: 35, maxStamina: 100,
  exhaustion: { active: false, blackStamina: 100 },
  rosterRecord: { appearance: { speciesId: 'tletingan', gender: 'female' } },
};
now = 50000;
const beforeNpcPain = played.length;
emit(listeners, 'hobunji-resource-change', { entity: npc, delta: -5, immediate: true, reason: 'npc-hit' });
assert.equal(played.length, beforeNpcPain + 1, 'humanoid NPC direct damage should vocalize');
assert(played.at(-1).pitchSemitones > 7.5, 'NPC pain uses the NPC species/gender pitch profile');
assert.equal(played.at(-1).panX, 0.5, 'NPC voice uses world-position stereo panning');
assert.equal(played.at(-1).extraWetBoost, 0.2, 'NPC voice uses distance-aware environmental wet boost');
assert.equal(played.at(-1).area, 'test-area', 'NPC voice forwards its physical area to reverb');
assert.equal(played.at(-1).volume, 0.9 * 0.25, 'distant NPC pain uses 3D attenuation instead of full local volume');
assert(played.at(-1).lowpassHz < 18000, 'far NPC pain loses direct high frequencies');
played.at(-1).handle.finish();

const beforeNpcPunishment = played.length;
W.CombatVocalizations.playAfflictionPunishment(npc, 4, 'staminaSpend');
assert.equal(played.length, beforeNpcPunishment + 1, 'NPC punishment uses the same pain path');
assert(played.at(-1).pitchSemitones > 7.5, 'NPC punishment preserves species/gender pitch');
assert.equal(played.at(-1).panX, 0.5, 'NPC punishment remains spatial');
played.at(-1).handle.finish();

scheduledBreath({ timestamp: 51000 });
assert(played.at(-1).url.includes('heavybreath_'), 'tracked winded NPC should emit heavy breathing');
assert(played.at(-1).pitchSemitones > 7.5, 'NPC breathing uses NPC species/gender pitch');
played.at(-1).handle.finish();

const npcAttackBefore = played.length;
context.window.Combat.beginStagedAction({
  windupS: 0.1, strikeS: 0.05,
  data: { isBandit: true, attacker: npc, voiceCategory: 'combo', voiceAbilityId: 'swingCombo' },
  onStrike() { context.window.__npcStrike = (context.window.__npcStrike || 0) + 1; },
});
stagedSpec.onStrike();
assert.equal(context.window.__npcStrike, 1, 'NPC original staged strike still executes');
assert(W.CombatVocalizations.debugSnapshot().lastStrike.url.includes('sfx_attackgrunt_1'));
assert.equal(W.CombatVocalizations.debugSnapshot().lastStrike.category,'combo');

const debug = context.window.CombatVocalizations.debugSnapshot();
assert(debug.wrappedAbilities.some(entry => entry.id === 'swingCombo'));
assert(debug.wrappedAbilities.some(entry => entry.id === 'chargedBreaker'));

console.log('combat vocalizations: ok');

player.stamina = player.maxStamina; // Keep the probe focused on NPC playback.
player.exhaustion.active = false;
for (const entry of played) entry.handle?.finish();
context.window.Combat.deps.getCurrentArea = () => 'another-map';
const beforeOffMapBreath = played.length; // An old-map NPC must be removed, not merely silenced for one frame.
scheduledBreath({ timestamp:90000 });
assert.equal(played.length, beforeOffMapBreath, 'off-map NPC does not breathe into the current map');
assert.equal(W.CombatVocalizations.debugSnapshot().trackedNpcBreathers, 0);
context.window.Combat.deps.getCurrentArea = () => npc.areaId;
emit(listeners, 'hobunji-resource-change', {entity:npc,delta:-1,immediate:true});
assert.equal(W.CombatVocalizations.debugSnapshot().trackedNpcBreathers, 1);
W.CombatVocalizations.forgetEntity(npc);
assert.equal(W.CombatVocalizations.debugSnapshot().trackedNpcBreathers, 0, 'despawn releases retained NPC references');
assert.equal(played.at(-1).stopped, true, 'despawn fades the current NPC voice');

// Voice uses authored visual timing but cannot change gameplay recovery, time or eligibility.
emit(docListeners, 'hobunjiPlayerReady');
let visualRemainingS = 1.3;
let authoritativeGate = 1;
W.Combat.attackStartDelayS = () => authoritativeGate; // Real Combat gate is exercised in test-player-attack-timing.
W.Combat.deps.getWeaponAttackTimeline=()=>({remainingS:visualRemainingS,activeRemainingS:Math.max(0,visualRemainingS-0.3),windupRemainingS:0.2,strikeRemainingS:Math.max(0,visualRemainingS-1.0),holdEndRemainingS:Math.max(0,visualRemainingS-0.3)});
W.AudioSystem.gameAudioConfig=()=>({enabled:false});
abilities.get('swingCombo').onTap();
assert.equal(W.CombatVocalizations.attackStartDelayS(),1,'muted voice exposes the core gate');
assert.equal(stagedSpec.recoverS,undefined,'audio must not extend gameplay recovery');
const beforePhase = W.CombatVocalizations.debugSnapshot().lastStrike;
stagedSpec.onUpdate({t:0.19});
assert.deepEqual(W.CombatVocalizations.debugSnapshot().lastStrike,beforePhase);
stagedSpec.onUpdate({t:0.2});
assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastStrike.durationS-0.8)<1e-9,'release voice still spans the authored visual strike and hold');
assert.equal(W.CombatVocalizations.debugSnapshot().lastStrike.category,'combo');
stagedSpec.onStrike({t:0.3});
assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastStrike.durationS-0.8)<1e-9,'impact does not restart the voice');
authoritativeGate=0;
assert.equal(W.CombatVocalizations.attackStartDelayS(),0,'audio cannot reinstate the gate during the cosmetic tail');
assert.equal(W.CombatVocalizations.attackQueueOpen(),true,'audio never rejects windup buffering');
const slowAction=stagedAction;
now+=5000;
slowAction.t=0.04;
stagedSpec.onUpdate(slowAction);
assert.equal(slowAction.t,0.04,'audio cannot advance the gameplay clock or bypass hit-stop');
stagedSpec.onComplete(slowAction);
slowAction.phase='done';
// Flurry: one utterance per strike, mapped over its whole Windup -> Strike -> hold.
W.Combat.deps.getWeaponAttackTimeline=()=>({remainingS:0.8,activeRemainingS:0.4,windupRemainingS:0.05,strikeRemainingS:0.135,holdEndRemainingS:0.6});
abilities.get('acceleratingFlurry').onHoldUpdate();
const flurryVoice = W.CombatVocalizations.debugSnapshot().lastStrike;
assert.equal(flurryVoice.abilityId,'acceleratingFlurry','the strike utterance starts with the strike, not after a separate windup grunt');
assert(Math.abs(flurryVoice.durationS-0.6)<1e-9,'one utterance spans the strike\'s windup, strike and hold');
stagedSpec.onComplete(stagedAction);
stagedAction.phase='done';
console.log('shared animation timeline voice and queue timing: ok');

const gameSource = fs.readFileSync(path.join(__dirname,'..','docs','game.js'),'utf8'); // Executes the real visual timeline bridge, including explicit and automatic hold endpoints.
const timelineContext = {activeTool:'weapon',combatSwingAnim:'thrust',toolSwingT:1.3,toolSwingDur:1.3,combatSwingWindupFrac:0.2/1.3,combatSwingStrikeFrac:0.3/1.3,combatSwingHoldS:0.7,combatSwingHeld:false}; // Animation clock at Neutral.
vm.createContext(timelineContext);
vm.runInContext(gameSource.slice(gameSource.indexOf('      function getWeaponAttackTimeline('),gameSource.indexOf('      // Ranged actions supply separate load/fire pose sets')),timelineContext);
assert.equal(timelineContext.getWeaponAttackTimeline().remainingS,1.3);
assert(Math.abs(timelineContext.getWeaponAttackTimeline().activeRemainingS-0.65)<1e-9,'input gate ends halfway through the 0.7s hold');
assert(Math.abs(timelineContext.getWeaponAttackTimeline().strikeRemainingS-0.3)<1e-9);
assert(Math.abs(timelineContext.getWeaponAttackTimeline().holdEndRemainingS-1)<1e-9,'release voice maps through the end of the 0.7s hold');
assert(Math.abs(timelineContext.getWeaponAttackTimeline().windupRemainingS-0.2)<1e-9);
timelineContext.toolSwingT=1.1;
assert(Math.abs(timelineContext.getWeaponAttackTimeline().windupRemainingS)<1e-9,'Windup endpoint begins the second sound');
assert.equal(timelineContext.getWeaponAttackTimeline().remainingS,1.1,'second phase includes strike, hold, and return');
assert(Math.abs(timelineContext.getWeaponAttackTimeline().strikeRemainingS-0.1)<1e-9,'inputs still ignored before the Strike pose');
timelineContext.toolSwingT=0.3;
assert.equal(timelineContext.getWeaponAttackTimeline().activeRemainingS,0,'mid-hold releases input while the hold and return animation continue');
timelineContext.combatSwingHoldS=0;
timelineContext.toolSwingT=1.3;
assert(Math.abs(timelineContext.getWeaponAttackTimeline().activeRemainingS-0.45)<1e-9,'automatic holds release input at their midpoint too');
timelineContext.combatSwingStrikeFrac=1;
assert(Math.abs(timelineContext.getWeaponAttackTimeline().activeRemainingS-1.3)<1e-9,'the gate never ends before the Strike pose');
timelineContext.toolSwingT=0;
assert.equal(timelineContext.getWeaponAttackTimeline(),null,'reaching Neutral releases the animation gate');

// Every authored species/gender retains its attack modulation; ordinary skeletons only vocalize when alerted or attacking.
const combatStateStart = banditSource.indexOf('  function setCombatExpression(entity, active)'); // Exercise the shipped humanoid-hostile combat-state entry point, not just a test-only audio method.
const combatStateEnd = banditSource.indexOf('  // ── Combatant', combatStateStart); // Isolate the real exported function without loading the BanditCombat rendering dependencies.
assert(combatStateStart >= 0 && combatStateEnd > combatStateStart, 'shared hostile combat-state function is available');
const skeletonStateContext = vm.createContext({ window: { CombatVocalizations: W.CombatVocalizations } }); // Fake portrait is intentionally absent: alert audio must not depend on a visible frown canvas.
vm.runInContext(banditSource.slice(combatStateStart, combatStateEnd), skeletonStateContext);

W.AudioSystem.gameAudioConfig = () => ({ enabled: true, sfxVolume: 1 });
for (const entry of played) entry.handle?.finish();
for (const [speciesId, genders] of Object.entries(W.CombatVocalizations.getConfig().utteranceModulation.species)) {
  for (const [gender, profile] of Object.entries(genders)) {
    const actor = { // Fresh actor isolates cadence/voice ownership for each authored profile.
      id: `voice-${speciesId}-${gender}`, health: 80, maxHealth: 100, stamina: 50, maxStamina: 100,
      appearance: { speciesId, gender },
    };
    const isSkeleton = speciesId === 'mao-ao-skeleton' || speciesId === 'harlyao-skeleton'; // Both ordinary skeleton species use the dedicated shared shriek recording.
    const expectedGain = isSkeleton ? 1 : profile.gain; // Their old human-vocal modulation muted them; their new special voice is audible.
    const expectedPitch = profile.pitchSemitones + (isSkeleton ? 3 : 1.5); // Math.random() = 0.99 selects +3 of the seven shriek semitone variants, and the top (+span) of the five ordinary grunt pitch steps.
    const expectedTempo = profile.tempo; // The incomplete "3x" phrase must not introduce any skeleton speed change.
    const skeletonShriekUrl = 'assets/audio/sfx/utterances/sfx_skeletonshriek_1.ogg'; // Verified shipped OGG source and runtime routing target.
    for (const category of ['combo', 'quickAttack', 'offensiveHold']) {
      W.CombatVocalizations.playStrikeGrunt(actor, category, 'profile-audit');
      assert(Math.abs(played.at(-1).pitchSemitones - expectedPitch) < 1e-9, `${actor.id}/${category} pitch`);
      assert.equal(played.at(-1).tempo, expectedTempo);
      assert.equal(played.at(-1).volume, Math.min(1, 0.86 * expectedGain));
      if (isSkeleton) assert.equal(played.at(-1).url, skeletonShriekUrl, 'skeleton attack uses the skeleton shriek');
      played.at(-1).handle.finish();
    }
    if (isSkeleton) {
      const silentStart = played.length; // Impact, DoT, stamina and dodge must not produce a shriek or a human fallback voice.
      emit(listeners, 'hobunji-resource-change', { entity: actor, delta: -1, immediate: true });
      emit(listeners, 'hobunji-resource-change', { entity: actor, delta: -1, immediate: false });
      assert.equal(W.CombatVocalizations.playDodge(actor), null, 'skeleton dodge is silent');
      scheduledBreath({ timestamp: 100000 });
      assert.equal(played.length, silentStart, `${actor.id} stays silent when hurt, winded, or dodging`);
      assert.equal(W.CombatVocalizations.debugSnapshot().trackedNpcBreathers, 0, 'skeleton stamina never joins the NPC breathing scheduler');
      skeletonStateContext.setCombatExpression(actor, true);
      assert.equal(played.length, silentStart + 1, 'entering combat raises exactly one skeleton alarm');
      assert.equal(played.at(-1).url, skeletonShriekUrl);
      assert.equal(W.CombatVocalizations.debugSnapshot().lastAlert.entity, actor.id, 'mobile debug records the skeleton alarm');
      skeletonStateContext.setCombatExpression(actor, true);
      emit(listeners, 'hobunji-resource-change', { entity: actor, delta: -4, immediate: true });
      assert.equal(played.length, silentStart + 1, 'staying in combat and taking hits never raises duplicate alarms');
      played.at(-1).handle.finish();
      skeletonStateContext.setCombatExpression(actor, false);
      skeletonStateContext.setCombatExpression(actor, true);
      assert.equal(played.length, silentStart + 2, 'leaving and re-entering combat rearms the next alarm');
      played.at(-1).handle.finish();
      W.CombatVocalizations.forgetEntity(actor);
      continue;
    }
    emit(listeners, 'hobunji-resource-change', { entity: actor, delta: -1, immediate: true });
    assert(Math.abs(played.at(-1).pitchSemitones - expectedPitch) < 1e-9, `${actor.id}/pain pitch`);
    assert.equal(played.at(-1).tempo, expectedTempo);
    assert.equal(played.at(-1).volume, Math.min(1, 0.9 * expectedGain));
    if (isSkeleton) assert.equal(played.at(-1).url, skeletonShriekUrl, 'skeleton pain uses the skeleton shriek');
    played.at(-1).handle.finish();
    scheduledBreath({ timestamp: 100000 });
    assert(isSkeleton ? played.at(-1).url === skeletonShriekUrl : played.at(-1).url.includes('heavybreath_'), 'skeleton breathing uses the shriek, other humanoids retain breath audio');
    assert(Math.abs(played.at(-1).pitchSemitones - (isSkeleton ? expectedPitch : profile.pitchSemitones + 0.22)) < 1e-9, `${actor.id}/breath pitch`);
    assert.equal(played.at(-1).tempo, expectedTempo);
    assert.equal(played.at(-1).volume, Math.min(1, 0.72 * expectedGain));
    const breathEntry = played.at(-1); // Dodge must preempt this actor's breathing with the shared click-safe handoff.
    const dodge = W.CombatVocalizations.playDodge(actor); // Captures the actual independent tempo/pitch request.
    assert.equal(breathEntry.stopped, true);
    assert(isSkeleton ? played.at(-1).url === skeletonShriekUrl : played.at(-1).url.endsWith('sfx_pain_intensity1.m4a'));
    assert(Math.abs(played.at(-1).pitchSemitones - expectedPitch) < 1e-9, `${actor.id}/dodge pitch`);
    assert.equal(played.at(-1).tempo, expectedTempo / 0.75);
    assert.equal(played.at(-1).volume, Math.min(1, 0.9 * expectedGain));
    assert.equal(dodge.durationScale, 0.75);
    assert.equal(W.CharacterVoiceOwner.current(actor).kind, 'active');
    assert.equal(W.CombatVocalizations.debugSnapshot().lastDodge.intensity, 1);
    W.CombatVocalizations.forgetEntity(actor);
  }
}
// All live Rootledoot ranks use the same extended pitch for ordinary grunts, pain, breath and dodge.
for(const rank of ['grunt','lieutenant','captain']){
  const actor={id:'root-voice-'+rank,health:80,maxHealth:100,stamina:50,maxStamina:100,rootledoot:true,rootledootBig:rank==='captain',enemyClass:'rootledoot',rosterRecord:{rootledoot:true,appearance:{speciesId:'mao-ao',gender:'male'}}};
  const before=played.length;
  W.CombatVocalizations.playStrikeGrunt(actor,'combo','root-audit');
  assert.equal(played.length,before+1);
  assert.equal(played.at(-1).pitchSemitones,28.5);
  assert.equal(played.at(-1).pitchMaxSemitones,30);
  played.at(-1).handle.finish();
  emit(listeners,'hobunji-resource-change',{entity:actor,delta:-1,immediate:true});
  assert.equal(played.at(-1).pitchSemitones,28.5);
  assert.equal(played.at(-1).pitchMaxSemitones,30);
  played.at(-1).handle.finish();
  scheduledBreath({timestamp:100000});
  assert(Math.abs(played.at(-1).pitchSemitones-27.22)<1e-9);
  assert.equal(played.at(-1).pitchMaxSemitones,30);
  W.CombatVocalizations.playDodge(actor);
  assert.equal(played.at(-1).pitchSemitones,28.5);
  assert.equal(played.at(-1).pitchMaxSemitones,30);
  W.CombatVocalizations.forgetEntity(actor);
}
assert.equal(W.CombatVocalizations.playDodge(null), null, 'missing actors are ignored');
assert.equal(W.CombatVocalizations.playDodge({}), null, 'animals do not acquire humanoid dodge vocals');
W.AudioSystem.gameAudioConfig = () => ({ enabled: false });
const beforeMutedDodge = played.length; // Muted audio must not queue a dodge utterance.
assert.equal(W.CombatVocalizations.playDodge(player), null);
assert.equal(played.length, beforeMutedDodge);
W.AudioSystem.gameAudioConfig = () => ({ enabled: true, sfxVolume: 1 });

// A missing independent renderer must still transpose the voice in emergency native playback.
W.AnimalVoiceIndependentPlayback = null;
W.Audio = function Audio(url) { // Captures HTMLAudioElement properties without requiring a browser.
  this.src = url;
  this.addEventListener = () => {};
  this.play = () => Promise.resolve();
};
W.__hobunjiPlayerProfile = { appearance: { speciesId: 'mashtzarr', gender: 'male' } };
const nativeDodge = W.CombatVocalizations.playDodge(player); // Native-only browsers couple speed/pitch, but keep authored voice identity.
assert.equal(nativeDodge.snd.preservesPitch, false);
assert(Math.abs(nativeDodge.snd.playbackRate - ((1 / 0.75) * Math.pow(2, (-6 + 1.5) / 12))) < 1e-9);
assert.equal(nativeDodge.independentPitch, false);
W.CharacterVoiceOwner.release(nativeDodge.claim);
player.stamina = 5;
scheduledBreath({ timestamp: 150000 });
assert.equal(W.CombatVocalizations.debugSnapshot().lastBreath.reason, 'pitch-renderer-loading', 'breathing waits for an asynchronously loading pitch renderer');
assert.equal(W.CombatVocalizations.debugSnapshot().lastBreath.suppressed, true);
now += 6000; // Simulates an unavailable module after the bounded startup retry window.
scheduledBreath({ timestamp: 150100 });
const nativeBreathDebug = W.CombatVocalizations.debugSnapshot().lastBreath; // Confirms that the native-only path still transposes a winded player's voice.
assert.equal(nativeBreathDebug.independentPitch, false);
assert(Math.abs(nativeBreathDebug.pitchSemitones - (-6 + 0.22)) < 1e-9, 'native breathing retains the authored Mashtzarr male pitch shift and subtle randomized variation');
assert.equal(W.CharacterVoiceOwner.current(player)?.kind, 'breath');
W.CharacterVoiceOwner.stop(player, 0);

// Execute the real ordinary dodge entry point, including all its early exits.
const dodgeActor = { x: 0, y: 0, angle: 0, inputStrength: 1, inputX: 1, inputY: 0, stamina: 100 }; // Isolated player for the authoritative game.js action.
let ordinaryDodgeCalls = 0; // Counts audio calls from successful dodge starts only.
const dodgeContext = vm.createContext({
  window: { CombatVocalizations: { playDodge(actor) { assert.equal(actor, dodgeActor); ordinaryDodgeCalls++; } } },
  player: dodgeActor, DODGE_STAMINA_COST: 18, DODGE_DUR_S: 0.22, DODGE_COOLDOWN_S: 0.5, DODGE_IFRAME_MS: 250,
  beginSomersaultRecovery: () => true, performance: { now: () => 0 }, Math,
}); // Exact closure dependencies needed by performDodge.
vm.runInContext(gameSource.slice(gameSource.indexOf('      function performDodge(backwardWhenIdle = false)'), gameSource.indexOf('      // Dodge owns evasion', gameSource.indexOf('      function performDodge(backwardWhenIdle = false)'))), dodgeContext);
assert.equal(dodgeContext.performDodge(), true);
assert.equal(ordinaryDodgeCalls, 1);
assert.equal(dodgeContext.performDodge(), false);
assert.equal(ordinaryDodgeCalls, 1, 'an already active dodge does not vocalize again');
dodgeActor.dodging = false;
assert.equal(dodgeContext.performDodge(), false);
assert.equal(ordinaryDodgeCalls, 1, 'cooldown rejection does not vocalize');
dodgeActor.dodgeCooldownT = 0;
dodgeContext.window.Mounts = { rideState: 'mounted' };
assert.equal(dodgeContext.performDodge(), false);
assert.equal(ordinaryDodgeCalls, 1, 'mounted rejection does not vocalize');
dodgeContext.window.Mounts = null;
dodgeActor.prone = true;
assert.equal(dodgeContext.performDodge(), true);
assert.equal(ordinaryDodgeCalls, 1, 'prone recovery is not an evasive dodge');
console.log('all species/gender combat voice profiles, dodge duration, native fallback, and ordinary dodge trigger: ok');

(async () => {
  await W.CombatVocalizations.configPromise;
  const renders = []; // Captures the actual decoded charge/release renderer inputs.
  const outputs = []; // Captures the gain applied to each timed vocal output.
  const audioContext = { // Minimal Web Audio graph executes the real timed combat playback path.
    currentTime: 0, state: 'running', destination: {},
    decodeAudioData(_bytes, done) { done({ duration: 1.2 }); },
    createBufferSource() { return { playbackRate: {}, stopped: false, connect() {}, start() {}, stop() { this.stopped = true; }, disconnect() {} }; },
    createGain() {
      const output = { gain: { value: 1 }, connect() {}, disconnect() {} }; // Captures the authored species gain used by chargeOutputGain.
      outputs.push(output);
      return output;
    },
  };
  W.AudioContext = function AudioContext() { return audioContext; };
  W.fetch = async url => String(url).includes('combat-vocalizations.json')
    ? { ok: false }
    : { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
  W.AnimalVoiceIndependentPlayback = {
    renderDecodedIndependentBuffer: async (buffer, _ctx, options) => {
      renders.push(options);
      return { buffer, playbackRate: Math.pow(2, options.pitchSemitones / 12), durationS: buffer.duration / options.tempo };
    },
    trimDecodedSilence: buffer => ({ buffer, trimStartS: 0, trimEndS: 0 }),
  };
  await W.CombatVocalizations.reloadConfig();
  for (const [speciesId, genders] of Object.entries(W.CombatVocalizations.getConfig().utteranceModulation.species)) {
    for (const [gender, profile] of Object.entries(genders)) {
      const actor = { appearance: { speciesId, gender } }; // Fresh humanoid owns each timed charge and release separately.
      const isSkeleton = speciesId === 'harlyao-skeleton' || speciesId === 'mao-ao-skeleton'; // Timed skeleton vocals also use their new special source and audible volume.
      for (const category of ['charge', 'combo', 'quickAttack', 'offensiveHold']) {
        const token = W.CombatVocalizations.beginCharge({ // Unique release URL avoids pre-existing failed-decode entries from the offline harness.
          entity: actor, category, targetDurationS: 0.6,
          ...(category === 'charge' ? { catchUpOnRelease: true } : { assetUrl: `${speciesId}-${gender}-${category}.m4a` }),
        });
        for (let turn = 0; turn < 20 && !token.ready && !token.done; turn++) await Promise.resolve();
        assert.equal(token.ready, true, `${speciesId}/${gender}/${category} renders`);
        assert(Math.abs(token.pitchSemitones - (profile.pitchSemitones + (isSkeleton ? 3 : 1.5))) < 1e-9, `${speciesId}/${gender}/${category} modulation`);
        assert.equal(token.output.gain.value, 0.86 * (isSkeleton ? 1 : profile.gain), 'timed voice master preserves the enabled special skeleton recording');
        assert.equal(token.output.__combatVocalDistanceGain?.gain.value, 1, 'distance-following attenuation is a separate gain node');
        assert.equal(renders.at(-1).pitchSemitones, token.pitchSemitones);
        assert.equal(token.normalTempo, profile.tempo);
        if (category === 'charge') {
          assert.equal(token.catchUpTempo, profile.tempo * 2); // Existing charge catch-up behavior is independent of skeleton vocal identity.
          W.CombatVocalizations.releaseCharge(token);
        }
        token.source.onended();
      }
    }
  }
  const rootTimed={id:'root-timed',health:80,rootledoot:true,rosterRecord:{rootledoot:true,appearance:{speciesId:'mao-ao',gender:'male'}}}; // Real timed attack and prewarm must pass the same extended pitch limit.
  const beforeRootRender=renders.length;
  const preset=W.CombatVocalizations.prewarmStrikeGrunt(rootTimed,'combo',.6);
  for(let turn=0;turn<30&&renders.length===beforeRootRender;turn++)await Promise.resolve();
  assert(renders.length>beforeRootRender,'Rootledoot prewarm actually renders');
  const prewarmOpts=renders.at(-1);
  assert.equal(prewarmOpts.pitchSemitones,28.5);
  assert.equal(prewarmOpts.pitchMaxSemitones,30);
  const rootToken=W.CombatVocalizations.playStrikeGrunt(rootTimed,'combo','root-timed',.6,0,preset);
  // playStrikeGrunt returns its diagnostic record, not the live token; wait for the recorded timed render.
  for(let turn=0;turn<30&&renders.length===beforeRootRender+1;turn++)await Promise.resolve();
  assert(renders.length>beforeRootRender+1,'Rootledoot timed strike actually renders');
  assert.equal(renders.at(-1).pitchSemitones,prewarmOpts.pitchSemitones);
  assert.equal(renders.at(-1).pitchMaxSemitones,prewarmOpts.pitchMaxSemitones);
  assert.equal(renders.at(-1).tempo,prewarmOpts.tempo);
  W.CombatVocalizations.forgetEntity(rootTimed);
  // Exercise the real staged NPC vocal hook: ordinary skeleton combo steps should have
  // ONE shortened shriek across a living NPC's entire combined windup-and-strike vocal window, with no pitch shift.
  const livingComboActor = { id: 'living-combo-probe', health: 80, appearance: { speciesId: 'harlyao', gender: 'male' } }; // Living control case provides the same authored combo attack timing.
  const skeletalComboActor = { id: 'short-skeleton-combo-probe', health: 80, rosterRecord: { appearance: { speciesId: 'harlyao-skeleton', gender: 'male' } } }; // Skeleton keeps its dedicated shriek and pitch steps.
  const stageNpcCombo = (actor, finalStep) => { // Real BanditCombat action metadata enters the already-wrapped Combat.beginStagedAction.
    W.Combat.beginStagedAction({
      windupS: 0.2, strikeS: 0.05, recoverS: 0,
      data: { isBandit: true, attacker: actor, voiceCategory: 'combo', voiceAbilityId: 'swingCombo', comboStep: finalStep ? 2 : 0, isComboFinisher: finalStep },
    });
    return { spec: stagedSpec, action: stagedAction };
  };
  const livingCombo = stageNpcCombo(livingComboActor, false); // Living NPCs keep their original windup + strike voices.
  livingCombo.action.t = 0.2;
  livingCombo.spec.onUpdate(livingCombo.action);
  const livingReleaseS = W.CombatVocalizations.debugSnapshot().lastStrike.durationS; // Canonical living NPC release span, not guessed from a separate config.
  assert(Math.abs(livingReleaseS - 0.05) < 1e-9, 'the living strike grunt maps to its authored strike phase');
  const livingVoiceWindowS = livingCombo.action.totalS; // The real NPC action maps the living windup voice followed by its release grunt across this full window.
  assert(Math.abs(livingVoiceWindowS - 0.25) < 1e-9, 'living vocal window includes windup and strike, not only 50ms of strike');
  W.CombatVocalizations.forgetEntity(livingComboActor);

  const skeletonCombo = stageNpcCombo(skeletalComboActor, false);
  assert.equal(W.CombatVocalizations.debugSnapshot().activeCharges.length, 1, 'ordinary skeleton combo starts one shriek immediately, without a separate windup voice');
  const initialComboStrike = W.CombatVocalizations.debugSnapshot().lastStrike; // Crosses the strike callback to prove there is no second utterance.
  assert.equal(initialComboStrike.shortSkeletonCombo, true);
  assert.equal(initialComboStrike.durationS, livingVoiceWindowS, 'skeleton shriek spans the full living NPC vocal window');
  skeletonCombo.action.t = 0.2;
  skeletonCombo.spec.onUpdate(skeletonCombo.action);
  assert.deepEqual(W.CombatVocalizations.debugSnapshot().lastStrike, initialComboStrike, 'reaching the strike never adds another skeleton shriek');
  for (let turn = 0; turn < 64 && !W.CombatVocalizations.debugSnapshot().activeCharges.some(t => t.ready); turn++) await Promise.resolve();
  const compressed = W.CombatVocalizations.debugSnapshot().activeCharges.find(t => t.ready);
  assert(compressed, 'skeleton combo shriek must render in time');
  assert.equal(compressed.targetDurationS, livingVoiceWindowS);
  assert(Math.abs(compressed.stretchedTempo - 4.8) < 1e-9, '1.2 second shriek compresses across the 0.25 second living NPC vocal window');
  assert.equal(compressed.pitchSemitones, 3, 'tempo compression does not raise the pre-rolled skeleton voice pitch');
  assert.equal(W.CombatVocalizations.debugSnapshot().lastCharge.independentPitch, true);
  assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastCharge.fullDurationS - livingVoiceWindowS) < 1e-9, 'rendered shriek has the same audible duration as the living vocal window');
  W.CombatVocalizations.forgetEntity(skeletalComboActor);

  const delayedStart = stageNpcCombo(skeletalComboActor, false); // Cold decoder/render can complete after the 250ms attack vocal window, especially on mobile.
  now += 300; // Complete async decode 50ms after the authored voice end; the accelerated shriek should still play intact.
  for (let turn = 0; turn < 64 && !W.CombatVocalizations.debugSnapshot().activeCharges.some(t => t.ready); turn++) await Promise.resolve();
  const recovered = W.CombatVocalizations.debugSnapshot().activeCharges.find(t => t.ready);
  assert(recovered, 'a slightly late skeleton combo shriek must remain audible rather than being discarded');
  assert.equal(W.CombatVocalizations.debugSnapshot().lastCharge.progress, 0, 'late brief shrieks start from their beginning, not a clipped tail');
  assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastCharge.lateStartS - 0.3) < 1e-9, 'Pixel Probe records first-use start lag');
  assert(Math.abs(W.CombatVocalizations.debugSnapshot().lastCharge.fullDurationS - livingVoiceWindowS) < 1e-9, 'late recovery never changes pitch-preserving playback duration');
  W.CombatVocalizations.forgetEntity(skeletalComboActor);

  const staleStart = stageNpcCombo(skeletalComboActor, false); // An attack cancelled long ago must not play delayed audio over the next action.
  now += 500;
  for (let turn = 0; turn < 64 && !W.CombatVocalizations.debugSnapshot().lastCharge?.action?.includes('skip-stale-skeleton-combo'); turn++) await Promise.resolve();
  assert.equal(W.CombatVocalizations.debugSnapshot().activeCharges.length, 0, 'well-expired combo vocals cleanly release their claims');
  assert.equal(W.CombatVocalizations.debugSnapshot().lastCharge.action, 'skip-stale-skeleton-combo', 'Pixel Probe explains why a stale vocal was dropped');
  now = 0; // Isolate the real-time playback clock from the remainder of this test.
  W.CombatVocalizations.forgetEntity(skeletalComboActor);

  const finisherCombo = stageNpcCombo(skeletalComboActor, true);
  assert.equal(W.CombatVocalizations.debugSnapshot().activeCharges.length, 1, 'skeleton combo finisher retains the original windup voice');
  finisherCombo.action.t = 0.2;
  finisherCombo.spec.onUpdate(finisherCombo.action);
  assert.equal(W.CombatVocalizations.debugSnapshot().lastStrike.shortSkeletonCombo, false, 'finisher retains original length and vocal staging');
  W.CombatVocalizations.forgetEntity(skeletalComboActor);
  // Time-stretched release playback uses independently owned Web Audio sources too, not just the one-shot backend.
  const overlappingActor = { id: 'timed-overlap-actor', appearance: { speciesId: 'nuhongan', gender: 'female' } }; // Keeps this audio-only probe separate from the species modulation loops.
  const startTimedRelease = (id, category = 'quickAttack') => W.CombatVocalizations.playStrikeGrunt(
    overlappingActor, category, id, 0.6, 0, { url: `${id}.m4a`, pitchOffsetSemitones: 0 },
  ); // Unique URLs exercise full decode/render and independent source creation instead of the failed offline cache.
  const awaitReady = async token => {
    for (let turn = 0; turn < 32 && !token.ready && !token.done; turn++) await Promise.resolve();
    assert.equal(token.ready, true, 'time-stretched grunt must create a playing Web Audio source');
  };
  const timedReleaseA = startTimedRelease('timed-overlap-a');
  await awaitReady(timedReleaseA);
  const timedReleaseB = startTimedRelease('timed-overlap-b', 'offensiveHold');
  await awaitReady(timedReleaseB);
  assert.equal(timedReleaseA.source.stopped, false, 'second timed release does not stop the first audio source');
  assert.equal(timedReleaseA.cancelled, false);
  const timedWindup = W.CombatVocalizations.beginCharge({
    entity: overlappingActor, abilityId: 'followup-windup', targetDurationS: 0.5,
    assetUrl: 'timed-followup-windup.m4a', preserveGroup: 'release-grunt',
  }); // A non-release attack phase must retain already playing release tails.
  await awaitReady(timedWindup);
  assert.equal(timedReleaseA.source.stopped, false);
  assert.equal(timedReleaseB.source.stopped, false);
  const timedReleaseC = startTimedRelease('timed-overlap-c');
  await awaitReady(timedReleaseC);
  assert.equal(timedWindup.cancelled, true, 'new release stops its own windup');
  assert.equal(timedReleaseA.source.stopped, false, 'newest timed release must not truncate the oldest');
  assert.equal(timedReleaseB.source.stopped, false, 'newest timed release must not truncate the middle');
  const claims = () => W.CharacterVoiceOwner.debugSnapshot().filter(c => c.key === 'actor:timed-overlap-actor' && c.overlapGroup === 'release-grunt');
  assert.equal(claims().length, 3, 'all three time-stretched sources retain concurrent ownership');
  timedReleaseA.source.onended();
  assert.equal(claims().length, 2, 'older source completion must not release younger voices');
  assert.equal(timedReleaseB.source.stopped, false);
  assert.equal(timedReleaseC.source.stopped, false);
  W.CombatVocalizations.forgetEntity(overlappingActor);
  assert.equal(timedReleaseB.cancelled, true, 'despawn must clean up the middle release');
  assert.equal(timedReleaseC.cancelled, true, 'despawn must clean up the newest release');
  assert.equal(claims().length, 0, 'despawn must clear all release claims');
  const coffinSkeleton = { id:'coffin-emergence-alert-probe', health:80,
    rosterRecord:{appearance:{speciesId:'harlyao-skeleton',gender:'male'}} }; // Distinct actor verifies the coffin's preplayed scream survives an idle transition.
  assert.equal(W.CombatVocalizations.suppressSkeletonCoffinSpawnAlert(coffinSkeleton),true);
  W.CombatVocalizations.onHostileAlertState(coffinSkeleton,false); // Spawn AI may report idle before noticing the player.
  const beforeCoffinAlert=played.length; // Neither opening nor the first active detection may replay the shriek through combat voices.
  assert.equal(W.CombatVocalizations.onHostileAlertState(coffinSkeleton,true),null);
  assert.equal(played.length,beforeCoffinAlert,'the already-heard coffin shriek is not doubled by AI detection');
  assert.equal(W.CombatVocalizations.onHostileAlertState(coffinSkeleton,true),null,'repeated active ticks remain silent');
  W.CombatVocalizations.onHostileAlertState(coffinSkeleton,false);
  W.CombatVocalizations.onHostileAlertState(coffinSkeleton,true);
  assert.equal(W.CombatVocalizations.debugSnapshot().lastAlert.entity,'coffin-emergence-alert-probe',
    'a later genuine combat re-entry can still use the normal skeleton alarm');
  W.CombatVocalizations.forgetEntity(coffinSkeleton);
  const delayedCoffin = { id:'coffin-late-detection-probe', health:80,
    rosterRecord:{appearance:{speciesId:'harlyao-skeleton',gender:'male'}} }; // Later detection is a new combat event, not a duplicate opening.
  assert.equal(W.CombatVocalizations.suppressSkeletonCoffinSpawnAlert(delayedCoffin),true);
  now+=4000; // Exceeds the short emergence grace; do not permanently mute a skeleton's first detection.
  W.CombatVocalizations.onHostileAlertState(delayedCoffin,true);
  assert.equal(W.CombatVocalizations.debugSnapshot().lastAlert.entity,'coffin-late-detection-probe',
    'a genuinely later combat alert is allowed after the opening-scream grace expires');
  W.CombatVocalizations.forgetEntity(delayedCoffin);
  now-=4000;


  console.log('time-stretched release grunts overlap through followup attacks and clean up independently: ok');
  console.log('all species/gender profiles reach timed charge/combo/quick/held renderers: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
