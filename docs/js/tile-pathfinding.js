(() => {
  'use strict';

  // Generic tile-grid A* pathfinder — no game.js dependencies at all.
  // Callers supply their own isWalkable(col,row) predicate (which knows
  // about tile solidity/worldObjects/building footprints/interior colliders
  // for whatever area it's checking); this module only knows grid-search
  // mechanics, never game-specific collision rules. That's what lets one
  // utility serve every mobile entity in the game (village NPCs, wildlife/
  // bandits/companions, farm livestock) even though each has a different
  // definition of "blocked" (e.g. wildlife treats water/cliffs as a speed
  // penalty, not a hard block, while village NPCs treat them as impassable).
  //
  // Diagonal moves are disallowed when they'd cut through a blocked
  // orthogonal corner (both adjacent orthogonal tiles blocked), so a
  // returned path never visually clips through a wall corner.

  function stringKey(c, r) { return c + ',' + r; }

  // Small binary min-heap keyed by priority (f-score) — plain array-based
  // open sets go quadratic on anything but tiny searches, and this runs
  // per-creature whenever something is stuck, not just once at load.
  class MinHeap {
    constructor() { this.items = []; }
    get size() { return this.items.length; }
    push(item, priority) {
      const entry = { item, priority }; // Move the hole, not pairs of entries, at each heap level.
      let i = this.items.length;
      this.items.push(entry);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (this.items[parent].priority <= priority) break;
        this.items[i] = this.items[parent];
        i = parent;
      }
      this.items[i] = entry;
    }
    pop() {
      const top = this.items[0];
      const last = this.items.pop();
      if (this.items.length) {
        let i = 0;
        for (;;) {
          const l = i * 2 + 1, r = i * 2 + 2;
          let child = -1; // Match the original comparison order, including equal and non-finite priorities.
          if (l < this.items.length && this.items[l].priority < last.priority) child = l;
          if (r < this.items.length && this.items[r].priority < (child < 0 ? last.priority : this.items[child].priority)) child = r;
          if (child < 0) break;
          this.items[i] = this.items[child];
          i = child;
        }
        this.items[i] = last;
      }
      return top?.item;
    }
  }

  const CARDINAL_DIRS = [
    { dc: 1, dr: 0, cost: 1 }, { dc: -1, dr: 0, cost: 1 },
    { dc: 0, dr: 1, cost: 1 }, { dc: 0, dr: -1, cost: 1 },
  ];
  const DIAGONAL_DIRS = [
    { dc: 1, dr: 1, cost: Math.SQRT2 }, { dc: 1, dr: -1, cost: Math.SQRT2 },
    { dc: -1, dr: 1, cost: Math.SQRT2 }, { dc: -1, dr: -1, cost: Math.SQRT2 },
  ];
  const ALL_DIRS = CARDINAL_DIRS.concat(DIAGONAL_DIRS);

  function _reconstructPath(cameFrom, startKey, endKey, stride, minCol, minRow) {
    const path = [];
    let k = endKey;
    while (k !== startKey) {
      if (stride) path.push({ col: minCol + Math.floor(k / stride), row: minRow + (k % stride) });
      else {
        const separator = k.indexOf(',');
        path.push({ col: Number(k.slice(0, separator)), row: Number(k.slice(separator + 1)) });
      }
      k = cameFrom.get(k);
    }
    return path.reverse(); // push + one reverse instead of unshift per waypoint.
  }

  // Returns an array of {col,row} waypoints from (startCol,startRow) to
  // (targetCol,targetRow), EXCLUDING the start tile and INCLUDING the
  // target tile — [] if already at the target, or null if no path was
  // found (target itself unwalkable, truly unreachable, or the search
  // budget ran out first).
  //
  // opts:
  //   allowDiagonal (default true)
  //   maxNodes (default 4000) — search budget; bounds worst-case cost for
  //     an unreachable/far target instead of scanning the whole map.
  //   canStep(fromCol,fromRow,toCol,toRow) — optional edge-specific terrain constraint.
  //   cacheWalkability — reuse tile checks within this search when the
  //     caller's collision predicate is stable for its duration.
  //   bounds ({minCol,maxCol,minRow,maxRow}, optional) — restricts the
  //     search to a sub-rectangle (e.g. a padded box around start/target)
  //     so a bounded local detour search can't wander off across the
  //     whole map hunting for a way around.
  function findPath(startCol, startRow, targetCol, targetRow, isWalkable, opts = {}) {
    const allowDiagonal = opts.allowDiagonal !== false;
    const maxNodes = opts.maxNodes || 4000;
    const bounds = opts.bounds || null;
    const canStep = typeof opts.canStep === 'function' ? opts.canStep : null; // Optional slope/edge rule for generated-layout navigation.
    const dirs = allowDiagonal ? ALL_DIRS : CARDINAL_DIRS;
    const inBounds = (c, r) => !bounds || (c >= bounds.minCol && c <= bounds.maxCol && r >= bounds.minRow && r <= bounds.maxRow);

    if (startCol === targetCol && startRow === targetRow) return [];
    if (!isWalkable(targetCol, targetRow)) return null;

    // Each expanded node can extend the reachable box by at most one tile
    // per axis. Pack that local box, not absolute coordinates: the ordinary
    // budget produces small numeric keys even for far-from-origin maps.
    // Very large or unbounded searches retain the exact legacy string keys.
    const radius = Math.ceil(maxNodes);
    const minCol = startCol - radius, minRow = startRow - radius;
    const maxCol = startCol + radius, maxRow = startRow + radius;
    const side = 2 * radius + 1;
    const stride = radius > 0 && Number.isSafeInteger(side * side) &&
      Number.isSafeInteger(minCol) && Number.isSafeInteger(minRow) &&
      Number.isSafeInteger(maxCol) && Number.isSafeInteger(maxRow) &&
      Number.isSafeInteger(targetCol) && Number.isSafeInteger(targetRow) &&
      targetCol >= minCol && targetCol <= maxCol && targetRow >= minRow && targetRow <= maxRow ? side : 0;
    const keyFor = stride ? (c, r) => (c - minCol) * stride + (r - minRow) : stringKey;
    const startKey = keyFor(startCol, startRow);
    const targetKey = keyFor(targetCol, targetRow);
    const walkability = opts.cacheWalkability ? new Map([[targetKey, true]]) : null; // Scoped to one actor's synchronous search.
    function walkable(c, r, key) {
      if (!walkability) return isWalkable(c, r);
      const cached = walkability.get(key); // Both open and blocked tiles are revisited from several directions.
      if (cached !== undefined) return cached;
      const allowed = !!isWalkable(c, r); // Normalizes the predicate's existing truthy/falsy contract.
      walkability.set(key, allowed);
      return allowed;
    }
    const gScore = new Map([[startKey, 0]]);
    const cameFrom = new Map();
    const closed = new Set();
    const open = new MinHeap();
    const heuristic = (c, r) => Math.hypot(targetCol - c, targetRow - r);
    open.push({ c: startCol, r: startRow, key: startKey }, heuristic(startCol, startRow));

    let expanded = 0;
    while (open.size && expanded < maxNodes) {
      const cur = open.pop();
      if (closed.has(cur.key)) continue;
      closed.add(cur.key);
      expanded++;
      if (cur.key === targetKey) return _reconstructPath(cameFrom, startKey, targetKey, stride, minCol, minRow);

      for (const d of dirs) {
        const nc = cur.c + d.dc, nr = cur.r + d.dr;
        if (!inBounds(nc, nr)) continue;
        const nk = keyFor(nc, nr);
        if (closed.has(nk)) continue;
        if (!walkable(nc, nr, nk) || (canStep && !canStep(cur.c, cur.r, nc, nr))) continue;
        // Prevent cutting a diagonal through a blocked orthogonal corner.
        if (d.dc !== 0 && d.dr !== 0) {
          if (!walkable(nc, cur.r, walkability && keyFor(nc, cur.r)) ||
              !walkable(cur.c, nr, walkability && keyFor(cur.c, nr))) continue;
          if (canStep && (!canStep(cur.c,cur.r,nc,cur.r)||!canStep(cur.c,cur.r,cur.c,nr)||!canStep(nc,cur.r,nc,nr)||!canStep(cur.c,nr,nc,nr))) continue; // Diagonal transitions require legal edges as well as legal tiles.
        }
        const tentativeG = (gScore.get(cur.key) ?? Infinity) + d.cost;
        if (tentativeG < (gScore.get(nk) ?? Infinity)) {
          gScore.set(nk, tentativeG);
          cameFrom.set(nk, cur.key);
          open.push({ c: nc, r: nr, key: nk }, tentativeG + heuristic(nc, nr));
        }
      }
    }
    return null; // unreachable within budget
  }

  // Convenience for callers that want to cap the search to a local box
  // around start/target instead of the whole map — padding is in tiles.
  function boxAround(startCol, startRow, targetCol, targetRow, padding) {
    return {
      minCol: Math.min(startCol, targetCol) - padding, maxCol: Math.max(startCol, targetCol) + padding,
      minRow: Math.min(startRow, targetRow) - padding, maxRow: Math.max(startRow, targetRow) + padding,
    };
  }

  // Shared with the footprint-aware NPC A* so both planners use the same efficient priority queue.
  window.TilePathfinding = { findPath, boxAround, MinHeap };
})();
