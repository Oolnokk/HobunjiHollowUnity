// Ruined fort canopies. Every section of a fort (wall run, tower, keep, range,
// gatehouse) roofs like a room of a player-built house: the village highland
// shingle roof with the same joins where same-level sections meet, carried by
// an open "upper floor" whose thick timbers trace that room's wall and gable
// faces. Shingles are missing and each long section may have a collapsed patch.
// Used by js/ruined-forts.js.
(function (root) {
  'use strict';

  const SHINGLE_TEXTURE = 'assets/textures/carved_smooth.png', SHINGLE_FILL = '#0e0d06'; // Village (town) roof colour.
  const TIMBER_W = 0.32, STUD_SPACING = 2; // Square, two thirds of a wall brick's long side.
  const SHINGLE_LENGTH = 1.35; // Longer than a house's, for deep eaves.
  const POST_HEIGHT = 2.9; // Deep eaves still hang above an archer's head (about 2 tiles of clear view).

  // `sections` are { id, col, row, w, h, top, tilt } in world tiles; `top` is
  // the flat-roof height they stand on and `tilt` the plane {sx, sz, cx, cz}
  // that roof runs along.
  // A section may also carry `lie`, the matrix that sank and leaned its segment,
  // and `run`, shared by sections whose roofs join. Where two runs' roofs then
  // collide, the lower one loses its shingles there and its beams are broken off.
  // `intact` is for maintained buildings (js/house-balconies.js): no collapses or lost shingles.
  function build(THREE, sections, rng, { intact = false, postHeight = POST_HEIGHT, roofHeight, shingleLength = SHINGLE_LENGTH, topCoat = null } = {}) {
    const group = new THREE.Group();
    group.name = 'RuinedFortCanopies';
    root.HousePieceGen.tintShingleMaterial?.(SHINGLE_TEXTURE, SHINGLE_FILL, 'town');
    const hidden = new THREE.MeshBasicMaterial({ visible: false }); // Roof planes and ridge caps would show through missing shingles.
    // Untinted timber: the carved PNG's own colours.
    const wood = new THREE.MeshLambertMaterial({ color: 0xffffff });
    if (THREE.TextureLoader) new THREE.TextureLoader().load('assets/textures/carved_smooth.png', map => { wood.map = map; wood.needsUpdate = true; });

    // Collapsed patches, then scattered losses.
    const holes = [];
    for (const s of intact ? [] : sections.filter(q => !q.roofless)) {
      if (Math.max(s.w, s.h) < 3 || rng() < (s.sound ? 0.6 : 0.3)) continue; // `sound` roofs lose little.
      holes.push({ x: s.col + rng() * s.w, z: s.row + rng() * s.h, r: s.sound ? 0.7 + rng() * 0.4 : 0.9 + rng() * 0.7 });
    }
    const inHole = (x, z) => holes.some(h => (x - h.x) ** 2 + (z - h.z) ** 2 < h.r * h.r);

    // The space each sunken section's upper room and roof take up, highest first in precedence.
    const rooms = sections.filter(s => s.lie && !s.roofless).map(s => {
      const centre = new THREE.Vector3(s.col + s.w / 2, s.top, s.row + s.h / 2).applyMatrix4(s.lie);
      return { s, height: centre.y, back: new THREE.Matrix4().copy(s.lie).invert() };
    }).sort((a, b) => b.height - a.height);
    const probe = new THREE.Vector3();
    // Does a world point lie where a higher run's room stands? `margin` widens its footprint.
    function crowded(point, section, margin) {
      const mine = rooms.findIndex(r => r.s === section);
      return rooms.slice(0, Math.max(0, mine)).some(({ s, back }) => {
        if (s.run === section.run) return false;
        probe.copy(point).applyMatrix4(back);
        const deck = s.top + s.tilt.sx * (probe.x - s.tilt.cx) + s.tilt.sz * (probe.z - s.tilt.cz);
        return probe.x > s.col - margin && probe.x < s.col + s.w + margin && probe.z > s.row - margin && probe.z < s.row + s.h + margin
          && probe.y > deck - 0.2 && probe.y < deck + postHeight + 1.5;
      });
    }
    // The matrix laying a section's roof on its tilted deck, then sinking it with its segment.
    const placement = section => {
      const { sx, sz, cx, cz } = section.tilt;
      const matrix = new THREE.Matrix4().set(1, 0, 0, 0, sx, 1, sz, -(sx * cx + sz * cz), 0, 0, 1, 0, 0, 0, 0, 1);
      return section.lie ? matrix.premultiply(section.lie) : matrix;
    };
    const shingleAt = new THREE.Vector3();
    const keepShingle = (section, matrix) => (p, offset) => {
      if (!intact && rng() < (inHole(p.x, p.z) ? 0.9 : 0.08)) return false;
      if (!section.lie) return true;
      shingleAt.copy(p).add(offset).applyMatrix4(matrix);
      return !crowded(shingleAt, section, 0.3);
    };

    const timbers = [], drawn = new Set();
    function timber(a, b, section) {
      if (section?.lie) [a, b] = [a, b].map(p => new THREE.Vector3(...p).applyMatrix4(section.lie).toArray());
      const key = [a, b].map(p => p.map(v => v.toFixed(1)).join(',')).sort().join('|');
      if (drawn.has(key)) return;
      drawn.add(key);
      let from = new THREE.Vector3(...a), to = new THREE.Vector3(...b);
      if (inHole((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)) { // Snapped: a leaning stub.
        if (to.y < from.y) [from, to] = [to, from];
        to = from.clone().lerp(to, 0.35 + rng() * 0.3).add(new THREE.Vector3(rng() - 0.5, -rng() * 0.3, rng() - 0.5).multiplyScalar(0.5));
      }
      timbers.push([from, to, section]);
    }
    // Keeps the longest stretch of each beam that no higher run's room cuts through.
    function breakBeams() {
      const point = new THREE.Vector3(), steps = 12;
      for (let i = timbers.length - 1; i >= 0; i--) {
        const [from, to, owner] = timbers[i];
        if (!owner?.lie) continue;
        let best = null, start = null;
        for (let k = 0; k <= steps + 1; k++) {
          const clear = k <= steps && !crowded(point.copy(from).lerp(to, k / steps), owner, 0.1);
          if (clear && start === null) start = k;
          if (!clear && start !== null) {
            if (!best || k - 1 - start > best[1] - best[0]) best = [start, k - 1];
            start = null;
          }
        }
        if (best && best[0] === 0 && best[1] === steps) continue;
        if (!best || from.distanceTo(to) * (best[1] - best[0]) / steps < 0.3) timbers.splice(i, 1);
        else timbers[i] = [from.clone().lerp(to, best[0] / steps), from.clone().lerp(to, best[1] / steps), owner];
      }
    }

    function frame(faces, tilted, section) {
      for (const face of faces) {
        const v = face.v.map(tilted);
        const flat = face.v.map(p => p[1]), low = Math.min(...flat);
        v.forEach((p, i) => { if (flat[i] > low + 0.01) p[1] -= TIMBER_W * 0.75; }); // Thick plates and rafters sit under the shingles.
        v.forEach((a, i) => {
          const j = (i + 1) % 4, b = v[j];
          if (Math.abs(flat[i] - low) < 0.01 && Math.abs(flat[j] - low) < 0.01) return; // The roof itself is the sill.
          if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.25) return;
          timber(a, b, section);
        });
        // Studs: between the bottom edge and the top edge of the face.
        const order = [0, 1, 2, 3].sort((i, j) => flat[i] - flat[j]);
        const bottom = order.slice(0, 2), top = order.slice(2);
        const distance = (i, j) => Math.hypot(v[i][0] - v[j][0], v[i][2] - v[j][2]);
        if (distance(bottom[0], top[0]) > distance(bottom[0], top[1])) top.reverse();
        const count = Math.ceil(distance(bottom[0], bottom[1]) / STUD_SPACING) - 1;
        for (let k = 1; k <= count; k++) {
          const at = ([i, j]) => v[i].map((value, n) => value + (v[j][n] - value) * k / (count + 1));
          timber(at(bottom), at(top), section);
        }
      }
    }

    const levels = new Map();
    // A section ridges along its `roofAxis`, else its length, so shingles run down the short side.
    const axisOf = s => s.roofAxis || (s.w === s.h ? undefined : s.w > s.h ? 'x' : 'z');
    const roofed = sections.filter(s => !s.roofless);
    for (const s of roofed) {
      const key = s.top.toFixed(3);
      if (!levels.has(key)) levels.set(key, []);
      levels.get(key).push(s);
    }
    for (const level of levels.values()) {
      // Upright walls, and a shallower ridge where one-tile runs would spike.
      const span = s => (axisOf(s) === 'x' ? s.h : s.w); // Tiles the slopes cross.
      const shape = { topScale: 1, bodyHeight: postHeight, roofHeight: roofHeight ?? (level.some(s => span(s) < 2) ? 0.8 : 1.19) };
      const plan = root.HousePieces.roofPlan(level.map(s => ({ ...s, roofAxis: axisOf(s) })), shape);
      // Sections that touch share one tilt, so their joins stay closed.
      const addRoof = (build, section) => {
        const matrix = placement(section), mesh = build(keepShingle(section, matrix));
        mesh.matrix.copy(matrix);
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
      };
      const roofOptions = (keep, axis) => ({ ...shape, shingleLength, topCoat, roofOnly: true, axisOverride: axis, groundY: level[0].top, shingleVariant: 'town', keepShingle: keep, matRoof: hidden, matFloor: hidden });
      const roof = (rect, axis) => keep => root.HousePieceGen.buildGroup(THREE, rect.col, rect.col + rect.w - 1, rect.row, rect.row + rect.h - 1, roofOptions(keep, axis));
      for (const { room: planned, axis, roofRect, wallCuts } of plan.rooms) {
        const room = level.find(s => s.id === planned.id);
        addRoof(roof(roofRect, axis), room);
        const { sx, sz, cx, cz } = room.tilt;
        frame(root.HousePieceGen.bodyFaces(room.col, room.col + room.w - 1, room.row, room.row + room.h - 1, { ...shape, groundY: room.top, axisOverride: axis, wallCuts }),
          p => [p[0], p[1] + sx * (p[0] - cx) + sz * (p[2] - cz), p[2]], room);
      }
      const byId = id => level.find(s => s.id === id);
      for (const bridge of plan.bridges) addRoof(roof(bridge.rect, bridge.axis), byId(bridge.sourceId));
      for (const join of plan.crossGables) {
        addRoof(keep => root.HousePieceGen.buildGroupFromPiece(THREE, join.piece, 0, 0, { ...roofOptions(keep), elevationY: level[0].top }), byId(join.sourceId));
      }
    }

    breakBeams();

    // Upright timbers are posts a walker on the roof bumps into.
    group.userData.posts = timbers.filter(([a, b]) => Math.abs(b.y - a.y) > 2 * Math.hypot(b.x - a.x, b.z - a.z)).map(([a, b]) => ({
      x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, r: TIMBER_W / 2, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) }));

    // One unit square timber, instanced; the PNG stretches over each face.
    if (timbers.length) {
      const instances = new THREE.InstancedMesh(new THREE.BoxGeometry(TIMBER_W, 1, TIMBER_W), wood, timbers.length);
      const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), m = new THREE.Matrix4();
      timbers.forEach(([from, to], i) => {
        const dir = to.clone().sub(from), length = dir.length();
        q.setFromUnitVectors(up, dir.normalize());
        m.compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, length + TIMBER_W / 2, 1));
        instances.setMatrixAt(i, m);
      });
      instances.name = 'RuinedFortTimbers';
      instances.castShadow = instances.receiveShadow = true;
      instances.layers.enable(1); // Outlined like other hard-edged woodwork.
      root.InstancedMeshBounds?.tag(instances);
      group.add(instances);
    }
    return group;
  }

  root.RuinedFortCanopy = { build };
})(window);
