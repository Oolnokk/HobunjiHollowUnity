// Ruined fort and tower interiors: the gently tilted floor of each room and the
// darker brick floors and ceilings. Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const BRICK_DEPTH = 0.09;   // Floor panels sit this far down so brick faces meet the walking height.
  const CEILING_SHADE = 0.62, FLOOR_SHADE = 0.75;

  function hash(text) {
    let h = 2166136261;
    for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h >>> 0;
  }

  // Heights on the tile-corner grid. Each room is one tilted plane resting on
  // zero at its low corner; a doorway tile takes its corners from the rooms on
  // either side, so the floor is continuous everywhere. `lean` fixes the fall
  // direction (ruined towers); otherwise each room picks its own.
  function cornerHeights(mapId, cols, rows, rooms, lean = null) {
    const heights = new Float32Array((cols + 1) * (rows + 1));
    rooms.forEach(([x0, y0, x1, y1], i) => {
      if (x0 === x1 && y0 === y1) return;
      const h = hash(mapId + ':room' + i);
      const angle = (h % 360) * Math.PI / 180, slope = 0.045 + ((h >>> 9) % 100) / 5000;
      const dx = lean ? lean.x * slope : Math.cos(angle) * slope, dz = lean ? lean.z * slope : Math.sin(angle) * slope;
      const low = Math.min(dx * x0, dx * (x1 + 1)) + Math.min(dz * y0, dz * (y1 + 1));
      for (let y = y0; y <= y1 + 1; y++) for (let x = x0; x <= x1 + 1; x++) heights[y * (cols + 1) + x] = dx * x + dz * y - low;
    });
    return heights;
  }

  function sample(heights, cols, rows, x, z) {
    if (!(x >= 0 && z >= 0 && x <= cols && z <= rows)) return 0;
    const c = Math.min(cols - 1, Math.floor(x)), r = Math.min(rows - 1, Math.floor(z));
    const tx = x - c, tz = z - r, i = r * (cols + 1) + c;
    return (heights[i] * (1 - tx) + heights[i + 1] * tx) * (1 - tz)
      + (heights[i + cols + 1] * (1 - tx) + heights[i + cols + 2] * tx) * tz;
  }

  // One brick face per room, with a dark stone backing behind the mortar gaps.
  function roomFaces(rooms, cornerY, up) {
    return rooms.flatMap(([x0, y0, x1, y1], i) => {
      const at = (x, z) => [x, cornerY(x, z), z];
      // Wall-face order (bottom-right, top-right, top-left, bottom-left).
      const v = [at(x1 + 1, y1 + 1), at(x1 + 1, y0), at(x0, y0), at(x0, y1 + 1)];
      const face = up ? v : [v[3], v[2], v[1], v[0]]; // Reversed winding faces down into the room.
      const behind = face.map(([x, y, z]) => [x, y + (up ? -0.03 : 0.03), z]);
      return [{ id: 'r' + i, tag: 'wall', v: face }, { id: 'b' + i, tag: 'chimney', v: behind }];
    });
  }

  const shadeCache = new Map(); // source material uuid|shade -> darker shared copy

  function shade(group, amount) {
    group.traverse(mesh => {
      if (!mesh.isInstancedMesh) return;
      const source = mesh.material, key = source.uuid + '|' + amount;
      let dark = shadeCache.get(key);
      if (!dark) {
        dark = source.clone();
        dark.color.multiplyScalar(amount);
        shadeCache.set(key, dark);
      }
      mesh.material = dark;
    });
  }

  // Adds the brick floor and ceiling to a built interior scene; returns the
  // ceiling group so the owner can hide it from a camera above it.
  function decorate(THREE, scene, { rooms, heights, cols, wallHeight, wallBuilder }) {
    const build = (id, faces, amount) => {
      const piece = { id, gridSize: 1, tileSize: 1, footprint: { cells: [{ x: 0, y: 0 }] }, base: { faces } };
      const group = root.HousePieceGen.buildGroupFromPiece(THREE, piece, 0, 0, {
        elevationY: 0, wallBuilder, matStone: new THREE.MeshLambertMaterial({ color: 0x2b2926 }),
        wbOpts: { unitMult: 0.4375, rockScale: 1.5, preScale: [1, 1, 0.6], brickJitter: { rotYDeg: 4, shiftU: 0.02, shiftV: 0.02 } },
      });
      group.name = id;
      shade(group, amount);
      scene.add(group);
      return group;
    };
    build('RuinedFortFloor', roomFaces(rooms, (x, z) => heights[z * (cols + 1) + x] - BRICK_DEPTH, true), FLOOR_SHADE);
    return build('RuinedFortCeiling', roomFaces(rooms, () => wallHeight + BRICK_DEPTH, false), CEILING_SHADE);
  }

  root.RuinedFortInterior = { cornerHeights, sample, decorate };
})(window);
