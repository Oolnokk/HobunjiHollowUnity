// Locale definitions the Tothal Shift stamps into the wilderness (moved out of
// game.js's loadStampableLocaleDefs). Great Fey shrines, the Researcher's
// Tent and ruin-entrance templates are randomly placed each Shift; dwellings
// are excluded (see FIXED_LOCALE_LANDMARKS in js/wilderness-map.js).
//
// Fetched once per page load and cached -- the locale JSON files rarely
// change mid-session, and every Tothal Shift needs the same list.
(() => {
  'use strict';

  // den_entrance templates are never stamped themselves; the generator reads
  // their terrain anchors to fit procedural dens into cliffs (js/den-cliff-placement.js).
  const STAMPED_CATEGORIES = new Set(['great_fey_shrine', 'story_poi', 'ruin_entrance', 'den_entrance', 'life_totem']);
  let deps = null;
  let promise = null;

  function log(message, level) { (deps?.debugLog || console.log)(message, level); }

  function isStamped(entry) { return STAMPED_CATEGORIES.has(entry?.category); }

  function load() {
    if (promise) return promise;
    promise = (async () => {
      // Local override (see docs/js/local-db-overrides.js): unlike the
      // single-file databases, locale-editor's workspace holds the FULL
      // content of every locale it has loaded (not just an index), so an
      // active 'locales' override supplies already-fetched docs directly and
      // skips the index+per-file fetch below entirely.
      if (window.LocalDBOverrides?.getSourceMode() === 'local') {
        const override = window.LocalDBOverrides.getOverride('locales');
        if (override?.locales) return override.locales.filter(isStamped);
      }
      try {
        const idxRes = await fetch('config/locales/index.json?v=20261202localeElevation');
        if (!idxRes.ok) throw new Error(`HTTP ${idxRes.status}`);
        const idx = await idxRes.json();
        // Fetched in parallel (the boot-time Tothal Shift, and so the first
        // wilderness entry, waits on this); results keep index order.
        const loaded = await Promise.all((idx.locales || []).filter(isStamped).map(async entry => {
          try {
            const r = await fetch(entry.file + (entry.id === 'locale_five_blossoms_gold' ? '?v=20261118goldWesternSlope1' : '')); // Gold moved out of the Mire; bypass stale cached locale JSON on existing devices.
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return await r.json();
          } catch (e) { log(`Tothal Shift: locale load failed for ${entry.file}: ${e.message}`, 'warn'); return null; }
        }));
        return loaded.filter(Boolean);
      } catch (e) {
        log('Tothal Shift: locale index load failed: ' + e.message, 'warn');
        return [];
      }
    })();
    return promise;
  }

  window.StampableLocaleDefs = Object.freeze({ init(injected) { deps = injected; }, load, isStamped, STAMPED_CATEGORIES });
})();
