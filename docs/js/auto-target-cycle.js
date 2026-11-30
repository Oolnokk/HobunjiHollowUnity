// Lock-on / auto-target cycling order (window.AutoTargetCycle), extracted from game.js's cycleAutoTarget.
//
// Pure: given the live hostile collection (a Set in game.js, any iterable works), the currently selected target, a
// candidate predicate and the camera's screen-right axis, returns the next target to the left or right on screen, or null
// when there is nothing to cycle to. game.js keeps every side effect (manualAutoTarget, cache invalidation).
//
// The previous inline version called hostileObjects.filter/indexOf on a Set, which throws ("hostileObjects.filter is not a
// function") inside gameLoop on every cycle attempt, aborting the rest of that frame (Pixel Probe, 30 Nov 2026).
(function (root) {
  'use strict';
  if (!root || root.AutoTargetCycle) return;

  // hostiles: iterable of { x, y }. isCandidate(c) decides membership (the caller keeps a valid retained lock in it).
  // origin: { x, y } (the player). right: { x, y } screen-right axis on the ground plane. direction: > 0 right, < 0 left.
  function next(hostiles, selected, isCandidate, origin, right, direction) {
    if (!selected || !Number.isFinite(direction) || !direction || !hostiles) return null;
    const candidates = [];
    const order = new Map(); // Stable tie-break by collection order, without an O(n) indexOf per comparison.
    let index = 0;
    for (const c of hostiles) {
      order.set(c, index++);
      if (isCandidate(c)) candidates.push(c);
    }
    if (candidates.length < 2) return null;
    const screenX = c => (c.x - origin.x) * right.x + (c.y - origin.y) * right.y;
    const distance = c => Math.hypot(c.x - origin.x, c.y - origin.y);
    candidates.sort((a, b) => screenX(a) - screenX(b) || distance(a) - distance(b) || order.get(a) - order.get(b));
    const at = candidates.indexOf(selected);
    const target = at < 0 ? candidates[direction > 0 ? 0 : candidates.length - 1]
      : candidates[(at + (direction > 0 ? 1 : -1) + candidates.length) % candidates.length]; // Wrap in either direction.
    return target === selected ? null : target;
  }

  root.AutoTargetCycle = { next };
})(typeof window !== 'undefined' ? window : globalThis);
