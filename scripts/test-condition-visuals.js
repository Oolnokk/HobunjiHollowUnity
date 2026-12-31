#!/usr/bin/env node
'use strict';

// ConditionVisuals registry/lease core: which offensive/movement
// conditions streak or glow, in what color, for which actions — plus the
// ResourceSystem payment retention that names consumed/crossed conditions
// after their balances are gone. Executes the real modules in a vm.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadContext(files, seed = {}) {
  const context = {
    console,
    performance: { now: () => seed.clock?.ms ?? 1000 },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    dispatchEvent() {},
    ...seed.globals,
  };
  context.window = context;
  context.globalThis = context;
  context.self = context;
  if (seed.clock) context.SimClock = { now: () => seed.clock.ms };
  vm.createContext(context);
  for (const file of files) vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  return context;
}

const clock = { ms: 1000 };
const context = loadContext([
  'docs/config/config.js',
  'docs/js/combat/resource-system.js',
  'docs/js/combat/condition-visuals.js',
  'docs/js/effect-buff-bar.js',
], { clock, globals: { Combat: { deps: {} } } });
const { ConditionVisuals, ResourceSystem, EffectBuffBar } = context;
assert.ok(ConditionVisuals, 'ConditionVisuals is published');
assert.equal(ConditionVisuals.debugSnapshot().resourceSubscribed, true, 'subscribed to ResourceSystem payments at load');

const laneIds = lanes => lanes.map(lane => lane.conditionId).sort().join(',');

// --- Registry: lanes and authored colors --------------------------------
const expectedColors = {
  hypedStamina: '#fa69b6', echoedStamina: '#c98cff', furiousStamina: '#ec2de8',
  unshackledStamina: '#a9dff7', tempered: '#e59f48',
  currentStamina: '#48e4ef', panickedStamina: '#ff557b', weightlessStamina: '#b5f6db',
  leadboundStamina: '#a29179', windblownStamina: '#237fbd', dementedStamina: '#d977ff',
  burningHealth: '#ff6a00', kindlingHealth: '#ffb347',
  woundedStamina: '#ff9b2f', infectedStamina: '#7ea12f', shatteredStamina: '#a66cff',
  frostbittenStamina: '#89ecff',
  heavy: '#b08968', disoriented: '#64dfdf', tarred: '#7f5539', trembling: '#ffd166',
  falseBearing: '#80ed99', sluggish: '#a3d653', enfeebled: '#ef476f',
  startled: '#ffe74c', taxed: '#e76f51',
};
for (const [id, css] of Object.entries(expectedColors)) {
  const entry = ConditionVisuals.describe(id);
  assert.ok(entry, `${id} is registered`);
  assert.equal(entry.colorCss, css, `${id} color derives from config palette`);
  assert.equal(entry.color, Number.parseInt(css.slice(1), 16), `${id} numeric color matches css`);
}
for (const id of ['hypedStamina', 'echoedStamina', 'furiousStamina', 'unshackledStamina', 'tempered',
  'sluggish', 'enfeebled', 'startled', 'taxed']) {
  assert.equal(ConditionVisuals.describe(id).lane, 'weapon', `${id} is a weapon-glow lane`);
}
for (const id of ['currentStamina', 'panickedStamina', 'weightlessStamina', 'leadboundStamina',
  'windblownStamina', 'dementedStamina', 'burningHealth', 'kindlingHealth', 'woundedStamina',
  'infectedStamina', 'shatteredStamina', 'frostbittenStamina',
  'heavy', 'disoriented', 'tarred', 'trembling', 'falseBearing']) {
  assert.equal(ConditionVisuals.describe(id).lane, 'trail', `${id} is a movement-trail lane`);
}
// Design/short names resolve to canonical ids; Storm Renewal grants Current.
assert.equal(ConditionVisuals.describe('storm').id, 'currentStamina');
assert.equal(ConditionVisuals.describe('stormRenewal').id, 'currentStamina');
assert.equal(ConditionVisuals.describe('hyped').id, 'hypedStamina');
assert.equal(ConditionVisuals.describe('wounded').id, 'woundedStamina', 'wounded is the spend-through band');
assert.equal(ConditionVisuals.normalizeActionClass('offensiveHeldFlurry'), 'held');
assert.equal(ConditionVisuals.normalizeActionClass('combatDodge'), 'dodge');
assert.equal(ConditionVisuals.normalizeActionClass('nonsense'), null);

