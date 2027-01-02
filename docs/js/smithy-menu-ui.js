// Small DOM builders shared by the smith counter's tabs (metal-craft-shop.js),
// the Foundry builder (foundry-shop.js) and the metal-clothing section
// (metal-armor-system.js): a tab bar, a picture picker so weapons are chosen by
// their artwork instead of a remembered name, a metal dropdown with a colour
// swatch, and a "current finish" chooser whose dropdown always starts on the
// item's real current state. Controls are native buttons/selects, so the
// existing touch, keyboard and controller menu navigation reach them unchanged.
(() => {
  'use strict';

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text; // Never HTML: labels can come from imported authoring data.
    return node;
  }

  function devMode() {
    try { return window.localStorage?.getItem?.('hobunjiDevMode') === '1'; } catch { return false; }
  }

  // tabs: [{ key, label }]; one button per page, the active one marked.
  function tabs(items, active, onPick) {
    const bar = el('div', 'supply-tabs smithy-tabs');
    bar.setAttribute('role', 'tablist');
    for (const item of items) {
      const button = el('button', 'supply-tab smithy-tab' + (item.key === active ? ' active' : ''), item.label);
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', item.key === active ? 'true' : 'false');
      button.dataset && (button.dataset.smithyTab = item.key);
      button.onclick = () => { if (item.key !== active) onPick(item.key); };
      bar.appendChild(button);
    }
    return bar;
  }

  // Thumbnails of the item's real, recoloured sprite (current finish included).
  function fillThumb(image, visual) {
    let resolved = null;
    try { resolved = typeof visual === 'function' ? visual() : visual; } catch { resolved = null; }
    if (!resolved?.sprite || !window.SmithyItemPreview?.thumbnail) return;
    window.SmithyItemPreview.thumbnail(resolved).then(url => {
      if (url && image.isConnected !== false) { image.src = url; image.hidden = false; }
    }).catch(() => {}); // The emoji/label fallback stays in place.
  }

  // items: [{ key, label, sprite?, visual?, icon?, note?, disabled? }]
  function pictureGrid({ label, items, value, onPick, ariaLabel }) {
    const wrap = el('div', 'smithy-picker');
    if (label) wrap.appendChild(el('div', 'smithy-picker-label', label));
    const grid = el('div', 'smithy-pick-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', ariaLabel || label || 'Choose');
    for (const item of items) {
      const button = el('button', 'smithy-pick' + (item.key === value ? ' selected' : ''));
      button.type = 'button';
      button.disabled = !!item.disabled;
      button.setAttribute('aria-pressed', item.key === value ? 'true' : 'false');
      button.setAttribute('aria-label', item.label + (item.note ? ' — ' + item.note : ''));
      button.title = item.label + (item.note ? ' — ' + item.note : '');
      const art = el('span', 'smithy-pick-art');
      if (item.icon) art.appendChild(el('span', 'smithy-pick-icon', item.icon));
      if (item.sprite || item.visual) {
        const image = el('img');
        image.alt = '';
        image.loading = 'lazy';
        image.decoding = 'async';
        if (item.sprite) image.src = item.sprite;
        else { image.hidden = true; fillThumb(image, item.visual); }
        if (item.sprite) image.onerror = () => { image.hidden = true; }; // Keep the emoji fallback if the art is missing.
        art.appendChild(image);
      }
      button.appendChild(art);
      button.appendChild(el('span', 'smithy-pick-name', item.label));
      if (item.note) button.appendChild(el('span', 'smithy-pick-note', item.note));
      button.onclick = () => { if (item.key !== value) onPick(item.key); };
      grid.appendChild(button);
    }
    wrap.appendChild(grid);
    return wrap;
  }

  // A native select of metals, with a colour swatch of the chosen alloy.
  function metalSelect({ label = 'Metal', keys, metals, value, optionLabel, onChange }) {
    const wrapper = el('label', 'smithy-metal-select');
    wrapper.appendChild(el('span', 'smithy-field-label', label));
    const swatch = el('span', 'smithy-swatch');
    swatch.setAttribute('aria-hidden', 'true');
    if (swatch.style) swatch.style.background = metals?.[value]?.hex || '#888';
    wrapper.appendChild(swatch);
    const input = document.createElement('select');
    input.setAttribute('aria-label', label);
    for (const key of keys) {
      const option = el('option', '', optionLabel ? optionLabel(key) : (metals?.[key]?.label || key));
      option.value = key;
      input.appendChild(option);
    }
    input.value = value;
    input.onchange = () => onChange(input.value);
    wrapper.appendChild(input);
    return wrapper;
  }

  // A finish/treatment chooser. groups: [{ label, options: [{ value, label, disabled? }] }]
  // `current` is the item's real saved state; the dropdown starts on it so
  // "Apply" never silently means "go back to plain verdigris".
  // describe(value) → { label, disabled } for the action button.
  function finishChooser({ groups, current, describe, onPreview, onApply, ariaLabel = 'Finish', currentPattern = null }) {
    const row = el('div', 'mc-tool-controls smithy-finish-controls');
    const input = document.createElement('select');
    input.className = 'mc-plate-select';
    input.setAttribute('aria-label', ariaLabel);
    for (const group of groups) {
      if (!group.options.length) continue;
      const holder = group.label ? document.createElement('optgroup') : input;
      if (group.label) holder.label = group.label;
      for (const option of group.options) {
        const node = el('option', '', option.label);
        node.value = option.value;
        node.disabled = !!option.disabled;
        holder.appendChild(node);
      }
      if (holder !== input) input.appendChild(holder);
    }
    input.value = current;
    const button = el('button', 'shop-buy-btn mc-plate-btn');
    button.type = 'button';
    const sync = () => {
      const action = describe(input.value);
      button.textContent = action.label;
      button.disabled = !!action.disabled;
    };
    input.onchange = () => { sync(); onPreview?.(input.value); };
    button.onclick = () => onApply(input.value);
    sync();
    row.append(input, button);
    if (groups.some(group=>group.options.some(option=>option.value.startsWith('library-pattern:') || option.value==='pattern'))) {
      window.GameChoicePalette?.bindPattern(input,{title:ariaLabel,getPattern:id=>{
        if ((id===current || id==='keep') && currentPattern) return currentPattern;
        return id.startsWith('library-pattern:') ? window.PatternLibrary?.getById?.(id.slice('library-pattern:'.length)) : null;
      }});
    }
    return { element: row, select: input, button };
  }

  window.SmithyMenuUI = Object.freeze({ el, devMode, tabs, pictureGrid, metalSelect, finishChooser });
})();
