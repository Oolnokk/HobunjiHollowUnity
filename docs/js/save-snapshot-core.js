// Hobunji Save Snapshot — portable browser-save adapter used by cloud persistence.
// It deliberately mirrors the existing local-folder save boundary without owning gameplay saves.
(() => {
  'use strict';

  const SAVE_META_KEY = 'hobunjiSaveMeta';
  const FARM_LAYOUT_KEY_PREFIX = 'hobunji_farm_layout_v3:';
  const SNAPSHOT_VERSION = 1;
  const NPC_FAMILIARITY_KEY_PREFIX = 'hobunjiNpcFamiliarity.v1:'; // Legacy world-scoped sidecars, retained until captured durably.
  let cachedBrowserMeta = null; // Cache world ids for lightweight cloud change polling between localStorage updates.
  let cachedBrowserWorldIds = []; // Layout keys read by browserCacheParts without parsing full layouts.

  function farmLayoutKey(worldId) {
    return FARM_LAYOUT_KEY_PREFIX + worldId;
  }

  function readLegacyNpcFamiliarity(worldId, raw = localStorage.getItem(NPC_FAMILIARITY_KEY_PREFIX + worldId)) {
    if (raw == null) return null;
    try {
      const entries = JSON.parse(raw);
      return Array.isArray(entries) ? entries.slice(-512) : null;
    } catch (_) { return null; }
  }

  function appendLegacyBaseline(parts, worldIds, readRaw) {
    // Only existing sidecars add entries. Ordinary saves keep the same fast
    // raw-string comparison, and an intervening legacy edit prevents a mirror.
    for (const id of worldIds) {
      const raw = readRaw(id);
      if (raw != null) parts.push(NPC_FAMILIARITY_KEY_PREFIX + id, raw);
    }
  }

  function parseJson(raw, label) {
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new Error(`${label} is unreadable: ${String(error?.message || error)}`);
    }
  }

  function validate(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') throw new Error('Save snapshot is missing.');
    if (!snapshot.meta || typeof snapshot.meta !== 'object') throw new Error('Save snapshot has no meta object.');
    if (!Array.isArray(snapshot.meta.characters)) throw new Error('Save snapshot has no character list.');
    if (!Array.isArray(snapshot.meta.worlds)) throw new Error('Save snapshot has no world list.');
    if (!snapshot.farmLayouts || typeof snapshot.farmLayouts !== 'object' || Array.isArray(snapshot.farmLayouts)) {
      throw new Error('Save snapshot has invalid farm layouts.');
    }
    return snapshot;
  }

  function capture({ strict = true, includeBrowserBaseline = false } = {}) {
    const revision = includeBrowserBaseline ? window.HobunjiStorageQuota?.getSaveMetaRevision?.() : undefined; // Same-byte intervening writes also invalidate a pinned snapshot.
    const metaRaw = localStorage.getItem(SAVE_META_KEY);
    if (metaRaw == null) throw new Error('No browser save is available.');
    const meta = parseJson(metaRaw, 'Browser save metadata');
    const farmLayouts = {};
    const layoutRaws = includeBrowserBaseline ? new Map() : null; // Exact original strings also guard the asynchronous browser mirror.
    const familiarityRaws = includeBrowserBaseline ? new Map() : null; // Pin old relationship bytes with the rest of the captured baseline.

    for (const world of (meta?.worlds || [])) {
      if (!world?.id) continue;
      // Unopened worlds may never have run the gameplay migration. Include
      // their old browser-only history in a portable snapshot before any
      // successful folder mirror can remove its source.
      if (familiarityRaws || !Array.isArray(world.npcFamiliarity)) {
        const legacyRaw = localStorage.getItem(NPC_FAMILIARITY_KEY_PREFIX + world.id);
        familiarityRaws?.set(String(world.id), legacyRaw);
        if (!Array.isArray(world.npcFamiliarity)) {
          const legacy = readLegacyNpcFamiliarity(world.id, legacyRaw);
          if (legacy !== null) world.npcFamiliarity = legacy;
        }
      }
      const raw = localStorage.getItem(farmLayoutKey(world.id));
      layoutRaws?.set(String(world.id), raw || '');
      if (raw == null) continue;
      try {
        farmLayouts[world.id] = JSON.parse(raw);
      } catch (error) {
        if (strict) {
          throw new Error(`Farm layout for world "${world.label || world.id}" is unreadable: ${String(error?.message || error)}`);
        }
      }
    }

    const snapshot = validate({
      snapshotVersion: SNAPSHOT_VERSION,
      meta,
      farmLayouts,
    });
    cachedBrowserMeta = metaRaw; // Capture already parsed this metadata; the next poll need not parse it again.
    cachedBrowserWorldIds = meta.worlds.map(world => String(world?.id || '')).filter(Boolean).sort();
    if (layoutRaws) {
      const parts = [metaRaw]; // Exact format of browserCacheParts(), without rereading or reparsing saves.
      for (const id of cachedBrowserWorldIds) parts.push(id, layoutRaws.get(id) || '');
      appendLegacyBaseline(parts, cachedBrowserWorldIds, id => familiarityRaws.get(id));
      Object.defineProperty(snapshot, 'browserBaselineParts', { value: parts, configurable: true });
      if (revision !== undefined) Object.defineProperty(snapshot, 'browserBaselineRevision', { value: revision, configurable: true });
    }
    return snapshot;
  }

  function browserWorldIds(metaRaw) {
    // Capture and the change guard already parsed this exact raw string in the common save path.
    if (metaRaw !== cachedBrowserMeta) {
      cachedBrowserMeta = metaRaw;
      try {
        const meta = JSON.parse(metaRaw);
        cachedBrowserWorldIds = (meta?.worlds || []).map(world => String(world?.id || '')).filter(Boolean).sort();
      } catch {
        cachedBrowserWorldIds = []; // The full snapshot parser still reports corrupt saves when a sync is attempted.
      }
    }
    return cachedBrowserWorldIds;
  }

  function browserCacheParts() {
    const metaRaw = localStorage.getItem(SAVE_META_KEY) || '';
    const worldIds = browserWorldIds(metaRaw);
    const parts = [metaRaw]; // Raw strings avoid JSON.parse/JSON.stringify of every world and layout on each cloud poll.
    for (const worldId of worldIds) {
      parts.push(worldId, localStorage.getItem(farmLayoutKey(worldId)) || '');
    }
    appendLegacyBaseline(parts, worldIds, id => localStorage.getItem(NPC_FAMILIARITY_KEY_PREFIX + id));
    return parts;
  }

  function fingerprint(snapshot = null) {
    const value = snapshot || capture({ strict: false });
    const worldIds = (value.meta?.worlds || [])
      .map(world => String(world?.id || ''))
      .filter(Boolean)
      .sort();
    const parts = [JSON.stringify(value.meta || null)];
    for (const worldId of worldIds) {
      parts.push(worldId, JSON.stringify(value.farmLayouts?.[worldId] ?? null));
    }
    return parts.join('\u001f');
  }

  function apply(snapshot, { folderBacked = false } = {}) {
    validate(snapshot);
    // Only a snapshot already committed to the primary folder may rely on a
    // transient mirror. Browser/cloud/quick-load restores must survive reload.
    if (!folderBacked && window.HobunjiStorageQuota?.requireBrowserPersistence) {
      return window.HobunjiStorageQuota.requireBrowserPersistence(() => apply(snapshot, { folderBacked: true }));
    }
    const validWorldIds = new Set((snapshot.meta.worlds || [])
      .map(world => String(world?.id || ''))
      .filter(Boolean));

    const previousWorldIds = browserWorldIds(localStorage.getItem(SAVE_META_KEY) || ''); // Includes staged-only layouts without reparsing the captured baseline.
    const nextMetaRaw = JSON.stringify(snapshot.meta); // Reuse the committed bytes for the next change poll.
    localStorage.setItem(SAVE_META_KEY, nextMetaRaw);
    try { // Seed only the small, exact fields consumed on the first gameplay frame after a mirror write.
      const store = window.WorldMetaStore;
      store?.primeHotReadFields?.(store.captureHotReadFields?.(snapshot.meta, window.__hobunjiPlayerProfile?.worldId));
    } catch (_) {} // Cache bookkeeping cannot invalidate the committed bytes.
    cachedBrowserMeta = nextMetaRaw;
    cachedBrowserWorldIds = [...validWorldIds].sort();
    for (const worldId of previousWorldIds) {
      if (!validWorldIds.has(worldId) || !Object.prototype.hasOwnProperty.call(snapshot.farmLayouts, worldId)) localStorage.removeItem(farmLayoutKey(worldId));
    }

    // Cloud snapshots are full snapshots, so remove obsolete farm-layout entries
    // before restoring the layouts belonging to the imported worlds.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(FARM_LAYOUT_KEY_PREFIX)) continue;
      const worldId = key.slice(FARM_LAYOUT_KEY_PREFIX.length);
      if (!validWorldIds.has(worldId) || !Object.prototype.hasOwnProperty.call(snapshot.farmLayouts, worldId)) localStorage.removeItem(key);
    }

    for (const [worldId, layout] of Object.entries(snapshot.farmLayouts || {})) {
      if (!validWorldIds.has(String(worldId))) continue;
      localStorage.setItem(farmLayoutKey(worldId), JSON.stringify(layout));
    }

    // A complete restore is authoritative even if it predates this field.
    // A normal folder mirror has already captured all legacy worlds. Consume
    // their sources only after the entire snapshot has been applied.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(NPC_FAMILIARITY_KEY_PREFIX)) localStorage.removeItem(key);
    }
    return summary(snapshot);
  }

  function summary(snapshot = null) {
    const value = snapshot || capture({ strict: false });
    const validWorldIds = new Set((value.meta?.worlds || [])
      .map(world => String(world?.id || ''))
      .filter(Boolean));
    const farmLayoutCount = Object.keys(value.farmLayouts || {})
      .filter(worldId => validWorldIds.has(String(worldId))).length;
    return {
      snapshotVersion: Number(value.snapshotVersion) || SNAPSHOT_VERSION,
      characterCount: (value.meta?.characters || []).length,
      worldCount: (value.meta?.worlds || []).length,
      farmLayoutCount,
    };
  }

  window.HobunjiSaveSnapshot = {
    SAVE_META_KEY,
    FARM_LAYOUT_KEY_PREFIX,
    SNAPSHOT_VERSION,
    capture,
    validate,
    apply,
    fingerprint,
    browserCacheParts,
    readLegacyNpcFamiliarity,
    summary,
  };
})();
