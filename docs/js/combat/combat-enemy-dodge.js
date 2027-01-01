// Enemy dodge reactions and outfit-weight combat integration.
(() => {
  'use strict';

  if (Number(window.EnemyDodge?.version) >= 1 || !window.BanditCombat) return;

  const VERSION = 1;
  const DEFAULTS = Object.freeze({
    chanceByRank: Object.freeze({ grunt: 0.17, flasker: 0.22, lieutenant: 0.26, captain: 0.35 }),
    reactionDelayS: 0.055, // NPC-vs-NPC staged duels only; player attacks use reactionSByRank below.
    reactionSByRank: Object.freeze({ grunt: 0.34, flasker: 0.3, lieutenant: 0.26, captain: 0.22 }), // How long an attack must have been on show.
    commitLeadS: 0.3, // Rolls this long before the expected impact — the moment a feint has to outlast.
    fullWindowS: 0.6, // Warning beyond the reaction time at which the chance stops growing.
    windowChanceMul: 2, // Rank chance multiplier at full warning (0 at or below the reaction time).
    maxChance: 0.85,
    cooldownS: 1.15,
    staminaCost: 18,
    speedPxS: 600,
    durationS: 0.22,
    iframeMs: 380,
    lungeThreatFraction: 0.72,
    reachPaddingTiles: 0.18,
    fireRollThreshold: 8, // Burning plus Kindling buildup that makes a combatant roll to shed it.
  });

  let deps = null; // Captured from BanditCombat.init and used by swept movement, stamina, and deterministic AI rolls.
  let tuning = { ...DEFAULTS, chanceByRank: { ...DEFAULTS.chanceByRank }, reactionSByRank: { ...DEFAULTS.reactionSByRank } }; // Mutable authored dodge tuning replaced atomically by attack-values.json.
  let lastEvent = null; // Latest dodge decision exposed in-page for mobile testing without DevTools.
  let dodgeCount = 0; // Session counter used by diagnostics to confirm enemies are actually reacting.

  const originalInit = window.BanditCombat.init.bind(window.BanditCombat); // Preserves the existing combat dependency initialization.
  const originalMakeEntity = window.BanditCombat.makeEntity.bind(window.BanditCombat); // Preserves roster/avatar/stat construction beneath outfit profiling.
  const originalUpdateCombatAI = window.BanditCombat.updateCombatAI.bind(window.BanditCombat); // Preserves the existing melee/ranged behavior beneath dodge interception.

  function clamp01(value) { return Math.max(0, Math.min(1, Number(value) || 0)); }

  function signedAngleDelta(target, current) {
    let delta = (Number(target) || 0) - (Number(current) || 0); // Normalized below for stable cone checks around the ±PI seam.
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    return delta;
  }

  function applyConfig(config = {}) {
    const next = { ...tuning, chanceByRank: { ...tuning.chanceByRank }, reactionSByRank: { ...tuning.reactionSByRank } }; // Keeps readers from observing a partially applied config.
    for (const key of ['reactionDelayS', 'cooldownS', 'staminaCost', 'speedPxS', 'durationS', 'iframeMs', 'lungeThreatFraction', 'reachPaddingTiles', 'commitLeadS', 'fullWindowS', 'windowChanceMul', 'maxChance', 'fireRollThreshold']) {
      const value = Number(config[key]); // Candidate authored number validated before it can replace a safe fallback.
      if (Number.isFinite(value) && value >= 0) next[key] = value;
    }
    for (const rank of ['grunt', 'flasker', 'lieutenant', 'captain']) {
      const value = Number(config.chanceByRank?.[rank]); // Rank-specific reaction chance preserves the intended gang hierarchy.
      if (Number.isFinite(value)) next.chanceByRank[rank] = clamp01(value);
      const reactionS = Number(config.reactionSByRank?.[rank]);
      if (Number.isFinite(reactionS) && reactionS >= 0) next.reactionSByRank[rank] = reactionS;
    }
    tuning = next;
  }

  function profileOutfit(entity) {
    const clothing = window.ClothingWeavingSystem; // Shared authority for player and NPC weight/unit tradeoffs.
    const items = clothing?.outfitItemsFromRoster?.(entity?.rosterRecord) || []; // NPC cosmetics translated into ordinary clothing descriptors.
    const existingWeight = Number(entity?.outfitWeightUnits); // Explicit caller override remains valid for authored/test combatants.
    const weight = Number.isFinite(existingWeight) && existingWeight >= 0
      ? existingWeight
      : (clothing?.totalOutfitWeight?.(items) || 0);
    entity.outfitWeightUnits = weight;
    entity._usesOutfitWeight = true;
    entity.outfitArmorStats = clothing?.armorStats?.(weight) || {
      weightUnits: weight,
      damageTakenMul: 1,
      footingTakenMul: 1,
      dodgeEfficacy: 1,
      combatMoveMul: 1,
    };
    entity._enemyDodgeCooldownT = Math.max(0, Number(entity._enemyDodgeCooldownT) || 0);
    return entity.outfitArmorStats;
  }

  const UNARMORED_DODGE = Object.freeze({ weightUnits: 0, dodgeEfficacy: 1, combatMoveMul: 1, damageTakenMul: 1, footingTakenMul: 1 }); // Animals never enter humanoid outfit profiling.
  function armorStats(entity) {
    if (!entity?.isBandit && !entity?.isTribeHunter) return UNARMORED_DODGE;
    return window.ClothingWeavingSystem?.armorStatsForEntity?.(entity)
      || entity?.outfitArmorStats
      || profileOutfit(entity);
  }

  function combatMoveMultiplier(entity) {
    return Math.max(0, Number(armorStats(entity)?.combatMoveMul) || 1);
  }

  function threatStatus(entity, threat) {
    const attacker = threat?.attacker;
    if (!entity || !attacker || entity.health <= 0) return { exposed: false, reason: 'no-threat' };
    const dx = entity.x - attacker.x; // Horizontal threat vector used for range and bearing.
    const dy = entity.y - attacker.y; // Horizontal threat vector used for range and bearing.
    const distancePx = Math.hypot(dx, dy);
    const yaw = Number.isFinite(Number(threat.yaw)) ? Number(threat.yaw) : (Number(attacker.angle) || 0); // Windup-locked attack direction.
    const angleToEnemy = Math.atan2(dy, dx); // Enemy bearing compared with the authored attack cone.
    const reachPx = Math.max(0, Number(threat.rangePx) || 0)
      + Math.max(0, Number(threat.lungePx) || 0) * tuning.lungeThreatFraction
      + tuning.reachPaddingTiles * (deps?.TILE || 64);
    const insideCone = Math.abs(signedAngleDelta(angleToEnemy, yaw)) <= Math.max(0, Number(threat.halfConeRad) || 0);
    return { exposed: insideCone && distancePx <= reachPx, insideCone, distancePx, reachPx, yaw, angleToEnemy };
  }

  // Seconds until this attack reaches this defender. A lunge arrives sooner on a near target than a far
  // one (same ease-out as the movement), and nothing lands before the windup ahead of it is over.
  function timeToImpactS(entity, threat) {
    const lungeS = Number(threat.lungeS) || 0;
    if (!(lungeS > 0) || !(threat.lungePx > 0)) return Math.max(0, Number(threat.timeToImpactS) || 0);
    const gapPx = Math.max(0, Math.hypot(entity.x - threat.attacker.x, entity.y - threat.attacker.y) - (Number(threat.rangePx) || 0));
    const progress = clamp01((Number(threat.lungeElapsedS) || 0) / lungeS);
    const eased = clamp01(1 - (1 - progress) ** 3 + gapPx / threat.lungePx);
    const arrival = 1 - Math.cbrt(1 - eased);
    return (Number(threat.windupLeftS) || 0) + Math.max(0, arrival - progress) * lungeS + (Number(threat.strikeLeftS) || 0);
  }

  function reactionS(entity) {
    return tuning.reactionSByRank[entity?.banditRank] ?? tuning.reactionSByRank.grunt;
  }

  // 0 when the whole warning (already shown plus still to come) is shorter than the reaction time.
  function warningChanceMultiplier(entity, threat) {
    const warningS = (Number(threat.shownS) || 0) + timeToImpactS(entity, threat);
    return clamp01((warningS - reactionS(entity)) / Math.max(0.01, tuning.fullWindowS)) * tuning.windowChanceMul;
  }

  function busyWithOwnAction(entity) {
    return !!(entity._banditAction || entity._banditPreparedCharge || entity._banditLunging || entity._rangedAction || entity.retreatT > 0 || window.Combat?.animalAttacks?.isBusy?.(entity) || window.Combat?.telegraph?.isBusy?.(entity));
  }

  function chooseDodgeDirection(entity, threat) {
    const attacker = threat.attacker; // Player origin used to derive two perpendicular escape directions.
    const dx = entity.x - attacker.x; // Attack-to-enemy axis normalized below.
    const dy = entity.y - attacker.y; // Attack-to-enemy axis normalized below.
    const length = Math.max(0.001, Math.hypot(dx, dy));
    const efficacy = Math.max(0, Number(armorStats(entity)?.dodgeEfficacy) || 1); // Same weight-derived duration/travel effectiveness as the player.
    const heavyDistanceMul = window.ResourceSystem?.timedDebuffModifier?.(entity, 'dodgeLungeDistance') ?? 1; // Heavy reduces actual evasive travel while leaving the decision/iframe window readable.
    const travelPx = tuning.speedPxS * tuning.durationS * efficacy * heavyDistanceMul; // Endpoint probe distance for choosing a side with usable terrain.
    const preferredSign = ((String(entity.id || '').length + (Number(threat.id) || 0)) & 1) ? 1 : -1; // Deterministic left/right variety without an extra random roll.
    const candidates = [preferredSign, -preferredSign].map(sign => ({ x: -dy / length * sign, y: dx / length * sign, sign }));
    candidates.push({ x: dx / length, y: dy / length, sign: 0 }); // Backward escape is the fallback when both lateral lanes are obstructed.
    let best = null; // Furthest collision-safe candidate wins, favoring a full lateral dodge when available.
    for (const rawCandidate of candidates) {
      const intent = window.ResourceSystem?.movementIntent?.(entity, rawCandidate.x, rawCandidate.y) || rawCandidate; // AI dodge intent is world-space and has not yet inherited Demented yaw.
      const candidate = { ...rawCandidate, x: intent.x, y: intent.y }; // The exact tested bearing is committed once, just like a player dodge.
      const motion = window.ResourceSystem?.composeMovement?.(entity, candidate.x * travelPx, candidate.y * travelPx, { mode: 'dodge', scalarApplied: true, rotationApplied: true, reference: travelPx }); // Pure preview: no Footing or coordinate writes.
      const swept = deps.sweptMove(
        entity.x, entity.y,
        entity.x + (motion?.x ?? candidate.x * travelPx),
        entity.y + (motion?.y ?? candidate.y * travelPx),
        (x, y) => deps.canOccupyAt(x, y, deps.TILE * 0.32),
      );
      const clearDistance = Math.hypot(swept.x - entity.x, swept.y - entity.y); // Measures real terrain clearance for this direction.
      if (!best || clearDistance > best.clearDistance) best = { ...candidate, clearDistance };
    }
    return best && best.clearDistance >= Math.min(deps.TILE * 0.18, travelPx * 0.35) ? best : null;
  }

  function blockedDodge(entity) {
    return !entity || entity.health <= 0 || entity._wagonAboard || entity._wagonBoarding || entity._battleTrapHeld || entity.prone || (entity.knockbackT > 0 && !window.Combat?.isStaggered?.(entity)) || entity._downed || entity.tzatzulCapturedBy || entity._knockbackLedgeAir || entity._knockbackLedgeFall || entity.onBranch || entity._cliffClimb || entity._attachment || window.ResourceSystem?.hasTimedDebuff?.(entity, "knockdown");
  }

  function beginDodge(entity, threat, directed=null) {
    entity._enemyDodgePending = null; // A rejected pending reaction cannot retry every frame.
    if (blockedDodge(entity)) return false;
    const dodgeCost = window.Combat?.dodgeStaminaCost?.(entity, tuning.staminaCost) ?? tuning.staminaCost; // Recheck at commitment, including delayed and fire-triggered dodges.
    if (dodgeCost > tuning.staminaCost && (Number(entity.stamina) || 0) < dodgeCost) return false;
    const direction = directed || chooseDodgeDirection(entity, threat); // Chosen immediately before movement so current obstructions are authoritative.
    if (!direction) {
      lastEvent = { at: Date.now(), enemy: entity.id, threat: threat.source, result: 'blocked' };
      return false;
    }
    const efficacy = Math.max(0, Number(armorStats(entity)?.dodgeEfficacy) || 1); // Outfit weight shortens travel and invulnerability together.
    const durationS = tuning.durationS * efficacy; // Remaining movement time consumed by updateActiveDodge.
    const dodgePayment = window.ResourceSystem?.spendStamina?.(entity, dodgeCost, 'enemy dodge');
    const escapedStagger = window.Combat?.escapeStaggerWithDodge?.(entity) === true; // Same accepted escape transaction as player rolls.
    window.KnockbackCollisionImpact?.coolBurningOnDodge?.(entity);
    entity.dodging = true;
    entity.dodgeT = durationS;
    entity._dodgeRotationBaseline = window.ResourceSystem?.movementRotationRad?.(entity) ?? 0; // Preview already applied yaw.
    entity.dodgeDirX = direction.x;
    entity.dodgeDirY = direction.y;
    entity.invulnUntil = performance.now() + tuning.iframeMs * efficacy;
    entity._enemyDodgeCooldownT = tuning.cooldownS;
    const animal = !entity.isBandit && !entity.isTribeHunter; // Animal side-plane rolls pitch headward instead of using humanoid bank.
    const heading = Math.atan2(direction.y, direction.x); // Actual committed movement bearing.
    const rotation = entity.avatarRef?.group?.rotation; // Preserve the renderer's original Euler order after the animal's local pitch roll.
    const rotationOrder = animal ? rotation?.order : null;
    if (animal) {
      entity.facing = heading;
      if (rotationOrder) rotation.order = 'YXZ';
    }
    entity._enemyDodge = { threatId: threat.id, durationS, remainingS: durationS, spinSign: direction.sign || 1, source: threat.source, animal, heading, rotationOrder };
    window.FeyIllusions?.onDodgeStarted?.(entity); // Apply the complete panic distance multiplier before the first real NPC dodge sweep.
    entity._conditionLease = window.ConditionVisuals?.beginAction?.(entity, 'dodge', { payment: dodgePayment, animal, durationMs: entity.dodgeT * 1000 });
    entity._enemyDodgePending = null;
    window.CombatVocalizations?.playDodge?.(entity);
    dodgeCount += 1;
    lastEvent = {
      at: Date.now(), enemy: entity.id, rank: entity.banditRank, threat: threat.source, result: 'dodged', escapedStagger, dodgeCost,
      weightUnits: armorStats(entity).weightUnits, efficacy, durationS, iframeMs: tuning.iframeMs * efficacy,
    };
    return true;
  }

  function finishDodge(entity) {
    window.FeyIllusions?.endDodge?.(entity); // Native completion and cancellation both release the contact ledger.
    window.ConditionVisuals?.endLease?.(entity._conditionLease); entity._conditionLease = null;
    entity.dodging = false;
    entity.dodgeT = 0;
    entity.vx = 0;
    entity.vy = 0;
    const state = entity._enemyDodge; // Reset only the axis and Euler order owned by this roll.
    const rotation = entity.avatarRef?.group?.rotation;
    entity._enemyDodge = null;
    if (rotation) {
      rotation[state?.animal ? 'x' : 'z'] = 0;
      if (state?.rotationOrder) rotation.order = state.rotationOrder;
    }
  }

  // Drops an in-flight or pending dodge when another movement owner takes over.
  function cancel(entity) {
    if (!entity) return;
    entity._enemyDodgePending = null;
    if (entity._enemyDodge) finishDodge(entity);
  }

  function updateActiveDodge(entity, dt, targetPlayer) {
    const state = entity._enemyDodge;
    if (!state) return null;
    if (blockedDodge(entity) || window.Combat?.isStaggered?.(entity)) { finishDodge(entity); return null; }
    const travelDt = Math.min(Math.max(0, dt), state.remainingS); // Never travel or incur wind costs after the committed dodge duration expires.
    state.remainingS = Math.max(0, state.remainingS - travelDt);
    entity.dodgeT = state.remainingS;
    const heavyDistanceMul = window.ResourceSystem?.timedDebuffModifier?.(entity, 'dodgeLungeDistance') ?? 1; // Same Heavy distance percentage used when this dodge direction was chosen.
    const dodgeSpeedPxS = tuning.speedPxS * heavyDistanceMul; // Reduced speed over the unchanged dodge duration produces the intended shorter total dodge.
    const motion = window.ResourceSystem?.composeMovement?.(entity, entity.dodgeDirX * dodgeSpeedPxS * travelDt, entity.dodgeDirY * dodgeSpeedPxS * travelDt, { mode: 'dodge', scalarApplied: true, rotationApplied: true, rotationBaseline: entity._dodgeRotationBaseline, rotationIntervalS: travelDt, reference: dodgeSpeedPxS * travelDt, dt: travelDt });
    const dx = motion?.x ?? entity.dodgeDirX * dodgeSpeedPxS * travelDt, dy = motion?.y ?? entity.dodgeDirY * dodgeSpeedPxS * travelDt;
    const desiredX = entity.x + dx, desiredY = entity.y + dy;
    const swept = deps.sweptMove(entity.x, entity.y, desiredX, desiredY, (x, y) => deps.canOccupyAt(x, y, deps.TILE * 0.32));
    const actualX = swept.x - entity.x, actualY = swept.y - entity.y; // Collision-accepted movement is the actual velocity, not the blocked requested vector.
    const stepPx = Math.hypot(actualX, actualY); // Actual traveled distance drives the existing creature footstep cadence.
    if(entity.ruinSkeletonTheme==='kanthic')window.MinionCombat?.trailMovement?.(entity,entity.x,entity.y,swept.x,swept.y,'dodge',deps.TILE);
    entity.x = swept.x;
    entity.y = swept.y;
    if (window.FeyIllusions?.isPanickedRolling?.(entity)) window.FeyIllusions.onDodgeStep(entity,swept.x-actualX,swept.y-actualY,swept.x,swept.y);
    entity.vx = travelDt > 0 ? actualX / travelDt : 0;
    entity.vy = travelDt > 0 ? actualY / travelDt : 0;
    if (motion?.wind) window.ResourceSystem?.commitMovement?.(entity, motion, Math.min(1, stepPx / Math.max(.00001, Math.hypot(dx, dy))), window.Combat?.deps?.movementFootingDepleted);
    if (entity.prone) { finishDodge(entity); return { handled: true, moving: false, aimAngle: entity.facing || 0 }; }
    deps.tickCreatureFootsteps?.(entity, stepPx);
    const progress = state.durationS > 0 ? 1 - state.remainingS / state.durationS : 1; // Full-body roll progress for the readable dodge animation.
    if (entity.avatarRef?.group?.rotation) entity.avatarRef.group.rotation[state.animal ? 'x' : 'z'] = progress * Math.PI * 2 * (state.animal ? 1 : state.spinSign);
    if ((swept.blockedX || swept.blockedY) && window.FeyIllusions?.isPanickedRolling?.(entity)) {
      const collision = window.Combat?.deps?.describeFeyDodgeCollision?.(entity, swept, deps.TILE * 0.32, entity.dodgeDirX, entity.dodgeDirY) || {};
      window.FeyIllusions?.onDodgeBlocked?.(entity, {
        ...collision, remainingPx: Math.max(0, state.remainingS) * dodgeSpeedPxS,
      }); // Only actual blocked swept movement triggers the same material-specific KnockbackCollisionImpact as player rolls.
    }
    if (state.remainingS <= 0 || (travelDt > 0 && stepPx < 0.01)) finishDodge(entity);
    return { handled: true, moving: !!entity._enemyDodge, aimAngle: state.animal ? state.heading : targetPlayer ? Math.atan2(targetPlayer.y - entity.y, targetPlayer.x - entity.x) : entity.facing || 0 };
  }

  function isAlight(entity) {
    const read = id => Number(window.ResourceSystem?.getAffliction?.(entity, id)) || 0;
    return !!entity && entity.health > 0 && read('burningHealth') + read('kindlingHealth') >= tuning.fireRollThreshold;
  }

  // Bearing for a roll that sheds fire: off burning ground first, then the longest clear run.
  function chooseFireRollDirection(entity) {
    const travelPx = tuning.speedPxS * tuning.durationS * Math.max(0, Number(armorStats(entity)?.dodgeEfficacy) || 1)
      * (window.ResourceSystem?.timedDebuffModifier?.(entity, 'dodgeLungeDistance') ?? 1);
    let best = null;
    for (let i = 0; i < 8; i++) {
      const bearing = (Number(entity.facing) || 0) + Math.PI / 2 + i * Math.PI / 4; // Sideways first.
      const raw = { x: Math.cos(bearing), y: Math.sin(bearing) };
      const intent = window.ResourceSystem?.movementIntent?.(entity, raw.x, raw.y) || raw;
      const motion = window.ResourceSystem?.composeMovement?.(entity, intent.x * travelPx, intent.y * travelPx, { mode: 'dodge', scalarApplied: true, rotationApplied: true, reference: travelPx });
      const swept = deps.sweptMove(entity.x, entity.y, entity.x + (motion?.x ?? intent.x * travelPx), entity.y + (motion?.y ?? intent.y * travelPx), (x, y) => deps.canOccupyAt(x, y, deps.TILE * 0.32));
      const clearDistance = Math.hypot(swept.x - entity.x, swept.y - entity.y);
      if (clearDistance < Math.min(deps.TILE * 0.18, travelPx * 0.35)) continue;
      const onFire = !!window.PersistentGroundFire?.intersects?.(entity.areaId, swept.x / deps.TILE, swept.y / deps.TILE);
      if (!best || (best.onFire && !onFire) || (best.onFire === onFire && clearDistance > best.clearDistance + 0.01)) best = { x: intent.x, y: intent.y, sign: 1, clearDistance, onFire };
    }
    return best;
  }

  // A burning combatant rolls on its own, after the same reaction time it needs to read an attack.
  function maybeFireRoll(entity, dt) {
    if (!isAlight(entity)) { entity._fireRollWaitS = 0; return null; }
    entity._fireRollWaitS = (Number(entity._fireRollWaitS) || 0) + Math.max(0, dt);
    if (entity._fireRollWaitS < reactionS(entity) || entity._enemyDodgeCooldownT > 0 || busyWithOwnAction(entity)) return null;
    if (Number.isFinite(entity.stamina) && entity.stamina < tuning.staminaCost) return null; // A winded combatant keeps burning.
    const direction = chooseFireRollDirection(entity);
    if (!direction || !beginDodge(entity, { id: -(++stagedThreatSerial), source: 'on-fire' }, direction)) return null;
    entity._fireRollWaitS = 0;
    return { handled: true, moving: !!entity._enemyDodge, aimAngle: entity.facing || 0 };
  }

  const staggerDecisions = new WeakMap(); // One rank-based decision per standing hit reaction, not one roll per frame.
  function maybeEscapeStagger(entity, targetPlayer) {
    if (!window.Combat?.isStaggered?.(entity) || entity._enemyDodgeCooldownT > 0) return null;
    const dodgeCost = window.Combat?.dodgeStaminaCost?.(entity, tuning.staminaCost) ?? tuning.staminaCost; // Do not roll for escape if it cannot be afforded.
    if ((Number(entity.stamina) || 0) < dodgeCost) return null;
    const stagger = entity.staggered;
    if (!stagger || staggerDecisions.get(entity) === stagger) return null;
    const attacker = window.ResourceSystem?.getLastDirectImpactActor?.(entity) || targetPlayer;
    if (!attacker || attacker === entity || attacker.health <= 0 || (attacker.areaId && entity.areaId && attacker.areaId !== entity.areaId)) return null;
    staggerDecisions.set(entity, stagger);
    // A hit is already felt, so no pre-impact warning or facing penalty; the
    // same rank chance and normal cooldown still prevent constant escapes.
    if ((deps.rnd?.() ?? Math.random()) >= dodgeChance(entity, null)) return null;
    if (!beginDodge(entity, { id: -(++stagedThreatSerial), attacker, source: 'stagger-escape' })) return null;
    return { handled: true, moving: true, aimAngle: entity.facing || 0 };
  }

  function maybeReact(entity, dt, targetPlayer, allowThreat = true) {
    if (!deps || !entity) return null;
    const hasDodge = !!(entity._enemyDodge || entity._enemyDodgePending); // Idle distant wildlife needs no threat or status queries.
    if (!hasDodge && !allowThreat && !(entity._enemyDodgeCooldownT > 0) && !isAlight(entity)) return null;
    if (blockedDodge(entity)) { if (hasDodge) cancel(entity); return null; }
    if (entity._enemyDodgeCooldownT > 0) entity._enemyDodgeCooldownT = Math.max(0, entity._enemyDodgeCooldownT - dt);
    const active = updateActiveDodge(entity, dt, targetPlayer);
    if (active) return active;
    if (allowThreat) {
      const escape = maybeEscapeStagger(entity, targetPlayer);
      if (escape) return escape;
    }

    const pending = entity._enemyDodgePending; // A short committed delay makes the response readable instead of instantaneous.
    if (pending) {
      const attacker = pending.threat.attacker; // A delayed reaction cannot outlive the attacker or its actual windup.
      const live = pending.threat.source === 'npc-duel' ? pending.threat : window.Combat?.currentPlayerMeleeThreat?.();
      if (!allowThreat || !attacker || attacker.health <= 0 || (attacker.areaId && entity.areaId && attacker.areaId !== entity.areaId) || !live || live.id !== pending.threat.id) {
        entity._enemyDodgePending = null;
        return null;
      }
      if (pending.threat.source === 'npc-duel') {
        pending.remainingS = Math.max(0, pending.remainingS - dt);
        if (pending.remainingS <= 0 && !beginDodge(entity, live)) return null;
        return { handled: true, moving: !!entity._enemyDodge, aimAngle: entity.facing || 0 };
      }
      // The defender keeps acting while it watches, and rolls late enough for the roll to cover the impact.
      if (busyWithOwnAction(entity)) { entity._enemyDodgePending = null; return null; }
      if ((Number(live.shownS) || 0) < reactionS(entity) || timeToImpactS(entity, live) > tuning.commitLeadS) return null;
      if (!beginDodge(entity, live)) return null;
      return { handled: true, moving: !!entity._enemyDodge, aimAngle: entity.facing || 0 };
    }

    const fireRoll = maybeFireRoll(entity, dt); // Independent of any attacker, so idle and patrolling combatants react too.
    if (fireRoll) return fireRoll;

    if (!allowThreat || entity._enemyDodgeCooldownT > 0 || entity._banditAction || entity._banditPreparedCharge || entity._banditLunging || entity._rangedAction || entity.retreatT > 0 || window.Combat?.animalAttacks?.isBusy?.(entity) || window.Combat?.telegraph?.isBusy?.(entity)) return null;
    const threat = window.Combat?.currentPlayerMeleeThreat?.(); // Shared player windup metadata; absent outside a real authored melee attack.
    if (!threat || !threat.attacker || (threat.attacker.areaId && entity.areaId && threat.attacker.areaId !== entity.areaId) || threat.id === entity._enemyDodgeLastThreatId) return null;
    const status = threatStatus(entity, threat); // Range+cone gate prevents off-axis or distant enemies reacting psychically.
    if (!status.exposed) return null;
    entity._enemyDodgeLastThreatId = threat.id;
    const chance = Math.min(tuning.maxChance, dodgeChance(entity, threat.attacker) * warningChanceMultiplier(entity, threat)); // Rank, facing and how much warning the windup and lunge give; armor still controls efficacy.
    if ((deps.rnd?.() ?? Math.random()) >= chance) {
      lastEvent = { at: Date.now(), enemy: entity.id, rank: entity.banditRank, threat: threat.source, result: 'declined', chance };
      return null;
    }
    entity._enemyDodgePending = { threat };
    if ((Number(threat.shownS) || 0) < reactionS(entity) || timeToImpactS(entity, threat) > tuning.commitLeadS) return null;
    if (!beginDodge(entity, threat)) return null;
    return { handled: true, moving: !!entity._enemyDodge, aimAngle: entity.facing || 0 };
  }

  // NPC-vs-NPC staged duels (js/combat/npc-duel-staging.js) have no player
  // threat to react to; this queues the same readable roll against another
  // actor's swing, through the same pending -> beginDodge path.
  let stagedThreatSerial = 0;
  function facingChanceMultiplier(entity, attacker) {
    // A frontal threat is fully visible; perpendicular attacks get 25% of
    // the rank's chance, and a directly rearward attack cannot be anticipated.
    const facing = entity?.facing; // Actual defender body yaw, not attacker aim or the attack cone.
    const dx = Number(attacker?.x) - Number(entity?.x), dy = Number(attacker?.y) - Number(entity?.y);
    if (!Number.isFinite(facing) || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return 1;
    const alignment = clamp01((1 + Math.cos(signedAngleDelta(Math.atan2(dy, dx), facing))) * 0.5);
    return alignment * alignment;
  }
  function dodgeChance(entity, attacker) {
    const veteran = window.VeteranWildlife?.valid?.(entity?.veteran); // Rank-specific wandering-boss defense, halved like every other baseline.
    const baseChance = veteran
      ? Math.max(clamp01(tuning.chanceByRank.grunt), Math.min(.425, .275 + (veteran.rank - 1) * .05))
      : clamp01(tuning.chanceByRank[entity?.banditRank] ?? tuning.chanceByRank.grunt);
    return baseChance * facingChanceMultiplier(entity, attacker);
  }
  function tryTrapDodge(entity, x, y, radiusPx) {
    if(!deps||blockedDodge(entity)||entity._battleTrapHeld||entity.dodging||entity._enemyDodge||entity._enemyDodgePending||entity._enemyDodgeCooldownT>0||entity.knockbackT>0||entity.proneThrowT>0||entity.lunging||entity._banditLunging||entity._banditAction||entity._banditPreparedCharge||entity._rangedAction||entity._animalSleeping||window.Combat?.isStaggered?.(entity)||window.Combat?.animalAttacks?.isBusy?.(entity)||window.Combat?.telegraph?.isBusy?.(entity))return false;
    if(Number.isFinite(entity.stamina)&&entity.stamina<tuning.staminaCost)return false;
    const dx=x-entity.x,dy=y-entity.y,distance=Math.hypot(dx,dy); // Roll toward and completely beyond the trap.
    if(!(distance>0)||!(radiusPx>0))return false;
    const direction=window.ResourceSystem?.movementIntent?.(entity,dx/distance,dy/distance)||{x:dx/distance,y:dy/distance};
    const efficacy=Math.max(0,Number(armorStats(entity)?.dodgeEfficacy)||1);
    const travel=tuning.speedPxS*tuning.durationS*efficacy*(window.ResourceSystem?.timedDebuffModifier?.(entity,'dodgeLungeDistance')??1);
    const motion=window.ResourceSystem?.composeMovement?.(entity,direction.x*travel,direction.y*travel,{mode:'dodge',scalarApplied:true,rotationApplied:true,reference:travel});
    const swept=deps.sweptMove(entity.x,entity.y,entity.x+(motion?.x??direction.x*travel),entity.y+(motion?.y??direction.y*travel),(px,py)=>deps.canOccupyAt(px,py,deps.TILE*.32));
    // A legal roll must actually cross the opposite edge, not merely end inside the jaws.
    if((swept.x-x)*dx/distance+(swept.y-y)*dy/distance<radiusPx+deps.TILE*.04)return false;
    return beginDodge(entity,{id:-(++stagedThreatSerial),source:'beast-trap'},direction);
  }
  function stageDodge(entity, attacker, timeToImpactS) {
    if (!attacker || !deps || blockedDodge(entity)) return false; // Staged NPC duels cannot queue a fresh airborne escape roll.
    if (entity.state !== 'chase') return false; // A pending reaction only advances inside the chase AI; outside it, it would fire late.
    if (entity._enemyDodge || entity._enemyDodgePending || (Number(entity._enemyDodgeCooldownT) || 0) > 0) return false;
    if (entity._banditAction || entity._banditPreparedCharge || entity._banditLunging || entity._rangedAction || entity.retreatT > 0 || window.Combat?.animalAttacks?.isBusy?.(entity) || window.Combat?.telegraph?.isBusy?.(entity)) return false;
    // Negative ids never collide with player threat ids and still vary the dodge side.
    const threat = { id: -(++stagedThreatSerial), attacker, source: 'npc-duel', timeToImpactS: Math.max(0, Number(timeToImpactS) || 0) };
    const delayS = Math.min(tuning.reactionDelayS, threat.timeToImpactS * 0.45);
    entity._enemyDodgePending = { threat, remainingS: delayS };
    return true;
  }

  window.BanditCombat.init = function enemyDodgeBanditInit(injectedDeps, ...rest) {
    deps = injectedDeps;
    return originalInit(injectedDeps, ...rest);
  };

  window.BanditCombat.makeEntity = async function enemyDodgeBanditEntity(...args) {
    const entity = await originalMakeEntity(...args); // Fully built roster data is required before shared outfit weight can be calculated.
    if (entity) profileOutfit(entity);
    return entity;
  };

  window.BanditCombat.updateCombatAI = function enemyDodgeBanditCombatAI(entity, dt, targetPlayer, ...rest) {
    if (entity?.tzatzulCapturedBy) return { aimAngle: entity.facing || 0, moving: false }; // Skip reaction rolls and active dodge movement while carried.
    if (!entity?.outfitArmorStats) profileOutfit(entity);
    const dodgeResult = maybeReact(entity, dt, targetPlayer);
    if (dodgeResult?.handled) return dodgeResult;
    const moveMultiplier = combatMoveMultiplier(entity); // Shared weight penalty applied to every melee and ranged movement path inside the wrapped AI.
    const originalMoveSpeed = entity.def.moveSpeed; // Restored after this frame so authored base stats never drift through repeated multiplication.
    const originalChaseSpeed = entity.def.chaseSpeed; // Restored after this frame so return/patrol code outside combat keeps its original speed.
    const previousPursuitArmorMul = entity._enemyPursuitArmorMul; // Existing combat-speed penalty forwarded to the shared pursuit floor for this AI call only.
    entity.def.moveSpeed = originalMoveSpeed * moveMultiplier;
    entity.def.chaseSpeed = originalChaseSpeed * moveMultiplier;
    entity._enemyPursuitArmorMul = moveMultiplier; // Prevents the new enemy chase-speed floor from undoing armor encumbrance.
    try {
      return originalUpdateCombatAI(entity, dt, targetPlayer, ...rest);
    } finally {
      entity.def.moveSpeed = originalMoveSpeed;
      entity.def.chaseSpeed = originalChaseSpeed;
      if (previousPursuitArmorMul === undefined) delete entity._enemyPursuitArmorMul;
      else entity._enemyPursuitArmorMul = previousPursuitArmorMul;
    }
  };

  function debugSnapshot() {
    const enemies = deps?.hostileObjects ? [...deps.hostileObjects].filter(entity => entity?.isBandit || entity?._enemyDodge || entity?._enemyDodgeLastThreatId).map(entity => ({
      id: entity.id,
      rank: entity.banditRank,
      weightUnits: armorStats(entity).weightUnits,
      armor: { ...armorStats(entity) },
      dodging: !!entity.dodging,
      dodgeRemainingS: Number(entity.dodgeT) || 0,
      cooldownS: Number(entity._enemyDodgeCooldownT) || 0,
    })) : [];
    return { version: VERSION, ready: !!deps, tuning: { ...tuning, chanceByRank: { ...tuning.chanceByRank }, reactionSByRank: { ...tuning.reactionSByRank } }, dodgeCount, lastEvent, enemies };
  }

  window.EnemyDodge = Object.freeze({ version: VERSION, applyConfig, profileOutfit, armorStats, combatMoveMultiplier, threatStatus, cancel, debugSnapshot, dodgeChance, timeToImpactS, warningChanceMultiplier, facingChanceMultiplier, stageDodge, tryTrapDodge, isAlight, update: maybeReact });
  window.__enemyDodgeDebug = debugSnapshot;
})();
