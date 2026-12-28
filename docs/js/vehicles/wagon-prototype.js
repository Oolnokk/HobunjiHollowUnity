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
  let animPhase = 0;
  let fovKick = 0;
  let lastHud = '';
  const debug = { spawnedIn: null, lastRefusal: null };

  const defs = () => window.VehicleDefs;
  const def = () => defs().wagon;
  const riding = () => seat !== null && !!rig;
  const driving = () => riding() && def().seats[seat].drives === true;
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
  // Hard-edged boxes: no generated outlines (visual-authoring.md). Built along +X = forward.
  function box(parent, w, h, d, color, x, y, z) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color }));
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  function buildModel() {
    const group = new THREE.Group();
    group.name = 'wagonPrototype';
    const wagon = new THREE.Group(), animal = new THREE.Group();
    group.add(wagon, animal);
    const L = def().hitchToAxle;
    // Wagon group origin is the axle.
    box(wagon, 2.0, 0.14, 1.25, 0x8a5a32, 0, 0.55, 0);              // bed
    box(wagon, 2.0, 0.34, 0.1, 0x6e4526, 0, 0.79, 0.62);            // sides
    box(wagon, 2.0, 0.34, 0.1, 0x6e4526, 0, 0.79, -0.62);
    box(wagon, 0.1, 0.34, 1.25, 0x6e4526, -0.96, 0.79, 0);          // tailboard
    box(wagon, 0.36, 0.3, 1.25, 0xa06d3e, 0.75, 0.77, 0);           // bench
    box(wagon, 0.5, 0.34, 0.44, 0xb8914f, -0.7, 0.8, 0);            // a crate, so motion reads
    box(wagon, L - 0.9, 0.08, 0.08, 0x5a3a20, (L + 0.9) / 2, 0.55, 0.36); // shafts
    box(wagon, L - 0.9, 0.08, 0.08, 0x5a3a20, (L + 0.9) / 2, 0.55, -0.36);
    const wheels = [];
    for (const z of [0.74, -0.74]) {
      const wheel = new THREE.Group();
      wheel.position.set(-0.15, 0.45, z);
      box(wheel, 0.9, 0.11, 0.1, 0x3b2716, 0, 0, 0);
      box(wheel, 0.11, 0.9, 0.1, 0x3b2716, 0, 0, 0);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.06, 6, 18), new THREE.MeshLambertMaterial({ color: 0x2c1c10 }));
      wheel.add(rim);
      wagon.add(wheel);
      wheels.push(wheel);
    }
    // Animal group origin is its centre.
    const body = box(animal, 1.0, 0.62, 0.62, 0x7d8a5a, 0, 0.85, 0);
    const head = box(animal, 0.34, 0.34, 0.34, 0x97a56c, 0.66, 1.22, 0);
    const legs = [[0.36, 0.2], [0.36, -0.2], [-0.36, 0.2], [-0.36, -0.2]].map(([x, z]) => box(animal, 0.14, 0.55, 0.14, 0x55603c, x, 0.28, z));
    group.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    return { group, wagon, animal, body, head, legs, wheels };
  }

  const TINT = { uumkaoii: 0x7d8a5a, nelk: 0xa9855c, grehlr: 0x6c6570 };
  function applyDraftLook() {
    if (!rig) return;
    rig.parts.body.material.color.setHex(TINT[draftKey] || 0x7d8a5a);
    rig.sim.draft = defs().drafts[draftKey];
  }

  function axle(sim) {
    return { x: sim.x - Math.cos(sim.wagonHeading) * def().hitchToAxle, z: sim.z - Math.sin(sim.wagonHeading) * def().hitchToAxle };
  }

  function pose(dt) {
    if (!rig) return;
    const { sim, parts } = rig;
    const a = axle(sim);
    const ax = sim.x + Math.cos(sim.heading) * def().hitchToAnimal, az = sim.z + Math.sin(sim.heading) * def().hitchToAnimal;
    const ay = deps.surfaceY(a.x, a.z), frontY = deps.surfaceY(sim.x, sim.z);
    const rough = sim.onRoad ? 0.006 : 0.022;
    animPhase += Math.abs(sim.speed) * dt * 4.2;
    const moving = Math.min(1, Math.abs(sim.speed) / 2);
    const rattle = Math.sin(animPhase * 2.3) * rough * moving;
    const jolt = sim.bump > 0 ? Math.sin(sim.bump * 55) * sim.bump * 0.22 : 0;
    parts.wagon.position.set(a.x, ay + rattle + Math.abs(jolt) * 0.3, a.z);
    parts.wagon.rotation.set(jolt * 0.25, -sim.wagonHeading, Math.atan2(frontY - ay, def().hitchToAxle), 'YXZ');
    parts.animal.position.set(ax, deps.surfaceY(ax, az) + Math.abs(Math.sin(animPhase)) * 0.05 * moving, az);
    parts.animal.rotation.set(0, -sim.heading, 0);
    parts.legs.forEach((leg, i) => { leg.rotation.z = Math.sin(animPhase + (i === 0 || i === 3 ? 0 : Math.PI)) * 0.5 * moving; });
    parts.head.position.y = 1.22 + Math.sin(animPhase * 2) * 0.03 * moving;
    const roll = sim.speed * dt / 0.45;
    for (const wheel of parts.wheels) wheel.rotation.z -= roll;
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
      sim: window.WagonSim.create(place.x, place.z, place.heading, def(), defs().drafts[draftKey]),
    };
    debug.spawnedIn = rig.area;
    applyDraftLook();
    pose(0);
    deps.showToast('Wagon ready. Walk up and tap Board (V / D-pad down).', true);
    return true;
  }

  function remove() {
    if (riding()) leave();
    if (rig) {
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
    deps.faceCameraAlong(rig.sim.heading);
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
    applyDraftLook();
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
    window.WagonSim.step(rig.sim, input, env, dt);
    pose(dt);
    const wide = riding() && rig.sim.gait === 3 ? 6 : 0;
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
      ? `${def().seats[seat].label} · ${GAIT_NAMES[sim.gait]} · ${sim.onRoad ? 'road' : 'rough'} · ${'●'.repeat(pips)}${'○'.repeat(6 - pips)} · ${sim.draft.label}`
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
        sim: rig ? (({ x, z, heading, wagonHeading, speed, gait, stamina, onRoad, bumps, travelled }) =>
          ({ x, z, heading, wagonHeading, speed, gait, stamina, onRoad, bumps, travelled }))(rig.sim) : null,
      };
    },
  };
})();
