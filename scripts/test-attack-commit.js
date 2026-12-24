// Windup → lunge → strike sequencing, split Stamina payment, Dodge cancelling and the enemy reaction
// timing that goes with it, run against the production combat-core stage clock.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = path => fs.readFileSync(path, 'utf8');
const player = { x: 0, y: 0, stamina: 100, health: 100 };
const log = [];
const deps = {
  player,
  releaseWeaponSwingHold: () => log.push('release'),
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

function start() {
  log.length = 0;
  player.stamina = 100; player.lunging = false; player._lungeContact = false;
  const payment = AC.createPayment(20, 'test', {});
  payment.prepay();
  const action = AC.begin({ windupS: 0.6, strikeS: 0, onStrike: () => log.push('strike') }, {
    payment, windupS: 0.4, lungeS: 0.5,
    lunge: () => { log.push('lunge'); player.lunging = true; player.lungeT = 0.5; },
  });
  return { action, payment };
}
const run = (action, seconds) => { for (let i = 0; i < Math.round(seconds / 0.05); i++) tick(action, 0.05); };

// Full sequence: half the cost drains along the windup, then the lunge, then the other half with the strike.
let { action, payment } = start();
assert.ok(player.stamina < 100 && player.stamina > 90, 'the first payment step lands with the input');
assert.equal(AC.rootsPlayer(), true);
run(action, 0.3);
assert.ok(player.stamina > 90, 'first half is not all paid before the windup ends');
assert.ok(!log.includes('lunge'));
run(action, 0.2);
assert.equal(player.stamina, 90);
assert.ok(log.includes('lunge'));
assert.equal(AC.rootsPlayer(), false);
run(action, 1);
assert.ok(!log.includes('strike'), 'the strike waits for the lunge, however long the clock runs');
assert.equal(player.stamina, 90);
player._lungeContact = true; // A target entered the trigger volume.
run(action, 0.05);
assert.equal(player.stamina, 80);
assert.equal(log.filter(e => e === 'release').length, 1);
assert.ok(!log.includes('strike'), 'the strike pose still has to play');
run(action, 0.2);
assert.ok(log.includes('strike'));
assert.equal(payment.paid(), 20);
assert.equal(AC.canCancel(), false);

// Reaching full distance starts the strike too.
({ action } = start());
run(action, 0.45);
player.lunging = false;
run(action, 0.25);
assert.ok(log.includes('strike'));

// Cancelling a windup keeps only what had already drained; no lunge or strike follows.
({ action } = start());
run(action, 0.15);
const paidAtCancel = 100 - player.stamina;
assert.equal(AC.cancelByDodge(), true);
run(action, 1);
assert.ok(paidAtCancel < 10);
assert.equal(100 - player.stamina, paidAtCancel);
assert.ok(log.includes('cancelSwing') && !log.includes('lunge') && !log.includes('strike'));
assert.equal(action.cancelledByDodge, true);

// Cancelling a lunge stops it and saves the strike's half.
({ action } = start());
run(action, 0.45);
assert.equal(AC.cancelByDodge(), true);
run(action, 1);
assert.ok(log.includes('cancelLunge') && !log.includes('strike'));
assert.equal(player.stamina, 90);

// Once the strike has started there is nothing left to cancel.
({ action } = start());
run(action, 0.45);
player._lungeContact = true;
run(action, 0.05);
assert.equal(AC.cancelByDodge(), false);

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
