#!/usr/bin/env node
'use strict';
// Executes docs/js/combat/boss-radial-throw.js in a vm: trapped tracking,
// trigger gating, radial victim selection/friendly fire, veteran
// crouch/spin phases, lich staged curl, and fury registry cleanup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

let nowMs = 100000;
const hits = [];
const registered = {};
const sandbox = {
  console,
  performance: { now: () => nowMs },
};
sandbox.window = {
  THREE: { Vector3: class { set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} } },
  addEventListener() {},
  Combat: {
    deps: null,
    animalAttacks: {
      register(id, def) { registered[id] = def; },
      start(c, id, ctx) {
        const def = registered[id];
        if (!def || c._animalAttack || (def.canStart && !def.canStart(c, ctx))) return false;
        const state = {};
        c._animalAttack = { id, def, state, ctx };
        def.start(c, state, ctx, sandbox.window.Combat.deps);
        return true;
      },
      update(c, dt) {
        const aa = c._animalAttack;
        if (!aa) return false;
        const busy = aa.def.update(c, aa.state, dt, sandbox.window.Combat.deps);
        if (!busy) c._animalAttack = null;
        return busy;
      },
      cancel(c) {
        const aa = c._animalAttack;
        if (!aa) return;
        aa.def.cancel?.(c, aa.state, sandbox.window.Combat.deps);
        c._animalAttack = null;
      },
      createParticleBatch: () => null,
    },
    beginStagedAction(opts) {
      const action = { ...opts, t: 0, phase: 'windup', cancelled: false,
        cancel() { if (!this.cancelled) { this.cancelled = true; this.phase = 'done'; opts.onCancel?.(); } } };
      return action;
    },
    isStaggered: c => !!c.prone,
  },
  DamageAuthority: { hit(victim, dmg, x, y, kb, opts) { hits.push({ victim, dmg, x, y, kb, opts, via: 'authority' }); return true; } },
  VeteranWildlife: { fleeing: c => c.state === 'fleeing-low-health' },
  WildlifeFoodWeb: { npcWalkerStrike(boss, target) { hits.push({ victim: target, via: 'scare' }); return true; } },
  KnockbackCollisionImpact: { hasRecentObstacleImpact: c => !!c._wallHit },
  BanditCombat: { naturalSwing: () => ({ anim: 'thrust', pose: null }) },
};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('docs/js/combat/boss-radial-throw.js', 'utf8'), sandbox);
const B = sandbox.window.BossRadialThrow;
assert.ok(B, 'BossRadialThrow exported');
assert.ok(registered.radialThrow, 'veteran attack registered');

const TILE = 64;
function makeDeps(over = {}) {
  return {
    TILE,
    player: { id: 'player', health: 100, x: TILE, y: 0, areaId: 'a' },
    players: null,
    hostileObjects: new Set(),
    companionObjects: new Set(),
    npcWalkers: [],
    creatureCanEnterTile: () => false, // Fully walled: every bearing blocked.
    damageCreature(victim, dmg, x, y, kb, opts) { hits.push({ victim, dmg, x, y, kb, opts, via: 'creature' }); return true; },
    damagePlayer(dmg, x, y, kb, opts) { hits.push({ dmg, x, y, kb, opts, via: 'player' }); return true; },
    spawnBurstEffect() {},
    setCreatureFrame(ref, url, kind, frame, genotype) { hits.push({ via: 'frame', url, frame, genotype }); },
    genotypeKindFor: () => 'nelk',
    renderGenotypeFor: c => c._veteranRenderGenotype || c.genotype,
    ...over,
  };
}
function veteran(over = {}) {
  return {
    id: 'vet', creatureKey: 'nelk', health: 500, maxHealth: 500, x: 0, y: 0, areaId: 'a',
    state: 'chase', facing: 0, groupRot: 1, pngRot: 1, scaleY: 1,
    veteran: { rank: 2, seed: 7 }, genotype: { plain: true }, _veteranRenderGenotype: { scarred: true },
    def: { modelWidth: 1, modelHeight: 1, sprites: { run: ['run1.png'] } },
    avatarRef: { group: { position: { y: 0.5 }, parent: null } },
    ...over,
  };
}
function pin(c, seconds, intent) {
  const steps = Math.round(seconds / 0.1);
  for (let i = 0; i < steps; i++) B.noteMovement(c, 0.1, 10, 0, true, false, intent);
}

