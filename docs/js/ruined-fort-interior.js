// Ruined fort and tower interiors: the gently tilted floor of each room and the
// darker boarded floors and ceilings. Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const BRICK_DEPTH = 0.09;   // Brickwork over the doors reaches this far above the ceiling line.
  const BOARD_DEPTH = 0.035;  // Board centres sit this far behind the surface, so their faces meet it.
  const BOARD_JITTER = 0.3;   // Far tidier than a bandit's jury-rigged gate.
  const CEILING_SHADE = 0.62, FLOOR_SHADE = 0.75;

  function hash(text) {
    let h = 2166136261;
    for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return h >>> 0;
  }

  // Heights on the tile-corner grid. Each room is one tilted plane resting on
  // zero at its low corner; a doorway tile takes its corners from the rooms on
  // either side, so the floor is continuous everywhere. `lean` fixes the fall
  // direction (ruined towers), `lies` gives each room its own fall (a damaged
  // fort, js/ruined-fort-damage.js); otherwise each room picks one.
  function cornerHeights(mapId, cols, rows, rooms, lean = null, lies = null) {
    const heights = new Float32Array((cols + 1) * (rows + 1)), set = new Set();
    rooms.forEach(([x0, y0, x1, y1], i) => {
      if (x0 === x1 && y0 === y1) return;
      const h = hash(mapId + ':room' + i);
      const angle = (h % 360) * Math.PI / 180, slope = 0.045 + ((h >>> 9) % 100) / 5000;
      const dx = lies?.[i] ? lies[i].sx : (lean ? lean.x : Math.cos(angle)) * slope;
      const dz = lies?.[i] ? lies[i].sz : (lean ? lean.z : Math.sin(angle)) * slope;
      const low = Math.min(dx * x0, dx * (x1 + 1)) + Math.min(dz * y0, dz * (y1 + 1));
      for (let y = y0; y <= y1 + 1; y++) for (let x = x0; x <= x1 + 1; x++) {
        heights[y * (cols + 1) + x] = dx * x + dz * y - low;
        set.add(y * (cols + 1) + x);
      }
    });
    // Corners just past a floor take their neighbour's height, so brickwork
    // standing behind a wall line is measured against the floor beside it.
    if (lies) for (let y = 0; y <= rows; y++) for (let x = 0; x <= cols; x++) {
      const i = y * (cols + 1) + x;
      if (set.has(i)) continue;
      const near = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]
        .find(([dx, dy]) => x + dx >= 0 && x + dx <= cols && y + dy >= 0 && y + dy <= rows && set.has(i + dy * (cols + 1) + dx));
      if (near) heights[i] = heights[i + near[1] * (cols + 1) + near[0]];
    }
    return heights;
  }

  function sample(heights, cols, rows, x, z) {
    if (!(x >= 0 && z >= 0 && x <= cols && z <= rows)) return 0;
    const c = Math.min(cols - 1, Math.floor(x)), r = Math.min(rows - 1, Math.floor(z));
    const tx = x - c, tz = z - r, i = r * (cols + 1) + c;
    return (heights[i] * (1 - tx) + heights[i + 1] * tx) * (1 - tz)
      + (heights[i + cols + 1] * (1 - tx) + heights[i + cols + 2] * tx) * tz;
  }

  // One boarded panel per room; `up` faces into the room from below, else from above.
  function roomPanels(rooms, cornerY, up) {
    return rooms.map(([x0, y0, x1, y1], i) => {
      const at = (x, z) => [x, cornerY(x, z), z];
      const v = [at(x0, y1 + 1), at(x1 + 1, y1 + 1), at(x1 + 1, y0), at(x0, y0)];
      return { id: 'r' + i, corners: up ? v : v.reverse() };
    });
  }

  const DOOR_TOP = 1.24; // Just under the top of the wooden door's header.

  // Brickwork over each door, from its header to the ceiling: a face on both
  // sides of the partition and one seen from the doorway below.
  function lintelFaces(doors, floorAt, floorTile, wallHeight) {
    return doors.flatMap(([c, r], i) => {
      const low = floorAt(c, r) + DOOR_TOP, high = wallHeight + BRICK_DEPTH;
      if (high - low < 0.05) return [];
      const acrossZ = !floorTile(c - 1, r) && !floorTile(c + 1, r); // Wall runs east-west; the passage runs north-south.
      // A point `along` the wall (0..1) and `through` it (0..1).
      const at = (along, through, y) => acrossZ ? [c + along, y, r + through] : [c + through, y, r + along];
      // Corner order per face: bottom-right, top-right, top-left, bottom-left as seen from outside.
      const side = (from, to, through) => [at(to, through, low), at(to, through, high), at(from, through, high), at(from, through, low)];
      const faces = acrossZ ? [side(0, 1, 1), side(1, 0, 0)] : [side(1, 0, 1), side(0, 1, 0)];
      const under = [at(1, 1, low), at(1, 0, low), at(0, 0, low), at(0, 1, low)];
      faces.push(acrossZ ? [under[3], under[2], under[1], under[0]] : under); // Wound to face down.
      const middle = [c + 0.5, (low + high) / 2, r + 0.5];
      return faces.flatMap((v, j) => {
        const behind = v.map(p => [...p]);
        const axis = j === 2 ? 1 : acrossZ ? 2 : 0; // Backing sits just inside the face.
        v.forEach((p, n) => { behind[n][axis] = p[axis] + Math.sign(middle[axis] - p[axis]) * 0.03; });
        return [{ id: 'd' + i + '_' + j, tag: 'wall', v }, { id: 'e' + i + '_' + j, tag: 'chimney', v: behind }];
      });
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
  function decorate(THREE, scene, { rooms, doors = [], heights, cols, rows, wallHeight, wallBuilder, drape = null }) {
    const build = (id, faces, amount) => {
      const piece = { id, gridSize: 1, tileSize: 1, footprint: { cells: [{ x: 0, y: 0 }] }, base: { faces } };
      const group = root.HousePieceGen.buildGroupFromPiece(THREE, piece, 0, 0, {
        elevationY: 0, wallBuilder, matStone: wallBuilder.tiledBrickMaterial(0.4375 * 1.5 * 2 / 3, 0.75 * amount), // Brick behind the mortar gaps.
        wbOpts: { backing: false, unitMult: 0.4375, rockScale: 1.5, ...root.InteriorSceneBuilder?.INDOOR_BRICK_FIT, brickJitter: { rotYDeg: 4, shiftU: 0.02, shiftV: 0.02 } },
      });
      group.name = id;
      shade(group, amount);
      scene.add(group);
      return group;
    };
    const floorTile = (c, r) => rooms.some(([x0, y0, x1, y1]) => c >= x0 && c <= x1 && r >= y0 && r <= y1);
    // A tipped fort's lintels and ceiling are built level and bent with its walls (`drape`).
    const lintels = build('RuinedFortLintels', lintelFaces(doors, drape ? () => 0 : (c, r) => sample(heights, cols, rows, c + 0.5, r + 0.5), floorTile, wallHeight), 1);
    drape?.(lintels);
    const boards = (id, panels, tone) => {
      const group = root.JuryRiggedWalls.buildGroup(THREE, panels, { seed: id, decks: true, jitter: BOARD_JITTER, tone });
      group.name = id;
      scene.add(group);
      return group;
    };
    const thresholds = doors.filter(([c, r]) => !floorTile(c, r)).map(([c, r]) => [c, r, c, r]);
    boards('RuinedFortFloor', roomPanels(rooms.concat(thresholds), (x, z) => heights[z * (cols + 1) + x] - BOARD_DEPTH, true), FLOOR_SHADE);
    const roof = boards('RuinedFortCeiling', roomPanels(rooms, () => wallHeight + BOARD_DEPTH, false), CEILING_SHADE);
    drape?.(roof);
    return roof;
  }

  root.RuinedFortInterior = { cornerHeights, sample, decorate };
})(window);
