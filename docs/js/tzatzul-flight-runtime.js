// Cliff-roosted Tzatzul behavior. WildlifeSpawn supplies the existing update
// tick and population lifecycle; the shared perch system owns 3D elevation.
(() => {
  'use strict';
  if (window.TzatzulFlightRuntime) return;

  const ALLOWED_AREAS = new Set(['map_northern_cliffs', 'map_western_slope']); // Real cliff environments.
  const HUNT_RANGE_TILES = 12; // Local prey detection and body-first swoop range, not the entire hunting territory.
  const TERRITORY_TILES = 40; // Prey search stays within the home spire's territory.
  const SCOUT_RADIUS_TILES = 20; // Empty hunts sweep broad circuits instead of waiting on a perch.
  const NEST_STAY_HOURS = .5; // Successful deliveries keep the parent in its cave for thirty in-game minutes.
  const TALON_DROP_HEIGHT = 12; // World height above local terrain, resolved by the native cliff landing.
  const DROP_RECOVERY_SECONDS = 6; // Gives a survivor time to regain control and move after the fall.
  const FEED_SECONDS = 5; // Brief exposed feeding window after a successful kill.
  const REST_SECONDS = 5; // Initial roost warm-up and a fallback for dev worlds without a clock.
  const SPEED_TILES_PER_SECOND = 7; // Flight travel across world tiles.
  const TERRAIN_CLEARANCE_WORLD = 1.3; // Exterior body clearance above real plateau tops.
  const TERRAIN_SAMPLE_TILES = .5; // Cache half-tile terrain height samples before each flight leg.
  const BODY_WIDTH_FRACTION = .30; // Damaging torso/core is narrower than the full articulated wing-span portrait.
  const BODY_HEIGHT_FRACTION = .34; // Half-height of the headfirst body box, based on the existing creature hitbox.
  const NOSE_LEAD_FRACTION = .33; // Moves the body toward the head/beak along its actual 3D flight direction.
  const captured = new Map(); // Actual captured players/creatures, preserving original actor objects and movement state.
  const spawnedThisDay = new Set(); // Prevents post-death immediate respawning.
  const actors = new Set(); // Only Tzatzul, not all hostile creatures, are animated each tick.
  const stats = { spawned: 0, flights: 0, swoops: 0, hits: 0, misses: 0, orbits: 0, readiedLegs: 0,
    retreats: 0, captures: 0, releases: 0, scouts: 0, nestStays: 0, fleeDrops: 0, nestEntries: 0, failedNestEntries: 0, lastCapture: null, last: null, lastBodyContact: null }; // Mobile-readable diagnostics, no live object references.
  let deps = null; // WildlifeSpawn injected authoritative gameplay world contract.
  let flightSerial = 0; // Unique ephemeral line-perch IDs for traveling birds.
  let nestExit = null; // Exterior landing point for the current escape, cleared once the player moves away.

  const n = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const tile = () => Math.max(1, n(deps?.TILE, 64));
  const surface = (x, y) => n(deps?.worldSurfaceY?.(x, y));
  const distance = (a, b) => Math.hypot(n(a.x) - n(b.x), n(a.y) - n(b.y));
  const playerNeedsTime = (bird, prey) => window.AttackReadiness?.shouldReady?.(bird, prey, deps?.player) === true; // Only opted-in attacks defer; other combat remains live.
  function clockHours() {
    const clock = deps?.calendar; // The authoritative saved calendar survives area changes and skipped time.
    return Number.isFinite(Number(clock?.day)) && Number.isFinite(Number(clock?.time01))
      ? (Number(clock.day) - 1 + Number(clock.time01)) * 24 : null;
  }
  function enterNest(bird) {
    const state = bird?._tzFlight; // A single exterior parent shelters in its existing authored cave.
    if (!state) return;
    window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
    state.phase = 'in-nest'; state.segment = null; state.target = null; state.elapsed = 0;
    const now = clockHours(); // The deadline uses in-game time, not real seconds.
    state.nestUntil = now === null ? null : now + NEST_STAY_HOURS;
    state.nestFallbackS = REST_SECONDS; // Standalone test worlds without a clock can still progress.
    bird.tzatzulInNest = true; bird._denHidden = true; bird.tzatzulFlightPose = 'perched';
    if (bird.avatarRef?.group) bird.avatarRef.group.visible = false;
    if (bird.groundShadow) bird.groundShadow.visible = false;
    stats.nestStays++; mark(bird, 'entered cave for 30 game minutes');
  }
  function leaveNest(bird) {
    const state = bird._tzFlight;
    bird.tzatzulInNest = false; bird._denHidden = false;
    if (bird.avatarRef?.group) bird.avatarRef.group.visible = !bird._wildlifeVisualLodHidden;
    if (bird.groundShadow) bird.groundShadow.visible = !bird._wildlifeVisualLodHidden;
    state.phase = 'perched'; state.elapsed = 0; state.rest = 0; state.nestUntil = null;
    bird.tzatzulFlightPose = 'perched';
    mark(bird, 'left nest to provision hatchlings');
  }
  function mark(bird, event) {
    stats.last = { time: Date.now(), event, bird: bird?._tzFlight?.identity?.id || null,
      area: bird?.areaId || null };
    window.__farmLog?.('[tzatzul] ' + event, 'wildlife');
  }
  function roosts(area) {
    // Existing mini-cliff caps are player-reachable; do not use them as nests.
    // The dedicated Spire owner adds physically separate bird-only point
    // perches without modifying player climb paths or walking surfaces.
    return window.TzatzulCliffSites?.ensure?.(area, {
      zoneScenes: deps?.zoneScenes, TILE: tile(),
    }) || [];
  }
  function init(injected) {
    deps = injected; // No second creature factory, map store, camera loop, or independent timers.
    lastArea = null;
    nestExit = null;
    for (const prey of [...captured.keys()]) releaseCaptive(prey, 'reset');
    actors.clear();
    spawnedThisDay.clear();
    return !!deps?.makeCreatureEntity;
  }
  function ensureZone(area) {
    if (!deps || !ALLOWED_AREAS.has(area) || deps.getCurrentArea?.() !== area) return 0;
    let count = 0;
    const available = roosts(area);
    const supports = new Map(available.map(r => [r.id, r])); // Retain the actual spire's caveMapId across scene streaming.
    for (const bird of actors) {
      if (bird.areaId !== area || !(bird.health > 0)) continue;
      const state = bird._tzFlight, roost = supports.get(state?.roostId);
      if (!roost) continue;
      const support = roost.support;
      const changed = state.roost !== support; // Only rebuilt scenes reset a resting bird's hunt clock.
      state.roost = support; bird.tzatzulNestMapId = roost.caveMapId; // Streamed spire always refreshes cave identity.
      if (changed && state.phase === 'orbit' && !bird.prone && !(bird.knockbackT > 0)) {
        state.roostUnavailable = false; returnHome(bird); continue; // Fresh streamed support takes priority over the no-perch combat orbit.
      }
      if (!bird.prone && !bird._knockbackLedgeFall && !bird._knockbackLedgeAir && !(bird.knockbackT > 0) && (state.phase === 'await-roost' || changed && state.phase === 'perched')) {
        if (state.phase === 'await-roost' && !bird.onPerch) { returnHome(bird); continue; } // Fly back after a real knock-off instead of teleporting to the high spire.
        if (window.PerchSupport?.attach?.(bird, support)) {
          state.phase = 'perched'; state.elapsed = 0; state.rest = REST_SECONDS;
          state.target = null; bird.tzatzulFlightPose = 'perched'; bird.tzatzulDivePitchRad = 0;
        }
      } // A regenerated roost can rescue a bird stranded by scene replacement.
    }
    for (const [slot, roost] of available.entries()) {
      if (spawnedThisDay.has(roost.id)) continue;
      const identity = window.TzatzulRegistration?.identityFor?.(area, slot);
      if (!identity) continue;
      const bird = deps.makeCreatureEntity('tzatzul', roost.support.x, roost.support.y, {
        homeX: roost.support.x, homeY: roost.support.y, state: 'idle',
        streamVisuals: true, wildlifeRole: 'predator', tzatzulRoostId: roost.id,
      });
      if (!bird || !window.PerchSupport?.attach?.(bird, roost.support)) continue;
      bird.tzatzulIdentity = identity; // Live wing renderer uses this exact stable per-map coloring.
      bird.tzatzulNestMapId = roost.caveMapId; // Only real authored spires grant player-abduction access.
      bird.tzatzulFlightPose = 'perched'; // Reuses TzatzulLiveVisuals; no duplicate renderer.
      bird._tzFlight = { identity, roostId: roost.id, roost: roost.support,
        phase: 'perched', elapsed: 0, rest: REST_SECONDS + slot, target: null,
        segment: null, struck: false, captive: null, scoutIndex: slot * 3,
        delivered: false, nestUntil: null, retreating: false, orbitDirection: slot % 2 ? -1 : 1,
        orbitLegs: 0, roostUnavailable: false, fallbackFoe: null,
         readyingReleaseArmed: false, readyingWarning: false, readyingActivity: null }; // Tracks whether the bird owes a visible post-interaction warning chord. // Persistent hunt/cave phases per parent. // Independent phase per animal.
      deps.hostileObjects.add(bird);
      actors.add(bird);
      spawnedThisDay.add(roost.id);
      stats.spawned++; count++;
      mark(bird, 'roosted on bird-only cliff spire ' + roost.id);
    }
    return count + spawnWanderingVeteran(area, available);
  }
  function spawnWanderingVeteran(area, available) {
    const key = 'wandering-tzatzul:' + area; // Independent of the nest population and daily den turnover.
    if (spawnedThisDay.has(key) || !window.VeteranWildlife || !deps.player) return 0;
    const random = deps.rnd || Math.random; // Use the wildlife seed stream already injected by the game.
    spawnedThisDay.add(key);
    const veteran = window.VeteranWildlife.roll(window.TownMine?.getTownValue?.() ?? 0, random);
    if (!veteran) return 0;
    const origin = available[0]?.support || deps.player; // Cliff geography seeds the first location only.
    const angle = veteran.seed / 4294967296 * Math.PI * 2; // Deterministic first scouting position.
    const point = scoutPosition(area, origin.x + Math.cos(angle) * tile() * 8, origin.y + Math.sin(angle) * tile() * 8);
    const identity = window.TzatzulRegistration?.identityFor?.(area, available.length);
    if (!identity) return 0;
    const bird = deps.makeCreatureEntity('tzatzul', point.x, point.y, {
      veteran, visualSizeClass: 'large', streamVisuals: true, wildlifeRole: 'predator',
    });
    if (!bird) return 0;
    bird.tzatzulIdentity = { ...identity, id: key };
    bird._tzFlight = {
      identity: bird.tzatzulIdentity, populationKey: key, wandering: true,
      phase: 'perched', elapsed: 0, rest: 0, scoutIndex: veteran.seed % 1000,
      orbitDirection: 1, orbitLegs: 0,
    };
    if (!startLeg(bird, { ...point, worldY: surface(point.x, point.y) + 5 }, 'search')) return 0;
    deps.hostileObjects.add(bird);
    actors.add(bird);
    stats.spawned++;
    mark(bird, 'wandering veteran arrived');
    return 1;
  }
  function viable(bird, other) {
    return other && other !== bird && other.health > 0 && other.areaId === bird.areaId
      && (other.isBandit === true || other.isTribeHunter === true || other.isPorakanekiHunter === true)
      && !other.onBranch && !other.onPerch && !other.tzatzulCapturedBy && !other._denHidden
      && !other._downed && other.state !== 'dying' && canCarry(other);
  }
  function choosePrey(bird) {
    let target = null, best = tile() * HUNT_RANGE_TILES;
    const roost = bird?._tzFlight?.roost || bird; // Do not chase indefinitely into neighboring territories.
    const player = deps.player;
    if (canAbductPlayer(bird) && player?.health > 0 && !player.tzatzulCapturedBy
      && deps.getCurrentArea?.() === bird.areaId && distance(player, roost) <= TERRITORY_TILES * tile()) {
      const d = distance(player, bird);
      if (d < best) { best = d; target = player; }
    }
    for (const other of deps.hostileObjects || []) {
      if (!viable(bird, other) || distance(other, roost) > TERRITORY_TILES * tile()) continue;
      const d = distance(other, bird);
      if (d < best) { best = d; target = other; }
    } // Only players, bandits and barbarian/tribal hunters count as food for the cave.
    if (canCarryPlayers(bird)) for (const other of window.ActorRegistry?.getPlayers?.() || []) { // Players of other co-op windows.
      if (!isRemote(other) || other.areaId !== bird.areaId || !(other.health > 0) || other._downed || other.tzatzulCapturedBy || distance(other, roost) > TERRITORY_TILES * tile()) continue;
      const d = distance(other, bird);
      if (d < best) { best = d; target = other; }
    }
    return target;
  }
  function hitboxSize(bird) {
    const box = window.RangedWeapons?.actorHitbox?.(bird); // Shared combat geometry, not the wing/rider/talon rig.
    const width = Math.max(.5, n(box?.width, n(bird.def?.modelWidth, 1.6)));
    const height = Math.max(.5, n(box?.height, n(bird.halfHeight, width / 2) * 2));
    const depth = Math.max(.5, n(box?.depth, width));
    return {
      x: Math.max(.24, Math.min(1.05, width * BODY_WIDTH_FRACTION)),
      y: Math.max(.24, Math.min(.85, height * BODY_HEIGHT_FRACTION)),
      z: Math.max(.24, Math.min(1.05, depth * BODY_WIDTH_FRACTION)),
    }; // Only the torso/body is damaging; the wings and carried talons are not.
  }
  function targetBox(target) {
    const hitbox = window.RangedWeapons?.actorHitbox?.(target); // Same authoritative 3D target body volume used by ranged and melee combat.
    if (hitbox?.box?.min && hitbox?.box?.max) {
      const offsetX = n(target.x) / tile() - n(hitbox.center?.x, n(target.x) / tile());
      const offsetZ = n(target.y) / tile() - n(hitbox.center?.z, n(target.y) / tile());
      return {
        min: { x: hitbox.box.min.x + offsetX, y: hitbox.box.min.y, z: hitbox.box.min.z + offsetZ },
        max: { x: hitbox.box.max.x + offsetX, y: hitbox.box.max.y, z: hitbox.box.max.z + offsetZ },
      }; // Correct a same-frame cached hitbox for actual X/Z movement (a last-second dodge).
    }
    const width = Math.max(.35, n(target.def?.modelWidth, target === deps.player ? .72 : .8));
    const height = Math.max(.55, n(target.halfHeight, target === deps.player ? .58 : width / 2) * 2);
    const foot = Number.isFinite(target.branchSurfaceY) && target.onBranch ? target.branchSurfaceY
      : Number.isFinite(target.climbSurfaceY) && target.climbing ? target.climbSurfaceY
      : surface(target.x, target.y);
    const x = n(target.x) / tile(), z = n(target.y) / tile();
    return { min: { x: x - width / 2, y: foot, z: z - width / 2 },
      max: { x: x + width / 2, y: foot + height, z: z + width / 2 } };
  }
  function bodyCenter(bird, segment) {
    const half = segment.half; // Collision box is transported with the bird's body throughout the dive.
    const lead = Math.min(.28, Math.min(half.x, half.z) * NOSE_LEAD_FRACTION);
    return { x: n(bird.x) / tile() + segment.heading.x * lead,
      y: n(bird.branchSurfaceY, surface(bird.x, bird.y)) + half.y + segment.heading.y * lead,
      z: n(bird.y) / tile() + segment.heading.z * lead };
  }
  function sweptBodyHit(start, end, half, box) {
    // Continuous AABB sweep in world units: a large dt can never tunnel the headfirst body through prey.
    let entry = 0, exit = 1;
    for (const axis of ['x', 'y', 'z']) {
      const delta = end[axis] - start[axis];
      const min = box.min[axis] - half[axis], max = box.max[axis] + half[axis];
      if (Math.abs(delta) < 1e-8) {
        if (start[axis] < min || start[axis] > max) return null;
        continue;
      }
      let a = (min - start[axis]) / delta, b = (max - start[axis]) / delta;
      if (a > b) [a, b] = [b, a];
      entry = Math.max(entry, a);
      exit = Math.min(exit, b);
      if (entry > exit) return null;
    }
    return entry <= 1 && exit >= 0 ? entry : null;
  }
  // ── Players of other co-op windows (js/combat/coop-combat.js) ──
  // The bird flies in the window that runs it. A player it carries hangs on that window's copy of the bird in their own.
  const isRemote = player => player !== deps?.player && window.CoopCreatures?.simulatesFor?.(player) === true;
  const canCarryPlayers = bird => !!bird?._tzFlight?.wandering || (!!bird?.tzatzulNestMapId && window.TzatzulNestInterior?.isNestMap?.(bird.tzatzulNestMapId) === true);
  function liftRemote(bird, player) { // Their window says they hang.
    const state = bird?._tzFlight;
    if (!state || !isRemote(player) || state.captive || captured.has(player) || !bird.onPerch || !(bird.health > 0) || !canCarryPlayers(bird)) return false;
    captured.set(player, { bird, player: false, remote: true, nestMapId: bird.tzatzulNestMapId, areaId: bird.areaId, state: player.state });
    state.captive = player; bird.tzatzulCarrying = true; player.tzatzulCapturedBy = state.identity.id;
    stats.captures++; stats.lastCapture = { event: 'captured', prey: 'guest' };
    mark(bird, 'captured visible prey');
    if (state.phase !== 'swoop' || !state.segment) returnHome(bird); // The dive was over before their answer came.
    return true;
  }
  function releaseRemote(prey, record, reason) {
    const bird = record.bird, state = bird?._tzFlight;
    captured.delete(prey);
    prey.tzatzulCapturedBy = null;
    if (bird) bird.tzatzulCarrying = false;
    if (state?.captive === prey) { state.captive = null; state.delivered = false; if (reason === 'hunting drop') state.huntRecoveryS = DROP_RECOVERY_SECONDS; }
    if (reason !== 'slipped') window.CoopCombat?.noteTalonsOpen?.(bird, prey, reason, record.nestMapId);
    stats.releases++; stats.lastCapture = { event: 'released', reason, prey: 'guest' };
    return true;
  }
  // Our own player on a bird that another window flies.
  const talonPerch = { id: 'co-op-talons', dimension: 0, x: 0, y: 0, worldY: 0 };
  function hangOnCopy(bird) {
    const player = deps?.player;
    if (!player || !bird?.coopCopy || !(player.health > 0) || player.tzatzulCapturedBy || captured.has(player) || window.PlayerDowned?.isDowned?.() || window.AttackReadiness?.activityFor?.(player)) return false;
    const pickupX = n(player.x), pickupY = n(player.y);
    captured.set(player, { bird, player: true, foreign: bird.coopOwner, nestMapId: null, pickupX, pickupY, areaId: bird.areaId, state: player.state });
    window.WagonPrototype?.forceLeave?.(); window.Mounts?.forceDismount?.();
    stabilizeCaptive(player);
    window.KnockbackCollisionImpact?.cancel?.(player);
    player.tzatzulCapturedBy = bird.coopId || 'co-op';
    player.onBranch = { id: talonPerch.id, perchSupport: true, nativeBranch: null, baseX: player.x, baseY: player.y, baseWorldY: 0, tipX: player.x, tipY: player.y, tipWorldY: 0, length: 1e-6 };
    carryByCopy(player, captured.get(player));
    stats.captures++;
    return true;
  }
  function carryByCopy(player, record) {
    const bird = record.bird, group = bird.avatarRef?.group;
    if (!bird.coopCopy?.c || !deps.hostileObjects.has(bird) || deps.getCurrentArea?.() !== record.areaId || !(player.health > 0) || !group) { dropFromCopy(record.foreign, 'carrier died', null); return; }
    stabilizeCaptive(player);
    player.x = bird.x; player.y = bird.y;
    player.branchT = 0; player.state = 'tzatzul-carried';
    player.branchSurfaceY = Math.max(surface(player.x, player.y) + .1, group.position.y - n(bird.groundLift, n(bird.halfHeight)) - .46);
    const branch = player.onBranch;
    if (branch) { branch.baseX = branch.tipX = player.x; branch.baseY = branch.tipY = player.y; branch.baseWorldY = branch.tipWorldY = player.branchSurfaceY; }
  }
  function dropFromCopy(author, reason, nestMapId) {
    const player = deps?.player, record = captured.get(player);
    if (!record?.foreign || record.foreign !== author) return false;
    captured.delete(player);
    const height = n(player.branchSurfaceY), here = deps.getCurrentArea?.() === record.areaId;
    player.tzatzulCapturedBy = null; player.onBranch = null; player.branchT = 0; player.branchSurfaceY = 0; player.state = record.state; player.vx = player.vy = 0;
    stats.releases++;
    if (!here || !(player.health > 0)) return true;
    if (reason === 'returned to roost' && nestMapId && window.TzatzulNestInterior?.isNestMap?.(nestMapId) && typeof deps.enterBuilding === 'function') {
      const landing = safeExteriorReturn(player, record);
      player.x = landing.x; player.y = landing.y;
      try { deps.enterBuilding(nestMapId, undefined, undefined, 'tzatzul_delivery'); stats.nestEntries++; } catch (error) { player.x = record.pickupX; player.y = record.pickupY; stats.failedNestEntries++; }
    } else if (['hunting drop', 'carrier died', 'fled carrying prey', 'carrier knocked from perch', 'knocked prone midair'].includes(reason)) deps.beginTzatzulDrop?.(player, height);
    else { player.x = record.pickupX; player.y = record.pickupY; }
    return true;
  }
  function canAbductPlayer(bird) {
    const mapId = bird?.tzatzulNestMapId;
    if (bird?._tzFlight?.wandering) return deps.getCurrentArea?.() === bird.areaId;
    return !!mapId && typeof deps?.enterBuilding === 'function'
      && window.TzatzulNestInterior?.isNestMap?.(mapId) === true
      && nestExit?.area !== bird.areaId
      && deps.getCurrentArea?.() === bird.areaId; // Never abduct the player into a missing cave or via a dev-spawned bird.
  }
  function safeExteriorReturn(prey, record) {
    const pickup = { x: n(record.pickupX, n(prey.x)), y: n(record.pickupY, n(prey.y)) }; // Original capture point is an emergency walkable exit.
    const roost = record.bird?._tzFlight?.roost;
    if (!roost || typeof deps?.canPlayerOccupy !== 'function') return pickup;
    const dx = pickup.x - n(roost.x), dy = pickup.y - n(roost.y);
    const len = Math.max(1, Math.hypot(dx, dy)); // Pick nearest groundward side, not the inaccessible upper spire.
    for (const distanceTiles of [3, 5, 7, 9, 12]) {
      const x = n(roost.x) + dx / len * distanceTiles * tile();
      const y = n(roost.y) + dy / len * distanceTiles * tile();
      if (deps.canPlayerOccupy(x, y)) return { x, y }; // Five probes once on return, not recurring ecology scans.
    }
    return pickup;
  }
  function releaseCaptive(prey, reason) {
    const record = captured.get(prey);
    if (!record) return false;
    if (record.remote) return releaseRemote(prey, record, reason);
    if (record.foreign) { window.CoopCombat?.noteSlipped?.(record.bird); return dropFromCopy(record.foreign, reason, null); } // We shook ourselves loose.
    captured.delete(prey);
    for (const hook of record.renderHooks || []) {
      if (hook.mesh.onAfterRender === hook.after) hook.mesh.onAfterRender = hook.previous;
    } // Restore only this capture's hooks, preserving other rendering owners.
    const bird = record.bird;
    if (bird?._tzFlight) bird._tzFlight.delivered = false; // Completion is set only by the actual cave transition or victim store.
    if (bird?._tzFlight?.captive === prey) bird._tzFlight.captive = null;
    if (bird) bird.tzatzulCarrying = false;
    const proneAirDrop = reason === 'knocked prone midair'; // A combat knockdown transfers physical height to the regular cliff-fall owner rather than charging a flat perch impact.
    const huntingDrop = bird?._tzFlight?.wandering && record.areaId === deps.getCurrentArea?.() && ['hunting drop', 'carrier died', 'fled carrying prey', 'carrier knocked from perch'].includes(reason);
    const releaseHeight = n(prey.branchSurfaceY); // Snapshot actual talon elevation before support is relinquished.
    const fellFromTalons = huntingDrop || proneAirDrop || reason === 'fled carrying prey' || reason === 'carrier knocked from perch'
      || reason === 'carrier died'; // A killed carrier drops its actual prey; unloaded scenes still use the safe pickup.
    prey.tzatzulCapturedBy = null; // End talon attachment before native fall/knockback runs.
    if (huntingDrop) window.PerchSupport?.forget?.(prey); // The wildlife callback starts the normal ledge fall without flat perch damage.
    else if (proneAirDrop) window.PerchSupport?.forget?.(prey); // The caller has snapshotted branchSurfaceY and will land via the shared cliff collision profile.
    else if (fellFromTalons) window.PerchSupport?.release?.(prey, 'dropped by Tzatzul'); // Existing elevated-perch fall injury and footing, exactly once.
    window.PerchSupport?.forget?.(prey); // Restore native ground movement, never leave a dangling synthetic branch.
    prey.onBranch = null; prey.branchT = 0; prey.branchSurfaceY = 0;
    if (huntingDrop && prey.health > 0) {
      deps.beginTzatzulDrop?.(prey, releaseHeight);
      bird._tzFlight.huntRecoveryS = DROP_RECOVERY_SECONDS;
    }
    if (prey.health > 0) prey.state = record.state; // Death already owns the dying/corpse state; releasing cannot revive its AI.
    if (record.player) {
      prey.vx = 0; prey.vy = 0; // Native cave entry needs a grounded, stationary exterior exit record.
      if (reason === 'returned to roost' && canAbductPlayer(bird)
        && record.nestMapId === bird.tzatzulNestMapId) {
        const landing = safeExteriorReturn(prey, record);
        prey.x = landing.x; prey.y = landing.y;
        try {
          deps.enterBuilding(record.nestMapId, undefined, undefined, 'tzatzul_delivery'); // The game's native async loader owns scene and safe exit.
          stats.nestEntries++;
          if (bird?._tzFlight) bird._tzFlight.delivered = true;
          stats.lastCapture = { event: 'nest-entered', reason, mapId: record.nestMapId, prey: 'player' };
        } catch (error) {
          prey.x = n(record.pickupX); prey.y = n(record.pickupY);
          stats.failedNestEntries++;
          stats.lastCapture = { event: 'entry-failed', reason, prey: 'player', error: String(error) };
          window.__farmLog?.('[tzatzul] Nest entry failed: ' + String(error), 'warn', 'wildlife');
        }
      } else if (!fellFromTalons) {
        prey.x = n(record.pickupX, prey.x); prey.y = n(record.pickupY, prey.y); // Missing carrier/scene uses the known safe pickup location.
      }
    } else if (prey.health > 0 && reason === 'returned to roost' && record.areaId === deps?.getCurrentArea?.()) {
      prey.x = n(record.pickupX, prey.x); prey.y = n(record.pickupY, prey.y);
      const stored = window.TzatzulNestEncounter?.storeVictim?.(prey, bird, record.rendered === true);
      if (bird?._tzFlight) bird._tzFlight.delivered = stored === true; // Never claim unseen or rejected prey reached hatchlings.
    } else if (!record.player && prey.health > 0 && !fellFromTalons) {
      prey.x = n(record.pickupX, prey.x); prey.y = n(record.pickupY, prey.y);
    } // A genuine aerial drop uses its live position; all other interrupted carries use the known safe ground.
    stats.releases++;
    if (!record.player) stats.lastCapture = { event: 'released', reason, prey: prey.creatureKey || prey.name || 'npc' };
    return true;
  }
  function carryCaptive(bird) {
    const flight = bird?._tzFlight; // The active leg owns the captive's position.
    const prey = flight?.captive;
    if (!prey) return false;
    const record = captured.get(prey); // Reused for validation and nest delivery observation.
    if (record?.remote) {
      if (bird.health > 0 && prey.health > 0 && !prey._downed && isRemote(prey) && prey.areaId === bird.areaId && deps.hostileObjects.has(bird)) return true; // Their window keeps them on the bird.
      releaseCaptive(prey, !(bird.health > 0) ? 'carrier died' : 'owner or prey unavailable'); return false;
    }
    if (!(bird.health > 0) || !(prey.health > 0)
      || (prey === deps.player ? deps.getCurrentArea?.() !== bird.areaId : prey.areaId !== bird.areaId)
      || !deps.hostileObjects.has(bird) || record?.bird !== bird) {
      releaseCaptive(prey, !(bird.health > 0) ? 'carrier died' : 'owner or prey unavailable'); return false;
    }
    stabilizeCaptive(prey); // Talon attachment, not a delayed ground hit or dodge, owns movement during flight.
    const support = bird.onPerch; // Shared with the captive until the next flight leg.
    const perches = window.PerchSupport;
    let held = false; // Reattach only when the native support changes or was cleared.
    if (support && prey.onPerch === support) {
      prey.branchT = bird.branchT;
      held = perches?.constrain?.(prey) === true;
    }
    if (!held && (!support || !perches?.attach?.(prey, support, bird.branchT))) {
      releaseCaptive(prey, 'flight support lost'); return false;
    }
    if (!flight.wandering) observeCarry(prey, record); // Only nest delivery checks whether the captive was rendered.
    prey.tzatzulCapturedBy = flight.identity.id;
    prey.state = 'tzatzul-carried';
    prey.branchSurfaceY = Math.max(surface(prey.x, prey.y) + .1, n(bird.branchSurfaceY) - .46); // Body hangs from authored talon socket below the parent.
    return true;
  }
  function observeCarry(prey, record) {
    if (!record || record.player || record.rendered) return;
    const ref = prey.avatarRef; // Hooks must follow visual promotion of the original live actor.
    if (!ref || prey._wildlifeVisualsReleased) return;
    record.renderHooks ||= [];
    for (const mesh of [ref.frontPlane, ref.backPlane]) {
      if (!mesh || record.renderHooks.some(hook => hook.mesh === mesh)) continue;
      const previous = mesh.onAfterRender; // Respect PNG rendering and diagnostic hooks already on the actor.
      const after = function (...args) {
        previous?.apply(this, args);
        const image = mesh.material?.map?.image; // A blank or still-loading portrait does not prove that the prey was visible.
        if (captured.get(prey) === record && prey.tzatzulCapturedBy && mesh.visible !== false
          && Number(image?.width || image?.naturalWidth) > 0) record.rendered = true;
      };
      mesh.onAfterRender = after;
      record.renderHooks.push({ mesh, previous, after });
    }
  }
  function stabilizeCaptive(prey) {
    prey.knockbackT = 0; prey.knockbackVX = 0; prey.knockbackVY = 0; // Clear delayed ground knockback before it can pull the actor off its flight support.
    prey.vx = 0; prey.vy = 0; // A captive has no independently integrated horizontal velocity.
    prey.dodging = false; prey.lunging = false;
    if (prey.prone) prey.prone = false; // Other combat hits cannot switch a healthy captive into ground-only prone physics.
  }
  function canCarry(prey) {
    if (prey?.avatarRef?.riderMount) return false; // The rider and a large mount are one visible load, not medium prey.
    const size = String(prey?.genotype?.sizeClass || prey?.sizeClass || prey?.def?.defaultSizeClass || 'medium').toLowerCase();
    return size === 'small' || size === 'medium'; // Attacks can hit large creatures, but talons cannot lift them.
  }
  function capture(bird, prey) {
    if (prey && isRemote(prey)) { if (!playerNeedsTime(bird, prey) && !bird?._tzFlight?.captive && canCarryPlayers(bird)) window.CoopCombat?.noteTalons?.(bird, prey); return false; } // Their window decides.
    const isPlayer = prey === deps?.player; // Only the actual player can use native nest entry, not an arbitrary isPlayer actor.
    if (!prey || (!isPlayer && prey.isPlayer) || !(prey.health > 0)
      || (isPlayer ? !canAbductPlayer(bird) || window.PlayerDowned?.isDowned?.() : !canCarry(prey))
      || (bird?._tzFlight?.wandering && (prey._knockbackLedgeFall || prey._knockbackLedgeAir))
      || prey.tzatzulCapturedBy || captured.has(prey) || !bird?._tzFlight
      || bird._tzFlight.captive || !bird.onPerch
      || (isPlayer && (playerNeedsTime(bird, prey) || bird._tzFlight.readyingReleaseArmed))) return false; // Never grab from a previously committed dive while an activity is protected.
    const pickupX = n(prey.x), pickupY = n(prey.y); // Capture the original ground position BEFORE native perch attachment moves the prey.
    if (!window.PerchSupport?.attach?.(prey, bird.onPerch, bird.branchT)) return false;
    captured.set(prey, { bird, player: isPlayer, nestMapId: bird.tzatzulNestMapId,
      pickupX, pickupY, state: prey.state,
      areaId: isPlayer ? bird.areaId : prey.areaId }); // Preserve original actor identity, clothing and safe exterior return position.
    bird._tzFlight.captive = prey; bird.tzatzulCarrying = true; // Select authored grip pose on real bird.
    if (isPlayer) {
      // Swiped from the reins or a mount is fine; staying "aboard" is not — seat/ride state drives the
      // wagon/mount camera, so release it now and regular framing returns while the talons carry on.
      window.WagonPrototype?.forceLeave?.();
      window.Mounts?.forceDismount?.();
    }
    stabilizeCaptive(prey); // Apply the same movement handoff to bandits and tribe hunters as to the player.
    window.KnockbackCollisionImpact?.cancel?.(prey); // The swoop's own damage can leave a pending ground-impact trajectory.
    if (!isPlayer) {
      window.EnemyDodge?.cancel?.(prey); // A queued NPC duel dodge must not resume beneath the talons.
      window.BanditCombat?.cancelLunge?.(prey);
      if (prey._banditAction) {
        const action = prey._banditAction; // The shared Combat staged-action registry must release this captured actor's attack.
        if (typeof action.cancel === 'function') action.cancel(); // Clears the global action set and runs its authored onCancel cleanup.
        else { // Standalone previews may supply only a minimal staged-action record.
          action.cancelled = true;
          window.BanditCombat?.finishAction?.(prey);
        }
        if (prey._banditAction === action) prey._banditAction = null; // Fallback for absent onCancel handlers.
      }
      window.RangedWeapons?.cancelBanditAction?.(prey);
    }
    prey.tzatzulCapturedBy = bird._tzFlight.identity.id; prey.state = 'tzatzul-carried';
    observeCarry(prey, captured.get(prey));
    stats.captures++;
    stats.lastCapture = { event: 'captured', prey: prey.creatureKey || prey.name || 'npc' };
    mark(bird, 'captured visible prey');
    return true;
  }
  function scoutPosition(area, x, y) {
    const network = window.CliffRouteNetwork?.forArea?.(area); // Use the active area's authored grid dimensions; never scout beyond the map boundary.
    const edge = (coordinate, cells) => Number.isFinite(Number(cells)) && Number(cells) > 4
      ? Math.max(2 * tile(), Math.min((Number(cells) - 2) * tile(), coordinate))
      : Math.max(2 * tile(), coordinate); // Dev/preview worlds without a cliff graph retain their safe lower bound.
    return { x: edge(x, network?.cols), y: edge(y, network?.rows) };
  }
  function seekFood(bird, scoutOnly = false) {
    const state = bird?._tzFlight;
    if (!state || state.captive || state.phase === 'in-nest') return false;
    const nearby = scoutOnly || state.retreating || state.huntRecoveryS > 0 ? null : choosePrey(bird); // Sleep landing retries and retreat skip the prey scan.
    if (nearby && (!state.wandering || bird.onPerch) && !state.retreating && swoop(bird, nearby)) return true;
    // No prey in local detection range: scout independently of distant actor positions.
    const index = state.scoutIndex++; // Stable golden-angle circuits sample new hunting ground after each empty leg.
    const angle = index * 2.399963229728653; // Separates successive scouting spokes.
    const radius = SCOUT_RADIUS_TILES * (.65 + index % 3 * .2);
    const origin = state.roost || bird; // A loner samples ahead of its current position, without circling a home point.
    const position = scoutPosition(bird.areaId,
      n(origin.x) + Math.cos(angle) * radius * tile(),
      n(origin.y) + Math.sin(angle) * radius * tile());
    if (startLeg(bird, { ...position,
      worldY: Math.max(n(state.roost?.worldY), surface(position.x, position.y) + 5) }, 'search')) {
      stats.scouts++; return true;
    }
    return false;
  }
  function terrainFlightProfile(start, end, half) {
    if (typeof deps?.worldSurfaceY !== 'function') return null;
    const horizontalTiles = distance(start, end) / tile(); // Measure actual horizontal path, including elevated cliffs.
    const count = Math.max(1, Math.min(240, Math.ceil(horizontalTiles / TERRAIN_SAMPLE_TILES)));
    const samples = Array.from({ length: count + 1 }, (_, index) => {
      const fraction = index / count;
      return surface(start.x + (end.x - start.x) * fraction, start.y + (end.y - start.y) * fraction);
    }); // Bounded single planning pass, never a per-frame scene traversal.
    const clearance = Math.max(TERRAIN_CLEARANCE_WORLD, half.y + .65); // Full body clearance over cliff tops.
    const heightDeltaPerStep = 1.8 * horizontalTiles / count; // Maximum rise/fall per sampled half-tile: visual flight does not snap at cliff edges.
    function smoothTerrainHeight(values) {
      const envelope = values.slice(); // Local planning array; the render tick interpolates it without sampling or allocating.
      for (let i = 1; i <= count; i++) envelope[i] = Math.max(envelope[i], envelope[i - 1] - heightDeltaPerStep);
      for (let i = count - 1; i >= 0; i--) envelope[i] = Math.max(envelope[i], envelope[i + 1] - heightDeltaPerStep);
      return envelope;
    }
    const level = smoothTerrainHeight(samples.map(height => height + clearance)); // Anticipate upcoming rock, then descend smoothly after passing it.
    const dive = smoothTerrainHeight(samples.map((height, i) => {
      const remainingTiles = (count - i) * horizontalTiles / count;
      return height + clearance * Math.min(1, remainingTiles / 1.2);
    })); // Only a clear final approach can descend into prey: near-wall prey are never attacked through stone.
    return { samples, count, horizontalTiles, clearance, level, dive, heightDeltaPerStep };
  }
  function flightHeightAt(leg, fraction) {
    const t = Math.max(0, Math.min(1, fraction));
    const linear = leg.from.worldY + (leg.to.worldY - leg.from.worldY) * t;
    const profile = leg.terrain;
    if (!profile) return linear; // Indoor boss uses native cave obstruction collisions.
    const scaled = t * profile.count, index = Math.min(profile.count, Math.floor(scaled));
    const next = Math.min(profile.count, index + 1);
    const heights = (leg.mode === 'swoop' || leg.mode === 'wander-land') ? profile.dive : profile.level; // Bounded preplanned heights avoid per-frame terrain scans.
    const terrainHeight = heights[index] + (heights[next] - heights[index]) * (scaled - index);
    return Math.max(linear, terrainHeight); // No sudden plateau-edge teleport, and the bird stays clear of the rock body.
  }
  function startLeg(bird, endpoint, phase, target = null) {
    const state = bird._tzFlight, flight = window.FlyingAnimalFlight;
    if (!state || !flight) return false;
    const start = { x: n(bird.x), y: n(bird.y),
      worldY: bird.onBranch || bird.onPerch ? n(bird.branchSurfaceY, surface(bird.x, bird.y)) : surface(bird.x, bird.y) };
    const end = { x: n(endpoint.x), y: n(endpoint.y), worldY: n(endpoint.worldY, start.worldY) };
    const leg = flight.start(bird, 'tzatzul:flight:' + ++flightSerial + ':' + state.identity.id, start, end, {
      unit: tile(), speed: SPEED_TILES_PER_SECOND, minDuration: .55, maxDuration: 5, horizontalTiming: phase !== 'talon-ascent' && phase !== 'wander-land',
      poseKey: 'tzatzulFlightPose', pitchKey: 'tzatzulDivePitchRad', dive: phase === 'swoop',
    }); // Canonical facing, pitch, timing and native perch attachment.
    if (!leg) return false;
    const half = hitboxSize(bird); // Freeze body dimensions for this leg; no expensive mesh reads each frame.
    state.segment = { ...leg, half, from: start, to: end, mode: phase,
      terrain: bird._tzNestMother ? null : terrainFlightProfile(start, end, half),
      diveAimFraction: endpoint.diveAimFraction || 1,
      travelFraction: endpoint.travelFraction ?? 1, lastBody: null }; // Retain the full intended leg for cave wall impact damage.
    state.segment.lastBody = bodyCenter(bird, state.segment); // Swept-body starting frame includes elevated roost height.
    state.elapsed = 0; state.phase = phase; state.target = target; state.struck = false;
    if (target?.health > 0) state.fallbackFoe = target; // Retain the foe across a return leg when the real landing perch vanishes.
    else if (phase === 'search') state.fallbackFoe = null; // A fresh untargeted scout abandons the previous encounter.
    bird.state = 'idle'; // Avoid an additional ground-pathfinding owner for aerial movement.
    stats.flights++;
    if (phase !== 'readying') mark(bird, phase); // Long minigames must not flood the mobile log every short circling leg.
    return true;
  }
  function swoop(bird, target) {
    if (!target || !(target.health > 0)) return false;
    if (playerNeedsTime(bird, target)) return startCombatOrbit(bird, 'readying', target); // Stalk above the activity, then attack with a visible approach.
    const box = targetBox(target); // Aim once at the prey's BODY, including its real elevation and size.
    const half = hitboxSize(bird);
    const aim = Math.max(box.min.y, (box.min.y + box.max.y) / 2 - half.y);
    const endpoint = { x: target.x, y: target.y, worldY: aim }; // Outdoor dives stop at prey; arena dives commit through to the far wall.
    if (bird._tzNestMother) {
      const plan = window.TzatzulNestInterior?.getArena?.(bird.areaId);
      const dx = n(target.x) - n(bird.x), dy = n(target.y) - n(bird.y);
      const length = Math.hypot(dx, dy); // A zero-distance target keeps the ordinary safe endpoint.
      if (plan && length > 1) {
        const radius = Math.max(3, n(plan.arenaRadiusTiles, 10)); // Same authored arena radius as the existing radial wall collision.
        const travel = (radius * 2 + 4) * tile(); // The full dive commitment includes surplus travel for impact damage.
        const ux = dx / length, uy = dy / length; // Unit direction from the departure perch through the target.
        const ox = bird.x / tile() - (n(plan.arenaCenter?.col) + .5);
        const oy = bird.y / tile() - (n(plan.arenaCenter?.row) + .5);
        const projection = ox * ux + oy * uy; // Ray projection onto the circle around the arena center.
        const rim = Math.max(radius, Math.hypot(ox, oy)) + .05; // Include authored perches right on the rim.
        const wallDistance = -projection + Math.sqrt(Math.max(0, projection ** 2 + rim ** 2 - ox ** 2 - oy ** 2));
        endpoint.x = bird.x + ux * travel; endpoint.y = bird.y + uy * travel;
        endpoint.travelFraction = Math.min(1, wallDistance * tile() / travel); // A missed dive turns back even if too high to trigger wall damage.
        // The descent reaches prey height at the committed target, then levels off.
        endpoint.diveAimFraction = Math.min(1, length / travel);
      }
    }
    const ok = startLeg(bird, endpoint, 'swoop', target);
    if (ok) {
      bird._tzFlight.readyingReleaseArmed = false;
      bird._tzFlight.readyingWarning = false;
      bird._tzFlight.readyingActivity = null; // A newly committed dive is never blocked by a stale completed interaction.
      stats.swoops++;
    }
    return ok;
  }
  function returnHome(bird) {
    const state = bird?._tzFlight;
    if (state) {
      state.readyingReleaseArmed = false; state.readyingWarning = false; state.readyingActivity = null; // Returning to a real perch abandons the old readying session.
    }
    if (state?.wandering) {
      if (state.captive) {
        const prey = state.captive; // Rise vertically over the pickup tile so neither victim crosses a wall during release.
        if (startLeg(bird, { x: bird.x, y: bird.y, worldY: surface(bird.x, bird.y) + TALON_DROP_HEIGHT }, 'talon-ascent', prey)) return true;
        releaseCaptive(prey, 'hunting drop');
      }
      return seekFood(bird);
    }
    if (state?.roost && startLeg(bird, state.roost, 'return')) return true;
    if (state?.captive) releaseCaptive(state.captive, 'roost lost'); // Never leave live prey trapped on a nonexistent return path.
    if (startCombatOrbit(bird)) return true;
    if (state) {
      state.phase = 'await-roost'; state.segment = null; state.target = null;
      state.orbitRetryS = .65; // Prevent blocked cave geometry from causing four collision probes every frame.
      bird.tzatzulFlightPose = 'glide';
    }
    return false; // A missing perch record is not permission to continue an ended dive forever.
  }
  function orbitCombatFoe(bird) {
    const previous = bird._tzFlight?.fallbackFoe; // Last committed dive opponent remains the foe after the return leg.
    if (previous?.health > 0 && (!previous.areaId || previous.areaId === bird.areaId)
      && !previous._denHidden && previous.state !== 'dying'
      && (bird._tzNestMother || previous !== deps.player || (deps.getCurrentArea?.() === bird.areaId
        && nestExit?.area !== bird.areaId && !previous.tzatzulCapturedBy))) return previous;
    return bird._tzNestMother ? (deps?.player?.health > 0 ? deps.player : null)
      : choosePrey(bird);
  }
  function startCombatOrbit(bird, purpose = 'orbit', selectedFoe = null) {
    const state = bird?._tzFlight, orbit = window.FlyingCombatOrbit;
    const foe = selectedFoe || orbitCombatFoe(bird);
    if (!state || !orbit?.waypoint || !foe || !bird.onPerch || bird.prone) return false;
    const busy = playerNeedsTime(bird, foe); // Shared activity registry, independent of the kind of flying enemy.
    const staging = busy || purpose === 'readying'; // A final release chord also uses the non-attacking readying path.
    if (busy) {
      state.readyingWarning = false;
      state.readyingReleaseArmed = true; // One visible extra orbit chord after an interaction ends, not an instantaneous grab.
      state.readyingActivity = window.AttackReadiness?.activityFor?.(deps.player) || 'interaction'; // Exposed in mobile wildlife diagnostics.
    }
    const direction = state.orbitDirection === -1 ? -1 : 1;
    const target = { x: n(foe.x), y: n(foe.y) }; // Existing target coordinates use world pixels.
    const location = { x: n(bird.x), y: n(bird.y) };
    for (const side of [direction, -direction]) {
      for (const stepRad of [Math.PI / 4, Math.PI / 6]) {
        const candidate = orbit.waypoint(location, target, {
          unit: tile(), minRadius: 3, maxRadius: 5, direction: side, stepRad,
        });
        if (!candidate) continue;
        const worldY = Math.max(surface(candidate.x, candidate.y) + 3,
          n(bird.branchSurfaceY), n(targetBox(foe).max.y) + 1.5); // Keep a flying body above the foe and terrain.
        const endpoint = { x: candidate.x, y: candidate.y, worldY };
        if (bird._tzNestMother && !window.TzatzulNestEncounter?.clearAirPath?.(bird, endpoint)) continue;
        if (!startLeg(bird, endpoint, staging ? 'readying' : 'orbit', foe)) continue;
        state.orbitDirection = side; state.orbitLegs = (state.orbitLegs || 0) + 1;
        stats.orbits++;
        if (staging) {
          stats.readiedLegs++; // Existing flight support, no second update loop or extra collision owner.
          state.readyingWarning = !busy; // Only a completed activity's final chord is a release warning.
        }
        return true; // Next short flight leg curves around a LIVE foe, without a separate ticking loop.
      }
    }
    return false; // Never tunnel through cave rock when no circular chord is clear.
  }
  function retryCombatOrbit(bird, dt) {
    const state = bird?._tzFlight; // Only a stranded, still-supported flying enemy can retry a bounded combat orbit.
    if (!state || state.segment || (state.phase !== 'await-roost' && state.phase !== 'orbit')) return false;
    state.orbitRetryS = Math.max(0, n(state.orbitRetryS) - Math.max(0, n(dt)));
    if (state.orbitRetryS > 0) return false;
    if (startCombatOrbit(bird)) return true;
    state.orbitRetryS = .65; // Do not scan the same blocked cave chords continuously while no route exists.
    return false;
  }
  function hit(bird, previous, current) {
    const state = bird._tzFlight;
    if (state.struck) return false;
    const target = state.target;
    if (!(target?.health > 0) || target.areaId && target.areaId !== bird.areaId
      || target.creatureKey === 'tzatzul' || target.creatureKey === 'tzatzul-hatchling'
      || target._denHidden || target.state === 'dying') return false;
    if (!bird._tzNestMother && target === deps.player && nestExit?.area === bird.areaId) return false; // Also reject dives already committed before the player went inside.
    if ((target === deps.player || isRemote(target)) && (playerNeedsTime(bird, target) || state.readyingReleaseArmed)) return false; // Late-started minigames suppress both hit and talon capture, even on committed swept dives.
    const entry = sweptBodyHit(previous, current, state.segment.half, targetBox(target));
    if (entry === null) return false; // No pre-timed hit: only actual 3D torso/body overlap can deal damage.
    state.struck = true; // One collision/attack per committed swoop, even across long frames.
    const combat = window.Combat?.deps;
    const beforeHealth = target.health; // Invulnerability/dodge rejection must also reject talon capture.
    const damage = Math.max(1, n(bird.def?.attackDamage, 24));
    const opts = { attacker: bird, tag: 'sharp', animalAttackId: 'flyingCompanionDive', aerialSwoop: true, impactCollider: 'body' };
    let applied = false;
    const applyDiveContact = () => {
    if ((target === deps.player || window.ActorRegistry?.isPlayer(target)) && typeof combat?.damagePlayer === 'function') {
      if (window.DamageAuthority) window.DamageAuthority.hit(target, damage, bird.x, bird.y, bird._tzNestMother ? 250 : 75, opts); else combat.damagePlayer(damage, bird.x, bird.y, bird._tzNestMother ? 250 : 75, opts); applied = true; // Cave boss blasts the player across the arena; the existing wall knockback path owns any secondary collision.
    } else if (typeof combat?.damageCreature === 'function') {
      combat.damageCreature(target, damage, bird.x, bird.y, 75, opts); applied = true;
    } else if (target !== deps.player && window.WildlifeSpawn?.applyWildlifeSkirmishDamage) {
      window.WildlifeSpawn.applyWildlifeSkirmishDamage(bird, target, damage); applied = true;
      if (state.segment.attackOutcome && target.health < beforeHealth) state.segment.attackOutcome.contact = true; // Ecology fallback has no ResourceSystem hit transaction.
    }
    };
    if (window.FlyingAnimalFlight?.resolveAttackContact) window.FlyingAnimalFlight.resolveAttackContact(state.segment, applyDiveContact); else applyDiveContact();
    stats.lastBodyContact = { at: Date.now(), id: state.identity.id,
      target: target === deps.player ? 'player' : target.creatureKey || 'creature',
      sweptFraction: +entry.toFixed(3), phase: state.phase, collider: 'body' };
    if (applied) { stats.hits++; mark(bird, 'headfirst body dive hit');
      if (state.wandering && target.health <= 0 && target !== deps.player && !target._downed) state.meal = target;
      if (!bird._tzNestMother && target.health > 0 && (target.health < beforeHealth || isRemote(target))) capture(bird, target); } // Exterior birds abduct; boss mother attacks without restarting the cave transition.
    else { stats.misses++; mark(bird, 'body contact (damage unavailable)'); }
    return applied;
  }
  function advance(bird, dt) {
    const state = bird._tzFlight;
    if (!state.segment) { retryCombatOrbit(bird, dt); return; } // An indoor mother must also recover after blocked orbit chords.
    if (state.phase === 'swoop' && playerNeedsTime(bird, state.target)) {
      state.readyingReleaseArmed = true; // The interaction can begin after the dive was committed.
      if (startCombatOrbit(bird, 'readying', state.target)) return; // Redirect smoothly from the current airborne position before contact.
    }
    const flight = window.FlyingAnimalFlight, leg = state.segment; // Shared movement clock; terrain correction remains Tzatzul-specific.
    const limit = leg.travelFraction; // Indoor dive ends at the cave rim, with its original speed and distance commitment.
    const t = flight.progress(leg, dt, limit);
    state.elapsed = leg.elapsed;
    if (!flight.move(bird, leg, t)) {
      state.segment = null; state.phase = 'await-roost'; state.orbitRetryS = .65; // Never sweep damage or change elevation after native flight ownership was revoked.
      bird.tzatzulDivePitchRad = 0; bird.tzatzulFlightPose = 'glide';
      if (state.captive) releaseCaptive(state.captive, 'flight support lost');
      return;
    }
    if (!bird._tzNestMother) bird.branchSurfaceY = flightHeightAt(state.segment, t); // Avoid straight-line tunnelling through plateau rock.
    if (state.phase === 'swoop' && state.segment.diveAimFraction < 1) {
      const leg = state.segment; // Follow the frozen descending line to prey height, then continue level toward the far wall.
      const descent = Math.min(1, t / leg.diveAimFraction);
      bird.branchSurfaceY = leg.from.worldY + (leg.to.worldY - leg.from.worldY) * descent;
    }
    carryCaptive(bird); // Prey uses the same elevated support as the flying body.
    if (state.phase === 'swoop') {
      const previous = state.segment.lastBody;
      const current = bodyCenter(bird, state.segment);
      state.segment.lastBody = current;
      const contactedPrey = hit(bird, previous, current); // The complete torso is swept from last frame to this frame; no talon point or fixed attack timestamp.
      if (contactedPrey && bird._tzNestMother) { returnHome(bird); return; } // Continue toward the opposite perch immediately after body contact.
      if (!state.struck && bird._tzNestMother
        && window.TzatzulNestEncounter?.resolveTerrainImpact?.(bird,previous,current,state.segment)) {
        state.struck = true; // Missed a player but hit a cave obstacle; never resolve another impact on this leg.
        flight.finishAttack?.(leg);
        returnHome(bird); return; // Follow through to the opposite rock perch with genuine injury.
      }
    }
    if (t < limit) return;
    if (state.phase === 'swoop' && !state.struck) {
      state.struck = true; stats.misses++; mark(bird, 'body missed committed dive');
    }
    flight.finishAttack?.(leg, state.readyingReleaseArmed === true); // A committed empty dive is a miss, but a minigame-driven deflection is not.
    state.segment = null;
    if (state.wandering && state.phase === 'talon-ascent') {
      state.meal = state.captive; // Wait for the regular victim update to resolve the actual landing before deciding to eat.
      if (state.captive) releaseCaptive(state.captive, 'hunting drop');
      state.phase = 'watch-drop'; state.elapsed = 0; state.target = null;
      mark(bird, 'dropped prey from hunting height');
      return;
    }
    if (state.wandering && state.phase === 'wander-land') {
      window.PerchSupport?.forget?.(bird);
      bird.onBranch = null; bird.branchT = 0; bird.branchSurfaceY = 0;
      state.phase = state.meal ? 'feeding' : 'sleeping'; state.elapsed = 0;
      bird.tzatzulFlightPose = 'perched'; bird.tzatzulDivePitchRad = 0;
      bird._animalSleeping = state.phase === 'sleeping';
      if (state.meal) mark(bird, 'feeding on fallen prey');
      return;
    }
    if (state.phase === 'swoop') {
      if (state.readyingReleaseArmed && (state.target === deps.player || isRemote(state.target))) {
        // Even if a temporary obstruction prevented the mid-dive diversion, the old attack must
        // not turn into a surprise post-interaction hit or restart another immediate dive.
        if (!startCombatOrbit(bird, 'readying', state.target)) returnHome(bird);
        return;
      }
      if (bird._tzNestMother || state.captive) returnHome(bird);
      else if (state.wandering && state.meal) { state.phase = 'watch-drop'; state.elapsed = 0; }
      else seekFood(bird);
      return;
    }
    if (state.phase === 'search') {
      if (state.wandering && state.sleepLandingBlocked) {
        state.sleepLandingBlocked = false; // The next update can land at this new spot.
        state.phase = 'perched';
      } else seekFood(bird);
      return;
    }
    if (state.phase === 'readying') {
      const foe = state.target; // Keep circling the selected player; do not retarget to another actor during the activity.
      if (!foe || !(foe.health > 0) || (foe.areaId && foe.areaId !== bird.areaId) || foe._denHidden) {
        state.readyingActivity = null; state.readyingReleaseArmed = false; state.readyingWarning = false;
        returnHome(bird); return;
      }
      if (playerNeedsTime(bird, foe)) {
        if (!startCombatOrbit(bird, 'readying', foe)) returnHome(bird);
        return; // The activity owns the hold duration; no invented timeout or repeated attack attempt.
      }
      state.readyingActivity = null;
      if (state.readyingReleaseArmed) {
        state.readyingReleaseArmed = false;
        if (startCombatOrbit(bird, 'readying', foe)) return; // One extra visible circling leg warns that the predator is about to dive.
      }
      if (!swoop(bird, foe) && !startCombatOrbit(bird)) returnHome(bird);
      return;
    }
    if (state.phase === 'orbit') {
      const foe = orbitCombatFoe(bird); // Aerial evasion replaces only the resting perch, never the enemy's attack cycle.
      if (playerNeedsTime(bird, foe)) {
        if (!startCombatOrbit(bird, 'readying', foe)) returnHome(bird);
        return; // The existing missing-perch orbit becomes a telegraphed waiting orbit when the player is busy.
      }
      if (foe && !state.retreating && !state.captive && (state.orbitLegs || 0) % 3 === 0
        && swoop(bird, foe)) {
        if (bird._tzNestMother) window.TzatzulNestEncounter?.recordOrbitDive?.(bird);
        return; // Resume the canonical swept-body attack after three evasive chords.
      }
      if (state.roost && (state.orbitLegs || 0) % 4 === 0 && returnHome(bird)) return; // Periodically recheck the real perch.
      if (!startCombatOrbit(bird)) { state.phase = 'await-roost'; state.orbitRetryS = .65; bird.tzatzulFlightPose = 'glide'; }
      return;
    }
    if (state.phase === 'return') {
      const arrived = !!window.PerchSupport?.attach?.(bird, state.roost);
      if (state.captive) releaseCaptive(state.captive, arrived ? 'returned to roost' : 'roost lost');
      state.phase = arrived ? 'perched' : 'await-roost';
      state.roostUnavailable = !arrived; // Missing physical support enables the combat-only orbit fallback.
      state.elapsed = 0; state.target = null;
      if (!bird._tzNestMother) state.rest = 0;
      bird.tzatzulFlightPose = arrived ? 'perched' : 'glide';
      if (arrived) {
        state.orbitLegs = 0;
        bird.tzatzulDivePitchRad = 0;
        if (bird._tzNestMother) return; // The cave encounter owns the perch pause and next dive.
        if (state.delivered || state.retreating) { state.delivered = false; enterNest(bird); }
        else seekFood(bird); // An unseen/rejected victim doesn't feed the hatchlings.
      } else if (!startCombatOrbit(bird)) mark(bird, 'lost roost; no combat foe to circle');
    }
  }
  function landWanderer(bird, point) {
    if (deps.canPlayerOccupy && !deps.canPlayerOccupy(point.x, point.y)) return false;
    return startLeg(bird, { x: point.x, y: point.y, worldY: surface(point.x, point.y) }, 'wander-land');
  }
  function updateWanderer(bird, state, dt, shelter) {
    if (bird.prone || bird.knockbackT > 0 || bird._knockbackLedgeFall || bird._knockbackLedgeAir) return false;
    if (state.huntRecoveryS > 0) state.huntRecoveryS = Math.max(0, state.huntRecoveryS - dt);
    const night = shelter || (window.Music?.isNightTime?.() ?? false); // Same sleep schedule used by ground wildlife.
    if (state.phase === 'watch-drop') {
      state.elapsed += dt;
      if (state.meal?._knockbackLedgeFall && state.elapsed < 2) return true; // Native gravity/impact still owns the victim.
      const prey = state.meal;
      if (prey && prey !== deps.player && prey.health <= 0 && !prey._downed && prey.areaId === bird.areaId && landWanderer(bird, prey)) return true;
      state.meal = null; state.phase = 'perched'; // Let the next tick honor dusk and retreat before hunting again.
      return true;
    }
    if (state.phase === 'feeding') {
      state.elapsed += dt;
      if (state.elapsed < FEED_SECONDS) {
        const pitch = 36 + 22 * Math.sin(state.elapsed * 11); // Reuse the bird's existing native head joint for pecking.
        bird.avatarRef?.updateHeadRotation?.(pitch, dt);
        return true;
      }
      window.ResourceSystem?.applyHealthRecovery?.(bird, bird.maxHealth * .10);
      bird.avatarRef?.updateHeadRotation?.(0, dt);
      state.meal = null; state.phase = 'perched';
    }
    const healthFraction = bird.health / Math.max(1, bird.maxHealth); // Local recovery flight replaces nest shelter.
    state.retreating = healthFraction <= (state.retreating ? .50 : .20);
    if (state.phase === 'sleeping' && night) return true;
    if (state.phase === 'sleeping') { bird._animalSleeping = false; state.phase = 'perched'; }
    if (state.retreating && state.captive) {
      releaseCaptive(state.captive, 'fled carrying prey');
      state.phase = 'perched'; state.segment = null;
    }
    if (state.phase === 'wander-land' || state.phase === 'talon-ascent') { advance(bird, dt); return true; }
    if (night && !state.captive &&
        (state.phase === 'perched' || !state.segment || state.phase === 'search' && !state.sleepLandingBlocked)) {
      if (!landWanderer(bird, bird)) {
        state.sleepLandingBlocked = seekFood(bird, true); // Complete one safe scout leg before probing again.
      }
      return true;
    }
    if (state.segment) advance(bird, dt);
    else seekFood(bird);
    return true;
  }
  function settleDeadFlight(bird) {
    if (!bird?._tzFlight || bird.health > 0) return false;
    window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
    const state = bird._tzFlight; // Retire the last flight leg so wildlife corpse streaming no longer treats it as airborne.
    state.phase = 'perched'; state.segment = null; state.target = null; state.fallbackFoe = null; state.meal = null;
    bird.tzatzulFlightPose = 'perched'; bird.tzatzulDivePitchRad = 0;
    return true;
  }
  let lastArea = null; // Changed-zone detection refreshes scene roots and abandons previous player pursuit.
  function update(dt) {
    if (!deps?.hostileObjects) return;
    const step = Math.max(0, Math.min(.1, n(dt))); // Mobile tab resume cannot skip several seconds of flight.
    const area = deps.getCurrentArea?.();
    const stormShelter = !!window.TothalBlizzard?.isShelteringFor?.(area); // Exterior cliff birds shelter in their native cave throughout the storm.
    const reenteredArea = lastArea !== null && area !== lastArea; // A frozen exterior pursuit must not resume against a newly arrived player.
    if (area !== lastArea) {
      nestExit = deps.player && ALLOWED_AREAS.has(area) && window.TzatzulNestInterior?.isNestMap?.(lastArea)
        ? { area, x: deps.player.x, y: deps.player.y } : null; // The native exit already restored the player's walkable exterior position.
      window.TzatzulCliffSites?.releaseInactive?.(area);
      lastArea = area;
    }
    if (nestExit && distance(deps.player, nestExit) >= HUNT_RANGE_TILES * tile()) nestExit = null; // Give the player one swoop range to get clear.
    for (const bird of actors) {
      if (!deps.hostileObjects.has(bird) || !(bird.health > 0)) {
        if (bird._tzFlight?.captive) releaseCaptive(bird._tzFlight.captive,
          !(bird.health > 0) ? 'carrier died' : 'owner or prey unavailable');
        if (!settleDeadFlight(bird)) window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
        actors.delete(bird); // The visual owner retains lootable corpses and handles despawns independently.
        continue;
      }
      if (bird.areaId !== area) {
        window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
        if (bird._tzFlight?.captive) releaseCaptive(bird._tzFlight.captive, 'area transition');
        continue; // No physics or path scanning on inactive maps.
      }
      const state = bird._tzFlight;
      if (!state) continue;
      { const foe = state.target || state.fallbackFoe; const gazePhase = state.phase === 'perched' || state.phase === 'orbit' || state.phase === 'readying';
        const foeValid = foe?.health > 0 && (!foe.areaId || foe.areaId === bird.areaId) && !foe._denHidden && foe.state !== 'dying' && !foe.tzatzulCapturedBy;
        if (gazePhase && foeValid && bird._gazeVisible === true && !state.captive
            && (!window.EnemyTargetGaze || window.EnemyTargetGaze.guardsClear(bird, true))
            && window.RangedWeapons?.hasLineOfSight?.(bird, foe) !== false) window.PerpRotation?.setHeadtrackHint?.(bird.perpState ||= {}, Math.atan2(foe.x - bird.x, foe.y - bird.y));
        else window.PerpRotation?.clearHeadtrackHint?.(bird.perpState); }
      if (reenteredArea) {
        if (state.fallbackFoe === deps.player) state.fallbackFoe = null;
        if (state.target === deps.player && !state.captive) {
          window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
          state.target = null; state.segment = null; state.phase = 'await-roost';
          state.readyingReleaseArmed = false; state.readyingWarning = false; state.readyingActivity = null;
          if (bird.onPerch && !bird.prone && !(bird.knockbackT > 0)) returnHome(bird);
          continue; // Never advance a committed attack against the player's new entrance coordinates.
        }
      }
      if (state.wandering && updateWanderer(bird, state, step, stormShelter)) continue;
      if (state.wandering) {
        if (state.captive) releaseCaptive(state.captive, 'carrier knocked from perch');
        state.phase = 'await-roost'; state.segment = null; state.meal = null; bird._animalSleeping = false;
        continue; // Native knockback/fall owns the motion until the bird can take flight again.
      }
      if (state.phase === 'in-nest') {
        if (stormShelter) continue; // Suspend the normal 30-minute cave-stay deadline until 06:00.
        const now = clockHours(); // Thirty in-game minutes still elapse during a cave visit or clock skip.
        if (state.nestUntil === null ? (state.nestFallbackS -= step) > 0 : now === null || now < state.nestUntil) continue;
        leaveNest(bird);
      }
      if (stormShelter) {
        state.retreating = true; // Existing return-home completion enters the actual Tzatzul nest rather than restarting a hunt.
        if (state.captive) releaseCaptive(state.captive, 'fled carrying prey'); // No carried player/NPC teleports into a shelter.
        if (state.phase === 'perched') enterNest(bird);
        else if (state.phase === 'return') advance(bird, step);
        else returnHome(bird);
        continue;
      }
      const wounded = bird.health <= n(bird.maxHealth, 1) * .3;
      if (wounded && !state.retreating) {
        state.retreating = true; stats.retreats++;
        if (state.captive) { releaseCaptive(state.captive, 'fled carrying prey'); stats.fleeDrops++; }
        if (bird.onPerch && state.phase !== 'perched') returnHome(bird); // Retreat begins at the same health threshold as the old bird AI.
      }
      if (!bird.onPerch || bird.prone || (bird.knockbackT > 0 && !state.captive)) {
        if (state.captive) releaseCaptive(state.captive, 'carrier knocked from perch');
        window.FlyingAnimalFlight?.cancelActorAttack?.(bird);
        state.phase = 'await-roost'; state.segment = null; bird.tzatzulDivePitchRad = 0; // A canceled segment cannot block the bounded orbit recovery.
        continue;
      }
      if (state.phase === 'await-roost') {
        retryCombatOrbit(bird, step); // No per-frame environment probes when the arena has no clear circular chord.
        continue;
      }
      if (state.phase !== 'perched') {
        advance(bird, step);
        if (deps.getCurrentArea?.() !== area) break; // A successful delivery moves the player before the remaining outdoor birds can tick.
        continue;
      }
      state.elapsed += step;
      if (state.elapsed < state.rest) continue;
      if (wounded) { enterNest(bird); continue; } // Flee to shelter instead of renewing the attack.
      state.retreating = false;
      if (!seekFood(bird)) { state.elapsed = 0; state.rest = REST_SECONDS; }
    }
  }
  function onDayAdvance() {
    const living = new Set([...actors].filter(c => c.health > 0).map(c => c._tzFlight?.populationKey || c._tzFlight?.roostId));
    for (const key of spawnedThisDay) if (!living.has(key)) spawnedThisDay.delete(key);
  }
  function debugSnapshot() {
    const now = clockHours(); // Mobile diagnostics show the real remaining cave time, not a frame-count estimate.
    return { ...stats, active: actors.size, populationKeys: spawnedThisDay.size, nestExitProtected: !!nestExit,
      roosts: (window.TzatzulCliffSites?.snapshot?.().areas || []).map(({ area, count }) => ({ area, count })), // The mobile panel counts real spires, not abandoned reachable-balcony entries.
      birds: [...actors].map(c => ({ id: c._tzFlight?.identity?.id, area: c.areaId,
        phase: c._tzFlight?.phase, pose: c.tzatzulFlightPose,
        readyingActivity: c._tzFlight?.readyingActivity || null, releaseChord: !!c._tzFlight?.readyingWarning,
        nestMinutesLeft: c._tzFlight?.phase === 'in-nest' && now !== null
          && Number.isFinite(c._tzFlight.nestUntil) ? Math.max(0, Math.ceil((c._tzFlight.nestUntil - now) * 60)) : null,
        target: c._tzFlight?.target === deps.player ? 'player' : c._tzFlight?.target?.creatureKey || null,
        captive: c._tzFlight?.captive?.creatureKey || null })) };
  }
  window.TzatzulFlightRuntime = Object.freeze({
    init, ensureZone, update, onDayAdvance, debugSnapshot, settleDeadFlight,
    TERRITORY_TILES, // Audio uses the outdoor hunting extent; Tzatzul are populated per zone, not by player distance.
    hasCaptives: () => captured.size > 0, // Gate the wildlife draw hook without scanning the roster.
    releaseProneCaptive: prey => releaseCaptive(prey, 'knocked prone midair'), // Called only by the shared prone transition; preserves position for physical descent.
    carryOwn: () => { const own = captured.size ? captured.get(deps.player) : null; if (own?.foreign) carryByCopy(deps.player, own); }, // Every frame, from js/combat/coop-combat.js: a follower's wildlife does not tick.
    liftRemote, hangOnCopy, dropFromCopy, remoteSlipped: bird => { const prey = bird?._tzFlight?.captive; return !!captured.get(prey)?.remote && releaseCaptive(prey, 'slipped'); },
    carrierOf: prey => captured.get(prey)?.bird || null, // Direct lookup for player draw placement.
    forEachCaptive: visit => { for (const [prey, record] of captured) visit(prey, record.bird); },
    owns: bird => !!(actors.has(bird) || window.TzatzulNestEncounter?.owns?.(bird)) && !!bird._tzFlight && bird.health > 0 && (!!bird.onPerch || bird._tzFlight.wandering) && !bird._knockbackLedgeFall && !bird._knockbackLedgeAir && !bird.prone && (!(bird.knockbackT > 0) || (bird._tzFlight.captive && bird.health > n(bird.maxHealth, 1) * .3)), // Indoor mothers share the canonical flight/body owner; no competing ground movement.
    resistsCarryKnockback: bird => !!bird?._tzFlight?.captive && bird.health > n(bird.maxHealth, 1) * .3 && !bird.prone, // Small hits do not drop a carried victim until the bird flees.
    sweptBodyHit, // Nest obstacles use the exact same continuous body sweep as prey contact.
    flightTargetBox: targetBox, // Trained flyers and boulder impacts share the arena's live target volume.
    flightBodyHalf: hitboxSize, // Nest collision preflight shares the real flying torso box instead of a guessed one.
    returnToRoost: returnHome, // Recovery uses the normal flight path after a genuine perch knock-off.
    beginNestDive: (bird,target) => bird?._tzNestMother === true && swoop(bird,target),
    advanceNestFlight: (bird,dt) => bird?._tzNestMother === true && advance(bird,Math.max(0,Math.min(.1,n(dt)))),
    __test: Object.freeze({ roosts, choosePrey, seekFood, swoop, returnHome, startCombatOrbit, capture, carryCaptive, releaseCaptive, terrainFlightProfile, flightHeightAt }),
  });
})();
