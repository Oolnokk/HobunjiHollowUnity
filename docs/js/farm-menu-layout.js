(() => {
  'use strict';
  if (window.FarmMenuLayout) return;

  // Farm-tab presentation layer. FarmPanel/LivestockNursery still own all
  // state and behavior; this module only rearranges their existing DOM into a
  // flatter full-height workspace and preserves Nursery controller continuity.
  const STYLE_ID = 'farmMenuLayoutStyles';
  const WORKSPACE_ID = 'farmMenuWorkspace';
  const BREEDING_ACTIONS_ID = 'farmBreedingPrimaryActions';
  const ACTIVE_BREEDING_ID = 'farmActiveBreedingGroup';
  const WORLD_HEADING_ID = 'farmWorldLivestockHeading';
  const STABLE_HEADING_ID = 'farmStableBreedingHeading';
  const WORLD_IDENTITY_SENTINEL_ID = 'farmWorldLivestockIdentitySentinel';
  const NURSERY_SCROLL_CLASS = 'farm-nursery-scroll';
  const NURSERY_WORKSPACE_CLASS = 'farm-nursery-workspace-open'; // On #mpFarm while the Nursery sub-tab is selected (replaces descendant :has()).
  const SPECIES_SELECT_ID = 'farmRosterSpeciesFilter'; // The same filter applies to farm livestock and personal-Stable breeding candidates.
  const FILTER_EMPTY_ID = 'farmFilteredAnimalsEmpty'; // Explains an empty species result without altering underlying animal data.
  let selectedSpecies = ''; // Persists the selected filter across FarmPanel's fresh row render cycles.
  const LEGACY_GROUP_IDS = ['farmWorldLivestockGroup', 'farmStableBreedingGroup'];

  let installed = false; // Used to keep observers/listeners idempotent.
  let observer = null; // Watches FarmPanel/Nursery partial rerenders inside the Farm pane.
  let applyQueued = false; // Coalesces mutation bursts into one layout pass.
  let applying = false; // Prevents synchronous reentry while nodes are being moved.
  let lastControllerInputAt = -Infinity; // Used only after an actual controller button/stick input, not merely a connected pad.
  let nurseryFocusIndex = null; // Used to restore the corresponding baby button after selected-state rerender.
  let nurseryScrollTop = 0; // Used to preserve the Nursery's own compact-list scroll position.
  let nurseryFocusArmed = false; // True only while controller interaction owns a Nursery baby row.
  let nurseryRestoreQueued = false; // Prevents duplicate rAF focus restorations per mutation burst.

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #mpFarm {
        overflow: hidden;
      }
      #mpFarm .farm-pane {
        width: 100%;
        max-width: none;
        height: 100%;
        min-height: 0;
        box-sizing: border-box;
        gap: 10px;
      }
      #mpFarm .farm-header {
        flex: 0 0 auto;
      }
      #${WORKSPACE_ID} {
        width: 100%;
        flex: 1 1 auto;
        min-height: 0;
        height: 0;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
        overflow-x: hidden;
        overscroll-behavior: contain;
        scrollbar-gutter: stable;
        gap: 8px;
        align-items: stretch;
        box-sizing: border-box;
      }
      #${WORKSPACE_ID} > .farm-section {
        flex: 0 0 auto;
        min-width: 0;
        box-sizing: border-box;
        padding: 11px 2px 13px;
        border: 0;
        border-top: 1px solid color-mix(in srgb, var(--border, #4b443a) 78%, transparent);
        border-radius: 0;
        background: transparent;
      }
      #${WORKSPACE_ID} > .farm-section:first-child {
        border-top: 0;
        padding-top: 2px;
      }
      #${WORKSPACE_ID} > .farm-menu-page > .farm-section {
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        border: 0;
        background: transparent;
        padding: 8px 0;
      }
      #${WORKSPACE_ID} > .farm-menu-page > .farm-section > .settings-section-title,
      #${WORKSPACE_ID} > .farm-section > .settings-section-title {
        display: flex;
        align-items: center;
        gap: 9px;
        margin: 0 0 7px;
        color: var(--text, #eee);
        font-size: 14px;
        line-height: 1.1;
        font-weight: 800;
        letter-spacing: .025em;
      }
      #${WORKSPACE_ID} > .farm-menu-page > .farm-section > .settings-section-title::after,
      #${WORKSPACE_ID} > .farm-section > .settings-section-title::after {
        content: '';
        flex: 1 1 auto;
        height: 1px;
        background: linear-gradient(90deg, color-mix(in srgb, var(--border-bright, #777) 92%, transparent), transparent);
      }
      #${WORKSPACE_ID} > .farm-section[data-farm-menu-kind="livestock"] {
        padding-bottom: 18px;
        background: linear-gradient(90deg, color-mix(in srgb, var(--accent, #d9ad65) 4%, transparent), transparent 58%);
      }
      #${BREEDING_ACTIONS_ID} {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(135px, .7fr);
        gap: 7px;
        align-items: stretch;
        margin: 5px 0 7px;
        padding: 7px 0;
        border-top: 1px solid color-mix(in srgb, var(--accent, #d9ad65) 45%, var(--border, #4b443a));
        border-bottom: 1px solid color-mix(in srgb, var(--accent, #d9ad65) 45%, var(--border, #4b443a));
        background: linear-gradient(90deg, color-mix(in srgb, var(--accent, #d9ad65) 8%, transparent), transparent 72%);
      }
      #${SPECIES_SELECT_ID} { width: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; }
      #farmLivestockList .farm-row[hidden], #farmLivestockList .farm-animal-divider[hidden] { display: none !important; }
      #farmLivestockList .farm-row.livestock-trait-row {
        min-width: 0; container-type: inline-size; gap: 5px; align-items: center;
      }
      #farmLivestockList .farm-row-name {
        flex: 1 1 110px; min-width: 0; max-width: 100%; box-sizing: border-box;
        font-size: clamp(10px, 2.4cqw, 13px);
      }
      #farmLivestockList .farm-row-name:not(input) { white-space: normal; overflow-wrap: anywhere; }
      #farmLivestockList .farm-row-value { min-width: 0; max-width: 100%; overflow-wrap: anywhere; font-size: clamp(10px, 2.2cqw, 12px); }
      #farmLivestockList .farm-animal-thumb {
        flex: 0 0 40px; width: 40px; height: 40px; display: grid; place-items: center;
        overflow: hidden; border-radius: 7px; border: 1px solid var(--border, #4b443a);
        background: rgba(0,0,0,.16); box-sizing: border-box;
      }
      #farmLivestockList .farm-animal-thumb .farm-row-icon { display: block; width: 100%; height: 100%; font-size: 20px; line-height: 38px; text-align: center; }
      #farmPairBtn {
        min-height: 34px;
        font-weight: 800;
        border-color: var(--accent, #d9ad65);
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, #d9ad65) 32%, transparent);
      }
      #${ACTIVE_BREEDING_ID} {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 8px 0 4px;
        padding: 8px 0 4px;
        border: 0;
        border-top: 1px solid color-mix(in srgb, var(--border, #4b443a) 72%, transparent);
        background: transparent;
      }
      #${ACTIVE_BREEDING_ID}[hidden] { display: none !important; }
      #${ACTIVE_BREEDING_ID} > .farm-animal-divider {
        border-top: 0;
        padding-top: 0;
      }
      .farm-animal-divider {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 10px 0 5px;
        padding-top: 8px;
        border-top: 1px solid color-mix(in srgb, var(--border, #4b443a) 72%, transparent);
        font-size: 13px;
        line-height: 1.1;
        font-weight: 800;
      }
      .farm-animal-divider::after {
        content: '';
        flex: 1 1 auto;
        height: 1px;
        background: linear-gradient(90deg, color-mix(in srgb, var(--border-bright, #777) 88%, transparent), transparent);
      }
      .farm-animal-divider small {
        flex: 0 0 auto;
        color: var(--muted, #999);
        font-size: 10px;
        font-weight: 500;
      }
      #${STABLE_HEADING_ID} {
        flex-wrap: wrap;
        gap: 4px 12px;
        color: var(--accent, #d9ad65);
        margin: 22px 0 6px;
        padding: 10px 12px;
        border-top: 5px solid var(--accent, #d9ad65);
        background: color-mix(in srgb, var(--accent, #d9ad65) 17%, transparent);
        font-size: 23px;
      }
      #${STABLE_HEADING_ID}::after { display: none; }
      #${STABLE_HEADING_ID} small {
        flex: 0 1 auto;
        color: var(--text, #eee);
        font-size: 12px;
      }
      #farmLivestockList {
        max-height: none !important;
        overflow: visible !important;
        min-height: 0;
        gap: 4px;
        padding-bottom: 6px;
      }
      #farmLivestockList > #livestockNurserySection {
        order: -10;
        margin: 2px 0 3px !important;
        padding: 4px 0 5px !important;
        border: 0 !important;
        border-top: 1px solid color-mix(in srgb, var(--border, #4b443a) 72%, transparent) !important;
        border-radius: 0 !important;
        background: transparent !important;
      }
      #livestockNurserySection > div:first-child {
        min-height: 0;
        gap: 6px !important;
        margin-bottom: 2px !important;
      }
      #livestockNurserySection > div:first-child > strong {
        font-size: 12px !important;
        line-height: 1.05;
      }
      #livestockNurserySection > div:first-child > span {
        font-size: 9px !important;
        line-height: 1.05;
      }
      #livestockNurserySection > div:nth-child(2) {
        margin-bottom: 3px !important;
        font-size: 8px !important;
        line-height: 1.05 !important;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #livestockNurserySection .${NURSERY_SCROLL_CLASS},
      #livestockNurserySection > div:nth-child(3) {
        max-height: none !important;
        min-height: 0 !important;
        overflow-y: visible !important;
        overflow-x: visible !important;
        overscroll-behavior: contain;
        scrollbar-gutter: auto;
        scrollbar-width: none;
        touch-action: pan-y;
        gap: 2px !important;
        padding-right: 3px !important;
      }
      #livestockNurserySection .${NURSERY_SCROLL_CLASS} > button,
      #livestockNurserySection > div:nth-child(3) > button {
        flex: 0 0 auto !important;
        min-height: 0 !important;
        padding: 2px 4px !important;
        border-radius: 4px !important;
      }
      #livestockNurserySection .${NURSERY_SCROLL_CLASS} > button > div:first-child,
      #livestockNurserySection > div:nth-child(3) > button > div:first-child {
        gap: 4px !important;
        font-size: 10px !important;
        line-height: 1.05 !important;
      }
      #livestockNurserySection .${NURSERY_SCROLL_CLASS} > button > div:last-child,
      #livestockNurserySection > div:nth-child(3) > button > div:last-child {
        margin-top: 1px !important;
        font-size: 8px !important;
        line-height: 1.05 !important;
      }
      #livestockNurserySection > div:last-child:not(.${NURSERY_SCROLL_CLASS}) {
        gap: 4px !important;
        margin-top: 3px !important;
        padding-top: 3px !important;
      }
      #livestockNurserySection > div:last-child:not(.${NURSERY_SCROLL_CLASS}) > .settings-small-btn {
        padding: 2px 6px !important;
        font-size: 9px !important;
      }
      #farmLivestockList > .farm-note[data-farm-menu-empty="world"] {
        margin: 5px 0;
      }
      /* The Nursery's existing local sub-tab gets the whole Farm workspace.
         CSS follows navigator state, so Back/pointer input restore the overview.
         The state arrives as a class on #mpFarm (syncNurseryWorkspaceClass), not
         as a descendant :has() test for the selected Nursery, which made Chrome
         restyle ~4,500 elements on unrelated DOM text writes anywhere in the page
         (113 ms each in a player trace). See performance-investigation-log.md.
         Sibling sub-tab pages (Adult Livestock) are never hidden here: the navigator
         already hides unselected pages, and the class trails the selection by one
         observer pass, so hiding them made "Adult Livestock" count as absent when it was
         chosen from the Nursery. Paging then silently stopped and every later roster
         rebuild (Manage, breeding-pair picks) restored the Nursery. */
      #mpFarm.${NURSERY_WORKSPACE_CLASS} .farm-pane > .farm-header,
      #mpFarm.${NURSERY_WORKSPACE_CLASS} #farmSectionLivestock > :not(#farmLivestockList),
      #mpFarm.${NURSERY_WORKSPACE_CLASS} #farmLivestockList > :not([data-ctrl-subtab]) {
        display: none !important;
      }
      #${WORKSPACE_ID} > .farm-section.ctrl-nav-subtab-selected {
        width: 100%;
        flex: 1 0 auto;
        min-height: 100%;
      }
      #mpFarm.${NURSERY_WORKSPACE_CLASS} #farmSectionLivestock {
        display: flex;
        flex-direction: column;
        padding-top: 0;
      }
      #mpFarm.${NURSERY_WORKSPACE_CLASS} #farmLivestockList {
        flex: 1 0 auto;
      }
      #farmLivestockList > #livestockNurserySection.ctrl-nav-subtab-selected {
        flex: 1 0 auto;
        width: 100%;
        margin: 0 !important;
        border: 0 !important;
      }
      @media (max-width: 900px) {
        #mpFarm { overflow-y: auto; overflow-x: hidden; }
        #mpFarm .farm-pane { height: auto; min-height: 100%; }
        #${WORKSPACE_ID} {
          flex: 0 0 auto;
          height: auto;
          min-height: 0;
          gap: 8px;
        }
        #${BREEDING_ACTIONS_ID} { grid-template-columns: minmax(0, 1fr); }
      }
    `;
    document.head.appendChild(style);
  }

  function sectionTitle(section) {
    return section?.querySelector?.(':scope > .settings-section-title') || section?.querySelector?.('.settings-section-title') || null;
  }

  function classifySection(section) {
    if (section.classList?.contains('farm-menu-page')) return section.getAttribute('aria-label').toLowerCase();
    if (section.querySelector('#farmLivestockList')) return 'livestock';
    if (section.querySelector('#farmGlanceCanvas')) return 'layout';
    if (section.querySelector('#farmBuildingsList')) return 'buildings';
    if (section.querySelector('#farmProcessorsGrid')) return 'processors';
    if (section.querySelector('#farmDewList')) return 'dew';
    if (section.querySelector('#farmFurnitureList')) return 'furniture';
    const title = String(sectionTitle(section)?.textContent || '').trim().toLowerCase();
    return title ? title.replace(/[^a-z0-9]+/g, '-') : 'other';
  }

  function ensureWorkspace() {
    const pane = document.querySelector('#mpFarm .farm-pane');
    if (!pane) return null;
    let workspace = document.getElementById(WORKSPACE_ID);
    if (!workspace) {
      workspace = document.createElement('div'); // Full-width host for the Farm section pages below the header.
      workspace.id = WORKSPACE_ID;
      const header = pane.querySelector(':scope > .farm-header');
      if (header?.nextSibling) pane.insertBefore(workspace, header.nextSibling);
      else pane.appendChild(workspace);
    }

    const directSections = [...pane.children].filter(child => child.classList?.contains('farm-section')); // Fresh core sections start as direct Farm-pane children.
    for (const section of directSections) {
      const kind = classifySection(section); // Used to preserve the real section nodes/listeners while changing only their presentation hierarchy.
      section.dataset.farmMenuKind = kind;
      workspace.appendChild(section);
    }
    return workspace;
  }

  function ensureBreedingActions(livestockSection) {
    if (!livestockSection) return;
    const title = sectionTitle(livestockSection);
    if (title && title.textContent.trim() === 'Livestock') title.textContent = 'Animals & Breeding';

    let bar = document.getElementById(BREEDING_ACTIONS_ID);
    if (!bar) {
      bar = document.createElement('div'); // Used to keep the breeding action prominent without another nested card.
      bar.id = BREEDING_ACTIONS_ID;
      if (title?.nextSibling) livestockSection.insertBefore(bar, title.nextSibling);
      else livestockSection.prepend(bar);
    }
    const pairButton = document.getElementById('farmPairBtn'); // Existing FarmPanel button; moved rather than cloned so its live handler/state remain authoritative.
    const addButton = document.getElementById('farmAddLivestockBtn'); // Existing add-livestock control shares the same flat action strip.
    const oldParents = new Set([pairButton?.parentElement, addButton?.parentElement].filter(Boolean)); // Used to remove the obsolete empty toolbar wrapper after its controls move.
    if (pairButton && pairButton.parentElement !== bar) bar.appendChild(pairButton);
    if (addButton && addButton.parentElement !== bar) bar.appendChild(addButton);
    ensureSpeciesFilter(bar);
    for (const parent of oldParents) {
      if (parent !== bar && parent.classList?.contains('farm-toolbar') && !parent.children.length) parent.remove();
    }
  }

  function ensureSpeciesFilter(bar) {
    if (!bar) return;
    let select = document.getElementById(SPECIES_SELECT_ID); // Reuses the same select node and controller focus across rerenders.
    if (!select) {
      select = document.createElement('select');
      select.id = SPECIES_SELECT_ID;
      select.className = 'settings-select';
      select.setAttribute('aria-label', 'Filter farm and Stable animals by species');
      select.title = 'Filter both livestock and Stable breeding candidates by species';
      select.addEventListener('change', () => {
        selectedSpecies = select.value;
        scheduleApply();
      });
    }
    if (select.parentElement !== bar) bar.appendChild(select);
  }

  function sortAnimalRows(a, b) {
    const kindCompare = String(a.dataset.farmSpecies || '').localeCompare(String(b.dataset.farmSpecies || ''));
    if (kindCompare) return kindCompare;
    const name = row => row.querySelector('.farm-row-name')?.value || row.querySelector('.farm-row-name')?.textContent || ''; // Same species share a readable alphabetical ordering.
    return String(name(a)).localeCompare(String(name(b)));
  }

  function refreshSpeciesFilter(rows) {
    const select = document.getElementById(SPECIES_SELECT_ID);
    if (!select) return;
    const species = [...new Set(rows.map(row => String(row.dataset.farmSpecies || '')).filter(Boolean))].sort(); // Both rosters contribute to one set of species choices.
    if (selectedSpecies && !species.includes(selectedSpecies)) selectedSpecies = '';
    const signature = species.join('|'); // Avoid rewriting options on every Nursery mutation/observer pass.
    if (select.dataset.speciesSignature !== signature) {
      select.replaceChildren();
      select.add(new Option('All species', ''));
      for (const kind of species) {
        const label = window.CREATURE_DB?.[kind]?.label || window.CreatureGenetics?.defaultLivestockName?.(kind) || kind.replace(/[-_]/g, ' ');
        select.add(new Option(label, kind));
      }
      select.dataset.speciesSignature = signature;
    }
    if (select.value !== selectedSpecies) select.value = selectedSpecies;
  }

  function makeDivider(id, titleText, detailText = '') {
    const heading = document.createElement('div'); // Used as a flat section divider; unlike the previous implementation it never wraps roster rows.
    heading.id = id;
    heading.className = 'farm-animal-divider';
    const title = document.createElement('span');
    title.textContent = titleText;
    heading.appendChild(title);
    if (detailText) {
      const detail = document.createElement('small');
      detail.textContent = detailText;
      heading.appendChild(detail);
    }
    return heading;
  }

  function ensureActiveBreedingGroup(livestockSection) {
    if (!livestockSection) return;
    const note = document.getElementById('farmBreedingPairsNote');
    const list = document.getElementById('farmBreedingPairsList');
    if (!note || !list) return;
    let group = document.getElementById(ACTIVE_BREEDING_ID);
    if (!group) {
      group = document.createElement('div'); // Kept only as a semantic pair block; CSS deliberately renders it flat.
      group.id = ACTIVE_BREEDING_ID;
      group.appendChild(makeDivider('farmActiveBreedingHeading', 'Active breeding'));
      const roster = document.getElementById('farmLivestockList');
      if (roster) livestockSection.insertBefore(group, roster);
      else livestockSection.appendChild(group);
    }
    if (note.parentElement !== group) group.appendChild(note);
    if (list.parentElement !== group) group.appendChild(list);
    group.hidden = !String(note.textContent || '').trim() && !list.querySelector('.farm-row');
  }

  function flattenLegacyRosterGroups(container) {
    for (const id of LEGACY_GROUP_IDS) {
      const group = document.getElementById(id);
      if (!group || !container.contains(group)) continue;
      const rows = [...group.querySelectorAll('.farm-row.livestock-trait-row')]; // Used to recover rows from the previous nested-group presentation during hot reloads.
      const notes = [...group.querySelectorAll('.farm-note[data-farm-menu-empty="world"]')]; // Used to preserve the core empty-roster note while removing its old wrapper.
      rows.forEach(row => container.appendChild(row));
      notes.forEach(note => container.appendChild(note));
      group.remove();
    }
  }

  function ensureRosterHeading(container, id, title, detail) {
    let heading = document.getElementById(id);
    if (!heading || !container.contains(heading)) {
      heading = makeDivider(id, title, detail);
      container.appendChild(heading);
    }
    return heading;
  }

  function ensureWorldIdentitySentinel(container, rosterRows) {
    let sentinel = document.getElementById(WORLD_IDENTITY_SENTINEL_ID);
    const hasTaggedWorldRow = rosterRows.some(row => row.dataset.nurseryWorldLivestockId); // Used to know whether a real surviving world row already keeps Nursery's ID binding in repeat-pass mode.
    const needsSentinel = !hasTaggedWorldRow && rosterRows.length > 0; // Covers the all-world-babies-removed + Stable-candidates-remain edge without affecting empty rosters.
    if (needsSentinel && (!sentinel || !container.contains(sentinel))) {
      sentinel = document.createElement('div'); // Hidden row exists only so LivestockNursery never mistakes surviving Stable rows for a fresh world-row prefix on its next observer pass.
      sentinel.id = WORLD_IDENTITY_SENTINEL_ID;
      sentinel.className = 'farm-row livestock-trait-row';
      sentinel.dataset.nurseryWorldLivestockId = '__farm_menu_identity_sentinel__';
      sentinel.hidden = true;
      container.appendChild(sentinel);
    } else if (!needsSentinel && sentinel?.parentElement === container) {
      sentinel.remove();
      sentinel = null;
    }
    return sentinel;
  }

  function organizeLivestockCandidates() {
    const container = document.getElementById('farmLivestockList');
    if (!container) return;
    const nursery = container.querySelector(':scope > #livestockNurserySection');
    // Nursery creation happens only after LivestockNursery tags current world
    // rows by saved ID, so its presence is the safe point to split world vs
    // personal-Stable rows without guessing from array position.
    if (!nursery) return;

    flattenLegacyRosterGroups(container);
    const rows = [...container.querySelectorAll(':scope > .farm-row.livestock-trait-row')].filter(row => row.id !== WORLD_IDENTITY_SENTINEL_ID); // Direct real rows only: no nested wrappers or hidden identity sentinel.
    ensureWorldIdentitySentinel(container, rows);
    const worldRows = rows.filter(row => row.dataset.nurseryWorldLivestockId).sort(sortAnimalRows);
    const stableRows = rows.filter(row => !row.dataset.nurseryWorldLivestockId).sort(sortAnimalRows);
    refreshSpeciesFilter(rows);
    const matchesSpecies = row => !selectedSpecies || row.dataset.farmSpecies === selectedSpecies; // Filtering hides rows, never removes their DOM identity or breeding selection.
    for (const row of rows) if (row.hidden !== !matchesSpecies(row)) row.hidden = !matchesSpecies(row);
    const legacyStableHeader = [...container.querySelectorAll(':scope > .farm-note')].find(note => /your stable\s*\(breeding only/i.test(note.textContent || ''));
    legacyStableHeader?.remove();
    const emptyWorldNotes = [...container.querySelectorAll(':scope > .farm-note')].filter(note => /no livestock on the farm/i.test(note.textContent || ''));
    emptyWorldNotes.forEach(note => { note.dataset.farmMenuEmpty = 'world'; });

    const worldHeading = ensureRosterHeading(container, WORLD_HEADING_ID, 'Farm livestock', 'housed / outdoors adults');
    const stableHeading = ensureRosterHeading(container, STABLE_HEADING_ID, 'Your Stable', 'breeding candidates only');
    const hideStableHeading = !stableRows.some(matchesSpecies); // Avoid a MutationObserver loop when the selected species is unchanged.
    if (stableHeading.hidden !== hideStableHeading) stableHeading.hidden = hideStableHeading;
    let filterEmpty = document.getElementById(FILTER_EMPTY_ID);
    if (!filterEmpty) {
      filterEmpty = document.createElement('div'); // Persistent note avoids transient blank results during a filter change.
      filterEmpty.id = FILTER_EMPTY_ID;
      filterEmpty.className = 'farm-note';
      filterEmpty.textContent = 'No animals of this species in either roster.';
    }
    const hideEmptyNote = !selectedSpecies || rows.some(matchesSpecies); // Only update the node when the filter result actually changes.
    if (filterEmpty.hidden !== hideEmptyNote) filterEmpty.hidden = hideEmptyNote;
    const desiredNodes = [nursery, worldHeading, ...worldRows, ...emptyWorldNotes, stableHeading, ...stableRows, filterEmpty]; // Used as the one flat visual order for every visible roster element we manage.
    const managed = new Set(desiredNodes); // Used to ignore the hidden identity sentinel and any future unrelated child FarmPanel may add.
    const currentManaged = [...container.children].filter(child => managed.has(child)); // Used to make this mutation-observer presentation pass idempotent.
    const alreadyOrdered = currentManaged.length === desiredNodes.length && desiredNodes.every((node, index) => currentManaged[index] === node); // Prevents our own node moves from generating another observer pass once the roster is already correct.
    if (!alreadyOrdered) desiredNodes.forEach(node => container.appendChild(node));
  }

  function nurseryScrollRegion(section) {
    if (!section) return null;
    if (section.querySelector('.nursery-grid-stack')) return null; // Inventory-style Nursery paging owns its grid; never reinstall the retired nested-scroll class.
    const existing = section.querySelector('.' + NURSERY_SCROLL_CLASS);
    if (existing) return existing;
    const candidate = [...section.children].find(child => [...child.children].some(grandchild => grandchild.tagName === 'BUTTON'));
    if (candidate) candidate.classList.add(NURSERY_SCROLL_CLASS);
    return candidate || null;
  }

  function decorateNurseryRows() {
    const section = document.getElementById('livestockNurserySection');
    const scroll = nurseryScrollRegion(section);
    if (!scroll) return;
    const buttons = [...scroll.children].filter(child => child.tagName === 'BUTTON'); // Compact baby rows only; Rename/Grow/Debug live outside this scroll host.
    buttons.forEach((button, index) => { button.dataset.farmNurseryIndex = String(index); });
    if (nurseryFocusIndex != null && nurseryFocusIndex >= buttons.length) nurseryFocusIndex = buttons.length ? buttons.length - 1 : null;
  }

  function controllerWasRecent() {
    return performance.now() - lastControllerInputAt < 650;
  }

  function controllerSnapshotHasInput(detail) {
    const move = detail?.move || {};
    const look = detail?.look || {};
    const analog = Math.max(Math.abs(Number(move.x) || 0), Math.abs(Number(move.y) || 0), Math.abs(Number(look.x) || 0), Math.abs(Number(look.y) || 0)); // Used to ignore idle connected controllers and stick drift below the normalized deadzone.
    const buttonDown = Array.from(detail?.pad?.buttons || []).some(button => button?.pressed || Number(button?.value) > 0.5); // Used to recognize an actual confirm/tab/cancel/etc. press without depending on a fixed physical mapping.
    return buttonDown || analog > 0.15;
  }

  function nurseryRowButton(target) {
    return target?.closest?.('#livestockNurserySection .' + NURSERY_SCROLL_CLASS + ' > button') || null;
  }

  function captureNurseryFocus(target) {
    const button = nurseryRowButton(target);
    if (!button || !controllerWasRecent()) return false;
    const index = Number(button.dataset.farmNurseryIndex); // Used to restore the corresponding replacement button after selected-state rerender.
    if (Number.isFinite(index)) nurseryFocusIndex = index;
    const scroll = button.parentElement;
    if (scroll) nurseryScrollTop = scroll.scrollTop;
    nurseryFocusArmed = true;
    return true;
  }

  function handleFarmFocusIn(target) {
    if (!controllerWasRecent()) return;
    if (captureNurseryFocus(target)) return;
    if (document.getElementById('mpFarm')?.contains(target)) nurseryFocusArmed = false;
  }

  function restoreNurseryFocus() {
    if (nurseryRestoreQueued || !nurseryFocusArmed || nurseryFocusIndex == null || !controllerWasRecent()) return;
    nurseryRestoreQueued = true;
    requestAnimationFrame(() => {
      nurseryRestoreQueued = false;
      const section = document.getElementById('livestockNurserySection');
      const scroll = nurseryScrollRegion(section);
      if (!scroll) return;
      const buttons = [...scroll.children].filter(child => child.tagName === 'BUTTON'); // Used to map the remembered index onto the rebuilt compact list.
      const button = buttons[Math.max(0, Math.min(buttons.length - 1, nurseryFocusIndex))];
      if (!button) return;
      scroll.scrollTop = nurseryScrollTop;
      try { button.focus({ preventScroll: true }); } catch (_) { button.focus?.(); }
      // ControllerUI adopts this replacement node through its existing focusin
      // listener. Reapply local scroll because some browsers ignore
      // preventScroll for nested overflow regions.
      scroll.scrollTop = nurseryScrollTop;
      requestAnimationFrame(() => { if (scroll.isConnected) scroll.scrollTop = nurseryScrollTop; });
    });
  }

  // Mirrors the controller navigator's selection of the Nursery sub-tab onto
  // #mpFarm so the workspace CSS needs no :has(). Written only on change.
  function syncNurseryWorkspaceClass() {
    const pane = document.getElementById('mpFarm');
    if (!pane) return;
    const open = !!document.getElementById('livestockNurserySection')?.classList.contains('ctrl-nav-subtab-selected');
    if (pane.classList.contains(NURSERY_WORKSPACE_CLASS) !== open) pane.classList.toggle(NURSERY_WORKSPACE_CLASS, open);
  }

  function applyLayout() {
    if (applying || typeof document === 'undefined') return;
    const pane = document.querySelector('#mpFarm .farm-pane');
    if (!pane) return;
    applying = true;
    try {
      ensureStyles();
      ensureWorkspace();
      const livestockSection = document.getElementById('farmLivestockList')?.closest('.farm-section') || null; // Used as the authoritative Animals & Breeding section.
      if (livestockSection) livestockSection.dataset.farmMenuKind = 'livestock';
      ensureBreedingActions(livestockSection);
      ensureActiveBreedingGroup(livestockSection);
      decorateNurseryRows();
      organizeLivestockCandidates();
      restoreNurseryFocus();
      syncNurseryWorkspaceClass();
    } finally {
      applying = false;
    }
  }

  function scheduleApply() {
    if (applyQueued) return;
    applyQueued = true;
    queueMicrotask(() => {
      applyQueued = false;
      applyLayout();
    });
  }

  function debugSnapshot() {
    const nurserySection = document.getElementById('livestockNurserySection');
    const nurseryScroll = nurseryScrollRegion(nurserySection);
    const roster = document.getElementById('farmLivestockList');
    const directRows = roster ? [...roster.querySelectorAll(':scope > .farm-row.livestock-trait-row')].filter(row => row.id !== WORLD_IDENTITY_SENTINEL_ID) : [];
    return {
      mostRecentChange: 'Six shared desktop/controller categories group farm overview, animals, production, storage, buildings and household.',
      installed,
      workspace: !!document.getElementById(WORKSPACE_ID),
      sections: [...document.querySelectorAll('#' + WORKSPACE_ID + ' > .farm-section')].map(section => section.dataset.farmMenuKind || classifySection(section)),
      nurseryPageActive: !!nurserySection?.classList.contains('ctrl-nav-subtab-selected'),
      nurseryWorkspaceClass: !!document.getElementById('mpFarm')?.classList.contains(NURSERY_WORKSPACE_CLASS),
      rosterDirectRows: directRows.length,
      worldCandidateRows: directRows.filter(row => row.dataset.nurseryWorldLivestockId).length,
      stableCandidateRows: directRows.filter(row => !row.dataset.nurseryWorldLivestockId).length,
      speciesFilter: selectedSpecies,
      visibleSpeciesRows: directRows.filter(row => !row.hidden).length,
      scrollOwners: ['farmMenuWorkspace (desktop)', 'mpFarm (narrow viewport)'],
      worldIdentitySentinel: !!document.getElementById(WORLD_IDENTITY_SENTINEL_ID),
      legacyNestedGroupsRemaining: LEGACY_GROUP_IDS.filter(id => !!document.getElementById(id)),
      nurseryFocusIndex,
      nurseryScrollTop,
      nurseryFocusArmed,
      nurseryRenderedScrollTop: nurseryScroll?.scrollTop ?? null,
      focusedElement: document.activeElement?.id || document.activeElement?.dataset?.farmNurseryIndex || document.activeElement?.className || null,
    };
  }

  function install() {
    if (installed || typeof document === 'undefined') return installed;
    installed = true;
    window.addEventListener('hobunji-controller-ui-snapshot', event => {
      if (!controllerSnapshotHasInput(event.detail)) return;
      lastControllerInputAt = performance.now();
      captureNurseryFocus(document.activeElement); // Captures a newly navigated row even when its focusin happened earlier in the same controller poll.
    }, { passive: true });
    document.addEventListener('focusin', event => handleFarmFocusIn(event.target), true);
    document.addEventListener('click', event => captureNurseryFocus(event.target), true);
    document.addEventListener('scroll', event => {
      const scroll = event.target?.classList?.contains?.(NURSERY_SCROLL_CLASS) ? event.target : null;
      if (scroll && controllerWasRecent()) nurseryScrollTop = scroll.scrollTop;
    }, true);
    document.addEventListener('pointerdown', event => {
      if (!document.getElementById('mpFarm')?.contains(event.target)) return;
      // Pointer input takes ownership immediately. An idle connected gamepad
      // no longer refreshes lastControllerInputAt, so the following click
      // cannot accidentally re-arm controller-only Nursery restoration.
      lastControllerInputAt = -Infinity;
      nurseryFocusArmed = false;
    }, true);

    const beginObserving = () => {
      const pane = document.getElementById('mpFarm');
      if (!pane || observer) return;
      observer = new MutationObserver(() => scheduleApply());
      observer.observe(pane, { childList: true, subtree: true });
      // Class-only watch for the Nursery's selected state; the layout observer above
      // stays childList-only so ordinary class churn never reruns applyLayout.
      new MutationObserver(records => {
        if (records.some(record => record.target.id === 'livestockNurserySection')) syncNurseryWorkspaceClass();
      }).observe(pane, { subtree: true, attributes: true, attributeFilter: ['class'] });
      scheduleApply();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', beginObserving, { once: true });
    else beginObserving();
    return true;
  }

  window.FarmMenuLayout = { install, apply: applyLayout, debugSnapshot };
  window.__farmMenuLayoutDebug = { snapshot: debugSnapshot, apply: applyLayout };
  install();
})();
