// The captain's chamber in a ruined fort is held shut by sliding wooden bars.
// Each lever elsewhere in the fort draws one bar back. js/ruined-forts.js owns
// which levers are pulled (it is saved with the fort); this draws the bars,
// levers, ladders and roof hatches, and animates them. Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const SLIDE_S = 1.6, SLIDE_DIST = 1.35; // A drawn bar ends up wholly beside the doorway.
  const BAR_HEIGHTS = [0.95, 0.55, 0.2];  // Bar 1 is the top one.
  const WALL = { n: [0, -1, 0], s: [0, 1, Math.PI], w: [-1, 0, Math.PI / 2], e: [1, 0, -Math.PI / 2] }; // dx, dz, yaw facing the room.

  let bars = null;      // { mapId, pulled, list: [{ group, from, to, t }] }
  const levers = new Map(); // area -> [{ arm, t, pulled }]
  let materials = null;

  // One PNG stretched over each face of each timber (docs/architecture/visual-authoring.md).
  // Wood keeps the PNG's own colours; `color` is only for what is not wood.
  const WOOD_PNG = 'carved_smooth.png';
  function material(THREE, color = 0xffffff) {
    const mat = new THREE.MeshLambertMaterial({ color });
    new THREE.TextureLoader().load('assets/textures/' + WOOD_PNG, map => { mat.map = map; mat.needsUpdate = true; });
    return mat;
  }

  // Bronze fittings take the game's verdigris (METAL_DEFS in game.js).
  function bronzeMaterial(THREE) {
    const color = root.HobunjiMetalDefs?.tinBronze?.verdigrisHex || '#57B38B';
    return root.ProceduralFurniture?.makePartMaterial?.({ color, materialTexture: WOOD_PNG, materialFillEnabled: true, materialFillColor: color })
      || material(THREE, color);
  }

  function box(THREE, mat, w, h, d, x, y, z) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.name = 'RuinedFortTimber'; // A baked mesh is named after its parts; unnamed ones would pass for roof shingles.
    mesh.geometry.clearGroups(); // One material on all six faces; groups would keep baked() from merging it.
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }

  // Bakes a fitting whose timbers never move into one mesh per material: a fort's ladders and hatches alone
  // were 100 separate draws in every render pass.
  function baked(group) {
    root.HousePieceGen?.mergeStaticMeshes?.(group);
    return group;
  }

  const armAngle = t => 0.25 + 1.6 * t; // Up to down and forward, never back into the wall it is seated on.
  const floorArmAngle = t => -0.6 + 1.2 * t; // A free-standing lever throws from one side to the other.

  const ready = THREE => (materials ||= { wood: material(THREE), bronze: bronzeMaterial(THREE), pitch: material(THREE, 0x4a2f18) });

  // The captain's door at [col, row], barred from its south side. Bar i is
  // drawn back once pulled(i).
  function buildBars(THREE, scene, { mapId, door, count, floorAt, pulled }) {
    ready(THREE);
    const [c, r] = door, y = floorAt(c + 0.5, r + 0.5);
    bars = { mapId, pulled, list: [] };
    const frame = new THREE.Group();
    frame.name = 'RuinedFortBars';
    for (let i = 0; i < count; i++) {
      const bar = new THREE.Group(), side = i % 2 ? -1 : 1, height = y + BAR_HEIGHTS[i];
      bar.add(box(THREE, materials.wood, 1.3, 0.16, 0.12, 0, 0, 0));
      for (const x of [-0.45, 0.45]) bar.add(box(THREE, materials.bronze, 0.09, 0.19, 0.14, x, 0, 0));
      for (const x of [-0.62, 0.62]) frame.add(box(THREE, materials.wood, 0.12, 0.08, 0.2, c + 0.5 + x, height - 0.12, r + 1.08)); // Brackets it rests in.
      const from = c + 0.5, to = from + side * SLIDE_DIST, done = pulled(i);
      bar.position.set(done ? to : from, height, r + 1.12);
      frame.add(bar);
      bars.list.push({ group: bar, from, to, t: done ? 1 : 0 });
    }
    scene.add(frame);
  }

  // Is there masonry behind the whole height of a wall plate, not just a low parapet?
  function wallBacks(THREE, parent, { x, y, z }, dx, dz) {
    const bricks = [];
    parent.updateMatrixWorld?.(true);
    parent.traverse?.(o => { if (o.isInstancedMesh && o.name?.startsWith('Wall:')) bricks.push(o); });
    const ray = new THREE.Raycaster(), direction = new THREE.Vector3(dx, 0, dz), origin = new THREE.Vector3();
    ray.far = 0.9;
    return [0.38, 0.86].every(up => [-0.16, 0, 0.16].some(across => { // Any one ray per height: brick joints leave gaps.
      ray.set(origin.set(x + Math.abs(dz) * across, y + up, z + Math.abs(dx) * across), direction);
      return ray.intersectObjects(bricks, false).length > 0;
    }));
  }

  // A lever standing on tile [col, row], mounted on a plate on side `wall`, or
  // on a one-tile floor base where no wall stands tall enough to carry it.
  // pull() records it and returns how many bars are left, or null.
  function buildLever(THREE, scene, { area, id, col, row, wall, floorY, total, pulled, pull, slideFrom }) {
    ready(THREE);
    const [dx, dz, yaw] = WALL[wall], lever = new THREE.Group(), arm = new THREE.Group();
    const mounted = wallBacks(THREE, scene, { x: col + 0.5, y: floorY, z: row + 0.5 }, dx, dz);
    const angle = mounted ? armAngle : floorArmAngle;
    lever.name = 'RuinedFortLever';
    arm.add(box(THREE, materials.wood, 0.08, 0.46, 0.08, 0, 0.23, 0), box(THREE, materials.bronze, 0.14, 0.12, 0.14, 0, 0.5, 0));
    if (mounted) {
      lever.add(box(THREE, materials.wood, 0.36, 0.56, 0.1, 0, 0.62, 0.05)); // Wall plate.
      arm.position.set(0, 0.62, 0.13);
      const reach = wallSeat(THREE, scene, { x: col + 0.5, y: floorY + 0.62, z: row + 0.5 }, dx, dz, 0.16);
      lever.position.set(col + 0.5 + dx * reach, floorY, row + 0.5 + dz * reach);
    } else {
      lever.add(box(THREE, materials.wood, 0.8, 0.12, 0.8, 0, 0.06, 0)); // Floor base.
      for (const x of [-0.09, 0.09]) lever.add(box(THREE, materials.bronze, 0.05, 0.14, 0.42, x, 0.18, 0)); // Cheeks the arm swings between.
      arm.position.set(0, 0.14, 0);
      lever.position.set(col + 0.5, floorY, row + 0.5);
    }
    arm.rotation.x = angle(pulled ? 1 : 0);
    lever.add(arm);
    lever.rotation.y = yaw;
    scene.add(lever);
    const state = { arm, angle, t: pulled ? 1 : 0, pulled };
    if (!levers.has(area)) levers.set(area, []);
    levers.get(area).push(state);
    return {
      id, col, row, mesh: lever, type: 'fort_lever', label: 'Lever',
      getButtons: () => (state.pulled ? [] : [{ icon: '🕹️', label: 'Pull Lever', action: 'obj_fort_lever', allowed: true, style: 'primary', worldInteraction: true, promptRoot: lever }]),
      onAction(action) {
        if (action !== 'obj_fort_lever' || state.pulled) return { ok: false, message: 'The lever is already down.' };
        const left = pull();
        if (left === null) return { ok: false, message: 'The lever will not budge.' };
        state.pulled = true;
        const audio = root.RuinInteractionAudio;
        if (left > 0) audio?.progress?.(total - left, total); else audio?.puzzleComplete?.(lever);
        audio?.leverPull?.(lever, slideFrom);
        return { ok: true, message: left > 0 ? `Somewhere a bar grinds back. ${left} still hold the captain's door.` : "The last bar slides clear of the captain's door." };
      },
    };
  }

  // A plain ladder on tile [col, row] against side `wall`.
  // Brick faces stick out unevenly (battered walls, parapets), so a ladder is
  // measured against whatever instanced brickwork already stands along its line:
  // how far its foot and head must move along `out` (away from the wall) to
  // clear it. `foot` and `top` are the fixed-offset world points it starts from.
  const RAIL_CLEARANCE = 0.06, LADDER_HALF_WIDTH = 0.29, FURTHEST_BRICK = 0.55;
  function ladderClearance(THREE, parent, foot, top, out) {
    parent.updateMatrixWorld?.(true);
    const rise = top.y - foot.y, lean = (top.x - foot.x) * out.x + (top.z - foot.z) * out.z;
    const matrix = new THREE.Matrix4(), corner = new THREE.Vector3(), samples = [];
    parent.traverse?.(mesh => {
      if (!mesh.isInstancedMesh) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const { min, max } = mesh.geometry.boundingBox;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        matrix.premultiply(mesh.matrixWorld);
        let side0 = Infinity, side1 = -Infinity, y0 = Infinity, y1 = -Infinity, far = -Infinity;
        for (let n = 0; n < 8; n++) {
          corner.set(n & 1 ? max.x : min.x, n & 2 ? max.y : min.y, n & 4 ? max.z : min.z).applyMatrix4(matrix);
          const x = corner.x - foot.x, z = corner.z - foot.z, side = x * -out.z + z * out.x;
          side0 = Math.min(side0, side); side1 = Math.max(side1, side);
          y0 = Math.min(y0, corner.y); y1 = Math.max(y1, corner.y);
          far = Math.max(far, x * out.x + z * out.z);
        }
        if (side0 > LADDER_HALF_WIDTH || side1 < -LADDER_HALF_WIDTH) continue;
        const from = Math.max(y0, foot.y + 0.15), to = Math.min(y1, top.y + 0.3); // Not the floor underfoot.
        if (from >= to) continue;
        for (const y of [from, to]) {
          const t = (y - foot.y) / rise, need = far + RAIL_CLEARANCE - lean * t;
          if (need > 0 && need < FURTHEST_BRICK) samples.push([Math.min(1, t), need]);
        }
      }
    });
    let low = 0, high = 0;
    for (const [t, need] of samples) if (t < 0.5) low = Math.max(low, need); else high = Math.max(high, need);
    const short = samples.reduce((most, [t, need]) => Math.max(most, need - (low + (high - low) * t)), 0);
    return { low: low + short, high: high + short };
  }

  function buildLadder(THREE, scene, { col, row, wall, floorY, height }) {
    ready(THREE);
    const [dx, dz, yaw] = WALL[wall], ladder = new THREE.Group();
    ladder.name = 'RuinedFortLadder';
    for (const x of [-0.24, 0.24]) ladder.add(box(THREE, materials.wood, 0.07, height, 0.07, x, height / 2, 0));
    for (let y = 0.22; y < height - 0.1; y += 0.27) ladder.add(box(THREE, materials.wood, 0.46, 0.05, 0.05, 0, y, 0));
    baked(ladder);
    const foot = { x: col + 0.5 + dx * 0.4, y: floorY, z: row + 0.5 + dz * 0.4 };
    const clear = ladderClearance(THREE, scene, foot, { ...foot, y: floorY + height }, { x: -dx, z: -dz });
    const off = Math.max(clear.low, clear.high); // Indoor ladders stay upright.
    ladder.position.set(foot.x - dx * off, floorY, foot.z - dz * off);
    ladder.rotation.y = yaw;
    scene.add(ladder);
    return ladder;
  }

  // Wall torches: a light pool (furniture-light overlay), the campfire's own
  // flame, and a fire source a torch can be lit from.
  const torches = new Map(); // area -> [{ visual, light }]
  // How far into (dx, dz) a fitting's back has to sit to meet the masonry: rays
  // from the tile at three points across it, keeping the deepest so no part of
  // it hangs in the air. Falls back to the tile's edge.
  function wallSeat(THREE, parent, { x, y, z }, dx, dz, halfWidth) {
    const bricks = [];
    parent.updateMatrixWorld?.(true);
    parent.traverse?.(o => { if (o.isInstancedMesh && o.name?.startsWith('Wall:')) bricks.push(o); });
    let deepest = null;
    if (bricks.length) {
      const ray = new THREE.Raycaster(), direction = new THREE.Vector3(dx, 0, dz), origin = new THREE.Vector3();
      for (const across of [-halfWidth, 0, halfWidth]) {
        ray.set(origin.set(x + Math.abs(dz) * across, y, z + Math.abs(dx) * across), direction);
        ray.far = 1;
        const hit = ray.intersectObjects(bricks, false)[0];
        if (hit) deepest = Math.max(deepest ?? 0, hit.distance);
      }
    }
    return (deepest ?? 0.5) + 0.02;
  }

  function buildTorches(THREE, scene, area, spots) {
    ready(THREE);
    for (const old of torches.get(area) || []) old.visual?.dispose();
    torches.set(area, spots.map(({ col, row, wall, floorY }) => {
      const [dx, dz, yaw] = WALL[wall], group = new THREE.Group();
      group.name = 'RuinedFortWallTorch';
      const reach = wallSeat(THREE, scene, { x: col + 0.5, y: floorY + 1.22, z: row + 0.5 }, dx, dz, 0.06);
      group.position.set(col + 0.5 + dx * reach, floorY, row + 0.5 + dz * reach);
      group.rotation.y = yaw; // Local +z faces into the room.
      group.add(box(THREE, materials.bronze, 0.14, 0.2, 0.04, 0, 1.22, 0.01));
      group.add(box(THREE, materials.bronze, 0.05, 0.05, 0.16, 0, 1.2, 0.09));
      const stick = box(THREE, materials.wood, 0.07, 0.46, 0.07, 0, 1.28, 0.18);
      stick.rotation.x = 0.22;
      group.add(stick, box(THREE, materials.pitch, 0.11, 0.1, 0.11, 0, 1.5, 0.23));
      const anchor = new THREE.Group();
      anchor.name = 'RuinedFortTorchFire';
      anchor.position.set(0, 1.55, 0.23);
      anchor.userData.fireHazard = true;
      group.userData.wallTorchFireAnchor = anchor; // js/adventuring-tools.js lights a torch from it.
      const light = new THREE.PointLight(0xff9a45, 0.4, 2.6); // Small pools: the room stays dim between them.
      light.position.set(0, 1.6, 0.35);
      light.userData.furnitureLightMask = true;
      root.FurnitureLightRegistry?.register(light);
      group.add(anchor, light);
      scene.add(group);
      return { visual: root.PersistentGroundFire?.attachCampfireFlame?.(anchor, { scale: 0.7, rateScale: 0.45 }) };
    }));
  }

  // A ladder leaning from `foot` to `top` (world points), standing a little proud of the roof.
  function buildOuterLadder(THREE, parent, foot, top) {
    ready(THREE);
    const run = new THREE.Vector3(top.x - foot.x, top.y - foot.y, top.z - foot.z), length = run.length() + 0.35;
    const up = run.clone().normalize();
    const flat = Math.hypot(run.x, run.z) > 1e-4 ? new THREE.Vector3(-run.z, 0, run.x).normalize() : new THREE.Vector3(1, 0, 0);
    const ladder = new THREE.Group();
    ladder.name = 'RuinedFortOuterLadder';
    for (const x of [-0.24, 0.24]) ladder.add(box(THREE, materials.wood, 0.07, length, 0.07, x, length / 2, 0));
    for (let y = 0.22; y < length - 0.1; y += 0.27) ladder.add(box(THREE, materials.wood, 0.46, 0.05, 0.05, 0, y, 0));
    baked(ladder);
    ladder.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(flat, up, new THREE.Vector3().crossVectors(flat, up)));
    ladder.position.set(foot.x, foot.y, foot.z);
    parent.add(ladder);
    return ladder;
  }

  // The trapdoor on a roof that the ladder comes up through.
  function buildHatch(THREE, scene, x, y, z) {
    ready(THREE);
    const hatch = new THREE.Group();
    hatch.name = 'RuinedFortHatch';
    hatch.add(box(THREE, materials.wood, 0.72, 0.05, 0.72, 0, 0.03, 0));
    for (const dx of [-0.2, 0, 0.2]) hatch.add(box(THREE, materials.wood, 0.17, 0.05, 0.62, dx, 0.06, 0));
    hatch.add(box(THREE, materials.bronze, 0.16, 0.04, 0.05, 0, 0.1, 0.22));
    baked(hatch);
    hatch.position.set(x, y, z);
    scene.add(hatch);
    return hatch;
  }

  // Forget the levers of a scene that is being rebuilt.
  function discard(area) { levers.delete(area); }

  function tick(area, dt) {
    for (const torch of torches.get(area) || []) torch.visual?.update(Math.min(0.05, dt));
    if (bars?.mapId === area) bars.list.forEach((bar, i) => {
      if (bar.t >= 1 || !bars.pulled(i)) return; // Also catches levers pulled out on the roof.
      bar.t = Math.min(1, bar.t + dt / SLIDE_S);
      bar.group.position.x = bar.from + (bar.to - bar.from) * bar.t * bar.t * (3 - 2 * bar.t);
    });
    for (const lever of levers.get(area) || []) {
      if (!lever.pulled || lever.t >= 1) continue;
      lever.t = Math.min(1, lever.t + dt / 0.35);
      lever.arm.rotation.x = lever.angle(lever.t);
    }
  }

  root.RuinedFortLocks = { buildBars, buildLever, buildLadder, buildOuterLadder, buildTorches, ladderClearance, wallSeat, buildHatch, discard, tick };
})(typeof window !== 'undefined' ? window : globalThis);
