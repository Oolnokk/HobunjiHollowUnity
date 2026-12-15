(() => {
  'use strict';

  // Four corner pieces mirror the four weapon-tool loadout slots.
  const SLOT_IDS = ['tap1', 'tap2', 'hold1', 'hold2'];
  const SLOT_LABELS = ['Combo', 'Quick Attack', 'Held 1', 'Held 2'];
  // Reuse the action-arch combat colors so the HUD sight and input buttons agree.
  const SLOT_COLORS = ['#00D9FF', '#FFD23F', '#FF4FD8', '#7CFF4F'];
  const RETICLE_URL = 'assets/hud/hud_reticle.png';
  const RETICLE_SCALE = 0.5;
  const RETICLE_OPACITY = 0.62;
  const RETICLE_WIDTH_PX = 75 * RETICLE_SCALE;
  const RETICLE_HEIGHT_PX = 71 * RETICLE_SCALE;
  const FILTER_WHITE = 'brightness(0) invert(1)';
  const READY_SCALE = 1.16;
  const OUT_OF_REACH_MARGIN_WORLD = 0.5; // Slack for the attacker hitbox origin differing from player.x/y before skipping a candidate's collider tests.
  const SCHEDULER_ID = 'melee-hud-reticle'; // Used for shared frame ownership, disposal, tests, and Pixel Probe diagnostics.
  const SCALE_TRANSITION = 'transform 140ms ease-out'; // Used by each cropped quadrant wrapper when its attack enters or leaves range.
  const COLOR_TRANSITION = 'opacity 140ms ease-out'; // Used by the neutral/color layers for the readiness color lerp.
  // The neutral layer matches the ranged reticle. A second, transparent layer
  // fades in the slot color only when that ability's authoritative hit test is ready.
  const SLOT_COLOR_FILTERS = [
    'brightness(0) saturate(100%) invert(79%) sepia(99%) saturate(3955%) hue-rotate(144deg) brightness(103%) contrast(106%)',
    'brightness(0) saturate(100%) invert(86%) sepia(93%) saturate(1157%) hue-rotate(343deg) brightness(105%) contrast(101%)',
    'brightness(0) saturate(100%) invert(49%) sepia(97%) saturate(3582%) hue-rotate(287deg) brightness(105%) contrast(104%)',
    'brightness(0) saturate(100%) invert(89%) sepia(87%) saturate(1548%) hue-rotate(52deg) brightness(104%) contrast(103%)',
  ];
  // Pixel bounds measured after splitting the 75x71 source at its center and
  // trimming each piece to alpha > 0. This removes transparent padding before scaling.
  const QUADRANT_BOUNDS = [
    { x: 0, y: 0, width: 32, height: 32 },
    { x: 37, y: 0, width: 37, height: 32 },
    { x: 0, y: 35, width: 31, height: 31 },
    { x: 37, y: 35, width: 36, height: 31 },
  ];
  // Scale outward from the opposite inner corner so each quadrant appears to
  // grow toward the target rather than pulling the reticle off-center.
  const SLOT_TRANSFORM_ORIGINS = ['100% 100%', '0% 100%', '100% 0%', '0% 0%'];

  let host = null;
  let container = null;
  let pieces = [];
  let lastSnapshot = { visible: false, target: null, slots: [] };

  function setIfChanged(object, key, value) {
    if (object[key] !== value) object[key] = value;
  }

  function meleeWeaponDrawn() {
    // Gameplay state is authoritative. The previous DOM fallback could stay
    // false forever because getActiveTool was accidentally wired into an
    // unrelated subsystem rather than Combat.
    const deps = window.Combat?.deps;
    const heldMode = deps?.getHeldMode?.();
    const activeTool = deps?.getActiveTool?.();
    if (heldMode || activeTool) {
      return heldMode === 'tool'
        && activeTool === 'weapon'
        && !!deps?.currentWeaponKey?.();
    }
    const switchButton = document.getElementById('btnWeaponSwitch');
    return !!switchButton?.classList.contains('active')
      && switchButton?.getAttribute('aria-label') !== 'Switch to melee weapon';
  }

  function gameplayReticleSuppressed() {
    const combatDeps = window.Combat?.deps; // Used below to read the game's authoritative dialogue-open state.
    const dialogueEl = document.getElementById('npcDialogue'); // Visible-dialogue fallback keeps the reticle hidden even if a late module reload temporarily misses Combat deps.
    const sitInteraction = window.__hobunjiFurnitureDebug?.sitInteraction; // Used below to suppress the sight throughout the seated transition and active seat state.
    return !!window.AuthoredCutsceneRuntime?.isActive?.()
      || !!document.getElementById('introductionLoadingScreen')
      || !!combatDeps?.isDialogueOpen?.()
      || !!dialogueEl?.classList.contains('open')
      || !!window.MusicMinigame?.state?.active // A player-owned instrument puzzle or performance must never display a combat sight.
      || !!window.MelodyCameraFraming?.isPlateActive?.(combatDeps?.getCurrentArea?.()) // The score starts on the plate even before the player opens an instrument.
      || !!window.HOBUNJI_CHARACTER_VIEW_STATUS?.enabled
      || (!!sitInteraction && sitInteraction.phase !== 'out');
  }

  function ensureReticle() {
    if (container?.isConnected) return container;
    host = document.getElementById('canvasWrap');
    if (!host) return null;

    document.getElementById('meleeHudReticle')?.remove();
    container = document.createElement('div');
    container.id = 'meleeHudReticle';
    Object.assign(container.style, {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: RETICLE_WIDTH_PX + 'px',
      height: RETICLE_HEIGHT_PX + 'px',
      transform: 'translate(-50%, -50%)',
      pointerEvents: 'none',
      userSelect: 'none',
      zIndex: '10',
      display: 'none',
      opacity: '1',
    });

    pieces = SLOT_IDS.map((slotId, index) => {
      const bounds = QUADRANT_BOUNDS[index];
      const quadrant = document.createElement('div');
      quadrant.dataset.slot = slotId;
      Object.assign(quadrant.style, {
        position: 'absolute',
        left: `${bounds.x * RETICLE_SCALE}px`,
        top: `${bounds.y * RETICLE_SCALE}px`,
        width: `${bounds.width * RETICLE_SCALE}px`,
        height: `${bounds.height * RETICLE_SCALE}px`,
        overflow: 'hidden',
        pointerEvents: 'none',
        transformOrigin: SLOT_TRANSFORM_ORIGINS[index],
        transition: SCALE_TRANSITION,
      });
      container.appendChild(quadrant);

      const makeLayer = (filter, opacity) => {
        const image = document.createElement('img');
        image.alt = '';
        image.setAttribute('aria-hidden', 'true');
        image.dataset.slot = slotId;
        Object.assign(image.style, {
          position: 'absolute',
          left: `${-bounds.x * RETICLE_SCALE}px`,
          top: `${-bounds.y * RETICLE_SCALE}px`,
          width: `${RETICLE_WIDTH_PX}px`,
          height: `${RETICLE_HEIGHT_PX}px`,
          objectFit: 'contain',
          pointerEvents: 'none',
          userSelect: 'none',
          WebkitUserDrag: 'none',
          transition: COLOR_TRANSITION,
          filter,
          opacity: String(opacity),
        });
        image.src = RETICLE_URL;
        image.addEventListener('error', () => console.error('Melee HUD reticle failed to load: ' + RETICLE_URL));
        quadrant.appendChild(image);
        return image;
      };
      const neutral = makeLayer(FILTER_WHITE, RETICLE_OPACITY);
      const color = makeLayer(SLOT_COLOR_FILTERS[index], 0);
      color.dataset.colorLayer = 'true';
      return { quadrant, neutral, color };
    });
    host.appendChild(container);
    return container;
  }

  function baseAttackProfile(slotId, attackId, deps) {
    const base = deps.weaponAbility?.('cut') || { rangePx: deps.TILE * 1.05 };
    const effects = window.CombatProgression?.getEffects?.(deps.currentWeaponKey?.(), attackId)
      || { stats: {} };
    const stats = effects.stats || {};
    const comboData = window.Combat.comboData || {};
    const quickData = window.Combat.quickAttackData || {};
    const chargedData = window.Combat.chargedBreakerData || {};
    const counterData = window.Combat.counterShieldData || {};
    const flurryData = window.Combat.flurryData || {};
    let rangePx = 0;
    let lungePx = 0;
    let halfConeRad = Math.PI / 8;
    let kind = attackId || 'empty';
    let sharedQuickProfile = null; // Both HUD and opportunity cue consume the actual quick attack profile.
    let flurryReachPx = null, flurryPreviewRangePx = null; // Project the new approach and strike lengths for the held slot.

    if (slotId === 'tap1') {
      const steps = comboData[attackId];
      const step = Array.isArray(steps) ? steps[0] : null;
      if (step) {
        rangePx = base.rangePx * (step.rangeMul ?? 1) * (comboData.RANGE_SCALE ?? 0.6) * (1 + (stats.rangeMul || 0));
        lungePx = deps.TILE * (step.lungeMul ?? 0) * (comboData.LUNGE_SCALE ?? 1.5) * (1 + (stats.lungeMul || 0));
        halfConeRad = THREE.MathUtils.degToRad(step.halfConeDeg ?? 26);
      }
    } else if (slotId === 'tap2') {
      const tech = quickData.TECHNIQUES?.[attackId];
      if (tech) {
        sharedQuickProfile = quickData.getReachProfile?.(deps, attackId, effects) || null;
        rangePx = base.rangePx * (tech.rangeMul ?? 1) * (quickData.RANGE_SCALE ?? 0.6) * (1 + (stats.rangeMul || 0));
        lungePx = deps.TILE * (quickData.LUNGE_TILE_MUL ?? 0) * (1 + (stats.lungeMul || 0));
        halfConeRad = THREE.MathUtils.degToRad(tech.halfConeDeg ?? 18);
      }
    } else if (attackId === 'chargedBreaker') {
      // The static HUD profile shows Charged Breaker's full-pose envelope.
      // Live release power is lower whenever the weapon has not reached its
      // full Windup pose yet (see combat-charged-breaker.js).
      rangePx = base.rangePx * (chargedData.RANGE_MUL_MAX ?? 1.15) * (1 + (stats.rangeMul || 0));
      lungePx = deps.TILE * (chargedData.LUNGE_TILE_MUL_MAX ?? 4.2) * (1 + (stats.lungeMul || 0));
      halfConeRad = THREE.MathUtils.degToRad(chargedData.HALF_CONE_DEG_MAX ?? 70);
    } else if (attackId === 'counterShield') {
      rangePx = base.rangePx * (counterData.COUNTER_RANGE_MUL ?? 1.7);
      lungePx = rangePx;
      halfConeRad = THREE.MathUtils.degToRad(counterData.COUNTER_HALF_CONE_DEG ?? 35);
    } else if (attackId === 'acceleratingFlurry') {
      const shapeRange = window.WeaponShapeStats?.current?.()?.range || 1; // Same initial strike length/width scale as Flurry.
      rangePx = base.rangePx * (1 + (stats.rangeMul || 0)) * shapeRange;
      const nextLungeMultiplier = flurryData.getNextLungeMultiplier?.() ?? 1; // Read the next held strike's already-computed growth (one when idle).
      const mobility = window.ResourceSystem?.movementMultiplier?.(deps.player, 'lunge') ?? 1; // Preview the same resource-driven travel modifier as the camera lunge.
      const enchantment = window.EnchantmentSystem; // Read-only ranked Living Gust preview; never spend Footing or consume an attack event.
      const weaponKey = deps.currentWeaponKey?.();
      const hasGust = !!enchantment?.hasBase?.('livingGust', weaponKey);
      const gustPower = hasGust ? (enchantment.getEnchantmentPowerMultiplier?.(weaponKey) ?? 1) * (enchantment.levelMultiplier?.(weaponKey, 'livingGust') ?? 1) : 0;
      const gustMultiplier = 1 + ((enchantment?.TUNING?.LIVING_GUST_LUNGE_MULTIPLIER ?? 1) - 1) * gustPower;
      lungePx = deps.TILE * (flurryData.LUNGE_TILE_MUL ?? 1.5) * nextLungeMultiplier * Math.max(0, 1 + (stats.lungeMul || 0)) * mobility * gustMultiplier;
      if (!Number.isFinite(lungePx)) lungePx = 0;
      halfConeRad = THREE.MathUtils.degToRad((flurryData.HALF_CONE_DEG_BASE ?? 29) + Math.min(flurryData.HALF_CONE_DEG_MAX_GROWTH ?? 22, (flurryData.HALF_CONE_DEG_GROWTH_PER_STRIKE ?? 1.4) * (flurryData.getNextStrikeCount?.() ?? 0))) * shapeRange;
      const pitch = Number(deps.getPlayerMeleeAimPitch?.()) || 0; // Read-only base readiness, never spends Footing by preparing an attack.
      const projection = window.Combat.meleeLungeProfile?.(lungePx, pitch, 0, 1, pitch >= 0 ? 1 : 0, pitch >= 0 ? 1 : 0, pitch >= 0); // Match native camera travel projection.
      lungePx = Math.max(0, projection?.distancePx ?? lungePx);
      const pitchCos = Math.max(0, Math.cos(projection?.pitch ?? pitch)); // Horizontal component of the shared melee cone.
      flurryReachPx = lungePx + Math.max(0, rangePx) * pitchCos;
      flurryPreviewRangePx = pitchCos > 1e-6 ? rangePx + lungePx / pitchCos : rangePx;
    }

    halfConeRad = Math.min(Math.PI, halfConeRad * (1 + (stats.coneWidthMul || 0))); // Readiness uses the same AoE width perk as the live strike; reach remains unchanged.
    if (sharedQuickProfile) {
      rangePx = sharedQuickProfile.rangePx;
      lungePx = sharedQuickProfile.horizontalLungePx ?? sharedQuickProfile.lungePx;
      halfConeRad = sharedQuickProfile.halfConeRad;
    }
    const attackRangePx = Math.max(0, rangePx);
    const reachPx = sharedQuickProfile?.reachPx ?? flurryReachPx ?? Math.max(attackRangePx, lungePx);
    return {
      slotId,
      slotLabel: SLOT_LABELS[SLOT_IDS.indexOf(slotId)],
      attackId,
      kind,
      attackRangePx,
      lungePx: Math.max(0, lungePx),
      reachPx,
      previewColliderRangePx: sharedQuickProfile?.previewColliderRangePx ?? flurryPreviewRangePx ?? reachPx, // The hitbox probe projects the vector length itself.
      halfConeRad,
      label: window.Combat.abilities?.get?.(attackId)?.label || attackId || 'Empty',
    };
  }

  function profiles() {
    const deps = window.Combat?.deps;
    if (!deps?.player || !deps.TILE || !window.Combat?.loadout) return [];
    const shared = window.Combat.playerAttackReach?.getHudProfiles(deps); // Static mastery/weapon geometry is shared across all consumers.
    if (shared) return shared;
    const loadout = window.Combat.loadout.get?.() || {};
    return SLOT_IDS.map(slotId => baseAttackProfile(slotId, loadout[slotId], deps));
  }

  function targetState(deps, direction, slotProfiles) {
    const area = deps.getCurrentArea?.() || deps.currentArea?.() || null;
    const origin = new THREE.Vector3(
      deps.player.x / deps.TILE,
      deps.player.avatarRef?.group?.position?.y || 0.55,
      deps.player.y / deps.TILE,
    );
    const ax = Number(direction.x) || 0, ay = Number(direction.y) || 0, az = Number(direction.z) || 0; // Zero X is a valid north/south aim.
    const aim = new THREE.Vector3(ax * ax + ay * ay + az * az < 1e-8 ? 1 : ax, ay, az).normalize();
    let maxReachPx = 0;
    for (const profile of slotProfiles) if (profile.attackId && profile.reachPx > maxReachPx) maxReachPx = profile.reachPx;
    const maxReachWorld = maxReachPx / deps.TILE + OUT_OF_REACH_MARGIN_WORLD;
    const nowMs = typeof performance === 'undefined' ? Date.now() : performance.now(); // Use elapsed time, not number of rendered frames.
    const roster = deps.hostileObjects; // One shared actor registry; it is only traversed when candidate discovery is due.
    const rosterSize = roster?.size ?? roster?.length ?? -1; // Creature spawns/despawns invalidate candidate decisions immediately.
    const previous = targetState._candidateCache; // This HUD owns one short-lived candidate cache, independent of projectile targeting.
    const stillNearOrigin = previous && Math.hypot(origin.x - previous.x, origin.z - previous.z) < 0.16;
    const stillFacing = previous && (aim.x * previous.aimX + aim.y * previous.aimY + aim.z * previous.aimZ) > 0.996;
    const canReuse = stillNearOrigin && stillFacing && previous.area === area &&
      previous.roster === roster && previous.rosterSize === rosterSize &&
      previous.maxReachWorld === maxReachWorld && nowMs < previous.nextAt;
    let candidates;
    if (canReuse) {
      candidates = previous.candidates;
      targetState._candidateCacheHits = (targetState._candidateCacheHits || 0) + 1; // Read only when the mobile HUD diagnostics snapshot is requested.
    } else {
      candidates = []; // The full hostile and camera-ray scans run at most about 12.5Hz while stationary.
      let focused = null; // Perform one interaction-ray query, then consider only local off-axis attack targets.
      if (maxReachPx > 0) {
        try { focused = deps.getMeleeReticleTarget?.() || null; } catch (_) {}
      }
      if (focused?.health > 0 && (!area || focused.areaId === area)) candidates.push({ entity: focused, source: 'combat-target' });
      if (maxReachPx > 0) for (const entity of (roster || [])) {
        if (!entity || entity === focused || entity.health <= 0 || (area && entity.areaId !== area) || entity._denHidden) continue;
        const halfWidthWorld = Math.max(1.5, Number(entity.halfWidth || entity.radius || 0) / deps.TILE); // Large hitboxes may reach the player even when their centers are farther away.
        const reach = maxReachWorld + halfWidthWorld;
        if (Math.abs(entity.x / deps.TILE - origin.x) > reach || Math.abs(entity.y / deps.TILE - origin.z) > reach) continue;
        candidates.push({ entity, source: 'nearby-cone' });
      }
      targetState._candidateCache = {
        candidates, area, roster, rosterSize, maxReachWorld, nextAt: nowMs + 80,
        x: origin.x, z: origin.z, aimX: aim.x, aimY: aim.y, aimZ: aim.z,
      }; // Move/turn, attack range, area or roster changes break the lease immediately.
      targetState._candidateScans = (targetState._candidateScans || 0) + 1; // Number of full candidate discoveries since module load.
    }
    let selected = null;
    for (const candidate of candidates) {
      const target = candidate.entity;
      if (!target || target.health <= 0 || target._denHidden || (area && target.areaId !== area)) continue; // Death, hiding and area changes invalidate a cached actor on this frame.
      const halfWidthWorld = Math.max(1.5, Number(target.halfWidth || target.radius || 0) / deps.TILE);
      const reach = maxReachWorld + halfWidthWorld;
      if (Math.abs(target.x / deps.TILE - origin.x) > reach || Math.abs(target.y / deps.TILE - origin.z) > reach) continue; // Moving enemies cannot leave stale readiness after a cache hit.
      const hitbox = window.RangedWeapons?.actorHitbox?.(target);
      const closest = hitbox?.box?.clampPoint?.(origin, new THREE.Vector3())
        || new THREE.Vector3(target.x / deps.TILE, origin.y, target.y / deps.TILE);
      const distanceWorld = closest.distanceTo(origin);
      // meleeHit can only succeed when some part of the target lies within
      // reach horizontally, so every hostile in the area no longer pays a
      // full 3D collider test per slot per frame.
      const outOfReach = Math.hypot(closest.x - origin.x, closest.z - origin.z) > maxReachWorld;
      const ready = slotProfiles.map(profile => {
        if (outOfReach || !profile.attackId || profile.reachPx <= 0) return false;
        try {
          const result = window.Combat?.meleeHit?.(deps.player, target, {
            rangePx: profile.previewColliderRangePx ?? profile.reachPx,
            halfConeRad: profile.halfConeRad,
            direction: aim,
            debug: false,
          });
          if (result != null) return !!(result.hit ?? result.ok ?? result);
        } catch (err) {}
        const vertical = window.RangedWeapons?.meleeReachCheck?.(deps.player, target, 0.4);
        const horizontal = Math.hypot(target.x - deps.player.x, target.y - deps.player.y);
        return horizontal <= profile.reachPx && (!vertical || vertical.reachable !== false);
      });
      const state = { target: target.id || target.name || 'hostile', targetSource: candidate.source, ready, distanceWorld };
      if (!selected || ready.some(Boolean)) {
        selected = state;
        if (ready.some(Boolean)) break;
      }
    }
    if (!selected) return { target: null, targetSource: null, ready: slotProfiles.map(() => false), distanceWorld: null };
    return selected;
  }

  function refresh() {
    const root = ensureReticle();
    const deps = window.Combat?.deps;
    const visible = !!root && meleeWeaponDrawn() && !gameplayReticleSuppressed();
    if (!root || !deps?.player || !visible) {
      if (root) setIfChanged(root.style, 'display', 'none');
      if (lastSnapshot.visible) lastSnapshot = { visible: false, target: null, slots: [] };
      return false;
    }

    const slotProfiles = profiles();
    const direction = deps.getPlayerMeleeAimDirection?.() || { x: 1, y: 0, z: 0 };
    const state = targetState(deps, direction, slotProfiles);
    setIfChanged(root.style, 'display', 'block');
    pieces.forEach((piece, index) => {
      const profile = slotProfiles[index] || {};
      const unlocked = !!profile.attackId;
      const ready = unlocked && !!state.ready[index];
      const neutralOpacity = unlocked ? RETICLE_OPACITY : RETICLE_OPACITY * 0.72;
      setIfChanged(piece.neutral, 'title', profile.slotLabel ? profile.slotLabel + ': ' + profile.label : '');
      setIfChanged(piece.color, 'title', piece.neutral.title);
      setIfChanged(piece.neutral.style, 'opacity', ready ? '0' : String(neutralOpacity));
      setIfChanged(piece.color.style, 'opacity', ready ? '1' : '0');
      setIfChanged(piece.quadrant.style, 'transform', `scale(${ready ? READY_SCALE : 1})`);
    });
    lastSnapshot = {
      visible: true,
      target: state.target,
      targetSource: state.targetSource,
      distanceWorld: state.distanceWorld,
      slotProfiles,
      ready: state.ready,
    };
    return true;
  }

  function snapshot() {
    // Keep frame-time inputs, but construct the diagnostic slot tree only when
    // requested. Profiles/readiness are freshly produced by the unchanged tests.
    const result = lastSnapshot.visible ? {
      visible: true,
      target: lastSnapshot.target,
      targetSource: lastSnapshot.targetSource,
      distanceWorld: lastSnapshot.distanceWorld,
      slots: lastSnapshot.slotProfiles.map((profile, index) => ({
        slot: profile.slotId,
        attack: profile.label,
        attackId: profile.attackId,
        lungeDistancePx: profile.lungePx,
        reachDistancePx: profile.reachPx,
        ready: !!lastSnapshot.ready[index],
        color: SLOT_COLORS[index],
        colorBlend: lastSnapshot.ready[index] ? 1 : 0,
        scale: lastSnapshot.ready[index] ? READY_SCALE : 1,
      })),
    } : { visible: false, target: null, slots: [] }; // Public diagnostic result; never exposes the retained frame inputs.
    return { ...result, asset: RETICLE_URL, sizePx: [RETICLE_WIDTH_PX, RETICLE_HEIGHT_PX], opacity: RETICLE_OPACITY,
      candidateSearches: targetState._candidateScans || 0, candidateCacheHits: targetState._candidateCacheHits || 0 }; // Mobile-readable evidence that full-roster decisions are no longer frame-bound.
  }

  function tick() {
    refresh();
  }

  function init() {
    ensureReticle();
    refresh();
    window.RuntimeFrameScheduler.register(SCHEDULER_ID, tick, {
      phase: 'post-game',
      owner: 'MeleeHudReticle',
      description: 'Updates melee readiness quadrants and their current target.',
    });
  }

  function dispose() {
    window.RuntimeFrameScheduler.unregister(SCHEDULER_ID);
    container?.remove?.();
    container = null;
    pieces = [];
    lastSnapshot = { visible: false, target: null, slots: [] };
    targetState._candidateCache = null; // Release old actors when the HUD module is torn down.
  }

  window.MeleeHudReticle = {
    refresh,
    dispose,
    snapshot,
    slotColors: Object.freeze([...SLOT_COLORS]), // Canonical action palette shared with color-coded scroll bindings.
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
