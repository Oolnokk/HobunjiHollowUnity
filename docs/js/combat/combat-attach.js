// Combat attach attacks — a reusable "climb onto a target and take its place
// for a while" attack for non-player creatures (honeyfuzzle Swarm today; a
// leech, a burr, a rider... later). Registered through
// Combat.attach.register(id, config), which registers a named attack with
// Combat.animalAttacks (combat-animal-attacks.js) so creatures list it in
// CREATURE_DB[...].attacks like any other attack, and the AI loops keep
// treating the creature as busy (no wandering/chasing/animating of its own)
// until the attachment ends.
//
// An attachment has three parts, all driven by the config:
//   approach  the attacker flies/hops to its single chosen target;
//   attached  it inherits the target's place and facing, overlapping its
//             visible body center (Swarm) or riding above it (other attacks),
//             and ticks an effect onto it for durationS;
//   detach    it ends on time, or when either side dies or leaves the area, or
//             if the attacker is cancelled, and is set down beside the target.
// While attached the attacker can be configured to
//   - ignore everything its own host does to it (immuneToHost),
//   - shrug off hit stagger/knockback from everyone (staggerImmune); other
//     creatures can still damage it, which is the counterplay, and
//   - make a creature host react (hostReaction 'flail'): the host swats at
//     what is on it, which also hits whatever else stands near it.
//
// Config (all optional except label):
//   label, durationS, cooldownS, approachSpeedPxS, contactPx, approachTimeoutS,
//   tickIntervalS, tick: { damageScale, playerScale, tag, afflictionBonuses }  -> default tick
//   onTick(attacker, host, ctx)      -> replaces the default tick
//   onAttach(attacker, host), onDetach(attacker, host, reason)
//   immuneToHost, staggerImmune, maxPerHost,
//   verticalAnchor ('center' to overlap the visible body, else above the top),
//   heightAboveHost (offset from that anchor), visualSpreadScale,
//   hostReaction: { kind: 'flail', intervalS, radiusTiles, damageScale,
//                   hitsAllies, hitsOpponents }
//
// Hooks used by game.js's damage paths: Combat.attach.blocksDamage(victim,
// opts, fromX, fromY) and Combat.attach.suppressesStagger(victim).
(() => {
  'use strict';
  if (!window.Combat?.animalAttacks) { console.error('combat-attach.js requires combat-animal-attacks.js to load first'); return; }

  const configs = new Map(); // attack id -> resolved config
  const HOST_ATTACK_ORIGIN_TILES = 0.9; // An attack with no named attacker that starts this close to the host is the host's.
  const PLAYER_HEIGHT_UNITS = 1.7;
  const RESCUE_SENSE_TILES = 10; // Search radius for pets and friendly NPCs responding to an attached swarm.
  const RESCUE_CONTACT_TILES = 0.95; // Minimum normal-melee reach needed to strike a swarmed ally.
  const RESCUE_EMERGENCY_COOLDOWN_MS = 450; // Companions may interrupt a normal attack cooldown, but cannot free every rider in one animation frame.
  const RESCUE_WINDUP_S = 0.18; // Native bite tell for the emergency rescue.
  const RESCUE_STRIKE_S = 0.12; // Brief native strike presentation.
  const RESCUE_RETRY_S = 0.12; // Search the roster only when unclaimed.
  const RESCUE_STALL_S = 0.9; // Give navigation time to plan a detour.
  const activeSwarms = new Set(); // Only attached swarms receive the final render pin.
  const RESCUE_KNOCKBACK_PX_S = 260; // Full-strength rescue impulse; the swarmed ally receives one quarter.

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function deps() { return window.Combat.deps; }

  // Hurts the specific player that was hit (DamageAuthority), falling back to the local-player dep.
  function hitPlayer(d, target, amount, x, y, knockback, opts) {
    if (window.DamageAuthority) return window.DamageAuthority.hit(target, amount, x, y, knockback, opts);
    return d.damagePlayer(amount, x, y, knockback, opts);
  }

  function isPlayer(entity) {
    const d = deps();
    return !!entity && (entity === d.player || (d.players || []).includes(entity));
  }

  function hostHeightUnits(host) {
    if (isPlayer(host)) return PLAYER_HEIGHT_UNITS;
    const half = Number(host?.halfHeight) || 0.6;
    return half * 2 * (Number(host?.visualScaleY) || 1);
  }

  function hostAlive(host) { return !!host && (isPlayer(host) ? host.health > 0 && !host._downed : host.health > 0 && !host._deathTransitionStarted); }

  function sameArea(a, b) { return isPlayer(b) || !a.areaId || !b.areaId || a.areaId === b.areaId; }

  // ---- queries ---------------------------------------------------------------

  const attachmentOf = c => c?._attachment || null;
  const hostOf = c => c?._attachment?.host || null;
  const isAttached = c => !!c?._attachment && c._attachment.stage === 'attached';
  const attachersOf = host => (host?._attachedBy ? [...host._attachedBy] : []);

  // Is `opts`/the hit's origin a hit from `host`? A named attacker is exact; a
  // player hit carries no attacker (or the player itself); an unnamed hit that
  // starts on top of the host (a bite, a swat) is the host's too.
  function hitIsFromHost(host, opts, fromX, fromY) {
    const attacker = opts?.attacker || null;
    if (attacker) return attacker === host;
    if (isPlayer(host)) return true; // Player melee/ranged/potions all arrive unnamed.
    if (Number.isFinite(fromX) && Number.isFinite(fromY)) {
      return Math.hypot(fromX - host.x, fromY - host.y) <= deps().TILE * HOST_ATTACK_ORIGIN_TILES;
    }
    return false;
  }

  function blocksDamage(victim, opts, fromX, fromY) {
    const att = victim?._attachment;
    if (!att || att.stage !== 'attached' || !att.cfg.immuneToHost) return false;
    if (opts?.attachTick) return false; // Its own ticks never block themselves.
    return hitIsFromHost(att.host, opts, fromX, fromY);
  }

  function suppressesStagger(victim) {
    const att = victim?._attachment;
    return !!att && att.stage === 'attached' && !!att.cfg.staggerImmune;
  }

  // ---- ticks and reactions ---------------------------------------------------

  function defaultTick(c, host, cfg) {
    const d = deps();
    const t = cfg.tick || {};
    const tag = t.tag || c.def.attackTag || 'sharp';
    const amount = Math.max(0, (Number(c.def.attackDamage) || 0) * (t.damageScale ?? 1) * (isPlayer(host) ? (t.playerScale ?? 1) : 1)); // playerScale softens a creature's ticks against the player (a hive defender is a deterrent, not an executioner).
    const afflictionBonuses = t.afflictionBonuses || window.ResourceSystem?.afflictionBonusesForTag(tag) || null;
    const opts = { tag, afflictionBonuses, attacker: c, noStagger: true, attachTick: true, footingDamageMultiplier: 0 };
    const hype = window.FeyHypedAttacks?.creatureDamagePayload?.(c, amount, 0, opts); // Long-lived attachment ticks use Combat.deps directly, not the per-special damage view.
    const tickDamage = hype ? hype.damage : amount; // Each second-stage Swarm tick carries reduced physical and sensory effects.
    const tickOptions = hype ? hype.opts : opts;
    if(c._animalAttack?.ctx?.wildlifeTarget&&window.WildlifeSpawn?.applyWildlifeSkirmishDamage)window.WildlifeSpawn.applyWildlifeSkirmishDamage(c,host,tickDamage,{knockback:0,options:tickOptions});
    else if (isPlayer(host)) hitPlayer(d, host, tickDamage, c.x, c.y, 0, tickOptions);
    else if (c.isCompanion && window.CompanionOffense) window.CompanionOffense.damageCreature(d.damageCreature, c, host, tickDamage, c.x, c.y, 0, tickOptions);
    else d.damageCreature(host, tickDamage, c.x, c.y, 0, tickOptions);
  }

  // The host swats at what is on it. The swat is aimed at the attacker, which
  // ignores it, so the damage lands on whoever else is within reach: its own
  // allies (friendly fire) and, if configured, the attacker's side.
  function flail(c, host, react) {
    const d = deps();
    const radius = (react.radiusTiles ?? 1.4) * d.TILE;
    const amount = (Number(host.def?.attackDamage) || 4) * (react.damageScale ?? 0.8);
    const tag = host.def?.attackTag || 'blunt';
    const opts = { tag, afflictionBonuses: window.ResourceSystem?.afflictionBonusesForTag(tag), attacker: host };
    const area = host.areaId;
    const struck = [];
    const hitCreature = o => {
      if (!o || o === host || o === c || o.health <= 0 || (area && o.areaId && o.areaId !== area)) return;
      if (o._attachment?.host === host && o._attachment.stage === 'attached') return; // Other swarmers are also on the host: they ignore its swats.
      if (Math.hypot(o.x - host.x, o.y - host.y) > radius) return;
      if(c._animalAttack?.ctx?.wildlifeTarget&&window.WildlifeSpawn?.applyWildlifeSkirmishDamage)window.WildlifeSpawn.applyWildlifeSkirmishDamage(host,o,amount,{knockback:260,options:opts});
      else d.damageCreature(o, amount, host.x, host.y, 260, opts);
      struck.push(o);
    };
    if (react.hitsAllies !== false) for (const o of d.hostileObjects) hitCreature(o);
    if (react.hitsOpponents) {
      for (const o of d.companionObjects) { if (o.stableRole !== 'shoulderPet') hitCreature(o); }
      for (const p of c._animalAttack?.ctx?.wildlifeTarget?[]:(d.players || [d.player])) {
        if (p.health > 0 && Math.hypot(p.x - host.x, p.y - host.y) <= radius) { hitPlayer(d, p, amount, host.x, host.y, 260, opts); struck.push(p); }
      }
    }
    host.hitFlashT = Math.max(host.hitFlashT || 0, 0.12); // Visible flinch from the swat.
    window.AudioSystem?.playCreatureClawHit?.(host);
    return struck;
  }

  // Honeyfuzzle rescue is a narrow, explicit ally-on-ally attack, never a
  // global friendly-fire rule. A pet/NPC hits the swarmed ally for 25% of the
  // ordinary hit (including its afflictions, Footing and knockback), while
  // landing 100% of the same hit on the swarm. One rescue strike detaches it.
  function isRescueAlly(host, ally) {
    if (!host || !ally || host === ally || ally.health <= 0 || ally._deathTransitionStarted ||
        ally._attachment || ally._downed || ally.prone || ally._knockbackLedgeFall || ally._cliffClimb?.phase === 'fall' ||
        Number(ally.knockbackT) > 0 || ally.stableRole === 'shoulderPet' || ally.stableRole === 'mount' ||
        (host.areaId && ally.areaId && host.areaId !== ally.areaId)) return false; // Immobilized or non-fighting pets must not rescue.
    const d = deps();
    if (isPlayer(host)) return ally.isCompanion === true && !ally.banditCompanion && (ally.master || d.player) === host;
    if (host.isCompanion) return ally.isCompanion === true && !ally.banditCompanion &&
      (ally.master || d.player) === (host.master || d.player);
    if (ally.banditCompanion && ally.master === host) return true; // Enemy beastmasters' pets can save their own masters, too.
    for (const key of ['banditCampInstanceId', 'porakanekiCampId', 'huntPartyId', 'tribeId', 'denKey', 'nestTreeKey', 'herdKey', 'squadId', 'factionId', 'teamId']) {
      if (host[key] != null && ally[key] === host[key]) return true;
    }
    if (host.isBandit && ally.isBandit && !host.banditCampInstanceId && !ally.banditCampInstanceId) return true;
    return false;
  }

  const rescueDistanceSq = (ally, host) => (ally.x - host.x) ** 2 + (ally.y - host.y) ** 2;
  const rescueReach = ally => Math.max(RESCUE_CONTACT_TILES * deps().TILE, Number(ally.def?.attackRangePx) || 0);
  function rescueReady(ally) {
    return ally.isCompanion && !ally.banditCompanion
      ? !(Number(ally._honeyfuzzleRescueCooldownUntilMs) > performance.now())
      : !(Number(ally.attackCooldownT) > 0);
  }

  function eligibleRescuer(ally, host, state) {
    const d = deps();
    // A dismissed, relocated or map-transferred pet cannot hold an old swarm claim.
    if (state.rescuer === ally) {
      const roster = ally.isCompanion ? d.companionObjects : d.hostileObjects;
      if (ally._honeyfuzzleRescueTarget !== host || !(roster?.has?.(ally) ?? roster?.includes?.(ally) ?? false)) return false;
    }
    if (ally.areaId && state.rescueAttacker?.areaId && ally.areaId !== state.rescueAttacker.areaId) return false;
    return isRescueAlly(host, ally) && !ally._banditAction && !ally._followOwnerDownCliff &&
      (!ally._honeyfuzzleRescueAttacker || ally._honeyfuzzleRescueAttacker === state.rescueAttacker) &&
      !(state.rescueBlocked?.get(ally) > state.t) &&
      rescueDistanceSq(ally, host) <= (RESCUE_SENSE_TILES * deps().TILE) ** 2;
  }

  function chooseRescuer(host, state) {
    const d = deps();
    let best = null, bestPriority = Infinity, bestDistance = Infinity; // Linear scan only when a claim is absent.
    const consider = ally => {
      if (!eligibleRescuer(ally, host, state) || !rescueReady(ally)) return;
      const distance = rescueDistanceSq(ally, host);
      const priority = distance <= rescueReach(ally) ** 2 ? 0 : 1;
      if (priority < bestPriority || (priority === bestPriority && distance < bestDistance)) {
        best = ally; bestPriority = priority; bestDistance = distance;
      }
    };
    if (!isPlayer(host) && !host.isCompanion) for (const ally of d.hostileObjects || []) consider(ally);
    for (const ally of d.companionObjects || []) consider(ally);
    return best;
  }

  function releaseRescuer(state, preserveStrike = false) {
    const ally = state.rescuer; // Only this attachment may clear its claim.
    if (ally && ally._honeyfuzzleRescueAttacker === state.rescueAttacker) {
      if (state.rescueTelegraph && ally._telegraph === state.rescueTelegraph) {
        if (preserveStrike && state.rescueTelegraph.struck && ally.isCompanion) {
          ally._honeyfuzzleRescueRecovery = state.rescueTelegraph; // Companion loop finishes the strike presentation.
        } else window.Combat.telegraph?.cancel?.(ally);
      }
      delete ally._honeyfuzzleRescueAttacker;
      delete ally._honeyfuzzleRescueTarget;
      delete ally._honeyfuzzleRescueState;
    }
    state.rescuer = null;
    state.rescueTelegraph = null;
    state.rescueStallT = 0;
    state.rescueRetryT = 0;
  }

  function claimRescuer(ally, host, state) {
    state.rescuer = ally;
    ally._honeyfuzzleRescueAttacker = state.rescueAttacker;
    ally._honeyfuzzleRescueState = state; // Companion executor reads the exact attachment.
    if (window.Combat.animalAttacks?.isBusy?.(ally)) window.Combat.animalAttacks.cancel(ally);
    if (window.Combat.telegraph?.isBusy?.(ally)) window.Combat.telegraph.cancel(ally);
    if (ally.isCompanion) {
      ally._stage = null;
      ally._companionCombatTarget = null;
      ally._companionBiteTarget = null; // Retired ordinary bite cannot cancel the rescue tell.
      if (!ally._cliffClimb && !ally._cliffRouteTravel) {
        ally._travelPath = null; ally._travelPathTarget = null;
        ally._travelPathFailure = null; ally._travelStuckT = 0; // Do not follow an obsolete enemy route to the owner.
      }
      delete ally._honeyfuzzleRescueRecovery;
    }
    ally._honeyfuzzleRescueTarget = host;
  }

  function isRescueRecovering(ally) {
    const tell = ally?._honeyfuzzleRescueRecovery;
    if (!tell) return false;
    if (ally._telegraph === tell && !ally.prone && !ally._downed && !(ally.knockbackT > 0) && ally.health > 0) return true;
    if (ally._telegraph === tell) window.Combat.telegraph?.cancel?.(ally);
    delete ally._honeyfuzzleRescueRecovery;
    return false;
  }

  let rescueCount = 0; // Mobile diagnostics.
  function strikeRescue(c, host, state, ally) {
    if (state.ended || state.rescuer !== ally || !isAttached(c) || !(c.health > 0) || !hostAlive(host) ||
        !eligibleRescuer(ally, host, state) || rescueDistanceSq(ally, host) > rescueReach(ally) ** 2) return false;
    const d = deps();
    const tag = ally.def?.attackTag || 'blunt';
    const baseOpts = { tag, attacker: ally, rescueHit: true, friendlyFire: true,
      afflictionBonuses: window.ResourceSystem?.afflictionBonusesForTag?.(tag) || null };
    const normal = ally.isCompanion && window.CompanionOffense?.scaleHit
      ? window.CompanionOffense.scaleHit(ally, c, Math.max(0, Number(ally.def?.attackDamage) || 4), baseOpts)
      : { amount: Math.max(0, Number(ally.def?.attackDamage) || 4), opts: baseOpts, modifiers: { knockback: 1 } };
    const fullDamage = normal.amount;
    const fullKnockback = RESCUE_KNOCKBACK_PX_S * (normal.modifiers?.knockback ?? 1);
    // Detach before dealing damage so a full knockback and death don't get
    // swallowed by the attached rider's normal stagger immunity.
    detach(c, state, 'rescued');
    d.damageCreature(c, fullDamage, ally.x, ally.y, fullKnockback, normal.opts);
    const reducedDamage = fullDamage * 0.25; // ResourceSystem derives afflictions and Footing from hit amount, so do NOT scale their coefficients twice.
    const reducedOpts = { ...normal.opts, footingDamageMultiplier:
      (Number.isFinite(normal.opts?.footingDamageMultiplier) ? normal.opts.footingDamageMultiplier : 1) }; // Do not set noStagger: that would suppress the requested quarter-strength knockback.
    if (isPlayer(host)) hitPlayer(d, host, reducedDamage, ally.x, ally.y, fullKnockback * 0.25, reducedOpts);
    else d.damageCreature(host, reducedDamage, ally.x, ally.y, fullKnockback * 0.25, reducedOpts);
    ally.attackCooldownT = Math.max(Number(ally.attackCooldownT) || 0, Number(ally.def?.attackCooldownS) || 1.1);
    if (ally.isCompanion && !ally.banditCompanion) ally._honeyfuzzleRescueCooldownUntilMs = performance.now() + RESCUE_EMERGENCY_COOLDOWN_MS; // A second swarmer must wait briefly, without making the first rescue wait through normal attack recovery.
    ally.facing = Math.atan2(host.y - ally.y, host.x - ally.x);
    window.AudioSystem?.playCreatureClawHit?.(ally);
    if (c.health <= 0) window.HoneyfuzzleHives?.recordDefeat?.(c);
    rescueCount++;
    // Companion strikes run outside the rider's update; immediately retire the rescued attachment.
    if (ally.isCompanion && c._animalAttack?.state === state) window.Combat.animalAttacks.cancel(c);
    window.__farmLog?.('[honeyfuzzle] ' + (ally.name || ally.creatureKey || 'ally') +
      ' rescued ' + (host.name || (isPlayer(host) ? 'player' : 'ally')) + ' (25% friendly hit, full swarm hit)', 'wildlife');
    return true;
  }

  function stepRescuer(ally, state, dt, travel, swimming = false) {
    const c = state.rescueAttacker, host = state.host;
    if (!isAttached(c) || !(c.health > 0) || !hostAlive(host) || !eligibleRescuer(ally, host, state) || !rescueReady(ally)) {
      releaseRescuer(state);
      return false;
    }
    const dx = host.x - ally.x, dy = host.y - ally.y, dist = Math.hypot(dx, dy);
    const reach = rescueReach(ally);
    const routing = !!(ally._cliffClimb || ally._cliffRouteTravel || ally._travelPath?.length);
    const clear = dist <= reach && !routing && !swimming &&
      (window.CompanionCombatResponse?.canAttackThroughTerrain?.(ally, host) ?? true);
    if (!clear) {
      if (state.rescueTelegraph && ally._telegraph === state.rescueTelegraph) window.Combat.telegraph?.cancel?.(ally);
      state.rescueTelegraph = null;
      const speed = Math.max(deps().TILE * 2, Number(ally.def?.chaseSpeed || ally.def?.moveSpeed) || 0);
      const x = ally.x, y = ally.y;
      let moving = false; // Caller owns locomotion animation; legacy NPCs keep their simple ground approach.
      if (travel) moving = !!travel(ally, host.x, host.y, speed, dt);
      else if (dist > reach && dist > 0) {
        const step = Math.min(Math.max(0, dist - reach * 0.8), speed * dt);
        const nx = ally.x + dx / dist * step, ny = ally.y + dy / dist * step;
        if (!deps().canOccupyAt || deps().canOccupyAt(nx, ny, deps().TILE * 0.3)) {
          ally.x = nx; ally.y = ny; moving = step > 0;
        }
      }
      if (Math.hypot(ally.x - x, ally.y - y) > 0.01 || ally._cliffClimb || ally._cliffRouteTravel || ally._travelPath?.length) state.rescueStallT = 0;
      else state.rescueStallT = (state.rescueStallT || 0) + dt;
      if (state.rescueStallT >= RESCUE_STALL_S) {
        (state.rescueBlocked || (state.rescueBlocked = new Map())).set(ally, state.t + 1); // Temporarily allow another rescuer.
        releaseRescuer(state);
      }
      return moving;
    }
    state.rescueStallT = 0;
    ally.vx = 0; ally.vy = 0; ally.facing = Math.atan2(dy, dx);
    const telegraph = window.Combat.telegraph;
    if (ally.isCompanion && telegraph?.start && telegraph?.update) {
      if (!state.rescueTelegraph || ally._telegraph !== state.rescueTelegraph) {
        telegraph.start(ally, { windupS: RESCUE_WINDUP_S, strikeS: RESCUE_STRIKE_S,
          onStrike: () => strikeRescue(c, host, state, ally) });
        state.rescueTelegraph = ally._telegraph;
      } else telegraph.update(ally, dt); // Real damage runs inside the tracked strike callback.
    } else strikeRescue(c, host, state, ally);
    return false;
  }

  function tickCompanionRescue(ally, dt, travel, swimming = false) {
    const state = ally?._honeyfuzzleRescueState;
    if (state && state.rescuer === ally && !state.ended) return stepRescuer(ally, state, dt, travel, swimming);
    if (isRescueRecovering(ally)) {
      ally.vx = 0; ally.vy = 0;
      window.Combat.telegraph.update(ally, dt);
      isRescueRecovering(ally);
    }
    return false;
  }

  function tryRescueSwarm(c, host, state, dt) {
    state.rescueAttacker = c;
    let ally = state.rescuer; // Retain a valid claim through approach and windup.
    if (ally && (!eligibleRescuer(ally, host, state) || !rescueReady(ally))) {
      releaseRescuer(state); ally = null;
    }
    if (!ally) {
      state.rescueRetryT = Math.max(0, (state.rescueRetryT || 0) - dt);
      if (state.rescueRetryT > 0) return false;
      state.rescueRetryT = RESCUE_RETRY_S;
      ally = chooseRescuer(host, state);
      if (!ally) return false;
      claimRescuer(ally, host, state);
    }
    // The swarm selects; only the ordinary companion update advances companion movement/tells.
    if (!ally.isCompanion) stepRescuer(ally, state, dt);
    return !!state.ended;
  }

  // ---- the registered attack -------------------------------------------------

  function attachedHostCount(host) { return host?._attachedBy ? host._attachedBy.size : 0; }

  function startAttach(c, state, ctx) {
    const cfg = state.cfg;
    const host = ctx?.target || null;
    state.host = host;
    state.stage = 'approach';
    state.t = 0;
    state.tickAcc = 0;
    state.reactAcc = 0;
    state.valid = hostAlive(host) && host !== c && attachedHostCount(host) < (cfg.maxPerHost ?? 3) && !host._attachment?.host && (!cfg.canStart || cfg.canStart(c,host)); // Hosts can't be riders themselves, and aren't buried under riders.
    if (!state.valid) return;
    state.attackOutcome = window.ResourceSystem?.createAttackOutcome?.(c, host); // Commit a valid approach; resolve at the latch or its interruption.
    c.facing = Math.atan2(host.y - c.y, host.x - c.x);
    const slot=cfg.reserveSlot?.(c,host); // Reserve before approach, never two animals on one hip.
    if(cfg.reserveSlot&&slot==null){state.valid=false;window.ResourceSystem?.finishAttackOutcome?.(state.attackOutcome,true);return;}
    c._attachment = { id: state.id, cfg, host, stage: 'approach', ...(cfg.reserveSlot?{slot,state}:{}) };
    (host._attachedBy || (host._attachedBy = new Set())).add(c);
  }

  function detach(c, state, reason) {
    window.ResourceSystem?.finishAttackOutcome?.(state.attackOutcome, reason !== 'host-dodged'); // A paid host dodge is a miss; unrelated loss/teardown is cancellation.
    const d = deps();
    const att = c._attachment;
    const host = state.host;
    if (host?._attachedBy) { host._attachedBy.delete(c); if (!host._attachedBy.size) host._attachedBy = null; }
    c._attachment = null;
    activeSwarms.delete(c);
    c._banditLungeHopCurrent = 0;
    c._attachVisualSpread = 1;
    releaseRescuer(state, reason === 'rescued');
    if (att && host && Number.isFinite(host.x) && (!state.cfg.groundApproach || (att.stage==='attached' && c.health>0 && state.cfg.validateHost?.(c,host)!==false))) { // Set down beside the host, never inside it.
      const angle = Math.atan2(c.y - host.y, c.x - host.x) || Math.random() * Math.PI * 2;
      const away = d.TILE * 0.9;
      for (const a of [angle, angle + 1.2, angle - 1.2, angle + Math.PI]) {
        const nx = host.x + Math.cos(a) * away, ny = host.y + Math.sin(a) * away;
        if (!d.canOccupyAt || d.canOccupyAt(nx, ny, d.TILE * 0.3)) { c.x = nx; c.y = ny; break; }
      }
    }
    c.vx = 0; c.vy = 0;
    if (state.cfg.cooldownS > 0) c.attackCooldownT = Math.max(c.attackCooldownT || 0, state.cfg.cooldownS);
    state.cfg.onDetach?.(c, host, reason);
    state.ended = reason;
  }

  // A rider rests above the host; a swarm surrounds the host's *visible*
  // body center. Resolve that height through Combat's existing world-Y hook,
  // which supports differently sized portraits, cliffs and riding.
  // Compute the exact same attachment anchor for a descending attacker without
  // moving it. Only the Headtaker uses the optional read-only preview; every
  // existing attach animal still calls syncAttachedPosition as before.
  let swarmPortraitPoint = null; // Reused output vector for active Swarm attachments only.
  const swarmPlayerPortrait = { avatarGroup: null }; // Adapter for the physics-only local player.
  function resolveSwarmPortraitPose(c, host, d, cfg, visualOnly = false) {
    const aim = window.PNGPlaneAvatar?.actorCombatAimPoint;
    if (!aim) return null;
    let actor = host;
    if (host === d.player) {
      swarmPlayerPortrait.avatarGroup = window.WorldPortraitLife?.getPlayerAvatar?.()?.group || null;
      if (swarmPlayerPortrait.avatarGroup) actor = swarmPlayerPortrait;
    }
    if (!swarmPortraitPoint && window.THREE?.Vector3) swarmPortraitPoint = new window.THREE.Vector3();
    const point = aim(actor, swarmPortraitPoint); // Cached painted centroid, including species/gender and live world transforms.
    swarmPlayerPortrait.avatarGroup = null; // Do not keep a retired player rig alive.
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) return null;
    const x = point.x * d.TILE, y = point.z * d.TILE; // World-space portrait point converted to combat pixel coordinates.
    const groundY = visualOnly ? 0 : d.worldSurfaceY?.(x, y); // Render-only pin needs no terrain lookup.
    if (!Number.isFinite(groundY)) return null;
    const lift = Number(c.groundLift ?? c.halfHeight); // Swarm's own center-to-floor distance, including authored zero.
    const ownLift = (Number.isFinite(lift) ? lift : 0.3) * (c.scaleY ?? 1);
    const pivotOffset = (Number(c.avatarRef?.frontPlane?.position?.y) || 0) * (Number(c.avatarRef?.group?.scale?.y) || 1);
    const worldY = point.y + (cfg.heightAboveHost ?? 0) - pivotOffset; // Root height places the cloud itself at the portrait centroid.
    return { x, y, hop: worldY - groundY - ownLift, worldY, snapXZ: true };
  }

  function resolveAttachedPose(c, host, cfg, visualOnly = false) {
    const d = deps(); // Shared world-height and ground-height providers.
    // Explicit per-attack pose overrides are optional; legacy anchors remain available as fallbacks.
    const custom = cfg.resolvePose?.(c, host, d, cfg, visualOnly);
    if (custom && [custom.x, custom.y, custom.hop, custom.worldY].every(Number.isFinite)) {
      return {
        ...custom,
        facing: Number.isFinite(custom.facing)?custom.facing:Number.isFinite(host.facing) ? host.facing : (Number.isFinite(host.angle) ? host.angle : c.facing),
      };
    }
    const authoredLift = Number(c.groundLift ?? c.halfHeight); // Existing creature centre-to-floor distance.
    const ownLift = (Number.isFinite(authoredLift) ? authoredLift : 0.3) * (c.scaleY ?? 1);
    const facing = Number.isFinite(host.facing) ? host.facing : (Number.isFinite(host.angle) ? host.angle : c.facing);
    if (cfg.verticalAnchor === 'center' || cfg.verticalAnchor === 'upper-quarter') {
      const pivotOffset = (Number(c.avatarRef?.frontPlane?.position?.y) || 0) *
        (Number(c.avatarRef?.group?.scale?.y) || 1);
      const hostY = d.getActorWorldY?.(host);
      const groundY = visualOnly ? 0 : d.worldSurfaceY?.(host.x, host.y);
      const offset = (cfg.heightAboveHost ?? 0) + (cfg.verticalAnchor === 'upper-quarter' ? hostHeightUnits(host) * 0.375 : 0);
      return {
        x: host.x, y: host.y, facing,
        hop: Number.isFinite(hostY) && Number.isFinite(groundY)
          ? hostY + offset - groundY - ownLift - pivotOffset
          : hostHeightUnits(host) * 0.5 + offset - ownLift - pivotOffset,
        worldY: Number.isFinite(hostY) ? hostY + offset - pivotOffset : null,
      };
    }
    return {
      x: host.x, y: host.y, facing,
      hop: Math.max(0, hostHeightUnits(host) + (cfg.heightAboveHost ?? 0.1) - ownLift),
      worldY: null,
    };
  }

  function syncAttachedPosition(c, host, cfg) {
    const pose = resolveAttachedPose(c, host, cfg); // One source of truth for ordinary attaches and airborne Headtaker arrivals.
    c.x = pose.x; c.y = pose.y; c.facing = pose.facing;
    c.vx = 0; c.vy = 0;
    c._banditLungeHopCurrent = pose.hop;
    if (pose.worldY !== null && c.avatarRef?.group?.position) {
      const position = c.avatarRef.group.position; // Direct world-space attachment anchor.
      position.y = pose.worldY;
      if (pose.snapXZ) { position.x = pose.x / deps().TILE; position.z = pose.y / deps().TILE; } // No extra horizontal smoothing away from the live portrait.
    }
    c._attachVisualSpread = cfg.visualSpreadScale ?? 1;
    if (c._attachment?.id === 'swarm') activeSwarms.add(c);
  }

  function pinSwarmVisuals(areaId) {
    // Late render-only pass: no terrain query, AI or scan of ordinary actors.
    for (const c of activeSwarms) {
      const att = c._attachment;
      if (!isAttached(c) || att.id !== 'swarm' || !(c.health > 0) || !hostAlive(att.host)) { activeSwarms.delete(c); continue; }
      if (areaId && c.areaId && c.areaId !== areaId) continue;
      const pos = c.avatarRef?.group?.position;
      if (!pos || c._wildlifeVisualsReleased) continue;
      const pose = resolveAttachedPose(c, att.host, att.cfg, true);
      if (Number.isFinite(pose.worldY)) pos.y = pose.worldY;
      pos.x = pose.x / deps().TILE; pos.z = pose.y / deps().TILE;
    }
  }

  function poseFor(c, id, host) {
    const cfg = configs.get(id); // The landing flight targets this same registered attach pose without taking ownership early.
    return cfg && c && host ? resolveAttachedPose(c, host, cfg) : null;
  }

  function hostDodgeEscapes(host) {
    const rolling = !!(host?.dodging || Number(host?.dodgeT) > 0 || host?._enemyDodge); // Shared active-roll predicate for attach and Headtaker landing.
    return rolling && ((host !== deps().player && !host?.coopOwner) || host?._grappleEscapeDodgePaid === true); // Player needs the actual successful dodge payment, NPCs retain their ordinary dodge.
  }

  function updateAttach(c, state, dt) {
    const d = deps();
    const cfg = state.cfg;
    const host = state.host;
    if (!state.valid) return false;
    if (!hostAlive(host) || c.health <= 0 || !sameArea(c, host) || (cfg.validateHost&&!cfg.validateHost(c,host))) { detach(c, state, 'host-lost'); return false; }
    // A ReDead-style rider is interrupted only by its host's actual dodge roll.
    // This is opt-in: honeyfuzzle swarms retain all their previous detachment rules.
    if (cfg.detachOnHostDodge && hostDodgeEscapes(host)) {
      detach(c, state, 'host-dodged');
      return false;
    }
    state.t += dt;

    if (state.stage === 'approach') {
      const dx = host.x - c.x, dy = host.y - c.y, dist = Math.hypot(dx, dy);
      const contact = cfg.contactPx ?? (cfg.groundApproach?Math.max(d.TILE*.45,Number(c.def?.attackRangePx)||d.TILE*.85):d.TILE * 0.45);
      const burstSpeed = d.combatBurstSpeedScale ?? 1; // Shared burst tuning applies to both ground and flying attachment approaches.
      const timeout=state.t >= (cfg.approachTimeoutS ?? 0.7) / burstSpeed;
      const groundContact=cfg.groundApproach&&dist<=contact&&(!cfg.canLatch||cfg.canLatch(c,host))&&(window.Combat.meleeHit?.(c,host,{rangePx:contact,halfConeRad:Math.PI})??true);
      if(cfg.groundApproach&&!groundContact&&timeout){detach(c,state,'missed-contact');return false;} // No timeout teleport for grounded bites.
      if (cfg.groundApproach?groundContact:(dist <= contact || timeout)) {
        state.stage = 'attached'; state.t = 0;
        c._attachment.stage = 'attached';
        syncAttachedPosition(c, host, cfg); // Overlap from the first attached frame.
        window.Combat.telegraph?.cancel?.(c);
        if (state.attackOutcome) state.attackOutcome.contact = true; // A successful latch lands even before its first damage tick.
        window.ResourceSystem?.finishAttackOutcome?.(state.attackOutcome);
        cfg.onAttach?.(c, host);
        return true;
      }
      const attackSpeed = c.isCompanion ? Math.max(cfg.approachSpeedPxS ?? 520, d.TILE * (window.Combat?.animalAttacks?.companionLungeTuning?.maxTiles || 2.6) / (window.Combat?.animalAttacks?.companionLungeTuning?.durationS || 0.12)) : (cfg.approachSpeedPxS ?? 520); // Companions close quickly while keeping attach-specific hovering and host alignment.
      const step = Math.min(dist, attackSpeed * burstSpeed * dt, cfg.groundApproach?d.TILE*.25:Infinity); // Grounded approaches cannot tunnel on coarse ticks.
      const nx=c.x+dx/Math.max(.001,dist)*step,ny=c.y+dy/Math.max(.001,dist)*step;
      if(!cfg.groundApproach||!d.canOccupyAt||d.canOccupyAt(nx,ny,d.TILE*.2)){c.x=nx;c.y=ny;} // Only legacy airborne attaches ignore terrain.
      c.facing = Math.atan2(dy, dx);
      return true;
    }

    // attached: occupy the host's place (including its vertical body center).
    syncAttachedPosition(c, host, cfg);

    if (state.t >= (typeof cfg.durationS === 'function' ? cfg.durationS(c, host) : (cfg.durationS ?? 5))) { detach(c, state, 'expired'); return false; }

    const interval = Math.max(0.05, cfg.tickIntervalS ?? 0.5);
    state.tickAcc += dt;
    while (state.tickAcc >= interval) {
      state.tickAcc -= interval;
      if (cfg.onTick) cfg.onTick(c, host, state); else defaultTick(c, host, cfg);
      if(state.ended||c._attachment?.host!==host)return false; // A lethal tick can synchronously release both grips.
      if (!hostAlive(host)||(cfg.validateHost&&!cfg.validateHost(c,host))) { detach(c, state, 'host-died'); return false; }
    }

    if (state.id === 'swarm' && tryRescueSwarm(c, host, state, dt)) return false;

    const react = cfg.hostReaction;
    if (react && !isPlayer(host) && !host.isCompanion) {
      state.reactAcc += dt;
      const every = Math.max(0.2, react.intervalS ?? 0.9);
      if (state.reactAcc >= every) { state.reactAcc -= every; flail(c, host, react); }
    }
    return true;
  }

  function cancelAttach(c, state) {
    if (c._attachment) detach(c, state, 'cancelled');
  }

  function register(id, config) {
    const cfg = Object.freeze({ immuneToHost: true, staggerImmune: true, ...config });
    configs.set(id, cfg);
    window.Combat.animalAttacks.register(id, {
      label: cfg.label || id,
      canStart: cfg.canStart?(c,ctx)=>cfg.canStart(c,ctx?.target):undefined,
      ownsApproach: true, // Attaching animals have their own in-flight approach and must not stack a ground lunge first.
      start: (c, state, ctx) => { state.id = id; state.cfg = cfg; startAttach(c, state, ctx); },
      update: (c, state, dt) => updateAttach(c, state, dt),
      cancel: (c, state) => cancelAttach(c, state),
      isStriking: state => state?.stage === 'attached',
      isWindingUp: state => state?.stage === 'approach',
    });
    return cfg;
  }

  // Non-animal combatants reuse the exact same attach bookkeeping, victim ownership,
  // collision immunity and teardown; their own combat AI advances the clock.
  function beginManual(attacker, id, host, options = {}) {
    const cfg = configs.get(id); // Resolved attack configuration shared with animal-attack registrations.
    if (!cfg || !attacker || attacker._attachment) return null;
    const state = { id, cfg }; // Per-instance clock and attach target used by the normal scheduler.
    startAttach(attacker, state, { target: host });
    if (!state.valid) return null;
    if (options.immediate) {
      state.stage = 'attached'; state.t = 0;
      attacker._attachment.stage = 'attached';
      syncAttachedPosition(attacker, host, cfg);
      if (state.attackOutcome) state.attackOutcome.contact = true;
      window.ResourceSystem?.finishAttackOutcome?.(state.attackOutcome);
      cfg.onAttach?.(attacker, host);
    }
    return state;
  }
  function updateManual(attacker, state, dt) {
    return !!state && !state.ended && updateAttach(attacker, state, Math.max(0, Number(dt) || 0));
  }
  function endManual(attacker, state, reason = 'cancelled') {
    if (!state || state.ended || !attacker?._attachment) return false;
    detach(attacker, state, reason);
    return true;
  }

  window.Combat.attach = { register, beginManual, updateManual, endManual, poseFor, pinSwarmVisuals, tickCompanionRescue, isRescueRecovering, hostDodgeEscapes, attachmentOf, hostOf, isAttached, attachersOf, blocksDamage, suppressesStagger, config: id => configs.get(id) || null, hitIsFromHost, isRescueAlly, get rescueCount() { return rescueCount; } };

  // ── Swarm (honeyfuzzle) ──────────────────────────────────────────────
  // Picks a single target and sits on top of it. Almost no direct damage but a
  // heavy Poisoned Health buildup; immune to the swarmed target's own attacks,
  // so the target has to kill it by other means or wait it out. The swarmed
  // creature flails at it, which hurts whatever else stands near.
  // Tuning lives in window.SCRATCHBONES_CONFIG.game.combat.attach.swarm when
  // present (see applyConfig); these are the defaults.
  const SWARM_DEFAULTS = {
    label: 'Swarm',
    durationS: 6,
    cooldownS: 5,
    tickIntervalS: 0.5,
    verticalAnchor: 'upper-quarter', // Fallback for animals or unloaded portraits.
    resolvePose: resolveSwarmPortraitPose, // Humanoids use their actual painted portrait instead of an estimated body fraction.
    heightAboveHost: 0,
    visualSpreadScale: 0.71,
    maxPerHost: 3,
    tick: { damageScale: 0.3, playerScale: 0.6, tag: 'poison', afflictionBonuses: { poisonedHealth: 3 } },
    hostReaction: { kind: 'flail', intervalS: 1.1, radiusTiles: 1.4, damageScale: 0.5, hitsAllies: true, hitsOpponents: false },
  };
  window.Combat.attach.SWARM_DEFAULTS = SWARM_DEFAULTS;
  window.Combat.attach.applyConfig = function (cfg) {
    const s = cfg?.swarm;
    if (!s) return;
    register('swarm', { ...SWARM_DEFAULTS, ...s, tick: { ...SWARM_DEFAULTS.tick, ...(s.tick || {}) }, hostReaction: s.hostReaction === null ? undefined : { ...SWARM_DEFAULTS.hostReaction, ...(s.hostReaction || {}) } });
  };
  register('swarm', SWARM_DEFAULTS);
})();
