// Detail card for the held selection arch (tool / item / ammo / potion /
// utility wheels). The arch slots are tiny, so this shows the highlighted
// choice large enough to read while choosing: full name, stack count, quality
// and description. ActionArcUI reports what is highlighted; this module only
// presents it and never changes the selection.
(() => {
  'use strict';

  if (window.SelectionArchInfo?.installed) return;

  const SLOT_NAMES = Object.freeze({ shovel: 'Shovel', hoe: 'Hoe', weapon: 'Weapon', axe: 'Axe', pick: 'Pick', harpoon: 'Harpoon' });
  let card = null; // Created on first use; reused for every later selector.
  let lastKey = ''; // Skips DOM writes when the highlighted content has not changed.

  function ensureCard() {
    if (card) return card;
    const style = document.createElement('style');
    style.id = 'selectionArchInfoStyles';
    style.textContent = `
      #selectionArchInfo { position:fixed; left:50%; bottom:18px; transform:translateX(-50%); z-index:206;
        width:min(360px, 44vw); box-sizing:border-box; padding:10px 14px; border-radius:12px; pointer-events:none;
        background:rgba(10,14,10,.9); border:1px solid var(--border-bright, rgba(255,255,255,.28));
        color:var(--text, #e8e8e0); text-align:center; font-family:inherit; line-height:1.3; }
      #selectionArchInfo[hidden] { display:none; }
      #selectionArchInfo .sai-title { color:var(--accent, #f9e28a); font-size:17px; }
      #selectionArchInfo .sai-meta { font-size:13px; margin-top:2px; }
      #selectionArchInfo .sai-desc { font-size:12px; margin-top:5px; opacity:.85; }
      #selectionArchInfo .sai-hint { font-size:11px; margin-top:6px; opacity:.7; }
      #selectionArchInfo :is(.sai-meta, .sai-desc):empty { display:none; }
      @media (pointer:coarse) { #selectionArchInfo { top:22%; bottom:auto; } }
    `;
    document.head.appendChild(style);
    card = document.createElement('div');
    card.id = 'selectionArchInfo';
    card.setAttribute('role', 'status');
    card.hidden = true;
    for (const part of ['title', 'meta', 'desc', 'hint']) {
      const line = document.createElement('div');
      line.className = 'sai-' + part;
      card.appendChild(line);
    }
    document.body.appendChild(card);
    return card;
  }

  // What the highlighted slot is, using only the data ActionArcUI already holds.
  function describe(mode, data, deps) {
    if (!mode || !data) return null;
    if (mode === 'tool') {
      if (data === 'adventuringGateway') return { title: 'Adventuring Tools', desc: 'Open the torch, instrument and other adventuring gear.' };
      if (data === 'backBurden') {
        const burden = window.Shattercasks?.backCarriedInfo?.();
        return { title: burden?.displayName || 'Carried load', desc: 'Take it from your back into your hands.' };
      }
      const itemKey = deps.equipmentSlots?.[data];
      const def = itemKey ? deps.TOOL_ITEM_DEFS?.[itemKey] : null;
      const slotName = SLOT_NAMES[data] || data;
      return { title: def?.label || slotName, meta: def ? slotName + ' slot' : 'Nothing equipped', desc: def?.desc || '' };
    }
    if (mode === 'item') {
      if (data.type === 'arrow') return { title: data.dir < 0 ? 'Earlier items' : 'More items' };
      const stack = deps.getInventoryStackItems?.()[data.index];
      const def = deps.ITEM_DEFS?.[data.key];
      const count = stack?.count ?? deps.inventory?.[data.key] ?? 0;
      const stars = stack?.stars ? ' · ' + '★'.repeat(stack.stars) : '';
      return { title: stack?.label || def?.label || data.label, meta: '×' + count + stars, desc: def?.desc || '' };
    }
    const itemDef = deps.ITEM_DEFS?.[data.id]; // Potion and flask entries use their inventory key as id.
    const count = itemDef ? deps.inventory?.[data.id] : null;
    return {
      title: data.label || '',
      meta: data.disabled ? 'Not available right now' : (count > 0 && !String(data.label).includes('×') ? '×' + count : ''),
      desc: data.description || data.desc || itemDef?.desc || '',
    };
  }

  function hintFor(mode) {
    const device = window.ActionPromptUI?.getLastInputDevice?.();
    const category = mode === 'item' ? (device === 'controller' ? 'A / Y: category · ' : device === 'touch' ? '' : 'Left / right click: category · ') : '';
    return category + 'Release to choose';
  }

  function hide() {
    lastKey = '';
    if (card) card.hidden = true;
  }

  function show(mode, data, deps) {
    const info = describe(mode, data, deps || {});
    if (!info || !info.title) { hide(); return false; }
    const lines = [info.title, info.meta || '', info.desc || '', hintFor(mode)];
    const key = lines.join('\n');
    const element = ensureCard();
    if (key !== lastKey) {
      lastKey = key;
      lines.forEach((text, index) => { element.children[index].textContent = text; });
    }
    element.hidden = false;
    return true;
  }

  window.SelectionArchInfo = Object.freeze({ installed: true, show, hide, describe });
})();
