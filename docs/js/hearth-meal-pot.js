// The household meal pot hangs over a hearth's fire instead of taking a floor tile. It is put on one
// automatically; with two or more hearths, using another hearth offers "Move pot here".
// The pot is a child of the hearth mesh, so it follows the hearth when that is moved, rotated or rebuilt.
(() => {
  'use strict';
  if (window.HearthMealPot) return;

  // Hearth-local placement (see config/furniture-authored/hearth.json): the flames start around y .37 and the
  // stone lintel's underside is at y 1.10, so the pot body sits at y .54–.84 with a bail and rod above it.
  const HANG = { y: 0.42, z: 0.1 };
  const HANGER = [
    { id: 'meal_pot_bail', sx: 0.54, sy: 0.025, sz: 0.035, y: 0.43 },
    { id: 'meal_pot_rod', sx: 0.03, sy: 0.26, sz: 0.03, y: 0.555 },
  ];

  let deps = null; // { hearths(), savedId(), saveId(id), markOutline(mesh), color }
  let pot = null, residentPot = null; // At most one active and one visited household's pot.
  let authored = null, building = false, activeRequested = false, residentHearth = null; // Async loads attach only to the latest requested hearth.

  const list = () => deps?.hearths?.() || [];
  // The chosen hearth while it exists; otherwise the first one, without overwriting the saved choice (furniture
  // hearths appear late while a save is still restoring).
  function current() {
    const hearths = list();
    if (!hearths.length) return null;
    const saved = deps.savedId();
    return hearths.find(hearth => hearth.id === saved) || hearths[0];
  }

  function buildPot(data) {
    const block = data.parts.find(part => part.kind === 'box'); // Reuses the authored leg's material for the iron hanger.
    const hanger = HANGER.map(bar => ({ ...block, id: bar.id, name: bar.id,
      transform: { x: 0, y: bar.y, z: 0, rx: 0, ry: 0, rz: 0, sx: bar.sx, sy: bar.sy, sz: bar.sz } }));
    const group = window.AuthoredFurniture.buildGroup({ ...data, parts: [...data.parts, ...hanger] }, deps.color);
    group.name = 'hearth_meal_pot';
    const body = group.children.find(child => /meal pot/i.test(child.name || ''));
    if (body) deps.markOutline?.(body);
    return group;
  }
  function load() {
    if (building || !window.AuthoredFurniture?.load) return;
    building = true;
    window.AuthoredFurniture.load('mealPot').then(data => {
      if (!data) return;
      authored = data;
      sync(activeRequested);
      syncResident(residentHearth);
    }).catch(error => window.__farmLog?.('[meal pot] ' + error.message, 'warn')).finally(() => { building = false; });
  }
  function place(group, hearth) {
    if (!hearth?.mesh) { group?.parent?.remove(group); return group; }
    if (!group) {
      if (!authored) { load(); return null; }
      group = buildPot(authored);
    }
    if (group.parent !== hearth.mesh) {
      group.position.set(0, HANG.y, HANG.z);
      group.rotation.set(0, 0, 0);
      hearth.mesh.add(group);
    }
    return group;
  }
  function sync(active = true) {
    activeRequested = active;
    pot = place(pot, active ? current() : null);
  }
  function syncResident(hearth) {
    residentHearth = hearth;
    residentPot = place(residentPot, hearth);
  }

  // Adds the pot's buttons to a hearth's ordinary Cook interaction.
  function interactable(hearthId, base, { active, openMeals, extras = () => [] }) {
    if (!active) return base;
    const here = current()?.id === hearthId;
    if (!here && list().length < 2) return base;
    const extra = here ? { icon: '🍲', label: 'Meals', action: 'obj_meal', style: 'secondary', allowed: true }
      : { icon: '🍲', label: 'Move pot here', action: 'obj_pot_here', style: 'secondary', allowed: true };
    return {
      ...base,
      getButtons: () => [...base.getButtons(), extra, ...(here ? extras().map(entry => entry.button) : [])],
      onAction(action) {
        const added = here && extras().find(entry => entry.button.action === action);
        if (added) return added.run();
        if (action === 'obj_meal' && here) { openMeals(); return { ok: true, message: 'Opened the meal pot.' }; }
        if (action === 'obj_pot_here' && !here) {
          deps.saveId(hearthId);
          sync();
          return { ok: true, message: '🍲 The meal pot now hangs over this hearth.' };
        }
        return base.onAction(action);
      },
    };
  }

  function init(injected) { syncResident(null); deps = injected; }

  window.HearthMealPot = { init, sync, syncResident, interactable, current, mesh: () => pot };
})();
