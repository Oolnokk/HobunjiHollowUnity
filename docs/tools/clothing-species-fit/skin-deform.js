// Skin + deform: mesh any sprite to straight bones, then move the joints.
//
// A rig is one closed outline of joints traced just inside the sprite's edge,
// plus optional inner joints and bones. "Skin" places them on the art (bind
// pose); "Deform" moves them and the pixels follow. Faces are flat triangles,
// so a bone stays straight, and a margin outside the outline carries the
// sprite's own outline stroke with it.
//
// Rig JSON (schema hobunji-skin-deform/v1):
//   { loop:[id], inner:[id], bones:[[id,id]], bind:{id:[x,y]}, margin,
//     source?: "png relative to this tool's page",
//     targets:{ "<output name>": { size:[w,h], stroke, joints:{id:[x,y]} } } }
//
// The mesh and raster functions are pure (plain arrays in, arrays out) so
// scripts/test-skin-deform.js runs them in Node. The editor below them talks to
// the fitter only through window.HobunjiFitBridge.
(() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.ClothingSkinDeform) return;

  const SCHEMA = 'hobunji-skin-deform/v1';
  const MITRE_LIMIT = 4; // Sharp corners would otherwise reach across the whole sprite.

  const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const loopArea = pts => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0);
  const contains = (tri, p) => {
    const d = [area2(tri[0], tri[1], p), area2(tri[1], tri[2], p), area2(tri[2], tri[0], p)];
    return d.every(v => v >= -1e-7) || d.every(v => v <= 1e-7);
  };

  function earClip(ids, pos) {
    const left = ids.slice(), out = [];
    const sign = Math.sign(loopArea(left.map(i => pos[i]))) || 1;
    while (left.length > 3) {
      let cut = -1;
      for (let i = 0; i < left.length && cut < 0; i++) {
        const a = left[(i + left.length - 1) % left.length], b = left[i], c = left[(i + 1) % left.length];
        if (area2(pos[a], pos[b], pos[c]) * sign <= 0) continue; // reflex corner
        const tri = [pos[a], pos[b], pos[c]];
        if (left.some(id => id !== a && id !== b && id !== c && contains(tri, pos[id]))) continue;
        cut = i;
      }
      if (cut < 0) cut = 0; // Self-crossing outline: keep going rather than hang.
      out.push([left[(cut + left.length - 1) % left.length], left[cut], left[(cut + 1) % left.length]]);
      left.splice(cut, 1);
    }
    if (left.length === 3) out.push(left);
    return out;
  }

  // Faces as joint-id triples, decided once on the bind pose so every target shares them.
  function triangulate(rig) {
    const pos = rig.bind, loop = rig.loop.filter(id => pos[id]);
    if (loop.length < 3) return [];
    const bones = rig.bones || [];
    const polys = [loop];
    for (const [a, b] of bones) { // Outline-to-outline bones split the polygon.
      const i = polys.findIndex(poly => {
        const x = poly.indexOf(a), y = poly.indexOf(b);
        return x >= 0 && y >= 0 && Math.abs(x - y) > 1 && Math.abs(x - y) < poly.length - 1;
      });
      if (i < 0) continue;
      const poly = polys[i], x = poly.indexOf(a), y = poly.indexOf(b), lo = Math.min(x, y), hi = Math.max(x, y);
      polys.splice(i, 1, poly.slice(lo, hi + 1), poly.slice(hi).concat(poly.slice(0, lo + 1)));
    }
    const faces = polys.flatMap(poly => earClip(poly, pos));
    for (const id of rig.inner || []) { // Inner joints split the face they sit in.
      if (!pos[id]) continue;
      const i = faces.findIndex(f => contains(f.map(k => pos[k]), pos[id]));
      if (i < 0) continue;
      const [a, b, c] = faces[i];
      faces.splice(i, 1, [a, b, id], [b, c, id], [c, a, id]);
      for (const [p, q] of [[a, b], [b, c], [c, a]]) { // A joint sitting on an edge must split the neighbour too, or posing it tears.
        if (Math.abs(area2(pos[p], pos[q], pos[id])) > 1e-6) continue;
        const n = faces.findIndex(f => f.includes(p) && f.includes(q) && !f.includes(id));
        if (n >= 0) { const r = faces[n].find(k => k !== p && k !== q); faces.splice(n, 1, [p, r, id], [r, q, id]); }
      }
    }
    for (const [a, b] of bones) { // Flip the edge crossing an inner bone so the bone is a real edge.
      if (faces.some(f => f.includes(a) && f.includes(b))) continue;
      for (const f of faces.filter(f => f.includes(a))) {
        const [p, q] = f.filter(k => k !== a);
        const other = faces.find(g => g !== f && g.includes(p) && g.includes(q) && g.includes(b));
        if (!other) continue;
        faces.splice(faces.indexOf(f), 1, [a, b, p]);
        faces.splice(faces.indexOf(other), 1, [a, b, q]);
        break;
      }
    }
    return faces.filter(f => f.every(k => pos[k])).filter(f => Math.abs(area2(pos[f[0]], pos[f[1]], pos[f[2]])) > 1e-6);
  }

  // Outline joints pushed outward by `margin`, mitred at corners.
  function outerRing(rig, joints, margin) {
    const loop = rig.loop.filter(id => joints[id]);
    const sign = Math.sign(loopArea(loop.map(id => joints[id]))) || 1;
    const normal = (a, b) => {
      const dx = joints[b][0] - joints[a][0], dy = joints[b][1] - joints[a][1], len = Math.hypot(dx, dy) || 1;
      return [sign * dy / len, -sign * dx / len];
    };
    const ring = {};
    loop.forEach((id, i) => {
      const n1 = normal(loop[(i + loop.length - 1) % loop.length], id), n2 = normal(id, loop[(i + 1) % loop.length]);
      const k = margin / Math.max(1e-3, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
      let ox = (n1[0] + n2[0]) * k, oy = (n1[1] + n2[1]) * k;
      const len = Math.hypot(ox, oy), max = margin * MITRE_LIMIT;
      if (len > max) { ox *= max / len; oy *= max / len; }
      ring[id] = [joints[id][0] + ox, joints[id][1] + oy];
    });
    return ring;
  }

  // Triangles of one pose in a stable order: margin strip first, faces on top.
  function meshTriangles(rig, joints, margin, faces) {
    const ring = outerRing(rig, joints, margin);
    const loop = rig.loop.filter(id => joints[id]);
    const tris = [];
    if (loop.length >= 3) loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length];
      tris.push([joints[a], joints[b], ring[b]], [joints[a], ring[b], ring[a]]);
    });
    for (const face of faces) tris.push(face.map(id => joints[id]));
    return tris;
  }

  // RGBA source + rig + posed joints -> RGBA output of target.size.
  function warp(src, sw, sh, rig, target, ss = 4) {
    const [w, h] = target.size, stroke = target.stroke || 1, margin = rig.margin ?? 16;
    const faces = triangulate(rig);
    const out = new Uint8ClampedArray(w * h * 4);
    if (!faces.length) return out;
    const from = meshTriangles(rig, rig.bind, margin, faces);
    const to = meshTriangles(rig, target.joints, margin * stroke, faces);
    const W = w * ss, H = h * ss;
    const map = new Float32Array(W * H * 2).fill(-1e6);
    to.forEach((t, n) => {
      const det = area2(t[0], t[1], t[2]);
      if (Math.abs(det) < 1e-9) return;
      const f = from[n];
      const x0 = Math.max(0, Math.floor(Math.min(t[0][0], t[1][0], t[2][0]) * ss));
      const x1 = Math.min(W, Math.ceil(Math.max(t[0][0], t[1][0], t[2][0]) * ss) + 1);
      const y0 = Math.max(0, Math.floor(Math.min(t[0][1], t[1][1], t[2][1]) * ss));
      const y1 = Math.min(H, Math.ceil(Math.max(t[0][1], t[1][1], t[2][1]) * ss) + 1);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const p = [(x + 0.5) / ss, (y + 0.5) / ss];
        const u = area2(t[0], p, t[2]) / det, v = area2(t[0], t[1], p) / det;
        if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue;
        const k = (y * W + x) * 2;
        map[k] = f[0][0] + u * (f[1][0] - f[0][0]) + v * (f[2][0] - f[0][0]);
        map[k + 1] = f[0][1] + u * (f[1][1] - f[0][1]) + v * (f[2][1] - f[0][1]);
      }
    });
    const acc = [0, 0, 0, 0];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      acc.fill(0);
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) {
        const k = ((y * ss + j) * W + x * ss + i) * 2;
        // Nearest source pixel per subsample: an unmoved sprite stays byte-exact, moved edges are smoothed by the subsamples.
        const px = Math.floor(map[k]), py = Math.floor(map[k + 1]);
        if (px < 0 || py < 0 || px >= sw || py >= sh) continue;
        const o = (py * sw + px) * 4, a = src[o + 3];
        acc[0] += src[o] * a; acc[1] += src[o + 1] * a; acc[2] += src[o + 2] * a; acc[3] += a; // premultiplied
      }
      if (!acc[3]) continue;
      const o = (y * w + x) * 4;
      out[o] = acc[0] / acc[3]; out[o + 1] = acc[1] / acc[3]; out[o + 2] = acc[2] / acc[3]; out[o + 3] = acc[3] / (ss * ss);
    }
    return out;
  }

  // Visible source pixels outside the skin: they would disappear from the output.
  function uncovered(src, sw, sh, rig) {
    const tris = meshTriangles(rig, rig.bind, rig.margin ?? 16, triangulate(rig)).filter(t => Math.abs(area2(t[0], t[1], t[2])) > 1e-9);
    let count = 0;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      if (src[(y * sw + x) * 4 + 3] >= 16 && !tris.some(t => contains(t, [x + 0.5, y + 0.5]))) count++;
    }
    return count;
  }

  // ------------------------------------------------------------- autorig ---
  // Black strokes -> one-pixel centre lines -> graph -> straight bones.
  const NEAR = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

  function thin(mask, w, h) { // Zhang-Suen; the mask border is always empty.
    const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
    for (let changed = true; changed;) {
      changed = false;
      for (let pass = 0; pass < 2; pass++) {
        const drop = [];
        for (let i = w + 1; i < w * (h - 1) - 1; i++) {
          if (!mask[i]) continue;
          const n = ring.map(o => mask[i + o]);
          const on = n.reduce((a, b) => a + b, 0);
          if (on < 2 || on > 6 || n.filter((v, k) => !v && n[(k + 1) % 8]).length !== 1) continue;
          const [p2, , p4, , p6, , p8] = n;
          if (pass ? (p2 && p4 && p8) || (p2 && p6 && p8) : (p2 && p4 && p6) || (p4 && p6 && p8)) continue;
          drop.push(i);
        }
        for (const i of drop) mask[i] = 0;
        changed = changed || drop.length > 0;
      }
    }
  }

  // Skeleton pixels -> { nodes:[[x,y]], edges:[{a,b,path}] }.
  function skeletonGraph(mask, w) {
    const at = i => [i % w + 0.5, Math.floor(i / w) + 0.5];
    const links = new Map();
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      links.set(i, NEAR.filter(([dx, dy]) => mask[i + dy * w + dx] && !(dx && dy && (mask[i + dx] || mask[i + dy * w])))
        .map(([dx, dy]) => i + dy * w + dx));
    }
    const nodeOf = new Map(), nodes = [], edges = [];
    const addNode = pixels => {
      const sum = pixels.reduce((s, i) => [s[0] + at(i)[0], s[1] + at(i)[1]], [0, 0]);
      pixels.forEach(i => nodeOf.set(i, nodes.length));
      nodes.push([sum[0] / pixels.length, sum[1] / pixels.length]);
    };
    for (const [i, list] of links) { // Touching junction pixels are one node.
      if (list.length === 2 || nodeOf.has(i)) continue;
      const group = [i];
      for (let k = 0; k < group.length; k++) for (const j of links.get(group[k])) {
        if (links.get(j).length > 2 && links.get(group[k]).length > 2 && !group.includes(j)) group.push(j);
      }
      addNode(group);
    }
    const walked = new Set(), onLine = new Set(); // edge ends already traced; pixels already part of a line
    const trace = start => {
      for (const first of links.get(start)) {
        if (walked.has(start + ':' + first) || (nodeOf.has(first) && nodeOf.get(first) === nodeOf.get(start))) continue;
        let prev = start, cur = first;
        const path = [at(start)];
        walked.add(start + ':' + first);
        while (!nodeOf.has(cur)) {
          path.push(at(cur));
          onLine.add(cur);
          const next = links.get(cur).find(j => j !== prev);
          if (next === undefined) break;
          prev = cur; cur = next;
        }
        if (!nodeOf.has(cur)) continue;
        walked.add(cur + ':' + prev);
        const a = nodeOf.get(start), b = nodeOf.get(cur);
        path.push(nodes[b]); path[0] = nodes[a];
        edges.push({ a, b, path });
      }
    };
    for (const i of [...nodeOf.keys()]) trace(i);
    for (const i of links.keys()) { // Closed strokes with no junction at all.
      if (nodeOf.has(i) || onLine.has(i)) continue;
      addNode([i]);
      walked.add(i + ':' + links.get(i)[1]);
      trace(i);
    }
    return { nodes, edges };
  }

  const length = path => path.reduce((s, p, i) => i ? s + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0, 0);

  // Removes thinning artefacts: short dead ends, and the twin junctions a thick crossing leaves.
  function tidy(graph, stroke) {
    const { nodes } = graph;
    let edges = graph.edges;
    const degree = () => edges.reduce((d, e) => { d[e.a] = (d[e.a] || 0) + 1; d[e.b] = (d[e.b] || 0) + 1; return d; }, {});
    const dissolve = () => { // A node joining exactly two edges is just a point along a line.
      for (let n = 0; n < nodes.length; n++) {
        const touching = edges.filter(e => e.a === n || e.b === n);
        if (touching.length !== 2 || touching.some(e => e.a === e.b)) continue;
        const [e, f] = touching;
        const first = e.b === n ? e : { a: e.b, b: e.a, path: e.path.slice().reverse() };
        const second = f.a === n ? f : { a: f.b, b: f.a, path: f.path.slice().reverse() };
        edges = edges.filter(x => x !== e && x !== f);
        edges.push({ a: first.a, b: second.b, path: first.path.concat(second.path.slice(1)) });
      }
    };
    for (let pass = 0; pass < 4; pass++) {
      const d = degree();
      edges = edges.filter(e => !(length(e.path) < stroke * 1.5 && (d[e.a] === 1 || d[e.b] === 1) && !(d[e.a] === 1 && d[e.b] === 1)));
      for (let short; (short = edges.find(e => e.a !== e.b && length(e.path) < stroke));) {
        const keep = short.a, gone = short.b;
        nodes[keep] = [(nodes[keep][0] + nodes[gone][0]) / 2, (nodes[keep][1] + nodes[gone][1]) / 2];
        edges = edges.filter(e => e !== short);
        for (const e of edges) { if (e.a === gone) e.a = keep; if (e.b === gone) e.b = keep; }
      }
      edges = edges.filter(e => !(e.a === e.b && length(e.path) < stroke * 4));
      dissolve();
    }
    return { nodes, edges: edges.filter(e => length(e.path) >= stroke) };
  }

  function segmentDistance(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }

  // Ramer-Douglas-Peucker: split where the line strays more than `tolerance` px from straight.
  function simplify(path, tolerance, minInner = 0) {
    if (path.length < 3) return path;
    const a = path[0], b = path[path.length - 1];
    let far = 0, at = 0;
    for (let i = 1; i < path.length - 1; i++) {
      const d = segmentDistance(path[i], a, b);
      if (d > far) { far = d; at = i; }
    }
    if (!at || (far <= tolerance && minInner <= 0)) return [a, b];
    const need = Math.max(0, minInner - 1);
    return simplify(path.slice(0, at + 1), tolerance, Math.ceil(need / 2)).slice(0, -1)
      .concat(simplify(path.slice(at), tolerance, Math.floor(need / 2)));
  }

  // Walks the outside of the bone graph from its topmost joint.
  function outerLoop(points, links) {
    const ids = Object.keys(links);
    if (!ids.length) return [];
    const start = ids.reduce((best, id) => points[id][1] < points[best][1] ? id : best);
    let from = [points[start][0], points[start][1] - 1], cur = start, firstNext = null;
    const walk = [];
    for (let guard = 0; guard < ids.length * 4; guard++) {
      const here = points[cur], back = Math.atan2(from[1] - here[1], from[0] - here[0]);
      let next = null, best = Infinity;
      for (const id of links[cur]) {
        let turn = Math.atan2(points[id][1] - here[1], points[id][0] - here[0]) - back;
        while (turn <= 1e-6) turn += Math.PI * 2;
        if (turn < best) { best = turn; next = id; }
      }
      if (cur === start && next === firstNext) break;
      if (cur === start && firstNext === null) firstNext = next;
      const seen = walk.indexOf(cur);
      if (seen >= 0) walk.length = seen; // erase dead-end excursions
      walk.push(cur);
      from = here; cur = next;
    }
    return walk;
  }

  // Boundary of the largest opaque blob (Moore neighbour tracing), for art without a closed black outline.
  function silhouette(src, w, h) {
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && src[(y * w + x) * 4 + 3] >= 128;
    const seen = new Uint8Array(w * h);
    let start = -1, size = 0;
    for (let i = 0; i < w * h; i++) {
      if (seen[i] || !on(i % w, Math.floor(i / w))) continue;
      const stack = [i];
      let count = 0;
      seen[i] = 1;
      while (stack.length) {
        const j = stack.pop(), x = j % w, y = Math.floor(j / w);
        count++;
        for (const [dx, dy] of NEAR) if (on(x + dx, y + dy) && !seen[j + dy * w + dx]) { seen[j + dy * w + dx] = 1; stack.push(j + dy * w + dx); }
      }
      if (count > size) { size = count; start = i; }
    }
    if (start < 0) return [];
    const ring = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]]; // clockwise
    let x = start % w, y = Math.floor(start / w), back = 0;
    const out = [];
    for (let guard = 0; guard < w * h; guard++) {
      out.push([x + 0.5, y + 0.5]);
      let k = 1;
      while (k <= 8 && !on(x + ring[(back + k) % 8][0], y + ring[(back + k) % 8][1])) k++;
      if (k > 8) break;
      const dir = (back + k) % 8, prior = ring[(dir + 7) % 8];
      const nx = x + ring[dir][0], ny = y + ring[dir][1];
      back = ring.findIndex(([dx, dy]) => dx === x + prior[0] - nx && dy === y + prior[1] - ny);
      x = nx; y = ny;
      if (y * w + x === start) break;
    }
    return out;
  }

  // tolerance (px): low splits a line at the slightest bend, high keeps a wiggle or arch as one bone.
  function autorig(src, sw, sh, { tolerance = 6, darkness = 60 } = {}) {
    const w = sw + 2, h = sh + 2, mask = new Uint8Array(w * h);
    let dark = 0;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const o = (y * sw + x) * 4;
      if (src[o + 3] >= 128 && (src[o] + src[o + 1] + src[o + 2]) / 3 < darkness) { mask[(y + 1) * w + x + 1] = 1; dark++; }
    }
    thin(mask, w, h);
    const lineLength = mask.reduce((s, v) => s + v, 0);
    const stroke = lineLength ? Math.max(2, Math.min(40, dark / lineLength)) : 6;
    // High tolerance also merges joints bunched at one corner, up to three stroke widths apart.
    const graph = tidy(skeletonGraph(mask, w), Math.max(stroke, Math.min(tolerance, stroke * 3)));
    const rig = { loop: [], inner: [], bones: [], bind: {}, margin: Math.round(stroke / 2) + 8 };
    const points = {}, links = {}, nodeIds = {};
    let count = 0;
    const joint = p => { const id = 'J' + (++count); points[id] = [+(p[0] - 1).toFixed(1), +(p[1] - 1).toFixed(1)]; links[id] = new Set(); return id; };
    const node = n => nodeIds[n] || (nodeIds[n] = joint(graph.nodes[n]));
    const connect = (a, b) => { if (a !== b) { links[a].add(b); links[b].add(a); } };
    // Straightest first, so a straight line takes the direct bone and a bent one between the same joints keeps its corner.
    const bend = ({ path }) => path.reduce((far, p) => Math.max(far, segmentDistance(p, path[0], path[path.length - 1])), 0);
    for (const edge of graph.edges.slice().sort((x, y) => bend(x) - bend(y))) {
      const a = node(edge.a), b = node(edge.b);
      // A closed stroke needs two inner points; a second line between the same joints needs one.
      const need = a === b ? 2 : links[a].has(b) ? 1 : 0;
      let prev = a;
      for (const p of simplify(edge.path, tolerance, need).slice(1, -1)) { const id = joint(p); connect(prev, id); prev = id; }
      connect(prev, b);
    }
    let loop = outerLoop(points, links);
    const opaque = silhouette(src, sw, sh);
    const enclosed = loop.length >= 3 ? Math.abs(loopArea(loop.map(id => points[id]))) : 0;
    if (enclosed < Math.abs(loopArea(opaque)) * 0.5) { // No closed outline: take the silhouette instead.
      const half = Math.floor(opaque.length / 2);
      const around = opaque.length > 6
        ? simplify(opaque.slice(0, half + 1), tolerance, 1).slice(0, -1).concat(simplify(opaque.slice(half).concat([opaque[0]]), tolerance, 1).slice(0, -1))
        : opaque;
      loop = around.map(p => joint([p[0] + 1, p[1] + 1]));
      for (const id of Object.keys(links)) { // Stroke joints on a silhouette corner become that corner.
        const near = !loop.includes(id) && loop.find(k => Math.hypot(points[k][0] - points[id][0], points[k][1] - points[id][1]) < stroke * 1.5);
        if (!near) continue;
        for (const other of links[id]) { links[other].delete(id); connect(near, other); }
        delete links[id];
      }
    }
    rig.loop = loop;
    const onLoop = new Set(loop.map((id, i) => [id, loop[(i + 1) % loop.length]].sort().join()));
    for (const a of Object.keys(links)) for (const b of links[a]) if (a < b && !onLoop.has([a, b].sort().join())) rig.bones.push([a, b]);
    const used = new Set(loop.concat(...rig.bones));
    for (const id of Object.keys(points)) if (used.has(id)) rig.bind[id] = points[id];
    rig.inner = Object.keys(rig.bind).filter(id => !loop.includes(id));
    return rig;
  }

  // Widens the margin until the art is skinned again: one bone over an arched line must still carry the arch.
  function fitMargin(src, sw, sh, rig, max = 200) {
    while (rig.margin < max && uncovered(src, sw, sh, rig)) rig.margin = Math.min(max, rig.margin + 6);
    return rig;
  }

  root.ClothingSkinDeform = { SCHEMA, triangulate, meshTriangles, warp, uncovered, autorig, fitMargin };
  if (typeof document === 'undefined') return;

  // ---------------------------------------------------------------- editor ---
  const $ = sel => panel.querySelector(sel);
  const make = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const clone = value => JSON.parse(JSON.stringify(value));
  const newRig = () => ({ schema: SCHEMA, margin: 16, loop: [], inner: [], bones: [], bind: {}, targets: {} });
  const S = { sprites: [], slot: null, source: null, loaded: new Map(), refs: new Map(), edits: new Map(), custom: false, axis: 0, pad: 0, rig: newRig(), tool: 'deform', picked: null, undo: [], drag: null, previewRun: 0 };
  let panel = null;

  const bridge = () => root.HobunjiFitBridge;
  const loadImage = url => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // Required: the pixels are read back.
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load ' + url));
    img.src = url;
  });
  const pixels = image => {
    const c = make(image.naturalWidth || image.width, image.naturalHeight || image.height);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(image, 0, 0);
    return { canvas: c, data: x.getImageData(0, 0, c.width, c.height).data };
  };
  const status = text => { $('#sdStatus').textContent = text; };
  const fileName = url => String(url || '').split('/').pop();
  const target = () => S.rig.targets[S.slot?.name];
  const storeKey = (name = S.slot?.name || '') => 'hobunji_skin_deform_v1::' + name;
  const artKey = name => 'hobunji_skin_deform_art_v1::' + name; // The edited PNG, so other views keep showing it.
  const stored = key => { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } };
  const store = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch (_) {} };

  function open() {
    if (!panel) build();
    panel.style.display = 'block';
    refreshSprites().catch(error => status(error.message));
  }

  function build() {
    panel = document.createElement('div');
    panel.id = 'skinDeformPanel';
    panel.style.cssText = 'position:fixed;inset:0;z-index:1000;overflow:auto;background:#0f172a;color:#e2e8f0;padding:10px;font:13px system-ui,sans-serif';
    panel.innerHTML = `
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <strong style="font-size:16px">Skin + deform</strong>
        <label>Sprite <select id="sdSprite" style="max-width:80vw"></select></label>
        <label><input id="sdFlip" type="checkbox"> Flip workspace</label>
        <button type="button" id="sdClose">Close</button>
      </div>
      <details id="sdGroupBox" style="margin-top:6px"><summary id="sdGroupLabel">Deform together with…</summary>
        <div id="sdGroup" style="display:flex;gap:4px 14px;flex-wrap:wrap;padding:4px 0"></div>
      </details>
      <details style="margin-top:4px"><summary>Show behind (not deformed)…</summary>
        <div id="sdRefs" style="display:flex;gap:4px 14px;flex-wrap:wrap;padding:4px 0"></div>
      </details>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">
        <button type="button" id="sdAuto">✨ Auto-rig</button>
        <label>More bones <input id="sdSense" type="range" min="0" max="100" step="1" value="41" aria-label="Auto-rig: more or fewer bones"> Fewer bones <span style="opacity:.7">(bend <span id="sdSenseValue">5.8</span> px)</span></label>
        <button type="button" data-sd="outline">1 · Skin outline</button>
        <button type="button" data-sd="inner">Inner joint</button>
        <button type="button" data-sd="bone">Bone</button>
        <button type="button" data-sd="remove">Delete joint</button>
        <button type="button" data-sd="deform">2 · Deform</button>
        <button type="button" id="sdUndo">Undo</button>
        <button type="button" id="sdResetPose">Reset pose</button>
        <button type="button" id="sdClear">Clear rig</button>
      </div>
      <div id="sdHelp" style="opacity:.8;margin-bottom:6px"></div>
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start">
        <div style="flex:1 1 320px;max-width:760px">
          <canvas id="sdStage" style="width:100%;touch-action:none;background:repeating-conic-gradient(#475569 0 25%,#64748b 0 50%) 0 0/24px 24px"></canvas>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
            <label>Margin <input id="sdMargin" type="range" min="2" max="200" step="1"></label>
            <label>Stroke scale <input id="sdStroke" type="range" min="0.5" max="2" step="0.01"></label>
            <label>Behind opacity <input id="sdOpacity" type="range" min="0" max="1" step="0.05" value="0.6"></label>
          </div>
        </div>
        <div style="flex:1 1 220px;max-width:420px">
          <div>On the character (front / behind)</div>
          <div style="display:flex;gap:6px"><canvas id="sdFront" width="200" height="200" style="width:50%;background:#1e293b"></canvas><canvas id="sdBehind" width="200" height="200" style="width:50%;background:#1e293b"></canvas></div>
          <div id="sdPreviewStatus" style="opacity:.8"></div>
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <label>Source art PNG <input id="sdSourceFile" type="file" accept="image/png"></label>
        <label>Load rig <input id="sdRigFile" type="file" accept=".json,application/json"></label>
        <label>Library <select id="sdLibrary"><option value="">—</option><option value="./rigs/oldhighlandskasa-rear.json">Old Highlands Kasa rear</option></select></label>
        <button type="button" id="sdSaveRig">Download rig</button>
        <button type="button" id="sdSavePng">Download PNG(s)</button>
      </div>
      <div id="sdStatus" role="status" style="margin-top:6px"></div>`;
    document.body.appendChild(panel);
    $('#sdAuto').onclick = () => { snapshot(); autoRig(); };
    $('#sdSense').oninput = () => { $('#sdSenseValue').textContent = sensitivity(); };
    $('#sdSense').onchange = () => { if (S.auto) autoRig(); }; // Live retune until the rig is edited by hand.
    $('#sdClose').onclick = () => { panel.style.display = 'none'; };
    panel.querySelectorAll('[data-sd]').forEach(b => { b.onclick = () => setTool(b.dataset.sd); });
    $('#sdSprite').onchange = () => chooseSprite(+$('#sdSprite').value).catch(e => status(e.message));
    $('#sdFlip').onchange = draw;
    $('#sdOpacity').oninput = draw;
    $('#sdUndo').onclick = () => { const last = S.undo.pop(); if (last) { S.rig = JSON.parse(last); changed(); } };
    $('#sdResetPose').onclick = () => { snapshot(); resetPose(); changed(); };
    $('#sdClear').onclick = () => { snapshot(); const t = target(); S.rig = newRig(); S.rig.targets[S.slot.name] = { size: t.size, stroke: 1, joints: {} }; setTool('outline'); changed(); };
    $('#sdMargin').onchange = () => { snapshot(); S.rig.margin = +$('#sdMargin').value; changed(); };
    $('#sdStroke').onchange = () => { snapshot(); target().stroke = +$('#sdStroke').value; changed(); };
    $('#sdSourceFile').onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      const url = URL.createObjectURL(file);
      try { S.source = pixels(await loadImage(url)); S.custom = true; changed(); } catch (error) { status(error.message); } finally { URL.revokeObjectURL(url); e.target.value = ''; }
    };
    $('#sdRigFile').onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      try { await useRig(JSON.parse(await file.text())); } catch (error) { status('Rig not loaded: ' + error.message); }
      e.target.value = '';
    };
    $('#sdLibrary').onchange = async e => {
      if (!e.target.value) return;
      try { await useRig(await (await fetch(e.target.value)).json()); } catch (error) { status('Rig not loaded: ' + error.message); }
    };
    $('#sdSaveRig').onclick = () => download(URL.createObjectURL(new Blob([JSON.stringify(S.rig, null, 1)], { type: 'application/json' })), S.slot.name.replace(/\.png$/i, '') + '.rig.json');
    $('#sdSavePng').onclick = () => {
      for (const { slot, canvas } of outputs()) canvas.toBlob(blob => download(URL.createObjectURL(blob), slot.name), 'image/png');
    };
    const stage = $('#sdStage');
    stage.onpointerdown = pointerDown;
    stage.onpointermove = pointerMove;
    stage.onpointerup = stage.onpointercancel = () => { if (S.drag) { S.drag = null; changed(); } };
  }

  function download(url, name) {
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  // Every head/body sprite the fitter's current item draws for the current species.
  async function refreshSprites() {
    const ctx = bridge()?.context();
    const cfg = ctx?.garment?.cfg;
    const variant = cfg?.speciesVariants?.[`${ctx.species}_${ctx.gender}`]?.parts || cfg?.parts || {};
    const found = [];
    const walk = (node, path) => {
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'image' && value?.url) found.push({ label: path.join('.') + ' · ' + fileName(value.url), path: value.url, rear: false });
        else if (key === 'behindImage' && value?.url) found.push({ label: path.join('.') + ' behind · ' + fileName(value.url), path: value.url, rear: true });
        else walk(value, key === 'layers' ? path : path.concat(key));
      }
    };
    walk(variant, []);
    S.sprites = found.map(s => ({ ...s, name: fileName(s.path), url: ctx.assetUrl(s.path) }));
    if (!S.sprites.length) { status('Pick an item with sprites in the fitter first.'); return; }
    const options = S.sprites.map((s, i) => `<option value="${i}">${s.label.replace(/[<&]/g, '')}</option>`).join('');
    $('#sdSprite').innerHTML = options;
    S.refs.clear();
    S.loaded.clear(); // Another item or species may reuse a file name.
    S.edits.clear();
    for (const sprite of S.sprites) {
      const saved = stored(artKey(sprite.name));
      if (saved) try { S.edits.set(sprite.name, pixels(await loadImage(saved)).canvas); } catch (_) {}
    }
    const keep = S.sprites.findIndex(s => s.name === S.slot?.name);
    const rear = S.sprites.findIndex(s => s.rear);
    await chooseSprite(keep >= 0 ? keep : Math.max(0, rear));
  }

  async function chooseSprite(index) {
    S.slot = S.sprites[index];
    $('#sdSprite').value = index;
    const image = await loadImage(S.slot.url);
    S.source = pixels(image);
    S.refs.delete(S.slot.name);
    $('#sdFlip').checked = S.slot.rear; // Rear art is seen mirrored in game, so author it that way round.
    S.axis = await bridge().mirrorAxis(S.slot.path, image.naturalWidth, image.naturalHeight).catch(() => null) ?? image.naturalWidth / 2;
    S.pad = Math.ceil(Math.abs(2 * S.axis - image.naturalWidth)) + 4; // Room for the mirrored view without clipping.
    listReferences();
    S.undo = [];
    S.picked = null;
    const saved = stored(storeKey());
    S.custom = !!saved?.source;
    S.rig = saved?.schema === SCHEMA ? saved : newRig();
    S.rig.targets[S.slot.name] ||= { size: [image.naturalWidth, image.naturalHeight], stroke: 1, joints: clone(S.rig.bind) };
    if (saved?.source) S.source = pixels(await loadImage(new URL(saved.source, location.href).href));
    await loadGroup();
    setTool(S.rig.loop.length < 3 ? 'outline' : 'deform');
    changed(false); // Opening a sprite is not an edit: it must not overwrite what other sprites hold.
  }

  // A loaded rig applies to the selected sprite: its own target if it has one.
  async function useRig(rig) {
    if (rig?.schema !== SCHEMA || !Array.isArray(rig.loop) || !rig.bind) throw new Error('not a ' + SCHEMA + ' rig');
    // Jump to the sprite the rig was made for when the current one has no pose in it.
    const match = S.sprites.findIndex(sprite => rig.targets?.[sprite.name]);
    if (!rig.targets?.[S.slot.name] && match >= 0) await chooseSprite(match);
    snapshot();
    const next = { ...newRig(), ...clone(rig) };
    const own = next.targets?.[S.slot.name];
    const size = target().size;
    next.targets = { [S.slot.name]: own || { size, stroke: 1, joints: clone(next.bind) } };
    S.rig = next;
    if (next.source) { S.source = pixels(await loadImage(new URL(next.source, location.href).href)); S.custom = true; }
    await loadGroup();
    setTool('deform');
    changed();
  }

  // Exponential slider: fine control at the low end, up to 200 px of bend per bone at the top.
  const sensitivity = () => +(0.5 * 400 ** ($('#sdSense').value / 100)).toFixed(1);

  // ---- sprites deformed as one: they share the selected sprite's rig ----
  const groupSlots = () => (S.rig.group || []).map(name => S.sprites.find(sprite => sprite.name === name))
    .filter(slot => slot && slot !== S.slot && S.loaded.has(slot.name));

  async function loadMember(slot) {
    if (!S.loaded.has(slot.name)) S.loaded.set(slot.name, pixels(await loadImage(slot.url)));
  }

  function listReferences() {
    const box = $('#sdRefs');
    box.textContent = '';
    for (const slot of S.sprites) {
      if (slot === S.slot) continue;
      const label = document.createElement('label'), check = document.createElement('input');
      check.type = 'checkbox'; check.checked = S.refs.has(slot.name);
      check.onchange = async () => {
        if (!check.checked) S.refs.delete(slot.name);
        else try { S.refs.set(slot.name, await loadImage(slot.url)); } catch (error) { status(error.message); }
        draw();
      };
      label.append(check, ' ' + slot.label);
      box.appendChild(label);
    }
  }

  // Sprite pixel x -> workspace x, as { a, b } in x' = a*x + b. Every sprite shares one screen frame (the front
  // view's), so nothing shifts when switching sprites: rear art sits mirrored about the character's centre line,
  // exactly where the game shows it. Unticking/ticking Flip mirrors the whole workspace about that same line.
  function placement(rear) {
    let a = rear ? -1 : 1, b = rear ? 2 * S.axis : 0;
    if ($('#sdFlip').checked !== S.slot.rear) { a = -a; b = 2 * S.axis - b; }
    return { a, b: b + S.pad };
  }

  async function loadGroup() {
    for (const slot of S.sprites) if (slot !== S.slot && S.rig.group?.includes(slot.name)) await loadMember(slot);
    const box = $('#sdGroup');
    box.textContent = '';
    for (const slot of S.sprites) {
      if (slot === S.slot) continue;
      const label = document.createElement('label'), check = document.createElement('input');
      check.type = 'checkbox'; check.value = slot.name;
      check.onchange = async () => {
        try {
          if (check.checked) await loadMember(slot);
          snapshot();
          S.rig.group = (S.rig.group || []).filter(name => name !== slot.name).concat(check.checked ? [slot.name] : []);
          if (check.checked && S.rig.loop.length >= 3) coverGroup(S.rig);
          changed();
        } catch (error) { status(error.message); }
      };
      label.append(check, ' ' + slot.label);
      box.appendChild(label);
    }
  }

  // Selected sprite plus its group in the item's layer order.
  const members = () => {
    const group = groupSlots();
    return S.sprites.filter(slot => slot === S.slot || group.includes(slot))
      .map(slot => ({ slot, source: slot === S.slot ? S.source : S.loaded.get(slot.name) }));
  };

  // The shared rig in one member's own pixel space (identical for equal-sized sprites).
  function memberPose({ source }) {
    const t = target(), size = source === S.source ? t.size : [source.canvas.width, source.canvas.height];
    const scale = (joints, fx, fy) => Object.fromEntries(Object.entries(joints).map(([id, [x, y]]) => [id, [x * fx, y * fy]]));
    const bind = scale(S.rig.bind, source.canvas.width / S.source.canvas.width, source.canvas.height / S.source.canvas.height);
    return { rig: { ...S.rig, bind }, target: { size, stroke: t.stroke, joints: scale(t.joints, size[0] / t.size[0], size[1] / t.size[1]) } };
  }

  function outputs() {
    return members().map(member => {
      if (S.rig.loop.length < 3) return { slot: member.slot, canvas: member.source.canvas };
      const { rig, target: t } = memberPose(member), c = make(t.size[0], t.size[1]);
      const data = warp(member.source.data, member.source.canvas.width, member.source.canvas.height, rig, t);
      c.getContext('2d').putImageData(new ImageData(data, t.size[0], t.size[1]), 0, 0);
      return { slot: member.slot, canvas: c };
    });
  }

  function composite(canvases, [w, h]) {
    const c = make(w, h), x = c.getContext('2d');
    for (const canvas of canvases) x.drawImage(canvas, 0, 0, w, h);
    return c;
  }

  const boundArt = () => composite(members().map(m => m.source.canvas), [S.source.canvas.width, S.source.canvas.height]);

  // Followers ride the selected sprite's bones; only the margin widens to take in their art.
  function coverGroup(rig) {
    const art = pixels(boundArt());
    fitMargin(art.data, art.canvas.width, art.canvas.height, rig);
  }

  function autoRig() {
    const { canvas, data } = S.source, t = target();
    const found = autorig(data, canvas.width, canvas.height, { tolerance: sensitivity() }); // Followers add no bones.
    if (found.loop.length < 3) { status('No outline found on this sprite.'); return; }
    coverGroup(found);
    S.rig = { ...newRig(), ...found, source: S.rig.source, group: S.rig.group };
    S.rig.targets = { [S.slot.name]: { size: t.size, stroke: t.stroke, joints: clone(found.bind) } };
    setTool('deform');
    changed();
    S.auto = true;
    $('#sdHelp').textContent = `${Object.keys(found.bind).length} joints found. Slide toward Fewer bones if that is too many.`;
  }

  function snapshot() {
    S.auto = false; // Any other edit ends live auto-rig retuning.
    S.undo.push(JSON.stringify(S.rig));
    if (S.undo.length > 60) S.undo.shift();
  }

  function resetPose() { target().joints = clone(S.rig.bind); }

  function setTool(tool) {
    S.tool = tool;
    S.picked = null;
    panel.querySelectorAll('[data-sd]').forEach(b => { b.style.outline = b.dataset.sd === tool ? '2px solid #22d3ee' : ''; });
    $('#sdHelp').textContent = {
      outline: 'Tap around the sprite, just inside its outline. Drag a joint to adjust; tap near a line to add a joint into it.',
      inner: 'Tap inside the outline to add a joint the faces bend around.',
      bone: 'Tap two joints to add or remove a straight bone between them.',
      remove: 'Tap a joint to delete it.',
      deform: 'Drag a joint, or drag a line to move both its ends. The art follows.',
    }[tool];
    draw();
  }

  const editingBind = () => S.tool !== 'deform';
  const shown = () => editingBind() ? S.rig.bind : target().joints;
  const view = () => editingBind() ? [S.source.canvas.width, S.source.canvas.height] : target().size;

  const zoomFor = () => Math.max(1, Math.min(6, Math.floor(1100 / (view()[0] + 2 * S.pad))));

  function segments() {
    const loop = S.rig.loop;
    const edges = loop.length > 1 ? loop.map((a, i) => [a, loop[(i + 1) % loop.length]]) : [];
    return edges.concat(S.rig.bones);
  }

  function draw() {
    if (!S.source || !target()) return;
    const stage = $('#sdStage'), [w, h] = view(), z = zoomFor();
    stage.width = (w + 2 * S.pad) * z; stage.height = h * z;
    const x = stage.getContext('2d');
    x.imageSmoothingEnabled = false;
    const art = (image, rear) => {
      const { a, b } = placement(rear);
      x.setTransform(a * z, 0, 0, z, b * z, 0);
      x.drawImage(image, 0, 0, w, h);
      x.setTransform(1, 0, 0, 1, 0, 0);
    };
    const followers = groupSlots().map(slot => slot.name);
    x.globalAlpha = +$('#sdOpacity').value;
    for (const slot of S.sprites) if (S.refs.has(slot.name) && slot !== S.slot && !followers.includes(slot.name)) art(S.edits.get(slot.name) || S.refs.get(slot.name), slot.rear);
    x.globalAlpha = 1;
    const rigged = S.rig.loop.length >= 3;
    art(editingBind() || !rigged || !S.cache ? boundArt() : S.cache, S.slot.rear);
    const joints = shown(), px = stage.width / Math.max(1, stage.clientWidth); // one CSS pixel in canvas units
    const { a, b } = placement(S.slot.rear), sx = v => (a * v + b) * z;
    const line = (from, to) => { x.beginPath(); x.moveTo(sx(joints[from][0]), joints[from][1] * z); x.lineTo(sx(joints[to][0]), joints[to][1] * z); x.stroke(); };
    if (rigged) { // margin edge: art beyond it is left out
      const tris = meshTriangles(S.rig, joints, (S.rig.margin ?? 16) * (editingBind() ? 1 : target().stroke), []);
      x.strokeStyle = '#f472b6'; x.lineWidth = px; x.setLineDash([6 * px, 5 * px]);
      for (let i = 1; i < tris.length; i += 2) { x.beginPath(); x.moveTo(sx(tris[i][1][0]), tris[i][1][1] * z); x.lineTo(sx(tris[i][2][0]), tris[i][2][1] * z); x.stroke(); }
      x.setLineDash([]);
    }
    x.strokeStyle = '#22d3ee'; x.lineWidth = 2 * px;
    for (const [from, to] of segments()) if (joints[from] && joints[to]) line(from, to);
    x.font = `${12 * px}px system-ui`;
    for (const [id, p] of Object.entries(joints)) {
      x.beginPath(); x.arc(sx(p[0]), p[1] * z, 7 * px, 0, Math.PI * 2);
      x.fillStyle = S.picked === id ? '#facc15' : '#db2777'; x.fill();
      x.fillStyle = '#fff'; x.fillText(id, sx(p[0]) + 9 * px, p[1] * z - 6 * px);
    }
  }

  function render() {
    S.outputs = outputs();
    S.cache = composite(S.outputs.map(o => o.canvas), target().size);
  }

  const posed = (rig, pose) => pose.stroke !== 1 || Object.keys(rig.bind).some(id => String(rig.bind[id]) !== String(pose.joints[id]));

  // Records one sprite's edited art (or forgets it once it is back to the original).
  function keepArt(member) {
    const { name } = member.slot, rigged = S.rig.loop.length >= 3;
    const { rig, target: pose } = rigged ? memberPose(member) : { rig: S.rig, target: target() };
    const edited = rigged && (posed(rig, pose) || (member.slot === S.slot && S.custom));
    const canvas = S.outputs.find(o => o.slot === member.slot).canvas;
    if (edited) S.edits.set(name, canvas); else S.edits.delete(name);
    store(artKey(name), edited ? canvas.toDataURL() : null);
    return { rig, pose };
  }

  // Saves the rig and the edited art of every sprite it moved. A follower also gets the rig under its own name,
  // so opening it later shows the same bones and pose instead of its untouched art.
  function remember() {
    store(storeKey(), S.rig);
    for (const member of members()) {
      const kept = keepArt(member), { name } = member.slot;
      if (member.slot !== S.slot) store(storeKey(name), { ...kept.rig, group: [], source: undefined, targets: { [name]: kept.pose } });
    }
    // This sprite now has its own latest edit: stop other saved rigs re-posing it as a follower.
    for (const other of S.sprites) {
      const saved = other !== S.slot && stored(storeKey(other.name));
      if (saved?.group?.includes(S.slot.name)) store(storeKey(other.name), { ...saved, group: saved.group.filter(n => n !== S.slot.name) });
    }
  }

  function changed(edit = true) {
    const t = target();
    if (!t) return;
    render();
    const group = groupSlots().map(slot => slot.name);
    panel.querySelectorAll('#sdGroup input').forEach(c => { c.checked = group.includes(c.value); });
    $('#sdGroupLabel').textContent = group.length ? `Deforming ${group.length + 1} sprites as one` : 'Deform together with…';
    $('#sdMargin').value = S.rig.margin; $('#sdStroke').value = t.stroke;
    if (edit) remember(); else keepArt(members().find(m => m.slot === S.slot)); // Also picks up poses saved by earlier visits.
    draw();
    const lost = S.rig.loop.length < 3 ? 0 : members().reduce((sum, m) => sum + uncovered(m.source.data, m.source.canvas.width, m.source.canvas.height, memberPose(m).rig), 0);
    status(lost ? `${lost} visible pixels are outside the dashed margin and will be left out.` : '');
    preview();
  }

  async function preview() {
    const run = ++S.previewRun, note = $('#sdPreviewStatus');
    note.textContent = 'Rendering…';
    try {
      const others = S.sprites.filter(slot => S.edits.has(slot.name) && !S.outputs.some(o => o.slot === slot))
        .map(slot => ({ slot, canvas: S.edits.get(slot.name) })); // Edits made on other sprites stay on the character.
      const result = await bridge().preview(S.outputs.concat(others).map(o => ({ path: o.slot.path, rear: o.slot.rear, canvas: o.canvas })), run);
      if (run !== S.previewRun) return;
      for (const [id, canvas] of [['#sdFront', result.front], ['#sdBehind', result.behind]]) {
        const c = $(id); c.width = canvas.width; c.height = canvas.height; c.getContext('2d').drawImage(canvas, 0, 0);
      }
      note.textContent = '';
    } catch (error) {
      if (run === S.previewRun) note.textContent = 'Preview unavailable: ' + error.message;
    }
  }

  const nextId = () => { for (let i = 1; ; i++) if (!S.rig.bind['J' + i]) return 'J' + i; };

  function eventPoint(event) {
    const stage = $('#sdStage'), rect = stage.getBoundingClientRect(), z = zoomFor();
    const k = stage.width / rect.width / z;
    const { a, b } = placement(S.slot.rear);
    return { p: [((event.clientX - rect.left) * k - b) / a, (event.clientY - rect.top) * k], reach: 16 * k };
  }

  function addJoint(p) {
    const id = nextId(), at = [+p[0].toFixed(1), +p[1].toFixed(1)];
    S.rig.bind[id] = at;
    for (const t of Object.values(S.rig.targets)) t.joints[id] = at.slice();
    return id;
  }

  function pointerDown(event) {
    if (!S.source) return;
    const { p, reach } = eventPoint(event), joints = shown();
    const hit = Object.keys(joints).find(id => Math.hypot(joints[id][0] - p[0], joints[id][1] - p[1]) <= reach);
    const seg = segments().find(([a, b]) => joints[a] && joints[b] && segmentDistance(p, joints[a], joints[b]) <= reach * 0.7);
    const grab = ids => {
      snapshot();
      S.drag = { ids, from: p, start: ids.map(id => joints[id].slice()) };
      $('#sdStage').setPointerCapture(event.pointerId);
    };
    if (S.tool === 'deform') {
      if (hit) grab([hit]); else if (seg) grab(seg.slice());
    } else if (S.tool === 'remove') {
      if (!hit) return;
      snapshot();
      delete S.rig.bind[hit];
      for (const t of Object.values(S.rig.targets)) delete t.joints[hit];
      S.rig.loop = S.rig.loop.filter(id => id !== hit);
      S.rig.inner = S.rig.inner.filter(id => id !== hit);
      S.rig.bones = S.rig.bones.filter(bone => !bone.includes(hit));
      changed();
    } else if (S.tool === 'bone') {
      if (!hit) return;
      if (!S.picked) { S.picked = hit; draw(); return; }
      if (S.picked !== hit) {
        snapshot();
        const i = S.rig.bones.findIndex(([a, b]) => (a === S.picked && b === hit) || (a === hit && b === S.picked));
        if (i >= 0) S.rig.bones.splice(i, 1); else S.rig.bones.push([S.picked, hit]);
      }
      S.picked = null;
      changed();
    } else if (hit) {
      grab([hit]);
    } else {
      snapshot();
      const id = addJoint(p);
      if (S.tool === 'inner') S.rig.inner.push(id);
      else {
        const loop = S.rig.loop;
        const i = loop.findIndex((a, n) => segmentDistance(p, S.rig.bind[a], S.rig.bind[loop[(n + 1) % loop.length]]) <= reach);
        if (loop.length >= 3 && i >= 0) loop.splice(i + 1, 0, id); else loop.push(id);
      }
      changed();
    }
  }

  function pointerMove(event) {
    if (!S.drag) return;
    const { p } = eventPoint(event), joints = shown();
    S.drag.ids.forEach((id, i) => {
      joints[id] = [+(S.drag.start[i][0] + p[0] - S.drag.from[0]).toFixed(1), +(S.drag.start[i][1] + p[1] - S.drag.from[1]).toFixed(1)];
      // While skinning, poses that have not moved this joint follow the bind position.
      if (editingBind()) for (const t of Object.values(S.rig.targets)) if (String(t.joints[id]) === String(S.drag.start[i])) t.joints[id] = joints[id].slice();
    });
    if (editingBind()) S.drag.start = S.drag.ids.map(id => joints[id].slice()), S.drag.from = p;
    draw();
    if (S.drag.queued) return;
    S.drag.queued = requestAnimationFrame(() => {
      if (!S.drag) return;
      S.drag.queued = 0;
      if (!editingBind()) { render(); draw(); }
    });
  }

  document.getElementById('openSkinDeform')?.addEventListener('click', open);
  root.ClothingSkinDeform.open = open;
})();
