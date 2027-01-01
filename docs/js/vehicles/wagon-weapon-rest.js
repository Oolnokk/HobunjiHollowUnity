// Weapons carried in a wagon bed (window.WagonWeaponRest). The ordinary rest poses hang a long weapon down beside the
// body, which in a bed means through the planks and the side boards. While its holder stands there, a weapon at rest
// is swung up about the grip, and round toward the length of the bed if that is not enough. The player's and the crew's go through the same code
// (js/vehicles/wagon-prototype.js); swings keep their authored path.
(() => {
  'use strict';
  const PAD = 0.03, STEP = Math.PI / 36, MOST = 24; // Tries five degrees at a time, up to 120 either way.
  const SIDEWAYS = 6, SIDE_STEP = Math.PI / 12; // Then round, 15 degrees at a time up to 90 either way.
  const AGAIN_MS = 120, HARD_MS = 400; // Looked for this often, or when there was no clean way; in between it holds.
  const EASE_PER_S = 12;
  const ALONG = 8; // Checks between the grip and each outline point, so a board halfway along counts.
  const states = new WeakMap();    // holder -> { angle, side: turns now; want, wantSide, and how much stays buried then: left; sought, at: times }
  let s = null;
  const scratch = () => { const T = window.THREE, v = () => new T.Vector3(); return s ||= { world: new T.Matrix4(), plane: new T.Matrix4(), toWagon: new T.Matrix4(), inverse: new T.Matrix4(), grip: v(), axis: v(), far: v(), p: v(), q: new T.Quaternion(), parentQ: new T.Quaternion(), localAxis: v(), up: new T.Vector3(0, 1, 0), across: v(), middle: 0, twin: false, lift: new T.Quaternion(), localGrip: v(), wagonQ: new T.Quaternion(), points: [], local: [] }; };

  // The outermost points of the picture in eight directions: enough to stand for the whole weapon.
  const outlines = new WeakMap(); // traced outline -> those points
  function outline(plane) {
    const geometry = plane.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const all = window.HeldGroundPose?.autoContact?.(plane.material?.map?.image, box, NONE);
    if (!all) return [{ rough: true, x: box.min.x, z: -box.min.y }, { x: box.max.x, z: -box.min.y }, { x: box.min.x, z: -box.max.y }, { x: box.max.x, z: -box.max.y }];
    let few = outlines.get(all);
    if (!few) {
      const picked = new Set();
      for (let i = 0; i < 8; i++) {
        const x = Math.cos(i * Math.PI / 4), z = Math.sin(i * Math.PI / 4);
        picked.add(all.reduce((best, p) => p.x * x + p.z * z > best.x * x + best.z * z ? p : best));
      }
      outlines.set(all, few = [...picked]);
    }
    return few;
  }
  const NONE = [];

  const depth = (bed, x, y, z) => Math.max(0, (x > bed.minU && x < bed.maxU && Math.abs(z) < bed.halfW ? bed.floor : bed.rim) + PAD - y);
  // How far, in total, the weapon is inside the wagon when raised by `angle` and turned round by `side`. bed: { minU, maxU, halfW, floor, rim },
  // the space inside the boards in the wagon's own frame.
  function buried(bed, count, angle, side) {
    s.q.setFromAxisAngle(s.up, side).multiply(s.lift.setFromAxisAngle(s.localAxis, angle));
    let total = 0;
    for (let i = 0; i < count; i++) {
      const p = s.p.copy(s.local[i]).applyQuaternion(s.q);
      for (let k = 1; k <= ALONG; k++) {
        const x = s.localGrip.x + p.x * k / ALONG, y = s.localGrip.y + p.y * k / ALONG, z = s.localGrip.z + p.z * k / ALONG;
        total += depth(bed, x, y, z);
        if (!s.twin) continue; // Its off-hand copy, mirrored across the body, has to clear them as well.
        const across = 2 * (x * s.across.x + y * s.across.y + z * s.across.z - s.middle);
        total += depth(bed, x - across * s.across.x, y - across * s.across.y, z - across * s.across.z);
      }
    }
    return total;
  }

  // The least buried, then the smallest turn, then the way it already leans.
  function seek(bed, count, state) {
    const was = state.want, wasSide = state.wantSide;
    const raw = buried(bed, count, 0, 0);
    if (raw && (was || wasSide) && buried(bed, count, was, wasSide) < 0.02) return; // Still clear.
    state.want = state.wantSide = state.left = 0;
    if (!raw) return;
    let best = Infinity;
    for (let n = 0; n <= SIDEWAYS * 2; n++) { // 0, 1, -1, 2, -2...
      const side = (n % 2 ? 1 : -1) * Math.ceil(n / 2) * SIDE_STEP;
      for (let i = -MOST; i <= MOST; i += n ? 2 : 1) {
        const angle = i * STEP, turn = Math.abs(angle) + Math.abs(side);
        if (turn * 0.01 - 0.005 >= best) continue;
        const kept = Math.abs(angle - was) <= STEP * 1.5 && Math.abs(side - wasSide) <= SIDE_STEP * 0.5;
        const deep = buried(bed, count, angle, side), cost = deep + turn * 0.01 - (kept ? 0.005 : 0);
        if (cost < best) { best = cost; state.want = angle; state.wantSide = side; state.left = deep; }
      }
    }
  }

  // Turns `holder` in place; true if it did. `grip` is the hand's point in the holder's frame, `live` a swing in
  // progress, which eases back to the authored pose.
  function rest(holder, mesh, wagon, bed, grip, live, now = performance.now()) {
    const plane = mesh?.userData?.toolPlane;
    if (!plane?.geometry || !holder.visible || !window.THREE) return false;
    scratch();
    const state = states.get(holder) || { angle: 0, side: 0, want: 0, wantSide: 0, left: 0, sought: -Infinity, at: -Infinity };
    states.set(holder, state);
    const dt = Math.min(1, Math.max(0, now - state.at) / 1000), fresh = now - state.at > 500;
    state.at = now;
    holder.updateMatrix(); mesh.updateMatrix(); plane.updateMatrix();
    if (holder.parent) s.world.multiplyMatrices(holder.parent.matrixWorld, holder.matrix); else s.world.copy(holder.matrix);
    s.plane.multiplyMatrices(s.world, mesh.matrix).multiply(plane.matrix);
    s.toWagon.copy(wagon.matrixWorld).invert();
    s.grip.set(grip?.x || 0, grip?.y || 0, grip?.z || 0).applyMatrix4(s.world);
    const points = outline(plane), shape = points[0].rough ? null : points;
    if (state.shape !== shape) { state.want = state.wantSide = 0; state.sought = -Infinity; state.shape = shape; } // Its picture has loaded or changed.
    let reach = 0;
    points.forEach((from, i) => {
      const p = (s.points[i] ||= new window.THREE.Vector3()).set(from.x, -from.z, 0).applyMatrix4(s.plane).sub(s.grip);
      if (p.lengthSq() > reach) { reach = p.lengthSq(); s.far.copy(p); }
    });
    s.axis.set(-s.far.z, 0, s.far.x); // Level, and across the weapon: a positive turn raises its far end.
    if (s.axis.lengthSq() < 1e-6) s.axis.set(1, 0, 0);
    s.axis.normalize();
    s.wagonQ.setFromRotationMatrix(s.toWagon);
    s.localAxis.copy(s.axis).applyQuaternion(s.wagonQ); s.localGrip.copy(s.grip).applyMatrix4(s.toWagon);
    points.forEach((_, i) => (s.local[i] ||= new window.THREE.Vector3()).copy(s.points[i]).applyQuaternion(s.wagonQ));
    const body = window.HobunjiDualWieldWeaponVisuals?.mirrorBodyFor?.(plane);
    if ((s.twin = !!body)) {
      s.across.setFromMatrixColumn(body.matrixWorld, 0).normalize().applyQuaternion(s.wagonQ);
      s.middle = s.p.setFromMatrixPosition(body.matrixWorld).applyMatrix4(s.toWagon).dot(s.across);
    }
    if (live) { state.want = state.wantSide = 0; state.sought = -Infinity; }
    else if (now - state.sought >= (state.left > 0.02 ? HARD_MS : AGAIN_MS)) { state.sought = now; seek(bed, points.length, state); }
    const ease = fresh ? 1 : Math.min(1, dt * EASE_PER_S);
    state.angle += (state.want - state.angle) * ease;
    state.side += (state.wantSide - state.side) * ease;
    if (Math.abs(state.angle) + Math.abs(state.side) < 1e-3) return false;
    // Turn about the grip in the world, then back into the holder's parent frame.
    s.q.setFromAxisAngle(s.up, state.side).multiply(s.lift.setFromAxisAngle(s.axis, state.angle));
    s.p.setFromMatrixPosition(s.world).sub(s.grip).applyQuaternion(s.q).add(s.grip);
    if (holder.parent) {
      holder.parent.getWorldQuaternion(s.parentQ);
      s.p.applyMatrix4(s.inverse.copy(holder.parent.matrixWorld).invert());
      s.q.multiply(s.parentQ).premultiply(s.parentQ.invert());
    }
    holder.position.copy(s.p);
    holder.quaternion.premultiply(s.q);
    holder.updateMatrix();
    return true;
  }

  window.WagonWeaponRest = { rest, state: holder => states.get(holder) || null };
})();
