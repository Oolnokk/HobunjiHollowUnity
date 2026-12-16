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
//   target(side, centreWorld, THREE) -> THREE.Vector3 world point to pin the area centre to, or null (no attach for this hand)
// uninstall(mesh) removes it. applyTo(mesh)/restoreFor(mesh) let a twin mesh that shares the geometry (a highlight) follow along.
(function (global) {
  'use strict';
  const smooth = u => { u = u < 0 ? 0 : u > 1 ? 1 : u; return u * u * u * (u * (u * 6 - 15) + 10); };
  let THREEref = null;
  const tmp = { c: null, t: null, inv: null };
  function ensure(THREE) { THREEref = THREE; if (!tmp.c) { tmp.c = new THREE.Vector3(); tmp.t = new THREE.Vector3(); tmp.inv = new THREE.Matrix4(); } }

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
    const centreWorld = tmp.c.set(cfg.center[0], cfg.center[1], cfg.center[2]).applyMatrix4(mesh.matrixWorld);
    const target = st.opts.target?.(st.side, centreWorld.clone(), THREE); if (!target) return;
    const key = `${cfg.center.join(',')}|${cfg.r}|${pos.count}`;
    if (key !== st.key) buildWeights(st, pos, cfg);
    tmp.inv.copy(mesh.matrixWorld).invert();
    const dl = tmp.t.copy(target).applyMatrix4(tmp.inv).sub(tmp.c.set(cfg.center[0], cfg.center[1], cfg.center[2]));
    const a = pos.array, { idx, w, saved } = st;
    for (let k = 0; k < idx.length; k++) {
      const o = idx[k] * 3, s = k * 3;
      saved[s] = a[o]; saved[s + 1] = a[o + 1]; saved[s + 2] = a[o + 2];
      a[o] += w[k] * dl.x; a[o + 1] += w[k] * dl.y; a[o + 2] += w[k] * dl.z;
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
