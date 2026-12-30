// Shared interaction exclusions for the four authored Great Fey. Quest dialogue,
// scripted turn-ins, and ordinary Talk are intentionally not covered.
(() => {
  'use strict';
  if (window.NpcInteractionPolicy) return;

  const PASSIVE_GREAT_FEY_IDS = new Set([
    'banubu', 'hiki_hiki', 'mother_rahayobi', 'nohuknuk',
    'hiki-hiki', 'hikihiki', 'old_man_nohuknuk',
  ]); // Used by gifting, ambient dialogue, social reactions, and animal recognition to skip the same speakers.

  function isPassiveGreatFey(recOrId) {
    const id = typeof recOrId === 'string' ? recOrId : recOrId?.id; // Accepts authored records or the ID supplied by a reaction/gesture event.
    return PASSIVE_GREAT_FEY_IDS.has(String(id || '').toLowerCase());
  }

  // Sleep is an activity, not an interaction ban. Explicit Talk must reach
  // authored wake-up dialogue (including sleeping Great Fey).
  function isSleeping(walker) { return !!(walker?._bedLieActive || walker?._animalSleepRequested); }

  // Shared desktop/controller target eligibility; unconscious and otherwise
  // unavailable actors still cannot be selected.
  function unavailableReason(walker) {
    if (!walker || walker.rec?.dead || walker.rec?.deceased || walker.root?.visible === false || walker.combatTutorialSuspended) return 'unavailable';
    if (window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(walker.rec?.id)) return 'unconscious';
    if (window.NpcConversations?.isBusy?.(walker)) return 'talking to someone';
    if (window.FamilyBabyBurdens?.isProxyActive?.(walker.rec?.id)) return 'being carried';
    return window.BoneyShinjimiWilderness?.talkBlockReason?.(walker) || ''; // Encounter-owned gate: the hermit only talks indoors.
  }
  function activityLabel(walker) {
    const reason=unavailableReason(walker);
    if (reason) return reason;
    if (isSleeping(walker)) return 'asleep';
    return String(walker.currentScheduleTarget?.activity || '').trim();
  }
  window.NpcInteractionPolicy = Object.freeze({ isPassiveGreatFey, isSleeping, unavailableReason, activityLabel });
})();
