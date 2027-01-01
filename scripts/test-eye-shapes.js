// Custom neutral eyes: the shared shape rules, and that the shipped geometry,
// limits and generated art agree. Run: node scripts/run-tests.js eye-shapes
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const docs = path.join(__dirname, '..', 'docs');
require(path.join(docs, 'js', 'eye-shapes.js'));
const Eyes = globalThis.HobunjiEyeShapes;
const read = name => JSON.parse(fs.readFileSync(path.join(docs, 'config', name), 'utf8'));
const geometry = read('eye-geometry.json'), limits = read('eye-limits.json');

// Every generated asset exists, and every editable species has limits.
const files = [];
for (const entry of Object.values(geometry.mask)) files.push(entry.urHead);
for (const entry of Object.values(geometry.spline)) files.push(entry.eyeless);
for (const entry of Object.values(geometry.stripe)) files.push(entry.eyeless, ...Object.values(entry.eyes).map(e => e.image));
for (const file of files) assert.ok(fs.existsSync(path.join(docs, 'assets', file)), `missing ${file}`);
for (const kind of ['spline', 'stripe']) assert.deepStrictEqual(Object.keys(limits[kind]).sort(), Object.keys(geometry[kind]).sort());
assert.deepStrictEqual(Object.keys(limits.mask).sort(), Object.keys(geometry.mask).filter(k => !k.startsWith('rakakoan')).sort());

// Every range is ordered. It may exclude 0: a species can require some lid.
const walk = (node, visit) => Array.isArray(node) && typeof node[0] === 'number' ? visit(node) : node && typeof node === 'object' && Object.values(node).forEach(v => walk(v, visit));
walk({ m: limits.mask, s: limits.spline, t: limits.stripe }, ([a, b]) => assert.ok(a <= b, `range [${a},${b}] is reversed`));

// A stripe's root is pinned to the disk edge.
for (const value of Object.values(limits.stripe)) assert.strictEqual(value.points[0], null);

// Every default spline runs one way: outer → middle → inner, never folded back.
for (const [key, entry] of Object.entries(geometry.spline)) {
  for (const [side, eye] of Object.entries(entry.eyes)) {
    const [a, b, c] = eye.points.map(p => p[0]);
    assert.ok(side === 'left' ? a < b && b < c : a > b && b > c, `${key} ${side} is folded: ${a}, ${b}, ${c}`);
  }
}

// A mirrored lid closes the far eye by its own height, not its (narrower) width.
const kenkari = geometry.mask['kenkari:male'];
const far = Eyes.offsetsForSide('mask', kenkari, { mirrored: true, left: { upper: { x: -4, y: 6.5, rot: 0 }, lower: {} } }, 'right').upper;
assert.strictEqual(far.y, 6.5 * kenkari.eyes.right.ry / kenkari.eyes.left.ry);
assert.strictEqual(far.x, 4 * kenkari.eyes.right.rx / kenkari.eyes.left.rx);

// Rakako'an patches cover one eye.
assert.deepStrictEqual(geometry.mask['rakakoan:male'].coveredEyes, ['right']);

// Positive curve bulges up in either drawing direction.
assert.ok(Eyes.controlPoint([0, 0], [10, 0], 2)[1] < 0);
assert.ok(Eyes.controlPoint([10, 0], [0, 0], 2)[1] < 0);

// Bend: 0 is the drawn curve, +1 a straight-sided peak, -1 an arch with steep legs.
const peak = [[0, 10], [10, 0], [20, 10]];
assert.deepStrictEqual(Eyes.samplePath(peak, [1, 1], null, 0), Eyes.samplePath(peak, [1, 1], null));
assert.ok(Eyes.samplePath(peak, [1, 1], null, 1).every(p => Math.abs(p.y - Math.abs(p.x - 10)) < 1e-6), 'peak follows the chords');
const arch = Eyes.samplePath(peak, [0, 0], null, -1);
assert.ok(Math.abs(arch[0].tx) < 1e-6 && Math.abs(arch[24].ty) < 1e-6 && arch[12].y < 3.5, 'arch leaves the ends upright and crosses the middle flat');

