(() => {
  'use strict';

  // Porakaneki wilderness camp network.
  //
  // Every generated wilderness map receives one hunting camp per rival tribe,
  // at opposing ends of the map. A separate large camp contains the named chief plus
  // a larger procedural population and migrates between wilderness maps when
  // CalendarSystem's regional season changes. Small camps stay put for the
  // whole Tothal generation.
  //
  // Generated residents use the same loose planner-like neutral behavior as the
  // previous single-camp implementation: hunt, wander, socialize, investigate
  // nearby stimuli, or drift around home. Full humanoid/combat simulation exists
  // while an individual is inside a distance-based player bubble; a wider exit
  // radius provides hysteresis so crossing an arbitrary tile/chunk boundary can
  // never make a nearby resident disappear. Everywhere else the character is an
  // abstract position/activity updated every few seconds.
  //
  // Porakaneki Avengers: a tribe whose config has an `avengers` block also
  // keeps one small band of mounted riders (a Porakaneki seated on a Nazgraku,
  // see omgurku-species-runtime.js MOUNTS) at the first hunting camp of every
  // wilderness map. They are ordinary camp residents with role 'avenger' whose
  // planner rides out after the rival tribe's travelling hunters and kills
  // them: off-screen as an abstract slay, near the player through the normal
  // rival-tribe ecology fight among live actors around the player.
  const BENCHLOG_KEY = 'benchlog'; // Used by camp log rendering and the shared NPC seating stations.
  const BONFIRE_KEY = 'bonfire'; // Used to select the shared 2x2 large-fire furniture instead of the old one-tile campfire.
  const TICK_INTERVAL_S = 0.20; // Neutral planner/LOD cadence; actual entity movement/render/combat stays in the normal hostile loop.
  const PROVOKE_SECONDS = 45; // Temporary same-camp self-defense window after an assault without permanent Favor loss.
  const DORMANT_ENTITY_RELEASE_S = 3; // Grace period before a hidden off-radius/sleeping hunter's real entity is torn down.
  const MIN_HUNTING_CAMPS_PER_ZONE = 1; // Hard ecology floor: every wilderness zone keeps at least one ordinary hunting camp per tribe.
  const GIFT_REACH_TILES = 2; // Maximum player-to-hunter range for the interaction-only gifting proxy; matches the action bar's lookup radius.

  const NIGHT_CAMP_LIMIT=3; // Combined rival-tribe cap per zone.
  const NIGHT_HOME_RANGE=20, NIGHT_JOIN_RANGE=24, NIGHT_SEARCH_RANGE=14; // Bedtime planner distances, in tiles.
  const NIGHT_RETRY_MS=4000, NIGHT_SITE_CHECKS=12; // Site search throttle and candidate budget.
  let nextGlobalNightAttempt=0; // Spread expensive placement attempts across both tribes and all zones.
  let nextNightRouteAt=0; // Global budget for the occasional blocked live hunter route search.

  let combatDeps = null; // Captured from BanditCombat.init; movement/scenes/terrain/tools/hostileObjects. Shared by every tribe.
  let schedulingDeps = null; // Captured from NpcScheduling.init; live named-chief walkers. Shared by every tribe.
  const burnedTentIds = new Set(); // World/cycle-scoped hunting tent destruction ledger.
  let burnIdentity = null, burnWorld = null, burnCycle = 0, burnDirty = false, nextBurnSave = 0;
  const rescueAssignments = new Map(); // One live rescuer per downed target, allocated only while rescue is needed.
  let simulationOwnsRescueClock = false; // Production uses gameLoop dt; standalone planners retain their original tick adapter.
  let rescueRetries = new WeakMap(); // Short per-rescuer backoff when a physical approach is blocked.
  const RESCUE_REACH_TILES = 1.8, RESCUE_STALL_S = 3; // Reach and no-progress limits for the existing movement planner.
  const tribeRuntimes = []; // Every created tribe, in creation order; later tribes place their camps around earlier tribes' sites.

  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  function markOutline(root) {
    root?.traverse?.(child => {
      if (!child?.isMesh || child.userData?.noOutline === true) return;
      child.layers?.enable?.(1);
    });
  }
  const nowMs = () => typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const rand = () => {
    const value = combatDeps?.rnd?.();
    return Number.isFinite(value) ? value : Math.random();
  };
  function currentArea() { return combatDeps?.getCurrentArea?.() || null; }
  function gameHour() {
    const value = Number(window.CalendarSystem?.getHour?.());
    return Number.isFinite(value) ? ((value % 24) + 24) % 24 : 12;
  }
  function gameDay() {
    const calendar = window.CalendarSystem; // Live raw simulation day for every hunter update.
    const raw = Number(calendar?.getRawDay ? calendar.getRawDay() : calendar?.timeDebugSnapshot?.()?.rawDay);
    if (Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
    return Math.max(0, Math.floor(Number(combatDeps?.calendar?.day ?? 0) || 0));
  }
  function generationYear() {
    const year = Number(window.CalendarSystem?.tothalCycle?.());
    return Number.isFinite(year) ? Math.max(1, Math.floor(year)) : 1;
  }
  function loadTentBurns() {
    const world = window.__hobunjiPlayerProfile?.worldId;
    if (!world || !window.WorldMetaStore?.loadTribalTentBurns || window.CalendarSystem?.isInitialized?.() === false) return;
    const cycle = generationYear(), identity = world + '|' + cycle; // Reload only at a world/generation boundary.
    if (identity === burnIdentity) return;
    if (burnDirty && burnIdentity) window.__farmLog?.('[tribal-camps] Previous world/cycle had an unsaved tent burn.', 'warn');
    burnIdentity = identity; burnWorld = world; burnCycle = cycle; burnDirty = false; nextBurnSave = 0;
    rescueAssignments.clear(); rescueRetries = new WeakMap(); // Never retain a rescue across worlds.
    burnedTentIds.clear();
    const saved = window.WorldMetaStore.loadTribalTentBurns(world);
    if (saved?.cycle === cycle && Array.isArray(saved.tents)) {
      for (const key of saved.tents) if (typeof key === 'string') {
        // Normalize receipts written before the fallback/ordinary slot identity was unified.
        burnedTentIds.add(key.replace(/(_small_[^:]+)_minimum(?=:|_)/g,'$1_0'));
      }
    }
  }
  function flushTentBurns() {
    if (!burnDirty || !burnWorld || window.__hobunjiPlayerProfile?.worldId !== burnWorld || nowMs() < nextBurnSave) return;
    nextBurnSave = nowMs() + 5000; // Retry failed writes without per-frame storage traffic.
    const capture = window.BanditCamps?.campMemberCapture?.(); // Same member serializer used for bandit camp rewards.
    if (window.WorldMetaStore?.saveTribalTentBurns?.(burnWorld, {cycle:burnCycle,tents:[...burnedTentIds]},capture)) burnDirty = false;
    else window.__farmLog?.('[tribal-camps] Tent destruction save failed; retrying.', 'warn');
  }
  function tentBurnKey(camp, prop) {
    // A failed ordinary placement and its protected minimum fallback are the same logical hunting camp.
    const campId=camp.kind==='small'?camp.id.replace(/_(?:minimum|0)$/,'_0'):camp.id;
    const propId=prop.id.startsWith(camp.id+'_')?campId+prop.id.slice(camp.id.length):prop.id;
    return campId+':'+propId;
  }
  function isPlayerRescueTarget(target) {
    return target === (window.ActorRegistry?.getLocalPlayer?.() || combatDeps?.player) || window.ActorRegistry?.isPlayer?.(target) === true;
  }
  function rescueTargetValid(target) {
    if (!target || target.tzatzulCapturedBy || target._inCutscene || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return false;
    const local = window.ActorRegistry?.getLocalPlayer?.() || combatDeps?.player;
    if (target === local) return !!window.PlayerDowned?.isDowned?.();
    if (window.ActorRegistry?.isPlayer?.(target)) return !window.ActorRegistry.isElsewhere(target, currentArea()) && !!window.RemotePlayerState?.isDowned?.(target);
    return !!window.CompanionDowned?.isDowned?.(target) && (!target.areaId || target.areaId === currentArea());
  }
  function rescueContactValid(entity, assignment) {
    const target = assignment.target;
    return assignment.inContact && !window.DevTestingSwitchbox?.flags?.noNpcBehavior &&
      entity.health > 0 && !entity._deathTransitionStarted && !entity.tzatzulCapturedBy && !entity._cliffClimb?.obstacleHop &&
      entity.areaId === currentArea() && entity.avatarRef?.group?.visible !== false &&
      !entity.prone && !(entity.knockbackT > 0) && !window.Combat?.isStaggered?.(entity) &&
      entity.health >= assignment.lastHealth && rescueTargetValid(target) &&
      Math.hypot(entity.x - target.x, entity.y - target.y) <= combatDeps.TILE * RESCUE_REACH_TILES &&
      (!Number.isFinite(entity.physicalFeetY) || !Number.isFinite(target.physicalFeetY) || Math.abs(entity.physicalFeetY - target.physicalFeetY) < .9);
  }
  function refreshRescueAssignments() {
    const local = window.ActorRegistry?.getLocalPlayer?.() || combatDeps?.player;
    const remotePlayers = window.ActorRegistry?.getPlayers?.() || []; // Existing registered player roster; no world scan.
    const hasRemoteDown = remotePlayers.some(p => p !== local && window.RemotePlayerState?.isDowned?.(p) && rescueTargetValid(p));
    if (!window.PlayerDowned?.isDowned?.() && !window.CompanionDowned?.hasDowned?.() && !hasRemoteDown) {
      if(rescueAssignments.size)rescueAssignments.clear();
      return; // The ordinary planner allocates no rescue roster in healthy gameplay.
    }
    const targets = []; // Player first, then their actual live downed companions.
    if (window.PlayerDowned?.isDowned?.() && rescueTargetValid(local)) targets.push(local);
    for (const remote of remotePlayers) if (remote !== local && rescueTargetValid(remote)) targets.push(remote);
    if (window.CompanionDowned?.hasDowned?.()) {
      for (const pet of window.CompanionDowned.liveDownedActors?.() || []) if (rescueTargetValid(pet)) targets.push(pet);
    }
    if (!targets.length) { if (rescueAssignments.size) rescueAssignments.clear(); return; }
    if (window.HarlyaoNightMarch?.suppressesExterior?.(currentArea())) { rescueAssignments.clear(); return; }
    const roster = combatDeps?.hostileObjects; // Only actual currently registered humanoids can take a rescue.
    const eligible = entity => entity?.health > 0 && !entity._deathTransitionStarted && !entity.tzatzulCapturedBy &&
      entity.avatarRef?.group?.visible && entity.areaId===currentArea() && local &&
      Math.hypot(entity.x-local.x,entity.y-local.y)<=ecologyRadiusTiles*combatDeps.TILE &&
      tribeRuntimes.find(runtime => runtime.tribeId === tribeOf(entity))?.canRescue(entity);
    const inRoster = entity => typeof roster?.has==='function'?roster.has(entity):!!roster?.includes?.(entity);
    const canApproach = (entity,target) => Math.hypot(entity.x-target.x,entity.y-target.y) <= ecologyRadiusTiles * combatDeps.TILE &&
      !(rescueRetries.get(entity)?.target === target && rescueRetries.get(entity).until > nowMs());
    const claimed = new Set(); // Preserve progress and avoid multiple rescuers competing for one victim.
    for (const [entity, assignment] of rescueAssignments) {
      if (!targets.includes(assignment.target) || !inRoster(entity) || !eligible(entity) || !canApproach(entity,assignment.target) || claimed.has(assignment.target)) rescueAssignments.delete(entity);
      else claimed.add(assignment.target);
    }
    for (const target of targets) {
      if (claimed.has(target)) continue;
      let closest = null, best = Infinity;
      for (const entity of roster || []) {
        if (rescueAssignments.has(entity) || !eligible(entity) || !canApproach(entity,target)) continue;
        const distance = Math.hypot(entity.x-target.x,entity.y-target.y);
        if (distance < best) { closest=entity; best=distance; }
      }
      // An urgent player bleed-out outranks an existing pet rescue when no other hunter is available.
      if (!closest && isPlayerRescueTarget(target)) {
        for (const [entity,assignment] of rescueAssignments) {
          if (isPlayerRescueTarget(assignment.target) || !canApproach(entity,target)) continue;
          const distance = Math.hypot(entity.x-target.x,entity.y-target.y);
          if (distance < best) { closest=entity; best=distance; }
        }
      }
      if (closest) rescueAssignments.set(closest,{target,progress:0,stalledS:0,approachS:0,lastX:closest.x,lastY:closest.y,lastHealth:closest.health,started:false});
    }
  }
  function currentSeasonName() {
    try { return String(window.CalendarSystem?.currentSeason?.()?.name || 'Stormtide'); }
    catch { return 'Stormtide'; }
  }
  function hashSeed(text) {
    let h = 2166136261 >>> 0;
    for (const ch of String(text || '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function seededRng(text) {
    let a = hashSeed(text) || 0x9e3779b9;
    return () => {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      let t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  // One cached, shared schedule per zone: both tribes agree on the quiet/overlap window.
  const expeditionSchedules = new Map();
  function zoneExpedition(zoneId, day = gameDay(), hour = gameHour(), year = generationYear()) {
    const slot = Math.floor((hour - 6) / 4); // Four daylight windows: 06–10, 10–14, 14–18, 18–22.
    const cached = expeditionSchedules.get(zoneId);
    if (cached && cached.day === day && cached.year === year && cached.slot === slot) return cached;
    const rng = seededRng(`tribal-expedition:v1:${year}:${zoneId}:${day}:${slot}`);
    const roll = rng(); // 50% neither, 20% Porakaneki, 20% Omgurku, 10% both.
    const daylight = slot >= 0 && slot < 4;
    const plan = {
      day, year, slot,
      porakaneki: daylight && ((roll >= 0.5 && roll < 0.7) || roll >= 0.9),
      omgurku: daylight && roll >= 0.7,
      chiefRoll: rng(), // Occasionally let the chief camp supply the zone's single party.
      porakanekiCohort: rng(), omgurkuCohort: rng(), // Select one existing resident cohort.
      avengerRoll: rng(), // Mounted sorties occur during half of the Porakaneki windows.
    };
    expeditionSchedules.set(zoneId, plan);
    return plan;
  }

  function integerRoll(rng, min, max) {
    const lo = Math.floor(Math.min(min, max)), hi = Math.floor(Math.max(min, max));
    return lo + Math.floor(rng() * (hi - lo + 1));
  }
  function disposeObject3D(root) {
    if (!root) return;
    root.parent?.remove?.(root);
    root.traverse?.(object => {
      object.geometry?.dispose?.();
      if (Array.isArray(object.material)) object.material.forEach(material => material?.dispose?.());
      else object.material?.dispose?.();
    });
  }
  function streamChunkSizeTiles() {
    return Math.max(1, Math.floor(num(window.WildernessChunks?.constants?.CHUNK_TILES, 16)));
  } // Canonical streamed wilderness chunk span used by camp exclusion and local ecology.
  function streamChunkKeysForSite(site) {
    if (!site) return [];
    const size = streamChunkSizeTiles();
    const minCx = Math.floor(num(site.x, 0) / size);
    const maxCx = Math.floor((num(site.x, 0) + Math.max(1, num(site.w, 1)) - 1) / size);
    const minCz = Math.floor(num(site.y, 0) / size);
    const maxCz = Math.floor((num(site.y, 0) + Math.max(1, num(site.h, 1)) - 1) / size);
    const keys = [];
    for (let cz = minCz; cz <= maxCz; cz++) for (let cx = minCx; cx <= maxCx; cx++) keys.push(`${cx},${cz}`);
    return keys;
  } // Expands a whole padded camp footprint rather than only checking its center chunk.
  function playerTilePosition() {
    if (!combatDeps?.player || !combatDeps?.TILE) return null;
    return { col: combatDeps.player.x / combatDeps.TILE, row: combatDeps.player.y / combatDeps.TILE };
  }
  // Tile position of the player nearest this entity (all players, entity's own area first), so
  // ecology/aggro radii wake a camp beside a guest, not only beside the local player.
  function playerTilePositionNear(entity) {
    if (!combatDeps?.TILE) return null;
    const near = window.ActorRegistry?.nearestPlayer(entity.x, entity.y, { areaId: entity.areaId });
    if (!near) return playerTilePosition();
    return { col: near.x / combatDeps.TILE, row: near.y / combatDeps.TILE };
  }
  function streamChunkOfTile(col, row) {
    const size = streamChunkSizeTiles();
    return { x: Math.floor(num(col, 0) / size), y: Math.floor(num(row, 0) / size) };
  } // Actual WildernessChunks coordinate, distinct from the old config-era 10-tile debug chunk.
  function sameStreamChunk(a, b) { return !!a && !!b && a.x === b.x && a.y === b.y; }
  function playerStreamChunk() {
    const player = playerTilePosition();
    return player ? streamChunkOfTile(player.col, player.row) : null;
  }
  // Faction fights (tribe vs tribe, bandits, predators) run for every live
  // actor within this radius of the player: the release radius out to which
  // camp residents stay visible actors, so anything on screen fights. It used to
  // be the player's exact 16x16 stream chunk, which left rival camps in the
  // next chunk over standing peacefully side by side in plain view.
  let ecologyRadiusTiles = 24; // Replaced from the first tribe's behavior.ecologyRadiusTiles (default fullSimulationReleaseRadiusTiles).
  function entityInPlayerEcologyRange(entity) {
    if (!entity || entity.areaId !== currentArea() || !combatDeps?.TILE) return false;
    const player = playerTilePositionNear(entity);
    return !!player && Math.hypot(entity.x / combatDeps.TILE - player.col, entity.y / combatDeps.TILE - player.row) <= ecologyRadiusTiles;
  }

  function normalizedEcologySpeciesKey(entity) {
    return String(entity?.creatureKey || '')
      .replace(/-herd-mother$/, '')
      .replace(/-den-mother$/, '')
      .replace(/-nestmother$/, '')
      .replace(/-alpha$/, '');
  } // Used only as a fallback for older spawned wildlife without an explicit wildlifeRole.
  // Tribe camp hunters carry isTribeHunter + tribeId; older Porakaneki-only
  // spawns (dev arena, saved test fixtures) set just isPorakanekiHunter.
  function tribeOf(entity) {
    if (entity?.isTribeHunter) return String(entity.tribeId || '');
    return entity?.isPorakanekiHunter ? 'porakaneki' : '';
  }
  function ecologyRole(entity) {
    if (!entity || entity.health <= 0 || entity.isCompanion || entity.tzatzulCapturedBy) return null; // Carried actors are no longer available to either side of a faction fight.
    if (tribeOf(entity)) return 'tribe';
    if (entity.isBandit || entity.banditCompanion) return 'bandit';
    if (entity.wildlifeRole === 'predator' || entity.wildlifeRole === 'prey') return entity.wildlifeRole;
    const zdef = combatDeps?.EXTERIOR_ZONES?.[currentArea()] || {};
    const key = normalizedEcologySpeciesKey(entity);
    if ((zdef.packSpecies || []).some(species => species === key || species === entity.creatureKey)) return 'predator';
    if ([...(zdef.herbivoreSpecies || []), ...(zdef.roamingHerdSpecies || [])].some(species => species === key || species === entity.creatureKey)) return 'prey';
    const diet = String(entity.def?.diet || '').toLowerCase();
    if (diet === 'predator' || diet === 'carnivore') return 'predator';
    if (diet === 'prey' || diet === 'herbivore') return 'prey';
    return null;
  }
  // Bandits, predators and every other tribe's hunters are a tribe hunter's
  // shared enemies: fights with them never count against the player.
  function isSharedEnemyOf(entity, other) {
    const role = ecologyRole(other);
    if (role === 'bandit' || role === 'predator') return true;
    return role === 'tribe' && !!tribeOf(entity) && tribeOf(other) !== tribeOf(entity);
  }
  function nearestEcologyTarget(source, candidates, maxDistance = Infinity) {
    if (!(maxDistance > 0)) return null; // A resting hunter does not scan prey for a new target.
    let best = null, bestD = maxDistance;
    for (const target of candidates) {
      if (!target || target === source || target.health <= 0) continue;
      const d = Math.hypot(target.x - source.x, target.y - source.y);
      if (d < bestD) { best = target; bestD = d; }
    }
    return best;
  }
  function validChunkCombatTarget(entity, target) {
    return !!entity && !!target && target.health > 0
      && !entity.tzatzulCapturedBy && !target.tzatzulCapturedBy // Flight support supersedes both actors' ground-combat goals.
      && entity.areaId === currentArea() && target.areaId === currentArea()
      && entityInPlayerEcologyRange(entity) && entityInPlayerEcologyRange(target);
  }
  function committedEcologyTarget(entity, candidates, targetKey = '_chunkCombatTarget', maxDistance = Infinity) {
    // A fight owns its target until that opponent dies, leaves the active area,
    // or stops being a valid enemy. Distance changes alone never restart the fight.
    const committed = entity?.[targetKey];
    if (candidates.includes(committed) && validChunkCombatTarget(entity, committed)) return committed;
    return nearestEcologyTarget(entity, candidates, maxDistance);
  }
  // The player outranks the ecology. An actor that is already fighting the
  // player, just got hit by the player or their companion, or has the player
  // inside its own aggro range must never be handed to an actor-vs-actor fight:
  // that silently dropped the bandit's attack on the player (it read as
  // "non-hostile") and, because ecology-fight chasers are exempt from
  // isPlayerInCombat, cut the combat music mid-fight.
  const PLAYER_ENGAGEMENT_HOLD_MS = 6000;
  function engagedWithPlayer(entity) {
    if (!entity || !(entity.health > 0)) return false;
    if (tribeOf(entity)) return entity._porakanekiPlannerControlled !== true; // Neutral hunters ignore the player (crossfire hits are forgiven by design); a provoked one is already hostile and stays so.
    const pursuingPlayer = (entity.state === 'chase' || entity.state === 'searching') && !entity._chunkCombatTarget; // A target reference, even a just-dead one, means the ecology (not the player) set this 'chase'; the pass below releases it.
    if (pursuingPlayer) return true;
    if (nowMs() - num(entity._teamHitAt, -Infinity) <= PLAYER_ENGAGEMENT_HOLD_MS) return true; // Stamped by PlayerDowned.noteTeamHit for every player/companion hit.
    const player = playerTilePositionNear(entity);
    const aggroTiles = num(entity.def?.aggroRangePx, 0) / (combatDeps?.TILE || 1);
    return !!player && aggroTiles > 0 && Math.hypot(entity.x / combatDeps.TILE - player.col, entity.y / combatDeps.TILE - player.row) <= aggroTiles;
  }
  // A fight that outlasts its camp leash would otherwise send the actor
  // straight home ('return') the moment it turns on the player, so the leash
  // anchor moves to where the player fight starts and is restored afterwards.
  function rebaseHomeForPlayerFight(entity) {
    const leash = num(entity.def?.leashRangePx, 0);
    if (!(leash > 0) || !Number.isFinite(entity.homeX) || !Number.isFinite(entity.homeY)) return;
    if (Math.hypot(entity.x - entity.homeX, entity.y - entity.homeY) <= leash * 0.85) return;
    entity._ecologyHome ??= { x: entity.homeX, y: entity.homeY };
    entity.homeX = entity.x;
    entity.homeY = entity.y;
  }
  function restoreEcologyHome(entity) {
    if (!entity?._ecologyHome) return;
    entity.homeX = entity._ecologyHome.x;
    entity.homeY = entity._ecologyHome.y;
    entity._ecologyHome = null;
  }
  function yieldToPlayer(entity) {
    const factionTarget = entity._chunkFactionEcologyTarget;
    if (!entity._chunkCombatTarget && !factionTarget) return; // Already on the ordinary player-hostility path.
    entity._chunkCombatTarget = null;
    if (factionTarget) {
      entity._chunkFactionEcologyTarget = null;
      if (entity.targetCreature === factionTarget) entity.targetCreature = null;
    }
    entity.targetPlayer = null; // Re-acquired as the nearest player by the ordinary hostile loop.
    entity.state = 'chase';
    rebaseHomeForPlayerFight(entity);
  }
  function setHumanoidEcologyTarget(entity, target) {
    if (!entity) return;
    if (entity.tzatzulCapturedBy) {
      entity._chunkCombatTarget = null; // Release the old duel without resetting the carrier-owned state to chase/return.
      return;
    }
    const prior = entity._chunkCombatTarget;
    entity._chunkCombatTarget = target || null; // Read by BanditCombat.updateCombatAI to replace only the current attack target.
    if (target) entity.targetPlayer = null; // An ecology fighter owns an NPC opponent; clear a stale player lock before game.js can override the chosen combat target in its chase tick.
    if (!target) {
      // A finished fight must not leave the actor in 'chase' with no target: that
      // reads as the player being in combat (music blip) and, past the leash,
      // trips a 'return' that looks like the bandit going passive.
      if (prior && (entity.state === 'chase' || entity.state === 'searching')) entity.state = 'return';
      return;
    }
    if (tribeOf(entity)) {
      entity._porakanekiPlannerControlled = true; // Ecology combat must not make neutral hunters hostile/targetable to the player.
      entity._porakanekiActivity = 'ecology-combat';
      if (entity.def) entity.def.aggroRangePx = 0;
      if (isSharedEnemyOf(entity, target)) entity._porakanekiSharedEnemyUntilMs = nowMs() + 1500; // Preserves crossfire forgiveness through a same-frame enemy death.
    }
    entity.state = 'chase';
  }
  function setPredatorEcologyTarget(entity, target) {
    if (!entity) return;
    if (entity.tzatzulCapturedBy) {
      entity._chunkFactionEcologyTarget = null; entity.targetCreature = null; // Don't restart prey pathfinding while suspended.
      return;
    }
    const prior = entity._chunkFactionEcologyTarget;
    entity._chunkFactionEcologyTarget = target || null; // Tracks ownership so clearing this encounter never erases unrelated wildlife targets.
    if (target) {
      entity.targetCreature = target;
      entity.state = 'patrol-chase'; // Reuses the existing visible predator-vs-creature pursuit/attack path in game.js.
    } else if (prior && entity.targetCreature === prior) {
      entity.targetCreature = null;
      if (entity.state === 'patrol-chase') entity.state = 'idle';
    }
  }
  function activePlayerChunkEcology() {
    const groups = { tribe: [], bandit: [], predator: [], prey: [] };
    for (const entity of combatDeps?.hostileObjects || []) {
      if (!entityInPlayerEcologyRange(entity) || entity.health <= 0) continue;
      const role = ecologyRole(entity);
      if (role && groups[role]) groups[role].push(entity);
    }
    return groups;
  }
  function hasSharedEnemyNearby(entity) {
    if (!entityInPlayerEcologyRange(entity)) return false;
    for (const other of combatDeps?.hostileObjects || []) {
      if (other === entity || !entityInPlayerEcologyRange(other) || other.health <= 0) continue;
      if (isSharedEnemyOf(entity, other)) {
        if (tribeOf(entity)) entity._porakanekiSharedEnemyUntilMs = nowMs() + 1500;
        return true;
      }
    }
    return !!tribeOf(entity) && nowMs() < num(entity._porakanekiSharedEnemyUntilMs, 0);
  } // "Nearby" means the same player ecology radius the fights use, with a 1.5s grace so simultaneous crossfire deaths stay forgiven.
  let ecologyState = { chunk: null, bandits: 0, predators: 0, prey: 0, humanoidTargets: 0, predatorTargets: 0 }; // Copyable mobile debug summary of the currently observed stream-chunk ecology pass.
  const ECOLOGY_STORM_RECHECK_MS = 2000; // Same-size roster replacements and reactivated AI targets are inspected at most every two seconds during storms.
  let ecologyStormRosterCount = -1; // Counts stormbound residents without scanning the live roster each neutral-planner tick.
  let ecologyStormRosterRef = null; // Detects the shared hostile collection being replaced even if its actor count stays equal.
  let ecologyStormLastSweepAtMs = -Infinity; // Monotonic deadline for detecting same-size replacements that bypass the count comparison.
  function updateChunkEcology() {
    if ((window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01) {
      const roster = combatDeps?.hostileObjects; // Existing faction ecology roster; no separate event-owned scan loop.
      const rosterCount = roster?.size ?? roster?.length ?? 0; // Handles both array and Set owners without copying.
      const clock = nowMs(); // Existing neutral-planner update clock, never an additional loop or interval.
      if (roster !== ecologyStormRosterRef || rosterCount !== ecologyStormRosterCount
          || clock < ecologyStormLastSweepAtMs || clock - ecologyStormLastSweepAtMs >= ECOLOGY_STORM_RECHECK_MS) {
        for (const entity of roster || []) { // Also release same-size late replacements and accidentally reacquired targets.
          if (entity._chunkCombatTarget) setHumanoidEcologyTarget(entity, null);
          if (entity._chunkFactionEcologyTarget) setPredatorEcologyTarget(entity, null);
        }
        ecologyStormRosterRef = roster;
        ecologyStormRosterCount = rosterCount;
        ecologyStormLastSweepAtMs = clock;
      }
      if (!ecologyState.sheltering) ecologyState = { chunk: null, bandits: 0, predators: 0, prey: 0, humanoidTargets: 0, predatorTargets: 0, sheltering: true };
      return;
    }
    ecologyStormRosterCount = -1; ecologyStormRosterRef = null; ecologyStormLastSweepAtMs = -Infinity; // Normal target selection resumes; any future storm starts with a fresh sweep.
    const observedChunk = playerStreamChunk(); // Used both as the hard simulation gate and the mobile-visible debug identity.
    if (!combatDeps?.hostileObjects || !observedChunk) return;
    const groups = activePlayerChunkEcology();
    const active = new Set([...groups.tribe, ...groups.bandit, ...groups.predator, ...groups.prey]);
    let humanoidTargets = 0; // Counted below for Pixel-Probe/debugSnapshot verification without inspecting entity internals.
    let predatorTargets = 0; // Counted below for the same mobile-visible ecology summary.

    // Clear only targets this system previously owned once either participant
    // leaves the player's ecology radius. No actor-vs-actor simulation continues offscreen.
    for (const entity of combatDeps.hostileObjects) {
      if (active.has(entity)) continue;
      if (entity._chunkCombatTarget) setHumanoidEcologyTarget(entity, null);
      if (entity._chunkFactionEcologyTarget) setPredatorEcologyTarget(entity, null);
      restoreEcologyHome(entity);
    }

    const banditCandidates = [...groups.tribe, ...groups.predator]; // Reuse the same target roster for each ordinary bandit this ecology pass.
    const predatorCandidates = [...groups.tribe, ...groups.bandit]; // Reuse the same target roster for each predator this ecology pass.
    const rivalsByTribe = new Map(); // One threat roster per tribe, instead of filtering and allocating for each hunter.
    for (const bandit of groups.bandit) {
      if (engagedWithPlayer(bandit)) { yieldToPlayer(bandit); continue; }
      restoreEcologyHome(bandit);
      const target = committedEcologyTarget(bandit, banditCandidates);
      setHumanoidEcologyTarget(bandit, target);
      if (target) humanoidTargets++;
    }
    for (const hunter of groups.tribe) {
      if (rescueAssignments.has(hunter) && !engagedWithPlayer(hunter)) { setHumanoidEcologyTarget(hunter, null); continue; }
      if (hunter._avengerRetreating === true) { setHumanoidEcologyTarget(hunter, null); continue; } // Outnumbered Avengers disengage and ride off.
      if (engagedWithPlayer(hunter)) { hunter._chunkCombatTarget = null; continue; } // Provoked hunters fight the player only; updateDetailedHunter keeps them hostile.
      const tribeId = tribeOf(hunter); // The hunter's faction determines which observed hunters are rivals.
      let threats = rivalsByTribe.get(tribeId);
      if (!threats) {
        threats = [...groups.bandit, ...groups.predator, ...groups.tribe.filter(other => tribeOf(other) !== tribeId)];
        rivalsByTribe.set(tribeId, threats);
      }
      // Off-duty camp residents may defend themselves against nearby threats,
      // but should not pursue every animal or rival visible around the player.
      // An already committed encounter keeps the normal combat precedence.
      const defensiveRange = hunter._tribalCampDuty === true ? 6 * combatDeps.TILE : Infinity;
      const threat = committedEcologyTarget(hunter, threats, '_chunkCombatTarget', defensiveRange);
      const prey = threat ? null : committedEcologyTarget(hunter, groups.prey, '_chunkCombatTarget',
        hunter._tribalCampDuty === true ? 0 : Infinity);
      const target = threat || prey;
      setHumanoidEcologyTarget(hunter, target);
      if (target) humanoidTargets++;
    }
    for (const predator of groups.predator) {
      if (engagedWithPlayer(predator)) { yieldToPlayer(predator); continue; }
      restoreEcologyHome(predator);
      const target = committedEcologyTarget(predator, predatorCandidates, '_chunkFactionEcologyTarget');
      setPredatorEcologyTarget(predator, target);
      if (target) predatorTargets++;
    }
    const tribeCounts = {}; // One count per registered tribe, keyed by tribe id (porakaneki, omgurku).
    for (const runtime of tribeRuntimes) tribeCounts[runtime.tribeId] = 0;
    for (const hunter of groups.tribe) tribeCounts[tribeOf(hunter)] = (tribeCounts[tribeOf(hunter)] || 0) + 1;
    ecologyState = {
      chunk: `${observedChunk.x},${observedChunk.y}`,
      ...tribeCounts,
      bandits: groups.bandit.length,
      predators: groups.predator.length,
      prey: groups.prey.length,
      humanoidTargets,
      predatorTargets,
    };
  }

  // One independent camp network per tribe (Porakaneki, Omgurku). The factory
  // body keeps this module's original two-space indentation so the shared
  // planner code reads exactly as it did when it served a single tribe.
  function createTribeCamps(tribe) {
  const KEY = tribe.id; // Lowercase tribe key used in camp/station/agenda ids and seeds (unchanged 'porakaneki' keeps existing worlds stable).
  const LABEL = tribe.label; // Player-facing tribe name.
  const CONFIG_URL = tribe.configUrl; // Network/population/LOD/reputation tuning loaded once at startup.
  const SMALL_LOCALE_URL = tribe.smallLocaleUrl; // Little procedural-only camp footprint.
  const CHIEF_LOCALE_URL = tribe.chiefLocaleUrl; // Large seasonal named-chief camp footprint.
  const TENT_PIECE_URL = tribe.tentPieceUrl; // Dedicated 2x2 hunting tent used only by the wilderness camps.
  const TENT_HEIGHT_SCALE = tribe.tentHeightScale ?? 1; // Per-tribe vertical stretch of the shared hunting tent.
  const SPECIES_ID = tribe.speciesId; // Forced species for every generated camp resident.
  const CHIEF_ID = tribe.chiefNpcId; // Default named chief / Favor owner when the config omits reputation.npcId.
  const DORMANT_AREA_PREFIX = `__${KEY}_dormant__:`; // Removes hidden/off-radius residents from the normal hostile loop.
  const SCHEDULER_ID = `${KEY}-camps-runtime`; // Stable shared-frame owner; production no longer depends on the obsolete BanditCamps banner tick being called.
  let cfg = null; // Parsed porakaneki-camp.json.
  let smallLocaleDef = null; // Parsed small-camp locale.
  let chiefLocaleDef = null; // Parsed large chief-camp locale.
  let tentPiece = null; // Parsed 3x3 authored Porakaneki tent piece used by tentMesh().
  let tentCanvasTextureCache = null; // Shared canvas texture reused by every authored Porakaneki tent material.
  let gangCfg = null; // Existing humanoid combat balance reused by generated residents.
  let gangCfgLoading = null; // Shares a single pending gang-config load across concurrently materializing residents.
  let tickAccum = 0; // Accumulates detailed neutral update time.
  let coarseAccum = 0; // Accumulates off-radius abstract update time.
  let buildGeneration = 0; // Invalidates asynchronous entity builds after wilderness regeneration.

  const state = {
    zones: new Map(), // zoneId -> {layoutRef, view, chiefReservation, chiefCamp, smallCamps}.
    chiefZoneId: null, // Wilderness map currently hosting the one active large camp.
    chiefSeason: null, // CalendarSystem.currentSeason().name corresponding to chiefZoneId.
    chiefBehaviorKey: null, // Prevents rewriting the named chief's planner data every tick.
    lastReason: 'boot', // Copyable mobile diagnostic lifecycle note.
    stamps: 0, // Successful visible + reserved camp stamps this session.
    nightSeq:0, nightAttempts:0, nightStamps:0, // Copyable overnight placement counters.
    materializations: 0, // Generated residents promoted from abstract agents into real humanoid entities.
    materializationAttempts: 0, // Factory request lifecycle counters for Pixel Probe and tribe diagnostics.
    materializationCancelledBeforeBuild: 0,
    materializationCancelledAfterBuild: 0,
    materializationFailures: 0,
    dormantEntityReleases: 0,
    dormantEntityReuses: 0,
    coarseTicks: 0, // Low-frequency abstract simulation ticks.
    greetings: 0, // Friendly Porakaneki greetings shown this session.
    kills: 0, // Player-attributed Porakaneki deaths charged to tribe Favor.
    avengerKills: 0, // Rival travellers slain off-screen by this tribe's Avengers.
    avengerLosses: 0, // Avengers killed off-screen by a quarry that fought back.
    avengerEscapes: 0, // Off-screen quarries that got away from an Avenger band.
    avengerWithdrawals: 0, // Times a band broke off because the rival group outnumbered it.
    updateTicks: 0, // Counts actual 5 Hz planner updates so a dead runtime cadence is visible in snapshots.
    tickOwner: 'uninstalled', // 'RuntimeFrameScheduler' in shipped gameplay, legacy BanditCamps wrapper only in isolated tests/tools.
  };


  function desiredChiefZone(seasonName = currentSeasonName()) {
    const map = cfg?.chiefCamp?.seasonZoneMap || {};
    return map[seasonName] || cfg?.wildernessZones?.[0] || null;
  }
  function isSleepingHour(hour = gameHour()) {
    if ((window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01) return true; // Both rival tribes suspend raids/hunts and shelter in their authored tents.
    const start = num(cfg?.schedule?.sleepStartHour, 22);
    const wake = num(cfg?.schedule?.wakeHour, 6);
    return start > wake ? (hour >= start || hour < wake) : (hour >= start && hour < wake);
  }


  // Two tribes keep a view of every zone, tens of thousands of tiles each, and
  // nearly all of them are plain ground. What plain ground lacks is answered by
  // the prototype, so such a tile stores three values instead of twelve.
  function ViewTile(height, terrain) {
    this.height = height;
    this.terrain = terrain;
    this.occupiedBy = null;
  }
  Object.assign(ViewTile.prototype, { water: false, path: false, ramp: false, waterfall: false, rockKind: null, boulderId: null,
    generatedObjectId: null, generatedObjectType: null, borderEscarpment: false });

  function buildZoneView(zoneId, layout) {
    if (!layout?.cols || !layout?.rows || !combatDeps) return null;
    const cols = layout.cols, rows = layout.rows;
    const tiles = Array.from({ length: rows }, () => new Array(cols).fill(null));
    const objects = [];
    for (const source of (layout.tiles || [])) {
      if (!(source.r >= 0 && source.r < rows && source.c >= 0 && source.c < cols)) continue;
      const rockKind = source.rockKind || (source.type === combatDeps.TileType?.ROCK ? source.generatedObjectType : null); // Some generated layouts retain object type but derive rockKind only when the live grid is built.
      const boulderId = source.boulderId || (rockKind === 'undiggableBoulder' ? source.generatedObjectId : null); // The source object ID groups every tile of a boulder even before live-grid rendering adds its map prefix.
      const tile = new ViewTile(source.elevTier || 0, source.type);
      if (combatDeps.WATERWAY_TYPES?.has?.(source.type)) tile.water = true;
      if (source.type === combatDeps.TileType?.PATH) tile.path = true;
      if (source.type === combatDeps.TileType?.RAMP || source.incline) tile.ramp = true;
      if (source.type === combatDeps.TileType?.WATERFALL) tile.waterfall = true;
      if (rockKind) tile.rockKind = rockKind; // Retains the true source rock classification through reversible camp placement.
      if (boulderId) tile.boulderId = boulderId; // Identifies the whole generated boulder even when its original layout has not acquired a runtime boulderId.
      if (source.generatedObjectId) tile.generatedObjectId = source.generatedObjectId; // Source resource identity required for restoration when a chief camp migrates.
      if (source.generatedObjectType) tile.generatedObjectType = source.generatedObjectType; // Resource kind is carried separately from the live grid's rockKind.
      if (source.borderEscarpment || source.mapBoundary) tile.borderEscarpment = true; // Map-boundary rock/cliff walls are never bulldozed by a fallback camp.
      tiles[source.r][source.c] = tile;
      const ordinaryRock = source.type === combatDeps.TileType?.ROCK && (!!boulderId || ['diggableRockOre', 'rockOutcrop', 'resourceNode'].includes(rockKind)); // Only identified replaceable rocks are ordinary camp clutter; untyped cliff rock stays protected.
      if (source.type === combatDeps.TileType?.SHRUB || ordinaryRock) {
        const id = `${KEY}_clutter_${source.c}_${source.r}`;
        tile.occupiedBy = id;
        objects.push({ id, type: 'unique', x: source.c, y: source.r, w: 1, h: 1, localeMeta: true });
      } else if (source.type === combatDeps.TileType?.ROCK) {
        const id = `${KEY}_natural_cliff_${source.c}_${source.r}`; // Hard blocker, intentionally excluded from prepareClutter's mutable prefix.
        tile.occupiedBy = id;
        objects.push({ id, type: 'unique', x: source.c, y: source.r, w: 1, h: 1, localeMeta: true });
      }
    }

    window.WildernessPlacementRules.stampCampAuthoredReservations(layout,tiles,objects,'tribalCamp',window.WildernessObjectFootprints,`${KEY}_blocker_`);

    const zoneDef = combatDeps.EXTERIOR_ZONES?.[zoneId];
    const entry = layout.toTownExit
      ? { x: layout.toTownExit.col, y: layout.toTownExit.row }
      : (Number.isFinite(zoneDef?.entryCol) ? { x: zoneDef.entryCol, y: zoneDef.entryRow } : null);
    return { zoneId, cols, rows, tiles, objects, entry, sourceLayout: layout }; // Both tribes and generated scenery share one source-layout footprint registry.
  }

  const MIN_HUNTER_SEPARATION_TILES = 0.75;
  function pointIsOpen(zoneState, col, row, avoidPoints) {
    const c = Math.floor(col), r = Math.floor(row);
    const tile = zoneState?.view?.tiles?.[r]?.[c];
    return window.WildernessPlacementRules.tribePointAllowed(tile,col,row,avoidPoints,MIN_HUNTER_SEPARATION_TILES);
  }
  function nearestOpenPoint(zoneState, col, row, avoidPoints) {
    const cols = zoneState?.view?.cols || 1, rows = zoneState?.view?.rows || 1;
    const baseCol = clamp(col, 1.25, Math.max(1.25, cols - 1.25));
    const baseRow = clamp(row, 1.25, Math.max(1.25, rows - 1.25));
    if (pointIsOpen(zoneState, baseCol, baseRow, avoidPoints)) return { col: baseCol, row: baseRow };
    for (let radius = 1; radius <= 4; radius++) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const angle = attempt / 16 * Math.PI * 2;
        const candidate = { col: baseCol + Math.cos(angle) * radius, row: baseRow + Math.sin(angle) * radius };
        if (pointIsOpen(zoneState, candidate.col, candidate.row, avoidPoints)) return candidate;
      }
    }
    if (avoidPoints?.length) return nearestOpenPoint(zoneState, col, row);
    return { col: baseCol, row: baseRow };
  }
  function randomPointAround(camp, origin, minRadius, maxRadius, rng = rand) {
    const angle = rng() * Math.PI * 2;
    const distance = minRadius + rng() * Math.max(0, maxRadius - minRadius);
    return nearestOpenPoint(camp.zoneState, origin.col + Math.cos(angle) * distance, origin.row + Math.sin(angle) * distance);
  }

  function propsForInstance(view, instance) {
    return (view?.objects || []).filter(object => object.temporaryLocaleInstanceId === instance?.id);
  }
  function centerForInstance(instance) {
    return instance ? { col: instance.site.x + instance.site.w * 0.5, row: instance.site.y + instance.site.h * 0.5 } : null;
  }
  function makeCamp(zoneState, instance, kind, residentTarget, seedLabel, cohortSizes = [residentTarget]) {
    const camp = {
      id: instance.id,
      kind,
      zoneId: zoneState.zoneId,
      zoneState,
      instance,
      props: propsForInstance(zoneState.view, instance),
      center: centerForInstance(instance),
      residentTarget,
      cohortSizes, // Former per-camp resident rolls, now sharing this one physical camp; consumed by resident assignment and independent parties.
      rng: seededRng(`${generationYear()}:${zoneState.zoneId}:${seedLabel}:residents`),
      hunters: [],
      huntingParties: [], // One independent den patrol for each former camp cohort; a chief camp still has one.
      huntingPartySeq: 0,
      propMeshes: new Map(),
      benchStationsRegistered: false,
      provokedUntilMs: 0,
      warningEnteredAtMs: 0,
      warningInitialShown: false,
      warningEscalated: false,
    };
    restoreTentBurns(camp);
    return camp;
  }

  function huntingTent(prop) { return prop.type === 'tent' && !isLongTent(prop); }
  function updateSpawnDisabled(camp) {
    const tents = camp.props.filter(huntingTent); // The chief's service tent is not a procedural spawn point.
    camp.spawnDisabled = tents.length > 0 && tents.every(prop => prop.destroyed || prop.burning);
  }
  function finishTribalTentBurn(camp, prop) {
    prop.burning = false; prop.destroyed = true;
    // Keep the stamp receipt and prop identity, but remove the destroyed tent's local occupancy.
    const view = camp.zoneState?.view;
    for (let r=prop.y;r<prop.y+(prop.h||1);r++) for (let c=prop.x;c<prop.x+(prop.w||1);c++) {
      const tile=view?.tiles?.[r]?.[c];
      if (tile?.occupiedBy===prop.id) tile.occupiedBy=null;
    }
    const entry = camp.propMeshes.get(prop.id); // Remove the actual canvas and its collision registration.
    entry?.disposeCollision?.();
    disposeObject3D(entry?.mesh);
    camp.propMeshes.delete(prop.id);
    // The sleeping plan must never send a hunter into a removed tent.
    for (const hunter of camp.hunters) {
      if (hunter.homeNightTent?.propId === prop.id) { hunter.homeNightTent = null; hunter.nightRoute = null; hunter.sleepPoint = null; hunter.sleepDay = -1; }
    }
    updateSpawnDisabled(camp);
  }
  function restoreTentBurns(camp) {
    loadTentBurns();
    for (const prop of camp.props) if (huntingTent(prop) && burnedTentIds.has(tentBurnKey(camp,prop))) finishTribalTentBurn(camp,prop);
    updateSpawnDisabled(camp);
  }
  function burnTribalTent(camp, prop, mesh) {
    if (!huntingTent(prop) || prop.burning || prop.destroyed) return false;
    loadTentBurns();
    prop.burning = true; prop.burnRemainingS = 5;
    burnedTentIds.add(tentBurnKey(camp,prop)); // Persist at ignition; reloading cannot resurrect a tent or farm its favor.
    if (burnWorld) { burnDirty = true; nextBurnSave = 0; }
    camp.provokedUntilMs = Math.max(camp.provokedUntilMs || 0, nowMs()+PROVOKE_SECONDS*1000);
    initializeReputation(); // An arson event may be the player's first interaction with either tribe.
    adjustFavor(-5,'tribal-camp-arson');
    for (const rival of tribeRuntimes) if (rival.tribeId !== KEY) {
      rival.initializeReputation();
      rival.changeFavor(3,'rival-camp-arson');
    }
    flushTentBurns(); // Persist the destruction receipt and both reputation changes in one world/member write.
    updateSpawnDisabled(camp);
    for (const hunter of camp.hunters) {
      if (hunter.homeNightTent?.propId === prop.id) { hunter.homeNightTent=null; hunter.nightRoute=null; hunter.sleepPoint=null; hunter.sleepDay=-1; }
    }
    combatDeps?.showToast?.(`🔥 The ${LABEL} hunting tent is ablaze.`,false);
    if (mesh?.position) window.PersistentGroundFire?.ignite?.({area:camp.zoneId,x:mesh.position.x,y:mesh.position.y,z:mesh.position.z,radius:1.4,seconds:5,source:'tribalTent',killCreditAttacker:window.ActorRegistry?.getLocalPlayer?.()||combatDeps?.player});
    state.lastReason = `tent-burn:${camp.id}:${prop.id}:disabled=${camp.spawnDisabled}`;
    window.__farmLog?.(`[${KEY}] ${state.lastReason}; owner -5, rival +3 Favor`, 'wildlife');
    return true;
  }
  function igniteTorchMelee(zoneId, matches, all = false) {
    if (zoneId !== currentArea()) return false;
    let ignited = false;
    for (const camp of activeCamps(state.zones.get(zoneId))) {
      for (const prop of camp.props) {
        if (!huntingTent(prop) || prop.destroyed || prop.burning) continue;
        const mesh = camp.propMeshes.get(prop.id)?.mesh;
        if (!mesh?.parent || !matches(mesh)) continue;
        if (burnTribalTent(camp,prop,mesh)) { ignited=true; if(!all)return true; }
      }
    }
    return ignited;
  }
  function tickTentBurns(camp, dt) {
    for (const prop of camp.props) {
      if (!prop.burning) continue;
      prop.burnRemainingS -= dt;
      if (prop.burnRemainingS <= 0 || currentArea() !== camp.zoneId) finishTribalTentBurn(camp,prop);
    }
  }

  function teardownEntity(hunter) {
    const entity = hunter?.entity;
    if (!entity) return;
    rescueAssignments.delete(entity);
    combatDeps.hostileObjects.delete(entity);
    window.BanditCombat.discardEntity(entity); // Canonical disposal also releases shadow, weapon-holder, ring, and trail resources.
    hunter.entity = null;
  }
  function clearCampMeshes(camp) {
    for (const entry of camp?.propMeshes?.values?.() || []) {
      entry.disposeCollision?.(); // Remove static crates with the camp, including seasonal migration.
      if (entry.record) window.FoliageFurnitureRuntime?.unregisterExternalInstance?.(camp.zoneId, entry.record.id); // Releases the same player Sit actions registered when this log mesh loaded.
      if (entry.light) entry.light.parent?.remove?.(entry.light);
      if (entry.sharedFoliage) entry.mesh?.parent?.remove?.(entry.mesh);
      else disposeObject3D(entry.mesh);
    }
    camp?.propMeshes?.clear?.();
    if (camp) camp.benchStationsRegistered = false;
  }
  function teardownCamp(camp) {
    if (!camp) return;
    for (const hunter of camp.hunters) teardownEntity(hunter);
    clearCampMeshes(camp);
    camp.hunters.length = 0;
  }
  function teardownZone(zoneState) {
    if (!zoneState) return;
    for (const camp of zoneState.smallCamps) {
      window.WildernessObjectFootprints?.releaseTemporaryLocale?.(zoneState.view,camp.instance);
      teardownCamp(camp);
    }
    window.WildernessObjectFootprints?.releaseTemporaryLocale?.(zoneState.view,zoneState.chiefReservation);
    teardownCamp(zoneState.chiefCamp);
    for(const camp of zoneState.nightCamps||[]) releaseNightCamp(camp);
    if(zoneState.nightCamps) zoneState.nightCamps.length=0;
    buildGeneration += 1;
  }

  function smallCampCountForZone() {
    return MIN_HUNTING_CAMPS_PER_ZONE; // Exactly one per tribe and map, regardless of saved/older config overrides.
  }
  function smallResidentCount(zoneId, campIndex) {
    const small = cfg?.smallCamps || {};
    const rng = seededRng(`${generationYear()}:${zoneId}:${KEY}-small-${campIndex}:population`);
    return integerRoll(rng, num(small.minResidents, 2), num(small.maxResidents, 4));
  }
  function historicalHuntingPartyCountForZone(zoneId) {
    const small = cfg?.smallCamps || {};
    const rng = seededRng(`${generationYear()}:${zoneId}:${KEY}-small-count`); // Exact former 2–4 physical-camp seed now determines independent hunting cohorts.
    return integerRoll(rng, num(small.huntingPartiesMinPerZone, 2), num(small.huntingPartiesMaxPerZone, 4));
  }
  function historicalHuntingCohortsForZone(zoneId) {
    const count = historicalHuntingPartyCountForZone(zoneId); // Recreate each old camp's original population roll, with no extra physical stamps.
    return Array.from({ length: count }, (_, index) => smallResidentCount(zoneId, index));
  }

  function earlierTribes() {
    const index = tribeRuntimes.indexOf(api);
    return index < 0 ? [...tribeRuntimes] : tribeRuntimes.slice(0, index);
  } // Tribes created before this one already own their camp chunks in every zone.
  function banditCampAvoidChunks(zoneId) {
    const recs = window.BanditCamps?.campInstances?.get?.(zoneId);
    const keys = new Set();
    for (const rec of (recs || [])) for (const key of streamChunkKeysForSite(rec?.instance?.site)) keys.add(key);
    for (const rival of earlierTribes()) for (const key of rival.reservedCampChunks(zoneId)) keys.add(key);
    return [...keys];
  } // Prevents this tribe's reservations/hunting camps from touching any chunk already occupied by a bandit camp or an earlier tribe's camp.
  function reservedCampChunks(zoneId) {
    const zoneState = state.zones.get(zoneId);
    if (!zoneState) return [];
    const keys = new Set();
    if (zoneState.chiefReservation) for (const key of streamChunkKeysForSite(zoneState.chiefReservation.site)) keys.add(key);
    for (const camp of zoneState.smallCamps) for (const key of streamChunkKeysForSite(camp.instance?.site)) keys.add(key);
    for(const camp of zoneState.nightCamps||[]) for(const key of streamChunkKeysForSite(camp.instance?.site))keys.add(key);
    return [...keys];
  } // Includes the inactive chief reservation so a later seasonal migration can never land in a bandit chunk.
  function reduceHuntingCampsForBandit(zoneId) {
    const zoneState = state.zones.get(zoneId);
    if (!zoneState?.smallCamps || zoneState.smallCamps.length <= MIN_HUNTING_CAMPS_PER_ZONE) return null;
    const camp = zoneState.smallCamps.pop(); // Deterministic sacrifice: newest surplus hunting-camp slot goes first when bandit placement needs room.
    teardownCamp(camp);
    window.TemporaryLocales?.release?.(zoneState.view, camp.instance);
    state.lastReason = `hunting-camp-reduced-for-bandits:${zoneId}:${camp.id}`;
    window.__farmLog?.(`[${KEY}] removed hunting camp ${camp.id} so a bandit or rival-tribe camp can keep its required chunk separation.`, 'wildlife');
    return camp.id;
  }

  function chiefSiteToShare(zoneId) {
    const seasons = cfg?.chiefCamp?.seasonZoneMap || {};
    const rival = tribeRuntimes.find(tribe => tribe.tribeId !== KEY && // Either may have stamped first: a rebuilt zone restamps one alone.
      Object.entries(tribe.chiefSeasonZoneMap?.() || {}).every(([season, zone]) => seasons[season] !== zone));
    return rival?.chiefReservation?.(zoneId) || null;
  }
  function banditCampAvoidPoints(zoneId, minDistance) {
    if (!(minDistance > 0)) return [];
    const recs = window.BanditCamps?.campInstances?.get?.(zoneId);
    const sites = (recs || []).map(rec => rec?.instance?.site);
    for (const rival of earlierTribes()) sites.push(...rival.occupiedSites(zoneId), ...rival.reservedSites(zoneId)); // Rival tribes keep the same spacing a bandit camp gets.
    const competing = sites.map(site => site ? { col: site.x + site.w * 0.5, row: site.y + site.h * 0.5, minDistance } : null).filter(Boolean); // Keep the original tribe/bandit spacing constraints.
    const layout = combatDeps?.zoneLayouts?.get?.(zoneId); // Already-built wilderness map carries Banubu's relocated entry.
    return competing.concat(window.LocaleTerrainPlacement?.isolatedLocaleAvoidPoints?.(layout) || []);
  }
  function huntingCampPreferredPoint(zoneState, zoneId) {
    const view = zoneState.view; // This map's dimensions determine which pair of opposing edges are its "ends".
    const horizontal = view.cols >= view.rows; // Split the map along its longest axis for maximum tribe separation.
    const rivalSite = earlierTribes().flatMap(rival => rival.occupiedSites(zoneId))[0]; // Earlier tribe's hunting camp, never its inactive chief reservation.
    const axisLength = horizontal ? view.cols : view.rows; // End-to-end span used to choose the edge farthest from the rival.
    const rivalAxis = rivalSite ? (horizontal ? rivalSite.x + rivalSite.w / 2 : rivalSite.y + rivalSite.h / 2) : null; // Rival's site center on the long axis.
    const highEnd = rivalAxis == null ? earlierTribes().length > 0 : rivalAxis < axisLength / 2; // First tribe takes the low end; second takes the far end.
    return horizontal
      ? { col: highEnd ? view.cols : 0, row: rivalSite ? rivalSite.y + rivalSite.h / 2 : view.rows / 2 }
      : { col: rivalSite ? rivalSite.x + rivalSite.w / 2 : view.cols / 2, row: highEnd ? view.rows : 0 };
  }

  function stampHuntingCamp(zoneState, zoneId, campIndex, minimumFallback = false) {
    if (!zoneState?.view || !smallLocaleDef) return null;
    const instanceId = minimumFallback
      ? `${KEY}_small_${zoneId}_minimum`
      : `${KEY}_small_${zoneId}_${campIndex}`; // Distinct fallback id makes the one-camp guarantee visible in diagnostics/tests.
    const caveAvoid = window.LocaleTerrainPlacement?.isolatedLocaleAvoidPoints?.(combatDeps?.zoneLayouts?.get?.(zoneId)) || []; // Shared live cave position, kept even when the required camp relaxes its flat-ground and clearance rules.
    const stampOptions = {
      rng: seededRng(`${generationYear()}:${zoneId}:${KEY}-small-site:${minimumFallback ? 'minimum' : campIndex}`),
      preferredPoint: huntingCampPreferredPoint(zoneState, zoneId), // Rank legal camp sites toward the assigned end; all hard exclusions still apply.
      clearableTypes: new Set(),
      minimumCampRequired: minimumFallback,
      clearanceTiles: minimumFallback ? 0 : (smallLocaleDef.placement?.clearanceTiles ?? 2),
      requiresFlatGround: minimumFallback ? false : (smallLocaleDef.placement?.requiresFlatGround !== false),
      minDistanceFromEntry: minimumFallback ? 0 : (smallLocaleDef.placement?.minDistanceFromEntry ?? 10),
      avoidPoints: minimumFallback ? caveAvoid : banditCampAvoidPoints(zoneId, smallLocaleDef.placement?.minDistanceFromBanditCamp ?? 12), // Relax terrain first, preserve a remote cave site whenever possible.
      avoidChunks: banditCampAvoidChunks(zoneId),
      chunkSizeTiles: streamChunkSizeTiles(),
      instanceId,
      spread: true,
      padUses: ['open', 'far'],
    }; // Shared options ensure the soft-distance retry never relaxes the hard rival-camp chunk exclusion.
    let instance = window.TemporaryLocales.stamp(zoneState.view, smallLocaleDef, stampOptions);
    if (!instance && minimumFallback && caveAvoid.length) {
      instance = window.TemporaryLocales.stamp(zoneState.view, smallLocaleDef, { ...stampOptions, avoidPoints: [] }); // Final ecology-floor guarantee, only when no distant site fits.
    }
    if (!instance) return null;
    const cohortSizes = historicalHuntingCohortsForZone(zoneId); // Recover the former map-wide total instead of only the first camp's residents.
    const camp = makeCamp(zoneState, instance, 'small', cohortSizes.reduce((sum, size) => sum + size, 0),
      `small-${minimumFallback ? 'minimum' : campIndex}`, cohortSizes);
    zoneState.smallCamps.push(camp);
    state.stamps += 1;
    return camp;
  } // Minimum fallback relaxes only soft terrain/spacing rules; bandit stream chunks remain hard exclusions.

  function buildZoneCamps(zoneId, layout) {
    const view = buildZoneView(zoneId, layout);
    if (!view) return null;
    const zoneState = {
      zoneId,
      layoutRef: layout,
      burnIdentity, // Never reuse a prior world's destroyed camp state, even if layout identity is retained.
      view,
      chiefReservation: null,
      chiefCamp: null,
      smallCamps: [],
      nightCamps:[], // Physical shelters only: original camps retain their hunters.
      nextNightAttempt:0, // Per-zone placement retry lease.
    };

    zoneState.chiefReservation = window.TemporaryLocales.stamp(view, chiefLocaleDef, {
      rng: seededRng(`${generationYear()}:${zoneId}:${KEY}-chief-site`),
      clearableTypes: new Set(),
      clearanceTiles: chiefLocaleDef.placement?.clearanceTiles ?? 3,
      requiresFlatGround: chiefLocaleDef.placement?.requiresFlatGround !== false,
      minDistanceFromEntry: chiefLocaleDef.placement?.minDistanceFromEntry ?? 14,
      avoidPoints: banditCampAvoidPoints(zoneId, chiefLocaleDef.placement?.minDistanceFromBanditCamp ?? 16),
      avoidChunks: banditCampAvoidChunks(zoneId),
      chunkSizeTiles: streamChunkSizeTiles(),
      instanceId: `${KEY}_chief_reservation_${zoneId}`,
      spread: true,
      sharedPad: 'big',
      // The other tribe's chief is never here in the same season, so one pad serves both.
      shareWith: chiefSiteToShare(zoneId),
    });
    if (zoneState.chiefReservation) state.stamps += 1;

    const targetCount = smallCampCountForZone(zoneId); // Shared single-camp cap, still used by the protected minimum fallback.
    stampHuntingCamp(zoneState, zoneId, 0, false); // No additional or rival-slot-replacement hunting camps.
    if (zoneState.smallCamps.length < MIN_HUNTING_CAMPS_PER_ZONE) {
      stampHuntingCamp(zoneState, zoneId, targetCount, true); // Exhaustive zero-clearance/non-flat fallback prevents an unlucky zone from ending up camp-less.
    }
    if (zoneState.smallCamps.length < MIN_HUNTING_CAMPS_PER_ZONE) {
      state.lastReason = `hunting-camp-minimum-placement-failed:${zoneId}`;
      window.__farmLog?.(`[${KEY}] ERROR: zone "${zoneId}" has no legal hunting-camp site even after the minimum fallback.`, 'warn');
    }
    state.zones.set(zoneId, zoneState);
    registerTentCollisionProvider(zoneId); // The shared sub-tile blocker now follows both tribes' live camp footprints, including seasonal chief migration.
    return zoneState;
  }

  function ensureZoneState(zoneId) {
    const layout = combatDeps?.zoneLayouts?.get?.(zoneId);
    if (!layout || !window.TemporaryLocales || !smallLocaleDef || !chiefLocaleDef) return null;
    const prior = state.zones.get(zoneId);
    loadTentBurns();
    if (prior?.layoutRef === layout && prior.burnIdentity === burnIdentity) return prior;
    if (earlierTribes().some(rival => !rival.ensureZoneState(zoneId))) return null; // Earlier tribes place first so this tribe can avoid their camps.
    if (prior) teardownZone(prior);
    for (const camp of prior ? [...prior.smallCamps, prior.chiefCamp] : []) for (const party of camp?.huntingParties || []) window.SocialGroups?.disband(party.id); // Rebuilt camps start with fresh rosters.
    state.zones.delete(zoneId);
    return buildZoneCamps(zoneId, layout);
  }

  function activateChiefCamp(zoneState) {
    if (!zoneState?.chiefReservation) return null;
    if (zoneState.chiefCamp) return zoneState.chiefCamp;
    const count = Math.max(1, Math.floor(num(cfg?.chiefCamp?.generatedResidents, 6)));
    zoneState.chiefCamp = makeCamp(zoneState, zoneState.chiefReservation, 'chief', count, 'chief');
    return zoneState.chiefCamp;
  }
  function deactivateChiefCamp(zoneState) {
    if (!zoneState?.chiefCamp) return;
    teardownCamp(zoneState.chiefCamp);
    zoneState.chiefCamp = null;
  }
  function syncChiefCamp() {
    const season = currentSeasonName();
    const desiredZone = desiredChiefZone(season);
    if (!desiredZone) return;
    const changed = state.chiefZoneId !== desiredZone || state.chiefSeason !== season;
    if (changed && state.chiefZoneId) deactivateChiefCamp(state.zones.get(state.chiefZoneId));
    state.chiefZoneId = desiredZone;
    state.chiefSeason = season;
    const zoneState = ensureZoneState(desiredZone);
    if (zoneState) activateChiefCamp(zoneState);
    if (changed) {
      state.chiefBehaviorKey = null;
      state.lastReason = `chief-migrated:${season}:${desiredZone}`;
    }
  }
  function ensureWorldCamps() {
    if (!cfg || !combatDeps || !smallLocaleDef || !chiefLocaleDef || !window.TemporaryLocales) return false;
    for (const zoneId of (cfg.wildernessZones || [])) ensureZoneState(zoneId);
    syncChiefCamp();
    return state.zones.size > 0;
  }

  function activeCamps(zoneState) {
    return zoneState ? [...zoneState.smallCamps, ...(zoneState.chiefCamp ? [zoneState.chiefCamp] : [])] : [];
  }
  function physicalCamps(zoneState){return zoneState?[...activeCamps(zoneState),...(zoneState.nightCamps||[])]:[];}
  function currentZoneState() { return state.zones.get(currentArea()) || null; }

  function tentWallsBlockBox(prop, x, z, half = 0) {
    const w = Math.max(1, num(prop.w, 2)), h = Math.max(1, num(prop.h, 2)); // Cheap footprint rejection precedes any canvas wall tests.
    const left = prop.x, top = prop.y; // World-space tent origin used by the cached wall rectangles.
    if (x + half <= left || x - half >= left + w || z + half <= top || z - half >= top + h) return false;
    let walls = prop._tentCollisionWalls; // Per-stamped-tent geometry cache avoids creating collision-probe closures/rectangles on every NPC movement step.
    if (!walls) {
      const right = left + w, bottom = top + h, t = 0.16; // Thin solid canvas perimeter with an entrance facing the central bonfire.
      const front = ((Math.round(num(prop.rot, 0) / 90) % 4) + 4) % 4; // HousePieceGen yaw: 0=+row, 1=+col, 2=-row, 3=-col.
      const cx = left + w * 0.5, cz = top + h * 0.5; // Entrance opening center aligned to the authored front panel.
      const gapX = Math.min(w * 0.43, 0.85), gapZ = Math.min(h * 0.43, 0.85); // Wide enough for the NPC sleeping waypoint inside each 2x2 tent.
      walls = []; // Collision rectangles [[minX,minZ,maxX,maxZ]] checked without allocating closures in the hot path.
      const horizontal = (row, entrance) => {
        if (!entrance) walls.push([left, row, right, row + t]);
        else walls.push([left, row, cx - gapX, row + t], [cx + gapX, row, right, row + t]);
      };
      const vertical = (col, entrance) => {
        if (!entrance) walls.push([col, top, col + t, bottom]);
        else walls.push([col, top, col + t, cz - gapZ], [col, cz + gapZ, col + t, bottom]);
      };
      horizontal(top, front === 2);
      horizontal(bottom - t, front === 0);
      vertical(left, front === 3);
      vertical(right - t, front === 1);
      Object.defineProperty(prop, '_tentCollisionWalls', { value: walls, configurable: true }); // Cache belongs to this immutable stamped prop, not the shared authored locale data.
    }
    for (const rect of walls) {
      if (x + half > rect[0] && x - half < rect[2] && z + half > rect[1] && z - half < rect[3]) return true;
    }
    return false;
  }

  function registerTentCollisionProvider(zoneId) {
    if (!window.AreaFootprintBlockers?.register) return false;
    window.AreaFootprintBlockers.register(`${KEY}-camp-tents:${zoneId}`, {
      area: zoneId,
      blocksBox(x, z, half = 0, worldY = null) {
        const zoneState = state.zones.get(zoneId); // The latest generated camp layout, not a captured stale seasonal reservation.
        if (!zoneState) return false;
        const smallCamps=zoneState.smallCamps, nightCamps=zoneState.nightCamps; // No per-probe camp-array allocation.
        for(let index=0;index<=smallCamps.length+(nightCamps?.length||0);index++){
          const camp=index<smallCamps.length?smallCamps[index]:index===smallCamps.length?zoneState.chiefCamp:nightCamps[index-smallCamps.length-1];
          if (!camp) continue;
          for (const prop of camp.props) {
            if (prop.type !== 'tent' || prop.destroyed || !tentWallsBlockBox(prop, x, z, half)) continue;
            if (worldY != null) {
              const grid = combatDeps?.zoneScenes?.get?.(zoneId)?.grid || (currentArea() === zoneId ? combatDeps?.getActiveGrid?.() : null); // High projectiles still clear the canvas roof.
              const col = Math.floor(prop.x + Math.max(1, num(prop.w, 2)) * 0.5);
              const row = Math.floor(prop.y + Math.max(1, num(prop.h, 2)) * 0.5);
              const tile = grid?.[row]?.[col];
              const groundY = tile && combatDeps?.tileSurfaceYInArea ? num(combatDeps.tileSurfaceYInArea(tile, zoneId), 0) : 0;
              if (worldY > groundY + 1.275 * TENT_HEIGHT_SCALE * (isLongTent(prop) ? 2 : 1)) continue;
            }
            return true;
          }
        }
        return false;
      },
    });
    return true;
  }

  function reservedSites(zoneId) {
    const zoneState = state.zones.get(zoneId);
    if (!zoneState) return [];
    return [zoneState.chiefReservation,...zoneState.smallCamps.map(camp=>camp.instance),...(zoneState.nightCamps||[]).map(camp=>camp.instance)].map(instance=>instance?.site).filter(Boolean);
  } // Every stamped footprint, including the inactive chief reservation.
  function occupiedSites(zoneId) {
    const zoneState = state.zones.get(zoneId);
    return physicalCamps(zoneState).map(camp => {
      const site = camp?.instance?.site;
      return site ? { x:num(site.x, 0), y:num(site.y, 0), w:Math.max(1, num(site.w, 1)), h:Math.max(1, num(site.h, 1)) } : null;
    }).filter(Boolean);
  } // Exact live temporary-locale footprints used by other ecology systems that must not spawn through a Porakaneki camp.

  function tentCanvasTexture() {
    if (tentCanvasTextureCache) return tentCanvasTextureCache;
    tentCanvasTextureCache = new THREE.TextureLoader().load(
      'assets/textures/canvas.png',
      texture => {
        texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.needsUpdate = true;
      },
      undefined,
      () => window.__farmLog?.(`[${KEY}] canvas.png failed to load; tents are using the canvas-color fallback.`, 'warn', 'wildlife'),
    );
    tentCanvasTextureCache.wrapS = tentCanvasTextureCache.wrapT = THREE.ClampToEdgeWrapping;
    if ('colorSpace' in tentCanvasTextureCache && THREE.SRGBColorSpace) tentCanvasTextureCache.colorSpace = THREE.SRGBColorSpace;
    return tentCanvasTextureCache;
  }
  function isLongTent(prop) { return /_obj_tent_s$/.test(String(prop?.id || '')) && prop.w === 3 && prop.h === 4; } // Stamped chief tent footprint owns render, collision and entry dimensions.
  function tentMesh(prop, elevationY) {
    if (!tentPiece || !prop || !window.HousePieceGen?.buildGroupFromPiece) return null;
    const centerCol = prop.x + (prop.w || 1) * 0.5; // Used to preserve authored House Editor transforms relative to the camp footprint.
    const centerRow = prop.y + (prop.h || 1) * 0.5; // Used with centerCol so the outer prop group remains centered for runtime systems.
    const longTent = isLongTent(prop); // Stretch the original 2x2 art about the new stamped footprint center.
    const authored = window.HousePieceGen.buildGroupFromPiece(THREE, tentPiece, longTent ? centerCol - 1 : prop.x, longTent ? centerRow - 1 : prop.y, {
      elevationY,
      rotationDeg: prop.rot || 0,
      matCanvas: new THREE.MeshLambertMaterial({ color: 0x8b7656, map: tentCanvasTexture(), side: THREE.DoubleSide }),
      matDoorOpening: new THREE.MeshBasicMaterial({ color: 0x18130f, side: THREE.DoubleSide }),
    });
    authored.position.set(-centerCol, -elevationY, -centerRow);
    const group = new THREE.Group();
    group.add(authored);
    group.scale.y = TENT_HEIGHT_SCALE * (longTent ? 2 : 1); // Twice the neighboring tents, exactly.
    if (longTent) { group.scale.x = 1.5; group.scale.z = 2; }
    group.userData.projectileCoverHeightTiles = 1.275 * group.scale.y;
    group.userData.projectileCoverRadiusTiles = longTent ? 2 : 1.0;
    group.userData.projectileCoverKind = `${KEY}-tent`;
    return group;
  }
  function crateMesh() {
    const group = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.65, 0.75), new THREE.MeshLambertMaterial({ color: 0x6b4d2c }));
    box.position.y = 0.325;
    box.castShadow = true;
    group.add(box);
    return group;
  }
  function fireMesh(key = 'campfire') {
    const built = window.ProceduralFurniture?.buildFurnitureGroup?.(key, 0x6b4a28); // Reuses the same furniture catalog as ordinary placed campfires/bonfires.
    if (built) return built;
    const group = new THREE.Group(); // Fallback keeps the camp visible if procedural furniture has not initialized yet.
    const isBonfire = key === BONFIRE_KEY; // Used below to keep the fallback proportionate to the requested large fire.
    const flame = new THREE.Mesh(
      new THREE.ConeGeometry(isBonfire ? 0.38 : 0.18, isBonfire ? 0.9 : 0.48, 6),
      new THREE.MeshBasicMaterial({ color: 0xff8a22 }),
    );
    group.userData.fireHazard = true; // The fallback still represents a lit wilderness fire.
    flame.position.y = isBonfire ? 0.45 : 0.25;
    group.add(flame);
    return group;
  }

  function benchRecordForProp(camp, prop) {
    const width = Math.max(1, num(prop?.w, 2)); // Used to preserve the stamped log's rotated footprint center.
    const depth = Math.max(1, num(prop?.h, 1)); // Used with width for the exact wilderness-furniture placement record.
    return {
      id: `${camp.id}:${prop.id}`,
      mapId: camp.zoneId,
      sourceObjectType: 'fallenLog',
      furnitureKey: BENCHLOG_KEY,
      col: prop.x,
      row: prop.y,
      footprintW: width,
      footprintD: depth,
      centerX: prop.x + width * 0.5,
      centerZ: prop.y + depth * 0.5,
      yawDeg: num(prop.rot, 0),
      elevTier: 0,
    };
  }

  function registerCampBenchStations(camp) {
    if (camp?.benchStationsRegistered) return camp.props.filter(prop => prop.key === BENCHLOG_KEY).length * 2;
    if (!window.NpcScheduling?.registerNpcStations || !camp?.props?.length) return 0;
    const stations = []; // Registered below so ordinary NPC free-time AI can discover these logs through role:'sit'.
    for (const prop of camp.props) {
      if (prop.key !== BENCHLOG_KEY) continue;
      const record = benchRecordForProp(camp, prop); // Supplies the same placement center/yaw as the rendered wilderness log.
      for (let seatIndex = 0; seatIndex < 2; seatIndex++) {
        stations.push({
          id: `${KEY}_bench_${camp.id}_${prop.id}_${seatIndex}`,
          label: camp.kind === 'chief' ? 'Council Sitting Log' : 'Hunting Camp Sitting Log',
          area: camp.zoneId,
          c: record.col,
          r: record.row,
          rotY: record.yawDeg,
          pose: 'sit',
          roles: ['sit', `${KEY}-camp-rest`],
          furnitureKey: BENCHLOG_KEY,
          seatIndex,
        });
      }
    }
    if (stations.length) {
      window.NpcScheduling.registerNpcStations(stations, camp.zoneId);
      camp.benchStationsRegistered = true;
    }
    return stations.length;
  }

  function queueBenchLogMesh(camp, prop, zone, elevationY, failures = 0) {
    if (!window.FoliageFurnitureRenderer?.buildInstance) return;
    const record = benchRecordForProp(camp, prop); // Used by the shared wilderness-log renderer so camps do not duplicate log geometry.
    const generation = buildGeneration; // Used after the async V27 build to discard logs from a torn-down/rebuilt wilderness generation.
    const entry = { mesh: null, light: null, pending: true, record, failures, retryAtMs: 0 };
    camp.propMeshes.set(prop.id, entry);
    Promise.resolve().then(() => window.FoliageFurnitureRenderer.buildInstance(record, camp.zoneState?.layoutRef, {
      PLATEAU_UNIT: combatDeps?.PLATEAU_UNIT,
      NORMAL_TOP: combatDeps?.NORMAL_TOP,
    })).then(({ instance, data }) => {
      const liveEntry = camp.propMeshes.get(prop.id); // Used to ensure this result still belongs to the current camp before publishing it.
      if (generation !== buildGeneration || liveEntry !== entry || currentArea() !== camp.zoneId) {
        instance.parent?.remove?.(instance);
        return;
      }
      instance.position.set(record.centerX, elevationY, record.centerZ);
      instance.userData.porakanekiCampBench = true;
      instance.userData.porakanekiCampId = camp.id;
      markOutline(instance);
      zone.scene.add(instance);
      window.FoliageFurnitureRuntime?.registerExternalInstance?.(camp.zoneId, record, data, instance); // Shared wilderness seating buttons and anchors, not just NPC schedule stations.
      camp.propMeshes.set(prop.id, { mesh: instance, light: null, pending: false, record, data, sharedFoliage: true });
    }).catch(error => {
      if (generation !== buildGeneration || camp.propMeshes.get(prop.id) !== entry) return;
      entry.pending = false;
      entry.failures++;
      entry.retryAtMs = performance.now() + Math.min(60000, 2000 * 2 ** Math.min(5, entry.failures - 1));
      window.__farmLog?.(`[${KEY}] bench log failed (${prop.id}): ${error?.message || error}`, 'warn', 'wildlife');
    });
  }

  function ensureCampMeshes(camp) {
    const zone = combatDeps?.zoneScenes?.get?.(camp.zoneId); // Supplies the active Three.js scene for camp props.
    if (!zone?.scene || currentArea() !== camp.zoneId) return;
    registerCampBenchStations(camp);
    for (const prop of camp.props) {
      if (prop.destroyed) continue;
      const prior = camp.propMeshes.get(prop.id); // Used to avoid rebuilding both sync props and pending async bench logs every camp tick.
      if (prior?.mesh?.parent === zone.scene || prior?.pending) continue;
      if (prior?.retryAtMs > performance.now()) continue;
      if (prior) {
        prior.disposeCollision?.();
        if (prior.light) prior.light.parent?.remove?.(prior.light);
        if (prior.record) window.FoliageFurnitureRuntime?.unregisterExternalInstance?.(camp.zoneId, prior.record.id); // Avoid stale seat hitboxes during asynchronous mesh retries.
        if (prior.sharedFoliage) prior.mesh?.parent?.remove?.(prior.mesh); // Foliage's cloned prototype shares cached V27 geometry; never dispose that shared geometry on a scene rebuild.
        else disposeObject3D(prior.mesh);
        camp.propMeshes.delete(prop.id);
      }
      const col = prop.x + (prop.w || 1) * 0.5; // Runtime center used by fire/crate meshes and terrain sampling.
      const row = prop.y + (prop.h || 1) * 0.5; // Runtime center paired with col.
      const grid = combatDeps.getActiveGrid?.(); // Used below to place the prop on the live terrain surface.
      const tile = grid?.[Math.floor(row)]?.[Math.floor(col)]; // Used to resolve the exact surface elevation under this prop.
      const elevationY = tile && combatDeps.tileSurfaceYInArea ? num(combatDeps.tileSurfaceYInArea(tile, camp.zoneId), 0) : 0; // Shared world-space surface height for all camp props.

      if (prop.key === BENCHLOG_KEY) {
        queueBenchLogMesh(camp, prop, zone, elevationY, prior?.failures || 0);
        continue;
      }

      const isBonfire = prop.key === BONFIRE_KEY; // Used to select the large shared fire and its wider light radius.
      let mesh = prop.type === 'tent' ? tentMesh(prop, elevationY) : (isBonfire || prop.key === 'campfire') ? fireMesh(prop.key) : crateMesh(); // Keeps tent/fire/crate routing centralized.
      if (!mesh) continue;
      mesh.position.set(col, elevationY, row);
      markOutline(mesh);
      zone.scene.add(mesh);
      let light = null; // Stored with the mesh so teardown removes the matching fire light.
      if (isBonfire || prop.key === 'campfire') {
        light = new THREE.PointLight(0xff7722, isBonfire ? 1.75 : 1.1, isBonfire ? 7.5 : 3.2);
        light.position.set(col, elevationY + (isBonfire ? 0.8 : 0.45), row);
        light.userData.furnitureLightMask = true; // Local lights only show through the 2D fake-light overlay, same as bandit campfires.
        window.FurnitureLightRegistry?.register(light);
        zone.scene.add(light);
      }
      const disposeCollision = prop.key==='crateStack' ? window.WorldCollision?.registerPhysicalProp?.({
        id:'tribal-crate:'+camp.id+':'+prop.id,area:camp.zoneId,owner:mesh,
        bounds:{minX:col-.375,maxX:col+.375,minZ:row-.375,maxZ:row+.375,minY:elevationY,maxY:elevationY+.65}
      })?.dispose : null; // crateMesh uses a .75 × .65 × .75 box; no fire or tent interior is filled.
      camp.propMeshes.set(prop.id, { mesh, light, pending: false, disposeCollision });
    }
  }
  function ensureCurrentCampMeshes() {
    const zoneState = currentZoneState();
    for (const camp of physicalCamps(zoneState)) ensureCampMeshes(camp);
  }

  function senseTargets(scene) {
    const zoneState = currentZoneState(); // Same active area as this tribe's loaded camp props.
    if (!scene || !zoneState || combatDeps?.zoneScenes?.get?.(zoneState.zoneId)?.scene !== scene) return [];
    const roots = []; // Actual tents and fires, shared with the runtime's camp lifecycle and both tribes.
    for (const camp of physicalCamps(zoneState)) {
      const anchor = Number.isFinite(camp.center?.col) && Number.isFinite(camp.center?.row)
        ? { x: camp.center.col, z: camp.center.row } : null; // The shared camp footprint center prevents uneven visibility across its different tents.
      for (const prop of camp.props || []) {
        if (prop.destroyed || (prop.type !== 'tent' && prop.key !== BONFIRE_KEY && prop.key !== 'campfire')) continue;
        const root = camp.propMeshes.get(prop.id)?.mesh;
        if (root?.parent === scene && root.visible !== false) roots.push(anchor ? { root, anchor } : root);
      }
    }
    return roots;
  }

  function tentCenters(camp) {
    return (camp?.props || []).filter(prop => prop.type === 'tent' && !prop.destroyed && !prop.burning).map(prop => ({ col: prop.x + (prop.w || 1) * 0.5, row: prop.y + (prop.h || 1) * 0.5 }));
  }

  function getNearbyGiftWalker(x, z, radius = GIFT_REACH_TILES) {
    if (!Number.isFinite(x) || !Number.isFinite(z)
      || (window.NpcRapport?.canGiftToday?.(CHIEF_ID) === false && window.NpcGifting?.isTribalTrophyHeld?.() !== true)) return null; // Once the daily gift was used, only a held trophy can request another hunter interaction.
    let closest = null; // Reuses cached hunter proxies so the action bar does not refresh every frame.
    let distance = Math.max(0, Math.min(GIFT_REACH_TILES, num(radius, GIFT_REACH_TILES))); // Neither an external caller nor a stale action may reach beyond two tiles.
    for (const camp of activeCamps(currentZoneState())) for (const hunter of camp.hunters) {
      const entity = hunter.entity; // Only living, visible, neutral residents can accept a gift.
      if (!entity || entity.health <= 0 || entity._porakanekiPlannerControlled !== true || entity._chunkCombatTarget || !entity.avatarRef?.group?.visible || entity.areaId !== currentArea()) continue;
      const nextDistance = Math.hypot(entity.x / combatDeps.TILE - x, entity.y / combatDeps.TILE - z); // Matches named NPC interaction distances.
      if (nextDistance > distance || (closest && nextDistance === distance)) continue; // A hunter exactly two tiles away is still in reach; ties keep the prior proxy stable.
      distance = nextDistance;
      entity._porakanekiGiftWalker ||= { rec: { ...entity.rosterRecord, id: hunter.id, name: `${LABEL} Hunter`, species: SPECIES_ID }, isTribeHunter: true, tribeId: KEY, isPorakanekiHunter: KEY === 'porakaneki' }; // Cached interaction-only proxy shares the actual hunter root.
      entity._porakanekiGiftWalker.root = entity.avatarRef.group;
      entity._porakanekiGiftWalker.area = entity.areaId;
      entity._porakanekiGiftWalker.tribeCampKind = camp.kind; // Currency trades at the seasonal great camp can use an ordinary resident, not only the chief.
      closest = entity._porakanekiGiftWalker;
    }
    return closest;
  }

  function greatCampTransitionAt(area, col, row) {
    if (state.chiefZoneId !== area) return null;
    const camp = state.zones.get(area)?.chiefCamp;
    if (!camp || !window.TribalGreatCamps) return null;
    camp.entrances ||= window.TribalGreatCamps.transitions(camp, KEY); // Once per seasonal stamp, discarded on migration.
    return camp.entrances.find(t => t.col === col && t.row === row && !t.prop.destroyed) || null;
  }
  function restoreNonHostileFavor() {
    const relation = relationshipState();
    if (!relation || !cfg || !attackOnSight(relation)) return false;
    const threshold = Math.floor(num(cfg.reputation?.attackOnSightFavor, -5)) + 1; // Lowest whole Favor point above the actual hostility boundary.
    adjustFavor(threshold - num(relation.favor, 0), 'tribal_peace_tribute');
    return !attackOnSight(relation);
  }

  function isAtChiefCamp(walker) {
    if (window.TribalGreatCamps?.roleFor(walker)?.tribe === KEY && walker?.area === window.TribalGreatCamps.mapId(KEY)) return true; // Named service actors live in the long tent.
    const camp = state.zones.get(state.chiefZoneId)?.chiefCamp; // Only the currently active seasonal great camp buys enemy trophies.
    if (!camp || !walker || (walker.area || walker.areaId || currentArea()) !== camp.zoneId) return false;
    if (walker.isTribeHunter) return walker.tribeId === KEY && walker.tribeCampKind === 'chief'; // Hunter proxy is minted by getNearbyGiftWalker from a verified active camp.
    if (walker.rec?.id !== (cfg?.reputation?.npcId || CHIEF_ID)) return false;
    const site = camp.instance?.site; // Stamped tile-space rectangle; the chief may wander a couple of tiles around its edge.
    const position = walker.root?.position;
    const tileSize = Number(combatDeps?.TILE) || 1; // NPC root coordinates are world units; camp site bounds are tile indices.
    const col = Number(position?.x) / tileSize; // Named chief must use the same tile basis as the ordinary hunter gifting proxy.
    const row = Number(position?.z) / tileSize;
    return !!site && Number.isFinite(col) && Number.isFinite(row)
      && col >= site.x - 2 && col <= site.x + site.w + 2
      && row >= site.y - 2 && row <= site.y + site.h + 2;
  }

  function chiefWalker() {
    const id = cfg?.reputation?.npcId || CHIEF_ID;
    return schedulingDeps?.npcWalkers?.find?.(walker => walker?.rec?.id === id) || null;
  }
  function authorChiefBehavior() {
    if (window.TribalGreatCamps) return true; // Fixed indoor station replaces the former outdoor chief agenda. Retain standalone legacy fallback.
    const camp = state.zones.get(state.chiefZoneId)?.chiefCamp;
    const walker = chiefWalker();
    if (!camp || !walker?.rec || !window.NpcScheduling?.registerNpcStations) return false;
    const key = `${state.chiefSeason}:${camp.id}:${camp.center.col.toFixed(2)}:${camp.center.row.toFixed(2)}`;
    if (state.chiefBehaviorKey === key && walker.rec.scheduleHooks?.__porakanekiCampRuntime) return true;

    const role = `${KEY}-chief-sleep`;
    registerCampBenchStations(camp);
    window.NpcScheduling.registerNpcStations(tentCenters(camp).map((tent, index) => ({
      id: `${KEY}_chief_sleep_${camp.zoneId}_${index}`,
      label: `${LABEL} Chief Camp Tent`,
      area: camp.zoneId,
      c: tent.col,
      r: tent.row,
      pose: 'lie',
      roles: [role],
    })), camp.zoneId);

    walker.rec.gender = 'male';
    walker.rec.species = SPECIES_ID;
    walker.rec.appearance = { ...(walker.rec.appearance || {}), speciesId: SPECIES_ID, gender: 'male' };
    walker.rec.scheduleHooks = {
      ...(walker.rec.scheduleHooks || {}),
      defaultMapId: camp.zoneId,
      defaultPosition: { c: camp.center.col, r: camp.center.row },
      __porakanekiCampRuntime: true,
      rules: [],
    };
    walker.rec.agenda = [
      { id: `${KEY}_sleep_late`, activity: 'goToRole', obligation: 'plan', window: ['22:00', '23:59'], destinationRole: role, destinationArea: camp.zoneId, activityLabel: 'sleeping' },
      { id: `${KEY}_sleep_early`, activity: 'goToRole', obligation: 'plan', window: ['00:00', '06:00'], destinationRole: role, destinationArea: camp.zoneId, activityLabel: 'sleeping' },
      { id: `${KEY}_day`, activity: 'break', obligation: 'leisure', window: ['06:00', '22:00'], destinationArea: camp.zoneId, activityLabel: 'around the chief camp' },
    ];
    state.chiefBehaviorKey = key;
    return true;
  }

  function relationshipState() {
    const id = cfg?.reputation?.npcId || CHIEF_ID;
    return window.DialogueContent?.getNpcDlgState?.(id) || window.DialogueContent?.npcDlgState?.get?.(id) || null;
  }
  function memoryHas(relation, event) { return !!relation?.memory?.some?.(entry => entry?.event === event || entry?.type === event); }
  function pushMemory(relation, event) {
    if (!relation) return;
    relation.memory ||= [];
    relation.memory.push({ event, day: gameDay(), ts: Date.now() });
    if (relation.memory.length > 50) relation.memory.shift();
  }
  function initializeReputation() {
    const relation = relationshipState();
    if (!relation) return false;
    const rep = cfg?.reputation || {};
    const marker = rep.initializationMemoryEvent || `${KEY}_faction_initialized`;
    if (memoryHas(relation, marker)) return true;
    const current = Number(relation.favor);
    if (!Number.isFinite(current) || current === 0) relation.favor = num(rep.initialFavor, -3);
    // Existing Favor is stored in points, not the obsolete -5..10 display
    // range. Never truncate a saved chief's earned relationship on first visit.
    pushMemory(relation, marker);
    state.lastReason = `reputation-initialized:${relation.favor}`;
    return true;
  }
  function favor() { initializeReputation(); return num(relationshipState()?.favor, 0); }
  function peacefulRapport() {
    return num(window.NpcRapport?.get?.(cfg?.reputation?.npcId || CHIEF_ID), 0) > 0;
  }
  function adjustFavor(amount, reason) {
    const relation = relationshipState();
    if (!relation || !amount) return favor();
    if (window.DialogueContent?.adjustNpcFavor) {
      window.DialogueContent.adjustNpcFavor(cfg?.reputation?.npcId || CHIEF_ID, amount, reason, false, true);
      return relation.favor;
    }
    relation.favor = num(relation.favor, 0) + amount; // Isolated legacy fallback uses exact points too.
    pushMemory(relation, reason);
    window.WorldPopupText?.queueReward?.('favor', `${amount > 0 ? '+' : '-'}${Math.abs(amount)} ${LABEL} Favor`);
    return relation.favor;
  }

  function chooseLine(lines) {
    if (!Array.isArray(lines) || !lines.length) return '';
    return lines[Math.floor(rand() * lines.length)] || lines[0];
  }
  function speakOverheadFromWalker(walker, text, options = {}) {
    if (text && walker?.root && window.AmbientDialogue?.show) {
      const shown = window.AmbientDialogue.show(walker.root, text, {
        speakerId: walker.rec?.id || CHIEF_ID,
        profile: walker.profile,
        mode: 'chathead',
        tone: options.tone || 'greeting',
        faceWalker: walker, faceMode: 'head', // Chief gaze via AmbientDialogue neck owner.
        faceTarget: { get x() { return combatDeps.player.x / combatDeps.TILE; }, get z() { return combatDeps.player.y / combatDeps.TILE; } },
      });
      if (shown) return true;
    }
    if (text && options.allowToastFallback !== false) combatDeps.showToast?.(text, options.important !== false);
    return false;
  }
  function speakOverheadFromHunter(hunter, text, options = {}) {
    const entity = hunter?.entity;
    const anchor = entity?.avatarRef?.group;
    if (text && anchor?.visible && entity.areaId === hunter?.camp?.zoneId && window.AmbientDialogue?.show) {
      const profile = window.NpcAvatarPreview?.buildProfileFromNpcExport?.(entity.rosterRecord) || null;
      const shown = window.AmbientDialogue.show(anchor, text, {
        speakerId: entity.id,
        profile,
        mode: profile ? 'chathead' : 'overhead',
        tone: options.tone || 'greeting',
      });
      if (shown) { entity._speechLook = { target: combatDeps.player, untilMs: nowMs() + (shown.durationMs || 4000), tone: options.tone || 'greeting' }; return true; }
    }
    if (text && options.allowToastFallback !== false) combatDeps.showToast?.(text, options.important !== false);
    return false;
  }
  function speakerHunterFor(camp, maxDistanceTiles = Infinity) {
    const player = playerTilePosition();
    if (!camp || !player || !combatDeps?.TILE) return null;
    let nearest = null; // Only an actually materialized hunter close enough to the player can deliver a warning.
    let nearestDistance = maxDistanceTiles;
    for (const hunter of camp.hunters || []) {
      const entity = hunter?.entity;
      if (!(entity?.health > 0) || entity.areaId !== camp.zoneId || !entity.avatarRef?.group?.visible) continue;
      const distance = Math.hypot(entity.x / combatDeps.TILE - player.col, entity.y / combatDeps.TILE - player.row); // Live combat coordinates, not a possibly stale abstract planner position.
      if (distance <= nearestDistance) { nearest = hunter; nearestDistance = distance; }
    }
    return nearest;
  }
  function resetCampWarning(camp) {
    if (!camp) return;
    camp.warningEnteredAtMs = 0;
    camp.warningInitialShown = false;
    camp.warningEscalated = false;
    for (const hunter of camp.hunters || []) if (hunter?.entity?._speechLook?.tone === 'warning') hunter.entity._speechLook = null;
  }
  function updateTerritoryWarnings() {
    const rep = cfg?.reputation || {};
    const currentFavor = favor();
    const zoneState = currentZoneState();
    const camps = activeCamps(zoneState);
    if (!zoneState || !combatDeps?.player || peacefulRapport() || currentFavor >= 0 || currentFavor <= num(rep.attackOnSightFavor, -5)) {
      for (const camp of camps) resetCampWarning(camp);
      return;
    }
    const playerCol = combatDeps.player.x / combatDeps.TILE, playerRow = combatDeps.player.y / combatDeps.TILE;
    let nearest = null, nearestDistance = Infinity;
    for (const camp of camps) {
      const distance = Math.hypot(playerCol - camp.center.col, playerRow - camp.center.row);
      if (distance < nearestDistance) { nearest = camp; nearestDistance = distance; }
    }
    for (const camp of camps) if (camp !== nearest) resetCampWarning(camp);
    if (!nearest || nearestDistance > num(rep.warningRadiusTiles, 10)) { resetCampWarning(nearest); return; }
    const warningSpeakerReach = rep.warningSpeakerRadiusTiles == null ? Infinity : Math.max(0, num(rep.warningSpeakerRadiusTiles, 0)); // Porakaneki require a speaker within two tiles; other tribes retain their prior speaker rules.

    // A warning is not considered delivered until a real materialized hunter
    // successfully owns an Ambient Dialogue bubble. This avoids the old race
    // where territory detection ran before async materialization, consumed the
    // one-shot flag, and permanently degraded the warning to a HUD toast.
    if (!nearest.warningInitialShown) {
      const text = chooseLine(rep.initialWarnings);
      const speaker = speakerHunterFor(nearest, warningSpeakerReach);
      if (text && speaker && speakOverheadFromHunter(speaker, text, { tone: 'warning', important: false, allowToastFallback: false })) {
        nearest.warningInitialShown = true;
        nearest.warningEnteredAtMs = nowMs();
      }
      return;
    }
    if (!nearest.warningEscalated && nowMs() - nearest.warningEnteredAtMs >= num(rep.warningStaySeconds, 10) * 1000) {
      const text = chooseLine(rep.escalationWarnings);
      const speaker = speakerHunterFor(nearest, warningSpeakerReach);
      if (text && speaker && speakOverheadFromHunter(speaker, text, { tone: 'warning', important: false, allowToastFallback: false })) nearest.warningEscalated = true;
    }
  }

  function friendlyGreetingAllowed() {
    return favor() >= num(cfg?.reputation?.greetingFavorThreshold, 1) || (KEY === 'porakaneki' && peacefulRapport()); // Temporary friendly Rapport should not leave a neutral Porakaneki silently neither greeting nor warning.
  }
  function maybeChiefGreeting() {
    if (!friendlyGreetingAllowed() || currentArea() !== state.chiefZoneId) return;
    const walker = chiefWalker();
    if (!walker?.root || walker.area !== currentArea() || !combatDeps?.player) return;
    const distance = Math.hypot(walker.root.position.x - combatDeps.player.x / combatDeps.TILE, walker.root.position.z - combatDeps.player.y / combatDeps.TILE);
    if (distance > num(cfg?.reputation?.greetingRadiusTiles, 3)) return;
    const marker = `${KEY}_chief_greet_day_${gameDay()}`;
    const relation = relationshipState();
    if (!relation || memoryHas(relation, marker)) return;
    const text = chooseLine(cfg?.reputation?.greetingLines) || `The ${LABEL} chief greets you.`;
    if (speakOverheadFromWalker(walker, text, { tone: 'greeting', allowToastFallback: false })) {
      pushMemory(relation, marker); // Do not consume the once-per-day greeting before AmbientDialogue has displayed the actual bubble.
      state.greetings += 1;
    }
  }

  // Kept for debug/test compatibility with older snapshots; chunk equality is
  // no longer the LOD gate. The real gate below is radial and hysteretic.
  function chunkSizeTiles() { return Math.max(2, Math.floor(num(cfg?.behavior?.fullSimulationChunkTiles, 10))); }
  function chunkOf(col, row) {
    const size = chunkSizeTiles();
    return { x: Math.floor(col / size), y: Math.floor(row / size) };
  }
  function fullSimulationRadiusTiles() {
    return Math.max(2, num(cfg?.behavior?.fullSimulationRadiusTiles, chunkSizeTiles() * 1.2));
  }
  function fullSimulationReleaseRadiusTiles() {
    const enter = fullSimulationRadiusTiles();
    return Math.max(enter + 0.5, num(cfg?.behavior?.fullSimulationReleaseRadiusTiles, enter + 4));
  }
  function detailedEntityActive(hunter) {
    const entity = hunter?.entity;
    return !!entity && entity.areaId === hunter.camp.zoneId && !!entity.avatarRef?.group?.visible;
  }
  function simulationDistanceToPlayer(hunter) {
    if (!hunter || currentArea() !== hunter.camp.zoneId) return Infinity;
    const player = playerTilePosition();
    if (!player) return Infinity;
    return Math.hypot(hunter.x - player.col, hunter.y - player.row);
  }

  function sharesPlayerChunk(hunter) {
    const distance = simulationDistanceToPlayer(hunter);
    if (!Number.isFinite(distance)) return false;
    const playerChunk = playerStreamChunk();
    const hunterChunk = streamChunkOfTile(hunter.x, hunter.y);
    if (sameStreamChunk(playerChunk, hunterChunk)) return true; // Everything in the player's own streamed chunk is live, even at its far corners.
    // Once live, keep the resident live until the wider release radius. That
    // prevents edge oscillation/rebuild thrash; faction fights cover the same
    // release radius (entityInPlayerEcologyRange).
    return distance <= (detailedEntityActive(hunter) ? fullSimulationReleaseRadiusTiles() : fullSimulationRadiusTiles());
  }


  function weaponRoll(rng = rand) {
    const authored = Array.isArray(cfg?.equipment?.weaponShapes) && cfg.equipment.weaponShapes.length ? cfg.equipment.weaponShapes : ['fishingspear', 'hatchet', 'dagger']; // Cultural Porakaneki club is allowed only if its held shape is registered.
    const shapes = combatDeps?.HELD_SHAPE_DEFS ? authored.filter(shape => { const def = combatDeps.HELD_SHAPE_DEFS[shape]; return !!def && (!Array.isArray(def.slots) || def.slots.includes('weapon')); }) : authored; // Active actors require a registered weapon; test/data-only catalog entries may omit optional slot metadata.
    return shapes[Math.floor(rng() * shapes.length)] || 'fishingspear';
  }
  // Like bandit camps, danger uses distance from the wilderness entrance and
  // the shared Town Value distribution. Roll once per resident lifetime, not
  // on rig creation/retirement or a frame tick.
  function hunterCombatTier(hunter, base) {
    if (Number.isInteger(hunter.combatTier)) return hunter.combatTier;
    const progression = window.EnemyTierProgression; // Same eight danger tiers as bandits.
    const avengerBias = isAvenger(hunter) ? Math.max(0, Math.floor(num(avengerCfg()?.tier, 1))) : 0; // Preserve Avengers' relative advantage as a geographic bias, not a fixed tier.
    const entry = hunter.camp?.zoneState?.view?.entry;
    const center = hunter.camp?.center;
    const per = num(base?.difficultyTiers?.tierDistanceTiles, 12);
    const maxTier = num(base?.difficultyTiers?.maxTier, 7);
    const geographic = entry && center && per > 0
      ? clamp(Math.floor(Math.hypot(center.col - entry.x, center.row - entry.y) / per) + avengerBias, 0, maxTier)
      : avengerBias;
    const rng = seededRng(`${generationYear()}:${hunter.id}:${hunter.combatGeneration || 0}:danger`); // Independent of pathing, weapon shapes and async materialization order.
    hunter.combatTier = progression?.rollDangerTier?.(geographic, rng) ?? avengerBias;
    return hunter.combatTier;
  }
  function hunterCombatMetal(hunter, tier) {
    if (hunter.combatMetalKey) return hunter.combatMetalKey;
    const keys = combatDeps?.VERDIGRIS_METAL_KEYS;
    const rng = seededRng(`${generationYear()}:${hunter.id}:${hunter.combatGeneration || 0}:metal`); // Stable weapon alloy for this resident's lifetime.
    const maxTier = window.EnemyTierProgression?.MAX_TIER || 7;
    hunter.combatMetalKey = (keys?.length && window.MetalRarity?.pick?.(rng, keys, { progress: tier / maxTier, bonus: false }))
      || cfg?.equipment?.weaponMetalKey || 'nativeCopper';
    return hunter.combatMetalKey;
  }
  function weaponDef(shapeKey, metalKey) {
    const shape = combatDeps?.HELD_SHAPE_DEFS?.[shapeKey] || {};
    return {
      shapeKey,
      metalKey,
      weaponKey: combatDeps?.craftedToolItemKey?.(shapeKey, metalKey) || shapeKey,
      attackTag: shape.dmgType || 'sharp',
      ranged: ['dagger', 'hatchet', 'fishingspear'].includes(shapeKey),
      rangedWeaponKey: combatDeps?.craftedToolItemKey?.(['dagger', 'hatchet', 'fishingspear'].includes(shapeKey) ? shapeKey : 'fishingspear', metalKey) || `fishingspear_${metalKey}`, // Club wielders carry an additional spear to use from unreachable ledges.
    };
  }
  function randomCampPoint(camp, rng = rand) {
    const radius = num(cfg?.behavior?.campSocialRadiusTiles, 8);
    return randomPointAround(camp, camp.center, 1.5, radius, rng);
  }
  function makeResident(camp, id, rng, extra = null) {
    const index = camp.hunters.length;
    const spawn = randomCampPoint(camp, rng);
    let cohortIndex = null; // Assign each ordinary hunter to its former camp cohort; Avengers are excluded below.
    if (index < camp.residentTarget) {
      let offset = index; // Position in the combined resident roll, used to find the cohort's original size.
      for (let i = 0; i < camp.cohortSizes.length; i++) {
        if (offset < camp.cohortSizes[i]) { cohortIndex = i; break; }
        offset -= camp.cohortSizes[i];
      }
    }
    camp.hunters.push({
      id,
      index,
      camp,
      cohortIndex,
      weaponShape: weaponRoll(rng),
      x: spawn.col,
      y: spawn.row,
      activity: 'camp',
      target: null,
      decisionT: rng() * 2,
      entity: null,
      building: false,
      dormantSinceMs: null,
      sleepDay: -1,
      sleepPoint: null,
      greetingDay: -1,
      lastHealth: null,
      killCounted: false,
      ...extra,
    });
  }
  function ensureCampHunters(camp) {
    if (!camp?.center || camp.spawnDisabled) return;
    while (camp.hunters.length < camp.residentTarget) makeResident(camp, `${camp.id}:resident:${camp.hunters.length}`, camp.rng);
    if (!camp.avengerBand && isAvengerHome(camp)) seedAvengerBand(camp);
  }

  function gameClockHours() { return gameDay() * 24 + gameHour(); } // Monotonic game time for short reprieves that may cross midnight.
  function avengerCfg() { return cfg?.avengers && cfg.avengers.enabled !== false ? cfg.avengers : null; }
  function isAvenger(hunter) { return hunter?.role === 'avenger'; }
  function isAvengerHome(camp) { return !!avengerCfg() && camp?.kind === 'small' && camp.zoneState?.smallCamps?.[0] === camp; }
  function seedAvengerBand(camp) {
    const av = avengerCfg();
    const rng = seededRng(`${generationYear()}:${camp.id}:avengers`); // Own stream so the band never reshuffles the residents' party rolls.
    camp.avengerBand = { quarry: null, patrolTarget: null, routeStep: 0, kills: 0, losses: 0, escapes: 0, withdrawals: 0,
      retreatUntil: -Infinity, lastEscapeId: null, killDay: -1, killsToday: 0, escaped: new Map(), rng };
    const riders = clamp(Math.floor(num(av.riders, 3)), 1, 6);
    const shapes = Array.isArray(av.weaponShapes) && av.weaponShapes.length ? av.weaponShapes : null;
    for (let i = 0; i < riders; i++) {
      makeResident(camp, `${camp.id}:avenger:${i}`, rng, {
        role: 'avenger',
        mountSpecies: String(av.mountSpecies || 'nazgraku'),
        ...(shapes ? { weaponShape: shapes[Math.floor(rng() * shapes.length)] || shapes[0] } : null),
      });
    }
  }
  function avengerRiders(camp) {
    return camp.hunters.filter(hunter => isAvenger(hunter) && !hunter.slain && !hunter.killCounted && (!hunter.entity || hunter.entity.health > 0));
  }
  function quarryRuntime() {
    const tribeId = avengerCfg()?.quarryTribe;
    return tribeId ? tribeRuntimes.find(runtime => runtime.tribeId === tribeId) || null : null;
  }
  function quarryAlive(quarry, zoneId) {
    return !!quarry && !quarry.slain && !quarry.killCounted && !(quarry.entity && quarry.entity.health <= 0) && quarry.camp?.zoneId === zoneId;
  }
  function quarryLive(quarry) { return !!quarry?.entity && quarry.entity.health > 0 && !!quarry.entity.avatarRef?.group?.visible; }
  function assignAvengerFormation(camp, riders, center) {
    const band = camp.avengerBand;
    const radius = Math.max(0.6, num(avengerCfg()?.formationRadiusTiles, 1.3));
    riders.forEach((rider, index) => {
      const angle = (index / riders.length) * Math.PI * 2 + band.routeStep * 0.73;
      rider.activity = band.quarry ? 'avenge' : 'patrol';
      rider.target = nearestOpenPoint(camp.zoneState, center.col + Math.cos(angle) * radius, center.row + Math.sin(angle) * radius);
    });
  }
  // The rival group around a point: every living quarry-tribe resident within
  // avengers.groupRadiusTiles (live residents report their on-screen position).
  function outnumbered(camp, riders, col, row) {
    const group = quarryRuntime()?.huntersNear?.(camp.zoneId, col, row, num(avengerCfg()?.groupRadiusTiles, 6)) || 0;
    return group > riders.length;
  }
  // Mounted riders can always disengage: break off, ride home and regroup.
  function withdrawAvengerBand(camp, riders, quarry) {
    const band = camp.avengerBand, av = avengerCfg();
    const clock = gameClockHours();
    band.retreatUntil = clock + Math.max(0, num(av.retreatHours, 1));
    if (quarry) band.escaped.set(quarry.id, clock + Math.max(0, num(av.escapeReprieveHours, 2)));
    band.quarry = null;
    band.withdrawals += 1;
    state.avengerWithdrawals += 1;
    state.lastReason = `${KEY}-avengers-withdrew:${camp.id}:${quarry?.id || '-'}`;
    band.patrolTarget = { col: camp.center.col, row: camp.center.row };
    band.routeStep += 1;
    assignAvengerFormation(camp, riders, band.patrolTarget);
    for (const rider of riders) rider.activity = 'withdraw';
    markAvengerRetreat(riders, true);
  }
  function markAvengerRetreat(riders, retreating) {
    for (const rider of riders) if (rider.entity) rider.entity._avengerRetreating = retreating; // Read by updateChunkEcology and makeNeutral.
  }

  // Band planner, 5 Hz. Picks the nearest travelling rival within reach, rides
  // the whole band at it, and slays it on contact only when nobody involved is
  // live on screen; a visible encounter is fought out by updateChunkEcology.
  // The Porakaneki mean to wipe the Omgurku out: a band hunts without a daily
  // limit unless avengers.killsPerDay (> 0) sets one. An off-screen catch is
  // still a contest, not a sure kill (see resolveAvengerCatch). The band only
  // takes on groups no larger than itself; if the quarry's group outnumbers
  // it (on or off screen) it withdraws home to regroup, so Omgurku are safest
  // travelling together and the Avengers prey on stragglers.
  function updateAvengerBand(camp) {
    const band = camp?.avengerBand, av = avengerCfg();
    if (!band || !av) return;
    const riders = avengerRiders(camp);
    if (!riders.length) { band.quarry = null; return; }
    const retreating = band.retreatUntil > gameClockHours();
    markAvengerRetreat(riders, retreating);
    if (retreating) {
      for (const rider of riders) { rider.activity = 'withdraw'; rider.target ||= { ...band.patrolTarget }; } // Riders replaced mid-retreat join the ride home.
      return;
    }
    if (!avengerExpeditionAllowed(camp)) {
      // End abstract pursuit, not a live combat action. Detailed combat and
      // outnumbered withdrawals retain their existing precedence.
      band.quarry = null;
      band.patrolTarget = null;
      for (const rider of riders) {
        if (rider.activity !== 'camp' || !rider.target) rider.target = randomCampPoint(camp);
        rider.activity = 'camp';
      }
      return;
    }
    if (band.killDay !== gameDay()) { band.killDay = gameDay(); band.killsToday = 0; }
    const dailyCap = Math.floor(num(av.killsPerDay, 0)); // 0 = no limit.
    const sated = dailyCap > 0 && band.killsToday >= dailyCap;
    if (band.quarry && (sated || !quarryAlive(band.quarry, camp.zoneId)
        || (expeditionsEnabled() && !quarryRuntime()?.isTravellingHunter?.(band.quarry, num(av.travellerMinDistanceTiles, 8))))) {
      // A recalled quarry must not lure the abstract band into its home camp.
      // This does not clear a live actor's ecology combat target.
      band.quarry = null;
    }
    if (!band.quarry && !sated) {
      const lead = riders[0];
      let quarry = null, best = num(av.seekRadiusTiles, 64);
      for (const traveller of quarryRuntime()?.travellingHunters?.(camp.zoneId, num(av.travellerMinDistanceTiles, 8)) || []) {
        if (num(band.escaped.get(traveller.id), -Infinity) > gameClockHours()) continue; // Brief reprieve for a traveller that just got away.
        const d = Math.hypot(traveller.x - lead.x, traveller.y - lead.y);
        if (d <= best && !outnumbered(camp, riders, traveller.x, traveller.y)) { quarry = traveller; best = d; }
      }
      if (quarry) {
        band.quarry = quarry;
        band.routeStep += 1;
        state.lastReason = `${KEY}-avengers-ride:${camp.id}:${quarry.id}`;
      }
    }
    const quarry = band.quarry;
    if (!quarry) {
      const arrived = band.patrolTarget && riders.every(rider => Math.hypot(rider.x - band.patrolTarget.col, rider.y - band.patrolTarget.row) <= 2.5);
      if (!band.patrolTarget || arrived || riders.some(rider => rider.activity === 'avenge')) {
        band.patrolTarget = randomPointAround(camp, camp.center, 3, Math.max(4, num(av.patrolRadiusTiles, 18)), band.rng);
        band.routeStep += 1;
        assignAvengerFormation(camp, riders, band.patrolTarget);
      }
      return;
    }
    if (outnumbered(camp, riders, quarry.x, quarry.y)) { // The quarry joined up with others (or riders fell): break off.
      withdrawAvengerBand(camp, riders, quarry);
      return;
    }
    band.patrolTarget = null;
    assignAvengerFormation(camp, riders, { col: quarry.x, row: quarry.y });
    const reach = num(av.catchRadiusTiles, 1.6) + num(av.formationRadiusTiles, 1.3);
    const caught = riders.some(rider => Math.hypot(rider.x - quarry.x, rider.y - quarry.y) <= reach);
    if (!caught || riders.some(detailedEntityActive) || quarryLive(quarry)) return;
    resolveAvengerCatch(camp, riders, quarry);
    band.quarry = null;
  }
  // The quarry fights back: it may kill a rider (and get away) or, rarely,
  // outrun the Nazgraku; otherwise the band kills it. Either escape only buys
  // a reprieve of avengers.escapeReprieveHours before the band rides again. Slain riders are replaced like any
  // other off-screen loss (replaceSlainResidents).
  function resolveAvengerCatch(camp, riders, quarry) {
    const band = camp.avengerBand, av = avengerCfg();
    const riderLoss = clamp(num(av.riderLossChance, 0.10), 0, 1);
    const escape = clamp(num(av.quarryEscapeChance, 0.05), 0, 1 - riderLoss);
    const roll = rand();
    const where = `${camp.id}:${quarry.id}`;
    if (roll < riderLoss + escape) {
      band.escaped.set(quarry.id, gameClockHours() + Math.max(0, num(av.escapeReprieveHours, 2)));
      band.lastEscapeId = quarry.id;
      band.escapes += 1;
      state.avengerEscapes += 1;
      if (roll < riderLoss) {
        const rider = riders[Math.floor(rand() * riders.length)] || riders[0];
        rider.slain = true;
        rider.materializationLifeRevision = (rider.materializationLifeRevision || 0) + 1; // Reject any pending avatar from the deceased resident's lifetime.
        rider.slainDay = gameDay();
        rider.activity = 'slain';
        rider.target = null;
        teardownEntity(rider);
        band.losses += 1;
        state.avengerLosses += 1;
        state.lastReason = `${KEY}-avenger-slain:${where}:${rider.id}`;
        window.__farmLog?.(`[${KEY}] Travelling hunter ${quarry.id} killed Avenger ${rider.id} and escaped`, 'wildlife');
      } else {
        state.lastReason = `${KEY}-avengers-escaped:${where}`;
        window.__farmLog?.(`[${KEY}] Travelling hunter ${quarry.id} escaped the Avengers from ${camp.id}`, 'wildlife');
      }
      return 'escaped';
    }
    if (!quarryRuntime()?.slayHunter?.(quarry, `avenged-by:${camp.id}`)) return null;
    band.kills += 1;
    band.killsToday += 1;
    state.avengerKills += 1;
    state.lastReason = `${KEY}-avengers-slew:${where}`;
    window.__farmLog?.(`[${KEY}] Avengers from ${camp.id} slew travelling ${quarry.camp?.id || '?'} hunter ${quarry.id}`, 'wildlife');
    return 'killed';
  }

  function campDens(camp) {
    return Array.isArray(camp?.zoneState?.layoutRef?.dens)
      ? camp.zoneState.layoutRef.dens.filter(den => den && den.id != null && !den.collapsed && den.turnoverStage !== 'cleared' && den.turnoverStage !== 'ready' && den.isAnimalDen !== false) // Hunting parties only target caves an animal den lives in (js/cave-site-system.js).
      : [];
  }
  function denExteriorPoint(camp, den) {
    if (!camp || !den) return null;
    const candidates = [];
    if (den.mouthAnchor && Number.isFinite(Number(den.mouthAnchor.x)) && Number.isFinite(Number(den.mouthAnchor.y))) {
      candidates.push({ col: Number(den.mouthAnchor.x) + 0.5, row: Number(den.mouthAnchor.y) + 0.5 });
    }
    const x = num(den.x, NaN), y = num(den.y, NaN), w = Math.max(1, num(den.w, 1)), h = Math.max(1, num(den.h, 1));
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const cx = x + w * 0.5, cy = y + h * 0.5;
      candidates.push(
        { col: x - 1.25, row: cy },
        { col: x + w + 1.25, row: cy },
        { col: cx, row: y - 1.25 },
        { col: cx, row: y + h + 1.25 },
      );
    }
    for (const candidate of candidates) {
      const open = nearestOpenPoint(camp.zoneState, candidate.col, candidate.row);
      if (pointIsOpen(camp.zoneState, open.col, open.row)) return open;
    }
    return null;
  } // Targets only exterior walkable tiles; hunters never invoke den transitions or enter cavern maps.

  function huntingPartyMembers(camp, party) {
    const ids = party?.memberIds; // The specific cohort's membership, not every resident of the shared physical camp.
    if (!ids?.size) return [];
    return camp.hunters.filter(hunter => ids.has(hunter.id) && !hunter.killCounted && !hunter.slain && (!hunter.entity || hunter.entity.health > 0));
  }
  function huntingPartyFor(hunter) {
    if (!hunter?.huntPartyId) return null;
    return hunter.camp?.huntingParties?.find(party => party.id === hunter.huntPartyId && party.memberIds.has(hunter.id)) || null;
  }
  function clearHuntingParty(camp, party) {
    if (!camp || !party) return;
    for (const hunter of camp.hunters) {
      if (!party.memberIds.has(hunter.id)) continue;
      hunter.huntPartyId = null;
      hunter.huntDenId = null;
      hunter.huntRouteStep = -1;
      if (hunter.activity === 'hunt-den') { hunter.activity = 'camp'; hunter.target = null; hunter.decisionT = 0; }
    }
    window.SocialGroups?.disband(party.id);
    const index = camp.huntingParties.indexOf(party);
    if (index >= 0) camp.huntingParties.splice(index, 1); // Only this cohort disbands; every other independent party keeps moving.
  }
  function clearHuntingParties(camp) {
    for (const party of [...(camp?.huntingParties || [])]) clearHuntingParty(camp, party);
  }
  function chooseNextPartyDen(camp, party) {
    const dens = campDens(camp);
    if (!party || !dens.length) return false;
    const choices = dens.length > 1 ? dens.filter(den => String(den.id) !== String(party.denId)) : dens;
    const available = choices.filter(den => !camp.huntingParties.some(other => other !== party && String(other.denId) === String(den.id)));
    const shuffled = [...(available.length ? available : choices)]; // Prefer different dens for independent parties when enough exist.
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(party.rng() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const knownPopulation=window.WildlifeSpawn?.regionalDenPopulation; // Ask the wildlife owner only at a real party routing decision.
    if(knownPopulation){
      const populated=[],empty=[]; // Unknown and populated targets retain the existing deterministic shuffled ordering.
      for(const den of shuffled)(knownPopulation(camp.zoneId,den.id)===0?empty:populated).push(den);
      shuffled.splice(0,shuffled.length,...populated,...empty);
    }
    let den = null, target = null;
    for (const candidate of shuffled) {
      const exterior = denExteriorPoint(camp, candidate);
      if (!exterior) continue;
      den = candidate; target = exterior; break;
    }
    if (!den || !target) return false;
    party.denId = String(den.id);
    party.target = target;
    party.routeStep += 1;
    party.dwellT = 0;
    const members = huntingPartyMembers(camp, party);
    const radius = Math.max(0.6, num(cfg?.behavior?.denHuntFormationRadiusTiles, 1.15));
    members.forEach((hunter, index) => {
      const angle = ((index / Math.max(1, members.length)) * Math.PI * 2) + party.routeStep * 0.73;
      hunter.huntPartyId = party.id;
      hunter.huntDenId = party.denId;
      hunter.huntRouteStep = party.routeStep;
      hunter.activity = 'hunt-den';
      hunter.target = nearestOpenPoint(camp.zoneState, target.col + Math.cos(angle) * radius, target.row + Math.sin(angle) * radius);
      hunter.decisionT = Math.max(hunter.decisionT, num(cfg?.behavior?.decisionMaxSeconds, 11));
    });
    state.lastReason = `den-hunt-route:${camp.zoneId}:${camp.id}:${party.denId}`;
    return true;
  }
  function expeditionsEnabled() { return cfg?.behavior?.intermittentExpeditions === true; }
  function regionalHuntWindows(zoneId, day) {
    const zone=state.zones.get(zoneId); // Only established camps count; no offscreen camp placement or roster construction.
    if(!zone||!cfg||!Number.isInteger(day)||day<1)return [];
    const windows=[];
    for(let slot=0;slot<4;slot++){
      const plan=zoneExpedition(zoneId,day,6+slot*4,generationYear()); // Reuse authored expedition windows, not a second war timetable.
      if(expeditionsEnabled()&&(!plan[KEY]||window.WildlifeSpawn?.regionalExpeditionBlocked?.(zoneId,KEY,day,slot)))continue;
      const camp=zone.chiefCamp&&plan.chiefRoll<.25?zone.chiefCamp:zone.smallCamps[0];
      if(!camp||camp.spawnDisabled||!camp.center||!campDens(camp).length)continue;
      const cohort=Math.floor((KEY==='porakaneki'?plan.porakanekiCohort:plan.omgurkuCohort)*camp.cohortSizes.length);
      const minimum=Math.min(Math.max(2,Math.floor(num(cfg?.behavior?.denHuntGroupMin,2))),camp.cohortSizes[cohort]||0);
      if(minimum<2)continue;
      let available=0;
      for(const h of camp.hunters)if(h.cohortIndex===cohort&&!isAvenger(h)&&!h.slain&&!h.killCounted&&(!h.entity||h.entity.health>0))available++;
      if(available>=minimum)windows.push(slot);
    }
    return windows;
  }
  function scheduledCohortIndex(camp) {
    if (!expeditionsEnabled()) return null; // Legacy configs and independent tactical tests.
    const plan = zoneExpedition(camp.zoneId);
    if (isSleepingHour() || !plan[KEY] || window.WildlifeSpawn?.regionalExpeditionBlocked?.(camp.zoneId,KEY,gameDay(),plan.slot)) return -1;
    const selectedCamp = camp.zoneState.chiefCamp && plan.chiefRoll < 0.25
      ? camp.zoneState.chiefCamp : camp.zoneState.smallCamps[0];
    if (selectedCamp !== camp) return -1;
    const roll = KEY === 'porakaneki' ? plan.porakanekiCohort : plan.omgurkuCohort;
    return Math.floor(roll * camp.cohortSizes.length);
  }
  function avengerExpeditionAllowed(camp) {
    if (!expeditionsEnabled()) return true;
    const plan = zoneExpedition(camp.zoneId);
    return !isSleepingHour() && plan.porakaneki && plan.avengerRoll < 0.5;
  }
  function ensureHuntingParties(camp) {
    if (!camp || isSleepingHour()) return camp?.huntingParties || [];
    const selected = scheduledCohortIndex(camp); // Null = unrestricted; -1 = no party leaves this camp.
    if (selected !== null) {
      for (let i = camp.huntingParties.length - 1; i >= 0; i--) {
        const party = camp.huntingParties[i];
        if (party.cohortIndex !== selected) clearHuntingParty(camp, party);
      }
      if (selected < 0) return camp.huntingParties;
    }
    if (campDens(camp).length === 0) return camp.huntingParties;
    const configuredMin = Math.max(2, Math.floor(num(cfg?.behavior?.denHuntGroupMin, 2)));
    const configuredMax = Math.max(configuredMin, Math.floor(num(cfg?.behavior?.denHuntGroupMax, 3)));
    for (let cohortIndex = selected ?? 0; cohortIndex < camp.cohortSizes.length && (selected === null || cohortIndex === selected); cohortIndex++) {
      if (camp.huntingParties.some(party => party.cohortIndex === cohortIndex)) continue;
      const cohortSize = camp.cohortSizes[cohortIndex]; // One old camp's headcount; no hunting party may recruit from another cohort.
      const minSize = Math.min(configuredMin, cohortSize); // Old Omgurku two-resident cohorts remain viable as two-person patrols.
      const eligible = camp.hunters.filter(hunter => hunter.cohortIndex === cohortIndex && !isAvenger(hunter)
        && !hunter.killCounted && !hunter.slain && (!hunter.entity || hunter.entity.health > 0));
      if (eligible.length < minSize) continue;
      const rng = seededRng(`${generationYear()}:${camp.zoneId}:${KEY}-cohort-${cohortIndex}:hunt-${camp.huntingPartySeq}`); // Independent roll stream per original camp/party.
      const shuffled = [...eligible];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      const size = Math.min(eligible.length, minSize + Math.floor(rng() * (configuredMax - minSize + 1)));
      const members = shuffled.slice(0, size);
      const party = {
        id: `${camp.id}:hunt-party:${cohortIndex}:${gameDay()}:${camp.huntingPartySeq++}`,
        cohortIndex, // Stable original-camp index used to prevent members being borrowed by another party.
        minMembers: minSize, // A two-resident Omgurku cohort can hunt without altering normal 3–4-member groups.
        memberIds: new Set(members.map(hunter => hunter.id)),
        denId: null,
        target: null,
        routeStep: 0,
        dwellT: 0,
        rng, // Keeps each cohort's den choices independent from other parties.
      };
      camp.huntingParties.push(party);
      if (!chooseNextPartyDen(camp, party)) clearHuntingParty(camp, party);
    }
    return camp.huntingParties;
  }
  function updateHuntingParty(camp, party, dt) {
    if (!party) return;
    const members = huntingPartyMembers(camp, party);
    if (members.length < party.minMembers) { clearHuntingParty(camp, party); return; }
    const liveDen = party.denId != null ? campDens(camp).find(den => String(den.id) === String(party.denId)) : null;
    if (party.denId != null && !liveDen) { if (!chooseNextPartyDen(camp, party)) clearHuntingParty(camp, party); return; }
    if (liveDen && party.target) {
      const liveTarget = denExteriorPoint(camp, liveDen);
      if (liveTarget && Math.hypot(liveTarget.col - party.target.col, liveTarget.row - party.target.row) > 1.5) {
        party.target = liveTarget;
        party.routeStep += 1;
        party.dwellT = 0;
        const radius = Math.max(0.6, num(cfg?.behavior?.denHuntFormationRadiusTiles, 1.15));
        members.forEach((hunter, index) => {
          const angle = ((index / Math.max(1, members.length)) * Math.PI * 2) + party.routeStep * 0.73;
          hunter.huntRouteStep = party.routeStep;
          hunter.huntDenId = party.denId;
          hunter.activity = 'hunt-den';
          hunter.target = nearestOpenPoint(camp.zoneState, liveTarget.col + Math.cos(angle) * radius, liveTarget.row + Math.sin(angle) * radius);
        });
      }
    }
    if (!party.target) { if (!chooseNextPartyDen(camp, party)) clearHuntingParty(camp, party); return; }
    const arrivalRadius = Math.max(1, num(cfg?.behavior?.denHuntArrivalRadiusTiles, 2.5));
    followPartyLeader(camp, party, members, arrivalRadius);
    const allArrived = members.every(hunter => Math.hypot(hunter.x - party.target.col, hunter.y - party.target.row) <= arrivalRadius);
    if (!allArrived) { party.dwellT = 0; return; }
    if (!(party.dwellT > 0)) {
      const min = Math.max(0, num(cfg?.behavior?.denHuntDwellMinSeconds, 4));
      const max = Math.max(min, num(cfg?.behavior?.denHuntDwellMaxSeconds, 8));
      party.dwellT = min + party.rng() * (max - min);
      return;
    }
    party.dwellT -= Math.max(0, num(dt, 0));
    if (party.dwellT <= 0 && !chooseNextPartyDen(camp, party)) clearHuntingParty(camp, party);
  }

  // The party walks behind its leader (roster in js/social-groups.js) and spreads
  // into its ring once the leader reaches the den.
  function followPartyLeader(camp, party, members, arrivalRadius) {
    if (!window.SocialGroups) return;
    const group = window.SocialGroups.sync(party.id, { kind: `${KEY}-hunt`, members: members.map(hunter => hunter.id) });
    const leader = members.find(hunter => hunter.id === group.leaderId);
    const travelling = Math.hypot(leader.x - party.target.col, leader.y - party.target.row) > arrivalRadius;
    const ring = Math.max(0.6, num(cfg?.behavior?.denHuntFormationRadiusTiles, 1.15));
    members.forEach((hunter, index) => {
      if (hunter === leader || hunter.activity !== 'hunt-den') return;
      const angle = ((index / members.length) * Math.PI * 2) + party.routeStep * 0.73;
      const col = travelling ? leader.x + Math.cos(angle) * ring : party.target.col + Math.cos(angle) * ring;
      const row = travelling ? leader.y + Math.sin(angle) * ring : party.target.row + Math.sin(angle) * ring;
      if (!hunter.target || Math.hypot(hunter.target.col - col, hunter.target.row - row) > 1.5) hunter.target = nearestOpenPoint(camp.zoneState, col, row);
    });
  }

  function updateCampDutyWaypoint(hunter, chooseNew) {
    const progress = hunter.campDutyProgress; // Sample displacement on the existing decision timer.
    const stuck = progress && progress.goal === hunter.target
      && Math.hypot(hunter.x - progress.x, hunter.y - progress.y) < 0.25
      && !hunter.entity?._cliffClimb && !hunter.entity?._cliffRouteTravel && !hunter.entity?._travelPath?.length;
    if (chooseNew || stuck) hunter.target = randomCampPoint(hunter.camp);
    hunter.campDutyProgress = { goal: hunter.target, x: hunter.x, y: hunter.y };
  }
  function chooseHunterActivity(hunter) {
    const camp = hunter.camp;
    if (isAvenger(hunter)) { // updateAvengerBand owns every rider destination; only cover a band that has not planned yet.
      if (expeditionsEnabled() && hunter.activity === 'camp') {
        // Riders rest on arrival, but retry an obstructed destination.
        if (!hunter.target || Math.hypot(hunter.x - hunter.target.col, hunter.y - hunter.target.row) > 0.8) {
          updateCampDutyWaypoint(hunter, !hunter.target);
        }
      } else if (!hunter.target) hunter.target = randomCampPoint(camp);
      return;
    }
    const party = huntingPartyFor(hunter);
    if (party?.target) {
      hunter.activity = 'hunt-den';
      hunter.huntPartyId = party.id;
      hunter.huntDenId = party.denId;
      if (hunter.huntRouteStep !== party.routeStep || !hunter.target) {
        const members = huntingPartyMembers(camp, party);
        const index = Math.max(0, members.indexOf(hunter));
        const radius = Math.max(0.6, num(cfg?.behavior?.denHuntFormationRadiusTiles, 1.15));
        const angle = ((index / Math.max(1, members.length)) * Math.PI * 2) + party.routeStep * 0.73;
        hunter.target = nearestOpenPoint(camp.zoneState, party.target.col + Math.cos(angle) * radius, party.target.row + Math.sin(angle) * radius);
        hunter.huntRouteStep = party.routeStep;
      }
      return;
    }
    if (expeditionsEnabled()) {
      // Off-duty residents remain around camp, retaining their return destination
      // until reached. No teleport or combat override.
      const atTarget = hunter.target && Math.hypot(hunter.target.col - hunter.x, hunter.target.row - hunter.y) < 0.8;
      updateCampDutyWaypoint(hunter, !hunter.target || hunter.activity !== 'camp' || atTarget);
      hunter.activity = 'camp';
      return;
    }
    const stimulusRadius = num(cfg?.behavior?.stimulusInterestRadiusTiles, 12);
    const found = window.NpcSocialStimuli?.strongestNear?.(camp.zoneId, hunter.x, hunter.y);
    if (found?.stimulus) {
      const sx = num(found.stimulus.x, NaN), sy = num(found.stimulus.z, NaN);
      if (Number.isFinite(sx) && Number.isFinite(sy) && Math.hypot(sx - hunter.x, sy - hunter.y) <= stimulusRadius) {
        hunter.activity = 'investigate';
        hunter.target = nearestOpenPoint(camp.zoneState, sx + (rand() - 0.5) * 2, sy + (rand() - 0.5) * 2);
        return;
      }
    }

    const weights = cfg?.behavior?.activityWeights || {};
    const entries = [
      ['wander', Math.max(0, num(weights.wander, 0.24))],
      ['socialize', Math.max(0, num(weights.socialize, 0.16))],
      ['camp', Math.max(0, num(weights.camp, 0.08))],
    ]; // Den hunting is now group-owned above; non-party residents keep ordinary camp/wander/social behavior.
    const total = entries.reduce((sum, [, weight]) => sum + weight, 0) || 1;
    let roll = rand() * total, activity = 'wander';
    for (const [name, weight] of entries) { roll -= weight; if (roll <= 0) { activity = name; break; } }

    if (activity === 'socialize') {
      const peers = camp.hunters.filter(other => other !== hunter && !other.slain && Math.hypot(other.x - hunter.x, other.y - hunter.y) <= 14);
      if (peers.length) {
        const peer = peers[Math.floor(rand() * peers.length)];
        hunter.activity = 'socialize';
        hunter.target = nearestOpenPoint(camp.zoneState, peer.x + (rand() - 0.5) * 3, peer.y + (rand() - 0.5) * 3);
        return;
      }
      activity = 'wander';
    }

    hunter.activity = activity;
    if (activity === 'camp') hunter.target = randomCampPoint(camp);
    else hunter.target = randomPointAround(camp, { col: hunter.x, row: hunter.y }, 2, num(cfg?.behavior?.localWanderRadiusTiles, 7));
  }

  function travelSpeedTiles(hunter) {
    return isAvenger(hunter) ? num(avengerCfg()?.rideSpeedTilesPerSecond, 2.6) : num(cfg?.behavior?.travelSpeedTilesPerSecond, 1.05);
  } // Mounted Avengers cover ground at a Nazgraku trot even while neutral.
  // Reuse the authored tribal tent, fire, crate renderer, and collision.
  // The mini-camp itself never owns a second population.
  let nightTemplates=null; // Cached templates, built once per tribe.
  function nightCampTemplates(){
    if(nightTemplates)return nightTemplates;
    const tent=smallLocaleDef?.objects?.find(o=>o.kind==='tent');
    if(!tent)return [];
    const make=(cols,rows,tents,fireCol,fireRow)=>({
      id:KEY+'_overnight_'+cols,category:'tribal_overnight',cols,rows,
      tiles:Object.fromEntries(Array.from({length:cols*rows},(_,i)=>[`${i%cols},${Math.floor(i/cols)}`,{type:'grass'}])),
      objects:[
        ...tents.map(([col,row,rot],i)=>({...tent,id:'night_tent_'+i,col,row,w:2,h:2,rot})),
        {id:'night_fire',kind:'decor',key:'campfire',col:fireCol,row:fireRow,w:1,h:1,rot:0},
        {id:'night_supplies',kind:'decor',key:'crateStack',col:cols-2,row:rows-2,w:1,h:1,rot:0},
      ],placement:{mode:'temporary',clearanceTiles:0,requiresFlatGround:true,minDistanceFromEntry:6},
    });
    return nightTemplates=[make(9,8,[[1,1,0],[6,1,0],[1,5,90]],4,3),make(7,6,[[1,1,0],[4,1,0]],3,4)];
  }
  function nightCampPlayers(zoneId){
    const players=new Set(window.ActorRegistry?.playersInArea?.(zoneId)||[]);
    if(currentArea()===zoneId&&combatDeps?.player)players.add(combatDeps.player);
    return [...players];
  }
  function nightSiteHidden(zoneId,site,players=nightCampPlayers(zoneId),budget={left:900}){
    if(!players.length)return true;
    // Remote scenes cannot be tested against the current map's geometry.
    if(currentArea()!==zoneId||!window.RangedWeapons?.hasTerrainLineOfSight||!combatDeps?.zoneScenes?.get?.(zoneId)?.scene)return false;
    const tile=combatDeps.TILE;
    if(!(tile>0))return false;
    for(const player of players){
      if(!Number.isFinite(player?.x)||!Number.isFinite(player?.y))return false;
      const px=player.x/tile,py=player.y/tile; // Never build over or immediately next to a player, even if an occluder intersects their sight origin.
      if(px>=site.x-1&&px<=site.x+site.w+1&&py>=site.y-1&&py<=site.y+site.h+1)return false;
      for(let row=0;row<=site.h*2;row++)for(let col=0;col<=site.w*2;col++){
        if(row%2!==col%2&&row!==0&&col!==0&&row!==site.h*2&&col!==site.w*2)continue;
        const x=(site.x+col/2)*tile,y=(site.y+row/2)*tile;
        // Cover the footprint perimeter, tile centers and taller tent roof.
        for(const height of [.4,1.65]){
          if(--budget.left<0||window.RangedWeapons.hasTerrainLineOfSight(player,x,y,height)!==false)return false;
        }
      }
    }
    return true;
  }
  function nightCampCount(zoneId){return state.zones.get(zoneId)?.nightCamps?.length||0;}
  function nearestNightCamp(hunter){
    let best=null,distance=NIGHT_JOIN_RANGE;
    for(const camp of hunter.camp.zoneState.nightCamps||[]){
      const d=Math.hypot(hunter.x-camp.center.col,hunter.y-camp.center.row);
      if(d<=distance){best=camp;distance=d;}
    }
    return best;
  }
  function tryStampNightCamp(hunter){
    const zoneState=hunter.camp.zoneState,zoneId=zoneState.zoneId;
    if(!window.TemporaryLocales?.findSite||!window.TemporaryLocales?.stamp||!zoneState.layoutRef)return null;
    if(tribeRuntimes.reduce((sum,api)=>sum+(api.nightCampCount?.(zoneId)||0),0)>=NIGHT_CAMP_LIMIT)return null;
    const now=nowMs();
    if(now<(zoneState.nextNightAttempt||0)||now<nextGlobalNightAttempt)return null;
    zoneState.nextNightAttempt=now+NIGHT_RETRY_MS;
    nextGlobalNightAttempt=now+250; // At most one actual site search per quarter second across the world.
    const players=nightCampPlayers(zoneId);
    if(players.length&&(currentArea()!==zoneId||!window.RangedWeapons?.hasTerrainLineOfSight||!combatDeps?.zoneScenes?.get?.(zoneId)?.scene))return null;
    const view=buildZoneView(zoneId,zoneState.layoutRef); // Fresh cave/terrain occupancy, not a stale permanent-camp view.
    if(!view)return null;
    const occupied=tribeRuntimes.flatMap(api=>api.reservedSites(zoneId));
    for(const rec of window.BanditCamps?.campInstances?.get?.(zoneId)||[])if(rec.instance?.site)occupied.push(rec.instance.site);
    const budget={left:900}; // Shared LOS work limit across candidates and fallback footprint.
    state.nightAttempts++;
    for(const locale of nightCampTemplates()){
      const instance=window.TemporaryLocales.stamp(view,locale,{
        instanceId:`overnight_${KEY}_${zoneId}_${++state.nightSeq}`,rng:rand,
        preferredPoint:{col:hunter.x,row:hunter.y},searchRadiusTiles:NIGHT_SEARCH_RANGE,
        clearanceTiles:0,requiresFlatGround:true,clearableTypes:new Set(),
        minDistanceFromEntry:6,maxSiteChecks:NIGHT_SITE_CHECKS,
        avoidPoints:window.LocaleTerrainPlacement?.isolatedLocaleAvoidPoints?.(zoneState.layoutRef)||[],
        acceptSite:site=>{
          if(occupied.some(o=>site.x<o.x+o.w&&site.x+site.w>o.x&&site.y<o.y+o.h&&site.y+site.h>o.y))return false;
          for(let row=site.y;row<site.y+site.h;row++)for(let col=site.x;col<site.x+site.w;col++)
            if(window.WildernessObjectFootprints?.isTemporaryLocaleReserved?.(view,col,row,0))return false;
          return nightSiteHidden(zoneId,site,players,budget);
        },
      });
      if(!instance)continue;
      const camp=makeCamp(zoneState,instance,'overnight',0,instance.id,[]);
      // This scratch view was never published to the terrain or used by another camp.
      // Retain only the props and shared reservation, not a second entire tile grid.
      camp.nightLayout=zoneState.layoutRef;
      camp.props=propsForInstance(view,instance);
      (zoneState.nightCamps||=[]).push(camp);
      try{if(currentArea()===zoneId)ensureCampMeshes(camp);}
      catch(error){zoneState.nightCamps.pop();releaseNightCamp(camp);window.__farmLog?.(`[${KEY}] overnight mesh failed: ${error.message}`,'warn');return null;}
      state.nightStamps++;
      window.__farmLog?.(`[${KEY}] overnight camp placed in ${zoneId} at ${instance.site.x},${instance.site.y}`,'wildlife');
      return camp;
    }
    return null; // No legal concealed site: walk home and retry later.
  }
  function releaseNightCamp(camp){
    clearCampMeshes(camp);
    // The private stamp view was discarded; nothing in the source terrain was bulldozed.
    window.WildernessObjectFootprints?.releaseTemporaryLocale?.(camp.nightLayout,camp.instance);
    camp.nightLayout=null;
  }
  function cleanupNightCamps(){
    for(const zoneState of state.zones.values()){
      const camps=zoneState.nightCamps||[];
      for(let i=camps.length-1;i>=0;i--){
        const camp=camps[i];
        if(activeCamps(zoneState).some(home=>home.hunters.some(h=>!h.slain&&!h.killCounted&&!(h.entity&&h.entity.health<=0)&&h.nightCamp===camp)))continue;
        // A camp's own tent walls are not evidence that it is hidden. Wait until the zone is empty,
        // which also avoids repeated multi-ray dawn cleanup in an occupied zone.
        if(nightCampPlayers(zoneState.zoneId).length)continue;
        releaseNightCamp(camp);camps.splice(i,1);
      }
    }
  }
  function assignNightTent(hunter,camp){
    const tents=camp.props.filter(p=>p.type==='tent');
    if(!tents.length)return false;
    const tent=tents[hashSeed(hunter.id)%tents.length];
    hunter.nightCamp=camp;
    hunter.nightTent=makeNightTentPlan(tent);
    hunter.nightRoute=null; // Destination changed; discard the previous navigation lease.
    return true;
  }
  function makeNightTentPlan(tent){
    const center={col:tent.x+tent.w/2,row:tent.y+tent.h/2};
    const front=((Math.round(num(tent.rot,0)/90)%4)+4)%4;
    const [dx,dy]=[[0,tent.h/2+.65],[tent.w/2+.65,0],[0,-tent.h/2-.65],[-tent.w/2-.65,0]][front];
    return {propId:tent.id,center,approach:{col:center.col+dx,row:center.row+dy},inside:false}; // Open entrance, then interior.
  }
  function nightTentTarget(hunter,tent=hunter.nightTent){
    if(!tent.inside&&Math.hypot(hunter.x-tent.approach.col,hunter.y-tent.approach.row)<.8)tent.inside=true;
    return tent.inside?tent.center:tent.approach;
  }
  // Feed a bounded, cached NPC grid route into the existing hostile return locomotion.
  // The planner never moves live rigs itself. Clear approaches need no A* search.
  function nightMovementTarget(hunter,goal,routeKey='nightRoute'){ // Daytime recall reuses the same throttled navigation with a separate cache.
    const nav=window.NpcPathfinding;
    if(!nav?.canNpcTraverse||!nav?.findNpcPath||!goal)return goal;
    const zone=hunter.camp.zoneId, now=nowMs();
    let route=hunter[routeKey];
    if(!route||route.goal!==goal){route=hunter[routeKey]={goal,points:null,index:0,retry:0,lastX:hunter.x,lastY:hunter.y,progressAt:now};}
    if(Math.hypot(hunter.x-route.lastX,hunter.y-route.lastY)>.3){route.lastX=hunter.x;route.lastY=hunter.y;route.progressAt=now;}
    if(route.points&&now-route.progressAt>2500){route.points=null;route.retry=0;route.progressAt=now;}
    if(route.points){
      while(route.index<route.points.length&&Math.hypot(hunter.x-route.points[route.index].col,hunter.y-route.points[route.index].row)<.65)route.index++;
      if(route.index<route.points.length)return route.points[route.index];
      return goal;
    }
    if(now<route.retry||now<nextNightRouteAt)return goal;
    route.retry=now+3000; // Direct checks and failures are leased, not repeated at 5 Hz.
    nextNightRouteAt=now+200;
    if(nav.canNpcTraverse(zone,hunter.x,hunter.y,goal.col,goal.row))return goal;
    const path=nav.findNpcPath(zone,hunter.x,hunter.y,Math.floor(goal.col),Math.floor(goal.row),{maxNodes:600,padding:5});
    if(path?.length){route.points=path.map(p=>({col:p.col+.5,row:p.row+.5}));route.index=0;route.progressAt=now;return route.points[0];}
    return goal; // Native movement still has a chance to take a ramp/drop; retry a failed route later.
  }
  function tryShelterNightHunter(hunter){
    const tent=hunter.nightTent;
    if(!tent?.inside||Math.hypot(hunter.x-tent.center.col,hunter.y-tent.center.row)>.8)return false;
    hunter.nightSheltered=true;hunter.activity='sleep';hunter.target=null;
    if(hunter.entity){
      hunter.nightSleepHealth=Math.max(0,Math.min(1,hunter.entity.health/(hunter.entity.maxHealth||hunter.entity.health||1)));
      hunter.entity._tribeSleepingInTent=true; // Fey presence queries exclude actual sheltered sleepers.
      hideEntity(hunter);
    }
    return true;
  }
  function wakeNightHunter(hunter){
    if(hunter.nightSheltered&&hunter.nightTent){hunter.x=hunter.nightTent.approach.col;hunter.y=hunter.nightTent.approach.row;}
    if(hunter.entity){hunter.entity._tribeSleepingInTent=false;hunter.nightSleepHealth=null;}
    hunter.nightSheltered=false;hunter.nightCamp=null;hunter.nightTent=null;hunter.homeNightTent=null;hunter.nightRoute=null;hunter.nightRetryAt=0;
    hunter.sleepDay=-1;hunter.sleepPoint=null;hunter.target=null;hunter.decisionT=0;hunter.activity='camp';
  }

  function sleepPointFor(hunter) {
    if(hunter.nightCamp&&hunter.nightTent)return nightTentTarget(hunter);
    const far=Math.hypot(hunter.x-hunter.camp.center.col,hunter.y-hunter.camp.center.row)>NIGHT_HOME_RANGE;
    const storm=(window.TothalBlizzard?.currentState?.()?.storm||0)>.01;
    if(far&&!storm&&nowMs()>=(hunter.nightRetryAt||0)){
      // Joining is cheap; stagger failed attempts so a global lease does not starve later zones.
      const existing=nearestNightCamp(hunter);
      if(existing&&assignNightTent(hunter,existing))return nightTentTarget(hunter);
      const now=nowMs();
      if(now>=nextGlobalNightAttempt&&now>=(hunter.camp.zoneState.nextNightAttempt||0)){
        hunter.nightRetryAt=now+NIGHT_RETRY_MS;
        const camp=tryStampNightCamp(hunter);
        if(camp&&assignNightTent(hunter,camp))return nightTentTarget(hunter);
      }else hunter.nightRetryAt=now+250;
    }
    if(hunter.homeNightTent && !hunter.camp.props.some(p=>p.id===hunter.homeNightTent.propId&&(p.destroyed||p.burning)))return nightTentTarget(hunter,hunter.homeNightTent);
    hunter.homeNightTent=null;
    const props=hunter.camp.props?.filter(p=>p.type==='tent'&&!p.destroyed&&!p.burning); // Permanent camp occupants also approach the actual doorway, not a reserved-footprint fallback tile.
    if(props?.length){hunter.homeNightTent=makeNightTentPlan(props[hashSeed(hunter.id)%props.length]);return nightTentTarget(hunter,hunter.homeNightTent);}
    if (hunter.sleepDay === gameDay() && hunter.sleepPoint) return hunter.sleepPoint;
    const tents = tentCenters(hunter.camp);
    const rng = seededRng(`${generationYear()}:${hunter.camp.id}:sleep:${gameDay()}:${hunter.index}`);
    const tent = tents.length ? tents[Math.floor(rng() * tents.length)] : hunter.camp.center;
    hunter.sleepDay = gameDay();
    hunter.sleepPoint = nearestOpenPoint(hunter.camp.zoneState, tent.col + (rng() - 0.5) * 0.5, tent.row + (rng() - 0.5) * 0.5);
    return hunter.sleepPoint;
  }
  function advanceAbstractHunter(hunter, dt) {
    if (isSleepingHour()) {
      if(hunter.nightSheltered)return;
      const sleep=sleepPointFor(hunter);hunter.activity='sleep';hunter.target=sleep;hunter.decisionT=0;
      const dx=sleep.col-hunter.x,dy=sleep.row-hunter.y,distance=Math.hypot(dx,dy);
      if(distance>0){const step=Math.min(distance,travelSpeedTiles(hunter)*Math.max(0,dt));hunter.x+=dx/distance*step;hunter.y+=dy/distance*step;}
      if(hunter.nightTent)tryShelterNightHunter(hunter); // Abstract residents walk rather than teleport.
      return;
    }
    hunter.decisionT -= dt;
    const reached = hunter.target && Math.hypot(hunter.target.col - hunter.x, hunter.target.row - hunter.y) < 0.8;
    if (!hunter.target || hunter.decisionT <= 0 || (reached && !(hunter.activity === 'camp' && cfg?.behavior?.intermittentExpeditions === true))) {
      chooseHunterActivity(hunter);
      const min = num(cfg?.behavior?.decisionMinSeconds, 4), max = Math.max(min, num(cfg?.behavior?.decisionMaxSeconds, 11));
      hunter.decisionT = min + rand() * (max - min);
    }
    if (!hunter.target) return;
    const dx = hunter.target.col - hunter.x, dy = hunter.target.row - hunter.y, distance = Math.hypot(dx, dy);
    if (!distance) return;
    const step = Math.min(distance, travelSpeedTiles(hunter) * dt);
    hunter.x += dx / distance * step;
    hunter.y += dy / distance * step;
  }

  function hideEntity(hunter) {
    const entity = hunter?.entity;
    if (!entity) return;
    rescueAssignments.delete(entity); // Hidden/captured/retired actors cannot hold a revival assignment.
    const wasDetailed = entity.areaId === hunter.camp.zoneId && !!entity.avatarRef?.group?.visible;
    window.CreatureCliffClimb?.settleObstacleHop?.(entity); // Never persist an in-flight solid-rock coordinate to the abstract roster.
    if (wasDetailed) { hunter.x = entity.x / combatDeps.TILE; hunter.y = entity.y / combatDeps.TILE; }
    entity.areaId = `${DORMANT_AREA_PREFIX}${hunter.camp.zoneId}`;
    if (entity.avatarRef?.group) entity.avatarRef.group.visible = false;
    if (entity.groundShadow) entity.groundShadow.visible = false;
    if (entity._banditToolHolder) entity._banditToolHolder.visible = false;
    if (entity._banditRangedToolHolder) entity._banditRangedToolHolder.visible = false;
    entity.vx = 0; entity.vy = 0;
  }
  function retireDormantEntity(hunter) {
    if (!hunter?.entity) return;
    hideEntity(hunter);
    if (hunter.dormantSinceMs == null) hunter.dormantSinceMs = nowMs();
    else if (nowMs() - hunter.dormantSinceMs >= DORMANT_ENTITY_RELEASE_S * 1000) {
      state.dormantEntityReleases++;
      teardownEntity(hunter);
    }
  }
  function placeEntity(hunter) {
    const entity = hunter?.entity, camp = hunter?.camp;
    if (!entity || !camp || currentArea() !== camp.zoneId) return false;
    const avoidPoints = [];
    for (const other of camp.hunters) {
      if (other === hunter || !other.entity || other.entity.areaId !== camp.zoneId || !other.entity.avatarRef?.group?.visible) continue;
      avoidPoints.push({ col: other.entity.x / combatDeps.TILE, row: other.entity.y / combatDeps.TILE });
    }
    const open = nearestOpenPoint(camp.zoneState, hunter.x, hunter.y, avoidPoints);
    hunter.x = open.col; hunter.y = open.row;
    const grid = combatDeps.getActiveGrid?.();
    const cols = num(combatDeps.getActiveCols?.(), camp.zoneState.view?.cols || 1), rows = num(combatDeps.getActiveRows?.(), camp.zoneState.view?.rows || 1);
    const c = clamp(Math.floor(open.col), 0, Math.max(0, cols - 1)), r = clamp(Math.floor(open.row), 0, Math.max(0, rows - 1));
    const tile = grid?.[r]?.[c];
    const surface = tile && combatDeps.tileSurfaceYInArea ? num(combatDeps.tileSurfaceYInArea(tile, camp.zoneId), 0) : 0;
    entity.x = open.col * combatDeps.TILE; entity.y = open.row * combatDeps.TILE;
    entity.homeX = entity.x; entity.homeY = entity.y; entity.areaId = camp.zoneId; entity.areaGrid = grid; entity.areaCols = cols; entity.areaRows = rows;
    if (entity.avatarRef?.group) { entity.avatarRef.group.position.set(open.col, surface + (entity.halfHeight || 0.45), open.row); entity.avatarRef.group.visible = true; }
    if (entity.groundShadow) { entity.groundShadow.position.set(open.col, surface + (combatDeps.characterGroundShadowSurfaceOffset?.() || 0.01), open.row); entity.groundShadow.visible = true; }
    if (entity._banditToolHolder) entity._banditToolHolder.visible = true;
    if (entity._banditRangedToolHolder) entity._banditRangedToolHolder.visible = false;
    return true;
  }

  async function loadGangConfig() {
    if (gangCfg) return gangCfg;
    if (!gangCfgLoading) {
      gangCfgLoading = Promise.resolve().then(() => window.BanditCombat?.loadGangConfig?.()).then(config => {
        if (config) gangCfg = config;
        return config;
      }).finally(() => { gangCfgLoading = null; });
    }
    return gangCfgLoading;
  }
  function hunterCanMaterialize(hunter, generation, lifeRevision = hunter?.materializationLifeRevision || 0) {
    // Both asynchronous boundaries may cross a map transition, radius exit,
    // resident death or camp replacement. Never build/publish a stale resident.
    const camp = hunter?.camp;
    return !!camp && !window.HarlyaoNightMarch?.suppressesExterior?.(camp.zoneId) && !hunter.slain && !hunter.nightSheltered && !hunter.entity && generation === buildGeneration
      && (hunter.materializationLifeRevision || 0) === lifeRevision
      && currentArea() === camp.zoneId && camp.hunters.includes(hunter) && sharesPlayerChunk(hunter);
  }

  async function materializeHunter(hunter, generation) {
    const camp = hunter?.camp;
    if (!hunter || !camp || hunter.building || !hunterCanMaterialize(hunter, generation)) return hunter?.entity || null;
    hunter.building = true;
    const lifeRevision = hunter.materializationLifeRevision || 0; // Prevent a slain and replaced resident from accepting its old pending rig.
    state.materializationAttempts++;
    try {
      const base = await loadGangConfig();
      if (!base) { state.materializationFailures++; return null; }
      if (!hunterCanMaterialize(hunter, generation, lifeRevision)) { state.materializationCancelledBeforeBuild++; return null; }
      const tier = hunterCombatTier(hunter, base); // Shared bandit stats, mastery, weapon grade and equipment rules.
      const weapon = weaponDef(hunter.weaponShape, hunterCombatMetal(hunter, tier));
      window.HobunjiRangedWeaponArchetypes?.patchGeneratedDefinitions?.({ npcOnly: true, keys: [weapon.rangedWeaponKey] }); // Ensure only this hunter's ranged definition.
      const avenger = isAvenger(hunter);
      const title = `${LABEL} ${avenger ? 'Avenger' : 'Hunter'}`;
      const entity = await window.BanditCombat.makeEntity({
        ...base,
        speciesWeights: { [SPECIES_ID]: 1 },
        weaponShapePool: [weapon.shapeKey], // The common bandit factory rolls the actual tribal weapon so damage, cooldown, reach and combo share its shape.
        weaponMetalKey: weapon.metalKey, // Melee stat calculations match the generated weapon rather than a random material.
        rangedWeaponChanceByRank: { grunt: 0, lieutenant: 0, captain: 0 },
      }, 'grunt', tier, hunter.x * combatDeps.TILE, hunter.y * combatDeps.TILE, {
        zoneId: camp.zoneId,
        nameOverride: title,
        mountSpecies: hunter.mountSpecies || null, // Avengers ride a Nazgraku (compound rider + mount avatar).
        bodyColorsOverride: tribe.bodyColorsForSeed?.(hunter.id) || null,
        combatBuildSeed: hunter.id + ':' + (hunter.combatGeneration || 0), // Detailed rig retirement preserves the resident's combat build.
        defOverride: {
          label: title,
          weaponKey: weapon.weaponKey,
          weaponShapeKey: weapon.shapeKey,
          weaponMetalKey: weapon.metalKey,
          weaponShapeStats: window.WeaponShapeStats?.forKey?.(weapon.weaponKey, combatDeps?.TOOL_ITEM_DEFS?.[weapon.weaponKey]) || window.WeaponShapeStats?.forShape?.(weapon.shapeKey), // Status potency and melee geometry follow the visible weapon, including explicit Workshop rolls.
          attackTag: weapon.attackTag,
          rangedWeaponKey: window.RangedWeapons?.config?.[weapon.rangedWeaponKey] ? weapon.rangedWeaponKey : null, // Keep ranged equipment valid even when an optional content pack is missing.
        },
        extra: {
          isTribeHunter: true, // Shared tribe-camp semantics (neutral planner, Favor, gifts, barbarian voice).
          tribeId: KEY,
          isPorakanekiHunter: KEY === 'porakaneki', // Porakaneki-only checks (older modules, Porakaneki species runtime).
          porakanekiHunterIndex: hunter.index,
          porakanekiCampId: camp.id,
          porakanekiCampKind: camp.kind,
          porakanekiWeaponShape: weapon.shapeKey,
          isTribeAvenger: avenger,
        },
      });
      if (!entity) { state.materializationFailures++; return null; }
      if (!hunterCanMaterialize(hunter, generation, lifeRevision)) {
        state.materializationCancelledAfterBuild++;
        window.BanditCombat.discardEntity?.(entity); // Drop a completed build whose data-only owner is no longer eligible.
        return null;
      }
      hunter.entity = entity;
      if(hunter.nightSleepHealth!=null){entity.health=Math.max(1,(entity.maxHealth||entity.health)*hunter.nightSleepHealth);hunter.nightSleepHealth=null;} // Preserve wounds through dormant rig retirement.
      hunter.lastHealth = entity.health;
      if (avenger && entity.def) { // Mounted pace for fights too; makeNeutral/makeHostile capture this as the base speed.
        const mounted = Math.max(1, num(avengerCfg()?.combatSpeedMultiplier, 1.4));
        entity.def.moveSpeed = num(entity.def.moveSpeed, 118) * mounted;
        entity.def.chaseSpeed = num(entity.def.chaseSpeed, 165) * mounted;
      }
      placeEntity(hunter);
      makeNeutral(entity, hunter);
      combatDeps.hostileObjects.add(entity);
      state.materializations += 1;
      return entity;
    } catch (error) {
      state.materializationFailures++;
      throw error;
    } finally { hunter.building = false; }
  }

  function makeNeutral(entity, hunter, rescueGoal = null) {
    if (!entity || entity.health <= 0) return;
    entity._porakanekiAggroRangePx ??= num(entity.def?.aggroRangePx, combatDeps.TILE * 6);
    entity._porakanekiBaseMoveSpeed ??= num(entity.def?.moveSpeed, 118);
    const neutralSpeed = travelSpeedTiles(hunter) * combatDeps.TILE;
    if (entity.def) {
      entity.def.aggroRangePx = 0;
      entity.def.moveSpeed = rescueGoal || entity._avengerRetreating === true
        ? Math.max(neutralSpeed, num(entity.def.chaseSpeed, neutralSpeed)) // Withdrawing riders gallop clear of their pursuers.
        : neutralSpeed;
    }

    // The Porakaneki planner owns only WHAT the resident wants to do and WHERE
    // its next target is. The ordinary hostile loop owns actual per-frame travel,
    // collision, facing, portrait front/back selection, procedural feet and
    // animation. Using its existing `return -> homeX/homeY` travel state gives us
    // that renderer/locomotion path without letting its fallback wander AI fight
    // the Porakaneki planner.
    entity._porakanekiPlannerControlled = true;
    syncCampDuty(hunter); // Also covers newly materialized and reused actors.
    entity._porakanekiActivity = rescueGoal ? 'rescue' : hunter.activity;
    const goal = rescueGoal || hunter.target; // Rescue does not erase the ordinary camp itinerary.
    if (goal) {
      // Native travelCreatureToward already has throttled detours. Give it the
      // actual goal so it can try the new straight obstacle hop before A*.
      entity.homeX = goal.col * combatDeps.TILE;
      entity.homeY = goal.row * combatDeps.TILE;
    } else {
      entity.homeX = entity.x;
      entity.homeY = entity.y;
    }
    entity.state = 'return';
    entity._banditAction = null;
    entity._rangedAction = null;
    entity._rangedMode = false;
    // If updateHostiles notices it has reached home before the next 5 Hz
    // planner tick and momentarily changes `return` to `idle`, pin its fallback
    // wander target to the current spot so it cannot choose a competing route.
    entity.wanderTarget = { x: entity.x, y: entity.y };
    entity.wanderT = 9999;
  }
  // Runs every planner tick while a camp is hostile, so it only takes over once:
  // after the handoff game.js alone owns chase/search/return. Re-forcing 'chase'
  // here fought the leash and lost-sight checks and left hunters twitching in place.
  function makeHostile(entity) {
    if (!entity || entity.health <= 0) return;
    entity._porakanekiAggroRangePx ??= num(entity.def?.aggroRangePx, combatDeps.TILE * 6);
    if (entity.def) {
      entity.def.aggroRangePx = entity._porakanekiAggroRangePx;
      if (Number.isFinite(entity._porakanekiBaseMoveSpeed)) entity.def.moveSpeed = entity._porakanekiBaseMoveSpeed;
    }
    if (entity._porakanekiPlannerControlled === false) return;
    entity._porakanekiPlannerControlled = false;
    engagePlayerFrom(entity);
  }
  function engagePlayerFrom(entity) {
    // The planner left its travel destination in homeX/Y; the leash belongs where the fight starts.
    entity.homeX = entity.x;
    entity.homeY = entity.y;
    entity.wanderTarget = null;
    entity.wanderT = 0;
    entity.state = 'chase';
  }
  function campProvoked(camp) { return nowMs() < num(camp?.provokedUntilMs, 0); }

  function updateViolence(camp) {
    if (!camp || currentArea() !== camp.zoneId) return;
    const player = playerTilePosition();
    if (!player) return;
    const radius = num(cfg?.reputation?.damageAttributionRadiusTiles, 14);
    for (const hunter of camp.hunters) {
      const entity = hunter.entity;
      if (!entity) continue;
      const previous = Number.isFinite(hunter.lastHealth) ? hunter.lastHealth : num(entity.maxHealth, entity.health);
      const health = num(entity.health, 0);
      if (health >= previous) { hunter.lastHealth = health; continue; } // Do not scan all enemies for undamaged residents five times per second.
      const close = Math.hypot(hunter.x - player.col, hunter.y - player.row) <= radius;
      const sharedEnemy = close && hasSharedEnemyNearby(entity); // Only nearby actual damage/death needs crossfire attribution.
      if (close && !sharedEnemy) {
        camp.provokedUntilMs = Math.max(camp.provokedUntilMs, nowMs() + PROVOKE_SECONDS * 1000);
        if (entity._porakanekiPlannerControlled === false && entity.state !== 'chase') engagePlayerFrom(entity); // A new hit wakes a hunter that had given up the chase.
      }
      if (previous > 0 && health <= 0 && !hunter.killCounted && close) {
        hunter.killCounted = true;
        if (!sharedEnemy) {
          if (!window.PorakanekiFactionRules?.noteCreatureDeath) adjustFavor(-Math.abs(num(cfg?.reputation?.killPenalty, -1)), `${KEY}_kill_${camp.id}_${hunter.index}`); // Only the legacy fallback may mutate Favor from a roster observation.
          state.kills += 1;
        } else {
          state.lastReason = `${KEY}-crossfire-forgiven:${camp.id}:${hunter.index}`;
        }
      }
      hunter.lastHealth = health;
    }
  }

  function maybeHunterGreeting(hunter) {
    if (hunter.greetingDay === gameDay() || !friendlyGreetingAllowed() || !sharesPlayerChunk(hunter)) return;
    const player = playerTilePosition();
    if (!player || Math.hypot(hunter.x - player.col, hunter.y - player.row) > num(cfg?.reputation?.greetingRadiusTiles, 3)) return;
    const text = chooseLine(cfg?.reputation?.greetingLines) || `A ${LABEL} hunter greets you.`;
    if (speakOverheadFromHunter(hunter, text, { tone: 'greeting' })) {
      hunter.greetingDay = gameDay();
      state.greetings += 1;
    }
  }
  function syncCampDuty(hunter) {
    if (!hunter.entity) return;
    // Derive from the planner, not _porakanekiActivity (combat overwrites that).
    hunter.entity._tribalCampDuty = expeditionsEnabled()
      && (isAvenger(hunter) ? !avengerExpeditionAllowed(hunter.camp) : !huntingPartyFor(hunter));
  }
  function canRescue(entity) {
    // A temporary truce/Rapport alone is not friendship; actual Favor must reach the existing friendly threshold.
    if (!cfg || favor() < num(cfg.reputation?.greetingFavorThreshold,1) || attackOnSight()) return false;
    const camp = activeCamps(currentZoneState()).find(c => c.id === entity.porakanekiCampId);
    return !!camp && !campProvoked(camp) && entity._porakanekiPlannerControlled === true &&
      !entity._deathTransitionStarted && !entity._tribeSleepingInTent && !entity._avengerRetreating;
  }
  function tryRescue(hunter, dt) {
    const entity = hunter.entity, assignment = rescueAssignments.get(entity);
    if (!assignment) return false;
    const target = assignment.target;
    assignment.inContact = false; // Each planner step revalidates contact for a natural rally finishing in place.
    if (!canRescue(entity) || !rescueTargetValid(target)) { rescueAssignments.delete(entity); return false; }
    const T = combatDeps.TILE;
    if (!assignment.started) {
      assignment.started=true; // Cancel the actual staged attack owner before the first rescue movement.
      window.Combat?.cancelStagedForAttacker?.(entity);
      window.Combat?.telegraph?.cancel?.(entity);
      window.RangedWeapons?.cancelBanditAction?.(entity);
      window.BanditCombat?.cancelLunge?.(entity);
      if (entity._banditAction) {
        entity._banditAction.cancelled=true;
        window.BanditCombat?.finishAction?.(entity);
      }
    }
    entity._chunkCombatTarget = null;
    entity.targetPlayer = null;
    const tookDamage=entity.health < assignment.lastHealth; // A new hit cannot count toward an uninterrupted revive hold.
    assignment.lastHealth=entity.health;
    if (entity.prone || entity.knockbackT > 0 || window.Combat?.isStaggered?.(entity)) {
      assignment.progress=0; assignment.stalledS+=dt; // Incapacitation interrupts the hold.
      if (assignment.stalledS>=RESCUE_STALL_S) {
        rescueRetries.set(entity,{target,until:nowMs()+4000}); rescueAssignments.delete(entity); return false;
      }
      return true;
    }
    const goal = {col:target.x/T,row:target.y/T};
    const feet = actor => {
      if (Number.isFinite(actor.physicalFeetY)) return actor.physicalFeetY;
      const y = actor.avatarRef?.group?.position?.y;
      return Number.isFinite(y) ? y - (actor.halfHeight || .45) : null;
    };
    const ey = feet(entity), ty = feet(target);
    const distance = Math.hypot(entity.x-target.x,entity.y-target.y); // Same units as the movement planner.
    let close = distance <= T*RESCUE_REACH_TILES && (ey == null || ty == null || Math.abs(ey-ty)<.9);
    if (close && window.THREE?.Vector3 && ey != null && ty != null) {
      const from = new THREE.Vector3(entity.x/T,ey+.5,entity.y/T);
      const to = new THREE.Vector3(goal.col,ty+.5,goal.row);
      const hit = window.NearbyVolumeCollision?.segmentSightHit?.(from,to,0,target.avatarRef?.group);
      if (hit && hit.t < .98) close = false;
    }
    makeNeutral(entity,hunter,close ? {col:hunter.x,row:hunter.y} : goal);
    if (!close) {
      assignment.progress=0;
      assignment.approachS+=dt;
      const moved = Math.hypot(entity.x-assignment.lastX,entity.y-assignment.lastY) >= T*.25;
      if (moved) { assignment.stalledS=0; assignment.lastX=entity.x; assignment.lastY=entity.y; }
      else assignment.stalledS+=dt;
      // Detours may temporarily travel away from a victim. A separate deadline bounds endless circling.
      if (assignment.stalledS>=RESCUE_STALL_S || assignment.approachS>=14) {
        rescueRetries.set(entity,{target,until:nowMs()+4000}); rescueAssignments.delete(entity);
        state.lastReason=`rescue-approach-blocked:${hunter.id}`;
        return false; // Another reachable ally can now claim this target.
      }
      return true;
    }
    assignment.stalledS=0; assignment.approachS=0; assignment.lastX=entity.x; assignment.lastY=entity.y;
    if (tookDamage) assignment.progress=0;
    else {
      assignment.inContact = true;
      assignment.advance = advanceRescue; // Owning tribe handles completion/logging; no per-frame closure allocation.
      assignment.hunterId = hunter.id;
      if (!simulationOwnsRescueClock) advanceRescue(entity, assignment, Math.min(Math.max(0, Number(dt) || 0), TICK_INTERVAL_S * 2));
    }
    return true; // Rescue takes precedence over even an already committed shared-enemy encounter.
  }

  function advanceRescue(entity, assignment, dt) {
    const target = assignment.target, local = window.ActorRegistry?.getLocalPlayer?.() || combatDeps.player;
    const playerTarget = target === local || window.ActorRegistry?.isPlayer?.(target);
    assignment.progress += dt;
    const interval = window.PlayerDowned?.CONFIG?.revivePulseSeconds ?? 0.5;
    const pulses = Math.floor((assignment.progress + 1e-9) / interval);
    if (pulses > 0) {
      assignment.progress = Math.max(0, assignment.progress - pulses * interval); // Only the incomplete pulse resets on interruption.
      const success = target === local
        ? window.PlayerDowned?.applyRevivePulses?.(pulses,'tribal-rescue')
        : playerTarget ? window.RemotePlayerState?.applyRevivePulses?.(target,pulses,'tribal-rescue')
          : window.CompanionDowned?.applyRevivePulses?.(target.stableId,pulses,entity,'tribal-rescue');
      if (success) {
        rescueAssignments.delete(entity);
        state.lastReason = `tribal-rescue:${assignment.hunterId}:${playerTarget?'player':target.stableId}`;
        window.__farmLog?.(`[${KEY}] ${state.lastReason}`, 'wildlife');
      }
    }
  }

  function updateDetailedHunter(hunter, dt, sleeping = false) {
    const entity = hunter.entity;
    if (!entity || entity.health <= 0) return;
    hunter.x = entity.x / combatDeps.TILE; hunter.y = entity.y / combatDeps.TILE;
    if (entity.tzatzulCapturedBy) return; // Camp agendas must never overwrite the airborne actor's 'tzatzul-carried' state.
    if ((!peacefulRapport() && favor() <= num(cfg?.reputation?.attackOnSightFavor, -5)) || campProvoked(hunter.camp)) {
      rescueAssignments.delete(entity);
      entity._chunkCombatTarget = null;
      makeHostile(entity);
      return;
    }
    if (tryRescue(hunter,dt)) return;
    if (validChunkCombatTarget(entity, entity._chunkCombatTarget)) {
      // Keep an already-running staged weapon action intact between the 5 Hz
      // ecology scans; makeNeutral would otherwise cancel it every planner tick.
      entity._porakanekiPlannerControlled = true;
      entity._porakanekiActivity = 'ecology-combat';
      if (entity.def) entity.def.aggroRangePx = 0;
      entity.state = 'chase';
      return;
    }
    entity._chunkCombatTarget = null;
    if (sleeping) {
      // The combat gates above take precedence over tent entry.
      if(hunter.nightTent&&tryShelterNightHunter(hunter))return;
      if(window.NpcPathfinding&&hunter.target)hunter.target=nightMovementTarget(hunter,hunter.target);
      makeNeutral(entity, hunter);
      maybeHunterGreeting(hunter);
      return;
    }

    hunter.decisionT -= dt;
    const reached = hunter.target && Math.hypot(hunter.target.col - hunter.x, hunter.target.row - hunter.y) < 0.75;
    if (!hunter.target || hunter.decisionT <= 0 || (reached && !(hunter.activity === 'camp' && cfg?.behavior?.intermittentExpeditions === true))) {
      chooseHunterActivity(hunter);
      const min = num(cfg?.behavior?.decisionMinSeconds, 4), max = Math.max(min, num(cfg?.behavior?.decisionMaxSeconds, 11));
      hunter.decisionT = min + rand() * (max - min);
    }
    makeNeutral(entity, hunter);
    maybeHunterGreeting(hunter);
  }
  function placeEntityIfDormant(hunter) {
    const entity = hunter.entity;
    if (entity && (entity.areaId !== hunter.camp.zoneId || !entity.avatarRef?.group?.visible) && placeEntity(hunter)) state.dormantEntityReuses++;
  }

  function updateCampHunterTick(hunter, dt, coarseDt, sleeping, generation) {
    // Existing residents keep their identity when the player's simulation bubble moves.
    // Destroying their camp disables roster creation/replacement, not their lives.
    if (hunter.slain) return; // Killed off-screen (slayHunter); stays dead for this world generation like an observed death.
    if (hunter.entity?.health <= 0 || hunter.killCounted && hunter.entity?.health <= 0) return;
    if (hunter.entity?.tzatzulCapturedBy) {
      hunter.x = hunter.entity.x / combatDeps.TILE; hunter.y = hunter.entity.y / combatDeps.TILE;
      return; // Moving beyond the player's chunk must not retire, teleport or rematerialize a carried hunter.
    }
    if(!sleeping&&(hunter.nightCamp||hunter.nightSheltered||hunter.homeNightTent||hunter.nightRoute))wakeNightHunter(hunter);
    if(sleeping&&hunter.nightSheltered){retireDormantEntity(hunter);return;}
    if(hunter.entity?.areaId===hunter.camp.zoneId&&hunter.entity?.avatarRef?.group?.visible){hunter.x=hunter.entity.x/combatDeps.TILE;hunter.y=hunter.entity.y/combatDeps.TILE;}
    const observed = sharesPlayerChunk(hunter); // Shared distance/hysteresis gate for daytime and nighttime residents.
    if (!observed) {
      rescueAssignments.delete(hunter.entity);
      retireDormantEntity(hunter);
      if (coarseDt > 0 || (sleeping && currentArea() === hunter.camp.zoneId)) advanceAbstractHunter(hunter, coarseDt || dt);
      return;
    }
    hunter.dormantSinceMs = null;
    // The shared creature hop owns position until its next grounded landing.
    // In particular, bedtime must not stamp or enter tents from a rock top.
    if (hunter.entity?._cliffClimb?.obstacleHop) {
      const assignment=rescueAssignments.get(hunter.entity);
      if(assignment){
        assignment.progress=0;assignment.inContact=false;assignment.stalledS+=dt;
        if(assignment.stalledS>=RESCUE_STALL_S){
          rescueRetries.set(hunter.entity,{target:assignment.target,until:nowMs()+4000});
          rescueAssignments.delete(hunter.entity);
        }
      }
      syncCampDuty(hunter); return;
    }
    if (sleeping && !rescueAssignments.has(hunter.entity)) {
      const sleep = sleepPointFor(hunter); // An observed resident goes to a tent instead of disappearing and remains able to respond.
      hunter.activity = 'sleep';
      hunter.target = sleep;
      hunter.decisionT = 0;
    }
    if (!hunter.entity && !hunter.building) materializeHunter(hunter, generation).catch(error => window.__farmLog?.(`[${KEY}] materialize failed: ${error.message}`, 'warn'));
    if (hunter.entity) { placeEntityIfDormant(hunter); syncCampDuty(hunter); updateDetailedHunter(hunter, dt, sleeping); }
  }
  // Off-screen losses are replaced by newcomers after a few days, so a rival
  // band can thin a camp but never empty the wilderness of a tribe.
  function replaceSlainResidents(camp) {
    if (camp.spawnDisabled) return;
    const days = Math.max(1, num(cfg?.behavior?.slainReplacementDays, 2));
    for (const hunter of camp.hunters) {
      if (!hunter.slain || gameDay() - num(hunter.slainDay, 0) < days) continue;
      const spawn = randomCampPoint(camp);
      wakeNightHunter(hunter);hunter.nightSleepHealth=null; // New resident must not inherit the deceased resident's shelter or health fraction.
      Object.assign(hunter, { slain: false, slainDay: null, activity: 'camp', target: null, x: spawn.col, y: spawn.row, decisionT: 0, lastHealth: null, combatTier: null, combatMetalKey: null, combatGeneration: (hunter.combatGeneration || 0) + 1 }); // A genuinely new resident gets a new build seed.
    }
  }
  function updateCampHunters(camp, dt, coarseDt) {
    tickTentBurns(camp,dt);
    ensureCampHunters(camp);
    replaceSlainResidents(camp);
    updateViolence(camp);
    const generation = buildGeneration;
    const sleeping = isSleepingHour();
    if (sleeping) {
      if (camp.huntingParties.length) clearHuntingParties(camp); // A sleeping camp only needs to dismantle active parties once.
      if (camp.avengerBand) { camp.avengerBand.quarry = null; camp.avengerBand.patrolTarget = null; }
    } else {
      ensureHuntingParties(camp);
      for (const party of [...camp.huntingParties]) updateHuntingParty(camp, party, coarseDt > 0 ? coarseDt : dt);
      updateAvengerBand(camp);
    }
    for (const hunter of camp.hunters) {
      try { updateCampHunterTick(hunter, dt, coarseDt, sleeping, generation); }
      catch (error) { window.__farmLog?.(`[${KEY}] hunter tick failed (${hunter.id}): ${error?.message || error}`, 'warn'); }
    }
  }
  // Read by js/porakaneki-avengers.js: living residents out on the road
  // (den-hunting parties, wanderers, investigators) at least minDistanceTiles
  // from their own camp. Returns live planner records; callers only read
  // id/x/y/activity/entity and leave every change to slayHunter.
  function isTravellingHunter(hunter, minDistanceTiles = 8) {
    // Consult the owning tribe schedule even before its remote planner runs.
    // Porakaneki ticks before Omgurku at a slot boundary.
    if (isSleepingHour()) return false;
    if (expeditionsEnabled() && (hunter.activity !== 'hunt-den'
        || !huntingPartyFor(hunter) || scheduledCohortIndex(hunter.camp) !== hunter.cohortIndex)) return false;
    return (hunter.activity === 'hunt-den' || hunter.activity === 'wander' || hunter.activity === 'investigate')
      && Math.hypot(hunter.x - hunter.camp.center.col, hunter.y - hunter.camp.center.row) >= minDistanceTiles;
  }
  function travellingHunters(zoneId, minDistanceTiles = 8) {
    const zoneState = state.zones.get(zoneId);
    if (!zoneState || isSleepingHour()) return [];
    const travellers = [];
    for (const camp of activeCamps(zoneState)) {
      for (const hunter of camp.hunters) {
        if (hunter.slain || hunter.killCounted || (hunter.entity && hunter.entity.health <= 0)) continue;
        if (isTravellingHunter(hunter, minDistanceTiles)) travellers.push(hunter);
      }
    }
    return travellers;
  }
  // Off-screen death for an abstract resident (no live combat happened); a
  // materialized resident must instead die through ordinary combat.
  function slayHunter(hunter, reason = 'slain') {
    if (!hunter || hunter.slain || (hunter.entity && hunter.entity.health > 0 && detailedEntityActive(hunter))) return false;
    const party = huntingPartyFor(hunter); // A party below its minimum size disbands immediately when a member dies, even during coarse offscreen simulation.
    wakeNightHunter(hunter);hunter.nightSleepHealth=null;
    hunter.slain = true;
    hunter.materializationLifeRevision = (hunter.materializationLifeRevision || 0) + 1; // Invalidate an in-flight avatar for the former resident, even after replacement.
    hunter.slainDay = gameDay();
    hunter.activity = 'slain';
    hunter.target = null;
    teardownEntity(hunter);
    if (party && huntingPartyMembers(hunter.camp, party).length < party.minMembers) clearHuntingParty(hunter.camp, party);
    state.lastReason = `${KEY}-slain:${reason}:${hunter.id}`;
    return true;
  }

  // Living residents (on or off screen) within radiusTiles of a point; read by
  // a rival tribe's Avengers to size up the group around their quarry.
  function huntersNear(zoneId, col, row, radiusTiles) {
    const zoneState = state.zones.get(zoneId);
    if (!zoneState) return 0;
    let count = 0;
    for (const camp of activeCamps(zoneState)) {
      for (const hunter of camp.hunters) {
        if (hunter.slain || hunter.killCounted || (hunter.entity && hunter.entity.health <= 0)) continue;
        if (Math.hypot(hunter.x - col, hunter.y - row) <= radiusTiles) count += 1;
      }
    }
    return count;
  }

  function updateAllHunters(dt, coarseDt) {
    const activeZone = currentArea(); // Cached wilderness zones normally run at the coarse cadence.
    const sleeping = isSleepingHour(); // A night/day transition must disband/reform remote patrols immediately, even between coarse ticks.
    const currentDay = gameDay(); // Remote deaths must be replaced when a calendar day changes, without waiting for a coarse movement tick.
    const expeditionSlot = expeditionsEnabled() ? Math.floor((gameHour() - 6) / 4) : null; // Reconcile remote schedules immediately without moving them.
    for (const zoneState of state.zones.values()) {
      if (window.HarlyaoNightMarch?.suppressesExterior?.(zoneState.zoneId)) {
        for (const camp of activeCamps(zoneState)) for (const hunter of camp.hunters) hideEntity(hunter); // Preserve actual hunter identities without advancing patrols.
        continue;
      }
      const distant = zoneState.zoneId !== activeZone;
      if (distant && coarseDt <= 0) {
        // Immediately seed fresh remote camps and honor bedtime/wake-up transitions,
        // but avoid rebuilding patrols or advancing abstract movement every 0.2 s.
        for (const camp of activeCamps(zoneState)) {
          if ((camp.hunters.length || camp.spawnDisabled) && camp._lastDistantSleeping === sleeping && camp._lastDistantDay === currentDay && camp._lastDistantExpeditionSlot === expeditionSlot) {
            // Avenger tactical choices still need the authored 5 Hz cadence:
            // quarry selection, escape reprieves and outnumbered withdrawals are
            // independent of coarse positional movement or resident LOD.
            if (!sleeping && camp.avengerBand) updateAvengerBand(camp);
            continue;
          }
          try {
            updateCampHunters(camp, 0, 0);
            camp._lastDistantSleeping = sleeping; // Only initial/sleep-wake/calendar transitions need a fast remote tick.
            camp._lastDistantDay = currentDay; // Used by the remote coarse-throttle gate above to keep fallen Avenger replacement on schedule.
            camp._lastDistantExpeditionSlot = expeditionSlot;
          } catch (error) { window.__farmLog?.(`[${KEY}] camp schedule tick failed (${camp.id}): ${error?.message || error}`, 'warn'); }
        }
        continue;
      }
      for (const camp of activeCamps(zoneState)) {
        try {
          updateCampHunters(camp, dt, coarseDt);
          if (distant) {
            camp._lastDistantSleeping = sleeping; // Keep the coarse and transition clocks in agreement.
            camp._lastDistantDay = currentDay; // Day change is observed on this coarse tick too.
            camp._lastDistantExpeditionSlot = expeditionSlot;
          }
        } catch (error) { window.__farmLog?.(`[${KEY}] camp tick failed (${camp.id}): ${error?.message || error}`, 'warn'); }
      }
    }
  }

  async function loadConfig() {
    try {
      const [configResponse, smallResponse, chiefResponse, tentResponse] = await Promise.all([
        fetch(CONFIG_URL),
        fetch(SMALL_LOCALE_URL),
        fetch(CHIEF_LOCALE_URL),
        fetch(TENT_PIECE_URL),
      ]);
      if (!configResponse.ok) throw new Error(`config HTTP ${configResponse.status}`);
      if (!smallResponse.ok) throw new Error(`small locale HTTP ${smallResponse.status}`);
      if (!chiefResponse.ok) throw new Error(`chief locale HTTP ${chiefResponse.status}`);
      if (!tentResponse.ok) throw new Error(`tent piece HTTP ${tentResponse.status}`);
      cfg = await configResponse.json();
      smallLocaleDef = await smallResponse.json();
      chiefLocaleDef = await chiefResponse.json();
      tentPiece = await tentResponse.json();
      if (tribeRuntimes[0] === api) ecologyRadiusTiles = Math.max(1, num(cfg?.behavior?.ecologyRadiusTiles, num(cfg?.behavior?.fullSimulationReleaseRadiusTiles, 24)));
      state.lastReason = 'config-ready';
      return cfg;
    } catch (error) {
      state.lastReason = `config-error:${error.message}`;
      window.__farmLog?.(`[${KEY}] ${error.message}`, 'warn', 'wildlife');
      return null;
    }
  }

  function update(dt) {
    tickAccum += Math.max(0, num(dt, 0));
    coarseAccum += Math.max(0, num(dt, 0));
    if (tickAccum < TICK_INTERVAL_S) return;
    const step = tickAccum; tickAccum = 0;
    state.updateTicks += 1;
    const coarseInterval = Math.max(1, num(cfg?.behavior?.offChunkTickSeconds, 4));
    const coarseStep = coarseAccum >= coarseInterval ? coarseAccum : 0;
    if (coarseStep) { coarseAccum = 0; state.coarseTicks += 1; }
    if (!cfg || !smallLocaleDef || !chiefLocaleDef || !combatDeps || !ensureWorldCamps()) return;

    initializeReputation();
    if (tribeRuntimes[0] === api) { loadTentBurns(); flushTentBurns(); refreshRescueAssignments(); }
    authorChiefBehavior();
    window.PorakanekiCampPlacementPolicy?.syncCurrentZoneClutter?.(); // Clear rock/boulder footprints before any tent or sitting log samples its ground elevation.
    ensureCurrentCampMeshes();
    // Start/promote nearby residents before attempting territory speech. Async
    // portrait construction may still finish on a later tick, in which case the
    // warning remains pending rather than being consumed as a toast.
    updateAllHunters(step, coarseStep);
    if(coarseStep&&!isSleepingHour())cleanupNightCamps(); // Existing coarse clock handles dawn pack-up.
    if (tribeRuntimes[0] === api && !window.HarlyaoNightMarch?.suppressesExterior?.(currentArea())) updateChunkEcology(); // One shared pass for every tribe. Assigns only same-stream-chunk actor targets; movement/attacks remain in the existing per-frame combat loops.
    if (!window.HarlyaoNightMarch?.suppressesExterior?.(currentArea())) {
      updateTerritoryWarnings();
      maybeChiefGreeting();
    }
  }

  function installTick(api = window.BanditCamps) {
    if (!api || typeof api.updateCampBanners !== 'function') return false;
    if (api.updateCampBanners.__porakanekiCampWrapped) return true;
    const original = api.updateCampBanners.bind(api);
    const wrapped = function porakanekiTick(dt) { update(dt); return original(dt); };
    wrapped.__porakanekiCampWrapped = true;
    api.updateCampBanners = wrapped;
    return true;
  }
  function installRuntimeTick() {
    if (!window.RuntimeFrameScheduler?.register) return false;
    window.RuntimeFrameScheduler.register(SCHEDULER_ID, frameContext => {
      update(Math.max(0, num(frameContext?.deltaMs, 0)) / 1000);
    }, {
      phase: 'pre-game',
      owner: 'PorakanekiCamps',
      description: 'Updates abstract Porakaneki residents, den-hunting parties, LOD promotion, and local ecology before shared hostile AI runs.',
    });
    state.tickOwner = 'RuntimeFrameScheduler';
    return true;
  }
  function campDebug(camp) {
    const player = playerTilePosition();
    return {
      id: camp.id,
      kind: camp.kind,
      center: { col: Number(camp.center.col.toFixed(1)), row: Number(camp.center.row.toFixed(1)) },
      streamChunks: streamChunkKeysForSite(camp.instance?.site),
      residents: camp.residentTarget,
      spawnDisabled: !!camp.spawnDisabled,
      burnedTents: camp.props.filter(prop => prop.destroyed || prop.burning).length,
      activeRescues: camp.hunters.filter(h => rescueAssignments.has(h.entity)).length,
      rescueDetails: camp.hunters.flatMap(h => {
        const a=rescueAssignments.get(h.entity);
        return a?[{hunter:h.id,target:a.target.stableId||'player',holdS:Number(a.progress.toFixed(2)),approachS:Number(a.approachS.toFixed(2)),stallS:Number(a.stalledS.toFixed(2))}]:[];
      }), // Mobile Pixel Probe exposes the current rescuer and progress.
      provoked: campProvoked(camp),
      tents: camp.props.filter(prop => prop.type === 'tent' && !prop.destroyed).length,
      bonfires: camp.props.filter(prop => prop.key === BONFIRE_KEY).length,
      benchLogs: camp.props.filter(prop => prop.key === BENCHLOG_KEY).length,
      benchSeats: camp.props.filter(prop => prop.key === BENCHLOG_KEY).length * 2,
      benchMeshesReady: [...camp.propMeshes.values()].filter(entry => entry?.sharedFoliage && entry?.mesh).length,
      avengers: camp.avengerBand ? {
        riders: avengerRiders(camp).length,
        kills: camp.avengerBand.kills,
        losses: camp.avengerBand.losses,
        escapes: camp.avengerBand.escapes,
        withdrawals: camp.avengerBand.withdrawals,
        retreating: camp.avengerBand.retreatUntil > gameClockHours(),
        lastEscapeId: camp.avengerBand.lastEscapeId,
        quarryId: camp.avengerBand.quarry?.id || null,
        quarry: camp.avengerBand.quarry ? { col: Number(camp.avengerBand.quarry.x.toFixed(1)), row: Number(camp.avengerBand.quarry.y.toFixed(1)) } : null,
      } : null,
      expedition: expeditionsEnabled() ? {
        slot: zoneExpedition(camp.zoneId).slot,
        porakaneki: zoneExpedition(camp.zoneId).porakaneki,
        omgurku: zoneExpedition(camp.zoneId).omgurku,
        scheduledCohort: scheduledCohortIndex(camp),
        avengersAllowed: !!camp.avengerBand && avengerExpeditionAllowed(camp),
      } : null, // Mobile diagnostics: scheduled window, not a guarantee all hunters have returned yet.
      cohortSizes: [...camp.cohortSizes], // Copyable debug proof of exactly how many residents each former camp contributed.
      huntingParties: camp.huntingParties.map(party => ({
        id: party.id, cohortIndex: party.cohortIndex, denId: party.denId,
        routeStep: party.routeStep, memberCount: huntingPartyMembers(camp, party).length,
        target: party.target ? { col: Number(party.target.col.toFixed(1)), row: Number(party.target.row.toFixed(1)) } : null,
      })), // All simultaneous independent den patrols, visible in mobile debug snapshots.
      huntingParty: camp.huntingParties.length ? (() => {
        const party = camp.huntingParties[0]; // Legacy single-party diagnostic remains available to existing tools.
        return { id: party.id, denId: party.denId, routeStep: party.routeStep,
          memberCount: huntingPartyMembers(camp, party).length,
          target: party.target ? { col: Number(party.target.col.toFixed(1)), row: Number(party.target.row.toFixed(1)) } : null };
      })() : null,
      hunters: camp.hunters.map(hunter => {
        const entity = hunter.entity;
        const group = entity?.avatarRef?.group;
        const simX = entity && combatDeps?.TILE ? entity.x / combatDeps.TILE : null;
        const simY = entity && combatDeps?.TILE ? entity.y / combatDeps.TILE : null;
        const renderX = Number.isFinite(Number(group?.position?.x)) ? Number(group.position.x) : null;
        const renderY = Number.isFinite(Number(group?.position?.z)) ? Number(group.position.z) : null;
        const renderDelta = simX != null && simY != null && renderX != null && renderY != null ? Math.hypot(renderX - simX, renderY - simY) : null;
        const distance = player && camp.zoneId === currentArea() ? Math.hypot(hunter.x - player.col, hunter.y - player.row) : null;
        return {
          index: hunter.index,
          role: hunter.role || 'resident',
          mount: hunter.mountSpecies || null,
          weapon: hunter.weaponShape,
          dangerTier: hunter.combatTier ?? null, // Mobile inspection of the resident's persistent combat roll.
          weaponMetal: hunter.combatMetalKey ?? null,
          activity: hunter.activity,
          nightCampId:hunter.nightCamp?.id||null,sleepingInTent:!!hunter.nightSheltered,
          huntPartyId: hunter.huntPartyId || null,
          huntDenId: hunter.huntDenId || null,
          huntRouteStep: Number.isFinite(hunter.huntRouteStep) ? hunter.huntRouteStep : null,
          x: Number(hunter.x.toFixed(1)), y: Number(hunter.y.toFixed(1)),
          chunk: chunkOf(hunter.x, hunter.y),
          distanceToPlayer: distance == null ? null : Number(distance.toFixed(2)),
          lodRadius: detailedEntityActive(hunter) ? fullSimulationReleaseRadiusTiles() : fullSimulationRadiusTiles(),
          fullSimulation: sharesPlayerChunk(hunter),
          materialized: !!entity,
          visible: !!group?.visible,
          registered: !!entity && !!combatDeps?.hostileObjects?.has?.(entity),
          entityState: entity?.state || null,
          plannerControlled: !!entity?._porakanekiPlannerControlled,
          simPosition: simX == null ? null : { x: Number(simX.toFixed(2)), y: Number(simY.toFixed(2)) },
          renderPosition: renderX == null ? null : { x: Number(renderX.toFixed(2)), y: Number(renderY.toFixed(2)) },
          renderDelta: renderDelta == null ? null : Number(renderDelta.toFixed(3)),
          health: entity ? entity.health : null,
        };
      }),
    };
  }
  // Cheap per-frame accessors: callers that only need these used to build the
  // whole debugSnapshot() (every camp, hunter and party) every frame.
  function attackOnSight(relation = relationshipState()) {
    return !!relation && !!cfg && !peacefulRapport() && num(relation.favor, 0) <= num(cfg.reputation?.attackOnSightFavor, -5);
  }
  // Same zones/camps shape as debugSnapshot(), limited to id/kind/center.
  function campCenters() {
    const zones = {};
    for (const [zoneId, zoneState] of state.zones) {
      zones[zoneId] = { camps: activeCamps(zoneState).map(camp => ({ id: camp.id, kind: camp.kind, center: { col: Number(camp.center.col.toFixed(1)), row: Number(camp.center.row.toFixed(1)) } })) };
    }
    return { zones };
  }
  function debugSnapshot() {
    const relation = relationshipState();
    const player = playerTilePosition();
    const zones = {};
    let totalSmallCamps = 0, totalGeneratedResidents = 0;
    for (const [zoneId, zoneState] of state.zones) {
      totalSmallCamps += zoneState.smallCamps.length;
      const camps = activeCamps(zoneState);
      totalGeneratedResidents += camps.reduce((sum, camp) => sum + camp.residentTarget, 0);
      zones[zoneId] = {
        smallCampCount: zoneState.smallCamps.length,
        chiefReserved: !!zoneState.chiefReservation,
        chiefActive: !!zoneState.chiefCamp,
        camps: camps.map(campDebug),
        nightCamps:(zoneState.nightCamps||[]).map(camp=>({id:camp.id,center:camp.center,tents:camp.props.filter(p=>p.type==='tent').length,sheltered:camps.reduce((sum,home)=>sum+home.hunters.filter(h=>h.nightCamp===camp&&h.nightSheltered&&!h.slain).length,0)})),
      };
    }
    return {
      version: 8,
      configReady: !!cfg,
      localesReady: !!smallLocaleDef && !!chiefLocaleDef,
      combatDepsReady: !!combatDeps,
      schedulingDepsReady: !!schedulingDeps,
      currentArea: currentArea(),
      season: currentSeasonName(),
      chiefZoneId: state.chiefZoneId,
      favor: relation ? num(relation.favor, 0) : null,
      rapport: num(window.NpcRapport?.get?.(cfg?.reputation?.npcId || CHIEF_ID), 0),
      attackOnSight: attackOnSight(relation),
      chunkSizeTiles: chunkSizeTiles(),
      fullSimulationRadiusTiles: fullSimulationRadiusTiles(),
      fullSimulationReleaseRadiusTiles: fullSimulationReleaseRadiusTiles(),
      playerTile: player ? { col: Number(player.col.toFixed(2)), row: Number(player.row.toFixed(2)) } : null,
      playerChunk: player ? chunkOf(player.col, player.row) : null,
      totalSmallCamps,
      totalActiveCamps: totalSmallCamps + (state.chiefZoneId && state.zones.get(state.chiefZoneId)?.chiefCamp ? 1 : 0),
      totalGeneratedResidents,
      updateTicks: state.updateTicks,
      tickOwner: state.tickOwner,
      chiefPlannerAgenda: !!chiefWalker()?.rec?.agenda?.some?.(beat => beat.id === `${KEY}_day`),
      zones,
      stamps: state.stamps,nightCampAttempts:state.nightAttempts,nightCampStamps:state.nightStamps,
      materializations: state.materializations,
      materializationAttempts: state.materializationAttempts,
      materializationCancelledBeforeBuild: state.materializationCancelledBeforeBuild,
      materializationCancelledAfterBuild: state.materializationCancelledAfterBuild,
      materializationFailures: state.materializationFailures,
      dormantEntityReleases: state.dormantEntityReleases,
      dormantEntityReuses: state.dormantEntityReuses,
      coarseTicks: state.coarseTicks,
      greetings: state.greetings,
      kills: state.kills,
      avengerKills: state.avengerKills,
      avengerLosses: state.avengerLosses,
      avengerEscapes: state.avengerEscapes,
      avengerWithdrawals: state.avengerWithdrawals,
      ecology: { ...ecologyState },
      lastReason: state.lastReason,
    };
  }

  const api = Object.freeze({
    version: 8,
    tribeId: KEY,
    label: LABEL,
    speciesId: SPECIES_ID,
    ensureZoneState,
    getNearbyGiftWalker,
    greatCampTransitionAt,
    chiefZoneId: () => state.chiefZoneId,
    restoreNonHostileFavor,
    isAtChiefCamp, // Cheap, no debugSnapshot/camp rebuild in the frequently rendered NPC action menu.
    update,
    ensureWorldCamps,
    senseTargets, // Perception's 24-tile bronze-verdigris highlight, shared by Porakaneki and Omgurku camps.
    ensureCampStamp: ensureWorldCamps,
    initializeReputation,
    favor,
    changeFavor: adjustFavor,
    canRescue,
    igniteTorchMelee,
    reservedCampChunks,
    nightCampCount,
    reduceHuntingCampsForBandit,
    occupiedSites,
    reservedSites,
    chiefSeasonZoneMap: () => cfg?.chiefCamp?.seasonZoneMap || {},
    chiefReservation: zoneId => state.zones.get(zoneId)?.chiefReservation || null,
    hasSharedEnemyNearby,
    regionalHuntWindows,
    travellingHunters,
    isTravellingHunter, // Rival bands revalidate quarry using the owning tribe's calendar.
    huntersNear,
    slayHunter,
    attackOnSight: () => attackOnSight(),
    campCenters,
    activeCampIds: zoneId => activeCamps(state.zones.get(zoneId)).map(camp => camp.id), // Cheap per-frame lookup; debugSnapshot() serializes every camp and hunter.
    debugSnapshot,
    formatDebug: () => {
      const d = debugSnapshot();
      const zoneBits=Object.entries(d.zones).map(([zoneId,z])=>`${zoneId}:${z.smallCampCount}${z.chiefActive?'+CHIEF':''}+night=${z.nightCamps.length}(${z.nightCamps.reduce((n,c)=>n+c.sheltered,0)} sheltered)`).join(' ');
      return `${LABEL} camps: v8 ticks=${d.updateTicks} owner=${d.tickOwner} season=${d.season} chief=${d.chiefZoneId || '-'} area=${d.currentArea || '-'} small=${d.totalSmallCamps} active=${d.totalActiveCamps} residents=${d.totalGeneratedResidents} favor=${d.favor ?? '-'} rapport=${d.rapport} AOS=${d.attackOnSight} lod=${d.fullSimulationRadiusTiles}/${d.fullSimulationReleaseRadiusTiles} player=${d.playerTile ? `${d.playerTile.col},${d.playerTile.row}` : '-'} ecology=${d.ecology.chunk || '-'}:${d.ecology[KEY] ?? 0}/${d.ecology.bandits}/${d.ecology.predators}/${d.ecology.prey} targets=${d.ecology.humanoidTargets}/${d.ecology.predatorTargets} mats=${d.materializations}/${d.materializationAttempts} cancelled=${d.materializationCancelledBeforeBuild}/${d.materializationCancelledAfterBuild} failed=${d.materializationFailures} dormant(release/reuse)=${d.dormantEntityReleases}/${d.dormantEntityReuses} coarse=${d.coarseTicks} greet=${d.greetings} kills=${d.kills} avengers=${d.avengerKills}k/${d.avengerLosses}l/${d.avengerEscapes}e/${d.avengerWithdrawals}w zones=[${zoneBits}] reason=${d.lastReason}`;
    },
    __test: Object.freeze({ zoneExpedition, scheduledCohortIndex, isTravellingHunter, updateAvengerBand, resolveAvengerCatch, MIN_HUNTING_CAMPS_PER_ZONE, speakerHunterFor, friendlyGreetingAllowed, maybeChiefGreeting, isSleepingHour, chunkOf, streamChunkSizeTiles, streamChunkKeysForSite, streamChunkOfTile, ecologyRole, nearestEcologyTarget, activePlayerChunkEcology, updateChunkEcology, fullSimulationRadiusTiles, fullSimulationReleaseRadiusTiles, simulationDistanceToPlayer, weaponRoll, hunterCombatTier, hunterCombatMetal, currentSeasonName, desiredChiefZone, smallCampCountForZone, huntingCampPreferredPoint, smallResidentCount, historicalHuntingPartyCountForZone, historicalHuntingCohortsForZone, denExteriorPoint, chooseNextPartyDen, ensureHuntingParties, updateHuntingParty, speakOverheadFromHunter, speakOverheadFromWalker, markOutline, buildZoneView, tentWallsBlockBox, refreshRescueAssignments, tryRescue, updateSpawnDisabled, finishTribalTentBurn, restoreTentBurns, rescueAssignmentFor: entity => rescueAssignments.get(entity) || null }),
  });

  tribeRuntimes.push(api);
  if (!installRuntimeTick()) {
    state.tickOwner = 'BanditCamps-fallback';
    watchNamespace('BanditCamps', installTick);
  }
  loadConfig();
  return api;
  }

  function installBanditCombat(api = window.BanditCombat) {
    if (!api || typeof api.init !== 'function') return false;
    if (api.__porakanekiCampInitWrapped) return true;
    const original = api.init.bind(api);
    api.init = function porakanekiBanditInit(injected) { combatDeps = injected; return original(injected); };
    api.__porakanekiCampInitWrapped = true;
    return true;
  }
  function installScheduling(api = window.NpcScheduling) {
    if (!api || typeof api.init !== 'function') return false;
    if (api.__porakanekiCampInitWrapped) return true;
    const original = api.init.bind(api);
    api.init = function porakanekiSchedulingInit(injected) { schedulingDeps = injected; return original(injected); };
    api.__porakanekiCampInitWrapped = true;
    return true;
  }
  function watchNamespace(name, installer) {
    if (installer(window[name])) return;
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && !descriptor.configurable) return;
    // Preserve earlier startup subscribers, including DoorstepVisits' NPC adapters.
    if (typeof descriptor?.set === 'function') {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: descriptor.enumerable ?? true,
        get() { return descriptor.get?.call(window); },
        set(value) {
          descriptor.set.call(window, value);
          installer(descriptor.get ? descriptor.get.call(window) : value);
        },
      });
      return;
    }
    let assigned = descriptor?.value;
    Object.defineProperty(window, name, {
      configurable: true, enumerable: true,
      get: () => assigned,
      set(value) {
        assigned = value;
        Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value });
        installer(value);
      },
    });
  }

  // Every tribe's live/reserved camp footprints. Bandit placement, wildlife
  // spawning, traders and later tribes all avoid the union of these.
  const TribeCamps = Object.freeze({
    igniteTorchMelee(zoneId,matches,all=false) {
      let ignited=false;
      for(const runtime of tribeRuntimes) {
        if(runtime.igniteTorchMelee(zoneId,matches,all)) { ignited=true; if(!all)break; }
      }
      return ignited;
    },
    igniteTorchSegment(zoneId,start,end,maxT=1,radius=0) {
      if(zoneId!==currentArea()||!start||!end||!window.THREE?.Box3)return false;
      const finish=start.clone().lerp(end,clamp(num(maxT,1),0,1));
      const delta=finish.clone().sub(start), length=delta.length();
      if(length<=0)return false;
      const ray=new THREE.Ray(start,delta.normalize()), box=new THREE.Box3(), point=new THREE.Vector3();
      let nearest=null, best=Infinity; // Choose earliest physical contact across both tribes, not the first roster entry.
      for(const runtime of tribeRuntimes) runtime.igniteTorchMelee(zoneId,mesh=>{
        if(mesh.visible===false)return false;
        mesh.updateWorldMatrix?.(true,true);
        box.setFromObject(mesh);
        if(box.isEmpty())return false;
        box.expandByScalar(Math.max(.04,num(radius,0)));
        const distance=box.containsPoint(start)?0:ray.intersectBox(box,point)?point.distanceTo(start):Infinity;
        if(distance<=length+1e-6&&distance<best){best=distance;nearest=mesh;}
        return false; // Geometry query only; never ignite in the enumeration pass.
      },true);
      return !!nearest && TribeCamps.igniteTorchMelee(zoneId,mesh=>mesh===nearest);
    },
    regionalHuntPressure(zoneId,day) {
      const totals=[0,0,0,0]; // Count overlapping rival party windows; no pairwise hunter simulation.
      const windows=[]; // Actual eligible tribe/window pairs, not synthesized camp actors.
      for(const runtime of tribeRuntimes)for(const slot of runtime.regionalHuntWindows(zoneId,day)){totals[slot]++;windows.push({tribe:runtime.tribeId,slot});}
      return {hunts:windows.length,rivals:totals.filter(n=>n>1).length,windows};
    },
    list: () => [...tribeRuntimes],
    get: tribeId => tribeRuntimes.find(runtime => runtime.tribeId === tribeId) || null,
    occupiedSites: zoneId => tribeRuntimes.flatMap(runtime => runtime.occupiedSites(zoneId)),
    reservedCampChunks: zoneId => [...new Set(tribeRuntimes.flatMap(runtime => runtime.reservedCampChunks(zoneId)))],
    reduceHuntingCampsForBandit(zoneId) { // Sacrifices from the tribe with the most surplus camps first.
      const ordered = [...tribeRuntimes].sort((a, b) => (b.debugSnapshot().zones?.[zoneId]?.smallCampCount || 0) - (a.debugSnapshot().zones?.[zoneId]?.smallCampCount || 0));
      for (const runtime of ordered) { const removed = runtime.reduceHuntingCampsForBandit(zoneId); if (removed) return removed; }
      return null;
    },
    hasSharedEnemyNearby: entity => hasSharedEnemyNearby(entity),
    useSimulationClock() { simulationOwnsRescueClock = true; },
    advanceRescues(dt) {
      if (!simulationOwnsRescueClock || !rescueAssignments.size || !(dt > 0) || !Number.isFinite(dt)) return;
      for (const [entity, assignment] of rescueAssignments) {
        if (!rescueContactValid(entity, assignment)) {
          assignment.progress = 0; assignment.inContact = false; continue;
        }
        assignment.advance?.(entity, assignment, dt);
      }
    },
    isActivelyRescuing(target) { // Consult existing assignments only on a pet's rally-completion edge.
      for (const [entity, assignment] of rescueAssignments) {
        if (assignment.target === target && rescueContactValid(entity, assignment)) return true;
      }
      return false;
    },
  });

  watchNamespace('BanditCombat', installBanditCombat);
  watchNamespace('NpcScheduling', installScheduling);
  window.PorakanekiCamps = createTribeCamps({
    id: 'porakaneki', label: 'Porakaneki', speciesId: 'porakaneki', chiefNpcId: 'porakaneki_chief',
    configUrl: 'config/porakaneki-camp.json?v=20261208expeditions1',
    smallLocaleUrl: 'config/locales/locale_porakaneki_camp_small.json',
    chiefLocaleUrl: 'config/locales/locale_porakaneki_camp_chief.json?v=20261202greatCamp1',
    tentPieceUrl: 'config/pieces/porakaneki-hunting-tent.json',
    tentHeightScale: 0.75, // Low hunting shelters, a quarter shorter than the authored tent.
    bodyColorsForSeed: seed => window.HobunjiPorakanekiSpecies?.bodyColorsForSeed?.(seed, 'male') || null,
  });
  window.OmgurkuCamps = createTribeCamps({
    id: 'omgurku', label: 'Omgurku', speciesId: 'omgurku', chiefNpcId: 'omgurku_chief',
    configUrl: 'config/omgurku-camp.json?v=20261208expeditions1',
    smallLocaleUrl: 'config/locales/locale_porakaneki_camp_small.json', // Same camp footprints; the tents differ in height.
    chiefLocaleUrl: 'config/locales/locale_porakaneki_camp_chief.json?v=20261202greatCamp1',
    tentPieceUrl: 'config/pieces/porakaneki-hunting-tent.json',
    tentHeightScale: 1.25, // Tall tents for the larger hybrid riders.
    bodyColorsForSeed: seed => window.HobunjiOmgurkuSpecies?.bodyColorsForSeed?.(seed) || null, // Stable resident identity, independent of combat rig generation.
  });
  window.TribeCamps = TribeCamps;
})();
