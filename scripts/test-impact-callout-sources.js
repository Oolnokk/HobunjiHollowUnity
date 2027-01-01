#!/usr/bin/env node
'use strict';
// IMPACT!!! must appear for every applied collision impact near the local
// player, not only for hits the player/pet is credited with. Executes the
// real owners: KnockbackCollisionImpact (hit shove, panicked-roll wall,
// rebound aerial lunge, cliff fall), FeyIllusions (panicked-roll self +
// ally transfer), FallSystem (ordinary landing), BattleTactics (missed and
// landed descending attacks) and the WorldPopupText callout gate (player
// anchor). Presentation stubs only record what the real code spawns.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const TILE = 64;
let nowMs = 0;
const advance = (ms = 2000) => { nowMs += ms; }; // Clears coalesce + rolling cap between scenarios.
const callouts = [], numbers = [], knockbacks = [];
const player = { name: 'player', x: 0, y: 0, areaId: 'farm', health: 100, footing: 100, angle: 0 };
const hooks = { dealHealthDamage(target, amount) { const applied = Math.min(target.health, amount); target.health -= applied; return { applied, lethal: target.health <= 0 }; } };
const entity = (overrides = {}) => ({ name: 'actor', x: TILE, y: 0, areaId: 'farm', health: 100, footing: 100, ...overrides });

const window = {
  addEventListener() {},
  ActorRegistry: {
    getLocalPlayer: () => player,
    isPlayer: e => e === player,
    isLocalPlayer: e => e === player,
    areaOf: e => e?.areaId ?? null,
    ownerPlayerOf: () => null,
  },
  Combat: { deps: {
    player, TILE, getCurrentArea: () => 'farm',
    companionObjects: [], hostileObjects: [],
    applyKnockback(ally, fromX, fromY, speed, meta) { knockbacks.push({ ally, fromX, fromY, speed, meta }); },
  } },
  ResourceSystem: {
    spendFooting(e, amount) { const lost = Math.min(Math.max(0, e.footing), amount); e.footing -= lost; return lost; },
    addAffliction: (e, id, amount) => amount,
    enforceCaps() {},
    exhaustionIncomingMultiplier: () => 1,
    removeAffliction: () => 0,
    getAffliction: () => 0,
    movementClockSeconds: () => 0,
    applyDamage(e, amount) { const lost = Math.min(Math.max(0, e.health - 1), amount); e.health -= lost; return lost; },
  },
  WorldPopupText: {
    isLocalCombatSource: attacker => attacker === player,
    showCombatEffect(e, id, amount, credited, source) {
      if (!credited) return null;
      numbers.push({ e, id, amount, source });
      return numbers.length;
    },
    showImpactCallout(e) { callouts.push(e); return callouts.length; },
  },
  TechniqueScrolls: { isBattleTacticUnlocked: id => id === 'vault' },
  PlayerJump: {
    startVault(height, session) { player._freeJump = { phase: 'air', vault: session, feetY: 0, vy: 1 }; return true; },
    reset() { player._freeJump = null; },
  },
};
const context = { window, performance: { now: () => nowMs }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } };
for (const file of [
  'docs/js/combat/knockback-collision-impact.js',
  'docs/js/combat/fey-illusions.js',
  'docs/js/fall-system.js',
  'docs/js/combat/battle-tactics.js',
  'docs/js/creature-cliff-climb.js',
]) vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
const Impact = window.KnockbackCollisionImpact;
assert(Impact && window.FeyIllusions && window.FallSystem && window.BattleTactics && window.CreatureCliffClimb, 'real owners register');
assert.equal(Impact.IMPACT_CALLOUT.radiusTiles, 16);

// --- Credited hit shove: numbers + one callout (pre-existing behavior). ---
{
  const hostile = entity({ name: 'bandit', hostile: true });
  Impact.begin(hostile, TILE, 1, true);
  const result = Impact.resolve(hostile, { kind: 'stone' }, TILE, hooks);
  assert.equal(result.impactCallout, true);
  assert.deepEqual(callouts, [hostile]);
  assert.ok(numbers.length > 0 && numbers.every(n => n.source === 'impact'), 'credited impact numbers still spawn');
}

