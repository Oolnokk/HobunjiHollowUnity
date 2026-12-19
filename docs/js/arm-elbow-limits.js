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
    straightSlack: 0.08,      // The arm stays straight until the hand is this share inside its full reach: no bend unless the grip is close to the shoulder.
    poleOut: 0.3, poleDown: 0.7, poleBack: 0.75, // Preferred elbow direction: leans back rather than hanging straight down, a little outward.
    wingBehindShare: 0.25,    // Parrot wing end must sit at least this share of the wing bone behind the shoulder target.
  });

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  // Nearest / farthest shoulder->wrist distance the elbow limits allow for these bone lengths.
  function reachRange(upper, fore, limits = LIMITS) {
    const interior = Math.PI - limits.flexionMax; // Interior elbow angle at full flexion.
    const near = Math.sqrt(Math.max(0, upper * upper + fore * fore - 2 * upper * fore * Math.cos(interior)));
    const far = Math.sqrt(Math.max(0, upper * upper + fore * fore - 2 * upper * fore * Math.cos(Math.PI - limits.flexionMin)));
    return { near, far };
  }

  // Preferred elbow direction (not necessarily perpendicular to the arm): back first, with a lesser drop, a little outward.
  // Parent-local convention shared with the parrot-arm fallback: -Z is back, outward follows the shoulder's X.
  function defaultPole(side, shoulder, out) {
    const outward = Math.sign(shoulder?.x) || (side === 'left' ? 1 : -1);
    out.x = outward * LIMITS.poleOut; out.y = -LIMITS.poleDown; out.z = -LIMITS.poleBack;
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
    const bendReach = reach * (1 - limits.straightSlack); // Bones are sized so "straight" covers the last few percent of reach.
    const upper = bendReach * share, fore = bendReach - upper;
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

  // Parrot wing: hand socket -> bone (the wing, fixed length) -> its proximal end (the "elbow") -> bicep (a tape
  // measure, any length) -> shoulder target. The wing end must land BEHIND the shoulder target along `back`
  // (parent-local -Z, the portrait plane's far side), at least margin = bone * wingBehindShare behind it, never
  // flush with it or in front. `cap` is the end the caller already solved (on the wrist->shoulder line, or off it
  // for a too-long bone); if it is not far enough back, its direction from the wrist is rotated toward `back`
  // by the least angle that gets it there, bounded by the elbow's flexion limit (angle between the bicep and the
  // wing's continuing direction). Writes the new end into out (may be cap) and returns
  // { moved, angle, flexion, clamped, margin }; clamped is 'flexion' or 'reach' when the target could not be met.
  const wing = { moved: false, angle: 0, flexion: 0, clamped: null, margin: 0 };
  const _d0 = { x: 0, y: 0, z: 0 }, _e = { x: 0, y: 0, z: 0 }, _dir = { x: 0, y: 0, z: 0 };
  function angleBetween(ax, ay, az, bx, by, bz) {
    const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz);
    if (la < 1e-9 || lb < 1e-9) return 0;
    return Math.acos(clamp((ax * bx + ay * by + az * bz) / (la * lb), -1, 1));
  }
  function pushWingEndBehind(args, out) {
    const { wrist, shoulder, cap } = args;
    const limits = args.limits || LIMITS;
    const bone = Number(args.bone);
    const back = args.back || { x: 0, y: 0, z: -1 };
    wing.moved = false; wing.angle = 0; wing.flexion = 0; wing.clamped = null; wing.margin = 0;
    if (!(bone > 1e-6)) { out.x = cap.x; out.y = cap.y; out.z = cap.z; return wing; }
    _d0.x = (cap.x - wrist.x) / bone; _d0.y = (cap.y - wrist.y) / bone; _d0.z = (cap.z - wrist.z) / bone;
    const margin = bone * limits.wingBehindShare; wing.margin = margin;
    const wristBack = back.x * (wrist.x - shoulder.x) + back.y * (wrist.y - shoulder.y) + back.z * (wrist.z - shoulder.z);
    const bdot = back.x * _d0.x + back.y * _d0.y + back.z * _d0.z;
    const want = (margin - wristBack) / bone;      // Required back-component of the wing direction.
    const t = clamp(want, -1, 0.98);
    if (want > 0.98) wing.clamped = 'reach'; // The wing is too short to get behind the shoulder from here: best effort.
    // One-way hinge: the elbow only bends toward `back`. With u = wrist->shoulder, the wing end must lie on the back
    // side of that line, i.e. the part of the wing direction across u points the way `back` does (sideBack >= 0).
    const ul = Math.hypot(shoulder.x - wrist.x, shoulder.y - wrist.y, shoulder.z - wrist.z);
    const ux = ul > 1e-9 ? (shoulder.x - wrist.x) / ul : 0, uy = ul > 1e-9 ? (shoulder.y - wrist.y) / ul : 0, uz = ul > 1e-9 ? (shoulder.z - wrist.z) / ul : 0;
    const buDot = back.x * ux + back.y * uy + back.z * uz;
    const sideBack = (dx, dy, dz) => { const k = dx * ux + dy * uy + dz * uz; return back.x * (dx - ux * k) + back.y * (dy - uy * k) + back.z * (dz - uz * k); };
    wing.flexion = angleBetween(shoulder.x - cap.x, shoulder.y - cap.y, shoulder.z - cap.z, _d0.x, _d0.y, _d0.z);
    if (bdot >= t && (ul < 1e-9 || sideBack(_d0.x, _d0.y, _d0.z) >= -1e-9)) { out.x = cap.x; out.y = cap.y; out.z = cap.z; return wing; } // Already behind enough, on the hinge's side.
    // Rotate _d0 toward back in their shared plane by alpha. alpha = angle(d0, back) puts the wing straight back.
    _e.x = back.x - _d0.x * bdot; _e.y = back.y - _d0.y * bdot; _e.z = back.z - _d0.z * bdot;
    let el = Math.hypot(_e.x, _e.y, _e.z);
    if (el < 1e-6) { // Wing points straight along back or against it: any perpendicular works.
      const ref = Math.abs(_d0.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
      _e.x = _d0.y * ref.z - _d0.z * ref.y; _e.y = _d0.z * ref.x - _d0.x * ref.z; _e.z = _d0.x * ref.y - _d0.y * ref.x;
      el = Math.hypot(_e.x, _e.y, _e.z);
    }
    _e.x /= el; _e.y /= el; _e.z /= el;
    const alphaMax = Math.acos(clamp(bdot, -1, 1));
    const rotate = a => {
      const c = Math.cos(a), s = Math.sin(a);
      _dir.x = _d0.x * c + _e.x * s; _dir.y = _d0.y * c + _e.y * s; _dir.z = _d0.z * c + _e.z * s;
    };
    let alpha = Math.max(0, alphaMax - Math.acos(t)); // Least rotation that reaches the required depth.
    rotate(alpha);
    for (let i = 0; i < 64 && alpha < alphaMax && ul >= 1e-9 && sideBack(_dir.x, _dir.y, _dir.z) < 0; i++) { alpha = Math.min(alphaMax, alpha + 0.05); rotate(alpha); } // Keep going until the bend is on the hinge's side.
    for (let i = 0; i < 14; i++) {
      rotate(alpha);
      const cx = wrist.x + _dir.x * bone, cy = wrist.y + _dir.y * bone, cz = wrist.z + _dir.z * bone;
      const flex = angleBetween(shoulder.x - cx, shoulder.y - cy, shoulder.z - cz, _dir.x, _dir.y, _dir.z);
      if (flex <= limits.flexionMax || alpha <= 1e-4) { wing.flexion = flex; break; }
      alpha *= 0.85; wing.clamped = 'flexion';
    }
    void buDot;
    out.x = wrist.x + _dir.x * bone; out.y = wrist.y + _dir.y * bone; out.z = wrist.z + _dir.z * bone;
    wing.moved = true; wing.angle = alpha;
    return wing;
  }

  global.ArmElbowLimits = Object.freeze({ LIMITS, reachRange, defaultPole, solve, pushWingEndBehind });
})(typeof window !== 'undefined' ? window : globalThis);
