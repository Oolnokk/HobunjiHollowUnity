// The cart's solid shape: one box per built chassis piece plus a round-topped one per wheel, kept in the wagon's own
// frame so it turns with the cart. js/vehicles/wagon-prototype.js registers it with AreaFootprintBlockers, which is
// what the player, NPCs, animals, shoves and shots already ask.
(() => {
  'use strict';
  // A box: { minU, maxU, minW, maxW, minY, maxY, wheel? }; u forward, w right, y above the wagon group's origin.
  // A pose: { x, y, z, heading } of that origin in the world.
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function fromMeshes(meshes) {
    const T = window.THREE, out = [], box = new T.Box3();
    for (const mesh of meshes) {
      mesh.updateMatrix();
      mesh.geometry.computeBoundingBox();
      box.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrix);
      out.push({ minU: box.min.x, maxU: box.max.x, minW: box.min.z, maxW: box.max.z, minY: box.min.y, maxY: box.max.y });
    }
    return out;
  }
  const wheel = (u, w, y, radius) => ({ minU: u - radius, maxU: u + radius, minW: w - 0.07, maxW: w + 0.07, minY: y - radius, maxY: y + radius, wheel: { u, y, radius } });

  function local(pose, x, z) {
    const dx = x - pose.x, dz = z - pose.z, c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    return { u: dx * c + dz * s, w: -dx * s + dz * c };
  }
  function world(pose, u, w) {
    const c = Math.cos(pose.heading), s = Math.sin(pose.heading);
    return { x: pose.x + u * c - w * s, z: pose.z + u * s + w * c };
  }
  // Height of a box's top where a footprint of half-width `half` touches it.
  function topAt(box, at, half) {
    if (!box.wheel) return box.maxY;
    const du = Math.max(0, Math.abs(at.u - box.wheel.u) - half);
    return box.wheel.y + Math.sqrt(Math.max(0, box.wheel.radius ** 2 - du * du));
  }
  function touches(box, at, half) {
    const du = at.u - clamp(at.u, box.minU, box.maxU), dw = at.w - clamp(at.w, box.minW, box.maxW);
    return half > 0 ? du * du + dw * dw < half * half : du === 0 && dw === 0;
  }
  // Does anything solid overlap this footprint between world heights lo and hi?
  function blocks(pose, boxes, x, z, half, lo = -Infinity, hi = Infinity) {
    const at = local(pose, x, z);
    return boxes.some(box => touches(box, at, half) && pose.y + topAt(box, at, half) > lo && pose.y + box.minY < hi);
  }
  // Highest top under this point, no higher than maxY.
  function support(pose, boxes, x, z, maxY) {
    const at = local(pose, x, z);
    let best = null;
    for (const box of boxes) {
      if (!touches(box, at, 0)) continue;
      const y = pose.y + topAt(box, at, 0);
      if (y <= maxY && (best === null || y > best)) best = y;
    }
    return best;
  }
  // The shortest way out from under the cart for a body it has driven into: a unit step in world axes, or null.
  function wayOut(pose, boxes, x, z, half) {
    if (!blocks(pose, boxes, x, z, half)) return null;
    const at = local(pose, x, z);
    const edge = (key, pick) => pick(...boxes.map(box => box[key]));
    const exits = [
      [edge('maxW', Math.max) - at.w, 0, 1], [at.w - edge('minW', Math.min), 0, -1],
      [edge('maxU', Math.max) - at.u, 1, 0], [at.u - edge('minU', Math.min), -1, 0],
    ].sort((a, b) => a[0] - b[0]);
    const [, u, w] = exits[0], from = world(pose, 0, 0), to = world(pose, u, w);
    return { x: to.x - from.x, z: to.z - from.z };
  }

  window.WagonBody = { fromMeshes, wheel, local, blocks, support, wayOut };
})();
