// Windup → lunge → strike sequencing, split Stamina payment, Dodge cancelling and the enemy reaction
// timing that goes with it, run against the production combat-core stage clock.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');
const player = { x: 0, y: 0, stamina: 100, health: 100 };
const log = [];
let releasedAt, windupPose; // Partial pose handed to the strike, and the live driver.
const deps = {
  player,
  TILE: 10,
  driveWeaponSwingWindup: progress => { windupPose = progress; },
  releaseWeaponSwingHold: options => { releasedAt = options?.poseProgress; log.push('release'); },
  cancelWeaponSwingHold: () => log.push('cancelSwing'),
  cancelCombatLunge: () => { log.push('cancelLunge'); player.lunging = false; },
};
const window = {
  ResourceSystem: {
    getAffliction: () => 0,
    spendStamina: (entity, amount) => { entity.stamina -= amount; log.push('spend'); return { spent: amount, excess: 0 }; },
  },
  Combat: { isStaggered: () => false },
};

// The real stage clock, without the rendering parts of combat-core.js.
const core = read('docs/js/combat/combat-core.js');
const tickSource = core.slice(core.indexOf('  function updateStagedAction('), core.indexOf('  function update(dt) {'));
const tick = new Function('window', 'deps', 'fireStagedStrike', 'finishStagedAction', 'getPlayerAttackFrameDelta', tickSource + '\nreturn updateStagedAction;')(
  window, deps,
  action => { action.strikeFired = true; action.onStrike?.(action); },
  action => { action.phase = 'done'; action.onComplete?.(action); },
  dt => dt);
window.Combat.deps = deps;
window.Combat.beginStagedAction = opts => {
  const action = { ...opts, t: 0, phase: 'windup', totalS: opts.windupS + opts.strikeS, approachDone: false, cancelled: false };
  action.cancel = () => { action.cancelled = true; action.phase = 'done'; action.onCancel?.(action); };
  return action;
};
vm.runInNewContext(read('docs/js/combat/attack-commit.js'), { window, console });
const AC = window.AttackCommit;

function start({ travels = true, tiles = 4 } = {}) {
  log.length = 0; releasedAt = undefined; windupPose = null;
  player.stamina = 100; player.lunging = false; player._lungeContact = false;
  const payment = AC.createPayment(20, 'test', {});
  payment.prepay();
  const action = AC.begin({ windupS: 0.6, strikeS: 0, onStrike: () => log.push('strike') }, {
    payment, windupS: 0.4, lungeS: 0.5,
    lunge: !travels ? null : () => { log.push('lunge'); Object.assign(player, { lunging: true, lungeT: 0.5, lungeDur: 0.5, lungeDistancePx: tiles * 10 }); },
  });
  return { action, payment };
}
const run = (action, seconds) => { for (let i = 0; i < Math.round(seconds / 0.05); i++) tick(action, 0.05); };
// The lunge itself is owned by game.js; advance it to a fraction of its duration.
const travel = (action, fraction) => { player.lungeT = 0.5 * (1 - fraction); run(action, 0.05); };

// The lunge starts with the input, and the windup follows the first tile of its distance.
let { action, payment } = start();
assert.ok(log.includes('lunge'), 'no standing windup before the lunge');
assert.equal(AC.rootsPlayer(), false);
assert.ok(player.stamina < 100 && player.stamina > 90, 'the first payment step lands with the input');
run(action, 1);
assert.equal(windupPose(), 0, 'the clock alone does not wind up');
travel(action, 0.05); // 4 tiles * (1 - 0.95^3) = 0.57 of 1 tile.
assert.ok(Math.abs(windupPose() - 0.5705) < 1e-6);
travel(action, 0.5);
assert.equal(windupPose(), 1);
assert.equal(player.stamina, 90);
assert.ok(!log.includes('strike') && !log.includes('release'), 'wound up, still travelling');
player._lungeContact = true;
run(action, 0.05);
assert.equal(releasedAt, 1, 'a full windup releases from the full pose');
assert.equal(player.stamina, 80);
assert.ok(!log.includes('strike'), 'the strike pose still has to play');
run(action, 0.2);
assert.ok(log.includes('strike'));
assert.equal(payment.paid(), 20);
assert.equal(AC.canCancel(), false);