// Mirroring flips x/rotation, scales to the far eye, and mirrored limits contain mirrored values.
for (const [kind, table] of [['mask', limits.mask], ['spline', limits.spline], ['stripe', limits.stripe]]) {
  for (const [key, range] of Object.entries(table)) {
    const entry = geometry[kind][key];
    if (!entry.eyes.right) continue;
    const scale = Eyes.sideScale(kind, entry, 'right');
    assert.ok(scale > 0.2 && scale < 1.2, `${key} scale ${scale}`);
    const left = kind === 'mask'
      ? { upper: { x: range.upper.x[1], y: range.upper.y[1], rot: range.upper.rot[1] }, lower: { x: range.lower.x[1], y: range.lower.y[0], rot: range.lower.rot[1], curve: range.lower.curve[1] } }
      : { points: range.points.map(p => p ? [p.x[1], p.y[0]] : [0, 0]), bend: range.bend[1] };
    const right = Eyes.offsetsForSide(kind, entry, { mirrored: true, left }, 'right');
    const allowed = Eyes.limitsForSide(kind, entry, range, 'right');
    const inside = (v, [a, b]) => assert.ok(v >= a - 1e-9 && v <= b + 1e-9, `${key}: ${v} outside [${a},${b}]`);
    if (kind === 'mask') for (const lid of ['upper', 'lower']) for (const prop of Object.keys(allowed[lid])) inside(right[lid][prop], allowed[lid][prop]);
    else {
      allowed.points.forEach((p, i) => { if (p) { inside(right.points[i][0], p.x); inside(right.points[i][1], p.y); } });
      inside(right.bend, allowed.bend);
    }
  }
}

// Drawn eyes: a default stroke has ink, and a blink is the same line, thinner.
const eye = geometry.spline['mao-ao:male'].eyes.left;
const ink = stroke => stroke.data.reduce((sum, v, i) => (i % 4 === 3 ? sum + v : sum), 0);
const open = Eyes.renderStroke(eye), shut = Eyes.renderStroke(eye, { thin: 0.5 });
assert.ok(ink(open) > 0 && ink(shut) < ink(open) * 0.75, 'blink thins the line');
assert.deepStrictEqual(Eyes.renderStroke(eye).data, open.data, 'wobble is deterministic');

// Stripes: untouched at default; when moved, pixels flush with the disk edge stay put.
const width = 60, height = 40;
const image = test => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (test(x, y)) data[(y * width + x) * 4 + 3] = 255;
  return { width, height, data };
};
const disk = image((x, y) => x >= 5 && x < 55 && y >= 5 && y < 35);
const grey = image((x, y) => x >= 5 && x < 35 && y >= 17 && y < 23);
for (let i = 0; i < grey.data.length; i += 4) grey.data[i] = grey.data[i + 1] = grey.data[i + 2] = 60;
const stripe = grey;
const base = { points: [[5, 20], [20, 20], [34, 20]], curves: [0, 0] };
const prepared = Eyes.prepareStripe(stripe, disk, [[5, 17], [5, 18], [5, 19], [5, 20], [5, 21], [5, 22]]);
assert.deepStrictEqual(Eyes.warpStripe(prepared, base, { points: [[0, 0], [0, 0], [0, 0]], curves: [0, 0] }).data, stripe.data);
const moved = Eyes.warpStripe(prepared, base, { points: [[0, 0], [0, 4], [0, 8]], curves: [0, 0] });
const alpha = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];
assert.strictEqual(alpha(moved, 5, 20), 255, 'flush edge keeps its place');
assert.strictEqual(alpha(moved, 5, 12), 0, 'flush edge does not grow');
assert.ok(alpha(moved, 30, 26) > 128, 'tip follows the spline');
assert.strictEqual(alpha(moved, 30, 18), 0, 'tip leaves its old place');