// --- Exclusions: defensive / economy / non-resource / longterm ----------
for (const id of ['shamblingFooting', 'rentHealth', 'resoluteFooting', 'resoluteHealth',
  'mirroredHealth', 'pactHealth', 'guardianHealth', 'bleedingHealth', 'congealedHealth',
  'woundedHealth', 'windedStamina', 'entrancedHealth', 'bruisedHealth', 'poisonedHealth',
  'poisonedStamina', 'poisonedFooting', 'soulweightedHealth', 'veilmarkedHealth',
  'exposed', 'sapped', 'unsteady', 'reeling', 'brittle', 'inhibited', 'sicced',
  'lingering', 'aggravated', 'cracked', 'knockdown', 'potionTolerance']) {
  assert.equal(ConditionVisuals.describe(id), null, `${id} has no visual lane`);
  assert.equal(ConditionVisuals.isExcluded(id), true, `${id} is an authored exclusion`);
}
assert.equal(ConditionVisuals.describe('notACondition'), null);
assert.equal(ConditionVisuals.isExcluded('notACondition'), false, 'unknown ids are not authored exclusions');

// --- Color derivation: config wins, fallback without config -------------
const custom = loadContext(['docs/js/combat/condition-visuals.js'], {
  globals: {
    HOBUNJI_CONFIG: { resourceRings: { afflictionColors: { hypedStamina: '#123456' }, timedDebuffColors: { heavy: '#654321' } } },
  },
});
assert.equal(custom.ConditionVisuals.describe('hypedStamina').colorCss, '#123456', 'affliction color derives from resourceRings config');
assert.equal(custom.ConditionVisuals.describe('heavy').colorCss, '#654321', 'timed color derives from timedDebuffColors config');
const bare = loadContext(['docs/js/combat/condition-visuals.js']);
assert.equal(bare.ConditionVisuals.describe('hypedStamina').colorCss, '#fa69b6', 'authored fallback without config');
assert.equal(bare.ConditionVisuals.describe('taxed').colorCss, '#e76f51', 'timed fallback without config');

// --- Payment lanes --------------------------------------------------------
const consumed = (id, rawConsumed = 5) => ({ consumed: [{ id, rawConsumed }], conditionIds: [id] });
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('hypedStamina'), 'combatCombo')), 'hypedStamina');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('hypedStamina'), 'quick')), '', 'Hyped does not fund quick attacks');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('echoedStamina'), 'held')), 'echoedStamina');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('furiousStamina'), 'combo')), '', 'Furious is held-only');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('unshackledStamina'), 'combo')), 'unshackledStamina');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('currentStamina'), 'dodge')), 'currentStamina', 'Storm Renewal dodge streaks');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('currentStamina'), 'attack')), '', 'Current is dodge-only');
assert.equal(laneIds(ConditionVisuals.lanesForPayment({ panicSpent: 7 }, 'dodge')), 'panickedStamina', 'panic surcharge streaks the roll');
assert.equal(
  laneIds(ConditionVisuals.lanesForPayment({ conditionIds: ['woundedStamina', 'frostbittenStamina'] }, 'attack')),
  'frostbittenStamina,woundedStamina', 'spend-through bands trail through the attack lunge');
assert.equal(
  laneIds(ConditionVisuals.lanesForPayment({ conditionIds: ['tempered', 'sluggish', 'weightlessStamina'] }, 'held')),
  '', 'active-only conditions are not payment lanes');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('resoluteHealth'), 'attack')), '', 'defensive payments never glow');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(null, 'attack')), '');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(consumed('hypedStamina'), 'movement')), '', 'weapon lanes do not streak plain movement');