// --- Uncredited shoves: friendly NPC and friendly animal both call out,
//     with no numeric popups (numbers stay credit-only). ---
advance();
{
  const npc = entity({ name: 'villager', x: 2 * TILE });
  const animal = entity({ name: 'companion hound', x: 3 * TILE, isCompanion: true });
  const numbersBefore = numbers.length;
  Impact.begin(npc, TILE, 1); // Shove from some other source, no local credit.
  assert.equal(Impact.resolve(npc, { kind: 'wood' }, TILE, hooks).impactCallout, true, 'friendly NPC impact shows');
  assert.equal(Impact.resolveStrength(animal, { kind: 'stone' }, 1, TILE, hooks, { mode: 'explicit' }).impactCallout, true, 'friendly animal impact shows');
  assert.deepEqual(callouts.slice(-2), [npc, animal]);
  assert.equal(numbers.length, numbersBefore, 'uncredited impacts spawn the callout only, no numbers');
}

// --- Distance / area cutoff: applied effects still land, callout does not. ---
advance();
{
  const far = entity({ name: 'far npc', x: 17 * TILE });
  const elsewhere = entity({ name: 'other-map npc', x: TILE, areaId: 'town' });
  const edge = entity({ name: 'edge npc', x: 16 * TILE });
  const before = callouts.length;
  const farResult = Impact.resolveStrength(far, { kind: 'stone' }, 1, TILE, hooks);
  assert.ok(farResult.appliedEffects.health > 0, 'far impact still applies');
  assert.equal(farResult.impactCallout, false, 'beyond the nearby radius: no callout');
  assert.equal(Impact.resolveStrength(elsewhere, { kind: 'stone' }, 1, TILE, hooks).impactCallout, false, 'another area at the same coordinates: no callout');
  assert.equal(Impact.resolveStrength(edge, { kind: 'stone' }, 1, TILE, hooks).impactCallout, true, 'exactly at the radius: callout');
  assert.equal(callouts.length, before + 1);
}

// --- No applied effect, no callout. ---
advance();
{
  const spent = entity({ name: 'footing-spent', footing: 0 });
  const result = Impact.resolveStrength(spent, { kind: 'fallback' }, 1, TILE, hooks);
  assert.deepEqual({ ...result.appliedEffects }, {});
  assert.equal(result.impactCallout, false);
}

// --- Coalesce per actor, then the rolling cap across actors. ---
advance();
{
  const actor = entity({ name: 'repeated' });
  assert.equal(Impact.resolveStrength(actor, { kind: 'stone' }, 1, TILE, hooks).impactCallout, true);
  assert.equal(Impact.resolveStrength(actor, { kind: 'stone' }, 1, TILE, hooks).impactCallout, false, 'same actor inside the coalesce window is suppressed');
  advance(Impact.IMPACT_CALLOUT.coalesceMs + 1);
  assert.equal(Impact.resolveStrength(actor, { kind: 'stone' }, 1, TILE, hooks).impactCallout, true, 'after the window it shows again');
}
advance();
{
  const herd = Array.from({ length: Impact.IMPACT_CALLOUT.maxPerWindow + 3 }, (_, i) => entity({ name: 'herd' + i, x: TILE + i }));
  const shown = herd.filter(e => Impact.resolveStrength(e, { kind: 'stone' }, 1, TILE, hooks).impactCallout).length;
  assert.equal(shown, Impact.IMPACT_CALLOUT.maxPerWindow - Impact.IMPACT_CALLOUT.priorityReserve,
    'rolling cap bounds a simultaneous herd, reserving slots for local/credited impacts');
  assert.equal(Impact.resolveStrength(player, { kind: 'stone' }, 1, TILE, hooks).impactCallout, true,
    'the local player is not starved by the herd cap');
  advance(Impact.IMPACT_CALLOUT.windowMs + 1);
  assert.equal(Impact.resolveStrength(herd.at(-1), { kind: 'stone' }, 1, TILE, hooks).impactCallout, true, 'cap refills after the window');
}

