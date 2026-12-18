// Wing portrait whisker: a one-time distance field from the portrait's opaque bounds, and a feeler from grip to shoulder.
const assert = require('assert');
global.window = global;
require('../docs/js/wing-portrait-whisker.js');
const W = global.HobunjiWingWhisker;

// A 64x64 portrait: a torso block in the middle (x 22..42, y 24..64), model 1 wide x 1 tall, centred on the plane origin.
const w = 64, h = 64, a = new Float32Array(w * h);
for (let y = 24; y < 64; y++) for (let x = 22; x < 42; x++) a[y * w + x] = 1;
const grid = W.bakeMask(a, w, h, 1, 1);
const px = x => (x / w - 0.5), py = y => (0.5 - y / h); // pixel -> plane coords

// Distance field: zero inside the art, growing with distance outside it, off-mask is far.
assert.strictEqual(W.sample(grid, px(30), py(40)), 0, 'inside the torso');
const d10 = W.sample(grid, px(22 - 10), py(40));
assert(Math.abs(d10 - 10 / w) < 0.02, 'ten pixels left of the torso is about 10/64 away, got ' + d10);
assert(W.sample(grid, px(22 - 20), py(40)) > d10, 'distance grows away from the art');
assert(W.sample(grid, 5, 5) > 1e8, 'off the mask is free');

// The whisker is the wing's spine in plane coordinates, base first, flat [x, y, z, ...].
const spine = (n, f) => { const out = new Float32Array(n * 3); for (let i = 0; i < n; i++) { const [x, y, z] = f(i / (n - 1)); out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z; } return out; };
const N = 24, M = 0.012, C = 0.01;
// A spine over the torso that stays clearly in front of the card never touches: the wing may be full length.
const inFront = spine(N, t => [px(30), py(60 - 30 * t), 0.08]);
assert.deepStrictEqual(W.whisker(grid, inFront, N, M, C), { fraction: 1, contact: false }, 'in front of the card over the body is clear');
// The same spine drifting behind the card (like the real wing: z falls toward the tip) touches where it dips under the card.
const drifting = spine(N, t => [px(30), py(60 - 30 * t), 0.08 - 0.2 * t]);
const hit = W.whisker(grid, drifting, N, M, C);
assert(hit.contact && hit.fraction > 0.2 && hit.fraction < 0.6, 'stops where the spine goes behind the card, fraction ' + hit.fraction);
// Behind the card but outside the opaque art is free: nothing to be hidden by.
const outside = spine(N, t => [px(4), py(60 - 30 * t), -0.2]);
assert(!W.whisker(grid, outside, N, M, C).contact, 'behind the card where the card is empty is clear');
// The grip sits on the card (z = 0) and the spine rises in front of it: clear. Sunk behind from the base: touches at once.
assert(!W.whisker(grid, spine(N, t => [px(30), py(60 - 30 * t), 0.1 * t]), N, M, C).contact, 'a grip on the card with the wing in front is clear');
const onCard = spine(N, t => [px(30), py(60 - 30 * t), -0.05]);
assert(W.whisker(grid, onCard, N, M, C).fraction === 0, 'behind the card from the base: zero length');
// A spine that crosses the torso edge: the part outside the art is clear, and it only touches once over art and behind.
const crossing = spine(N, t => [px(10 + 30 * t), py(40), 0 - 0.1 * t]);
const edge = W.whisker(grid, crossing, N, M, C);
assert(edge.contact && edge.fraction > 0.25 && edge.fraction < 0.6, 'touches near the torso edge, fraction ' + edge.fraction);
// The margin and clearance move the stop point.
assert(W.whisker(grid, crossing, 64, 0.1, C).fraction < W.whisker(grid, crossing, 64, 0, C).fraction, 'a larger margin stops earlier');
console.log('wing portrait whisker ok');
