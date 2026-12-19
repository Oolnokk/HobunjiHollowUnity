// Elbow joint limits + automatic elbow placement (window.ArmElbowLimits).
//
// Poses author a hand (wrist) position; most of them never author an elbow. Instead of aiming such a
// hand straight at the shoulder, the hand aims at an elbow computed here from a two-bone arm with real
// elbow limits, so every pose gets an anatomically plausible elbow for the hand to target:
//
//   * FLEXION   0..~150 deg. The elbow hinges one way only (no hyperextension), so a hand at full reach is
//               a straight arm and a hand pulled toward the shoulder bends at most FLEXION_MAX. The two
//               bone lengths + those limits fix the nearest/farthest wrist-to-shoulder distances.
//   * SWIVEL    The elbow orbits the shoulder->wrist line. It prefers to hang down/back/slightly out
//               (the "pole") and may only be rotated away from that by +/-SWIVEL_MAX, by an optional hint
//               direction (e.g. where the hand's palm faces), so the elbow never flips through the torso.
//
// Everything is plain {x,y,z} math in whatever local space the caller's shoulder/wrist share (the hand
// rig's socket-parent space), so it is testable without three.js. The attach-time owner is
// procedural-hand-shoulder-aim.js (resolveElbowInParent); editor-authored elbows still win there.
(function (global) {
  'use strict';

  const DEG = Math.PI / 180;
  const LIMITS = Object.freeze({
    flexionMin: 0,            // radians; 0 = straight arm, no hyperextension.
    flexionMax: 150 * DEG,    // Adult elbow flexion.
    swivelMax: 80 * DEG,      // How far the elbow may be rotated about the shoulder-wrist line from its pole.
    upperShare: 0.52,         // Shoulder->elbow share of the shoulder->wrist reach (the rest is forearm).
  });

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // Nearest / farthest shoulder->wrist distance the elbow limits allow for these bone lengths.
  function reachRange(upper, fore, limits = LIMITS) {
    const interior = Math.PI - limits.flexionMax; // Interior elbow angle at full flexion.
    const near = Math.sqrt(Math.max(0, upper * upper + fore * fore - 2 * upper * fore * Math.cos(interior)));
    const far = Math.sqrt(Math.max(0, upper * upper + fore * fore - 2 * upper * fore * Math.cos(Math.PI - limits.flexionMin)));
    return { near, far };
  }

  // Preferred elbow direction (not necessarily perpendicular to the arm): down, back, a little outward.
  // Parent-local convention shared with the parrot-arm fallback: -Z is back, outward follows the shoulder's X.
  function defaultPole(side, shoulder, out) {
    const outward = Math.sign(shoulder?.x) || (side === 'left' ? 1 : -1);
    out.x = outward * 0.35; out.y = -1; out.z = -0.45;
    return out;
  }

  // Component of v perpendicular to unit u, normalised; null when v is (almost) along u.
  function perpendicular(v, u, out) {
    const d = v.x * u.x + v.y * u.y + v.z * u.z;
    const x = v.x - u.x * d, y = v.y - u.y * d, z = v.z - u.z * d;
    const len = Math.hypot(x, y, z);
    if (len < 1e-5) return null;
    out.x = x / len; out.y = y / len; out.z = z / len;
    return out;
  }

  const _u = { x: 0, y: 0, z: 0 }, _pole = { x: 0, y: 0, z: 0 }, _n0 = { x: 0, y: 0, z: 0 },
    _nh = { x: 0, y: 0, z: 0 }, _n = { x: 0, y: 0, z: 0 }, _b = { x: 0, y: 0, z: 0 };

  // solve(args, out): args = { side, shoulder, hand, reach, upperShare?, pole?, hint?, limits? }
  //   reach  - total straight-arm length shoulder->wrist (the rig's armGuideLength).
  //   pole   - preferred elbow direction (defaults to defaultPole).
  //   hint   - optional direction the elbow is pulled toward, clamped to +/-swivelMax of the pole.
  // Writes the elbow position into out and returns { elbow, flexion, swivel, straight, clamped, upper, fore }.
  // `clamped` is 'reach' (hand beyond a straight arm), 'flexion' (hand closer than the flexion limit allows) or null.
  const result = { elbow: null, flexion: 0, swivel: 0, straight: true, clamped: null, upper: 0, fore: 0 };
  function solve(args, out) {
    const { shoulder, hand } = args;
    const limits = args.limits || LIMITS;
    const reach = Number(args.reach);
    result.elbow = out; result.flexion = 0; result.swivel = 0; result.straight = true; result.clamped = null;
    const dx = hand.x - shoulder.x, dy = hand.y - shoulder.y, dz = hand.z - shoulder.z;
    const d = Math.hypot(dx, dy, dz);
    if (!(reach > 1e-6) || !(d > 1e-8)) { out.x = shoulder.x; out.y = shoulder.y; out.z = shoulder.z; return result; }
    const share = clamp(Number(args.upperShare) || limits.upperShare, 0.2, 0.8);
    const upper = reach * share, fore = reach - upper;
    result.upper = upper; result.fore = fore;
    _u.x = dx / d; _u.y = dy / d; _u.z = dz / d;
    const range = reachRange(upper, fore, limits);
    const eff = clamp(d, range.near, range.far);
    if (d > range.far) result.clamped = 'reach'; else if (d < range.near) result.clamped = 'flexion';
    // Law of cosines at the clamped distance: elbow interior angle, and the angle at the shoulder.
    const interior = Math.acos(clamp((upper * upper + fore * fore - eff * eff) / (2 * upper * fore), -1, 1));
    result.flexion = Math.PI - interior;
    result.straight = result.flexion < 1e-4;
    if (result.straight) { // Elbow on the line: same aim as the old "hand at shoulder" target.
      out.x = shoulder.x + _u.x * upper; out.y = shoulder.y + _u.y * upper; out.z = shoulder.z + _u.z * upper;
      return result;
    }
    const along = (upper * upper + eff * eff - fore * fore) / (2 * eff);
    const off = Math.sqrt(Math.max(0, upper * upper - along * along));
    const pole = args.pole || defaultPole(args.side, shoulder, _pole);
    let n0 = perpendicular(pole, _u, _n0)
      || perpendicular({ x: 0, y: 0, z: -1 }, _u, _n0) || perpendicular({ x: 1, y: 0, z: 0 }, _u, _n0);
    let n = n0;
    if (args.hint) {
      const nh = perpendicular(args.hint, _u, _nh);
      if (nh) {
        // Signed angle from n0 to nh about u, limited to +/-swivelMax.
        const cos = n0.x * nh.x + n0.y * nh.y + n0.z * nh.z;
        const cx = n0.y * nh.z - n0.z * nh.y, cy = n0.z * nh.x - n0.x * nh.z, cz = n0.x * nh.y - n0.y * nh.x;
        const sin = cx * _u.x + cy * _u.y + cz * _u.z;
        const swivel = clamp(Math.atan2(sin, cos), -limits.swivelMax, limits.swivelMax);
        result.swivel = swivel;
        // n = n0 rotated about u by swivel (u is perpendicular to n0, so Rodrigues reduces to cos/sin terms).
        const bx = _u.y * n0.z - _u.z * n0.y, by = _u.z * n0.x - _u.x * n0.z, bz = _u.x * n0.y - _u.y * n0.x;
        _b.x = bx; _b.y = by; _b.z = bz;
        const c = Math.cos(swivel), s = Math.sin(swivel);
        n = _n; n.x = n0.x * c + _b.x * s; n.y = n0.y * c + _b.y * s; n.z = n0.z * c + _b.z * s;
      }
    }
    out.x = shoulder.x + _u.x * along + n.x * off;
    out.y = shoulder.y + _u.y * along + n.y * off;
    out.z = shoulder.z + _u.z * along + n.z * off;
    return result;
  }

  global.ArmElbowLimits = Object.freeze({ LIMITS, reachRange, defaultPole, solve });
})(typeof window !== 'undefined' ? window : globalThis);
