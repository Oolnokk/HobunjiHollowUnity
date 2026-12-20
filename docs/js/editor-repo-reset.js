// Editor-wide "Reset to repo": removes every authoring draft/override this origin
// keeps in browser storage so each editor mode and tab reloads from the repository.
//
// Why this exists: every commit-pinned githack URL shares one origin, so autosaves
// and rig/head-rig overrides written by an older session are restored on top of a
// newer commit's authored values and look like "stuff getting cached".
//
// Never touches game saves, checkpoints, cloud/folder identities or game
// preferences (those have their own reset in js/all-settings-reset.js).
(function (root) {
  'use strict';
  // Exact editor/override keys plus stems (matched as prefixes) for versioned families.
  const EXACT = Object.freeze([
    'hobunji_animal_head_rigs_v1', // Head-rigger previews; the game and editor read them over the authored rigs.
    'hobunji_db_source_mode_v1', // Local DB override switch ("local" instead of repo).
    'hobunjiNpcPlaneAvatarRepoViewer.kurrayaProfiles.v1',
    'hobunjiGameplayBackdropRepoViewer.creatureProfiles.v1',
  ]);
  const PREFIXES = Object.freeze([
    'hobunji_local_db_override_v1_',
    'hobunjiMultiAvatarAnimationAuthor.', 'hobunjiSingleAvatarAnimationAuthor.',
    'hobunji.multi-avatar-animation.', 'hobunji.single-avatar-animation.',
    'hobunjiAttachmentRigProfiles.', 'hobunji.attachment-rig-profiles.',
    'hobunjiFullCharacterRigScales.', 'hobunjiFullCharacterApprovedScales.',
    'hobunjiFullCharacterNpcAges.', 'hobunjiFullCharacterScale.',
    'hobunjiAuthoredExtremityScalars.', 'hobunjiIndependentExtremityAxes.',
    'hobunjiMaoaoExtremityScalars.', 'hobunjiLongoranAuthorTuning.',
    'hobunjiLongoranSpeciesTuning.', 'hobunji.longoran-author-tuning.',
    'hobunji.character-age-rig-', 'hobunji.handShoulderPoints.',
    'hobunji.handModelProfiles.', 'hobunji.handToolGrips.', 'hobunji.pants-rigs.',
    'hobunji.familyBabyCarryPose.', 'hobunji.portraitMouthPoints.',
    'hobunji.omgurku-connector.', 'hobunji.omgurku.', 'hobunji.hybrid-placement.',
    'hobunji.weaponIdleStances.', 'hobunji.rig-dump.',
  ]);
  // Repository source settings: the ref falls back to the page's pinned commit once cleared.
  const SOURCE_SETTINGS = 'hobunjiNpcPlaneAvatarRepoViewer.source.v1';

  function isEditorKey(key) {
    const name = String(key || '');
    return name === SOURCE_SETTINGS || EXACT.includes(name) || PREFIXES.some(prefix => name.startsWith(prefix));
  }

  function matchingKeys(storage = root.localStorage) {
    const keys = [];
    try { for (let i = 0; i < storage.length; i++) { const key = storage.key(i); if (isEditorKey(key)) keys.push(key); } }
    catch (_) {}
    return keys.sort();
  }

  async function clearHttpCaches() {
    // Cache Storage and service workers only ever hold re-fetchable copies of repo files.
    let caches = 0, workers = 0;
    try {
      if (root.caches?.keys) for (const name of await root.caches.keys()) { if (await root.caches.delete(name)) caches++; }
    } catch (_) {}
    try {
      const registrations = await root.navigator?.serviceWorker?.getRegistrations?.() || [];
      for (const registration of registrations) { if (await registration.unregister()) workers++; }
    } catch (_) {}
    return { caches, workers };
  }

  async function reset({ reload = true, storages = [root.localStorage, root.sessionStorage] } = {}) {
    const removed = [];
    for (const storage of storages) {
      if (!storage) continue;
      for (const key of matchingKeys(storage)) {
        try { storage.removeItem(key); removed.push(key); } catch (_) {}
      }
    }
    const http = await clearHttpCaches();
    if (reload && root.location) {
      const url = new URL(root.location.href);
      url.searchParams.set('_repoReset', String(Date.now())); // Also bypasses the page's own HTTP cache entry.
      root.location.replace(url.href);
    }
    return { removed, ...http };
  }

  function bindButton(button, { confirmMessage } = {}) {
    if (!button || button.dataset.repoResetBound) return;
    button.dataset.repoResetBound = '1';
    button.addEventListener('click', async () => {
      const keys = matchingKeys();
      const message = confirmMessage || ('Reset every editor mode and tab to the repository?\n\n'
        + 'This removes ' + keys.length + ' saved editor draft/override entr' + (keys.length === 1 ? 'y' : 'ies')
        + ' (autosaved projects, rig coordinates, scales, head-rig previews, local DB overrides) and reloads. '
        + 'Export anything you want to keep first. Game saves are not touched.');
      if (root.confirm && !root.confirm(message)) return;
      button.disabled = true;
      await reset();
    });
  }

  root.HobunjiEditorRepoReset = Object.freeze({ isEditorKey, matchingKeys, reset, bindButton, EXACT, PREFIXES });
})(typeof window !== 'undefined' ? window : globalThis);
