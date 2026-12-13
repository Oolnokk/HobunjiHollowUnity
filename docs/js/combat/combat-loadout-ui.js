// Combat loadout UI — lets the player view/swap which ability occupies each
// of the weapon tool's 4 category-locked slots (see combat-loadout.js's
// SLOT_CATEGORIES: tap1 Combo/auto, tap2 Quick Attack, hold1 Offensive Held,
// hold2 Defensive-or-Offensive Held), and for whichever ability currently
// sits in each slot, pick (or later change) that ability's 5-level upgrade
// tree one choice at a time (see combat-progression.js) — gated by the
// currently equipped tool's own Mastery level and paid for with Motes of
// Prowess. Pure DOM wiring against window.Combat/window.CombatProgression's
// public API — no game.js changes needed, since the panel already lives
// inside #menuPanel and is covered by the menu's existing input-blocking
// (menuOpen/paused).
(() => {
  "use strict";
  if (!window.Combat?.loadout) { console.error('combat-loadout-ui.js requires combat-core.js + combat-loadout.js to load first'); return; }

  window.DevCompanion?.registerCheatPanel?.({
    id: 'combat-grants', title: 'Combat grants', order: 30,
    render: () => ({
      summary: `${window.Combat.deps?.getMotesOfProwess?.() || 0} Motes of Prowess · ${window.CombatProgression?.getDebug?.().unlocked.length || 0} learned mastery bonuses`,
      note: 'Latest change: consumable Mastery Tablets / Scrolls permanently unlock individual damage-type and rank bonuses; matching bonuses stack across five ranks. Last mastery loot: ' + JSON.stringify(window.LootRolling?.getMasteryDebug?.().lastRoll || null) + '. Last learned: ' + JSON.stringify(window.CombatProgression?.getDebug?.().lastEvent || null),
      actions: [
        { id: 'mote', label: '+1 Mote of Prowess' },
        ...[1, 2, 3].map(tier => ({ id: 'scroll', label: `+T${tier} Technique Scroll`, args: { tier } })),
        ...(window.RangedWeapons?.equippedRangedKey?.() ? [
          { id: 'ranged-mastery', label: '+1 Ranged Mastery', args: { key: window.RangedWeapons.equippedRangedKey() } },
          { id: 'ammo', label: '+1 Special Ammo' },
        ] : []),
      ],
    }),
    onAction: (action, args) => {
      if (action === 'mote') window.Combat.deps.awardMotesOfProwess(1);
      else if (action === 'scroll' && [1, 2, 3].includes(args.tier)) window.TechniqueScrolls?.devGrantScroll?.(args.tier);
      else if (action === 'ranged-mastery' && args.key === window.RangedWeapons?.equippedRangedKey?.()) window.RangedWeapons.devBumpMastery(args.key);
      else if (action === 'ammo') window.RangedWeapons?.grantSpecialAmmo?.(1);
      else return { ok: false };
      render();
      return { ok: true };
    },
  });

  const SLOTS = [
    { id: 'tap1', name: 'Combo', desc: 'Left click (desktop) tapped quickly. Three customizable on-foot combo stages; the weapon determines their animation form.', readOnly: true },
    { id: 'tap2', name: 'Quick Attack', desc: 'Right click (desktop) tapped quickly. Choose which conditional technique fires.' },
    { id: 'hold1', name: 'Held — Offensive', desc: 'Left click held past a beat. Choose a heavy offensive release.' },
    { id: 'hold2', name: 'Held — Defensive or Offensive', desc: 'Right click held past a beat. Choose a defensive stance or a heavy offensive release.' },
  ];
  const MOUNTED_SLOTS = [
    { id: 'tap1', name: 'Mounted Strike', desc: 'Action 1 tap: one straightforward hit. Uses the opening Combo mastery, never starts a 3-hit chain.', readOnly: true, note: 'Locked · inherits your equipped weapon’s Combo mastery.' },
    { id: 'hold1', name: 'Mounted Charge', desc: 'Action 1 hold: build mount speed as stamina is spent during Charged Breaker windup, then strike using that momentum without a player lunge.', readOnly: true, note: 'Locked · uses Charged Breaker heavy mastery and mount velocity at impact.' },
    { id: 'tap2', name: 'Mounted Quick Attack', desc: 'Action 2 tap: select an unlocked ordinary Quick Attack. Its lunge becomes gradual mount acceleration during windup, ending at the strike.' },
    { id: 'hold2', name: 'Mounted Special', desc: 'Action 2 hold: reserved for future mount-only unlockable abilities.', readOnly: true, note: 'No mounted specials have been introduced yet.' },
  ];
  let displayedMode = null; // User-chosen loadout preview; null follows actual riding state on first opening.
  let activeSubtab = 'weapon'; // Switches between weapon abilities, instrument patterns and the active companion's masteries.

  // Which level (if any) currently has its options picker expanded — an
  // abilityId+level pair (toolKey is implicitly whatever's equipped right
  // now, since the whole pane re-renders on any equip change). Not
  // persisted; purely local UI state.
  let expandedFor = null;
  let lastLoadoutControlChange = null; // Used by the in-menu mobile/controller diagnostic copy button to report the most recent slot mutation.

  function abilitiesForSlot(slotId) {
    const categories = window.Combat.loadout.SLOT_CATEGORIES[slotId]; // Used to keep controller cycling on exactly the same category-filtered list as the existing dropdown.
    return Array.isArray(categories) ? window.Combat.abilities.listForCategories(categories) : [];
  }

  function focusedLoadoutControlId(pane) {
    const controllerTarget = window.ControllerUI?.focusedElement?.(); // Used to preserve the controller navigator's exact dynamic loadout control across a rerender.
    if (controllerTarget?.id && pane.contains(controllerTarget)) return controllerTarget.id;
    const active = document.activeElement; // Used as the keyboard/pointer fallback when controller navigation is not currently authoritative.
    return active?.id && pane.contains(active) ? active.id : null;
  }

  function restoreLoadoutControlFocus(pane, controlId) {
    if (!controlId) return false;
    const next = document.getElementById(controlId); // Used to reconnect ControllerUI to the replacement node created by render().
    if (!next || !pane.contains(next) || next.disabled) return false;
    try { next.focus({ preventScroll: true }); } catch (_) { next.focus(); }
    return true;
  }

  function setSlotChoice(slotId, abilityId, source = 'select', focusId = null) {
    const before = window.Combat.loadout.getSlot(slotId, displayedMode || 'auto'); // Used by diagnostics to distinguish real controller swaps from no-op presses.
    const changed = window.Combat.loadout.setSlot(slotId, abilityId, displayedMode || 'auto'); // Reuses the canonical validation/persistence path rather than mutating loadout state in the UI.
    lastLoadoutControlChange = {
      slotId,
      source,
      before,
      after: changed ? window.Combat.loadout.getSlot(slotId, displayedMode || 'auto') : before,
      changed: !!changed,
      weaponKey: window.Combat.deps?.currentWeaponKey?.() || 'none',
      mode: displayedMode || 'auto',
      at: Date.now(),
    };
    if (!changed) return false;
    expandedFor = null;
    render(focusId || ('combatLoadout_' + slotId));
    return true;
  }

  function cycleSlotChoice(slotId, delta, source, focusId) {
    const abilities = abilitiesForSlot(slotId); // Used to cycle only learned/eligible attacks for this slot.
    if (!abilities.length) return false;
    const currentId = window.Combat.loadout.getSlot(slotId, displayedMode || 'auto'); // Used to anchor the cycle on the actually equipped attack rather than the browser's visual select state.
    const currentIndex = abilities.findIndex(ability => ability.id === currentId); // Used so empty slots can still choose the first/last available technique deterministically.
    const step = delta < 0 ? -1 : 1; // Used to normalize all controller cycle requests to one slot at a time.
    const nextIndex = currentIndex < 0
      ? (step < 0 ? abilities.length - 1 : 0)
      : (currentIndex + step + abilities.length) % abilities.length;
    const nextId = abilities[nextIndex].id; // Used to avoid redundant persistence/rerenders when a slot has only one already-equipped eligible attack.
    if (nextId === currentId) return true;
    return setSlotChoice(slotId, nextId, source, focusId);
  }

  function loadoutDebugState() {
    const companion = window.StableAnimalProgression?.activeEntryForRole?.('companion'); // Active Stable identity and build for mobile debugging.
    return {
      companionMasteries: companion ? { id: companion.id, kind: companion.kind, level: companion.level, rank: window.AnimalAttackMastery?.rankFor?.(companion), choices: companion.companionMasteries || {} } : null,
      weaponKey: window.Combat.deps?.currentWeaponKey?.() || 'none',
      loadout: window.Combat.loadout.get?.(displayedMode || 'auto') || null,
      loadoutMode: displayedMode || 'auto',
      loadoutSubtab: activeSubtab,
      instrumentPatterns:window.InstrumentPatternLoadout?.debugState?.() || null, // Included in the existing mobile-copyable diagnostics.
      mountedLoadout: window.Combat.loadout.get?.('mounted') || null,
      mountedCombat: window.Combat.mountedCombat?.debug || null,
      mountRiding: window.Mounts?.ridingDebug || null,
      focusedControlId: window.ControllerUI?.focusedElement?.()?.id || document.activeElement?.id || null,
      controller: window.ControllerUI?.debugState?.() || null,
      lastLoadoutControlChange,
      weaponShapeStats: window.WeaponShapeStats?.snapshot?.() || null,
      weaponProficiency: window.HobunjiMasteryPolicy?.proficiencyForWeapon?.(window.Combat.deps?.currentWeaponKey?.()) || null, // Family rank and next threshold for mobile debugging.
      lastQuickAttack: window.Combat.quickAttackData?.lastResolution || null, // Includes secondary condition and per-target scaling for mobile inspection.
      comboManeuvers: window.Combat.loadout.getComboManeuvers?.() || null,
      lastComboManeuver: window.Combat.comboData?.lastManeuver || null,
      lastSpecialFinisher: window.Combat.comboData?.lastSpecialFinisher || null, // Latest resolved third hit, including any qualified special procs.
      weaponPreview: window.CombatLoadoutWeaponPreview?.debugSnapshot?.() || null, // Includes GPU/mesh/VFX status in the existing mobile-copyable debug report.
    };
  }

  async function copyLoadoutDebug() {
    const text = JSON.stringify(loadoutDebugState(), null, 2); // Used as the mobile-copyable controller/loadout report without requiring devtools.
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      const field = document.createElement('textarea'); // Used as the legacy clipboard fallback on browsers without navigator.clipboard.
      field.value = text;
      field.style.position = 'fixed';
      field.style.left = '-9999px';
      document.body.appendChild(field);
      field.select();
      const copied = !!document.execCommand?.('copy'); // Used to report whether the fallback copy request was accepted.
      field.remove();
      return copied;
    } catch (_) {
      return false;
    }
  }

  function renderRangedLoadout(pane) {
    const ranged = window.RangedWeapons;
    const itemKey = ranged?.equippedRangedKey?.();
    if (!ranged || !itemKey) return;
    const view = ranged.getLoadoutView(itemKey);
    const weaponLabel = ranged.config?.[itemKey]?.label || itemKey;

    const title = document.createElement('div');
    title.className = 'settings-section-title ranged-loadout-title';
    title.textContent = 'Ranged Weapon Loadout';
    pane.appendChild(title);

    const note = document.createElement('div');
    note.className = 'loadout-slot-combo-note';
    note.style.marginBottom = '8px';
    note.textContent = `${weaponLabel} — Mastery ${view.mastery}/5 · Special Ammo ${view.specialAmmo}/${view.specialAmmoMax}`;
    pane.appendChild(note);

    for (const rank of [1, 2, 3, 4, 5]) {
      const isBasic = rank % 2 === 1;
      const card = document.createElement('div');
      card.className = 'loadout-slot ranged-rank-card' + (view.mastery < rank ? ' ranged-rank-locked' : '');
      const label = document.createElement('div');
      label.className = 'settings-label';
      const name = document.createElement('div');
      name.className = 'settings-name';
      name.textContent = `Rank ${rank}: ${isBasic ? `Basic Ammo Effect ${(rank + 1) / 2}` : `Special Ammo Slot ${rank / 2}`}`;
      const desc = document.createElement('div');
      desc.className = 'settings-desc';
      desc.textContent = view.mastery < rank
        ? `Unlocks at ${weaponLabel} Mastery ${rank}.`
        : isBasic ? 'Free choice; repeated effects stack.' : 'Free unlocked ammo choice; one shared charge is spent per volley.';
      label.append(name, desc);
      card.appendChild(label);

      const select = document.createElement('select');
      select.className = 'settings-select ranged-loadout-select';
      select.id = 'combatRangedLoadout_' + rank;
      select.disabled = view.mastery < rank;
      if (isBasic) {
        const empty = document.createElement('option');
        empty.value = ''; empty.textContent = 'Choose an effect';
        select.appendChild(empty);
        for (const effect of ranged.BASIC_AMMO_EFFECTS) {
          const option = document.createElement('option');
          option.value = effect.id; option.textContent = effect.label; option.title = effect.desc;
          if (view.loadout.basicEffects[rank] === effect.id) option.selected = true;
          select.appendChild(option);
        }
        select.addEventListener('change', () => { if (select.value) ranged.setBasicEffect(itemKey, rank, select.value); render(select.id); });
      } else {
        for (const ammo of Object.values(ranged.SPECIAL_AMMO_TYPES).filter(entry => view.unlockedSpecialAmmo.includes(entry.id))) {
          const option = document.createElement('option');
          option.value = ammo.id; option.textContent = `${ammo.icon} ${ammo.label}`; option.title = ammo.desc;
          if (view.loadout.specialSlots[rank] === ammo.id) option.selected = true;
          select.appendChild(option);
        }
        select.addEventListener('change', () => { ranged.setSpecialSlot(itemKey, rank, select.value); render(select.id); });
      }
      card.appendChild(select);
      pane.appendChild(card);
    }
    const es = window.EnchantmentSystem;
    if (es?.rangedKey) es.renderLoadoutUI?.(pane, es.rangedKey(itemKey));
  }

  function renderLevelPicker(container, toolKey, abilityId) {
    const weaponType = window.Combat.deps?.weaponDamageTypeForTool?.(toolKey) || 'sharp';
    const tree = window.CombatProgression.getTree(abilityId, weaponType);
    if (!tree) return; // abilities with no defined tree (shouldn't happen) render nothing
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;

    const levels = document.createElement('div');
    levels.className = 'loadout-levels';
    for (let level = 1; level <= 5; level++) {
      const state = window.CombatProgression.getLevelState(toolKey, abilityId, level);
      const cost = window.CombatProgression.selectionCost?.(toolKey, abilityId, level) ?? window.CombatProgression.moteCostForLevel(level);
      const box = document.createElement('button');
      box.type = 'button';
      box.id = `mastery-${toolKey}-${abilityId}-${level}`;
      const num = document.createElement('span');
      num.className = 'lv-num';
      num.textContent = 'Lv' + level;
      box.appendChild(num);
      const labelSpan = document.createElement('span');
      labelSpan.className = 'lv-label';

      if (state === 'chosen') {
        box.className = 'loadout-level chosen';
        labelSpan.textContent = window.CombatProgression.getChosenOption(toolKey, abilityId, level)?.label || (window.CombatProgression.isRetiredSelection?.(toolKey, abilityId, level) ? 'Choose replacement · Free' : '');
        box.title = `Click to change (${cost} mote${cost === 1 ? '' : 's'})`;
      } else if (state === 'available') {
        const affordable = motes >= cost;
        box.className = 'loadout-level ' + (affordable ? 'available' : 'insufficient');
        labelSpan.textContent = affordable ? `Choose · ${cost}◆` : `Need ${cost}◆ (have ${motes})`;
      } else if (state === 'mastery-locked') {
        box.className = 'loadout-level locked';
        labelSpan.textContent = 'Needs Mastery ' + level;
      } else {
        box.className = 'loadout-level locked';
        labelSpan.textContent = 'Locked';
      }
      box.addEventListener('click', () => {
        expandedFor = (expandedFor?.abilityId === abilityId && !expandedFor.secondary && expandedFor?.level === level) ? null : { abilityId, level };
        render();
      }); // All ranks can be inspected before earning the mastery, motes or literature needed to select them.
      box.appendChild(labelSpan);
      levels.appendChild(box);
    }
    container.appendChild(levels);

    const progression = window.CombatProgression; // Existing mastery owner persists and validates the optional condition.
    if (window.Combat.quickAttackData?.TECHNIQUES?.[abilityId]) {
      const secondaryPanel = document.createElement('div');
      secondaryPanel.className = 'loadout-options';
      const description = document.createElement('div');
      description.className = 'loadout-option-desc';
      const rankFive = (window.Combat.deps?.toolMasteryLevel?.(toolKey) ?? 0) >= 5;
      description.textContent = rankFive
        ? 'Optional secondary condition: one matching condition grants half of its own mastery effects; both matching conditions grant both tracks in full.'
        : 'Secondary condition unlocks at weapon Mastery 5.';
      const difficulty = window.Combat.quickAttackData?.conditionMasteryStacks;
      const primaryKey = window.Combat.quickAttackData?.TECHNIQUES?.[abilityId]?.condKey;
      if (difficulty) description.textContent += ' Primary: ' + difficulty(primaryKey) + ' full / ' + difficulty(primaryKey)/2 + ' half severity stacks per debuff pick. Native attack damage and refund still require the primary condition.';
      secondaryPanel.appendChild(description);
      if (rankFive) {
        const select = document.createElement('select'); // Native selection follows existing loadout input and controller navigation.
        select.id = `mastery-${toolKey}-${abilityId}-secondary-condition`;
        select.className = 'settings-select';
        select.style.minWidth = '0';
        select.style.flex = '1 1 auto';
        select.setAttribute('data-ctrl-skip', '');
        select.setAttribute('data-no-select-stepper', '');
        select.setAttribute('aria-label', 'Secondary Quick Attack condition');
        const none = document.createElement('option');
        none.value = '';
        none.textContent = 'No secondary condition (normal bonus)';
        select.appendChild(none);
        for (const choice of progression.secondaryConditionOptions(abilityId)) {
          const option = document.createElement('option');
          option.value = choice.id;
          option.textContent = `${choice.label} — ${String(choice.description || choice.condKey).replace(/^bonus:\s*/i, '')}${difficulty ? ' · ' + difficulty(choice.condKey) + ' full / ' + difficulty(choice.condKey)/2 + ' half stacks/pick' : ''}`;
          select.appendChild(option);
        }
        select.value = progression.getSecondaryQuickAttack(toolKey, abilityId) || '';
        select.disabled = select.options.length <= 1;
        select.addEventListener('change', () => {
          progression.chooseSecondaryCondition(toolKey, abilityId, select.value || null);
          render(select.id);
        });
        const picker = document.createElement('div'); // Same explicit controller-confirmable controls as the Quick Attack slot.
        picker.style.display = 'flex';
        picker.style.alignItems = 'center';
        picker.style.gap = '4px';
        const makeCycleButton = (delta, suffix, label, symbol) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'ii-btn';
          button.id = select.id + suffix;
          button.textContent = symbol;
          button.setAttribute('aria-label', label);
          button.disabled = select.disabled;
          button.addEventListener('click', () => {
            const values = Array.from(select.options, option => option.value); // Includes the no-secondary option.
            const index = Math.max(0, values.indexOf(select.value));
            progression.chooseSecondaryCondition(toolKey, abilityId, values[(index + delta + values.length) % values.length] || null);
            render(button.id);
          });
          return button;
        };
        picker.append(makeCycleButton(-1, '-prev', 'Previous secondary condition', '◀'), select,
          makeCycleButton(1, '-next', 'Next secondary condition', '▶'));
        secondaryPanel.appendChild(picker);
        if (progression.getSecondaryQuickAttack(toolKey, abilityId)) {
          const title = document.createElement('div');
          title.className = 'loadout-option-desc';
          title.textContent = 'Secondary Mastery · five separate ranks; half strength alone, full when both conditions match.';
          secondaryPanel.appendChild(title);
          const row = document.createElement('div');
          row.className = 'loadout-levels';
          for (let level = 1; level <= 5; level++) {
            const state = progression.secondaryLevelState(toolKey, abilityId, level);
            const cost = progression.moteCostForLevel(level);
            const chosen = progression.secondaryRows(toolKey, abilityId, level).find(entry => entry.chosen);
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = `mastery-${toolKey}-${abilityId}-secondary-${level}`;
            btn.className = 'loadout-level ' + (state === 'available' && motes < cost ? 'insufficient' : state);
            const rankLabel = document.createElement('span');
            rankLabel.className = 'lv-num';
            rankLabel.textContent = 'Lv' + level;
            const label = document.createElement('span');
            label.className = 'lv-label';
            label.textContent = chosen?.option.label || (state === 'available' ? (motes >= cost ? 'Choose · ' + cost + '◆' : 'Need ' + cost + '◆') : 'Locked');
            btn.append(rankLabel, label);
            btn.addEventListener('click', () => {
              expandedFor = expandedFor?.secondary && expandedFor.abilityId === abilityId && expandedFor.level === level ? null : { abilityId, level, secondary: true };
              render();
            });
            row.appendChild(btn);
          }
          secondaryPanel.appendChild(row);
          if (expandedFor?.secondary && expandedFor.abilityId === abilityId) {
            const level = expandedFor.level, cost = progression.moteCostForLevel(level);
            const state = progression.secondaryLevelState(toolKey, abilityId, level);
            for (const entry of progression.secondaryRows(toolKey, abilityId, level)) {
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'loadout-option-btn';
              btn.id = `mastery-${toolKey}-${abilityId}-secondary-${level}-option-${entry.index}`;
              btn.setAttribute('data-ctrl-inspect', '');
              btn.disabled = !entry.learned || motes < cost || !['available', 'chosen'].includes(state);
              if (!entry.learned) { btn.style.filter = 'grayscale(1)'; btn.style.opacity = '0.45'; }
              const name = document.createElement('div');
              name.className = 'loadout-option-name';
              name.textContent = entry.option.label + ' · ' + cost + '◆';
              const desc = document.createElement('div');
              desc.className = 'loadout-option-desc';
              desc.textContent = entry.option.desc + (entry.learned ? '' : ' Learn the matching Mastery Tablet or Scroll.');
              btn.append(name, desc);
              btn.addEventListener('click', () => {
                if (progression.chooseSecondaryMastery(toolKey, abilityId, level, entry.index)) expandedFor = null;
                render();
              });
              secondaryPanel.appendChild(btn);
            }
          }
        }
      }
      container.appendChild(secondaryPanel);
    }

    if (expandedFor && expandedFor.abilityId === abilityId && !expandedFor.secondary) {
      const options = tree[expandedFor.level - 1];
      const cost = window.CombatProgression.selectionCost?.(toolKey, abilityId, expandedFor.level) ?? window.CombatProgression.moteCostForLevel(expandedFor.level);
      const state = window.CombatProgression.getLevelState(toolKey, abilityId, expandedFor.level); // Inspection does not bypass mastery or sequential-rank prerequisites.
      const panel = document.createElement('div');
      panel.className = 'loadout-options';
      options.forEach((option, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'loadout-option-btn';
        btn.id = `mastery-${toolKey}-${abilityId}-${expandedFor.level}-option-${idx}`;
        btn.setAttribute('data-ctrl-inspect', '');
        const learned = window.CombatProgression.isOptionUnlocked(toolKey, abilityId, expandedFor.level, idx); // Locked discoveries stay visible and cannot spend motes.
        btn.disabled = !learned || motes < cost || !['chosen', 'available'].includes(state);
        if (!learned) { btn.style.filter = 'grayscale(1)'; btn.style.opacity = '0.45'; }
        const name = document.createElement('div');
        name.className = 'loadout-option-name';
        name.textContent = `${option.label} · ${cost}◆`;
        const desc = document.createElement('div');
        desc.className = 'loadout-option-desc';
        desc.textContent = option.desc + (learned ? '' : ` Find a ${weaponType} Mastery ${expandedFor.level} Tablet or Scroll to unlock.`);
        btn.appendChild(name);
        btn.appendChild(desc);
        btn.addEventListener('click', () => {
          window.CombatProgression.choose(toolKey, abilityId, expandedFor.level, idx);
          expandedFor = null;
          render();
        });
        panel.appendChild(btn);
      });
      container.appendChild(panel);
    }
  }

  function renderInstrumentLoadout(pane) {
    const instrumentKey = window.MusicMinigame?.getEquippedInstrument?.() || null; // The equipped gear item key is authoritative, just like Combat.loadout's weapon key.
    const title = document.createElement('div');
    title.className = 'settings-section-title';
    title.textContent = 'Instrument Pattern Loadout';
    pane.appendChild(title);

    const note = document.createElement('div');
    note.className = 'loadout-slot-combo-note';
    note.textContent = instrumentKey
      ? `${instrumentKey === 'kurraya' ? 'Kurraya' : instrumentKey === 'flute' ? 'Flute' : instrumentKey} · Four patterns are saved for this instrument on this character. Select a direction while playing to use its assigned pattern.`
      : 'Equip an instrument in Gear before assigning patterns. Each instrument remembers its own four directions.';
    pane.appendChild(note);
    const model = window.InstrumentPatternLoadout; // The profile-backed instrument loadout persists choices across equipment swaps, saves and reloads.
    if (!instrumentKey || !model) return;
    const patterns = window.MusicMinigame?.patternOptions?.() || []; // Uses the same IDs and names as the performance engine.
    const slots = model.getSlots(instrumentKey); // A detached four-direction snapshot; never edit another instrument.
    const choose = (index, id, focusId) => {
      if (!model.setSlot(instrumentKey,index,id)) return;
      render(focusId);
    };

    for (let index = 0; index < model.SLOT_LABELS.length; index++) {
      const card = document.createElement('div');
      card.className = 'loadout-slot';
      const label = document.createElement('label');
      label.className = 'settings-label';
      const title = document.createElement('div');
      title.className = 'settings-name';
      title.textContent = model.SLOT_LABELS[index] + ' Pattern';
      const description = document.createElement('div');
      description.className = 'settings-desc';
      description.textContent = 'Choose a picking or strumming figure for this instrument’s ' + model.SLOT_LABELS[index].toLowerCase() + ' direction.';
      label.append(title, description);
      card.appendChild(label);

      const controls = document.createElement('div');
      controls.className = 'ranged-loadout-dev-row';
      controls.style.alignItems = 'center';
      const select = document.createElement('select');
      select.id = 'instrumentPattern_' + index;
      select.className = 'settings-select';
      select.style.flex = '1 1 170px';
      select.style.minWidth = '0';
      select.dataset.ctrlSkip = ''; // Controller navigation uses the adjacent accessible previous/next buttons.
      select.dataset.noSelectStepper = ''; // Avoids double controller arrows from global native-select steppers.
      for (const [id, text] of patterns) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = text;
        option.selected = id === slots[index];
        select.appendChild(option);
      }
      select.addEventListener('change', () => choose(index,select.value,select.id));
      const cycle = (direction, focusId) => {
        const current = patterns.findIndex(([id]) => id === model.getSlots(instrumentKey)[index]); // Always cycles the most recently saved value.
        const next = (current + direction + patterns.length) % patterns.length;
        if (patterns.length) choose(index,patterns[next][0],focusId);
      };
      const prev = document.createElement('button');
      prev.type = 'button'; prev.className = 'ii-btn'; prev.id = 'instrumentPatternPrev_' + index;
      prev.textContent = '◀'; prev.setAttribute('aria-label','Previous ' + model.SLOT_LABELS[index] + ' pattern');
      prev.disabled = patterns.length < 2;
      prev.addEventListener('click', () => cycle(-1,prev.id));
      const next = document.createElement('button');
      next.type = 'button'; next.className = 'ii-btn'; next.id = 'instrumentPatternNext_' + index;
      next.textContent = '▶'; next.setAttribute('aria-label','Next ' + model.SLOT_LABELS[index] + ' pattern');
      next.disabled = patterns.length < 2;
      next.addEventListener('click', () => cycle(1,next.id));
      controls.append(prev,select,next);
      card.appendChild(controls);
      pane.appendChild(card);
    }
    if (document.getElementById('settingDevMode')?.checked) {
      const debug = document.createElement('button'); // Mobile developer diagnostic uses the existing copy action; no console required.
      debug.type = 'button';
      debug.className = 'ii-btn';
      debug.textContent = '[Dev] Copy Instrument Loadout Debug';
      debug.addEventListener('click', async () => {
        const copied = await copyLoadoutDebug();
        debug.textContent = copied ? '[Dev] Instrument Debug Copied' : '[Dev] Copy Failed';
      });
      pane.appendChild(debug);
    }
  }

  function renderCompanionLoadout(pane) {
    const title = document.createElement('div'); // Matches the other Loadout category headings.
    title.className = 'settings-section-title';
    title.textContent = 'Companion Attack Masteries';
    pane.appendChild(title);
    const entry = window.StableAnimalProgression?.activeEntryForRole?.('companion'); // Never edit a mount, shoulder pet or inactive animal by accident.
    const note = document.createElement('div'); // Explains how to reach a usable mastery rank or recover from an empty slot.
    note.className = 'loadout-note';
    note.textContent = entry && !entry.stowed && entry.lifeStage !== 'baby'
      ? (entry.name || entry.kind) + ' · Level ' + entry.level + ' · One mastery rank per six levels. Read Training Manuals or Companion Elixir Casks to unlock additional choices. Builds save per animal.'
      : 'Equip an adult combat companion in the Stable to assign its attack masteries.';
    pane.appendChild(note);
    if (entry && !entry.stowed && entry.lifeStage !== 'baby') {
      if (!window.StableAnimalTrainingRefinements?.appendAttackMasteries?.(pane, entry)) {
        const unavailable = document.createElement('div'); // Visible loading/error state rather than an empty tab.
        unavailable.textContent = 'Companion mastery editor unavailable. Reopen Loadout after the game finishes loading.';
        pane.appendChild(unavailable);
      }
    }
    if (document.getElementById('settingDevMode')?.checked) {
      const debug = document.createElement('button'); // Existing mobile clipboard report includes companion identity and saved choices.
      debug.type = 'button';
      debug.className = 'ii-btn';
      debug.id = 'companionMasteryDebug';
      debug.textContent = '[Dev] Copy Companion Mastery Debug';
      debug.addEventListener('click', async () => {
        debug.textContent = await copyLoadoutDebug() ? '[Dev] Companion Debug Copied' : '[Dev] Copy Failed';
      });
      pane.appendChild(debug);
    }
  }

  function renderComboManeuvers(card, toolKey) {
    const catalog = window.ComboManeuvers, loadout = window.Combat.loadout; // Existing loadout owns validation and saving.
    if (!catalog || !loadout.getComboManeuvers || toolKey === 'none') return;
    const choices = loadout.getComboManeuvers(toolKey);
    const labels = ['Opener','Follow-up','Finisher']; // Fixed slot labels for the existing on-foot combo card.
    catalog.roles.forEach((role, index) => {
      const row = document.createElement('div'); row.className = 'settings-row';
      const label = document.createElement('label'); label.className = 'settings-name'; label.textContent = labels[index];
      const picker = document.createElement('div'); picker.style.display = 'flex'; picker.style.gap = '4px'; picker.style.minWidth = '0';
      const select = document.createElement('select'); select.className = 'settings-select'; select.id = 'comboManeuver_' + role;
      select.setAttribute('data-ctrl-skip',''); select.setAttribute('data-no-select-stepper',''); label.htmlFor = select.id;
      const options = catalog.list(role); // Locked manuals remain visible but are not selectable.
      const available = options.filter(d => d.isDefault || window.TechniqueScrolls?.isUnlocked?.(d.id));
      for (const def of options) {
        const opt = document.createElement('option'); opt.value = def.id; opt.disabled = !available.includes(def);
        opt.textContent = def.label + (def.impacts.length > 1 ? ' · ' + def.impacts.length + ' hits' : '') + (opt.disabled ? ' (manual needed)' : '');
        select.appendChild(opt);
      }
      select.value = choices[index];
      const set = (id, focusId) => { if (loadout.setComboManeuver(role, id, toolKey)) render(focusId); };
      select.addEventListener('change', () => set(select.value, select.id));
      const button = delta => {
        const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ii-btn'; btn.id = select.id + (delta < 0 ? '_prev' : '_next');
        btn.textContent = delta < 0 ? '◀' : '▶'; btn.disabled = available.length < 2; btn.setAttribute('aria-label', (delta < 0 ? 'Previous ' : 'Next ') + labels[index]);
        btn.addEventListener('click', () => { const at = available.findIndex(d => d.id === choices[index]); set(available[(at + delta + available.length) % available.length].id, btn.id); });
        return btn;
      };
      picker.append(button(-1), select, button(1)); row.append(label, picker); card.appendChild(row);
    });
  }

  function render(preferredFocusId = null) {
    const pane = document.getElementById('combatLoadoutPane');
    if (!pane) return;
    const requestedFocusId = typeof preferredFocusId === 'string' ? preferredFocusId : null; // Used to ignore CustomEvent objects when render is registered directly as an event listener.
    const restoreFocusId = requestedFocusId || focusedLoadoutControlId(pane); // Used to keep repeated controller swaps on the same slot instead of snapping focus back to the menu header.
    const previousScroll = pane.scrollTop; // Only the left loadout list scrolls; rerenders retain its scroll position while the right preview remains fixed.
    pane.innerHTML = '';
    const loadoutRoot = document.getElementById('mpLoadout'); // Non-weapon tabs use the full pane and suspend the weapon viewport.
    pane.setAttribute('aria-label',activeSubtab === 'companion' ? 'Companion attack masteries' : activeSubtab === 'instrument' ? 'Instrument patterns' : 'Weapon attacks and enchantment settings');
    loadoutRoot?.classList.toggle('instrument-subtab',activeSubtab === 'instrument');
    loadoutRoot?.classList.toggle('companion-subtab',activeSubtab === 'companion');
    const subtabs = document.createElement('div');
    subtabs.className = 'ranged-loadout-dev-row';
    subtabs.setAttribute('role','group');
    subtabs.setAttribute('aria-label','Loadout category');
    for (const [id,label] of [['weapon','Weapon'],['instrument','Instrument'],['companion','Companion']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ii-btn';
      button.id = 'loadoutSubtab_' + id;
      button.textContent = label;
      button.setAttribute('aria-pressed',String(activeSubtab === id));
      button.addEventListener('click', () => { activeSubtab = id; pane.scrollTop = 0; render(button.id); });
      subtabs.appendChild(button);
    }
    pane.appendChild(subtabs);
    if (activeSubtab === 'companion') {
      renderCompanionLoadout(pane);
      pane.scrollTop = previousScroll;
      restoreLoadoutControlFocus(pane,restoreFocusId);
      return;
    }
    if (activeSubtab === 'instrument') {
      renderInstrumentLoadout(pane);
      restoreLoadoutControlFocus(pane,restoreFocusId);
      return;
    }

    const title = document.createElement('div');
    title.className = 'settings-section-title';
    const mode = displayedMode || (window.Combat.loadout.isMounted?.() ? 'mounted' : 'foot'); // Defaults to the actual mounted state; manually selectable off the saddle.
    displayedMode = mode;
    title.textContent = mode === 'mounted' ? 'Mounted Combat Loadout' : 'Weapon Tool Loadout';
    pane.appendChild(title);
    const contextPicker = document.createElement('div'); // Lets players prepare mount abilities while dismounted without changing gameplay equipment.
    contextPicker.className = 'ranged-loadout-dev-row';
    contextPicker.style.display = 'flex';
    contextPicker.style.gap = '8px';
    for (const [context, label] of [['foot', 'On Foot'], ['mounted', 'Mounted']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ii-btn';
      button.id = 'combatLoadoutMode_' + context;
      button.textContent = label;
      button.setAttribute('aria-pressed', String(mode === context));
      button.addEventListener('click', () => {
        displayedMode = context;
        expandedFor = null;
        render('combatLoadoutMode_' + context);
      });
      contextPicker.appendChild(button);
    }
    pane.appendChild(contextPicker);

    // Everything below (Quick Attack/Held picks, and every ability's own
    // upgrade tree) is scoped to this one tool instance — see combat-
    // loadout.js/combat-progression.js.
    const toolKey = window.Combat.deps?.currentWeaponKey?.() || 'none';
    const weaponLabel = window.Combat.deps?.currentWeaponLabel?.() || 'No weapon equipped';
    const mastery = window.Combat.deps?.toolMasteryLevel?.(toolKey) ?? 0;
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;
    const weaponNote = document.createElement('div');
    weaponNote.className = 'loadout-slot-combo-note';
    weaponNote.style.marginBottom = '6px';
    weaponNote.textContent = `${weaponLabel} — Mastery ${mastery}/5 · ${motes}◆ Motes of Prowess`;
    pane.appendChild(weaponNote);
    const proficiency = window.HobunjiMasteryPolicy?.proficiencyForWeapon?.(toolKey); // Read the canonical character-wide weapon family track.
    if (proficiency) {
      const familyNote = document.createElement('div'); // Player-readable rank, XP progress and mastery speed alongside individual tool Mastery.
      familyNote.className = 'loadout-slot-combo-note';
      const familyProgressText = proficiency.nextThreshold == null ? 'MAX' : `${proficiency.xp}/${proficiency.nextThreshold} XP`; // Shows a clean cap label rather than '300/MAX XP' after rank 5.
      familyNote.textContent = `${proficiency.label} Proficiency ${proficiency.level}/${proficiency.maxLevel} · ${familyProgressText} · +${Math.round((proficiency.masteryXpMultiplier - 1) * 100)}% Mastery XP from kills`;
      pane.appendChild(familyNote);
    }
    if (toolKey !== 'none') {
      const stats = window.WeaponShapeStats?.forKey?.(toolKey, window.Combat.deps?.getWeaponDefinition?.(toolKey)); // Live equipped shape modifiers for the mobile loadout inspection pane.
      if (stats) {
        const statsNote = document.createElement('div'); // Readable stat breakdown next to the weapon's mastery and ability selections.
        statsNote.className = 'loadout-slot-combo-note';
        statsNote.textContent = `Power ×${stats.power.toFixed(2)} · Speed ×${stats.speed.toFixed(2)} · Stamina efficiency ×${stats.efficiency.toFixed(2)} · Range ×${stats.range.toFixed(2)} · Attack Power ${stats.attackPower.toFixed(0)} (afflictions)`;
        pane.appendChild(statsNote);
      }
    }

    if (window.Combat.deps?.isDevMode?.()) {
      const devRow = document.createElement('div'); // Used to keep loadout test actions together without introducing another stylesheet dependency.
      devRow.className = 'ranged-loadout-dev-row';
      const debugBtn = document.createElement('button'); // Used for controller testing on mobile where the browser console is unavailable.
      debugBtn.type = 'button';
      debugBtn.id = 'combatLoadoutControllerDebug';
      debugBtn.className = 'ii-btn';
      debugBtn.textContent = '[Dev] Copy Loadout Controller Debug';
      debugBtn.addEventListener('click', async () => {
        const copied = await copyLoadoutDebug(); // Used to provide immediate visible feedback for the clipboard operation.
        debugBtn.textContent = copied ? '[Dev] Copied Loadout Controller Debug' : '[Dev] Copy Failed';
        setTimeout(() => { if (debugBtn.isConnected) debugBtn.textContent = '[Dev] Copy Loadout Controller Debug'; }, 1200);
      });
      devRow.append(debugBtn);
      pane.appendChild(devRow);
    }

    for (const slot of (mode === 'mounted' ? MOUNTED_SLOTS : SLOTS)) {
      const card = document.createElement('div');
      card.className = 'loadout-slot';

      const head = document.createElement('div');
      head.className = 'loadout-slot-head';

      const label = document.createElement('div');
      label.className = 'settings-label';
      const name = document.createElement('div');
      name.className = 'settings-name';
      name.textContent = slot.name;
      const desc = document.createElement('div');
      desc.className = 'settings-desc';
      desc.textContent = slot.desc;
      label.appendChild(name);
      label.appendChild(desc);
      head.appendChild(label);

      const abilityId = window.Combat.loadout.getSlot(slot.id, mode);

      if (slot.readOnly) {
        const readout = document.createElement('div');
        readout.className = 'settings-name';
        readout.textContent = abilityId ? (window.Combat.abilities.get(abilityId)?.label || abilityId) : 'Empty';
        head.appendChild(readout);
      } else {
        const picker = document.createElement('div'); // Used to expose explicit controller-confirmable previous/next controls beside the existing mouse/touch dropdown.
        picker.style.display = 'flex';
        picker.style.alignItems = 'center';
        picker.style.gap = '4px';
        picker.style.minWidth = '0';

        const abilities = abilitiesForSlot(slot.id); // Used by the dropdown and controller buttons so both surfaces expose the identical eligible attack set.
        const canCycle = abilities.length > 0; // Used to keep controller arrow controls focusable even when a slot has only one learned technique.

        const prevBtn = document.createElement('button'); // Used by controller Confirm to choose the previous eligible attack without relying on native select popups.
        prevBtn.type = 'button';
        prevBtn.id = 'combatLoadoutPrev_' + slot.id;
        prevBtn.className = 'ii-btn';
        prevBtn.textContent = '◀';
        prevBtn.title = 'Previous ' + slot.name;
        prevBtn.setAttribute('aria-label', 'Previous ' + slot.name + ' attack');
        prevBtn.disabled = !canCycle;
        prevBtn.addEventListener('click', () => cycleSlotChoice(slot.id, -1, 'controller-prev', prevBtn.id));

        const select = document.createElement('select');
        select.className = 'settings-select';
        select.id = 'combatLoadout_' + slot.id;
        select.setAttribute('data-ctrl-skip', ''); // Controller focus goes to the ◀/▶ buttons; the native select can't be opened from a pad.
        select.setAttribute('data-no-select-stepper', ''); // Already flanked by its own ◀/▶ buttons; keeps js/controller-select-steppers.js from adding a second pair.
        select.style.minWidth = '0';
        select.style.flex = '1 1 auto';
        const emptyOption = document.createElement('option'); // Avoids a native select inventing a technique when none is learned or assigned.
        emptyOption.value = '';
        emptyOption.textContent = 'No Quick Attack selected';
        emptyOption.selected = !abilityId;
        select.appendChild(emptyOption);
        for (const ability of abilities) {
          const opt = document.createElement('option');
          opt.value = ability.id;
          opt.textContent = ability.label;
          if (ability.id === abilityId) opt.selected = true;
          select.appendChild(opt);
        }
        select.addEventListener('change', () => {
          if (select.value) setSlotChoice(slot.id, select.value, 'select', select.id);
        });

        const nextBtn = document.createElement('button'); // Used by controller Confirm to choose the next eligible attack while retaining focus after the rerender.
        nextBtn.type = 'button';
        nextBtn.id = 'combatLoadoutNext_' + slot.id;
        nextBtn.className = 'ii-btn';
        nextBtn.textContent = '▶';
        nextBtn.title = 'Next ' + slot.name;
        nextBtn.setAttribute('aria-label', 'Next ' + slot.name + ' attack');
        nextBtn.disabled = !canCycle;
        nextBtn.addEventListener('click', () => cycleSlotChoice(slot.id, 1, 'controller-next', nextBtn.id));

        picker.append(prevBtn, select, nextBtn);
        head.appendChild(picker);
      }

      card.appendChild(head);
      if (slot.readOnly) {
        const note = document.createElement('div');
        note.className = 'loadout-slot-combo-note';
        note.textContent = slot.note || 'Weapon style is automatic; choose learned maneuvers below.';
        card.appendChild(note);
      } else {
        const note = document.createElement('div'); // Used to make the controller path discoverable instead of depending on hidden native-select behavior.
        note.className = 'loadout-slot-combo-note';
        note.textContent = 'Controller: focus ◀ / ▶ and press Confirm to swap attacks.';
        card.appendChild(note);
      }

      const masteryId = mode === 'mounted' && slot.id === 'tap1'
        ? (window.Combat.deps?.currentComboAbilityId?.() || 'swingCombo')
        : abilityId; // Mounted Strike deliberately borrows the existing Combo mastery levels and bonuses.
      if (masteryId) renderLevelPicker(card, toolKey, masteryId);
      if (mode !== 'mounted' && slot.id === 'tap1') renderComboManeuvers(card, toolKey);
      if (slot.readOnly && (abilityId === 'swingCombo' || abilityId === 'pokeCombo')) {
        const specialNote = document.createElement('div'); // Special finisher is an additional mastery track on the SAME automatic combo, not a selectable attack slot.
        specialNote.className = 'loadout-slot-combo-note';
        specialNote.textContent = 'Special Finisher: hit the same enemy with the opener and follow-up, then connect with the finisher. Otherwise the finisher remains normal. Learn bonus choices with the existing Mastery Scrolls and Tablets.';
        card.appendChild(specialNote);
        const specialTitle = document.createElement('div'); // Visually separates finisher upgrades from the ordinary combo's five ranks.
        specialTitle.className = 'settings-name';
        specialTitle.textContent = 'Special Finisher Mastery';
        card.appendChild(specialTitle);
        renderLevelPicker(card, toolKey, abilityId + 'Finisher');
      }

      pane.appendChild(card);
    }
    window.EnchantmentSystem?.renderLoadoutUI?.(pane, toolKey); // Base/Flourish slots, planar alignment, Immundanity + diagnostics (js/combat/combat-enchantments.js).
    window.WeaponEnchantmentVFX?.renderControls?.(pane, toolKey); // Enchantment visuals use the loadout's authoritative render path so menu-tab/internal rerenders cannot bypass them.
    renderRangedLoadout(pane);
    pane.scrollTop = previousScroll; // Changing an attack or enchantment must not jump the scrollable left half back to its top.
    window.CombatLoadoutWeaponPreview?.sync?.(toolKey, weaponLabel); // Never recreates the persistent 3D right-hand viewport for a same-weapon rerender.
    restoreLoadoutControlFocus(pane, restoreFocusId);
  }

  window.CombatLoadoutUI = { render, getMode: () => displayedMode || 'auto', getSubtab: () => activeSubtab, debugState: loadoutDebugState, copyDebug: copyLoadoutDebug };

  document.addEventListener('DOMContentLoaded', () => {
    render();
    const tab = document.querySelector('.mp-tab[data-mpanel="loadout"]');
    if (tab) tab.addEventListener('click', () => { expandedFor = null; displayedMode = null; activeSubtab = 'weapon'; render(); });
    window.addEventListener('hobunji-instrument-equipped', () => { if (activeSubtab === 'instrument') render(); }); // Equipment slot swaps immediately refresh the Instrument sub-tab.
    document.addEventListener('hobunji-ranged-ammo-change', render);
    window.addEventListener('hobunji-mastery-unlocks-change', render);
  });
})();

