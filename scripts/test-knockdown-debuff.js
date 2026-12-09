#!/usr/bin/env node
'use strict';
// Headless regression for duration-only Knockdown, prone vulnerability and blunt Quick Attack mastery.
const assert = require('node:assert/strict'); // Tests the shipped runtime and mastery modules, not duplicate gameplay logic.
const fs = require('node:fs'); // Supplies the production scripts and authored loot pool.
const vm = require('node:vm'); // Runs real browser modules with simulated monotonic game time.

function run() {
  let timeMs = 1000; // Monotonic clock advanced manually to test precise effect expiry.
  let transitions = 0; // Counts initial faux-ragdoll launches; repeated applications must not replay them.
  const window = {
    dispatchEvent() {},
    HobunjiKnockdown: { enter: () => { transitions++; } },
    Combat: { deps: { toolMasteryLevel: () => 5, weaponDamageTypeForTool: () => 'blunt', spendMotesOfProwess: () => true } },
    __hobunjiPlayerProfile: { characterId: 'testHero' },
  }; // Shared browser global read by ResourceSystem and CombatProgression.
  const listeners = {}; // Capture the production character-load callback for old-save compatibility.
  const owned = {}; // Owned mastery literature is consumed when a choice becomes unlocked.
  let saved = JSON.stringify({ characters: [{ id: 'testHero' }] }); // Persistent selection state read by CombatProgression.
  const context = {
    window,
    performance: { now: () => timeMs },
    document: { addEventListener(name, callback) { listeners[name] = callback; } },
    localStorage: { getItem: () => saved, setItem: (_key, value) => { saved = value; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  }; // Minimal window, without DOM rendering or console/devtools.
  vm.runInNewContext(fs.readFileSync('docs/js/combat/resource-system.js', 'utf8'), context);
  const resources = window.ResourceSystem; // The real debuff registry, timers, and damage amplification.
  const actor = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 75, maxFooting: 100, prone: false };
  resources.initEntity(actor);

  assert.equal(resources.TIMED_DEBUFFS.knockdown.durationStacksInstead, true);
  const initial = resources.applyTimedDebuff(actor, 'knockdown', 1, { source: 'test' });
  assert.equal(initial.stacks, 1);
  assert.equal(initial.remainingS, 1);
  assert.equal(transitions, 1, 'first application starts the actual game pose hook');
  assert.equal(actor.footing, 75, 'the debuff does not drain Footing');
  timeMs += 250;
  const extended = resources.applyTimedDebuff(actor, 'knockdown', 1, { stacks: 2, power: 1.5 });
  assert.equal(extended.stacks, 1, 'extra granted stacks become seconds, never visible stacks');
  assert.equal(extended.remainingS, 3.75, '0.75 remaining plus 2 × 1.5 seconds');
  assert.equal(transitions, 1, 'refreshing knockdown cannot replay the launch');
  timeMs += 3751;
  assert.equal(resources.hasTimedDebuff(actor, 'knockdown'), false, 'the cumulative duration expires');
  const reapplied = resources.applyTimedDebuff(actor, 'knockdown', 1);
  assert.equal(reapplied.remainingS, 1);
  assert.equal(transitions, 2, 'reapplying after expiry starts a fresh ragdoll');
  assert.equal(resources.clearTimedDebuff(actor, 'knockdown'), true);
  assert.equal(resources.hasTimedDebuff(actor, 'knockdown'), false);

  const normal = resources.applyTimedDebuff(actor, 'exposed', 12);
  assert.equal(normal.stacks, 1);
  const normalAgain = resources.applyTimedDebuff(actor, 'exposed', 12);
  assert.equal(normalAgain.stacks, 2, 'ordinary debuffs still gain stacks, not duration');
  assert.equal(normalAgain.remainingS, 12);
  assert.equal(resources.getProneAttackMultiplier(actor), 1);
  actor.prone = true;
  actor._temporaryKnockdownProne = true;
  assert.equal(resources.getProneAttackMultiplier(actor), 1.75);
  actor._temporaryKnockdownProne = false;
  assert.equal(resources.getProneAttackMultiplier(actor), 2.5, '0-Footing ragdoll is stronger even while Footing refills');

  for (const [state, expected] of [['standing', 4], ['temporary', 7], ['footing-broken', 10]]) {
    const victim = { health: 100, maxHealth: 100, stamina: 100, maxStamina: 100, footing: 75, maxFooting: 100 }; // Separate targets keep fixed buildup results independent.
    resources.initEntity(victim);
    victim.prone = state !== 'standing';
    victim._temporaryKnockdownProne = state === 'temporary';
    resources.applyDamage(victim, 2, { fixedAfflictionBuildup: { rentHealth: 4 }, reason: 'Wyrm-witch attack' });
    assert.equal(resources.getAffliction(victim, 'rentHealth'), expected, state + ' flat attack effects match prone vulnerability once');
  }
  assert.equal(resources.applyTimedDebuff({ health: 0 }, 'knockdown', 1), null, 'dead victims are not knocked down');
  assert.equal(resources.applyTimedDebuff({ health: 1, _downed: true }, 'knockdown', 1), null, 'downed victims are protected');

  vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-progression.js', 'utf8'), context);
  const progression = window.CombatProgression; // Actual mastery catalog and per-weapon selection API.
  const id = 'debuff_durationS_1_id_knockdown'; // Stable registered mastery effect ID, also used in the loot schema.
  assert.equal(progression.getEffectCatalog().some(item=>item.id===id),false);
  const learning = { ITEM_DEFS: {}, inventoryItems: [], inventory: owned, saveMemberWorldData() {} };
  progression.registerItems(learning);
  for (const ability of ['opportunistJab', 'exhaustCutter', 'backstabFlick', 'mercySpike','swingComboFinisher','pokeComboFinisher']) {
    const tree = progression.getTree(ability,'blunt');
    assert.equal(tree[2][3].quickBonusDebuff.id,'exposed');
    assert.equal(tree[2][4].quickBonusDebuff.id,'sapped');
    assert.equal(tree[2][5].quickBonusDebuff.id,'unsteady');
    assert.ok(tree.every(row=>row.every(option=>option.effectId!==id)));
  }
  for(let rank=1;rank<=5;rank++){
    const key=progression.itemKey('blunt',rank,id,'tablet');
    owned[key]=1;
    assert.equal(progression.readMasteryItem(key),false);
    assert.equal(owned[key],1);
  }
  // Numeric slots 2/3 are pinned to the previous authored tree, not new visible indexes.
  const legacy = { abilityProgression: { club: { opportunistJab: { 1: 2, 2: 3, 3: 0 } } }, masteryEffectUnlocks: ['blunt:1:'+id,'blunt:2:aff_scentMarkedHealth_0p55'] };
  window.__hobunjiPlayerProfile = legacy;
  listeners.hobunjiPlayerReady({detail:legacy});
  assert.equal(progression.isRetiredSelection('club','opportunistJab',1),true);
  assert.equal(progression.getUnlockedLevel('club','opportunistJab'),3);
  assert.equal(progression.getEffects('club','opportunistJab').quickBonusAfflictions.scentMarkedHealth,.55);
  assert.equal(progression.getEffects('club','opportunistJab').quickBonusDebuffs.some(d=>d.id==='knockdown'),false);
  assert.equal(progression.hasEffectUnlock('blunt',1,id),false);
  window.Combat.deps.spendMotesOfProwess=()=>{throw Error('Replacement must not spend motes');};
  assert.equal(progression.selectionCost('club','opportunistJab',1),0);
  assert.equal(progression.choose('club','opportunistJab',1,0),true);
  assert.equal(progression.selectionCost('club','opportunistJab',1),1);
  assert.equal(progression.getChosenOption('club','opportunistJab',2).effectId,'aff_scentMarkedHealth_0p55');
  const loot = JSON.parse(fs.readFileSync('docs/config/loot/loot-pools.json','utf8'));
  assert.ok(!JSON.stringify(loot).includes(id),'retired mastery not awarded by any authored source');

  const game = fs.readFileSync('docs/game.js', 'utf8'); // Structural checks for the existing authored ragdoll and shared damage entrypoints.
  assert.match(game, /window\.HobunjiKnockdown = \{ enter: enterTimedKnockdown \}/);
  assert.match(game, /startProneThrow\(entity, isPlayer, facingAngle, direction\)/);
  assert.match(game, /function proneRecoveryReady\(entity\)/);
  assert.ok((game.match(/getProneAttackMultiplier\?\.\(/g) || []).length >= 2, 'player and creature damage paths use shared prone multipliers');

  // Run the actual game knockdown entry function in isolation: an interrupted
  // somersault must be cancelled before its old callback can stand up an actor.
  const enterStart = game.indexOf('function enterTimedKnockdown(entity, options = {})'); // The production helper is private to game.js.
  const enterEnd = game.indexOf('window.HobunjiKnockdown = { enter: enterTimedKnockdown }', enterStart);
  assert.ok(enterStart > 0 && enterEnd > enterStart, 'live entry helper is registered for ResourceSystem');
  const events = []; // Captures the real helper\'s invocation of movement and ragdoll hooks.
  const recoverer = {
    health: 50, x: 4, y: 5, angle: 0, prone: true, somersaultRecovering: true,
    footing: 100, _temporaryKnockdownProne: false,
  }; // Zero-Footing-origin actor has refilled and started getting up.
  const harness = {
    actor: recoverer,
    events,
    window: {
      Combat: { cancelAllStaged: () => events.push('interrupt-attacks') },
      ImpactRagdollPlayback: { trigger: bank => events.push(bank) },
    },
  };
  const enterSource = game.slice(enterStart, enterEnd); // Uses the production function body rather than a reimplemented knockdown algorithm.
  const enter = vm.runInNewContext(`(() => {
    const player = actor;
    let _nestHoldT = 1;
    const hitDirectionRelativeToFacing = () => 'front';
    const startProneThrow = () => events.push('launch');
    const enterPronePose = (entity, isPlayer, direction, temporary) => {
      entity.prone = true; entity._temporaryKnockdownProne = temporary;
      events.push('first-fall'); return true;
    };
    ${enterSource}
    return enterTimedKnockdown;
  })()`, harness);
  assert.equal(enter(recoverer, { fromX: 1, fromY: 2 }), true, 'a fresh knockdown during get-up interrupts recovery');
  assert.equal(recoverer.somersaultRecovering, false, 'old recovery must no longer complete');
  assert.equal(recoverer._temporaryKnockdownProne, false, 'zero-Footing origin preserves 2.5x vulnerability');
  assert.equal(events.includes('launch'), true);
  assert.equal(events.includes('breakThrow'), true, 'the full fall replaces the in-flight somersault');
  assert.equal(events.includes('first-fall'), false, 'the existing prone source must not be overwritten');
  events.length = 0;
  recoverer.somersaultRecovering = false;
  assert.equal(enter(recoverer), false, 'a target already lying down only extends debuff duration');
  assert.equal(events.length, 0, 'an extension never replays the launch');

  console.log('Knockdown runtime preserved; retired mastery and loot excluded: OK');
}
run();
