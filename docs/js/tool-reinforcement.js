// Per-item reforge rank bridge between the character's gear save and
// MetalReinforcement (extracted from game.js). Reforge rank (vertical power) is
// stored per item as { version: 2, rank }; the structural metal is the item's
// own metalKey and never changes. Rank drives BOTH combat damage and work-tool
// efficacy (multiplier); the metal's combat-only specialization lives in
// MetalReinforcement.MATERIAL_PROFILES and is applied by WeaponShapeStats,
// never here. Pre-v2 saves convert on read (and on next write) to the smallest
// rank at least as strong as before.
(function (global) {
  'use strict';

  let deps = null; // { getGear, toolDef(itemKey), metalDefs, metalKeys, save() }

  function init(injected) { deps = injected; }
  const api = () => global.MetalReinforcement || null;
  const metalKeyOf = itemKey => deps?.toolDef?.(itemKey)?.metalKey || null;

  function progress(itemKey) {
    if (!deps || !api()) return null;
    return api().status(metalKeyOf(itemKey), deps.getGear()?.toolReinforcement?.[itemKey], deps.metalDefs, deps.metalKeys) || null;
  }
  function setRank(itemKey, rank) {
    const gear = deps?.getGear?.(), mr = api();
    if (!gear || !mr || !metalKeyOf(itemKey)) return false;
    if (!Number.isInteger(rank) || rank < 0 || rank > mr.MAX_RANK) return false;
    if (!gear.toolReinforcement) gear.toolReinforcement = {};
    gear.toolReinforcement[itemKey] = { version: mr.RECORD_VERSION, rank };
    deps.save?.();
    return true;
  }
  // Rewrites every legacy record in place (no save; the caller's next save persists it).
  function migrate(gear) {
    const mr = api();
    if (!mr || !gear || !deps) return 0;
    let changed = 0;
    for (const itemKey of Object.keys(gear.tools || {})) {
      const metalKey = metalKeyOf(itemKey);
      if (!metalKey) continue;
      const saved = gear.toolReinforcement?.[itemKey];
      if (saved && Number(saved.version) === mr.RECORD_VERSION) continue;
      const record = mr.migrate(metalKey, saved, deps.metalDefs, deps.metalKeys);
      if (!record) continue;
      if (!gear.toolReinforcement) gear.toolReinforcement = {};
      gear.toolReinforcement[itemKey] = { version: record.version, rank: record.rank };
      changed++;
    }
    return changed;
  }
  // The item's own forged metal; reinforcement never swaps it.
  function effectiveMetalKey(itemKey) { return metalKeyOf(itemKey); }
  // Shared vertical-power authority for combat and work tools. Unreforgeable
  // items (no structural metal) are neutral.
  function multiplier(itemKey) { return progress(itemKey)?.multiplier ?? 1; }

  global.ToolReinforcement = Object.freeze({ init, progress, setRank, migrate, effectiveMetalKey, multiplier });
})(window);
