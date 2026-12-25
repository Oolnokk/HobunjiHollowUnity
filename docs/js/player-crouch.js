// Crouch: a toggle that ducks a character behind low cover. Off unless switched on
// under Settings > Dev Tools (Dev Mode); while off, its input and button do nothing.
//
// - `actor.crouchLevel` (0 standing .. 1 crouched) is the one piece of shared
//   state. RangedWeapons.actorHitbox lowers the real body volume by it, so
//   shots, melee and enemy sight all miss what the wall hides.
// - Attacking, throwing or aiming rises for the action and ducks back after it.
// - Jumping, dodging, riding, sitting, falling and the like stand up for good.
// - The pose (folded knees, planted soles, bowed back) is drawn by
//   js/weapon-stance-drop-runtime.js from poseLevel().
(() => {
  'use strict';
  const TUNING = Object.freeze({
    speedMul: 0.5,
    lowerS: 0.16, riseS: 0.1,
    actHoldS: 0.3, // Stays up this long after an action, so a volley does not bob.
    legFraction: 0.92, leanDeg: 32, // How far the knees fold and the back bows.
    coverShare: 0.92, // Cover height as a share of the standing body centre: a level shot just clears it.
    headroom: 0.03, // World units a crouched head stays under that cover.
  });

  const STORAGE_KEY = 'hobunjiCrouchEnabled';
  let enabled = false;
  try { enabled = window.localStorage?.getItem(STORAGE_KEY) === '1'; } catch (_) {}

  let deps = null, wanted = false, actHoldS = 0;

  function init(injected) { deps = injected; deps.onEnabledChange?.(enabled); }
  const actor = () => deps?.getPlayer?.() || null;

  function setWanted(on) {
    if (wanted === on) return;
    wanted = on; actHoldS = 0;
    deps?.onChange?.(on);
  }
  function setEnabled(on) {
    enabled = !!on;
    try { window.localStorage?.setItem(STORAGE_KEY, enabled ? '1' : '0'); } catch (_) {}
    if (!enabled) setWanted(false);
    deps?.onEnabledChange?.(enabled);
  }
  function toggle() {
    if (!enabled) return false;
    if (!wanted && deps?.canCrouch?.() !== true) return false;
    setWanted(!wanted);
    return true;
  }

  function update(dt) {
    const a = actor();
    if (!a) return;
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
    if (wanted && deps.canCrouch?.() !== true) setWanted(false);
    if (wanted && deps.isActing?.() === true) actHoldS = TUNING.actHoldS;
    else actHoldS = Math.max(0, actHoldS - step);
    const target = wanted && !(actHoldS > 0) ? 1 : 0, level = levelOf(a);
    if (level === target) return;
    a.crouchLevel = target ? Math.min(1, level + step / TUNING.lowerS) : Math.max(0, level - step / TUNING.riseS);
  }

  const levelOf = a => Math.max(0, Math.min(1, Number(a?.crouchLevel) || 0));
  const smooth = t => t * t * (3 - 2 * t);
  const poseLevel = () => smooth(levelOf(actor()));
  const speedMultiplier = () => wanted ? TUNING.speedMul : 1;

  // Height above the feet of low cover this body ducks behind, and stands to fire over.
  const coverHeightFor = centerAboveFeet => centerAboveFeet * TUNING.coverShare;
  // How far the top of a standing body `height` tall comes down at this level.
  function bodyDrop(a, centerAboveFeet, height) {
    const level = levelOf(a);
    return level ? smooth(level) * Math.max(0, centerAboveFeet + height / 2 - coverHeightFor(centerAboveFeet) + TUNING.headroom) : 0;
  }

  window.PlayerCrouch = Object.freeze({
    TUNING, init, setEnabled, isEnabled: () => enabled, toggle, update, stand: () => setWanted(false),
    isCrouched: () => wanted, poseLevel, speedMultiplier, bodyDrop,
    debugSnapshot: () => ({ enabled, wanted, level: levelOf(actor()), actHoldS, canCrouch: deps?.canCrouch?.() === true, acting: deps?.isActing?.() === true }),
  });
})();
