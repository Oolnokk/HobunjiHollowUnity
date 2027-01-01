'use strict';
// js/combat/melee-cover.js through the real Combat.meleeHit and the real fence colliders: a fence cuts a swing short.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), test = require('node:test');
const read = f => fs.readFileSync(f, 'utf8');

function setup() {
  const context = vm.createContext({ performance, console, Math, setTimeout, clearTimeout, addEventListener() {}, location: { search: '' }, URLSearchParams,
    document: { readyState: 'complete', getElementById: () => null, addEventListener() {}, body: null }, AreaFootprintBlockers: { register() {} } });
  context.window = context; context.self = context;
  vm.runInContext(read('docs/vendor/three/three.global.min.js'), context);
  const T = context.THREE, scene = new T.Scene();
  context.GridTileAccessors = { getActiveScene: () => scene };
  context.PlayerBodyTransformComposer = { clearChannel() {}, setChannel() {}, getVisualRoots: () => [], getPlayerMesh: () => null };
  context.HobunjiTownSubtleElevation = { sampleHeightAt: () => 0 };
  context.requestAnimationFrame = () => 0; context.fetch = () => new Promise(() => {});
  vm.runInContext(read('docs/js/town-player-body-elevation-bridge.js'), context);
  vm.runInContext(read('docs/js/combat/melee-cover.js'), context);
  vm.runInContext(read('docs/js/combat/combat-core.js'), context);
  // A body: { x, y } on the ground (1 px = 1 tile here), `feet` above it, `tall`.
  const box = a => new T.Box3(new T.Vector3(a.x - 0.2, a.feet + (a.hips || 0), a.y - 0.2), new T.Vector3(a.x + 0.2, a.feet + (a.hips || 0) + a.tall, a.y + 0.2));
  context.RangedWeapons = { actorHitbox: a => { const b = box(a); return { box: b, center: b.getCenter(new T.Vector3()), parts: a.parts?.(T) }; } };
  const body = (x, y, more) => ({ x, y, feet: 0, tall: 0.8, health: 10, facing: 0, angle: 0, ...more });
  const player = body(5, 5);
  context.Combat.init({ TILE: 1, player, getActiveScene: () => scene, hostileObjects: new Set() });
  const fence = (x, z0, z1, ys = [0.3, 0.66]) => {
    const group = new T.Group(); scene.add(group);
    const meshes = ys.map(y => { const m = new T.Mesh(new T.BoxGeometry(0.12, 0.16, z1 - z0)); m.position.set(x, y, (z0 + z1) / 2); m.userData.authoredPart = { railingCollision: true }; group.add(m); return m; });
    group.userData.meshById = new Map(meshes.map((m, i) => [i, m])); group.updateMatrixWorld(true);
    assert.equal(context.HobunjiWalkableElevation.registerFurnitureRails(group), ys.length);
    return group;
  };
  const swing = (a, b, more) => context.Combat.meleeHit(a, b, { rangePx: 1.6, halfConeRad: 0.7, yaw: Math.atan2(b.y - a.y, b.x - a.x), pitch: 0, ...more });
  return { context, T, player, body, fence, swing };
}

test('a fence stops blows both ways, for the player and for enemies, and lets them through when it is gone', () => {
  const g = setup(), foe = g.body(6, 5);
  assert.equal(g.swing(g.player, foe), true); assert.equal(g.swing(foe, g.player), true);
  const group = g.fence(5.5, 3, 7);
  for (const debug of [undefined, false]) {
    assert.equal(g.swing(g.player, foe, { debug }), false); assert.equal(g.swing(foe, g.player, { debug }), false);
  }
  const strike = g.context.Combat.createMeleeStrikeProbe(g.player, { rangePx: 1.6, halfConeRad: 0.7, yaw: 0, pitch: 0 });
  assert.equal(strike(foe), false); assert.equal(strike(g.body(5.35, 5)), true, 'on the near side');
  g.context.HobunjiWalkableElevation.unregisterFurnitureRails(group);
  assert.equal(g.swing(g.player, foe), true);
});
test('what sticks out past the end of the fence can still be hit', () => {
  const g = setup(); g.fence(5.5, 3, 5.05);
  assert.equal(g.swing(g.player, g.body(6, 5.15)), true);
  assert.equal(g.swing(g.player, g.body(6, 4.6)), false);
});
test('a wide body pressed against the far side of a fence is still behind it', () => {
  const g = setup(); g.fence(5.7, 3, 7);
  for (const foe of [g.body(5.85, 5), g.body(5.85, 5.3)]) { assert.equal(g.swing(g.player, foe), false); assert.equal(g.swing(foe, g.player), false); }
});
test('being above the fence clears it; a tall head on the ground does not', () => {
  const g = setup(); g.fence(5.5, 3, 7);
  assert.equal(g.swing(g.player, g.body(6, 5, { tall: 1.9 })), false); // Its middle is above the rail.
  const legs = { hips: 0.6, tall: 1, avatarRef: { group: { position: { y: 0.8 } } }, halfHeight: 0.8 }; // The hit box starts at the hips.
  assert.equal(g.swing(g.player, g.body(6, 5, legs)), false);
  assert.equal(g.swing(g.player, g.body(6, 5, { feet: 0.5 })), true, 'in the air');
  const saddle = T => [{ box: new T.Box3(new T.Vector3(5.8, 0, 4.8), new T.Vector3(6.2, 0.7, 5.2)) }, { box: new T.Box3(new T.Vector3(5.8, 0.6, 4.8), new T.Vector3(6.2, 1.3, 5.2)) }];
  assert.equal(g.swing(g.player, g.body(6, 5, { parts: saddle })), true, 'on an animal');
});
test('a railing on another storey is not in the way', () => {
  const g = setup(); g.fence(5.5, 3, 7, [2.6]);
  assert.equal(g.swing(g.player, g.body(6, 5)), true);
});