// --- Panicked roll: self wall impact (NPC and player) through FeyIllusions. ---
advance();
{
  const roller = entity({ name: 'panicked bandit', x: 2 * TILE, dodging: true, dodgeT: 0.22 });
  window.FeyIllusions.onStaminaSpent(roller, { spent: 10, panicSpent: 4 }, { dodge: true });
  window.FeyIllusions.onDodgeStarted(roller);
  const before = callouts.length, healthBefore = roller.health;
  assert.equal(window.FeyIllusions.onDodgeBlocked(roller, { remainingPx: 2 * TILE, descriptor: { kind: 'stone', label: 'Panicked roll blocked by terrain' }, hooks }), true);
  assert.ok(roller.health < healthBefore, 'panicked roll into terrain applies the collision profile to the roller');
  assert.equal(callouts.length, before + 1);
  assert.equal(callouts.at(-1), roller, 'IMPACT!!! on the panicked roller');
}
advance();
{
  player.dodging = true; player.dodgeT = 0.22;
  window.FeyIllusions.onStaminaSpent(player, { spent: 10, panicSpent: 4 }, { dodge: true });
  window.FeyIllusions.onDodgeStarted(player);
  assert.equal(window.FeyIllusions.onDodgeBlocked(player, { remainingPx: 2 * TILE, descriptor: { kind: 'stone' }, hooks }), true);
  assert.equal(callouts.at(-1), player, 'IMPACT!!! on the player for their own panicked-roll wall impact');
  player.dodging = false;
}

// --- Panicked roll ally transfer: footing + shove (no health profile), and
//     IMPACT!!! on the ally rolled through. ---
advance();
{
  const ally = entity({ name: 'ally', x: TILE, isCompanion: true });
  window.Combat.deps.companionObjects = [ally];
  player.x = 0; player.y = 0; player.dodging = true; player.dodgeT = 0.22;
  window.FeyIllusions.onStaminaSpent(player, { spent: 10, panicSpent: 3 }, { dodge: true });
  window.FeyIllusions.onDodgeStarted(player);
  const footingBefore = ally.footing, healthBefore = ally.health, before = callouts.length;
  window.FeyIllusions.onDodgeStep(player, 0, 0, 2 * TILE, 0);
  assert.equal(ally.footing, footingBefore - 3, 'transfer spends the panic reserve as ally Footing');
  assert.equal(ally.health, healthBefore, 'transfer itself applies no collision Health profile');
  assert.equal(knockbacks.at(-1).ally, ally);
  assert.equal(knockbacks.at(-1).speed, 24, 'transfer shoves the ally at panicSpent * 8 px/s');
  assert.equal(callouts.length, before + 1);
  assert.equal(callouts.at(-1), ally, 'IMPACT!!! on the ally rolled through');
  player.dodging = false;
  window.Combat.deps.companionObjects = [];
}

// --- Rebound trinket: aerial lunge into terrain, player self-impact scaled
//     by the trinket efficacy; ordinary NPC/animal aerial lunges too. ---
advance();
{
  const before = callouts.length;
  const result = Impact.resolveAerialLunge(player,
    { airborne: true, lungeMaxDistancePx: 3 * TILE, lungeTraveledPx: TILE },
    { kind: 'stone', label: 'Airborne player lunge into terrain' }, TILE, hooks, 2);
  assert.equal(result.mode, 'aerial-lunge');
  assert.equal(result.deficitTiles, 4, 'unused travel (2 tiles) scaled by one rebound copy (x2)');
  assert.equal(callouts.length, before + 1);
  assert.equal(callouts.at(-1), player, 'IMPACT!!! on the rebounding player');
}
advance();
{
  const beast = entity({ name: 'lunging beast', x: 2 * TILE });
  const result = Impact.resolveAerialLunge(beast,
    { airborne: true, lungeMaxDistancePx: 2 * TILE, lungeTraveledPx: 0 },
    { kind: 'stone' }, TILE, hooks);
  assert.equal(result.impactCallout, true, 'animal aerial lunge into terrain shows');
  assert.equal(callouts.at(-1), beast);
}

// --- Fall damage: cliff/ledge profile and ordinary FallSystem landings. ---
advance();
{
  const animal = entity({ name: 'fallen goat', x: 2 * TILE });
  const result = Impact.resolveStrength(animal, { kind: 'stone', label: 'Cliff fall' }, 2, TILE, hooks,
    { mode: 'ledge-fall', dropWorld: 5, dropTiers: 2, popupCredit: false });
  assert.equal(result.impactCallout, true, 'uncredited cliff fall on a nearby animal shows');
  assert.equal(callouts.at(-1), animal);
}
advance();
{
  window.FallSystem.init({ PLATEAU_UNIT: 2.5, TILE, enterProneIfDepleted: () => false });
  const npc = entity({ name: 'landing npc', x: 2 * TILE });
  const cost = window.FallSystem.land(npc, { dropWorld: 7.5, source: 'fall' });
  assert.ok(cost.footing > 0);
  assert.equal(callouts.at(-1), npc, 'ordinary fall landing that costs Footing shows IMPACT!!!');
  const before = callouts.length;
  const soft = entity({ name: 'soft landing', x: 2 * TILE });
  assert.equal(window.FallSystem.land(soft, { dropWorld: 1, source: 'fall' }).footing, 0);
  const far = entity({ name: 'far landing', x: 40 * TILE });
  window.FallSystem.land(far, { dropWorld: 7.5, source: 'fall' });
  assert.equal(callouts.length, before, 'safe drops and far landings stay silent');
}

