// Execute real player stage, attack commitment, combat events and ability owners.
// Native movement is a deterministic clock here; real collision sweeps have their own tests.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = name => fs.readFileSync('docs/js/combat/' + name + '.js', 'utf8');

function fixture(id, staminaId, { earlyContact = false, rejected = false, speed = 1, custom = false, interruptEcho = false, retireTarget = false } = {}) {
  let now = 0, pool = staminaId ? 100 : 0, gate = 0, startedAtMs = 0;
  const stages = [], moves = [], hits = [], payments = [];
  const player = { x: 0, y: 0, angle: 0, health: 100, stamina: 100, maxStamina: 100 };
  const target = { x: 80, y: 0, angle: 0, areaId: 'test', health: 1000, stamina: 100, footing: 100, def: { label: 'Target' } };
  const window = {};
  const sandbox = { window, THREE: { MathUtils: { degToRad: n => n * Math.PI / 180 } }, performance: { now: () => now }, console };
  const load = name => vm.runInNewContext(read(name), sandbox, { filename: name });
  load('combat-core');
  const combat = window.Combat;
  combat.abilities = new Map();
  combat.abilities.register = (key, value) => combat.abilities.set(key, value);
  combat.loadout = { getComboManeuvers: () => custom ? ['comboRapidOpener', 'comboWhirl', 'comboFinalBarrage'] : window.ComboManeuvers.defaults };
  combat.createMeleeStrikeProbe = () => () => true;
  const nativeStage = combat.beginStagedAction;
  combat.beginStagedAction = opts => { const a = nativeStage(opts); stages.push(a); return a; };
  window.WeaponShapeStats = { current: () => ({ power: 1, speed, range: 1, efficiency: 1 }) };
  window.ResourceSystem = {
    getExhaustionSpeed: () => 1,
    getHypedReserve: () => pool,
    spendStamina(actor, amount, reason, transaction) {
      const used = transaction.hypedDisabled ? 0 : Math.min(pool, amount);
      pool -= used; actor.stamina -= amount - used;
      payments.push({ amount, used });
      const result = { spent: amount - used, excess: 0, consumed: used ? [{ id: staminaId, rawConsumed: used }] : [] };
      window.FeyHypedAttacks.onStaminaSpent(actor, result, transaction);
      return result;
    },
  };
  const visual = (duration, opts) => { startedAtMs = now; gate = duration * (opts.strikeFrac ?? 1) + (opts.holdS || 0) / 2; };
  const deps = {
    player, TILE: 64, hostileObjects: [target],
    getCurrentArea: () => 'test', currentWeaponKey: () => 'hatchet', currentWeaponDamageType: () => 'sharp',
    getHeldMode: () => 'tool', getActiveTool: () => 'weapon',
    weaponAbility: () => ({ damage: 20, rangePx: 128, knockbackPxS: 400 }),
    triggerWeaponHoldVisual: visual, triggerWeaponSwingVisual: visual,
    getWeaponAttackTimeline: () => ({ activeRemainingS: gate, startedAtMs }),
    releaseWeaponSwingHold() {}, driveWeaponSwingWindup() {},
    beginCombatLunge(distance, duration, hop, cone) {
      assert(!player.lunging, 'no simultaneous lunges');
      moves.push({ distance, duration, cone, at: now });
      Object.assign(player, { lunging: true, lungeT: duration, lungeDur: duration, lungeDistancePx: distance, _lungeContact: false });
      return true;
    },
    cancelCombatLunge() { player.lunging = false; },
    damageCreature(victim, damage, x, y, knockback, opts) {
      if (rejected && !opts.feyHypedReplay) return false;
      hits.push({ echo: !!opts.feyHypedReplay, at: now });
      victim.health -= damage;
      victim._knockbackCollisionImpact = { intendedPx: opts.feyHypedReplay ? 220 : 160 };
      return true;
    },
    getPlayerMeleeAimPitch: () => 0,
    showToast() {}, awardWeaponMasteryXp() {},
  };
  for (const name of ['combat-attack-events', 'attack-commit', 'combo-maneuvers', 'attack-pose-templates', 'combat-combo', 'combat-quickattacks', 'combat-flurry', 'fey-hyped-attacks']) load(name);
  combat.init(deps); // The production Fey bridge captures visuals here.
  const ability = combat.abilities.get(id);
  if (id === 'acceleratingFlurry') { ability.onHoldStart(); ability.onHoldUpdate(); }
  else ability.onTap();
  const dt = .001;
  function frame() {
    now += dt * 1000;
    gate = Math.max(0, gate - dt);
    if (player.lunging) {
      // Early first contact exercises the fixed partial-pose windup; echo always finishes its own short burst.
      if (earlyContact && moves.length === 1) { player._lungeContact = true; player.lunging = false; }
      else { player.lungeT = Math.max(0, player.lungeT - dt); if (player.lungeT <= 1e-9) player.lunging = false; }
    }
    combat.update(dt);
  }
  while (combat.hasPlayerStagedAction() && now < 2500) {
    frame();
    if (retireTarget && stages.length === 2) target.health = 0; // Receipt and hit cannot survive the victim.
    if (interruptEcho && stages.length === 2 && moves.length === 2 && player.lunging) stages[1].cancel();
  }
  assert(now < 2500, 'the paid stage must complete');
  assert(!player.lunging, 'no chase movement leaks into subsequent attack');
  if (id === 'acceleratingFlurry') ability.onHoldEnd();
  return { now, stages, moves, hits, payments, debug: window.FeyHypedAttacks.debugSnapshot() };
}

