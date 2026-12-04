// Shared pose timing for ordinary animals, hybrid lower bodies and authoring previews.
(() => {
  'use strict';
  if (window.CreatureRunTiming) return; // Both the gameplay and rig bootstrap can reach this script.
  const RUN1_CYCLE_RATIO = 0.7; // Extended pose share; the compressed kickoff occupies the remainder.
  function frameSpan(frame, frameCount) {
    return frameCount === 2 ? (frame === 0 ? 2 * RUN1_CYCLE_RATIO : 2 * (1 - RUN1_CYCLE_RATIO)) : 1;
  }
  function frameIndex(progress, frameCount) {
    const phase = progress % frameCount; // Legacy equal-frame units preserve the full cycle length.
    return frameCount === 2 ? (phase + 1e-9 < frameSpan(0, 2) ? 0 : 1) : Math.floor(phase);
  }
  window.CreatureRunTiming = Object.freeze({ RUN1_CYCLE_RATIO, frameSpan, frameIndex });
})();
