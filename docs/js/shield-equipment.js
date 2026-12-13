// Canonical equipment-role policy for shields and parrying weapons.
// Kept independent of rendering, save I/O and combat dispatch.
(function (root) {
  'use strict';
  const SLOT = 'shield'; // Character equipment slot; never a selectable primary tool.
  const ANIMATION = Object.freeze({ PARRY: 'parry', HAND: 'hand' }); // Two independent presentation styles.
  const ROUND_SHIELD = Object.freeze({ animation: ANIMATION.HAND, defense: 0.25, offense: 0.15 });
  const DAGGER = Object.freeze({ animation: ANIMATION.PARRY, defense: 0.10, offense: 0.05 });
  const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;

  function profileFor(def) {
    const profile = def?.shieldProfile; // The authored item, not its name or sprite, determines shield eligibility.
    if (!def?.slots?.includes(SLOT) || !profile ||
        (profile.animation !== ANIMATION.PARRY && profile.animation !== ANIMATION.HAND) ||
        fraction(profile.defense) === null || fraction(profile.offense) === null) return null;
    return profile;
  }

  function resolve(slots, definitionFor, canPair) {
    const mainKey = slots?.weapon;
    const key = slots?.[SLOT];
    if (!mainKey || !key || !canPair?.(mainKey)) return null;
    const profile = profileFor(definitionFor?.(key));
    return profile ? { key, mainKey, profile } : null;
  }

  function equipped(deps = root.Combat?.deps) {
    return resolve(deps?.equipmentSlots, key => deps?.getWeaponDefinition?.(key) || deps?.TOOL_ITEM_DEFS?.[key],
      key => root.HobunjiHandToolGrips?.isDualWieldWeapon?.(key) === true);
  }

  function active(deps = root.Combat?.deps) {
    if (deps?.getActiveTool?.() !== 'weapon' || deps?.getHeldMode?.() !== 'tool') return null;
    if (root.Mounts?.rideState === 'mounted' || root.Mounts?.rideState === 'climbLeap') return null;
    return equipped(deps);
  }

  let previewKey = ''; // Editor selection is not persisted as player equipment.
  function setPreview(key) { previewKey = key === 'roundshield' || key === 'dagger' ? key : ''; }
  function getPreview() { return previewKey; }
  function presentation() {
    const editor=root.HobunjiAttackEditorToolContext;
    if(!editor)return active();
    const mainKey=editor.toolKey,grips=root.HobunjiHandToolGrips;
    if(!previewKey||grips?.currentGripContext?.()!=='melee'||!grips?.isDualWieldWeapon?.(mainKey))return null;
    return {key:previewKey,mainKey,profile:previewKey==='roundshield'?ROUND_SHIELD:DAGGER,preview:true};
  }
  function independentGuard(state) {
    return !!state&&(state.profile.animation===ANIMATION.HAND||root.HobunjiHandToolGrips?.offhandAttachmentForTool?.(state.key)?.independentGuard===true);
  }
  function incomingMultiplier(state = active()) { return state ? 1 - state.profile.defense : 1; }
  function outgoingMultiplier(state = active()) { return state ? 1 - state.profile.offense : 1; }
  function debugSnapshot() {
    const state = active();
    return { assigned: root.Combat?.deps?.equipmentSlots?.[SLOT] || null, active: state?.key || null,
      main: state?.mainKey || null, animation: state?.profile.animation || null,
      incomingMultiplier: incomingMultiplier(state), outgoingMultiplier: outgoingMultiplier(state),
      visual: root.HobunjiShieldVisuals?.debugSnapshot?.() || null,
      latestChange: 'Shield role uses independent offhand art and Held 2 ownership.' };
  }
  const api = Object.freeze({ SLOT, ANIMATION, ROUND_SHIELD, DAGGER, profileFor, resolve, equipped, active,
    presentation, setPreview, getPreview, independentGuard, incomingMultiplier, outgoingMultiplier, debugSnapshot });
  root.HobunjiShieldEquipment = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
