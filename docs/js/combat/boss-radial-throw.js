// Boss radial throw — wall-pinned liches and veteran animals periodically
// throw every nearby opponent away from themselves instead of dying against
// the wall. One owner for the shared pieces (trapped tracking, trigger
// gating, the radial strike query, fury-silhouette registry); the lich curl
// and veteran crouch/spin are adapters onto the existing staged-action and
// named-animal-attack systems. Tuning lives in attack-values.json's
// `bossRadialThrow` section with identical defaults here.
(() => {
  'use strict';
  if (!window.Combat?.animalAttacks?.register) {
    console.error('boss-radial-throw.js requires combat-animal-attacks.js to load first');
    return;
  }

  const DEFAULTS = Object.freeze({
    TRAPPED_S: 0.9, // Sustained blocked intent before the throw arms.
    COOLDOWN_S: 7, // Re-arm also requires re-trapping; never banked for open field.
    MIN_MOVE_FRAC: 0.25, // Achieved/requested step below this counts as pinned (matches EnemyCollisionReposition).
    CLEAR_DECAY: 0.5, // Trapped time decays at half rate while movement succeeds.
    BEARING_PROBE_TILES: 0.7, // Confirmation probe distance for the 8-bearing wall check.
    BEARING_BLOCKED_MIN: 4, // At least half the bearings blocked confirms a real trap.
    KNOCKBACK_PX_S: 750, // Flat impulse; standing shove math needs ~600+ to clear space.
    FOOTING_DAMAGE_MULTIPLIER: 2.5, // Low-Footing victims topple into the prone throw.
    LICH_RADIUS_TILES: 2.4,
    LICH_DAMAGE: 14, // At the centre, falling off to ~40% at the rim.
    LICH_WINDUP_S: 0.7,
    LICH_STRIKE_S: 0.2,
    LICH_RECOVER_S: 0.35,
    VETERAN_RADIUS_TILES: 2.0,
    VETERAN_DAMAGE: 12,
    VETERAN_WINDUP_S: 0.7, // Crouch + fury glow ramp; held at full crouch briefly.
    VETERAN_SPIN_S: 0.4, // One full revolution; strike fires at spin start.
    VETERAN_RECOVER_S: 0.35,
    CROUCH_SCALE_Y: 0.55, // Same squash as the pounce windup it telegraphs like.
    CROUCH_SCALE_Y_LONG: 0.65, // Long/low sprites pancake at 0.55.
    FURY_ALPHA_MIN: 0.34, // Sense silhouette fill alpha at windup start.
    FURY_ALPHA_MAX: 0.9, // Near-opaque red at full fury.
  });
  const tuning = { ...DEFAULTS };

  const CLAMPS = Object.freeze({
    TRAPPED_S: [0.1, 5], COOLDOWN_S: [1, 60], MIN_MOVE_FRAC: [0, 1], CLEAR_DECAY: [0, 2],
    BEARING_PROBE_TILES: [0.1, 2], BEARING_BLOCKED_MIN: [1, 8], KNOCKBACK_PX_S: [0, 2000],
    FOOTING_DAMAGE_MULTIPLIER: [0, 10], LICH_RADIUS_TILES: [0.5, 5], LICH_DAMAGE: [0, 200],
    LICH_WINDUP_S: [0.1, 3], LICH_STRIKE_S: [0.01, 1], LICH_RECOVER_S: [0, 2],
    VETERAN_RADIUS_TILES: [0.5, 5], VETERAN_DAMAGE: [0, 200], VETERAN_WINDUP_S: [0.1, 3],
    VETERAN_SPIN_S: [0.05, 2], VETERAN_RECOVER_S: [0, 2], CROUCH_SCALE_Y: [0.1, 1],
    CROUCH_SCALE_Y_LONG: [0.1, 1], FURY_ALPHA_MIN: [0.34, 0.9], FURY_ALPHA_MAX: [0.34, 0.9],
  }); // Alpha range matches perception-mask encode/decode constants; config cannot desync them.
  function applyConfig(config) {
    const section = config?.creatureAttacks?.bossRadialThrow || config?.bossRadialThrow;
    if (!section || typeof section !== 'object') return;
    for (const key of Object.keys(DEFAULTS)) {
      const value = Number(section[key]);
      if (!Number.isFinite(value)) continue;
      const [lo, hi] = CLAMPS[key];
      tuning[key] = Math.max(lo, Math.min(hi, value));
    }
    tuning.BEARING_BLOCKED_MIN = Math.round(tuning.BEARING_BLOCKED_MIN);
    if (tuning.FURY_ALPHA_MAX < tuning.FURY_ALPHA_MIN) tuning.FURY_ALPHA_MAX = tuning.FURY_ALPHA_MIN;
  }
  const nowMs = () => window.SimClock?.now?.() ?? performance.now(); // Gameplay timers follow sim clock (co-op offset), not wall clock.
  applyConfig(window.__attackValuesConfig);
  window.addEventListener?.('hobunji-attack-values-loaded', event => applyConfig(event?.detail));

  const ATTACK_ID = 'radialThrow';
  const furyActors = new Set(); // Veterans currently telegraphing/spinning; read by PerceptionMode.
  let lastEvent = null; // Mobile-readable diagnostic for Pixel Probe.

  function kindOf(c) {
    if (!c) return null;
    if (c.isHarlyaoLich || c.enemyClass === 'harlyao-lich') return 'lich';
    if (c.veteran && Number.isInteger(c.veteran.rank)) return 'veteran';
    return null;
  }
  function isBoss(c) { return kindOf(c) !== null; }
  function radiusTiles(kind) { return kind === 'lich' ? tuning.LICH_RADIUS_TILES : tuning.VETERAN_RADIUS_TILES; }

  function stateFor(c) {
    return c._bossRadial || (c._bossRadial = { trappedS: 0, cooldownUntilMs: 0, active: false, lastTriggerAtMs: 0, lastBlockedAtMs: -Infinity, nextCheckMs: 0 });
  }

  function guardsClear(c, kind, deps) {
    if (!c || !(Number(c.health) > 0) || c.prone || c.knockbackT > 0 || c.dodging || c._enemyDodge) return false;
    if (c._animalSleeping || c.state === 'sleeping' || c._downed || c._deathTransitionStarted) return false;
    if (c.onBranch || c._cliffClimb || c.climbing || c._climbLeap) return false;
    if (c._wagonAboard || c._wagonBoarding || c._battleTrapHeld || c._hookCaptured || c._hookFlight) return false;
    if (c.tzatzulCapturedBy || c.tzatzulCarrying || c._attachment || c._knockbackLedgeFall || c._knockbackLedgeAir) return false;
    if (c._inCutscene || c._festivalDuel) return false;
    const swimming = deps?.isCreatureSwimming || window.Combat?.deps?.isCreatureSwimming;
    if (swimming?.(c)) return false;
    if (window.Combat?.isStaggered?.(c)) return false;
    if (kind === 'veteran') {
      if (c._animalAttack || c.telegraphState || c.isCompanion) return false;
      if (c.state === 'fleeing-low-health' || window.VeteranWildlife?.fleeing?.(c)) return false;
      if (Number(c.health) / Math.max(1, Number(c.maxHealth) || 1) <= 0.2) return false;
    } else if (c._banditAction || c._specialStage || c._specialLunge) return false;
    return true;
  }

  // Fed from moveCreatureToward (the single locomotion choke point) with the
  // requested step and what collision actually allowed. Cheap predicate
  // first: non-bosses cost one property read.
  function noteMovement(c, dt, step, moved, blockedX, blockedY, intent) {
    const kind = kindOf(c);
    if (!kind || !(dt > 0)) return;
    const st = stateFor(c);
    if (st.active) return;
    if (!intent && kind === 'veteran' && (c.state === 'chase' || c.state === 'patrol-chase')) intent = 'chase';
    if (!guardsClear(c, kind)) { st.trappedS = 0; return; } // Guard failure (prone/captured/aboard...) voids any banked trap.
    if (!intent) {
      st.trappedS = Math.max(0, st.trappedS - dt * tuning.CLEAR_DECAY);
      return;
    }
    if (nowMs() < st.cooldownUntilMs) return; // No banking during cooldown; re-trap after it expires.
    if (!(step > 0)) return;
    const frac = (Number(moved) || 0) / step;
    if (frac < tuning.MIN_MOVE_FRAC && (blockedX || blockedY)) {
      let rate = 1;
      if (c._collisionRepositionDebug?.active && c._collisionRepositionDebug.mode === 'blocked') rate *= 2;
      if (window.KnockbackCollisionImpact?.hasRecentObstacleImpact?.(c)) rate *= 2;
      st.trappedS = Math.min(tuning.TRAPPED_S, st.trappedS + dt * rate);
      st.lastBlockedAtMs = nowMs();
    } else {
      st.trappedS = Math.max(0, st.trappedS - dt * tuning.CLEAR_DECAY);
    }
  }

  function opponentsInRadius(boss, kind, deps) {
    const tile = deps?.TILE || 64;
    const radiusPx = radiusTiles(kind) * tile;
    const out = [];
    const seen = new Set();
    const consider = (victim, isPlayer) => {
      if (!victim || victim === boss || seen.has(victim)) return;
      if (!(Number(victim.health) > 0) || victim._downed || victim._denHidden || victim._deathTransitionStarted) return;
      if (victim.stableRole === 'shoulderPet') return;
      if (victim._seatedStationKey || victim.seated || victim._seated) return; // Seated victims: prone+seated soft-locks; exclude.
      if (isPlayer && deps?.getPlayerSeat?.()) return;
      if (boss.areaId && victim.areaId && victim.areaId !== boss.areaId) return;
      if (!Number.isFinite(victim.x) || !Number.isFinite(victim.y)) return;
      const dist = Math.hypot(victim.x - boss.x, victim.y - boss.y);
      if (dist > radiusPx) return;
      const bossY = deps?.getActorWorldY?.(boss), victimY = deps?.getActorWorldY?.(victim);
      if (Number.isFinite(bossY) && Number.isFinite(victimY) && Math.abs(victimY - bossY) > 1) return; // Different floor/cliff.
      const seg = window.NearbyVolumeCollision?.segmentHit;
      if (seg && dist > tile * 0.3) {
        const hit = seg({ x: boss.x / tile, y: Number.isFinite(bossY) ? bossY : 0.5, z: boss.y / tile },
          { x: victim.x / tile, y: Number.isFinite(victimY) ? victimY : 0.5, z: victim.y / tile }, 0.05);
        if (hit && hit.t > 0.05 && hit.t < 0.95) return; // Wall between boss and victim.
      }
      seen.add(victim);
      out.push({ victim, isPlayer: !!isPlayer, dist });
    };
    for (const p of deps?.players || (deps?.player ? [deps.player] : [])) {
      if (!window.ActorRegistry?.isElsewhere?.(p, boss.areaId)) consider(p, true);
    }
    for (const h of deps?.hostileObjects || []) consider(h, false);
    for (const comp of deps?.companionObjects || []) consider(comp, false);
    for (const walker of deps?.npcWalkers || []) {
      // NPC walkers have no Combat Health: they participate as nonlethal
      // scare/repel proxies (WildlifeFoodWeb.npcWalkerStrike), never as
      // fabricated damage targets. Root position is tile-space.
      if (!walker?.root?.position || walker._seatedStationKey || (walker.area && boss.areaId && walker.area !== boss.areaId)) continue;
      if (Math.hypot(walker.root.position.x * tile - boss.x, walker.root.position.z * tile - boss.y) > radiusPx) continue;
      const proxy = {
        isNpcWalker: true, walker, health: 1, maxHealth: 1, areaId: walker.area,
        x: walker.root.position.x * tile, y: walker.root.position.z * tile,
      };
      consider(proxy, false);
    }
    return out;
  }

  function bearingsBlocked(boss, deps) {
    const probe = deps?.creatureCanEnterTile;
    if (typeof probe !== 'function') return tuning.BEARING_BLOCKED_MIN; // No probe in isolated fixtures: trapped time already proved the pin.
    const tile = deps.TILE || 64;
    const dist = tuning.BEARING_PROBE_TILES * tile;
    let blocked = 0;
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const x = boss.x + Math.cos(angle) * dist;
      const y = boss.y + Math.sin(angle) * dist;
      if (!probe(boss.def, x, y, boss.x, boss.y, boss)) blocked++;
    }
    return blocked;
  }

  // Trigger gate shared by both adapters. Returns the opponent list when the
  // throw may start, else null. Confirmation probes run only once trapped
  // time and cooldown already pass.
  function readyOpponents(c, kind, deps) {
    const st = stateFor(c);
    if (st.active || nowMs() < st.cooldownUntilMs) return null;
    if (st.trappedS < tuning.TRAPPED_S) return null;
    if (nowMs() - st.lastBlockedAtMs > 500) { st.trappedS = 0; return null; } // Stale banked trap expires.
    if (nowMs() < (st.nextCheckMs || 0)) return null; // Roster/bearing scans at 4Hz, not per frame.
    st.nextCheckMs = nowMs() + 250;
    if (!guardsClear(c, kind, deps)) return null;
    const opponents = opponentsInRadius(c, kind, deps);
    if (!opponents.length) return null;
    if (bearingsBlocked(c, deps) < tuning.BEARING_BLOCKED_MIN) return null;
    return opponents;
  }

  function armCooldown(c) {
    const st = stateFor(c);
    st.trappedS = 0;
    st.cooldownUntilMs = nowMs() + tuning.COOLDOWN_S * 1000;
    st.lastTriggerAtMs = nowMs();
  }

  // The strike itself: one roster scan, every victim routed through the
  // canonical damage owners so resistance, dodge i-frames, Footing/prone,
  // wall-collision impact, ledge falls and wagon ejection all inherit.
  function showBurst(boss, kind, deps) { // Also for a boss of another co-op window (js/combat/coop-combat.js).
    deps?.spawnBurstEffect?.({ color: kind === 'lich' ? '#b746d9' : '#ff2f2a', rangePx: radiusTiles(kind) * (deps?.TILE || 64), x: boss.x, y: boss.y });
    window.AudioSystem?.playObjectSfxKey?.('shattercaskBlast', 0.7, 1, boss);
  }

  function radialStrike(boss, kind, deps) {
    const tile = deps?.TILE || 64;
    const radiusPx = radiusTiles(kind) * tile;
    const baseDamage = kind === 'lich' ? tuning.LICH_DAMAGE : tuning.VETERAN_DAMAGE;
    const opponents = opponentsInRadius(boss, kind, deps);
    let hit = 0;
    for (const { victim, isPlayer, dist } of opponents) {
      const falloff = 1 - 0.6 * Math.min(1, dist / radiusPx);
      const damage = Math.max(1, Math.round(baseDamage * falloff));
      const sx = dist < 1 ? boss.x - 1 : boss.x;
      const opts = {
        tag: 'blunt', attacker: boss, friendlyFire: true, factionCombat: true, bossRadialThrow: true,
        footingDamageMultiplier: tuning.FOOTING_DAMAGE_MULTIPLIER,
      };
      const applied = victim.isNpcWalker
        ? window.WildlifeFoodWeb?.npcWalkerStrike?.(boss, victim)
        : isPlayer
        ? (window.DamageAuthority?.hit
          ? window.DamageAuthority.hit(victim, damage, sx, boss.y, tuning.KNOCKBACK_PX_S, opts)
          : deps?.damagePlayer?.(damage, sx, boss.y, tuning.KNOCKBACK_PX_S, opts))
        : deps?.damageCreature?.(victim, damage, sx, boss.y, tuning.KNOCKBACK_PX_S, opts);
      if (applied !== false) hit++;
    }
    showBurst(boss, kind, deps);
    window.CoopCombat?.noteMagic?.('throw', boss, [kind === 'lich' ? 1 : 0]);
    lastEvent = `${kind}:radial-strike:${hit}`;
    window.__farmLog?.(`[boss-radial] ${boss.id || boss.creatureKey || kind} threw ${hit} opponent(s)`, 'combat');
    return hit;
  }

  // ── Veteran adapter: registered named attack (crouch → spin) ──────────
  function crouchScaleY(c) {
    const w = Number(c.def?.modelWidth) || 0;
    const h = Number(c.def?.modelHeight) || 0;
    return w > 0 && h > 0 && h / w < 0.5 ? tuning.CROUCH_SCALE_Y_LONG : tuning.CROUCH_SCALE_Y;
  }
  const easeOutCubic = t => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

  function veteranStart(c, state, ctx, deps) {
    state.stage = 'windup';
    state.t = 0;
    state.struck = false;
    state.crouchY = crouchScaleY(c);
    state.baseGroupRot = Number.isFinite(c.groupRot) ? c.groupRot : -((c.facing || 0)) + Math.PI / 2;
    c.scaleY = 1;
    c._bossRadialCrouch = true; // Renderer excludes breathing so the tell holds still.
    furyActors.add(c);
    c._furyAlpha = tuning.FURY_ALPHA_MIN;
    lastEvent = `veteran:radial-windup:${c.id || c.creatureKey}`;
  }

  function lockSpinFrame(c, deps) {
    if (!c.def?.sprites?.run?.[0] || !c.avatarRef) return false;
    const frameUrl = c.def.sprites.run[0];
    const genotypeKind = deps.genotypeKindFor ? deps.genotypeKindFor(c) : null;
    // Scarred render genotype via its owner, never the plain one: a plain
    // bind would flash the raw sprite and unpin the composite (see #2991).
    const genotype = deps.renderGenotypeFor?.(c) ?? window.VeteranWildlife?.renderGenotypeFor?.(c) ?? c.genotype;
    const applied = deps.setCreatureFrame?.(c.avatarRef, frameUrl, genotypeKind, 'run1', genotype);
    if (applied !== false) c.currentFrameUrl = frameUrl;
    return applied !== false;
  }

  function emitDustRing(c, deps) {
    const THREE = window.THREE;
    const parent = c.avatarRef?.group?.parent;
    if (!parent || !THREE?.Mesh || !THREE?.TetrahedronGeometry || !THREE?.MeshBasicMaterial) return null;
    if (!emitDustRing.geometry) emitDustRing.geometry = new THREE.TetrahedronGeometry(0.045, 0);
    if (!emitDustRing.materials) {
      emitDustRing.materials = [0x9a8468, 0xd2c29b].map(color =>
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthWrite: false }));
    }
    const count = 28;
    const batch = window.Combat.animalAttacks.createParticleBatch?.(
      THREE, parent, emitDustRing.geometry, emitDustRing.materials, count) || null;
    if (!batch) return null;
    const surfaceY = (Number(c.avatarRef.group?.position?.y) || 0) - Math.max(0.2, Number(c.halfHeight) || 0.35);
    const motes = [];
    for (let i = 0; i < count; i++) {
      const angle = i / count * Math.PI * 2;
      const speed = 1.6 + (i % 5) * 0.3;
      motes.push({
        x: c.x / deps.TILE + Math.cos(angle) * 0.4, y: surfaceY + 0.09, z: c.y / deps.TILE + Math.sin(angle) * 0.4,
        vx: Math.cos(angle) * speed, vz: Math.sin(angle) * speed, vy: 0.7 + (i % 6) * 0.2,
        life: 0.45, rx: 0, rz: 0, scale: 0.7 + (i % 4) * 0.2, materialIndex: i % emitDustRing.materials.length,
      });
    }
    return { batch, motes };
  }

  function veteranCleanup(c, state) {
    if (Number.isFinite(state?.baseGroupRot)) { c.groupRot = state.baseGroupRot; c.pngRot = state.baseGroupRot; }
    furyActors.delete(c);
    c._furyAlpha = 0;
    c._bossRadialCrouch = false;
    c._furySpinYaw = null; // Renderer resumes ordinary facing from groupRot.
    if (state?.dust) { state.dust.batch.dispose?.(); state.dust = null; }
    const st = c._bossRadial;
    if (st) st.active = false;
  }

  function veteranUpdate(c, state, dt, deps) {
    if (c.prone || !(Number(c.health) > 0) || c._wagonAboard || c._battleTrapHeld || c._hookCaptured || c.tzatzulCapturedBy || c._attachment) { veteranCancel(c, state); return false; }
    state.t += dt;
    if (state.stage === 'windup') {
      const t = Math.min(1, state.t / tuning.VETERAN_WINDUP_S);
      c.scaleY = 1 - (1 - state.crouchY) * easeOutCubic(t);
      c._furyAlpha = tuning.FURY_ALPHA_MIN + (tuning.FURY_ALPHA_MAX - tuning.FURY_ALPHA_MIN) * t;
      if (t >= 1) {
        state.stage = 'spin';
        state.t = 0;
        c.scaleY = 1;
        state.frameLocked = lockSpinFrame(c, deps);
        state.dust = emitDustRing(c, deps);
        radialStrike(c, 'veteran', deps);
        state.struck = true;
      }
      return true;
    }
    if (state.stage === 'spin') {
      if (!state.frameLocked) state.frameLocked = lockSpinFrame(c, deps); // Composite may still be composing at spin start.
      const t = Math.min(1, state.t / tuning.VETERAN_SPIN_S);
      // Unwrapped yaw: the renderer override applies it verbatim so the
      // sprite planes rotate through the perp deadzone instead of snapping.
      c._furySpinYaw = state.baseGroupRot + t * Math.PI * 2;
      c._furyAlpha = tuning.FURY_ALPHA_MAX;
      if (state.dust) {
        let alive = false;
        for (const mote of state.dust.motes) {
          if (mote.life <= 0) continue;
          alive = true;
          mote.life -= dt;
          mote.x += mote.vx * dt; mote.z += mote.vz * dt;
          mote.y += mote.vy * dt; mote.vy -= 3.2 * dt;
          mote.rx += dt * 7; mote.rz += dt * 5;
        }
        state.dust.batch.sync(state.dust.motes, (transform, mote) => {
          transform.position.set(mote.x, mote.y, mote.z);
          transform.rotation.set(mote.rx, 0, mote.rz);
          transform.scale.setScalar(mote.life > 0 ? mote.scale : 0);
        });
        if (!alive) { state.dust.batch.dispose?.(); state.dust = null; }
      }
      if (t >= 1) {
        c.groupRot = state.baseGroupRot; // End facing where it started.
        c.pngRot = state.baseGroupRot;
        c._furySpinYaw = null;
        state.stage = 'recover';
        state.t = 0;
      }
      return true;
    }
    // recover
    c._furyAlpha = Math.max(0, tuning.FURY_ALPHA_MAX * (1 - state.t / tuning.VETERAN_RECOVER_S));
    if (state.t >= tuning.VETERAN_RECOVER_S) { veteranCleanup(c, state); return false; }
    return true;
  }

  function veteranCancel(c, state) {
    c.scaleY = 1;
    veteranCleanup(c, state);
  }

  window.Combat.animalAttacks.register(ATTACK_ID, {
    label: 'Radial Throw',
    noHypedEcho: true, // Cooldown-gated boss escape, not a paid special: never consumes/replays a Fey-Hyped credit.
    ownsApproach: true, // Stationary telegraph; no companion approach lunge.
    canStart: c => kindOf(c) === 'veteran' && guardsClear(c, 'veteran', window.Combat?.deps),
    start: veteranStart,
    update: veteranUpdate,
    cancel: veteranCancel,
    isStriking: state => state?.stage === 'spin',
    isWindingUp: state => state?.stage === 'windup',
  });

  function tryStartVeteran(c, target) {
    const deps = window.Combat.deps;
    if (!deps || !readyOpponents(c, 'veteran', deps)) return false;
    const st = stateFor(c);
    st.active = true;
    if (!window.Combat.animalAttacks.start(c, ATTACK_ID, { target: target || deps.player, bossRadialThrow: true, wildlifeTarget: c.state === 'patrol-chase' })) {
      st.active = false;
      return false;
    }
    armCooldown(c);
    return true;
  }

  // ── Lich adapter: staged action with composed curl pose ───────────────
  // Pose channels are the shared attack-pose frame (tool x/y/z/pitch/yaw/
  // roll + bodyYaw + bodySink). Windup tucks the casting hand in/down/close
  // with bodyYaw twist and sink; strike fans it wide. Legs deep-fold via
  // applyWorldFootTargets and hover lift rises in updateLichPresentation.
  const LICH_POSE = Object.freeze({
    neutral: Object.freeze({ x: 0.03, y: 0.37, z: -0.01, pitch: -155, yaw: -79, bodyYaw: 2, roll: -82, bodySink: 0 }),
    windup: Object.freeze({ x: -0.06, y: 0.02, z: 0.1, pitch: -60, yaw: -20, bodyYaw: -55, roll: -30, bodySink: 14 }),
    strike: Object.freeze({ x: 0.34, y: 0.42, z: 0.3, pitch: 25, yaw: 55, bodyYaw: 35, roll: 40, bodySink: 0 }),
    hold: Object.freeze({ x: 0.3, y: 0.38, z: 0.26, pitch: 10, yaw: 40, bodyYaw: 20, roll: 25, bodySink: 2 }),
  });

  function lichCleanup(lich, action) {
    if (action && lich._banditAction && lich._banditAction !== action) return; // Late cancel must not null a newer action.
    const radial = lich._lichRadial;
    lich._lichRadial = null;
    lich._lichRadialCurl = 0;
    lich._banditAction = null; // Done/cancelled action must not read as busy forever in updateLichAI.
    lich._banditSwingHoldS = 0;
    lich._banditSwingReturnS = 0;
    lich.telegraphState = null;
    const st = lich._bossRadial;
    if (st) st.active = false;
    const natural = window.BanditCombat?.naturalSwing?.(lich.def) || { anim: 'thrust', pose: null };
    lich._banditSwingAnim = natural.anim;
    lich._banditSwingPose = natural.pose;
    lich._banditSwingDirSign = 1;
    lich._banditSwingPower = 1;
    lich._banditSwingPoseScale = 1;
    lich._lichCastingAbility = null;
    if (radial?.footTargets) lich.avatarRef?.legs?.releaseExternalFootTargets?.(radial.footTargets, true);
    for (const joint of [lich.avatarRef?.neckJoint?.front, lich.avatarRef?.neckJoint?.back]) {
      if (joint?.rotation && !lich._specialStage) joint.rotation.x = 0;
    }
  }

  function tryStartLich(lich, banditDeps) {
    const deps = { ...window.Combat?.deps, ...banditDeps }; // Unify rosters: Bandit deps lack players/companions/walkers/burst.
    if (!banditDeps || lich._banditAction || !readyOpponents(lich, 'lich', deps)) return false;
    const begin = window.Combat?.beginStagedAction;
    if (typeof begin !== 'function') return false;
    const st = stateFor(lich);
    st.active = true;
    lich._lichRadial = { startedAtMs: nowMs(), areaId: lich.areaId || null };
    lich.telegraphState = 'windup';
    lich._banditSwingAnim = 'thrust';
    lich._banditSwingPose = LICH_POSE;
    lich._banditSwingDirSign = 1;
    lich._banditSwingPower = 1;
    lich._banditSwingPoseScale = 1;
    lich._banditSwingWindupCurve = null;
    lich._banditSwingHoldS = 0; // Pose timeline: curl 0.7 -> fan 0.2 -> return over recover 0.35.
    lich._banditSwingReturnS = tuning.LICH_RECOVER_S;
    lich._lichCastingAbility = 'radialThrow';
    lich._banditAction = begin({
      windupS: tuning.LICH_WINDUP_S,
      strikeS: tuning.LICH_STRIKE_S,
      recoverS: tuning.LICH_RECOVER_S,
      data: { isBandit: true, attacker: lich, lichCast: true, ability: 'radialThrow' },
      onUpdate: action => {
        if (lich.prone || !(Number(lich.health) > 0) || lich._wagonAboard || lich._battleTrapHeld
          || lich._hookCaptured || lich.tzatzulCapturedBy
          || (lich._lichRadial?.areaId && lich.areaId && lich.areaId !== lich._lichRadial.areaId)) action.cancel();
      },
      onStrike: () => {
        if (lich.prone || !(Number(lich.health) > 0)) return;
        lich.telegraphState = 'strike';
        radialStrike(lich, 'lich', deps);
      },
      onComplete: action => lichCleanup(lich, action),
      onCancel: action => lichCleanup(lich, action),
    });
    if (!lich._banditAction) { lichCleanup(lich); return false; }
    armCooldown(lich);
    lastEvent = `lich:radial-windup:${lich.id || lich.name || lich.lichType}`;
    return true;
  }

  // Curl presentation driven from combat-lich's hover update: returns the
  // extra hover lift (world units) and folds the legs while winding up,
  // fanning them at strike. Progress derives from the staged action clock.
  function lichCurlLift(lich) {
    const action = lich?._banditAction;
    if (!lich?._lichRadial || !action) return 0;
    if (lich.prone || !(Number(lich.health) > 0)) { action.cancel?.(); return 0; } // Prone/death cancel; ordinary hits do not.
    const modelHeight = Math.max(0.1, Number(lich.avatarRef?.modelHeight) || 1.8);
    // Staged-action phase stays 'windup' until done; derive from the clock.
    let curl = 0;
    if (action.t < action.windupS) curl = easeOutCubic(action.t / Math.max(0.01, action.windupS));
    else if (action.t < action.windupS + action.strikeS) curl = 1 - easeOutCubic((action.t - action.windupS) / Math.max(0.01, action.strikeS));
    lich._lichRadialCurl = curl;
    for (const joint of [lich.avatarRef?.neckJoint?.front, lich.avatarRef?.neckJoint?.back]) {
      if (joint?.rotation) joint.rotation.x = -0.49 * curl - 0.38 * (Number(lich._specialKneelBlend) || 0);
    } // Head tucks into the ball; special-lich tick composes the same sum.
    const legs = lich.avatarRef?.legs;
    if (legs?.applyWorldFootTargets && legs?.getRestStance && window.THREE?.Vector3) {
      if (curl > 0.05) {
        const radial = lich._lichRadial;
        if (!radial.stance) radial.stance = legs.getRestStance(); // Rest stance is static; cache per radial.
        const stance = radial.stance;
        const root = legs.group;
        if (root?.localToWorld && stance.left && stance.right) {
          root.updateWorldMatrix?.(true, false);
          const lift = modelHeight * 0.34 * curl;
          const tuck = modelHeight * 0.1 * curl;
          if (!radial.footTargets) {
            radial.footTargets = { left: new window.THREE.Vector3(), right: new window.THREE.Vector3() };
            legs.setExternalFootTargets?.(radial.footTargets, { allowDeepFold: true });
          }
          const la = stance.left.ankle, ra = stance.right.ankle;
          radial.footTargets.left.set(la.x + tuck, la.y + lift, la.z); root.localToWorld(radial.footTargets.left);
          radial.footTargets.right.set(ra.x - tuck, ra.y + lift, ra.z); root.localToWorld(radial.footTargets.right);
        }
      } else if (lich._lichRadial.footTargets) {
        legs.releaseExternalFootTargets?.(lich._lichRadial.footTargets, true);
        lich._lichRadial.footTargets = null;
      }
    }
    return modelHeight * 0.16 * curl;
  }

  function cancel(c) {
    if (!c) return;
    if (c._animalAttack?.id === ATTACK_ID) window.Combat.animalAttacks.cancel(c);
    if (c._lichRadial && c._banditAction) c._banditAction.cancel?.();
    furyActors.delete(c);
  }

  // PerceptionMode merges these ahead of its own targets so fury wins the
  // mask dedupe even while Sense Mode is on.
  const furyScratch = [];
  function furyTargets() {
    if (!furyActors.size) return null;
    let n = 0;
    for (const c of furyActors) {
      const root = c.avatarRef?.group;
      if (!root || !(Number(c.health) > 0)) continue;
      const entry = furyScratch[n] || (furyScratch[n] = { root: null, category: 'fury', alpha: 0, creature: null });
      entry.root = root; entry.creature = c;
      entry.alpha = Math.max(0, Math.min(1, Number(c._furyAlpha) || 0));
      n++;
    }
    furyScratch.length = n;
    return n ? furyScratch : null;
  }

  window.BossRadialThrow = Object.freeze({
    ATTACK_ID,
    tuning,
    applyConfig,
    kindOf,
    isBoss,
    noteMovement,
    readyOpponents,
    opponentsInRadius,
    bearingsBlocked,
    radialStrike, showBurst,
    tryStartVeteran,
    tryStartLich,
    lichCurlLift,
    cancel,
    isActive: c => !!(c?._lichRadial || c?._animalAttack?.id === ATTACK_ID),
    furyTargets,
    hasFury: () => furyActors.size > 0,
    debugSnapshot: () => ({ lastEvent, fury: furyActors.size, tuning: { ...tuning } }),
    __test: Object.freeze({ stateFor, guardsClear, crouchScaleY, LICH_POSE }),
  });
})();
