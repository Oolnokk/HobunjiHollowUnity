(() => {
  'use strict';

  // RemotePlayerState — damage, downed/bleed-out and respawn for every player
  // that is NOT the local avatar (a connected guest on the host, or the dev
  // dummy). The local avatar keeps its richer path (damagePlayer +
  // js/player-downed.js, which own HUD, crawl and mounts); this module is the
  // same *rules* as pure simulation state with no HUD, so each remote player
  // has independent health, bleed-out timer and invulnerability.
  //
  // It registers itself as DamageAuthority's remote-player handler, so
  // `DamageAuthority.hit(remotePlayer, ...)` lands here instead of nowhere.
  //
  // Rules mirror PlayerDowned.CONFIG: lethal damage puts a player down at 1
  // Health with a bleed-out timer; hits while down cost time by raw damage (capped); a kill by
  // the player (or their companion) revives them at half Health; running out
  // of time respawns them.

  const DEFAULTS = { bleedOutSeconds: 25, initialBleedOutSeconds: 15, reviveSecondsPerPulse: 1, reviveHealthFraction: 0.5, hitPenaltyMaxSeconds: 1, hitPenaltyWindowSeconds: 2, reviveInvulnSeconds: 1.5, downedHealth: 1 };
  const cfg = () => ({ ...DEFAULTS, ...(window.PlayerDowned?.CONFIG || {}) });
  const clockNow = () => (window.SimClock ? window.SimClock.now() : performance.now());

  const states = new WeakMap();        // player -> { remainingS, totalS, hitWindowS, hitBudgetS, episode }
  const tracked = new Set();           // players being ticked
  const listeners = new Set();
  let respawnPoint = null;             // (player) => { x, y, areaId? } | null
  let ticking = false;
  let simulationOwned = false; // Production gameLoop supplies the same capped, hit-stop-aware dt as local bleed-out and rescue holds.

  const emit = (type, player, extra) => {
    const ev = { type, id: window.ActorRegistry?.idOf(player) || null, ...extra };
    for (const fn of listeners) { try { fn(ev); } catch (e) { console.warn('[RemotePlayerState] listener failed', e); } }
    return ev;
  };
  const onEvent = fn => { if (typeof fn === 'function') { listeners.add(fn); return () => listeners.delete(fn); } return () => {}; };
  const setRespawnPoint = fn => { respawnPoint = typeof fn === 'function' ? fn : null; };

  function attach(player) {
    if (!player) return;
    window.ResourceSystem?.initEntity?.(player);
    if (!Number.isFinite(player.maxHealth)) player.maxHealth = 100;
    if (!Number.isFinite(player.health)) player.health = player.maxHealth;
    tracked.add(player);
    ensureTicking();
  }
  function detach(player) { tracked.delete(player); states.delete(player); if (player) player._downed = false; }

  const isDowned = p => !!p && states.has(p);
  const remainingBleedOutS = p => states.get(p)?.remainingS ?? 0;

  function down(player, reason) {
    const c = cfg(); // Each remote avatar owns its own countdown and full-bar threshold.
    states.set(player, { remainingS: c.initialBleedOutSeconds, totalS: c.bleedOutSeconds, hitWindowS: c.hitPenaltyWindowSeconds, hitBudgetS: 0, episode: Symbol('combat-down') });
    player.health = cfg().downedHealth;
    player._downed = true;
    player.vx = 0; player.vy = 0;
    player.invulnUntil = 0;
    emit('down', player, { reason });
  }

  function revive(player, reason) {
    if (!states.has(player) || states.get(player).mirrored) return false;
    states.delete(player);
    player._downed = false;
    const c = cfg();
    const max = window.ResourceSystem?.getEffectiveMax?.(player, 'health') || player.maxHealth || 100;
    player.health = Math.max(1, Math.round(max * c.reviveHealthFraction));
    player.invulnUntil = clockNow() + c.reviveInvulnSeconds * 1000;
    emit('revive', player, { reason });
    return true;
  }

  // A player whose own window owns their health (co-op): `bleedOut` is what that window last said, null when standing.
  // Rescue pulses are handed to `onPulses` instead of being applied, and the countdown here never decides anything.
  function mirrorDowned(player, bleedOut, onPulses) {
    const s = states.get(player);
    if (!bleedOut) { if (s?.mirrored) { states.delete(player); player._downed = false; } return; }
    if (s) { s.remainingS = bleedOut.remainingS; s.totalS = bleedOut.totalS; return; }
    states.set(player, { remainingS: bleedOut.remainingS, totalS: bleedOut.totalS, episode: Symbol('combat-down'), mirrored: true, onPulses });
    player._downed = true;
  }

  // Same half-second rescue pulses as the local combat-downed state.
  function applyRevivePulses(player, pulses, reason = 'assisted-revive') {
    const s = states.get(player);
    if (s?.mirrored) { if (Number.isSafeInteger(pulses) && pulses > 0) s.onPulses?.(pulses, reason); return false; }
    if (!s || s.remainingS <= 0 || !Number.isSafeInteger(pulses) || pulses <= 0) return false;
    s.remainingS = Math.min(s.totalS, s.remainingS + pulses * cfg().reviveSecondsPerPulse);
    return s.remainingS >= s.totalS - 1e-9 && revive(player, reason);
  }

  function hasDownedInArea(area) {
    const registry = window.ActorRegistry;
    return !!registry && registry.getPlayers().some(p => isDowned(p) && remainingBleedOutS(p) > 0 && !p._inCutscene && !p.tzatzulCapturedBy && !registry.isElsewhere(p, area));
  }

  const rootFor = target => window.RemotePlayerAvatar?.getWalker?.(target)?.root || target.avatarRef?.group || null; // Remote rigs are owned by RemotePlayerAvatar, not the simulation entity.
  const HOLD_PREFIX = 'player-revive:'; // Captured actor-registry id, never a saved entity property.
  function findAimedDownedPlayer(col, row, deps, holdTargetId = null) {
    if (holdTargetId !== null && !holdTargetId.startsWith(HOLD_PREFIX)) return null;
    const registry = window.ActorRegistry, reviver = deps?.player, tile = deps?.TILE;
    if (!registry || !reviver || !(tile > 0) || !(reviver.health > 0) || reviver._inCutscene || window.PlayerDowned?.isDowned?.()) return null;
    const area = deps.getCurrentArea?.();
    let best = null, bestDist = Infinity; // Closest reachable downed guest, or the already captured guest.
    for (const target of registry.getPlayers()) {
      if (target === reviver || !isDowned(target) || remainingBleedOutS(target) <= 0 || target._inCutscene || target.tzatzulCapturedBy || registry.isElsewhere(target, area) || !Number.isFinite(target.x) || !Number.isFinite(target.y)) continue;
      const id = registry.idOf(target);
      if (!id || (holdTargetId !== null && holdTargetId !== HOLD_PREFIX + id)) continue;
      if (Number.isFinite(reviver.physicalFeetY) && Number.isFinite(target.physicalFeetY) && Math.abs(reviver.physicalFeetY - target.physicalFeetY) >= 0.9) continue;
      const dist = Math.hypot(target.x - reviver.x, target.y - reviver.y);
      if (dist > tile * 2.4 || dist >= bestDist) continue;
      if (dist > tile * 1.3 && Math.hypot((col + 0.5) * tile - target.x, (row + 0.5) * tile - target.y) > tile * 1.6) continue;
      const walkerRoot = window.RemotePlayerAvatar?.getWalker?.(target)?.root; // Walker root Y is feet, not portrait center.
      if (window.CompanionDowned?.canReachDirectRescue?.(reviver, target, rootFor(target), walkerRoot?.position?.y) === false) continue;
      best = target; bestDist = dist;
    }
    return best;
  }

  function getHoldButton(col, row, deps, holdTargetId = null) {
    const target = findAimedDownedPlayer(col, row, deps, holdTargetId);
    if (!target) return null;
    return { icon: '✚', label: 'Hold to Revive ' + (target.name || 'Player'), action: 'corpse_hold_loot', style: 'primary', allowed: true, worldInteraction: true, requiresHold: true, holdTargetId: HOLD_PREFIX + window.ActorRegistry.idOf(target), promptRoot: rootFor(target) };
  }

  function getHoldTarget(col, row, deps, holdTargetId = null) {
    const target = findAimedDownedPlayer(col, row, deps, holdTargetId);
    if (!target) return null;
    const record = states.get(target); // Bind callbacks to this downing, not a later downing of the same avatar.
    return {
      id: HOLD_PREFIX + window.ActorRegistry.idOf(target), type: 'player_revive', promptRoot: rootFor(target),
      reviveEpisode: record.episode,
      holdLabel: 'Reviving ' + (target.name || 'Player') + '...',
      onRevivePulses: pulses => states.get(target) === record && applyRevivePulses(target, pulses),
      getReviveProgress: () => states.get(target) === record ? record.remainingS / record.totalS : 1,
    };
  }

  function die(player, reason) {
    states.delete(player);
    player._downed = false;
    const spot = respawnPoint?.(player);
    if (spot) { player.x = spot.x; player.y = spot.y; if (spot.areaId != null) player.areaId = spot.areaId; }
    player.vx = 0; player.vy = 0;
    player.health = player.maxHealth || 100;
    player.invulnUntil = clockNow() + cfg().reviveInvulnSeconds * 1000;
    emit('death', player, { reason });
  }

  // DamageAuthority remote handler. Returns { applied, lethal } like the
  // environmental-impact path of damagePlayer.
  function applyHit(player, amount, fromX, fromY, knockbackPxS, opts) {
    if (window.CoopCreatures?.simulatesFor(player)) return window.CoopCreatures.strikePlayer(player, amount, fromX, fromY, knockbackPxS, opts); // Judged in their own window.
    if (window.ActorRegistry?.isPresenceOnly?.(player)) return { applied: 0, lethal: false }; // Their own window owns their health.
    if (!tracked.has(player)) attach(player);
    const env = opts?.environmentalImpact === true;
    if (player._inCutscene) return { applied: 0, lethal: false }; // Watching a shared cutscene: cannot be hurt (js/shared-cutscene.js).
    if (states.has(player)) return { applied: 0, lethal: false }; // Down: hits change nothing, matching PlayerDowned.
    if (!env && clockNow() < (Number(player.invulnUntil) || 0)) return { applied: 0, lethal: false };
    const before = Math.max(0, Number(player.health) || 0);
    if (window.ResourceSystem?.applyDamage) window.ResourceSystem.applyDamage(player, amount, opts || {});
    else player.health = Math.max(0, before - amount);
    let after = Math.max(0, Number(player.health) || 0);
    if(after>0&&!env&&!opts?.noStagger&&fromX!==undefined&&knockbackPxS>0){
      knockbackPxS *= window.ResourceSystem?.getKnockbackTakenMultiplier?.(player) ?? 1; // Apply the same displacement stat on the remote victim.
      const release=window.HipGrip?.releaseForKnockback(player,knockbackPxS,.18,window.Combat?.deps?.TILE||64);
      if(release){knockbackPxS=release.speed;window.ResourceSystem?.applyDamage?.(player,release.damage,release.opts);after=Math.max(0,Number(player.health)||0);}
    }
    if (after > 0 && !env && !opts?.noStagger && fromX !== undefined && knockbackPxS) { // Owner of the position integrates this push.
      const dx = player.x - fromX, dy = player.y - fromY, len = Math.hypot(dx, dy) || 1;
      player.vx = (dx / len) * knockbackPxS; player.vy = (dy / len) * knockbackPxS;
    }
    const lethal = after <= 0;
    emit('hit', player, { amount, applied: before - after, lethal });
    if (lethal) { if (env) die(player, 'impact'); else down(player, 'damage'); }
    return { applied: before - after, lethal };
  }

  // The player (or their companion) killed an enemy: Second Wind.
  const noteKillBy = player => revive(player, 'kill');

  function update(dt) {
    if (!Number.isFinite(dt) || dt < 0) return;
    for (const p of tracked) {
      const s = states.get(p);
      if (s) { s.remainingS -= dt; s.hitWindowS = Math.max(0, s.hitWindowS - dt); if (s.remainingS <= 1e-9) die(p, 'bleed-out'); }
    }
  }

  function useSimulationClock() {
    simulationOwned = true;
    if (ticking) window.RuntimeFrameScheduler?.unregister?.('RemotePlayerState');
    ticking = false;
  }

  function ensureTicking() {
    if (simulationOwned || ticking || !window.RuntimeFrameScheduler?.register) return;
    // Standalone adapters keep their scheduler owner; production never double-ticks.
    window.RuntimeFrameScheduler.register('RemotePlayerState', frame => {
      if (!simulationOwned) update(Math.max(0, Number(frame?.deltaMs) || 0) / 1000);
    }, {
      phase: 'pre-game', owner: 'RemotePlayerState', description: 'Bleed-out timers and respawn for non-local players.',
    });
    ticking = true;
  }

  // Time rules (js/time-consensus.js) for non-local players: a knocked-out remote player is down
  // (so hostiles/targeting skip them) until revived or the skip lands; sleepers wake rested.
  function remotePlayerFor(id) { const reg = window.ActorRegistry; const p = id ? reg?.getById(id) : null; return p && reg.isPlayer(p) && !reg.isLocalPlayer(p) ? p : null; }
  window.TimeConsensus?.onEvent?.(ev => {
    if (ev.type === 'knockout') { const p = remotePlayerFor(ev.id); if (p) { p._downed = true; p.vx = 0; p.vy = 0; } }
    else if (ev.type === 'revive') { const p = remotePlayerFor(ev.id); if (p && !isDowned(p)) p._downed = false; }
    else if (ev.type === 'resolved') {
      for (const part of ev.resolution.participants) {
        const p = remotePlayerFor(part.id); if (!p) continue;
        if (!isDowned(p)) p._downed = false;
        if (part.type === 'rest') { p.health = p.maxHealth || p.health; p.stamina = p.maxStamina || p.stamina; } // Slept: restored, like sleepInBed.
        else if (Number(p.health) > 0 && Number(p.health) < 1) p.health = 1;
      }
    }
  });

  window.RemotePlayerState = {
    attach, detach, applyHit, noteKillBy, revive, applyRevivePulses, mirrorDowned, getHoldButton, getHoldTarget, hasDownedInArea, useSimulationClock, update, isDowned, remainingBleedOutS, onEvent, setRespawnPoint,
    debugSnapshot: () => Array.from(tracked).map(p => ({ id: window.ActorRegistry?.idOf(p), health: p.health, downed: isDowned(p), remainingS: remainingBleedOutS(p) })),
  };
  window.DamageAuthority?.setRemotePlayerHandler?.(applyHit); // Hits on any non-local player land here.
})();
