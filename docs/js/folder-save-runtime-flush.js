// Folder Save Runtime Flush — captures the game's canonical live save callbacks
// from FarmAnimals.init(deps), so quit/reload can persist live runtime state
// before LocalSaveFolder mirrors localStorage to disk.
(() => {
  'use strict';

  if (window.HobunjiRuntimeSave) return;

  let saveMemberWorldData = null; // Captured from FarmAnimals deps; used by quit/beforeunload to persist live inventory/member state.
  let saveFarmLayout = null; // Captured from FarmAnimals deps; used by quit/beforeunload to persist the current physical farm before folder sync.
  let captureMemberWorldData = null; // Shared gameplay serializer mutates a snapshot without any browser writes.
  let captureCount = 0; // Direct folder captures shown in mobile Save Diagnostics.
  let scopedMetadataCopies = 0, fullMetadataCopies = 0, reusedCaptureBaselines = 0; // Counts avoided full-save passes.
  let backgroundCaptures = 0, backgroundCaptureConflicts = 0; // Save Diagnostics for split snapshot capture.
  let liveInventory = null; // Captured inventory object; used to detect livestock-resource inventory changes that need immediate persistence.
  let lastInventoryFingerprint = ''; // Tracks the last inventory state observed at a livestock save so resource collection cannot remain RAM-only.
  let flushCount = 0; // Mobile-visible successful explicit runtime flush count.
  let livestockInventoryFlushCount = 0; // Mobile-visible count of inventory changes persisted through livestock operations.
  let lastFlushReason = 'none'; // Mobile-visible reason for the latest explicit runtime flush.
  let lastError = ''; // Mobile-visible latest runtime-flush error.

  function inventoryFingerprint() {
    try { return JSON.stringify(liveInventory || {}); } catch { return ''; }
  }

  function persistMemberIfInventoryChanged() {
    const nextFingerprint = inventoryFingerprint(); // Snapshot of live bag contents after the livestock operation.
    if (!nextFingerprint || nextFingerprint === lastInventoryFingerprint) return;
    if (typeof saveMemberWorldData !== 'function') return;
    try {
      if (saveMemberWorldData() === false) throw new Error('Member inventory serializer rejected livestock inventory write.');
      lastInventoryFingerprint = nextFingerprint; // Advance only after persistence succeeds; an unchanged bag must retry after a failure.
      livestockInventoryFlushCount++;
      lastError = '';
    } catch (error) {
      lastError = String(error?.message || error);
    }
  }

  function wrapFarmAnimalsInit(api) {
    if (!api?.init || api.init.__hobunjiFolderRuntimeFlush) return;
    const originalInit = api.init.bind(api); // Original livestock initializer retained after dependency capture/wrapping.

    const wrappedInit = function folderSaveAwareFarmAnimalsInit(injectedDeps) {
      saveMemberWorldData = typeof injectedDeps?.saveMemberWorldData === 'function'
        ? injectedDeps.saveMemberWorldData
        : saveMemberWorldData;
      saveFarmLayout = typeof injectedDeps?.saveFarmLayout === 'function'
        ? injectedDeps.saveFarmLayout
        : saveFarmLayout;
      captureMemberWorldData = typeof injectedDeps?.captureMemberWorldData === 'function'
        ? injectedDeps.captureMemberWorldData : captureMemberWorldData;
      liveInventory = injectedDeps?.inventory || liveInventory;
      lastInventoryFingerprint = inventoryFingerprint();

      if (injectedDeps?.saveWorldLivestock && !injectedDeps.saveWorldLivestock.__hobunjiFolderInventoryFlush) {
        const originalSaveWorldLivestock = injectedDeps.saveWorldLivestock.bind(injectedDeps); // Existing world-livestock persistence called before member inventory persistence.
        const wrappedSaveWorldLivestock = function folderSaveAwareLivestockSave(...args) {
          const result = originalSaveWorldLivestock(...args);
          // collectResource() adds milk/venom/stink oil to the live bag and then
          // saves livestock. Persist the bag in the same operation so a quit,
          // crash, or folder mirror immediately afterward cannot lose the item.
          persistMemberIfInventoryChanged();
          return result;
        };
        wrappedSaveWorldLivestock.__hobunjiFolderInventoryFlush = true;
        injectedDeps.saveWorldLivestock = wrappedSaveWorldLivestock;
      }

      return originalInit(injectedDeps);
    };
    wrappedInit.__hobunjiFolderRuntimeFlush = true;
    api.init = wrappedInit;
  }

  function installFarmAnimalsHook() {
    if (window.FarmAnimals) {
      wrapFarmAnimalsInit(window.FarmAnimals);
      return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(window, 'FarmAnimals'); // Existing descriptor checked before installing a temporary assignment hook.
    if (descriptor && descriptor.configurable === false) return;
    let pendingValue = undefined; // Temporarily stores FarmAnimals during its later module assignment.
    Object.defineProperty(window, 'FarmAnimals', {
      configurable: true,
      enumerable: true,
      get() { return pendingValue; },
      set(value) {
        pendingValue = value;
        Object.defineProperty(window, 'FarmAnimals', {
          configurable: true,
          enumerable: true,
          writable: true,
          value,
        });
        wrapFarmAnimalsInit(value);
      },
    });
  }

  function flushNow({ reason = 'manual' } = {}) {
    lastFlushReason = reason;
    const failuresBefore = window.HobunjiStorageQuota?.getWriteFailureCount?.() || 0; // Some canonical gameplay writers catch storage errors internally.
    try {
      // saveMemberWorldData is the canonical write of the live general bag,
      // relationships, quest/world-member state, etc. The folder mirror must
      // never run first or it can faithfully copy an older localStorage image.
      const combined = saveMemberWorldData?.includesPendingCharacterMeta === true && typeof window.CharacterMetaSave?.commitWithPending === 'function'; // Legacy writers still require the preliminary metadata flush.
      if (!combined && window.CharacterMetaSave?.flush?.() === false) throw new Error('Character metadata flush rejected the write.');
      if (typeof saveMemberWorldData === 'function' && saveMemberWorldData(true) === false) {
        throw new Error('Member save serializer rejected the write; browser/folder sync was not completed.');
      }
      if (typeof saveFarmLayout === 'function' && saveFarmLayout() === false) {
        // FarmEditor returns false when its restore guard rejects an unsafe snapshot.
        // Never report a successful quit/explicit folder sync based on the member save alone.
        throw new Error('Farm layout was not saved: the current farm is not fully restored. The previous saved layout was preserved; see Save Diagnostics.');
      }
      if ((window.HobunjiStorageQuota?.getWriteFailureCount?.() || 0) > failuresBefore) {
        throw new Error('Browser storage is full and the live save could not be captured. The Primary Save Folder must be connected and armed to save without a browser copy.');
      }
      lastInventoryFingerprint = inventoryFingerprint();
      flushCount++;
      lastError = '';
      return { ok: true, captured: typeof saveMemberWorldData === 'function', reason };
    } catch (error) {
      lastError = String(error?.message || error);
      return { ok: false, captured: typeof saveMemberWorldData === 'function', reason, error: lastError };
    }
  }

  function readSnapshot() {
    if (typeof captureMemberWorldData !== 'function' || typeof window.FarmEditor?.captureFarmLayout !== 'function') {
      throw new Error('The live folder-save serializers are not ready.');
    }
    return window.HobunjiSaveSnapshot.capture({ strict: true, includeBrowserBaseline: true });
  }

  function captureLiveSnapshot(snapshot) {
    const capturedBaseline = snapshot.browserBaselineParts;
    const browserBaselineParts = capturedBaseline || window.HobunjiSaveSnapshot.browserCacheParts?.() || null;
    if (capturedBaseline) reusedCaptureBaselines++;
    const browserBaseline = browserBaselineParts ? null : window.HobunjiSaveSnapshot.fingerprint(snapshot);
    const worldId = window.__hobunjiPlayerProfile?.worldId;
    if (!worldId) throw new Error('The active world is unavailable for folder-save capture.');
    const originalMeta = snapshot.meta; // Inactive browser records are already private JSON.
    snapshot.meta = captureMemberWorldData(originalMeta, true);
    const pendingApi = window.CharacterMetaSave;
    const noPending = pendingApi?.hasPending?.() === false;
    const pendingScope = pendingApi?.capturePending?.(snapshot.meta); // Unknown legacy callbacks require full metadata detachment.
    snapshot.farmLayouts[worldId] = window.FarmEditor.captureFarmLayout(snapshot.farmLayouts[worldId] ?? null);
    window.HobunjiSaveSnapshot.validate(snapshot);

    // Freeze the live references in one synchronous capture. Only immutable
    // JSON text survives into later parse slices; no mixed-time live snapshots.
    const activeIndex = snapshot.meta.worlds.findIndex(world => world?.id === worldId);
    let records = null, fullRaw = null;
    const scopedPending = typeof pendingScope?.worlds?.add === 'function' && typeof pendingScope?.characters?.add === 'function';
    if (captureMemberWorldData.activeWorldOnly === true && snapshot.meta === originalMeta && activeIndex >= 0 && capturedBaseline
      && ((noPending && pendingApi?.hasPending?.() === false) || scopedPending)) {
      const scope = scopedPending ? pendingScope : { worlds: new Set(), characters: new Set() };
      scope.worlds.add(worldId);
      records = pendingApi?.serializeScopedRecords?.(snapshot.meta, scope);
      if (!records && noPending) records = { characters: [], worlds: [{ index: activeIndex, raw: JSON.stringify(snapshot.meta.worlds[activeIndex]) }] };
    }
    if (records) scopedMetadataCopies++;
    else { fullRaw = JSON.stringify(snapshot.meta); fullMetadataCopies++; }
    const layoutRaw = JSON.stringify(snapshot.farmLayouts[worldId]);
    if (!capturedBaseline) Object.defineProperty(snapshot, 'browserBaselineParts', { value: browserBaselineParts, configurable: true });
    if (!browserBaselineParts) Object.defineProperty(snapshot, 'browserBaselineFingerprint', { value: browserBaseline, configurable: true });
    return { snapshot, worldId, records, fullRaw, layoutRaw };
  }

  function* detachCapture(capture) {
    // These parses consume immutable bytes, so each may safely run in a separate task.
    const { snapshot, worldId, records, fullRaw, layoutRaw } = capture;
    if (records) {
      for (const field of ['characters', 'worlds']) {
        for (const { index, raw } of records[field]) {
          snapshot.meta[field][index] = JSON.parse(raw);
          yield;
        }
      }
    } else { snapshot.meta = JSON.parse(fullRaw); yield; }
    snapshot.farmLayouts[worldId] = JSON.parse(layoutRaw);
  }

  function finishCapture(snapshot, reason) {
    captureCount++;
    lastError = '';
    return { ok: true, captured: true, snapshot, reason };
  }

  function failedCapture(error, reason) {
    lastError = String(error?.message || error);
    return { ok: false, captured: false, reason, error: lastError };
  }

  function captureSnapshot({ reason = 'folder-save' } = {}) {
    lastFlushReason = reason;
    try {
      const capture = captureLiveSnapshot(readSnapshot());
      for (const _ of detachCapture(capture)) { /* Manual/quit must finish synchronously. */ }
      return finishCapture(capture.snapshot, reason);
    } catch (error) { return failedCapture(error, reason); }
  }

  async function captureSnapshotBackground({ reason = 'folder-save', yieldWork } = {}) {
    lastFlushReason = reason;
    const profile = window.__hobunjiPlayerProfile;
    const { characterId, worldId } = profile || {}; // Prevent a prepared baseline migrating to another session.
    const sameOwner = () => profile === window.__hobunjiPlayerProfile && characterId === window.__hobunjiPlayerProfile?.characterId &&
      worldId === window.__hobunjiPlayerProfile?.worldId && !window.HobunjiSessionPersistenceStartupGuard?.exitFlushSuppressed?.();
    try {
      if (typeof yieldWork !== 'function') return captureSnapshot({ reason });
      let snapshot;
      for (let attempt = 0; attempt < 2; attempt++) {
        snapshot = readSnapshot(); // Parse browser metadata before taking the live capture.
        await yieldWork();
        if (!sameOwner()) throw new Error('The active save owner changed during background capture.');
        const baseline = snapshot.browserBaselineParts;
        const revision = snapshot.browserBaselineRevision; // Guard same-byte writes before accessing the full raw baseline.
        const current = revision !== undefined && revision !== window.HobunjiStorageQuota?.getSaveMetaRevision?.()
          ? null : window.HobunjiSaveSnapshot.browserCacheParts?.();
        if (Array.isArray(baseline) && Array.isArray(current) && baseline.length === current.length &&
          baseline.every((value, index) => value === current[index])) break;
        backgroundCaptureConflicts++;
        snapshot = null;
      }
      if (!snapshot) return captureSnapshot({ reason }); // Bound retries; retain durable save deadline.
      const captured = captureLiveSnapshot(snapshot);
      await yieldWork();
      for (const _ of detachCapture(captured)) await yieldWork();
      if (!sameOwner()) throw new Error('The active save owner changed during background capture.');
      backgroundCaptures++;
      return finishCapture(captured.snapshot, reason);
    } catch (error) { return failedCapture(error, reason); }
  }

  installFarmAnimalsHook();

  window.HobunjiRuntimeSave = {
    flushNow,
    captureSnapshot,
    captureSnapshotBackground,
    isReady: () => typeof saveMemberWorldData === 'function',
  };

  window.__hobunjiRuntimeSaveDebug = {
    snapshot: () => ({
      ready: typeof saveMemberWorldData === 'function',
      farmLayoutReady: typeof saveFarmLayout === 'function',
      flushCount,
      captureCount, scopedMetadataCopies, fullMetadataCopies, reusedCaptureBaselines, backgroundCaptures, backgroundCaptureConflicts,
      characterMeta: window.CharacterMetaSave?.diagnostics?.() || null, // Exceptional batch and storage failure counters.
      directCaptureReady: typeof captureMemberWorldData === 'function' && typeof window.FarmEditor?.captureFarmLayout === 'function',
      latestChange: 'Automatic folder captures split baseline parsing, live record freezing and detachment; deferred loot writes merge JSON in the background worker.',
      livestockInventoryFlushCount,
      lastFlushReason,
      lastError: lastError || null,
    }),
  };
})();
