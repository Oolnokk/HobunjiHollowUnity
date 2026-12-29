#!/usr/bin/env node
'use strict';
// Executes the shared grid A* (docs/js/tile-pathfinding.js) against an
// independent Dijkstra oracle, including negative tile coordinates, bounds,
// cardinal-only searches and the walkability cache.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/tile-pathfinding.js'), 'utf8'), { window, Math, Map, Set });
const { findPath, boxAround } = window.TilePathfinding;

// Exact priority order, including equal priorities and diagnostic callers
// passing a non-finite number. The original heap compared left then right.
const {MinHeap}=window.TilePathfinding;
class ReferenceHeap {
  constructor(){this.items=[];}
  push(item,priority){this.items.push({item,priority});let i=this.items.length-1;while(i>0){const p=(i-1)>>1;if(this.items[p].priority<=this.items[i].priority)break;[this.items[p],this.items[i]]=[this.items[i],this.items[p]];i=p;}}
  pop(){const top=this.items[0],last=this.items.pop();if(this.items.length){this.items[0]=last;let i=0;for(;;){const l=i*2+1,r=l+1;let smallest=i;if(l<this.items.length&&this.items[l].priority<this.items[smallest].priority)smallest=l;if(r<this.items.length&&this.items[r].priority<this.items[smallest].priority)smallest=r;if(smallest===i)break;[this.items[smallest],this.items[i]]=[this.items[i],this.items[smallest]];i=smallest;}}return top?.item;}
}
for(const values of [[1,2,2,1,3,0,1],[NaN,5,-Infinity,Infinity,2,NaN,1],[0,0,0,0,0]]){
  const current=new MinHeap(),reference=new ReferenceHeap();
  values.forEach((priority,i)=>{current.push(i,priority);reference.push(i,priority);});
  while(current.size) assert.equal(current.pop(),reference.pop(),'heap comparison preserves exact original ordering');
}

function oracleCost(sc, sr, tc, tr, walkable, diagonal, bounds) {
  const inBounds = (c, r) => !bounds || (c >= bounds.minCol && c <= bounds.maxCol && r >= bounds.minRow && r <= bounds.maxRow);
  const dirs = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1]];
  if (diagonal) for (const dc of [1, -1]) for (const dr of [1, -1]) dirs.push([dc, dr, Math.SQRT2]);
  const dist = new Map([[`${sc},${sr}`, 0]]);
  const open = [[0, sc, sr]];
  while (open.length) {
    open.sort((a, b) => a[0] - b[0]);
    const [g, c, r] = open.shift();
    if (g > dist.get(`${c},${r}`)) continue;
    if (c === tc && r === tr) return g;
    for (const [dc, dr, cost] of dirs) {
      const nc = c + dc, nr = r + dr;
      if (!inBounds(nc, nr) || !walkable(nc, nr)) continue;
      if (dc && dr && (!walkable(nc, r) || !walkable(c, nr))) continue;
      const k = `${nc},${nr}`;
      if (g + cost < (dist.get(k) ?? Infinity)) { dist.set(k, g + cost); open.push([g + cost, nc, nr]); }
    }
  }
  return null;
}

let seed = 7;
const rnd = () => ((seed = seed * 16807 % 2147483647) / 2147483647);
let reached = 0;
for (let t = 0; t < 400; t++) {
  const blocked = new Set();
  for (let i = 0; i < 120; i++) blocked.add(`${Math.floor(rnd() * 30) - 15},${Math.floor(rnd() * 30) - 15}`);
  const walkable = (c, r) => c >= -16 && c <= 16 && r >= -16 && r <= 16 && !blocked.has(`${c},${r}`);
  const sc = Math.floor(rnd() * 30) - 15, sr = Math.floor(rnd() * 30) - 15;
  const tc = Math.floor(rnd() * 30) - 15, tr = Math.floor(rnd() * 30) - 15;
  if (!walkable(sc, sr)) continue;
  const diagonal = t % 2 === 0;
  const bounds = t % 3 === 0 ? boxAround(sc, sr, tc, tr, 4) : null;
  const route = findPath(sc, sr, tc, tr, walkable, { allowDiagonal: diagonal, bounds, cacheWalkability: t % 4 === 0, maxNodes: 3000 });
  const expected = oracleCost(sc, sr, tc, tr, walkable, diagonal, bounds);
  if (expected === null) { assert.equal(route, null, 'unreachable targets return null'); continue; }
  assert.ok(Array.isArray(route), 'reachable targets return a route');
  if (sc === tc && sr === tr) { assert.equal(route.length, 0); continue; }
  reached++;
  let c = sc, r = sr, cost = 0;
  for (const step of route) {
    assert.ok(Number.isInteger(step.col) && Number.isInteger(step.row), 'waypoints are integer tiles, also for negative coordinates');
    const dc = step.col - c, dr = step.row - r;
    assert.ok(Math.abs(dc) <= 1 && Math.abs(dr) <= 1 && (dc || dr), 'waypoints are adjacent');
    assert.ok(walkable(step.col, step.row), 'waypoints are walkable');
    cost += dc && dr ? Math.SQRT2 : 1;
    c = step.col; r = step.row;
  }
  assert.ok(c === tc && r === tr, 'the route ends on the target, excluding the start');
  assert.ok(Math.abs(cost - expected) < 1e-9, `A* route is optimal (${cost} vs ${expected})`);
}
// Cross the old absolute 16-bit boundary, and exercise the exact fallback
// independently with an unbounded (but tiny, explicitly bounded) search.
for (const base of [-32769, 32767, 1000000000]) {
  for (const maxNodes of [12, Infinity]) {
    const bounds = { minCol: base, maxCol: base, minRow: base, maxRow: base + 3 };
    const route = findPath(base, base, base, base + 3, () => true, { bounds, maxNodes, cacheWalkability: true });
    assert.deepEqual(Array.from(route, p => [p.col, p.row]), [[base, base+1], [base, base+2], [base, base+3]]);
  }
}
assert.ok(reached > 100, 'fixture exercises many reachable routes');
console.log(`tile pathfinding matches the Dijkstra oracle on ${reached} routes`);
