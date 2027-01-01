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
  // The stripe's "flush" pixels, along the disk-edge curve it follows (`edge`,
  // from eye-geometry.json), must never move.
  function prepareStripe(stripe, disk, edge) {
    const { width, height } = stripe;
    const flush = [];
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!stripe.data[(y * width + x) * 4 + 3]) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      if (edge.some(p => Math.hypot(p[0] - x, p[1] - y) <= 3.5)) flush.push(x, y);
    }
    // The grey paint without its ink: what gets bent before the outline is redrawn.
    const fill = { width, height, data: new Uint8ClampedArray(stripe.data) };
    for (let i = 0; i < fill.data.length; i += 4) {
      if (Math.max(fill.data[i], fill.data[i + 1], fill.data[i + 2]) < 35) fill.data[i + 3] = 0;
    }
    return { stripe, disk, fill, flush, bounds: { x0, y0, x1, y1 } };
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

  // Ink the outline back around a bent fill, so it keeps one width at any
  // bend or thickness.
  function inkOutline(fill, disk, width, box) {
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
      for (let c = 0; c < 3; c++) data[o + c] = fill.data[o + c] * paint / alpha;
      data[o + 3] = Math.min(alpha * 255, disk.data[o + 3]);
    }
    return { width: w, height: h, data };
  }

  // Bend the stripe from its default spline onto the customized one. Returns a
  // full-frame RGBA layer to draw over the eyeless disk. `thin` (< 1) is a blink.
  function warpStripe(prepared, base, offsets, { thin = 1 } = {}) {
    const { stripe, disk, fill, flush, bounds } = prepared;
    const { width, height } = stripe;
    const moved = applyOffsets({ ...base, radii: null }, { points: [null, offsets?.points?.[1], offsets?.points?.[2]], curves: offsets?.curves });
    const thickness = offsets?.thickness || 1, tip = (offsets?.tip ?? 100) / 100;
    const from = samplePath(base.points, base.curves, null), to = samplePath(moved.points, moved.curves, null);
    const total = from[from.length - 1].s;
    const middle = from[(from.length - 1) / 2].s; // The samples split evenly between the two segments.
    const changed = thin !== 1 || thickness !== 1 || tip !== 1 || moved.points.some((p, i) => p[0] !== base.points[i][0] || p[1] !== base.points[i][1]) || moved.curves.some((c, i) => c !== base.curves[i]);
    if (!changed) return { width, height, data: new Uint8ClampedArray(stripe.data) };
    const data = new Uint8ClampedArray(width * height * 4);
    const falloff = clamp(total * 0.35, 3, 8);
    let reach = 4 + 8 * Math.max(0, thickness * Math.max(1, tip) - 1);
    for (let i = 0; i < to.length; i++) reach = Math.max(reach, Math.hypot(to[i].x - from[i].x, to[i].y - from[i].y) + 6);
    const box = {
      x0: Math.max(0, Math.floor(bounds.x0 - reach)), y0: Math.max(0, Math.floor(bounds.y0 - reach)),
      x1: Math.min(width - 1, Math.ceil(bounds.x1 + reach)), y1: Math.min(height - 1, Math.ceil(bounds.y1 + reach)),
    };
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const o = (y * width + x) * 4;
        if (!disk.data[o + 3]) continue;
        // Smooth displacement field: nearby spline samples dominate, with no
        // seams where the nearest sample would jump across a wide stripe.
        let dx = 0, dy = 0, sum = 0;
        for (let i = 0; i < to.length; i++) {
          const k = 1 / (((x - to[i].x) ** 2 + (y - to[i].y) ** 2) ** 1.5 + 8);
          dx += (to[i].x - from[i].x) * k; dy += (to[i].y - from[i].y) * k; sum += k;
        }
        let toFlush = falloff;
        for (let k = 0; k < flush.length; k += 2) toFlush = Math.min(toFlush, Math.hypot(flush[k] - x, flush[k + 1] - y));
        const w = smooth(toFlush / falloff);
        let sx = x - dx / sum * w, sy = y - dy / sum * w;
        // Thickness fades out at the pinned edge; a blink narrows all of it.
        if (thickness !== 1 || tip !== 1 || thin !== 1) {
          let near = from[0], best = Infinity;
          for (const p of from) { const d = (sx - p.x) ** 2 + (sy - p.y) ** 2; if (d < best) { best = d; near = p; } }
          // The middle's thickness up to the middle point, then toward the tip's share of it.
          const toTip = smooth((near.s - middle) / ((total - middle) || 1));
          const scale = (1 + (thickness * (1 + (tip - 1) * toTip) - 1) * w) * thin;
          const across = -(sx - near.x) * near.ty + (sy - near.y) * near.tx;
          const extra = across / scale - across;
          sx -= near.ty * extra; sy += near.tx * extra;
        }
        bilinear(fill, sx, sy, data, o);
      }
    }
    return inkOutline({ width, height, data }, disk, (base.outline || 3) * (thin < 1 ? 0.7 : 1), box);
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
