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
function boot() {
  const window = { localStorage: local, sessionStorage: session, confirm: () => confirm,
    document: { readyState: 'complete', getElementById: id => id === 'resetAllSettingsBtn' ? button : status },
    FolderSaveQuitGuard: { async guardedQuit(_button, options) {
      if (safe) { options.beforeReload(); scheduled = true; }
    } },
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
  assert.equal(local.getItem('hobunji_local_db_override_v1_items'), 'authored database');
  assert.equal(session.getItem('hobunjiOnboardingPendingFarmSetup.v1'), 'save handoff');
  local.setItem('hobunjiDevMode', '1');
  assert.equal(boot().snapshot().result, null, 'reset marker is one-shot');
  assert.equal(local.getItem('hobunjiDevMode'), '1');
  console.log('All-settings reset: safe-save gate, one-shot reset, and save preservation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
