// Bootstrap the sanitized latest-authored rig snapshot, allowlisted Mao-ao
// shoulder authoring, NPC-only species inheritance, shared whole-rig scale,
// runtime head-scale bridge, Pixel Probe character-rig verification, species-relative
// Shoulder Cam framing, Shoulder Cam reset controls, Mao-ao arm tint correction,
// and Full Character Scale workspace.
(() => {
  'use strict';
  const selfUrl = document.currentScript?.src ? new URL('./', document.currentScript.src) : null;
  const base = selfUrl || new URL('./js/', location.href);
  const needsAgeAuthoring = /\/tools\/animation-author\/(?:index\.html)?$/.test(location.pathname); // Only the editor needs family age defaults ahead of lineup.
  const urls = [
    new URL('../config/character-rig-scale-defaults.js?v=20261213nuhonganSize90v1', base).href,
    ...(needsAgeAuthoring ? [
      new URL('../config/romance-config.js?v=20261127infantHead65', base).href, // Authoring stage defaults precede lineup registration.
      new URL('character-age-rig-config.js?v=20261127infantHead65', base).href, // Shared runtime/author age proportions.
    ] : []),
    new URL('attachment-rig-latest-authored-snapshot-core.js?v=20261201bakedLimbs2', base).href,
    new URL('character-rig-maoao-authored-20260905.js?v=20260905b', base).href,
    new URL('mammakhbuur-species-runtime.js?v=20261126neckAudit2', base).href,
    new URL('nuhongan-species-runtime.js?v=20261213nuhonganSize90v2', base).href,
    new URL('longoran-species-runtime.js?v=20261126h58b0f37', base).href,
    new URL('harlyao-species-runtime.js?v=20261126neckAudit2', base).href,
    new URL('omgurku-connector-rig.js?v=20261022pantsFallback1', base).href,
    ...(window.CreatureRunTiming ? [] : [new URL('creature-run-timing.js?v=20261204runTiming3', base).href]), // Shared pose timing is also available in standalone rig editors.
    new URL('omgurku-species-runtime.js?v=20261208coatQueue1', base).href,
    new URL('bipedal-monster-assembler.js?v=20261204h78adfb4', base).href,
    new URL('skeleton-species-runtime.js?v=20261115worldPerch1', base).href,
    new URL('harlyao-skeleton-species-runtime.js?v=20261126neckAudit2', base).href,
    new URL('mao-ao-skeleton-species-runtime.js?v=20261101maoskelrear1', base).href,
    new URL('boney-shinjimi-skeleton-species-runtime.js?v=20261116boney1', base).href,
    new URL('maskbound-guardian-species-runtime.js?v=20261101maskrear1', base).href,
    new URL('porakaneki-species-runtime.js?v=20260924poracolor2&rearHead=1', base).href,
    new URL('character-rig-scale.js?v=20261202rigScale2', base).href,
    new URL('character-rig-scale-avatar-runtime.js?v=20261126neckAudit2', base).href,
    new URL('maoao-arm-tint-runtime.js?v=20260907a', base).href,
    new URL('shoulder-camera-character-framing.js?v=20261024h224e340', base).href,
    new URL('shoulder-camera-reset-button.js?v=20261007h767d135', base).href,
    new URL('character-scale-comparison-host-bridge.js?v=20261213nuhonganSize90v2', base).href,
    new URL('character-scale-comparison.js?v=20261212starterPantsAudit3', base).href,
    new URL('character-scale-comparison-body-input-guard.js?v=20261126neckAudit2', base).href,
    new URL('character-scale-comparison-presentation.js?v=20261126neckAudit2', base).href,
    new URL('animation-author-rig-gameplay-appearance.js?v=20261017a', base).href,
  ];
  const loadSequentially = list => list.reduce((promise, src) => promise.then(() => new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  })), Promise.resolve());
  if (document.readyState === 'loading' && document.currentScript) {
    window.HobunjiLatestAuthoredRigReady = Promise.resolve();
    for (const src of urls) document.write(`<script src="${src}"><\/script>`);
    window.addEventListener('DOMContentLoaded', () => window.HOBUNJI_ATTACHMENT_RIG_LATEST_AUTHORED?.apply?.(), { once: true }); // All late-installed rigs are present before normal startup.
  } else {
    window.__enemyWorkshopPreloadScripts?.(urls); // Workshop-only download hints; preserve the ordered rig installation.
    const ready = loadSequentially(urls).then(() => window.HOBUNJI_ATTACHMENT_RIG_LATEST_AUTHORED?.apply?.()); // Publish late-installed profiles before dynamic tools build actors.
    window.HobunjiLatestAuthoredRigReady = ready;
    ready.catch(error => console.warn('[attachment-rig-bootstrap]', error));
  }
})();
