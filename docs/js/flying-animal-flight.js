// Shared committed aerial movement for Tzatzul, Skeeri, Pingdort and trained bird attacks.
// Native perch coordinates are pixels on X/Y and world tiles on worldY.
// Species own destination choice, hit tests, terrain profiles, and arrival transitions.
(() => {
  'use strict';
  if (window.FlyingAnimalFlight) return;
  const FLAP_START = .15, FLAP_END = .85; // Tzatzul's takeoff/glide/recovery cadence.
  const counts = Object.create(null); // Per-species launch counts for the existing mobile wildlife debug panel.
  const aerialSupports = new WeakMap(); // Actual flight/suspended-hover supports, not ordinary high branches.
  const activeLegs = new WeakMap(); // Latest real flight trajectory for Momentum Breaker; never scans birds.
  const pendingDive = new WeakMap(); // At most one unresolved committed dive per actor.
  function finishAttack(leg, cancelled = false) {
    window.ResourceSystem?.finishAttackOutcome?.(leg?.attackOutcome, cancelled);
  }
  function cancelActorAttack(actor) {
    const leg = pendingDive.get(actor); // Replacing a leg, losing support, or retiring an actor invalidates the old dive.
    if (leg) finishAttack(leg, true);
    pendingDive.delete(actor);
  }
  function resolveAttackContact(leg, callback) {
    const outcome = leg?.attackOutcome;
    const rs = window.ResourceSystem;
    const result = outcome && rs?.withAttackOutcome ? rs.withAttackOutcome(outcome, callback) : callback();
    finishAttack(leg);
    return result;
  }
  function markHover(actor) {
    activeLegs.delete(actor);
    if (actor?.onPerch) aerialSupports.set(actor, actor.onPerch); // Synthetic point support is a hover, not a physical perch.
  }
  function isAirborne(actor) {
    return !!actor?.onPerch && aerialSupports.get(actor) === actor.onPerch && !actor.prone && !actor._denHidden &&
      (actor.tzatzulFlightPose || actor.skeeriFlightPose || actor.pingdortFlightPose) !== 'perched';
  }
  function start(actor, id, from, to, options) {
    const perch = window.PerchSupport;
    if (!perch || !actor || ![from?.x, from?.y, from?.worldY, to?.x, to?.y, to?.worldY].every(Number.isFinite)) return null;
    if (!options || !Number.isFinite(options.unit) || options.unit <= 0 || !Number.isFinite(options.speed) || options.speed <= 0 || !Number.isFinite(options.minDuration) || options.minDuration <= 0 || (options.maxDuration != null && (!Number.isFinite(options.maxDuration) || options.maxDuration < options.minDuration))) return null; // Reject an invalid leg before mutating native support.
    const unit = Math.max(1, options.unit); // Native pixels per world tile.
    const dx = (to.x - from.x) / unit, dz = (to.y - from.y) / unit;
    const dy = to.worldY - from.worldY, horizontal = Math.hypot(dx, dz);
    const spatial = Math.hypot(horizontal, dy), length = Math.max(1e-6, spatial);
    const support = perch.line(id, from, to); // Keep native branch collision, height and knockback ownership.
    if (!support || !perch.attach(actor, support, 0)) return null;
    cancelActorAttack(actor); // Only a successfully acquired new leg supersedes an old one.
    aerialSupports.set(actor, support);
    const travel = options.horizontalTiming ? horizontal : spatial; // Preserve existing species timing, including Tzatzul's horizontal pacing.
    const duration = Math.max(options.minDuration, Math.min(options.maxDuration ?? Infinity, travel / options.speed));
    const heading = { x: dx / length, y: dy / length, z: dz / length }; // Frozen 3D body axis used by swept attacks.
    const poseKey = options.poseKey, pitchKey = options.pitchKey; // Existing visual fields; no renderer or save migration.
    if (horizontal > 1e-6) actor.facing = Math.atan2(dz, dx); // Vertical travel retains the previous valid heading.
    actor[pitchKey] = options.dive ? Math.atan2(dy, horizontal) : 0;
    actor[poseKey] = 'flap';
    counts[poseKey] = (counts[poseKey] || 0) + 1; // Once per committed flight, never in the frame loop.
    const leg = { duration, heading, elapsed: 0, poseKey, pitchKey, support, attackOutcome: options.dive ? window.ResourceSystem?.createAttackOutcome?.(actor) : null };
    leg.velocity = { x: (to.x - from.x) / duration, y: (to.y - from.y) / duration }; // Native horizontal pixels/sec along the exact support.
    activeLegs.set(actor, leg);
    if (leg.attackOutcome) pendingDive.set(actor, leg);
    return leg; // A leg may move only the exact native support that it acquired.
  }
  const stoppedVelocity = Object.freeze({ x: 0, y: 0 }); // Reused for live stationary hover/finished legs.
  function getVelocity(actor) {
    if (!isAirborne(actor)) return null;
    const leg = activeLegs.get(actor); // Exact support identity rejects stale legs after knockback or replacement.
    return leg && leg.support === actor.onPerch && leg.elapsed < leg.duration ? leg.velocity : stoppedVelocity;
  }
  function progress(leg, dt, limit = 1) {
    leg.elapsed = Math.min(leg.duration, leg.elapsed + Math.max(0, Number(dt) || 0));
    return Math.max(0, Math.min(limit, leg.elapsed / leg.duration));
  }
  function move(actor, leg, t) {
    if (actor.onPerch !== leg.support || actor.prone || !(actor.health > 0)) { finishAttack(leg, true); return false; } // Knockback, death or a replacement support revokes the old flight.
    actor.branchT = t;
    if (!window.PerchSupport?.constrain?.(actor)) { finishAttack(leg, true); return false; }
    actor[leg.poseKey] = t < FLAP_START || t > FLAP_END ? 'flap' : 'glide';
    return true;
  }
  window.FlyingAnimalFlight = Object.freeze({ start, progress, move, markHover, isAirborne, getVelocity, finishAttack, cancelActorAttack, resolveAttackContact, debugSnapshot: () => ({ ...counts }) });
})();
