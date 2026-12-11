// Planar mine bands (floors 61-90): the Tothium/Hronium/Kanthium environments
// laid over a carved cavern floor. Two halves:
//
//  * plan(...)  — pure, called by TownMine while synthesizing a floor. Picks
//    icicle anchors under the sampled roof, Kanthic plasm puddles, and
//    meandering lava streams that a
//    plain jump (PlayerAirMotionConfig.BASE: no buffs, trinkets or potions)
//    can always cross, and the tradition's light pools. Returns plain data
//    stored on mapData.planarEnvironment.
//  * build/update/dispose — runtime. Builds visuals from that data with the
//    shared PlanarSurfaces builders (the same ice caps, icicle clusters and
//    lava shader the Random Test Ruin's lich traditions use) and runs the
//    hazards: falling icicles, ice traction, lava burns, plasm pull/sink.
//
// The tradition itself comes from UndergroundEnvironment, so darkness, tint
// and lantern policy follow the same descriptor (see cloud-forest-fog.js).
(function (global) {
  'use strict';

  const ICICLE_MIN_CLEARANCE = 2.1; // Same minimum roof clearance as ruin icicles.
  const ICICLE_TRIGGER_TILES = 2, ICICLE_HIT_TILES = 2, ICICLE_DAMAGE = 18;
  const LAVA_BURN = 16, LAVA_BURN_INTERVAL_MS = 900, LAVA_CONTACT_HEIGHT = .3;
  const SAFE_GAP_FRACTION = .85; // Same safety margin the ruin jump shaft applies to its solvability proof.
  const PLAYER_RADIUS = .17; // PlayerJump CONFIG.radius.
  const EXIT_CLEAR_TILES = 3;
  const LIGHT_CAP = 80;
  const LAVA_LIFT = .05; // Clears the carved floor's residual bumps.

  const key = (c, r) => c + ',' + r;
  const fromKey = k => k.split(',').map(Number);

  // ── Jump reach (base, unbuffed) ───────────────────────────────────────────
  function baseJumpReachTiles() {
    const base = global.PlayerAirMotionConfig?.BASE;
    const vy = Number(base?.jumpLaunchSpeed) || 6.25 / Math.SQRT2;
    const g = Number(base?.jumpGravity) || 11.8;
    const air = Number(base?.airTilesPerSecond) || 3.15;
    return air * 2 * vy / g; // Flat take-off to flat landing.
  }
  // Widest run of hazard tiles a plain jump clears edge to edge, with margin.
  function maxJumpableGapTiles() {
    return Math.max(1, Math.floor(baseJumpReachTiles() * SAFE_GAP_FRACTION - 2 * PLAYER_RADIUS));
  }

  // Every non-hazard floor tile must stay reachable from the exit by walking
  // (4-neighbour) or by a straight 4-direction jump over at most maxGap
  // consecutive hazard tiles onto floor.
  function reachableWithJumps(floorKeys, hazard, start, maxGap) {
    const seen = new Set();
    const startKey = key(start[0], start[1]);
    if (!floorKeys.has(startKey) || hazard.has(startKey)) return seen;
    const queue = [start];
    seen.add(startKey);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (queue.length) {
      const [c, r] = queue.pop();
      for (const [dc, dr] of dirs) {
        for (let step = 1; step <= maxGap + 1; step++) {
          const k = key(c + dc * step, r + dr * step);
          if (!floorKeys.has(k)) break;
          if (hazard.has(k)) continue; // Still over the hazard: keep looking for a landing.
          if (!seen.has(k)) { seen.add(k); queue.push([c + dc * step, r + dr * step]); }
          break;
        }
      }
    }
    return seen;
  }
  function hazardKeepsFloorTraversable(floorKeys, hazard, exit, maxGap) {
    const reached = reachableWithJumps(floorKeys, hazard, exit, maxGap);
    let needed = 0;
    for (const k of floorKeys) if (!hazard.has(k)) needed++;
    return reached.size === needed;
  }

  // ── Stream paths ──────────────────────────────────────────────────────────
  // Same wandering-walk shape as the wilderness generator's rivers (heading
  // toward the far end with a damped random sideways wobble), on cave tiles.
  function meanderTiles(start, end, rng, maxSteps) {
    const out = [];
    let x = start[0] + .5, z = start[1] + .5, wobble = (rng() * 2 - 1) * 1.1, last = null;
    for (let step = 0; step < maxSteps; step++) {
      const dx = end[0] + .5 - x, dz = end[1] + .5 - z, dist = Math.hypot(dx, dz);
      const nx = dx / Math.max(.001, dist), nz = dz / Math.max(.001, dist);
      const tile = [Math.floor(x), Math.floor(z)];
      if (!last || last[0] !== tile[0] || last[1] !== tile[1]) {
        if (last && last[0] !== tile[0] && last[1] !== tile[1]) out.push({ tile: [tile[0], last[1]], dir: [nx, nz] }); // Keep the stream 4-connected so it is a real barrier.
        out.push({ tile, dir: [nx, nz] });
        last = tile;
      }
      if (dist < 1) break;
      wobble += (rng() * 2 - 1) * .26;
      wobble *= .88;
      const advance = .42 + rng() * .4;
      x += nx * advance - nz * wobble * .5;
      z += nz * advance + nx * wobble * .5;
    }
    return out;
  }

  function shuffle(list, rng) {
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    return list;
  }

  function planLava({ floor, floorKeys, reserved, exit, rng }) {
    const maxGap = maxJumpableGapTiles();
    const nearExit = ([c, r]) => Math.max(Math.abs(c - exit[0]), Math.abs(r - exit[1])) <= EXIT_CLEAR_TILES;
    const eligible = floor.filter(t => !reserved.has(key(t[0], t[1])) && !nearExit(t));
    const lava = new Map(); // key -> flow [fx, fz]
    const wanted = 2 + Math.floor(rng() * 2);
    let streams = 0, rejected = 0;
    for (let attempt = 0; attempt < 12 && streams < wanted && eligible.length > 20; attempt++) {
      const start = eligible[Math.floor(rng() * eligible.length)];
      const far = eligible.filter(t => Math.hypot(t[0] - start[0], t[1] - start[1]) >= 12);
      if (!far.length) continue;
      const end = far[Math.floor(rng() * far.length)];
      const width = Math.min(maxGap, 1 + (rng() < .45 ? 1 : 0));
      const added = new Map();
      for (const { tile: [c, r], dir } of meanderTiles(start, end, rng, 400)) {
        const side = Math.abs(dir[0]) > Math.abs(dir[1]) ? [0, 1] : [1, 0]; // Widen across the flow.
        for (let w = 0; w < width; w++) {
          const k = key(c + side[0] * w, r + side[1] * w);
          if (floorKeys.has(k) && !reserved.has(k) && !nearExit(fromKey(k)) && !lava.has(k)) added.set(k, [dir[0] * .18, dir[1] * .18]);
        }
      }
      if (added.size < 6) continue;
      const trial = new Set([...lava.keys(), ...added.keys()]);
      if (!hazardKeepsFloorTraversable(floorKeys, trial, exit, maxGap)) { rejected++; continue; } // A stream that strands floor is redrawn, never bridged.
      for (const [k, flow] of added) lava.set(k, flow);
      streams++;
    }
    return { lava, streams, rejected, maxGap };
  }

  // Irregular plasm puddles grown tile by tile from a seed, each accepted only
  // if every dry tile stays reachable with plain jumps.
  function planPlasm({ floor, floorKeys, safeFloor, reserved, exit, rng }) {
    const maxGap = maxJumpableGapTiles();
    const nearExit = ([c, r]) => Math.max(Math.abs(c - exit[0]), Math.abs(r - exit[1])) <= EXIT_CLEAR_TILES;
    const usable = k => floorKeys.has(k) && !reserved.has(k) && !nearExit(fromKey(k));
    const seeds = shuffle(safeFloor.filter(([c, r]) => usable(key(c, r))), rng);
    const wanted = Math.max(4, Math.min(10, Math.round(floor.length / 70)));
    const all = new Set(), patches = [];
    let rejected = 0;
    for (const [sc, sr] of seeds) {
      if (patches.length >= wanted) break;
      if (all.has(key(sc, sr)) || [...all].some(k => { const [c, r] = fromKey(k); return Math.max(Math.abs(c - sc), Math.abs(r - sr)) < 3; })) continue;
      const size = 4 + Math.floor(rng() * 9), patch = new Set([key(sc, sr)]);
      for (let tries = 0; tries < 60 && patch.size < size; tries++) {
        const [c, r] = fromKey([...patch][Math.floor(rng() * patch.size)]);
        const [dc, dr] = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(rng() * 4)];
        const k = key(c + dc, r + dr);
        if (usable(k) && !all.has(k)) patch.add(k);
      }
      const trial = new Set([...all, ...patch]);
      if (!hazardKeepsFloorTraversable(floorKeys, trial, exit, maxGap)) { rejected++; continue; }
      for (const k of patch) all.add(k);
      patches.push([...patch].map(fromKey));
    }
    return { patches, rejected, maxGap };
  }

  function planIcicles({ safeFloor, reserved, exit, mesh, rng, roofAt, floorAt }) {
    const target = Math.max(8, Math.min(40, Math.round(safeFloor.length / 18)));
    const picks = [];
    for (const [c, r] of shuffle(safeFloor.slice(), rng)) {
      if (picks.length >= target) break;
      if (reserved.has(key(c, r)) || Math.max(Math.abs(c - exit[0]), Math.abs(r - exit[1])) <= EXIT_CLEAR_TILES) continue;
      if (picks.some(p => Math.max(Math.abs(p.col - c), Math.abs(p.row - r)) < 3)) continue;
      const roofY = roofAt(mesh, c + .5, r + .5, 1);
      if (!Number.isFinite(roofY) || roofY - floorAt(c, r) < ICICLE_MIN_CLEARANCE) continue; // Hangs from the actual carved roof.
      picks.push({ col: c, row: r, roofY: +roofY.toFixed(3), groundY: floorAt(c, r), variant: Math.floor(rng() * 5) });
    }
    return picks;
  }

  function gridLights(floor, spacing, make) {
    const byCell = new Map();
    for (const [c, r] of floor) {
      const cell = key(Math.floor(c / spacing), Math.floor(r / spacing));
      const cx = (Math.floor(c / spacing) + .5) * spacing, cz = (Math.floor(r / spacing) + .5) * spacing;
      const d = Math.hypot(c + .5 - cx, r + .5 - cz);
      if (!byCell.has(cell) || d < byCell.get(cell).d) byCell.set(cell, { c, r, d });
    }
    return [...byCell.values()].slice(0, LIGHT_CAP).map(({ c, r }) => make(c, r)).filter(Boolean);
  }

  // Pure planner. reserved: Set of "col,row" keys that must stay hazard-free
  // (chamber, campfire, exit doorway). Returns null for non-planar floors.
  function plan({ floorNumber, floor, safeFloor, reserved = new Set(), exit, mesh, floorSurface = null, rng = Math.random }) {
    const tradition = global.UndergroundEnvironment?.mineTraditionForFloor?.(floorNumber) || null;
    if (!tradition || !Array.isArray(floor) || !floor.length) return null;
    const floorKeys = new Set(floor.map(([c, r]) => key(c, r)));
    const roofAt = global.CavernGenerator?.roofHeightAt || (() => Infinity);
    const floorAt = (c, r) => { // Shared standing surface; standalone planner fixtures retain their mesh sampler fallback.
      const y = floorSurface?.byTile?.[key(c, r)];
      return Number.isFinite(y) ? y : +(Number(global.CavernGenerator?.floorHeightAt?.(mesh, c + .5, r + .5)) || 0).toFixed(3);
    };
    const safe = Array.isArray(safeFloor) ? safeFloor : floor;
    const result = { tradition, floor: floorNumber, iceTiles: [], icicles: [], lavaTiles: [], plasmPatches: [], lights: [], stats: {} };
    if (tradition === 'tothal') {
      result.iceTiles = floor.map(([c, r]) => [c, r, floorAt(c, r)]); // Tothal's entire floor is iced, like the ruin's.
      result.icicles = planIcicles({ safeFloor: safe, reserved, exit, mesh, rng, roofAt, floorAt });
      result.lights = gridLights(floor, 6, (c, r) => {
        const roof = roofAt(mesh, c + .5, r + .5, 1);
        const y = Number.isFinite(roof) ? Math.max(1.4, roof - .2) : 2.6;
        return { x: c + .5, y: +y.toFixed(3), z: r + .5, radius: 5.5, strength: .5, color: [50, 100, 165] }; // Broad blue wash, as in a Tothal ruin room.
      });
    } else if (tradition === 'hronal') {
      const { lava, streams, rejected, maxGap } = planLava({ floor, floorKeys, reserved, exit, rng });
      result.lavaTiles = [...lava].map(([k, flow]) => { const [c, r] = fromKey(k); return { col: c, row: r, flow, y: floorAt(c, r) }; });
      result.stats = { streams, rejected, maxGap };
      const lit = result.lavaTiles.filter((_, i) => i % 3 === 0).slice(0, LIGHT_CAP);
      result.lights = lit.map(t => ({ x: t.col + .5, y: t.y + .08, z: t.row + .5, radius: 3.2, strength: .73, color: [255, 105, 28] })); // Floor firelight falls sharply with distance.
    } else if (tradition === 'kanthic') {
      const { patches, rejected, maxGap } = planPlasm({ floor, floorKeys, safeFloor: safe, reserved, exit, rng });
      result.plasmPatches = patches.map(tiles => tiles.map(([c, r]) => [c, r, floorAt(c, r)])); // No light pools: Kanthic darkness is pure black.
      result.stats = { patches: patches.length, rejected, maxGap };
    }
    return result;
  }
  const hazardKeys = environment => new Set([...(environment?.lavaTiles || []).map(t => key(t.col, t.row)),
    ...(environment?.plasmPatches || []).flat().map(([c, r]) => key(c, r))]);

  // ── Runtime ───────────────────────────────────────────────────────────────
  let deps = null; // { player, hostileObjects, TILE, getCurrentArea, damagePlayer, damageCreature, getPlayerFeetY }
  const envs = new Map(); // mapId -> live environment

  function init(injected) { deps = injected; }

  function build({ THREE = global.THREE, scene, mapId, mapData, grid }) {
    const data = mapData?.planarEnvironment;
    const PS = global.PlanarSurfaces;
    if (!data || !scene || !THREE || !PS) return null;
    dispose(mapId);
    const group = new THREE.Group();
    group.name = 'mine_planar_' + data.tradition;
    const env = { mapId, data, clearance: mapData?.skeeriFlock?.clearance || null, floorSurfaceByTile: mapData?.floorSurfaceByTile || null, timedPlasm: [], group, materials: [], geometries: new Map(), ownedGeometries: [], iceKeys: null, lavaKeys: null, icicles: [], lastBurnAt: -Infinity };
    if (data.iceTiles?.length) {
      env.iceKeys = new Set(data.iceTiles.map(([c, r]) => key(c, r)));
      const iceY = new Map(data.iceTiles.map(([c, r, y]) => [key(c, r), Number(y) || 0]));
      const material = PS.createIceMaterial(THREE);
      env.materials.push(material);
      group.add(PS.renderCurvedTiles(THREE, { tiles: env.iceKeys, material, height: PS.ICE_CAP_HEIGHT, label: 'mine_tothal_ice_sheen', floorY: (x, z) => iceY.get(key(Math.floor(x), Math.floor(z))) || 0, cache: env.geometries }));
    }
    if (data.icicles?.length) {
      const material = PS.createIcicleMaterial(THREE);
      env.materials.push(material);
      const rand = (k, salt) => { let n = Math.imul(k + 1, 0x45d9f3b) ^ salt ^ (Number(mapData.mineFloor) || 0); n = Math.imul(n ^ (n >>> 16), 0x45d9f3b); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
      const shapes = Array.from({ length: 5 }, (_, i) => PS.icicleClusterGeometry(THREE, i, false, rand));
      env.ownedGeometries.push(...shapes.map(s => s.geometry));
      for (const spike of data.icicles) {
        const shape = shapes[spike.variant % shapes.length];
        const mesh = PS.makeIcicleMesh(THREE, shape.geometry, material);
        mesh.name = 'mine_tothal_icicle';
        mesh.position.set(spike.col + .5, spike.roofY - .04, spike.row + .5);
        group.add(mesh);
        env.icicles.push({ x: spike.col + .5, z: spike.row + .5, ground: Number(spike.groundY) || 0, mesh, deepest: shape.deepest, phase: 'hanging', speed: 0 });
      }
    }
    if (data.lavaTiles?.length) {
      env.lavaKeys = new Set(data.lavaTiles.map(t => key(t.col, t.row)));
      env.lavaMaterial = PS.createLavaMaterial(THREE);
      env.materials.push(env.lavaMaterial);
      const geometry = PS.lavaTileGeometry(THREE, data.lavaTiles.map(t => ({ x: t.col, z: t.row, flow: t.flow, y: (Number(t.y) || 0) + LAVA_LIFT })));
      env.ownedGeometries.push(geometry);
      const mesh = new THREE.Mesh(geometry, env.lavaMaterial);
      mesh.name = 'mine_hronal_lava';
      mesh.renderOrder = 1;
      mesh.userData.mineLava = true;
      group.add(mesh);
      for (const k of env.lavaKeys) { // Placement pools and descent holes read the grid.
        const [c, r] = fromKey(k);
        if (grid?.[r]?.[c]) grid[r][c].planarHazard = 'lava';
      }
    }
    if (data.plasmPatches?.length) {
      const { material, texture } = PS.createPlasmMaterial(THREE);
      env.plasmMaterial = material; env.plasmTexture = texture;
      env.materials.push(material);
      env.plasmGroup = new THREE.Group();
      env.plasmGroup.name = 'mine_kanthic_plasm';
      group.add(env.plasmGroup);
      env.plasm = data.plasmPatches.map(tiles => ({ tiles: new Set(tiles.map(([c, r]) => key(c, r))), mesh: null }));
      env.plasmY = new Map(data.plasmPatches.flat().map(([c, r, y]) => [key(c, r), Number(y) || 0]));
      env.plasmOwner = new Map();
      for (const patch of env.plasm) { for (const k of patch.tiles) env.plasmOwner.set(k, patch); rebuildPlasmMesh(env, patch, THREE); }
      for (const k of env.plasmOwner.keys()) { const [c, r] = fromKey(k); if (grid?.[r]?.[c]) grid[r][c].planarHazard = 'plasm'; }
      env.grid = grid;
      env.sink = 0;
    }
    scene.add(group);
    envs.set(mapId, env);
    return env;
  }

  function rebuildPlasmMesh(env, patch, THREE = global.THREE) {
    if (patch.mesh) { patch.mesh.parent?.remove(patch.mesh); patch.mesh.geometry?.dispose?.(); patch.mesh = null; }
    if (!patch.tiles.size) return;
    const mesh = new THREE.Mesh(global.PlanarSurfaces.plasmSurfaceGeometry(THREE, patch.tiles, (x, z) => env.plasmY?.get(key(Math.floor(x), Math.floor(z))) || 0), env.plasmMaterial);
    mesh.name = 'mine_kanthic_plasm_patch';
    mesh.frustumCulled = false;
    env.plasmGroup.add(mesh);
    patch.mesh = mesh;
  }
  // Fire, lit torches and holy water burn plasm away, as in Kanthic ruins.
  function clearPlasmRadius(mapId, x, z, radius) {
    const env = envs.get(mapId);
    if (!env?.plasm) return 0;
    let cleared = 0;
    const touched = new Set();
    for (const [k, patch] of env.plasmOwner) {
      const [c, r] = fromKey(k);
      if (Math.hypot(c + .5 - x, r + .5 - z) > radius) continue;
      patch.tiles.delete(k); env.plasmOwner.delete(k); touched.add(patch); cleared++;
      if (env.grid?.[r]?.[c]?.planarHazard === 'plasm') delete env.grid[r][c].planarHazard;
    }
    for (const patch of touched) rebuildPlasmMesh(env, patch);
    return cleared;
  }
  // Carved floor height (from the flock's precomputed clearance) for actor trails.
  function groundYAt(mapId, x, z) {
    const env = envs.get(mapId), k = key(Math.floor(x), Math.floor(z));
    if (!env) return null;
    if (env.plasmY?.has(k)) return env.plasmY.get(k);
    const sampled = env.floorSurfaceByTile?.[k]; // Trails on ordinary tiles still use the floor when no flock survives generation.
    if (Number.isFinite(sampled)) return sampled;
    const cell = env.clearance?.get?.(k);
    return cell ? Number(cell[0]) || 0 : null;
  }
  // A Kanthic skeleton's footstep drip: one plasm tile that pulls like the floor's own
  // puddles, then evaporates after ttl seconds. Refuses lava, existing plasm and the exit.
  function addTimedPlasm(mapId, tx, tz, y, ttl = 5) {
    const env = envs.get(mapId);
    if (!env?.plasmGroup || ![tx, tz, y].every(Number.isFinite)) return null;
    const k = key(tx, tz);
    if (env.plasmOwner.has(k) || env.lavaKeys?.has(k) || (env.clearance && !env.clearance.has(k))) return null;
    if (env.data.exit && env.data.exit.col === tx && env.data.exit.row === tz) return null;
    const patch = { tiles: new Set([k]), mesh: null, life: ttl, timed: true };
    env.plasm.push(patch); env.plasmOwner.set(k, patch); env.plasmY.set(k, y);
    if (env.grid?.[tz]?.[tx]) env.grid[tz][tx].planarHazard = 'plasm';
    rebuildPlasmMesh(env, patch);
    env.timedPlasm.push(patch);
    return patch;
  }
  function tickTimedPlasm(env, dt) {
    for (let i = env.timedPlasm.length - 1; i >= 0; i--) {
      const patch = env.timedPlasm[i];
      patch.life -= dt;
      if (patch.life > 0 && patch.tiles.size) continue;
      for (const k of patch.tiles) {
        env.plasmOwner.delete(k);
        const [c, r] = fromKey(k);
        if (env.grid?.[r]?.[c]?.planarHazard === 'plasm') delete env.grid[r][c].planarHazard;
      }
      patch.tiles.clear(); rebuildPlasmMesh(env, patch);
      env.timedPlasm.splice(i, 1); env.plasm.splice(env.plasm.indexOf(patch), 1);
    }
  }
  const clearPlasmTile = t => clearPlasmRadius(t?.area, Math.floor(t?.x) + .5, Math.floor(t?.z) + .5, .1);

  function dispose(mapId) {
    const env = envs.get(mapId);
    if (!env) return;
    env.group.parent?.remove(env.group);
    env.group.traverse(obj => { if (obj.isInstancedMesh) obj.dispose?.(); });
    for (const g of env.geometries.values()) g.dispose?.();
    for (const g of env.ownedGeometries) g.dispose?.();
    for (const patch of env.plasm || []) patch.mesh?.geometry?.dispose?.();
    env.plasmTexture?.dispose?.();
    for (const m of env.materials) m.dispose?.();
    envs.delete(mapId);
  }

  const alive = actor => !!actor && actor.health !== 0 && actor.dead !== true && actor.isDead !== true;
  function actorsIn(mapId) {
    const out = deps?.player ? [deps.player] : [];
    for (const c of deps?.hostileObjects || []) if (alive(c) && (c.areaId === mapId || c.zoneId === mapId)) out.push(c);
    return out;
  }
  function updateIcicles(env, dt) {
    const tile = Number(deps.TILE) || 1;
    const actors = actorsIn(env.mapId);
    const near = (a, s, radius) => Math.hypot(a.x / tile - s.x, a.y / tile - s.z) < radius;
    for (const spike of env.icicles) {
      if (spike.phase === 'done') continue;
      if (spike.phase === 'hanging') {
        if (actors.some(a => near(a, spike, ICICLE_TRIGGER_TILES))) { spike.phase = 'falling'; spike.speed = .5; }
        continue;
      }
      spike.speed = Math.min(3.4, spike.speed + dt * 2.3); // Same fall curve as ruin icicles: time to step or dodge out.
      spike.mesh.position.y -= spike.speed * dt;
      if (spike.mesh.position.y - spike.deepest > spike.ground + .06) continue;
      spike.mesh.visible = false; spike.phase = 'done';
      for (const actor of actors) {
        if (!near(actor, spike, ICICLE_HIT_TILES)) continue;
        global.ResourceSystem?.addAffliction?.(actor, 'shatteredStamina', 13);
        global.ResourceSystem?.spendFooting?.(actor, 10, 'falling icicle');
        const fromX = spike.x * tile, fromZ = spike.z * tile;
        const sourceX = actor.x === fromX && actor.y === fromZ ? fromX - 1 : fromX;
        const options = { footingDamageMultiplier: 0, attacker: null };
        if (actor === deps.player) deps.damagePlayer?.(ICICLE_DAMAGE, sourceX, fromZ, 220, options);
        else deps.damageCreature?.(actor, ICICLE_DAMAGE, sourceX, fromZ, 220, options);
      }
    }
  }
  function updateLava(env, now) {
    const player = deps.player, tile = Number(deps.TILE) || 1;
    if (!player || !alive(player) || !env.lavaKeys) return;
    const k = key(Math.floor(player.x / tile), Math.floor(player.y / tile));
    const feet = Number(deps.getPlayerFeetY?.());
    if (!env.lavaKeys.has(k) || (Number.isFinite(feet) && feet > LAVA_CONTACT_HEIGHT)) { env.inLavaFor = 0; return; } // Airborne over the stream: no contact.
    if (now - env.lastBurnAt > LAVA_BURN_INTERVAL_MS) {
      env.lastBurnAt = now;
      global.ResourceSystem?.addAffliction?.(player, 'burningHealth', LAVA_BURN);
      global.PlanarSurfaces?.playLavaSizzle?.();
    }
  }
  function updatePlasm(env, dt) {
    const player = deps.player, tile = Number(deps.TILE) || 1, PS = global.PlanarSurfaces;
    if (!player || !alive(player)) { env.sink = 0; return; }
    const point = { x: player.x / tile, z: player.y / tile };
    const feetNow = Number(deps.getPlayerFeetY?.());
    const fires = global.PersistentGroundFire?.plasmFireSources?.(env.mapId, env.group.parent, player, tile, Number.isFinite(feetNow) ? feetNow : 0); // Same sources as the ruin: lit torch, spreading ground fire, campfires/braziers.
    if (fires) for (const fire of fires) clearPlasmRadius(env.mapId, fire.x, fire.z, fire.radius);
    else if (global.AdventuringTools?.isLit?.()) clearPlasmRadius(env.mapId, point.x, point.z, 1.5); // A lit flame protects its carrier, as in the ruin.
    const patch = env.plasmOwner.get(key(Math.floor(point.x), Math.floor(point.z)));
    const feet = Number(deps.getPlayerFeetY?.());
    const ground = env.plasmY?.get(key(Math.floor(point.x), Math.floor(point.z))) || 0;
    if (!patch || player.climbing || player._freeJump?.phase === 'air' || (Number.isFinite(feet) && feet > ground + PS.PLASM_DEPTH + .08)) { env.sink = 0; return; } // Jumps clear the oil.
    const step = PS.plasmImmersionStep({ point, tiles: patch.tiles, sink: env.sink, dt });
    env.sink = step.sink;
    player.x = step.point.x * tile; player.y = step.point.z * tile; // The pull target is always the patch's own tile centre.
    if (env.sink < 1) return;
    env.sink = 0;
    player.health = 0;
    deps.handlePlayerDeath?.('kanthic-plasm');
  }
  function presentationSink(mapId = deps?.getCurrentArea?.(), bodyHeight = 1.8) {
    const env = envs.get(mapId);
    return env?.sink ? env.sink * bodyHeight : 0; // The body visibly sinks into the oil before the fatal pull completes.
  }

  function update(dt, now = performance.now()) {
    const env = deps && envs.get(deps.getCurrentArea?.());
    if (!env || !(dt > 0)) return;
    if (env.icicles.length) updateIcicles(env, dt);
    if (env.lavaKeys) updateLava(env, now);
    if (env.timedPlasm.length) tickTimedPlasm(env, dt);
    if (env.plasm) updatePlasm(env, dt);
    if (env.lavaMaterial?.uniforms?.uTime) env.lavaMaterial.uniforms.uTime.value = now / 1000; // Same animated water shader as ruin lava.
  }

  const ICE = () => global.PlanarSurfaces?.ICE_PHYSICS || null;
  function movementPhysicsAt(mapId, x, z) {
    const env = envs.get(mapId);
    return env?.iceKeys?.has(key(Math.floor(x), Math.floor(z))) ? ICE() : null;
  }
  function lightSources(mapId = deps?.getCurrentArea?.()) { return envs.get(mapId)?.data?.lights || []; }
  function isHazardTile(mapId, col, row) { const env = envs.get(mapId); return !!(env?.lavaKeys?.has(key(col, row)) || env?.plasmOwner?.has(key(col, row))); }
  function snapshot(mapId = deps?.getCurrentArea?.()) {
    const env = envs.get(mapId);
    return env ? { tradition: env.data.tradition, iceTiles: env.iceKeys?.size || 0, icicles: env.icicles.length,
      fallenIcicles: env.icicles.filter(s => s.phase === 'done').length, lavaTiles: env.lavaKeys?.size || 0, plasmTiles: env.plasmOwner?.size || 0, sink: env.sink || 0,
      lights: env.data.lights.length, stats: env.data.stats } : null;
  }

  global.MinePlanarEnvironment = Object.freeze({
    plan, hazardKeys, maxJumpableGapTiles, baseJumpReachTiles, reachableWithJumps, hazardKeepsFloorTraversable,
    init, build, dispose, update, movementPhysicsAt, lightSources, isHazardTile, snapshot, presentationSink, clearPlasmRadius, clearPlasmTile, groundYAt, addTimedPlasm,
  });
})(window);
