// Session-only authored visual configuration, separate from individual appearance editing.
(() => {
  'use strict';
  const bridge = window.DevCompanion; // Existing session transport and Dev Mode authorization.
  if (!bridge?.registerCheatPanel || window.DevCompanionVisualConfigs) return;
  const chars = () => window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters || {};
  const rig = () => window.HobunjiCharacterRigScale;
  const png = () => window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar;
  const changes = new Map(); // Only fields actually edited; reset does not replace the shared profile library.
  let status = 'Choose a species and gender below.';
  let busy = false; // Prevent overlapping avatar rebuilds and out-of-order edits.
  let cached = null; // Reuse the panel payload between edits rather than enumerating profiles every poll.
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const fields = Object.freeze({
    portraitScale: { label: 'Portrait scale', group: 'Portrait & limbs', min: .1, max: 4 },
    portraitVerticalPlacementRatio: { label: 'Portrait vertical placement', group: 'Portrait & limbs', min: -1, max: 3 },
    handScale: { label: 'Hand scale', group: 'Portrait & limbs', min: .1, max: 4 },
    footScale: { label: 'Foot scale', group: 'Portrait & limbs', min: .1, max: 4 },
    rigScaleX: { label: 'Rig width', group: 'Body & head', min: .1, max: 4, resolved: 'x' },
    rigScaleY: { label: 'Rig portrait height', group: 'Body & head', min: .1, max: 4, resolved: 'y' },
    legLengthScale: { label: 'Leg length', group: 'Body & head', min: .1, max: 4, resolved: 'legLength' },
    headScale: { label: 'Head scale (runtime factor)', group: 'Body & head', min: .1, max: 4, resolved: 'head' },
    headOffsetY: { label: 'Head height offset', group: 'Body & head', min: -.5, max: .5, resolved: 'offsetY' },
    perch: { label: 'Shoulder perch scale (uniform)', group: 'Shoulder pet', min: .05, max: 4 },
  }); // Explicit allowlist excludes combat, collisions, save data and arbitrary object paths.
  function bodyKey(key) {
    const [species, gender] = key.split('::');
    const transformed = window.hobunjiTransformSpeciesId?.(species) || species;
    return chars()[transformed + '::' + gender] ? transformed + '::' + gender : key;
  }
  function targetKey(key, field) { return fields[field]?.resolved ? bodyKey(key) : key; } // Only whole-rig factors use transform aliases; portrait/limb tables can override a derived species independently.
  function tableFor(field, create = false, handData = window.HobunjiHandModelProfiles?.data) {
    const config = png();
    if (field === 'handScale') return create ? (handData.speciesScaleOverrides ||= {}) : handData?.speciesScaleOverrides;
    if (!config) return undefined;
    if (field === 'portraitScale') return create ? (config.portraitScaleBySpecies ||= {}) : config.portraitScaleBySpecies;
    if (field === 'portraitVerticalPlacementRatio') return create ? (config.portraitVerticalPlacement ||= {}) : config.portraitVerticalPlacement;
    if (field === 'footScale') {
      if (create) { config.proceduralFeet ||= {}; return config.proceduralFeet.footScale ||= {}; }
      return config.proceduralFeet?.footScale;
    }
  }
  const tableFields = new Set(['portraitScale', 'portraitVerticalPlacementRatio', 'handScale', 'footScale']); // Fields with separate runtime storage.
  function inheritedTableValue(key, field) {
    const [species, gender] = key.split('::');
    const table = tableFor(field);
    const speciesConfig = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species || {};
    const seen = new Set(); // Mirror runtime parent-chain fallback without cycling malformed species definitions.
    let id = species;
    while (id && !seen.has(id)) {
      seen.add(id);
      const entry = table?.[id];
      const value = field === 'portraitScale' ? (entry && typeof entry === 'object' ? entry[gender] ?? entry.default : entry) : entry?.[gender];
      if (Number.isFinite(value) && (field === 'portraitVerticalPlacementRatio' || value > 0)) return value;
      id = speciesConfig[id]?.parentSpecies;
    }
    const fallback = table?.default;
    return Number.isFinite(fallback) ? fallback : undefined;
  }
  function current(key, field) {
    const profile = chars()[targetKey(key, field)];
    if (!profile) return undefined;
    if (field === 'perch') return profile.anchors?.shoulderPerch?.scale?.x ?? (profile.anchors?.shoulderPerch ? 1 : undefined);
    const def = fields[field];
    if (def.resolved) return rig()?.scaleFor?.(profile.species, profile.gender)?.[def.resolved] ?? profile.anatomy?.[field];
    const [speciesId, gender] = key.split('::');
    // Read the same effective values as the live renderers, including inherited species defaults.
    const options = { speciesId, gender };
    if (field === 'portraitScale' && window.PNGPlaneAvatar?.avatarScaleMultiplierFor) return window.PNGPlaneAvatar.avatarScaleMultiplierFor(options);
    if (field === 'portraitVerticalPlacementRatio' && window.PNGPlaneAvatar?.avatarPlacementRatioFor) return window.PNGPlaneAvatar.avatarPlacementRatioFor(options);
    if (field === 'handScale' && window.HobunjiHandModelProfiles?.speciesScaleFor) return window.HobunjiHandModelProfiles.speciesScaleFor(speciesId, gender);
    return inheritedTableValue(key, field) ?? profile.anatomy?.[field];
  }
  function write(key, field, value, restore = false) {
    const profile = chars()[key];
    if (!profile) throw new Error('Profile is no longer available: ' + key);
    if (field === 'perch') {
      const anchor = profile.anchors?.shoulderPerch;
      if (!anchor) throw new Error('No shoulder perch is authored for this identity.');
      if (restore && value === undefined) delete anchor.scale;
      else anchor.scale = restore ? clone(value) : { x: value, y: value, z: value };
      return;
    }
    if (!profile.anatomy) throw new Error('Missing anatomy configuration.');
    if (restore && value === undefined) delete profile.anatomy[field];
    else profile.anatomy[field] = value;
  }
  function raw(key, field) {
    const profile = chars()[key];
    return clone(field === 'perch' ? profile?.anchors?.shoulderPerch?.scale : profile?.anatomy?.[field]);
  }
  function setGender(table, species, gender, value) {
    const old = table[species]; // Preserve scalar defaults and the other gender.
    const entry = old && typeof old === 'object' ? { ...old } : old == null ? {} : { default: old };
    entry[gender] = value;
    table[species] = entry;
  }
  function runtimeSnapshot(key, field) {
    if (!tableFields.has(field)) return undefined;
    const [species] = key.split('::');
    return clone(tableFor(field)?.[species]); // Snapshot the original species entry, including scalar or missing fallback.
  }
  function restoreGender(table, species, gender, before) {
    const now = table[species];
    if (!now || typeof now !== 'object') return;
    const next = { ...now };
    const old = before && typeof before === 'object' ? before : before === undefined ? {} : { default: before };
    if (Object.hasOwn(old, gender)) next[gender] = old[gender];
    else delete next[gender];
    // Collapse a temporary object back to its exact scalar/absent shape only if no unrelated changes survive.
    const keys = Object.keys(next);
    if (before === undefined && !keys.length) delete table[species];
    else if (typeof before === 'number' && keys.length === 1 && next.default === before) table[species] = before;
    else table[species] = next;
  }
  function syncConfig(key, field, value, restore = false) {
    if (!tableFields.has(field)) return;
    const [species, gender] = key.split('::');
    const update = table => {
      if (!table) throw new Error('Visual runtime config unavailable.');
      if (restore) restoreGender(table, species, gender, value);
      else setGender(table, species, gender, value);
    };
    if (field === 'handScale') {
      const api = window.HobunjiHandModelProfiles;
      if (!api?.mutate) throw new Error('Hand runtime unavailable.');
      api.mutate(data => update(tableFor(field, !restore, data)), { kind: 'species-scale', speciesId: species, gender });
    } else update(tableFor(field, !restore));
  }
  function effectiveSnapshot(field) {
    return new Map(Object.keys(chars()).map(key => [key, current(key, field)]));
  }
  function affectedKeys(field, before) {
    return new Set([...before].filter(([key, value]) => current(key, field) !== value).map(([key]) => key));
  }
  function identity(appearance) {
    return appearance?.speciesId && appearance?.gender ? appearance.speciesId + '::' + appearance.gender : '';
  }
  async function refresh(affected, field) {
    const matches = appearance => affected.has(identity(appearance)); // Includes inheriting species only when their effective value changed.
    const deps = window.Combat?.deps || window.BanditCombat?.deps || {};
    const player = deps.getPlayerData?.() || window.__hobunjiPlayerProfile;
    let playerCount = 0, npcCount = 0, deferred = 0; // Visible status, no console required.
    if (matches(player?.appearance)) {
      if (!window.EquipmentPanel?.refreshPlayerAvatar) throw new Error('Player avatar refresh unavailable.');
      await window.EquipmentPanel.refreshPlayerAvatar(); // Clears cached attachment anchors and rebuilds from the live canonical data.
      playerCount++;
    }
    const walkers = window.__hobunjiFurnitureDebug?.getNpcWalkers?.() || deps.npcWalkers || window._npcWalkers || [];
    for (const walker of walkers) {
      const appearance = walker?.rec?.appearance?.speciesId ? walker.rec.appearance : walker?.profile?.fighter;
      if (!matches(appearance) || !walker._npcCharacterRigRoot) continue;
      if (field === 'footScale' && walker.legs?.setFootScaleMultiplier) {
        walker.legs.setFootScaleMultiplier(current(identity(appearance), field));
        npcCount++;
      } else if (fields[field].resolved && rig()?.applyToParent) {
        // Preserve the actor's age-composed factors and change only the authored field.
        const parent = walker._npcCharacterRigRoot;
        const prior = parent.userData?.hobunjiCharacterRigScaleState;
        const [species, gender] = identity(appearance).split('::');
        if (prior?.authoredScale?.ageComposed) { deferred++; continue; }
        const scale = rig().scaleFor(species, gender);
        if (rig().applyToParent(parent, species, gender, scale, prior?.ageFraction ?? rig().ageFor({ npcRecord: walker.rec, profile: walker.profile }))) npcCount++;
        else deferred++;
      } else if (field === 'handScale') {
        // The hand registry owns async GLB refreshes; do not claim a completed NPC rebuild.
        deferred++;
      } else deferred++; // Texture-only NPC refresh cannot rebuild portrait geometry or cached NPC attachments.
    }
    return 'Player rebuilt: ' + playerCount + '; NPC live updates: ' + npcCount + '; NPCs requiring a fresh rig: ' + deferred + '.';
  }
  async function apply(key, field, value) {
    if (!Object.hasOwn(chars(), key) || !Object.hasOwn(fields, field)) throw new Error('Unknown visual field.');
    const def = fields[field];
    const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
    if (!Number.isFinite(n) || n < def.min || n > def.max || !Number.isFinite(current(key, field))) throw new Error('Value outside the supported range.');
    key = targetKey(key, field);
    const id = key + '|' + field;
    const before = raw(key, field); // Preserve exact shape, including absent legacy fields.
    const runtimeBefore = runtimeSnapshot(key, field);
    const effectiveBefore = effectiveSnapshot(field);
    if (current(key, field) === n && (field !== 'perch' || (before?.y === n && before?.z === n))) return;
    const first = !changes.has(id);
    if (first) changes.set(id, { key, field, before, runtimeBefore });
    let synced = false; // Do not attempt to restore a missing runtime if the first write itself failed.
    let affected = new Set();
    try {
      write(key, field, n);
      syncConfig(key, field, n);
      synced = true;
      affected = affectedKeys(field, effectiveBefore);
      affected.add(key); // Uniform perch Y/Z edits may leave X unchanged.
      status = key + ' · ' + def.label + ': ' + n + '. ' + await refresh(affected, field);
    } catch (error) {
      write(key, field, before, true);
      if (synced) syncConfig(key, field, runtimeBefore, true);
      if (first) changes.delete(id);
      // A partially completed rebuild may have already changed a live actor.
      if (synced) try { await refresh(affected, field); } catch (_) { /* Keep the original failure visible. */ }
      throw error;
    }
  }
  async function reset() {
    // Restore each originally edited leaf, using the same live runtime hooks as edits.
    for (const [id, change] of [...changes].reverse()) {
      const effectiveBefore = effectiveSnapshot(change.field);
      write(change.key, change.field, change.before, true);
      syncConfig(change.key, change.field, change.runtimeBefore, true);
      const affected = affectedKeys(change.field, effectiveBefore);
      affected.add(change.key);
      await refresh(affected, change.field);
      changes.delete(id);
    }
    status = 'Original edited values restored.';
  }
  function render() {
    const keys = Object.keys(chars()).filter(key => /^[a-z0-9-]+::(?:male|female)$/.test(key)).sort();
    const values = keys.map(key => [key, ...Object.keys(fields).map(field => current(key, field))]); // Detect late installers and edits made by other tools.
    const signature = JSON.stringify(values);
    if (cached?.signature === signature) return cached.body;
    const actions = [
      { id: 'reset', label: 'Reset all edited visual values', path: ['Session controls'], confirm: 'Restore the values from before these edits?' },
      { id: 'export', label: 'Copy edited values as JSON', path: ['Session controls'] },
      { id: 'rescan', label: 'Refresh config values', path: ['Session controls'] },
    ];
    for (const [key, ...resolvedValues] of values) {
      const [species, gender] = key.split('::');
      for (const [index, [field, def]] of Object.entries(fields).entries()) {
        const value = resolvedValues[index];
        if (!Number.isFinite(value)) continue;
        actions.push({ id: 'set|' + key + '|' + field, label: def.label + (targetKey(key, field) !== key ? ' (shared: ' + targetKey(key, field).split('::')[0] + ')' : ''),
          path: ['Character rigs', species, gender, def.group], input: { min: def.min, max: def.max, step: 'any' }, value });
      }
    }
    const body = { summary: keys.length + ' species/gender profiles · ' + changes.size + ' edited fields',
      rows: [['Last action', status]],
      note: 'Session-only configuration preview. Changes affect matching species/genders, not save records or repository files. The current player is fully rebuilt; existing NPC portrait and perch geometry may require a fresh spawn. Head scale is the runtime factor, not raw PNG percentage. Shared whole-rig aliases are labeled; portrait, limb and perch values can be overridden per identity.',
      actions };
    cached = { signature, body };
    return body;
  }
  async function onAction(action, args = {}) {
    if (busy) return { ok: false, error: 'A visual update is already running.' };
    busy = true;
    try {
      if (action === 'export') return { ok: true, title: 'Visual config changes', text: JSON.stringify([...changes.values()].map(({key,field}) => ({ key, field, value: raw(key,field) })), null, 2) };
      if (action === 'reset') await reset();
      else if (action === 'rescan') status = 'Config values refreshed.';
      else {
        const [verb, key, field, extra] = String(action).split('|');
        if (verb !== 'set' || extra !== undefined) throw new Error('Unknown action.');
        await apply(key, field, args.value);
      }
      return { ok: true };
    } catch (error) {
      status = 'Error: ' + String(error?.message || error);
      return { ok: false, error: status };
    } finally { busy = false; cached = null; }
  }
  bridge.registerCheatPanel({ id: 'visual-configs', title: 'Live visual configuration', tab: 'visual', order: 0, render, onAction });
  window.DevCompanionVisualConfigs = Object.freeze({ get status() { return status; }, get editedCount() { return changes.size; } }); // Mobile-safe diagnostic.
})();
