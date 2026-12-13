// Floating Health-change numbers driven by ResourceSystem's
// 'hobunji-resource-change' event, extracted from game.js (which calls
// init(deps) once, where the player mesh exists).
//
// Immediate changes (hits, potions) show at once. Gradual ones (passive regen,
// damage over time) arrive on every frame Health moves, so they are summed per
// character and shown 240 ms after the last change. One timer per character
// re-checks the last change time when it fires, instead of clearing and
// re-arming a timer on every frame of regeneration.
(() => {
  'use strict';
  if (window.HealthChangePopups) return;

  const QUIET_MS = 240;
  const accumulators = new Map(); // root -> { delta, lastAt, timer }
  let deps = null; // { getPlayer, getPlayerMesh }
  const now = () => performance.now();

  function show(kind, delta, root) {
    window.WorldPopupText?.showChange(kind, delta, { root });
  }

  function flush(root) {
    const current = accumulators.get(root);
    if (!current) return;
    const quietFor = now() - current.lastAt;
    if (quietFor < QUIET_MS) {
      current.timer = setTimeout(() => flush(root), QUIET_MS - quietFor);
      return;
    }
    accumulators.delete(root);
    if (Math.abs(current.delta) >= 0.5) show(current.delta < 0 ? 'damage' : 'healing', current.delta, root);
  }

  function onResourceChange(event) {
    if (!deps) return;
    const detail = event.detail || {};
    const player = deps.getPlayer();
    const root = detail.entity === player ? deps.getPlayerMesh() : detail.entity?.avatarRef?.group || detail.entity?.root;
    if (!root || !detail.delta) return;
    // Outgoing Health numbers belong to the attributed hit/impact owners, not general vitals events.
    if (detail.delta < 0 && detail.entity !== player) return;
    if (detail.immediate) {
      show(detail.delta < 0 ? 'damage' : 'healing', detail.delta, root);
      return;
    }
    let current = accumulators.get(root);
    if (!current) accumulators.set(root, current = { delta: 0, lastAt: 0, timer: null });
    current.delta += detail.delta;
    current.lastAt = now();
    if (current.timer == null) current.timer = setTimeout(() => flush(root), QUIET_MS);
  }

  function init(injected) {
    const first = !deps;
    deps = injected;
    if (first) window.addEventListener('hobunji-resource-change', onResourceChange);
  }

  window.HealthChangePopups = Object.freeze({
    init,
    snapshot: () => ({ pending: accumulators.size }),
  });
})();
