// RuinEncounters — timed pressure around an objective, built from pieces that already exist.
//
// An encounter is: spawners (places enemies come from), a schedule (what comes out and when), and an
// objective that decides success or failure. The first objective is *defend a key statue while a plinth
// presses*:
//   * the encounter arms when a statue sits on the burden plinth and the press begins; it runs on the
//     plinth's own clock, so the press duration IS the encounter length;
//   * skeletons come out of the spawner pillars and go for the player: they distract;
//   * demolitionists (MinionCombat.makeDemolitionist, ruin-only) are pointed at the statue instead; each
//     carries a live 28-second Witch-bomb, plants it without resetting the fuse, and returns to its rubble to rearm
//     (HronalWitchBombs.dropEnemyBomb). The bomb is an ordinary burden: the player can pick it up and throw
//     it away or strike it away with a weapon, or its fuse expires. Any blast reaching the statue destroys it;
//   * success: the plinth finishes pressing (its completion channel fires and whatever it unlocks opens);
//   * failure: the statue is lost; the press reverses, enemies are cleared, the key-statue dispenser gives
//     the player another, and the encounter re-arms for another try.
//
// Everything is data: the layout solver (RuinSolver) produces { spawners, schedule } and a composer hands them
// in. Behaviors are registered by kind (registerEnemyKind), so new enemies take part without changing this file.
// Time is the encounter's own clock (dt from the local hostile simulation), never wall time.
//
// Events (WorldEvents, scoped to the map): 'encounter:armed', 'encounter:start', 'encounter:spawn',
// 'encounter:plant', 'encounter:statue-destroyed', 'encounter:success', 'encounter:failed'.
(() => {
  'use strict';
  if (window.RuinEncounters?.installed) return;

  const CONFIG = {
    skeletonAggroMinTiles: 18, // Wave skeletons should notice players across the defense chamber.
    skeletonAggroMarginTiles: 6, // Extend the radius past the farthest authored spawner.
    plantRangeTiles: 1.6,      // Leave 0.8 tiles of blast-radius margin for the carried sphere's offset and statue height.
    carrierFuseSeconds: window.HronalWitchBombs?.ENEMY_FUSE_SECONDS ?? 28, // Same live fuse as Skeeri; starts at bomb creation.
    emergeSeconds: 0.9,        // a spawned enemy is held (no AI) for this long while it comes out of its pillar
    maxAlive: 8,               // enemies alive at once, across the encounter
    plantRingTiles: 1.35,     // Bombs are set down around the statue, inside plantRangeTiles, never all on one spot.
    plantArriveTiles: 0.3,
    plantStallSeconds: 1,     // A carrier that cannot reach its spot plants from wherever it is in range.
    returnRangeTiles: 1.6, // Rearm beside the solid rubble footprint, not inside its collision.
    rearmRetrySeconds: .5, // Bound retries when an asset or spawn is temporarily unavailable.
    proxyFacing: 0,
  };
  const encounters = new Map();
  const kinds = new Map();   // enemy kind -> { spawn(encounter, entry, spawner), update?(encounter, enemy, dt), dispose? }
  let serial = 0;

  const deps = () => window.Combat?.deps || null;
  const TILE = () => Number(deps()?.TILE) || 64;
  const emit = (type, payload) => window.WorldEvents?.emit?.(type, payload);
  const dist = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

  // ---------------------------------------------------------------- enemy kinds
  function disposeEntity(entity) {
    if (!entity) return;
    deps()?.hostileObjects?.delete?.(entity);
    if (deps()?.despawnCreature) return deps().despawnCreature(entity);
    if (window.CreaturePresentationDisposal?.release(entity)) return;
    entity.avatarRef?.group?.parent?.remove?.(entity.avatarRef.group);
    entity.groundShadow?.parent?.remove?.(entity.groundShadow);
    entity._banditToolHolder?.parent?.remove?.(entity._banditToolHolder);
    entity._banditRangedToolHolder?.parent?.remove?.(entity._banditRangedToolHolder);
    entity.avatarRef?.dispose?.();
  }
  function spawnOptions(enc, spawner) {
    const t = TILE(), g = window.GridTileAccessors;
    return { x: spawner.x * t, y: spawner.z * t, zoneId: enc.mapId, scene: g?.getActiveScene?.(), grid: g?.getActiveGrid?.(), cols: g?.getActiveCols?.(), rows: g?.getActiveRows?.(),
      extra: { homeX: spawner.x * t, homeY: spawner.z * t, state: 'idle', ruinEncounterId: enc.id, ruinNoLoot:enc.noLoot===true } }; // Preserve the test-room reward policy through asynchronous enemy creation.
  }
  function attachSurface(enc, entity) {
    if (typeof enc.surfaceY !== 'function') return;
    const t = TILE();
    entity.surfaceYOverride = () => { const y = Number(enc.surfaceY(entity.x / t, entity.y / t)); return Number.isFinite(y) ? y : NaN; };
  }

  // Building a skeleton (portrait, rig, first draw) costs a long frame, and a wave asks for several at once. They
  // are built one after another, some drawn frames apart, so a wave arrives as small hitches instead of one long
  // freeze. Where nothing draws (headless tests) there is no frame to protect and they are not spaced.
  const SPAWN_GAP_FRAMES = 15;
  let spawnGate = Promise.resolve();
  function afterFrames(count) {
    if (typeof window.requestAnimationFrame !== 'function') return Promise.resolve();
    return new Promise(done => { const step = () => (count-- > 0 ? window.requestAnimationFrame(step) : done()); step(); });
  }
  function spawnTurn() {
    const mine = spawnGate;
    spawnGate = mine.then(() => afterFrames(SPAWN_GAP_FRAMES));
    return mine;
  }
  registerEnemyKind('skeleton', {
    async spawn(enc, entry, spawner) {
      await spawnTurn();
      const o = spawnOptions(enc, spawner);
      const statue=enc.statuePoint(); // Face the defense objective at spawn rather than an arbitrary compass direction.
      const roomSpan=Math.max(0,...enc.spawners.map(other=>dist(spawner.x,spawner.z,other.x,other.z)),statue?dist(spawner.x,spawner.z,statue.x,statue.z):0);
      const radius=Math.max(CONFIG.skeletonAggroMinTiles,roomSpan+CONFIG.skeletonAggroMarginTiles)*TILE(); // Per-entity radius scales with authored room geometry.
      const defOverride={aggroRangePx:radius,leashRangePx:radius*1.5};
      o.extra.ruinWaveAwareness=true; // Wave guards notice a visible intruder from any bearing, not through walls.
      if(statue)o.extra.facing=Math.atan2(statue.z-spawner.z,statue.x-spawner.x);
      return window.MinionCombat?.makeEntity?.({ speciesId: 'harlyao-skeleton', name: 'Harlyao Skeleton', tier: enc.tier, weaponMetalKey: 'nativeCopper', ...o, defOverride });
    },
  });
  // One pending creation per carrier; late completions are discarded after death or encounter teardown.
  function rearmDemolitionist(enc, enemy) {
    if (enemy.rearming || enc.clock < (enemy.retryRearmAt || 0)) return;
    const e = enemy.entity, api = window.HronalWitchBombs; // Shared Burden factory owns fuse birth and hand attachment.
    if (!api?.spawnCarriedByEnemy) return;
    enemy.rearming = true;
    const attempt = enc.attempt; // Guards asynchronous creation across resets and reused encounter IDs.
    const active = () => encounters.get(enc.id) === enc && enc.state === 'running' && enc.attempt === attempt && enc.enemies.includes(enemy) && e.health > 0;
    const canAttach = () => active() && demolitionistCanAct(e) && (!enemy.released || atRubble(enemy)); // Recheck after asynchronous asset construction.
    const forget = bomb => enc.liveBombs.delete(bomb); // Player pickup transfers ownership; loss retires the tracked bomb.
    Promise.resolve().then(() => canAttach() ? api.spawnCarriedByEnemy(e, {
      mapId: enc.mapId, fuseSeconds: CONFIG.carrierFuseSeconds, canAttach, onLost: forget, onPickup: forget,
    }) : null).then(bomb => {
      if (!canAttach()) {
        if (bomb && bomb.enemyCarrier === e) window.Shattercasks?.discardBurden?.(bomb);
        return;
      }
      if (!bomb || bomb.exploded || bomb.enemyCarrier !== e) return;
      enc.liveBombs.add(bomb);
      enemy.bomb = bomb;
      enemy.phase = 'delivery';
      enemy.planted = false;
      enemy.plantSpot = null;
      enc.stats.rearmed += enemy.hasArmed ? 1 : 0;
      enemy.hasArmed = true;
    }).catch(error => console.warn('[RuinEncounters] demolitionist rearm failed', error)).finally(() => {
      enemy.rearming = false;
      enemy.retryRearmAt = enc.clock + CONFIG.rearmRetrySeconds;
    });
  }
  function demolitionistCanAct(e) {
    return !e.prone && !e._downed && !e.tzatzulCapturedBy && !(e.knockbackT > 0) && !e.dodging && !e._enemyDodge && !window.Combat?.isStaggered?.(e);
  }
  // Pick the side of the statue farthest from every bomb already down and every other carrier's target.
  function pickPlantSpot(enc, enemy, statue) {
    const t = TILE(), canOccupy = deps()?.canOccupyAt;
    const taken = enc.enemies.filter(other => other !== enemy && other.phase === 'delivery' && other.plantSpot).map(other => other.plantSpot);
    for (const bomb of enc.liveBombs) {
      const p = !bomb.exploded && !bomb.carried && !bomb.enemyCarrier && bomb.group?.position;
      if (p) taken.push({ x: p.x, z: p.z });
    }
    if (enemy.lastPlant) taken.push(enemy.lastPlant);
    const turn = Math.random() * Math.PI * 2;
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < 10; i++) {
      const a = turn + i / 10 * Math.PI * 2;
      const spot = { x: statue.x + Math.cos(a) * CONFIG.plantRingTiles, z: statue.z + Math.sin(a) * CONFIG.plantRingTiles };
      if (canOccupy && !canOccupy(spot.x * t, spot.z * t, t * .3)) continue;
      const score = Math.min(9, ...taken.map(p => dist(spot.x, spot.z, p.x, p.z))) + Math.random() * .3;
      if (score > bestScore) { best = spot; bestScore = score; }
    }
    return best || { x: statue.x, z: statue.z };
  }
  function atRubble(enemy) {
    const e = enemy.entity, home = enemy.homeProxy; // Arrival radius is shared with asynchronous rearm validation.
    return !!home && dist(e.x, e.y, home.x, home.y) <= CONFIG.returnRangeTiles * TILE();
  }
  registerEnemyKind('demolitionist', {
    async spawn(enc, entry, spawner) {
      const o = spawnOptions(enc, spawner);
      o.extra.ruinEncounterOwnsBomb = true; // Prevent duplicate creation by BanditCombat.
      return window.MinionCombat?.makeDemolitionist?.({ ruinEncounter: true, tier: enc.tier, witchBombFuseSeconds: CONFIG.carrierFuseSeconds, ...o });
    },
    init(enc, enemy) {
      enemy.phase = 'return';
      const home = enc.spawners[enemy.spawner], t = TILE(); // Original rubble, not another wave's spawner.
      enemy.homeProxy = { ...enc.proxy, id: enc.id + '_rubble_' + enemy.entity.id, x: home.x * t, y: home.z * t,
        creatureKey: 'encounterRubbleProxy', isDemolitionistReturn: true };
      rearmDemolitionist(enc, enemy); // First fuse begins before the emergence delay.
    },
    readyToRelease(enc, enemy) {
      if (enemy.bomb && !enemy.bomb.exploded && enemy.bomb.enemyCarrier === enemy.entity) return true;
      // An unusually slow or failed first asset load cannot release an unarmed carrier.
      rearmDemolitionist(enc, enemy);
      return false;
    },
    update(enc, enemy, dt) {
      const e = enemy.entity, statue = enc.statuePoint();
      if (!statue) return;
      const t = TILE(), bomb = enemy.bomb; // Avoid scanning all active Burdens every frame.
      if (enemy.phase === 'delivery' && (!bomb || bomb.exploded || bomb.enemyCarrier !== e)) {
        enemy.bomb = null;
        enemy.phase = 'return'; // A stolen, lost or expired bomb also requires returning to rubble.
      }
      e.targetPlayer = null;
      e.state = 'chase';
      if (enemy.phase === 'return') {
        e._chunkCombatTarget = enemy.homeProxy;
        if (demolitionistCanAct(e) && atRubble(enemy)) {
          e.vx = e.vy = 0;
          rearmDemolitionist(enc, enemy);
        }
        return;
      }
      const spot = enemy.plantSpot ||= pickPlantSpot(enc, enemy, statue);
      const target = enemy.plantProxy ||= { ...enc.proxy, id: enc.id + '_plant_' + e.id, creatureKey: 'encounterPlantProxy', arriveTiles: CONFIG.plantArriveTiles };
      target.x = spot.x * t; target.y = spot.z * t;
      e._chunkCombatTarget = target;
      const moved = enemy.lastAt ? dist(e.x, e.y, enemy.lastAt.x, enemy.lastAt.y) / t : Infinity;
      enemy.lastAt = { x: e.x, y: e.y };
      enemy.stalledS = demolitionistCanAct(e) && moved < .2 * (dt || 0) ? (enemy.stalledS || 0) + (dt || 0) : 0;
      const arrived = dist(e.x / t, e.y / t, spot.x, spot.z) <= CONFIG.plantArriveTiles + .05 || enemy.stalledS >= CONFIG.plantStallSeconds;
      const fuseExpired = performance.now() - bomb.spawnedAtMs >= bomb.fuseSeconds * 1000; // Encounter updates can run before the shared Burden tick.
      if (!fuseExpired && demolitionistCanAct(e) && arrived && dist(e.x / t, e.y / t, statue.x, statue.z) <= CONFIG.plantRangeTiles) {
        if (window.HronalWitchBombs?.dropEnemyBomb?.(bomb)) {
          // Preserve spawnedAtMs and fuseSeconds: the original live fuse keeps running.
          enemy.bomb = null;
          enemy.phase = 'return';
          enemy.planted = true;
          enemy.lastPlant = spot;
          enemy.plantSpot = enemy.lastAt = null;
          enemy.stalledS = 0;
          e._chunkCombatTarget = enemy.homeProxy;
          e.vx = e.vy = 0;
          enc.stats.planted++;
          emit('encounter:plant', { scope: enc.mapId, encounterId: enc.id, bombId: bomb.id, fuseSeconds: bomb.fuseSeconds, x: statue.x, z: statue.z });
        }
      }
    },
    dispose(enc, enemy) {
      const bomb = enemy.bomb; // Teardown discards a still-owned hand bomb, not a planted or stolen one.
      if (bomb?.enemyCarrier === enemy.entity) window.Shattercasks?.discardBurden?.(bomb);
    },
  });
  function registerEnemyKind(kind, impl) { kinds.set(String(kind), impl); return impl; }

  // ---------------------------------------------------------------- the defend objective's view of the world
  const plinthNode = enc => window.FurniturePuzzleRuntime?.getNode?.(enc.mapId, enc.objective.plinthId) || null;
  function plinthState(enc) {
    const node = plinthNode(enc);
    if (!node) return { present: false };
    const payload = node.userData?.burdenPlatePayload || null;
    const seated = !!payload && !payload.exploded && !!payload.group?.parent && payload.group.parent === node.userData?.burdenPlateAnchor;
    return { present: true, node, payload, seated, complete: !!node.userData?.burdenPlateComplete, progress: Number(node.userData?.puzzleProgress) || 0 };
  }

  // ---------------------------------------------------------------- encounters
  // options: { id?, mapId, objective:{ type:'defend', plinthId, fragileStatue? }, spawners:[{x,z,facing?}], schedule:[{t,kind,count,spawner}],
  //            tier?, maxAlive?, surfaceY?(x,z), retry? }
  function create(options = {}) {
    const id = String(options.id || ('encounter_' + (++serial)));
    if (encounters.has(id)) remove(id);
    const enc = {
      id, roomId:String(options.roomId||''), mapId: String(options.mapId || window.GridTileAccessors?.getCurrentArea?.() || ''), objective: { fragileStatue: true, ...options.objective },
      spawners: (options.spawners || []).map((s, i) => ({ index: i, x: Number(s.x), z: Number(s.z), facing: s.facing || null })),
      schedule: [...(options.schedule || [])].sort((a, b) => a.t - b.t), tier: Number(options.tier) || 0, maxAlive: Number(options.maxAlive) || CONFIG.maxAlive,
      surfaceY: options.surfaceY || null, retry: options.retry !== false, noLoot:options.noLoot===true, // An encounter only suppresses loot when explicitly requested.
      state: 'waiting', clock: 0, next: 0, enemies: [], liveBombs: new Set(), pending: 0, attempt: 0, stats: { spawned: 0, planted: 0, rearmed: 0, skippedForCap: 0, failures: 0, successes: 0 }, // Attempt identity isolates asynchronous enemy builds across retries.
      proxy: { id: id + '_statue_proxy', x: 0, y: 0, health: 1e9, maxHealth: 1e9, areaId: String(options.mapId || ''), creatureKey: 'encounterStatueProxy', invulnUntil: Infinity, isEncounterProxy: true, facing: CONFIG.proxyFacing, angle: 0 },
      statuePoint() { const p = plinthState(this).payload; if (!p?.group) return null; const v = p.group.getWorldPosition ? p.group.getWorldPosition(this._v ||= (window.THREE ? new window.THREE.Vector3() : { x: 0, y: 0, z: 0 })) : p.group.position; return { x: v.x, y: v.y, z: v.z }; },
      removeEnemy(enemy, reason) { removeEnemy(this, enemy, reason); },
      stop(reason) { return stop(this, reason); },
    };
    enc.proxy.areaId = enc.mapId;
    enc.reserveCarrierSlot = enc.schedule.some(entry => entry.kind === 'demolitionist'); // Mixed defense waves cannot fill every slot with distractors.
    encounters.set(id, enc);
    emit('encounter:armed', { scope: enc.mapId, encounterId: id });
    ensureBlastListener();
    return enc;
  }
  function remove(id) { const enc = typeof id === 'string' ? encounters.get(id) : id; if (!enc) return false; window.RuinInteractionAudio?.stopPedestalSlide?.(plinthNode(enc)); clearEnemies(enc, 'removed'); clearAttemptBombs(enc); encounters.delete(enc.id); return true; }
  const clearScope = mapId => { let n = 0; for (const enc of [...encounters.values()]) if (enc.mapId === String(mapId) && remove(enc)) n++; return n; };

  function removeEnemy(enc, enemy, reason) {
    const i = enc.enemies.indexOf(enemy);
    if (i >= 0) enc.enemies.splice(i, 1);
    kinds.get(enemy.kind)?.dispose?.(enc, enemy);
    if (enemy.entity) { enemy.entity._chunkCombatTarget = null; disposeEntity(enemy.entity); }
  }
  function clearEnemies(enc, reason) { for (const enemy of [...enc.enemies]) removeEnemy(enc, enemy, reason); }
  function clearAttemptBombs(enc) {
    // Failed, retrieved or abandoned attempts must not threaten the replacement statue with unclaimed old bombs.
    for (const bomb of enc.liveBombs) if (!bomb.exploded) window.Shattercasks?.discardBurden?.(bomb);
    enc.liveBombs.clear();
  }

  function start(enc) {
    window.RuinInteractionAudio?.startPedestalSlide?.(plinthNode(enc)); // A room-exit retry resumes its one continuous press recording.
    enc.attempt++;
    enc.state = 'running'; enc.clock = 0; enc.next = 0; enc.pending = 0; enc.statueDestroyed = false;
    emit('encounter:start', { scope: enc.mapId, encounterId: enc.id, waves: enc.schedule.length });
  }
  function stop(enc, reason) {
    window.RuinInteractionAudio?.stopPedestalSlide?.(plinthNode(enc)); // Paused/abandoned rooms must not leave a 60-second grind playing unattended.
    clearEnemies(enc, reason);
    if (reason !== 'success') clearAttemptBombs(enc); // A completed defense preserves physical bombs already planted.
    enc.state = reason === 'success' ? 'success' : (enc.retry ? 'waiting' : 'failed');
    return enc.state;
  }

  async function spawnEntry(enc, entry) {
    const kind = kinds.get(entry.kind), spawner = enc.spawners[entry.spawner % Math.max(1, enc.spawners.length)];
    if (!kind || !spawner) return 0;
    const attempt = enc.attempt; // Keep this entire wave attached to the attempt that scheduled it.
    const isCurrentAttempt = () => encounters.get(enc.id) === enc && enc.state === 'running' && enc.attempt === attempt; // Replacement encounters may reuse the same ID.
    let spawned = 0;
    for (let i = 0; i < Math.max(1, entry.count | 0); i++) {
      if (!isCurrentAttempt()) break;
      const limit = enc.maxAlive - (enc.reserveCarrierSlot && entry.kind !== 'demolitionist' ? 1 : 0); // Reserve one existing slot even if the player ignores every skeleton.
      if (enc.enemies.length + enc.pending >= limit) {
        enc.stats.skippedForCap += Math.max(1, entry.count | 0) - i;
        break;
      }
      enc.pending++;
      let entity = null;
      try { entity = await kind.spawn(enc, entry, spawner); } catch (error) { console.warn('[RuinEncounters] spawn failed', error); }
      if (enc.attempt === attempt) enc.pending--;
      if (!isCurrentAttempt()) { disposeEntity(entity); break; }
      if (!entity) continue;
      if(enc.noLoot)entity.ruinNoLoot=true; // Only explicitly loot-free encounters mark their corpses; normal spawns keep existing entity loot metadata.
      attachSurface(enc, entity);
      const enemy = { kind: entry.kind, entry, entity, spawner: spawner.index, bornAt: enc.clock, released: false, planted: false };
      enc.enemies.push(enemy); enc.stats.spawned++; spawned++;
      kind.init?.(enc, enemy);
      emit('encounter:spawn', { scope: enc.mapId, encounterId: enc.id, kind: entry.kind, spawner: spawner.index, x: spawner.x, z: spawner.z });
    }
    return spawned;
  }

  function tickEncounter(enc, dt) {
    const plinth = plinthState(enc);
    if (enc.state === 'waiting') {
      if (plinth.present && plinth.seated && !plinth.complete) start(enc); // The statue is on the plinth: the press (and the encounter) begins.
      return;
    }
    if (enc.state !== 'running') return;
    // objective: lost statue = failure; finished press = success
    if (!plinth.present || !plinth.seated) {
      if (plinth.complete) { enc.stats.successes++; emit('encounter:success', { scope: enc.mapId, encounterId: enc.id, seconds: +enc.clock.toFixed(2) }); stop(enc, 'success'); return; }
      const retrieved = plinth.present && !plinth.payload && !enc.statueDestroyed; // the player took it back off the plinth: not a failure, the encounter just re-arms
      if (!retrieved) { enc.stats.failures++; emit('encounter:failed', { scope: enc.mapId, encounterId: enc.id, reason: 'statue-lost', seconds: +enc.clock.toFixed(2) }); }
      stop(enc, retrieved ? 'retrieved' : 'failed'); return;
    }
    if (plinth.complete) { enc.stats.successes++; emit('encounter:success', { scope: enc.mapId, encounterId: enc.id, seconds: +enc.clock.toFixed(2) }); stop(enc, 'success'); return; }
    enc.clock += dt;
    // The press IS the encounter: when the plinth reports how far along it is, the clock follows it (a long frame, a hitch or a
    // slow device then cannot let the press finish ahead of the schedule). dt only fills in between, or stands in without a plinth clock.
    const drivenPress = plinth.node?.userData?.encounterDrivenPress === true; // Native defense plinths use simulation time, not eased wall-clock progress.
    const press = Number(plinth.node?.userData?.furniturePuzzle?.motion?.durationSeconds);
    if (!drivenPress && press > 0 && plinth.progress > 0) enc.clock = Math.max(enc.clock, Math.min(press, plinth.progress * press)); // Legacy externally authored plinths.
    const statue = enc.statuePoint(), t = TILE();
    if (statue) { enc.proxy.x = statue.x * t; enc.proxy.y = statue.z * t; }
    while (enc.next < enc.schedule.length && enc.schedule[enc.next].t <= enc.clock) { const entry = enc.schedule[enc.next++]; spawnEntry(enc, entry); }
    for (const enemy of [...enc.enemies]) {
      const e = enemy.entity;
      if (!e || Number(e.health) <= 0 || !deps()?.hostileObjects?.has?.(e) && enemy.released) { removeEnemyIfGone(enc, enemy); continue; }
      if (!enemy.released && enc.clock - enemy.bornAt >= CONFIG.emergeSeconds && (kinds.get(enemy.kind)?.readyToRelease?.(enc, enemy) ?? true)) { deps()?.hostileObjects?.add?.(e); enemy.released = true; } // AI starts once it has come out
      if (enemy.released) kinds.get(enemy.kind)?.update?.(enc, enemy, dt);
    }
    if (drivenPress) window.FurniturePuzzleRuntime?.advanceEncounterPress?.(enc.mapId, enc.objective.plinthId, enc.clock);
  }
  function removeEnemyIfGone(enc, enemy) { const i = enc.enemies.indexOf(enemy); if (i >= 0) enc.enemies.splice(i, 1); if (enemy.entity) enemy.entity._chunkCombatTarget = null; }

  function tick(dt = 0) {
    if (!encounters.size) return;
    if (window.DevInspectTools?.enemiesFrozen?.()) return; // Developer "Enemies off" pauses waves and demolitionists.
    const step = Math.min(window.GameFeel?.maxFrameDt?.() ?? 0.1, Math.max(0, Number(dt) || 0)), mapId = String(window.GridTileAccessors?.getCurrentArea?.() || ''); // The game driver already caps/scales dt; standalone tests retain a bounded fallback.
    for (const enc of encounters.values()) {
      if(enc.mapId!==mapId)continue;
      if(enc.roomId&&window.RuinRoomSystem?.isRoomActive&&!window.RuinRoomSystem.isRoomActive(enc.roomId)){
        if(enc.state==='running') {
          stop(enc,'room-exit'); // A closed door breaks pursuit and disposes this wave; re-entry starts a fresh defense.
          window.FurniturePuzzleRuntime?.advanceEncounterPress?.(enc.mapId, enc.objective.plinthId, 0);
        }
        continue;
      }
      tickEncounter(enc,step);
    }
  }

  const STATUE_BREAK_PITCH = 1.6; // A small sculpture cracks higher than a mined boulder.
  // Any blast that reaches the statue destroys it (an explosion near a plinth is what the demolitionists are for).
  let blastUnsub = null;
  function ensureBlastListener() {
    if (blastUnsub || !window.WorldEvents) return;
    blastUnsub = window.WorldEvents.on('blast', p => {
      for (const enc of encounters.values()) {
        if (enc.state !== 'running' || enc.mapId !== p.scope || enc.objective.fragileStatue === false) continue;
        const plinth = plinthState(enc), statue = enc.statuePoint();
        if (!plinth.seated || !statue) continue;
        const distance = Number.isFinite(p.y) ? Math.hypot(statue.x - p.x, statue.y - p.y, statue.z - p.z) : dist(statue.x, statue.z, p.x, p.z); // Height-aware blasts cannot reach statues on another story; legacy events may omit height.
        if (distance > Number(p.radius || 0)) continue;
        enc.statueDestroyed = true; // the plinth empties either way; this tells a destroyed statue from one the player took back
        emit('encounter:statue-destroyed', { scope: enc.mapId, encounterId: enc.id, sourceId: p.sourceId || null });
        window.AudioSystem?.playObjectSfxKeyAt?.('breakRock', statue.x, statue.z, enc.mapId, statue.y, { pitch: STATUE_BREAK_PITCH, volumeScale: 1.2, earshotTiles: 18 }); // The stone break, pitched up so it reads through the blast that caused it.
        window.Shattercasks?.discardBurden?.(plinth.payload); // the plinth's own payload watch then reverses the press; the dispenser returns a statue
      }
    });
  }

  const debugSnapshot = () => ({ encounters: [...encounters.values()].map(e => ({ id: e.id, mapId: e.mapId, state: e.state, attempt: e.attempt, pending: e.pending, liveBombs: e.liveBombs.size, clock: +e.clock.toFixed(1), next: e.next, waves: e.schedule.length, alive: e.enemies.length, stats: { ...e.stats }, demolitionists: e.enemies.filter(enemy => enemy.kind === 'demolitionist').map(enemy => ({ state: enemy.entity?.state, tactic: enemy.entity?._banditTactic || null, released: enemy.released, planted: enemy.planted, phase: enemy.phase, rearming: !!enemy.rearming, homeDistanceTiles: enemy.homeProxy ? +(dist(enemy.entity.x, enemy.entity.y, enemy.homeProxy.x, enemy.homeProxy.y) / TILE()).toFixed(2) : null, remainingFuse: enemy.bomb ? +Math.max(0, enemy.bomb.fuseSeconds - (performance.now() - enemy.bomb.spawnedAtMs) / 1000).toFixed(1) : null, distanceTiles: + (dist(enemy.entity.x, enemy.entity.y, e.proxy.x, e.proxy.y) / TILE()).toFixed(2) })) })) });
  const configure = o => { Object.assign(CONFIG, o || {}); return { ...CONFIG }; };

  // Mobile diagnostics are rendered only when the existing Pixel Probe is tapped.
  window.PixelProbeReports?.register('Ruin pedestal defense', () => {
    const area = String(window.GridTileAccessors?.getCurrentArea?.() || '');
    const reports = debugSnapshot().encounters.filter(e => e.mapId === area && e.state === 'running');
    if (!reports.length) return [];
    return reports.flatMap(e => [
      `[Ruin defense] ${e.id} elapsed=${e.clock}s wave=${e.next}/${e.waves} alive=${e.alive} pending=${e.pending} planted=${e.stats.planted} rearmed=${e.stats.rearmed} liveBombs=${e.liveBombs} capSkipped=${e.stats.skippedForCap}`,
      ...e.demolitionists.map(d => `  demolitionist state=${d.state} tactic=${d.tactic || '-'} distance=${d.distanceTiles} tiles released=${d.released} phase=${d.phase} home=${d.homeDistanceTiles} tiles fuse=${d.remainingFuse ?? '-'}s rearming=${d.rearming}`),
    ]);
  }, { atClick: true });
  window.RuinEncounters = Object.freeze({ installed: true, CONFIG, create, remove, clearScope, tick, registerEnemyKind, configure, debugSnapshot, get encounters() { return [...encounters.values()]; } });
})();
