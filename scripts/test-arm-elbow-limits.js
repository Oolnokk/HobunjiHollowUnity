#!/usr/bin/env node
'use strict';
// Runs the real ArmElbowLimits solver: bone lengths stay fixed inside the elbow's reach, flexion obeys its
// limits, the swivel hint is bounded, and an out-of-reach hand degrades to the old straight shoulder aim.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const window = {};
vm.runInNewContext(fs.readFileSync('docs/js/arm-elbow-limits.js', 'utf8'), { window, globalThis: window });
const A = window.ArmElbowLimits;
assert(A, 'ArmElbowLimits exported');
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const shoulder = { x: 0.2, y: 0.6, z: 0 }, reach = 0.5;
const out = { x: 0, y: 0, z: 0 };
const { near, far } = A.reachRange(reach * 0.52, reach * 0.48);
assert(near > 0 && near < far && Math.abs(far - reach) < 1e-9, 'reach range spans flexion limits up to a straight arm');

// Mid-range hand: both bones keep their length and the elbow is bent but within limits.
const hand = { x: 0.2, y: 0.6 - 0.3, z: 0.18 };
let r = A.solve({ side: 'right', shoulder, hand, reach }, out);
assert(!r.clamped && !r.straight, 'mid-range hand bends the elbow');
assert(Math.abs(dist(shoulder, out) - r.upper) < 1e-9, 'upper arm length preserved');
assert(Math.abs(dist(hand, out) - r.fore) < 1e-9, 'forearm length preserved');
assert(r.flexion > 0 && r.flexion <= A.LIMITS.flexionMax + 1e-9, 'flexion within limits');
assert(out.z < (shoulder.z + hand.z) / 2, 'default pole drops the elbow back, away from the forward hand');

// Hand beyond a straight arm: straight, elbow on the shoulder->hand line (old aim direction preserved).
const farHand = { x: 0.2, y: 0.6 - 0.9, z: 0 };
r = A.solve({ side: 'right', shoulder, hand: farHand, reach }, out);
assert.equal(r.clamped, 'reach'); assert(r.straight);
assert(Math.abs(out.x - 0.2) < 1e-9 && out.y < 0.6 && Math.abs(out.z) < 1e-9, 'straight arm lies along shoulder->hand');

// Hand pulled closer than the flexion limit allows: flexion saturates at the limit.
r = A.solve({ side: 'left', shoulder, hand: { x: 0.2, y: 0.58, z: 0.01 }, reach }, out);
assert.equal(r.clamped, 'flexion');
assert(Math.abs(r.flexion - A.LIMITS.flexionMax) < 1e-9, 'flexion clamps to FLEXION_MAX');

// Swivel hint: small pull is followed exactly, a huge one is clamped to swivelMax.
const base = A.solve({ side: 'right', shoulder, hand, reach }, { x: 0, y: 0, z: 0 }).swivel;
assert.equal(base, 0, 'no hint = no swivel');
r = A.solve({ side: 'right', shoulder, hand, reach, hint: { x: 1, y: 0, z: 0 } }, out);
assert(Math.abs(r.swivel) <= A.LIMITS.swivelMax + 1e-9, 'swivel bounded');
const flipped = A.solve({ side: 'right', shoulder, hand, reach, hint: { x: 0, y: 1, z: 0.5 } }, { x: 0, y: 0, z: 0 });
assert(Math.abs(flipped.swivel) <= A.LIMITS.swivelMax + 1e-9, 'a hint opposite the pole cannot flip the elbow through the arm');

// Degenerate inputs never produce NaN.
for (const h of [shoulder, { x: 0.2, y: 0.1, z: 0 }, { x: 0.2, y: 1.1, z: 0 }]) {
  A.solve({ side: 'left', shoulder, hand: h, reach }, out);
  assert(Number.isFinite(out.x + out.y + out.z), 'finite elbow');
}
A.solve({ side: 'left', shoulder, hand, reach: 0 }, out);
assert(Number.isFinite(out.x + out.y + out.z), 'zero reach is finite');
console.log('arm elbow limits ok');

