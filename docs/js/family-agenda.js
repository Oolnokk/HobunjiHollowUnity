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
  function observes(tradition) {
    const helpers = window.RomanceSystem?.helpers, id = spouseId();
    if (!id) return false;
    const couple = [helpers?.playerAppearance?.(), helpers?.npcAppearance?.(id)];
    return couple.some(person => TRADITIONS[tradition]?.includes(person?.speciesId));
  }

  // Anan, midnight to 03:00: the window of the temple's Spirit Communion layout.
  function communionNow() {
    const calendar = window.CalendarSystem, hour = Number(calendar?.getHour?.());
    return hour >= 0 && hour < 3 && calendar?.currentWeekdayName?.() === 'Anan';
  }
  // The spouse's weekly event: a place to be, { festival: true } to leave them to
  // the festival's own schedule, or null. Children tag along with the spouse.
  function weeklyEvent(rec) {
    if (communionNow() && observes('communion')) {
      const spot = window.SpouseSocialLife?.destinationFor?.('communion');
      if (spot) return { ...spot, activity: 'attending Spirit Communion', familyEvent: 'communion' };
    }
    const service = window.NpcCommunitySchedules?.resolveTarget?.(rec); // Also covers a visitor-era schedule (Jubmir) that would keep them away.
    if (service) return service;
    return window.FestivalSystem?.festivalHours?.() ? { festival: true } : null;
  }
  function busy(id) {
    if (window.FamilyMeals?.targetFor?.({ id })) return true;
    if (id !== spouseId()) return !!window.FamilyKidClique?.eventTarget?.({ id, isChild: true });
    const rec = record(id);
    return communionNow() && observes('communion') || !!window.FestivalSystem?.festivalHours?.() || !!(rec && window.NpcCommunitySchedules?.activeForNpc?.(rec));
  }
  window.FamilyAgenda = Object.freeze({ weeklyEvent, busy, communionNow, observes });
})();
