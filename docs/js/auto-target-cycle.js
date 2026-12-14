// Lock-on / auto-target cycling order (window.AutoTargetCycle), extracted from game.js's cycleAutoTarget.
//
// Pure: given the live hostile collection (a Set in game.js, any iterable works), the currently selected target, a
// candidate predicate and the camera's screen-right axis, returns the next target to the left or right on screen, or null
// when there is nothing to cycle to. game.js keeps every side effect (manualAutoTarget, cache invalidation).
//
// The previous inline version called hostileObjects.filter/indexOf on a Set, which throws ("hostileObjects.filter is not a
// function") inside gameLoop on every cycle attempt, aborting the rest of that frame (Pixel Probe, 30 Nov 2026).
(function (root) {
  'use strict';
  if (!root || root.AutoTargetCycle) return;

  // hostiles: iterable of { x, y }. isCandidate(c) decides membership (the caller keeps a valid retained lock in it).
  // origin: { x, y } (the player). right: { x, y } screen-right axis on the ground plane. direction: > 0 right, < 0 left.
  function next(hostiles, selected, isCandidate, origin, right, direction) {
    if (!selected || !Number.isFinite(direction) || !direction || !hostiles) return null;
    const candidates = [];
    const order = new Map(); // Stable tie-break by collection order, without an O(n) indexOf per comparison.
    let index = 0;
    for (const c of hostiles) {
      order.set(c, index++);
      if (isCandidate(c)) candidates.push(c);
    }
    if (candidates.length < 2) return null;
    const screenX = c => (c.x - origin.x) * right.x + (c.y - origin.y) * right.y;
    const distance = c => Math.hypot(c.x - origin.x, c.y - origin.y);
    candidates.sort((a, b) => screenX(a) - screenX(b) || distance(a) - distance(b) || order.get(a) - order.get(b));
    const at = candidates.indexOf(selected);
    const target = at < 0 ? candidates[direction > 0 ? 0 : candidates.length - 1]
      : candidates[(at + (direction > 0 ? 1 : -1) + candidates.length) % candidates.length]; // Wrap in either direction.
    return target === selected ? null : target;
  }

  // Controller flicks use angular positions in camera space, not a ground-plane sort.
  // viewPoint(c) returns the live combat center in camera coordinates (camera looks along -Z).
  function viewAngles(point) {
    if (!point || ![point.x, point.y, point.z].every(Number.isFinite)) return null;
    const horizontal = Math.hypot(point.x, point.z); // Camera-local horizontal length, including behind-camera targets.
    if (Math.hypot(horizontal, point.y) < 1e-8) return null;
    return { x: Math.atan2(point.x, -point.z), y: -Math.atan2(point.y, horizontal) }; // Stick Y increases downward.
  }

  function nextDirectional(hostiles, selected, isCandidate, viewPoint, stickX, stickY) {
    if (!hostiles || !selected || !Number.isFinite(stickX) || !Number.isFinite(stickY)) return null;
    const magnitude = Math.hypot(stickX, stickY); // Normalize analog strength out of directional ranking.
    if (magnitude < 1e-8) return null;
    const sx = stickX / magnitude, sy = stickY / magnitude; // Unit stick direction.
    const origin = viewAngles(viewPoint(selected)); // Relative to the existing lock even while the camera is still settling.
    if (!origin) return null;
    let best = null, bestScore = Infinity; // Single pass; no sorting or per-frame work.
    for (const c of hostiles) {
      if (c === selected || !isCandidate(c)) continue;
      const angles = viewAngles(viewPoint(c)); // Real height and depth, not just the actor's map coordinates.
      if (!angles) continue;
      let dx = Math.atan2(Math.sin(angles.x - origin.x), Math.cos(angles.x - origin.x)); // Shortest yaw, including across the rear seam.
      if (Math.abs(Math.abs(dx) - Math.PI) < 1e-8 && sx !== 0) dx = Math.sign(sx) * Math.PI; // Exactly opposite is reachable from either side.
      const dy = angles.y - origin.y; // Signed vertical angular change in the stick's convention.
      const distance = Math.hypot(dx, dy); // Angular travel, not world-space proximity.
      if (distance < 1e-5) continue;
      const alignment = (dx * sx + dy * sy) / distance; // Cosine of error from the requested flick.
      if (alignment < 0.5) continue; // A 60-degree cone prevents perpendicular or opposite-direction jumps.
      const score = 4 * (1 - alignment) + 0.35 * distance / Math.PI; // Direction strongly outweighs travel; equal bearings prefer the nearer angle.
      if (score < bestScore) { bestScore = score; best = c; }
    }
    return best; // No wrap to the opposite direction on a directional flick.
  }

  // Manual vitals focus is presentation only: a narrow acquisition cone and a wider retention cone.
  const HUD_ACQUIRE_RAD = 3 * Math.PI / 180; // New targets must be deliberately aimed at.
  const HUD_RETAIN_RAD = 10 * Math.PI / 180; // Keep the displayed enemy while aim drifts around it.
  const HUD_SWITCH_MARGIN_RAD = 0.75 * Math.PI / 180; // Prevent tiny differences in overlapping acquisition cones from flickering.

  function manualHudTarget(hostiles, selected, ray, isCandidate, aimPoint, isVisible) {
    if (!hostiles || !ray?.origin || !ray?.direction) return null;
    const { origin, direction } = ray;
    const magnitude = Math.hypot(direction.x, direction.y, direction.z); // Accept normalized or unnormalized aim rays.
    if (!(magnitude > 0) || !Number.isFinite(magnitude)) return null;
    function sample(c) {
      const point = aimPoint(c); // Existing body-center resolver uses world-space tile units.
      if (!point) return null;
      const x = point.x - origin.x, y = point.y - origin.y, z = point.z - origin.z;
      const distance = Math.hypot(x, y, z); // Depth is a tie-break only.
      if (!(distance > 0) || !Number.isFinite(distance)) return null;
      const dot = (x * direction.x + y * direction.y + z * direction.z) / (distance * magnitude);
      if (!(dot > 0)) return null; // Never select behind the aim ray.
      return { angle: Math.acos(Math.min(1, dot)), distance };
    }
    const previous = selected && isCandidate(selected) ? sample(selected) : null; // Existing selection must remain live and in range.
    const retained = previous && previous.angle <= HUD_RETAIN_RAD && isVisible(selected);
    let best = null, bestAngle = Infinity, bestDistance = Infinity; // Only acquisition-cone candidates compete with the retained target.
    for (const c of hostiles) {
      if (c === selected || !isCandidate(c)) continue;
      const hit = sample(c);
      if (!hit || hit.angle > HUD_ACQUIRE_RAD || hit.angle > bestAngle ||
          (hit.angle === bestAngle && hit.distance >= bestDistance)) continue;
      if (retained && hit.angle + HUD_SWITCH_MARGIN_RAD >= previous.angle) continue;
      if (!isVisible(c)) continue;
      best = c; bestAngle = hit.angle; bestDistance = hit.distance;
    }
    return best || (retained ? selected : null);
  }

  root.AutoTargetCycle = { next, nextDirectional, manualHudTarget, HUD_ACQUIRE_RAD, HUD_RETAIN_RAD };
})(typeof window !== 'undefined' ? window : globalThis);
