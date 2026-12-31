// The reins "Draft & Livery" panel: a latched list opened from the hold-X
// wagon wheel while at the reins. Two tabs — swap the draft animal for a
// non-stowed stable mount (or restore the farm animal), and temporarily wear
// one of the player's saved liveries (or revert to the current livery).
// Row building is pure and exported for tests; the DOM shell reuses the
// workshop's ww-menu styling. All state changes go through callbacks into
// wagon-prototype.js, which owns the session overrides.
(() => {
  'use strict';

  // draft: { farmName, overrideId, mounts: [{entry, role, label}], stowedCount, canSwap, swapReason }
  function buildDraftRows(draft) {
    const rows = [{
      id: 'restore-farm', label: `Restore ${draft.farmName || 'farm animal'}`,
      value: draft.overrideId ? '' : '✓ hitched',
      disabled: !draft.overrideId || !draft.canSwap,
      reason: !draft.overrideId ? 'Already between the shafts.' : draft.swapReason || '',
      action: { type: 'restore-farm' },
    }];
    for (const mount of draft.mounts || []) {
      const check = window.WagonDraftSwap.eligibility(mount.entry, mount.role);
      const hitched = draft.overrideId && mount.entry.id === draft.overrideId;
      rows.push({
        id: `mount:${mount.entry.id}`,
        label: mount.entry.name || mount.label || mount.entry.kind,
        value: hitched ? '✓ hitched' : mount.label || '',
        disabled: hitched || !check.ok || !draft.canSwap,
        reason: hitched ? 'Already between the shafts.' : !check.ok ? check.reason : draft.swapReason || '',
        kind: mount.entry.kind,
        action: { type: 'swap-mount', entry: mount.entry },
      });
    }
    if (draft.stowedCount > 0) {
      rows.push({ id: 'stowed-note', label: `${draft.stowedCount} stowed mount${draft.stowedCount === 1 ? '' : 's'} not shown`, disabled: true, reason: 'Unstow a mount in the stable to swap it in.', action: null });
    }
    if (!draft.mounts?.length) {
      rows.push({ id: 'no-mounts', label: 'No mounts in your stable', disabled: true, reason: 'Tame a large animal and keep it unstowed to swap it in here.', action: null });
    }
    return rows;
  }

  // liveries: { collection, tempId, currentName }
  function buildLiveryRows(liveries) {
    const rows = [{
      id: 'current-livery', label: 'Current livery',
      value: liveries.tempId ? '' : '✓ wearing',
      disabled: !liveries.tempId,
      reason: liveries.tempId ? 'Revert to the wagon’s own finish and paint.' : 'The wagon is wearing its own finish and paint.',
      action: { type: 'revert-livery' },
    }];
    (liveries.collection?.slots || []).forEach((livery, slot) => {
      if (!livery) return;
      const wearing = liveries.tempId === livery.id;
      rows.push({
        id: `livery:${slot}`, label: livery.name,
        value: wearing ? '✓ wearing' : '',
        disabled: wearing,
        reason: wearing ? 'Already wearing this livery.' : 'Temporarily wear this livery; the current livery is untouched.',
        swatches: window.WagonLiveries.swatches(livery, liveries.dyeHex),
        action: { type: 'apply-livery', slot, livery },
      });
    });
    if (!rows.some(row => row.id.startsWith('livery:'))) {
      rows.push({ id: 'no-liveries', label: 'No saved liveries', disabled: true, reason: 'Save one in the wagon workshop (Liveries).', action: null });
    }
    return rows;
  }

  let ui = null, session = null, lock = null;

  function ensureUi() {
    if (ui || typeof document === 'undefined') return ui;
    const root = document.createElement('div');
    root.id = 'wagonReinsMenu';
    root.dataset.ctrlPanel = '';
    root.dataset.ctrlModal = '';
    root.setAttribute('role', 'dialog');
    root.innerHTML = `
      <div class="ww-menu wrm-menu">
        <div class="ww-header">
          <div class="ww-shop">🛞 Draft &amp; Livery</div>
          <div class="ww-banner"></div>
          <button class="mp-ctrl-btn ww-back" data-ctrl-cancel aria-label="Back">‹</button>
        </div>
        <div class="wrm-tabs" role="tablist" data-ctrl-tabs>
          <button class="wrm-tab" data-tab="draft" role="tab">Draft animal</button>
          <button class="wrm-tab" data-tab="livery" role="tab">Livery</button>
        </div>
        <div class="ww-list" data-ctrl-scroll></div>
        <div class="ww-help"></div>
      </div>`;
    document.body.appendChild(root);
    ui = {
      root,
      banner: root.querySelector('.ww-banner'),
      list: root.querySelector('.ww-list'),
      help: root.querySelector('.ww-help'),
      tabs: [...root.querySelectorAll('.wrm-tab')],
    };
    root.querySelector('.ww-back').addEventListener('click', () => back());
    for (const tab of ui.tabs) tab.addEventListener('click', () => setTab(tab.dataset.tab));
    root.tabIndex = -1; // Backdrop clicks keep keyboard focus inside the panel.
    root.addEventListener('click', event => { if (event.target === root) root.focus(); });
    root.addEventListener('keydown', event => {
      if (!session) return;
      event.stopPropagation(); // Game hotkeys never act behind the panel.
      if (event.repeat) return;
      if (event.key === 'Escape' || event.key === 'Backspace') { event.preventDefault(); back(); }
      else if (event.key === 'Tab' || event.key === 'q' || event.key === 'e') {
        event.preventDefault();
        setTab(session.tab === 'draft' ? 'livery' : 'draft');
      } else if (/^[1-9]$/.test(event.key)) {
        const row = session.rows[Number(event.key) - 1];
        if (row && !row.disabled) choose(row);
      }
    });
    return ui;
  }

  function setTab(tab) {
    if (!session || session.tab === tab) return;
    session.tab = tab;
    render();
  }

  function render() {
    if (!session || !ensureUi()) return;
    const data = session.data(session.tab);
    session.rows = session.tab === 'draft' ? buildDraftRows(data.draft) : buildLiveryRows(data.liveries);
    ui.banner.textContent = data.wagonName || 'Wagon';
    for (const tab of ui.tabs) { const on = tab.dataset.tab === session.tab; tab.classList.toggle('current', on); tab.classList.toggle('active', on); tab.setAttribute('aria-selected', String(on)); }
    ui.list.textContent = '';
    const firstEnabled = session.rows.findIndex(row => !row.disabled);
    session.rows.forEach((row, index) => {
      const button = document.createElement('button');
      button.className = 'ww-row';
      button.disabled = !!row.disabled;
      if (row.reason) button.title = row.reason; // Touch/gamepad can still read why a row is off.
      if (index === firstEnabled) button.dataset.ctrlDefault = '';
      const swatches = (row.swatches || []).map(hex => `<i class="ww-swatch" style="background:${hex}"></i>`).join('');
      button.innerHTML = `${swatches}<span class="ww-label"></span><span class="ww-value"></span>`;
      button.querySelector('.ww-label').textContent = row.label;
      button.querySelector('.ww-value').textContent = row.value || '';
      const showReason = () => { ui.help.textContent = row.reason || ''; };
      button.addEventListener('pointerenter', showReason);
      button.addEventListener('focus', showReason);
      button.addEventListener('click', () => { if (!row.disabled) choose(row); });
      ui.list.appendChild(button);
    });
    ui.help.textContent = session.rows.find(row => !row.disabled)?.reason || '';
    ui.root.classList.add('open');
    (ui.list.querySelector('.ww-row:not(:disabled)') || ui.root.querySelector('.ww-back'))?.focus?.();
  }

  function choose(row) {
    const result = session.onAction(row.action);
    // A refusal (false / { close:false }) keeps the panel latched with fresh
    // gate state instead of dumping the player back to the wheel.
    if (result === false || result?.close === false) render();
    else close();
  }

  function back() {
    const onBack = session?.onBack;
    close();
    onBack?.();
  }

  // data: () => ({ wagonName, draft, liveries }); onAction(action) may return
  // { close:false } to keep the panel up; onBack reopens the wagon wheel.
  function open(options) {
    if (session) return false; // Never overwrite a live session/lock.
    if (!ensureUi()) return false;
    session = { tab: 'draft', rows: [], ...options };
    lock = window.CharacterActionLocks?.acquire?.({ owner: 'wagon-reins-menu', reason: 'Choosing draft animal or livery', participants: [{ id: 'player', channels: ['movement', 'tools', 'actions'] }] }) || null;
    render();
    return true;
  }

  function close() {
    session = null;
    lock?.release?.(); lock = null;
    if (ui) { ui.root.classList.remove('open'); ui.list.textContent = ''; }
  }

  const api = { buildDraftRows, buildLiveryRows, open, close, get isOpen() { return !!session; } };
  if (typeof window !== 'undefined') window.WagonReinsMenu = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
