// What cuts a melee blow short (window.MeleeCover). It asks the owners of the colliders shots already hit; the weapon's
// drawing may still pass through. Combat.meleeHit consults it for everyone.
//   Walls, doors, trees, crates, furniture, fences: the swing's reach ends there. A body wholly behind is safe; the part
//     of one that sticks out past the edge can be hit. Anything lower than the higher fighter reaches over does not count.
//   Wagon: js/vehicles/wagon-prototype.js decides, because what matters there is who is leaning over which side.
(() => {
  'use strict';
  // How high a body reaches over things, from its feet, so that a tall species gains nothing over a short one by standing
  // there. A rider counts from the saddle. Fences are thin and low, so their bar is lower than for solid things.
  const REACH_OVER = 0.4, OVER_SOLID = 0.6;
  const KEEP_MS = 120, MOVED = 0.06, BUCKET = 0.1;
  const points = [{ x: 0, y: 0, z: 0, feet: 0 }, { x: 0, y: 0, z: 0, feet: 0 }]; // Reused: read before the next call.
  const end = { x: 0, z: 0 };
  let height = 0, depth = 0, fenced = false, solids = null; // The pair last screened.

  // Where the line toward this point of the target ends, at the depth of the target's middle: a wide body pressed against
  // a fence pokes through it without being on this side. Returns how far to the side of the middle that is.
  function aim(point) {
    const from = points[0], to = points[1], dx = point.x - from.x, dz = point.z - from.z;
    const ax = (to.x - from.x) / (depth || 1), az = (to.z - from.z) / (depth || 1);
    const along = dx * ax + dz * az, far = along > 0.01 ? Math.max(1, depth / along) : 1;
    end.x = from.x + dx * far; end.z = from.z + dz * far;
    return (dz * ax - dx * az) * far;
  }
  function reaches(_origin, point) {
    const side = aim(point);
    if (fenced && window.HobunjiWalkableElevation.railBetween(points[0], end, height)) return false;
    return !solids || !solidAt(solids, Math.round(side / BUCKET));
  }

  // Solid things between a pair, by direction, kept for a moment: a swing tests dozens of points, and the aiming reticle
  // and enemies choosing an attack ask every frame.
  const pairs = new WeakMap(); // attacker -> WeakMap of target -> { at, ax, az, tx, tz, y, dirs }
  function solidsFor(attacker, target, now) {
    const from = points[0], to = points[1], y = Math.max(from.y + OVER_SOLID - REACH_OVER, to.y + OVER_SOLID - REACH_OVER);
    let mine = pairs.get(attacker);
    if (!mine) pairs.set(attacker, mine = new WeakMap());
    let pair = mine.get(target);
    if (!pair) mine.set(target, pair = { at: -Infinity, dirs: new Map() });
    if (now - pair.at > KEEP_MS || Math.abs(pair.ax - from.x) > MOVED || Math.abs(pair.az - from.z) > MOVED
      || Math.abs(pair.tx - to.x) > MOVED || Math.abs(pair.tz - to.z) > MOVED || Math.abs(pair.y - y) > MOVED) {
      pair.at = now; pair.ax = from.x; pair.az = from.z; pair.tx = to.x; pair.tz = to.z; pair.y = y; pair.dirs.clear();
    }
    return pair;
  }
  const line = { x: 0, z: 0 };
  function solidAt(pair, bucket) {
    let blocked = pair.dirs.get(bucket);
    if (blocked === undefined) {
      const ux = (pair.tx - pair.ax) / (depth || 1), uz = (pair.tz - pair.az) / (depth || 1), side = bucket * BUCKET;
      line.x = pair.tx - uz * side; line.z = pair.tz + ux * side;
      const from = { x: pair.ax, z: pair.az }, test = () => window.RangedWeapons.swingBlocked(from, line, pair.y);
      blocked = window.WagonPrototype?.withoutSides ? window.WagonPrototype.withoutSides(test) : test(); // Wagons have their own rule.
      pair.dirs.set(bucket, blocked);
    }
    return blocked;
  }

  // The hit box is the portrait, from the hips up: the feet are where the body is put down.
  function feet(actor, hitbox) {
    const composer = window.PlayerBodyTransformComposer, group = actor.avatarRef?.group;
    if (window.Combat?.deps?.player === actor) return composer?.getPlayerMesh?.()?.position.y ?? hitbox.box.min.y;
    return group && actor.halfHeight > 0 ? group.position.y - actor.halfHeight : hitbox.box.min.y;
  }
  function place(actor, out) {
    const hitbox = window.RangedWeapons?.actorHitbox?.(actor), center = hitbox?.center;
    if (!center) return null;
    out.x = center.x; out.z = center.z; out.y = Math.min(center.y, feet(actor, hitbox) + REACH_OVER);
    for (const part of hitbox.parts || []) out.y = Math.max(out.y, (part.box.min.y + part.box.max.y) / 2);
    return out;
  }

  // false: nothing in the way. true: no part of the target can be hit. Otherwise a test (origin, point) of which points of
  // the target the swing still reaches (use it before asking again).
  function screen(attacker, target) {
    if (!attacker || !target || attacker === target || target.__targetableHitbox) return false; // Props are not bodies.
    const from = place(attacker, points[0]), to = place(target, points[1]);
    if (!from || !to) return false;
    if (window.WagonPrototype?.anyOut && window.WagonPrototype.stopsSwing?.(attacker, target, from, to)) return true;
    height = Math.max(from.y, to.y); depth = Math.hypot(to.x - from.x, to.z - from.z);
    if (depth < 0.05) return false;
    fenced = !!window.HobunjiWalkableElevation?.railNear?.(from, to);
    solids = window.RangedWeapons.swingBlocked ? solidsFor(attacker, target, performance.now()) : null;
    return fenced || solids ? reaches : false; // Looked at only for the points a swing would otherwise hit.
  }
  // For attacks that aim at a body as a whole.
  function between(attacker, target) {
    const cover = screen(attacker, target);
    return typeof cover === 'function' ? !cover(points[0], points[1]) : cover;
  }

  // For an enemy about to attack: is the way to its quarry shut, so that it should walk round instead of swinging at a
  // wall? Once it sets off it keeps going until the way is clear.
  const NEAR = 3, FAR = 8, ASK_MS = 200;
  function shutOut(c, target, TILE) {
    if (!target || c._wagonAboard || c._wagonBoarding) return false;
    const distance = Math.hypot(target.x - c.x, target.y - c.y) / TILE, now = performance.now();
    if (distance > (c._shutOut ? FAR : NEAR)) return (c._shutOut = false);
    if (now >= (c._shutOutAskAt || 0) || c._shutOutFrom !== target) {
      c._shutOutAskAt = now + ASK_MS; c._shutOutFrom = target; c._shutOut = between(c, target);
    }
    return c._shutOut;
  }

  window.MeleeCover = { screen, between, shutOut };
})();
