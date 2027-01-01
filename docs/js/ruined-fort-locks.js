// The captain's chamber in a ruined fort is held shut by sliding wooden bars.
// Each lever elsewhere in the fort draws one bar back. js/ruined-forts.js owns
// which levers are pulled (it is saved with the fort); this draws the levers,
// ladders and roof hatches, and animates them. The bars are parts of the door
// itself (barredDoor, js/interior-door-tiles.js). Loaded before js/ruined-forts.js.
(function (root) {
  'use strict';

  const WALL = { n: [0, -1, 0], s: [0, 1, Math.PI], w: [-1, 0, Math.PI / 2], e: [1, 0, -Math.PI / 2] }; // dx, dz, yaw facing the room.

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

  // Bakes several finished fittings of one parent together: one mesh per material for the lot.
  function bakeTogether(THREE, parent, fittings) {
    if (fittings.length < 2) return null;
    const group = new THREE.Group();
    group.name = 'RuinedFortFittings';
    group.add(...fittings);
    parent.add(baked(group));
    return group;
  }

  const armAngle = t => 0.25 + 1.6 * t; // Up to down and forward, never back into the wall it is seated on.
  const floorArmAngle = t => -0.6 + 1.2 * t; // A free-standing lever throws from one side to the other.

  const ready = THREE => (materials ||= { wood: material(THREE), bronze: bronzeMaterial(THREE), pitch: material(THREE, 0x4a2f18) });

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
    const state = { id, arm, angle, t: pulled ? 1 : 0, pulled };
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
  // measured against the brickwork already standing behind its line: how far its
  // foot and head must move along `out` (away from the wall, negative is into it)
  // for the rails to rest on the masonry. `foot` and `top` are the world points it
  // starts from; `upright` keeps both ends moving together. With `near`, that line
  // already lies on the wall's face, and only brickwork within `near` of it is that
  // wall: a neighbouring wall, parapet or overhang must not carry the ladder off.
  const RAIL_REST = 0.045, LADDER_HALF_WIDTH = 0.24, PROBE_FROM = 1.2, MAX_PULL = 0.7;
  function ladderClearance(THREE, parent, foot, top, out, { upright = false, near = 0 } = {}) {
    parent.updateMatrixWorld?.(true);
    const bricks = [], samples = [];
    parent.traverse?.(o => { if (o.isInstancedMesh && o.name?.startsWith('Wall:')) bricks.push(o); });
    const ray = new THREE.Raycaster(), direction = new THREE.Vector3(-out.x, 0, -out.z), origin = new THREE.Vector3();
    const from = near || PROBE_FROM;
    ray.far = from + (near || MAX_PULL);
    const rise = top.y - foot.y, steps = Math.max(2, Math.ceil(rise / 0.2));
    for (let i = 0; i <= steps; i++) {
      const y = foot.y + 0.15 + (rise - 0.3) * i / steps, t = (y - foot.y) / rise; // Clear of the floor and the rim.
      for (const across of [-LADDER_HALF_WIDTH, 0, LADDER_HALF_WIDTH]) {
        ray.set(origin.set(foot.x + (top.x - foot.x) * t + out.x * from - out.z * across, y,
          foot.z + (top.z - foot.z) * t + out.z * from + out.x * across), direction);
        const hit = bricks.length ? ray.intersectObjects(bricks, false)[0] : null;
        if (hit) samples.push([t, from - hit.distance + RAIL_REST]);
      }
    }
    if (!samples.length) return { low: 0, high: 0 };
    let slope = 0; // Follows the batter of the wall.
    if (!upright && !near) {
      const meanT = samples.reduce((sum, v) => sum + v[0], 0) / samples.length, mean = samples.reduce((sum, v) => sum + v[1], 0) / samples.length;
      const spread = samples.reduce((sum, v) => sum + (v[0] - meanT) ** 2, 0);
      slope = spread ? samples.reduce((sum, v) => sum + (v[0] - meanT) * (v[1] - mean), 0) / spread : 0;
    }
    const low = samples.reduce((most, [t, need]) => Math.max(most, need - slope * t), -Infinity); // Rests on the proudest brick.
    return { low, high: low + slope };
  }

  function buildLadder(THREE, scene, { col, row, wall, floorY, height }) {
    ready(THREE);
    const [dx, dz, yaw] = WALL[wall], ladder = new THREE.Group();
    ladder.name = 'RuinedFortLadder';
    for (const x of [-0.24, 0.24]) ladder.add(box(THREE, materials.wood, 0.07, height, 0.07, x, height / 2, 0));
    for (let y = 0.22; y < height - 0.1; y += 0.27) ladder.add(box(THREE, materials.wood, 0.46, 0.05, 0.05, 0, y, 0));
    baked(ladder);
    const foot = { x: col + 0.5 + dx * 0.4, y: floorY, z: row + 0.5 + dz * 0.4 };
    const off = ladderClearance(THREE, scene, foot, { ...foot, y: floorY + height }, { x: -dx, z: -dz }, { upright: true }).low; // Indoor ladders stay upright.
    ladder.position.set(foot.x - dx * off, floorY, foot.z - dz * off);
    ladder.rotation.y = yaw;
    scene.add(ladder);
    return ladder;
  }

  // Wall torches: a light pool (furniture-light overlay), the campfire's own
  // flame, and a fire source a torch can be lit from.
  const torches = new Map(); // area -> [{ visual, light }]
  // How far into (dx, dz) a fitting's back has to sit to meet the masonry: rays
  // from the tile at points across it (and at `lifts` above and below), keeping
  // the deepest so no part of it hangs in the air. `proud` keeps the nearest
  // instead, for thin fittings that the standing-out bricks would swallow.
  // Falls back to the tile's edge.
  function wallSeat(THREE, parent, { x, y, z }, dx, dz, halfWidth, { proud = false, lifts = [0], steps = 1 } = {}) {
    const bricks = [];
    parent.updateMatrixWorld?.(true);
    parent.traverse?.(o => { if (o.isInstancedMesh && o.name?.startsWith('Wall:')) bricks.push(o); });
    let found = null;
    if (bricks.length) {
      const ray = new THREE.Raycaster(), direction = new THREE.Vector3(dx, 0, dz), origin = new THREE.Vector3();
      for (const lift of lifts) for (let i = -steps; i <= steps; i++) {
        const across = halfWidth * i / steps;
        ray.set(origin.set(x + Math.abs(dz) * across, y + lift, z + Math.abs(dx) * across), direction);
        ray.far = 1;
        const hit = ray.intersectObjects(bricks, false)[0];
        // A much nearer hit is a side wall met by a ray past the corner, not the wall behind.
        if (hit && (!proud || hit.distance > 0.25)) found = found === null ? hit.distance : (proud ? Math.min : Math.max)(found, hit.distance);
      }
    }
    return (found ?? 0.5) + (proud ? 0 : 0.02);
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

  // The axes of a ladder from `foot` to `top` against a wall facing `out`: `up`
  // its rails, `across` its rungs and `face` square to both, away from the wall.
  // The wall alone decides which way it faces: its line may lean any way at all,
  // sideways included, on a fort that has tipped.
  function ladderFrame(foot, top, out) {
    const rise = [top.x - foot.x, top.y - foot.y, top.z - foot.z], length = Math.hypot(...rise);
    const up = { x: rise[0] / length, y: rise[1] / length, z: rise[2] / length };
    const across = { x: up.y * out.z, y: up.z * out.x - up.x * out.z, z: -up.y * out.x }, wide = Math.hypot(across.x, across.y, across.z); // up x out
    across.x /= wide; across.y /= wide; across.z /= wide;
    return { up, across, face: { x: across.y * up.z - across.z * up.y, y: across.z * up.x - across.x * up.z, z: across.x * up.y - across.y * up.x } };
  }

  // A ladder leaning from `foot` to `top` (world points) against a wall facing
  // `out`, standing a little proud of the roof.
  function buildOuterLadder(THREE, parent, foot, top, out) {
    ready(THREE);
    const length = Math.hypot(top.x - foot.x, top.y - foot.y, top.z - foot.z) + 0.35;
    const axis = v => new THREE.Vector3(v.x, v.y, v.z), { up, across, face } = ladderFrame(foot, top, out);
    const ladder = new THREE.Group();
    ladder.name = 'RuinedFortOuterLadder';
    for (const x of [-0.24, 0.24]) ladder.add(box(THREE, materials.wood, 0.07, length, 0.07, x, length / 2, 0));
    for (let y = 0.22; y < length - 0.1; y += 0.27) ladder.add(box(THREE, materials.wood, 0.46, 0.05, 0.05, 0, y, 0));
    baked(ladder);
    ladder.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(axis(across), axis(up), axis(face)));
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

  // Forget the levers of a scene that is being rebuilt; with `prefix`, only
  // those whose id starts with it (one fort of several in a zone).
  function discard(area, prefix = '') { levers.set(area, (levers.get(area) || []).filter(lever => !String(lever.id).startsWith(prefix))); }

  function takePulled(id) { for (const list of levers.values()) for (const lever of list) if (lever.id === id) lever.pulled = true; } // Pulled by another co-op player.

  function tick(area, dt) {
    for (const torch of torches.get(area) || []) torch.visual?.update(Math.min(0.05, dt));
    for (const lever of levers.get(area) || []) {
      if (!lever.pulled || lever.t >= 1) continue;
      lever.t = Math.min(1, lever.t + dt / 0.35);
      lever.arm.rotation.x = lever.angle(lever.t);
    }
  }

  root.RuinedFortLocks = { buildLever, buildLadder, ladderFrame, buildOuterLadder, bakeTogether, buildTorches, ladderClearance, wallSeat, buildHatch, discard, takePulled, tick };
})(typeof window !== 'undefined' ? window : globalThis);
