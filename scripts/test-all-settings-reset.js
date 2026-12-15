const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/all-settings-reset.js', 'utf8');
function storage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: key => data.has(key) ? data.get(key) : null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key),
  };
}
const local = storage({
  hobunjiSaveMeta: 'worlds and characters',
  hobunjiPlayerProfile: 'active player',
  'hobunji.kurrayaPuzzleSongs.v1': 'authored song',
  'hobunji.kurrayaCustomSample.v1': 'authored audio sample',
  'hobunjiSaveCheckpoint.manual.v1': 'recovery checkpoint',
  'hobunji_farm_layout_v3:w': 'farm layout',
  'hobunji_local_db_override_v1_items': 'authored database',
  'scratchbones.inputBindings.v1': 'custom bindings',
  'hobunji.audioMix.v1': 'custom audio',
  hobunjiRenderOptimizations: 'custom graphics',
  hobunjiDevMode: '1',
  'hobunjiGeometryQualityProfiles.v1': 'custom geometry',
});
const session = storage({
  hobunji_ui_element_editor_overrides_v1: 'custom layout',
  'hobunjiAutosavePause.v1': 'paused',
  'hobunjiOnboardingPendingFarmSetup.v1': 'save handoff',
});
const button = { addEventListener(name, handler) { this.click = handler; } };
const status = { textContent: '' };
let confirm = false;
let safe = false;
let scheduled = false;
function boot(overrides = {}) {
  const window = { localStorage: local, sessionStorage: session, confirm: () => confirm,
    document: { readyState: 'complete', getElementById: id => id === 'resetAllSettingsBtn' ? button : status },
    FolderSaveQuitGuard: { async guardedQuit(_button, options) {
      if (safe) { options.beforeReload(); scheduled = true; }
    } },
    ...overrides,
  };
  vm.runInNewContext(source, { window });
  return window.AllSettingsReset;
}
(async () => {
  let api = boot();
  assert.equal(api.snapshot().result, null);
  await button.click();
  assert.equal(scheduled, false, 'cancel does not schedule a reset');
  confirm = true;
  await button.click();
  assert.equal(scheduled, false, 'save failure does not schedule a reset');
  assert.equal(local.getItem('hobunjiDevMode'), '1');
  safe = true;
  await button.click();
  assert.equal(scheduled, true);
  assert.equal(local.getItem('hobunjiDevMode'), '1', 'reset happens on next boot, not before save');
  api = boot();
  assert.equal(api.snapshot().result.ok, true);
  assert.equal(api.snapshot().result.removed, 7);
  for (const key of ['scratchbones.inputBindings.v1','hobunji.audioMix.v1','hobunjiRenderOptimizations','hobunjiDevMode','hobunjiGeometryQualityProfiles.v1']) assert.equal(local.getItem(key), null);
  assert.equal(session.getItem('hobunji_ui_element_editor_overrides_v1'), null);
  assert.equal(session.getItem('hobunjiAutosavePause.v1'), null);
  assert.equal(local.getItem('hobunjiSaveMeta'), 'worlds and characters');
  assert.equal(local.getItem('hobunjiPlayerProfile'), 'active player');
  assert.equal(local.getItem('hobunji.kurrayaPuzzleSongs.v1'), 'authored song');
  assert.equal(local.getItem('hobunji.kurrayaCustomSample.v1'), 'authored audio sample');
  assert.equal(local.getItem('hobunjiSaveCheckpoint.manual.v1'), 'recovery checkpoint');
  assert.equal(local.getItem('hobunji_farm_layout_v3:w'), 'farm layout');
  assert.equal(local.getItem('hobunji_local_db_override_v1_items'), 'authored database');
  assert.equal(session.getItem('hobunjiOnboardingPendingFarmSetup.v1'), 'save handoff');
  local.setItem('hobunjiDevMode', '1');
  assert.equal(boot().snapshot().result, null, 'reset marker is one-shot');
  assert.equal(local.getItem('hobunjiDevMode'), '1');
  // Verify the complete registered preference inventory is reset, including the renderer selector.
  for (const key of api.localKeys) local.setItem(key, 'override');
  for (const key of api.sessionKeys) session.setItem(key, 'override');
  api.scheduleReset(session);
  const preview = boot({ location: { search: '?previewArena=1' } });
  assert.equal(preview.snapshot().result, null, 'preview cannot consume a real reset request');
  assert.equal(local.getItem('hobunjiRenderer'), 'override');
  assert.equal(button.disabled, true);
  button.disabled = false;
  api = boot();
  assert.equal(api.snapshot().result.removed, api.localKeys.length + api.sessionKeys.length);
  for (const key of api.localKeys) assert.equal(local.getItem(key), null, key);
  for (const key of api.sessionKeys) assert.equal(session.getItem(key), null, key);
  assert.equal(local.getItem('hobunjiSaveMeta'), 'worlds and characters');

  // Festival tests must retain their autosave pause and original recovery slot.
  session.setItem('hobunjiFestivalTestSession.v1', 'active');
  session.setItem('hobunjiAutosavePause.v1', 'paused');
  local.setItem('hobunjiFestivalTestRecovery.v1', 'recovery');
  scheduled = false;
  await button.click();
  assert.equal(scheduled, false);
  assert.match(status.textContent, /Exit the festival test/);
  api.scheduleReset(session);
  assert.equal(boot().snapshot().result.ok, false, 'boot also refuses a reset during festival recovery');
  assert.equal(session.getItem('hobunjiAutosavePause.v1'), 'paused');
  assert.equal(local.getItem('hobunjiFestivalTestRecovery.v1'), 'recovery');
  session.removeItem('hobunjiFestivalTestSession.v1');
  local.removeItem('hobunjiFestivalTestRecovery.v1');
  session.setItem('hobunjiQuickLoadPending.v1', 'pending restore');
  await button.click();
  assert.equal(scheduled, false);
  assert.match(status.textContent, /pending quick load/);
  api.scheduleReset(session);
  assert.equal(boot().snapshot().result.ok, false);
  assert.equal(session.getItem('hobunjiQuickLoadPending.v1'), 'pending restore');
  session.removeItem('hobunjiQuickLoadPending.v1');

  // Storage errors must not leave a partly reset preference set.
  const failing = storage({ 'scratchbones.inputBindings.v1': 'custom', 'hobunjiRenderer': 'webgl' });
  const originalRemove = failing.removeItem;
  failing.removeItem = key => { if (key === 'hobunjiRenderer') throw Error('blocked'); originalRemove(key); };
  api.scheduleReset(session);
  assert.equal(api.applyPendingReset(failing, session).ok, false);
  assert.equal(failing.getItem('scratchbones.inputBindings.v1'), 'custom');
  assert.equal(failing.getItem('hobunjiRenderer'), 'webgl');
  assert.equal(api.applyPendingReset(failing, session), null);
  let protectedRollbacks = 0;
  api = boot({ HobunjiStorageQuota: { withoutRecoveryEviction(callback) { protectedRollbacks++; return callback(); } } });
  const failedRestore = storage({ 'scratchbones.inputBindings.v1': 'custom', hobunjiRenderer: 'webgl' });
  const originalFailedRemove = failedRestore.removeItem;
  failedRestore.removeItem = key => { if (key === 'hobunjiRenderer') throw Error('blocked'); originalFailedRemove(key); };
  failedRestore.setItem = () => { throw Error('quota'); };
  api.scheduleReset(session);
  const failure = api.applyPendingReset(failedRestore, session);
  assert.equal(protectedRollbacks, 1);
  assert.equal(failure.ok, false);
  assert.equal(failure.rollbackFailures.length, 1);
  assert.match(failure.error, /could not restore 1 preference/);
  const html = fs.readFileSync('docs/index.html', 'utf8');
  const positions = ['id="hobunjiBootSplash"', 'js/storage-quota-guard.js?', 'js/precreator-arena.js?', 'js/all-settings-reset.js?', "localStorage.getItem('hobunjiRenderer')"].map(value => html.indexOf(value));
  assert(positions.every((position, i) => position >= 0 && (i === 0 || position > positions[i-1])),
    'first paint, storage quota guard and preview isolation precede reset, then preference readers');
  console.log('All-settings reset: safe-save gate, complete registered keys, rollback, startup order and save preservation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