for (const id of ['swingCombo', 'pokeCombo', 'bloodiedResolve', 'acceleratingFlurry']) {
  const normal = fixture(id, null);
  assert.equal(normal.hits.length, 1, id);
  for (const staminaId of ['hypedStamina', 'echoedStamina']) {
    const doubled = fixture(id, staminaId);
    assert.equal(doubled.hits.length, 2, id + ' has two real impacts');
    assert.equal(doubled.hits[1].echo, true);
    assert.equal(doubled.stages.length, 2);
    const [primary, echo] = doubled.stages;
    assert(Math.abs(primary.totalS * 2 - normal.stages[0].totalS) < 1e-8, id + ' primary includes half the ordinary recovery');
    assert(Math.abs(echo.totalS - primary.totalS) < 1e-8, id + ' echo includes exactly the same half-budget');
    assert(doubled.now <= normal.now + 4, id + ' wall-clock pair must not add a second recovery: ' + doubled.now + ' vs ' + normal.now);
    assert.equal(doubled.moves[1].cone.comboPursuitPx, 160, id + ' echo chases the primary shove');
    assert.equal(doubled.moves[1].cone.comboPursuitContacts.size, 1);
    assert(doubled.moves[1].distance / doubled.moves[1].duration >= 3 * doubled.moves[0].distance / doubled.moves[0].duration - 1e-6, id + ' echo lunge speed');
    const cost = result => result.payments.reduce((n, p) => n + p.amount, 0);
    assert(Math.abs(cost(doubled) - cost(normal)) < 1e-7, 'two impacts only pay once');
  }
  const ordinaryContact = fixture(id, null, { earlyContact: true });
  const pairedContact = fixture(id, 'echoedStamina', { earlyContact: true });
  assert(pairedContact.now <= ordinaryContact.now + 4, id + ' early arrival also uses one ordinary contact interval');
  assert(Math.abs(pairedContact.stages[0].recoverS - pairedContact.stages[1].recoverS) < 1e-8, 'both half-recoveries match');
  const missed = fixture(id, 'echoedStamina', { rejected: true });
  assert.equal(missed.hits.length, 1, 'a missed primary still funds its independently tested echo');
  assert.equal(missed.moves[1].cone.comboPursuitPx, undefined, 'a rejected hit cannot fund chase');
}
const interrupted = fixture('bloodiedResolve', 'hypedStamina', { interruptEcho: true });
assert.equal(interrupted.hits.length, 1);
assert.equal(interrupted.debug.activeHypedAttacks, 0, 'cancelling an active echo releases the stage and victim ledger');
assert.equal(interrupted.debug.lastEcho.cancelled, true);
const retired = fixture('swingCombo', 'echoedStamina', { retireTarget: true });
assert.equal(retired.hits.length, 1);
assert.equal(retired.moves[1].cone.comboPursuitPx, undefined, 'chase revalidates its target at launch, not merely when the echo is created');
const early = fixture('acceleratingFlurry', 'echoedStamina', { earlyContact: true, speed: 4 });
assert.equal(early.hits.length, 2);
assert(early.hits[0].at < 35, 'fast Flurry contact does not wait through a fixed 140ms partial-pose slowdown');
assert(early.stages[1].totalS < .035, 'a fast echo has no artificial minimum');
const custom = fixture('swingCombo', 'echoedStamina', { custom: true });
assert.equal(custom.hits.length, 4, 'both physical impacts of a two-hit custom opener receive their own echo');
assert.equal(custom.stages.length, 4);
const ordinaryCustom = fixture('swingCombo', null, { custom: true });
assert(custom.now <= ordinaryCustom.now + 6, 'each custom impact is doubled without extra recovery');
assert.equal(custom.moves[1].cone.comboPursuitPx, 160);
assert.equal(custom.moves[3].cone.comboPursuitPx, 160);
console.log('Fey paired melee timing, recovery, pursuit, payment and quick-contact regression passed');

