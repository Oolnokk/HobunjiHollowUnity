// Global game preference reset. Startup is the single place where all owners
// reconstruct their defaults; never copy DOM values or clear save storage wholesale.
(function (root) {
  'use strict';
  const MARKER = 'hobunji.resetAllSettings.pending.v1'; // One-shot handoff across the guarded reload.
  // Only explicitly audited preference keys. Never include character/world records,
  // folder/cloud identities, checkpoints, authored editor drafts or authored songs.
  const LOCAL_KEYS = Object.freeze([
    // Controls, camera, combat and HUD.
    'scratchbones.inputBindings.v1', 'scratchbones.controllerLookSensitivity.v1',
    'scratchbones.controllerInvertY.v1', 'hobunjiTapHoldExtraDelayMs.v1',
    'hobunji.qolHotkeys.v1', 'hobunji.lyreNoteKeys.v1', 'musicSystemDemoSettingsV13',
    'hobunji.kurrayaPuzzleSettings.v1', 'hobunjiMobileAutoTargetEnabled',
    'hobunjiScreenShake', 'hobunji.reinsCamera.v1', 'hobunjiRuinTracker', 'hobunjiVitalsAnimations',
    'hobunjiVitalsNames', 'hobunjiCombatAfterimages', 'hobunji-condition-streaks', 'hobunji.dungeonMist.enabled',
    // Audio.
    'hobunji.audioMix.v1', 'hobunjiMusicTrackGains.v2', 'hobunjiMusicTrackGains.v1',
    'hobunjiMusicTrackGainSelected.v1',
    // Rendering, performance and visual diagnostics.
    'hobunjiRenderOptimizations', 'hobunjiPainterlyPostprocessMode',
    'hobunjiGeometryDetailTier.v1', 'hobunjiGeometryQualityProfiles.v1',
    'hobunjiGlobalGeometryOptimize60.v1', 'hobunjiWildlifeWakeTiles',
    'hobunjiWildlifeCombatReleaseTiles', 'hobunjiRenderContext', 'hobunjiRenderer',
    'hobunjiPngPortraitsFlipped', 'hobunji_player_mesh_budget_v1',
    'hobunji_fps_counter_v1', 'hobunji_perf_profiler_v1', 'hobunji_tree_asset_mode_v1',
    'hobunji_disable_backdrop_blur_v1', 'hobunji_force_hidden_panels_v1',
    'hobunji_gpu_sync_diagnostic_v1', 'hobunji_cloud_forest_tree_wall_v1',
    'hobunjiMaxFrameDtMs', 'hobunjiFacetedRocks', 'hobunjiStatueDebris',
    'hobunjiTreeInstancingOptIn', 'hobunjiTreeBatching', 'hobunjiWildernessResidency',
    'hobunjiOffAreaNpcTick', 'hobunjiRemoteAreaTick', 'hobunji.xrayHierarchy.v1',
    'hobunji.xrayHierarchy.diagnostics.v1',
    // Developer controls and UI preferences, even when hidden.
    'hobunjiDevMode', 'hobunjiDebugHitboxes', 'hobunjiDebugInteractionRay',
    'hobunjiDebugShoulderPetAttachmentPoints', 'hobunji_ui_element_editor_show_v1',
    'hobunji_debug_categories_v1', 'hobunji_dev_switchbox_v1',
    'toolMetalRecolorDebug', 'hobunjiTapDebug', 'hobunji.glErrorTrap',
    'hobunjiGroundPoseTrace', 'hobunjiFishingDebug',
    'hobunji.devRandomRuinPuzzleOptions.v2', 'hobunji.devRuinSingleRoomPuzzle.v1',
    'hobunji.devRandomRuinDarkness.v1', 'hobunji.devRandomRuinDebugMarkers.v2',
    'hobunji.devRandomRuinConfigOverride.v1', 'hobunjiRuinDebugBadge',
    'hobunji_baby_head_warp_scale_v1', 'hobunji_baby_head_shortening_v2',
    'hobunji_baby_head_shortening_v1',
  ]);
  const SESSION_KEYS = Object.freeze([
    'hobunji_ui_element_editor_overrides_v1', 'hobunjiAutosavePause.v1',
    'hobunjiFestivalTestPrefs.v1',
  ]); // Session-only preferences; never remove pending save/restore handoffs.

  function pendingSaveTransition(local, session) {
    // Recovery and quick-load transactions are save state, not preferences.
    if (session.getItem('hobunjiFestivalTestSession.v1') || local.getItem('hobunjiFestivalTestRecovery.v1')) {
      return 'Exit the festival test before resetting settings.';
    }
    if (session.getItem('hobunjiQuickLoadPending.v1')) return 'Finish the pending quick load before resetting settings.';
    return '';
  }

  function scheduleReset(session) {
    // Verify the handoff was actually written before the guard reloads.
    try {
      session.setItem(MARKER, '1');
      if (session.getItem(MARKER) !== '1') throw new Error('Could not schedule settings reset.');
    } catch (error) {
      try { session.removeItem(MARKER); } catch (_) {}
      throw error;
    }
  }

  function applyPendingReset(local, session) {
    try {
      if (session.getItem(MARKER) !== '1') return null;
      const blocker = pendingSaveTransition(local, session); // Recheck before touching any stored preferences.
      if (blocker) {
        session.removeItem(MARKER);
        return { ok: false, error: blocker };
      }
      // Read all existing values first so a storage access failure cannot leave
      // a partially reset set without a way to restore it.
      const entries = [ [local, LOCAL_KEYS], [session, SESSION_KEYS] ]
        .flatMap(([storage, keys]) => keys.map(key => ({ storage, key, value: storage.getItem(key) })))
        .filter(entry => entry.value !== null);
      const removed = []; // Roll back preferences if any removal fails.
      try {
        for (const entry of entries) {
          removed.push(entry);
          entry.storage.removeItem(entry.key);
          if (entry.storage.getItem(entry.key) !== null) throw new Error('Could not remove ' + entry.key);
        }
        session.removeItem(MARKER);
        if (session.getItem(MARKER) !== null) throw new Error('Could not consume reset request.');
        return { ok: true, removed: removed.length };
      } catch (error) {
        const rollbackFailures = []; // Expose a partial rollback on mobile rather than silently claiming recovery.
        const rollback = () => {
          for (const entry of removed) {
            try {
              if (entry.storage.getItem(entry.key) !== entry.value) entry.storage.setItem(entry.key, entry.value);
              if (entry.storage.getItem(entry.key) !== entry.value) rollbackFailures.push(entry.key);
            } catch (_) { rollbackFailures.push(entry.key); }
          }
        };
        // A quota failure restoring a preference must never evict a save checkpoint.
        if (root.HobunjiStorageQuota?.withoutRecoveryEviction) root.HobunjiStorageQuota.withoutRecoveryEviction(rollback);
        else rollback();
        // Clear the marker on failure; never repeat a destructive action silently.
        try { session.removeItem(MARKER); } catch (_) {}
        return { ok: false, error: String(error?.message || error)
          + (rollbackFailures.length ? '; could not restore ' + rollbackFailures.length + ' preference(s).' : ''),
          rollbackFailures };
      }
    } catch (error) {
      try { session.removeItem(MARKER); } catch (_) {}
      return { ok: false, error: String(error?.message || error) };
    }
  }

  const previewArena = root.__hobunjiPrecreatorArena?.temporary === true
    || /(?:^|[?&])previewArena=1(?:&|$)/.test(root.location?.search || ''); // Includes a preview whose storage isolation failed.
  let result = null; // Mobile-facing receipt, available after the fresh boot.
  if (!previewArena) {
    try { result = applyPendingReset(root.localStorage, root.sessionStorage); }
    catch (error) { result = { ok: false, error: String(error?.message || error) }; }
  }

  function install() {
    const button = root.document.getElementById('resetAllSettingsBtn');
    const status = root.document.getElementById('resetAllSettingsStatus');
    if (!button || !status) return;
    if (previewArena) { button.disabled = true; return; }
    if (result) status.textContent = result.ok
      ? 'All settings restored to defaults (' + result.removed + ' stored overrides removed).'
      : 'Settings reset could not finish: ' + result.error;
    button.addEventListener('click', async () => {
      const guard = root.FolderSaveQuitGuard; // Reuse the same save safety checks as Quit.
      if (!guard?.guardedQuit) {
        status.textContent = 'Reset unavailable: safe save-and-quit has not loaded.';
        return;
      }
      try {
        const festival = root.HobunjiQuickSave?.festivalStatus?.(); // The recovery owner also detects durable markers restored after a tab closes.
        if (festival && festival.phase !== 'idle') {
          status.textContent = 'Exit the festival test before resetting settings.';
          return;
        }
        const blocker = pendingSaveTransition(root.localStorage, root.sessionStorage); // Protect durable recovery even before the quick-save owner initializes.
        if (blocker) {
          status.textContent = blocker;
          return;
        }
      } catch (error) {
        status.textContent = 'Reset unavailable: ' + String(error?.message || error);
        return;
      }
      if (!root.confirm('Reset ALL game settings to their current defaults, including keyboard/controller bindings and developer settings? Your characters, worlds and save folder will be kept. The game will save and return to save selection.')) return;
      status.textContent = 'Saving before resetting settings…';
      try {
        await guard.guardedQuit(button, {
          beforeReload() {
            const blocker = pendingSaveTransition(root.localStorage, root.sessionStorage); // Save awaits may have started a new transition.
            if (blocker) throw new Error(blocker);
            scheduleReset(root.sessionStorage);
            status.textContent = 'Settings reset scheduled. Reloading…';
          },
        });
      } catch (error) {
        status.textContent = 'Settings reset failed: ' + String(error?.message || error);
      }
      // The guard returns without reloading on a failed/cancelled save.
      if (status.textContent === 'Saving before resetting settings…') {
        status.textContent = 'Reset cancelled or save failed. Settings were not changed.';
      }
    });
  }

  root.AllSettingsReset = Object.freeze({
    applyPendingReset, scheduleReset, localKeys: LOCAL_KEYS, sessionKeys: SESSION_KEYS,
    snapshot: () => ({ result, localKeys: LOCAL_KEYS.length, sessionKeys: SESSION_KEYS.length,
      latestChange: 'One confirmed reset reloads all game preference owners from shipped defaults without erasing saves.' }),
  });
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})(window);
