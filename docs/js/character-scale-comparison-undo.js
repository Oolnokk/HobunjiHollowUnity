// Undo history for the Full Character Scale editor (js/character-scale-comparison.js).
// Watches the whole authored state rather than individual controls: once the pointer is up and the state has held still,
// whatever the panel changed becomes one step. That covers sliders, typed values, bakes and resets alike, including
// controls whose events are stopped by the body input guard before anyone else sees them.
(() => {
  'use strict';

  const LIMIT = 100;
  const SETTLE_MS = 350; // A drag or a typed number must pause this long before it becomes a step.
  const IDLE_MS = 2000; // An interaction that changed nothing stops counting as an edit after this long.

  function create({ panelId, capture, restore, ready }) {
    const past = [];
    let baseline = null; // The last recorded state.
    let seen = null; // Latest state, and when it first appeared.
    let seenAt = 0;
    let touched = false; // Only panel interaction makes a step; loads and migrations just move the baseline.
    let touchedAt = 0;
    let pointerDown = false;
    let button = null;

    const inPanel = target => !!target?.closest?.(`#${panelId}`);
    const ownButton = target => !!button && (target === button || button.contains?.(target));
    const read = () => JSON.stringify(capture());
    const refresh = () => {
      if (!button) return;
      button.disabled = !past.length && seen === baseline;
      button.textContent = past.length ? `↶ Undo (${past.length})` : '↶ Undo';
    };

    function commit() {
      const now = read();
      if (baseline != null && now !== baseline && touched) {
        past.push(baseline);
        if (past.length > LIMIT) past.shift();
      }
      baseline = seen = now;
      touched = false;
      refresh();
    }

    function tick() {
      if (!ready()) return;
      const now = read();
      if (baseline == null) { baseline = seen = now; refresh(); return; }
      if (now !== seen) { seen = now; seenAt = Date.now(); refresh(); return; }
      if (now === baseline && !pointerDown && Date.now() - touchedAt >= IDLE_MS) touched = false;
      if (now !== baseline && !pointerDown && Date.now() - seenAt >= SETTLE_MS) commit();
    }

    function undo() {
      if (!ready()) return false;
      commit(); // A change still settling is the first thing to undo.
      const previous = past.pop();
      if (previous == null) return false;
      restore(JSON.parse(previous));
      baseline = seen = read(); // Restoring is not a new step.
      touched = false;
      refresh();
      return true;
    }

    for (const type of ['input', 'change', 'click', 'keydown', 'pointerdown']) {
      window.addEventListener(type, event => {
        if (!inPanel(event.target) || ownButton(event.target)) return;
        if (type === 'pointerdown') pointerDown = true;
        if (!touched) {
          // Fold in anything that moved on its own since the last tick, so the step starts from what was on screen.
          if (baseline != null && ready()) baseline = seen = read();
          touched = true;
        }
        touchedAt = Date.now();
      }, true);
    }
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { pointerDown = false; }, true);
    window.addEventListener('keydown', event => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || String(event.key).toLowerCase() !== 'z') return;
      if (!ready() || !document.getElementById(panelId)?.offsetParent) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      undo();
    }, true);
    const timer = setInterval(tick, 150);

    return {
      attach(element) { button = element; button.addEventListener('click', undo); refresh(); },
      undo,
      tick,
      get depth() { return past.length; },
      dispose() { clearInterval(timer); },
    };
  }

  window.HobunjiScaleUndo = { create };
})();
