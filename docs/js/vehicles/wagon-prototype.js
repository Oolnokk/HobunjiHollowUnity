// Phase 0 driving-feel prototype (docs/architecture/vehicles-wagon.md): a dev-only box wagon to tune handling with
// before any art, hitching or saving exists. Not persisted. Spawn from Settings (developer rows) on any outdoor map.
(() => {
  'use strict';
  let deps = null;
  let rig = null;        // { area, sim, group, parts } while a wagon exists
  let seat = null;       // index into def.seats while the local player is aboard
  let draftKey = 'uumkaoii';
  let ui = null;
  let stickLatch = 0;    // -1 pushed back, 1 pushed forward, 0 centred: one gait change per push
  let heldBack = 0;
  let rebase = false;
  let animPhase = 0;      // wagon rattle
  let fovKick = 0;
  let lastHud = '';
  const debug = { spawnedIn: null, lastRefusal: null };

  const defs = () => window.VehicleDefs;
  const def = () => defs().wagon;
  const riding = () => seat !== null && !!rig;
  const driving = () => riding() && def().seats[seat].drives === true;
  const DRIVER_VIEW_YAW = -0.55; // Three-quarter start: dead astern the side-on animal sprite is edge-on and hidden.
  const GAIT_NAMES = { '-1': 'Reverse', 0: 'Halt', 1: 'Walk', 2: 'Trot', 3: 'Canter' };

  // ── World queries ────────────────────────────────────────────────
  function tileType(x, z) {
    return deps.getActiveGrid()?.[Math.floor(z)]?.[Math.floor(x)]?.type;
  }
  function blocked(x, z, r, fromX, fromZ) {
    const T = deps.TILE;
    if (!deps.canOccupyAt(x * T, z * T, r * T)) return true;
    const type = tileType(x, z);
    const y = deps.surfaceY(x, z);
    // Open water and trenches stop wheels unless something (a bridge deck) holds them above the bed.
    if (deps.isDeepTile(type) && y < deps.surfaceY(fromX, fromZ) - 0.05) return true;
    const stride = Math.hypot(x - fromX, z - fromZ);
    return Math.abs(y - deps.surfaceY(fromX, fromZ)) > def().maxStep + stride; // Cliffs stop it, ramps do not.
  }
  const env = { blocked, onRoad: (x, z) => deps.isRoadTile(tileType(x, z)) };

  // ── Model ────────────────────────────────────────────────────────
  // Built from furniture parts (ProceduralFurniture.buildPartMesh): every face is flat, so each gets one inked PNG
  // stretched to fit and no generated outline (visual-authoring.md rule 2). Built along +X = forward.
  const WOOD = 0x8a5a32, DARK_WOOD = 0x6e4526, BENCH = 0xa06d3e, WHEEL = 0x6b4a2e, CLOTH = 0xcbb489;

  function part(parent, name, [x, y, z], [sx, sy, sz], color, texture = 'log.png', rz = 0) {
    const mesh = window.ProceduralFurniture.buildPartMesh({
      id: name, name, kind: 'box', color, transform: { x, y, z, rx: 0, ry: 0, rz, sx, sy, sz },
      materialTexture: texture, materialUvMapping: 'connected-surface-stretch', materialUvMaxPatchWorldSize: 1.2,
      materialFillEnabled: true, materialFillColor: '#' + color.toString(16).padStart(6, '0'),
    }, color);
    parent.add(mesh);
    return mesh;
  }

  // A faceted wheel in the X/Y plane: flat rim segments, two crossed spokes and a hub.
  function buildWheel(radius) {
    const wheel = new THREE.Group(), segments = 10;
    const chord = 2 * radius * Math.tan(Math.PI / segments);
    for (let i = 0; i < segments; i++) {
      const at = i / segments * Math.PI * 2;
      part(wheel, `rim${i}`, [Math.cos(at) * radius, Math.sin(at) * radius, 0], [chord, 0.1, 0.12], WHEEL, 'log.png', at * 180 / Math.PI + 90);
    }
    for (const deg of [0, 90]) part(wheel, `spoke${deg}`, [0, 0, 0], [radius * 2 - 0.06, 0.08, 0.07], DARK_WOOD, 'log.png', deg);
    part(wheel, 'hub', [0, 0, 0], [0.18, 0.18, 0.17], WHEEL);
    return wheel;
  }

  function buildModel() {
    const group = new THREE.Group();
    group.name = 'wagonPrototype';
    const wagon = new THREE.Group();
    group.add(wagon);
    const L = def().hitchToAxle;
    // Wagon group origin is the axle.
    part(wagon, 'bed', [0, 0.55, 0], [2.0, 0.14, 1.25], WOOD);
    part(wagon, 'sideRight', [0, 0.79, 0.62], [2.0, 0.34, 0.1], DARK_WOOD);
    part(wagon, 'sideLeft', [0, 0.79, -0.62], [2.0, 0.34, 0.1], DARK_WOOD);
    part(wagon, 'tailboard', [-0.96, 0.79, 0], [0.1, 0.34, 1.14], DARK_WOOD);
    part(wagon, 'bench', [0.75, 0.74, 0], [0.36, 0.24, 1.14], BENCH);
    part(wagon, 'cushion', [0.75, 0.89, 0], [0.34, 0.06, 1.0], CLOTH, 'canvas.png');
    part(wagon, 'crate', [-0.7, 0.8, 0], [0.42, 0.36, 0.42], 0xb8914f, 'crate_side.png');
    part(wagon, 'drawbar', [(1.0 + L) / 2, 0.55, 0], [L - 1.0, 0.1, 0.16], DARK_WOOD); // Fixed to the wagon; ends at the hinge.
    part(wagon, 'hingePin', [L, 0.6, 0], [0.12, 0.22, 0.12], WHEEL);
    part(wagon, 'axle', [-0.15, 0.45, 0], [0.1, 0.1, 1.5], WHEEL);
    const wheels = [0.76, -0.76].map(z => {
      const wheel = buildWheel(0.42);
      wheel.position.set(-0.15, 0.47, z);
      wagon.add(wheel);
      return wheel;
    });
    group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { group, wagon, wheels };
  }

  // Shafts and their crossbar hinge at the hitch and point at the animal, so they turn with it rather than the wagon.
  const SHAFT_SPREAD = 0.62; // Half the gap between the shafts: room for the animal between them.
  function buildShafts(length) {
    const shafts = new THREE.Group();
    shafts.name = 'wagonShafts';
    part(shafts, 'crossbar', [0, 0, 0], [0.1, 0.09, SHAFT_SPREAD * 2 + 0.09], DARK_WOOD);
    for (const z of [SHAFT_SPREAD, -SHAFT_SPREAD]) part(shafts, 'shaft', [length / 2, 0, z], [length, 0.09, 0.09], DARK_WOOD);
    shafts.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return shafts;
  }
  function releaseShafts() {
    if (!rig?.shafts) return;
    rig.group.remove(rig.shafts);
    rig.shafts.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    rig.shafts = null;
  }
  // Rebuilt with each animal, since shaft length follows how far ahead it stands.
  function fitShafts() {
    releaseShafts();
    rig.shafts = buildShafts((rig.animal?.wagonLead || def().hitchToAnimal) + 0.15);
    rig.group.add(rig.shafts);
  }
  function poseShafts(lift) {
    const { sim, shafts, animal } = rig;
    if (!shafts) return;
    const lead = animal?.wagonLead || def().hitchToAnimal;
    const y = deps.surfaceY(sim.x, sim.z);
    const tip = deps.surfaceY(sim.x + Math.cos(sim.heading) * lead, sim.z + Math.sin(sim.heading) * lead);
    shafts.position.set(sim.x, y + 0.6 + lift, sim.z);
    shafts.rotation.set(0, -sim.heading, Math.atan2(tip - y, lead), 'YXZ');
  }

  // ── Drift dust and skid marks ────────────────────────────────────
  // Small fixed pools reused in turn; flat/soft marks only, so no outlines.
  function buildSkidFx() {
    const root = new THREE.Group();
    const markGeo = new THREE.PlaneGeometry(0.34, 0.11).rotateX(-Math.PI / 2);
    const puffGeo = new THREE.SphereGeometry(0.16, 6, 4);
    const make = (geo, color, count) => Array.from({ length: count }, () => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false }));
      mesh.visible = false;
      root.add(mesh);
      return { mesh, life: 0 };
    });
    return { root, marks: make(markGeo, 0x2a2018, 90), puffs: make(puffGeo, 0xb7a184, 28), mark: 0, puff: 0, since: 0 };
  }
  function updateSkidFx(dt) {
    const fx = rig.fx, sim = rig.sim;
    fx.since += dt;
    if (sim.drifting && fx.since > 0.035) {
      fx.since = 0;
      const a = axle(sim), h = sim.wagonHeading;
      for (const side of [0.76, -0.76]) {
        const x = a.x - Math.sin(h) * side, z = a.z + Math.cos(h) * side, y = deps.surfaceY(x, z);
        const mark = fx.marks[fx.mark++ % fx.marks.length];
        mark.life = 2.4; mark.mesh.visible = true;
        mark.mesh.position.set(x, y + 0.02, z);
        mark.mesh.rotation.y = -sim.heading;
        const puff = fx.puffs[fx.puff++ % fx.puffs.length];
        puff.life = 0.5; puff.mesh.visible = true;
        puff.mesh.position.set(x + (Math.random() - 0.5) * 0.2, y + 0.12, z + (Math.random() - 0.5) * 0.2);
      }
    }
    for (const mark of fx.marks) {
      if (mark.life <= 0) continue;
      mark.life -= dt;
      mark.mesh.material.opacity = Math.min(0.55, mark.life * 0.4);
      mark.mesh.visible = mark.life > 0;
    }
    for (const puff of fx.puffs) {
      if (puff.life <= 0) continue;
      puff.life -= dt;
      puff.mesh.position.y += dt * 0.5;
      puff.mesh.scale.setScalar(1 + (0.5 - puff.life) * 2.4);
      puff.mesh.material.opacity = Math.max(0, puff.life);
      puff.mesh.visible = puff.life > 0;
    }
  }
  function releaseSkidFx() {
    rig.scene.remove(rig.fx.root);
    const geos = new Set();
    rig.fx.root.traverse(o => { if (o.isMesh) { geos.add(o.geometry); o.material.dispose(); } });
    for (const geo of geos) geo.dispose();
  }

  // ── Draft animal ─────────────────────────────────────────────────
  // An ordinary creature (real sprites, coat genotype, run frames) that no AI or combat collection owns; the
  // wagon simulation is the only thing that moves it.
  function makeAnimal(sim) {
    const genotype = deps.makeGenotype(draftKey);
    if (genotype) genotype.sizeClass = 'large';
    const x = (sim.x + Math.cos(sim.heading) * def().hitchToAnimal) * deps.TILE;
    const y = (sim.z + Math.sin(sim.heading) * def().hitchToAnimal) * deps.TILE;
    const animal = deps.makeCreatureEntity(draftKey, x, y, { genotype, state: 'idle', stableRole: 'mount', homeX: x, homeY: y });
    if (!animal) return null;
    animal.surfaceYOverride = () => deps.surfaceY(animal.x / deps.TILE, animal.y / deps.TILE);
    animal.groupRot = -sim.heading + Math.PI / 2;
    // Stand each species so its rump meets the shafts, whatever the width of its sprite.
    animal.wagonLead = Math.max(0.7, (animal.visualModelWidth || 2) * 0.42);
    animal.x = (sim.x + Math.cos(sim.heading) * animal.wagonLead) * deps.TILE;
    animal.y = (sim.z + Math.sin(sim.heading) * animal.wagonLead) * deps.TILE;
    return animal;
  }

  function releaseAnimal() {
    if (!rig?.animal) return;
    deps.despawnCreature(rig.animal);
    rig.animal = null;
  }

  function poseAnimal(dt) {
    const { sim, animal } = rig;
    if (!animal) return;
    animal.x = (sim.x + Math.cos(sim.heading) * animal.wagonLead) * deps.TILE;
    animal.y = (sim.z + Math.sin(sim.heading) * animal.wagonLead) * deps.TILE;
    deps.updateCreatureAnimFrame(animal, dt, Math.abs(sim.speed) > 0.1);
    deps.updateCreatureMesh(animal, dt, sim.heading);
    // The hitch is rigid: skip the renderer's usual catch-up easing, which would trail the shafts at speed.
    const at = animal.avatarRef?.group?.position;
    if (at) {
      at.x = animal.x / deps.TILE; at.z = animal.y / deps.TILE;
      animal.groundShadow?.position.set(at.x, animal.groundShadow.position.y, at.z);
    }
    if (animal._ringHud) animal._ringHud.visible = false;
  }

  function axle(sim) {
    return { x: sim.x - Math.cos(sim.wagonHeading) * def().hitchToAxle, z: sim.z - Math.sin(sim.wagonHeading) * def().hitchToAxle };
  }

  function pose(dt) {
    if (!rig) return;
    const { sim, parts } = rig;
    const a = axle(sim);
    const ay = deps.surfaceY(a.x, a.z), frontY = deps.surfaceY(sim.x, sim.z);
    const rough = sim.onRoad ? 0.006 : 0.022;
    animPhase += Math.abs(sim.speed) * dt * 4.2;
    const moving = Math.min(1, Math.abs(sim.speed) / 2);
    const rattle = Math.sin(animPhase * 2.3) * rough * moving;
    const jolt = sim.bump > 0 ? Math.sin(sim.bump * 55) * sim.bump * 0.22 : 0;
    parts.wagon.position.set(a.x, ay + rattle + Math.abs(jolt) * 0.3, a.z);
    const lean = sim.sliding ? (sim.wagonHeading - sim.heading) : 0; // Body rolls outward as the rear kicks out.
    parts.wagon.rotation.set(jolt * 0.25 - Math.atan2(Math.sin(lean), Math.cos(lean)) * 0.14, -sim.wagonHeading, Math.atan2(frontY - ay, def().hitchToAxle), 'YXZ');
    const roll = sim.speed * dt / 0.45;
    for (const wheel of parts.wheels) wheel.rotation.z -= roll;
    poseShafts(parts.wagon.position.y - ay);
    updateSkidFx(dt);
    poseAnimal(dt);
  }

  // ── Spawn / board / leave ────────────────────────────────────────
  function refuse(message) { debug.lastRefusal = message; deps.showToast(message, false); return false; }
  function canSpawnHere() { return deps.isOutdoorArea(deps.getCurrentArea()); }

  function fits(x, z, heading, fromX, fromZ) {
    return window.WagonSim.circles(def(), x, z, heading, heading).every(c => !blocked(c.x, c.z, c.r, fromX ?? c.x, fromZ ?? c.z));
  }
  // Clear straight distance ahead of a pose, up to `limit` tiles.
  function openRun(x, z, heading, limit = 10) {
    let run = 0;
    while (run < limit) {
      const next = run + 0.5;
      const nx = x + Math.cos(heading) * next, nz = z + Math.sin(heading) * next;
      if (!fits(nx, nz, heading, x + Math.cos(heading) * run, z + Math.sin(heading) * run)) break;
      run = next;
    }
    return run;
  }
  // Nearby spot where the whole wagon fits, favouring room to drive off and road underfoot.
  function findSpawn() {
    const T = deps.TILE, px = deps.player.x / T, pz = deps.player.y / T;
    const facing = deps.cameraFacingAngleRad();
    let best = null;
    for (const dist of [2.6, 3.5, 4.5, 6, 8]) {
      for (let turn = 0; turn < 8; turn++) {
        const bearing = facing + turn * Math.PI / 4;
        const x = px + Math.cos(bearing) * dist, z = pz + Math.sin(bearing) * dist;
        for (let spin = 0; spin < 8; spin++) {
          const heading = facing + spin * Math.PI / 4;
          const clearOfPlayer = window.WagonSim.circles(def(), x, z, heading, heading)
            .every(c => Math.hypot(c.x - px, c.z - pz) > c.r + 0.3);
          if (!clearOfPlayer || !fits(x, z, heading)) continue;
          const score = openRun(x, z, heading) + (env.onRoad(x, z) ? 4 : 0) - dist * 0.5 - (spin ? 0.1 : 0);
          if (!best || score > best.score) best = { x, z, heading, score };
        }
      }
    }
    return best;
  }

  function spawn(at) {
    remove();
    if (!canSpawnHere()) return refuse('The wagon needs an outdoor map.');
    const place = at || findSpawn();
    if (!place) return refuse('Not enough room for the wagon here.');
    const scene = deps.getActiveScene();
    const model = buildModel();
    scene.add(model.group);
    rig = {
      area: deps.getCurrentArea(), scene, group: model.group, parts: model,
      fx: buildSkidFx(),
      sim: window.WagonSim.create(place.x, place.z, place.heading, def(), defs().drafts[draftKey]),
    };
    debug.spawnedIn = rig.area;
    scene.add(rig.fx.root);
    rig.animal = makeAnimal(rig.sim);
    fitShafts();
    pose(0);
    deps.showToast('Wagon ready. Walk up and tap Board (V / D-pad down).', true);
    return true;
  }

  function remove() {
    if (riding()) leave();
    if (rig) {
      releaseAnimal();
      releaseShafts();
      releaseSkidFx();
      rig.scene.remove(rig.group);
      rig.group.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
      rig = null;
    }
    refreshHud();
  }

  function nearWagon() {
    if (!rig || rig.area !== deps.getCurrentArea()) return false;
    const x = deps.player.x / deps.TILE, z = deps.player.y / deps.TILE;
    return window.WagonSim.circles(def(), rig.sim.x, rig.sim.z, rig.sim.heading, rig.sim.wagonHeading)
      .some(c => Math.hypot(c.x - x, c.z - z) < c.r + 1.0);
  }

  function board() {
    if (riding() || !nearWagon()) return false;
    if (window.Mounts?.rideState && window.Mounts.rideState !== 'none') return refuse('Dismount first.');
    seat = 0;
    stickLatch = 0; heldBack = 0;
    rebase = true;
    deps.faceCameraAlong(rig.sim.heading + DRIVER_VIEW_YAW);
    placeRider();
    refreshHud();
    return true;
  }

  function leave() {
    if (!riding()) return false;
    const T = deps.TILE, a = axle(rig.sim), h = rig.sim.wagonHeading;
    const side = def().seats[seat].right < 0 ? -1 : 1;
    let spot = null;
    for (const [s, dist] of [[side, 1.5], [-side, 1.5], [side, 2.2], [-side, 2.2]]) {
      const x = a.x + Math.cos(h + Math.PI / 2) * s * dist, z = a.z + Math.sin(h + Math.PI / 2) * s * dist;
      if (!blocked(x, z, 0.3, a.x, a.z)) { spot = { x, z }; break; }
    }
    if (!spot && rig.area === deps.getCurrentArea()) return refuse('No room to get down.');
    seat = null;
    deps.player.vx = 0; deps.player.vy = 0;
    if (spot && rig.area === deps.getCurrentArea()) { deps.player.x = spot.x * T; deps.player.y = spot.z * T; }
    refreshHud();
    return true;
  }

  // Board / leave share the mount button. Returns true when the wagon took the press.
  function handleToggleMount() {
    if (riding()) { leave(); return true; }
    return nearWagon() ? (board(), true) : false;
  }

  function nextSeat() { if (riding()) { seat = (seat + 1) % def().seats.length; placeRider(); refreshHud(); } }
  function nextDraft() {
    const keys = Object.keys(defs().drafts);
    draftKey = keys[(keys.indexOf(draftKey) + 1) % keys.length];
    if (rig) {
      rig.sim.draft = defs().drafts[draftKey];
      releaseAnimal();
      rig.animal = makeAnimal(rig.sim);
      fitShafts();
      pose(0);
    }
    refreshHud();
  }

  function seatWorld() {
    const s = def().seats[seat], a = axle(rig.sim), h = rig.sim.wagonHeading;
    return {
      x: a.x + Math.cos(h) * s.fwd - Math.sin(h) * s.right,
      z: a.z + Math.sin(h) * s.fwd + Math.cos(h) * s.right,
      y: rig.parts.wagon.position.y + s.height,
    };
  }
  function placeRider() {
    const at = seatWorld(), p = deps.player;
    p.x = at.x * deps.TILE; p.y = at.z * deps.TILE;
    p.vx = 0; p.vy = 0; p.dodging = false; p.dodgeT = 0; p.lunging = false;
  }

  // ── Per frame ────────────────────────────────────────────────────
  function driverInput(dt) {
    const keys = deps.getKeyboardVector();
    const ix = keys.active ? keys.x : deps.input.x, iy = keys.active ? keys.y : deps.input.y;
    const push = iy < -0.55 ? 1 : iy > 0.55 ? -1 : Math.abs(iy) < 0.3 ? 0 : stickLatch;
    const fresh = push !== 0 && push !== stickLatch;
    stickLatch = push;
    heldBack = push === -1 ? heldBack + dt : 0;
    return {
      steer: Math.abs(ix) < 0.18 ? 0 : ix,
      gaitUp: fresh && push === 1,
      gaitDown: fresh && push === -1,
      brake: heldBack > 0.35,
    };
  }

  // Called from updateMovement. Returns true while the player is seated (walking is skipped).
  function update(dt) {
    if (!rig) return false;
    if (rig.area !== deps.getCurrentArea()) { if (riding()) { seat = null; refreshHud(); } return false; }
    // With nobody at the reins the animal holds the current gait, so a passenger can feel the ride.
    const input = driving() ? driverInput(dt) : { steer: 0 };
    const drifts = rig.sim.drifts;
    window.WagonSim.step(rig.sim, input, env, dt);
    if (rig.sim.drifts !== drifts && riding()) window.GameFeel?.addTrauma?.(0.16); // A kick as the wheels break loose.
    pose(dt);
    const wide = riding() && rig.sim.gait === 3 ? (rig.sim.drifting ? 11 : 6) : 0;
    fovKick += (wide - fovKick) * (1 - Math.exp(-3 * dt));
    if (riding()) placeRider();
    refreshHud();
    return riding();
  }

  // game.js calls this after it has written the player's mesh transform.
  function pinRider(mesh) {
    if (!riding() || rig.area !== deps.getCurrentArea() || !mesh?.position) return;
    const at = seatWorld();
    mesh.position.set(at.x, at.y - deps.hipHeight(), at.z);
  }

  function seatedPose() {
    return riding() ? { seatY: seatWorld().y, normalDeg: 0, footprintHalfDepth: 0.18, anchorZ: 0 } : undefined;
  }

  // Same contract MountedCameraFollow uses for mounts: the view turns with the animal, free-look is kept.
  function cameraSource() {
    if (!driving()) return null;
    return {
      carrier: rig.sim,
      heading: rig.sim.heading,
      consumeRebase() { const value = rebase; rebase = false; return value; },
    };
  }

  // ── On-screen controls ───────────────────────────────────────────
  function ensureUi() {
    if (ui || typeof document === 'undefined') return;
    const root = document.createElement('div');
    root.id = 'wagonProtoHud';
    root.style.cssText = 'position:fixed;left:50%;top:max(56px,env(safe-area-inset-top));transform:translateX(-50%);z-index:140;display:none;flex-direction:column;align-items:center;gap:6px;font:600 13px system-ui,sans-serif;color:#f4ead2;pointer-events:none';
    const status = document.createElement('div');
    status.style.cssText = 'padding:6px 12px;border-radius:10px;background:rgba(12,17,12,.72);white-space:nowrap';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;pointer-events:auto';
    const button = (label, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'padding:9px 13px;border-radius:10px;border:1px solid rgba(244,234,210,.4);background:rgba(40,30,18,.85);color:inherit;font:inherit;touch-action:manipulation';
      b.addEventListener('pointerdown', event => event.stopPropagation());
      b.addEventListener('click', event => { event.stopPropagation(); fn(); });
      row.appendChild(b);
      return b;
    };
    ui = {
      root, status,
      board: button('Board', handleToggleMount),
      seat: button('Change seat', nextSeat),
      draft: button('Swap animal', nextDraft),
      remove: button('Remove', remove),
    };
    root.append(status, row);
    document.body.appendChild(root);
  }

  function refreshHud() {
    ensureUi();
    if (!ui) return;
    const visible = !!rig && rig.area === deps.getCurrentArea();
    const sim = rig?.sim;
    const aboard = riding();
    const pips = sim ? Math.ceil(sim.stamina * 6) : 0;
    const text = !visible ? '' : (aboard
      ? `${def().seats[seat].label} · ${sim.drifting ? 'DRIFT!' : GAIT_NAMES[sim.gait]} · ${sim.onRoad ? 'road' : 'rough'} · ${'●'.repeat(pips)}${'○'.repeat(6 - pips)} · ${sim.draft.label}`
      : `Wagon · ${sim.draft.label}`);
    const canBoard = visible && !aboard && nearWagon();
    const signature = `${visible}|${aboard}|${canBoard}|${text}`;
    if (signature === lastHud) return;
    lastHud = signature;
    ui.root.style.display = visible ? 'flex' : 'none';
    ui.status.textContent = text;
    ui.board.textContent = aboard ? 'Hop off' : 'Board';
    ui.board.style.display = aboard || canBoard ? '' : 'none';
    ui.seat.style.display = aboard ? '' : 'none';
    ui.draft.style.display = aboard ? '' : 'none';
    ui.remove.style.display = aboard ? 'none' : '';
  }

  function init(injected) {
    deps = injected;
    document.getElementById('devWagonBtn')?.addEventListener('click', () => {
      deps.closeMenu();
      if (rig && rig.area === deps.getCurrentArea()) remove();
      else spawn();
    });
  }

  window.WagonPrototype = {
    init, update, pinRider, seatedPose, cameraSource, handleToggleMount, spawn, remove, board, leave, nextSeat, nextDraft,
    get riding() { return riding(); },
    get driving() { return driving(); },
    get cameraDistanceScale() { return driving() ? 1.55 : 1; },
    get cameraLiftTiles() { return driving() ? 0.85 : 0; }, // See over the driver to the animal and the road.
    get cameraFovKickDeg() { return fovKick; },
    debugSnapshot() {
      return {
        ...debug, seat: seat === null ? null : def().seats[seat].id, draft: draftKey,
        animal: rig?.animal ? { kind: rig.animal.creatureKey, frame: rig.animal.currentFrameUrl, visible: !!rig.animal.avatarRef?.group?.visible } : null,
        sim: rig ? (({ x, z, heading, wagonHeading, speed, gait, stamina, onRoad, bumps, travelled, drifting, drifts }) =>
          ({ x, z, heading, wagonHeading, speed, gait, stamina, onRoad, bumps, travelled, drifting, drifts }))(rig.sim) : null,
      };
    },
  };
})();