// Parrot wing end must land behind the shoulder target (heavy-stance numbers from the Attack Editor).
{
  const cases = [
    { name: 'pure solver on a long-reach wing (the arm solve skips straight arms)', wrist: { x: .138, y: .09, z: .002 }, sh: { x: .138, y: .27, z: -.054 }, bone: .099 },
    { name: 'flush two-bone', wrist: { x: -.231, y: .241, z: .001 }, sh: { x: -.145, y: .272, z: .021 }, bone: .098 },
  ];
  for (const c of cases) {
    // Seed the cap the way solveTwoBoneElbow would: on the line toward the shoulder.
    const dx = c.sh.x - c.wrist.x, dy = c.sh.y - c.wrist.y, dz = c.sh.z - c.wrist.z, d = Math.hypot(dx, dy, dz);
    const cap = { x: c.wrist.x + dx / d * c.bone, y: c.wrist.y + dy / d * c.bone, z: c.wrist.z + dz / d * c.bone };
    const o = { x: 0, y: 0, z: 0 };
    const w = A.pushWingEndBehind({ wrist: c.wrist, shoulder: c.sh, cap, bone: c.bone }, o);
    assert(w.moved, c.name + ': moved');
    assert(Math.abs(dist(c.wrist, o) - c.bone) < 1e-9, c.name + ': wing length preserved');
    assert(c.sh.z - o.z >= w.margin - 1e-9 || w.clamped, c.name + ': wing end behind shoulder by the margin');
    assert(w.flexion <= A.LIMITS.flexionMax + 1e-9, c.name + ': elbow flexion within limit');
    // Already far enough back: untouched.
    const behindCap = { x: c.wrist.x, y: c.wrist.y, z: c.wrist.z - c.bone };
    const w2 = A.pushWingEndBehind({ wrist: c.wrist, shoulder: c.sh, cap: behindCap, bone: c.bone }, o);
    assert(!w2.moved && o.z === behindCap.z, c.name + ': a wing end already behind is left alone');
  }
}
console.log('wing behind ok');

// One-way hinge: over many wrist/shoulder placements the wing end is never on the front side of the
// wrist->shoulder line, and (when no limit clamps) lies behind the shoulder by the margin.
{
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  let checked = 0;
  for (let i = 0; i < 400; i++) {
    const wrist = { x: rnd() * .4, y: rnd() * .4, z: rnd() * .3 }, sh = { x: rnd() * .4, y: .27 + rnd() * .1, z: rnd() * .3 };
    const bone = 0.06 + (rnd() + .5) * 0.1;
    const d = dist(wrist, sh); if (d < 1e-3) continue;
    const u = { x: (sh.x - wrist.x) / d, y: (sh.y - wrist.y) / d, z: (sh.z - wrist.z) / d };
    // A random starting wing end, as a pole-dependent solve may produce (any side of the line).
    let v = { x: rnd(), y: rnd(), z: rnd() }; const vl = Math.hypot(v.x, v.y, v.z) || 1;
    const cap = { x: wrist.x + v.x / vl * bone, y: wrist.y + v.y / vl * bone, z: wrist.z + v.z / vl * bone };
    const o = { x: 0, y: 0, z: 0 };
    const w = A.pushWingEndBehind({ wrist, shoulder: sh, cap, bone }, o);
    assert(Math.abs(dist(wrist, o) - bone) < 1e-9, 'wing length preserved');
    if (w.clamped) continue;
    const px = o.x - wrist.x, py = o.y - wrist.y, pz = o.z - wrist.z, k = px * u.x + py * u.y + pz * u.z;
    const sideBack = -(pz - u.z * k); // back = -Z
    assert(sideBack >= -1e-9, 'elbow bends toward back only (case ' + i + ')');
    assert(sh.z - o.z >= w.margin - 1e-9, 'wing end behind shoulder by margin (case ' + i + ')');
    checked++;
  }
  assert(checked > 100, 'enough unclamped cases checked: ' + checked);
}
console.log('one-way hinge ok');

// The default elbow preference leans back more than it hangs down.
{
  const pole = A.defaultPole('right', { x: .2, y: .6, z: 0 }, { x: 0, y: 0, z: 0 });
  assert(-pole.z > -pole.y, 'default elbow pole favours back over straight down');
  assert(-pole.z > 0 && -pole.y > 0, 'still down a little and back');
}
console.log('pole bias ok');

// No bend unless the grip is close: a hand within the slack of full reach keeps the arm straight.
{
  const near = { x: 0.2, y: 0.6 - reach * (1 - A.LIMITS.straightSlack) - 0.001, z: 0 };
  const r2 = A.solve({ side: 'left', shoulder, hand: near, reach }, out);
  assert(r2.straight && r2.flexion < 1e-4, 'hand just inside full reach keeps the arm straight');
  const close = { x: 0.2, y: 0.6 - reach * 0.6, z: 0.05 };
  assert(!A.solve({ side: 'left', shoulder, hand: close, reach }, out).straight, 'a close grip bends the elbow');
}
console.log('straight slack ok');
