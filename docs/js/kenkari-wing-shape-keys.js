// Kenkari / Rakako'an wing shape keys (window.HobunjiWingShapeKeys).
//
// The parrot hand's body-coloured wing runs from the grip origin out to the proximal cap. When the
// hand rises toward its shoulder the wing used to stay full length and was then hidden, flattened or
// cut. Instead it swaps between authored KEYS of the same wing that close like a folding fan along an
// authored CUT CURVE (cutCurve, hand-local source units): the wing is measured as height above that
// curve, and the part above it is swept about a hinge at the curve's right end toward the curve while
// its radius shortens, so a closed wing lies along the curve. Everything at or below the curve
// (the digits, the lower-left lobe and the leading-edge notch) is never moved by any key. Every key
// keeps a minimum fan width (angleScale never reaches 0): never flat. The fan fades in over `ramp`
// above the curve, so there is no seam.
//
// Blend input is `reach`: hand-to-shoulder distance / the full wing's bone length. Reach >= 1 is the
// full wing; below it the wing closes so its cap lands on the shoulder and the generated bicep stays
// zero. Reach below the last key hands the remainder back to the bicep, as before. Keys are computed
// from the wing mesh's own vertices, so the original and optimized60 GLBs both work. Presentation
// only: gameplay never reads these positions.
(function (global) {
  'use strict';
  if (global.HobunjiWingShapeKeys) return;

  const DEFAULTS = {
    enabled: true,
    // The cut curve: a convex arch from the leading-edge notch (-2.105, 1.46) to the fan hinge, bowing `bow` above the
    // straight chord between them (a parabola: convex everywhere, never an inflection). Straight beyond the ends.
    cutCurve: { from: [-2.105, 1.46], to: [0.9, 0.72], bow: 0.12 },
    // The wing's centreline in the side view (z as a cubic of y, fitted to the mesh): the path the wing shortens along.
    // Folding straight down in Y would leave the upper wing at its own depth, a sudden sideways offset; instead every
    // vertex keeps its offset from this spine and rides it down. coefficients: [y³, y², y, 1].
    spine: { enabled: true, z: [0.00805, -0.05194, -0.07742, 0.04377] },
    ramp: 1.1, // Height above the curve over which the fan effect fades in (smootherstep: no crease).
    radiusRampDeg: 40, // Shortening fades in over this many degrees above the curve, so the curve's edge keeps its radius.
    smoothing: { iterations: 4, lambda: 0.5, mu: -0.53 }, // Taubin relaxation of every shortened key: no sharp angles, no shrinkage.
    // Driver. The whisker (js/wing-portrait-whisker.js) lets the wing extend as far as it can without touching the portrait's opaque
    // art (its spine must not go behind the card, by more than clearance, wherever the card is opaque); margin (the radius of the whisker-tip sphere)/clearance are fractions of the portrait height; extendPerSecond eases lengthening (shortening is immediate: no touching).
    // With the whisker off (or before a portrait exists) the older distance rule applies: closing starts at startReach full wings.
    whisker: { enabled: true, mode: 'outline', outlineGeometry: 'original', outlineMargin: 0.006, outlineClearance: 0.09, outlineSamples: 64, margin: 0.03, clearance: 0.01, samples: 24, extendPerSecond: 2.5, retractPerSecond: 7, smoothSeconds: 0.15 },
    startReach: 1.35, // Wing begins to close once the shoulder is closer than this many full wings: >1 so it is already closing before it would lie over the torso. The gap to the shoulder is bridged by the arm (bicep) meanwhile.
    // thickness (optional): the folded wing is squeezed into a band at most this tall above the curve (smooth, order-preserving),
    // so the shortest key literally is the cut curve with a hair of body, never degenerate. Others have none.
    // angleScale: fraction of the fan's angular spread kept (floor > 0: never flat). radiusScale: wing length kept.
    // `reach` is derived from each key's cap length (deriveReaches), not authored.
    keys: [
      { name: 'full', reach: 1, angleScale: 1, radiusScale: 1 },
      { name: 'three-quarter', reach: 1, angleScale: 0.78, radiusScale: 0.88 },
      { name: 'half', reach: 1, angleScale: 0.55, radiusScale: 0.77 },
      { name: 'tucked', reach: 1, angleScale: 0.25, radiusScale: 0.86, thickness: 0.14 },
    ],
  };
  const settings = JSON.parse(JSON.stringify(DEFAULTS));
  const MIN_ANGLE_SCALE = 0.2; // Hard floor whatever is configured.
  const EPSILON = 0.004; // Reach change below this never rewrites vertices (idle breathing).
  let revision = 1;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const smooth = t => t * t * t * (t * (t * 6 - 15) + 10); // smootherstep: zero slope AND curvature at both ends.

  function configure(patch) {
    if (patch && typeof patch === 'object') {
      if (typeof patch.enabled === 'boolean') settings.enabled = patch.enabled;
      if (patch.smoothing && typeof patch.smoothing === 'object') for (const k of ['iterations', 'lambda', 'mu']) if (Number.isFinite(Number(patch.smoothing[k]))) settings.smoothing[k] = Number(patch.smoothing[k]);
      if (patch.whisker && typeof patch.whisker === 'object') {
        if (typeof patch.whisker.enabled === 'boolean') settings.whisker.enabled = patch.whisker.enabled;
        if (patch.whisker.mode === 'outline' || patch.whisker.mode === 'spine') settings.whisker.mode = patch.whisker.mode;
        if (patch.whisker.outlineGeometry === 'original' || patch.whisker.outlineGeometry === 'keyed') settings.whisker.outlineGeometry = patch.whisker.outlineGeometry;
        for (const k of ['margin', 'outlineMargin', 'outlineClearance', 'outlineSamples', 'clearance', 'samples', 'extendPerSecond', 'retractPerSecond', 'smoothSeconds']) if (Number.isFinite(Number(patch.whisker[k]))) settings.whisker[k] = Math.max(0, Number(patch.whisker[k]));
      }
      if (patch.spine && typeof patch.spine === 'object') {
        if (typeof patch.spine.enabled === 'boolean') settings.spine.enabled = patch.spine.enabled;
        if (Array.isArray(patch.spine.z) && patch.spine.z.length === 4 && patch.spine.z.every(n => Number.isFinite(Number(n)))) settings.spine.z = patch.spine.z.map(Number);
      }
      for (const k of ['radiusRampDeg', 'ramp', 'startReach']) if (Number.isFinite(Number(patch[k]))) settings[k] = Number(patch[k]);
      const cc = patch.cutCurve;
      if (cc && [cc.from, cc.to].every(q => Array.isArray(q) && Number.isFinite(Number(q[0])) && Number.isFinite(Number(q[1]))) && Number(cc.to[0]) > Number(cc.from[0])) {
        settings.cutCurve = { from: [Number(cc.from[0]), Number(cc.from[1])], to: [Number(cc.to[0]), Number(cc.to[1])], bow: Math.max(0, Number(cc.bow) || 0) };
      }
      if (Array.isArray(patch.keys) && patch.keys.length >= 1) {
        settings.keys = patch.keys.map(k => ({ name: String(k.name || ''), reach: 1, angleScale: Math.max(MIN_ANGLE_SCALE, Number(k.angleScale) || 1), radiusScale: Number(k.radiusScale) || 1, thickness: Number(k.thickness) > 0 ? Number(k.thickness) : 0 }))
          .sort((a, b) => b.radiusScale - a.radiusScale);
      }
      revision++;
      if (lastCap) deriveReaches(lastCap); // Key reaches depend on the curve and the keys: keep them current for live visuals.
    }
    return JSON.parse(JSON.stringify(settings));
  }
  function resetSettings() { return configure(JSON.parse(JSON.stringify(DEFAULTS))); }
  let lastCap = null; // The full wing's cap (source units), from the first attach.
  let previewReach = null; // Author tools can force a reach (null = the solver's).
  function setPreviewReach(value) {
    const next = value == null || !Number.isFinite(Number(value)) ? null : Number(value);
    if (next === previewReach) return;
    previewReach = next;
    for (const visual of live) { const state = states.get(visual); if (state) setReach(visual, state.solverReach); } // Apply now: the solver only calls setReach when it re-aims.
  } // No revision bump: setReach compares the resolved keys, so a sweep never re-relaxes the mesh.

  // Height of the cut curve at x: chord + a parabolic bow (convex), continued by the end tangents beyond the ends.
  function curveY(x, c = settings.cutCurve) {
    const [x0, y0] = c.from, [x1, y1] = c.to, w = x1 - x0, chord = (y1 - y0) / w;
    const u = clamp((x - x0) / w, 0, 1), bow = 4 * c.bow * u * (1 - u);
    const slope = chord + 4 * c.bow * (1 - 2 * u) / w; // d/dx at the clamped point: the straight continuation outside [x0, x1].
    return y0 + chord * (u * w) + bow + (x - (x0 + u * w)) * slope;
  }
  // Depth of the wing's centreline at height y. Zero everywhere when following the spine is off.
  function spineZ(y, sp = settings.spine) {
    if (!sp.enabled) return 0;
    const c = sp.z, yy = clamp(y, -0.8, 3.3); // The fit is only trusted over the wing's own height.
    return ((c[0] * yy + c[1]) * yy + c[2]) * yy + c[3];
  }
  // Fan map of one point in curve-straightened space (x, v = y - curve(x)); v must be > 0. Hinge: (curve end, 0).
  function fanXV(out, x, v, key) {
    const hx = settings.cutCurve.to[0];
    const dx = x - hx, r = Math.hypot(dx, v);
    if (r < 1e-9) { out[0] = x; out[1] = v; return out; }
    const delta = Math.atan2(v, dx) - Math.PI; // Angle above the curve's ray (the -X direction): <= 0 for v >= 0.
    const aScale = Math.max(MIN_ANGLE_SCALE, key.angleScale);
    const ramp = smooth(clamp(-delta / Math.max(1e-6, settings.radiusRampDeg * Math.PI / 180), 0, 1));
    const t2 = Math.PI + delta * aScale, r2 = r * (1 - (1 - key.radiusScale) * ramp);
    let v2 = Math.max(0, Math.sin(t2) * r2);
    if (key.thickness > 0) v2 = key.thickness * Math.tanh(v2 / key.thickness); // Soft ceiling: a band along the curve, never a sharp edge.
    out[0] = hx + Math.cos(t2) * r2; out[1] = v2;
    return out;
  }
  const scratch = [0, 0];
  // Position of one wing vertex in a key. On or below the cut curve it is returned untouched.
  function keyedPoint(out, o, p, key) {
    const c = curveY(p[0]), v = p[1] - c;
    if (v <= 0 || (key.angleScale === 1 && key.radiusScale === 1 && !(key.thickness > 0))) { out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; return; }
    const ramp = key.thickness > 0 ? Math.min(settings.ramp, key.thickness * 1.5) : settings.ramp; // A band key fades in over about its own thickness, so its end shape is the band itself.
    const w = smooth(clamp(v / Math.max(1e-6, ramp), 0, 1));
    fanXV(scratch, p[0], v, key);
    const nx = scratch[0], ny = curveY(nx) + scratch[1]; // Back onto the curve: the closed wing follows it.
    const oy = p[1] + (ny - p[1]) * w;
    out[o] = p[0] + (nx - p[0]) * w; out[o + 1] = oy; out[o + 2] = p[2] + spineZ(oy) - spineZ(p[1]); // Rides the spine: keeps its offset from the centreline, no sideways jump.
  }
  function capFor(cap, key, out) { // The cap rides the same map (it is far above the ramp).
    const v = cap.y - curveY(cap.x);
    fanXV(scratch, cap.x, v, key);
    out.x = scratch[0]; out.y = curveY(scratch[0]) + scratch[1]; out.z = cap.z + spineZ(out.y) - spineZ(cap.y);
    return out;
  }
  // Cap length of each key relative to the full wing: the reach at which the key is shown.
  const capScratch = { x: 0, y: 0, z: 0 };
  function deriveReaches(cap, keys = settings.keys) {
    const full = Math.hypot(cap.x, cap.y, cap.z);
    for (const k of keys) { capFor(cap, k, capScratch); k.reach = Math.hypot(capScratch.x, capScratch.y, capScratch.z) / full; }
    keys.sort((a, b) => b.reach - a.reach);
  }

  // Pair of neighbouring keys and the blend between them for a reach. Pure; unit-testable.
  function resolveKeys(reach, keys = settings.keys) {
    const r = Number.isFinite(reach) ? reach / Math.max(1e-6, settings.startReach) : 1;
    if (r >= keys[0].reach) return { a: 0, b: 0, t: 0 };
    const last = keys.length - 1;
    if (r <= keys[last].reach) return { a: last, b: last, t: 0 };
    let i = 0;
    while (i < last - 1 && r < keys[i + 1].reach) i++;
    const hi = keys[i].reach, lo = keys[i + 1].reach;
    return { a: i, b: i + 1, t: smooth(clamp((hi - r) / Math.max(1e-6, hi - lo), 0, 1)) };
  }

  const rk = { a: 0, b: 0, t: 0 };
  function resolveKeysInto(reach, out) { // resolveKeys without the allocation (hot path of the outline search).
    const r = reach / Math.max(1e-6, settings.startReach), keys = settings.keys, last = keys.length - 1;
    if (r >= keys[0].reach) { out.a = 0; out.b = 0; out.t = 0; return out; }
    if (r <= keys[last].reach) { out.a = last; out.b = last; out.t = 0; return out; }
    let i = 0;
    while (i < last - 1 && r < keys[i + 1].reach) i++;
    const hi = keys[i].reach, lo = keys[i + 1].reach;
    out.a = i; out.b = i + 1; out.t = smooth(clamp((hi - r) / Math.max(1e-6, hi - lo), 0, 1));
    return out;
  }

  const states = new WeakMap(); // visual -> state
  const live = new Set(); // Attached visuals, for author tools (pruned when a visual leaves its rig).
  function wingMeshes(visual) {
    const list = [];
    visual?.traverse?.(m => { if (m.isMesh && m.userData?.hobunjiPortraitOccludedWingLayer === true) list.push(m); });
    return list;
  }

  // Welds vertices that share a position (seam duplicates) and records the unique-vertex neighbourhood, so
  // smoothing moves a seam as one and never tears it.
  function buildPart(position, index, used) {
    const source = Float32Array.from(position.array), indices = Uint32Array.from(used);
    const uidOf = new Int32Array(position.count).fill(-1), byKey = new Map(), reps = [];
    for (const i of indices) {
      const key = Math.round(source[i * 3] * 1e4) + ',' + Math.round(source[i * 3 + 1] * 1e4) + ',' + Math.round(source[i * 3 + 2] * 1e4);
      let u = byKey.get(key);
      if (u === undefined) { u = reps.length; byKey.set(key, u); reps.push(i); }
      uidOf[i] = u;
    }
    const sets = reps.map(() => new Set());
    if (index) for (let t = 0; t + 2 < index.count; t += 3) {
      const a = uidOf[index.getX(t)], b = uidOf[index.getX(t + 1)], c = uidOf[index.getX(t + 2)];
      sets[a].add(b).add(c); sets[b].add(a).add(c); sets[c].add(a).add(b);
    }
    const adj = sets.map((set, u) => Int32Array.from([...set].filter(n => n !== u)));
    const tris = new Uint32Array(index ? index.count : 0);
    for (let t = 0; t < tris.length; t++) tris[t] = index.getX(t);
    return { position, source, indices, keyed: new Map(), uidOf, reps: Int32Array.from(reps), adj, free: new Uint8Array(reps.length), freeRevision: -1, tris };
  }

  // Taubin relaxation (shrink λ then inflate μ) of the unique vertices above the curve, written back to every
  // duplicate. Run once per key and cached.
  function relax(part, data) {
    const { iterations, lambda, mu } = settings.smoothing;
    if (!(iterations > 0)) return;
    if (part.freeRevision !== revision) { // On/below the (possibly edited) curve stays fixed.
      for (let u = 0; u < part.reps.length; u++) { const o = part.reps[u] * 3; part.free[u] = part.source[o + 1] - curveY(part.source[o]) > 0 ? 1 : 0; }
      part.freeRevision = revision;
    }
    const n = part.reps.length, U = new Float32Array(n * 3), D = new Float32Array(n * 3);
    for (let u = 0; u < n; u++) for (let c = 0; c < 3; c++) U[u * 3 + c] = data[part.reps[u] * 3 + c];
    const pass = f => {
      for (let u = 0; u < n; u++) {
        const nb = part.adj[u];
        if (!part.free[u] || !nb.length) { D[u * 3] = D[u * 3 + 1] = D[u * 3 + 2] = 0; continue; }
        let x = 0, y = 0, z = 0;
        for (let k = 0; k < nb.length; k++) { x += U[nb[k] * 3]; y += U[nb[k] * 3 + 1]; z += U[nb[k] * 3 + 2]; }
        D[u * 3] = (x / nb.length - U[u * 3]) * f; D[u * 3 + 1] = (y / nb.length - U[u * 3 + 1]) * f; D[u * 3 + 2] = (z / nb.length - U[u * 3 + 2]) * f;
      }
      for (let k = 0; k < n * 3; k++) U[k] += D[k];
    };
    for (let it = 0; it < iterations; it++) { pass(lambda); pass(mu); }
    for (const i of part.indices) { const u = part.uidOf[i]; if (part.free[u]) for (let c = 0; c < 3; c++) data[i * 3 + c] = U[u * 3 + c]; }
  }

  // Per-visual setup. restCap = the GLB's measured proximal cap in source units (shared frozen object).
  function attach(visual, restCap) {
    detach(visual);
    if (!visual || !restCap) return null;
    const meshes = wingMeshes(visual);
    if (!meshes.length || !(restCap.y - curveY(restCap.x) > settings.ramp)) return null;
    deriveReaches(restCap);
    const parts = [];
    for (const mesh of meshes) {
      const position = mesh.geometry?.getAttribute?.('position'), index = mesh.geometry?.getIndex?.();
      if (!position?.array) continue;
      const used = new Set();
      const count = index ? index.count : position.count;
      for (let i = 0; i < count; i++) used.add(index ? index.getX(i) : i);
      const part = buildPart(position, index, used); part.mesh = mesh; // The wing mesh: its matrixWorld carries the live pose for the whisker.
      parts.push(part);
    }
    if (!parts.length) return null;
    const state = { visual, restCap: { x: restCap.x, y: restCap.y, z: restCap.z }, parts, reach: Infinity, solverReach: Infinity, revision: 0, a: 0, b: 0, t: 0 };
    // A per-visual cap so the shared frozen landmark is never mutated; read live by copySocketToCapLocal.
    visual.userData.wristLandmark = { x: restCap.x, y: restCap.y, z: restCap.z };
    visual.userData.wristLandmarkRest = state.restCap;
    states.set(visual, state);
    live.add(visual);
    lastCap = state.restCap;
    return state;
  }
  function detach(visual) {
    const state = visual && states.get(visual);
    if (!state) return;
    for (const part of state.parts) { part.position.array.set(part.source); part.position.needsUpdate = true; }
    if (visual.userData) visual.userData.wristLandmark = state.restCap;
    states.delete(visual);
    live.delete(visual);
  }

  function keyedArray(part, keyIndex) {
    const cached = part.keyed.get(keyIndex);
    if (cached && cached.revision === revision) return cached.data;
    const key = settings.keys[keyIndex], data = new Float32Array(part.source.length), p = [0, 0, 0];
    data.set(part.source);
    for (const i of part.indices) {
      const o = i * 3;
      p[0] = part.source[o]; p[1] = part.source[o + 1]; p[2] = part.source[o + 2];
      keyedPoint(data, o, p, key);
    }
    if (key.angleScale !== 1 || key.radiusScale !== 1 || key.thickness > 0) relax(part, data);
    part.keyed.set(keyIndex, { data, revision });
    return data;
  }

  const capA = { x: 0, y: 0, z: 0 }, capB = { x: 0, y: 0, z: 0 };
  // Applies a reach to this visual. Returns true when vertices were rewritten.
  // ctx (optional, from the pose solver): {root, restBone, distance}. With it the portrait whisker sets the reach: the full wing's
  // spine, through the hand's live pose, feels for the portrait's opaque art; the wing is as long as the spine got before contact.
  // The whisker must not depend on the wing's current length, or it chases itself: a shorter wing moves the cap, the hand re-aims at the
  // shoulder, the wing's pose against the portrait changes, the length changes again. So the wing is measured in the pose it would have
  // if it were aimed at FULL length: the live pose turned (about the grip) so the full cap direction takes the place of the current one.
  let preM = null, preQ = null, preA = null, preB = null;
  function fullAimPose(visual, state) {
    const T = global.THREE;
    if (!T) return null;
    if (!preM) { preM = new T.Matrix4(); preQ = new T.Quaternion(); preA = new T.Vector3(); preB = new T.Vector3(); }
    const rest = state.restCap, cur = visual.userData.wristLandmark || rest;
    preA.set(rest.x, rest.y, rest.z); preB.set(cur.x, cur.y, cur.z);
    if (preA.lengthSq() < 1e-12 || preB.lengthSq() < 1e-12) return preM.identity();
    preQ.setFromUnitVectors(preA.normalize(), preB.normalize()); // Rotates the full cap direction onto the current one.
    return preM.makeRotationFromQuaternion(preQ);
  }

  const prep = {};
  // Smallest gap (<= 0 = touching) over the wing's sampled vertices when the wing is `ratio` of full length (the key blend for that
  // length, through the hand's live pose). Samples are a fixed stride of the wing's own vertices: its real outline, not a centreline.
  function outlineGap(state, ratio, record) {
    const original = settings.whisker.outlineGeometry !== 'keyed'; // 'original': the GLB's own wing scaled about the grip origin.
    if (!original) resolveKeysInto(ratio * settings.startReach, rk);
    const W = global.HobunjiWingWhisker, part = state.parts[0], ka = original ? part.source : keyedArray(part, rk.a), kb = original ? ka : keyedArray(part, rk.b), t = original ? 0 : rk.t, ids = state.outline;
    let min = Infinity;
    for (let k = 0; k < ids.length; k++) {
      const o = ids[k] * 3, m = original ? ratio : 1;
      const x = (ka[o] + (kb[o] - ka[o]) * t) * m, y = (ka[o + 1] + (kb[o + 1] - ka[o + 1]) * t) * m, z = (ka[o + 2] + (kb[o + 2] - ka[o + 2]) * t) * m;
      const g = W.gap(prep, x, y, z);
      if (g < min) min = g;
      if (record) { const e = preM ? preM.elements : null; if (e) { record[k * 3] = e[0] * x + e[4] * y + e[8] * z; record[k * 3 + 1] = e[1] * x + e[5] * y + e[9] * z; record[k * 3 + 2] = e[2] * x + e[6] * y + e[10] * z; } else { record[k * 3] = x; record[k * 3 + 1] = y; record[k * 3 + 2] = z; } }
    }
    return min;
  }
  function measureOutline(state, ctx, pre) {
    const W = global.HobunjiWingWhisker, w = settings.whisker, part = state.parts[0];
    if (!W.prepare(ctx.root, part.mesh, { margin: w.outlineMargin, clearance: w.outlineClearance }, prep, pre)) return null;
    const want = Math.max(8, w.outlineSamples | 0);
    if (!state.outline || state.outlineWant !== want || state.outlineRev !== revision) {
      const all = part.indices, stride = Math.max(1, Math.floor(all.length / want)), ids = [];
      for (let i = 0; i < all.length; i += stride) ids.push(all[i]);
      state.outline = Uint32Array.from(ids); state.outlineWant = want; state.outlineRev = revision;
      state.outlinePts = new Float32Array(ids.length * 3);
    }
    if (outlineGap(state, 1, null) > 0) return { fraction: 1, contact: false };
    const STEPS = 16;
    let hit = 1, clear = -1;
    for (let k = 1; k <= STEPS; k++) { const r = 1 - k / STEPS; if (outlineGap(state, r, null) > 0) { clear = r; break; } hit = r; }
    if (clear < 0) return { fraction: 0, contact: true };
    for (let it = 0; it < 6; it++) { const mid = (clear + hit) / 2; if (outlineGap(state, mid, null) > 0) clear = mid; else hit = mid; } // Refine between the last contact and clear.
    return { fraction: clear, contact: true };
  }
  function measureWhisker(visual, ctx) { // Run after the hand is aimed: the spine is read through the hand's final world matrix.
    const state = visual && states.get(visual), W = global.HobunjiWingWhisker, w = settings.whisker;
    if (!state || !w.enabled || !W || !ctx) return false;
    if (w.mode === 'outline' && W.prepare) {
      const found = measureOutline(state, ctx, fullAimPose(visual, state));
      state.root = ctx.root;
      if (!found) { state.found = null; return false; }
      state.found = found;
      outlineGap(state, found.fraction, state.outlinePts); // Keep the evaluated outline for the lab's preview.
      return true;
    }
    const n = w.samples | 0, pts = state.spinePts && state.spinePts.length === n * 3 ? state.spinePts : (state.spinePts = new Float32Array(n * 3));
    const cap = state.restCap;
    for (let i = 0; i < n; i++) { // The full wing's spine in source space: grip origin to the cap, depth riding the centreline.
      const y = cap.y * i / (n - 1);
      pts[i * 3] = cap.x * y / cap.y; pts[i * 3 + 1] = y; pts[i * 3 + 2] = spineZ(y);
    }
    const found = W.spineFraction(ctx.root, state.parts[0].mesh, pts, w, fullAimPose(visual, state));
    if (!found) { state.found = null; return false; }
    state.root = ctx.root;
    state.found = { fraction: found.fraction, contact: found.contact }; // Applied by the next setReach (one frame later).
    return true;
  }
  function whiskerReach(state, ctx, reach) {
    const w = settings.whisker;
    state.whisker = null;
    if (!w.enabled || !ctx || !(ctx.restBone > 0) || !state.found) return reach; // No portrait yet / not measured: the distance rule.
    const found = state.found;
    const now = global.performance?.now?.() ?? 0, dt = state.wTime ? Math.min(0.1, Math.max(0, (now - state.wTime) / 1000)) : 0;
    state.wTime = now;
    // Low-pass the measurement first: while the camera or hand moves quickly the contact can flicker frame to frame (the portrait plane turns
    // under the wing); a short time constant turns flicker into a steady average, and the rate limits below handle real changes.
    const raw = clamp(found.fraction, 0, 1), k = w.smoothSeconds > 0 && dt > 0 ? 1 - Math.exp(-dt / w.smoothSeconds) : 1;
    state.wFiltered = state.wFiltered === undefined ? raw : state.wFiltered + (raw - state.wFiltered) * k;
    const target = clamp(Math.min(state.wFiltered, ctx.distance / ctx.restBone), 0, 1); // Fraction of the full wing: never longer than the way to the shoulder.
    let cur = state.wRatio === undefined ? target : state.wRatio;
    cur = target < cur ? Math.max(target, cur - w.retractPerSecond * dt) : Math.min(target, cur + w.extendPerSecond * dt); // Shorten fast, lengthen gently: both eased, so crossing an edge never snaps the wing.
    state.wRatio = cur;
    state.whisker = { fraction: found.fraction, contact: found.contact, ratio: cur, target };
    return cur * settings.startReach; // As a reach input: resolveKeys divides by startReach.
  }
  function setReach(visual, reach, ctx) {
    const state = visual && states.get(visual);
    if (!state) return false;
    state.solverReach = reach;
    if (previewReach === null) reach = whiskerReach(state, ctx, reach); // What the pose solver asked for; the preview override replaces it only for the draw.
    if (previewReach !== null) reach = previewReach;
    const { a, b, t } = settings.enabled ? resolveKeys(reach) : { a: 0, b: 0, t: 0 };
    if (state.revision === revision && a === state.a && b === state.b && Math.abs(t - state.t) < EPSILON) return false;
    state.reach = reach; state.revision = revision; state.a = a; state.b = b; state.t = t;
    for (const part of state.parts) {
      const ka = keyedArray(part, a), kb = keyedArray(part, b), out = part.position.array;
      for (const i of part.indices) {
        const o = i * 3;
        out[o] = ka[o] + (kb[o] - ka[o]) * t; out[o + 1] = ka[o + 1] + (kb[o + 1] - ka[o + 1]) * t; out[o + 2] = ka[o + 2] + (kb[o + 2] - ka[o + 2]) * t;
      }
      part.position.needsUpdate = true;
    }
    capFor(state.restCap, settings.keys[a], capA); capFor(state.restCap, settings.keys[b], capB); // The cap follows the wing.
    const cap = visual.userData.wristLandmark;
    cap.x = capA.x + (capB.x - capA.x) * t; cap.y = capA.y + (capB.y - capA.y) * t; cap.z = capA.z + (capB.z - capA.z) * t;
    return true;
  }
  function scaleOf(visual) { // Cap length now / full cap length (1 = full wing).
    const s = visual && states.get(visual), c = s && visual.userData.wristLandmark;
    return s ? Math.hypot(c.x, c.y, c.z) / Math.hypot(s.restCap.x, s.restCap.y, s.restCap.z) : 1;
  }

  // Read-only snapshot of the first live wing for author tools: source and current vertices, triangles, key state.
  function inspect(only) { // only: a specific attached hand visual (default: the first live one).
    for (const visual of only ? [only] : live) {
      const state = states.get(visual);
      if (!state || !visual.parent) { if (!state) live.delete(visual); continue; }
      const part = state.parts[0];
      return { source: part.source, current: part.position.array, tris: part.tris, a: state.a, b: state.b, t: state.t, reach: state.reach, whisker: state.whisker, cap: visual.userData.wristLandmark, restCap: state.restCap, scale: scaleOf(visual) };
    }
    return null;
  }

  function inspectAll() { // Every live wing hand: [{name, ...inspect()}] (name = the hand visual's name, e.g. left_hand_visual).
    const byName = new Map(); // A rebuilt avatar can leave an older visual behind: the newest of each name wins.
    for (const visual of live) {
      const snap = inspect(visual), state = states.get(visual);
      if (snap) { snap.name = visual.name || ''; snap.mesh = state.parts[0].mesh; snap.spine = state.spinePts || null; snap.root = state.root || null; snap.mode = settings.whisker.mode; snap.outlinePts = state.outlinePts || null; snap.outlineCount = state.outline ? state.outline.length : 0; byName.set(snap.name || byName.size, snap); }
    }
    return [...byName.values()];
  }

  global.HobunjiWingShapeKeys = {
    attach, detach, setReach, measureWhisker, scaleOf, resolveKeys, keyedPoint, curveY, spineZ, fanXV, deriveReaches, configure, resetSettings, setPreviewReach, inspect, inspectAll,
    getSettings: () => JSON.parse(JSON.stringify(settings)), DEFAULTS: JSON.parse(JSON.stringify(DEFAULTS)),
    has: visual => states.has(visual),
  };
})(typeof window === 'undefined' ? globalThis : window);
