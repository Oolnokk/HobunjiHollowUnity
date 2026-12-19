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