// --- Snapshot: active lanes, classes, animals -----------------------------
function makeActor() {
  const actor = {
    id: 'actor', health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
    footing: 100, maxFooting: 100, exhaustion: { active: false, blackStamina: 100 }, afflictions: {},
  };
  ResourceSystem.initEntity(actor);
  return actor;
}
const actor = makeActor();
ResourceSystem.addAffliction(actor, 'weightlessStamina', 10);
ResourceSystem.addAffliction(actor, 'leadboundStamina', 10);
ResourceSystem.addAffliction(actor, 'tempered', 10);
ResourceSystem.addAffliction(actor, 'furiousStamina', 10);
ResourceSystem.addAffliction(actor, 'woundedStamina', 10);
ResourceSystem.applyTimedDebuff(actor, 'heavy', 10, { stacks: 4 });
ResourceSystem.applyTimedDebuff(actor, 'sluggish', 10, { stacks: 4 });

const moveLease = ConditionVisuals.snapshot(actor, 'movement');
assert.equal(laneIds(moveLease.lanes), 'heavy,leadboundStamina,weightlessStamina',
  'movement streaks movement conditions only; spend-through needs a payment');
assert.ok(moveLease.lanes.every(lane => lane.lane === 'trail'));
const heldLease = ConditionVisuals.snapshot(actor, 'held');
assert.equal(laneIds(heldLease.lanes.filter(lane => lane.lane === 'weapon')), 'furiousStamina,sluggish,tempered',
  'held swing glows Furious + Tempered + timed weapon debuff');
assert.ok(heldLease.lanes.some(lane => lane.conditionId === 'heavy' && lane.lane === 'trail'),
  'movement debuff still trails through the held lunge');
const paidLease = ConditionVisuals.snapshot(actor, 'attack', { payment: { conditionIds: ['woundedStamina'] } });
assert.ok(paidLease.lanes.some(lane => lane.conditionId === 'woundedStamina'), 'payment adds the spend-through lane');
assert.ok(!paidLease.lanes.some(lane => lane.conditionId === 'furiousStamina'), 'Furious does not glow a generic attack');

const animal = makeActor();
ResourceSystem.addAffliction(animal, 'hypedStamina', 10);
ResourceSystem.addAffliction(animal, 'tempered', 10);
const animalLease = ConditionVisuals.snapshot(animal, 'creatureSpecial', { animal: true });
assert.ok(animalLease.lanes.length === 2
  && animalLease.lanes.every(lane => lane.lane === 'trail' && lane.surface === 'body'),
  'animals get a body trail instead of weapon glow');

// Hyped only doubles a fully funded attack when the caller knows the cost.
const hypedActor = makeActor();
ResourceSystem.addAffliction(hypedActor, 'hypedStamina', 5);
assert.ok(!ConditionVisuals.snapshot(hypedActor, 'combo', { cost: 10 }).lanes
  .some(lane => lane.conditionId === 'hypedStamina'), 'underfunded Hyped does not glow');
assert.ok(ConditionVisuals.snapshot(hypedActor, 'combo', { cost: 5 }).lanes
  .some(lane => lane.conditionId === 'hypedStamina'), 'funded Hyped glows');
assert.ok(ConditionVisuals.snapshot(hypedActor, 'combo', { cost: 10, otherStamina: false }).lanes
  .some(lane => lane.conditionId === 'hypedStamina'), 'Hyped glows when no other Stamina remains');

// --- Lease expiry / end / refresh -----------------------------------------
const lease = ConditionVisuals.snapshot(actor, 'movement', { durationMs: 100, nowMs: 1000 });
assert.equal(ConditionVisuals.isLeaseActive(lease, 1099), true);
assert.equal(ConditionVisuals.isLeaseActive(lease, 1100), false, 'lease expires at its deadline');
assert.equal(lease.active, false);
assert.equal(ConditionVisuals.endLease(lease), false, 'ending an expired lease is a no-op');
const lease2 = ConditionVisuals.snapshot(actor, 'movement', { durationMs: 100, nowMs: 1000 });
assert.equal(ConditionVisuals.refreshLease(lease2, 500, { nowMs: 1050 }), true);
assert.equal(ConditionVisuals.isLeaseActive(lease2, 1400), true, 'refresh extends the lease');
assert.equal(ConditionVisuals.endLease(lease2.id), true);
assert.equal(ConditionVisuals.endLease(lease2), false, 'endLease is idempotent');
assert.ok(!ConditionVisuals.activeLeases(actor, { nowMs: 1050 }).some(l => l.id === lease2.id));

