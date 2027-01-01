// Ruined Forts: generated wilderness strongholds that can take a bandit camp's
// place, the way some bandit gangs already move into caves.
//
// Every wilderness zone tries for several (campLifecycle.fortsPerZone). A site
// is a full fort, or where none fits, a lone ruined tower (one lean, top sheared
// off on a diagonal). Fort walls and keep carry shingled canopies
// (js/ruined-fort-canopy.js) and crossbowmen/throwers; interiors have tilted
// brick floors and ceilings (js/ruined-fort-interior.js). Every full fort is
// badly damaged in one of several ways (js/ruined-fort-damage.js).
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
  const WALL_H = 2.0, TOWER_H = 2.6, // A jump up from the wall walk reaches a corner tower.
     GATE_H = 2.6, KEEP_H = 2.5, RANGE_H = 2.0; // Ranges sit at wall height so their canopies join the wall's.
  const RUIN_TOWER_H = 4.8, ROOFED_CHANCE = 0.7; // Lone towers: most still stand to full height under one canopy.
  const PARAPET_H = 0.45, PARAPET_T = 0.22;
  const WONK = 0.07;          // Largest vertex offset, in tiles.
  const LADDER_PROBE = 0.3; // Bricks this close to a wall's true face belong to it.
  const FLARE = 0.25; // How far wall feet spread past the footprint, in tiles.
  // Walkers collide with the wonked wall planes themselves (wallCollision), so
  // exterior bricks are thinned and sunk to stand only about 0.05 tiles proud
  // of them, shallow enough not to poke through a parapet.
  const BRICK_DEPTH = 0.3, BRICK_SINK = 0.06;
  const BODY_H = 0.6; // Height at which a walker on the ground meets a wall.
  const SEGMENT = 1.8;        // Longest un-jointed run of a surface.
  const BACKING_INSET = 0.05; // Keeps the stone backing behind the brick faces.
  const GARRISON_RANGE_TILES = 40; // Guards are created once a player is this near; they stay hidden beyond 18 (js/wilderness-simulation-lod.js).
  const COURTYARD_GUARDS = 4;
  const TOWER_PREFIX = MAP_PREFIX + 'tower-';
  const INTERIOR_WALL_H = 2.2;
  const MIN_TIER = 4; // Zero-based: 5 to 8 stars only, where captains start dropping their weapons.
  const ABANDONED_DAYS = 3; // A cleared fort burns and stands empty until this many midnights have passed.
  const FIRE_SPACING = 0.55; // Tiles between the flame origins along a burning parapet.
  // The blaze on each day since the clearing, dying down toward the next gang.
  const BLAZE_DAYS = [ // `range` and `volume` are its crackle's.
    { scale: 4, perOrigin: 34, range: 14, volume: 0.9 }, { scale: 2.6, perOrigin: 24, range: 11, volume: 0.7 }, { scale: 1.4, perOrigin: 14, range: 8, volume: 0.5 }];
  const SENTRY_WEAPONS = ['crossbow', 'fishingspear', 'crossbow', 'fishingspear'];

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

  function layout(seed, size = 0, damage = null) {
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
    // A one-tile sliver of front wall has no ground to lean a ladder on, so it stands
    // as high as the towers beside it and shares their roof.
    add('wall_sw', 2, H - 1, gx - 4, 1, gx - 4 === 1 ? TOWER_H : WALL_H, 's');
    add('wall_se', gx + 3, H - 1, W - 5 - gx, 1, W - 5 - gx === 1 ? TOWER_H : WALL_H, 's');
    add('gate_w', gx - 2, H - 2, 1, 2, GATE_H, all, { roofAxis: 'x' }); // Gate towers and ranges ridge east-west.
    add('gate_e', gx + 2, H - 2, 1, 2, GATE_H, all, { roofAxis: 'x' });
    const keepW = W >= 13 ? 7 : 5;
    add('keep', gx - Math.floor(keepW / 2), 1, keepW, 4, KEEP_H, all, { door: 's' });
    const sides = rng() < 0.5 ? [rng() < 0.5 ? 'w' : 'e'] : ['w', 'e'];
    for (const side of sides) {
      const y = 6; // Row 5 stays open so the ground beside the keep is never sealed off.
      add('range_' + side, side === 'w' ? 1 : W - 3, y, 2, Math.min(3 + Math.floor(rng() * 2), H - 2 - y), RANGE_H, all, { roofAxis: 'x' });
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
    // Sections roof like the rooms of a house; the gate arch is one more.
    const sections = pieces.concat({ id: 'gatehouse', x: gx - 1, y: H - 1, w: 3, h: 1, height: WALL_H, roofless: true }); // The low front roofs stop at the gate towers.
    // Each run of touching same-height sections has settled a little: one gently
    // tilted plane that their flat roofs, canopies and sentries all follow.
    const touches = (a, b) => (a.x + a.w === b.x || b.x + b.w === a.x ? Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y)
      : (a.y + a.h === b.y || b.y + b.h === a.y) && Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x));
    for (const first of sections) {
      if (first.tilt) continue;
      const run = [first];
      first.tilt = { sx: (rng() * 2 - 1) * 0.018, sz: (rng() * 2 - 1) * 0.018, cx: first.x + first.w / 2, cz: first.y + first.h / 2 };
      for (let i = 0; i < run.length; i++) for (const next of sections) {
        if (next.tilt || next.height !== first.height || !touches(run[i], next)) continue;
        next.tilt = first.tilt;
        run.push(next);
      }
    }
    // One crossbowman or thrower per side, so every approach is watched.
    // Along a section they stand mid-bay, clear of the canopy's posts (one every two tiles or less).
    const midBay = length => { const bays = Math.ceil(length / 2); return (Math.floor(bays / 2) + 0.5) / bays; };
    const plan = root.RuinedFortDamage?.apply({ variant: 'fort', seed, size, W, H, pieces, sections, solid, door, courtyard, gate: { x: gx - 1, y: H - 1, w: 3 } }, damage)
      || { variant: 'fort', seed, size, W, H, pieces, sections, solid, door, courtyard, gate: { x: gx - 1, y: H - 1, w: 3 } };
    // A sentry whose section fell leaves a hole in the list: saved deaths go by index.
    plan.sentries = [['wall_w', 0.5, null], ['wall_e', 0.5, null], ['keep', null, 0.12], ['gate_e', 0.5, 0.5]].map(([id, fixedU, fixedV]) => {
      const piece = plan.pieces.find(q => q.id === id);
      if (!piece) return null;
      const u = fixedU ?? midBay(piece.w), v = fixedV ?? midBay(piece.h);
      return { piece, x: piece.x + piece.w * u, z: piece.y + piece.h * v };
    });
    return plan;
  }

  function roofY(piece, x, z) {
    const t = piece.tilt;
    return t ? piece.height + t.sx * (x - t.cx) + t.sz * (z - t.cz) : piece.height;
  }

  // ── Ruined tower ──────────────────────────────────────────────────
  // The single direction a tower (and its interior floor) leans.
  function leanFor(seed) {
    const angle = makeRng(seed ^ 0x1ea5)() * Math.PI * 2;
    return { x: Math.cos(angle), z: Math.sin(angle) };
  }

  function towerLayout(seed) {
    const W = 7, H = 7, rng = makeRng(seed ^ 0x70e4);
    const solid = new Set(), courtyard = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (x >= 1 && x <= 5 && y >= 1 && y <= 5) solid.add(x + ',' + y);
      else courtyard.push({ x, y });
    }
    const angle = rng() * Math.PI * 2;
    return { variant: 'tower', W, H, seed, size: 0, pieces: [], solid, courtyard, sentries: [],
      gate: { x: 2, y: 6, w: 3 }, door: { x: 3, y: 6 }, lean: leanFor(seed), leanAmount: 0.11 + rng() * 0.07,
      shear: { x: Math.cos(angle), z: Math.sin(angle), low: 3.0, rise: 2.4 + rng() * 1.0 }, roofStub: rng() < 0.25,
      roofed: makeRng(seed ^ 0x500f)() < ROOFED_CHANCE };
  }

  // Height of the broken top above any point of the tower: a diagonal plane.
  function shearHeight(plan, x, z) {
    const s = plan.shear, reach = 2.5 * (Math.abs(s.x) + Math.abs(s.z));
    return s.low + s.rise * (((x - 3.5) * s.x + (z - 3.5) * s.z) / reach + 1) / 2;
  }

  function towerSurfaces(plan) {
    const lean = p => [p[0] + plan.lean.x * plan.leanAmount * p[1], p[1], p[2] + plan.lean.z * plan.leanAmount * p[1]];
    const out = { faces: [], masks: [], up: (x, y, z) => y, transform: p => lean(flare(p, 1, 1, 6, 6, RUIN_TOWER_H)) };
    const seed = plan.seed, rng = makeRng(seed ^ 0xb12c), lintel = 1.5, T = 0.42;
    const top = (x, z) => (plan.roofed ? RUIN_TOWER_H
      : shearHeight(plan, x, z) + (makeRng(hash(seed + ':jag:' + x + ',' + z))() - 0.5) * 0.55); // Jagged along the break.
    // Each side is five one-tile stretches of wall: [outer start, outer end, inward step].
    const sides = [[[1, 6], [6, 6], [0, -T]], [[6, 6], [6, 1], [-T, 0]], [[6, 1], [1, 1], [0, T]], [[1, 1], [1, 6], [T, 0]]];
    sides.forEach(([from, to, inward], side) => {
      for (let i = 0; i < 5; i++) {
        const at = k => [from[0] + (to[0] - from[0]) * k / 5, from[1] + (to[1] - from[1]) * k / 5];
        const [ax, az] = at(i), [bx, bz] = at(i + 1);
        const ha = Math.max(lintel + 0.25, top(ax, az)), hb = Math.max(lintel + 0.25, top(bx, bz));
        const base = side === 0 && i === 2 ? lintel : 0; // Doorway in the south wall.
        const ix = ax + inward[0], iz = az + inward[1], jx = bx + inward[0], jz = bz + inward[1];
        addSurface(out, seed, [[ax, base, az], [bx, base, bz], [bx, hb, bz], [ax, ha, az]], { outline: true });
        addSurface(out, seed, [[jx, base, jz], [ix, base, iz], [ix, ha, iz], [jx, hb, jz]]);
        addSurface(out, seed, [[ax, ha, az], [bx, hb, bz], [jx, hb, jz], [ix, ha, iz]], { noMask: true });
      }
    });
    out.faces.push({ id: 'door', tag: 'doorOpening', v: [[3, 0, 5.8], [4, 0, 5.8], [4, lintel, 5.8], [3, lintel, 5.8]].map(p => lean([p[0], p[1], p[2] + FLARE * (1 - p[1] / RUIN_TOWER_H)])) });
    if (plan.roofed) { // A closed deck and its short parapet, under the canopy.
      const H = RUIN_TOWER_H;
      addDeck(out, 1, 1, 6, 6, H);
      const gaps = parapetGaps(plan);
      for (const [side, x0, z0, x1, z1] of [['n', 1, 1, 6, 1 + PARAPET_T], ['s', 1, 6 - PARAPET_T, 6, 6], ['w', 1, 1 + PARAPET_T, 1 + PARAPET_T, 6 - PARAPET_T], ['e', 6 - PARAPET_T, 1 + PARAPET_T, 6, 6 - PARAPET_T]]) {
        addParapet(out, seed, side, gaps, x0, z0, x1, z1, H, H + PARAPET_H);
      }
      out.roofAt = () => H;
    } else if (plan.roofStub) { // A surviving scrap of roof deck on the low side.
      const x = 3.5 - plan.shear.x * 1.3, z = 3.5 - plan.shear.z * 1.3;
      addBox(out, seed, x - 1, z - 0.9, x + 1, z + 0.9, shearHeight(plan, x, z) - 0.35, shearHeight(plan, x, z) - 0.18);
    }
    // Fallen masonry around the foot.
    for (let i = 0; i < 7; i++) {
      const spot = plan.courtyard[Math.floor(rng() * plan.courtyard.length)];
      if (Math.abs(spot.x - plan.door.x) <= 1 && spot.y >= 5) continue; // Keep the doorway clear.
      const x = spot.x + 0.15 + rng() * 0.3, z = spot.y + 0.15 + rng() * 0.3, w = 0.25 + rng() * 0.4;
      const stone = [], high = 0.12 + rng() * 0.25;
      addBox({ faces: out.faces, masks: out.masks }, seed, x, z, x + w, z + 0.2 + rng() * 0.35, 0, high, { noMask: true, outline: stone }); // Rubble does not lean.
      if (high >= 0.2) (out.rubble ||= []).push(stone); // Anything lower is stepped over.
    }
    return out;
  }

  function planFor(variant, seed, size, damage) { return variant === 'tower' ? towerLayout(seed) : layout(seed, size, damage); }
  // Forts saved before damage existed keep their footprint: a whole-footprint kind.
  const damageOf = state => state.damage ?? (state.seed % (root.RuinedFortDamage?.WHOLE || 1));
  const planOf = state => planFor(state.variant, state.seed, state.size, damageOf(state));

  // The stampable footprint: plain reserved ground plus one approach row
  // before the gate, with no locale objects.
  function localeDef(plan) {
    const tiles = {};
    for (let y = 0; y <= plan.H; y++) for (let x = 0; x < plan.W; x++) tiles[x + ',' + y] = { type: 'grass' };
    return { id: 'locale_ruined_fort', name: 'Ruined Fort', category: 'ruined_fort', cols: plan.W, rows: plan.H + 1, tiles, objects: [],
      placement: { mode: 'temporary', clearanceTiles: 0, requiresFlatGround: true, minDistanceFromEntry: MIN_TIER * 12 } }; // Where that danger starts: 12 tiles a tier.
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
    const [a, b, c, d] = out.transform ? corners.map(out.transform) : corners; // Lean or roof slant.
    const nu = Math.max(1, Math.ceil(distance(a, b) / SEGMENT)), nv = Math.max(1, Math.ceil(distance(a, d) / SEGMENT));
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const sink = p => [p[0] - n[0] / len * BACKING_INSET, p[1] - n[1] / len * BACKING_INSET, p[2] - n[2] / len * BACKING_INSET];
    const at = (i, j) => lerp3(lerp3(a, b, i / nu), lerp3(d, c, i / nu), j / nv);
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const quad = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)].map(p => wonk(seed, p));
      const [qa, qb, qc, qd] = quad;
      if (options.outline) (Array.isArray(options.outline) ? options.outline : (out.outline ||= [])).push(quad); // A side walkers can run into.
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

  // Masonry batters outward toward the ground: faces on a mass's outline gain
  // FLARE at its foot and none at `height`. Only the drawn walls grow; the
  // colliding footprint and the locale reservation do not.
  function flare(p, x0, z0, x1, z1, height) {
    const d = FLARE * Math.max(0, 1 - p[1] / height);
    const out = (v, lo, hi) => (Math.abs(v - lo) < 1e-6 ? v - d : Math.abs(v - hi) < 1e-6 ? v + d : v);
    return [out(p[0], x0, x1), p[1], out(p[2], z0, z1)];
  }

  // Upright box: four sides and a top, in local tiles.
  function addBox(out, seed, x0, z0, x1, z1, y0, y1, options = {}) {
    const skip = options.skip || '';
    if (!skip.includes('s')) addSurface(out, seed, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], options);
    if (!skip.includes('n')) addSurface(out, seed, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], options);
    if (!skip.includes('e')) addSurface(out, seed, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], options);
    if (!skip.includes('w')) addSurface(out, seed, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], options);
    if (!skip.includes('t')) addSurface(out, seed, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], options); // Flat roof or wall top.
  }

  // A walkable top: boarded over (js/jury-rigged-walls.js) instead of bricked.
  function addDeck(out, x0, z0, x1, z1, y) {
    (out.decks ||= []).push([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]].map(out.transform));
  }

  // Parapets do not collide, so they must be open wherever someone walks: tile
  // edges ("x,z,side") that a ladder crosses or where two level roofs join.
  const EDGE_SIDE = { '0,-1': 'n', '0,1': 's', '-1,0': 'w', '1,0': 'e' };
  function parapetGaps(plan) {
    const gaps = new Set();
    const open = (tile, to) => gaps.add(tile[0] + ',' + tile[1] + ',' + EDGE_SIDE[(to[0] - tile[0]) + ',' + (to[1] - tile[1])]);
    for (const way of accessPlan(plan, (plan.variant === 'tower' ? TOWER_INTERIOR : INTERIOR).ladderSpots).exterior) {
      open(way.top, way.foot);
      if (way.from) open(way.foot, way.top);
    }
    for (const a of plan.sections || []) for (const b of plan.sections) {
      if (a === b || a.tilt !== b.tilt || a.height !== b.height) continue;
      for (let x = a.x; x < a.x + a.w; x++) for (let z = a.y; z < a.y + a.h; z++) {
        for (const to of [[x, z - 1], [x, z + 1], [x - 1, z], [x + 1, z]]) {
          if (to[0] >= b.x && to[0] < b.x + b.w && to[1] >= b.y && to[1] < b.y + b.h) open([x, z], to);
        }
      }
    }
    return gaps;
  }

  // One side of a roof's parapet, broken at its open tile edges.
  function addParapet(out, seed, side, gaps, x0, z0, x1, z1, y0, y1) {
    const alongX = side === 'n' || side === 's';
    const row = side === 'n' ? Math.floor(z0) : side === 's' ? Math.ceil(z1) - 1 : side === 'w' ? Math.floor(x0) : Math.ceil(x1) - 1;
    const end = alongX ? x1 : z1;
    const run = (from, to) => {
      if (to - from <= 0.05) return;
      const rail = []; // A railing: it stops whoever walks the roof, and can be jumped or stood on.
      rail.box = alongX ? [from, z0, to, z1] : [x0, from, x1, to];
      rail.up = (x, y, z) => out.up(x, y, z) - y0;
      rail.deckAt = (x, z) => out.transform([x, y0, z]); // Where that point of its foot ends up once the roof tilts and leans.
      addBox(out, seed, ...rail.box, y0, y1, { outline: rail });
      (out.rails ||= []).push(rail);
    };
    let from = alongX ? x0 : z0;
    for (let k = Math.floor(from); k < end; k++) {
      if (!gaps.has((alongX ? k + ',' + row : row + ',' + k) + ',' + side)) continue;
      run(from, k);
      from = k + 1;
    }
    run(from, end);
  }

  // One house piece: body, short roof wall, and a dark doorway when it has one.
  function pieceSurfaces(plan, piece, gaps) {
    const out = { faces: [], masks: [] };
    const stand = p => (p[1] >= piece.height - 0.001 ? [p[0], p[1] + roofY(piece, p[0], p[2]) - piece.height, p[2]]
      : flare(p, piece.x, piece.y, piece.x + piece.w, piece.y + piece.h, piece.height));
    out.transform = p => settled(plan, stand(p), piece);
    out.up = (x, y, z) => upright(plan, x, y, z, piece) - roofY(piece, x, z) + piece.height;
    out.wallUp = (x, y, z) => upright(plan, x, y, z, piece);
    out.roofAt = (x, z) => root.RuinedFortDamage?.settledY(plan, x, roofY(piece, x, z), z, piece) ?? roofY(piece, x, z);
    const seed = plan.seed;
    const x0 = piece.x, z0 = piece.y, x1 = piece.x + piece.w, z1 = piece.y + piece.h, top = piece.height;
    if (piece.door === 's') {
      const l = plan.door.x, r = l + 1; // The doorway keeps its height however far the keep has sunk.
      const lintel = Math.min(top - 0.1, 1.5 - (root.RuinedFortDamage?.sunk(plan, l + 0.5, z1, piece) || 0));
      addBox(out, seed, x0, z0, x1, z1, 0, top, { skip: 'st', outline: true });
      addSurface(out, seed, [[x0, 0, z1], [l, 0, z1], [l, top, z1], [x0, top, z1]], { outline: true });
      addSurface(out, seed, [[r, 0, z1], [x1, 0, z1], [x1, top, z1], [r, top, z1]], { outline: true });
      addSurface(out, seed, [[l, lintel, z1], [r, lintel, z1], [r, top, z1], [l, top, z1]], { noMask: true });
      out.faces.push({ id: 'door', tag: 'doorOpening', v: [[l, 0, z1 - 0.18], [r, 0, z1 - 0.18], [r, lintel, z1 - 0.18], [l, lintel, z1 - 0.18]]
        .map(p => settled(plan, [p[0], p[1], p[2] + FLARE * (1 - p[1] / top)], piece)) }); // Follows the battered wall.
    } else addBox(out, seed, x0, z0, x1, z1, 0, top, { skip: 't', outline: true });
    addDeck(out, x0, z0, x1, z1, top);
    const y1 = top + PARAPET_H;
    const rim = (side, ...box) => { if (piece.parapet.includes(side)) addParapet(out, seed, side, gaps, ...box, top, y1); };
    rim('n', x0, z0, x1, z0 + PARAPET_T);
    rim('s', x0, z1 - PARAPET_T, x1, z1);
    rim('w', x0, z0 + PARAPET_T, x0 + PARAPET_T, z1 - PARAPET_T);
    rim('e', x1 - PARAPET_T, z0 + PARAPET_T, x1, z1 - PARAPET_T);
    return out;
  }

  // The arch carrying the wall walk over the open gate.
  function gateSurfaces(plan, gaps) {
    const out = { faces: [], masks: [] };
    const { x, y, w } = plan.gate;
    const x0 = x, x1 = x + w, z0 = y, z1 = y + 1;
    const arch = plan.sections.find(s => s.id === 'gatehouse');
    const stand = p => (p[1] >= WALL_H - 0.001 ? [p[0], p[1] + roofY(arch, p[0], p[2]) - WALL_H, p[2]]
      : flare(p, -1, z0, -1, z1, WALL_H)); // Front and back only; its ends rest on the gate towers.
    out.transform = p => settled(plan, stand(p), arch);
    out.up = (x, y, z) => upright(plan, x, y, z, arch) - roofY(arch, x, z) + WALL_H; // Up from its walk, wherever that has tilted to.
    const under = Math.min(1.96, 1.9 - (root.RuinedFortDamage?.sunk(plan, x + w / 2, z1, arch) || 0)); // Still clears a walker's head.
    addBox(out, plan.seed, x0, z0, x1, z1, under, WALL_H, { skip: 'ewt' });
    addDeck(out, x0, z0, x1, z1, WALL_H);
    addSurface(out, plan.seed, [[x0, under, z0], [x1, under, z0], [x1, under, z1], [x0, under, z1]], { noMask: true }); // Underside.
    addParapet(out, plan.seed, 's', gaps, x0, z1 - PARAPET_T, x1, z1, WALL_H, WALL_H + PARAPET_H);
    return out;
  }

  const upright = (plan, x, y, z, section) => root.RuinedFortDamage?.uprightY(plan, x, y, z, section) ?? y;
  const settled = (plan, p, section) => root.RuinedFortDamage?.settle(plan, p, section) || p;

  // Broken stumps and stones where sections fell or were torn away.
  function rubbleSurfaces(plan) {
    const out = { faces: [], masks: [], rubble: [] };
    for (const [x0, z0, x1, z1, high] of root.RuinedFortDamage.rubble(plan, makeRng(plan.seed ^ 0xfa11), new Set())) {
      const stone = [];
      addBox(out, plan.seed, x0, z0, x1, z1, 0, high, { noMask: true, outline: stone });
      if (high >= 0.2) out.rubble.push(stone);
    }
    return out;
  }

  // Wraps surfaces as a house-piece record for HousePieceGen (gridSize 1 keeps
  // the faces' local tile coordinates as they are).
  function pieceRecord(id, surfaces) {
    return { id: 'ruined_fort_' + id, name: 'Ruined Fort ' + id, gridSize: 1, tileSize: 1,
      placementOrigin: 'fullFootprint', footprint: { cells: [{ x: 0, y: 0 }] }, base: { faces: surfaces.faces } };
  }

  function exteriorPieces(plan) {
    if (plan.variant === 'tower') return [{ id: 'tower', surfaces: towerSurfaces(plan) }];
    const gaps = parapetGaps(plan);
    const out = plan.pieces.map(piece => ({ id: piece.id, surfaces: pieceSurfaces(plan, piece, gaps) }));
    if (plan.gate) out.push({ id: 'gate_arch', surfaces: gateSurfaces(plan, gaps) });
    if (plan.damage) out.push({ id: 'fallen', surfaces: rubbleSurfaces(plan) });
    return out;
  }

  // ── Wall collision ────────────────────────────────────────────────
  // Each mass is solid inside the outline its own wonked, flared, leaning wall
  // faces make at the walker's height. Local tiles, and heights measured up the
  // masonry itself (`level`): a level cut through a tipped wall or railing runs
  // out of its top or foot partway along, and an outline missing a side stops nobody.
  const DOOR_SLACK = 0.35; // Door jambs lean with their wall.
  function wallCollision(plan) {
    const level = (x, y, z) => y;
    const mass = (kind, settledQuads, up = level, roofAt = null) => {
      const quads = settledQuads.map(quad => quad.map(v => [v[0], up(v[0], v[1], v[2]), v[2]]));
      const all = quads.flat(), mid = axis => all.reduce((sum, v) => sum + v[axis], 0) / all.length, ys = all.map(v => v[1]);
      const xs = all.map(v => v[0]), zs = all.map(v => v[2]), minX = Math.min(...xs) - 1e-6, maxX = Math.max(...xs) + 1e-6;
      const top = Math.max(...ys);
      let minZ = Math.min(...zs);
      if (maxX > plan.door.x - DOOR_SLACK && minX < plan.door.x + 1 + DOOR_SLACK) minZ = Math.min(minZ, plan.door.y + 0.2); // ringAt pulls the doorway in this far.
      return { kind, quads, up, roofAt, cx: mid(0), cz: mid(2), base: Math.min(...ys), top, rings: new Map(),
        minX, maxX, minZ: minZ - 1e-6, maxZ: Math.max(...zs) + 1e-6, // Every ring of the mass lies inside these.
        cap: Math.min(...quads.map(q => Math.max(q[2][1], q[3][1])).filter(y => y > top - 0.5)) - 0.01 }; // The highest level all its sides reach.
    };
    const masses = exteriorPieces(plan).flatMap(({ surfaces }) => [
      ...(surfaces.outline ? [mass('wall', surfaces.outline, surfaces.wallUp, surfaces.roofAt)] : []),
      ...(surfaces.rails || []).map(q => mass('rail', q, q.up)), // Up from the roof beside it.
      ...(surfaces.rubble || []).map(q => mass('rubble', q)),
    ]);
    // Every walker in the zone asks this, many times per path search, and most stand nowhere near a wall.
    const fort = { minX: Math.min(...masses.map(m => m.minX)), maxX: Math.max(...masses.map(m => m.maxX)), minZ: Math.min(...masses.map(m => m.minZ)), maxZ: Math.max(...masses.map(m => m.maxZ)) };
    const near = (b, x, z, half) => x + half >= b.minX && x - half <= b.maxX && z + half >= b.minZ && z - half <= b.maxZ;
    function ringAt(mass, height) {
      const key = Math.round(height * 4), h = Math.max(mass.base + 0.1, Math.min(mass.cap, key / 4)); // Where every side still has masonry.
      let ring = mass.rings.get(key);
      if (ring) return ring;
      ring = [];
      for (const [a, b, c, d] of mass.quads) { // bottom-left, bottom-right, top-right, top-left.
        if (h < Math.min(a[1], b[1]) || h > Math.max(c[1], d[1])) continue;
        for (const [low, high] of [[a, d], [b, c]]) {
          const q = lerp3(low, high, Math.max(0, Math.min(1, (h - low[1]) / (high[1] - low[1] || 1))));
          let z = q[2];
          // The front-door tile stays deep enough to stand on.
          if (q[0] > plan.door.x - DOOR_SLACK && q[0] < plan.door.x + 1 + DOOR_SLACK && z > plan.door.y && z < plan.door.y + 1) z = Math.min(z, plan.door.y + 0.2);
          ring.push([q[0], z]);
        }
      }
      // A mass is a wonky rectangle, so ordering by bearing closes its outline (and its doorway).
      ring.sort((p, q) => Math.atan2(p[1] - mass.cz, p[0] - mass.cx) - Math.atan2(q[1] - mass.cz, q[0] - mass.cx));
      mass.rings.set(key, ring);
      return ring;
    }
    // Does the axis-aligned square of half-width `half` overlap the polygon?
    function overlaps(ring, x, z, half) {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, az] = ring[j], [bx, bz] = ring[i];
        if ((az > z) !== (bz > z) && x < ax + (bx - ax) * (z - az) / (bz - az)) inside = !inside;
        if (half <= 0) continue;
        let enter = 0, exit = 1; // Clip the edge to the square.
        // Scalar slab clipping: no temporary axis arrays in the A* hot path.
        const dx = bx - ax, dz = bz - az; // Segment direction on each axis.
        if (!dx) { if (Math.abs(ax - x) >= half) exit = -1; }
        else {
          const t0 = (x - half - ax) / dx, t1 = (x + half - ax) / dx;
          enter = Math.max(enter, Math.min(t0, t1));
          exit = Math.min(exit, Math.max(t0, t1));
        }
        if (!dz) { if (Math.abs(az - z) >= half) exit = -1; }
        else {
          const t0 = (z - half - az) / dz, t1 = (z + half - az) / dz;
          enter = Math.max(enter, Math.min(t0, t1));
          exit = Math.min(exit, Math.max(t0, t1));
        }
        if (enter < exit) return true;
      }
      return inside;
    }
    // feet: a height above the fort's ground, or null for a walker on it. A roof can be walked on from above.
    const solid = (x, z, half = 0, feet = null, only = null) => near(fort, x, z, half) && masses.some(m => {
      if (only && m.kind !== only) return false;
      if (!near(m, x, z, half)) return false;
      const own = feet === null ? null : m.up(x, feet, z);
      if (m.kind === 'rail') { // Only for someone up on that roof, until a jump carries them over.
        if (own === null || own < -0.3 || own > PARAPET_H - 0.03) return false;
      } else if (own !== null && own > m.top - (m.kind === 'wall' ? 0.25 : 0.1)) return false;
      const h = m.kind !== 'wall' ? (m.base + m.top) / 2 // A sunken wall can stand lower than a walker's waist and still stops them.
        : own === null ? m.up(x, BODY_H, z) : Math.max(m.up(x, BODY_H, z), own + 0.5);
      return overlaps(ringAt(m, h), x, z, half);
    });
    // The roof over the masonry at (x, z), no higher than `maxY`: whoever comes down there is on it, never in it.
    const roofOver = (x, z, maxY) => {
      let best = null;
      if (near(fort, x, z, 0)) for (const m of masses) {
        const y = m.roofAt && near(m, x, z, 0) ? m.roofAt(x, z) - 0.02 : NaN; // The tiles' own slabs come first.
        if (y <= maxY && !(best >= y) && overlaps(ringAt(m, m.cap), x, z, 0)) best = y;
      }
      return best;
    };
    solid.roofAt = (x, z, maxY) => {
      const roof = roofOver(x, z, maxY);
      if (roof !== null || !plan.damage || !plan.solid.has(Math.floor(x) + ',' + Math.floor(z))) return roof;
      for (const [dx, dz] of [[0.5, 0], [0, 0.5]]) { // Segments that tipped apart leave a cleft with no floor: feet catch on its lips.
        const a = roofOver(x - dx, z - dz, Infinity), lip = a === null ? NaN : Math.min(a, roofOver(x + dx, z + dz, Infinity) ?? NaN);
        if (lip <= maxY) return lip;
      }
      return null;
    };
    return solid;
  }

  // ── Roof access ───────────────────────────────────────────────────
  // Roofs that touch at one height are walked between freely (they share a
  // tilted plane). Every such run gets one way up, chosen per fort: a ladder
  // inside, or one outside against the wall, from the courtyard or a lower roof.
  const towerRoof = plan => ({ id: 'tower', x: 1, y: 1, w: 5, h: 5, height: RUIN_TOWER_H, tilt: null });
  const roofPieces = plan => (plan.variant === 'tower' ? (plan.roofed ? [towerRoof(plan)] : []) : plan.sections);
  const FIXED_LEVERS = { tower_sw: [0, 1], tower_se: [1, 1] }; // Lever tiles that ladders leave free.

  // The tile each roof lever stands on, while its tower does.
  function leverTiles(plan) {
    return Object.entries(FIXED_LEVERS).map(([id, [dx, dz]]) => {
      const p = plan.pieces.find(q => q.id === id);
      return p ? [p.x + dx, p.y + dz] : null;
    }).filter(Boolean);
  }

  // The roof a lever goes on, as { piece, tile }. Null when its tower fell or no
  // ladder reaches it: that lever is indoors instead (indoorLevers).
  function leverSite(plan, access, lever) {
    const piece = plan.pieces.find(p => p.id === lever.tower);
    const run = piece && access.runs.find(r => r.includes(piece));
    if (run && access.interior.concat(access.exterior).some(w => run.includes(w.piece))) return { piece, tile: [piece.x + lever.at[0], piece.y + lever.at[1]] };
    return null;
  }

  function accessPlan(plan, spots) {
    const rng = makeRng(plan.seed ^ 0x1adde), pieces = roofPieces(plan), interior = [], exterior = [];
    const pick = list => list[Math.floor(rng() * list.length)];
    const used = new Set(plan.variant === 'fort' ? leverTiles(plan).map(String) : []);
    const tilesIn = p => Array.from({ length: p.w * p.h }, (_, i) => [p.x + i % p.w, p.y + Math.floor(i / p.w)]);
    const free = (x, z) => !used.has(x + ',' + z);
    const sides = ([x, z]) => [[x, z + 1], [x + 1, z], [x - 1, z], [x, z - 1]];
    const ground = new Set(plan.courtyard.map(t => t.x + ',' + t.y));
    const covering = (x, z) => pieces.find(p => x >= p.x && x < p.x + p.w && z >= p.y && z < p.y + p.h);
    const area = run => run.reduce((sum, p) => sum + p.w * p.h, 0);
    const runs = [...new Set(pieces.map(p => p.tilt || p))].map(t => pieces.filter(p => (p.tilt || p) === t))
      .sort((a, b) => a[0].height - b[0].height || area(a) - area(b)); // Cramped roofs choose first.
    const usedSpots = new Set(), reached = new Set(); // Pieces with a way up from the ground.
    for (const run of runs) {
      const outside = [], inside = [];
      for (const piece of run) for (const top of tilesIn(piece)) {
        if (!free(...top)) continue;
        for (const foot of sides(top)) {
          if (!free(...foot)) continue;
          const below = covering(...foot);
          if (plan.variant === 'tower') { // Against the face the tower leans away from; never over the door.
            const west = plan.lean.x >= 0, north = plan.lean.z >= 0, byX = Math.abs(plan.lean.x) >= Math.abs(plan.lean.z) || !north;
            const face = byX ? (west ? foot[0] === 0 : foot[0] === 6) : foot[1] === 0;
            if (face && foot[0] + foot[1] > 0 && (byX ? foot[1] === 3 : foot[0] === 3)) outside.push({ piece, top, foot, from: null });
          } else if (below ? below.height < piece.height && reached.has(below) : ground.has(foot.join(','))) outside.push({ piece, top, foot, from: below || null });
        }
      }
      for (const spot of spots) {
        if (usedSpots.has(spot)) continue;
        for (const piece of run) {
          if (!spot.pieces.includes(piece.id)) continue;
          for (const hatch of tilesIn(piece)) {
            const arrive = free(...hatch) && sides(hatch).find(t => free(...t) && t[0] >= piece.x && t[0] < piece.x + piece.w && t[1] >= piece.y && t[1] < piece.y + piece.h);
            if (arrive) { inside.push({ spot, piece, hatch, arrive }); break; }
          }
        }
      }
      const indoors = inside.length && (!outside.length || rng() < 0.5);
      if (indoors) {
        const way = pick(inside);
        usedSpots.add(way.spot);
        used.add(way.hatch.join(',')); used.add(way.arrive.join(','));
        interior.push(way);
        run.forEach(p => reached.add(p));
      } else if (outside.length) {
        const way = pick(outside);
        used.add(way.top.join(',')); used.add(way.foot.join(','));
        exterior.push(way);
        run.forEach(p => reached.add(p));
      }
    }
    return { interior, exterior, runs };
  }

  // ── Interior map ──────────────────────────────────────────────────
  // Rooms and halls are [x0, y0, x1, y1]; the unpainted rows between them are
  // partition walls, crossed only at the door tiles. The way in is at the bottom,
  // the captain waits near the top and the vault lies behind their chamber.
  const INTERIOR = {
    cols: 19, rows: 25,
    rooms: [
      [7, 19, 11, 22], // entry hall
      [6, 13, 12, 17], // great hall
      [3, 10, 15, 11], // cross passage
      [1, 13, 4, 17],  // barracks
      [14, 13, 17, 17], // storeroom
      [5, 4, 13, 8],   // captain's chamber
      [7, 0, 11, 2],   // vault
      [0, 4, 1, 11],   // inside the west wall
      [0, 0, 3, 2],    // north-west tower
      [17, 4, 18, 11], // inside the east wall
      [15, 0, 18, 2],  // north-east tower
    ],
    doors: [[9, 18], [9, 12], [3, 12], [15, 12], [5, 15], [13, 15], [9, 9], [9, 3], [2, 10], [1, 3], [16, 10], [17, 3]],
    vault: [9, 3], chest: [9, 0],
    exit: [9, 23],
    captain: [9, 5],
    spawns: [[8, 14], [10, 14], [3, 16], [16, 14], [8, 16], [10, 16], [2, 15], [16, 16], [5, 11], [13, 11], [8, 6], [10, 6], [3, 15]],
    barred: [9, 9], // The captain's door, one bar per lever.
    passages: [2, 7, 9], // Rooms that are corridors: where beast traps lie (js/ruined-fort-traps.js).
    levers: [[12, 17, 'e']], // Great hall; the other two are out on the roof.
    // Where a ladder can stand indoors, and which roofs it can open on to (accessPlan picks).
    ladderSpots: [{ at: [0, 1], wall: 'w', pieces: ['tower_nw'] }, { at: [18, 1], wall: 'e', pieces: ['tower_ne'] },
      { at: [0, 9], wall: 'w', pieces: ['wall_w', 'tower_sw'] }, { at: [18, 9], wall: 'e', pieces: ['wall_e', 'tower_se'] },
      { at: [6, 16], wall: 'w', pieces: ['keep'] }, { at: [1, 15], wall: 'w', pieces: ['gate_w', 'wall_sw', 'range_w'] },
      { at: [17, 15], wall: 'e', pieces: ['gate_e', 'wall_se', 'range_e'] }, { at: [14, 10], wall: 'n', pieces: ['wall_n'] }],
    // Out-of-the-way corners for the one optional chest hidden indoors.
    stashes: [[0, 11], [18, 11], [2, 0], [16, 0], [4, 14], [14, 16]],
    // `indoors`: where the lever hangs when the roof cannot take it (the barracks and storeroom).
    roofLevers: [{ tower: 'tower_sw', at: [0, 1], wall: 'w', indoors: [1, 16, 'w'] }, { tower: 'tower_se', at: [1, 1], wall: 'e', indoors: [17, 16, 'e'] }],
  };

  const TOWER_INTERIOR = {
    cols: 9, rows: 18,
    rooms: [
      [3, 14, 5, 15], // entry passage
      [1, 8, 7, 12],  // guardroom
      [1, 3, 7, 6],   // captain's chamber
      [3, 0, 5, 1],   // vault
    ],
    doors: [[4, 13], [4, 7], [4, 2]],
    vault: [4, 2], chest: [4, 0],
    exit: [4, 16],
    captain: [4, 4],
    spawns: [[2, 9], [6, 9], [2, 11], [6, 11], [3, 10], [5, 10], [2, 4], [5, 4], [3, 5], [6, 6], [3, 11], [5, 11]],
    barred: [4, 7],
    passages: [0, 1],
    levers: [[7, 12, 'e'], [3, 14, 'w']], // Guardroom and entry passage.
    ladderSpots: [{ at: [1, 9], wall: 'w', pieces: ['tower'] }], roofLevers: [],
    stashes: [[1, 12], [6, 12], [1, 6], [7, 6], [3, 1], [5, 1]],
  };

  function isTowerMapId(mapId) { return typeof mapId === 'string' && mapId.startsWith(TOWER_PREFIX); }
  function interiorFor(mapId) { return isTowerMapId(mapId) ? TOWER_INTERIOR : INTERIOR; }

  // Doorways are one-tile "rooms": floor, with no tilt of their own.
  function areasFor(interior) {
    return interior.areas ||= interior.rooms.concat([...interior.doors, interior.exit].map(([x, y]) => [x, y, x, y]));
  }
  function floorTiles(interior) {
    const floor = [];
    for (const [x0, y0, x1, y1] of areasFor(interior)) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) floor.push([x, y]);
    return floor;
  }

  // How each room of a damaged fort has tipped; null in a tower, which leans its own way.
  function liesFor(mapId) {
    if (isTowerMapId(mapId) || !root.RuinedFortDamage) return null;
    // Every floor-height query comes through here (camera, player and each bandit,
    // many times a frame) and laying out the whole fort costs about 0.2 ms. The map
    // id carries the seed; only the saved size and damage can change the answer.
    const state = stateForMap(mapId), size = state?.size ?? 0, damage = state?.damage;
    let known = liesCache.get(mapId);
    if (!known || known.size !== size || known.damage !== damage) {
      known = { size, damage, lies: root.RuinedFortDamage.rooms(planForMap(mapId), INTERIOR.rooms) };
      liesCache.set(mapId, known);
    }
    return known.lies; // Shared: read only.
  }
  const liesCache = new Map(); // mapId -> { size, damage, lies }
  // The interior as furnishers see it: also which wall of each room leans in over the floor.
  // Every lever inside this fort as { index, at: [col, row, wall] }: its own, and
  // any roof lever with no roof to stand on. `index` is the lever's saved number.
  function indoorLevers(mapId) {
    const interior = interiorFor(mapId);
    const own = (rollOf(mapId) ? rolledLevers(mapId) : interior.levers).map((at, index) => ({ index, at }));
    if (!interior.roofLevers.length) return own;
    const plan = planForMap(mapId), sites = roofLeverSites(mapId, plan, accessPlan(plan, interior.ladderSpots));
    return own.concat(interior.roofLevers.flatMap((lever, i) => (sites[i] ? [] : [{ index: interior.levers.length + i, at: lever.indoors }])));
  }

  // Each new gang rearranges the place: `occupation` counts them, and whatever
  // is rolled per occupation seeds from rollKey. The first keeps the plain map id.
  const rollOf = mapId => stateForMap(mapId)?.occupation || 0;
  const rollKey = mapId => (rollOf(mapId) ? mapId + '#' + rollOf(mapId) : mapId);
  const roomSeed = mapId => {
    const seed = parseInt(mapId.slice((isTowerMapId(mapId) ? TOWER_PREFIX : MAP_PREFIX).length), 36) >>> 0;
    return hash(rollOf(mapId) ? seed + '#' + rollOf(mapId) : seed);
  };

  // Where a later gang hangs the indoor levers: wall spots, one to a room, never
  // past the barred door and never on a doorway or another fitting.
  function rolledLevers(mapId) {
    const interior = interiorFor(mapId), rng = makeRng(hash(rollKey(mapId) + ':levers'));
    const holds = (room, [c, r]) => c >= room[0] && c <= room[2] && r >= room[1] && r <= room[3];
    const overhang = liesFor(mapId)?.map(lie => lie.overhang);
    const sapling = interior.rooms[isTowerMapId(mapId) ? 1 : 0]; // Its corner stays the sapling's.
    const busy = new Set(interior.ladderSpots.map(l => l.at).concat(interior.stashes, interior.spawns,
      interior.roofLevers.map(l => l.indoors), [interior.captain, interior.chest, [sapling[2], sapling[1]], [sapling[2] - 1, sapling[1]]]).map(t => t[0] + ',' + t[1]));
    const rooms = interior.rooms.map((room, index) => ({ room, index })).filter(({ room }) => !holds(room, interior.captain) && !holds(room, interior.chest));
    return interior.levers.map(authored => {
      while (rooms.length) {
        const [{ room: [x0, y0, x1, y1], index }] = rooms.splice(Math.floor(rng() * rooms.length), 1);
        const spots = [];
        for (let c = x0; c <= x1; c++) spots.push([c, y0, 'n'], [c, y1, 's']);
        for (let r = y0; r <= y1; r++) spots.push([x0, r, 'w'], [x1, r, 'e']);
        const free = spots.filter(([c, r, wall]) => !busy.has(c + ',' + r) && wall !== overhang?.[index] && !besideDoor(interior, c, r, wall));
        if (free.length) return free[Math.floor(rng() * free.length)];
      }
      return authored;
    });
  }

  // Where each roof lever stands, in roofLevers order: { piece, tile }, or null
  // for indoors. A later gang may use any roof a ladder reaches.
  function roofLeverSites(mapId, plan, access) {
    const interior = interiorFor(mapId), roll = rollOf(mapId);
    if (!roll || !interior.roofLevers.length) return interior.roofLevers.map(lever => leverSite(plan, access, lever));
    const rng = makeRng(hash(rollKey(mapId) + ':roof-levers')), ways = access.interior.concat(access.exterior);
    const used = new Set(ways.flatMap(w => [w.top, w.foot, w.hatch, w.arrive]).filter(Boolean)
      .concat(stashPlan(plan, interior).roof.map(spot => spot.tile)).map(String));
    const open = access.runs.filter(run => ways.some(w => run.includes(w.piece))).flat()
      .flatMap(piece => Array.from({ length: piece.w * piece.h }, (_, i) => ({ piece, tile: [piece.x + i % piece.w, piece.y + Math.floor(i / piece.w)] })))
      .filter(spot => !used.has(String(spot.tile)));
    return interior.roofLevers.map(() => (open.length ? open.splice(Math.floor(rng() * open.length), 1)[0] : null));
  }
  const leverSpots = mapId => indoorLevers(mapId).map(lever => lever.at);
  const dressed = mapId => ({ ...interiorFor(mapId), levers: leverSpots(mapId), rollKey: rollKey(mapId), overhang: liesFor(mapId)?.map(lie => lie.overhang) });
  // Bends a level-built group of this interior onto its floor, or null if it needs none.
  function drapeFor(mapId) {
    const lies = liesFor(mapId), interior = interiorFor(mapId);
    return lies && (group => root.RuinedFortDamage.drape(root.THREE, group, { list: interior.rooms, lies, doors: interior.doors.concat([interior.exit]),
      sample: (x, z) => floorHeightAt(mapId, Math.max(0, Math.min(interior.cols, x)), Math.max(0, Math.min(interior.rows, z))) }));
  }
  // Is this wall spot beside a doorway, where the jamb stands where a fitting would go?
  const besideDoor = (interior, c, r, wall) => [...interior.doors, interior.exit].some(([x, y]) =>
    Math.abs(x - c) + Math.abs(y - r) < 2 || (wall === 'n' || wall === 's' ? Math.abs(x - c) <= 1 && Math.abs(y - r) <= 1 : Math.abs(y - r) <= 1 && Math.abs(x - c) <= 1));

  const floorCache = new Map(); // mapId -> { lies, heights }: corner heights, for as long as liesFor() gives the same answer

  function floorFor(mapId) {
    const lies = liesFor(mapId), known = floorCache.get(mapId);
    let heights = known?.lies === lies ? known.heights : null;
    if (!heights) {
      const interior = interiorFor(mapId);
      const lean = isTowerMapId(mapId) ? leanFor(parseInt(mapId.slice(TOWER_PREFIX.length), 36) >>> 0) : null;
      heights = root.RuinedFortInterior.cornerHeights(mapId, interior.cols, interior.rows, areasFor(interior), lean, lies);
      floorCache.set(mapId, { lies, heights });
    }
    return heights;
  }

  const furnitureCache = new Map(); // mapId -> pieces (js/ruined-fort-furnishing.js)
  function furnitureFor(mapId) {
    const key = mapId + '|' + (stateForMap(mapId)?.damage ?? '') + '|' + (stateForMap(mapId)?.size ?? '') + '|' + rollOf(mapId);
    let pieces = furnitureCache.get(key);
    if (!pieces) {
      const interior = interiorFor(mapId), tower = isTowerMapId(mapId);
      pieces = root.RuinedFortFurnishing.furnish({ ...dressed(mapId), reserved: leverSpots(mapId).concat(interior.spawns, interior.ladderSpots.map(l => l.at), interior.stashes, [interior.captain]) }, tower, roomSeed(mapId));
      furnitureCache.set(key, pieces);
    }
    return pieces;
  }
  // Which rooms are the armory, larder, alchemy room and kitchen; same seed as the furnishing.
  const purposesFor = mapId => root.RuinedFortFurnishing.purposes(isTowerMapId(mapId), roomSeed(mapId));
  const blockedTiles = mapId => root.RuinedFortFurnishing.solidTiles(furnitureFor(mapId)).concat([interiorFor(mapId).chest], indoorStashes(mapId));

  // The room a fort's Life Sapling (js/life-sapling.js) answers to, and the open
  // floor tile beside it where a player wakes. Null outdoors.
  function saplingSite(mapId, x, z) {
    if (!isFortMapId(mapId)) return null;
    const inRoom = ([x0, y0, x1, y1], px, pz) => px >= x0 && px < x1 + 1 && pz >= y0 && pz < y1 + 1;
    const interior = interiorFor(mapId), room = interior.rooms.find(r => inRoom(r, x, z));
    if (!room) return null;
    // Its doorway tiles count too, so it sprouts the moment the room is entered.
    const thresholds = interior.doors.concat([interior.exit])
      .filter(([c, r]) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => inRoom(room, c + dx + 0.5, r + dy + 0.5)));
    const solid = new Set(blockedTiles(mapId).map(String)), open = [];
    for (let r = room[1]; r <= room[3]; r++) for (let c = room[0]; c <= room[2]; c++) if (!solid.has(String([c, r]))) open.push({ x: c + 0.5, z: r + 0.5 });
    const away = spot => Math.hypot(spot.x - x, spot.z - z);
    return { contains: (px, pz) => inRoom(room, px, pz) || thresholds.some(([c, r]) => c === Math.floor(px) && r === Math.floor(pz)), stand: open.sort((a, b) => away(a) - away(b))[0] || null };
  }

  // Three optional chests a fort, in the places that take the most doorways and
  // ladders to reach from the courtyard.
  const HIDDEN_CHESTS = 3;
  function stashPlan(plan, interior) {
    const access = accessPlan(plan, interior.ladderSpots), rng = makeRng(plan.seed ^ 0xc4e57);
    const roomOf = ([c, r]) => interior.rooms.findIndex(([x0, y0, x1, y1]) => c >= x0 && c <= x1 && r >= y0 && r <= y1);
    const runOf = piece => 'roof' + access.runs.findIndex(run => run.includes(piece));
    const links = [['ground', 'room' + roomOf([interior.exit[0], interior.exit[1] - 1])]]; // The front door.
    for (const [c, r] of interior.doors) {
      const [a, b] = [[c, r - 1], [c, r + 1], [c - 1, r], [c + 1, r]].map(roomOf).filter(i => i >= 0);
      links.push(['room' + a, 'room' + b]);
    }
    for (const way of access.interior) links.push(['room' + roomOf(way.spot.at), runOf(way.piece)]);
    for (const way of access.exterior) links.push([way.from ? runOf(way.from) : 'ground', runOf(way.piece)]);
    const stepsFrom = start => { // Doorways and ladders from one place to every other.
      const cost = new Map([[start, 0]]), queue = [start];
      for (const at of queue) for (const [a, b] of links) for (const [from, to] of [[a, b], [b, a]]) {
        if (from !== at || cost.has(to)) continue;
        cost.set(to, cost.get(at) + 1);
        queue.push(to);
      }
      return cost;
    };
    const cost = stepsFrom('ground');
    const taken = new Set(access.interior.flatMap(w => [w.hatch, w.arrive]).concat(access.exterior.flatMap(w => [w.top, w.foot])).map(String));
    if (plan.variant === 'fort') for (const tile of leverTiles(plan)) taken.add(tile.join(','));
    const spots = interior.stashes.map(tile => ({ tile, at: 'room' + roomOf(tile) }));
    access.runs.forEach((run, i) => {
      const way = access.interior.concat(access.exterior).find(w => run.includes(w.piece) || run.includes(w.from));
      if (!way) return;
      const start = run.includes(way.piece) ? way.arrive || way.top : way.foot;
      const away = spot => Math.abs(spot.tile[0] - start[0]) + Math.abs(spot.tile[1] - start[1]);
      const tiles = run.flatMap(p => Array.from({ length: p.w * p.h }, (_, n) => ({ piece: p, tile: [p.x + n % p.w, p.y + Math.floor(n / p.w)] })))
        .filter(spot => !taken.has(String(spot.tile)));
      const best = tiles.sort((a, b) => away(b) - away(a))[0]; // Far end of the run from its ladder.
      if (best) spots.push({ ...best, at: 'roof' + i });
    });
    // Each chest in turn goes where it is furthest from the courtyard and from
    // the chests already hidden; chance only settles equal counts.
    for (const spot of spots) { spot.cost = cost.get(spot.at); spot.apart = spot.cost; spot.luck = rng(); }
    const chosen = [];
    while (chosen.length < HIDDEN_CHESTS && chosen.length < spots.length) {
      const score = spot => spot.cost + spot.apart * 1.01 + spot.luck * 0.005;
      const next = spots.filter(spot => !chosen.includes(spot)).sort((a, b) => score(b) - score(a))[0];
      chosen.push(next);
      const from = stepsFrom(next.at);
      for (const spot of spots) spot.apart = Math.min(chosen.length === 1 ? Infinity : spot.apart, from.get(spot.at));
    }
    return { roof: chosen.filter(spot => spot.piece), indoor: chosen.filter(spot => !spot.piece).map(spot => spot.tile), spots, access };
  }
  function planForMap(mapId) {
    const tower = isTowerMapId(mapId);
    const seed = parseInt(mapId.slice((tower ? TOWER_PREFIX : MAP_PREFIX).length), 36) >>> 0;
    const state = stateForMap(mapId);
    return planFor(tower ? 'tower' : 'fort', seed, state?.size ?? 0, damageOf({ seed, damage: state?.damage }));
  }
  const indoorStashes = mapId => stashPlan(planForMap(mapId), interiorFor(mapId)).indoor;

  // Where the wall torches hang: up to two to a room, away from doorways, levers,
  // ladders and anything tall standing against the wall.
  const TALL = /lifeSapling|wardrobe|bookshelf|statue|crateStack|campfire|fortFoodShelf|fortCaskStack|standingLamp/;
  function torchSpots(mapId) {
    const interior = interiorFor(mapId), rng = makeRng(hash(rollKey(mapId) + ':torches'));
    const tall = furnitureFor(mapId).filter(f => TALL.test(f.itemKey))
      .flatMap(f => root.RuinedFortFurnishing.tilesOf(f)).map(([c, r]) => c + ',' + r);
    const busy = new Set(tall);
    for (const s of root.RuinedFortLoot?.wallPlan(mapId, dressed(mapId), purposesFor(mapId), tall) || []) busy.add(s.col + ',' + s.row); // Shelves and weapon holders hang there.
    for (const [c, r] of leverSpots(mapId).concat(interior.ladderSpots.map(l => l.at))) busy.add(c + ',' + r);
    const overhang = dressed(mapId).overhang;
    return interior.rooms.flatMap(([x0, y0, x1, y1], room) => {
      const free = [];
      for (let c = x0; c <= x1; c++) free.push([c, y0, 'n'], [c, y1, 's']);
      for (let r = y0; r <= y1; r++) free.push([x0, r, 'w'], [x1, r, 'e']);
      const open = free.filter(([c, r, wall]) => !busy.has(c + ',' + r) && wall !== overhang?.[room] && !besideDoor(interior, c, r, wall));
      const picked = [], wanted = (x1 - x0 + 1) * (y1 - y0 + 1) >= 12 ? 2 : 1;
      while (picked.length < wanted && open.length) {
        const [next] = open.splice(Math.floor(rng() * open.length), 1);
        if (picked.every(([c, r]) => Math.abs(c - next[0]) + Math.abs(r - next[1]) > 3)) picked.push(next);
      }
      return picked.map(([col, row, wall]) => ({ col, row, wall }));
    });
  }

  // Extra ground height for actors and props inside a fort; 0 everywhere else.
  function floorHeightAt(mapId, x, z) {
    if (!isFortMapId(mapId)) return 0;
    const interior = interiorFor(mapId);
    return root.RuinedFortInterior.sample(floorFor(mapId), interior.cols, interior.rows, x, z);
  }

  function makeMapData(mapId) {
    if (!isFortMapId(mapId)) return null;
    const interior = interiorFor(mapId);
    return {
      schema: 'hobunji_building_interior.v1', id: mapId, name: isTowerMapId(mapId) ? 'Ruined Tower' : 'Ruined Fort',
      cols: interior.cols, rows: interior.rows, floor: floorTiles(interior), doorTiles: interior.doors,
      barredDoors: [{ tile: interior.barred, bars: leverCount(mapId) }], // The captain's door: js/interior-door-tiles.js draws and slides its bars.
      colliders: [], // Furniture tiles come from js/interior-furniture-grid.js, which lets the player stand on the pieces; chests and loot stands collide by shape.
      furniture: furnitureFor(mapId).filter(piece => !root.RuinedFortLoot?.isLootPiece(piece)) // Larder, casks and weapon table are drawn by js/ruined-fort-loot.js.
        .map(({ itemKey, col, row, rotY }, i) => ({ id: 'fort_f' + i, itemKey, col, row,
          // The two-tile Life Sapling turns its collision footprint with it.
          ...(itemKey === 'lifeSaplingFurniture' ? { gridRot: rotY } : { rotY }) })),
      exits: [{ id: 'exit_fort_door', label: isTowerMapId(mapId) ? 'Out to the Rubble' : 'Out to the Courtyard', tiles: [interior.exit] }],
      customFloor: true, ceiling: { enabled: false }, environment: { wallHeight: INTERIOR_WALL_H }, wallHeight: INTERIOR_WALL_H,
    };
  }

  let ceiling = null; // { mapId, group } of the interior built last

  // ── Doors and the vault ───────────────────────────────────────────
  function vaultLocked(mapId) { return !stateForMap(mapId)?.hideoutGang?.captainDefeated; }
  const leverCount = mapId => interiorFor(mapId).levers.length + interiorFor(mapId).roofLevers.length;
  const leverPulled = (mapId, i) => barsLeft(mapId) === 0 || !!stateForMap(mapId)?.leversPulled?.includes(i);
  function barsLeft(mapId) {
    const state = stateForMap(mapId);
    if (state?.hideoutGang?.captainDefeated) return 0;
    return leverCount(mapId) - (state?.leversPulled?.length || 0);
  }
  // Why a fort door is locked, or null. Read by js/interior-door-tiles.js.
  function doorLock(mapId, col, row) {
    if (!isFortMapId(mapId)) return null;
    const { vault, barred } = interiorFor(mapId), is = ([c, r]) => col === c && row === r;
    if (is(vault) && vaultLocked(mapId)) return { label: 'Locked — the captain holds it', message: 'The vault stays locked while the captain lives.' };
    const left = is(barred) ? barsLeft(mapId) : 0;
    return left > 0 ? { label: `Barred — ${left} bar${left > 1 ? 's' : ''} across it`, message: 'Wooden bars hold the door. There must be levers that draw them.' } : null;
  }
  const doorLocked = (mapId, col, row) => !!doorLock(mapId, col, row);

  function pullLever(mapId, index) {
    const state = stateForMap(mapId);
    if (!state || state.leversPulled?.includes(index)) return null;
    (state.leversPulled ||= []).push(index);
    save();
    root.CoopIndoors?.noteLever(mapId, index);
    return barsLeft(mapId);
  }
  // Co-op: pulled, or set alight, in another window.
  function takeLever(mapId, index) {
    if (!(index >= 0 && index < leverCount(mapId)) || pullLever(mapId, index) === null) return false;
    root.RuinedFortLocks?.takePulled?.(`fort-lever:${mapId}:${index}`);
    return true;
  }
  function takeGate(mapId, how) {
    const state = stateForMap(mapId), entry = [...meshes.values()].find(e => e.gate?.state === state);
    if (!state || state.gateDestroyed) return false;
    if (entry) return how === 'lit' ? igniteGate(entry) : (destroyGate(entry, how === 'burst'), true);
    if (how === 'lit') state.gateBurning = true; else { state.gateDestroyed = true; delete state.gateBurning; }
    save();
    return true;
  }

  const alerted = c => c.state === 'chase' || c.state === 'searching' || c.state === 'return';

  // Tile positions of the bandits that open doors. Idle ones stay put, so the
  // rooms beyond a closed door are not disturbed.
  function doorActors(mapId) {
    if (!isFortMapId(mapId) || !deps) return [];
    const out = [];
    for (const c of deps.hostileObjects) if (c.fortMapId === mapId && c.areaId === mapId && c.health > 0 && alerted(c)) out.push([c.x / deps.TILE, c.y / deps.TILE]);
    return out;
  }

  const grids = new Map(); // mapId|vault -> walkable tiles
  function gridFor(mapId) {
    const interior = interiorFor(mapId), locked = vaultLocked(mapId), key = mapId + '|' + locked;
    let grid = grids.get(key);
    if (!grid) {
      grid = root.RuinedFortDungeon.makeGrid(interior.cols, interior.rows, floorTiles(interior),
        blockedTiles(mapId).concat(locked ? [interior.vault] : []));
      grids.set(key, grid);
    }
    return grid;
  }

  // Can something walk from a to b (pixels) without passing a shut door?
  const openGrids = new Map(); // mapId|shut doors -> walkable tiles
  function canReach(mapId, ax, ay, bx, by) {
    if (!isFortMapId(mapId) || !deps) return true;
    const interior = interiorFor(mapId), T = deps.TILE;
    const shut = interior.doors.filter(([c, r]) => root.InteriorDoorTiles?.blocksBox(mapId, c + 0.5, r + 0.5, 0.05));
    const key = mapId + '|' + shut.join(';');
    let grid = openGrids.get(key);
    if (!grid) {
      grid = root.RuinedFortDungeon.makeGrid(interior.cols, interior.rows, floorTiles(interior), blockedTiles(mapId).concat(shut));
      openGrids.set(key, grid);
    }
    return !!root.RuinedFortDungeon.path(grid, { x: ax / T, z: ay / T }, { x: bx / T, z: by / T });
  }

  // Where a fort bandit walking to (tx, ty) should head: null to carry on,
  // false to wait, otherwise the next corner of the route, in pixels.
  function steer(c, tx, ty) {
    if (!isFortMapId(c.areaId) || !deps) return null;
    const T = deps.TILE, next = root.RuinedFortDungeon.waypoint(gridFor(c.areaId), { x: c.x / T, z: c.y / T }, { x: tx / T, z: ty / T });
    const doors = interiorFor(c.areaId).doors;
    const tiles = next ? next.tiles : [{ c: Math.floor(tx / T), r: Math.floor(ty / T) }];
    for (const tile of tiles) { // A shut door ahead: hold in front of it until it swings open.
      if (!doors.some(([x, y]) => x === tile.c && y === tile.r)) continue;
      if (root.InteriorDoorTiles?.blocksBox(c.areaId, tile.c + 0.5, tile.r + 0.5, 0.05)
        && Math.hypot(c.x / T - tile.c - 0.5, c.y / T - tile.r - 0.5) < 1.05) return false;
    }
    return next ? { x: next.x * T, y: next.z * T } : null;
  }

  // The vault's upgrade metals follow a ruin's final vault, by the garrison's
  // stars: 5 pays like a cave ruin, 6 and 7 like a hole, 8 like a lich's.
  const vaultRuinTier = stars => (stars >= 8 ? 3 : stars >= 6 ? 2 : 1);
  function vaultOre(state) {
    const stars = (state.hideoutGang?.tier ?? MIN_TIER) + 1;
    return root.DevRandomRuinDungeonChests?.rollUpgradeOre?.({ formulaTier: vaultRuinTier(stars), rewardRole: 'central' }) || null;
  }

  // Barricade Boards teach the Barricade battle tactic and turn up nowhere but in
  // a fort's chests, until the character knows the tactic or carries a set.
  const BOARDS_CHANCE = { vault: 0.4, hidden: 0.12 };
  function rollBoards(kind) {
    const key = root.BattleTactics?.UNLOCK_ITEMS?.barricade?.key;
    if (!key || root.TechniqueScrolls?.isBattleTacticUnlocked?.('barricade') || Number(deps.inventory?.[key]) > 0) return null;
    return (root.GameRandom?.random?.() ?? Math.random()) < BOARDS_CHANCE[kind] ? { [key]: 1 } : null;
  }

  // A chest picked like a bandit camp chest. `opened`/`consume` own its saved
  // state; `allowed` adds any further condition (the vault's captain).
  function buildChest(parent, { id, area, col, row, x, y, z, label, rolls, state, opened, consume, allowed = () => true, ore = null }) {
    const mesh = root.WildTreasure?.buildChestMesh?.(1);
    if (!mesh) return null;
    mesh.position.set(x, y, z);
    mesh.visible = !opened();
    parent.add(mesh);
    const solid = !opened() && isFortMapId(area) ? root.WildTreasure.registerChestCollision?.(area, id, mesh) : null; // Indoor chests can be hopped onto.
    return {
      id, col, row, mesh, type: 'treasure_chest', label,
      getButtons: () => (opened() ? [] : [{ icon: '🗝️', label: `Pick ${label} Lock`, action: 'obj_pick_fort_chest', allowed: true, style: 'primary', worldInteraction: true, promptRoot: mesh }]),
      onAction(action) {
        const valid = () => deps.getCurrentArea() === area && saved[state.key] === state
          && isCurrent(state) && mesh.parent === parent && !opened() && allowed(); // A replaced or retired fort cannot claim a stale lock.
        if (action !== 'obj_pick_fort_chest' || !valid()) return { ok: false, message: 'Chest unavailable.' };
        const started = root.ChestLockpicking?.open?.({
          id, title: label, tier: 1, valid,
          resumeCompleted: false, // A sealed fort chest must actually be picked, even if a previous completion was saved.
          onSuccess(award) {
            if (!valid()) return;
            consume(); // Before reward callbacks can reenter the chest.
            mesh.visible = false;
            solid?.();
            root.BanditCamps.awardChest({ zoneId: state.zoneId, tier: state.hideoutGang?.tier ?? 1, award, rolls, label, upgradeOre: ore?.(state), extra: rollBoards(ore ? 'vault' : 'hidden'), blueprintChance: ore ? 1 : 0 }); // Vault: guaranteed wagon blueprint.
            save();
          },
        });
        return { ok: false, deferMemberSave: true, message: started ? '' : 'Lockpicking unavailable.' };
      },
    };
  }

  const hiddenOpened = (state, key) => !!state.openedStashes?.includes(key);
  const hiddenChest = (parent, state, key, spec) => buildChest(parent, { ...spec, id: 'fort-stash:' + state.mapId + ':' + key, label: 'Hidden Chest', rolls: 1, state,
    opened: () => hiddenOpened(state, key), consume: () => (state.openedStashes ||= []).push(key) });

  // The vault chest, once per fort per cycle, and the chests hidden indoors; addRoofFittings places those on the roof.
  function placeChests(mapId, scene, registerInteractable) {
    const state = stateForMap(mapId), [col, row] = interiorFor(mapId).chest;
    if (!state) return;
    const spot = (c, r) => ({ area: mapId, col: c, row: r, x: c + 0.5, y: floorHeightAt(mapId, c + 0.5, r + 0.5), z: r + 0.5 });
    const vault = buildChest(scene, { ...spot(col, row), id: 'fort-chest:' + mapId, label: 'Vault Chest', rolls: 2, state, ore: vaultOre,
      opened: () => !!state.treasureOpened, consume: () => { state.treasureOpened = true; }, allowed: () => !vaultLocked(mapId) });
    if (vault) registerInteractable?.(col, row, vault);
    indoorStashes(mapId).forEach(([c, r], i) => {
      const chest = hiddenChest(scene, state, 'in' + i, spot(c, r));
      if (chest) registerInteractable?.(c, r, chest);
    });
  }

  // Where this fort's beast traps lie: never on furniture, a fitting or a bandit's place.
  function trapSpots(mapId, seed) {
    const interior = interiorFor(mapId), open = new Set(floorTiles(interior).map(String));
    const taken = blockedTiles(mapId).concat(furnitureFor(mapId).flatMap(p => root.RuinedFortFurnishing.tilesOf(p)),
      interior.doors, [interior.exit, interior.captain], leverSpots(mapId), interior.ladderSpots.map(s => s.at),
      interior.spawns.flatMap(([c, r]) => [[c, r], [c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]])); // Bandits do not stand in their own traps.
    for (const [c, r] of taken) open.delete(c + ',' + r);
    const passages = floorTiles({ rooms: interior.passages.map(i => interior.rooms[i]), doors: [], exit: interior.exit })
      .filter(([c, r]) => interior.passages.some(i => { const [x0, y0, x1, y1] = interior.rooms[i]; return c >= x0 && c <= x1 && r >= y0 && r <= y1; }));
    return root.RuinedFortTraps.pickSpots(open, indoorStashes(mapId), passages, makeRng((seed ^ 0x7a125) + rollOf(mapId) * 7919));
  }
  function buildTraps(mapId, scene, state) {
    if (!root.RuinedFortTraps) return;
    const sprung = state.sprungTraps ||= [];
    root.RuinedFortTraps.build(root.THREE, scene, mapId, trapSpots(mapId, state.seed).map(([col, row]) => ({
      col, row, floorY: floorHeightAt(mapId, col + 0.5, row + 0.5), sprung: sprung.includes(col + ',' + row),
      spring: () => { sprung.push(col + ',' + row); save(); },
    })));
  }

  // Levers and ladders inside; the lever count includes those on the roof.
  function buildFittings(mapId, scene, registerInteractable) {
    const interior = interiorFor(mapId), locks = root.RuinedFortLocks, total = leverCount(mapId);
    const floorY = (c, r) => floorHeightAt(mapId, c + 0.5, r + 0.5);
    locks.discard(mapId);
    indoorLevers(mapId).forEach(({ index: i, at: [col, row, wall] }) => registerInteractable?.(col, row, locks.buildLever(root.THREE, scene, {
      area: mapId, id: 'fort-lever:' + mapId + ':' + i, col, row, wall, floorY: floorY(col, row), total,
      slideFrom: { area: mapId, x: interior.barred[0] + 0.5, z: interior.barred[1] + 0.5, y: floorY(...interior.barred) + 0.6 }, // The captain's door.
      pulled: leverPulled(mapId, i), pull: () => pullLever(mapId, i) })));
    locks.buildTorches(root.THREE, scene, mapId, torchSpots(mapId).map(spot => ({ ...spot, floorY: floorY(spot.col, spot.row) })));
    const state = stateForMap(mapId);
    if (!state) return;
    buildTraps(mapId, scene, state);
    const plan = planOf(state);
    for (const way of accessPlan(plan, interior.ladderSpots).interior) {
      const [col, row] = way.spot.at;
      const ladder = locks.buildLadder(root.THREE, scene, { col, row, wall: way.spot.wall, floorY: floorY(col, row), height: INTERIOR_WALL_H });
      registerInteractable?.(col, row, {
        id: 'fort-ladder:' + mapId + ':' + way.piece.id, col, row, mesh: ladder, type: 'fort_ladder', label: 'Ladder',
        getButtons: () => [{ icon: '🪜', label: 'Climb to the Roof', action: 'obj_fort_climb', allowed: true, style: 'primary', worldInteraction: true, promptRoot: ladder }],
        onAction(action) {
          const zi = deps.zoneScenes.get(state.zoneId);
          if (action !== 'obj_fort_climb' || !zi?.grid) return { ok: false, message: 'The hatch is jammed.' };
          const [px, py, pz] = roofPoint(plan, way.piece, ...way.arrive); // Beside the hatch as the leaning roof really carries it.
          deps.exitBuilding({ outdoorSpawn: { area: state.zoneId, ...worldSpot(state.anchorX + px, state.anchorY + pz), roofTopY: elevationFor(zi, state) + py } });
          return { ok: true };
        },
      });
    }
  }

  // The middle of a roof tile once tilted, sunk and leaning: [x, height above
  // the fort's ground, z] in local tiles. A lone tower's deck leans with its masonry.
  function roofPoint(plan, piece, x, z) {
    const height = roofY(piece, x + 0.5, z + 0.5);
    if (plan.variant !== 'tower') return settled(plan, [x + 0.5, height, z + 0.5], piece);
    return [x + 0.5 + plan.lean.x * plan.leanAmount * RUIN_TOWER_H, height, z + 0.5 + plan.lean.z * plan.leanAmount * RUIN_TOWER_H];
  }

  // A world point and the tile it is over, which on a leaning roof need not be
  // the tile it was planned on.
  const worldSpot = (x, z) => ({ x, z, col: Math.floor(x), row: Math.floor(z) });

  // How far a piece's wall at (x, z) has leaned out of place where it passes
  // `height` above the fort's ground, and how far `up` its own masonry that is.
  function wallShift(plan, piece, x, z, height) {
    if (plan.variant === 'tower') return { x: plan.lean.x * plan.leanAmount * height, z: plan.lean.z * plan.leanAmount * height, up: height };
    const [, sunk] = settled(plan, [x, 0, z], piece), at = settled(plan, [x, height - sunk, z], piece);
    return { x: at[0] - x, z: at[2] - z, up: height - sunk };
  }

  const elevationFor = (zi, state) => deps.NORMAL_TOP + (zi.grid[state.anchorY]?.[state.anchorX]?.elevTier || 0) * deps.PLATEAU_UNIT;

  // The railing tops as slabs to stand on, one per tile of their run. Each
  // reaches past a player's width and the wonk of the bricks, so stepping off
  // clears the masonry instead of dropping them inside it.
  const RAIL_STAND_MARGIN = 0.17 + WONK + 0.02;
  function railTops(plan) {
    const slabs = [];
    for (const { id, surfaces } of exteriorPieces(plan)) for (const [i, rail] of (surfaces.rails || []).entries()) {
      const [x0, z0, x1, z1] = rail.box, alongX = x1 - x0 > z1 - z0, end = alongX ? x1 : z1;
      for (let a = alongX ? x0 : z0; a < end - 0.001;) {
        const b = Math.min(end, Math.floor(a + 0.001) + 1), x = alongX ? (a + b) / 2 : (x0 + x1) / 2, z = alongX ? (z0 + z1) / 2 : (a + b) / 2;
        const at = rail.deckAt(x, z), halfX = (alongX ? b - a : x1 - x0) / 2 + RAIL_STAND_MARGIN, halfZ = (alongX ? z1 - z0 : b - a) / 2 + RAIL_STAND_MARGIN;
        slabs.push({ id: id + ':' + i + ':' + slabs.length, top: at[1] + PARAPET_H, minX: at[0] - halfX, maxX: at[0] + halfX, minZ: at[2] - halfZ, maxZ: at[2] + halfZ });
        a = b;
      }
    }
    return slabs;
  }

  // Every roof of a fort can be stood on: one thin support slab per tile, and
  // one per tile of railing. They only support, never block, so walkers below
  // are unaffected.
  const roofs = new Map(); // state.key -> { elevationY, dispose: [] }
  function prepareRoof(zoneId) { for (const state of currentStates(zoneId)) prepareFortRoof(state); }
  function prepareFortRoof(state) {
    const zoneId = state.zoneId, zi = deps?.zoneScenes.get(zoneId);
    if (!zi?.grid || !root.WorldCollision?.registerCollider) return;
    const elevationY = elevationFor(zi, state);
    if (roofs.get(state.key)?.elevationY === elevationY) return;
    dropRoof(state.key);
    const dispose = [], plan = planOf(state);
    for (const piece of roofPieces(plan)) for (let z = piece.y; z < piece.y + piece.h; z++) for (let x = piece.x; x < piece.x + piece.w; x++) {
      const [px, py, pz] = roofPoint(plan, piece, x, z), top = elevationY + py, col = state.anchorX + px - 0.5, row = state.anchorY + pz - 0.5;
      dispose.push(root.WorldCollision.registerCollider({ area: zoneId, id: 'fort-roof:' + state.key + ':' + piece.id + ':' + x + ',' + z, role: 'support',
        blocksProjectiles: false, bounds: { minX: col, maxX: col + 1, minY: top - 0.1, maxY: top, minZ: row, maxZ: row + 1 } }));
    }
    for (const slab of railTops(plan)) dispose.push(root.WorldCollision.registerCollider({ area: zoneId, id: 'fort-rail:' + state.key + ':' + slab.id, role: 'support', blocksProjectiles: false,
      bounds: { minX: state.anchorX + slab.minX, maxX: state.anchorX + slab.maxX, minY: elevationY + slab.top - 0.1, maxY: elevationY + slab.top, minZ: state.anchorY + slab.minZ, maxZ: state.anchorY + slab.maxZ } }));
    roofs.set(state.key, { elevationY, dispose });
  }
  function dropRoof(key) {
    for (const dispose of roofs.get(key)?.dispose || []) dispose();
    roofs.delete(key);
  }

  // A ladder as a cliff-style hold route (js/climb-system.js): a hold every half
  // unit up its line, then over the rim onto the roof. `out` faces away from the wall.
  // `up` is the ladder's own lean, for the climber to lie along (js/cliff-crawl-presentation.js).
  function ladderRoute(id, low, high, out, deck, up) {
    const rise = high.y - low.y;
    const along = y => Math.max(0, Math.min(1, (y - low.y) / rise));
    const at = (y, stand) => ({ x: low.x + (high.x - low.x) * along(y) + out.x * stand, y, z: low.z + (high.z - low.z) * along(y) + out.z * stand });
    const nodes = [at(low.y, 0.15)];
    for (let y = low.y + 0.5; y < high.y - 0.35; y += 0.5) nodes.push(at(y, 0.22));
    nodes.push({ ...at(high.y - 0.15, 0.22), transfer: true }, deck);
    nodes.forEach((node, i) => { node.id = i; node.links = [i - 1, i + 1].filter(n => n >= 0 && n < nodes.length); });
    return { id, fortLadder: true, label: 'Climb Ladder', nodes, upperNode: nodes.length - 1, normal: out, up, tangent: { x: -out.z, z: out.x },
      project: (x, y, z) => { // Hands and feet stay on the rungs.
        const rung = at(y, 0), off = (x - rung.x) * out.x + (z - rung.z) * out.z;
        return { x: x - out.x * off, y, z: z - out.z * off };
      } };
  }

  // The ladder the player is facing, from its foot or from the roof it reaches.
  function ladderTarget() {
    const area = deps?.getCurrentArea(), entry = nearestEntry(area), player = deps?.getPlayer?.();
    if (!entry?.ladders.length || !player || player.climbing) return null;
    const feet = player._freeJump?.phase === 'supported' ? player.physicalFeetY : entry.elevationY;
    const x = player.x / deps.TILE, z = player.y / deps.TILE, faceX = Math.cos(player.angle), faceZ = Math.sin(player.angle);
    for (const route of entry.ladders) for (const end of [0, route.upperNode]) {
      const node = route.nodes[end], toward = end ? 1 : -1; // Look out over the edge from the top, into the wall from below.
      if (Math.abs(node.y - feet) > 0.45 || Math.hypot(node.x - x, node.z - z) > 0.85) continue;
      if ((faceX * route.normal.x + faceZ * route.normal.z) * toward < 0.4) continue;
      return { type: 'cliffRoute', route, entry: end, dir: { x: route.normal.x * toward, y: route.normal.z * toward } };
    }
    return null;
  }

  // Stepping off a ladder (or falling from it): back onto a roof, or the ground.
  let onLadder = false;
  function settleFromLadder() {
    const player = deps.getPlayer?.();
    if (!player) return;
    if (player._cliffRouteSession?.route.fortLadder) { onLadder = true; return; }
    if (!onLadder || player.climbing) return;
    onLadder = false;
    const area = deps.getCurrentArea(), entry = nearestEntry(area);
    if (!entry) return;
    if (player.climbSurfaceY > entry.elevationY + 0.5) root.PlayerJump?.enterRoofSupport?.({ col: Math.floor(player.x / deps.TILE), row: Math.floor(player.y / deps.TILE),
      topY: player.climbSurfaceY, area, balconyId: 'ruined-fort-roof' });
    else root.PlayerJump?.leaveRoofSupport?.();
  }

  // Zone objects of a fort, several of which may share a tile at different heights.
  function addObject(entry, col, row, y, object) {
    const key = col + ',' + row;
    if (!entry.objects.has(key)) entry.objects.set(key, []);
    entry.objects.get(key).push({ y, object });
  }

  // Outside ladders, trapdoors down to inside ladders, and the chests and levers out on the roof.
  function addRoofFittings(entry, plan, state) {
    const locks = root.RuinedFortLocks, interior = interiorFor(state.mapId), zoneId = state.zoneId;
    locks?.discard(zoneId, 'fort-lever:' + state.mapId + ':'); // Only this fort's: the zone may hold others.
    if (!locks || !roofPieces(plan).length) return;
    // col/row is the tile; x/z the settled world point above it.
    const place = ([x, z], y, px = x + 0.5, pz = z + 0.5) => ({ col: state.anchorX + x, row: state.anchorY + z, y, x: state.anchorX + px, z: state.anchorY + pz });
    const onRoof = (piece, tile) => { const [px, py, pz] = roofPoint(plan, piece, ...tile); return place(tile, entry.elevationY + py, px, pz); };
    const access = accessPlan(plan, interior.ladderSpots), fixed = []; // Hatches and ladders: nothing here moves or is picked by its mesh.
    for (const way of access.interior) {
      const at = onRoof(way.piece, way.hatch);
      fixed.push(locks.buildHatch(root.THREE, entry.group, at.x, at.y, at.z));
      const down = { id: entry.id + '_hatch_' + way.piece.id, label: 'Climb Down', area: zoneId, target: 'building', targetMapId: state.mapId,
        ...worldSpot(at.x, at.z), targetCol: way.spot.at[0], targetRow: way.spot.at[1], roofTopY: at.y };
      entry.zi.transitions?.push(down);
      entry.hatches.push(down);
    }
    for (const way of access.exterior) {
      const top = onRoof(way.piece, way.top), foot = way.from ? onRoof(way.from, way.foot) : place(way.foot, entry.elevationY);
      const dx = way.top[0] - way.foot[0], dz = way.top[1] - way.foot[1];
      const edge = { x: state.anchorX + way.foot[0] + 0.5 + dx * 0.5, z: state.anchorY + way.foot[1] + 0.5 + dz * 0.5 };
      const base = wallShift(plan, way.piece, way.foot[0] + 0.5 + dx * 0.5, way.foot[1] + 0.5 + dz * 0.5, foot.y - entry.elevationY); // The line runs up the leaning wall's own face.
      const reach = FLARE * (1 - base.up / way.piece.height); // How far its batter stands out there.
      const low = { x: edge.x + base.x - dx * reach, y: foot.y, z: edge.z + base.z - dz * reach };
      const high = { x: edge.x + top.x - top.col - 0.5, y: top.y, z: edge.z + top.z - top.row - 0.5 };
      const clear = locks.ladderClearance(root.THREE, entry.group, low, high, { x: -dx, z: -dz }, { near: LADDER_PROBE });
      low.x -= dx * clear.low; low.z -= dz * clear.low;
      high.x -= dx * clear.high; high.z -= dz * clear.high;
      fixed.push(locks.buildOuterLadder(root.THREE, entry.group, low, high, { x: -dx, z: -dz }));
      entry.ladders.push(ladderRoute('fort-ladder:' + entry.id + ':' + way.piece.id, low, high, { x: -dx, z: -dz },
        { x: top.x, y: top.y, z: top.z }, locks.ladderFrame(low, high, { x: -dx, z: -dz }).up));
    }
    locks.bakeTogether?.(root.THREE, entry.group, fixed);
    stashPlan(plan, interior).roof.forEach(({ piece, tile }, i) => {
      const at = onRoof(piece, tile);
      const chest = hiddenChest(entry.group, state, 'roof' + i, { area: zoneId, col: at.col, row: at.row, x: at.x, y: at.y, z: at.z });
      if (chest) addObject(entry, at.col, at.row, at.y, chest);
    });
    const total = leverCount(state.mapId), sites = roofLeverSites(state.mapId, plan, access);
    interior.roofLevers.forEach((lever, i) => {
      const site = sites[i], index = interior.levers.length + i;
      if (!site) return; // Indoors instead (indoorLevers).
      const at = onRoof(site.piece, site.tile);
      const keep = plan.pieces.find(p => p.id === 'keep'); // Outdoors the captain's door is somewhere in the keep.
      addObject(entry, at.col, at.row, at.y, locks.buildLever(root.THREE, entry.group, {
        area: zoneId, id: 'fort-lever:' + state.mapId + ':' + index, col: at.col, row: at.row, wall: lever.wall, floorY: at.y, total,
        slideFrom: keep && { area: zoneId, x: state.anchorX + keep.x + keep.w / 2, z: state.anchorY + keep.y + keep.h / 2, y: entry.elevationY + 0.6 },
        pulled: leverPulled(state.mapId, index), pull: () => pullLever(state.mapId, index) }));
    });
  }

  // What a pet needs to get about on a fort's roofs (js/ruined-fort-pets.js):
  // the runs of touching roof, and the ways between them and the ground (-1).
  function petMap(zoneId) {
    const entry = nearestEntry(zoneId), state = entry?.state;
    if (!state) return null;
    if (entry.petMap) return entry.petMap;
    const plan = planOf(state);
    if (!roofPieces(plan).length) return null;
    // A tower's deck sits off its ground tiles by its lean; a fort's segments lean too little to matter here.
    const first = roofPieces(plan)[0], [leanX, , leanZ] = plan.variant === 'tower' ? roofPoint(plan, first, first.x, first.y) : [first.x + 0.5, 0, first.y + 0.5];
    const x0 = state.anchorX + leanX - first.x - 0.5, z0 = state.anchorY + leanZ - first.y - 0.5;
    const access = accessPlan(plan, interiorFor(state.mapId).ladderSpots);
    const runOf = piece => access.runs.findIndex(run => run.some(p => p.id === piece.id));
    const tiles = new Map(); // "col,row" in local tiles -> { run, y }
    access.runs.forEach((run, index) => {
      for (const p of run) for (let z = p.y; z < p.y + p.h; z++) for (let x = p.x; x < p.x + p.w; x++) tiles.set(x + ',' + z, { run: index, y: entry.elevationY + roofPoint(plan, p, x, z)[1] });
    });
    const links = access.exterior.map((way, i) => ({ from: way.from ? runOf(way.from) : -1, to: runOf(way.piece),
      points: entry.ladders[i].nodes.map(n => ({ x: n.x, y: n.y, z: n.z })) }));
    for (const way of access.interior) { // Up through the keep and out of the hatch.
      const to = runOf(way.piece);
      links.push({ from: -1, to, hidden: true, points: [
        { x: state.anchorX + plan.door.x + 0.5, y: entry.elevationY, z: state.anchorY + plan.door.y + 0.5 },
        { x: x0 + way.hatch[0] + 0.5, y: tiles.get(way.hatch.join(',')).y, z: z0 + way.hatch[1] + 0.5 }] });
    }
    return (entry.petMap = { key: state.key, x0, z0, elevationY: entry.elevationY, tiles, links });
  }

  // A lever or chest on this tile at the player's own height.
  function roofObjectAt(zoneId, col, row) {
    const player = deps.getPlayer?.();
    for (const entry of zoneEntries(zoneId)) {
      const feet = player?._freeJump?.phase === 'supported' ? player.physicalFeetY : entry.elevationY;
      const found = entry.objects.get(col + ',' + row)?.find(item => Math.abs(item.y - feet) < 0.45);
      if (found) return found.object;
    }
    return null;
  }

  // Where the front door lets out. Someone who came in through a roof hatch
  // must not be put back on the spot they climbed down from.
  function doorPoint(mapId) {
    const state = isFortMapId(mapId) && stateForMap(mapId);
    if (!state) return null;
    const plan = planOf(state);
    return { area: state.zoneId, col: state.anchorX + plan.door.x, row: state.anchorY + plan.door.y };
  }

  // Called with the interior's finished brick walls, to tip them with the floor.
  function settleInterior(mapId, walls) {
    if (isFortMapId(mapId)) drapeFor(mapId)?.(walls);
  }

  // Called once game.js has built the walls and furniture of a fort interior.
  async function decorateInterior(mapId, scene, registerInteractable) {
    if (!isFortMapId(mapId)) return;
    await ensureBricks();
    const interior = interiorFor(mapId);
    const group = root.RuinedFortInterior.decorate(root.THREE, scene, {
      rooms: areasFor(interior), doors: interior.doors, heights: floorFor(mapId), cols: interior.cols, rows: interior.rows, wallHeight: INTERIOR_WALL_H, wallBuilder: deps.wallBuilder, drape: drapeFor(mapId),
    });
    ceiling = { mapId, group };
    placeChests(mapId, scene, registerInteractable);
    buildFittings(mapId, scene, registerInteractable);
    await root.RuinedFortLoot?.decorate({ mapId, scene, interior: dressed(mapId), purposes: purposesFor(mapId), pieces: furnitureFor(mapId), state: stateForMap(mapId),
      floorAt: (col, row) => floorHeightAt(mapId, col + 0.5, row + 0.5), registerInteractable, alive: () => ceiling?.group === group });
  }

  function isFortMapId(mapId) { return typeof mapId === 'string' && mapId.startsWith(MAP_PREFIX); }

  // ── Runtime ───────────────────────────────────────────────────────
  let deps = null;
  let saved = {};              // zoneId|cycle[|slot] -> { zoneId, mapId, seed, site, occupantsCleared, hideoutGang }
  const meshes = new Map();    // state.key -> { zoneId, group, zi }: one built exterior per fort.
  const obstacleGroups = new Map(); // zoneId -> Group holding each built fort's camera obstacles.
  const spawning = new Set();  // Fort keys with a garrison pass in flight.
  const unfit = new Set();     // Fort keys that found no room this session.
  let sinceTick = 0, brickPromise = null;

  function init(injected) {
    root.RuinedFortTraps?.init(injected);
    deps = injected;
    root.WorldEvents?.on('blast', onBlast);
    root.ClimbSystem?.registerRouteProvider?.(ladderTarget);
  }

  function cycle() { return Number(root.CalendarSystem?.tothalCycle?.() ?? 1); }
  function stateKey(zoneId, slot = 0) { return zoneId + '|' + cycle() + (slot ? '|' + slot : ''); } // Slot 0 keeps the single-fort key, so old saves load.
  const isCurrent = state => state.key === stateKey(state.zoneId, state.slot || 0);
  function currentStates(zoneId) { return Object.values(saved).filter(s => s.zoneId === zoneId && isCurrent(s)); }
  function stateForMap(mapId) { return Object.values(saved).find(s => s.mapId === mapId && isCurrent(s)) || null; }
  const zoneEntries = zoneId => [...meshes.values()].filter(entry => entry.zoneId === zoneId);
  // The built fort in this zone closest to the player: the one they are on or heading for.
  function nearestEntry(zoneId) {
    const player = deps?.getPlayer?.();
    const distance = e => (player ? Math.hypot(e.center.x - player.x / deps.TILE, e.center.z - player.y / deps.TILE) : 0);
    return zoneEntries(zoneId).sort((a, b) => distance(a) - distance(b))[0] || null;
  }
  function profileFor(state) { return { zoneId: state.zoneId, mapId: state.mapId, signature: state.mapId, minTier: MIN_TIER }; }

  function serialize() {
    const forts = {};
    for (const [key, state] of Object.entries(saved)) if (isCurrent(state)) forts[key] = JSON.parse(JSON.stringify(state));
    return { version: 1, forts };
  }
  function restore(data) {
    saved = data?.version === 1 && data.forts ? JSON.parse(JSON.stringify(data.forts)) : {};
    for (const key of [...meshes.keys()]) disposeFort(key);
    root.BanditCamps?.invalidateHideoutRegistrations?.();
  }
  function save() { deps?.save?.(); }

  // Called while BanditCamps seeds a zone. `stampSite(locale, rng, site, key,
  // crowded)` reserves ground (at `site` when restoring one, apart from other
  // forts unless `crowded` is true, or by at least `crowded` tiles when it is a
  // number) and returns the temporary-locale instance, or null when nothing
  // fits. A saved fort that now stands too close moves. Every zone tries for
  // `count` forts. Each tries a whole fort, largest size first; where none fits,
  // up to RAGGED_PER_SLOT torn ones with smaller footprints; failing that, a
  // lone tower. Returns one hideout site per fort that found room.
  const RAGGED_PER_SLOT = 2, RAGGED_GAP = 8, SIBLING = 100; // Extra ragged forts take slots 100+, 200+...
  function sitesForZone(zoneId, count, stampSite) {
    const world = root.__hobunjiPlayerProfile?.worldId || 'world';
    const keys = Array.from({ length: count }, (_, slot) => stateKey(zoneId, slot));
    for (const state of currentStates(zoneId)) if (!keys.includes(state.key)) keys.push(state.key); // A saved fort outlives a lowered count.
    const sites = [];
    const damage = root.RuinedFortDamage, whole = damage?.WHOLE || 0, torn = damage ? damage.KINDS.length - whole : 0;
    const turn = hash(world + '|damage|' + zoneId + '|' + cycle()); // Neighbours take different kinds in turn.
    const sizes = (variantDamage) => [...SIZES.keys()].map(size => ['fort', size, variantDamage]);
    const raggedChoices = from => Array.from({ length: torn }, (_, i) => whole + (from + i) % torn).flatMap(sizes);

    // Stamps the first choice with room, restoring `state` or making a new one.
    function place(key, slot, choices, gap) {
      let state = saved[key];
      const seed = hash(world + '|fort|' + key);
      let plan = null, instance = null, moved = false, chosen = null;
      for (const [variant, size, kind] of choices) {
        plan = planFor(variant, state?.seed ?? seed, size, kind);
        chosen = kind;
        const rng = () => makeRng(plan.seed ^ 0x51f0);
        instance = stampSite(localeDef(plan), rng(), state?.site || null, key, state?.gap ?? false);
        if (!instance && state?.site) { // Too near another fort: new ground if there is any, else the old.
          instance = stampSite(localeDef(plan), rng(), null, key);
          moved = !!instance;
          if (!instance) instance = stampSite(localeDef(plan), rng(), state.site, key, true);
        }
        if (!instance && !state && gap) { // A ragged sibling may stand closer than whole forts do.
          instance = stampSite(localeDef(plan), rng(), null, key, gap);
          if (instance) moved = 'near';
        }
        if (instance) break;
      }
      if (!instance) return null;
      if (!state) {
        const prefix = plan.variant === 'tower' ? TOWER_PREFIX : MAP_PREFIX;
        state = saved[key] = { key, slot, zoneId, variant: plan.variant, mapId: prefix + plan.seed.toString(36), seed: plan.seed, size: plan.size,
          ...(plan.variant === 'fort' && chosen != null ? { damage: chosen } : {}), ...(moved === 'near' ? { gap } : {}),
          site: { ...instance.site }, anchorX: instance.anchorX, anchorY: instance.anchorY, occupantsCleared: false, deadSentries: [] };
        save();
      } else if (moved) relocate(state, instance);
      sites.push({ profile: profileFor(state), state, site: instance.site });
      return state;
    }

    // Saved forts reclaim their ground before any new one looks for room.
    for (const key of keys.slice().sort((a, b) => !!saved[b] - !!saved[a])) {
      const state = saved[key];
      if (state) {
        if (!place(key, state.slot || 0, [[state.variant || 'fort', state.size, damageOf(state)]])) unfit.add(key);
        continue;
      }
      const slot = keys.indexOf(key);
      const kind = whole ? (turn + slot) % whole : null;
      const ragged = torn ? raggedChoices(turn + slot) : [];
      const made = place(key, slot, sizes(kind).concat(ragged, [['tower', 0]]));
      if (!made) { unfit.add(key); continue; }
      if (!(made.damage >= whole && torn)) continue;
      const used = new Set([made.damage]);
      for (let n = 1; n < RAGGED_PER_SLOT; n++) {
        const extra = slot + SIBLING * n;
        const next = place(stateKey(zoneId, extra), extra, raggedChoices(turn + slot + n).filter(choice => !used.has(choice[2])), RAGGED_GAP);
        if (!next) break;
        used.add(next.damage);
      }
    }
    return sites;
  }

  // Whatever was already raised or spawned at the old spot goes; tick() rebuilds it.
  function relocate(state, instance) {
    disposeFort(state.key);
    for (const c of [...(deps?.hostileObjects || [])].filter(c => c.fortMapId === state.mapId)) {
      deps.hostileObjects.delete(c);
      deps.despawnCreature?.(c);
    }
    Object.assign(state, { site: { ...instance.site }, anchorX: instance.anchorX, anchorY: instance.anchorY });
    save();
  }

  // Read-only preview of sitesForZone for bounty dialogue: the minimum gang tier
  // of a fort here that a newly posted captain could still take, else null.
  // Stamps and saves nothing.
  function openSeatTier(zoneId, count) {
    const open = Array.from({ length: count }, (_, slot) => stateKey(zoneId, slot)).some(key => (saved[key] ? !saved[key].hideoutGang : !unfit.has(key)))
      || currentStates(zoneId).some(state => !state.hideoutGang); // Ragged siblings seat captains too.
    return open ? MIN_TIER : null;
  }

  function recordDeath(actor) {
    const state = stateForMap(actor?.fortMapId);
    if (state && Number.isInteger(actor.fortSentry)) { // Sentries are outside the gang: nobody has to reach them to clear the fort.
      if (state.deadSentries?.includes(actor.fortSentry)) return false;
      (state.deadSentries ||= []).push(actor.fortSentry);
      save();
      return true;
    }
    const gang = state?.hideoutGang;
    const slot = actor?.hideoutSlot;
    if (!gang || !Number.isInteger(slot) || slot < 0 || slot >= gang.ranks.length || gang.deadSlots.includes(slot)) return false;
    gang.deadSlots.push(slot);
    if (gang.ranks[slot] === 'captain') {
      gang.captainDefeated = true;
      deps.showToast?.('🔓 The captain is down. The vault is unlocked.', true);
    }
    state.occupantsCleared = gang.deadSlots.length >= gang.ranks.length;
    if (state.occupantsCleared) abandon(state);
    save();
    return true;
  }

  // ── Abandonment ───────────────────────────────────────────────────
  // A cleared fort stands empty with its parapets ablaze, on the camps' own
  // civil-midnight clock, until another gang moves in.
  const today = () => root.BanditCamps?.campCivilDay?.();

  function abandon(state) {
    const day = today();
    if (!Number.isFinite(day)) return;
    state.clearedDay = day;
    let fled = 0;
    for (const c of [...(deps.hostileObjects || [])]) { // The lookouts do not stay on a burning wall.
      if (c.fortMapId !== state.mapId || !Number.isInteger(c.fortSentry) || !(c.health > 0)) continue;
      deps.hostileObjects.delete(c);
      deps.despawnCreature?.(c);
      fled++;
    }
    deps.showToast?.(fled ? '🔥 The fort is taken. Its lookouts flee as the walls catch.' : '🔥 The fort is taken. Fire runs along its walls.', true);
  }

  // A new gang arrives: everything the last visit changed is put back.
  const VISIT_KEYS = ['hideoutGang', 'clearedDay', 'leversPulled', 'deadSentries', 'lootTaken', 'openedStashes', 'treasureOpened', 'sprungTraps', 'gateDestroyed', 'gateBurning'];
  function reoccupy(state) {
    disposeFort(state.key); // tick() raises it again, boarded and unlit.
    deps.discardBuildingScene?.(state.mapId);
    root.BanditCamps?.forgetHideout?.(state.mapId);
    for (const key of VISIT_KEYS) delete state[key];
    Object.assign(state, { occupantsCleared: false, deadSentries: [], occupation: (state.occupation || 0) + 1 });
    save();
  }

  // Never moves anyone in while a player is in the zone or still inside the fort.
  function sweepAbandoned() {
    const day = today();
    if (!Number.isFinite(day) || root.CalendarSystem?.isInitialized?.() === false) return;
    for (const state of Object.values(saved)) {
      if (!state.occupantsCleared || !isCurrent(state)) continue;
      if (!Number.isFinite(state.clearedDay)) { state.clearedDay = day; save(); continue; } // Cleared before forts were abandoned.
      if (day < state.clearedDay + ABANDONED_DAYS) continue;
      if (deps.getCurrentArea() === state.mapId || root.ActorRegistry?.occupiedAreas?.() && [...root.ActorRegistry.occupiedAreas()].includes(state.mapId)) continue;
      if (root.BanditCamps.campZoneOccupied(state.zoneId)) continue;
      reoccupy(state);
    }
  }

  // Flame origins along the top of every parapet, in world space; a lone tower
  // has no railings, so its broken wall tops burn instead.
  function parapetFirePoints(plan, anchorX, anchorY, elevationY) {
    const points = [];
    const along = (x0, z0, x1, z1, at) => {
      const alongX = x1 - x0 > z1 - z0, length = alongX ? x1 - x0 : z1 - z0, n = Math.max(1, Math.round(length / FIRE_SPACING));
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n, [x, y, z] = at(alongX ? x0 + (x1 - x0) * t : (x0 + x1) / 2, alongX ? (z0 + z1) / 2 : z0 + (z1 - z0) * t);
        points.push({ x: anchorX + x, y: elevationY + y, z: anchorY + z });
      }
    };
    if (plan.variant === 'tower') {
      for (const [x0, z0, x1, z1, , top, lean] of solidBoxes(plan)) along(x0, z0, x1, z1, (x, z) => [x + lean.x * top, top, z + lean.z * top]);
      return points;
    }
    for (const { surfaces } of exteriorPieces(plan)) for (const rail of surfaces.rails || []) {
      along(...rail.box, (x, z) => { const [px, py, pz] = rail.deckAt(x, z); return [px, py + PARAPET_H, pz]; });
    }
    return points;
  }

  function blazeDay(state) {
    const passed = today() - (state.clearedDay ?? today());
    return Number.isFinite(passed) ? Math.max(0, Math.min(BLAZE_DAYS.length - 1, passed)) : 0;
  }

  // The fireplace's own loop, carried as far and as loud as the blaze is big.
  function fireCrackle(entry, size) {
    const sfx = root.Music?.resolveFurnitureSfx?.({ sfxKey: 'fireplace' });
    if (!sfx) return null;
    return root.Music.registerFurnitureSfxSource(entry.zoneId, entry.center.x, entry.center.z,
      { ...sfx, rangeTiles: size.range, volume: size.volume, debugKey: 'fort-fire:' + entry.key });
  }

  // A burning wall is long: like a river's loop, it sounds from its nearest point.
  function followFire(entry) {
    const player = deps.getPlayer?.();
    if (!player) return;
    const x = player.x / deps.TILE, z = player.y / deps.TILE;
    let nearest = Infinity;
    for (const p of entry.firePoints) {
      const away = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (away < nearest) { nearest = away; entry.crackle.x = p.x; entry.crackle.z = p.z; }
    }
  }

  function douse(entry) {
    entry.blaze?.dispose();
    if (entry.crackle) root.Music?.unregisterFurnitureSfxSource?.(entry.crackle);
    entry.blaze = entry.crackle = null;
  }

  // Lights and feeds the blaze of every abandoned fort that stands built.
  function burnAbandoned() {
    const seconds = (root.performance?.now?.() ?? 0) / 1000;
    for (const entry of meshes.values()) {
      if (!entry.state.occupantsCleared) continue;
      const day = blazeDay(entry.state);
      if (!entry.blaze || entry.blazeDay !== day) {
        douse(entry);
        entry.blazeDay = day;
        entry.firePoints = parapetFirePoints(planOf(entry.state), entry.state.anchorX, entry.state.anchorY, entry.elevationY);
        entry.blaze = root.PersistentGroundFire?.attachCampfireBlaze?.(entry.group, entry.firePoints, BLAZE_DAYS[day]);
        entry.crackle = fireCrackle(entry, BLAZE_DAYS[day]);
      }
      entry.blaze?.update(seconds);
      if (entry.crackle) followFire(entry);
    }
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
      const plan = planOf(state);
      const step = Math.max(1, Math.floor(plan.courtyard.length / Math.max(1, guards.length)));
      return guards.map((slot, i) => {
        const t = plan.courtyard[(i * step + Math.floor(step / 2)) % plan.courtyard.length];
        return { slot, ...tileWorld(state.anchorX + t.x, state.anchorY + t.y) };
      });
    }
    let next = 0;
    return gang.ranks.map((rank, slot) => {
      if (guards.includes(slot)) return null;
      const interior = interiorFor(state.mapId);
      const spot = rank === 'captain' ? interior.captain : interior.spawns[next++ % interior.spawns.length];
      return { slot, ...tileWorld(spot[0], spot[1]) };
    }).filter(Boolean).sort((a, b) => (gang.ranks[a.slot] === 'captain') - (gang.ranks[b.slot] === 'captain')); // The slow captain portrait never holds up the rest.
  }

  async function garrison(state, areaId, inside) {
    if (spawning.has(state.key)) return;
    spawning.add(state.key);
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
      spawning.delete(state.key);
    }
  }

  async function postSentries(state, areaId) {
    const key = state.key + ':sentries';
    const entry = meshes.get(state.key);
    if (spawning.has(key) || !entry || !state.hideoutGang || state.occupantsCleared) return;
    spawning.add(key);
    try {
      const cfg = await root.BanditCombat.loadGangConfig();
      if (!cfg || deps.getCurrentArea() !== areaId) return;
      const rec = root.BanditCamps.registerHideout(profileFor(state), state, state.site, cfg);
      if (!rec) return;
      const plan = planOf(state);
      for (const [index, sentry] of plan.sentries.entries()) {
        if (deps.getCurrentArea() !== areaId || meshes.get(state.key) !== entry) return;
        if (!sentry || state.deadSentries?.includes(index)) continue;
        if ([...deps.hostileObjects].some(c => c.fortMapId === state.mapId && c.fortSentry === index && c.health > 0)) continue;
        const [px, py, pz] = settled(plan, [sentry.x, roofY(sentry.piece, sentry.x, sentry.z), sentry.z], sentry.piece);
        const post = { x: (state.anchorX + px) * deps.TILE, y: (state.anchorY + pz) * deps.TILE, surfaceY: entry.elevationY + py + 0.04 };
        const entity = await root.BanditCamps.spawnHideoutMember(rec, index, post.x, post.y, { areaId, fortMapId: state.mapId,
          rank: 'grunt', defOverride: { rangedWeaponKey: SENTRY_WEAPONS[index % SENTRY_WEAPONS.length] },
          extra: { hideoutSlot: null, fortSentry: index, rampartPost: post, ruinWaveAwareness: true } }); // Watches all round, not just its facing cone.
        if (!entity) continue;
        if (deps.getCurrentArea() !== areaId || state.deadSentries?.includes(index)) { deps.despawnCreature?.(entity); continue; }
        entity.surfaceYOverride = () => (entity.health > 0 ? entity.rampartPost.surfaceY : undefined); // Falls with the body.
        deps.hostileObjects.add(entity);
        rec.gangIds.add(entity.id);
      }
    } catch (error) {
      deps.debugLog?.('Ruined fort sentries failed: ' + error.message, 'warn');
    } finally {
      spawning.delete(key);
    }
  }

  // Knockback and crowding never move a sentry off the rampart.
  function holdPosts() {
    for (const c of deps.hostileObjects) {
      if (!c.rampartPost || !(c.health > 0)) continue;
      c.x = c.rampartPost.x;
      c.y = c.rampartPost.y;
    }
  }

  // ── Exterior meshes ───────────────────────────────────────────────
  let backing = null; // Shared by every fort face behind the bricks.
  function buildExterior(plan, anchorX, anchorY, elevationY, zoneId) {
    const group = new root.THREE.Group();
    group.name = 'RuinedFort';
    // Where bricks are masked off, the backing shows the brick face tiled at two thirds of brick size (unitMult x rockScale), a little darker.
    backing ||= deps.wallBuilder.tiledBrickMaterial(0.4375 * 1.5 * 2 / 3, 0.75);
    for (const { id, surfaces } of exteriorPieces(plan)) {
      const masks = surfaces.masks.map(m => ({ x: m.x + anchorX, y: m.y + elevationY, z: m.z + anchorY, r: m.r }));
      const built = root.HousePieceGen.buildGroupFromPiece(root.THREE, pieceRecord(id, surfaces), anchorX, anchorY, {
        elevationY,
        topCoat: root.BrickTopCoat?.kindFor(zoneId, { fort: true }), // Snow or moss, by zone (js/brick-top-coat.js).
        wallBuilder: deps.wallBuilder,
        matStone: backing,
        wbOpts: { backing: false, unitMult: 0.4375, rockScale: 1.5, preScale: [1, 1, BRICK_DEPTH], postTranslate: [0, 0, -BRICK_SINK], brickJitter: { rotYDeg: 4, shiftU: 0.04, shiftV: 0.03 },
          keepBrick: p => !masks.some(m => (p.x - m.x) ** 2 + (p.y - m.y) ** 2 + (p.z - m.z) ** 2 < m.r * m.r) },
      });
      built.name = 'RuinedFortPiece_' + id;
      group.add(built);
      if (surfaces.decks && root.JuryRiggedWalls) {
        const panels = surfaces.decks.map((deck, i) => ({ id: id + i, corners: deck.map(([x, y, z]) => [x + anchorX, y + elevationY - 0.035, z + anchorY]) }));
        group.add(root.JuryRiggedWalls.buildGroup(root.THREE, panels, { seed: plan.seed, decks: true, jitter: 0.3 }));
      }
    }
    return group;
  }

  function canopySections(plan, anchorX, anchorY, elevationY) {
    if (plan.variant === 'tower') { // One canopy across the whole top, mostly intact.
      return [{ id: 'tower', sound: true, col: anchorX + 1, row: anchorY + 1, w: 5, h: 5, top: elevationY + RUIN_TOWER_H,
        tilt: { sx: 0, sz: 0, cx: anchorX + 3.5, cz: anchorY + 3.5 } }];
    }
    return plan.sections.map(q => ({ id: q.id, roofAxis: q.roofAxis, roofless: q.roofless, col: anchorX + q.x, row: anchorY + q.y, w: q.w, h: q.h, top: elevationY + q.height,
      tilt: { sx: q.tilt.sx, sz: q.tilt.sz, cx: anchorX + q.tilt.cx, cz: anchorY + q.tilt.cz },
      ...(plan.damage ? { plane: root.RuinedFortDamage.planeOf(q), run: plan.sections.findIndex(o => o.tilt === q.tilt) } : {}) }));
  }

  // A fort is dozens of house pieces, each with its own brick batch per face:
  // hundreds of draw calls in every render pass. Nothing in it moves, so bake
  // it down to one brick batch per model and one mesh per material.
  function batch(group) {
    const T = root.THREE;
    group.updateMatrixWorld(true);
    const toGroup = new T.Matrix4().copy(group.matrixWorld).invert();
    const bricks = new Map(), plain = new T.Group(), found = [];
    group.traverse(o => { if (o.isMesh && o.visible !== false) found.push(o); });
    for (const mesh of found) {
      const local = new T.Matrix4().multiplyMatrices(toGroup, mesh.matrixWorld);
      if (mesh.isInstancedMesh) {
        const key = mesh.geometry.uuid + '|' + mesh.material.uuid + '|' + mesh.layers.mask + '|' + !!mesh.instanceColor;
        if (!bricks.has(key)) bricks.set(key, { source: mesh, matrices: [], colors: [] });
        for (let i = 0; i < mesh.count; i++) {
          const m = new T.Matrix4();
          mesh.getMatrixAt(i, m);
          bricks.get(key).matrices.push(m.premultiply(local));
          if (mesh.instanceColor) { const shade = new T.Color(); mesh.getColorAt(i, shade); bricks.get(key).colors.push(shade); }
        }
        mesh.parent.remove(mesh);
        mesh.dispose?.();
      } else {
        mesh.parent.remove(mesh);
        local.decompose(mesh.position, mesh.quaternion, mesh.scale);
        plain.add(mesh);
        // A sheared placement (a sunk, leaning roof) does not survive being split into position, turn and scale.
        const rebuilt = new T.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale);
        if (rebuilt.elements.some((v, i) => Math.abs(v - local.elements[i]) > 1e-4)) {
          mesh.geometry = mesh.geometry.clone().applyMatrix4(local);
          mesh.position.set(0, 0, 0);
          mesh.quaternion.identity();
          mesh.scale.set(1, 1, 1);
        }
      }
      mesh.matrixAutoUpdate = true;
    }
    if (root.HousePieceGen.mergeStaticMeshes?.(plain) === false) {
      root.HousePieceGen.mergeStaticMeshes(plain, true); // A single unsupported draw must not prevent batching all compatible opaque masonry.
    }
    // Every placement below plain is baked once. Keep parent transforms live
    // (including the leaning canopy), but don't recompose immutable local
    // transforms on each main, shadow, depth and outline traversal.
    plain.traverse(node => {
      if (node.matrixAutoUpdate && node.updateMatrix === T.Object3D.prototype.updateMatrix
          && node.onBeforeRender === T.Object3D.prototype.onBeforeRender
          && node.onAfterRender === T.Object3D.prototype.onAfterRender) {
        node.updateMatrix();
        node.matrixAutoUpdate = false;
      } // A custom transform/render hook retains its original live matrix behavior.
    });
    group.add(plain);
    for (const { source, matrices, colors } of bricks.values()) {
      const mesh = new T.InstancedMesh(source.geometry, source.material, matrices.length);
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      colors.forEach((shade, i) => mesh.setColorAt(i, shade));
      mesh.name = source.name;
      mesh.castShadow = source.castShadow;
      mesh.receiveShadow = source.receiveShadow;
      mesh.layers.mask = source.layers.mask;
      mesh.raycast = source.raycast;
      mesh.userData = { ...source.userData };
      root.InstancedMeshBounds?.tag(mesh);
      mesh.updateMatrix(); // Instance transforms are already baked in group space.
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
    return group;
  }

  async function addCanopies(group, plan, anchorX, anchorY, elevationY, entry = null, zoneId = null) {
    const tower = plan.variant === 'tower';
    if ((tower && !plan.roofed) || !root.RuinedFortCanopy) return;
    try {
      await root.HousePieceGen.loadShingleGlb?.('assets/models/');
      const sections = canopySections(plan, anchorX, anchorY, elevationY)
        .map(s => (s.plane ? { ...s, lie: root.RuinedFortDamage.worldMatrix(root.THREE, s.plane, anchorX, anchorY, elevationY) } : s)); // Sinks and leans with its masonry.
      const built = root.RuinedFortCanopy.build(root.THREE, sections, makeRng(plan.seed ^ 0xca40), { topCoat: root.BrickTopCoat?.kindFor(zoneId, { fort: true }) });
      const posts = built.userData.posts || [];
      const canopy = batch(built);
      if (tower) { // Leans with the masonry below it.
        const x = plan.lean.x * plan.leanAmount, z = plan.lean.z * plan.leanAmount;
        canopy.matrix.set(1, x, 0, -x * elevationY, 0, 1, 0, 0, 0, z, 1, -z * elevationY, 0, 0, 0, 1);
        canopy.matrixAutoUpdate = false;
        for (const post of posts) { const rise = (post.y0 + post.y1) / 2 - elevationY; post.x += x * rise; post.z += z * rise; }
      }
      entry?.posts?.push(...posts);
      group.add(canopy);
      if (entry) entry.canopyRoom = canopyRoomProxy(plan, anchorX, anchorY, elevationY);
    } catch (error) {
      deps.debugLog?.('Ruined fort canopies unavailable: ' + error.message, 'warn');
    }
  }

  // Banners on the towers' outer walls and beside the door, hung against the
  // wall as it really stands (js/ruined-fort-banners.js), clear of any ladder.
  async function addBanners(group, plan, anchorX, anchorY, elevationY, entry = null) {
    const Banners = root.RuinedFortBanners;
    if (!Banners) return;
    const tower = plan.variant === 'tower';
    const ladders = tower ? [] : accessPlan(plan, INTERIOR.ladderSpots).exterior.map(way => way.foot);
    const blocked = s => ladders.some(([c, r]) => {
      const dx = c + 0.5 - s.x, dz = r + 0.5 - s.z, out = dx * s.nx + dz * s.nz, along = Math.abs(dx * s.nz) + Math.abs(dz * s.nx);
      return out > -0.6 && out < 1.2 && along < s.width / 2 + 0.45;
    });
    const list = Banners.sites(plan, RUIN_TOWER_H).map(site => {
      for (const shift of [0, -1.1, 1.1]) { // Move along the wall rather than hang through a ladder.
        const moved = { ...site, x: site.x + Math.abs(site.nz) * shift, z: site.z + Math.abs(site.nx) * shift };
        const along = site.nz ? moved.x - site.box.x : moved.z - site.box.y, length = site.nz ? site.box.w : site.box.h;
        if (along >= site.width / 2 && along <= length - site.width / 2 && !blocked(moved)) return moved;
      }
      return null;
    }).filter(Boolean);
    for (const site of list) { // Below a tilted or broken wall top.
      site.top = tower ? Math.min(RUIN_TOWER_H, plan.roofed ? RUIN_TOWER_H : shearHeight(plan, site.x, site.z) - 0.4)
        : Math.min(site.piece.height, roofY(site.piece, site.x, site.z)) - 0.1;
      // How the sinking tipped this wall's courses, along the banner's own left to right.
      const plane = !tower && plan.damage ? root.RuinedFortDamage.planeOf(site.piece) : null;
      site.slope = plane ? plane.gx * site.nz - plane.gz * site.nx : 0;
    }
    const wallAt = (site, depth) => {
      const p = [site.x, site.top - depth, site.z], { piece } = site;
      const q = tower ? towerSurfaces(plan).transform(p)
        : settled(plan, flare(p, piece.x, piece.y, piece.x + piece.w, piece.y + piece.h, piece.height), piece);
      return [q[0] + anchorX, q[1] + elevationY, q[2] + anchorY];
    };
    try {
      const banners = await Banners.hang(root.THREE, group, list, wallAt, makeRng(plan.seed ^ 0xba99));
      if (!entry || !banners) return;
      if (meshes.get(entry.key) === entry) entry.banners = banners;
      else banners.userData.dispose(); // The fort went while the cloth was being dyed.
    } catch (error) {
      deps.debugLog?.('Ruined fort banners unavailable: ' + error.message, 'warn');
    }
  }

  function ensureBricks() {
    brickPromise ||= Promise.resolve(deps.wallBuilder?.loadDefaultGlb?.()).catch(error => {
      brickPromise = null;
      deps.debugLog?.('Ruined fort bricks unavailable: ' + error.message, 'warn');
      throw error;
    });
    return brickPromise;
  }

  // Solid masses of a site in local tiles: [x0, z0, x1, z1, bottom, top, lean?].
  // Arrows stop against them and the follow camera stays outside them.
  function solidBoxes(plan) {
    if (plan.variant === 'tower') {
      const lean = { x: plan.lean.x * plan.leanAmount, z: plan.lean.z * plan.leanAmount };
      return [[1, 5.58, 6, 6], [1, 1, 6, 1.42], [1, 1.42, 1.42, 5.58], [5.58, 1.42, 6, 5.58]].map(([x0, z0, x1, z1]) =>
        [x0, z0, x1, z1, 0, plan.roofed ? RUIN_TOWER_H : Math.max(1.75, shearHeight(plan, (x0 + x1) / 2, (z0 + z1) / 2)), lean]);
    }
    // A damaged fort's boxes carry their segment's plane (8th entry), which sinks and leans them.
    const g = plan.gate, plane = id => (plan.damage ? root.RuinedFortDamage.planeOf(plan.sections.find(s => s.id === id)) : null);
    return plan.pieces.map(q => [q.x, q.y, q.x + q.w, q.y + q.h, 0, roofY(q, q.x + q.w / 2, q.y + q.h / 2), null, plane(q.id)])
      .concat(g ? [[g.x, g.y, g.x + g.w, g.y + 1, 1.9, WALL_H, null, plane('gatehouse')]] : []);
  }

  function obstacleProxies(plan, anchorX, anchorY, elevationY) {
    const group = new root.THREE.Group();
    group.name = 'RuinedFortObstacles';
    const unseen = new root.THREE.MeshBasicMaterial({ visible: false }); // Raycast only; bricks are too costly to test.
    for (const [x0, z0, x1, z1, bottom, top, lean, plane] of solidBoxes(plan)) {
      const geometry = new root.THREE.BoxGeometry(x1 - x0 + FLARE, top - bottom, z1 - z0 + FLARE); // Half the batter, all round.
      geometry.translate(anchorX + (x0 + x1) / 2, (bottom + top) / 2, anchorY + (z0 + z1) / 2);
      if (lean) geometry.applyMatrix4(new root.THREE.Matrix4().set(1, lean.x, 0, 0, 0, 1, 0, 0, 0, lean.z, 1, 0, 0, 0, 0, 1));
      geometry.translate(0, elevationY, 0);
      if (plane) geometry.applyMatrix4(root.RuinedFortDamage.worldMatrix(root.THREE, plane, anchorX, anchorY, elevationY));
      geometry.computeBoundingSphere();
      group.add(new root.THREE.Mesh(geometry, unseen));
    }
    group.updateMatrixWorld(true);
    return group;
  }

  function cameraObstacles(zoneId) { return obstacleGroups.get(zoneId) || null; }

  // Under its canopy a roof is an open room. Its undrawn wall planes (the ones
  // the timbers trace: never between two sections that join) and the underside
  // of its shingles, at plate height, hold the follow camera in.
  const PLATE_HEIGHT = 2.6;
  function canopyRoomProxy(plan, anchorX, anchorY, elevationY) {
    const roofed = canopySections(plan, anchorX, anchorY, elevationY).filter(s => !s.roofless);
    const under = (c, r, top) => roofed.some(s => Math.abs(s.top - top) < 1e-3 && c >= s.col && c < s.col + s.w && r >= s.row && r < s.row + s.h);
    const positions = [];
    for (const s of roofed) {
      const { sx, sz, cx, cz } = s.tilt;
      const lie = s.plane && root.RuinedFortDamage.worldMatrix(root.THREE, s.plane, anchorX, anchorY, elevationY), point = new root.THREE.Vector3();
      const at = (x, z, up) => {
        point.set(x, s.top + sx * (x - cx) + sz * (z - cz) + up, z);
        return (lie ? point.applyMatrix4(lie) : point).toArray();
      };
      const quad = (a, b, c, d) => positions.push(...a, ...b, ...c, ...a, ...c, ...d);
      const wall = (x0, z0, x1, z1) => quad(at(x0, z0, 0), at(x1, z1, 0), at(x1, z1, PLATE_HEIGHT), at(x0, z0, PLATE_HEIGHT));
      for (let c = s.col; c < s.col + s.w; c++) {
        if (!under(c, s.row - 1, s.top)) wall(c, s.row, c + 1, s.row);
        if (!under(c, s.row + s.h, s.top)) wall(c, s.row + s.h, c + 1, s.row + s.h);
      }
      for (let r = s.row; r < s.row + s.h; r++) {
        if (!under(s.col - 1, r, s.top)) wall(s.col, r, s.col, r + 1);
        if (!under(s.col + s.w, r, s.top)) wall(s.col + s.w, r, s.col + s.w, r + 1);
      }
      quad(at(s.col, s.row, PLATE_HEIGHT), at(s.col + s.w, s.row, PLATE_HEIGHT), at(s.col + s.w, s.row + s.h, PLATE_HEIGHT), at(s.col, s.row + s.h, PLATE_HEIGHT));
    }
    const geometry = new root.THREE.BufferGeometry();
    geometry.setAttribute('position', new root.THREE.Float32BufferAttribute(positions, 3));
    if (plan.variant === 'tower') { // Leans with the canopy.
      const x = plan.lean.x * plan.leanAmount, z = plan.lean.z * plan.leanAmount;
      geometry.applyMatrix4(new root.THREE.Matrix4().set(1, x, 0, -x * elevationY, 0, 1, 0, 0, 0, z, 1, -z * elevationY, 0, 0, 0, 1));
    }
    geometry.computeBoundingSphere();
    const mesh = new root.THREE.Mesh(geometry, new root.THREE.MeshBasicMaterial({ visible: false, side: root.THREE.DoubleSide }));
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  // The parapet rails, where their tilted, leaning bricks actually stand (null
  // for the tower, which has none).
  function parapetProxy(plan, anchorX, anchorY, elevationY) {
    const positions = [];
    for (const { surfaces } of exteriorPieces(plan)) for (const rail of surfaces.rails || []) {
      for (const [a, b, c, d] of rail) for (const [x, y, z] of [a, b, c, a, c, d]) positions.push(anchorX + x, elevationY + y, anchorY + z);
    }
    if (!positions.length) return null;
    const geometry = new root.THREE.BufferGeometry();
    geometry.setAttribute('position', new root.THREE.Float32BufferAttribute(positions, 3));
    geometry.computeBoundingSphere();
    const mesh = new root.THREE.Mesh(geometry, new root.THREE.MeshBasicMaterial({ visible: false, side: root.THREE.DoubleSide }));
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  // Camera only, and only while the player is up off the ground: the parapet
  // rails, and the open canopy's walls once up on a roof. Kept out of
  // cameraObstacles, which also blocks auto-target and enemy sight — those still
  // pass over a low rail and through the open timber frame.
  function roofCameraWalls(area) {
    const player = deps?.getPlayer?.();
    if (!player?._freeJump) return [];
    return zoneEntries(area).flatMap(e => [
      player.physicalFeetY > e.elevationY + 0.5 && e.parapets, // Low enough for a sunken wing's roof.
      player.physicalFeetY > e.elevationY + 1.4 && e.canopyRoom,
    ].filter(Boolean));
  }

  // The outer gate is boarded over with jury-rigged planking: it blocks walkers,
  // shots and the camera until a torch burns it down or a blast throws it apart.
  const GATE_BURN_S = 8;

  function addGate(entry, plan, state) {
    const T = root.THREE;
    if (!plan.gate || state.gateDestroyed || !root.JuryRiggedWalls) return;
    const g = plan.gate, y = entry.elevationY; // The boarding went up after the fort settled, so it stands true.
    const x0 = state.anchorX + g.x - 0.12, x1 = state.anchorX + g.x + g.w + 0.12, z = state.anchorY + g.y + 1;
    const group = root.JuryRiggedWalls.buildGroup(T, [{ id: 'fort_gate', corners: [
      [x0, y, z + 0.2], [x1, y, z + 0.2], [x1, y + 2.05, z + 0.05], [x0, y + 2.05, z + 0.05]] }], { seed: state.seed });
    group.name = 'RuinedFortGate';
    // Flame contact target: the compat layer's InstancedMesh bounds cover one board only.
    const target = new T.Mesh(new T.BoxGeometry(x1 - x0, 2.05, 0.3), new T.MeshBasicMaterial({ visible: false }));
    target.position.set((x0 + x1) / 2, y + 1.025, z + 0.1);
    group.add(target);
    entry.group.add(group);
    const tiles = [];
    for (let dx = 0; dx < g.w; dx++) {
      const c = state.anchorX + g.x + dx, r = state.anchorY + g.y, tile = entry.zi.grid[r]?.[c];
      if (!tile) continue;
      tile._banditTentCollisionId = entry.id;
      tile.structureCoverTopY = y + 2.05;
      tiles.push({ c, r });
      entry.blocked.push({ c, r });
    }
    const proxy = target.clone(); // Camera obstacle.
    entry.obstacles.add(proxy);
    proxy.updateMatrixWorld(true);
    entry.gate = { state, group, tiles, target, proxy, x0, x1, y, z: z + 0.1, burnLeft: null, flames: [] };
    if (state.gateBurning) igniteGate(entry, 1); // A reload finishes a burn already under way.
  }

  function igniteGate(entry, seconds = GATE_BURN_S) {
    const gate = entry?.gate;
    if (!gate || gate.burnLeft !== null) return false;
    gate.burnLeft = seconds;
    gate.state.gateBurning = true;
    root.CoopIndoors?.noteGate(gate.state.mapId, 'lit');
    for (let i = 0; i < 6; i++) {
      const anchor = new root.THREE.Group();
      anchor.position.set(gate.x0 + (gate.x1 - gate.x0) * (i + 0.5) / 6, gate.y + (i % 2 ? 0.9 : 0.15), gate.z + 0.12);
      gate.group.add(anchor);
      const flame = root.PersistentGroundFire?.attachCampfireFlame?.(anchor, { scale: 2.4, rateScale: 0.9 }); // The player's campfire flame.
      if (flame) gate.flames.push(flame);
    }
    deps.showToast?.('🔥 The boarded gate is ablaze.', true);
    save();
    return true;
  }

  function releaseGate(gate) {
    for (const flame of gate.flames) flame.dispose();
    gate.group.traverse(o => o.geometry?.dispose()); // Board material is shared and kept.
  }

  function destroyGate(entry, burst) {
    const gate = entry.gate;
    releaseGate(gate);
    entry.group.remove(gate.group);
    entry.obstacles.remove(gate.proxy);
    for (const t of gate.tiles) {
      const tile = entry.zi.grid?.[t.r]?.[t.c];
      if (tile?._banditTentCollisionId === entry.id) { delete tile._banditTentCollisionId; delete tile.structureCoverTopY; delete tile.structureSolidAt; }
    }
    if (burst) { // The splinters a smashed crate throws.
      for (const at of [0.2, 0.5, 0.8]) root.CratePiles?.woodBurst?.(entry.zi.scene, gate.x0 + (gate.x1 - gate.x0) * at, gate.y + 0.9, gate.z);
    }
    gate.state.gateDestroyed = true;
    delete gate.state.gateBurning;
    root.CoopIndoors?.noteGate(gate.state.mapId, burst ? 'burst' : 'gone');
    delete entry.gate;
    root.NearbyVolumeCollision?.invalidate?.();
    save();
  }

  // Blasting flasks and shattercasks (a smashed crate's small shockwave is not enough).
  function onBlast({ scope, x, z, y, radius }) {
    for (const entry of zoneEntries(scope)) blastGate(entry, x, z, y, radius);
  }
  function blastGate(entry, x, z, y, radius) {
    const gate = entry.gate;
    if (!gate || radius <= 1.1) return;
    const dy = Number.isFinite(y) ? y - Math.max(gate.y, Math.min(gate.y + 2.05, y)) : 0;
    if (Math.hypot(x - Math.max(gate.x0, Math.min(gate.x1, x)), dy, z - gate.z) <= radius) destroyGate(entry, true);
  }

  function igniteTorchMelee(zoneId, matches) {
    return zoneEntries(zoneId).some(entry => !!entry.gate && entry.gate.burnLeft === null && !!matches(entry.gate.target) && igniteGate(entry));
  }

  function igniteTorchSegment(zoneId, start, end, maxT = 1, radius = 0) {
    return zoneEntries(zoneId).some(entry => torchHitsGate(entry, start, end, maxT, radius));
  }
  function torchHitsGate(entry, start, end, maxT, radius) {
    const gate = entry.gate;
    if (!gate || gate.burnLeft !== null) return false;
    const T = root.THREE;
    gate.target.updateWorldMatrix(true, false);
    const box = new T.Box3().setFromObject(gate.target).expandByScalar(Math.max(0.04, radius || 0));
    const finish = start.clone().lerp(end, Math.max(0, Math.min(1, maxT)));
    const reach = finish.distanceTo(start);
    const hit = box.containsPoint(start) ? start : new T.Ray(start, finish.sub(start).normalize()).intersectBox(box, new T.Vector3());
    return !!hit && hit.distanceTo(start) <= reach + 1e-4 && igniteGate(entry);
  }

  function burnGates(dt) {
    for (const entry of meshes.values()) {
      const gate = entry.gate;
      if (!gate || gate.burnLeft === null) continue;
      for (const flame of gate.flames) flame.update(dt);
      gate.burnLeft -= dt;
      if (gate.burnLeft <= 0) destroyGate(entry, false);
    }
  }

  function disposeFort(key) {
    const entry = meshes.get(key);
    if (!entry) return;
    const zoneId = entry.zoneId, group = obstacleGroups.get(zoneId);
    group?.remove(entry.obstacles);
    if (!group?.children.length) obstacleGroups.delete(zoneId);
    if (entry.gate) releaseGate(entry.gate);
    douse(entry); // Before the geometry sweep below: the blaze's sprite quad is its own.
    entry.zi.scene.remove(entry.group);
    entry.banners?.userData.dispose();
    entry.group.traverse(o => { if (o.geometry && !o.isInstancedMesh) o.geometry.dispose(); }); // Brick geometry belongs to the WallBuilder library.
    for (const t of entry.blocked) { const tile = entry.zi.grid?.[t.r]?.[t.c]; if (tile?._banditTentCollisionId === entry.id) { delete tile._banditTentCollisionId; delete tile.structureCoverTopY; delete tile.structureSolidAt; } }
    for (const transition of [entry.transition].concat(entry.hatches)) {
      const i = entry.zi.transitions?.indexOf(transition);
      if (i >= 0) entry.zi.transitions.splice(i, 1);
    }
    entry.unblock?.();
    dropRoof(key);
    root.RuinedFortLocks?.discard(zoneId, 'fort-lever:' + entry.state.mapId + ':');
    meshes.delete(key);
    root.NearbyVolumeCollision?.invalidate?.();
  }

  async function ensureExterior(zoneId, state) {
    const zi = deps.zoneScenes.get(zoneId);
    if (!zi?.grid) return;
    const existing = meshes.get(state.key);
    if (existing?.zi === zi && existing.group.parent === zi.scene) return;
    await ensureBricks();
    if (deps.zoneScenes.get(zoneId) !== zi || meshes.get(state.key) !== existing) return;
    disposeFort(state.key);
    const plan = planOf(state);
    const tier = zi.grid[state.anchorY]?.[state.anchorX]?.elevTier || 0;
    const elevationY = deps.NORMAL_TOP + tier * deps.PLATEAU_UNIT;
    const group = batch(buildExterior(plan, state.anchorX, state.anchorY, elevationY, state.zoneId));
    zi.scene.add(group);
    const id = 'ruined_fort_' + zoneId + (state.slot ? '_' + state.slot : '');
    const blocked = [...plan.solid].map(key => {
      const [x, y] = key.split(',').map(Number);
      return { c: state.anchorX + x, r: state.anchorY + y };
    });
    const solid = wallCollision(plan), structureSolidAt = (x, z) => solid(x - state.anchorX, z - state.anchorY);
    // The tile mask still marks the masonry for routing and placement; walkers test the wall planes instead.
    for (const t of blocked) { const tile = zi.grid[t.r]?.[t.c]; if (tile) { tile._banditTentCollisionId = id; tile.structureSolidAt = structureSolidAt; } }
    const posts = []; // Canopy uprights, filled in when the roofs are built.
    const postAt = (x, z, half, y) => y !== null && posts.some(p => Math.abs(x - p.x) < half + p.r && Math.abs(z - p.z) < half + p.r && y > p.y0 - 0.3 && y < p.y1 - 0.1);
    const unblock = root.AreaFootprintBlockers?.register('ruined-fort:' + id, { area: zoneId,
      blocksBox: (x, z, half, worldY) => postAt(x, z, half, worldY) || solid(x - state.anchorX, z - state.anchorY, half, worldY === null ? null : worldY - elevationY),
      railBlocks: (x, z, half, feetY) => solid(x - state.anchorX, z - state.anchorY, half, feetY - elevationY, 'rail'),
      supportAt(x, z, maxY) {
        const y = solid.roofAt(x - state.anchorX, z - state.anchorY, maxY - elevationY);
        return y === null ? null : { y: y + elevationY, kind: 'roof', id: 'fort-roof:' + state.key };
      } });
    for (const [x0, z0, x1, z1, bottom, height, , plane] of solidBoxes(plan)) { // Shots and sight stop against masonry, and fly over its roof.
      if (bottom > 0) continue; // The gate stays open.
      for (let r = Math.floor(z0); r < Math.ceil(z1); r++) for (let c = Math.floor(x0); c < Math.ceil(x1); c++) {
        const tile = zi.grid[state.anchorY + r]?.[state.anchorX + c];
        const top = height + (plane ? plane.c + plane.gx * (c + 0.5) + plane.gz * (r + 0.5) : 0);
        if (tile) tile.structureCoverTopY = Math.max(tile.structureCoverTopY ?? -Infinity, elevationY + top);
      }
    }
    const transition = { id: id + '_door', label: plan.variant === 'tower' ? 'Enter the Tower' : 'Enter the Keep', area: zoneId, target: 'building', targetMapId: state.mapId,
      col: state.anchorX + plan.door.x, row: state.anchorY + plan.door.y };
    zi.transitions?.push(transition);
    const entry = { group, zi, zoneId, state, blocked, unblock, posts, transition, id, key: state.key, elevationY,
      center: { x: state.anchorX + plan.door.x, z: state.anchorY + plan.door.y }, hatches: [], ladders: [], objects: new Map(), obstacles: obstacleProxies(plan, state.anchorX, state.anchorY, elevationY),
      parapets: parapetProxy(plan, state.anchorX, state.anchorY, elevationY) };
    addRoofFittings(entry, plan, state); // After batch(): the levers move.
    prepareFortRoof(state);
    meshes.set(state.key, entry);
    if (!obstacleGroups.has(zoneId)) obstacleGroups.set(zoneId, new root.THREE.Group());
    obstacleGroups.get(zoneId).add(entry.obstacles);
    const dressing = [addCanopies(group, plan, state.anchorX, state.anchorY, elevationY, entry, state.zoneId),
      addBanners(group, plan, state.anchorX, state.anchorY, elevationY, entry)];
    addGate(entry, plan, state);
    root.NearbyVolumeCollision?.invalidate?.();
    await Promise.all(dressing);
  }

  const raising = new Map(); // state key -> build in progress, shared by tick() and the loading screen.
  function raise(zoneId, state) {
    let job = raising.get(state.key);
    if (!job) {
      job = ensureExterior(zoneId, state)
        .catch(error => deps.debugLog?.('Ruined fort build failed: ' + error.message, 'warn'))
        .finally(() => raising.delete(state.key));
      raising.set(state.key, job);
    }
    return job;
  }

  function playerNear(state, zoneId) {
    const x = (state.anchorX + 5) * deps.TILE, y = (state.anchorY + 5) * deps.TILE, reach = GARRISON_RANGE_TILES * deps.TILE;
    if (root.ActorRegistry?.playerCount?.() > 0) return root.ActorRegistry.distanceToNearestPlayer(x, y, { areaId: zoneId }) <= reach;
    const player = deps.getPlayer?.();
    return !player || Math.hypot(player.x - x, player.y - y) <= reach;
  }

  // True while the loading screen should wait for this zone's forts. tick() does not
  // run behind it, so without this they would all be built in the first moments of play.
  // Co-op has no covered arrival; there tick() raises them.
  // Asked again on every poll: sites are only chosen partway through the zone's own preparation.
  const arrivalTried = new WeakMap(); // zone scene -> state keys already raised for it, so a failed build cannot hold the screen.
  function preparingArrival(zoneId) {
    const zi = deps?.zoneScenes.get(zoneId);
    if (!zi?.grid) return false;
    if (!arrivalTried.has(zi)) arrivalTried.set(zi, new Set());
    const tried = arrivalTried.get(zi);
    for (const state of currentStates(zoneId)) {
      if (raising.has(state.key)) return true; // One at a time keeps the loading screen moving.
      if (tried.has(state.key) || meshes.get(state.key)?.zi === zi) continue;
      tried.add(state.key);
      raise(zoneId, state);
      return true;
    }
    return false;
  }

  // Called every gameplay frame; does its work twice a second.
  function tick(dt) {
    if (!deps) return;
    holdPosts();
    burnGates(dt);
    burnAbandoned();
    settleFromLadder();
    const area = deps.getCurrentArea();
    root.RuinedFortLocks?.tick(area, dt);
    root.RuinedFortTraps?.tick(area, dt);
    if (ceiling?.mapId === area) { // Never roofs over an overhead view.
      const eye = deps.getCamera?.()?.position;
      ceiling.group.visible = (eye?.y ?? 0) < INTERIOR_WALL_H + (eye ? floorHeightAt(area, eye.x, eye.z) : 0);
    }
    sinceTick += dt;
    if (sinceTick < 0.5) return;
    sinceTick = 0;
    sweepAbandoned();
    if (isFortMapId(area)) {
      const state = stateForMap(area);
      if (state) garrison(state, area, true);
      return;
    }
    const states = currentStates(area);
    for (const entry of zoneEntries(area)) if (!states.includes(entry.state)) disposeFort(entry.key); // Last cycle's forts.
    for (const state of states) {
      raise(area, state);
      if (deps.zoneScenes.get(area) && playerNear(state, area)) garrison(state, area, false).then(() => postSentries(state, area));
    }
  }

  function debugSnapshot() {
    return Object.values(saved).map(s => ({ zoneId: s.zoneId, mapId: s.mapId, site: s.site, door: meshes.get(s.key)?.transition,
      gang: s.hideoutGang?.ranks.length || 0, dead: s.hideoutGang?.deadSlots.length || 0, cleared: !!s.occupantsCleared, clearedDay: s.clearedDay ?? null, flames: meshes.get(s.key)?.blaze?.particles || 0,
      built: meshes.has(s.key),
      live: [...(deps?.hostileObjects || [])].filter(c => c.fortMapId === s.mapId && c.health > 0).map(c => ({ slot: c.hideoutSlot ?? 'sentry' + c.fortSentry, area: c.areaId, col: Math.floor(c.x / deps.TILE), row: Math.floor(c.y / deps.TILE), asleep: !!c._wildernessLodSleeping,
        ...(c.rampartPost ? { state: c.state, weapon: c.def?.rangedWeaponKey, action: c._rangedAction?.kind || null, loaded: !!c._rangedLoaded,
          height: c.avatarRef?.group?.position.y, los: c._rangedLosDebug ? (c._rangedLosDebug.clear ? 'clear' : c._rangedLosDebug.kind + ':' + c._rangedLosDebug.id) : null } : {}) })) }));
  }

  root.RuinedForts = { takeLever, takeGate, saplingSite, preparingArrival,
    petMap, igniteTorchMelee, igniteTorchSegment, doorLock, doorLocked, barDrawn: leverPulled, canReach, prepareRoof, roofObjectAt, doorPoint, doorActors, steer, init, tick, serialize, restore, floorHeightAt, settleInterior, decorateInterior, cameraObstacles, roofCameraWalls, sitesForZone, openSeatTier, recordDeath, makeMapData, isFortMapId, debugSnapshot,
    hasFort: zoneId => currentStates(zoneId).length > 0,
    _test: { batch, playerNear, hiddenChest, addBanners, leverSite, indoorLevers, roofLeverSites, planForMap, parapetFirePoints, sweepAbandoned, ABANDONED_DAYS, BLAZE_DAYS, blazeDay, rollBoards, BOARDS_CHANCE, player: () => deps?.getPlayer?.(), accessPlan, stashPlan, furnitureFor, purposesFor, torchSpots, vaultOre, indoorStashes, pullLever, trapSpots, SIZES, layout, localeDef, exteriorPieces, pieceRecord, buildExterior, addCanopies, INTERIOR, TOWER_INTERIOR, spawnPoints, towerLayout, shearHeight, planFor, canopySections, solidBoxes, wallCollision, roofPoint, railTops, addCanopies, canopyRoomProxy, parapetProxy },
  };
})(typeof window !== 'undefined' ? window : globalThis);
