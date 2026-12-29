// Hobunji Save Checkpoints — folder-first manual + rolling autosave recovery snapshots.
// The canonical save remains characters/worlds/farm-layouts in the primary folder (or
// localStorage when no folder is active). Recovery history is independent so a bad
// autosave cannot destroy the player's last explicit manual or older rolling save.
(() => {
  'use strict';

  if (window.HobunjiSaveCheckpoints) return;

  const MANUAL_KEY = 'hobunjiSaveCheckpoint.manual.v1';
  const CAMPFIRE_KEY = 'hobunjiSaveCheckpoint.campfire.v1';
  const AUTO_KEY = 'hobunjiSaveCheckpoint.auto.v1';
  const AUTO_PREVIOUS_KEY = 'hobunjiSaveCheckpoint.autoPrevious.v1';
  const PRE_RESTORE_KEY = 'hobunjiSaveCheckpoint.preRestore.v1';
  const SLOT_KEYS = Object.freeze({
    manual: MANUAL_KEY,
    campfire: CAMPFIRE_KEY,
    mapChange: 'hobunjiSaveCheckpoint.mapChange.v1', // Travel saves never rotate ordinary autosaves.
    auto: AUTO_KEY,
    autoPrevious: AUTO_PREVIOUS_KEY,
    preRestore: PRE_RESTORE_KEY,
  });
  const RECOVERY_IMPORT_FILES = Object.freeze({ // Filenames accepted from an exported recovery folder/ZIP without using File System Access.
    'manual.json': 'manual',
    'campfire.json': 'campfire',
    'map-change.json': 'mapChange',
    'autosave-latest.json': 'auto',
    'autosave-previous.json': 'autoPrevious',
    'pre-restore.json': 'preRestore',
  });
  const EMERGENCY_IMPORT_SESSION_KEY = 'hobunjiEmergencyRecoveryImported.v1';
  const CHECKPOINT_VERSION = 1;
  const AUTO_INTERVAL_MS = 90000; // Each checkpoint flushes and serializes the whole live save; every 30 s was a steady source of hitches on large saves.
  const AUTO_GRACE_MS = 45000;
  const AUTO_PREVIOUS_MIN_AGE_MS = 5 * 60 * 1000;
  const RECOVERY_READ_TIMEOUT_MS = 3000; // Folder/File-System-Access reads may never settle after an I/O/browser failure; recovery must remain usable instead of hanging forever.
  const MODAL_ID = 'hobunjiSaveRecoveryModal';
  const MANUAL_BUTTON_ID = 'menuManualSaveBtn';
  const RECOVERY_BUTTON_ID = 'menuRecoveryBtn';

  let hydratedAt = 0; // Keeps browser-fallback autosaves out of the load/hydration danger window.
  let autoTimer = null; // Folder autosync owns normal folder recovery; this timer is for browser fallback only.
  let lastAutosaveFingerprint = null; // Lazily compare only against the current durable browser checkpoint.
  let fingerprintRecord = null; // Record identity invalidates the fingerprint after quota eviction, import or cross-tab changes.
  let recoveryMirrorPromise = null; // Serializes folder->browser recovery reconciliation.
  let autosavesWritten = 0; // Mobile-visible count of recovery autosaves created.
  let autosavesSkipped = 0; // Mobile-visible count of intentionally skipped autosaves.
  let manualSavesWritten = 0; // Mobile-visible count of explicit pause-menu manual checkpoints.
  let campfireSavesWritten = 0; // Mobile-visible count of explicit campfire checkpoints, kept separate from pause-menu manual saves.
  let restoresApplied = 0; // Mobile-visible count of completed recoveries.
  let folderRecoveryReads = 0; // Mobile-visible count of folder recovery slot reads.
  let folderRecoveryWrites = 0; // Mobile-visible count of folder recovery slot writes.
  let folderBaselineSeeds = 0; // Counts primary-folder baselines created when upgrading folders with no history.
  let restoreRollbacks = 0; // Counts failed restores that successfully rolled the folder back.
  let lastAction = 'initialized'; // Latest checkpoint operation shown in diagnostics.
  const folderOnlyRecords = new Map(); // Keeps disk-backed checkpoints usable for rotation and recovery when their browser mirrors do not fit.
  const browserRecordCache = new Map(); // Reuses validated browser checkpoint objects until the underlying storage string changes.
  let browserCheckpointParses = 0; // Mobile diagnostic for full checkpoint JSON parses avoided by the record cache.
  let browserMirrorsSkipped = 0; // Mobile diagnostics count optional mirrors rejected by the browser quota.
  let lastBrowserMirrorWarning = ''; // Recovery UI explains why checkpoints are available from the folder only.
  let lastError = ''; // Latest checkpoint/recovery failure shown in diagnostics.
  let lastIntegrityWarning = ''; // Latest suspicious-state reason shown in diagnostics.
  let lastRecoveryReadErrors = {}; // Per-slot folder-read failures distinguish "could not read" from a genuinely absent checkpoint.
  let emergencyRecoveryImportActive = (() => { // Survives a same-tab reload long enough to keep recovery away from a wedged folder handle.
    try { return window.sessionStorage?.getItem?.(EMERGENCY_IMPORT_SESSION_KEY) === '1'; } catch { return false; }
  })();
  let emergencyRecoveryImportSummary = emergencyRecoveryImportActive ? 'Imported recovery history is active.' : '';

  function snapshotApi() {
    return window.HobunjiSaveSnapshot || null;
  }

  function runtimeSaveApi() {
    return window.HobunjiRuntimeSave || null;
  }

  function folderApi() {
    return window.LocalSaveFolder || null;
  }

  function withRecoveryReadTimeout(promise, label) {
    let timer = null; // Cleared on every settled read so successful folder access does not leave delayed timeout work behind.
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${RECOVERY_READ_TIMEOUT_MS / 1000}s`)), RECOVERY_READ_TIMEOUT_MS);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  function validateRecord(record) {
    if (!record || record.checkpointVersion !== CHECKPOINT_VERSION || !record.snapshot) return null;
    snapshotApi()?.validate?.(record.snapshot);
    return record;
  }

  function safeValidateRecord(record) {
    try { return validateRecord(record); } catch { return null; }
  }

  function basename(value) {
    return String(value || '').replace(/\\/g, '/').split('/').filter(Boolean).pop()?.toLowerCase() || '';
  }

  async function inflateZipEntry(bytes, method) {
    if (method === 0) return bytes; // Stored ZIP entry.
    if (method !== 8) throw new Error(`Unsupported ZIP compression method ${method}.`);
    if (typeof DecompressionStream !== 'function') throw new Error('This browser cannot decompress ZIP recovery files. Extract the ZIP and drop the JSON files instead.');
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function recoveryFilesFromZip(file) {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const minOffset = Math.max(0, bytes.length - 65557); // ZIP EOCD may be followed by a comment up to 65535 bytes.
    let eocd = -1;
    for (let offset = bytes.length - 22; offset >= minOffset; offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
    }
    if (eocd < 0) throw new Error('Could not find the ZIP directory.');
    const entryCount = view.getUint16(eocd + 10, true);
    let centralOffset = view.getUint32(eocd + 16, true);
    const decoder = new TextDecoder();
    const entries = [];

    for (let index = 0; index < entryCount; index++) {
      if (view.getUint32(centralOffset, true) !== 0x02014b50) throw new Error('Recovery ZIP directory is malformed.');
      const flags = view.getUint16(centralOffset + 8, true);
      const method = view.getUint16(centralOffset + 10, true);
      const compressedSize = view.getUint32(centralOffset + 20, true);
      const filenameLength = view.getUint16(centralOffset + 28, true);
      const extraLength = view.getUint16(centralOffset + 30, true);
      const commentLength = view.getUint16(centralOffset + 32, true);
      const localOffset = view.getUint32(centralOffset + 42, true);
      const filename = decoder.decode(bytes.slice(centralOffset + 46, centralOffset + 46 + filenameLength));
      centralOffset += 46 + filenameLength + extraLength + commentLength;
      if (filename.endsWith('/') || !RECOVERY_IMPORT_FILES[basename(filename)]) continue;
      if (flags & 0x1) throw new Error('Encrypted recovery ZIP files are not supported.');
      if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error(`Recovery ZIP entry "${filename}" is malformed.`);
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const raw = bytes.slice(dataOffset, dataOffset + compressedSize);
      const inflated = await inflateZipEntry(raw, method);
      const text = decoder.decode(inflated);
      entries.push({ name: filename, text: async () => text });
    }
    return entries;
  }

  async function importRecoveryFiles(files) {
    await ensureRecoveryDb();
    const sources = [];
    for (const file of Array.from(files || [])) {
      if (!file) continue;
      if (basename(file.name).endsWith('.zip')) {
        sources.push(...await recoveryFilesFromZip(file));
      } else {
        sources.push(file);
      }
    }

    const imported = [];
    const errors = [];
    for (const file of sources) {
      const filename = basename(file.webkitRelativePath || file.name);
      const slot = RECOVERY_IMPORT_FILES[filename];
      if (!slot) continue;
      try {
        const parsed = JSON.parse(await file.text());
        const record = safeValidateRecord(parsed);
        if (!record) throw new Error('not a valid Hobunji recovery checkpoint');
        await writeSlot(slot, record);
        imported.push(slot);
      } catch (error) {
        errors.push(`${filename}: ${String(error?.message || error)}`);
      }
    }
    if (!imported.length) {
      throw new Error(errors.length
        ? `No usable checkpoints were imported. ${errors.join(' | ')}`
        : 'No recognized recovery checkpoints were found. Drop the recovery ZIP or the JSON files inside its recovery folder.');
    }

    emergencyRecoveryImportActive = true;
    emergencyRecoveryImportSummary = `Imported ${[...new Set(imported)].length} recovery checkpoint(s) without using the stuck folder handle.`;
    lastRecoveryReadErrors = {};
    lastAction = 'recovery-files-imported';
    lastError = errors.join('; ');
    try { window.sessionStorage?.setItem?.(EMERGENCY_IMPORT_SESSION_KEY, '1'); } catch {}
    return { ok: true, imported: [...new Set(imported)], errors };
  }

  // Browser recovery history is independent of the canonical localStorage save.
  // Commit every existing legacy slot before releasing any of its quota.
  const recoveryDbFactory = typeof indexedDB !== 'undefined' ? indexedDB : null; // Preview/test browsers without IDB retain the legacy adapter.
  const recoveryDbRecords = new Map(); // Synchronous integrity checks reuse only committed records.
  let recoveryDbReady = false, recoveryDbError = ''; // Visible in the recovery panel and debug snapshot.
  let recoveryDbInit = null; // All async save/restore operations join one migration.
  let checkpointQueue = Promise.resolve(); // Serializes browser writes and rolling rotation within this page.
  let restoreInProgress = false; // Prevents concurrent recovery and newly scheduled checkpoint saves.
  const hiddenFolderSlots = new Set(); // Stale mirrors must not be offered when the authoritative folder has no slot.
  function queueCheckpoint(operation) {
    const next = checkpointQueue.then(operation);
    checkpointQueue = next.catch(() => {});
    return next;
  }
  const RECOVERY_DB = 'hobunjiSaveCheckpoints';
  const RECOVERY_STORE = 'records';
  const RECOVERY_TRANSACTION_TIMEOUT_MS = 15000; // Abort a hung recovery transaction without discarding its source data.

  function openRecoveryDb() {
    return new Promise((resolve, reject) => {
      const request = recoveryDbFactory.open(RECOVERY_DB, 1);
      let rejected = false; // A blocked upgrade must not leave the recovery UI hanging.
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(RECOVERY_STORE)) request.result.createObjectStore(RECOVERY_STORE);
      };
      const timer = setTimeout(() => { rejected = true; reject(new Error('Recovery database open timed out.')); }, RECOVERY_READ_TIMEOUT_MS);
      request.onblocked = () => { clearTimeout(timer); rejected = true; reject(new Error('Recovery database is blocked by another tab.')); };
      request.onerror = () => { clearTimeout(timer); reject(request.error || new Error('Could not open recovery database.')); };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (rejected) request.result.close();
        else resolve(request.result);
      };
    });
  }

  async function recoveryDbTransaction(mode, run) {
    const db = await openRecoveryDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RECOVERY_STORE, mode);
        const timer = setTimeout(() => { try { tx.abort(); } catch {} }, RECOVERY_TRANSACTION_TIMEOUT_MS);
        tx.oncomplete = () => { clearTimeout(timer); resolve(); };
        // Request errors abort the transaction by default; wait for abort, not an individual request.
        tx.onabort = () => { clearTimeout(timer); reject(tx.error || new Error('Recovery database transaction aborted.')); };
        try { run(tx.objectStore(RECOVERY_STORE)); }
        catch (error) { clearTimeout(timer); try { tx.abort(); } catch {} reject(error); }
      });
    } finally { db.close(); }
  }

  function ensureRecoveryDb() {
    if (!recoveryDbFactory) return Promise.resolve(false);
    if (recoveryDbInit) return recoveryDbInit;
    window.HobunjiStorageQuota?.protectRecoveryMigration?.(); // Prevent quota eviction until legacy records are safely copied.
    // Capture legacy bytes now, before any other save writer can evict them.
    const legacy = new Map(); // Exact raw bytes allow safe conditional removal after commit.
    for (const key of Object.values(SLOT_KEYS)) {
      try {
        const raw = localStorage.getItem(key);
        const record = raw ? safeValidateRecord(JSON.parse(raw)) : null;
        if (record) legacy.set(key, { raw, record });
      } catch {}
    }
    const committed = new Map(); // Published to the read cache only after transaction completion.
    recoveryDbInit = recoveryDbTransaction('readwrite', store => {
      for (const key of Object.values(SLOT_KEYS)) {
        const request = store.get(key);
        request.onsuccess = () => {
          const raw = request.result;
          let record = null;
          try { if (raw) record = safeValidateRecord(JSON.parse(raw)); } catch {}
          const old = legacy.get(key);
          if (old && (!record || Number(old.record.savedAt) > Number(record.savedAt))) {
            store.put(old.raw, key);
            committed.set(key, old.record);
          } else if (record) committed.set(key, record);
        };
      }
    }).then(() => {
      for (const [key, record] of committed) recoveryDbRecords.set(key, record);
      recoveryDbReady = true;
      for (const [key, old] of legacy) {
        try {
          if (localStorage.getItem(key) === old.raw) localStorage.removeItem(key);
        } catch {} // A redundant legacy copy is harmless; never delete uncommitted history.
      }
      window.HobunjiStorageQuota?.finishRecoveryMigration?.();
      return true;
    }).catch(error => {
      recoveryDbError = String(error?.message || error);
      return false; // Legacy data remains intact; do not claim an uncommitted backup is durable.
    });
    return recoveryDbInit;
  }

  async function requireRecoveryDb() {
    if (!await ensureRecoveryDb()) throw new Error('Recovery database unavailable: ' + (recoveryDbError || 'IndexedDB not available'));
  }


  const DAMAGED_ARCHIVE_PREFIX = 'damaged-browser-save.v1:'; // Independent records; rolling checkpoint rotation never replaces them.
  async function archiveDamagedBrowserSave(archive) {
    if (archive?.format !== 'hobunji-damaged-browser-save-v1' || typeof archive.metaRaw !== 'string') throw new Error('Invalid original save archive.');
    await requireRecoveryDb();
    const key = DAMAGED_ARCHIVE_PREFIX + Date.now() + ':' + Math.random().toString(36).slice(2);
    await queueCheckpoint(() => recoveryDbTransaction('readwrite', store => { store.add(archive, key); }));
    return key;
  }

  async function readDamagedBrowserArchives() {
    await requireRecoveryDb();
    const archives = [];
    await recoveryDbTransaction('readonly', store => {
      const request = store.getAllKeys();
      request.onsuccess = () => {
        for (const key of request.result) {
          if (typeof key !== 'string' || !key.startsWith(DAMAGED_ARCHIVE_PREFIX)) continue;
          const read = store.get(key);
          read.onsuccess = () => { if (read.result) archives.push(read.result); };
        }
      };
    });
    return archives;
  }

  function downloadDamagedBrowserSave(archive) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'hobunji-damaged-save-' + Date.now() + '.json';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshRecoveryDb() {
    if (!recoveryDbFactory || !await ensureRecoveryDb()) return;
    await queueCheckpoint(async () => {
      const fresh = new Map(); // A complete read transaction replaces the cache only after it succeeds.
      await recoveryDbTransaction('readonly', store => {
        for (const key of Object.values(SLOT_KEYS)) {
          const request = store.get(key);
          request.onsuccess = () => {
            try { const record = safeValidateRecord(JSON.parse(request.result || 'null')); if (record) fresh.set(key, record); } catch {}
          };
        }
      });
      recoveryDbRecords.clear();
      for (const [key, record] of fresh) recoveryDbRecords.set(key, record);
      recoveryDbError = '';
    });
  }

  function readRecord(key) {
    if (recoveryDbRecords.has(key)) return recoveryDbRecords.get(key);
    try {
      const raw = localStorage.getItem(key);
      const cached = browserRecordCache.get(key);
      if (cached && cached.raw === raw) return cached.record;
      const record = raw ? safeValidateRecord(JSON.parse(raw)) : null;
      if (raw) browserCheckpointParses++;
      browserRecordCache.set(key, { raw, record }); // Still detects external/cross-tab changes and quota evictions on the next read.
      return record;
    } catch {
      browserRecordCache.delete(key);
      return null;
    }
  }

  async function writeRecord(key, record, committedRaw = null) {
    const raw = committedRaw ?? JSON.stringify(record); // Freeze the exact bytes before async I/O.
    if (recoveryDbFactory) {
      await requireRecoveryDb();
      return queueCheckpoint(async () => {
        await recoveryDbTransaction('readwrite', store => store.put(raw, key));
        recoveryDbRecords.set(key, JSON.parse(raw));
        browserRecordCache.delete(key);
      }); // Never delete a legacy entry created by an older build after migration.
    }
    localStorage.setItem(key, raw);
    browserRecordCache.set(key, { raw, record });
  }

  function readSlot(slot) {
    const key = SLOT_KEYS[slot]; // Shared slot names keep browser fallback aligned with folder recovery filenames.
    if (recoveryDbFactory && !emergencyRecoveryImportActive && folderRecoveryAvailable() && hiddenFolderSlots.has(slot)) return null;
    const browserRecord = key ? readRecord(key) : null; // Browser fallback stays independent when the folder is disconnected or imports are active.
    if (recoveryDbFactory && !emergencyRecoveryImportActive && folderRecoveryAvailable() && folderOnlyRecords.has(slot)) return folderOnlyRecords.get(slot); // Disk-only fallback can be newer than a failed DB mirror.
    if (browserRecord) return browserRecord;
    return !emergencyRecoveryImportActive && folderRecoveryAvailable() ? folderOnlyRecords.get(slot) || null : null;
  }

  async function writeSlot(slot, record, committedRaw = null) {
    const key = SLOT_KEYS[slot];
    if (!key) throw new Error(`Unknown checkpoint slot: ${String(slot)}`);
    await writeRecord(key, record, committedRaw);
    folderOnlyRecords.delete(slot);
    hiddenFolderSlots.delete(slot);
    return recoveryDbFactory ? recoveryDbRecords.get(key) : record;
  }

  async function mirrorFolderRecord(slot, record, committedRaw = null) {
    try {
      await writeSlot(slot, record, committedRaw);
      folderOnlyRecords.set(slot, record); // Retain readable disk history even if a later mirror evicts this browser copy.
      return record;
    } catch (error) {
      if (!recoveryDbFactory && !window.HobunjiStorageQuota?.isQuotaError?.(error)) throw error;
      if (!recoveryDbFactory) localStorage.removeItem(SLOT_KEYS[slot]); // An outdated browser mirror must not hide the newer disk-backed record.
      hiddenFolderSlots.delete(slot);
      folderOnlyRecords.set(slot, record);
      browserMirrorsSkipped++;
      lastBrowserMirrorWarning = 'Browser recovery storage is unavailable. Recovery checkpoints are saved in the Primary Save Folder; some browser copies were skipped.';
      return record;
    }
  }

  let committedRecoveryMirrors = 0; // Counts mirrors using disk JSON without a second serialization.
  async function persistFolderRecord(slot, record) {
    const written = await writeFolderSlot(slot, record);
    if (!written) throw new Error('The recovery folder is unavailable.');
    if (typeof written === 'string') {
      // Parse the committed bytes, not the potentially mutated input. The
      // cached browser record and quota fallback must describe the disk copy.
      const committed = JSON.parse(written);
      committedRecoveryMirrors++;
      return mirrorFolderRecord(slot, committed, written);
    }
    return mirrorFolderRecord(slot, record); // Older save adapters return only the record.
  }

  async function removeSlot(slot) {
    const key = SLOT_KEYS[slot]; // Folder authority clears stale browser history for recovery slots the folder does not contain.
    if (key) {
      if (recoveryDbFactory) {
        await requireRecoveryDb();
        await queueCheckpoint(async () => {
          await recoveryDbTransaction('readwrite', store => store.delete(key));
          recoveryDbRecords.delete(key);
        });
      }
      localStorage.removeItem(key);
      browserRecordCache.delete(key);
    }
    folderOnlyRecords.delete(slot);
  }

  function activeIds() {
    const profile = window.__hobunjiPlayerProfile || {};
    return {
      characterId: String(profile.characterId || ''),
      worldId: String(profile.worldId || ''),
    };
  }

  function numericInventoryTotal(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
    let total = 0;
    for (const count of Object.values(value)) {
      const numeric = Number(count);
      if (Number.isFinite(numeric) && numeric > 0) total += numeric;
    }
    return total;
  }

  let checkpointNativeSizePasses = 0, checkpointLegacySizePasses = 0; // Counts fast native and compatibility size calculations.
  function checkpointPayloadBytes(snapshot) {
    // Normal canonical saves have no runtime-only meshes. Avoid a JS replacer
    // callback at every property of multi-MB snapshots on that common path.
    try {
      const raw = JSON.stringify(snapshot || null);
      if (!raw.includes('"_mesh":')) { checkpointNativeSizePasses++; return raw.length; }
    } catch { /* Legacy cyclic runtime meshes must still use the original exclusion. */ }
    checkpointLegacySizePasses++;
    return JSON.stringify(snapshot || null, (key, value) => key === '_mesh' ? undefined : value).length;
  }

  let checkpointSizeReuses = 0; // Full snapshot JSON passes avoided using exact folder delta lengths.
  let checkpointStatsBuilds = 0; // Diagnostic: number of full checkpoint statistics serializations.
  function checkpointStats(snapshot, canonicalPayloadLength) {
    checkpointStatsBuilds++;
    const meta = snapshot?.meta || {};
    const ids = activeIds();
    const character = (meta.characters || []).find(entry => String(entry?.id || '') === ids.characterId) || null;
    const world = (meta.worlds || []).find(entry => String(entry?.id || '') === ids.worldId) || null;
    const member = world?.members?.[ids.characterId] || null;
    const memberInventory = member?.nonGearInventory || {};
    const worldStorage = world?.storage || {};
    const reuseSize = Number.isSafeInteger(canonicalPayloadLength) && canonicalPayloadLength > 0; // Only supplied by the detached folder capture.
    if (reuseSize) checkpointSizeReuses++;
    return {
      bytes: reuseSize ? canonicalPayloadLength : checkpointPayloadBytes(snapshot),
      canonicalBytes: true, // Marks bytes as already excluding runtime-only _mesh payloads so integrityRisk can trust it instead of re-serializing the baseline every autosave.
      characterCount: (meta.characters || []).length,
      worldCount: (meta.worlds || []).length,
      memberInventoryKeys: Object.keys(memberInventory).length,
      memberInventoryUnits: numericInventoryTotal(memberInventory),
      worldStorageKeys: Object.keys(worldStorage).length,
      worldStorageUnits: numericInventoryTotal(worldStorage),
      livestockCount: (Array.isArray(world?.livestock) ? world.livestock.length : 0)
        + Object.values(world?.incubators?.barns || {}).reduce((count, barn) => count + (barn.additions || []).reduce((n, addition) => n + (addition.slots || []).filter(slot => slot.baby).length, 0), 0), // Nursery-to-incubator transfers do not look like lost livestock.
      stableCount: Array.isArray(character?.stable) ? character.stable.length : 0,
    };
  }

  function integrityRisk(previousRecord, nextSnapshot, nextStats = null) {
    if (!previousRecord?.snapshot) return '';
    const previousStats = previousRecord.stats || checkpointStats(previousRecord.snapshot); // Legacy checkpoint records may carry byte counts inflated by accidentally serialized treasure meshes.
    const before = previousStats.canonicalBytes === true
      ? previousStats
      : { ...previousStats, bytes: checkpointPayloadBytes(previousRecord.snapshot) }; // Only legacy stats are recomputed; re-serializing the whole baseline on every 30s autosave/folder write was a main-thread hitch.
    const after = nextStats || checkpointStats(nextSnapshot);
    const nextActive = activeIds(); // Current farmer/world prevents unrelated save slots from sharing farm-specific reset heuristics.
    const previousActive = previousRecord.active || {};
    const sameActiveSave = previousActive.characterId === nextActive.characterId && previousActive.worldId === nextActive.worldId;
    if (before.characterCount > after.characterCount) return 'character count unexpectedly dropped';
    if (before.worldCount > after.worldCount) return 'world count unexpectedly dropped';
    if (before.bytes >= 1000 && after.bytes < before.bytes * 0.6) return 'save payload shrank by more than 40%';
    if (!sameActiveSave) return '';
    if (before.memberInventoryKeys >= 3 && after.memberInventoryKeys === 0) return 'active farmer inventory suddenly became empty';
    if (before.memberInventoryUnits >= 10 && after.memberInventoryUnits === 0) return 'active farmer inventory count suddenly became zero';
    if (before.worldStorageKeys >= 3 && after.worldStorageKeys === 0) return 'farm storage suddenly became empty';
    if (before.worldStorageUnits >= 10 && after.worldStorageUnits === 0) return 'farm storage count suddenly became zero';
    if (before.livestockCount >= 2 && after.livestockCount === 0) return 'world livestock suddenly became empty';
    if (before.stableCount >= 2 && after.stableCount === 0) return 'stable animals suddenly became empty';
    return '';
  }

  function isHydrated() {
    return window.__hobunjiGameStarted === true && runtimeSaveApi()?.isReady?.() === true;
  }

  function folderIsPrimary() {
    const status = folderApi()?.getStatus?.();
    return status?.state === 'ready' && status?.autoSyncArmed === true;
  }

  function folderRecoveryAvailable() {
    const status = folderApi()?.getStatus?.(); // Recovery history is independent of canonical health: a retained folder handle may still expose recovery files while canonical inspection reports an error.
    return Boolean(status?.folderName)
      && status?.state !== 'not-configured'
      && status?.state !== 'unsupported'
      && typeof folderApi()?.readRecoveryCheckpoint === 'function';
  }

  function markHydrated() {
    if (!hydratedAt && isHydrated()) hydratedAt = Date.now();
  }

  function flushLiveState(reason) {
    const runtime = runtimeSaveApi();
    if (!runtime?.isReady?.()) throw new Error('The live farm save is not ready yet. Wait until the game has finished loading.');
    const result = runtime.flushNow({ reason });
    if (!result?.ok) throw new Error(result?.error || 'Could not flush the live farm state.');
  }

  function explicitFolderAvailable() {
    const status = folderApi()?.getStatus?.(); // An explicit save chooses the push direction even if autosync has not been armed yet.
    return status?.state === 'ready' && Boolean(status.folderName) && typeof folderApi()?.syncSnapshot === 'function';
  }

  function captureLiveSnapshot(reason, useFolder) {
    const runtime = runtimeSaveApi(); // Direct folder capture skips every browser write, including unrelated backup sidecars.
    if (useFolder && typeof runtime?.captureSnapshot === 'function') {
      const result = runtime.captureSnapshot({ reason }); // Serialization errors still block unsafe/stale folder writes.
      if (!result?.ok || !result.snapshot) throw new Error(result?.error || 'Could not capture the live folder save.');
      return result.snapshot;
    }
    flushLiveState(reason);
    return snapshotApi()?.capture?.({ strict: true });
  }

  function createRecord(kind, snapshot, reason, savedAt = Date.now(), stats = null) {
    return {
      checkpointVersion: CHECKPOINT_VERSION,
      kind,
      savedAt,
      reason,
      active: activeIds(),
      summary: snapshotApi().summary(snapshot),
      stats: stats || checkpointStats(snapshot),
      snapshot,
    };
  }

  function baselineRecord() {
    return readSlot('auto') || readSlot('mapChange') || readSlot('manual') || readSlot('campfire');
  }

  function evaluateSnapshotForFolderWrite(snapshot, { recoveryKind = 'auto', force = false, automatic = false, canonicalPayloadLength } = {}) {
    if (recoveryKind === 'restore') return { ok: true };
    if (restoreInProgress) return { ok: false, deferred: true, warning: 'Recovery is in progress.' };
    if (force) return { ok: true };
    if (recoveryDbFactory && !recoveryDbReady && !recoveryDbError) return { ok: false, deferred: true, warning: 'Recovery database is still opening.' };
    if (automatic && !isHydrated()) {
      lastAction = 'folder-write-deferred-hydration';
      return { ok: false, deferred: true, warning: 'gameplay state is still hydrating; automatic folder save is paused' };
    }
    const baseline = baselineRecord(); // Avoid stats work when no prior checkpoint exists.
    const risk = integrityRisk(baseline, snapshot, baseline?.snapshot && canonicalPayloadLength !== undefined
      ? checkpointStats(snapshot, canonicalPayloadLength) : null);
    if (!risk) return { ok: true };
    lastIntegrityWarning = risk;
    lastAction = 'folder-write-blocked-integrity';
    try { window.__farmLog?.(`Primary folder save blocked: ${risk}.`, 'warn'); } catch (_) {}
    return { ok: false, warning: risk };
  }

  function canonicalSucceededWithRecoveryWarning(status) {
    return Boolean(status?.lastError && String(status?.lastAction || '').includes('primary-recovery-error'));
  }

  async function writeFolderSlot(slot, record) {
    if (!folderIsPrimary()) return false;
    const localSave = folderApi();
    if (typeof localSave?.writeRecoveryCheckpoint !== 'function') return false;
    const written = await localSave.writeRecoveryCheckpoint(slot, record, { returnSerialized: true });
    folderRecoveryWrites++;
    return typeof written === 'string' ? written : true;
  }

  async function promoteAutosave(snapshot, { reason = 'folder-sync', savedAt = Date.now(), writeFolder = false, fingerprint = null, browserStats = null } = {}) {
    if (!writeFolder && recoveryDbFactory) {
      await requireRecoveryDb();
      const record = createRecord('autosave', snapshot, reason, savedAt, browserStats);
      const raw = JSON.stringify(record);
      return queueCheckpoint(async () => {
        let committedCurrent = null, committedPrevious = null, rotated = false, superseded = false, concurrentRisk = '';
        await recoveryDbTransaction('readwrite', store => {
          const currentRequest = store.get(AUTO_KEY), previousRequest = store.get(AUTO_PREVIOUS_KEY);
          let completed = 0;
          const read = request => { try { return safeValidateRecord(JSON.parse(request.result || 'null')); } catch { return null; } };
          const finish = () => {
            if (++completed !== 2) return;
            committedCurrent = read(currentRequest);
            committedPrevious = read(previousRequest);
            if (committedCurrent && committedCurrent.savedAt > savedAt) { superseded = true; return; }
            concurrentRisk = integrityRisk(committedCurrent, record.snapshot, record.stats); // Check against the latest durable baseline, not just this tab's cache.
            if (concurrentRisk) return;
            if (committedCurrent && (!committedPrevious || committedCurrent.savedAt - committedPrevious.savedAt >= AUTO_PREVIOUS_MIN_AGE_MS)) {
              store.put(currentRequest.result, AUTO_PREVIOUS_KEY);
              rotated = true;
            }
            store.put(raw, AUTO_KEY);
          };
          currentRequest.onsuccess = finish;
          previousRequest.onsuccess = finish;
        });
        if (superseded || concurrentRisk) {
          if (committedCurrent) recoveryDbRecords.set(AUTO_KEY, committedCurrent);
          if (committedPrevious) recoveryDbRecords.set(AUTO_PREVIOUS_KEY, committedPrevious);
          if (concurrentRisk) { lastIntegrityWarning = concurrentRisk; throw new Error('Recovery autosave blocked: ' + concurrentRisk); }
          return committedCurrent;
        }
        if (rotated) recoveryDbRecords.set(AUTO_PREVIOUS_KEY, committedCurrent);
        const durable = JSON.parse(raw);
        recoveryDbRecords.set(AUTO_KEY, durable);
        folderOnlyRecords.delete('auto'); folderOnlyRecords.delete('autoPrevious');
        hiddenFolderSlots.delete('auto'); hiddenFolderSlots.delete('autoPrevious');
        lastAutosaveFingerprint = fingerprint ?? (snapshotApi()?.fingerprint?.(snapshot) || '');
        fingerprintRecord = durable;
        autosavesWritten++;
        lastIntegrityWarning = ''; lastError = ''; lastAction = 'autosaved';
        return durable;
      });
    }
    const current = writeFolder ? safeValidateRecord(await folderApi().readRecoveryCheckpoint('auto')) : readSlot('auto'); // Disk remains authoritative when quota eviction removed a successful browser mirror.
    const previous = writeFolder ? safeValidateRecord(await folderApi().readRecoveryCheckpoint('autoPrevious')) : readSlot('autoPrevious'); // Rotation must preserve the folder history too.
    if (current && (!previous || current.savedAt - previous.savedAt >= AUTO_PREVIOUS_MIN_AGE_MS)) {
      if (writeFolder) await persistFolderRecord('autoPrevious', current);
      else await writeSlot('autoPrevious', current);
    }

    let record = createRecord('autosave', snapshot, reason, savedAt, writeFolder ? null : browserStats);
    if (writeFolder) record = await persistFolderRecord('auto', record);
    else record = await writeSlot('auto', record);
    lastAutosaveFingerprint = writeFolder ? null : (fingerprint ?? (snapshotApi()?.fingerprint?.(snapshot) || '')); // Folder delta digests already detect changes.
    fingerprintRecord = writeFolder ? null : record;
    autosavesWritten++;
    lastIntegrityWarning = '';
    lastError = '';
    lastAction = 'autosaved';

    return record;
  }

  async function onFolderSnapshotWritten(snapshot, { automatic = false, savedAt = Date.now(), recoveryKind = 'auto', reason = null } = {}) {
    if (!folderIsPrimary() || recoveryKind === 'restore') return;
    if (recoveryKind === 'mapChange') {
      const record = await persistFolderRecord('mapChange', createRecord('map-change', snapshot, reason || 'Map changed', savedAt)); // Canonical write succeeded before advancing the independent travel slot.
      lastAction = 'map-change-saved';
      return record;
    }
    if (recoveryKind === 'manual') {
      const record = await persistFolderRecord('manual', createRecord('manual', snapshot, 'manual-folder-save', savedAt)); // Disk recovery succeeds before its optional browser mirror.
      manualSavesWritten++;
      lastAction = 'manual-saved-folder';
      lastError = '';
      return record;
    }
    if (recoveryKind === 'campfire') {
      const record = await persistFolderRecord('campfire', createRecord('campfire', snapshot, 'campfire-folder-save', savedAt)); // Campfire saves advance only their own recovery point.
      campfireSavesWritten++;
      lastAction = 'campfire-saved-folder';
      lastError = '';
      return record;
    }
    return promoteAutosave(snapshot, {
      reason: reason || (automatic ? 'folder-autosync' : 'folder-save'),
      savedAt,
      writeFolder: true,
    });
  }

  async function ensureFolderBaseline() {
    await ensureRecoveryDb();
    if (!folderIsPrimary() || baselineRecord()) return false;
    const ids = activeIds();
    if (!ids.characterId || !ids.worldId) return false; // Wait until player-ready so farm-specific stats bind to the correct save slot.
    const localSave = folderApi();
    if (typeof localSave?.readPrimarySnapshot !== 'function') return false;
    const primary = await withRecoveryReadTimeout(localSave.readPrimarySnapshot(), 'Primary folder baseline read');
    if (!primary?.snapshot) return false;
    const characters = primary.snapshot.meta?.characters || []; // Confirms the selected farmer actually belongs to this canonical folder before binding a baseline.
    const worlds = primary.snapshot.meta?.worlds || []; // Confirms the selected world actually belongs to this canonical folder before binding a baseline.
    if (!characters.some(entry => String(entry?.id || '') === ids.characterId)) return false;
    if (!worlds.some(entry => String(entry?.id || '') === ids.worldId)) return false;
    const record = createRecord('autosave', primary.snapshot, 'folder-baseline', primary.savedAt || Date.now());
    await persistFolderRecord('auto', record);
    lastAutosaveFingerprint = null; // Folder-owned baseline does not need a second full snapshot serialization.
    fingerprintRecord = null;
    autosavesWritten++;
    folderBaselineSeeds++;
    lastAction = 'folder-baseline-seeded';
    lastError = '';
    return true;
  }

  async function syncRecoveryMirrorsFromFolder() {
    await ensureRecoveryDb();
    if (!folderRecoveryAvailable()) return false;
    if (recoveryMirrorPromise) {
      const result = await recoveryMirrorPromise;
      try {
        await withRecoveryReadTimeout(ensureFolderBaseline(), 'Recovery baseline preparation'); // A second caller joining an in-flight mirror gets the same bounded fail-soft behavior.
      } catch (error) {
        lastError = [lastError, `baseline: ${String(error?.message || error)}`].filter(Boolean).join('; ');
      }
      return result;
    }

    const localSave = folderApi();
    if (typeof localSave?.readRecoveryCheckpoint !== 'function' || typeof localSave?.readPrimarySnapshot !== 'function') return false;
    recoveryMirrorPromise = (async () => {
      const warnings = [];
      lastBrowserMirrorWarning = '';
      lastRecoveryReadErrors = {};
      try {
        folderRecoveryReads++;
        const slotReads = await Promise.all(Object.keys(SLOT_KEYS).map(async slot => {
          try {
            const folderRaw = await withRecoveryReadTimeout(localSave.readRecoveryCheckpoint(slot), `Recovery "${slot}" read`); // Reads run concurrently so one stuck file cannot serially delay every recovery slot.
            return { slot, folderRaw, error: '' };
          } catch (error) {
            return { slot, folderRaw: null, error: String(error?.message || error) };
          }
        }));
        for (const { slot, folderRaw, error } of slotReads) {
          if (error) {
            const browserFallback = readSlot(slot); // A folder I/O failure is not evidence that the independently mirrored browser checkpoint is invalid.
            lastRecoveryReadErrors[slot] = error;
            warnings.push(`${slot}: ${error}${browserFallback ? ' — showing browser fallback copy' : ''}`);
            continue; // Preserve any validated browser fallback; never erase recovery evidence merely because the folder read failed.
          }
          const folderRecord = safeValidateRecord(folderRaw);
          if (folderRecord) {
            hiddenFolderSlots.delete(slot);
            await mirrorFolderRecord(slot, folderRecord); // Valid folder history is the only history mirrored into browser storage once armed.
          } else {
            if (folderRaw) warnings.push(`${slot}: invalid recovery record preserved in folder`);
            hiddenFolderSlots.add(slot); // Hide immediately even if the durable deletion fails.
            folderOnlyRecords.delete(slot);
            try { await removeSlot(slot); } // Missing/invalid folder slots do not import browser history from another folder or fallback session.
            catch (error) { warnings.push(slot + ': could not clear stale browser mirror: ' + String(error?.message || error)); }
          }
        }
        try {
          await withRecoveryReadTimeout(ensureFolderBaseline(), 'Recovery baseline preparation'); // Baseline seeding can include a folder write; bound it too so the recovery modal can never wait forever behind upgrade work.
        } catch (error) {
          warnings.push(`baseline: ${String(error?.message || error)}`); // A stuck/invalid canonical world must not prevent already-readable checkpoints from being shown.
        }
        lastAutosaveFingerprint = null; // Rebuild lazily if browser fallback becomes active.
        fingerprintRecord = null;
        lastAction = warnings.length ? 'folder-recovery-mirrored-with-warnings' : 'folder-recovery-mirrored';
        lastError = warnings.length ? warnings.join('; ') : '';
        return true;
      } catch (error) {
        lastError = String(error?.message || error);
        lastAction = 'folder-recovery-mirror-error';
        return false;
      } finally {
        recoveryMirrorPromise = null;
      }
    })();
    return recoveryMirrorPromise;
  }

  function festivalCheckpointBlocked() {
    const phase = window.HobunjiQuickSave?.festivalStatus?.().phase; // A disposable festival must never replace manual/campfire/recovery checkpoints.
    return !!phase && phase !== 'idle'; // Restored but uncommitted worlds must not overwrite recovery history.
  }

  async function saveManual({ reason = 'menu-manual-save', force = false } = {}) {
    if (restoreInProgress) return { ok: false, error: 'Recovery is in progress.' };
    if (festivalCheckpointBlocked()) return { ok: false, error: 'Exit Festival Test before making a manual save.' };
    try {
      await ensureRecoveryDb();
      if (restoreInProgress) return { ok: false, error: 'Recovery is in progress.' };
      if (!isHydrated()) throw new Error('Manual save is unavailable until the farmer and farm finish loading.');
      const useFolder = explicitFolderAvailable(); // Manual saves can target a connected folder before its first successful push.
      const snapshot = captureLiveSnapshot('manual-checkpoint', useFolder);
      if (!snapshot) throw new Error('Save snapshot system is unavailable.');

      // Browser-only records are captured before asynchronous persistence. Reuse the exact
      // same stats for the guard and record; folder writes keep their own
      // fresh integrity checks across asynchronous I/O and provenance edits.
      const browserStats = useFolder ? null : checkpointStats(snapshot);
      const risk = force ? '' : integrityRisk(baselineRecord(), snapshot, browserStats);
      if (risk) {
        lastIntegrityWarning = risk;
        lastAction = 'manual-save-blocked-integrity';
        return { ok: false, skipped: true, reason: 'integrity', warning: risk, needsConfirmation: true };
      }

      if (useFolder) {
        const status = await folderApi().syncSnapshot(snapshot, { automatic: false, recoveryKind: 'manual', force });
        if (status?.lastError && !canonicalSucceededWithRecoveryWarning(status)) {
          lastError = status.lastError;
          lastAction = 'manual-folder-save-error';
          const guardBlocked = String(status.lastAction || '').includes('save-blocked-');
          return {
            ok: false,
            error: status.lastError,
            warning: status.dataLossRisk || status.lastError,
            needsConfirmation: guardBlocked && !force,
          };
        }
        const record = readSlot('manual') || createRecord('manual', snapshot, reason);
        lastError = status?.lastError || '';
        lastAction = status?.lastError ? 'manual-primary-saved-recovery-warning' : 'manual-saved-folder';
        return { ok: true, record, folder: true, warning: status?.lastError || status?.browserMirrorWarning || null };
      }

      const record = createRecord('manual', snapshot, reason, Date.now(), browserStats);
      await writeSlot('manual', record);
      manualSavesWritten++;
      lastAction = 'manual-saved-browser';
      lastError = '';
      lastIntegrityWarning = '';
      return { ok: true, record, folder: false };
    } catch (error) {
      lastError = String(error?.message || error);
      lastAction = 'manual-save-error';
      return { ok: false, error: lastError };
    }
  }


  async function saveCampfire({ reason = 'campfire-save', force = false } = {}) {
    if (restoreInProgress) return { ok: false, error: 'Recovery is in progress.' };
    if (festivalCheckpointBlocked()) return { ok: false, error: 'Exit Festival Test before saving at a campfire.' };
    try {
      await ensureRecoveryDb();
      if (restoreInProgress) return { ok: false, error: 'Recovery is in progress.' };
      if (!isHydrated()) throw new Error('Campfire save is unavailable until the farmer and farm finish loading.');
      const useFolder = explicitFolderAvailable(); // Campfire saves are explicit writes just like the pause-menu save.
      const snapshot = captureLiveSnapshot('campfire-checkpoint', useFolder);
      if (!snapshot) throw new Error('Save snapshot system is unavailable.');

      // Browser-only records are captured before asynchronous persistence. Reuse the exact
      // same stats for the guard and record; folder writes keep their own
      // fresh integrity checks across asynchronous I/O and provenance edits.
      const browserStats = useFolder ? null : checkpointStats(snapshot);
      const risk = force ? '' : integrityRisk(baselineRecord(), snapshot, browserStats);
      if (risk) {
        lastIntegrityWarning = risk;
        lastAction = 'campfire-save-blocked-integrity';
        return { ok: false, skipped: true, reason: 'integrity', warning: risk, needsConfirmation: true };
      }

      if (useFolder) {
        const status = await folderApi().syncSnapshot(snapshot, { automatic: false, recoveryKind: 'campfire', force });
        if (status?.lastError && !canonicalSucceededWithRecoveryWarning(status)) {
          lastError = status.lastError;
          lastAction = 'campfire-folder-save-error';
          const guardBlocked = String(status.lastAction || '').includes('save-blocked-');
          return {
            ok: false,
            error: status.lastError,
            warning: status.dataLossRisk || status.lastError,
            needsConfirmation: guardBlocked && !force,
          };
        }
        const record = readSlot('campfire') || createRecord('campfire', snapshot, reason);
        lastError = status?.lastError || '';
        lastAction = status?.lastError ? 'campfire-primary-saved-recovery-warning' : 'campfire-saved-folder';
        return { ok: true, record, folder: true, warning: status?.lastError || status?.browserMirrorWarning || null };
      }

      const record = createRecord('campfire', snapshot, reason, Date.now(), browserStats);
      await writeSlot('campfire', record);
      campfireSavesWritten++;
      lastAction = 'campfire-saved-browser';
      lastError = '';
      lastIntegrityWarning = '';
      return { ok: true, record, folder: false };
    } catch (error) {
      lastError = String(error?.message || error);
      lastAction = 'campfire-save-error';
      return { ok: false, error: lastError };
    }
  }

  // Browser-fallback timer autosaves serialize a full checkpoint before writing it. Wait for an idle slice before the
  // live capture and write so both expensive phases avoid active gameplay frames.
  // Explicit travel/hidden-page saves still capture immediately.
  let autoSaveGeneration = 0;

  function waitForIdle(timeout = 2000) {
    if (window.HobunjiAutosaveScheduler) return window.HobunjiAutosaveScheduler.wait(timeout); // Same frame-aware policy as folder autosave.
    return new Promise((resolve) => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => resolve(), { timeout });
      else setTimeout(resolve, 50);
    });
  }

  async function saveAuto({ reason = 'timer', mapChange = false } = {}) {
    if (restoreInProgress) return { ok: true, skipped: true, reason: 'recovery-in-progress' };
    if (festivalCheckpointBlocked()) return { ok: true, skipped: true, reason: 'festival-test' };
    const generation = ++autoSaveGeneration;
    markHydrated();
    if (window.HobunjiAutosavePause?.isPaused?.()) { // Dev Companion autosave pause keeps rolling recovery history at its pre-pause checkpoints.
      autosavesSkipped++;
      lastAction = 'autosave-skipped-paused';
      window.HobunjiAutosavePause.noteBlocked?.('recovery-autosave');
      return { ok: true, skipped: true, reason: 'paused' };
    }
    if (!isHydrated()) {
      autosavesSkipped++;
      lastAction = 'autosave-skipped-not-hydrated';
      return { ok: false, skipped: true, reason: 'not-hydrated' };
    }
    if (!mapChange && Date.now() - hydratedAt < AUTO_GRACE_MS) {
      autosavesSkipped++;
      lastAction = 'autosave-skipped-grace';
      return { ok: false, skipped: true, reason: 'load-grace' };
    }
    if (folderIsPrimary() && reason === 'timer') {
      autosavesSkipped++;
      lastAction = 'autosave-skipped-folder-owned';
      return { ok: true, skipped: true, reason: 'folder-autosync-owned' };
    }

    try {
      if (recoveryDbFactory) await ensureRecoveryDb();
      if (restoreInProgress || generation !== autoSaveGeneration) return { ok: true, skipped: true, reason: 'superseded' };
      const useFolder = folderIsPrimary(); // Capture mode is fixed for this attempt; explicit travel saves still run immediately.
      if (reason === 'timer' && !mapChange && !useFolder) {
        await waitForIdle(); // Defer the live flush, snapshot capture, and JSON work, not just the final localStorage write.
        if (restoreInProgress || generation !== autoSaveGeneration) {
          autosavesSkipped++;
          lastAction = 'autosave-skipped-superseded';
          return { ok: true, skipped: true, reason: 'superseded' };
        }
        if (festivalCheckpointBlocked()) {
          autosavesSkipped++;
          lastAction = 'autosave-skipped-festival-test';
          return { ok: true, skipped: true, reason: 'festival-test' };
        }
        if (window.HobunjiAutosavePause?.isPaused?.()) {
          autosavesSkipped++;
          lastAction = 'autosave-skipped-paused';
          window.HobunjiAutosavePause.noteBlocked?.('recovery-autosave');
          return { ok: true, skipped: true, reason: 'paused' };
        }
        if (folderIsPrimary()) {
          autosavesSkipped++;
          lastAction = 'autosave-skipped-folder-owned';
          return { ok: true, skipped: true, reason: 'folder-autosync-owned' };
        }
        if (!isHydrated()) {
          autosavesSkipped++;
          lastAction = 'autosave-skipped-not-hydrated';
          return { ok: false, skipped: true, reason: 'not-hydrated' };
        }
      }
      const api = snapshotApi();
      const snapshot = captureLiveSnapshot(`auto-checkpoint:${reason}`, useFolder);
      if (!snapshot) throw new Error('Save snapshot system is unavailable.');
      const fingerprint = !useFolder && !mapChange ? api.fingerprint(snapshot) : null;
      const previousBrowserAuto = !mapChange && !useFolder ? readRecord(AUTO_KEY) : null; // Disk-only records must never authorize skipping a browser write.
      if (previousBrowserAuto && (lastAutosaveFingerprint === null || previousBrowserAuto !== fingerprintRecord)) {
        lastAutosaveFingerprint = api.fingerprint(previousBrowserAuto.snapshot);
        fingerprintRecord = previousBrowserAuto;
      }
      if (previousBrowserAuto && fingerprint === lastAutosaveFingerprint) {
        autosavesSkipped++;
        lastAction = 'autosave-skipped-unchanged';
        return { ok: true, skipped: true, reason: 'unchanged' };
      }

      const browserStats = useFolder ? null : checkpointStats(snapshot); // Same synchronous capture used for the recovery record below.
      const risk = integrityRisk(baselineRecord(), snapshot, browserStats);
      if (risk) {
        lastIntegrityWarning = risk;
        autosavesSkipped++;
        lastAction = 'autosave-blocked-integrity';
        try { window.__farmLog?.(`Recovery autosave blocked: ${risk}.`, 'warn'); } catch (_) {}
        return { ok: false, skipped: true, reason: 'integrity', warning: risk };
      }

      if (useFolder) {
        const status = await folderApi().syncSnapshot(snapshot, { automatic: true, recoveryKind: mapChange ? 'mapChange' : 'auto', reason });
        if (status?.lastError && !canonicalSucceededWithRecoveryWarning(status)) {
          lastError = status.lastError;
          lastAction = 'autosave-folder-error';
          return { ok: false, error: lastError };
        }
        lastError = status?.lastError || '';
        return { ok: true, record: readSlot(mapChange ? 'mapChange' : 'auto'), folder: true, warning: status?.lastError || status?.browserMirrorWarning || null };
      }

      const record = mapChange ? createRecord('map-change', snapshot, reason, Date.now(), browserStats)
        : await promoteAutosave(snapshot, { reason, savedAt: Date.now(), writeFolder: false, fingerprint, browserStats }); // Reuse the unchanged-save fingerprint rather than reserializing the world.
      if (mapChange) { await writeSlot('mapChange', record); lastAction = 'map-change-saved'; }
      return { ok: true, record, folder: false };
    } catch (error) {
      lastError = String(error?.message || error);
      lastAction = 'autosave-error';
      return { ok: false, error: lastError };
    }
  }

  async function preservePreRestore() {
    let snapshot = null;
    let savedAt = Date.now();
    let primaryReadError = ''; // Used to distinguish a trusted canonical safety copy from an emergency browser fallback while repairing folder corruption.
    if (folderRecoveryAvailable() && typeof folderApi()?.readPrimarySnapshot === 'function') {
      try {
        const primary = await folderApi().readPrimarySnapshot();
        if (primary?.snapshot) {
          snapshot = primary.snapshot;
          savedAt = primary.savedAt || savedAt;
        }
      } catch (error) {
        primaryReadError = String(error?.message || error);
      }
    }

    if (!snapshot) {
      try { snapshot = snapshotApi()?.capture?.({ strict: true }) || null; }
      catch (error) {
        if (!primaryReadError) throw error;
      }
    }

    // If the canonical folder is unreadable and the browser is also unusable, recovery is still
    // allowed to proceed from the known-good checkpoint. There is simply no trustworthy current
    // state to preserve or roll back to.
    if (!snapshot && primaryReadError) return null;
    if (!snapshot) throw new Error('Could not capture the current save before recovery.');

    const reason = primaryReadError ? 'before-recovery-browser-fallback' : 'before-recovery'; // Diagnostics distinguish an ordinary safety copy from corruption recovery.
    const record = createRecord('pre-restore', snapshot, reason, savedAt);
    const folderKeepsCopy = folderRecoveryAvailable() && !primaryReadError && typeof folderApi()?.writeRecoveryCheckpoint === 'function';
    try {
      await writeSlot('preRestore', record);
    } catch (error) {
      // A full browser quota (even after HobunjiStorageQuota evicted the lower
      // recovery mirrors) must not block a restore whose safety copy is about
      // to be written to the folder; the in-memory record still drives rollback.
      if (!folderKeepsCopy || (!recoveryDbFactory && !window.HobunjiStorageQuota?.isQuotaError?.(error))) throw error;
      lastIntegrityWarning = 'Browser storage is full; the Before Last Restore copy was kept in the save folder only.';
    }

    // Never replace the folder's existing Before Last Restore checkpoint with a browser fallback
    // when the canonical folder itself is corrupt; that older folder checkpoint is more trustworthy.
    if (folderKeepsCopy) {
      await folderApi().writeRecoveryCheckpoint('preRestore', record);
      if (recoveryDbFactory) folderOnlyRecords.set('preRestore', record);
    }
    return record;
  }

  async function rollbackRestore(preRestore, restoreError) {
    snapshotApi().apply(preRestore.snapshot, { folderBacked: true }); // Keep rollback available when the folder-backed browser mirror exceeds quota.
    let rollbackError = '';
    try {
      const rollbackStatus = await folderApi().syncSnapshot(preRestore.snapshot, { force: true, automatic: false, recoveryKind: 'restore' });
      if (rollbackStatus?.lastError) rollbackError = rollbackStatus.lastError;
    } catch (error) {
      rollbackError = String(error?.message || error);
    }
    if (rollbackError) {
      throw new Error(`${restoreError} The automatic folder rollback also failed: ${rollbackError}. “Before Last Restore” remains preserved for recovery.`);
    }
    restoreRollbacks++;
    throw new Error(`${restoreError} The original primary-folder save was restored from “Before Last Restore.”`);
  }

  function sanitizeRecoverySnapshot(snapshot) {
    const clean = JSON.parse(JSON.stringify(snapshot)); // Recovery checkpoints are JSON save data; clone before migration so history remains an immutable record of what was captured.
    for (const world of (clean?.meta?.worlds || [])) {
      for (const member of Object.values(world?.members || {})) {
        for (const zone of Object.values(member?.zoneTreasureState || {})) {
          for (const placement of (zone?.placements || [])) delete placement._mesh; // Pre-fix checkpoints may contain runtime Three.js chest meshes; never write them back into canonical save files.
        }
      }
    }
    return clean;
  }

  async function applyRecord(record) {
    if (restoreInProgress) return { ok: false, error: 'Recovery is already in progress.' };
    if (festivalCheckpointBlocked()) return { ok: false, error: 'Exit Festival Test before loading a recovery save.' };
    restoreInProgress = true;
    ++autoSaveGeneration; // Cancel idle autosaves scheduled before the recovery.
    let preRestore = null;
    let completed = false;
    try {
      await ensureRecoveryDb();
      await checkpointQueue;
      if (!record?.snapshot) throw new Error('That recovery checkpoint is unavailable.');
      if (!emergencyRecoveryImportActive && folderRecoveryAvailable() && folderApi()?.getStatus?.()?.recoveryHandleFresh === false) {
        throw new Error('Re-select the Primary Save Folder in Save Recovery before restoring, or use Emergency Import.');
      }
      const restoredSnapshot = sanitizeRecoverySnapshot(record.snapshot); // Used for both browser apply and folder write so legacy runtime-only mesh payloads cannot re-enter persistence.

      if (emergencyRecoveryImportActive) {
        try {
          const browserBefore = snapshotApi()?.capture?.({ strict: true }) || null;
          if (browserBefore && !readSlot('preRestore')) await writeSlot('preRestore', createRecord('pre-restore', browserBefore, 'before-emergency-import-browser', Date.now())); // Never replace a trusted imported pre-restore checkpoint with a possibly damaged browser fallback.
        } catch {} // A broken browser fallback must not block a known-good imported checkpoint.
        snapshotApi().apply(restoredSnapshot);
        window.HobunjiSessionPersistenceStartupGuard?.suppressExitFlush?.('emergency-recovery-import');
        try { await folderApi()?.forget?.(); } catch {} // Disconnect only the browser's wedged handle; never modify the selected disk folder.
        try { window.sessionStorage?.setItem?.('hobunjiFolderPrimarySkipOnce', 'emergency-recovery-import'); } catch {}
        try { window.sessionStorage?.removeItem?.(EMERGENCY_IMPORT_SESSION_KEY); } catch {} // The wedged handle is now forgotten; leaving this set would make later recoveries in this tab bypass (and forget) a newly chosen folder.
        emergencyRecoveryImportActive = false;
        restoresApplied++;
        lastAction = `restored-imported-${record.kind || 'checkpoint'}`;
        lastError = '';
        completed = true;
        setTimeout(() => location.reload(), 0);
        return { ok: true, browserOnly: true };
      }

      if (folderRecoveryAvailable()) await folderApi()?.prepareDriveRecovery?.(); // Disconnected Drive must not block browser-only recovery.
      preRestore = await preservePreRestore();

      if (folderRecoveryAvailable()) {
        let restoreWriteError = '';
        try {
          const status = await folderApi().syncSnapshot(restoredSnapshot, { force: true, automatic: false, recoveryKind: 'restore' });
          if (status?.lastError) restoreWriteError = status.lastError;
        } catch (error) {
          restoreWriteError = String(error?.message || error);
        }
        if (restoreWriteError) {
          if (preRestore?.reason === 'before-recovery') {
            await rollbackRestore(preRestore, `The recovery checkpoint could not be fully written to the primary folder: ${restoreWriteError}`);
          }
          throw new Error(`The recovery checkpoint could not be fully written to the already-unreadable primary folder: ${restoreWriteError}. No untrusted browser fallback was written back over the folder; the recovery checkpoint remains available.`);
        }
      }

      // Apply browser state only after the primary-folder replacement succeeds. This avoids
      // turning a failed folder recovery into a second, unrelated browser-state rollback problem.
      try {
        snapshotApi().apply(restoredSnapshot, { folderBacked: folderRecoveryAvailable() });
      } catch (error) {
        if (!folderRecoveryAvailable() && preRestore?.snapshot) {
          try { snapshotApi().apply(preRestore.snapshot); }
          catch (rollbackError) { throw new Error(String(error?.message || error) + ' Browser rollback also failed: ' + String(rollbackError?.message || rollbackError) + '. Before Last Restore remains available.'); }
        }
        throw error;
      }
      restoresApplied++;
      lastAction = `restored-${record.kind || 'checkpoint'}`;
      lastError = '';
      window.HobunjiSessionPersistenceStartupGuard?.suppressExitFlush?.('recovery-restore'); // The pre-restore live game must not flush itself back over the restored save while the page unloads.
      completed = true;
      setTimeout(() => location.reload(), 0);
      return { ok: true };
    } catch (error) {
      lastError = String(error?.message || error);
      lastAction = 'restore-error';
      return { ok: false, error: lastError };
    } finally {
      if (!completed || !recoveryDbFactory) restoreInProgress = false; // Successful restores stay locked until the page reloads.
    }
  }

  function fmtTime(record) {
    if (!record?.savedAt) return 'Unavailable';
    try { return new Date(record.savedAt).toLocaleString(); } catch { return String(record.savedAt); }
  }

  function recordDetail(record) {
    if (!record) return 'No checkpoint yet.';
    const s = record.summary || {};
    const stats = record.stats || {};
    const farmCounts = `bag ${stats.memberInventoryUnits || 0} · storage ${stats.worldStorageUnits || 0} · livestock ${stats.livestockCount || 0} · stable ${stats.stableCount || 0}`;
    const trigger = ({ timer: '30-second autosave timer', 'folder-timer': '30-second folder autosave timer', 'folder-change': 'Save data changed', 'folder-unload': 'Leaving or reloading the page', 'visibility-hidden': 'Page hidden or switched away', 'folder-autosync': 'Automatic folder sync', 'folder-save': 'Save to folder', 'folder-baseline': 'Initial folder recovery checkpoint' })[record.reason] || record.reason || 'Unknown (older save)'; // Human-readable triggers preserve custom event descriptions.
    return `Triggered by: ${trigger} · ${fmtTime(record)} · ${s.characterCount || 0} farmer(s) · ${s.worldCount || 0} world(s) · ${farmCounts}`;
  }

  function closeRecoveryModal() {
    document.getElementById(MODAL_ID)?.remove();
  }

  async function recoveryChoices() {
    await ensureRecoveryDb();
    try { await refreshRecoveryDb(); } catch (error) { recoveryDbError = String(error?.message || error); }
    if (emergencyRecoveryImportActive) {
      return {
        choices: [
          { slot: 'manual', record: readSlot('manual'), title: 'Manual Save', note: 'Imported recovery checkpoint; the stuck primary folder is not being read.', readError: '' },
          { slot: 'campfire', record: readSlot('campfire'), title: 'Campfire Save', note: 'Imported recovery checkpoint; the stuck primary folder is not being read.', readError: '' },
          { slot: 'mapChange', record: readSlot('mapChange'), title: 'Map Change Autosave', note: 'Independent travel checkpoint.', readError: '' },
          { slot: 'auto', record: readSlot('auto'), title: 'Latest Autosave', note: 'Imported recovery checkpoint; the stuck primary folder is not being read.', readError: '' },
          { slot: 'autoPrevious', record: readSlot('autoPrevious'), title: 'Earlier Autosave', note: 'Imported recovery checkpoint; the stuck primary folder is not being read.', readError: '' },
          { slot: 'preRestore', record: readSlot('preRestore'), title: 'Before Last Restore', note: 'Imported recovery checkpoint; the stuck primary folder is not being read.', readError: '' },
        ],
        warnings: [emergencyRecoveryImportSummary || 'Imported recovery history is active. The primary folder has not been touched.'],
        imported: true,
      };
    }

    let currentFolder = null;
    let currentReadError = '';
    const warnings = recoveryDbError ? ['Browser recovery database: ' + recoveryDbError] : [];
    const mirrorPromise = folderRecoveryAvailable()
      ? syncRecoveryMirrorsFromFolder().then(() => {
          if (lastBrowserMirrorWarning) warnings.push(lastBrowserMirrorWarning);
          if (lastError) warnings.push(lastError); // Slot-level timeouts/read failures stay visible while healthy checkpoints remain usable.
        })
      : Promise.resolve();
    const currentPromise = folderRecoveryAvailable() && typeof folderApi()?.readPrimarySnapshot === 'function'
      ? withRecoveryReadTimeout(folderApi().readPrimarySnapshot(), 'Current primary folder read')
          .then(primary => {
            if (primary?.snapshot) currentFolder = createRecord('current-folder', primary.snapshot, 'current-primary-folder', primary.savedAt || Date.now());
          })
          .catch(error => {
            currentReadError = String(error?.message || error);
            warnings.push(currentReadError);
          })
      : Promise.resolve();

    await Promise.all([mirrorPromise, currentPromise]); // Recovery history and the broken-current-save probe have the same bounded wait instead of blocking one another.
    return {
      choices: [
        { slot: 'current', record: currentFolder, title: 'Current Folder Save', note: 'The canonical save currently used by the folder-first workflow.', current: true, readError: currentReadError },
        { slot: 'manual', record: readSlot('manual'), title: 'Manual Save', note: 'Only changes when you explicitly press the pause-menu manual save button.', readError: lastRecoveryReadErrors.manual || '' },
        { slot: 'campfire', record: readSlot('campfire'), title: 'Campfire Save', note: 'Only changes when you explicitly save at a campfire.', readError: lastRecoveryReadErrors.campfire || '' },
        { slot: 'mapChange', record: readSlot('mapChange'), title: 'Map Change Autosave', note: 'Saved after the latest completed map change; regular autosaves do not overwrite it.', readError: lastRecoveryReadErrors.mapChange || '' },
        { slot: 'auto', record: readSlot('auto'), title: 'Latest Autosave', note: 'Latest good rolling checkpoint accepted by the integrity guard.', readError: lastRecoveryReadErrors.auto || '' },
        { slot: 'autoPrevious', record: readSlot('autoPrevious'), title: 'Earlier Autosave', note: 'Older rolling checkpoint retained separately from the latest autosave.', readError: lastRecoveryReadErrors.autoPrevious || '' },
        { slot: 'preRestore', record: readSlot('preRestore'), title: 'Before Last Restore', note: 'Safety copy of the canonical save immediately before the most recent recovery.', readError: lastRecoveryReadErrors.preRestore || '' },
      ],
      warnings: [...new Set(warnings.filter(Boolean))],
    };
  }

  function recoveryHandleNeedsReselect() {
    if (emergencyRecoveryImportActive) return false;
    const status = folderApi()?.getStatus?.();
    return Boolean(status?.folderName && !status?.recoveryHandleFresh); // Recovery never probes a directory handle resurrected from IndexedDB; the user must freshly select it in this page session first.
  }

  function appendEmergencyImportControls(panel, statusTarget) {
    const box = document.createElement('div'); // Drag/drop bypasses Opera's wedged showDirectoryPicker state entirely.
    box.setAttribute('data-recovery-file-import', '');
    Object.assign(box.style, {
      border: '1px dashed #7fa2b5', borderRadius: '9px', padding: '12px', margin: '8px 0 12px',
      background: 'rgba(66,100,118,.15)', color: '#dbeaf2', fontSize: '12px', lineHeight: '1.45',
    });
    box.innerHTML = '<strong>Emergency import (no folder picker)</strong><br>Drag your recovery ZIP here, or drag the JSON files from its <code>recovery</code> folder. This does not read or modify the stuck Primary Save Folder.';

    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.zip,.json,application/zip,application/json';
    input.setAttribute('data-recovery-file-input', '');
    input.style.display = 'none';

    const chooseFiles = document.createElement('button');
    chooseFiles.type = 'button';
    chooseFiles.textContent = 'Choose Recovery ZIP / JSON';
    Object.assign(chooseFiles.style, { marginTop: '9px', padding: '7px 10px', borderRadius: '7px', border: '1px solid #708c9b', background: '#20333d', color: '#edf7fb', cursor: 'pointer' });
    chooseFiles.addEventListener('click', () => {
      try { input.click(); }
      catch (error) { if (statusTarget) statusTarget.textContent = `File chooser could not open: ${String(error?.message || error)}. Drag the ZIP onto this box instead.`; }
    });

    const handleFiles = async files => {
      box.style.opacity = '0.7';
      if (statusTarget) statusTarget.textContent = 'Importing recovery checkpoints…';
      try {
        const result = await importRecoveryFiles(files);
        if (statusTarget) statusTarget.textContent = `${emergencyRecoveryImportSummary}${result.errors.length ? ' Some files were skipped: ' + result.errors.join(' | ') : ''}`;
        openRecoveryModal();
      } catch (error) {
        box.style.opacity = '1';
        if (statusTarget) statusTarget.textContent = `Could not import recovery files: ${String(error?.message || error)}`;
      }
    };

    input.addEventListener('change', () => { if (input.files?.length) handleFiles(input.files); });
    box.addEventListener('dragenter', event => { event.preventDefault(); box.style.borderStyle = 'solid'; });
    box.addEventListener('dragover', event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; });
    box.addEventListener('dragleave', event => { event.preventDefault(); box.style.borderStyle = 'dashed'; });
    box.addEventListener('drop', event => {
      event.preventDefault();
      box.style.borderStyle = 'dashed';
      if (event.dataTransfer?.files?.length) handleFiles(event.dataTransfer.files);
    });
    box.append(chooseFiles, input);
    panel.appendChild(box);
    return box;
  }

  async function openRecoveryModal() {
    closeRecoveryModal();
    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '2147483647', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '18px', boxSizing: 'border-box', background: 'rgba(5,8,10,.86)', fontFamily: 'inherit',
    });
    const panel = document.createElement('div');
    Object.assign(panel.style, {
      width: 'min(650px,96vw)', maxHeight: '88vh', overflow: 'auto', padding: '18px', borderRadius: '12px',
      background: '#151b20', color: '#eef3f6', border: '1px solid rgba(255,255,255,.18)', boxShadow: '0 18px 60px rgba(0,0,0,.55)',
    });
    panel.innerHTML = '<div style="font-size:20px;font-weight:700;margin-bottom:6px;">Save Recovery</div><div style="font-size:12px;line-height:1.45;color:#aebbc3;margin-bottom:12px;">The primary folder remains the current save. Recovery points are independent history; restoring first preserves the current save as “Before Last Restore.”</div><div data-recovery-loading style="font-size:12px;color:#9fb1bb;">Reading recovery history…</div>';
    overlay.appendChild(panel);
    overlay.addEventListener('click', event => { if (event.target === overlay) closeRecoveryModal(); });
    document.body.appendChild(overlay);
    const archiveButton = document.createElement('button'); // Explicit retrieval only; no extra recovery database scan on normal boot.
    archiveButton.type = 'button';
    archiveButton.textContent = 'Download damaged-save archives';
    archiveButton.style.cssText = 'margin:8px 0;padding:8px;border:1px solid #64737b;border-radius:7px';
    archiveButton.addEventListener('click', async () => {
      archiveButton.disabled = true;
      try {
        const archives = await readDamagedBrowserArchives();
        if (!archives.length) { archiveButton.textContent = 'No damaged-save archives found'; return; }
        downloadDamagedBrowserSave({ format: 'hobunji-damaged-save-archives-v1', archives });
      } catch (error) { archiveButton.textContent = 'Archive read failed: ' + String(error?.message || error); }
      finally { archiveButton.disabled = false; }
    });
    panel.appendChild(archiveButton);

    if (recoveryHandleNeedsReselect()) {
      const loading = panel.querySelector('[data-recovery-loading]');
      const status = folderApi()?.getStatus?.() || {};
      if (loading) {
        loading.textContent = 'Recovery will not read the remembered folder handle from a previous page session. Select the folder again, or use Emergency Import below if Opera says a file picker is already active.';
        Object.assign(loading.style, { color: '#ffd39a', whiteSpace: 'pre-wrap', lineHeight: '1.45' });
      }
      const detail = document.createElement('div');
      detail.setAttribute('data-recovery-fresh-handle-required', '');
      detail.textContent = status.lastError ? `Last folder error: ${status.lastError}` : 'Choose the same Primary Save Folder again to obtain a fresh browser handle.';
      Object.assign(detail.style, { fontSize: '11px', color: '#aebbc3', marginTop: '8px', marginBottom: '10px', whiteSpace: 'pre-wrap' });
      panel.appendChild(detail);

      const choose = document.createElement('button');
      choose.type = 'button';
      choose.setAttribute('data-recovery-choose-fresh-folder', '');
      choose.textContent = 'Choose Save Folder';
      Object.assign(choose.style, { marginBottom: '12px', padding: '8px 11px', borderRadius: '7px', border: '1px solid #8fa7b5', background: '#263b46', color: '#eef7fb', cursor: 'pointer' });
      choose.addEventListener('click', async () => {
        choose.disabled = true;
        choose.textContent = 'Opening folder picker…';
        try {
          const selected = await folderApi()?.chooseRecoveryFolder?.();
          if (selected?.lastAction === 'recovery-folder-reselected' && selected?.recoveryHandleFresh) {
            openRecoveryModal();
            return;
          }
          choose.disabled = false;
          choose.textContent = 'Choose Save Folder';
          detail.textContent = selected?.lastError
            ? `Could not choose save folder: ${selected.lastError}`
            : (selected?.lastAction === 'recovery-folder-reselect-cancelled'
              ? 'Folder selection was cancelled. Nothing was changed.'
              : `Folder picker did not complete. State: ${selected?.lastAction || 'unknown'}`);
        } catch (error) {
          choose.disabled = false;
          choose.textContent = 'Choose Save Folder';
          detail.textContent = `Could not choose save folder: ${String(error?.message || error)}`;
        }
      });
      panel.appendChild(choose);
      appendEmergencyImportControls(panel, detail);

      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      Object.assign(close.style, { marginLeft: '8px', padding: '8px 11px', borderRadius: '7px', border: '1px solid #64737b', background: '#273138', color: '#e5ecef' });
      close.addEventListener('click', closeRecoveryModal);
      panel.appendChild(close);
      return;
    }

    let recovery;
    try {
      recovery = await recoveryChoices();
    } catch (error) {
      panel.querySelector('[data-recovery-loading]').textContent = `Could not read recovery history: ${String(error?.message || error)}`;
      return;
    }
    panel.querySelector('[data-recovery-loading]')?.remove();
    if (recovery.warnings.length) {
      const warning = document.createElement('div'); // Visible fail-soft status explains timed-out slots instead of leaving "Reading recovery history…" on screen forever.
      warning.setAttribute('data-recovery-warning', '');
      warning.textContent = `Some save files could not be read: ${recovery.warnings.join(' | ')}`;
      Object.assign(warning.style, { fontSize: '11px', lineHeight: '1.45', color: '#ffd39a', marginBottom: '10px', whiteSpace: 'pre-wrap' });
      panel.appendChild(warning);

      appendEmergencyImportControls(panel, warning);
      if (!recovery.imported && typeof folderApi()?.chooseRecoveryFolder === 'function') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.setAttribute('data-recovery-reselect-folder', '');
        retry.textContent = 'Re-select Save Folder & Retry';
        Object.assign(retry.style, { marginBottom: '12px', padding: '8px 11px', borderRadius: '7px', border: '1px solid #8fa7b5', background: '#263b46', color: '#eef7fb', cursor: 'pointer' });
        retry.addEventListener('click', async () => {
          retry.disabled = true;
          retry.textContent = 'Choose Save Folder…';
          const before = folderApi()?.getStatus?.();
          const selected = await folderApi().chooseRecoveryFolder(); // Fresh user-selected handle bypasses a stale IndexedDB FileSystemDirectoryHandle without touching canonical save contents.
          if (selected?.lastAction === 'recovery-folder-reselected') {
            openRecoveryModal();
            return;
          }
          retry.disabled = false;
          retry.textContent = 'Re-select Save Folder & Retry';
          if (selected?.lastError && selected.lastError !== before?.lastError) warning.textContent = `Could not re-select save folder: ${selected.lastError}`;
        });
        panel.appendChild(retry);
      }
    }
    for (const choice of recovery.choices) {
      const record = choice.record;
      if (choice.current && !record && !folderRecoveryAvailable()) continue;
      const row = document.createElement('div');
      Object.assign(row.style, { border: '1px solid rgba(255,255,255,.13)', borderRadius: '9px', padding: '11px', marginBottom: '9px' });
      const title = document.createElement('div');
      title.textContent = choice.title;
      title.style.fontWeight = '700';
      const detail = document.createElement('div');
      detail.textContent = choice.readError && !record
        ? `Could not read this checkpoint: ${choice.readError}`
        : recordDetail(record);
      Object.assign(detail.style, { fontSize: '12px', color: '#c2cdd3', marginTop: '3px' });
      const note = document.createElement('div');
      note.textContent = choice.note;
      Object.assign(note.style, { fontSize: '11px', color: '#81939e', marginTop: '3px' });
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = choice.current ? 'Current' : (record ? (recovery.imported ? 'Restore to Browser' : 'Restore') : (choice.readError ? 'Read failed' : 'Unavailable'));
      button.disabled = choice.current || !record;
      Object.assign(button.style, { marginTop: '8px', padding: '7px 11px', borderRadius: '7px', border: '1px solid #7f9e88', background: '#294b32', color: '#effff2', cursor: button.disabled ? 'default' : 'pointer' });
      button.addEventListener('click', async () => {
        if (!record || choice.current) return;
        const restorePrompt = recovery.imported
          ? `Restore ${choice.title} from ${fmtTime(record)} to the browser save? The stuck Primary Save Folder will be disconnected in this browser and its disk files will be left untouched.`
          : `Restore ${choice.title} from ${fmtTime(record)}? The current save will first be preserved as “Before Last Restore.”`;
        if (!confirm(restorePrompt)) return;
        button.disabled = true;
        button.textContent = 'Restoring…';
        const result = await applyRecord(record);
        if (!result.ok) {
          button.disabled = false;
          button.textContent = recovery.imported ? 'Restore to Browser' : 'Restore';
          alert(`Could not restore checkpoint:\n${result.error}`);
        }
      });
      row.append(title, detail, note, button);
      panel.appendChild(row);
    }

    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    Object.assign(close.style, { float: 'right', marginTop: '4px', padding: '7px 12px', borderRadius: '7px', border: '1px solid #64737b', background: '#273138', color: '#e5ecef' });
    close.addEventListener('click', closeRecoveryModal);
    panel.appendChild(close);
  }

  // Lightweight (snapshot-free) recovery listing for the Dev Companion's
  // backup swapper. Never probes a remembered-but-stale folder handle (same
  // rule as openRecoveryModal); it falls back to the browser mirrors instead.
  async function listRecoveryChoices() {
    await ensureRecoveryDb();
    const needsReselect = recoveryHandleNeedsReselect();
    if (needsReselect) try { await refreshRecoveryDb(); } catch (error) { recoveryDbError = String(error?.message || error); }
    const recovery = needsReselect
      ? {
          choices: [
            { slot: 'manual', record: readSlot('manual'), title: 'Manual Save', note: 'Browser mirror.' },
            { slot: 'campfire', record: readSlot('campfire'), title: 'Campfire Save', note: 'Browser mirror.' },
            { slot: 'mapChange', record: readSlot('mapChange'), title: 'Map Change Autosave', note: 'Browser mirror.' },
            { slot: 'auto', record: readSlot('auto'), title: 'Latest Autosave', note: 'Browser mirror.' },
            { slot: 'autoPrevious', record: readSlot('autoPrevious'), title: 'Earlier Autosave', note: 'Browser mirror.' },
            { slot: 'preRestore', record: readSlot('preRestore'), title: 'Before Last Restore', note: 'Browser mirror.' },
          ],
          warnings: ['The save folder handle is from an earlier page session, so only the browser mirrors are listed. Open Save Recovery in the game and re-select the folder to read the folder copies.'],
        }
      : await recoveryChoices();
    return {
      warnings: recovery.warnings || [],
      imported: !!recovery.imported,
      needsReselect,
      choices: recovery.choices.map(choice => ({
        slot: choice.slot,
        title: choice.title,
        note: choice.note,
        current: !!choice.current,
        available: !!choice.record,
        readError: choice.readError || '',
        savedAt: choice.record?.savedAt || null,
        reason: choice.record?.reason || null,
        detail: choice.record ? recordDetail(choice.record) : (choice.readError ? `Could not read: ${choice.readError}` : 'No checkpoint yet.'),
        active: choice.record?.active || null,
      })),
    };
  }

  async function restoreChoice(slot) {
    await ensureRecoveryDb();
    try { await refreshRecoveryDb(); } catch (error) { return { ok: false, error: String(error?.message || error) }; }
    if (slot === 'current') return { ok: false, error: 'The current folder save is already the live save.' };
    if (!SLOT_KEYS[slot]) return { ok: false, error: `Unknown recovery slot "${slot}".` };
    let record = readSlot(slot);
    if (!recoveryHandleNeedsReselect() && folderRecoveryAvailable()) {
      try {
        await syncRecoveryMirrorsFromFolder();
        record = readSlot(slot); // Do not resurrect a stale mirror after an authoritative folder read reports that the slot is missing.
      } catch (_) {}
    }
    if (!record) return { ok: false, error: 'That recovery checkpoint is unavailable.' };
    const result = await applyRecord(record);
    return { ...result, active: record.active || null };
  }

  async function restoreBrowserSlot(slot) {
    await ensureRecoveryDb();
    try { await refreshRecoveryDb(); } catch (error) { return { ok: false, error: String(error?.message || error) }; }
    return applyRecord(readSlot(slot));
  }

  function installMenuButtons() {
    const controls = document.querySelector('#menuPanel .mp-ctrls');
    if (!controls) return false;

    if (!document.getElementById(MANUAL_BUTTON_ID)) {
      const saveButton = document.createElement('button');
      saveButton.type = 'button';
      saveButton.id = MANUAL_BUTTON_ID;
      saveButton.className = 'mp-ctrl-btn';
      saveButton.title = 'Create manual save checkpoint';
      saveButton.setAttribute('aria-label', 'Create manual save checkpoint');
      saveButton.textContent = '💾';
      saveButton.addEventListener('click', async () => {
        saveButton.disabled = true;
        let result = await saveManual();
        if (!result.ok && result.needsConfirmation) {
          const warning = result.warning || result.error || 'This save looks destructive.';
          if (confirm(`This manual save was blocked because ${warning}. Save it anyway and replace the previous manual checkpoint?`)) {
            result = await saveManual({ reason: 'menu-manual-save-confirmed', force: true });
          }
        }
        saveButton.disabled = false;
        alert(result.ok
          ? `Manual save created${result.folder ? ' in the primary folder' : ' in browser fallback storage'}.${result.warning ? `\nWarning: ${result.warning}` : ''}\n${recordDetail(result.record)}`
          : `Manual save failed:\n${result.error || result.warning || 'Unknown save error.'}`);
      });
      const closeButton = controls.querySelector('#mpClose');
      controls.insertBefore(saveButton, closeButton || null);
    }

    if (!document.getElementById(RECOVERY_BUTTON_ID)) {
      const restoreButton = document.createElement('button');
      restoreButton.type = 'button';
      restoreButton.id = RECOVERY_BUTTON_ID;
      restoreButton.className = 'mp-ctrl-btn';
      restoreButton.title = 'Open save recovery';
      restoreButton.setAttribute('aria-label', 'Open save recovery');
      restoreButton.textContent = '🛟';
      restoreButton.addEventListener('click', () => { openRecoveryModal(); });
      const closeButton = controls.querySelector('#mpClose');
      controls.insertBefore(restoreButton, closeButton || null);
    }
    return true;
  }

  function startAutosaves() {
    if (autoTimer) return;
    markHydrated();
    autoTimer = setInterval(() => { saveAuto({ reason: 'timer' }); }, AUTO_INTERVAL_MS);
  }

  function onPlayerReady() {
    markHydrated();
    startAutosaves();
    installMenuButtons();
    if (folderIsPrimary()) syncRecoveryMirrorsFromFolder().catch(() => {});
  }

  document.addEventListener('hobunjiPlayerReady', onPlayerReady);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAuto({ reason: 'visibility-hidden' });
  });
  document.addEventListener('DOMContentLoaded', () => {
    installMenuButtons();
    if (window.__hobunjiGameStarted === true) onPlayerReady();
  }, { once: true });

  folderApi()?.onChange?.((status, { refreshRecovery = true } = {}) => {
    if (refreshRecovery && status?.state === 'ready' && status?.autoSyncArmed) syncRecoveryMirrorsFromFolder().catch(() => {});
  });


  ensureRecoveryDb(); // Start migration before gameplay autosaves and folder reconciliation.

  window.HobunjiSaveCheckpoints = {
    saveManual,
    saveCampfire,
    saveAuto,
    saveMapChange: ({ fromArea, toArea } = {}) => {
      if (!fromArea || !toArea || fromArea === toArea) return Promise.resolve({ ok: true, skipped: true });
      return saveAuto({ mapChange: true, reason: `Map changed: ${fromArea} → ${toArea}` });
    },
    openRecoveryModal,
    archiveDamagedBrowserSave,
    downloadDamagedBrowserSave,
    evaluateSnapshotForFolderWrite,
    onFolderSnapshotWritten,
    syncRecoveryMirrorsFromFolder,
    importRecoveryFiles,
    restoreManual: () => restoreBrowserSlot('manual'),
    restoreCampfire: () => restoreBrowserSlot('campfire'),
    restoreLatestAuto: () => restoreBrowserSlot('auto'),
    restorePreviousAuto: () => restoreBrowserSlot('autoPrevious'),
    restorePreRestore: () => restoreBrowserSlot('preRestore'),
    listRecoveryChoices,
    restoreChoice,
    getStatus: () => ({
      manual: readSlot('manual'),
      campfire: readSlot('campfire'),
      auto: readSlot('auto'),
      autoPrevious: readSlot('autoPrevious'),
      preRestore: readSlot('preRestore'),
      folderPrimary: folderIsPrimary(),
      hydrated: isHydrated(),
      hydratedAt: hydratedAt || null,
      lastAction,
      lastError: lastError || null,
      lastIntegrityWarning: lastIntegrityWarning || null,
      recoveryReadErrors: { ...lastRecoveryReadErrors },
      emergencyRecoveryImportActive,
      emergencyRecoveryImportSummary: emergencyRecoveryImportSummary || null,
    }),
  };

  window.__hobunjiSaveCheckpointDebug = {
    snapshot: () => ({
      hydrated: isHydrated(),
      hydratedAt: hydratedAt || null,
      folderPrimary: folderIsPrimary(),
      autosavesWritten,
      autosavesSkipped,
      manualSavesWritten,
      campfireSavesWritten,
      restoresApplied,
      folderRecoveryReads,
      folderRecoveryWrites,
      browserMirrorsSkipped,
      browserCheckpointParses,
      checkpointStatsBuilds, checkpointNativeSizePasses, checkpointLegacySizePasses, checkpointSizeReuses,
      browserFingerprintDeferred: lastAutosaveFingerprint === null, // True while folder-owned recovery avoids browser-only serialization.
      autosaveScheduler: window.HobunjiAutosaveScheduler?.getStatus?.() || null,
      committedRecoveryMirrors,
      cachedBrowserCheckpoints: browserRecordCache.size,
      lastBrowserMirrorWarning: lastBrowserMirrorWarning || null,
      recoveryDbReady, recoveryDbError: recoveryDbError || null, indexedDbCheckpointCount: recoveryDbRecords.size, restoreInProgress,
      latestChange: 'Recovery checkpoints migrate to IndexedDB before legacy localStorage copies are released.',
      folderBaselineSeeds,
      restoreRollbacks,
      hasManual: !!readSlot('manual'),
      hasCampfire: !!readSlot('campfire'),
      hasAuto: !!readSlot('auto'),
      hasAutoPrevious: !!readSlot('autoPrevious'),
      hasPreRestore: !!readSlot('preRestore'),
      lastAction,
      lastError: lastError || null,
      lastIntegrityWarning: lastIntegrityWarning || null,
      recoveryReadErrors: { ...lastRecoveryReadErrors },
      emergencyRecoveryImportActive,
      emergencyRecoveryImportSummary: emergencyRecoveryImportSummary || null,
    }),
  };
})();
