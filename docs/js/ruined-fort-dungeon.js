// How bandits find their way around a fort interior: partition walls leave only
// doorways between rooms, so a straight walk is replaced by the next corner of a
// tile route. Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const BODY = 0.3; // Half width, in tiles, that a straight walk must keep clear of walls.

  function makeGrid(cols, rows, floor, blocked) {
    const open = new Uint8Array(cols * rows);
    for (const [c, r] of floor) open[r * cols + c] = 1;
    for (const [c, r] of blocked) open[r * cols + c] = 0;
    return { cols, rows, open };
  }

  const isOpen = (g, c, r) => c >= 0 && r >= 0 && c < g.cols && r < g.rows && !!g.open[r * g.cols + c];

  // Positions are in tiles.
  function clearLine(g, x0, z0, x1, z1) {
    const steps = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 0.2);
    for (let i = 1; i <= steps; i++) {
      const x = x0 + (x1 - x0) * i / steps, z = z0 + (z1 - z0) * i / steps;
      for (const dx of [-BODY, BODY]) for (const dz of [-BODY, BODY]) if (!isOpen(g, Math.floor(x + dx), Math.floor(z + dz))) return false;
    }
    return true;
  }

  // Tiles from the start (exclusive) to the goal, or null when no route exists.
  function path(g, from, to) {
    const start = Math.floor(from.z) * g.cols + Math.floor(from.x), goal = Math.floor(to.z) * g.cols + Math.floor(to.x);
    if (!isOpen(g, Math.floor(to.x), Math.floor(to.z))) return null;
    const came = new Int32Array(g.cols * g.rows).fill(-1), queue = [start];
    came[start] = start;
    for (let head = 0; head < queue.length && came[goal] < 0; head++) {
      const at = queue[head], c = at % g.cols, r = Math.floor(at / g.cols);
      for (const [nc, nr] of [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]]) {
        const n = nr * g.cols + nc;
        if (isOpen(g, nc, nr) && came[n] < 0) { came[n] = at; queue.push(n); }
      }
    }
    if (came[goal] < 0) return null;
    const tiles = [];
    for (let at = goal; at !== start; at = came[at]) tiles.unshift({ c: at % g.cols, r: Math.floor(at / g.cols) });
    return tiles;
  }

  // null: walk straight. Otherwise the next point to walk to, and the tiles on the way to it.
  function waypoint(g, from, to) {
    if (clearLine(g, from.x, from.z, to.x, to.z)) return null;
    const tiles = path(g, from, to);
    if (!tiles?.length) return null;
    let i = 0;
    while (i + 1 < tiles.length && clearLine(g, from.x, from.z, tiles[i + 1].c + 0.5, tiles[i + 1].r + 0.5)) i++;
    return { x: tiles[i].c + 0.5, z: tiles[i].r + 0.5, tiles: tiles.slice(0, i + 1) };
  }

  root.RuinedFortDungeon = { makeGrid, clearLine, path, waypoint };
})(typeof window !== 'undefined' ? window : globalThis);
