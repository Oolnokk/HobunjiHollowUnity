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

  function init(nextDeps) { deps = nextDeps || {}; resetBatch(); }

  // True only for walkers nobody can see AND that need no per-frame control from another system.
  function eligible(w) {
    const area = w.area, current = deps.getCurrentArea?.();
    if (typeof area !== 'string' || !area || area === current) return false;
    if (window.ActorRegistry?.playerCount() > 1 && window.ActorRegistry.isAnyPlayerInArea(area)) return false; // Another player is there: not off-area for them.
    if (w.animalDef || w._familyBabyFollowing || w._npcCliffClimb || w.pause === Infinity) return false;
    if (w._wildlifeThreatUntil > (deps.now ? deps.now() : performance.now())) return false;
    if (deps.isDialogueOrCutsceneWalker?.(w)) return false;
    return true;
  }

  // Returns the dt to pass to walker.update this frame, or null to skip the update entirely.
  function step(w, dt) {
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
  function observed(area) {
    return area===deps.getCurrentArea?.() || (window.ActorRegistry?.playerCount?.()>1 && window.ActorRegistry.isAnyPlayerInArea?.(area));
  }
  function arrivalDoor(from, destination) {
    const visited=new Set();
    while (from!==destination && !visited.has(from) && visited.size<32) {
      visited.add(from);
      const link=window.NpcPathfinding?.findNpcAreaLink?.(from,destination,{warmBuildings:false});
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
        || target.floodShelter || target.tothalBlizzardShelter || typeof target.area!=='string' || !target.area || !Number.isFinite(target.c) || !Number.isFinite(target.r)) {
      renew(true); logicalStats.fallback++; return false;
    }
    const targetArea=target.area;
    let landing=target;
    if (observed(targetArea)) {
      // The source is unobserved, but the arrival is visible. Use the real door
      // instead of appearing instantly at the final chair or workstation.
      landing=arrivalDoor(w.area,targetArea);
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

  // Single-player: one shared schedule boundary, not a timer/lease per dormant walker.
  // Keep the existing roster for quest/social owners; never run its dormant locomotion.
  let dormant = new WeakSet(); // Rebuilt only at a schedule boundary or roster/area change.
  let batchArea = null, batchMinute = null, batchDay = null, batchCount = -1;
  let batchEmergency = null, batchRevision = null, batchReady = false;
  let batchLockRevision = null, batchSpouse = null, batchDirty = true; // Shared ownership invalidation, not one lock scan per dormant walker.
  const batchStats = { batches: 0, decisions: 0, parked: 0, coveredPlacements: 0, arrivals: 0, fallbacks: 0, skippedTicks: 0 };
  // Logical social co-presence: two eligible neighbors actually spend at
  // least 10 consecutive game minutes together. No pathfinding, no visual
  // work and no catch-up award for a time skip or world/area transition.
  const logicalEncounters = new Map();
  let lastSocialMinute = null;
  function updateLogicalEncounters(walkers, parked, area, minute) {
    const absolute = window.CalendarSystem?.getAbsoluteGameHour?.();
    if (!Number.isFinite(absolute)) return;
    const now = Math.floor(absolute*60);
    if (lastSocialMinute === now) return;
    const delta = lastSocialMinute == null ? 0 : now-lastSocialMinute;
    lastSocialMinute = now;
    if (delta !== 1) logicalEncounters.clear();
    const groups = new Map();
    for (const w of walkers) {
      const t = w.currentScheduleTarget;
      if (!parked.has(w) || w.area === area || !t || t.area !== w.area || !ordinary(w)
        || t.obligation === 'duty' || t.obligation === 'critical' || t.interruptibility === 0
        || t.pose === 'lie' || /sleep|nap|working/i.test(t.activity || '')
        || !(t.pose === 'sit' || t.obligation === 'leisure' || /chat|visit|play|with friends/i.test(t.activity || ''))) continue;
      if (!groups.has(w.area)) groups.set(w.area,[]);
      groups.get(w.area).push(w);
    }
    const present = new Set();
    for (const group of groups.values()) {
      for (let i=0;i<group.length;i++) for(let j=i+1;j<group.length;j++) {
        const a=group[i],b=group[j], ta=a.currentScheduleTarget,tb=b.currentScheduleTarget;
        if (Math.hypot(ta.c-tb.c,ta.r-tb.r)>3) continue;
        const relationship = window.NpcActivityPlanner?.relationshipBonus?.(a.rec,b.rec.id) ?? 0;
        const reverse = window.NpcActivityPlanner?.relationshipBonus?.(b.rec,a.rec.id) ?? 0;
        if (relationship<0 || reverse<0 || (relationship+reverse<=0 && !(ta.tableId && ta.tableId===tb.tableId))) continue;
        const key=JSON.stringify([a.rec.id,b.rec.id].sort());
        present.add(key);
        let record=logicalEncounters.get(key);
        if (!record) {record={since:now,awarded:false}; logicalEncounters.set(key,record);}
        if (!record.awarded && now-record.since>=10) {
          window.NpcActivityPlanner?.recordEncounter?.(a.rec.id,b.rec.id);
          record.awarded=true;
        }
      }
    }
    for (const key of logicalEncounters.keys()) if (!present.has(key)) logicalEncounters.delete(key);
  }
  function resetBatch() {
    logicalEncounters.clear(); lastSocialMinute=null;
    dormant = new WeakSet(); batchArea = null; batchCount = -1; batchReady = false; batchDirty = true;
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
        || w._doorstepVisitor || w.rec.visitorPresence || w.animalDef || w._familyBabyFollowing || w._npcCliffClimb
        || w.pause === Infinity || w.combatTutorialSuspended || w._wildlifeThreatUntil > (deps.now?.() ?? performance.now())
        || deps.isDialogueOrCutsceneWalker?.(w)
        || window.CharacterActionLocks?.isLocked?.('npc:'+w.rec.id,'movement')
        || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(w.rec.id)) return false;
    return !w.currentScheduleTarget?.overrideOwner || w.currentScheduleTarget.overrideOwner === 'weekend-cliques';
  }
  function supportedTarget(target) {
    return target && (!target.overrideOwner || target.overrideOwner === 'weekend-cliques')
      && !target.visitorArrival && !target.visitorDeparture && !target.floodShelter && !target.tothalBlizzardShelter
      && typeof target.area === 'string' && !!target.area && Number.isFinite(target.c) && Number.isFinite(target.r);
  }
  function batchActive() {
    return logicalEnabled && !enabled && (window.ActorRegistry?.playerCount?.() || 1) <= 1;
  }
  function canPark(w) {
    return ordinary(w) && (!w.currentScheduleTarget || supportedTarget(w.currentScheduleTarget));
  }
  function noteDeparture(w) {
    if (!canPark(w) || w.area === deps.getCurrentArea?.()) return;
    dormant.add(w); batchDirty = true;
  }
  function reconcileBatch(walkers, { covered = false, ready = true } = {}) {
    if (!batchActive() || !Array.isArray(walkers) || window.DevTestingSwitchbox?.flags?.noNpcBehavior) {
      if (batchArea !== null || batchReady) resetBatch();
      return false; // Co-op and the explicit legacy A/B path keep their existing behavior.
    }
    const area = deps.getCurrentArea?.();
    const minute = Math.round((window.CalendarSystem?.getHour?.() || 0) * 60);
    const day = window.CalendarSystem?.getRawDay?.();
    const emergency = (window.WaterSystem?.isTownFloodEmergency?.() ? 1 : 0)
      | ((window.TothalBlizzard?.currentState?.()?.storm || 0) > .01 ? 2 : 0); // Independent shelter invalidation even when both emergencies overlap.
    const revision = window.NpcScheduling?.getTargetRevision?.();
    const lockRevision = window.CharacterActionLocks?.getRevision?.();
    const spouse = window.RomanceSystem?.getSpouse?.()?.npcId;
    const entering = batchArea !== area;
    const newlyReady = ready && !batchReady;
    if (!ready) { batchReady = false; return true; } // Destination geometry must exist before placing actors.
    if (!batchDirty && !entering && !newlyReady && batchMinute === minute && batchDay === day && batchCount === walkers.length
        && batchEmergency === emergency && batchRevision === revision && batchLockRevision === lockRevision && batchSpouse === spouse) return true;
    const oldDormant = dormant;
    const nextDormant = new WeakSet();
    batchStats.batches++;
    for (const w of walkers) {
      if (typeof w?.area !== 'string' || !w.area) continue;
      const wasDormant = oldDormant.has(w);
      const unseen = w.area !== area;
      const coveredEntry = covered && ((entering && (unseen || wasDormant || batchArea !== null))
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
      if (destination === area) {
        if (coveredEntry) {
          if (deps.relocateLogical?.(w,target,target,{deferLoad:true})) batchStats.coveredPlacements++;
          else batchStats.fallbacks++;
        } else if (unseen) {
          const landing = arrivalDoor(w.area, destination);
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
      if (changed && !deps.relocateLogical?.(w,target,target,{deferLoad:true})) { batchStats.fallbacks++; if (w.area !== area) nextDormant.add(w); continue; }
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
    updateLogicalEncounters(walkers,nextDormant,area,minute);
    dormant = nextDormant;
    batchArea = area; batchMinute = minute; batchDay = day; batchCount = walkers.length;
    batchEmergency = emergency; batchRevision = revision; batchLockRevision = lockRevision; batchSpouse = spouse; batchReady = true; batchDirty = false;
    return true;
  }
  function skipDormant(w) {
    // Recheck only cheap explicit ownership flags between shared boundaries.
    if (!dormant.has(w) || (batchReady && w.area === deps.getCurrentArea?.())) return false;
    if (w.rec?.dead || w.rec?.deceased || w.rec?.visitorPresence || w._doorstepVisitor || w.pause === Infinity
        || w._familyBabyFollowing || w._npcCliffClimb || w.combatTutorialSuspended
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
    init, step, eligible, logicalStep, reconcileBatch, skipDormant, canPark, canParkRecord, noteDeparture,
    isLogicallyParked: w => !!w && !observed(w.area) && (dormant.has(w) || (!!w._offAreaLogicalLease && !w._offAreaLogicalLease.fallback)),
    invalidateBatch() { batchDirty = true; },
    setLogicalEnabled(on) { logicalEnabled=!!on; return logicalEnabled; },
    setEnabled(on) { enabled = !!on; return enabled; },
    isEnabled: () => enabled,
    getDebug: () => ({ enabled, ...stats, logicalEnabled, ...logicalStats, lazyBatch: { ...batchStats, area: batchArea, minute: batchMinute, socialEncounters:logicalEncounters.size } }),
  };
})();
