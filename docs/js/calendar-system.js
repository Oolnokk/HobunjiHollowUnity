(() => {
  'use strict';

  // Khymeryyan civil calendar (day/week/month/year derivations + regional
  // seasons), Calendar tab UI, player-facing time passage, and THE WORLD CLOCK:
  // the one place that moves `calendar.day`/`calendar.time01` forward. game.js
  // registers its hour/day world effects as handlers (registerClockHandlers);
  // every writer (natural frame tick, Sleep/Wait, dev skips, blackout and other
  // forced skips) calls advanceClock/tickNatural, and loads/resets/debug jumps
  // call restoreClock (see the "World clock" section). This module owns the
  // civil epoch, date/time formatting and the sleep/wait menu.
  //
  // calendar.day remains the world's monotonic gameplay day counter. Game
  // day 1 intentionally stays Waxingheat 1 at the existing time01, but the
  // civil year now starts on Firstrise 1. The first 84 civil days of 1154
  // AoT therefore predate the playable opening. Regional weather seasons
  // retain their old absolute-world-day phase so moving New Year does not
  // silently rotate Stormtide/Deadgrass/Longpour/Coldmuck.
  let deps = null;

  const WEEKDAY_NAMES = ['Anan', 'Hronu', 'Kruru', 'Muunu', 'Naru', 'Tothu', 'Uung']; // Used by every weekday/date formatter; raw game day 1 remains Anan.
  const DAYS_PER_WEEK = WEEKDAY_NAMES.length; // Used by civil and regional week derivations.
  const WEEKS_PER_YEAR = 48; // Used by the 336-day civil year and wrapped regional-season week math.
  const YEAR_LENGTH_DAYS = DAYS_PER_WEEK * WEEKS_PER_YEAR; // Used by civil-year and Tothal-cycle rollover math.
  const DAYS_PER_MONTH = 28; // Used by all 12 equal-length civil months and the Calendar tab grid.
  const DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS = 24; // Author default; used by festival-safe recurrence and incompatible overrides.
  const FIRST_AOT_YEAR = 1154; // Used only for the player-facing AoT era number; Tothal's deterministic seed cycle stays 1-based internally.
  const MONTH_NAMES = [
    'Firstrise', 'Secondrise', 'Thirdrise',         // Spring — civil year begins here.
    'Waxingheat', 'Highheat', 'Waningheat',         // Summer.
    'Firstfall', 'Secondfall', 'Thirdfall',         // Fall.
    'Shallowfrost', 'Deepfrost', 'Pouringfrost',   // Winter.
  ]; // Used by named-date formatting and the Calendar tab.
  const GAME_START_MONTH_INDEX = 3; // Used by civilDayOffset() so raw game day 1 remains Waxingheat 1.
  const GAME_START_CIVIL_DAY_OFFSET = GAME_START_MONTH_INDEX * DAYS_PER_MONTH; // Used by every civil year/month derivation.

  // The represented day is a full 24-hour cycle that rolls over at MORNING_HOUR
  // (06:00 → 06:00; time01 0..1). It used to be reached by three stacked
  // time01 accessors (game.js 288 s/day x 3/7 here x 2/3 in sky-dome.js); the
  // product was consolidated into one constant. The current rate is 1440 real seconds per represented day at 1x, i.e.
  // 60 s per represented hour. There are no accessors any more, so nothing has
  // to guess whether a write was a "natural frame tick" or an explicit skip.
  const FULL_DAY_HOURS = 24; // Represented hours per time01 unit (MORNING_HOUR..MORNING_HOUR+24).
  const TARGET_DAY_LENGTH_SECONDS = 1440; // Real seconds per represented day at normal clock speed; also reported as constants.TARGET_DAY_LENGTH_SECONDS.
  const CLOCK_EPSILON_MINUTES = 1e-6; // Absorbs float dust so an advance that lands on an hour edge is counted as reaching it exactly once.
  const PLAYER_ACTION_LOCK_ID = 'player'; // Used while the sleep/wait modal or iris transition owns input.
  const MAX_PASSAGE_HOURS = 16; // Used by the shared duration selector; matches the game's represented 6:00→22:00 clock span.
  const TIME_PASSAGE_FIRST_TICK_MS = 1000; // Used so the first fully-black countdown hour remains visible for one complete real second.
  const TIME_PASSAGE_TICK_DECAY = 0.8; // Used to shorten each subsequent countdown interval by exactly 20 percent.

  // Regional seasons: Northwestern Tanka. These are deliberately anchored to
  // raw world-day weeks, not civil day-of-year, preserving the opening
  // Stormtide phase even though Firstrise is now New Year.
  // Coldmuck keeps the existing leaf tint but overrides the grass substrate: Deadgrass HSL, +3° hue and -0.03 lightness.
  const seasons = [
    { name: 'Stormtide', emoji: '⛈️', rainChance: 0.35, stormChance: 0.30, startWeek: 47, endWeek: 14, grassColor: new THREE.Color().setHSL(108 / 360, 0.58, 0.28), grassDensity: 1.00 },
    { name: 'Deadgrass', emoji: '☀️', rainChance: 0.06, stormChance: 0.01, startWeek: 15, endWeek: 22, grassColor: new THREE.Color().setHSL(45 / 360, 0.40, 0.34), grassDensity: 0.40 },
    { name: 'Longpour', emoji: '🌧️', rainChance: 0.70, stormChance: 0.05, startWeek: 23, endWeek: 38, grassColor: new THREE.Color().setHSL(122 / 360, 0.55, 0.22), grassDensity: 1.00 },
    { name: 'Coldmuck', emoji: '🌬️', rainChance: 0.12, stormChance: 0.10, startWeek: 39, endWeek: 46, grassColor: new THREE.Color().setHSL(165 / 360, 0.15, 0.46), grassSurfaceColor: new THREE.Color().setHSL(48 / 360, 0.40, 0.31), grassDensity: 0.45, hideGrassBillboards: true },
  ]; // Used by weather/season display and existing regional simulation callers.

  let devTimeSpeed = 1; // Companion-only natural clock multiplier; reload restores the normal player pace.
  let _timePassageUi = null; // Populated by buildTimePassageUi(); reused by both Sleep and seated Wait.
  let _timePassageKind = null; // 'sleep'|'wait'; used by shared modal copy/confirm text and sleep-only resource restoration.
  let _passageRunning = false; // Keeps cancellation from releasing the clock/input lock during the iris transition.
  let _passageCancelled = false; // Stops the hourly loop before its next clock write.
  let _passageElapsedHours = 0; // Reports the actual elapsed duration after early cancellation.
  let _selectedPassageHours = 1; // Used by duration controls and the live target-date preview.
  let _passageContext = null; // { bed } handed to openTimePassage by whoever initiated it (the bed interactable); frozen into the participant record at confirmation.
  let _timePassageLock = null; // CharacterActionLocks handle held while the open modal/transition owns player input.
  let _passagePreviewTimer = 0; // Interval id used to keep the modal's current-time line live while open.
  let _syncingSeatedWait = false; // MutationObserver recursion guard while injecting Action 2's seated Wait button.
  let _seatedWaitPointerId = null; // Mouse pointer currently armed to open seated Wait on release.
  let _seatedWaitContextMenuTimer = 0; // Clears the short browser-context-menu suppression window after a seated right-click.
  const _interceptedDesktopHolds = { // Used to preserve E/Q tap-vs-hold selection behavior while Sleep/Wait intercept those keys.
    e: { down: false, held: false, timer: 0, kind: 'sleep', arc: 'tool' },
    q: { down: false, held: false, timer: 0, kind: 'wait', arc: 'item' },
  };

  function debugLog(message, level = 'info') {
    const log = window.__farmLog || ((text) => console.log(text)); // Used to route time diagnostics into the existing mobile-visible debug log.
    try { log(`[time] ${message}`, level); }
    catch { console.log(`[time] ${message}`); }
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    // The live clock is the full 24-hour cycle (sky-dome.js used to rewrite NIGHT_HOUR in a
    // CalendarSystem.init patch). Other modules read NIGHT_HOUR from this same deps object.
    deps.NIGHT_HOUR = morningHour() + FULL_DAY_HOURS;
    bindMonthNav();
    installTimePassageRuntime();
    registerDevCompanionPanel();
    debugLog('Sleep/Wait tap actions trigger on input release; hold selectors remain press-driven');
    debugLog(`calendar epoch ready: game day 1 = Waxingheat 1, ${FIRST_AOT_YEAR} AoT; Firstrise 1 begins each civil year`);
    debugLog(`Tothal cycle ${tothalCycle()} (every ${getTothalSchedule().intervalDays} days) in ${aotYearNumber()} AoT; deterministic y${tothalCycle()} seed`);
    debugLog(`world clock: ${FULL_DAY_HOURS}-hour cycle ${morningHour()}:00→${morningHour()}:00, ${TARGET_DAY_LENGTH_SECONDS}s per represented day at 1x`);
  }

  function positiveModulo(value, modulus) {
    return ((value % modulus) + modulus) % modulus;
  }

  function isInitialized() {
    return !!deps?.calendar; // Used by parser-time polling bridges to defer calendar reads until game.js injects the live calendar state.
  }

  // Gameplay clock reads must not format dates, build sleep previews or
  // inspect the HUD. These values match the raw fields of timeDebugSnapshot.
  function getRawDay() { return deps?.calendar?.day ?? null; }
  function getRawTime01() { return deps?.calendar?.time01 ?? null; }
  function getRawClock() { return { rawDay: getRawDay(), time01: getRawTime01() }; }

  function civilDayOffset(day = deps?.calendar?.day ?? 1) {
    return (day - 1) + GAME_START_CIVIL_DAY_OFFSET;
  }

  function morningHour() {
    const hour = Number(deps?.MORNING_HOUR);
    return Number.isFinite(hour) ? hour : 6; // Parser-time callers use the authored opening-hour fallback until game.js injects live calendar deps.
  }

  // Continuous represented hour: morningHour..morningHour+24 (so 24:00 midnight is 24, not 0).
  // The midnight Day Review and every "did this step cross midnight" test needs this unwrapped form.
  function getRepresentedHour(time01 = deps?.calendar?.time01 ?? 0) {
    const normalizedTime = Number.isFinite(Number(time01)) ? Number(time01) : 0; // Invalid/pre-init time reads resolve to the start of the represented day.
    return morningHour() + normalizedTime * FULL_DAY_HOURS;
  }

  // Player-facing wall-clock hour, 0..24 (wraps at midnight).
  function getHour(time01 = deps?.calendar?.time01 ?? 0) {
    return positiveModulo(getRepresentedHour(time01), 24);
  }

  function getAbsoluteGameHour() {
    if (!isInitialized()) return NaN;
    const day = Number(deps.calendar.day), fraction = Number(deps.calendar.time01); // Monotonic 06:00-based absolute hour used by processing deadlines, NPC fatigue, and daily Koma.
    return Number.isFinite(day) && Number.isFinite(fraction) ? day * 24 + morningHour() + fraction * FULL_DAY_HOURS : NaN;
  }

  // ── Calendar derivations ───────────────────────────────────────────
  function dayOfYear(day = deps?.calendar?.day ?? 1) {
    return positiveModulo(civilDayOffset(day), YEAR_LENGTH_DAYS) + 1;
  }

  // 1-based civil year cycle (increments on Firstrise 1). The Tothal seed
  // cycle is now independently scheduled by tothalCycle() below.
  function yearNumber(day = deps?.calendar?.day ?? 1) {
    return Math.floor(civilDayOffset(day) / YEAR_LENGTH_DAYS) + 1;
  }

  // Single recurrence owner for generation, forecast, weather and calendar.
  // A complete orbit modulo the civil year proves the phase avoids all
  // festivals indefinitely, including the preceding storm day.
  let tothalScheduleCache = null; // Keeps festival scans out of hot weather and identity reads.
  let tothalCycleOffset = 0; // Per-world seed offset preserves existing terrain during cadence migration.

  function getTothalSchedule() {
    const festivalCalendar = window.FestivalCalendar; // Authoritative festival dates.
    const requested = window.SCRATCHBONES_CONFIG?.game?.tothalShiftIntervalDays ?? DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS; // Author setting in game days.
    if (tothalScheduleCache?.festivalCalendar === festivalCalendar && tothalScheduleCache?.requested === requested) return tothalScheduleCache.schedule;
    const valid = Number.isSafeInteger(requested) && requested >= 3 && requested <= 33600; // Bounds author input and avoids degenerate storm overlap.
    // Standalone tools may load the calendar before the festival module.
    // Never cache a provisional answer across installation of the authority.
    if (!festivalCalendar?.forOrdinal) return { intervalDays: DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS, firstShiftDay: DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS, requestedIntervalDays: requested, provisional: true };
    function safePhase(interval) {
      // Prefer a late first shift for opening grace. Phase 1 is represented
      // by interval+1 rather than the opening day. At most one year of candidates.
      const count = Math.min(interval, YEAR_LENGTH_DAYS); // Distinct candidate residues.
      for (let i = 0; i < count; i++) {
        const phase = i === count - 1 && interval <= YEAR_LENGTH_DAYS ? interval + 1 : interval - i;
        let residue = dayOfYear(phase); // Civil ordinal of this candidate.
        const initial = residue; // Orbit closes when it returns here.
        let safe = true;
        do {
          const previous = positiveModulo(residue - 2, YEAR_LENGTH_DAYS) + 1; // Storm starts on the preceding civil day.
          if (festivalCalendar.forOrdinal(residue) || festivalCalendar.forOrdinal(previous)) { safe = false; break; }
          residue = positiveModulo(residue - 1 + interval, YEAR_LENGTH_DAYS) + 1;
        } while (residue !== initial);
        if (safe) return phase;
      }
      return null;
    }
    let intervalDays = valid ? requested : DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS; // Effective cadence never drifts.
    let firstShiftDay = safePhase(intervalDays); // Deterministic phase, not tied to weekdays.
    if (firstShiftDay === null) {
      intervalDays = DEFAULT_TOTHAL_SHIFT_INTERVAL_DAYS;
      firstShiftDay = safePhase(intervalDays);
    }
    if (firstShiftDay === null) {
      intervalDays = YEAR_LENGTH_DAYS;
      firstShiftDay = safePhase(intervalDays);
    }
    if (firstShiftDay === null) throw new Error('No festival-free two-day Tothal Shift window exists');
    const schedule = Object.freeze({ intervalDays, firstShiftDay, requestedIntervalDays: requested, fallback: intervalDays !== requested });
    tothalScheduleCache = { festivalCalendar, requested, schedule };
    if (schedule.fallback) debugLog(`Tothal cadence ${requested} is not festival-compatible; using ${intervalDays} days`, 'warn');
    return schedule;
  }

  function scheduledTothalCycle(day) {
    const { intervalDays, firstShiftDay } = getTothalSchedule();
    return Math.max(0, Math.floor((day - firstShiftDay) / intervalDays) + 1) + 1;
  }

  // Date-only queries retain civil-date semantics; live/raw-clock queries
  // advance the Tothal date at midnight, six hours before the gameplay rollover.
  function tothalDate(day, time01) {
    if (day === undefined) {
      day = deps?.calendar?.day ?? 1;
      time01 = deps?.calendar?.time01 ?? 0;
    }
    return day + (time01 !== undefined && getRepresentedHour(time01) >= 24 ? 1 : 0);
  }

  function tothalCycle(day, time01) {
    return Math.max(1, scheduledTothalCycle(tothalDate(day, time01)) + tothalCycleOffset);
  }

  function nextTothalShiftDay(day = tothalDate()) {
    const { intervalDays, firstShiftDay } = getTothalSchedule();
    return firstShiftDay + Math.max(0, Math.floor((day - firstShiftDay) / intervalDays) + 1) * intervalDays;
  }

  function isTothalShiftDay(day) {
    const { intervalDays, firstShiftDay } = getTothalSchedule();
    return day >= firstShiftDay && (day - firstShiftDay) % intervalDays === 0;
  }

  function isTothalShiftNight(day, time01) {
    return getRepresentedHour(time01) >= 24 && isTothalShiftDay(day + 1);
  }

  function snapshotTothalSchedule() {
    const { intervalDays, firstShiftDay } = getTothalSchedule();
    return { intervalDays, firstShiftDay, cycleOffset: tothalCycleOffset }; // Persist alongside the world clock.
  }

  function restoreTothalSchedule(saved, savedCycle, day = tothalDate()) {
    const { intervalDays, firstShiftDay } = getTothalSchedule();
    if (saved?.intervalDays === intervalDays && saved?.firstShiftDay === firstShiftDay && Number.isSafeInteger(saved.cycleOffset)) {
      tothalCycleOffset = saved.cycleOffset; // Normal reload must not suppress a legitimately missed shift.
    } else {
      tothalCycleOffset = Number.isSafeInteger(savedCycle) && savedCycle >= 1 ? savedCycle - scheduledTothalCycle(day) : 0;
    }
    return snapshotTothalSchedule();
  }

  // Player-facing era number. This is intentionally separate from the stable
  // internal Tothal seed cycle above: cycle 1 displays as 1154 AoT, cycle 2
  // as 1155 AoT, and so on.
  function aotYearNumber(day = deps?.calendar?.day ?? 1) {
    return FIRST_AOT_YEAR + yearNumber(day) - 1;
  }

  function weekOfYear(day = deps?.calendar?.day ?? 1) {
    return Math.floor((dayOfYear(day) - 1) / DAYS_PER_WEEK) + 1;
  }

  function seasonCycleWeek(day = deps?.calendar?.day ?? 1) {
    return Math.floor(positiveModulo(day - 1, YEAR_LENGTH_DAYS) / DAYS_PER_WEEK) + 1;
  }

  function monthIndex(day = deps?.calendar?.day ?? 1) {
    return Math.floor((dayOfYear(day) - 1) / DAYS_PER_MONTH);
  }

  function monthNumber(day = deps?.calendar?.day ?? 1) {
    return monthIndex(day) + 1;
  }

  function monthName(day = deps?.calendar?.day ?? 1) {
    return MONTH_NAMES[monthIndex(day)];
  }

  function dayOfMonth(day = deps?.calendar?.day ?? 1) {
    return positiveModulo(dayOfYear(day) - 1, DAYS_PER_MONTH) + 1;
  }

  function seasonForDay(day = deps?.calendar?.day ?? 1) {
    const wk = seasonCycleWeek(day); // Used to keep regional seasons on their pre-epoch-change phase.
    return seasons.find(season => season.startWeek <= season.endWeek
      ? (wk >= season.startWeek && wk <= season.endWeek)
      : (wk >= season.startWeek || wk <= season.endWeek)
    ) || seasons[seasons.length - 1];
  }

  function currentSeason() {
    return seasonForDay(deps?.calendar?.day ?? 1); // Startup audio/visual callers may ask before game.js injects the live calendar; opening day is a harmless deterministic placeholder.
  }

  function weekOfSeason(day = deps?.calendar?.day ?? 1) {
    const wk = seasonCycleWeek(day); // Used with the selected regional season's wrapped week band below.
    const season = seasonForDay(day); // Used to translate absolute regional week into week-within-season.
    if (season.startWeek <= season.endWeek) return wk - season.startWeek + 1;
    return wk >= season.startWeek ? wk - season.startWeek + 1 : wk + (WEEKS_PER_YEAR - season.startWeek + 1);
  }

  function weekdayIndexForCalendarDay(day) {
    return positiveModulo(day - 1, DAYS_PER_WEEK);
  }

  function weekdayNameForDay(day = deps?.calendar?.day ?? 1) {
    return WEEKDAY_NAMES[weekdayIndexForCalendarDay(day)];
  }

  function currentWeekdayIndex() {
    return weekdayIndexForCalendarDay(deps?.calendar?.day ?? 1);
  }

  function currentWeekdayName() {
    return weekdayNameForDay(deps?.calendar?.day ?? 1);
  }

  function ordinalSuffix(n) {
    const v = n % 100; // Used to protect 11th/12th/13th from the single-digit suffix rule.
    if (v >= 11 && v <= 13) return 'th';
    switch (n % 10) {
      case 1: return 'st';
      case 2: return 'nd';
      case 3: return 'rd';
      default: return 'th';
    }
  }

  // HUD-friendly short date. Numeric dates are month/day by design.
  function formatCalendarDate(day = deps?.calendar?.day ?? 1) {
    const dom = dayOfMonth(day); // Used in the month/day numeric date below.
    const wk = weekOfSeason(day); // Used in the regional-season week suffix below.
    return `${weekdayNameForDay(day)}, ${monthNumber(day)}/${dom}, ${aotYearNumber(day)} AoT, ${wk}${ordinalSuffix(wk)} week of ${seasonForDay(day).name}`;
  }

  function formatCalendarDateFull(day = deps?.calendar?.day ?? 1) {
    const dom = dayOfMonth(day); // Used in the named civil date below.
    const wk = weekOfSeason(day); // Used in the regional-season week suffix below.
    return `${weekdayNameForDay(day)}, ${monthName(day)} ${dom}${ordinalSuffix(dom)}, ${aotYearNumber(day)} AoT — ${wk}${ordinalSuffix(wk)} week of ${seasonForDay(day).name}`;
  }

  function formatClockTime(hour = getHour()) {
    const totalMinutes = Math.round(hour * 60); // Used to avoid floating-point minute artifacts in the displayed clock.
    const hours24 = positiveModulo(Math.floor(totalMinutes / 60), 24); // Used for AM/PM and 12-hour conversion below.
    const minutes = positiveModulo(totalMinutes, 60); // Used for the zero-padded minute field below.
    const suffix = hours24 >= 12 ? 'PM' : 'AM'; // Used in the human-readable time string below.
    const hours12 = ((hours24 + 11) % 12) + 1; // Used to render midnight/noon in 12-hour form.
    return `${hours12}:${String(minutes).padStart(2, '0')} ${suffix}`;
  }

  function formatCalendarDateTimeFull(day = deps?.calendar?.day ?? 1, time01 = deps?.calendar?.time01 ?? 0) {
    return `${formatCalendarDateFull(day)} · ${formatClockTime(getHour(time01))}`;
  }

  // Inverse of dayOfYear/aotYearNumber. Firstrise 1, 1154 is raw day -83;
  // Waxingheat 1, 1154 is raw day 1; Firstrise 1, 1155 is raw day 253.
  function absDayForMonthStart(aotYear, monthIdx0) {
    return (aotYear - FIRST_AOT_YEAR) * YEAR_LENGTH_DAYS
      + monthIdx0 * DAYS_PER_MONTH
      + 1
      - GAME_START_CIVIL_DAY_OFFSET;
  }

  function isCivilYearStart(day = deps?.calendar?.day ?? 1) {
    return monthIndex(day) === 0 && dayOfMonth(day) === 1;
  }

  function nextCivilYearStartDay(day = deps?.calendar?.day ?? 1) {
    const displayYear = aotYearNumber(day); // Used to resolve this civil year's Firstrise boundary in raw game-day space.
    const currentYearStart = absDayForMonthStart(displayYear, 0); // Used to decide whether this year's boundary is still ahead or already passed.
    return currentYearStart > day ? currentYearStart : absDayForMonthStart(displayYear + 1, 0);
  }

  // ── World clock ────────────────────────────────────────────────────
  // The ONE chronological advancement pipeline. `calendar.day` / `calendar.time01`
  // are plain data; nothing may write them except this section:
  //
  //   tickNatural(dt)        the game loop's frame tick (natural speed, dev speed, paused by Sleep/Wait)
  //   advanceClock({...})    every explicit progression: Sleep/Wait hours, dev skips, blackout and other
  //                          forced skips. Walks hour by hour, so
  //   restoreClock({...})    loading a save, resetting the farm, a debug jump: sets the clock WITHOUT
  //                          running any boundary effect (it is not time passing).
  //
  // Every whole represented hour reached runs the registered `onHour` handlers exactly once and the
  // 06:00 rollover runs `onDay` exactly once (then that morning's `onHour`), in chronological order,
  // synchronously, whatever asked for the time - a 5-minute natural frame and a 24-hour blackout take
  // the same road, so a skip can neither omit nor double a callback. There is no polling and no
  // "natural vs explicit write" guesswork: callers say which one they are.
  //
  // Co-op: the host's clock is the world clock. A guest runs setClockAuthority('guest'), which makes
  // tickNatural/advanceClock refuse (the guest renders host time delivered through restoreClock), and
  // every applied change is published to onClockAdvance listeners as a small record the host can broadcast.
  const clockHandlers = []; // { onHour(info), onDay(info) } registered by the world owner (game.js); run in registration order.
  const clockGates = []; // { id, natural(ctx), beforePassageHour(ctx) } hold points such as the midnight Day Review.
  const clockListeners = new Set(); // Observers of applied advances/restores (host broadcast seam, completion events).
  const naturalGateCtx = { day: 1, fromTime01: 0, toTime01: 0, fromHour: 0, toHour: 0, minutes: 0 }; // Reused every frame: the natural gate check must not allocate.
  let clockRole = 'host'; // 'host' (also single player) or 'guest'.
  let clockSeq = 0; // Monotonic id of the latest applied advance/restore.
  let clockAdvancing = false; // A boundary handler must never advance the clock it is being called for.
  let lastClockRecord = null; // Latest non-natural record (diagnostics).

  function registerClockHandlers(handlers) {
    if (!handlers || (typeof handlers.onHour !== 'function' && typeof handlers.onDay !== 'function')) return () => {};
    clockHandlers.push(handlers);
    return () => { const i = clockHandlers.indexOf(handlers); if (i >= 0) clockHandlers.splice(i, 1); };
  }

  // A gate can hold the clock: `natural(ctx)` returning true freezes this frame's natural tick (the
  // midnight Day Review pins the clock at 24:00 until the player continues); `beforePassageHour(ctx)` may
  // return a promise that the Sleep/Wait loop awaits before it advances that represented hour.
  function registerClockGate(gate) {
    if (!gate || typeof gate !== 'object') return () => {};
    const existing = gate.id ? clockGates.findIndex(entry => entry.id === gate.id) : -1;
    if (existing >= 0) clockGates[existing] = gate; else clockGates.push(gate);
    return () => { const i = clockGates.indexOf(gate); if (i >= 0) clockGates.splice(i, 1); };
  }

  function onClockAdvance(listener) {
    if (typeof listener !== 'function') return () => {};
    clockListeners.add(listener);
    return () => clockListeners.delete(listener);
  }

  function setClockAuthority(role) { clockRole = role === 'guest' ? 'guest' : 'host'; return clockRole; }
  function getClockAuthority() { return clockRole; }

  function emitClockRecord(record) {
    lastClockRecord = record;
    for (const listener of clockListeners) {
      try { listener(record); } catch (error) { debugLog(`clock listener failed: ${error?.message || error}`, 'warn'); }
    }
  }

  function clockPoint(day, minuteOfDay) {
    const time01 = minuteOfDay / (FULL_DAY_HOURS * 60);
    return { day, time01, hour: getHour(time01) };
  }

  function runClockHandlers(kind, info) {
    let errors = 0;
    for (const handlers of clockHandlers.slice()) {
      const fn = handlers[kind];
      if (typeof fn !== 'function') continue;
      try { fn(info); } catch (error) { errors++; console.error(`[time] ${kind} handler failed`, error); }
    }
    return errors;
  }

  // Moves the clock forward `requestedMinutes` represented minutes, stopping at every whole-hour edge to
  // run its callbacks. The write position is tracked in minutes-since-morning so edges are exact integers.
  function stepClock(requestedMinutes, source) {
    const calendar = deps.calendar;
    const span = FULL_DAY_HOURS * 60;
    let day = Math.max(1, Math.floor(Number(calendar.day)) || 1);
    let minute = Math.min(span, Math.max(0, (Number(calendar.time01) || 0) * span));
    const nearestEdge = Math.round(minute / 60) * 60;
    if (Math.abs(minute - nearestEdge) <= CLOCK_EPSILON_MINUTES) minute = nearestEdge; // Starting on an edge is not crossing it.
    if (minute >= span) { minute = 0; day += 1; } // Defensive: a clock saved exactly on the rollover resumes in the morning.
    const record = {
      seq: 0, source, kind: 'advance', applied: true, requestedMinutes, actualMinutes: 0,
      from: clockPoint(day, minute), to: null, hourBoundaries: 0, dayBoundaries: 0, boundaryHours: [], errors: 0,
    };
    let left = requestedMinutes;
    clockAdvancing = true;
    try {
      while (left > CLOCK_EPSILON_MINUTES) {
        const edge = (Math.floor(minute / 60) + 1) * 60; // First whole represented hour strictly after `minute` (the day end is one).
        const step = Math.min(left, edge - minute);
        minute += step;
        left -= step;
        record.actualMinutes += step;
        const reached = edge - minute <= CLOCK_EPSILON_MINUTES;
        if (reached) minute = edge;
        calendar.day = day;
        calendar.time01 = minute / span;
        if (!reached) continue;
        const hour = positiveModulo(morningHour() + Math.round(edge / 60), 24); // The wall-clock hour just entered, from the exact integer edge (never from a float time01).
        if (minute >= span) { // The 06:00 rollover: new day first, then that morning's hour.
          day += 1; minute = 0; calendar.day = day; calendar.time01 = 0;
          record.dayBoundaries++;
          record.errors += runClockHandlers('onDay', { source, day, time01: 0, hour });
        }
        record.hourBoundaries++;
        if (source !== 'natural') record.boundaryHours.push(hour);
        record.errors += runClockHandlers('onHour', { source, day, time01: calendar.time01, hour, isMorning: hour === morningHour() });
      }
    } finally { clockAdvancing = false; }
    record.to = clockPoint(day, minute);
    record.seq = ++clockSeq;
    return record;
  }

  // Explicit progression. `request`: { hours | minutes, source }. Returns the applied record (actualMinutes is
  // what really elapsed), or { applied: false, reason } when refused (guest, bad input, re-entrant call).
  function advanceClock(request = {}) {
    const source = String(request.source || 'explicit');
    if (!deps?.calendar) return { applied: false, reason: 'uninitialized', source };
    const requestedMinutes = request.minutes != null ? Number(request.minutes) : Number(request.hours) * 60;
    if (!Number.isFinite(requestedMinutes) || requestedMinutes < 0 || requestedMinutes > FULL_DAY_HOURS * 60 * 400) return { applied: false, reason: 'invalid', source, requestedMinutes };
    if (clockRole === 'guest' && request.authoritative !== true) return { applied: false, reason: 'guest', source, requestedMinutes };
    if (clockAdvancing) return { applied: false, reason: 'reentrant', source, requestedMinutes };
    const record = stepClock(requestedMinutes, source);
    emitClockRecord(record);
    return record;
  }

  // The game loop's frame tick. Returns the record only when a boundary was crossed (most frames cross none
  // and allocate nothing), `null` otherwise.
  function tickNatural(dtSeconds) {
    if (!deps?.calendar || clockRole !== 'host' || clockAdvancing || window.__hobunjiGameStarted !== true) return null;
    const dt = Number(dtSeconds);
    if (!(dt > 0)) return null;
    const scale = naturalClockScale();
    if (!(scale > 0)) return null; // Sleep/Wait owns the clock, or the dev companion paused it.
    const span = FULL_DAY_HOURS * 60;
    const minutes = dt * scale * span / TARGET_DAY_LENGTH_SECONDS;
    const calendar = deps.calendar;
    const fromTime01 = Number(calendar.time01) || 0;
    if (clockGates.length) {
      const ctx = naturalGateCtx;
      ctx.day = calendar.day; ctx.fromTime01 = fromTime01; ctx.toTime01 = fromTime01 + minutes / span;
      ctx.fromHour = getRepresentedHour(fromTime01); ctx.toHour = getRepresentedHour(ctx.toTime01); ctx.minutes = minutes;
      for (let i = 0; i < clockGates.length; i++) {
        let held = false;
        try { held = clockGates[i].natural?.(ctx) === true; } catch (error) { debugLog(`clock gate ${clockGates[i].id || i} failed: ${error?.message || error}`, 'warn'); }
        if (held) return null; // Frame dropped on purpose: the clock stays pinned while the gate holds it.
      }
    }
    const minute = fromTime01 * span;
    const edge = (Math.floor(minute / 60) + 1) * 60;
    if (minute + minutes < edge - CLOCK_EPSILON_MINUTES) { calendar.time01 = (minute + minutes) / span; return null; } // Fast path: no boundary this frame.
    const record = stepClock(minutes, 'natural');
    emitClockRecord(record);
    return record;
  }

  // Sets the clock to a saved/known value WITHOUT running boundary effects: loading a world, resetting the
  // farm, host time sync on a guest, debug jumps. This is not time passing, so nothing is "caught up".
  function restoreClock(snapshot = {}) {
    if (!deps?.calendar) return { applied: false, reason: 'uninitialized' };
    const day = Number(snapshot.day), time01 = Number(snapshot.time01);
    if (!Number.isFinite(day) && !Number.isFinite(time01)) return { applied: false, reason: 'invalid' };
    const calendar = deps.calendar;
    const from = clockPoint(calendar.day, (Number(calendar.time01) || 0) * FULL_DAY_HOURS * 60);
    let nextDay = Number.isFinite(day) ? Math.max(1, Math.round(day)) : calendar.day;
    let nextTime = Number.isFinite(time01) ? Math.max(0, time01) : calendar.time01;
    if (nextTime >= 1) { nextDay += Math.floor(nextTime); nextTime -= Math.floor(nextTime); } // A saved "1.0" is the next morning, not an out-of-range clock.
    calendar.day = nextDay;
    calendar.time01 = nextTime;
    const record = {
      seq: ++clockSeq, source: String(snapshot.source || 'restore'), kind: 'restore', applied: true, requestedMinutes: 0, actualMinutes: 0,
      from, to: clockPoint(nextDay, nextTime * FULL_DAY_HOURS * 60), hourBoundaries: 0, dayBoundaries: 0, boundaryHours: [], errors: 0,
    };
    emitClockRecord(record);
    return record;
  }

  // Sleep/Wait (the modal or its iris transition) owns the clock: the natural tick stands still while it runs.
  function passageOwnsClock() {
    return !!_timePassageKind && !!_timePassageUi
      && (_timePassageUi.backdrop.classList.contains('open') || _timePassageUi.iris.style.display === 'block');
  }

  function naturalClockScale() {
    return passageOwnsClock() ? 0 : devTimeSpeed; // Also the rate consumed by clock-driven simulation (water).
  }

  function getNaturalGameHoursPerSecond() {
    return FULL_DAY_HOURS / TARGET_DAY_LENGTH_SECONDS * naturalClockScale();
  }

  function activeClockHours() {
    return FULL_DAY_HOURS;
  }

  function getClockDebug() {
    return {
      role: clockRole, seq: clockSeq, advancing: clockAdvancing, fullDayHours: FULL_DAY_HOURS,
      targetDayLengthSeconds: TARGET_DAY_LENGTH_SECONDS, naturalScale: naturalClockScale(), handlers: clockHandlers.length,
      gates: clockGates.map(gate => gate.id || '(anonymous)'), listeners: clockListeners.size, last: lastClockRecord,
    };
  }

  function previewAfterHours(hours, day = deps?.calendar?.day ?? 1, time01 = deps?.calendar?.time01 ?? 0) {
    const safeHours = Math.max(0, Number(hours) || 0); // Used to reject negative/invalid passage durations.
    const total = time01 + safeHours / activeClockHours(); // Used to split the requested passage into day rollover(s) plus within-day remainder.
    const dayOffset = Math.floor(total); // Used to advance the raw world day when the represented clock crosses its end.
    return {
      day: day + dayOffset,
      time01: positiveModulo(total, 1),
      hours: safeHours,
    };
  }

  // ── Calendar tab ───────────────────────────────────────────────────
  let calViewYear = FIRST_AOT_YEAR; // Current Calendar-tab AoT year; reset to today whenever the tab opens.
  let calViewMonthIndex = 0; // Current Calendar-tab month index; reset to today whenever the tab opens.

  function renderCalendarPanel() {
    if (!deps.calToday) return;
    calViewYear = aotYearNumber(deps.calendar.day);
    calViewMonthIndex = monthIndex(deps.calendar.day);
    deps.calToday.textContent = formatCalendarDateTimeFull(deps.calendar.day, deps.calendar.time01);
    renderCalendarMonthView();
  }

  function renderCalendarMonthView() {
    if (!deps.calWeeks || !deps.calMonthTitle) return;
    const monthStartDay = absDayForMonthStart(calViewYear, calViewMonthIndex); // Used as the raw day anchor for all 28 cells below.
    deps.calMonthTitle.textContent = `${MONTH_NAMES[calViewMonthIndex]} — ${calViewYear} AoT`;
    if (deps.calPrevMonth) deps.calPrevMonth.disabled = (calViewYear === FIRST_AOT_YEAR && calViewMonthIndex === 0);

    deps.calWeeks.innerHTML = '';
    for (let w = 0; w < DAYS_PER_MONTH / DAYS_PER_WEEK; w++) {
      const weekStartDay = monthStartDay + w * DAYS_PER_WEEK; // Used as the row's first raw day and regional-season lookup anchor.
      const season = seasonForDay(weekStartDay); // Used in the row's season/week label.
      const row = document.createElement('div'); // Calendar week row container appended below.
      row.className = 'cal-week-row';
      const label = document.createElement('div'); // Season/week label paired with this seven-day row.
      label.className = 'cal-week-label';
      label.innerHTML = `${season.emoji} ${season.name}<br>Week ${weekOfSeason(weekStartDay)}`;
      row.appendChild(label);
      const daysWrap = document.createElement('div'); // Seven-day button container for this row.
      daysWrap.className = 'cal-week-days';
      for (let i = 0; i < DAYS_PER_WEEK; i++) {
        const d = weekStartDay + i; // Raw day represented by this individual calendar cell.
        const cell = document.createElement('button'); // Non-mutating calendar day display button.
        cell.type = 'button';
        cell.className = 'cal-day-btn' + (d === deps.calendar.day ? ' today' : '');
        cell.innerHTML = `<span>${WEEKDAY_NAMES[i]}</span><span class="cal-day-num">${dayOfMonth(d)}</span>`;
        const festival = window.FestivalCalendar?.forRawDay(d); // Same date source as live map-layout conditions.
        if (festival) {
          const marker = document.createElement('span'); // Explicit text keeps the full seven-day holiday legible without hover on mobile.
          marker.textContent = `${festival.icon} ${festival.name}`;
          marker.style.cssText = 'font-size:10px;line-height:1.2;white-space:normal;color:' + festival.color;
          cell.appendChild(marker);
          cell.title = `${festival.name}: ${festival.description}`;
          cell.setAttribute('aria-label', `${dayOfMonth(d)} ${MONTH_NAMES[calViewMonthIndex]} — ${festival.name}`);
        }
        if (isTothalShiftDay(d)) {
          const marker = document.createElement('span'); // Visible on touch devices without relying on hover.
          marker.textContent = '🌪 Tothal Shift';
          marker.style.cssText = 'font-size:10px;line-height:1.2;white-space:normal;color:#91c8ff';
          cell.appendChild(marker);
          cell.title = 'Tothal Shift: wilderness reshapes at midnight (00:00).';
          cell.setAttribute('aria-label', `${dayOfMonth(d)} ${MONTH_NAMES[calViewMonthIndex]} — Tothal Shift at midnight`);
        }
        daysWrap.appendChild(cell);
      }
      row.appendChild(daysWrap);
      deps.calWeeks.appendChild(row);
    }
  }

  function bindMonthNav() {
    if (!deps.calPrevMonth || !deps.calNextMonth || deps.calPrevMonth.dataset.calendarBound === '1') return;
    deps.calPrevMonth.dataset.calendarBound = '1';
    deps.calPrevMonth.addEventListener('click', () => {
      if (calViewYear === FIRST_AOT_YEAR && calViewMonthIndex === 0) return;
      if (calViewMonthIndex === 0) { calViewYear--; calViewMonthIndex = 11; }
      else calViewMonthIndex--;
      renderCalendarMonthView();
    });
    deps.calNextMonth.addEventListener('click', () => {
      if (calViewMonthIndex === 11) { calViewYear++; calViewMonthIndex = 0; }
      else calViewMonthIndex++;
      renderCalendarMonthView();
    });
  }

  // ── Shared Sleep / seated Wait menu ───────────────────────────────
  function installTimePassageRuntime() {
    buildTimePassageUi();
    installActionInterceptors();
    installSeatedWaitAction();
  }

  function buildTimePassageUi() {
    if (_timePassageUi || !document.body) return;
    if (!document.getElementById('hobunji-time-passage-style')) {
      const style = document.createElement('style'); // Injected once so the time-passage UI stays owned by its existing calendar module.
      style.id = 'hobunji-time-passage-style';
      style.textContent = `
        .time-passage-backdrop{position:fixed;inset:0;z-index:2147483646;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(7,8,10,.42);font-family:"KhymeryyanRomanLetters+Numbers","DM Mono",ui-monospace,monospace;color:#f4efe4;text-shadow:0 2px 4px rgba(0,0,0,.9)}
        .time-passage-backdrop.open{display:flex}
        .time-passage-backdrop.transitioning{pointer-events:none;background:transparent}
        .time-passage-backdrop.transitioning #timePassageCancel{pointer-events:auto}
        .time-passage-panel{width:min(620px,94vw);max-height:88vh;overflow:visible;border:0;border-radius:0;background:transparent;box-shadow:none;padding:0;transform:scale(.75);transform-origin:center center}
        .time-passage-title{font-size:clamp(24px,5vw,38px);line-height:1;margin:0 0 14px;text-align:center;font-weight:400}
        .time-passage-dates{display:grid;grid-template-columns:1fr auto 1fr;align-items:stretch;gap:10px;min-height:72px}
        .time-passage-date-card{padding:12px;border:0;border-radius:0;background:transparent;min-width:0}
        .time-passage-date-label{display:block;opacity:.68;font-size:13px;margin-bottom:5px;text-transform:uppercase;letter-spacing:.07em}
        .time-passage-date-value{font-family:inherit;font-size:clamp(12px,2.7vw,15px);line-height:1.45;overflow-wrap:anywhere}
        .time-passage-arrow{align-self:center;font-size:26px;opacity:.72}
        .time-passage-live{display:none;min-height:72px;width:100%;align-items:center;justify-content:center;text-align:center;padding:8px 12px;font-family:inherit;font-size:clamp(18px,4.6vw,29px);line-height:1.3;overflow-wrap:anywhere}
        .time-passage-duration{margin:18px 0 8px;text-align:center}
        .time-passage-hours{font-size:clamp(25px,6vw,42px);line-height:1;margin-bottom:10px}
        .time-passage-benefit{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;margin:0 auto 13px;padding:8px 12px;max-width:620px;min-height:52px;line-height:1.4;overflow-wrap:anywhere;background:rgba(8,9,12,.48);border-radius:9px}
        .time-passage-benefit-name{color:#f3da9c;font-size:clamp(16px,3vw,20px)}
        .time-passage-benefit-description{color:#f4efe4;font-size:clamp(12px,2.1vw,15px);opacity:.95}
        .time-passage-slider-row{display:grid;grid-template-columns:48px 1fr 48px;align-items:center;gap:10px}
        .time-passage-slider{width:100%;accent-color:#d8b36e}
        .time-passage-step,.time-passage-btn{border:1px solid rgba(235,210,158,.52);border-radius:9px;background:rgba(18,16,14,.62);color:#fff;font:400 18px "KhymeryyanRomanLetters+Numbers","DM Mono",ui-monospace,monospace;min-height:44px;cursor:pointer;text-shadow:0 2px 3px rgba(0,0,0,.9)}
        .time-passage-step:active,.time-passage-btn:active{transform:translateY(1px)}
        .time-passage-actions{display:grid;grid-template-columns:1fr 1.35fr;gap:10px;margin-top:16px}
        .time-passage-btn.primary{background:rgba(112,85,46,.82);border-color:#d9b873}
        .time-passage-debug{display:block;margin:12px auto 0;border:0;background:transparent;color:rgba(255,255,255,.7);font:400 12px "KhymeryyanRomanLetters+Numbers","DM Mono",ui-monospace,monospace;text-decoration:underline;cursor:pointer;text-shadow:0 2px 3px rgba(0,0,0,.9)}
        .time-passage-backdrop.transitioning .time-passage-dates,.time-passage-backdrop.transitioning .time-passage-benefit{display:none}
        .time-passage-backdrop.transitioning .time-passage-live{display:flex}
        .time-passage-backdrop.transitioning .time-passage-slider-row,.time-passage-backdrop.transitioning .time-passage-actions,.time-passage-backdrop.transitioning .time-passage-debug{opacity:.5}
        .time-iris-overlay{position:fixed;inset:0;z-index:2147483645;display:none;pointer-events:auto}
        .time-iris-overlay svg{display:block;width:100%;height:100%}
        @media(max-height:480px){.time-passage-panel{max-height:calc(142vh - 32px);overflow-y:auto;overflow-x:hidden;transform:scale(.7)}.time-passage-title{margin-bottom:7px}.time-passage-dates{min-height:0;gap:5px}.time-passage-date-card{padding:5px 7px}.time-passage-duration{margin:7px 0 5px}.time-passage-hours{margin-bottom:5px}.time-passage-benefit{gap:2px;margin-bottom:7px;min-height:0}.time-passage-actions{margin-top:7px}.time-passage-debug{margin-top:6px}}
        @media(max-width:520px){.time-passage-dates{grid-template-columns:1fr;gap:2px}.time-passage-arrow{transform:rotate(90deg);justify-self:center}.time-passage-date-card{padding:6px 7px}.time-passage-title{margin-bottom:8px}.time-passage-duration{margin-top:9px}.time-passage-benefit{margin-bottom:8px}.time-passage-actions{grid-template-columns:1fr;margin-top:9px}.time-passage-debug{margin-top:6px}}
      `;
      document.head.appendChild(style);
    }

    const backdrop = document.createElement('div'); // Shared modal root used by both bed sleep and seated waiting.
    backdrop.className = 'time-passage-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.innerHTML = `
      <div class="time-passage-panel">
        <h2 class="time-passage-title" id="timePassageTitle">Pass Time</h2>
        <div class="time-passage-dates">
          <div class="time-passage-date-card"><span class="time-passage-date-label">Current</span><div class="time-passage-date-value" id="timePassageCurrent"></div></div>
          <div class="time-passage-arrow">➜</div>
          <div class="time-passage-date-card"><span class="time-passage-date-label">After</span><div class="time-passage-date-value" id="timePassagePreview"></div></div>
        </div>
        <div class="time-passage-live" id="timePassageLive" aria-live="polite"></div>
        <div class="time-passage-duration">
          <div class="time-passage-hours" id="timePassageHours">1 hour</div>
          <div class="time-passage-benefit" id="timePassageBenefit" aria-live="polite" aria-atomic="true">
            <div class="time-passage-benefit-name" id="timePassageBenefitName"></div>
            <div class="time-passage-benefit-description" id="timePassageBenefitDescription"></div>
          </div>
          <div class="time-passage-slider-row">
            <button type="button" class="time-passage-step" id="timePassageMinus" aria-label="One hour less">−</button>
            <input class="time-passage-slider" id="timePassageSlider" type="range" min="1" max="${MAX_PASSAGE_HOURS}" step="1" value="1" aria-label="Hours to pass">
            <button type="button" class="time-passage-step" id="timePassagePlus" aria-label="One hour more">+</button>
          </div>
        </div>
        <div class="time-passage-actions">
          <button type="button" class="time-passage-btn" id="timePassageCancel">Cancel</button>
          <button type="button" class="time-passage-btn primary" id="timePassageConfirm">Pass Time</button>
        </div>
        <button type="button" class="time-passage-debug" id="timePassageDebug">Copy time debug</button>
      </div>`;
    document.body.appendChild(backdrop);

    const iris = document.createElement('div'); // Full-viewport SVG mask used by the close-to-black/reopen movie transition.
    iris.className = 'time-iris-overlay';
    iris.setAttribute('aria-hidden', 'true');
    iris.innerHTML = `
      <svg id="timeIrisSvg" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none">
        <defs><mask id="hobunjiTimeIrisMask" maskUnits="userSpaceOnUse"><rect id="timeIrisMaskBase" fill="white"/><circle id="timeIrisHole" fill="black"/></mask></defs>
        <rect id="timeIrisBlack" fill="black" mask="url(#hobunjiTimeIrisMask)"/>
      </svg>`;
    document.body.appendChild(iris);

    _timePassageUi = {
      backdrop,
      title: backdrop.querySelector('#timePassageTitle'),
      current: backdrop.querySelector('#timePassageCurrent'),
      preview: backdrop.querySelector('#timePassagePreview'),
      live: backdrop.querySelector('#timePassageLive'),
      hours: backdrop.querySelector('#timePassageHours'),
      benefitName: backdrop.querySelector('#timePassageBenefitName'), // Displays the chosen rest tier and its in-game duration.
      benefitDescription: backdrop.querySelector('#timePassageBenefitDescription'), // Displays the actual buff-system description.
      slider: backdrop.querySelector('#timePassageSlider'),
      minus: backdrop.querySelector('#timePassageMinus'),
      plus: backdrop.querySelector('#timePassagePlus'),
      cancel: backdrop.querySelector('#timePassageCancel'),
      confirm: backdrop.querySelector('#timePassageConfirm'),
      debug: backdrop.querySelector('#timePassageDebug'),
      iris,
      irisSvg: iris.querySelector('#timeIrisSvg'),
      irisBase: iris.querySelector('#timeIrisMaskBase'),
      irisHole: iris.querySelector('#timeIrisHole'),
      irisBlack: iris.querySelector('#timeIrisBlack'),
    }; // Reused by all subsequent open/close/preview/transition operations.

    _timePassageUi.slider.addEventListener('input', event => setSelectedPassageHours(event.target.value));
    _timePassageUi.minus.addEventListener('click', () => setSelectedPassageHours(_selectedPassageHours - 1));
    _timePassageUi.plus.addEventListener('click', () => setSelectedPassageHours(_selectedPassageHours + 1));
    _timePassageUi.cancel.addEventListener('click', closeTimePassageMenu);
    _timePassageUi.confirm.addEventListener('click', confirmTimePassage);
    _timePassageUi.debug.addEventListener('click', copyTimeDebug);
    _timePassageUi.backdrop.addEventListener('pointerdown', event => {
      if (event.target === _timePassageUi.backdrop && !_timePassageUi.backdrop.classList.contains('transitioning')) closeTimePassageMenu();
    });
    _timePassageUi.backdrop.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); closeTimePassageMenu(); }
    });
  }

  function acquireTimePassageLock() {
    if (_timePassageLock) return;
    _timePassageLock = window.CharacterActionLocks?.acquire?.({
      owner: 'calendar-time-passage',
      reason: 'sleep/wait menu',
      participants: [PLAYER_ACTION_LOCK_ID],
      channels: ['movement', 'tools', 'actions'],
    }) || null;
  }

  function releaseTimePassageLock() {
    _timePassageLock?.release?.();
    _timePassageLock = null;
  }

  // `context` describes what initiated the passage: { bed } from the farmhouse bed the Sleep action targeted.
  // It is captured here, at initiation, and frozen into the participant record at confirmation.
  function openTimePassage(kind = 'wait', context = null) {
    if (_passageRunning) return false;
    buildTimePassageUi();
    if (!_timePassageUi?.backdrop) return false;
    _passageContext = context && typeof context === 'object' ? { bed: normalizeBed(context.bed) } : null;
    _timePassageKind = kind === 'sleep' ? 'sleep' : 'wait';
    _selectedPassageHours = _timePassageKind === 'sleep' ? 8 : 1;
    _timePassageUi.backdrop.classList.remove('transitioning');
    setSelectedPassageHours(_selectedPassageHours);
    _timePassageUi.title.textContent = _timePassageKind === 'sleep' ? 'Sleep' : 'Wait';
    _timePassageUi.backdrop.classList.add('open');
    acquireTimePassageLock();
    refreshTimePassagePreview();
    clearInterval(_passagePreviewTimer);
    _passagePreviewTimer = setInterval(refreshTimePassagePreview, 250);
    requestAnimationFrame(() => _timePassageUi.slider.focus({ preventScroll: true }));
    debugLog(`opened ${_timePassageKind} menu at ${formatCalendarDateTimeFull()}`);
    return true;
  }

  function closeTimePassageMenu(options = {}) {
    if (!_timePassageUi) return;
    if (_passageRunning) { _passageCancelled = true; return; }
    _timePassageUi.backdrop.classList.remove('open', 'transitioning');
    clearInterval(_passagePreviewTimer);
    _passagePreviewTimer = 0;
    if (!options.keepLock) releaseTimePassageLock();
    if (!options.keepKind) _timePassageKind = null;
    _passageContext = null; // A cancelled or finished passage must not confer its bed on a later unrelated one.
  }

  function setSelectedPassageHours(value) {
    _selectedPassageHours = Math.max(1, Math.min(MAX_PASSAGE_HOURS, Math.round(Number(value) || 1)));
    if (_timePassageUi) {
      _timePassageUi.slider.value = String(_selectedPassageHours);
      _timePassageUi.hours.textContent = `${_selectedPassageHours} ${_selectedPassageHours === 1 ? 'hour' : 'hours'}`;
      const verb = _timePassageKind === 'sleep' ? 'Sleep' : 'Wait'; // Used in the confirm button's contextual label.
      _timePassageUi.confirm.textContent = `${verb} ${_selectedPassageHours} ${_selectedPassageHours === 1 ? 'hour' : 'hours'}`;
      updateTimePassageBenefitPreview();
    }
    refreshTimePassagePreview();
  }

  function updateTimePassageBenefitPreview() {
    if (!_timePassageUi || !_timePassageKind) return;
    const benefit = window.TemplePrayerRestBlessings?.previewTimePassageRest?.(_timePassageKind, _selectedPassageHours, { bed: _passageContext?.bed || null, seat: _timePassageKind === 'wait' ? seatSnapshot() : null }); // The rest authority checks the bed token and eight-hour threshold.
    const name = benefit ? `${benefit.label} · Lasts ${benefit.durationHours} in-game hours` : 'Rest benefit loading…'; // Keeps the buff's name and fixed duration together above the selection bar.
    const description = benefit?.previewDescription || benefit?.description || ''; // Compact copy remains owned by the actual rest-buff module.
    if (_timePassageUi.benefitName.textContent !== name) _timePassageUi.benefitName.textContent = name;
    if (_timePassageUi.benefitDescription.textContent !== description) _timePassageUi.benefitDescription.textContent = description;
  }

  function refreshTimePassagePreview() {
    if (!_timePassageUi || !_timePassageUi.backdrop.classList.contains('open') || _timePassageUi.backdrop.classList.contains('transitioning')) return;
    updateTimePassageBenefitPreview(); // Refresh if the independently loaded rest module just became available.
    const target = previewAfterHours(_selectedPassageHours); // Used to render the live target date/time card.
    const currentText = formatCalendarDateTimeFull(deps.calendar.day, deps.calendar.time01); // Only changes when the actual calendar advances while this modal remains open.
    const afterText = formatCalendarDateTimeFull(target.day, target.time01); // Updated by the hour selector or a genuine time change, not every 250ms polling tick.
    if (_timePassageUi.current.textContent !== currentText) _timePassageUi.current.textContent = currentText;
    if (_timePassageUi.preview.textContent !== afterText) _timePassageUi.preview.textContent = afterText;
  }

  function renderTimePassageTick(remainingHours) {
    if (!_timePassageUi) return;
    const verb = _timePassageKind === 'sleep' ? 'Sleeping' : 'Waiting'; // Used as the Skyrim-style progress title while the world is fully black.
    _timePassageUi.title.textContent = `${verb}…`;
    _timePassageUi.live.textContent = formatCalendarDateTimeFull(deps.calendar.day, deps.calendar.time01);
    _timePassageUi.hours.textContent = `${remainingHours} ${remainingHours === 1 ? 'hour' : 'hours'}`;
  }

  function beginTimePassageRun() {
    if (!_timePassageKind || !_timePassageUi || _passageRunning) return false;
    _passageRunning = true;
    _passageCancelled = false;
    _passageElapsedHours = 0;
    return true;
  }

  function finishTimePassageRun() {
    _passageRunning = false;
  }

  // ── Passage completion ─────────────────────────────────────────────
  // The ONE record that a Sleep / Wait / dev passage finished. The DOM event 'hobunji-time-passage' carries it as
  // `detail`; onPassageComplete(fn) hands it to code that would rather not listen to the DOM. Consumers (rest buffs, the
  // family dream, waking yawns, shipping settlement, the town layout swap) decide eligibility from THIS record and nothing
  // else: no global provenance token, no "what area am I in now", no live seat query.
  //
  //   { version: 1, id,                   // unique and increasing: the dedupe key against a repeated delivery
  //     kind: 'sleep'|'wait'|'dev',       // what the passage was (the owner's, or the winning vote's)
  //     source: 'menu'|'dummy'|'dev'|..., // who asked for it
  //     requestedHours, actualHours,      // what was chosen vs what really elapsed
  //     result: 'completed'|'cancelled',  // cancelled with actualHours > 0 is a genuine partial; actualHours === 0 changed nothing
  //     from: { day, time01 }, to: { day, time01 },
  //     participants: [{ playerId, characterId, local, kind, location: { areaId, x, y }, bed, seat }] }
  //
  // A participant is someone who took part in THIS passage with the context they captured when they lay down, including a
  // co-op sleeper whose own vote lost to a longer skip. `local` is relative to this client. `bed` is the farmhouse bed they
  // used ({ id, key, areaId, col, row, ownerPieceId }) or null; `seat` is the seat of a seated Wait or null. Beds have no
  // per-player owner today: ownership is the participant (characterId) plus the house piece (ownerPieceId) the bed is in.
  // A zero-hour passage is a no-op: it grants no benefit, yawn, dream or settlement.
  const completionListeners = new Set();
  let _completionSeq = 0;
  let lastCompletion = null;

  const finiteOrNull = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);

  function normalizeBed(bed) {
    if (!bed || typeof bed !== 'object') return null;
    return Object.freeze({
      id: bed.id ?? null, key: String(bed.key || ''), areaId: bed.areaId ?? bed.area ?? null,
      col: finiteOrNull(bed.col), row: finiteOrNull(bed.row), ownerPieceId: bed.ownerPieceId ?? null,
    });
  }

  // The seat a seated Wait is taken from, or null when the player is not seated.
  function seatSnapshot() {
    const sit = window.__hobunjiFurnitureDebug?.sitState;
    if (sit && sit.phase !== 'out') {
      return Object.freeze({ furnitureKey: sit.furnitureKey ?? null, furnitureId: sit.furnitureId ?? null, col: finiteOrNull(sit.col), row: finiteOrNull(sit.row), seatIndex: finiteOrNull(sit.seatIndex) });
    }
    return isSeatedReady() ? Object.freeze({ furnitureKey: null, furnitureId: null, col: null, row: null, seatIndex: null }) : null;
  }

  // Everything about THIS player's passage that must not change while it runs or waits in a co-op queue.
  function captureParticipantContext(kind) {
    const reg = window.ActorRegistry;
    const me = window.PlayerSocialPoses?.getPlayerEntity?.() || reg?.getLocalPlayer?.() || null;
    const passageKind = kind === 'sleep' ? 'sleep' : 'wait';
    return Object.freeze({
      kind: passageKind,
      playerId: (me && reg?.idOf?.(me)) || null,
      characterId: window.__hobunjiPlayerProfile?.characterId ?? null,
      location: Object.freeze({ areaId: (me && reg?.areaOf?.(me)) ?? window.Combat?.deps?.getCurrentArea?.() ?? null, x: finiteOrNull(me?.x), y: finiteOrNull(me?.y) }),
      bed: passageKind === 'sleep' ? (_passageContext?.bed || null) : null,
      seat: passageKind === 'wait' ? seatSnapshot() : null,
    });
  }

  function participantRecord(playerId, kind, context, local) {
    return Object.freeze({
      playerId, characterId: context?.characterId ?? null, local, kind: context?.kind || kind || null,
      location: context?.location || null, bed: context?.bed || null, seat: context?.seat || null,
    });
  }

  // A sleeper's health and stamina come back with the passage, for the local participant only and only for time that
  // really elapsed. This used to live in the local runner, so a sleeper whose vote lost never got it.
  function restoreLocalSleeper(record) {
    const me = record.participants.find(participant => participant.local);
    if (record.actualHours > 0 && me?.kind === 'sleep') restorePlayerAfterSleep();
  }

  function emitPassageCompletion({ kind, source, requestedHours, actualHours, cancelled, from, context, resolution }) {
    const reg = window.ActorRegistry;
    const localId = (reg && reg.idOf(reg.getLocalPlayer?.())) || null;
    const participants = resolution?.participants?.length
      ? resolution.participants.map(p => participantRecord(p.id, p.kind, p.context, p.id != null && p.id === localId))
      : (context ? [participantRecord(context.playerId, context.kind, context, true)] : []);
    const record = Object.freeze({
      version: 1, id: ++_completionSeq, kind, source: source || null,
      requestedHours: Number(requestedHours) || 0, actualHours: Math.max(0, Number(actualHours) || 0),
      result: cancelled ? 'cancelled' : 'completed',
      from: Object.freeze({ day: from?.day ?? null, time01: from?.time01 ?? null }),
      to: Object.freeze({ day: deps.calendar.day, time01: deps.calendar.time01 }),
      participants: Object.freeze(participants),
    });
    lastCompletion = record;
    restoreLocalSleeper(record);
    for (const listener of Array.from(completionListeners)) {
      try { listener(record); } catch (error) { debugLog(`passage listener failed: ${error?.message || error}`, 'warn'); }
    }
    window.dispatchEvent(new CustomEvent('hobunji-time-passage', { detail: record }));
    return record;
  }

  function onPassageComplete(listener) {
    if (typeof listener !== 'function') return () => {};
    completionListeners.add(listener);
    return () => completionListeners.delete(listener);
  }

  // Co-op: Wait/Sleep only advances time once every player is resting (js/time-consensus.js).
  // Confirming registers this player's vote and closes the menu; the passage runs when the vote
  // completes (as the winning skip) or is superseded by a longer skip from another player.
  async function confirmTimePassage() {
    const tc = window.TimeConsensus;
    const me = window.PlayerSocialPoses?.getPlayerEntity?.();
    if (tc?.shouldGate() && me && _timePassageKind && _timePassageUi && !_passageRunning) {
      const kind = _timePassageKind, hours = _selectedPassageHours;
      const context = captureParticipantContext(kind); // Frozen with THIS vote: it survives the queue, and comes back in resolution.participants even if another player's longer skip wins.
      const result = tc.requestRest(me, { kind, source: 'menu', minutes: hours * 60, context, run: resolution => { void runQueuedTimePassage(context, hours, resolution); } });
      if (result.state === 'waiting') (window.Combat?.deps?.showToast || window.showToast)?.(`💤 ${kind === 'sleep' ? 'Sleeping' : 'Resting'} — waiting for the others…`, true);
      if (!_passageRunning) closeTimePassageMenu(); // A winning vote already started the passage; do not cancel it.
      return;
    }
    return runTimePassage();
  }

  // The consensus decided this player's passage is the one that happens. The menu may have been closed while waiting.
  async function runQueuedTimePassage(context, hours, resolution = null) {
    if (_passageRunning) return;
    const kind = context?.kind === 'sleep' ? 'sleep' : 'wait';
    if (_timePassageKind !== kind || !_timePassageUi?.backdrop?.classList?.contains('open')) {
      if (!openTimePassage(kind, { bed: context?.bed })) return;
    }
    setSelectedPassageHours(hours);
    return runTimePassage({ context, resolution });
  }

  async function runTimePassage(options = {}) {
    if (!beginTimePassageRun()) return;
    const kind = _timePassageKind; // Captured because the shared modal state is cleared after transition completion.
    const hours = _selectedPassageHours; // Captured so the selected duration cannot change during the iris transition.
    const context = options.context || captureParticipantContext(kind); // Where, in what bed or seat and as whom this passage is being taken; fixed now, not re-read when it ends.
    _timePassageUi.confirm.disabled = true;
    _timePassageUi.backdrop.classList.add('transitioning');
    clearInterval(_passagePreviewTimer);
    _passagePreviewTimer = 0;
    try {
      await runIrisTransition(async () => {
        const from = { day: deps.calendar.day, time01: deps.calendar.time01 }; // Reported so completion consumers see where the passage began.
        await advanceBySelectedHours(kind, hours, remaining => renderTimePassageTick(remaining));
        persistCalendarSnapshot();
        window.WeatherFX?.updateRainState?.();
        emitPassageCompletion({ kind, source: options.resolution?.winner?.source || 'menu', requestedHours: hours, actualHours: _passageElapsedHours, cancelled: _passageCancelled, from, context, resolution: options.resolution });
      });
      debugLog(`${kind} advanced ${_passageElapsedHours}h -> ${formatCalendarDateTimeFull()}`);
    } catch (error) {
      debugLog(`${kind} failed: ${error?.message || error}`, 'error');
    } finally {
      finishTimePassageRun();
      _timePassageUi.confirm.disabled = false;
      closeTimePassageMenu({ keepLock: true, keepKind: true });
      _timePassageKind = null;
      releaseTimePassageLock();
      syncSeatedWaitButton();
    }
  }

  async function advanceBySelectedHours(kind, hours, onHourTick) {
    const totalHours = Math.max(1, Math.min(MAX_PASSAGE_HOURS, Math.round(Number(hours) || 1))); // Used to keep the fully-black progress loop bounded to the selector's legal duration.
    let tickDurationMs = TIME_PASSAGE_FIRST_TICK_MS; // Current visual hold duration; multiplied by 0.8 after every displayed hour.
    onHourTick?.(totalHours); // Shows the starting time and complete remaining count for the full first one-second tick.
    for (let elapsed = 1; elapsed <= totalHours; elapsed++) {
      if (_passageCancelled) break;
      await delayMs(tickDurationMs);
      if (_passageCancelled) break;
      await runPassageGates(kind, elapsed); // E.g. the midnight Day Review holds the clock at 24:00 until the player continues.
      const record = advanceClock({ hours: 1, source: kind }); // One represented hour through the shared pipeline: hour/day effects run exactly once.
      if (!record.applied) throw new Error(`time passage refused: ${record.reason}`);
      _passageElapsedHours = elapsed;
      const remainingHours = totalHours - elapsed; // Used as the direct countdown value instead of an elapsed/total fraction.
      onHourTick?.(remainingHours);
      tickDurationMs *= TIME_PASSAGE_TICK_DECAY;
    }
  }

  // Awaits every gate that wants to act before the next passage hour is advanced. The gate sees the
  // represented-hour span of that step; a step that wraps to the next raw day never contains midnight.
  async function runPassageGates(kind, hourIndex) {
    if (!clockGates.length) return;
    const target = previewAfterHours(1);
    const fromTime01 = deps.calendar.time01;
    const ctx = {
      kind, source: kind, hourIndex, day: deps.calendar.day, fromTime01, toTime01: target.time01, target,
      fromHour: getRepresentedHour(fromTime01), toHour: getRepresentedHour(target.time01), wrapsDay: target.day !== deps.calendar.day,
    };
    for (const gate of clockGates.slice()) {
      if (typeof gate.beforePassageHour !== 'function') continue;
      try { await gate.beforePassageHour(ctx); } catch (error) { debugLog(`clock gate ${gate.id || '?'} failed: ${error?.message || error}`, 'warn'); }
    }
  }

  // ── Dev Companion: time controls for testing time/weekday/season-gated
  // content. Same pipeline as Wait (so crops, schedules, weather and day
  // rollovers all run), just without the modal's paced countdown.
  let _devAdvanceBusy = false;
  async function devAdvanceHours(hours, options = {}) {
    if (_devAdvanceBusy) return { ok: false, error: 'A time skip is already running.' };
    if (_timePassageKind) return { ok: false, error: 'The Wait/Sleep menu is open.' };
    const total = Math.max(1, Math.min(24 * 7, Math.round(Number(hours) || 1)));
    _devAdvanceBusy = true;
    try {
      const from = { day: deps.calendar.day, time01: deps.calendar.time01 };
      const record = advanceClock({ hours: total, source: 'dev' });
      if (!record.applied) return { ok: false, error: `Time skip refused: ${record.reason}` };
      persistCalendarSnapshot();
      window.WeatherFX?.updateRainState?.();
      const resolution = options.resolution || null; // A co-op vote another player won: everyone who took part (with their own bed/seat) is in resolution.participants.
      emitPassageCompletion({ kind: resolution?.winner?.kind || 'dev', source: resolution?.winner?.source || 'dev', requestedHours: total, actualHours: total, cancelled: false, from, context: null, resolution });
      debugLog(`dev companion advanced ${total}h -> ${formatCalendarDateTimeFull()}`);
      return { ok: true, hours: total, now: formatCalendarDateTimeFull() };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    } finally {
      _devAdvanceBusy = false;
    }
  }

  // Sleeping away a jail term (js/jail-system.js): longer than the Sleep menu's limit, one iris close, no hour-by-hour countdown.
  async function serveHours(hours) {
    const total = Math.round(Number(hours) || 0);
    if (total < 1 || _devAdvanceBusy || _passageRunning || _timePassageKind) return false;
    buildTimePassageUi();
    _devAdvanceBusy = true;
    acquireTimePassageLock();
    let applied = false;
    try {
      const context = captureParticipantContext('sleep');
      await runIrisTransition(async () => {
        const from = { day: deps.calendar.day, time01: deps.calendar.time01 };
        applied = advanceClock({ hours: total, source: 'sleep' }).applied === true;
        if (!applied) return;
        persistCalendarSnapshot();
        window.WeatherFX?.updateRainState?.();
        emitPassageCompletion({ kind: 'sleep', source: 'jail', requestedHours: total, actualHours: total, cancelled: false, from, context, resolution: null });
      });
    } catch (error) {
      debugLog(`serving time failed: ${error?.message || error}`, 'error');
    } finally {
      _devAdvanceBusy = false;
      releaseTimePassageLock();
    }
    return applied;
  }

  // Hours until the start of the next `band` ('dawn'|'day'|'dusk'|'night') or
  // the next weekday/season, using the same classifiers dialogue conditions do.
  function devHoursUntil(test) {
    for (let hours = 1; hours <= 24 * 120; hours++) {
      const at = previewAfterHours(hours);
      const before = previewAfterHours(hours - 1);
      if (test(at) && !test(before)) return hours;
    }
    return null;
  }

  function timeOfDayAt(point) {
    return window.Fishing?.timeOfDay?.(getHour(point.time01)) || null;
  }

  function registerDevCompanionPanel() {
    const companion = window.DevCompanion;
    if (!companion?.registerPanel) return;
    const bands = ['dawn', 'day', 'dusk', 'night'];
    companion.registerPanel({
      id: 'time-weather',
      title: '🕰️ Time & weather',
      order: 20,
      when: () => window.__hobunjiGameStarted === true && !!deps?.calendar,
      render: () => {
        const now = { day: deps.calendar.day, time01: deps.calendar.time01 };
        const band = timeOfDayAt(now);
        const override = window.WeatherFX?.getDebugWeatherOwner?.() === 'dev-companion' ? window.WeatherFX.getDebugWeather() : null;
        return {
          summary: `${formatClockTime()} · ${band || '?'} · ${currentWeekdayName()} · ${currentSeason()?.name || '?'} · ${deps.calendar.weather}${override ? ' (forced)' : ''}`,
          rows: [['Clock speed', `${devTimeSpeed}× normal (clock and water; reload resets to 1×)`], ['Tothal cadence', `Every ${getTothalSchedule().intervalDays} days`], ['Next Tothal Shift', formatCalendarDateFull(nextTothalShiftDay()) + ' · 12:00 AM']],
          note: _devAdvanceBusy ? 'Advancing time…' : 'Skips run the real hour-by-hour time passage (crops, schedules, day rollover).',
          actions: [
            ...[0, 0.25, 0.5, 1, 2, 5, 10, 30, 60].map(speed => ({ id: 'speed', label: speed === 0 ? 'Paused' : `${speed}×`, args: { speed }, active: devTimeSpeed === speed, group: 'Clock speed' })),
            { id: 'hours', label: '+1h', args: { hours: 1 }, group: 'Skip' },
            { id: 'hours', label: '+3h', args: { hours: 3 }, group: 'Skip' },
            ...bands.map(target => ({ id: 'band', label: `→ ${target}`, args: { band: target }, active: band === target, group: 'Skip' })),
            { id: 'weekday', label: '→ next weekday', group: 'Skip' },
            { id: 'season', label: '→ next season', group: 'Skip', confirm: 'Skip ahead to the start of the next season? This advances many in-game days (crops, Tothal Shift, etc.).' },
            ...['clear', 'rain', 'storm'].map(mode => ({ id: 'weather', label: mode, args: { mode }, active: override === mode, group: 'Weather' })),
            { id: 'weather', label: 'natural', args: { mode: null }, active: !override, group: 'Weather' },
          ],
        };
      },
      onAction: (action, args) => {
        if (action === 'speed') {
          const speed = Number(args.speed); // Validates companion requests before changing the natural clock rate.
          if (!Number.isFinite(speed) || speed < 0 || speed > 60) return { ok: false, error: 'Clock speed must be between 0 and 60.' };
          devTimeSpeed = speed;
          return { ok: true, speed };
        }
        if (action === 'weather') {
          if (args.mode) window.WeatherFX?.setDebugWeather?.(args.mode, 'dev-companion');
          else window.WeatherFX?.clearDebugWeather?.('dev-companion');
          return { ok: true };
        }
        let hours = null;
        if (action === 'hours') hours = Number(args.hours) || 1;
        else if (action === 'band') hours = devHoursUntil(point => timeOfDayAt(point) === args.band);
        else if (action === 'weekday') hours = devHoursUntil(point => weekdayNameForDay(point.day) !== currentWeekdayName());
        else if (action === 'season') hours = devHoursUntil(point => seasonForDay(point.day)?.name !== currentSeason()?.name);
        if (!hours) return { ok: false, error: 'Could not find that time.' };
        return devAdvanceHours(hours);
      },
    });
  }

  function delayMs(ms) {
    return new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  }

  function restorePlayerAfterSleep() {
    const player = window.PlayerSocialPoses?.getPlayerEntity?.(); // Uses the existing player-runtime boundary rather than duplicating private game.js player state.
    if (!player) {
      debugLog('sleep completed but player runtime was unavailable for health/stamina restoration', 'warn');
      return;
    }
    if (Number.isFinite(player.maxHealth)) player.health = player.maxHealth;
    if (Number.isFinite(player.maxStamina)) player.stamina = player.maxStamina;
    window.ResourceSystem?.enforceCaps?.(player); // Prevents sleep restoration from exposing regular Stamina while Black Stamina debt is still active.
  }

  function persistCalendarSnapshot() {
    const worldId = window.__hobunjiPlayerProfile?.worldId; // Used to update only the active world's calendar record after a same-day skip.
    if (!worldId) return;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null'); // Used to preserve every non-calendar save field while updating this world.
      const world = (meta?.worlds || []).find(entry => entry.id === worldId); // Active world record receiving the time snapshot below.
      if (!world) return;
      world.calendar = {
        day: deps.calendar.day,
        time01: deps.calendar.time01,
        weather: deps.calendar.weather,
        isRaining: deps.calendar.isRaining,
        rainStrength: deps.calendar.rainStrength,
        nextRainWindows: deps.calendar.nextRainWindows,
        lastRainDay: deps.calendar.lastRainDay,
        tothalSchedule: snapshotTothalSchedule(), // Preserve the seed offset through same-day Sleep/Wait saves.
      };
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    } catch (error) {
      debugLog(`calendar save failed: ${error?.message || error}`, 'warn');
    }
  }

  function runIrisTransition(onClosed) {
    if (!_timePassageUi?.iris) return Promise.resolve().then(onClosed);
    const ui = _timePassageUi; // Used throughout this transition to avoid repeatedly dereferencing shared mutable UI state.
    const width = Math.max(1, window.innerWidth); // Used to size the SVG mask to the current viewport.
    const height = Math.max(1, window.innerHeight); // Used to size the SVG mask to the current viewport.
    const maxRadius = Math.hypot(width, height) * 0.55 + 4; // Used as a hole large enough to reveal every viewport corner before/after the iris.
    const minRadius = 0; // Used for a completely black midpoint while the visible hour count advances.
    ui.irisSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    for (const rect of [ui.irisBase, ui.irisBlack]) {
      rect.setAttribute('x', '0'); rect.setAttribute('y', '0');
      rect.setAttribute('width', String(width)); rect.setAttribute('height', String(height));
    }
    ui.irisHole.setAttribute('cx', String(width / 2));
    ui.irisHole.setAttribute('cy', String(height / 2));
    ui.irisHole.setAttribute('r', String(maxRadius));
    ui.iris.style.display = 'block';

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; // Used to shorten rather than remove the iris animation for reduced-motion users.
    const closeMs = reduced ? 120 : 480; // Used for the black iris-in duration.
    const openMs = reduced ? 140 : 560; // Used for the black iris-out duration after all hourly ticks finish.
    return animateIrisRadius(maxRadius, minRadius, closeMs)
      .then(() => delayMs(reduced ? 20 : 90))
      .then(() => Promise.resolve().then(onClosed))
      .then(() => delayMs(reduced ? 20 : 120))
      .then(() => animateIrisRadius(minRadius, maxRadius, openMs))
      .finally(() => { ui.iris.style.display = 'none'; });
  }

  function animateIrisRadius(from, to, durationMs) {
    return new Promise(resolve => {
      const start = performance.now(); // Used to normalize each animation frame to 0..1 progress.
      const step = now => {
        const t = Math.max(0, Math.min(1, (now - start) / Math.max(1, durationMs))); // Linear progress used to derive the eased radius below.
        const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // Smooth in/out curve for the classic movie-iris feel.
        _timePassageUi.irisHole.setAttribute('r', String(from + (to - from) * eased));
        if (t < 1) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
  }

  function actionButtonFromTarget(target) {
    const button = target?.closest?.('button'); // Used to normalize taps on nested icon/label spans back to their action button.
    return button && /^btn(?:Item)?Action\d+$/.test(button.id) ? button : null;
  }

  function buttonShowsSleep(button) {
    return !!button
      && !button.classList.contains('abt-hidden')
      && !button.classList.contains('blocked')
      && button.dataset.action === 'obj_interact'
      && /\bSleep\b/i.test(button.textContent || '');
  }

  function findSleepActionButton() {
    return ['btnAction1', 'btnAction2', 'btnAction3', 'btnItemAction1', 'btnItemAction2']
      .map(id => document.getElementById(id))
      .find(buttonShowsSleep) || null;
  }

  function isSeatedReady() {
    const stand = document.getElementById('btnAction1'); // Used as the authoritative DOM signal that game.js's private sitInteraction is active.
    return !!stand
      && !stand.classList.contains('abt-hidden')
      && stand.dataset.action === 'obj_stand'
      && !stand.classList.contains('blocked');
  }

  function desktopTapWindowMs() {
    return Number(window.SCRATCHBONES_CONFIG?.game?.desktopControls?.tapWindowMs) || 350;
  }

  function interceptedDesktopContext(key) {
    // Bed Sleep is owned by its action bridge and the live furniture callback; E must not bypass either.
    if (window.GameplayInputRouter?.seatedControlsOwned) return null; // Live bindings are routed by the seated control state.
    if (key === 'q') return isSeatedReady() && !document.getElementById('btnAction2')?.dataset?.worldInput ? 'wait' : null;
    return null;
  }

  function startInterceptedDesktopHold(key, kind) {
    const state = _interceptedDesktopHolds[key]; // Used to mirror game.js's existing tap-vs-hold state for this contextual interception.
    if (!state || state.down) return;
    state.down = true;
    state.held = false;
    state.kind = kind;
    state.timer = setTimeout(() => {
      if (!state.down) return;
      state.held = true;
      if (state.arc === 'item') window._desktopSelectionArc?.openItem?.();
      else window._desktopSelectionArc?.openTool?.();
    }, desktopTapWindowMs());
  }

  function finishInterceptedDesktopHold(key) {
    const state = _interceptedDesktopHolds[key]; // Used to decide whether release means contextual tap or close held selector.
    if (!state?.down) return false;
    state.down = false;
    if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
    const wasHeld = state.held; // Used to preserve selection-arc close behavior instead of opening Sleep/Wait after a hold.
    state.held = false;
    if (wasHeld) window._desktopSelectionArc?.close?.();
    else openTimePassage(state.kind);
    return true;
  }

  function cancelInterceptedDesktopHolds() {
    for (const state of Object.values(_interceptedDesktopHolds)) {
      if (state.timer) clearTimeout(state.timer);
      if (state.held) window._desktopSelectionArc?.close?.();
      state.down = false;
      state.held = false;
      state.timer = 0;
    }
    _seatedWaitPointerId = null;
    if (_seatedWaitContextMenuTimer) clearTimeout(_seatedWaitContextMenuTimer);
    _seatedWaitContextMenuTimer = 0;
  }

  function installActionInterceptors() {
    if (document.documentElement.dataset.timePassageInterceptors === '1') return;
    document.documentElement.dataset.timePassageInterceptors = '1';

    const interceptActionPointer = event => {
      const source='calendar-wait-arch:'+event.pointerId; // Release remains paired even if the button's action changes.
      const router=window.GameplayInputRouter;
      if(event.type==='pointerup'||event.type==='pointercancel'){
        if(router.routePhysical(null,event.type==='pointerup'?'release':'cancel',{source,event})){event.preventDefault();event.stopImmediatePropagation();}
        return;
      }
      const button = actionButtonFromTarget(event.target); // Action-arch button receiving this captured pointer event.
      const wantsWait = button?.dataset.action === 'calendar_wait'; // Used to route the injected seated Action 2 to Wait.
      if (!wantsWait || router?.seatedControlsOwned) return; // The shared arch owns seated Wait; preserve the legacy fallback only.
      event.preventDefault();
      event.stopImmediatePropagation();
      if(event.type==='pointerdown')router.routePhysical('action2','press',{source,event},(_id,phase)=>{
        if(phase==='release'&&isSeatedReady()&&button.dataset.action==='calendar_wait')openTimePassage('wait');
      });
    };
    document.addEventListener('pointerdown', interceptActionPointer, true);
    document.addEventListener('pointerup', interceptActionPointer, true);
    document.addEventListener('pointercancel', interceptActionPointer, true);
    document.addEventListener('click', interceptActionPointer, true);

    // Desktop E/Q normally distinguish a tap action from a hold that opens
    // the tool/item selection arc. Own the same tap-vs-hold sequence only in
    // bed/seated contexts so a tap opens the time menu while a hold preserves
    // the existing selector behavior.
    window.addEventListener('keydown', event => {
      if (_timePassageUi?.backdrop.classList.contains('open') || event.repeat) return;
      const key = event.code === 'KeyE' ? 'e' : event.code === 'KeyQ' ? 'q' : null; // Contextual key eligible for interception below.
      if (!key) return;
      const kind = interceptedDesktopContext(key); // Sleep/Wait context resolved from the live action arch.
      if (!kind) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.GameplayInputRouter.routePhysical('action2','press',{source:'calendar-wait-key:'+event.code,event},(_id,phase)=>{
        if(phase==='press')startInterceptedDesktopHold(key,kind);
        else if(phase==='release')finishInterceptedDesktopHold(key);
        else cancelInterceptedDesktopHolds();
      });
    }, true);

    window.addEventListener('keyup', event => {
      const key = event.code === 'KeyE' ? 'e' : event.code === 'KeyQ' ? 'q' : null; // Key whose captured hold state may need completion.
      if (!key || !_interceptedDesktopHolds[key].down) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.GameplayInputRouter.routePhysical(null,'release',{source:'calendar-wait-key:'+event.code,event});
    }, true);

    // The normal wheel handler checks game.js's private hold state, which is
    // intentionally bypassed above. Mirror its wheel-to-selection behavior so
    // holding E/Q over a bed/seat remains a complete selector.
    window.addEventListener('wheel', event => {
      const key = _interceptedDesktopHolds.q.down ? 'q' : _interceptedDesktopHolds.e.down ? 'e' : null; // Currently captured held selector, if any.
      if (!key) return;
      const state = _interceptedDesktopHolds[key]; // Hold/arc state mutated below to enter selector mode on first wheel tick.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!state.held) {
        state.held = true;
        if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
        if (state.arc === 'item') window._desktopSelectionArc?.openItem?.();
        else window._desktopSelectionArc?.openTool?.();
      }
      const direction = event.deltaY > 0 ? 1 : -1; // Same sign convention as game.js's existing held-wheel selector.
      if (state.arc === 'item') window._desktopSelectionArc?.scrollItem?.(-direction);
      else window._desktopSelectionArc?.scrollTool?.(-direction);
    }, { capture: true, passive: false });

    window.addEventListener('blur', cancelInterceptedDesktopHolds);

    // Right mouse is the desktop equivalent of Action 2. Arm on press but
    // open Wait only on release, matching every non-hold action. Keeping the
    // original page beneath the pointer until release also prevents the
    // browser's contextmenu event from landing on the newly opened backdrop.
    window.addEventListener('pointerdown', event => {
      if (window.GameplayInputRouter?.seatedControlsOwned || event.button !== 2 || event.pointerType !== 'mouse' || !isSeatedReady() || _timePassageUi?.backdrop.classList.contains('open')
          || document.getElementById('btnAction2')?.dataset?.worldInput) return; // The live world binding owns the modern Wait row.
      event.preventDefault();
      event.stopImmediatePropagation();
      _seatedWaitPointerId = event.pointerId;
      window.GameplayInputRouter.routePhysical('action2','press',{source:'calendar-wait-mouse:'+event.pointerId,event},(_id,phase)=>{
        if(phase==='release'&&isSeatedReady()&&!_timePassageUi?.backdrop.classList.contains('open'))openTimePassage('wait');
        if(phase!=='press')_seatedWaitPointerId=null;
      });
      if (_seatedWaitContextMenuTimer) clearTimeout(_seatedWaitContextMenuTimer);
      _seatedWaitContextMenuTimer = 0;
    }, true);

    window.addEventListener('pointerup', event => {
      if (event.button !== 2 || event.pointerId !== _seatedWaitPointerId) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      _seatedWaitPointerId = null;
      window.GameplayInputRouter.routePhysical(null,'release',{source:'calendar-wait-mouse:'+event.pointerId,event});
      _seatedWaitContextMenuTimer = setTimeout(() => { _seatedWaitContextMenuTimer = 0; }, 1000);
    }, true);

    window.addEventListener('pointercancel', event => {
      if (event.pointerId === _seatedWaitPointerId) window.GameplayInputRouter.routePhysical(null,'cancel',{source:'calendar-wait-mouse:'+event.pointerId,event});
    }, true);

    // Some browsers dispatch contextmenu after pointerup. Suppress it in the
    // complete seated right-click window, including just after the Wait modal
    // has replaced the canvas beneath the pointer.
    window.addEventListener('contextmenu', event => {
      if (_seatedWaitPointerId === null && !_seatedWaitContextMenuTimer) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (_seatedWaitContextMenuTimer) clearTimeout(_seatedWaitContextMenuTimer);
      _seatedWaitContextMenuTimer = 0;
    }, true);
  }

  function installSeatedWaitAction() {
    if (window.GameplayInputRouter?.seatedControlsOwned) return; // Do not mutate the canonical seated arch.
    const stack = document.getElementById('actionStack') || document.body; // Mutation root used to notice game.js refreshing the seated action arch.
    if (!stack || stack.dataset.calendarWaitObserved === '1') return;
    stack.dataset.calendarWaitObserved = '1';
    const observer = new MutationObserver(() => { // Keeps Action 2 present after game.js re-renders its private sitInteraction-only Stand layout.
      if (_syncingSeatedWait) return;
      queueMicrotask(syncSeatedWaitButton);
    });
    observer.observe(stack, { subtree: true, childList: true, attributes: true, characterData: true });
    syncSeatedWaitButton();
  }

  function syncSeatedWaitButton() {
    if (_syncingSeatedWait) return;
    const stand = document.getElementById('btnAction1'); // Existing seated Stand slot used as the private sitInteraction proxy.
    const wait = document.getElementById('btnAction2'); // Existing Action 2 slot repurposed only while the Stand proxy is present.
    if (!stand || !wait || (wait.dataset.worldInput && wait.dataset.action === 'calendar_wait')) return;
    _syncingSeatedWait = true;
    try {
      const seated = !stand.classList.contains('abt-hidden') && stand.dataset.action === 'obj_stand'; // Used to decide whether Wait should occupy Action 2.
      if (seated) {
        const blocked = stand.classList.contains('blocked'); // Keeps Wait disabled during the seat-in transition exactly when Stand is disabled.
        const keyBadge = window.matchMedia?.('(pointer: fine)')?.matches ? '<span class="abt-key">[Q]</span>' : ''; // Desktop-only badge matching the existing arch format.
        const waitHtml = `${keyBadge}<span class="abt-icon">⏳</span><span class="abt-label">Wait</span>`; // Avoids unnecessary DOM rewrites when game.js has not replaced the injected slot.
        if (wait.dataset.timePassageInjected !== '1') wait.dataset.timePassageInjected = '1';
        if (wait.dataset.action !== 'calendar_wait') wait.dataset.action = 'calendar_wait';
        if (wait.classList.contains('abt-hidden')) wait.classList.remove('abt-hidden');
        if (wait.classList.contains('blocked') !== blocked) wait.classList.toggle('blocked', blocked);
        if (wait.innerHTML !== waitHtml) wait.innerHTML = waitHtml;
      } else if (wait.dataset.timePassageInjected === '1') {
        // If game.js has already repopulated the slot with a real action,
        // leave that fresh content alone and only clear our marker.
        if (wait.dataset.action === 'calendar_wait') {
          wait.classList.add('abt-hidden');
          delete wait.dataset.action;
          wait.innerHTML = '';
        }
        delete wait.dataset.timePassageInjected;
      }
    } finally {
      _syncingSeatedWait = false;
    }
  }

  function timeDebugSnapshot() {
    if (!isInitialized()) {
      return {
        rawDay: null, time01: null, shortDate: null, fullDateTime: null, aotYear: null, tothalCycle: null, civilDayOfYear: null,
        monthNumber: null, monthName: null, dayOfMonth: null, regionalSeason: null, regionalSeasonWeek: null, isFirstriseNewYear: null,
        nextTothalShiftRawDay: null, nextTothalShiftDate: null, nextTothalSeedCycle: null,
        naturalClockTargetSecondsPerRepresentedDay: TARGET_DAY_LENGTH_SECONDS, naturalClockScale: naturalClockScale(), devTimeSpeed,
        fullDayClock: true, representedHour: getHour(), dayRolloverHour: morningHour(), effectiveDaySeconds: TARGET_DAY_LENGTH_SECONDS,
        modalKind: _timePassageKind, selectedHours: _selectedPassageHours, preview: null, seatedWaitReady: false, sleepTargetReady: false,
        playerRuntimeReady: !!window.PlayerSocialPoses?.getPlayerEntity?.(), worldId: window.__hobunjiPlayerProfile?.worldId || null, initialized: false,
      }; // Diagnostics are polled during parser/startup time; expose "not ready" state instead of dereferencing null deps.
    }
    const nextShiftDay = nextTothalShiftDay(); // Raw day used by the next-Tothal-Shift debug fields below.
    const target = previewAfterHours(_selectedPassageHours); // Current modal selection used by the preview debug field below.
    return {
      rawDay: deps?.calendar?.day ?? null,
      time01: deps?.calendar?.time01 ?? null,
      shortDate: deps ? formatCalendarDate() : null,
      fullDateTime: deps ? formatCalendarDateTimeFull() : null,
      aotYear: deps ? aotYearNumber() : null,
      tothalCycle: deps ? tothalCycle() : null,
      civilDayOfYear: deps ? dayOfYear() : null,
      monthNumber: deps ? monthNumber() : null,
      monthName: deps ? monthName() : null,
      dayOfMonth: deps ? dayOfMonth() : null,
      regionalSeason: deps ? seasonForDay().name : null,
      regionalSeasonWeek: deps ? weekOfSeason() : null,
      isFirstriseNewYear: deps ? isCivilYearStart() : null,
      tothalSchedule: { ...getTothalSchedule(), cycleOffset: tothalCycleOffset }, // Mobile Time Debug shows requested/effective cadence and migration.
      nextTothalShiftRawDay: deps ? nextShiftDay : null,
      nextTothalShiftDate: deps ? formatCalendarDateFull(nextShiftDay) + ' · 12:00 AM' : null,
      nextTothalSeedCycle: deps ? tothalCycle(nextShiftDay) : null,
      naturalClockTargetSecondsPerRepresentedDay: TARGET_DAY_LENGTH_SECONDS,
      naturalClockScale: naturalClockScale(), devTimeSpeed,
      fullDayClock: true, representedHour: getHour(), dayRolloverHour: morningHour(), effectiveDaySeconds: TARGET_DAY_LENGTH_SECONDS, // Folded in from sky-dome.js's former snapshot patch: other modules read these.
      clock: { role: clockRole, seq: clockSeq },
      lastCompletion: lastCompletion ? { id: lastCompletion.id, kind: lastCompletion.kind, source: lastCompletion.source, actualHours: lastCompletion.actualHours, result: lastCompletion.result, participants: lastCompletion.participants.length } : null,
      modalKind: _timePassageKind,
      selectedHours: _selectedPassageHours,
      passageRunning: _passageRunning, passageCancelled: _passageCancelled, elapsedHours: _passageElapsedHours,
      naturalGameHoursPerSecond: getNaturalGameHoursPerSecond(), // Mobile time diagnostics expose the exact rate consumed by water simulation.
      latestChange: 'Tothal wilderness regeneration starts at civil midnight, at the blizzard peak; ordinary days still roll over at 06:00.',
      preview: deps ? formatCalendarDateTimeFull(target.day, target.time01) : null,
      seatedWaitReady: isSeatedReady(),
      sleepTargetReady: !!findSleepActionButton(),
      playerRuntimeReady: !!window.PlayerSocialPoses?.getPlayerEntity?.(),
      worldId: window.__hobunjiPlayerProfile?.worldId || null,
      initialized: true,
    };
  }

  async function copyTimeDebug() {
    const text = `Time Debug\n${JSON.stringify(timeDebugSnapshot(), null, 2)}`; // Mobile-friendly plain-text report copied/prompted below.
    try {
      await navigator.clipboard.writeText(text);
      if (_timePassageUi?.debug) {
        const oldText = _timePassageUi.debug.textContent; // Used to restore the button label after transient copy feedback.
        _timePassageUi.debug.textContent = 'Copied';
        setTimeout(() => { if (_timePassageUi?.debug) _timePassageUi.debug.textContent = oldText; }, 1200);
      }
    } catch {
      window.prompt?.('Copy time debug:', text);
    }
    return text;
  }

  window.CalendarSystem = {
    init,
    isInitialized,
    getHour, getAbsoluteGameHour, getRawDay, getRawTime01, getRawClock,
    getNaturalGameHoursPerSecond,
    dayOfYear,
    yearNumber, // Civil year cycle (1-based, rolls on Firstrise 1); drives the AoT era number.
    tothalCycle, // Stable world-specific seed identity for every scheduled wilderness reshuffle.
    nextTothalShiftDay, isTothalShiftDay, isTothalShiftNight, getTothalSchedule,
    snapshotTothalSchedule, restoreTothalSchedule,
    aotYearNumber,
    weekOfYear,
    seasonCycleWeek,
    monthIndex,
    monthNumber,
    monthName,
    dayOfMonth,
    seasonForDay,
    currentSeason,
    weekOfSeason,
    weekdayIndexForCalendarDay,
    weekdayNameForDay,
    currentWeekdayIndex,
    currentWeekdayName,
    ordinalSuffix,
    formatCalendarDate,
    formatCalendarDateFull,
    formatClockTime,
    formatCalendarDateTimeFull,
    absDayForMonthStart,
    isCivilYearStart,
    nextCivilYearStartDay,
    previewAfterHours,
    openTimePassage,
    isTimePassageActive: () => !!(_timePassageKind || _passageRunning || _devAdvanceBusy || _timePassageUi?.iris.style.display === 'block'), // Actual modal/transition ownership, independent of developer clock speed.
    devAdvanceHours, serveHours,
    // The world clock (see "World clock" above): the only writers of calendar.day/time01.
    getRepresentedHour, // Continuous hour (24 = midnight); getHour() wraps to 0..24.
    advanceClock, tickNatural, restoreClock,
    registerClockHandlers, registerClockGate, onClockAdvance,
    onPassageComplete, getLastPassageCompletion: () => lastCompletion, // The one Sleep/Wait/dev completion record (see "Passage completion").
    setClockAuthority, getClockAuthority, getClockDebug,
    copyTimeDebug,
    timeDebugSnapshot,
    renderCalendarPanel,
    // Same black iris close/reopen used by the Wait-in-chair/Sleep time skip
    // (runIrisTransition, above) — exposed so other systems (see game.js's
    // map-layout live swap) can play the identical transition around their
    // own work instead of re-implementing the iris mask. Builds the iris DOM
    // on first use (normally lazy, via openTimePassage) since a player who
    // never opened Wait/Sleep this session wouldn't have it yet.
    runScreenTransition: (onClosed) => { buildTimePassageUi(); return runIrisTransition(onClosed); },
    constants: Object.freeze({
      FIRST_AOT_YEAR,
      DAYS_PER_MONTH,
      YEAR_LENGTH_DAYS,
      MONTH_NAMES: [...MONTH_NAMES],
      TARGET_DAY_LENGTH_SECONDS,
      FULL_DAY_CYCLE: true, // The represented day is the full 24 hours (folded in from sky-dome.js's former constants patch).
      DAY_ROLLOVER_HOUR: 6,
    }),
  };
})();
