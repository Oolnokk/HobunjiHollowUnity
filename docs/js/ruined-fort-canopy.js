// Ruined fort rampart canopies: a wall-less wooden frame on a flat roof with a
// long-eaved highland shingle roof, following that roof's slant, with shingles
// missing and the odd collapsed bay. Used by js/ruined-forts.js.
(function (root) {
  'use strict';

  const POST_H = 1.45, RIDGE_RISE = 0.42, EAVE_DROP = 0.14, HALF_EAVE = 1.0, HALF_FRAME = 0.3;
  const BAY = 1.6, SHINGLE_W = 0.24;

  // `runs` are { x0, z0, x1, z1, roofY(x, z) } rectangles in world tiles.
  function build(THREE, runs, rng) {
    const group = new THREE.Group();
    group.name = 'RuinedFortCanopies';
    const wood = new THREE.MeshLambertMaterial({ color: 0x5a3f29 });
    const beam = (a, b, radius) => {
      const from = new THREE.Vector3(...a), dir = new THREE.Vector3(...b).sub(from), length = dir.length();
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 1.1, length, 7), wood);
      mesh.position.copy(from).addScaledVector(dir, 0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      mesh.castShadow = true;
      root.NaturalSurfaceMaterials?.naturalizeMesh?.(mesh, 'trunks', 'cylindrical-stretch');
      group.add(mesh);
      return mesh;
    };

    // One shingle, measured once so it can be laid from ridge to eave.
    const template = root.HousePieceGen.makeShingleModel?.('farm');
    let size = null, parts = [];
    if (template) {
      template.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(template);
      size = box.getSize(new THREE.Vector3());
      const toCentre = new THREE.Matrix4().makeTranslation(...box.getCenter(new THREE.Vector3()).multiplyScalar(-1).toArray());
      template.traverse(mesh => {
        for (let n = mesh; n; n = n.parent) if (n.visible === false) return;
        if (mesh.isMesh) parts.push({ mesh, local: new THREE.Matrix4().multiplyMatrices(toCentre, mesh.matrixWorld), at: [] });
      });
    }

    for (const run of runs) {
      const alongX = run.x1 - run.x0 >= run.z1 - run.z0;
      const length = alongX ? run.x1 - run.x0 : run.z1 - run.z0;
      const mid = alongX ? (run.z0 + run.z1) / 2 : (run.x0 + run.x1) / 2;
      const start = alongX ? run.x0 : run.z0;
      // (along the wall, across it) -> world, with height measured from the roof below.
      const point = (s, across, lift) => {
        const x = alongX ? start + s : mid + across, z = alongX ? mid + across : start + s;
        const onRoofX = alongX ? x : mid, onRoofZ = alongX ? mid : z;
        return [x, run.roofY(onRoofX, onRoofZ) + lift, z];
      };
      const bays = Math.max(1, Math.round(length / BAY)), step = (length - 0.2) / bays;
      const broken = rng() < 0.75 ? Math.floor(rng() * bays) : -1;
      for (let i = 0; i <= bays; i++) for (const side of [-1, 1]) {
        const s = 0.1 + i * step;
        const snapped = i === broken && side > 0;
        const height = snapped ? POST_H * (0.3 + rng() * 0.3) : POST_H;
        beam(point(s, side * HALF_FRAME, -0.1), point(s, side * HALF_FRAME, height), 0.06);
      }
      for (let i = 0; i < bays; i++) {
        const a = 0.1 + i * step, b = a + step;
        for (const side of [-1, 1]) {
          if (i === broken && side > 0) { // Fallen rail: one end still up, the other on the roof.
            beam(point(a, side * HALF_FRAME, POST_H), point(b, side * (HALF_FRAME + 0.25), 0.08), 0.05);
          } else beam(point(a, side * HALF_FRAME, POST_H), point(b, side * HALF_FRAME, POST_H), 0.05);
        }
        beam(point(a, -HALF_FRAME, POST_H), point(a, HALF_FRAME, POST_H), 0.045);
        if (i !== broken) beam(point(a, 0, POST_H + RIDGE_RISE), point(b, 0, POST_H + RIDGE_RISE), 0.045);
        beam(point(a, 0, POST_H), point(a, 0, POST_H + RIDGE_RISE), 0.035);
      }
      if (!size) continue;
      const count = Math.max(1, Math.round(length / SHINGLE_W));
      for (let i = 0; i < count; i++) for (const side of [-1, 1]) {
        const s = (i + 0.5) * length / count;
        const inBroken = broken >= 0 && s >= 0.1 + broken * step && s < 0.1 + (broken + 1) * step;
        if (rng() < (inBroken ? (side > 0 ? 0.92 : 0.5) : 0.14)) continue; // Missing shingle.
        const ridge = new THREE.Vector3(...point(s, 0, POST_H + RIDGE_RISE + 0.06));
        const eave = new THREE.Vector3(...point(s, side * HALF_EAVE, POST_H - EAVE_DROP));
        const x = eave.clone().sub(ridge), slopeLength = x.length();
        x.normalize();
        const z = new THREE.Vector3(...point(s + 0.1, 0, 0)).sub(new THREE.Vector3(...point(s - 0.1, 0, 0))).normalize();
        const y = new THREE.Vector3().crossVectors(z, x).normalize();
        if (y.y < 0) { y.negate(); z.negate(); }
        const slip = rng() < 0.08 ? 0.12 : 0; // A few have slid down.
        const matrix = new THREE.Matrix4().makeBasis(x, y, z)
          .setPosition(ridge.add(eave).multiplyScalar(0.5).addScaledVector(x, slip))
          .multiply(new THREE.Matrix4().makeScale(slopeLength / size.x, 1, SHINGLE_W * 1.6 / size.z));
        for (const part of parts) part.at.push(new THREE.Matrix4().multiplyMatrices(matrix, part.local));
      }
    }

    for (const { mesh, at } of parts) {
      if (!at.length) continue;
      const instances = new THREE.InstancedMesh(mesh.geometry, mesh.material, at.length);
      at.forEach((matrix, i) => instances.setMatrixAt(i, matrix));
      instances.name = 'RuinedFortShingles';
      instances.castShadow = true;
      instances.layers.mask = mesh.layers.mask;
      instances.layers.enable(1); // Same selective outline pass as house roofs.
      instances.userData.sharedShingle = true;
      root.InstancedMeshBounds?.tag(instances);
      group.add(instances);
    }
    return group;
  }

  root.RuinedFortCanopy = { build, POST_H };
})(window);