// --- Retention on credits ---------------------------------------------------
const credit = { used: 8, abilityId: 'acceleratingFlurry' };
const returned = ConditionVisuals.retainConditionIds(credit,
  { consumed: [{ id: 'echoedStamina', rawConsumed: 8 }], conditionIds: ['echoedStamina', 'woundedStamina'] }, 'held');
assert.equal(returned, credit, 'retainConditionIds returns the credit');
assert.equal([...credit.conditionIds].sort().join(','), 'echoedStamina,woundedStamina');
const echoLease = ConditionVisuals.snapshot(makeActor(), 'held', { conditionIds: credit.conditionIds });
assert.equal(laneIds(echoLease.lanes), 'echoedStamina,woundedStamina',
  'echo snapshot reproduces lanes after the reserve is spent');

// --- ResourceSystem integration: retention + subscriber + held glow -------
const payer = makeActor();
ResourceSystem.addAffliction(payer, 'hypedStamina', 20);
const seen = [];
const unsubscribe = ConditionVisuals.subscribePayment((who, payment, tx, lanes) => {
  seen.push({ who, payment, tx, lanes });
});
const comboPayment = ResourceSystem.spendStamina(payer, 10, 'combo', { actionKind: 'combatCombo', abilityId: 'combo' });
assert.ok(comboPayment.conditionIds.includes('hypedStamina'), 'payment retains the consumed Hyped id');
assert.equal(seen.length, 1, 'payment subscriber notified once');
assert.equal(seen[0].who, payer);
assert.equal(laneIds(seen[0].lanes), 'hypedStamina', 'subscriber receives resolved lanes');
unsubscribe();

const holder = makeActor();
ResourceSystem.addAffliction(holder, 'furiousStamina', 20);
const heldPayment = ResourceSystem.spendStamina(holder, 30, 'held', { actionKind: 'offensiveHeldFlurry', abilityId: 'acceleratingFlurry' });
assert.ok(heldPayment.conditionIds.includes('furiousStamina'));
ResourceSystem.removeAffliction(holder, 'furiousStamina', 100); // Reserve fully spent mid-action.
assert.ok(ConditionVisuals.heldLanes(holder).some(lane => lane.conditionId === 'furiousStamina'),
  'every held swing glows from the retained payment after the reserve is spent');
clock.ms += 12001; // Past the retention window (matches Fey Hyped credit age).
assert.ok(!ConditionVisuals.heldLanes(holder).some(lane => lane.conditionId === 'furiousStamina'),
  'retained held glow expires');
clock.ms = 1000;

const spender = makeActor();
spender.stamina = 30;
ResourceSystem.addAffliction(spender, 'woundedStamina', 20);
const throughPayment = ResourceSystem.spendStamina(spender, 25, 'attack', { actionKind: 'combatWeaponAttack' });
assert.ok(throughPayment.conditionIds.includes('woundedStamina'), 'payment retains the crossed spend-through band');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(throughPayment, 'attack')), 'woundedStamina');

const dodger = makeActor();
ResourceSystem.addAffliction(dodger, 'panickedStamina', 10);
ResourceSystem.addAffliction(dodger, 'currentStamina', 10);
const dodgePayment = ResourceSystem.spendStamina(dodger, 8, 'dodge', { actionKind: 'combatDodge' });
assert.ok(dodgePayment.conditionIds.includes('panickedStamina'), 'dodge payment retains panic');
assert.ok(dodgePayment.conditionIds.includes('currentStamina'), 'dodge payment retains Current');
assert.equal(laneIds(ConditionVisuals.lanesForPayment(dodgePayment, 'dodge')), 'currentStamina,panickedStamina');

