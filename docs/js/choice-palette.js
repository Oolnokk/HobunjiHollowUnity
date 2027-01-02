// Shared player-facing dye and pattern galleries. Native hidden selects retain each station's
// existing change handlers, validation and save ownership; the authoring editor is untouched.
(() => {
  'use strict';
  let active = null; // The one open gallery owns keyboard focus and cancellable thumbnail work.
  const bindings = new WeakMap(); // Native select -> its visible palette trigger.
  let lastChoice = null; // Mobile debug snapshot; no rendering or ownership scans during gameplay.
  const el = (tag, cls = '', text = '') => {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  };
  function styles() {
    if (document.getElementById('gameChoicePaletteStyles')) return;
    const style = el('style');
    style.id = 'gameChoicePaletteStyles';
    style.textContent = `
      .game-choice-trigger{display:flex;align-items:center;gap:8px;min-height:34px;width:100%;padding:6px 10px;border:1px solid #617976;border-radius:8px;background:#17232a;color:#eef8f5;text-align:left;cursor:pointer;font:inherit}
      .game-choice-trigger:disabled{opacity:.45;cursor:default}.game-choice-trigger .dye-preview-chip{width:20px;height:20px}
      .game-choice-trigger-label{min-width:0;overflow-wrap:anywhere;flex:1}.game-choice-trigger-arrow{margin-left:auto}
      .game-choice-palette{z-index:10060!important}.game-choice-palette .dye-panel-inner{width:min(650px,94vw);max-height:85dvh;box-sizing:border-box;background:#172126;color:#eef8f5;padding:14px}
      .game-choice-palette .dye-panel-groups{min-height:0;overscroll-behavior:contain;padding:3px}
      .game-choice-palette .dye-swatch{width:34px;height:34px;cursor:pointer}.game-choice-palette .dye-swatch:focus-visible{outline:2px solid #b8e4de;outline-offset:2px}
      .game-choice-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:8px}
      .game-choice-card{min-width:0;padding:6px;display:flex;flex-direction:column;align-items:center;gap:5px;border:1px solid #617976;border-radius:8px;background:#22302f;color:#eef8f5;text-align:center;font:inherit;cursor:pointer}
      .game-choice-card.selected{border-color:#f1d575;box-shadow:0 0 0 1px #f1d575}.game-choice-card:disabled{opacity:.45}
      .game-choice-frame{width:100%;height:72px;display:grid;place-items:center;background:#101819;border-radius:5px;overflow:hidden;font-size:11px;color:#adbbb7}
      .game-choice-frame canvas{width:100%;height:100%;object-fit:contain;image-rendering:auto}.game-choice-name{font-size:11px;overflow-wrap:anywhere;line-height:1.2}
      .game-choice-palette .dye-panel-actions button{min-height:34px}.game-choice-palette .dye-panel-preview{flex-shrink:0}
      .game-choice-native{display:none!important}
    `;
    document.head.appendChild(style);
  }

  function dyeGroup(dye) {
    const material = dye.group || 'cloth';
    const family = dye.neutral ? 'Neutral' : dye.hueFamily || '';
    return material === 'cloth' ? family || 'Cloth' : (window.ClothingDyeGroups?.labelFor?.(material) || material) + (family ? ' · ' + family : '');
  }
  function dyeEntries(allowedIds, extras = []) {
    window.DyeSystem?.ensureCollection?.();
    const allowed = allowedIds == null ? null : new Set(allowedIds);
    const catalog = window.DyeSystem?.getCatalog?.() || [];
    const owned = catalog.filter(dye => (!allowed || allowed.has(dye.id)) && window.DyeSystem?.owns?.(dye.id))
      .map(dye => ({ id:dye.id, label:dye.label, hex:dye.hex, group:dyeGroup(dye), sortOrder:dye.sortOrder }));
    const groups=new Map();
    for(const entry of owned){if(!groups.has(entry.group))groups.set(entry.group,[]);groups.get(entry.group).push(entry);}
    return [...extras,...[...groups.values()].flatMap(group=>group.sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0)))];
  }
  function close(apply = false) {
    const state = active;
    if (!state) return;
    active = null;
    state.observer?.disconnect(); state.ownerObserver?.disconnect();
    document.removeEventListener('keydown', state.keydown, true);
    state.root.remove();
    if (!apply) state.onCancel?.();
    if (state.anchor?.isConnected) state.anchor.focus?.({ preventScroll:true });
  }
  function open({ title, kind, entries, selectedId, anchor = document.activeElement, currentLabel, currentHex, onApply, onPreview, onCancel, valid = () => true }) {
    if (active) close();
    styles();
    const root = el('div', 'dye-panel open game-choice-palette');
    root.setAttribute('role','dialog'); root.setAttribute('aria-modal','true'); root.setAttribute('aria-label',title);
    root.setAttribute('data-ctrl-panel',''); root.setAttribute('data-ctrl-modal','');
    const body = el('div','dye-panel-inner'), head = el('div','dye-panel-header');
    head.appendChild(el('div','dye-panel-title',title));
    const x = el('button','dye-panel-close','✕'); x.type='button'; x.setAttribute('aria-label','Close'); x.setAttribute('data-ctrl-cancel',''); head.appendChild(x);
    const preview = el('div','dye-panel-preview'), list = el('div','dye-panel-groups'); list.setAttribute('data-ctrl-scroll','');
    const actions = el('div','dye-panel-actions'), cancel = el('button','ii-btn','Cancel'), apply = el('button','ii-btn equip','Choose');
    cancel.type=apply.type='button'; actions.append(cancel,apply); body.append(head,preview,list,actions); root.appendChild(body);
    const choices = entries(); // Snapshot only while opening the popup; commit checks live eligibility again.
    const nodes = new Map(), pending = []; // Lazy frame thumbnails are generated at most one at a time while visible.
    const state = { root, anchor, onCancel, observer:null, keydown:null, selected:selectedId, busy:false };
    active = state;
    const current = () => choices.find(entry => entry.id === state.selected);
    function sync() {
      const entry = current();
      preview.replaceChildren();
      if (kind === 'dye' && (entry?.hex || currentHex)) {
        const chip = el('span','dye-preview-chip'); chip.style.background = entry?.hex || currentHex; preview.appendChild(chip);
      }
      preview.appendChild(el('span','dye-preview-label',entry?.label || currentLabel || 'Choose an option'));
      for (const [id,node] of nodes) {
        node.classList.toggle('selected', id === state.selected);
        node.setAttribute('aria-pressed',String(id === state.selected));
      }
      apply.disabled = !entry || entry.disabled === true;
    }
    const pump = async () => {
      if (state.busy) return;
      state.busy = true;
      while (active === state && pending.length) {
        const { host, pattern } = pending.shift();
        if (!host.isConnected) continue;
        try {
          const canvas = await window.ClothingWeavingSystem?.renderPatternFrameThumbnail?.(pattern);
          if (active === state && host.isConnected && canvas) host.replaceChildren(canvas);
          else if (active === state) host.textContent = 'No preview';
        } catch { if (active === state) host.textContent = 'No preview'; }
        if (active === state) await new Promise(resolve => setTimeout(resolve,0)); // Let touch/controller input run between previews.
      }
      state.busy = false;
    };
    const lazy = typeof IntersectionObserver === 'function' ? new IntersectionObserver(records => {
      for (const record of records) if (record.isIntersecting) {
        const host = record.target, pattern = host.__choicePattern;
        lazy.unobserve(host); pending.push({host,pattern});
      }
      pump();
    }, {root:list,rootMargin:'80px'}) : null;
    state.observer = lazy;
    const groups = new Map();
    for (const entry of choices) {
      const groupName = entry.group || (kind === 'dye' ? 'Other' : 'Patterns');
      let group = groups.get(groupName);
      if (!group) {
        const section = el('section','dye-hue-group');
        section.appendChild(el('div','dye-hue-heading',groupName));
        group = el('div',kind === 'dye' ? 'dye-swatch-row' : 'game-choice-grid');
        section.appendChild(group); list.appendChild(section); groups.set(groupName,group);
      }
      const swatch = kind === 'dye' && entry.hex && entry.id !== '';
      const button = el('button',swatch ? 'dye-swatch' : 'game-choice-card');
      button.type='button'; button.disabled=!!entry.disabled; button.title=entry.label; button.setAttribute('aria-label',entry.label);
      if (swatch) button.style.background=entry.hex;
      else {
        const pattern = entry.pattern;
        if (kind === 'pattern' && pattern) {
          const frame = el('div','game-choice-frame','Loading…'); frame.__choicePattern=pattern;
          button.appendChild(frame);
          if (lazy) lazy.observe(frame); else pending.push({host:frame,pattern});
        } else if (kind === 'pattern') button.appendChild(el('div','game-choice-frame',entry.id ? '—' : 'None'));
        button.appendChild(el('span','game-choice-name',entry.label));
      }
      button.onclick = () => {
        if (active !== state || !valid() || entry.disabled) return;
        state.selected=entry.id; sync(); onPreview?.(entry);
      };
      nodes.set(entry.id,button); group.appendChild(button);
    }
    if (!choices.length) list.appendChild(el('div','dye-panel-empty',kind === 'dye' ? 'No applicable dyes owned.' : 'No patterns available.'));
    x.onclick=cancel.onclick=()=>close();
    apply.onclick=()=>{
      if (active !== state || !valid()) { close(); return; }
      const entry=entries().find(option=>option.id===state.selected && !option.disabled);
      if (!entry) return;
      lastChoice={kind,id:entry.id,title}; close(true); onApply?.(entry);
    };
    state.keydown = event => {
      if (active !== state) return;
      if (event.key === 'Escape' || event.key === 'Backspace') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
    };
    document.addEventListener('keydown',state.keydown,true);
    root.addEventListener('pointerdown',event=>{if(event.target===root)close();});
    document.body.appendChild(root);
    if(typeof MutationObserver==='function' && anchor?.isConnected) {
      state.ownerObserver=new MutationObserver(()=>{if(active===state && !valid())close();});
      state.ownerObserver.observe(document.body,{childList:true,subtree:true});
    }
    sync(); if (!lazy) pump();
    const first=nodes.get(selectedId) || [...nodes.values()].find(node=>!node.disabled) || x;
    first.setAttribute('data-ctrl-default',''); first.focus?.({preventScroll:true}); first.scrollIntoView?.({block:'nearest'});
    return true;
  }
  function bindSelect(select, kind, options = {}) {
    if (!select || bindings.has(select)) return;
    styles();
    // Mark before MutationObserver-driven controller steppers see this select.
    select.setAttribute('data-no-select-stepper',''); select.setAttribute('data-ctrl-skip','');
    select.classList.add('game-choice-native'); select.hidden=true;
    const trigger=el('button','game-choice-trigger'), chip=el('span','dye-preview-chip'), label=el('span','game-choice-trigger-label');
    trigger.type='button'; trigger.setAttribute('aria-haspopup','dialog');
    if (kind==='dye') trigger.appendChild(chip);
    trigger.append(label,el('span','game-choice-trigger-arrow','▾'));
    select.after(trigger);
    const getTitle=()=>typeof options.title==='function' ? options.title() : options.title || select.getAttribute('aria-label') || (kind==='dye'?'Choose dye':'Choose pattern');
    const opts=()=>Array.from(select.options || []);
    const entries=()=>{
      if (kind==='dye') {
        const ids=opts().filter(o=>!o.disabled && window.DyeSystem?.getById?.(o.value)).map(o=>o.value);
        const extras=opts().filter(o=>!o.disabled && (o.value==='' || (o.value==='__saved' && o.value===select.value)))
          .map(o=>({id:o.value,label:o.textContent,hex:options.currentHex?.(),group:'Current / default'}));
        return dyeEntries(ids,extras);
      }
      return opts().filter(o=>!o.disabled).map(o=>({
        id:o.value,label:o.textContent,group:o.parentElement?.tagName==='OPTGROUP' ? o.parentElement.label : undefined,
        pattern:options.getPattern ? options.getPattern(o.value) : window.PatternLibrary?.getById?.(o.value),
      }));
    };
    const refresh=()=>{
      const selected=select.selectedOptions?.[0]; // Existing programmatic value changes remain the station's responsibility.
      const dye=kind==='dye' && window.DyeSystem?.getById?.(select.value);
      const color=dye?.hex || options.currentHex?.();
      chip.hidden=!color; if(color)chip.style.background=color;
      label.textContent=selected?.textContent || (kind==='dye'?'Choose dye':'Choose pattern');
      trigger.disabled=select.disabled || !opts().some(o=>!o.disabled);
      trigger.setAttribute('aria-label',getTitle()+': '+label.textContent);
    };
    trigger.onclick=()=>open({title:getTitle(),kind,entries,selectedId:select.value,anchor:trigger,
      currentLabel:select.selectedOptions?.[0]?.textContent,currentHex:options.currentHex?.(),valid:()=>select.isConnected && !select.disabled,
      onApply:entry=>{
        if(!select.isConnected || select.disabled || select.value===entry.id)return;
        select.value=entry.id;
        select.dispatchEvent(new Event('input',{bubbles:true})); select.dispatchEvent(new Event('change',{bubbles:true})); refresh();
      }});
    select.addEventListener('change',refresh);
    // Only observe this control's options/disabled state, never the whole document or a frame loop.
    if(typeof MutationObserver==='function')new MutationObserver(refresh).observe(select,{attributes:true,childList:true,subtree:true,characterData:true,attributeFilter:['disabled','selected','label']});
    bindings.set(select,{trigger,refresh}); refresh();
  }
  window.GameChoicePalette={open,close,isOpen:()=>!!active,dyeEntries,
    bindDye:(select,opts)=>bindSelect(select,'dye',opts), bindPattern:(select,opts)=>bindSelect(select,'pattern',opts),
    refresh:select=>bindings.get(select)?.refresh(), debug:()=>({open:!!active,lastChoice})};
})();
