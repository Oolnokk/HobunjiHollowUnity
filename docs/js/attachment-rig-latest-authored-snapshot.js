// Bootstrap the rig runtime (the file name is historical: the 2026-09-04 snapshot and
// 2026-09-05 Mao-ao shoulder overlays it once loaded were baked into
// config/attachment-rig-profiles.js and retired on 2026-12-21): NPC-only species inheritance, shared whole-rig scale,
// runtime head-scale bridge, Pixel Probe character-rig verification, species-relative
// Shoulder Cam framing, Shoulder Cam reset controls, Mao-ao arm tint correction,
// and Full Character Scale workspace.
(() => {
  'use strict';
  const selfUrl = document.currentScript?.src ? new URL('./', document.currentScript.src) : null;
  const base = selfUrl || new URL('./js/', location.href);
  const needsAgeAuthoring = /\/tools\/animation-author\/(?:index\.html)?$/.test(location.pathname); // Only the editor needs family age defaults ahead of lineup.
  const urls = [
    new URL('../config/character-rig-scale-defaults.js?v=20261227h9749238', base).href,
    ...(needsAgeAuthoring ? [
      new URL('../config/romance-config.js?v=20261127infantHead65', base).href, // Authoring stage defaults precede lineup registration.
      new URL('character-age-rig-config.js?v=20261127infantHead65', base).href, // Shared runtime/author age proportions.
    ] : []),
    new URL('mammakhbuur-species-runtime.js?v=20261221hcc60c37', base).href,
    new URL('nuhongan-species-runtime.js?v=20261221h488a347', base).href,
    new URL('longoran-species-runtime.js?v=20261227h13216a6', base).href,
    new URL('harlyao-species-runtime.js?v=20261219hcd1bdd0', base).href,
    new URL('omgurku-connector-rig.js?v=20261022pantsFallback1', base).href,
    ...(window.CreatureRunTiming ? [] : [new URL('creature-run-timing.js?v=20261204runTiming3', base).href]), // Shared pose timing is also available in standalone rig editors.
    new URL('omgurku-species-runtime.js?v=20261219hf224864', base).href,
    new URL('bipedal-monster-assembler.js?v=20261204h78adfb4', base).href,
    new URL('skeleton-species-runtime.js?v=20261115worldPerch1', base).href,
    new URL('harlyao-skeleton-species-runtime.js?v=20261219ha1fca7d', base).href,
    new URL('mao-ao-skeleton-species-runtime.js?v=20261219h8bfa2a4', base).href,
    new URL('boney-shinjimi-skeleton-species-runtime.js?v=20261219hdae1afa', base).href,
    new URL('maskbound-guardian-species-runtime.js?v=20261219h9bdb3c7', base).href,
    new URL('porakaneki-species-runtime.js?v=20261219h8c5076d&rearHead=1', base).href,
    new URL('character-rig-scale.js?v=20261227h63e521e', base).href,
    new URL('character-rig-scale-avatar-runtime.js?v=20261126neckAudit2', base).href,
    new URL('maoao-arm-tint-runtime.js?v=20260907a', base).href,
    new URL('shoulder-camera-character-framing.js?v=20261227he299d99', base).href,
    new URL('shoulder-camera-reset-button.js?v=20261007h767d135', base).href,
    new URL('character-scale-comparison-undo.js?v=1', base).href,
    new URL('character-scale-comparison-host-bridge.js?v=20261227h7214c06', base).href,
    new URL('character-scale-comparison.js?v=20261227h9754ff8', base).href,
    new URL('character-scale-comparison-body-input-guard.js?v=20261227hd71072e', base).href,
    new URL('character-scale-comparison-presentation.js?v=20261227he19b217', base).href,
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
