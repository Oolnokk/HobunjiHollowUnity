// Shared committed aerial movement for Tzatzul, Skeeri, Pingdort and trained bird attacks.
// Native perch coordinates are pixels on X/Y and world tiles on worldY.
// Species own destination choice, hit tests, terrain profiles, and arrival transitions.
(() => {
  'use strict';
  if (window.FlyingAnimalFlight) return;
  const FLAP_START = .15, FLAP_END = .85; // Tzatzul's takeoff/glide/recovery cadence.
  const counts = Object.create(null); // Per-species launch counts for the existing mobile wildlife debug panel.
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
    const travel = options.horizontalTiming ? horizontal : spatial; // Preserve existing species timing, including Tzatzul's horizontal pacing.
    const duration = Math.max(options.minDuration, Math.min(options.maxDuration ?? Infinity, travel / options.speed));
    const heading = { x: dx / length, y: dy / length, z: dz / length }; // Frozen 3D body axis used by swept attacks.
    const poseKey = options.poseKey, pitchKey = options.pitchKey; // Existing visual fields; no renderer or save migration.
    if (horizontal > 1e-6) actor.facing = Math.atan2(dz, dx); // Vertical travel retains the previous valid heading.
    actor[pitchKey] = options.dive ? Math.atan2(dy, horizontal) : 0;
    actor[poseKey] = 'flap';
    counts[poseKey] = (counts[poseKey] || 0) + 1; // Once per committed flight, never in the frame loop.
    return { duration, heading, elapsed: 0, poseKey, pitchKey, support }; // A leg may move only the exact native support that it acquired.
  }
  function progress(leg, dt, limit = 1) {
    leg.elapsed = Math.min(leg.duration, leg.elapsed + Math.max(0, Number(dt) || 0));
    return Math.max(0, Math.min(limit, leg.elapsed / leg.duration));
  }
  function move(actor, leg, t) {
    if (actor.onPerch !== leg.support || actor.prone || !(actor.health > 0)) return false; // Knockback, death or a replacement support revokes the old flight.
    actor.branchT = t;
    if (!window.PerchSupport?.constrain?.(actor)) return false;
    actor[leg.poseKey] = t < FLAP_START || t > FLAP_END ? 'flap' : 'glide';
    return true;
  }
  window.FlyingAnimalFlight = Object.freeze({ start, progress, move, debugSnapshot: () => ({ ...counts }) });
})();
