// Parrot wing shaper core: reshapes the parrot hand GLB (kenkari / rakako'an "wing" hands) and writes the result
// back out as a GLB the game's hand pipeline can load unchanged. Pure arrays in / arrays out (no THREE, no DOM),
// so the Parrot Wing Shaper tool (tools/parrot-wing-shaper), the Node bake script (scripts/bake-parrot-wing.js)
// and the regression test all run the same code. Exposed as window.ParrotWingShaper / module.exports.
//
// The shaper works in the GLB's source units, in the frame procedural-hand-attachments.js loads it in:
//   - the "bone" is the palm origin (0,0,0) -> proximal cap landmark (HAND_WRIST_LANDMARKS.parrot);
//   - the shape is first baked with one linear Z scale (the whole mesh, digits included, as ONE shape);
//     the cap landmark scales with it;
//   - the top of the wing (distance along the bone past `ramp0`) is then widened by one constant factor,
//     thinned along the flatten axis from `flat0`, and a snake-hook brush centred on the cap pulls the end out
//     along the bone by `D`.
// The output scene carries `extras` the game reads (procedural-hand-attachments.js buildGlbHand):
//   wristLandmark - the (scaled) cap, replacing HAND_WRIST_LANDMARKS.parrot for this GLB;
//   fitHeight     - the ORIGINAL mesh height: the game normalizes a hand's size by its bounding height, so
//                   added geometry must not shrink the hand.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ParrotWingShaper = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CAP = Object.freeze([0.07548, 3.2167, -0.45405]); // Same landmark as procedural-hand-attachments.js HAND_WRIST_LANDMARKS.parrot (source mesh units).
  const DEFAULTS = Object.freeze({ zscale: 2.8, G: 1.5, ramp0: 0.8, ramp1: 2.4, flat0: 2.0, flat1: 2.8, eps: 0.06, D: 0.8, R: 1.8, axis: 'x' });
  // slider spec: [key, label, min, max, step, help]
  const SPEC = Object.freeze([
    ['zscale', 'Thicken whole hand (Z scale)', 0.5, 5, 0.05, 'One linear Z scale baked into the whole mesh, digits included, about the palm origin. The cap landmark scales with it.'],
    ['G', 'Widen top (extra Z factor)', 0.5, 4, 0.05, 'Extra constant Z widening applied to the whole top of the wing (no paddle), on top of the baked scale.'],
    ['ramp0', 'Widening starts (distance along bone)', 0, 4, 0.05, 'Axis distance from the palm where widening begins to fade in.'],
    ['ramp1', 'Widening full by', 0, 4.5, 0.05, 'Axis distance where the widening factor is fully applied.'],
    ['flat0', 'Flattening starts', 0, 4, 0.05, 'Axis distance where the flatten axis starts to thin.'],
    ['flat1', 'Flat by', 0, 4.5, 0.05, 'Axis distance where thinning is complete.'],
    ['eps', 'Thickness left on flat part', 0.005, 1, 0.005, 'Fraction of the flatten-axis offset kept at the fully flat end.'],
    ['D', 'Pull out along bone', 0, 2.5, 0.05, 'Snake-hook pull of the end beyond the cap (source units).'],
    ['R', 'Pull brush radius', 0.3, 4, 0.05, 'Falloff radius of the pull around the cap.'],
  ]);

  const smooth = u => { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * u * (u * (u * 6 - 15) + 10); }; // Quintic: zero slope and curvature at both ends.

  function toU8(input) { // A plain Uint8Array: Node's Buffer.slice is a view over a shared pool, not a copy, so .slice(...).buffer would be wrong.
    return input instanceof Uint8Array ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
  }

  // ---- GLB in ----
  function parseGlb(input) {
    const u8 = toU8(input), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('Not a GLB file');
    const jsonLen = dv.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(u8.subarray(20, 20 + jsonLen)));
    const binStart = 20 + jsonLen + 8;
    const accessor = i => json.accessors[i], view = a => json.bufferViews[a.bufferView];
    const pa = accessor(json.meshes[0].primitives[0].attributes.POSITION), pv = view(pa);
    if (pv.byteStride && pv.byteStride !== 12) throw new Error('Interleaved POSITION is not supported');
    const positions = new Float32Array(u8.slice(binStart + (pv.byteOffset || 0) + (pa.byteOffset || 0), binStart + (pv.byteOffset || 0) + (pa.byteOffset || 0) + pa.count * 12).buffer);
    const prims = json.meshes[0].primitives.map(p => {
      const a = accessor(p.indices), v = view(a), start = binStart + (v.byteOffset || 0) + (a.byteOffset || 0);
      const Ctor = a.componentType === 5125 ? Uint32Array : Uint16Array, size = Ctor.BYTES_PER_ELEMENT;
      return { mat: p.material, tri: Uint32Array.from(new Ctor(u8.slice(start, start + a.count * size).buffer)) };
    });
    return { json, positions, prims };
  }

  // ---- one midpoint subdivision: enough vertices around the cap for a smooth hook ----
  function prepare(source) {
    const P = Array.from(source.positions, Number);
    let nv = source.positions.length / 3;
    const cache = new Map();
    const mid = (a, b) => {
      const k = Math.min(a, b) * 1e5 + Math.max(a, b);
      let m = cache.get(k);
      if (m === undefined) { m = nv++; cache.set(k, m); for (let c = 0; c < 3; c++) P.push((P[a * 3 + c] + P[b * 3 + c]) / 2); }
      return m;
    };
    const prims = source.prims.map(pr => {
      const o = [], T = pr.tri;
      for (let i = 0; i < T.length; i += 3) {
        const x = T[i], y = T[i + 1], z = T[i + 2], ab = mid(x, y), bc = mid(y, z), ca = mid(z, x);
        o.push(x, ab, ca, ab, y, bc, ca, bc, z, ab, bc, ca);
      }
      return { mat: pr.mat, tri: Uint32Array.from(o) };
    });
    let ymin = Infinity, ymax = -Infinity;
    for (let i = 1; i < source.positions.length; i += 3) { ymin = Math.min(ymin, source.positions[i]); ymax = Math.max(ymax, source.positions[i]); }
    return { count: nv, base: Float64Array.from(P), prims, sourceHeight: ymax - ymin };
  }

  // ---- the deformation ----
  function deform(prep, settings) {
    const S = { ...DEFAULTS, ...settings }, NV = prep.count, PB = prep.base;
    const ax = S.axis === 'z' ? 2 : 0, sd = S.axis === 'z' ? 0 : 2; // flatten axis / the sideways axis that widens
    const sz = S.zscale, C = [CAP[0], CAP[1], CAP[2] * sz], L = Math.hypot(C[0], C[1], C[2]), U = [C[0] / L, C[1] / L, C[2] / L];
    const T = new Float64Array(NV), O = [new Float64Array(NV), new Float64Array(NV), new Float64Array(NV)], DI = new Float64Array(NV);
    let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < NV; i++) {
      const x = PB[i * 3], y = PB[i * 3 + 1], z = PB[i * 3 + 2] * sz, t = x * U[0] + y * U[1] + z * U[2];
      T[i] = t; O[0][i] = x - t * U[0]; O[1][i] = y - t * U[1]; O[2][i] = z - t * U[2];
      DI[i] = Math.hypot(x - C[0], y - C[1], z - C[2]);
      if (t < tmin) tmin = t; if (t > tmax) tmax = t;
    }
    // Centre of the wing's sideways extent per bone-distance bin: widening scales about it, so the wing grows evenly.
    const NB = 60, bw = (tmax - tmin) / (NB - 1) || 1, osd = O[sd], oax = O[ax];
    const lo = new Float64Array(NB).fill(Infinity), hi = new Float64Array(NB).fill(-Infinity);
    for (let i = 0; i < NV; i++) {
      const b = Math.max(0, Math.min(NB - 2, Math.floor((T[i] - tmin) / bw)));
      if (osd[i] < lo[b]) lo[b] = osd[i]; if (osd[i] > hi[b]) hi[b] = osd[i];
    }
    const cen = [], bc = [];
    for (let b = 0; b < NB - 1; b++) if (hi[b] > -Infinity) { cen.push((lo[b] + hi[b]) / 2); bc.push(tmin + (b + 0.5) * bw); }
    const centre = t => {
      if (t <= bc[0]) return cen[0];
      for (let k = 1; k < bc.length; k++) if (t <= bc[k]) { const f = (t - bc[k - 1]) / (bc[k] - bc[k - 1]); return cen[k - 1] + (cen[k] - cen[k - 1]) * f; }
      return cen[cen.length - 1];
    };
    const positions = new Float32Array(NV * 3), pinch = new Float32Array(NV);
    const rampSpan = Math.max(1e-6, S.ramp1 - S.ramp0), flatSpan = Math.max(1e-6, S.flat1 - S.flat0);
    for (let i = 0; i < NV; i++) {
      const t = T[i], w = smooth(1 - DI[i] / S.R), tn = t + S.D * w;
      const g = 1 + smooth((t - S.ramp0) / rampSpan) * (S.G - 1), c = centre(t), wf = smooth((t - S.flat0) / flatSpan);
      pinch[i] = wf;
      const o = [O[0][i], O[1][i], O[2][i]];
      o[sd] = c + (o[sd] - c) * g;
      o[ax] *= 1 - (1 - S.eps) * wf;
      positions[i * 3] = tn * U[0] + o[0]; positions[i * 3 + 1] = tn * U[1] + o[1]; positions[i * 3 + 2] = tn * U[2] + o[2];
    }
    return { positions, pinch, capLandmark: { x: C[0], y: C[1], z: C[2] }, fitHeight: prep.sourceHeight };
  }

  function computeNormals(positions, prims) {
    const n = new Float64Array(positions.length);
    for (const pr of prims) {
      const T = pr.tri;
      for (let i = 0; i < T.length; i += 3) {
        const a = T[i] * 3, b = T[i + 1] * 3, c = T[i + 2] * 3;
        const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; // Area-weighted face normal.
        for (const v of [a, b, c]) { n[v] += nx; n[v + 1] += ny; n[v + 2] += nz; }
      }
    }
    const out = new Float32Array(n.length);
    for (let i = 0; i < n.length; i += 3) {
      const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
      out[i] = n[i] / l; out[i + 1] = n[i + 1] / l; out[i + 2] = n[i + 2] / l;
    }
    return out;
  }

  function minMax(a, n) {
    const mn = Array(n).fill(Infinity), mx = Array(n).fill(-Infinity);
    for (let i = 0; i < a.length; i += n) for (let c = 0; c < n; c++) { if (a[i + c] < mn[c]) mn[c] = a[i + c]; if (a[i + c] > mx[c]) mx[c] = a[i + c]; }
    return [mn, mx];
  }

  // ---- marked attachment area ----
  // settings.attach = { c:[x,y,z], r } marks a spot on the shaped wing (hand-local, same space as the GLB positions). Vertices
  // within r get a smooth 0..1 weight (_ATTACH); the summary (weighted centre, mean outward normal, edge direction) is what a
  // portrait-side attach step needs to line the area up with a portrait cut edge. null attach = all zero weights, summary null.
  function attachArea(positions, normals, attach) {
    const n = positions.length / 3, weights = new Float32Array(n);
    const c = attach && Array.isArray(attach.c) && attach.c.every(Number.isFinite) ? attach.c : null, r = Number(attach && attach.r);
    if (!c || !(r > 0)) return { weights, summary: null };
    let sw = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < n; i++) {
      const dx = positions[i * 3] - c[0], dy = positions[i * 3 + 1] - c[1], dz = positions[i * 3 + 2] - c[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d >= r) continue;
      const w = smooth(1 - d / r); weights[i] = w; sw += w;
      cx += positions[i * 3] * w; cy += positions[i * 3 + 1] * w; cz += positions[i * 3 + 2] * w;
      nx += normals[i * 3] * w; ny += normals[i * 3 + 1] * w; nz += normals[i * 3 + 2] * w;
    }
    if (!sw) return { weights, summary: null };
    const nl = Math.hypot(nx, ny, nz) || 1;
    return { weights, summary: { center: { x: cx / sw, y: cy / sw, z: cz / sw }, normal: { x: nx / nl, y: ny / nl, z: nz / nl }, radius: r, weight: sw } };
  }

  // ---- GLB out ----
  function buildGlb(source, prep, result, settings) {
    const NV = prep.count, normals = computeNormals(result.positions, prep.prims);
    const attach = attachArea(result.positions, normals, settings && settings.attach);
    const chunks = [result.positions, normals, result.pinch, attach.weights, ...prep.prims.map(p => p.tri)], targets = [34962, 34962, 34962, 34962, 34963, 34963];
    const views = [], parts = [];
    let off = 0;
    chunks.forEach((c, i) => {
      const pad = (4 - off % 4) % 4;
      if (pad) { parts.push(new Uint8Array(pad)); off += pad; }
      views.push({ buffer: 0, byteOffset: off, byteLength: c.byteLength, target: targets[i] });
      parts.push(new Uint8Array(c.buffer, c.byteOffset, c.byteLength)); off += c.byteLength;
    });
    const binLen = off + (4 - off % 4) % 4;
    const [pmn, pmx] = minMax(result.positions, 3), [nmn, nmx] = minMax(normals, 3);
    const j = JSON.parse(JSON.stringify(source.json));
    j.bufferViews = views;
    j.accessors = [
      { bufferView: 0, componentType: 5126, count: NV, type: 'VEC3', min: pmn, max: pmx },
      { bufferView: 1, componentType: 5126, count: NV, type: 'VEC3', min: nmn, max: nmx },
      { bufferView: 2, componentType: 5126, count: NV, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 3, componentType: 5126, count: NV, type: 'SCALAR', min: [0], max: [1] },
    ];
    prep.prims.forEach((p, k) => {
      let mn = Infinity, mx = -Infinity;
      for (const v of p.tri) { if (v < mn) mn = v; if (v > mx) mx = v; }
      j.accessors.push({ bufferView: 4 + k, componentType: 5125, count: p.tri.length, type: 'SCALAR', min: [mn], max: [mx] });
    });
    j.meshes[0].primitives.forEach((p, k) => { p.attributes = { POSITION: 0, NORMAL: 1, _PINCH: 2, _ATTACH: 3 }; p.indices = 4 + k; }); // _PINCH: 1 where the surface was thinned (weights for a later attach-to-portrait step).
    j.buffers[0].byteLength = binLen;
    j.scenes[0].extras = { ...(j.scenes[0].extras || {}), wristLandmark: result.capLandmark, fitHeight: result.fitHeight, wingShaper: { ...DEFAULTS, ...settings }, attachArea: attach.summary };
    let js = new TextEncoder().encode(JSON.stringify(j));
    const jp = (4 - js.length % 4) % 4;
    if (jp) { const t = new Uint8Array(js.length + jp).fill(32); t.set(js); js = t; }
    const total = 12 + 8 + js.length + 8 + binLen, out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
    dv.setUint32(12, js.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(js, 20);
    let p = 20 + js.length;
    dv.setUint32(p, binLen, true); dv.setUint32(p + 4, 0x004e4942, true); p += 8;
    let o = 0; for (const part of parts) { out.set(part, p + o); o += part.length; }
    return out;
  }

  // Convenience: GLB bytes in -> shaped GLB bytes out.
  function shapeGlb(glbBytes, settings) {
    const source = parseGlb(glbBytes), prep = prepare(source), result = deform(prep, settings);
    return { glb: buildGlb(source, prep, result, settings), result, prep };
  }

  return { CAP, DEFAULTS, SPEC, parseGlb, prepare, deform, computeNormals, attachArea, buildGlb, shapeGlb };
});
