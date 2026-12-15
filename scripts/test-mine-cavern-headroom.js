#!/usr/bin/env node
'use strict';

// Mine cavern headroom by depth: the ceiling curve rises gently with every
// floor (1.00x on floor 1, 2.40x on floor 61), deeper bands add local vaults,
// and keystone floors raise a vault over the chamber so the Great Door fits.
// Executes the production sculptor/generator through TownMine and measures
// the carved roof with vertical raycasts against the real shell mesh.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = p => fs.readFileSync(p, 'utf8');

const config = JSON.parse(read('docs/config/town-mine.json'));
const ctx = { console, Date, Math, setTimeout, performance, fetch: async () => ({ ok: true, json: async () => config }) };
ctx.window = ctx;
vm.createContext(ctx);
for (const file of ['metal-reinforcement', 'cavern-sculptor', 'cavern-generator', 'mine-keystone-chamber', 'town-mine']) vm.runInContext(read(`docs/js/${file}.js`), ctx);
const mine = ctx.TownMine, gen = ctx.CavernGenerator, K = ctx.MineKeystoneChamber;
const plain = v => JSON.parse(JSON.stringify(v));

// ── Curve ────────────────────────────────────────────────────────────────
assert.equal(mine.ceilingHeightForFloor(1), 1);
assert(Math.abs(mine.ceilingHeightForFloor(61) - 2.4) < 1e-9, 'floor 61 baseline is 2.40x');
for (let f = 2; f <= 99; f++) {
  const step = mine.ceilingHeightForFloor(f) - mine.ceilingHeightForFloor(f - 1);
  assert(step > 0 && step < 0.03, `floor ${f}: ceiling rises gently (step ${step})`); // No jump at band edges.
}
assert.deepEqual(plain(mine.caveHeightOptionsForFloor(1)), { heightScale: 1, vaultCount: 0 }, 'floor 1 keeps the original cave');
assert.deepEqual([1, 15, 25, 35, 55, 65, 85].map(f => mine.caveHeightOptionsForFloor(f).vaultCount), [0, 1, 1, 2, 2, 3, 3], 'vaults by band');
for (const f of [10, 20, 50, 90]) {
  const o = mine.caveHeightOptionsForFloor(f);
  assert(Array.isArray(o.chamberVaultSlot), `floor ${f} vaults its keystone chamber`);
  assert(o.heightScale * o.vaultBoost >= 2.3 - 1e-9, `floor ${f}: chamber vault peak is tall enough for the door`);
  assert(K.footprint().some(t => t[0] === o.chamberVaultSlot[0] && t[1] === o.chamberVaultSlot[1]), 'vault slot is a chamber tile');
}
assert(!('chamberVaultSlot' in mine.caveHeightOptionsForFloor(11)), 'ordinary floors have no chamber vault');

// Scale 1 is a no-op: same cache identity as before stage 4.
const key = gen.__test.cavernFloorCacheKey;
assert.equal(key('s', { fast: true }), key('s', { fast: true, heightScale: 1, vaultCount: 0 }));
assert(!/:x/.test(key('s', { fast: true })), 'baseline caves keep their old cache key');
assert.notEqual(key('s', { fast: true }), key('s', { fast: true, exteriorMouth: false }), 'closed arrivals cannot reuse exterior cave meshes');
assert.equal(key('s', {}), key('s', { exteriorMouth: true }), 'explicit exterior mode preserves default cache identity');
assert.notEqual(key('s', { heightScale: 2 }), key('s', { heightScale: 2.1 }), 'height changes the carve identity');
assert.notEqual(key('s', { chamberFootprint: K.footprint(), heightScale: 1.2, vaultBoost: 1.8, chamberVaultSlot: [12, 0] }),
  key('s', { chamberFootprint: K.footprint(), heightScale: 1.2 }), 'chamber vault changes the carve identity');
assert.equal(gen.__test.mazeHeightOptions({ chamberVaultSlot: [12, 0] }).chamberVault, false, 'chamber vault needs a reserved chamber');

