(() => {
  'use strict';

  // Persistent data-only marchers travel offscreen; nearby members use the
  // ordinary hostile return/travel state, just like Porakaneki residents.
  const CONFIG_URL = 'config/harlyao-night-march.json'; // Shared march tuning.
  const SPECIES_ID = 'harlyao'; // Forced army species.
  const DORMANT_AREA_PREFIX = '__harlyao_march_dormant__:'; // Skips parked rigs in hostile AI.
  const FALLBACK_CHUNK_TILES = 16; // Music/debug chunk coordinates only.
  const TICK_INTERVAL_S = 0.2; // Nearby planner cadence; native AI owns per-frame movement.
  const MIN_BLOCKED_RETRY_S = 1; // First cooldown after a failed emergence; prevents repeated avatar construction at blocked terrain.
  const MAX_BLOCKED_RETRY_S = 16; // Maximum retry delay while a blocked emergence neighborhood remains unchanged.
  const BLOCKED_NEIGHBORHOOD_TILES = 8; // Matches openPlacement's search extent, so a genuinely new neighborhood can retry immediately.
  const RESOURCE_FIELDS = ['health', 'maxHealth', 'stamina', 'maxStamina', 'footing', 'maxFooting', 'lastAttackAttemptAt', 'lastAttackReceivedAt']; // Logical resources retained across portrait retirement.
  const SCHEDULER_ID = 'harlyao-night-march'; // One shared frame subscription.
  let deps = null; // BanditCombat dependency seam.
  let cfg = null; // Shared config loaded once.
  let gangCfg = null; // Cached humanoid balance definitions.
  let buildPromise = null; // At most one portrait build is requested at a time.
  let buildGeneration = 0; // Cancels builds across dawn/day/zone changes.
  let tickAccum = 0; // Detailed planner elapsed seconds.
  let coarseAccum = 0; // Abstract travel elapsed seconds.
  const state = {
    day: null, zoneId: null, members: [], agents: [], commanderIndex: 0,
    visible: false, provoked: false, liveChunk: null, regrouping: false,
    reason: 'boot', builds: 0, wakes: 0, sleeps: 0, coarseTicks: 0,
    updateTicks: 0, lastUpdateAt: 0, tickOwner: 'uninstalled',
    simulationSeconds: 0, lastAreaId: null, abstractPlannerSkips: 0,
    blockedPlacements: 0, blockedBuildSkips: 0,
  }; // Single authority for identities, simulated positions, lifecycle and diagnostics.
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const chunkTiles = () => Number(window.WildernessChunks?.constants?.CHUNK_TILES) || FALLBACK_CHUNK_TILES;
  const chunkCount = tiles => Math.max(1, Math.ceil(Math.max(1, num(tiles, 1)) / chunkTiles()));
  const expectedMemberCount = () => Math.max(1, Math.floor(num(cfg?.memberCount, 20)));
  function civilDay() {
    // CalendarSystem.timeDebugSnapshot() formats dates, previews and checks UI; the beacon calls this accessor every render frame.
    // Its rawDay is the same calendar.day value, so prefer the live source without running the diagnostics pipeline.
    const liveDay = deps?.calendar?.day ?? window.calendar?.day; // Canonical absolute represented day, including the civil-midnight bridge.
    const numericDay = Number(liveDay); // Avoid treating a missing/null calendar as raw day zero.
    if (liveDay != null && Number.isFinite(numericDay)) return Math.max(1, Math.floor(numericDay));
    const snapshotDay = Number(window.CalendarSystem?.timeDebugSnapshot?.()?.rawDay); // Parser-time/test fallback before combat dependencies exist.
    return Math.max(1, Math.floor(Number.isFinite(snapshotDay) ? snapshotDay : 1));
  }

  function gameHour() {
    const raw = Number(window.CalendarSystem?.getHour?.()); // Same game clock used by weather/NPC scheduling.
    return Number.isFinite(raw) ? ((raw % 24) + 24) % 24 : 12;
  }

  function routeForDay(day, config = cfg) {
    const routes = config?.routesClockwise || []; // Config order is north → east → south → west.
    if (!routes.length) return null;
    return routes[(Math.max(1, Math.floor(Number(day) || 1)) - 1) % routes.length] || null;
  }

  function zoneDims(zoneId) {
    // Generated layout dimensions win over the small pre-generation zone definitions.
    const live = deps?.zoneLayouts?.get?.(zoneId) || window.zoneLayouts?.get?.(zoneId) || null;
    const def = deps?.EXTERIOR_ZONES?.[zoneId] || window.EXTERIOR_ZONES?.[zoneId] || null; // Fallback only for a zone with no live layout yet.
    return {
      cols: Math.max(1, Number(live?.cols) || Number(def?.cols) || 200),
      rows: Math.max(1, Number(live?.rows) || Number(def?.rows) || 200),
    };
  }

  function formationOffset(index, config = cfg) {
    const columns = Math.max(1, Math.floor(Number(config?.formation?.columns) || 4)); // Lateral files.
    const rows = Math.max(1, Math.floor(Number(config?.formation?.rows) || 5)); // Longitudinal ranks.
    const lateral = Math.max(0.5, Number(config?.formation?.lateralSpacingTiles) || 1.35); // File spacing.
    const longitudinal = Math.max(0.5, Number(config?.formation?.longitudinalSpacingTiles) || 1.2); // Rank spacing.
    const col = index % columns; // This member's file index.
    const row = Math.floor(index / columns) % rows; // This member's rank index.
    return { lateral: (col - (columns - 1) / 2) * lateral, longitudinal: (row - (rows - 1) / 2) * longitudinal };
  }

  function memberTile(anchor, offset, s, dims) {
    let col = anchor.col; // Formation-relative world tile X.
    let row = anchor.row; // Formation-relative world tile row/Z.
    if (s.route.axis === 'x') {
      col += offset.longitudinal * s.route.direction;
      row += offset.lateral;
    } else {
      col += offset.lateral;
      row += offset.longitudinal * s.route.direction;
    }
    return { col: clamp(col, 0.5, dims.cols - 1.5), row: clamp(row, 0.5, dims.rows - 1.5) };
  }

  function roster(index) {
    return window.MinionCombat.rollRoster(SPECIES_ID,
      index === 0 ? 'Harlyao Commander' : `Harlyao Marcher ${index + 1}`,
      { gender: 'male', equipmentSpeciesId: cfg?.equipment?.loadoutSpeciesId || 'harlyao-skeleton' });
  }

  function weapon(index) {
    const shapes = window.MinionCombat.defaultWeaponShapes; // One weapon-pool authority for skeletons and the spectral army.
    const shapeKey = shapes[index % shapes.length]; // Even deterministic distribution.
    const shape = deps?.HELD_SHAPE_DEFS?.[shapeKey] || {}; // Existing damage/animation metadata.
    const metalKey = cfg?.equipment?.weaponMetalKey || 'nativeCopper'; // Existing crafted material key.
    return {
      shapeKey,
      metalKey,
      weaponKey: deps?.craftedToolItemKey?.(shapeKey, metalKey) || shapeKey,
      attackTag: shape.dmgType || 'sharp',
    };
  }

  function ghostify(c) {
    const visual = cfg?.visuals || {}; // Shared blue-green translucent/emissive visual settings.
    const options = { color: visual.color, opacity: visual.opacity, emissiveIntensity: visual.emissiveIntensity }; // Ghostify input for body and weapon.
    window.Ghostify?.apply?.(c.avatarRef?.group, options);
    window.Ghostify?.apply?.(c._banditToolHolder, options);
    window.Ghostify?.apply?.(c._banditRangedToolHolder, options);
    if (c.avatarRef?.dispose && !c._harlyaoGhostDisposalWrapped) {
      const dispose = c.avatarRef.dispose; // Restore source materials before the canonical avatar/tool disposal path runs.
      c.avatarRef.dispose = function disposeHarlyaoAvatar(...args) {
        window.Ghostify?.restore?.(c.avatarRef.group, { disposeTextures: true });
        window.Ghostify?.restore?.(c._banditToolHolder, { disposeTextures: true });
        window.Ghostify?.restore?.(c._banditRangedToolHolder, { disposeTextures: true });
        return dispose.apply(this, args);
      };
      c._harlyaoGhostDisposalWrapped = true;
    }
    if (c.groundShadow?.material) {
      c.groundShadow.material.transparent = true;
      c.groundShadow.material.opacity = Math.min(0.16, Number(c.groundShadow.material.opacity) || 0.16);
    }
  }

  function memberVisualRoots(c) {
    return [c?.avatarRef?.group, c?.groundShadow, c?._banditToolHolder, c?._banditRangedToolHolder].filter(Boolean); // Shared root list used when parking/waking cached marchers and by on-demand complexity diagnostics.
  }

  function setMemberVisualAttachment(c, attached) {
    if (!c) return;
    const roots = memberVisualRoots(c); // All independently scene-attached roots created by BanditCombat.makeEntity.
    if (!attached) {
      for (const root of roots) root.parent?.remove?.(root); // Invisible Object3D trees still participate in Scene.updateMatrixWorld; parking removes that hidden transform cost entirely.
      return;
    }
    const scene = deps?.getActiveScene?.() || c.scene || null; // Current live scene wins after a wilderness rebuild/re-entry.
    if (!scene?.add) return;
    c.scene = scene;
    for (const root of roots) {
      if (root.parent === scene) continue;
      root.parent?.remove?.(root);
      scene.add(root);
    }
  }

  function hide(c) {
    if (!c) return;
    (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(c, `${DORMANT_AREA_PREFIX}${state.zoneId}`) : (c.areaId = `${DORMANT_AREA_PREFIX}${state.zoneId}`)); // Existing hostile area guard removes all offscreen AI/update cost.
    if (c.avatarRef?.group) c.avatarRef.group.visible = false;
    if (c.groundShadow) c.groundShadow.visible = false;
    if (c._banditToolHolder) c._banditToolHolder.visible = false;
    if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = false;
    setMemberVisualAttachment(c, false); // Also removes cached hidden rigs from Three's matrix traversal until the army wakes again.
    c.vx = 0;
    c.vy = 0;
  }

  function refreshMemberArea(c, zoneId) {
    if (!c || deps?.getCurrentArea?.() !== zoneId) return;
    const liveGrid = deps.getActiveGrid?.(); // Current live grid is authoritative after wilderness rebuilds/re-entry.
    const liveCols = Number(deps.getActiveCols?.()); // Current column count is used by place() clamping.
    const liveRows = Number(deps.getActiveRows?.()); // Current row count is used by place() clamping.
    if (liveGrid) c.areaGrid = liveGrid;
    if (Number.isFinite(liveCols) && liveCols > 0) c.areaCols = liveCols;
    if (Number.isFinite(liveRows) && liveRows > 0) c.areaRows = liveRows;
  }

  function openPlacement(c, tile) {
    if (!deps?.creatureCanEnterTile || deps.creatureCanEnterTile(c.def, tile.col * deps.TILE, tile.row * deps.TILE)) return tile;
    const col = Math.floor(tile.col), row = Math.floor(tile.row); // Search nearby tile centers using the same collision authority as native travel.
    for (let radius = 1; radius <= 8; radius++) {
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
        const candidate = { col: col + dx + 0.5, row: row + dy + 0.5 }; // Only allocation during a blocked spawn/wake, never per frame.
        if (deps.creatureCanEnterTile(c.def, candidate.col * deps.TILE, candidate.row * deps.TILE)) return candidate;
      }
    }
    return null;
  }

  function place(c, tile, zoneId) {
    refreshMemberArea(c, zoneId);
    tile = openPlacement(c, tile);
    if (!tile) { hide(c); return false; } // Keep the actor abstract if this neighborhood has no valid emergence tile.
    setMemberVisualAttachment(c, true); // Reattaches a parked cached rig only when this member is genuinely returning to the live army chunk.
    c.x = tile.col * deps.TILE;
    c.y = tile.row * deps.TILE;
    c.homeX = c.x;
    c.homeY = c.y;
    (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(c, zoneId) : (c.areaId = zoneId));
    c._travelPath = null;
    c._travelPathTarget = null;
    c._travelStuckT = 0; // A parked actor must not follow waypoints from its old physical location.
    const col = clamp(Math.floor(tile.col), 0, Math.max(0, c.areaCols - 1)); // Terrain sample column.
    const row = clamp(Math.floor(tile.row), 0, Math.max(0, c.areaRows - 1)); // Terrain sample row.
    const terrain = c.areaGrid?.[row]?.[col]; // Tile below this cached avatar.
    const sampled = terrain && deps.tileSurfaceYInArea ? Number(deps.tileSurfaceYInArea(terrain, zoneId)) : 0; // Current terrain elevation.
    const surface = Number.isFinite(sampled) ? sampled : 0;
    if (c.avatarRef?.group) {
      c.avatarRef.group.position.set(tile.col, surface + (c.halfHeight || 0.45), tile.row);
      c.avatarRef.group.visible = true;
    }
    if (c.groundShadow) {
      c.groundShadow.position.set(tile.col, surface + (deps.characterGroundShadowSurfaceOffset?.() || 0.01), tile.row);
      c.groundShadow.visible = true;
    }
    if (c._banditToolHolder) c._banditToolHolder.visible = true;
    c._harlyaoPlacement = { col: tile.col, row: tile.row, surfaceY: surface, sampleCol: col, sampleRow: row }; // Mobile diagnostics verify rendered feet against sampled terrain.
    return true;
  }


  function routeState(day = civilDay(), hour = gameHour(), config = cfg) {
    const route = routeForDay(day, config); // Daily rotation still owns which zone hosts the march.
    return { active: !!route && hour >= num(config?.activeHours?.start, 0) && hour < num(config?.activeHours?.end, 6), day, hour, route, zoneId: route?.zoneId || null };
  }

  // Cheap shared regional policy; independent of the army's proximity or rig count.
  function suppressesExterior(zoneId) {
    if (!cfg || !zoneId) return false;
    const route = routeForDay(civilDay()); // Use the existing nightly route, not a second calendar.
    if (route?.zoneId !== zoneId) return false;
    const hour = gameHour(); // Midnight inclusive, dawn exclusive.
    return hour >= num(cfg.activeHours?.start, 0) && hour < num(cfg.activeHours?.end, 6);
  }

  function shelterDen(actor, zone) {
    if (!actor.streamVisuals || actor.def?.isFlyingSpecies || actor.isBandit || actor.banditCompanion || actor.hiveKey || actor.tzatzulRoostId || actor.isWildPingdort || actor.tzatzulCapturedBy) return null;
    const dens = deps.zoneLayouts?.get?.(zone)?.dens || []; // Real, accessible den entrances only.
    let nearest = null, best = Infinity;
    for (const den of dens) {
      if (den.collapsed || den.turnoverStage === 'collapsed') continue;
      const key = zone + ':' + den.id;
      if (key === actor.denKey) return key;
      const x = (den.mouthAnchor?.x ?? den.x + (den.w || 1) / 2) * deps.TILE;
      const y = (den.mouthAnchor?.y ?? den.y + (den.h || 1) / 2) * deps.TILE;
      const distance = (actor.x - x) ** 2 + (actor.y - y) ** 2;
      if (distance < best) { best = distance; nearest = key; }
    }
    return nearest;
  }

  const transferFields = ['x','y','homeX','homeY','scene','areaGrid','areaCols','areaRows','denKey','denEntranceX','denEntranceY','state','_denHidden','wanderTarget','wanderT','grazingPatchId']; // Preserve real ecology and scene ownership on return.
  function returnFromDen(actor, saved) {
    if (!saved.denTransfer) return;
    window.WildlifeVisualLod?.releaseForAreaTransfer?.(actor);
    Object.assign(actor, saved.denTransfer);
    (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(actor, saved.parkedArea) : (actor.areaId = saved.parkedArea));
    actor.vx = actor.vy = 0;
    saved.denTransfer = null;
  }

  let denPlacementRetryAt = 0, lastShelterDen = null; // Avoid rescanning a full cave five times per second when it has reached capacity.
  function populateShelterDen(area) {
    const denKey = window.WildlifeSpawn?.denKeyForCavern?.(area);
    if (!denKey) return;
    const info = window.WildlifeSpawn?.marchShelterScene?.(area); // Published real cavern, never a pending building or exterior fallback.
    const scene = info?.scene, grid = info?.grid;
    if (!scene || !grid?.length || scene !== deps.getActiveScene?.()) return;
    const now = globalThis.performance?.now?.() ?? Date.now();
    if (lastShelterDen === area && now < denPlacementRetryAt) return;
    lastShelterDen = area; denPlacementRetryAt = now + 1500;
    const pending = [];
    for (const [actor, saved] of parkedExterior) {
      if (saved.denKey === denKey && !saved.denTransfer && actor.areaId === saved.parkedArea && actor.health > 0) pending.push([actor, saved]);
    }
    if (!pending.length) return;
    const occupied = [];
    for (const actor of deps.hostileObjects) if (actor.areaId === area && actor.health > 0) occupied.push(actor);
    const tiles = []; // Real walkable spaces, checked once on entry/new arrivals.
    for (let row = 1; row < grid.length - 1; row++) for (let col = 1; col < (grid[row]?.length || 0) - 1; col++) {
      const x = (col + .5) * deps.TILE, y = (row + .5) * deps.TILE;
      if (Math.hypot(x - deps.player.x, y - deps.player.y) < deps.TILE * 2) continue;
      tiles.push({ x, y });
    }
    // Start with spaces farther from the entrance/player, then fill toward it.
    tiles.sort((a,b)=>(Math.hypot(b.x-deps.player.x,b.y-deps.player.y)-Math.hypot(a.x-deps.player.x,a.y-deps.player.y)));
    for (const [actor, saved] of pending) {
      const collisionActor = { areaGrid: grid, visualModelWidth: actor.visualModelWidth }; // The real actor still owns its exterior grid until placement succeeds.
      const index = tiles.findIndex(p => deps.creatureCanEnterTile?.(actor.def, p.x, p.y, NaN, NaN, collisionActor) &&
        !occupied.some(other => Math.hypot(other.x - p.x, other.y - p.y) < deps.TILE * Math.max(.85, ((actor.visualModelWidth || .5) + (other.visualModelWidth || .5)) * .5)));
      if (index < 0) continue; // No collision-free room: retain that animal in abstract shelter.
      if (!window.WildlifeVisualLod?.releaseForAreaTransfer?.(actor)) continue;
      saved.roots.length = 0; // Old rig was disposed; LOD owns visibility for the replacement.
      const p = tiles.splice(index,1)[0];
      saved.denTransfer = Object.fromEntries(transferFields.map(key=>[key,actor[key]])); // Save the original fields only once per physical visit.
      (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(actor, area) : (actor.areaId = area));
      Object.assign(actor, { scene, areaGrid:grid, areaCols:deps.getActiveCols?.() || grid[0].length, areaRows:grid.length,
        x:p.x,y:p.y,homeX:p.x,homeY:p.y,denKey:null,denEntranceX:null,denEntranceY:null,state:'idle',_denHidden:false,wanderTarget:null,wanderT:0,grazingPatchId:null });
      occupied.push(actor); // The original actor, with the same genotype, health and loot identity, now occupies the den.
    }
  }

  const parkedExterior = new Map(); // Living actors retain their identity, resources and original visibility until dawn.
  function syncExteriorPopulation() {
    if (!deps?.hostileObjects || !cfg) return;
    const scheduled = routeState(); // Resolve the calendar once per planner tick.
    const zone = scheduled.zoneId, active = scheduled.active;
    for (const [actor, saved] of parkedExterior) {
      if (!deps.hostileObjects.has(actor) || actor.health <= 0) { parkedExterior.delete(actor); continue; }
      if (saved.denTransfer && (!active || saved.zone !== zone || actor.areaId !== deps.getCurrentArea?.())) returnFromDen(actor, saved);
      if (actor._wildlifeVisualsReleased) saved.roots.length = 0; // Do not retain released rig graphs through the shelter map.
      if (active && saved.zone === zone) continue;
      if (actor.areaId === saved.parkedArea) {
        (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(actor, saved.zone) : (actor.areaId = saved.zone));
        if (!actor._wildlifeVisualsReleased) for (const [root, visible] of saved.roots) root.visible = visible; // An inactive-area LOD release may have retired the old rig.
      }
      parkedExterior.delete(actor);
    }
    if (!active) { lastShelterDen = null; return; }
    if (!window.WildlifeSpawn?.denKeyForCavern?.(deps.getCurrentArea?.())) lastShelterDen = null;
    for (const actor of deps.hostileObjects) {
      if (actor.areaId !== zone || actor.health <= 0 || actor.isHarlyaoArmyMember || (actor.isCompanion && !actor.banditCompanion) || actor.isTribeHunter || actor.isPorakanekiHunter || actor.isOmgurkuHunter || parkedExterior.has(actor)) continue;
      const roots = [...memberVisualRoots(actor), actor._ringHud].filter(Boolean).map(root => [root, root.visible]); // Preserve individual hidden weapon/LOD flags.
      const parkedArea = '__harlyao_shelter__:' + zone; // Existing area guards omit these actors from simulation and targeting.
      parkedExterior.set(actor, { zone, parkedArea, roots, denKey: shelterDen(actor, zone), denTransfer: null });
      (window.ActorRegistry?.setActorArea ? window.ActorRegistry.setActorArea(actor, parkedArea) : (actor.areaId = parkedArea));
      actor.vx = actor.vy = 0;
      actor.targetCreature = null; actor.targetPlayer = false; actor._chunkCombatTarget = null;
      for (const [root] of roots) root.visible = false;
    }
    populateShelterDen(deps.getCurrentArea?.());
  }

  function forEachPiercingRoot(scene, visit) {
    if (!scene || !suppressesExterior(deps?.getCurrentArea?.())) return;
    for (const c of state.members) {
      if (c.health <= 0 || c.areaId !== state.zoneId) continue;
      for (const root of [c.avatarRef?.group, c._banditToolHolder, c._banditRangedToolHolder]) {
        if (root?.parent === scene && root.visible !== false) visit(root);
      }
    }
  }

  function routeEndpoints(s, dims) {
    const pad = clamp(num(cfg?.routeLane?.edgePaddingTiles, 2), 0.5, Math.min(dims.cols, dims.rows) * 0.5); // Safe start/end inset.
    const fraction = clamp(num(cfg?.routeLane?.crossAxisFraction, 0.5), 0, 1); // Authored cross-axis lane.
    const start = { col: pad + fraction * Math.max(0, dims.cols - 2 * pad), row: pad + fraction * Math.max(0, dims.rows - 2 * pad) }; // Entry point.
    const end = { ...start }; // Route exit; reaching it is optional before dawn.
    const key = s.route.axis === 'x' ? 'col' : 'row'; // Moving coordinate.
    const extent = key === 'col' ? dims.cols : dims.rows; // Full generated map extent.
    const trailDepth = Math.ceil((expectedMemberCount() - 1) / Math.max(1, num(cfg?.formation?.columns, 4))) * Math.max(0.5, num(cfg?.formation?.longitudinalSpacingTiles, 1.2)); // Keep trailing ranks inside the map instead of clamping them into the same entry tile.
    const inset = Math.min(extent * 0.5, pad + trailDepth); // Small maps still get a bounded starting point.
    start[key] = s.route.direction > 0 ? inset : extent - inset;
    end[key] = s.route.direction > 0 ? extent - pad : pad;
    return { start, end };
  }

  function resetForRoute(s) {
    if (state.day === s.day && state.zoneId === s.zoneId && state.agents.length) return;
    teardown('new-daily-route');
    state.day = s.day;
    state.zoneId = s.zoneId;
    state.provoked = false;
    state.commanderIndex = 0;
    state.regrouping = false;
    coarseAccum = 0;
    state.simulationSeconds = 0; // Per-route monotonic game-running seconds used for blocked-spawn retry delays.
    const dims = zoneDims(s.zoneId); // Actual generated dimensions.
    const { start } = routeEndpoints(s, dims); // New nights start at the entry, never at a clock-derived chunk.
    for (let index = 0; index < expectedMemberCount(); index++) {
      const offset = formationOffset(index); // Loose trailing ranks behind the commander.
      offset.longitudinal = index === 0 ? 0 : -Math.ceil(index / Math.max(1, num(cfg?.formation?.columns, 4))) * num(cfg?.formation?.longitudinalSpacingTiles, 1.2);
      if (index === 0) offset.lateral = 0;
      const tile = memberTile(start, offset, s, dims); // Clamped data-only spawn.
      state.agents.push({ id: `harlyao:${s.day}:${index}`, index, x: tile.col, y: tile.row, offset, entity: null, dead: false, target: tile, dormantSeconds: 0,
        placementRetryAt: 0, placementRetrySeconds: 0, failedPlacementTile: null }); // Retry fields belong to the logical member, not its short-lived visual rig.
    }
    state.reason = 'simulating';
  }

  function commander() {
    const current = state.agents[state.commanderIndex]; // Stable commander identity, independent of visible order.
    if (current && !current.dead) return current;
    const replacement = state.agents.find(agent => !agent.dead); // Surviving officer succeeds a slain commander.
    if (!replacement) return null;
    state.commanderIndex = replacement.index;
    return replacement;
  }

  function rememberResources(agent, c) {
    agent.resources = {}; // Only copied at retirement, never serialized or cloned every frame.
    for (const field of RESOURCE_FIELDS) if (Number.isFinite(c[field])) agent.resources[field] = c[field];
    agent.resources.afflictions = { ...(c.afflictions || {}) };
    agent.resources.exhaustion = { ...(c.exhaustion || {}) };
    if (c.rosterRecord) agent.roster = c.rosterRecord; // Preserve the generated appearance as well as the simulated identity.
  }

  function syncAgents() {
    for (const agent of state.agents) {
      const c = agent.entity; // Existing visible rig is authoritative until parked.
      if (!c) continue;
      if (!state.provoked && (c.health < c.maxHealth || c.hitFlashT > 0)) provoke(c.id);
      if (c.areaId === state.zoneId) { agent.x = c.x / deps.TILE; agent.y = c.y / deps.TILE; }
      if (c.health <= 0) agent.dead = true;
      if (c._banditDisposed || !deps.hostileObjects.has(c)) releaseEntity(agent, true); // World resets and corpse ownership can remove a rig outside this controller.
    }
  }

  function planFormation(s) {
    const leader = commander(); // Every follower targets this specific actor.
    if (!leader) return;
    let spread = 0; // Farthest follower controls regrouping, with hysteresis.
    for (const agent of state.agents) if (!agent.dead) spread = Math.max(spread, Math.hypot(agent.x - leader.x, agent.y - leader.y));
    const stop = Math.max(2, num(cfg?.formation?.regroupDistanceTiles, 9)); // Pause distance.
    const resume = clamp(num(cfg?.formation?.resumeDistanceTiles, 5), 1, stop); // Resume distance.
    state.regrouping = state.regrouping ? spread > resume : spread > stop;
    const dims = zoneDims(s.zoneId); // Bounds for trail slots and route endpoint.
    leader.target = state.regrouping ? { col: leader.x, row: leader.y } : routeEndpoints(s, dims).end;
    for (const agent of state.agents) {
      if (agent.dead || agent === leader) continue;
      // Once strung out, converge on the commander rather than an unreachable
      // rigid slot. Otherwise aim for a loose, trailing rank.
      agent.target = state.regrouping ? { col: leader.x, row: leader.y } : memberTile({ col: leader.x, row: leader.y }, agent.offset, s, dims);
    }
  }

  function speedFor(agent) {
    const speed = Math.max(0.1, num(cfg?.formation?.marchSpeedTilesPerSecond, 1.15)); // Shared detailed/abstract speed.
    return agent.index === state.commanderIndex ? speed : speed * Math.max(1, num(cfg?.formation?.followerCatchUpMultiplier, 1.2));
  }

  function advanceAbstract(agent, dt) {
    const dx = agent.target.col - agent.x, dy = agent.target.row - agent.y; // Target delta in tiles.
    const distance = Math.hypot(dx, dy); // Prevent zero-distance division.
    if (distance <= 0.15) return;
    const step = Math.min(distance, speedFor(agent) * dt); // No deadline-driven speed or clock snap.
    agent.x += dx / distance * step;
    agent.y += dy / distance * step;
  }

  function neutral(c, agent) {
    if (!c || c.health <= 0) return;
    c._harlyaoAggroRangePx ??= num(c.def?.aggroRangePx, deps.TILE * 6);
    c._harlyaoBaseMoveSpeed ??= num(c.def?.moveSpeed, 118);
    c.def.aggroRangePx = 0;
    c.def.moveSpeed = speedFor(agent) * deps.TILE;
    c.homeX = agent.target.col * deps.TILE;
    c.homeY = agent.target.row * deps.TILE;
    c.state = 'return'; // Shared travelCreatureToward owns pathing, facing, feet and animation.
    c.wanderTarget ??= { x: c.x, y: c.y };
    c.wanderTarget.x = c.x;
    c.wanderTarget.y = c.y;
    c.wanderT = 9999;
  }

  function simulationDistance(agent) {
    if (deps?.getCurrentArea?.() !== state.zoneId || !deps?.player || !(deps.TILE > 0)) return Infinity;
    return Math.hypot(agent.x - deps.player.x / deps.TILE, agent.y - deps.player.y / deps.TILE);
  }

  function shouldRender(agent) {
    const radius = Math.max(1, num(cfg?.behavior?.fullSimulationRadiusTiles, 18)); // Same bubble as Porakaneki.
    const release = Math.max(radius, num(cfg?.behavior?.fullSimulationReleaseRadiusTiles, 24)); // Prevent boundary flicker.
    return !agent.dead && simulationDistance(agent) <= (agent.entity?.areaId === state.zoneId ? release : radius);
  }

  function setHostile(c) {
    if (c._harlyaoProvoked) return;
    c._harlyaoProvoked = true; // Native combat/search owns the actor after the first provocation.
    c.homeX = c.x;
    c.homeY = c.y; // A distant route endpoint must not leash a newly provoked commander out of combat.
    c.def.aggroRangePx = c._harlyaoAggroRangePx || deps.TILE * 6;
    c.def.moveSpeed = c._harlyaoBaseMoveSpeed || c.def.moveSpeed;
    if (c.state !== 'chase') c.state = 'chase';
  }

  function provoke(reason) {
    if (state.provoked) return;
    state.provoked = true;
    state.reason = `provoked:${reason}`;
    for (const c of state.members) if (c?.health > 0) setHostile(c);
    window.__farmLog?.('[harlyao-march] Army provoked; surviving marchers defend their commander.', 'warn', 'wildlife');
  }

  function releaseEntity(agent, alreadyDisposed = false) {
    const c = agent.entity; // Cached rig being retired; data-only identity/position survives.
    if (!c) return;
    rememberResources(agent, c);
    deps?.hostileObjects?.delete?.(c);
    if (!alreadyDisposed && c.health > 0) window.BanditCombat?.discardEntity?.(c); // Dead bodies belong to CreatureDeath, including their eventual disposal.
    const index = state.members.indexOf(c); // Keep compatibility diagnostics limited to retained entities.
    if (index >= 0) state.members.splice(index, 1);
    agent.entity = null;
  }

  function teardown(reason) {
    buildGeneration++;
    for (const agent of state.agents) releaseEntity(agent);
    state.agents.length = 0;
    state.members.length = 0;
    state.visible = false;
    state.liveChunk = null;
    state.reason = reason;
  }

  const yieldFrame = () => typeof window.requestAnimationFrame === 'function'
    ? new Promise(resolve => window.requestAnimationFrame(resolve))
    : Promise.resolve(); // One-shot portrait-build yield; never owns a frame loop.

  async function materialize(agent, s) {
    if (buildPromise || !shouldRender(agent)) return;
    const failed = agent.failedPlacementTile; // Last emergence neighborhood that had no walkable tile.
    if (failed && state.simulationSeconds < agent.placementRetryAt
      && Math.max(Math.abs(agent.x - failed.col), Math.abs(agent.y - failed.row)) < BLOCKED_NEIGHBORHOOD_TILES) {
      state.blockedBuildSkips++;
      return; // Do not build/ghostify/dispose a full humanoid rig again just to rediscover the same blocked terrain.
    }
    const generation = buildGeneration; // Captured across asynchronous avatar construction.
    state.builds++;
    buildPromise = (async () => {
      gangCfg ||= await window.BanditCombat?.loadGangConfig?.();
      if (!gangCfg || !window.MinionCombat?.rollRoster || generation !== buildGeneration || !shouldRender(agent)) return;
      const w = weapon(agent.index); // Existing melee equipment pool.
      const c = await window.BanditCombat.makeEntity({ ...gangCfg, speciesWeights: { [SPECIES_ID]: 1 }, weaponShapePool: [w.shapeKey], weaponMetalKey: w.metalKey, rangedWeaponChanceByRank: { grunt: 0, lieutenant: 0, captain: 0 } }, 'grunt', 0, agent.x * deps.TILE, agent.y * deps.TILE, {
        zoneId: s.zoneId,
        rosterOverride: agent.roster || roster(agent.index),
        combatBuildSeed: agent.id, // Rebuilding a marcher cannot reroll its combat class or ability pool.
        defOverride: { label: agent.index === state.commanderIndex ? 'Harlyao Commander' : 'Harlyao Marcher', weaponKey: w.weaponKey, weaponShapeKey: w.shapeKey, weaponMetalKey: w.metalKey, attackTag: w.attackTag, rangedWeaponKey: null },
        extra: { isHarlyaoArmyMember: true, harlyaoArmyIndex: agent.index, harlyaoCommanderId: state.agents[state.commanderIndex]?.id, harlyaoWeaponShape: w.shapeKey },
      });
      if (!c) return;
      if (generation !== buildGeneration || !routeState().active || !shouldRender(agent)) { window.BanditCombat.discardEntity?.(c); return; }
      if (agent.resources) {
        Object.assign(c, agent.resources);
        c.afflictions = { ...agent.resources.afflictions };
        c.exhaustion = { ...agent.resources.exhaustion };
      }
      agent.roster = c.rosterRecord || agent.roster;
      agent.entity = c;
      state.members.push(c);
      ghostify(c);
      if (!place(c, { col: agent.x, row: agent.y }, s.zoneId)) {
        agent.failedPlacementTile = { col: agent.x, row: agent.y }; // Retry early only once this member reaches a genuinely different search neighborhood.
        agent.placementRetrySeconds = Math.min(MAX_BLOCKED_RETRY_S, Math.max(MIN_BLOCKED_RETRY_S, agent.placementRetrySeconds * 2));
        agent.placementRetryAt = state.simulationSeconds + agent.placementRetrySeconds;
        state.blockedPlacements++;
        releaseEntity(agent);
        return;
      }
      agent.failedPlacementTile = null; // A valid wake resets the exponential retry penalty.
      agent.placementRetrySeconds = 0;
      agent.placementRetryAt = 0;
      agent.x = c.x / deps.TILE;
      agent.y = c.y / deps.TILE;
      neutral(c, agent);
      if (state.provoked) setHostile(c);
      deps.hostileObjects.add(c);
      state.reason = 'member-materialized';
      await yieldFrame();
    })().catch(error => {
      state.reason = `build-error:${error.message}`;
      window.__farmLog?.(`[harlyao-march] ${state.reason}`, 'warn', 'wildlife');
    }).finally(() => { buildPromise = null; });
    return buildPromise;
  }

  function update(dt) {
    if (deps?.isPaused?.() || deps?.isGameStarted?.() === false || window.DevTestingSwitchbox?.flags?.noNpcBehavior) return;
    tickAccum += clamp(num(dt), 0, 0.5); // Browser stalls never become map-length teleports.
    if (tickAccum < TICK_INTERVAL_S) return;
    const step = tickAccum; // Real elapsed time, independent of game-clock deadlines.
    tickAccum = 0;
    state.updateTicks++;
    state.lastUpdateAt = num(globalThis.performance?.now?.(), Date.now());
    if (!deps || !cfg) return;
    syncExteriorPopulation(); // Park newly arrived exterior actors before the native hostile tick.
    state.simulationSeconds += step;
    const s = routeState(); // Clock only decides presence and daily zone.
    if (!s.active) {
      if (state.agents.length) teardown('daylight');
      return;
    }
    resetForRoute(s);
    const currentAreaId = deps.getCurrentArea?.(); // One area lookup per planner pass, shared by retention and remote simulation.
    if (state.lastAreaId !== currentAreaId) {
      if (currentAreaId === s.zoneId) {
        for (const agent of state.agents) agent.placementRetryAt = 0; // Re-entering the marching zone allows an immediate collision recheck.
      }
      state.lastAreaId = currentAreaId;
    }
    coarseAccum += step;
    const interval = Math.max(0.2, num(cfg?.behavior?.offChunkTickSeconds, 1)); // Authored batch cadence for data-only marchers.
    const coarseStep = coarseAccum >= interval ? coarseAccum : 0; // Retain exact elapsed travel time across skipped planner passes.
    if (coarseStep) { coarseAccum = 0; state.coarseTicks++; }
    if (currentAreaId !== s.zoneId && state.members.length === 0 && !coarseStep) {
      state.abstractPlannerSkips++;
      return; // No live enemies/rigs to maintain: one remote pass per abstract travel step is sufficient.
    }
    syncAgents();
    planFormation(s);
    const dormantRelease = Math.max(1, num(cfg?.behavior?.dormantEntityReleaseSeconds, 3)); // Short retirement when the zone itself is left.
    const sameZoneRelease = Math.max(dormantRelease, num(cfg?.behavior?.sameZoneDormantEntityReleaseSeconds, 12)); // Keep detached rigs warm during brief radius crossings.
    const releaseDelay = currentAreaId === s.zoneId ? sameZoneRelease : dormantRelease;
    state.visible = false;
    for (const agent of state.agents) {
      if (agent.dead) continue;
      const c = agent.entity; // Optional nearby detailed representation.
      if (shouldRender(agent)) {
        agent.dormantSeconds = 0;
        if (!c) {
          if (coarseStep) advanceAbstract(agent, coarseStep); // Travel continues while a portrait waits in the build queue.
          materialize(agent, s);
          continue;
        }
        if (c.areaId !== s.zoneId) {
          if (!place(c, { col: agent.x, row: agent.y }, s.zoneId)) {
            if (coarseStep) advanceAbstract(agent, coarseStep);
            continue;
          }
          agent.x = c.x / deps.TILE;
          agent.y = c.y / deps.TILE;
          state.wakes++;
        }
        if (state.provoked) setHostile(c); else neutral(c, agent);
        c.harlyaoCommanderId = commander()?.id || null;
        state.visible = true;
      } else {
        if (c?.areaId === s.zoneId) { hide(c); state.sleeps++; }
        agent.dormantSeconds += step;
        if (c && agent.dormantSeconds >= releaseDelay) releaseEntity(agent);
        if (coarseStep) advanceAbstract(agent, coarseStep);
      }
    }
    const leader = commander(); // Also updates music's compatibility chunk to the real simulated position.
    state.liveChunk = leader ? { cx: Math.floor(leader.x / chunkTiles()), cz: Math.floor(leader.y / chunkTiles()) } : null;
  }

  function commanderTarget() {
    const leader = commander(); // Cheap target accessor used by the beacon, without allocating a whole debug snapshot.
    if (!leader) return null;
    const hour = gameHour(); // The installed route already owns the day; the per-frame beacon needs only the active-hour gate.
    if (hour < num(cfg?.activeHours?.start, 0) || hour >= num(cfg?.activeHours?.end, 6)) return null;
    const c = leader.entity; // Native movement may have advanced since the last planner tick.
    const live = c?.health > 0 && c.areaId === state.zoneId;
    const x = live ? c.x / deps.TILE : leader.x, z = live ? c.y / deps.TILE : leader.y; // Target always points at this actor.
    return { id: leader.id, index: leader.index, zoneId: state.zoneId, x, z, col: Math.floor(x), row: Math.floor(z), surfaceY: live ? num(c.avatarRef?.group?.position?.y) - num(c.halfHeight) : undefined, simulated: !live };
  }
  function placementDebug() {
    const c = state.members.find(member => member && member.health > 0 && member.areaId === state.zoneId && member.avatarRef?.group?.visible);
    if (!c?.avatarRef?.group || !deps?.TILE) return null;
    const feetY = Number(c.avatarRef.group.position.y) - (Number(c.halfHeight) || 0); // Rendered feet should equal sampled surface exactly.
    const tile = c.areaGrid?.[Math.floor(c.y / deps.TILE)]?.[Math.floor(c.x / deps.TILE)]; // Sample current feet rather than the old spawn tile.
    const surfaceY = tile ? Number(deps.tileSurfaceYInArea?.(tile, state.zoneId)) : NaN;
    return {
      member: c.harlyaoArmyIndex ?? 0,
      simX: c.x / deps.TILE,
      simZ: c.y / deps.TILE,
      renderX: Number(c.avatarRef.group.position.x),
      renderZ: Number(c.avatarRef.group.position.z),
      feetY,
      surfaceY: Number.isFinite(surfaceY) ? surfaceY : null,
      groundErrorY: Number.isFinite(surfaceY) ? feetY - surfaceY : null,
    };
  }

  function glowSource() {
    if (!state.visible || !deps?.TILE || !cfg) return null;
    let x = 0; // Sum of visible member world X/tile units.
    let y = 0; // Sum of visible member rendered height.
    let z = 0; // Sum of visible member world Z/tile units.
    let n = 0; // Visible member count used for centroid.
    for (const c of state.members) {
      if (!c || c.health <= 0 || c.areaId !== state.zoneId || !c.avatarRef?.group?.visible) continue;
      x += c.x / deps.TILE;
      y += (c.avatarRef.group.position.y || 0) + 0.35;
      z += c.y / deps.TILE;
      n++;
    }
    if (!n) return null;
    const distance = Math.hypot(x / n - deps.player.x / deps.TILE, z / n - deps.player.y / deps.TILE); // Nearby bodies pierce darkness without lighting the terrain.
    const glow = clamp((distance - 8) / 6, 0, 1); // Fade the halo in between 8 and 14 tiles, never out at long range.
    if (glow <= 0) return null;
    return {
      x: x / n,
      y: y / n,
      z: z / n,
      keepVisibleAtDistance: true,
      radiusTiles: Number(cfg.visuals?.formationGlowRadiusTiles) || 4.2,
      intensity: (Number(cfg.visuals?.formationGlowIntensity) || 0.78) * glow,
      color: cfg.visuals?.color || '#4fd9c6',
    };
  }

  async function loadConfig() {
    try {
      const response = await fetch(CONFIG_URL); // One-time route/equipment configuration load.
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      cfg = await response.json();
      state.reason = 'config-ready';
      return cfg;
    } catch (error) {
      state.reason = `config-error:${error.message}`;
      window.__farmLog?.(`[harlyao-march] config load failed: ${error.message}`, 'warn', 'wildlife');
      return null;
    }
  }

  function installBanditCombat(api = window.BanditCombat) {
    if (!api || typeof api.init !== 'function') return false;
    if (api.__harlyaoMarchInitWrapped) return true;
    const original = api.init.bind(api); // Preserves BanditCombat init while sharing its exact deps object.
    api.init = function harlyaoMarchBanditInit(injected) {
      deps = injected;
      return original(injected);
    };
    api.__harlyaoMarchInitWrapped = true;
    return true;
  }

  function installCampTick(api = window.BanditCamps) {
    if (!api || typeof api.updateCampBanners !== 'function') return false;
    if (api.updateCampBanners.__harlyaoMarchWrapped) return true;
    const original = api.updateCampBanners.bind(api); // Existing cheap pre-updateHostiles seam used by wilderness bandit LOD too.
    const wrapped = function harlyaoMarchTick(dt) {
      if (state.tickOwner !== 'RuntimeFrameScheduler') update(dt);
      return original(dt);
    };
    wrapped.__harlyaoMarchWrapped = true;
    api.updateCampBanners = wrapped;
    return true;
  }

  function watchNamespace(name, installer) {
    if (installer(window[name])) return;
    const descriptor = Object.getOwnPropertyDescriptor(window, name); // Leaves non-configurable host/test globals alone.
    if (descriptor && !descriptor.configurable) return;
    if (typeof descriptor?.set === 'function') {
      Object.defineProperty(window, name, {
        configurable: true, enumerable: descriptor.enumerable ?? true,
        get() { return descriptor.get?.call(window); },
        set(value) { descriptor.set.call(window, value); installer(descriptor.get ? descriptor.get.call(window) : value); },
      });
      return;
    }
    let assigned = descriptor?.value; // Holds future parser-time namespace assignment until installer can wrap it.
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get: () => assigned,
      set(value) {
        assigned = value;
        Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value });
        installer(value);
      },
    });
  }

  function visualComplexitySnapshot() {
    const geometries = new Set(); // Unique Harlyao geometry resources represented by all cached member visual roots.
    const materials = new Set(); // Unique Harlyao material resources represented by all cached member visual roots.
    let roots = 0; // Total avatar/shadow/tool roots owned by cached army members.
    let attachedRoots = 0; // Roots currently attached to a scene and therefore participating in Scene.updateMatrixWorld.
    let visibleRoots = 0; // Attached roots whose root-level visibility is enabled.
    let nodes = 0; // Object3D nodes beneath attached roots; direct proxy for matrix-hierarchy work.
    let meshes = 0; // Renderable mesh nodes beneath attached roots.
    let skinnedMeshes = 0; // Skinned portrait planes, a relatively expensive subset of the mesh count.
    for (const c of state.members) {
      if (!c) continue;
      for (const root of memberVisualRoots(c)) {
        roots++;
        if (!root.parent) continue;
        attachedRoots++;
        if (root.visible !== false) visibleRoots++;
        const visit = object => {
          nodes++;
          if (!object?.isMesh) return;
          meshes++;
          if (object.isSkinnedMesh) skinnedMeshes++;
          if (object.geometry) geometries.add(object.geometry);
          const list = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of list) if (material) materials.add(material);
        };
        if (typeof root.traverse === 'function') root.traverse(visit);
        else visit(root);
      }
    }
    return {
      membersCached: state.members.length,
      membersAlive: state.members.filter(c => c?.health > 0).length,
      armyVisible: state.visible,
      roots,
      attachedRoots,
      visibleRoots,
      attachedNodes: nodes,
      attachedMeshes: meshes,
      attachedSkinnedMeshes: skinnedMeshes,
      uniqueGeometries: geometries.size,
      uniqueMaterials: materials.size,
    };
  }


  function installRuntimeTick() {
    if (!window.RuntimeFrameScheduler?.register) return false;
    window.RuntimeFrameScheduler.register(SCHEDULER_ID, frame => update(num(frame?.deltaMs) / 1000), {
      phase: 'pre-game', owner: 'HarlyaoNightMarch',
      description: 'Steers the commander-led spectral army and promotes nearby simulated marchers before native hostile travel.',
    });
    state.tickOwner = 'RuntimeFrameScheduler';
    return true;
  }

  function debugSnapshot() {
    const s = cfg ? routeState() : null; // Same lifecycle authority as update.
    const target = commanderTarget(); // Stable exact moving target for diagnostics and music.
    return {
      configReady: !!cfg, depsReady: !!deps, day: state.day, zoneId: state.zoneId,
      scheduled: s?.active ? { zoneId: s.zoneId, direction: s.route.directionLabel, hour: s.hour, chunk: state.liveChunk } : null,
      playerChunk: deps?.player ? { cx: Math.floor(deps.player.x / deps.TILE / chunkTiles()), cz: Math.floor(deps.player.y / deps.TILE / chunkTiles()) } : null,
      liveChunk: state.liveChunk, liveAnchor: target, commander: target,
      placement: placementDebug(), expectedMembers: expectedMemberCount(),
      building: !!buildPromise, membersCached: state.members.length,
      membersAlive: state.agents.filter(agent => !agent.dead).length,
      detailedMembers: state.members.filter(c => c.health > 0 && c.areaId === state.zoneId).length,
      visible: state.visible, provoked: state.provoked, regrouping: state.regrouping,
      builds: state.builds, wakes: state.wakes, sleeps: state.sleeps,
      coarseTicks: state.coarseTicks, updateTicks: state.updateTicks,
      abstractPlannerSkips: state.abstractPlannerSkips, blockedPlacements: state.blockedPlacements,
      blockedBuildSkips: state.blockedBuildSkips,
      lastUpdateAt: state.lastUpdateAt, tickOwner: state.tickOwner, reason: state.reason,
      parkedExterior: parkedExterior.size,
      latestChange: 'Spectral replay pierces darkness; distant-only formation halo; exterior actors shelter during the march.',
      agents: state.agents.map(agent => ({ id: agent.id, index: agent.index, x: agent.x, y: agent.y, dead: agent.dead, target: agent.target })),
    };
  }

  window.HarlyaoNightMarch = Object.freeze({
    update, loadConfig, commanderTarget, visualComplexitySnapshot, suppressesExterior, syncExteriorPopulation, forEachPiercingRoot,
    // Prevent an exterior scene from being evicted while a transfer retains its
    // live grid/scene references; release this narrow pin as soon as shelter ends.
    pinsShelterZone: zone => { for (const saved of parkedExterior.values()) if (saved.zone===zone) return true; return false; },
    beforeDenDiscard: area => { for (const [actor,saved] of parkedExterior) if (saved.denTransfer && actor.areaId===area && actor.health>0 && deps.hostileObjects.has(actor)) returnFromDen(actor,saved); },
    hasShelteredNativePack: denKey => { for (const [actor,saved] of parkedExterior) if (actor.health>0 && saved.denTransfer?.denKey===denKey) return true; return false; }, // Cave rebuilds must not create duplicates while a real native pack is inside.
    provoke: () => provoke('debug'), debugSnapshot,
    formatDebug: () => {
      const d = debugSnapshot(); // Copyable mobile report uses the existing Pixel Probe surface.
      return `Harlyao march: ${d.latestChange} commander=${d.commander?.id || '-'} position=${d.commander ? `${d.commander.x.toFixed(2)},${d.commander.z.toFixed(2)}` : '-'} alive=${d.membersAlive} detailed=${d.detailedMembers} regrouping=${d.regrouping} ticks=${d.updateTicks}/${d.coarseTicks} skipped=${d.abstractPlannerSkips} blocked=${d.blockedPlacements}/${d.blockedBuildSkips} owner=${d.tickOwner} reason=${d.reason}`;
    },
    __test: Object.freeze({ routeForDay, routeState, chunkCount, formationOffset }),
  });
  watchNamespace('BanditCombat', installBanditCombat);
  if (!installRuntimeTick()) watchNamespace('BanditCamps', installCampTick);
  loadConfig();
  window.Ghostify?.registerGlowSource?.(glowSource);
})();