// Trapped accumulation, decay, guards.
{
  const c = veteran();
  pin(c, 0.5);
  assert.ok(Math.abs(c._bossRadial.trappedS - 0.5) < 1e-9, 'blocked chase accumulates');
  B.noteMovement(c, 0.4, 10, 10, false, false, null);
  assert.ok(Math.abs(c._bossRadial.trappedS - 0.3) < 1e-9, 'clear movement decays at half rate');
  const blockedMode = veteran({ _collisionRepositionDebug: { active: true, mode: 'blocked' } });
  pin(blockedMode, 0.3);
  assert.ok(Math.abs(blockedMode._bossRadial.trappedS - 0.6) < 1e-9, 'reposition-blocked counts double');
  const wallHit = veteran({ _wallHit: true });
  pin(wallHit, 0.3);
  assert.ok(Math.abs(wallHit._bossRadial.trappedS - 0.6) < 1e-9, 'recent wall impact counts double');
  const fleeing = veteran({ state: 'fleeing-low-health' });
  pin(fleeing, 2, 'chase');
  assert.equal(fleeing._bossRadial.trappedS, 0, 'fleeing veteran never arms');
  const ordinary = veteran({ veteran: null });
  pin(ordinary, 2);
  assert.equal(ordinary._bossRadial, undefined, 'non-boss untouched');
}

// Gating: trapped time, opponent presence, bearings, cooldown.
{
  const deps = makeDeps();
  sandbox.window.Combat.deps = deps;
  const c = veteran();
  pin(c, 0.5);
  assert.equal(B.tryStartVeteran(c, deps.player), false, 'not trapped long enough');
  pin(c, 0.6);
  assert.equal(B.tryStartVeteran(c, deps.player), true, 'pinned veteran starts radial throw');
  assert.ok(c._animalAttack, 'attack committed');
  B.cancel(c);
  assert.equal(c._animalAttack, null, 'cancel clears attack');
  assert.equal(B.furyTargets(), null, 'cancel clears fury registry');
  pin(c, 2);
  assert.equal(B.tryStartVeteran(c, deps.player), false, 'cooldown blocks re-trigger');
  nowMs += 7100;
  pin(c, 2); // Re-trap after cooldown; no banking during cooldown.
  assert.equal(B.tryStartVeteran(c, deps.player), true, 'cooldown expiry + re-trap re-arms');
  B.cancel(c);

  const open = veteran();
  pin(open, 2);
  sandbox.window.Combat.deps = makeDeps({ creatureCanEnterTile: () => true });
  assert.equal(B.tryStartVeteran(open, deps.player), false, 'open bearings reject: not actually trapped');
  const lonely = veteran();
  pin(lonely, 2);
  sandbox.window.Combat.deps = makeDeps({ player: { id: 'p', health: 10, x: TILE * 9, y: 0, areaId: 'a' } });
  assert.equal(B.tryStartVeteran(lonely, null), false, 'no opponent in radius rejects');
}

// Veteran phases: crouch + fury ramp, spin strike, facing restore.
{
  hits.length = 0;
  const deps = makeDeps();
  const minion = { id: 'minion', health: 50, x: TILE * 0.5, y: 0, areaId: 'a' };
  const companion = { id: 'comp', health: 50, isCompanion: true, x: -TILE, y: 0, areaId: 'a' };
  const far = { id: 'far', health: 50, x: TILE * 5, y: 0, areaId: 'a' };
  const walker = { area: 'a', root: { position: { x: 0.5, z: 0.5 } }, rec: { id: 'npc1' } };
  deps.hostileObjects = new Set([minion, far]);
  deps.companionObjects = new Set([companion]);
  deps.npcWalkers = [walker];
  sandbox.window.Combat.deps = deps;
  const c = veteran();
  deps.hostileObjects.add(c);
  pin(c, 2);
  assert.equal(B.tryStartVeteran(c, deps.player), true);
  const aa = () => sandbox.window.Combat.animalAttacks;
  aa().update(c, 0.35);
  assert.ok(c.scaleY < 0.8 && c.scaleY > 0.55, 'mid-windup crouch');
  assert.ok(c._furyAlpha > 0.34 && c._furyAlpha < 0.9, 'fury alpha ramping');
  assert.equal(B.furyTargets()?.[0]?.category, 'fury', 'fury target published');
  aa().update(c, 0.35); // windup completes -> spin + strike
  assert.equal(c.scaleY, 1, 'uncrouched at spin');
  const frameHit = hits.find(h => h.via === 'frame');
  assert.equal(frameHit.genotype.scarred, true, 'spin frame uses scarred render genotype');
  const struck = hits.filter(h => h.via !== 'frame');
  assert.deepEqual(struck.map(h => h.victim?.id || h.via).sort(), ['comp', 'minion', 'player', 'scare'],
    'player, minion, companion thrown; walker scared; far/boss excluded');
  for (const h of struck.filter(h => h.kb)) {
    assert.equal(h.kb, 750, 'flat impulse');
    assert.equal(h.opts.attacker, c);
    assert.equal(h.opts.friendlyFire, true);
    assert.equal(h.opts.footingDamageMultiplier, 2.5);
  }
  aa().update(c, 0.2);
  assert.ok(c._furySpinYaw > 1 && c._furySpinYaw < 1 + Math.PI * 2, 'spin yaw unwrapped mid-revolution');
  aa().update(c, 0.2); // spin completes
  assert.equal(c.groupRot, 1, 'end facing restored');
  assert.equal(c._furySpinYaw, null, 'spin override released');
  aa().update(c, 0.4); // recover completes
  assert.equal(c._animalAttack, null, 'attack ends after recover');
  assert.equal(B.furyTargets(), null, 'fury registry empty after recover');
}