// NPCs use the same actual staged core and echo motion scheduler, with their own motion adapter.
function npcFixture(staminaId, { earlyContact = false, retire = false, cancel = false } = {}) {
  let now = 0, hits = 0, done = false, cancelled = false, pursuitPx = 0;
  const window = {}, player = {health:100}, npc = {health:100,areaId:'test'}, victim = {health:100,areaId:'test'};
  const sandbox = {window, THREE:{MathUtils:{degToRad:n=>n*Math.PI/180}}, performance:{now:()=>now}, console};
  const load = name => vm.runInNewContext(read(name),sandbox);
  load('combat-core'); load('attack-commit'); load('fey-hyped-attacks');
  const combat = window.Combat; combat.init({player,TILE:64});
  const moves = [];
  function start(distance, travelS, pursuit) {
    moves.push({distance,travelS,pursuit});
    Object.assign(npc,{_banditLunging:true,_banditLungeDistancePx:distance,_banditLungeDur:travelS,_banditLungeT:travelS,_banditLungeContact:false});
    return true;
  }
  const hype = window.FeyHypedAttacks;
  if (staminaId) hype.onStaminaSpent(npc,{consumed:[{id:staminaId,rawConsumed:8}]},{abilityId:'npcMelee',actionKind:'combatNpcMelee'});
  const payment = hype.claimNpcMelee(npc);
  const tempo = payment?.tempo ?? 1;
  start(100,.2/tempo,0);
  const opts = {
    windupS:.2,strikeS:.08,recoverS:.06,
    data:{isBandit:true,attacker:npc},feyHypedNpcTarget:victim,
    feyHypedNpcMotion:{authoredPrimaryPx:100,getPursuitPx:()=>victim.health>0?pursuitPx:0,canLaunch:()=>victim.health>0,
      start,ready:()=>!npc._banditLunging||npc._banditLungeContact,cancel:()=>{npc._banditLunging=false;}},
    onStrike(){hits++;pursuitPx=160;},onComplete(){done=true;},onCancel(){done=true;cancelled=true;},
  };
  npc._banditAction = window.AttackCommit.driveByLunge(payment?hype.beginNpcMelee(npc,opts,payment):combat.beginStagedAction(opts),npc,tempo);
  const first = npc._banditAction;
  while (!done && now<2000) {
    now++;
    if (npc._banditLunging) {
      if (earlyContact && moves.length===1) {npc._banditLunging=false;npc._banditLungeContact=true;}
      else {npc._banditLungeT=Math.max(0,npc._banditLungeT-.001);if(npc._banditLungeT<1e-8)npc._banditLunging=false;}
    }
    combat.update(.001);
    if (retire && npc._banditAction!==first) victim.health=0;
    if (cancel && moves.length===2 && npc._banditLunging) npc._banditAction.cancel();
  }
  assert(done,'NPC finishes its staged pair');
  return {now,hits,moves,cancelled,first,second:npc._banditAction};
}
for (const stamina of ['hypedStamina','echoedStamina']) {
  for (const earlyContact of [false,true]) {
    const single=npcFixture(null,{earlyContact}),pair=npcFixture(stamina,{earlyContact});
    assert.equal(pair.hits,2,'NPC pair delivers two independently staged strikes');
    assert(pair.now<=single.now+5,'NPC pair matches normal cadence: '+pair.now+' vs '+single.now);
    assert.equal(pair.moves[1].pursuit,160,'NPC second burst chases the admitted primary hit');
    assert(pair.moves[1].distance/pair.moves[1].travelS>=3*pair.moves[0].distance/pair.moves[0].travelS-1e-6,'NPC uses the same 3x minimum planned echo speed');
    assert.equal(pair.first.recoverS,pair.second.recoverS,'NPC pair preserves half recoveries');
  }
}
assert.equal(npcFixture('echoedStamina',{retire:true}).hits,1,'retired NPC target cannot receive a second strike');
assert.equal(npcFixture('hypedStamina',{cancel:true}).cancelled,true,'cancelled NPC echo releases movement');
console.log('Shared NPC staged cadence, early contact, pursuit and cancellation passed');
