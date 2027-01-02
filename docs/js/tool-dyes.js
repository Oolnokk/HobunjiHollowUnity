// Tool dyes (window.ToolDyes): varnish a tool's wood, dye its bamboo as fiber and
// its grips or bindings as leather or cloth, over the material keys in js/tool-material-keys.js. Uses the shades the
// player has already collected and the clothing redye panel; like redyeing,
// applying one is free. Every weapon also has its own default shade per material
// (ToolMaterials.defaultOf), always available to that weapon whether or not the
// player has collected it. Saved as gearInventory.toolDyes[itemKey] =
// { wood, grip, fiber } dye ids; a missing channel means the default.
(() => {
  'use strict';
  if (window.ToolDyes) return;

  const CHANNELS = Object.freeze([
    { key: 'wood', label: 'Wood', option: 'woodHex', groups: ['varnish'] },
    { key: 'grip', label: 'Grip', modelLabel: 'Binding', option: 'gripHex', groups: ['leather', 'cloth'] },
    { key: 'fiber', label: 'Bamboo', option: 'fiberHex', groups: ['fiber'] },
  ]);
  let deps = null;
  let revision = 0; // Drops preview renders that finish after a newer pick.

  function init(injected) { deps = injected; return api; }

  function channelsFor(itemKey) {
    const sprite = window.ToolMaterials?.spriteOf(deps?.TOOL_ITEM_DEFS?.[itemKey]);
    return sprite ? CHANNELS.filter(channel => window.ToolMaterials.has(sprite, channel.key)) : [];
  }

  const defaultFor = (itemKey, material) => window.ToolMaterials?.defaultOf(window.ToolMaterials.spriteOf(deps?.TOOL_ITEM_DEFS?.[itemKey]), material) || null;

  function canDye(itemKey) { return channelsFor(itemKey).length > 0; }
  function saved(itemKey) { return deps?.getGearInventory?.()?.toolDyes?.[itemKey] || {}; }

  // ToolMetalRecolor options for the tool's dyes, or for a not yet applied pick.
  function options(itemKey, picks = saved(itemKey)) {
    const result = {};
    for (const channel of channelsFor(itemKey)) {
      const hex = window.DyeSystem?.getById?.(picks[channel.key])?.hex;
      if (hex) result[channel.option] = hex;
    }
    return result;
  }

  function apply(itemKey, picks) {
    const gear = deps.getGearInventory();
    if (!gear?.tools?.[itemKey]) return false;
    const record = {};
    for (const channel of channelsFor(itemKey)) {
      const dye = window.DyeSystem.getById(picks[channel.key]);
      if (dye && dye.id !== defaultFor(itemKey, channel.key)?.id && channel.groups.includes(dye.group || 'cloth') && window.DyeSystem.owns(dye.id)) record[channel.key] = dye.id;
    }
    gear.toolDyes ||= {};
    if (Object.keys(record).length) gear.toolDyes[itemKey] = record;
    else delete gear.toolDyes[itemKey];
    deps.saveGearInventory();
    deps.onToolDyed(itemKey);
    deps.saveMemberWorldData();
    return true;
  }

  function open(itemKey) {
    const channels = channelsFor(itemKey);
    const find = id => document.getElementById(id);
    const panel = find('dyePanel'), titleEl = find('dyePanelTitle'), tabsEl = find('dyePanelSubslots');
    const groupsEl = find('dyePanelGroups'), previewEl = find('dyePanelPreview');
    if (!channels.length || !panel || !titleEl || !tabsEl || !groupsEl || !previewEl) return false;
    window.DyeSystem.ensureCollection();
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    const picks = { ...saved(itemKey) };
    const viewport = window.Tool3DPreview.create({ height: 200 });
    let active = channels[0];

    const close = () => { revision++; viewport.dispose(); panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); };

    async function renderPreview() {
      const request = ++revision;
      const label = `${def.label} dye preview`;
      try {
        if (!def.sprite) {
          const { model } = await window.TnakatongInstrument.buildModel({ dyes: options(itemKey, picks), carving: window.WoodEngraving?.toolCarving(itemKey) });
          if (request !== revision) return;
          previewEl.replaceChildren(viewport.element);
          viewport.showModel(model, label);
          return;
        }
        const base = { ...(deps.toolRecolorOptions(itemKey) || { skipMetal: true }) };
        for (const channel of CHANNELS) delete base[channel.option]; // The picks replace whatever is saved.
        const canvas = await window.ToolMetalRecolor.getRecoloredCanvas(def.sprite, { ...base, ...options(itemKey, picks) });
        if (request !== revision) return;
        previewEl.replaceChildren(viewport.element);
        viewport.showCanvas(canvas, label);
      } catch (error) {
        if (request !== revision) return;
        window.__farmLog?.('[tool-dyes] ' + error.message, 'error');
        previewEl.textContent = 'Preview unavailable.';
      }
    }

    function renderTabs() {
      tabsEl.replaceChildren(...channels.map(channel => {
        const button = document.createElement('button');
        button.className = 'dye-subslot-btn' + (channel === active ? ' active' : '');
        button.textContent = (!deps.TOOL_ITEM_DEFS[itemKey].sprite && channel.modelLabel) || channel.label;
        button.onclick = () => { active = channel; renderTabs(); renderSwatches(); };
        return button;
      }));
    }

    function section(label, buttons) {
      const element = document.createElement('div');
      element.className = 'dye-hue-group';
      const heading = Object.assign(document.createElement('div'), { className: 'dye-hue-heading', textContent: label });
      const row = document.createElement('div');
      row.className = 'dye-swatch-row';
      row.append(...buttons);
      element.append(heading, row);
      return element;
    }

    function swatch(dyeId, hex, label) {
      const button = document.createElement('button');
      button.className = 'dye-swatch' + ((picks[active.key] || null) === dyeId ? ' selected' : '');
      button.style.background = hex;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.onclick = () => {
        if (dyeId) picks[active.key] = dyeId;
        else delete picks[active.key];
        renderSwatches();
        renderPreview();
      };
      return button;
    }

    function renderSwatches() {
      const own = defaultFor(itemKey, active.key);
      const ownLabel = window.DyeSystem.getById(own.id)?.label || active.label;
      const sections = [section('Default — ' + ownLabel, [swatch(null, own.hex, ownLabel + ' (default)')])];
      for (const group of active.groups) {
        for (const family of window.DyeSystem.ownedByHue(null, group)) {
          sections.push(section(family.label, family.dyes.filter(dye => dye.id !== own.id).map(dye => swatch(dye.id, dye.hex, dye.label))));
        }
      }
      groupsEl.replaceChildren(...sections);
    }

    titleEl.textContent = 'Dye — ' + def.label;
    renderTabs();
    renderSwatches();
    previewEl.textContent = 'Rendering…';
    renderPreview();
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    find('dyePanelCancel').onclick = close;
    find('dyePanelClose').onclick = close;
    find('dyePanelApply').onclick = () => {
      if (!apply(itemKey, picks)) return;
      deps.showToast('Dyed ' + def.label + '!', true);
      close();
    };
    return true;
  }

  const api = { init, canDye, channelsFor, options, apply, open };
  window.ToolDyes = api;
})();
