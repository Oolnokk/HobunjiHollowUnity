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
  let recoveredBatches = 0, rejectedCharacters = 0, failedFlushes = 0; // Save Diagnostics counters for exceptional metadata paths.
  let backgroundCommits = 0, backgroundConflicts = 0, backgroundFallbacks = 0; // Deferred-save diagnostics.
  let canonicalWriteRevision = 0; // Also invalidates same-byte writes in hosts without the guarded Storage revision.
  const storageRevision = () => window.HobunjiStorageQuota?.getSaveMetaRevision?.();
  const backgroundTiming = { parseMs: 0, captureMs: 0, writeMs: 0, maxStageMs: 0 }; // Mobile Save Diagnostics report main-thread stages, not worker round-trip time.
  const now = () => typeof performance === 'undefined' ? Date.now() : performance.now();
  function recordStage(key, start) { const elapsed = now() - start; backgroundTiming[key] = elapsed; backgroundTiming.maxStageMs = Math.max(backgroundTiming.maxStageMs, elapsed); } // Save Diagnostics: split background member writes.

  function write(characterId, mutator) {
    try {
      const meta = JSON.parse(localStorage.getItem(META_KEY) || 'null');
      if (!meta) return false;
      const character = (meta.characters || []).find(entry => entry.id === characterId);
      if (!character) return false;
      const patch = pending.get(characterId); // An immediate save can include this character's queued progression.
      if (patch) Object.assign(character, patch);
      for (const change of pendingMutations.get(characterId)?.values() || []) change.mutate(character, meta); // Apply narrow pending lock-progress deltas without replacing sibling lock records.
      mutator?.(character, meta);
      localStorage.setItem(META_KEY, JSON.stringify(meta));
      canonicalWriteRevision++;
      pending.delete(characterId);
      pendingMutations.delete(characterId); // Browser now contains each staged character change.
      return true;
    } catch {
      return false;
    }
  }

  function hasPending() { return pending.size > 0 || pendingMutations.size > 0; } // Runtime detachment and idle-flush early exit.

  function flush() {
    if (window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.() || !hasPending()) return true;
    try {
      const raw = localStorage.getItem(META_KEY); // Immutable baseline for exceptional mutation recovery.
      const meta = JSON.parse(raw || 'null');
      if (!meta?.characters?.some(character => pending.has(character.id) || pendingMutations.has(character.id))) return true;
      return commitWithPending(meta, value => value, { baselineRaw: raw, skipEmpty: true });
    } catch {
      // Storage/serialization failures are not mutation failures. Never retry
      // a full metadata write once per character when storage is unavailable.
      failedFlushes++;
      return false;
    }
  }

  function capturePending(meta) {
    // Folder and cloud snapshots include live progression without consuming receipts.
    const receipts = [];
    for (const character of (meta?.characters || [])) {
      const receipt = applyCharacterPending(character, meta);
      if (receipt) receipts.push(receipt);
    }
    return receiptScope(receipts);
  }

  function receiptScope(receipts) {
    const scope = { characters: new Set(), worlds: new Set() }; // Only explicitly scoped callbacks authorize record-only serialization.
    for (const { id, patch, changes } of receipts) {
      if (patch && Object.keys(patch).length) scope.characters.add(id);
      for (const [, change] of changes) {
        if (change.scope === 'character') scope.characters.add(id);
        else if (change.scope?.worldId) scope.worlds.add(change.scope.worldId);
        else return null; // Legacy/arbitrary callbacks may change any metadata; retain full serialization.
      }
    }
    return scope;
  }

  function serializeScopedRecords(meta, scope) {
    const records = { characters: [], worlds: [] }; // Immutable strings from the live capture; also usable by the folder snapshot detacher.
    for (const field of ['characters', 'worlds']) {
      for (const id of scope[field]) {
        const index = meta[field].findIndex(entry => entry.id === id);
        if (index < 0) continue; // A queued mutation for a removed world can be a no-op.
        if (meta[field].some((entry, i) => i !== index && entry.id === id)) throw new Error('Duplicate save record identity');
        records[field].push({ id, index, raw: JSON.stringify(meta[field][index]) });
      }
    }
    return records;
  }

  function applyCharacterPending(character, meta) {
    const id = character.id, patch = pending.get(id);
    const changes = [...(pendingMutations.get(id)?.entries() || [])];
    if (patch) Object.assign(character, patch);
    for (const [, change] of changes) change.mutate(character, meta);
    return patch || changes.length ? { id, patch, changes } : null;
  }

  function prepareWithPending(meta, capture, { baselineRaw = null, skipEmpty = false } = {}) {
    let receipts = []; // Only acknowledge mutations demonstrably included in the successful write.
    if (!window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.()) {
      try {
        for (const character of (meta?.characters || [])) {
          const receipt = applyCharacterPending(character, meta);
          if (receipt) receipts.push(receipt);
        }
      } catch (error) {
        // Canonical callers provide the exact browser JSON they parsed. A
        // malformed mutation may have modified any part of that parsed object.
        // Reconstruct from the untouched baseline, then isolate each affected
        // character on an exceptional-only private copy. No extra copy on
        // successful saves and no extra writes on quota/serialization failure.
        if (typeof baselineRaw !== 'string' || window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.()) throw error;
        meta = JSON.parse(baselineRaw);
        receipts = [];
        recoveredBatches++;
        const ids = (meta.characters || []).map(character => character.id).filter(id => pending.has(id) || pendingMutations.has(id));
        for (const id of ids) {
          try {
            const candidate = JSON.parse(JSON.stringify(meta)); // Roll back all partial changes if this character's queued mutation throws.
            const character = candidate.characters.find(entry => entry.id === id);
            const receipt = applyCharacterPending(character, candidate);
            if (receipt) { meta = candidate; receipts.push(receipt); }
          } catch { rejectedCharacters++; } // Leave that character's receipts pending for repair/retry.
        }
      }
    }
    if (skipEmpty && !receipts.length) return null;
    const captured = capture(meta);
    return { captured, receipts };
  }

  function acknowledge(receipts) {
    for (const { id, patch, changes } of receipts) {
      if (patch && pending.get(id) === patch) pending.delete(id);
      const live = pendingMutations.get(id);
      for (const [key, change] of changes) if (live?.get(key) === change) live.delete(key);
      if (live && !live.size) pendingMutations.delete(id);
    }
  }

  function commitWithPending(meta, capture, options) {
    const prepared = prepareWithPending(meta, capture, options);
    if (!prepared) return true;
    localStorage.setItem(META_KEY, JSON.stringify(prepared.captured)); // On failure no receipts are acknowledged.
    canonicalWriteRevision++;
    acknowledge(prepared.receipts);
    return true;
  }

  function hasUnscopedPending() {
    // Reject legacy arbitrary mutations before any expensive speculative capture.
    for (const changes of pendingMutations.values()) {
      for (const change of changes.values()) if (change.scope === null) return true;
    }
    return false;
  }

  // Loot and progression saves share one worker and often come due together. Running them in turn stops one
  // from pushing the other onto the synchronous fallback, and the first usually saves the second's changes too.
  let backgroundTail = null;
  async function inBackgroundTurn(run) {
    while (backgroundTail) await backgroundTail;
    const turn = run(); // Never rejects: commitInBackground turns errors into a result.
    backgroundTail = turn;
    try { return await turn; } finally { if (backgroundTail === turn) backgroundTail = null; }
  }

  function commitMemberInBackground(options) {
    if (!options.worldId) return Promise.resolve('fallback');
    return inBackgroundTurn(() => commitInBackground(options));
  }

  // Queued progression only. Pending changes stay with the character who earned them, so unlike a member
  // save this needs no live capture or owner check. Anything unusual falls back to the synchronous flush.
  async function flushInBackground() {
    if (!window.HobunjiAutosaveScheduler?.canMergeMetadata?.() || window.document?.hidden) return flush();
    const isCurrent = () => hasPending() && !window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.();
    const attempt = () => inBackgroundTurn(async () => isCurrent() ? commitInBackground({ capture: meta => meta, isCurrent }) : 'cancelled');
    let result = await attempt();
    if (result === 'conflict') result = await attempt(); // One bounded retry for an intervening canonical write.
    if (result === 'conflict' || result === 'fallback') return flush();
    return result !== 'write-failed'; // A failed write keeps its changes pending, as flush() does.
  }

  async function commitInBackground({ worldId = null, capture, isCurrent, onCaptured }) {
    const scheduler = window.HobunjiAutosaveScheduler;
    if (!scheduler?.canMergeMetadata?.()) return 'fallback';
    try {
      // Parsing and live capture cannot share one long task. Recheck the exact
      // baseline before applying live state; concurrent edits must win.
      const parseStarted = now();
      if (!isCurrent()) return 'cancelled';
      if (hasUnscopedPending()) { backgroundFallbacks++; return 'fallback'; }
      const revision = storageRevision(), writeRevision = canonicalWriteRevision; // Detect intervening writes even when the bytes return to their original value.
      const raw = localStorage.getItem(META_KEY);
      const baselineIsCurrent = () => canonicalWriteRevision === writeRevision && storageRevision() === revision && localStorage.getItem(META_KEY) === raw;
      const meta = JSON.parse(raw || 'null');
      recordStage('parseMs', parseStarted);
      if (!meta) return 'fallback';
      await scheduler.wait(120);
      if (!isCurrent()) return 'cancelled';
      if (!baselineIsCurrent()) { backgroundConflicts++; return 'conflict'; }
      if (hasUnscopedPending()) { backgroundFallbacks++; return 'fallback'; }
      const captureStarted = now();
      const prepared = prepareWithPending(meta, capture, { baselineRaw: raw });
      const scope = receiptScope(prepared.receipts);
      if (!scope || prepared.captured !== meta) { backgroundFallbacks++; return 'fallback'; }
      if (worldId) scope.worlds.add(worldId);
      if (!scope.characters.size && !scope.worlds.size) { acknowledge(prepared.receipts); return 'saved'; } // Nothing to change in this save.
      const records = serializeScopedRecords(meta, scope); // Only the touched world/character payloads are stringified synchronously.
      const readSeed = window.WorldMetaStore?.captureHotReadFields?.(meta, worldId || window.__hobunjiPlayerProfile?.worldId); // Exact small fields from the same capture, detached before yielding.
      onCaptured?.();
      recordStage('captureMs', captureStarted);
      let merged = await scheduler.mergeMetadata(raw, records, { timeout: 1200 });
      if (merged === null && scheduler.isWorkerBusy?.() && isCurrent() && baselineIsCurrent()) {
        await scheduler.wait(120); // One bounded opportunity for a folder hash already using the shared worker to finish.
        if (isCurrent() && baselineIsCurrent()) merged = await scheduler.mergeMetadata(raw, records, { timeout: 1200 });
      }
      if (!isCurrent()) return 'cancelled';
      if (!baselineIsCurrent()) { backgroundConflicts++; return 'conflict'; }
      if (typeof merged !== 'string') { backgroundFallbacks++; return 'fallback'; }
      const writeStarted = now();
      try { localStorage.setItem(META_KEY, merged); }
      catch (_) { failedFlushes++; return 'write-failed'; }
      finally { recordStage('writeMs', writeStarted); } // Keep every receipt and dirty flag for the normal retry.
      canonicalWriteRevision++;
      acknowledge(prepared.receipts);
      try { window.WorldMetaStore?.primeHotReadFields?.(readSeed); } catch (_) {} // Cache bookkeeping cannot invalidate a committed save.
      backgroundCommits++;
      return 'saved';
    } catch (_) { backgroundFallbacks++; return 'fallback'; }
  }

  function stageMutation(key, mutate, scope = null) {
    const characterId = window.__hobunjiPlayerProfile?.characterId; // The current character owns the in-memory delta until a verified folder commit or later browser flush.
    if (!characterId || typeof key !== 'string' || !key || typeof mutate !== 'function') return false;
    let changes = pendingMutations.get(characterId); // Stable keys collapse repeated attempts at one lock rather than retaining every mutation closure.
    if (!changes) pendingMutations.set(characterId, changes = new Map());
    changes.set(key, { mutate, scope: scope === 'character' ? scope : scope?.worldId ? { worldId: scope.worldId } : null }); // Unscoped callers remain fully supported.
    return true;
  }

  // Each save rewrites the whole blob (off-thread merge when available) and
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
      const commit = () => { queued = false; void flushInBackground(); };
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

  window.CharacterMetaSave = Object.freeze({ META_KEY, update, schedule, stageMutation, flush, capturePending, commitWithPending, commitMemberInBackground, serializeScopedRecords, hasPending, diagnostics: () => ({ recoveredBatches, rejectedCharacters, failedFlushes, backgroundCommits, backgroundConflicts, backgroundFallbacks, backgroundTiming: { ...backgroundTiming }, pendingCharacters: new Set([...pending.keys(), ...pendingMutations.keys()]).size }) });
})();
