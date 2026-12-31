// Logical scheduling for unseen NPCs, plus the previous opt-in coarse movement experiment.
// Nobody can see them, so their real schedule update runs at 4 Hz with the skipped time accumulated instead of
// every frame. Off by default: ?offAreaNpcTick=1, localStorage.hobunjiOffAreaNpcTick='1', or
// OffAreaNpcTick.setEnabled(true) at runtime for A/B comparison. See docs/architecture/runtime-frame-scheduler.md.
(function () {
  'use strict';
  const INTERVAL_S = 0.25; // Real update still runs; only its cadence changes.
  const MAX_DT_S = 0.5; // No single coarse step is larger than this.
  let enabled = false;
  const stats = { skippedUpdates: 0, coarseUpdates: 0 };
  let deps = {};
  try {
    enabled = new URLSearchParams(window.location?.search || '').get('offAreaNpcTick') === '1'
      || window.localStorage?.getItem('hobunjiOffAreaNpcTick') === '1';
  } catch (_) { enabled = false; }

  const townMapAreas = new Set(['town', 'map_hobunji_town']); // Shared simulation map membership for the town and its linked interiors.
  function refreshTownMap() {
    const linksFrom = window.NpcPathfinding?.areaLinksFrom;
    if (typeof linksFrom !== 'function') return;
    const pending = ['town']; // Used to traverse authored town-to-building connections without loading their scenes.
    const found = new Set(['town', 'map_hobunji_town']);
    for (let i = 0; i < pending.length && i < 128; i++) {
      const origin = pending[i];
      let links = [];
      try { links = linksFrom(origin, { warmBuildings: false }) || []; } catch (_) { continue; }
      for (const link of links) {
        const dest = link?.toArea;
        if (!dest || found.has(dest) || /^map_i_(?:town_mine_|den_|dev_random_ruin)/.test(dest)
            || !(deps.isBuildingArea?.(dest) || window.GridTileAccessors?.isBuildingArea?.(dest) || String(dest).startsWith('map_i_'))) continue;
        found.add(dest);
        pending.push(dest);
      }
    }
    townMapAreas.clear();
    for (const place of found) townMapAreas.add(place);
  }
  function sameSimulationMap(a, b) {
    return a === b || (townMapAreas.has(a) && townMapAreas.has(b));
  }
  function init(nextDeps) { deps = nextDeps || {}; townMapAreas.clear(); townMapAreas.add('town'); townMapAreas.add('map_hobunji_town'); resetBatch(); refreshTownMap(); }

  // True only for walkers nobody can see AND that need no per-frame control from another system.
  function eligible(w) {
    const area = w.area, current = deps.getCurrentArea?.();
    if (typeof area !== 'string' || !area || observed(area)) return false; // Every player's simulation map is protected.
    if (w.animalDef || w._familyBabyFollowing || w._residentBabyCarried || w._npcCliffClimb || w.pause === Infinity) return false;
    if (w._wildlifeThreatUntil > (deps.now ? deps.now() : performance.now())) return false;
    if (deps.isDialogueOrCutsceneWalker?.(w)) return false;
    return true;
  }

  const FAR_ENTER_TILES = 30; // Distant NPCs enter schedule-only presentation outside the player's immediate surroundings.
  const FAR_EXIT_TILES = 22; // Hysteresis keeps NPCs from toggling behavior as the player moves near the boundary.
  let lightweight = new WeakMap(); // Per-walker schedule commitment and hysteresis for residents of the active town map.
  const lightStats = { skippedTicks: 0, scheduleDecisions: 0, placements: 0, promotions: 0 };
  function lightweightStep(w) {
    if (!batchActive() || !w?.root?.position || !observed(w.area)) {
      if (lightweight.has(w)) { lightweight.delete(w); lightStats.promotions++; }
      return false;
    }
    if (w.area === deps.getCurrentArea?.()) {
      const p = deps.getPlayerPosition?.();
      if (!Number.isFinite(p?.x) || !Number.isFinite(p?.z)) return false;
    }
    const distSquared = nearestObservationSquared(w.area, w.root.position.x, w.root.position.z, true);
    const prior = lightweight.get(w);
    const limit = prior ? FAR_EXIT_TILES : FAR_ENTER_TILES;
    if (distSquared <= limit*limit || !ordinary(w) || !supportedTarget(w.currentScheduleTarget) || isShelter(w.currentScheduleTarget)) {
      if (prior) { lightweight.delete(w); lightStats.promotions++; }
      return false;
    }
    // Scheduled snapshots are refreshed once per game minute, not per frame.
    // Nothing in this tier calls walker.update, pathfinding, or social encounter logic.
    const day = window.CalendarSystem?.getRawDay?.();
    const minute = Math.round((window.CalendarSystem?.getHour?.() || 0)*60); // Match NpcScheduling and the dormant batch clock.
    const revision = window.NpcScheduling?.getTargetRevision?.();
    const emergency = (window.WaterSystem?.isTownFloodEmergency?.() ? 1 : 0)
      | ((window.TothalBlizzard?.currentState?.()?.storm || 0) > .01 ? 2 : 0);
    if (!prior || prior.day !== day || prior.minute !== minute || prior.revision !== revision || prior.emergency !== emergency) {
      let target;
      try { target = deps.resolveLogicalTarget?.(w.rec); } catch (error) {
        deps.reportError?.(w,error); return false; // Broken schedules do not strand a visible NPC.
      }
      lightStats.scheduleDecisions++;
      if (!supportedTarget(target) || isShelter(target)) {
        lightweight.delete(w);
        return false; // Quest, visitor and emergency owners retain native updates.
      }
      const destination = deps.normalizeArea?.(target.area) || target.area;
      if (observed(destination)) {
        // Never snap a scheduled target into the player's surroundings; let
        // the real walker approach that visible location on foot instead.
        const targetNearPlayer = nearestObservationSquared(destination, target.c + .5, target.r + .5, true) < FAR_ENTER_TILES**2;
        if (targetNearPlayer) {
          lightweight.delete(w);
          return false;
        }
        // A resident can change rooms cheaply while unobserved; crossing into
        // the player's actual scene instead uses the authored entrance.
        let landing = target;
        if (w.area !== destination && isSceneObserved(destination)) {
          landing = arrivalDoor(w.area,destination,w,target);
          if (!Number.isFinite(landing?.c) || !Number.isFinite(landing?.r)) return false;
          if (nearestObservationSquared(destination, landing.c + .5, landing.r + .5, true) < FAR_ENTER_TILES**2) {
            lightweight.delete(w);
            return false; // A nearby doorway must be entered through normal locomotion.
          }
          // Once the NPC reaches this scene, let its real walker finish the journey.
          if (!deps.relocateLogical?.(w,target,landing,{deferLoad:false})) return false;
          lightweight.delete(w);
          return false;
        }
        const old = w.currentScheduleTarget;
        const changed = w.area !== destination || old?.c !== target.c || old?.r !== target.r
          || old?.pose !== target.pose || old?.stationId !== target.stationId || old?.activity !== target.activity;
        if (changed && !deps.relocateLogical?.(w,target,target,{deferLoad:!isSceneObserved(destination)})) return false;
        if (!changed) w.currentScheduleTarget = target;
        if (changed) lightStats.placements++;
      } else {
        // Distant NPCs leave the active map as a logical schedule transition,
        // not a full AI/pathfinding journey across unobserved terrain.
        if (!deps.relocateLogical?.(w,target,target,{deferLoad:true})) return false;
        lightStats.placements++;
        lightweight.delete(w);
        noteDeparture(w); // Parks immediately, before the next shared schedule boundary.
        return true;
      }
      lightweight.set(w,{day,minute,revision,emergency});
    }
    lightStats.skippedTicks++;
    return true;
  }

  // Returns the dt to pass to walker.update this frame, or null to skip the update entirely.
  function step(w, dt) {
    if (lightweightStep(w)) return null;
    if (!enabled || !eligible(w)) {
      if (w._offAreaCoarseDt) w._offAreaCoarseDt = 0; // Entered the player's area or needs control again: resume per-frame updates at once.
      return dt;
    }
    w._offAreaCoarseDt = (w._offAreaCoarseDt || 0) + dt;
    if (w._offAreaCoarseDt < INTERVAL_S) { stats.skippedUpdates++; return null; }
    const out = Math.min(MAX_DT_S, w._offAreaCoarseDt);
    w._offAreaCoarseDt = 0;
    stats.coarseUpdates++;
    return out;
  }


  // Ordinary unseen residents use logical location snapshots. The old coarse
  // movement experiment remains available as an explicit A/B mode.
  let logicalEnabled = true;
  const logicalStats = { skippedMovement:0, decisions:0, relocated:0, fallback:0 };
  function remotePlayers() { return window.ActorRegistry?.getPlayers?.() || []; } // Live registry; no duplicated actor roster.
  function unknownObservation() {
    const reg = window.ActorRegistry;
    if ((reg?.playerCount?.() || 1) <= 1) return false;
    const players = remotePlayers();
    return !players.length || players.some(p => !reg.isLocalPlayer?.(p) && !reg.areaOf?.(p));
  }
  function observed(area) {
    if (!area) return false;
    if (sameSimulationMap(area, deps.getCurrentArea?.()) || unknownObservation()) return true;
    return remotePlayers().some(p => sameSimulationMap(area, window.ActorRegistry?.areaOf?.(p)));
  }
  function isSceneObserved(area) {
    return area === deps.getCurrentArea?.() || window.ActorRegistry?.isAnyPlayerInArea?.(area) === true
      || remotePlayers().some(p => window.ActorRegistry?.areaOf?.(p) === area);
  }
  function nearestObservationSquared(area, x, z, conservative = false) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return Infinity;
    let best = Infinity;
    if (area === deps.getCurrentArea?.()) {
      const p = deps.getPlayerPosition?.();
      if (Number.isFinite(p?.x) && Number.isFinite(p?.z)) best = (x-p.x)**2 + (z-p.z)**2;
    }
    const tile = deps.TILE; // Registry positions are gameplay pixels; walkers use world tiles.
    if (tile > 0) for (const p of remotePlayers()) {
      if (window.ActorRegistry?.areaOf?.(p) !== area) continue;
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { if (conservative) return 0; continue; }
      best = Math.min(best, (x-p.x/tile)**2 + (z-p.y/tile)**2);
    }
    return best;
  }
  function isFullDetail(w) {
    return !!w?.root?.position && !lightweight.has(w) && !dormant.has(w)
      && nearestObservationSquared(w.area, w.root.position.x, w.root.position.z) <= FAR_ENTER_TILES**2;
  }
  function observationKey() {
    let key = String(deps.getCurrentArea?.()); // At most four area IDs; a guest transition invalidates the shared batch.
    for (const p of remotePlayers()) key += '|' + String(window.ActorRegistry?.areaOf?.(p));
    return key;
  }
  function arrivalDoor(from, destination, walker, target) {
    const homes = deps.homeRouteOptions?.(from, destination, walker?.root?.position, target) || {}; // Preserve actual doors for logically parked residents too.
    const visited=new Set();
    while (from!==destination && !visited.has(from) && visited.size<32) {
      visited.add(from);
      const link=window.NpcPathfinding?.findNpcAreaLink?.(from,destination,{...homes,warmBuildings:false});
      if (!link?.toArea) return null;
      if (link.toArea===destination) return link.spawn;
      from=link.toArea;
    }
    return null;
  }
  function logicalStep(w) {
    if (!logicalEnabled || enabled || !eligible(w) || !w?.rec?.id || w.rec.dead || w.rec.deceased
        || (!w.rec.scheduleHooks && !w.rec.agenda?.length) || w.rec.visitorPresence
        || window.NpcScheduling?.hasPresenceSchedule?.(w.rec) || window.RomanceSystem?.getSpouse?.()?.npcId===w.rec.id
        || window.CharacterActionLocks?.isLocked?.('npc:'+w.rec.id,'movement')
        || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(w.rec.id)) {
      if (w?._offAreaLogicalLease) w._offAreaLogicalLease=null;
      return false;
    }
    // Special feature-owned actors retain their native simulation while unseen.
    if (w.currentScheduleTarget?.overrideOwner && w.currentScheduleTarget.overrideOwner!=='weekend-cliques') {
      w._offAreaLogicalLease=null; return false;
    }
    const area=deps.getCurrentArea?.(), now=deps.now?.()??performance.now();
    const day=window.CalendarSystem?.getRawDay?.(), hour=Math.floor(window.CalendarSystem?.getHour?.());
    const emergency=!!window.WaterSystem?.isTownFloodEmergency?.()||(window.TothalBlizzard?.currentState?.()?.storm||0)>.01;
    const lease=w._offAreaLogicalLease; // Renew twice a second; map, time and weather changes invalidate immediately.
    if (lease && lease.area===area && lease.day===day && lease.hour===hour && lease.emergency===emergency && now<lease.until) {
      if (lease.fallback) return false;
      logicalStats.skippedMovement++; return true;
    }
    const renew=fallback=>{w._offAreaLogicalLease={area,day,hour,emergency,until:now+500,fallback};};
    const target=deps.resolveLogicalTarget?.(w.rec);
    logicalStats.decisions++;
    if (!target) {
      w.currentScheduleTarget=null;
      window.FurnitureTableSystem?.setSeatTarget?.(w.rec.id,null);
      renew(false); logicalStats.skippedMovement++; return true;
    }
    if ((target.overrideOwner && target.overrideOwner!=='weekend-cliques') || target.visitorArrival || target.visitorDeparture
        || (isShelter(target) && !target.logicalShelter) || typeof target.area!=='string' || !target.area || !Number.isFinite(target.c) || !Number.isFinite(target.r)) {
      renew(true); logicalStats.fallback++; return false;
    }
    const targetArea=target.area;
    let landing=target;
    if (observed(targetArea)) {
      // The source is unobserved, but the arrival is visible. Use the real door
      // instead of appearing instantly at the final chair or workstation.
      landing=arrivalDoor(w.area,targetArea,w,target);
      if (!Number.isFinite(landing?.c)||!Number.isFinite(landing?.r)) {renew(true);logicalStats.fallback++;return false;}
    }
    const prior=w.currentScheduleTarget;
    const changed=!lease||lease.fallback||lease.area!==area||w.area!==targetArea||!prior||prior.c!==target.c||prior.r!==target.r
      ||prior.pose!==target.pose||prior.stationId!==target.stationId||prior.activity!==target.activity;
    if (changed) {
      if (!deps.relocateLogical?.(w,target,landing)) { renew(true);logicalStats.fallback++;return false; }
      logicalStats.relocated++;
    } else w.currentScheduleTarget=target;
    renew(false);
    logicalStats.skippedMovement++;
    return true;
  }

  // One shared schedule boundary for all known player areas, not a timer/lease per dormant walker.
  // Keep the existing roster for quest/social owners; never run its dormant locomotion.
  let dormant = new WeakSet(); // Rebuilt only at a schedule boundary or roster/area change.
  let batchObservation = null; // Guest area transitions invalidate dormant placement just like host transitions.
  let batchArea = null, batchMinute = null, batchDay = null, batchCount = -1;
  let batchEmergency = null, batchRevision = null, batchReady = false;
  let batchLockRevision = null, batchSpouse = null, batchDirty = true; // Shared ownership invalidation, not one lock scan per dormant walker.
  const batchStats = { batches: 0, decisions: 0, parked: 0, coveredPlacements: 0, spousePlacements: 0, arrivals: 0, fallbacks: 0, skippedTicks: 0 };
  // Off-map NPCs are schedule records, not social actors. Relationships are
  // earned only through actual observed encounters; elapsed time never grants
  // an unseen conversation, friendship, rapport or participation reward.
  function resetBatch() {
    homePlaced = new WeakSet();
    lightweight = new WeakMap(); // World reload discards stale nearby/distant commitments.
    dormant = new WeakSet(); batchObservation = null; batchArea = null; batchCount = -1; batchReady = false; batchDirty = true;
  }
  // Spouses keep native movement, so the batch below never relocates them. Walkers
  // are built before the save's clock and marriages are restored, though, so
  // without one placement a spouse starts every session wherever an unmarried
  // villager would be at the default hour, and has to walk home across town.
  let homePlaced = new WeakSet(); // Spouse walkers already considered; married mid-session, they simply walk.
  const PLACED_OWNERS = new Set(['romance', 'farm-plots']); // Home life and ordinary fieldwork; events and escorts manage their own arrivals.
  function placeSpouseOnce(w, covered) {
    const id = w?.rec?.id;
    if (!id || homePlaced.has(w)) return false;
    const other = window.FarmAccess?.otherHouseholdNpc?.(id);
    if (window.RomanceSystem?.getSpouse?.()?.npcId !== id && !(other && !other.child)) return false;
    homePlaced.add(w);
    if (remotePlayers().some(p => !window.ActorRegistry?.isLocalPlayer?.(p))) return false; // Never jump in front of anyone who is already playing.
    if (w.pause === Infinity || deps.isDialogueOrCutsceneWalker?.(w) || window.CharacterActionLocks?.isLocked?.('npc:'+id,'movement')) return false;
    const target = deps.resolveLogicalTarget?.(w.rec);
    if (!target || (target.overrideOwner && !PLACED_OWNERS.has(target.overrideOwner)) || typeof target.area !== 'string'
        || !Number.isFinite(target.c) || !Number.isFinite(target.r)) return false;
    const area = deps.normalizeArea?.(target.area) || target.area;
    // Hidden by a loader, by the session's first pass, or by nobody being in either scene; otherwise they walk.
    if (!covered && batchArea !== null && (isSceneObserved(w.area) || isSceneObserved(area))) return false;
    if (!deps.relocateLogical?.(w,target,target,{deferLoad:area !== 'farm' && area !== 'interior'})) return false; // The farm and its homes are always built.
    batchStats.spousePlacements++;
    return true;
  }
  function canParkRecord(rec) {
    return batchActive() && !window.DevTestingSwitchbox?.flags?.noNpcBehavior && !!rec?.id && !rec.dead && !rec.deceased && !!(rec.scheduleHooks || rec.agenda?.length)
      && !rec.scheduleHooks?.__porakanekiCampRuntime && !rec.visitorPresence
      && !window.NamedAnimalNpc?.creatureKindForProfile?.(null, { npcRecord: rec })
      && !window.NpcScheduling?.hasPresenceSchedule?.(rec)
      && window.RomanceSystem?.getSpouse?.()?.npcId !== rec.id;
  }
  function ordinary(w) {
    if (!canParkRecord(w?.rec)
        || w._doorstepVisitor || w.rec.visitorPresence || w.animalDef || w._familyBabyFollowing || w._residentBabyCarried || w._npcCliffClimb
        || w.pause === Infinity || w.combatTutorialSuspended || w._wildlifeThreatUntil > (deps.now?.() ?? performance.now())
        || deps.isDialogueOrCutsceneWalker?.(w)
        || window.CharacterActionLocks?.isLocked?.('npc:'+w.rec.id,'movement')
        || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(w.rec.id)) return false;
    return !w.currentScheduleTarget?.overrideOwner || w.currentScheduleTarget.overrideOwner === 'weekend-cliques';
  }
  function isShelter(target) { return !!(target?.floodShelter || target?.tothalBlizzardShelter); }
  function supportedTarget(target) {
    return target && (!target.overrideOwner || target.overrideOwner === 'weekend-cliques')
      && !target.visitorArrival && !target.visitorDeparture && (!isShelter(target) || target.logicalShelter === true)
      && typeof target.area === 'string' && !!target.area && Number.isFinite(target.c) && Number.isFinite(target.r);
  }
  function batchActive() {
    return logicalEnabled && !enabled && !unknownObservation();
  }
  function canPark(w) {
    return ordinary(w) && (!w.currentScheduleTarget || supportedTarget(w.currentScheduleTarget));
  }
  function noteDeparture(w) {
    if (!canPark(w) || observed(w.area)) return;
    dormant.add(w); batchDirty = true;
  }
  function reconcileBatch(walkers, { covered = false, ready = true } = {}) {
    if (!batchActive() || !Array.isArray(walkers) || window.DevTestingSwitchbox?.flags?.noNpcBehavior) {
      if (batchArea !== null || batchReady) resetBatch();
      return false; // Unknown guest locations and the explicit legacy A/B path keep native behavior.
    }
    const area = deps.getCurrentArea?.();
    if (batchArea !== area || batchDirty) refreshTownMap(); // Rebuild town membership at scene or graph boundaries, never per frame.
    const minute = Math.round((window.CalendarSystem?.getHour?.() || 0) * 60);
    const day = window.CalendarSystem?.getRawDay?.();
    const emergency = (window.WaterSystem?.isTownFloodEmergency?.() ? 1 : 0)
      | ((window.TothalBlizzard?.currentState?.()?.storm || 0) > .01 ? 2 : 0); // Independent shelter invalidation even when both emergencies overlap.
    const revision = window.NpcScheduling?.getTargetRevision?.();
    const lockRevision = window.CharacterActionLocks?.getRevision?.();
    const spouse = window.RomanceSystem?.getSpouse?.()?.npcId;
    const observation = observationKey();
    const entering = batchArea !== area;
    const enteringMap = !sameSimulationMap(batchArea, area); // Doorways within town are scene changes, not a new simulation map.
    const newlyReady = ready && !batchReady;
    if (!ready) { batchReady = false; return true; } // Destination geometry must exist before placing actors.
    if (!batchDirty && !entering && batchObservation === observation && !newlyReady && batchMinute === minute && batchDay === day && batchCount === walkers.length
        && batchEmergency === emergency && batchRevision === revision && batchLockRevision === lockRevision && batchSpouse === spouse) return true;
    const oldDormant = dormant;
    const nextDormant = new WeakSet();
    batchStats.batches++;
    for (const w of walkers) {
      if (typeof w?.area !== 'string' || !w.area) continue;
      try { if (placeSpouseOnce(w, covered)) continue; } catch (error) { deps.reportError?.(w,error); }
      const wasDormant = oldDormant.has(w);
      const unseen = !observed(w.area);
      const coveredEntry = covered && ((enteringMap && (unseen || wasDormant || batchArea !== null))
        || (newlyReady && (unseen || wasDormant)));
      if (!unseen && !coveredEntry) continue;
      // Ownership checks and target resolution share the per-actor error boundary.
      try {
      if (!ordinary(w)) continue;
      const target = deps.resolveLogicalTarget?.(w.rec);
      batchStats.decisions++;
      if (!target) {
        if (unseen) { nextDormant.add(w); w.currentScheduleTarget = null; window.FurnitureTableSystem?.setSeatTarget?.(w.rec.id,null); }
        continue;
      }
      if (!supportedTarget(target)) { batchStats.fallbacks++; continue; }
      const destination = deps.normalizeArea?.(target.area) || target.area;
      const prior = w.currentScheduleTarget;
      if (observed(destination)) {
        if (coveredEntry && sameSimulationMap(destination, area)) {
          if (deps.relocateLogical?.(w,target,target,{deferLoad:true})) batchStats.coveredPlacements++;
          else batchStats.fallbacks++;
        } else if (unseen) {
          const landing = arrivalDoor(w.area, destination,w,target);
          if (Number.isFinite(landing?.c) && Number.isFinite(landing?.r)
              && deps.relocateLogical?.(w,target,landing,{deferLoad:true})) batchStats.arrivals++;
          else { nextDormant.add(w); batchStats.fallbacks++; } // No route: stay dormant instead of running unseen pathfinding or visibly teleporting.
        }
        continue;
      }
      if (!unseen && !coveredEntry) continue;
      // A logical record may move between areas without loading either scene or walking a route.
      const changed = w.area !== destination || !prior || prior.c !== target.c || prior.r !== target.r
        || prior.pose !== target.pose || prior.stationId !== target.stationId || prior.activity !== target.activity;
      if (changed && !deps.relocateLogical?.(w,target,target,{deferLoad:true})) { batchStats.fallbacks++; if (!observed(w.area)) nextDormant.add(w); continue; }
      w.currentScheduleTarget = target;
      w._offAreaCoarseDt = 0;
      w._offAreaLogicalLease = null;
      nextDormant.add(w);
      batchStats.parked++;
      } catch (error) {
        batchStats.fallbacks++;
        if (w.area !== area) nextDormant.add(w);
        deps.reportError?.(w,error); // One broken schedule, route or placement must not abort an entire transition.
      }
    }
    dormant = nextDormant;
    batchArea = area; batchObservation = observation; batchMinute = minute; batchDay = day; batchCount = walkers.length;
    batchEmergency = emergency; batchRevision = revision; batchLockRevision = lockRevision; batchSpouse = spouse; batchReady = true; batchDirty = false;
    return true;
  }
  function skipDormant(w) {
    // Recheck only cheap explicit ownership flags between shared boundaries.
    if (!dormant.has(w) || (batchReady && observed(w.area))) return false;
    if (w.rec?.dead || w.rec?.deceased || w.rec?.visitorPresence || w._doorstepVisitor || w.pause === Infinity
        || w._familyBabyFollowing || w._residentBabyCarried || w._npcCliffClimb || w.combatTutorialSuspended
        || (w.currentScheduleTarget && !supportedTarget(w.currentScheduleTarget))
        || (w._wildlifeThreatUntil && w._wildlifeThreatUntil > (deps.now?.() ?? performance.now())) || deps.isDialogueOrCutsceneWalker?.(w)
        || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(w.rec.id)) {
      dormant.delete(w); batchDirty = true; // Re-evaluate after a transient owner wakes this walker.
      return false;
    }
    batchStats.skippedTicks++;
    return true;
  }

  window.OffAreaNpcTick = {
    init, step, eligible, sameSimulationMap, isMapObserved: observed, isSceneObserved, isFullDetail, lightweightStep, logicalStep, reconcileBatch, skipDormant, canPark, canParkRecord, noteDeparture,
    isLogicallyParked: w => !!w && !observed(w.area) && (dormant.has(w) || (!!w._offAreaLogicalLease && !w._offAreaLogicalLease.fallback)),
    invalidateBatch() { batchDirty = true; },
    setLogicalEnabled(on) { logicalEnabled=!!on; return logicalEnabled; },
    setEnabled(on) { enabled = !!on; return enabled; },
    isEnabled: () => enabled,
    getDebug: () => ({ enabled, ...stats, logicalEnabled, ...logicalStats, lightweight: { ...lightStats, nearRadius: FAR_EXIT_TILES, farRadius: FAR_ENTER_TILES }, lazyBatch: { ...batchStats, area: batchArea, minute: batchMinute, socialEncounters:0 } }),
  };
})();
