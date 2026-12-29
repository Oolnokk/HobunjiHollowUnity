// Menus for owned wagons: the carpenter's order row and the Farm tab's Wagons section. State and rules live in
// js/vehicles/wagon-garage.js; these only draw it.
(() => {
  'use strict';
  let deps = null;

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
    if (!owned) return;
    const paintRow = el('div', 'shop-row');
    const paintInfo = el('div', 'sh-info');
    paintInfo.append(el('div', 'sh-name', 'Wagon Workshop'), el('div', 'sh-desc', 'Varnish, paint and patterns, and pick who pulls.'));
    const enter = el('button', 'shop-buy-btn', 'Enter');
    enter.type = 'button';
    enter.addEventListener('click', () => window.WagonWorkshop?.open(garage().list()[0]?.id));
    paintRow.append(el('div', 'sh-icon', '🔧'), paintInfo, enter);
    list.append(paintRow);
  }

  // ── Farm tab ─────────────────────────────────────────────────────
  function select(label, options, value, onPick) {
    const wrap = el('label', 'farm-note');
    wrap.style.cssText = 'display:inline-flex;gap:6px;align-items:center;max-width:100%';
    const input = el('select', 'settings-small-btn');
    input.style.maxWidth = '190px';
    input.setAttribute('aria-label', label);
    for (const option of options) input.append(new Option(option.label, option.value));
    input.value = value || '';
    input.addEventListener('change', () => onPick(input.value));
    wrap.append(label, input);
    return wrap;
  }

  function animalSelect(wagon, redraw) {
    const taken = new Map(garage().list().filter(other => other.id !== wagon.id && other.livestockId).map(other => [other.livestockId, other.name]));
    const options = [{ value: '', label: 'No animal' }, ...garage().candidates().map(animal => ({
      value: animal.id,
      label: `${animal.name} (${garage().draftOf(animal).label})${taken.has(animal.id) ? ` · from ${taken.get(animal.id)}` : ''}`,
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
    const workshop = el('button', 'settings-small-btn', '🔧 Workshop');
    workshop.type = 'button';
    workshop.addEventListener('click', () => window.WagonWorkshop?.open(wagon.id, { returnPanel: 'farm' }));
    head.append(name, animalSelect(wagon, redraw), workshop);
    card.append(head);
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
