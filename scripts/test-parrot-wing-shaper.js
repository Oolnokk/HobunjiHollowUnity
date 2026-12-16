// Parrot wing shaper core: runs the real deformation against the shipped hand_parrot.glb.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Wing = require('../docs/js/parrot-wing-shaper-core.js');

const glbPath = path.join(__dirname, '..', 'docs/assets/models/hands/hand_parrot.glb');
const bytes = fs.readFileSync(glbPath);
const source = Wing.parseGlb(bytes);
assert.strictEqual(source.positions.length / 3, 1575, 'shipped parrot hand has 1575 vertices');
const prep = Wing.prepare(source);
assert(prep.count > 1575 * 3, 'one midpoint subdivision adds vertices');
assert.strictEqual(prep.prims.reduce((n, p) => n + p.tri.length / 3, 0), 2600 * 4, 'every triangle splits in four');

const ext = (positions, axis) => { let lo = Infinity, hi = -Infinity; for (let i = axis; i < positions.length; i += 3) { lo = Math.min(lo, positions[i]); hi = Math.max(hi, positions[i]); } return hi - lo; };
const baseline = Wing.deform(prep, { zscale: 1, G: 1, D: 0, eps: 1 }); // Every effect off: the shape must be the unmodified mesh (subdivided).
for (let i = 0; i < source.positions.length; i++) assert(Math.abs(baseline.positions[i] - source.positions[i]) < 1e-4, 'identity settings keep the original vertices');

// The Z scale is one baked linear scale about the origin, and the cap landmark follows it.
const thick = Wing.deform(prep, { zscale: 2.8, G: 1, D: 0, eps: 1 });
assert(Math.abs(thick.capLandmark.z - Wing.CAP[2] * 2.8) < 1e-9, 'cap landmark scales with the baked shape');
assert(Math.abs(thick.capLandmark.x - Wing.CAP[0]) < 1e-9 && Math.abs(thick.capLandmark.y - Wing.CAP[1]) < 1e-9, 'cap x/y are unchanged by a Z scale');
assert(ext(thick.positions, 2) > ext(baseline.positions, 2) * 2.5, 'the whole mesh (digits included) got thicker on Z');
assert(Math.abs(ext(thick.positions, 0) - ext(baseline.positions, 0)) < 0.05, 'X extent is unchanged by a Z scale');

// Flattening thins only the flat end; widening grows the top; the pull extends past the cap.
const shaped = Wing.deform(prep, {});
const topOnly = (r, test) => { const out = []; for (let i = 0; i < prep.count; i++) if (test(r.positions[i * 3 + 1])) out.push(r.positions[i * 3], r.positions[i * 3 + 1], r.positions[i * 3 + 2]); return Float32Array.from(out); };
assert(ext(topOnly(shaped, y => y > 3.3), 0) < 0.35, 'the flattened tip is thin along X');
assert(ext(topOnly(shaped, y => y < 0.2), 0) > 2, 'the lower wing keeps its X width');
assert(ext(shaped.positions, 1) > ext(baseline.positions, 1) + 0.5, 'the hook pulls the end out along the bone');
assert(shaped.fitHeight > 4 && Math.abs(shaped.fitHeight - 4.0317) < 0.01, 'fit height is the ORIGINAL mesh height');
assert(shaped.pinch.every(v => v >= 0 && v <= 1) && Math.max(...shaped.pinch) === 1 && Math.min(...shaped.pinch) === 0, '_PINCH spans 0..1');
const zFlat = Wing.deform(prep, { axis: 'z' });
assert(ext(topOnly(zFlat, y => y > 3.5 && y < 3.6), 2) < 0.3, 'axis z flattens Z instead (thin band: the baked-scale bone axis tilts in Z)');

// Output is a valid GLB the shaper (and the game's loader) can read back, with the extras the hand pipeline reads.
const { glb } = Wing.shapeGlb(bytes, {});
const round = Wing.parseGlb(glb);
assert.strictEqual(round.positions.length / 3, prep.count, 'round trip keeps the vertex count');
assert.strictEqual(round.prims.length, 2, 'two material primitives survive');
assert.deepStrictEqual(round.prims.map(p => p.mat), source.prims.map(p => p.mat), 'material slots keep their order (body / keratin roles)');
const extras = round.json.scenes[0].extras;
assert(Math.abs(extras.wristLandmark.z - Wing.CAP[2] * 2.8) < 1e-6 && Math.abs(extras.fitHeight - shaped.fitHeight) < 1e-6, 'scene extras carry the cap landmark and fit height');
assert.strictEqual(round.json.meshes[0].primitives[0].attributes._PINCH, 2, '_PINCH is exported');
assert.strictEqual(glb.length % 4, 0, 'GLB is 4-byte aligned');

// The bake script writes the same bytes.
const out = path.join(require('os').tmpdir(), `bake-parrot-wing-${process.pid}.glb`);
require('./bake-parrot-wing.js').main(['--out', out]);
assert(Buffer.compare(fs.readFileSync(out), Buffer.from(glb)) === 0, 'bake script output matches shapeGlb');
fs.unlinkSync(out);
console.log('parrot wing shaper OK');
