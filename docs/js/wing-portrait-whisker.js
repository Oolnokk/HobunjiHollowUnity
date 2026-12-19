// Wing portrait whisker (window.HobunjiWingWhisker).
//
// Decides how long the Kenkari / Rakako'an wing may be so it extends as far as it can WITHOUT touching the
// portrait's opaque art. It replaces the old "closer to the shoulder than N wings" rule (js/kenkari-wing-shape-keys.js
// uses the answer as its driver).
//
//  * One-time bake, per portrait (re-baked only when its canvas or outfit changes): the portrait's alpha is reduced to a
//    small mask and turned into a distance field (distance from any point of the portrait plane to the nearest opaque
//    pixel, in plane units). No per-frame image work.
//  * Per-frame whisker: the wing's own SPINE (its centreline in the side view, the curve that drifts toward the back as it
//    rises), carried through the hand's live pose into portrait-plane coordinates. Samples along it read the distance
//    field. The whisker's tip is a sphere (`margin` = its radius): it touches when the 3D distance to opaque art is under the radius
//    while the spine is BEHIND the card by more than `clearance`: there the wing would be hidden by, or cut off by, the portrait. On or in front of the card is fine (the grip itself sits on it). The wing may be as long as the spine
//    got before contact (never longer than the way to the shoulder; the arm bridges the rest). Art-free space is always clear.
//
// The pure core (bakeMask, sample, whisker) has no three.js or DOM dependency so tests run it directly.
(function (global) {
  'use strict';
  if (global.HobunjiWingWhisker) return;
  const MAX_PX = 96; // Mask resolution: enough for a silhouette, trivial to bake and sample.
  const OPAQUE = 0.2; // Averaged coverage at or above this counts as opaque (thin features survive the downsample).

  // alpha01: Float32Array/Uint8Array of w*h (>= OPAQUE = opaque). Returns {w,h,dist,unitX,unitY,modelW,modelH}.
  // dist: distance (plane units) to the nearest opaque pixel, 0 inside art. Two-pass 3x3 chamfer (1, sqrt2).
  function bakeMask(alpha01, w, h, modelW, modelH) {
    const inf = 1e9, d = new Float32Array(w * h), unitX = modelW / w, unitY = modelH / h, s2 = Math.SQRT2;
    for (let i = 0; i < w * h; i++) d[i] = alpha01[i] >= OPAQUE ? 0 : inf;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) { v = Math.min(v, d[i - w] + 1); if (x > 0) v = Math.min(v, d[i - w - 1] + s2); if (x < w - 1) v = Math.min(v, d[i - w + 1] + s2); }
      d[i] = v;
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x; let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < h - 1) { v = Math.min(v, d[i + w] + 1); if (x < w - 1) v = Math.min(v, d[i + w + 1] + s2); if (x > 0) v = Math.min(v, d[i + w - 1] + s2); }
      d[i] = v;
    }
    const unit = (unitX + unitY) / 2; // Pixels are near-square; distances are in plane units.
    for (let i = 0; i < d.length; i++) d[i] = d[i] >= inf ? inf : d[i] * unit;
    return { w, h, dist: d, unitX, unitY, modelW, modelH };
  }

  // Distance (plane units) from plane-local (x, y) to the nearest opaque art. Off the mask = far.
  function sample(grid, x, y) {
    const fx = (x / grid.modelW + 0.5) * grid.w - 0.5, fy = (0.5 - y / grid.modelH) * grid.h - 0.5;
    if (!(fx >= -1 && fy >= -1 && fx <= grid.w && fy <= grid.h)) return 1e9;
    const x0 = Math.max(0, Math.min(grid.w - 1, Math.floor(fx))), y0 = Math.max(0, Math.min(grid.h - 1, Math.floor(fy)));
    const x1 = Math.min(grid.w - 1, x0 + 1), y1 = Math.min(grid.h - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0)), d = grid.dist;
    return (d[y0 * grid.w + x0] * (1 - tx) + d[y0 * grid.w + x1] * tx) * (1 - ty) + (d[y1 * grid.w + x0] * (1 - tx) + d[y1 * grid.w + x1] * tx) * ty;
  }

  // Spine samples in plane-local coordinates: flat [x, y, z, x, y, z, ...], base first. The whisker's end is a SPHERE of
  // radius `radius` swept along the spine. Its gap to the portrait is continuous in all three axes: the distance from the sphere
  // to the nearest opaque pixel (sdf - radius) while it is behind the card, and clear on or in front of the card (z > -clearance).
  // gap = max(sdf - radius, z + clearance), so it never jumps when the tip crosses an edge or the card plane.
  // The allowed length is where the gap first reaches 0, interpolated between samples (not snapped to a sample).
  // Returns {fraction (0..1 of the spine before contact), contact}.
  function gapAt(grid, pts, i, radius, clearance) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2], d = sample(grid, x, y);
    return Math.max(d - radius, z + clearance);
  }
  function whisker(grid, pts, count, radius, clearance) {
    let prevGap = 0, prevT = 0;
    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0, gap = gapAt(grid, pts, i, radius, clearance);
      if (gap <= 0) {
        if (i === 0) return { fraction: 0, contact: true };
        const k = prevGap / (prevGap - gap); // Linear crossing between the last clear sample and this one.
        return { fraction: prevT + (t - prevT) * k, contact: true };
      }
      prevGap = gap; prevT = t;
    }
    return { fraction: 1, contact: false };
  }

  // ---- three.js / DOM wrapper ----
  const cache = new WeakMap(); // avatar root -> { canvas, grid }
  let T = null, S = null;
  function scratch() {
    if (S) return S;
    T = global.THREE;
    if (!T?.Matrix4) return null; // A page that only imports three as a module has no global: the whisker stays off (callers fall back to the distance rule).
    S = { inv: new T.Matrix4(), m: new T.Matrix4(), a: new T.Vector3() };
    return S;
  }
  function planeFor(root) {
    return root?.userData?.neckRig?.skinnedPlane || global.PNGPlaneAvatar?.portraitFaceMeshes?.(root)?.[0] || null;
  }
  function gridFor(root) {
    const canvas = root?.userData?.sourceCanvas, c = cache.get(root);
    if (!canvas?.width) return null;
    if (c && c.canvas === canvas && !c.stale) return c.grid;
    const modelW = Number(root.userData.portraitModelWidth), modelH = Number(root.userData.portraitModelHeight);
    if (!(modelW > 0 && modelH > 0) || !global.document) return c?.grid || null;
    const k = Math.max(1, Math.ceil(Math.max(canvas.width, canvas.height) / MAX_PX)), w = Math.ceil(canvas.width / k), h = Math.ceil(canvas.height / k);
    const small = global.document.createElement('canvas'); small.width = w; small.height = h;
    const ctx = small.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0, w, h); // Averaging downsample: coverage, so thin art survives.
    const data = ctx.getImageData(0, 0, w, h).data, alpha = new Float32Array(w * h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3] / 255;
    const grid = bakeMask(alpha, w, h, modelW, modelH);
    cache.set(root, { canvas, grid, stale: false });
    return grid;
  }
  function invalidate(root) { const c = root && cache.get(root); if (c) c.stale = true; } // Outfit/portrait changed: re-bake on next use.

  // root: the avatar root; mesh: the wing mesh (its matrixWorld carries the live hand pose); spine: flat source-space samples
  // [x, y, z, ...] of the full wing's spine, base first. opts: {margin, clearance} as fractions of the portrait height.
  const result = { fraction: 1, contact: false, baked: false };
  let plane3 = null;
  function spineFraction(root, mesh, spine, opts, pre) {
    const plane = planeFor(root), grid = plane && gridFor(root);
    if (!grid || !mesh) return null;
    const s = scratch(), n = spine.length / 3;
    if (!s) return null;
    if (!plane3 || plane3.length < spine.length) plane3 = new Float32Array(spine.length);
    plane.updateWorldMatrix?.(true, false);
    s.inv.copy(plane.matrixWorld).invert();
    s.m.multiplyMatrices(s.inv, mesh.matrixWorld); // Source space -> portrait-plane space in one matrix: the mask's frame.
    if (pre) s.m.multiply(pre); // Optional source-space correction applied first (see HobunjiWingShapeKeys: the full-length aim).
    for (let i = 0; i < n; i++) {
      s.a.set(spine[i * 3], spine[i * 3 + 1], spine[i * 3 + 2]).applyMatrix4(s.m);
      plane3[i * 3] = s.a.x; plane3[i * 3 + 1] = s.a.y; plane3[i * 3 + 2] = s.a.z;
    }
    const w = whisker(grid, plane3, n, opts.margin * grid.modelH, opts.clearance * grid.modelH);
    result.fraction = w.fraction; result.contact = w.contact; result.baked = true;
    return result;
  }

  // Outline test support: prepare(root, mesh, opts, out) captures the mesh-source -> portrait-plane matrix and the sphere/clearance in
  // plane units (out is reused; returns null without a portrait); gap(prep, x, y, z) is the continuous gap of a source-space point
  // (<= 0 = touching: near opaque art while behind the card). The wing's own outline points go through this instead of a spine.
  function prepare(root, mesh, opts, out, pre) {
    const plane = planeFor(root), grid = plane && gridFor(root);
    if (!grid || !mesh) return null;
    const s = scratch();
    if (!s) return null;
    plane.updateWorldMatrix?.(true, false);
    s.inv.copy(plane.matrixWorld).invert();
    s.m.multiplyMatrices(s.inv, mesh.matrixWorld);
    if (pre) s.m.multiply(pre);
    out.grid = grid; out.radius = opts.margin * grid.modelH; out.clearance = opts.clearance * grid.modelH;
    if (!out.e) out.e = new Float64Array(16);
    for (let i = 0; i < 16; i++) out.e[i] = s.m.elements[i];
    return out;
  }
  function gap(prep, x, y, z) {
    const e = prep.e;
    const px = e[0] * x + e[4] * y + e[8] * z + e[12], py = e[1] * x + e[5] * y + e[9] * z + e[13], pz = e[2] * x + e[6] * y + e[10] * z + e[14];
    return Math.max(sample(prep.grid, px, py) - prep.radius, pz + prep.clearance);
  }

  // World-space tip sphere for visualisation: the spine point at `fraction` (0..1, interpolated) through the wing mesh's pose, and
  // the sphere radius (opts.margin of the portrait height, scaled by the plane's world scale). out: {x, y, z, r}. False without a portrait.
  function tipSphere(root, mesh, spine, fraction, opts, out) {
    const plane = planeFor(root), grid = plane && gridFor(root);
    if (!grid || !mesh || !spine?.length) return false;
    const s = scratch();
    if (!s) return false;
    const n = spine.length / 3, f = Math.max(0, Math.min(1, fraction)) * (n - 1), i0 = Math.min(n - 2, Math.floor(f)), k = f - i0;
    const a = i0 * 3, b = a + 3;
    s.a.set(spine[a] + (spine[b] - spine[a]) * k, spine[a + 1] + (spine[b + 1] - spine[a + 1]) * k, spine[a + 2] + (spine[b + 2] - spine[a + 2]) * k).applyMatrix4(mesh.matrixWorld);
    plane.updateWorldMatrix?.(true, false);
    out.x = s.a.x; out.y = s.a.y; out.z = s.a.z; out.r = opts.margin * grid.modelH * plane.matrixWorld.getMaxScaleOnAxis();
    return true;
  }

  global.HobunjiWingWhisker = { prepare, gap, tipSphere, bakeMask, sample, whisker, spineFraction, invalidate, gridFor, OPAQUE };
})(typeof window === 'undefined' ? globalThis : window);