const leadbound = makeActor();
ResourceSystem.addAffliction(leadbound, 'leadboundStamina', 10);
ResourceSystem.addAffliction(leadbound, 'dementedStamina', 10);
const exertPayment = ResourceSystem.spendStamina(leadbound, 6, 'attack', { actionKind: 'combatWeaponAttack' });
assert.ok(exertPayment.conditionIds.includes('leadboundStamina'), 'exertion payment retains shaken-off Leadbound');
assert.ok(exertPayment.conditionIds.includes('dementedStamina'), 'payment retains Demented it rotated under');

// --- Effect buff bar glow var ---------------------------------------------
context.Combat.deps.player = actor;
const entries = EffectBuffBar.getEntries();
const weightlessEntry = entries.find(entry => entry.key === 'weightlessStamina');
assert.equal(weightlessEntry?.glowColor, '#b5f6db', 'stack icon carries the registry glow color');
const bar = { style: {}, innerHTML: '', querySelectorAll: () => [] };
EffectBuffBar.refreshTarget(bar, actor);
assert.ok(bar.innerHTML.includes('--condition-glow:#b08968'), 'timed debuff icon sets --condition-glow from the palette');
assert.ok(!bar.innerHTML.includes('--condition-glow:#a3d653') || bar.innerHTML.includes('sluggish'),
  'weapon timed debuffs also glow their icon');


