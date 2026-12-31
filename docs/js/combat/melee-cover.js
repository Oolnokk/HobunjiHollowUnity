// What cuts a melee blow short (window.MeleeCover): fences and the sides of a wagon. It asks the owners of the colliders
// shots already hit; the weapon's drawing may still pass through. Combat.meleeHit consults it for everyone.
//   Fence: the swing's reach ends there. A body wholly behind it is safe; the part of one that sticks out past its end can
//     be hit. Whoever is well up off the ground (jumping, mounted, up on something) fights over it.
//   Wagon: js/vehicles/wagon-prototype.js decides, because what matters there is who is leaning over which side.
(() => {
  'use strict';
  const points = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }]; // Reused: read before the next call.
  const end = { x: 0, z: 0 };
  let height = 0, depth = 0; // How high the higher body reaches, and how far off the target's middle is.
  // Does the swing get as far as the target in the direction of this point of it? Taken from the attacker's middle, and at
  // the depth of the target's: a wide body pressed against a fence pokes through it without being on this side.
  function reaches(_origin, point) {
    const from = points[0], to = points[1], dx = point.x - from.x, dz = point.z - from.z;
    const along = (dx * (to.x - from.x) + dz * (to.z - from.z)) / (depth || 1); // Toward the target, not merely away.
    const far = along > 0.01 ? Math.max(1, depth / along) : 1;
    end.x = from.x + dx * far; end.z = from.z + dz * far;
    return !window.HobunjiWalkableElevation.railBetween(from, end, height);
  }

  // Where a body is, and how high it reaches over things: from its feet, so that a tall species gains nothing over a short
  // one by standing there. A rider counts from the saddle.
  const REACH_OVER = 0.4;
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
    const elevation = window.HobunjiWalkableElevation, wagons = window.WagonPrototype;
    if (!elevation?.hasRails?.() && !wagons?.anyOut) return false;
    const from = place(attacker, points[0]), to = place(target, points[1]);
    if (!from || !to) return false;
    if (wagons?.stopsSwing?.(attacker, target, from, to)) return true;
    if (!elevation?.railNear?.(from, to)) return false;
    height = Math.max(from.y, to.y); depth = Math.hypot(to.x - from.x, to.z - from.z);
    return reaches;
  }
  // For attacks that aim at a body as a whole.
  function between(attacker, target) {
    const cover = screen(attacker, target);
    return typeof cover === 'function' ? !cover(points[0], points[1]) : cover;
  }

  window.MeleeCover = { screen, between };
})();
