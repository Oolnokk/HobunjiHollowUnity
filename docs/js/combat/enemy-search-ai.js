// Enemy sight/search AI — extracted from game.js's hostile loop.
//
// A hostile "sees" its target only inside the same shared ±45° attack cone
// the player's own melee alignment uses (Combat.targetInsideAttackCone).
// Losing sight mid-chase switches it to 'searching': it sweeps back and
// forth around the heading where the target vanished, reacquiring on sight
// or giving up and returning home after ENEMY_SEARCH_DURATION_S. Everything
// here reads/writes only the creature record plus window.Combat, so game.js
// needs no init() handoff.
(() => {
  'use strict';

  const SIGHT_DECISION_INTERVAL_MS = 250; // Geometry perception runs at 4 Hz (100 ms was due nearly every other frame on slow devices); facing, range, movement and committed attacks stay live.
  let sightDecisionSerial = 0; // Staggers the first refresh across a spawned crowd without consuming gameplay RNG.
  let sightGeometryChecks = 0; // Pixel Probe exposes perception work performed.
  let sightGeometryReuses = 0; // Pixel Probe exposes full LOS queries avoided.
  const lastSeenTargets = new WeakMap(); // Identity and zone of the last genuinely visible target.
  const sightDecisions = new WeakMap(); // Observer -> current-area weak target map; neither despawned actors nor opponents are retained.
  const nowMs = () => window.SimClock?.now?.() ?? performance.now(); // Gameplay leases and last-seen age pause with the simulation.

  const LAST_SEEN_MAX_AGE_MS = 4000; // A sighting older than this predates the current pursuit (geometry perception runs at 4 Hz, so a real sample is at most one decision old).
  const ENEMY_SEARCH_DURATION_S = 8; // Gives a hostile time to reach the last-known position and search nearby.
  const ENEMY_SEARCH_SWEEP_HALF_RAD = Math.PI * 0.85; // Alternating scan reaches well behind the creature before returning.
  const ENEMY_SEARCH_TURN_RATE_RAD_S = THREE.MathUtils.degToRad(190); // Base search rotation, also scaled by post-attack recovery.

  function angleDiff(target, current) {
    let d = target - current;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function enemyAttackBusy(c) {
    return !!(c._banditAction || c._banditLunging || c._rangedAction ||
      window.Combat?.telegraph?.isBusy(c) || window.Combat?.animalAttacks?.isBusy(c));
  }

  function enemyCanSeeTarget(c, target, maxDistancePx = Infinity) {
    const rangedRadiusPx = window.RangedWeapons?.rangedAttackRadiusPx?.(c) || 0; // Ranged actors may acquire targets across their weapon's true projectile reach, independently of their home leash.
    const acquisitionRadiusPx = Math.max(maxDistancePx, rangedRadiusPx);
    const targetArea = window.ActorRegistry?.areaOf?.(target) ?? target?.areaId; // Compare the actual player's zone, not a stale actor record.
    let lease = sightDecisions.get(c); // A map change invalidates the observer's entire previous scene.
    if (lease && lease.area !== c.areaId) { sightDecisions.delete(c); lease = null; }
    if (c.areaId && targetArea && c.areaId !== targetArea) {
      lease?.targets.delete(target);
      if (lastSeenTargets.get(c)?.target === target) lastSeenTargets.delete(c);
      return false;
    }
    if (!target || target.health <= 0 || target._away || Math.hypot(target.x - c.x, target.y - c.y) > acquisitionRadiusPx) return false;
    const insideFacingCone = c.ruinWaveAwareness === true || (window.Combat?.targetInsideAttackCone?.(c, target, c.facing || 0) ?? true); // Wave-only awareness; still requires range and line of sight.
    if (!insideFacingCone) return false;
    const now = nowMs(); // Only geometry perception is leased; the cheap range and cone checks above run on every call.
    if (!lease) { lease = { area: c.areaId, targets: new WeakMap() }; sightDecisions.set(c, lease); }
    const cached = lease.targets.get(target); // Alternating viable opponents must not evict each other's sight samples.
    if (cached && cached.targetArea === targetArea && now >= cached.at && now < cached.nextAt) {
      sightGeometryReuses++;
      return cached.visible;
    }
    const visible = window.RangedWeapons?.hasLineOfSight?.(c, target, true) ?? true; // A due perception decision bypasses the inner LOS cache so leases cannot stack.
    sightGeometryChecks++;
    const interval = cached ? SIGHT_DECISION_INTERVAL_MS : 60 + (sightDecisionSerial++ % 5) * 45; // Spread the first refresh, then retain each actor's cadence.
    lease.targets.set(target, { targetArea, at: now, nextAt: now + interval, visible });
    if (visible) {
      lastSeenTargets.set(c, { target, area: c.areaId, targetArea });
      c._enemyLastSeenX = target.x; // Updated only when the target is actually inside range, facing cone, and clear sight.
      c._enemyLastSeenY = target.y; // The search destination must never follow an unseen player's current position.
      c._enemyLastSeenAt = now; // Useful for future diagnostics and bounded stale-target policies.
    }
    return visible;
  }

  function beginEnemySearch(c, target) {
    c.state = 'searching';
    c.targetPlayer = target;
    c._enemySearchT = ENEMY_SEARCH_DURATION_S; // Countdown used by updateEnemySearch before the hostile gives up and returns.
    // Reuse the last position confirmed visible, but only while that sighting belongs to this pursuit.
    // _enemyLastSeen* is never cleared, so a chase forced by something other than sight (a hit from behind or
    // out of the facing cone) would otherwise send the hostile to where it saw the player in an earlier fight.
    const seenAgeMs = nowMs() - (c._enemyLastSeenAt ?? -Infinity);
    const seen = lastSeenTargets.get(c); // Do not reuse a previous opponent or zone.
    const targetArea = window.ActorRegistry?.areaOf?.(target) ?? target?.areaId;
    const elsewhere = c.areaId && targetArea && c.areaId !== targetArea; // Never chase coordinates belonging to another scene.
    const freshSighting = !elsewhere && seen?.target === target && seen.area === c.areaId && seen.targetArea === targetArea && Number.isFinite(c._enemyLastSeenX) && Number.isFinite(c._enemyLastSeenY)
      && seenAgeMs >= 0 && seenAgeMs <= LAST_SEEN_MAX_AGE_MS;
    c._enemySearchLastKnownX = freshSighting ? c._enemyLastSeenX : elsewhere ? c.x : target.x; // Forced chases without a recent sight sample head for the attacker's actual position.
    c._enemySearchLastKnownY = freshSighting ? c._enemyLastSeenY : elsewhere ? c.y : target.y; // Paired with X for the last-known world position.
    c._enemySearchCenterFacing = c.facing || 0; // Sweep origin remembers the heading where sight was lost.
    c._enemySearchOffset = 0; // Signed scan displacement accumulated around the remembered heading.
    const lostSide = angleDiff(
      Math.atan2(c._enemySearchLastKnownY - c.y, c._enemySearchLastKnownX - c.x),
      c.facing || 0,
    );
    c._enemySearchDirection = lostSide >= 0 ? 1 : -1; // Sweep toward the last visible side, never the player's unseen current side.
  }

  function updateEnemySearch(c, dt, target) {
    c._enemySearchT = Math.max(0, (c._enemySearchT || 0) - dt);
    if (enemyCanSeeTarget(c, target, c.def.aggroRangePx)) {
      c.state = 'chase';
      c.targetPlayer = target;
      c._enemySearchLastKnownX = target.x; // Refresh only after legitimate reacquisition.
      c._enemySearchLastKnownY = target.y; // Never follows the player while unseen.
      return c.facing || 0;
    }
    const turnMultiplier = window.Combat?.postAttackTurnMultiplier?.(c) ?? 1; // Search honors the same post-attack recovery slowdown.
    c._enemySearchOffset = (c._enemySearchOffset || 0) + (c._enemySearchDirection || 1) * ENEMY_SEARCH_TURN_RATE_RAD_S * turnMultiplier * dt;
    if (Math.abs(c._enemySearchOffset) >= ENEMY_SEARCH_SWEEP_HALF_RAD) {
      c._enemySearchOffset = window.FormatUtils.clamp(c._enemySearchOffset, -ENEMY_SEARCH_SWEEP_HALF_RAD, ENEMY_SEARCH_SWEEP_HALF_RAD);
      c._enemySearchDirection *= -1;
    }
    c.facing = (c._enemySearchCenterFacing || 0) + c._enemySearchOffset;
    if (c._enemySearchT <= 0) {
      c.state = 'return';
      c.targetPlayer = null;
    }
    return c.facing;
  }

  function enemyAttackAlignment(c, target, dt) {
    return window.Combat?.attackAlignmentStep?.(c, target, dt, {
      turnMultiplier: window.Combat?.postAttackTurnMultiplier?.(c) ?? 1,
    }) || { eligible: true, aligned: true, desiredFacing: Math.atan2(target.y - c.y, target.x - c.x), nextFacing: c.facing || 0 };
  }

  window.EnemySearchAI = Object.freeze({
    debugSnapshot: () => ({ geometryChecks: sightGeometryChecks, geometryReuses: sightGeometryReuses, intervalMs: SIGHT_DECISION_INTERVAL_MS, latestChange: '4 Hz per-target geometry perception; live movement, range and facing' }),
    enemyAttackBusy,
    enemyCanSeeTarget,
    beginEnemySearch,
    updateEnemySearch,
    enemyAttackAlignment,
    ENEMY_SEARCH_DURATION_S,
    LAST_SEEN_MAX_AGE_MS,
    ENEMY_SEARCH_SWEEP_HALF_RAD,
    ENEMY_SEARCH_TURN_RATE_RAD_S,
  });
})();
