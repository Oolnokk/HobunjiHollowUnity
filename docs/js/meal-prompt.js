// A small dialogue box for household meal questions (js/family-meals.js): the spouse offering a favorite, and the
// choice between a bowl's buffs and the one already running. It is drawn above whatever is open and closes nothing,
// so a half-assembled recipe or other workstation menu is exactly as it was afterwards. While it is up the player's
// input and (solo) time are held. Controller: it is a data-ctrl-modal panel, and the dropdown gets the usual ◀ ▶
// arrows from js/controller-select-steppers.js; Back/Escape takes the cancel button.
(() => {
  'use strict';
  if (window.MealPrompt) return;

  let deps = null, root = null, current = null, release = null;
  const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' ', 'Tab']);

  const isOpen = () => !!current;

  function ensure() {
    if (root) return root;
    root = document.createElement('div');
    root.id = 'mealPrompt';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('data-ctrl-panel', '');
    root.setAttribute('data-ctrl-modal', '');
    root.style.cssText = 'position:fixed;inset:0;z-index:19500;background:rgba(8,10,13,.55);display:none;align-items:flex-end;justify-content:center;padding:18px;font:14px system-ui;color:#eee';
    root.innerHTML = '<style>#mealPrompt button,#mealPrompt select{font:inherit;color:#eee;background:#3a3f45;border:1px solid #777;border-radius:8px;padding:8px 12px;cursor:pointer;max-width:100%}#mealPrompt button{text-align:left}#mealPrompt small{display:block;opacity:.8}</style><section style="width:min(560px,96vw);max-height:88vh;overflow:auto;background:#24272b;border:2px solid #8b6540;border-radius:12px;padding:16px;box-shadow:0 18px 60px #000"></section>';
    document.body.appendChild(root);
    return root;
  }

  function node(tag, text, parent) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    parent?.appendChild(element);
    return element;
  }

  // { title | speaker: { name, profile, seatId }, text, select?: { label, options: [{ value, label }] },
  //   choices: [{ label, lines?: [], run(selectedValue) }], cancelLabel, onCancel() }
  function open(spec) {
    if (current) return false;
    const box = ensure().querySelector('section');
    box.textContent = '';
    current = spec;
    const head = node('div', '', box);
    head.style.cssText = 'display:flex;align-items:center;gap:10px';
    if (spec.speaker?.profile && window.AmbientDialogue?.renderChatheadImage) {
      const canvas = node('canvas', '', head);
      canvas.width = canvas.height = 96;
      canvas.style.cssText = 'width:56px;height:56px';
      window.AmbientDialogue.renderChatheadImage(canvas, spec.speaker.profile, { seatId: spec.speaker.seatId }).catch(() => {});
    }
    node('h3', spec.title || spec.speaker?.name || '', head).style.margin = '0';
    node('p', spec.text, box);
    let select = null;
    if (spec.select) {
      const label = node('label', spec.select.label + ' ', box);
      label.style.cssText = 'display:block;margin:0 0 10px';
      select = node('select', '', label);
      select.setAttribute('aria-label', spec.select.label);
      for (const option of spec.select.options) node('option', option.label, select).value = option.value;
    }
    const buttons = node('div', '', box);
    buttons.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:12px';
    for (const choice of spec.choices) {
      const button = node('button', '', buttons);
      button.type = 'button';
      node('strong', choice.label, button);
      for (const line of choice.lines || []) node('small', line, button);
      button.addEventListener('click', () => { const value = select?.value; close(); choice.run?.(value); });
    }
    const cancel = node('button', spec.cancelLabel || 'Not now', buttons);
    cancel.type = 'button';
    cancel.setAttribute('data-ctrl-cancel', '');
    cancel.addEventListener('click', dismiss);
    release = deps?.hold?.() || null;
    root.style.display = 'flex';
    document.exitPointerLock?.();
    return true;
  }

  function close() {
    if (!current) return;
    current = null;
    root.style.display = 'none';
    release?.();
    release = null;
  }

  function dismiss() {
    const spec = current;
    close();
    spec?.onCancel?.();
  }

  // Registered at load, before the game's and the menus' own handlers: Escape answers this box (not the menu under
  // it) and hotkeys stay out. Navigation keys pass on to js/controller-ui-nav.js.
  window.addEventListener?.('keydown', event => {
    if (!current) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); dismiss(); }
    else if (!NAV_KEYS.has(event.key)) event.stopImmediatePropagation();
  }, true);

  window.MealPrompt = { init: injected => { deps = injected; }, open, close, dismiss, isOpen };
})();
