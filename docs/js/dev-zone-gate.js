// Dev-only destination policy. Called by the shared semantic area-navigation executor,
// never by physical input listeners or a per-frame controller filter.
(() => {
  'use strict';

  if (window.DevZoneGate?.installed) return;

  const BLOCKED_ZONE_IDS = new Set(['map_eastern_mire']); // Unfinished destinations requiring Dev Mode.
  const TOAST_TEXT = 'That zone is under construction.';
  const TOAST_MS = 2200;
  let toastTimer = 0; // Replaces the previous hide timer on a new rejected travel attempt.
  let blockedAttempts = 0; // On-demand mobile diagnostics.

  function devModeEnabled() {
    return !!document.getElementById('settingDevMode')?.checked;
  }

  function isBlocked(transition) {
    return transition?.target === 'zone' && BLOCKED_ZONE_IDS.has(transition.targetMapId) && !devModeEnabled();
  }

  function showConstructionToast() {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = TOAST_TEXT;
    toast.classList.remove('ok');
    toast.classList.add('fail', 'show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.classList.remove('show', 'fail');
      toastTimer = 0;
    }, TOAST_MS);
  }

  function allowTransition(transition) {
    if (!isBlocked(transition)) return true;
    blockedAttempts++;
    showConstructionToast();
    window.__farmLog?.(`[dev-zone-gate] blocked navigation into ${transition.targetMapId}; Dev Mode is off.`, 'info', 'world');
    return false;
  }

  window.DevZoneGate = Object.freeze({
    installed: true,
    blockedZoneIds: Object.freeze([...BLOCKED_ZONE_IDS]),
    allowTransition,
    getDebug: () => ({
      devMode: devModeEnabled(),
      blockedAttempts,
      policy: 'semantic-navigation',
      recentChange: 'Eastern Mire still requires Dev Mode; unrelated gameplay inputs remain available.',
    }),
  });

  window.__farmLog?.('[dev-zone-gate] initialized: Eastern Mire is Dev Mode-only; Western Slope is open in normal play.', 'info', 'world');
})();
