// Shared ballistic cover and ground-ring outline for flasks and physical Burdens.
// Uses the same world-height tile/door and semantic-cover queries as ranged shots.
(() => {
  'use strict';

  const STEP_TILES = 0.16; // Sub-tile collision samples keep throws from tunnelling through narrow cover.
  const AIM_STEP_TILES = 0.22; // Preview arc segments bound work while matching the physical flight curve.
  const RADIUS_TILES = 0.12; // Swept flask/Burden clearance; passed to the ordinary ranged cover queries.
  const RETICLE_OUTLINE_INNER = 0.98; // Inner edge of the shared black AoE boundary.
  const RETICLE_OUTLINE_OUTER = 1.035; // Outer edge remains visible beyond the colored splash fill.

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function terrainY(x, z, opts) {
    const tile = opts?.tile || opts?.deps?.TILE || 64;
    const surface = opts?.deps?.worldSurfaceY?.(x * tile, z * tile);
    return Number.isFinite(surface) ? surface : finite(opts?.groundAt?.(x, z));
  }

  function contactAt(point, opts, progress = 0) {
    const deps = opts?.deps || {};
    const tile = opts?.tile || deps.TILE || 64;
    const radius = opts?.radius ?? RADIUS_TILES;
    const area = deps.getCurrentArea?.();
    if (window.InteriorDoorTiles?.blocksBox?.(area, point.x, point.z, radius, point.y)) return 'door';
    if (typeof deps.canOccupyAt === 'function') {
      if (!deps.canOccupyAt(point.x * tile, point.z * tile, radius * tile, point.y, 'projectile')) return 'tile-cover';
    } else {
      // Fallback for isolated Burden previews before Combat's adapters are connected.
      const grid = window.GridTileAccessors?.getActiveGrid?.();
      const col = Math.floor(point.x), row = Math.floor(point.z);
      const cover = window.ProjectileTileCover?.coverTop?.(grid?.[row]?.[col], col, row);
      if (cover != null && point.y - radius <= cover) return 'tile-cover';
    }
    // The intended endpoint rests on the ground. Never treat its last few
    // centimeters of descent as cover, but do stop at an intervening rise.
    if (progress < 0.975 && point.y + 0.025 < terrainY(point.x, point.z, opts)) return 'terrain';
    return null;
  }

  function segmentHitboxInterval(start, end, hitbox, radius = 0) {
    if (!hitbox?.box) return null;
    let enter = 0, exit = 1;
    for (const axis of ['x', 'y', 'z']) {
      const delta = end[axis] - start[axis];
      const min = hitbox.box.min[axis] - radius, max = hitbox.box.max[axis] + radius;
      if (Math.abs(delta) < 1e-9) {
        if (start[axis] < min || start[axis] > max) return null;
        continue;
      }
      let a = (min - start[axis]) / delta, b = (max - start[axis]) / delta;
      if (a > b) [a, b] = [b, a];
      enter = Math.max(enter, a);
      exit = Math.min(exit, b);
      if (enter > exit) return null;
    }
    return exit >= 0 && enter <= 1 ? { enter:Math.max(0, enter), exit:Math.min(1, exit) } : null;
  }

  function elevatedSupportHit(start, end, radius, opts) {
    const sample = (window.WorldCollision || window.DynamicSurfaces)?.sampleSupport;
    if (typeof sample !== 'function') return null;
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.2));
    for (let i = 1; i <= steps; i++) {
      const a = (i - 1) / steps, b = i / steps, mid = (a + b) / 2;
      const x = start.x + dx * mid, z = start.z + dz * mid;
      const low = Math.min(start.y + dy * a, start.y + dy * b);
      const high = Math.max(start.y + dy * a, start.y + dy * b);
      const support = sample(x, z, { minY:low-radius-0.01, maxY:high+radius+0.01, pad:radius });
      const height = Number(support?.y);
      // A walkable elevated floor can be the *destination's ground*, even
      // though the underlying terrain is far below. Do not shorten a valid
      // throw merely because its final arc descends onto that floor.
      // Conversely, an overhead floor hit from below is still blocking cover.
      const expectedGround = Number(opts?.groundAt?.(x, z)); // Same elevation used to place the ground reticle.
      const isLandingSupport = Number.isFinite(expectedGround)
        && Math.abs(height - expectedGround) <= 0.08
        && start.y >= height - 0.01 && end.y <= start.y + 0.00001; // Descending onto the supporting plane is not hitting its underside.
      if (!support || !Number.isFinite(height)
        || height <= terrainY(x, z, opts) + 0.08 || isLandingSupport) continue;
      if (low > height + radius + 0.01 || high < height - radius - 0.01) continue;
      const t = Math.abs(dy) < 1e-9 ? a : a + (b - a) * Math.max(0, Math.min(1, (height - (start.y + dy * a)) / (dy * (b - a))));
      return t;
    }
    return null;
  }

  function sweep(start, end, opts = {}) {
    if (!start || !end) return null;
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const count = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / STEP_TILES));
    const radius = opts.radius ?? RADIUS_TILES;
    // Sight-mode uses identical authored semantic bounds even outside combat.
    // Aiming a flask must not depend on whether a battle is active.
    const semantic = window.NearbyVolumeCollision?.segmentSightHit?.(start, end, radius);
    let first = semantic && Number.isFinite(semantic.t)
      ? { t: Math.max(0, Math.min(1, semantic.t)), kind: 'semantic-cover' }
      : null;
    const shaft = window.WorldCollision ? window.WorldCollision.shaftSegmentHit(start, end, radius, segmentHitboxInterval) : window.DevRandomRuin?.shaftSegmentHit?.(start, end, radius, segmentHitboxInterval);
    if (Number.isFinite(shaft) && shaft >= 0 && shaft <= 1 && (!first || shaft < first.t))
      first = { t:shaft, kind:'shaft-cover' }; // Matches the ranged weapon's cross-story solid voxel blocker.
    const support = elevatedSupportHit(start, end, radius, opts);
    if (support != null && (!first || support < first.t))
      first = { t:support, kind:'raised-floor-cover' }; // Elevated support planes are real cover, not bare floor decor.
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      if (first && t > first.t) break;
      const sample = { x: start.x + dx * t, y: start.y + dy * t, z: start.z + dz * t };
      const progress = finite(opts.progressStart) + (finite(opts.progressEnd, 1) - finite(opts.progressStart)) * t;
      const kind = contactAt(sample, opts, progress);
      if (!kind) continue;
      let lo = (i - 1) / count, hi = t;
      for (let j = 0; j < 5; j++) {
        const mid = (lo + hi) / 2;
        const p = { x: start.x + dx * mid, y: start.y + dy * mid, z: start.z + dz * mid };
        const at = finite(opts.progressStart) + (finite(opts.progressEnd, 1) - finite(opts.progressStart)) * mid;
        if (contactAt(p, opts, at)) hi = mid; else lo = mid;
      }
      first = { t: hi, kind };
      break;
    }
    return first ? {
      ...first, x: start.x + dx * first.t, y: start.y + dy * first.t,
      z: start.z + dz * first.t,
    } : null;
  }

  function fallbackFlight(origin, target, ratio, distance) {
    const t = Math.max(0, Math.min(1, ratio));
    const arc = Math.sin(Math.PI * t) * Math.min(1.65, 0.72 + distance * 0.065);
    return {
      x: origin.x + (target.x - origin.x) * t,
      y: origin.y + (target.y - origin.y) * t + arc,
      z: origin.z + (target.z - origin.z) * t,
    };
  }

  function sweepFlight(origin, target, fromProgress = 0, toProgress = 1, opts = {}) {
    if (!origin || !target) return null;
    const start = Math.max(0, Math.min(1, finite(fromProgress)));
    const end = Math.max(start, Math.min(1, finite(toProgress, 1)));
    if (end <= start) return null;
    const distance = Math.hypot(target.x - origin.x, target.z - origin.z);
    const sweepDistance = Math.hypot(target.x - origin.x, target.y - origin.y, target.z - origin.z); // Vertical throws need the same collision sampling density.
    const flightPosition = opts.flightPosition || fallbackFlight;
    const steps = Math.max(1, Math.ceil((sweepDistance + Math.min(1.65,.72+distance*.065)*2) * (end - start) / AIM_STEP_TILES)); // Include the vertical arc even for near-zero displacement.
    let previous = flightPosition(origin, target, start, distance);
    for (let i = 1; i <= steps; i++) {
      const a = start + (end - start) * (i - 1) / steps;
      const b = start + (end - start) * i / steps;
      const next = flightPosition(origin, target, b, distance);
      const impact = sweep(previous, next, { ...opts, progressStart:a, progressEnd:b });
      if (impact) return impact;
      previous = next;
    }
    return null;
  }

  function resolve(origin, requested, opts = {}) {
    if (!origin || !requested || ![origin.x, origin.y, origin.z, requested.x, requested.z].every(Number.isFinite)) {
      return { target: requested, blocked: false, kind: null };
    }
    const groundAt = opts.groundAt || (() => 0);
    const landingAt = opts.landingAt || groundAt; // Centered physical burdens may rest above the ground reticle and terrain collision plane.
    let target = { x: requested.x, y: finite(requested.y, landingAt(requested.x, requested.z)), z: requested.z };
    if (opts.preserveContact) {
      const hit = sweepFlight(origin, target, 0, 1, opts); // Actual 3D contact, never projected down to terrain.
      return hit ? { target:{x:hit.x,y:hit.y,z:hit.z}, blocked:true, kind:hit.kind } : { target, blocked:false, kind:null };
    }
    const directionX = target.x - origin.x, directionZ = target.z - origin.z;
    const originalDistance = Math.hypot(directionX, directionZ);
    if (originalDistance < 0.001) return { target, blocked: false, kind: null };
    const unitX = directionX / originalDistance, unitZ = directionZ / originalDistance;
    const flightPosition = opts.flightPosition || fallbackFlight;
    let blocked = false, kind = null;
    // A shortened throw has a different arc, so validate the shortened arc
    // again. Each pass only brings the target closer to the thrower.
    for (let attempt = 0; attempt < 4; attempt++) {
      const distance = Math.hypot(target.x - origin.x, target.z - origin.z);
      const impact = sweepFlight(origin, target, 0, 1, { ...opts, flightPosition }); // Preview and live flights trace the identical curved trajectory.
      if (!impact) break;
      blocked = true;
      kind = impact.kind;
      const traveled = Math.max(0, Math.min(distance, Math.hypot(impact.x - origin.x, impact.z - origin.z) - 0.14));
      const shortened = { x: origin.x + unitX * traveled, z: origin.z + unitZ * traveled };
      shortened.y = finite(landingAt(shortened.x, shortened.z));
      if (Math.hypot(target.x - shortened.x, target.z - shortened.z) < 0.005) break;
      target = shortened;
    }
    return { target, blocked, kind };
  }

  function attachOutline(ring, THREE) {
    if (!ring || !THREE?.RingGeometry || !THREE?.MeshBasicMaterial) return null;
    if (ring.userData?.throwCoverOutline) return ring.userData.throwCoverOutline;
    const geometry = new THREE.RingGeometry(RETICLE_OUTLINE_INNER, RETICLE_OUTLINE_OUTER, 64, 3);
    const material = new THREE.MeshBasicMaterial({
      color: 0x050505, side: THREE.DoubleSide, transparent: true, opacity: 0.96, depthWrite: false,
    });
    const outline = new THREE.Mesh(geometry, material);
    outline.name = 'ground_throw_reticle_black_outline';
    outline.position.z = 0.008; // The parent's -90° ground rotation maps local Z to height.
    outline.renderOrder = 41;
    ring.add(outline);
    ring.userData.throwCoverOutline = outline;
    return outline;
  }

  function projectOutline(ring, radius, groundY, groundAt) {
    const outline = ring?.userData?.throwCoverOutline;
    const positions = outline?.geometry?.attributes?.position;
    if (!positions || !(radius > 0)) return;
    for (let i = 0; i < positions.count; i++) {
      const x = ring.position.x + positions.getX(i) * radius;
      const z = ring.position.z - positions.getY(i) * radius;
      positions.setZ(i, (finite(groundAt(x, z)) - groundY) / radius);
    }
    positions.needsUpdate = true;
    outline.geometry.computeBoundingSphere?.();
  }

  function surfaceTarget(ray, origin, range, exact = false) {
    return window.HobunjiRangedCameraFocus?.firstSurfacePoint?.(ray, origin, range, exact) || null;
  }

  // One spherical actor-distance authority, based on the live combat body center.
  // The fallback is for actors without a rendered hitbox (including headless/co-op).
  function actorDistance(actor, center, tile = 64, deps = window.Combat?.deps) {
    const body = window.RangedWeapons?.actorHitbox?.(actor)?.center;
    const x = Number.isFinite(body?.x) ? body.x : Number(actor?.x)/tile;
    const z = Number.isFinite(body?.z) ? body.z : Number(actor?.y)/tile;
    let y = body?.y;
    if (!Number.isFinite(y)) { // Resolve fallback heights only when the shared hitbox is unavailable.
      const base = Number.isFinite(actor?.physicalFeetY) ? actor.physicalFeetY : deps?.getActorWorldY?.(actor);
      const terrain = Number.isFinite(base) ? base : deps?.worldSurfaceY?.(actor?.x,actor?.y);
      y = Number.isFinite(terrain) ? terrain + 0.45 : 0.45;
    }
    return Math.hypot(x-center.x,y-center.y,z-center.z);
  }

  function makeSpherePreview(THREE, color) {
    if (!THREE?.SphereGeometry || !THREE?.MeshBasicMaterial) return null;
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1,24,16),
      new THREE.MeshBasicMaterial({color,transparent:true,opacity:0.19,side:THREE.DoubleSide,depthWrite:false}));
    mesh.name = 'throw_reticle_spherical_preview';
    mesh.userData.interactionAimIgnore = true;
    mesh.raycast = () => {};
    mesh.renderOrder = 40;
    return mesh;
  }

  window.ThrowCoverTrajectory = { resolve, sweep, sweepFlight, attachOutline, projectOutline, surfaceTarget, actorDistance, makeSpherePreview };
})();
