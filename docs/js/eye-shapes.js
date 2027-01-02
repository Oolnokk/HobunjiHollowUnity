// Custom neutral eye shapes: the drawing rules shared by the eye limits tool
// (docs/tools/eye-expression-editor) and, later, the portrait renderer.
// Everything is in head-sprite pixels (234×173, the frame every head, ur-head,
// eyepatch and goggle PNG shares). Art and default shapes come from
// scripts/build-eye-assets.py → config/eye-geometry.json; the allowed ranges
// from config/eye-limits.json.
//
// A custom eye is stored as offsets from the species default:
//   mask   { upper:{x,y,rot}, lower:{x,y,rot,curve} }   eyelid cut-outs
//   spline { points:[[dx,dy]×3], bend }     drawn eyes
//   stripe the same, with points[0] pinned to the face-disk edge
// `bend` is the middle point's, -1..1: 0 is as drawn, -1 turns the whole line
// into an arch, +1 into a sharp peak.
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

  // The two cubic segments of an eye line. `curves` is the drawn shape; `bend`
  // pulls its handles toward a dome (negative: legs leaving the ends square to
  // the eye's width, flat over the middle) or a pointed peak (positive).
  const DOME = 0.5523; // Handle length that makes a cubic a quarter ellipse.
  function segments(points, curves, bend = 0) {
    const [p0, p1, p2] = points;
    const width = Math.hypot(p2[0] - p0[0], p2[1] - p0[1]) || 1;
    const along = [(p2[0] - p0[0]) / width, (p2[1] - p0[1]) / width], across = [-along[1], along[0]];
    const amount = clamp(bend, -1, 1);
    const toward = (h, target, k) => [h[0] + (target[0] - h[0]) * k, h[1] + (target[1] - h[1]) * k];
    return [0, 1].map(seg => {
      const a = points[seg], b = points[seg + 1], c = controlPoint(a, b, curves[seg]);
      const end = seg ? b : a;
      const drawn = vertex => [vertex[0] + (c[0] - vertex[0]) * 2 / 3, vertex[1] + (c[1] - vertex[1]) * 2 / 3];
      let atEnd = drawn(end), atMiddle = drawn(p1);
      if (amount < 0) {
        const run = (p1[0] - end[0]) * along[0] + (p1[1] - end[1]) * along[1];
        const rise = (p1[0] - end[0]) * across[0] + (p1[1] - end[1]) * across[1];
        atEnd = toward(atEnd, [end[0] + across[0] * rise * DOME, end[1] + across[1] * rise * DOME], -amount);
        atMiddle = toward(atMiddle, [p1[0] - along[0] * run * DOME, p1[1] - along[1] * run * DOME], -amount);
      } else if (amount > 0) {
        atEnd = toward(atEnd, [end[0] + (p1[0] - end[0]) / 3, end[1] + (p1[1] - end[1]) / 3], amount);
        atMiddle = toward(atMiddle, [p1[0] + (end[0] - p1[0]) / 3, p1[1] + (end[1] - p1[1]) / 3], amount);
      }
      return seg ? [a, atMiddle, atEnd, b] : [a, atEnd, atMiddle, b];
    });
  }

  // Samples along both segments: position, unit tangent, arc length and radius.
  function samplePath(points, curves, radii, bend, perSegment = 24) {
    const out = [];
    let length = 0;
    const cubics = segments(points, curves, bend);
    for (let seg = 0; seg < 2; seg++) {
      const [a, c, d, b] = cubics[seg];
      for (let i = seg ? 1 : 0; i <= perSegment; i++) {
        const t = i / perSegment, u = 1 - t;
        const x = u * u * u * a[0] + 3 * u * u * t * c[0] + 3 * u * t * t * d[0] + t * t * t * b[0];
        const y = u * u * u * a[1] + 3 * u * u * t * c[1] + 3 * u * t * t * d[1] + t * t * t * b[1];
        let tx = 3 * u * u * (c[0] - a[0]) + 6 * u * t * (d[0] - c[0]) + 3 * t * t * (b[0] - d[0]);
        let ty = 3 * u * u * (c[1] - a[1]) + 6 * u * t * (d[1] - c[1]) + 3 * t * t * (b[1] - d[1]);
        if (Math.hypot(tx, ty) < 1e-6) { tx = b[0] - a[0]; ty = b[1] - a[1]; }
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
      curves: base.curves,
      bend: offsets?.bend || 0,
      radii: base.radii && radiiFor(base.radii, offsets),
    };
  }

  // Black hand-drawn stroke as antialiased RGBA in its own bounding box.
  // `thin` (< 1) narrows the line, which is all a blink is.
  function renderStroke(eye, { seed = 1, wobble = WOBBLE_PX, thin = 1 } = {}) {
    const path = samplePath(eye.points, eye.curves, eye.radii, eye.bend);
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

  // Split a stripe into what bends. `edge` is the disk-edge curve it follows
  // (from eye-geometry.json); all that is kept of it is which way it faces.
  function prepareStripe(stripe, disk, edge, root = edge[edge.length >> 1]) {
    const { width, height } = stripe;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    // The grey paint without its ink: what gets bent before the outline is redrawn.
    const fill = { width, height, data: new Uint8ClampedArray(stripe.data) };
    let left = width, top = height, right = 0, bottom = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (disk.data[o + 3] >= 128) { left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y); }
      if (Math.max(fill.data[o], fill.data[o + 1], fill.data[o + 2]) < 35) fill.data[o + 3] = 0;
      if (!fill.data[o + 3]) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    // The face disk as an ellipse, and the stretch of bearings the edge covers.
    const face = { x: (left + right) / 2, y: (top + bottom) / 2, rx: (right - left) / 2 || 1, ry: (bottom - top) / 2 || 1 };
    const bearing = (x, y) => Math.atan2((y - face.y) / face.ry, (x - face.x) / face.rx);
    const middle = bearing(root[0], root[1]);
    const turn = (x, y) => Math.atan2(Math.sin(bearing(x, y) - middle), Math.cos(bearing(x, y) - middle));
    const turns = edge.map(p => turn(p[0], p[1]));
    const arc = { from: Math.min(...turns), to: Math.max(...turns) };
    return { stripe, disk, depth: rimDepth(disk, 16), face, turn, arc, fill, bounds: { x0, y0, x1, y1 } };
  }

  // Run the moved paint out to the disk edge wherever it comes near, along the
  // side the stripe belongs to. The flush edge is then always the disk's own
  // curve, and no gap can open however far the nodes pull.
  function meetEdge(prepared, layer, reach, box) {
    const { depth, face, turn, arc } = prepared;
    const { width, height, data } = layer;
    const near = [];
    let closest = Infinity;
    for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
      const i = y * width + x;
      if (data[i * 4 + 3] < 128 || !depth[i]) continue;
      const t = turn(x, y);
      if (t < arc.from || t > arc.to) continue;
      near.push([x, y, depth[i]]);
      closest = Math.min(closest, depth[i]);
    }
    const within = Math.max(reach, closest + 1.5); // Something always reaches.
    const source = new Uint8ClampedArray(data), flush = new Uint8Array(width * height);
    let any = null;
    for (const [x, y, d] of near) if (d <= within) { flush[y * width + x] = 1; any = any || [x, y]; }
    if (!any) return;
    // Filled from the rim side: each bare pixel looks straight inward for paint,
    // so the filled area has no pinholes.
    const far = within + 6, pad = Math.ceil(far);
    const x0 = Math.max(0, box.x0 - pad), y0 = Math.max(0, box.y0 - pad), x1 = Math.min(width - 1, box.x1 + pad), y1 = Math.min(height - 1, box.y1 + pad);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = (y * width + x) * 4;
      if (!depth[y * width + x] || source[o + 3] >= 128) continue;
      let nx = (x - face.x) / (face.rx * face.rx), ny = (y - face.y) / (face.ry * face.ry);
      const length = Math.hypot(nx, ny) || 1;
      nx /= length; ny /= length;
      for (let step = 0.5; step < far; step += 0.5) {
        const px = Math.round(x - nx * step), py = Math.round(y - ny * step);
        if (px < 0 || py < 0 || px >= width || py >= height) break;
        if (!flush[py * width + px]) continue;
        for (let c = 0; c < 4; c++) data[o + c] = source[(py * width + px) * 4 + c];
        box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y);
        break;
      }
    }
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

  // Plug the one- and two-pixel holes in bent paint (the art's own grain, and
  // mesh seams), which would otherwise be inked in as black specks.
  function closePinholes(layer, box, passes = 3) {
    const { width, data } = layer;
    const around = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
    for (let pass = 0; pass < passes; pass++) {
      const found = [];
      for (let y = Math.max(1, box.y0); y <= box.y1; y++) for (let x = Math.max(1, box.x0); x <= box.x1; x++) {
        const i = y * width + x;
        if (data[i * 4 + 3] >= 128) continue;
        const solid = around.map(step => (i + step) * 4).filter(o => data[o + 3] >= 128);
        if (solid.length >= 5) found.push([i * 4, [0, 1, 2].map(c => solid.reduce((sum, o) => sum + data[o + c], 0) / solid.length)]);
      }
      for (const [o, colour] of found) { data.set(colour, o); data[o + 3] = 255; }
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
    const { stripe, disk, depth, fill, bounds } = prepared;
    const { width, height } = stripe;
    const moved = applyOffsets({ ...base, radii: null }, { points: [null, offsets?.points?.[1], offsets?.points?.[2]], bend: offsets?.bend });
    const thickness = offsets?.thickness || 1, tip = (offsets?.tip ?? 100) / 100;
    const from = samplePath(base.points, base.curves, null), to = samplePath(moved.points, moved.curves, null, moved.bend);
    const total = from[from.length - 1].s;
    const middle = from[(from.length - 1) / 2].s; // The samples split evenly between the two segments.
    const changed = thin !== 1 || thickness !== 1 || tip !== 1 || moved.points.some((p, i) => p[0] !== base.points[i][0] || p[1] !== base.points[i][1]) || moved.bend !== 0;
    if (!changed) return { width, height, data: new Uint8ClampedArray(stripe.data) };
    // The middle node also carries the root half along with it, not just in
    // proportion to the distance from the root.
    const half = (to.length - 1) / 2;
    const shift = to.map((p, i) => {
      const lead = i < half ? (i / half) * (1 - i / half) : 0;
      return [p.x - from[i].x + lead * (moved.points[1][0] - base.points[1][0]), p.y - from[i].y + lead * (moved.points[1][1] - base.points[1][1])];
    });
    // Where the sheet's vertex at source pixel (x, y) ends up.
    const vertex = (x, y) => {
      let dx = 0, dy = 0, sum = 0, near = from[0], best = Infinity;
      for (let i = 0; i < from.length; i++) {
        const d = (x - from[i].x) ** 2 + (y - from[i].y) ** 2;
        if (d < best) { best = d; near = from[i]; }
        const k = 1 / (d + 24) ** 1.25; // Broad, so each node moves a wide patch.
        dx += shift[i][0] * k; dy += shift[i][1] * k; sum += k;
      }
      // The middle's thickness up to the middle point, then toward the tip's share of it.
      const toTip = smooth((near.s - middle) / ((total - middle) || 1));
      const across = -(x - near.x) * near.ty + (y - near.y) * near.tx;
      const extra = across * (thickness * (1 + (tip - 1) * toTip) * thin - 1);
      return { u: x, v: y, x: x + dx / sum - near.ty * extra, y: y + dy / sum + near.tx * extra };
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
    // A blink only keeps hold by its nearest point.
    meetEdge(prepared, out, thin < 1 ? 0 : 7, box);
    closePinholes(out, box);
    return inkOutline(out, disk, depth, (base.outline || 3) * (thin < 1 ? 0.7 : 1), box);
  }

  // ── Eye decorations ──────────────────────────────────────
  // Connected blobs of paint, as lists of pixel indices.
  function blobs({ width, height, data }) {
    const seen = new Uint8Array(width * height), out = [];
    for (let start = 0; start < width * height; start++) {
      if (seen[start] || !data[start * 4 + 3]) continue;
      const list = [start];
      seen[start] = 1;
      for (let n = 0; n < list.length; n++) {
        const x = list[n] % width, y = (list[n] - x) / width;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const px = x + dx, py = y + dy, i = py * width + px;
          if (px < 0 || py < 0 || px >= width || py >= height || seen[i] || !data[i * 4 + 3]) continue;
          seen[i] = 1;
          list.push(i);
        }
      }
      out.push(list);
    }
    return out;
  }

  // Bend art drawn around the eyes (the Mao'ao eye rings) the way its eye was bent.
  // `eyes` is [{ base, moved }]; each blob follows the eye it sits nearest.
  function warpOverlay(image, eyes) {
    const { width, height } = image;
    const out = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    const paths = eyes.map(({ base, moved }) => ({ from: samplePath(base.points, base.curves, null), to: samplePath(moved.points, moved.curves, null, moved.bend), middle: base.points[1] }));
    for (const blob of blobs(image)) {
      const only = { width, height, data: new Uint8ClampedArray(width * height * 4) };
      let x0 = width, y0 = height, x1 = 0, y1 = 0, cx = 0, cy = 0;
      for (const i of blob) {
        const x = i % width, y = (i - x) / width;
        only.data.set(image.data.subarray(i * 4, i * 4 + 4), i * 4);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); cx += x; cy += y;
      }
      cx /= blob.length; cy /= blob.length;
      const far = p => Math.hypot(p.middle[0] - cx, p.middle[1] - cy);
      const { from, to } = paths.reduce((a, b) => far(b) < far(a) ? b : a);
      const vertex = (x, y) => {
        let dx = 0, dy = 0, sum = 0;
        for (let i = 0; i < from.length; i++) {
          const k = 1 / ((x - from[i].x) ** 2 + (y - from[i].y) ** 2 + 8) ** 2;
          dx += (to[i].x - from[i].x) * k; dy += (to[i].y - from[i].y) * k; sum += k;
        }
        return { u: x, v: y, x: x + dx / sum, y: y + dy / sum };
      };
      const columns = x1 - x0 + 3, mesh = [];
      for (let y = y0 - 1; y <= y1 + 1; y++) for (let x = x0 - 1; x <= x1 + 1; x++) mesh.push(vertex(x, y));
      for (let j = 0; j + 1 < mesh.length / columns; j++) for (let i = 0; i + 1 < columns; i++) {
        const k = j * columns + i;
        drawTriangle(only, out, mesh[k], mesh[k + 1], mesh[k + columns + 1]);
        drawTriangle(only, out, mesh[k], mesh[k + columns + 1], mesh[k + columns]);
      }
    }
    return out;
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
    return { points: (value.points || []).map(p => p && [-p[0] * scale, p[1] * scale]), bend: value.bend, thickness: value.thickness, tip: value.tip, ends: value.ends && [...value.ends] };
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
    return { points: limits.points.map(p => p && { x: flip(p.x), y: same(p.y) }), bend: limits.bend, thickness: limits.thickness, tip: limits.tip, ends: limits.ends };
  }

  // UI-only coordinate projection. Saved looks and authored limits always stay
  // in sprite coordinates; display ranges are reordered when the sign flips.
  function editorDirection(id, flipped = false) {
    const axis = id.split('.').pop();
    return axis === 'y' || (flipped && (axis === 'x' || axis === 'rot')) ? -1 : 1;
  }

  function editorRange(id, min, max, flipped = false) {
    return editorDirection(id, flipped) < 0 ? [-max, -min] : [min, max];
  }

  // Native range inputs anchor their step lattice at min; mirrored far-eye
  // ranges can have fractional spans. Divide the span into whole intervals
  // so both authored endpoints remain reachable by mouse and controller.
  function editorStep(min, max, preferred) {
    const span = max - min;
    if (!(span > 0) || !(preferred > 0)) return preferred;
    const intervals = Math.max(1, Math.ceil(span / preferred - 1e-9));
    return span / intervals;
  }

  function editorSide(side, flipped = false) {
    return flipped ? (side === 'left' ? 'right' : 'left') : side;
  }

  // A lightweight editor-only schematic: the exact current lid edges or spline,
  // with the selected region marked. No portrait bake or gameplay render hooks.
  function drawEditorGuide(ctx, spec, look, side, id, flipped = false) {
    const { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    const base = spec.entry.eyes[side], offsets = offsetsForSide(spec.kind, spec.entry, look, side);
    if (!base) return;
    const shape = spec.kind === 'mask' ? null : applyOffsets(base, offsets);
    const center = shape ? base.points[1] : [base.cx, base.cy];
    // Fit against authored ranges, not the currently dragged point. Otherwise
    // the diagram zooms as a point moves, disguising the displacement.
    const range = spec.limits && limitsForSide(spec.kind, spec.entry, spec.limits, side);
    const far = bounds => bounds ? Math.max(Math.abs(bounds[0]), Math.abs(bounds[1])) : 0;
    const extent = shape
      ? Math.max(12, ...base.points.map((p, i) => Math.hypot(Math.abs(p[0] - center[0]) + far(range?.points[i]?.x), Math.abs(p[1] - center[1]) + far(range?.points[i]?.y)) + (base.radii?.[i] || 0)))
      : Math.max(base.rx * 2 + Math.max(far(range?.upper.x), far(range?.lower.x)), base.ry + 1 + Math.max(far(range?.upper.y), far(range?.lower.y)) + far(range?.lower.curve), 8);
    const scale = Math.min(width / 2.8, height / 2.5) / extent;
    const map = ([x, y]) => [width / 2 + (x - center[0]) * scale * (flipped ? -1 : 1), height / 2 + (y - center[1]) * scale];
    const line = (points, color, size = 2) => {
      ctx.beginPath(); points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...map(p)));
      ctx.strokeStyle = color; ctx.lineWidth = size; ctx.stroke();
    };
    const dot = (point, active) => {
      ctx.beginPath(); ctx.arc(...map(point), active ? 5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#ffd166' : '#90a9c1'; ctx.fill();
    };
    const activeColor = '#ffd166', muted = '#90a9c1';
    let anchor;
    if (!shape) {
      ctx.beginPath(); ctx.ellipse(...map(center), base.rx * scale, base.ry * scale, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#526477'; ctx.fill();
      for (const which of ['upper', 'lower']) {
        const o = lidOutline(base, which, offsets?.[which]);
        const active = id.startsWith(which + '.');
        ctx.beginPath(); ctx.moveTo(...map(o.start)); ctx.quadraticCurveTo(...map(o.control), ...map(o.end));
        ctx.strokeStyle = active ? activeColor : muted; ctx.lineWidth = active ? 3 : 1.5; ctx.stroke();
        if (active) anchor = [(o.start[0] + 2 * o.control[0] + o.end[0]) / 4, (o.start[1] + 2 * o.control[1] + o.end[1]) / 4];
      }
    } else {
      const parts = id.split('.');
      const index = parts[0] === 'points' ? +parts[1] : parts[0] === 'ends' ? +parts[1] * 2 : id === 'tip' ? 2 : 1;
      const path = samplePath(shape.points, shape.curves, shape.radii, shape.bend);
      if (shape.radii) {
        for (let i = 1; i < path.length; i++) line([[path[i - 1].x, path[i - 1].y], [path[i].x, path[i].y]], muted, Math.max(1.5, (path[i - 1].r + path[i].r) * scale));
      } else if (spec.kind === 'stripe') {
        // Stripe paint is mesh-warped, not a stroke. Show a schematic width
        // changing with the same middle/tip multipliers, not a pixel-perfect preview.
        const middle = (path.length - 1) / 2;
        const thickness = offsets?.thickness || 1, tip = (offsets?.tip ?? 100) / 100;
        for (let i = 1; i < path.length; i++) {
          const factor = thickness * (1 + (tip - 1) * smooth((i - middle) / middle));
          line([[path[i - 1].x, path[i - 1].y], [path[i].x, path[i].y]], muted, Math.max(1, 5 * factor));
        }
      } else line(path.map(p => [p.x, p.y]), muted, 3);
      if (id === 'bend' || id === 'thickness' || id === 'tip' || parts[0] === 'ends') {
        const region = id === 'bend' ? path : path.filter((p, i) => Math.abs(i - index * (path.length - 1) / 2) <= 7);
        line(region.map(p => [p.x, p.y]), activeColor, 1.5);
      }
      shape.points.forEach((p, i) => dot(p, i === index));
      anchor = shape.points[index];
    }
    // Axis arrows are screen-relative, independent of the authored X/Y signs.
    const axis = id.split('.').pop();
    if (anchor && (axis === 'x' || axis === 'y' || axis === 'rot' || axis === 'curve')) {
      const [x, y] = map(anchor), vertical = axis === 'y' || axis === 'curve';
      const dx = vertical ? 0 : 13, dy = vertical ? 13 : 0;
      if (axis === 'rot') {
        ctx.beginPath(); ctx.arc(x, y, 12, -2.6, 0.6);
      } else {
        ctx.beginPath(); ctx.moveTo(x - dx, y - dy); ctx.lineTo(x + dx, y + dy);
        for (const sign of [-1, 1]) {
          const ex = x + sign * dx, ey = y + sign * dy;
          ctx.moveTo(ex - sign * dx * .35 - dy * .3, ey - sign * dy * .35 - dx * .3);
          ctx.lineTo(ex, ey); ctx.lineTo(ex - sign * dx * .35 + dy * .3, ey - sign * dy * .35 + dx * .3);
        }
      }
      ctx.strokeStyle = activeColor; ctx.lineWidth = 2; ctx.stroke();
    }
  }

  global.HobunjiEyeShapes = Object.freeze({
    SIDES, controlPoint, samplePath, applyOffsets, drawnEnd, renderStroke, lidOutline, cutLids,
    prepareStripe, warpStripe, warpOverlay, sideScale, mirrorOffsets, offsetsForSide, limitsForSide,
    editorDirection, editorRange, editorStep, editorSide, drawEditorGuide,
  });
})(typeof window === 'object' ? window : globalThis);