// Pulling the stripe hard away from the edge never opens a gap there.
for (const offsets of [{ points: [null, [6, 0], [12, 0]] }, { points: [null, [4, -6], [9, -8]] }, { points: [null, [0, 6], [12, 12]], thickness: 0.7, tip: 40 }]) {
  const pulled = Eyes.warpStripe(prepared, base, offsets);
  assert.strictEqual(alpha(pulled, 5, 20), 255, 'still on the edge');
  const seen = new Set(), queue = [[5, 20]];
  while (queue.length) {
    const [x, y] = queue.pop(), key = y * width + x;
    if (x < 0 || y < 0 || x >= width || y >= height || seen.has(key) || alpha(pulled, x, y) < 200) continue;
    seen.add(key); queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  assert.strictEqual(seen.size, pulled.data.reduce((n, v, i) => n + (i % 4 === 3 && v >= 200 ? 1 : 0), 0), 'all one piece');
  assert.ok(Math.max(...[...seen].map(k => k % width)) >= Eyes.applyOffsets(base, offsets).points[2][0] - 6, 'and it reaches the tip');
}

// Nothing of the original is left behind: a stripe moved along the rim takes all
// of itself with it, and still runs out to the edge.
const low = image((x, y) => x >= 5 && x < 30 && y >= 8 && y < 14);
for (let i = 0; i < low.data.length; i += 4) low.data[i] = low.data[i + 1] = low.data[i + 2] = 60;
const side = Array.from({ length: 30 }, (_, i) => [5, 5 + i]);
const gone = Eyes.warpStripe(Eyes.prepareStripe(low, disk, side, [5, 11]), { points: [[5, 11], [17, 11], [29, 11]], curves: [0, 0], outline: 2 },
  { points: [null, [0, 14], [0, 14]] });
assert.strictEqual(alpha(gone, 20, 9), 0, 'no remnant where the stripe was');
assert.strictEqual(alpha(gone, 5, 24), 255, 'still flush with the edge');

// Drawn slits: ends are a percentage of the middle, following it unless set apart.
const radii = offsets => Eyes.applyOffsets(eye, offsets).radii;
radii({}).forEach((r, i) => assert.ok(Math.abs(r - eye.radii[i]) < 1e-9, 'as drawn by default'));
radii({ thickness: 2 }).forEach((r, i) => assert.ok(Math.abs(r - eye.radii[i] * 2) < 1e-9, 'ends follow the middle'));
assert.deepStrictEqual(radii({ thickness: 2, ends: [50, 150] }), [eye.radii[1], eye.radii[1] * 2, eye.radii[1] * 3]);
assert.ok(ink(Eyes.renderStroke(Eyes.applyOffsets(eye, { thickness: 1.4 }))) > ink(open), 'stroke thickness');

// Stripes: the middle, and the tip as a % of it.
const painted = Eyes.prepareStripe(grey, disk, [[5, 19], [5, 20]]);
const shape = { ...base, outline: 3 };
const covered = img => img.data.reduce((sum, v, i) => (i % 4 === 3 && v >= 128 && img.data[i - 3] >= 40 ? sum + 1 : sum), 0);
const wide = Eyes.warpStripe(painted, shape, { thickness: 1.5 }), narrow = Eyes.warpStripe(painted, shape, { thickness: 0.6 });
assert.ok(covered(wide) > covered(narrow), 'stripe thickness');
assert.strictEqual(alpha(wide, 25, 13), 255, 'outline follows the wider fill');
assert.strictEqual(wide.data[(13 * width + 25) * 4], 0, 'outline is pure black');
const pointed = Eyes.warpStripe(painted, shape, { tip: 40 }), blunt = Eyes.warpStripe(painted, shape, { tip: 150 });
assert.ok(covered(pointed) < covered(blunt), 'stripe tip thickness');
for (const range of Object.values(limits.stripe)) assert.ok(range.thickness[0] <= 1 && range.thickness[1] >= 1 && range.tip[0] <= 100 && range.tip[1] >= 100);
for (const [key, range] of Object.entries(limits.spline)) assert.strictEqual(!!range.thickness, key.startsWith('engh-sho'), 'only Engh-sho slits have thickness');

// Each stripe's spine starts on the disk edge it follows and runs inward.
for (const entry of Object.values(geometry.stripe)) {
  for (const eye of Object.values(entry.eyes)) {
    const toEdge = p => Math.min(...eye.edge.map(e => Math.hypot(e[0] - p[0], e[1] - p[1])));
    assert.ok(toEdge(eye.points[0]) <= 5, 'root at the edge');
    assert.ok(toEdge(eye.points[2]) > toEdge(eye.points[0]), 'tip is inward');
  }
}

console.log('eye shapes: ok');