// The solid things: js/combat/ranged-weapons.js answers for walls, doors and cover from the colliders shots use.
function setupSolids({ walls = [], covers = [], ground = () => 0 } = {}) {
  const g = setup(), c = g.context;
  const hitbox = c.RangedWeapons.actorHitbox; delete c.RangedWeapons;
  c.NearbyVolumeCollision = { segmentSightHit(start, end, radius, ignored) { // Boxes { x0, x1, z0, z1, top }, entered as the real one reports it.
    let best = null;
    for (const b of covers) {
      if (b === ignored || start.y > b.top) continue;
      for (let i = 0; i <= 200; i++) { const t = i / 200, x = start.x + (end.x - start.x) * t, z = start.z + (end.z - start.z) * t; if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) { if (!best || t < best.t) best = { t, object: b }; break; } }
    }
    return best;
  } };
  vm.runInContext(read('docs/js/combat/ranged-weapons.js'), c);
  const R = c.RangedWeapons;
  R.init({ TILE: 1, player: g.player, hostileObjects: new Set(), getCurrentArea: () => 'a', worldSurfaceY: (x, z) => ground(x, z),
    canOccupyAt: (x, z, r, y) => !walls.some(b => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1 && y < b.top) });
  c.RangedWeapons = { actorHitbox: hitbox, swingBlocked: R.swingBlocked };
  return g;
}
const slab = (x0, x1, top, z0 = 0, z1 = 10) => ({ x0, x1, z0, z1, top });

for (const kind of ['walls', 'covers']) test(`${kind} cut a swing short, unless it goes over or past them`, () => {
  let g = setupSolids({ [kind]: [slab(5.4, 5.6, 3)] });
  assert.equal(g.swing(g.player, g.body(6, 5)), false); assert.equal(g.swing(g.body(6, 5), g.player), false);
  assert.equal(g.swing(g.player, g.body(5.3, 5)), true, 'this side of it');
  g = setupSolids({ [kind]: [slab(5.4, 5.6, 0.4)] }); assert.equal(g.swing(g.player, g.body(6, 5)), true, 'over a stool');
  g = setupSolids({ [kind]: [slab(5.4, 5.6, 0.9)] }); assert.equal(g.swing(g.player, g.body(6, 5)), false, 'not over a crate');
  assert.equal(g.swing(g.player, g.body(6, 5, { feet: 0.5 })), true, 'unless they are well up');
  g = setupSolids({ [kind]: [slab(5.4, 5.6, 3, 0, 4.95)] }); assert.equal(g.swing(g.player, g.body(6, 5.1)), true, 'past the corner');
  assert.equal(g.swing(g.player, g.body(6, 4.4)), false);
});
test('standing in something, or both inside it, is not being behind it', () => {
  let g = setupSolids({ covers: [slab(5.7, 6.4, 3)] }); assert.equal(g.swing(g.player, g.body(6, 5)), true, 'in a bush');
  g = setupSolids({ covers: [slab(3, 8, 3)] }); assert.equal(g.swing(g.player, g.body(6, 5)), true, 'both on a deck');
  g = setupSolids({ covers: [slab(3, 8, 3), slab(5.4, 5.6, 3)] }); assert.equal(g.swing(g.player, g.body(6, 5)), false, 'a crate on that deck');
  g = setupSolids({ walls: [slab(5.8, 9, 3)] }); assert.equal(g.swing(g.player, g.body(6, 5)), true, 'clinging to a cliff');
});
test('a step up or down does not stop a fight; a ridge between does', () => {
  let g = setupSolids({ ground: x => x > 5.5 ? 0.5 : 0 }); assert.equal(g.swing(g.player, g.body(6, 5, { feet: 0.5 })), true);
  g = setupSolids({ ground: x => x > 5.4 && x < 5.6 ? 1.5 : 0 }); assert.equal(g.swing(g.player, g.body(6, 5)), false);
});
test('an enemy shut out keeps going round until the way is clear', async () => {
  const g = setupSolids({ walls: [slab(5.4, 5.6, 3, 0, 7)] }), foe = g.body(6.4, 5), shut = () => g.context.MeleeCover.shutOut(foe, g.player, 1);
  const wait = () => new Promise(r => setTimeout(r, 220));
  assert.equal(shut(), true);
  foe.x = 9; foe.y = 6; await wait(); assert.equal(shut(), true, 'still on its way, further off than it started');
  foe.x = 5.2; foe.y = 7.6; await wait(); assert.equal(shut(), false);
  foe.x = 9; foe.y = 5; await wait(); assert.equal(shut(), false, 'not from afar');
});
