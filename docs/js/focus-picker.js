// Shared "options for one subject" picker (window.FocusPicker).
//
// Replaces inline collapsibles that pushed their own subject off screen: the
// subject (an animal, a mastery rank, a breeding pair) is pinned in the header
// and only the options below it scroll. Used by livestock Manage
// (farm-panel-core.js), breeding setup (farm-breeding-picker.js) and loadout
// mastery choices (combat/combat-loadout-ui.js).
//
// The picker lives inside the menu body, so closing the menu or switching tabs
// closes it, and ControllerUI treats it as a modal panel of its own.
(() => {
  'use strict';

  let current = null; // { spec, root, header, context, body, footer, observer }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function host() {
    return document.querySelector('#menuPanel .mp-body') || document.getElementById('menuPanel') || document.body;
  }

  // The owner pane going away (menu closed, another tab) closes the picker.
  function ownerHidden(owner) {
    if (!owner) return false;
    const menu = document.getElementById('menuPanel');
    if (menu?.contains(owner) && !menu.classList.contains('open')) return true;
    const pane = owner.closest('.mp-pane');
    return !!pane && !pane.classList.contains('active');
  }

  function build(spec) {
    const root = el('div', 'focus-picker-backdrop');
    root.id = 'focusPicker';
    const card = el('div', 'focus-picker');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('data-ctrl-panel', '');
    card.setAttribute('data-ctrl-modal', '');
    const header = el('div', 'focus-picker-header');
    const context = el('div', 'focus-picker-context');
    const body = el('div', 'focus-picker-body');
    body.setAttribute('data-ctrl-scroll', '');
    const footer = el('div', 'focus-picker-footer');
    card.append(header, context, body, footer);
    root.appendChild(card);
    root.addEventListener('click', event => { if (event.target === root) close(); });
    host().appendChild(root);

    const state = { spec, root, card, header, context, body, footer, observer: null };
    const menu = document.getElementById('menuPanel');
    if (menu && typeof MutationObserver === 'function') {
      state.observer = new MutationObserver(() => { if (current === state && ownerHidden(state.spec.owner)) close(); });
      state.observer.observe(menu, { attributes: true, attributeFilter: ['class'], subtree: true });
    }
    return state;
  }

  function fill(state) {
    const { spec, header, context, body, footer, card } = state;
    header.textContent = '';
    const media = el('div', 'focus-picker-media');
    spec.media?.(media);
    const titles = el('div', 'focus-picker-titles');
    titles.appendChild(el('div', 'focus-picker-title', spec.title || ''));
    if (spec.subtitle) titles.appendChild(el('div', 'focus-picker-subtitle', spec.subtitle));
    const closeButton = el('button', 'focus-picker-close', '✕');
    closeButton.type = 'button';
    closeButton.id = 'focusPickerClose';
    closeButton.setAttribute('aria-label', 'Close');
    closeButton.setAttribute('data-ctrl-cancel', '');
    closeButton.addEventListener('click', () => close());
    if (media.childNodes.length) header.appendChild(media);
    header.append(titles, closeButton);
    card.setAttribute('aria-label', spec.title || 'Options');
    for (const [region, render] of [[context, spec.context], [body, spec.body], [footer, spec.footer]]) {
      region.textContent = '';
      render?.(region);
      region.hidden = !region.childNodes.length;
    }
  }

  // Opens the picker, or re-renders it in place (keeping scroll and focus) when
  // the same key is already showing.
  function open(spec) {
    if (typeof document === 'undefined' || !spec?.key) return false;
    if (ownerHidden(spec.owner)) { close(spec.key); return false; }
    if (current && (current.spec.key !== spec.key || !current.root.isConnected)) close();
    const fresh = !current;
    if (fresh) current = build(spec);
    else current.spec = spec;
    const state = current;
    const focusId = state.root.contains(document.activeElement) ? document.activeElement.id : null;
    const scroll = state.body.scrollTop;
    fill(state);
    if (fresh) {
      // Controller focus starts on the current choice, otherwise on Close: a
      // repeated press of the button that opened this can never confirm anything.
      const start = state.body.querySelector('[data-picker-current]:not(:disabled)') || state.context.querySelector('[data-picker-current]')
        || state.header.querySelector('[data-ctrl-cancel]');
      start?.setAttribute('data-ctrl-default', '');
    } else {
      state.body.scrollTop = scroll;
      if (focusId) document.getElementById(focusId)?.focus?.({ preventScroll: true });
    }
    return true;
  }

  function close(key) {
    const state = current;
    if (!state || (key && state.spec.key !== key)) return false;
    current = null;
    state.observer?.disconnect();
    state.root.remove();
    state.spec.onClose?.();
    if (state.spec.returnFocusId && !ownerHidden(state.spec.owner)) {
      document.getElementById(state.spec.returnFocusId)?.focus?.({ preventScroll: true });
    }
    return true;
  }

  // Escape backs out of the picker only, not the whole menu.
  if (typeof window !== 'undefined') {
    window.addEventListener?.('keydown', event => {
      if (event.key !== 'Escape' || !current?.root.isConnected) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }, true);
  }

  window.FocusPicker = {
    open,
    close,
    isOpen: key => !!current && (!key || current.spec.key === key),
    debugState: () => current ? { key: current.spec.key, title: current.spec.title, scrollTop: current.body.scrollTop } : null,
  };
})();
