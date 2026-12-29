// World-space blink/breathing/default-expression for walking avatars,
// extracted from game.js.
//
// The dialogue/cutscene portrait canvas re-renders periodically with the
// breathing composer so it blinks/breathes and shows each NPC's authored
// restingExpression. makeNpcWalker/refreshPlayerAvatar only bake one static
// forceEyesOpen texture at spawn/gear-change, so this applies the same
// periodic-recompose idea (the cheap refreshSinglePlaneAvatarModel
// texture-only path, not a geometry rebuild) to NPC walkers and the player,
// at a coarser interval than dialogue's 120ms since many NPCs can be on
// screen at once -- and only the player's current area's walkers pay it.
//
// Each recompose is a full portrait composite plus a texture upload, so NPC
// refreshes are limited to nearby walkers (a five-tile radius), with slower
// updates outside conversational distance and one NPC composite in flight.
// The player's refresh has its own independent slot.
//
// GPU breathing (js/portrait-gpu-breathing.js): breathing is a vertex offset
// on the skinned portrait plane, so the portrait only needs new pixels when
// its eyes or mouth change. Each avatar keeps a few finished composites keyed
// by expression and eyes-open/closed, built once and swapped in when that
// state changes; a blink is a copy and texture upload, not a recomposite.
// An emote overlay (it also warps head layers) or a breathing animation the
// GPU path cannot express uses the 2D recomposite path above while it lasts.
// GPU breathing is off by default (worldLife.gpuBreathing: true turns it on).
// Without it the player keeps 2D breathing, drawn from cached breath frames:
// the default animation is one displacement field times a scalar, so the
// scalar is rounded to 1/32 (under a tenth of a pixel) and each finished
// composite is kept and copied back in on later breaths. An NPC only breathes in 2D
// (uncached) when it stands right in front of the player (worldLife.breathTiles, within
// worldLife.breathConeDeg of the player's facing); every other nearby NPC
// shows cached faces (blinks and expressions, no breathing), so the steady
// ~6 Hz recomposite is paid by at most the NPCs the player is facing.
//
// game.js calls init(deps) once and tickNpc/tickPlayer from its frame loop.
(() => {
  'use strict';

  if (window.WorldPortraitLife) return;

  let deps = null;
  let playerLifeT = 0;
  let playerLifePending = false;
  let npcLifePending = false; // Serializes nearby NPC composites so crowded festival stations cannot launch a batch together.
  const readyNpcQueue = []; // FIFO makes a crowd take turns instead of letting the first walker in the update loop monopolize expression rendering.
  const MAX_QUEUED_NPCS = 64; // Bounds transient walker references if a festival fills the visible radius faster than expressions can composite.
  let playerCombatFrown = false; // Tracks whether the player's world portrait should use the temporary combat frown expression.
  let playerCombatExpressionVersion = 0; // Incremented whenever combat expression intent changes so an older async breathing render cannot upload over the new face.
  let playerCombatExpressionApplied = false; // True only after the current player avatar's live texture actually contains the combat frown.
  let playerCombatFrownCache = null; // Current-generation pre-rendered frown canvas used to make combat entry synchronous when possible.
  let playerCombatFrownCachePromise = null; // In-flight cache render for the current avatar generation; prevents duplicate portrait renders every frame.
  let playerCombatFrownCacheGeneration = null; // Avatar generation paired with playerCombatFrownCache/playerCombatFrownCachePromise.
  const COMBAT_EXPRESSION_DURATION_MS = 86400000; // Long-lived temporary expression duration; combat exit clears it explicitly instead of relying on expiry.
  const COMBAT_FROWN_COMPOSER = Object.freeze({ // Static pre-bake composer; avoids mutating the live dialogue/breathing expression state while warming the combat cache.
    getExpression: () => 'frown',
    getInterpolatedPoints: () => null,
    getOverlayOnlyPoints: () => null,
    getAnimData: () => null,
  });
  const PLAYER_VARIANT_LIMIT = 6; // Resting, combat frown, yap, laugh ... times eyes open/closed.
  const BREATH_STEPS = 32; // Rounding a breath to 1/32 of its ~6 px reach moves no pixel by more than 0.1 px.
  const PLAYER_BREATH_FRAME_LIMIT = 80; // One breath (33 frames) in two faces plus some blinks; about 13 MB of 200x200 canvases.
  const INCOMPLETE_FRAME_MS = 10000; // A composite missing a layer image is redrawn this often, so late art still appears.
  const NPC_VARIANT_LIMIT = 4; // 200x200 canvases per nearby NPC; dropped when it leaves the radius.
  let playerVariants = null; // { generation, map, headUrl, rect, applied, wantKey }
  const stats = { variantRenders: 0, variantApplies: 0, variantSkips: 0, legacyRenders: 0, npcRefreshes: 0, npcUploads: 0, npcStaleSkips: 0, npcDistanceSkips: 0, breathFrameRenders: 0, npcBudgetSkips: 0, playerRefreshes: 0, playerCombatExpressionChanges: 0, playerCombatCacheBuilds: 0, playerCombatCacheApplies: 0 }; // Existing on-demand snapshot includes crowd throttling without per-frame logging.

  function init(injectedDeps) { deps = injectedDeps; }

  // Runtime overrides (Render Optimization settings) win over the authored
  // game.portrait.worldLife block in config/scratchbones-config.js.
  const runtimeOptions = {};
  const OPTION_KEYS = ['gpuBreathing', 'playerBreathing', 'breathFrames', 'limitNpcBreathRange', 'breathTiles', 'limitNpcBreathCone', 'breathConeDeg'];
  function setOption(name, value) {
    if (!OPTION_KEYS.includes(name)) return undefined;
    if (value === undefined || value === null) delete runtimeOptions[name]; else runtimeOptions[name] = value;
    if (playerVariants) playerVariants.applied = null; // Next tick re-decides which path paints the player.
    return config()[name];
  }

  function config() {
    const cfg = { ...(window.SCRATCHBONES_CONFIG?.game?.portrait?.worldLife || {}), ...runtimeOptions };
    const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
    const farTiles = Math.min(5, Math.max(0, num(cfg.farTiles, 5))); // Nearby faces are visible while walking; cap old 12/24-tile overrides to avoid remote NPC recomposition.
    return {
      enabled: cfg.enabled !== false,
      intervalS: Math.max(0.016, num(cfg.intervalS, 0.16)),
      nearTiles: Math.min(farTiles, Math.max(0, num(cfg.nearTiles, 2))), // Conversational-distance NPCs blink at the ordinary cadence.
      farTiles,
      midIntervalMul: Math.max(1, num(cfg.midIntervalMul, 4)), // Peripheral NPCs use a quarter the refresh frequency.
      gpuBreathing: cfg.gpuBreathing === true && !!window.PortraitGpuBreathing, // Vertex method is opt-in.
      playerBreathing: cfg.playerBreathing !== false, // Off: the player shows cached faces like a distant NPC.
      breathFrames: cfg.breathFrames !== false, // Off: the breathing player portrait is recomposited on every refresh.
      limitNpcBreathRange: cfg.limitNpcBreathRange !== false, // NPC 2D breathing: right up close...
      breathTiles: Math.min(farTiles, Math.max(0, num(cfg.breathTiles, 2))),
      limitNpcBreathCone: cfg.limitNpcBreathCone !== false, // ...and in front of the player.
      breathConeDeg: Math.min(360, Math.max(0, num(cfg.breathConeDeg, 120))),
    };
  }

  // ── GPU breathing + cached face variants ─────────────────────────────

  function planeOf(group) {
    const rig = group?.userData?.neckRig;
    return rig?.available && rig.skinnedPlane?.isSkinnedMesh ? rig.skinnedPlane : null;
  }

  // The breathing decomposition for this avatar, or null when the GPU path
  // cannot stand in for the 2D warp right now.
  function gpuDecomp(cfg, group, composer, seatId, nowMs) {
    if (!cfg.gpuBreathing || !composer || !planeOf(group)) return null;
    if (composer.hasOverlayFor?.(seatId, nowMs)) return null; // Emotes warp head layers too: 2D while they play.
    const anim = composer.getAnimData?.(group.userData.speciesId, group.userData.gender);
    return anim ? window.PortraitGpuBreathing.decompose(anim) : null;
  }

  // Every frame: the breathing scalar on the plane (0 = undeformed).
  function setBreathAmount(group, decomp, composer, phaseOffsetMs, nowMs) {
    const plane = planeOf(group);
    if (!plane || !window.PortraitGpuBreathing?.isPrepared(plane)) return;
    const amount = decomp && composer?.enabled !== false ? window.PortraitGpuBreathing.amountAt(decomp, nowMs + (phaseOffsetMs || 0)) : 0;
    window.PortraitGpuBreathing.setAmount(plane, amount);
  }

  function staticComposer(composer, expression) {
    const fixed = Object.create(composer); // Shared overrides/default-expression maps, no body warp.
    fixed.hobunjiStaticBreathingOf = composer; // portrait-utils.js keeps its canonical beard/hood cache for this.
    fixed.getExpression = () => expression;
    fixed.getInterpolatedPoints = () => null;
    fixed.getOverlayOnlyPoints = () => null;
    return fixed;
  }

  // The player's 2D breath, rounded to a step whose composite can be kept. Null: recomposite every refresh
  // (emote overlay, breathing disabled, or an animation that is not one field times a scalar).
  function breathStep(cfg, group, composer, seatId, nowMs) {
    if (!cfg.breathFrames || !cfg.playerBreathing || !composer?.enabled || composer.hasOverlayFor?.(seatId, nowMs)) return null;
    const gpu = window.PortraitGpuBreathing; // Only its pose arithmetic; the vertex method stays off.
    const decomp = gpu?.decompose(composer.getAnimData?.(group.userData.speciesId, group.userData.gender));
    return decomp ? Math.round(gpu.amountAt(decomp, nowMs) * BREATH_STEPS) : null;
  }

  function breathFrameComposer(composer, expression, step) {
    const fixed = Object.create(composer);
    fixed.hobunjiFixedBreathingOf = composer; // The canonical, quantized warp can safely share identical hood pixels.
    fixed.getExpression = () => expression;
    fixed.getOverlayOnlyPoints = () => null;
    fixed.getInterpolatedPoints = (speciesId, gender) => {
      const decomp = window.PortraitGpuBreathing.decompose(composer.getAnimData(speciesId, gender));
      if (!decomp) return null;
      const { cols, rows, field } = decomp, amount = step / BREATH_STEPS, points = [];
      for (let i = 0; i < cols * rows; i++) {
        points.push([(i % cols) / (cols - 1) + field[i * 2] * amount, Math.floor(i / cols) / (rows - 1) + field[i * 2 + 1] * amount]);
      }
      return points;
    };
    return fixed;
  }

  // Which face the portrait should show now. Asking for the blink advances
  // the shared per-head blink timing exactly as one composite used to.
  function wantedVariant(state, composer, seatId, nowMs) {
    const expression = composer.getExpression?.(seatId, nowMs) || 'neutral';
    const blink = !!(state.headUrl && window.PortraitBlink?.shouldRender(state.headUrl, nowMs));
    return { key: `${expression}|${blink ? 1 : 0}`, expression, blink };
  }

  function rememberVariant(state, key, canvas, limit) {
    state.map.delete(key);
    state.map.set(key, canvas);
    while (state.map.size > limit) state.map.delete(state.map.keys().next().value); // Oldest first.
    if (!state.headUrl && canvas.hobunjiBlinkHeadUrl) state.headUrl = canvas.hobunjiBlinkHeadUrl;
    const rect = window.PortraitGpuBreathing?.dominantRect(canvas.hobunjiBreathingRects); // Only GPU breathing needs it.
    if (rect) { state.rect = rect; state.canvasWidth = canvas.width; state.canvasHeight = canvas.height; }
  }

  function prepareGpu(state, group, decomp) {
    const plane = planeOf(group);
    if (!plane || !decomp || !state.rect || !window.PortraitGpuBreathing) return false;
    return window.PortraitGpuBreathing.prepare(window.THREE, plane, decomp, state.rect, state.canvasWidth, state.canvasHeight);
  }

  function renderVariant(profile, width, height, composer, seatId, wanted) {
    const scratch = document.createElement('canvas'); // Detached: an async load can never half-overwrite the live portrait.
    scratch.width = width;
    scratch.height = height;
    stats.variantRenders++;
    return Promise.resolve(window.NpcAvatarPreview.renderProfileToCanvas(scratch, profile, {
      breathingComposer: wanted.step === undefined ? staticComposer(composer, wanted.expression) : breathFrameComposer(composer, wanted.expression, wanted.step), seatId,
      blinkOverride: wanted.blink, recordBreathingRects: !!window.PortraitGpuBreathing,
    })).then(rendered => (rendered === false ? null : scratch));
  }

  function applyVariant(state, key, group, liveCanvas) {
    const canvas = state.map.get(key);
    if (!canvas || !copyPortraitCanvas(liveCanvas, canvas)) return false;
    liveCanvas.hobunjiPortraitGlows = canvas.hobunjiPortraitGlows || null; // Eye-glow lights travel with the composite that has them.
    liveCanvas.hobunjiPortraitGlow = canvas.hobunjiPortraitGlow || null;
    if (!window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(group, liveCanvas, { frontOnly: true, immutableFrontSource: canvas })) return false;
    state.applied = key;
    stats.variantApplies++;
    return true;
  }

  function npcSeatId(walker) {
    return window.DialogueContent?.dialogueSeatId(walker) || walker.rec?.id || walker.rec?.name || 'npc';
  }

  // Close enough, and inside the player's facing cone, to be worth 2D breathing.
  function npcBreathesIn2D(cfg, walker) {
    const pos = walker.root?.position, player = deps.getPlayerTile();
    if (!pos || !player) return false;
    const dx = pos.x - player.x, dz = pos.z - player.y, distSq = dx * dx + dz * dz;
    if (cfg.limitNpcBreathRange && !(distSq <= cfg.breathTiles ** 2)) return false; // Unlimited: the 5-tile portrait-life radius.
    const angle = deps.getPlayerAngle?.();
    if (!cfg.limitNpcBreathCone || !Number.isFinite(angle) || distSq < 1e-6 || cfg.breathConeDeg >= 360) return true;
    const cos = (Math.cos(angle) * dx + Math.sin(angle) * dz) / Math.sqrt(distSq); // player.angle is in the same x/y tile plane.
    return cos >= Math.cos(cfg.breathConeDeg * Math.PI / 360);
  }

  // How this NPC's portrait is drawn right now:
  //   variants: cached faces swapped on blink/expression (decomp: GPU breathing on top, or none)
  //   otherwise: the 2D recomposite with breathing (and any emote warp)
  function npcMode(cfg, walker, composer, seatId, nowMs) {
    if (!composer || composer.hasOverlayFor?.(seatId, nowMs)) return { variants: false, decomp: null }; // Emotes warp head layers: 2D.
    const decomp = gpuDecomp(cfg, walker.avatarGroup, composer, seatId, nowMs);
    if (decomp) return { variants: true, decomp };
    if (npcBreathesIn2D(cfg, walker)) return { variants: false, decomp: null };
    return { variants: true, decomp: null };
  }

  function npcVariants(walker) {
    const state = walker._portraitVariants;
    if (state && state.group === walker.avatarGroup && state.canvas === walker.avatarFrontCanvas && state.profile === walker.profile) return state;
    return (walker._portraitVariants = { group: walker.avatarGroup, canvas: walker.avatarFrontCanvas, profile: walker.profile, map: new Map(), headUrl: null, rect: null, applied: null, wantKey: null });
  }

  function tickNpc(walker, dt) {
    const cfg = config();
    if (!deps || !cfg.enabled || !walker || walker.area !== deps.getCurrentArea()) return; // No work for walkers outside the player's scene.
    if (walker._portraitLifePending || !walker.avatarGroup?.userData?.frontTexture || walker.avatarGroup.userData.namedAnimalNpc
        || !walker.avatarFrontCanvas || !walker.profile) return; // Named animals animate a different visible creature plane; their hidden NPC portrait must not use the nearby face budget.
    const composer = window.portraitBreathingComposer;
    const nowMs = Date.now();
    const dialogueOwned = !!window.DialogueContent?.ownsWorldPortrait?.(walker); // The dialogue compositor already animates the same real portrait (2D breathing included).
    if (!Number.isFinite(walker._portraitLifePhaseOffsetMs)) walker._portraitLifePhaseOffsetMs = deps.rnd() * 4000; // Different NPCs blink and breathe out of phase.
    let seatId = null, mode = null;
    const decide = () => {
      if (mode) return mode;
      seatId = composer ? npcSeatId(walker) : null;
      mode = dialogueOwned ? { variants: false, decomp: null } : npcMode(cfg, walker, composer, seatId, nowMs);
      return mode;
    };
    if (window.PortraitGpuBreathing?.isPrepared(planeOf(walker.avatarGroup))) {
      setBreathAmount(walker.avatarGroup, decide().decomp, composer, walker._portraitLifePhaseOffsetMs, nowMs); // Every frame, every in-area walker with a field: GPU only.
    }
    walker._portraitLifeT = (walker._portraitLifeT || 0) + dt;

    let interval = cfg.intervalS;
    const pos = walker.root?.position;
    const playerTile = deps.getPlayerTile();
    if (!pos || !playerTile || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)
        || !Number.isFinite(playerTile.x) || !Number.isFinite(playerTile.y)) return;
    const distanceSquared = (pos.x - playerTile.x) ** 2 + (pos.z - playerTile.y) ** 2; // No square root or geometry rebuild for the proximity check.
    if (distanceSquared > cfg.farTiles ** 2) { stats.npcDistanceSkips++; walker._portraitVariants = null; return; } // Frees its cached faces; the last one stays on the texture.
    if (dialogueOwned) { if (walker._portraitVariants) walker._portraitVariants.applied = null; return; } // Dialogue repaints the canvas; reapply ours afterwards.
    if (distanceSquared > cfg.nearTiles ** 2) interval *= cfg.midIntervalMul;
    if (walker._portraitLifeT < interval) return;
    if (decide().variants && composer && window.NpcAvatarPreview && window.PNGPlaneAvatar) {
      if (!walker._portraitLifeExpressionSet) {
        composer.setDefaultExpression(seatId, window.DialogueContent?.npcRestingExpression?.(walker.rec) || walker.profile.restingExpression || null);
        walker._portraitLifeExpressionSet = true;
      }
      const state = npcVariants(walker);
      const wanted = wantedVariant(state, composer, seatId, nowMs);
      state.wantKey = wanted.key;
      state.wanted = wanted;
      if (state.applied === wanted.key) { walker._portraitLifeT = 0; stats.variantSkips++; return; } // Same face: breathing alone needs no pixels.
      if (state.map.has(wanted.key)) {
        walker._portraitLifeT = 0;
        prepareGpu(state, walker.avatarGroup, mode.decomp);
        applyVariant(state, wanted.key, walker.avatarGroup, walker.avatarFrontCanvas);
        return;
      }
    } else if (walker._portraitVariants) walker._portraitVariants.applied = null; // The 2D path below owns the pixels now.
    if (!walker._portraitLifeQueued && readyNpcQueue.length < MAX_QUEUED_NPCS) {
      walker._portraitLifeQueued = true;
      readyNpcQueue.push(walker);
    }
    if (npcLifePending) { stats.npcBudgetSkips++; return; }
    let nextWalker = null; // Only launch an eligible queued walker; old area/outfit/visibility entries cannot block the queue.
    while (readyNpcQueue.length) {
      const candidate = readyNpcQueue.shift();
      candidate._portraitLifeQueued = false;
      const candidatePos = candidate.root?.position;
      const candidatePlayer = deps.getPlayerTile();
      if (candidate.area === deps.getCurrentArea() && !candidate._portraitLifePending
          && candidate.avatarGroup?.userData?.frontTexture && !candidate.avatarGroup.userData.namedAnimalNpc
          && !window.DialogueContent?.ownsWorldPortrait?.(candidate) && candidate.avatarFrontCanvas && candidate.profile
          && candidatePos && candidatePlayer
          && Number.isFinite(candidatePos.x) && Number.isFinite(candidatePos.z)
          && Number.isFinite(candidatePlayer.x) && Number.isFinite(candidatePlayer.y)
          && (candidatePos.x - candidatePlayer.x) ** 2 + (candidatePos.z - candidatePlayer.y) ** 2 <= cfg.farTiles ** 2) {
        nextWalker = candidate;
        break;
      }
    }
    if (!nextWalker) return;
    walker = nextWalker;
    if (!composer || !window.NpcAvatarPreview || !window.PNGPlaneAvatar) return;
    const launchSeatId = npcSeatId(walker);
    if (!walker._portraitLifeExpressionSet) {
      composer.setDefaultExpression(launchSeatId, window.DialogueContent?.npcRestingExpression?.(walker.rec) || walker.profile.restingExpression || null);
      walker._portraitLifeExpressionSet = true;
    }
    if (!Number.isFinite(walker._portraitLifePhaseOffsetMs)) walker._portraitLifePhaseOffsetMs = deps.rnd() * 4000; // Different NPCs blink out of phase.

    const liveCanvas = walker.avatarFrontCanvas; // The actual in-world portrait source, not the dialogue UI or a second mesh.
    const liveGroup = walker.avatarGroup; // Reject async results if the NPC avatar is rebuilt or unloaded before completion.
    const liveProfile = walker.profile; // Outfit changes create a new profile; never restore an older face/clothing composite.
    const startingExpression = composer.getExpression?.(launchSeatId); // A newer dialogue/emote expression must win over this in-flight render.
    const variantState = npcMode(cfg, walker, composer, launchSeatId, Date.now()).variants ? npcVariants(walker) : null;
    const wanted = variantState && (variantState.wanted?.key === variantState.wantKey && variantState.wanted)
      || (variantState ? wantedVariant(variantState, composer, launchSeatId, Date.now()) : null);
    if (variantState && wanted) variantState.wantKey = wanted.key;
    walker._portraitLifeT = 0;
    walker._portraitLifePending = true;
    npcLifePending = true;
    stats.npcRefreshes++;
    const stillValid = () => {
      const currentPos = walker.root?.position;
      const currentPlayer = deps.getPlayerTile();
      const currentRadius = config().farTiles;
      return !(walker.avatarGroup !== liveGroup || walker.avatarFrontCanvas !== liveCanvas
            || walker.profile !== liveProfile || walker.area !== deps.getCurrentArea()
            || liveGroup.userData.namedAnimalNpc || window.DialogueContent?.ownsWorldPortrait?.(walker)
            || !liveGroup?.userData?.frontTexture || !currentPos || !currentPlayer
            || !Number.isFinite(currentPos.x) || !Number.isFinite(currentPos.z)
            || !Number.isFinite(currentPlayer.x) || !Number.isFinite(currentPlayer.y)
            || (currentPos.x - currentPlayer.x) ** 2 + (currentPos.z - currentPlayer.y) ** 2 > currentRadius ** 2);
    };
    try {
      if (variantState) {
        renderVariant(liveProfile, liveCanvas.width, liveCanvas.height, composer, launchSeatId, wanted).then(scratch => {
          if (!scratch || !stillValid() || walker._portraitVariants !== variantState) { stats.npcStaleSkips++; return; }
          rememberVariant(variantState, wanted.key, scratch, NPC_VARIANT_LIMIT);
          prepareGpu(variantState, liveGroup, gpuDecomp(config(), liveGroup, composer, launchSeatId, Date.now()));
          if (variantState.wantKey === wanted.key && applyVariant(variantState, wanted.key, liveGroup, liveCanvas)) stats.npcUploads++;
        }).catch(() => {}).finally(() => { walker._portraitLifePending = false; npcLifePending = false; });
        return;
      }
      const scratch = document.createElement('canvas'); // Render offscreen so an async asset load cannot partly overwrite the live portrait.
      scratch.width = liveCanvas.width;
      scratch.height = liveCanvas.height;
      stats.legacyRenders++;
      Promise.resolve(window.NpcAvatarPreview.renderProfileToCanvas(scratch, liveProfile, {
        breathingComposer: composer, seatId: launchSeatId, breathingPhaseOffsetMs: walker._portraitLifePhaseOffsetMs,
      })).then(rendered => {
        if (rendered === false || !stillValid() || composer.getExpression?.(launchSeatId) !== startingExpression) {
          stats.npcStaleSkips++;
          return;
        }
        if (copyPortraitCanvas(liveCanvas, scratch)
            && window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(liveGroup, liveCanvas)) stats.npcUploads++;
      }).catch(() => {}).finally(() => { walker._portraitLifePending = false; npcLifePending = false; });
    } catch (_) { walker._portraitLifePending = false; npcLifePending = false; }
  }

  function copyPortraitCanvas(target, source) {
    if (!target?.getContext || !source) return false;
    const ctx = target.getContext('2d'); // Full-canvas copy keeps clothing, dyes, face, and current authored portrait composition intact.
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(source, 0, 0, target.width, target.height);
    window.PortraitHeadResize?.copy(target, source); // The head/body recording travels with the pixels.
    return true;
  }

  function applyCachedPlayerCombatFrown(avatar) {
    if (!playerCombatFrown || !avatar || avatar.group?.userData?.maskboundHeadHidden || avatar.generation !== playerCombatFrownCacheGeneration || !playerCombatFrownCache) return false;
    if (!copyPortraitCanvas(avatar.frontCanvas, playerCombatFrownCache)) return false;
    if (!window.PNGPlaneAvatar?.refreshSinglePlaneAvatarModel?.(avatar.group, avatar.frontCanvas, { frontOnly: true, immutableFrontSource: playerCombatFrownCache })) return false;
    playerCombatExpressionApplied = true;
    stats.playerCombatCacheApplies++;
    return true;
  }

  function ensurePlayerCombatFrownCache(avatar) {
    if (!avatar?.frontCanvas || !avatar?.profile || !window.NpcAvatarPreview) return null;
    const generation = avatar.generation;
    if (playerCombatFrownCacheGeneration === generation && playerCombatFrownCache) return playerCombatFrownCache;
    if (playerCombatFrownCacheGeneration === generation && playerCombatFrownCachePromise) return null;

    playerCombatFrownCacheGeneration = generation;
    playerCombatFrownCache = null;
    playerCombatExpressionApplied = false;
    const scratch = document.createElement('canvas'); // Detached scratch means async portrait loads can never partially overwrite the live player texture.
    scratch.width = avatar.frontCanvas.width;
    scratch.height = avatar.frontCanvas.height;
    stats.playerCombatCacheBuilds++;
    playerCombatFrownCachePromise = window.NpcAvatarPreview.renderProfileToCanvas(scratch, avatar.profile, {
      forceEyesOpen: true,
      breathingComposer: COMBAT_FROWN_COMPOSER,
      seatId: 'player-combat-frown-cache',
    }).then(() => {
      const current = deps?.getPlayerAvatar?.();
      if (!current || current.generation !== generation || playerCombatFrownCacheGeneration !== generation) return null;
      playerCombatFrownCache = scratch;
      playerCombatFrownCachePromise = null;
      if (playerCombatFrown) applyCachedPlayerCombatFrown(current); // Combat may have begun while the cache was rendering; apply before the next afterimage sample.
      return scratch;
    }).catch(() => {
      if (playerCombatFrownCacheGeneration === generation) playerCombatFrownCachePromise = null;
      return null;
    });
    return null;
  }

  function tickPlayer(dt) {
    const cfg = config();
    if (!deps) return;
    const avatar = deps.getPlayerAvatar();
    if (!avatar.group?.userData?.frontTexture || avatar.group?.userData?.maskboundHeadHidden || !avatar.frontCanvas || !avatar.profile) return;
    ensurePlayerCombatFrownCache(avatar); // Warm the current outfit/species frown before combat so the first dodge/lunge ghost can carry it synchronously.
    if (!cfg.enabled) return;
    const composer = window.portraitBreathingComposer;
    const nowMs = Date.now();
    const decomp = gpuDecomp(cfg, avatar.group, composer, 'player', nowMs);
    setBreathAmount(avatar.group, decomp, composer, 0, nowMs); // Every frame, on the GPU.
    if (playerLifePending) return;
    playerLifeT += dt;
    if (playerLifeT < cfg.intervalS) return;
    playerLifeT = 0;
    if (!composer || !window.NpcAvatarPreview || !window.PNGPlaneAvatar) return;
    const generation = avatar.generation; // A gear/cosmetic refresh mid-flight replaces the avatar; stale results are dropped below.
    const expressionVersion = playerCombatExpressionVersion; // Paired with this render so a combat-state change can invalidate its eventual texture upload.
    const step = decomp ? null : breathStep(cfg, avatar.group, composer, 'player', nowMs);
    if (decomp || step !== null || (!cfg.playerBreathing && !composer.hasOverlayFor?.('player', nowMs))) { // Cached faces: GPU breathing on top, one per breath step, or none.
      if (playerVariants?.generation !== generation || playerVariants.group !== avatar.group || playerVariants.canvas !== avatar.frontCanvas) {
        playerVariants = { generation, group: avatar.group, canvas: avatar.frontCanvas, map: new Map(), headUrl: null, rect: null, applied: null, wantKey: null };
      }
      const state = playerVariants;
      const wanted = wantedVariant(state, composer, 'player', nowMs);
      if (step !== null) { wanted.step = step; wanted.key += `|${step}`; }
      state.wantKey = wanted.key;
      if (state.applied === wanted.key) { stats.variantSkips++; return; } // Same face: breathing alone needs no pixels.
      const kept = state.map.get(wanted.key);
      if (kept?.hobunjiPortraitIncomplete && nowMs - kept.hobunjiPortraitDrawnAtMs > INCOMPLETE_FRAME_MS) state.map.delete(wanted.key);
      else if (kept) {
        state.map.delete(wanted.key); state.map.set(wanted.key, kept); // Most recently used last: rare blink frames are dropped before the breath in use.
        prepareGpu(state, avatar.group, decomp);
        if (applyVariant(state, wanted.key, avatar.group, avatar.frontCanvas) && playerCombatFrown && wanted.expression === 'frown') playerCombatExpressionApplied = true;
        return;
      }
      playerLifePending = true;
      stats.playerRefreshes++;
      if (step !== null) stats.breathFrameRenders++;
      renderVariant(avatar.profile, avatar.frontCanvas.width, avatar.frontCanvas.height, composer, 'player', wanted).then(scratch => {
        const current = deps.getPlayerAvatar();
        if (!scratch || playerVariants !== state || generation !== current.generation || current.group !== state.group) return;
        rememberVariant(state, wanted.key, scratch, step !== null ? PLAYER_BREATH_FRAME_LIMIT : PLAYER_VARIANT_LIMIT);
        prepareGpu(state, current.group, gpuDecomp(config(), current.group, composer, 'player', Date.now()));
        if (state.wantKey !== wanted.key || expressionVersion !== playerCombatExpressionVersion || current.group?.userData?.maskboundHeadHidden) return; // A newer face is wanted; this one stays cached.
        if (applyVariant(state, wanted.key, current.group, current.frontCanvas) && playerCombatFrown && wanted.expression === 'frown') playerCombatExpressionApplied = true;
      }).catch(() => {}).finally(() => { playerLifePending = false; });
      return;
    }
    if (playerVariants) playerVariants.applied = null; // The 2D path below owns the pixels now.
    playerLifePending = true;
    stats.playerRefreshes++;
    stats.legacyRenders++;
    window.NpcAvatarPreview.renderProfileToCanvas(avatar.frontCanvas, avatar.profile, {
      breathingComposer: composer, seatId: 'player',
    }).then(() => {
      const current = deps.getPlayerAvatar();
      if (generation !== current.generation || expressionVersion !== playerCombatExpressionVersion || current.group?.userData?.maskboundHeadHidden) return; // Stale neutral/frown canvas must never upload after combat state has flipped.
      window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(current.group, current.frontCanvas);
      if (playerCombatFrown) playerCombatExpressionApplied = true; // This completed render used the live composer, whose player seat is frowning during combat.
    }).catch(() => {}).finally(() => { playerLifePending = false; });
  }

  function setPlayerCombatExpression(active) {
    const next = !!active;
    const composer = window.portraitBreathingComposer;
    if (!composer || !deps) return false;
    const avatar = deps.getPlayerAvatar?.();
    if (playerCombatFrown === next) {
      if (next && !playerCombatExpressionApplied && avatar) {
        ensurePlayerCombatFrownCache(avatar);
        applyCachedPlayerCombatFrown(avatar);
      }
      return false;
    }
    playerCombatFrown = next;
    playerCombatExpressionVersion += 1;
    playerCombatExpressionApplied = false;
    if (next) composer.setExpression?.('player', 'frown', COMBAT_EXPRESSION_DURATION_MS);
    else composer.clearExpression?.('player');
    stats.playerCombatExpressionChanges++;
    if (avatar) {
      ensurePlayerCombatFrownCache(avatar);
      if (next) applyCachedPlayerCombatFrown(avatar); // Ready cache makes the live player frown synchronous before Combat.update samples a ghost this frame.
    }
    if (playerVariants) playerVariants.applied = null; // The combat frown cache may have replaced the cached face.
    playerLifeT = Infinity; // Normal portrait-life render still follows so breathing/blinking continue with the correct expression.
    if (!config().enabled) renderPlayerExpressionOnce(avatar); // Portrait life is off, so tickPlayer will never repaint; restore/apply the face with one static render.
    else if (!playerLifePending) tickPlayer(0);
    return true;
  }

  function renderPlayerExpressionOnce(avatar) {
    if (!avatar?.frontCanvas || !avatar.profile || !window.NpcAvatarPreview || !window.PNGPlaneAvatar) return;
    const generation = avatar.generation;
    const expressionVersion = playerCombatExpressionVersion;
    const scratch = document.createElement('canvas'); // Detached so a stale render never partially overwrites the live texture.
    scratch.width = avatar.frontCanvas.width;
    scratch.height = avatar.frontCanvas.height;
    window.NpcAvatarPreview.renderProfileToCanvas(scratch, avatar.profile, {
      forceEyesOpen: true,
      ...(playerCombatFrown ? { breathingComposer: COMBAT_FROWN_COMPOSER, seatId: 'player-combat-frown-cache' } : {}),
    }).then(() => {
      const current = deps?.getPlayerAvatar?.();
      if (!current || current.group?.userData?.maskboundHeadHidden || current.generation !== generation || expressionVersion !== playerCombatExpressionVersion) return;
      if (!copyPortraitCanvas(current.frontCanvas, scratch)) return;
      window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(current.group, current.frontCanvas);
      if (playerCombatFrown) playerCombatExpressionApplied = true;
    }).catch(() => {});
  }

  window.WorldPortraitLife = {
    init,
    config,
    tickNpc,
    tickPlayer,
    setPlayerCombatExpression,
    setOption, // Runtime override of one worldLife key (null clears it); returns the effective value.
    getPlayerAvatar: () => deps?.getPlayerAvatar?.() || null, // Canonical live player portrait/profile for composite grapples; no clone of game.js state.
    isPlayerCombatExpressionApplied: () => !playerCombatFrown || playerCombatExpressionApplied,
    snapshot: () => ({ ...stats, playerVariantCount: playerVariants?.map.size || 0, playerVariantApplied: playerVariants?.applied || null, gpuBreathing: window.PortraitGpuBreathing?.snapshot?.() || null, npcLifePending, npcQueueLength: readyNpcQueue.length, playerCombatFrown, playerCombatExpressionVersion, playerCombatExpressionApplied, playerCombatFrownCacheGeneration, playerCombatFrownCacheReady: !!playerCombatFrownCache, config: config() }),
  };
})();
