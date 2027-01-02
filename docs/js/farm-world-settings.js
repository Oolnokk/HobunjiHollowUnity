(() => {
  'use strict';
  const config = window.FARM_SPECIALIZATIONS_CONFIG; // Shared creation/runtime configuration.
  let deps = null; // Runtime world/ownership seam; onboarding can use the pure helpers before init.
  function randomName(random = Math.random) {
    const pick = words => words[Math.min(words.length - 1, Math.max(0, Math.floor(random() * words.length)))]; // Selects only authored lore-safe words.
    return pick(config.nameWords.first) + ' ' + pick(config.nameWords.last);
  }
  function normalize(settings = {}) {
    const valid = (role, value) => config.palettes[role].some(entry => entry[1] === value) ? value : config.palettes[role][0][1]; // Rejects painted/arbitrary colors.
    return { stone: valid('stone', settings.stone), wood: valid('wood', settings.wood), log: valid('log', settings.log),
      specialization: Object.hasOwn(config.specializations, settings.specialization) ? settings.specialization : 'grower' };
  }
  function initializeWorld(world, settings) {
    world.farmSettings = normalize(settings);
    world.label = String(world.label || randomName()).trim().slice(0, 40) || randomName();
    const specialization = config.specializations[world.farmSettings.specialization]; // Supplies are added only while constructing a fresh world.
    world.storage = { ...world.storage };
    for (const [key, count] of Object.entries(specialization.storage)) world.storage[key] = (Number(world.storage[key]) || 0) + count;
    world.farmStarterBuildings = [...specialization.buildings];
    return world;
  }
  function read() {
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null'); // Current record is always re-read before an owner mutation.
      const world = meta?.worlds?.find(entry => entry.id === deps?.getPlayerData()?.worldId); // Current world only.
      return { meta, world };
    } catch { return { meta: null, world: null }; }
  }
  function current() { return normalize(read().world?.farmSettings); }
  function barnExteriorOptions() {
    const colors = current(); // Shared barn, nursery and incubator exterior finish contract.
    return { wallStyle: 'logs', logWall: { barkColor: colors.log, overhang: 0 }, farmNaturalColors: { ...colors, preserveLogBark: true } };
  }
  function init(injectedDeps) { deps = injectedDeps; }
  function refreshStructures() { // Also called when a co-op host changed the colors (js/coop-farm-objects.js).
    window.FarmBuildings?.refreshColors?.();
    window.HousePieces?.rebuildStructureMeshes?.();
    window.FarmProduction?.refreshColors?.();
    window.BarnIncubator?.rebuildExteriorAll?.();
    deps?.refreshInteriorColors?.();
  }
  function saveColors(settings) {
    if (!deps?.isFarmOwner()) return { ok: false, message: 'Only the world owner can change building colors.' };
    const { meta, world } = read(); // Fresh authoritative world; never writes an onboarding snapshot.
    if (!world) return { ok: false, message: 'No world selected.' };
    const colors = normalize(settings); // Preserve specialization when editing free cosmetic settings.
    world.farmSettings = { ...current(), stone: colors.stone, wood: colors.wood, log: settings.log === undefined ? current().log : colors.log };
    try { localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta)); }
    catch { return { ok: false, message: 'Could not save building colors.' }; }
    refreshStructures();
    deps.debugLog?.('Farm building colors updated for free, including house and barn interiors.');
    return { ok: true, message: 'Farm building colors updated.' };
  }
  function cloneTintMaterial(material) {
    const copy = material.clone(); // Three.js clones metadata but does not clone shader callbacks; reinstall tint treatment on the private material.
    delete copy.userData.surfaceTintTreatment;
    delete copy.userData.surfaceTintColor;
    return copy;
  }
  function tintMaterial(material, role, colors = current()) {
    if (!material || !colors[role]) return material;
    if (!window.SurfaceTint?.applyGrassLuminance?.(material, colors[role], role === 'wood')) material.color?.set(colors[role]);
    return material;
  }
  function tintInterior(group, colors = current()) {
    if (!group?.traverse) return;
    const copies = new Map(); // Clone shared brick templates once per refresh, retaining sharing within this interior.
    group.traverse(mesh => {
      if (!mesh.isMesh || !mesh.material) return;
      const role = mesh.userData?.farmMaterialRole; // Only tagged wall/floor meshes receive farm colors; furniture remains authored.
      if (!colors[role]) return;
      if (mesh.userData.stackedLogWall && role === 'log') {
        const atlas = window.StackedLogWalls?.materialForColor?.(window.THREE, colors.log, mesh.parent?.userData?.logWall); // Reuse the immutable bark atlas; never tint or clone it.
        if (atlas) mesh.material = atlas;
        return;
      }
      const tint = material => { // Floor materials are created privately; brick template materials must first be isolated.
        if (!material.userData?.farmInteriorTintOwned) {
          if (!copies.has(material)) {
            const copy = cloneTintMaterial(material); // Keeps town and other interiors from sharing the farm's color mutations.
            copy.userData = { ...copy.userData, farmInteriorTintOwned: true };
            copies.set(material, copy);
          }
          material = copies.get(material);
        }
        return tintMaterial(material, role, colors);
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tint) : tint(mesh.material);
    });
  }
  function tintStructure(group, colors = current()) {
    if (!group) return;
    group.traverse(mesh => {
      if (!mesh.isMesh || !mesh.material) return;
      if (colors.preserveLogBark && mesh.userData.stackedLogWall) return; // Barn logs already have the selected bark atlas; never apply the shingle tint.
      let role = mesh.userData.farmMaterialRole; // Semantic roles are assigned by the shared structure builder.
      for (let parent = mesh.parent; parent && parent !== group; parent = parent.parent) if (parent.userData.isWallBricks) role = 'stone';
      if (!colors[role]) return;
      const tint = material => tintMaterial(cloneTintMaterial(material), role, colors); // Clone per structure; wood keeps the named palette value instead of the grass shader's 150% brightness boost.
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tint) : tint(mesh.material);
    });
  }
  function colorSelect(role, selected, id) {
    return `<label>${role === 'stone' ? 'Natural stone' : role === 'log' ? 'Log color' : 'Natural wood'} <select id="${id}">${config.palettes[role].map(([label, color]) => `<option value="${color}"${color === selected ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;
  }
  function renderOwnerControls(container) {
    if (!container || !deps) return;
    const settings = current(); // Owner panel uses exactly the creation palettes.
    const section = document.createElement('div'); // Recreated only when the existing Farm menu renders.
    section.className = 'farm-row'; section.style.flexWrap = 'wrap';
    section.innerHTML = colorSelect('stone', settings.stone, 'farmStoneColor') + colorSelect('wood', settings.wood, 'farmWoodColor') + colorSelect('log', settings.log, 'farmLogColor');
    section.querySelectorAll('select').forEach(select => { select.disabled = !deps.isFarmOwner(); });
    if (deps.isFarmOwner()) {
      const button = document.createElement('button'); // Free owner action, with authorization checked again by saveColors.
      button.className = 'settings-small-btn'; button.textContent = 'Apply colors · Free';
      button.onclick = () => { const result = saveColors({ stone: section.querySelector('#farmStoneColor').value, wood: section.querySelector('#farmWoodColor').value, log: section.querySelector('#farmLogColor').value }); deps.showToast(result.message, result.ok); };
      section.append(button);
    }
    container.append(section);
  }
  window.FarmWorldSettings = { barnExteriorOptions, init, randomName, normalize, initializeWorld, current, read, saveColors, refreshStructures, colorSelect, renderOwnerControls, tintStructure, tintMaterial, tintInterior };
})();
