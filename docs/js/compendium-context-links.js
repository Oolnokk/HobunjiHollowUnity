// Contextual links into the authoritative Compendium affliction/debuff entries.
// The source menu stays mounted, so opening a definition never resets selection.
(() => {
  'use strict';
  if (window.CompendiumContextLinks) return;

  const HOST_SELECTOR = [
    '#menuPanel .ii-desc', '#menuPanel .settings-desc',
    '#menuPanel .loadout-option-desc', '#menuPanel .sh-desc',
    '#menuPanel .companion-attack-masteries > div',
  ].join(', '); // Description hosts in Inventory, Mastery, Loadout, Enchantments, crafting and companions.
  const AMBIGUOUS_HEAVY_CONTEXT = /^\s+(?:attacks?|weapons?|stances?|hits?|strikes?|blades?|swings?|tools?|armor|armour|loadouts?|idle|guard|charge)\b/i; // Prevents the Heavy debuff from hijacking ordinary combat prose.
  const SHORT_STATUS_ALIASES = new Set([
    'Shambling', 'Wounded', 'Bleeding', 'Congealed', 'Infected', 'Winded',
    'Frostbitten', 'Entranced', 'Bruised', 'Shattered', 'Burning', 'Kindling',
    'Furious', 'Unshackled', 'Weightless', 'Windblown',
    'Leadbound', 'Soulweighted', 'Veilmarked', 'Demented', 'Panicked', 'Annealed', 'Quenched', 'Forged', 'Encore', 'Double Take', 'Reverberation',
  ]); // Used only to hyperlink unambiguous status-specific shorthand; never generic terms such as Current or Guardian.
  const diagnostics = { installed: false, linked: 0, opens: 0, returns: 0, lastEffect: null, lastOrigin: null, errors: [] }; // Accessible in-game for mobile users.
  let matcher = null; // Compiled once from ResourceSystem's canonical status names.
  let tokenIds = null; // Exact visible term -> canonical status ID.
  let observer = null; // Watches description updates instead of polling on gameplay frames.
  let modal = null; // One contextual Compendium overlay shared by all menus.
  let cardHost = null; // Hosts the same entry card as the normal Compendium.
  let backButton = null; // Returns through nested status pages or to the original menu.
  let exitButton = null; // Always exits directly to the source menu.
  let heading = null; // Shows the current linked status name.
  let statusLabel = null; // Explains which menu is still underneath.
  let debugText = null; // Mobile diagnostics without DevTools.
  let originalFocus = null; // The actual link that the player activated.
  let originalMenu = null; // Retained live pane, not a reconstructed tab.
  let originalScroll = []; // Saved scroll offsets for the source menu's existing containers.
  let originLabel = 'menu'; // Used by the contextual return control.
  let originEffect = null; // Stable effect ID, even after following nested statuses.
  let originIdentity = null; // Semantic owner and occurrence survive a source pane rerender.
  let sourceAccessibility = []; // Original inert/aria-hidden states of the underlying menu sections.
  const history = []; // Nested status links pop to the prior page before returning to source.

  function statusDefinitions() {
    const resources = window.ResourceSystem;
    return Object.entries({ ...(resources?.AFFLICTIONS || {}), ...(resources?.TIMED_DEBUFFS || {}) });
  }

  function buildMatcher() {
    const aliases = new Map(); // Candidate shorter names, accepted only when unambiguous.
    const definitions = statusDefinitions();
    tokenIds = new Map();
    for (const [id, def] of definitions) {
      const name = String(def?.name || '').trim();
      if (!name) continue;
      tokenIds.set(name, id);
      const suffix = name.match(/^(.{5,}?) (Health|Stamina|Footing)$/);
      if (suffix && SHORT_STATUS_ALIASES.has(suffix[1])) {
        const alias = suffix[1];
        if (!aliases.has(alias)) aliases.set(alias, id);
        else aliases.set(alias, null);
      }
    }
    for (const [name, id] of aliases) if (id && !tokenIds.has(name)) tokenIds.set(name, id);
    const terms = [...tokenIds.keys()].sort((a, b) => b.length - a.length);
    if (!terms.length) return null;
    tokenIds = new Map([...tokenIds].map(([term, id]) => [term.toLocaleLowerCase(), id])); // Case-insensitive matching still resolves canonical IDs.
    const escaped = terms.map(term => term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'));
    return new RegExp('(?<![\\p{L}\\p{N}_])(?:' + escaped.join('|') + ')(?![\\p{L}\\p{N}_])', 'giu');
  }

  function makeLink(term, id, withinButton = false) {
    const link = document.createElement('span'); // A span avoids nesting a button inside loadout choice buttons.
    link.className = 'compendium-effect-link';
    // Nested interactive elements inside an option button are not keyboard-focusable; a sibling reference control supplies keyboard/controller access.
    if (!withinButton) link.setAttribute('role', 'link');
    link.tabIndex = withinButton ? -1 : 0;
    link.dataset.compendiumEffectId = id;
    link.setAttribute('aria-label', 'Compendium: ' + term);
    link.title = 'Read about ' + term + ' in the Compendium';
    link.textContent = term;
    link.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation(); // Do not choose/purchase/activate the button whose description contains this link.
      openEffect(id, link);
    });
    link.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      openEffect(id, link);
    });
    return link;
  }

  function effectMentions(text) {
    if (!matcher || !text) return [];
    matcher.lastIndex = 0;
    const matches = []; // Canonical term matches, shared by rendering and pure regression tests.
    for (const match of text.matchAll(matcher)) {
      const term = match[0];
      if (term.toLocaleLowerCase() === 'heavy') {
        const tail = text.slice(match.index + term.length);
        const lead = text.slice(Math.max(0, match.index - 34), match.index);
        if (AMBIGUOUS_HEAVY_CONTEXT.test(tail)) continue;
        const contextIsStatus = /\b(?:adds?|appl(?:y|ies|ied)|inflict(?:s|ed)?|grants?|suffers?|becomes?|causes?)\s*$/i.test(lead)
          || /^\s+(?:debuff|status|effect|stacks?)\b/i.test(tail);
        if (term === 'heavy' && !contextIsStatus) continue; // Lowercase everyday adjectives are not the Heavy debuff.
      }
      const id = tokenIds.get(term.toLocaleLowerCase());
      if (id) matches.push({ term, id, start: match.index, end: match.index + term.length });
    }
    return matches;
  }

  function linkText(node) {
    if (!node?.parentElement || node.parentElement.closest('.compendium-effect-link')) return;
    const text = node.nodeValue;
    const mentions = effectMentions(text);
    if (!mentions.length) return;
    const pieces = document.createDocumentFragment();
    let position = 0;
    for (const mention of mentions) {
      if (mention.start > position) pieces.append(document.createTextNode(text.slice(position, mention.start)));
      pieces.append(makeLink(mention.term, mention.id, !!node.parentElement.closest('button')));
      position = mention.end;
    }
    if (position < text.length) pieces.append(document.createTextNode(text.slice(position)));
    node.replaceWith(pieces);
    diagnostics.linked += mentions.length;
  }

  function exposeOptionLinks(host) {
    const choice = host.closest?.('.loadout-option-btn');
    if (!choice?.parentElement) return;
    // Keep status references outside native mastery choice buttons for reliable controller focus.
    // The underlying button stays enabled/disabled exactly as the progression system intended.
    const refs = [...host.querySelectorAll('.compendium-effect-link[data-compendium-effect-id]')];
    const unique = [...new Map(refs.map(link => [link.dataset.compendiumEffectId, link.textContent])).entries()];
    const ids = unique.map(([id]) => id).join('|');
    const existing = choice.nextElementSibling?.classList.contains('compendium-option-status-links')
      ? choice.nextElementSibling : null;
    if (existing?.dataset.statusIds === ids) return;
    existing?.remove();
    if (!unique.length) return;
    const row = document.createElement('div'); // Focusable sibling controls remain accessible while the mastery option stays disabled.
    row.className = 'compendium-option-status-links';
    row.dataset.statusIds = ids;
    if (choice.id) row.dataset.compendiumOrigin = choice.id; // The controller reference belongs to this exact mastery option.
    for (const [id, label] of unique) {
      const link = makeLink('Read ' + label, id);
      link.classList.add('compendium-option-status-link');
      row.appendChild(link);
    }
    choice.after(row);
  }

  function linkHost(host) {
    if (!host || host.isConnected === false || !matcher) return;
    const walker = document.createTreeWalker(host, 4); // SHOW_TEXT: leave existing inline formatting and other controls untouched.
    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('.compendium-effect-link, script, style, textarea, select, option, input, [contenteditable]')) nodes.push(node);
    }
    for (const node of nodes) linkText(node);
    exposeOptionLinks(host);
  }

  function linkNewDescriptions(records) {
    const pending = new Set(); // Coalesce all changed text within a single menu rerender.
    for (const record of records) {
      const target = record.target?.nodeType === 3 ? record.target.parentElement : record.target;
      if (target?.closest?.('#compendiumQuickReference')) continue;
      const host = target?.closest?.(HOST_SELECTOR);
      if (host) pending.add(host);
      if (record.type !== 'childList') continue;
      for (const added of record.addedNodes) {
        if (added.nodeType !== 1 || added.closest?.('#compendiumQuickReference')) continue;
        if (added.matches?.(HOST_SELECTOR)) pending.add(added);
        added.querySelectorAll?.(HOST_SELECTOR).forEach(node => pending.add(node));
      }
    }
    for (const host of pending) linkHost(host);
  }

  const LINK_SELECTOR = '.compendium-effect-link[data-compendium-effect-id]';
  function originDescriptor(link, pane, id) {
    if (!link) return null;
    const host = link.closest?.('.compendium-option-status-links') || link.closest?.(HOST_SELECTOR) || link.parentElement;
    if (!host) return null;
    const anchors = []; // Stable item identity (including stack), mastery control ID, or authored reference owner.
    for (let node = host; node && node !== pane; node = node.parentElement) {
      const data = node.dataset || {};
      if (data.compendiumOrigin) anchors.push('origin:' + data.compendiumOrigin);
      if (data.itemKey) anchors.push('item:' + JSON.stringify([data.itemKind || '',data.itemKey,data.itemStars || '',data.itemStack || '']));
      if (node.id) anchors.push('id:' + node.id);
      const label = node.querySelector?.(':scope > .settings-name, :scope > .loadout-option-name');
      if (label?.textContent && !node.id) anchors.push('label:' + label.textContent.trim());
    }
    const matches = [...(host.querySelectorAll?.(LINK_SELECTOR) || [])].filter(candidate => candidate.dataset.compendiumEffectId === id);
    return { owner: anchors.join('|'), description: anchors.length ? '' : String(host.textContent || '').trim(),
      hostClass: String(host.className || ''), occurrence: Math.max(0,matches.indexOf(link)) };
  }
  function sameOrigin(a,b) {
    return !!a && !!b && a.owner === b.owner && a.description === b.description && a.hostClass === b.hostClass && a.occurrence === b.occurrence;
  }
  function recoverSourceLink(pane, descriptor, id) {
    if (!pane || !descriptor) return null;
    // The mutation observer may not yet have processed a synchronous menu rebuild.
    pane.querySelectorAll?.(HOST_SELECTOR).forEach(linkHost);
    for (const candidate of pane.querySelectorAll?.(LINK_SELECTOR) || []) {
      if (candidate.dataset.compendiumEffectId === id && sameOrigin(descriptor,originDescriptor(candidate,pane,id))) return candidate;
    }
    return null; // Do not navigate to a different item just because it mentions the same status.
  }
  function structuralPath(node, ancestor) {
    const path = [];
    while (node && node !== ancestor && node.parentElement) {
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children || [],node));
      node = node.parentElement;
    }
    return node === ancestor ? path : null;
  }
  function resolvePath(root,path) {
    if (!path) return null;
    for (const index of path) root = root?.children?.[index];
    return root;
  }
  function saveScroll(origin, pane) {
    const offsets = [];
    for (let node = origin; node && node !== document.documentElement; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth) {
        offsets.push({ node, id:node.id, path:structuralPath(node,pane), top:node.scrollTop, left:node.scrollLeft });
      }
    }
    return offsets;
  }

  function setSourceShielded(shielded) {
    if (shielded) {
      const menu = document.getElementById('menuPanel');
      sourceAccessibility = [...(menu?.querySelectorAll(':scope > .mp-header, :scope > .mp-body') || [])]
        .map(node => ({ node, inert: node.hasAttribute('inert'), ariaHidden: node.getAttribute('aria-hidden') })); // Exact authored accessibility state for reversible reference navigation.
      for (const saved of sourceAccessibility) {
        saved.node.setAttribute('inert', '');
        saved.node.setAttribute('aria-hidden', 'true');
      }
      return;
    }
    for (const saved of sourceAccessibility) {
      if (!saved.node.isConnected) continue;
      if (!saved.inert) saved.node.removeAttribute('inert');
      if (saved.ariaHidden === null) saved.node.removeAttribute('aria-hidden');
      else saved.node.setAttribute('aria-hidden', saved.ariaHidden);
    }
    sourceAccessibility = [];
  }

  function restoreSource() {
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    setSourceShielded(false); // Keyboard/screen-reader controls become available before restoring original focus.
    if (document.getElementById('menuPanel')?.classList?.contains('open')) window.ControllerUI?.focusPanel?.(document.getElementById('menuPanel')); // Return ownership to the exact existing menu.
    history.length = 0;
    diagnostics.returns++;
    const menu = document.getElementById('menuPanel');
    const pane = originalMenu?.isConnected ? originalMenu
      : originalMenu?.id && document.getElementById(originalMenu.id) || menu?.querySelector('.mp-pane.active') || menu;
    const focusTarget = originalFocus?.isConnected && (!originIdentity || sameOrigin(originIdentity,originDescriptor(originalFocus,pane,originEffect)))
      ? originalFocus : recoverSourceLink(pane,originIdentity,originEffect)
      || pane?.querySelector?.('[aria-selected="true"], [aria-pressed="true"], .selected') || pane;
    const offsets = originalScroll;
    originalFocus = null;
    originalMenu = null;
    originalScroll = [];
    originEffect = null;
    originIdentity = null;
    // Restore exact controls and scroll containers, including newly rendered replacements.
    const finish = () => {
      if (document.getElementById('menuPanel')?.classList?.contains('open')) {
        try { focusTarget?.focus?.({ preventScroll: true }); } catch (_) {}
      }
      for (const saved of offsets) {
        const node = saved.node.isConnected ? saved.node : saved.id && document.getElementById(saved.id) || resolvePath(pane,saved.path);
        if (node?.isConnected) { node.scrollTop = saved.top; node.scrollLeft = saved.left; }
      }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish);
    else finish();
  }

  function showStatus(id) {
    const card = window.CompendiumUI?.createEffectCard?.(id);
    if (!card || !cardHost) return false;
    cardHost.replaceChildren(card);
    heading.textContent = card.querySelector('.compendium-entry-title')?.textContent || id;
    statusLabel.textContent = 'From ' + originLabel + ' · Your selection is preserved underneath.';
    const nested = history.length > 1;
    backButton.textContent = nested ? '← Back to ' + (window.ResourceSystem?.AFFLICTIONS?.[history[history.length - 2]]?.name
      || window.ResourceSystem?.TIMED_DEBUFFS?.[history[history.length - 2]]?.name || 'previous entry') : '← Return to ' + originLabel;
    exitButton.hidden = !nested;
    exitButton.textContent = 'Return to ' + originLabel;
    // Linked terms inside the entry itself can be investigated without losing the original menu.
    card.querySelectorAll('.compendium-entry-copy, .compendium-notes li').forEach(linkHost);
    diagnostics.lastEffect = id;
    if (debugText) debugText.textContent = JSON.stringify({ ...diagnostics, history: [...history] }, null, 2);
    return true;
  }

  function openEffect(id, link = null) {
    if (!window.ResourceSystem?.AFFLICTIONS?.[id] && !window.ResourceSystem?.TIMED_DEBUFFS?.[id]) return false;
    if (!modal) makeOverlay();
    if (!modal) return false;
    const nested = !modal.hidden;
    if (!nested) {
      const menu = document.getElementById('menuPanel');
      if (!menu?.classList?.contains('open')) return false;
      originalFocus = link || document.activeElement;
      originalMenu = link?.closest?.('.mp-pane') || menu.querySelector('.mp-pane.active') || menu;
      originalScroll = saveScroll(link || originalMenu,originalMenu);
      originIdentity = originDescriptor(originalFocus, originalMenu, id);
      const activeTab = menu.querySelector('.mp-tab.active'); // Icons can replace tab text; stable IDs still identify ordinary pages.
      const tabKey = activeTab?.dataset?.mpanel || 'menu';
      const paneKey = originalMenu?.id?.startsWith('mp') ? originalMenu.id.slice(2) : ''; // Contextual service panes have no matching top-level tab.
      const sourceKey = paneKey && paneKey.toLowerCase() !== tabKey.toLowerCase() ? paneKey : tabKey;
      const sourceName = sourceKey.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase());
      originLabel = sourceKey !== tabKey ? sourceName : activeTab?.getAttribute?.('aria-label') || sourceName;
      originEffect = id;
      diagnostics.lastOrigin = originLabel;
      history.length = 0;
    } else if (history[history.length - 1] === id) return true;
    history.push(id);
    if (!showStatus(id)) {
      history.pop();
      if (!nested) originalFocus = null;
      return false;
    }
    diagnostics.opens++;
    if (!nested) setSourceShielded(true);
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    window.ControllerUI?.focusPanel?.(modal); // Register the nested modal synchronously to avoid a same-frame Back closing gameplay.
    backButton.focus({ preventScroll: true });
    return true;
  }

  function navigateBack() {
    if (history.length > 1) {
      history.pop();
      showStatus(history[history.length - 1]);
      backButton.focus({ preventScroll: true });
    } else restoreSource();
  }

  function injectStyles() {
    if (document.getElementById('compendiumQuickReferenceStyles')) return;
    const style = document.createElement('style');
    style.id = 'compendiumQuickReferenceStyles';
    style.textContent = [
      '.compendium-effect-link{color:#f9e28a;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px;cursor:pointer;border-radius:2px}',
      '.compendium-effect-link:hover,.compendium-effect-link:focus-visible{color:#fff0b7;background:#53491a;outline:2px solid #f9e28a;outline-offset:2px}',
      '.compendium-option-status-links{display:flex;flex-wrap:wrap;gap:9px;padding:1px 8px 5px;font-size:11px}',
      '.compendium-option-status-link{display:inline-flex;padding:4px 3px;min-height:30px;align-items:center}',
      '#compendiumQuickReference{position:absolute;inset:0;z-index:140;display:flex;justify-content:center;align-items:center;padding:10px;background:rgba(0,0,0,.84);pointer-events:auto}',
      '#compendiumQuickReference[hidden]{display:none!important}',
      '#compendiumQuickReference .compendium-quick-window{box-sizing:border-box;width:min(760px,100%);max-height:100%;overflow:auto;overscroll-behavior:contain;background:#16251c;border:1px solid #7f8f6e;border-radius:12px;padding:14px;box-shadow:0 12px 50px #000c;color:var(--text,#f5f0df)}',
      '#compendiumQuickReference .compendium-quick-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:12px}',
      '#compendiumQuickReference .compendium-quick-heading{font-size:clamp(16px,2.2vw,23px);font-weight:800;color:var(--accent,#f9e28a)}',
      '#compendiumQuickReference .compendium-quick-source{font-size:12px;color:var(--muted,#d3cfbd);line-height:1.5;margin-top:3px}',
      '#compendiumQuickReference .compendium-entry{max-width:none;background:#ffffff0a}',
      '#compendiumQuickReference .compendium-entry-title{font-size:clamp(15px,2vw,19px)}',
      '#compendiumQuickReference .compendium-entry-copy{font-size:clamp(12px,1.5vw,15px)}',
      '#compendiumQuickReference .compendium-notes{font-size:clamp(11px,1.4vw,13px)}',
      '#compendiumQuickReference .compendium-quick-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}',
      '#compendiumQuickReference .compendium-quick-actions button{cursor:pointer;min-height:42px;padding:8px 12px;color:#201d0e;background:#f9e28a;border:1px solid #ead179;border-radius:8px;font-weight:700}',
      '#compendiumQuickReference .compendium-quick-actions button:focus-visible{outline:3px solid #fff;outline-offset:2px}',
      '#compendiumQuickReference .compendium-quick-debug{margin-top:12px;font-size:11px;color:var(--muted,#d3cfbd)}',
      '#compendiumQuickReference .compendium-quick-debug pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:120px;overflow:auto}',
      '@media(max-height:550px){#compendiumQuickReference{padding:4px}#compendiumQuickReference .compendium-quick-window{padding:9px}#compendiumQuickReference .compendium-quick-top{margin-bottom:6px}}',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function makeOverlay() {
    const menu = document.getElementById('menuPanel');
    if (!menu) return;
    injectStyles();
    modal = document.createElement('section'); // Explicit nested controller panel takes Back before the still-open pause menu.
    modal.id = 'compendiumQuickReference';
    modal.setAttribute('data-ctrl-panel', '');
    modal.setAttribute('data-ctrl-modal', '');
    modal.setAttribute('data-ctrl-actions', ''); // B/Cancel always pops the reference stack before controller group navigation.
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Compendium status reference');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-hidden', 'true');
    modal.hidden = true;
    const panel = document.createElement('div');
    panel.className = 'compendium-quick-window';
    const top = document.createElement('div');
    top.className = 'compendium-quick-top';
    const headings = document.createElement('div');
    heading = document.createElement('div');
    heading.className = 'compendium-quick-heading';
    statusLabel = document.createElement('div');
    statusLabel.className = 'compendium-quick-source';
    headings.append(heading, statusLabel);
    top.appendChild(headings);
    panel.appendChild(top);
    cardHost = document.createElement('div');
    cardHost.className = 'compendium-quick-card';
    panel.appendChild(cardHost);
    const actions = document.createElement('div');
    actions.className = 'compendium-quick-actions';
    backButton = document.createElement('button');
    backButton.type = 'button';
    backButton.setAttribute('data-ctrl-cancel', '');
    backButton.setAttribute('data-ctrl-default', '');
    backButton.addEventListener('click', navigateBack);
    exitButton = document.createElement('button');
    exitButton.type = 'button';
    exitButton.hidden = true;
    exitButton.addEventListener('click', restoreSource);
    actions.append(backButton, exitButton);
    panel.appendChild(actions);
    const debug = document.createElement('details');
    debug.className = 'compendium-quick-debug';
    const summary = document.createElement('summary');
    summary.textContent = 'Reference diagnostics';
    debugText = document.createElement('pre');
    debug.append(summary, debugText);
    panel.appendChild(debug);
    modal.appendChild(panel);
    modal.addEventListener('hobunji-controller-panel-action', event => {
      if (event.detail?.action !== 'cancel') return;
      event.preventDefault();
      navigateBack();
    }); // ControllerUI checks this before leaveGroup(), so one Back means one reference step.
    menu.appendChild(modal);
    // Gameplay's Escape closes the whole menu. Consume it here while the reference is active.
    window.addEventListener('keydown', event => {
      if (modal?.hidden) return;
      if (event.key === 'Tab') {
        const candidates = [...modal.querySelectorAll('button, .compendium-effect-link[tabindex="0"], summary')]
          .filter(node => !node.hidden && !node.disabled && node.getClientRects().length > 0);
        if (candidates.length) {
          const current = candidates.indexOf(document.activeElement);
          const next = current < 0 ? (event.shiftKey ? candidates.length - 1 : 0) : (current + (event.shiftKey ? -1 : 1) + candidates.length) % candidates.length;
          candidates[next].focus({ preventScroll: false });
        }
        event.preventDefault();
        event.stopImmediatePropagation(); // The universal menu navigator borrows Tab for tab strips, but this modal needs a focus loop.
        return;
      }
      if (event.key === 'Escape' || event.key === 'BrowserBack') {
        event.preventDefault();
        event.stopImmediatePropagation();
        navigateBack();
      }
    }, true);
    const visibility = new MutationObserver(() => {
      if (!menu.classList.contains('open') && !modal.hidden) restoreSource();
    }); // External menu dismissal must not leave the reference trapping the next visit.
    visibility.observe(menu, { attributes: true, attributeFilter: ['class'] });
  }

  function install() {
    if (diagnostics.installed) return true;
    const menu = document.getElementById('menuPanel');
    if (!menu || typeof MutationObserver !== 'function') return false;
    matcher = buildMatcher();
    if (!matcher) { diagnostics.errors.push('ResourceSystem definitions are not ready'); return false; }
    injectStyles();
    menu.querySelectorAll(HOST_SELECTOR).forEach(linkHost);
    observer = new MutationObserver(linkNewDescriptions);
    observer.observe(menu.querySelector('.mp-body') || menu, { childList: true, characterData: true, subtree: true });
    diagnostics.installed = true;
    return true;
  }

  window.CompendiumContextLinks = {
    install, openEffect, close: restoreSource,
    __test: { rebuildMatcher: () => { matcher = buildMatcher(); return !!matcher; }, effectMentions }, // Pure matching contract for Node tests.
    debug: () => ({ ...diagnostics, active: !!modal && !modal.hidden, history: [...history], originConnected: !!originalMenu?.isConnected }),
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();