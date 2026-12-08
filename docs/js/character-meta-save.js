// Character-scoped save helper.
//
// Every character-scoped save in game.js (gear, skills, perks, stable,
// equipment slots) used to repeat the same steps: parse hobunjiSaveMeta,
// find the current character by window.__hobunjiPlayerProfile.characterId,
// mutate it, write the whole meta back, and swallow storage errors. That
// shared step now lives here; each caller only supplies its mutation.
(() => {
  'use strict';

  const META_KEY = 'hobunjiSaveMeta';
  const pending = new Map(); // Progression fields waiting for an idle save, keyed by the character that earned them.
  const pendingMutations = new Map(); // Keyed character-field mutations for already-folder-backed events, merged into later full captures without a huge synchronous localStorage write.
  let queued = false; // One idle callback serves all pending character updates.

  function write(characterId, mutator) {
    try {
      const meta = JSON.parse(localStorage.getItem(META_KEY) || 'null');
      if (!meta) return false;
      const character = (meta.characters || []).find(entry => entry.id === characterId);
      if (!character) return false;
      const patch = pending.get(characterId); // An immediate save can include this character's queued progression.
      if (patch) Object.assign(character, patch);
      for (const change of pendingMutations.get(characterId)?.values() || []) change(character, meta); // Apply narrow pending lock-progress deltas without replacing sibling lock records.
      mutator?.(character, meta);
      localStorage.setItem(META_KEY, JSON.stringify(meta));
      pending.delete(characterId);
      pendingMutations.delete(characterId); // Browser now contains each staged character change.
      return true;
    } catch {
      return false;
    }
  }

  function hasPending() { return pending.size > 0 || pendingMutations.size > 0; } // Runtime detachment and idle-flush early exit.

  function flush() {
    if (window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.() || !hasPending()) return;
    try {
      const meta = JSON.parse(localStorage.getItem(META_KEY) || 'null');
      if (!meta?.characters?.some(character => pending.has(character.id) || pendingMutations.has(character.id))) return;
      commitWithPending(meta, value => value); // One atomic write for all queued characters; failures retain every receipt.
    } catch {
      // Exceptional fallback preserves the original independent-character
      // behavior if one malformed queued mutation prevents an atomic batch.
      // Successful saves still use exactly one full metadata write.
      if (window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.()) return;
      for (const characterId of new Set([...pending.keys(), ...pendingMutations.keys()])) write(characterId);
    }
  }

  function capturePending(meta) {
    // Folder and cloud snapshots can include live progression without writing browser storage.
    for (const character of (meta?.characters || [])) {
      const patch = pending.get(character.id); // The queue stays intact for a later browser write.
      if (patch) Object.assign(character, patch);
      for (const change of pendingMutations.get(character.id)?.values() || []) change(character, meta); // Folder snapshots always include staged, not-yet-browser-mirrored lock progress.
    }
  }

  function commitWithPending(meta, capture) {
    const receipts = []; // Only acknowledge mutations demonstrably included in the successful write.
    if (!window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.()) {
      for (const character of (meta?.characters || [])) {
        const id = character.id, patch = pending.get(id);
        const changes = [...(pendingMutations.get(id)?.entries() || [])];
        if (patch) Object.assign(character, patch);
        for (const [, change] of changes) change(character, meta);
        if (patch || changes.length) receipts.push({ id, patch, changes });
      }
    }
    const captured = capture(meta);
    localStorage.setItem(META_KEY, JSON.stringify(captured)); // On failure, the complete queue remains pending.
    for (const { id, patch, changes } of receipts) {
      if (patch && pending.get(id) === patch) pending.delete(id);
      const live = pendingMutations.get(id);
      for (const [key, change] of changes) if (live?.get(key) === change) live.delete(key);
      if (live && !live.size) pendingMutations.delete(id);
    }
    return true;
  }

  function stageMutation(key, mutate) {
    const characterId = window.__hobunjiPlayerProfile?.characterId; // The current character owns the in-memory delta until a verified folder commit or later browser flush.
    if (!characterId || typeof key !== 'string' || !key || typeof mutate !== 'function') return false;
    let changes = pendingMutations.get(characterId); // Stable keys collapse repeated attempts at one lock rather than retaining every mutation closure.
    if (!changes) pendingMutations.set(characterId, changes = new Map());
    changes.set(key, mutate);
    return true;
  }

  // Each flush rewrites the whole save blob (tens of ms on a large save) and
  // combat XP schedules one every hit. Wait for a quiet spell after the last
  // change (capped, so steady XP still saves); folder/cloud snapshots already
  // include pending fields (capturePending), and hide/close flushes at once.
  const QUIET_MS = 8000, MAX_WAIT_MS = 30000;
  let quietTimer = null, firstPendingAt = 0;
  function schedule(patch) {
    const characterId = window.__hobunjiPlayerProfile?.characterId;
    if (!characterId) return;
    pending.set(characterId, Object.assign({}, pending.get(characterId) || {}, patch)); // Immutable queue identity for atomic commit receipts.
    const now = Date.now();
    const wasIdle = !queued;
    if (!queued) { queued = true; firstPendingAt = now; }
    const toIdle = () => {
      quietTimer = null;
      const commit = () => { queued = false; flush(); };
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(commit, { timeout: 1000 });
      else commit();
    };
    if (typeof window.setTimeout !== 'function') { if (wasIdle) toIdle(); return; } // Timer-less hosts keep one idle write per batch.
    if (quietTimer !== null) window.clearTimeout(quietTimer);
    quietTimer = window.setTimeout(toIdle, Math.max(0, Math.min(QUIET_MS, firstPendingAt + MAX_WAIT_MS - now)));
  }

  window.addEventListener?.('pagehide', flush);
  window.document?.addEventListener?.('visibilitychange', () => { if (window.document.hidden) flush(); });

  // Runs mutator(character, meta) against the current character's save
  // record and persists the result. Returns true only if it was written.
  function update(mutator) {
    const characterId = window.__hobunjiPlayerProfile?.characterId;
    return !!characterId && typeof mutator === 'function' && write(characterId, mutator);
  }

  window.CharacterMetaSave = Object.freeze({ META_KEY, update, schedule, stageMutation, flush, capturePending, commitWithPending, hasPending });
})();
