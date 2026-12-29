// Breeding setup for large herds (window.FarmBreedingPicker), built on
// FocusPicker: both parent slots stay pinned while a searchable, filterable,
// sortable candidate list scrolls under them. Setting a pair keeps the picker
// open so several pairs can be set up in one visit.
//
// init(deps): candidates() -> [{ key, ref, entry, name, species, value, paired, stable }],
// setPair(refA, refB), picks() -> Map(key -> ref) shared with the roster
// checkboxes, onClose().
(() => {
  'use strict';

  const KEY = 'farm-breeding';
  const SIZE_ORDER = { large: 0, medium: 1, small: 2 };
  let deps = null;
  let species = ''; // '' = all species
  let search = '';
  let sort = 'value';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function traitsOf(candidate) {
    return window.CreatureGenetics?.genotypeTraits?.(candidate.entry.kind, candidate.entry.genotype) || null;
  }

  // One compact line: size class, colors and visible/carried patterns.
  function traitLine(candidate) {
    const line = el('span', 'breeding-traits');
    const traits = traitsOf(candidate);
    if (!traits) return line;
    line.appendChild(el('b', '', traits.size.label));
    for (const color of traits.colors) {
      const chip = el('span', 'breeding-color', color.colorName);
      const swatch = el('i');
      if (/^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$|^hsla?\([\d\s.,%deg]+\)$/i.test(String(color.color))) swatch.style.background = color.color;
      chip.prepend(swatch);
      line.appendChild(chip);
    }
    for (const pattern of traits.patterns) {
      line.appendChild(el('span', 'breeding-pattern', `${pattern.carrier ? 'carries ' : ''}${pattern.label} (${pattern.colorName})`));
    }
    return line;
  }

  function portrait(candidate) {
    const icon = el('span', 'farm-row-icon', '🐾');
    window.InventoryStacks?.applyHeadIcon?.(icon, candidate.entry.kind, candidate.entry.genotype);
    return icon;
  }

  function speciesLabel(kind) {
    return window.CREATURE_DB?.[kind]?.label || window.CreatureGenetics?.defaultLivestockName?.(kind) || String(kind).replace(/[-_]/g, ' ');
  }

  function toggle(candidate) {
    const picks = deps.picks();
    if (picks.has(candidate.key)) picks.delete(candidate.key);
    else {
      if (picks.size >= 2) picks.delete([...picks.keys()].pop()); // Keep the first parent; swap the second.
      picks.set(candidate.key, candidate.ref);
    }
    render(`breedingCandidate_${candidate.key}`);
  }

  function renderSlots(region, chosen) {
    const slots = el('div', 'breeding-slots');
    for (let index = 0; index < 2; index++) {
      const candidate = chosen[index];
      const slot = el(candidate ? 'button' : 'div', 'breeding-slot' + (candidate ? ' filled' : ''));
      if (candidate) {
        slot.type = 'button';
        slot.id = `breedingSlot_${index}`;
        slot.title = 'Remove from the pair';
        const text = el('span', 'breeding-text');
        text.append(el('span', 'breeding-name', `${candidate.name} ✕`), traitLine(candidate));
        slot.append(portrait(candidate), text);
        slot.addEventListener('click', () => toggle(candidate));
      } else slot.textContent = `Parent ${index + 1}: choose below`;
      slots.appendChild(slot);
    }
    region.appendChild(slots);
  }

  // Once a parent is chosen only its species can be listed.
  function fits(candidate, candidates) {
    const first = candidates.find(c => deps.picks().has(c.key));
    return first ? window.FarmAnimals.sameSpecies(first.entry.kind, candidate.entry.kind)
      : !species || window.FarmAnimals.sameSpecies(species, candidate.entry.kind);
  }

  function renderList(list, candidates) {
    list.textContent = '';
    const picks = deps.picks();
    const needle = search.trim().toLowerCase();
    const shown = candidates.filter(candidate => !candidate.paired
      && fits(candidate, candidates)
      && (!needle || [candidate.name, speciesLabel(candidate.entry.kind), traitLine(candidate).textContent].join(' ').toLowerCase().includes(needle)));
    const sizeRank = candidate => SIZE_ORDER[traitsOf(candidate)?.size.sizeClass] ?? 3;
    shown.sort((a, b) => (sort === 'value' ? b.value - a.value : sort === 'size' ? sizeRank(a) - sizeRank(b) : 0)
      || a.name.localeCompare(b.name));
    const first = shown.find(candidate => picks.has(candidate.key)) || shown[0];
    for (const candidate of shown) {
      const picked = picks.has(candidate.key);
      const button = el('button', 'breeding-candidate' + (picked ? ' picked' : ''));
      button.type = 'button';
      button.id = `breedingCandidate_${candidate.key}`;
      button.setAttribute('aria-pressed', String(picked));
      if (candidate === first) button.setAttribute('data-picker-current', ''); // Picking is reversible, so focus starts in the list.
      const text = el('span', 'breeding-text');
      text.append(el('span', 'breeding-name', `${picked ? '✓ ' : ''}${candidate.name}`),
        el('span', 'breeding-meta', `${speciesLabel(candidate.entry.kind)} · ${candidate.value}g${candidate.stable ? ' · your Stable' : ''}`),
        traitLine(candidate));
      button.append(portrait(candidate), text);
      button.addEventListener('click', () => toggle(candidate));
      list.appendChild(button);
    }
    if (!shown.length) list.appendChild(el('div', 'farm-note', 'No unpaired animals match.'));
  }

  function select(id, label, options, value, onChange) {
    const node = el('select', 'settings-select');
    node.id = id;
    node.setAttribute('aria-label', label);
    for (const [key, text] of options) node.add(new Option(text, key));
    node.value = value;
    node.addEventListener('change', () => { onChange(node.value); render(id); });
    return node;
  }

  function render(focusId) {
    const candidates = deps.candidates();
    const picks = deps.picks();
    for (const [key] of picks) if (!candidates.some(c => c.key === key && !c.paired)) picks.delete(key);
    const chosen = [...picks.keys()].map(key => candidates.find(c => c.key === key));
    const kinds = [...new Set(candidates.filter(c => !c.paired).map(c => c.entry.kind))].sort();
    if (species && !kinds.includes(species)) species = '';
    const free = candidates.filter(c => !c.paired).length;
    window.FocusPicker.open({
      key: KEY,
      owner: document.getElementById('farmLivestockList'),
      title: 'Set Up Breeding',
      subtitle: `${free} unpaired · ${(candidates.length - free)} already breeding`,
      returnFocusId: 'farmPairBtn',
      onClose: () => deps.onClose?.(),
      context: region => {
        renderSlots(region, chosen);
        const filters = el('div', 'breeding-filters');
        const input = el('input', 'breeding-search');
        input.type = 'search';
        input.id = 'breedingSearch';
        input.placeholder = 'Search name, color, pattern…';
        input.value = search;
        input.addEventListener('input', () => { // Only the list redraws, so typing keeps focus.
          search = input.value;
          const list = document.getElementById('breedingCandidateList');
          if (list) renderList(list, deps.candidates());
        });
        const locked = chosen[0]?.entry.kind;
        const speciesSelect = select('breedingSpecies', 'Species',
          locked ? [[locked, speciesLabel(locked)]] : [['', 'All species'], ...kinds.map(kind => [kind, speciesLabel(kind)])],
          locked || species, value => { species = value; });
        speciesSelect.disabled = !!locked;
        filters.append(input, speciesSelect,
          select('breedingSort', 'Sort by', [['value', 'Highest value'], ['size', 'Largest first'], ['name', 'Name']], sort, value => { sort = value; }));
        region.appendChild(filters);
      },
      body: region => {
        const list = el('div', 'breeding-list');
        list.id = 'breedingCandidateList';
        renderList(list, candidates);
        region.appendChild(list);
      },
      footer: region => {
        const [a, b] = chosen;
        region.appendChild(el('span', 'farm-note', a && b
          ? `Offspring will be a ${speciesLabel(a.entry.kind)}.`
          : a ? `Pick another ${speciesLabel(a.entry.kind)}.` : 'Pick two parents.'));
        const confirm = el('button', 'settings-small-btn', 'Set Breeding Pair');
        confirm.type = 'button';
        confirm.id = 'breedingConfirm';
        confirm.disabled = !(a && b);
        confirm.addEventListener('click', () => {
          deps.setPair(a.ref, b.ref);
          picks.clear();
          render();
          document.querySelector('#breedingCandidateList button')?.focus?.({ preventScroll: true }); // Ready for the next pair.
        });
        region.appendChild(confirm);
      },
    });
    if (focusId) document.getElementById(focusId)?.focus?.({ preventScroll: true });
  }

  window.FarmBreedingPicker = {
    init(dependencies) { deps = dependencies; },
    open() {
      if (!deps || !window.FocusPicker) return false;
      const picks = deps.picks();
      species = '';
      search = '';
      render();
      return true;
    },
    refresh() { if (deps && window.FocusPicker?.isOpen(KEY)) render(); },
  };
})();