// A target reached early: the windup runs on until it reads, then strikes from that partial pose.
({ action, payment } = start());
travel(action, 0.02); // 4 tiles * (1 - 0.98^3) = 0.235 of the windup.
player._lungeContact = true;
run(action, 0.05);
assert.ok(!log.includes('release'), 'no instant snap into the strike');
assert.ok(windupPose() > 0.3 && windupPose() < 0.7);
run(action, 0.1);
assert.ok(Math.abs(releasedAt - 0.7) < 1e-6);
assert.equal(payment.paid(), 20);
run(action, 0.2);
assert.ok(log.includes('strike'));

// A lunge shorter than a tile winds up over its whole length.
({ action } = start({ tiles: 0.5 }));
travel(action, 0.2);
assert.ok(windupPose() > 0.48 && windupPose() < 0.5);
player.lunging = false;
run(action, 0.25);
assert.equal(releasedAt, 1);
assert.ok(log.includes('strike'));

// An attack that does not lunge still winds up on the clock, rooted only if it was meant to travel.
({ action } = start({ travels: false }));
run(action, 0.3);
assert.ok(!log.includes('release'));
run(action, 0.35);
assert.ok(log.includes('strike'));

// Cancelling mid-lunge keeps only what had drained, stops the lunge and never strikes.
({ action } = start());
travel(action, 0.05);
const paidAtCancel = 100 - player.stamina;
assert.equal(AC.cancelByDodge(), true);
run(action, 1);
assert.ok(paidAtCancel < 10);
assert.equal(100 - player.stamina, paidAtCancel);
assert.ok(log.includes('cancelSwing') && log.includes('cancelLunge') && !log.includes('strike'));
assert.equal(action.cancelledByDodge, true);

// Once the strike has started there is nothing left to cancel.
({ action } = start());
player._lungeContact = true;
run(action, 0.2);
assert.equal(AC.cancelByDodge(), false);

// Enemies follow the same rule: the windup rides the lunge and early contact strikes from a partial pose.
{
  deps.partialCombatPoseAtCharge = (pose, p) => ({ sliced: p });
  const begin = (actor, distancePx = 40) => {
    Object.assign(actor, { _banditLunging: distancePx > 0, _banditLungeContact: false, _banditLungeT: 0.5, _banditLungeDur: 0.5, _banditLungeDistancePx: distancePx, _banditSwingPose: {} });
    log.length = 0;
    return AC.driveByLunge(window.Combat.beginStagedAction({ windupS: 0.4, strikeS: 0.1, onStrike: () => log.push('strike') }), actor);
  };
  const enemy = {};
  let a = begin(enemy);
  run(a, 1);
  assert.equal(a.t, 0, 'the clock alone does not wind up');
  enemy._banditLungeT = 0.49; // 4 tiles * (1 - 0.98^3) = 0.235 of the windup.
  run(a, 0.05);
  assert.ok(Math.abs(a.t - 0.4 * 0.2352) < 1e-4 && !log.includes('strike'));
  enemy._banditLungeContact = true;
  run(a, 0.05);
  assert.equal(enemy._banditSwingPose.sliced, undefined, 'still winding up');
  run(a, 0.1);
  assert.ok(Math.abs(enemy._banditSwingPose.sliced - 0.7) < 1e-6);
  assert.ok(!log.includes('strike'), 'the strike travel still plays');
  run(a, 0.15);
  assert.ok(log.includes('strike'));

  a = begin(enemy); // Runs its full distance: full pose, then the strike.
  Object.assign(enemy, { _banditLunging: false, _banditLungeT: 0 });
  run(a, 0.6);
  assert.ok(log.includes('strike') && enemy._banditSwingPose.sliced === undefined);

  a = begin(enemy); // Lunge cut off: falls back to the clock instead of striking at once.
  Object.assign(enemy, { _banditLunging: false, _banditLungeT: 0.4 });
  run(a, 0.3);
  assert.ok(!log.includes('strike'));
  run(a, 0.3);
  assert.ok(log.includes('strike'));

  a = begin(enemy, 0); // Already in reach, no lunge: the authored timing is untouched.
  assert.equal(a.approach, undefined);
}

