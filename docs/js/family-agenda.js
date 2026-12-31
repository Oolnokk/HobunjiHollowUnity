// What the household puts first: 1. meals, 2. weekly events (Spirit Communion,
// Temple Service, festivals), 3. farmwork, 4. play or the pre-marriage schedule.
// romance-system.js (spouse) and romance-family.js (children) resolve targets in
// that order; busy() lets farmwork drop claims while 1 or 2 applies.
// The two spouses set the household's traditions: if either is of a people that
// keeps one, the whole family does, whatever the children's species.
(() => {
  'use strict';
  const spouseId = () => window.RomanceSystem?.getSpouse?.()?.npcId;
  const record = id => window.NpcActivityPlanner?.walkerFor?.(id)?.rec;

  const TRADITIONS = Object.freeze({ communion: ['engh-sho'] });
  const residentOutingDestinations = new Map(); // One station resolution per resident/represented evening and station revision.
  function observes(tradition, household = null) {
    const helpers = window.RomanceSystem?.helpers, id = household ? household.romance?.spouse?.npcId : spouseId();
    if (!id) return false;
    // Detached clock transactions may pass the minimal saved roster; use its
    // cached resident identity, never the loaded player's appearance.
    const cached = household && window.FarmAccess?.otherHouseholdNpc?.(id)?.household;
    const species = household?.residentSpeciesId || (cached?.characterId === household?.characterId ? cached?.residentSpeciesId : null);
    const couple = [household ? { speciesId: species } : helpers?.playerAppearance?.(), helpers?.npcAppearance?.(id)];
    return couple.some(person => TRADITIONS[tradition]?.includes(person?.speciesId));
  }

  // Anan, midnight to 03:00: the window of the temple's Spirit Communion layout.
  function communionNow() {
    const calendar = window.CalendarSystem, hour = Number(calendar?.getHour?.());
    return hour >= 0 && hour < 3 && calendar?.currentWeekdayName?.() === 'Anan';
  }
  // The spouse's weekly event: a place to be, { festival: true } to leave them to
  // the festival's own schedule, or null. Children tag along with the spouse.
  function weeklyEvent(rec, household = null) {
    const pregnancy = household?.romance?.family?.pregnancy;
    if (pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '')) return null; // A spouse keeping an egg warm cannot lead a family outing.
    if (communionNow() && observes('communion', household)) {
      const spot = window.SpouseSocialLife?.destinationFor?.('communion', household);
      if (spot) return { ...spot, activity: 'attending Spirit Communion', familyEvent: 'communion' };
    }
    const service = window.NpcCommunitySchedules?.resolveTarget?.(rec); // Also covers a visitor-era schedule (Jubmir) that would keep them away.
    if (service) return service;
    return window.FestivalSystem?.festivalHours?.() ? { festival: true } : null;
  }
  // Occasional non-romantic evening visits for a resident family with free
  // time. Deterministic by saved member/day; no persistent outing or date.
  function isResidentOutingArea(area) {
    return area === 'town' || area === 'map_i_inn' || area === 'map_i_carpenters';
  }
  function residentOuting(household) {
    const id = household?.romance?.spouse?.npcId, H = window.RomanceSystem?.helpers;
    if (!id || !H || (household.homeId && window.HousePieces?.cabinForHome?.(household.homeId)?.stage !== 'built')) return null;
    const hour = H.clockHour?.(), day = H.rawDay?.(), rules = H.cfg?.()?.family?.residentOuting || {};
    const start = Math.max(19, Number(rules.startHour ?? 19)), end = Math.min(20, Number(rules.endHour ?? 20));
    if (!Number.isFinite(day) || !(hour >= start && hour < end) || window.WaterSystem?.isTownFloodEmergency?.()
        || (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01) return null;
    const chance = Math.max(0, Math.min(100, Number(rules.visitPercent ?? 35)));
    if (!(H.hashInt?.(`resident-outing:${household.characterId}:${day}`) % 100 < chance)) return null;
    const family = household.romance.family || {}, pregnancy = family.pregnancy;
    if (pregnancy?.announced && !pregnancy.born && /_egg$/.test(pregnancy.kind || '')) return null;
    if ((Array.isArray(family.children) ? family.children : []).some(child => child?.id && window.RomanceFamily?.isBasketBaby?.(child.id))
        && !window.FamilyBabyCare?.canResidentOuting?.(household)) return null; // One real nursery and one available caregiver; never leave an infant behind.
    const rec = H.npcRecord?.(id) || { id };
    if (weeklyEvent(rec, household) || window.NpcFarmPlots?.inactiveTargetFor?.(rec, household)
        || window.NpcFollowing?.isCompanion?.(id) || window.RomanceSystem?.isOnDateWith?.(id) || window.RomanceWedding?.holds?.(id)) return null;
    const kind = id === 'nashka_khibu' ? 'family' : 'inn';
    const key = `${day}:${id}:${household.homeId}:${window.NpcScheduling?.getTargetRevision?.() || 0}`;
    const cached = residentOutingDestinations.get(household.characterId);
    if (cached?.key === key) return cached.target;
    const target = window.SpouseSocialLife?.destinationFor?.(kind, household);
    const outing = target && isResidentOutingArea(target.area) ? { ...target, familyOuting: kind, activity: kind === 'family' ? 'visiting relatives' : 'spending time at the inn' } : null;
    residentOutingDestinations.set(household.characterId, { key, target: outing });
    return outing;
  }
  function busy(id) {
    if (window.FamilyMeals?.targetFor?.({ id })) return true;
    if (id !== spouseId()) return !!window.FamilyKidClique?.eventTarget?.({ id, isChild: true });
    const rec = record(id);
    return communionNow() && observes('communion') || !!window.FestivalSystem?.festivalHours?.() || !!(rec && window.NpcCommunitySchedules?.activeForNpc?.(rec));
  }
  function savedEventBusy(household, workerId) {
    const spouse = household?.romance?.spouse?.npcId;
    if (!spouse || !workerId || (workerId !== spouse && !household.romance.family?.children?.some(child => child?.id === workerId))) return false;
    const rec = window.RomanceSystem?.helpers?.npcRecord?.(spouse) || { id: spouse };
    return !!weeklyEvent(rec, household); // Weekly gatherings outrank both live and detached farmwork.
  }
  window.FamilyAgenda = Object.freeze({ weeklyEvent, residentOuting, isResidentOutingArea, clearResidentOutings: () => residentOutingDestinations.clear(), busy, savedEventBusy, communionNow, observes });
})();
