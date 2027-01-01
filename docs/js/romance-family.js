// Children after marriage (builds on js/romance-system.js's spouse state).
//
// 3 months after the wedding (and then on a recurring six-month birth cadence):
//   • you male + spouse female, biologically compatible species → spouse announces a pregnancy
//     (Kenkari: an egg, and the spouse stays in bed with it until it hatches)
//   • you female + spouse male, biologically compatible species → you feel sick, bloated, and
//     throw up (Kenkari: you lay an egg, and your spouse stays in bed with it)
//   • any other pairing → Hunundi's letter is queued (see the dream below)
// The first time you sleep in your farmhouse bed 4 months after the wedding:
//   • an egg hatches / a baby is born — case 1 babies mix both parents'
//     colors, case 2 babies take colors near their same-gender parent
//   • otherwise you dream of your child (species, gender and colors), and
//     on waking Father Hunundi is outside with an orphan from a bandit raid
// Every newborn is named, sleeps a month in a baby basket in the house, then
// toddles (Toddling Footing eases 99 → 0 over 5 months, no visible bars),
// as a toddler works slowly on the farm or a squeezer, then walks normally,
// visits town, greets you, and develops their single shared usefulness level.
(() => {
  'use strict';
  if (window.RomanceFamily) return;

  const FRAME_ID = 'romance-family-toddlers'; // RuntimeFrameScheduler id for toddler wobble presentation (enabled only while a toddler is visible).
  let R = null; // RomanceSystem API
  let H = null; // RomanceSystem.helpers
  let fam = defaultFamily();
  const spawning = new Set(); // child ids whose walker build is in flight
  let childSpawnRevision = 0; // Invalidates asynchronous rig builds when the selected world/character is restored.
  const vatWorkerPoses = new Map(); // Active vat ID → live child pose; never serialized.
  let lastRawDay = null;
  let inactiveDayRetry = null; // Failed detached metadata writes retry on the next represented hour.
  let inactiveInitialPending = true; // First represented edge also repairs a previously interrupted nursery after switching.
  let inactiveNurseryDirty = false; // A physical nursery reconciliation needs a successful layout checkpoint.
  let inactiveLifecycleDebug = null; // Mobile-readable result of the latest inactive household morning.
  let checkedLegacyPlan = null; // Inspect a restored adoption plan once, not every lifecycle tick.
  let lastMailAttemptDay = null; // Retry a failed mail enqueue at most once per game day.
  let announceTimers = [];
  let doorstepRegistered = false;
  let frameRegistered = false;
  let uiOverlay = null;
  let lastDreamCompletionId = 0; // Highest passage completion already considered: one passage can open a dream or a birth at most once.
  let pendingBabyPromptScheduled = false; // Prevents the lifecycle tick from racing an already queued birth/naming overlay.
  let registeredSocialGraph = null; // Previously linked social graph, used to detect world changes.
  const DEFAULT_CHILD_FRIENDS = Object.freeze(['gantami_ginju']); // Stable fallback for the family friendship graph.
  let registeredChildIds = []; // Active roster identity, compared without allocating in the lifecycle tick.
  let registeredChildParents = []; // Parent changes must invalidate kinship even if the child IDs stay the same.
  const EMPTY_HOUSEHOLDS = Object.freeze([]); // Stable fallback when residency is unavailable (e.g. preview).
  let registeredOtherHouseholds = null; // FarmAccess replaces its cached roster after detached changes.
  let registeredFriendIds = []; // Last linked friend IDs; also detects in-place authoring changes.

  function defaultFamily() {
    return { pregnancy: null, children: [], pendingAdoption: null, pendingBaby: null, adoptionMailOutbox: [], spouseUsefulness: null, farmChores: { livestock: '', processing: {} } };
  }
  const cfg = () => H?.cfg?.()?.family || {};
  const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const deps = () => H?.deps?.() || {};
  const basketDays = () => num(cfg().basketDays, 28);
  const toddlingDays = () => num(cfg().toddlingDays, 140);
  const usefulnessCfg = () => cfg().usefulness || {}; // Shared family-work tuning, used for levels, XP and product stars.
  const workActions = () => usefulnessCfg().jobXp || {};
  function workProfileFor(workerId, family = fam, spouse = R?.getSpouse?.(), day = undefined) {
    if (spouse?.npcId === workerId) {
      if (family.spouseUsefulness?.npcId !== workerId) family.spouseUsefulness = { npcId: workerId, level: Math.max(1, num(usefulnessCfg().adultStartLevel, 2)), xp: 0 }; // One saved stat per spouse.
      if (!(num(family.spouseUsefulness.level, 0) >= 1)) family.spouseUsefulness.level = Math.max(1, num(usefulnessCfg().adultStartLevel, 2)); // Repair malformed/legacy ranks before awarding work XP.
      if (!(num(family.spouseUsefulness.xp, -1) >= 0)) family.spouseUsefulness.xp = 0;
      return { record: family.spouseUsefulness, stage: 'adult', multiplier: num(usefulnessCfg().intelligenceXpMultiplier?.adult, 1) };
    }
    const child = (Array.isArray(family.children) ? family.children : []).find(entry => entry?.id === workerId);
    if (!child) return null;
    const phase = phaseOf(child, day);
    if (phase === 'basket') return null;
    if (!(num(child.usefulnessLevel, 0) >= 1)) child.usefulnessLevel = Math.max(1, num(usefulnessCfg().youngStartLevel, 1));
    if (!(num(child.usefulnessXp, -1) >= 0)) child.usefulnessXp = 0;
    return { record: child, stage: phase, multiplier: num(usefulnessCfg().intelligenceXpMultiplier?.[phase], phase === 'toddler' ? 0.25 : 0.5) };
  }
  function usefulnessInfo(workerId, profile = workProfileFor(workerId)) {
    if (!profile) return null;
    const { record, stage, multiplier } = profile;
    const level = num(stage === 'adult' ? record.level : record.usefulnessLevel, stage === 'adult' ? 2 : 1);
    const xp = num(stage === 'adult' ? record.xp : record.usefulnessXp, 0);
    return { level, xp, nextLevelXp: Math.max(1, num(usefulnessCfg().xpPerLevelFactor, 40)) * level * level, stage, intelligenceMultiplier: multiplier };
  }
  // Meal staging uses the same authored maturity and usefulness defaults without swapping the active family.
  function savedMealEaters(romance, day) {
    if (!romance?.spouse?.npcId || !Number.isFinite(day)) return [];
    const saved = romance.family || {}; // Missing legacy family data still permits the spouse to eat.
    const family = { spouseUsefulness: { ...saved.spouseUsefulness }, children: Array.isArray(saved.children) ? saved.children.filter(Boolean).map(child => ({ ...child })) : [] }; // Profile defaults must not mutate the source before a meal commits.
    const ids = new Set([romance.spouse.npcId, ...(Array.isArray(family.children) ? family.children.filter(child => child?.id && phaseOf(child, day) !== 'basket').map(child => child.id) : [])]);
    return [...ids].map(id => ({ id, level: usefulnessInfo(id, workProfileFor(id, family, romance.spouse, day))?.level || 1 }));
  }
  // One saved usefulness XP pool; infants accumulate experience but cannot perform jobs.
  const BABY_OBSERVATION_XP_RATE = 0.01; // Share of actual player skill XP while back-stowed.
  let unsubscribeObservationXp = null; // One subscription across family reinitialization.
  let lastUsefulnessPopup = null; // Latest attempted award, exposed through the existing family mobile diagnostics.
  const CARRY_RAPPORT_MINUTES = 9; // Naturally elapsed game minutes between carry rapport awards, in either slot.
  const CARRY_RAPPORT_POINTS = 5; // Twenty awards fill the 100-point daily bar in three game hours.
  const MAX_CARRY_CLOCK_STEP = 5; // Reject clock skips and long suspended ticks rather than granting unobserved care.
  const carryRapport = new Map(); // At most two live child sessions; transient and independent of the arms/back pose.
  let lastCarryMinute = null; // Shared clock sample for both slots.
  let lastCarryRapportGain = null; // Mobile family diagnostics: most recent successful passive award.

  function resetCarryRapport() {
    carryRapport.clear();
    lastCarryMinute = null;
  }
  function resetCarryRapportFor(id) {
    carryRapport.delete(id); // Pickup/drop/throw boundaries invalidate just this child, never the other carry slot.
  }
  function carryChildId(info) {
    return info?.kind === 'familyBaby' && typeof info.id === 'string' && info.id.startsWith('family_baby_')
      ? info.id.slice('family_baby_'.length) : null;
  }
  function accrueCarryRapport(id, elapsed, rapport) {
    if (!id) return false;
    let session = carryRapport.get(id);
    if (!session) {
      const child = fam.children.find(c => c.id === id);
      if (!child || phaseOf(child) === 'child') return false;
      carryRapport.set(id, { child, minutes: 0 }); // Pickup establishes a baseline; no retroactive award.
      return false;
    }
    session.minutes += elapsed;
    if (session.minutes + 1e-8 < CARRY_RAPPORT_MINUTES) return false;
    if (phaseOf(session.child) === 'child') { carryRapport.delete(id); return false; }
    const intervals = Math.floor((session.minutes + 1e-8) / CARRY_RAPPORT_MINUTES); // Avoid a late tick due solely to floating-point clock rounding.
    session.minutes = Math.max(0, session.minutes - intervals * CARRY_RAPPORT_MINUTES);
    const applied = Number(rapport.adjust(id, intervals * CARRY_RAPPORT_POINTS, 'carry_family_child')) || 0;
    if (applied <= 0) return false; // Central relationship authority clamps the daily cap; no extra save at cap.
    lastCarryRapportGain = { id, amount: applied };
    return true;
  }
  function tickCarryRapport() {
    const burdens = window.Shattercasks;
    const rapport = window.NpcRapport;
    if (!fam.children.length || !rapport?.adjust || !rapport?.absoluteGameMinute || window.CalendarSystem?.isInitialized?.() === false || window.CalendarSystem?.isTimePassageActive?.()) {
      if (carryRapport.size || lastCarryMinute !== null) resetCarryRapport();
      return;
    }
    const arms = carryChildId(burdens?.heldBurdenInfo?.());
    const back = carryChildId(burdens?.backCarriedInfo?.());
    if (!arms && !back) {
      if (carryRapport.size || lastCarryMinute !== null) resetCarryRapport();
      return; // No clock, relationship lookup or allocation while not carrying a child.
    }
    const minute = Number(rapport.absoluteGameMinute());
    if (!Number.isFinite(minute)) { resetCarryRapport(); return; }
    const step = lastCarryMinute === null ? 0 : minute - lastCarryMinute;
    lastCarryMinute = minute;
    const elapsed = step > 0 && step <= MAX_CARRY_CLOCK_STEP ? step : 0;
    for (const id of carryRapport.keys()) if (id !== arms && id !== back) carryRapport.delete(id);
    const armsGained = accrueCarryRapport(arms, elapsed, rapport);
    const backGained = back !== arms && accrueCarryRapport(back, elapsed, rapport);
    if (armsGained || backGained) {
      const save = deps().scheduleMemberSave;
      if (save) save(); else H.persist(); // Coalesce both children into the existing member save queue.
    }
  }
  function presentUsefulnessGain(id, gain) {
    if (!(gain > 0)) return;
    const walker = H?.findWalker?.(id);
    const carried = window.FamilyBabyAmbientVoice?.anchorFor?.(id); // Use the real visible arms/back proxy rather than its hidden walker.
    const root = carried?.group || walker?.root;
    const shown = window.WorldPopupText?.showFamilyUsefulness?.(root, gain) === true;
    lastUsefulnessPopup = { id, gain, shown };
    window.FarmPanel?.refreshVisibleFamilyProgress?.(); // Event-driven only; no frame loop or closed-menu rendering.
  }
  function awardObservationXp(event) {
    if (!H?.rawDay) return; // Progression can fire before the family system has initialized.
    const gain = Number(event?.amount) * BABY_OBSERVATION_XP_RATE;
    if (!Number.isFinite(gain) || gain <= 0) return;
    const id = window.Shattercasks?.backCarriedInfo?.()?.id;
    if (!id) return;
    const child = fam.children.find(c => id === 'family_baby_' + c.id && phaseOf(c) !== 'child');
    if (!child) return;
    const maxLevel = Math.max(1, Math.floor(num(usefulnessCfg().maxLevel, 5)));
    child.usefulnessLevel = clamp(Math.floor(num(child.usefulnessLevel, 1)), 1, maxLevel);
    if (child.usefulnessLevel >= maxLevel) return; // Maxed babies need no repeated saves.
    const previousLevel = child.usefulnessLevel, previousXp = Math.max(0, num(child.usefulnessXp, 0));
    child.usefulnessXp = previousXp + gain;
    while (child.usefulnessLevel < maxLevel) {
      const threshold = Math.max(1, num(usefulnessCfg().xpPerLevelFactor, 40)) * child.usefulnessLevel ** 2;
      if (child.usefulnessXp < threshold) break;
      child.usefulnessXp -= threshold;
      child.usefulnessLevel++;
      H.toast(`⭐ ${child.name} reached usefulness level ${child.usefulnessLevel}!`, true);
    }
    if (child.usefulnessLevel >= maxLevel) child.usefulnessXp = 0;
    presentUsefulnessGain(child.id, appliedUsefulnessGain(previousLevel, previousXp, child.usefulnessLevel, child.usefulnessXp));
    // Family XP is world-member data, not character skill metadata; coalesce writes with the existing idle-save queue.
    if (deps().scheduleMemberSave) deps().scheduleMemberSave(); else H.persist();
  }
  function appliedUsefulnessGain(beforeLevel, beforeXp, afterLevel, afterXp) {
    let gain = afterXp - beforeXp;
    const factor = Math.max(1, num(usefulnessCfg().xpPerLevelFactor, 40));
    for (let level = beforeLevel; level < afterLevel; level++) gain += factor * level * level;
    return Math.max(0, gain); // Report actual accepted XP, including level-up carryover but excluding overflow at cap.
  }
  function applyWorkXp(profile, action, onLevel = null) {
    if (!profile || !Object.prototype.hasOwnProperty.call(workActions(), action)) return null;
    const { record, stage, multiplier } = profile;
    const levelKey = stage === 'adult' ? 'level' : 'usefulnessLevel';
    const xpKey = stage === 'adult' ? 'xp' : 'usefulnessXp';
    const maxLevel = Math.max(1, Math.floor(num(usefulnessCfg().maxLevel, 5)));
    if (record[levelKey] >= maxLevel) return { gain: 0, capped: true };
    const previousLevel = record[levelKey], previousXp = Math.max(0, num(record[xpKey], 0));
    record[xpKey] = previousXp + Math.max(0, num(workActions()[action], 0)) * Math.max(0, multiplier);
    while (record[levelKey] < maxLevel) {
      const threshold = Math.max(1, num(usefulnessCfg().xpPerLevelFactor, 40)) * record[levelKey] * record[levelKey];
      if (record[xpKey] < threshold) break;
      record[xpKey] -= threshold;
      record[levelKey] += 1;
      onLevel?.(record[levelKey]);
    }
    if (record[levelKey] >= maxLevel) record[xpKey] = 0;
    return { gain: appliedUsefulnessGain(previousLevel, previousXp, record[levelKey], record[xpKey]), capped: false };
  }
  function awardWork(workerId, action) {
    const profile = workProfileFor(workerId);
    const result = applyWorkXp(profile, action, level => H.toast(`⭐ ${profile.stage === 'adult' ? H.npcName(workerId) : profile.record.name} reached usefulness level ${level}!`, true));
    if (!result) return null;
    if (!result.capped) { presentUsefulnessGain(workerId, result.gain); H.persist(); }
    return usefulnessInfo(workerId);
  }
  function awardSavedWork(romance, workerId, action, day) {
    if (!romance?.spouse?.npcId) return null;
    const family = romance.family ||= {}; // This is the detached persisted family, not the live singleton.
    const profile = workProfileFor(workerId, family, romance.spouse, day);
    return applyWorkXp(profile, action);
  }
  // Use the same quality roll regardless of which local character has the worker's household loaded.
  function rollWorkQualityForLevel(level) {
    const rank = Math.max(1, Math.min(5, Math.floor(num(level, 1))));
    if (rank === 1) return 1; // New children genuinely average 1★ instead of being lifted by a lower clamp.
    const roll = window.GameRandom?.random?.() ?? Math.random();
    return clamp(rank + (roll < 0.2 ? -1 : roll >= 0.8 ? 1 : 0), 1, 5);
  }
  function rollWorkQuality(workerId) {
    const info = usefulnessInfo(workerId) || (window.WorkBudget?.isHired?.(workerId) ? { level: window.WorkBudget.HIRED_QUALITY_LEVEL } : null);
    return info ? rollWorkQualityForLevel(info.level) : null;
  }

  // ── Pairing / case resolution ─────────────────────────────────────────
  function biologicalSpeciesId(value) {
    const id = String(value || '').trim().toLowerCase().replace(/[_’']/g, '-'); // Normalize legacy spellings to actual registered newborn asset IDs.
    if (id === 'rakako-an') return 'rakakoan';
    if (id === 'mammakh') return 'mammakhbuur';
    return id || null;
  }
  function isEggLayer(speciesId) { return (cfg().eggLayingSpecies || ['kenkari', 'rakakoan']).includes(biologicalSpeciesId(speciesId)); }
  function compatibleSpecies(a, b) {
    return !!a && !!b && (a === b || (cfg().biologicalSpeciesGroups || []).some(group => group.includes(a) && group.includes(b)));
  }
  function parentsReady(you, them) {
    return !!you.speciesId && !!them.speciesId && ['male', 'female'].includes(you.gender) && ['male', 'female'].includes(them.gender);
  }
  function resolveKindFor(you, them) {
    const compatible = compatibleSpecies(biologicalSpeciesId(you.speciesId), biologicalSpeciesId(them.speciesId)); // Biological family, independent of rig inheritance.
    if (compatible && you.gender === 'male' && them.gender === 'female') return isEggLayer(them.speciesId) ? 'spouse_egg' : 'spouse_live';
    if (compatible && you.gender === 'female' && them.gender === 'male') return isEggLayer(you.speciesId) ? 'player_egg' : 'player_live';
    return 'adoption';
  }
  function resolveKind(spouseId) { return resolveKindFor(H.playerAppearance(), H.npcAppearance(spouseId)); }
  function correctFamilyPlanKind(plan, you, them) {
    if (plan.townPregnancy) return false; // Preserve the original biological pregnancy through remarriage.
    const kind = resolveKindFor(you, them); // Shared migration for active and inactive parents.
    const becameBiological = plan.kind === 'adoption' && kind !== 'adoption';
    const becameEgg = (plan.kind === 'player_live' && kind === 'player_egg') || (plan.kind === 'spouse_live' && kind === 'spouse_egg');
    if (!becameBiological && !becameEgg) return false;
    plan.kind = kind;
    plan.announced = false; // Correct announcement and incubation state; original dates stay intact.
    delete plan.nextDreamRawDay;
    return true;
  }
  function migrateFamilyPlan(plan) {
    if (!plan || plan.born || plan.awaitingChild || fam.pendingAdoption || fam.pendingBaby || checkedLegacyPlan === plan) return;
    const you = plan.biologicalPlayerAppearance || H.playerAppearance(), them = H.npcAppearance(plan.spouseId);
    if (!parentsReady(you, them)) return;
    checkedLegacyPlan = plan;
    if (correctFamilyPlanKind(plan, you, them)) H.persist();
  }
  function hasChildSlot(family, spouseId) {
    const limit = Math.floor(num(cfg().maxChildrenPerMarriage, 0));
    return limit <= 0 || (family.children || []).filter(child => child.otherParentId === spouseId).length < limit;
  }
  function discardCappedPlan(family, spouseId) {
    const plan = family.pregnancy; // Never discard a child who already arrived or an adoption already accepted.
    if (family.pendingBaby || family.pendingAdoption || !plan || plan.born || plan.spouseId !== spouseId || hasChildSlot(family, spouseId)) return false;
    family.pregnancy = null;
    if (plan.kind === 'adoption' && family.adoptionMailOutbox?.length) {
      const instance = adoptionMailInstance(plan);
      family.adoptionMailOutbox = family.adoptionMailOutbox.filter(id => id !== instance);
    }
    return true;
  }
  function familyPlanFor(family, spouse, you, them, day) {
    if (!spouse?.npcId || !parentsReady(you, them) || !hasChildSlot(family, spouse.npcId)) return null;
    const existingChildren = (family.children || []).filter(child => child.otherParentId === spouse.npcId);
    const firstWeddingDay = num(spouse.marriedRawDay, day);
    const latestBirth = existingChildren.length ? Math.max(...existingChildren.map(child => num(child.bornRawDay, 0))) : null;
    const firstDue = firstWeddingDay + num(cfg().birthAfterDays, 112);
    const nextDue = latestBirth == null ? firstDue : Math.max(firstDue, latestBirth + Math.max(1, num(cfg().birthSpacingDays, 168)));
    const conceptionDay = nextDue - num(cfg().birthAfterDays, 112); // Subsequent pregnancies retain their own spaced due day.
    return { spouseId: spouse.npcId, kind: resolveKindFor(you, them),
      announceRawDay: conceptionDay + num(cfg().announceAfterDays, 84), dueRawDay: nextDue, announced: false, born: false };
  }
  function ensurePlan() {
    const spouse = R.getSpouse();
    if (!spouse) return null;
    if (discardCappedPlan(fam, spouse.npcId)) H.persist();
    if (fam.pendingAdoption || fam.pendingBaby || (fam.pregnancy?.spouseId === spouse.npcId && (!fam.pregnancy.born || fam.pregnancy.awaitingChild))) {
      if (fam.pregnancy?.spouseId === spouse.npcId) migrateFamilyPlan(fam.pregnancy);
      return fam.pregnancy;
    }
    const plan = familyPlanFor(fam, spouse, H.playerAppearance(), H.npcAppearance(spouse.npcId), H.rawDay());
    if (!plan) return null;
    fam.pregnancy = plan;
    checkedLegacyPlan = plan;
    H.persist();
    return plan;
  }
  function spouseHoldingEgg() {
    const p = fam.pregnancy;
    return !!p && p.announced && !p.born && hasChildSlot(fam, p.spouseId) && (p.kind === 'spouse_egg' || p.kind === 'player_egg');
  }

  // ── Colors ────────────────────────────────────────────────────────────
  function jitter(color, amount = 1) {
    const c = color || { h: 0, s: -0.5, v: -0.3 };
    const r = () => (Math.random() * 2 - 1) * amount;
    return { h: Math.round(num(c.h) + r() * 6), s: clamp(num(c.s) + r() * 0.05, -1, 1), v: clamp(num(c.v) + r() * 0.05, -1, 1) };
  }
  function mixedColors(a, b) {
    const out = {};
    for (const channel of ['A', 'B', 'C']) {
      const pick = Math.random() < 0.5 ? a?.[channel] : b?.[channel];
      out[channel] = jitter(pick || a?.[channel] || b?.[channel]);
    }
    return out;
  }
  function nearColors(source) {
    const out = {};
    for (const channel of ['A', 'B', 'C']) out[channel] = jitter(source?.[channel], 0.6);
    return out;
  }
  function inheritedSpecies(a, b, random = Math.random) {
    a = biologicalSpeciesId(a);
    b = biologicalSpeciesId(b);
    if (a && b && a !== b && compatibleSpecies(a, b)) return random() < 0.5 ? a : b;
    return a || b || 'mao-ao';
  }
  function babyFromParents(kind, you = H.playerAppearance(), them = H.npcAppearance(fam.pregnancy.spouseId)) {
    const gender = Math.random() < 0.5 ? 'male' : 'female';
    const speciesId = inheritedSpecies(you.speciesId, them.speciesId); // One parent's authored species ID; saved with the pending newborn.
    let bodyColors;
    if (kind === 'spouse_live' || kind === 'spouse_egg') bodyColors = mixedColors(you.bodyColors, them.bodyColors);
    else bodyColors = nearColors(gender === you.gender ? you.bodyColors : them.bodyColors); // Sexual dimorphism: colors near the same-gender parent.
    return { speciesId, gender, bodyColors };
  }

  // Both parents' custom eyes as they were when the pregnancy started; false for a mixed-species couple.
  function recordParentEyes(plan, you, them) {
    const own = plan.biologicalPlayerAppearance || you;
    const same = !!own?.speciesId && biologicalSpeciesId(own.speciesId) === biologicalSpeciesId(them?.speciesId);
    plan.parentEyeLooks = same ? [own.eyeLook || null, them.eyeLook || null].map(look => look && JSON.parse(JSON.stringify(look))) : false;
  }

  function birthPending(plan, you, them, day) {
    const baby = babyFromParents(plan.kind, plan.biologicalPlayerAppearance || you, them); // Freeze inherited identity before naming, even for an absent player.
    if (plan.parentEyeLooks === undefined) recordParentEyes(plan, you, them); // Saves from before the announcement captured them.
    const eyeLook = plan.parentEyeLooks ? window.HobunjiCustomEyes?.blend(baby.speciesId, baby.gender, ...plan.parentEyeLooks) : null;
    if (eyeLook) baby.eyeLook = eyeLook;
    plan.announced = true;
    plan.born = true;
    plan.awaitingChild = true;
    return { ...baby, bornRawDay: day, origin: plan.kind.endsWith('egg') ? 'egg' : 'birth', otherParentId: plan.spouseId, ...(plan.originalParentCharacterId ? {originalParentCharacterId:plan.originalParentCharacterId} : {}), ...(plan.adoptedByCharacterIds?.length ? {adoptedByCharacterIds:[...plan.adoptedByCharacterIds]} : {}) };
  }

  // ── Announcements (3 months) ──────────────────────────────────────────
  function clearAnnounceTimers() { announceTimers.forEach(clearTimeout); announceTimers = []; }
  function maybeAnnounce() {
    const p = fam.pregnancy;
    if (!p || p.born || !hasChildSlot(fam, p.spouseId) || H.rawDay() < p.announceRawDay) return;
    if (checkedLegacyPlan !== p) migrateFamilyPlan(p); // Old plans must be corrected before new mail or egg announcements.
    if (checkedLegacyPlan !== p) return; // The spouse/player appearance is not available yet.
    if (p.kind === 'adoption') {
      announceAdoption(p, H.rawDay());
      return;
    }
    if (p.announced) return;
    const d = deps();
    if (d.isDialogueOpen?.()) return;
    const spouseName = H.npcName(p.spouseId);
    if (p.kind === 'spouse_live' || p.kind === 'spouse_egg') {
      const walker = H.findWalker(p.spouseId);
      const player = d.getPlayerTilePosition?.();
      const area = d.normalizeNpcArea?.(d.getCurrentArea?.());
      if (!walker || !player || walker.area !== area) return;
      if (Math.hypot(walker.root.position.x - player.x, walker.root.position.z - player.z) > 4) return;
      p.announced = true;
      recordParentEyes(p, H.playerAppearance(), H.npcAppearance(p.spouseId));
      H.persist();
      const steps = p.kind === 'spouse_live'
        ? [
            { text: 'Come here a moment… I have something to tell you.' },
            { text: "I'm pregnant. We're going to have a baby!", expression: 'smile', choices: [{ label: "That's wonderful!", goto: 'end' }] },
          ]
        : [
            { text: 'You need to see this — look!' },
            { text: "I laid an egg this morning! I'm going to keep it warm in our bed until it hatches. One month, maybe.", expression: 'smile', choices: [{ label: 'Our egg!', goto: 'end' }] },
          ];
      H.converse(walker, steps);
      return;
    }
    p.announced = true;
    recordParentEyes(p, H.playerAppearance(), H.npcAppearance(p.spouseId));
    H.persist();
    clearAnnounceTimers();
    if (p.kind === 'player_live') {
      H.toast("You're feeling kind of sick… and bloated.", false);
      announceTimers.push(setTimeout(() => H.toast('🤢 …and then you throw up.', false), 2600));
      announceTimers.push(setTimeout(() => H.toast(`🍼 Could it be? You're expecting a child with ${spouseName}!`, true), 5600));
    } else {
      H.toast(`🥚 You've laid an egg! ${spouseName} tucks it into bed and refuses to leave its side.`, true);
    }
  }

  // ── Births (first farmhouse sleep after the one-month pregnancy) ──────
  // Driven by the passage completion record (CalendarSystem "Passage completion"): the sleeper's OWN participant entry says
  // which bed they slept in and for how many hours actually elapsed, so a sleep cancelled before its first hour, a seated
  // Wait, or a sleep anywhere but a farmhouse bed can never deliver a baby or open the adoption dream.
  function onTimePassage(event) {
    const detail = event?.detail || {};
    if (Number(detail.actualHours) > 0) {
      resetCarryRapport(); // Skipped time must not award passive care; a passage that skipped nothing resets nothing.
      const plan = fam.pregnancy; // Passage completion also covers Wait and non-farmhouse sleep crossing the announcement date.
      if (plan && !plan.born && hasChildSlot(fam, plan.spouseId) && plan.kind === 'adoption' && plan.spouseId === R?.getSpouse?.()?.npcId) {
        migrateFamilyPlan(plan);
        if (checkedLegacyPlan === plan) announceAdoption(plan, Number(detail.to?.day));
      }
    }
    const me = Array.isArray(detail.participants) ? detail.participants.find(participant => participant.local) : null;
    if (!me || me.kind !== 'sleep' || !(Number(detail.actualHours) > 0)) return;
    if (Number.isFinite(detail.id)) { if (detail.id <= lastDreamCompletionId) return; lastDreamCompletionId = detail.id; }
    const day = Number(detail.to?.day); // The day the sleeper woke on: the due date is judged against it, not against whenever this handler happens to run.
    const p = fam.pregnancy;
    if (!p || p.born || !hasChildSlot(fam, p.spouseId) || !Number.isFinite(day) || day < p.dueRawDay) return;
    migrateFamilyPlan(p); // A qualifying sleep may complete before the first post-load lifecycle tick.
    if (checkedLegacyPlan !== p) return; // Never deliver a child before both parent identities are available.
    if (p.kind === 'adoption' && day < num(p.nextDreamRawDay, p.dueRawDay)) return; // Save-compatible deferred dream.
    if (me.bed?.areaId !== 'interior' || (me.bed.homeId || null) !== (H.householdHomeId?.() ?? null)) return; // The actual sleeper's own home, never another resident's bed.
    if (p.kind === 'adoption') {
      setTimeout(() => { if (fam.pregnancy === p && !p.born) openDreamDecision(); }, 900);
      return;
    }
    const spouseName = H.npcName(p.spouseId);
    fam.pendingBaby = birthPending(p, H.playerAppearance(), H.npcAppearance(p.spouseId), H.rawDay());
    const message = {
      spouse_egg: 'The egg hatched in the night!',
      player_egg: 'Your egg hatched in the night!',
      spouse_live: `${spouseName} gave birth in the night!`,
      player_live: 'You unexpectedly gave birth in the night!',
    }[p.kind];
    H.persist();
    pendingBabyPromptScheduled = true;
    const bornFamily = fam, bornBaby = fam.pendingBaby; // Timers must not address a newly loaded character.
    setTimeout(() => {
      if (fam !== bornFamily || fam.pendingBaby !== bornBaby) return;
      pendingBabyPromptScheduled = false;
      H.toast(`👶 ${message}`, true);
      if (!uiOverlay) promptPendingBaby();
    }, 900);
  }

  // Father Hunundi waits outside with the dreamt child (DoorstepVisits).
  function registerDoorstep() {
    if (doorstepRegistered || !window.DoorstepVisits?.registerProvider) return;
    doorstepRegistered = true;
    window.DoorstepVisits.registerProvider({
      id: 'romance_adoption',
      priority: 90,
      next() {
        if (!fam.pendingAdoption) return null;
        const officiant = H.cfg().officiantNpcId || 'father_hunundi_hodu';
        const lines = [
          'Good {{timeOfDay}}, {{playerHonorific}}. Forgive the early call — I have someone with me.',
          'Bandits raided a homestead out past the hills. This little one was the only soul we found alive.',
          `I can think of no better home than yours and ${H.npcName(fam.pendingAdoption.spouseId)}'s. Will you raise them?`,
        ];
        const nodes = lines.map((text, index) => ({
          id: `romance_adoption_${index + 1}`, type: 'text', text, expression: index === 2 ? 'smile' : 'neutral', expressionHold: 2, revealSpeed: 'normal',
          next: index + 1 < lines.length ? `romance_adoption_${index + 2}` : null,
        }));
        return { key: 'romance_adoption', homeId: H.householdHomeId?.() ?? null, npcId: officiant, tree: { id: 'doorstep_romance_adoption', label: 'Doorstep — Orphan', trigger: 'interact', priority: 99, visibility: 'any', entryNode: nodes[0].id, nodes } };
      },
      onComplete() {
        const pending = fam.pendingAdoption;
        if (!pending) return true;
        fam.pendingAdoption = null;
        fam.pendingBaby = { ...pending, bornRawDay: H.rawDay(), origin: 'adopted', otherParentId: pending.spouseId }; // Arrival date and naming survive save/reload.
        H.persist();
        pendingBabyPromptScheduled = true;
        const adoptFamily = fam, adoptedBaby = fam.pendingBaby; // Doorstep completion can outlive the local character session.
        setTimeout(() => {
          if (fam !== adoptFamily || fam.pendingBaby !== adoptedBaby) return;
          pendingBabyPromptScheduled = false;
          if (!uiOverlay) promptPendingBaby();
        }, 300);
        return true;
      },
    });
  }

  // ── Children ──────────────────────────────────────────────────────────
  function ageDays(child, day = H.rawDay()) { return Math.max(0, day - num(child.bornRawDay, day)); }
  function phaseOf(child, day = H.rawDay()) {
    const age = ageDays(child, day);
    if (age < basketDays()) return 'basket';
    if (age < basketDays() + toddlingDays()) return 'toddler';
    if (age < Math.max(basketDays() + toddlingDays(), num(cfg().independentAfterDays, 168))) return 'toddler';
    return 'child';
  }
  const otherChild = id => (window.FarmAccess?.projectedChildNpc?.(id) || window.FarmAccess?.otherHouseholdNpc?.(id))?.child || null; // Read-only inactive member, no local parenting commands.
  function voiceAgePhase(npcId) {
    if (!H?.rawDay) return null; // Saved family ages are unavailable until the family system has initialized.
    const child = fam.children.find(entry => entry.id === npcId) || otherChild(npcId); // Only a recognized family child can override a generic NPC's authored age band.
    if (!child) return null;
    const phase = phaseOf(child); // Share the existing day-accurate basket/toddler/child transition.
    return phase === 'basket' ? 'baby' : phase;
  }
  // What a family child calls a parent ('player' or their other parent); '' for anyone else.
  function parentTitleFor(childId, targetId) {
    const child = H && fam.children.find(entry => entry.id === childId); // Only saved family children have a known parent.
    if (!child || !targetId) return '';
    const parent = targetId === 'player' ? H.playerAppearance() : targetId === child.otherParentId ? H.npcAppearance(targetId) : null;
    return parent?.gender === 'female' ? 'Mama' : parent?.gender === 'male' ? 'Papa' : ''; // Same words the authored Ginju children use.
  }
  function isBasketBaby(npcId) {
    const child = fam.children.find(entry => entry.id === npcId) || otherChild(npcId); // Saved family age is authoritative for follower commands.
    return !!child && phaseOf(child) === 'basket';
  }
  function isCarryFollowing(id) {
    const child = fam.children.find(entry => entry.id === id); // Only active carry/follow ownership, not age or speech.
    return !!child && (phaseOf(child) === 'basket' || phaseOf(child) === 'toddler') && !!(child.carryBy || child.followPlayer || window.FamilyBabyBurdens?.isProxyActive?.(id));
  }
  function isProtectedFamilyChild(id) {
    const child = fam.children.find(entry => entry.id === id); // Carry protection does not change toddler speech or ordinary development.
    if (!child) { const residentChild = otherChild(id); return !!residentChild && phaseOf(residentChild) === 'basket'; }
    const phase = phaseOf(child);
    return phase === 'basket' || window.FamilyBabyBurdens?.isProxyActive?.(id) === true
      || (phase === 'toddler' && !!(child.carryBy || child.followPlayer));
  }
  function isFamilyWorkUnavailable(id) { return isProtectedFamilyChild(id) || !!otherChild(id); }
  function familyProgress() {
    const maxLevel = Math.max(1, Math.floor(num(usefulnessCfg().maxLevel, 5)));
    const spouse = R?.getSpouse?.(), rows = [];
    if (spouse?.npcId) rows.push({ id: spouse.npcId, name: H?.npcName?.(spouse.npcId) || spouse.npcId, role: 'Spouse', ...usefulnessInfo(spouse.npcId), maxLevel });
    for (const child of fam.children) {
      const phase = phaseOf(child);
      const info = usefulnessInfo(child.id) || { level: num(child.usefulnessLevel, 1), xp: num(child.usefulnessXp, 0),
        nextLevelXp: Math.max(1, num(usefulnessCfg().xpPerLevelFactor, 40)) * num(child.usefulnessLevel, 1) ** 2 };
      rows.push({ id: child.id, name: child.name, role: phase === 'basket' ? 'Baby' : phase === 'toddler' ? 'Toddler' : 'Child',
        ...info, maxLevel, vatId: child.vatId || null, carrying: child.carryBy || null, following: !!child.followPlayer });
    }
    return rows;
  }
  function retargetProcessingAssignment(oldId, newId) {
    const assignments = fam.farmChores?.processing;
    if (!assignments || !Object.prototype.hasOwnProperty.call(assignments, oldId) || oldId === newId) return false;
    const assignment = assignments[oldId];
    delete assignments[oldId];
    if (newId) assignments[newId] = assignment;
    window.NpcFarmPlots?.invalidateFamilyChores?.(); H?.persist?.(); return true;
  }
  function familyChores() { return fam.farmChores || null; } // Saved assignments belong to the family, not the map.
  function setFamilyChore(kind, stationId, workerId, input = '') { // `input`: one ingredient order, or a priority list of them.
    const inputs = [...new Set((Array.isArray(input) ? input : [input]).filter(Boolean))];
    if (workerId && !workProfileFor(workerId) && !window.WorkBudget?.isHired?.(workerId)) return false;
    if (!fam.farmChores || typeof fam.farmChores !== 'object') fam.farmChores = { livestock: '', processing: {} };
    if (kind === 'livestock') fam.farmChores.livestock = workerId || '';
    else if (kind === 'processing') {
      if (!window.FarmProduction?.isFamilyStation?.(stationId, inputs)) return false;
      if (!fam.farmChores.processing || typeof fam.farmChores.processing !== 'object') fam.farmChores.processing = {};
      if (!workerId && !inputs.length) delete fam.farmChores.processing[stationId];
      else fam.farmChores.processing[stationId] = { workerId: workerId || '', inputKey: inputs[0] || '', inputs };
    } else return false;
    window.NpcFarmPlots?.invalidateFamilyChores?.(); H.persist(); return true;
  }
  function releaseCarryFollow(id) {
    const child = fam.children.find(entry => entry.id === id);
    if (!child || phaseOf(child) !== 'toddler' || child.carryBy || !child.followPlayer) return false;
    child.followPlayer = false; child.carrySpot = null;
    window.FamilyBabyFollow?.clearWalker?.(walkerFor(child)); H.persist(); return true;
  }
  function babyAmbientSound(npcId, random = Math.random) {
    return window.FamilyBabyAmbientVoice?.sound?.(npcId, isBasketBaby(npcId), cfg(), random) || null; // Voice module owns phonetics, family owns saved age.
  }
  function syncChildAmbientGreetings(child) {
    return window.FamilyBabyAmbientVoice?.sync?.(child.id, phaseOf(child), cfg()); // Single narrow age-stage notification.
  }
  // 99 (barely any usable Footing) → 0 over the toddling span. Hidden: children have no resource bars.
  function toddlingFooting(child) {
    if (phaseOf(child) !== 'toddler') return phaseOf(child) === 'basket' ? 99 : 0;
    const progress = (ageDays(child) - basketDays()) / Math.max(1, toddlingDays());
    return Math.round(99 * clamp(1 - progress, 0, 1));
  }
  function phaseScaleFields(phase) {
    const scales = cfg().phaseScales?.[phase];
    return scales ? { childBodyScale: scales.height ?? scales.body, childBodyHeightScale: scales.height ?? scales.body, childBodyWidthScale: scales.width ?? scales.body, childHeadScale: scales.head, childWidthConvergence: scales.widthConvergence ?? 0, childHeightConvergence: scales.heightConvergence ?? 0 } : {}; // Both independent axes travel with family baby/toddler records.
  }
  function childResidenceId(household) {
    if (!household?.displaced) return (household ? household.homeId : H.householdHomeId?.()) || 'farmhouse';
    const parent = H.npcRecord(household.romance.spouse?.npcId); // Never expose an unfinished home suggestion as an actual address.
    return parent?.scheduleHooks?.contentIncomplete ? null : parent?.homeId || null;
  }
  function childRecord(child, household = null) {
    const phase = phaseOf(child); // Same stage identity for the portrait and any direct record consumer.
    const stage = phase === 'basket' ? 'baby' : phase;
    const api = window.HobunjiCharacterAgeRigConfig;
    const individual = api?.profileFor?.(stage,child.speciesId,child.gender);
    const adult = window.HobunjiCharacterRigScale?.scaleFor?.(child.speciesId,child.gender) || window.HobunjiCharacterRigScaleDefaults?.scaleFor?.(child.speciesId,child.gender);
    const resolved = individual ? api.relativeProfile(individual,adult) : null;
    return {
      id: child.id,
      name: child.name,
      isChild: true,
      species: child.speciesId,
      gender: child.gender,
      appearance: { speciesId: child.speciesId, gender: child.gender, bodyColors: child.bodyColors, cosmetics: { ...(child.cosmetics || {}) }, ...(child.eyeLook ? { eyeLook: child.eyeLook } : {}) },
      equippedCosmetics: [...(child.equippedCosmetics || [])],
      appliedDyes: { ...(child.appliedDyes || {}) },
      role: 'child',
      homeId: childResidenceId(household), // The actual household; legacy owner keeps the authored farmhouse ID.
      tags: phaseOf(child) === 'child' ? ['child', 'family', 'villager'] : ['child', 'family'], // Join village activities only when old enough.
      childGrowthStage: stage, // Explicit phase for species/gender baked proportion lookup.
      ...phaseScaleFields(phase),
      ...(resolved ? {childBodyScale:resolved.height,childBodyHeightScale:resolved.height,childBodyWidthScale:resolved.width,childHeadScale:resolved.head,childWidthConvergence:0,childHeightConvergence:0} : {}),
      bio: household?.displaced ? 'A child living in town with their parent.' : household ? 'A child of another farm household.' : `Your ${child.gender === 'female' ? 'daughter' : 'son'}.`,
      relationship: { canBefriend: true, canDate: false, canMarry: false, maxHearts: 10 },
      ...(household ? { offlineHouseholdChild: true } : {}),
      ...(household?.displaced ? { displacedHouseholdChild: true } : {}),
      ambientGreetings: true, // Babies babble and toddlers have first words without a new speech loop.
      scheduleHooks: { rules: [] },
    };
  }
  function childSaveRecord({ name, speciesId, gender, bodyColors, cosmetics, equippedCosmetics, appliedDyes, origin, otherParentId, bornRawDay, originalParentCharacterId, adoptedByCharacterIds, eyeLook }, day) {
    return {
      id: `child_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name: String(name || 'Little One').slice(0, 32), speciesId, gender, bodyColors, ...(eyeLook ? { eyeLook } : {}),
      cosmetics: { ...(cosmetics || {}) }, equippedCosmetics: [...(equippedCosmetics || [])], appliedDyes: { ...(appliedDyes || {}) },
      origin, otherParentId, ...(originalParentCharacterId ? {originalParentCharacterId} : {}), ...(adoptedByCharacterIds?.length ? {adoptedByCharacterIds:[...adoptedByCharacterIds]} : {}), bornRawDay: Math.min(day, Math.max(0, num(bornRawDay, day))), basketId: null, vatId: null,
      usefulnessLevel: Math.max(1, num(usefulnessCfg().youngStartLevel, 1)), usefulnessXp: 0,
    };
  }
  const nurseryBasketId = (childId, relocatedHome) => 'decor_basket:' + childId + (relocatedHome !== undefined ? ':' + (relocatedHome || 'farmhouse') : ''); // Stable derived fixture identity for retryable offline placements.
  function createChild(info) {
    // An absent resident's newborn already has a permanent child ID and may
    // have grown in the meantime. Naming changes that very record, not its age or XP.
    const existing = info.childId && fam.children.find(child => child.id === info.childId && child.otherParentId === info.otherParentId);
    const child = existing || childSaveRecord(info, H.rawDay());
    child.name = String(info.name || 'Little One').slice(0, 32);
    const placed = phaseOf(child) === 'basket' && !basketObject(child)
      ? deps().furniture?.placeInteriorFixture?.('babyBasket', child.basketId ? { id:child.basketId } : undefined) : null;
    if (placed?.id) child.basketId = placed.id;
    if (placed?.stored) H.toast(`📦 Moved your ${placed.stored} into farm storage to make room for the baby basket.`, true);
    if (!existing) fam.children.push(child);
    const walker = existing && walkerFor(child);
    if (walker?.rec) walker.rec.name = child.name;
    if (fam.pregnancy?.spouseId === child.otherParentId) fam.pregnancy.awaitingChild = false;
    syncChildFriendships();
    registerChildDialogue(child);
    H.toast(`👶 Welcome home, ${child.name}!`, true);
    window.HobunjiActivityEvents?.emit('child_born', { childId:child.id, origin:child.origin });
    H.persist();
    return child;
  }

  // Dev Mode's wardrobe eye editor: a child of this household keeps the new look.
  function setChildEyeLook(id, eyeLook) {
    const child = fam.children.find(entry => entry.id === id);
    if (!child) return false;
    if (eyeLook) child.eyeLook = eyeLook; else delete child.eyeLook;
    H.persist();
    const walker = walkerFor(child);
    if (walker?.rec?.appearance) {
      walker.rec.appearance = { ...walker.rec.appearance, eyeLook };
      void window.NpcWardrobe?.refreshWalkerAppearance?.(walker);
    }
    return true;
  }

  function syncChildResidence(walker, child, household = null) {
    const rec = walker?.rec; // Only metadata changes; avatar scale and physical position are still owned by the walker.
    if (!rec) return;
    const homeId = childResidenceId(household);
    if (rec.homeId !== homeId || !!rec.offlineHouseholdChild !== !!household || !!rec.displacedHouseholdChild !== !!household?.displaced) {
      rec.homeId = homeId;
      rec.offlineHouseholdChild = !!household;
      rec.displacedHouseholdChild = !!household?.displaced;
      rec.bio = household?.displaced ? 'A child living in town with their parent.' : household ? 'A child of another farm household.' : `Your ${child.gender === 'female' ? 'daughter' : 'son'}.`;
      window.FamilyBabyCare?.releaseResident?.(child.id);
    }
  }
  function walkerFor(child) { return H.findWalker(child.id); }
  const spawnRetryAt = new Map(); // child id → earliest performance.now() for another build attempt after a failure.
  function ensureWalker(child, existingWalker = walkerFor(child)) {
    if (existingWalker || spawning.has(child.id) || !deps().spawnNpcRecord) return;
    if (performance.now() < num(spawnRetryAt.get(child.id), 0)) return;
    const target = childTarget(child);
    if (!target) return;
    const revision = childSpawnRevision; // An awaited portrait may finish after loading a different character.
    spawning.add(child.id);
    Promise.resolve(deps().spawnNpcRecord(childRecord(child), target))
      .then(walker => {
        if (revision !== childSpawnRevision || !fam.children.some(entry => entry.id === child.id)) {
          if (walker) deps().despawnNpcWalker?.(walker);
        } else if (!walker && !walkerFor(child)) spawnRetryAt.set(child.id, performance.now() + 10000);
      })
      .catch(error => { if (revision === childSpawnRevision) spawnRetryAt.set(child.id, performance.now() + 10000); console.warn('[RomanceFamily] child spawn failed', child.id, error); })
      .finally(() => spawning.delete(child.id));
  }

  function basketObject(child) {
    return child.basketId ? (deps().getInteriorFurniture?.() || []).find(obj => obj.id === child.basketId) || null : null;
  }
  function interiorAnchor() {
    const bed = H.bedSpot();
    return bed ? { area: 'interior', c: bed.c, r: bed.r } : null;
  }
  function vatObject(child) {
    if (!child.vatId) return null;
    const vats = window.DewVats; // Same current processor registry used by the full list API.
    if (vats?.findSqueezingVatById) return vats.findSqueezingVatById(child.vatId);
    return (vats?.listSqueezingVats?.() || []).find(obj => obj.id === child.vatId) || null; // Compatibility for isolated tools/test fixtures.
  }

  function vatJobActive(vat) {
    const job = vat?.getJob?.(); // A pending real batch may start before the ordinary 08:00 shift.
    if (job?.kind !== 'timed') return false;
    const now = window.ItemProcessing?.gameHour?.(); // Offscreen processors may retain expired jobs until the farm is rendered again.
    return job.readyAtGameHour == null || !Number.isFinite(now)
      || !Number.isFinite(Number(job.readyAtGameHour)) || Number(job.readyAtGameHour) > now;
  }

  // The furniture timeline already resolves the animated sack surface, bounce,
  // and placement yaw for livestock. Children have a floor-relative rig root
  // rather than an animal shoulderGrip: put their feet on that same point.
  function vatPoseBlocked(child, walker) {
    const participant = 'npc:' + child.id; // Shared action-lock identity, including paired animations.
    return walker?.combatTutorialSuspended || window.FestivalWheelDanceRuntime?.isPartner?.(walker)
      || window.CharacterActionLocks?.isLocked?.(participant, 'pose')
      || window.HobunjiDrunkGameplayBridge?.isNpcBlackedOut?.(child.id);
  }

  function canPoseVatWorker(child, walker, vatId) {
    const target = walker?.currentScheduleTarget; // Only an arrived worker on the matching chore may enter the animation.
    const root = walker?.root;
    const hour = H?.clockHour?.();
    return !!(child && child.vatId === vatId && !isFamilyWorkUnavailable(child.id)
      && deps().getCurrentArea?.() === 'farm'
      && walker?.area === 'farm' && root?.parent && root.visible !== false && !vatPoseBlocked(child, walker)
      && target?.area === 'farm' && target.vatId === vatId
      && Math.hypot(root.position.x - target.c - 0.5, root.position.z - target.r - 0.5) <= 0.35
      && ((hour >= 8 && hour < 18) || vatJobActive(vatObject(child))));
  }

  function clearVatWorkerPose(vatId) {
    const pose = vatWorkerPoses.get(vatId); // Owns the temporary render matrix, not the schedule position.
    if (!pose) return;
    vatWorkerPoses.delete(vatId);
    const root = pose.root; // Release the originally captured rig even if the walker has since rebuilt its root.
    root.removeEventListener?.('removed', pose.release);
    if (pose.matrixSession) pose.matrixSession.release();
    else { // Isolated legacy fixtures without the gameplay ledger.
      root.matrixAutoUpdate = true;
      root.updateMatrix();
      root.matrixWorldNeedsUpdate = true;
    }
    pose.movementLock?.release?.(); // No held movement channel survives the batch or rig removal.
    pose.walker._npcScheduleDecision = null;
    if (pose.shadow) pose.shadow.visible = pose.shadowVisible;
    window.__farmLog?.(`[squeezing-vat] child ${pose.childId} released from ${vatId}`, 'info');
  }

  function setVatWorkerPose(vatId, targetMatrix, worker) {
    if (!worker?.familyWorker || !targetMatrix) { clearVatWorkerPose(vatId); return null; }
    const child = fam.children.find(entry => entry.id === worker.id);
    let pose = vatWorkerPoses.get(vatId); // Cached matrix/vector scratch for the active worker.
    const walker = H?.findWalker?.(worker.id);
    if (!canPoseVatWorker(child, walker, vatId)) {
      clearVatWorkerPose(vatId); pose = null;
      // The processor calls this only while a timed batch is running. Unlike
      // ordinary schedules, a short squeeze must not finish while its worker
      // is still walking out of the farmhouse or across the farm.
      if (!child || child.vatId !== vatId || phaseOf(child) === 'basket'
        || deps().getCurrentArea?.() !== 'farm' || !walker?.root || walker.root.visible === false
        || walker.root.matrixAutoUpdate === false
        || vatPoseBlocked(child, walker)) return null;
      const target = childTarget(child); // Reuse the same validated approach tile and active-shift policy.
      if (target?.vatId !== vatId || !window.NpcPathfinding?.teleportWalkerToTile?.(walker, 'farm', target)
        || !canPoseVatWorker(child, walker, vatId)) return null;
      window.__farmLog?.(`[squeezing-vat] child ${child.id} relocated to ${vatId}`, 'info');
    }
    const root = walker.root;
    if (pose && (pose.walker !== walker || pose.root !== root)) { clearVatWorkerPose(vatId); pose = null; }
    if (!pose) {
      if (!root.matrixAutoUpdate) return null; // Never take over another presentation's manual matrix.
      const compositor = window.ActorRigCompositor;
      const matrixSession = compositor?.createMatrixSession(root, 'child-vat');
      if (compositor && !matrixSession) return null;
      pose = { childId: child.id, walker, root, matrixSession, matrix: targetMatrix.clone(),
        position: root.position.clone(), quaternion: root.quaternion.clone(), scale: root.scale.clone(),
        shadow: walker.groundShadow, shadowVisible: walker.groundShadow?.visible,
        movementLock: window.CharacterActionLocks?.acquire?.({
          owner: 'child-vat', participants: ['npc:' + child.id], channels: ['movement'],
        }), // Keep the logical feet on the safe tile; the shared animation owns the visible hop.
        release: () => clearVatWorkerPose(vatId) };
      vatWorkerPoses.set(vatId, pose);
      root.addEventListener?.('removed', pose.release); // Despawn/area transfer releases the live rig before reparenting.
      if (!matrixSession) root.matrixAutoUpdate = false;
      window.__farmLog?.(`[squeezing-vat] child ${child.id} stomping at ${vatId}`, 'info');
    }
    root.parent.updateWorldMatrix(true, false);
    pose.matrix.copy(root.parent.matrixWorld).invert().multiply(targetMatrix);
    pose.matrix.decompose(pose.position, pose.quaternion, pose.scale);
    // Use the animated contact position and rotation, but never inherit the
    // cloth/liquid mesh's squash scale. The child's own authored body scale
    // lives inside this root and remains intact.
    pose.matrix.compose(pose.position, pose.quaternion, root.scale);
    if (pose.matrixSession) {
      if (!pose.matrixSession.apply(pose.matrix)) { clearVatWorkerPose(vatId); return null; }
    } else {
      root.matrix.copy(pose.matrix);
      root.matrixWorldNeedsUpdate = true;
    }
    root.updateWorldMatrix?.(false, false); // Later NPC gaze and targeting systems see the current rendered root, not last frame's contact.
    if (walker.groundShadow) walker.groundShadow.visible = false;
    return worker;
  }

  function pruneVatWorkerPoses() {
    for (const [vatId, pose] of vatWorkerPoses) {
      const child = fam.children.find(entry => entry.id === pose.childId); // Only active jobs are examined.
      if (!canPoseVatWorker(child, pose.walker, vatId)
        || H.findWalker(pose.childId) !== pose.walker || pose.walker.root !== pose.root
        || !vatJobActive(vatObject(child))) clearVatWorkerPose(vatId);
    }
  }

  function retargetVatAssignments(oldVatId, newVatId) {
    if (!oldVatId || oldVatId === newVatId) return 0;
    clearVatWorkerPose(oldVatId);
    let changed = 0; // Count saved family assignments moved or removed with the physical processor.
    for (const child of fam.children) {
      if (child.vatId !== oldVatId) continue;
      child.vatId = newVatId || null;
      const walker = H?.findWalker?.(child.id);
      if (walker) walker._npcScheduleDecision = null; // Do not walk toward the previous tile for the rest of the schedule lease.
      changed++;
    }
    if (changed) H?.persist?.();
    return changed;
  }

  function childVisitDay(child) {
    const town = cfg().childTown || {}; // Tunable share of days/afternoons spent in town.
    const hour = H.clockHour();
    if (hour < num(town.startHour, 11) || hour >= num(town.endHour, 16)) return false;
    const chance = clamp(num(town.visitPercent, 65), 0, 100);
    return H.hashInt(`${child.id}:${H.rawDay()}:town-visit`) % 100 < chance; // Stable all day; no per-frame rerolls.
  }
  function peerTownTarget(child, excluded, seed = child.id, resident = false) {
    const town = cfg().childTown || {};
    const friendIds = Array.isArray(town.friendNpcIds) ? town.friendNpcIds : ['gantami_ginju'];
    const peers = (deps().npcWalkers || []).filter(walker => walker?.area === 'town' && walker.root?.position && walker.root.visible !== false
      && !walker._doorstepVisitor && !walker.rec?.dead && !walker.rec?.deceased && !excluded.has(walker.rec?.id)
      // Resident children use authored peers, not one another's moving endpoints;
      // otherwise two absent households can continuously chase each other.
      && (!resident || (!walker.rec?.offlineHouseholdChild && !walker.rec?.tags?.includes?.('family')))
      && (friendIds.includes(walker.rec?.id) || walker.rec?.isChild || walker.rec?.tags?.includes?.('child')))
      .sort((a,b) => String(a.rec.id).localeCompare(String(b.rec.id)));
    const preferred = peers.filter(walker => friendIds.includes(walker.rec.id));
    const roll = H.hashInt(`${seed}:${H.rawDay()}:friend-visit`) % 100;
    const peerPool = preferred.length && roll < clamp(num(town.peerMeetPercent, 85), 0, 100) ? preferred : peers;
    if (!peerPool.length) return null;
    const peer = peerPool[H.hashInt(`${seed}:${H.rawDay()}:peer`) % peerPool.length], pos = peer.root.position;
    const spot = H.nearestWalkable('town', Math.floor(pos.x)+1, Math.floor(pos.z), 3);
    return spot ? { area:'town', c:spot.c, r:spot.r, peerId:peer.rec.id, activity:`visiting friends near ${peer.rec.name || 'the square'}`,
      stationId:`family_child_peer_${child.id}_${peer.rec.id}`, wanderMode:'radius', wanderRadiusTiles:Math.max(1,num(town.wanderRadiusTiles,3)) } : null;
  }
  function childTownTarget(child, stationary = false, seed = child.id) {
    if (!childVisitDay(child)) return null;
    const town = cfg().childTown || {};
    if (!stationary) {
      const peer = peerTownTarget(child, new Set(fam.children.map(entry=>entry.id)));
      if (peer) return peer;
    }
    const roles = Array.isArray(town.stationRoles) ? town.stationRoles : ['play', 'socialize', 'sit']; // Reuse known safe locations; don't invent town coordinates.
    const stations = roles.flatMap(role => window.NpcScheduling?.findStationsByRole?.(role, { area: 'town', deferUnoccupied: stationary }) || [])
      .filter(station => Number.isFinite(station.c) && Number.isFinite(station.r));
    if (!stations.length) return null; // When no town anchors exist, let the child safely stay at the farm.
    const block = Math.floor(H.clockHour() / 2);
    const station = stations[H.hashInt(`${seed}:${H.rawDay()}:${block}:town-station`) % stations.length];
    const spot = H.nearestWalkable('town', station.c, station.r, 3);
    return spot ? { area: 'town', c: spot.c, r: spot.r, activity: 'playing around the village',
      stationId: `family_child_town_${child.id}`, wanderMode: 'radius', wanderRadiusTiles: Math.max(1, num(town.wanderRadiusTiles, 3)) } : null;
  }
  function childTarget(child) {
    const phase = phaseOf(child);
    const hour = H.clockHour();
    const notPlaying = target => { window.FamilyKidClique?.leave?.(child.id); return target; };
    const atTable = phase === 'basket' && window.FamilyMeals?.babyTarget?.(child.id); // Set in a chair for the household meal.
    if (atTable) return notPlaying(atTable);
    if (phase === 'basket' || isCarryFollowing(child.id) || window.FamilyBabyBurdens?.isProxyActive?.(child.id)) {
      const following = window.FamilyBabyFollow?.scheduleTarget?.(child, phase);
      if (following) return notPlaying(following);
      const carry = child.carrySpot; // Saved safe landing spot: a put-down or thrown baby does not teleport to the basket on reload.
      if (carry && window.FamilyBabyBurdens?.isAllowedArea?.(carry.area)
          && Number.isFinite(carry.c) && Number.isFinite(carry.r)) {
        return notPlaying({ area: carry.area, c: carry.c, r: carry.r, activity: 'resting after being carried' });
      }
      if (phase !== 'basket') return notPlaying(null); // A carried child has no independent farm or vat schedule.
      const basket = basketObject(child);
      if (basket) return notPlaying({ area: 'interior', c: basket.col, r: basket.row, activity: 'napping in the basket' });
      const anchor = interiorAnchor();
      return notPlaying(anchor ? { ...anchor, activity: 'napping' } : null);
    }
    const meal = window.FamilyMeals?.targetFor?.({ id: child.id }); // Meals come first (js/family-agenda.js).
    if (meal) return notPlaying(meal);
    const vat = vatObject(child);
    // Daily squeezing starts at the 06:00 rollover. A real unfinished batch
    // takes priority over sleep/free time so the child can actually reach it.
    // Do not postpone production, alter output, or hold a child at an expired
    // offscreen job that has not yet been collected by processor VFX.
    if (vat && ((hour >= 8 && hour < 18) || vatJobActive(vat)) && Number.isFinite(vat.col) && Number.isFinite(vat.row)) {
      const spot = H.nearestWalkable('farm', vat.col, vat.row + 1, 2);
      if (spot) return notPlaying({ area: 'farm', c: spot.c, r: spot.r, activity: 'working the squeezing vat', vatId: vat.id });
    }
    if (hour >= 20 || hour < 7) {
      const anchor = interiorAnchor();
      return notPlaying(anchor ? { ...anchor, activity: 'sleeping' } : null);
    }
    if (!child.vatId) {
      const chore = window.NpcFarmPlots?.targetFor?.({ id: child.id }, { familyOnly: true }); // Toddlers may work on the farm, but never visit town.
      if (chore) return notPlaying(chore);
      const clique = window.FamilyKidClique?.playTarget?.(child, childTownTarget); // Kids near each other form a temporary follow-the-leader group (js/family-kid-clique.js).
      if (clique) return clique;
      if (phase === 'child') {
        const townTarget = childTownTarget(child);
        if (townTarget) return townTarget;
      }
    }
    const door = H.farmhouseDoorAnchor();
    if (door) return { area: 'farm', c: door.c, r: door.r, activity: phase === 'toddler' ? 'toddling on the farm' : 'playing outside', stationId: `child_play_${child.id}`, wanderMode: 'radius', wanderRadiusTiles: phase === 'toddler' ? 3 : 7 };
    const anchor = interiorAnchor();
    return anchor ? { ...anchor, activity: 'at home' } : null;
  }
  const offlineTownTargets = new Map(); // One rendezvous per resident household/day/block; sibling visits share the station query.
  function offlineTownTarget(child, household) {
    if (!childVisitDay(child)) return null;
    const key = H.rawDay() + ':' + Math.floor(H.clockHour() / 2) + ':' + (window.NpcScheduling?.getTargetRevision?.() || 0);
    const owner = household.characterId, seed = 'resident:' + owner;
    let cached = offlineTownTargets.get(owner);
    if (cached?.key !== key || cached.homeId !== household.homeId) {
      cached = { key, homeId:household.homeId, target:childTownTarget(child, true, seed), peer:null, peerAt:-Infinity };
      offlineTownTargets.set(owner,cached);
    }
    // No offscreen rig or peer scan. An observed town can use the existing
    // authored friend behavior; refresh at most once per second per household.
    let target = cached.target;
    if (deps().getCurrentArea?.() === 'town' && deps().isAreaSettled?.() !== false) {
      const now = performance.now();
      if (now-cached.peerAt >= 1000) {
        cached.peer = peerTownTarget(child, new Set((household.romance.family?.children || []).filter(Boolean).map(entry=>entry.id)), seed, true);
        cached.peerAt = now;
      }
      if (cached.peer) target = cached.peer;
    } else { cached.peer = null; cached.peerAt = -Infinity; }
    return target && { ...target, stationId: target.peerId ? `family_child_peer_${child.id}_${target.peerId}` : `family_child_town_${child.id}` };
  }
  function displacedChildTarget(child,household) {
    // Follow Gantami's actual authored clock, including future weekday/time
    // edits, and retain only the destination (never their bed or tool pose).
    const phase = phaseOf(child), scheduling = window.NpcScheduling;
    const parent = H.npcRecord(household.romance.spouse?.npcId);
    const gantami = H.npcRecord('gantami_ginju');
    const options = {deferUnoccupied:true}; // Logical station lookup never warms an unobserved bedroom.
    const roleModel = gantami && scheduling?.resolveLegacyNpcScheduleTarget?.(gantami,options);
    const daytime = roleModel?.area === 'town' && /play/i.test(roleModel.activity || '');
    const playing = phase === 'child' && daytime;
    let station = playing ? roleModel : null;
    if (!playing) {
      const rules = parent?.scheduleHooks?.rules || [];
      // Prefer a proper bedroom over a generic home/evening rule, and accept
      // authored raw-position redirects as well as registered stations.
      const sleep = rules.filter(rule => /sleep|bed/i.test(rule.activity || '') || /bed/i.test(rule.stationId || ''));
      const home = rules.filter(rule => /home/i.test(rule.activity || '') && !sleep.includes(rule));
      for (const rule of [...sleep,...home]) {
        const candidate = scheduling?.resolveNpcRuleLocation?.(parent,rule,options);
        if (candidate?.area?.startsWith('map_i_')) { station = candidate; break; }
      }
      if (!station && !sleep.length && !home.length) {
        // Unfinished villagers have no real house. Only accompany a genuinely
        // observed parent, not a missing home or the database's (0,0) sentinel.
        const walker = H.findWalker(parent?.id), pos = walker?.root?.position;
        if (walker?.area === deps().getCurrentArea?.() && Number.isFinite(pos?.x) && Number.isFinite(pos?.z)
          && (pos.x > 1 || pos.z > 1) && (walker.area === 'town' || walker.area?.startsWith('map_i_'))) {
          station = {area:walker.area,c:Math.floor(pos.x),r:Math.floor(pos.z)};
        }
      }
    }
    if (!station) return null; // Never use the owner's farmhouse or an invented home.
    const observed = deps().getCurrentArea?.() === station.area;
    // Siblings use distinct stable offsets where the authored room permits.
    // Outside the observed area keep the logical station itself, not an
    // unchecked offset that could land through a wall.
    const siblings = household.romance.family?.children || [];
    const index = siblings.findIndex(entry => entry?.id === child.id);
    const offset = index < 0 ? H.hashInt(child.id) % 8 : index % 8;
    const dx = [1,0,-1,0,1,-1,-1,1], dz = [0,1,0,-1,1,1,-1,-1];
    const spot = observed ? H.nearestWalkable(station.area,station.c+dx[offset],station.r+dz[offset],3) : {c:station.c,r:station.r};
    if (!spot) return null;
    const resting = !playing && (!daytime || phase === 'basket');
    return {area:station.area,...spot,activity:playing ? 'playing with the village children' : phase === 'basket' ? 'napping at home' : daytime ? 'playing at home' : 'sleeping at home',
      ...(resting ? {pose:'lie'} : {}), stationId:'displaced_child_'+child.id,
      wanderMode:playing || (daytime && phase === 'toddler') ? 'radius' : 'none',
      wanderRadiusTiles:playing ? 4 : daytime && phase === 'toddler' ? 1 : 0};
  }
  const displacedTrips = new Map(); // Transient last destination/clock per child; never stored or simulated offscreen.
  function displacedArrival(child, household, target, walker) {
    const key = child.id;
    if (!household.displaced) { displacedTrips.delete(key); return target; }
    const now = window.FarmMembership?.absoluteHour?.();
    if (!target || !Number.isFinite(now)) return target;
    const previous = displacedTrips.get(key);
    let trip = previous;
    if (!trip || trip.owner !== household.characterId || trip.area !== target.area) {
      trip = {owner:household.characterId,area:target.area,from:previous?.owner === household.characterId ? previous.area : null,at:now};
      displacedTrips.set(key,trip);
    }
    if (walker) { trip.from = null; return target; } // The normal walker owns any actual trip.
    if (!trip.from || now < trip.at || now-trip.at > 0.5 || target.area !== deps().getCurrentArea?.()
      || spawning.has(key) || performance.now() < num(spawnRetryAt.get(key),0)) return target;
    // Resolve the final door along the existing authored map graph. No hidden
    // room loads and no rig allocated until the destination is observed.
    let from = trip.from;
    const visited = new Set();
    const path = window.NpcPathfinding;
    while (from && !visited.has(from) && visited.size < 12) {
      visited.add(from);
      const hop = path?.findNpcAreaLink?.(from,target.area,{warmBuildings:false});
      if (!hop) break;
      if (hop.toArea === target.area) {
        const entry = path.arrivalSpot?.(from,target.area,hop.exit) || hop.spawn;
        const spot = Number.isFinite(entry?.c) && Number.isFinite(entry?.r) && H.nearestWalkable(target.area,entry.c,entry.r,3);
        if (spot) return {...target,...spot,activity:'arriving from home or town',pose:'stand',wanderMode:'none',wanderRadiusTiles:0};
        break;
      }
      from = hop.toArea;
    }
    return target;
  }
  function offlineChildTarget(child, household) {
    if (household.displaced) return displacedChildTarget(child,household);
    const homeId = household.homeId, phase = phaseOf(child), hour = H.clockHour();
    const notPlaying = target => { window.FamilyKidClique?.leave?.(child.id); return target; }; // A conflicting commitment releases the temporary clique immediately.
    if (homeId && window.HousePieces?.cabinForHome?.(homeId)?.stage !== 'built') return notPlaying(null);
    if (phase === 'basket') {
      const carried = window.FamilyBabyCare?.offlineChildTarget?.(child, household, hour);
      if (carried) return notPlaying(carried); // The other parent's actual arrival, never the selected player's position.
      if (window.FamilyBabyCare?.hasResidentTrip?.(child, household)) return notPlaying(null); // An unloaded carrier cannot materialize the newborn back in its basket.
      const basket = (deps().getInteriorFurniture?.(homeId) || []).find(obj => obj.id === child.basketId);
      if (basket) return notPlaying({ area: 'interior', c: basket.col, r: basket.row, activity: 'napping in the basket' });
    } else {
      const meal = window.FamilyMeals?.inactiveTargetFor?.({ id: child.id }, household);
      if (meal) return notPlaying(meal);
      const occasion = window.FamilyKidClique?.offlineEventTarget?.(child, household);
      if (occasion) return notPlaying(occasion);
      const protectedChild = child.carryBy || child.followPlayer || window.FamilyBabyBurdens?.isProxyActive?.(child.id) || window.NpcFollowing?.isCompanion?.(child.id);
      // A real paid batch directs the absent household's child to the same farm
      // station as an active worker. No rig is spawned on an unobserved map.
      const vat = child.vatId && !protectedChild && vatObject(child);
      const job = vat?.getJob?.();
      if (job?.source === 'family' && job.familyVatOwnerId === household.characterId && job.familyVatWorkerId === child.id && vatJobActive(vat)) {
        const spot = H.nearestWalkable('farm', vat.col, vat.row + 1, 2);
        if (spot) return notPlaying({ area: 'farm', ...spot, activity: 'working the squeezing vat', vatId: vat.id });
      }
      const chore = window.NpcFarmPlots?.inactiveTargetFor?.({ id:child.id, isChild:true }, household);
      if (chore) return notPlaying(chore);
      if (hour >= 7 && hour < 20 && !protectedChild) {
        const chores = household.romance.family?.farmChores;
        const assigned = window.NpcFarmPlots?.hasPlotAssignment?.(child.id) || chores?.livestock === child.id
          || Object.values(chores?.processing || {}).some(entry => entry?.workerId === child.id);
        const outing = window.FamilyKidClique?.offlineOutingTarget?.(child, household);
        if (outing) return notPlaying(outing); // Optional outing follows actual work, not a high-priority event override.
        const town = phase === 'child' && !assigned && !child.vatId && offlineTownTarget(child, household);
        const door = !town && H.farmhouseDoorAnchor(homeId);
        const planned = town || (door && { area: 'farm', ...door, activity: 'playing outside', stationId: 'child_play_' + child.id, wanderMode: 'radius', wanderRadiusTiles: phase === 'toddler' ? 3 : 7 });
        if (planned) return window.FamilyKidClique?.offlinePlayTarget?.(child, household, planned) || planned;
      }
    }
    const bed = H.bedSpot(homeId);
    return notPlaying(bed ? { area: 'interior', c: bed.c, r: bed.r, activity: phase === 'basket' ? 'napping' : 'sleeping' } : null);
  }
  function scheduleOverride(rec) {
    if (!rec?.isChild) return null;
    const child = fam.children.find(entry => entry.id === rec.id);
    if (child) return childTarget(child);
    const resident = window.FarmAccess?.projectedChildNpc?.(rec.id) || window.FarmAccess?.otherHouseholdNpc?.(rec.id);
    return resident?.child ? offlineChildTarget(resident.child, resident.household) : null;
  }

  // Inactive children keep their actual saved identity/age and a lightweight
  // home/play schedule. Build the ordinary rig only on an observed map.
  function updateOfflineChildren() {
    const area = deps().getCurrentArea?.(), player = deps().getPlayerTilePosition?.();
    if (!area || window.__hobunjiGameStarted === false || deps().isAreaSettled?.() === false) return;
    for (const id of displacedTrips.keys()) if (!window.FarmAccess?.displacedHouseholdNpc?.(id)) displacedTrips.delete(id);
    const observedHome = area === 'interior' && player ? deps().homeAtInteriorCell?.(Math.floor(player.x), Math.floor(player.z)) ?? null : null;
    for (const household of window.FarmAccess?.childRoster?.() || window.FarmAccess?.otherHouseholds?.() || []) {
      const children = household.romance.family?.children; // Saved household roster (may be absent in legacy saves).
      if (!Array.isArray(children)) continue;
      for (const child of children) {
        if (!child?.id || fam.children.some(entry => entry.id === child.id)) continue;
        const walker = walkerFor(child); // Reuse the one NPC registry, even when a child is already walking to bed.
        if (!walker && area !== 'farm' && area !== 'interior' && area !== 'town' && !area.startsWith('map_i_')) continue; // Only observed village/home maps can allocate an absent child rig.
        const target = offlineChildTarget(child, household);
        const arrival = displacedArrival(child,household,target,walker);
        const observed = target?.area === area && (area !== 'interior' || (!household.displaced && household.homeId === observedHome));
        if (walker) {
          syncChildResidence(walker,child,household);
          const position = walker.root?.position; // Do not retain an inactive rig behind another household's walls.
          const visible = walker.area === area && (area !== 'interior' || (position && deps().homeAtInteriorCell?.(Math.floor(position.x), Math.floor(position.z)) === observedHome));
          const phase = phaseOf(child);
          if (target?.residentCarry && observed && !visible && walker.area !== area && phase === 'basket') {
            // Reuse the existing NPC's native map transfer when the carrier is observed.
            // The proxy will attach in the following care tick, not travel independently.
            window.FamilyBabyCare?.releaseResident?.(child.id);
            walker.transferToArea?.(area, target);
          } else if ((target?.residentCarry && (!observed || !visible))
              || (!target && phase === 'basket' && window.FamilyBabyCare?.hasResidentTrip?.(child, household))
              || (!visible && !observed)
              || walker.rec?.childGrowthStage !== (phase === 'basket' ? 'baby' : phase)) {
            if (!deps().isDialogueOpen?.()) {
              window.FamilyBabyCare?.releaseResident?.(child.id); // Drop the grip before the source avatar/texture is disposed.
              deps().despawnNpcWalker?.(walker);
            }
          }
          continue;
        }
        if (!observed || spawning.has(child.id) || performance.now() < num(spawnRetryAt.get(child.id), 0)) continue;
        if (!deps().spawnNpcRecord) continue;
        registerChildDialogue(child); // Neutral greetings use the current world roster, not a stale saved copy.
        const revision = childSpawnRevision; // Custody/world may change while the portrait pipeline awaits assets.
        spawning.add(child.id);
        Promise.resolve(deps().spawnNpcRecord(childRecord(child, household), arrival))
          .then(walker => {
            const current = window.FarmAccess?.projectedChildNpc?.(child.id) || window.FarmAccess?.otherHouseholdNpc?.(child.id);
            if (revision !== childSpawnRevision || !current?.child || current.household.characterId !== household.characterId
              || !!current.household.displaced !== !!household.displaced || current.household.homeId !== household.homeId
              || deps().getCurrentArea?.() !== area) {
              if (walker) deps().despawnNpcWalker?.(walker);
            } else if (!walker) spawnRetryAt.set(child.id, performance.now() + 10000);
            else if (target.residentCarry) window.FamilyBabyCare?.tickInactive?.(); // Attach immediately when the async portrait becomes ready.
          })
          .catch(() => { if (revision === childSpawnRevision) spawnRetryAt.set(child.id, performance.now() + 10000); })
          .finally(() => spawning.delete(child.id));
      }
    }
  }


  function activeVatScheduleOverride(rec) {
    if (!rec?.isChild) return null;
    const child = fam.children.find(entry => entry.id === rec.id);
    if (!child?.vatId || isFamilyWorkUnavailable(child.id) || !vatJobActive(vatObject(child))) return null;
    const target = childTarget(child); // Only real unfinished batches outrank follow/wait and other ordinary schedules.
    return target?.vatId === child.vatId ? target : null;
  }

  const nurseryRetries = new Map(); // Retry a failed new-household fixture at most once per ten real seconds.
  function restoreRelocatedNursery(child) {
    if (!child.needsHouseholdNursery) return;
    if (phaseOf(child) !== 'basket') { delete child.needsHouseholdNursery; H.persist(); return; }
    if (performance.now() < num(nurseryRetries.get(child.id),0)) return;
    nurseryRetries.set(child.id,performance.now()+10000);
    const homeId = H.householdHomeId?.() ?? null;
    const id = nurseryBasketId(child.id,homeId);
    const placed = deps().furniture?.placeInteriorFixture?.('babyBasket',{id,homeId,detached:true});
    if (placed?.id && window.FarmEditor?.saveFarmLayout?.() !== false) {
      child.basketId = placed.id; delete child.needsHouseholdNursery;
      nurseryRetries.delete(child.id); H.persist();
    }
  }
  function updateChild(child) {
    restoreRelocatedNursery(child);
    const walker = walkerFor(child);
    if (!walker) ensureWalker(child, walker); // One NPC lookup for already-spawned children, rather than two full roster scans.
    const phase = phaseOf(child);
    syncChildAmbientGreetings(child); // Sync only on phase changes; module caches the last stage.
    if (phase === 'child' && !window.FamilyBabyBurdens?.isProxyActive?.(child.id)) { child.followPlayer = false; window.FamilyBabyFollow?.clearWalker?.(walker); }
    if (phase !== 'basket' && child.basketId) {
      const basket = basketObject(child);
      if (child.carryBy === 'spouse') window.FamilyBabyBurdens?.returnToBasket?.(child, basket); // Finish newborn-only automatic care before removing the cradle.
      if (basket) deps().furniture?.removeInteriorFurniture?.(basket.id);
      child.basketId = null;
      H.toast(`🧸 ${child.name} has outgrown the baby basket and is toddling around!`, true);
      H.persist();
    }
    if (phase === 'child' && !child.grownAnnounced) {
      child.grownAnnounced = true;
      H.toast(`🌱 ${child.name} is walking steadily now and will head outside to play.`, true);
      H.persist();
    }
    if (child.vatId && !vatObject(child)) { window.DewVats?.setExternalWorker?.(child.vatId, null); child.vatId = null; H.persist(); }
    if (child.vatId && phase !== 'basket') window.DewVats?.setExternalWorker?.(child.vatId, { id: child.id, name: child.name, efficacy: num(cfg().vatEfficacyMultiplier, 2), familyWorker: true });
    if (!walker) return; // Offscreen children still keep their vat jobs registered above.
    syncChildResidence(walker,child); // Adoption may reuse a previously displayed town child.
    if (walker.rec) walker.rec.ambientGreetings = true; // Old saved babies and toddlers can use ambient speech.
    // Proportions are baked when the avatar is built (PNGPlaneAvatar child
    // scale + the rig scaler's head compensation), so a child who grows into
    // the next phase is rebuilt once with that phase's body/head scale.
    if (walker._childPhase && walker._childPhase !== phase && deps().despawnNpcWalker) {
      if (window.FamilyBabyBurdens?.isProxyActive?.(child.id)) return; // Finish the active carry/throw before rebuilding the source avatar at its new age.
      window.FamilyBabyBurdens?.discard?.(child.id, phase === 'toddler' && !!child.followPlayer); // Growth preserves a dropped baby's safe position/follow state.
      deps().despawnNpcWalker(walker);
      return;
    }
    walker._childPhase = phase;
    const individual = window.HobunjiCharacterAgeRigConfig?.profileFor?.(phase === 'basket' ? 'baby' : phase, child.speciesId, child.gender);
    const limbScale = individual || (phase === 'child' ? cfg().childLimbModifiers : cfg().phaseScales?.[phase]); // Same age-global hand/foot fields exported by Full Character Scale.
    if (phase === 'basket' || (limbScale && (Number(limbScale.hand) !== 1 || Number(limbScale.foot) !== 1))) {
      window.FamilyBabyLimbs?.balanceWalker?.(walker, limbScale); // Preserve the baby's carried proxy, and support optional toddler/child limb modifiers without a permanent new frame loop.
    }
    window.FamilyBabyBurdens?.sync?.(child,walker,phase,()=>H.persist());
    window.FamilyBabyFollow?.bind?.(child, walker, phase); // The normal walker tick owns the baby's movement.
    if (phase === 'toddler') {
      const footing = toddlingFooting(child) / 99;
      const now = performance.now();
      if (!(walker._toddleTumbleUntil > now) && Math.random() < 0.025 * footing) walker._toddleTumbleUntil = now + 1100 + footing * 900;
      walker.catchup = walker._toddleTumbleUntil > now ? 0.001 : 0.35 + 0.65 * (1 - footing);
      walker._toddlingFooting = toddlingFooting(child);
    } else {
      walker._toddlingFooting = 0;
      walker._toddleTumbleUntil = 0;
      if (walker.catchup !== 1 && phase === 'child') walker.catchup = 1;
    }
  }

  // Toddler tumble is a visual roll on the shared floor-relative character
  // rig. Never turn the navigation root (its yaw is written by pathfinding).
  const toddlerWobbles = new Map(); // Only currently contributing children, cleared on carry/rebuild/area changes.
  const TODDLER_OWNER = 'family-toddler-wobble';
  function clearToddlerWobble(id) {
    const pose = toddlerWobbles.get(id);
    if (!pose) return;
    toddlerWobbles.delete(id);
    if (window.ActorRigCompositor) window.ActorRigCompositor.clear(pose.rig, TODDLER_OWNER);
    else if (pose.rig.rotation) pose.rig.rotation.z = pose.baseRoll;
  }

  function toddlerPoseRig(child, walker, area) {
    if (!walker?.root || walker.area !== area || (walker._childPhase || phaseOf(child)) !== 'toddler'
      || child.carryBy || window.FamilyBabyBurdens?.isProxyActive?.(child.id)
      || walker._bedLieActive || walker.root.matrixAutoUpdate === false
      || window.CharacterActionLocks?.isLocked?.('npc:' + child.id, 'pose')) return null;
    const compositor = window.ActorRigCompositor;
    const rig = walker._npcCharacterRigRoot || (!compositor ? walker.root : null); // Legacy fixtures may not create the real body/feet pivot.
    if (!rig || (compositor && !compositor.canWriteSolvedTransform(rig, 'quaternion'))) return null;
    return rig;
  }

  function updateToddlerFrame() {
    const now = performance.now(), area = deps().normalizeNpcArea?.(deps().getCurrentArea?.());
    const compositor = window.ActorRigCompositor;
    for (const child of fam.children) {
      const walker = walkerFor(child);
      const rig = toddlerPoseRig(child, walker, area);
      let pose = toddlerWobbles.get(child.id);
      if (pose && (pose.rig !== rig || pose.walker !== walker)) { clearToddlerWobble(child.id); pose = null; }
      if (!rig) continue;
      const footing = num(walker._toddlingFooting, 0) / 99;
      const tumbling = walker._toddleTumbleUntil > now;
      if (!pose && !footing && !tumbling) continue;
      const target = tumbling ? 1.15 : Math.sin(now / 160 + child.id.length) * 0.11 * footing;
      const current = pose?.angle || 0; // Interpolate only this contribution, not another layer's composed roll.
      const next = current + (target - current) * (tumbling ? 0.25 : 0.35);
      if (!target && Math.abs(next) < 0.0001) { clearToddlerWobble(child.id); continue; }
      if (Math.abs(next - current) <= 1e-4) continue;
      if (!pose) {
        pose = { walker, rig, angle: 0, baseRoll: Number(rig.rotation?.z) || 0 };
        toddlerWobbles.set(child.id, pose);
      }
      if (compositor) {
        if (compositor.setAxis(rig, TODDLER_OWNER, 'rotation', 'z', next)) pose.angle = next;
      } else { rig.rotation.z = pose.baseRoll + next; pose.angle = next; }
    }
  }
  function syncFrameSubscriber() {
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler?.register) return;
    if (!frameRegistered) {
      scheduler.register(FRAME_ID, updateToddlerFrame, { phase: 'post-game', owner: 'RomanceFamily', description: 'Toddler wobble/tumble tilt for child walkers.', enabled: false });
      frameRegistered = true;
    }
    const area = deps().normalizeNpcArea?.(deps().getCurrentArea?.());
    // The 250ms lifecycle also cleans up detached/deleted rigs before disabling
    // the frame subscriber; no pose can survive a pickup just because it was last.
    for (const [id, pose] of toddlerWobbles) {
      const child = fam.children.find(entry => entry.id === id);
      const walker = child && walkerFor(child);
      if (!child || toddlerPoseRig(child, walker, area) !== pose.rig || walker !== pose.walker) clearToddlerWobble(id);
    }
    const active = fam.children.some(child => {
      const w = walkerFor(child);
      return !!toddlerPoseRig(child, w, area) && (num(w._toddlingFooting, 0) > 0
        || w._toddleTumbleUntil > performance.now() || toddlerWobbles.has(child.id));
    });
    scheduler.setEnabled?.(FRAME_ID, active);
  }

  function onNewDay() {
    const day = H.rawDay(); // A character switch cannot grant another batch on the same day.
    const workers = fam.children.filter(child => child.vatId && !(child.lastVatWorkDay >= day) && phaseOf(child) !== 'basket' && !isFamilyWorkUnavailable(child.id)); // Squeezing is a child/toddler chore; spouses retain ordinary plot work.
    for (const worker of workers) {
      const status = window.DewVats?.squeezePileWithExternalWorker?.(worker.vatId);
      if (status === 'started') {
        worker.lastVatWorkDay = day;
        awardWork(worker.id, 'squeeze');
        window.WorkBudget?.record?.(worker.id, 'Squeezed dew at the vat'); // Costs no work points.
        H.persist(); // Persist the day stamp even at maximum usefulness.
        H.toast(`🥛 ${worker.name} squeezed dew at the vat (${num(cfg().vatEfficacyMultiplier, 2)}× yield).`, true);
      }
    }
  }

  // ── Village friendships ──────────────────────────────────────────────
  function syncChildFriendships() {
    const relationships = window.SCRATCHBONES_CONFIG?.game?.socialRelationships?.relationships;
    if (!Array.isArray(relationships)) return;
    const friends = cfg().childTown?.friendNpcIds || DEFAULT_CHILD_FRIENDS; // Authored first friend.
    const households = window.FarmAccess?.childRoster?.() || window.FarmAccess?.otherHouseholds?.() || EMPTY_HOUSEHOLDS;
    if (relationships === registeredSocialGraph && households === registeredOtherHouseholds
        && fam.children.length === registeredChildIds.length && friends.length === registeredFriendIds.length) {
      let unchanged = true; // Only scan the active small ID lists; inactive records already have an identity cache.
      for (let i = 0; i < fam.children.length; i++) {
        if (fam.children[i].id !== registeredChildIds[i] || fam.children[i].otherParentId !== registeredChildParents[i]) { unchanged = false; break; }
      }
      if (unchanged) for (let i = 0; i < friends.length; i++) if (friends[i] !== registeredFriendIds[i]) { unchanged = false; break; }
      if (unchanged) return;
    }
    for (let i = relationships.length - 1; i >= 0; i--) {
      if (relationships[i]?.familyChildFriend === true || relationships[i]?.familyChildKin === true) relationships.splice(i, 1);
    }
    const linkedChildren = new Set(); // One generated friendship/parent record per actual NPC, even with duplicate legacy IDs.
    function linkChildren(children) {
      if (!Array.isArray(children)) return;
      const siblings = []; // Only children in the same saved household are siblings.
      for (const child of children) {
        if (!child?.id || linkedChildren.has(child.id)) continue;
        linkedChildren.add(child.id);
        siblings.push(child.id);
        for (const friendId of friends) {
          if (friendId !== child.id) relationships.push({ type: 'friend', members: [child.id, friendId], familyChildFriend: true });
        }
        if (child.otherParentId && child.otherParentId !== child.id) {
          relationships.push({ type: 'family', members: [child.id, child.otherParentId], familyChildKin: true });
        }
      }
      if (siblings.length > 1) relationships.push({ type: 'family', members: siblings, familyChildKin: true });
    }
    linkChildren(fam.children);
    for (const household of households) {
      if (household.homeId && window.HousePieces?.cabinForHome?.(household.homeId)?.stage !== 'built') continue;
      linkChildren(household.romance.family?.children);
    }
    registeredSocialGraph = relationships;
    registeredOtherHouseholds = households;
    registeredChildIds = fam.children.map(child => child.id);
    registeredChildParents = fam.children.map(child => child.otherParentId);
    registeredFriendIds = Array.from(friends);
    window.NpcSocialSeating?.invalidateRelationships?.(); // Child graph edits may preserve the same array length.
  }

  // ── Dialogue for children ─────────────────────────────────────────────
  function childTree(child, own = true) {
    const phase = phaseOf(child);
    const lines = phase === 'basket' ? ['*gurgles happily*', '*grabs at your finger*']
      : phase === 'toddler' ? (own ? ['Da! Da!', '*wobbles toward you and plops down*', 'Up! Up!'] : ['Hi!', '*waves shyly*', '*points at a passing bird*'])
      : own ? [`Hi! Can I help on the farm today?`, `I saw a big bug by the barn!`, `${parentTitleFor(child.id, child.otherParentId) || H.npcName(child.otherParentId)} says I'm getting really tall.`, 'When I grow up I want to be just like you.']
      : ['Hi! Have you seen any bugs today?', 'I like playing outside.', 'Look how tall I am getting!', 'Do you live on the farm too?'];
    const text = lines[(H.rawDay() + child.id.length) % lines.length];
    return { id: `tree_${child.id}`, label: `${child.name}`, trigger: 'interact', priority: 1, entryNode: `${child.id}_n1`, nodes: [{ id: `${child.id}_n1`, type: 'text', text, next: null, expression: 'smile' }] };
  }
  function registerChildDialogue(child) {
    const id = child.id; // Resolve live identity at interaction time, including a changed local character or renamed child.
    window.DialogueContent?.registerTreeProvider?.(id, () => {
      const own = fam.children.find(entry => entry.id === id);
      const current = own || otherChild(id);
      return current ? (window.FarmAccess?.reunionTreeFor?.({ id }) || childTree(current, !!own)) : null;
    });
    syncChildAmbientGreetings(child);
  }

  // ── Command wheel (child/toddler squeezing jobs) ──────────────────────
  function commandOptionsFor(walker) {
    const child = fam.children.find(entry => entry.id === walker?.rec?.id);
    const infantOptions = window.FamilyBabyCare?.commandOptionsFor?.(walker) || []; // Spouses retain baby handoffs, but never receive vat-work commands.
    if (!child || isFamilyWorkUnavailable(child.id)) return infantOptions;
    if (child.vatId) return [...infantOptions, { id: 'unvat', icon: '🛑', label: 'Stop Vat Work', run: () => {
      clearVatWorkerPose(child.vatId);
      window.DewVats?.setExternalWorker?.(child.vatId, null);
      child.vatId = null;
      H.persist(); H.say(walker, 'Okay! Time to play!');
    } }];
    const vats = (window.DewVats?.listSqueezingVats?.() || []).filter(vat => !window.DewVats.assignedWorkerForVat(vat.id) && !window.DewVats.reservedInactiveVatWorker?.(vat.id));
    return [...infantOptions, { id: 'vat', icon: '🥛', label: 'Work the Vat', muted: !vats.length, run: () => {
      const available = (window.DewVats?.listSqueezingVats?.() || []).find(vat => !window.DewVats.assignedWorkerForVat(vat.id) && !window.DewVats.reservedInactiveVatWorker?.(vat.id));
      if (!available) { H.toast('There is no free squeezing vat on the farm.', false); return; }
      child.vatId = available.id;
      window.DewVats.setExternalWorker(available.id, { id: child.id, name: child.name, efficacy: num(cfg().vatEfficacyMultiplier, 2), familyWorker: true });
      H.persist(); H.say(walker, "I'll work at the squeezing vat!");
    } }];
  }

  // ── Spouse override hook (egg rest and baby care) ────────────────────
  function spouseTargetOverride(rec, { bedSpot, babyCare: includeBabyCare = true } = {}) {
    if (spouseHoldingEgg() && fam.pregnancy.spouseId === rec.id) {
      const bed = (bedSpot || H.bedSpot)();
      return bed ? { ...bed, activity: 'keeping the egg warm in bed', stationId: 'spouse_egg_bed' } : null;
    }
    const babyCare = includeBabyCare && window.FamilyBabyCare?.spouseTarget?.(rec, { bedSpot }); // Nursery time precedes idle wandering, not assigned farmwork.
    if (babyCare) return babyCare;
    return null;
  }

  // ── UI: dream picker + naming ─────────────────────────────────────────
  function finishPendingBaby(baby, name) {
    if (fam.pendingBaby !== baby) return false;
    fam.pendingBaby = null;
    createChild({ ...baby, name }); // Saved child record supersedes pending naming, including a previously simulated birth.
    return true;
  }
  function promptPendingBaby() {
    const baby = fam.pendingBaby;
    if (!baby || uiOverlay) return false;
    openNamingPrompt(baby, name => finishPendingBaby(baby, name));
    return true;
  }
  function injectStyles() {
    if (document.getElementById('romanceFamilyStyles')) return;
    const style = document.createElement('style');
    style.id = 'romanceFamilyStyles';
    style.textContent = `
#romanceFamilyOverlay{position:fixed;inset:0;z-index:12100;display:grid;place-items:center;background:radial-gradient(circle at 50% 40%,rgba(70,40,90,.86),rgba(5,4,12,.95));padding:16px;box-sizing:border-box;font-family:"Pixelify Sans",system-ui,sans-serif;color:#f5ecff}
#romanceFamilyOverlay .rf-card{width:min(520px,100%);max-height:100%;overflow:auto;background:rgba(18,12,30,.92);border-radius:14px;box-shadow:0 0 0 2px rgba(220,190,255,.25),0 20px 70px rgba(0,0,0,.6);padding:18px;box-sizing:border-box}
#romanceFamilyOverlay h2{margin:0 0 4px;font-size:20px}
#romanceFamilyOverlay p{margin:0 0 12px;opacity:.8;font-size:13px}
#romanceFamilyOverlay .rf-row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 10px}
#romanceFamilyOverlay button{font:inherit;color:inherit;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);border-radius:8px;padding:6px 10px;cursor:pointer}
#romanceFamilyOverlay button.on{background:rgba(220,160,255,.35);border-color:rgba(240,200,255,.7)}
#romanceFamilyOverlay .rf-label{font-size:12px;opacity:.75;margin-top:4px}
#romanceFamilyOverlay .rf-name-heading{display:flex;align-items:center;gap:12px;margin-bottom:8px}
#romanceFamilyOverlay .rf-name-portrait{display:grid;place-items:center;flex:0 0 64px;width:64px;height:64px;overflow:hidden;border-radius:12px;background:rgba(255,255,255,.06)}
#romanceFamilyOverlay .rf-name-portrait canvas{position:static;inset:auto;display:block;margin:0;width:100%;height:100%;max-width:100%;max-height:100%;image-rendering:pixelated}
#romanceFamilyOverlay .rf-name-portrait canvas[hidden],#romanceFamilyOverlay .rf-name-fallback[hidden]{display:none}
#romanceFamilyOverlay .rf-name-fallback{font-size:32px;line-height:1}
#romanceFamilyOverlay input{font:inherit;width:100%;box-sizing:border-box;padding:8px;border-radius:8px;border:1px solid rgba(255,255,255,.25);background:rgba(0,0,0,.35);color:#fff}
#romanceFamilyOverlay .rf-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
#romanceFamilyOverlay .rf-primary{background:rgba(200,130,255,.45)}
`;
    document.head.appendChild(style);
  }
  function closeUi() { uiOverlay?.remove(); uiOverlay = null; }
  function openOverlay(html) {
    injectStyles();
    closeUi();
    if (document.pointerLockElement) { try { document.exitPointerLock(); } catch (_) {} }
    uiOverlay = document.createElement('div');
    uiOverlay.id = 'romanceFamilyOverlay';
    uiOverlay.setAttribute('data-ctrl-panel', ''); // Route dream and naming interactions through the existing menu controller.
    uiOverlay.setAttribute('data-ctrl-modal', ''); // Prevent other visible panels from stealing focus.
    uiOverlay.setAttribute('role', 'dialog');
    uiOverlay.setAttribute('aria-modal', 'true');
    uiOverlay.innerHTML = `<div class="rf-card">${html}</div>`;
    uiOverlay.addEventListener('keydown', event => event.stopPropagation()); // Typing a name must not drive the game.
    uiOverlay.addEventListener('keyup', event => event.stopPropagation());
    document.body.appendChild(uiOverlay);
    return uiOverlay;
  }

  // Delay the adoption dream without changing the wedding date or biological births.
  // These saved day offsets are checked only at a later farmhouse sleep.
  function postponeDream(days) {
    const p = fam.pregnancy;
    if (!p || p.kind !== 'adoption' || p.born) return false;
    p.nextDreamRawDay = H.rawDay() + Math.max(1, Math.floor(num(days, 1)));
    closeUi();
    H.toast('You decide to give the thought of a child more time.', true);
    H.persist();
    return true;
  }
  function adoptionMailInstance(plan) {
    const world = String(window.__hobunjiPlayerProfile?.worldId || 'local').replace(/[^a-zA-Z0-9_-]/g, '_'); // Distinguish character mail originating in different worlds.
    return world.slice(0, 55) + '-' + String(plan.dueRawDay); // One durable letter per scheduled child, independent of appearance.
  }
  function flushAdoptionMail() {
    if (!fam.adoptionMailOutbox.length || !window.MailDelivery?.sendSeries) return;
    const template = cfg().adoptionLetter; // Shared authored body; no duplicated letter text per child.
    if (!template) return;
    window.MailDelivery.registerSeries(template);
    const remaining = fam.adoptionMailOutbox.filter(instance => !window.MailDelivery.sendSeries(template.id, instance).ok);
    if (remaining.length !== fam.adoptionMailOutbox.length) {
      fam.adoptionMailOutbox = remaining;
      H.persist();
    }
  }
  function stageAdoptionAnnouncement(family, p, day) {
    if (p.kind !== 'adoption' || p.born || p.adoptionMailScheduled) return false;
    const due = num(p.announceRawDay, num(p.dueRawDay) - (num(cfg().birthAfterDays, 112) - num(cfg().announceAfterDays, 84)));
    if (!Number.isFinite(day) || day < due) return false;
    p.announced = true;
    p.adoptionMailScheduled = true;
    if (!Array.isArray(family.adoptionMailOutbox)) family.adoptionMailOutbox = [];
    family.adoptionMailOutbox.push(adoptionMailInstance(p)); // Mail remains in this household until its own character can receive it.
    return true;
  }
  function announceAdoption(p, day) {
    if (!stageAdoptionAnnouncement(fam, p, day)) return false;
    H.persist();
    flushAdoptionMail();
    lastMailAttemptDay = H.rawDay();
    return true;
  }
  function completeDream(p, choice) {
    if (fam.pregnancy !== p || p.born || p.kind !== 'adoption' || !hasChildSlot(fam, p.spouseId)) return false;
    p.born = true; // Only commit when the player finishes character creation.
    p.awaitingChild = true;
    fam.pendingAdoption = { ...choice, spouseId: p.spouseId };
    H.toast('You wake from a vivid dream of a child you have never met…', true);
    H.persist();
    return true;
  }
  function openDreamDecision() {
    const p = fam.pregnancy;
    if (!p || p.kind !== 'adoption' || p.born || fam.pendingAdoption || !hasChildSlot(fam, p.spouseId)) return false;
    const delays = H.cfg().family?.dreamPostponeDays || { soon: 1, time: 14, month: 28 };
    const root = openOverlay(`
      <h2>🌙 A child in your dream</h2>
      <p>A child waits for you, familiar and yet unknown. Are you ready to welcome them into your family?</p>
      <div class="rf-actions" style="flex-direction:column">
        <button class="rf-primary" data-rf-ready data-ctrl-default>Yes. I want to meet them.</button>
        <button data-rf-postpone="soon" data-ctrl-cancel>Soon, but not yet (ask again in 24 hours)</button>
        <button data-rf-postpone="time">I need some time (ask again in 2 weeks)</button>
        <button data-rf-postpone="month">I'm not ready yet (ask again in 1 month)</button>
      </div>`);
    root.querySelectorAll('[data-rf-postpone]').forEach(button => button.addEventListener('click',
      () => postponeDream(delays[button.dataset.rfPostpone] || 1)));
    root.querySelector('[data-rf-ready]').addEventListener('click', () => {
      closeUi();
      const opened = openDreamPicker(choice => completeDream(p, choice));
      if (!opened) H.toast('The dream could not open. You can try again after another sleep.', false);
    });
    return true;
  }

  async function renderPreview(canvas, choice) {
    const preview = window.NpcAvatarPreview; // Builds the baby from its authored appearance, without a second portrait profile builder.
    const fallback = canvas?.parentElement?.querySelector('.rf-name-fallback'); // The baby emoji remains visible until the chathead successfully paints.
    const renderChathead = window.AmbientDialogue?.renderChatheadImage; // Uses the same head-only crop as NPC floating dialogue.
    if (!canvas || !preview?.buildProfileFromNpcExport || typeof renderChathead !== 'function') return;
    try {
      await preview.ensurePortraitCosmetics?.(); // Lazy portrait assets must be ready before converting a newborn into the shared NPC profile.
      if (!canvas.isConnected || !canvas.closest('#romanceFamilyOverlay')) return; // Asset loading may outlive this naming dialog.
      const profile = preview.buildProfileFromNpcExport({
        name: 'dream_child',
        appearance: { speciesId: choice.speciesId, gender: choice.gender, bodyColors: choice.bodyColors, cosmetics: { ...(choice.cosmetics || {}) }, eyeLook: choice.eyeLook },
        equippedCosmetics: [...(choice.equippedCosmetics || [])],
        appliedDyes: { ...(choice.appliedDyes || {}) },
      });
      if (!profile) return;
      const rendered = await renderChathead(canvas, profile); // The shared renderer crops the finished portrait into the small icon square.
      if (!rendered || !canvas.isConnected || !canvas.closest('#romanceFamilyOverlay')) return;
      const pixels = canvas.getContext('2d', { willReadFrequently: true })?.getImageData(0, 0, canvas.width, canvas.height)?.data; // Visible alpha distinguishes a real chathead from a renderer that returned true with a blank crop.
      let hasPortrait = false; // Only an actually painted newborn can replace the naming prompt's emoji fallback.
      for (let i = 3; i < (pixels?.length || 0); i += 4) {
        if (pixels[i] >= 8) { hasPortrait = true; break; }
      }
      if (hasPortrait) {
        canvas.hidden = false;
        if (fallback) fallback.hidden = true;
      }
    } catch (error) { console.warn('[RomanceFamily] child chathead failed; using emoji fallback', error); }
  }

  // The dream is the real character creator (HobunjiOnboarding.openCreator):
  // species/subspecies, gender, every cosmetic slot, body colors, clothing
  // and dyes, with the to-scale 3D preview showing child proportions. The
  // child is named later, when Father Hunundi brings them to the door.
  let dreamLock = null;
  function openDreamPicker(onDone) {
    const creator = window.HobunjiOnboarding;
    if (!creator?.openCreator) { console.warn('[RomanceFamily] character creator unavailable for the dream child'); return false; }
    dreamLock?.release?.();
    dreamLock = window.CharacterActionLocks?.acquire?.({ owner: 'romance-dream-child', reason: 'Dreaming of a child', participants: [{ id: 'player', channels: ['movement', 'tools', 'actions'] }] }) || null;
    if (document.pointerLockElement) { try { document.exitPointerLock(); } catch (_) {} }
    const opened = creator.openCreator({
      mode: 'dreamChild',
      child: true,
      hideName: true,
      title: '🌙 You dream of a child…',
      subtitle: 'In the dream they are so clear. Who do you see?',
      confirmLabel: '☀️ Wake up',
      hint: 'You will name them when you meet.',
      speciesId: H.playerAppearance().speciesId || 'mao-ao',
      gender: Math.random() < 0.5 ? 'male' : 'female',
      onComplete: result => {
        dreamLock?.release?.();
        dreamLock = null;
        const appearance = result?.appearance || {};
        onDone?.({
          speciesId: appearance.speciesId || 'mao-ao',
          gender: appearance.gender === 'female' ? 'female' : 'male',
          bodyColors: appearance.bodyColors || null,
          cosmetics: { ...(appearance.cosmetics || {}) },
          ...(appearance.eyeLook ? { eyeLook: appearance.eyeLook } : {}),
          equippedCosmetics: [...(result?.equippedCosmetics || [])],
          appliedDyes: { ...(result?.appliedDyes || {}) },
        });
      },
    });
    if (!opened) { dreamLock?.release?.(); dreamLock = null; }
    return opened;
  }

  function randomName(speciesId, gender) {
    try { return window.BanditNameForge?.generateCulturalIdentity?.({ speciesId, gender })?.givenName || ''; } catch (_) { return ''; }
  }
  function openNamingPrompt(baby, onDone) {
    const root = openOverlay(`
      <h2 class="rf-name-heading"><span class="rf-name-portrait"><canvas width="200" height="200" hidden role="img" aria-label="Your baby's portrait" data-rf-preview></canvas><span class="rf-name-fallback" aria-hidden="true">👶</span></span><span>Name your ${baby.gender === 'female' ? 'daughter' : 'son'}</span></h2>
      <p>What will you call them?</p>
      <input type="text" maxlength="32" autocomplete="off" spellcheck="false" data-ctrl-default data-rf-name value="${randomName(baby.speciesId, baby.gender).replace(/"/g, '')}">
      <div class="rf-actions"><button data-rf-random>Random</button><button class="rf-primary" data-rf-done>Name them</button></div>`);
    const input = root.querySelector('[data-rf-name]');
    renderPreview(root.querySelector('[data-rf-preview]'), baby);
    root.querySelector('[data-rf-random]').addEventListener('click', () => { input.value = randomName(baby.speciesId, baby.gender) || input.value; });
    const done = () => {
      const name = input.value.trim() || randomName(baby.speciesId, baby.gender) || 'Little One';
      closeUi();
      onDone?.(name);
    };
    root.querySelector('[data-rf-done]').addEventListener('click', done);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') done(); });
    setTimeout(() => input.focus(), 50);
  }


  // One read-only source for Dev Companion family timing; game events still own scheduling/delivery.
  function devArrivalPanel() {
    const spouse = R?.getSpouse?.(); // Identifies the current marriage, not a plan from a previous spouse.
    const plan = fam.pregnancy?.spouseId === spouse?.npcId ? fam.pregnancy : null; // Only the current spouse's plan can be upcoming.
    const today = H.rawDay(); // Same raw in-game day used by the actual sleep and birth gates.
    const savedDay = value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : null; // Saved milestone parser: missing dates must never become raw day zero.
    const daysLeft = target => Math.max(0, target - today); // Count only whole in-game days remaining on each companion state poll.
    const dateLabel = target => target == null ? 'Not recorded' : window.CalendarSystem?.formatCalendarDateFull?.(target) || `Game day ${target}`; // Civil date when available; avoid fabricating absent dates.
    const rows = [['Spouse', spouse?.npcId ? H.npcName(spouse.npcId) : 'None']]; // Shared first row across every arrival state.

    if (fam.pendingBaby) {
      const adopted = fam.pendingBaby.origin === 'adopted'; // Distinguishes a doorstep adoption from a biological birth.
      const arrivalDay = savedDay(fam.pendingBaby.bornRawDay); // A malformed legacy date must not be shown as an actual birthday.
      return {
        summary: adopted ? 'Adopted baby arrived' : 'Baby arrived',
        rows: [...rows, ['Status', 'Awaiting newborn naming'], ['Arrival date', dateLabel(arrivalDay)]],
        note: arrivalDay == null
          ? 'A newborn is awaiting a name, but this save has no valid recorded arrival day.'
          : 'The child has arrived. Complete the naming prompt; its original arrival date is already saved.',
      };
    }
    if (fam.pendingAdoption) {
      const doorstep = window.DoorstepVisits; // Shared provider owns the real visitor lifecycle and any spawn failure.
      const atDoor = doorstep?.activeVisitKey?.() === 'romance_adoption'; // Detects a visitor who actually spawned, not merely a queued provider.
      const attempt = atDoor ? null : doorstep?.debugSnapshot?.()?.lastSpawnAttempt; // Read only while queued to keep the regular state poll inexpensive.
      const failedAttempt = attempt?.key === 'romance_adoption' && attempt.reason && attempt.reason !== 'Spawned successfully.' ? String(attempt.reason) : null; // Last matching failure only; unrelated visitors do not affect this family status.
      return {
        summary: atDoor ? 'Adoption visitor at farmhouse' : 'Adoption visit queued',
        rows: [...rows, ['Visitor', 'Father Hunundi'], ['Arrival', atDoor ? 'Waiting outside the farmhouse' : 'Next eligible farmhouse exit'], ...(failedAttempt ? [['Last spawn attempt', failedAttempt]] : [])],
        note: atDoor
          ? 'Speak to Father Hunundi and complete the conversation. Leaving early keeps the visit pending.'
          : 'Exit the farmhouse into the farm to trigger this visit. There is no fixed arrival time; unavailable NPC or doorway placement can delay it.',
      };
    }
    if (!spouse) return { summary: 'No family arrival scheduled', rows, note: 'Family arrivals are planned after marriage.' };
    if (!plan || plan.born) return { summary: 'No family arrival currently scheduled', rows, note: 'No birth, adoption dream, or visitor is pending. The family system schedules the next eligible plan during its normal tick.' };
    const kind = String(plan.kind || ''); // Validate old or incomplete saves before interpreting a birth as a dream or vice versa.
    if (!['adoption', 'spouse_live', 'player_live', 'spouse_egg', 'player_egg'].includes(kind)) return {
      summary: 'Family arrival plan needs attention', rows: [...rows, ['Plan kind', kind || 'Missing']],
      note: 'The saved plan has an unrecognized event type; no reliable birth/adoption estimate can be shown.',
    };
    const due = savedDay(plan.dueRawDay); // Authoritative earliest eligible day used by the actual sleep handler.
    if (due == null) return {
      summary: 'Family arrival date unavailable', rows: [...rows, ['Plan kind', kind]],
      note: 'The saved family plan has no valid due day. Check the saved plan before relying on an arrival countdown.',
    };

    if (kind === 'adoption') {
      const mailDay = savedDay(plan.announceRawDay); // Same authored calendar day as pregnancy or egg announcement.
      const mailStatus = plan.adoptionMailScheduled ? (fam.adoptionMailOutbox.length ? 'Queued for retry' : 'Sent to courier') : mailDay == null ? 'Not recorded' : dateLabel(mailDay);
      const earliest = Math.max(due, savedDay(plan.nextDreamRawDay) ?? due); // Postponements affect dreams, not wedding or birth dates.
      const remaining = daysLeft(earliest); // Zero means eligible for a farmhouse sleep, not that the visitor has appeared.
      return {
        summary: remaining ? `Adoption dream in ${remaining} game day${remaining === 1 ? '' : 's'}` : 'Adoption dream eligible',
        rows: [...rows, ['Hunundi letter', mailStatus], ['Earliest dream', dateLabel(earliest)], ['Time remaining', remaining ? `${remaining} game day${remaining === 1 ? '' : 's'}` : 'Ready for farmhouse sleep'], ['Visit', 'After accepting the dream and creating the child']],
        note: 'Sleep in the farmhouse on or after the eligible day to receive the dream. Accept it and finish the child creator; Father Hunundi then visits on a farmhouse exit.',
      };
    }

    const remaining = daysLeft(due); // Overdue deliveries remain due until the required sleep.
    const event = kind.endsWith('_egg') ? 'Egg hatching' : 'Birth'; // Same types resolved by ensurePlan.
    const announceDay = savedDay(plan.announceRawDay); // Announcement may be delayed for NPC proximity, independently of the delivery day.
    const announcement = plan.announced ? 'Announced' : announceDay == null ? 'Date not recorded' : today >= announceDay ? 'Eligible; announcement pending' : dateLabel(announceDay);
    return {
      summary: remaining ? `${event} due in ${remaining} game day${remaining === 1 ? '' : 's'}` : `${event} due — sleep required`,
      rows: [...rows, ['Event', event], ['Announcement', announcement], ['Earliest arrival', dateLabel(due)], ['Time remaining', remaining ? `${remaining} game day${remaining === 1 ? '' : 's'}` : 'Due now'], ['Delivery trigger', 'Farmhouse sleep on or after the due date']],
      note: 'Births and hatching happen on the first qualifying farmhouse sleep, not automatically when the clock reaches the due date.',
    };
  }
  function devResidentSocialPanel() {
    const roster = window.FarmAccess?.otherHouseholds?.() || [], rows = [];
    const groups = (window.FamilyKidClique?.snapshot?.() || []).filter(group => group.household?.startsWith('resident:'));
    const block = H.rawDay() + ':' + Math.floor(H.clockHour()/2) + ':'; // The same represented visit block used by the cached logical targets.
    for (const household of roster) {
      const spouse = household.romance.spouse?.npcId;
      const label = spouse ? H.npcName(spouse) : household.characterId;
      const children = Array.isArray(household.romance.family?.children) ? household.romance.family.children.filter(Boolean) : [];
      const names = new Map(children.map(child => [child.id, child.name || child.id]));
      const plan = offlineTownTargets.get(household.characterId);
      const destination = plan?.key?.startsWith(block) ? (deps().getCurrentArea?.() === 'town' && plan.peer || plan.target) : null;
      if (destination) rows.push([label + ' · village rendezvous', `${destination.activity} (${destination.c}, ${destination.r})`]);
      for (const group of groups) if (group.household === 'resident:' + household.characterId) {
        rows.push([label + ' · play leader', `${names.get(group.leader) || group.leader}: ${group.members.map(id => names.get(id) || id).join(', ')}`]);
      }
      for (const id of [spouse, ...names.keys()].filter(Boolean)) {
        const walker = H.findWalker(id), target = walker?.currentScheduleTarget;
        rows.push([names.get(id) || label, walker?.area === deps().getCurrentArea?.() && target
          ? `${target.activity || 'Following schedule'} → ${target.area || walker.area}` : 'No observed schedule target']);
      }
    }
    return { summary: `${roster.length} resident households · ${groups.length} live sibling groups`, rows,
      note: 'Read-only: cached village meeting places and observed NPC targets. Opening this panel does not route, spawn or pay a resident.' };
  }
  function registerDevCompanionPanel() {
    window.DevCompanion?.registerPanel?.({
      id: 'family-arrivals',
      title: '👶 Family arrivals',
      order: 25,
      when: () => window.__hobunjiGameStarted === true && !!R && !!H,
      render: devArrivalPanel,
    });
    window.DevCompanion?.registerPanel?.({
      id: 'resident-family-social',
      title: 'Resident family social life',
      order: 26,
      when: () => window.__hobunjiGameStarted === true && !!H && !!window.FarmAccess?.otherHouseholds?.().length,
      render: devResidentSocialPanel,
    });
  }

  // ── Inactive resident lifecycle (authoritative clock edges only) ───────
  function stageInactiveFamilyLifecycle(world, activeId, day, characters, simulateNight = true) {
    const changes = [];
    if (!H || !Number.isSafeInteger(day) || day < 0) return changes;
    for (const { characterId, homeId, romance } of window.FarmMembership.otherHouseholds(world, activeId)) {
      if (homeId && !window.HousePieces?.cabinForHome?.(homeId)) continue;
      const spouse = romance.spouse;
      const family = romance.family || defaultFamily(); // Same member-owned family record, never swap the live singleton.
      const events = [];
      if (!Array.isArray(family.children)) family.children = [];
      if (spouse?.npcId) {
        if (discardCappedPlan(family, spouse.npcId)) events.push('child-cap');
        const you = H.appearanceOf(characters?.find(character => character.id === characterId));
        const them = H.npcAppearance(spouse.npcId);
        if (parentsReady(you, them) && !family.pendingBaby && !family.pendingAdoption) {
          let plan = family.pregnancy;
          if (!plan || plan.spouseId !== spouse.npcId || (plan.born && !plan.awaitingChild)) {
            const next = familyPlanFor(family, spouse, you, them, day);
            if (next) { plan = family.pregnancy = next; events.push('plan'); }
          }
          if (plan?.spouseId === spouse.npcId && !plan.born && !plan.awaitingChild) {
            if (num(plan.dueRawDay, 0) - num(plan.announceRawDay, 0) === 84) {
              plan.dueRawDay = plan.announceRawDay + 28; events.push('legacy-dates');
            }
            if (correctFamilyPlanKind(plan, you, them)) events.push('plan-repaired');
            if (plan.kind === 'adoption') {
              if (stageAdoptionAnnouncement(family, plan, day)) events.push('adoption-letter');
              // Never consent to an adoption, dream or doorstep visit on the player's behalf.
            } else {
              if (!plan.announced && Number.isFinite(plan.announceRawDay) && day >= plan.announceRawDay) {
                plan.announced = true; recordParentEyes(plan, you, them); events.push('announced');
              }
              // The absent resident's own furnished home supplies the simulated night.
              // No other character's Sleep/Wait passage is attributed to them.
              if (simulateNight && Number.isFinite(plan.dueRawDay) && day >= plan.dueRawDay && H.bedSpot(homeId)) {
                family.pendingBaby = birthPending(plan, you, them, day); events.push('birth');
              }
            }
          }
        }
      }
      // A biological birth (or already accepted adoption) interrupted before
      // naming has a real permanent identity while absent. Keep the name choice pending.
      const baby = family.pendingBaby;
      if (baby?.speciesId && baby.gender && baby.otherParentId && !family.children.some(child => child.id === baby.childId)) {
        const child = childSaveRecord(baby, day);
        family.children.push(child);
        baby.childId = child.id;
        events.push('newborn-record');
      }
      for (const child of family.children) {
        if (!child?.id) continue;
        const phase = phaseOf(child, day);
        if (phase === 'basket' && !child.basketId) { child.basketId = nurseryBasketId(child.id,child.needsHouseholdNursery ? homeId : undefined); delete child.needsHouseholdNursery; events.push('nursery'); }
        // A physical player/spouse carry slot cannot exist in an absent session.
        // The simulated resident brings their following child safely home overnight.
        if (child.carryBy || child.followPlayer || child.carryPose) {
          child.carryBy = null; child.carryPose = null; child.followPlayer = false; child.carrySpot = null;
          events.push('care-return-home');
        }
      }
      if (events.length) {
        romance.family = family;
        changes.push({ characterId, events });
      }
    }
    // Only an established NPC pregnancy progresses in town. Unfulfilled
    // adoption plans or player-carried pregnancies stay paused.
    for (const household of window.FarmMembership.displacedHouseholds(world)) {
      const {characterId,romance} = household, family = romance.family;
      if (!family) continue;
      const events = [], plan = family.pregnancy;
      if (plan?.townPregnancy && plan.announced && !plan.born && !family.pendingBaby && !family.pendingAdoption
          && simulateNight && day >= plan.dueRawDay && hasChildSlot(family,romance.spouse.npcId)) {
        const you = plan.biologicalPlayerAppearance || H.appearanceOf(characters?.find(character => character.id === characterId));
        const them = H.npcAppearance(romance.spouse.npcId);
        if (parentsReady(you,them)) { family.pendingBaby = birthPending(plan,you,them,day); events.push('town-birth'); }
      }
      const baby = family.pendingBaby;
      if (baby?.speciesId && baby.gender && baby.otherParentId && !(family.children || []).some(child => child.id === baby.childId)) {
        const child = childSaveRecord({...baby,originalParentCharacterId:baby.originalParentCharacterId || characterId},day);
        family.children ||= []; family.children.push(child); baby.childId = child.id;
        const departure = world.members[characterId]?.departure;
        if (departure) departure.childIds = family.children.map(entry => entry.id);
        events.push('town-newborn-record');
      }
      if (events.length) changes.push({characterId,events});
    }
    return changes;
  }
  function reconcileInactiveNurseries(day) {
    const reconcile = deps().furniture?.reconcileOfflineBabyBasket; // Existing fixture renderer/placement owns physical nursery objects.
    if (!reconcile) return;
    for (const household of window.FarmAccess?.otherHouseholds?.() || []) {
      if (household.homeId && !window.HousePieces?.cabinForHome?.(household.homeId)) continue;
      for (const child of household.romance.family?.children || []) {
        if (child?.basketId && reconcile(child.id, phaseOf(child, day) === 'basket')) inactiveNurseryDirty = true;
      }
    }
    if (inactiveNurseryDirty && window.FarmEditor?.saveFarmLayout?.()) inactiveNurseryDirty = false;
  }
  function onInactiveClockHour(info) {
    const profile = window.__hobunjiPlayerProfile;
    if (!H || window.__hobunjiGameStarted !== true || !profile?.worldId || !profile.characterId ||
        window.CalendarSystem?.getClockAuthority?.() === 'guest' || !info?.source || !Number.isSafeInteger(info.day)) return;
    const morning = info.isMorning || info.hour === 6;
    if (!morning && !inactiveInitialPending && !inactiveDayRetry && !inactiveNurseryDirty) return;
    if (!window.FarmAccess?.otherHouseholds?.().length && !window.FarmAccess?.displacedHouseholds?.().length) { inactiveInitialPending = false; return; }
    try {
      if (morning || inactiveInitialPending || inactiveDayRetry) {
        const current = { day:info.day, simulateNight:!!morning };
        const work = inactiveDayRetry ? [inactiveDayRetry] : [current]; // Retry the precise represented morning, not an invented date.
        if (inactiveDayRetry && morning && (inactiveDayRetry.day !== current.day || !inactiveDayRetry.simulateNight)) work.push(current);
        for (const entry of work) {
          const result = window.WorldMetaStore?.runInactiveFamilyLifecycle?.(profile.worldId, profile.characterId, entry.day, entry.simulateNight);
          inactiveLifecycleDebug = { day:entry.day, ...result };
          inactiveDayRetry = result?.ok ? null : entry;
          if (!result?.ok) return;
          if (result.changes.length) window.FarmAccess?.invalidateOtherHouseholds?.();
        }
        inactiveInitialPending = false;
      }
      reconcileInactiveNurseries(info.day); // Never place/remove fixtures until the owning family data is durable.
      inactiveLifecycleDebug = { ...inactiveLifecycleDebug, nurseryLayoutPending:inactiveNurseryDirty };
    } catch (error) {
      inactiveLifecycleDebug = { day:info.day, ok:false, error:String(error?.message || error), nurseryLayoutPending:inactiveNurseryDirty };
      inactiveDayRetry ||= { day:info.day, simulateNight:!!morning };
    }
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────
  function tick() {
    if (!R || !H) return;
    registerDoorstep();
    updateOfflineChildren();
    window.FamilyKidClique?.prune?.(); // Existing lifecycle cadence; stale proximity groups cannot retain absent rigs.
    syncChildFriendships(); // Visitors also see roster changes after another household's birth or growth.
    window.FamilyBabyCare?.tickInactive?.(); // Visitors also observe the other residents' nursery care.
    if (window.FarmAccess?.hasHousehold?.() === false) return;
    const day = H.rawDay();
    if (lastRawDay !== null && day !== lastRawDay) onNewDay();
    lastRawDay = day;
    ensurePlan(); // Apply capacity before any pending announcement mail is dispatched.
    if (fam.adoptionMailOutbox.length && lastMailAttemptDay !== day) {
      lastMailAttemptDay = day;
      flushAdoptionMail();
    }
    maybeAnnounce();
    if (fam.pendingBaby && !pendingBabyPromptScheduled && !uiOverlay && !deps().isDialogueOpen?.()) promptPendingBaby();
    pruneVatWorkerPoses();
    for (const child of fam.children) updateChild(child);
    window.FamilyBabyCare?.tick?.(); // One lightweight family update, not a new per-frame character behavior.
    tickCarryRapport(); // Reuse the existing 250ms lifecycle tick; no extra interval or RAF.
    syncFrameSubscriber();
  }

  function init(romanceApi) {
    R = romanceApi;
    H = romanceApi.helpers;
    if (cfg().adoptionLetter) window.MailDelivery?.registerSeries?.(cfg().adoptionLetter);
    unsubscribeObservationXp?.();
    unsubscribeObservationXp = window.SkillSystem?.onAward?.(awardObservationXp) || null;
    window.NpcScheduling?.registerTargetOverride?.('romance-family-vat', activeVatScheduleOverride, 20); // Below festival ceremony priority (100).
    window.NpcScheduling?.registerTargetOverride?.('romance-family', scheduleOverride);
    window.FamilyKidClique?.init?.({ family: () => fam, helpers: H, phaseOf, observedArea: () => deps().isAreaSettled?.() === false ? undefined : deps().getCurrentArea?.() });
    window.addEventListener('hobunji-time-passage', onTimePassage);
    registerDoorstep();
    registerDevCompanionPanel();
    return api;
  }
  function serialize() {
    const saved = JSON.parse(JSON.stringify(fam));
    // The shared Burden slots are not serialized. Save a safe nearby landing for
    // a baby held in the wilderness so reloading never sends them back home.
    const carried = H?.rawDay ? saved.children.filter(c => c.carryBy === 'player') : [];
    const spot = carried.length && window.FamilyBabyFollow?.savedCarrySpot?.();
    for (const child of carried) {
      child.carryBy = null; child.carryPose = null; // Physical burden slots are not persisted.
      const canFollow = ['basket', 'toddler'].includes(phaseOf(child)) && !!spot;
      child.carrySpot = canFollow ? { ...spot } : null;
      child.followPlayer = canFollow;
    }
    return saved;
  }
  function restore(saved) {
    childSpawnRevision++;
    spawnRetryAt.clear();
    nurseryRetries.clear();
    offlineTownTargets.clear(); // Station identities never cross world/character restores.
    displacedTrips.clear(); // A restored world starts at its represented clock, not a previous journey.
    window.FamilyKidClique?.clear?.(); // Nor do temporary proximity groups.
    window.FamilyAgenda?.clearResidentOutings?.();
    for (const vatId of vatWorkerPoses.keys()) clearVatWorkerPose(vatId);
    closeUi(); // A naming/dream dialog belongs to the former character/world, not the one being loaded.
    window.FamilyBabyBurdens?.clear?.(); // A new world gets its own baby burden handles.
    window.FamilyBabyFollow?.clear?.();
    window.FamilyBabyCare?.clear?.(); // No childcare intervals leak across restored families.
    lastUsefulnessPopup = null;
    resetCarryRapport();
    lastCarryRapportGain = null;
    window.NpcFarmPlots?.invalidateFamilyChores?.(); // Old family claims cannot survive a world/character change.
    window.FamilyBabyAmbientVoice?.clear?.(); // Remove prior world child speech registrations.
    window.DewVats?.clearFamilyWorkers?.(); // Remove stale assignments before rehydrating the newly loaded family's vats.
    fam = saved && typeof saved === 'object'
      ? { ...defaultFamily(), ...saved, children: Array.isArray(saved.children) ? saved.children.map(child => ({ ...child })) : [] }
      : defaultFamily();
    if (!Array.isArray(fam.adoptionMailOutbox)) fam.adoptionMailOutbox = [];
    checkedLegacyPlan = null;
    lastMailAttemptDay = null;
    if (!fam.farmChores || typeof fam.farmChores !== 'object') fam.farmChores = { livestock: '', processing: {} }; // Legacy saves remain opt-in.
    for (const child of fam.children) {
      // Older saves may contain an unsaved hand/back slot; don't block ensureWalker on a nonexistent proxy.
      if (child.carryBy) { child.carryBy = null; child.carryPose = null; child.followPlayer = !!child.carrySpot && !!child.followPlayer; }
      if (!child.carrySpot || !window.FamilyBabyBurdens?.isAllowedArea?.(child.carrySpot.area)) {
        child.carrySpot = null; child.followPlayer = false;
      }
      if (H?.rawDay && phaseOf(child) === 'child') child.followPlayer = false;
    }
    delete fam.spouseVatId; // Retired adult vat jobs from older saves are discarded; clearFamilyWorkers above releases their runtime shifts.
    delete fam.spouseVatWorkerId; // No obsolete spouse vat ownership is written back on the next save.
    // Save migration: shorten an existing three-month gestation to one month. A pre-migration
    // save interrupted during newborn naming can retry delivery on the next farmhouse sleep.
    const plan = fam.pregnancy;
    if (plan && !plan.born && num(plan.dueRawDay, 0) - num(plan.announceRawDay, 0) === 84) plan.dueRawDay = plan.announceRawDay + 28;
    if (plan?.born && !fam.pendingBaby && !fam.pendingAdoption && !fam.children.some(child => child.otherParentId === plan.spouseId)) {
      plan.born = false; plan.awaitingChild = false;
    }
    pendingBabyPromptScheduled = false;
    clearAnnounceTimers();
    lastRawDay = null;
    inactiveDayRetry = null; inactiveInitialPending = true; inactiveNurseryDirty = false; inactiveLifecycleDebug = null;
    syncChildFriendships();
    for (const child of fam.children) registerChildDialogue(child);
  }
  function snapshot(options) {
    const spouseId = R?.getSpouse?.()?.npcId;
    const children = spouseId ? fam.children.filter(child => child.otherParentId === spouseId).length : 0; // Mobile readout includes adopted siblings.
    const limit = Math.floor(num(cfg().maxChildrenPerMarriage, 0));
    return {
      childCapacity: spouseId ? { children, limit, remaining: limit > 0 ? Math.max(0, limit - children - (fam.pendingAdoption || (fam.pendingBaby && !fam.children.some(child => child.id === fam.pendingBaby.childId)) ? 1 : 0)) : null } : null,
      pregnancy: fam.pregnancy ? { ...fam.pregnancy } : null,
      inactiveLifecycle: inactiveLifecycleDebug, // Existing mobile family diagnostics expose detached day results and pending layout recovery.
      displacedChildren: [...displacedTrips].map(([id,trip])=>({id,household:trip.owner,destination:trip.area,from:trip.from,changedAtHour:trip.at})), // Transient routing readout, not additional world state.
      pendingAdoption: !!fam.pendingAdoption,
      adoptionMailOutbox: [...fam.adoptionMailOutbox], // Mobile diagnostics: pending enqueue, separate from courier flight.
      pendingBaby: !!fam.pendingBaby, // Mobile diagnostics reveal a naming prompt waiting to resume after reload.
      spouseUsefulness: R?.getSpouse?.()?.npcId ? usefulnessInfo(R.getSpouse().npcId) : null,
      lastUsefulnessPopup,
      carryRapport: { minutesPerPoint: CARRY_RAPPORT_MINUTES / CARRY_RAPPORT_POINTS, minutesPerAward: CARRY_RAPPORT_MINUTES, pointsPerAward: CARRY_RAPPORT_POINTS, lastGain: lastCarryRapportGain, active: [...carryRapport].map(([id, session]) => ({ id, minutes: session.minutes })) },
      babyFollow: window.FamilyBabyFollow?.snapshot?.() || null,
      ...(options?.includeSocial ? { // Only the explicit romance diagnostic needs these allocations; ordinary family queries don't.
        kidGroups: window.FamilyKidClique?.snapshot?.() || [],
        residentTownVisits: [...offlineTownTargets].map(([id, entry]) => ({ characterId:id, block:entry.key, target:entry.target, peer:entry.peer })),
      } : {}),
      babyCare: window.FamilyBabyCare?.snapshot?.() || [], // Mobile debug rows show arms/back/basket and current shift.
      babyBurdens: window.FamilyBabyBurdens?.snapshot?.() || null, // Mobile shows proxy geometry, reverse-art policy and parent scene without devtools.
      children: fam.children.map(child => ({ id: child.id, name: child.name, speciesId: child.speciesId, gender: child.gender, origin: child.origin, ageDays: ageDays(child), phase: phaseOf(child), carrySpot: child.carrySpot || null, carrying: window.FamilyBabyBurdens?.carrying?.(child.id) || false, toddlingFooting: toddlingFooting(child), vatId: child.vatId, vatStomping: vatWorkerPoses.get(child.vatId)?.childId === child.id, usefulness: usefulnessInfo(child.id) || (phaseOf(child) === 'basket' ? { level: num(child.usefulnessLevel, 1), xp: num(child.usefulnessXp, 0), observationRate: BABY_OBSERVATION_XP_RATE } : null), spawned: !!walkerFor(child) })), 
    };
  }

  const api = {
    init, tick, serialize, restore, snapshot, setVatWorkerPose, clearVatWorkerPose, retargetVatAssignments,
    spouseTargetOverride, commandOptionsFor, spouseHoldingEgg, isBasketBaby, parentTitleFor, isCarryFollowing, isProtectedFamilyChild, isFamilyWorkUnavailable, releaseCarryFollow, babyAmbientSound, voiceAgePhase,
    careContext: () => ({ family: fam, helpers: H, romance: R, phaseOf, walkerFor, basketObject, persist: () => H.persist() }), // One source of family state for childcare.
    usefulnessInfo, awardWork, rollWorkQuality, awardObservationXp, resetCarryRapportFor, familyChores, setFamilyChore, familyProgress, retargetProcessingAssignment,
    isAssignedToVat: id => fam.children.some(child => child.id === id && phaseOf(child) !== 'basket' && !!child.vatId), // Only non-infant children can reserve vats and interrupt family plot claims.
    openDreamPicker, openNamingPrompt, createChild,
    setChildEyeLook, childEyes: id => { const child = fam.children.find(entry => entry.id === id); return child ? { speciesId: child.speciesId, gender: child.gender, eyeLook: child.eyeLook } : null; },
    wardrobeRecordFor: id => { const child = fam.children.find(entry => entry.id === id); return child ? childRecord(child) : null; }, // Offscreen children still have identity/clothing for their family chest.
    isWardrobeChild: id => fam.children.some(child => child.id === id), // Fast per-frame physical wardrobe targeting avoids allocating a full family snapshot.
    wardrobeChildName: id => fam.children.find(child => child.id === id)?.name || null, // The interaction label follows a renamed child without querying the full family snapshot.
    savedMealEaters, awardSavedWork, rollWorkQualityForLevel, vatEfficacy: () => num(cfg().vatEfficacyMultiplier, 2), stageInactiveFamilyLifecycle, onInactiveClockHour,
    _test: { finishPendingBaby, childTree, tickCarryRapport, resolveKind, resolveKindFor, inheritedSpecies, maybeAnnounce, completeDream, migrateFamilyPlan, flushAdoptionMail, mixedColors, nearColors, phaseOf, toddlingFooting, childVisitDay, childTownTarget, childTarget, childRecord, offlineChildTarget, updateOfflineChildren, onTimePassage, postponeDream, openDreamDecision, syncChildFriendships, syncChildAmbientGreetings, getFamily: () => fam },
  };
  window.RomanceFamily = api;
})();
