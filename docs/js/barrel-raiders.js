// Barrel raiders: bandits who come for a trade barrel on the move through the wilderness.
//
// They match the player: on foot if the player walks, on animals (nearly always voorg-asses) if the player rides or
// drives. Every one of them has a blasting flask: the flasker several, the rest one at a time (js/combat/combat-bandit.js
// tickFlaskCharges). With no flask ready they shoot; against a wagon the two nearest ride up and jump aboard instead
// (WagonPrototype.considerBoarder). Whoever gets hands on the barrel makes for the nearest bandit camp with it.
// Where it ends up from there belongs to js/persistent-burdens.js, which never lets it be lost.
//
// This module owns the party's roles and the theft. Their fighting is the ordinary bandit AI: game.js's hostile loop
// calls drive() and only hands movement over while a raider is after a loose barrel or running off with one.
(() => {
  'use strict';
  if (window.BarrelRaiders) return;
  const KIND = 'tradeBarrel';
  const RAID = Object.freeze({
    checkTiles: 12, chance: 0.07, emptyChance: 0.02, // Rolled each time the barrel has moved this far in the wild.
    graceTiles: 24, cooldownTiles: 150,              // Quiet after entering a map, and after a raid.
    deliverySafeTiles: 14, wagonNearTiles: 14,
    footSpawnTiles: 10, mountSpawnTiles: 14,
    boarders: 2, boardFromTiles: 3.2, grabAboardS: 4, grabGroundS: 0.8, grabReachTiles: 1.1, grabWagonTiles: 2, looseTiles: 26,
    mounts: [['voorg-ass', 0.85], ['nazgraku', 1]],
    mountedPace: 1.12, // Of whichever is faster: the wagon at a cruise, or the player's own animal.
    thiefPace: 0.82, vanishTiles: 46, giveUpS: 200, loseTiles: 40, stuckS: 9,
  });
  const TICK_S = 0.2;
  let deps = null, raid = null, clock = 0, area = '', travelled = 0, quiet = RAID.graceTiles, last = null, starting = false;
  const loose = new Set(); // Riderless animals running off.
  const debug = { raids: 0, stolen: 0, recovered: 0, lastError: null, lastSkip: null };

  const burdens = () => window.PersistentBurdens;
  const alive = c => c.health > 0 && !c._banditDisposed && !c._deathTransitionStarted && deps.hostileObjects.has(c);
  const isDown = c => !alive(c) || !!c.prone || !!c._downed;
  const tileDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const at = c => ({ x: c.x / deps.TILE, z: c.y / deps.TILE });
  const player = () => at(deps.player);
  const wagon = () => window.WagonPrototype;

  // The barrel the player has with them: { burden, record, how: 'held' | 'back' | 'wagon' } or null.
  function carriedBarrel() {
    const here = player();
    let personal = null, nearbyWagon = null; // Select actual riding cargo before a personal load only when aboard.
    for (const record of burdens()?.list?.() || []) {
      if (record.kind !== KIND) continue;
      const burden = burdens().live(record);
      if (!burden) continue;
      if (window.Shattercasks.isPlayerCarried(burden)) { personal ||= { burden, record, how: 'carried' }; continue; }
      if (burden.plinthSurfaceId !== 'wagon-bed') continue;
      const entry = wagon()?.cargoEntries?.().find(item => item.burden === burden);
      if (entry && tileDistance(entry, here) <= RAID.wagonNearTiles) nearbyWagon ||= { burden, record, how: 'wagon' };
    }
    return (wagon()?.location?.aboard && nearbyWagon) || personal || nearbyWagon;
  }
  const playerMounted = () => (window.Mounts?.rideState || 'none') !== 'none' || !!wagon()?.location?.aboard;

  // ── Springing one ────────────────────────────────────────────────────
  function blockedReason(zoneId) {
    if (!deps.isZoneArea(zoneId)) return 'not wilderness';
    if (window.TothalBlizzard?.isShelteringFor?.(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId)) return 'sheltering';
    if (deps.isPlayerInCombat()) return 'already fighting';
    const here = player();
    for (const id of ['omgurkuChief', 'porakanekiChief', 'ikmcDepotA', 'slagothimPost']) {
      const point = window.BurdenDeliveries?.where?.(id);
      if (point?.area === zoneId && tileDistance(point, here) < RAID.deliverySafeTiles) return 'near a delivery point';
    }
    return null;
  }
  // Open ground in view of the road: ahead or behind for riders, any side on foot.
  function spawnSpots(count, distance, spacing) {
    const here = player(), out = [], ground = deps.groundY(here.x, here.z);
    const heading = Math.atan2(deps.player.vy || 0, deps.player.vx || 0), start = heading + (deps.random() < 0.5 ? 0 : Math.PI);
    for (let i = 0; i < 40 && !out.length; i++) {
      const angle = start + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.32, d = distance + (i % 3) * 1.5;
      const x = here.x + Math.cos(angle) * d, z = here.z + Math.sin(angle) * d;
      if (!deps.walkable(Math.floor(x), Math.floor(z)) || Math.abs(deps.groundY(x, z) - ground) > 0.9) continue;
      for (let j = 0; j < 30 && out.length < count; j++) { // The rest of the party around the first.
        const a = j * 2.4, r = Math.sqrt(j) * spacing, sx = x + Math.cos(a) * r, sz = z + Math.sin(a) * r;
        if (deps.walkable(Math.floor(sx), Math.floor(sz)) && Math.abs(deps.groundY(sx, sz) - ground) <= 0.9) out.push({ x: sx, z: sz });
      }
      if (out.length < Math.min(3, count)) out.length = 0;
    }
    return out;
  }
  async function start({ mounted = playerMounted(), tier = null, count = null } = {}) {
    if (raid || starting || !deps) return null;
    starting = true;
    const zoneId = deps.getArea();
    try {
      const here = player(), camp = burdens().nearestCamp(zoneId, here.x, here.z);
      const danger = Math.max(0, Math.min(7, Math.floor(tier ?? camp?.tier ?? 0)));
      const around = mounted ? [RAID.mountSpawnTiles, 1.7] : [RAID.footSpawnTiles, 1]; // How far off, and how loose a bunch.
      const wagonSize = 3 + (danger >= 3 ? 1 : 0) + (danger >= 6 ? 1 : 0); // Existing full raid sizes.
      const portable = carriedBarrel()?.how === 'carried'; // Same encounter checks; smaller crew for a personal load.
      const size = count || (portable ? Math.ceil(wagonSize / 2) : wagonSize);
      const spots = spawnSpots(size, ...around);
      if (!spots.length) { debug.lastSkip = 'no open ground'; return null; }
      const base = camp?.cfg || await window.BanditCombat.loadGangConfig();
      const cfg = { ...base, rangedWeaponChanceByRank: { ...base.rangedWeaponChanceByRank, grunt: 1, lieutenant: 1, flasker: 1 } };
      const party = raid = { zoneId, mounted, members: [], thief: null, burden: null, recordId: null, time: 0, phase: 'attack', camp };
      const animal = () => { const roll = deps.random(); return RAID.mounts.find(([, upTo]) => roll < upTo)[0]; };
      const built = [];
      for (let i = 0; i < spots.length; i++) {
        const rank = i === 0 ? 'flasker' : i === 1 && danger >= 4 ? 'lieutenant' : 'grunt';
        const c = await window.BanditCombat.makeEntity(cfg, rank, danger, spots[i].x * deps.TILE, spots[i].z * deps.TILE, {
          zoneId, mountSpecies: mounted ? animal() : null,
          ...(rank === 'flasker' ? {} : { defOverride: { banditFlaskLoadout: ['blastingFlask'] } }),
          extra: { state: 'idle', isAmbushBandit: true, isBarrelRaider: true, _holdBoarding: true, ruinWaveAwareness: true },
        });
        if (!c) continue;
        c.avatarRef.group.visible = false; if (c.groundShadow) c.groundShadow.visible = false;
        built.push(c);
        if (deps.getArea() !== zoneId) break;
        prepare(c, mounted, danger);
      }
      // Portraits take a while, and the barrel has moved on: the party appears together, around where it is now.
      const place = built.length && deps.getArea() === zoneId && carriedBarrel() ? spawnSpots(built.length, ...around) : [];
      if (!place.length || raid !== party) {
        for (const c of built) window.BanditCombat.discardEntity?.(c);
        if (raid === party) raid = null;
        return null;
      }
      built.forEach((c, i) => {
        const spot = place[i % place.length];
        c.x = c.homeX = spot.x * deps.TILE; c.y = c.homeY = spot.z * deps.TILE;
        c.avatarRef.group.visible = true; if (c.groundShadow) c.groundShadow.visible = true;
        deps.hostileObjects.add(c);
        party.members.push(c);
      });
      debug.raids++;
      deps.showToast(mounted ? 'Bandits ride in after your barrel!' : 'Bandits want your barrel!', false);
      return party;
    } catch (error) { debug.lastError = String(error?.stack || error); raid = null; return null; }
    finally { starting = false; }
  }
  function prepare(c, mounted, tier) {
    const def = c.def;
    if (c.banditRank !== 'flasker') {
      def.banditFlaskLoadout = ['blastingFlask'];
      def.banditFlaskPotencyTier = Math.floor(tier * 4 / 7);
    } else if (!def.banditFlaskLoadout.includes('blastingFlask')) def.banditFlaskLoadout = ['blastingFlask', ...def.banditFlaskLoadout.slice(1)];
    c._banditFlaskCooldownT = 0.8 + deps.random() * 2.2; // Not all in the same breath.
    def.leashRangePx = RAID.loseTiles * deps.TILE;
    def.aggroRangePx = 24 * deps.TILE;
    if (!mounted) return;
    c._footSpeeds = { moveSpeed: def.moveSpeed, chaseSpeed: def.chaseSpeed };
    const pace = Math.max((wagon()?.location?.cruiseSpeed || window.VehicleDefs?.wagon?.cruiseSpeed || 4.7) * deps.TILE, window.Mounts?.mountedTopSpeedPxS?.() || 0) * RAID.mountedPace;
    def.moveSpeed = Math.max(def.moveSpeed * 1.4, pace * 0.8);
    def.chaseSpeed = Math.max(def.chaseSpeed * 1.4, pace);
    c.onDismount = freeAnimal;
    void window.BanditCombat.prepareDismount(c);
  }
  // The riderless animal bolts, and is gone once nobody is near it.
  function freeAnimal(c, mount) {
    const animal = deps.makeCreatureEntity(mount.species, c.x, c.y, { genotype: mount.genotype || undefined });
    if (!animal) return;
    const here = player(), away = Math.atan2(c.y / deps.TILE - here.z, c.x / deps.TILE - here.x) + (deps.random() - 0.5);
    animal.homeX = c.x + Math.cos(away) * 60 * deps.TILE; animal.homeY = c.y + Math.sin(away) * 60 * deps.TILE;
    animal.state = 'fleeing-low-health'; animal.facing = c.facing;
    animal._looseMountUntil = performance.now() + 30000;
    deps.hostileObjects.add(animal);
    loose.add(animal);
  }
  function tendLooseAnimals() {
    const here = player();
    for (const animal of loose) {
      if (!deps.hostileObjects.has(animal) || !(animal.health > 0)) { loose.delete(animal); continue; }
      if (tileDistance(at(animal), here) < 26 && performance.now() < animal._looseMountUntil) { animal.state = 'fleeing-low-health'; continue; }
      if (tileDistance(at(animal), here) < 9) continue;
      loose.delete(animal); deps.hostileObjects.delete(animal); deps.despawnCreature(animal);
    }
  }

  // ── The theft ────────────────────────────────────────────────────────
  function stopFighting(c) {
    c._banditAction?.cancel?.(); c._banditAction = null; c._banditPreparedCharge = null; c.telegraphState = null;
    window.BanditCombat?.cancelLunge?.(c);
  }
  const committed = c => !!(c._banditAction || c._rangedAction || c._banditFlaskActionActive || c._wagonBoarding);
  function take(c, burden) {
    if (burden.plinthSurfaceId === 'wagon-bed' && !wagon()?.releaseCargo?.(burden)) return false;
    if (!window.Shattercasks.handToCarrier(burden, c)) return false;
    stopFighting(c);
    raid.thief = c; raid.burden = burden; raid.recordId = burden.payloadId; raid.phase = 'flee'; raid.fleeing = { from: at(c), time: 0 };
    c._raidGrab = null; c._raidBurden = burden;
    if (c._wagonAboard) c._hopOffWagon = true;
    debug.stolen++;
    deps.showToast('A bandit has your barrel! Bring them down before they reach their camp.', false);
    return true;
  }
  function drop(c) {
    const burden = c._raidBurden, here = at(c);
    c._raidBurden = null;
    if (raid?.thief === c) { raid.thief = null; raid.phase = 'attack'; }
    if (burden && !burden.exploded && burden.enemyCarrier === c) window.Shattercasks.setDownAt(burden, here.x, here.z);
  }
  // Out of reach: the barrel is at their camp now, seen or not.
  function getAway(c, zoneId, arrived) {
    const burden = c._raidBurden, record = burdens().recordOf(burden) || burdens().get(raid?.recordId), here = at(c);
    const camp = burdens().nearestCamp(zoneId, here.x, here.z);
    c._raidBurden = null;
    if (!record) return finish();
    const outside = arrived && camp && !burdens().campInterior(camp);
    if (outside && window.Shattercasks.setDownAt(burden, here.x, here.z)) {
      burdens().leaveAtCamp(record, camp, { area: zoneId, x: burden.group.position.x, z: burden.group.position.z });
    } else {
      burdens().discardModel(record.id);
      burdens().leaveAtCamp(record, camp);
    }
    deps.showToast(camp ? 'Your barrel is at a bandit camp. It will still be there.' : 'The bandits got away with your barrel.', false);
    finish();
  }
  // Survivors go back to being ordinary bandits, and drift off when left behind.
  function finish() {
    if (!raid) return;
    for (const c of raid.members) { c._raidGrab = null; c._raidBoarder = false; c._holdBoarding = true; c._raidLeaving = true; if (c._raidBurden) drop(c); }
    leaving.push(...raid.members.filter(alive));
    raid = null; quiet = RAID.cooldownTiles;
  }
  const leaving = [];
  function tendLeavers() {
    const here = player();
    for (let i = leaving.length - 1; i >= 0; i--) {
      const c = leaving[i];
      if (alive(c) && tileDistance(at(c), here) < 30) continue;
      leaving.splice(i, 1);
      if (alive(c)) { deps.hostileObjects.delete(c); deps.despawnCreature(c); }
    }
  }

  function assignRoles(step) {
    const onWagon = !!wagon()?.location?.aboard;
    const active = raid.members.filter(c => !isDown(c)), here = player();
    // Two at a time go for the wagon; the rest keep their distance and shoot.
    const boarding = active.filter(c => c._wagonAboard || c._wagonBoarding || c._raidBoarder);
    for (const c of boarding) if (!onWagon) c._raidBoarder = false;
    if (onWagon) {
      const free = active.filter(c => !boarding.includes(c) && c !== raid.thief && (c._banditFlaskCharges === 0 || tileDistance(at(c), here) < RAID.boardFromTiles)) // Nothing left to throw, or too close to throw it.
        .sort((a, b) => tileDistance(at(a), here) - tileDistance(at(b), here));
      while (boarding.length < RAID.boarders && free.length) { const c = free.shift(); c._raidBoarder = true; boarding.push(c); }
    }
    for (const c of raid.members) c._holdBoarding = !c._raidBoarder;
    if (raid.thief) return;

    // Aboard with the barrel at their feet.
    const cargo = wagon()?.cargoEntries?.().find(entry => burdens().recordOf(entry.burden)?.kind === KIND);
    for (const c of active) {
      if (!cargo || !c._wagonAboard || c.knockbackT > 0) { c._raidAboardS = 0; continue; }
      c._raidAboardS = (c._raidAboardS || 0) + step;
      if (c._raidAboardS >= RAID.grabAboardS && !committed(c) && take(c, cargo.burden)) return;
    }
    // One lying about, or in a wagon nobody is minding: the nearest goes for it.
    const unattended = cargo && !wagon()?.location?.aboard ? cargo : null;
    const dropped = burdens().list().filter(record => record.kind === KIND).map(record => burdens().live(record))
      .find(burden => burden && !burden.carried && !burden.plinthAttached && burden.mapId === raid.zoneId && !burden.flying && tileDistance(burden.group.position, here) < RAID.looseTiles);
    const target = unattended?.burden || dropped, spot = unattended || dropped?.group.position;
    let runner = active.find(c => c._raidGrab === target && !c._wagonAboard) || null;
    if (target && !runner) runner = active.filter(c => !c._wagonAboard && !committed(c)).sort((a, b) => tileDistance(at(a), spot) - tileDistance(at(b), spot))[0] || null;
    for (const c of raid.members) if (c !== runner || !target) { c._raidGrab = null; c._raidGrabS = 0; }
    if (!runner || !target) return;
    if (!runner._raidGrab) stopFighting(runner);
    runner._raidGrab = target; runner._raidGrabAt = { x: spot.x, z: spot.z, reach: unattended ? RAID.grabWagonTiles : RAID.grabReachTiles };
    const close = tileDistance(at(runner), spot) <= runner._raidGrabAt.reach;
    runner._raidGrabS = close && !(runner.knockbackT > 0) ? (runner._raidGrabS || 0) + step : 0;
    if (runner._raidGrabS >= RAID.grabGroundS) take(runner, target);
  }

  function tickRaid(step) {
    const zoneId = deps.getArea();
    if (starting) return; // Still gathering, out of sight.
    raid.time += step;
    if (zoneId !== raid.zoneId) {
      const thief = raid.thief;
      if (thief) getAway(thief, raid.zoneId, false);
      raid = null; quiet = RAID.graceTiles; leaving.length = 0;
      return;
    }
    if (raid.thief && isDown(raid.thief)) { drop(raid.thief); debug.recovered++; }
    if (raid.members.length && !raid.members.some(alive)) { if (!starting) finish(); return; }
    // Knocked flat, the player loses hold of it.
    const mine = carriedBarrel();
    if (deps.player.prone || window.PlayerDowned?.isDowned?.()) {
      const here = player();
      for (const record of burdens().list()) {
        if (record.kind !== KIND) continue;
        const burden = burdens().live(record);
        if (window.Shattercasks.isPlayerCarried(burden)) window.Shattercasks.setDownAt(burden, here.x, here.z);
      }
    }
    const { thief } = raid;
    if (thief) {
      const here = at(thief), camp = burdens().nearestCamp(zoneId, here.x, here.z);
      const site = camp?.instance?.site, reach = site ? Math.max(site.w, site.h) / 2 + 1.5 : 3;
      if (camp && tileDistance(burdens().campCentre(camp), here) <= reach) return getAway(thief, zoneId, true);
      const run = raid.fleeing;
      if (tileDistance(run.from, here) > 1.5) { run.from = here; run.time = 0; } else run.time += step;
      if (tileDistance(here, player()) > RAID.vanishTiles || (run.time > RAID.stuckS && tileDistance(here, player()) > 14)) return getAway(thief, zoneId, false);
      return;
    }
    if (raid.time > RAID.giveUpS || (!mine && !raid.members.some(c => alive(c) && tileDistance(at(c), player()) < RAID.loseTiles))) return finish();
    for (const c of raid.members) {
      c.homeX = deps.player.x; c.homeY = deps.player.y; // They follow the barrel, not a campfire.
      if (['idle', 'return'].includes(c.state) && !isDown(c)) { c.state = 'chase'; c.targetPlayer = deps.player; } // And they know exactly who has it.
    }
    assignRoles(step);
  }

  function tick({ deltaMs }) {
    if (!deps?.ready?.() || deps.paused()) return;
    if (raid?.thief?._raidBurden && !isDown(raid.thief)) carryPose(raid.thief);
    clock += deltaMs / 1000;
    if (clock < TICK_S) return;
    const step = clock; clock = 0;
    if (loose.size) tendLooseAnimals();
    if (leaving.length) tendLeavers();
    if (raid) return tickRaid(step);
    const zoneId = deps.getArea();
    if (zoneId !== area) { area = zoneId; travelled = 0; quiet = Math.max(quiet, RAID.graceTiles); last = null; leaving.length = 0; loose.clear(); }
    if (!deps.isZoneArea(zoneId)) return;
    const barrel = carriedBarrel(), here = player();
    const moved = last ? Math.min(3, tileDistance(last, here)) : 0;
    last = here;
    if (quiet > 0) { quiet -= moved; return; }
    if (!barrel) return;
    travelled += moved;
    if (travelled < RAID.checkTiles) return;
    travelled = 0;
    if (deps.random() >= (window.TradeBarrels?.count?.(barrel.record) ? RAID.chance : RAID.emptyChance)) return;
    debug.lastSkip = blockedReason(zoneId);
    if (!debug.lastSkip) void start();
  }

  // In both arms, against the chest; over the animal's neck for a rider.
  function carryPose(c) {
    const group = c.avatarRef?.group;
    if (!group || !c._raidBurden?.group) return;
    const floor = group.position.y - (c.halfHeight || 0), mounted = !!c.avatarRef.riderMount, reach = mounted ? 0.42 : 0.34;
    c._raidBurden.group.position.set(group.position.x + Math.cos(c.facing || 0) * reach, floor + (mounted ? window.BanditCombat.saddleHeight(c) + 0.12 : 0.42), group.position.z + Math.sin(c.facing || 0) * reach);
  }
  // From game.js's hostile loop: { moving, aimAngle } while a raider is fetching, running or coming round an obstacle, null to fight as usual.
  function drive(c, dt) {
    if (!raid || c._wagonAboard || c._wagonBoarding) return null;
    if (c._raidBurden) {
      const here = at(c), camp = burdens().nearestCamp(raid.zoneId, here.x, here.z), away = player();
      const goal = camp ? burdens().campCentre(camp) : { x: here.x * 2 - away.x, z: here.z * 2 - away.z }; // Nowhere to go: anywhere but here.
      const moving = deps.travel(c, goal.x * deps.TILE, goal.z * deps.TILE, c.def.chaseSpeed * RAID.thiefPace, dt);
      return { moving, aimAngle: moving ? deps.travelAim(c) : c.facing || 0 };
    }
    if (committed(c)) return null;
    if (!c._raidGrab) { // Lost sight behind a bank or a wall: come round it, rather than stand looking.
      if (c.state !== 'searching' || Math.hypot(c.x - deps.player.x, c.y - deps.player.y) < 3 * deps.TILE) return null;
      const moving = deps.travel(c, deps.player.x, deps.player.y, c.def.chaseSpeed, dt);
      return moving ? { moving, aimAngle: deps.travelAim(c) } : null;
    }
    const spot = c._raidGrabAt, here = at(c), aimAngle = Math.atan2(spot.z - here.z, spot.x - here.x);
    if (tileDistance(spot, here) <= spot.reach * 0.8) return { moving: false, aimAngle };
    return { moving: deps.travel(c, spot.x * deps.TILE, spot.z * deps.TILE, c.def.chaseSpeed, dt), aimAngle };
  }

  function init(injected) {
    deps = { random: Math.random, ...injected };
    window.RuntimeFrameScheduler?.register?.('barrel-raiders', tick, { phase: 'pre-render', owner: 'BarrelRaiders', description: 'Bandits who ambush a trade barrel on the road and carry it off.' });
  }
  const debugSnapshot = () => ({ ...debug, quiet, travelled, raid: raid && { zoneId: raid.zoneId, mounted: raid.mounted, phase: raid.phase, time: raid.time, thief: raid.thief?.id || null,
    members: raid.members.map(c => ({ id: c.id, rank: c.banditRank, alive: alive(c), mounted: !!c.avatarRef?.riderMount, canDismount: window.BanditCombat.canDismount(c), charges: c._banditFlaskCharges ?? null, boarder: !!c._raidBoarder, aboard: !!c._wagonAboard, grab: !!c._raidGrab, state: c.state, x: +(c.x / deps.TILE).toFixed(1), z: +(c.y / deps.TILE).toFixed(1) })) } });
  window.BarrelRaiders = Object.freeze({ RAID, init, start, tick, drive, take: (c, burden) => (raid ? take(c, burden) : false), get raid() { return raid; }, debugSnapshot });
  window.DevCompanion?.registerStateProvider?.('barrelRaiders', debugSnapshot);
})();
