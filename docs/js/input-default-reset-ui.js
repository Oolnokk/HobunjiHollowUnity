// Adds separate Reset to Defaults controls beneath the keyboard and controller
// binding lists and owns Settings order, developer visibility, and companion controls.
//
// This file keeps the historical input-default-reset-ui.js path because the
// controller helper loader already owns it, but SettingsMenuOrder below is the
// single presentation-order authority for #mpSettings. Feature modules remain
// responsible for creating and wiring their own controls. This module groups
// their finished sections, gates developer UI, and forwards companion edits
// through the original handlers so there is still one owner per setting.
(() => {
  'use strict';

  if (window.InputDefaultsResetUI?.installed) return;

  const TARGETS = Object.freeze([
    { device: 'desktop', containerId: 'desktopInputBindings', rowId: 'desktopInputResetDefaultsRow', label: 'Reset Keyboard to Defaults' },
    { device: 'controller', containerId: 'controllerInputBindings', rowId: 'controllerInputResetDefaultsRow', label: 'Reset Controller to Defaults' },
  ]); // Used by the observer and explicit refresh hook so both input sections get independent reset controls.

  const SETTINGS_SECTION_ORDER = Object.freeze([
    'Primary Save Folder',
    'Cloud Save',
    'Painterly',
    'Combat',
    'World',
    'Camera',
    'Input',
    'Visual Effects',
    'Billboard Sprites',
    'Weeds',
    'Performance',
    'Progression',
    'World testing',
    'Audio calibration',
    'Cloud Forest (perf testing)',
    'Nearby Projectile Cover (perf testing)',
    'Dev Tools',
  ]); // Used to keep the Settings menu grouped by player intent instead of whichever runtime helper happened to insert first.

  const SETTINGS_SECTION_RANKS = new Map(SETTINGS_SECTION_ORDER.map((label, index) => [label, index * 100])); // Used by organizeSettingsPane() to sort known headings while leaving future/unknown sections in a predictable slot.
  SETTINGS_SECTION_RANKS.set('Local Save Folder', SETTINGS_SECTION_RANKS.get('Primary Save Folder')); // The folder-save module renames this heading after boot; both labels must sort identically before/after that rename.

  const DEV_SECTION_LABELS = new Set(['Weeds', 'Cloud Forest (perf testing)', 'Nearby Projectile Cover (perf testing)', 'Audio calibration', 'Progression', 'World testing']); // Audited authoring/test sections; player graphics, saves, camera, and bindings stay available.
  const DIAGNOSTIC_TOGGLES = ['settingUiEditMode', 'settingShowHitboxes', 'settingShowInteractionRaycast', 'settingShowShoulderPetAttachmentPoints', 'settingPerfProfiler', 'settingTraceLivestockCallers', 'settingDisableBackdropBlur', 'settingForceHiddenPanels', 'settingGpuSyncDiagnostic']; // Turned off through their existing change handlers when leaving Dev Mode.
  const COMPANION_SETTINGS = [
    { id: 'display', title: 'Developer display', controls: ['settingUiEditMode', 'settingShowHitboxes', 'settingShowInteractionRaycast', 'settingShowShoulderPetAttachmentPoints', 'settingFlipPngPortraits'] },
    { id: 'world', title: 'World testing', controls: ['settingWeed3D', 'settingCrouch', 'settingBanditCamps', 'devWildernessLabSize', 'devTeleportDenBtn', 'devTeleportArenaBtn', 'devTeleportEmptyRoomBtn', 'devTeleportWildernessLabBtn', 'devRegenerateWildernessLabBtn', 'devRandomTestRuinBtn', 'devRandomRuinDarknessEnabled', 'devRandomRuinDarknessSeverity', 'devRandomRuinDebugMarkers'] },
    { id: 'cloud-forest', title: 'Cloud Forest tuning', controls: ['settingCloudForestFog', 'settingCloudForestShortCull', 'settingCloudForestCullRadius', 'settingCloudForestFadeStart', 'settingCloudForestOutlineRadius', 'settingCloudForestFogInnerRadius', 'settingCloudForestFogInnerOpacity', 'settingCloudForestFogMiddleRadius', 'settingCloudForestFogMiddleOpacity', 'settingCloudForestFogOuterRadius', 'settingCloudForestFogOuterOpacity', 'settingCloudForestBgForest', 'settingCloudForestResetDefaults'] },
    { id: 'projectile-cover', title: 'Projectile cover testing', controls: ['settingVolumeCollisionMaster', 'settingVolumeCollisionProjectiles', 'settingVolumeCollisionAlpha'] },
    { id: 'audio-calibration', title: 'Audio calibration', controls: ['settingMusicTrackGainSong', 'settingMusicTrackGain', 'settingMusicTrackGainReset'] },
    { id: 'performance', title: 'Performance diagnostics', controls: [], rootId: 'hobunjiPerfDebugSettings' },
  ]; // Mirrors existing controls through their owning event handlers; no gameplay setting is reimplemented here.
  let devModeControl = null; // Tracks the one checkbox listener even if a later Settings renderer replaces its node.

  let observer = null; // Watches Settings re-renders because InputSettingsPanel and several runtime helpers add/replace Settings content after boot.
  let refreshQueued = false; // Coalesces bursts of DOM mutations into one reset-button + Settings-order refresh per animation frame.
  let lastOrderChangedAt = 0; // Used by the in-game debug surface to show whether the organizer recently had to repair section order.

  function resetDevice(device, status) {
    const reset = window.InputBindings?.resetDeviceToDefaults; // Uses the binding layer's device-isolated reset so UI code never reconstructs defaults itself.
    if (typeof reset !== 'function') {
      if (status) status.textContent = 'Reset is unavailable until input bindings finish loading.';
      return false;
    }
    const ok = reset(device); // Restores this device only, including only this device's authored mode shifts.
    if (!ok) {
      if (status) status.textContent = 'Could not reset controls.';
      return false;
    }
    window.InputSettingsPanel?.render?.();
    return true;
  }

  function appendResetControl(target) {
    const container = document.getElementById(target.containerId); // Anchors the button directly inside the corresponding keyboard/controller section.
    if (!container || document.getElementById(target.rowId)) return false;

    const row = document.createElement('div'); // Uses the same row class as Copy Controls JSON so alignment stays consistent with existing Settings styling.
    row.id = target.rowId;
    row.className = 'input-binding-row input-reset-defaults-row';

    const spacer = document.createElement('span'); // Preserves the existing two-column binding row alignment without introducing a stylesheet dependency.
    const button = document.createElement('button'); // Gives keyboard/controller their own independently actionable reset affordance.
    button.type = 'button';
    button.className = 'settings-small-btn';
    button.textContent = target.label;

    const status = document.createElement('div'); // Surfaces reset failures in-game/mobile instead of relying on the browser console.
    status.className = 'input-binding-warning';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    button.addEventListener('click', () => resetDevice(target.device, status));
    row.append(spacer, button, status);
    container.appendChild(row);
    return true;
  }

  function settingsTitleLabel(title) {
    if (!title) return '';
    const directLabel = [...title.children].find(child => child.tagName === 'SPAN'); // Cloud Forest's title also contains a reset button; use its label span so button text cannot become part of the sort key.
    const raw = directLabel?.textContent || title.textContent || '';
    return raw.trim().replace(/\s+/g, ' ');
  }

  function ensureWorldSection() {
    const banditToggle = document.getElementById('settingBanditCamps'); // Developer world-generation switch kept separate from projectile collision testing.
    const banditRow = banditToggle?.closest?.('.settings-row'); // Used to move only the Bandit Camps setting without touching its behavior or input id.
    if (!banditRow) return false;

    let title = document.getElementById('worldSettingsTitle'); // Stable heading id lets later refreshes verify the row remains in its own semantic section.
    if (!title) {
      title = document.createElement('div');
      title.id = 'worldSettingsTitle';
      title.className = 'settings-section-title';
      title.style.marginTop = '10px';
      title.textContent = 'World testing';
      title.setAttribute('data-dev-only', '');
      banditRow.before(title);
      return true;
    }

    if (title.nextElementSibling !== banditRow) {
      banditRow.before(title);
      return true;
    }
    return false;
  }

  function progressionSplitsInput(title, lastInputRow) {
    if (!title || !lastInputRow || typeof title.compareDocumentPosition !== 'function') return false;
    return Boolean(title.compareDocumentPosition(lastInputRow) & Node.DOCUMENT_POSITION_FOLLOWING); // True only when the Progression heading appears before the final Lyre row, meaning it is actually cutting the Input section in half.
  }

  function ensureProgressionBoundary() {
    const title = document.getElementById('progressionResetSettingsTitle'); // Runtime-injected Progression heading that historically lands after Held Mode Shifts, before later Lyre input rows.
    const lastInputRow = document.getElementById('lyreFreeplayKeySettings')?.closest?.('.settings-row'); // Last authored row in the Input section; Progression must not appear before this row.
    if (!progressionSplitsInput(title, lastInputRow)) return false;

    const skillRow = document.getElementById('resetSkillProgressBtn')?.closest?.('.settings-row'); // First destructive Progression action moved together with its heading.
    const moteRow = document.getElementById('resetMotesOfProwessBtn')?.closest?.('.settings-row'); // Second destructive Progression action moved together with its heading.
    const status = document.getElementById('progressionResetStatus'); // Mobile-safe result/error readout that belongs to the Progression section.
    const progressionNodes = [title, skillRow, moteRow, status].filter(Boolean); // Complete injected Progression block moved as one unit without recreating listeners.
    if (!progressionNodes.length) return false;

    const fragment = document.createDocumentFragment(); // Preserves existing nodes/listeners while repairing the section boundary before the general section sorter runs.
    for (const node of progressionNodes) fragment.appendChild(node);
    lastInputRow.after(fragment);
    return true;
  }

  function collectSettingsSections(pane) {
    const children = [...pane.children]; // Snapshot used so grouping is stable even when the organizer later moves whole sections.
    const sections = [];
    let active = null;

    for (const child of children) {
      if (child.classList?.contains('settings-section-title')) {
        active = {
          title: child,
          label: settingsTitleLabel(child),
          nodes: [child],
          originalIndex: sections.length,
        }; // Stores the title plus every following sibling up to the next title as one indivisible Settings section.
        sections.push(active);
      } else if (active) {
        active.nodes.push(child);
      }
    }
    return sections;
  }

  function sectionRank(section) {
    if (SETTINGS_SECTION_RANKS.has(section.label)) return SETTINGS_SECTION_RANKS.get(section.label);
    return 950 + (section.originalIndex / 1000); // Future/unknown sections stay after normal player settings but before the explicit Progression/advanced/developer blocks.
  }

  function devModeEnabled() {
    return !!document.getElementById('settingDevMode')?.checked;
  }

  function markDeveloperSettings(pane) {
    for (const section of collectSettingsSections(pane)) {
      if (!DEV_SECTION_LABELS.has(section.label) && section.label !== 'Dev Tools') continue;
      for (const node of section.nodes) {
        if (section.label === 'Dev Tools' && (node === section.title || node.contains(document.getElementById('settingDevMode')))) continue;
        if (!node.hasAttribute('data-dev-only')) node.setAttribute('data-dev-only', '');
      }
    }
  }

  function syncDeveloperVisibility() {
    const enabled = devModeEnabled(); // Uses the authoritative game checkbox, including its restored preference after boot.
    if (document.body?.dataset.devMode !== String(enabled)) document.body.dataset.devMode = String(enabled);
    if (enabled) return;
    const portraitBudget = window.PNGPlaneAvatar?.meshBudget; // Shared production default ensures hiding Dev Mode does not restore the old 100% experimental topology.
    portraitBudget?.setPortraitDensityPercent?.(portraitBudget.defaultPortraitDensityPercent); // Discard the developer override but preserve the 40%-per-axis game baseline.
    window.PNGPlaneAvatar?.meshBudget?.setPortraitWireframeEnabled?.(false); // Restore painted portraits if Dev Mode is disabled.
    for (const id of DIAGNOSTIC_TOGGLES) {
      const control = document.getElementById(id); // Clearing hidden live diagnostics also stops their renderer/profiler overhead.
      if (!control?.checked) continue;
      control.checked = false;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const debugTab = document.querySelector('.mp-tab[data-mpanel="debug"]'); // Returning from a hidden developer pane must leave controller focus on an available menu.
    if (debugTab?.classList.contains('active')) document.querySelector('.mp-tab[data-mpanel="settings"]')?.click();
  }

  function companionControls(spec) {
    const ids = spec.rootId // Diagnostic controls are injected by PerformanceDebug after game boot.
      ? [...(document.getElementById(spec.rootId)?.querySelectorAll('input[id], select[id]') || [])].map(control => control.id)
      : spec.controls;
    return ids.map(id => document.getElementById(id)).filter(Boolean);
  }

  function settingAction(control) {
    const row = control.closest('.settings-row') || control.closest('label'); // Reuses the owner's visible label instead of exposing internal ids in the companion.
    const label = control.getAttribute('aria-label') || row?.querySelector('.settings-name')?.textContent?.trim() || row?.querySelector('span')?.textContent?.trim() || control.textContent?.trim() || control.id;
    const args = { controlId: control.id }; // Binds every companion action to an explicitly audited control.
    if (control.type === 'checkbox') return { id: 'toggle', label, args: { ...args, checked: !control.checked }, active: control.checked };
    if (control.tagName === 'SELECT') return { id: 'value', label, args, value: control.value, options: [...control.options].filter(option => !option.disabled).map(option => ({ value: option.value, label: option.textContent })) };
    if (control.type === 'range' || control.type === 'number') return { id: 'value', label, args, value: control.value, input: { min: control.min, max: control.max, step: control.step || 'any' } };
    if (control.tagName === 'BUTTON') return { id: 'click', label: row ? `${label} · ${control.textContent.trim()}` : label, args };
    return null;
  }

  function applyCompanionSetting(spec, action, args) {
    const control = companionControls(spec).find(element => element.id === args.controlId); // Rejects forged ids, stale controls, and disabled controls before invoking their owners.
    if (!devModeEnabled() || !control || control.disabled) return { ok: false, error: 'This developer setting is unavailable.' };
    if (action === 'click' && control.tagName === 'BUTTON') {
      control.click();
      return { ok: true };
    }
    if (action === 'toggle' && control.type === 'checkbox' && typeof args.checked === 'boolean') control.checked = args.checked;
    else if (action === 'value' && control.tagName === 'SELECT') {
      if (![...control.options].some(option => !option.disabled && option.value === String(args.value))) return { ok: false, error: 'Choose an available option.' };
      control.value = String(args.value);
    } else if (action === 'value' && ['range', 'number'].includes(control.type)) {
      const value = Number(args.value); // Validates bounds before range inputs could silently clamp an invalid request.
      if (!['number', 'string'].includes(typeof args.value) || String(args.value).trim() === '' || !Number.isFinite(value) || (control.min !== '' && value < Number(control.min)) || (control.max !== '' && value > Number(control.max))) return { ok: false, error: 'Value is outside this setting’s range.' };
      const step = control.step === 'any' ? 0 : Number(control.step || 1); // Checks before native range inputs can silently round a fractional request.
      const steps = step > 0 ? (value - Number(control.min || 0)) / step : 0; // Uses the input's authored minimum as its step base.
      if (Math.abs(steps - Math.round(steps)) > 1e-7) return { ok: false, error: 'Value does not match this setting’s step.' };
      const previous = control.value; // Restored if the native input rejects a fractional step or other constraint.
      control.value = String(value);
      if (control.validity && !control.validity.valid) { control.value = previous; return { ok: false, error: 'Value does not match this setting’s step.' }; }
    } else return { ok: false, error: 'Unsupported setting action.' };
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }

  function registerCompanionSettings() {
    COMPANION_SETTINGS.forEach((spec, index) => window.DevCompanion?.registerCheatPanel?.({
      id: `settings-${spec.id}`, title: spec.title, order: 50 + index,
      tab: spec.id === 'cloud-forest' ? 'visual' : 'now', // Keep world cheats and nonvisual settings in Now.
      when: () => companionControls(spec).length > 0,
      render: () => ({ actions: companionControls(spec).filter(control => !control.disabled).map(settingAction).filter(Boolean) }),
      onAction: (action, args) => applyCompanionSetting(spec, action, args),
    }));
  }

  function organizeSettingsPane() {
    const pane = document.querySelector('#mpSettings > .settings-pane'); // Only the real Settings pane is reordered; similarly styled Farm/Stable sections are intentionally ignored.
    if (!pane) return false;

    ensureWorldSection();
    ensureProgressionBoundary();
    markDeveloperSettings(pane);
    const sections = collectSettingsSections(pane);
    if (sections.length < 2) return false;

    const ordered = [...sections].sort((a, b) => {
      const rankDelta = sectionRank(a) - sectionRank(b);
      return rankDelta || (a.originalIndex - b.originalIndex);
    }); // Stable sort preserves author order among any future sections this version does not know yet.

    const alreadyOrdered = ordered.every((section, index) => section === sections[index]);
    if (alreadyOrdered) return false;

    const fragment = document.createDocumentFragment(); // Moves each existing node rather than cloning/rebuilding it, preserving listeners, ids, values, and module-owned state.
    for (const section of ordered) {
      for (const node of section.nodes) fragment.appendChild(node);
    }
    pane.appendChild(fragment);
    lastOrderChangedAt = Date.now();
    return true;
  }

  function refreshSettingsUi() {
    refreshQueued = false;
    const control = document.getElementById('settingDevMode'); // Binds the existing switch once; its normal game listener remains the state/persistence owner.
    if (control && control !== devModeControl) {
      devModeControl?.removeEventListener('change', syncDeveloperVisibility);
      control.addEventListener('change', syncDeveloperVisibility);
      devModeControl = control;
    }
    for (const target of TARGETS) appendResetControl(target);
    organizeSettingsPane();
    syncDeveloperVisibility();
  }

  function queueRefresh() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(refreshSettingsUi);
  }

  function currentSettingsOrder() {
    const pane = document.querySelector('#mpSettings > .settings-pane'); // Used by the mobile-safe debug surface to report the actual rendered heading sequence.
    if (!pane) return [];
    return [...pane.children]
      .filter(child => child.classList?.contains('settings-section-title'))
      .map(settingsTitleLabel);
  }

  function inputBoundaryIsIntact() {
    const title = document.getElementById('progressionResetSettingsTitle'); // Compared with the final Input row to expose the exact historical split-input failure in diagnostics.
    const lastInputRow = document.getElementById('lyreFreeplayKeySettings')?.closest?.('.settings-row'); // Same boundary anchor used by ensureProgressionBoundary().
    return !progressionSplitsInput(title, lastInputRow);
  }

  function boot() {
    registerCompanionSettings();
    refreshSettingsUi();
    if (observer || !document.body || typeof MutationObserver !== 'function') return;
    observer = new MutationObserver(queueRefresh); // Re-adds missing reset rows and re-applies deterministic section order after late runtime injections.
    // Every row this file reads or writes lives inside #mpSettings (static
    // Settings markup, present from load), so watching document.body's entire
    // subtree meant any unrelated DOM change anywhere queued a refresh for no
    // reason.
    observer.observe(document.getElementById('mpSettings') || document.body, { childList: true, subtree: true });
  }

  window.addEventListener('hobunji-input-bindings-reset', queueRefresh);

  window.SettingsMenuOrder = Object.freeze({
    refresh: organizeSettingsPane,
    getDebug: () => ({
      currentOrder: currentSettingsOrder(),
      devMode: devModeEnabled(),
      hiddenDeveloperNodes: devModeEnabled() ? 0 : document.querySelectorAll('#mpSettings [data-dev-only]').length,
      latestChange: 'Developer tuning, diagnostics, teleports, and progression resets are hidden outside Dev Mode; companion settings reuse the original controls.',
      intendedOrder: [...SETTINGS_SECTION_ORDER],
      worldSectionPresent: Boolean(document.getElementById('worldSettingsTitle')),
      banditCampsUnderWorld: document.getElementById('worldSettingsTitle')?.nextElementSibling?.contains?.(document.getElementById('settingBanditCamps')) || false,
      inputBoundaryIntact: inputBoundaryIsIntact(),
      lastOrderChangedAt,
      observing: Boolean(observer),
    }),
  });

  window.InputDefaultsResetUI = Object.freeze({
    installed: true,
    refresh: refreshSettingsUi,
    resetDevice,
    getDebug: () => ({
      desktopButtonPresent: Boolean(document.getElementById('desktopInputResetDefaultsRow')),
      controllerButtonPresent: Boolean(document.getElementById('controllerInputResetDefaultsRow')),
      settingsOrder: currentSettingsOrder(),
      inputBoundaryIntact: inputBoundaryIsIntact(),
      observing: Boolean(observer),
    }),
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();