(() => {
  'use strict';

  // On-screen keyboard for controller players: names, searches and any other
  // text field. ControllerUI opens it when Confirm is pressed on a text input
  // (js/controller-ui-nav.js activate()). It is an ordinary data-ctrl-modal
  // panel, so directions/Confirm are the shared navigator's; this file only
  // adds LB = backspace, RB = space and B = done. A physical keyboard press
  // closes it and types into the field as usual.

  const ROWS = ['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.-'];
  let session = null; // { input, id, root, preview, shift }

  function field() {
    // Some menus rebuild their markup on every keystroke; follow the replacement by id.
    if (session && !session.input.isConnected && session.id) session.input = document.getElementById(session.id) || session.input;
    return session?.input || null;
  }

  function write(value) {
    const input = field();
    if (!input?.isConnected) { close(); return; }
    const max = Number(input.maxLength);
    input.value = max > 0 ? value.slice(0, max) : value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    refresh();
  }

  function refresh() {
    if (!session) return;
    const value = field()?.value || '';
    session.preview.textContent = value || field()?.placeholder || '';
    session.preview.style.opacity = value ? '1' : '.5';
    for (const key of session.root.querySelectorAll('[data-char]')) key.textContent = session.shift ? key.dataset.char.toUpperCase() : key.dataset.char;
  }

  const type = char => {
    write((field()?.value || '') + (session.shift ? char.toUpperCase() : char));
    if (session?.shift === 'once') { session.shift = false; refresh(); }
  };
  const backspace = () => write((field()?.value || '').slice(0, -1));

  function close() {
    if (!session) return;
    const input = field();
    const { root } = session;
    session = null;
    root.remove();
    if (input?.isConnected) input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function ensureStyles() {
    if (document.getElementById('ctrlKeyboardStyles')) return;
    const style = document.createElement('style');
    style.id = 'ctrlKeyboardStyles';
    style.textContent = `
      #ctrlKeyboard{position:fixed;left:50%;bottom:max(12px,env(safe-area-inset-bottom));transform:translateX(-50%);z-index:2147483000;width:min(640px,calc(100vw - 16px));box-sizing:border-box;padding:10px;border-radius:12px;border:1px solid rgba(249,226,138,.5);background:rgba(8,18,13,.97);color:#f0ffe6;font:14px system-ui,sans-serif;box-shadow:0 18px 55px rgba(0,0,0,.6)}
      #ctrlKeyboard .ck-preview{min-height:22px;margin-bottom:8px;padding:6px 10px;border-radius:8px;background:#000;white-space:pre-wrap;overflow-wrap:anywhere;max-height:64px;overflow:auto}
      #ctrlKeyboard .ck-row{display:flex;gap:4px;margin-top:4px}
      #ctrlKeyboard button{flex:1;min-width:0;padding:9px 0;border-radius:7px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer}
      #ctrlKeyboard button.ctrl-nav-focus{background:#f9e28a;color:#10160f}
    `;
    document.head.appendChild(style);
  }

  function open(input) {
    if (!input || input.readOnly || input.disabled) return false;
    close();
    ensureStyles();
    const root = document.createElement('div');
    root.id = 'ctrlKeyboard';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'On-screen keyboard');
    for (const name of ['data-ctrl-panel', 'data-ctrl-modal', 'data-ctrl-actions']) root.setAttribute(name, '');
    const preview = document.createElement('div');
    preview.className = 'ck-preview';
    root.appendChild(preview);
    const addRow = () => root.appendChild(Object.assign(document.createElement('div'), { className: 'ck-row' }));
    const addKey = (row, label, onClick, grow = 1) => {
      const key = document.createElement('button');
      key.type = 'button';
      key.textContent = label;
      key.style.flexGrow = grow;
      key.addEventListener('click', onClick);
      row.appendChild(key);
      return key;
    };
    for (const chars of ROWS) {
      const row = addRow();
      for (const char of chars) {
        const key = addKey(row, char, () => type(char));
        key.dataset.char = char;
        if (char === 'q') key.setAttribute('data-ctrl-default', '');
      }
    }
    const last = addRow();
    addKey(last, '⇧ Shift', () => { session.shift = session.shift ? false : 'once'; refresh(); }, 2);
    addKey(last, 'Space (RB)', () => type(' '), 3);
    addKey(last, '⌫ (LB)', backspace, 2);
    if (input.tagName === 'TEXTAREA') addKey(last, '↵', () => type('\n'), 1);
    addKey(last, 'Clear', () => write(''), 2);
    addKey(last, '✔ Done (B)', close, 2).setAttribute('data-ctrl-cancel', '');
    root.addEventListener('hobunji-controller-panel-action', event => {
      const action = event.detail?.action;
      if (action === 'confirm') return; // The navigator clicks the focused key.
      event.preventDefault();
      if (action === 'previous') backspace();
      else if (action === 'next') type(' ');
      else close();
    });
    // Capital first letter for an empty name-like field.
    session = { input, id: input.id, root, preview, shift: !input.value && input.type !== 'search' ? 'once' : false };
    document.body.appendChild(root);
    refresh();
    window.ControllerUI?.focusPanel?.(root);
    return true;
  }

  window.addEventListener('keydown', event => {
    if (!session) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
    if (event.ctrlKey || event.metaKey || event.altKey || !(event.key.length === 1 || event.key === 'Backspace')) return;
    const input = field();
    close();
    input?.focus(); // Focus before the default action so this keystroke lands in the field.
  }, true);

  window.ControllerKeyboard = Object.freeze({ open, close, isOpen: () => !!session });
})();