// Durable livestock-item lineage persistence is isolated from FarmAnimals so
// the existing count-based inventory does not need a save-schema rewrite. The
// module waits for FarmAnimals, wraps its public queue/deploy seams, and stores
// those queued genotypes on the active world member record.
(() => {
  'use strict';
  if (window.LivestockItemGenotypePersistence?.install) { window.LivestockItemGenotypePersistence.install(); return; }
  if (document.querySelector('script[data-hobunji-livestock-genotypes]')) return;
  const script = document.createElement('script'); // Used to load the persistent creature-item lineage adapter once.
  script.src = 'js/livestock-item-genotype-persistence.js?v=20261213houndEggs2';
  script.async = false;
  script.dataset.hobunjiLivestockGenotypes = 'true';
  script.onload = () => window.LivestockItemGenotypePersistence?.install?.();
  script.onerror = () => window.__farmLog?.('[genotype] failed to load livestock item persistence', 'warn');
  (document.head || document.documentElement).appendChild(script);
})();

// The Compendium is kept in its own file; this already-menu-owned module is
// the narrow bootstrap so index.html/game.js do not need another dependency.
(() => {
  'use strict';
  if (window.CompendiumUI?.install) { window.CompendiumUI.install(); return; }
  if (document.querySelector('script[data-hobunji-compendium]')) return;
  const script = document.createElement('script'); // Used to load the isolated player-facing Compendium module once.
  script.src = 'js/compendium-ui.js?v=20261206vaultAudit4';
  script.async = false;
  script.dataset.hobunjiCompendium = 'true';
  script.onload = () => window.CompendiumUI?.install?.();
  script.onerror = () => window.__farmLog?.('[compendium] failed to load js/compendium-ui.js', 'warn');
  (document.head || document.documentElement).appendChild(script);
})();