// ── Real carves ──────────────────────────────────────────────────────────
function roofAt(mesh, x, z) { // Lowest shell surface above floor-noise height on a vertical ray.
  const p = mesh.positions, ix = mesh.indices;
  let best = Infinity;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const x1 = p[a], z1 = p[a + 2], x2 = p[b], z2 = p[b + 2], x3 = p[c], z3 = p[c + 2];
    if (Math.max(x1, x2, x3) < x || Math.min(x1, x2, x3) > x || Math.max(z1, z2, z3) < z || Math.min(z1, z2, z3) > z) continue;
    const d = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
    if (Math.abs(d) < 1e-12) continue;
    const l1 = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / d, l2 = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / d, l3 = 1 - l1 - l2;
    if (l1 < 0 || l2 < 0 || l3 < 0) continue;
    const y = l1 * p[a + 1] + l2 * p[b + 1] + l3 * p[c + 1];
    if (y > 1 && y < best) best = y;
  }
  return best;
}
const median = values => { const s = values.filter(Number.isFinite).sort((a, b) => a - b); return s[s.length >> 1]; };
function carve(floor, seed) {
  const fp = mine.isBoundaryFloor(floor) ? K.footprint() : null;
  const started = performance.now();
  const g = gen.generateCavernFloor(`headroom-${seed}-${floor}`, { fast: true, cache: false, exteriorMouth: false, ...mine.caveHeightOptionsForFloor(floor), ...(fp ? { chamberFootprint: fp } : {}) });
  return { g, ms: performance.now() - started, roof: median(g.floor.filter((_, i) => i % 5 === 0).map(([c, r]) => roofAt(g.mesh, c + .5, r + .5))) };
}
// Confirm the former outdoor opening is physically closed at eye level.
function arrivalWallHit(g) {
  const P=g.mesh.positions, I=g.mesh.indices, x=g.exitCol+.5, y=1;
  for(let i=0;i<I.length;i+=3){
    const a=I[i]*3,b=I[i+1]*3,c=I[i+2]*3;
    const den=(P[b+1]-P[c+1])*(P[a]-P[c])+(P[c]-P[b])*(P[a+1]-P[c+1]);
    if(Math.abs(den)<1e-9)continue;
    const u=((P[b+1]-P[c+1])*(x-P[c])+(P[c]-P[b])*(y-P[c+1]))/den;
    const v=((P[c+1]-P[a+1])*(x-P[c])+(P[a]-P[c])*(y-P[c+1]))/den,w=1-u-v;
    if(Math.min(u,v,w)>=-1e-7 && u*P[a+2]+v*P[b+2]+w*P[c+2]>g.exitRow+.5) return true;
  }
  return false;
}
const f1 = carve(1, 'a'), f61 = carve(61, 'a'), f10 = carve(10, 'a');
for (const [name, run] of Object.entries({ f1, f61, f10 })) {
  assert.equal(run.g.mesh.exteriorMouth, undefined, `${name}: no exterior mouth or appended return panels`);
  assert(run.g.floor.some(([c, r]) => c === run.g.exitCol && r === run.g.exitRow), `${name}: arrival stays walkable`);
  assert(arrivalWallHit(run.g), `${name}: actual rock closes the former exterior opening`);
  assert(run.g.floor.length > 250, `${name}: taller sculpts keep a full-size cave (${run.g.floor.length} tiles)`);
  assert(run.ms < 20000, `${name}: Mine Fast carve stays bounded (${Math.round(run.ms)}ms)`);
}
assert.equal(f1.g.ceilingHeightScale, 1);
assert.deepEqual(plain(f1.g.vaultTiles), [], 'floor 1 has no vaults');
const ratio = f61.roof / f1.roof;
assert(ratio > 2.0 && ratio < 2.9, `floor 61 headroom is ~2.4x floor 1 (${f1.roof.toFixed(2)} -> ${f61.roof.toFixed(2)}, ${ratio.toFixed(2)}x)`);
assert(f61.g.vaultTiles.length >= 1, 'deep floors carve local vaults');
{ // Taller sculpts keep the walkable floor at baseline height (walkers stand on tile height 0).
  const floorMedian = run => median(run.g.floor.filter((_, i) => i % 5 === 0).map(([c, r]) => gen.floorHeightAt(run.g.mesh, c + .5, r + .5)));
  const base = floorMedian(f1), deep = floorMedian(f61);
  assert(deep < 0.08 && Math.abs(deep - base) < 0.06, `floor 61 surface stays flat (${base.toFixed(3)} -> ${deep.toFixed(3)})`);
}

// The exported sampler must ground all logical mine floor cells, including both positive and negative heights.
const sampleMesh = {positions: [0,.32,0, 0,.32,1, 1,.32,0, 1,.32,1, 1,-.12,0, 1,-.12,1, 2,-.12,0, 2,-.12,1],
  indices: [0,1,2, 2,1,3, 4,5,6, 6,5,7]};
const sampled = gen.floorSurfaceMap([[0,0],[1,0]], sampleMesh);
assert(Math.abs(sampled.byTile['0,0']-.32)<1e-8, 'positive floor height comes from real triangles');
assert(Math.abs(sampled.byTile['1,0']+.12)<1e-8, 'negative floor height comes from real triangles');
// Narrow floor triangle covers the inset but not the tile centre; it must not be replaced by the median.
const insetMesh = {positions:[0,.1,0,0,.1,1,1,.1,0, 1.1,.24,.1,1.1,.24,.4,1.4,.24,.1],indices:[0,1,2,3,4,5]};
const inset = gen.floorSurfaceMap([[0,0],[1,0]], insetMesh);
assert(Math.abs(inset.byTile['1,0']-.24)<1e-8, 'fallback sees triangles that intersect only inset probes');
for (const run of [f1,f10,f61]) {
  const surface = gen.floorSurfaceMap(run.g.floor, run.g.mesh);
  assert.equal(Object.keys(surface.byTile).length, run.g.floor.length, 'every real carved floor tile has a sample');
  assert(Object.values(surface.byTile).every(Number.isFinite), 'all carved floor heights are finite');
}
assert(f10.g.chamber, 'floor 10 reserves its chamber under the taller roof');
for (let l = -1; l <= 1; l++) {
  const [c, r] = K.tileAt(f10.g.chamber, [K.SLOTS.door[0], l]);
  const roof = roofAt(f10.g.mesh, c + .5, r + .5);
  assert(roof > 3.9, `door row lateral ${l}: roof ${roof.toFixed(2)} clears the 3.74-tall Great Door`);
}
const placed = K.place(f10.g.chamber, { floor: f10.g.floor, tier: 1, floorNumber: 10, sealed: true });
assert(placed, 'chamber pieces still fit the vaulted carve');

console.log(`mine cavern headroom ok (floor1 ${f1.roof.toFixed(2)}, floor61 ${f61.roof.toFixed(2)}, ${ratio.toFixed(2)}x; carves ${[f1, f10, f61].map(r => Math.round(r.ms)).join('/')}ms)`);
