// Camera setting profiles that compose with the regular shoulder-cam settings
// (window.CameraProfiles), extracted from game.js so profile data, defaults and
// persistence have one owner and can be tested without the camera itself.
//
// The reins profile is the wagon driver seat's own zoom / horizontal / vertical
// offsets, in exactly the regular Settings -> Camera terms: zoom is a unitless
// multiplier shown as a percent (1 = 100%, higher = closer), offsets are tiles
// along the camera's right/up axes. Defaults (100% / 0.70 / 0.35) reproduce
// roughly today's driving framing once the old hidden wagon pull-back/lift are
// folded in. Regular zoom/offsets are session-only today; the reins profile
// persists under one versioned key, written only on user input.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CameraProfiles = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';
  const REINS_STORAGE_KEY = 'hobunji.reinsCamera.v1';
  const REINS_DEFAULTS = Object.freeze({ zoom: 1, offsetH: 0.70, offsetV: 0.35 });
  const ZOOM_MIN = 0.75, ZOOM_MAX = 2.5; // Same clamp as the regular wheel zoom.
  const OFFSET_MIN = -1, OFFSET_MAX = 1; // Same range as the regular offset sliders.

  const clamp = (value, min, max, fallback) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
  };

  // Per-field fallback: a corrupt or partial stored profile keeps the fields
  // that are usable instead of resetting the whole profile.
  function normalizeReins(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      zoom: clamp(source.zoom, ZOOM_MIN, ZOOM_MAX, REINS_DEFAULTS.zoom),
      offsetH: clamp(source.offsetH, OFFSET_MIN, OFFSET_MAX, REINS_DEFAULTS.offsetH),
      offsetV: clamp(source.offsetV, OFFSET_MIN, OFFSET_MAX, REINS_DEFAULTS.offsetV),
    };
  }

  function loadReins(storage) {
    try {
      const raw = storage?.getItem?.(REINS_STORAGE_KEY);
      return normalizeReins(raw ? JSON.parse(raw) : null);
    } catch {
      return normalizeReins(null);
    }
  }

  function saveReins(storage, profile) {
    const normalized = normalizeReins(profile);
    try { storage?.setItem?.(REINS_STORAGE_KEY, JSON.stringify(normalized)); } catch { /* private mode */ }
    return normalized;
  }

  return Object.freeze({
    REINS_STORAGE_KEY, REINS_DEFAULTS, ZOOM_MIN, ZOOM_MAX, OFFSET_MIN, OFFSET_MAX,
    normalizeReins, loadReins, saveReins,
  });
});
