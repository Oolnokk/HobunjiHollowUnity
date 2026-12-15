(() => {
  'use strict';

  // Spearfishing minigame ("Spear Bridge") + its bait-toss/bite-splash FX
  // particles — extracted out of game.js following the same window.<Namespace>
  // + init(deps) pattern already used by js/mount-system.js and the
  // js/combat/*.js modules. Fishing now drives the same pose-authored held
  // throw visual used by ordinary thrown weapons through injected game.js
  // animation seams; the ring projectile remains fishing-owned.
  //
  // Deliberately NOT moved here: the generic perpClamp() dead-zone helper
  // that happened to sit right after this section in game.js — it's used by
  // player/NPC/creature rotation throughout game.js, not fishing-specific.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  const FISHING_RING = {
    cx: 160, cy: 160,
    fishRadius: 96,      // ring the fish patrols (== prototype's grooveRadius)
    outerOffset: 56,     // bridge ring sits this far outside the fish ring
    segmentSize: 18,     // degrees, width of the rotating aim segment
    sweepSpeed: 240,     // degrees/sec
    shotDuration: 0.16,
    retractDuration: 0.28,
    panicStep: 34,
    panicMax: 100,
  };
  // Bait-cast pre-minigame timings (see beginFishingCast/updateFishingMinigame).
  const FISHING_BAIT_FLIGHT_S = 0.6; // matches spawnFishingBaitToss's ~0.5-0.62s particle flight time
  const FISHING_BITE_WAIT_MIN_S = 1.2;
  const FISHING_BITE_WAIT_MAX_S = 3.0;
  const FISHING_CAMERA_SIDE_TILES = 0.9; // Places the fishing camera almost one tile to the player's side so the cast reads close and near-perpendicular.
  const FISHING_CAMERA_BACK_TILES = 0.55; // Pulls that side position slightly behind the player, creating the requested diagonal-tile hover instead of a perfectly flat profile.
  const FISHING_CAMERA_ELEVATION_DEG = 18; // Baseline close-side pitch before the explicit world-Y lift below.
  const FISHING_CAMERA_RAISE_TILES = 0.5; // Raises the resolved fishing camera exactly half a tile without changing its side/diagonal XZ position or water look target.
  const FISHING_CAMERA_FOV_DEG = 70; // Keeps both the nearby player and aimed water tile legible from the tight diagonal camera position.
  const AMPHIBIOUS_BASE_FOOTING_COST = 20; // Full Footing cost of reeling in a catch before the Amphibious Fish perk discounts it.
  const HARPOON_THROW_SWING_DELAY_MS = 70; // Places swing 1 just after the dodge-style exertion vocal when a bridge throw is committed.
  // Escape/respawn sequence timings, ported from the prototype's fishRespawn
  // state: when panic maxes out the fish doesn't just end the round, it visibly
  // slides into the central pool, shrinks away, waits, then a freshly rolled
  // fish grows in the pool and swims back out onto the ring.
  const FISH_RESPAWN_TIMING = {
    retreatDuration: 0.72,
    shrinkDuration: 0.42,
    waitDuration: 2.15,
    growDuration: 0.68,
    enterDuration: 0.88,
  };
  function angleDiffDeg(from, to) {
    let d = (to - from) % 360;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  }
  const FISH_CLASS_VEL_RANGE = {
    smooth:  [-0.15, 0.15],
    sinker:  [0.05, 0.55],
    floater: [-0.55, -0.05],
    dart:    [-0.55, 0.55],
    mixed:   [-0.35, 0.35],
  };
  const FISH_CLASS_RETARGET   = { smooth: 0.25, mixed: 0.55, sinker: 0.5, floater: 0.5, dart: 1.2 };
  const FISH_CLASS_SMOOTHNESS = { smooth: 0.8,  mixed: 1.4,  sinker: 1.5, floater: 1.5, dart: 4.0 };

  // Periodic "surface → dive into the safe zone → resurface" behavior —
  // unlike FISH_RESPAWN_TIMING's panic-triggered escape below, this is
  // unprompted: every fish does it on its own cadence as part of normal
  // movement, ported from the prototype's FishBehavior.maybeStartDive/
  // updateDiveOverlay (see docs/tools, or the uploaded prototype HTML).
  const FISH_CLASS_DIVE_CADENCE  = { smooth: 0.82, mixed: 1.0, sinker: 0.95, floater: 0.95, dart: 1.28 };
  const FISH_CLASS_DIVE_RADIUS   = { smooth: 0.78, mixed: 1.0, sinker: 0.92, floater: 0.92, dart: 1.3 };
  // The prototype's dive-radius formula below was tuned against its own
  // ring (SVG groove sits at r=340); scaling by this ratio makes the dive
  // pull proportionally as far toward the center on FISHING_RING's much
  // smaller scale instead of importing the raw prototype pixel values.
  const FISH_DIVE_RADIUS_SCALE = FISHING_RING.fishRadius / 340;
  const FISH_RARITY_RANK = Object.freeze({ common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4 }); // Normalizes movement against the rarest tier actually authored in the live fish catalog.
  function fishRarityFactor(fishDef) {
    const rank = FISH_RARITY_RANK[fishDef?.rarity] || 0; // Common/unknown fish keep their authored class movement.
    const highest = Object.values(deps.FISH_DEFS || {}).flat().reduce((max, fish) => Math.max(max, FISH_RARITY_RANK[fish.rarity] || 0), rank); // Computed only when a catch or replacement fish is selected.
    return highest > 0 ? rank / highest : 0;
  }
  function fishDiveCooldown() {
    return 0.35 + Math.random() * 0.55;
  }

  // Real-asset rendering for the fish silhouette + harpoon/mace sprite, ported
  // from the spearfishing prototype's ensureFishDeformCanvas/renderImageFish/
  // renderBridgeSpearSprite. The fish body+whiskers PNGs face left, same as the
  // prototype's source art, so the same flipX/rotation convention applies as-is.
  const FISHING_BRIDGE_ART = {
    imgW: 64, imgH: 40,                 // deformed fish draw size (~matches the body PNG's aspect ratio)
    deformSlices: 28, boneCount: 6,
    boneAmpScale: 0.82, whiskerBoneAmpScale: 0.3, whiskerRate: 0.38,
    flipX: -1,                          // source silhouettes face left; mirror so facing=1 points right
    spriteWidth: 46, spriteHeight: 122,  // harpoon/mace sprite box (preserveAspectRatio keeps the real PNG shape)
    spriteRotationOffset: 90,           // the PNG's business end is at the bottom, not the top
    ropeAttachBack: 23, spearAttachFront: 10,
    ropeSag: 0.1,
    maceSpinRateDeg: 9720,              // ~27 spins/sec while the mace is outbound
  };
  const FISHING_PROJECTILE_VISUALS = Object.freeze({
    maceSpinRateDeg: FISHING_BRIDGE_ART.maceSpinRateDeg,
  }); // Shared by combat thrown-weapon visuals so their spin is literally the fishing-mace outbound animation rate.

  let fishBodySpriteImage = null, fishWhiskersSpriteImage = null;
  let harpoonSpearSpriteImage = null, harpoonMaceSpriteImage = null;
  function loadFishSprite(src, onOk) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      onOk(img);
      window.__farmLog?.(`sprite loaded OK: ${src} (${img.naturalWidth}x${img.naturalHeight})`, 'fish');
    };
    img.onerror = (ev) => {
      window.__farmLog?.(`sprite FAILED to load: ${src}`, 'fish');
    };
    img.src = src;
    return img;
  }
  loadFishSprite('assets/hud/fish_silhouette-body.png', (img) => { fishBodySpriteImage = img; });
  loadFishSprite('assets/hud/fish_silhouette-whiskers.png', (img) => { fishWhiskersSpriteImage = img; });
  loadFishSprite('assets/toolsprites/harpoon_fishingspear.png', (img) => { harpoonSpearSpriteImage = img; });
  loadFishSprite('assets/toolsprites/harpoon_fishingmace.png', (img) => { harpoonMaceSpriteImage = img; });
  const flailFishingHeadImages = new WeakMap(); // Head-spec identity caches one complete, trimmed multi-layer image per assembled flail.
  function prepareFishingFlailHeadSprite(head) {
    if (!head?.layers?.length || flailFishingHeadImages.has(head)) return;
    flailFishingHeadImages.set(head, null); // In-flight entry prevents redundant decoding during held windup, repeated throws and ring frames.
    const images = head.layers.map(layer => { // Load every actual head layer; Grapple-Flail has front/back, Torch-Flail has a brazier stack.
      const cached = window.ModularWeapons?.loadImage?.(layer.sprite); // Reuse the already-cached Foundry source bitmaps whenever present.
      if (cached) return cached.catch(() => null);
      return new Promise(resolve => {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.onload = () => resolve(image);
        image.onerror = () => resolve(null);
        image.src = layer.sprite;
      });
    });
    Promise.all(images).then(decoded => {
      const parts = decoded.map((img, i) => ({ img, offset: head.layers[i].offsetPx || { x: 0, y: 0 } })).filter(part => part.img?.naturalWidth);
      if (!parts.length) { window.__farmLog?.('fishing flail head art unavailable', 'warn'); return; }
      try {
        let minX = 0, minY = 0, maxX = 0, maxY = 0; // Full sheet bounds including authored per-layer offsets.
        for (const part of parts) {
          minX = Math.min(minX, Number(part.offset.x) || 0); minY = Math.min(minY, Number(part.offset.y) || 0);
          maxX = Math.max(maxX, (Number(part.offset.x) || 0) + part.img.naturalWidth);
          maxY = Math.max(maxY, (Number(part.offset.y) || 0) + part.img.naturalHeight);
        }
        const bounds = document.createElement('canvas'); // A one-time multi-layer composite, not a per-frame render.
        bounds.width = Math.ceil(maxX - minX); bounds.height = Math.ceil(maxY - minY);
        const ctx = bounds.getContext('2d', { willReadFrequently: true });
        for (const part of parts) ctx.drawImage(head.modularOutline ? window.ModularWeapons?.outlinedImage?.(part.img) || part.img : part.img, (Number(part.offset.x) || 0) - minX, (Number(part.offset.y) || 0) - minY);
        const rgba = ctx.getImageData(0, 0, bounds.width, bounds.height).data;
        let left = bounds.width, top = bounds.height, right = -1, bottom = -1; // Opaque alpha bounds remove transparent part-sheet margins.
        for (let y = 0; y < bounds.height; y++) for (let x = 0; x < bounds.width; x++) {
          if (rgba[(y * bounds.width + x) * 4 + 3] <= 8) continue;
          left = Math.min(left, x); top = Math.min(top, y);
          right = Math.max(right, x); bottom = Math.max(bottom, y);
        }
        if (right < left) throw new Error('transparent head art');
        const trim = document.createElement('canvas');
        trim.width = right - left + 1; trim.height = bottom - top + 1;
        trim.getContext('2d').drawImage(bounds, left, top, trim.width, trim.height, 0, 0, trim.width, trim.height);
        const contactLayer = head.layers.find(layer => layer.id === head.anchorLayer) || head.layers[0]; // True authored chain-to-head connection, not the visual bitmap centre.
        const sourceAnchor = head.anchor || null; // Tool Hub's existing head contact, in original sheet pixels.
        const offsetX = Number(contactLayer?.offsetPx?.x) || 0, offsetY = Number(contactLayer?.offsetPx?.y) || 0;
        const anchorU = sourceAnchor && Number.isFinite(Number(sourceAnchor.x))
          ? Math.max(0, Math.min(1, ((Number(sourceAnchor.x) + offsetX - minX) - left) / trim.width)) : .5;
        const anchorV = sourceAnchor && Number.isFinite(Number(sourceAnchor.y))
          ? Math.max(0, Math.min(1, ((Number(sourceAnchor.y) + offsetY - minY) - top) / trim.height)) : .5;
        flailFishingHeadImages.set(head, { src: trim.toDataURL('image/png'), aspect: trim.width / trim.height, anchorU, anchorV }); // Ring rope and rotation share this contact point.
      } catch (error) {
        // A tainted source still displays its authored anchor layer; never substitute a detached mace shaft.
        const fallback = parts.find(part => part.img.src);
        if (fallback) flailFishingHeadImages.set(head, { src: fallback.img.src, aspect: fallback.img.naturalWidth / Math.max(1, fallback.img.naturalHeight) });
        window.__farmLog?.(`fishing flail head composite fallback (${error.message})`, 'warn');
      }
    });
  }


  let fishDeformCanvas = null, fishDeformCtx = null;
  function ensureFishDeformCanvas(width, height) {
    const w = Math.max(48, Math.round(width));
    const h = Math.max(24, Math.round(height));
    if (!fishDeformCanvas) { fishDeformCanvas = document.createElement('canvas'); fishDeformCtx = fishDeformCanvas.getContext('2d', { willReadFrequently: true }); } // CPU-backed: every use is a toDataURL encode plus an alpha-mask readback.
    if (fishDeformCanvas.width !== w || fishDeformCanvas.height !== h) { fishDeformCanvas.width = w; fishDeformCanvas.height = h; }
    return { canvas: fishDeformCanvas, ctx: fishDeformCtx, w, h };
  }

  // Small spline-skeleton "bone" offsets sampled across deformSlices vertical strips,
  // tapered toward the head/tail so the deform bends most in the middle of the body.
  function buildFishBoneOffsets(sliceCount, amp, phase, rateScale) {
    const boneCount = FISHING_BRIDGE_ART.boneCount;
    const bones = [];
    for (let i = 0; i < boneCount; i++) {
      const t01 = boneCount === 1 ? 0.5 : i / (boneCount - 1);
      const taper = Math.sin(Math.PI * t01);
      const leadLag = t01 * Math.PI * 2.15;
      bones.push(Math.sin(phase * rateScale + leadLag) * amp * taper);
    }
    const offsets = [];
    for (let i = 0; i < sliceCount; i++) {
      const t01 = sliceCount === 1 ? 0.5 : i / (sliceCount - 1);
      const scaled = t01 * (bones.length - 1);
      const left = Math.max(0, Math.min(bones.length - 2, Math.floor(scaled)));
      const local = scaled - left;
      offsets.push(bones[left] + (bones[left + 1] - bones[left]) * local);
    }
    return offsets;
  }

  function drawFishImageAlongBones(ctx, image, canvasW, canvasH, drawW, drawH, offsets, alpha) {
    if (!image || !image.naturalWidth || !image.naturalHeight) return;
    const sliceCount = Math.max(4, offsets.length || 4);
    const srcSliceW = image.naturalWidth / sliceCount;
    const dstSliceW = drawW / sliceCount;
    const startX = (canvasW - drawW) * 0.5;
    const startY = (canvasH - drawH) * 0.5;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = true;
    for (let i = 0; i < sliceCount; i++) {
      const nextOffset = offsets[Math.min(offsets.length - 1, i + 1)] ?? offsets[i] ?? 0;
      const offset = offsets[i] || 0;
      const shear = deps.clamp((nextOffset - offset) / Math.max(1, dstSliceW), -0.32, 0.32);
      const sx = i * srcSliceW;
      const dx = startX + i * dstSliceW;
      const dy = startY + offset;
      ctx.save();
      ctx.beginPath();
      ctx.rect(dx - 1, 0, dstSliceW + 2, canvasH);
      ctx.clip();
      ctx.transform(1, shear, 0, 1, 0, 0);
      ctx.drawImage(image, sx, 0, srcSliceW + 1, image.naturalHeight, dx, dy - shear * dx, dstSliceW + 1.5, drawH);
      ctx.restore();
    }
    ctx.restore();
  }

  // toDataURL() is a synchronous PNG encode — doing it every animation frame
  // (60/sec) is what was tripping the browser's "requestAnimationFrame handler
  // took Nms" violation while fishing. The deform itself still redraws every
  // frame (cheap drawImage calls), but the expensive re-encode to a data URL
  // only happens a few times a second; the SVG <image> keeps showing the last
  // encoded frame in between, which reads as smooth at this swim speed.
  let _fishDeformUrlCache = null;
  let _fishDeformUrlCacheAt = -Infinity;
  let _fishDeformCollisionMask = null; // Alpha data for the last encoded core fish frame; used until FishCatalog's final curved-frame mask is ready.
  let _fishDeformMaskReadbackWarned = false; // Deduplicates in-game diagnostics if alpha readback is unavailable.
  let _fishCollisionSourceLog = ''; // Tracks the last collision-source diagnostic so the mobile debug panel is not spammed every frame.
  const FISH_DEFORM_REENCODE_INTERVAL = 1 / 12; // seconds
  const FISH_COLLISION_ALPHA_THRESHOLD = 24; // Fallback/core alpha cutoff; FishCatalog uses the same threshold for its final presentation frame.
  const FISH_COLLISION_SWEEP_STEP_PX = 0.5; // Screen-space sample spacing so fast spear motion cannot tunnel through a one-pixel silhouette edge.
  let _fishDeformLastFailReason = null;

  function readFishDeformCollisionMask(ctx, w, h) {
    try {
      const rgba = ctx.getImageData(0, 0, w, h).data; // Captured only when the corresponding displayed PNG frame is encoded.
      _fishDeformMaskReadbackWarned = false;
      return { w, h, rgba };
    } catch (err) {
      if (!_fishDeformMaskReadbackWarned) {
        _fishDeformMaskReadbackWarned = true;
        window.__farmLog?.(`fish core hitbox alpha readback failed: ${err?.name || 'Error'} ${err?.message || ''}`, 'warn');
      }
      return null;
    }
  }
  function renderFishDeformedTexture(fm) {
    if (!fishBodySpriteImage || !fishBodySpriteImage.naturalWidth) {
      if (_fishDeformLastFailReason !== 'noimg') {
        _fishDeformLastFailReason = 'noimg';
        window.__farmLog?.('fish render: body sprite not loaded yet, skipping draw', 'fish');
      }
      return null;
    }
    const art = FISHING_BRIDGE_ART;
    const pad = Math.ceil(art.imgH * 0.45);
    const targetW = Math.ceil(art.imgW + pad * 2);
    const targetH = Math.ceil(art.imgH + pad * 2);
    const { canvas, ctx, w, h } = ensureFishDeformCanvas(targetW, targetH);
    // The deform canvas is only ever consumed through its encoded data URL, so
    // between re-encodes there is nothing to draw: return the cached frame
    // before redrawing every bone slice (previously drawn each frame and
    // discarded ~5 of every 6 frames).
    if (_fishDeformUrlCache && fm.fishAnimT - _fishDeformUrlCacheAt < FISH_DEFORM_REENCODE_INTERVAL) {
      return { url: _fishDeformUrlCache, w, h };
    }
    ctx.clearRect(0, 0, w, h);

    const phase = fm.fishAnimT * 7.5 + fm.fish.angle * 0.025;
    const bodyAmp = Math.max(2, art.imgH * 0.075 * art.boneAmpScale);
    const bodyOffsets = buildFishBoneOffsets(art.deformSlices, bodyAmp, phase, 1);
    const whiskerOffsets = buildFishBoneOffsets(art.deformSlices, bodyAmp * art.whiskerBoneAmpScale, phase + 0.85, art.whiskerRate);

    drawFishImageAlongBones(ctx, fishBodySpriteImage, w, h, art.imgW, art.imgH, bodyOffsets, 1);
    if (fishWhiskersSpriteImage && fishWhiskersSpriteImage.naturalWidth) {
      drawFishImageAlongBones(ctx, fishWhiskersSpriteImage, w, h, art.imgW, art.imgH, whiskerOffsets, 0.95);
    }
    const nextCollisionMask = readFishDeformCollisionMask(ctx, w, h); // Kept paired with this exact encoded visual frame.
    try {
      const nextUrl = canvas.toDataURL('image/png'); // Core frame used when FishCatalog's curved presentation layer has not replaced it yet.
      _fishDeformUrlCache = nextUrl;
      _fishDeformUrlCacheAt = fm.fishAnimT;
      _fishDeformCollisionMask = nextCollisionMask;
      _fishDeformLastFailReason = null;
      return { url: _fishDeformUrlCache, w, h };
    } catch (err) {
      if (_fishDeformLastFailReason !== 'tainted') {
        _fishDeformLastFailReason = 'tainted';
        window.__farmLog?.(`fish render: canvas.toDataURL() threw (${err.name}: ${err.message}) — canvas likely tainted by a cross-origin sprite load`, 'fish');
      }
      return null;
    }
  }

  // non-null from the moment bait is cast through the whole ring minigame —
  // fm.phase tracks where in that sequence things are: 'cast' (bait
  // arcing through the air) -> 'waiting' (bait landed, watching for a
  // bite) -> 'bite' (splash happened, waiting on the player) -> 'active'
  // (ring open, existing spear-bridge gameplay).
  let fishingMinigame = null;
  let fishingEls = null; // cached ring SVG DOM refs — built on entering 'active', torn down on close
  const fishingOverlayEl = document.getElementById('fishingOverlay');
  let fishingThrowHoldActive = false; // Tracks whether fishing currently owns a held shared-throw windup, so close/release only cancel their own pose.
  let fishingThrowDebug = null; // Stores the latest selected shared throw profile/release state for mobile-readable fishing diagnostics.
  let fishingCameraDebug = null; // Stores the latest computed near-player camera position/config for the in-game debug log and on-demand inspection.
  // Saved camera mode/target to restore when the minigame closes.
  let _prevCameraMode = null;
  let _prevCameraTarget = null;
  let _prevCameraOffsets = null; // Restored after fishing so the dedicated side camera can temporarily ignore prior shoulder/seated free-look rotation.

  function selectedFishingThrowAnimation() {
    const itemKey = deps?.equipmentSlots?.harpoon || ''; // Currently equipped harpoon, including its modular shaft/head/metal identity.
    const def = deps?.TOOL_ITEM_DEFS?.[itemKey]; // Tool definition identifies the fitted combat style and optional flexible flail assembly.
    const flail = def?.weaponAssembly?.flail || null; // Flail heads remain tethered to the held shaft rather than throwing the entire assembled weapon.
    const workStyle = def?.modular
      ? window.ToolActivityStages?.workStyleFor?.('harpoon', itemKey, def) || def.animStyle
      : null; // Authored pair style (thrust vs sweep/chop) decides which existing throw to reuse.
    const spear = !flail && (workStyle ? workStyle === 'thrust'
      : String(itemKey).toLowerCase().includes('fishingspear')); // Native Fishing Spear retains its original throw.
    const baseAnimation = spear ? window.HeldActionAnimations?.weaponThrowSpearSpin
      : window.HeldActionAnimations?.weaponThrowSpin; // Existing non-tumbling spear throw or spinning mace/weapon throw.
    const animation = flail && baseAnimation
      ? { ...baseAnimation, toolEndFlip: false, heldSpin: false, flailHeadSpin: true }
      : baseAnimation; // Spin the flexible HEAD in its own attachment system; never twirl/detach the flail handle.
    const head = flail?.head || null; // Shared Tool Hub head spec contains all authored layers, not just the contact layer.
    return {
      key: itemKey,
      profile: flail ? 'flail-tethered-head-spin' : workStyle ? (spear ? 'modular-thrust-spear-throw' : 'modular-sweep-spin-throw')
        : spear ? 'fishing-spear' : 'hatchet-spin',
      projectileMode: flail ? 'flail' : spear ? 'spear' : 'spin',
      flailHead: head, // Ring renderer uses the complete cached head composite; the original handle never enters its projectile.
      animation,
    };
  }

  function beginFishingThrowWindup(reason = 'aim') {
    const selected = selectedFishingThrowAnimation();
    if (selected.flailHead) prepareFishingFlailHeadSprite(selected.flailHead); // Begin loading all head layers before the bite, not during a live ring frame.
    const animation = selected.animation;
    if (!animation?.poses || typeof deps?.triggerFishingWeaponVisual !== 'function') {
      fishingThrowHoldActive = false;
      fishingThrowDebug = { reason, key: selected.key, profile: selected.profile, state: 'animation-unavailable' };
      window.__farmLog?.(`fishing throw animation unavailable: ${selected.profile}`, 'warn');
      return false;
    }
    const durationS = Math.max(0.05, Number(animation.durationS) || 1.04); // Reuses the authored thrown-weapon action duration instead of fishing inventing another timing.
    const started = deps.triggerFishingWeaponVisual(durationS, {
      sequence: animation.sequence || 'attack',
      pose: animation.poses,
      gripMode: animation.gripMode || 'palm-parallel',
      toolEndFlip: animation.toolEndFlip === true,
      alignToReticle: true,
      aimTarget: fishingMinigame?.anchorWorld || null,
      held: true,
      windupFrac: Number.isFinite(Number(animation.windupFrac)) ? Number(animation.windupFrac) : 0.49,
      strikeFrac: Number.isFinite(Number(animation.strikeFrac)) ? Number(animation.strikeFrac) : 0.57,
      holdFrac: Number.isFinite(Number(animation.holdFrac)) ? Number(animation.holdFrac) : 0.82,
      heldSpin: animation.heldSpin !== false, // Rigid sweeps use the native spin; a flail spins its head separately and keeps its shaft in hand.
      flailHeadSpin: animation.flailHeadSpin === true, // Forward head-only spin to the shared weapon-assembly renderer.
      heldSpinBasisDeg: Number(animation.spinBasisDeg) || 0,
      heldSpinRevolutions: Math.max(0, Number(animation.spinRevolutions) || 2.5),
    });
    fishingThrowHoldActive = started === true;
    fishingThrowDebug = { reason, key: selected.key, profile: selected.profile, state: fishingThrowHoldActive ? 'windup-held' : 'start-rejected' };
    if (fishingThrowHoldActive) window.__farmLog?.(`fishing throw windup: ${selected.profile} (${reason})`, 'fish');
    return fishingThrowHoldActive;
  }

  function releaseFishingThrowStrike() {
    const selected = selectedFishingThrowAnimation();
    if (!fishingThrowHoldActive) beginFishingThrowWindup('late-release-recovery');
    const rawProgress = Number(deps?.getFishingWeaponWindupPoseProgress?.()); // Captures the exact visible Neutral→Windup fraction before release so Strike cannot snap.
    const poseProgress = Number.isFinite(rawProgress) ? Math.max(0, Math.min(1, rawProgress)) : 1;
    const released = deps?.releaseFishingWeaponHold?.({ poseProgress }) !== false;
    fishingThrowHoldActive = false;
    fishingThrowDebug = { reason: 'throw', key: selected.key, profile: selected.profile, state: released ? 'strike' : 'release-unavailable', poseProgress };
    window.__farmLog?.(`fishing throw strike: ${selected.profile} progress=${poseProgress.toFixed(3)}`, released ? 'fish' : 'warn');
    return released;
  }

  function cancelFishingThrowWindup() {
    if (fishingThrowHoldActive) deps?.cancelFishingWeaponHold?.();
    fishingThrowHoldActive = false;
  }

  function configureFishingCamera(anchorWorld) {
    const cfg = window.SCRATCHBONES_CONFIG?.game?.camera?.modes?.fishing;
    const playerPos = deps?.playerMesh?.position;
    if (!cfg || !playerPos || !anchorWorld) return null;
    let forwardX = Number(anchorWorld.x) - Number(playerPos.x); // Horizontal cast direction, used to build a player-relative side camera rather than a fixed world azimuth.
    let forwardZ = Number(anchorWorld.z) - Number(playerPos.z);
    const forwardLength = Math.hypot(forwardX, forwardZ);
    if (forwardLength > 1e-6) {
      forwardX /= forwardLength;
      forwardZ /= forwardLength;
    } else {
      forwardX = 0;
      forwardZ = 1;
    }
    const rightX = forwardZ; // Perpendicular player-relative X direction for the side-on camera.
    const rightZ = -forwardX; // Perpendicular player-relative Z direction for the side-on camera.
    const cameraX = Number(playerPos.x) + rightX * FISHING_CAMERA_SIDE_TILES - forwardX * FISHING_CAMERA_BACK_TILES;
    const cameraZ = Number(playerPos.z) + rightZ * FISHING_CAMERA_SIDE_TILES - forwardZ * FISHING_CAMERA_BACK_TILES;
    const targetToCameraX = cameraX - Number(anchorWorld.x); // Converts the desired physical camera point into the normal target-orbit camera mode parameters.
    const targetToCameraZ = cameraZ - Number(anchorWorld.z);
    const horizontalDistance = Math.max(0.25, Math.hypot(targetToCameraX, targetToCameraZ));
    const baselineElevationRad = FISHING_CAMERA_ELEVATION_DEG * Math.PI / 180;
    const baselineVerticalDistance = Math.tan(baselineElevationRad) * horizontalDistance; // Reconstructs the old camera Y-above-target for this exact XZ placement.
    const raisedVerticalDistance = baselineVerticalDistance + FISHING_CAMERA_RAISE_TILES; // Adds the requested half-tile lift in world Y while leaving XZ unchanged.
    cfg.distanceTiles = Math.hypot(horizontalDistance, raisedVerticalDistance);
    cfg.angleFromGroundDeg = Math.atan2(raisedVerticalDistance, horizontalDistance) * 180 / Math.PI;
    cfg.azimuthDeg = Math.atan2(targetToCameraX, targetToCameraZ) * 180 / Math.PI;
    cfg.fovDeg = FISHING_CAMERA_FOV_DEG;
    cfg.targetYOffsetTiles = 0;
    fishingCameraDebug = {
      player: { x: Number(playerPos.x), z: Number(playerPos.z) },
      target: { x: Number(anchorWorld.x), y: Number(anchorWorld.y), z: Number(anchorWorld.z) },
      desiredCameraXZ: { x: cameraX, z: cameraZ },
      distanceTiles: cfg.distanceTiles,
      angleFromGroundDeg: cfg.angleFromGroundDeg,
      raiseTiles: FISHING_CAMERA_RAISE_TILES,
      azimuthDeg: cfg.azimuthDeg,
      fovDeg: cfg.fovDeg,
    };
    window.__farmLog?.(
      `fishing camera: side-diagonal @ (${cameraX.toFixed(2)},${cameraZ.toFixed(2)}) target=(${anchorWorld.x.toFixed(2)},${anchorWorld.z.toFixed(2)}) liftY=+${FISHING_CAMERA_RAISE_TILES.toFixed(2)} dist=${cfg.distanceTiles.toFixed(2)} angle=${cfg.angleFromGroundDeg.toFixed(1)} az=${cfg.azimuthDeg.toFixed(1)} fov=${cfg.fovDeg}`,
      'fish'
    );
    return fishingCameraDebug;
  }

  function fishingWaterSurfaceY(anchor) {
    const scene = deps.getActiveScene?.(); // Samples the same visible water geometry the fishing camera displays.
    const meshes = scene?.children?.filter(object => object.visible && object.userData?.waterSurfaceRole); // Existing WaterSystem tags cover permanent rivers, local water and floods.
    if (!meshes?.length) return anchor.y;
    const ray = new THREE.Raycaster(new THREE.Vector3(anchor.x, anchor.y + 1000, anchor.z), new THREE.Vector3(0, -1, 0)); // Cast once when fishing starts, never in the frame loop.
    scene.updateMatrixWorld(true);
    const hit = ray.intersectObjects(meshes, false).find(result => Number.isFinite(result.point?.y)); // The nearest downward hit is the currently visible water surface.
    return hit ? hit.point.y : anchor.y;
  }

  function currentFishZoneKey() {
    const currentArea = deps.getCurrentArea();
    if (currentArea === 'farm') return 'farm';
    if (currentArea === 'town') return 'town';
    if (currentArea === 'map_northern_cliffs') return 'northernCliffs';
    if (currentArea === 'map_southern_cloud_forest') return 'cloudForest';
    if (currentArea === 'map_western_slope') return 'westernSlope';
    return null;
  }

  function fishingTimeOfDay(hour = deps?.getHour?.()) { // Optional hour lets callers (Dev Companion time skips) classify a future time with the same bands.
    const h = Number.isFinite(Number(hour)) ? Number(hour) : 12; // Before the minigame is initialised (frame callbacks such as the Banubu snore check run during boot) there is no clock yet: treat it as midday instead of throwing every frame.

    if (h < 8)  return 'dawn';
    if (h < 17) return 'day';
    if (h < 20) return 'dusk';
    return 'night';
  }

  function pickFishForCurrentZone() {
    const zoneKey = currentFishZoneKey();
    if (!zoneKey) return null;
    const list = deps.FISH_DEFS[zoneKey] || [];
    if (!list.length) return null;
    const season = deps.currentSeason().name;
    const tod = fishingTimeOfDay();
    let pool = list.filter(f =>
      (f.seasons === 'any' || f.seasons.includes(season)) &&
      (f.timesOfDay === 'any' || f.timesOfDay.includes(tod)));
    if (!pool.length) pool = list;
    const rarityWeight = { common: 6, uncommon: 3, rare: 1 };
    const rareFishPerkRank = window.PerkSystem?.rank('fishing', 'increaseRareFishChance') || 0; // Increased Chance of Rare Fish perk — the sole source of this bonus now that Fishing no longer scales it automatically by level.
    const perkMul = { common: 1, uncommon: 1 + rareFishPerkRank * 0.25, rare: 1 + rareFishPerkRank * 0.55 };
    const ancestorBonus = window.FestivalSystem?.fortuneBonus?.('fishingFortune') || 0; // Angler's Fortune weights only uncommon/rare catches, never the common pool.
    const weights = pool.map(f => (rarityWeight[f.rarity] || 1) * (deps.rareFishWeightMultiplier?.(f.rarity) || 1) * (perkMul[f.rarity] || 1)
      * (f.rarity === 'rare' ? 1 + ancestorBonus : f.rarity === 'uncommon' ? 1 + ancestorBonus * 0.5 : 1));
    let r = Math.random() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return { fish: pool[i], zoneKey };
    }
    return { fish: pool[pool.length - 1], zoneKey };
  }

  function fishPickTargetVel(fm) {
    const [min, max] = FISH_CLASS_VEL_RANGE[fm.fishClass] || FISH_CLASS_VEL_RANGE.mixed;
    const d = fm.difficulty / 100;
    fm.fish.targetVel = (min + Math.random() * (max - min)) * (0.6 + d * 0.9);
  }

  function fishStartTurnaround(fm, nextDir) {
    const f = fm.fish;
    if (!nextDir || nextDir === f.moveDir) return;
    f.turning = true;
    f.pendingMoveDir = nextDir;
    f.turnProgress = 0;
  }

  function fishUpdateTurnaround(fm, dt) {
    const f = fm.fish;
    if (!f.turning) return;
    f.turnProgress = deps.clamp(f.turnProgress + dt / 0.24, 0, 1);
    f.localFacingScale = f.moveDir * Math.cos(Math.PI * f.turnProgress);
    if (f.turnProgress >= 1) {
      f.turning = false;
      f.moveDir = f.pendingMoveDir || -f.moveDir;
      f.turnProgress = 0;
      f.localFacingScale = f.moveDir;
      f.vel = Math.abs(f.vel) * f.moveDir * 0.35;
      f.targetVel = Math.abs(f.targetVel) * f.moveDir;
    }
  }

  function fishStepMotion(fm, dt) {
    const f = fm.fish;
    const movement = window.FishingMovement; // Shares Gullet patrol bouts rather than maintaining a second erratic-motion implementation.
    if (fm.rarityFactor > 0 && movement) {
      if (!f.patrol) {
        f.patrol = { angleDeg: f.pos * 359, orbitDirection: f.moveDir }; // Per-fish patrol survives dives and is reset for each replacement catch.
        movement.startPatrol('sprint', f.patrol, 0.35 + fm.rarityFactor * 0.65);
      }
      movement.updatePatrol(dt, f.patrol, 0.35 + fm.rarityFactor * 0.65);
      f.angle = f.patrol.angleDeg;
      f.pos = f.angle / 359;
      f.vel = f.patrol.orbitSpeedDegPerSec / 359;
      f.targetVel = f.vel;
      f.moveDir = f.patrol.orbitDirection;
      f.localFacingScale = f.moveDir;
      return;
    }
    const cls = fm.fishClass;
    const retargetChance = (FISH_CLASS_RETARGET[cls] ?? 0.55) * dt;
    const smoothness = FISH_CLASS_SMOOTHNESS[cls] ?? 1.4;
    const d = fm.difficulty / 100;

    if (Math.random() < retargetChance) fishPickTargetVel(fm);

    const desiredSource = Math.abs(f.targetVel) > 0.01 ? f.targetVel : (Math.abs(f.vel) > 0.01 ? f.vel : f.moveDir);
    const desiredDir = desiredSource < 0 ? -1 : 1;
    if (!f.turning && desiredDir !== f.moveDir) fishStartTurnaround(fm, desiredDir);
    fishUpdateTurnaround(fm, dt);

    let appliedTargetVel = f.turning ? Math.abs(f.targetVel) * f.moveDir : f.targetVel;
    f.vel += (appliedTargetVel - f.vel) * Math.min(1, dt * (2.5 + smoothness * 2.2));
    if (cls === 'sinker')  f.vel += 0.08 * dt * (0.5 + d);
    if (cls === 'floater') f.vel -= 0.08 * dt * (0.5 + d);
    if (f.turning) f.vel = Math.abs(f.vel) * f.moveDir;

    f.pos = deps.clamp(f.pos + f.vel * dt, 0, 1);
    if (f.pos <= 0.02) {
      f.pos = 0.02;
      if (!f.turning) {
        f.vel = Math.abs(f.vel) * 0.18;
        f.targetVel = Math.max(0.04, Math.abs(f.targetVel));
        if (f.moveDir < 0) fishStartTurnaround(fm, 1);
      }
    } else if (f.pos >= 0.98) {
      f.pos = 0.98;
      if (!f.turning) {
        f.vel = -Math.abs(f.vel) * 0.18;
        f.targetVel = -Math.max(0.04, Math.abs(f.targetVel));
        if (f.moveDir > 0) fishStartTurnaround(fm, -1);
      }
    }
    f.angle = (f.pos * 359) % 360;
  }

  // Short, frequent dips replace the long underwater inspect phase. The
  // rarest tier uses the Gullet's fast, straight center-crossing dash.
  function fishMaybeStartDive(fm, dt) {
    const dive = fm.dive; // One timed overlay owns both ordinary dips and rare center-crossing dashes.
    if (dive.active) return false;
    dive.cooldown -= dt;
    if (dive.cooldown > 0) return false;
    const cadence = FISH_CLASS_DIVE_CADENCE[fm.fishClass] ?? 1; // Preserves species differences in how readily they dip.
    if (Math.random() >= 1 - Math.exp(-(2 + (fm.rarityFactor || 0)) * cadence * dt)) return false;
    const config = window.FishingMovement?.config; // Reads the original escape duration, independent of surface slowdown and perks.
    const maxDuration = (config?.baseEscapeSeconds ?? 10) * 0.8; // Absolute ceiling includes entry and resurfacing.
    dive.crossing = fm.rarityFactor >= 1;
    const duration = dive.crossing && config
      ? config.dashDurationSec[0] + Math.random() * (config.dashDurationSec[1] - config.dashDurationSec[0])
      : 0.6 + Math.random() * 0.6; // Normal fish spend only a brief moment below the ring.
    dive.active = true;
    dive.timer = 0;
    dive.lastDuration = Math.min(maxDuration, duration);
    dive.startAngle = fm.fish.angle;
    dive.centerRadius = (72 + (FISH_CLASS_DIVE_RADIUS[fm.fishClass] ?? 1) * 18) * FISH_DIVE_RADIUS_SCALE;
    dive.cooldown = fishDiveCooldown();
    fm.fish.dimmed = true;
    return true;
  }

  function fishUpdateDiveOverlay(fm, dt) {
    const f = fm.fish, dive = fm.dive; // The rendered and hittable fish returns to the ring at the same deadline.
    dive.timer += dt;
    const t = deps.clamp(dive.timer / Math.max(0.01, dive.lastDuration), 0, 1); // Bounded normalized time avoids an unbounded easing tail.
    if (dive.crossing) {
      f.renderAngle = (dive.startAngle + (t >= 0.5 ? 180 : 0)) % 360;
      f.renderRadius = FISHING_RING.fishRadius * Math.abs(1 - 2 * t);
    } else {
      f.renderAngle = f.angle;
      f.renderRadius = FISHING_RING.fishRadius - (FISHING_RING.fishRadius - dive.centerRadius) * Math.sin(Math.PI * t) ** 2;
    }
    if (t >= 1) {
      if (dive.crossing) {
        f.angle = (dive.startAngle + 180) % 360;
        f.pos = f.angle / 359;
        if (f.patrol) f.patrol.angleDeg = f.angle;
      }
      dive.active = false;
      dive.visualOffset = 0;
      f.renderRadius = FISHING_RING.fishRadius;
      f.renderAngle = f.angle;
      f.dimmed = false;
    }
  }
  function fishingPolarToXY(angleDeg, radius) {
    const rad = (angleDeg - 90) * Math.PI / 180; // 0deg = top, matches prototype orientation
    return { x: FISHING_RING.cx + Math.cos(rad) * radius, y: FISHING_RING.cy + Math.sin(rad) * radius };
  }

  // ── Fishing FX particles (bait toss / bite splash) ────────────────
  // Small one-off 3D bursts, deliberately separate from the existing
  // actionParticles (2D HUD-canvas tool feedback) and waterParticles
  // (ambient, tile-local trench bubbles) systems — these need to travel
  // through real 3D world space between the player and the fished tile.
  const fishingFxParticles = [];

  function spawnFishingFxParticle(pos, vel, opts = {}) {
    const size = opts.size ?? 0.03;
    const geo = new THREE.SphereGeometry(size, 4, 3);
    const mat = new THREE.MeshBasicMaterial({ color: opts.color ?? 0xffffff, transparent: true, opacity: 1 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos.x, pos.y, pos.z);
    // Farm has its own scene; town/interiors/wilderness zones each have
    // their own too (see getActiveScene) — adding straight to the bare
    // farm `scene` here meant these never rendered anywhere else.
    deps.getActiveScene().add(mesh);
    fishingFxParticles.push({
      mesh, mat,
      vx: vel.x, vy: vel.y, vz: vel.z,
      gravity: opts.gravity ?? -4.2,
      // Bob mode (bobAmp > 0) ignores gravity/vy entirely and instead
      // rides a sine wave around baseY — for things that sit and drift
      // on the water surface rather than falling, like the bait float.
      bobAmp: opts.bobAmp || 0,
      bobRate: opts.bobRate || 3,
      bobPhase: Math.random() * Math.PI * 2,
      baseY: pos.y,
      age: 0,
      maxAge: opts.maxAge ?? 0.55,
    });
  }

  // Arcs a handful of small particles from the player toward the fished
  // water tile — cosmetic stand-in for tossing bait onto the surface.
  // These avatars have no arms to actually throw with, so the particle
  // arc alone has to sell the motion (see beginFishingCast).
  function spawnFishingBaitToss(fromWorld, toWorld) {
    const dx = toWorld.x - fromWorld.x, dz = toWorld.z - fromWorld.z;
    for (let i = 0; i < 7; i++) {
      const T = 0.5 + Math.random() * 0.12;          // flight time
      const h = 0.3 + Math.random() * 0.15;           // arc peak height
      const gravity = -8 * h / (T * T);
      const vy = 4 * h / T;
      const jitter = 0.06;
      spawnFishingFxParticle(
        { x: fromWorld.x, y: fromWorld.y + 0.5, z: fromWorld.z },
        { x: dx / T + (Math.random() - 0.5) * jitter, y: vy, z: dz / T + (Math.random() - 0.5) * jitter },
        { size: 0.025 + Math.random() * 0.02, color: 0xcdaa6b, gravity, maxAge: T }
      );
    }
  }

  // One pink fleck drifting/bobbing on the water surface — spawned
  // repeatedly (see updateFishingMinigame's 'cast'/'waiting' handling)
  // for as long as the player is waiting on a bite, so the surface
  // reads as continuously "baited" rather than a one-off toss.
  function spawnFishingFloatParticle(atWorld) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 0.05 + Math.random() * 0.32;
    spawnFishingFxParticle(
      { x: atWorld.x + Math.cos(angle) * dist, y: atWorld.y + 0.015, z: atWorld.z + Math.sin(angle) * dist },
      { x: (Math.random() - 0.5) * 0.05, y: 0, z: (Math.random() - 0.5) * 0.05 },
      { size: 0.018 + Math.random() * 0.016, color: 0xff6fb0, maxAge: 2.0 + Math.random() * 1.4, bobAmp: 0.012 + Math.random() * 0.008, bobRate: 2.2 + Math.random() * 1.4 }
    );
  }

  // Sustained bubbling patch for the bite — several small bubbles
  // rising and wobbling at different speeds/lifetimes instead of one
  // instant splash burst, so it visibly reads as bubbling for a beat
  // rather than a single flash of particles.
  function spawnFishingBiteSplash(atWorld) {
    for (let i = 0; i < 22; i++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = Math.random() * 0.1;
      const speed = 0.25 + Math.random() * 0.55;
      spawnFishingFxParticle(
        { x: atWorld.x + Math.cos(angle) * dist, y: atWorld.y + 0.02, z: atWorld.z + Math.sin(angle) * dist },
        // bobAmp mode uses y as a steady rise rate (bubbles don't
        // decelerate under gravity the way a thrown particle would).
        { x: Math.cos(angle) * speed * 0.3, y: 0.5 + Math.random() * 0.7, z: Math.sin(angle) * speed * 0.3 },
        { size: 0.022 + Math.random() * 0.026, color: 0xeaf7ff, maxAge: 0.5 + Math.random() * 0.55, bobAmp: 0.01, bobRate: 8 + Math.random() * 6 }
      );
    }
  }

  function updateFishingFxParticles(dt) {
    for (let i = fishingFxParticles.length - 1; i >= 0; i--) {
      const p = fishingFxParticles[i];
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.mesh.parent?.remove(p.mesh);
        p.mesh.geometry.dispose();
        p.mat.dispose();
        fishingFxParticles.splice(i, 1);
        continue;
      }
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.z += p.vz * dt;
      if (p.bobAmp) {
        p.baseY += p.vy * dt;
        p.mesh.position.y = p.baseY + Math.sin((p.age + p.bobPhase) * p.bobRate) * p.bobAmp;
      } else {
        p.vy += p.gravity * dt;
        p.mesh.position.y += p.vy * dt;
      }
      p.mat.opacity = Math.max(0, 1 - p.age / p.maxAge);
    }
  }

  // Entry point (replaces the old immediate-start startFishingMinigame):
  // interacting with water while a harpoon is equipped only casts bait
  // and swaps the camera — the ring doesn't open until the player
  // confirms a bite (see beginFishingRing). World time/NPCs/weather keep
  // running throughout; only player movement is suspended (see the guard
  // in updateMovement).
  function beginFishingCast() {
    const picked = pickFishForCurrentZone();
    if (!picked) {
      const area = deps.getCurrentArea(); // Included in the mobile-visible fishing diagnostic when a zone/pool mapping is missing.
      const zoneKey = currentFishZoneKey(); // Included in the same diagnostic so area mapping and catalog population can be distinguished.
      const poolSize = zoneKey ? (deps.FISH_DEFS?.[zoneKey]?.length || 0) : 0; // Included in the same diagnostic to expose an empty authored/fallback pool.
      window.__farmLog?.(`fishing unavailable: area=${area} zone=${zoneKey || 'none'} pool=${poolSize}`, 'warn');
      deps.showToast('No fish here.', false);
      return;
    }
    const { fish, zoneKey } = picked;
    // Anchor the floating ring over the actual river tile being fished, so it
    // tracks the live 3D scene's camera angle instead of sitting in a fixed
    // modal position (see updateFishingRingScreenPosition/worldToOverlay).
    const reticle = deps.getReticleTile();
    const reticleTile = deps.getActiveTileAt(reticle.col, reticle.row);
    // tileSurfaceY(type) alone ignores the tile's own elevTier — fine on
    // town/farm's flat single-tier grid, but an exterior zone's water can
    // sit on any plateau tier (see tileSurfaceYInArea's own comment).
    // Anchoring on the bare ground-level Y here dragged the fishing
    // camera (see below) down to ground level for the whole minigame
    // whenever the fished water was actually up on a plateau.
    const anchorWorld = {
      x: reticle.col + 0.5,
      z: reticle.row + 0.5,
      y: deps.tileSurfaceYInArea(reticleTile, deps.getCurrentArea()) + 0.35,
    };
    anchorWorld.y = fishingWaterSurfaceY(anchorWorld); // Head, held throw and camera share the actual surface at this tile center.
    fishingMinigame = {
      phase: 'cast',
      phaseTimer: 0,
      floatSpawnTimer: 0,
      biteAt: (FISHING_BITE_WAIT_MIN_S + Math.random() * (FISHING_BITE_WAIT_MAX_S - FISHING_BITE_WAIT_MIN_S)) * (1 - Math.min(0.6, (window.PerkSystem?.rank('fishing', 'increaseBiteRate') || 0) * 0.12)), // Increased Bite Rate perk.
      anchorWorld,
      fishDef: fish,
      zoneKey,
      difficulty: fish.difficulty,
      rarityFactor: fishRarityFactor(fish),
      fishClass: fish.fishClass,
      active: true,
    };
    // Reuse the authored thrown-weapon Neutral→Windup and hold at Windup
    // through the cast/wait/bite/aim sequence. The actual second-marker throw
    // releases this same held timeline directly into its authored Strike.
    beginFishingThrowWindup('cast');
    const playerMesh = deps.playerMesh;
    spawnFishingBaitToss(
      { x: playerMesh.position.x, y: playerMesh.position.y, z: playerMesh.position.z },
      anchorWorld
    );
    window.AudioSystem?.playObjectSfx(window.AudioSystem?.objectSfxConfig().fishCast,1,1,null,
      window.AudioSystem?.objectSfxSourceAt?.(playerMesh.position.x,playerMesh.position.z,deps.getCurrentArea(),playerMesh.position.y)); // Cast comes from the rod at the player.
    fishingOverlayEl.innerHTML = '';
    fishingEls = null;
    fishingOverlayEl.classList.add('open');

    // Swap to a player-relative side-diagonal fishing camera and keep its
    // look target on the exact water tile. Zero inherited free-look offsets
    // for the minigame so a prior Shoulder Cam orbit cannot skew this framing.
    _prevCameraMode = deps.getCameraMode();
    _prevCameraTarget = deps.getCameraTarget();
    _prevCameraOffsets = deps.getCameraOrientationOffsets?.() || null;
    deps.setCameraOrientationOffsets?.({ azimuthDeg: 0, angleDeg: 0 });
    configureFishingCamera(anchorWorld);
    deps.setCameraMode('fishing');
    deps.setCameraTarget({ position: new THREE.Vector3(anchorWorld.x, anchorWorld.y, anchorWorld.z) });

    // Drop the harpoon's "Fish" arc button immediately (computeActionButtons
    // returns [] while fishingMinigame.active — see there) instead of
    // waiting for whatever next unrelated event happens to call
    // refreshActionBar(); fishing's real controls are #actionPrompt now.
    deps.refreshActionBar();
    setNonFishingArcControlsHidden(true);
  }

  // Opens the actual spear-bridge ring once the player confirms a bite
  // (fm.phase 'bite' -> 'active') — extends the existing fm in place
  // rather than replacing it, so anchorWorld/camera/overlay state from
  // beginFishingCast carries straight through.
  function beginFishingRing(fm) {
    fm.phase = 'active';
    fm.fishAnimT = 0;
    fm.fish = {
      pos: Math.random(), vel: 0, targetVel: 0, angle: 0,
      renderAngle: 0, renderRadius: FISHING_RING.fishRadius, dimmed: false,
      moveDir: 1, pendingMoveDir: 1, turning: false, turnProgress: 0, localFacingScale: 1,
    };
    fm.dive = {
      active: false, timer: 0, cooldown: fishDiveCooldown(),
      inspectTargetAngle: 0, centerRadius: FISHING_RING.fishRadius * 0.3, lastDuration: 0, visualOffset: 0,
    };
    const equippedHarpoon = deps.equipmentSlots?.harpoon; // Snapshotted at ring start so changing gear cannot warp an in-flight throw.
    const equippedDef = deps.TOOL_ITEM_DEFS?.[equippedHarpoon]; // Stable modular pair metadata for this ring's projectile graphics.
    const flex = equippedDef?.weaponAssembly?.flail; // A flexible head is thrown while the handle remains in the player's hand.
    const projectileMode = flex ? 'flail' : equippedDef?.modular
      ? (equippedDef.animStyle === 'thrust' ? 'spear' : 'spin')
      : String(equippedHarpoon || '').toLowerCase().includes('fishingmace') ? 'spin' : 'spear'; // Matches the held throw's existing spear/spin selection.
    const flailHead = flex?.head || null; // The complete authored head (all layers) is independent of its shaft.
    if (flailHead && typeof prepareFishingFlailHeadSprite === 'function') prepareFishingFlailHeadSprite(flailHead); // Isolated timing tests can omit the sprite loader.
    const metalEfficacy = Number(deps.toolMetalMultiplier?.(equippedHarpoon)); // Resolves the actual (possibly reinforced) tool tier.
    const harpoonEfficacy = Number.isFinite(metalEfficacy) && metalEfficacy > 0 ? metalEfficacy : 1; // Legacy/nonmetal tools keep base timing.
    fm.bridge = {
      angle: 0, direction: 1, segmentSize: FISHING_RING.segmentSize, speed: FISHING_RING.sweepSpeed,
      efficacy: harpoonEfficacy, // Exposed on Fishing.state.bridge for mobile diagnostics.
      shotDuration: FISHING_RING.shotDuration / harpoonEfficacy, // Better metal reaches the fish sooner.
      retractDuration: FISHING_RING.retractDuration / harpoonEfficacy, // Return stroke improves by exactly the same multiplier.
      markerA: null, markerB: null, spearActive: false, lineA: null, lineB: null,
      shotTimer: 0, retractTimer: 0, tipX: 0, tipY: 0, prevTipX: 0, prevTipY: 0, caughtFish: false,
      weaponSpinDeg: 0, frozenWeaponAngleDeg: 0,
      projectileMode, flailHead, // One ring-scoped artwork choice prevents mid-flight tool changes from swapping a tethered head into a detached shaft.
    };
    fm.panic = 0;
    fm.resolved = false;
    fm.resultTimer = 0;
    fm.message = 'Tap Fire to drop the first marker.';
    fm.messageType = '';
    fm.respawn = {
      active: false, phase: 'idle', timer: 0, scale: 1,
      startAngle: 0, startRadius: FISHING_RING.fishRadius,
      centerAngle: 0, centerRadius: 0,
      enterStartAngle: 0, enterStartRadius: 0, enterTargetAngle: 0,
    };
    fishPickTargetVel(fm);
    _fishDeformUrlCache = null;
    _fishDeformUrlCacheAt = -Infinity;
    _fishDeformCollisionMask = null;
    _fishCollisionSourceLog = '';
    if (!fishingThrowHoldActive) beginFishingThrowWindup('ring-open');
    window.__farmLog?.(`fishing ring opened: zone=${fm.zoneKey} fish=${fm.fishDef.key} anchor=(${fm.anchorWorld.x.toFixed(2)},${fm.anchorWorld.y.toFixed(2)},${fm.anchorWorld.z.toFixed(2)}) bodyImgLoaded=${!!(fishBodySpriteImage && fishBodySpriteImage.naturalWidth)} efficacy=${fm.bridge.efficacy.toFixed(2)} shotS=${fm.bridge.shotDuration.toFixed(3)} retractS=${fm.bridge.retractDuration.toFixed(3)}`);
    // The prompt DOM (button/status/panic/cancel) persists across this
    // transition; only the ring SVG is fresh here.
    fishingEls = null;
    renderFishingOverlay();
  }

  // Dispatches the "primary" fishing button/key press (action bar tap,
  // Space/Enter) to whatever it means at the current phase: confirm a
  // bite to open the ring, or place/fire a bridge marker once it's open.
  // No-op during 'cast'/'waiting' — there's nothing to do until a bite.
  function fishingPrimaryAction() {
    const fm = fishingMinigame;
    if (!fm) return;
    if (fm.phase === 'bite') { beginFishingRing(fm); return; }
    if (fm.phase === 'active') { fireFishingBridge(); return; }
    // The catch "showoff" view (beginFishCatchView) previously only
    // dismissed via a pointerup listener on #fcvContinueBtn — keyboard
    // (Space/Enter/E) and gamepad (interact/action1) both already route
    // into fishingPrimaryAction for every other phase (see the keydown
    // handler and runInputAction), but this phase fell through as a
    // no-op, leaving controller/keyboard players stuck unable to
    // continue without a mouse/touch tap.
    if (fm.phase === 'caught') { continueFromFishCatch(); return; }
  }

  // The dynamic action-bar buttons (btnAction1-3/btnItemAction1-2) already
  // swap to fish_primary/fish_cancel while fishing is active (see
  // computeActionButtons), but the tool-select/item-select dial openers
  // and the weapon quick-switch button are separate, always-on controls
  // that don't go through that array at all — nothing stopped a player
  // from switching away from the harpoon (or opening the item wheel)
  // mid-cast. Hidden outright (not just disabled) so their own
  // press/hold listeners can't fire either.
  function setNonFishingArcControlsHidden(hidden) {
    const display = hidden ? 'none' : '';
    const toolBtnEl = document.getElementById('toolBtn');
    if (toolBtnEl) toolBtnEl.style.display = display;
    const itemBtnEl = document.getElementById('btnCombatInput'); // New combat control occupies the retired item selector's ring position.
    if (itemBtnEl) itemBtnEl.style.display = display;
    const btnWeaponSwitchEl = document.getElementById('btnWeaponSwitch');
    if (btnWeaponSwitchEl) btnWeaponSwitchEl.style.display = display;
    const btnUtilityMenuEl = document.getElementById('btnUtilityMenu');
    if (btnUtilityMenuEl) btnUtilityMenuEl.style.display = display;
    // Dodge stays available as the universal fishing cancel action.
  }

  function closeFishingMinigame() {
    if (!fishingMinigame) return;
    fishingMinigame = null;
    cancelFishingThrowWindup();
    fishingOverlayEl.classList.remove('open');
    fishingOverlayEl.innerHTML = '';
    fishingEls = null;
    deps.hideActionPrompt();
    hideFishCatchView();
    setNonFishingArcControlsHidden(false);
    // Always return to holding the harpoon, ready to fish again —
    // covers the catch-view popup, which temporarily switches to
    // heldMode 'item' so the held-item system can show the caught fish
    // (see beginFishCatchView). A no-op for every other exit path,
    // since heldMode/activeTool are never touched outside that popup.
    deps.setHeldMode('tool');
    deps.setActiveTool('harpoon');
    deps.refreshActionBar();
    if (_prevCameraMode !== null) { deps.setCameraMode(_prevCameraMode); _prevCameraMode = null; }
    deps.setCameraTarget(_prevCameraTarget);
    _prevCameraTarget = null;
    if (_prevCameraOffsets) deps.setCameraOrientationOffsets?.(_prevCameraOffsets);
    _prevCameraOffsets = null;
  }

  function fireFishingBridge() {
    const fm = fishingMinigame;
    if (!fm || fm.resolved || fm.respawn.active || fm.bridge.spearActive) return;
    const b = fm.bridge;
    const currentAngle = b.angle;
    if (b.markerA == null) {
      b.markerA = currentAngle;
      b.markerB = null;
      fm.message = 'First marker placed. Tap Fire again.';
      fm.messageType = '';
      return;
    }
    b.markerB = currentAngle;
    b.lineA = b.markerA;
    b.lineB = b.markerB;
    b.spearActive = true;
    b.shotTimer = 0;
    b.retractTimer = 0;
    b.caughtFish = false;
    window.CombatVocalizations?.playDodge?.();
    setTimeout(() => window.AudioSystem?.playWeaponSlashSfx?.(undefined, 0), HARPOON_THROW_SWING_DELAY_MS);
    const outerRadius = FISHING_RING.fishRadius + FISHING_RING.outerOffset;
    const a = fishingPolarToXY(b.lineA, outerRadius);
    b.tipX = b.prevTipX = a.x;
    b.tipY = b.prevTipY = a.y;
    b.direction *= -1;
    b.markerA = null;
    b.markerB = null;
    fm.message = 'Spear thrown!';
    fm.messageType = '';

    // Release the exact thrown-weapon Windup already visible on the player
    // into its authored Strike. Fishing owns the ring projectile, so this is
    // visual-only and cannot create a duplicate combat projectile.
    releaseFishingThrowStrike();
  }

  function minigamePresentationScale(fm) {
    const external = window.FishCatalog?.getMinigamePresentationScale?.(fm.fishDef); // Final CSS scale applied by fish-catalog.js when that presentation layer is active.
    const sx = Math.max(0.2, Number(external?.sx) || 1); // Used to invert the visible species width before fallback/core alpha sampling.
    const sy = Math.max(0.2, Number(external?.sy) || 1); // Used to invert the visible species height before fallback/core alpha sampling.
    return { sx, sy };
  }

  function coreFishSilhouetteContainsLocalPoint(fm, localX, localY) {
    const mask = _fishDeformCollisionMask; // Last core deform frame actually encoded into #fishDeformedImage.
    if (!mask) return null;
    const { sx, sy } = minigamePresentationScale(fm);
    const px = Math.floor(localX / sx + mask.w * 0.5); // Undo FishCatalog's CSS width scale before alpha lookup.
    const py = Math.floor(localY / sy + mask.h * 0.5); // Undo FishCatalog's CSS height scale before alpha lookup.
    if (px < 0 || py < 0 || px >= mask.w || py >= mask.h) return false;
    return (mask.rgba[(py * mask.w + px) * 4 + 3] || 0) >= FISH_COLLISION_ALPHA_THRESHOLD;
  }

  function fallbackFishSilhouetteContainsLocalPoint(fm, localX, localY) {
    const { sx, sy } = minigamePresentationScale(fm);
    const halfW = FISHING_BRIDGE_ART.imgW * sx * 0.5; // Emergency-only body-width bound used if browser canvas readback is blocked.
    const halfH = (FISHING_BRIDGE_ART.imgH * 0.5 + 3) * sy; // Includes the authored swim bend while remaining much tighter than the old center circle.
    const nx = localX / Math.max(0.001, halfW); // Normalized fallback X coordinate.
    const ny = localY / Math.max(0.001, halfH); // Normalized fallback Y coordinate.
    return nx * nx + ny * ny <= 1;
  }

  function fishSilhouetteCollisionSource() {
    if (window.FishCatalog?.hasMinigameSilhouetteCollisionMask?.()) return 'catalog-alpha';
    if (_fishDeformCollisionMask) return 'core-alpha';
    return 'fallback-ellipse';
  }

  function fishSilhouetteContainsLocalPoint(fm, source, localX, localY) {
    if (source === 'catalog-alpha') {
      return window.FishCatalog?.minigameSilhouetteContainsLocalPoint?.(fm, localX, localY) === true;
    }
    if (source === 'core-alpha') return coreFishSilhouetteContainsLocalPoint(fm, localX, localY) === true;
    return fallbackFishSilhouetteContainsLocalPoint(fm, localX, localY);
  }

  function logFishCollisionSource(fm, source) {
    const catalogDebug = window.FishCatalog?.getMinigameSilhouetteCollisionDebug?.(); // Included in the in-game debug log so mobile testing does not require devtools.
    const signature = `${source}:${catalogDebug?.width || _fishDeformCollisionMask?.w || 0}x${catalogDebug?.height || _fishDeformCollisionMask?.h || 0}`; // Used only to dedupe source-change logs.
    if (_fishCollisionSourceLog === signature) return;
    _fishCollisionSourceLog = signature;
    const detail = source === 'catalog-alpha'
      ? `final curved frame ${catalogDebug?.width || 0}x${catalogDebug?.height || 0}`
      : source === 'core-alpha'
        ? `core deformed frame ${_fishDeformCollisionMask?.w || 0}x${_fishDeformCollisionMask?.h || 0}`
        : 'canvas alpha unavailable; emergency ellipse active';
    window.__farmLog?.(`fish hitbox source: ${source} (${detail})`, source === 'fallback-ellipse' ? 'warn' : 'fish');
  }

  function fishingTryTipCatch(fm) {
    const b = fm.bridge;
    if (b.caughtFish || !b.spearActive) return false;
    // Diving pulls the fish's *rendered* position off the ring toward the
    // center (fm.fish.renderAngle/renderRadius) — testing against that
    // instead of the hidden ring angle/fixed ring radius is what makes a
    // dive genuinely unhittable, not just visually distinct. The explicit
    // dive.active check is a belt-and-suspenders guard for the first
    // instant of a dive, before renderRadius has eased inward enough for
    // distance alone to rule it out.
    if (fm.dive.active) return false;

    const fishPos = fishingPolarToXY(fm.fish.renderAngle, fm.fish.renderRadius); // Center of the same SVG rig that renders the silhouette.
    const renderAngleRad = fm.fish.renderAngle * Math.PI / 180; // Used to invert the visible fish rotation into silhouette-local coordinates.
    const cosAngle = Math.cos(renderAngleRad); // Cached for every sweep sample in this frame.
    const sinAngle = Math.sin(renderAngleRad); // Cached for every sweep sample in this frame.
    const requestedFacing = fm.fish.localFacingScale; // Same turnaround squash/mirror factor used by renderFishingImageFish.
    const localFacingScale = Math.abs(requestedFacing) < 0.035 ? 0.035 * Math.sign(requestedFacing || 1) : requestedFacing; // Matches the renderer's nonzero clamp exactly.
    const visibleScaleX = FISHING_BRIDGE_ART.flipX * localFacingScale; // Inverted below so a turning/mirrored silhouette keeps an equally turning/mirrored hitbox.
    const sweepDx = b.tipX - b.prevTipX; // Current spear-tip swept segment X delta.
    const sweepDy = b.tipY - b.prevTipY; // Current spear-tip swept segment Y delta.
    const sweepLength = Math.hypot(sweepDx, sweepDy); // Determines dense subpixel sampling so high-speed throws cannot tunnel through the PNG alpha.
    const sampleCount = Math.max(1, Math.ceil(sweepLength / FISH_COLLISION_SWEEP_STEP_PX)); // Number of intervals across this frame's swept tip path.
    const source = fishSilhouetteCollisionSource(); // Prefer FishCatalog's final curved frame, then the core deformed frame, with a logged emergency fallback.
    let hit = false; // Becomes true on the first opaque silhouette pixel crossed by the spear tip.

    logFishCollisionSource(fm, source);
    for (let i = 0; i <= sampleCount; i++) {
      const t = i / sampleCount; // Position along the spear tip's continuous swept segment.
      const screenX = b.prevTipX + sweepDx * t; // Sample point in fishing-ring SVG coordinates.
      const screenY = b.prevTipY + sweepDy * t; // Sample point in fishing-ring SVG coordinates.
      const relX = screenX - fishPos.x; // Translate into the fish rig's origin before undoing rotation.
      const relY = screenY - fishPos.y; // Translate into the fish rig's origin before undoing rotation.
      const rotatedX = cosAngle * relX + sinAngle * relY; // Undo renderFishingImageFish's rotate(renderAngle).
      const rotatedY = -sinAngle * relX + cosAngle * relY; // Undo renderFishingImageFish's rotate(renderAngle).
      const localX = rotatedX / visibleScaleX; // Undo the renderer's horizontal mirror/turnaround squash.
      const localY = rotatedY; // Y is unchanged by the core fish transform; FishCatalog's CSS Y scale is undone in the mask sampler.
      if (fishSilhouetteContainsLocalPoint(fm, source, localX, localY)) {
        hit = true;
        break;
      }
    }

    b.hitboxDebug = {
      source,
      sampleStepPx: FISH_COLLISION_SWEEP_STEP_PX,
      samples: sampleCount + 1,
      hit,
      fishAngle: fm.fish.renderAngle,
      facingScale: localFacingScale,
      presentationScale: minigamePresentationScale(fm),
    };
    if (hit) {
      b.caughtFish = true;
      window.AudioSystem?.playCombatSfxKey?.('harpoonHit');
      window.__farmLog?.(`fish silhouette hit: source=${source} samples=${sampleCount + 1}`, 'fish');
      return true;
    }
    return false;
  }

  function resolveFishingRound(fm, caught) {
    if (caught) {
      fm.resolved = true;
      // Amphibious Fish: reeling in a catch costs the player Footing,
      // scaled down by the perk's own rank (80%/60%/40%/20% of the base cost).
      const amphibiousRank = window.PerkSystem?.rank('fishing', 'amphibiousFish') || 0;
      if (amphibiousRank > 0) {
        const footingFraction = [1, 0.8, 0.6, 0.4, 0.2][Math.min(4, amphibiousRank)];
        const player = deps.getPlayer?.();
        if (player) window.ResourceSystem?.spendFooting?.(player, AMPHIBIOUS_BASE_FOOTING_COST * footingFraction, 'reeling in a catch');
      }
      const doubleCatchChance = Math.min(0.5, (window.PerkSystem?.rank('fishing', 'doubleCatchChance') || 0) * 0.12); // Chance to Get Double Catches perk.
      const catchCount = (deps.random || Math.random)() < doubleCatchChance ? 2 : 1;
      deps.inventory[fm.fishDef.key] = Math.min(window.InventoryStacks.MAX_TOTAL, (deps.inventory[fm.fishDef.key] || 0) + catchCount);
      const stars = deps.rollItemStars('fishing');
      deps.recordItemQuality?.(fm.fishDef.key, stars, catchCount);
      deps.awardFishingXp?.();
      fm.message = `Caught ${catchCount > 1 ? `${catchCount}× ` : 'a '}${deps.starRatingText(stars)} ${fm.fishDef.label}! ${fm.fishDef.icon}`;
      fm.messageType = 'good';
      deps.setLastActionMessage(fm.message);
      deps.awardToolUseMasteryXp('harpoon');
      window.FishingEvents?.onMainCatch?.(fm); // Award a surfaced Gullet in the exact successful-catch transaction, before the view can be dismissed.
      beginFishCatchView(fm, stars);
      window.Music?.playGameplayCue?.('fishCaught'); // Starts the authored sting only once the catch-showoff view owns the screen.
      return;
    }
    // Escaping used to slide the fish into the pool and swim a fresh
    // one back out (beginFishEscapeRespawn), letting the player keep
    // fishing the same cast indefinitely. Now a single escape just
    // ends the round and drops back to normal gameplay.
    fm.resolved = true;
    window.AudioSystem?.playObjectSfx(window.AudioSystem?.objectSfxConfig().fishMiss,1,1,null,
      window.AudioSystem?.objectSfxSourceAt?.(fm.anchorWorld.x,fm.anchorWorld.z,deps.getCurrentArea(),fm.anchorWorld.y)); // Escape splash comes from the fish's water tile.
    deps.showToast('The fish got away!', false);
    closeFishingMinigame();
  }

  let fishCatchViewEls = null;
  function buildFishCatchViewDom() {
    if (fishCatchViewEls) return;
    const el = document.getElementById('fishCatchView');
    if (!el) return;
    fishCatchViewEls = {
      el,
      stars: document.getElementById('fcvStars'),
      text: document.getElementById('fcvText'),
      rewards: document.getElementById('fcvRewards'), // Displays the treasure actually granted during this cast.
      continueBtn: document.getElementById('fcvContinueBtn'),
    };
    fishCatchViewEls.continueBtn.addEventListener('pointerup', (e) => { e.stopPropagation(); continueFromFishCatch(); });
  }

  // The catch "victory view": zooms/angles the camera onto the player
  // (a zoomed-out cousin of the NPC dialogue camera — see the
  // 'fishCatch' camera mode config) while they face the camera and
  // hold the caught fish to their chest via the same held-item system
  // bag items use (heldMode 'item' — see heldItemHolder/
  // updateHeldItemHolder), captioned with its star rating. Stays up
  // until the player taps Continue (continueFromFishCatch), not on a
  // timer — see updateFishingMinigame's 'caught' early return.
  function beginFishCatchView(fm, stars) {
    fm.phase = 'caught';
    deps.hideActionPrompt();
    // The ring SVG would otherwise stay frozen on-screen at its last
    // rendered frame — renderFishingOverlay never runs again once
    // updateFishingMinigame's 'caught' branch takes over.
    fishingOverlayEl.classList.remove('open');
    // Same reason: renderFishingOverlay (which otherwise keeps the arc's
    // fish_primary/fish_cancel buttons in sync) stops running once
    // 'caught' takes over, so without this the last active-phase arc
    // buttons would stay stuck on screen underneath the victory view.
    deps.refreshActionBar();

    // Face the fixed fishCatch camera (azimuthDeg 0 in its config sits
    // south of the player looking north, matching playerFacing 0)
    // regardless of whichever way the player was actually fishing.
    deps.setPlayerFacing(0);

    // Point the held-item system at the fish that was just caught,
    // not whatever bag item the player had selected before fishing.
    const idx = deps.getInventoryStackKeys('all').indexOf(fm.fishDef.key);
    if (idx >= 0) deps.setActiveItemIndex(idx);
    deps.setHeldMode('item');

    // _prevCameraMode/_prevCameraTarget already hold the pre-fishing
    // camera from beginFishingCast — left untouched here so Continue
    // (closeFishingMinigame) restores straight back to it, skipping
    // over the 'fishing' ring camera entirely.
    deps.setCameraMode('fishCatch');
    deps.setCameraTarget(null); // updateCameraPosition falls back to tracking the player directly

    buildFishCatchViewDom();
    if (!fishCatchViewEls) return;
    fishCatchViewEls.stars.textContent = deps.starRatingText(stars);
    fishCatchViewEls.text.textContent = `You caught a ${stars} Star ${fm.fishDef.label}`;
    refreshCatchRewards();
    fishCatchViewEls.el.classList.add('open');
    fishCatchViewEls.el.setAttribute('aria-hidden', 'false');
  }

  function refreshCatchRewards() {
    if (!fishCatchViewEls?.rewards) return;
    const rewards = fishingMinigame?.gulletRewards || []; // Granted reward labels persist on this cast through the caught phase.
    fishCatchViewEls.rewards.textContent = rewards.length ? `${fishingMinigame?.gulletTierLabel || 'Gullet Fish treasure'}:\n${rewards.join('\n')}` : '';
    fishCatchViewEls.rewards.hidden = rewards.length === 0;
  }

  function hideFishCatchView() {
    if (!fishCatchViewEls) return;
    fishCatchViewEls.el.classList.remove('open');
    fishCatchViewEls.el.setAttribute('aria-hidden', 'true');
  }

  function continueFromFishCatch() {
    closeFishingMinigame();
  }

  function respawnNextFish(fm) {
    const picked = pickFishForCurrentZone();
    const fish = picked ? picked.fish : fm.fishDef;
    fm.fishDef = fish;
    fm.difficulty = fish.difficulty;
    fm.rarityFactor = fishRarityFactor(fish);
    fm.fish.patrol = null;
    fm.fishClass = fish.fishClass;
    fm.fish.pos = Math.random();
    fm.fish.vel = 0;
    fm.fish.targetVel = 0;
    fm.fish.moveDir = 1;
    fm.fish.pendingMoveDir = 1;
    fm.fish.turning = false;
    fm.fish.turnProgress = 0;
    fm.fish.localFacingScale = 1;
    fishPickTargetVel(fm);
    fm.panic = 0;
    fm.dive.active = false;
    fm.dive.timer = 0;
    fm.dive.visualOffset = 0;
    fm.dive.cooldown = fishDiveCooldown();
    fm.fish.dimmed = false;
    const r = fm.respawn;
    r.enterStartAngle = r.centerAngle;
    r.enterStartRadius = r.centerRadius;
    r.enterTargetAngle = fm.fish.angle;
  }

  function beginFishPoolEnter(fm) {
    const r = fm.respawn;
    r.phase = 'enter';
    r.timer = 0;
    r.scale = 1;
    r.enterStartAngle = r.centerAngle;
    r.enterStartRadius = r.centerRadius;
    r.enterTargetAngle = fm.fish.angle;
    fm.message = 'New fish is swimming back to the ring.';
    fm.messageType = '';
  }

  function finishFishPoolEnter(fm) {
    const r = fm.respawn;
    r.active = false;
    r.phase = 'idle';
    r.timer = 0;
    r.scale = 1;
    fm.message = 'New fish entered. Tap Fire to drop the first marker.';
    fm.messageType = '';
  }

  function updateFishRespawnAnimation(fm, dt) {
    const r = fm.respawn;
    const T = FISH_RESPAWN_TIMING;
    r.timer += dt;
    if (r.phase === 'retreat' && r.timer >= T.retreatDuration) {
      r.phase = 'shrink'; r.timer = 0; r.scale = 1;
    } else if (r.phase === 'shrink' && r.timer >= T.shrinkDuration) {
      r.phase = 'wait'; r.timer = 0; r.scale = 0;
    } else if (r.phase === 'wait' && r.timer >= T.waitDuration) {
      r.phase = 'grow'; r.timer = 0; r.scale = 0;
      respawnNextFish(fm);
    } else if (r.phase === 'grow' && r.timer >= T.growDuration) {
      beginFishPoolEnter(fm);
    } else if (r.phase === 'enter') {
      fishStepMotion(fm, dt);
      r.enterTargetAngle = fm.fish.angle;
      if (r.timer >= T.enterDuration) finishFishPoolEnter(fm);
    }
  }

  // Visual-only pose during the escape/respawn sequence: where to draw the
  // fish (pool center vs sliding/growing) and at what scale. Returns null
  // once the sequence is over so normal ring rendering takes over again.
  function getRespawnFishPose(fm) {
    const r = fm.respawn;
    if (!r.active) return null;
    const T = FISH_RESPAWN_TIMING;
    if (r.phase === 'retreat') {
      const t = deps.clamp(r.timer / T.retreatDuration, 0, 1);
      const angle = r.startAngle + angleDiffDeg(r.startAngle, r.centerAngle) * t;
      const radius = r.startRadius + (r.centerRadius - r.startRadius) * t;
      return { angle, radius, scale: 1 };
    }
    if (r.phase === 'shrink') {
      const t = deps.clamp(r.timer / T.shrinkDuration, 0, 1);
      return { angle: r.centerAngle, radius: r.centerRadius, scale: Math.max(0, 1 - t) };
    }
    if (r.phase === 'wait') {
      return { angle: r.centerAngle, radius: r.centerRadius, scale: 0 };
    }
    if (r.phase === 'grow') {
      const t = deps.clamp(r.timer / T.growDuration, 0, 1);
      return { angle: r.centerAngle, radius: r.centerRadius, scale: t };
    }
    if (r.phase === 'enter') {
      const t = deps.clamp(r.timer / T.enterDuration, 0, 1);
      const angle = r.enterStartAngle + angleDiffDeg(r.enterStartAngle, r.enterTargetAngle) * t;
      const radius = r.enterStartRadius + (FISHING_RING.fishRadius - r.enterStartRadius) * t;
      return { angle, radius, scale: 1 };
    }
    return null;
  }

  function updateFishingMinigame(dt) {
    const fm = fishingMinigame;
    if (!fm) return;

    // The catch-view popup (camera zoom + star rating + Continue) is
    // static per-frame — it only advances via its own button, not a
    // timer — see beginFishCatchView/continueFromFishCatch.
    if (fm.phase === 'caught') return;

    if (fm.phase !== 'active') {
      fm.phaseTimer += dt;
      if (fm.phase === 'cast' || fm.phase === 'waiting') {
        fm.floatSpawnTimer -= dt;
        if (fm.floatSpawnTimer <= 0) {
          spawnFishingFloatParticle(fm.anchorWorld);
          fm.floatSpawnTimer = 0.3 + Math.random() * 0.3;
        }
      }
      if (fm.phase === 'cast' && fm.phaseTimer >= FISHING_BAIT_FLIGHT_S) {
        fm.phase = 'waiting';
        fm.phaseTimer = 0;
      } else if (fm.phase === 'waiting' && fm.phaseTimer >= fm.biteAt) {
        spawnFishingBiteSplash(fm.anchorWorld);
        window.AudioSystem?.playObjectSfx(window.AudioSystem?.objectSfxConfig().fishBite,1,1,null,
          window.AudioSystem?.objectSfxSourceAt?.(fm.anchorWorld.x,fm.anchorWorld.z,deps.getCurrentArea(),fm.anchorWorld.y)); // Bites are at the bobber, not the player.
        fm.phase = 'bite';
      }
      renderFishingOverlay();
      return;
    }

    if (fm.respawn.active) {
      fm.fishAnimT += dt;
      updateFishRespawnAnimation(fm, dt);
      renderFishingOverlay();
      return;
    }

    fm.fishAnimT += dt;
    fishStepMotion(fm, dt);

    if (fishMaybeStartDive(fm, dt) || fm.dive.active) {
      fishUpdateDiveOverlay(fm, dt);
    } else {
      fm.fish.renderRadius = FISHING_RING.fishRadius;
      fm.fish.renderAngle = fm.fish.angle;
      fm.fish.dimmed = false;
    }

    const b = fm.bridge;
    b.angle = (b.angle + b.speed * b.direction * dt + 360) % 360;

    if (b.spearActive) {
      const outerRadius = FISHING_RING.fishRadius + FISHING_RING.outerOffset;
      const a = fishingPolarToXY(b.lineA, outerRadius);
      const bPt = fishingPolarToXY(b.lineB, outerRadius);
      b.prevTipX = b.tipX;
      b.prevTipY = b.tipY;

      if (b.shotTimer < b.shotDuration) {
        b.weaponSpinDeg = (b.weaponSpinDeg + FISHING_BRIDGE_ART.maceSpinRateDeg * dt) % 360;
        b.frozenWeaponAngleDeg = Math.atan2(bPt.y - a.y, bPt.x - a.x) * 180 / Math.PI + FISHING_BRIDGE_ART.spriteRotationOffset;
        b.shotTimer = Math.min(b.shotDuration, b.shotTimer + dt);
        const t = b.shotTimer / b.shotDuration;
        b.tipX = a.x + (bPt.x - a.x) * t;
        b.tipY = a.y + (bPt.y - a.y) * t;
        fishingTryTipCatch(fm);
      } else if (b.retractTimer < b.retractDuration) {
        if (b.projectileMode !== 'flail' || b.retractTimer === 0) {
          b.frozenWeaponAngleDeg = Math.atan2(bPt.y - a.y, bPt.x - a.x) * 180 / Math.PI
            + FISHING_BRIDGE_ART.spriteRotationOffset + (b.projectileMode === 'flail' ? b.weaponSpinDeg : 0); // Tethered head stops at its *actual* last spun angle; no visible snap on retraction.
        }
        b.weaponSpinDeg = 0;
        b.retractTimer = Math.min(b.retractDuration, b.retractTimer + dt);
        const t = b.retractTimer / b.retractDuration;
        b.tipX = bPt.x + (a.x - bPt.x) * t;
        b.tipY = bPt.y + (a.y - bPt.y) * t;
      } else if (b.caughtFish) {
        // Leave the bridge/spear state alone on a catch — the fish stays
        // pinned to the (now fully retracted) tip position for the whole
        // "Caught!" celebration window instead of popping back onto the
        // ring the instant it resolves. closeFishingMinigame() discards
        // the whole fishingMinigame object once the round actually ends,
        // so there's nothing to clean up here.
        resolveFishingRound(fm, true);
      } else {
        const extraTries = window.PerkSystem?.rank('fishing', 'extraHarpoonTries') || 0; // Gain 1-5 extra harpoon tries perk.
        const baseTries = FISHING_RING.panicMax / FISHING_RING.panicStep; // Misses tolerated with no perk ranks.
        const panicStep = FISHING_RING.panicMax / (baseTries + extraTries); // Stretches each miss's panic cost so the total tolerated misses grows by extraTries.
        fm.panic = Math.min(FISHING_RING.panicMax, fm.panic + panicStep);
        if (fm.panic >= FISHING_RING.panicMax) {
          resolveFishingRound(fm, false);
        } else {
          fm.message = 'Missed! Panic rising.';
          fm.messageType = 'bad';
        }
        b.spearActive = false;
        b.lineA = null;
        b.lineB = null;
        b.shotTimer = 0;
        b.retractTimer = 0;
        b.caughtFish = false;
        beginFishingThrowWindup('miss-rearm');
      }
    }

    renderFishingOverlay();
  }

  // Built once on entering 'active' (the ring SVG only — the "Ready
  // Harpoon"/"Throw Harpoon" button itself is an arc button, built by
  // computeActionButtons/applyAbt; the bottom-of-screen action prompt
  // just mirrors it as an info display, see renderFishingOverlay).
  function buildFishingRingDom() {
    const R = FISHING_RING;
    const outerRadius = R.fishRadius + R.outerOffset;
    const ringWrap = document.createElement('div');
    ringWrap.className = 'fish-ring-wrap';
    ringWrap.id = 'fishRingWrap';
    ringWrap.innerHTML = `
      <svg viewBox="0 0 ${R.cx * 2} ${R.cy * 2}">
        <circle cx="${R.cx}" cy="${R.cy}" r="${R.fishRadius}" fill="none" stroke="rgba(127,232,154,0.4)" stroke-width="2"/>
        <circle cx="${R.cx}" cy="${R.cy}" r="${outerRadius}" fill="none" stroke="rgba(255,255,255,0.32)" stroke-width="2"/>
        <path id="fishSegArc" fill="none" stroke="#f9e28a" stroke-width="6" stroke-linecap="round"/>
        <circle id="fishMarkerA" r="5" fill="#ff8060" opacity="0"/>
        <circle id="fishMarkerB" r="5" fill="#ff8060" opacity="0"/>
        <path id="fishSpearRope" fill="none" stroke="#cbb892" stroke-width="2" opacity="0"/>
        <g id="fishSpearSpriteWrap" opacity="0"><image id="fishSpearImage" preserveAspectRatio="xMidYMid meet"/></g>
        <g id="fishImageRig" opacity="0"><g id="fishImageTransform"><image id="fishDeformedImage" preserveAspectRatio="none"/></g></g>
      </svg>`;
    fishingOverlayEl.insertBefore(ringWrap, fishingOverlayEl.firstChild);

    fishingEls = {
      ringWrap,
      segArc: document.getElementById('fishSegArc'),
      markerA: document.getElementById('fishMarkerA'),
      markerB: document.getElementById('fishMarkerB'),
      spearRope: document.getElementById('fishSpearRope'),
      spearSpriteWrap: document.getElementById('fishSpearSpriteWrap'),
      spearImage: document.getElementById('fishSpearImage'),
      fishImageRig: document.getElementById('fishImageRig'),
      fishImageTransform: document.getElementById('fishImageTransform'),
      fishDeformedImage: document.getElementById('fishDeformedImage'),
    };
  }

  // The spear's tip or mace/flail-head centre remains the same minigame collision point.
  // Rigid tools use their existing spear-or-spinning-mace presentation; flexible flails render
  // only the real fitted head on the existing tether, never a detached shaft sprite.
  function renderFishingSpearSprite(startPoint, endPoint) {
    const art = FISHING_BRIDGE_ART;
    const useMace = String(deps.equipmentSlots?.harpoon || '').toLowerCase().includes('fishingmace'); // Preserve legacy Fishing Mace/tier recognition for the native throw.
    const bridge = fishingMinigame?.bridge; // Ring-scoped projectile identity, snapped when the cast begins.
    const mode = bridge?.projectileMode || (useMace ? 'spin' : 'spear'); // Modular thrusts never rotate their launched weapon; sweeps and flails do.
    const isFlail = mode === 'flail'; // Only the fitted flexible head flies; the handle stays attached to the avatar's hand.
    const head = isFlail && bridge?.flailHead ? flailFishingHeadImages.get(bridge.flailHead) : null;
    const spriteSrc = isFlail ? head?.src : mode === 'spin' ? harpoonMaceSpriteImage?.src : harpoonSpearSpriteImage?.src;
    const dx = endPoint.x - startPoint.x, dy = endPoint.y - startPoint.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const nx = -uy, ny = ux;
    const ropeEndX = mode === 'spear' ? endPoint.x - ux * art.ropeAttachBack : endPoint.x;
    const ropeEndY = mode === 'spear' ? endPoint.y - uy * art.ropeAttachBack : endPoint.y;
    const sag = Math.min(22, len * art.ropeSag);
    const ctrlX = (startPoint.x + ropeEndX) * 0.5 + nx * sag;
    const ctrlY = (startPoint.y + ropeEndY) * 0.5 + ny * sag;
    fishingEls.spearRope.setAttribute('d', `M ${startPoint.x.toFixed(2)} ${startPoint.y.toFixed(2)} Q ${ctrlX.toFixed(2)} ${ctrlY.toFixed(2)} ${ropeEndX.toFixed(2)} ${ropeEndY.toFixed(2)}`);
    fishingEls.spearRope.setAttribute('opacity', '1');

    if (!spriteSrc || (!isFlail && !(mode === 'spin' ? harpoonMaceSpriteImage?.naturalWidth : harpoonSpearSpriteImage?.naturalWidth))) {
      fishingEls.spearSpriteWrap.setAttribute('opacity', '0'); // No placeholder handle can accidentally appear as a released flail.
      return;
    }
    const spriteW = isFlail ? 38 : art.spriteWidth; // A compact metal head, compared with the long native spear/mace shaft.
    const spriteH = isFlail ? Math.max(18, Math.min(64, spriteW / Math.max(.15, head.aspect))) : art.spriteHeight;
    fishingEls.spearImage.setAttribute('href', spriteSrc);
    fishingEls.spearImage.setAttribute('x', (isFlail ? -(head.anchorU ?? .5) * spriteW : -spriteW * .5).toFixed(2));
    fishingEls.spearImage.setAttribute('y', (isFlail ? -(head.anchorV ?? .5) * spriteH : mode === 'spin' ? -spriteH * .5 : -art.spearAttachFront).toFixed(2)); // The rope terminus, rotation pivot and actual fitted head anchor coincide; native sprites stay unchanged.
    fishingEls.spearImage.setAttribute('width', spriteW.toFixed(2));
    fishingEls.spearImage.setAttribute('height', spriteH.toFixed(2));
    fishingEls.spearImage.setAttribute('transform', 'scale(1 -1)');

    const baseAngleDeg = Math.atan2(dy, dx) * 180 / Math.PI + art.spriteRotationOffset;
    const outbound = bridge?.spearActive && bridge.shotTimer < bridge.shotDuration;
    let angleDeg = baseAngleDeg;
    if (mode !== 'spear') {
      if (outbound) angleDeg += bridge?.weaponSpinDeg || 0;
      else if (Number.isFinite(bridge?.frozenWeaponAngleDeg)) angleDeg = bridge.frozenWeaponAngleDeg;
    }
    fishingEls.spearSpriteWrap.setAttribute('transform', `translate(${endPoint.x.toFixed(2)} ${endPoint.y.toFixed(2)}) rotate(${angleDeg.toFixed(2)})`);
    fishingEls.spearSpriteWrap.setAttribute('opacity', '1');
  }

  // Ported from the prototype's renderImageFish: positions the deformed/skinned
  // fish silhouette (see renderFishDeformedTexture) at its ring point, rotated to
  // the ring angle and mirrored by localFacingScale for left/right turnarounds.
  function renderFishingImageFish(fm) {
    const pose = getRespawnFishPose(fm);
    if (pose && pose.scale <= 0.01) {
      fishingEls.fishImageRig.setAttribute('opacity', '0');
      return;
    }
    const b = fm.bridge;
    // Once the spear actually lands, the fish rides the retracting tip
    // back toward the player instead of staying pinned to its ring/dive
    // spot — ported from the prototype's spearBridge caughtFish branch.
    const caughtFollow = !pose && b.spearActive && b.caughtFish;
    let renderAngle, fishPt;
    if (caughtFollow) {
      const outerRadius = FISHING_RING.fishRadius + FISHING_RING.outerOffset;
      const anchor = fishingPolarToXY(b.lineA, outerRadius);
      renderAngle = Math.atan2(b.tipY - anchor.y, b.tipX - anchor.x) * 180 / Math.PI;
      fishPt = { x: b.tipX, y: b.tipY };
    } else {
      renderAngle = pose ? pose.angle : fm.fish.renderAngle;
      const renderRadius = pose ? pose.radius : fm.fish.renderRadius;
      fishPt = fishingPolarToXY(renderAngle, renderRadius);
    }
    const renderScale = pose ? pose.scale : 1;
    const deform = renderFishDeformedTexture(fm);
    // Only log on a state change (loaded vs. not), so the debug panel gets one
    // entry per session instead of one per frame at 60fps.
    if (fm._pngLogState !== !!deform) {
      fm._pngLogState = !!deform;
      window.__farmLog?.(
        `fish png render: ${deform ? 'OK (' + deform.w.toFixed(0) + 'x' + deform.h.toFixed(0) + ')' : 'FAILED'} ` +
        `bodyImgLoaded=${!!(fishBodySpriteImage && fishBodySpriteImage.naturalWidth)}`,
        deform ? 'info' : 'warn'
      );
    }
    if (!deform) {
      fishingEls.fishImageRig.setAttribute('opacity', '0');
      return;
    }

    const art = FISHING_BRIDGE_ART;
    const requested = fm.fish.localFacingScale;
    const localFacingScale = Math.abs(requested) < 0.035 ? 0.035 * Math.sign(requested || 1) : requested;
    const scaleX = art.flipX * localFacingScale;

    const w = deform.w * renderScale, h = deform.h * renderScale;
    // Dimmed while diving/escaping (fm.fish.dimmed) — a visible cue that
    // the fish is in the safe zone, on top of it genuinely being
    // geometrically unreachable (see fishingTryTipCatch).
    fishingEls.fishImageRig.setAttribute('opacity', pose || !fm.fish.dimmed ? '1' : '0.55');
    fishingEls.fishImageRig.setAttribute('transform', `translate(${fishPt.x.toFixed(2)} ${fishPt.y.toFixed(2)})`);
    fishingEls.fishImageTransform.setAttribute('transform', `rotate(${renderAngle.toFixed(2)}) scale(${scaleX.toFixed(4)} 1)`);
    fishingEls.fishDeformedImage.setAttribute('href', deform.url);
    fishingEls.fishDeformedImage.setAttribute('x', (-w / 2).toFixed(2));
    fishingEls.fishDeformedImage.setAttribute('y', (-h / 2).toFixed(2));
    fishingEls.fishDeformedImage.setAttribute('width', w.toFixed(2));
    fishingEls.fishDeformedImage.setAttribute('height', h.toFixed(2));
  }

  // Floats the ring over the live 3D scene at the river tile's projected screen
  // position instead of centering it in a modal — same camera-angle-tracking
  // intent as the prototype's backdrop demo (cube player + river prism).
  function updateFishingRingScreenPosition(fm) {
    if (!fishingEls || !fm.anchorWorld) return;
    const proj = deps.worldToOverlay(fm.anchorWorld.x, fm.anchorWorld.y, fm.anchorWorld.z);
    if (!proj.visible) return;
    const halfRing = 160; // matches the ring-wrap's max 320px size
    const rect = deps.getThreeRect();
    const left = deps.clamp(proj.x, halfRing, Math.max(halfRing, rect.width - halfRing));
    const top = deps.clamp(proj.y, halfRing, Math.max(halfRing, rect.height - halfRing));
    fishingEls.ringWrap.style.left = (rect.left + left) + 'px';
    fishingEls.ringWrap.style.top = (rect.top + top) + 'px';
  }

  function renderFishingOverlay() {
    const fm = fishingMinigame;
    if (!fm) return;

    // Keeps the fish_primary/fish_cancel arc buttons in sync with phase
    // (computeActionButtons' fishingMinigame branch returns nothing
    // before 'bite', the button pair from 'bite' onward) — cheap no-op
    // via refreshActionBar's own key-diff whenever the phase hasn't
    // actually changed since the last call, so calling this every frame
    // here is fine.
    deps.refreshActionBar();

    // "Ready Harpoon"/"Throw Harpoon" is now primarily an arc button
    // (see computeActionButtons' fishingMinigame branch) — natural
    // thumb reach on touch, unlike this bottom-center spot. This prompt
    // stays up alongside it purely as an info display (status text/
    // panic bar, and the actual key/button label on desktop/
    // controller), but keeps its own onPress/onCancel too as a
    // redundant secondary tap target — harmless, and convenient for a
    // desktop mouse user who'd rather click here than hunt for the arc.
    if (fm.phase === 'bite' || fm.phase === 'active') {
      const notYetMarked = fm.phase === 'bite' || fm.bridge.markerA == null;
      deps.showActionPrompt({
        actionId: 'interact',
        touchIcon: deps.attackActionIconHTML('harpoon', 'fish', '🎣'),
        verb: notYetMarked ? 'Ready Harpoon' : 'Throw Harpoon',
        onPress: fishingPrimaryAction,
        cancelText: 'Give up',
        onCancel: closeFishingMinigame,
        statusText: fm.phase === 'active' ? fm.message : '',
        statusType: fm.phase === 'active' ? fm.messageType : '',
        panicPercent: fm.phase === 'active' ? fm.panic : null,
      });
    }

    if (fm.phase !== 'active') return;

    if (!fishingEls) buildFishingRingDom();
    updateFishingRingScreenPosition(fm);

    const R = FISHING_RING;
    const outerRadius = R.fishRadius + R.outerOffset;
    const half = R.segmentSize / 2;

    fishingEls.segArc.setAttribute('d', describeFishingArc(outerRadius, fm.bridge.angle - half, fm.bridge.angle + half));

    if (fm.bridge.markerA != null) {
      const p = fishingPolarToXY(fm.bridge.markerA, outerRadius);
      fishingEls.markerA.setAttribute('cx', p.x.toFixed(1));
      fishingEls.markerA.setAttribute('cy', p.y.toFixed(1));
      fishingEls.markerA.setAttribute('opacity', '1');
    } else {
      fishingEls.markerA.setAttribute('opacity', '0');
    }
    if (fm.bridge.markerB != null) {
      const p = fishingPolarToXY(fm.bridge.markerB, outerRadius);
      fishingEls.markerB.setAttribute('cx', p.x.toFixed(1));
      fishingEls.markerB.setAttribute('cy', p.y.toFixed(1));
      fishingEls.markerB.setAttribute('opacity', '1');
    } else {
      fishingEls.markerB.setAttribute('opacity', '0');
    }

    if (fm.bridge.spearActive && fm.bridge.lineA != null) {
      const spearA = fishingPolarToXY(fm.bridge.lineA, outerRadius);
      renderFishingSpearSprite(spearA, { x: fm.bridge.tipX, y: fm.bridge.tipY });
    } else {
      fishingEls.spearRope.setAttribute('opacity', '0');
      fishingEls.spearSpriteWrap.setAttribute('opacity', '0');
    }

    renderFishingImageFish(fm);
  }

  function describeFishingArc(radius, startDeg, endDeg) {
    const start = fishingPolarToXY(startDeg, radius);
    const end = fishingPolarToXY(endDeg, radius);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  window.Fishing = {
    init,
    beginCast: beginFishingCast,
    close: closeFishingMinigame,
    primaryAction: fishingPrimaryAction,
    refreshCatchRewards,
    update: updateFishingMinigame,
    updateFx: updateFishingFxParticles,
    // Bucket-by-hour helper, also read by _lootShopWorldState/
    // window.DialogueContent's own loot/shop/dialogue condition gating
    // (their `timesOfDay` condition axis) — not fishing-specific despite
    // the name, kept here since this is where it originally lived.
    timeOfDay: fishingTimeOfDay,
    projectileVisuals: FISHING_PROJECTILE_VISUALS,
    get state() { return fishingMinigame; },
    get cameraDebug() { return fishingCameraDebug; },
    get throwAnimationDebug() { return fishingThrowDebug; },
    get hitboxDebug() { return fishingMinigame?.bridge?.hitboxDebug || null; },
  };
})();
