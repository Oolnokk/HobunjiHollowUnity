// NPC-tended farmland. A Map Editor "farm plot" (Tilled / Trench strokes grouped in the side panel, saved as
// `farmPlots` on an exterior map) with a worker lineup assigned is no longer plain painted terrain: its tiles start
// as grass and the lineup's NPCs keep them up on their own, during the plot's farming hours:
//
//   till plot   tillers keep it tilled (hoe) → seeders sow the plot's crop on tilled soil → harvesters pick ready crops
//   dig plot    diggers keep it dug (the player's dig animation); rain fills the dug tiles and the water stays
//
// Every lineup is ordered: the first NPC who is free does the work, the rest are backups for when that NPC is following
// you, out on a date with you, or married to you. A plot with no worker is left alone and stays ordinary painted tiles.
//
// Only tiles inside a plot are simulated, and they are drawn as small overlay meshes in the area's own scene (a flat
// patch, a pit, a crop) rather than by editing the merged town/zone ground, so a busy field costs a handful of meshes.
// Family plots and chores have no shift hours: each worker spends work points from household meals (hired Taku'a spends prepaid wages)
// from js/work-budget.js and goes back to their own schedule as soon as they can't afford another job.
//
// Movement is the ordinary schedule: a NpcScheduling target override hands a lineup NPC the next job as a target at the
// work tile, and the walker plays the player's own hoe / dig animation there (js/tool-activity-stages.js).
(() => {
  'use strict';
  if (window.NpcFarmPlots) return;

  const TICK_MS = 500;
  const JOB_SECONDS = { till: 4, seed: 2.5, harvest: 2.5, dig: 5 };
  const JOB_LABEL = { till: 'tilling the soil', seed: 'sowing seeds', harvest: 'harvesting', dig: 'digging a trench' };
  const IDLE_TILLED_DAYS = 2; // Bare tilled soil gets overgrown if no one sows it.
  const SILT_CHANCE = 0.35; // Chance a rained-on dug tile silts back in (so diggers have upkeep, like the player's trenches).
  const DEFAULT_HOURS = [8, 16];

  let deps = null;
  let timer = 0;
  const plotsById = new Map(); // plot id → normalized plot
  const managedKeys = new Map(); // "mapIdOrArea:c,r" → plot id (only plots with a worker lineup)
  let states = {}; // plot id → { "c,r": { tilled, dug, crop, age, ready, water, idle } }
  const claims = new Map(); // npcId → { plotId, key, job, standC, standR, workedS, ageS, area }
  const claimedKeys = new Set(); // "plotId:c,r"
  const workerIds = new Set(); // Every NPC named in a managed plot's lineups; everyone else skips job lookup entirely.
  const visuals = new Map(); // area → { group, tiles: Map(key → { objects[], sig }) }
  let rainedToday = false;
  let saveTimer = 0;
  const debug = { jobsDone: 0, lastJob: null };

  const num = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const keyOf = (c, r) => `${c},${r}`;
  const area = id => deps?.normalizeNpcArea?.(id) || id;

  // Names the slow step of the 500 ms tick in a Pixel Probe report (it showed up as ~100 ms callbacks with no detail).
  function timed(step, run) {
    const profiler = window.PerfProfiler;
    if (!profiler) return run();
    const start = performance.now();
    try { return run(); }
    finally { profiler.record('npc farm plots: ' + step, performance.now() - start); }
  }

  // ── Registration ──────────────────────────────────────────────────────
  function init(injected) {
    deps = injected || {};
    for (const plot of plotsById.values()) plot.area = area(plot.mapId); // Maps can register before the area names are known.
    // Town farmwork is a world-level override. Family work must run *inside* RomanceSystem /
    // RomanceFamily's own overrides, otherwise it preempts sleep, town visits and child vat duties.
    window.NpcScheduling?.registerTargetOverride?.('farm-plots', rec => targetFor(rec));
    if (!timer) timer = setInterval(() => { try { timed('whole tick', tick); } catch (error) { console.warn('[NpcFarmPlots] tick failed', error); } }, TICK_MS);
    return api;
  }

  function rebuildWorkers() {
    workerIds.clear();
    for (const p of plotsById.values()) if (p.managed) for (const role of ['tillers', 'seeders', 'harvesters', 'diggers']) for (const id of p[role]) workerIds.add(id);
  }
  function lineupOf(plot, role) { return Array.isArray(plot[role]) ? plot[role].filter(Boolean) : []; }

  // Called when an exterior map loads. Replaces that map's plots (a map reload must not duplicate them).
  function registerMap(mapId, rawPlots) {
    // A workspace/map reload must not retain jobs, claims, or overlay meshes from the old map.
    const staleIds = new Set([...plotsById.values()].filter(plot => plot.mapId === mapId).map(plot => plot.id));
    for (const [npcId, claim] of [...claims]) if (staleIds.has(claim.plotId)) releaseClaim(npcId);
    for (const [id, plot] of [...plotsById]) if (plot.mapId === mapId) plotsById.delete(id);
    for (const v of visuals.values()) for (const key of [...v.tiles.keys()]) {
      if (staleIds.has(key.split(':')[0])) disposeTile(v, key);
    }
    syncedVersion = 0;
    for (const key of [...managedKeys.keys()]) if (key.startsWith(`${mapId}:`)) managedKeys.delete(key);
    for (const raw of Array.isArray(rawPlots) ? rawPlots : []) {
      if (!raw?.id || !Array.isArray(raw.tiles) || !raw.tiles.length) continue;
      const kind = raw.kind === 'dig' ? 'dig' : 'till';
      const plot = {
        id: String(raw.id), mapId, area: area(mapId), kind, label: raw.label || raw.id, crop: raw.crop || '',
        tillers: lineupOf(raw, 'tillers'), seeders: lineupOf(raw, 'seeders'), harvesters: lineupOf(raw, 'harvesters'), diggers: lineupOf(raw, 'diggers'),
        startWorked: raw.startWorked !== false, // Show the plot as painted (tilled / dug) until upkeep lapses; false starts it bare.
        hours: Array.isArray(raw.hours) && raw.hours.length === 2 ? [num(raw.hours[0], DEFAULT_HOURS[0]), num(raw.hours[1], DEFAULT_HOURS[1])] : DEFAULT_HOURS.slice(),
        tiles: raw.tiles.map(t => ({ c: Math.floor(num(t[0], 0)), r: Math.floor(num(t[1], 0)) })),
      };
      plot.managed = kind === 'till' ? !!(plot.tillers.length || plot.seeders.length || plot.harvesters.length) : plot.diggers.length > 0;
      plotsById.set(plot.id, plot);
      if (plot.managed) for (const t of plot.tiles) managedKeys.set(`${mapId}:${keyOf(t.c, t.r)}`, plot.id);
    }
    rebuildWorkers();
  }

  // The player's own farm: plots drawn in the farm editor (js/farm-plot-editor.js) and worked by family — the spouse and
  // children. These act on the live farm grid (real tilled soil, trenches and crops, with the real water sim), so nothing
  // is drawn or simulated here; seeds come out of Farm Storage.
  function registerFarmPlots(rawPlots) {
    const staleIds = new Set([...plotsById.values()].filter(plot => plot.grid).map(plot => plot.id));
    for (const [npcId, claim] of [...claims]) if (staleIds.has(claim.plotId)) releaseClaim(npcId);
    for (const [id, plot] of [...plotsById]) if (plot.grid) plotsById.delete(id);
    for (const raw of Array.isArray(rawPlots) ? rawPlots : []) {
      if (!raw?.id || !Array.isArray(raw.tiles) || !raw.tiles.length) continue;
      const kind = raw.kind === 'dig' ? 'dig' : 'till';
      const workers = lineupOf(raw, 'workers');
      const plot = {
        id: String(raw.id), mapId: 'farm', area: 'farm', grid: true, family: true, kind, label: raw.label || raw.id, crop: raw.crop || '',
        tillers: kind === 'till' ? workers : [], seeders: kind === 'till' ? workers : [], harvesters: kind === 'till' ? workers : [], diggers: kind === 'dig' ? workers : [], // Family workers harvest into shared, quality-aware Farm Storage.
        startWorked: false,
        hours: Array.isArray(raw.hours) && raw.hours.length === 2 ? [num(raw.hours[0], DEFAULT_HOURS[0]), num(raw.hours[1], 17)] : [8, 17],
        tiles: raw.tiles.map(t => ({ c: Math.floor(num(t[0], 0)), r: Math.floor(num(t[1], 0)) })),
        seedBlocks: kind === 'till' && Array.isArray(raw.seedBlocks) ? raw.seedBlocks.map(b => ({
          id: b.id, seeds: Array.isArray(b.seeds) ? b.seeds.filter(Boolean) : [],
          tiles: Array.isArray(b.tiles) ? b.tiles.map(t => ({ c: Math.floor(num(t[0], 0)), r: Math.floor(num(t[1], 0)) })) : [],
        })) : [], // A tile's seed priority overrides only that tile, not the rest of its field.
      };
      plot.managed = workers.length > 0;
      plotsById.set(plot.id, plot);
    }
    rebuildWorkers();
  }

  // The map loaders ask this so a managed plot's tiles start as plain grass instead of tilled / trench.
  function isManagedTile(mapId, c, r) { return managedKeys.has(`${mapId}:${keyOf(c, r)}`); }

  // ── Who is free to work ───────────────────────────────────────────────
  // A lineup NPC is skipped while they are following you (companion), on a date with you, or married to you.
  function unavailable(npcId, plot) {
    const resident = window.FarmAccess?.otherHouseholdNpc?.(npcId);
    if (plot?.family && resident) return true; // Never charge another household's workers to the active member.
    const paid = resident?.household?.lastInactiveTask;
    if (!plot?.family && paid?.worker === npcId && paid.stamp === currentWorkStamp()) return true; // A paid family duty outranks a previous town field claim.
    if (window.RomanceSystem?.isOnDateWith?.(npcId)) return true;
    if (!plot?.family && window.RomanceSystem?.getSpouse?.()?.npcId === npcId) {
      // Only the spouse's scheduled town visit may operate their previous town field. The
      // farmhouse, bed, pregnancy, and date retain priority at every other time.
      if (!window.RomanceSystem?.spouseTownVisitNow?.(npcId)) return true;
    }
    if (window.NpcFollowing?.isCompanion?.(npcId)) return true;
    if (plot?.family && window.FamilyAgenda?.busy?.(npcId)) return true; // Household meals and weekly events come before farmwork.
    if (plot?.family && window.RomanceFamily?.isFamilyWorkUnavailable?.(npcId)) return true; // Held or following young children cannot execute claims.
    if (plot?.family && window.RomanceFamily?.isAssignedToVat?.(npcId)) return true; // Vat work takes priority over a farm-plot claim.
    if (plot?.family && window.RomanceSystem?.activeSpouseOuting?.()?.npcId === npcId) return true; // Release live farm claims while the spouse accompanies a player-accepted outing.
    if (plot?.family && window.RomanceSystem?.getSpouse?.()?.npcId === npcId && window.RomanceFamily?.spouseHoldingEgg?.()) return true; // Egg care in bed also suspends in-flight fieldwork.
    return false;
  }
  const ROLE_JOB = { tillers: 'till', seeders: 'seed', harvesters: 'harvest', diggers: 'dig' };
  const JOB_ROLE = Object.fromEntries(Object.entries(ROLE_JOB).map(([role, job]) => [job, role])); // Reverse lookup for paid crop presentations.
  const budget = () => window.WorkBudget;
  const affordable = (id, job) => budget()?.canAfford?.(id, job) !== false;
  function activeWorker(plot, role) {
    if (plot.family && !activePlotGrant(ROLE_JOB[role])) return null;
    return lineupOf(plot, role).find(id => !unavailable(id, plot) && (!plot.family || (!familyClaims.has(id) && affordable(id, ROLE_JOB[role])))) || null; // A backup covers a primary worker who is busy or out of points.
  }
  function inHours(plot) {
    if (plot.family) return familyWorkDay(); // Family work ends when points do, not on a timetable.
    const hour = num(window.CalendarSystem?.getHour?.(), 12);
    const [from, to] = plot.hours;
    return from <= to ? hour >= from && hour < to : hour >= from || hour < to;
  }

  // ── Tile state ────────────────────────────────────────────────────────
  function stateOf(plot, c, r, create = false) {
    let plotState = states[plot.id];
    if (!plotState) {
      if (!create && !plot.startWorked) return null;
      plotState = states[plot.id] = {};
      if (plot.startWorked) for (const t of plot.tiles) plotState[keyOf(t.c, t.r)] = plot.kind === 'dig' ? { dug: true } : { tilled: true }; // As authored in the Map Editor.
    }
    const key = keyOf(c, r);
    if (!plotState[key] && create) plotState[key] = {};
    return plotState[key] || null;
  }
  const tileOf = (plot, c, r) => plot.grid ? (deps?.farmTileInfo?.(c, r) || { blocked: true }) : (stateOf(plot, c, r) || {});

  function cropDef(crop) { return deps?.cropData?.[crop] || null; }

  // ── Job picking ───────────────────────────────────────────────────────
  function seedForTile(plot, c, r, storage = deps?.farmSeedStock?.()) {
    const block = plot.seedBlocks?.find(b => b.tiles.some(t => t.c === c && t.r === r));
    const options = block ? block.seeds : (plot.crop ? [plot.crop] : []);
    return options.find(crop => {
      const key = deps?.cropData?.[crop]?.seedKey;
      return storage && key ? (Number(storage[key]) || 0) > 0 : !!deps?.seedAvailable?.(crop);
    }) || null; // Ordered fallback uses Farm Storage, never the worker's bag.
  }
  function jobsFor(plot, npcId, workerFor = activeWorker, stock = null) {
    const jobs = []; // { c, r, job }
    if (plot.grid) {
      if (plot.kind === 'dig') {
        if (workerFor(plot, 'diggers') !== npcId) return jobs;
        for (const t of plot.tiles) { const i = tileOf(plot, t.c, t.r); if (i.canDig && !i.dug) jobs.push({ c: t.c, r: t.r, job: 'dig' }); }
        return jobs;
      }
      const tiller = workerFor(plot, 'tillers') === npcId;
      const seeder = workerFor(plot, 'seeders') === npcId;
      const harvester = workerFor(plot, 'harvesters') === npcId;
      const seedStock = seeder ? stock || deps?.farmSeedStock?.() : null; // One storage read per job scan, not per tile/crop.
      for (const t of plot.tiles) {
        const i = tileOf(plot, t.c, t.r);
        const crop = seeder && i.tilled && !i.crop ? seedForTile(plot, t.c, t.r, seedStock) : null;
        if (harvester && i.crop && i.ready) jobs.push({ c: t.c, r: t.r, job: 'harvest', crop: i.crop });
        else if (crop) jobs.push({ c: t.c, r: t.r, job: 'seed', crop });
        else if (tiller && i.canTill) jobs.push({ c: t.c, r: t.r, job: 'till' });
      }
      return jobs;
    }
    if (plot.kind === 'dig') {
      if (workerFor(plot, 'diggers') !== npcId) return jobs;
      for (const t of plot.tiles) if (!tileOf(plot, t.c, t.r).dug) jobs.push({ c: t.c, r: t.r, job: 'dig' });
      return jobs;
    }
    const harvester = workerFor(plot, 'harvesters') === npcId;
    const seeder = plot.crop && cropDef(plot.crop) && workerFor(plot, 'seeders') === npcId;
    const tiller = workerFor(plot, 'tillers') === npcId;
    for (const t of plot.tiles) {
      const s = tileOf(plot, t.c, t.r);
      if (harvester && s.tilled && s.crop && s.ready) jobs.push({ c: t.c, r: t.r, job: 'harvest' });
      else if (seeder && s.tilled && !s.crop) jobs.push({ c: t.c, r: t.r, job: 'seed' });
      else if (tiller && !s.tilled) jobs.push({ c: t.c, r: t.r, job: 'till' });
    }
    return jobs;
  }

  const JOB_PRIORITY = { harvest: 0, seed: 1, till: 2, dig: 0 };
  const familyClaims = new Map(); // One additional chore claim per worker, shared by the existing scheduler tick.
  const choreOwners = new Map(); // Stable resource/station key -> worker id; prevents simultaneous collection.
  const choreCache = new Map(); // Per-worker job scan cached for half a second.
  const CHORE_PRIORITY = { livestockCollect: 0, livestockFeed: 1, livestockPet: 2, processingCollect: 0, processingLoad: 1 };
  function releaseFamilyClaim(id) {
    const claim = familyClaims.get(id);
    if (claim && choreOwners.get(claim.key) === id) choreOwners.delete(claim.key);
    familyClaims.delete(id);
  }
  function invalidateFamilyChores() { familyClaims.clear(); choreOwners.clear(); choreCache.clear(); }
  function familyChoreAssignments(id) {
    const config = window.RomanceFamily?.familyChores?.();
    if (!config) return null;
    const livestock = config.livestock === id;
    const processing = Object.entries(config.processing || {}).filter(([, assignment]) => assignment?.workerId === id);
    return (livestock || processing.length) && (window.RomanceFamily?.usefulnessInfo?.(id) || budget()?.isHired?.(id)) ? { livestock, processing } : null;
  }
  function familyChoreJobs(id, assignments) {
    const now = Date.now(), cached = choreCache.get(id);
    if (cached && now - cached.at < TICK_MS) return cached.jobs;
    const jobs = assignments.livestock ? (window.FarmAnimals?.familyJobs?.() || []) : [];
    for (const [stationId, assignment] of assignments.processing) {
      const job = window.FarmProduction?.familyJob?.(stationId, assignment.inputs || assignment.inputKey);
      if (job) jobs.push(job);
    }
    choreCache.set(id, { at: now, jobs });
    return jobs;
  }
  function familyWorkDay() { return budget()?.inWorkDay?.() ?? (hour => hour >= 7 && hour < 20)(num(window.CalendarSystem?.getHour?.(), 12)); }
  function familyChoreTarget(rec, walker) {
    const id = rec.id, assignments = familyChoreAssignments(id);
    if (!assignments || !familyWorkDay() || walker?._doorstepVisitor || unavailable(id, { family: true })) { releaseFamilyClaim(id); return null; }
    const jobs = familyChoreJobs(id, assignments).filter(job => affordable(id, job.job));
    let claim = familyClaims.get(id);
    let job = claim && jobs.find(candidate => candidate.key === claim.key && candidate.job === claim.job && candidate.itemKey === claim.itemKey && candidate.inputKey === claim.inputKey);
    if (!job) {
      releaseFamilyClaim(id); claim = null;
      let score = Infinity;
      const here = walker?.root?.position;
      for (const candidate of jobs) {
        if (choreOwners.has(candidate.key)) continue;
        const dist = walker?.area === 'farm' && here ? Math.hypot(here.x - candidate.c - .5, here.z - candidate.r - .5) : 1000;
        const next = (CHORE_PRIORITY[candidate.job] ?? 9) * 100 + dist;
        if (next < score) { score = next; job = candidate; }
      }
      if (!job) return null;
    }
    if (!claim || claim.c !== job.c || claim.r !== job.r) {
      const spot = standSpot({ area: 'farm', tiles: [] }, job, walker);
      claim = { ...job, standC: spot.c, standR: spot.r, workedS: 0, ageS: 0 };
      familyClaims.set(id, claim); choreOwners.set(job.key, id);
    }
    return { area: 'farm', c: claim.standC, r: claim.standR, pose: 'stand', id: 'family-chore:' + claim.key,
      activity: claim.activity, rotY: (-Math.atan2(claim.r - claim.standR, claim.c - claim.standC) + Math.PI / 2) * 180 / Math.PI };
  }
  // What a finished job reads as in the household's activity list.
  function livestockDeed(claim) {
    return claim.job === 'livestockCollect' && claim.itemKey ? { label: `Collected ${budget()?.itemName?.(claim.itemKey) || claim.itemKey}` } : null;
  }
  function plotDeed(job, crop) {
    if (job !== 'seed' && job !== 'harvest') return null;
    const key = cropDef(crop)?.cropKey || crop;
    const name = budget()?.itemName?.(key) || key;
    return name ? { label: `${job === 'seed' ? 'Sowed' : 'Harvested'} ${name}` } : null;
  }
  function finishFamilyClaim(id, claim) {
    releaseFamilyClaim(id);
    const assignments = familyChoreAssignments(id); // Revalidate actual assignment immediately before mutation.
    const assignment = assignments?.processing.find(([stationId]) => stationId === claim.stationId)?.[1];
    const ok = claim.source === 'livestock' ? assignments?.livestock && window.FarmAnimals?.applyFamilyJob?.(claim, id)
      : assignment && window.FarmProduction?.applyFamilyJob?.(claim, assignment.inputs || assignment.inputKey, id);
    choreCache.clear(); // Fresh stock/resource state for the next claim.
    if (ok) { budget()?.charge?.(id, claim.job, claim.did || livestockDeed(claim)); window.RomanceFamily?.awardWork?.(id, claim.job); debug.jobsDone++; debug.lastJob = { worker: id, job: claim.job, key: claim.key, at: Date.now() }; }
    return !!ok;
  }
  function tickFamilyChores(dt) {
    for (const [id, previous] of [...familyClaims]) { // Snapshot iteration: a moving target may replace its claim.
      const walker = deps.findWalker?.(id);
      const target = familyChoreTarget({ id }, walker), claim = familyClaims.get(id);
      if (!target || !claim || previous !== claim) continue;
      claim.ageS += dt;
      // A claim made during schedule planning is not proof that this NPC actually chose farmwork (newborn care, bed, outings can override it).
      // The hired hand has no walker until his area has loaded once; his paid work still has to happen.
      const active = walker ? (!('currentScheduleTarget' in walker) || walker.currentScheduleTarget?.id === target.id) : !!budget()?.isHired?.(id);
      const at = active && walker.area === 'farm' && walker.root && Math.hypot(walker.root.position.x - (claim.standC + .5), walker.root.position.z - (claim.standR + .5)) <= .8;
      const unseen = !walker || (deps.getCurrentArea?.() !== 'farm' && (!walker.root || walker.area !== deps.getCurrentArea?.())); // Only the hired hand is ever active without a walker.
      // Only a worker whose schedule actually selected this job may use the offscreen fallback.
      if (at || (active && unseen && claim.ageS > 6)) claim.workedS += dt;
      else claim.workedS = 0;
      if (claim.workedS >= 3) {
        finishFamilyClaim(id, claim);
      } else if (claim.ageS > 180) releaseFamilyClaim(id);
    }
  }
  function pickJob(npcId, walker, { familyOnly = false } = {}) {
    const here = walker?.root?.position;
    let best = null;
    for (const plot of plotsById.values()) {
      if (!plot.managed || !!plot.family !== familyOnly || !inHours(plot)) continue;
      for (const job of jobsFor(plot, npcId)) {
        if (claimedKeys.has(`${plot.id}:${keyOf(job.c, job.r)}`)) continue;
        const sameArea = walker && walker.area === plot.area;
        const dist = sameArea && here ? Math.hypot(here.x - (job.c + 0.5), here.z - (job.r + 0.5)) : 1000;
        const score = JOB_PRIORITY[job.job] * 100 + dist;
        if (!best || score < best.score) best = { plot, ...job, score };
      }
    }
    return best;
  }

  // The tile an NPC stands on to work (c, r): the nearest walkable neighbour, else the tile itself.
  function standSpot(plot, job, walker) {
    const here = walker?.root?.position;
    let best = null;
    for (const [dc, dr] of [[0, 1], [1, 0], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const c = job.c + dc, r = job.r + dr;
      if (window.NpcPathfinding?.isNpcTileWalkable?.(plot.area, c, r) === false) continue;
      if (plotTileAt(plot, c, r) && dc !== 0 && dr !== 0) continue; // Prefer not trampling the field diagonally.
      const dist = here ? Math.hypot(here.x - (c + 0.5), here.z - (r + 0.5)) : 0;
      if (!best || dist < best.dist) best = { c, r, dist };
    }
    return best || { c: job.c, r: job.r };
  }
  const plotTileAt = (plot, c, r) => plot.tiles.some(t => t.c === c && t.r === r);

  function claimFor(npcId, walker, { familyOnly = false } = {}) {
    let claim = claims.get(npcId);
    if (claim) {
      const plot = plotsById.get(claim.plotId);
      // Drop claims whose plot/hours/worker changed (e.g. the NPC just started following you).
      const stale = !plot || !plot.managed || !!plot.family !== familyOnly || !inHours(plot) || !jobsFor(plot, npcId).some(j => j.c === claim.c && j.r === claim.r && j.job === claim.job && j.crop === claim.crop);
      if (!stale) return claim;
      releaseClaim(npcId);
    }
    const picked = pickJob(npcId, walker, { familyOnly });
    if (!picked) return null;
    const spot = standSpot(picked.plot, picked, walker);
    claim = { plotId: picked.plot.id, npcId, area: picked.plot.area, c: picked.c, r: picked.r, job: picked.job, crop: picked.crop, standC: spot.c, standR: spot.r, workedS: 0, ageS: 0 }; // Worker identity follows the job to quality and XP attribution.
    claims.set(npcId, claim);
    claimedKeys.add(`${claim.plotId}:${keyOf(claim.c, claim.r)}`);
    return claim;
  }
  function releaseClaim(npcId) {
    const claim = claims.get(npcId);
    if (!claim) return;
    claimedKeys.delete(`${claim.plotId}:${keyOf(claim.c, claim.r)}`);
    claims.delete(npcId);
  }

  // ── Schedule override ─────────────────────────────────────────────────
  function plotWorkTool(job) {
    return job === 'till' ? { toolKey: 'bronzehoe', toolIntervalSec: 1.6 }
      : job === 'dig' ? { toolKey: window.ToolActivityStages?.toolKeyFor?.('dig') || 'pickshovel', toolActivity: 'dig', toolFlip: true }
      : {};
  }
  const claimTargetId = claim => `farm-${claim.job}-${claim.plotId}-${claim.c},${claim.r}`;
  // A claim is only a plan; a walker that publishes a schedule target must have chosen this one.
  const choseTarget = (walker, targetId) => !walker || !('currentScheduleTarget' in walker) || walker.currentScheduleTarget?.id === targetId;
  function targetFor(rec, options = {}) {
    const farm = farmTargetFor(rec, options);
    // Married to Taku'a, his mining order is part of the household's work (hired, it is handled below).
    if (farm || !options.familyOnly || rec?.id !== budget()?.HIRED_ID || budget().isHired(rec.id)) return farm;
    return deps?.findWalker?.(rec.id)?._doorstepVisitor || unavailable(rec.id, { family: true }) ? null : miningTarget();
  }
  function farmTargetFor(rec, { familyOnly = false } = {}) {
    if (!rec?.id) return null;
    // Taku'a is not family, so no family schedule asks for his farm work: route the town-wide request there.
    if (!familyOnly && budget()?.isHired?.(rec.id)) {
      const interrupted = window.WaterSystem?.isTownFloodEmergency?.() || window.FestivalSystem?.festivalHours?.();
      const hired = !interrupted && (targetFor(rec, { familyOnly: true }) || miningTarget());
      if (hired) return hired;
      if (interrupted) { releaseClaim(rec.id); releaseFamilyClaim(rec.id); }
    }
    if (familyOnly) {
      const walker = deps?.findWalker?.(rec.id) || null;
      if (walker?._doorstepVisitor || unavailable(rec.id, { family: true })) { releaseClaim(rec.id); releaseFamilyClaim(rec.id); return null; }
      const chore = familyChoreTarget(rec, walker);
      if (chore) { releaseClaim(rec.id); return chore; } // A worker can never own two jobs at once.
    }
    if (!workerIds.has(rec.id)) return null;
    // This provider is registered before the festival and flood-shelter providers.
    // Town chores must release their workers so those higher-priority social/safety
    // schedules can take over. Family plots remain governed by the family routine.
    if (!familyOnly && (window.WaterSystem?.isTownFloodEmergency?.() || window.FestivalSystem?.festivalHours?.())) {
      releaseClaim(rec.id);
      return null;
    }
    const walker = deps?.findWalker?.(rec.id) || null;
    if (walker?._doorstepVisitor) return null;
    const claim = claimFor(rec.id, walker, { familyOnly });
    if (!claim) return null;
    return {
      area: claim.area, c: claim.standC, r: claim.standR, pose: 'stand', id: claimTargetId(claim),
      activity: JOB_LABEL[claim.job], rotY: (-Math.atan2(claim.r - claim.standR, claim.c - claim.standC) + Math.PI / 2) * 180 / Math.PI,
      ...plotWorkTool(claim.job),
    };
  }

  function miningTarget() {
    return budget()?.miningActive?.() ? { area: area('map_hobunji_town'), c: 13, r: 3, pose: 'stand', id: 'hired-mining', activity: 'working the mine' } : null; // The Town Mine doorstep (config/town-mine.json).
  }
  // True while this worker holds, or could start, a job on the farm.
  function isWorking(id) {
    if (claims.has(id) || familyClaims.has(id)) return true;
    return !!farmTargetFor({ id }, { familyOnly: true }); // Mining is not farm work: it must not block itself.
  }

  // ── Doing the work ────────────────────────────────────────────────────
  function applyJob(plot, claim) {
    if (plot.grid) {
      if (plot.family && !activePlotGrant(claim.job)) return;
      // A claim may have been issued before a layout restore or edit; never let a stale
      // dig claim overwrite a tile now assigned to a planting field.
      const inPlot = plot.tiles.some(tile => tile.c === claim.c && tile.r === claim.r);
      const info = inPlot && (claim.job === 'till' || claim.job === 'dig') ? tileOf(plot, claim.c, claim.r) : null; // Something may have been built here since the claim.
      if (info && !(claim.job === 'till' ? info.canTill : info.canDig)) return;
      const allowedJob = plot.kind === 'dig' ? claim.job === 'dig' : ['till', 'seed', 'harvest'].includes(claim.job);
      const authoritative = window.FarmPlotEditor?.plots?.().find(owner => owner.tiles?.some(tile => tile[0] === claim.c && tile[1] === claim.r));
      const crop = claim.job === 'seed' ? seedForTile(plot, claim.c, claim.r) : null;
      const deed = plotDeed(claim.job, crop || claim.crop);
      if (!inPlot || !allowedJob || (claim.job === 'seed' && !crop) || (authoritative && (authoritative.id !== plot.id || authoritative.kind !== plot.kind))) {
        debug.rejectedJobs = (debug.rejectedJobs || 0) + 1;
        debug.lastRejected = { plot: plot.id, job: claim.job, c: claim.c, r: claim.r, at: Date.now() };
        return;
      }
      if (deps?.applyFarmJob?.(claim.job, claim.c, claim.r, crop || plot.crop, plot.id, claim.npcId)) {
        if (claim.npcId) window.RomanceFamily?.awardWork?.(claim.npcId, claim.job); // Only completed real jobs train usefulness.
        budget()?.charge?.(claim.npcId, claim.job, deed); // Only completed real jobs cost points or wages.
        debug.jobsDone += 1; debug.lastJob = { plot: plot.id, worker: claim.npcId || null, job: claim.job, crop: crop || null, c: claim.c, r: claim.r, at: Date.now() };
      }
      return;
    }
    const s = stateOf(plot, claim.c, claim.r, true);
    if (claim.job === 'till') { s.tilled = true; s.idle = 0; }
    else if (claim.job === 'seed') { s.crop = plot.crop; s.age = 0; s.ready = false; s.idle = 0; }
    else if (claim.job === 'harvest') { s.crop = ''; s.age = 0; s.ready = false; s.idle = 0; }
    else if (claim.job === 'dig') { s.dug = true; s.water = rainedToday ? 1 : (s.water || 0); }
    debug.jobsDone += 1;
    debug.lastJob = { plot: plot.id, job: claim.job, c: claim.c, r: claim.r, at: Date.now() };
    refreshTile(plot, claim.c, claim.r);
    if (claim.job === 'dig') for (const [dc, dr] of [[0,-1],[1,0],[0,1],[-1,0]]) {
      if (plotTileAt(plot, claim.c + dc, claim.r + dr)) refreshTile(plot, claim.c + dc, claim.r + dr);
    } // Open a newly dug trench into its neighbours without retaining an old internal bank.
    scheduleSave();
  }

  function tick() {
    if (!deps) return;
    timed('harvest retry', () => window.FarmEditor?.flushFamilyHarvests?.()); // Retry durable harvest deliveries even when no NPC is currently working.
    if (deps.isPaused?.()) return; // This interval keeps firing behind menus; co-op never reports paused.
    const dt = TICK_MS / 1000;
    const hiredId = budget()?.HIRED_ID;
    if (hiredId && budget().isHired(hiredId) && budget().purse() > 0 && !claims.has(hiredId) && !familyClaims.has(hiredId) && !deps.findWalker?.(hiredId)) targetFor({ id: hiredId }, { familyOnly: true });
    if (familyClaims.size) timed('family chores', () => tickFamilyChores(dt));
    if (inactivePresentations.size) tickInactivePresentations(dt);
    if (!plotsById.size) return; // Family chores also work without a crop plot.
    const raining = !!deps.isRaining?.();
    if (raining) rainShower();
    const townInterrupted = !!(window.WaterSystem?.isTownFloodEmergency?.() || window.FestivalSystem?.festivalHours?.());
    for (const [npcId, claim] of [...claims]) {
      const plot = plotsById.get(claim.plotId);
      if (!plot || !plot.managed || !inHours(plot) || unavailable(npcId, plot) || (!plot.family && townInterrupted)) { releaseClaim(npcId); continue; } // Interrupt in-flight jobs when a family worker switches to a vat, date, or companion role.
      claim.ageS += dt;
      const walker = deps.findWalker?.(npcId);
      const at = walker?.area === claim.area && walker.root
        && Math.hypot(walker.root.position.x - (claim.standC + 0.5), walker.root.position.z - (claim.standR + 0.5)) <= 1.2;
      // A walker that is not simulating (another area, not drawn) has no path to wait on: the work simply takes its time.
      const unseen = !walker || walker.area !== deps.getCurrentArea?.();
      const chosen = choseTarget(walker, claimTargetId(claim)); // Bed, a visit or any other schedule may have won over this job.
      if (!chosen) claim.workedS = 0;
      else if (at || (unseen && claim.ageS > JOB_SECONDS[claim.job] * 2)) claim.workedS += dt;
      if (claim.workedS >= JOB_SECONDS[claim.job]) { releaseClaim(npcId); applyJob(plot, claim); }
      else if (claim.ageS > 180) releaseClaim(npcId); // Unreachable tile: let the planner pick something else.
    }
    timed('plot visuals', () => syncVisuals(deps.getCurrentArea?.()));
  }

  // ── Skipped time ──────────────────────────────────────────────────────
  // Sleep/Wait, blackout and dev skips cross hours without anyone walking to a tile, so each crossed
  // hour completes what the worker would have done in it.
  const SKIPPED_JOBS_PER_HOUR = 8;
  let skippedWorkers = new Set(); // Who did farm work in the last skipped hour (WorkBudget: no mining then).
  function workerCandidates() {
    const config = window.RomanceFamily?.familyChores?.() || {};
    const ids = new Set(workerIds);
    if (config.livestock) ids.add(config.livestock);
    for (const assignment of Object.values(config.processing || {})) if (assignment?.workerId) ids.add(assignment.workerId);
    const hiredId = budget()?.HIRED_ID;
    if (hiredId && budget().isHired(hiredId) && budget().purse() > 0) ids.add(hiredId);
    return ids;
  }
  // One job, chosen by the same schedule that would have walked them there.
  function workSkippedJob(id) {
    const walker = deps.findWalker?.(id) || null;
    const resolve = walker?.rec && window.NpcScheduling?.resolveNpcScheduleTarget;
    const chosen = resolve ? window.NpcScheduling.resolveNpcScheduleTarget(walker.rec, { logical: true })
      : targetFor({ id }, { familyOnly: true }) || targetFor({ id });
    const chore = familyClaims.get(id);
    if (chore && chosen?.id === 'family-chore:' + chore.key) return finishFamilyClaim(id, chore);
    const claim = claims.get(id), plot = claim && plotsById.get(claim.plotId);
    if (!plot || chosen?.id !== claimTargetId(claim) || unavailable(id, plot)) return false;
    const before = debug.jobsDone;
    releaseClaim(id);
    applyJob(plot, claim);
    return debug.jobsDone > before;
  }
  // One logical plot job per inactive household per working hour. The
  // assigned lineup and shared field discovery remain the sole job authority.
  const PLOT_PERMISSIONS = { dig: ['alterFarm'], harvest: ['harvest', 'storage'], seed: ['plant', 'storage'], till: ['plant'] }; // Active and inactive plot authorization.
  const plotGrant = (permissions, job) => !!PLOT_PERMISSIONS[job]?.every(key => permissions[key]);
  const activePlotGrant = job => !!PLOT_PERMISSIONS[job]?.every(key => window.FarmAccess?.hasFarmPermission?.(key) !== false);
  const inactivePresentations = new Map(); // Worker -> stand target and short observed animation progress. Never a payable job/claim.
  function currentWorkStamp() {
    const C = window.CalendarSystem, day = C?.getRawDay?.(), hour = Math.floor(C?.getHour?.());
    return Number.isSafeInteger(day) && Number.isInteger(hour) ? day * 24 + hour : NaN;
  }
  const INACTIVE_CHORE_LABEL = {
    livestockCollect:'collecting livestock goods', livestockPet:'petting livestock', livestockFeed:'refilling livestock troughs',
    processingCollect:'collecting processed goods', processingLoad:'loading the processor',
  };

  function inactiveTargetFor(rec, household) {
    const task = household?.lastInactiveTask, id = rec?.id;
    if (!deps || !task || task.worker !== id) return null; // Only called inside an absent family's own schedule.
    const hour = Math.floor(window.CalendarSystem?.getHour?.());
    if (task.stamp !== currentWorkStamp() || !budget()?.inWorkDay?.(hour)) return null;
    const targetId = `inactive-farmwork:${household.characterId}:${task.stamp}:${id}`;
    let presentation = inactivePresentations.get(id);
    if (presentation?.target.id !== targetId) presentation = null;
    if (presentation?.done) return null; // One short visible action, not an hour-long repeat of the same harvest/hoe swing.
    if (window.FamilyMeals?.MEALS?.some(meal => meal.hour === hour)
        || window.NpcFollowing?.isCompanion?.(id) || window.RomanceSystem?.isOnDateWith?.(id)) return null;
    const { romance, homeId, permissions } = household;
    if (!romance?.spouse?.npcId || !permissions || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) return null;
    const child = romance.family?.children?.find(c => c?.id === id);
    if (id !== romance.spouse.npcId && (!child || child.vatId || child.carryBy || child.followPlayer
        || window.RomanceFamily?.isBasketBaby?.(id) || window.FamilyBabyBurdens?.isProxyActive?.(id))) return null;
    const pregnancy = romance.family?.pregnancy;
    if (id === romance.spouse.npcId && pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '')) return null;
    const chores = romance.family?.farmChores, walker = deps.findWalker?.(id);
    if (walker?._doorstepVisitor) return null;
    let plot = null, site = null;
    if (PLOT_PERMISSIONS[task.job]) {
      if (!plotGrant(permissions, task.job)) return null;
      plot = plotsById.get(task.plot);
      const role = JOB_ROLE[task.job];
      if (!plot?.grid || !plot.managed || (plot.kind === 'dig') !== (task.job === 'dig')
          || !role || !plot[role].includes(id) || (presentation?.plot !== plot && !plotTileAt(plot, task.c, task.r))) return null;
      const tile = tileOf(plot, task.c, task.r);
      // A player or edit may have replaced the paid after-state; don't play
      // a hoe/dig/harvest loop over a different tile or removed field.
      const matches = task.job === 'dig' ? tile.dug : task.job === 'till' ? tile.tilled && !tile.crop
        : task.job === 'seed' ? tile.crop === task.crop : tile.tilled && !tile.crop;
      if (!matches) return null;
      site = task;
    } else if (task.job.startsWith('livestock')) {
      if (chores?.livestock !== id || !permissions.livestock || (task.job !== 'livestockPet' && !permissions.storage)) return null;
      site = window.FarmAnimals?.inactiveWorkSite?.(task);
    } else if (task.job.startsWith('processing')) {
      if (!permissions.storage || chores?.processing?.[task.stationId]?.workerId !== id) return null;
      site = window.FarmProduction?.inactiveWorkSite?.(task.stationId);
    }
    if (!site || !Number.isInteger(site.c) || !Number.isInteger(site.r)) return null;
    if (presentation?.siteC === site.c && presentation.siteR === site.r && presentation.plot === plot
        && window.NpcPathfinding?.isNpcTileWalkable?.('farm', presentation.target.c, presentation.target.r) !== false) return presentation.target;
    const spot = standSpot(plot || { area:'farm', tiles:[] }, site, walker);
    if (window.NpcPathfinding?.isNpcTileWalkable?.('farm', spot.c, spot.r) === false) return null;
    const target = {
      area:'farm', c:spot.c, r:spot.r, pose:'stand', id:targetId,
      activity:JOB_LABEL[task.job] || INACTIVE_CHORE_LABEL[task.job],
      rotY:(-Math.atan2(site.r - spot.r, site.c - spot.c) + Math.PI / 2) * 180 / Math.PI,
      ...plotWorkTool(task.job), inactiveFarmwork:true,
    };
    inactivePresentations.set(id, { stamp:task.stamp, plot, siteC:site.c, siteR:site.r, target,
      seconds:0, duration:JOB_SECONDS[task.job] || 3, done:false });
    return target; // Presentation only: never enters claims/familyClaims or live pay/applyJob.
  }

  function tickInactivePresentations(dt) {
    const stamp = currentWorkStamp(), observed = deps.getCurrentArea?.() === 'farm';
    for (const [id, p] of inactivePresentations) {
      if (p.stamp !== stamp) { inactivePresentations.delete(id); continue; }
      if (!observed || p.done) continue; // No hidden/off-area animation progress.
      const walker = deps.findWalker?.(id), pos = walker?.root?.position;
      const at = walker?.area === 'farm' && pos && walker.root.parent && walker.root.visible !== false && walker.currentScheduleTarget?.id === p.target.id
        && Math.hypot(pos.x - (p.target.c + .5), pos.z - (p.target.r + .5)) <= .8;
      p.seconds = at ? p.seconds + dt : 0;
      if (p.seconds >= p.duration) p.done = true; // The next normal schedule decision releases the worker without any economic side effect.
    }
  }

  function stageInactivePlotJobs(world, activeId, info) {
    const B = budget(), family = window.RomanceFamily, editor = window.FarmEditor;
    const day = Number(info?.day), hour = Number(info?.hour);
    if (!deps || !B?.inWorkDay?.(hour) || !Number.isSafeInteger(day) || !Number.isSafeInteger(hour) || world.pendingInactivePlotJob || !editor?.planFamilyPlotChange) return [];
    if (window.FamilyMeals?.MEALS?.some(meal => meal.hour === hour)) return [];
    const stamp = day * 24 + hour, residents = new Map(), used = new Set(), taken = new Set();
    for (const household of window.FarmMembership.otherHouseholds(world, activeId)) {
      const { characterId, homeId, romance } = household, member = world.members[characterId], work = member.npcFarmPlotState?.work;
      if (!work || Number(work.lastInactivePlotHour ?? -1) >= stamp || Number(work.lastInactiveLivestockHour ?? -1) >= stamp
          || (homeId && !window.HousePieces?.cabinForHome?.(homeId))) continue;
      const permissions = window.FarmMembership.permissions(world, characterId);
      if (!permissions.plant && !permissions.harvest && !permissions.alterFarm) continue;
      for (const { id, level } of family?.savedMealEaters?.(romance, day) || []) {
        if (!workerIds.has(id) || residents.has(id) || window.NpcFollowing?.isCompanion?.(id)
          || window.FamilyAgenda?.savedEventBusy?.(household, id)) continue;
        const pregnancy = romance.family?.pregnancy;
        if (id === romance.spouse?.npcId && pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '')) continue;
        if (romance.family?.children?.some?.(child => child?.id === id && child.vatId)) continue;
        residents.set(id, { household, member, work, permissions, level });
      }
    }
    if (!residents.size) return [];
    // First eligible assigned worker wins, including a currently loaded
    // resident. Existing active claims are never stolen by a background job.
    const workerFor = (plot, role) => lineupOf(plot, role).find(id => {
      const resident = residents.get(id), job = ROLE_JOB[role];
      if (resident) return !used.has(resident.household.characterId) && plotGrant(resident.permissions, job) && B.savedRemaining(resident.member, id, resident.level) >= B.costOf(job);
      return activePlotGrant(job) && !unavailable(id, plot) && !familyClaims.has(id) && affordable(id, job);
    }) || null;
    const changes = [], tiles = [];
    for (const [id, resident] of residents) {
      if (used.has(resident.household.characterId)) continue;
      const stock = { ...world.storage }; // Detached stock; failed jobs do not leak mutations to another household.
      const candidates = [];
      for (const plot of plotsById.values()) {
        if (!plot.grid || !plot.managed) continue;
        for (const job of jobsFor(plot, id, workerFor, stock)) {
          if (claimedKeys.has(`${plot.id}:${keyOf(job.c, job.r)}`) || taken.has(keyOf(job.c, job.r))) continue;
          candidates.push({ plot, ...job });
        }
      }
      candidates.sort((a, b) => JOB_PRIORITY[a.job] - JOB_PRIORITY[b.job]);
      for (const job of candidates) {
        const { plot, c, r } = job;
        const patch = editor.planFamilyPlotChange(job.job, c, r, job.crop, plot.id);
        if (!patch) continue;
        const crop = job.crop, def = crop && (cropDef(crop) || (window.CropVarieties?.ensure?.(crop) && cropDef(crop)));
        if (job.job === 'seed') {
          const key = def?.seedKey, count = Number(stock[key]);
          if (!key || !Number.isSafeInteger(count) || count < 1) continue;
          if (count === 1) delete stock[key]; else stock[key] = count - 1;
        } else if (job.job === 'harvest') {
          const stars = family.rollWorkQualityForLevel(resident.level);
          if (!def?.cropKey || !window.CookingSystem?.stageStorageOutput?.(stock, def.cropKey, stars, 1)) continue;
        }
        if (!B.chargeSaved(resident.member, id, resident.level, job.job, plotDeed(job.job, crop), day)) return []; // Detached transaction aborts rather than committing a partial job.
        family.awardSavedWork(resident.household.romance, id, job.job, day);
        resident.work.lastInactivePlotHour = stamp;
        world.storage = stock;
        used.add(resident.household.characterId); taken.add(keyOf(c, r)); tiles.push(patch);
        changes.push({ characterId: resident.household.characterId, worker: id, job: job.job, plot: plot.id, c, r, crop: crop || null });
        break;
      }
    }
    if (changes.length) {
      if (!window.WorldMetaStore.stageInactiveLayoutPatch(world, { tiles })) return [];
    }
    return changes;
  }

  function inactivePlotHour(info) {
    const profile = window.__hobunjiPlayerProfile;
    if (window.__hobunjiGameStarted !== true || !profile?.worldId || !profile.characterId || window.CalendarSystem?.getClockAuthority?.() === 'guest') return;
    try {
      if (!window.FarmEditor?.flushInactivePlotJob?.()) return; // Recover a previously paid layout operation before starting another.
      if (!budget()?.inWorkDay?.(Number(info.hour)) || !window.FarmAccess?.otherHouseholds?.().some(household =>
        !!household.romance.spouse?.npcId && (workerIds.has(household.romance.spouse.npcId) || household.romance.family?.children?.some?.(child => workerIds.has(child?.id))))) return;
      if (window.FamilyMeals?.MEALS?.some(meal => meal.hour === Number(info.hour))) return;
      const result = window.WorldMetaStore?.runInactivePlotJobs?.(profile.worldId, profile.characterId, info);
      debug.inactivePlotJobs = result || { ok: false, jobs: [] }; // Existing mobile farmwork diagnostic.
      if (result?.ok && result.jobs.length) debug.inactivePlotLayoutCommitted = window.FarmEditor.flushInactivePlotJob();
    } catch (error) { debug.inactivePlotJobs = { ok: false, error: String(error?.message || error) }; }
  }

  function inactiveChoreHour(info) {
    const profile = window.__hobunjiPlayerProfile;
    if (window.__hobunjiGameStarted !== true || !profile?.worldId || !profile.characterId || window.CalendarSystem?.getClockAuthority?.() === 'guest') return;
    try {
      const editor = window.FarmEditor; // Recover a paid layout operation before making any new inactive claim.
      if (editor?.flushInactivePlotJob && !editor.flushInactivePlotJob()) return;
      window.FarmAnimals?.onInactiveHouseholdHour?.(info);
      if (editor?.flushInactivePlotJob && !editor.flushInactivePlotJob()) return;
      if (window.DewVats?.hasInactiveVatWork?.()) {
        const result = window.WorldMetaStore?.runInactiveVatJobs?.(profile.worldId, profile.characterId, info);
        debug.inactiveVatJobs = result || { ok: false, jobs: [] }; // Mobile diagnostics use the existing clock-work snapshot.
        if (result?.ok && result.jobs.length) {
          window.FarmAccess?.invalidateOtherHouseholds?.();
          if (!editor?.flushInactivePlotJob?.()) return;
          window.FarmPanel?.refreshProductionViews?.();
        }
      }
      if (budget()?.inWorkDay?.(Number(info.hour)) && !window.FamilyMeals?.MEALS?.some(meal => meal.hour === Number(info.hour))
          && window.FarmAccess?.otherHouseholds?.().some(household => Object.values(household.romance.family?.farmChores?.processing || {}).some(assignment => assignment?.workerId))) {
        if (info.source === 'natural') window.FarmProduction?.tick?.(); // Resolve ready batches on the represented work edge, not a new timer.
        const result = window.WorldMetaStore?.runInactiveProcessingJobs?.(profile.worldId, profile.characterId, info);
        debug.inactiveProcessingJobs = result || { ok: false, jobs: [] };
        if (result?.ok && result.jobs.length) {
          if (!editor?.flushInactivePlotJob?.()) return;
          window.FarmPanel?.refreshProductionViews?.();
        }
      }
      inactivePlotHour(info);
    } catch (error) { debug.inactiveChoreError = String(error?.message || error); }
  }

  function onClockHour(info) {
    if (!deps || !info || !info.source) return;
    if (info.source === 'natural') { inactiveChoreHour(info); return; } // Active workers walk and work in tick().
    skippedWorkers = new Set();
    window.FarmProduction?.tick?.(); // Batches that finished during this hour can be collected and refilled.
    choreCache.clear();
    for (const id of workerCandidates()) {
      try {
        for (let n = 0; n < SKIPPED_JOBS_PER_HOUR && workSkippedJob(id); n++) skippedWorkers.add(id);
      } catch (error) { console.warn('[NpcFarmPlots] skipped-hour work failed', id, error); }
    }
    inactiveChoreHour(info); // Resolve other households after the active household's skipped-hour jobs.
    syncVisuals(deps.getCurrentArea?.());
  }

  // Rain fills every dug tile and the water stays; remember it rained so silting can apply at day end.
  function rainShower() {
    rainedToday = true;
    for (const plot of plotsById.values()) {
      if (plot.kind !== 'dig' || !plot.managed || plot.grid) continue;
      for (const t of plot.tiles) {
        const s = stateOf(plot, t.c, t.r);
        if (s?.dug && !s.water) { s.water = 1; refreshTile(plot, t.c, t.r); scheduleSave(); }
      }
    }
  }

  // Day rollover (game.js advanceDay): crops grow, bare soil overgrows, rained-on trenches may silt in.
  function onNewDay() {
    for (const plot of plotsById.values()) {
      if (!plot.managed || plot.grid) continue; // The farm's own grid grows, waters and silts itself.
      let silted = false; // A later cell's silting can change the neighbouring tile's bank geometry.
      for (const t of plot.tiles) {
        const s = stateOf(plot, t.c, t.r);
        if (!s) continue;
        if (plot.kind === 'dig') {
          if (s.dug && rainedToday && Math.random() < SILT_CHANCE) { s.dug = false; s.water = 0; silted = true; }
        } else if (s.tilled && s.crop) {
          const def = cropDef(s.crop);
          s.age = num(s.age, 0) + 1;
          s.ready = !!def && s.age >= def.growDays;
        } else if (s.tilled) {
          s.idle = num(s.idle, 0) + 1;
          if (s.idle >= IDLE_TILLED_DAYS) { s.tilled = false; s.idle = 0; }
        }
        refreshTile(plot, t.c, t.r);
      }
      if (silted) for (const t of plot.tiles) refreshTile(plot, t.c, t.r); // Re-evaluate seams after every affected tile has completed its day transition.
    }
    rainedToday = false;
    scheduleSave();
  }

  // ── Drawing ───────────────────────────────────────────────────────────
  const shared = {}; // One set of soil geometries/material fallbacks for every NPC field tile.
  function sharedAssets() {
    const THREE = window.THREE;
    if (shared.patch || !THREE) return shared;
    const makeSoilSurface = trench => {
      const geometry = new THREE.PlaneGeometry(1, 1, 8, 8); // Full tile coverage avoids green seams between contiguous cultivated beds.
      geometry.rotateX(-Math.PI / 2);
      const position = geometry.getAttribute('position');
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i), z = position.getZ(i);
        const edge = Math.max(Math.abs(x), Math.abs(z));
        // The original grass floor remains intact under an NPC trench: a
        // raised, sloping lip makes the recessed basin visible without
        // cutting a hole in the merged town heightfield.
        const height = trench
          ? 0.016 + 0.075 * Math.max(0, Math.min(1, (edge - 0.23) / 0.25))
          : 0.043 + 0.012 * (0.5 + 0.5 * Math.cos(x * Math.PI * 6.25));
        position.setY(i, height);
      }
      position.needsUpdate = true;
      geometry.computeVertexNormals();
      return geometry;
    };
    shared.patch = makeSoilSurface(false); // Subtle hoe furrows on the planted beds.
    shared.pit = makeSoilSurface(true); // Recessed-looking irrigation channel with raised banks.
    shared.water = new THREE.PlaneGeometry(0.8, 0.8);
    shared.tilledMat = new THREE.MeshLambertMaterial({ color: 0x6b4a30 }); // Fallback until shared terrain textures are available.
    shared.pitMat = new THREE.MeshLambertMaterial({ color: 0x2d1d10 }); // Fallback for trench soil.
    shared.waterMat = new THREE.MeshBasicMaterial({ color: 0x3b6f9a, transparent: true, opacity: 0.85 });
    return shared;
  }

  // Cardinal connections to other *dug* cells in this plot; unfinished/silted
  // cells have banks rather than an open water channel. North/East/South/West.
  function connectedDigMask(plot, c, r) {
    let mask = 0; // Shared by the trench rim, water coverage, and draw signature.
    for (const [dc, dr, bit] of [[0,-1,1],[1,0,2],[0,1,4],[-1,0,8]]) {
      if (plotTileAt(plot, c + dc, r + dr) && tileOf(plot, c + dc, r + dr).dug) mask |= bit;
    }
    return mask;
  }

  function worldUvSoilGeometry(base, c, r, trenchMask = null) {
    const geometry = base.clone(); // Tile-owned UVs and (for trenches) border-specific banks.
    const positions = geometry.getAttribute('position'); // Local X/Z after the ground-plane rotation.
    const uvs = geometry.getAttribute('uv'); // Absolute world UVs preserve the game's multi-tile soil texture.
    const bank = d => Math.max(0, Math.min(1, (d - 0.23) / 0.27)); // Outer lip reaches soil height at the tile boundary.
    for (let i = 0; i < uvs.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i);
      uvs.setXY(i, c + 0.5 + x, r + 0.5 + z);
      if (trenchMask !== null) {
        const lip = Math.max(
          trenchMask & 1 ? 0 : bank(-z), trenchMask & 2 ? 0 : bank(x),
          trenchMask & 4 ? 0 : bank(z), trenchMask & 8 ? 0 : bank(-x),
        );
        positions.setY(i, 0.016 + 0.075 * lip); // Adjacent dug cells form one continuous basin instead of separate raised rectangles.
      }
    }
    uvs.needsUpdate = true;
    if (trenchMask !== null) { positions.needsUpdate = true; geometry.computeVertexNormals(); }
    return geometry; // disposeTile releases its position/UV buffer after a job changes state.
  }

  function visualFor(areaId) {
    let v = visuals.get(areaId);
    const scene = deps?.getAreaScene?.(areaId);
    if (v?.group.parent === scene && scene) return v;
    if (!scene || !window.THREE) return null;
    if (!v) v = { group: new window.THREE.Group(), tiles: new Map() };
    v.group.name = 'npc_farm_plots';
    (v.group.userData ||= {}).hobunjiStaticBatchGroup = true; // FarmTileRenderBatches merges its tagged soil/trench/water tiles per 8x8 cell for the world render only.
    scene.add(v.group);
    visuals.set(areaId, v);
    for (const o of v.tiles.values()) o.sig = null; // Re-add everything into the (possibly rebuilt) scene.
    return v;
  }

  function disposeTile(v, key) {
    const entry = v.tiles.get(key);
    if (!entry) return;
    for (const object of entry.objects) {
      v.group.remove(object);
      if (object.userData.ownMaterial) object.material.dispose?.();
      if (object.userData.ownGeometry) object.traverse?.(n => n.geometry?.dispose?.());
    }
    v.tiles.delete(key);
  }

  function drawTile(plot, c, r) {
    const v = visualFor(plot.area);
    if (!v) return;
    const key = `${plot.id}:${keyOf(c, r)}`;
    const s = tileOf(plot, c, r);
    const growth = s.crop && cropDef(s.crop) ? Math.min(1, num(s.age, 0) / cropDef(s.crop).growDays) : 0;
    const bucket = growth < 0.15 ? 0 : growth < 0.45 ? 1 : growth < 0.8 ? 2 : 3;
    const trenchMask = s.dug ? connectedDigMask(plot, c, r) : 0; // Rebuild when a connecting trench is dug or silts in.
    const sig = `${s.tilled ? 1 : 0}${s.dug ? 1 : 0}${s.water ? 1 : 0}|${s.crop || ''}|${bucket}${s.ready ? 'r' : ''}|${trenchMask}`;
    const existing = v.tiles.get(key);
    if (existing && existing.sig === sig) return;
    disposeTile(v, key);
    if (!s.tilled && !s.dug) return;
    const assets = sharedAssets(), THREE = window.THREE;
    const y = num(deps.surfaceY?.(plot.area, c, r), 0);
    const objects = [];
    if (s.dug) {
      const material = window.TerrainTileMaterials?.resolveTileMat?.(plot.mapId, 'trench') || assets.pitMat; // Same PNG shade-fill as the player's trenches.
      const pit = new THREE.Mesh(worldUvSoilGeometry(assets.pit, c, r, trenchMask), material);
      pit.userData.ownGeometry = true; // disposeTile releases this tile's offset UV buffer.
      pit.userData.hobunjiStaticBatchable = true; // Static tile: drawn merged by FarmTileRenderBatches (js/farm-tile-render-batches.js).
      pit.position.set(c + 0.5, y, r + 0.5);
      objects.push(pit);
      if (s.water) {
        const water = new THREE.Mesh(assets.water, assets.waterMat);
        water.rotation.x = -Math.PI / 2;
        const x0 = trenchMask & 8 ? -0.5 : -0.4, x1 = trenchMask & 2 ? 0.5 : 0.4; // Extend water to any open west/east channel edge.
        const z0 = trenchMask & 1 ? -0.5 : -0.4, z1 = trenchMask & 4 ? 0.5 : 0.4; // Extend water to any open north/south edge.
        water.scale.set((x1 - x0) / 0.8, (z1 - z0) / 0.8, 1); // Shared 0.8 plane spans a continuous channel, not isolated puddles.
        water.position.set(c + 0.5 + (x0 + x1) / 2, y + 0.046, r + 0.5 + (z0 + z1) / 2);
        water.userData.hobunjiStaticBatchable = true; // Merged per cell by FarmTileRenderBatches (js/farm-tile-render-batches.js).
        water.userData.hobunjiStaticBatchFlat = true; // Transparent but never overlaps another plot's water: safe to draw as one.
        objects.push(water);
      }
    } else {
      const material = window.TerrainTileMaterials?.resolveTileMat?.(plot.mapId, 'tilled') || assets.tilledMat; // Reuse the authored canvas soil material, not a flat brown box.
      const patch = new THREE.Mesh(worldUvSoilGeometry(assets.patch, c, r), material);
      patch.userData.ownGeometry = true; // Always free this tile's own shifted UV geometry.
      patch.userData.hobunjiStaticBatchable = true; // Static tile: drawn merged by FarmTileRenderBatches (js/farm-tile-render-batches.js).
      patch.position.set(c + 0.5, y, r + 0.5);
      objects.push(patch);
      if (s.crop) {
        const built = deps.buildCropMesh?.(s.crop, growth, !!s.ready, c, r);
        if (built?.mesh) {
          built.mesh.position.set(c + 0.5, y + 0.05 + built.lift, r + 0.5);
          built.mesh.userData.ownGeometry = true;
          objects.push(built.mesh);
        }
      }
    }
    for (const object of objects) {
      v.group.add(object);
      window.HobunjiCropSpriteArt?.registerPlaceholder?.(object); // Only authored billboard crop anchors are accepted.
    }
    v.tiles.set(key, { objects, sig });
  }

  function refreshTile(plot, c, r) {
    if (!plot.grid && plot.area === deps?.getCurrentArea?.()) drawTile(plot, c, r);
  }

  // Draws every tile of this area's plots once the player is there (cheap when nothing changed: signatures compare).
  let lastSyncedArea = null, syncedVersion = 0;
  function syncVisuals(currentArea) {
    if (!currentArea) return;
    if (lastSyncedArea !== currentArea) { lastSyncedArea = currentArea; syncedVersion = 0; }
    if (syncedVersion > 0 && visuals.get(currentArea)?.group.parent !== deps?.getAreaScene?.(currentArea)) syncedVersion = 0; // Scene was rebuilt.
    if (syncedVersion > 0) return;
    let any = false;
    for (const plot of plotsById.values()) {
      if (plot.area !== currentArea || !plot.managed || plot.grid) continue;
      for (const t of plot.tiles) drawTile(plot, t.c, t.r);
      any = true;
    }
    if (any && visuals.get(currentArea)?.group.parent) syncedVersion = 1;
  }

  // ── Persistence ───────────────────────────────────────────────────────
  // NPC plot work changes state every few seconds in the background, and each
  // member save rewrites the whole hobunjiSaveMeta blob (tens of ms on a large
  // save). Changes coalesce for a minute; every other full save serializes these
  // plots too, and a hidden or closing page flushes immediately.
  const PLOT_SAVE_COALESCE_MS = 60000;
  function flushPendingSave() {
    if (!saveTimer) return;
    clearTimeout(saveTimer); saveTimer = 0;
    try { deps?.saveMemberWorldData?.(); } catch (_) {}
  }
  function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = 0; try { deps?.saveMemberWorldData?.(); } catch (_) {} }, PLOT_SAVE_COALESCE_MS);
  }
  window.addEventListener?.('pagehide', flushPendingSave);
  globalThis.document?.addEventListener?.('visibilitychange', () => { if (globalThis.document.hidden) flushPendingSave(); });
  function serialize() { return JSON.parse(JSON.stringify({ version: 1, states, rainedToday, work: budget()?.serialize?.() })); }
  function restore(saved) {
    states = saved && typeof saved === 'object' && saved.states && typeof saved.states === 'object' ? JSON.parse(JSON.stringify(saved.states)) : {};
    rainedToday = saved?.rainedToday === true;
    budget()?.restore?.(saved?.work); // Points used today, prepaid wages and the mining order travel with this member's field state.
    claims.clear(); claimedKeys.clear(); invalidateFamilyChores(); inactivePresentations.clear();
    for (const v of visuals.values()) for (const key of [...v.tiles.keys()]) disposeTile(v, key);
    syncedVersion = 0;
  }

  function inactivePresentationSnapshot(household) {
    const task = household.lastInactiveTask, entry = inactivePresentations.get(task.worker);
    return { characterId:household.characterId, task, presentation:entry?.stamp === task.stamp
      ? { target:entry.target, seconds:entry.seconds, done:entry.done } : null };
  }

  const api = {
    registersCropSpritePlaceholders: true, // Both gameplay crop producers now notify the sprite bridge.
    init, registerMap, registerFarmPlots, isManagedTile, onNewDay, serialize, restore, stageInactivePlotJobs, hasPlotAssignment: id => workerIds.has(id), hasFamilyChoreClaim: key => choreOwners.has(key),
    targetFor, inactiveTargetFor, isWorking, tick, onClockHour, workedSkippedHour: id => skippedWorkers.has(id), invalidateFamilyChores, invalidateFamilyChoreJobs: () => choreCache.clear(), // A completed production queue invalidates cached job discovery without dropping active claims.
    plots: () => [...plotsById.values()],
    snapshot: () => ({
      plots: [...plotsById.values()].map(p => ({ id: p.id, area: p.area, kind: p.kind, managed: p.managed, tiles: p.tiles.length, hours: p.hours })),
      claims: [...claims].map(([npc, c]) => ({ npc, ...c })),
      drawn: Object.fromEntries([...visuals].map(([areaId, v]) => [areaId, { tiles: v.tiles.size, meshes: v.group.children.length, attached: !!v.group.parent }])),
      inactivePresentation: (window.FarmAccess?.otherHouseholds?.() || []).filter(h => h.lastInactiveTask).map(inactivePresentationSnapshot), // Mobile diagnostics show the paid task and its last resolved stand target, without creating a claim.
      familyChores: [...familyClaims].map(([worker, claim]) => ({ worker, ...claim })), // Existing Dev Companion plot diagnostics include new chores.
      debug: { ...debug, latestChange: 'Paid inactive household jobs use the native NPC work destination and tool animation' },
    }),
    _test: { states: () => states, applyJob, jobsFor, pickJob, seedForTile, onNewDay, tick, rainShower },
  };
  window.NpcFarmPlots = api;
})();
