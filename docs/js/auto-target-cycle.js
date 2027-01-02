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

  // Slab intersection with the actual combat body: aiming at its edge must also acquire.
  // Returns the ray entry distance (or Infinity), without allocating vectors or casting against the scene.
  function bodyRayEntry(origin, direction, box) {
    if (!box?.min || !box?.max) return Infinity;
    let near = 0, far = Infinity; // Forward ray only, including a camera inside the body.
    for (const axis of ['x', 'y', 'z']) {
      const start = origin[axis], delta = direction[axis], lo = box.min[axis], hi = box.max[axis];
      if (![start, delta, lo, hi].every(Number.isFinite) || lo > hi) return Infinity;
      if (Math.abs(delta) < 1e-10) {
        if (start < lo || start > hi) return Infinity;
        continue;
      }
      const a = (lo - start) / delta, b = (hi - start) / delta;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if (near > far) return Infinity;
    }
    return near;
  }

  function manualHudTarget(hostiles, selected, ray, isCandidate, aimPoint, isVisible, bodyBox) {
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
      const entry = bodyBox ? bodyRayEntry(origin, direction, bodyBox(c)) : Infinity; // Direct body aim is valid even well away from its center.
      if (!(dot > 0) && !Number.isFinite(entry)) return null; // Never select behind the aim ray.
      return { angle: Number.isFinite(entry) ? 0 : Math.acos(Math.max(-1, Math.min(1, dot))), distance: Number.isFinite(entry) ? entry * magnitude : distance }; // Direct body hits use entry depth.
    }
    const previous = selected && isCandidate(selected) ? sample(selected) : null; // Existing selection must remain live and in range.
    const retained = previous && previous.angle <= HUD_RETAIN_RAD && isVisible(selected);
    let best = null, bestAngle = Infinity, bestDistance = Infinity; // Direct body hits rank by entry depth; near misses rank by angle.
    for (const c of hostiles) {
      if (c === selected || !isCandidate(c)) continue;
      const hit = sample(c);
      if (!hit || hit.angle > HUD_ACQUIRE_RAD || hit.angle > bestAngle ||
          (hit.angle === bestAngle && hit.distance >= bestDistance)) continue;
      if (retained && !(hit.angle === 0 && previous.angle > 0) && hit.angle + HUD_SWITCH_MARGIN_RAD >= previous.angle) continue; // A direct body hit can displace a near miss; overlapping direct hits stay stable.
      if (!isVisible(c)) continue;
      best = c; bestAngle = hit.angle; bestDistance = hit.distance;
    }
    return best || (retained ? selected : null);
  }

  // Momentary breather after the locked creature dies, before game.js may hand the lock to another enemy.
  // game.js keeps the dead creature selected while this holds, and only ticks it outside lunges.
  const KILL_PAUSE_S = 0.6;
  let victim = null, pauseLeftS = 0;
  const killPause = {
    holds(target) { // True while this selected target is dead and its pause is still running.
      if (!target || !(target.health <= 0)) return false;
      if (victim !== target) { victim = target; pauseLeftS = KILL_PAUSE_S; }
      return pauseLeftS > 0;
    },
    tick(dt) { pauseLeftS = Math.max(0, pauseLeftS - Math.max(0, Number(dt) || 0)); },
    pending: () => pauseLeftS > 0,
    seconds: KILL_PAUSE_S,
  };

  // The look stick aims within a lock, so only an abrupt flick switches: out to nearly full tilt and back to rest quickly.
  // Anything slower or held is aiming. Returns the flick's direction on the frame the stick comes back to rest.
  const FLICK = Object.freeze({ restMag: 0.25, peakMag: 0.85, maxMs: 220 });
  let flickStartMs = null, flickPeak = 0, flickX = 0, flickY = 0, flickSpoiled = false;
  function flick(x, y, nowMs, allowed) {
    const magnitude = Math.hypot(x, y);
    if (magnitude < FLICK.restMag) {
      const hit = allowed && !flickSpoiled && flickStartMs !== null && flickPeak >= FLICK.peakMag && nowMs - flickStartMs <= FLICK.maxMs;
      flickStartMs = null; flickPeak = 0; flickSpoiled = false;
      return hit ? { x: flickX, y: flickY } : null;
    }
    if (flickStartMs === null) flickStartMs = nowMs;
    if (!allowed) flickSpoiled = true; // A menu or remapped action owned part of this gesture.
    if (magnitude > flickPeak) { flickPeak = magnitude; flickX = x; flickY = y; }
    return null;
  }

  // Soft assist: the selection drifts to a clearly better opening and the camera only nudges. game.js gathers the
  // facts (distance, bearing, visibility) and applies the result; everything here is arithmetic on those.
  const SOFT = Object.freeze({
    pullStrength: 0.4, // Share of full tracking speed the assist turns the camera with.
    switchMargin: 0.3, // A challenger must score this much better than the current target.
    switchCooldownS: 0.35, // Shortest time between two automatic switches.
    pinS: 2.5, // A flicked/cycled/dragged pick is left alone this long.
    lookYieldS: 0.6, // Camera assist stays off this long after the player turns the camera.
    lookThresholdDeg: 0.05, // Per-frame camera change that counts as the player's own; low, so slow fine aim registers.
    leadMaxRad: 20 * Math.PI / 180, // Furthest the player can hold the reticle off the target (leading a shot or lunge).
    leadDeadZoneRad: Math.PI / 180, // A held lead is followed closely, not loosely.
    yawDeadZoneRad: 10 * Math.PI / 180, pitchDeadZoneRad: 2 * Math.PI / 180,
    bearingWeight: 0.6, // Score per 90 degrees away from camera forward; distance costs 1.0 per full range.
    openingBonus: 0.35, // A floored enemy is worth switching to.
  });
  let clockS = 0, pinnedUntilS = 0, switchAfterS = 0, lookUntilS = 0, assistYawDeg = null, assistPitchDeg = null;
  let inputYawDeg = 0, inputPitchDeg = 0, leadTarget = null, leadYaw = 0, leadPitch = 0, leadHeld = false;
  const soft = {
    CONFIG: SOFT,
    // assistedYawDeg is what the assist itself left last frame; any other movement is the player looking around.
    // Manual pitch counts as looking too: yaw-only yield meant vertical
    // centering input was immediately counteracted by pitch assist, leaving
    // the target stuck above or below center at the dead-zone edge.
    watchLook(yawDeg, pitchDeg, dt) {
      if (dt === undefined) { dt = pitchDeg; pitchDeg = null; } // Legacy two-argument callers.
      clockS += Math.max(0, Math.min(0.1, Number(dt) || 0));
      const yawMoved = assistYawDeg !== null && Math.abs(((yawDeg - assistYawDeg + 540) % 360) - 180) > SOFT.lookThresholdDeg;
      const pitchMoved = pitchDeg !== null && assistPitchDeg !== null && Math.abs(pitchDeg - assistPitchDeg) > SOFT.lookThresholdDeg;
      if (yawMoved || pitchMoved) lookUntilS = clockS + SOFT.lookYieldS;
      inputYawDeg = yawMoved ? ((yawDeg - assistYawDeg + 540) % 360) - 180 : 0;
      inputPitchDeg = pitchMoved ? pitchDeg - assistPitchDeg : 0;
      assistYawDeg = yawDeg;
      if (pitchDeg !== null) assistPitchDeg = pitchDeg;
    },
    // The player's camera input, kept as an offset from the tracked target: the lock follows the target and the
    // player decides how far ahead of it to sit. Looking around never switches or drops the target.
    lead(target) {
      const max = SOFT.leadMaxRad, rad = Math.PI / 180;
      const add = (value, deg) => Math.max(-max, Math.min(max, value + deg * rad));
      if (target !== leadTarget) { leadTarget = target; leadYaw = leadPitch = 0; leadHeld = false; }
      else if (inputYawDeg || inputPitchDeg) {
        leadYaw = add(leadYaw, inputYawDeg);
        leadPitch = add(leadPitch, inputPitchDeg);
        leadHeld = true;
        soft.pin(); // Aiming at this one.
      }
      inputYawDeg = inputPitchDeg = 0;
      return { yaw: leadYaw, pitch: leadPitch, held: leadHeld };
    },
    leadYaw: () => (leadTarget ? leadYaw : 0),
    noteAssist(yawDeg, pitchDeg) { assistYawDeg = yawDeg; if (pitchDeg !== undefined) assistPitchDeg = pitchDeg; },
    looking: () => clockS < lookUntilS,
    pin() { pinnedUntilS = clockS + SOFT.pinS; },
    // Attacking a held pick keeps it held: the countdown restarts once the swing ends.
    extendPin() { if (clockS < pinnedUntilS) pinnedUntilS = clockS + SOFT.pinS; },
    reset() { pinnedUntilS = switchAfterS = lookUntilS = 0; assistYawDeg = assistPitchDeg = leadTarget = null; inputYawDeg = inputPitchDeg = 0; },
    // sample(c) returns { distance01, bearingRad, visible, onScreen, opening, threat, cueTier } or null when c is not a candidate.
    // cueTier (Quick Attack reticle: 0 none, 1 floating, 2 spinning) outranks every other consideration
    // among on-screen enemies. An automatic switch never picks one the player cannot see on screen.
    choose(current, candidates, sample) {
      if (!current || clockS < pinnedUntilS) return current;
      const now = sample(current);
      if (!now) return current;
      const score = s => Math.abs(s.bearingRad) / (Math.PI / 2) * SOFT.bearingWeight + s.distance01 - (s.opening ? SOFT.openingBonus : 0);
      const nowTier = now.visible && now.onScreen ? now.cueTier || 0 : 0;
      const coolingDown = clockS < switchAfterS; // A better reticle may still interrupt: those windows are brief.
      let best = current, bestTier = nowTier;
      let bestScore = now.visible ? score(now) - SOFT.switchMargin : Infinity; // A hidden target yields to any visible one.
      for (const c of candidates) {
        if (c === current) continue;
        const s = sample(c);
        if (!s || !s.visible || !s.onScreen) continue;
        const tier = s.cueTier || 0, value = score(s);
        if (tier < bestTier) continue;
        // Within a tier: respect the cooldown and margin, and never drift from an attacker to passive prey.
        if (tier === bestTier && (coolingDown || (!tier && now.threat && !s.threat) || value >= bestScore)) continue;
        best = c; bestTier = tier; bestScore = value;
      }
      if (best !== current) switchAfterS = clockS + SOFT.switchCooldownS;
      return best;
    },
    deadZone: (errorRad, zoneRad) => Math.sign(errorRad) * Math.max(0, Math.abs(errorRad) - zoneRad),
    // Camera turn toward the target (positive turns right) that avoids pushing an enemy already on screen off it.
    // When the target and the others cannot share the screen the target wins: stopping partway aims at nothing.
    limitYaw(turnRad, otherBearingsRad, halfViewRad) {
      let low = -Math.PI, high = Math.PI;
      for (const bearing of otherBearingsRad) {
        if (!(Math.abs(bearing) <= halfViewRad)) continue;
        low = Math.max(low, bearing - halfViewRad);
        high = Math.min(high, bearing + halfViewRad);
      }
      const limited = Math.max(low, Math.min(high, turnRad));
      return Math.abs(turnRad - limited) <= Math.max(0, halfViewRad - SOFT.yawDeadZoneRad) ? limited : turnRad;
    },
  };

  root.AutoTargetCycle = { flick, soft, killPause, next, nextDirectional, manualHudTarget, HUD_ACQUIRE_RAD, HUD_RETAIN_RAD };
})(typeof window !== 'undefined' ? window : globalThis);
