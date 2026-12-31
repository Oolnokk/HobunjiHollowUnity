// Fey illusions alter perceived sensations, not the underlying anatomy.
// Their consequences come from the target's movement and exertion responses.
(() => {
  'use strict';
  if (window.FeyIllusions) return;

  const EFFECTS = Object.freeze({
    feyDementedStamina: Object.freeze({
      label: 'Demented Stamina', affliction: 'dementedStamina', buildup: 9,
      text: 'Every exertion pulls your sense of direction farther off course.',
    }),
    feyPanickedStamina: Object.freeze({
      label: 'Panicked Stamina', affliction: 'panickedStamina', buildup: 9,
      text: 'Terror waits in your legs for the next desperate dodge.',
    }),
    feyTurnabout: Object.freeze({
      label: 'False Bearing', debuff: 'falseBearing', stacks: 4, durationS: 8,
      text: 'A growing false sense of direction twists steering; severe distortion briefly reverses it.',
    }),
    ...Object.fromEntries([['feyHypedPulse', 'Hyped Stamina', 'hypedStamina'], ['feyEchoedPulse', 'Echoed Stamina', 'echoedStamina']].map(([id, label, grant]) => [id, Object.freeze({
      label, grant, buildup: 12,
      text: 'An impossible rush lets the next attack strike twice.',
    })])),
    feyPanicPulse: Object.freeze({
      label: 'Panicked Stamina', affliction: 'panickedStamina', buildup: 12,
      text: 'A sudden surge of terror loads the victim’s legs for a wild dodge.',
    }),
  });

  const ICONS = Object.freeze({
    dementedStamina: '🌀', panickedStamina: '⚡', hypedStamina: '✦', echoedStamina: '✧',
  }); // Used by the existing shared EffectBuffBar provider.
  const DEG_TO_RAD = Math.PI / 180; // Converts the stronger disorientation and camera yaw.
  const DEMENTED_DEG_PER_POINT = 8; // Stamina expenditure produces a conspicuous spin rather than a slight camera nudge.
  const PANIC_REACH_PER_POINT = .35; // Panic launches the actor a substantial distance per reserved point.
  const MAX_PANIC_REACH = 12; // Bound extreme swept travel without suppressing dramatic rolls.
  const panicReach = points => Math.min(MAX_PANIC_REACH, 1 + PANIC_REACH_PER_POINT * points);
  const DEFAULT_ACTION_S = 0.22; // Easing fallback for stamina spends with no authored action duration.
  const heldChargeSigns = new WeakMap(); // A continuously paid charge turns consistently instead of cancelling itself with random per-frame signs.
  const activeTurns = new WeakMap(); // Analytic angular envelopes, evaluated by the shared movement compositor.
  const falseBearing = new WeakMap(); // Affected actors only: stable direction and non-refreshable reversal envelope.
  const clock = () => rs()?.movementClockSeconds?.() ?? 0; // One paused/hit-stop-aware world clock.
  const panicRolls = new WeakMap(); // Actor -> one in-flight roll, including its collision/ally hit deduplication.
  let registered = false; // Prevents multiple providers in tool previews.
  let lastEffect = null; // Most recent actual illusion or triggered response for mobile diagnostics.

  const rng = () => window.GameRandom?.random?.() ?? Math.random();
  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const rs = () => window.ResourceSystem;
  const player = () => window.Combat?.deps?.player;

  function ensureBuffProvider() {
    if (registered) return true;
    const register = window.EffectBuffBar?.registerProvider;
    if (typeof register !== 'function') return false;
    registered = register('fey-illusions', playerSymptoms) === true;
    return registered;
  }

  function potency(weaponKey) {
    // Fey ignores positive Immundanity; an explicit 0% suppression still cancels it.
    const power = Number(window.EnchantmentSystem?.getEnchantmentPowerMultiplier?.(weaponKey));
    return Number.isFinite(power) && power <= 0 ? 0 : 1;
  }

  function updateFalseBearing(target, stacks) {
    const now = clock(); // Shared movement clock drives the reversal, not hit frequency.
    let state = falseBearing.get(target);
    if (!state) {
      state = { sign: rng() < .5 ? -1 : 1, until: 0, nextAllowed: 0 };
      falseBearing.set(target, state);
    }
    if (stacks >= 32 && now >= state.nextAllowed) {
      state.until = now + .6; // Full reversal for .4 s, then ease back to the stacked distortion.
      state.nextAllowed = now + 3; // Further hits cannot extend the reversal.
    }
  }

  function turnProgress(state, now) {
    return Math.max(0, Math.min(1, (now - state.start) / Math.max(.001, state.end - state.start)));
  }

  function dementedYaw(state, now) {
    if (!state) return 0;
    const yaw = state.base + state.delta * turnProgress(state, now);
    const fadeS = state.clearAt == null ? 0 : Math.max(0, now - Math.max(state.clearAt, state.end));
    const result = fadeS ? yaw * Math.exp(-5 * fadeS) : yaw;
    return Math.abs(result) <= .00001 ? 0 : result;
  }

  function rebaseTurn(entity, extra, duration, now = clock()) {
    const previous = activeTurns.get(entity);
    const pending = previous ? previous.delta * (1 - turnProgress(previous, now)) : 0; // Keep unearned angular travel on a subsequent payment.
    const base = dementedYaw(previous, now);
    const remaining = previous ? Math.max(0, previous.end - now) : 0;
    activeTurns.set(entity, { base, delta: pending + extra, start: now,
      end: now + Math.max(.001, duration, remaining),
      clearAt: rs()?.getAffliction?.(entity, 'dementedStamina') > 0 ? null : now });
  }

  function onDementedChanged(entity, before, after) {
    const state = activeTurns.get(entity);
    if (!state || (before > 0) === (after > 0)) return;
    const now = clock();
    if (after > 0) rebaseTurn(entity, 0, Math.max(.001, state.end - now), now);
    else state.clearAt = now; // Capture the clear event, not a per-frame countdown.
  }

  function apply(id, target, options = {}) {
    const effect = EFFECTS[id];
    const resource = rs();
    const power = Math.max(0, finite(options.effectMultiplier, 1)); // Hyped echoes scale sensory buildup and stack grants.
    if (!effect || !target || !resource || !potency(options.weaponKey) || !power) return false;
    const recipient = effect.grant ? (options.attacker || target) : target; // A self-grant survives a qualifying killing blow, but not a dead wielder.
    if (!(finite(recipient.health) > 0) || (!effect.grant && !(finite(target.health) > 0)) || (effect.grant && !(finite(target.health) > 0) && !(finite(options.actualDamage) > 0))) return false;
    ensureBuffProvider();
    let applied = false;
    if (effect.debuff) {
      if (effect.debuff === 'falseBearing' && !resource.hasTimedDebuff?.(recipient, effect.debuff)) falseBearing.delete(recipient); // Fresh application chooses a fresh direction.
      const stacks = options.roundingLedger && resource.quantizeCombatGrant ? resource.quantizeCombatGrant(options.roundingLedger, recipient, 'fey:'+effect.debuff, effect.stacks * power, 1) : Math.max(1, Math.round(effect.stacks * power));
      if (!(stacks > 0)) return false;
      const status = resource.applyTimedDebuff?.(recipient, effect.debuff, effect.durationS, {
        stacks, source: 'Fey: ' + id,
      }); // Shared status owns stack count, expiry and HUD.
      applied = !!status;
      if (applied && effect.debuff === 'falseBearing') updateFalseBearing(recipient, status.stacks);
    } else {
      const idToApply = effect.grant || effect.affliction;
      const amount = effect.grant
        ? resource.addEnhancedResource?.(recipient, idToApply, effect.buildup * power, { reason: 'Fey: ' + id, roundingLedger: options.roundingLedger })
        : resource.addAffliction?.(recipient, idToApply, effect.buildup * power, options.roundingLedger ? { roundingLedger: options.roundingLedger } : undefined);
      if (!effect.grant) resource.showAttackEffect?.(recipient, idToApply, amount, options);
      applied = finite(amount) > 0;
    }
    if (!applied) return false;
    lastEffect = { id, label: effect.label, weaponKey: options.weaponKey || null, description: effect.text };
    window.EnchantmentSystem?.logEvent?.('Fey sensory effect: ' + effect.label);
    window.EffectBuffBar?.refresh?.();
    return true;
  }

  function onStaminaSpent(entity, payment, transaction = {}) {
    if (!entity) return;
    const used = Math.max(0, finite(payment.spent) + finite(payment.excess) + finite(payment.enhancedPaid)); // Actual action cost, including enhanced and black Stamina.
    if (used > 0 && finite(payment.dementedBefore, finite(rs()?.getAffliction?.(entity, 'dementedStamina'))) > 0) {
      const continuous = transaction.actionKind === 'offensiveHeldCharge' || transaction.splitAttack === true; // Several payments, one action.
      if (transaction.splitStart) heldChargeSigns.delete(entity);
      let sign = continuous ? heldChargeSigns.get(entity) : null; // Preserve one direction across the same action.
      if (!sign) {
        sign = rng() < 0.5 ? -1 : 1;
        if (continuous) heldChargeSigns.set(entity, sign);
      }
      const drift = used * DEMENTED_DEG_PER_POINT * DEG_TO_RAD * sign;
      rebaseTurn(entity, drift, finite(transaction.durationS, DEFAULT_ACTION_S)); // One event adds signed angular travel.
    }
    window.FeyHypedAttacks?.onStaminaSpent?.(entity, payment, transaction); // Dedicated staged-attack owner consumes Hyped only for actually completed weapon actions.
    if (transaction.dodge) panicRolls.delete(entity); // Each accepted dodge owns its own reserve and contact ledger; abandoned rolls cannot leak.
    if (finite(payment.panicSpent) > 0 && transaction.dodge) {
      const panicSpent = finite(payment.panicSpent);
      panicRolls.set(entity, {
        spent: panicSpent, multiplier: panicReach(panicSpent), boosted: false,
        traveled: 0, collided: false, hitAllies: new WeakSet(), contactWindow: null, // Allocated only for an actual panic payment.
      }); // The next ordinary roll spends every Panicked point once, including its bonus cost.
      lastEffect = { id: 'panickedDodge', label: 'Panicked dodge', spent: panicSpent, reachMultiplier: panicReach(panicSpent) };
    }
  }

  function pointSegmentDistance(x, y, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
  }

  function onDodgeBlocked(entity, collision = {}) {
    const roll = entity && panicRolls.get(entity); // Handles the actual rejected swept move, rather than detecting a fake wall from a slowing movement.
    if (!roll || roll.collided) return false;
    roll.collided = true;
    const tilePx = Math.max(1, finite(window.Combat?.deps?.TILE, 64)); // Existing resource collision owner expects an impact deficit in tile units.
    const strengthTiles = collision.remainingPx > 0
      ? collision.remainingPx / tilePx : panicReach(roll.spent) - 1; // Missing caller metadata retains the documented legacy test fallback.
    const descriptor = collision.descriptor || { kind: 'stone', label: 'Panicked roll blocked by terrain' }; // A real sweep can identify wood, stone or fire.
    window.KnockbackCollisionImpact?.resolveStrength?.(
      entity, descriptor, strengthTiles, tilePx, collision.hooks || {}, { mode: 'fey-panicked-roll', contact: collision.contact || null }
    ); // Uses the same physical Health/Footing/affliction profiles and hooks as knocked-back movement.
    entity.dodgeT = 0; // A solid collision stops the rest of the uncontrolled roll, as ordinary blocked knockback does.
    if (entity._enemyDodge) entity._enemyDodge.remainingS = 0;
    lastEffect = { id: 'panicWallCollision', panicSpent: roll.spent, traveled: roll.traveled,
      material: descriptor.kind || 'stone', impactTiles: strengthTiles };
    return true;
  }

  function setActionDuration(entity, durationS) {
    const turn = entity && activeTurns.get(entity); // Only active hallucinated rotation needs its actual combat action timeline.
    const actualS = finite(durationS);
    if (!turn || !(actualS > 0)) return false;
    const now = clock(); // Retiming preserves the already earned portion.
    const pending = turn.delta * (1 - turnProgress(turn, now));
    if (Math.abs(pending) <= 1e-8) return false; // A later unrelated action cannot postpone the decay of a completed turn.
    turn.base = dementedYaw(turn, now);
    turn.delta = pending;
    turn.start = now;
    turn.end = now + Math.max(.001, actualS);
    return true;
  }

  function onDodgeStarted(entity) {
    const roll = entity && panicRolls.get(entity); // Pending panic is created by the real ResourceSystem stamina payment.
    if (!entity?.dodging || roll?.boosted) return false;
    if (!roll) { setActionDuration(entity, entity.dodgeT); return false; } // Ordinary dodges also use their authored angular duration.
    entity.dodgeT = Math.max(0, finite(entity.dodgeT)) * roll.multiplier; // Scale the full authored duration BEFORE any movement step, not after the first frame.
    if (entity._enemyDodge) {
      entity._enemyDodge.durationS *= roll.multiplier; // AI dodge owns its remaining swept movement clock separately.
      entity._enemyDodge.remainingS *= roll.multiplier;
    }
    roll.boosted = true; // The same charge can never multiply a reused dodge state twice.
    setActionDuration(entity, entity.dodgeT); // Panicked travel and Demented camera rotation share the final dodge's actual timeline.
    return true;
  }

  // Broadphase is rebuilt only when an accepted movement segment leaves its local
  // window, not on every ResourceSystem tick. Narrowphase reads current actor
  // coordinates; the padded window permits nearby moving allies to enter the path.
  // This contact owner can also handle an instantaneous swept hop.
  function sweptContactCandidates(entity, roll, ax, ay, bx, by, radius) {
    const deps = window.Combat?.deps;
    const tile = Math.max(1, finite(deps?.TILE, 64));
    const area = window.ActorRegistry?.areaOf?.(entity) ?? (entity === player() ? deps?.getCurrentArea?.() : entity.areaId);
    const minX = Math.min(ax,bx), maxX = Math.max(ax,bx), minY = Math.min(ay,by), maxY = Math.max(ay,by);
    let w = roll.contactWindow; // Cached nearby actor references for this one movement action.
    if (w && w.area === area && minX >= w.minX && maxX <= w.maxX && minY >= w.minY && maxY <= w.maxY) return w.actors;
    const cell = tile * 2; // Refresh at coarse movement-cell boundaries, rather than once per rendered frame.
    w = { area, minX: Math.floor(minX/cell)*cell, maxX: (Math.floor(maxX/cell)+1)*cell,
      minY: Math.floor(minY/cell)*cell, maxY: (Math.floor(maxY/cell)+1)*cell, actors: [] };
    const pad = tile * 4 + radius; // Conservative neighborhood for actors moving toward the next swept segment.
    const playerSide = entity === player() || (entity.isCompanion && !entity.banditCompanion);
    function collect(roster) {
      for (const ally of roster || []) {
        if (!ally || ally === entity || ally.health <= 0 || roll.hitAllies.has(ally)) continue;
        const allyArea = window.ActorRegistry?.areaOf?.(ally) ?? ally.areaId;
        if (area && allyArea && area !== allyArea) continue;
        const x = finite(ally.x), y = finite(ally.y);
        if (x < w.minX-pad || x > w.maxX+pad || y < w.minY-pad || y > w.maxY+pad) continue;
        const sameSide = window.Combat?.attach?.isRescueAlly?.(entity, ally)
          ?? (playerSide && ally.isCompanion !== false && !ally.banditCompanion);
        if (sameSide) w.actors.push(ally);
      }
    }
    if (!playerSide) collect(deps?.hostileObjects);
    collect(deps?.companionObjects);
    roll.contactWindow = w;
    return w.actors;
  }

  function onDodgeStep(entity, ax, ay, bx, by) {
    const roll = panicRolls.get(entity);
    if (!roll || roll.collided) return false;
    const dx = bx-ax, dy = by-ay;
    if (dx*dx+dy*dy <= .0001) return false; // No movement, no contact search.
    roll.traveled += Math.hypot(dx,dy);
    const deps = window.Combat?.deps;
    const radius = Math.max(1, finite(deps?.TILE,64))*.48;
    const candidates = sweptContactCandidates(entity,roll,ax,ay,bx,by,radius);
    const area = roll.contactWindow.area;
    const minX = Math.min(ax,bx)-radius, maxX = Math.max(ax,bx)+radius;
    const minY = Math.min(ay,by)-radius, maxY = Math.max(ay,by)+radius;
    for (const ally of candidates) {
      if (ally.health <= 0 || ally._downed || ally._denHidden || roll.hitAllies.has(ally)) continue;
      const x = finite(ally.x), y = finite(ally.y);
      if (x<minX || x>maxX || y<minY || y>maxY) continue;
      const allyArea = window.ActorRegistry?.areaOf?.(ally) ?? ally.areaId;
      if (area && allyArea && area !== allyArea) continue;
      if (pointSegmentDistance(x,y,ax,ay,bx,by)>radius) continue;
      roll.hitAllies.add(ally);
      rs()?.spendFooting?.(ally,roll.spent,'panicked roll collision');
      deps?.applyKnockback?.(ally,bx,by,roll.spent*8,{source:'fey-panicked-roll',attacker:entity});
      // The ally transfer applies Footing + shove directly instead of through
      // the collision resolver, so report it through that owner's callout
      // gate (same nearby/coalesce rules as a wall impact). If the shove then
      // slams the ally into something, that resolver callout coalesces.
      window.KnockbackCollisionImpact?.showImpactCalloutIfNearby?.(ally, Math.max(1, finite(deps?.TILE,64)), { x, y }, false,
        { contact: { kind: 'body', dirX: dx, dirY: dy, radiusPx: radius, pointPx: { x: x - (dx / (Math.hypot(dx, dy) || 1)) * radius, y: y - (dy / (Math.hypot(dx, dy) || 1)) * radius } },
          appliedTotal: roll.spent, strengthTiles: Math.max(0.1, roll.spent / 25), sfxCue: 'blunt' });
      lastEffect={id:'panicAllyCollision',ally:ally.name||ally.id||'companion',panicSpent:roll.spent};
    }
    return true;
  }

  function movementRotationRad(entity, sampleTime) {
    const state = activeTurns.get(entity);
    const bearing = falseBearing.get(entity);
    if (!state && !bearing) return 0; // No clock sampling or trigonometry for unaffected actors.
    const futureSample = Number.isFinite(sampleTime); // Integration samples never mutate angular envelope lifetimes.
    const now = futureSample ? sampleTime : clock();
    const yaw = dementedYaw(state, now);
    if (!futureSample && state && state.clearAt != null && now >= state.end && yaw === 0) activeTurns.delete(entity);
    if (!bearing) return yaw;
    const distortion = rs()?.sampleTimedDebuffModifier?.(entity, 'falseBearing', 'bearingDistortion', futureSample ? now - clock() : 0) ?? 1; // Predict expiry without mutating the store or scanning unrelated statuses.
    if (distortion <= 1) {
      if (!futureSample) falseBearing.delete(entity);
      return yaw;
    }
    const bias = (distortion - 1) * Math.PI / 3; // 40 stacks = 60 degrees.
    const reversal = Math.max(0, Math.min(1, (bearing.until - now) / .2));
    return yaw + bearing.sign * (bias + (Math.PI - bias) * reversal);
  }

  function cameraYawDeg(entity) {
    return entity === player() ? -movementRotationRad(entity) / DEG_TO_RAD : 0; // The camera's azimuth is opposite to its world-space forward bearing.
  }

  function playerSymptoms() { return actorSymptoms(player()); }

  function actorSymptoms(p) {
    const resource = rs();
    if (!p || !resource) return [];
    return Object.entries(ICONS).flatMap(([id, icon]) => {
      const amount = finite(resource.getAffliction?.(p, id));
      if (!(amount > 0)) return [];
      return [{
        key: id, label: resource.AFFLICTIONS?.[id]?.name || id, icon,
        kind: id === 'hypedStamina' || id === 'echoedStamina' ? 'boon' : 'bane', stacks: 1,
        sourceLabel: 'Fey · perceived sensation, real behavioral effect',
        description: resource.AFFLICTIONS?.[id]?.desc || '',
        timeBasis: 'conditional', remainingLabel: id === 'hypedStamina' || id === 'echoedStamina' ? 'Until spent' : 'Until perception clears',
        remainingS: 1, durationS: 1,
      }];
    });
  }

  ensureBuffProvider();
  if (!registered && typeof document !== 'undefined') document.addEventListener?.('DOMContentLoaded', ensureBuffProvider, { once: true });
  window.addEventListener?.('hobunjiPlayerReady', ensureBuffProvider);

  window.FeyIllusions = Object.freeze({
    EFFECTS, apply, potency, playerSymptoms, actorSymptoms, ensureBuffProvider,
    onStaminaSpent, onDementedChanged, onDodgeStarted, setActionDuration, onDodgeBlocked, onDodgeStep,
    dodgeTravelMultiplier: entity => panicRolls.get(entity)?.multiplier || 1, // One-shot movement budget for instant dodges.
    endDodge: entity => panicRolls.delete(entity),
    clearHeldCharge: entity => heldChargeSigns.delete(entity), // Hold owner resets this at each start/release/cancellation.
    clearRuntime(entity) { activeTurns.delete(entity); panicRolls.delete(entity); falseBearing.delete(entity); heldChargeSigns.delete(entity); window.FeyHypedAttacks?.resetActor?.(entity); },
    movementRotationRad, cameraYawDeg,
    hasRotationEnvelope: entity => !!entity && (activeTurns.has(entity) || falseBearing.has(entity)), // Fast gate for integrated travel.
    isPanickedRolling: entity => !!entity?.dodging && panicRolls.get(entity)?.boosted === true, // Allows game.js to skip obstacle classification during entirely ordinary dodges.
    hasRuntime: entity => !!entity && (Math.abs(movementRotationRad(entity)) > .00001 || (activeTurns.get(entity)?.end ?? 0) > clock() || (falseBearing.get(entity)?.until ?? 0) > clock()), // Prediction and diagnostics; no actor update.
    debugSnapshot: () => ({
      registered, lastEffect, hype: window.FeyHypedAttacks?.debugSnapshot?.() || null,
      playerTurnRadiansRemaining: (() => { const state = activeTurns.get(player()); return state ? state.delta * (1 - turnProgress(state, clock())) : 0; })(),
      cameraMovementYawDeg: cameraYawDeg(player()), // Mobile probe confirms the actual additive gameplay-camera and locomotion basis.
      activePanicRoll: panicRolls.get(player()) ? {
        spent: panicRolls.get(player()).spent, multiplier: panicRolls.get(player()).multiplier,
        traveled: panicRolls.get(player()).traveled, collided: panicRolls.get(player()).collided,
      } : null,
    }),
  });
})();
