(() => {
  'use strict';
  // Rig inspection utilities followed by mobile-friendly Pixel Probe diagnostics.
  const scriptUrls = [
    "js/transform-dump-utils.js?v=20261017h3ce7f8d",
    "js/character-rig-pixel-probe-runtime.js?v=script-fc57abb32b522c59",
    "js/rig-transform-dump.js?v=20261029rigdump1",
    "js/scene-load-summary.js?v=20261126sceneLoad2", // On-demand hostile/companion counts for comparable probe reports.
    "js/probe-performance-capture.js?v=20261208hitchFrame1", // Bounded, opt-in timing window, before Pixel Probe.
    "js/gl-error-trap.js?v=20261204glTrap1", // Opt-in (?glErrorTrap=1): names the object behind GL draw errors.
    "js/pixel-probe.js?v=20261212crossbowOrbitProbe1"
  ]; // Cache versions are owned by this feature area, rather than the shared index page.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