// Lich: staged curl, strike, cleanup on cancel.
{
  hits.length = 0;
  const deps = makeDeps();
  sandbox.window.Combat.deps = deps;
  const lich = {
    id: 'lich1', isHarlyaoLich: true, lichType: 'kanthic', health: 300, maxHealth: 300,
    x: 0, y: 0, areaId: 'a', facing: 0, def: {},
    avatarRef: { modelHeight: 1.8, neckJoint: { front: { rotation: { x: 0 } }, back: { rotation: { x: 0 } } },
      legs: { released: 0, group: { updateWorldMatrix() {}, localToWorld(v) { return v; } },
        getRestStance: () => ({ left: { ankle: { x: -0.1, y: 0, z: 0 } }, right: { ankle: { x: 0.1, y: 0, z: 0 } } }),
        applyWorldFootTargets() {}, setExternalFootTargets() {}, releaseExternalFootTargets() { this.released++; return true; } } },
  };
  pin(lich, 2, 'retreat');
  assert.equal(B.tryStartLich(lich, deps), true, 'pinned lich starts radial throw');
  assert.equal(lich._lichCastingAbility, 'radialThrow');
  assert.ok(lich._banditSwingPose.windup.bodySink > 0, 'curl pose sinks');
  assert.ok(lich._banditSwingPose.strike.x > lich._banditSwingPose.windup.x, 'strike fans wider than windup tuck');
  assert.equal(lich._banditSwingHoldS, 0, 'pose hold zeroed');
  assert.equal(lich._banditSwingReturnS, 0.35, 'pose return spans recover');
  assert.equal(B.isActive(lich), true, 'radial active during windup');
  lich._banditAction.t = 0.35;
  const midCurl = B.lichCurlLift(lich);
  assert.ok(midCurl > 0, 'curl lift rises during windup');
  lich._banditAction.t = 0.69;
  const peakCurl = B.lichCurlLift(lich);
  lich._banditAction.t = 0.85; // strike phase derived from clock, not action.phase
  assert.ok(B.lichCurlLift(lich) < peakCurl, 'curl fans out during strike');
  lich._banditAction.t = 1.1; // recover
  assert.equal(B.lichCurlLift(lich), 0, 'curl fully released in recover');
  lich._banditAction.onStrike();
  assert.equal(hits.filter(h => h.via === 'authority').length, 1, 'lich blast throws the player');
  lich._banditAction.cancel();
  assert.equal(lich._lichRadial, null, 'cancel clears radial state');
  assert.equal(lich._banditAction, null, 'cancel clears staged action (not busy forever)');
  assert.equal(lich._banditSwingReturnS, 0, 'cancel resets pose return');
  assert.equal(B.isActive(lich), false, 'radial inactive after cancel');
  assert.equal(lich.avatarRef.legs.released >= 1, true, 'leg fold released on cancel');
  pin(lich, 2, 'retreat');
  assert.equal(B.tryStartLich(lich, deps), false, 'lich cooldown blocks immediate repeat');
}

// Patrol-chase radial carries wildlifeTarget so leaving-chase cleanup keeps it.
{
  const deps = makeDeps();
  sandbox.window.Combat.deps = deps;
  const c = veteran({ state: 'patrol-chase' });
  pin(c, 2);
  assert.equal(B.tryStartVeteran(c, { id: 'prey', health: 10, x: TILE, y: 0, areaId: 'a' }), true);
  assert.equal(c._animalAttack.ctx.wildlifeTarget, true, 'patrol radial marked wildlife-target');
  assert.equal(registered.radialThrow.noHypedEcho, true, 'radial never consumes Fey-Hyped credit');
  B.cancel(c);
}

