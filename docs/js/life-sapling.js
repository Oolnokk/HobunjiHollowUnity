// Life Sapling: a shabby little root-totem offshoot that stays a nub in its tile
// until a player comes near, then grows with LiveRootGrowth. Order: the bare
// one-branch tree, then three vines down from the branch, then the wooden bowl
// swells in the vines' cradle and fills with Life Water. A grown sapling is a
// jug source (the same as a Root Totem basin) and a small respawn point. game.js
// calls init(); forts place one through js/ruined-fort-furnishing.js, and in
// ruins one grows beside each lit checkpoint flame (js/ruin-checkpoint-travel.js).
(function (root) {
  'use strict';

  const KEY = 'lifeSapling';
  const WAKE_TILES = 3.4;           // Activation radius outdoors (a fort room is its own trigger).
  const SAME_FLOOR = 1.4;           // Ruins stack floors; a sapling answers only its own.
  const TREE_SECONDS = 2.4, VINE_SECONDS = 1.3, BOWL_SECONDS = 0.8;
  const TRUNK_Z = -0.2;             // Trunk sits back so the branch and bowl stay over the tile.
  const BOWL_DROP = 0.46;           // Branch tip to bowl rim.
  const BOWL_RADIUS = 0.2, BOWL_DEPTH = 0.13;
  const BARK = { color: '#4a3424', texture: 'assets/textures/wibbly_surface.png' };
  const VINE_COLOR = '#3f5b2c';

  const instances = new Set();
  let deps = null;
  let active = null; // { instance, area, x, z, y }: where this player wakes up.

  const config = () => root.HOBUNJI_ROOT_TOTEM_CONFIG;
  const log = (message, level = 'info') => root.__farmLog?.('[life sapling] ' + message, level);
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const smooth = v => { const t = clamp01(v); return t * t * (3 - 2 * t); };

  function build() {
    const THREE = root.THREE;
    const group = new THREE.Group();
    group.name = 'lifeSapling';
    group.userData.furnitureKey = KEY;
    group.userData.lifeSapling = true;
    const nub = new THREE.Mesh(new THREE.SphereGeometry(0.09, 7, 5), new THREE.MeshBasicMaterial({ color: BARK.color }));
    nub.name = 'lifeSaplingNub';
    nub.scale.set(1, 0.45, 1);
    nub.position.set(0, 0.02, TRUNK_Z);
    nub.layers.enable(1);
    group.add(nub);
    const instance = { group, state: 'dormant', time: 0, growth: null, vines: [], wood: [], bowl: null, liquid: null, disposed: false, options: {} };
    group.userData.lifeSaplingInstance = instance;
    // Interior and ruin teardown dispose every geometry they own; that ends this sapling too.
    nub.geometry.addEventListener('dispose', () => dispose(instance));
    instances.add(instance);
    return group;
  }

  // A sapling placed outside the furniture system: options { getPosition, getY, isLive, attunes }.
  // attunes:false leaves respawning to the caller (ruin checkpoint flames).
  function place(options = {}) {
    const group = build();
    group.userData.lifeSaplingInstance.options = options;
    return group;
  }

  function remove(group) {
    group.parent?.remove(group);
    const instance = group.userData.lifeSaplingInstance;
    group.children[0]?.geometry.dispose(); // The nub's dispose listener releases everything else.
    if (instance) dispose(instance);
  }

  function dispose(instance) {
    if (instance.disposed) return;
    instance.disposed = true;
    instances.delete(instance);
    if (active?.instance === instance) active = null;
    instance.growth?.dispose();
    instance.tree?.traverse(mesh => { mesh.geometry?.dispose(); mesh.material?.dispose?.(); });
    for (const mesh of [...instance.vines, ...instance.wood, instance.bowl, instance.liquid]) mesh?.geometry.dispose();
  }

  function vineMeshes(tip, rimY) {
    const THREE = root.THREE;
    const material = new THREE.MeshBasicMaterial({ color: VINE_COLOR });
    return [0, 1, 2].map(i => {
      const angle = i * Math.PI * 2 / 3 + Math.PI / 6;
      const out = (r, y) => new THREE.Vector3(tip.x + Math.cos(angle) * r, y, tip.z + Math.sin(angle) * r);
      // Down from the branch, over the rim, then round under the belly.
      const curve = new THREE.CatmullRomCurve3([
        tip.clone(), out(BOWL_RADIUS * 0.55, (tip.y + rimY) * 0.5 - 0.02), out(BOWL_RADIUS * 1.04, rimY + 0.012),
        out(BOWL_RADIUS * 0.92, rimY - BOWL_DEPTH * 0.55), out(BOWL_RADIUS * 0.45, rimY - BOWL_DEPTH - 0.012),
        out(0.012, rimY - BOWL_DEPTH - 0.028),
      ]);
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.014, 5, false), material);
      root.NaturalSurfaceMaterials?.naturalizeMesh(mesh, 'vines', 'strand-stretch', { tint: VINE_COLOR, tintTreatment: 'body-sprite-tint' });
      mesh.name = 'lifeSaplingVine' + (i + 1);
      mesh.layers.enable(1);
      mesh.geometry.setDrawRange(0, 0);
      return mesh;
    });
  }

  function bowlMesh() {
    const THREE = root.THREE, R = BOWL_RADIUS, D = BOWL_DEPTH;
    // Outer wall up, over a thick lip, back down the inside; origin is the rim's centre.
    const profile = [[0.001, -D], [R * 0.5, -D * 0.93], [R * 0.85, -D * 0.6], [R, -D * 0.12], [R * 1.03, 0],
      [R * 0.9, 0.006], [R * 0.82, -D * 0.25], [R * 0.6, -D * 0.62], [0.001, -D * 0.72]]
      .map(([x, y]) => new THREE.Vector2(x, y));
    const material = root.ProceduralFurniture?.makePartMaterial?.({
      color: '#8b6540', materialTexture: 'carved_smooth.png', materialLighting: 'unlit', materialFillMode: 'never',
    }) || new THREE.MeshBasicMaterial({ color: '#8b6540' });
    const mesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 18), material);
    mesh.name = 'lifeSaplingBowl';
    mesh.layers.enable(1);
    return mesh;
  }

  function liquidMesh() {
    const THREE = root.THREE, color = config().colors.liquid;
    const geometry = new THREE.CircleGeometry(BOWL_RADIUS * 0.85, 20);
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.82, depthWrite: false, side: THREE.DoubleSide });
    material.toneMapped = false;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'lifeSaplingWater';
    mesh.userData.noOutline = true;
    return mesh;
  }

  // Builds everything a grown sapling is made of, all at zero growth.
  async function sprout(instance) {
    instance.state = 'building';
    try {
      const THREE = root.THREE;
      const tree = root.FoliageGenerator.buildSaplingMesh('life');
      for (const mesh of tree.children.slice(2)) { mesh.geometry.dispose(); tree.remove(mesh); } // The living roots weave the trunk and branch only.
      instance.tree = tree;
      const tip = tree.userData.saplingBranchTip.clone();
      tip.z += TRUNK_Z;
      const growth = await root.LiveRootGrowth.createAsync({
        THREE, target: tree, rootFinish: BARK, revealFloor: true,
        recipe: { seed: 'life-sapling', floorWidth: 0.62, floorDepth: 0.62, floorY: 0.012, branchCount: 5, duration: TREE_SECONDS,
          radius: 0.03, branchRadius: 0.028, strandLimit: 22, floorDensity: 0.45, targetDensity: 4, floorLength: 0.6, targetLength: 2.2,
          volumeFillDepth: 0.045, shapeInset: 0.004, curl: 0.45, knotDensity: 0.5, minRootRadius: 0.012, bend: 0.3 },
      });
      if (instance.disposed) { growth.dispose(); return; }
      growth.group.position.z = TRUNK_Z;
      const rimY = tip.y - BOWL_DROP;
      instance.growth = growth;
      // The finished wood: smooth limbs like any other tree's, grown over the woven roots.
      const wood = root.FoliageGenerator.buildSaplingMesh('life');
      instance.fork = wood.userData.saplingFork;
      instance.wood = [...wood.children];
      for (const mesh of instance.wood) {
        root.NaturalSurfaceMaterials?.naturalizeMesh(mesh, 'trunks', 'cylindrical-stretch', { tint: BARK.color, tintTreatment: 'body-sprite-tint' });
        mesh.position.z = TRUNK_Z;
        mesh.layers.enable(1);
        mesh.visible = false;
      }
      instance.vines = vineMeshes(tip, rimY);
      instance.bowl = bowlMesh();
      instance.bowl.position.set(tip.x, rimY, tip.z);
      instance.bowl.visible = false;
      instance.liquid = liquidMesh();
      instance.liquid.position.set(tip.x, rimY - 0.028, tip.z);
      instance.liquid.visible = false;
      instance.group.add(growth.group, ...instance.wood, ...instance.vines, instance.bowl, instance.liquid);
      instance.state = 'growing';
    } catch (error) {
      instance.state = 'failed';
      log('could not grow: ' + error.message, 'error');
      console.warn('[life sapling]', error);
    }
  }

  // Live roots weave up out of the tile, smooth wood swells over them, and the
  // loose strands draw back into the ground. t runs 0..1 over TREE_SECONDS.
  function weave(instance, t) {
    const span = (from, to) => smooth((t - from) / (to - from));
    // Each limb swells from where it sprouts (the branch from its fork), so it is
    // always a whole closed shape and never a half-drawn tube.
    instance.wood.forEach((mesh, part) => { // Trunk, branch, then the roots.
      const [from, to] = part === 0 ? [0.3, 0.7] : part === 1 ? [0.62, 0.85] : [0.25, 0.6];
      const size = span(from, to), fork = part === 1 ? instance.fork : null;
      mesh.visible = size > 0;
      mesh.scale.setScalar(Math.max(0.001, size));
      mesh.position.set((fork?.x || 0) * (1 - size), (fork?.y || 0) * (1 - size), TRUNK_Z + (fork?.z || 0) * (1 - size));
    });
    if (!instance.growth) return;
    if (t >= 1) { instance.growth.dispose(); instance.growth = null; return; }
    instance.growth.setProgress(t < 0.82 ? clamp01(t / 0.55) : clamp01((1 - t) / 0.18));
  }

  function advance(instance, seconds) {
    instance.time += seconds;
    weave(instance, instance.time / TREE_SECONDS);
    // Vines only start once the tree is complete; the bowl waits for the vines.
    const vine = smooth((instance.time - TREE_SECONDS) / VINE_SECONDS);
    for (const mesh of instance.vines) mesh.geometry.setDrawRange(0, Math.floor(mesh.geometry.index.count * vine / 30) * 30);
    const swell = smooth((instance.time - TREE_SECONDS - VINE_SECONDS) / BOWL_SECONDS);
    instance.bowl.visible = swell > 0;
    instance.bowl.scale.setScalar(Math.max(0.001, swell));
    if (swell >= 1) ripen(instance);
  }

  function ripen(instance) {
    instance.state = 'ready';
    instance.liquid.visible = true;
    instance.liquid.userData.adventuringLiquidSource = 'lifeWater'; // Read by js/adventuring-jug-world.js.
    const at = instance.liquid.getWorldPosition(new root.THREE.Vector3());
    instance.liquid.userData.liquidBasinTile = { x: Math.floor(at.x), z: Math.floor(at.z) }; // Lets an aimed refill in past this piece's own tile.
    const light = config().basin.light;
    root.DeadzoneBillboard?.addConfiguredPointLight?.(instance.liquid, { ...light, intensity: 0.6, distance: 1.5 }, 'lifeSaplingWaterLight');
  }

  // Skips the growth animation (dev and tests).
  function finish(instance) {
    if (instance.state === 'growing') advance(instance, TREE_SECONDS + VINE_SECONDS + BOWL_SECONDS);
  }

  function localPlayer() { return deps?.getPlayer?.() || null; }
  function topOf(object) { let node = object; while (node.parent) node = node.parent; return node; }
  function isLive(instance) {
    if (instance.options.isLive) return instance.options.isLive();
    return topOf(instance.group) === deps.getScene?.();
  }

  // World position of one player in the same units as the scene (1 = one tile).
  function positionOf(instance, actor) {
    if (actor === localPlayer() && instance.options.getPosition) {
      const at = instance.options.getPosition();
      return at && { x: at.x, z: at.z, y: instance.options.getY?.() };
    }
    return { x: actor.x / deps.tileSize, z: actor.y / deps.tileSize, y: undefined };
  }

  const scratch = { value: null };
  function tick(seconds) {
    if (!deps || !instances.size) return;
    const me = localPlayer(), area = deps.getCurrentArea?.();
    const players = root.ActorRegistry?.getPlayers?.() || [me];
    scratch.value ||= new root.THREE.Vector3();
    for (const instance of instances) {
      if (instance.state === 'failed' || !isLive(instance)) continue;
      if (instance.state === 'growing') advance(instance, seconds);
      if (instance.state === 'building') continue;
      const at = instance.group.getWorldPosition(scratch.value);
      // Indoors in a fort the whole room activates it; anywhere else, a radius.
      if (instance.site === undefined) instance.site = root.RuinedForts?.saplingSite?.(area, at.x, at.z) || null;
      const site = instance.site;
      const near = actor => {
        if (!actor || (actor !== me && root.ActorRegistry?.isElsewhere?.(actor, area))) return false;
        const p = positionOf(instance, actor);
        if (!p || (Number.isFinite(p.y) && Math.abs(p.y - at.y) > SAME_FLOOR)) return false;
        return site ? site.contains(p.x, p.z) : Math.hypot(p.x - at.x, p.z - at.z) <= WAKE_TILES;
      };
      if (instance.state === 'dormant' && players.some(near)) sprout(instance);
      if (instance.options.attunes !== false && active?.instance !== instance && near(me)) {
        const spot = site?.stand || positionOf(instance, me); // Beside it indoors; outdoors, where the player stood (known footing).
        active = { instance, area, x: spot.x, z: spot.z, y: at.y };
        deps.toast?.('The sapling remembers you.', true);
      }
    }
  }

  // The attuned wake-up point, only while its sapling is in the running scene.
  function respawnPoint(area) {
    if (!active || active.area !== area || !isLive(active.instance)) return null;
    return { x: active.x, z: active.z, y: active.y };
  }

  // Canonical game respawn, for forts. Ruins wake through js/ruin-checkpoint-travel.js.
  function tryRespawn() {
    const point = deps && respawnPoint(deps.getCurrentArea?.());
    if (!point) return false;
    const player = localPlayer();
    player.x = point.x * deps.tileSize;
    player.y = point.z * deps.tileSize;
    player.vx = 0; player.vy = 0;
    player.health = Math.round(player.maxHealth * 0.5);
    player.stamina = player.maxStamina;
    player.invulnUntil = performance.now() + 1000;
    deps.snapCamera?.();
    root.HobunjiSacredGround?.cleanseRentHealth?.(player);
    deps.toast?.('You awaken beside the Life Sapling...', false);
    return true;
  }

  function init(injected) {
    deps = injected;
    root.RuntimeFrameScheduler?.register('life-sapling', frame => tick(Math.min(0.1, (Number(frame?.deltaMs) || 0) / 1000)), {
      owner: 'life-sapling', description: 'Grows Life Saplings near players and attunes them.', when: () => instances.size > 0,
    });
  }

  root.ProceduralFurniture?.registerBuilder(KEY, build);
  root.LifeSapling = { KEY, init, build, place, remove, respawnPoint, tryRespawn,
    _test: { instances, tick, finish, sprout, step: advance, active: () => active, WAKE_TILES, TREE_SECONDS, VINE_SECONDS, BOWL_SECONDS } };
})(typeof window !== 'undefined' ? window : globalThis);
