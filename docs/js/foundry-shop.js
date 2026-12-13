// Smith-counter town investment and custom weapon crafting UI.
(function (global) {
  'use strict';
  let deps = null; // Existing smith inventory, gear, and save adapters.
  let selection = { shaft: '', head: '', metal: '' }; // Current builder choices; revalidated against live unlocks each render.
  let previewSerial = 0; // Prevents stale async previews replacing a more recent selection.
  const woodKeys = ['pineLog', 'shadewoodLog']; // Same pooled wood accepted by the town mine investments.
  const count = key => Math.max(0, Number.isFinite(Number(deps?.inventory[key])) ? Number(deps.inventory[key]) : 0); // Missing and malformed stacks never buy anything.
  const woodCount = () => woodKeys.reduce((sum, key) => sum + count(key), 0); // Purchase-time resource total.

  function choices() { return global.ModularWeapons.unlockedParts(deps.UNLOCKED_TOOL_SHAPES, deps.getGearInventory(), deps.TOOL_ITEM_DEFS); }
  function craft(shaft, head, metal) {
    const available = choices(); // Unlocks are checked again rather than trusting select elements.
    const cost = global.ModularWeapons.getConfig().craftCost; // Central foundry labor/material tuning.
    const forgeBars = global.MetalReinforcement.forgeBarCost(cost.bars, metal, deps.METAL_DEFS); // Same metal-independent cost as the standard smith.
    const key = global.ModularWeapons.itemKey(shaft, head, metal); // Ordinary gear key, carrying the full recipe.
    const barKey = deps.metalBarItemKey(metal); // Existing metal-tier material.
    if (!global.TownMine?.hasImprovement('foundry') || !available.shafts.includes(shaft) || !available.heads.includes(head)
      || !deps.VERDIGRIS_METAL_KEYS.includes(metal) || !deps.TOOL_ITEM_DEFS[key]) return { ok: false, message: 'Unlock the foundry and both parts first.' };
    if (global.ModularWeapons.isDisallowed(shaft, head)) return { ok: false, message: 'That head is disallowed on this shaft.' };
    const gear = deps.getGearInventory(); // Gear ownership persists through the ordinary equipment save.
    if (gear?.tools?.[key]) return { ok: false, message: 'You already own this combination in that metal.' };
    if (count('gold') < cost.gold || count(barKey) < forgeBars || woodCount() < cost.wood) return { ok: false, message: 'Not enough bronze, metal bars, or wood.' };
    deps.inventory.gold -= cost.gold;
    deps.inventory[barKey] -= forgeBars;
    let remaining = cost.wood; // Spend pooled logs deterministically without producing negative/missing stacks.
    for (const wood of woodKeys) {
      const take = Math.min(remaining, count(wood)); // Amount taken from this wood species.
      deps.inventory[wood] = count(wood) - take;
      remaining -= take;
      deps.clampInventoryStack(wood);
    }
    deps.clampInventoryStack(barKey);
    if (!gear.tools) gear.tools = {};
    gear.tools[key] = true;
    deps.setToolReinforcement(key, 0); // Newly forged modular weapons also begin unreforged (rank 1).
    deps.saveGearInventory();
    deps.buildInventoryGrid();
    deps.buildEquipmentSlots();
    deps.saveMemberWorldData();
    return { ok: true, message: `Forged ${deps.TOOL_ITEM_DEFS[key].label}!`, itemKey: key };
  }
  function element(tag, text, className = '') {
    const node = document.createElement(tag); // Small DOM helper; text never interpolates imported authoring data as HTML.
    node.textContent = text; node.className = className;
    return node;
  }
  function pick(changed) { // Every picker change shows the builder in the shared preview and rebuilds the menu.
    return value => { global.SmithyItemPreview?.saved('foundry-builder'); changed(value); deps.rerender(); };
  }
  function render(list) {
    if (!deps || !global.TownMine || !global.ModularWeapons) return;
    const status = global.TownMine.improvementStatus('foundry'); // Same authority owns durable investment state and costs.
    if (!status) return;
    const section = element('section', '', 'foundry-section'); // Live investment/builder panel inside the smith menu.
    section.style.cssText = 'padding:12px;border:1px solid #479c89;border-radius:8px;margin-bottom:12px;display:grid;grid-template-columns:minmax(0,1fr);min-width:0;max-width:100%;box-sizing:border-box;gap:10px';
    list.appendChild(section);
    if (!status.built) {
      section.appendChild(element('h3', 'Town Improvement — Foundry'));
      section.appendChild(element('p', "Read Kzubug's foundry proposal in the pile of letters on Father Hunundi's desk."));
      return;
    }
    const config = global.ModularWeapons.getConfig(), available = choices(); // Current manifest plus live smith unlocks.
    if (!available.heads.length || !available.shafts.length) {
      section.appendChild(element('p', 'Unlock a weapon with a modular shaft and a head to begin.'));
      return;
    }
    if (!deps.VERDIGRIS_METAL_KEYS?.length) {
      section.appendChild(element('p', 'No forgeable metal tiers are configured.')); return; // No metal means the preview and price cannot be resolved.
    }
    if (!available.shafts.includes(selection.shaft)) selection.shaft = available.shafts[0];
    const allowedHeads = available.heads.filter(head => !global.ModularWeapons.isDisallowed(selection.shaft, head)); // Shared pair restrictions apply to the menu and purchase validation.
    if (!allowedHeads.includes(selection.head)) selection.head = allowedHeads[0] || '';
    if (!deps.VERDIGRIS_METAL_KEYS.includes(selection.metal)) selection.metal = deps.VERDIGRIS_METAL_KEYS[0];
    const ui = global.SmithyMenuUI; // Shared picture pickers: parts are chosen by their artwork, not a remembered name.
    section.appendChild(element('p', 'Combine an unlocked haft with an unlocked head.', 'foundry-intro'));
    section.appendChild(ui.pictureGrid({ label: '1 · Shaft', items: available.shafts.map(key => ({ key, label: config.shafts[key].label, sprite: config.shafts[key].sprite })),
      value: selection.shaft, onPick: pick(value => { selection.shaft = value; }) }));
    if (!allowedHeads.length) { section.appendChild(element('p', 'No unlocked heads are allowed on this shaft. Choose another shaft.')); return; }
    section.appendChild(ui.pictureGrid({ label: '2 · Head', items: allowedHeads.map(key => ({ key, label: config.heads[key].label, sprite: config.heads[key].sprite,
      note: global.ModularWeapons.weaponDamageType(selection.shaft, key) })), value: selection.head, onPick: pick(value => { selection.head = value; }) }));
    section.appendChild(ui.metalSelect({ label: 'Metal', keys: deps.VERDIGRIS_METAL_KEYS, metals: deps.METAL_DEFS, value: selection.metal,
      optionLabel: key => deps.METAL_DEFS[key].label + (deps.getGearInventory()?.tools?.[global.ModularWeapons.itemKey(selection.shaft, selection.head, key)] ? ' ✓ owned' : ''),
      onChange: pick(value => { selection.metal = value; }) }));
    const item = global.ModularWeapons.itemKey(selection.shaft, selection.head, selection.metal); // Preview and purchase refer to the same saved key.
    const definition = deps.TOOL_ITEM_DEFS[item]; // Registered combined head/haft abilities, including canonical equipment slots and mastery policies.
    const cost = config.craftCost; // Authored new-weapon cost.
    const forgeBars = global.MetalReinforcement.forgeBarCost(cost.bars, selection.metal, deps.METAL_DEFS); // Matches the forge's purchase-time cost.
    const owned = !!deps.getGearInventory()?.tools?.[item]; // One owned weapon per part/material combination, matching normal smithing.
    const shortages = []; // Human-readable missing-resource status below the Forge action, rather than an invisible disabled button.
    if (count('gold') < cost.gold) shortages.push(`${cost.gold - count('gold')} bronze`);
    if (count(deps.metalBarItemKey(selection.metal)) < forgeBars) shortages.push(`${forgeBars - count(deps.metalBarItemKey(selection.metal))} ${deps.METAL_DEFS[selection.metal].label} bars`);
    if (woodCount() < cost.wood) shortages.push(`${cost.wood - woodCount()} wood`);
    section.appendChild(element('p', definition.label, 'foundry-weapon-name')); // The actual forged name is authored grammatically, never as "head / shaft".
    section.appendChild(element('p', `${cost.gold} bronze · ${forgeBars} metal bars · ${cost.wood} wood`, 'foundry-craft-cost')); // Price remains visible even if a disabled action is skipped by controller navigation.
    const button = element('button', owned ? 'Already forged' : 'Forge custom weapon', 'shop-buy-btn foundry-forge-button'); // The main action stays immediately beside the selected recipe, above the tall preview and details.
    button.type = 'button'; button.disabled = owned || shortages.length > 0;
    button.onclick = () => { const result = craft(selection.shaft, selection.head, selection.metal); deps.showToast(result.message, result.ok); deps.rerender(); };
    section.appendChild(button);
    if (owned || shortages.length) section.appendChild(element('p', owned ? 'This exact combination is already in your equipment.' : `To forge, you still need: ${shortages.join(', ')}.`, 'foundry-craft-status'));
    const sharedPreview = global.SmithyItemPreview?.register(section, 'foundry-builder', () => ({
      label: definition.label, sprite: item, options: { targetHex: deps.METAL_DEFS[selection.metal].hex },
      assembly: definition.weaponAssembly?.flail ? definition.weaponAssembly : null, note: 'Newly forged',
    })); // Real shop uses the shared right panel; standalone builder retains its existing inline image.
    if (!sharedPreview) {
    const image = document.createElement('img'); // Cached composition uses exactly the runtime sprite; metal uses the existing recolorer.
    const serial = ++previewSerial; // Ignore older selections resolving after the current one.
    image.alt = 'Custom weapon preview'; image.style.cssText = 'height:clamp(100px,22vh,170px);width:min(100px,100%);object-fit:contain;justify-self:center';
    section.appendChild(image);
    global.ToolMetalRecolor.getRecoloredCanvas(item, { targetHex: deps.METAL_DEFS[selection.metal].hex }).then(canvas => {
      if (serial === previewSerial && image.isConnected) image.src = canvas.toDataURL('image/png');
    }).catch(error => { if (serial === previewSerial && image.isConnected) { image.alt = error.message; deps.showToast(error.message, false); } }); // Ignore an outdated preview failure.
    }
    const donor = config.shafts[selection.shaft].sourceShape; // Explain the donor rules before spending resources.
    const handMode = global.HobunjiHandToolGrips?.weaponHandModeForTool?.(donor) || 'two-hand'; // Shared runtime handedness.
    const weaponDetails = element('details', '', 'foundry-weapon-details'); // Long technical descriptions stay available without pushing the primary action off a phone screen.
    weaponDetails.appendChild(element('summary', 'Weapon details'));
    weaponDetails.appendChild(element('p', `${handMode} · ${definition.dmgType} · Attacks: ${definition.animStyle} · Slots: ${definition.slots.join(', ')} · Grip and idle stance follow ${config.shafts[selection.shaft].label}.`));
    if (definition.slots.some(slot => slot !== 'weapon'))
      weaponDetails.appendChild(element('p', 'This head supplies utility abilities on a tool-worthy haft. Each tool slot uses its existing action-specific Mastery XP source and amount.'));
    if (definition.weaponAssembly?.flail)
      weaponDetails.appendChild(element('p', 'Flexible rope/chain: attached to the haft and head with live swinging physics. ' + (sharedPreview ? 'The shop preview shows the head in its suspended rest pose.' : 'The still image previews the haft; the head is rendered separately while equipped.')));
    section.appendChild(weaponDetails);
    if (!global.SmithyMenuUI.devMode()) return; // Assembly diagnostics are a developer tool; players never see the JSON dump.
    const debug = element('details', '', 'foundry-weapon-diagnostics'); // Console-free mobile diagnostics, opened only on demand.
    debug.appendChild(element('summary', 'Weapon assembly diagnostics'));
    debug.appendChild(element('pre', JSON.stringify({ ...global.ModularWeapons.diagnostics(item), slots: definition.slots, handMode, flail: definition.weaponAssembly?.flail || null, settings: global.ModularWeapons.settings(selection.shaft, selection.head), forgeButton: { present: true, disabled: button.disabled, owned, shortages } }, null, 2)));
    section.appendChild(debug);
  }
  global.FoundryShop = { init: value => { deps = value; }, render, craft, choices };
})(window);
