(() => {
  'use strict';

  // Collision Footing still passes through ResourceSystem.spendFooting(), whose shared
  // bridge doubles requested loss. Keep these fallback coefficients aligned with the
  // config's pre-bridge values so a missing config never restores the old overtuned hit.
  const DEFAULTS = Object.freeze({
    fallback: Object.freeze({ footing: 6 }),
    stone: Object.freeze({ health: 4, footing: 10, shatteredStamina: 5, bruisedHealth: 4 }),
    body: Object.freeze({ health: 4, footing: 7, bruisedHealth: 4 }), // Mutual living-body collision; same deficit units as stone/wood.
    wood: Object.freeze({ footing: 7, bleedingHealth: 4, woundedStamina: 4 }),
    bladed: Object.freeze({ health: 10, bleedingHealth: 11, woundedStamina: 7 }),
    fire: Object.freeze({ burningHealth: 9 }),
    burningDodgeRecovery: 12,
  });

  let lastImpact = null; // Copied by Pixel Probe so mobile testing does not need a console.
  let lastCreditedImpact = null; // Unrelated NPC impacts must not overwrite the last player/pet collision report.
  const creditedMotion = { begun: 0, cancelled: 0, resolved: 0 }; // Event-only counts expose shoves that never hit an obstacle.

  // IMPACT!!! presentation for every resolved collision, not only hits the
  // local player/pet is credited for: panicked rolls, rebound-trinket aerial
  // lunges, cliff/ledge falls, a missed descending attack, traps, hooks and
  // ordinary shoves all funnel through applyResolvedImpact below, so the
  // callout decision lives here once instead of at each source. Numeric
  // popups stay credit-only; the callout shows for any nearby actor (friendly
  // NPC, animal, companion, hostile, or the local player) that actually took
  // an applied effect. Radius/coalesce/cap bound the extra popups: this runs
  // only on resolved impact events, never per frame.
  const IMPACT_CALLOUT = Object.freeze({
    radiusTiles: 16, // Generous on-screen neighborhood around the local player.
    coalesceMs: 650, // Same actor: one callout per short window, however many impacts land.
    maxPerWindow: 12, // Herd/brawl cap across actors...
    windowMs: 1000, // ...per rolling second.
    minStrengthTiles: 0.08, // Below this deficit it is a graze, not IMPACT!!!
    minApplied: 2, // ...or below this total applied effect magnitude.
    priorityReserve: 3, // Cap slots reserved for local/credited impacts.
  });
  const lastImpactCalloutAt = new WeakMap(); // Actor -> performance.now() of its last shown callout.
  let impactCalloutWindow = []; // Shown-callout timestamps inside the rolling window; pruned on impact events only.

  function impactCalloutNearby(entity, x, y, tilePx) {
    const local = window.ActorRegistry?.getLocalPlayer?.() || window.Combat?.deps?.player || null;
    if (!local) return false; // No local viewpoint (headless fixtures): nearby cannot be established.
    if (entity === local) return true; // Self-impacts (rebound, panicked roll, missed dive) are always on screen.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(local.x) || !Number.isFinite(local.y)) return false;
    const entityArea = window.ActorRegistry?.areaOf?.(entity) ?? entity.areaId ?? entity.area ?? null;
    const localArea = window.ActorRegistry?.areaOf?.(local) ?? local.areaId ?? local.area ?? null;
    if (entityArea && localArea && entityArea !== localArea) return false; // Same coordinates on another map are not nearby.
    const tile = Math.max(0.001, finite(tilePx, finite(window.Combat?.deps?.TILE, 64)));
    const radiusPx = IMPACT_CALLOUT.radiusTiles * tile;
    const dx = x - local.x, dy = y - local.y;
    return dx * dx + dy * dy <= radiusPx * radiusPx;
  }

  // The one callout gate. `position` is the pre-impact spot (a lethal impact
  // may synchronously move/respawn the victim); `forceNearby` preserves the
  // pre-existing credited-hit callout when its numbers already spawned, while
  // coalescing and the rolling cap still apply to it.
  // opts: { strengthTiles, appliedTotal, priority } — direct callers that
  // know the magnitude pass it so the minimum threshold applies to them
  // too; priority (local player / credited hit) may use the reserved cap
  // slots so a herd cannot starve the player's own IMPACT!!!.

  // Localized GPU air refraction at the colliding face/edge. Derivation:
  // contact.dirX/dirY is incoming direction (game axes); face point is the
  // leading edge centre+dir*radius, normal faces back along -dir, tangent
  // runs along the face. Ground contacts refract upward from the surface.
  // No contact data (direct callers): radial burst at body centre, normal
  // up -- never invent a wall from facing. Spawn-only CPU; shader animates.
  function spawnImpactRefraction(entity, tilePx, x, y, opts) {
    try {
    const spawn = window.ImpactRefraction?.spawn;
    if (typeof spawn !== 'function') return;
    const tile = Math.max(0.001, finite(tilePx, finite(window.Combat?.deps?.TILE, 64)));
    const contact = opts.contact || {};
    const radiusPx = Math.max(1, finite(contact.radiusPx, tile * 0.32));
    let dirX = finite(contact.dirX), dirY = finite(contact.dirY);
    const dirLen = Math.hypot(dirX, dirY);
    if (dirLen > 0.001) { dirX /= dirLen; dirY /= dirLen; } else { dirX = 0; dirY = 0; }
    const ground = contact.kind === 'ground';
    const pointPx = contact.pointPx && Number.isFinite(contact.pointPx.x) && Number.isFinite(contact.pointPx.y) ? contact.pointPx
      : { x: x + dirX * radiusPx, y: y + dirY * radiusPx };
    // Height is captured pre-damage by the caller (opts.surfaceWorldY /
    // contact.surfaceWorldY); capturing here would read post-lethal respawn
    // height. Only direct callers without a snapshot fall back to live capture.
    const height = Number.isFinite(contact.surfaceWorldY) ? contact.surfaceWorldY
      : Number.isFinite(opts.surfaceWorldY) ? opts.surfaceWorldY
      : finite(window.AudioSystem?.captureImpactHeight?.(entity), NaN);
    const strengthTiles = Math.max(0, finite(opts.strengthTiles, 0.5));
      spawn({
        position: { x: pointPx.x / tile, y: (Number.isFinite(height) ? height : 0.6) + (ground ? 0.05 : 0.35), z: pointPx.y / tile },
        normal: ground || !dirLen ? { x: 0, y: 1, z: 0 } : { x: -dirX + 0, y: 0, z: -dirY + 0 },
        tangent: ground || !dirLen ? { x: 1, y: 0, z: 0 } : { x: -dirY + 0, y: 0, z: dirX },
        radius: Math.min(2.5, Math.max(0.65, radiusPx / tile + strengthTiles * 0.65)),
        strength: Math.min(1, 0.65 + strengthTiles * 0.45),
        life: 0.55, // Readable ripple without increasing the pooled quad or scratch resolution caps.
        scene: window.WorldRenderPipeline?.getActiveScene?.(),
      });
    } catch (_) { /* Presentation failure cannot interrupt the collision. */ }
  }

  function showImpactCalloutIfNearby(entity, tilePx, position = null, forceNearby = false, opts = {}) {
    if (!entity) return false; // Popup is best-effort below; paired ripple/SFX must not depend on popup success.
    const x = position ? position.x : entity.x, y = position ? position.y : entity.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false; // Cliff NaN guard.
    if (Number.isFinite(opts.strengthTiles) && opts.strengthTiles < IMPACT_CALLOUT.minStrengthTiles) return false;
    if (Number.isFinite(opts.appliedTotal) && opts.appliedTotal < IMPACT_CALLOUT.minApplied
        && !(opts.strengthTiles >= 0.5)) return false;
    const local = window.ActorRegistry?.getLocalPlayer?.() || window.Combat?.deps?.player || null;
    const priority = opts.priority === true || forceNearby === true || entity === local;
    if (!forceNearby && !impactCalloutNearby(entity, x, y, tilePx)) return false;
    const now = performance.now();
    const last = lastImpactCalloutAt.get(entity);
    if (Number.isFinite(last) && now - last < IMPACT_CALLOUT.coalesceMs
        && !(priority && opts.strengthTiles >= 1)) return false;
    impactCalloutWindow = impactCalloutWindow.filter(at => now - at < IMPACT_CALLOUT.windowMs);
    const cap = priority ? IMPACT_CALLOUT.maxPerWindow
      : IMPACT_CALLOUT.maxPerWindow - IMPACT_CALLOUT.priorityReserve;
    if (impactCalloutWindow.length >= cap) return false;
    try { window.WorldPopupText?.showImpactCallout?.(entity); } catch (_) { /* Popup rejection/failure cannot veto paired ripple/SFX. */ }
    spawnImpactRefraction(entity, tilePx, x, y, opts); // Shares IMPACT radius/coalesce/cap/threshold semantics.
    // Paired SFX: the pitched collision cue shares this gate (nearby /
    // coalesce / cap / threshold) instead of firing per resolved impact, so
    // a herd cannot be audible without ripples or vice versa. Self/companion
    // impacts keep no collision SFX (existing impactSoundSource rule).
    if (opts.sfxCue && entity !== local && !(entity.isCompanion && !entity.banditCompanion)) {
      try {
        const areaId = opts.sfxAreaId || window.ActorRegistry?.areaOf?.(entity) || entity.areaId || entity.area
          || window.ActorRegistry?.areaOf?.(local) || local?.areaId || local?.area;
        window.AudioSystem?.playCollisionImpactSfx?.(opts.sfxCue, x, y, areaId,
          Number.isFinite(opts.surfaceWorldY) ? opts.surfaceWorldY : opts.contact?.surfaceWorldY);
      } catch (_) { /* Audio failure cannot interrupt the collision. */ }
    }
    lastImpactCalloutAt.set(entity, now);
    impactCalloutWindow.push(now);
    return true;
  }

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function config() {
    const raw = window.SCRATCHBONES_CONFIG?.game?.combat?.knockbackCollision || {};
    const profile = (id) => ({ ...DEFAULTS[id], ...(raw[id] || {}) });
    return {
      fallback: profile('fallback'),
      stone: profile('stone'),
      body: profile('body'),
      wood: profile('wood'),
      bladed: profile('bladed'),
      fire: profile('fire'),
      burningDodgeRecovery: Math.max(0, finite(raw.burningDodgeRecovery, DEFAULTS.burningDodgeRecovery)),
    };
  }

  function begin(entity, speedPxS, durationS, popupCredit = false) {
    if (!entity) return null;
    if (Math.abs(finite(speedPxS)) > 0 && entity.onPerch && !entity.onBranch) window.PerchSupport?.release?.(entity, 'knocked from perch'); // Branch-compatible perches are released by the game's authoritative branch knockback path, avoiding double ledge damage.
    const speed = Math.max(0, Math.abs(finite(speedPxS)));
    const duration = Math.max(0, finite(durationS));
    if (entity._knockbackCollisionImpact?.popupCredit && !entity._knockbackCollisionImpact.resolved) creditedMotion.cancelled++; // A replacement ends the earlier shove.
    entity._knockbackCollisionImpact = { // Used only while this knockback is in flight to measure the actual lost travel at first collision.
      startX: Number.isFinite(entity.x) ? entity.x : NaN, // NaN start resolves to no deficit, never a phantom impact at the origin.
      startY: Number.isFinite(entity.y) ? entity.y : NaN,
      intendedPx: speed * duration,
      resolved: false,
      popupCredit: popupCredit === true, // Captured at shove creation; never inherited by unrelated movement.
    };
    if (popupCredit === true) creditedMotion.begun++;
    return entity._knockbackCollisionImpact;
  }

  function cancel(entity) {
    if (entity?._knockbackCollisionImpact?.popupCredit && !entity._knockbackCollisionImpact.resolved) creditedMotion.cancelled++;
    if (entity) entity._knockbackCollisionImpact = null;
  }

  function impactStrength(entity, tilePx) {
    const state = entity?._knockbackCollisionImpact;
    const tile = Math.max(0.001, finite(tilePx, 1));
    if (!state || state.resolved || !(state.intendedPx > 0)) return { deficitTiles: 0, traveledPx: 0, intendedPx: 0 };
    if (!Number.isFinite(entity.x) || !Number.isFinite(entity.y)
        || !Number.isFinite(state.startX) || !Number.isFinite(state.startY)) {
      return { deficitTiles: 0, traveledPx: 0, intendedPx: state.intendedPx };
    }
    const traveledPx = Math.hypot(entity.x - state.startX, entity.y - state.startY);
    const deficitTiles = Math.max(0, (state.intendedPx - traveledPx) / tile);
    return { deficitTiles, traveledPx, intendedPx: state.intendedPx };
  }

  function addScaledEffects(target, source, scale) {
    for (const [key, base] of Object.entries(source || {})) {
      const amount = Math.max(0, finite(base) * scale);
      if (amount > 0) target[key] = (target[key] || 0) + amount;
    }
  }

  function effectsFor(descriptor = {}, deficitTiles = 0) {
    const strength = Math.max(0, finite(deficitTiles));
    const cfg = config();
    const effects = {};
    const bladed = descriptor.bladedHazard === true;
    const fire = descriptor.fireHazard === true;

    if (bladed) addScaledEffects(effects, cfg.bladed, strength);
    else if (fire) addScaledEffects(effects, cfg.fire, strength);
    else if (descriptor.kind === 'body') addScaledEffects(effects,cfg.body,strength);
    else if (descriptor.kind === 'stone') addScaledEffects(effects, cfg.stone, strength);
    else if (descriptor.kind === 'wood') addScaledEffects(effects, cfg.wood, strength);
    else addScaledEffects(effects, cfg.fallback, strength);

    // A deliberately dual-tagged authored hazard gets both special hazards,
    // but never also receives the ordinary furniture profile underneath them.
    if (bladed && fire) addScaledEffects(effects, cfg.fire, strength);
    if (descriptor.footingHazard === true && effects.footing == null) addScaledEffects(effects, {footing:cfg.fallback.footing}, strength); // Trap jaws also arrest momentum; other bladed surfaces retain their original profile.
    return effects;
  }

  function impactSoundSource(entity, descriptor, popupCredit) {
    const combat = window.Combat?.deps; // Uses the existing enemy collection and player identity.
    if (entity === combat?.player || (entity.isCompanion && !entity.banditCompanion)) return null;
    const hostile = window.CombatHealthRecoveryPolicy?.isHostileEntity?.(entity)
      || combat?.hostileObjects?.has?.(entity) || entity.hostile === true || entity.def?.hostile === true || entity.isBandit === true || entity.banditCompanion === true;
    if (!hostile && popupCredit !== true) return null; // Credited hits can also strike otherwise passive quarry.
    const areaId = entity.areaId || entity.area; // Never reinterpret an off-area actor as local.
    if (!areaId || !Number.isFinite(entity.x) || !Number.isFinite(entity.y)) return null;
    const cue = descriptor?.fireHazard === true ? 'fire'
      : descriptor?.bladedHazard === true || descriptor?.kind === 'wood' ? 'sharp' : 'blunt'; // Fire wins for dual hazards; wood applies sharp afflictions.
    return { cue, x: entity.x, y: entity.y, areaId, worldY: window.AudioSystem?.captureImpactHeight?.(entity) }; // Capture before lethal hooks can remove or move the target.
  }

  const recentObstacleImpacts = new WeakMap(); // Timestamp written by the actual horizontal knockback collision resolver.
  function hasRecentObstacleImpact(entity, windowMs = 1500, at = performance.now()) {
    const hitAt = recentObstacleImpacts.get(entity);
    return Number.isFinite(hitAt) && hitAt <= at && at - hitAt <= windowMs;
  }

  function applyResolvedImpact(entity, descriptor, tilePx, hooks, strengthTiles, measure, meta = {}) {
    const strength = Math.max(0, finite(strengthTiles));
    if (meta.mode === 'horizontal' && strength > 0) recentObstacleImpacts.set(entity, performance.now()); // Record real obstruction before callbacks can reset a lethal impact's victim.
    const effects = effectsFor(descriptor, strength);
    if(effects.health!=null)effects.health*=Math.max(0,finite(meta.damageMultiplier,1));
    if(effects.footing!=null)effects.footing*=Math.max(0,finite(meta.footingMultiplier,1));
    if(meta.afflictionMultiplier!=null||meta.afflictionBonuses||meta.afflictionMultipliers){
      for(const id of Object.keys(effects))if(id!=='health'&&id!=='footing')effects[id]*=Math.max(0,finite(meta.afflictionMultiplier,1))*Math.max(0,finite(meta.afflictionMultipliers?.[id],1))*Math.max(0,1+finite(meta.afflictionBonuses?.[id]));
    } // Only statuses already present in the stopping surface profile receive bonuses.
    const appliedEffects = {}; // Pixel Probe reports what actually landed after resource caps/lethality, separate from the full scaled profile.
    const resource = window.ResourceSystem;
    const impactPosition = { x: entity.x, y: entity.y }; // Captured before lethal hooks can move/respawn the victim; the callout radius reads this.
    const soundSource = impactSoundSource(entity, descriptor, meta.popupCredit); // One potential cue for the whole resolved collision.
    const impactHeight = Number.isFinite(meta.contact?.surfaceWorldY) ? meta.contact.surfaceWorldY
      : finite(window.AudioSystem?.captureImpactHeight?.(entity), NaN); // Pre-damage snapshot; lethal hooks may respawn the victim elsewhere.
    let lethal = false;

    if (effects.health > 0) {
      const result = hooks.dealHealthDamage?.(entity, effects.health, descriptor) || null;
      const applied = Math.max(0, finite(result?.applied)); // A rejected or missing damage hook must never report imaginary Health loss.
      if (applied > 0) appliedEffects.health = applied;
      lethal = result?.lethal === true;
    }

    // A lethal Health impact may synchronously transition/respawn its target.
    // Never continue applying Footing or statuses to a corpse or freshly
    // respawned player after that transition has already happened.
    if (!lethal) {
      if (effects.footing > 0) {
        const footingLost = resource?.spendFooting?.(entity, effects.footing, 'knockback collision') || 0;
        if (footingLost > 0) appliedEffects.footing = footingLost;
        hooks.afterFootingDamage?.(entity, footingLost, descriptor);
      }
      for (const id of ['shatteredStamina', 'bruisedHealth', 'bleedingHealth', 'woundedStamina', 'burningHealth']) {
        if (!(effects[id] > 0)) continue;
        const added = resource?.addAffliction?.(entity, id, effects[id] * (resource.exhaustionIncomingMultiplier?.(entity) ?? 1)) || 0; // Collision buildup is incoming too, without triggering a second hit or popup.
        if (added > 0) appliedEffects[id] = added;
      }
      resource?.enforceCaps?.(entity);
    }

    let impactSfx = null; // Set below only when the paired presentation gate actually shows.

    let popupCount = 0; // Counts successfully spawned numbers, distinct from applied gameplay effects.
    if (meta.popupCredit === true) {
      for (const [id, amount] of Object.entries(appliedEffects)) {
        if (window.WorldPopupText?.showCombatEffect?.(entity, id, amount, true, 'impact') != null) popupCount++;
      }
    }
    // One callout for the complete applied collision payload, whatever the
    // source: credited hits keep theirs, and any other nearby actor that
    // actually took an effect (friendly or not, animal or NPC, or the local
    // player) now shows it too. No applied effect, no callout.
    const appliedTotal = Object.values(appliedEffects).reduce((sum, v) => sum + Math.max(0, finite(v)), 0);
    const impactCallout = appliedTotal > 0
      && showImpactCalloutIfNearby(entity, tilePx, impactPosition,
        meta.popupCredit === true && popupCount > 0,
        { strengthTiles: strength, appliedTotal, priority: meta.popupCredit === true,
          contact: meta.contact || (finite(meta.dropTiers) > 0 ? { kind: 'ground' } : null),
          surfaceWorldY: Number.isFinite(impactHeight) ? impactHeight : undefined,
          sfxCue: soundSource?.cue, sfxAreaId: soundSource?.areaId });
    if (impactCallout && soundSource) impactSfx = soundSource.cue;

    const tile = Math.max(0.001, finite(tilePx, 1));
    lastImpact = {
      at: Date.now(),
      mode: meta.mode || 'horizontal',
      popupCredit: meta.popupCredit === true, // Existing mobile impact diagnostics.
      popupCount,
      impactCallout, // Whether the IMPACT!!! callout actually spawned for this collision.
      impactSfx,
      target: String(entity.name || entity.id || entity.def?.label || 'actor'),
      label: descriptor?.label || descriptor?.kind || 'unspecified collision',
      kind: descriptor?.kind || 'fallback',
      bladedHazard: descriptor?.bladedHazard === true,
      fireHazard: descriptor?.fireHazard === true,
      lethal,
      deficitTiles: strength,
      strengthPercent: strength * 100,
      intendedTiles: Math.max(0, finite(measure?.intendedPx)) / tile,
      traveledTiles: Math.max(0, finite(measure?.traveledPx)) / tile,
      dropWorld: Math.max(0, finite(meta.dropWorld)),
      dropTiers: Math.max(0, finite(meta.dropTiers)),
      effects: Object.fromEntries(Object.entries(effects).map(([key, value]) => [key, Math.round(value * 10) / 10])),
      appliedEffects: Object.fromEntries(Object.entries(appliedEffects).map(([key, value]) => [key, Math.round(value * 10) / 10])),
    };
    if (meta.popupCredit === true) { creditedMotion.resolved++; lastCreditedImpact = lastImpact; }
    if (meta.clearState !== false) entity._knockbackCollisionImpact = null;
    return lastImpact;
  }

  function resolve(entity, descriptor, tilePx, hooks = {}, meta = {}) {
    const state = entity?._knockbackCollisionImpact;
    if (!state || state.resolved) return null;
    const measure = impactStrength(entity, tilePx);
    state.resolved = true;
    // The consumed shove receipt owns one prop hit. Classification alone
    // never spends prop durability.
    if (measure.deficitTiles > 0) descriptor?.onKnockback?.(entity);
    const travelX = entity.x - state.startX, travelY = entity.y - state.startY;
    const contact = meta.contact || (Math.hypot(travelX, travelY) > 0.001
      ? { kind: 'wall', dirX: travelX, dirY: travelY } : null); // Net shove direction = incoming face normal axis.
    return applyResolvedImpact(entity, descriptor, tilePx, hooks, measure.deficitTiles, measure, { ...meta, contact, mode: 'horizontal', popupCredit: meta.popupCredit ?? state.popupCredit });
  }

  function resolveStrength(entity, descriptor, strengthTiles, tilePx, hooks = {}, meta = {}) {
    if (!entity) return null;
    const strength = Math.max(0, finite(strengthTiles));
    if (!(strength > 0)) return null;
    // These two movement owners already consume each actual collision once.
    // Landings, lunges and unrelated explicit effects do not damage props.
    if (meta.mode === 'hook-throw' || meta.mode === 'windblown-prone') descriptor?.onKnockback?.(entity);
    const contact = meta.contact || ((finite(meta.dirX) || finite(meta.dirY))
      ? { kind: 'wall', dirX: meta.dirX, dirY: meta.dirY, radiusPx: meta.radiusPx } : null);
    return applyResolvedImpact(entity, descriptor, tilePx, hooks, strength, { intendedPx: 0, traveledPx: 0 }, {
      ...meta, contact,
      mode: meta.mode || 'explicit',
    });
  }

  // An aerial attacker blocked by terrain takes the same collision payload as a
  // knocked-back target. Horizontal lunges and successful target contacts do not
  // call this; each committed movement owner reports its own *actual* travel.
  function resolveAerialLunge(entity, state, descriptor, tilePx, hooks = {}, strengthMultiplier = 1) {
    if (!entity || !state || state._aerialCollisionResolved) return null;
    const isAirborne = state.airborne === true || (Number(state.lungeProfile?.hopUnits) || 0) > 0.01
      || (Number(state.lungeProfile?.directFlightStrength) || 0) > 0.01;
    if (!isAirborne) return null;
    const intendedPx = Math.max(0, finite(state.lungeMaxDistancePx));
    const traveledPx = Math.max(0, finite(state.lungeTraveledPx));
    const deficitPx = Math.max(0, intendedPx - traveledPx);
    state._aerialCollisionResolved = true; // Stops repeated wall damage during a multi-frame lunge.
    const strengthScale = Math.max(0, finite(strengthMultiplier, 1)); // Player trinket copies add linearly; existing NPC callers retain 1×.
    if (!(deficitPx > 0.001) || !(strengthScale > 0)) return null;
    const tile = Math.max(0.001, finite(tilePx, 1));
    const dirX = finite(state.contact?.dirX, finite(state.dirX, finite(entity.vx, finite(entity.knockbackVX))));
    const dirY = finite(state.contact?.dirY, finite(state.dirY, finite(entity.vy, finite(entity.knockbackVY))));
    const contact = state.contact || ((dirX || dirY) ? { kind: 'wall', dirX, dirY } : null);
    return applyResolvedImpact(entity, descriptor || { kind: 'stone', label: 'Airborne lunge impact' },
      tile, hooks, deficitPx / tile * strengthScale, { intendedPx, traveledPx },
      { mode: 'aerial-lunge', clearState: false, contact });
  }

  function coolBurningOnDodge(entity) {
    const amount = config().burningDodgeRecovery;
    if (!(amount > 0)) return 0;
    const removed = window.ResourceSystem?.removeAffliction?.(entity, 'burningHealth', amount) || 0;
    if (removed > 0 && typeof window.CustomEvent === 'function') {
      window.dispatchEvent?.(new CustomEvent('hobunji-burning-roll-cured', { detail: { entity, removed } })); // Living Flame reuses the exact amount ordinary roll-fire curing actually removed.
    }
    window.ResourceSystem?.removeAffliction?.(entity, 'kindlingHealth', amount); // Kindling is fire too: the same roll cools it, but it never feeds the Living Flame Burning transfer above.
    return removed;
  }

  function extinguishInWater(entity) {
    const kindling = window.ResourceSystem?.getAffliction?.(entity, 'kindlingHealth') || 0;
    if (kindling > 0) window.ResourceSystem?.removeAffliction?.(entity, 'kindlingHealth', kindling);
    const burning = window.ResourceSystem?.getAffliction?.(entity, 'burningHealth') || 0;
    if (!(burning > 0)) return 0;
    return window.ResourceSystem?.removeAffliction?.(entity, 'burningHealth', burning) || 0;
  }

  function debugSnapshot() {
    return lastImpact ? {
      ...lastImpact,
      effects: { ...lastImpact.effects },
      appliedEffects: { ...lastImpact.appliedEffects },
    } : null;
  }

  window.KnockbackCollisionImpact = {
    hasRecentObstacleImpact,
    clearRecentObstacleImpact: entity => recentObstacleImpacts.delete(entity), // Reset on actor life reuse, not on ordinary knockback cancellation.
    begin,
    cancel,
    impactStrength,
    effectsFor,
    resolve,
    resolveStrength,
    resolveAerialLunge,
    showImpactCalloutIfNearby, // For impact-like transfers that apply their effect outside this resolver (panicked-roll ally contact, ordinary fall landings): same radius/coalesce/cap gate, no second presentation path.
    IMPACT_CALLOUT,
    coolBurningOnDodge,
    extinguishInWater,
    debugSnapshot,
    debugCreditSnapshot: () => ({ ...creditedMotion, lastImpact: lastCreditedImpact ? { ...lastCreditedImpact, effects: { ...lastCreditedImpact.effects }, appliedEffects: { ...lastCreditedImpact.appliedEffects } } : null }),
  };
})();
