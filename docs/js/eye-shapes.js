// Custom neutral eye shapes: the drawing rules shared by the eye limits tool
// (docs/tools/eye-expression-editor) and, later, the portrait renderer.
// Everything is in head-sprite pixels (234×173, the frame every head, ur-head,
// eyepatch and goggle PNG shares). Art and default shapes come from
// scripts/build-eye-assets.py → config/eye-geometry.json; the allowed ranges
// from config/eye-limits.json.
//
// A custom eye is stored as offsets from the species default:
//   mask   { upper:{x,y,rot}, lower:{x,y,rot,curve} }   eyelid cut-outs
//   spline { points:[[dx,dy]×3], curves:[c0,c1] }       drawn eyes
//   stripe the same, with points[0] pinned to the face-disk edge
// A stripe value also carries `thickness`, the middle's multiplier (1 = as
// drawn), and `tip`, the inner end's thickness as a percentage of the middle's.
// Engh-sho's drawn slits have `thickness` too, with `ends`: [outer, inner] as
// percentages of the middle (unset = as drawn).
// A look is { mirrored, left, right }; "left"/"right" are screen sides.
(function (global) {
  'use strict';

  const SIDES = ['left', 'right'];
  const WOBBLE_PX = 0.4;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const smooth = t => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

  // Seeded value noise, same construction as the verdigris edge (tool-metal-recolor.js).
  function hashUnit(i, seed) {
    let h = (i ^ (seed >>> 0)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function noise(x, seed) {
    const i = Math.floor(x), a = hashUnit(i, seed) * 2 - 1, b = hashUnit(i + 1, seed) * 2 - 1;
    return a + (b - a) * smooth(x - i);
  }

  // Quadratic control point whose curve peaks `curve` px above (positive) the chord.
  function controlPoint(a, b, curve) {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy) || 1;
    let nx = -dy / length, ny = dx / length;
    if (ny > 0 || (ny === 0 && nx > 0)) { nx = -nx; ny = -ny; }
    return [(a[0] + b[0]) / 2 + nx * curve * 2, (a[1] + b[1]) / 2 + ny * curve * 2];
  }

  // Samples along both segments: position, unit tangent, arc length and radius.
  function samplePath(points, curves, radii, perSegment = 24) {
    const out = [];
    let length = 0;
    for (let seg = 0; seg < 2; seg++) {
      const a = points[seg], b = points[seg + 1], c = controlPoint(a, b, curves[seg]);
      for (let i = seg ? 1 : 0; i <= perSegment; i++) {
        const t = i / perSegment, u = 1 - t;
        const x = u * u * a[0] + 2 * u * t * c[0] + t * t * b[0];
        const y = u * u * a[1] + 2 * u * t * c[1] + t * t * b[1];
        let tx = 2 * u * (c[0] - a[0]) + 2 * t * (b[0] - c[0]);
        let ty = 2 * u * (c[1] - a[1]) + 2 * t * (b[1] - c[1]);
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl; ty /= tl;
        const previous = out[out.length - 1];
        if (previous) length += Math.hypot(x - previous.x, y - previous.y);
        const r = radii ? radii[seg] + (radii[seg + 1] - radii[seg]) * t : 0;
        out.push({ x, y, tx, ty, s: length, r });
      }
    }
    return out;
  }

  // The drawn thickness of an end point, as a percentage of the middle one.
  const drawnEnd = (radii, end) => radii[end * 2] / radii[1] * 100;

  function radiiFor(radii, offsets) {
    const middle = radii[1] * (offsets?.thickness || 1);
    const end = i => middle * (offsets?.ends?.[i] ?? drawnEnd(radii, i)) / 100;
    return [end(0), middle, end(1)];
  }

  function applyOffsets(base, offsets) {
    return {
      points: base.points.map((p, i) => [p[0] + (offsets?.points?.[i]?.[0] || 0), p[1] + (offsets?.points?.[i]?.[1] || 0)]),
      curves: base.curves.map((c, i) => c + (offsets?.curves?.[i] || 0)),
      radii: base.radii && radiiFor(base.radii, offsets),
    };
  }

  // Black hand-drawn stroke as antialiased RGBA in its own bounding box.
  // `thin` (< 1) narrows the line, which is all a blink is.
  function renderStroke(eye, { seed = 1, wobble = WOBBLE_PX, thin = 1 } = {}) {
    const path = samplePath(eye.points, eye.curves, eye.radii);
    for (const p of path) {
      const bend = (noise(p.s * 0.22, seed) * 0.72 + noise(p.s * 0.75, seed + 202) * 0.28) * wobble;
      p.x -= p.ty * bend; p.y += p.tx * bend;
      p.r = Math.max(0.35, (p.r + noise(p.s * 0.4, seed + 101) * wobble * 0.6) * thin);
    }
    const pad = Math.max(...path.map(p => p.r)) + 2;
    const x = Math.floor(Math.min(...path.map(p => p.x)) - pad), y = Math.floor(Math.min(...path.map(p => p.y)) - pad);
    const width = Math.ceil(Math.max(...path.map(p => p.x)) + pad) - x + 1;
    const height = Math.ceil(Math.max(...path.map(p => p.y)) + pad) - y + 1;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      let best = -1e9;
      for (const p of path) {
        const d = p.r - Math.hypot(x + i - p.x, y + j - p.y);
        if (d > best) best = d;
      }
      data[(j * width + i) * 4 + 3] = clamp(best + 0.5, 0, 1) * 255;
    }
    return { x, y, width, height, data };
  }

  // ── Eyelid masks ─────────────────────────────────────────
  // Resting lids sit just outside the eye and cut nothing. Positive x is screen
  // right, positive y is down, positive curve bulges up (convex lower lid).
  function lidOutline(eye, which, value = {}) {
    const dir = which === 'upper' ? -1 : 1;
    const cx = eye.cx + (value.x || 0), cy = eye.cy + dir * (eye.ry + 1) + (value.y || 0);
    const angle = (value.rot || 0) * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    const half = eye.rx * 1.9, depth = eye.ry * 4, curve = which === 'lower' ? (value.curve || 0) : 0;
    const at = (u, v) => [cx + u * cos - v * sin, cy + u * sin + v * cos];
    return { start: at(-half, 0), control: at(0, -curve * 2), end: at(half, 0), farEnd: at(half, dir * depth), farStart: at(-half, dir * depth) };
  }

  // Punches both lids out of one dot eye on `ctx`, clipped so the nose/beak is left alone.
  function cutLids(ctx, eye, value) {
    for (const which of ['upper', 'lower']) {
      const o = lidOutline(eye, which, value?.[which]);
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(eye.cx, eye.cy, eye.rx + 2.8, eye.ry + 3, 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.moveTo(...o.start);
      ctx.quadraticCurveTo(...o.control, ...o.end);
      ctx.lineTo(...o.farEnd);
      ctx.lineTo(...o.farStart);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  // ── Tletingan stripes ────────────────────────────────────
  // How far each disk pixel is from the disk's silhouette, up to `cap`.
  function rimDepth(disk, cap = 5) {
    const { width, height, data } = disk;
    const depth = new Float32Array(width * height);
    const clear = (x, y) => x < 0 || y < 0 || x >= width || y >= height || data[(y * width + x) * 4 + 3] < 128;
    const near = [];
    for (let y = -cap; y <= cap; y++) for (let x = -cap; x <= cap; x++) if (x * x + y * y <= cap * cap) near.push([x, y, Math.hypot(x, y)]);
    near.sort((a, b) => a[2] - b[2]);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (clear(x, y)) continue;
      const hit = near.find(n => clear(x + n[0], y + n[1]));
      depth[y * width + x] = hit ? hit[2] : cap;
    }
    return depth;
  }

  // Split a stripe into what bends. Along `edge` (the disk-edge curve it follows,
  // from eye-geometry.json) only a hairline around `root` stays put, as far each
  // way as the curve's nearer end. The grey paint is carried across the rim ink
  // to that hairline and nowhere else: the mesh between them stretches
  // however far the stripe moves, so no gap can open.
  function prepareStripe(stripe, disk, edge, root = edge[edge.length >> 1]) {
    const { width, height } = stripe;
    const fromRoot = p => Math.hypot(p[0] - root[0], p[1] - root[1]);
    const span = Math.min(fromRoot(edge[0]), fromRoot(edge[edge.length - 1]));
    const held = edge.filter(p => fromRoot(p) <= span);
    const paint = [];
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    // The grey paint without its ink: what gets bent before the outline is redrawn.
    const fill = { width, height, data: new Uint8ClampedArray(stripe.data) };
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (Math.max(fill.data[o], fill.data[o + 1], fill.data[o + 2]) < 35) fill.data[o + 3] = 0;
      if (fill.data[o + 3] >= 128) paint.push(x, y);
    }
    const depth = rimDepth(disk), outline = 3.5;
    const painted = new Uint8ClampedArray(fill.data);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, d = depth[y * width + x];
      if (fill.data[o + 3] >= 128 || !d || d > outline || !held.some(p => Math.hypot(p[0] - x, p[1] - y) <= outline)) continue;
      let best = Infinity, from = -1;
      for (let i = 0; i < paint.length; i += 2) {
        // Copy solid grey, not the art's darkening toward its outline.
        if (Math.max(fill.data[(paint[i + 1] * width + paint[i]) * 4], fill.data[(paint[i + 1] * width + paint[i]) * 4 + 1]) < 46) continue;
        const gap = (paint[i] - x) ** 2 + (paint[i + 1] - y) ** 2;
        if (gap < best) { best = gap; from = (paint[i + 1] * width + paint[i]) * 4; }
      }
      if (from >= 0 && Math.sqrt(best) <= outline + 1) for (let c = 0; c < 4; c++) painted[o + c] = fill.data[from + c];
    }
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!painted[(y * width + x) * 4 + 3]) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return { stripe, disk, depth, held, root, fill: { width, height, data: painted }, bounds: { x0, y0, x1, y1 } };
  }

  function bilinear(image, x, y, out, o) {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    let r = 0, g = 0, b = 0, a = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const px = x0 + i, py = y0 + j;
      if (px < 0 || py < 0 || px >= image.width || py >= image.height) continue;
      const k = (py * image.width + px) * 4, w = (i ? fx : 1 - fx) * (j ? fy : 1 - fy) * image.data[k + 3] / 255;
      r += image.data[k] * w; g += image.data[k + 1] * w; b += image.data[k + 2] * w; a += w;
    }
    if (a <= 0) return;
    out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a * 255;
  }

  function drawTriangle(source, out, a, b, c) {
    const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
    if (Math.abs(area) < 1e-6) return;
    const { width, height, data } = out, sample = [0, 0, 0, 0];
    for (let y = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y))); y <= Math.min(height - 1, Math.floor(Math.max(a.y, b.y, c.y))); y++) {
      for (let x = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x))); x <= Math.min(width - 1, Math.floor(Math.max(a.x, b.x, c.x))); x++) {
        const u = ((b.x - x) * (c.y - y) - (c.x - x) * (b.y - y)) / area;
        const v = ((c.x - x) * (a.y - y) - (a.x - x) * (c.y - y)) / area;
        const t = 1 - u - v;
        if (u < -1e-6 || v < -1e-6 || t < -1e-6) continue;
        sample[3] = 0;
        bilinear(source, u * a.u + v * b.u + t * c.u, u * a.v + v * b.v + t * c.v, sample, 0);
        const o = (y * width + x) * 4;
        // Where the sheet folds over itself, the more solid paint wins.
        if (sample[3] > data[o + 3]) for (let k = 0; k < 4; k++) data[o + k] = sample[k];
      }
    }
  }

  // Ink the outline back around a bent fill, so it keeps one width at any
  // bend or thickness.
  function inkOutline(fill, disk, depth, width, box) {
    const { width: w, height: h } = fill;
    const inside = [];
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const a = fill.data[(y * w + x) * 4 + 3];
      if (a >= 64) inside.push(x, y, 1 - a / 255); // Part-covered pixels sit that much further out.
    }
    const data = new Uint8ClampedArray(w * h * 4);
    const pad = Math.ceil(width) + 1;
    for (let y = Math.max(0, box.y0 - pad); y <= Math.min(h - 1, box.y1 + pad); y++) for (let x = Math.max(0, box.x0 - pad); x <= Math.min(w - 1, box.x1 + pad); x++) {
      const o = (y * w + x) * 4;
      let near = 1e9;
      for (let i = 0; i < inside.length; i += 3) {
        const dx = inside[i] - x, dy = inside[i + 1] - y;
        if (dx * dx + dy * dy < near * near) near = Math.min(near, Math.sqrt(dx * dx + dy * dy) + inside[i + 2]);
      }
      const ink = clamp(width + 0.5 - near, 0, 1), paint = fill.data[o + 3] / 255;
      const alpha = paint + ink * (1 - paint);
      if (!alpha) continue;
      const rim = clamp(3.5 - depth[y * w + x], 0, 1); // The disk's own rim stays ink.
      for (let c = 0; c < 3; c++) data[o + c] = fill.data[o + c] * paint / alpha * (1 - rim);
      data[o + 3] = Math.min(alpha * 255, disk.data[o + 3]);
    }
    return { width: w, height: h, data };
  }

  // Bend the stripe from its default spline onto the customized one. Returns a
  // full-frame RGBA layer to draw over the eyeless disk. `thin` (< 1) is a blink.
  function warpStripe(prepared, base, offsets, { thin = 1 } = {}) {
    const { stripe, disk, depth, fill, root, bounds } = prepared;
    const { width, height } = stripe;
    const moved = applyOffsets({ ...base, radii: null }, { points: [null, offsets?.points?.[1], offsets?.points?.[2]], curves: offsets?.curves });
    const thickness = offsets?.thickness || 1, tip = (offsets?.tip ?? 100) / 100;
    const from = samplePath(base.points, base.curves, null), to = samplePath(moved.points, moved.curves, null);
    const total = from[from.length - 1].s;
    const middle = from[(from.length - 1) / 2].s; // The samples split evenly between the two segments.
    const changed = thin !== 1 || thickness !== 1 || tip !== 1 || moved.points.some((p, i) => p[0] !== base.points[i][0] || p[1] !== base.points[i][1]) || moved.curves.some((c, i) => c !== base.curves[i]);
    if (!changed) return { width, height, data: new Uint8ClampedArray(stripe.data) };
    // The middle node also carries the root half along with it, not just in
    // proportion to the distance from the root.
    const half = (to.length - 1) / 2;
    const shift = to.map((p, i) => {
      const lead = i < half ? (i / half) * (1 - i / half) : 0;
      return [p.x - from[i].x + lead * (moved.points[1][0] - base.points[1][0]), p.y - from[i].y + lead * (moved.points[1][1] - base.points[1][1])];
    });
    // A blink narrows toward the spine, so it holds less of the edge.
    const held = thin < 1 ? prepared.held.filter(p => Math.hypot(p[0] - root[0], p[1] - root[1]) <= 7) : prepared.held;
    const falloff = 3.5; // Only the edge itself is held.

    // Where the sheet's vertex at source pixel (x, y) ends up.
    const vertex = (x, y) => {
      let dx = 0, dy = 0, sum = 0, near = from[0], best = Infinity;
      for (let i = 0; i < from.length; i++) {
        const d = (x - from[i].x) ** 2 + (y - from[i].y) ** 2;
        if (d < best) { best = d; near = from[i]; }
        const k = 1 / (d + 24) ** 1.25; // Broad, so each node moves a wide patch.
        dx += shift[i][0] * k; dy += shift[i][1] * k; sum += k;
      }
      let toEdge = falloff;
      for (const p of held) toEdge = Math.min(toEdge, Math.hypot(p[0] - x, p[1] - y));
      const w = smooth(toEdge / falloff);
      // The middle's thickness up to the middle point, then toward the tip's share of it.
      const toTip = smooth((near.s - middle) / ((total - middle) || 1));
      const across = -(x - near.x) * near.ty + (y - near.y) * near.tx;
      const extra = across * (thickness * (1 + (tip - 1) * toTip) * thin - 1);
      return { u: x, v: y, x: x + (dx / sum - near.ty * extra) * w, y: y + (dy / sum + near.tx * extra) * w };
    };

    const out = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    const x0 = bounds.x0 - 1, y0 = bounds.y0 - 1, columns = bounds.x1 - x0 + 2;
    const mesh = [];
    for (let y = y0; y <= bounds.y1 + 1; y++) for (let x = x0; x <= bounds.x1 + 1; x++) mesh.push(vertex(x, y));
    const solid = p => p.u >= 0 && p.v >= 0 && p.u < width && p.v < height && fill.data[(p.v * width + p.u) * 4 + 3] > 0;
    const box = { x0: width, y0: height, x1: 0, y1: 0 };
    for (let j = 0; j + 1 < mesh.length / columns; j++) for (let i = 0; i + 1 < columns; i++) {
      const k = j * columns + i, quad = [mesh[k], mesh[k + 1], mesh[k + columns + 1], mesh[k + columns]];
      if (!quad.some(solid)) continue;
      drawTriangle(fill, out, quad[0], quad[1], quad[2]);
      drawTriangle(fill, out, quad[0], quad[2], quad[3]);
      for (const p of quad) {
        box.x0 = Math.max(0, Math.min(box.x0, Math.floor(p.x))); box.y0 = Math.max(0, Math.min(box.y0, Math.floor(p.y)));
        box.x1 = Math.min(width - 1, Math.max(box.x1, Math.ceil(p.x))); box.y1 = Math.min(height - 1, Math.max(box.y1, Math.ceil(p.y)));
      }
    }
    return inkOutline(out, disk, depth, (base.outline || 3) * (thin < 1 ? 0.7 : 1), box);
  }

  // ── Looks and limits ─────────────────────────────────────
  // Size of the right eye relative to the left, so a mirrored (or limited) far
  // eye moves in proportion. A lid-mask eye has its own height ratio (`ry`): the
  // far dot eye is much narrower than the near one but nearly as tall.
  function sideScale(kind, entry, side, axis = 'rx') {
    if (side === 'left' || !entry.eyes.right || !entry.eyes.left) return 1;
    if (kind === 'mask') return entry.eyes.right[axis] / entry.eyes.left[axis];
    const span = eye => Math.hypot(eye.points[2][0] - eye.points[0][0], eye.points[2][1] - eye.points[0][1]);
    return span(entry.eyes.right) / span(entry.eyes.left);
  }

  // Reflect a left-eye offset set onto the right eye (x and rotation flip).
  function mirrorOffsets(kind, value, scale, tall = scale) {
    if (!value) return value;
    if (kind === 'mask') {
      const lid = v => v && { x: -(v.x || 0) * scale, y: (v.y || 0) * tall, rot: -(v.rot || 0), ...(v.curve === undefined ? {} : { curve: v.curve * tall }) };
      return { upper: lid(value.upper), lower: lid(value.lower) };
    }
    return { points: (value.points || []).map(p => p && [-p[0] * scale, p[1] * scale]), curves: (value.curves || []).map(c => c * scale), thickness: value.thickness, tip: value.tip, ends: value.ends && [...value.ends] };
  }

  function offsetsForSide(kind, entry, look, side) {
    if (side === 'right' && look?.mirrored) return mirrorOffsets(kind, look.left, sideScale(kind, entry, side), sideScale(kind, entry, side, 'ry'));
    return look?.[side];
  }

  // Limits are authored for the screen-left eye; the right eye gets the reflection.
  function limitsForSide(kind, entry, limits, side) {
    if (side === 'left') return limits;
    const scale = sideScale(kind, entry, side);
    const tall = kind === 'mask' ? sideScale(kind, entry, side, 'ry') : scale;
    const same = r => r && [r[0] * tall, r[1] * tall];
    const flip = (r, k = scale) => r && [-r[1] * k, -r[0] * k];
    if (kind === 'mask') {
      const lid = l => l && { x: flip(l.x), y: same(l.y), rot: flip(l.rot, 1), ...(l.curve ? { curve: same(l.curve) } : {}) };
      return { upper: lid(limits.upper), lower: lid(limits.lower) };
    }
    return { points: limits.points.map(p => p && { x: flip(p.x), y: same(p.y) }), curves: limits.curves.map(same), thickness: limits.thickness, tip: limits.tip, ends: limits.ends };
  }

  global.HobunjiEyeShapes = Object.freeze({
    SIDES, controlPoint, samplePath, applyOffsets, drawnEnd, renderStroke, lidOutline, cutLids,
    prepareStripe, warpStripe, sideScale, mirrorOffsets, offsetsForSide, limitsForSide,
  });
})(typeof window === 'object' ? window : globalThis);
