// Parrot wing "shrinkwrap" to the portrait (window.ParrotWingAttach).
//
// The Kenkari / Rako'an wing hand is one rigid GLB that the hand pipeline poses every frame. This module lets one marked area of
// it (hand-local centre + radius, authored with docs/tools/parrot-wing-shaper) stay glued to a point on the portrait while the
// rest of the wing keeps following the animated hand: each vertex inside the area is moved by weight * (portraitPoint - areaCentre),
// weight = the same quintic falloff the shaper's _ATTACH attribute uses (1 at the centre, 0 at the radius), so the join blends
// smoothly into the free part and keeps tracking as the hand animates.
//
// How: the displacement is written into the mesh's position attribute in mesh.onBeforeRender (before three.js uploads it) and
// undone in mesh.onAfterRender, so it composes with the camera-relative far-wing rewrite (which owns the stored positions) and
// every pass that draws the mesh (colour, outline shell, held replays) sees the same shape. Nothing is stored in the geometry.
//
// install(mesh, side, opts): opts is live (read every draw):
//   config()                 -> { enabled, center:[x,y,z] (mesh-local), r } or null
//   target(side, centreWorld, THREE) -> THREE.Vector3 world point to pin the area centre to, or { point, normal, axis } (world unit vectors of the
//                            portrait cut edge: normal = toward the cut-away arm, axis = along the edge) to also turn the wing onto the edge, or null
//   config() may add frame: { body:[x,y,z], width:[x,y,z] } (mesh-local: direction the wing extends from the area, and its wide axis)
// uninstall(mesh) removes it. applyTo(mesh)/restoreFor(mesh) let a twin mesh that shares the geometry (a highlight) follow along.
(function (global) {
  'use strict';
  const smooth = u => { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * u * (u * (u * 6 - 15) + 10); };
  let THREEref = null;
  const tmp = { c: null, inv: null, R: null, F: null, T: null, p: null };
  function ensure(THREE) { THREEref = THREE; if (!tmp.c) { tmp.c = new THREE.Vector3(); tmp.p = new THREE.Vector3(); tmp.inv = new THREE.Matrix4(); tmp.R = new THREE.Matrix4(); tmp.F = new THREE.Matrix4(); tmp.T = new THREE.Matrix4(); } }

  function buildWeights(st, pos, cfg) {
    const c = cfg.center, r = cfg.r, idx = [], w = [];
    for (let i = 0; i < pos.count; i++) {
      const d = Math.hypot(pos.getX(i) - c[0], pos.getY(i) - c[1], pos.getZ(i) - c[2]);
      if (d >= r) continue;
      idx.push(i); w.push(smooth(1 - d / r));
    }
    st.idx = Uint32Array.from(idx); st.w = Float32Array.from(w); st.saved = new Float32Array(idx.length * 3);
    st.key = `${c.join(',')}|${r}|${pos.count}`;
  }

  function apply(mesh) {
    const st = mesh.userData.__parrotWingAttach; if (!st || st.applied) return;
    const cfg = st.opts.config?.(); if (!cfg || !cfg.enabled || !cfg.center || !(cfg.r > 0)) return;
    const pos = mesh.geometry?.attributes?.position; if (!pos) return;
    const THREE = THREEref; mesh.updateWorldMatrix(true, false);
    const M = mesh.matrixWorld, centreWorld = tmp.c.set(cfg.center[0], cfg.center[1], cfg.center[2]).applyMatrix4(M).clone();
    const res = st.opts.target?.(st.side, centreWorld.clone(), THREE); if (!res) return;
    const point = res.isVector3 ? res : res.point; if (!point) return;
    const key = `${cfg.center.join(',')}|${cfg.r}|${pos.count}`;
    if (key !== st.key) buildWeights(st, pos, cfg);
    // F (mesh-local -> mesh-local) = M^-1 * T(point) * R * T(-centre) * M: the area's rigid move onto the portrait edge. R is identity unless the target
    // supplies an edge frame { normal, axis } (world unit vectors) and cfg.frame { body, width } (mesh-local: the way the wing extends from the area, and its wide axis);
    // then the wing body is turned to run along the edge normal and its width along the edge, choosing the edge direction sign that turns the wing least.
    const R = tmp.R.identity();
    if (res.normal && res.axis && cfg.frame) {
      const v = a => new THREE.Vector3(a[0], a[1], a[2]);
      const body = v(cfg.frame.body).normalize(), width = v(cfg.frame.width).normalize(), thin = new THREE.Vector3().crossVectors(body, width);
      const sb = body.clone().transformDirection(M), sw = width.clone().transformDirection(M), sth = thin.clone().transformDirection(M);
      const handed = sb.dot(new THREE.Vector3().crossVectors(sw, sth)) < 0 ? -1 : 1; // Mirrored hands flip the frame's handedness.
      const Sinv = new THREE.Matrix4().makeBasis(sb, sw, sth).transpose();
      let best = null, bestTrace = -Infinity;
      for (const sign of [1, -1]) {
        const ax = res.axis.clone().multiplyScalar(sign), tt = new THREE.Vector3().crossVectors(res.normal, ax).multiplyScalar(handed);
        const cand = new THREE.Matrix4().makeBasis(res.normal, ax, tt).multiply(Sinv), e = cand.elements, trace = e[0] + e[5] + e[10];
        if (trace > bestTrace) { bestTrace = trace; best = cand; }
      }
      R.copy(best);
    }
    const F = tmp.F.copy(tmp.inv.copy(M).invert()).multiply(tmp.T.makeTranslation(point.x, point.y, point.z)).multiply(R).multiply(tmp.T.makeTranslation(-centreWorld.x, -centreWorld.y, -centreWorld.z)).multiply(M);
    const a = pos.array, { idx, w, saved } = st, p = tmp.p;
    for (let k = 0; k < idx.length; k++) {
      const o = idx[k] * 3, s = k * 3;
      saved[s] = a[o]; saved[s + 1] = a[o + 1]; saved[s + 2] = a[o + 2];
      p.set(a[o], a[o + 1], a[o + 2]).applyMatrix4(F);
      a[o] += w[k] * (p.x - saved[s]); a[o + 1] += w[k] * (p.y - saved[s + 1]); a[o + 2] += w[k] * (p.z - saved[s + 2]);
    }
    pos.needsUpdate = true; st.applied = true;
  }
  function restoreFor(mesh) {
    const st = mesh.userData.__parrotWingAttach; if (!st || !st.applied) return;
    const pos = mesh.geometry.attributes.position, a = pos.array, { idx, saved } = st;
    for (let k = 0; k < idx.length; k++) { const o = idx[k] * 3, s = k * 3; a[o] = saved[s]; a[o + 1] = saved[s + 1]; a[o + 2] = saved[s + 2]; }
    pos.needsUpdate = true; st.applied = false;
  }

  function install(THREE, mesh, side, opts) {
    ensure(THREE);
    const existing = mesh.userData.__parrotWingAttach;
    if (existing) { existing.opts = opts; existing.side = side; return; }
    const st = mesh.userData.__parrotWingAttach = { opts, side, idx: null, w: null, saved: null, key: '', applied: false, prevB: mesh.onBeforeRender, prevA: mesh.onAfterRender };
    mesh.onBeforeRender = function () { st.prevB.apply(this, arguments); apply(this); };
    mesh.onAfterRender = function () { restoreFor(this); st.prevA.apply(this, arguments); };
  }
  function uninstall(mesh) {
    const st = mesh.userData.__parrotWingAttach; if (!st) return;
    restoreFor(mesh); mesh.onBeforeRender = st.prevB; mesh.onAfterRender = st.prevA; delete mesh.userData.__parrotWingAttach;
  }
  global.ParrotWingAttach = { install, uninstall, applyTo: apply, restoreFor, smooth };
})(typeof window !== 'undefined' ? window : globalThis);
