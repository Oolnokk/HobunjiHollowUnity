(() => {
  'use strict';

  window.RangedHudReticle?.dispose?.();

  const RETICLE_URL = 'assets/hud/hud_reticle.png';
  const RETICLE_SCALE = 0.5;
  const RETICLE_OPACITY = 0.5;
  const RETICLE_WIDTH_PX = 75 * RETICLE_SCALE;
  const RETICLE_HEIGHT_PX = 71 * RETICLE_SCALE;
  const SCHEDULER_ID = 'ranged-hud-reticle'; // Used for shared frame ownership, disposal, tests, and Pixel Probe diagnostics.
  // brightness(0) first flattens the source art to solid black regardless of
  // its original colors, then each recipe recolors that black silhouette —
  // the white recipe is the reticle's original look, the red recipe is a
  // standard black-to-red CSS filter chain used only while a shot would hit.
  const FILTER_WHITE = 'brightness(0) invert(1)';
  const FILTER_RED = 'brightness(0) saturate(100%) invert(21%) sepia(89%) saturate(6510%) hue-rotate(357deg) brightness(94%) contrast(119%)';
  const FILTER_ORANGE = 'brightness(0) saturate(100%) invert(63%) sepia(87%) saturate(1351%) hue-rotate(348deg) brightness(104%) contrast(104%)';

  let reticleEl = null;
  let lastVisible = false;
  let lastWouldHit = false;
  let lastWouldHitShattercask = false;

  function equippedRangedKey() {
    return window.RangedWeapons?.equippedRangedKey?.() || null;
  }

  function rangedWeaponDrawn() {
    const itemKey = equippedRangedKey();
    if (!itemKey || window.AdventuringTools?.isHoldingTorch?.()) return false; // Ignore a stale combat-switch indicator while the torch is equipped.

    // Read the same live equipment state as the melee sight; mounted movement,
    // jumps and other early returns can leave the switch button's CSS stale.
    const deps = window.Combat?.deps; // Combat owns the drawn/stowed and selected-tool getters.
    if (typeof deps?.getHeldMode === 'function' && typeof deps?.getActiveTool === 'function') {
      return deps.getHeldMode() === 'tool' && deps.getActiveTool() === 'ranged';
    }

    // Compatibility fallback for initialization before Combat supplies its getters.
    const switchButton = document.getElementById('btnWeaponSwitch');
    const combatWeaponOut = !!switchButton?.classList.contains('active');
    const rangedIsCurrentCombatTool = switchButton?.getAttribute('aria-label') === 'Switch to melee weapon';
    return combatWeaponOut && rangedIsCurrentCombatTool;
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
    if (reticleEl?.isConnected) return reticleEl;

    const host = document.getElementById('canvasWrap');
    if (!host) return null;

    document.getElementById('rangedHudReticle')?.remove();

    const image = document.createElement('img');
    image.id = 'rangedHudReticle';
    image.src = RETICLE_URL;
    image.alt = '';
    image.setAttribute('aria-hidden', 'true');
    Object.assign(image.style, {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${RETICLE_WIDTH_PX}px`,
      height: `${RETICLE_HEIGHT_PX}px`,
      transform: 'translate(-50%, -50%)',
      objectFit: 'contain',
      pointerEvents: 'none',
      userSelect: 'none',
      WebkitUserDrag: 'none',
      zIndex: '10',
      display: 'none',
      opacity: String(RETICLE_OPACITY),
      filter: FILTER_WHITE,
    });
    image.addEventListener('error', () => console.error(`Ranged HUD reticle failed to load: ${RETICLE_URL}`));

    host.appendChild(image);
    reticleEl = image;
    // The new image starts white: reset the cached filter state so a retained
    // hostile/cask hit reapplies its color on this very refresh.
    lastWouldHit = false;
    lastWouldHitShattercask = false;
    return image;
  }

  function refresh() {
    const image = ensureReticle();
    if (!image) return false;

    const torchAiming = window.AdventuringTools?.isThrowAiming?.() === true; // Only the held windup owns the torch's HUD sight.
    const visible = (torchAiming || rangedWeaponDrawn()) && !gameplayReticleSuppressed();
    const display = visible ? 'block' : 'none'; // Compare the live node so replacement roots retain the original refresh behavior.
    if (image.style.display !== display) image.style.display = display;
    const wouldHit = visible && !!window.RangedWeapons?.wouldHitHostile?.();
    const wouldHitShattercask = visible && !wouldHit && !!window.RangedWeapons?.wouldHitShattercask?.();
    if (wouldHit !== lastWouldHit || wouldHitShattercask !== lastWouldHitShattercask)
      image.style.filter = wouldHit ? FILTER_RED : wouldHitShattercask ? FILTER_ORANGE : FILTER_WHITE;
    lastWouldHit = wouldHit;
    lastWouldHitShattercask = wouldHitShattercask;
    lastVisible = visible;
    return visible;
  }

  function tick() {
    refresh();
  }

  function init() {
    ensureReticle();
    refresh();
    window.RuntimeFrameScheduler.register(SCHEDULER_ID, tick, {
      phase: 'post-game',
      owner: 'RangedHudReticle',
      description: 'Updates ranged reticle visibility and hit coloring.',
    });
  }

  function dispose() {
    window.RuntimeFrameScheduler.unregister(SCHEDULER_ID);
    reticleEl?.remove?.();
    reticleEl = null;
    lastVisible = false;
    lastWouldHit = false;
    lastWouldHitShattercask = false;
  }

  window.RangedHudReticle = {
    refresh,
    dispose,
    diagnostics: () => {
      const deps = window.Combat?.deps; // Read only during explicit mobile diagnostics.
      return {
        heldMode: deps?.getHeldMode?.() ?? null,
        activeTool: deps?.getActiveTool?.() ?? null,
        suppressed: gameplayReticleSuppressed(),
        connected: !!reticleEl?.isConnected,
        assetComplete: reticleEl?.complete ?? null,
        assetWidth: reticleEl?.naturalWidth ?? null,
        display: reticleEl && typeof getComputedStyle === 'function' ? getComputedStyle(reticleEl).display : reticleEl?.style?.display ?? null,
      };
    },
    snapshot: () => ({
      asset: RETICLE_URL,
      equippedRanged: equippedRangedKey(),
      drawn: rangedWeaponDrawn(),
      torchAiming: window.AdventuringTools?.isThrowAiming?.() === true,
      visible: lastVisible,
      wouldHit: lastWouldHit,
      wouldHitShattercask: lastWouldHitShattercask,
      screenSpace: true,
      scaleFactor: RETICLE_SCALE,
      opacity: RETICLE_OPACITY,
      sizePx: [RETICLE_WIDTH_PX, RETICLE_HEIGHT_PX],
      centeredOn: '#canvasWrap',
      latestChange: 'Ranged sight follows live equipment and restores hit color after HUD recreation.',
    }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
