// Ranged held-weapon camera deadzone (window.RangedHeldViewDeadzone).
//
// A ready crossbow/scatterbow should not point straight down the camera ray.
// The authored reticle orbit owns weapon elevation: the view correction must
// never pitch the muzzle up/down or flip its pitch as it crosses that ray.
// Use a bounded world-up rotation about the trigger grip instead. At steep
// elevations, prefer a smaller visual correction over turning the bow sideways.
// Called once per frame from game.js updateToolMesh's 'ranged' branch.
(function () {
  'use strict';

  const DEFAULT_MIN_DEG = 15;
  const MAX_YAW_RAD = Math.PI / 6; // Limits cosmetic departure from the aiming bearing.
  const RAD_TO_DEG = 180 / Math.PI;
  let THREE = null;
  let minDeg = DEFAULT_MIN_DEG;
  let cosMin = Math.cos(minDeg / RAD_TO_DEG); // Cached for the per-frame cone comparison.
  let enabled = true;
  let S = null; // Scratch, allocated once THREE is known.
  let lastSide = 1; // Retains the previous yaw side at an ambiguous straight-on bearing.
  const debug = { applied: false, angleDeg: null, tiltDeg: 0, yawDeg: 0, pitchBeforeDeg: null, pitchAfterDeg: null, facingBefore: null, facingAfter: null, reason: null };

  function scratch() {
    if (S || !THREE) return S;
    S = {
      pivot: new THREE.Vector3(), view: new THREE.Vector3(), toCam: new THREE.Vector3(),
      axis: new THREE.Vector3(), normal: new THREE.Vector3(), n2: new THREE.Vector3(),
      offset: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0),
      q: new THREE.Quaternion(),
    };
    return S;
  }

  // holder: scene-level Object3D (parent world transform = identity).
  // gripLocal: trigger-hand grip in holder-local units, or null for the origin.
  function apply(holder, camera, gripLocal = null) {
    debug.applied = false; debug.tiltDeg = 0; debug.yawDeg = 0;
    debug.angleDeg = debug.pitchBeforeDeg = debug.pitchAfterDeg = debug.facingBefore = debug.facingAfter = null;
    debug.reason = 'disabled-or-unavailable';
    if (!enabled || !holder || !camera || !scratch()) return false;
    const s = S;
    holder.updateMatrix();
    holder.matrixWorld.copy(holder.matrix);
    if (gripLocal) s.pivot.copy(gripLocal).applyMatrix4(holder.matrixWorld);
    else s.pivot.copy(holder.position);
    s.view.copy(holder.position).sub(camera.getWorldPosition(s.toCam));
    const dist = s.view.length();
    if (!(dist > 1e-6)) { debug.reason = 'coincident-camera'; return false; }
    s.view.multiplyScalar(1 / dist);
    s.toCam.copy(s.view).negate();
    s.axis.set(0, 0, 1).applyQuaternion(holder.quaternion);
    s.normal.set(0, 1, 0).applyQuaternion(holder.quaternion);
    const av = s.axis.dot(s.view);
    debug.angleDeg = Math.acos(Math.min(1, Math.abs(av))) * RAD_TO_DEG;
    debug.pitchBeforeDeg = debug.pitchAfterDeg = Math.asin(Math.max(-1, Math.min(1, s.axis.y))) * RAD_TO_DEG;
    debug.facingBefore = debug.facingAfter = s.normal.dot(s.toCam);
    if (Math.abs(av) <= cosMin) { debug.reason = 'outside-cone'; return false; }

    // Treat either end of the view ray identically. With yaw alone,
    // dot(axis, view) = axis.y * view.y + horizontalLengths * cos(deltaYaw).
    // Solve for the nearest cone edge at the SAME world elevation.
    const sign = av < 0 ? -1 : 1;
    const horizontalLengths = Math.hypot(s.axis.x, s.axis.z) * Math.hypot(s.view.x, s.view.z);
    if (!(horizontalLengths > 1e-8)) { debug.reason = 'vertical-axis'; return false; }
    const targetCos = (cosMin - s.axis.y * s.view.y * sign) / horizontalLengths;
    const currentYaw = Math.atan2(sign * (s.view.z * s.axis.x - s.view.x * s.axis.z),
      sign * (s.view.x * s.axis.x + s.view.z * s.axis.z));
    if (Math.abs(currentYaw) > 0.02) lastSide = Math.sign(currentYaw);
    const targetYaw = lastSide * Math.acos(Math.max(-1, Math.min(1, targetCos)));
    const delta = Math.max(-MAX_YAW_RAD, Math.min(MAX_YAW_RAD, targetYaw - currentYaw));
    if (Math.abs(delta) < 1e-8) { debug.reason = 'no-yaw-correction'; return false; }
    s.q.setFromAxisAngle(s.up, delta);
    s.offset.copy(holder.position).sub(s.pivot).applyQuaternion(s.q);
    holder.position.copy(s.pivot).add(s.offset);
    holder.quaternion.premultiply(s.q);
    debug.applied = true;
    debug.yawDeg = delta * RAD_TO_DEG;
    debug.tiltDeg = Math.abs(debug.yawDeg); // Preserve the existing diagnostic's correction magnitude.
    debug.pitchAfterDeg = Math.asin(Math.max(-1, Math.min(1, s.n2.copy(s.axis).applyQuaternion(s.q).y))) * RAD_TO_DEG;
    debug.facingAfter = s.n2.copy(s.normal).applyQuaternion(s.q).dot(s.toCam);
    debug.reason = Math.abs(targetYaw - currentYaw) > MAX_YAW_RAD ? 'yaw-limited' : 'yaw-corrected';
    return true;
  }

  window.RangedHeldViewDeadzone = Object.freeze({
    init(deps) { THREE = deps?.THREE || THREE; return !!THREE; },
    apply,
    configure(opts = {}) {
      if (opts.enabled !== undefined) enabled = opts.enabled !== false;
      if (Number.isFinite(Number(opts.minDeg))) {
        minDeg = Math.max(0, Math.min(60, Number(opts.minDeg)));
        cosMin = Math.cos(minDeg / RAD_TO_DEG);
      }
      return { enabled, minDeg };
    },
    getDebug: () => ({ enabled, minDeg, ...debug }),
  });
})();
