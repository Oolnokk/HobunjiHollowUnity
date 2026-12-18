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
    // The cut curve, left to right (the notch at (-2.105, 1.46) sits just under its left end). Smooth through
    // these points and straight beyond them. The fan hinges at the last point.
    cutCurve: [[-2.15, 1.6], [-1.5, 1.33], [-0.85, 1.1], [0, 0.9], [0.9, 0.72]],
    ramp: 0.6, // Height above the curve over which the fan effect fades in.
    radiusRampDeg: 22, // Shortening fades in over this many degrees above the curve, so the curve's edge keeps its radius.
    startReach: 1, // Wing begins to close once the shoulder is closer than this many full wings.
    // angleScale: fraction of the fan's angular spread kept (floor > 0: never flat). radiusScale: wing length kept.
    // `reach` is derived from each key's cap length (deriveReaches), not authored.
    keys: [
      { name: 'full', reach: 1, angleScale: 1, radiusScale: 1 },
      { name: 'three-quarter', reach: 1, angleScale: 0.78, radiusScale: 0.88 },
      { name: 'half', reach: 1, angleScale: 0.55, radiusScale: 0.77 },
      { name: 'tucked', reach: 1, angleScale: 0.34, radiusScale: 0.64 },
    ],
  };
  const settings = JSON.parse(JSON.stringify(DEFAULTS));
  const MIN_ANGLE_SCALE = 0.2; // Hard floor whatever is configured.
  const EPSILON = 0.004; // Reach change below this never rewrites vertices (idle breathing).
  let revision = 1;
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const smooth = t => t * t * (3 - 2 * t);

  function configure(patch) {
    if (patch && typeof patch === 'object') {
      if (typeof patch.enabled === 'boolean') settings.enabled = patch.enabled;
      for (const k of ['radiusRampDeg', 'ramp', 'startReach']) if (Number.isFinite(Number(patch[k]))) settings[k] = Number(patch[k]);
      if (Array.isArray(patch.cutCurve) && patch.cutCurve.length >= 2 && patch.cutCurve.every(q => Array.isArray(q) && Number.isFinite(Number(q[0])) && Number.isFinite(Number(q[1])))) {
        settings.cutCurve = patch.cutCurve.map(q => [Number(q[0]), Number(q[1])]).sort((m, n) => m[0] - n[0]);
      }
      if (Array.isArray(patch.keys) && patch.keys.length >= 1) {
        settings.keys = patch.keys.map(k => ({ name: String(k.name || ''), reach: 1, angleScale: Math.max(MIN_ANGLE_SCALE, Number(k.angleScale) || 1), radiusScale: Number(k.radiusScale) || 1 }))
          .sort((a, b) => b.radiusScale - a.radiusScale);
      }
      revision++;
    }
    return JSON.parse(JSON.stringify(settings));
  }

  // Height of the cut curve at x: Catmull-Rom through the control points, straight beyond the ends.
  function curveY(x, pts = settings.cutCurve) {
    const n = pts.length;
    if (x <= pts[0][0]) return pts[0][1] + (pts[1][1] - pts[0][1]) / (pts[1][0] - pts[0][0]) * (x - pts[0][0]);
    if (x >= pts[n - 1][0]) return pts[n - 1][1] + (pts[n - 1][1] - pts[n - 2][1]) / (pts[n - 1][0] - pts[n - 2][0]) * (x - pts[n - 1][0]);
    let i = 0;
    while (i < n - 2 && x > pts[i + 1][0]) i++;
    const x0 = pts[i][0], x1 = pts[i + 1][0], h = x1 - x0, u = (x - x0) / h;
    const slope = j => j <= 0 ? (pts[1][1] - pts[0][1]) / (pts[1][0] - pts[0][0]) : j >= n - 1 ? (pts[n - 1][1] - pts[n - 2][1]) / (pts[n - 1][0] - pts[n - 2][0]) : (pts[j + 1][1] - pts[j - 1][1]) / (pts[j + 1][0] - pts[j - 1][0]);
    const m0 = slope(i) * h, m1 = slope(i + 1) * h, u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * pts[i][1] + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * pts[i + 1][1] + (u3 - u2) * m1;
  }
  // Fan map of one point in curve-straightened space (x, v = y - curve(x)); v must be > 0. Hinge: (curve end, 0).
  function fanXV(out, x, v, key) {
    const hx = settings.cutCurve[settings.cutCurve.length - 1][0];
    const dx = x - hx, r = Math.hypot(dx, v);
    if (r < 1e-9) { out[0] = x; out[1] = v; return out; }
    const delta = Math.atan2(v, dx) - Math.PI; // Angle above the curve's ray (the -X direction): <= 0 for v >= 0.
    const aScale = Math.max(MIN_ANGLE_SCALE, key.angleScale);
    const ramp = smooth(clamp(-delta / Math.max(1e-6, settings.radiusRampDeg * Math.PI / 180), 0, 1));
    const t2 = Math.PI + delta * aScale, r2 = r * (1 - (1 - key.radiusScale) * ramp);
    out[0] = hx + Math.cos(t2) * r2; out[1] = Math.max(0, Math.sin(t2) * r2);
    return out;
  }
  const scratch = [0, 0];
  // Position of one wing vertex in a key. On or below the cut curve it is returned untouched.
  function keyedPoint(out, o, p, key) {
    const c = curveY(p[0]), v = p[1] - c;
    if (v <= 0 || (key.angleScale === 1 && key.radiusScale === 1)) { out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; return; }
    const w = smooth(clamp(v / Math.max(1e-6, settings.ramp), 0, 1));
    fanXV(scratch, p[0], v, key);
    const nx = scratch[0], ny = curveY(nx) + scratch[1]; // Back onto the curve: the closed wing follows it.
    out[o] = p[0] + (nx - p[0]) * w; out[o + 1] = p[1] + (ny - p[1]) * w; out[o + 2] = p[2];
  }
  function capFor(cap, key, out) { // The cap rides the same map (it is far above the ramp).
    const v = cap.y - curveY(cap.x);
    fanXV(scratch, cap.x, v, key);
    out.x = scratch[0]; out.y = curveY(scratch[0]) + scratch[1]; out.z = cap.z;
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

  const states = new WeakMap(); // visual -> state
  function wingMeshes(visual) {
    const list = [];
    visual?.traverse?.(m => { if (m.isMesh && m.userData?.hobunjiPortraitOccludedWingLayer === true) list.push(m); });
    return list;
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
      parts.push({ position, source: Float32Array.from(position.array), indices: Uint32Array.from(used), keyed: new Map() });
    }
    if (!parts.length) return null;
    const state = { visual, restCap: { x: restCap.x, y: restCap.y, z: restCap.z }, parts, reach: Infinity, revision: 0, a: 0, b: 0, t: 0 };
    // A per-visual cap so the shared frozen landmark is never mutated; read live by copySocketToCapLocal.
    visual.userData.wristLandmark = { x: restCap.x, y: restCap.y, z: restCap.z };
    visual.userData.wristLandmarkRest = state.restCap;
    states.set(visual, state);
    return state;
  }
  function detach(visual) {
    const state = visual && states.get(visual);
    if (!state) return;
    for (const part of state.parts) { part.position.array.set(part.source); part.position.needsUpdate = true; }
    if (visual.userData) visual.userData.wristLandmark = state.restCap;
    states.delete(visual);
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
    part.keyed.set(keyIndex, { data, revision });
    return data;
  }

  const capA = { x: 0, y: 0, z: 0 }, capB = { x: 0, y: 0, z: 0 };
  // Applies a reach to this visual. Returns true when vertices were rewritten.
  function setReach(visual, reach) {
    const state = visual && states.get(visual);
    if (!state) return false;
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
    cap.x = capA.x + (capB.x - capA.x) * t; cap.y = capA.y + (capB.y - capA.y) * t; cap.z = state.restCap.z;
    return true;
  }
  function scaleOf(visual) { // Cap length now / full cap length (1 = full wing).
    const s = visual && states.get(visual), c = s && visual.userData.wristLandmark;
    return s ? Math.hypot(c.x, c.y, c.z) / Math.hypot(s.restCap.x, s.restCap.y, s.restCap.z) : 1;
  }

  global.HobunjiWingShapeKeys = {
    attach, detach, setReach, scaleOf, resolveKeys, keyedPoint, curveY, fanXV, deriveReaches, configure,
    getSettings: () => JSON.parse(JSON.stringify(settings)), DEFAULTS: JSON.parse(JSON.stringify(DEFAULTS)),
    has: visual => states.has(visual),
  };
})(typeof window === 'undefined' ? globalThis : window);
