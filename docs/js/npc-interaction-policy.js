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

  // Shared desktop/controller target eligibility. Explicit story-driven
  // dialogue can still open directly; ordinary reticle actions cannot.
  function unavailableReason(walker) {
    if (!walker || walker.rec?.dead || walker.rec?.deceased || walker.root?.visible === false || walker.combatTutorialSuspended) return 'unavailable';
    if (walker._bedLieActive || walker._animalSleepRequested) return 'asleep';
    if (window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(walker.rec?.id)) return 'unconscious';
    if (window.NpcConversations?.isBusy?.(walker)) return 'talking to someone';
    if (window.FamilyBabyBurdens?.isProxyActive?.(walker.rec?.id)) return 'being carried';
    return window.BoneyShinjimiWilderness?.talkBlockReason?.(walker) || ''; // Encounter-owned gate: the hermit only talks indoors.
  }
  function activityLabel(walker) {
    const reason=unavailableReason(walker);
    if (reason) return reason;
    return String(walker.currentScheduleTarget?.activity || '').trim();
  }
  window.NpcInteractionPolicy = Object.freeze({ isPassiveGreatFey, unavailableReason, activityLabel });
})();
