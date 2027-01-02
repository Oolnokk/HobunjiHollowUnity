// Objective tracker — shared tracked-quest HUD and dungeon checklist in the
// top-left corner while the player is inside a generated ruin (the corner the
// wilderness minimap uses outdoors). It answers "what am I doing here?" at a
// glance, the way a dungeon HUD does:
//
//     Sunken Halls of Hronal
//     ◆ Wing braziers      3 / 12
//     ◆ Trials cleared     4 / 9
//     ◆ Door seals         0 / 4
//     ◇ Great Door — sealed
//
// Data only comes from the owners' existing read APIs
// (DevRandomRuin.getShaftNetworkState / getTitle, DevRandomRuinSanctum.getState);
// nothing here changes ruin state. It polls at 4 Hz from a RuntimeFrameScheduler
// post-game subscriber and only touches the DOM when the text actually changes
// (AGENTS.md recurring mistake #6). A row whose count just went up pulses once.
(() => {
  'use strict';

  const MAP_ID = 'map_i_dev_random_ruin';
  const POLL_MS = 250;
  const STORAGE_KEY = 'hobunjiRuinTracker';

  let root = null, titleEl = null, hintEl = null, listEl = null, seedEl = null;
  let questEl = null; // Tracked quests share the same panel without replacing the ruin checklist.
  let lastQuestSignature = ''; // Prevents repeated live-region announcements or DOM mutation.
  let lastAt = -Infinity;
  let lastSignature = '';
  let visible = false;
  const lastCounts = new Map();

  function enabled() {
    try { return localStorage.getItem(STORAGE_KEY) !== '0'; } catch (_) { return true; }
  }

  function ensureDom() {
    if (root || typeof document === 'undefined' || !document.body) return root;
    const style = document.createElement('style');
    style.id = 'ruinObjectiveTrackerStyle';
    style.textContent = `
      #ruinObjectiveTracker{position:fixed;left:12px;top:64px;z-index:30;pointer-events:none;
        min-width:190px;max-width:min(300px,60vw);padding:8px 12px 9px;border-radius:10px;
        background:var(--game-ui-surface,rgba(8,18,13,.38));border:1px solid var(--game-ui-line,rgba(255,255,255,.13));
        color:#eef3ea;font-weight:600;font-size:13px;line-height:1.35;text-shadow:var(--game-ui-text-outline,0 1px 2px #000);
        opacity:0;transform:translateX(-12px);transition:opacity .35s ease,transform .35s ease;}
      #ruinObjectiveTracker.show{opacity:1;transform:none;}
      #ruinObjectiveTracker .rot-title{color:#f9e28a;font-size:14px;margin-bottom:4px;letter-spacing:.02em;}
      #ruinObjectiveTracker .rot-seed{font-size:9px;opacity:.5;margin-top:5px;letter-spacing:.04em;font-weight:500;}
      #ruinObjectiveTracker .rot-hint{font-weight:500;font-style:italic;font-size:12px;color:#d9e6d4;margin:-2px 0 5px;white-space:normal;}
      #ruinObjectiveTracker .rot-row{display:flex;justify-content:space-between;gap:14px;white-space:nowrap;}
      #ruinObjectiveTracker .rot-quests:not(:empty){display:grid;gap:6px;}
      #ruinObjectiveTracker .rot-quests:not(:empty):not(:first-child){margin-top:6px;}
      #ruinObjectiveTracker .rot-quest{white-space:normal;overflow-wrap:anywhere;font-size:12px;font-weight:500;}
      #ruinObjectiveTracker .rot-quest strong{display:block;color:#f9e28a;font-weight:700;}
      #ruinObjectiveTracker .rot-row.done{color:#9fe0a6;}
      #ruinObjectiveTracker .rot-row.pulse{animation:rotPulse .9s ease-out 1;}
      @keyframes rotPulse{0%{transform:scale(1.12);color:#fff7c2;}100%{transform:none;}}
      @media (max-width:600px){#ruinObjectiveTracker{top:56px;font-size:12px;min-width:160px;}}
    `;
    document.head.appendChild(style);
    root = document.createElement('div');
    root.id = 'ruinObjectiveTracker';
    root.setAttribute('aria-live', 'polite');
    titleEl = document.createElement('div');
    titleEl.className = 'rot-title';
    hintEl = document.createElement('div');
    hintEl.className = 'rot-hint';
    listEl = document.createElement('div');
    seedEl = document.createElement('div');
    seedEl.className = 'rot-seed';
    questEl = document.createElement('div');
    questEl.className = 'rot-quests';
    root.append(titleEl, hintEl, listEl, seedEl, questEl);
    document.body.appendChild(root);
    return root;
  }

  function inRuin() {
    return window.GridTileAccessors?.getCurrentArea?.() === MAP_ID;
  }

  // Pure: ruin read-model -> rows. Exported for tests.
  function buildRows({ shaft = null, sanctum = null } = {}) {
    const rows = [];
    if (shaft && Number(shaft.braziers) > 0) {
      rows.push({ key: 'wing', label: 'Wing braziers', have: Number(shaft.lit) || 0, need: Number(shaft.braziers) || 0 });
    }
    if (shaft && Number(shaft.challengesTotal) > 0) {
      rows.push({ key: 'trials', label: 'Trials cleared', have: Number(shaft.challengesSolved) || 0, need: Number(shaft.challengesTotal) || 0 });
    }
    const braziers = Array.isArray(sanctum?.braziers) ? sanctum.braziers : [];
    if (braziers.length) {
      rows.push({ key: 'seals', label: 'Door seals', have: braziers.filter(b => b?.lit).length, need: braziers.length });
    }
    const doorState = sanctum?.door?.state;
    if (doorState) {
      const text = { sealed: 'sealed', awake: 'awake — go to it', opening: 'opening…', open: 'open' }[doorState] || String(doorState);
      rows.push({ key: 'door', label: 'Great Door', text, done: doorState === 'open' || doorState === 'opening' });
    }
    return rows;
  }

  // One line of "what next", Zelda-style: the current step only, no essay.
  function nextHint(rows) {
    const by = Object.fromEntries(rows.map(r => [r.key, r]));
    const open = r => r && r.need > 0 && r.have < r.need;
    if (open(by.trials)) return 'Clear each wing\'s trials, then light its brazier.';
    if (open(by.wing)) return 'Light the brazier at the end of every wing.';
    if (open(by.seals)) return 'Light the blue braziers to wake the Great Door.';
    if (by.door && !by.door.done) return by.door.text === 'sealed' ? 'Something still binds the Great Door.' : 'Go to the Great Door.';
    if (by.door?.done) return 'The sanctum lies beyond the Great Door.';
    return '';
  }

  function render(title, rows, seed = null) {
    ensureDom();
    if (!root) return;
    const signature = title + '|' + seed + '|' + rows.map(r => r.key + ':' + (r.text ?? (r.have + '/' + r.need))).join('|');
    if (signature === lastSignature) return;
    lastSignature = signature;
    const hasRuin = rows.length > 0;
    titleEl.textContent = hasRuin ? title || 'Ancient Ruin' : '';
    titleEl.hidden = !hasRuin;
    listEl.hidden = !hasRuin;
    seedEl.textContent = seed == null ? '' : 'seed ' + seed;
    seedEl.style.display = seed == null ? 'none' : '';
    const hint = nextHint(rows);
    hintEl.textContent = hint;
    hintEl.style.display = hint ? '' : 'none';
    const pulses = [];
    listEl.replaceChildren(...rows.map(row => {
      const el = document.createElement('div');
      const done = row.done ?? (row.need > 0 && row.have >= row.need);
      el.className = 'rot-row' + (done ? ' done' : '');
      const label = document.createElement('span');
      label.textContent = (done ? '◆ ' : '◇ ') + row.label;
      const value = document.createElement('span');
      value.textContent = row.text ?? `${row.have} / ${row.need}`;
      el.append(label, value);
      const prev = lastCounts.get(row.key);
      if (Number.isFinite(row.have) && Number.isFinite(prev) && row.have > prev) pulses.push(el);
      if (Number.isFinite(row.have)) lastCounts.set(row.key, row.have);
      return el;
    }));
    for (const el of pulses) el.classList.add('pulse');
  }

  function renderQuests(quests) {
    ensureDom();
    if (!questEl) return;
    const signature = JSON.stringify(quests.map(q => [q.id, q.title, q.objective]));
    if (signature === lastQuestSignature) return;
    lastQuestSignature = signature;
    questEl.replaceChildren(...quests.map(q => {
      const row = document.createElement('div');
      row.className = 'rot-quest';
      const title = document.createElement('strong');
      title.textContent = q.title;
      const objective = document.createElement('span');
      objective.textContent = q.objective;
      row.append(title, objective);
      return row;
    }));
  }

  function setVisible(on) {
    if (on === visible) return;
    visible = on;
    ensureDom();
    root?.classList.toggle('show', on);
    if (!on) { lastSignature = ''; lastCounts.clear(); }
  }

  function poll(now = performance.now()) {
    if (now - lastAt < POLL_MS) return;
    lastAt = now;
    // Progress is independent of whether the player chooses to display the HUD.
    window.FarmTutorial?.sync?.(now);
    window.FarmTutorial?.guide?.();
    const show = enabled() && !window.GameFeel?.isRevealing?.() && !window.OpeningStoryCutscene?.isRunning?.();
    if (!show) { setVisible(false); return; }
    let shaft = null, sanctum = null;
    const ruin = inRuin();
    if (ruin) {
      try { shaft = window.DevRandomRuin?.getShaftNetworkState?.() || null; } catch (_) {}
      try { sanctum = window.DevRandomRuinSanctum?.getState?.() || null; } catch (_) {}
    }
    const rows = ruin ? buildRows({ shaft, sanctum }) : [];
    const quests = window.__hobunjiGameStarted ? (window.TasksPanel?.trackedObjectives?.() || []) : [];
    if (!rows.length && !quests.length) { setVisible(false); return; }
    render(ruin ? window.DevRandomRuin?.getTitle?.() || '' : '', rows, ruin ? window.DevRandomRuin?.getSeed?.() ?? null : null);
    renderQuests(quests);
    setVisible(true);
  }

  function bindSettingsToggle() {
    const box = typeof document !== 'undefined' ? document.getElementById('settingRuinTracker') : null;
    if (!box || box.dataset.trackerBound) return;
    box.dataset.trackerBound = '1';
    box.checked = enabled();
    box.addEventListener('change', () => window.RuinObjectiveTracker.setEnabled(box.checked));
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener?.('DOMContentLoaded', bindSettingsToggle, { once: true });
    else bindSettingsToggle();
  }

  function install() {
    if (!window.RuntimeFrameScheduler?.register) return false;
    window.RuntimeFrameScheduler.register('ruin-objective-tracker', () => poll(), { phase: 'post-game', owner: 'ruin-objective-tracker', description: '4 Hz combined ruin and tracked quest checklist HUD; DOM writes only on change.' });
    return true;
  }
  if (!install()) window.addEventListener('load', install, { once: true });

  window.RuinObjectiveTracker = Object.freeze({
    buildRows, nextHint, poll,
    setEnabled(on) { try { localStorage.setItem(STORAGE_KEY, on ? '1' : '0'); } catch (_) {} lastAt = -Infinity; poll(); },
    debugSnapshot: () => ({ visible, signature: lastSignature }),
  });
})();