// Hyped Stamina is only spent by the strike, with its reduced speed and echo rate.
{
  const listeners = {};
  const actor = { stamina: 100, health: 100 };
  const pools = { hypedStamina: 50 };
  const w = {
    Combat: { isStaggered: () => false, beginStagedAction: o => o, deps: { player: actor } },
    CombatAttackEvents: { on: (name, fn) => { listeners[name] = fn; } },
  };
  w.ResourceSystem = {
    getAffliction: (_e, id) => pools[id] || 0,
    getHypedStacks: () => pools.hypedStamina,
    spendStamina: (entity, amount, reason, tx) => {
      const hyped = tx.hypedDisabled ? 0 : Math.min(amount, pools.hypedStamina);
      pools.hypedStamina -= hyped;
      entity.stamina -= amount - hyped;
      w.FeyHypedAttacks.onStaminaSpent(entity, { spent: amount - hyped, consumed: hyped ? [{ id: 'hypedStamina', rawConsumed: hyped }] : [] }, { ...tx, reason });
      return { spent: amount - hyped, excess: 0 };
    },
  };
  const context2 = { window: w, console, performance: { now: () => 0 } };
  for (const file of ['fey-hyped-attacks', 'attack-commit']) vm.runInNewContext(read(`docs/js/combat/${file}.js`), context2);
  const pay = w.AttackCommit.createPayment(20, 'Jab attack', { actionKind: 'combatQuickAttack', abilityId: 'jab' });
  pay.prepay();
  assert.equal(w.FeyHypedAttacks.speedMultiplierForNextAction(actor, 'jab'), 1.5);
  const attackContext = { attacker: actor, abilityId: 'jab', rangePx: 10, halfConeRad: 1, metadata: {} };
  listeners.prepare(attackContext);
  pay.drain(1);
  assert.equal(pools.hypedStamina, 50, 'the windup spends none');
  assert.equal(actor.stamina, 90);
  pay.finish();
  assert.equal(pools.hypedStamina, 40, 'the strike half comes from Hyped');
  assert.equal(actor.stamina, 90);
  assert.equal(attackContext.metadata.feyHypedUsed, 10);
}

// Enemy reaction: more warning (a longer windup, a farther target) means a better dodge chance.
const enemyWindow = { BanditCombat: { init() {}, makeEntity() {}, updateCombatAI() {} }, Combat: {} };
vm.runInNewContext(read('docs/js/combat/combat-enemy-dodge.js'), { window: enemyWindow, console, performance: { now: () => 0 } });
const dodge = enemyWindow.EnemyDodge;
const attacker = { x: 0, y: 0 };
const enemy = { x: 100, y: 0, banditRank: 'grunt' };
const threat = { attacker, rangePx: 60, lungePx: 200, lungeS: 0.4, lungeElapsedS: 0, windupLeftS: 0.3, strikeLeftS: 0.05, shownS: 0 };
const near = dodge.timeToImpactS(enemy, threat);
const far = dodge.timeToImpactS({ ...enemy, x: 250 }, threat);
assert.ok(far > near && near > 0.35 && far <= 0.75 + 1e-9);
assert.equal(dodge.warningChanceMultiplier(enemy, { ...threat, windupLeftS: 0.05, lungeS: 0.1 }), 0, 'a snap jab beats the reaction time');
assert.ok(dodge.warningChanceMultiplier(enemy, { ...threat, windupLeftS: 0.8 }) > dodge.warningChanceMultiplier(enemy, threat));
assert.ok(dodge.warningChanceMultiplier(enemy, { ...threat, shownS: 0.6 }) > dodge.warningChanceMultiplier(enemy, threat), 'a held charge counts as warning');

console.log('attack commit sequencing, split payment, cancelling and enemy reaction timing: PASS');
