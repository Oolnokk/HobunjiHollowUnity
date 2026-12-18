// Kenkari / Rakako'an wing shape keys (window.HobunjiWingShapeKeys).
//
// The parrot hand's body-coloured wing is a continuation from the grip origin (0,0,0) out to the
// proximal cap. Only the part ABOVE the authored cut line (pivotY, hand-local source units) shortens;
// everything at or below it, including the digits, stays exactly as modelled. When the hand rises toward its shoulder the wing used to stay full length and was
// then hidden, flattened or cut. Instead the wing now swaps between authored KEYS of the same wing.
// Each key is mostly a scale of the wing's height above the cut line, plus a
// small gathered-wing touch (fuller across, tip folded back) so a short wing reads as a tucked
// wing, not a squashed one. Digits (keratin) are never touched.
//
// Blend input is `reach`: hand-to-shoulder distance / the full wing's bone length. Reach >= 1 is
// the full wing; below it the wing shortens so its cap lands on the shoulder and the generated
// bicep stays zero. Reach below the last key hands the remainder back to the bicep, as before.
// Keys work on any vertex buffer (original and optimized60 GLBs) because they are computed from
// the wing mesh's own vertices. Presentation only: gameplay never reads these positions.
(function (global) {
  'use strict';
  if (global.HobunjiWingShapeKeys) return;

  // reach is derived from each key's cap length (see deriveReaches), not authored.
  // scale = wing height above the cut line. gather = extra fullness across the wing.
  // fold = how far the distal end tucks toward the body (fraction of full wing length).
  const DEFAULTS = {
    enabled: true,
    pivotY: 1, // Cut line: wing vertices above this height compress toward it.
    startReach: 1, // Wing begins to shorten once the shoulder is closer than this many full wings.
    keys: [
      { name: 'full', reach: 1, scale: 1, gather: 0, fold: 0 },
      { name: 'three-quarter', reach: 1, scale: 0.75, gather: 0.08, fold: 0.04 },
      { name: 'half', reach: 1, scale: 0.5, gather: 0.16, fold: 0.08 },
      { name: 'tucked', reach: 1, scale: 0.2, gather: 0.22, fold: 0.1 },
    ],
  };
  const settings = JSON.parse(JSON.stringify(DEFAULTS));
  const EPSILON = 0.004; // Reach change below this never rewrites vertices (idle breathing).
  const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
  const smooth = t => t * t * (3 - 2 * t);

  function configure(patch) {
    if (patch && typeof patch === 'object') {
      if (typeof patch.enabled === 'boolean') settings.enabled = patch.enabled;
      if (Number.isFinite(Number(patch.pivotY))) settings.pivotY = Number(patch.pivotY);
      if (Number.isFinite(Number(patch.startReach)) && Number(patch.startReach) > 0) settings.startReach = Number(patch.startReach);
      if (Array.isArray(patch.keys) && patch.keys.length >= 1) {
        settings.keys = patch.keys.map(k => ({ name: String(k.name || ''), reach: Number(k.reach), scale: Number(k.scale), gather: Number(k.gather) || 0, fold: Number(k.fold) || 0 }))
          .filter(k => Number.isFinite(k.reach) && Number.isFinite(k.scale)).sort((a, b) => b.scale - a.scale);
      }
      revision++;
    }
    return JSON.parse(JSON.stringify(settings));
  }
  let revision = 1;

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

  // Position of one wing vertex in a key. p = source vertex; top = the cap's height. Heights at or
  // below the cut line are returned untouched.
  function keyedPoint(out, o, p, pivotY, top, key) {
    const h = p[1] - pivotY;
    if (h <= 0 || (key.scale === 1 && !key.gather && !key.fold)) { out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; return; }
    const span = Math.max(1e-6, top - pivotY), t = clamp(h / span, 0, 1.2);
    const mid = Math.sin(Math.min(1, t) * Math.PI); // Fullness is nil at the cut and at the tip.
    const fullness = 1 + key.gather * mid;
    const tuck = key.fold * span * smooth(clamp((t - 0.45) / 0.55, 0, 1)); // Distal end folds back (-Z of the hand source).
    out[o] = p[0] * fullness;
    out[o + 1] = pivotY + h * key.scale;
    out[o + 2] = p[2] * fullness - tuck;
  }
  // Cap length of each key relative to the full wing: the reach at which the key is shown.
  function deriveReaches(cap, keys = settings.keys) {
    const full = Math.hypot(cap.x, cap.y, cap.z);
    for (const k of keys) k.reach = Math.hypot(cap.x, settings.pivotY + (cap.y - settings.pivotY) * k.scale, cap.z) / full;
    keys.sort((a, b) => b.reach - a.reach);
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
    if (!meshes.length) return null;
    if (!(restCap.y > settings.pivotY)) return null;
    deriveReaches(restCap);
    const parts = [];
    for (const mesh of meshes) {
      const position = mesh.geometry?.getAttribute?.('position'), index = mesh.geometry?.getIndex?.();
      if (!position?.array) continue;
      const used = new Set();
      const count = index ? index.count : position.count;
      for (let i = 0; i < count; i++) used.add(index ? index.getX(i) : i);
      const indices = Uint32Array.from(used);
      parts.push({ position, source: Float32Array.from(position.array), indices, keyed: new Map() });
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

  function keyedArray(state, part, keyIndex) {
    let arr = part.keyed.get(keyIndex);
    if (arr && arr.revision === revision) return arr.data;
    const key = settings.keys[keyIndex], data = new Float32Array(part.source.length);
    data.set(part.source);
    const p = [0, 0, 0];
    for (const i of part.indices) {
      const o = i * 3;
      p[0] = part.source[o]; p[1] = part.source[o + 1]; p[2] = part.source[o + 2];
      keyedPoint(data, o, p, settings.pivotY, state.restCap.y, key);
    }
    part.keyed.set(keyIndex, { data, revision });
    return data;
  }

  // Applies a reach to this visual. Returns true when vertices were rewritten.
  function setReach(visual, reach) {
    const state = visual && states.get(visual);
    if (!state) return false;
    const { a, b, t } = settings.enabled ? resolveKeys(reach) : { a: 0, b: 0, t: 0 };
    if (state.revision === revision && a === state.a && b === state.b && Math.abs(t - state.t) < EPSILON) return false;
    state.reach = reach; state.revision = revision; state.a = a; state.b = b; state.t = t;
    for (const part of state.parts) {
      const ka = keyedArray(state, part, a), kb = keyedArray(state, part, b), out = part.position.array;
      for (const i of part.indices) {
        const o = i * 3;
        out[o] = ka[o] + (kb[o] - ka[o]) * t; out[o + 1] = ka[o + 1] + (kb[o + 1] - ka[o + 1]) * t; out[o + 2] = ka[o + 2] + (kb[o + 2] - ka[o + 2]) * t;
      }
      part.position.needsUpdate = true;
    }
    // The cap follows the wing.
    const sa = settings.keys[a].scale, sb = settings.keys[b].scale, s = sa + (sb - sa) * t, cap = visual.userData.wristLandmark;
    cap.x = state.restCap.x; cap.z = state.restCap.z; cap.y = settings.pivotY + (state.restCap.y - settings.pivotY) * s; // Cap slides down the wing with it.
    return true;
  }
  function scaleOf(visual) { const s = visual && states.get(visual); return s ? (settings.keys[s.a].scale * (1 - s.t) + settings.keys[s.b].scale * s.t) : 1; }

  global.HobunjiWingShapeKeys = {
    attach, detach, setReach, scaleOf, resolveKeys, keyedPoint, deriveReaches, configure,
    getSettings: () => JSON.parse(JSON.stringify(settings)), DEFAULTS: JSON.parse(JSON.stringify(DEFAULTS)),
    has: visual => states.has(visual),
  };
})(typeof window === 'undefined' ? globalThis : window);
