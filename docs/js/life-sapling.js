// Life Sapling: a baby Root Totem two tiles long. Until a player comes near it is
// a single glowing seed in its trunk tile; then it grows the way needlegrain does
// (the foliage mesh rebuilt at rising growth): the leafy tree with its short
// bough, then three vines down from the bough, then the glowing wooden bowl swells
// in the vines' cradle and fills with Life Water. A grown sapling is a jug source
// (the same as a Root Totem basin) and a small respawn point. A grown sapling also
// has per-part player collision (trunk and bowl) and lifts short players' cameras. game.js calls
// init(); forts place one through js/ruined-fort-furnishing.js, and in ruins one
// grows beside each lit checkpoint flame (js/ruin-checkpoint-travel.js).
(function (root) {
  'use strict';

  const KEY = 'lifeSapling';
  const WAKE_TILES = 3.4;           // Activation radius outdoors (a fort room is its own trigger).
  const SAME_FLOOR = 1.4;           // Ruins stack floors; a sapling answers only its own.
  const SEED_SECONDS = 0.6, SPLIT_SECONDS = 0.25; // The seed pulses, then shrinks away as the trunk rises.
  const TREE_SECONDS = 0.7, VINE_SECONDS = 0.35, BOWL_SECONDS = 0.25;
  const TRUNK_Z = -0.5;             // Centre of the trunk tile; the bough hangs the bowl toward the other tile (+Z).
  const BOWL_RADIUS = 0.27, BOWL_DEPTH = 0.175;
  const RIM_Y = BOWL_DEPTH + 0.035; // The bowl's belly all but touches the floor.
  const TRUNK_HALF = 0.11, TRUNK_HEIGHT = 1;
  const BARK_COLOR = '#4a3424';
  const GROWTH_STEPS = 14;          // Distinct meshes the tree passes through while growing.
  const VINE_COLOR = '#3f5b2c';

  const instances = new Set();
  let deps = null;
  let active = null; // { instance, area, x, z, y }: where this player wakes up.

  const config = () => root.HOBUNJI_ROOT_TOTEM_CONFIG;
  const log = (message, level = 'info') => root.__farmLog?.('[life sapling] ' + message, level);
  const clamp01 = v => Math.max(0, Math.min(1, v));
  const smooth = v => { const t = clamp01(v); return t * t * (3 - 2 * t); };

  const glowColor = () => config()?.colors.liquid || '#7fe7c4'; // The Root Totem bottles' colour.

  let haloTexture = null; // One soft radial mask shared by every seed and bowl.
  function addHalo(parent, size) {
    const THREE = root.THREE;
    if (!THREE.Sprite || !root.document) return;
    if (!haloTexture) {
      const canvas = root.document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d'), gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(0.25, 'rgba(255,255,255,0.6)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 64, 64);
      haloTexture = new THREE.CanvasTexture(canvas);
    }
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTexture, color: glowColor(), opacity: 0.55,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.name = 'lifeSaplingHalo';
    halo.scale.set(size, size, 1);
    halo.raycast = () => {};
    parent.add(halo);
  }

  // The Root Totem bottles' own light. Added once the sapling is in the running
  // scene: the light registry forgets a light it finds outside one.
  function lightUp(instance) {
    if (instance.light !== undefined) return;
    markForSense(instance);
    const settings = config()?.bottle.light;
    instance.light = settings ? root.DeadzoneBillboard?.addConfiguredPointLight?.(instance.group, settings, 'lifeSaplingGlowLight') || null : null;
    if (instance.state === 'ready') lightBowl(instance);
    else instance.light?.position.set(0, 0.08, TRUNK_Z);
  }
  // A seed is only a few pixels from another room, so Sense Mode gets a bigger
  // stand-in: on no layer, hence never drawn otherwise. Added after furnishing,
  // so the outline passes never tag it.
  function markForSense(instance) {
    const THREE = root.THREE;
    if (instance.state !== 'dormant' || !THREE.SphereGeometry) return;
    const proxy = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), new THREE.MeshBasicMaterial({ color: glowColor() }));
    proxy.name = 'lifeSaplingSenseSeed';
    proxy.userData.noOutline = true;
    proxy.layers.mask = 0;
    proxy.position.set(0, 0.16, TRUNK_Z);
    instance.group.add(proxy);
    instance.senseProxy = proxy;
  }
  // Read by js/perception-mode.js.
  function senseTargets(scene) {
    return [...instances].filter(instance => topOf(instance.group) === scene).map(instance => instance.group);
  }
  function lightBowl(instance) {
    const at = instance.liquid?.position;
    if (at) instance.light?.position.set(at.x, at.y + 0.08, at.z);
  }

  function build() {
    const THREE = root.THREE;
    const group = new THREE.Group();
    group.name = 'lifeSapling';
    group.userData.furnitureKey = KEY;
    group.userData.lifeSapling = true;
    const seed = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), new THREE.MeshBasicMaterial({ color: glowColor(), transparent: true, depthWrite: false })); // No depth: the edge pass would ink it.
    seed.name = 'lifeSaplingSeed';
    seed.material.toneMapped = false;
    seed.userData.noOutline = true;
    seed.position.set(0, 0, TRUNK_Z); // Half sunk into the floor.
    addHalo(seed, 0.42);
    group.add(seed);
    const instance = { group, seed, state: 'dormant', time: 0, step: -1, vines: [], wood: [], bowl: null, liquid: null, disposed: false, options: {} };
    group.userData.lifeSaplingInstance = instance;
    // Interior and ruin teardown dispose every geometry they own; that ends this sapling too.
    seed.geometry.addEventListener('dispose', () => dispose(instance));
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
    group.children[0]?.geometry.dispose(); // The seed's dispose listener releases everything else.
    if (instance) dispose(instance);
  }

  function dispose(instance) {
    if (instance.disposed) return;
    instance.disposed = true;
    instances.delete(instance);
    if (active?.instance === instance) active = null;
    for (const mesh of [...instance.vines, ...instance.wood, instance.bowl, instance.liquid, instance.senseProxy, ...(instance.collision || [])]) mesh?.geometry.dispose();
    if (instance.placement) root.FurnitureTableSystem?.unregisterPlayerPlacement?.(instance.placement.area, instance.placement.id);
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
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.02, 5, false), material);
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
      color: glowColor(), materialTexture: 'carved_smooth.png', materialLighting: 'unlit', materialFillMode: 'never',
    }) || new THREE.MeshBasicMaterial({ color: glowColor() });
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
    addHalo(mesh, 0.95); // Shows once the bowl fills.
    return mesh;
  }

  // The tree's limbs at one growth value, barked like any other trunk.
  function limbs(growth01) {
    const meshes = [...root.FoliageGenerator.buildSaplingMesh('life', growth01).children];
    for (const mesh of meshes) {
      if (mesh.name === 'saplingLeaves') continue; // Keeps the canopy's own leaf PNG.
      root.NaturalSurfaceMaterials?.naturalizeMesh(mesh, 'trunks', 'cylindrical-stretch', { tint: BARK_COLOR, tintTreatment: 'body-sprite-tint' });
    }
    return meshes;
  }

  // Builds everything a grown sapling is made of, with the tree at zero growth.
  function sprout(instance) {
    try {
      const tip = root.FoliageGenerator.buildSaplingMesh('life').userData.saplingBranchTip.clone();
      tip.z += TRUNK_Z;
      const rimY = RIM_Y;
      instance.wood = limbs(0);
      instance.step = 0;
      for (const mesh of instance.wood) {
        mesh.position.z = TRUNK_Z;
        if (mesh.name !== 'saplingLeaves') mesh.layers.enable(1);
        mesh.visible = false; // Still a seed.
      }
      instance.vines = vineMeshes(tip, rimY);
      for (const mesh of instance.vines) mesh.visible = false;
      instance.bowl = bowlMesh();
      instance.bowl.position.set(tip.x, rimY, tip.z);
      instance.bowl.visible = false;
      instance.liquid = liquidMesh();
      instance.liquid.position.set(tip.x, rimY - 0.028, tip.z);
      instance.liquid.visible = false;
      instance.group.add(...instance.wood, ...instance.vines, instance.bowl, instance.liquid);
      instance.state = 'growing';
      addCollision(instance);
    } catch (error) {
      instance.state = 'failed';
      log('could not grow: ' + error.message, 'error');
      console.warn('[life sapling]', error);
    }
  }

  // Player collision is per part (js/player-furniture-collision.js): invisible
  // boxes, two crossed per round part, for the trunk and the bowl (whose box stops
  // under the water so a jug stream reaches it). The low roots
  // and vines stay walkable-over, like a tree's roots.
  function addCollision(instance) {
    const THREE = root.THREE, group = instance.group, bowl = instance.bowl.position;
    const material = new THREE.MeshBasicMaterial();
    const parts = [['trunk', 0, TRUNK_Z, TRUNK_HALF, TRUNK_HEIGHT], ['bowl', bowl.x, bowl.z, BOWL_RADIUS * 0.88, RIM_Y - 0.04]];
    instance.collision = parts.flatMap(([name, x, z, half, height]) => [0, Math.PI / 4].map((yaw, i) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(half * 2, height, half * 2), material);
      mesh.name = 'lifeSaplingCollision_' + name + i;
      mesh.position.set(x, height / 2, z);
      mesh.rotation.y = yaw;
      mesh.layers.mask = 0; // Never drawn or raycast.
      mesh.userData.noOutline = true;
      mesh.userData.authoredPart = { kind: 'box' };
      group.add(mesh);
      return mesh;
    }));
    group.userData.meshById = new Map(instance.collision.map(mesh => [mesh.name, mesh]));
    group.userData.preciseCover = true; // Shots and pours test the parts too, not the two-tile box.
    const furniture = root.FurnitureTableSystem;
    if (group.userData.furnitureRelationship) furniture?.refreshPlayerGeometry?.(group); // Forts register it as furniture.
    else if (furniture?.registerPlayerPlacement) { // Ruins place it on their own.
      const area = deps.getCurrentArea?.(), id = 'life_sapling_' + group.uuid;
      if (furniture.registerPlayerPlacement(area, { id, key: KEY }, group, { fw: 1, fd: 2 })) instance.placement = { area, id };
    }
  }

  // Swaps in the next size of each limb, keeping its mesh and material.
  function grow(instance, growth01) {
    const step = Math.round(clamp01(growth01) * GROWTH_STEPS);
    if (step === instance.step) return;
    instance.step = step;
    limbs(step / GROWTH_STEPS).forEach((next, i) => {
      instance.wood[i].geometry.dispose();
      instance.wood[i].geometry = next.geometry;
    });
  }

  function advance(instance, seconds) {
    instance.time += seconds;
    const time = instance.time - SEED_SECONDS; // Time since the seed split.
    const leaving = clamp01(time / SPLIT_SECONDS);
    instance.seed.visible = leaving < 1;
    if (instance.senseProxy) instance.senseProxy.visible = time <= 0; // The tree shows for itself.
    instance.seed.scale.setScalar((1 + 0.35 * Math.sin(clamp01(instance.time / SEED_SECONDS) * Math.PI * 2)) * Math.max(0.001, 1 - leaving));
    if (time <= 0) return;
    for (const mesh of [...instance.wood, ...instance.vines]) mesh.visible = true;
    grow(instance, smooth(time / TREE_SECONDS));
    // Vines only start once the tree is complete; the bowl waits for the vines.
    const vine = smooth((time - TREE_SECONDS) / VINE_SECONDS);
    for (const mesh of instance.vines) mesh.geometry.setDrawRange(0, Math.floor(mesh.geometry.index.count * vine / 30) * 30);
    const swell = smooth((time - TREE_SECONDS - VINE_SECONDS) / BOWL_SECONDS);
    instance.bowl.visible = swell > 0;
    instance.bowl.scale.setScalar(Math.max(0.001, swell));
    if (swell >= 1) ripen(instance);
  }

  function ripen(instance) {
    instance.state = 'ready';
    instance.liquid.visible = true;
    instance.liquid.userData.adventuringLiquidSource = 'lifeWater'; // Read by js/adventuring-jug-world.js.
    // Lets an aimed refill in past both of this piece's tiles: the bowl sits by
    // the trunk, so a refill from the far side crosses the other one.
    const origin = instance.group.getWorldPosition(new root.THREE.Vector3()), yaw = instance.group.rotation.y;
    const [own, other] = [-0.5, 0.5].map(z => ({ x: Math.floor(origin.x + Math.sin(yaw) * z), z: Math.floor(origin.z + Math.cos(yaw) * z) }));
    instance.liquid.userData.liquidBasinTile = { ...own, also: other };
    instance.liquid.userData.liquidAimRoot = instance.bowl; // Aiming anywhere on the bowl counts.
    instance.group.userData.cameraAssistPoint = instance.liquid.position; // Short players' cameras rise (js/furniture-table-system.js).
    lightBowl(instance); // The seed's light moves up into the bowl.
  }

  // Skips the growth animation (dev and tests).
  function finish(instance) {
    if (instance.state === 'growing') advance(instance, SEED_SECONDS + TREE_SECONDS + VINE_SECONDS + BOWL_SECONDS);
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
      lightUp(instance);
      if (instance.state === 'growing') advance(instance, seconds);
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
  root.LifeSapling = { KEY, init, build, place, remove, senseTargets, respawnPoint, tryRespawn,
    _test: { instances, tick, finish, sprout, step: advance, active: () => active, WAKE_TILES, SEED_SECONDS, TREE_SECONDS, VINE_SECONDS, BOWL_SECONDS } };
})(typeof window !== 'undefined' ? window : globalThis);
