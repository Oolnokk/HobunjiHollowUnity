// The wagon out in the world (docs/architecture/vehicles-wagon.md): driving, seats, the bed and cargo. An owned
// wagon (js/vehicles/wagon-garage.js) is saved where it stands as the farm's one portable base: everyone in the world
// finds it there and can travel to it or take the reins. The Settings developer row spawns an unsaved dev wagon.
(() => {
  'use strict';
  let deps = null;
  // The wagon being worked on: { area, sim, group, parts, cart }. Between calls this is always the player's own wagon
  // (the farm's, or the dev one). Wagons driven by something else (`driven` below) take its place only inside withWagon.
  let rig = null;
  const driven = new Set();
  let seat = null;       // index into def.seats while the local player has the reins
  let passenger = null;  // ...or on another seat, which game.js runs as an ordinary sit.
  let movingSeat = false; // game.js's moving-seat sit is live for `passenger`; ended exactly once, centrally.
  // Session state each wagon has for itself, never saved. (seat, passenger and deck are the local player's one body:
  // seats are always on their own wagon; the bed may be a driven wagon's, named by `deck.on`.)
  const createCart = () => ({
    // Follower NPCs claimed into passenger seats, index-aligned with def.seats. Entry: { id, kind, walker, phase, t,
    // from, spot, queued } with phase boarding|seated|alighting. The local player's seat/passenger scalars remain
    // their cache; every boarding, swap and prompt checks both, so a follower's seat is never silently stolen.
    occupants: [],
    assignRetryAt: Infinity, // Next catch-up assignment retry (far follower / tipped wagon).
    boarders: [],            // { c, phase: 'boarding'|'aboard', t, dur, from, spot, pinX, pinZ }. spot is the bed-local position; pinX/pinZ (tiles) is where the last pin left the body in the world.
    swapController: null,    // Draft animal run-in/run-off (js/vehicles/wagon-draft-swap.js).
    heldBack: 0,             // Seconds the stick has been held back while already stopped, before reversing.
    intent: 0,               // Where the driver is heading (the mount system's cruise heading).
    presses: {},             // Accelerate / jump presses waiting for the next step.
    tipped: false,           // Crouch toggles riding on its side, for when the automatic squeeze misjudges.
    rebase: false,           // The driving camera should turn to `intent` once.
    pathFollower: { caught: false },
    wallTravel: null,        // Cliff wall rig state (approach|wall|exit) while flush on a face; see wagonWallStep.
    wallProbeCooldown: 0,
    landed: 0,
    animPhase: 0,            // Wagon rattle.
    selfQuery: 0,            // Set while this wagon asks the world about ground: its own body is no obstacle to it.
  });
  const noCart = createCart(); // Read while there is no wagon at all.
  const cart = () => (rig ? (rig.cart ||= createCart()) : noCart);
  let seenFollowersVersion = -1; // NpcFollowing.followersVersion at last assignment pass.
  const followerModes = new Map(); // id -> mode, rebuilt only when the version changes.
  let deck = null;       // js/vehicles/wagon-deck.js state while the local player is up and walking in the bed
  // Cargo spots in the bed, wagon-local; each holds one physical burden (js/shattercasks.js). Set by the chassis file.
  const CARGO = [{ u: -0.66, w: -0.33 }, { u: -0.66, w: 0.33 }, { u: -0.22, w: -0.33 }, { u: -0.22, w: 0.33 },
    { u: 0.22, w: -0.33 }, { u: 0.22, w: 0.33 }, { u: -0.44, w: 0 }]; // Spots 5-7 unlock with Cargo Racks upgrades.
  const cargoLimit = () => Math.min(CARGO.length, rig?.stats?.cargoSlots ?? 4);
  const deckBody = { x: 0, y: 0, z: 0 };
  const carry = { x: 0, z: 0, lastX: 0, lastZ: 0 }; // How fast the spot under a standing rider is moving, tiles per second.
  let draftKey = 'uumkaoii';
  let claimed = false;    // false, 'seat' or 'bed'
  let wheelHold = null;
  let cargoWorld = null;
  let carryPoint = null;
  const focus = { x: 0, y: 0, z: 0 }; // Camera target (reused, no per-frame allocation).
  const AIR_FOLLOW = 0.35;  // Share of a jump's height the camera rises with it.
  const TURN_FOLLOW = 3;    // Camera yaw catch-up per second (a mount's is 14): a long lazy swing, not a locked one.
  let fovKick = 0;
  let wallIndexCache = { net: null, routes: null, buckets: null }; // Spatial entry index, rebuilt per route network.
  const debug = { spawnedIn: null, lastRefusal: null, wallProbes: 0, wallCandidates: 0 };

  const defs = () => window.VehicleDefs;
  const def = () => defs().wagon;
  const draftFor = kind => ({ label: deps.creatureLabel(kind), speed: 1, accel: 1, stamina: 1, turn: 1 }); // Draft animal is cosmetic; upgrades own stats.
  const upgradeStats = record => window.WagonUpgrades?.deriveStats(record) || null;
  const wagonBroken = () => !!rig?.broken; // Cached in applyUpgradeStats; no per-frame deriveStats.
  function applyUpgradeStats() {
    if (!rig) return;
    const stats = upgradeStats(rig.record); if (!stats) return;
    rig.stats = stats;
    rig.broken = window.WagonUpgrades.broken(rig.record);
    rig.sim.def = { ...def(), accel: def().accel * stats.accel, brake: def().brake * stats.brake,
      turnRateStill: def().turnRateStill * stats.turn, turnRateFast: def().turnRateFast * stats.turn,
      offRoadSpeed: Math.min(1, stats.offRoad), maxStep: stats.maxStep, wheatMax: stats.wheatMax,
      jump: { ...def().jump, speed: def().jump.speed * Math.sqrt(stats.jumpMul) } };
    if (rig.broken) { rig.sim.speed = 0; rig.sim.cruising = false; cart().presses = {}; }
    for (const wheel of rig.parts?.wheels || []) wheel.visible = !rig.broken; // Shattered wheels.
  }
  const mine = () => !!rig && !rig.driven;                // Seats and reins: only on the player's own wagon.
  const ridden = () => deck?.on || null;                  // The driven wagon whose bed the player is standing in, if any.
  const riding = () => seat !== null && mine();           // At the reins.
  const seated = () => riding() || (passenger !== null && mine());
  const seatIndex = () => seat ?? passenger;
  const standing = () => !!deck && !!rig && (deck.on ? rig === deck.on : !rig.driven); // Up in this wagon's bed.
  const aboard = () => seated() || standing();
  const driving = () => riding();
  const playerAboard = () => seat !== null || passenger !== null || !!deck; // Whichever wagon is being worked on.
  const coop = () => window.CoopWagons; // Co-op: js/vehicles/coop-wagons.js says who runs a wagon and who else is aboard.
  const followed = () => coop()?.follows(rig) === true; // Another window runs this wagon; here it is only placed.
  const isAboard = p => (p === deps.player ? aboard() : !!p?.coopSeat && coop()?.rigOf(p.coopSeat.key) === rig);
  const anyoneAboard = () => aboard() || coop()?.anyoneOn(rig) === true;
  const taken = index => !!cart().occupants[index] || coop()?.seatTaken(rig, index) === true; // By anyone but the local player.
  const MAX_ROCK = 0.85;
  const ROAD_STEP = 0.55; // World units: the game's walking step limit.
  const NEIGHBOURS = [1, 0, -1, 0, 0, 1, 0, -1];
  const WHEEL_OWNER = 'wagon-riding-wheel';
  const REIN_DEADZONE = 0.2; // Same rein feel as mounts.
  const FORWARD_SLOPE = Math.SQRT2 - 1; // tan(22.5°): straight ahead, not a diagonal.
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ── World queries ────────────────────────────────────────────────
  function tileType(x, z) {
    return deps.getActiveGrid()?.[Math.floor(z)]?.[Math.floor(x)]?.type;
  }
  // A rock low enough to run a wheel over: an ordinary rock tile, never a boulder.
  // The game's surface height on a rock tile is the top of the rock, so the ground under it is the lowest
  // neighbouring tile that is not itself rock.
  const isRock = tile => !!tile && String(tile.type).toLowerCase() === 'rock';
  function underRock(col, row) {
    const grid = deps.getActiveGrid();
    let base = Infinity;
    for (let i = 0; i < NEIGHBOURS.length; i += 2) {
      const c = col + NEIGHBOURS[i], r = row + NEIGHBOURS[i + 1];
      if (grid?.[r]?.[c] && !isRock(grid[r][c])) base = Math.min(base, deps.surfaceY(c + 0.5, r + 0.5));
    }
    return base;
  }
  function rockTop(tile, col, row) {
    if (!isRock(tile) || tile.boulderId || tile.rockKind === 'undiggableBoulder') return 0;
    const rise = deps.surfaceY(col + 0.5, row + 0.5) - underRock(col, row);
    return rise > 0 && rise <= MAX_ROCK ? rise : 0;
  }
  // Ground the wheels measure slopes and steps from: rocks low enough to roll over do not count.
  function groundY(x, z) {
    const col = Math.floor(x), row = Math.floor(z);
    return rockTop(deps.getActiveGrid()?.[row]?.[col], col, row) ? underRock(col, row) : deps.surfaceY(x, z);
  }
  function rockAt(x, z) {
    const col = Math.floor(x), row = Math.floor(z);
    const height = rockTop(deps.getActiveGrid()?.[row]?.[col], col, row);
    if (!height) return 0;
    const off = Math.min(1, Math.hypot(x - col - 0.5, z - row - 0.5) / 0.7); // Domed, so a wheel rolls up and off.
    return height * (1 - off * off);
  }
  // Tile probe for wheels: low rocks count as open ground, everything else as usual.
  function wheelProbe(wx, wy, ...rest) {
    const col = Math.floor(wx / deps.TILE), row = Math.floor(wy / deps.TILE);
    return rockTop(deps.getActiveGrid()?.[row]?.[col], col, row) ? 1 : deps.tileSpeedAt(wx, wy, ...rest);
  }
  function blocked(...query) {
    cart().selfQuery++;
    try { return groundBlocked(...query); } finally { cart().selfQuery--; }
  }
  function groundBlocked(x, z, r, fromX, fromZ, airY, rocksOk) {
    const T = deps.TILE;
    const air = airY !== undefined && window.PlayerJump?.canOccupyAir; // Same airborne collision as jumps and mount vaults.
    if (air) return ![[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].every(([dx, dz]) => air(x + dx, z + dz, airY));
    if (!(rocksOk ? deps.canOccupyAt(x * T, z * T, r * T, null, 'body', null, null, wheelProbe)
      : deps.canOccupyAt(x * T, z * T, r * T))) return true;
    const type = tileType(x, z);
    const height = rocksOk ? groundY : deps.surfaceY;
    const y = height(x, z);
    // Open water and trenches stop wheels unless something (a bridge deck) holds them above the bed.
    if (deps.isDeepTile(type) && y < height(fromX, fromZ) - 0.05) return true;
    const stride = Math.hypot(x - fromX, z - fromZ);
    // Roads climb on stepped ramps built to the walking limit, so on one the wheels manage what a walker can.
    const maxStep = rig?.stats?.maxStep ?? def().maxStep; // High Clearance raises the step limit.
    const step = deps.isRoadTile(type) && deps.isRoadTile(tileType(fromX, fromZ)) ? Math.max(maxStep, ROAD_STEP) : maxStep;
    return Math.abs(y - height(fromX, fromZ)) > step + stride; // Cliffs stop it, ramps do not.
  }
  // Tile data for the squeeze: does this tile stop a wheel, coming from that neighbour? Trees and cliffs do.
  // Rocks are ridden over, so they are not walls; a step up or down the animal cannot take is.
  const wall = (col, row, fromCol, fromRow) => blocked(col + 0.5, row + 0.5, 0.02, fromCol + 0.5, fromRow + 0.5, undefined, true)
    || Math.abs(groundY(col + 0.5, row + 0.5) - groundY(fromCol + 0.5, fromRow + 0.5)) > (rig?.stats?.maxStep ?? def().maxStep) + 0.2;
  // Map-boundary tiles (js/map-boundary-guard.js) and anything off the grid: nowhere the wagon may ever be.
  const sealedTile = (x, z) => {
    const tile = deps.getActiveGrid()?.[Math.floor(z)]?.[Math.floor(x)];
    return !tile || !!window.MapBoundaryGuard?.isBoundaryTile?.(tile);
  };
  const sealed = (x, z, r) => sealedTile(x - r, z - r) || sealedTile(x + r, z - r) || sealedTile(x - r, z + r) || sealedTile(x + r, z + r);
  const env = { blocked, sealed, wall, onRoad: (x, z) => deps.isRoadTile(tileType(x, z)) || !!deps.isPavedRoadAt?.(x, z), ground: groundY, rock: rockAt }; // Farm exit corridor is paved, not PATH tiles (js/farm-path-bricks.js).

  // ── Model ────────────────────────────────────────────────────────
  // Built from furniture parts (ProceduralFurniture.buildPartMesh): every face is flat, so each gets one inked PNG
  // stretched to fit and no generated outline (visual-authoring.md rule 2). Built along +X = forward.
  const WOOD = 0x8a5a32, DARK_WOOD = 0x6e4526, BENCH = 0xa06d3e, WHEEL = 0x6b4a2e, CLOTH = 0xcbb489;

  // `decals` are painted pattern records (js/furniture-pattern-surfaces.js) on this part.
  function part(parent, name, [x, y, z], [sx, sy, sz], color, texture = 'log.png', rz = 0, decals = null) {
    const mesh = window.ProceduralFurniture.buildPartMesh({
      id: name, name, kind: 'box', color, transform: { x, y, z, rx: 0, ry: 0, rz, sx, sy, sz },
      materialTexture: texture, materialUvMapping: 'connected-surface-stretch', materialUvMaxPatchWorldSize: 1.2,
      materialFillEnabled: true, materialFillColor: '#' + color.toString(16).padStart(6, '0'),
      ...(decals?.length ? { patternSurfaces: decals } : {}),
    }, color);
    parent.add(mesh);
    return mesh;
  }

  // ── Finishes ─────────────────────────────────────────────────────
  // An owned wagon (js/vehicles/wagon-garage.js) colours and paints each part; the dev wagon stays bare timber.
  const INK = '#2a2018';
  const dyeHex = dyeId => window.WagonGarage?.dye(dyeId)?.hex || null;
  // `part(...)` for one finishable group of the wagon.
  function finisher(record, group) {
    const stain = dyeHex(record?.finish?.[group]);
    const paint = record?.paint?.[group];
    return (parent, name, at, size, color, rz = 0, extra = null) => {
      const decals = paint ? [decal(paint, 'all', 1, 0.3)] : [];
      if (extra) decals.push(extra);
      return part(parent, name, at, size, stain ? parseInt(stain.slice(1), 16) : color, 'log.png', rz, decals);
    };
  }
  function decal(choice, face, layer, scale) {
    return {
      slot: `wagon-${layer}`, mode: 'paint', outline: true, layer, scale: scale * (choice.size || 1), patternId: choice.patternId, pattern: choice.pattern || undefined,
      palette: ['#8a5a32', dyeHex(choice.dyeId) || INK],
      ...(Array.isArray(face) ? { normal: face } : { selector: face }),
    };
  }
  // The overpass goes only on the outward face of one chassis board (+X is forward, +Z is the right side).
  const OUTER = { front: [1, 0, 0], back: [-1, 0, 0], left: [0, 0, -1], right: [0, 0, 1] };
  const overpassOn = (record, side) => record?.overpass?.[side] ? decal(record.overpass[side], OUTER[side], 2, 0.34) : null;

  // ── Chassis ──────────────────────────────────────────────────────
  // Authored in the furniture editor's Wagon Chassis mode (tools/furniture-avatar-author/wagon-chassis-mode.js):
  // pieces in furniture part format plus wagonGroup (which of sides/bed/hull the player finishes it with), wagonSide
  // (takes that side's overpass pattern on its outward face) and wagonFinish false (never dyed or patterned), then the walkable area and the attachment points.
  const CHASSIS_URL = 'config/vehicles/wagon-chassis.json';
  let chassisParts = [];
  // Attachment points from the same file. The defaults only cover the moment before it loads.
  let wheelPairs = [{ x: -0.15, z: 0.76 }]; // Right wheel of each axle; the left one mirrors it.
  let shaftY = 0.6;                    // Height of the hinge and the shafts.
  let shaftSpread = 0.46;              // Half the gap between the shafts: room for the animal between them.
  function setChassis(data) {
    chassisParts = Array.isArray(data?.parts) ? data.parts : [];
    const points = Array.isArray(data?.attachments) ? data.attachments : [];
    const of = type => points.filter(point => point.type === type);
    const seats = of('seat').sort((a, b) => !!b.drives - !!a.drives) // Boarding takes the first: a driver's.
      .map(p => ({ id: p.id, label: p.label || p.id, drives: !!p.drives, fwd: p.x, right: p.z, height: p.y,
        yaw: (Number(p.yaw) || 0) * Math.PI / 180 })); // Which way the sitter faces: 0 forward, 180 back, +90 left.
    if (seats.length) def().seats = seats;
    if (of('cargo').length) CARGO.splice(0, of('cargo').length, ...of('cargo').map(p => ({ u: p.x, w: p.z }))); // Authored spots first; rack spots stay.
    const wheels = of('wheel'), hitch = of('hitch')[0], shaft = of('shaft')[0];
    if (wheels.length) {
      wheelPairs = wheels.map(wheel => ({ x: wheel.x, z: Math.abs(wheel.z) }));
      def().wheelTrack = clamp(wheelPairs[0].z * 2, 0.8, 2.4);
    }
    if (hitch) { def().hitchToAxle = clamp(hitch.x, 0.9, 2.5); shaftY = hitch.y; } // The physics follows the hinge.
    if (shaft) shaftSpread = clamp(Math.abs(shaft.z), 0.2, 1);
    if (data?.walkArea) window.WagonDeck?.fit(data.walkArea);
  }
  function loadChassis() {
    return fetch(CHASSIS_URL).then(response => {
      if (!response.ok) throw new Error(`${response.status} ${CHASSIS_URL}`);
      return response.json();
    }).then(setChassis).catch(error => console.error('[Wagon] chassis did not load:', error));
  }
  // `cameraMeshes` collects the sides and bottom (bed + hull underside) for the camera boom while the local
  // player stands in the bed (addCameraObstacles below); tagged here, cached on the model, never rescanned.
  function buildChassis(wagon, record, cameraMeshes) {
    for (const authored of chassisParts) {
      const finished = authored.wagonFinish !== false;
      const group = authored.wagonGroup || (authored.wagonSide ? 'sides' : 'bed');
      const stain = dyeHex(record?.finish?.[group]), paint = record?.paint?.[group];
      const decals = [...(authored.patternSurfaces || [])];
      if (finished && paint) decals.push(decal(paint, 'all', 1, 0.7));
      const overpass = authored.wagonSide && overpassOn(record, authored.wagonSide);
      if (overpass) decals.push(overpass);
      const color = finished && stain ? stain : authored.color;
      const mesh = window.ProceduralFurniture.buildPartMesh({
        ...authored, color, ...(finished && stain ? { materialFillColor: stain } : {}),
        ...(decals.length ? { patternSurfaces: decals } : {}),
      }, parseInt(String(color).slice(1), 16));
      (mesh.userData ||= {}).wagonCameraGroup = group;
      if (group === 'sides' || group === 'bed' || group === 'hull') cameraMeshes?.push(mesh);
      wagon.add(mesh);
    }
  }

  // A faceted wheel in the X/Y plane: flat rim segments, two crossed spokes and a hub.
  function buildWheel(radius, paint) {
    const wheel = new THREE.Group(), segments = 10;
    const chord = 2 * radius * Math.tan(Math.PI / segments);
    for (let i = 0; i < segments; i++) {
      const at = i / segments * Math.PI * 2;
      paint(wheel, `rim${i}`, [Math.cos(at) * radius, Math.sin(at) * radius, 0], [chord, 0.1, 0.12], WHEEL, at * 180 / Math.PI + 90);
    }
    for (const deg of [0, 90]) paint(wheel, `spoke${deg}`, [0, 0, 0], [radius * 2 - 0.06, 0.08, 0.07], DARK_WOOD, deg);
    paint(wheel, 'hub', [0, 0, 0], [0.18, 0.18, 0.17], WHEEL);
    return wheel;
  }

  // Full-size with no animal; otherwise scaled to how high the top of its sprite stands off the ground.
  function wheelRadius(animal) {
    const { radius, min, perHeight } = def().wheel;
    const tall = animal ? (animal.groundLift ?? animal.halfHeight) + animal.halfHeight : NaN;
    return Number.isFinite(tall) ? Math.min(radius, Math.max(min, tall * perHeight)) : radius;
  }

  const shadowed = root => root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });

  function buildModel(record, radius = def().wheel.radius, withChassis = true) {
    const group = new THREE.Group();
    group.name = 'wagonPrototype';
    const wagon = new THREE.Group();
    group.add(wagon);
    const L = def().hitchToAxle;
    const wheelPart = finisher(record, 'wheels'), hitch = finisher(record, 'hitch');
    // Wagon group origin is the axle.
    const cameraObstacles = [];
    if (withChassis) buildChassis(wagon, record, cameraObstacles);
    hitch(wagon, 'drawbar', [(1.0 + L) / 2, shaftY - 0.05, 0], [Math.max(0.05, L - 1.0), 0.1, 0.16], DARK_WOOD); // Fixed to the wagon; ends at the hinge.
    hitch(wagon, 'hingePin', [L, shaftY, 0], [0.12, 0.22, 0.12], WHEEL);
    const axleY = Math.min(0.45, (window.WagonDeck?.TOP ?? 1) - 0.055); // Under the planks, never through a low bed.
    // Plain wheels are copies sharing one geometry; painted ones own their asynchronous overlays, so each is built.
    let firstWheel = null;
    const nextWheel = () => {
      if (firstWheel && !record?.paint?.wheels) return firstWheel.clone();
      const wheel = buildWheel(radius, wheelPart);
      shadowed(wheel);
      if (window.WagonBatches?.bake(wheel)) firstWheel = wheel;
      return wheel;
    };
    const wheels = wheelPairs.flatMap(at => {
      wheelPart(wagon, 'axle', [at.x, axleY, 0], [0.1, 0.1, at.z * 2 - 0.02], WHEEL);
      return [at.z, -at.z].map(z => {
        const wheel = nextWheel();
        wheel.position.set(at.x, 0.47, z); // Local height: the whole wagon drops by `drop`, which puts the rim on the ground.
        wagon.add(wheel);
        return wheel;
      });
    });
    shadowed(group);
    const body = window.WagonBody.fromMeshes(wagon.children.filter(o => o.isMesh))
      .concat(wheels.map(wheel => window.WagonBody.wheel(wheel.position.x, wheel.position.z, wheel.position.y, radius + 0.05)));
    window.WagonBatches?.bake(wagon, mesh => cameraObstacles.includes(mesh)); // After the body: it reads the separate parts.
    return { group, wagon, wheels, radius, body, cameraObstacles, drop: def().wheel.radius - radius };
  }

  // Shafts and their crossbar hinge at the hitch and point at the animal, so they turn with it rather than the wagon.
  const CROSSBAR = 0.14;     // Ahead of the pin, so it clears the wagon bed in a tight bend.
  function buildShafts(length, record) {
    const shafts = new THREE.Group();
    shafts.name = 'wagonShafts';
    const pole = finisher(record, 'shafts');
    finisher(record, 'hitch')(shafts, 'link', [CROSSBAR / 2, 0, 0], [CROSSBAR, 0.09, 0.14], DARK_WOOD);
    pole(shafts, 'crossbar', [CROSSBAR, 0, 0], [0.1, 0.09, shaftSpread * 2 + 0.09], DARK_WOOD);
    for (const z of [shaftSpread, -shaftSpread]) pole(shafts, 'shaft', [CROSSBAR + length / 2, 0, z], [length, 0.09, 0.09], DARK_WOOD);
    shadowed(shafts);
    window.WagonBatches?.bake(shafts);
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
    rig.shafts = buildShafts((rig.animal?.wagonLead || rig.swapLead || def().hitchToAnimal) + 0.55, effectiveRecord());
    rig.group.add(rig.shafts);
  }
  function poseShafts(shake) {
    const { sim, shafts, animal } = rig;
    if (!shafts) return;
    if (cart().wallTravel) { // Hitch point and staged slope to the animal, flush with the face mid-wall.
      shafts.position.set(cart().wallTravel.hitch.x, cart().wallTravel.hitch.y + shaftY - rig.parts.drop + shake, cart().wallTravel.hitch.z);
      shafts.rotation.set(0, -sim.heading, cart().wallTravel.shaftPitch, 'YXZ');
      return;
    }
    const lead = animal?.wagonLead || def().hitchToAnimal;
    const y = sim.lift[1].y ?? deps.surfaceY(sim.x, sim.z);
    const tip = sim.lift[0].y ?? deps.surfaceY(sim.x + Math.cos(sim.heading) * lead, sim.z + Math.sin(sim.heading) * lead);
    shafts.position.set(sim.x, y + shaftY - rig.parts.drop + shake, sim.z);
    shafts.rotation.set(0, -sim.heading, Math.atan2(tip - y, lead), 'YXZ');
  }

  // ── Drift dust and skid marks ────────────────────────────────────
  // Small fixed pools reused in turn; flat/soft marks only, so no outlines.
  function buildSkidFx() {
    return { root: new THREE.Group(), marks: [], puffs: [], mark: 0, puff: 0, since: 0 };
  }
  // The pools are over a hundred meshes, so a wagon gets them with its first drift.
  function fillSkidFx(fx) {
    const { root } = fx;
    const markGeo = new THREE.PlaneGeometry(0.34, 0.11).rotateX(-Math.PI / 2);
    const puffGeo = new THREE.SphereGeometry(0.16, 6, 4);
    const make = (geo, color, count) => Array.from({ length: count }, () => {
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false }));
      mesh.visible = false;
      root.add(mesh);
      return { mesh, life: 0 };
    });
    fx.marks = make(markGeo, 0x2a2018, 90); fx.puffs = make(puffGeo, 0xb7a184, 28);
  }
  function updateSkidFx(dt) {
    const fx = rig.fx, sim = rig.sim;
    fx.since += dt;
    if (sim.drifting && fx.since > 0.035) {
      fx.since = 0;
      if (!fx.marks.length) fillSkidFx(fx);
      const a = axle(sim), h = sim.wagonHeading;
      const rear = wheelPairs.reduce((last, at) => at.x < last.x ? at : last); // The rearmost wheels leave the marks.
      for (const side of [rear.z, -rear.z]) {
        const x = a.x + Math.cos(h) * rear.x - Math.sin(h) * side, z = a.z + Math.sin(h) * rear.x + Math.cos(h) * side, y = deps.surfaceY(x, z);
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
  function makeAnimal(sim, owned) {
    const kind = owned?.kind || draftKey;
    // An owned animal keeps its own coat and size; the dev wagon makes up a large one.
    const genotype = owned?.genotype ? structuredClone(owned.genotype) : deps.makeGenotype(kind);
    if (genotype && (!owned || owned.large)) genotype.sizeClass = 'large';
    const x = (sim.x + Math.cos(sim.heading) * def().hitchToAnimal) * deps.TILE;
    const y = (sim.z + Math.sin(sim.heading) * def().hitchToAnimal) * deps.TILE;
    const animal = deps.makeCreatureEntity(kind, x, y, { genotype, state: 'idle', stableRole: 'mount', homeX: x, homeY: y });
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
    if (cart().wallTravel) { // Staged lip point, blended from the heading-derived spot during approach (no snap).
      const at = cart().wallTravel.animal, blend = cart().wallTravel.blend;
      animal.x = (sim.x + Math.cos(sim.heading) * animal.wagonLead) * (1 - blend) + at.x * blend;
      animal.y = (sim.z + Math.sin(sim.heading) * animal.wagonLead) * (1 - blend) + at.z * blend;
      animal.x *= deps.TILE; animal.y *= deps.TILE;
    } else {
      animal.x = (sim.x + Math.cos(sim.heading) * animal.wagonLead) * deps.TILE;
      animal.y = (sim.z + Math.sin(sim.heading) * animal.wagonLead) * deps.TILE;
    }
    deps.updateCreatureAnimFrame(animal, dt, Math.abs(sim.speed) > 0.1);
    deps.updateCreatureMesh(animal, dt, sim.heading);
    // The hitch is rigid: skip the renderer's usual catch-up easing, which would trail the shafts at speed.
    const at = animal.avatarRef?.group?.position;
    if (at) {
      at.x = animal.x / deps.TILE; at.z = animal.y / deps.TILE;
      animal.groundShadow?.position.set(at.x, animal.groundShadow.position.y, at.z);
      // The body rides the simulated height; its shadow stays on the ground.
      if (cart().wallTravel) at.y = cart().wallTravel.animal.y + (animal.groundLift ?? animal.halfHeight);
      else if (sim.lift[0].y !== null) at.y = sim.lift[0].y + (animal.groundLift ?? animal.halfHeight);
    }
    animal._mountVaultHeading = sim.heading;
    animal._mountVaultPitch = cart().wallTravel ? cart().wallTravel.animalPitch : sim.air ? Math.atan2(sim.lift[0].vy, Math.max(1.5, Math.abs(sim.speed))) * 0.7 : 0;
    if (animal._mountVaultPitch) window.Mounts?.applyVaultTilt?.(animal);
    else window.Mounts?.clearVaultTilt?.(animal);
    if (animal.avatarRef) {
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
    const ay = sim.lift[2].y ?? deps.surfaceY(a.x, a.z), frontY = sim.lift[1].y ?? deps.surfaceY(sim.x, sim.z);
    const rough = sim.onRoad ? 0 : 0.006;
    cart().animPhase += Math.abs(sim.speed) * dt * 4.2;
    const moving = sim.air ? 0 : Math.min(1, Math.abs(sim.speed) / 2);
    const rattle = Math.sin(cart().animPhase * 2.3) * rough * moving;
    const jolt = sim.bump > 0 ? Math.sin(sim.bump * 55) * sim.bump * 0.22 : 0;
    rig.shake = rattle + Math.abs(jolt) * 0.3; // Riders take the same shake as the bed, so neither trembles against the other.
    const roll = sim.roll + sim.rockRoll; // About the drawbar, not the ground.
    const beam = def().beamHeight, swing = beam * Math.sin(roll);
    const raise = beam * (1 - Math.cos(roll)) + 0.35 * Math.abs(Math.sin(sim.roll)); // On its side, keep the low wheel out of the dirt.
    if (cart().wallTravel) { // Axle staged over the lip, blended from its ground spot during approach.
      const at = cart().wallTravel.axle, blend = cart().wallTravel.blend, wallRoll = roll * (1 - blend);
      const wallSwing = beam * Math.sin(wallRoll);
      parts.wagon.position.set(
        (a.x + Math.sin(sim.wagonHeading) * swing) * (1 - blend) + (at.x + Math.sin(sim.wagonHeading) * wallSwing) * blend,
        at.y + rig.shake + raise * (1 - blend) - parts.drop,
        (a.z - Math.cos(sim.wagonHeading) * swing) * (1 - blend) + (at.z - Math.cos(sim.wagonHeading) * wallSwing) * blend);
      parts.wagon.rotation.set(wallRoll + jolt * 0.25, -sim.wagonHeading, cart().wallTravel.pitch, 'YXZ');
    } else {
      parts.wagon.position.set(a.x + Math.sin(sim.wagonHeading) * swing, ay + rig.shake + raise - parts.drop, a.z - Math.cos(sim.wagonHeading) * swing);
      const lean = sim.sliding ? (sim.wagonHeading - sim.heading) : 0; // Body rolls outward as the rear kicks out.
      parts.wagon.rotation.set(roll + jolt * 0.25 - Math.atan2(Math.sin(lean), Math.cos(lean)) * 0.14, -sim.wagonHeading, Math.atan2(frontY - ay, def().hitchToAxle), 'YXZ');
    }
    rig._matrixDirty = true;
    // Matrix refresh only when something reads it before the renderer does:
    // a parked wagon's seat/cargo matrices are the renderer's business.
    if (cart().wallTravel || aboard() || Math.abs(sim.speed) > 0.001 || sim.air || Math.abs(sim.roll) > 0.001) {
      parts.wagon.updateMatrixWorld?.();
      rig._matrixDirty = false;
    }
    const spin = sim.speed * dt / (parts.radius + 0.03); // To the rim's middle.
    for (const wheel of parts.wheels) wheel.rotation.z -= spin;
    poseShafts(rattle);
    if (sim.landings !== cart().landed) { cart().landed = sim.landings; if (riding()) window.GameFeel?.addTrauma?.(0.3); }
    rig.audio.update(sim, a.x, a.z, cart().wallTravel ? cart().wallTravel.axle.y : ay, dt);
    updateSkidFx(dt);
    poseAnimal(dt);
    coop()?.moved(rig);
  }

  // ── Solid body ───────────────────────────────────────────────────
  // Everything on this map bumps into the cart itself, piece by piece (js/vehicles/wagon-body.js).
  const bodyPose = (w = rig) => { const at = w.parts.wagon.position; return { x: at.x, y: at.y, z: at.z, heading: w.sim.wagonHeading }; };
  // A jump peaks just under the boards' tops, so a body off the ground may catch an edge this far above it and vault.
  const VAULT_REACH = 0.22;
  // Is a footprint close enough to touch any piece? Every mover on the map asks every wagon, nearly always from afar.
  function near(w, x, z, half) {
    const reach = (w.parts.reach ??= w.parts.body.reduce((most, b) => Math.max(most,
      Math.hypot(Math.max(Math.abs(b.minU), Math.abs(b.maxU)), Math.max(Math.abs(b.minW), Math.abs(b.maxW)))), 0));
    const at = w.parts.wagon.position, room = reach + half * Math.SQRT2 + 0.01, dx = x - at.x, dz = z - at.z;
    return dx * dx + dz * dz <= room * room;
  }
  // One per wagon, so wagons are solid to each other: only the one asking is left out. `of()` names the wagon rather
  // than reading `rig`, which may be another wagon asking.
  const solidOf = of => ({
    get area() { return of()?.area ?? '__no_wagon__'; },
    enabled: () => { const w = of(); return !!w && !(w.cart || noCart).selfQuery && !w.cart?.wallTravel; }, // Yaw AABB is wrong flush on a wall.
    // A walker (worldY null) is stopped at any height; a sampled body or shot only where it overlaps a piece.
    blocksBox: (x, z, half, worldY) => near(of(), x, z, half) && window.WagonBody.blocks(bodyPose(of()), of().parts.body, x, z, half,
      worldY === null ? -Infinity : worldY - half + VAULT_REACH, worldY === null ? Infinity : worldY + half + VAULT_REACH),
    supportAt(x, z, maxY) {
      const w = of();
      if (!near(w, x, z, 0.5)) return null;
      const y = window.WagonBody.support(bodyPose(w), w.parts.body, x, z, maxY);
      return y === null ? null : { y, kind: 'wagon', id: w.driven ? w.id : 'wagon' };
    },
  });
  const solid = solidOf(() => ownWagon());
  // A jump or a step brought the player down on the cart: from here the bed's own footing takes over.
  // With several wagons about, it is the one under the player's feet.
  function landAboard() {
    if (playerAboard()) return false;
    const x = deps.player.x / deps.TILE, z = deps.player.y / deps.TILE;
    for (const w of driven) {
      if (w.area === deps.getCurrentArea() && near(w, x, z, 0) && window.WagonBody.support(bodyPose(w), w.parts.body, x, z, Infinity) !== null) {
        return withWagon(w, landInBed);
      }
    }
    return landInBed();
  }
  function landInBed() {
    if (cart().wallTravel || !rig || rig.area !== deps.getCurrentArea() || Math.abs(rig.sim.roll) > 0.3) return false;
    const at = window.WagonBody.local(bodyPose(), deps.player.x / deps.TILE, deps.player.y / deps.TILE);
    deck = window.WagonDeck.create(at.u, at.w);
    if (rig.driven) deck.on = rig;
    carry.lastX = NaN; duckT = Infinity;
    syncClaims(); placeRider(); refreshHud();
    return true;
  }
  // ── From a mount's back ──────────────────────────────────────────
  // The rider's own version of the raiders' jump: from the saddle straight into a bed that may be rolling along with
  // nobody at the reins. The flight is an ordinary free jump aimed at where the bed will be; coming down near it
  // counts as landing in it (landAboard), so a swerve mid-air does not drop the player in the road.
  const LEAP_SECONDS = 0.5, LEAP_CATCH = 1.1, LEAP_AIM = 1.4;
  let leapUntil = 0, leapWagon = null;
  function leapSpot() {
    if (!rig || cart().wallTravel || crossing || playerAboard() || rig.area !== deps.getCurrentArea() || Math.abs(rig.sim.roll) > 0.3) return null;
    if (window.Mounts?.rideState !== 'mounted' || deps.player.prone) return null;
    const x = deps.player.x / deps.TILE, z = deps.player.y / deps.TILE;
    const spot = combat().freeSpot(window.WagonDeck.BED, bedBlockers(), localOf(x, z).w)
      || { u: 0, w: 0 }; // A crowded bed (a full load of cargo) still takes a jump, as it does from the ground.
    const at = worldOf(spot.u, spot.w);
    return Math.hypot(at.x - x, at.z - z) <= combat().MOUNT_BOARD_RANGE ? at : null;
  }
  // The player's own wagon first, then any other in reach.
  function leapTarget() {
    if (window.Mounts?.rideState !== 'mounted') return null; // Asked every frame.
    if (leapSpot()) return rig;
    for (const w of driven) if (withWagon(w, leapSpot)) return w;
    return null;
  }
  const canLeapFromMount = () => !!leapTarget();
  // The floating "Climb onto wagon" prompt: offered while the rider looks at a wagon within leaping reach.
  function leapInteraction() {
    const w = leapTarget();
    if (!w || !withWagon(w, lookedAtBed)) return null;
    const promptRoot = w.parts.wagon;
    return {
      id: 'wagon-leap', promptRoot,
      getButtons: () => [{ icon: '🧗', label: 'Climb onto wagon', action: 'obj_interact', style: 'primary', allowed: true, worldInteraction: true, promptRoot }],
      onAction: () => ({ ok: leapFromMount(), message: '' }),
    };
  }
  function lookedAtBed() {
    const at = worldOf((window.WagonDeck.BED.minU + window.WagonDeck.BED.maxU) / 2, 0);
    at.y = bedY();
    if (window.InteractionTargeting?.focusCandidates([{ at, box: seatBox(at, 0.8, 0.7) }], 40)?.candidate) return true;
    const aim = deps.aimPoint?.();
    return !!aim && Math.hypot(at.x - aim.x, at.z - aim.z) <= LEAP_AIM;
  }
  function leapFromMount() {
    const w = leapTarget();
    return !!w && withWagon(w, leapHere);
  }
  function leapHere() {
    const at = leapSpot();
    if (!at || !window.PlayerJump?.beginFlight) return false;
    const p = deps.player, x = p.x / deps.TILE, z = p.y / deps.TILE;
    const ground = deps.surfaceY(x, z), feet = Math.max(ground, Number.isFinite(p.physicalFeetY) ? p.physicalFeetY : ground) + 0.35; // Up off the stirrups.
    if (!window.Mounts.forceDismount()) return false;
    const h = rig.sim.wagonHeading, t = LEAP_SECONDS, gravity = window.PlayerJump.config.gravity;
    const toX = at.x + Math.cos(h) * rig.sim.speed * t, toZ = at.z + Math.sin(h) * rig.sim.speed * t;
    if (!window.PlayerJump.beginFlight({
      x, z, y: feet, vy: (bedY() + 0.05 - feet) / t + gravity * t / 2, vx: (toX - x) / t, vz: (toZ - z) / t, safeX: x, safeZ: z,
    }, { source: 'leapt from a mount' })) return false;
    leapUntil = performance.now() + (t + 0.4) * 1000; leapWagon = rig;
    return true;
  }
  // Called each update: the end of a leap that is close enough is caught by the boards.
  function catchLeap() {
    if (!leapUntil || (rig?.driven && !driven.has(rig))) return;
    const flight = deps.player._freeJump;
    if (playerAboard() || performance.now() > leapUntil || flight?.phase !== 'air') { leapUntil = 0; return; }
    if (flight.vy > 0 || flight.feetY > bedY() + 0.3) return;
    const bed = window.WagonDeck.BED, at = localOf(deps.player.x / deps.TILE, deps.player.y / deps.TILE);
    const off = Math.hypot(at.u - clamp(at.u, bed.minU, bed.maxU), at.w - clamp(at.w, -bed.halfW, bed.halfW));
    if (off > LEAP_CATCH) return;
    leapUntil = 0;
    window.PlayerJump.release('caught the wagon');
    landInBed();
  }
  // A blast close by staggers the animal and jars the cart, whatever it does to the wagon's health (blastDamage).
  function blastJolt(blast) {
    if (!rig || cart().wallTravel || blast?.sourceId === 'smashed-crate' || rig.area !== blast?.scope || !(blast.radius > 0)) return;
    const a = axle(rig.sim), d = Math.min(Math.hypot(a.x - blast.x, a.z - blast.z), Math.hypot(rig.sim.x - blast.x, rig.sim.z - blast.z));
    if (d > blast.radius + 0.6) return;
    rig.sim.speed *= 0.35;
    rig.sim.boost = 0;
    debug.blastJolts = (debug.blastJolts || 0) + 1;
  }

  // The cart does not stop for people: whoever it drives into is shouldered out of its way.
  const PUSH_SPEED = 3; // Tiles per second.
  function shove(dt) {
    if (Math.abs(rig.sim.speed) < 0.05 && !rig.sim.air) return;
    const T = deps.TILE, pose = bodyPose();
    const step = (x, z, half, move) => {
      const out = window.WagonBody.wayOut(pose, rig.parts.body, x, z, half);
      if (out) move(x + out.x * PUSH_SPEED * dt, z + out.z * PUSH_SPEED * dt);
    };
    const p = deps.player;
    if (!playerAboard() && p._freeJump?.phase !== 'air') step(p.x / T, p.y / T, 0.17, (x, z) => { p.x = x * T; p.y = z * T; });
    const K = window.CharacterVisuals?.KINDS;
    if (!K) return;
    window.CharacterVisuals.forEachCharacter(rig.area, (kind, root, entity) => {
      if (isDraftAnimal(entity) || entity?._wagonSeatIndex != null || entity?._wagonAboard || entity?._wagonBoarding) return; // Seated followers and boarders ride inside the body boxes.
      if (kind === K.NPC) step(root.position.x, root.position.z, 0.22, (x, z) => { root.position.x = x; root.position.z = z; });
      else if (Number.isFinite(entity?.x) && Number.isFinite(entity?.y)) step(entity.x / T, entity.y / T, 0.3, (x, z) => { entity.x = x * T; entity.y = z * T; });
    }, K && [K.NPC, K.ENEMY, K.CREATURE, K.COMPANION]);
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
  function findSpawn(distances = [2.6, 3.5, 4.5, 6, 8]) {
    const T = deps.TILE, px = deps.player.x / T, pz = deps.player.y / T;
    const facing = deps.cameraFacingAngleRad();
    let best = null;
    for (const dist of distances) {
      for (let turn = 0; turn < 8; turn++) {
        const bearing = facing + turn * Math.PI / 4;
        const x = px + Math.cos(bearing) * dist, z = pz + Math.sin(bearing) * dist;
        for (let spin = 0; spin < 8; spin++) {
          const heading = facing + spin * Math.PI / 4;
          const clearOfPlayer = window.WagonSim.circles(def(), x, z, heading, heading)
            .every(c => Math.hypot(c.x - px, c.z - pz) > c.r + 0.3);
          if (!clearOfPlayer || !fits(x, z, heading)) continue;
          const score = openRun(x, z, heading) + (env.onRoad(x, z) ? 4 : 0) - (dist - distances[0]) * 0.5 - (spin ? 0.1 : 0);
          if (!best || score > best.score) best = { x, z, heading, score };
        }
      }
    }
    return best;
  }

  // `record` and `owned` are the garage's wagon and livestock entries; without them this is the dev wagon.
  // `quiet` brings a parked wagon back without the call toast.
  function spawn(at, record = null, owned = null, quiet = false) {
    if (!chassisParts.length) { loadChassis(); return refuse('The wagon is still being built. Try again in a moment.'); }
    if (playerAboard()) return refuse('Hop off the wagon first.');
    if (!quiet && record && rig?.record && coop()?.anyoneOn(rig)) return refuse('Somebody is on the wagon.');
    if (!canSpawnHere()) return refuse('The wagon needs an outdoor map.');
    const place = at || findSpawn();
    if (!place) return refuse('Not enough room for the wagon here.');
    // The one live presence may change, but each owned wagon keeps its own
    // saved cargo even when it is sent home or another wagon is called.
    if (rig?.record && rig.world === deps.worldId() && !flushCargoBeforeUnloading()) return refuse('Could not save the wagon cargo. Try again.');
    // Barrels do not ride along when a wagon is called (a restore puts the same parked wagon back, load and all).
    const left = quiet ? 0 : leaveBarrels(record) + (rig?.record && rig.record.id !== record?.id && rig.world === deps.worldId() ? leaveBarrels(rig.record) : 0);
    if (rig?.record?.id === record?.id && record && rig.world === deps.worldId()) record = rig.record;
    const load = rig && rig.world === deps.worldId() && !rig.record && !record && rig.area !== deps.getCurrentArea() ? rig.cargo.slice() : null;
    if (load) { rig.anchors.forEach(anchor => anchor.clear()); rig.cargo.fill(null); }
    unload();
    cart().wallTravel = null; // A spawned wagon never inherits a wall session.
    const scene = deps.getActiveScene();
    const sim = window.WagonSim.create(place.x, place.z, place.heading, def(), draftFor(owned?.kind || draftKey));
    const animal = makeAnimal(sim, owned); // First: the wheels are sized to it.
    const model = buildModel(record, wheelRadius(animal));
    scene.add(model.group);
    rig = {
      world: deps.worldId(), area: deps.getCurrentArea(), scene, group: model.group, parts: model, record, livestock: owned,
      fx: buildSkidFx(), sim, animal,
      audio: window.WagonAudio.create(deps.getCurrentArea(), deps.TILE), // One spatial loop owner per live wagon.
      cargo: CARGO.map(() => null), anchors: null,
      // Saved slots reserve room while their authored models load asynchronously.
      cargoData: CARGO.map((_, i) => {
        const payload = record?.cargo?.[i];
        return typeof payload?.id === 'string' && typeof payload.kind === 'string' ? payload : null;
      }),
      cargoShared: (record?.cargo || []).slice(), // As last saved and told to the other windows.
      cargoRestoring: new Set(), cargoRetryAt: 0, cargoDirty: false, draftOverride: null, tempLivery: null, swapLead: null,
      cargoRegistryDirty: false, pendingUnhitch: false,
    };
    mountAnchors(); applyUpgradeStats();
    load?.forEach((burden, i) => {
      if (!burden?.group || i >= rig.cargo.length) return;
      rig.anchors[i].add(burden.group);
      burden.plinthAnchor = rig.anchors[i];
      window.Shattercasks?.rehomeWagonBurden?.(burden, rig.area);
      rig.cargo[i] = burden;
    });
    debug.spawnedIn = rig.area;
    scene.add(rig.fx.root);
    fitShafts();
    pose(0);
    if (load) trackCargo(true);
    restoreCargo();
    if (!quiet && record) coop()?.claim();
    savePark();
    if (!quiet) deps.showToast(`${record?.name || 'Wagon'} ready. Sit at the reins to drive, or hop into the bed.${left ? ` ${left === 1 ? 'A barrel was' : left + ' barrels were'} left where it stood — see your map.` : ''}`, true);
    return true;
  }
  const summon = (record, owned) => spawn(undefined, record, owned);
  // Takes every saved-by-the-farm load (js/persistent-burdens.js: trade barrels, delivery crates) off this owned wagon,
  // out or stowed, and sets it down where the wagon stands. Returns how many came off.
  function leaveBarrels(record) {
    const burdens = window.PersistentBurdens;
    if (!record?.id || !burdens?.dropped) return 0;
    const world = deps.worldId(), live = rig?.record?.id === record.id && rig.world === world ? rig : null, park = parked();
    const at = live ? { area: live.area, x: live.sim.x, z: live.sim.z }
      : park?.wagonId === record.id ? { area: park.areaId, x: park.x, z: park.z } : null; // Neither: where it was last seen.
    const cargo = (live ? live.cargoData : record.cargo || []).slice(), taken = [];
    cargo.forEach((data, slot) => {
      const id = data?.payloadId || live?.cargo[slot]?.payloadId;
      if (id && burdens.get(id)) { taken.push({ id, slot }); cargo[slot] = null; }
    });
    if (!taken.length || !window.WagonGarage.saveCargo(world, record.id, cargo)) return 0;
    for (const { slot } of taken) {
      const burden = live?.cargo[slot];
      if (!burden) continue;
      live.cargo[slot] = null;
      window.Shattercasks?.discardBurden?.(burden);
    }
    if (live) { live.cargoData = cargo; live.record.cargo = cargo.slice(); }
    record.cargo = cargo.slice();
    for (const { id } of taken) burdens.dropped(id, at);
    return taken.length;
  }

  // The wagon standing still for the workshop (js/vehicles/wagon-workshop.js): +X forward, axle at the group origin,
  // shafts reaching `lead` tiles past the hitch. The caller owns it and disposes it with disposeShowroom.
  // `chassis: false` leaves it out, for the editor that is drawing its own.
  function buildShowroom(record, lead, radius = def().wheel.radius, { chassis = true } = {}) {
    const model = buildModel(record, radius, chassis);
    model.wagon.position.y = -model.drop;
    const shafts = buildShafts(lead + 0.55, record);
    shafts.position.set(def().hitchToAxle, shaftY - model.drop, 0);
    model.group.add(shafts);
    return model.group;
  }
  function disposeShowroom(group) {
    group.parent?.remove(group);
    group.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }

  function releaseModel() {
    rig.scene.remove(rig.group);
    rig.group.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }

  // A fresh model for the current record and animal, shafts included.
  function rebuildModel() {
    releaseShafts();
    rig.anchors.forEach(anchor => anchor.parent?.remove(anchor)); // Loads move to the new model untouched.
    releaseModel();
    const model = buildModel(effectiveRecord(), wheelRadius(rig.animal));
    rig.group = model.group; rig.parts = model;
    rig.scene.add(model.group);
    mountAnchors();
    fitShafts();
  }

  // The garage changed this wagon while it is out: repaint it, or swap the animal between the shafts.
  function refresh(record) {
    const owned = window.WagonGarage.animalFor(record);
    if (!owned && window.CoopWorld?.isGuest()) return; // The animals may still be on their way; the host says when the wagon goes.
    // Storage failure must not discard live cargo during an unassignment.
    if (rig?.record?.id === record.id && !owned && !flushCargoBeforeUnloading()) {
      rig.pendingUnhitch = true;
      return;
    }
    if (parked()?.wagonId === record.id) {
      if (owned) storePark({ ...parked(), livestockId: owned.id }); else storePark(null);
    }
    if (!rig?.record || rig.record.id !== record.id) return;
    if (!owned) { unload(); refreshHud(); return; }
    const clearedWall = !!cart().wallTravel;
    // Animal/model swap happens on solid ground; save after the new
    // livestock is installed so the parked record keeps its id.
    if (clearedWall) clearWallToGround(rig.area === deps.getCurrentArea(), false);
    rig.pendingUnhitch = false;
    rig.record = record;
    if (rig.draftOverride || cart().swapController?.busy()) {
      // Session draft override: the farm assignment updates underneath, but
      // the animal between the shafts (or running in) is not replaced. A
      // restore-farm run-in retargets to the newly assigned farm animal.
      const pending = cart().swapController?.state?.descriptor;
      if (pending && !pending.stableId) Object.assign(pending, { kind: owned.kind, name: owned.name || deps.creatureLabel(owned.kind), genotype: owned.genotype ? structuredClone(owned.genotype) : null });
      rig.livestock = owned;
      if (rig.area === deps.getCurrentArea()) { rebuildModel(); applyUpgradeStats(); pose(0); }
      else rig.stale = true;
      refreshHud();
      return;
    }
    if (rig.area !== deps.getCurrentArea()) { // Rebuilt in its own scene when someone next arrives there.
      rig.livestock = owned;
      rig.sim.draft = draftFor(owned.kind);
      rig.stale = true;
      if (clearedWall) savePark();
      return;
    }
    if (owned.id !== rig.livestock?.id) {
      releaseAnimal();
      rig.sim.draft = draftFor(owned.kind);
      rig.animal = makeAnimal(rig.sim, owned);
    }
    rig.livestock = owned;
    rebuildModel(); applyUpgradeStats();
    pose(0);
    if (clearedWall) savePark();
    refreshHud();
  }

  // Send the wagon home: it leaves the world until someone allowed to calls it again.
  function remove() {
    if (rig?.record && coop()?.anyoneOn(rig)) return refuse('Somebody is on the wagon.');
    if (rig?.record && !deps.canSummon()) return refuse("Only the farm's owner or a permitted farmhand can send the wagon home.");
    if (rig?.record && rig.world === deps.worldId() && !flushCargoBeforeUnloading()) return refuse('Could not save the wagon cargo. Try again.');
    if (rig?.record && rig.world === deps.worldId()) { leaveBarrels(rig.record); storePark(null); }
    unload();
    refreshHud();
    return true;
  }
  // Take the wagon out of the scene, without forgetting where the farm's wagon is parked.
  function unload() {
    cart().wallTravel = null;
    cart().swapController?.cancel(); // Run-in/run-off animals leave with the wagon; overrides end.
    window.WagonReinsMenu?.close?.(); // Lifecycle removal ends any wall session before occupants/boarders step down.
    clearBoarders(true); // Boarders step down beside the wagon before it leaves the world.
    clearOccupants(true); // Followers step down beside the wagon before it leaves the world.
    if (aboard() && !leave()) { seat = null; clearPassengerSeat(); deck = null; syncClaims(); }
    if (rig) {
      rig.audio.stop();
      rig.cargo.forEach((burden, i) => {
        if (!burden) return;
        if (rig.record || rig.world !== deps.worldId()) {
          window.Shattercasks?.suspendWagonBurden?.(burden); // The garage owns the saved item until it is called again.
          return;
        }
        // The unsaved developer wagon still drops its cargo on the ground.
        const at = window.WagonDeck.point(rig.parts.wagon, CARGO[i].u, CARGO[i].w, new window.THREE.Vector3());
        window.Shattercasks?.unloadPlacedBurden?.(burden, rig.anchors[i], at.x, at.z);
      });
      rig.anchors.forEach(anchor => anchor.parent?.remove(anchor));
      releaseAnimal();
      releaseShafts();
      releaseSkidFx();
      cart().landed = 0;
      releaseModel();
      rig = null;
    }
  }

  // ── The parked wagon ─────────────────────────────────────────────
  // Saved in the world (not on a character): { wagonId, livestockId, areaId, x, z, heading }. x/z is the hinge.
  let parkedRecord = null, parkedWorld, parkedSince = 0, restoreRetryAt = 0, arrivingUntil = 0, arriveWaitUntil = 0;
  function parked() {
    if (!deps) return null;
    const world = deps.worldId();
    if (world !== parkedWorld) {
      parkedWorld = world;
      const saved = deps.loadParked();
      parkedRecord = saved && saved.areaId && [saved.x, saved.z, saved.heading].every(Number.isFinite) ? saved : null;
    }
    return parkedRecord;
  }
  function storePark(next, told = false) { // `told`: another window's word, not our own doing.
    if (!told && !next && parkedRecord) coop()?.claim();
    parkedWorld = deps.worldId();
    parkedRecord = next;
    parkedSince = 0;
    deps.saveParked(next);
    if (!told) coop()?.notePark(next);
  }
  function savePark() {
    if (!rig?.record || cart().wallTravel) return; // Dev wagon unsaved; mid-wall pose never parked.
    const { sim } = rig;
    storePark({ wagonId: rig.record.id, livestockId: rig.livestock.id, areaId: rig.area, x: sim.x, z: sim.z, heading: sim.wagonHeading });
  }
  // Written when it comes to rest, and every few seconds on a long drive.
  function trackPark(dt) {
    if (!rig.record || cart().wallTravel) return; // Parked record stays at the last settled ground pose mid-wall.
    const at = parked(), { sim } = rig;
    parkedSince += dt;
    if (at && Math.hypot(at.x - sim.x, at.z - sim.z) < 0.15 && Math.abs(wrap(at.heading - sim.wagonHeading)) < 0.05) return;
    if (!sim.air && (Math.abs(sim.speed) < 0.05 || parkedSince > 4)) savePark();
  }
  // The map may have changed since it was saved (a Tothal Shift): take the nearest spot it still fits.
  function parkingNear(at) {
    for (let dist = 0; dist <= 6; dist++) {
      for (let turn = 0; turn < (dist ? 8 : 1); turn++) {
        const x = at.x + Math.cos(turn * Math.PI / 4) * dist, z = at.z + Math.sin(turn * Math.PI / 4) * dist;
        if (fits(x, z, at.heading)) return { x, z, heading: at.heading };
      }
    }
    return at; // Never lose the base over a tight fit.
  }
  // Put the parked wagon into the scene of the map the player is now on.
  function restore() {
    const at = parked(), area = deps.getCurrentArea();
    if (!at || at.areaId !== area) return;
    const scene = deps.getActiveScene();
    if (!scene || !deps.getActiveGrid()) return;
    if (rig?.record?.id === at.wagonId && rig.area === area) {
      if (rig.scene !== scene || rig.stale) rehome(scene);
      return;
    }
    if (performance.now() < restoreRetryAt) return;
    restoreRetryAt = performance.now() + 1000;
    const record = window.WagonGarage?.get(at.wagonId), owned = record && window.WagonGarage.animalFor(record);
    if (!owned || !chassisParts.length || playerAboard()) return;
    if (spawn(parkingNear(at), record, owned, true)) restoreRetryAt = 0;
  }
  // The zone's scene was rebuilt, or the wagon changed while nobody was there.
  function rehome(scene, crossingArea = false) {
    rig.stale = false;
    window.WagonReinsMenu?.close?.(); // A rebuilt scene invalidates any latched panel.
    // A pending swap cannot run in the new scene: its descriptor takes the
    // shafts directly. A steady override likewise survives the rebuild —
    // rehome must never silently reinstall the farm animal under it.
    const pending = cart().swapController?.busy() ? cart().swapController.state.descriptor : null;
    if (pending) cart().swapController.cancel();
    const descriptor = pending || rig.draftOverride;
    // A rebuilt zone may have disposed the old mesh resources and burden
    // registry. Rebuild saved cargo, not the destroyed scene's objects.
    if (rig.record && rig.scene !== scene && !crossingArea) {
      flushCargoBeforeUnloading(); // Preserve the last live fuse and any pending slot changes.
      rig.cargo.forEach(b => window.Shattercasks?.suspendWagonBurden?.(b));
      rig.cargo.fill(null);
      rig.cargoRestoring = new Set();
      rig.cargoRetryAt = 0;
    }
    releaseAnimal();
    rig.scene.remove(rig.group);
    rig.scene.remove(rig.fx.root);
    rig.scene = scene;
    rig.animal = makeAnimal(rig.sim, descriptor?.stableId ? descriptor : rig.livestock);
    rig.draftOverride = descriptor?.stableId ? descriptor : null;
    rig.swapLead = null;
    if (descriptor) rig.sim.draft = draftFor(descriptor.stableId ? descriptor.kind : rig.livestock?.kind);
    rebuildModel(); applyUpgradeStats();
    scene.add(rig.fx.root);
    pose(0);
    if (!crossingArea) restoreCargo();
  }

  // ── Fast travel ──────────────────────────────────────────────────
  // Anyone in the world can travel to the parked wagon; who may move it elsewhere is canSummon's business.
  function travel() {
    if (cart().wallTravel) return refuse('The wagon is on a cliff face.');
    const at = parked();
    if (!at) return refuse('The farm has no wagon out.');
    if (playerAboard()) return refuse('You are already on a wagon.');
    if (window.JailSystem?.active?.()) return refuse('You cannot travel from jail.');
    if (window.PersistentBurdens?.dropTradeCargoForTravel?.() === false) return false;
    arrivingUntil = performance.now() + 60000; arriveWaitUntil = 0;
    if (at.areaId !== deps.getCurrentArea()) {
      // Aim beside the axle; arrive() settles the exact spot once that map's ground can be read.
      const back = def().hitchToAxle, side = at.heading + Math.PI / 2;
      deps.travelTo(at.areaId,
        Math.floor(at.x - Math.cos(at.heading) * back + Math.cos(side) * 1.5),
        Math.floor(at.z - Math.sin(at.heading) * back + Math.sin(side) * 1.5));
    }
    return true;
  }
  function arrive() {
    if (!arrivingUntil || cart().wallTravel) return; // Wait for solid ground; never arrive beside a wall pose.
    if (performance.now() > arrivingUntil) { arrivingUntil = 0; return; }
    if (!rig || rig.area !== deps.getCurrentArea() || rig.record?.id !== parked()?.wagonId) return;
    // Somebody else is driving it: the parked record is where it was seconds ago. Wait for their word of where it is now.
    if (coop()?.placed(rig) === false && performance.now() < (arriveWaitUntil ||= performance.now() + 5000)) return;
    arrivingUntil = 0;
    const spot = besideWagon(1, [1.5, 2.2, 3]);
    if (!spot) return;
    const p = deps.player;
    p.x = spot.x * deps.TILE; p.y = spot.z * deps.TILE; p.vx = 0; p.vy = 0;
    deps.snapCamera();
    deps.showToast(`You join ${rig.record.name}.`, true);
  }
  // Open ground level with the axle, on the given side first.
  function besideWagon(side, distances) {
    const a = axle(rig.sim), h = rig.sim.wagonHeading;
    for (const dist of distances) {
      for (const s of [side, -side]) {
        const x = a.x + Math.cos(h + Math.PI / 2) * s * dist, z = a.z + Math.sin(h + Math.PI / 2) * s * dist;
        if (!blocked(x, z, 0.3, a.x, a.z)) return { x, z };
      }
    }
    return null;
  }

  function nearWagon() {
    if (!rig || rig.area !== deps.getCurrentArea()) return false;
    const x = deps.player.x / deps.TILE, z = deps.player.y / deps.TILE;
    return window.WagonSim.circles(def(), rig.sim.x, rig.sim.z, rig.sim.heading, rig.sim.wagonHeading)
      .some(c => Math.hypot(c.x - x, c.z - z) < c.r + 1.0);
  }

  // ── Seats ────────────────────────────────────────────────────────
  // Every seat is used like any chair: aim at it, Sit, and Stand to get up. The reins seat ("Take reins") hands the wagon over;
  // the others are game.js's own sit interaction, fed this seat's moving position.
  const SEAT_REACH = 1.7, SEAT_AIM = 0.65; // Tiles from the sitter, and from the aimed spot without a camera ray.
  // An empty driver's seat is easier to take hold of: longer reach, a bigger target, and it wins over the others.
  const REINS_REACH = 2.5, REINS_AIM = 1.4;
  const seatBox = (at, half, up) => ({ min: { x: at.x - half, y: at.y - half, z: at.z - half }, max: { x: at.x + half, y: at.y + up, z: at.z + half } });
  function aimedReins(px, pz) {
    const index = def().seats.findIndex(s => s.drives);
    if (index < 0 || seat === index || cart().occupants[index]) return null;
    const at = seatWorld(index);
    if (Math.hypot(at.x - px, at.z - pz) > REINS_REACH) return null;
    if (window.InteractionTargeting?.focusCandidates([{ index, at, box: seatBox(at, 0.55, 0.9) }], 40)?.candidate) return index;
    const aim = deps.aimPoint?.();
    return aim && Math.hypot(at.x - aim.x, at.z - aim.z) < REINS_AIM ? index : null;
  }

  // ── Follower passengers ──────────────────────────────────────────
  // Taking the reins seats following NPCs (NpcFollowing.followers: date
  // partner first, then companions in follow order) into free passenger
  // seats in def order; extras keep following on foot. Assignment is
  // event-driven (reins-take, followersVersion change, a seat freeing, a
  // throttled catch-up retry) — never a per-frame scan. Cargo never blocks
  // a seat: cargo spots sit behind the rear bench.
  const PASSENGER_BOARD_SECONDS = 0.45; // Player sit-in is 0.35 s; NPCs hop in a touch slower.
  const PASSENGER_BOARD_RANGE = 6.5;    // Tiles from the seat; farther followers catch up on foot first.
  const PASSENGER_ALIGHT_SPEED = 0.3;   // Never eject at speed: exits queue until the wagon settles.
  const passengerSeatAt = { x: 0, y: 0, z: 0 }; // Scratch, reused every pin.
  const passengerSeatRaw = { x: 0, y: 0, z: 0 };
  const seatOccupied = index => seat === index || passenger === index || taken(index);
  function passengerSeatFor(id) {
    if (!rig) return null;
    const index = cart().occupants.findIndex(o => o?.id === id);
    if (index < 0) return null;
    const at = seatWorld(index);
    return { area: rig.area, c: Math.floor(at.x), r: Math.floor(at.z), pose: 'sit',
      activity: 'riding in the wagon', stationId: 'wagon-seat:' + def().seats[index].id,
      run: false, overrideOwner: 'wagon-passengers' };
  }
  function refreshFollowerModes() {
    const version = window.NpcFollowing?.followersVersion ?? 0;
    if (version === seenFollowersVersion) return false;
    seenFollowersVersion = version;
    followerModes.clear();
    for (const f of window.NpcFollowing?.followers?.() || []) followerModes.set(f.id, f.mode);
    return true;
  }
  // `combatAtStop` is updatePassengers' hoisted combat scan when it calls us;
  // other callers (reins-take) leave it undefined and we scan once here.
  function assignFollowers(combatAtStop) {
    if (!rig || cart().wallTravel || wagonBroken() || !driving() || rig.area !== deps.getCurrentArea() || crossing || rig.pendingUnhitch) return;
    refreshFollowerModes();
    if (Math.abs(rig.sim.roll) > 0.3) { cart().assignRetryAt = performance.now() + 500; return; } // Passenger seats need a level wagon.
    // Mirror updatePassengers' alight gate: combat at a settled stop sends
    // followers to cover, so seating them again here would loop alight/board
    // every pass (releaseOccupant re-arms assignment immediately). A moving
    // wagon is the cover, so catch-up boarding at speed stays allowed.
    const settled = !cart().wallTravel && Math.abs(rig.sim.speed) < PASSENGER_ALIGHT_SPEED && !rig.sim.air;
    if (combatAtStop ?? (settled && !!deps.isCombatActive?.())) {
      cart().assignRetryAt = performance.now() + 500; // Board once the fight ends (or the wagon rolls).
      return;
    }
    cart().assignRetryAt = Infinity;
    for (const follower of window.NpcFollowing?.followers?.() || []) {
      if (follower.mode !== 'follow') continue;
      if (cart().occupants.some(o => o?.id === follower.id)) continue;
      const index = def().seats.findIndex((s, i) => !s.drives && !seatOccupied(i));
      if (index < 0) return; // No room: extras keep following on foot.
      const walker = deps.findWalker?.(follower.id);
      if (walker?.animalDef || walker?.rec?.dead || walker?.rec?.deceased || walker?.rec?.talkOnly) continue;
      // No walker yet (portrait unspawned, still crossing maps) or one who
      // cannot be yanked into a seat right now — asleep, unconscious/blacked
      // out, downed, captured, prone, or busy (talking/carried: the shared
      // interaction policy owns those reasons) — retries on the catch-up
      // cadence instead of never boarding.
      if (!walker?.root || walker.area !== rig.area || walker._downed || walker.prone || walker.tzatzulCapturedBy
        || window.NpcInteractionPolicy?.isSleeping?.(walker)
        || window.NpcInteractionPolicy?.unavailableReason?.(walker)) {
        cart().assignRetryAt = performance.now() + 500;
        continue;
      }
      const at = seatWorld(index), pos = walker.root.position;
      if (Math.hypot(at.x - pos.x, at.z - pos.z) > PASSENGER_BOARD_RANGE) {
        cart().assignRetryAt = performance.now() + 500; // Catch-up boarding once they're in range and we slow down.
        continue;
      }
      cart().occupants[index] = { id: follower.id, kind: follower.kind, walker, phase: 'boarding', t: 0,
        from: { x: pos.x, y: pos.y, z: pos.z }, spot: null, queued: false, paused: false,
        scheduleTarget: { area: rig.area, c: Math.floor(at.x), r: Math.floor(at.z), pose: 'sit',
          activity: 'riding in the wagon', stationId: 'wagon-seat:' + def().seats[index].id,
          run: false, overrideOwner: 'wagon-passengers' } };
      walker._wagonSeatIndex = index;
      walker.catchup = 1;
      window.FurnitureTableSystem?.setSeatTarget?.(follower.id, null);
    }
  }
  function releaseOccupant(index) {
    const entry = cart().occupants[index];
    if (!entry) return;
    cart().occupants[index] = null;
    const walker = entry.walker;
    if (walker && walker._wagonSeatIndex === index) {
      walker._wagonSeatIndex = null;
      walker._seatedPose = undefined;
      if (String(walker._seatedStationKey || '').startsWith('wagon-seat:')) walker._seatedStationKey = null;
      walker.resetRouteState?.();
    }
    cart().assignRetryAt = 0; // A freed seat can take the next follower on the next pass.
  }
  // Open ground beside the wagon near a seat, staggered longitudinally so
  // several followers don't stack on one spot.
  function passengerAlightSpot(index) {
    const s = def().seats[index], a = axle(rig.sim), h = rig.sim.wagonHeading;
    const side = s.right < 0 ? -1 : 1;
    for (const dist of [1.5, 2.2, 3]) {
      for (const sign of [side, -side]) {
        const x = a.x + Math.cos(h) * s.fwd - Math.sin(h) * sign * dist;
        const z = a.z + Math.sin(h) * s.fwd + Math.cos(h) * sign * dist;
        if (!blocked(x, z, 0.3, a.x, a.z)) return { x, z };
      }
    }
    const at = seatWorld(index);
    return { x: at.x, z: at.z };
  }
  function clearOccupants(placeBeside) {
    for (let index = 0; index < cart().occupants.length; index++) {
      const entry = cart().occupants[index];
      if (!entry) continue;
      if (placeBeside && rig && entry.walker?.root && entry.walker.area === rig.area
        && rig.area === deps.getCurrentArea()) {
        const spot = passengerAlightSpot(index);
        entry.walker.root.position.x = spot.x;
        entry.walker.root.position.z = spot.z;
        entry.walker.root.position.y = deps.surfaceY(spot.x, spot.z);
      }
      releaseOccupant(index);
    }
  }
  // Per-frame validation is O(occupants) with no allocation: queue or start
  // alighting, drop stale claims, and re-run assignment only on events.
  function updatePassengers() {
    if (!rig) return;
    if (followed()) seatOthersFollowers();
    const changed = refreshFollowerModes();
    const settled = !cart().wallTravel && !crossing && Math.abs(rig.sim.speed) < PASSENGER_ALIGHT_SPEED
      && Math.abs(rig.sim.roll) <= 0.3 && !rig.sim.air;
    // One combat scan per pass (it walks every hostile), only at a settled
    // stop where it can change anything, and only with occupants aboard or
    // an assignment due — never per occupant, never idle.
    const assignDue = driving() && (changed || performance.now() >= cart().assignRetryAt);
    const combatAtStop = settled && (assignDue || cart().occupants.some(o => o)) && !!deps.isCombatActive?.();
    for (let index = 0; index < cart().occupants.length; index++) {
      const entry = cart().occupants[index];
      if (!entry) continue;
      const walker = entry.walker;
      if (walker?.rec?.dead || walker?.rec?.deceased) {
        if (cart().wallTravel) continue; // Body rides in its seat until solid ground, never dropped off the face.
        // Dying seated: the body comes to rest on the ground beside the
        // wagon, not released at seat height inside its footprint.
        if (walker.root && walker.area === rig.area && rig.area === deps.getCurrentArea()) {
          const spot = passengerAlightSpot(index);
          walker.root.position.x = spot.x;
          walker.root.position.z = spot.z;
          walker.root.position.y = deps.surfaceY(spot.x, spot.z);
        }
        releaseOccupant(index); continue;
      }
      if (!walker?.root || (walker.area !== rig.area && !crossing)) { releaseOccupant(index); continue; }
      // Alight when the player leaves the reins, the follower stops
      // following (dismiss/wait/date end), or combat starts at a stop —
      // a moving wagon is the cover, so combat never ejects at speed.
      const desired = entry.remote && followed() ? coop().npcSeat(index) !== entry.id : !driving() || followerModes.get(entry.id) !== 'follow' || combatAtStop;
      entry.queued = desired && !settled;
      if (desired && settled && entry.phase !== 'alighting') {
        entry.phase = 'alighting'; entry.t = 0; entry.paused = false;
        entry.from = { x: walker.root.position.x, y: walker.root.position.y, z: walker.root.position.z };
        entry.spot = passengerAlightSpot(index);
      } else if (!desired && entry.phase === 'alighting') {
        entry.phase = 'boarding'; entry.t = 0; // Player retook the reins: climb back in.
        entry.from = { x: walker.root.position.x, y: walker.root.position.y, z: walker.root.position.z };
        entry.spot = null;
      }
    }
    if (assignDue) assignFollowers(combatAtStop);
  }
  // Co-op: the follower NPCs riding with the other player who drives.
  function seatOthersFollowers() {
    for (let index = 0; index < def().seats.length; index++) {
      const id = coop().npcSeat(index);
      if (!id || cart().occupants[index]) continue;
      const walker = deps.findWalker?.(id);
      if (!walker?.root || walker.area !== rig.area || walker._wagonSeatIndex != null) continue;
      cart().occupants[index] = { id, kind: 'npc', walker, phase: 'boarding', t: 0, from: { x: walker.root.position.x, y: walker.root.position.y, z: walker.root.position.z }, spot: null, queued: false, paused: false, remote: true,
        scheduleTarget: { area: rig.area, c: 0, r: 0, pose: 'sit', activity: 'riding in the wagon', stationId: 'wagon-seat:' + def().seats[index].id, run: false, overrideOwner: 'wagon-passengers' } };
      walker._wagonSeatIndex = index;
    }
  }
  const smooth01 = t => t * t * (3 - 2 * t);
  function passengerRootTarget(index, walker, out) {
    seatWorldInto(index, out);
    const posterior = Number(walker.legs?.standingPosteriorY);
    const scaleY = Number(walker._npcCharacterRigRoot?.scale?.y);
    out.y -= Number.isFinite(posterior) && posterior > 0
      ? posterior * (Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1) : 0.32;
    return out;
  }
  // Walker-update early return (mirrors FamilyBabyFollow): the wagon owns a
  // claimed follower's root, seated pose and facing until they alight.
  function updatePassengerWalker(walker, dt) {
    const index = walker?._wagonSeatIndex;
    if (index == null || !rig) return false;
    const entry = cart().occupants[index];
    if (!entry || entry.walker !== walker || !walker.root) return false;
    const pos = walker.root.position;
    const at = passengerRootTarget(index, walker, passengerSeatAt);
    const seatY = seatWorldInto(index, passengerSeatRaw).y;
    if (entry.phase === 'boarding') {
      entry.t += dt / PASSENGER_BOARD_SECONDS;
      const k = smooth01(Math.min(1, entry.t));
      pos.x = entry.from.x + (at.x - entry.from.x) * k;
      pos.y = entry.from.y + (at.y - entry.from.y) * k;
      pos.z = entry.from.z + (at.z - entry.from.z) * k;
      if (entry.t >= 1) entry.phase = 'seated';
    } else if (entry.phase === 'alighting' && !crossing && !cart().wallTravel
      && Math.abs(rig.sim.speed) < PASSENGER_ALIGHT_SPEED) {
      if (entry.paused) {
        // Resuming after the wagon rolled on: the old from/spot are stale
        // world points behind us, so restart the hop from the seat as it
        // stands now to a fresh spot beside it.
        entry.paused = false; entry.t = 0;
        entry.from = { x: pos.x, y: pos.y, z: pos.z };
        entry.spot = passengerAlightSpot(index);
      }
      entry.t += dt / PASSENGER_BOARD_SECONDS;
      const k = smooth01(Math.min(1, entry.t));
      const groundY = deps.surfaceY(entry.spot.x, entry.spot.z);
      pos.x = entry.from.x + (entry.spot.x - entry.from.x) * k;
      pos.y = entry.from.y + (groundY - entry.from.y) * k;
      pos.z = entry.from.z + (entry.spot.z - entry.from.z) * k;
      if (entry.t >= 1) { releaseOccupant(index); return true; }
    } else {
      if (entry.phase === 'alighting') entry.paused = true; // Held in the seat at speed; resume recomputes (above).
      pos.x = at.x; pos.y = at.y; pos.z = at.z; // Seated pin (also pauses alighting at speed).
    }
    entry.seatedPose ||= { seatY: 0, normalDeg: 0, footprintHalfDepth: 0.18, anchorZ: 0 };
    entry.seatedPose.seatY = seatY;
    walker._seatedPose = entry.seatedPose;
    walker._seatedStationKey = 'wagon-seat:' + def().seats[index].id;
    walker._moveSpeedTiles = 0;
    entry.scheduleTarget.area = rig.area;
    entry.scheduleTarget.c = Math.floor(pos.x);
    entry.scheduleTarget.r = Math.floor(pos.z);
    walker.currentScheduleTarget = entry.scheduleTarget;
    walker.applyFacingDeadzone?.(-(rig.sim.wagonHeading - (def().seats[index].yaw || 0)) + Math.PI / 2, 1);
    walker.legs?.update?.(dt, 0, false, walker._seatedPose);
    if (walker.groundShadow) {
      walker.groundShadow.position.y = deps.surfaceY(pos.x, pos.z) - pos.y + 0.02;
    }
    walker._legsPrevX = pos.x; walker._legsPrevZ = pos.z;
    return true;
  }
  function aimedSeat() {
    const p = deps.player, px = p.x / deps.TILE, pz = p.y / deps.TILE;
    const reins = aimedReins(px, pz);
    if (reins !== null) return reins;
    // A sideways wagon can still be driven; only ordinary seating needs a level bed.
    if (Math.abs(rig.sim.roll) > 0.3) return null;
    const near = def().seats.map((s, index) => ({ index, at: seatWorld(index) }))
      .filter(c => !taken(c.index) && Math.hypot(c.at.x - px, c.at.z - pz) <= SEAT_REACH);
    if (!near.length) return null;
    for (const c of near) c.box = seatBox(c.at, 0.25, 0.45);
    const hit = window.InteractionTargeting?.focusCandidates(near, 40)?.candidate;
    if (hit) return hit.index;
    const aim = deps.aimPoint?.();
    if (!aim) return null;
    let best = null, range = SEAT_AIM;
    for (const c of near) {
      const d = Math.hypot(c.at.x - aim.x, c.at.z - aim.z);
      if (d < range) { best = c.index; range = d; }
    }
    return best;
  }
  function repairStage() {
    if (!rig?.record || !wagonBroken()) return { ok: false, message: 'The wagon is not broken.' };
    const inv = deps.inventory;
    const key = (Number(inv?.pineLog) || 0) > 0 ? 'pineLog' : (Number(inv?.shadewoodLog) || 0) > 0 ? 'shadewoodLog' : null;
    if (!key) return { ok: false, message: 'Repair needs wood in your inventory.' };
    const stage = window.WagonUpgrades.repairStage(rig.record);
    if (!stage) return { ok: false, message: 'The wagon is not broken.' };
    const saved = window.WagonGarage?.setHealth?.(rig.record.id, { health: stage.health, repairWood: stage.repairWood });
    if (!saved?.ok) return { ok: false, message: 'The repair could not be saved.' }; // Wood spent only on permanent progress.
    inv[key] -= 1; deps.clampInventoryStack?.(key);
    Object.assign(rig.record, { health: stage.health, repairWood: stage.repairWood });
    applyUpgradeStats(); refreshHud();
    return { ok: true, message: stage.done ? 'The wagon is repaired.' : `Repair ${stage.wood}/10 wood.` };
  }
  function onBlast(blast) {
    takeBlast(blast);
    coop()?.noteBlast(blast);
  }
  function takeBlast(blast) {
    if (!followed()) { blastJolt(blast); blastDamage(blast); }
    for (const w of driven) if (!w.mirror) withWagon(w, () => { blastJolt(blast); blastDamage(blast); });
  }
  // Blast damage only: every blast source emits WorldEvents 'blast' with damage.
  function blastDamage(event) {
    if (!rig?.record || event?.scope !== rig.area || event.sourceId === 'smashed-crate') return; // Melee crate-smashing is not blast damage.
    // Distance to the wagon body segment (hitch to bed rear), not just the hitch point;
    // a blast far above/below the wagon does not reach it.
    const h = rig.sim.wagonHeading, rearX = rig.sim.x - Math.cos(h) * 1.6, rearZ = rig.sim.z - Math.sin(h) * 1.6;
    const segX = rearX - rig.sim.x, segZ = rearZ - rig.sim.z;
    const t = Math.max(0, Math.min(1, ((event.x - rig.sim.x) * segX + (event.z - rig.sim.z) * segZ) / (segX * segX + segZ * segZ || 1)));
    const dist = Math.hypot(event.x - (rig.sim.x + segX * t), event.z - (rig.sim.z + segZ * t));
    if (Number.isFinite(event.y) && Math.abs(event.y - (rig.group?.position.y ?? event.y)) > 2.5) return;
    const result = window.WagonUpgrades?.applyBlast(rig.record, Number(event.damage) || 0, dist, Number(event.radius) || 0);
    if (!result) return;
    if (!rig.driven) window.WagonGarage?.setHealth?.(rig.record.id, { health: result.health, repairWood: result.repairWood });
    Object.assign(rig.record, { health: result.health, repairWood: result.repairWood });
    applyUpgradeStats();
    if (rig.driven) { if (result.broke) deps.showToast('The wagon\'s wheels shatter!', true); return; }
    deps.showToast(result.broke ? `${rig.record.name} breaks down — its wheels shatter! Hold interact with wood to repair (0/10).`
      : `${rig.record.name} takes blast damage (${Math.ceil(result.health)}/${result.max}).`, !result.broke);
  }
  // The world interactable for the seat being looked at, in the shape furniture seats use.
  function seatInteraction() {
    if (window.Mounts?.rideState === 'mounted') return leapInteraction(); // From the saddle the only wagon offer is the leap.
    if (rig?.record && wagonBroken() && rig.area === deps.getCurrentArea() && !seated()
      && deps.player._freeJump?.phase !== 'air' && (window.Mounts?.rideState || 'none') === 'none') {
      const dx = deps.player.x / deps.TILE - rig.sim.x, dz = deps.player.y / deps.TILE - rig.sim.z;
      const aim = deps.aimPoint?.();
      const aimDist = aim ? Math.hypot(aim.x - rig.sim.x, aim.z - rig.sim.z) : 0;
      if (Math.hypot(dx, dz) <= 3.2 && aimDist <= 2.2) { // Aimed at the chassis; anywhere on it counts.
      const wood = Math.min(10, Number(rig.record.repairWood) || 0);
      return { id: 'wagon-repair', promptRoot: rig.parts?.wagon,
        getButtons: () => [{ icon: '🪵', label: `Hold to Repair Wagon (${wood}/10 wood)`, action: 'obj_interact', style: 'primary', allowed: true, worldInteraction: true, requiresHold: true, holdSeconds: 1.2, holdTargetId: 'wagon-repair:' + rig.record.id, promptRoot: rig.parts?.wagon }],
        onAction: () => repairStage() };
      }
    }
    if (!rig || cart().wallTravel || rig.area !== deps.getCurrentArea() || seated()) return null; // No boarding mid-wall, reins included.
    if (deps.player._freeJump?.phase === 'air' || (window.Mounts?.rideState || 'none') !== 'none') return null;
    const index = aimedSeat();
    if (index === null) return null;
    const promptRoot = rig.seatMarks[index];
    return {
      id: `wagon-seat:${index}`, promptRoot,
      getButtons: () => [{ ...(def().seats[index].drives ? { icon: '🛞', label: 'Take reins' } : { icon: '💺', label: 'Sit' }), action: 'obj_sit', style: 'primary', allowed: true, worldInteraction: true, promptRoot }],
      onAction: action => action === 'obj_sit' || action === 'obj_interact' ? takeSeat(index) : { ok: false, message: 'Unknown action.' },
    };
  }
  function takeSeat(index) {
    if (cart().wallTravel) return { ok: false, message: 'Wait until the wagon is on solid ground.' }; // Ground XZ proximity never takes the reins off a face.
    if (!rig || rig.area !== deps.getCurrentArea() || seated() || !def().seats[index]) return { ok: false, message: 'Cannot sit right now.' };
    if (taken(index)) return { ok: false, message: 'That seat is taken.' };
    if (def().seats[index].drives) {
      if (deps.player._freeJump) window.PlayerJump?.release?.('took the reins');
      deck = null; seat = index;
      if (rig.record) coop()?.claim();
      cart().heldBack = 0; cart().presses = {}; cart().tipped = false;
      cart().intent = rig.sim.heading; cart().rebase = true;
      syncClaims(); placeRider(); refreshHud();
      assignFollowers(); // Following NPCs hop into free passenger seats.
      return { ok: true, message: 'You take the reins.' };
    }
    if (Math.abs(rig.sim.roll) > 0.3) return { ok: false, message: 'Wait until the wagon levels.' };
    const source = {
      live() {
        if (passenger !== index || !rig || rig.area !== deps.getCurrentArea()) return null;
        const at = seatWorld(index);
        return { x: at.x, y: at.y, z: at.z, facingRad: rig.sim.wagonHeading - (def().seats[index].yaw || 0) };
      },
      canStand: () => passenger === index && !cart().wallTravel && Math.abs(rig.sim.roll) <= 0.3,
      stand() {
        if (passenger !== index || cart().wallTravel) return;
        passenger = null; movingSeat = false; // game.js ended its own sit to call this.
        intoBed(index);
      },
    };
    passenger = index;
    const before = deck; deck = null;
    const result = deps.beginMovingSeat(source);
    if (!result.ok) { passenger = null; deck = before; return result; }
    movingSeat = true;
    syncClaims(); refreshHud();
    return result;
  }
  // Getting up from any seat puts you on your feet in the bed.
  function intoBed(index) {
    const s = def().seats[index];
    deck = window.WagonDeck.create(s.fwd - 0.3, s.right);
    carry.lastX = NaN; duckT = Infinity;
    cart().presses = {}; cart().tipped = false;
    syncClaims(); placeRider(); refreshHud();
  }
  // Up from the reins; anything driving carries on by itself.
  function standUp() {
    if (!riding() || cart().wallTravel) return false;
    if (Math.abs(rig.sim.roll) > 0.3) return refuse('You cannot stand in a tipped wagon. Hop off, or wait until it levels.');
    const index = seat;
    seat = null;
    intoBed(index);
    return true;
  }

  // ── Cargo ────────────────────────────────────────────────────────
  const cargoPoint = () => {
    if (standing()) return deck;
    const s = seated() ? def().seats[seatIndex()] : null;
    return s ? { u: s.fwd, w: s.right } : { u: -0.5, w: 0 };
  };
  function nearestSlot(filled) {
    const from = cargoPoint();
    let best = -1, range = Infinity;
    CARGO.forEach((spot, i) => {
      if (!filled && i >= cargoLimit()) return; // Rack spots need the upgrade; unloading always allowed.
      const d = Math.hypot(spot.u - from.u, spot.w - from.w);
      const available = filled ? !!rig.cargo[i] : !rig.cargo[i] && !rig.cargoData?.[i];
      if (available && d < range) { best = i; range = d; }
    });
    return best;
  }
  const canReachCargo = () => !!rig && !cart().wallTravel && !rig.pendingUnhitch && rig.world === deps.worldId() && rig.area === deps.getCurrentArea() && (aboard() || nearWagon());
  // Called by the burden drop action: puts the carried burden in the bed instead of on the ground.
  function loadBurden() {
    if (!canReachCargo()) return false;
    const i = nearestSlot(false);
    if (i < 0) return false;
    const burden = window.Shattercasks?.placeHeldBurdenOnSurface?.(rig.anchors[i], 'wagon-bed', !!rig.record);
    if (!burden) return false;
    if (rig.record) {
      const prepared = window.Shattercasks.prepareWagonBurden(burden);
      const cargo = rig.cargoData.slice(); // Candidate slots; do not publish until storage accepts both sides.
      cargo[i] = prepared?.snapshot;
      if (!prepared || !commitCargo(cargo, prepared.source)) {
        window.Shattercasks.rebindRegisteredBurden?.(burden);
        window.Shattercasks.retrievePlacedBurden(burden, rig.anchors[i]);
        deps.showToast('Could not save the cargo. It is still in your hands.', false);
        return true; // Consume Action 2 rather than dropping the burden onto the ground.
      }
      window.Shattercasks.commitWagonBurden(burden, prepared);
    }
    rig.cargo[i] = burden;
    if (burden.payloadId) window.PersistentBurdens?.captureCarryChange?.(burden); // Only after the wagon's durable cargo commit succeeds.
    deps.showToast(`Loaded ${burden.displayName} onto the wagon.`, true);
    return true;
  }
  const cargoInReach = () => canReachCargo() && rig.cargo.some(Boolean);
  function unloadCargo() {
    if (!cargoInReach()) return false;
    const i = nearestSlot(true);
    if (i < 0) return false;
    const beforeRetrieve = rig.record ? () => {
      const cargo = rig.cargoData.slice(); // Retrieval cannot succeed unless the saved slot is removed.
      cargo[i] = null;
      if (commitCargo(cargo)) return true;
      deps.showToast('Could not save the cargo removal. Try again.', false);
      return false;
    } : null;
    if (!window.Shattercasks?.retrievePlacedBurden?.(rig.cargo[i], rig.anchors[i], beforeRetrieve)) return false;
    rig.cargo[i] = null;
    return true;
  }
  // Live cargo with its world position, for deliveries and thieves.
  function cargoEntries() {
    if (!rig || rig.area !== deps.getCurrentArea()) return [];
    return rig.cargo.flatMap((burden, i) => burden ? [{ burden, slot: i, ...worldOf(CARGO[i].u, CARGO[i].w) }] : []);
  }
  // Empties the slot holding this burden, saved first. The caller owns the burden afterwards.
  function releaseCargo(burden) {
    const i = rig?.cargo.indexOf(burden) ?? -1;
    if (i < 0) return false;
    if (rig.record) {
      const cargo = rig.cargoData.slice();
      cargo[i] = null;
      if (!commitCargo(cargo)) return false;
    }
    rig.cargo[i] = null;
    return true;
  }
  function commitCargo(cargo, source = null) {
    if (!rig?.record || rig.world !== deps.worldId()) return false;
    if (!window.WagonGarage.saveCargo(rig.world, rig.record.id, cargo, source)) return false;
    coop()?.noteCargo(rig.record.id, rig.cargoShared, cargo);
    rig.cargoShared = cargo.slice();
    rig.cargoData = cargo;
    rig.record.cargo = cargo.slice();
    rig.cargoDirty = false;
    return true;
  }
  function saveCargo() {
    if (!rig?.record) return true;
    if (commitCargo(rig.cargoData.slice())) return true;
    rig.cargoDirty = true;
    rig.cargoRetryAt = performance.now() + 1000;
    return false;
  }
  function flushCargoBeforeUnloading() {
    // Snapshot armed items' remaining fuse when stowing the wagon.
    rig.cargo.forEach((b, i) => {
      if (b && Number.isFinite(b.fuseSeconds)) {
        rig.cargoData[i] = window.Shattercasks.snapshotWagonBurden(b);
        rig.cargoDirty = true;
      }
    });
    return !rig.cargoDirty || saveCargo();
  }
  function clearCargoSlot(i, write = true) {
    rig.cargo[i] = null;
    if (rig.record) {
      rig.cargoData[i] = null;
      rig.cargoDirty = true;
      if (write) saveCargo();
    }
  }
  function cargoDestroyed(burden) {
    // Destruction is an event, so a reload immediately after impact cannot
    // bring back the object. trackCargo also handles external detachments.
    const i = rig?.cargo.indexOf(burden) ?? -1;
    if (i >= 0) clearCargoSlot(i);
  }
  function cargoRegistryReset(areaId = null) {
    if (rig && (!areaId || areaId === rig.area)) rig.cargoRegistryDirty = true;
  }
  function restoreCargo() {
    if (!rig || rig.area !== deps.getCurrentArea() || rig.scene !== deps.getActiveScene()) return;
    if (rig.cargoRegistryDirty) {
      rig.cargoRegistryDirty = false;
      rig.cargo.forEach((burden, i) => {
        if (!burden || burden.exploded || burden.group?.parent !== rig.anchors[i]) return;
        if (window.Shattercasks?.rebindRegisteredBurden?.(burden)) return;
        if (rig.record || rig.world !== deps.worldId()) {
          window.Shattercasks?.suspendWagonBurden?.(burden);
          rig.cargo[i] = null; // Keep the saved slot, retry its factory.
          rig.cargoRetryAt = 0;
        }
      });
    }
    if (!rig.record) return;
    const owner = rig, now = performance.now();
    if (now < owner.cargoRetryAt) return;
    if (owner.cargoDirty && !saveCargo()) return;
    owner.cargoRetryAt = now + 1000;
    if (!owner.cargoData.some((data, i) => data && !owner.cargo[i] && !owner.cargoRestoring.has(i))) return;
    owner.cargoData.forEach((data, i) => {
      if (!data || owner.cargo[i] || owner.cargoRestoring.has(i)) return;
      const anchor = owner.anchors[i], scene = owner.scene, area = owner.area, pending = owner.cargoRestoring;
      const current = () => rig === owner && owner.world === deps.worldId() && owner.scene === scene && owner.area === area
        && owner.cargoRestoring === pending && owner.cargoData[i] === data
        && deps.getCurrentArea() === area && deps.getActiveScene() === scene;
      pending.add(i);
      Promise.resolve(window.Shattercasks?.restoreWagonBurden?.(data, anchor, current)).then(burden => {
        if (burden && current()) owner.cargo[i] = burden;
        else if (burden) window.Shattercasks?.suspendWagonBurden?.(burden);
      }).catch(error => {
        window.__farmLog?.('[wagon] cargo restore failed: '+error.message, 'warn');
      }).finally(() => pending.delete(i));
    });
  }
  // Loads ride along: keep their hit volumes and tile where the wagon is, and forget any that burst or left.
  function trackCargo(moved) {
    let changed = false; // Batch detachments into one cargo save.
    for (let i = 0; i < CARGO.length; i++) {
      const burden = rig.cargo[i];
      if (!burden) continue;
      if (burden.exploded || burden.group?.parent !== rig.anchors[i]) { clearCargoSlot(i, false); changed = true; continue; }
      if (rig.record && rig.cargoData[i]?.id !== burden.id) {
        rig.cargoData[i] = window.Shattercasks.snapshotWagonBurden(burden);
        rig.cargoDirty = true; changed = true;
      }
      if (!moved) continue;
      cargoWorld ||= new window.THREE.Vector3();
      const at = window.WagonDeck.point(rig.parts.wagon, CARGO[i].u, CARGO[i].w, cargoWorld);
      burden.col = Math.floor(at.x); burden.row = Math.floor(at.z);
      window.Shattercasks?.refreshBurdenBounds?.(burden);
    }
    if (rig.cargoDirty && (changed || performance.now() >= rig.cargoRetryAt)) saveCargo();
  }
  function mountAnchors() {
    rig.anchors ||= CARGO.map((spot, i) => {
      const anchor = new window.THREE.Group();
      anchor.name = `wagonCargo${i}`;
      anchor.position.set(spot.u, window.WagonDeck.TOP, spot.w);
      return anchor;
    });
    rig.anchors.forEach(anchor => rig.parts.wagon.add(anchor));
    rig.seatMarks = def().seats.map(s => {
      const mark = new window.THREE.Group();
      mark.name = `wagonSeat:${s.id}`;
      mark.position.set(s.fwd, s.height, s.right);
      rig.parts.wagon.add(mark);
      return mark;
    });
  }

  // The one way a passenger seat ends from the wagon side: game.js's
  // moving-seat sit is ended exactly once however the player got out
  // (hop off, grab/death, send-home, area change, prone launch, swap).
  // Clearing `passenger` alone leaked the sit, which kept pinning the
  // player to a seat nobody was in. Idempotent: safe on every exit path.
  function endMovingSeatOnce() {
    if (!movingSeat) return;
    movingSeat = false;
    deps.endMovingSeat?.();
  }
  function clearPassengerSeat() { passenger = null; endMovingSeatOnce(); }

  function leave() {
    if (cart().wallTravel) return refuse('Wait until the wagon is on solid ground.');
    window.WagonReinsMenu?.close?.();
    if (!aboard()) return false;
    const T = deps.TILE;
    const side = (standing() ? deck.w : def().seats[seatIndex()].right) < 0 ? -1 : 1;
    const spot = besideWagon(side, [1.5, 2.2]);
    if (!spot && rig.area === deps.getCurrentArea()) return refuse('No room to get down.');
    seat = null; clearPassengerSeat(); deck = null;
    rig.sim.cruising = false; rig.sim.boost = 0;
    syncClaims();
    deps.player.vx = 0; deps.player.vy = 0;
    if (spot && rig.area === deps.getCurrentArea()) { deps.player.x = spot.x * T; deps.player.y = spot.z * T; }
    refreshHud();
    return true;
  }

  // Involuntary exit (tzatzul grab, death): clear seat/deck state in place without moving the player —
  // whoever took them owns their position now. The reins camera profile, camera target, peek zoom and
  // camera colliders all derive from aboard state each frame, so clearing it here restores regular
  // framing on the next camera solve with no separate bookkeeping. The cart carries on its course.
  function forceLeave() {
    window.WagonReinsMenu?.close?.();
    if (cart().wallTravel) cart().wallTravel.driverless = true; // Grab/death/prone: rig slides itself to the base (wagonWallStep).
    if (!aboard()) return false;
    seat = null; clearPassengerSeat(); deck = null; sideZoom = 0;
    syncClaims(); refreshHud();
    return true;
  }

  // The mount button: up from the reins, or down from the bed. Getting on is the seats' and the jump's business.
  function handleToggleMount() {
    if (cart().wallTravel) return true; // No standing or hopping off mid-wall.
    if (riding()) { standUp(); return true; }
    if (standing()) { leave(); return true; }
    return passenger !== null; // Seated like any chair: no mounting from here.
  }

  function nextDraft() {
    if (rig?.record) return; // Owned wagons get their animal from the farm menu.
    const keys = deps.mountableKinds(); // The dev wagon tries every species that comes in a Large, rideable size.
    draftKey = keys[(keys.indexOf(draftKey) + 1) % keys.length] || draftKey;
    if (rig) {
      if (cart().wallTravel) clearWallToGround(true);
      rig.sim.draft = draftFor(draftKey);
      releaseAnimal();
      rig.animal = makeAnimal(rig.sim);
      rebuildModel();
      pose(0);
    }
    refreshHud();
  }


  // ── Draft swap & temporary livery (session overrides) ───────────
  // The farm draft assignment (rig.livestock / record.livestockId) and the
  // current livery (record finish/paint/overpass) are never overwritten from
  // the reins: a swapped-in stable mount and a worn livery live only on the
  // rig, so savePark/restore/send-home/reload revert automatically.
  const effectiveRecord = () => (rig?.tempLivery
    ? window.WagonLiveries.applyToRecord(rig.record, rig.tempLivery.snapshot) : rig?.record);
  const tempLiveryFor = wagonId => (rig?.record?.id === wagonId ? rig.tempLivery : null);
  // Every stable id currently embodied at the wagon: hitched override,
  // incoming run-in, and animals still running off. Summon/stow guards use
  // this so a transition animal can never be duplicated.
  const draftBusyIds = () => [...new Set([rig?.draftOverride?.stableId, ...(cart().swapController?.busyIds?.() || [])].filter(Boolean))];

  // Area change mid-swap: the run-in cannot finish there, so its descriptor
  // takes the shafts immediately instead of leaving the wagon animal-less.
  function cancelSwapRestore() {
    if (!cart().swapController?.busy()) return;
    const descriptor = cart().swapController.state.descriptor;
    cart().swapController.cancel();
    rig.swapLead = null;
    if (!rig.animal) {
      rig.animal = makeAnimal(rig.sim, descriptor?.stableId ? descriptor : rig.livestock);
      rig.draftOverride = descriptor?.stableId ? descriptor : null;
      rig.sim.draft = draftFor(descriptor?.stableId ? descriptor.kind : rig.livestock?.kind);
      if (rig.area === deps.getCurrentArea()) { rebuildModel(); pose(0); }
      else rig.stale = true; // Rebuilt honoring the override on return.
    }
  }

  function poseSwapEntity(entity, at, heading, dt) {
    entity.x = at.x * deps.TILE; entity.y = at.z * deps.TILE;
    entity.groupRot = -heading + Math.PI / 2;
    deps.updateCreatureAnimFrame(entity, dt, true);
    deps.updateCreatureMesh(entity, dt, heading);
    const group = entity.avatarRef?.group?.position;
    if (group) {
      group.x = at.x; group.z = at.z;
      entity.groundShadow?.position.set(at.x, entity.groundShadow.position.y, at.z);
    }
    if (entity._ringHud) entity._ringHud.visible = false;
  }

  function ensureSwapController() {
    cart().swapController ||= window.WagonDraftSwap.createController({
      positionOf: entity => ({ x: entity.x / deps.TILE, z: entity.y / deps.TILE }),
      moveEntity: poseSwapEntity,
      despawn: entity => deps.despawnCreature(entity),
      hitchSlot: () => {
        const lead = rig.swapLead || def().hitchToAnimal;
        return { x: rig.sim.x + Math.cos(rig.sim.heading) * lead, z: rig.sim.z + Math.sin(rig.sim.heading) * lead };
      },
      onHitch: (entity, descriptor, resumeCruise) => {
        rig.animal = entity;
        rig.swapLead = null;
        rig.draftOverride = descriptor?.stableId ? descriptor : null;
        rig.sim.draft = draftFor(descriptor.kind);
        rebuildModel(); applyUpgradeStats(); pose(0);
        if (resumeCruise && !wagonBroken() && riding()) rig.sim.cruising = true;
        deps.showToast(`${descriptor.name} takes the shafts.`, true);
        refreshHud();
      },
    });
    return cart().swapController;
  }

  function canSwapDraft() {
    if (!rig?.record) return { ok: false, reason: 'Only an owned wagon can swap its draft animal.' };
    if (!riding() || rig.area !== deps.getCurrentArea()) return { ok: false, reason: 'Take the reins first.' };
    if (cart().swapController?.busy()) return { ok: false, reason: 'Animals are already changing.' };
    if (cart().wallTravel) return { ok: false, reason: 'Finish climbing before swapping animals.' };
    if (wagonBroken()) return { ok: false, reason: 'Repair the wagon before swapping animals.' };
    if (crossing || rig.pendingUnhitch) return { ok: false, reason: 'Wait until the wagon settles.' };
    if (rig.sim.air) return { ok: false, reason: 'Wait until the wagon lands.' };
    if (Math.abs(rig.sim.roll) > 0.3 || rig.sim.squeeze > 0) return { ok: false, reason: 'Level the wagon first.' };
    if (rig.sim.speed < -0.05) return { ok: false, reason: 'Stop reversing first.' };
    return { ok: true };
  }

  const stableRole = entry => window.CreatureGenetics?.stableEntryRole?.(entry) || 'companion';
  const stableIsBaby = entry => !!(window.AnimalGrowth?.isBaby?.(entry) ?? window.LivestockNursery?.isBaby?.(entry));

  // Preflight everything before detaching: a refused swap changes nothing.
  function swapDraft(stableId) {
    const gate = canSwapDraft();
    if (!gate.ok) return refuse(gate.reason);
    let descriptor;
    if (stableId) {
      const entry = (deps.stableEntries?.() || []).find(candidate => candidate.id === stableId);
      const check = window.WagonDraftSwap.eligibility(entry && { ...entry, baby: stableIsBaby(entry) }, stableRole(entry));
      if (!check.ok) return refuse(check.reason);
      if (rig.draftOverride?.stableId === stableId) return refuse(`${entry.name} is already between the shafts.`);
      descriptor = { stableId: entry.id, kind: entry.kind, name: entry.name || deps.creatureLabel(entry.kind), genotype: entry.genotype ? structuredClone(entry.genotype) : null };
    } else {
      if (!rig.draftOverride) return refuse('The farm animal is already between the shafts.');
      if (!rig.livestock) return refuse('No farm animal is assigned to this wagon.');
      descriptor = { stableId: null, kind: rig.livestock.kind, name: rig.livestock.name || deps.creatureLabel(rig.livestock.kind), genotype: rig.livestock.genotype ? structuredClone(rig.livestock.genotype) : null };
    }
    const poseNow = { x: rig.sim.x, z: rig.sim.z, heading: rig.sim.heading };
    const preferred = Math.random() < 0.5 ? -1 : 1;
    // Validate run-in spawn and run-off ground before detaching anything:
    // neither animal materializes or veers through buildings/water/cliffs.
    let side = 0, spawnAt = null;
    for (const candidateSide of [preferred, -preferred]) {
      const plan = window.WagonDraftSwap.plan(poseNow, candidateSide);
      const spawn = window.WagonDraftSwap.spawnCandidates(poseNow, candidateSide)
        .find(at => !blocked(at.x, at.z, 0.45, poseNow.x, poseNow.z));
      if (spawn && !blocked(plan.runOffTarget.x, plan.runOffTarget.z, 0.45, poseNow.x, poseNow.z)) {
        side = candidateSide; spawnAt = spawn; break;
      }
    }
    if (!spawnAt) return refuse('No clear ground for animals to change here.');
    const incoming = makeAnimal(rig.sim, descriptor);
    if (!incoming) return refuse('That animal could not come to the wagon.');
    poseSwapEntity(incoming, spawnAt, Math.atan2(poseNow.z - spawnAt.z, poseNow.x - spawnAt.x), 0);
    const outgoing = rig.animal;
    const outgoingId = rig.draftOverride?.stableId || null;
    rig.animal = null;
    rig.swapLead = incoming.wagonLead;
    const resumeCruise = !!rig.sim.cruising;
    rig.sim.cruising = false; rig.sim.boost = 0; cart().presses = {}; cart().tipped = false;
    if (!ensureSwapController().begin({ outgoing, outgoingId, incoming, descriptor, pose: poseNow, resumeCruise, side })) {
      deps.despawnCreature(incoming);
      rig.animal = outgoing; rig.swapLead = null;
      return refuse('Animals are already changing.');
    }
    deps.showToast(`${descriptor.name} is coming to take the shafts…`, true);
    return true;
  }

  function applyTempLivery(livery) {
    if (!rig?.record) return refuse('Only an owned wagon can wear a livery.');
    if (!riding() || rig.area !== deps.getCurrentArea()) return refuse('Take the reins first.');
    rig.tempLivery = livery
      ? { id: livery.id, name: livery.name, snapshot: window.WagonLiveries.snapshotOf(livery) } : null;
    rebuildModel(); pose(0);
    deps.showToast(livery ? `Wearing “${livery.name}” for now.` : 'Back to the current livery.', true);
    return true;
  }

  function openDraftLiveryMenu() {
    if (!riding() || !rig?.record || window.WagonReinsMenu?.isOpen) return false;
    window.WagonReinsMenu.open({
      // Gate and roster are recomputed on every render: the wagon keeps
      // cruising under the latched panel, so open-time state goes stale.
      // Only the visible tab's data is built.
      data: tab => {
        const base = { wagonName: rig.record.name, draft: null, liveries: null };
        if (tab === 'livery') {
          base.liveries = {
            collection: window.WagonLiveries.collection(),
            tempId: rig.tempLivery?.id || null,
            dyeHex: dyeId => window.DyeSystem?.getById?.(dyeId)?.hex,
          };
          return base;
        }
        const gate = canSwapDraft();
        const entries = deps.stableEntries?.() || [];
        const mounts = entries.filter(entry => stableRole(entry) === 'mount' && !entry.stowed)
          .map(entry => ({ entry: { ...entry, baby: stableIsBaby(entry) }, role: 'mount', label: deps.creatureLabel(entry.kind) }));
        base.draft = {
          farmName: rig.livestock?.name || deps.creatureLabel(rig.livestock?.kind || ''),
          overrideId: rig.draftOverride?.stableId || null,
          mounts, stowedCount: entries.filter(entry => stableRole(entry) === 'mount' && entry.stowed).length, canSwap: gate.ok, swapReason: gate.reason || '',
        };
        return base;
      },
      onAction: action => {
        if (action.type === 'swap-mount') return swapDraft(action.entry.id);
        if (action.type === 'restore-farm') return swapDraft(null);
        if (action.type === 'apply-livery') return applyTempLivery(action.livery);
        if (action.type === 'revert-livery') return applyTempLivery(null);
        return false;
      },
      onBack: () => { // Return to the latched wagon wheel.
        window.NpcCommandWheel?.openCustom?.(wheelSource());
        window.NpcCommandWheel?.release?.(false);
      },
    });
    return true;
  }

  function seatWorldInto(index, out) {
    const s = def().seats[index];
    if (cart().wallTravel && rig.parts.wagon.matrixWorld) {
      if (rig._matrixDirty) { rig.parts.wagon.updateMatrixWorld?.(); rig._matrixDirty = false; }
      // Wagon origin already carries -drop; seat local height is s.height (drop counted once).
      const e = rig.parts.wagon.matrixWorld.elements, lx = s.fwd, ly = s.height, lz = s.right;
      out.x = e[0]*lx + e[4]*ly + e[8]*lz + e[12];
      out.y = e[1]*lx + e[5]*ly + e[9]*lz + e[13];
      out.z = e[2]*lx + e[6]*ly + e[10]*lz + e[14];
      return out;
    }
    const a = axle(rig.sim), h = rig.sim.wagonHeading;
    const tilt = Math.sin(rig.parts.wagon.rotation.z) * s.fwd; // Riders see-saw with the bed.
    const height = s.height - rig.parts.drop;
    const roll = rig.sim.roll + rig.sim.rockRoll, beam = def().beamHeight, up = height - beam;
    const right = up * Math.sin(roll) + s.right * Math.cos(roll); // ...and swing round with it.
    const lift = up * Math.cos(roll) - s.right * Math.sin(roll) - up + 0.35 * Math.abs(Math.sin(rig.sim.roll));
    out.x = a.x + Math.cos(h) * s.fwd - Math.sin(h) * right;
    out.z = a.z + Math.sin(h) * s.fwd + Math.cos(h) * right;
    out.y = (rig.sim.lift[2].y ?? deps.surfaceY(a.x, a.z)) + height + tilt + lift + (rig.shake || 0);
    return out;
  }
  function seatWorld(index = seatIndex()) { return seatWorldInto(index, { x: 0, y: 0, z: 0 }); }
  const braced = () => standing() && Math.abs(rig.sim.roll) > 0.3; // Tipping through a gap: hang on until it levels.
  function riderWorld() {
    if (seated()) return seatWorld();
    window.WagonDeck.stance(deck, rig.parts.wagon, deckBody);
    const climb = sideClimb();
    if (climb) deckBody.y += climb.rise; // Up against a side board, looking over it (see sideClimb).
    return deckBody;
  }
  function placeRider() {
    const at = riderWorld(), p = deps.player;
    p.x = at.x * deps.TILE; p.y = at.z * deps.TILE;
    p.vx = 0; p.vy = 0; p.dodging = false; p.dodgeT = 0; // Lunges are ticked by playerLunge: contained by the boards, strikes still land.
  }

  // ── Unstuck ──────────────────────────────────────────────────────
  // Any driver's way out of a jam: hop the whole rig to nearby clear ground, turned toward the longest open run.
  function unstick() {
    if (!driving() || cart().swapController?.busy()) return false;
    const wall = cart().wallTravel; cart().wallTravel = null; // Search from the wall pose; restored below if nowhere clear.
    const from = rig.sim, level = deps.surfaceY(from.x, from.z);
    let best = null;
    for (let dist = 1; dist <= 10; dist++) {
      if (best && best.run >= 8 && dist > best.dist + 2) break; // Near and roomy is enough.
      for (let turn = 0; turn < 16; turn++) {
        const x = from.x + Math.cos(turn * Math.PI / 8) * dist, z = from.z + Math.sin(turn * Math.PI / 8) * dist;
        for (let spin = 0; spin < 8; spin++) {
          const heading = from.heading + spin * Math.PI / 4;
          if (!fits(x, z, heading) || window.WagonSim.circles(def(), x, z, heading, heading).some(c => sealed(c.x, c.z, c.r))) continue;
          const run = openRun(x, z, heading);
          const score = run + (env.onRoad(x, z) ? 2 : 0) - dist * 0.4 - Math.abs(deps.surfaceY(x, z) - level) * 3 - (spin ? 0.1 : 0);
          if (!best || score > best.score) best = { x, z, heading, run, dist, score };
        }
      }
    }
    if (!best) { cart().wallTravel = wall; return refuse('No clear ground nearby to pull the wagon onto.'); }
    const { wheat } = from;
    Object.assign(from, window.WagonSim.create(best.x, best.z, best.heading, from.def, from.draft), { wheat });
    cart().landed = 0; cart().heldBack = 0; cart().presses = {}; cart().tipped = false;
    cart().intent = best.heading; cart().rebase = true;
    pose(0);
    for (const entry of cart().occupants) if (entry) { entry.phase = 'seated'; entry.spot = null; }
    trackCargo(true);
    placeRider();
    deps.faceCameraAlong(best.heading);
    savePark();
    deps.showToast('The wagon is clear.', true);
    return true;
  }

  // From another seat: straight to the empty reins, or down off the wagon.
  function leaveSeatFor(next, allowTipped = false) {
    if (passenger === null || !rig || cart().wallTravel || rig.area !== deps.getCurrentArea() || (!allowTipped && Math.abs(rig.sim.roll) > 0.3)) return false;
    endMovingSeatOnce(); // `passenger` stays set so next() (leave/takeSeat) still sees the rider aboard.
    return next();
  }
  function takeReins() {
    const index = def().seats.findIndex(s => s.drives); // Validate the destination before leaving the passenger seat.
    if (index < 0) return false;
    return leaveSeatFor(() => { passenger = null; return takeSeat(index).ok; }, true);
  }
  // Seat swapping from the hold-X wheel, from any seat including the reins. One guard for option
  // generation and execution: destination exists, isn't the current seat, no crossing/unhitch in
  // flight, and passenger destinations need a level wagon (the reins stay reachable while tipped,
  // matching boarding). Cargo never blocks a swap: cargo spots sit behind the rear bench and a
  // direct swap never enters the bed. A follower's seat is never a swap
  // destination: it simply doesn't appear on the wheel.
  function canSwapTo(index) {
    return !!rig && !cart().wallTravel && rig.area === deps.getCurrentArea() && seated() && !!def().seats[index]
      && index !== seatIndex() && !taken(index) && !crossing && !rig.pendingUnhitch
      && (def().seats[index].drives || Math.abs(rig.sim.roll) <= 0.3);
  }
  function swapSeat(index) {
    if (!canSwapTo(index)) return false; // Validate the destination before leaving the current seat.
    const from = seatIndex(), wasDriving = riding();
    if (passenger !== null) clearPassengerSeat();
    else { seat = null; cart().presses = {}; cart().tipped = false; cart().heldBack = 0; } // Cruising/boost survive: the animal carries on.
    if (takeSeat(index).ok) return true;
    // beginMovingSeat refused (dialogue/harvest/mounted): restore the old seat rather than
    // leaving the player aboard but seatless, which would drop them out of wagon update.
    if (wasDriving) { seat = from; syncClaims(); placeRider(); refreshHud(); }
    else if (!takeSeat(from).ok) intoBed(from);
    return false;
  }
  const seatSwapOptions = () => def().seats
    .map((s, index) => ({ s, index }))
    .filter(({ index }) => canSwapTo(index))
    .map(({ s, index }) => s.drives
      ? { id: 'reins', icon: '🛞', label: 'Take reins', run: () => swapSeat(index) }
      : { id: `seat:${s.id}`, icon: '💺', label: `Sit: ${s.label}`, run: () => swapSeat(index) });

  // ── Riding controls ──────────────────────────────────────────────
  // Holding Action 3 aboard opens the shared command wheel; Dodge and Jump are the mount's accelerate and jump.
  function wheelSource() {
    return {
      owner: WHEEL_OWNER, debugId: WHEEL_OWNER, lockReason: 'Choosing a wagon action',
      centerLabel: () => 'Wagon',
      blocked: () => !seated(),
      options: () => [
        ...seatSwapOptions(),
        { id: 'off', icon: '🦶', label: 'Hop off', run: () => riding() ? leave() : leaveSeatFor(leave) },
        ...(riding() ? [
          ...(rig?.record ? [{ id: 'draft-livery', icon: '🐴', label: 'Draft & Livery', run: openDraftLiveryMenu }] : []),
          { id: 'unstuck', icon: '🧭', label: 'Unstuck', run: unstick },
          ...(rig?.record ? [] : [{ id: 'swap', icon: '🐾', label: 'Swap animal', run: nextDraft }]),
          ...(!rig?.record || deps.canSummon() ? [{ id: 'remove', icon: '✖', label: rig?.record ? 'Send home' : 'Remove', run: remove }] : []),
        ] : []),
      ],
    };
  }
  const wheelOpen = () => window.NpcCommandWheel?.activeSource?.()?.owner === WHEEL_OWNER;
  function cancelHold() { if (wheelHold !== null) clearTimeout(wheelHold); wheelHold = null; }
  function pressWheel() {
    if (window.WagonReinsMenu?.isOpen) return; // The latched panel owns Action 3 until Back.
    if (wheelOpen()) { window.NpcCommandWheel.commit(); return; }
    cancelHold();
    wheelHold = setTimeout(() => { wheelHold = null; window.NpcCommandWheel?.openCustom?.(wheelSource()); },
      window.InputHoldTiming?.thresholdMs?.(320) ?? 320);
  }
  function releaseWheel(detail) {
    cancelHold();
    if (wheelOpen()) window.NpcCommandWheel.release(detail?.canceled);
  }
  // A passenger sits as on any chair, where game.js owns the controls: it puts this in the Action 3 slot and
  // sends the hold back here.
  const passengerControl = () => (passenger !== null && rig && rig.area === deps.getCurrentArea()
    ? { icon: '🛞', label: 'Hold: wagon', action: 'wagon_wheel', style: 'secondary', allowed: true } : null);
  function passengerWheel(actionId, phase) {
    if (phase === 'press') pressWheel(); else releaseWheel({ canceled: phase !== 'release' });
    return true;
  }
  function press(action) { if (driving() && !cart().wallTravel && !wagonBroken() && !cart().swapController?.busy()) cart().presses[action] = true; return true; } // No queued jump/surge fires on wall exit.

  function syncClaims() {
    if (ridden() && rig !== ridden()) return; // The wagon the player stands on speaks for them.
    const want = aboard() && rig.area === deps.getCurrentArea() ? (riding() ? 'seat' : standing() ? 'bed' : false) : false;
    if (want === claimed) return;
    const registry = window.WorldActionInputClaims;
    if (!registry?.setClaims) return;
    claimed = want;
    if (want !== 'seat') {
      cancelHold();
      if (wheelOpen()) window.NpcCommandWheel.close();
      registry.clearClaims(WHEEL_OWNER);
      return; // In the bed everything works as on the ground, except that a roll ducks in place (duckInstead).
    }
    registry.setClaims(WHEEL_OWNER, [
      { actionId: 'action1', label: 'Stand', hudIcon: '🧍', showInArch: true, priorityClass: 'mounted', onPress: () => true, onRelease: detail => { if (!detail?.canceled) standUp(); } },
      { actionId: 'action3', label: 'Hold: wagon', hudIcon: '🛞', showInArch: true, priorityClass: 'equippedUtility', onPress: pressWheel, onRelease: releaseWheel },
      { actionId: 'dodge', label: 'Accelerate wagon', priorityClass: 'mounted', onPress: () => press('accelerate') },
      { actionId: 'jump', label: 'Jump wagon', priorityClass: 'mounted', onPress: () => press('jump') },
      { actionId: 'crouch', label: 'Tip wagon', priorityClass: 'mounted', onPress: () => { if (driving() && !cart().wallTravel && !cart().swapController?.busy()) cart().tipped = !cart().tipped; return true; } },
    ]);
  }

  // The path the draft animal has caught on to (js/path-follow.js), as a course to steer, or null.
  function pathCourse() {
    const sim = rig.sim, follow = window.PathFollow;
    if (!follow) return null;
    if (!sim.cruising || sim.speed < 0.3 || sim.air) { follow.reset(cart().pathFollower); return null; }
    const lead = def().hitchToAnimal; // The animal leads, so it is what reads the path.
    return follow.course(cart().pathFollower, (x, z) => env.onRoad(x, z), sim.x + Math.cos(sim.heading) * lead, sim.z + Math.sin(sim.heading) * lead,
      sim.heading, 3 + sim.speed * 0.25);
  }

  // Mount-style reins, but nothing runs on by itself: straight forward follows the camera; in shoulder view
  // left/right turn on the spot until forward is held; otherwise the stick names a world direction; back brakes,
  // then reverses.
  function driverInput(dt) {
    const sim = rig.sim;
    if (wagonBroken()) { cart().presses = {}; return { steer: 0, tip: false, brake: true, cruiseSpeed: 0.0001 }; }
    const out = { steer: 0, tip: cart().tipped, cruiseSpeed: rig.stats?.cruiseSpeed ?? def().cruiseSpeed, ...cart().presses };
    cart().presses = {};
    const keys = deps.getKeyboardVector();
    let ix = 0, iy = 0;
    if (!wheelOpen() && !window.WagonReinsMenu?.isOpen) { ix = keys.active ? keys.x : deps.input.x; iy = keys.active ? keys.y : deps.input.y; }
    const back = iy > 0.2 && iy >= Math.abs(ix);
    const forward = iy < 0 && Math.abs(ix) <= -iy * FORWARD_SLOPE;
    const length = Math.hypot(ix, iy);
    const strength = length > 0.001 ? (keys.active ? 1 : Math.min(1, length)) : 0;
    if (length > 0.001) { ix /= length; iy /= length; }

    if (back) {
      window.PathFollow?.reset(cart().pathFollower);
      cart().heldBack = sim.speed <= 0.05 ? cart().heldBack + dt : 0;
      out.brake = sim.speed > 0.05;
      out.reverse = cart().heldBack > 0.15 || sim.speed < -0.05;
      out.steer = Math.abs(ix) < 0.18 ? 0 : ix * 0.35; // Reversing steers the wagon itself: keep it gentle.
      cart().intent = sim.heading;
      return out;
    }
    cart().heldBack = 0;
    if (strength > 0.01) window.PathFollow?.reset(cart().pathFollower);
    // Stick let go while running: follow the path it has caught on to, else hold the course, so a detour comes
    // back to it and never swings the camera.
    if (strength <= 0.01) {
      const path = pathCourse();
      if (path !== null) cart().intent = path;
      else if (!sim.cruising || Math.abs(wrap(cart().intent - sim.heading)) > 2) cart().intent = sim.heading;
      out.course = cart().intent;
      out.hands = false;
      return out;
    }
    const previousIntent = cart().intent; // Distinguish a new direction from holding course through a detour.
    const relative = deps.isShoulderSurfMode();
    out.drive = !relative || iy < -0.2;
    if (forward) {
      const bearing = deps.cameraFacingAngleRad();
      if (Number.isFinite(bearing)) { cart().intent = wrap(bearing); cart().rebase = true; }
    } else if (relative) {
      const lateral = ix * strength;
      if (Math.abs(lateral) >= REIN_DEADZONE) out.steer = Math.sign(lateral) * (Math.abs(lateral) - REIN_DEADZONE) / (1 - REIN_DEADZONE);
      cart().intent = wrap(sim.heading + out.steer * 0.5);
      return out;
    } else {
      cart().intent = Math.atan2(iy, ix);
    }
    return window.WagonSim.courseReins(sim, cart().intent, previousIntent, out);
  }

  // ── Roll in the bed ──────────────────────────────────────────────
  // There is no room to roll: the accepted dodge (stamina and i-frames already granted) becomes a sudden duck in
  // place, with a smooth return to standing. The planted feet make the knees take it.
  const DUCK_DOWN = 0.08, DUCK_SECONDS = 0.55, DUCK_DEPTH = 0.45; // Depth as a share of hip height.
  let duckT = Infinity;
  function duckInstead() {
    const p = deps.player;
    window.FeyIllusions?.endDodge?.(p);
    p.dodging = false; p.dodgeT = 0; // Keeps invulnUntil: the protection without the travel.
    duckT = 0;
  }
  function duckDrop() {
    if (duckT >= DUCK_SECONDS) return 0;
    const back = clamp((duckT - DUCK_DOWN) / (DUCK_SECONDS - DUCK_DOWN), 0, 1);
    return (duckT < DUCK_DOWN ? duckT / DUCK_DOWN : 1 - back * back * (3 - 2 * back)) * DUCK_DEPTH * deps.hipHeight();
  }

  // ── Jumping off the bed ──────────────────────────────────────────
  // The game's own jump has just started: take it up to bed height and give it the wagon's momentum, so it leaves
  // from the planks and can come back down on them.
  function unground() {
    const p = deps.player, flight = p._freeJump;
    const at = riderWorld(), from = { x: at.x, y: at.y, z: at.z };
    deck = null; duckT = Infinity;
    refreshHud();
    if (p.climbing || !flight || !window.PlayerJump?.beginFlight) return; // A grabbed ledge owns the body now.
    window.PlayerJump.beginFlight({
      x: from.x, z: from.z, y: from.y, vy: flight.vy, safeX: from.x, safeZ: from.z, vx: carry.x, vz: carry.z,
    }, { source: 'free jump' });
  }

  // ── Looking over the side ────────────────────────────────────────
  // From inside the bed, walking to a side board climbs it the way a barricade's back ramp does: the nearer the
  // edge, the higher the body rises, until the hips are just over the boards, and the camera pulls in to see past
  // them. The outside of the boards is plain solid wagon: no climb and no peek from the ground. Walking and
  // dodging never cross a side; wagon combat below contains lunges/knockback at the boards, and an ordinary jump clears it.
  const SIDE_RAMP = 0.14;                  // Tiles of bed width the climb rises over, ending at the side boards. Narrower than the seat-exit offset (|w| ~0.27 of halfW 0.42), so standing up from a seat never triggers the peek; only walking to the board does.
  const SIDE_RISE = 0.6, SIDE_ZOOM = 0.42;  // Highest climb, and the share of camera distance given up at the top.
  const HIPS_OVER = 0.06;
  let sideZoom = 0;
  const climbAt = { share: 0, rise: 0, bedY: 0 }; // Reused result: read it before the next call.
  const cargoObstacles = []; // Reused walk-obstacle list: live cargo plus reserved restoring slots, rebuilt in place each frame.
  // The side boards: the thin tall pieces along the bed's edges. { face: |w| of their outer face, top: local height }.
  function sideBoards() {
    if (rig.parts.sides) return rig.parts.sides;
    let face = 0, top = -Infinity, inner = Infinity;
    for (const box of rig.parts.body) {
      const w = (box.minW + box.maxW) / 2;
      if (box.wheel || box.maxW - box.minW > 0.15 || Math.abs(w) < 0.4) continue;
      face = Math.max(face, Math.abs(box.minW), Math.abs(box.maxW));
      inner = Math.min(inner, Math.abs(box.minW), Math.abs(box.maxW));
      top = Math.max(top, box.maxY);
    }
    return (rig.parts.sides = { face, top, inner });
  }
  // The peek from the bed, or null: not standing in it (seated, or outside the wagon entirely), mid-bed, or the
  // cart is tipped (braced riders hang on instead). Speed does not gate it: getting up from a seat and walking
  // to a board while the cart rolls under its own course is exactly when the peek is wanted. Early-outs before
  // touching anything whenever the player is not in the bed, which is every per-frame call from the ground, so
  // those allocate nothing.
  function sideClimb() {
    if (!standing() || rig.area !== deps.getCurrentArea()) return null;
    if (Math.abs(rig.sim.roll) > 0.3) return null; // Tipped through a gap: braced, not climbing.
    const bed = window.WagonDeck.BED, ramp = Math.min(SIDE_RAMP, bed.halfW);
    const share = ramp > 0 ? clamp((Math.abs(deck.w) - (bed.halfW - ramp)) / ramp, 0, 1) : 0;
    if (!share) return null;
    const { face, top } = sideBoards();
    if (!face) return null;
    const bedY = rig.parts.wagon.position.y + window.WagonDeck.TOP;
    // Rise only as far as the boards demand: a tall rider may already see over, and then the peek is the zoom.
    const most = clamp(rig.parts.wagon.position.y + top + HIPS_OVER - deps.hipHeight() - bedY, 0, SIDE_RISE);
    climbAt.share = share; climbAt.rise = most * share; climbAt.bedY = bedY;
    return climbAt;
  }
  // game.js and player-jump.js: the player's footing up against a side board, or null anywhere else. Callers pass
  // the player's position; the deck state is the authority, so it is not consulted.
  function sideFootingAt() {
    const climb = sideClimb();
    return climb ? climb.bedY + climb.rise : null;
  }
  // Camera-boom collision for the boards around a rider standing unseated in the bed, so aiming a ranged
  // weapon (shoulder camera) cannot sink the boom through the far side or under the bed: game.js appends
  // these to its occlusion list for the boom only, the BattleBarricades.addCameraObstacles pattern. Scoped
  // to standing() in this area — seated/reins cameras keep their own framing, and a showroom wagon (no rig)
  // never contributes. The meshes ride rig.parts.wagon, so raycasts track a moving/turning cart for free;
  // this only pushes cached refs. The peek composes: sideZoom shortens the boom and the climb raises the
  // look target, and a boom that still reaches the far board simply pulls in front of it.
  function addCameraObstacles(area, meshes) {
    if (!standing() || rig.area !== area) return meshes;
    for (const mesh of rig.parts.cameraObstacles || []) meshes.push(mesh);
    return meshes;
  }
  // ── Wagon combat ─────────────────────────────────────────────────
  // Rules live in js/vehicles/wagon-combat.js; this section owns the rig-side state. Enemies jump
  // into the bed and melee whoever is aboard (seated occupants included); the player must stand in
  // the bed to melee back (combat-input blocks weapon input while seated, with a Stand prompt).
  // A grounded lunge is contained by the boards, knockback treats a board as a wall with the
  // existing collision profile, and a prone knockdown aboard launches the body over the side.
  // This supersedes the old thrownOut: ordinary knockback/lunges no longer eject anyone.
  let seatedMeleeToastAt = 0;
  let lungeSerialSeen = 0, lungeLift = 0;
  const arcScratch = { x: 0, y: 0, z: 0 };
  const combat = () => window.WagonCombat;
  const bedY = () => rig.parts.wagon.position.y + window.WagonDeck.TOP;
  const localDir = (x, z) => { const h = rig.sim.wagonHeading; return { u: x * Math.cos(h) + z * Math.sin(h), w: -x * Math.sin(h) + z * Math.cos(h) }; };
  const worldDir = (u, w) => { const h = rig.sim.wagonHeading; return { x: u * Math.cos(h) - w * Math.sin(h), z: u * Math.sin(h) + w * Math.cos(h) }; };
  function worldOf(u, w) { const pose = bodyPose(), d = worldDir(u, w); return { x: pose.x + d.x, z: pose.z + d.z }; }
  const localOf = (x, z) => window.WagonBody.local(bodyPose(), x, z);

  function bedBlockers(except = null) {
    const out = [];
    CARGO.forEach((spot, i) => { if (rig.cargo[i] || rig.cargoData?.[i]) out.push({ u: spot.u, w: spot.w, r: 0.2, cargo: true }); });
    def().seats.forEach((s, i) => { if (seatOccupied(i)) out.push({ u: s.fwd, w: s.right, r: 0.22 }); });
    if (standing()) out.push({ u: deck.u, w: deck.w, r: 0.22 });
    for (const entry of cart().boarders) if (entry !== except) out.push({ u: entry.spot.u, w: entry.spot.w, r: 0.24 });
    return out;
  }
  function releaseBoarder(entry, beside) {
    const index = cart().boarders.indexOf(entry);
    if (index >= 0) cart().boarders.splice(index, 1);
    const c = entry.c;
    c._wagonAboard = false; c._wagonBoarding = false;
    const startY = c.shaftSupportY ?? (rig ? bedY() : null); // Bed/arc height the body leaves from.
    if (c.shaftSupportY != null && !c.isRuinSkeeri) c.shaftSupportY = null; // Bed height no longer owns the mesh.
    if (!beside || !rig || rig.area !== deps.getCurrentArea() || c.areaId !== rig.area) return;
    const side = entry.spot.w < 0 ? -1 : 1;
    const at = besideWagon(side, [1.5, 2.2, 3])
      || worldOf(clamp(entry.spot.u, window.WagonDeck.BED.minU, window.WagonDeck.BED.maxU), side * (sideBoards().face + 0.55));
    if (!(c.health > 0) || c._downed || c._knockbackLedgeFall) {
      // A corpse/downed body is placed on the ground (the fall owner never
      // ticks the dead, so an arc would hang it in the air); pinBoarders
      // already holds those aboard until the wagon slows. An existing fall
      // keeps its own landing.
      if (!c._knockbackLedgeFall) { c.x = at.x * deps.TILE; c.y = at.z * deps.TILE; }
      return;
    }
    // Alive and leaving (fled, leashed, retargeted, wagon sent home): hop
    // off over the side with the wagon's momentum through the existing
    // ledge-fall owner, instead of teleporting beside a moving cart and
    // dropping from bed height with no fall. dropWorld/Tiers stay 0: a
    // voluntary hop-off is not a knockback landing and prices no impact.
    const duration = 0.45, heading = rig.sim.wagonHeading;
    const carryTiles = rig.sim.speed * duration; // Land beside where the cart will be, keeping its momentum.
    const { top } = sideBoards();
    c._knockbackLedgeFall = {
      startX: c.x, startY: c.y,
      endX: (at.x + Math.cos(heading) * carryTiles) * deps.TILE,
      endY: (at.z + Math.sin(heading) * carryTiles) * deps.TILE,
      startSurfaceY: startY ?? deps.surfaceY(at.x, at.z), endSurfaceY: deps.surfaceY(at.x, at.z),
      visualSurfaceY: startY ?? deps.surfaceY(at.x, at.z),
      arcHeight: Math.max(0.12, bodyPose().y + top + 0.15 - (startY ?? bedY())),
      elapsed: 0, duration, dropWorld: 0, dropTiers: 0,
      dirX: side * -Math.sin(heading), dirY: side * Math.cos(heading),
    };
    c.knockbackT = 0; c.knockbackVX = 0; c.knockbackVY = 0; // The fall owns the body; no stale shove after landing.
    c.proneThrowT = 0; c.proneThrowVX = 0; c.proneThrowVY = 0;
    window.KnockbackCollisionImpact?.cancel?.(c);
  }
  function clearBoarders(beside) { while (cart().boarders.length) releaseBoarder(cart().boarders[0], beside); }

  // Decision tick, called from game.js's hostile loop for a chasing enemy whose target is the
  // local player (the only aboard occupant today; follower seats block spots but are not targeted).
  // Returns true when the jump commits and the wagon owns the enemy's movement until it lands.
  function considerBoarder(c, target) {
    if (!rig || cart().wallTravel || !isAboard(target) || crossing || rig.area !== deps.getCurrentArea()) return false; // No new cart().boarders mid-wall.
    if ((c.state !== 'chase' && !(c._raidBoarder && c.state === 'searching')) || Math.abs(rig.sim.roll) > 0.3 || rig.sim.air) return false;
    if (c.knockbackT > 0 || c.retreatT > 0 || c._enemyDodge || c._banditAction || c._animalAttack || c._banditLunging
      || c._knockbackLedgeFall || c._knockbackLedgeAir) return false; // A committed action (or hop-off fall) finishes first.
    const now = performance.now();
    if (now < (c._wagonBoardDecisionAt || 0)) return false;
    c._wagonBoardDecisionAt = now + combat().DECISION_S * 1000;
    if (!combat().eligible(c) || cart().boarders.length >= Math.max(1, combat().MAX_BOARDERS - (rig.stats?.boardingDefense || 0))) return false; // Boarding Spikes.
    const mounted = !!c.avatarRef?.riderMount;
    if (mounted && (c._holdBoarding || !window.BanditCombat?.canDismount?.(c))) return false; // Still shooting from the saddle, or its on-foot body is not built yet.
    const fromLocal = localOf(c.x / deps.TILE, c.y / deps.TILE);
    const spot = combat().freeSpot(window.WagonDeck.BED, bedBlockers(), fromLocal.w);
    if (!spot) return false;
    const at = worldOf(spot.u, spot.w);
    const dist = Math.hypot(at.x - c.x / deps.TILE, at.z - c.y / deps.TILE);
    const chaseTiles = (c.def?.chaseSpeed || c.def?.moveSpeed || 0) / deps.TILE;
    if (!combat().canAttempt({ boarders: cart().boarders.length, spot, dist, wagonSpeed: rig.sim.speed, chaseTiles, range: mounted ? combat().MOUNT_BOARD_RANGE : undefined })) return false;
    const entry = {
      c, phase: 'boarding', t: 0, dur: clamp(dist / Math.max(2.2, chaseTiles), 0.32, 0.7),
      from: { x: c.x / deps.TILE, y: deps.surfaceY(c.x / deps.TILE, c.y / deps.TILE), z: c.y / deps.TILE }, spot,
      pinX: null, pinZ: null, // Set by the landing pin; until then the reserved spot is the position.
    };
    if (mounted) { // Climbs off the animal's back straight into the jump; the animal runs on without its rider.
      const saddle = window.BanditCombat.saddleHeight(c);
      if (!window.BanditCombat.dismount(c, 'leapt onto a wagon')) return false;
      entry.from.y += saddle;
    }
    cart().boarders.push(entry);
    c._wagonBoarding = true;
    c.vx = 0; c.vy = 0;
    return true;
  }
  const ownsEnemy = c => !!c?._wagonBoarding;
  // The boarding jump: an arc onto the reserved spot, tracking the live wagon pose so a rolling
  // cart is landed on, not where it was. A hit mid-jump hands the body back to ordinary AI.
  function advanceOwnedEnemy(c, dt) {
    for (const w of driven) if (w.cart.boarders.some(e => e.c === c)) return withWagon(w, () => advanceBoarding(c, dt));
    return advanceBoarding(c, dt);
  }
  function advanceBoarding(c, dt) {
    const entry = cart().boarders.find(e => e.c === c);
    if (!entry) { c._wagonBoarding = false; return; }
    if (cart().wallTravel) return; // Committed arc holds until solid ground; never arcs onto a face pose.
    if (!rig || rig.area !== deps.getCurrentArea() || c.areaId !== rig.area || !(c.health > 0) || c.prone || c.knockbackT > 0
      || c.tzatzulCapturedBy) { // Grabbed mid-jump: the carrier owns the body; never arc it back to the bed.
      releaseBoarder(entry, false);
      return;
    }
    entry.t += dt / entry.dur;
    const at = worldOf(entry.spot.u, entry.spot.w);
    const to = { x: at.x, y: bedY(), z: at.z };
    const peakY = bodyPose().y + sideBoards().top + 0.25; // Clear the boards, then drop into the bed.
    const point = combat().arcPoint(entry.from, to, Math.min(1, entry.t), peakY, arcScratch);
    c.x = point.x * deps.TILE; c.y = point.z * deps.TILE;
    c.shaftSupportY = point.y;
    const quarry = c.targetPlayer || deps.player;
    c.facing = Math.atan2(quarry.y - c.y, quarry.x - c.x);
    if (entry.t >= 1) {
      entry.phase = 'aboard';
      c._wagonBoarding = false; c._wagonAboard = true;
      pinBoarder(entry, 0);
    }
  }
  // Keep one boarder in the bed after its ordinary AI moved it: clamp to the bed, step round
  // cargo, ride the wagon's motion. Knockback slides to a board and impacts there; prone launches
  // over the side (below). Enemy lunges are contained the same way: one aimed at an occupant never clears the far
  // board, so there is no enemy exit exception.
  // A bandit who is after someone outside goes to the side facing them and rises as the player does (sideClimb), to
  // strike or shoot over it, and is in reach while up there. Not whoever holds the reins.
  const PEEK_STEP = 1.8, PEEK_MELEE = 2.8, PEEK_SHOT = 12; // Tiles a second across the bed; how near the quarry has to be.
  function peekSide(entry) {
    const c = entry.c, quarry = c.targetPlayer || deps.player; // May be another window's player.
    if (!c.isBandit || entry.reins || c.state !== 'chase' || c.knockbackT > 0 || cart().wallTravel || Math.abs(rig.sim.roll) > 0.3) return 0;
    if (!(quarry.health > 0) || bedUnder(quarry) === rig) return 0;
    const to = localOf(quarry.x / deps.TILE, quarry.y / deps.TILE), dist = Math.hypot(to.u - entry.spot.u, to.w - entry.spot.w);
    const shoots = !!c.def?.rangedWeaponKey;
    if (dist > (shoots ? PEEK_SHOT : PEEK_MELEE)) return 0;
    if (Math.abs(to.w) <= sideBoards().inner) return shoots ? Math.sign(entry.peekSide || to.w || 1) : 0; // Off an end: no side to lean over, but up there a shot clears the boards.
    return Math.sign(to.w);
  }
  // Moves `at` and returns how far up this body is.
  function peekBoarder(entry, at, dt) {
    const side = peekSide(entry), bed = window.WagonDeck.BED, ramp = Math.min(SIDE_RAMP, bed.halfW);
    if (side) { // Feet planted along the bed.
      const want = side * bed.halfW, step = PEEK_STEP * dt;
      at.u = entry.spot.u;
      at.w = entry.spot.w + clamp(want - entry.spot.w, -step, step);
    }
    entry.peekSide = side;
    const share = side && at.w * side > 0 ? clamp((Math.abs(at.w) - (bed.halfW - ramp)) / ramp, 0, 1) : 0;
    entry.peek = share > (entry.peek || 0) ? share : Math.max(share, (entry.peek || 0) - dt * 5); // Up with the climb, down in a moment.
    const c = entry.c, hips = (Number(c.avatarRef?.legs?.standingPosteriorY) || 0.3) * (Number(c.avatarRef?.group?.scale?.y) || 1);
    return clamp(rig.parts.wagon.position.y + sideBoards().top + HIPS_OVER - hips - bedY(), 0, SIDE_RISE) * entry.peek;
  }
  function peekEntry(c) {
    if (!c?._wagonAboard) return null;
    const w = bedUnder(c);
    return w?.cart.boarders.find(entry => entry.c === c && entry.peekSide && entry.peek >= combat().PEEK_MAX_SHARE) || null;
  }
  function pinBoarder(entry, dt) {
    const c = entry.c, bed = window.WagonDeck.BED;
    if (cart().wallTravel) { // Ride the staged bed exactly; no AI delta, knockback slide or prone launch off a face.
      const at = window.WagonDeck.point(rig.parts.wagon, entry.spot.u, entry.spot.w, carryPoint ||= new window.THREE.Vector3());
      entry.pinX = at.x; entry.pinZ = at.z;
      c.x = at.x * deps.TILE; c.y = at.z * deps.TILE;
      c.shaftSupportY = at.y;
      deps.updateCreatureMesh?.(c, dt, c.facing);
      return;
    }
    if (c.prone && c.health > 0 && !c._downed && !c._deathTransitionStarted) { launchProneBoarder(entry); return; }
    // Bed-relative, not world-relative: entry.spot is where the body stands
    // in the bed, and only the movement its own AI/lunge/dodge made since
    // the last pin (world delta from pinX/pinZ, read in the wagon's current
    // frame) moves it within the bed. The wagon's own travel/turn since
    // that pin is not the body's movement — reading the stale world
    // position back through the moved wagon clamped a riding boarder to
    // the rear board instead of carrying it. Before the landing pin there
    // is no world anchor, so the reserved spot (already clear of cargo,
    // seats and bodies) stands as-is.
    let at = { u: entry.spot.u, w: entry.spot.w };
    if (entry.reins) { // Holding the reins: feet planted, shoves absorbed (being knocked prone still throws them off, above).
      c.knockbackT = 0; c.knockbackVX = 0; c.knockbackVY = 0;
    } else if (entry.pinX != null && Number.isFinite(c.x) && Number.isFinite(c.y)) {
      const step = localDir(c.x / deps.TILE - entry.pinX, c.y / deps.TILE - entry.pinZ);
      at.u += step.u; at.w += step.w;
    }
    if (c.knockbackT > 0 && dt > 0) {
      const push = localDir(c.knockbackVX, c.knockbackVY);
      const remaining = Math.hypot(c.knockbackVX, c.knockbackVY) * c.knockbackT / deps.TILE;
      const len = Math.hypot(push.u, push.w) || 1;
      const full = combat().slide(bed, at, push.u / len * remaining, push.w / len * remaining);
      const step = combat().slide(bed, at, push.u / deps.TILE * dt, push.w / deps.TILE * dt);
      at = { u: step.u, w: step.w };
      if (step.hit) {
        deps.sideImpact?.(c, full.deficit, c.knockbackVX, c.knockbackVY);
        c.knockbackT = 0; c.knockbackVX = 0; c.knockbackVY = 0;
        window.KnockbackCollisionImpact?.cancel?.(c);
        if (c.prone && c.health > 0) { entry.spot = at; launchProneBoarder(entry); return; } // Impact broke Footing: rule 5 takes over.
      }
    }
    const rise = c.health > 0 && !c._downed ? peekBoarder(entry, at, dt) : 0;
    at.u = clamp(at.u, bed.minU, bed.maxU);
    at.w = clamp(at.w, -bed.halfW, bed.halfW);
    CARGO.forEach((load, i) => { // Step round cargo; bodies and seats may be jostled.
      if (!rig.cargo[i] && !rig.cargoData?.[i]) return;
      let du = at.u - load.u, dw = at.w - load.w, d = Math.hypot(du, dw);
      const room = 0.38;
      if (d >= room) return;
      if (d <= 1e-5) { // Dead centre on the load: step back toward the spot the body came from.
        du = entry.spot.u - load.u; dw = entry.spot.w - load.w; d = Math.hypot(du, dw);
        if (d <= 1e-5) { du = 0; dw = load.w < 0 ? -1 : 1; d = 1; } // Cargo arrived under a standing body: out toward its own side.
      }
      at.u = clamp(load.u + du / d * room, bed.minU, bed.maxU);
      at.w = clamp(load.w + dw / d * room, -bed.halfW, bed.halfW);
    });
    entry.spot = at;
    const world = worldOf(at.u, at.w);
    entry.pinX = world.x; entry.pinZ = world.z; // Anchor for next frame's own-movement delta.
    c.x = world.x * deps.TILE; c.y = world.z * deps.TILE;
    c.shaftSupportY = bedY() + rise;
    deps.updateCreatureMesh?.(c, dt, c.facing); // Re-pose after the clamp so the mesh never draws past a board.
    restBoarderWeapon(c);
  }
  // A weapon carried in this wagon's bed, kept out of its planks and boards: js/vehicles/wagon-weapon-rest.js.
  const bedSpace = {};
  function restWeapon(holder, mesh, key, live) {
    const { inner, top } = sideBoards(), bed = window.WagonDeck.BED;
    if (!window.WagonWeaponRest || !Number.isFinite(inner)) return false;
    const gap = Math.max(0, inner - bed.halfW);
    Object.assign(bedSpace, { minU: bed.minU - gap, maxU: bed.maxU + gap, halfW: inner, floor: window.WagonDeck.TOP, rim: top });
    rig.parts.wagon.updateWorldMatrix(true, false);
    return window.WagonWeaponRest.rest(holder, mesh, rig.parts.wagon, bedSpace, window.HobunjiHandToolGrips?.primaryGripHolderPointForTool?.(key, 'melee'), live);
  }
  function restBoarderWeapon(c) {
    const holder = c._banditToolHolder;
    if (!holder?.children?.[0] || c.prone || !(c.health > 0)) return;
    const live = !!(c._banditToolTimeline?.live || c._banditAction || c._banditPreparedCharge || c._rangedAction || c._banditFlaskActionActive);
    restWeapon(holder, holder.children[0], c.avatarRef?.handRigAvatarRoot?.userData?.proceduralHandToolKey || c.def?.weaponKey, live);
  }
  // Called at the end of game.js's hostile loop, after boarders' ordinary AI has moved them.
  // This pass is also the registry's reaper: the hostile loop skips dead,
  // captured and off-area actors before advanceOwnedEnemy, so a boarder
  // killed/despawned/grabbed mid-boarding would otherwise stay registered
  // (and hold a cap slot) forever. Sweep those in both phases here; a
  // living boarding arc is left to advanceOwnedEnemy.
  function pinBoarders(dt) {
    pinBoardersHere(dt);
    for (const w of driven) withWagon(w, () => pinBoardersHere(dt));
    coop()?.pinCopies();
  }
  function pinBoardersHere(dt) {
    if (!cart().boarders.length) return;
    for (let i = cart().boarders.length - 1; i >= 0; i--) {
      const entry = cart().boarders[i], c = entry.c;
      if (c.tzatzulCapturedBy) { releaseBoarder(entry, false); continue; } // Grabbed in either phase: carrier owns it, no snap-back beside the cart, cap freed.
      if (!rig || rig.area !== deps.getCurrentArea() || c.areaId !== rig.area) { releaseBoarder(entry, false); continue; }
      if (entry.phase !== 'aboard') {
        // Mid-boarding and dead/downed/despawning: hand the body back in
        // place (advanceOwnedEnemy's own release), never arc a corpse in.
        if (!(c.health > 0) || c._downed || c._deathTransitionStarted) releaseBoarder(entry, false);
        continue;
      }
      if (!(c.health > 0) || c._downed || c._deathTransitionStarted) {
        // Corpse/downed body rides in the bed until the cart slows, then
        // comes to rest beside it — never teleported off at speed.
        if (!cart().wallTravel && Math.abs(rig.sim.speed) < 1.5 && !crossing) { releaseBoarder(entry, true); continue; }
        pinBoarder(entry, dt); continue;
      }
      if (entry.crew) { c.homeX = c.x; c.homeY = c.y; pinBoarder(entry, dt); continue; } // It is their wagon: only the crew's owner sends them off it.
      if (!cart().wallTravel && c._hopOffWagon) { c._hopOffWagon = false; releaseBoarder(entry, true); continue; } // Got what it came for (js/barrel-raiders.js).
      if (!cart().wallTravel && !anyoneAboard() && Math.abs(rig.sim.speed) < 1.5 && !crossing) { releaseBoarder(entry, true); continue; } // Nobody to fight: hop off (never mid-wall).
      if (!cart().wallTravel && ((c.state !== 'chase' && c.state !== 'searching') || (c.targetPlayer && c.targetPlayer !== deps.player && !isAboard(c.targetPlayer)))) { releaseBoarder(entry, true); continue; } // Leashed, fleeing or retargeted: the bed must not trap it.
      pinBoarder(entry, dt);
    }
  }
  // Prone aboard (enemy): added vertical movement over the side, then the existing ledge-fall
  // owner lands the body outside with its collision profile and normal prone recovery.
  function launchProneBoarder(entry) {
    const c = entry.c, bed = window.WagonDeck.BED;
    const at = { u: clamp(entry.spot.u, bed.minU, bed.maxU), w: clamp(entry.spot.w, -bed.halfW, bed.halfW) }; // Bed-relative spot, not the stale world position of a moved wagon.
    const start = worldOf(at.u, at.w);
    c.x = start.x * deps.TILE; c.y = start.z * deps.TILE; // The fall arc starts where the body rides now.
    const push = localDir(c.proneThrowVX || c.knockbackVX || 0, c.proneThrowVY || c.knockbackVY || 0);
    const sign = combat().proneSide(bed, at, push.w);
    const { face, top } = sideBoards();
    const landLocal = { u: clamp(at.u, bed.minU, bed.maxU), w: sign * (face + 0.55) };
    const land = worldOf(landLocal.u, landLocal.w);
    const duration = 0.55;
    const carryTiles = rig.sim.speed * duration; // Keep the wagon's momentum, so the body lands beside a moving cart.
    const heading = rig.sim.wagonHeading;
    c._knockbackLedgeFall = {
      startX: c.x, startY: c.y,
      endX: (land.x + Math.cos(heading) * carryTiles) * deps.TILE,
      endY: (land.z + Math.sin(heading) * carryTiles) * deps.TILE,
      startSurfaceY: bedY(), endSurfaceY: deps.surfaceY(land.x, land.z),
      visualSurfaceY: bedY(), arcHeight: Math.max(0.35, bodyPose().y + top - bedY() + 0.3),
      elapsed: 0, duration, dropWorld: Math.max(0, bedY() - deps.surfaceY(land.x, land.z)),
      dropTiers: 0, dirX: sign * -Math.sin(heading), dirY: sign * Math.cos(heading),
      popupCredit: c._knockbackCollisionImpact?.popupCredit === true,
    };
    c._knockbackLedgeFall.dropTiers = c._knockbackLedgeFall.dropWorld / 0.55;
    c.proneThrowT = 0; c.proneThrowVX = 0; c.proneThrowVY = 0;
    c.knockbackT = 0; c.knockbackVX = 0; c.knockbackVY = 0;
    releaseBoarder(entry, false);
  }

  // Prone aboard (player), from any seat or the bed: launch over the side with added vertical
  // movement, clearing seat/camera state the forceLeave way. Normal prone recovery runs outside.
  function launchPronePlayer() {
    if (cart().wallTravel) { forceLeave(); return true; } // Prone mid-wall: no side launch; rig slides driverless to the base.
    const p = deps.player, bed = window.WagonDeck.BED;
    const pos = standing() ? deck : { u: def().seats[seatIndex()].fwd, w: def().seats[seatIndex()].right };
    const push = localDir(p.proneThrowVX || p.knockbackVX || 0, p.proneThrowVY || p.knockbackVY || 0);
    const sign = combat().proneSide(bed, pos, push.w);
    const { face, top } = sideBoards();
    const out = worldDir(clamp(push.u, -0.6, 0.6), sign); // Over the side, keeping some of the throw's fore/aft share.
    const len = Math.hypot(out.x, out.z) || 1;
    const dirX = out.x / len, dirZ = out.z / len;
    const across = (face + 0.55 - sign * pos.w) / Math.max(0.5, Math.abs(localDir(dirX, dirZ).w));
    const wall = {
      dirX, dirZ, topY: bodyPose().y + top, across, clear: across,
      landY: deps.surfaceY(p.x / deps.TILE + dirX * across, p.y / deps.TILE + dirZ * across),
    };
    // Momentum: standing, `carry` is this frame's deck-spot velocity; seated
    // or driving it is stale from whenever the player last stood, so use the
    // wagon's current velocity instead (the enemy prone launch's carry).
    const heading = rig.sim.wagonHeading;
    const carryX = standing() ? carry.x : Math.cos(heading) * rig.sim.speed;
    const carryZ = standing() ? carry.z : Math.sin(heading) * rig.sim.speed;
    if (!window.WallTumble?.launch(wall, 'prone', carryX, carryZ, { hop: 4.4, prone: true })) return false;
    seat = null; clearPassengerSeat(); deck = null; duckT = Infinity; sideZoom = 0; lungeLift = 0;
    syncClaims(); refreshHud();
    return true;
  }

  // Player knockback aboard: slide in the bed until a board stops the body, then the existing
  // wood collision profile prices the lost travel. Seated, the seat braces the body: only a push
  // that would carry it through a side board impacts, and nothing moves.
  function playerKnockback(dt) {
    const p = deps.player;
    if (!(p.knockbackT > 0)) return;
    const consume = () => { p.knockbackT = 0; p.knockbackVX = 0; p.knockbackVY = 0; window.KnockbackCollisionImpact?.cancel?.(p); };
    if (braced()) { consume(); return; } // Hanging on through a tip: the shove is absorbed.
    const push = localDir(p.knockbackVX, p.knockbackVY);
    const remaining = Math.hypot(p.knockbackVX, p.knockbackVY) * p.knockbackT / deps.TILE;
    const len = Math.hypot(push.u, push.w) || 1;
    if (seated()) {
      const w = def().seats[seatIndex()].right;
      const excess = Math.abs(w + push.w / len * remaining) - window.WagonDeck.BED.halfW;
      if (excess > 0 && Math.sign(push.w) === Math.sign(w)) deps.sideImpact?.(p, excess, p.knockbackVX, p.knockbackVY);
      consume();
      return;
    }
    if (!standing()) return;
    const bed = window.WagonDeck.BED;
    const full = combat().slide(bed, deck, push.u / len * remaining, push.w / len * remaining);
    const step = combat().slide(bed, deck, push.u / deps.TILE * dt, push.w / deps.TILE * dt);
    deck.u = step.u; deck.w = step.w;
    if (step.hit) {
      deps.sideImpact?.(p, full.deficit, p.knockbackVX, p.knockbackVY);
      consume(); // May have broken Footing; the prone launch runs next tick.
    }
  }

  // Player lunge in the bed: contained by the boards unless peeking at max height or arcing clear
  // over a side (WagonCombat.lungeExit). The wagon ticks the lunge clock while aboard, mirroring
  // game.js's ease-out, because ordinary movement is skipped aboard.
  function playerLunge(dt) {
    const p = deps.player;
    if (!p.lunging) { lungeLift = 0; return; }
    if (seated() || !standing()) { p.lunging = false; p.lungeHopCurrent = 0; lungeLift = 0; return; }
    const bed = window.WagonDeck.BED;
    const dir = localDir(p.lungeDirX, p.lungeDirY);
    if (p._lungeSerial !== lungeSerialSeen) {
      lungeSerialSeen = p._lungeSerial;
      const { top } = sideBoards();
      const verdict = combat().lungeExit({
        bed, pos: deck, dirU: dir.u, dirW: dir.w, distance: (p.lungeDistancePx || 0) / deps.TILE,
        share: sideClimb()?.share || 0, pitch: p.lungeAimPitch || 0,
        verticalTravel: p.lungeVerticalTravelUnits || 0, hop: p.lungeHopUnits || 0,
        boardRise: bodyPose().y + top - bedY(),
      });
      if (verdict.exit) {
        const { face } = sideBoards();
        const across = (face + 0.55 - verdict.sideSign * deck.w) / Math.max(0.35, Math.abs(dir.w));
        const wall = {
          dirX: p.lungeDirX, dirZ: p.lungeDirY, topY: bodyPose().y + top, across, clear: across,
          landY: deps.surfaceY(p.x / deps.TILE + p.lungeDirX * across, p.y / deps.TILE + p.lungeDirY * across),
        };
        const hop = verdict.reason === 'clears-board' ? Math.max(3.2, Math.sin(p.lungeAimPitch || 0) * 6) : undefined;
        if (window.WallTumble?.launch(wall, 'lunge', carry.x, carry.z, { hop })) {
          deck = null; duckT = Infinity; sideZoom = 0; lungeLift = 0;
          syncClaims(); refreshHud();
          return;
        }
      }
    }
    if (window.LungeTargeting?.hasTargetInCone?.(p.lungeHitTest)) {
      p._lungeContact = true; // Strike from here, as the grounded lunge does.
      p.lunging = false; p.lungeHopCurrent = 0; lungeLift = 0;
      return;
    }
    const prior = 1 - Math.pow(p.lungeT / p.lungeDur, 3);
    const travelDt = Math.min(Math.max(0, dt), Math.max(0, p.lungeT));
    p.lungeT = Math.max(0, p.lungeT - travelDt);
    const f = 1 - p.lungeT / p.lungeDur;
    const eased = 1 - Math.pow(1 - f, 3);
    const stepTiles = (p.lungeDistancePx || 0) * Math.max(0, eased - prior) / deps.TILE;
    const moved = combat().slide(bed, deck, dir.u * stepTiles, dir.w * stepTiles);
    deck.u = moved.u; deck.w = moved.w;
    CARGO.forEach((load, i) => {
      if (!rig.cargo[i] && !rig.cargoData?.[i]) return;
      const du = deck.u - load.u, dw = deck.w - load.w, d = Math.hypot(du, dw), room = 0.38;
      if (d < room && d > 1e-5) { deck.u = clamp(load.u + du / d * room, bed.minU, bed.maxU); deck.w = clamp(load.w + dw / d * room, -bed.halfW, bed.halfW); }
    });
    p.lungeHopCurrent = (p.lungeHopUnits || 0) * Math.sin(eased * Math.PI);
    lungeLift = p.lungeHopCurrent + Math.max(0, p.lungeVerticalTravelUnits || 0) * Math.sin(Math.PI * f);
    if (p.lungeT <= 0) { p.lunging = false; p.lungeHopCurrent = 0; lungeLift = 0; }
  }

  // Is a side of a wagon between these two bodies? `from` and `to` are where they are, `y` how high they reach (js/combat/melee-cover.js). Blows never go through
  // the boards or, from the floor of the bed, over them: whoever stands in it has to be up at the top of the peek on that
  // side (or lunging clear above it), and is then in reach from there too. Those seated already sit above the sides, and
  // someone mounted or in the air reaches over them. Everyone inside the same wagon is on the same side.
  function stopsSwing(attacker, target, from, to) {
    const a = bedUnder(attacker), b = bedUnder(target);
    if (a === b) return false; // Neither in a wagon, or both in this one.
    return (a ? withWagon(a, () => sideCovers(attacker, to)) : false) || (b ? withWagon(b, () => sideCovers(target, from)) : false);
  }
  function bedUnder(actor) {
    if (actor === deps.player) return playerAboard() ? ridden() || ownWagon() : null;
    if (actor.coopSeat) return coop()?.rigOf(actor.coopSeat.key) || null;
    if (!actor._wagonAboard) return null;
    for (const w of driven) if (w.cart.boarders.some(entry => entry.c === actor)) return w;
    return ownWagon();
  }
  // Someone in the wagon being worked on, and where someone outside it is.
  function sideCovers(inside, other) {
    if (!rig?.parts) return false;
    const pose = bodyPose(), { top, inner } = sideBoards();
    if (other.y > pose.y + top) return false;
    const across = window.WagonBody.local(pose, other.x, other.z).w;
    if (inside.coopSeat) { // Another window's player or creature: seated, or up at a side by where they stand.
      const at = inside.coopSeat, bed = window.WagonDeck.BED, ramp = Math.min(SIDE_RAMP, bed.halfW);
      return at.seat < 0 && !((Math.abs(at.w) - (bed.halfW - ramp)) / ramp >= combat().PEEK_MAX_SHARE && across * Math.sign(at.w) > inner);
    }
    if (inside !== deps.player) return !(peekEntry(inside)?.peekSide * across > inner);
    if (seated()) return false;
    const rise = pose.y + top - bedY();
    if (lungeLift > rise) return false;
    const side = Math.sign(deck?.w || 0);
    return !((sideClimb()?.share || 0) >= combat().PEEK_MAX_SHARE && across * side > inner);
  }

  function playerCombatTick(dt) {
    const p = deps.player;
    if (!aboard() || !(p.health > 0) || p.tzatzulCapturedBy) return;
    if (p.prone) { launchPronePlayer(); return; }
    playerLunge(dt);
    if (aboard()) playerKnockback(dt);
  }
  // Seated melee is refused with a prompt, never an auto-stand: standing is Action 1 / the arch.
  function noteSeatedMelee() {
    const now = performance.now();
    if (!seated() || now - seatedMeleeToastAt < 1500) return false;
    seatedMeleeToastAt = now;
    deps.showToast('Stand to fight back.', false);
    return true;
  }

  // ── Leaving by road ──────────────────────────────────────────────
  // A wagon that reaches the travel spot at the end of a road takes everyone aboard through it
  // (js/vehicles/wagon-road-crossing.js). Only the local player is aboard today; co-op riders would travel together.
  const CROSS_TIMEOUT_MS = 20000; // A refused or failed journey gives the reins back.
  let crossing = null, crossScanAt = 0, crossArmedAt = 0;
  function seekRoadEnd() {
    const now = performance.now(), sim = rig.sim;
    if (crossing || cart().wallTravel || !aboard() || now < crossScanAt || now < crossArmedAt || sim.air) return;
    crossScanAt = now + 120;
    const lead = rig.animal?.wagonLead || def().hitchToAnimal;
    const exit = window.WagonRoadCrossing?.reached({
      animal: { x: sim.x + Math.cos(sim.heading) * lead, z: sim.z + Math.sin(sim.heading) * lead },
      hinge: sim, heading: sim.heading, moving: sim.speed > 0.15 || sim.cruising && sim.speed >= 0,
    }, deps.roadExits(), env.onRoad);
    if (!exit) return;
    const to = exit.target === 'zone' ? exit.targetMapId : exit.target;
    if (!deps.travelByRoad(exit)) { crossScanAt = now + 4000; return; } // Refused: do not nag every frame.
    crossing = { to, from: rig.area, until: now + CROSS_TIMEOUT_MS };
    if (rig.record) coop()?.noteCrossing(to);
    deps.showToast(`${rig.record?.name || 'The wagon'} takes the road${exit.label ? `: ${exit.label}` : ''}.`, true);
  }
  // The journey has put the player on the other map: bring the wagon, its animal, load and riders along.
  function finishCrossing() {
    if (!crossing) return;
    if (!rig || performance.now() > crossing.until) { crossing = null; return; }
    const area = deps.getCurrentArea(), scene = deps.getActiveScene(), grid = deps.getActiveGrid();
    if (area !== crossing.to || !scene || !grid) return;
    crossing = null;
    cart().wallTravel = null; // A road crossing never carries a wall session into the new area.
    clearBoarders(false); // Boarders do not ride through a road crossing; they are left in the old area.
    crossArmedAt = performance.now() + 2000;
    const roads = window.WagonRoadCrossing, old = rig.sim;
    const arrival = { x: deps.player.x / deps.TILE, z: deps.player.y / deps.TILE }; // Where the journey set the player down.
    const inward = roads.inward(arrival, deps.roadExits(), grid[0].length, grid.length);
    const open = (x, z, h) => fits(x, z, h) && !window.WagonSim.circles(def(), x, z, h, h).some(c => sealed(c.x, c.z, c.r));
    rig.area = area;
    const place = roads.arrivalPose(arrival, inward, { fits: open, onRoad: env.onRoad, lead: def().hitchToAnimal })
      || { x: arrival.x, z: arrival.z, heading: inward };
    rig.audio.stop();
    rig.audio = window.WagonAudio.create(area, deps.TILE);
    rig.sim = window.WagonSim.create(place.x, place.z, place.heading, def(), old.draft);
    Object.assign(rig.sim, { wheat: old.wheat, cruising: old.cruising, speed: old.speed });
    cart().landed = 0; cart().heldBack = 0; cart().presses = {}; cart().tipped = false; cart().pathFollower.caught = false;
    cart().intent = place.heading; cart().rebase = true; carry.lastX = NaN;
    rehome(scene, true);
    for (let index = 0; index < cart().occupants.length; index++) {
      const entry = cart().occupants[index];
      if (!entry?.walker) continue;
      const spot = passengerAlightSpot(index); // Spawn tile beside the wagon, then the pin reseats them.
      entry.walker.transferToArea?.(area, { c: Math.floor(spot.x), r: Math.floor(spot.z) });
      if (entry.walker.area !== area) entry.walker.area = area;
      entry.phase = 'seated'; entry.spot = null; entry.queued = false;
      const at = seatWorld(index);
      entry.walker.root.position.x = at.x;
      entry.walker.root.position.y = at.y;
      entry.walker.root.position.z = at.z;
    }
    for (const burden of rig.cargo) if (burden) window.Shattercasks?.rehomeWagonBurden?.(burden, area);
    trackCargo(true);
    if (aboard()) placeRider();
    deps.faceCameraAlong(place.heading);
    deps.snapCamera();
    savePark();
    refreshHud();
  }

  // The reins FOV kick decays on every exit, including the early returns
  // below (send-home, area change, grab): the main path only decays it
  // while the wagon is live in this area, which leaked a permanent +11°.
  function decayFovKick(dt) {
    if (riding() || !fovKick) return;
    fovKick *= Math.exp(-3 * dt);
    if (Math.abs(fovKick) < 0.01) fovKick = 0;
  }


  // ── Cliff wall travel ────────────────────────────────────────────
  // The whole rig travels a CliffWallTravel session whose arc coordinate
  // `u` is the hitch: animal at u+lead, axle at u-hitchToAxle. Approach
  // and exit staging move u past either lip, so animal, hitch and axle
  // rise/settle in turn (staged heights in computeWallPose) with no
  // position, heading or pitch snap. Entry is drive-into-face only:
  // heading aligned with the face, on the correct side at the correct
  // elevation, with reins intent into the face (or cruising into it) --
  // never proximity capture. Mid-wall the session budget/handhold/slide
  // rules own vertical travel; a driverless rig (prone/grab/death)
  // descends to the base and parks there. The parked record is only
  // rewritten once the rig is back on solid ground.
  const WALL_BUDGET = 1.1, WALL_OFFSET = 0.3, WALL_CLIMB = 1.1, WALL_PITCH = 1.35;
  const WALL_PROBE_SECONDS = 0.12, WALL_CELL = 4, WALL_DRIVERLESS_SPEED = 2;
  const wallDesiredScratch = { x: 0, z: 0, mag: 0, back: false, backMag: 0, ix: 0, cruise: false };
  const wallInputScratch = { forward: 0, lateral: 0 };
  const wallTopClear = () => def().hitchToAxle; // u past topY until the axle reaches the lip profile (plateau ground).
  const wallFaceHeading = wall => Math.atan2(-wall.session.plane.normal.z, -wall.session.plane.normal.x);

  function wallPointInto(wall, offset, out) {
    const session = wall.session, { normal, tangent, origin } = session.plane;
    const topH = session.topY - session.baseY, arc = wall.u + offset;
    out.y = clamp(session.baseY + arc, session.baseY, session.topY);
    if (arc >= 0 && arc <= topH && window.CliffWallTravel?.position) {
      // Follow the baked face profile / live projector like every other
      // wall traveller, at this rig point's own arc height. Core position
      // fades wallOffset at the lips; the rig keeps full clearance, so
      // add the faded share back (continuous with approach/exit staging).
      const savedS = session.s, savedIndex = session._profileIndex;
      session.s = arc; session.lateral = wall.lateral;
      window.CliffWallTravel.position(session, out);
      session.s = savedS; session._profileIndex = savedIndex;
      const fadeT = clamp(Math.min(arc, topH - arc) / 0.35, 0, 1);
      const fade = fadeT * fadeT * (3 - 2 * fadeT);
      out.x += normal.x * WALL_OFFSET * (1 - fade);
      out.z += normal.z * WALL_OFFSET * (1 - fade);
      out.y = session.baseY + arc;
      return out;
    }
    const dist = arc < 0 ? WALL_OFFSET - arc : wall.topDist + WALL_OFFSET - (arc - topH);
    out.x = origin.x + tangent.x * wall.lateral + normal.x * dist;
    out.z = origin.z + tangent.z * wall.lateral + normal.z * dist;
    return out;
  }
  function computeWallPose(wall) {
    const topH = wall.session.topY - wall.session.baseY;
    wallPointInto(wall, wall.lead, wall.animal);
    wallPointInto(wall, 0, wall.hitch);
    wallPointInto(wall, -def().hitchToAxle, wall.axle);
    // Smoothstepped slope: flush pitch without asin's infinite rate at dy=run.
    const slope = (dy, run) => { const f = clamp(dy / run, -1, 1), a = Math.abs(f); return Math.sign(f) * WALL_PITCH * a * a * (3 - 2 * a); };
    wall.pitch = slope(wall.hitch.y - wall.axle.y, def().hitchToAxle);
    wall.animalPitch = slope(wall.animal.y - wall.hitch.y, wall.lead);
    wall.shaftPitch = wall.animalPitch;
    wall.blend = wall.phase !== 'approach' ? 1
      : wall.fromTop ? clamp((wall.startU - wall.u) / Math.max(0.01, wall.startU - topH), 0, 1)
      : clamp((wall.u - wall.startU) / Math.max(0.01, -wall.startU), 0, 1);
  }
  function syncWallSim(wall, blendOverride) {
    computeWallPose(wall);
    if (Number.isFinite(blendOverride)) wall.blend = blendOverride;
    const sim = rig.sim, face = wallFaceHeading(wall);
    sim.x = wall.hitch.x; sim.z = wall.hitch.z;
    sim.heading = wall.entryHeading + wrap(face - wall.entryHeading) * wall.blend;
    sim.wagonHeading = wall.entryWagonHeading + wrap(face - wall.entryWagonHeading) * wall.blend;
    sim.speed = 0; sim.cruising = false; sim.boost = 0;
    cart().intent = face;
  }
  // Back on solid ground at a lip: ground pose, parked save and cruise
  // resume all happen here, once, with the staged pose already there.
  function finishWall(kind, { speed = 0, resume = false, poseIt = true, save = true } = {}) {
    const wall = cart().wallTravel;
    if (!wall || !rig) { cart().wallTravel = null; return; }
    const topH = wall.session.topY - wall.session.baseY;
    const blend = wall.blend;
    wall.u = kind === 'top' ? Math.max(wall.u, topH + wallTopClear()) : Math.min(wall.u, -wall.lead);
    wall.phase = 'exit'; wall.exitKind = kind;
    syncWallSim(wall, blend); // Approach cancels keep their heading blend: no snap back to face heading.
    cart().wallTravel = null;
    rig.sim.speed = speed;
    rig.sim.cruising = !!resume;
    cart().presses = {};
    if (poseIt) { pose(0); if (aboard()) placeRider(); }
    if (save) savePark();
    if (poseIt) refreshHud();
  }
  function clearWallToGround(poseIt = true, save = true) {
    if (!cart().wallTravel) return;
    const topH = cart().wallTravel.session.topY - cart().wallTravel.session.baseY;
    const kind = (cart().wallTravel.phase === 'exit' && cart().wallTravel.exitKind === 'top') || cart().wallTravel.u > topH ? 'top' : 'base';
    finishWall(kind, { speed: 0, resume: false, poseIt, save });
  }

  // Reins intent as a world direction, with the same semantics as ground
  // driving: back sector brakes/reverses, shoulder stick is rider-relative,
  // straight forward follows the camera, otherwise the stick names a world
  // direction. Released reins while cruising keep driving into the face.
  function wallDesired() {
    const out = wallDesiredScratch, sim = rig.sim;
    out.x = 0; out.z = 0; out.mag = 0; out.back = false; out.backMag = 0; out.ix = 0; out.cruise = false;
    const keys = deps.getKeyboardVector();
    let ix = 0, iy = 0;
    if (!wheelOpen()) { ix = keys.active ? keys.x : deps.input.x; iy = keys.active ? keys.y : deps.input.y; }
    const length = Math.hypot(ix, iy);
    const strength = length > 0.001 ? (keys.active ? 1 : Math.min(1, length)) : 0;
    if (strength <= 0.01) {
      if (sim.cruising && sim.speed > 0.3) {
        out.x = Math.cos(sim.heading); out.z = Math.sin(sim.heading);
        out.mag = 1; out.cruise = true;
      }
      return out;
    }
    ix = ix / length * strength; iy = iy / length * strength;
    out.ix = ix; out.mag = strength;
    if (iy > 0.2 && iy >= Math.abs(ix)) { out.back = true; out.backMag = Math.min(1, iy); out.x = ix; out.z = iy; return out; }
    const forward = iy < 0 && Math.abs(ix) <= -iy * FORWARD_SLOPE;
    if (deps.isShoulderSurfMode()) {
      const fx = Math.cos(sim.heading), fz = Math.sin(sim.heading);
      out.x = fx * -iy - fz * ix; // Forward axis plus right axis (-sin, cos) times stick x.
      out.z = fz * -iy + fx * ix;
    } else if (forward && Number.isFinite(deps.cameraFacingAngleRad())) {
      const bearing = deps.cameraFacingAngleRad();
      out.x = Math.cos(bearing) * strength; out.z = Math.sin(bearing) * strength;
    } else { out.x = ix; out.z = iy; }
    return out;
  }
  function wallInputFor(wall, desired) {
    const out = wallInputScratch;
    out.forward = 0; out.lateral = 0;
    if (desired.mag <= 0.01) {
      if (wall.cruiseThrough) out.forward = 1; // Autorun keeps climbing until a back input cancels it.
      return out;
    }
    if (desired.back) { out.forward = -desired.backMag; out.lateral = desired.ix * 0.35; return out; }
    const { normal, tangent } = wall.session.plane;
    out.forward = clamp(-(desired.x * normal.x + desired.z * normal.z), -1, 1);
    out.lateral = clamp(desired.x * tangent.x + desired.z * tangent.z, -1, 1);
    return out;
  }

  // Spatial entry index over route lip nodes, built once per network:
  // probing examines only the 3x3 cells around the hitch, throttled.
  function wallEntryIndex(net) {
    if (wallIndexCache.net === net && wallIndexCache.routes === net.routes) return wallIndexCache.buckets;
    const buckets = new Map();
    for (const route of net.routes) {
      if (!route?.nodes?.length || !route.normal || !route.tangent) continue;
      if (window.CliffRouteNetwork?.feasibleForBudget &&
          !window.CliffRouteNetwork.feasibleForBudget(route, WALL_BUDGET)) continue;
      const base = route.nodes[0], top = route.nodes[route.upperNode];
      if (!base || !top || top.y - base.y <= 0.2) continue;
      let latMin = Infinity, latMax = -Infinity;
      // Main-chain span only, matching CliffWallTravel.fromRoute: side
      // holds must not widen entry around a corner.
      for (let i = 0; i <= route.upperNode && i < route.nodes.length; i++) {
        const n = route.nodes[i];
        if (!n || n.transfer) continue;
        const lateral = (n.x - base.x) * route.tangent.x + (n.z - base.z) * route.tangent.z;
        latMin = Math.min(latMin, lateral); latMax = Math.max(latMax, lateral);
      }
      if (!Number.isFinite(latMin)) { latMin = 0; latMax = 0; }
      for (const entry of [0, route.upperNode]) {
        const node = route.nodes[entry];
        const key = Math.floor(node.x / WALL_CELL) + ':' + Math.floor(node.z / WALL_CELL);
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key, bucket = []);
        bucket.push({ route, entry, latMin: latMin - 0.8, latMax: latMax + 0.8 });
      }
    }
    wallIndexCache = { net, routes: net.routes, buckets };
    return buckets;
  }
  function tryEnterWall(dt, unhitching) {
    const api = window.CliffWallTravel, sim = rig.sim;
    if (!api?.createSession || !driving() || unhitching || crossing || rig.pendingUnhitch || sim.air
      || Math.abs(sim.roll) > 0.3) return false;
    if (cart().wallProbeCooldown > 0) { cart().wallProbeCooldown -= dt; return false; }
    const desired = wallDesired();
    if (desired.mag <= 0.3) return false;
    cart().wallProbeCooldown = WALL_PROBE_SECONDS;
    debug.wallProbes++;
    const net = window.CliffRouteNetwork?.forArea?.(deps.getCurrentArea());
    if (!net?.routes) { debug.wallCandidates = 0; return false; }
    const buckets = wallEntryIndex(net);
    const lead = rig.animal?.wagonLead || def().hitchToAnimal;
    const animalX = sim.x + Math.cos(sim.heading) * lead, animalZ = sim.z + Math.sin(sim.heading) * lead;
    let best = null, examined = 0;
    const cellX = Math.floor(sim.x / WALL_CELL), cellZ = Math.floor(sim.z / WALL_CELL);
    for (let cx = cellX - 1; cx <= cellX + 1; cx++) for (let cz = cellZ - 1; cz <= cellZ + 1; cz++) {
      for (const cand of buckets.get(cx + ':' + cz) || []) {
        examined++;
        const { route, entry } = cand, base = route.nodes[0], top = route.nodes[route.upperNode];
        const nLen = Math.hypot(route.normal.x, route.normal.z) || 1;
        const tLen = Math.hypot(route.tangent.x, route.tangent.z) || 1;
        const nx = route.normal.x / nLen, nz = route.normal.z / nLen;
        const tx = route.tangent.x / tLen, tz = route.tangent.z / tLen;
        const face = Math.atan2(-nz, -nx);
        const headingDiff = Math.abs(wrap(sim.heading - face));
        if (headingDiff > 0.65 || Math.abs(wrap(sim.wagonHeading - face)) > 0.65) continue; // Drive into the face, not past it.
        const relX = sim.x - base.x, relZ = sim.z - base.z;
        const distH = relX * nx + relZ * nz, lateral = relX * tx + relZ * tz;
        if (lateral < cand.latMin || lateral > cand.latMax) continue;
        const topH = top.y - base.y;
        const forward = desired.back ? -desired.backMag : -(desired.x * nx + desired.z * nz);
        let u, score;
        if (entry === 0) { // Base side, lower elevation, forward intent into the face.
          if (forward <= 0.35) continue;
          const distA = (animalX - base.x) * nx + (animalZ - base.z) * nz;
          if (distA < WALL_OFFSET - 0.3 || distA > WALL_OFFSET + 0.9) continue;
          if (Math.abs(deps.surfaceY(animalX, animalZ) - base.y) > 0.45
            || Math.abs(deps.surfaceY(sim.x, sim.z) - base.y) > 0.45) continue;
          u = -(distH - WALL_OFFSET);
          score = Math.abs(distA - WALL_OFFSET) + headingDiff;
        } else { // Plateau side, upper elevation, reversing over the lip facing up-face.
          if (!desired.back || forward >= -0.35 || distH > -0.15) continue;
          const topDist = (top.x - base.x) * nx + (top.z - base.z) * nz;
          u = topH + (topDist + WALL_OFFSET - distH);
          const axleArc = u - def().hitchToAxle;
          if (axleArc < topH - 0.25 || axleArc > topH + 1.85) continue;
          if (Math.abs(deps.surfaceY(animalX, animalZ) - top.y) > 0.45
            || Math.abs(deps.surfaceY(sim.x, sim.z) - top.y) > 0.45) continue;
          score = Math.abs(axleArc - (topH + 0.9)) + headingDiff;
        }
        const topDist = (top.x - base.x) * nx + (top.z - base.z) * nz;
        if (!best || score < best.score) best = { route, entry, u, lateral, score, topDist };
      }
    }
    debug.wallCandidates = examined;
    if (!best) return false;
    const fromTop = best.entry !== 0;
    const session = api.createSession(best.route, { budget: WALL_BUDGET, lateralPad: 0.8,
      catchRadius: 0.65, fromTop, lateral: best.lateral, wallOffset: WALL_OFFSET, climbSpeed: WALL_CLIMB });
    if (!session || Math.abs(session.lateral - best.lateral) > 1e-6) return false; // Never clamp-snap sideways into a route.
    const cruise = !fromTop && (desired.cruise || sim.cruising);
    cart().wallTravel = {
      session, route: best.route, phase: 'approach', fromTop, exitKind: null,
      u: best.u, startU: best.u, lateral: best.lateral, lead, topDist: best.topDist,
      entryHeading: sim.heading, entryWagonHeading: sim.wagonHeading,
      rate: clamp(Math.abs(sim.speed), WALL_CLIMB, 3.2),
      cruiseThrough: cruise, resumeCruise: cruise, driverless: false, blend: 0,
      animal: { x: 0, y: 0, z: 0 }, hitch: { x: 0, y: 0, z: 0 }, axle: { x: 0, y: 0, z: 0 },
      pitch: 0, animalPitch: 0, shaftPitch: 0,
    };
    sim.cruising = false; sim.boost = 0; cart().presses = {}; cart().tipped = false;
    syncWallSim(cart().wallTravel);
    return true;
  }
  function recreateWallSession(wall, fromTop) {
    const session = window.CliffWallTravel?.createSession(wall.route, { budget: WALL_BUDGET, lateralPad: 0.8,
      catchRadius: 0.65, fromTop, lateral: wall.lateral, wallOffset: WALL_OFFSET, climbSpeed: WALL_CLIMB });
    if (!session) return false;
    wall.session = session;
    session.s = clamp(wall.u, 0, session.topY - session.baseY);
    wall.u = session.s;
    wall.phase = 'wall'; wall.exitKind = null;
    return true;
  }
  function wagonWallStep(dt, unhitching = false) {
    if (!rig) return false;
    if (!cart().wallTravel) return tryEnterWall(dt, unhitching) ? wagonWallStep(dt, unhitching) : false;
    const wall = cart().wallTravel, session = wall.session;
    const topH = session.topY - session.baseY;
    if (aboard() && (deps.player.tzatzulCapturedBy || deps.player.health <= 0 || deps.player.prone)) forceLeave();
    let input;
    if (wall.driverless) { // Slide to the base; approach/exit staging settles to its nearest ground.
      const forward = wall.phase === 'approach' ? (wall.fromTop ? 1 : -1)
        : wall.phase === 'exit' ? (wall.exitKind === 'top' ? 1 : -1) : -1;
      input = wallInputScratch; input.forward = forward; input.lateral = 0;
      wall.rate = WALL_DRIVERLESS_SPEED;
    } else {
      input = wallInputFor(wall, wallDesired());
      if (input.forward < -0.2) { wall.cruiseThrough = false; wall.resumeCruise = false; }
      wall.rate += (WALL_CLIMB - wall.rate) * (1 - Math.exp(-2.5 * dt)); // Cruise momentum settles to climb speed.
    }
    const du = input.forward * (wall.cruiseThrough || wall.driverless ? Math.max(WALL_CLIMB, wall.rate) : WALL_CLIMB) * dt;
    if (wall.phase === 'approach' || wall.phase === 'exit') {
      wall.lateral = clamp(wall.lateral + input.lateral * WALL_CLIMB * dt, session.lateralMin, session.lateralMax);
      session.lateral = wall.lateral;
    }
    if (wall.phase === 'approach') {
      wall.u += du;
      if (wall.fromTop) {
        if (wall.u <= topH) { wall.phase = 'wall'; session.s = clamp(wall.u, 0, topH); wall.u = session.s; }
        else if (wall.u >= topH + wallTopClear() + 1) { finishWall('top', { speed: wall.driverless ? 0 : WALL_CLIMB }); return true; }
      } else if (wall.u >= 0) {
        wall.phase = 'wall'; session.s = clamp(wall.u, 0, topH); wall.u = session.s;
        session.climbSpeed = Math.max(WALL_CLIMB, wall.cruiseThrough ? wall.rate : WALL_CLIMB);
      } else if (wall.u <= -wall.lead - 1.2) {
        finishWall('base', { speed: wall.driverless ? 0 : -WALL_CLIMB }); return true;
      }
    } else if (wall.phase === 'wall') {
      const target = wall.driverless ? WALL_DRIVERLESS_SPEED : WALL_CLIMB;
      session.climbSpeed += (target - session.climbSpeed) * (1 - Math.exp(-2.5 * dt));
      if (wall.driverless) session.climbSpeed = Math.max(session.climbSpeed, WALL_DRIVERLESS_SPEED * 0.9);
      const events = window.CliffWallTravel.step(session, input, dt);
      wall.u = session.s; wall.lateral = session.lateral;
      for (const e of events) {
        if (e.type === 'exitTop' || e.type === 'exitBase') {
          wall.phase = 'exit'; wall.exitKind = e.type === 'exitTop' ? 'top' : 'base';
          wall.u = wall.exitKind === 'top' ? topH : 0;
          wall.rate = Math.max(WALL_CLIMB, session.climbSpeed);
          break;
        }
      }
    } else { // exit staging over the lip
      wall.u += du;
      if (wall.exitKind === 'top') {
        if (wall.u >= topH + wallTopClear()) {
          finishWall('top', { speed: wall.driverless ? 0 : Math.max(WALL_CLIMB, wall.rate), resume: wall.resumeCruise && !wall.driverless });
          return true;
        }
        if (wall.u < topH && !recreateWallSession(wall, true)) wall.u = topH;
      } else {
        if (wall.u <= -wall.lead) { finishWall('base', { speed: wall.driverless ? 0 : -WALL_CLIMB }); return true; }
        if (wall.u > 0 && !recreateWallSession(wall, false)) wall.u = 0;
      }
    }
    syncWallSim(wall);
    pose(dt);
    updatePassengers();
    trackCargo(true);
    if (aboard()) placeRider();
    decayFovKick(dt); sideZoom = 0;
    refreshHud();
    return true;
  }

  // One frame of the player on their feet in this wagon's bed (or seated, for combat): before the wagon's riders are
  // placed, and after. Shared by their own wagon and a driven one they have climbed onto.
  function bedTurn(dt) {
    playerCombatTick(dt); // Lunge containment, knockback boards, prone launch (see Wagon combat).
    if (standing() && (deps.player._freeJump?.phase === 'air' || deps.player.climbing)) unground();
    duckT += dt;
    if (standing() && deps.player.dodging) duckInstead();
    if (standing()) {
      const walk = deps.walkIntent(dt); // Also turns the player the way ordinary walking would.
      cargoObstacles.length = 0;
      CARGO.forEach((spot, i) => { if (rig.cargo[i] || rig.cargoData?.[i]) cargoObstacles.push(spot); }); // Reserved slots block too: a restoring burden must not materialize inside the player.
      window.WagonDeck.walk(deck, braced() || deps.player.prone || deps.player.lunging || duckT < DUCK_SECONDS * 0.5 ? null : walk, rig.sim.wagonHeading, dt, cargoObstacles);
    }
  }
  function bedSettle(dt) {
    const climb = sideClimb();
    sideZoom += ((climb ? climb.share : 0) - sideZoom) * (1 - Math.exp(-6 * dt)); // Lean in to see what is over the side.
    if (aboard()) placeRider();
    if (standing()) { // After placing: the wagon's momentum, ready for the next jump.
      const spot = window.WagonDeck.point(rig.parts.wagon, deck.u, deck.w, carryPoint ||= new window.THREE.Vector3());
      const moved = Number.isFinite(carry.lastX) && dt > 0;
      carry.x = moved ? (spot.x - carry.lastX) / dt - deck.walkX : 0;
      carry.z = moved ? (spot.z - carry.lastZ) / dt - deck.walkZ : 0;
      carry.lastX = spot.x; carry.lastZ = spot.z;
    }
  }
  // The driven wagon under the player's feet. It moves in tickDriven; this is the player's half.
  function rideDriven(dt) {
    const p = deps.player;
    if (p.tzatzulCapturedBy || p.health <= 0) { forceLeave(); return false; }
    if (rig.area !== deps.getCurrentArea()) { deck = null; syncClaims(); return false; }
    syncClaims();
    bedTurn(dt);
    bedSettle(dt);
    refreshHud();
    return standing();
  }

  // The player's own wagon, for update() below.
  function updateOwn(dt) {
    // Safety net for involuntary exits that bypass the capture hook: a grabbed or dead rider is not aboard,
    // whatever the seat state still says, and the camera must not stay with the wagon.
    if (aboard() && (deps.player.tzatzulCapturedBy || deps.player.health <= 0)) forceLeave();
    if (rig && rig.world !== deps.worldId()) unload(); // Never carry a previous world's live objects into its successor.
    // A boarder grabbed by a tzatzul in either phase is the carrier's now.
    // The hostile loop skips captured actors before advanceOwnedEnemy, so
    // this sweep is what frees the cap and stops the arc/pin snapping the
    // body back to the bed when it is dropped. No placement: no snap-back.
    for (let i = cart().boarders.length - 1; i >= 0; i--) {
      if (cart().boarders[i].c.tzatzulCapturedBy) releaseBoarder(cart().boarders[i], false);
    }
    // Unhitching waits on a cargo save. It must not freeze the wagon with
    // boarders meleeing aboard: the cart coasts to a stop with no driver
    // input while passengers, combat and the bed keep updating below, and
    // only park/cargo-restore/road-crossing bookkeeping waits.
    let unhitching = false;
    if (rig?.pendingUnhitch) {
      if (performance.now() >= rig.cargoRetryAt && flushCargoBeforeUnloading()) {
        storePark(null);
        unload();
        refreshHud();
      } else unhitching = true;
    }
    if (!unhitching) { restore(); arrive(); finishCrossing(); }
    if (!ridden() && (!rig || rig.area !== deps.getCurrentArea())) sideZoom = 0;
    if (!rig) { decayFovKick(dt); return false; }
    if (crossing && rig.area === deps.getCurrentArea()) { decayFovKick(dt); updatePassengers(); if (aboard()) placeRider(); return aboard(); } // Holds at the road's end while the screen covers.
    if (rig.area !== deps.getCurrentArea()) { cancelSwapRestore(); window.WagonReinsMenu?.close?.(); decayFovKick(dt); rig.audio.stop(); rig.sim.cruising = false; rig.sim.boost = 0; if (cart().wallTravel) cart().wallTravel.driverless = true; if (!crossing) { clearOccupants(false); clearBoarders(false); } if (aboard()) { seat = null; clearPassengerSeat(); deck = null; refreshHud(); } syncClaims(); return false; }
    syncClaims();
    if (window.WagonReinsMenu?.isOpen && !riding()) window.WagonReinsMenu.close();
    const theirs = followed(); // Another window simulates it: everything below that decides where it goes is skipped.
    if (!theirs && cart().wallTravel?.remote) cart().wallTravel = null;
    if (!theirs && !cart().swapController?.busy() && wagonWallStep(dt, unhitching)) return aboard(); // Wall/approach/exit staging owns the rig (driverless included).
    // With nobody at the reins the animal carries on (keeping to a path it is on), so a passenger can feel the ride.
    const course = unhitching || driving() ? null : pathCourse();
    if (unhitching) { rig.sim.cruising = false; rig.sim.boost = 0; cart().presses = {}; }
    const swapping = !!cart().swapController?.busy();
    const input = unhitching ? {} : swapping
      ? { brake: rig.sim.speed > 0.05, course: rig.sim.heading, hands: false } // Auto-brake while animals change; steering/jump/tip ignored.
      : driving() ? driverInput(dt) : wagonBroken() ? { brake: true, cruiseSpeed: 0.0001 } : course === null ? { cruiseSpeed: rig.stats?.cruiseSpeed ?? def().cruiseSpeed } : { course, hands: false, cruiseSpeed: rig.stats?.cruiseSpeed ?? def().cruiseSpeed };
    const drifts = rig.sim.drifts;
    const travelledBefore = rig.sim.travelled;
    if (theirs) coop().applyTo(rig, dt); else window.WagonSim.step(rig.sim, input, env, dt);
    // Cosmetic draft mount still earns mount XP at the riding rate (1 XP / 6 tiles).
    if (!theirs && rig.draftOverride?.stableId) { // A stable mount in the shafts earns mount XP; farm livestock has no stable entry.
      rig._xpTiles = (rig._xpTiles || 0) + Math.max(0, rig.sim.travelled - travelledBefore);
      const xp = Math.floor(rig._xpTiles / 6);
      if (xp > 0) { rig._xpTiles -= xp * 6; window.StableAnimalXpEvents?.awardEntry?.(rig.draftOverride.stableId, xp, 'wagon draft travel', rig.draftOverride.name); }
    }
    if (rig.sim.drifts !== drifts && riding()) window.GameFeel?.addTrauma?.(0.16); // A kick as the wheels break loose.
    pose(dt);
    if (cart().swapController?.busy() || cart().swapController?.runOffCount) cart().swapController.update(dt, { x: rig.sim.x, z: rig.sim.z, heading: rig.sim.heading });
    updatePassengers();
    if (!unhitching) { if (!theirs) trackPark(dt); restoreCargo(); }
    trackCargo(Math.abs(rig.sim.speed) > 0.01 || rig.sim.air || Math.abs(rig.sim.roll) > 0.01);
    shove(dt);
    if (!ridden()) bedTurn(dt);
    const sim = rig.sim;
    const rush = sim.peak > sim.cruise ? clamp((sim.speed - sim.cruise) / (sim.peak - sim.cruise), 0, 1) : 0;
    const wide = riding() ? 11 * rush + (sim.drifting ? 5 : 0) : 0;
    fovKick += (wide - fovKick) * (1 - Math.exp(-3 * dt));
    if (!ridden()) bedSettle(dt);
    refreshHud();
    if (!unhitching && !swapping && !theirs) seekRoadEnd();
    return aboard();
  }

  // ── Wagons somebody else drives ──────────────────────────────────
  // Any number of extra wagons on the player's map: the same simulation, model, solid body and sound, steered by a
  // `drive` function instead of the reins. They have no record, cargo or seats for the player, are never saved, and
  // leave with the map they were made on.
  const DRIVEN_SLICE = 1 / 30;
  let ownHeld = null, drivenSerial = 0; // The player's wagon while a driven one is being worked on.
  const ownWagon = () => (rig?.driven ? ownHeld : rig);
  const isDraftAnimal = entity => {
    if (!entity) return false;
    if (ownWagon()?.animal === entity || rig?.animal === entity) return true;
    for (const w of driven) if (w.animal === entity) return true;
    return false;
  };
  function withWagon(w, work) {
    if (rig === w) return work();
    const outer = rig;
    if (!outer?.driven) ownHeld = outer;
    rig = w;
    try { return work(); } finally { rig = outer; }
  }

  // For the calls game.js makes about the player wherever they are: run on the wagon they stand on.
  const underPlayer = work => (...args) => {
    const w = ridden();
    return w && !rig?.driven ? withWagon(w, () => work(...args)) : work(...args);
  };

  // drive(wagon, dt) is asked every tickDriven for the simulation's intents (see js/vehicles/wagon-sim.js: { course, steer,
  // drive, brake, ... }); nothing returned brakes. onGone(reason) hears about every way it can leave: 'released',
  // 'left' (the player changed map or world), 'rebuilt' (the map's scene was replaced) or 'failed' (drive threw).
  // `at` defaults to clear ground near the player, `distances` tiles away. Returns { id, sim, animal, area, alive, release() }, or null.
  // `mirror`: a co-op copy of a wagon another window runs (js/vehicles/coop-wagons.js), placed instead of driven.
  function spawnDriven({ at = null, kind = draftKey, record = null, distances, drive, onGone = null, mirror = null, genotype = null } = {}) {
    if (!deps || typeof drive !== 'function' || !chassisParts.length || !canSpawnHere()) return null;
    const w = { driven: true, id: 'driven-wagon-' + (++drivenSerial), cart: createCart(), record, livestock: { kind, large: true, genotype }, drive, onGone, mirror: !!mirror, coopKey: mirror,
      cargo: CARGO.map(() => null), cargoData: CARGO.map(() => null) };
    const built = withWagon(w, () => {
      const place = at || findSpawn(distances);
      if (!place || (!mirror && !fits(place.x, place.z, place.heading))) return false;
      const scene = deps.getActiveScene();
      const sim = window.WagonSim.create(place.x, place.z, place.heading, def(), draftFor(kind));
      const animal = makeAnimal(sim, w.livestock); // First: the wheels are sized to it.
      const model = buildModel(record, wheelRadius(animal));
      Object.assign(w, { world: deps.worldId(), area: deps.getCurrentArea(), scene, sim, animal, group: model.group, parts: model,
        fx: buildSkidFx(), audio: window.WagonAudio.create(deps.getCurrentArea(), deps.TILE) });
      scene.add(model.group, w.fx.root);
      applyUpgradeStats(); // Stock wagon stats, or those of `record`.
      fitShafts();
      pose(0);
      return true;
    });
    if (!built) return null;
    w.unregisterSolid = window.AreaFootprintBlockers?.register(w.id, solidOf(() => w));
    driven.add(w);
    w.handle = {
      id: w.id, sim: w.sim, release: () => releaseDriven(w, 'released'),
      get animal() { return w.animal; }, get area() { return w.area; }, get alive() { return driven.has(w); },
      // Broken by blasts (js/vehicles/wagon-upgrades.js): it will not move again.
      get broken() { return !!w.broken; }, get health() { return window.WagonUpgrades?.healthOf(w.record || {}).hp ?? null; },
      // Is a player standing in its bed?
      get playerAboard() { return ridden() === w || coop()?.anyoneOn(w) === true; },
      // Crew: enemies who ride in the bed as their own, and fight from it once the player climbs in.
      board: (c, options) => withWagon(w, () => boardCrew(c, options)),
      get crew() { return w.cart.boarders.filter(e => e.crew).map(e => e.c); },
      isDriver: c => w.cart.boarders.some(e => e.c === c && e.reins),
      // Another driver, after the creatures changed hands between co-op windows.
      driveBy(drive, onGone) { w.drive = drive; w.onGone = onGone; },
      dropReins() { for (const e of w.cart.boarders) e.reins = false; },
      dismount: c => withWagon(w, () => { const e = w.cart.boarders.find(b => b.c === c); if (!e) return false; releaseBoarder(e, true); return true; }),
      leapToPlayer: (c, target) => leapAcross(w, c, target),
    };
    return w.handle;
  }
  // Put an enemy straight into the bed as crew. `reins` stands them at the front, driving. False when there is no room.
  function boardCrew(c, { reins = false } = {}) {
    if (!c || c._wagonAboard || c._wagonBoarding) return false;
    const bed = window.WagonDeck.BED, driver = def().seats.find(s => s.drives);
    const spot = reins ? { u: bed.maxU, w: clamp(driver?.right || 0, -bed.halfW, bed.halfW) } : combat().freeSpot(bed, bedBlockers(), 0);
    if (!spot) return false;
    const entry = { c, phase: 'aboard', t: 1, dur: 1, from: null, spot, pinX: null, pinZ: null, crew: true, reins };
    cart().boarders.push(entry);
    c._wagonAboard = true;
    pinBoarder(entry, 0);
    return true;
  }
  // From this wagon's bed into the player's, when they are close enough for an ordinary boarding jump.
  function leapAcross(w, c, target = deps.player) {
    const entry = w.cart.boarders.find(e => e.c === c && e.phase === 'aboard');
    const theirs = ownWagon();
    if (!entry || !theirs || (target === deps.player && ridden())) return false;
    const from = c.shaftSupportY;
    c._wagonAboard = false; // considerBoarder takes only someone on their feet elsewhere.
    if (!withWagon(theirs, () => considerBoarder(c, target))) { c._wagonAboard = true; return false; }
    w.cart.boarders.splice(w.cart.boarders.indexOf(entry), 1);
    const jump = theirs.cart.boarders.find(e => e.c === c);
    if (jump && Number.isFinite(from)) jump.from.y = from;
    return true;
  }

  function releaseDriven(w, reason) {
    if (!driven.delete(w)) return false;
    w.unregisterSolid?.();
    const here = w.area === deps.getCurrentArea();
    withWagon(w, () => {
      if (ridden() === w) { if (here) leave(); deck = null; }
      clearBoarders(here);
      w.audio.stop();
      releaseAnimal();
      releaseShafts();
      releaseSkidFx();
      releaseModel();
    });
    syncClaims(); refreshHud();
    w.onGone?.(reason);
    return true;
  }
  function dropStrayDriven() {
    for (const w of driven) { // Releasing during the walk is safe on a Set.
      if (w.world !== deps.worldId() || w.area !== deps.getCurrentArea()) releaseDriven(w, 'left');
      else if (w.scene !== deps.getActiveScene()) releaseDriven(w, 'rebuilt');
    }
  }
  // Called from game.js's hostile pass, not update(): the player's movement stops while they are grabbed, talking or
  // locked in a scene, and a wagon somebody else drives must not stop with it.
  function tickDriven(dt) {
    if (!driven.size) return;
    dropStrayDriven();
    for (const w of driven) {
      if (w.mirror) {
        withWagon(w, () => { coop()?.applyTo(w, dt); pose(dt); shove(dt); if (standing()) placeRider(); });
        continue;
      }
      let input;
      try { input = w.drive(w.handle, dt) || { brake: true }; } catch (error) {
        console.error('[Wagon] driver failed:', error); // One bad driver must not stop the player's update.
        releaseDriven(w, 'failed');
        continue;
      }
      if (!driven.has(w)) continue; // The driver let it go.
      withWagon(w, () => {
        if (w.broken) input = { brake: true };
        window.WagonSim.step(w.sim, { cruiseSpeed: w.stats?.cruiseSpeed, ...input }, env, dt, DRIVEN_SLICE);
        pose(dt);
        shove(dt);
        if (standing()) placeRider(); // Carried even while the player's own movement is locked.
      });
    }
  }
  // Intents that take a wagon toward a point and stop it `gap` tiles short.
  function steerToward(sim, x, z, gap = 0) {
    if (Math.hypot(x - sim.x, z - sim.z) <= gap) return { brake: true };
    const course = Math.atan2(z - sim.z, x - sim.x), off = wrap(course - sim.heading);
    return { course, drive: true, steer: Math.abs(off) < 0.02 ? 0 : clamp(off / 0.3, -1, 1) };
  }
  // Developer row: wagons that trail the player, to see several at work.
  const DEV_DRIVEN_MAX = 6;
  function spawnDevDriven() {
    if (driven.size >= DEV_DRIVEN_MAX) return refuse(`That is ${DEV_DRIVEN_MAX} wagons already.`);
    const kinds = deps.mountableKinds?.() || [];
    const wagon = spawnDriven({
      kind: kinds.length ? kinds[drivenSerial % kinds.length] : undefined,
      drive: ({ sim }) => steerToward(sim, deps.player.x / deps.TILE, deps.player.y / deps.TILE, 5),
    });
    if (!wagon) return refuse('Not enough room for another wagon here.');
    deps.showToast(`Driven wagon ${driven.size} follows you.`, true);
    return true;
  }

  // Called from updateMovement. Returns true while the player is aboard (walking is skipped).
  let ownTicked = false; // Has update() run since co-op last looked?
  function update(dt) {
    ownTicked = true;
    const onOwn = updateOwn(dt);
    if (driven.size) dropStrayDriven(); // The hostile pass does not run in ordinary interiors.
    if (leapUntil && leapWagon) withWagon(leapWagon, catchLeap);
    const w = ridden();
    return w ? withWagon(w, () => rideDriven(dt)) : onOwn && playerAboard();
  }

  // game.js calls this after it has written the player's mesh transform.
  function pinRider(mesh) {
    if (!aboard() || rig.area !== deps.getCurrentArea() || !mesh?.position) return;
    const at = riderWorld();
    mesh.position.set(at.x, seated() ? at.y - deps.hipHeight() : at.y - duckDrop() + lungeLift, at.z);
  }

  function seatedPose() {
    return seated() ? { seatY: seatWorld().y, normalDeg: 0, footprintHalfDepth: 0.18, anchorZ: 0 } : undefined;
  }

  // Feet on the bed: after the normal leg update has set the stance, reach each foot to its foothold.
  function poseDeckLegs(legs, bodyYaw, dt) {
    if (standing() && rig.area === deps.getCurrentArea()) window.WagonDeck.poseFeet(deck, legs, rig.parts.wagon, bodyYaw, dt);
  }

  // Same contract MountedCameraFollow uses for mounts: the view turns with the animal, free-look is kept.
  function cameraSource() {
    if (!driving()) return null;
    return {
      carrier: rig.sim,
      heading: cart().intent,
      followRate: TURN_FOLLOW,
      consumeRebase() { const value = cart().rebase; cart().rebase = false; return value; },
    };
  }

  // ── Riding HUD ───────────────────────────────────────────────────
  // No status banner: actions live on the Action 3 wheel, and wheat uses the riding HUD.
  function refreshHud() {
    const visible = !!rig && rig.area === deps.getCurrentArea();
    window.Mounts?.showWheat?.(riding() && visible ? rig.sim.wheat : null, !!rig?.sim.boost);
  }

  function flushCargoOnExit() {
    if (rig?.record && rig.world === deps.worldId()) flushCargoBeforeUnloading();
  }
  window.addEventListener?.('pagehide', flushCargoOnExit);
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
    if (document.hidden) flushCargoOnExit();
  });

  function init(injected) {
    deps = injected;
    window.AreaFootprintBlockers?.register('farm-wagon', solid);
    window.WorldEvents?.on?.('blast', onBlast);
    loadChassis();
    document.getElementById('devWagonBtn')?.addEventListener('click', () => {
      deps.closeMenu();
      if (rig && rig.area === deps.getCurrentArea()) remove();
      else spawn();
    });
    document.getElementById('devDrivenWagonBtn')?.addEventListener('click', () => { deps.closeMenu(); spawnDevDriven(); });
    document.getElementById('devDrivenWagonClearBtn')?.addEventListener('click', () => { for (const w of driven) releaseDriven(w, 'released'); });
  }

  const boardUnderPlayer = underPlayer(considerBoarder);
  function boardWhereTargetIs(c, target) {
    if (!target?.coopSeat) return boardUnderPlayer(c, target);
    const w = coop()?.rigOf(target.coopSeat.key);
    return !!w && withWagon(w, () => considerBoarder(c, target));
  }

  // ── Co-op ────────────────────────────────────────────────────────
  // What js/vehicles/coop-wagons.js needs of this file. Wagons are passed as the internal records `rig` names.
  const coopApi = {
    get TILE() { return deps.TILE; },
    get driven() { return driven; },
    ready: () => !!deps && chassisParts.length > 0,
    area: () => deps?.getCurrentArea() ?? null,
    exits: () => deps.roadExits(), onRoad: (x, z) => env.onRoad(x, z), // Used by checks.
    own: () => ownWagon(),
    // The player's update, and the wagon with it, is skipped in a hidden window, a chat or a dialogue. A wagon somebody
    // else drives rolls on all the same. Returns whether ours has moved on by itself.
    keepUp(dt) {
      const ticked = ownTicked;
      if (!ticked && dt > 0 && (!ownWagon() || coop()?.follows(ownWagon()))) update(dt); // Or it is still to be built here.
      ownTicked = false;
      return ticked;
    },
    parked,
    // Our player's place aboard, whichever wagon it is.
    localSpot() {
      if (!playerAboard()) return null;
      const w = ridden() || ownWagon();
      if (!w) return null;
      if (deck) return { rig: w, seat: -1, u: deck.u, w: deck.w };
      const s = def().seats[seatIndex()];
      return { rig: w, seat: seatIndex(), u: s.fwd, w: s.right };
    },
    spotOf(c) {
      const w = bedUnder(c), entry = w?.cart.boarders.find(e => e.c === c);
      return entry ? { rig: w, u: entry.spot.u, w: entry.spot.w, y: Number.isFinite(c.shaftSupportY) ? c.shaftSupportY : withWagon(w, bedY), reins: !!entry.reins, crew: !!entry.crew } : null;
    },
    // From placed to simulated, where it is and as fast as it was going.
    takeOver(w) {
      withWagon(w, () => {
        const { sim } = rig, { speed, cruising, wheat, landings, wagonHeading } = sim;
        cart().wallTravel = null; cart().presses = {};
        Object.assign(sim, window.WagonSim.create(sim.x, sim.z, sim.heading, sim.def, sim.draft), { speed, cruising, wheat, landings, wagonHeading });
        cart().intent = sim.heading;
      });
      refreshHud();
    },
    atReins: () => seat !== null && !!rig?.record,
    restHere() { // Say where it is now, when it is not rolling or is about to be found.
      const at = parked();
      if (rig?.record && rig.area === deps.getCurrentArea() && !rig.sim.air && !(at && at.wagonId === rig.record.id && at.areaId === rig.area && Math.hypot(at.x - rig.sim.x, at.z - rig.sim.z) < 0.15)) savePark();
    },
    lostReins() { if (!rig || seat === null) return; const index = seat; seat = null; intoBed(index); deps.showToast('Somebody else has the reins.', false); },
    applyPark(next) {
      storePark(next, true);
      if (rig?.record && (!next || rig.record.id !== next.wagonId || rig.area !== next.areaId)) unload();
      refreshHud();
    },
    // The driver takes the road with us aboard: the same journey, in this window.
    travelWith(to) {
      const exit = deps.roadExits().find(t => (t.target === 'zone' ? t.targetMapId : t.target) === to);
      return !!exit && deps.travelByRoad(exit) !== false;
    },
    rideAgain(place) {
      if (!rig || playerAboard() || rig.area !== deps.getCurrentArea() || cart().wallTravel || (window.Mounts?.rideState || 'none') !== 'none') return playerAboard();
      if (place.seat >= 0 && !def().seats[place.seat]?.drives && takeSeat(place.seat).ok) return true;
      if (deps.player._freeJump) return false;
      deck = window.WagonDeck.create(place.u, place.w); carry.lastX = NaN; duckT = Infinity;
      syncClaims(); placeRider(); deps.snapCamera(); refreshHud();
      return true;
    },
    setLook({ draft, livery }) {
      if (!rig?.record || rig.area !== deps.getCurrentArea()) return;
      rig.draftOverride = draft?.stableId ? draft : null; rig.tempLivery = livery || null;
      rehome(rig.scene, true);
    },
    setRecord(w, fields) { withWagon(w, () => { rig.record ||= {}; for (const key in fields) if (fields[key] !== undefined) rig.record[key] = fields[key]; applyUpgradeStats(); }); },
    setCargo(cargo) {
      if (!rig?.record) return;
      for (let i = 0; i < CARGO.length; i++) {
        const next = cargo?.[i] || null;
        if ((rig.cargoData[i]?.id || null) !== (next?.id || null)) {
          if (rig.cargo[i]) window.Shattercasks?.suspendWagonBurden?.(rig.cargo[i]);
          rig.cargo[i] = null; rig.cargoData[i] = next; rig.cargoRetryAt = 0;
        }
      }
      rig.record.cargo = rig.cargoData.slice(); rig.cargoShared = rig.cargoData.slice(); rig.cargoDirty = false;
    },
    spawnMirror: ({ key, ...options }) => spawnDriven({ ...options, mirror: key, drive: () => null }) && [...driven].find(w => w.coopKey === key) || null,
    makeReal(w) { w.mirror = false; coopApi.takeOver(w); },
    makeMirror(w, onGone) {
      withWagon(w, () => clearBoarders(false)); // Its crew here goes to sleep; the one who runs them shows us theirs.
      w.onGone?.('handover'); w.onGone = onGone; w.drive = null; w.mirror = true;
    },
    release: releaseDriven,
    reboard(w, c, { u, w: across, reins, crew }) {
      withWagon(w, () => {
        const entry = { c, phase: 'aboard', t: 1, dur: 1, from: null, spot: { u, w: across }, pinX: null, pinZ: null, crew, reins };
        cart().boarders.push(entry);
        c._wagonAboard = true;
        pinBoarder(entry, 0);
      });
    },
    blast: takeBlast,
  };

  const standingNow = underPlayer(() => standing() && !braced() && rig.area === deps.getCurrentArea());
  const floorNow = underPlayer(() => bedY());
  const cameraTarget = underPlayer(() => {
    if (!aboard() || rig.area !== deps.getCurrentArea()) return null;
    if (!driving()) {
      const at = riderWorld();
      focus.x = at.x; focus.z = at.z; focus.y = at.y - (seated() ? deps.hipHeight() : 0);
      return focus;
    }
    const at = rig.sim; // The hinge, just ahead of the driver.
    focus.x = at.x; focus.z = at.z;
    if (cart().wallTravel) { focus.y = cart().wallTravel.hitch.y; return focus; } // Focus rises with the rig on the face.
    const ground = deps.surfaceY(at.x, at.z), height = rig.sim.lift[1].y ?? ground;
    focus.y = ground + Math.max(0, height - ground) * AIR_FOLLOW;
    return focus;
  });

  window.WagonPrototype = {
    coop: coopApi,
    init, wheelRadius, setChassis, buildShowroom, disposeShowroom, update, pinRider: underPlayer(pinRider), seatedPose, cameraSource, handleToggleMount: underPlayer(handleToggleMount), travel, unstick, spawn, summon, poseDeckLegs: underPlayer(poseDeckLegs), loadBurden, unloadCargo, cargoInReach, cargoEntries, releaseCargo, canLeapFromMount, leapFromMount, cargoDestroyed, cargoRegistryReset, standUp, seatInteraction, takeSeat, passengerControl, passengerWheel, landAboard, refresh, remove, leave: underPlayer(leave), forceLeave: underPlayer(forceLeave), nextDraft, updatePassengerWalker, updatePassengers, passengerSeatFor, canSwapDraft, swapDraft, applyTempLivery, openDraftLiveryMenu, tempLiveryFor,
    spawnDriven, tickDriven, steerToward,
    roomNear: distances => !!chassisParts.length && canSpawnHere() && !!findSpawn(distances), // Would spawnDriven find a place?
    get drivenWagons() { return [...driven].map(w => w.handle); },
    get wallSession() { return cart().wallTravel?.session || null; },
    get seatOccupants() { return def().seats.map((_, i) => cart().occupants[i] ? { id: cart().occupants[i].id, kind: cart().occupants[i].kind, phase: cart().occupants[i].phase, queued: cart().occupants[i].queued } : null); },
    get riding() { return riding(); },
    get standing() { return standingNow(); },
    get anyOut() { return !!ownWagon() || driven.size > 0; },
    stopsSwing,
    peeking: c => !!peekEntry(c), // A bandit up over the side of the bed they ride in.
    withoutSides(work) { // Ask the world something with no wagon in it.
      const carts = [ownWagon()?.cart, ...[...driven].map(w => w.cart)].filter(Boolean);
      for (const one of carts) one.selfQuery++;
      try { return work(); } finally { for (const one of carts) one.selfQuery--; }
    },
    get standingFloorY() { return standingNow() ? floorNow() : null; }, // The planks under the player, or null.
    restPlayerWeapon: underPlayer(restWeapon),
    get draftOverrideId() { return rig?.draftOverride?.stableId || null; },
    get draftBusyIds() { return draftBusyIds(); },
    get tempLivery() { return rig?.tempLivery || null; },
    get hitchedLivestockId() { return rig?.livestock?.id || parked()?.livestockId || null; }, // Still in harness while parked out of sight.
    get parked() { return parked(); },
    get driving() { return driving(); },
    get aboard() { return playerAboard(); }, // On any wagon, seated or standing.
    get passenger() { return passenger; },
    get riderFacingRad() { return seated() && rig.area === deps.getCurrentArea() ? rig.sim.wagonHeading - (def().seats[seatIndex()].yaw || 0) : null; },
    get cameraDistanceScale() { return driving() ? 1 : 1 - SIDE_ZOOM * sideZoom; }, // Driving distance is the reins camera profile's zoom now (js/camera-profiles.js), no hidden pull-back.
    sideFootingAt: underPlayer(sideFootingAt), addCameraObstacles: underPlayer(addCameraObstacles), considerBoarder: boardWhereTargetIs, ownsEnemy, advanceOwnedEnemy, pinBoarders, noteSeatedMelee,
    get seated() { return seated() && rig.area === deps.getCurrentArea(); },
    get boarders() { return cart().boarders.map(e => ({ phase: e.phase, u: e.spot.u, w: e.spot.w })); },
    // Where the live wagon is and how it moves, or null: { area, x, z (hitch), axleX, axleZ, speed, cruiseSpeed, aboard }.
    get location() {
      if (!rig) return null;
      const a = axle(rig.sim);
      return { area: rig.area, x: rig.sim.x, z: rig.sim.z, axleX: a.x, axleZ: a.z, speed: rig.sim.speed, cruiseSpeed: rig.stats?.cruiseSpeed ?? def().cruiseSpeed, aboard: aboard() };
    },
    get crossing() { return crossing?.to || null; },
    get cameraLiftTiles() { return 0; }, // Driving lift folded into the reins profile's vertical offset (default 0.35).
    // The driving view stays on the rider (not the animal, which swings in an arc ahead of the hinge) and takes only
    // part of a jump, so the cart leaps within a steady frame. Passengers and walkers in the bed keep the ordinary
    // view; it is only handed their position so it does not trail behind a moving cart.
    get cameraTarget() { return cameraTarget(); },
    get cameraFovKickDeg() { return fovKick; },
    debugSnapshot() {
      return {
        ...debug, driven: [...driven].map(({ id, sim }) => ({ id, x: sim.x, z: sim.z, speed: sim.speed })), seat: seated() ? def().seats[seatIndex()].id : null, passengers: def().seats.map((_, i) => cart().occupants[i] ? { id: cart().occupants[i].id, phase: cart().occupants[i].phase, queued: cart().occupants[i].queued } : null), deck: deck ? { u: deck.u, w: deck.w } : null, boarders: cart().boarders.map(e => ({ phase: e.phase, u: e.spot.u, w: e.spot.w })), duck: duckDrop(), cargo: rig?.cargo.map(b => b?.displayName || null), savedCargo: rig?.cargoData?.map(b => b?.kind || null), cargoSaving: !!rig?.cargoDirty, cargoRestoring: rig?.cargoRestoring?.size || 0, draft: draftKey, draftOverride: rig?.draftOverride || null, tempLivery: rig?.tempLivery ? { id: rig.tempLivery.id, name: rig.tempLivery.name } : null, swap: cart().swapController?.state || null,
        wall: cart().wallTravel ? { phase: cart().wallTravel.phase, u: cart().wallTravel.u, lateral: cart().wallTravel.lateral, driverless: cart().wallTravel.driverless, pitch: cart().wallTravel.pitch, animalPitch: cart().wallTravel.animalPitch, hitchY: cart().wallTravel.hitch.y, axleY: cart().wallTravel.axle.y, animalY: cart().wallTravel.animal.y } : null,
        navigation: rig ? { course: cart().intent, threading: rig.sim.threading, squeeze: rig.sim.squeeze,
          rail: rig.sim.rail ? { ...rig.sim.rail } : null, avoid: rig.sim.avoid, ease: rig.sim.ease } : null,
        audio: rig?.audio.debugSnapshot() ?? null,
        animal: rig?.animal ? { kind: rig.animal.creatureKey, frame: rig.animal.currentFrameUrl, visible: !!rig.animal.avatarRef?.group?.visible } : null,
        sim: rig ? (({ x, z, heading, wagonHeading, speed, wheat, boost, cruising, air, jumps, onRoad, bumps, travelled, drifting, drifts, roll, rockRoll, avoid, squeezes }) =>
          ({ x, z, heading, wagonHeading, speed, wheat, boost, cruising, air, jumps, onRoad, bumps, travelled, drifting, drifts, roll, rockRoll, avoid, squeezes }))(rig.sim) : null,
      };
    },
  };
})();
