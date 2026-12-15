// Ranged held-weapon camera deadzone (window.RangedHeldViewDeadzone).
//
// A ready crossbow/scatterbow points at the reticle, and from the shoulder camera that is almost exactly
// along the view ray: its flat top-down PNG card is then seen end-on as a sliver. Pointing *nearly* along
// the view is fine; pointing *straight* along it is not. When the card's long axis (holder local +Z) comes
// within minDeg of the camera ray through the trigger-hand grip, the holder is tilted, about that grip, just
// far enough to leave the cone. The tilt moves the long axis toward the card's face normal, choosing the side
// the weapon is already leaning to (the smallest tilt; the card is double-sided and the art symmetric, so
// whichever face ends up toward the camera reads the same), so it also shows more of the card.
//
// View-only: the shot direction comes from the aim solution (RangedWeapons.playerAimSolution), not from
// this orientation; the release still samples the holder position, which stays put at the grip pivot.
// Called once per frame from game.js updateToolMesh's 'ranged' branch, after the pose is composed.
(function () {
  'use strict';

  const DEFAULT_MIN_DEG = 15;
  let THREE = null;
  let minDeg = DEFAULT_MIN_DEG;
  let enabled = true;
  let S = null; // Scratch, allocated once THREE is known.
  let lastSide = 1; // Tilt side kept while the axis passes straight through the view ray (no flip-flop).
  const debug = { applied: false, angleDeg: null, tiltDeg: 0, facingBefore: null, facingAfter: null };

  function scratch() {
    if (S || !THREE) return S;
    S = {
      pivot: new THREE.Vector3(), view: new THREE.Vector3(), toCam: new THREE.Vector3(),
      axis: new THREE.Vector3(), normal: new THREE.Vector3(), side: new THREE.Vector3(),
      from: new THREE.Vector3(), to: new THREE.Vector3(), n2: new THREE.Vector3(), offset: new THREE.Vector3(),
      q: new THREE.Quaternion(),
    };
    return S;
  }

  // holder: a scene-level Object3D (parent world transform = identity, as toolHolder is).
  // gripLocal: the trigger-hand grip in holder-local units, or null to pivot on the holder origin.
  function apply(holder, camera, gripLocal = null) {
    debug.applied = false; debug.tiltDeg = 0;
    if (!enabled || !holder || !camera || !scratch()) return false;
    const s = S;
    holder.updateMatrix();
    holder.matrixWorld.copy(holder.matrix);
    if (gripLocal) s.pivot.copy(gripLocal).applyMatrix4(holder.matrixWorld);
    else s.pivot.copy(holder.position);
    s.view.copy(holder.position).sub(camera.getWorldPosition(s.toCam)); // Ray through the card's centre: what the eye sees end-on.
    const dist = s.view.length();
    if (!(dist > 1e-6)) return false;
    s.view.multiplyScalar(1 / dist);
    s.toCam.copy(s.view).negate();
    s.axis.set(0, 0, 1).applyQuaternion(holder.quaternion);
    s.normal.set(0, 1, 0).applyQuaternion(holder.quaternion);
    const av = s.axis.dot(s.view);
    const cosMin = Math.cos(minDeg * Math.PI / 180);
    debug.angleDeg = Math.acos(Math.min(1, Math.abs(av))) * 180 / Math.PI;
    debug.facingBefore = s.normal.dot(s.toCam);
    if (Math.abs(av) <= cosMin) return false; // Already outside the cone: the authored/aimed pose stands.

    // Tilt within the plane of the view ray and the card normal (normal's part perpendicular to the view).
    s.side.copy(s.normal).addScaledVector(s.view, -s.normal.dot(s.view));
    if (s.side.lengthSq() < 1e-8) return false; // Card faces the camera squarely: nothing is end-on.
    s.side.normalize();
    const as = s.axis.dot(s.side);
    const rho = Math.hypot(av, as); // Length of the axis inside that plane; the out-of-plane part is kept.
    if (!(rho > cosMin)) return false;
    const targetV = Math.sign(av) * cosMin;
    const targetS = Math.sqrt(Math.max(0, rho * rho - targetV * targetV));
    if (Math.abs(as) > 0.02 * rho) lastSide = Math.sign(as);
    s.from.copy(s.view).multiplyScalar(av).addScaledVector(s.side, as).normalize();
    s.to.copy(s.view).multiplyScalar(targetV).addScaledVector(s.side, lastSide * targetS).normalize();
    s.q.setFromUnitVectors(s.from, s.to);
    s.offset.copy(holder.position).sub(s.pivot).applyQuaternion(s.q);
    holder.position.copy(s.pivot).add(s.offset);
    holder.quaternion.premultiply(s.q);
    debug.applied = true;
    debug.tiltDeg = 2 * Math.acos(Math.min(1, Math.abs(s.q.w))) * 180 / Math.PI;
    debug.facingAfter = s.n2.copy(s.normal).applyQuaternion(s.q).dot(s.toCam);
    return true;
  }

  window.RangedHeldViewDeadzone = Object.freeze({
    init(deps) { THREE = deps?.THREE || THREE; return !!THREE; },
    apply,
    configure(opts = {}) {
      if (opts.enabled !== undefined) enabled = opts.enabled !== false;
      if (Number.isFinite(Number(opts.minDeg))) minDeg = Math.max(0, Math.min(60, Number(opts.minDeg)));
      return { enabled, minDeg };
    },
    getDebug: () => ({ enabled, minDeg, ...debug }),
  });
})();