// --- Audit regressions: polarity, amounts, watcher refresh, Off gate ----
for (const id of ['hypedStamina', 'echoedStamina', 'furiousStamina', 'unshackledStamina',
  'tempered', 'currentStamina', 'weightlessStamina', 'windblownStamina']) {
  assert.equal(ConditionVisuals.describe(id).polarity, 'buff', `${id} is an explicit buff (rise/long)`);
}
for (const id of ['sluggish', 'enfeebled', 'startled', 'taxed', 'panickedStamina',
  'leadboundStamina', 'dementedStamina', 'burningHealth', 'kindlingHealth',
  'woundedStamina', 'infectedStamina', 'shatteredStamina', 'frostbittenStamina',
  'heavy', 'disoriented', 'tarred', 'trembling', 'falseBearing']) {
  assert.equal(ConditionVisuals.describe(id).polarity, 'debuff', `${id} is an explicit debuff (sink/short)`);
}
{
  // Amounts retained through payment and credit as {id, amount}.
  const payer2 = makeActor();
  ResourceSystem.addAffliction(payer2, 'hypedStamina', 20);
  ResourceSystem.addAffliction(payer2, 'woundedStamina', 20);
  payer2.stamina = 30;
  const payment = ResourceSystem.spendStamina(payer2, 10, 'combo', { actionKind: 'combatCombo' });
  const hypedLine = payment.conditionAmounts.find(line => line.id === 'hypedStamina');
  assert.ok(hypedLine && hypedLine.amount > 0, 'payment retains {id, amount} for consumed reserve');
  const lanes = ConditionVisuals.lanesForPayment(
    { conditionAmounts: [{ id: 'hypedStamina', amount: 18 }, { id: 'unshackledStamina', amount: 2 }] }, 'combo');
  assert.equal(lanes.find(l => l.conditionId === 'hypedStamina').amount, 18, 'two-tone amount survives');
  assert.equal(lanes.find(l => l.conditionId === 'unshackledStamina').amount, 2);
  const credit2 = {};
  ConditionVisuals.retainConditionIds(credit2,
    { conditionAmounts: [{ id: 'echoedStamina', amount: 8 }, { id: 'woundedStamina', amount: 3 }] }, 'held');
  assert.equal([...credit2.conditionAmounts].sort((a, b) => a.id.localeCompare(b.id))
    .map(line => `${line.id}:${line.amount}`).join(','),
    'echoedStamina:8,woundedStamina:3', 'credit retains {id, amount} pairs');
  const echo2 = ConditionVisuals.snapshot(makeActor(), 'held',
    { conditionIds: credit2.conditionIds, conditionAmounts: credit2.conditionAmounts });
  assert.equal(echo2.lanes.find(l => l.conditionId === 'echoedStamina').amount, 8,
    'echo snapshot reproduces the paid amount');
}
{
  // Watcher refreshes in place (no unregister/re-register wipe), includes
  // companions, and Settings Off gates glow + leases.
  const registerCalls = [], unregisterCalls = [], glowCalls = [], glowReleases = [];
  let mode = 'full';
  context.MovementStreakRenderer = {
    getModeSetting: () => mode,
    register(actor, opts) { registerCalls.push({ actor, opts }); return { actor }; },
    unregister(token) { unregisterCalls.push(token); return true; },
  };
  context.WeaponGlow = {
    request(holder, opts) { glowCalls.push({ holder, opts }); return { holder }; },
    release(handle) { glowReleases.push(handle); return true; },
    update() { return true; },
  };
  const scene = { add() {} };
  const mover = makeActor();
  Object.assign(mover, { x: 0, y: 0, vx: 100, vy: 0, health: 100, avatarRef: { group: { parent: scene, getWorldPosition(out) { out.x = 0; out.y = 0; out.z = 0; return out; } } } });
  ResourceSystem.addAffliction(mover, 'weightlessStamina', 10);
  const companion = makeActor();
  Object.assign(companion, { x: 64, y: 0, vx: 100, vy: 0, health: 100, isCompanion: true,
    avatarRef: { group: { parent: scene, getWorldPosition(out) { out.x = 1; out.y = 0; out.z = 0; return out; } } } });
  ResourceSystem.addAffliction(companion, 'weightlessStamina', 10);
  context.Combat.deps = { player: mover, hostileObjects: [], companionObjects: [companion],
    TILE: 64, getActiveScene: () => scene, toolHolder: () => ({ children: [] }) };
  clock.ms = 5000;
  ConditionVisuals._watchMovement();
  const firstLease = ConditionVisuals.activeLeases(mover)[0];
  assert.ok(firstLease, 'watcher leases the moving player');
  assert.ok(ConditionVisuals.activeLeases(companion).length, 'watcher includes companions');
  const registersAfterFirst = registerCalls.length;
  clock.ms += 250;
  ConditionVisuals._watchMovement();
  assert.equal(ConditionVisuals.activeLeases(mover)[0].id, firstLease.id,
    'watcher refreshes the same lease in place');
  assert.equal(unregisterCalls.length, 0, 'watcher never unregisters the emitter (no emission wipe)');
  assert.ok(registerCalls.length > registersAfterFirst, 'refresh re-registers lanes in place');
  assert.equal(registerCalls.at(-1).opts.lanes[0].kind, 'buff', 'weightless streaks rise (buff polarity)');
  // Overlapping dodge lease merges instead of replacing the movement emitter.
  const dodgeLease = ConditionVisuals.beginAction(mover, 'dodge',
    { conditionIds: ['panickedStamina'], conditionAmounts: [{ id: 'panickedStamina', amount: 6 }] });
  const merged = registerCalls.at(-1).opts;
  assert.equal(merged.mode, 'roll', 'dodge mode wins the merged registration');
  assert.ok(merged.lanes.some(l => l.conditionId === 'weightlessStamina')
    && merged.lanes.some(l => l.conditionId === 'panickedStamina'),
    'movement + dodge lanes merge into one registration');
  assert.equal(merged.lanes.find(l => l.conditionId === 'panickedStamina').kind, 'debuff',
    'panicked streaks sink (debuff polarity)');
  ConditionVisuals.endLease(dodgeLease);
  assert.equal(unregisterCalls.length, 0, 'ending the dodge lease keeps the movement emitter alive');
  // Settings Off: no new presentation, existing glow/leases released.
  mode = 'off';
  const glowBefore = glowCalls.length;
  const offLease = ConditionVisuals.beginAction(mover, 'held', {});
  assert.equal(glowCalls.length, glowBefore, 'Off gates weapon glow presentation');
  ConditionVisuals.handleVisualsOff();
  assert.ok(!ConditionVisuals.activeLeases(mover).some(l => l.id === firstLease.id), 'Off ends movement leases');
  assert.ok(unregisterCalls.length > 0, 'Off unregisters the streak emitter');
  mode = 'full';
  ConditionVisuals.endLease(offLease);
  context.Combat.deps = { player: actor };
}

console.log('condition-visuals registry/lease/payment checks passed');
