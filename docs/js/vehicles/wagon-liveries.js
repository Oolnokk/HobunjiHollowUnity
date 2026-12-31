// Wagon liveries: named snapshots of a wagon's finish/paint/overpass maps.
// The collection lives on the character save (travels between worlds, beside
// the stable); the wagon's manually edited maps stay its "current livery" on
// the world record. Applying a livery from the reins is a session-only
// override owned by wagon-prototype.js; applying one in the workshop writes
// the current livery through wagon-garage.js. Nothing here touches a wagon
// record in place.
(() => {
  'use strict';

  const MAX_SLOTS = 5;
  const VERSION = 1;
  const NAME_MAX = 24;
  const FIELDS = ['finish', 'paint', 'overpass'];

  const clone = value => (value == null ? value : structuredClone(value));
  const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);

  // A paint record whose motif was never materialized would render patternless
  // for players whose own catalog lacks it, so snapshots carry the motif.
  function materializeMap(map, resolvePattern) {
    const out = {};
    if (!isMap(map)) return out;
    for (const [key, value] of Object.entries(map)) {
      if (value == null) continue;
      const copy = clone(value);
      if (isMap(copy) && copy.patternId && !copy.pattern && resolvePattern) {
        const pattern = resolvePattern(copy.patternId);
        if (pattern) copy.pattern = clone(pattern);
      }
      out[key] = copy;
    }
    return out;
  }

  const defaultResolvePattern = patternId => {
    const library = typeof window !== 'undefined' ? window.PatternLibrary : null;
    const pattern = library?.getById?.(patternId);
    return pattern && library?.getSaved?.(patternId) ? pattern : null;
  };

  // Snapshot exactly the three livery fields of a wagon record (or of another
  // livery). Name, livestock and cargo are never part of a livery.
  function snapshotOf(source, resolvePattern = defaultResolvePattern) {
    const snapshot = {};
    for (const field of FIELDS) snapshot[field] = materializeMap(source?.[field], resolvePattern);
    return snapshot;
  }

  // A copy of `record` wearing `snapshot`; the record itself is untouched, so
  // a temporary livery can never leak into the world save.
  function applyToRecord(record, snapshot) {
    if (!record) return record;
    const copy = clone(record);
    for (const field of FIELDS) copy[field] = clone(snapshot?.[field]) || {};
    return copy;
  }

  function normalizeLivery(raw) {
    if (!isMap(raw)) return null;
    const snapshot = snapshotOf(raw, null); // Unknown dye/pattern ids are kept for forward-compat.
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : 'livery_' + Math.random().toString(36).slice(2, 10),
      name: String(raw.name || '').trim().slice(0, NAME_MAX) || 'Livery',
      createdAt: Number(raw.createdAt) || 0,
      updatedAt: Number(raw.updatedAt) || 0,
      ...snapshot,
    };
  }

  // Per-slot normalization: a corrupt slot becomes empty, the others survive.
  // A newer version is read as-is but flagged read-only so we never downgrade it.
  function normalizeCollection(raw) {
    const slots = Array.from({ length: MAX_SLOTS }, (_, i) => normalizeLivery(raw?.slots?.[i]));
    return { version: VERSION, slots, readOnly: Number(raw?.version) > VERSION };
  }

  const usedCount = collection => collection.slots.filter(Boolean).length;
  const firstFreeSlot = collection => collection.slots.findIndex(slot => !slot);

  // ── Character-save persistence ──────────────────────────────────────────
  // Reads parse the meta blob (menu-open only, never per frame); writes go
  // through CharacterMetaSave.update so pending mutations merge correctly.
  function readRaw() {
    try {
      const meta = JSON.parse(localStorage.getItem(window.CharacterMetaSave?.META_KEY || 'hobunjiSaveMeta') || 'null');
      const id = window.__hobunjiPlayerProfile?.characterId;
      const character = meta?.characters?.find(entry => entry.id === id) || meta?.characters?.[0];
      return character?.wagonLiveries || null;
    } catch { return null; }
  }
  const collection = () => normalizeCollection(readRaw());

  function writeCollection(next) {
    if (next.readOnly) return false;
    const { readOnly, ...stored } = next;
    return !!window.CharacterMetaSave?.update?.(character => { character.wagonLiveries = stored; });
  }

  const fail = message => ({ ok: false, message });

  function mutate(change) {
    const current = collection();
    if (current.readOnly) return fail('These liveries were saved by a newer version of the game.');
    const result = change(current);
    if (result && result.ok === false) return result;
    if (!writeCollection(current)) return fail('The livery could not be saved.');
    return { ok: true, collection: current, ...result };
  }

  function makeLivery(name, source, now = Date.now()) {
    return normalizeLivery({
      id: 'livery_' + Math.random().toString(36).slice(2, 10),
      name: String(name || '').trim().slice(0, NAME_MAX),
      createdAt: now, updatedAt: now, ...snapshotOf(source),
    });
  }

  // Save a wagon record's current livery into the first free slot.
  function saveCurrent(record, name) {
    return mutate(current => {
      const slot = firstFreeSlot(current);
      if (slot < 0) return fail(`You already have ${MAX_SLOTS} liveries. Overwrite or delete one first.`);
      const livery = makeLivery(name || `Livery ${slot + 1}`, record);
      current.slots[slot] = livery;
      return { slot, livery, message: `Saved “${livery.name}”.` };
    });
  }

  function overwrite(slot, record) {
    return mutate(current => {
      const existing = current.slots[slot];
      if (!existing) return fail('That livery slot is empty.');
      const livery = { ...makeLivery(existing.name, record), id: existing.id, createdAt: existing.createdAt };
      current.slots[slot] = livery;
      return { slot, livery, message: `Overwrote “${livery.name}”.` };
    });
  }

  function rename(slot, name) {
    const clean = String(name || '').trim().slice(0, NAME_MAX);
    if (!clean) return fail('A livery needs a name.');
    return mutate(current => {
      const existing = current.slots[slot];
      if (!existing) return fail('That livery slot is empty.');
      existing.name = clean;
      existing.updatedAt = Date.now();
      return { slot, livery: existing, message: `Renamed to “${clean}”.` };
    });
  }

  function duplicate(slot) {
    return mutate(current => {
      const existing = current.slots[slot];
      if (!existing) return fail('That livery slot is empty.');
      const free = firstFreeSlot(current);
      if (free < 0) return fail(`You already have ${MAX_SLOTS} liveries. Overwrite or delete one first.`);
      const copy = makeLivery(`${existing.name} copy`.slice(0, NAME_MAX), existing);
      current.slots[free] = copy;
      return { slot: free, livery: copy, message: `Duplicated as “${copy.name}”.` };
    });
  }

  function remove(slot) {
    return mutate(current => {
      const existing = current.slots[slot];
      if (!existing) return fail('That livery slot is empty.');
      current.slots[slot] = null;
      return { slot, message: `Deleted “${existing.name}”.` };
    });
  }

  // Finish hexes for menu swatch strips; dye lookup is injected so this stays
  // testable without the dye system.
  function swatches(livery, dyeHex) {
    return Object.values(livery?.finish || {}).map(dyeId => dyeHex?.(dyeId)).filter(Boolean).slice(0, 6);
  }

  const api = {
    MAX_SLOTS, VERSION, NAME_MAX, FIELDS,
    snapshotOf, applyToRecord, normalizeLivery, normalizeCollection,
    usedCount, firstFreeSlot, collection, saveCurrent, overwrite, rename, duplicate, remove, swatches,
  };
  if (typeof window !== 'undefined') window.WagonLiveries = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