// --- Cliff-climb knock-off fall (non-prone flat profile, uncredited). ---
advance();
{
  window.CreatureCliffClimb.init({ TILE, getCurrentArea: () => 'farm' });
  const climber = entity({ name: 'knocked-off climber', x: 2 * TILE, state: 'chase' });
  climber._cliffClimb = { phase: 'climb', t: 0, descending: false,
    startX: climber.x, startY: climber.y, endX: climber.x, endY: climber.y,
    originX: climber.x, originY: climber.y, surfaceStartY: 5, surfaceEndY: 0, surfaceY: 5 };
  assert.equal(window.CreatureCliffClimb.knockOff(climber, 'shot while climbing', false), true);
  const before = callouts.length, healthBefore = climber.health;
  window.CreatureCliffClimb.update(climber, 1, player); // Fall completes and lands hard.
  assert.ok(climber.health < healthBefore && climber.footing < 100, 'cliff fall applies its flat Health/Footing profile');
  assert.equal(callouts.length, before + 1, 'uncredited nearby cliff-climb fall shows IMPACT!!!');
  assert.equal(callouts.at(-1), climber);
}

// --- Attack from above: a miss punishes the attacker (uncredited fall), a
//     landed dive transfers the fall to the victim (credited). Real
//     BattleTactics flow; resolveFall mirrors game.js wiring into the
//     collision owner. ---
{
  const gear = {};
  window.BattleTactics.init({
    TILE, getPlayer: () => player, getCurrentArea: () => 'farm',
    currentWeaponKey: () => 'pole', getWeaponDefinition: () => ({ shapeKey: 'fishingspear' }),
    getGearInventory: () => gear, canActivate: () => true, canStartTactic: () => true,
    getVaultHeight: () => 2, getGroundY: () => 0, getTargetFeetY: t => t.feetY ?? 0,
    resolveFall: (actor, drop, credit) => Impact.resolveStrength(actor, { kind: 'stone', label: 'Cliff fall' },
      drop / 2.5, TILE, hooks, { mode: 'ledge-fall', dropWorld: drop, dropTiers: drop / 2.5, popupCredit: credit }),
  });
  assert.equal(window.BattleTactics.assign('vault'), true);
  advance();
  player.health = 100; player.footing = 100;
  assert.equal(window.BattleTactics.activateSelected(), true);
  window.BattleTactics.noteVaultHeight(player, 2);
  player._freeJump.feetY = 2;
  assert.equal(window.BattleTactics.takeVaultForLunge(player, -0.7).downward, true);
  const miss = {};
  window.BattleTactics.attackStarted(player, miss, 0);
  window.BattleTactics.vaultLanding(player, 0);
  window.BattleTactics.attackFinished(player, miss);
  const before = callouts.length;
  window.BattleTactics.tick(0.01, 'farm'); // Deferred self-impact resolves here, popupCredit=false.
  assert.equal(callouts.length, before + 1, 'missed descending attack shows IMPACT!!! on the attacker');
  assert.equal(callouts.at(-1), player);

  advance();
  const victim = entity({ name: 'dive victim', x: TILE, feetY: 0 });
  player._freeJump = null;
  assert.equal(window.BattleTactics.activateSelected(), true);
  window.BattleTactics.noteVaultHeight(player, 2);
  player._freeJump.feetY = 2;
  window.BattleTactics.takeVaultForLunge(player, -0.7);
  const dive = {};
  window.BattleTactics.attackStarted(player, dive, -0.7);
  window.BattleTactics.noteHit(player, victim, { attacker: player });
  window.BattleTactics.attackFinished(player, dive);
  assert.equal(callouts.at(-1), victim, 'landed descending attack shows IMPACT!!! on the victim');
  window.BattleTactics.vaultLanding(player, 0);
  window.BattleTactics.tick(0.01, 'farm');
  assert.equal(callouts.at(-1), victim, 'landed dive does not also punish the attacker');
}

