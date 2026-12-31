// Game-facing integration for alcohol/drunkenness outside the resource model.
//
// Resource math: combat-core/resource-system
// Body/gait visuals: drunk-locomotion + player-body-transform-composer
// Body-bound attachments: player-body-attachment-bridge
//
// This module owns only blackout timing/safety, drunken movement inertia,
// held food/drink consumption, and adapters to late-created gameplay systems.
(() => {
  'use strict';

  const RS = window.ResourceSystem;
  if (!RS || window.__hobunjiDrunkGameplayBridgeInstalled) return;
  window.__hobunjiDrunkGameplayBridgeInstalled = true;

  const DRUNK_FOOTING_ID = 'drunkenFooting';
  const DRUNK_HEALTH_ID = 'drunkenHealth';
  const DRUNK_RECOVERY_PER_SEC = 0.02;
  const GAME_DAY_SECONDS = 288;
  const GAME_DAY_MINUTES = 16 * 60;
  const DEFAULT_SWIGS_PER_BOTTLE = 4;
  const NPC_MAX_SOBRIETY = 100;
  const BLACKOUT_MIN_SKIP_MINUTES = 30;
  const BLACKOUT_MINUTES_PER_PERCENT = 10;
  const FOOTING_SPEED_MUL_MIN = 0.55;
  const STOP_LAMBDA_LIGHT_DRUNK = 9.0;
  const STOP_LAMBDA_MAX_DRUNK = 2.1;
  const BLACKOUT_ACTION_SETTLE_MS = 750;

  let devDeps = null;
  let mountDeps = null;
  let itemDeps = null;
  let inertiaVX = 0;
  let inertiaVY = 0;
  let lastPlayerX = null;
  let lastPlayerY = null;
  let lastPostAt = performance.now();
  let consumeLockUntil = 0;
  let quickPotionActive = false; // Guards the visual-only potion session until recovery or interruption.
  let bottleSwigs = {}; // Persisted by game.js; stores { remaining, total, stars } for each stack's currently open bottle.
  let npcAlcoholState = {}; // Persisted by game.js; stores NPC sobriety and no-teleport blackout deadlines.
  let virtualDrink = null; // Optional temporary held drink with no inventory entry (the Gorkunash keg cup); see registerVirtualDrink.
  let virtualSwigs = 0; // Bumped whenever a virtual swig is served, so wrappers that watch bottle state notice it.

  const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
  const lerp = (a, b, t) => a + (b - a) * t;

  function isAlcoholDef(def) {
    if (!def || def.isCookedFood || def.edible === false || def.requiresPreparation || (def.useMode && def.useMode !== 'drink')) return false; // A wine-flavored meal or gift bottle is not alcohol.
    const tags = (def.tags || []).map(tag => String(tag).toLowerCase());
    return /\b(alcohol|wine|sake|vodka|nectar|airag|liquor|spirits?|beer|ale|mead|cider)\b/
      .test(`${def.label || ''} ${tags.join(' ')}`.toLowerCase());
  }

  function swigsPerBottle(def) {
    return Math.max(1, Math.round(Number(def?.swigsPerBottle) || DEFAULT_SWIGS_PER_BOTTLE));
  }

  function bottleQualityFallback(def) {
    return Math.max(1, Math.min(5, Number(def?.cookingDefaultStars) || 3));
  }

  // Reads (without consuming) the quality tier a freshly opened bottle of
  // `key` would draw from — the same lowest-first policy every other
  // automatic/ordinary consumption uses, so opening a bottle can't quietly
  // reach for the player's best stock. The exact unit is only actually
  // removed from the quality bucket once the bottle is finished (see
  // consumeBottleSwig) so a save/reload mid-bottle can't lose track of it.
  function peekBottleStars(key, def) {
    const tracked = Number(window.CookingSystem?.peekLowestQuality?.(key));
    return Number.isFinite(tracked) ? Math.max(1, Math.min(5, Math.round(tracked))) : bottleQualityFallback(def);
  }

  function getBottleSwigStatus(key, def, inventory = itemDeps?.inventory) {
    if (!key || !isAlcoholDef(def) || !(Number(inventory?.[key]) > 0)) return null;
    const total = swigsPerBottle(def);
    const saved = bottleSwigs[key];
    const savedRemaining = Math.round(Number(saved?.remaining));
    const remaining = Number.isFinite(savedRemaining) && savedRemaining > 0 && savedRemaining <= total ? savedRemaining : total;
    const stars = Number.isFinite(Number(saved?.stars)) ? Math.max(1, Math.min(5, Math.round(Number(saved.stars)))) : peekBottleStars(key, def);
    return { key, remaining, total, stars, bottleCount: Math.max(0, Math.floor(Number(inventory[key]) || 0)) };
  }

  function consumeBottleSwig(key, def, inventory = itemDeps?.inventory) {
    const status = getBottleSwigStatus(key, def, inventory);
    if (!status) return { ok: false, message: 'No alcoholic drink to consume.' };
    const remaining = status.remaining - 1;
    let bottleFinished = false;
    if (remaining <= 0) {
      // The final swig removes the exact quality unit this bottle was
      // opened from — never a fresh lowest-first pick — so a bottle's stars
      // can't drift if the player's stock composition changed mid-bottle.
      const consumed = window.CookingSystem?.consumeQuality?.(key, status.stars, 1);
      if (!consumed) {
        inventory[key] = Math.max(0, (Number(inventory[key]) || 0) - 1);
        itemDeps?.clampInventoryStack?.(key);
      }
      delete bottleSwigs[key];
      bottleFinished = true;
    } else {
      bottleSwigs[key] = { remaining, total: status.total, stars: status.stars };
    }
    return {
      ok: true,
      bottleFinished,
      remaining: bottleFinished && (Number(inventory[key]) || 0) > 0 ? status.total : Math.max(0, remaining),
      total: status.total,
      stars: status.stars,
      bottleCount: Math.max(0, Math.floor(Number(inventory[key]) || 0)),
    };
  }

  function serializeBottleSwigs() {
    return Object.fromEntries(Object.entries(bottleSwigs)
      .filter(([key, value]) => (!itemDeps?.inventory || Number(itemDeps.inventory[key]) > 0)
        && Number.isFinite(Number(value?.remaining)) && Number(value.remaining) > 0)
      .map(([key, value]) => [key, {
        remaining: Math.round(Number(value.remaining)),
        total: Math.max(1, Math.round(Number(value.total)) || DEFAULT_SWIGS_PER_BOTTLE),
        stars: Math.max(1, Math.min(5, Math.round(Number(value.stars)) || 3)),
      }]));
  }

  function restoreBottleSwigs(saved) {
    bottleSwigs = {};
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      Object.entries(saved).forEach(([key, value]) => {
        // Legacy save shape: a plain remaining-swig count with no tracked
        // quality — fall back to this item's default star rating so an
        // in-progress bottle from before this system still opens cleanly.
        if (typeof value === 'number' || typeof value === 'string') {
          const remaining = Math.round(Number(value));
          if (Number.isFinite(remaining) && remaining > 0) {
            bottleSwigs[key] = { remaining, total: DEFAULT_SWIGS_PER_BOTTLE, stars: bottleQualityFallback(itemDeps?.ITEM_DEFS?.[key]) };
          }
          return;
        }
        const remaining = Math.round(Number(value?.remaining));
        if (!Number.isFinite(remaining) || remaining <= 0) return;
        bottleSwigs[key] = {
          remaining,
          total: Math.max(1, Math.round(Number(value.total)) || DEFAULT_SWIGS_PER_BOTTLE),
          stars: Math.max(1, Math.min(5, Math.round(Number(value.stars)) || bottleQualityFallback(itemDeps?.ITEM_DEFS?.[key]))),
        };
      });
    }
    return serializeBottleSwigs();
  }

  // A temporary drink owner (the festival keg cup) supplies { current() -> {key,def,remaining,total,stars}|null,
  // consumeSwig() -> {ok,remaining,total,stars}, drinkSwig() -> {ok,message}, onNpcSwig(npcId) }. Everything else
  // (hold-to-drink animation, swig offers, drunkenness, blackouts) is the ordinary alcohol pipeline.
  function registerVirtualDrink(provider) { virtualDrink = provider || null; }
  function virtualHeld() {
    const current = virtualDrink?.current?.();
    return current?.def && current.key ? current : null;
  }

  function absoluteGameMinute() {
    const calendar = itemDeps?.calendar;
    if (!calendar) return 0;
    return Math.max(0, (Math.max(1, Number(calendar.day) || 1) - 1) * GAME_DAY_MINUTES
      + clamp01(calendar.time01) * GAME_DAY_MINUTES);
  }

  function npcState(npcId) {
    const id = String(npcId || '');
    if (!id) return null;
    const existing = npcAlcoholState[id] || {};
    const normalized = {
      sobriety: Math.max(0, Math.min(NPC_MAX_SOBRIETY,
        Number.isFinite(Number(existing.sobriety)) ? Number(existing.sobriety) : NPC_MAX_SOBRIETY)),
      blackoutUntilMinute: Math.max(0, Number(existing.blackoutUntilMinute) || 0),
      lastDrinkKey: existing.lastDrinkKey || null,
    };
    npcAlcoholState[id] = normalized;
    return normalized;
  }

  function npcDrunkFraction(npcId) {
    const state = npcState(npcId);
    return state ? clamp01(1 - state.sobriety / NPC_MAX_SOBRIETY) : 0;
  }

  function npcBlackoutMinutes(deficitPercent) {
    return Math.max(BLACKOUT_MIN_SKIP_MINUTES,
      Math.round(Math.max(1, Number(deficitPercent) || 0) * BLACKOUT_MINUTES_PER_PERCENT));
  }

  function addNpcDrunkenness(npcId, amount, sourceKey) {
    const state = npcState(npcId);
    if (!state) return { ok: false };
    const before = state.sobriety;
    const attempted = before - Math.max(0, Number(amount) || 0);
    state.sobriety = Math.max(0, attempted);
    state.lastDrinkKey = sourceKey || null;
    const overflow = Math.max(0, -attempted);
    const reachedZero = before > 0 && state.sobriety <= 0;
    const blackout = reachedZero || overflow > 0;
    const deficitPercent = blackout ? Math.max(1, overflow / NPC_MAX_SOBRIETY * 100) : 0;
    const blackoutMinutes = blackout ? npcBlackoutMinutes(deficitPercent) : 0;
    if (blackout) {
      state.blackoutUntilMinute = Math.max(state.blackoutUntilMinute,
        absoluteGameMinute() + blackoutMinutes);
    }
    return {
      ok: true,
      sobrietyBefore: before,
      sobriety: state.sobriety,
      drunkFraction: npcDrunkFraction(npcId),
      blackout,
      deficitPercent,
      blackoutMinutes,
    };
  }

  function isNpcBlackedOut(npcId) {
    const state = npcState(npcId);
    return !!state && state.blackoutUntilMinute > absoluteGameMinute();
  }

  function npcSpeedMultiplier(npcId) {
    const sobriety = npcState(npcId)?.sobriety ?? NPC_MAX_SOBRIETY;
    const fraction = clamp01(sobriety / NPC_MAX_SOBRIETY);
    return FOOTING_SPEED_MUL_MIN + (1 - FOOTING_SPEED_MUL_MIN) * fraction;
  }

  function serializeNpcAlcoholState() {
    return Object.fromEntries(Object.entries(npcAlcoholState).map(([id, value]) => {
      const state = npcState(id);
      return [id, {
        sobriety: Math.round(state.sobriety * 1000) / 1000,
        blackoutUntilMinute: Math.round(state.blackoutUntilMinute * 1000) / 1000,
        lastDrinkKey: state.lastDrinkKey,
      }];
    }).filter(([, value]) => value.sobriety < NPC_MAX_SOBRIETY || value.blackoutUntilMinute > 0));
  }

  function restoreNpcAlcoholState(saved) {
    npcAlcoholState = saved && typeof saved === 'object' && !Array.isArray(saved)
      ? JSON.parse(JSON.stringify(saved))
      : {};
    Object.keys(npcAlcoholState).forEach(npcState);
    return serializeNpcAlcoholState();
  }

  function approach(current, target, maxDelta) {
    const delta = target - current;
    return Math.abs(delta) <= maxDelta ? target : current + Math.sign(delta) * maxDelta;
  }

  function chainFutureSetter(name, beforeSet, afterSet) {
    const desc = Object.getOwnPropertyDescriptor(window, name);
    const previousSet = desc?.set;
    if (typeof previousSet !== 'function') return false;
    Object.defineProperty(window, name, {
      configurable: true,
      get: desc.get,
      set(value) {
        beforeSet?.(value);
        previousSet.call(window, value);
        afterSet?.(value);
      },
    });
    return true;
  }

  function hookFutureInit(name, onInit) {
    function patch(api) {
      if (!api?.init || api.__drunkGameplayInitHooked) return;
      const originalInit = api.init.bind(api);
      api.init = function drunkGameplayAwareInit(injectedDeps) {
        const result = originalInit(injectedDeps);
        onInit(injectedDeps);
        return result;
      };
      api.__drunkGameplayInitHooked = true;
    }

    if (window[name]) {
      patch(window[name]);
      return;
    }

    // Chain onto any future-global setter another module already installed
    // on this same property (e.g. technique-scrolls.js's own lazy item-deps
    // hook on FarmCrates) instead of replacing it outright — a bare
    // Object.defineProperty below would silently discard that earlier trap
    // the moment the real object is assigned, so its own patch() would
    // never fire and its captured deps would stay permanently incomplete.
    if (chainFutureSetter(name, null, patch)) return;

    const desc = Object.getOwnPropertyDescriptor(window, name);
    if (desc && !desc.configurable) return;
    let value;
    Object.defineProperty(window, name, {
      configurable: true,
      get() { return value; },
      set(next) {
        value = next;
        patch(next);
      },
    });
  }

  // Alchemy is exposed through a future-global setter by combat-core. Preserve
  // that chain and publish the authored potion table under the generic name the
  // held-consumable path expects.
  chainFutureSetter('AlchemySystem', null, api => {
    if (api?.ALCHEMY_POTION_ITEMS) api.POTION_ITEMS = api.ALCHEMY_POTION_ITEMS;
  });

  // DevSpawner's dependency bag contains a few game-owned helpers this adapter
  // needs. Keep the reference private rather than exporting another shared
  // global bag. The separate body-attachment bridge may wrap the same init;
  // each wrapper is additive and preserves the previous one.
  chainFutureSetter('DevSpawner', api => {
    if (!api?.init || api.__drunkenZoneCompatInstalled) return;
    const originalInit = api.init.bind(api);
    api.init = function drunkenZoneCompatInit(injectedDeps) {
      if (injectedDeps && !injectedDeps._isZoneArea) {
        injectedDeps._isZoneArea = area => !!injectedDeps.EXTERIOR_ZONES?.[area];
      }
      if (injectedDeps?.startSceneTransition && !injectedDeps.__drunkTransitionSettleWrapped) {
        const originalStartSceneTransition = injectedDeps.startSceneTransition;
        injectedDeps.startSceneTransition = function drunkSafeSceneTransition(callback) {
          const wait = Math.max(0,
            (Number(window.__hobunjiBlackoutTravelHoldUntil) || 0) - performance.now());
          if (wait > 0) {
            setTimeout(() => originalStartSceneTransition(callback), wait);
            return;
          }
          return originalStartSceneTransition(callback);
        };
        injectedDeps.__drunkTransitionSettleWrapped = true;
      }
      devDeps = injectedDeps;
      return originalInit(injectedDeps);
    };
    api.__drunkenZoneCompatInstalled = true;
  }, null);

  hookFutureInit('Mounts', deps => { mountDeps = deps; });
  hookFutureInit('FarmCrates', deps => { itemDeps = deps; });

  function drunkFootingFraction(player) {
    const max = Math.max(0, Number(player?.maxFooting) || 0);
    return max
      ? clamp01((Number(player?.afflictions?.[DRUNK_FOOTING_ID]) || 0) / max)
      : 0;
  }

  function footingSpeedMuls(player) {
    const max = Math.max(0, Number(player?.maxFooting) || 0);
    if (!max) return { legacy: 1, desired: 1 };
    const footing = Math.max(0, Number(player?.footing) || 0);
    const effectiveMax = Math.max(0, Number(RS.getEffectiveMax?.(player, 'footing')) || 0);
    const legacyFrac = clamp01(footing / max);
    const ordinaryFrac = effectiveMax > 0 ? clamp01(footing / effectiveMax) : 1;
    return {
      legacy: FOOTING_SPEED_MUL_MIN + (1 - FOOTING_SPEED_MUL_MIN) * legacyFrac,
      desired: FOOTING_SPEED_MUL_MIN + (1 - FOOTING_SPEED_MUL_MIN) * ordinaryFrac,
    };
  }

  // Predict blackout before combat-core performs its synchronous travel so an
  // already-started tool action can resolve against its original map grid.
  // Afterwards recover drunken afflictions by the gameplay-time equivalent of
  // the skipped in-world minutes.
  const originalAddDrunkenness = RS.addDrunkenness?.bind(RS);
  if (originalAddDrunkenness && !RS.__blackoutSobrietyRecoveryInstalled) {
    RS.addDrunkenness = function blackoutSobrietyAwareAdd(entity, footingAmount, healthAmount, opts = {}) {
      const player = window.Combat?.deps?.player;
      if (entity === player) {
        const max = Math.max(0, Number(entity?.maxFooting) || 0);
        const before = Math.max(0, Number(entity?.afflictions?.[DRUNK_FOOTING_ID]) || 0);
        const attempted = before + Math.max(0, Number(footingAmount) || 0);
        const willBlackout = max > 0 && attempted >= max && (before < max || attempted > max);
        if (willBlackout) {
          window.__hobunjiBlackoutTravelHoldUntil = Math.max(
            Number(window.__hobunjiBlackoutTravelHoldUntil) || 0,
            performance.now() + BLACKOUT_ACTION_SETTLE_MS
          );
        }
      }

      const result = originalAddDrunkenness(entity, footingAmount, healthAmount, opts);
      if (!result?.blackout || entity !== player) return result;

      const skippedMinutes = Number(window.HobunjiAlcohol?.getDebug?.()?.lastBlackout?.skippedMinutes) || 0;
      const elapsedTickSeconds = skippedMinutes * GAME_DAY_SECONDS / GAME_DAY_MINUTES;
      const recovery = Math.max(0, elapsedTickSeconds * DRUNK_RECOVERY_PER_SEC);
      if (!(recovery > 0)) return result;

      const footingRecovered = RS.recoverAfflictionNaturally(entity, DRUNK_FOOTING_ID,
        recovery * RS.getAfflictionNaturalRecoveryScale(DRUNK_FOOTING_ID));
      RS.recoverAfflictionNaturally(entity, DRUNK_HEALTH_ID,
        recovery * RS.getAfflictionNaturalRecoveryScale(DRUNK_HEALTH_ID));
      if (footingRecovered > 0) {
        entity.footing = Math.min(
          RS.getEffectiveMax(entity, 'footing'),
          (Number(entity.footing) || 0) + footingRecovered
        );
      }
      RS.enforceCaps(entity);
      result.sobrietyRecovered = recovery;
      return result;
    };
    RS.__blackoutSobrietyRecoveryInstalled = true;
  }

  function movementInput() {
    if (!mountDeps) return { active: false, x: 0, y: 0, strength: 0, keyboard: false, rawX: 0, rawY: 0, cameraRelative: false, cameraFacingRad: null };
    const keyboard = mountDeps.getKeyboardVector?.() || { active: false, x: 0, y: 0 };
    const rawX = Number(keyboard.active ? keyboard.x : mountDeps.input?.x) || 0; // Kept for debug so raw input can be compared with the resolved world vector.
    const rawY = Number(keyboard.active ? keyboard.y : mountDeps.input?.y) || 0; // Kept for debug so raw input can be compared with the resolved world vector.
    let x = rawX; // Resolved below into the same world-space direction used by ordinary movement.
    let y = rawY; // Resolved below into the same world-space direction used by ordinary movement.
    const strength = Math.min(1, Math.hypot(rawX, rawY));
    let cameraRelative = false; // Exposed in getDebug() to verify Shoulder Cam used the camera basis.
    let cameraFacingRad = null; // Exposed in getDebug() alongside the resolved movement vector.
    if (strength > 0.001 && mountDeps.isShoulderSurfMode?.()) {
      const aim = Number(mountDeps.cameraFacingAngleRad?.()); // Same camera-facing basis used by on-foot and mounted movement.
      if (Number.isFinite(aim)) {
        const s = Math.sin(aim), c = Math.cos(aim); // Used by the shared Shoulder Cam input rotation formula.
        const resolvedX = -x * s - y * c; // Camera-relative input converted to the game's world X axis.
        const resolvedY = x * c - y * s; // Camera-relative input converted to the game's world Y axis.
        x = resolvedX;
        y = resolvedY;
        cameraRelative = true;
        cameraFacingRad = aim;
      }
    }
    return {
      active: strength > 0.001,
      x,
      y,
      strength,
      keyboard: !!keyboard.active,
      rawX,
      rawY,
      cameraRelative,
      cameraFacingRad,
    };
  }

  function terrainSpeedMul(player) {
    const tileSize = Number(devDeps?.TILE) || 55;
    const grid = devDeps?.getActiveGrid?.();
    const col = Math.floor((Number(player?.x) || 0) / tileSize);
    const row = Math.floor((Number(player?.y) || 0) / tileSize);
    const tile = grid?.[row]?.[col];
    if (!tile || tile.incline) return 1;
    return tile.type === 'river' || tile.type === 'stream' ? 0.5 : 1;
  }

  function updateDrunkMomentum(dt) {
    const player = window.Combat?.deps?.player;
    if (!player || !mountDeps) return;

    const drunk = drunkFootingFraction(player);
    const mounted = window.Mounts?.rideState && window.Mounts.rideState !== 'none';
    if (!(drunk > 0) || player.prone || player.climbing || player.lunging || mounted) {
      inertiaVX = inertiaVY = 0;
      lastPlayerX = Number(player.x) || 0;
      lastPlayerY = Number(player.y) || 0;
      return;
    }

    if (window.PlayerChat?.isOpen
      || document.getElementById('npcDialogue')?.classList.contains('open')
      || document.getElementById('menuPanel')?.classList.contains('open')) {
      inertiaVX = inertiaVY = 0;
      return;
    }

    const move = movementInput();
    const { legacy: legacyFootingMul, desired: desiredFootingMul } = footingSpeedMuls(player);

    if (move.active) {
      const analogEase = move.keyboard ? 1 : (0.28 + 0.72 * move.strength);
      const baseSpeed = (Number(mountDeps.MOVE_SPEED) || 238)
        * terrainSpeedMul(player)
        * analogEase
        * (window.Combat?.getMovementSpeedMul?.() ?? 1)
        * (mountDeps.getAlchemySpeedMul?.() ?? window.AlchemySystem?.getSpeedMul?.() ?? 1)
        * (mountDeps.getDevGlobalSpeedMul?.() ?? 1);
      const desiredSpeed = baseSpeed * desiredFootingMul;
      const targetVx = move.x * desiredSpeed;
      const targetVy = move.y * desiredSpeed;
      const accel = Math.max(1, Number(mountDeps.ACCEL) || 980);
      const legacyStep = accel * legacyFootingMul * dt;
      const prechargeX = targetVx + Math.sign(targetVx || move.x) * legacyStep;
      const prechargeY = targetVy + Math.sign(targetVy || move.y) * legacyStep;
      const catchup = accel * dt * 2.25;
      player.vx = approach(Number(player.vx) || 0, prechargeX, catchup);
      player.vy = approach(Number(player.vy) || 0, prechargeY, catchup);
      inertiaVX = targetVx;
      inertiaVY = targetVy;
    } else {
      const decay = Math.exp(-Math.max(
        0.1,
        lerp(STOP_LAMBDA_LIGHT_DRUNK, STOP_LAMBDA_MAX_DRUNK, drunk)
      ) * dt);
      inertiaVX *= decay;
      inertiaVY *= decay;

      let idealSpeed = Math.hypot(inertiaVX, inertiaVY);
      if (idealSpeed < 2) {
        inertiaVX = inertiaVY = 0;
        idealSpeed = 0;
      }

      const px = Number(player.x) || 0;
      const py = Number(player.y) || 0;
      if (lastPlayerX != null
        && Math.hypot(px - lastPlayerX, py - lastPlayerY) < 0.02
        && idealSpeed > 30) {
        inertiaVX = inertiaVY = 0;
        idealSpeed = 0;
      }

      if (idealSpeed > 0) {
        const prechargedSpeed = idealSpeed + Math.max(0, Number(mountDeps.DECEL) || 1850) * dt;
        player.vx = inertiaVX / idealSpeed * prechargedSpeed;
        player.vy = inertiaVY / idealSpeed * prechargedSpeed;
      } else {
        player.vx = player.vy = 0;
      }
    }

    lastPlayerX = Number(player.x) || 0;
    lastPlayerY = Number(player.y) || 0;
  }

  function recipeScrollIdForHeld(key, def) {
    const authoredId = def?.alchemyRecipeScrollId; // Used when the selectable inventory entry already carries canonical recipe metadata.
    if (authoredId && window.AlchemySystem?.RECIPE_DEFS?.[authoredId]) return authoredId;
    const match = /^alchemy_recipe_(.+)$/.exec(String(key || '')); // Used as a stable fallback when a generated recipe item reached the item wheel before metadata enrichment.
    const keyedId = match?.[1] || null; // Used to verify the physical recipe key against the authored reaction registry before classifying it as readable.
    return keyedId && window.AlchemySystem?.RECIPE_DEFS?.[keyedId] ? keyedId : null;
  }

  function isPotionOrDrink(key, def) {
    const kind = foodActionKind(key, def); // Preserve the wheel predicate without a second semantic classifier.
    return kind === 'drink' || kind === 'foodDrink';
  }

  function isFood(def) {
    if (!def || def.useMode === 'gift') return false; // Gift bottles never enter a generic food fallback.
    return !!window.CookingSystem?.foodUseKind?.(def);
  }

  // Potion payloads and alcohol retain their owners; ordinary liquids share food consumption.
  function foodActionKind(key, def) {
    if (!key || !def || recipeScrollIdForHeld(key, def)) return null;
    if (def.isCookedFood) return window.CookingSystem?.foodUseKind?.(def) || null; // Meals containing wine are not bottles.
    if (def.useMode && !['eat', 'drink'].includes(def.useMode)) return null;
    const alchemy = window.AlchemySystem; // Explicit potion modes win over broad food tags.
    const payload = alchemy?.POTION_ITEMS?.[key] || alchemy?.parseBrewedItemKey?.(key) || alchemy?.getPotionEffectsFromKey?.(key);
    if (payload?.recipeId) return alchemy?.RECIPE_DEFS?.[payload.recipeId]?.useMode === 'drink' ? 'drink' : null;
    if (payload?.legacyEffects || isAlcoholDef(def)) return 'drink';
    return window.CookingSystem?.foodUseKind?.(def) || null;
  }

  // Describes the selected held consumable without mutating inventory.
  // The action bar uses this to make consumption a normal configurable item action.
  function getHeldConsumable() {
    if (window.CharacterActionLocks?.isLocked?.('player', 'actions')) return null;
    // Held mode changes synchronously when the mobile item dial is released;
    // the rendered plane becomes visible on the following animation frame.
    // Using semantic mode prevents that one-frame delay from caching an empty arch.
    const heldMode = itemDeps?.getHeldMode?.();
    if (heldMode != null ? heldMode !== 'item' : !window.PlayerBodyTransformComposer?.hasVisibleHeldItem?.()) return false;

    const virtual = virtualHeld(); // A temporary festival cup is displayed instead of the selected inventory item.
    if (virtual) return { key: virtual.key, def: virtual.def, inventory: null, kind: 'drink', virtual };
    const active = itemDeps?.getActiveInventoryItem?.();
    const key = active?.key;
    const canonicalDef = key ? itemDeps?.ITEM_DEFS?.[key] : null; // Used when the caller exposes canonical metadata in addition to the lightweight selectable entry.
    const def = canonicalDef ? { ...active, ...canonicalDef, key } : active; // Used so canonical semantic fields win without losing item-wheel-only presentation/context fields.
    const inventory = itemDeps?.inventory;
    if (!key || !def || !inventory || (inventory[key] || 0) < 1) return false;
    if (window.AlchemySystem?.REAGENT_DEFS?.[key]) return { key, def, inventory, kind: 'rawReagent' };
    const recipeScrollId = recipeScrollIdForHeld(key, def); // Used to keep physical recipes out of drink/food fallbacks even if their wheel metadata is stale.
    if (recipeScrollId) return { key, def, inventory, kind: 'recipe', recipeScrollId };
    if (def.ammoPouchId) return { key, def, inventory, kind: 'ammoPouch' };
    const kind = foodActionKind(key, def); // One semantic decision for inventory and held actions.
    return kind ? { key, def, inventory, kind } : null;
  }

  function getHeldAlcohol() {
    const held = getHeldConsumable();
    return held?.kind === 'drink' && isAlcoholDef(held.def) ? held : null;
  }

  function getHeldItemAction() {
    const held = getHeldConsumable();
    if (!held) return null;
    // The action arch uses this fraction to mirror the selected-item badge.
    const swigs = held.virtual ? held.virtual
      : held.kind === 'drink' && isAlcoholDef(held.def)
        ? getBottleSwigStatus(held.key, held.def, held.inventory)
        : null;
    return {
      icon: held.def.icon || (held.kind === 'drink' || held.kind === 'foodDrink' ? '🥤' : '🍽️'),
      label: `${held.kind === 'drink' || held.kind === 'foodDrink' ? 'Drink' : held.kind === 'recipe' ? 'Read' : held.kind === 'ammoPouch' ? 'Open' : 'Eat'} ${held.def.label || held.key}`,
      action: 'consume_held_item',
      style: 'primary',
      allowed: true,
      swigFraction: swigs ? `${swigs.remaining}/${swigs.total}` : null,
      // Food/drink use the shared press/hold/cancel/arm/release drink-style
      // windup (see held-item-action-input.js); raw reagents and recipe
      // scrolls stay immediate item actions.
      holdToCommit: held.kind === 'drink' || held.kind === 'food' || held.kind === 'foodDrink',
    };
  }

  function heldItemActionDebug() {
    const active = itemDeps?.getActiveInventoryItem?.() || null; // Used to expose the lightweight item-wheel record that originally caused recipe misclassification.
    const key = active?.key || null; // Used to correlate the visible held stack with canonical/generated-item metadata.
    const canonical = key ? itemDeps?.ITEM_DEFS?.[key] || null : null; // Used to show whether canonical metadata was available to this bridge at dispatch time.
    const held = getHeldConsumable(); // Used to expose the semantic classification that will actually drive the action.
    const action = getHeldItemAction(); // Used to expose the exact action-arch label and hold/immediate contract without desktop DevTools.
    return {
      heldMode: itemDeps?.getHeldMode?.() ?? null,
      key,
      activeRecipeScrollId: active?.alchemyRecipeScrollId || null,
      canonicalRecipeScrollId: canonical?.alchemyRecipeScrollId || null,
      keyedRecipeScrollId: recipeScrollIdForHeld(key, active),
      resolvedKind: held?.kind || null,
      resolvedAction: action?.action || null,
      resolvedLabel: action?.label || null,
      holdToCommit: !!action?.holdToCommit,
    };
  }

  function getNpcSwigOfferAction(walker) {
    if (window.NpcInteractionPolicy?.isSleeping?.(walker)) return null;
    const held = getHeldAlcohol();
    if (!held || !walker?.rec?.id || isNpcBlackedOut(walker.rec.id)) return null;
    const status = held.virtual || getBottleSwigStatus(held.key, held.def, held.inventory);
    if (!status || !(status.remaining > 0)) return null;
    return {
      icon: held.def.icon || '🍷',
      label: `Offer ${walker.rec.name || walker.rec.displayName || 'them'} a swig (${status.remaining}/${status.total})`,
      action: 'npc_offer_alcohol_swig',
      style: 'secondary',
      allowed: true,
      contextualHeldItem: true,
      swigFraction: `${status.remaining}/${status.total}`,
    };
  }

  function offerNpcSwig(walker) {
    if (window.NpcInteractionPolicy?.isSleeping?.(walker)) return false;
    if (performance.now() < consumeLockUntil) return false;
    const held = getHeldAlcohol();
    const npcId = walker?.rec?.id;
    if (!held || !npcId || isNpcBlackedOut(npcId)) return false;
    const response = window.AmbientDialogue?.resolveAlcoholOffer?.(walker) || { accepted: true };
    if (!response.accepted) {
      window.AmbientDialogue?.showAlcoholOfferResponse?.(walker, response);
      consumeLockUntil = performance.now() + 180;
      return true;
    }
    if (!itemDeps?.canPlayNpcDrinkInteraction?.(walker, held.key)) return false;
    const profile = held.virtual ? window.HobunjiAlcohol?.profileForDef?.(held.def) : window.HobunjiAlcohol?.profileForItem?.(held.key);
    if (!profile) return false;
    window.AmbientDialogue?.showAlcoholOfferResponse?.(walker, response);
    const serving = held.virtual ? virtualDrink.consumeSwig() : consumeBottleSwig(held.key, held.def, held.inventory);
    if (!serving?.ok) return false;
    if (held.virtual) virtualSwigs++;
    let result = null; // Filled at the drink animation's strike frame and used by the mobile-visible alcohol log.
    const applyNpcSwig = () => {
      if (result) return result;
      result = addNpcDrunkenness(npcId, profile.footing, held.key);
      if (held.virtual) virtualDrink?.onNpcSwig?.(npcId); // The festival rewards sharing a round.
      itemDeps?.saveMemberWorldData?.();
      window.__farmLog?.(`[alcohol] NPC swig: npc=${npcId} item=${held.key} sobriety=${result.sobriety.toFixed(2)} blackout=${result.blackout ? `${result.blackoutMinutes}m` : 'no'}`, 'items');
      return result;
    };
    const animationMs = Number(itemDeps?.playNpcDrinkInteraction?.(walker, held.key, applyNpcSwig)) || 0;
    if (!(animationMs > 0)) applyNpcSwig();
    itemDeps?.showToast?.(`${walker.rec.name || 'They'} accepted a swig of ${held.def.label || held.key}.`, true);
    itemDeps?.refreshItemScroll?.();
    itemDeps?.buildInventoryGrid?.();
    itemDeps?.refreshActionBar?.();
    itemDeps?.saveMemberWorldData?.();
    consumeLockUntil = performance.now() + Math.max(180, animationMs);
    return true;
  }

  // Commit-only mutation for held food/drink, called exactly once at the
  // drink-style animation's strike frame (see beginHeldItemAction below).
  // Revalidates the held item/key fresh rather than trusting whatever was
  // true back when the press began — the player could have switched stacks,
  // spent the last one elsewhere, or lost the selection entirely mid-hold.
  function commitDrinkByKey(key) {
    const result = window.AlchemySystem?.drinkPotion?.(key);
    if (!result) return null;
    itemDeps.showToast?.(result.message, result.ok !== false);
    itemDeps.refreshItemScroll?.();
    itemDeps.buildInventoryGrid?.();
    itemDeps.refreshActionBar?.();
    itemDeps.saveMemberWorldData?.();
    return result;
  }

  function queueQuickPotion(key, onFinish) {
    if (quickPotionActive || performance.now() < consumeLockUntil || window.HeldItemActionInput?.isActive?.()
        || !(itemDeps?.inventory?.[key] > 0)) return false;
    const A = window.AlchemySystem;
    const payload = A?.POTION_ITEMS?.[key] || A?.parseBrewedItemKey?.(key);
    if (A?.RECIPE_DEFS?.[payload?.recipeId]?.useMode !== 'drink') return false;
    let result = null;
    let committed = false; // Ensures only one inventory mutation per animation, even on a repeated callback.
    quickPotionActive = true;
    const queued = itemDeps.queueQuickHeldDrinkAnimation?.(key, () => {
      if (!quickPotionActive || committed) return;
      committed = true;
      result = commitDrinkByKey(key);
    }, reason => {
      quickPotionActive = false;
      onFinish?.({ reason, ok: !!result?.ok });
    });
    if (!queued) quickPotionActive = false;
    return !!queued;
  }

  function commitHeldConsumable(expectedKey) {
    const held = getHeldConsumable();
    if (!held || held.key !== expectedKey || (held.kind !== 'drink' && held.kind !== 'food' && held.kind !== 'foodDrink')) {
      itemDeps?.showToast?.('Nothing to consume.', false);
      return null;
    }
    const { key } = held;

    if (held.kind === 'drink') {
      if (held.virtual) {
        const result = virtualDrink.drinkSwig();
        if (result?.ok) virtualSwigs++;
        itemDeps?.showToast?.(result?.message || 'Nothing to drink.', result?.ok !== false);
        itemDeps?.refreshItemScroll?.();
        itemDeps?.refreshActionBar?.();
        itemDeps?.saveMemberWorldData?.();
        return result;
      }
      return commitDrinkByKey(key);
    }

    const result = window.CookingSystem?.consumeFood?.(key, null, { refresh: false });
    itemDeps.showToast?.(result?.message || 'Nothing to consume.', !!result?.ok);
    if (result?.ok) {
      itemDeps.refreshItemScroll?.();
      itemDeps.buildInventoryGrid?.();
      itemDeps.refreshActionBar?.();
      itemDeps.saveMemberWorldData?.();
    }
    return result;
  }

  // Locks out a fresh begin() until the drink animation's strike-to-neutral
  // recovery tail has had time to finish playing, so releasing right after
  // commit can't stomp the still-recovering pose with a brand-new one.
  function lockAfterHeldConsumeCommit() {
    const animation = window.HeldActionAnimations?.drink;
    const strikeFrac = Number(animation?.strikeFrac) || 0.62;
    const durationS = Number(animation?.durationS) || 0.95;
    const tailMs = Math.max(0, 1 - strikeFrac) * durationS * 1000;
    consumeLockUntil = performance.now() + Math.max(180, tailMs);
  }

  // Recipe-scroll reading and raw-reagent consumption are immediate item
  // actions rather than drink-style windups — shared by both the primary
  // begin() path and the legacy immediate fallback below. Returns null if
  // `held` isn't one of these two kinds.
  function commitImmediateIfReagentOrRecipe(held) {
    if (held.kind === 'rawReagent') {
      const result = window.AlchemySystem?.consumeRawReagent?.(held.key);
      itemDeps.showToast?.(result?.message || 'Could not eat that reagent.', result?.ok !== false);
    } else if (held.kind === 'ammoPouch') {
      const result = window.AlchemySystem?.openAmmoPouch?.(held.key);
      itemDeps.showToast?.(result?.message || 'Could not open that pouch.', result?.ok !== false);
    } else if (held.kind === 'recipe') {
      const result = window.AlchemySystem?.readRecipeItem?.(held.key);
      itemDeps.showToast?.(result?.message || 'Could not read that recipe.', result?.ok !== false);
    } else {
      return null;
    }
    itemDeps.refreshItemScroll?.(); itemDeps.buildInventoryGrid?.(); itemDeps.refreshActionBar?.(); itemDeps.saveMemberWorldData?.();
    consumeLockUntil = performance.now() + 180;
    return true;
  }

  // Begins the held-item action on press. Recipe reading and raw-reagent
  // consumption stay immediate, exactly as before — only food/drink route
  // through the shared press/hold/cancel/arm/release windup (see
  // held-item-action-input.js), committing once at its strike frame via
  // commitHeldConsumable above.
  function beginHeldItemAction() {
    if (quickPotionActive || performance.now() < consumeLockUntil) return false;
    const held = getHeldConsumable();
    if (!held) return false;

    const immediate = commitImmediateIfReagentOrRecipe(held);
    if (immediate != null) return immediate;

    const key = held.key;
    let committed = false; // A repeated animation callback cannot consume a second unit.
    const commit = () => {
      if (committed) return;
      committed = true;
      commitHeldConsumable(key);
      lockAfterHeldConsumeCommit();
    };
    const descriptor = {
      startVisual() {
        const started = itemDeps.beginHeldDrinkAnimation?.(key, commit);
        if (!started) commit(); // Animation unavailable — degrade to immediate consumption.
      },
      resumeVisual() { itemDeps.continueHeldDrinkAnimation?.(); },
      cancelVisual() { itemDeps.cancelHeldDrinkAnimation?.(); },
      abortVisual() { itemDeps.abortHeldDrinkAnimation?.(); },
    };
    if (!window.HeldItemActionInput) { descriptor.startVisual(); return true; } // Degrade gracefully if the controller failed to load.
    return window.HeldItemActionInput.begin(key, descriptor);
  }

  // Immediate compatibility fallback with no press/hold/release semantics
  // at all — for a caller with no natural press/release pairing (a stray
  // programmatic dispatch, an unbound legacy key that only ever fires once).
  // Ordinary player input never reaches this: it's claimed by
  // beginHeldItemAction's hold controller path first, so this can't
  // double-consume or leave an item stuck mid-hold with nothing to release it.
  function consumeHeldItemImmediate() {
    if (quickPotionActive || performance.now() < consumeLockUntil) return false;
    const held = getHeldConsumable();
    if (!held) return false;
    const immediate = commitImmediateIfReagentOrRecipe(held);
    if (immediate != null) return immediate;
    commitHeldConsumable(held.key);
    consumeLockUntil = performance.now() + 180;
    return true;
  }

  function blackoutSettling() {
    return performance.now() < (Number(window.__hobunjiBlackoutTravelHoldUntil) || 0);
  }

  // The player is incapacitated during the short blackout action-settle window:
  // do not let a fresh old-grid action be queued just before travel executes.
  document.addEventListener('pointerdown', event => {
    const id = event.target?.closest?.('button')?.id || '';
    if (!blackoutSettling() || !/^btn(?:Item)?Action[1-5]$/.test(id)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  window.addEventListener('keydown', event => {
    if (!blackoutSettling()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  function postFrameLoop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastPostAt) / 1000));
    lastPostAt = now;
    updateDrunkMomentum(dt);
    for (const [npcId, state] of Object.entries(npcAlcoholState)) {
      if (state.sobriety < NPC_MAX_SOBRIETY) {
        state.sobriety = Math.min(NPC_MAX_SOBRIETY, state.sobriety + dt * DRUNK_RECOVERY_PER_SEC);
      }
      if (state.blackoutUntilMinute > 0 && !isNpcBlackedOut(npcId)) state.blackoutUntilMinute = 0;
    }
    requestAnimationFrame(postFrameLoop);
  }

  function startPostFrameLoop() {
    lastPostAt = performance.now();
    requestAnimationFrame(postFrameLoop);
  }

  if (document.readyState === 'complete') startPostFrameLoop();
  else window.addEventListener('load', startPostFrameLoop, { once: true });

  window.HobunjiDrunkGameplayBridge = {
    beginHeldItemAction,
    consumeHeldItemImmediate,
    queueQuickPotion,
    isQuickPotionActive: () => quickPotionActive,
    consumeBottleSwig,
    getHeldItemAction,
    getBottleSwigStatus,
    getNpcSwigOfferAction,
    offerNpcSwig,
    isFood,
    foodActionKind,
    isPotionOrDrink,
    isAlcoholDef,
    npcDrunkFraction,
    npcSpeedMultiplier,
    isNpcBlackedOut,
    addNpcDrunkenness, // Autonomous festival drinking applies the same sobriety/blackout math as an offered swig.
    registerVirtualDrink,
    virtualSwigSerial: () => virtualSwigs,
    serializeBottleSwigs,
    restoreBottleSwigs,
    serializeNpcAlcoholState,
    restoreNpcAlcoholState,
    getDebug() {
      const player = window.Combat?.deps?.player;
      const muls = footingSpeedMuls(player);
      const composer = window.PlayerBodyTransformComposer?.getDebug?.();
      return {
        drunkFootingFraction: drunkFootingFraction(player),
        legacyFootingSpeedMul: muls.legacy,
        desiredFootingSpeedMul: muls.desired,
        inertiaVX,
        inertiaVY,
        movementInput: movementInput(),
        blackoutSettling: blackoutSettling(),
        blackoutTravelHoldUntil: Number(window.__hobunjiBlackoutTravelHoldUntil) || 0,
        hasDevDeps: !!devDeps,
        hasMountDeps: !!mountDeps,
        hasItemDeps: !!itemDeps,
        heldItemAction: heldItemActionDebug(),
        quickPotionActive,
        playerAttached: !!composer?.playerAttached,
        bodyChannels: composer?.channels || [],
        bottleSwigs: serializeBottleSwigs(),
        npcAlcoholState: serializeNpcAlcoholState(),
      };
    },
  };
})();