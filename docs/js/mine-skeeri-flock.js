// Planebent Town Mine Skeeri flocks (floors 61..90).
//
// The generator half (plan) runs once per floor visit inside
// TownMine.synthesizeFloorMapData: it precomputes per-tile flight clearance
// (carved floor height + local roof height from the real sculpted mesh), picks
// several spread-out cavern regions for the flock, validates every bird's
// hover point and its clear line to its region centre, and assigns one of
// exactly three genotype identities to each bird.
//
// The runtime half (createAdapter/build) turns that precomputed clearance into
// the cave adapter SkeeriRuins' shared flight engine needs (ground height,
// local roof, solid rock boundaries, straight flight-segment test, safe
// recovery point, accessible corpse landing) and mounts the flock session via
// SkeeriRuins.mountFlock. No ground navigation: SkeeriRuins owns all movement.
(function (global) {
  'use strict';
  if (global.MineSkeeriFlock) return;

  const POPULATION = Object.freeze({ tothal: [9, 15], hronal: [12, 18], kanthic: [15, 21] }); // 61-70, 71-80, 81-90.
  const NATURAL = 'natural'; // Non-planebent cave Skeeri (floors 11..60): one genotype per floor, a nest, no glowing eyes.
  const GENOTYPE_COUNT = 3; // Exactly three palettes per mine floor; the ruin keeps its single-genotype rule.
  const BIRDS_PER_REGION = 5; // Flocks spread across several cavern regions rather than one ball.
  const EXIT_CLEAR_TILES = 9; // No roost near the arrival tile: the player gets a moment before the first dive.
  const REGION_SPACING_TILES = 8; // Minimum distance between region centres.
  const REGION_RADIUS_TILES = 3.2; // Birds of one region roost within this radius of its centre.
  const MIN_HEADROOM = 1.55; // Roof minus floor needed for a roost tile (hover point + body + margin).
  const ROOF_MARGIN = .12; // Bodies never touch the sculpted roof.
  const HOVER_ABOVE_GROUND = 1.45; // Preferred roost hover height above the carved floor.
  const BODY = Object.freeze({ half: .19, height: .25 }); // SkeeriRuins small-bird sweep volume (lineClear: max(.18,.65*.29), max(.25,half*.8)).

  const key = (c, r) => `${c},${r}`;
  const shuffle = (list, rng) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list; };

  function populationRange(floorNumber) {
    const tradition = global.UndergroundEnvironment?.mineTraditionForFloor?.(floorNumber) || null;
    return tradition ? { tradition, range: POPULATION[tradition] } : null;
  }

  // Per-tile [groundY, roofY] from the real carve. Computed once per visit.
  function computeClearance(floor, mesh) {
    const gen = global.CavernGenerator;
    const clearance = new Map();
    for (const [c, r] of floor) {
      const ground = Number(gen?.floorHeightAt?.(mesh, c + .5, r + .5)) || 0;
      const roofRaw = Number(gen?.roofHeightAt?.(mesh, c + .5, r + .5, Math.max(1, ground + .4)));
      const roof = Number.isFinite(roofRaw) ? roofRaw : ground + 2.2; // A missing roof hit falls back to the base cave height, never open sky.
      clearance.set(key(c, r), [+ground.toFixed(3), +roof.toFixed(3)]);
    }
    return clearance;
  }

  // The adapter is the only collision authority a mine Skeeri uses.
  function createAdapter(clearance) {
    const cell = (x, z) => clearance.get(key(Math.floor(x), Math.floor(z))) || null;
    const groundY = (x, z) => { const t = cell(x, z); return t ? t[0] : null; };
    const roofY = (x, z) => { const t = cell(x, z); return t ? t[1] : null; };
    // Body box [y, y+2h] around (x,z)±half must lie in carved floor columns, above ground and under the roof.
    function bodyFits(x, y, z, half, height) {
      let floorMax = -Infinity, roofMin = Infinity;
      for (const [ox, oz] of [[-half, -half], [half, -half], [-half, half], [half, half], [0, 0]]) {
        const t = cell(x + ox, z + oz);
        if (!t) return false; // Solid rock boundary: a winding passage wall.
        if (t[0] > floorMax) floorMax = t[0];
        if (t[1] < roofMin) roofMin = t[1];
      }
      const bottom = y - height, top = y + height; // flightClear receives the body centre.
      return bottom >= floorMax - .02 && top <= roofMin - ROOF_MARGIN;
    }
    function flightClear(ax, ay, az, bx, by, bz, half = BODY.half, height = BODY.height) {
      if (![ax, ay, az, bx, by, bz, half, height].every(Number.isFinite)) return false;
      const dx = bx - ax, dy = by - ay, dz = bz - az;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz, dy) / Math.min(.25, half)));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        if (!bodyFits(ax + dx * t, ay + dy * t, az + dz * t, half, height)) return false;
      }
      return true;
    }
    // Cap a flight point's feet height under the local roof (orbit legs in low passages).
    function clampFlightY(x, z, y) {
      const t = cell(x, z);
      if (!t) return y;
      return Math.max(t[0] + .2, Math.min(y, t[1] - ROOF_MARGIN - BODY.height * 2 - .05));
    }
    // Nearest carved tile (outward ring search) with room for a hover point.
    function safeRecovery(x, z) {
      const c0 = Math.floor(x), r0 = Math.floor(z);
      for (let ring = 0; ring <= 12; ring++) {
        let best = null, bestD = Infinity;
        for (let dc = -ring; dc <= ring; dc++) for (let dr = -ring; dr <= ring; dr++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== ring) continue;
          const t = clearance.get(key(c0 + dc, r0 + dr));
          if (!t || t[1] - t[0] < MIN_HEADROOM) continue;
          const d = Math.hypot(dc, dr);
          if (d < bestD) { bestD = d; best = { x: c0 + dc + .5, z: r0 + dr + .5, y: +Math.min(t[0] + HOVER_ABOVE_GROUND, t[1] - .75).toFixed(3) }; }
        }
        if (best) return best;
      }
      return null;
    }
    // A downed bird lands on the carved floor under it, or the nearest carved floor tile.
    function landingY(x, z) {
      const g = groundY(x, z);
      if (Number.isFinite(g)) return g;
      const rescue = safeRecovery(x, z);
      return rescue ? groundY(rescue.x, rescue.z) : null;
    }
    return Object.freeze({ groundY, roofY, flightClear, clampFlightY, safeRecovery, landingY, bodyFits });
  }

  // Options: count (exact flock size, else the planebent band range), tradition ('natural' for
  // non-planebent floors), genotypes (3 planebent / 1 natural), nest (natural floors only).
  function plan({ floorNumber, floor, safeFloor, reserved = new Set(), exit, mesh, rng = Math.random, seed = 0, count = null, tradition = null, genotypes = null, nest = false }) {
    const band = populationRange(floorNumber);
    const family = tradition || band?.tradition || null;
    if (!family || !Array.isArray(floor) || !floor.length) return null;
    const natural = family === NATURAL;
    const genotypeCount = Math.max(1, Math.min(GENOTYPE_COUNT, Number(genotypes) || (natural ? 1 : GENOTYPE_COUNT)));
    const clearance = computeClearance(floor, mesh);
    const adapter = createAdapter(clearance);
    const [lo, hi] = band?.range || [count || 0, count || 0];
    const target = Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : lo + Math.floor(rng() * (hi - lo + 1));
    if (!target) return null;
    const [ex, ez] = Array.isArray(exit) ? exit : [Infinity, Infinity];
    const roomy = (Array.isArray(safeFloor) && safeFloor.length ? safeFloor : floor).filter(([c, r]) => {
      const t = clearance.get(key(c, r));
      return t && t[1] - t[0] >= MIN_HEADROOM && !reserved.has(key(c, r));
    });
    // Small caves may have no roomy tile EXIT_CLEAR_TILES away: keep the far part of the cave instead.
    const farthest = roomy.reduce((m, [c, r]) => Math.max(m, Math.hypot(c - ex, r - ez)), 0);
    const exitClear = Math.min(EXIT_CLEAR_TILES, farthest * .6);
    const pool = roomy.filter(([c, r]) => Math.hypot(c - ex, r - ez) >= exitClear);
    const hover = (c, r) => { const t = clearance.get(key(c, r)); return +Math.min(t[0] + HOVER_ABOVE_GROUND, t[1] - ROOF_MARGIN - BODY.height * 2 - .05).toFixed(3); };
    const centre = (c, r) => ({ x: c + .5, z: r + .5, y: hover(c, r) });
    const lineClear = (a, b) => adapter.flightClear(a.x, a.y + BODY.height, a.z, b.x, b.y + BODY.height, b.z);

    // Regions: farthest-point sampling over the roomy pool, starting from a random roomy tile.
    const regionCount = Math.max(target >= 4 ? 2 : 1, Math.ceil(target / BIRDS_PER_REGION));
    const candidates = shuffle(pool.slice(), rng);
    const regions = [];
    if (candidates.length) regions.push(candidates[0]);
    while (regions.length < regionCount) {
      let best = null, bestD = -1;
      for (const [c, r] of candidates) {
        const d = Math.min(...regions.map(([rc, rr]) => Math.hypot(c - rc, r - rr)));
        if (d > bestD) { bestD = d; best = [c, r]; }
      }
      if (!best || bestD < REGION_SPACING_TILES) break; // Small caves keep fewer, still separate, regions.
      regions.push(best);
    }

    // Birds: round-robin over regions, each on a validated nearby tile with a clear line to its centre.
    const used = new Set(), birds = [];
    let rejected = 0;
    const regionTiles = regions.map(([rc, rr]) => shuffle(pool.filter(([c, r]) => Math.hypot(c - rc, r - rr) <= REGION_RADIUS_TILES), rng));
    for (let pass = 0; birds.length < target && pass < 8; pass++) {
      let placed = false;
      for (let ri = 0; ri < regions.length && birds.length < target; ri++) {
        const home = centre(...regions[ri]);
        const tiles = regionTiles[ri];
        while (tiles.length) {
          const [c, r] = tiles.pop();
          if (used.has(key(c, r))) continue;
          const spot = centre(c, r);
          if (!adapter.bodyFits(spot.x, spot.y + BODY.height, spot.z, BODY.half, BODY.height) || !lineClear(spot, home)) { rejected++; continue; }
          used.add(key(c, r));
          birds.push({ col: c, row: r, x: spot.x, z: spot.z, y: spot.y, region: ri });
          placed = true;
          break;
        }
      }
      if (!placed) break;
    }
    // Planebent: exactly three genotypes, each present at least once with three birds. Natural: one per floor.
    const genotypeOrder = shuffle(birds.map((_, i) => i % genotypeCount), rng);
    birds.forEach((bird, i) => { bird.genotype = genotypeOrder[i]; bird.slot = i; });
    const genotypeSeed = `${seed}:${floorNumber}:${Math.floor(rng() * 0x7fffffff)}`;
    // Natural floors keep one nest of the floor's genotype, on carved ground under the first region,
    // like a den without its mother. Planebent floors never get a nest (planebent babies are ruin-only).
    let nestSite = null;
    if (nest && natural && regions.length) {
      const [rc, rr] = regions[0];
      const options = pool.filter(([c, r]) => Math.hypot(c - rc, r - rr) <= REGION_RADIUS_TILES + 2 && !used.has(key(c, r)))
        .sort((a, b) => Math.hypot(a[0] - rc, a[1] - rr) - Math.hypot(b[0] - rc, b[1] - rr));
      const [nc, nr] = options[0] || regions[0];
      nestSite = { col: nc, row: nr, x: nc + .5, z: nr + .5, y: clearance.get(key(nc, nr))?.[0] || 0, babies: 1 + Math.floor(rng() * 3) };
    }
    return {
      tradition: family, floor: floorNumber, target, population: [lo, hi],
      genotypeSeed, genotypes: genotypeCount, nest: nestSite,
      regions: regions.map(([c, r], i) => ({ index: i, ...centre(c, r) })),
      birds, clearance,
      stats: { pool: pool.length, rejected, regions: regions.length, placed: birds.length },
    };
  }

  // ── Runtime ───────────────────────────────────────────────────────────────
  const live = new Map(); // mapId -> SkeeriRuins flock session

  function build({ mapId, scene, mapData, getPlayerY, onSpawned }) {
    const flock = mapData?.skeeriFlock;
    if (!flock?.birds?.length || !flock.clearance || !global.SkeeriRuins?.mountFlock) return null;
    dispose(mapId);
    global.SkeeriRuins.prewarm?.()?.catch?.(() => {}); // Shared rig artwork starts loading on floor build; spawning waits for area activation.
    const adapter = createAdapter(flock.clearance);
    const palettes = global.SkeeriRuins.flockPalettes(flock.tradition, flock.genotypeSeed, flock.genotypes || GENOTYPE_COUNT);
    const nestRuntime = flock.nest ? createNest({ mapId, scene, flock, palette: palettes[0], getPlayerY }) : null;
    const session = global.SkeeriRuins.mountFlock({
      mapId, scene, seed: hashSeed(flock.genotypeSeed), theme: flock.tradition, palettes,
      tier: Math.max(0, Math.floor(((Number(mapData.mineFloor) || 11) - 11) / 10)),
      birds: flock.birds, adapter, getPlayerY, onSpawned, onTick: nestRuntime?.tick || null,
    });
    if (!session) { nestRuntime?.dispose(); return null; }
    if (nestRuntime) { const base = session.dispose; session.dispose = () => { nestRuntime.dispose(); base.call(session); }; session.mineNest = nestRuntime; } // SkeeriRuins sessions own .nest.
    live.set(mapId, session);
    return session;
  }
  // ── Natural floor nest: real Skeeri baby rigs on the shared nest furniture, collected
  // through DenNestSystem's hold-to-take controller (registerExternalNest). ──
  function createNest({ mapId, scene, flock, palette, getPlayerY }) {
    const THREE = global.THREE, site = flock.nest;
    if (!THREE || !scene || !site) return null;
    const livestock = global.SkeeriLivestockRegistration;
    const group = new THREE.Group();
    group.name = 'mine-skeeri-nest-' + mapId;
    scene.add(group);
    const furniture = global.ProceduralFurniture?.buildFurnitureGroup?.('nest', 0x756044) || null;
    const nestMesh = furniture || new THREE.Mesh(new THREE.CylinderGeometry(.55, .45, .16, 10), new THREE.MeshBasicMaterial({ color: 0x756044 }));
    nestMesh.name = 'mine-skeeri-nest';
    nestMesh.position.set(site.x, site.y + (furniture ? 0 : .08), site.z);
    nestMesh.scale.setScalar(.67);
    group.add(nestMesh);
    const seed = hashSeed(flock.genotypeSeed + ':nest');
    const pickup = { seed, roomId: mapId + ':' + site.col + ',' + site.row, count: site.babies, theme: NATURAL, palette, areaId: mapId };
    const unit = () => Number(global.Combat?.deps?.TILE) || 55;
    const available = () => {
      if (global.GridTileAccessors?.getCurrentArea?.() && global.GridTileAccessors.getCurrentArea() !== mapId) return false;
      const p = global.Combat?.deps?.player;
      if (!p || p.climbing || p._freeJump?.phase === 'air') return false;
      return Math.hypot(p.x / unit() - site.x, p.y / unit() - site.z) <= 1.7;
    };
    const record = { disposed: false, anim: [], elapsed: 0 };
    const nest = {
      x: site.x, z: site.z, worldX: site.x, worldZ: site.z, areaId: mapId, id: 'mine-skeeri-nest:' + mapId, palette,
      babies: site.babies, loaded: 0, nest: nestMesh, mesh: nestMesh, records: [], remaining: livestock?.remainingBabies?.(pickup) ?? site.babies,
      liveBirth: true, itemKey: livestock?.BABY_ITEM || 'fertileSkeeriEgg', speciesKey: 'skeeri', available,
      acquire: next => available() && nest.remaining === next + 1 && livestock?.collectNestBaby?.({ ...pickup, expectedRemaining: next + 1 })?.ok === true,
      onCollected: () => { global.SkeeriRuins?.alertFlock?.(mapId); }, // The floor's brood defends its young, like a den.
      removeContent: baby => {
        baby.disposed = true;
        const i = record.anim.indexOf(baby); if (i >= 0) record.anim.splice(i, 1);
        baby.rig?.dispose?.();
        nest.loaded = nest.records.length;
      },
    };
    const unregister = global.DenNestSystem?.registerExternalNest?.(nest) || null;
    const camera = () => global.Combat?.deps?.getActiveCamera?.() || null;
    const offsets = [[0, -.10], [-.22, .10], [.22, .10]];
    for (let i = 0; i < nest.remaining; i++) {
      const identity = mapId + ':nest-baby:' + i;
      Promise.resolve(global.SkeeriRuins?.createRig?.({ skeeriPalette: palette })).then(rig => {
        if (!rig?.root) return;
        if (record.disposed) { rig.dispose?.(); return; }
        rig.root.scale.setScalar(.27 + (hashSeed(identity) % 4) * .025);
        rig.root.scale.y *= Number(global.BARN_INCUBATOR_CONFIG?.visuals?.sleepScaleY) || .5;
        rig.root.position.set(site.x + offsets[i][0], site.y + .14, site.z + offsets[i][1]);
        rig.root.rotation.y = (hashSeed(identity + ':yaw') % 5 - 2) * .2;
        group.add(rig.root);
        const plane = rig.perched, canvas = plane?.material?.map?.image;
        if (plane && canvas) { plane.userData.nestContentAlphaCanvas = canvas; plane.userData.nestContentAlphaMirrorX = false; }
        const baby = { id: identity, type: 'baby', kind: 'skeeri', buildStage: 'ready', rig, root: rig.root, hitPlanes: plane && canvas ? [plane] : [],
          alphaReady: !!(plane && canvas), baseY: rig.root.position.y, baseYaw: rig.root.rotation.y, phase: (hashSeed(identity + ':phase') % 628) / 100 };
        nest.records.push(baby); record.anim.push(baby); nest.loaded++;
        const cam = camera(); if (cam?.getWorldPosition) rig.update?.(cam, 'hatchling', record.elapsed);
      }).catch(error => global.__farmLog?.('[mine-skeeri] nest baby rig: ' + error.message, 'warn'));
    }
    return {
      nest, site,
      tick(dt) {
        if (record.disposed || !record.anim.length) return;
        record.elapsed += Math.min(.05, Math.max(0, Number(dt) || 0));
        const cam = camera();
        for (const baby of record.anim) {
          baby.root.position.y = baby.baseY + .016 * Math.sin(record.elapsed * 2.4 + baby.phase);
          baby.root.rotation.y = baby.baseYaw + .09 * Math.sin(record.elapsed * 1.1 + baby.phase);
          if (cam?.getWorldPosition) baby.rig.update?.(cam, 'hatchling', record.elapsed);
        }
      },
      dispose() {
        if (record.disposed) return;
        record.disposed = true;
        unregister?.();
        for (const baby of nest.records) baby.rig?.dispose?.();
        group.parent?.remove(group);
        if (!furniture) { nestMesh.geometry?.dispose?.(); nestMesh.material?.dispose?.(); }
      },
    };
  }
  function hashSeed(str) { let h = 2166136261; for (const ch of String(str)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h; }
  function dispose(mapId) {
    const session = live.get(mapId);
    if (!session) return;
    live.delete(mapId);
    session.dispose?.();
  }

  global.MineSkeeriFlock = Object.freeze({ POPULATION, GENOTYPE_COUNT, NATURAL, BODY, populationRange, computeClearance, createAdapter, plan, build, dispose,
    active: mapId => live.get(mapId) || null });
})(typeof window !== 'undefined' ? window : globalThis);
