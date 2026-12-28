(() => {
  'use strict';

  window.RangedHudReticle?.dispose?.();

  const RETICLE_URL = 'assets/hud/hud_reticle.png';
  const RETICLE_SCALE = 0.5;
  const RETICLE_OPACITY = 0.5;
  // Utility tools share the existing HUD element and camera center. A hollow
  // ring leaves small basin openings visible; the dark rim reads on snow.
  const UTILITY_RETICLE_URL = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="75" height="71" viewBox="0 0 75 71"><circle cx="37.5" cy="35.5" r="15" fill="none" stroke="#222" stroke-width="6"/><circle cx="37.5" cy="35.5" r="15" fill="none" stroke="white" stroke-width="3"/></svg>'); // Used only for the non-combat sight.
  const UTILITY_RETICLE_OPACITY = 0.8; // Keeps the small ring readable without obscuring the target.
  const UTILITY_SLOTS = new Set(['shovel', 'hoe', 'axe', 'pick', 'harpoon', 'machete']); // Existing non-combat tool roles, not weapon shape names.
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
  let lastUtilityVisible = false; // Tracks the displayed art so equipment changes are the only source/style writes.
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

  function utilityToolDrawn() {
    // Jug's own predicate validates the actual selected adventuring item.
    if (window.AdventuringJug?.held?.() === true) return true;
    const deps = window.Combat?.deps; // Same live equipment authority as the weapon sights.
    if (deps?.getHeldMode?.() !== 'tool') return false;
    const slot = deps.getActiveTool?.(); // Live role, not the weapon's underlying shape.
    // EquipmentPanel exposes its live equipmentSlots map on Combat.deps at init.
    // An empty or archived assignment cannot own a tool sight.
    return UTILITY_SLOTS.has(slot) && !!deps.equipmentSlots?.[slot];
  }

  function gameplayReticleSuppressed(allowSeated = false) {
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
      || (!allowSeated && !!sitInteraction && sitInteraction.phase !== 'out');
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
    image.addEventListener('error', () => console.error(`HUD reticle failed to load: ${lastUtilityVisible ? 'utility circle' : RETICLE_URL}`));

    host.appendChild(image);
    reticleEl = image;
    // The new image starts white: reset the cached filter state so a retained
    // hostile/cask hit reapplies its color on this very refresh.
    lastWouldHit = false;
    lastWouldHitShattercask = false;
    lastUtilityVisible = false;
    return image;
  }

  function refresh() {
    const image = ensureReticle();
    if (!image) return false;

    const torchAiming = window.AdventuringTools?.isThrowAiming?.() === true; // Only the held windup owns the torch's HUD sight.
    const seated = window.__hobunjiFurnitureDebug?.sitInteraction?.phase === 'active'; // Seated bowl interaction uses the neutral sight, never combat prediction.
    const mealAiming = seated && window.FamilyMeals?.hasUneatenBowl?.() === true;
    const combatAiming = !seated && (torchAiming || rangedWeaponDrawn());
    const utilityAiming = mealAiming || (!seated && !combatAiming && utilityToolDrawn() && !window.FarmworkUI?.isPlanning?.());
    const suppressed = (combatAiming || utilityAiming) && gameplayReticleSuppressed(mealAiming); // Evaluate suppression only once.
    const visible = combatAiming && !suppressed; // Only combat aim may query hit prediction.
    const utilityVisible = utilityAiming && !suppressed; // Neutral center cue, not a replacement for farm tile targeting.
    if (utilityVisible !== lastUtilityVisible) {
      image.src = utilityVisible ? UTILITY_RETICLE_URL : RETICLE_URL;
      image.style.opacity = String(utilityVisible ? UTILITY_RETICLE_OPACITY : RETICLE_OPACITY);
    }
    const display = visible || utilityVisible ? 'block' : 'none'; // Compare the live node so replacement roots retain the original refresh behavior.
    if (image.style.display !== display) image.style.display = display;
    const wouldHit = visible && !!window.RangedWeapons?.wouldHitHostile?.();
    const wouldHitShattercask = visible && !wouldHit && !!window.RangedWeapons?.wouldHitShattercask?.();
    if (utilityVisible !== lastUtilityVisible || wouldHit !== lastWouldHit || wouldHitShattercask !== lastWouldHitShattercask)
      image.style.filter = utilityVisible ? 'none' : wouldHit ? FILTER_RED : wouldHitShattercask ? FILTER_ORANGE : FILTER_WHITE;
    lastWouldHit = wouldHit;
    lastWouldHitShattercask = wouldHitShattercask;
    lastUtilityVisible = utilityVisible;
    lastVisible = visible || utilityVisible;
    return lastVisible;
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
      description: 'Updates ranged and utility reticle visibility and combat hit coloring.',
    });
  }

  function dispose() {
    window.RuntimeFrameScheduler.unregister(SCHEDULER_ID);
    reticleEl?.remove?.();
    reticleEl = null;
    lastVisible = false;
    lastUtilityVisible = false;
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
        utilityVisible: lastUtilityVisible,
        jugHeld: window.AdventuringJug?.held?.() === true,
        suppressed: gameplayReticleSuppressed(),
        connected: !!reticleEl?.isConnected,
        assetComplete: reticleEl?.complete ?? null,
        assetWidth: reticleEl?.naturalWidth ?? null,
        display: reticleEl && typeof getComputedStyle === 'function' ? getComputedStyle(reticleEl).display : reticleEl?.style?.display ?? null,
      };
    },
    snapshot: () => ({
      asset: lastUtilityVisible ? 'inline utility circle' : RETICLE_URL,
      ...(lastUtilityVisible ? { utilityVisible: true } : {}),
      equippedRanged: equippedRangedKey(),
      drawn: rangedWeaponDrawn(),
      torchAiming: window.AdventuringTools?.isThrowAiming?.() === true,
      visible: lastVisible,
      wouldHit: lastWouldHit,
      wouldHitShattercask: lastWouldHitShattercask,
      screenSpace: true,
      scaleFactor: RETICLE_SCALE,
      opacity: lastUtilityVisible ? UTILITY_RETICLE_OPACITY : RETICLE_OPACITY,
      sizePx: [RETICLE_WIDTH_PX, RETICLE_HEIGHT_PX],
      centeredOn: '#canvasWrap',
      latestChange: 'A seated player with their uneaten household meal gets the neutral center sight; combat prediction remains separate.',
    }),
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
