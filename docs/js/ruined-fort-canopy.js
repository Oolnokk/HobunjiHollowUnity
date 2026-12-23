// Ruined fort canopies. Every section of a fort (wall run, tower, keep, range,
// gatehouse) roofs like a room of a player-built house: the village highland
// shingle roof with the same joins where same-level sections meet, carried by
// an open "upper floor" whose thick timbers trace that room's wall and gable
// faces. Shingles are missing and each long section may have a collapsed patch.
// Used by js/ruined-forts.js.
(function (root) {
  'use strict';

  const SHINGLE_TEXTURE = 'assets/textures/carved_smooth.png', SHINGLE_FILL = '#0e0d06'; // Village (town) roof colour.
  const POST_R = 0.13, BEAM_R = 0.11, STUD_SPACING = 2;

  // `sections` are { id, col, row, w, h, top, tilt } in world tiles; `top` is
  // the flat-roof height they stand on and `tilt` the plane {sx, sz, cx, cz}
  // that roof runs along.
  function build(THREE, sections, rng) {
    const group = new THREE.Group();
    group.name = 'RuinedFortCanopies';
    root.HousePieceGen.tintShingleMaterial?.(SHINGLE_TEXTURE, SHINGLE_FILL, 'town');
    const hidden = new THREE.MeshBasicMaterial({ visible: false }); // Roof planes would show through missing shingles.
    const wood = new THREE.MeshLambertMaterial({ color: 0x5a3f29 });

    // Collapsed patches, then scattered losses.
    const holes = [];
    for (const s of sections) {
      if (Math.max(s.w, s.h) < 3 || rng() < 0.3) continue;
      holes.push({ x: s.col + rng() * s.w, z: s.row + rng() * s.h, r: 0.9 + rng() * 0.7 });
    }
    const inHole = (x, z) => holes.some(h => (x - h.x) ** 2 + (z - h.z) ** 2 < h.r * h.r);
    const keepShingle = p => rng() >= (inHole(p.x, p.z) ? 0.9 : 0.08);

    const posts = [], beams = [], drawn = new Set();
    function timber(list, a, b) {
      const key = [a, b].map(p => p.map(v => v.toFixed(1)).join(',')).sort().join('|');
      if (drawn.has(key)) return;
      drawn.add(key);
      let from = new THREE.Vector3(...a), to = new THREE.Vector3(...b);
      if (inHole((a[0] + b[0]) / 2, (a[2] + b[2]) / 2)) { // Snapped: a leaning stub.
        if (to.y < from.y) [from, to] = [to, from];
        to = from.clone().lerp(to, 0.35 + rng() * 0.3).add(new THREE.Vector3(rng() - 0.5, -rng() * 0.3, rng() - 0.5).multiplyScalar(0.5));
      }
      list.push([from, to]);
    }

    function frame(faces, tilted) {
      for (const face of faces) {
        const v = face.v.map(tilted);
        const flat = face.v.map(p => p[1]), low = Math.min(...flat);
        v.forEach((a, i) => {
          const j = (i + 1) % 4, b = v[j];
          if (Math.abs(flat[i] - low) < 0.01 && Math.abs(flat[j] - low) < 0.01) return; // The roof itself is the sill.
          if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.25) return;
          timber(Math.abs(flat[i] - flat[j]) > 0.5 ? posts : beams, a, b);
        });
        // Studs: between the bottom edge and the top edge of the face.
        const order = [0, 1, 2, 3].sort((i, j) => flat[i] - flat[j]);
        const bottom = order.slice(0, 2), top = order.slice(2);
        const distance = (i, j) => Math.hypot(v[i][0] - v[j][0], v[i][2] - v[j][2]);
        if (distance(bottom[0], top[0]) > distance(bottom[0], top[1])) top.reverse();
        const count = Math.ceil(distance(bottom[0], bottom[1]) / STUD_SPACING) - 1;
        for (let k = 1; k <= count; k++) {
          const at = ([i, j]) => v[i].map((value, n) => value + (v[j][n] - value) * k / (count + 1));
          timber(posts, at(bottom), at(top));
        }
      }
    }

    const levels = new Map();
    for (const s of sections) {
      const key = s.top.toFixed(3);
      if (!levels.has(key)) levels.set(key, []);
      levels.get(key).push(s);
    }
    for (const level of levels.values()) {
      const plan = root.HousePieces.roofPlan(level);
      // Sections that touch share one tilt, so their joins stay closed.
      const addRoof = (mesh, section) => {
        const { sx, sz, cx, cz } = section.tilt;
        mesh.matrix.set(1, 0, 0, 0, sx, 1, sz, -(sx * cx + sz * cz), 0, 0, 1, 0, 0, 0, 0, 1);
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
      };
      const roofOptions = axis => ({ roofOnly: true, axisOverride: axis, groundY: level[0].top, shingleVariant: 'town', keepShingle, matRoof: hidden, matFloor: wood });
      const roof = (rect, axis) => root.HousePieceGen.buildGroup(THREE, rect.col, rect.col + rect.w - 1, rect.row, rect.row + rect.h - 1, roofOptions(axis));
      for (const { room, axis, roofRect, wallCuts } of plan.rooms) {
        addRoof(roof(roofRect, axis), room);
        const { sx, sz, cx, cz } = room.tilt;
        frame(root.HousePieceGen.bodyFaces(room.col, room.col + room.w - 1, room.row, room.row + room.h - 1, { groundY: room.top, axisOverride: axis, wallCuts }),
          p => [p[0], p[1] + sx * (p[0] - cx) + sz * (p[2] - cz), p[2]]);
      }
      const byId = id => level.find(s => s.id === id);
      for (const bridge of plan.bridges) addRoof(roof(bridge.rect, bridge.axis), byId(bridge.sourceId));
      for (const join of plan.crossGables) {
        addRoof(root.HousePieceGen.buildGroupFromPiece(THREE, join.piece, 0, 0, { ...roofOptions(), elevationY: level[0].top }), byId(join.sourceId));
      }
    }

    // One unit timber per thickness, textured once and instanced.
    for (const [list, radius] of [[posts, POST_R], [beams, BEAM_R]]) {
      if (!list.length) continue;
      const unit = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.1, 1, 7), wood);
      root.NaturalSurfaceMaterials?.naturalizeMesh?.(unit, 'trunks', 'cylindrical-stretch');
      const instances = new THREE.InstancedMesh(unit.geometry, unit.material, list.length);
      const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), m = new THREE.Matrix4();
      list.forEach(([from, to], i) => {
        const dir = to.clone().sub(from), length = dir.length();
        q.setFromUnitVectors(up, dir.normalize());
        m.compose(from.clone().add(to).multiplyScalar(0.5), q, new THREE.Vector3(1, length + radius, 1));
        instances.setMatrixAt(i, m);
      });
      instances.name = 'RuinedFortTimbers';
      instances.castShadow = true;
      root.InstancedMeshBounds?.tag(instances);
      group.add(instances);
    }
    return group;
  }

  root.RuinedFortCanopy = { build };
})(window);
