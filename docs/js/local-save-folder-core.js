// Local Save Folder — portable save backend for Hobunji Hollow.
//
// Runtime saves remain in localStorage. A connected folder mirrors character,
// world, and per-world farm-layout data so the same save can move between
// devices. Direction is intentionally explicit after permission is restored:
// Reconnect only reconnects access; Save Now pushes this browser to disk; Load
// from Folder pulls disk into this browser. This avoids a reconnect choosing the
// wrong side during migrations or device transfers.
(() => {
  "use strict";

  const DB_NAME = 'hobunji-local-save-folder';
  const STORE = 'handles';
  const HANDLE_KEY = 'dir';
  const SAVE_SUBFOLDER = 'Hobunji Hollow Saves'; // Created inside a newly picked folder so save files never mix with the player's own files.
  const CHARACTERS_DIR = 'characters';
  const WORLDS_DIR = 'worlds';
  const FARM_LAYOUTS_DIR = 'farm-layouts';
  const PATTERNS_DIR = 'patterns'; // Portable custom motif PNGs live here beside the canonical character/world save directories.
  const RECOVERY_DIR = 'recovery'; // Folder-first recovery history lives beside, but never replaces, the canonical save directories.
  const RECOVERY_FILES = Object.freeze({ // Stable recovery slot filenames used by the checkpoint manager and recovery UI.
    manual: 'manual.json',
    campfire: 'campfire.json',
    mapChange: 'map-change.json', // Independent map transition recovery checkpoint.
    auto: 'autosave-latest.json',
    autoPrevious: 'autosave-previous.json',
    preRestore: 'pre-restore.json',
  });
  const MANIFEST_FILE_NAME = 'manifest.json';
  const NATIVE_COMMIT_MARKER = 'hobunji-native-write-in-progress.json'; // Fail-closed journal for native multi-file writes; only explicit recovery may replace it.
  const DRIVE_COMMIT_MARKER = 'hobunji-write-in-progress.json'; // Browser transaction marker, visible through native folder handles too.
  const LEGACY_SAVE_FILE_NAME = 'hobunji-save.json';
  const SAVE_META_KEY = 'hobunjiSaveMeta';
  const PROVENANCE_KEY = 'folderSaveProvenance'; // Preserved on unchanged entities; writer history for full saves lives in the manifest.
  const FARM_LAYOUT_KEY_PREFIX = 'hobunji_farm_layout_v3:';
  const PORTABLE_SAVE_VERSION = 2;
  const RECOVERY_SAVE_VERSION = 1; // Manifest/debug marker for the independent recovery directory format.
  const AUTO_SYNC_MS = 90000; // Fallback folder save; browser-cache changes still reach the folder within CHANGE_MIN_SYNC_MS.
  const CHANGE_POLL_MS = 5000; // Each poll re-reads the whole browser save (MBs with embedded clothing art; ~4 ms on a desktop). Syncs are debounced 4 s and held to one per 20 s anyway.
  const CHANGE_DEBOUNCE_MS = 4000; // Groups rapid browser-cache updates into one folder autosave.
  const CHANGE_MIN_SYNC_MS = 60000; // Stops frequent cache changes from triggering full disk writes every few seconds (each captures the whole live save).

  function slugify(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'unnamed';
  }

  function safeFilenamePart(value) {
    return String(value || 'world')
      .replace(/[<>:\"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 120) || 'world';
  }

  function farmLayoutKey(worldId) {
    return FARM_LAYOUT_KEY_PREFIX + worldId;
  }

  function farmLayoutFilename(worldId) {
    return safeFilenamePart(worldId) + '.json';
  }

  function recoveryFilename(slot) {
    const filename = RECOVERY_FILES[slot]; // Whitelisted filename prevents arbitrary folder writes through the public recovery API.
    if (!filename) throw new Error(`Unknown recovery slot: ${String(slot)}`);
    return filename;
  }

  function isSupported() {
    if (window.HobunjiCoopGuest) return false; // A joined co-op window plays on a private copy and must never reach the real save folder.
    return (typeof window.showDirectoryPicker === 'function' || window.HobunjiBrowserDrive?.isSupported?.()) && typeof indexedDB !== 'undefined';
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => { try { resolve(window.HobunjiAndroidFiles?.restoreHandle?.(req.result) ?? window.HobunjiBrowserDrive?.restoreHandle?.(req.result) ?? req.result ?? null); } catch (error) { reject(error); } }; // Restore native or browser Drive descriptor; never persist an access token.
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(window.HobunjiAndroidFiles?.serializeHandle?.(value) ?? window.HobunjiBrowserDrive?.serializeHandle?.(value) ?? value, key); // Preserve normal native handles; serialize Android SAF tokens.
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDelete(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  let _handle = null;
  let _state = 'unsupported';
  let _lastError = '';
  let _lastSyncedAt = 0;
  let _lastAction = 'none'; // Used by Settings/debug UI to explain the last folder operation.
  let _farmLayoutCount = 0;
  let _folderSupportsFarmLayouts = false; // Used to decide whether autosync may write farm layout files.
  let _autoSyncArmed = false; // Used to prevent writes until the player explicitly chooses push or pull after reconnect.
  let _autoTimer = null;
  let _changePollTimer = null;
  let _changeSyncTimer = null; // Delayed change-triggered sync; cleared when a regular autosave covers the changes.
  let _backgroundWaitController = null; // Cancels queued idle waits on folder rearming/disconnection.
  let _backgroundSyncQueued = false; // Coalesces idle callbacks so multiple automatic triggers share one live capture.
  let _autoSyncEpoch = 0; // Invalidates queued callbacks when the folder is disconnected or autosync rearmed.
  let _lastObservedFingerprint = null; // Array of browser-cache strings compared without assembling an enormous joined string.
  let _restorePendingReload = false; // Blocks stale queued saves until the imported runtime reloads.
  let _reconcilePromise = null; // Blocks new writers while a folder import drains the previous save and reads disk.
  let _syncPromise = null; // Used to serialize filesystem writes so two save operations cannot overlap.
  let _urgentAutoPromise = null; // Coalesce visibility/pagehide/unload notifications into one fresh save behind an older writer.
  let _lastKnownFolderMeta = null; // Last meta.json content known to actually be on disk; the data-loss guard's baseline.
  let _lastKnownFolderProvenance = null; // Last committed manifest writer, used for cross-device Resume diagnostics.
  let _lastKnownFarmLayoutFingerprint = null; // Tracks last loaded/written layout files, guarding external restorations from autosync.
  let _ignoredFarmLayoutBackupFiles = []; // Exposes version-copy filenames in existing mobile save diagnostics.
  let _lastDataLossRisk = null; // Set when a push was skipped because it looked like it would destroy folder data.
  let _lastPatternMirror = null; // Most recent custom-motif portability result, surfaced through save diagnostics.
  let _committedFileState = null; // Per-file content fingerprints and timestamps used to skip unchanged canonical writes.
  let _lastManifestDigest = null; // Detects same-size external manifest edits.
  const _committedSizeBaselines = new WeakMap(); // Exact committed JSON lengths, keyed by the specific known disk metadata object.
  let _integritySizeReuses = 0; // Save Diagnostics: large entity serializations avoided.
  let _lastManifestStamp = null; // The completed manifest must still be present before a no-op autosave is permitted.
  let _lastSaveWork = { written: 0, unchanged: 0 }; // File-level save counts exposed in mobile diagnostics.
  let _unchangedAutosavesSkipped = 0; // Automatic saves avoided because captured live data did not change.
  let _recoveryNeedsRefresh = false; // A durable lock-progress-only write must receive its full recovery snapshot at the next ordinary autosave.
  let _lastBrowserMirrorWarning = ''; // Browser cache failures are secondary after the primary folder has been written.
  let _recoveryHandleFresh = false; // True only after a current-session user gesture supplies a new directory handle specifically safe to probe for recovery.
  const _listeners = new Set();

  function getStatus() {
    return {
      supported: isSupported(),
      state: _state,
      folderName: _handle?.name || null,
      transport: _handle?.assertDriveUnchanged ? 'google-drive-browser' : 'local-folder',
      driveCanWrite: _handle?.driveCanWrite === true,
      lastSyncedAt: _lastSyncedAt || null,
      lastWriterProvenance: _lastKnownFolderProvenance ? { ..._lastKnownFolderProvenance } : null,
      lastError: _lastError || null,
      lastAction: _lastAction,
      farmLayoutCount: _farmLayoutCount,
      ignoredFarmLayoutBackupFiles: [..._ignoredFarmLayoutBackupFiles],
      portableFarmLayouts: _folderSupportsFarmLayouts,
      needsFarmLayoutUpgrade: _state === 'ready' && !_folderSupportsFarmLayouts,
      autoSyncArmed: _autoSyncArmed,
      restorePendingReload: _restorePendingReload,
      changeSyncPending: _changeSyncTimer !== null,
      backgroundSyncQueued: _backgroundSyncQueued,
      backgroundSaveYields: _sliceYields, // Idle yields taken by sliced background autosaves.
      autosaveScheduler: window.HobunjiAutosaveScheduler?.getStatus?.() || null, // Frame budget and off-thread hashing diagnostics.
      dataLossRisk: _lastDataLossRisk,
      patternMirror: _lastPatternMirror,
      saveFileWork: { ..._lastSaveWork },
      unchangedAutosavesSkipped: _unchangedAutosavesSkipped,
      integritySizeReuses: _integritySizeReuses,
      recoveryRefreshPending: _recoveryNeedsRefresh,
      browserMirrorWarning: _lastBrowserMirrorWarning || null,
      recoverySaveVersion: RECOVERY_SAVE_VERSION,
      recoveryHandleFresh: _recoveryHandleFresh,
    };
  }

  function jsonSize(value) {
    try { return JSON.stringify(value ?? null).length; } catch { return 0; }
  }

  // Every push (autosync included) overwrites the folder with whatever this
  // browser currently has. If this browser's own save was damaged (a bug, a
  // bad reset, an over-eager stale tab), that push would just as happily
  // carry the damage into the folder -- silently, since nothing previously
  // checked what was about to be destroyed. This compares the payload about
  // to be written against the last folder content we actually know about and
  // flags anything that looks like real data loss rather than a normal,
  // intentional change (deleting a character on purpose, using up an item).
  const DATA_LOSS_SHRINK_RATIO = 0.4; // an existing entity shrinking below 40% of its prior size is suspicious
  const DATA_LOSS_MIN_OLD_SIZE = 200; // ignore trivially small entities to avoid false positives on brand-new characters

  function entityIntegritySize(entity, dirName, nameField, sizes) {
    const key = fileKey(dirName, slugify(entity[nameField]) + '-' + entity.id + '.json'); // Same filenames as the canonical writer.
    const entry = sizes?.get(key);
    const digest = typeof entry === 'string' ? entry : entry?.digest;
    // Both worker and synchronous hashers include the exact JS string length in the digest.
    const length = typeof digest === 'string' && /^\d+:[0-9a-z]+:[0-9a-z]+$/.test(digest) ? Number(digest.split(':', 1)[0]) : NaN;
    if (Number.isSafeInteger(length) && length > 0) { _integritySizeReuses++; return length; }
    return jsonSize(entity); // Imports, unknown baselines and external caller snapshots retain the original check.
  }

  function describeDataLossRisk(oldMeta, newMeta, privateDelta = null) {
    if (!oldMeta) return null; // no known baseline yet (e.g. first push into this folder) -- nothing to protect

    const oldSizes = _committedSizeBaselines.get(oldMeta); // Only an exact successful disk baseline authorizes size reuse.
    const newSizes = privateDelta?.digests; // Only the folder core's own detached, unexposed runtime capture is eligible.
    const oldChars = oldMeta.characters || [];
    const newChars = newMeta.characters || [];
    const oldWorlds = oldMeta.worlds || [];
    const newWorlds = newMeta.worlds || [];

    if (oldChars.length > 0 && newChars.length < oldChars.length) {
      return `would remove ${oldChars.length - newChars.length} character(s) that exist in the folder save`;
    }
    if (oldWorlds.length > 0 && newWorlds.length < oldWorlds.length) {
      return `would remove ${oldWorlds.length - newWorlds.length} world(s) that exist in the folder save`;
    }

    const newCharById = new Map(newChars.filter(c => c?.id).map(c => [c.id, c]));
    for (const oldChar of oldChars) {
      if (!oldChar?.id) continue;
      const newChar = newCharById.get(oldChar.id);
      if (!newChar) return `would remove character "${oldChar.nickname || oldChar.id}" that exists in the folder save`;
      const oldSize = entityIntegritySize(oldChar, CHARACTERS_DIR, 'nickname', oldSizes);
      if (oldSize >= DATA_LOSS_MIN_OLD_SIZE && entityIntegritySize(newChar, CHARACTERS_DIR, 'nickname', newSizes) < oldSize * DATA_LOSS_SHRINK_RATIO) {
        return `"${oldChar.nickname || oldChar.id}" would shrink drastically (looks like lost inventory or progress)`;
      }
    }

    const newWorldById = new Map(newWorlds.filter(w => w?.id).map(w => [w.id, w]));
    for (const oldWorld of oldWorlds) {
      if (!oldWorld?.id) continue;
      const newWorld = newWorldById.get(oldWorld.id);
      if (!newWorld) return `would remove world "${oldWorld.label || oldWorld.id}" that exists in the folder save`;
      const oldSize = entityIntegritySize(oldWorld, WORLDS_DIR, 'label', oldSizes);
      if (oldSize >= DATA_LOSS_MIN_OLD_SIZE && entityIntegritySize(newWorld, WORLDS_DIR, 'label', newSizes) < oldSize * DATA_LOSS_SHRINK_RATIO) {
        return `"${oldWorld.label || oldWorld.id}" would shrink drastically (looks like lost farm/world data)`;
      }
    }

    return null;
  }

  function notify({ refreshRecovery = true } = {}) {
    const status = getStatus();
    const change = { refreshRecovery }; // Save-status updates can skip the recovery manager’s full disk scan.
    for (const listener of _listeners) {
      try { listener(status, change); } catch {}
    }
  }

  function onChange(listener) {
    _listeners.add(listener);
    return () => _listeners.delete(listener);
  }

  async function ensurePermission(handle, requestIfNeeded) {
    const opts = { mode: 'readwrite' };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    if (!requestIfNeeded) return false;
    return (await handle.requestPermission(opts)) === 'granted';
  }

  function stopAutoSync() {
    _autoSyncArmed = false;
    _autoSyncEpoch++; // Any pending idle callback belongs to the old folder/arming session.
    _backgroundWaitController?.abort();
    _backgroundWaitController = null;
    _backgroundSyncQueued = false;
    if (_autoTimer) { clearInterval(_autoTimer); _autoTimer = null; }
    if (_changePollTimer) { clearInterval(_changePollTimer); _changePollTimer = null; }
    if (_changeSyncTimer !== null) { clearTimeout(_changeSyncTimer); _changeSyncTimer = null; }
  }

  function requestBackgroundSync(reason) {
    if (_restorePendingReload || _backgroundSyncQueued || !_autoSyncArmed || _state !== 'ready') return;
    _backgroundSyncQueued = true;
    const epoch = _autoSyncEpoch; // A delayed callback may not save through a later folder connection.
    const run = (budget = SLICE_BUDGET_MS) => {
      if (epoch !== _autoSyncEpoch) return;
      _backgroundWaitController = null;
      _backgroundSyncQueued = false;
      if (_state !== 'ready' || !_autoSyncArmed) return;
      syncNow({ automatic: true, reason, idleBudget: budget }).catch(error => {
        _lastError = String(error?.message || error);
        _lastAction = 'autosync-error';
        notify();
      });
    };
    if (window.HobunjiAutosaveScheduler) {
      _backgroundWaitController = typeof window.AbortController === 'function' ? new window.AbortController() : null;
      window.HobunjiAutosaveScheduler.wait(2000, _backgroundWaitController?.signal).then(run);
    }
    else if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => run(), { timeout: 2000 });
    else setTimeout(run, 50);
  }

  function scheduleChangeSync() {
    if (_changeSyncTimer !== null) clearTimeout(_changeSyncTimer);
    const earliest = Math.max(Date.now() + CHANGE_DEBOUNCE_MS, _lastSyncedAt + CHANGE_MIN_SYNC_MS);
    _changeSyncTimer = setTimeout(() => {
      _changeSyncTimer = null;
      requestBackgroundSync('folder-change');
    }, Math.max(0, earliest - Date.now()));
  }

  function startAutoSync() {
    if (_state !== 'ready' || !_handle) return;
    stopAutoSync(); // Rearming clears old polls, change debounce, and idle work in one place.
    _autoSyncArmed = true;
    _lastObservedFingerprint = observeBrowserFingerprint(_folderSupportsFarmLayouts);
    _autoTimer = setInterval(() => {
      if (_changeSyncTimer !== null) { clearTimeout(_changeSyncTimer); _changeSyncTimer = null; }
      requestBackgroundSync('folder-timer'); // The regular 90-second save remains the fallback for changes not reflected in browser storage.
    }, AUTO_SYNC_MS);
    _changePollTimer = setInterval(() => {
      if (_state !== 'ready' || !_autoSyncArmed) return;
      const nextFingerprint = observeBrowserFingerprint(_folderSupportsFarmLayouts);
      if (nextFingerprint === null) return; // Failed optional polling must not disable the independent 30-second folder timer.
      if (browserFingerprintMatches(nextFingerprint, _lastObservedFingerprint)) return;
      _lastObservedFingerprint = nextFingerprint;
      scheduleChangeSync();
    }, CHANGE_POLL_MS);
  }

  async function writeJsonFile(dirHandle, filename, data) {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    const writeToken=window.GameplayHitchRecorder?.beginActivity?.('save: JSON stringify file');
    let raw;
    try { raw=JSON.stringify(data); } finally { window.GameplayHitchRecorder?.endActivity?.(writeToken,raw?.length); }
    await writable.write(raw);
    await writable.close();
  }

  async function readJsonFile(dirHandle, filename) {
    try {
      const file = await (await dirHandle.getFileHandle(filename)).getFile();
      const raw=await file.text();
      const readToken=window.GameplayHitchRecorder?.beginActivity?.('save: JSON parse file');
      try { return JSON.parse(raw); } finally { window.GameplayHitchRecorder?.endActivity?.(readToken,raw.length); }
    } catch (error) {
      if (error?.name === 'NotFoundError') return null;
      throw error;
    }
  }


  function patternFilename(id) {
    const value = String(id || '').trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(value) || value.includes('..')) throw new Error('Invalid custom pattern id.');
    return value + '.png';
  }

  async function mirrorPatternFile(id, bytes) {
    const handle = _handle; // Keep one physical directory for permission checking and the entire custom-motif write.
    if (_state !== 'ready' || !handle) return false;
    if (!(await ensurePermission(handle, false))) return false;
    const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0); // MotifStore supplies Uint8Array PNG bytes; this also accepts other ArrayBuffer views safely.
    if (!payload.byteLength) return false;
    const dirHandle = await handle.getDirectoryHandle(PATTERNS_DIR, { create: true });
    const fileHandle = await dirHandle.getFileHandle(patternFilename(id), { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(payload);
    await writable.close();
    return true;
  }

  async function readPatternFile(id) {
    const handle = _handle; // A folder switch must not redirect a pending motif read after its permission check.
    if (_state !== 'ready' || !handle) return null;
    if (!(await ensurePermission(handle, false))) return null;
    try {
      const dirHandle = await handle.getDirectoryHandle(PATTERNS_DIR);
      const file = await (await dirHandle.getFileHandle(patternFilename(id))).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (error?.name === 'NotFoundError') return null;
      throw error;
    }
  }

  async function deletePatternFile(id) {
    const handle = _handle; // Delete only from the folder whose permission was checked, even during a switch.
    if (_state !== 'ready' || !handle) return false;
    if (!(await ensurePermission(handle, false))) return false;
    try {
      const dirHandle = await handle.getDirectoryHandle(PATTERNS_DIR);
      await dirHandle.removeEntry(patternFilename(id));
      return true;
    } catch (error) {
      if (error?.name === 'NotFoundError') return false;
      throw error;
    }
  }

  async function writeRecoveryCheckpoint(slot, record, { returnSerialized = false } = {}) {
    if (_state !== 'ready' || !_handle) throw new Error('No local save folder connected.');
    const filename = recoveryFilename(slot); // Validate the recovery slot before touching disk.
    const raw = JSON.stringify(record); // Snapshot once before I/O; the optional browser mirror uses exactly these committed bytes.
    const dirHandle = await _handle.getDirectoryHandle(RECOVERY_DIR, { create: true });
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(raw);
    await writable.close();
    return returnSerialized ? raw : record; // Preserve the historical public result for other callers.
  }

  async function readRecoveryCheckpoint(slot) {
    if (!_handle) return null; // Recovery history is independent of canonical-save health; an error state must not hide a still-readable recovery directory.
    let dirHandle;
    try { dirHandle = await _handle.getDirectoryHandle(RECOVERY_DIR); }
    catch (error) {
      if (error?.name === 'NotFoundError') return null;
      throw error;
    }
    return readJsonFile(dirHandle, recoveryFilename(slot));
  }

  async function readRecoveryCheckpoints() {
    const result = {}; // Returned slot map is used to mirror folder-authoritative recovery history back into browser fallback storage.
    for (const slot of Object.keys(RECOVERY_FILES)) result[slot] = await readRecoveryCheckpoint(slot);
    return result;
  }


  function fileKey(dirName, filename) {
    return dirName + '/' + filename;
  }

  // Avoid pinning full copies of large JSON files in RAM between saves.
  function contentFingerprint(raw) {
    let a = 2166136261, b = 0x9e3779b9;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw.charCodeAt(i);
      a = Math.imul(a ^ ch, 16777619);
      b = Math.imul(b ^ ch, 2246822519);
    }
    return raw.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
  }

  // Background autosaves hash and serialize multi-MB entities (embedded clothing art). In one task that held the main
  // thread for 16-84 ms on a desktop and showed up as a hitch. Automatic timer/change syncs yield between
  // indivisible JSON operations and hash chunks, using measured idle headroom. Large immutable strings may
  // be hashed by a worker with the identical algorithm; digests and every integrity guard are unchanged. Manual, quit, restore and unload saves
  // keep running straight through. The snapshot is detached (folder-save-runtime-flush.js captureSnapshot), and
  // writeTrackedFile still re-verifies each file's bytes against its delta digest before writing.
  const SLICE_BUDGET_MS = 6;
  const HASH_SLICE_CHARS = 1 << 18; // ~0.5-1 ms of hashing on a desktop.
  let _sliceYielding = false;
  let _sliceController = null; // Urgent lifecycle and explicit saves can drain an older autosave without extra idle/worker waits.
  let _sliceStartedAt = 0;
  let _sliceDeadline = 0; // Bound the total extra headroom wait for each save.
  let _sliceBudgetMs = SLICE_BUDGET_MS; // Current idle deadline budget, refreshed at each yield.
  let _sliceYields = 0; // Diagnostics: idle yields taken by background saves.
  function sliceNow() { return typeof performance !== 'undefined' ? performance.now() : Date.now(); }
  async function yieldSlice() {
    if (!_sliceYielding || sliceNow() - _sliceStartedAt <= _sliceBudgetMs) return;
    if (window.HobunjiAutosaveScheduler) {
      const remaining = _sliceDeadline - sliceNow();
      if (remaining > 0) _sliceBudgetMs = await window.HobunjiAutosaveScheduler.wait(Math.min(250, remaining), _sliceController?.signal);
      else { await new Promise(resolve => setTimeout(resolve, 0)); _sliceBudgetMs = 1; } // Keep yielding without repeatedly deferring completion.
    } else await new Promise(resolve => {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(() => resolve(), { timeout: 250 });
      else setTimeout(resolve, 0);
    });
    _sliceStartedAt = sliceNow();
    _sliceYields++;
  }
  async function contentFingerprintSliced(raw) {
    if (!_sliceYielding) {
      const token=window.GameplayHitchRecorder?.beginActivity?.('save: synchronous content hash');
      try { return contentFingerprint(raw); } finally { window.GameplayHitchRecorder?.endActivity?.(token,raw.length); }
    }
    const remaining = _sliceDeadline - sliceNow(); // Worker waits share the cumulative headroom deadline.
    if (raw.length >= 1_000_000 && remaining > 0 && window.HobunjiAutosaveScheduler) {
      const digest = await window.HobunjiAutosaveScheduler.hash(raw, { signal: _sliceController?.signal, timeout: remaining }); // Immutable JSON text; no live objects cross the worker boundary.
      if (digest !== null) return digest;
      if (!_sliceYielding) return contentFingerprint(raw); // An urgent writer is draining this save.
      await yieldSlice(); // Worker round trip may have exhausted the previous frame budget.
    }
    let a = 2166136261, b = 0x9e3779b9; // Same state and steps as contentFingerprint().
    for (let start = 0; start < raw.length;) {
      const chunk = Math.max(16384, Math.floor(HASH_SLICE_CHARS * _sliceBudgetMs / SLICE_BUDGET_MS)); // Smaller chunks when the browser has little headroom.
      const end = Math.min(raw.length, start + chunk);
      for (let i = start; i < end; i++) {
        const ch = raw.charCodeAt(i);
        a = Math.imul(a ^ ch, 16777619);
        b = Math.imul(b ^ ch, 2246822519);
      }
      start = end;
      if (start < raw.length) await yieldSlice();
    }
    return raw.length + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
  }

  function diskStamp(file) {
    return Number.isFinite(file?.size) && Number.isFinite(file?.lastModified)
      ? { size: file.size, modified: file.lastModified } : null;
  }

  function sameDiskStamp(a, b) {
    return !!a && !!b && a.size === b.size && a.modified === b.modified;
  }

  // Full and incremental saves serialize one entity at a time. Fingerprint
  // comparisons retain only short hashes, not duplicate multi-MB JSON strings.
  function writerProvenance() {
    const deviceId = window.FolderSaveDeviceProvenance?.getDeviceId?.(); // Anonymous installation id already used by the Resume source label.
    return deviceId ? { version: 1, lastWriterDeviceId: deviceId, writtenAt: Date.now() } : null;
  }

  // Time synchronous serialization only; never retain payloads in diagnostics.
  function stringifySaveStage(value, label) {
    const token=window.GameplayHitchRecorder?.beginActivity?.(label);
    let raw;
    try { raw=JSON.stringify(value); return raw; }
    finally { window.GameplayHitchRecorder?.endActivity?.(token,raw?.length); }
  }

  async function prepareChangedFiles(meta, layouts, privateSnapshot = null) {
    const committed = _committedFileState; // Existing canonical digests let unchanged entities be serialized exactly once.
    const stamp = writerProvenance(); // Per-entity stamps are applied only when the canonical entity's data actually changed.
    const digests = new Map(); // Expected file fingerprints, including new/removed entities.
    let changed = false; // Tracks canonical additions, edits, and deletions.
    const byId = entries => new Map((entries || []).filter(entry => entry?.id).map(entry => [String(entry.id), entry])); // Durable records for preserving prior per-entity writer metadata.
    const previousCharacters = byId(_lastKnownFolderMeta?.characters); // Character provenance must survive unrelated saves.
    const previousWorlds = byId(_lastKnownFolderMeta?.worlds); // World provenance must survive unrelated saves.
    // Detached runtime captures are plain JSON. Count the exact serialized
    // entity lengths while hashing, then serialize only their small envelope.
    // A legacy _mesh anywhere still requires the checkpoint's original replacer.
    let envelope = committed && privateSnapshot && {
      ...privateSnapshot,
      meta: { ...meta, characters: meta.characters.map(() => null), worlds: meta.worlds.map(() => null) },
      farmLayouts: { ...layouts },
    }; // Never mutate the actual snapshot.
    let mayReferenceMotifs = false; // Exact JSON property-name check; only the private metadata envelope may prove absence.
    let payloadAdjustment = 0; // Difference between each JSON payload and its null placeholder.
    const visit = async (dirName, filename, value, previous = null) => {
      const key = fileKey(dirName, filename);
      if (stamp && (dirName === CHARACTERS_DIR || dirName === WORLDS_DIR)) {
        if (previous && Object.prototype.hasOwnProperty.call(previous, PROVENANCE_KEY)) {
          value[PROVENANCE_KEY] = previous[PROVENANCE_KEY];
        } else if (previous) {
          delete value[PROVENANCE_KEY]; // Ignore stale browser stamps when the known durable entity has no provenance.
        }
      }

      await yieldSlice(); // Background saves: each entity starts in a fresh slice.
      let raw = stringifySaveStage(value,'save: delta stringify '+dirName); // One JSON pass for a normal unchanged entity, not an extra comparison pass.
      await yieldSlice();
      let digest = await contentFingerprintSliced(raw);
      const oldDigest = committed?.get(key)?.digest;
      if (stamp && (dirName === CHARACTERS_DIR || dirName === WORLDS_DIR)) {
        const entityChanged = !previous || (committed
          ? digest !== oldDigest
          : raw !== JSON.stringify(previous)); // On a cold baseline, compare with the actual imported entity.
        if (entityChanged) {
          value[PROVENANCE_KEY] = { ...stamp };
          await yieldSlice();
          raw = stringifySaveStage(value,'save: changed entity stringify '+dirName); // A second pass is needed only for changed entities whose new writer is embedded.
          digest = await contentFingerprintSliced(raw);
        }
      }
      if (envelope) {
        if (dirName !== FARM_LAYOUTS_DIR && raw.includes('"customMotifId":')) mayReferenceMotifs = true;
        if (raw.includes('"_mesh":')) envelope = null;
        else if (dirName === FARM_LAYOUTS_DIR) {
          envelope.farmLayouts[value.worldId] = null;
          payloadAdjustment += raw.length - JSON.stringify({ worldId: value.worldId, layout: null }).length;
        } else {
          payloadAdjustment += raw.length - 4;
        }
      }
      digests.set(key, digest);
      if (oldDigest !== digest) changed = true;
    };
    for (const character of meta.characters || []) {
      if (character?.id) await visit(CHARACTERS_DIR, slugify(character.nickname) + '-' + character.id + '.json',
        character, previousCharacters.get(String(character.id)));
    }
    for (const world of meta.worlds || []) {
      if (world?.id) await visit(WORLDS_DIR, slugify(world.label) + '-' + world.id + '.json',
        world, previousWorlds.get(String(world.id)));
    }
    for (const world of meta.worlds || []) {
      if (!world?.id || !Object.prototype.hasOwnProperty.call(layouts, world.id)) continue;
      await visit(FARM_LAYOUTS_DIR, farmLayoutFilename(world.id), { worldId: world.id, layout: layouts[world.id] });
    }
    let canonicalPayloadLength; // Optional exact checkpoint size, not a substitute for the other integrity checks.
    let noReferencedMotifs = false; // Fall back to full motif discovery if any part of the envelope was ineligible.
    if (envelope) {
      const shell = JSON.stringify(envelope);
      if (!shell.includes('"_mesh":')) canonicalPayloadLength = shell.length + payloadAdjustment;
      noReferencedMotifs = !mayReferenceMotifs && !shell.includes('"customMotifId":');
    }
    return committed ? { digests, changed: changed || digests.size !== committed.size, canonicalPayloadLength, noReferencedMotifs } : null;
  }

  async function writeTrackedFile(dirHandle, dirName, filename, payload, delta, next, work) {
    const key = fileKey(dirName, filename);
    const old = _committedFileState?.get(key);
    const digest = delta?.digests.get(key);
    // Changed payloads are serialized only when written; no full JSON buffer
    // survives the delta scan while disk safety guards perform asynchronous I/O.
    if (_handle.assertDriveUnchanged && old && digest === old.digest && old.stamp) {
      // All Drive file IDs and versions were checked before this commit and will be
      // checked again before publishing/acknowledging its manifest. Avoid per-file
      // round trips for unchanged bytes.
      next.set(key, old);
      work.unchanged++;
      return;
    }
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    if (old && digest === old.digest && old.stamp) {
      // A deleted or externally modified disk file cannot be called saved just
      // because the browser's copy has not changed.
      let stamp = null;
      try { stamp = diskStamp(await fileHandle.getFile()); } catch {}
      if (sameDiskStamp(stamp, old.stamp)) {
        next.set(key, old);
        work.unchanged++;
        return;
      }
    }
    await yieldSlice();
    const raw = stringifySaveStage(payload,'save: write payload stringify '+dirName); // Only the single file currently being committed occupies a JSON string.
    await yieldSlice();
    const actualDigest = await contentFingerprintSliced(raw); // The catalog must describe bytes committed, never an earlier mutable snapshot.
    if (digest !== undefined && actualDigest !== digest) {
      throw new Error('Save snapshot changed during the folder write. Retry with a stable snapshot.');
    }
    const writable = await fileHandle.createWritable();
    await writable.write(raw);
    await writable.close();
    let stamp = null;
    try { stamp = diskStamp(await fileHandle.getFile()); } catch {}
    next.set(key, { digest: actualDigest, stamp });
    work.written++;
  }

  function isEntityJson(name) {
    // Numbered copies and staged versions are not canonical save entities.
    return /\.json$/i.test(name) && !name.startsWith('.hobunji-') && !/\s*\(\d+\)\.json$/i.test(name);
  }

  // A fast metadata pass is sufficient only for known, untouched farm files.
  // Unexpected/edited files fall back to the full JSON integrity check.
  async function canonicalFilesUnmodified() {
    if (!_committedFileState || !_lastManifestStamp) return false;
    // A no-op save is safe only if every canonical disk file remains present
    // and unchanged. On browsers without file timestamps we take the normal
    // guarded write path rather than trusting a stale in-memory fingerprint.
    try {
      const manifestHandle = await _handle.getFileHandle(MANIFEST_FILE_NAME); // Missing or externally changed manifest invalidates no-op autosaves.
      if (!sameDiskStamp(_lastManifestStamp, diskStamp(await manifestHandle.getFile()))) return false;
      for (const [key, previous] of _committedFileState) {
        if (!previous.stamp) return false;
        const separator = key.indexOf('/');
        if (separator < 0) return false;
        const directory = await _handle.getDirectoryHandle(key.slice(0, separator));
        const handle = await directory.getFileHandle(key.slice(separator + 1));
        if (!sameDiskStamp(previous.stamp, diskStamp(await handle.getFile()))) return false;
      }
      // An added JSON entity invalidates the fast path even if all known files still have their old stamps.
      for (const dirName of [CHARACTERS_DIR, WORLDS_DIR]) {
        const expected = [..._committedFileState.keys()].filter(key => key.startsWith(dirName + '/'));
        let directory;
        try { directory = await _handle.getDirectoryHandle(dirName); }
        catch (error) { if (error?.name === 'NotFoundError' && !expected.length) continue; throw error; }
        for await (const [name, entry] of directory.entries()) {
          if (entry.kind === 'file' && isEntityJson(name) && !_committedFileState.has(fileKey(dirName, name))) return false;
        }
      }
      return true;
    } catch { return false; }
  }

  // Compare the complete native entity catalog before a write. Unchanged saves
  // still use the cheap stamp path; edits preserving timestamps are detected
  // before any canonical bytes can be replaced.
  async function nativeEntitiesUnmodified() {
    const manifestRaw = await readManifestRaw(); // Missing manifests can be rebuilt only when canonical content still matches.
    if (manifestRaw !== null && contentFingerprint(manifestRaw) !== _lastManifestDigest) return false;
    if (!_committedFileState) {
      const disk = await readFolderSnapshot();
      if (disk.corruptEntityFiles.length || disk.corruptFarmLayoutFiles.length || disk.missingCanonicalLayoutBackups.length) return false;
      return _lastKnownFolderMeta ? saveMetaMatches(_lastKnownFolderMeta, disk.meta) : !disk.exists;
    }
    for (const dirName of [CHARACTERS_DIR, WORLDS_DIR]) {
      const expected = new Set([..._committedFileState.keys()].filter(key => key.startsWith(dirName + '/')));
      let directory;
      try { directory = await _handle.getDirectoryHandle(dirName); }
      catch (error) { if (error?.name === 'NotFoundError' && !expected.size) continue; throw error; }
      for await (const [name, entry] of directory.entries()) {
        if (entry.kind !== 'file' || !isEntityJson(name)) continue;
        const key = fileKey(dirName, name);
        if (!expected.delete(key)) return false;
        await yieldSlice();
        const raw = await (await entry.getFile()).text();
        if (await contentFingerprintSliced(raw) !== _committedFileState.get(key)?.digest) return false;
      }
      if (expected.size) return false;
    }
    return true;
  }

  async function farmLayoutFilesUnmodified() {
    if (!_committedFileState) return false;
    const expected = new Map([..._committedFileState].filter(([key]) => key.startsWith(FARM_LAYOUTS_DIR + '/')));
    let dirHandle;
    try { dirHandle = await _handle.getDirectoryHandle(FARM_LAYOUTS_DIR); }
    catch { return expected.size === 0; }
    const seen = new Set(); // Canonical layout files verified against the last completed folder write.
    try {
      for await (const [name, entry] of dirHandle.entries()) {
        if (entry.kind !== 'file' || !name.toLowerCase().endsWith('.json')) continue;
        if (_ignoredFarmLayoutBackupFiles.includes(name)) continue;
        const key = fileKey(FARM_LAYOUTS_DIR, name);
        const stamp = expected.get(key)?.stamp;
        if (!stamp || !sameDiskStamp(stamp, diskStamp(await entry.getFile()))) return false;
        seen.add(key);
      }
    } catch { return false; }
    return seen.size === expected.size;
  }

  async function writeEntities(dirName, entities, nameField, delta, next, work) {
    const dirHandle = await _handle.getDirectoryHandle(dirName, { create: true });
    const keep = new Set();
    for (const entity of entities) {
      if (!entity?.id) continue;
      const filename = `${slugify(entity[nameField])}-${entity.id}.json`;
      keep.add(filename);
      await writeTrackedFile(dirHandle, dirName, filename, entity, delta, next, work);
    }
    for await (const [name, entry] of dirHandle.entries()) {
      if (entry.kind === 'file' && isEntityJson(name) && !keep.has(name)) {
        // Drive backup versions and non-save files may also be visible through Windows/SAF.
        try { await dirHandle.removeEntry(name); } catch (error) {
          if (error?.name !== 'NotFoundError') throw error;
        }
      }
    }
  }

  async function readEntities(dirName) {
    const entities = [];
    const corruptFiles = []; // Canonical character/world parse failures must block folder import instead of masquerading as deleted save slots.
    const seenIds = new Set(); // Duplicate canonical IDs are ambiguous after interrupted rename/cleanup writes and must not be imported silently.
    let dirHandle;
    try { dirHandle = await _handle.getDirectoryHandle(dirName); }
    catch (error) {
      if (error?.name === 'NotFoundError') return { entities, corruptFiles }; // Truly absent legacy save directories are allowed.
      throw new Error('Could not access ' + dirName + ' save directory: ' + String(error?.message || error)); // Never mistake denied/offline storage for an empty save.
    }
    for await (const [name, entry] of dirHandle.entries()) {
      if (entry.kind !== 'file' || !isEntityJson(name)) continue; // Preserve independent version copies.
      try {
        const value = JSON.parse(await (await entry.getFile()).text());
        if (value && typeof value === 'object' && !Array.isArray(value) && typeof value.id === 'string' && value.id) {
          if (seenIds.has(value.id)) corruptFiles.push(`${dirName}/${name}: duplicate canonical entity id "${value.id}"`);
          else {
            seenIds.add(value.id);
            entities.push(value);
          }
        } else corruptFiles.push(`${dirName}/${name}: canonical entity JSON is missing a valid id`);
      } catch (error) {
        corruptFiles.push(`${dirName}/${name}: ${String(error?.message || error)}`);
      }
    }
    return { entities, corruptFiles };
  }

  function normalizeMetaForCompare(meta) {
    const byId = (items) => [...(items || [])].sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')));
    return {
      version: meta?.version ?? 1,
      characters: byId(meta?.characters),
      worlds: byId(meta?.worlds),
    };
  }

  function saveMetaMatches(a, b) {
    return JSON.stringify(normalizeMetaForCompare(a)) === JSON.stringify(normalizeMetaForCompare(b));
  }

  function readBrowserMeta() {
    const raw = localStorage.getItem(SAVE_META_KEY);
    if (raw == null) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  function readBrowserFarmLayouts(meta, strict = false) {
    const layouts = {};
    for (const world of (meta?.worlds || [])) {
      if (!world?.id) continue;
      const raw = localStorage.getItem(farmLayoutKey(world.id));
      if (raw == null) continue;
      try {
        layouts[world.id] = JSON.parse(raw);
      } catch (error) {
        if (strict) {
          throw new Error(`Farm layout for world "${world.label || world.id}" is unreadable: ${String(error?.message || error)}`);
        }
      }
    }
    return layouts;
  }

  // The change poll runs every CHANGE_POLL_MS. Parsing the whole save meta
  // each tick just to learn the world ids was the dominant cost, so cache the
  // id list keyed by the raw meta string (any change to the meta changes the
  // string and invalidates it).
  let _fingerprintWorldIds = { raw: null, ids: null };

  function fingerprintWorldIds(metaRaw) {
    if (_fingerprintWorldIds.raw === metaRaw) return _fingerprintWorldIds.ids;
    let ids = null;
    try {
      const meta = metaRaw ? JSON.parse(metaRaw) : null;
      ids = (meta?.worlds || []).filter(world => world?.id).map(world => world.id);
    } catch { ids = null; }
    _fingerprintWorldIds = { raw: metaRaw, ids };
    return ids;
  }

  function browserFingerprint(includeFarmLayouts) {
    const metaRaw = localStorage.getItem(SAVE_META_KEY) || '';
    const parts = [metaRaw]; // Compare each browser string separately rather than allocating a joined full-save copy every second.
    if (!includeFarmLayouts) return parts;
    const ids = fingerprintWorldIds(metaRaw);
    if (!ids) return parts; // Unparseable meta: observe its raw string alone, as before.
    for (const id of ids) parts.push(id, localStorage.getItem(farmLayoutKey(id)) || '');
    return parts;
  }

  function browserFingerprintMatches(a, b) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => value === b[index]);
  }

  function observeBrowserFingerprint(includeFarmLayouts) {
    try { return browserFingerprint(includeFarmLayouts); }
    catch (error) {
      _lastBrowserMirrorWarning = `Browser cache bookkeeping failed: ${String(error?.message || error)}`;
      return null;
    }
  }

  function browserChangedSinceCapture(snapshot) {
    // A revision mismatch is meaningful even when bytes were restored (ABA).
    if (snapshot.browserBaselineRevision !== undefined && snapshot.browserBaselineRevision !== window.HobunjiStorageQuota?.getSaveMetaRevision?.()) return true;
    if (Array.isArray(snapshot.browserBaselineParts)) return !browserFingerprintMatches(window.HobunjiSaveSnapshot?.browserCacheParts?.(), snapshot.browserBaselineParts);
    return snapshot.browserBaselineFingerprint !== undefined && window.HobunjiSaveSnapshot?.fingerprint?.() !== snapshot.browserBaselineFingerprint;
  }

  function snapshotFromBrowser() {
    // The canonical browser snapshot also migrates unopened worlds' legacy
    // social sidecars. Startup saves must use the same adapter as live captures.
    if (typeof window.HobunjiSaveSnapshot?.capture === 'function') {
      return window.HobunjiSaveSnapshot.capture({ strict: true, includeBrowserBaseline: true });
    }
    const revision = window.HobunjiStorageQuota?.getSaveMetaRevision?.(); // Fallback browser snapshot gets the same transient revision guard.
    const meta = readBrowserMeta(); // Canonical browser metadata captured once so guards and writes operate on the same object.
    if (!meta) throw new Error('No browser save is available to write.');
    const farmLayouts = readBrowserFarmLayouts(meta, true); // Matching layout capture keeps the folder write atomic at the snapshot boundary.
    const snapshot = { snapshotVersion: 1, meta, farmLayouts }; // Also used when gameplay has not initialized the direct capture bridge.
    const browserBaselineParts = window.HobunjiSaveSnapshot?.browserCacheParts?.();
    if (Array.isArray(browserBaselineParts)) {
      Object.defineProperty(snapshot, 'browserBaselineParts', { value: browserBaselineParts, configurable: true }); // Protect browser edits made during a fallback folder write, without serializing the guard.
      if (revision !== undefined) Object.defineProperty(snapshot, 'browserBaselineRevision', { value: revision, configurable: true });
    }
    return snapshot;
  }

  function normalizeSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') throw new Error('Save snapshot is missing.');
    if (!snapshot.meta || !Array.isArray(snapshot.meta.characters) || !Array.isArray(snapshot.meta.worlds)) {
      throw new Error('Save snapshot metadata is invalid.');
    }
    if (!snapshot.farmLayouts || typeof snapshot.farmLayouts !== 'object' || Array.isArray(snapshot.farmLayouts)) {
      throw new Error('Save snapshot farm layouts are invalid.');
    }
    for (const [label, entities, nameField] of [['character', snapshot.meta.characters, 'nickname'], ['world', snapshot.meta.worlds, 'label']]) {
      const ids = new Set(); // Validate every canonical filename identity before creating a transaction marker.
      const filenames = new Set(); // Windows native folders may be case-insensitive.
      const layoutFilenames = new Set(); // World IDs are sanitized into layout filenames separately.
      for (const entity of entities) {
        if (typeof entity?.id !== 'string' || !entity.id || /[<>:"/\\|?*\u0000-\u001f]/.test(entity.id) || ids.has(entity.id)) throw new Error('Save snapshot has an invalid or duplicate ' + label + ' id.');
        ids.add(entity.id);
        const filename = (slugify(entity[nameField]) + '-' + entity.id + '.json').toLowerCase();
        if (filenames.has(filename)) throw new Error('Save snapshot has colliding ' + label + ' filenames.');
        filenames.add(filename);
        if (label === 'world' && Object.prototype.hasOwnProperty.call(snapshot.farmLayouts, entity.id)) {
          const layout = snapshot.farmLayouts[entity.id];
          if (!layout || typeof layout !== 'object' || Array.isArray(layout)) throw new Error('Save snapshot has an invalid farm layout for ' + entity.id);
          const layoutName = farmLayoutFilename(entity.id).toLowerCase();
          if (layoutFilenames.has(layoutName)) throw new Error('Save snapshot has colliding farm-layout filenames.');
          layoutFilenames.add(layoutName);
        }
      }
    }
    return snapshot;
  }

  async function readFolderFarmLayouts(validWorldIds = null, { canonicalOnly = false } = {}) {
    const layouts = {};
    const corruptFiles = [];
    const backupFiles = []; // Noncanonical JSON filenames are recovery copies, never competing live layouts.
    const missingCanonicalBackups = []; // Prevent a folder with only version copies from silently yielding an empty farm.
    let dirHandle;
    try { dirHandle = await _handle.getDirectoryHandle(FARM_LAYOUTS_DIR); }
    catch (error) {
      if (error?.name === 'NotFoundError') return { layouts, corruptFiles, backupFiles, missingCanonicalBackups }; // Older saves legitimately lack this directory.
      throw new Error('Could not access farm-layouts save directory: ' + String(error?.message || error)); // A Google Drive access failure must never turn an existing farm into an empty one.
    }

    const backupsByWorld = new Map(); // Used after enumeration to tell harmless backups from missing canonical files.
    const canonicalNames = canonicalOnly && validWorldIds
      ? new Set([...validWorldIds].map(farmLayoutFilename)) : null; // On write checks, inspect only authoritative files, not gigabytes of numbered backups.
    for await (const [name, entry] of dirHandle.entries()) {
      if (entry.kind !== 'file' || !name.toLowerCase().endsWith('.json')) continue;
      if (canonicalNames && !canonicalNames.has(name)) continue; // Recovery copies are still fully scanned by folder import and diagnostics.
      try {
        const payload = JSON.parse(await (await entry.getFile()).text());
        if (!payload || typeof payload.worldId !== 'string' || !payload.worldId || !payload.layout || typeof payload.layout !== 'object' || Array.isArray(payload.layout)) {
          corruptFiles.push(name);
          continue;
        }
        if (name !== farmLayoutFilename(payload.worldId)) {
          backupFiles.push(name);
          if (!backupsByWorld.has(payload.worldId)) backupsByWorld.set(payload.worldId, []);
          backupsByWorld.get(payload.worldId).push(name);
          continue; // e.g. world_p6bt8ho6(3).json must not override world_p6bt8ho6.json.
        }
        if (Object.prototype.hasOwnProperty.call(layouts, payload.worldId)) {
          corruptFiles.push(name + ': duplicate canonical layout');
          continue;
        }
        if (!validWorldIds || validWorldIds.has(payload.worldId)) layouts[payload.worldId] = payload.layout; // Orphaned layouts are not part of this world's snapshot.
      } catch {
        corruptFiles.push(name);
      }
    }
    for (const [worldId, filenames] of backupsByWorld) {
      if ((!validWorldIds || validWorldIds.has(worldId)) && !Object.prototype.hasOwnProperty.call(layouts, worldId)) {
        missingCanonicalBackups.push(worldId + ': restore one copy as ' + farmLayoutFilename(worldId) + ' (found ' + filenames.join(', ') + ')');
      }
    }
    return { layouts, corruptFiles, backupFiles, missingCanonicalBackups };
  }

  async function writeFarmLayouts(meta, layouts, delta, next, work, exactRestore = false) {
    const dirHandle = await _handle.getDirectoryHandle(FARM_LAYOUTS_DIR, { create: true });
    const worldIds = new Set((meta?.worlds || []).map(world => String(world?.id || '')).filter(Boolean));
    const keep = new Set();
    let written = 0;

    for (const worldId of worldIds) {
      if (!Object.prototype.hasOwnProperty.call(layouts, worldId)) continue;
      const filename = farmLayoutFilename(worldId);
      keep.add(filename);
      await writeTrackedFile(dirHandle, FARM_LAYOUTS_DIR, filename, { worldId, layout: layouts[worldId] }, delta, next, work);
      written++;
    }

    // Only remove canonical layouts for worlds this folder previously owned.
    // Never parse every version-copy / recovery JSON on each autosave: a folder
    // containing many large "world(1).json" backups otherwise rereads them all.
    const oldWorldIds = (_lastKnownFolderMeta?.worlds || []).map(world => world?.id).filter(Boolean); // Last accepted folder snapshot, not arbitrary filenames.
    for (const oldId of oldWorldIds) {
      if (worldIds.has(String(oldId)) && !exactRestore) continue;
      const filename = farmLayoutFilename(oldId); // Known canonical name; versioned recovery copies are intentionally retained.
      if (keep.has(filename)) continue;
      try { await dirHandle.removeEntry(filename); } catch (error) {
        if (error?.name !== 'NotFoundError') throw error; // Unexpected disk errors still fail the canonical save.
      }
    }
    if (exactRestore) {
      // An interrupted save may have lost its old catalog. Remove recognizable canonical
      // layouts absent from the recovery snapshot, never independent version copies.
      for await (const [name, entry] of dirHandle.entries()) {
        if (entry.kind !== 'file' || !isEntityJson(name) || keep.has(name)) continue;
        let canonical = [...worldIds].some(id => farmLayoutFilename(id) === name);
        if (!canonical) {
          try {
            const payload = JSON.parse(await (await entry.getFile()).text());
            canonical = typeof payload?.worldId === 'string' && name === farmLayoutFilename(payload.worldId);
          } catch {} // Unidentifiable files are not ours to delete.
        }
        if (canonical) await dirHandle.removeEntry(name);
      }
    }
    return written;
  }

  function legacyEntityWriterProvenance(characters, worlds) {
    let latest = null; // Older folders keep portable device history only on individual characters/worlds.
    for (const entry of [...characters, ...worlds]) {
      const writer = entry?.[PROVENANCE_KEY];
      const writtenAt = Number(writer?.writtenAt);
      if (typeof writer?.lastWriterDeviceId !== 'string' || !writer.lastWriterDeviceId
        || !Number.isFinite(writtenAt) || writtenAt <= 0) continue;
      if (!latest || writtenAt > latest.writtenAt) latest = { ...writer, writtenAt };
    }
    return latest;
  }

  async function folderEntryExists(handle, name) {
    try { await handle.getFileHandle(name); return true; }
    catch (error) { if (error?.name === 'NotFoundError') return false; throw error; }
  }

  async function assertNoInterruptedDriveCommit() {
    if (await folderEntryExists(_handle, DRIVE_COMMIT_MARKER)) {
      const error = new Error('An interrupted or active browser Drive save was detected. Close other devices and use Save Recovery or inspect the Drive versions.');
      error.name = 'InterruptedDriveCommit';
      throw error;
    }
  }

  async function assertNoInterruptedNativeCommit() {
    if (await folderEntryExists(_handle, NATIVE_COMMIT_MARKER)) {
      const error = new Error('An interrupted or active native folder save was detected. Close other game sessions and use Save Recovery; canonical files may belong to different saves.');
      error.name = 'InterruptedNativeCommit';
      throw error;
    }
  }

  async function beginCanonicalCommit(restore = false) {
    if (_handle.beginDriveCommit) {
      await assertNoInterruptedNativeCommit();
      await _handle.beginDriveCommit(restore);
    } else {
      await assertNoInterruptedDriveCommit();
      if (!restore) await assertNoInterruptedNativeCommit();
      await writeJsonFile(_handle, NATIVE_COMMIT_MARKER, { version: 1, startedAt: Date.now() });
    }
  }

  async function finishCanonicalCommit() {
    if (_handle.finishDriveCommit) await _handle.finishDriveCommit();
    else await _handle.removeEntry(NATIVE_COMMIT_MARKER);
  }

  async function readManifestRaw() {
    try { return await (await (await _handle.getFileHandle(MANIFEST_FILE_NAME)).getFile()).text(); }
    catch (error) { if (error?.name === 'NotFoundError') return null; throw error; }
  }

  async function readFolderSnapshot() {
    const readHandle = _handle; // Reject a folder switch or completed publication during this read.
    await assertNoInterruptedDriveCommit();
    await assertNoInterruptedNativeCommit();
    const manifestBefore = await readManifestRaw();
    const characterRead = await readEntities(CHARACTERS_DIR); // Keeps unreadable canonical files visible to the caller instead of silently dropping them.
    const worldRead = await readEntities(WORLDS_DIR); // Same corruption tracking for worlds; missing a world can otherwise erase save selection.
    const characters = characterRead.entities;
    const worlds = worldRead.entities;
    const corruptEntityFiles = [...characterRead.corruptFiles, ...worldRead.corruptFiles]; // Used to block destructive folder-to-browser reconciliation.
    const farm = await readFolderFarmLayouts(new Set(worlds.map(world => world?.id).filter(Boolean)));
    let manifest = null;
    const manifestExists = manifestBefore !== null;
    try { if (manifestExists) manifest = JSON.parse(manifestBefore); }
    catch (error) { throw new Error('Could not read manifest.json: ' + String(error?.message || error)); }

    if (manifestExists) {
      const declaredCharacterCount = Number(manifest?.characterCount); // Manifest counts let interrupted/missing canonical files fail closed instead of looking like intentional deletions.
      const declaredWorldCount = Number(manifest?.worldCount); // Same protection for world files, including a file that vanished rather than merely becoming malformed.
      if (Number.isInteger(declaredCharacterCount) && declaredCharacterCount >= 0 && declaredCharacterCount !== characters.length) {
        corruptEntityFiles.push(`manifest.json: expected ${declaredCharacterCount} character file(s), found ${characters.length}`);
      }
      if (Number.isInteger(declaredWorldCount) && declaredWorldCount >= 0 && declaredWorldCount !== worlds.length) {
        corruptEntityFiles.push(`manifest.json: expected ${declaredWorldCount} world file(s), found ${worlds.length}`);
      }
    }

    const portableVersion = Number(manifest?.portableSaveVersion) || 1;
    const declaredFarmCount = Number(manifest?.farmLayoutCount); // Canonical manifest count detects deleted/renamed farm files even without backup copies.
    const knownWorldIds = new Set(worlds.map(world => world?.id).filter(Boolean)); // Only layouts belonging to saved worlds count toward manifest integrity.
    const declaredFarmIds = Array.isArray(manifest?.farmLayoutWorldIds) && manifest.farmLayoutWorldIds.every(id => typeof id === 'string' && knownWorldIds.has(id)) && new Set(manifest.farmLayoutWorldIds).size === manifest.farmLayoutWorldIds.length && manifest.farmLayoutWorldIds.length === declaredFarmCount ? new Set(manifest.farmLayoutWorldIds) : null; // Only trust a structurally consistent generation catalog.
    if (declaredFarmIds) {
      farm.missingCanonicalBackups = farm.missingCanonicalBackups.filter(message => declaredFarmIds.has(message.split(': restore one copy as ')[0]));
      for (const id of declaredFarmIds) if (!Object.prototype.hasOwnProperty.call(farm.layouts, id)) farm.missingCanonicalBackups.push('manifest.json: missing canonical farm layout for ' + id);
      for (const id of Object.keys(farm.layouts)) if (knownWorldIds.has(id) && !declaredFarmIds.has(id)) farm.corruptFiles.push('manifest.json: unexpected canonical farm layout for ' + id);
    }
    const actualFarmCount = Object.keys(farm.layouts).filter(id => knownWorldIds.has(id)).length; // Compared to the last completed folder-save manifest.
    if (portableVersion >= PORTABLE_SAVE_VERSION && Number.isInteger(declaredFarmCount) && declaredFarmCount > actualFarmCount) {
      farm.missingCanonicalBackups.push('manifest.json: expected ' + declaredFarmCount + ' canonical farm layout(s), found ' + actualFarmCount);
    }
    const hasPortableFarmLayouts = portableVersion >= PORTABLE_SAVE_VERSION || Object.keys(farm.layouts).length > 0;
    if (_handle.assertDriveUnchanged && !manifestExists && !characters.length && !worlds.length && await folderEntryExists(_handle, LEGACY_SAVE_FILE_NAME)) {
      throw new Error('This Drive folder contains an older single-file save. Back it up and migrate it with the original game before initializing the current format.');
    }
    await assertNoInterruptedDriveCommit(); // A concurrent browser publication may have started during the read.
    await assertNoInterruptedNativeCommit();
    const manifestAfter = await readManifestRaw();
    if (_handle !== readHandle || manifestAfter !== manifestBefore) throw new Error('The primary folder changed during the read. Retry after other saves finish.');
    return {
      manifestDigest: manifestBefore === null ? null : contentFingerprint(manifestBefore),
      exactFarmLayouts: portableVersion >= PORTABLE_SAVE_VERSION,
      exists: manifestExists || characters.length > 0 || worlds.length > 0 || corruptEntityFiles.length > 0,
      savedAt: Number(manifest?.savedAt) || 0,
      writerProvenance: manifest?.writerProvenance?.lastWriterDeviceId
        ? manifest.writerProvenance
        : legacyEntityWriterProvenance(characters, worlds), // Old folders are identified from their disk files, never a stale browser cache.
      hasPortableFarmLayouts,
      corruptEntityFiles,
      corruptFarmLayoutFiles: farm.corruptFiles,
      ignoredFarmLayoutBackupFiles: farm.backupFiles,
      missingCanonicalLayoutBackups: farm.missingCanonicalBackups,
      meta: {
        version: manifest?.version ?? 1,
        characters,
        worlds,
      },
      farmLayouts: farm.layouts,
    };
  }

  function canonicalCorruptionMessage(folder) {
    const files = folder?.corruptEntityFiles || []; // Canonical entity corruption is more severe than an optional farm-layout parse failure.
    if (!files.length) return '';
    return `Primary Save Folder contains unreadable character/world file(s): ${files.join('; ')}. The folder was not loaded so the browser save remains untouched; use Recovery before overwriting it.`;
  }

  async function readPrimarySnapshot() {
    if (_state !== 'ready' || !_handle) return null;
    const folder = await readFolderSnapshot(); // Current canonical folder state shown in recovery UI and preserved before restores.
    if (!folder.exists) return null;
    const corruption = canonicalCorruptionMessage(folder); // Prevent recovery baselines from treating a silently-skipped world/character as legitimate deletion.
    if (corruption) throw new Error(corruption);
    if (folder.corruptFarmLayoutFiles.length || folder.missingCanonicalLayoutBackups.length) throw new Error('Primary Save Folder contains incomplete or corrupt farm layouts: ' + [...folder.corruptFarmLayoutFiles, ...folder.missingCanonicalLayoutBackups].join('; '));
    return {
      savedAt: folder.savedAt || 0,
      snapshot: {
        snapshotVersion: 1,
        meta: folder.meta,
        farmLayouts: folder.farmLayouts,
      },
    };
  }

  async function inspectConnectedFolder() {
    if (_state !== 'ready' || !_handle) return null;
    let folder;
    try { folder = await readFolderSnapshot(); }
    catch (error) {
      if (!['InterruptedDriveCommit', 'InterruptedNativeCommit'].includes(error?.name)) throw error;
      _lastError = error.message; // Keep the folder connected for explicit checkpoint recovery, but never load mixed canonical files.
      _lastKnownFolderMeta = null;
      _lastManifestDigest = null;
      _lastKnownFarmLayoutFingerprint = null;
      _folderSupportsFarmLayouts = false;
      return null;
    }
    const validWorldIds = new Set((folder.meta.worlds || []).map(world => String(world?.id || '')).filter(Boolean));
    const canonicalCorruption = canonicalCorruptionMessage(folder); // Shown in diagnostics/settings while keeping the folder connected for deliberate recovery.
    _ignoredFarmLayoutBackupFiles = folder.ignoredFarmLayoutBackupFiles || []; // Visible through the mobile folder-save status.
    _folderSupportsFarmLayouts = !canonicalCorruption && !folder.missingCanonicalLayoutBackups?.length && folder.hasPortableFarmLayouts && folder.corruptFarmLayoutFiles.length === 0;
    _farmLayoutCount = Object.keys(folder.farmLayouts || {}).filter(worldId => validWorldIds.has(worldId)).length;
    _lastSyncedAt = folder.savedAt || 0;
    _lastError = canonicalCorruption || (folder.missingCanonicalLayoutBackups?.length
      ? `Canonical farm layout missing: ${folder.missingCanonicalLayoutBackups.join('; ')}`
      : folder.corruptFarmLayoutFiles.length
        ? `Skipped corrupt farm layout file(s): ${folder.corruptFarmLayoutFiles.join(', ')}.`
        : '');
    _lastManifestDigest = folder.manifestDigest;
    _lastKnownFolderMeta = folder.exists && !canonicalCorruption ? folder.meta : null;
    _lastKnownFolderProvenance = folder.exists && !canonicalCorruption ? folder.writerProvenance : null;
    if (_lastKnownFarmLayoutFingerprint === null && !folder.corruptFarmLayoutFiles.length && !folder.missingCanonicalLayoutBackups?.length) {
      _lastKnownFarmLayoutFingerprint = farmLayoutFingerprint(folder.farmLayouts); // Establish once; diagnostics must not silently bless a later external replacement.
    }
    return folder;
  }

  function farmLayoutFingerprint(layouts, fileState = null) {
    // Keep only compact, ordered fingerprints, not a second full-size JSON
    // mirror of every farm in memory between saves.
    const token=window.GameplayHitchRecorder?.beginActivity?.('save: farm layout fingerprint');
    try { return JSON.stringify(Object.keys(layouts || {}).filter(id => !fileState || fileState.has(fileKey(FARM_LAYOUTS_DIR, farmLayoutFilename(id)))).sort().map(id => {
      const entry = fileState?.get(fileKey(FARM_LAYOUTS_DIR, farmLayoutFilename(id)));
      const committedDigest = typeof entry === 'string' ? entry : entry?.digest; // Successful writer can reuse its already-calculated file digest.
      return [id, committedDigest || contentFingerprint(JSON.stringify({ worldId: id, layout: layouts[id] }))];
    })); } finally { window.GameplayHitchRecorder?.endActivity?.(token); }
  }

  function folderFarmLayoutsDiffer(folderMeta, browserLayouts, folderLayouts) {
    const validWorldIds = new Set((folderMeta?.worlds || []).map(world => String(world?.id || '')).filter(Boolean));
    for (const [worldId, folderLayout] of Object.entries(folderLayouts || {})) {
      if (!validWorldIds.has(worldId)) continue;
      if (!Object.prototype.hasOwnProperty.call(browserLayouts, worldId)) return true;
      if (JSON.stringify(browserLayouts[worldId]) !== JSON.stringify(folderLayout)) return true;
    }
    return false;
  }

  function checkpointIntegrityRisk(snapshot, options) {
    if (options.force) return null;
    const guard = window.HobunjiSaveCheckpoints?.evaluateSnapshotForFolderWrite; // Shared checkpoint heuristic blocks canonical writes before any folder file changes.
    if (typeof guard !== 'function') return null;
    try {
      const result = guard(snapshot, { automatic: !!options.automatic, recoveryKind: options.recoveryKind || 'auto', canonicalPayloadLength: options.canonicalPayloadLength });
      return result?.ok === false ? (result.warning || 'recovery checkpoint integrity guard rejected this save') : null;
    } catch (error) {
      return `recovery checkpoint integrity check failed: ${String(error?.message || error)}`;
    }
  }

  function uncheckpointedLockRegression(meta) {
    if (!_recoveryNeedsRefresh || !_lastKnownFolderMeta) return null;
    const latestByCharacter = new Map((meta.characters || []).filter(entry => entry?.id).map(entry => [String(entry.id), entry])); // New capture must retain the immediately durable lock penalty.
    for (const previous of _lastKnownFolderMeta.characters || []) {
      const latest = latestByCharacter.get(String(previous?.id));
      for (const [worldId, locks] of Object.entries(previous?.chestLockProgress || {})) {
        for (const [lockId, saved] of Object.entries(locks || {})) {
          if (saved?.version !== 2) continue; // All recorded lock penalties remain monotonic until the deferred recovery checkpoint finishes.
          const incoming = latest?.chestLockProgress?.[worldId]?.[lockId];
          if (incoming?.version !== 2 || Number(incoming.stage) < Number(saved.stage)
            || Number(incoming.misses) < Number(saved.misses)
            || !Number.isFinite(Number(incoming.stage)) || !Number.isFinite(Number(incoming.misses))) {
            return 'browser state is missing durable lock progress for ' + String(lockId);
          }
        }
      }
    }
    return null;
  }

  function requireReloadAfterImport() {
    if (window.__hobunjiGameStarted === true && window.HobunjiRuntimeSave?.isReady?.()) {
      _restorePendingReload = true;
      window.HobunjiSessionPersistenceStartupGuard?.suppressExitFlush?.('folder-restore');
    }
  }

  async function _syncNowImpl({ automatic = false, force = false, snapshot = null, recoveryKind = 'auto', reason = null } = {}) {
    if (_state !== 'ready' || !_handle) {
      if (_handle?.assertDriveUnchanged && !automatic) { _lastError = 'Google Drive is not connected. Reconnect before saving.'; _lastAction = 'save-error'; notify(); }
      return getStatus();
    }
    if (window.HobunjiOnboarding?.hasDamagedSaveSelection?.() && !(force && recoveryKind === 'restore')) {
      if (!automatic) {
        _lastError = 'Damaged browser saves require recovery or explicit isolation before writing the primary folder.';
        _lastAction = 'save-blocked-damaged-selection';
        notify({ refreshRecovery: false });
      }
      return getStatus();
    }
    if (_restorePendingReload && !(force && recoveryKind === 'restore')) {
      _lastError = 'Reload the restored game before saving again.';
      _lastAction = 'save-blocked-restore-reload';
      notify({ refreshRecovery: false });
      return getStatus();
    }
    if (automatic && !_autoSyncArmed) {
      if (snapshot) { _lastError = 'The primary folder is not armed; the requested snapshot was not written.'; _lastAction = 'autosync-blocked-unarmed'; }
      return getStatus();
    }
    const festivalPhase = window.HobunjiQuickSave?.festivalStatus?.().phase; // All folder transports share the same disposable-preview isolation.
    if (festivalPhase && festivalPhase !== 'idle' && festivalPhase !== 'restored') {
      _lastError = 'Exit Festival Test before saving to the primary folder.';
      _lastAction = 'save-blocked-festival-test';
      notify();
      return getStatus();
    }
    if (automatic && window.HobunjiAutosavePause?.isPaused?.()) { // Dev Companion autosave pause freezes the canonical folder; explicit saves still pass.
      window.HobunjiAutosavePause.noteBlocked?.('folder-autosync');
      return getStatus();
    }

    const wasArmed = _autoSyncArmed; // The first save that arms a folder still imports its recovery history.
    let publicationStarted = false; // Marker creation itself may fail after creating a disk entry.
    try {
      let capturedHere = false; // Only locally captured, detached snapshots can reuse their delta lengths for the incoming integrity check.
      const runtime = window.HobunjiRuntimeSave; // All ordinary folder writes, including timers and Settings, capture current gameplay without first writing browser storage.
      if (!snapshot && window.__hobunjiGameStarted === true && runtime?.isReady?.() && typeof runtime.captureSnapshot === 'function') {
        const captureToken=window.GameplayHitchRecorder?.beginActivity?.('save: capture live runtime');
        let captured;
        try {
          captured = _sliceYielding && typeof runtime.captureSnapshotBackground === 'function'
            ? await runtime.captureSnapshotBackground({ reason: reason || 'folder-sync', yieldWork: yieldSlice })
            : runtime.captureSnapshot({ reason: reason || 'folder-sync' });
        }
        finally { window.GameplayHitchRecorder?.endActivity?.(captureToken); } // Restore/import snapshots remain exact and bypass live capture.
        if (!captured?.ok || !captured.snapshot) throw new Error(captured?.error || 'Could not capture the live folder save.');
        snapshot = captured.snapshot;
        capturedHere = true;
      }
      const normalizeToken=window.GameplayHitchRecorder?.beginActivity?.('save: normalize snapshot');
      let saveSnapshot;
      try { saveSnapshot=normalizeSnapshot(snapshot || snapshotFromBrowser()); }
      finally { window.GameplayHitchRecorder?.endActivity?.(normalizeToken); } // Explicit manual/restore writes can pin the exact snapshot being committed.
      const meta = saveSnapshot.meta;
      const farmLayouts = saveSnapshot.farmLayouts;
      const missingLock = !force && uncheckpointedLockRegression(meta); // A browser quota failure must not undo a lock penalty already written to the primary folder.
      if (missingLock) {
        _lastDataLossRisk = missingLock;
        _lastError = 'Skipped folder save: ' + missingLock + '. Restore the pending character metadata or Load from Folder.';
        _lastAction = automatic ? 'autosync-blocked-lock-progress' : 'save-blocked-lock-progress';
        notify();
        return getStatus();
      }
      if (!_handle.beginDriveCommit) await assertNoInterruptedDriveCommit(); // Native writers must respect a browser's visible transaction marker.
      if (_handle.beginDriveCommit || !(force && recoveryKind === 'restore')) await assertNoInterruptedNativeCommit();
      const driveVerified = _handle.assertDriveUnchanged ? await _handle.assertDriveUnchanged() : false; // Verify every Drive revision before any canonical write.
      if (force) _committedFileState = null; // Forced recovery replaces bytes, never trusts stale incremental hashes.
      const delta = await prepareChangedFiles(meta, farmLayouts, capturedHere ? saveSnapshot : null); // Compare the captured live snapshot, not only browser cache keys.
      if (automatic && !force && recoveryKind === 'auto' && !_recoveryNeedsRefresh && delta && !delta.changed && !_lastError
        && (driveVerified || (await canonicalFilesUnmodified() && await farmLayoutFilesUnmodified()))) {
        _lastSaveWork = { written: 0, unchanged: delta.digests.size };
        _unchangedAutosavesSkipped++;
        _lastAction = 'autosync-skipped-unchanged';
        // Browser edits can arrive while the disk metadata checks await I/O.
        // Don't hide them by replacing the change poll baseline silently.
        const browserChangedWhileChecking = browserChangedSinceCapture(saveSnapshot);
        _lastObservedFingerprint = observeBrowserFingerprint(_folderSupportsFarmLayouts);
        if (browserChangedWhileChecking && _autoSyncArmed) {
          _lastBrowserMirrorWarning = 'Primary folder unchanged; newer browser changes made during the disk check were queued for saving.';
          scheduleChangeSync(); // Save the new data instead of treating the stale snapshot as the last version.
        }
        notify({ refreshRecovery: false });
        return getStatus(); // Do not churn manifest, canonical files, browser mirrors or recovery checkpoints.
      }

      if (!force) {
        if (!_handle.assertDriveUnchanged && !await nativeEntitiesUnmodified()) {
          _lastDataLossRisk = 'character or world files changed outside this game session';
          _lastError = 'Skipped folder save: ' + _lastDataLossRisk + '. Use Load from Folder or Save Recovery before saving.';
          _lastAction = automatic ? 'autosync-blocked-external-entities' : 'save-blocked-external-entities';
          notify();
          return getStatus();
        }
        const risk = describeDataLossRisk(_lastKnownFolderMeta, meta, capturedHere ? delta : null); // Caller-owned snapshots always remeasure their incoming entities.
        if (risk) {
          _lastDataLossRisk = risk;
          _lastError = `Skipped saving to the folder: this browser's save ${risk}. Save Now again to confirm the overwrite.`;
          _lastAction = automatic ? 'autosync-blocked-data-loss' : 'save-blocked-data-loss';
          notify();
          return getStatus();
        }
        if (_lastKnownFarmLayoutFingerprint !== null) {
          // Only a true no-op may use file timestamps. Any save that writes
          // bytes must compare the complete canonical farm content, including
          // same-size edits with preserved timestamps from external restores.
          const guardWorldIds = new Set([...(meta.worlds || []), ...(_lastKnownFolderMeta?.worlds || [])]
            .map(world => world?.id).filter(Boolean)); // Deleted worlds remain in the baseline until this write intentionally removes them.
          const disk = await readFolderFarmLayouts(guardWorldIds, { canonicalOnly: true });
          const diskFingerprint = farmLayoutFingerprint(disk.layouts);
          const incomingWorldIds = new Set((meta.worlds || []).map(world => world?.id).filter(Boolean)); // Worlds expected to survive this save.
          const missingIncomingLayouts = Object.keys(disk.layouts).filter(id =>
            incomingWorldIds.has(id) && !Object.prototype.hasOwnProperty.call(farmLayouts, id)); // Reject missing browser mirrors instead of advancing the manifest without the existing farm.
          if (missingIncomingLayouts.length) {
            _lastDataLossRisk = 'browser snapshot is missing the existing disk farm layout for ' + missingIncomingLayouts.join(', ');
            _lastError = 'Skipped folder save: ' + _lastDataLossRisk + '. Load from Folder or restore the missing layout before saving.';
            _lastAction = automatic ? 'autosync-blocked-missing-layout' : 'save-blocked-missing-layout';
            notify();
            return getStatus();
          }
          if (disk.corruptFiles.length || disk.missingCanonicalBackups.length || diskFingerprint !== _lastKnownFarmLayoutFingerprint) {
            _lastDataLossRisk = disk.corruptFiles.length
              ? 'farm-layout files on disk are unreadable'
              : disk.missingCanonicalBackups.length
                ? 'a canonical farm-layout filename is missing (only version copies remain)'
                : 'farm-layout files changed outside this game session';
            _lastError = 'Skipped folder save: ' + _lastDataLossRisk + '. Use Load from Folder to recover the new layout before saving.';
            _lastAction = automatic ? 'autosync-blocked-external-layout' : 'save-blocked-external-layout';
            notify();
            return getStatus();
          }
        }
        const checkpointRisk = checkpointIntegrityRisk(saveSnapshot, { automatic, force, recoveryKind, canonicalPayloadLength: delta?.canonicalPayloadLength }); // Farm-specific inventory/storage/livestock reset detection runs before canonical writes.
        if (checkpointRisk) {
          _lastDataLossRisk = checkpointRisk;
          _lastError = `Skipped saving to the folder: ${checkpointRisk}. Use recovery or force an intentional overwrite.`;
          _lastAction = automatic ? 'autosync-blocked-checkpoint-integrity' : 'save-blocked-checkpoint-integrity';
          notify();
          return getStatus();
        }
      }

      _lastDataLossRisk = null;
      publicationStarted = true;
      await beginCanonicalCommit(force && recoveryKind === 'restore'); // Both transports mark before changing canonical bytes.

      const nextFiles = new Map(); // The new per-file baseline is published only after the canonical commit succeeds.
      const work = { written: 0, unchanged: 0 }; // Last save's filesystem work, visible without developer tools.
      await writeEntities(CHARACTERS_DIR, meta.characters || [], 'nickname', delta, nextFiles, work);
      await writeEntities(WORLDS_DIR, meta.worlds || [], 'label', delta, nextFiles, work);
      const farmLayoutCount = await writeFarmLayouts(meta, farmLayouts, delta, nextFiles, work, force && recoveryKind === 'restore');


      // Custom pattern PNGs are stored outside character/world JSON. Mirror every
      // customMotifId referenced by the snapshot so connecting a folder after the
      // motif was authored still produces a complete portable save.
      _lastPatternMirror = null;
      const mirrorReferencedMotifs = window.MotifStore?.mirrorReferencedMotifs;
      if (typeof mirrorReferencedMotifs === 'function') {
        try {
          _lastPatternMirror = delta?.noReferencedMotifs
            ? { referenced: 0, mirrored: 0, missing: 0, failed: 0 }
            : await mirrorReferencedMotifs(meta);
        }
        catch (error) { _lastPatternMirror = { error: String(error?.message || error) }; }
      }

      await _handle.assertDriveUnchanged?.(); // Verify untouched files before publishing the manifest.
      const savedAt = Math.max(Date.now(), _lastSyncedAt + 1); // Distinct even for two publications within one millisecond.
      const committedWriter = writerProvenance(); // The manifest records farm-only saves without rewriting unrelated character/world JSON.
      const manifest = {
        version: meta.version ?? 1,
        portableSaveVersion: PORTABLE_SAVE_VERSION,
        recoverySaveVersion: RECOVERY_SAVE_VERSION,
        farmLayoutsIncluded: true,
        savedAt,
        writerProvenance: committedWriter,
        characterCount: (meta.characters || []).length,
        worldCount: (meta.worlds || []).length,
        farmLayoutCount,
        farmLayoutWorldIds: (meta.worlds || []).filter(world => world?.id && Object.prototype.hasOwnProperty.call(farmLayouts, world.id)).map(world => String(world.id)).sort(), // Distinguishes intentional omission from loss when backup copies survive.
      };
      await writeJsonFile(_handle, MANIFEST_FILE_NAME, manifest);
      if (!_handle.beginDriveCommit) { try { await _handle.removeEntry(LEGACY_SAVE_FILE_NAME); } catch {} } // Retain an older portable file when using Drive; it may contain independent recovery data.
      await finishCanonicalCommit(); // Remove the marker only after the entire canonical publication verifies.
      publicationStarted = false;
      _lastManifestDigest = contentFingerprint(JSON.stringify(manifest));
      _farmLayoutCount = farmLayoutCount;
      _lastKnownFarmLayoutFingerprint = farmLayoutFingerprint(farmLayouts, nextFiles);
      _folderSupportsFarmLayouts = true;

      _committedFileState = nextFiles;
      try { _lastManifestStamp = diskStamp(await (await _handle.getFileHandle(MANIFEST_FILE_NAME)).getFile()); }
      catch { _lastManifestStamp = null; }
      _lastSaveWork = work;
      _lastKnownFolderMeta = meta;
      _committedSizeBaselines.set(meta, nextFiles); // Publish sizes only after the canonical manifest commit succeeded.
      _lastKnownFolderProvenance = committedWriter;
      _lastSyncedAt = savedAt;
      _lastAction = automatic ? 'autosaved-browser-to-folder' : 'saved-browser-to-folder';
      _lastError = '';
      _lastBrowserMirrorWarning = '';
      if (recoveryKind === 'restore') requireReloadAfterImport();
      if (!automatic) startAutoSync();
      try {
        await yieldSlice(); // Wait BEFORE reading the live browser baseline; no async gap between comparison and mirror write.
        const browserChangedWhileWriting = browserChangedSinceCapture(saveSnapshot);
        if (browserChangedWhileWriting) {
          _lastBrowserMirrorWarning = 'Primary folder saved; newer browser changes made during the disk write were preserved.';
          if (_autoSyncArmed) scheduleChangeSync(); // The poll's new baseline below must not hide edits made during the disk write.
        } else {
          const mirrorToken=window.GameplayHitchRecorder?.beginActivity?.('save: apply browser mirror');
          try { window.HobunjiSaveSnapshot?.apply?.(saveSnapshot, { folderBacked: true }); }
          finally { window.GameplayHitchRecorder?.endActivity?.(mirrorToken); } // Refresh only the canonical browser cache after the durable disk commit.
        }
      } catch (mirrorError) {
        _lastBrowserMirrorWarning = `Primary folder saved; browser cache could not be updated: ${String(mirrorError?.message || mirrorError)}`;
      }
      delete saveSnapshot.browserBaselineFingerprint; // Release legacy adapter guard before recording recovery history.
      delete saveSnapshot.browserBaselineParts; // Transient raw baseline must never remain pinned in a recovery checkpoint.
      delete saveSnapshot.browserBaselineRevision;
      _lastObservedFingerprint = observeBrowserFingerprint(true); // Optional browser bookkeeping cannot change the success of the completed disk commit.

      const checkpointWriter = window.HobunjiSaveCheckpoints?.onFolderSnapshotWritten; // Recovery history advances only after the canonical folder write succeeds.
      if (typeof checkpointWriter === 'function') {
        try {
          await yieldSlice();
          await checkpointWriter(saveSnapshot, { automatic, savedAt, recoveryKind, reason });
          _recoveryNeedsRefresh = false; // Full recovery was committed; small lock-progress changes no longer need catch-up.
        } catch (checkpointError) {
          _lastError = `Primary folder save succeeded, but recovery history could not be updated: ${String(checkpointError?.message || checkpointError)}`;
          _lastAction = automatic ? 'autosaved-primary-recovery-error' : 'saved-primary-recovery-error';
        }
      } else {
        _recoveryNeedsRefresh = false; // The recovery manager is optional in isolated tests and early startup.
      }

    } catch (error) {
      _committedFileState = null; // A partial file write cannot authorize later no-op saves.
      _lastManifestStamp = null;
      _lastError = String(error?.message || error);
      _lastAction = 'save-error';
      if (publicationStarted || error?.name === 'InterruptedNativeCommit') stopAutoSync();
      if (_handle?.assertDriveUnchanged) {
        stopAutoSync(); // Never repeatedly retry remote conflicts or partial writes.
        _handle.invalidateIncompleteDriveCommit?.();
        if (!_handle.driveAuthorized) _state = 'needs-permission';
      }
    }
    // The checkpoint writer already mirrored the affected slots. Reconcile the full history
    // when a folder is first armed, a restore completes, or a write may have failed.
    notify({ refreshRecovery: !wasArmed || recoveryKind === 'restore' || Boolean(_lastError) });
    return getStatus();
  }

  function isBackgroundSave(options) {
    return options.automatic === true && options.recoveryKind !== 'mapChange'
      && (!options.reason || options.reason === 'folder-timer' || options.reason === 'folder-change')
      && !(typeof document !== 'undefined' && document.hidden);
  }

  async function syncNow(options = {}) {
    const background = isBackgroundSave(options); // Lifecycle saves supersede the extra scheduling delays, not the disk transaction.
    if (!background) {
      _sliceYielding = false;
      _sliceController?.abort();
    }
    if (options.automatic === true && !options.snapshot) {
      if (background) return _urgentAutoPromise || _syncPromise || startSync(options);
      if (_urgentAutoPromise) return _urgentAutoPromise;
      _urgentAutoPromise = startSync(options, _autoSyncEpoch).finally(() => { _urgentAutoPromise = null; });
      return _urgentAutoPromise;
    }
    return startSync(options);
  }

  async function startSync(options, expectedEpoch = null) {
    while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise);
    if (expectedEpoch !== null && expectedEpoch !== _autoSyncEpoch) return getStatus(); // A lifecycle request must not migrate to a new folder/arming session. // Explicit saves and pinned travel/restore snapshots must each commit after every older writer, including another waiter.
    _syncPromise = _syncNowImplSliced(options).finally(() => { _syncPromise = null; });
    return _syncPromise;
  }

  async function _syncNowImplSliced(options) {
    _sliceYielding = isBackgroundSave(options); // Travel, hidden-page, quit and explicit saves never wait for frame headroom.
    _sliceController = _sliceYielding && typeof window.AbortController === 'function' ? new window.AbortController() : null;
    _sliceBudgetMs = Math.max(1, Math.min(SLICE_BUDGET_MS, Number(options.idleBudget) || SLICE_BUDGET_MS));
    _sliceStartedAt = sliceNow();
    _sliceDeadline = _sliceStartedAt + 2000;
    window.GameplayHitchRecorder?.noteActivity?.('save: folder sync start');
    try { return await _syncNowImpl(options); }
    finally { _sliceYielding = false; _sliceController = null; window.GameplayHitchRecorder?.noteActivity?.('save: folder sync finish'); }
  }

  async function syncSnapshot(snapshot, options = {}) {
    return syncNow({ ...options, snapshot });
  }
  // The first miss in a lock only modifies one character field. Persist it
  // independently of huge farm layouts and recovery JSON while retaining a
  // full recovery refresh on the next normal autosave. The disk character is
  // read and checked against its last committed fingerprint before patching;
  // unrelated character, world, and farm data are never replaced.
  function canSaveLockProgress(characterId) {
    if (_restorePendingReload || _state !== 'ready' || !_autoSyncArmed || !_handle || !_committedFileState || !_lastManifestStamp || !_lastKnownFolderMeta) return false;
    const current = _lastKnownFolderMeta.characters?.find(character => String(character?.id) === String(characterId)); // Authoritative filename and character identity for the fast write.
    return !!current && _committedFileState.has(fileKey(CHARACTERS_DIR, slugify(current.nickname) + '-' + current.id + '.json'));
  }

  async function _saveLockProgressImpl({ characterId, worldId, lockId, record }) {
    let publicationStarted = false; // Any failed targeted publication leaves its journal for explicit recovery.
    try {
      if (!canSaveLockProgress(characterId)) throw new Error('Fast lock progress save has no verified folder baseline. Use the full save.');
      await _handle.assertDriveUnchanged?.();
      const profile = window.__hobunjiPlayerProfile; // Prevent an in-flight lock modal from changing another character after a world switch.
      if (String(profile?.characterId) !== String(characterId) || String(profile?.worldId) !== String(worldId)) {
        throw new Error('Lock progress save belongs to another active character or world.');
      }
      if (!(_lastKnownFolderMeta.worlds || []).some(world => String(world?.id) === String(worldId))) {
        throw new Error('Lock progress world does not exist in the committed folder.');
      }
      if (typeof worldId !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(worldId)
        || typeof lockId !== 'string' || !lockId || lockId.length > 1024
        || ['__proto__', 'prototype', 'constructor'].includes(lockId)
        || typeof record !== 'object' || !record || Array.isArray(record)
        || record.version !== 2 || record.folderUnsynced !== true || !Number.isInteger(record.stage)) {
        throw new Error('Lock progress record is invalid.');
      }
      const safeRecord = JSON.parse(JSON.stringify(record)); // Detached tiny payload cannot change during asynchronous folder I/O.
      safeRecord.folderUnsynced = false; // A completed canonical character-file write is sufficient to acknowledge this specific lock penalty after reload.
      const known = _lastKnownFolderMeta.characters.find(character => String(character?.id) === String(characterId)); // Same character catalog used to construct the canonical filename.
      const filename = slugify(known.nickname) + '-' + known.id + '.json';
      const key = fileKey(CHARACTERS_DIR, filename);
      const old = _committedFileState.get(key); // Prior successful canonical character write; required for external edit detection.
      const manifestHandle = await _handle.getFileHandle(MANIFEST_FILE_NAME);
      if (!sameDiskStamp(_lastManifestStamp, diskStamp(await manifestHandle.getFile())) || contentFingerprint(await readManifestRaw()) !== _lastManifestDigest) {
        throw new Error('Primary save manifest changed outside this session. Load from Folder before saving lock progress.');
      }
      const dir = await _handle.getDirectoryHandle(CHARACTERS_DIR);
      const handle = await dir.getFileHandle(filename);
      const diskRaw = await (await handle.getFile()).text();
      if (contentFingerprint(diskRaw) !== old?.digest) {
        throw new Error('Character save changed outside this session. Load from Folder before saving lock progress.');
      }
      const character = JSON.parse(diskRaw); // Patch the true disk copy, never the potentially stale browser character.
      if (String(character?.id) !== String(characterId)) throw new Error('Primary folder character id mismatch.');
      const locks = character.chestLockProgress;
      if (locks !== undefined && (!locks || typeof locks !== 'object' || Array.isArray(locks))) {
        throw new Error('Character lock progress is malformed.');
      }
      character.chestLockProgress ||= {};
      const worldLocks = character.chestLockProgress[worldId];
      if (worldLocks !== undefined && (!worldLocks || typeof worldLocks !== 'object' || Array.isArray(worldLocks))) {
        throw new Error('Character world lock progress is malformed.');
      }
      character.chestLockProgress[worldId] ||= {};
      character.chestLockProgress[worldId][lockId] = safeRecord;
      const raw = JSON.stringify(character); // One character, not the farm, its backups or rolling recovery snapshots.
      publicationStarted = true;
      await beginCanonicalCommit(); // The targeted character+manifest write is also a multi-file commit.
      const writable = await handle.createWritable();
      await writable.write(raw);
      await writable.close();
      const stamp = diskStamp(await handle.getFile());
      await _handle.assertDriveUnchanged?.();
      const manifest = await readJsonFile(_handle, MANIFEST_FILE_NAME);
      if (!manifest || Number(manifest.savedAt) !== _lastSyncedAt) {
        throw new Error('Primary save manifest is inconsistent after the lock progress write.');
      }
      const savedAt = Math.max(Date.now(), _lastSyncedAt + 1); // Lock acknowledgements must advance even when two writes finish in the same millisecond.
      const committedWriter = writerProvenance() || manifest.writerProvenance || null; // Targeted lock commits also advance last-writer metadata.
      const nextManifest = { ...manifest, savedAt, writerProvenance: committedWriter }; // Exact bytes used by subsequent external-change checks.
      await writeJsonFile(_handle, MANIFEST_FILE_NAME, nextManifest);
      await finishCanonicalCommit();
      publicationStarted = false;
      const manifestStamp = diskStamp(await (await _handle.getFileHandle(MANIFEST_FILE_NAME)).getFile());
      _committedFileState = new Map(_committedFileState); // Publish the new character fingerprint only after both canonical writes succeed.
      _committedFileState.set(key, { digest: contentFingerprint(raw), stamp });
      _lastKnownFolderMeta = {
        ..._lastKnownFolderMeta,
        characters: _lastKnownFolderMeta.characters.map(entry => String(entry?.id) === String(characterId) ? character : entry),
      }; // Future ordinary saves compare against the actual patched on-disk character.
      _lastManifestStamp = manifestStamp;
      _lastManifestDigest = contentFingerprint(JSON.stringify(nextManifest));
      _lastKnownFolderProvenance = committedWriter;
      _lastSyncedAt = savedAt;
      _lastSaveWork = { written: 1, unchanged: Math.max(0, _committedFileState.size - 1) };
      _recoveryNeedsRefresh = true; // The regular timer upgrades this tiny durable commit to a complete recoverable checkpoint.
      _lastDataLossRisk = null;
      _lastError = '';
      _lastAction = 'autosaved-lock-progress';
    } catch (error) {
      if (publicationStarted) stopAutoSync();
      _committedFileState = null; // Even a partial write cannot be treated as a verified incremental baseline.
      _lastManifestStamp = null;
      _lastError = String(error?.message || error);
      _lastAction = 'save-error';
      if (error?.name === 'InterruptedNativeCommit') stopAutoSync();
      if (_handle?.assertDriveUnchanged) {
        stopAutoSync(); // Never repeatedly retry remote conflicts or partial writes.
        _handle.invalidateIncompleteDriveCommit?.();
        if (!_handle.driveAuthorized) _state = 'needs-permission';
      }
    }
    notify({ refreshRecovery: Boolean(_lastError) }); // This targeted write changes no recovery checkpoint.
    return getStatus();
  }

  async function saveLockProgress(details) {
    while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); // Serialize against saves and imports.
    _syncPromise = _saveLockProgressImpl(details).finally(() => { _syncPromise = null; });
    return _syncPromise;
  }


  function reloadAfterFolderRestore() {
    setTimeout(() => location.reload(), 0);
  }

  function reconcileConnectedFolder(options = {}) {
    if (_reconcilePromise) return _reconcilePromise;
    _reconcilePromise = Promise.resolve().then(() => reconcileConnectedFolderImpl(options)).finally(() => { _reconcilePromise = null; });
    return _reconcilePromise;
  }

  async function reconcileConnectedFolderImpl({ reloadIfChanged = true } = {}) {
    if (_state !== 'ready' || !_handle) {
      return { ok: false, action: 'not-ready', changed: false, message: 'No local save folder connected.' };
    }

    try {
      stopAutoSync();
      while (_syncPromise) await _syncPromise;
      stopAutoSync(); // An explicit writer may have rearmed autosync during the drain.
      _committedFileState = null; // Invalidate only after the previous writer has finished.
      _lastManifestStamp = null;
      if (_handle.beginDriveLoad) await _handle.beginDriveLoad(); // Capture a remote version baseline before the explicit import.
      const folder = await readFolderSnapshot();
      if (!folder.exists) {
        await _handle.finishDriveLoad?.(); // Empty folder initialization is an explicit user choice.
        _lastAction = 'initialized-empty-folder';
        const status = await _syncNowImplSliced({ automatic: false }); // This reconciliation owns the exclusive operation; avoid waiting on itself.
        return {
          ok: !status.lastError,
          action: _lastAction,
          changed: false,
          message: status.lastError ? status.lastError : 'Initialized the empty folder from this browser save.',
        };
      }

      const canonicalCorruption = canonicalCorruptionMessage(folder); // Never convert a parse failure into an apparent deleted character/world during import.
      if (canonicalCorruption) {
        stopAutoSync();
        _lastKnownFolderMeta = null;
        _lastError = canonicalCorruption;
        _lastAction = 'load-blocked-corrupt-canonical';
        notify();
        return {
          ok: false,
          action: _lastAction,
          changed: false,
          message: canonicalCorruption,
          corruptEntityFiles: [...folder.corruptEntityFiles],
        };
      }

      if (folder.missingCanonicalLayoutBackups?.length) {
        stopAutoSync();
        _lastError = 'Cannot load farm from version copies alone: ' + folder.missingCanonicalLayoutBackups.join('; ');
        _lastAction = 'load-blocked-missing-canonical-layout';
        notify();
        return { ok: false, action: _lastAction, changed: false, message: _lastError };
      }

      _ignoredFarmLayoutBackupFiles = folder.ignoredFarmLayoutBackupFiles || []; // Show ignored copies in the mobile save diagnostics.
      if (folder.corruptFarmLayoutFiles.length) throw new Error('Canonical farm files are corrupt. Recover them before writing.');
      await _handle.finishDriveLoad?.(); // Reject changes made during the folder read before importing or arming autosync.
      const browserMeta = readBrowserMeta();
      const browserLayouts = readBrowserFarmLayouts(browserMeta, false);
      const metaChanged = !browserMeta || !saveMetaMatches(browserMeta, folder.meta);
      const oldWorldIds = (browserMeta?.worlds || []).map(world => String(world?.id || '')).filter(Boolean); // Include unreadable and staged-only layout entries.
      const layoutsChanged = folderFarmLayoutsDiffer(folder.meta, browserLayouts, folder.farmLayouts)
        || (folder.exactFarmLayouts && oldWorldIds.some(id => localStorage.getItem(farmLayoutKey(id)) !== null && !Object.prototype.hasOwnProperty.call(folder.farmLayouts, id)));
      const changed = metaChanged || layoutsChanged;

      _lastKnownFolderMeta = folder.meta;
      _lastManifestDigest = folder.manifestDigest;
      _lastKnownFolderProvenance = folder.writerProvenance;
      const validWorldIds = new Set((folder.meta.worlds || []).map(world => String(world?.id || '')).filter(Boolean));
      const importSnapshot = () => { // Disk-backed imports must remain loadable even when their browser mirror cannot fit.
        localStorage.setItem(SAVE_META_KEY, JSON.stringify(folder.meta));
        for (const id of oldWorldIds) {
          if (!validWorldIds.has(id) || (folder.exactFarmLayouts && !Object.prototype.hasOwnProperty.call(folder.farmLayouts, id))) localStorage.removeItem(farmLayoutKey(id));
        }
        for (const [worldId, layout] of Object.entries(folder.farmLayouts || {})) {
          if (!validWorldIds.has(worldId)) continue;
          localStorage.setItem(farmLayoutKey(worldId), JSON.stringify(layout));
        }
      };
      if (window.HobunjiStorageQuota?.importFolderSnapshot) window.HobunjiStorageQuota.importFolderSnapshot(importSnapshot);
      else importSnapshot();

      _folderSupportsFarmLayouts = folder.hasPortableFarmLayouts && folder.corruptFarmLayoutFiles.length === 0;
      _farmLayoutCount = Object.keys(folder.farmLayouts || {}).filter(worldId => validWorldIds.has(worldId)).length;
      if (!folder.corruptFarmLayoutFiles.length) _lastKnownFarmLayoutFingerprint = farmLayoutFingerprint(folder.farmLayouts); // An explicit folder load accepts the restored disk version.
      _lastSyncedAt = folder.savedAt || Date.now();
      _lastError = folder.corruptFarmLayoutFiles.length
        ? `Skipped corrupt farm layout file(s): ${folder.corruptFarmLayoutFiles.join(', ')}. Save Now only if this browser has the correct farm.`
        : '';
      _lastAction = changed
        ? 'loaded-folder-to-browser'
        : (_folderSupportsFarmLayouts ? 'folder-already-current' : 'legacy-folder-missing-farm-layouts');
      _lastObservedFingerprint = browserFingerprint(_folderSupportsFarmLayouts);
      requireReloadAfterImport(); // Even matching browser bytes can differ from the unsaved live runtime.
      startAutoSync(); // Keep folder quota staging available; the reload gate blocks actual writes.
      notify();

      if (changed && reloadIfChanged) {
        if (window.__hobunjiGameStarted === true) window.HobunjiSessionPersistenceStartupGuard?.suppressExitFlush?.('folder-restore');
        reloadAfterFolderRestore();
      }
      return {
        ok: true,
        action: _lastAction,
        changed,
        reloadScheduled: changed && reloadIfChanged,
        needsFarmLayoutUpgrade: !_folderSupportsFarmLayouts,
        message: changed
          ? `Loaded ${folder.meta.characters.length} character(s), ${folder.meta.worlds.length} world(s), and ${_farmLayoutCount} farm layout(s) from the local folder.`
          : (_folderSupportsFarmLayouts
            ? 'The browser save already matches the local folder.'
            : 'Characters/worlds match, but this older folder has no portable farm layouts yet. Use Save Now on the device with the correct farm.'),
      };
    } catch (error) {
      _lastError = String(error?.message || error);
      _lastAction = 'reconcile-error';
      if (_handle?.beginDriveLoad) { _handle.invalidateDriveBaseline(); stopAutoSync(); if (!_handle.driveAuthorized) _state = 'needs-permission'; }
      notify();
      return {
        ok: false,
        action: _lastAction,
        changed: false,
        message: 'Could not reconcile the local save folder: ' + _lastError,
      };
    }
  }

  async function init() {
    if (!isSupported()) {
      _state = 'unsupported';
      _lastAction = 'unsupported';
      notify();
      return;
    }

    try {
      const saved = await idbGet(HANDLE_KEY);
      if (!saved) {
        _state = 'not-configured';
        _lastAction = 'not-configured';
        notify();
        return;
      }

      _handle = saved;
      _recoveryHandleFresh = false;
      _state = (await ensurePermission(_handle, false)) ? 'ready' : 'needs-permission';
      if (_state === 'ready') {
        await inspectConnectedFolder();
        _lastAction = 'remembered-folder-ready-awaiting-choice';
        stopAutoSync();
      } else {
        _lastAction = 'permission-needed';
      }
    } catch (error) {
      _state = 'error';
      _lastError = String(error?.message || error);
      _lastAction = 'init-error';
    }
    notify();
  }

  async function hasEntry(dirHandle, method, name) {
    try { await dirHandle[method](name); return true; }
    // An unreadable entry counts as present: inspection then reports it instead of starting a new save beside it.
    catch (error) { return error?.name !== 'NotFoundError' && error?.name !== 'TypeMismatchError'; }
  }

  // Maps the picked directory to the one that holds the save. A folder that
  // already is a save (or is our subfolder) is used as picked; anything else
  // gets SAVE_SUBFOLDER inside it. Browser Drive resolves this in its own dialog.
  async function resolveSaveDirectory(picked, { create = true } = {}) {
    if (picked.assertDriveUnchanged || picked.name === SAVE_SUBFOLDER) return picked;
    for (const name of [MANIFEST_FILE_NAME, LEGACY_SAVE_FILE_NAME, NATIVE_COMMIT_MARKER, DRIVE_COMMIT_MARKER]) {
      if (await hasEntry(picked, 'getFileHandle', name)) return picked;
    }
    for (const name of [CHARACTERS_DIR, WORLDS_DIR, FARM_LAYOUTS_DIR, RECOVERY_DIR]) {
      if (await hasEntry(picked, 'getDirectoryHandle', name)) return picked;
    }
    if (!create && !(await hasEntry(picked, 'getDirectoryHandle', SAVE_SUBFOLDER))) return picked;
    return picked.getDirectoryHandle(SAVE_SUBFOLDER, { create });
  }

  // Persist a user-selected directory only after the old writer has drained.
  // Never redirect an in-flight autosave to a different physical directory.
  async function rememberSelectedFolder(handle) {
    const wasArmed = _autoSyncArmed; // Restores the original autosync if IndexedDB cannot remember the new handle.
    stopAutoSync();
    try {
      while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); // Finish imports and writes on the original handle.
      stopAutoSync(); // An explicit writer may have rearmed autosync while finishing.
      await idbSet(HANDLE_KEY, handle);
    } catch (error) {
      if (wasArmed && _state === 'ready' && _handle) startAutoSync(); // A failed switch must not disable the old folder's autosync.
      throw error;
    }
    _handle = handle; // No filesystem writer is active, and the handle is durably remembered.
    _committedFileState = null; // File fingerprints from the old directory cannot authorize no-op saves here.
    _lastManifestStamp = null; // The new directory must verify its own manifest.
    _lastManifestDigest = null;
  }

  // Picking/changing a folder only establishes access. If the folder is empty,
  // Save Now is still the explicit operation that initializes it.
  async function chooseFolder() {
    if (!isSupported()) return getStatus();
    const previouslyArmed = _autoSyncArmed; // Cancellation re-arms the original folder only when no new root was selected.
    let pickerCompleted = false; // Distinguishes a canceled Windows picker from a later IndexedDB/inspection failure.
    let switchCommitted = false; // Determines whether a failed inspection belongs to the newly remembered directory.
    stopAutoSync(); // Native Android Drive selection can commit the root before its picker Promise resolves.
    try {
      while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); // Finish imports and writers before opening the chooser.
      stopAutoSync(); // A writer finishing during the drain must not re-arm the previous root.
      const picked = await (window.HobunjiBrowserDrive?.isSupported?.() ? window.HobunjiBrowserDrive.pickFolder() : window.showDirectoryPicker({ mode: 'readwrite' }));
      const handle = await resolveSaveDirectory(picked); // Failing here leaves the previous folder selected and re-armed.
      pickerCompleted = true;
      await rememberSelectedFolder(handle);
      switchCommitted = true;
      _state = 'ready';
      _lastError = '';
      _lastDataLossRisk = null;
      _lastKnownFolderMeta = null; // A newly picked folder has no relation to any previous baseline.
      _lastKnownFolderProvenance = null; // A different folder has its own latest-writer history.
      _lastKnownFarmLayoutFingerprint = null; // The new folder needs its own independent layout baseline.
      _ignoredFarmLayoutBackupFiles = []; // Clear the previous folder's version-copy diagnostics.
      _recoveryHandleFresh = true;
      await inspectConnectedFolder();
      _lastAction = 'folder-chosen-awaiting-choice';
      notify();
    } catch (error) {
      if (!pickerCompleted && previouslyArmed && _state === 'ready' && _handle) {
        startAutoSync(); // Cancelled or failed before selecting a new native root; old folder is still safe.
      }
      if (!pickerCompleted && error?.name === 'AbortError') {
        // Chromium uses AbortError for both Cancel and a restricted path denial.
        // No handle was changed and a previously armed folder remains writable.
        _lastError = 'Folder picker canceled or blocked access: ' + String(error?.message || 'No further reason supplied.') +
          ' If you selected a folder, choose the game-save directory itself rather than the Google Drive root.';
        _lastAction = 'folder-picker-aborted';
      } else {
        if (switchCommitted) _state = 'error'; // The selected folder was remembered but could not be inspected.
        _lastError = String(error?.message || error);
        _lastAction = 'choose-error'; // A failed picker or persistence attempt must never be mistaken for an old ready folder.
      }
      notify();
    }
    return getStatus();
  }

  const changeFolder = chooseFolder;

  async function chooseRecoveryFolder() {
    if (!isSupported()) return getStatus();
    const previousHandle = _handle; // Retained if recovery folder re-selection fails.
    const previousState = _state; // A canceled picker leaves the old primary folder state intact.
    const previouslyArmed = _autoSyncArmed; // Keep the original folder's writer paused while changing the recovery root.
    let pickerCompleted = false; // IndexedDB failures must not look like the user canceled the native picker.
    stopAutoSync();
    try {
      while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); // Native Drive picker may replace the selected root.
      stopAutoSync();
      const picked = await (window.HobunjiBrowserDrive?.isSupported?.() ? window.HobunjiBrowserDrive.pickFolder() : window.showDirectoryPicker({ mode: 'readwrite' })); // Same native picker invocation as normal selection.
      const handle = await resolveSaveDirectory(picked, { create: false }); // Recovery finds an existing save subfolder but never creates one.
      pickerCompleted = true;
      await rememberSelectedFolder(handle);
      _state = 'ready';
      _lastError = '';
      _lastDataLossRisk = null;
      _lastKnownFolderMeta = null; // Recovery re-selection intentionally does not inspect canonical files.
      _lastKnownFolderProvenance = null;
      _lastKnownFarmLayoutFingerprint = null; // Switching folders must not compare different directories.
      _ignoredFarmLayoutBackupFiles = []; // Recompute version-copy diagnostics for this directory.
      _recoveryHandleFresh = true;
      _lastAction = 'recovery-folder-reselected';
      notify();
    } catch (error) {
      _handle = previousHandle;
      _state = previousState;
      _recoveryHandleFresh = false;
      if (!pickerCompleted && previouslyArmed && _state === 'ready' && _handle) startAutoSync();
      if (!pickerCompleted && error?.name === 'AbortError') {
        _lastError = 'Recovery folder selection canceled or blocked: ' + String(error?.message || error);
        _lastAction = 'recovery-folder-reselect-cancelled';
      } else {
        _lastError = String(error?.message || error);
        _lastAction = 'recovery-folder-reselect-error';
      }
      notify();
    }
    return getStatus();
  }

  // Reconnect is deliberately NON-DESTRUCTIVE. It only restores permission and
  // inspects the folder. It does not import, export, start autosync, or reload.
  // This keeps the current in-browser farm intact until the player chooses
  // Save Now (browser -> folder) or Load from Folder (folder -> browser).
  async function reconnect() {
    if (!_handle) return chooseFolder();
    try {
      stopAutoSync(); while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); stopAutoSync();
      const granted = await ensurePermission(_handle, true);
      _state = granted ? 'ready' : 'needs-permission';
      stopAutoSync();
      _committedFileState = null; // Reconnection may follow external changes during a permissions gap.
      _lastManifestStamp = null;
      if (granted) {
        await inspectConnectedFolder();
        _lastAction = 'permission-restored-awaiting-choice';
      } else {
        _lastAction = 'permission-needed';
      }
    } catch (error) {
      _state = 'error';
      _lastError = String(error?.message || error);
      _lastAction = 'reconnect-error';
    }
    notify();
    return getStatus();
  }

  async function prepareDriveRecovery() {
    if (_state !== 'ready' || !_handle) return;
    stopAutoSync();
    while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise);
    stopAutoSync();
    if (!_handle.beginDriveLoad) return; // Native recovery also drains any active writer before taking its rollback copy.
    await _handle.beginDriveLoad(true);
    await _handle.finishDriveLoad(); // Explicit recovery accepts a fresh baseline, never an automatic retry.
  }

  async function forget() {
    stopAutoSync();
    while (_reconcilePromise || _syncPromise) await (_reconcilePromise || _syncPromise); // Do not clear a handle while an import or writer uses it.
    stopAutoSync();
    _handle = null;
    _state = 'not-configured';
    _lastError = '';
    _lastSyncedAt = 0;
    _lastAction = 'forgot-folder';
    _farmLayoutCount = 0;
    _folderSupportsFarmLayouts = false;
    _lastObservedFingerprint = null;
    _lastKnownFolderMeta = null;
    _lastKnownFolderProvenance = null;
    _lastKnownFarmLayoutFingerprint = null;
    _committedFileState = null;
    _lastManifestStamp = null;
    _lastManifestDigest = null;
    _lastSaveWork = { written: 0, unchanged: 0 };
    _ignoredFarmLayoutBackupFiles = [];
    _lastDataLossRisk = null;
    _lastPatternMirror = null;
    _recoveryHandleFresh = false;
    try { await idbDelete(HANDLE_KEY); } catch {}
    notify();
    return getStatus();
  }

  async function loadFromFolder() {
    const result = await reconcileConnectedFolder({ reloadIfChanged: false });
    if (!result.ok) return result;
    if (result.action === 'initialized-empty-folder') {
      return { ok: false, message: 'This folder was empty, so there was nothing to load.' };
    }
    return {
      ...result,
      ok: true,
      message: result.changed ? result.message + ' Reload the page to apply it.' : result.message,
    };
  }

  window.addEventListener('beforeunload', () => {
    if (_state === 'ready' && _autoSyncArmed) syncNow({ automatic: true, reason: 'folder-unload' });
  });

  window.LocalSaveFolder = {
    isSupported,
    getStatus,
    onChange,
    chooseFolder,
    changeFolder,
    chooseRecoveryFolder,
    reconnect,
    forget,
    syncNow,
    syncSnapshot,
    canSaveLockProgress,
    saveLockProgress,
    loadFromFolder,
    reconcileConnectedFolder,
    readPrimarySnapshot,
    prepareDriveRecovery,
    readRecoveryCheckpoint,
    readRecoveryCheckpoints,
    writeRecoveryCheckpoint,
    mirrorPatternFile,
    readPatternFile,
    deletePatternFile,
  };

  // Mobile-accessible debug surface: inspect current persistence state without DevTools.
  window.__hobunjiLocalSaveDebug = {
    status: () => getStatus(),
    inspect: async () => {
      try {
        const folder = _state === 'ready' && _handle ? await readFolderSnapshot() : null; // Diagnostics never adopt an external save as the trusted write baseline.
        const recovery = await readRecoveryCheckpoints(); // Folder recovery slots are included so mobile diagnosis can confirm they exist without DevTools.
        return { status: getStatus(), folder, recovery };
      } catch (error) {
        return { status: getStatus(), error: String(error?.message || error) };
      }
    },
  };

  init();
})();
