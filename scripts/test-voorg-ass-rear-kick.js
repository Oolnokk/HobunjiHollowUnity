#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = process.env.HOBUNJI_TEST_ROOT || process.cwd(); // Test root used for CI and local checkout.
const game = fs.readFileSync(path.join(ROOT, 'docs/game.js'), 'utf8'); // Checks the large closure-private combat AI integration.
const index = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Ensures the attack module is loaded before game.js.
const script = fs.readFileSync(path.join(ROOT, 'docs/js/combat/combat-voorg-ass-rear-kick.js'), 'utf8'); // Executed in isolated VM with mock combat deps.

assert.match(index, /combat-voorg-ass-rear-kick\.js/, 'index loads the named kick attack');
assert.ok(index.indexOf('combat-animal-attacks.js') < index.indexOf('combat-voorg-ass-rear-kick.js'), 'named-attack registry loads first');
assert.ok(index.indexOf('combat-voorg-ass-rear-kick.js') < index.indexOf('src="game.js'), 'kick is registered before game starts');
assert.match(game, /_voorgRearKickThreat = retaliator/, 'a struck wild Voorg-Ass targets its aggressor');
assert.match(game, /const attackCtx = window\.Combat\.animalAttacks\.fundSpecialBase\(c,\s*'rearKick',\s*\{\s*target:\s*prey\s*\},\s*def\.attackStaminaCost,\s*'rear kick'\);[^\n]*\n\s*c\.attackCooldownT = [^\n]*\n\s*if \(window\.Combat\?\.animalAttacks\?\.start\(c, 'rearKick', attackCtx\)\)/, 'wildlife retaliation funds the named kick against its actual prey and passes the same context to dispatch');
assert.match(game, /window\.VoorgAssRearKick\.canUse\(c\) \? 'rearKick' : 'guardCharge'/, 'companion kicks respect their own cooldown');
assert.match(game, /_voorgRearKickSpent = false/, 'wild kick re-arms after returning home');
assert.match(game, /VoorgAssRearKick\?\.isHoldingKickPose\?\.\(c\)/, 'companion keeps a fired kick pose even after the target is defeated or disappears');
assert.match(game, /c\.state = c\._voorgRearKickThreat \? 'fleeing-low-health' : 'idle'/, 'wildlife switches to flight if the retaliation target disappears');
assert.match(game, /c\.state = c\._voorgRearKickThreat \? 'fleeing-low-health' : 'return'/, 'wildlife escapes if the skirmish exceeds its leash');
assert.match(game, /c\._voorgRearKickSpent = true; \/\/ No Stamina/, 'wildlife escapes if it cannot afford the kick');

const log = []; // Hit and sprite calls captured to verify the actual shared damage-frame contract.
const draws = []; // Tracks use of the rigger's own separator polygons for both sprite halves.
const rearRotations = []; // Records the actual canvas-space hindquarter lift in the compositor for the 30-degree regression.
const fallbackLoads = []; // Records CORS at the moment fallback image loading begins.
let clock = 1000; // Deterministic simulated wall clock for the companion-only cooldown.
const frame = key => ({ width: 128, height: 75, kind: key }); // Fake native-size genotyped idle/run1 PNG canvas.
const context2d = {
  save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, clip() {},
  drawImage(source) { draws.push(source.kind); },
  rotate(radians) { rearRotations.push(radians); }, // Only the rear-half clipped image should rotate; the idle head must not.
  translate() {}, clearRect() {},
};
const windowStub = {
  Combat: {
    deps: {},
    animalAttacks: { register(id, def) { this[id] = def; } },
    meleeHit() { return true; },
    meleeAimSolution() { return { pitch: 0 }; },
  },
  AnimalShoulderSpline: {
    separatorPolygon(w, h, rest, right) {
      log.push(['polygon', right, rest.frameShiftX]); // Both sides must use the saved rigger separator.
      const split = w * rest.frameShiftX;
      return right
        ? [{ x: split, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: split, y: h }]
        : [{ x: 0, y: 0 }, { x: split, y: 0 }, { x: split, y: h }, { x: 0, y: h }];
    },
  },
  CreatureGeneticsRender: {
    headRigForKind: () => ({ shoulderRest: { frameShiftX: 0.48, separatorRotationDeg: 0 } }),
    genotypeSignature: () => 'genotype-a',
    composeFrame: async (species, key) => {
      assert.equal(species, 'voorg-ass');
      return frame(key);
    },
  },
  __farmLog(message) { log.push(['debug', message]); },
};
const sandbox = vm.createContext({
  window: windowStub, document: { createElement: () => ({
    getContext: () => context2d,
    toDataURL: () => 'data:image/png;base64,KICK_FRAME_' + rearRotations.length, // Each native pose gets a distinct fake URL so recovery proves that the silhouette actually changes.
  }) },
  performance: { now: () => clock }, Image: class {
    constructor() { this.width = 128; this.height = 75; } // Native fallback sprite dimensions used by the compositor.
    set src(url) {
      fallbackLoads.push({ url, crossOrigin: this.crossOrigin });
      this.kind = url.includes('run1') ? 'run1' : 'idle'; // Identifies each fallback half in the draw log.
      queueMicrotask(() => this.onload());
    }
  },
  console, Math, Map, Promise,
});
vm.runInContext(fs.readFileSync(path.join(ROOT, 'docs/js/combat/combat-animal-attacks.js'), 'utf8'), sandbox, { filename: 'combat-animal-attacks.js' });
const baseRegister = windowStub.Combat.animalAttacks.register; // Keeps the production lunge dispatcher and exposes a handle for this isolated test.
windowStub.Combat.animalAttacks.register = function (id, definition) { this[id] = definition; return baseRegister(id, definition); };
vm.runInContext(script, sandbox, { filename: 'combat-voorg-ass-rear-kick.js' });
const kick = windowStub.Combat.animalAttacks.rearKick;
assert.ok(kick && typeof kick.start === 'function', 'rear kick registers with shared named attack system');

