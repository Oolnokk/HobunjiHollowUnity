// Ruined Forts: generated wilderness strongholds that can take a bandit camp's
// place, the way some bandit gangs already move into caves.
//
// A fort is a list of rectangular house pieces (curtain walls, corner towers,
// gate towers, a keep, side ranges) around a central courtyard, built through
// HousePieceGen.buildGroupFromPiece like any custom house: flat roofs with a
// short brick wall in place of a railing. Before bricks are placed every
// exterior surface is wonked (shared corners move together) and random patches
// are masked off so no bricks are laid there.
//
// The exterior stands in the zone; the keep door leads to an interior map that
// is rebuilt from the mapId alone. The gang is registered with BanditCamps as
// a hideout: part of it holds the courtyard, the rest and the captain wait
// inside. Casualties are saved per world and Tothal cycle.
(function (root) {
  'use strict';

  const MAP_PREFIX = 'map_i_fort_';
  const WALL_H = 2.0, TOWER_H = 2.8, GATE_H = 2.6, KEEP_H = 2.5, RANGE_H = 1.6;
  const PARAPET_H = 0.45, PARAPET_T = 0.22;
  const WONK = 0.07;          // Largest vertex offset, in tiles.
  const SEGMENT = 1.8;        // Longest un-jointed run of a surface.
  const BACKING_INSET = 0.05; // Keeps the stone backing behind the brick faces.
  const COURTYARD_GUARDS = 4;

  function hash(text) {
    let h = 2166136261;
    const s = String(text);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ── Layout ────────────────────────────────────────────────────────
  // Local tiles, origin at the north-west corner, +y south (the gate side).
  // Natural wilderness rarely has large clear shelves, so a fort is tried at
  // each size, largest first: [width, depth].
  const SIZES = [[15, 14], [13, 12], [11, 11]];

  function layout(seed, size = 0) {
    const rng = makeRng(seed);
    const [W, H] = SIZES[size];
    const gx = Math.floor(W / 2);
    const pieces = [];
    const add = (id, x, y, w, h, height, parapet, extra) => pieces.push({ id, x, y, w, h, height, parapet, ...extra });
    const all = 'nsew';
    add('tower_nw', 0, 0, 2, 2, TOWER_H, all);
    add('tower_ne', W - 2, 0, 2, 2, TOWER_H, all);
    add('tower_sw', 0, H - 2, 2, 2, TOWER_H, all);
    add('tower_se', W - 2, H - 2, 2, 2, TOWER_H, all);
    add('wall_n', 2, 0, W - 4, 1, WALL_H, 'n');
    add('wall_w', 0, 2, 1, H - 4, WALL_H, 'w');
    add('wall_e', W - 1, 2, 1, H - 4, WALL_H, 'e');
    add('wall_sw', 2, H - 1, gx - 4, 1, WALL_H, 's');
    add('wall_se', gx + 3, H - 1, W - 5 - gx, 1, WALL_H, 's');
    add('gate_w', gx - 2, H - 2, 1, 2, GATE_H, all);
    add('gate_e', gx + 2, H - 2, 1, 2, GATE_H, all);
    const keepW = W >= 13 ? 7 : 5;
    add('keep', gx - Math.floor(keepW / 2), 1, keepW, 4, KEEP_H, all, { door: 's' });
    const sides = rng() < 0.5 ? [rng() < 0.5 ? 'w' : 'e'] : ['w', 'e'];
    for (const side of sides) {
      const y = 6; // Row 5 stays open so the ground beside the keep is never sealed off.
      add('range_' + side, side === 'w' ? 1 : W - 3, y, 2, Math.min(3 + Math.floor(rng() * 2), H - 2 - y), RANGE_H, all);
    }
    const solid = new Set();
    for (const p of pieces) for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) solid.add(x + ',' + y);
    const keep = pieces.find(p => p.id === 'keep');
    const door = { x: keep.x + Math.floor(keep.w / 2), y: keep.y + keep.h }; // The tile in front of the keep door.
    // Only ground reachable through the gate counts: small nooks behind a range stay empty.
    const reached = new Set([(gx) + ',' + (H - 1)]), queue = [{ x: gx, y: H - 1 }], courtyard = [];
    for (let i = 0; i < queue.length; i++) {
      const { x, y } = queue[i];
      if (y < H - 1 && !(Math.abs(x - door.x) <= 1 && y <= door.y)) courtyard.push({ x, y });
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        const key = nx + ',' + ny;
        if (nx < 1 || ny < 1 || nx > W - 2 || ny > H - 1 || solid.has(key) || reached.has(key)) continue;
        reached.add(key);
        queue.push({ x: nx, y: ny });
      }
    }
    return { seed, size, W, H, pieces, solid, door, courtyard, gate: { x: gx - 1, y: H - 1, w: 3 } };
  }

  // The stampable footprint: plain reserved ground plus one approach row
  // before the gate, with no locale objects.
  function localeDef(plan) {
    const tiles = {};
    for (let y = 0; y <= plan.H; y++) for (let x = 0; x < plan.W; x++) tiles[x + ',' + y] = { type: 'grass' };
    return { id: 'locale_ruined_fort', name: 'Ruined Fort', category: 'ruined_fort', cols: plan.W, rows: plan.H + 1, tiles, objects: [],
      placement: { mode: 'temporary', clearanceTiles: 0, requiresFlatGround: true, minDistanceFromEntry: 14 } };
  }

  // ── Wonked surfaces ───────────────────────────────────────────────
  // The offset depends only on the unmoved position, so surfaces that share a
  // corner or an edge point stay joined.
  function wonk(seed, p) {
    const key = p.map(v => Math.round(v * 50)).join(',');
    const r = makeRng(hash(seed + ':' + key));
    const dx = (r() * 2 - 1) * WONK, dy = (r() * 2 - 1) * WONK, dz = (r() * 2 - 1) * WONK;
    return [p[0] + dx, p[1] <= 0.001 ? p[1] : p[1] + dy, p[2] + dz]; // Feet stay on the ground.
  }

  const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // Splits the quad a(bottom-left) b(bottom-right) c(top-right) d(top-left),
  // counter-clockwise seen from outside, into wonked house-piece faces. Each
  // patch becomes a brick face ('wall') and a stone backing face just behind.
  function addSurface(out, seed, corners, options = {}) {
    const [a, b, c, d] = corners;
    const nu = Math.max(1, Math.ceil(distance(a, b) / SEGMENT)), nv = Math.max(1, Math.ceil(distance(a, d) / SEGMENT));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const sink = p => [p[0] - n[0] / len * BACKING_INSET, p[1] - n[1] / len * BACKING_INSET, p[2] - n[2] / len * BACKING_INSET];
    const at = (i, j) => lerp3(lerp3(a, b, i / nu), lerp3(d, c, i / nu), j / nv);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const quad = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)].map(p => wonk(seed, p));
      const [qa, qb, qc, qd] = quad;
      // HousePieceGen reads a wall face as bottom-right, top-right, top-left, bottom-left.
      out.faces.push({ id: 'f' + out.faces.length, tag: 'wall', v: [qb, qc, qd, qa] });
      out.faces.push({ id: 'b' + out.faces.length, tag: 'chimney', v: quad.map(sink) });
    }
    // Bare patches: no bricks within these spheres.
    const area = distance(a, b) * distance(a, d);
    const rng = makeRng(hash(seed + ':mask:' + a.join(',') + ':' + c.join(',')));
    for (let k = Math.floor(area / 7 + rng()); k > 0; k--) {
      if (options.noMask) break;
      const centre = lerp3(lerp3(a, b, rng()), lerp3(d, c, rng()), rng());
      out.masks.push({ x: centre[0], y: centre[1], z: centre[2], r: 0.22 + rng() * 0.42 });
    }
  }

  // Upright box: four sides and a top, in local tiles.
  function addBox(out, seed, x0, z0, x1, z1, y0, y1, options = {}) {
    const skip = options.skip || '';
    if (!skip.includes('s')) addSurface(out, seed, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], options);
    if (!skip.includes('n')) addSurface(out, seed, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], options);
    if (!skip.includes('e')) addSurface(out, seed, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], options);
    if (!skip.includes('w')) addSurface(out, seed, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], options);
    addSurface(out, seed, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], options); // Flat roof or wall top.
  }

  // One house piece: body, short roof wall, and a dark doorway when it has one.
  function pieceSurfaces(plan, piece) {
    const out = { faces: [], masks: [] };
    const seed = plan.seed;
    const x0 = piece.x, z0 = piece.y, x1 = piece.x + piece.w, z1 = piece.y + piece.h, top = piece.height;
    if (piece.door === 's') {
      const l = plan.door.x, r = l + 1, lintel = 1.5;
      addBox(out, seed, x0, z0, x1, z1, 0, top, { skip: 's' });
      addSurface(out, seed, [[x0, 0, z1], [l, 0, z1], [l, top, z1], [x0, top, z1]]);
      addSurface(out, seed, [[r, 0, z1], [x1, 0, z1], [x1, top, z1], [r, top, z1]]);
      addSurface(out, seed, [[l, lintel, z1], [r, lintel, z1], [r, top, z1], [l, top, z1]], { noMask: true });
      out.faces.push({ id: 'door', tag: 'doorOpening', v: [[l, 0, z1 - 0.18], [r, 0, z1 - 0.18], [r, lintel, z1 - 0.18], [l, lintel, z1 - 0.18]] });
    } else addBox(out, seed, x0, z0, x1, z1, 0, top);
    const y1 = top + PARAPET_H;
    if (piece.parapet.includes('n')) addBox(out, seed, x0, z0, x1, z0 + PARAPET_T, top, y1);
    if (piece.parapet.includes('s')) addBox(out, seed, x0, z1 - PARAPET_T, x1, z1, top, y1);
    if (piece.parapet.includes('w')) addBox(out, seed, x0, z0 + PARAPET_T, x0 + PARAPET_T, z1 - PARAPET_T, top, y1);
    if (piece.parapet.includes('e')) addBox(out, seed, x1 - PARAPET_T, z0 + PARAPET_T, x1, z1 - PARAPET_T, top, y1);
    return out;
  }

  // The arch carrying the wall walk over the open gate.
  function gateSurfaces(plan) {
    const out = { faces: [], masks: [] };
    const { x, y, w } = plan.gate;
    const x0 = x, x1 = x + w, z0 = y, z1 = y + 1;
    addBox(out, plan.seed, x0, z0, x1, z1, 1.9, WALL_H, { skip: 'ew' });
    addSurface(out, plan.seed, [[x0, 1.9, z0], [x1, 1.9, z0], [x1, 1.9, z1], [x0, 1.9, z1]], { noMask: true }); // Underside.
    addBox(out, plan.seed, x0, z1 - PARAPET_T, x1, z1, WALL_H, WALL_H + PARAPET_H);
    return out;
  }

  // Wraps surfaces as a house-piece record for HousePieceGen (gridSize 1 keeps
  // the faces' local tile coordinates as they are).
  function pieceRecord(id, surfaces) {
    return { id: 'ruined_fort_' + id, name: 'Ruined Fort ' + id, gridSize: 1, tileSize: 1,
      placementOrigin: 'fullFootprint', footprint: { cells: [{ x: 0, y: 0 }] }, base: { faces: surfaces.faces } };
  }

  function exteriorPieces(plan) {
    return plan.pieces.map(piece => ({ id: piece.id, surfaces: pieceSurfaces(plan, piece) }))
      .concat({ id: 'gate_arch', surfaces: gateSurfaces(plan) });
  }

  // ── Interior map ──────────────────────────────────────────────────
  const INTERIOR = {
    cols: 17, rows: 15,
    // [x0, y0, x1, y1]: entry hall, great hall, west and east wings, captain's chamber, doorways, exit nub.
    rooms: [[6, 9, 10, 12], [5, 3, 11, 7], [1, 3, 3, 10], [13, 3, 15, 10], [6, 0, 10, 1],
      [8, 8, 8, 8], [4, 5, 4, 5], [12, 5, 12, 5], [8, 2, 8, 2], [8, 13, 8, 13]],
    exit: [8, 13],
    captain: [8, 0],
    spawns: [[8, 4], [6, 6], [10, 6], [2, 4], [2, 8], [14, 4], [14, 8], [7, 10], [9, 4], [6, 1], [10, 1], [2, 6], [14, 6]],
    furniture: [['campfireFurniture', 7, 6], ['crateStackFurniture', 1, 3], ['crateStackFurniture', 15, 10], ['chairSimpleFurniture', 10, 0],
      ['bedrollFurniture', 1, 6], ['bedrollFurniture', 15, 6], ['tableSmallFurniture', 6, 0]],
  };

  function makeMapData(mapId) {
    if (!isFortMapId(mapId)) return null;
    const floor = [];
    for (const [x0, y0, x1, y1] of INTERIOR.rooms) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) floor.push([x, y]);
    return {
      schema: 'hobunji_building_interior.v1', id: mapId, name: 'Ruined Fort', cols: INTERIOR.cols, rows: INTERIOR.rows,
      floor, colliders: INTERIOR.furniture.map(([, col, row]) => [col, row]),
      furniture: INTERIOR.furniture.map(([itemKey, col, row], i) => ({ id: 'fort_f' + i, itemKey, col, row, rotY: 0 })),
      exits: [{ id: 'exit_fort_door', label: 'Out to the Courtyard', tiles: [INTERIOR.exit] }],
    };
  }

  function isFortMapId(mapId) { return typeof mapId === 'string' && mapId.startsWith(MAP_PREFIX); }

  // ── Runtime ───────────────────────────────────────────────────────
  let deps = null;
  let saved = {};              // zoneId|cycle -> { zoneId, mapId, seed, site, occupantsCleared, hideoutGang }
  const meshes = new Map();    // zoneId -> { group, zi }
  const spawning = new Set();  // Area ids with a garrison pass in flight.
  let sinceTick = 0, brickPromise = null;

  function init(injected) { deps = injected; }

  function cycle() { return Number(root.CalendarSystem?.tothalCycle?.() ?? 1); }
  function stateKey(zoneId) { return zoneId + '|' + cycle(); }
  function currentState(zoneId) { return saved[stateKey(zoneId)] || null; }
  function stateForMap(mapId) { return Object.values(saved).find(s => s.mapId === mapId && s.key === stateKey(s.zoneId)) || null; }
  function profileFor(state) { return { zoneId: state.zoneId, mapId: state.mapId, signature: state.mapId }; }

  function serialize() {
    const forts = {};
    for (const [key, state] of Object.entries(saved)) if (state.key === stateKey(state.zoneId)) forts[key] = JSON.parse(JSON.stringify(state));
    return { version: 1, forts };
  }
  function restore(data) {
    saved = data?.version === 1 && data.forts ? JSON.parse(JSON.stringify(data.forts)) : {};
    for (const zoneId of [...meshes.keys()]) disposeZone(zoneId);
    root.BanditCamps?.invalidateHideoutRegistrations?.();
  }
  function save() { deps?.save?.(); }

  // Called while BanditCamps seeds a zone. `stampSite(locale, rng, site)` reserves
  // ground (at `site` when restoring one) and returns the temporary-locale
  // instance, or null when nothing fits. Returns the hideout site, or null.
  function siteForZone(zoneId, chance, stampSite) {
    const world = root.__hobunjiPlayerProfile?.worldId || 'world';
    const key = stateKey(zoneId);
    const seed = hash(world + '|fort|' + key);
    let state = saved[key];
    if (!state && makeRng(seed)() >= chance) return null; // Same answer every visit this cycle.
    let plan = null, instance = null;
    for (const size of state ? [state.size] : SIZES.keys()) {
      plan = layout(state?.seed ?? seed, size);
      instance = stampSite(localeDef(plan), makeRng(plan.seed ^ 0x51f0), state?.site || null);
      if (instance) break;
    }
    if (!instance) return null;
    if (!state) {
      state = saved[key] = { key, zoneId, mapId: MAP_PREFIX + plan.seed.toString(36), seed: plan.seed, size: plan.size,
        site: { ...instance.site }, anchorX: instance.anchorX, anchorY: instance.anchorY, occupantsCleared: false };
      save();
    }
    return { profile: profileFor(state), state, site: instance.site };
  }

  function recordDeath(actor) {
    const state = stateForMap(actor?.fortMapId);
    const gang = state?.hideoutGang;
    const slot = actor?.hideoutSlot;
    if (!gang || !Number.isInteger(slot) || slot < 0 || slot >= gang.ranks.length || gang.deadSlots.includes(slot)) return false;
    gang.deadSlots.push(slot);
    if (gang.ranks[slot] === 'captain') gang.captainDefeated = true;
    state.occupantsCleared = gang.deadSlots.length >= gang.ranks.length;
    save();
    return true;
  }

  // Slots holding the courtyard; the captain and everyone else wait inside.
  function courtyardSlots(gang) {
    const others = gang.ranks.map((rank, slot) => (rank === 'captain' ? -1 : slot)).filter(slot => slot >= 0);
    return others.slice(others.length - Math.min(COURTYARD_GUARDS, Math.floor(others.length / 2)));
  }

  function tileWorld(col, row) {
    return { x: (col + 0.5) * deps.TILE, y: (row + 0.5) * deps.TILE };
  }

  function spawnPoints(state, inside) {
    const gang = state.hideoutGang;
    const guards = courtyardSlots(gang);
    if (!inside) {
      const plan = layout(state.seed, state.size);
      const step = Math.max(1, Math.floor(plan.courtyard.length / Math.max(1, guards.length)));
      return guards.map((slot, i) => {
        const t = plan.courtyard[(i * step + Math.floor(step / 2)) % plan.courtyard.length];
        return { slot, ...tileWorld(state.anchorX + t.x, state.anchorY + t.y) };
      });
    }
    let next = 0;
    return gang.ranks.map((rank, slot) => {
      if (guards.includes(slot)) return null;
      const spot = rank === 'captain' ? INTERIOR.captain : INTERIOR.spawns[next++ % INTERIOR.spawns.length];
      return { slot, ...tileWorld(spot[0], spot[1]) };
    }).filter(Boolean).sort((a, b) => (gang.ranks[a.slot] === 'captain') - (gang.ranks[b.slot] === 'captain')); // The slow captain portrait never holds up the rest.
  }

  async function garrison(state, areaId, inside) {
    if (spawning.has(areaId)) return;
    spawning.add(areaId);
    try {
      const cfg = await root.BanditCombat.loadGangConfig();
      if (!cfg || deps.getCurrentArea() !== areaId) return;
      const unrolled = !state.hideoutGang;
      const rec = root.BanditCamps.registerHideout(profileFor(state), state, state.site, cfg);
      if (!rec) return;
      if (unrolled) save(); // Registration just rolled the gang.
      const gang = state.hideoutGang;
      for (const point of spawnPoints(state, inside)) {
        if (deps.getCurrentArea() !== areaId || !saved[state.key]) return;
        if (gang.deadSlots.includes(point.slot)) continue;
        if ([...deps.hostileObjects].some(c => c.fortMapId === state.mapId && c.hideoutSlot === point.slot && c.health > 0)) continue;
        const entity = await root.BanditCamps.spawnHideoutMember(rec, point.slot, point.x, point.y, { areaId, fortMapId: state.mapId });
        if (!entity) continue;
        if (deps.getCurrentArea() !== areaId || gang.deadSlots.includes(point.slot)) { deps.despawnCreature?.(entity); continue; }
        deps.hostileObjects.add(entity);
        rec.gangIds.add(entity.id);
      }
    } catch (error) {
      deps.debugLog?.('Ruined fort garrison failed: ' + error.message, 'warn');
    } finally {
      spawning.delete(areaId);
    }
  }

  // ── Exterior meshes ───────────────────────────────────────────────
  function buildExterior(plan, anchorX, anchorY, elevationY) {
    const group = new root.THREE.Group();
    group.name = 'RuinedFort';
    const stone = new root.THREE.MeshLambertMaterial({ color: 0x6f6a62, side: root.THREE.DoubleSide });
    for (const { id, surfaces } of exteriorPieces(plan)) {
      const masks = surfaces.masks.map(m => ({ x: m.x + anchorX, y: m.y + elevationY, z: m.z + anchorY, r: m.r }));
      const built = root.HousePieceGen.buildGroupFromPiece(root.THREE, pieceRecord(id, surfaces), anchorX, anchorY, {
        elevationY,
        wallBuilder: deps.wallBuilder,
        matStone: stone,
        wbOpts: { unitMult: 0.4375, rockScale: 1.5, preScale: [1, 1, 0.6], brickJitter: { rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 },
          keepBrick: p => !masks.some(m => (p.x - m.x) ** 2 + (p.y - m.y) ** 2 + (p.z - m.z) ** 2 < m.r * m.r) },
      });
      built.name = 'RuinedFortPiece_' + id;
      // Backing stone takes the farm-cliff surface treatment (no generated outline).
      for (const mesh of built.children) {
        if (mesh.userData?.housePieceFaceTag !== 'chimney') continue;
        root.NaturalSurfaceMaterials?.naturalizeMesh?.(mesh, 'rocks', 'planar-stretch');
        root.FacetedNaturalSurfaceShellReduction?.suppressMesh?.(mesh, 'rocks');
      }
      group.add(built);
    }
    return group;
  }

  function ensureBricks() {
    brickPromise ||= Promise.resolve(deps.wallBuilder?.loadDefaultGlb?.()).catch(error => {
      brickPromise = null;
      deps.debugLog?.('Ruined fort bricks unavailable: ' + error.message, 'warn');
      throw error;
    });
    return brickPromise;
  }

  function disposeZone(zoneId) {
    const entry = meshes.get(zoneId);
    if (!entry) return;
    entry.zi.scene.remove(entry.group);
    entry.group.traverse(o => { if (o.geometry && !o.isInstancedMesh) o.geometry.dispose(); }); // Brick geometry belongs to the WallBuilder library.
    for (const t of entry.blocked) { const tile = entry.zi.grid?.[t.r]?.[t.c]; if (tile?._banditTentCollisionId === entry.id) delete tile._banditTentCollisionId; }
    if (entry.transition) {
      const i = entry.zi.transitions?.indexOf(entry.transition);
      if (i >= 0) entry.zi.transitions.splice(i, 1);
    }
    meshes.delete(zoneId);
    root.NearbyVolumeCollision?.invalidate?.();
  }

  async function ensureExterior(zoneId, state) {
    const zi = deps.zoneScenes.get(zoneId);
    if (!zi?.grid) return;
    const existing = meshes.get(zoneId);
    if (existing?.zi === zi && existing.group.parent === zi.scene && existing.key === state.key) return;
    await ensureBricks();
    if (deps.zoneScenes.get(zoneId) !== zi || meshes.get(zoneId) !== existing) return;
    disposeZone(zoneId);
    const plan = layout(state.seed, state.size);
    const tier = zi.grid[state.anchorY]?.[state.anchorX]?.elevTier || 0;
    const group = buildExterior(plan, state.anchorX, state.anchorY, deps.NORMAL_TOP + tier * deps.PLATEAU_UNIT);
    zi.scene.add(group);
    const id = 'ruined_fort_' + zoneId;
    const blocked = [...plan.solid].map(key => {
      const [x, y] = key.split(',').map(Number);
      return { c: state.anchorX + x, r: state.anchorY + y };
    });
    for (const t of blocked) { const tile = zi.grid[t.r]?.[t.c]; if (tile) tile._banditTentCollisionId = id; } // Shared cheap solid-structure mask.
    const transition = { id: id + '_door', label: 'Enter the Keep', area: zoneId, target: 'building', targetMapId: state.mapId,
      col: state.anchorX + plan.door.x, row: state.anchorY + plan.door.y };
    zi.transitions?.push(transition);
    meshes.set(zoneId, { group, zi, blocked, transition, id, key: state.key });
    root.NearbyVolumeCollision?.invalidate?.();
  }

  // Called every gameplay frame; does its work twice a second.
  function tick(dt) {
    if (!deps) return;
    sinceTick += dt;
    if (sinceTick < 0.5) return;
    sinceTick = 0;
    const area = deps.getCurrentArea();
    if (isFortMapId(area)) {
      const state = stateForMap(area);
      if (state) garrison(state, area, true);
      return;
    }
    const state = currentState(area);
    if (!state) { disposeZone(area); return; }
    ensureExterior(area, state).catch(error => deps.debugLog?.('Ruined fort build failed: ' + error.message, 'warn'));
    if (deps.zoneScenes.get(area)) garrison(state, area, false);
  }

  function debugSnapshot() {
    return Object.values(saved).map(s => ({ zoneId: s.zoneId, mapId: s.mapId, site: s.site, door: meshes.get(s.zoneId)?.transition,
      gang: s.hideoutGang?.ranks.length || 0, dead: s.hideoutGang?.deadSlots.length || 0, cleared: !!s.occupantsCleared,
      built: meshes.has(s.zoneId),
      live: [...(deps?.hostileObjects || [])].filter(c => c.fortMapId === s.mapId && c.health > 0).map(c => ({ slot: c.hideoutSlot, area: c.areaId, col: Math.floor(c.x / deps.TILE), row: Math.floor(c.y / deps.TILE) })) }));
  }

  root.RuinedForts = {
    init, tick, serialize, restore, siteForZone, recordDeath, makeMapData, isFortMapId, debugSnapshot,
    hasFort: zoneId => !!currentState(zoneId),
    _test: { SIZES, layout, localeDef, exteriorPieces, pieceRecord, buildExterior, INTERIOR, spawnPoints },
  };
})(typeof window !== 'undefined' ? window : globalThis);