// --- WorldPopupText gate: IMPACT!!! may anchor on the local player root;
//     HEADSHOT!!! stays NPC-only. Executes the real callout functions. ---
{
  const source = fs.readFileSync('docs/js/world-popup-text.js', 'utf8');
  const start = source.indexOf('  function isLocalCombatSource(');
  const end = source.indexOf('  function finishLevelUpAnnouncement(', start);
  assert.ok(start >= 0 && end > start);
  const scene = { isScene: true };
  const playerRoot = { parent: scene };
  const npcRoot = { parent: scene };
  const spawned = [];
  const gate = vm.runInNewContext(
    source.slice(start, end) + '\n({ showImpactCallout, showHeadshotCallout, showMissCallout, showEvadeCallout });',
    {
      window: { ActorRegistry: {
        isPlayer: e => e === player, isLocalPlayer: e => e === player,
        ownerPlayerOf: () => null,
      } },
      state: { deps: { getActiveScene: () => scene, playerRoot } },
      iconAnchorScene: root => root.parent,
      showChange: () => null,
      spawn: entry => { spawned.push(entry); return spawned.length; },
    });
  assert.equal(gate.showImpactCallout(player), 1, 'player IMPACT!!! spawns');
  assert.equal(spawned[0].text, 'IMPACT!!!');
  assert.equal(spawned[0].root, playerRoot, 'player callout anchors on the shared player root');
  assert.equal(gate.showHeadshotCallout(player, player), null, 'headshot on the player stays suppressed');
  const npc = { root: npcRoot };
  assert.equal(gate.showImpactCallout(npc), 2, 'NPC IMPACT!!! still spawns on its own root');
  assert.equal(spawned[1].root, npcRoot);
  assert.equal(gate.showMissCallout(player),3);
  assert.equal(gate.showEvadeCallout(npc),4);
  assert.equal(spawned[2].root,playerRoot);
  assert.equal(spawned[3].root,npcRoot);
  assert.equal(spawned[2].text,'MISS!');
  assert.equal(spawned[3].text,'EVADE!');
  assert(spawned[0].emphasis && !spawned[2].emphasis && !spawned[3].emphasis,'impact keeps the existing larger base size and peak animation');
  assert.equal(gate.showMissCallout(npc),5);
  assert.equal(gate.showEvadeCallout(player),6);
}


// --- Audit regressions: min threshold, depleted-Footing fall, NaN --------
advance();
{
  const before = callouts.length;
  const graze = entity({ name: 'graze', x: TILE });
  const result = Impact.resolveStrength(graze, { kind: 'fallback' }, 0.02, TILE, hooks);
  assert.equal(result.impactCallout, false, 'sub-threshold graze shows no IMPACT!!!');
  assert.equal(callouts.length, before);
  const nanActor = entity({ name: 'nan', x: NaN, y: NaN });
  assert.equal(Impact.showImpactCalloutIfNearby(nanActor, TILE), false, 'NaN position never callouts');
  Impact.begin(nanActor, TILE, 1, true);
  assert.equal(Impact.resolve(nanActor, { kind: 'stone' }, TILE, hooks).impactCallout, false,
    'NaN knockback start resolves to no phantom impact');
}
advance();
{
  window.FallSystem.init({ PLATEAU_UNIT: 2.5, TILE, enterProneIfDepleted: () => false });
  const depleted = entity({ name: 'depleted faller', x: 2 * TILE, footing: 0 });
  const cost = window.FallSystem.land(depleted, { dropWorld: 7.5, source: 'fall' });
  assert.ok(cost.footing > 0 && cost.footingLost === 0, 'hard fall onto depleted Footing loses nothing more');
  assert.equal(callouts.at(-1), depleted, 'but it still shows IMPACT!!!');
  const before = callouts.length;
  window.FallSystem.land(entity({ name: 'nan fall', x: TILE }), { dropWorld: NaN, dirX: NaN, source: 'fall' });
  assert.equal(callouts.length, before, 'NaN drop shows nothing');
}

console.log('IMPACT!!! callout sources (hit, friendly NPC/animal, panicked roll self+ally, rebound, falls, descending miss/hit, radius/coalesce/cap): PASS');
