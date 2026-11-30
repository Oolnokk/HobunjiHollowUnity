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

  function init(nextDeps) { deps = nextDeps || {}; }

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

  window.OffAreaNpcTick = {
    init, step, eligible, logicalStep,
    setLogicalEnabled(on) { logicalEnabled=!!on; return logicalEnabled; },
    setEnabled(on) { enabled = !!on; return enabled; },
    isEnabled: () => enabled,
    getDebug: () => ({ enabled, ...stats, logicalEnabled, ...logicalStats }),
  };
})();
