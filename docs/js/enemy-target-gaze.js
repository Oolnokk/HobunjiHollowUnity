// Pure enemy gaze solver + territorial warning display timing.
// Callers own rigs/state; this module allocates nothing in solve/step.
(() => {
  'use strict';
  const MAX_YAW_DEG = 30;
  const MAX_PITCH_DEG = 25;
  const HOP_S = 0.4;
  const SHAKE_S = 0.45;
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  function angleDiff(a, b) {
    let d = a - b;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }
  // out: {yawDeg,pitchDeg} caller scratch. Pitch negative = look up
  // (animal rig convention); humanoid adapter negates as needed.
  function solve(out, bodyYawRad, dx, dy, dzWorld, horizontalWorld, maxYawDeg, maxPitchDeg) {
    const yawLim = Number.isFinite(maxYawDeg) ? Math.abs(maxYawDeg) : MAX_YAW_DEG;
    const pitchLim = Number.isFinite(maxPitchDeg) ? Math.abs(maxPitchDeg) : MAX_PITCH_DEG;
    if (!out || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    const horiz = Math.max(0.15, Number(horizontalWorld) || Math.hypot(dx, dy));
    out.yawDeg = clamp(angleDiff(Math.atan2(dy, dx), Number(bodyYawRad) || 0) * 180 / Math.PI, -yawLim, yawLim);
    out.pitchDeg = clamp(-Math.atan2(Number(dzWorld) || 0, horiz) * 180 / Math.PI, -pitchLim, pitchLim);
    return out;
  }
  function guardsClear(c) {
    return !!c && c.health > 0 && !c.prone && !c._downed && !c.sleeping && !c._sleeping
      && !c.tzatzulCapturedBy && !c._battleTrapHeld && !c._cliffWall && !c._wallTravel
      && !c.onBranch && !c._wagonAboard && !c._maskboundHeadtakerNeckControlled
      && !(c.knockbackT > 0) && !c.dodging && !c._enemyDodge;
  }
  function visible(c, inView, distTiles) {
    if (!c || c._denHidden || c._lodHidden) return false;
    if (Number.isFinite(distTiles) && distTiles <= 3) return true;
    return inView !== false;
  }
  // Territorial hop/shake: state on creature, presentation only.
  function startWarningDisplay(c, nowS) {
    if (!c || c.creatureKey === 'honeyfuzzle' || c.herdKey) return false;
    c._warningDisplay = { startS: Number(nowS) || 0 };
    return true;
  }
  function cancelWarningDisplay(c) { if (c) c._warningDisplay = null; }
  // Writes out {hopY (world units), shakeDeg}; returns active.
  function stepWarningDisplay(c, out, nowS, modelHeight) {
    const s = c?._warningDisplay;
    if (!s || !out) return false;
    const t = (Number(nowS) || 0) - s.startS;
    if (t < 0 || t > SHAKE_S || !guardsClear(c)) { c._warningDisplay = null; out.hopY = 0; out.shakeDeg = 0; return false; }
    const h = Math.max(0.5, Number(modelHeight) || 1.5);
    out.hopY = t < HOP_S ? Math.sin(Math.PI * t / HOP_S) * 0.08 * h : 0;
    out.shakeDeg = Math.sin(t * 55) * 7 * (1 - t / SHAKE_S);
    return true;
  }
  window.EnemyTargetGaze = { solve, guardsClear, visible, startWarningDisplay, cancelWarningDisplay, stepWarningDisplay, MAX_YAW_DEG, MAX_PITCH_DEG, HOP_S, SHAKE_S };
})();