async function settle() {
  await new Promise(resolve => setImmediate(resolve)); // Let the composite rendering promise chain settle before checking attack state.
}

function advancePastKickLunge(creature, state, deps) {
  for (let tick = 0; tick < 100 && state.stage === 'lunge'; tick++) kick.update(creature, state, 0.016, deps);
  assert.equal(state.stage, 'windup', 'selected kick must advance from lunge to windup without another AI decision');
}

async function main() {
  const player = { health: 100, maxFooting: 100, x: 35, y: 0 }; // No areaId: ordinary player damage must still connect.
  const wild = {
    id: 'wild', creatureKey: 'voorg-ass-herd-mother', def: {
      attackRangePx: 32, rearKickCooldownS: 9,
      sprites: { idle: 'idle.png', run: ['run1.png'] },
    },
    x: 0, y: 0, areaId: 'cliffs', health: 80, facing: 0,
    avatarRef: {}, isCompanion: false, state: 'chase', targetPlayer: player,
  };
  const damageCalls = [];
  const deps = {
    TILE: 32, player, players: [player],
    setCreatureFrame(...args) { log.push(['frame', ...args]); },
    damagePlayer(...args) { damageCalls.push(args); },
    playCreatureClawHit() { log.push(['sfx']); },
  };
  const state = {};
  kick.start(wild, state, { target: player }, deps);
  assert.equal(state.stage, 'lunge', 'the decision immediately enters its own forward charge');
  assert.ok(Math.abs(wild.facing) < 0.0001, 'the lunge faces toward the target');
  advancePastKickLunge(wild, state, deps);
  assert.equal(state.lungeStopReason, 'target');
  assert.ok(Math.abs(wild.facing - Math.PI) < 0.0001, 'animal reverses only after its lunge');
  await settle();
  assert.ok(draws.includes('idle') && draws.includes('run1'), 'idle head and run1 hindlegs were composited');
  assert.equal(log.filter(x => x[0] === 'polygon').length, 14, 'seven native-resolution poses share both sides of the authored separator');
  assert.equal(rearRotations.length, 6, 'the rear silhouette rotates once per non-neutral five-degree step');
  assert.ok(Math.abs(Math.min(...rearRotations) + Math.PI / 6) < 1e-6, 'the furthest rear lift is opposite Grehlr burrow at minus 30 degrees');
  kick.update(wild, state, 0.35, deps);
  kick.update(wild, state, 0.14, deps);
  assert.equal(damageCalls.length, 1, 'kick lands once after windup');
  const [damage, , , knockback, options] = damageCalls[0];
  assert.equal(damage, 1, 'almost zero Health damage');
  assert.equal(knockback, 1900, 'extreme knockback');
  assert.ok(options.footingDamageMultiplier >= 80, 'huge Footing loss uses existing stagger pipeline');
  assert.equal(options.tag, 'blunt');
  assert.ok(log.some(x => x[0] === 'frame' && x[1] === wild.avatarRef && String(x[2]).startsWith('data:image/png')), 'combined frame applied through existing sprite renderer');
  assert.equal(windowStub.VoorgAssRearKick.tuning.KICK_POSE_HOLD_S, 1.0, 'kick pose hold is exactly one second after impact');
  assert.equal(state.stage, 'kickHold', 'hoof contact enters the dedicated held-kick state');
  const heldX = wild.x, heldY = wild.y, heldFrame = wild.currentFrameUrl; // The impact silhouette and world position must not drift.
  const spriteChanges = log.filter(x => x[0] === 'frame').length; // Checks default animation cannot overwrite the pose during the hold.
  wild.vx = 123; wild.vy = -50; // Simulates residual movement entering the stationary impact hold.
  kick.update(wild, state, 0.5, deps);
  kick.update(wild, state, 0.49, deps);
  assert.equal(state.stage, 'kickHold', 'the rear kick remains fully extended through 0.99 seconds');
  assert.equal(wild.state, 'chase', 'wild animal does not flee during the held-kick second');
  assert.equal(wild.x, heldX);
  assert.equal(wild.y, heldY);
  assert.equal(wild.vx, 0);
  assert.equal(wild.vy, 0);
  assert.equal(wild.currentFrameUrl, heldFrame);
  assert.equal(log.filter(x => x[0] === 'frame').length, spriteChanges, 'kick composite is unchanged throughout the stationary hold');
  assert.equal(damageCalls.length, 1, 'holding the pose never deals a second hit');
  kick.update(wild, state, 0.02, deps);
  assert.equal(state.stage, 'recovery', 'one full second of impact pose precedes recovery');
  kick.update(wild, state, 0.12, deps);
  assert.notEqual(wild.currentFrameUrl, heldFrame, 'hindquarters start easing down only after the full impact hold');
  kick.update(wild, state, 0.12, deps);
  assert.equal(wild.state, 'fleeing-low-health', 'wild Voorg-Ass escapes only after the full kick hold and recovery');
  assert.equal(wild._voorgRearKickThreat, null, 'wild target cleared for retreat');
  assert.equal(wild._voorgRearKickSpent, true, 'wild kick cannot loop while escaping');

  const companion = { ...wild, id: 'companion', creatureKey: 'voorg-ass', isCompanion: true, state: 'chase', targetPlayer: null };
  const target = { health: 50, maxFooting: 40, x: 38, y: 0, areaId: 'cliffs' };
  const creatureHits = [];
  windowStub.CompanionOffense = { damageCreature(fn, source, hit, amount, x, y, speed, opts) {
    creatureHits.push([source, hit, amount, speed, opts]);
  } };
  const companionDeps = { ...deps, damageCreature() {}, player, players: [player] };
  // The modular dispatcher must begin Rear Kick's OWN 0.12-second charge even
  // from extended companion engagement range, without a second generic lunge.
  windowStub.Combat.deps = companionDeps; // Connects the shared dispatcher to the same world dependencies as direct-handler tests.
  const distantCompanion = { ...companion, x: 0, y: 0, _animalAttack: null }; // Isolated instance so cooldown/retreat checks below remain intact.
  const distantEnemy = { ...target, x: deps.TILE * 3 }; // More than normal hoof reach but still within the outer attack-selection band.
  windowStub.Combat.animalAttacks.start(distantCompanion, 'rearKick', { target: distantEnemy });
  assert.equal(distantCompanion._animalAttack.approach, null, 'Rear Kick owns its only approach, without a generic pre-lunge');
  assert.equal(distantCompanion._animalAttack.state.stage, 'lunge', 'selected kick immediately starts its native charge');
  assert.equal(distantCompanion._animalAttack.state.lungeMaxDistancePx, deps.TILE * 2.6);
  windowStub.Combat.animalAttacks.cancel(distantCompanion);

  const companionState = {};
  kick.start(companion, companionState, { target }, companionDeps);
  assert.ok(!windowStub.VoorgAssRearKick.canUse(companion), 'special cooldown begins on start');
  advancePastKickLunge(companion, companionState, companionDeps);
  await settle();
  kick.update(companion, companionState, 0.35, companionDeps);
  kick.update(companion, companionState, 0.15, companionDeps);
  assert.equal(creatureHits.length, 1, 'companion kick flows through companion offense');
  assert.equal(companionState.stage, 'kickHold');
  companion._animalAttack = { id: 'rearKick', state: companionState }; // Mirror dispatcher ownership to test the target-loss guard.
  assert.ok(windowStub.VoorgAssRearKick.isHoldingKickPose(companion), 'companion keeps holding after a successful strike');
  kick.update(companion, companionState, 0.7, companionDeps);
  assert.equal(companionState.stage, 'kickHold', 'companion holds the same kick position for a full second');
  assert.equal(creatureHits.length, 1, 'companion does not repeat damage while paused');
  kick.update(companion, companionState, 0.3, companionDeps);
  assert.equal(companionState.stage, 'recovery');
  kick.update(companion, companionState, 0.24, companionDeps);
  assert.equal(companion.state, 'chase', 'companion does not flee after the kick');
  assert.ok(!windowStub.VoorgAssRearKick.isHoldingKickPose({ ...companion, _animalAttack: null }), 'the target-loss hold gate ends when the named attack finishes');
  clock += 9001;
  assert.ok(windowStub.VoorgAssRearKick.canUse(companion), 'signature attack recharges independently');

  // An uncached genotype may take many real frames to composite on mobile.
  // The first hit must not fire before its combined idle-head/run1-leg pose appears.
  const slow = { ...companion, id: 'slow-genotype', genotype: { base: { color: '#2357bb' } } };
  let releaseSlowFrame = null; // Manual frame-load barrier for the delayed renderer integration regression.
  const pendingFrame = new Promise(resolve => { releaseSlowFrame = resolve; }); // Stays unresolved while the attack enters its striking stage.
  windowStub.CreatureGeneticsRender.genotypeSignature = () => 'unique-slow-genotype';
  windowStub.CreatureGeneticsRender.composeFrame = async (species, frameId) => {
    await pendingFrame;
    return frame(frameId);
  };
  const slowState = {};
  kick.start(slow, slowState, { target }, companionDeps);
  advancePastKickLunge(slow, slowState, companionDeps);
  kick.update(slow, slowState, 0.35, companionDeps);
  kick.update(slow, slowState, 1.0, companionDeps);
  assert.equal(creatureHits.length, 1, 'slow composite does not land an invisible instant kick');
  assert.ok(slowState.waitedForFrame, 'slow genotype retains the windup/strike wait');
  releaseSlowFrame();
  await settle();
  kick.update(slow, slowState, 0.01, companionDeps);
  assert.equal(creatureHits.length, 1, 'newly ready pose must be displayed before the hoof hits');
  kick.update(slow, slowState, 0.14, companionDeps);
  assert.equal(creatureHits.length, 2, 'delayed composite still lands one kick after its visible strike beat');

  const wildCreatureHits = []; // Wild retaliation must not acquire companion attribution or empowerment.
  const wildState = {}; // Drives the same attack against another animal instead of the player.
  kick.start(wild, wildState, { target }, deps);
  advancePastKickLunge(wild, wildState, deps);
  await settle();
  kick.update(wild, wildState, 0.35, deps);
  kick.update(wild, wildState, 0.14, { ...deps, damageCreature: (...args) => wildCreatureHits.push(args) });
  assert.equal(wildCreatureHits.length, 1, 'wild creature kick uses direct creature damage');
  assert.equal(creatureHits.length, 2, 'wild animal never enters CompanionOffense');
  assert.equal(wildCreatureHits[0][5].attacker, wild, 'wild damage retains its real source');

  windowStub.CreatureGeneticsRender.genotypeSignature = () => 'fallback-cors';
  windowStub.CreatureGeneticsRender.composeFrame = async () => null;
  const fallbackState = {}; // Forces the production raw-image loader when genotype composition is unavailable.
  kick.start(wild, fallbackState, { target: player }, deps);
  await settle();
  assert.equal(fallbackLoads.length, 2, 'both fallback PNG halves load');
  assert.ok(fallbackLoads.every(load => load.crossOrigin === 'anonymous'), 'CORS is set before each image src');
  assert.ok(fallbackState.frame, 'fallback image pair still produces a combined pose');

  windowStub.Combat.meleeHit = (source, victim, options) => {
    const bearing = Math.atan2(victim.y - source.y, victim.x - source.x); // Mimics the shared collider's fallback sector for evasion cases.
    const delta = Math.atan2(Math.sin(bearing - options.yaw), Math.cos(bearing - options.yaw)); // Angle wrapping keeps rear-facing tests consistent across zero.
    return Math.hypot(victim.x - source.x, victim.y - source.y) <= options.rangePx && Math.abs(delta) <= options.halfConeRad;
  };
  for (const evasion of ['range', 'side', 'area', 'dead']) {
    const runner = { ...player }; // Target is valid when the tell locks its direction.
    const missState = {}; // Each evasion is independently committed before the target moves.
    const beforeHits = damageCalls.length; // An avoided kick must never route Health/Footing/knockback.
    kick.start(wild, missState, { target: runner }, deps);
    await settle();
    if (evasion === 'range') runner.x = 500;
    if (evasion === 'side') { runner.x = 0; runner.y = 35; }
    if (evasion === 'area') runner.areaId = 'elsewhere';
    if (evasion === 'dead') runner.health = 0;
    advancePastKickLunge(wild, missState, deps);
    assert.equal(missState.lungeStopReason, 'range', evasion + ': no reacquisition or cancellation after selection');
    kick.update(wild, missState, 0.35, deps);
    kick.update(wild, missState, 0.14, deps);
    assert.equal(damageCalls.length, beforeHits, evasion + ': avoids committed rear kick');
  }

  // Rear Kick's entire 2.6-tile approach is a weapon-style burst (Guard Charge's 0.12s), not a half-second chase.
  assert.equal(windowStub.VoorgAssRearKick.tuning.LUNGE_DURATION_S, 0.12, 'Rear Kick uses the shared combat-burst cadence');
  const distantVictim = { ...player, x: 800, y: 0 }; // Far enough to exercise the full travel budget without cone contact.
  const bursting = { ...wild, x: 0, y: 0, facing: 0 }; // Isolates movement from previous attack instances.
  const burstState = {}; // Captures per-attack travel diagnostics and stop reason.
  kick.start(bursting, burstState, { target: distantVictim }, deps);
  let burstFrames = 0; // Counts simulation ticks to guard against accidentally restoring slow approach movement.
  do {
    kick.update(bursting, burstState, 1 / 60, deps);
    burstFrames++;
    if (burstFrames === 1) assert.ok(bursting.x >= deps.TILE * 0.3, 'first burst frame moves a substantial distance');
  } while (burstState.stage === 'lunge' && burstFrames < 20);
  assert.equal(burstState.lungeStopReason, 'range', 'the committed attack keeps its finite travel budget');
  assert.ok(burstFrames <= 9, 'full travel resolves within approximately 0.12s at 60fps');
  assert.ok(burstState.lungeElapsedS < 0.15, 'the on-screen debug time measures a short attack burst');
  assert.ok(Math.abs(bursting.x - 2.6 * deps.TILE) < 0.01, 'faster burst keeps the same maximum travel distance');

  const obstacle = { ...wild, x: 0, y: 0, facing: 0 }; // Separate charge verifies speed did not skip solid obstacles.
  const obstacleState = {}; // Holds the collision stop reason for the fast movement test.
  const obstacleDeps = { ...deps, canOccupyAt: x => x <= deps.TILE * 0.85 }; // Solid boundary lies inside the first few high-speed frames.
  kick.start(obstacle, obstacleState, { target: distantVictim }, obstacleDeps);
  advancePastKickLunge(obstacle, obstacleState, obstacleDeps);
  assert.equal(obstacleState.lungeStopReason, 'blocked', 'fast burst still detects collisions');
  assert.ok(obstacle.x <= deps.TILE * 0.85, 'the lunge cannot tunnel through a wall at the faster speed');

  // Charge can run its full distance or collide with terrain and still turn/kick.
  for (const stop of ['range', 'blocked']) {
    const far = { ...player, x: 800, y: 0 };
    const charger = { ...wild, x: 0, y: 0, facing: 0 };
    const run = {};
    const chargeDeps = stop === 'blocked' ? { ...deps, canOccupyAt: () => false } : deps;
    kick.start(charger, run, { target: far }, chargeDeps);
    await settle(); // Frame composition is asynchronous; the authored kick may not strike until its pose has loaded.
    advancePastKickLunge(charger, run, chargeDeps);
    assert.equal(run.lungeStopReason, stop);
    if (stop === 'range') assert(charger.x > 0, 'the kick travels forward until its finite lunge range ends');
    kick.update(charger, run, 0.35, chargeDeps);
    kick.update(charger, run, 0.14, chargeDeps);
    assert.equal(run.struck, true, stop + ': lunge still resolves to the hoof strike');
  }

  const retreatStart = game.indexOf('} else if (c._voorgRearKickThreat && window.VoorgAssRearKick'); // Execute the real hostile AI retreat branch.
  const retreatEnd = game.indexOf('} else if (def.behaviorStages)', retreatStart); // Exclude the unrelated behavior-stage machinery.
  assert.ok(retreatStart >= 0 && retreatEnd > retreatStart);
  for (const reason of ['stamina', 'swimming', 'dead-target', 'ready']) {
    const actor = { ...wild, state: 'chase', stamina: reason === 'stamina' ? 0 : 100,
      _voorgRearKickThreat: player, _voorgRearKickSpent: false, targetPlayer: player, vx: 10, vy: 20 }; // Independent defensive encounter per eligibility case.
    vm.runInNewContext(`if (false) { ${game.slice(retreatStart, retreatEnd)} }`, {
      window: windowStub, c: actor, def: { attackStaminaCost: 10 },
      targetPlayer: { health: reason === 'dead-target' ? 0 : 100 }, isCreatureSwimming: () => reason === 'swimming',
    });
    assert.equal(actor.state, reason === 'ready' ? 'chase' : 'fleeing-low-health', reason + ': player-target kick eligibility');
    if (reason !== 'ready') {
      assert.equal(actor._voorgRearKickThreat, null);
      assert.equal(actor.targetPlayer, null);
      assert.equal(actor._voorgRearKickSpent, true);
      assert.equal(actor.vx, 0);
    }
  }

  // Herd-owned animal fight: native kick retains its impact but cannot force individual flight.
  const herdActor={...wild,id:'herd-voorg',x:0,y:0,stamina:100,health:80,herdKey:'a',state:'patrol-chase',attackCooldownT:0,
    _animalAttack:null,_voorgRearKickSpent:false,_voorgRearKickThreat:null,_voorgRearKickCooldownUntil:0,
    def:{...wild.def,attacks:['rearKick'],attackStaminaCost:10,attackCooldownS:2}};
  const herdVictim={...target,x:30,y:0,health:50,herdKey:'b'};
  const herdHits=[]; // Record the real dispatcher impact and exact target.
  herdActor.targetCreature=herdVictim;
  windowStub.SharedHerdCombat={fighting:c=>c===herdActor,controlled:c=>c===herdActor};
  windowStub.ResourceSystem={spendStamina(c,cost){c.stamina-=cost;}};
  windowStub.WildlifeSpawn={applyWildlifeSkirmishDamage(...args){herdHits.push(args);}};
  windowStub.Combat.deps=companionDeps;
  const herdKick=windowStub.VoorgAssRearKick;
  const dispatcher=windowStub.Combat.animalAttacks;
  assert(!herdKick.tryHerdAttack(herdActor,{...herdVictim,herdKey:'a'},30),'no same-herd kick');
  assert(herdKick.tryHerdAttack(herdActor,herdVictim,30),'native rear kick starts against herd opponent');
  assert.equal(herdActor.stamina,90);
  await settle();
  for(let i=0;i<300&&dispatcher.isBusy(herdActor);i++)dispatcher.update(herdActor,1/60);
  assert(!dispatcher.isBusy(herdActor),'herd kick finishes normally');
  assert.equal(herdHits.length,1);
  assert.equal(herdHits[0][1],herdVictim);
  assert.equal(herdHits[0][3].knockback,1900);
  assert(herdHits[0][3].options.footingDamageMultiplier>=80);
  assert.equal(herdActor.state,'patrol-chase','only herd may retreat');
  assert.equal(herdActor.targetCreature,herdVictim);
  assert.equal(herdActor._voorgRearKickSpent,false);
  herdActor.attackCooldownT=0;
  assert(!herdKick.tryHerdAttack(herdActor,herdVictim,30),'native signature cooldown also governs herd kicks');
  assert(game.includes('VoorgAssRearKick?.tryHerdAttack?.(c,prey,pdist)'),'actual patrol chase dispatches herd rear kick');
  console.log('Voorg-Ass rear-kick split pose, delayed art, Footing, knockback, flee and companion cooldown passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
