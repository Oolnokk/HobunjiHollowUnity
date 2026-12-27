(() => {
  'use strict';

  // Wilderness simulation LOD.
  //
  // Bandits intentionally reuse game.js's generic hostileObjects loop. That
  // is convenient for combat/death/loot, but it also means every idle gang
  // member in the current wilderness zone pays the full per-frame hostile
  // update cost (resource tick, distance checks, wander AI, avatar rotation,
  // weapon pose and animation) even when the player is nowhere near its camp.
  //
  // Keep that shared combat pipeline untouched. BanditCamps already receives
  // the shared hostileObjects/player/current-area dependencies through init(),
  // so this small adapter temporarily moves only FAR + COMPLETELY IDLE bandits
  // into a dormant state without rewriting their world area. The hostile
  // roster explicitly excludes the sleeping flag. They wake well before their normal 6-8 tile aggro radius.
  // Anything state-sensitive (combat, returning home, hit reactions, prone,
  // active attacks) is never put to sleep.

  const BANDIT_WAKE_RADIUS_TILES = 14; // Used to wake sleeping bandits before the player can reach normal aggro range.
  const BANDIT_SLEEP_RADIUS_TILES = 18; // Used as a hysteresis gap so bandits do not flap awake/asleep near one threshold.
  const BANDIT_LOD_CHECK_INTERVAL_S = 0.25; // Used to keep the distance-management pass cheap while still waking four times per second.

  let deps = null; // Captures BanditCamps' already-existing shared game dependencies without adding another game.js injection point.
  const lodAccumByArea = new Map(); // Per-area cadence: a remote-area tick (js/remote-area-tick.js) and the local pass must not starve each other.
  let sleepTransitions = 0; // Used by the mobile-accessible snapshot diagnostics to verify that LOD is actually engaging.
  let wakeTransitions = 0; // Used by the mobile-accessible snapshot diagnostics to verify that sleepers wake again.

  const banditCamps = window.BanditCamps; // Public camp namespace patched narrowly at its existing init/update seam.
  if (!banditCamps || typeof banditCamps.init !== 'function' || typeof banditCamps.updateCampBanners !== 'function') {
    console.warn('[wilderness-lod] BanditCamps unavailable; distant-bandit sleeping disabled.');
    return;
  }

  const originalInit = banditCamps.init.bind(banditCamps); // Preserves BanditCamps' original dependency initialization behavior.
  const originalUpdateCampBanners = banditCamps.updateCampBanners.bind(banditCamps); // Preserves the existing camp-banner update after the LOD pre-pass.

  function actualAreaId(c) {
    return c?.areaId || null;
  }

  function distanceTilesToPlayer(c) {
    if (!deps?.TILE) return Infinity;
    // Nearest of ALL players in the bandit's area, so a camp beside a guest stays awake on the host.
    const reg = window.ActorRegistry;
    if (reg && reg.playerCount() > 0) return reg.distanceToNearestPlayer(c.x, c.y, { areaId: actualAreaId(c) }) / deps.TILE;
    if (!deps.player) return Infinity;
    return Math.hypot(c.x - deps.player.x, c.y - deps.player.y) / deps.TILE;
  }

  function isSleeping(c) {
    return !!c?._wildernessLodSleeping;
  }

  function canSleepBandit(c) {
    if (!c?.isBandit || c.health <= 0 || c.isTribeHunter || c.isPorakanekiHunter) return false; // Tribe hunters use the separate camp LOD controller.
    // Restrict sleeping to the genuinely quiescent state. A bandit that is
    // chasing, retreating, returning home, staggered, knocked down, guarding,
    // lunging, swinging, or still settling its weapon pose keeps the normal
    // full-rate hostile update until that state has resolved naturally.
    if (c._hookCaptured||c._hookFlight||c._battleTrapHeld) return false; // Tactics retain the actor's area/ownership; visual LOD remains independent.
    if (c.state !== 'idle' || c._banditTentExit || c.targetPlayer || c.targetCreature) return false; // Finish the short one-way doorway walk before sleeping.
    if (c.prone || (c.knockbackT || 0) > 0 || (c.retreatT || 0) > 0) return false;
    if (c._banditAction || c._banditLunging || c.telegraphState) return false;
    if (performance.now() < (c._banditToolSettleUntil || 0)) return false;
    return true;
  }

  function setBanditVisuals(c, visible) {
    // Lets the render-time matrix walk pass over a dormant rig (js/hidden-static-matrix-skip.js). A new record per sleep, so one last walk follows any move.
    for (const root of [c.avatarRef?.group, c.groundShadow, c._banditToolHolder, c._banditRangedToolHolder]) {
      if (root?.userData) root.userData.dormantActor = visible ? null : { walked: false };
    }
    if (c.avatarRef?.group) c.avatarRef.group.visible = visible;
    if (c.groundShadow) c.groundShadow.visible = visible;
    if (c._banditToolHolder) c._banditToolHolder.visible = visible;
    if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = visible && !!c._rangedMode;
    // A sleeper is only eligible from true idle, so an active trail should
    // never normally exist here. Hiding a stale one defensively avoids a
    // detached effect hanging at a camp while its owner is asleep.
    if (!visible && c._banditTrailMesh) c._banditTrailMesh.visible = false;
  }

  function releaseBanditReservations(c) {
    // Attack-slot / queue-ring arrays are module-owned, but their public
    // getters intentionally expose the live arrays for the combat diagnostics.
    // An idle sleeper must not keep reserving a melee slot while absent from
    // simulation, so remove any stale reservation before it goes dormant.
    for (const list of [window.BanditCombat?.attackSlots, window.BanditCombat?.queueRings]) {
      if (!Array.isArray(list)) continue;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i]?.bandit === c) list.splice(i, 1);
      }
    }
  }

  function sleepBandit(c) {
    if (isSleeping(c)) return;
    c._wildernessLodSleeping = true;
    c.vx = 0;
    c.vy = 0;
    releaseBanditReservations(c);
    setBanditVisuals(c, false);
    sleepTransitions++;
  }

  function wakeBandit(c) {
    if (!isSleeping(c)) return;
    c._wildernessLodSleeping = false;
    c._wildlifeVisualLodHidden = false; // Shown here; js/wildlife-visual-lod.js re-applies its far-bandit hide on the next hostile tick.
    setBanditVisuals(c, true);
    wakeTransitions++;
  }

  function updateBanditLod(dt) {
    if (!deps?.hostileObjects || !deps?.getCurrentArea) return;
    const areaKey = deps.getCurrentArea(); // The scoped area during a remote-area tick.
    const accum = (lodAccumByArea.get(areaKey) ?? BANDIT_LOD_CHECK_INTERVAL_S) + Math.max(0, Number(dt) || 0); // First pass per area runs immediately.
    if (accum < BANDIT_LOD_CHECK_INTERVAL_S) { lodAccumByArea.set(areaKey, accum); return; }
    lodAccumByArea.set(areaKey, 0);

    const currentArea = deps.getCurrentArea();
    if (window.HarlyaoNightMarch?.suppressesExterior?.(currentArea)) return; // Never wake ordinary sleeping bandits during the march.
    for (const c of deps.hostileObjects) {
      if (!c?.isBandit || c.health <= 0 || c.isTribeHunter || c.isPorakanekiHunter || c.isHarlyaoArmyMember) continue; // No competing tribal area/visibility transitions.
      const areaId = actualAreaId(c);

      // A bandit from some other cached zone is already excluded by
      // updateHostiles' normal area check. Do not rewrite its visibility;
      // its whole scene is inactive anyway, and this avoids fighting zone
      // teardown/re-entry ownership.
      if (areaId !== currentArea) continue;

      const distTiles = distanceTilesToPlayer(c);
      // Same two-threshold hysteresis math as wildlife-visual-lod.js's
      // hide/show check and game.js's NPC walker distance LOD, now shared via
      // js/entity-distance-lod.js instead of three independently-maintained
      // copies. isFar(true, ...) reproduces the old "distTiles <= WAKE"
      // wake check; isFar(false, ...) reproduces the old "distTiles >= SLEEP"
      // sleep check.
      if (isSleeping(c)) {
        if (!canSleepBandit(c) || !window.EntityDistanceLod.isFar(true, distTiles, BANDIT_WAKE_RADIUS_TILES, BANDIT_SLEEP_RADIUS_TILES)) wakeBandit(c);
        continue;
      }
      if (canSleepBandit(c) && window.EntityDistanceLod.isFar(false, distTiles, BANDIT_WAKE_RADIUS_TILES, BANDIT_SLEEP_RADIUS_TILES)) sleepBandit(c);
    }
  }

  banditCamps.init = function wildernessLodBanditCampsInit(injectedDeps) {
    deps = injectedDeps;
    const result = originalInit(injectedDeps);
    window.__farmLog?.(`[wilderness-lod] distant idle bandits sleep beyond ${BANDIT_SLEEP_RADIUS_TILES} tiles and wake within ${BANDIT_WAKE_RADIUS_TILES} tiles.`, 'info');
    return result;
  };

  banditCamps.updateCampBanners = function wildernessLodBanditCampUpdate(dt) {
    // game.js calls updateCampBanners immediately before updateHostiles, so
    // this is a clean pre-pass: sleepers have their explicit dormant flag in
    // place before the expensive shared hostile loop reaches them.
    updateBanditLod(dt);
    return originalUpdateCampBanners(dt);
  };

  function snapshot() {
    let total = 0;
    let sleeping = 0;
    let tribalHunters = 0; // Reports tribe-owned humanoids separately from regular bandits and wildlife in the mobile snapshot.
    let totalWildlife = 0; // Reports non-bandit wildlife retained in the logical simulation.
    let dataOnlyWildlife = 0; // Counts logical actors whose native visual rig has actually been disposed.
    let visuallySleepingWildlife = 0; // Reports wildlife currently omitted from rendering/visual-rig work by game.js.
    if (deps?.hostileObjects) {
      for (const c of deps.hostileObjects) {
        if (!c || c.health <= 0) continue;
        if (c.isTribeHunter || c.isPorakanekiHunter) { tribalHunters++; continue; } // Tribe LOD belongs to the camp planner, not the generic bandit/wildlife totals.
        if (c.isBandit) {
          total++;
          if (isSleeping(c)) sleeping++;
        } else {
          totalWildlife++;
          if (c._wildlifeVisualsReleased) dataOnlyWildlife++;
          if (c._wildlifeVisualLodHidden) visuallySleepingWildlife++;
        }
      }
    }
    return {
      totalBandits: total,
      sleepingBandits: sleeping,
      activeBandits: total - sleeping,
      tribalHunters, // Mobile verification that tribe entities are excluded from both generic sleeping and wildlife accounting.
      totalWildlife,
      dataOnlyWildlife,
      wildlifeStreaming: window.WildlifeVisualLod?.snapshot?.() || null,      visuallySleepingWildlife,
      visuallyActiveWildlife: totalWildlife - visuallySleepingWildlife,
      sleepTransitions,
      wakeTransitions,
      wakeRadiusTiles: BANDIT_WAKE_RADIUS_TILES,
      sleepRadiusTiles: BANDIT_SLEEP_RADIUS_TILES,
      checkIntervalSeconds: BANDIT_LOD_CHECK_INTERVAL_S,
    };
  }

  // tick: only the sleep/wake pass for the CURRENT (possibly scoped) area, without the camp-banner UI or the other
  // updateCampBanners wrappers (Harlyao march, Porakaneki clutter), which are local-player/local-scene concerns.
  window.WildernessSimulationLOD = { snapshot, tick: updateBanditLod };
  window.__wildernessLodDebug = snapshot;
})();
