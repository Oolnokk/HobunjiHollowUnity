// RopeCore — the single source of truth for how a rope swings and how a rider leaves it.
//
// This shares the original Random Test Ruin pendulum arithmetic
// (js/dev-random-ruin-simple-puzzles.js), with held adjustment now easing toward vertical and
// clearing swing momentum. Generated, furniture, shaft and burden ropes use the same core.
// Hosts still own the player, collisions, meshes and input; this module owns the numbers.
//
// A rope is a plain object:
//   { anchor:{x,y,z}, yaw, length, maxLength, angle, omega, braking, bob, lastSafeBob, collisionStops }
// `yaw` is the horizontal direction of the swing plane; `angle` (radians, signed) is the displacement
// along it (0 = hanging straight down); `omega` its angular velocity.
//
// Collision is injected: `blocked(from, to)` returns truthy when the swept path from one bob
// position to the next is obstructed. When it is, the step is undone and the swing bounces back.
//
// Pure data/math; runs under node and in the browser.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RopeCore = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const C = Object.freeze({
    GRAVITY: 8.2,           // ROPE_GRAVITY
    PUMP: 0.45,             // ROPE_PUMP: pumping only adds swing in the direction of travel
    MAX_ANGLE: 1.28,        // ROPE_MAX_ANGLE
    MIN_LENGTH: 1.65,       // ROPE_MIN_LENGTH
    GRAB_RADIUS: 0.8,       // ROPE_GRAB_RADIUS
    BODY_RADIUS: 0.045,     // ROPE_BODY_RADIUS: visible rope thickness
    COLLISION_RADIUS: 0.24, // ROPE_COLLISION_RADIUS: rider-sized clearance for sweeps
    AIR_CATCH_RADIUS: 0.45, // ROPE_AIR_CATCH_RADIUS
    RELEASE_KICK: 0.55,     // upward kick added when a rider lets go
    IDLE_DAMPING: 0.28,     // unoccupied rope settles
    ATTACHED_DAMPING: 0.16, // occupied rope loses less
    BRAKE_DAMPING: 9,       // exponential straighten-to-vertical rate (per second) while adjusting; momentum is cleared
    BRAKE_YAW_RATE: 1.6,    // side input rotates the swing plane while braking
    BRAKE_LENGTH_RATE: 0.9, // forward/back input shortens/lengthens while braking
    STEER_TURN_RATE: 1.5,  // Maximum continuous yaw change in radians/second while swinging; no instant axis snap.
    STEER_EASE: 4.0,       // Response of the swing plane to world-space movement intent, slowed near the target.
    STEER_APEX_LIMIT: Math.PI / 6, // At most 30 degrees of accepted turning per half-swing.
    STEER_APEX_WINDOW: 0.85, // Near-apex gate: angular speed relative to the local pendulum's angle and frequency.
    LIMIT_BOUNCE: 0.72,     // omega kept after reaching MAX_ANGLE
    BLOCK_BOUNCE: -0.18,    // omega kept (reversed) after hitting something
  });

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const clonePoint = p => ({ x: p.x, y: p.y, z: p.z });

  function bobAt(rope, angle = rope.angle) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw), horizontal = Math.sin(angle) * rope.length;
    return { x: rope.anchor.x + dirX * horizontal, z: rope.anchor.z + dirZ * horizontal, y: rope.anchor.y - Math.cos(angle) * rope.length };
  }

  // Movement intent relative to the swing plane. input: { strength, x, z } already camera-resolved
  // (x/z are the published movement vector); with `velocityFallback` ({ vx, vz }, world units/s) the
  // approach momentum is used on the one frame an auto-grab happens before input is published.
  function intent(rope, input = {}, velocityFallback = null, includeSteering = false) {
    const strength = clamp(Number(input.strength) || 0, 0, 1);
    const rawX = Number(input.x) || 0, rawZ = Number(input.z) || 0, rawLength = Math.hypot(rawX, rawZ);
    let ix = rawLength > 0.001 ? rawX / rawLength * strength : 0;
    let iz = rawLength > 0.001 ? rawZ / rawLength * strength : 0;
    if (velocityFallback && strength <= 0.001) {
      const vx = Number(velocityFallback.vx) || 0, vz = Number(velocityFallback.vz) || 0, speed = Math.hypot(vx, vz);
      if (speed > 0.001) { ix = vx / Math.max(3, speed); iz = vz / Math.max(3, speed); }
    }
    const dx = Math.cos(rope.yaw), dz = Math.sin(rope.yaw), sx = -dz, sz = dx;
    const movement = { forward: clamp(ix * dx + iz * dz, -1, 1), side: clamp(ix * sx + iz * sz, -1, 1), strength: Math.min(1, Math.hypot(ix, iz)) };
    if (includeSteering) { movement.steerX = ix; movement.steerZ = iz; } // Only rider controllers opt in; reference/predictor callers retain the old intent shape.
    return movement;
  }

  // Shared physical swing stop, including the still-moving empty rope after release.
  function limitSwing(rope) {
    if (Math.abs(rope.angle) > C.MAX_ANGLE) {
      rope.angle = Math.sign(rope.angle) * C.MAX_ANGLE;
      rope.omega *= C.LIMIT_BOUNCE;
    }
  }

  // One step of a riderless rope. Burdens occupy the rider slot and use occupied physics.
  const noPump = Object.freeze({ forward: 0, side: 0 }); // Payload motion is driven by strikes, not controls.
  function stepIdle(rope, dt, blocked) {
    if (rope.burden) return stepBurden(rope, dt, blocked);
    const priorAngle = rope.angle;
    rope.steerYawRate = 0; // The rider's lateral turning velocity cannot persist once the rope swings empty.
    rope.omega += (-C.GRAVITY / Math.max(0.4, rope.length)) * Math.sin(rope.angle) * dt;
    rope.omega *= Math.exp(-C.IDLE_DAMPING * dt);
    rope.angle += rope.omega * dt;
    limitSwing(rope); // A hard release cannot flip a short empty rope through its ceiling.
    const candidate = bobAt(rope), from = rope.lastSafeBob || bobAt(rope, priorAngle);
    if (blocked?.(from, candidate, rope)) { rope.angle = priorAngle; rope.omega *= C.BLOCK_BOUNCE; rope.collisionStops = (rope.collisionStops || 0) + 1; }
    return (rope.bob = bobAt(rope));
  }

  // A pendulum plane has no forward-facing end. Opposite stick vectors request the
  // same plane; they only change the sign of pumping. At an exact right angle use
  // the same tie direction for both stick signs.
  function axisTurn(yaw, target) {
    const half = Math.PI / 2; // Wrap the difference modulo pi, not 2*pi.
    const delta = ((target - yaw + half) % Math.PI + Math.PI) % Math.PI - half;
    return Math.abs(delta + half) < 1e-10 ? half : delta;
  }

  // One step of a rope someone is hanging on. `intent` from intent(). Returns { bob, blocked }.
  function stepAttached(rope, move, dt, blocked) {
    const priorAngle = rope.angle, priorYaw = rope.yaw, priorLength = rope.length;
    rope.steerYawRate = 0; // Reset each step; only accepted rider steering contributes lateral release velocity.
    let apexSide = rope.steerApexSide || 0, apexUsed = rope.steerApexUsed || 0; // Commit turning budget only with a collision-safe pose.
    if (rope.braking) {
      apexSide = 0; apexUsed = 0; // Adjust is a distinct, deliberate stationary alignment control.
      rope.omega = 0; // Holding Adjust cancels existing swing momentum instead of merely slowing it.
      rope.angle *= Math.exp(-C.BRAKE_DAMPING * dt); // Frame-rate-independent lerp back to a vertical rope.
      if (Math.abs(rope.angle) < 0.001) rope.angle = 0; // Finish precisely straight; no residual gravity when released.
      rope.yaw = Number.isFinite(move.cameraYaw) ? move.cameraYaw : rope.yaw + move.side * C.BRAKE_YAW_RATE * dt; // Collision-checked camera bearing.
      rope.length = clamp(rope.length - move.forward * C.BRAKE_LENGTH_RATE * dt, Math.min(C.MIN_LENGTH, rope.maxLength), rope.maxLength);
    } else {
      const ix = Number(move.steerX), iz = Number(move.steerZ);
      const steeringStrength = Number.isFinite(ix) && Number.isFinite(iz) ? Math.min(1, Math.hypot(ix, iz)) : 0;
      const atRest = Math.abs(rope.angle) < 0.001 && Math.abs(rope.omega) < 0.001; // A stationary vertical rope has no visible swing plane.
      const side = Math.sign(rope.angle); // Reset on crossing center even if the stick was neutral.
      if (atRest) { apexSide = 0; apexUsed = 0; }
      else if (side && side !== apexSide) { apexSide = side; apexUsed = 0; }
      let pump = move.forward; // Predictors and non-steering clients still provide signed, plane-relative input.
      if (steeringStrength > 0.08 && dt > 0) {
        const turn = axisTurn(rope.yaw, Math.atan2(iz, ix)); // Published input already uses the camera-relative movement transform.
        if (atRest) {
          rope.yaw += turn; // Choose the initial plane without rotating an existing arc or injecting lateral momentum.
        } else {
          const height = Math.abs(rope.angle);
          const frequency = Math.sqrt(C.GRAVITY / Math.max(0.4, rope.length)); // Natural angular frequency for this rope length.
          const apexSpeed = frequency * height * C.STEER_APEX_WINDOW; // Little or no motion through the fast center of each arc.
          const weight = height >= C.MAX_ANGLE - 1e-6 ? 1 : apexSpeed > 0 && height > .001 ? clamp(1 - Math.abs(rope.omega) / apexSpeed, 0, 1) : 0;
          const maxTurn = Math.min(Math.max(0, C.STEER_APEX_LIMIT - apexUsed), C.STEER_TURN_RATE * dt * steeringStrength * weight);
          const yawStep = clamp(turn * (1 - Math.exp(-C.STEER_EASE * dt)), -maxTurn, maxTurn);
          rope.yaw += yawStep;
          apexUsed += Math.abs(yawStep);
          rope.steerYawRate = yawStep / dt; // The actual limited turn contributes its tangent on release.
        }
        pump = clamp(ix * Math.cos(rope.yaw) + iz * Math.sin(rope.yaw), -1, 1); // Reproject the signed pump onto the accepted candidate plane.
      }
      if (pump * rope.omega > 0 || (atRest && Math.abs(pump) > 0.001)) {
        rope.omega += pump * C.PUMP * dt; // At rest, input starts a swing; otherwise it pumps only along existing travel.
      }
      rope.omega += (-C.GRAVITY / Math.max(0.4, rope.length)) * Math.sin(rope.angle) * dt;
      rope.omega *= Math.exp(-C.ATTACHED_DAMPING * dt);
      rope.angle += rope.omega * dt;
      limitSwing(rope);
    }
    const candidate = bobAt(rope), from = rope.lastSafeBob || bobAt({ ...rope, angle: priorAngle, yaw: priorYaw, length: priorLength });
    const isBlocked = !!blocked?.(from, candidate, rope);
    if (isBlocked) { rope.angle = priorAngle; rope.yaw = priorYaw; rope.length = priorLength; rope.steerYawRate = 0; rope.omega *= C.BLOCK_BOUNCE; rope.collisionStops = (rope.collisionStops || 0) + 1; }
    else { rope.steerApexSide = apexSide; rope.steerApexUsed = apexUsed; } // A blocked turn never consumes apex steering allowance.
    return { bob: (rope.bob = bobAt(rope)), blocked: isBlocked };
  }

  // Occupied pendulum without a rider's control input. The predictor uses this too.
  function stepBurden(rope, dt, blocked) {
    rope.braking = false;
    return stepAttached(rope, noPump, dt, blocked).bob;
  }

  // Automatic release decision shared by runtime and launch prediction.
  function burdenReleaseMode(rope) {
    const outward = rope.outSign * rope.omega; // Signed angular velocity toward the struck side.
    if (outward > 0 && rope.outSign * rope.angle >= rope.detachAngleRad) return 'launch';
    if (rope.prevOut > 0 && outward <= 0) return 'drop';
    rope.prevOut = outward;
    return null;
  }

  // A rope has exactly one occupant: either a rider or a single payload.
  const isFree = rope => !!rope && !rope.disposed && !rope.attached && !rope.burden;

  // Where and how fast a rider leaves the rope: tangent velocity along the swing plane plus the release kick.
  function releaseFlight(rope, bob = bobAt(rope), kick = C.RELEASE_KICK) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw);
    const tangentSpeed = Math.cos(rope.angle) * rope.length * rope.omega;
    const verticalSpeed = Math.sin(rope.angle) * rope.length * rope.omega;
    const sidewaysSpeed = Math.sin(rope.angle) * rope.length * (Number(rope.steerYawRate) || 0); // Preserve the smooth sideways arc when letting go while turning.
    return { x: bob.x, y: bob.y, z: bob.z,
      vx: dirX * tangentSpeed - dirZ * sidewaysSpeed,
      vz: dirZ * tangentSpeed + dirX * sidewaysSpeed, vy: verticalSpeed + kick };
  }

  // A natural or collision-forced apex drop releases as soon as outward motion
  // stops. Do not turn the next integration step's inward velocity into a
  // backward projectile. The rope itself retains its continuing momentum.
  function burdenReleaseFlight(rope, mode, bob = rope.bob || bobAt(rope), kick = C.RELEASE_KICK) {
    return releaseFlight(mode === 'drop' ? { ...rope, omega: 0, steerYawRate: 0 } : rope, bob, kick);
  }

  // One geometric airborne catch rule shared by ruins and outdoor ropes. Shaft routes
  // restrict catching to their visible end so their fixed-length launch geometry remains intact.
  function catchesAirborne(rope, point, { endOnly = false } = {}) {
    if (!isFree(rope) || !rope.anchor || !point) return false;
    const bob = rope.bob || bobAt(rope);
    if (endOnly) return Math.hypot(point.x - bob.x, point.y - bob.y, point.z - bob.z) <= C.AIR_CATCH_RADIUS;
    const a = rope.anchor, dx = bob.x - a.x, dy = bob.y - a.y, dz = bob.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (len2 < 1e-6) return false;
    const t = clamp(((point.x - a.x) * dx + (point.y - a.y) * dy + (point.z - a.z) * dz) / len2, 0, 1);
    if (t * Math.sqrt(len2) < Math.min(C.MIN_LENGTH, rope.length) - 0.05) return false; // Short authored ropes still have a reachable end.
    return Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t, point.z - a.z - dz * t) <= C.AIR_CATCH_RADIUS;
  }

  // A flyer at f ({x,y,z,vx,vy,vz}) takes hold of the rope where they are, their velocity turned into swing.
  function catchFromFlight(rope, f) {
    if (!isFree(rope)) return null;
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw);
    const horizontal = (f.x - rope.anchor.x) * dirX + (f.z - rope.anchor.z) * dirZ, drop = Math.max(0.05, rope.anchor.y - f.y);
    rope.length = clamp(Math.hypot(horizontal, drop), Math.min(C.MIN_LENGTH, rope.maxLength), rope.maxLength);
    rope.angle = Math.max(-C.MAX_ANGLE, Math.min(C.MAX_ANGLE, Math.atan2(horizontal, drop)));
    const along = f.vx * dirX + f.vz * dirZ;
    rope.omega = (along * Math.cos(rope.angle) + f.vy * Math.sin(rope.angle)) / rope.length;
    rope.braking = false;
    rope.steerYawRate = 0; // Auto-catching a rope starts with inherited swing velocity, never stale steering velocity.
    rope.steerApexSide = 0; rope.steerApexUsed = 0;
    return rope;
  }

  // Smallest swing amplitude (radians) whose forward release reaches `reaches(point)`; used to validate layouts.
  // `simulateFlight(start)` is the host's own flight test (collision, landing), returning true on success.
  function reachAmplitude(rope, simulateFlight, { maxAmp = 1.2, minAmp = 0.6 } = {}) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw), L = rope.length;
    for (let amp = minAmp; amp <= maxAmp + 1e-6; amp += 0.05) {
      for (let i = 0; i <= 10; i++) {
        const theta = amp * (0.15 + 0.85 * i / 10);
        const omega = Math.sqrt(Math.max(0, 2 * (C.GRAVITY / L) * (Math.cos(theta) - Math.cos(amp))));
        const tangent = Math.cos(theta) * L * omega;
        const start = { x: rope.anchor.x + dirX * Math.sin(theta) * L, z: rope.anchor.z + dirZ * Math.sin(theta) * L, y: rope.anchor.y - Math.cos(theta) * L, vx: dirX * tangent, vz: dirZ * tangent, vy: Math.sin(theta) * L * omega + C.RELEASE_KICK };
        if (simulateFlight(start)) return +amp.toFixed(2);
      }
    }
    return null;
  }

  // A fresh rope object in the shared shape.
  function create({ anchor, yaw = 0, length = 3, maxLength = length, angle = 0 } = {}) {
    const L = Math.max(0.4, Number(length) || 3);
    return { anchor: { x: Number(anchor?.x) || 0, y: Number(anchor?.y) || 0, z: Number(anchor?.z) || 0 }, yaw: Number(yaw) || 0, length: L, maxLength: Math.max(L, Number(maxLength) || L),
      angle: Number(angle) || 0, omega: 0, braking: false, steerYawRate: 0, steerApexSide: 0, steerApexUsed: 0, bob: null, lastSafeBob: null, collisionStops: 0 };
  }

  return Object.freeze({ C, ...C, bobAt, catchesAirborne, intent, stepIdle, stepAttached, releaseFlight, catchFromFlight, isFree, stepBurden, burdenReleaseMode, burdenReleaseFlight, reachAmplitude, create, clonePoint });
});