// Config override.
B.applyConfig({ creatureAttacks: { bossRadialThrow: { COOLDOWN_S: 5, KNOCKBACK_PX_S: 'junk' } } });
assert.equal(B.tuning.COOLDOWN_S, 5, 'config applies');
assert.equal(B.tuning.KNOCKBACK_PX_S, 750, 'junk config ignored');


// Audit fixes: stale bank, guards, victim filters, lich prone cancel, spin facing, config clamps.
{
  const deps = makeDeps(); sandbox.window.Combat.deps = deps;
  const stale = veteran(); pin(stale, 2); nowMs += 600;
  assert.equal(B.tryStartVeteran(stale, deps.player), false, 'stale banked trap expires');
  assert.equal(stale._bossRadial.trappedS, 0, 'stale trap zeroed');
  const aboard = veteran({ _wagonAboard: true }); pin(aboard, 2);
  assert.equal(aboard._bossRadial.trappedS, 0, 'wagon-aboard boss never arms');
  const swimmer = veteran(); pin(swimmer, 2);
  sandbox.window.Combat.deps = makeDeps({ isCreatureSwimming: () => true });
  assert.equal(B.tryStartVeteran(swimmer, deps.player), false, 'swimming boss cannot radial');
  sandbox.window.Combat.deps = deps;
  const seatedDeps = makeDeps({ getPlayerSeat: () => ({ phase: 'active' }) });
  assert.equal(B.opponentsInRadius(veteran(), 'veteran', seatedDeps).length, 0, 'seated player excluded (no prone soft-lock)');
  const highDeps = makeDeps({ getActorWorldY: a => a.id === 'player' ? 3 : 0 });
  assert.equal(B.opponentsInRadius(veteran(), 'veteran', highDeps).length, 0, 'victim on another floor excluded');
  sandbox.window.NearbyVolumeCollision = { segmentHit: () => ({ t: 0.5 }) };
  assert.equal(B.opponentsInRadius(veteran(), 'veteran', deps).length, 0, 'victim behind wall excluded');
  delete sandbox.window.NearbyVolumeCollision;
  // Cancel mid-spin restores facing.
  const c = veteran(); pin(c, 2);
  assert.equal(B.tryStartVeteran(c, deps.player), true);
  const aa = sandbox.window.Combat.animalAttacks;
  aa.update(c, 0.7); aa.update(c, 0.2);
  assert.ok(c._furySpinYaw > 1, 'mid-spin yaw unwrapped');
  c.groupRot = c._furySpinYaw; c.pngRot = c._furySpinYaw; // Renderer copies spin yaw into persistent state.
  B.cancel(c);
  assert.equal(c.groupRot, 1, 'cancel mid-spin restores groupRot');
  assert.equal(c.pngRot, 1, 'cancel mid-spin restores pngRot');
  // Lich prone during windup cancels via staged onUpdate, strike never fires.
  hits.length = 0;
  const lich = { id: 'lich2', isHarlyaoLich: true, health: 300, maxHealth: 300, x: 0, y: 0, areaId: 'a', facing: 0, def: {},
    avatarRef: { modelHeight: 1.8, neckJoint: { front: { rotation: { x: 0 } }, back: { rotation: { x: 0 } } },
      legs: { released: 0, releaseExternalFootTargets() { this.released++; return true; } } } };
  pin(lich, 2, 'retreat');
  assert.equal(B.tryStartLich(lich, deps), true);
  lich.prone = true;
  lich._banditAction.onUpdate(lich._banditAction);
  assert.equal(lich._lichRadial, null, 'prone lich radial cancelled in staged owner');
  assert.equal(lich._banditAction, null, 'prone lich staged action cleared');
  assert.equal(hits.filter(h => h.via === 'authority').length, 0, 'prone lich never strikes');
}
B.applyConfig({ creatureAttacks: { bossRadialThrow: { FURY_ALPHA_MIN: 0, FURY_ALPHA_MAX: 5, BEARING_BLOCKED_MIN: 99, MIN_MOVE_FRAC: 9 } } });
assert.equal(B.tuning.FURY_ALPHA_MIN, 0.34, 'fury alpha min clamped to encode range');
assert.equal(B.tuning.FURY_ALPHA_MAX, 0.9, 'fury alpha max clamped to encode range');
assert.equal(B.tuning.BEARING_BLOCKED_MIN, 8, 'bearing min clamped');
assert.equal(B.tuning.MIN_MOVE_FRAC, 1, 'move frac clamped');

console.log('Boss radial throw: trapped tracking, gating, strike, veteran spin, lich curl passed');
