// Combat loadout UI — Weapon / Instrument / Companion tabs; the Weapon tab is
// split into Abilities / Enchant / Ranged / Stats pages. Abilities shows all
// four slots at once as a 2×2 grid (rows Action 1 / Action 2, columns Tap /
// Hold) with each input's live key glyph; selecting a tile opens its detail
// (technique swap + mastery tree) underneath.
//
// Original scope: lets the player view/swap which ability occupies each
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

  // Each slot is one input (Action 1 / Action 2) pressed one way (tap / hold).
  // The overview grid shows all four at once with their live key/button
  // glyph; selecting a tile opens its detail (swap + mastery) underneath.
  const SLOTS = [
    { id: 'tap1', input: 'action1', press: 'tap', name: 'Combo', desc: 'Three combo stages. The weapon determines the animation form; learned maneuvers customize each stage.', readOnly: true, note: 'The standard maneuvers are always available. Learn additional maneuvers from combo manuals.' },
    { id: 'hold1', input: 'action1', press: 'hold', name: 'Offensive Hold', desc: 'Hold past a beat, then release for a heavy offensive attack.' },
    { id: 'tap2', input: 'action2', press: 'tap', name: 'Quick Attack', desc: 'A conditional technique: weak normally, strong when its condition is met.' },
    { id: 'hold2', input: 'action2', press: 'hold', name: 'Defensive / Offensive Hold', desc: 'Hold past a beat for a defensive stance or a heavy offensive release.' },
  ];
  const TACTIC_SLOT = { id: 'battleTactic', input: 'combatInput', press: 'tap', name: 'Battle Tactic', desc: 'A character-wide tactic used on foot with a melee weapon drawn.' }; // Fifth tile, separate from weapon mastery slots.
  const MOUNTED_SLOTS = [
    { id: 'tap1', input: 'action1', press: 'tap', name: 'Mounted Strike', desc: 'One straightforward hit. Uses the opening Combo mastery, never starts a 3-hit chain.', readOnly: true, note: 'Locked · inherits your equipped weapon’s Combo mastery.' },
    { id: 'hold1', input: 'action1', press: 'hold', name: 'Mounted Charge', desc: 'Build mount speed as stamina is spent during Charged Breaker windup, then strike using that momentum without a player lunge.', readOnly: true, note: 'Locked · uses Charged Breaker heavy mastery and mount velocity at impact.' },
    { id: 'tap2', input: 'action2', press: 'tap', name: 'Mounted Quick Attack', desc: 'Pick an unlocked ordinary Quick Attack. Its lunge becomes gradual mount acceleration during windup, ending at the strike.' },
    { id: 'hold2', input: 'action2', press: 'hold', name: 'Mounted Special', desc: 'Reserved for future mount-only unlockable abilities.', readOnly: true, note: 'No mounted specials have been introduced yet.' },
  ];
  const WEAPON_PAGES = [['abilities', 'Abilities'], ['enchant', 'Enchant'], ['ranged', 'Ranged'], ['stats', 'Stats']];
  let displayedMode = null; // User-chosen loadout preview; null follows actual riding state on first opening.
  let activeSubtab = 'weapon'; // Switches between weapon abilities, instrument patterns and the active companion's masteries.
  let activePage = 'abilities'; // Weapon sub-page: ability grid, enchantments, ranged ammo or weapon stats.
  let selectedSlot = null; // Slot whose detail (swap list + mastery tree) is open under the overview grid.
  let scrollDetailIntoView = false; // Set by a tile press so the newly opened detail is brought on screen once.

  // Which level (if any) currently has its options picker expanded — an
  // abilityId+level pair (toolKey is implicitly whatever's equipped right
  // now, since the whole pane re-renders on any equip change). Not
  // persisted; purely local UI state.
  let masteryPicker = null; // Shared-picker spec for the mastery rank being chosen, rebuilt by each render.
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

  // Live key/button name for a weapon input on the player's current device,
  // shortened so it fits the compact slot chip.
  function inputGlyph(actionId) {
    const prompt = window.ActionPromptUI;
    const device = prompt?.getLastInputDevice?.() || 'desktop';
    if (actionId === 'combatInput') {
      if (device === 'touch') return 'Combat';
      return prompt?.actionPromptGlyph ? (prompt.actionPromptGlyph(actionId, '', device) || 'Unbound') : (device === 'controller' ? 'RB' : 'Q');
    }
    if (device === 'touch') return actionId === 'action1' ? 'A1' : 'A2';
    let text = '';
    try { text = prompt?.actionPromptGlyph?.(actionId, '', device) || ''; } catch (_) { text = ''; }
    if (!text) text = device === 'controller' ? (actionId === 'action1' ? 'RT' : 'LT') : (actionId === 'action1' ? 'LMB' : 'RMB');
    return text.replace('Left Click', 'LMB').replace('Right Click', 'RMB').replace('Middle Click', 'MMB');
  }

  function inputChip(slot) {
    const chip = document.createElement('span');
    chip.className = 'loadout-input loadout-input-' + slot.press;
    const glyph = document.createElement('span');
    glyph.className = 'loadout-glyph';
    glyph.textContent = inputGlyph(slot.input);
    const color = window.ActionPromptUI?.actionPromptColor?.(slot.input); // Same hue as the HUD action arch button.
    if (color) glyph.style.setProperty('--loadout-input-color', color);
    const press = document.createElement('span');
    press.className = 'loadout-press';
    press.textContent = slot.press === 'hold' ? 'HOLD' : 'TAP';
    chip.append(glyph, press);
    chip.title = (slot.input === 'combatInput' ? 'Combat Input' : slot.input === 'action1' ? 'Action 1' : 'Action 2') + ' · ' + (slot.press === 'hold' ? 'hold' : 'tap');
    return chip;
  }

  function abilityLabel(abilityId) {
    return abilityId ? (window.Combat.abilities.get(abilityId)?.label || abilityId) : 'Empty';
  }

  function abilityBlurb(abilityId) {
    const text = window.Combat.quickAttackData?.TECHNIQUES?.[abilityId]?.bonusText; // Quick Attacks describe their own trigger condition.
    return text ? 'Strong when ' + String(text).replace(/^bonus:\s*/i, '') + '.' : '';
  }

  // Five pips for an ability's chosen mastery ranks, plus a marker when a
  // rank is open and affordable right now.
  function masteryPips(toolKey, abilityId) {
    const wrap = document.createElement('span');
    wrap.className = 'loadout-pips';
    const progression = window.CombatProgression;
    if (!abilityId || !progression?.getLevelState) return wrap;
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;
    let chosen = 0, upgradable = false;
    for (let level = 1; level <= 5; level++) {
      const state = progression.getLevelState(toolKey, abilityId, level);
      const pip = document.createElement('span');
      pip.className = 'loadout-pip' + (state === 'chosen' ? ' on' : state === 'available' ? ' open' : '');
      if (state === 'chosen') chosen++;
      if (state === 'available') {
        const cost = progression.selectionCost?.(toolKey, abilityId, level) ?? progression.moteCostForLevel?.(level) ?? Infinity;
        if (motes >= cost) upgradable = true;
      }
      wrap.appendChild(pip);
    }
    wrap.title = `Mastery ${chosen}/5` + (upgradable ? ' · upgrade available' : '');
    if (upgradable) {
      const badge = document.createElement('span');
      badge.className = 'loadout-upgrade-badge';
      badge.textContent = '▲';
      wrap.appendChild(badge);
    }
    return wrap;
  }

  function masteryAbilityFor(slot, abilityId, mode) {
    return mode === 'mounted' && slot.id === 'tap1'
      ? (window.Combat.deps?.currentComboAbilityId?.() || 'swingCombo')
      : abilityId; // Mounted Strike deliberately borrows the existing Combo mastery levels and bonuses.
  }

  function loadoutDebugState() {
    const companion = window.StableAnimalProgression?.activeEntryForRole?.('companion'); // Active Stable identity and build for mobile debugging.
    return {
      companionMasteries: companion ? { id: companion.id, kind: companion.kind, level: companion.level, rank: window.AnimalAttackMastery?.rankFor?.(companion), choices: companion.companionMasteries || {} } : null,
      weaponKey: window.Combat.deps?.currentWeaponKey?.() || 'none',
      loadout: window.Combat.loadout.get?.(displayedMode || 'auto') || null,
      loadoutMode: displayedMode || 'auto',
      loadoutSubtab: activeSubtab,
      loadoutPage: activePage,
      selectedSlot,
      battleTactic: window.BattleTactics?.debugSnapshot?.() || null, // Mobile diagnostics use the runtime tactic state.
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
      devComboUnlock: window.TechniqueScrolls?.isDevComboUnlockActive?.() === true,
      lastComboManeuver: window.Combat.comboData?.lastManeuver || null,
      rangedMasteries: (() => { const key = window.RangedWeapons?.equippedRangedKey?.(); return key ? { key, attack: window.CombatProgression?.getRangedEffects?.(key, 'rangedAttack') || null, headshot: window.CombatProgression?.getRangedEffects?.(key, 'rangedHeadshot') || null } : null; })(), // Existing mobile-copyable debug snapshot.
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
    if (!window.CombatProgression?.getUnlockedLevel?.(itemKey, 'rangedAttack') && Object.values(view.loadout.basicEffects || {}).some(Boolean)) {
      const legacy = document.createElement('div'); // Explain former basic-ammo effects in older builds.
      legacy.className = 'loadout-slot-combo-note';
      legacy.textContent = 'Saved basic-ammo effects remain active until you choose your first Attack Mastery.';
      pane.appendChild(legacy);
    }

    for (const [abilityId, titleText, description] of [
      ['rangedAttack', 'Attack Mastery', 'Applies to every landed shot, including headshots and special ammunition.'],
      ['rangedHeadshot', 'Headshot Mastery', 'Additional conditional effects only on successful headshots.'],
    ]) {
      const section = document.createElement('div');
      section.className = 'loadout-slot';
      const heading = document.createElement('div');
      heading.className = 'settings-name';
      heading.textContent = titleText;
      const detail = document.createElement('div');
      detail.className = 'settings-desc';
      detail.textContent = description;
      section.append(heading, detail);
      renderLevelPicker(section, itemKey, abilityId);
      pane.appendChild(section);
    }
    for (const rank of [2, 4]) {
      const card = document.createElement('div');
      card.className = 'loadout-slot ranged-rank-card' + (view.mastery < rank ? ' ranged-rank-locked' : '');
      const label = document.createElement('div');
      label.className = 'settings-label';
      const name = document.createElement('div');
      name.className = 'settings-name';
      name.textContent = `Rank ${rank}: Special Ammo Slot ${rank / 2}`;
      const desc = document.createElement('div');
      desc.className = 'settings-desc';
      desc.textContent = view.mastery < rank
        ? `Unlocks at ${weaponLabel} Mastery ${rank}.`
        : 'Free unlocked ammo choice; one shared charge is spent per volley.';
      label.append(name, desc);
      card.appendChild(label);

      const select = document.createElement('select');
      select.className = 'settings-select ranged-loadout-select';
      select.id = 'combatRangedLoadout_' + rank;
      select.disabled = view.mastery < rank;
      for (const ammo of Object.values(ranged.SPECIAL_AMMO_TYPES).filter(entry => view.unlockedSpecialAmmo.includes(entry.id))) {
        const option = document.createElement('option');
        option.value = ammo.id; option.textContent = `${ammo.icon} ${ammo.label}`; option.title = ammo.desc;
        if (view.loadout.specialSlots[rank] === ammo.id) option.selected = true;
        select.appendChild(option);
      }
      select.addEventListener('change', () => { ranged.setSpecialSlot(itemKey, rank, select.value); render(select.id); });
      card.appendChild(select);
      const selectedAmmo = Object.values(ranged.SPECIAL_AMMO_TYPES).find(ammo => ammo.id === select.value) || ranged.SPECIAL_AMMO_TYPES[view.loadout.specialSlots[rank]];
      if (selectedAmmo?.desc) {
        const ammoDescription = document.createElement('div'); // Native option tooltips are not touch or controller accessible.
        ammoDescription.className = 'settings-desc';
        ammoDescription.dataset.compendiumOrigin = `ammo:${itemKey}:${rank}:${selectedAmmo.id}`;
        ammoDescription.textContent = selectedAmmo.desc;
        card.appendChild(ammoDescription);
      }
      pane.appendChild(card);
    }
    const es = window.EnchantmentSystem;
    if (es?.rangedKey) es.renderLoadoutUI?.(pane, es.rangedKey(itemKey));
  }

  function renderLevelPicker(container, toolKey, abilityId) {
    // Name, effect, the actual numbers on this weapon, and where the lesson comes from.
    function appendOptionText(btn, toolKey, abilityId, option, cost, lockedText, found) {
      const name = document.createElement('div');
      name.className = 'loadout-option-name';
      name.textContent = `${option.label} · ${cost}◆`;
      const desc = document.createElement('div');
      desc.className = 'loadout-option-desc';
      const numbers = window.CombatProgression.describeNumbers?.(toolKey, abilityId, option);
      desc.textContent = option.desc + (option.numericLabel ? ` Effect: ${option.numericLabel}.` : '') + (numbers ? ` On this weapon: ${numbers}.` : '') + lockedText + (found ? ` Found: ${found}.` : '');
      btn.append(name, desc);
    }

    function appendUndiscovered(panel, hidden) {
      for (const [found, count] of hidden) {
        const line = document.createElement('div');
        line.className = 'loadout-option-desc';
        line.textContent = `${count} undiscovered ${count === 1 ? 'mastery' : 'masteries'} — find in: ${found}.`;
        panel.appendChild(line);
      }
    }

    const weaponType = window.Combat.deps?.weaponDamageTypeForTool?.(toolKey) || 'sharp';
    const tree = window.CombatProgression.getTreeForTool?.(toolKey, abilityId) || window.CombatProgression.getTree(abilityId, weaponType);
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
            const cost = progression.secondarySelectionCost?.(toolKey, abilityId, level) ?? progression.moteCostForLevel(level);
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
            label.textContent = chosen?.option.label || (state === 'chosen' && cost === 0 ? 'Choose replacement · Free' : '') || (state === 'available' ? (motes >= cost ? 'Choose · ' + cost + '◆' : 'Need ' + cost + '◆') : 'Locked');
            btn.append(rankLabel, label);
            btn.addEventListener('click', () => {
              expandedFor = expandedFor?.secondary && expandedFor.abilityId === abilityId && expandedFor.level === level ? null : { abilityId, level, secondary: true };
              render();
            });
            row.appendChild(btn);
          }
          secondaryPanel.appendChild(row);
          if (expandedFor?.secondary && expandedFor.abilityId === abilityId) {
            const level = expandedFor.level, cost = progression.secondarySelectionCost?.(toolKey, abilityId, level) ?? progression.moteCostForLevel(level);
            const state = progression.secondaryLevelState(toolKey, abilityId, level);
            const donor = progression.getSecondaryQuickAttack(toolKey, abilityId);
            const hidden = new Map();
            const choices = document.createElement('div');
            choices.className = 'loadout-options';
            for (const entry of progression.secondaryRows(toolKey, abilityId, level)) {
              const found = progression.provenanceFor?.(weaponType, level, entry.option.effectId)?.text;
              if (progression.isOptionDiscovered && !progression.isOptionDiscovered(toolKey, donor, level, entry.index)) {
                hidden.set(found, (hidden.get(found) || 0) + 1);
                continue;
              }
              const btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'loadout-option-btn';
              btn.id = `mastery-${toolKey}-${abilityId}-secondary-${level}-option-${entry.index}`;
              btn.setAttribute('data-ctrl-inspect', '');
              if (entry.chosen) btn.setAttribute('data-picker-current', '');
              btn.disabled = !entry.learned || motes < cost || !['available', 'chosen'].includes(state);
              if (!entry.learned) { btn.style.filter = 'grayscale(1)'; btn.style.opacity = '0.45'; }
              appendOptionText(btn, toolKey, donor, entry.option, cost, entry.learned ? '' : ' Read the matching Mastery Tablet or Scroll to unlock.', entry.learned ? null : found);
              btn.addEventListener('click', () => {
                if (progression.chooseSecondaryMastery(toolKey, abilityId, level, entry.index)) expandedFor = null;
                render();
              });
              choices.appendChild(btn);
            }
            appendUndiscovered(choices, hidden);
            masteryPicker = masteryPickerSpec(toolKey, abilityId, level, true, masteryRankStrip(row, abilityId, true), choices);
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
      const hidden = new Map(); // Undiscovered choices are only counted, per place they can be found.
      options.forEach((option, idx) => {
        const lessonTypes = progression.lessonTypesForOption?.(toolKey, abilityId, expandedFor.level, idx) || [weaponType];
        const found = progression.provenanceFor?.(lessonTypes[0], expandedFor.level, option.effectId)?.text;
        if (progression.isOptionDiscovered && !progression.isOptionDiscovered(toolKey, abilityId, expandedFor.level, idx)) {
          hidden.set(found, (hidden.get(found) || 0) + 1);
          return;
        }
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'loadout-option-btn';
        btn.id = `mastery-${toolKey}-${abilityId}-${expandedFor.level}-option-${idx}`;
        btn.setAttribute('data-ctrl-inspect', '');
        const learned = progression.isOptionUnlocked(toolKey, abilityId, expandedFor.level, idx); // Found-but-unread lessons stay visible and cannot spend motes.
        btn.disabled = !learned || motes < cost || !['chosen', 'available'].includes(state);
        if (!learned) { btn.style.filter = 'grayscale(1)'; btn.style.opacity = '0.45'; }
        appendOptionText(btn, toolKey, abilityId, option, cost, learned ? '' : ` Read a ${lessonTypes.join(' or ')} Mastery ${expandedFor.level} Tablet or Scroll to unlock.`, learned ? null : found); // Usable choices need no directions.
        btn.addEventListener('click', () => {
          progression.choose(toolKey, abilityId, expandedFor.level, idx);
          expandedFor = null;
          render();
        });
        panel.appendChild(btn);
      });
      appendUndiscovered(panel, hidden);
      masteryPicker = masteryPickerSpec(toolKey, abilityId, expandedFor.level, false, masteryRankStrip(levels, abilityId, false), panel);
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
    window.PickingPatternGameUI?.mount(pane, () => render()); // Player-authored patterns: editor and JSON import.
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

  function render(preferredFocusId = null) {
    const pane = document.getElementById('combatLoadoutPane');
    if (!pane) return;
    const requestedFocusId = typeof preferredFocusId === 'string' ? preferredFocusId : null; // Used to ignore CustomEvent objects when render is registered directly as an event listener.
    const restoreFocusId = requestedFocusId || focusedLoadoutControlId(pane); // Used to keep repeated controller swaps on the same slot instead of snapping focus back to the menu header.
    const previousScroll = pane.scrollTop; // Only the left loadout list scrolls; rerenders retain its scroll position while the right preview remains fixed.
    pane.innerHTML = '';
    masteryPicker = null; // Rebuilt below if a mastery rank is still being chosen.
    const loadoutRoot = document.getElementById('mpLoadout'); // Non-weapon tabs use the full pane and suspend the weapon viewport.
    pane.setAttribute('aria-label',activeSubtab === 'companion' ? 'Companion attack masteries' : activeSubtab === 'instrument' ? 'Instrument patterns' : 'Weapon attacks and enchantment settings');
    loadoutRoot?.classList.toggle('instrument-subtab',activeSubtab === 'instrument');
    loadoutRoot?.classList.toggle('companion-subtab',activeSubtab === 'companion');
    const subtabs = document.createElement('div');
    subtabs.className = 'loadout-subtabs';
    subtabs.setAttribute('role','group');
    subtabs.setAttribute('aria-label','Loadout category');
    for (const [id,label] of [['weapon','Weapon'],['instrument','Instrument'],['companion','Companion']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'loadout-subtab-btn';
      button.id = 'loadoutSubtab_' + id;
      button.textContent = label;
      button.setAttribute('aria-pressed',String(activeSubtab === id));
      button.addEventListener('click', () => { activeSubtab = id; pane.scrollTop = 0; render(button.id); });
      subtabs.appendChild(button);
    }
    pane.appendChild(subtabs);
    if (activeSubtab === 'companion') {
      syncMasteryPicker();
      renderCompanionLoadout(pane);
      pane.scrollTop = previousScroll;
      restoreLoadoutControlFocus(pane,restoreFocusId);
      return;
    }
    if (activeSubtab === 'instrument') {
      syncMasteryPicker();
      renderInstrumentLoadout(pane);
      restoreLoadoutControlFocus(pane,restoreFocusId);
      return;
    }

    const mode = displayedMode || (window.Combat.loadout.isMounted?.() ? 'mounted' : 'foot'); // Defaults to the actual mounted state; manually selectable off the saddle.
    displayedMode = mode;
    // Everything below (Quick Attack/Held picks, and every ability's own
    // upgrade tree) is scoped to this one tool instance — see combat-
    // loadout.js/combat-progression.js.
    const toolKey = window.Combat.deps?.currentWeaponKey?.() || 'none';
    const weaponLabel = window.Combat.deps?.currentWeaponLabel?.() || 'No weapon equipped';

    const pages = document.createElement('div'); // Second-level tabs keep each weapon concern on its own short page.
    pages.className = 'loadout-pages';
    pages.setAttribute('role', 'group');
    pages.setAttribute('aria-label', 'Weapon loadout page');
    for (const [id, label] of WEAPON_PAGES) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'loadout-page-btn';
      button.id = 'loadoutPage_' + id;
      button.textContent = label;
      button.setAttribute('aria-pressed', String(activePage === id));
      button.addEventListener('click', () => { activePage = id; expandedFor = null; pane.scrollTop = 0; render(button.id); });
      pages.appendChild(button);
    }
    pane.appendChild(pages);

    const page = document.createElement('div');
    page.className = 'loadout-page';
    page.dataset.loadoutPage = activePage;
    pane.appendChild(page);
    if (activePage === 'enchant') renderEnchantmentPage(page, toolKey);
    else if (activePage === 'ranged') renderRangedPage(page);
    else if (activePage === 'stats') renderStatsPage(page, toolKey, weaponLabel);
    else renderAbilitiesPage(page, toolKey, weaponLabel, mode);

    pane.scrollTop = previousScroll; // Changing an attack or enchantment must not jump the scrollable left half back to its top.
    window.CombatLoadoutWeaponPreview?.sync?.(toolKey, weaponLabel); // Never recreates the persistent 3D right-hand viewport for a same-weapon rerender.
    restoreLoadoutControlFocus(pane, restoreFocusId);
    if (scrollDetailIntoView) {
      scrollDetailIntoView = false;
      try { pane.querySelector('.loadout-detail')?.scrollIntoView?.({ block: 'nearest' }); } catch (_) {}
    }
    syncMasteryPicker();
  }

  // Mastery choices open in the shared picker with the attack and rank pinned,
  // rather than unfolding under the rank row and pushing it off screen.
  function syncMasteryPicker() {
    if (masteryPicker) window.FocusPicker?.open(masteryPicker);
    else window.FocusPicker?.close('loadout-mastery');
  }

  function masteryPickerSpec(toolKey, abilityId, level, secondary, strip, options) {
    const progression = window.CombatProgression;
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;
    const cost = secondary ? (progression.secondarySelectionCost?.(toolKey, abilityId, level) ?? progression.moteCostForLevel(level))
      : progression.selectionCost?.(toolKey, abilityId, level) ?? progression.moteCostForLevel(level);
    const state = secondary ? progression.secondaryLevelState(toolKey, abilityId, level) : progression.getLevelState(toolKey, abilityId, level);
    const status = state === 'mastery-locked' ? `needs weapon Mastery ${level}`
      : state === 'chosen' || state === 'available' ? (motes < cost ? 'not enough Motes' : 'choose one') : 'choose the earlier rank first';
    const track = abilityId.endsWith('Finisher') ? `${abilityLabel(abilityId.slice(0, -8))} finisher` : abilityLabel(abilityId);
    return {
      key: 'loadout-mastery',
      owner: document.getElementById('combatLoadoutPane'),
      title: `${track} · ${secondary ? 'Secondary ' : ''}Mastery Lv${level}`,
      subtitle: `${window.Combat.deps?.currentWeaponLabel?.() || 'Weapon'} · costs ${cost}◆, you have ${motes}◆ · ${status}`,
      returnFocusId: `mastery-${toolKey}-${abilityId}-${secondary ? 'secondary-' : ''}${level}`,
      onClose: () => { expandedFor = null; masteryPicker = null; },
      context: el => el.appendChild(strip),
      body: el => el.appendChild(options),
    };
  }

  // Rank strip pinned in the picker: shows what every rank holds and switches ranks without closing.
  function masteryRankStrip(row, abilityId, secondary) {
    const strip = document.createElement('div');
    strip.className = 'loadout-levels';
    Array.from(row.children).forEach((source, index) => {
      const level = index + 1;
      const button = document.createElement('button');
      button.type = 'button';
      button.id = source.id + '-rank';
      button.className = source.className + (expandedFor.level === level ? ' viewing' : '');
      button.setAttribute('aria-pressed', String(expandedFor.level === level));
      button.innerHTML = source.innerHTML;
      if (expandedFor.level === level) button.setAttribute('data-picker-current', '');
      button.addEventListener('click', () => { expandedFor = secondary ? { abilityId, level, secondary: true } : { abilityId, level }; render(button.id); });
      strip.appendChild(button);
    });
    return strip;
  }

  function isCustomizableCombo(slot, abilityId, mode, toolKey) {
    return mode === 'foot' && slot.id === 'tap1' && toolKey !== 'none'
      && (abilityId === 'swingCombo' || abilityId === 'pokeCombo') && !!window.ComboManeuvers && !!window.Combat.loadout.setComboManeuver;
  }

  function renderComboChoices(detail, toolKey) {
    const catalog = window.ComboManeuvers, loadout = window.Combat.loadout; // Canonical role validation and persistence remain in the loadout.
    const choices = loadout.getComboManeuvers(toolKey); // Resolve the currently equipped stages once for rendering.
    const labels = ['Opener', 'Follow-up', 'Finisher']; // Existing role order is shared with the catalog.
    const note = document.createElement('div');
    note.className = 'loadout-slot-combo-note';
    note.textContent = 'Choose one maneuver per stage. Manuals unlock maneuvers for every compatible weapon; each weapon remembers its own combo.';
    detail.appendChild(note);
    const techniques = window.TechniqueScrolls; // Real ownership remains separate from developer availability.
    const devActive = techniques?.isDevComboUnlockActive?.() === true;
    if (window.Combat.deps?.isDevMode?.() && techniques?.setDevComboUnlock) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.id = 'combatLoadoutDevComboUnlock';
      toggle.className = 'ii-btn';
      toggle.textContent = 'Dev: Unlock all combo maneuvers · ' + (devActive ? 'On' : 'Off');
      toggle.setAttribute('aria-pressed', String(devActive));
      toggle.addEventListener('click', () => {
        if (techniques.setDevComboUnlock(!techniques.isDevComboUnlockActive())) render(toggle.id);
      });
      detail.appendChild(toggle);
      if (devActive) {
        const hint = document.createElement('div');
        hint.className = 'loadout-slot-combo-note';
        hint.textContent = 'Temporary test access. Manual discoveries still count; unlearned equipped maneuvers revert when disabled.';
        detail.appendChild(hint);
      }
    }
    catalog.roles.forEach((role, index) => {
      const slot = document.createElement('div');
      slot.className = 'loadout-slot';
      const label = document.createElement('label');
      label.className = 'settings-name';
      label.textContent = labels[index];
      const select = document.createElement('select');
      select.id = 'combatLoadoutCombo_' + role;
      select.className = 'settings-select';
      select.style.flex = '1 1 0';
      select.style.minWidth = '0';
      select.setAttribute('data-ctrl-skip', ''); // Controller focus belongs to the two explicit arrows.
      select.setAttribute('data-no-select-stepper', ''); // Prevent the global controller helper from adding duplicate arrows.
      select.setAttribute('aria-label', labels[index]);
      label.htmlFor = select.id;
      const available = []; // Cycle learned or explicitly dev-enabled maneuvers; locked ones remain visible.
      for (const def of catalog.list(role)) {
        const learned = def.isDefault || techniques?.isUnlocked?.(def.id) === true;
        const usable = learned || techniques?.isComboManeuverAvailable?.(def.id) === true; // Dev-only choices are usable but never displayed as genuinely learned.
        const option = document.createElement('option');
        option.value = def.id;
        option.disabled = !usable;
        option.textContent = def.label + (def.impacts.length > 1 ? ' · ' + def.impacts.length + ' hits' : '') + (def.geometry === 'circle' ? ' · AoE' : '') + (!learned ? (usable ? ' · Dev' : ' · 🔒') : '');
        select.appendChild(option);
        if (usable) available.push(def.id);
      }
      select.value = choices[index];
      function choose(id, source, focusId) {
        const before = loadout.getComboManeuvers(toolKey)[index]; // Read the latest saved selection, including repeated controller presses.
        if (id === before || !available.includes(id)) { select.value = before; return; }
        const changed = loadout.setComboManeuver(role, id, toolKey);
        lastLoadoutControlChange = {slotId:'tap1',role,source,before,after:changed?id:before,changed:!!changed,weaponKey:toolKey,mode:'foot',at:Date.now()};
        if (changed) render(focusId); // Preserve the pressed control, scroll position and persistent weapon preview.
        else select.value = before; // Canonical validation may reject a stale UI selection.
      }
      select.addEventListener('change', () => choose(select.value, 'combo-select', select.id));
      const controls = document.createElement('div');
      controls.style.display = 'flex';
      controls.style.alignItems = 'center';
      controls.style.gap = '4px';
      const makeArrow = (direction, suffix, symbol) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ii-btn';
        button.id = select.id + suffix;
        button.textContent = symbol;
        button.style.flex = '0 0 auto';
        button.setAttribute('aria-label', (direction < 0 ? 'Previous ' : 'Next ') + labels[index] + ' maneuver');
        button.disabled = available.length < 2;
        button.addEventListener('click', () => {
          if (available.length < 2) return;
          const current = available.indexOf(loadout.getComboManeuvers(toolKey)[index]);
          const next = current < 0 ? (direction < 0 ? available.length - 1 : 0) : (current + direction + available.length) % available.length;
          choose(available[next], direction < 0 ? 'combo-prev' : 'combo-next', button.id);
        });
        return button;
      };
      controls.append(makeArrow(-1, '_prev', '◀'), select, makeArrow(1, '_next', '▶'));
      const tradeoff = document.createElement('div'); // The selected maneuver's tactical role remains visible on mobile and controller.
      tradeoff.className = 'settings-desc';
      const def = catalog.get(choices[index]);
      tradeoff.textContent = def ? 'Benefit: ' + def.benefit + ' Drawback: ' + def.drawback : '';
      slot.append(label, controls, tradeoff);
      detail.appendChild(slot);
    });
  }

  function renderAbilitiesPage(page, toolKey, weaponLabel, mode) {
    const mastery = window.Combat.deps?.toolMasteryLevel?.(toolKey) ?? 0;
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;
    const header = document.createElement('div'); // One compact line: what is equipped, its mastery and spendable motes.
    header.className = 'loadout-header';
    const summary = document.createElement('div');
    summary.className = 'loadout-header-summary';
    const weaponName = document.createElement('span');
    weaponName.className = 'loadout-header-weapon';
    weaponName.textContent = weaponLabel;
    const stats = document.createElement('span');
    stats.className = 'loadout-header-stats';
    stats.textContent = `Mastery ${mastery}/5 · ${motes}◆`;
    stats.title = `Weapon Mastery ${mastery}/5 · ${motes} Motes of Prowess`;
    summary.append(weaponName, stats);
    const contextPicker = document.createElement('div'); // Lets players prepare mount abilities while dismounted without changing gameplay equipment.
    contextPicker.className = 'loadout-mode-toggle';
    for (const [context, label] of [['foot', 'On Foot'], ['mounted', 'Mounted']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'loadout-page-btn';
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
    header.append(summary, contextPicker);
    page.appendChild(header);

    const slots = mode === 'mounted' ? MOUNTED_SLOTS : [...SLOTS, TACTIC_SLOT]; // Mounted abilities retain their original four tiles.
    if (selectedSlot && !slots.some(slot => slot.id === selectedSlot)) selectedSlot = null;
    const grid = document.createElement('div'); // 2×2: rows are Action 1 / Action 2, columns are Tap / Hold.
    grid.className = 'loadout-grid';
    for (const slot of slots) {
      const tactic = slot === TACTIC_SLOT; // Character-wide selection never enters the weapon loadout API.
      const abilityId = tactic ? window.BattleTactics?.selected?.() : window.Combat.loadout.getSlot(slot.id, mode);
      const label = tactic ? (window.BattleTactics?.TACTICS?.[abilityId]?.label || 'None') : abilityLabel(abilityId);
      const customCombo = isCustomizableCombo(slot, abilityId, mode, toolKey);
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.id = 'combatLoadoutTile_' + slot.id;
      tile.className = 'loadout-tile' + (selectedSlot === slot.id ? ' selected' : '') + (slot.readOnly && !customCombo ? ' readonly' : '') + (abilityId ? '' : ' empty');
      if (tactic) tile.style.gridColumn = '1 / -1'; // Full-width fifth tile within the existing two-column grid.
      tile.setAttribute('aria-pressed', String(selectedSlot === slot.id));
      const body = document.createElement('span');
      body.className = 'loadout-tile-body';
      const category = document.createElement('span');
      category.className = 'loadout-tile-cat';
      category.textContent = slot.name + (slot.readOnly && !customCombo ? ' · 🔒' : '');
      const name = document.createElement('span');
      name.className = 'loadout-tile-name';
      const comboIds = customCombo ? window.Combat.loadout.getComboManeuvers(toolKey) : []; // Use resolved selections for the tile's compact summary.
      const customized = comboIds.some((id,i) => id !== window.ComboManeuvers.defaults[i]);
      name.textContent = customCombo ? (customized ? 'Custom combo' : 'Standard combo') : label;
      if (customCombo) name.title = comboIds.map(id => window.ComboManeuvers.get(id)?.label).filter(Boolean).join(' → ');
      body.append(category, name);
      if (tactic) {
        const note = document.createElement('span'); // Shows whether the equipped weapon can activate the selected tactic.
        note.className = 'loadout-slot-combo-note';
        note.textContent = abilityId && !window.BattleTactics?.eligibility?.(abilityId, toolKey) ? 'Incompatible equipped weapon' : 'Character-wide · On foot';
        body.appendChild(note);
      } else body.appendChild(masteryPips(toolKey, masteryAbilityFor(slot, abilityId, mode)));
      tile.append(inputChip(slot), body);
      tile.setAttribute('aria-label', `${tile.querySelector('.loadout-input').title}: ${slot.name}, ${name.textContent}`);
      tile.addEventListener('click', () => {
        selectedSlot = selectedSlot === slot.id ? null : slot.id;
        expandedFor = null;
        scrollDetailIntoView = !!selectedSlot;
        render(tile.id);
      });
      grid.appendChild(tile);
    }
    page.appendChild(grid);

    const techniqueStatus = document.createElement('div'); // Filled by technique-scrolls.js with the learned/total technique count.
    techniqueStatus.className = 'loadout-slot-combo-note';
    techniqueStatus.dataset.techniqueStatusSlot = '1';
    page.appendChild(techniqueStatus);

    const slot = slots.find(entry => entry.id === selectedSlot);
    if (!slot) {
      const hint = document.createElement('div');
      hint.className = 'loadout-detail-hint';
      hint.textContent = 'Select a slot to swap its technique and spend Motes on its mastery.';
      page.appendChild(hint);
      return;
    }
    renderSlotDetail(page, slot, toolKey, mode);
  }

  function renderSlotDetail(page, slot, toolKey, mode) {
    const tactic = slot === TACTIC_SLOT; // Tactics use the same detail shell, but no weapon mastery.
    const abilityId = tactic ? window.BattleTactics?.selected?.() : window.Combat.loadout.getSlot(slot.id, mode);
    const detail = document.createElement('div');
    detail.className = 'loadout-detail';
    const head = document.createElement('div');
    head.className = 'loadout-detail-head';
    const titles = document.createElement('div');
    titles.className = 'loadout-detail-titles';
    const slotName = document.createElement('div');
    slotName.className = 'loadout-tile-cat';
    slotName.textContent = `${slot.input === 'combatInput' ? 'Combat Input' : slot.input === 'action1' ? 'Action 1' : 'Action 2'} ${slot.press === 'hold' ? 'Hold' : 'Tap'} · ${slot.name}`;
    const abilityName = document.createElement('div');
    abilityName.className = 'loadout-detail-name';
    abilityName.textContent = tactic ? (window.BattleTactics?.TACTICS?.[abilityId]?.label || 'None') : abilityLabel(abilityId);
    titles.append(slotName, abilityName);
    head.append(inputChip(slot), titles);
    detail.appendChild(head);

    const desc = document.createElement('div');
    desc.className = 'settings-desc';
    desc.textContent = [slot.desc, tactic ? window.BattleTactics?.TACTICS?.[abilityId]?.description : abilityBlurb(abilityId)].filter(Boolean).join(' ');
    detail.appendChild(desc);
    if (tactic) {
      renderTacticChoices(detail, abilityId, toolKey);
      page.appendChild(detail);
      return;
    }

    const swapTitle = document.createElement('div');
    swapTitle.className = 'loadout-detail-section';
    const customCombo = isCustomizableCombo(slot, abilityId, mode, toolKey);
    swapTitle.textContent = customCombo ? 'Customize combo' : slot.readOnly ? 'Technique' : 'Swap technique';
    detail.appendChild(swapTitle);
    if (customCombo) {
      renderComboChoices(detail, toolKey);
    } else if (slot.readOnly) {
      const note = document.createElement('div');
      note.className = 'loadout-slot-combo-note';
      note.textContent = slot.note;
      detail.appendChild(note);
    } else {
      const abilities = abilitiesForSlot(slot.id); // Only learned techniques of this slot's category.
      const choices = document.createElement('div');
      choices.className = 'loadout-choices';
      for (const ability of abilities) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.id = `combatLoadoutChoice_${slot.id}_${ability.id}`;
        choice.className = 'loadout-choice' + (ability.id === abilityId ? ' equipped' : '');
        choice.setAttribute('aria-pressed', String(ability.id === abilityId));
        choice.textContent = (ability.id === abilityId ? '✓ ' : '') + ability.label;
        const blurb = abilityBlurb(ability.id);
        if (blurb) choice.title = blurb;
        choice.addEventListener('click', () => {
          if (ability.id !== window.Combat.loadout.getSlot(slot.id, displayedMode || 'auto')) setSlotChoice(slot.id, ability.id, 'choice', choice.id);
        });
        choices.appendChild(choice);
      }
      if (!abilities.length) {
        const none = document.createElement('div');
        none.className = 'loadout-slot-combo-note';
        none.textContent = 'No techniques learned for this slot yet. Technique Scrolls can reveal new attacks.';
        choices.appendChild(none);
      }
      detail.appendChild(choices);
    }

    const masteryId = masteryAbilityFor(slot, abilityId, mode);
    if (masteryId) {
      const masteryTitle = document.createElement('div');
      masteryTitle.className = 'loadout-detail-section';
      masteryTitle.textContent = `Mastery · ${abilityLabel(masteryId)}`;
      detail.appendChild(masteryTitle);
      renderLevelPicker(detail, toolKey, masteryId);
    }
    if (slot.readOnly && (abilityId === 'swingCombo' || abilityId === 'pokeCombo')) {
      const specialTitle = document.createElement('div'); // Special finisher is an additional mastery track on the SAME automatic combo, not a selectable attack slot.
      specialTitle.className = 'loadout-detail-section';
      specialTitle.textContent = 'Special Finisher Mastery';
      detail.appendChild(specialTitle);
      const specialNote = document.createElement('div');
      specialNote.className = 'loadout-slot-combo-note';
      specialNote.textContent = 'Hit the same enemy with the opener and follow-up, then connect with the finisher. Otherwise the finisher stays normal.';
      detail.appendChild(specialNote);
      renderLevelPicker(detail, toolKey, abilityId + 'Finisher');
    }
    page.appendChild(detail);
  }

  function renderTacticChoices(detail, selectedId, toolKey) {
    const tactics=window.BattleTactics; // Runtime owns learned techniques and weapon compatibility.
    const title=document.createElement('div');
    title.className='loadout-detail-section';title.textContent='Swap battle tactic';detail.appendChild(title);
    const entries=[[null,{label:'None'}],...Object.entries(tactics?.TACTICS||{}).filter(([id,definition])=>definition.implemented&&tactics.isUnlocked(id))]; // Do not reveal undiscovered tactics or unlock sources.
    const picker=document.createElement('div');picker.style.display='flex';picker.style.alignItems='center';picker.style.gap='4px';
    const select=document.createElement('select');select.id='combatLoadoutBattleTactic';select.className='settings-select';select.style.flex='1 1 auto';select.style.minWidth='0';
    select.setAttribute('aria-label','Battle tactic');select.setAttribute('data-ctrl-skip','');select.setAttribute('data-no-select-stepper','');
    for(const [id,definition] of entries){
      const option=document.createElement('option');option.value=id||'';option.textContent=definition.label+(id&&!tactics.eligibility(id,toolKey)?' · Incompatible weapon':'');select.appendChild(option);
    }
    select.value=selectedId||'';select.disabled=entries.length<2;
    const choose=(id,source,focusId)=>{
      if(!tactics||!entries.some(([known])=>known===id)||id===tactics.selected()||!tactics.assign(id))return;
      lastLoadoutControlChange={slotId:TACTIC_SLOT.id,source,before:selectedId,after:tactics.selected(),changed:true,weaponKey:toolKey,mode:'foot',at:Date.now()};render(focusId);
    };
    select.addEventListener('change',()=>choose(select.value||null,'select',select.id));
    const arrow=(delta,suffix,label,symbol)=>{
      const button=document.createElement('button');button.type='button';button.className='ii-btn';button.id=select.id+suffix;button.textContent=symbol;button.setAttribute('aria-label',label);button.disabled=select.disabled;
      button.addEventListener('click',()=>{const current=Math.max(0,entries.findIndex(([id])=>id===tactics.selected()));choose(entries[(current+delta+entries.length)%entries.length][0],'cycle',button.id);});
      return button;
    };
    picker.append(arrow(-1,'-prev','Previous battle tactic','◀'),select,arrow(1,'-next','Next battle tactic','▶'));detail.appendChild(picker);
    if(entries.length===1){const hint=document.createElement('div');hint.className='loadout-slot-combo-note';hint.textContent='No battle tactics learned yet.';detail.appendChild(hint);}
  }

  function renderEnchantmentPage(pane, toolKey) {
    window.EnchantmentSystem?.renderLoadoutUI?.(pane, toolKey); // Base/Flourish slots, planar alignment, Immundanity + diagnostics (js/combat/combat-enchantments.js).
    window.WeaponEnchantmentVFX?.renderControls?.(pane, toolKey); // Enchantment visuals use the loadout's authoritative render path so menu-tab/internal rerenders cannot bypass them.
    if (!pane.childElementCount) {
      const empty = document.createElement('div');
      empty.className = 'loadout-detail-hint';
      empty.textContent = 'Enchantments are still loading.';
      pane.appendChild(empty);
    }
  }

  function renderRangedPage(page) {
    if (window.RangedWeapons?.equippedRangedKey?.()) { renderRangedLoadout(page); return; }
    const empty = document.createElement('div');
    empty.className = 'loadout-detail-hint';
    empty.textContent = 'Equip a ranged weapon in Gear to choose its ammo effects and special ammo slots.';
    page.appendChild(empty);
  }

  function renderStatsPage(page, toolKey, weaponLabel) {
    const mastery = window.Combat.deps?.toolMasteryLevel?.(toolKey) ?? 0;
    const motes = window.Combat.deps?.getMotesOfProwess?.() ?? 0;
    const rows = [['Weapon', weaponLabel], ['Mastery', `${mastery}/5`], ['Motes of Prowess', `${motes}◆`]];
    const proficiency = window.HobunjiMasteryPolicy?.proficiencyForWeapon?.(toolKey); // Read the canonical character-wide weapon family track.
    if (proficiency) {
      const familyProgressText = proficiency.nextThreshold == null ? 'MAX' : `${proficiency.xp}/${proficiency.nextThreshold} XP`; // Shows a clean cap label rather than '300/MAX XP' after rank 5.
      rows.push([`${proficiency.label} Proficiency`, `${proficiency.level}/${proficiency.maxLevel} · ${familyProgressText}`]);
      rows.push(['Mastery XP from kills', `+${Math.round((proficiency.masteryXpMultiplier - 1) * 100)}%`]);
    }
    if (toolKey !== 'none') {
      const stats = window.WeaponShapeStats?.forKey?.(toolKey, window.Combat.deps?.getWeaponDefinition?.(toolKey)); // Live equipped shape modifiers.
      if (stats) {
        rows.push(['Power', `×${stats.power.toFixed(2)}`], ['Speed', `×${stats.speed.toFixed(2)}`],
          ['Stamina efficiency', `×${stats.efficiency.toFixed(2)}`], ['Range', `×${stats.range.toFixed(2)}`],
          ['Attack Power (afflictions)', stats.attackPower.toFixed(0)]);
      }
    }
    const table = document.createElement('div');
    table.className = 'loadout-stats';
    for (const [label, value] of rows) {
      const name = document.createElement('span');
      name.textContent = label;
      const val = document.createElement('span');
      val.className = 'loadout-stats-value';
      val.textContent = value;
      table.append(name, val);
    }
    page.appendChild(table);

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
      page.appendChild(devRow);
    }
  }

  window.CombatLoadoutUI = { render, getMode: () => displayedMode || 'auto', getSubtab: () => activeSubtab, getPage: () => activePage, getSelectedSlot: () => selectedSlot, debugState: loadoutDebugState, copyDebug: copyLoadoutDebug };

  document.addEventListener('DOMContentLoaded', () => {
    render();
    const tab = document.querySelector('.mp-tab[data-mpanel="loadout"]');
    if (tab) tab.addEventListener('click', () => { expandedFor = null; displayedMode = null; activeSubtab = 'weapon'; activePage = 'abilities'; render(); });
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
  script.src = 'js/livestock-item-genotype-persistence.js?v=20261218h5df64a5';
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
  script.src = 'js/compendium-ui.js?v=20261228hab48eba';
  script.async = false;
  script.dataset.hobunjiCompendium = 'true';
  script.onload = () => window.CompendiumUI?.install?.();
  script.onerror = () => window.__farmLog?.('[compendium] failed to load js/compendium-ui.js', 'warn');
  (document.head || document.documentElement).appendChild(script);
})();
