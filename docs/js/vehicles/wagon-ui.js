// Menus for owned wagons: the carpenter's order row and the Farm tab's Wagons section. State and rules live in
// js/vehicles/wagon-garage.js; these only draw it.
(() => {
  'use strict';
  let deps = null;
  let openId = null; // The wagon whose finishes are unfolded, kept across redraws.

  const garage = () => window.WagonGarage;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function report(result, redraw) {
    if (result.message) deps.showToast(result.message, result.ok);
    redraw();
  }

  // ── Carpenter ────────────────────────────────────────────────────
  function renderShop(list, redraw) {
    const header = el('div', 'shop-section-label', '🛞 Wagons');
    const rows = garage().ingredients();
    const owned = garage().list().length, max = window.VehicleDefs.wagon.maxOwned;
    const row = el('div', 'shop-row');
    const info = el('div', 'sh-info');
    info.append(
      el('div', 'sh-name', 'Farm Wagon'),
      el('div', 'sh-desc', `Seats four behind one large animal. Call it by holding the mount button. Owned: ${owned}/${max}`),
      el('div', 'sh-price', rows.map(cost => `${cost.amount} ${cost.label} (have ${cost.have})`).join(' + ')),
    );
    const button = el('button', 'shop-buy-btn', owned >= max ? 'Full' : 'Order');
    button.type = 'button';
    button.disabled = owned >= max || rows.some(cost => cost.have < cost.amount);
    button.addEventListener('click', () => report(garage().buy(), redraw));
    row.append(el('div', 'sh-icon', '🛞'), info, button);
    list.append(header, row);
  }

  // ── Farm tab ─────────────────────────────────────────────────────
  function select(label, options, value, onPick) {
    const wrap = el('label', 'farm-note');
    wrap.style.cssText = 'display:inline-flex;gap:6px;align-items:center;max-width:100%';
    const input = el('select', 'settings-small-btn');
    input.style.maxWidth = '190px';
    input.setAttribute('aria-label', label);
    for (const option of options) {
      if (option.group) {
        const group = el('optgroup');
        group.label = option.group;
        for (const entry of option.options) group.append(new Option(entry.label, entry.value));
        input.append(group);
      } else input.append(new Option(option.label, option.value));
    }
    input.value = value || '';
    input.addEventListener('change', () => onPick(input.value));
    wrap.append(label, input);
    return wrap;
  }

  function dyeOptions(current) {
    const owned = window.DyeSystem?.getCatalog?.().filter(dye => window.DyeSystem.owns(dye.id)) || [];
    const groups = [['Varnishes', 'varnish'], ['Paints (dyes)', 'cloth']].map(([title, group]) => ({
      group: title,
      options: owned.filter(dye => (dye.group || 'cloth') === group).map(dye => ({ value: dye.id, label: dye.label })),
    })).filter(group => group.options.length);
    // A shade another player applied stays listed, so the control shows what is really on the wagon.
    if (current && !owned.some(dye => dye.id === current)) groups.push({ group: 'On this wagon', options: [{ value: current, label: garage().dye(current)?.label || current }] });
    return groups;
  }

  function patternOptions(current) {
    const entries = (window.PatternLibrary?.listAvailable?.() || []).map(entry => ({ value: entry.id, label: entry.label }));
    if (current && !entries.some(entry => entry.value === current)) entries.push({ value: current, label: 'Current pattern' });
    return [{ value: '', label: 'None' }, ...entries];
  }

  // A pattern and the ink to paint it in.
  function decalControls(wagon, field, key, label, redraw) {
    const current = wagon[field]?.[key];
    const line = el('div');
    line.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px 12px;margin:2px 0';
    line.append(select(label, patternOptions(current?.patternId), current?.patternId, patternId =>
      report(garage().setDecal(wagon.id, field, key, patternId ? { patternId, dyeId: current?.dyeId } : null), redraw)));
    if (current) line.append(select('Ink', [{ value: '', label: 'Dark ink' }, ...dyeOptions(current.dyeId)], current.dyeId, dyeId => {
      wagon[field][key].dyeId = dyeId || null; // setDecal keeps a previous ink when none is given, so clear it first.
      report(garage().setDecal(wagon.id, field, key, { patternId: current.patternId, dyeId }), redraw);
    }));
    return line;
  }

  function animalSelect(wagon, redraw) {
    const taken = new Map(garage().list().filter(other => other.id !== wagon.id && other.livestockId).map(other => [other.livestockId, other.name]));
    const options = [{ value: '', label: 'No animal' }, ...garage().candidates().map(animal => ({
      value: animal.id,
      label: `${animal.name} (${window.VehicleDefs.drafts[animal.kind].label})${taken.has(animal.id) ? ` · from ${taken.get(animal.id)}` : ''}`,
    }))];
    return select('Animal', options, garage().animalFor(wagon)?.id, id => report(garage().assign(wagon.id, id), redraw));
  }

  function renderWagon(wagon, redraw) {
    const card = el('div');
    card.style.cssText = 'border-top:1px solid var(--border,#4b443a);padding:8px 0';
    const head = el('div', 'farm-toolbar');
    const name = el('input', 'farm-row-name');
    name.value = wagon.name;
    name.maxLength = 24;
    name.setAttribute('aria-label', 'Wagon name');
    name.addEventListener('change', () => report(garage().rename(wagon.id, name.value), redraw));
    const toggle = el('button', 'settings-small-btn', openId === wagon.id ? 'Paintwork ▴' : 'Paintwork ▾');
    toggle.type = 'button';
    toggle.addEventListener('click', () => { openId = openId === wagon.id ? null : wagon.id; redraw(); });
    head.append(name, animalSelect(wagon, redraw), toggle);
    card.append(head);
    if (openId !== wagon.id) return card;
    for (const part of garage().PARTS) {
      card.append(el('div', 'settings-section-title', part.label));
      const stain = wagon.finish?.[part.id];
      card.append(select('Wood', [{ value: '', label: 'Bare timber' }, ...dyeOptions(stain)], stain, dyeId =>
        report(garage().setFinish(wagon.id, part.id, dyeId), redraw)));
      card.append(decalControls(wagon, 'paint', part.id, 'Painted pattern', redraw));
    }
    card.append(el('div', 'settings-section-title', 'Overpass patterns (outer chassis sides)'));
    for (const side of garage().SIDES) card.append(decalControls(wagon, 'overpass', side.id, side.label, redraw));
    return card;
  }

  function renderFarm() {
    const host = document.getElementById('farmWagonList');
    if (!host || !garage()) return;
    const wagons = garage().list();
    host.replaceChildren(...wagons.map(wagon => renderWagon(wagon, renderFarm)));
    if (!wagons.length) host.append(el('div', 'farm-note', 'No wagons yet. The carpenter builds them.'));
  }

  function init(injected) {
    deps = injected;
    window.RepoPatternLibrary?.load?.().catch(error => console.warn('[WagonUI] pattern library unavailable', error));
  }

  window.WagonUI = { init, renderShop, renderFarm };
})();
