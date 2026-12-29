'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

(async () => {
  const repoRoot = path.resolve(__dirname, '..');
  const checkpointPath = path.join(repoRoot, 'docs/js/save-checkpoint-manager.js');
  const folderCorePath = path.join(repoRoot, 'docs/js/local-save-folder-core.js');
  const loaderPath = path.join(repoRoot, 'docs/js/local-save-folder.js');
  const source = fs.readFileSync(checkpointPath, 'utf8');
  const folderCoreSource = fs.readFileSync(folderCorePath, 'utf8');
  const loaderSource = fs.readFileSync(loaderPath, 'utf8');

  const runtimeFlushAt = loaderSource.indexOf('folder-save-runtime-flush.js'); // Confirms the checkpoint layer can flush live farm state before capture.
  const checkpointLoadAt = loaderSource.indexOf('save-checkpoint-manager.js'); // Confirms recovery is in the normal folder-first bootstrap.
  assert.ok(runtimeFlushAt >= 0, 'local save bootstrap loads the runtime flush adapter');
  assert.ok(checkpointLoadAt > runtimeFlushAt, 'checkpoint manager loads after the runtime flush adapter');
  assert.match(folderCoreSource, /evaluateSnapshotForFolderWrite/, 'folder core consults the checkpoint guard before canonical writes');
  assert.match(folderCoreSource, /writeRecoveryCheckpoint/, 'folder core exposes whitelisted recovery-file persistence');
  assert.match(folderCoreSource, /readPrimarySnapshot/, 'folder core exposes canonical state for baseline/recovery');
  assert.match(folderCoreSource, /syncSnapshot/, 'folder core can commit one exact captured snapshot');
  assert.match(folderCoreSource, /corruptEntityFiles/, 'folder core tracks unreadable canonical character/world files');
  assert.match(folderCoreSource, /load-blocked-corrupt-canonical/, 'folder import blocks canonical entity corruption instead of treating it as deletion');
  assert.match(source, /automatic folder save is paused/, 'folder autosync is blocked while gameplay state is hydrating');
  assert.match(source, /folder-baseline/, 'old folders seed recovery from canonical state before future writes');
  assert.match(source, /rollbackRestore/, 'failed restores attempt a canonical folder rollback');

  // Execute the actual folder writer, including the asynchronous directory
  // boundary, rather than relying exclusively on the simulated adapter below.
  {
    const start = folderCoreSource.indexOf('  async function writeRecoveryCheckpoint(');
    const end = folderCoreSource.indexOf('  async function readRecoveryCheckpoint(', start);
    assert.ok(start >= 0 && end > start);
    const record = { reason: 'before I/O', snapshot: { marker: 1 } };
    let rawOnDisk = null, stringifyCalls = 0, failClose = false;
    const writable = { async write(raw) { rawOnDisk = raw; }, async close() { if (failClose) throw Error('close failed'); } };
    const handle = { async getDirectoryHandle() {
      record.snapshot.marker = 2;
      return { async getFileHandle() { return { async createWritable() { return writable; } }; } };
    } };
    const json = { stringify(value) { stringifyCalls++; return JSON.stringify(value); } };
    const write = new Function('_state','_handle','RECOVERY_DIR','recoveryFilename','JSON',
      folderCoreSource.slice(start,end)+'\nreturn writeRecoveryCheckpoint;')('ready',handle,'recovery',slot=>slot,json);
    const raw = await write('manual',record,{returnSerialized:true});
    assert.equal(stringifyCalls,1);
    assert.equal(raw,rawOnDisk);
    assert.equal(JSON.parse(raw).snapshot.marker,1,'capture precedes the async directory lookup');
    assert.equal(record.snapshot.marker,2);
    assert.equal(await write('manual',record),record,'legacy callers keep their original return type');
    failClose=true;
    await assert.rejects(write('manual',record,{returnSerialized:true}),/close failed/,'uncommitted bytes must not be returned');
  }

  const store = new Map(); // In-memory localStorage proves browser fallback remains independent from folder files.
  const localStorage = {
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
  };

  let now = 1_000_000; // Synthetic clock advanced through the hydration grace window and checkpoint rotation.
  class TestDate extends Date {
    static now() { return now; }
  }

  const originalSnapshot = {
    snapshotVersion: 1,
    meta: {
      version: 1,
      characters: [{ id: 'char_a', stable: [{ id: 'stable_1' }, { id: 'stable_2' }] }],
      worlds: [{
        id: 'world_a',
        members: { char_a: { nonGearInventory: { turnip: 8, ore: 5, milk: 2 } } },
        storage: { hay: 20, seed: 12, wool: 4 },
        livestock: [{ id: 'livestock_1' }, { id: 'livestock_2' }],
      }],
    },
    farmLayouts: { world_a: { tiles: [1, 2, 3] } },
  };
  let currentSnapshot = structuredClone(originalSnapshot); // Runtime/browser state returned by the snapshot API.
  let folderPrimarySnapshot = structuredClone(originalSnapshot); // Canonical folder state.
  const folderRecovery = new Map(); // Simulated recovery/ directory keyed by public slot name.
  let flushes = 0; // Counts runtime flushes before explicit checkpoint capture.
  let appliedSnapshot = null; // Last snapshot applied to browser state by recovery.
  let reloads = 0; // Successful recovery reload count.
  let folderSyncs = 0; // Successful/partially-successful canonical write attempts.
  let failNextFolderSyncAfterWrite = false; // Simulates I/O failure after canonical files already changed.
  let failPrimarySnapshotRead = false; // Simulates a malformed canonical world that recovery must repair instead of requiring a successful primary read.
  let legacyRecoveryWriter = true, mutateRecoveryInput = false; // Exercise old adapters and asynchronous mutation after serialization.
  let recoverySlotReads = 0; // Counts actual recovery reads requested from the folder adapter.
  let hungRecoverySlot = ''; // Simulates a File System Access read that never settles so the recovery UI timeout path is exercised.
  const folderListeners = []; // Captures LocalSaveFolder status listeners.
  const documentListeners = new Map(); // Captures lifecycle listeners without a browser DOM.

  const document = {
    visibilityState: 'visible',
    addEventListener(type, listener) { documentListeners.set(type, listener); },
    querySelector() { return null; },
    getElementById() { return null; },
  };

  const folderStatus = {
    state: 'not-configured',
    folderName: null,
    autoSyncArmed: false,
    lastError: null,
    lastAction: 'ready',
    dataLossRisk: null,
  };

  const LocalSaveFolder = {
    getStatus: () => ({ ...folderStatus }),
    onChange(listener) { folderListeners.push(listener); return () => {}; },
    async readRecoveryCheckpoint(slot) {
      recoverySlotReads++;
      if (slot === hungRecoverySlot) return new Promise(() => {}); // Intentional never-settling I/O used to prove recovery history fails soft.
      return folderRecovery.has(slot) ? structuredClone(folderRecovery.get(slot)) : null;
    },
    async readRecoveryCheckpoints() {
      return Object.fromEntries(['manual', 'campfire', 'auto', 'autoPrevious', 'preRestore'].map(slot => [slot, folderRecovery.get(slot) || null]));
    },
    async writeRecoveryCheckpoint(slot, record, { returnSerialized = false } = {}) {
      const raw = JSON.stringify(record);
      folderRecovery.set(slot, JSON.parse(raw));
      if (mutateRecoveryInput) record.reason = 'mutated after disk write';
      return returnSerialized && !legacyRecoveryWriter ? raw : record;
    },
    async readPrimarySnapshot() {
      if (failPrimarySnapshotRead) throw new Error('Primary Save Folder contains unreadable character/world file(s): worlds/broken.json');
      return { savedAt: now - 5000, snapshot: structuredClone(folderPrimarySnapshot) };
    },
    async syncSnapshot(snapshot, options = {}) {
      const guard = window.HobunjiSaveCheckpoints?.evaluateSnapshotForFolderWrite?.(snapshot, options);
      if (!options.force && guard?.ok === false) {
        folderStatus.lastError = `Skipped saving to the folder: ${guard.warning}`;
        folderStatus.lastAction = guard.deferred
          ? 'autosync-deferred-hydration'
          : (options.automatic ? 'autosync-blocked-checkpoint-integrity' : 'save-blocked-checkpoint-integrity');
        folderStatus.dataLossRisk = guard.deferred ? null : guard.warning;
        return { ...folderStatus };
      }

      folderPrimarySnapshot = structuredClone(snapshot); // Happens before the simulated I/O failure to model a partial canonical write.
      folderSyncs++;
      if (failNextFolderSyncAfterWrite) {
        failNextFolderSyncAfterWrite = false;
        folderStatus.lastError = 'simulated partial folder write failure';
        folderStatus.lastAction = 'save-error';
        folderStatus.dataLossRisk = null;
        return { ...folderStatus };
      }

      folderStatus.lastError = null;
      folderStatus.dataLossRisk = null;
      folderStatus.lastAction = options.automatic ? 'autosaved-browser-to-folder' : 'saved-browser-to-folder';
      await window.HobunjiSaveCheckpoints?.onFolderSnapshotWritten?.(structuredClone(snapshot), {
        automatic: !!options.automatic,
        savedAt: now,
        recoveryKind: options.recoveryKind || 'auto',
        reason: options.reason,
      });
      return { ...folderStatus };
    },
  };

  const window = {
    __hobunjiGameStarted: true,
    __hobunjiPlayerProfile: { characterId: 'char_a', worldId: 'world_a' },
    LocalSaveFolder,
    HobunjiRuntimeSave: {
      isReady: () => true,
      flushNow: () => { flushes += 1; return { ok: true }; },
    },
    HobunjiSaveSnapshot: {
      validate(snapshot) { assert.ok(snapshot?.meta?.characters && snapshot?.meta?.worlds); return snapshot; },
      capture() { return structuredClone(currentSnapshot); },
      fingerprint(snapshot) { return JSON.stringify(snapshot); },
      summary(snapshot) {
        return {
          snapshotVersion: 1,
          characterCount: snapshot.meta.characters.length,
          worldCount: snapshot.meta.worlds.length,
          farmLayoutCount: Object.keys(snapshot.farmLayouts).length,
        };
      },
      apply(snapshot) {
        appliedSnapshot = structuredClone(snapshot);
        currentSnapshot = structuredClone(snapshot);
      },
    },
  };

  const context = vm.createContext({
    window,
    document,
    localStorage,
    console,
    Date: TestDate,
    structuredClone,
    confirm: () => true,
    alert: () => {},
    location: { reload: () => { reloads += 1; } },
    setInterval: () => 1,
    setTimeout: (fn, delay = 0) => Number(delay) > 0 ? global.setTimeout(fn, delay) : (fn(), 1),
    clearTimeout: timer => { if (timer && timer !== 1) global.clearTimeout(timer); },
    clearInterval: () => {},
    Object,
    JSON,
    String,
    Number,
    Array,
    Map,
    Set,
    Error,
    Promise,
  });

  vm.runInContext(source, context, { filename: 'save-checkpoint-manager.js' });
  const api = window.HobunjiSaveCheckpoints; // Public API used by folder core, menu UI, and diagnostics.
  assert.ok(api, 'checkpoint manager exposes its public API');

  const statsBuilds = () => window.__hobunjiSaveCheckpointDebug.snapshot().checkpointStatsBuilds;
  let beforeStats = statsBuilds();
  let manualResult = await api.saveManual(); // Browser fallback manual save is independent from rolling autosave.
  assert.equal(manualResult.ok, true);
  assert.equal(manualResult.folder, false);
  assert.equal(statsBuilds()-beforeStats,1,'browser manual record builds checkpoint stats exactly once');
  assert.equal(manualResult.record.stats.bytes,JSON.stringify(manualResult.record.snapshot,(k,v)=>k==='_mesh'?undefined:v).length,'native size is identical to the original canonical replacer');
  assert.ok(window.__hobunjiSaveCheckpointDebug.snapshot().checkpointNativeSizePasses>0);
  const sizeBefore=window.__hobunjiSaveCheckpointDebug.snapshot();
  const safeSnapshot=manualResult.record.snapshot;
  assert.equal(api.evaluateSnapshotForFolderWrite(safeSnapshot,{canonicalPayloadLength:JSON.stringify(safeSnapshot).length}).ok,true);
  const sizeAfter=window.__hobunjiSaveCheckpointDebug.snapshot();
  assert.equal(sizeAfter.checkpointSizeReuses,sizeBefore.checkpointSizeReuses+1,'known exact size avoids another JSON pass');
  assert.equal(sizeAfter.checkpointNativeSizePasses,sizeBefore.checkpointNativeSizePasses,'no native full snapshot serialization for this guard');
  const smaller=JSON.parse(JSON.stringify(safeSnapshot));smaller.meta.characters=[];
  assert.equal(api.evaluateSnapshotForFolderWrite(smaller,{canonicalPayloadLength:JSON.stringify(smaller).length}).ok,false,'entity-count guard still applies with exact size reuse');

  assert.equal(flushes, 1, 'manual save flushes runtime farm/member data before snapshotting');
  assert.ok(store.has('hobunjiSaveCheckpoint.manual.v1'));
  assert.equal(store.has('hobunjiSaveCheckpoint.auto.v1'), false, 'manual save does not overwrite rolling autosave');

  let autoResult = await api.saveAuto({ reason: 'test-grace' });
  assert.equal(autoResult.skipped, true);
  assert.equal(autoResult.reason, 'load-grace');
  assert.equal(store.has('hobunjiSaveCheckpoint.auto.v1'), false);

  beforeStats = statsBuilds();
  const earlyTravel = await api.saveMapChange({ fromArea: 'farm', toArea: 'town' }); // Completed travel must work during the ordinary timer grace period.
  assert.equal(earlyTravel.ok, true);
  assert.equal(statsBuilds()-beforeStats,1,'browser travel guard and record share statistics');
  assert.equal(earlyTravel.skipped, undefined);
  assert.equal(store.has('hobunjiSaveCheckpoint.auto.v1'), false);

  now += 46_000;
  beforeStats = statsBuilds();
  autoResult = await api.saveAuto({ reason: 'test-first-auto' });
  assert.equal(statsBuilds()-beforeStats,1,'browser autosave guard and promotion share statistics');
  assert.equal(autoResult.ok, true);
  const sameAuto = await api.saveAuto({ reason: 'test-unchanged' });
  assert.equal(sameAuto.reason, 'unchanged', 'unchanged durable browser checkpoint is skipped');
  store.delete('hobunjiSaveCheckpoint.auto.v1'); // Model quota eviction or another tab deleting the mirror.
  const recreatedAuto = await api.saveAuto({ reason: 'test-recreate-evicted-auto' });
  assert.equal(recreatedAuto.ok, true);
  assert.equal(recreatedAuto.skipped, undefined, 'cached fingerprint cannot suppress recreating a missing recovery slot');
  const firstAutoRaw = store.get('hobunjiSaveCheckpoint.auto.v1');
  assert.ok(firstAutoRaw, 'first post-grace browser autosave is written');

  const travel = await api.saveMapChange({ fromArea: 'farm', toArea: 'town' }); // Exercise the public transition entry point, separate from rolling saves.
  assert.equal(travel.ok, true);
  assert.equal(store.get('hobunjiSaveCheckpoint.auto.v1'), firstAutoRaw);
  assert.match(travel.record.reason, /farm → town/);
  const travelRaw = store.get('hobunjiSaveCheckpoint.mapChange.v1'); // Timer writes must preserve this travel checkpoint.
  now += 60000;
  await api.saveAuto({ reason: 'timer' });
  assert.equal(store.get('hobunjiSaveCheckpoint.mapChange.v1'), travelRaw);
  assert((await api.listRecoveryChoices()).choices.some(choice => choice.slot === 'mapChange'));

  const parsesBeforeRepeatedGuards = window.__hobunjiSaveCheckpointDebug.snapshot().browserCheckpointParses; // Browser checkpoint parsing should happen once per storage version.
  for (let i = 0; i < 5; i++) api.evaluateSnapshotForFolderWrite(structuredClone(originalSnapshot));
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().browserCheckpointParses, parsesBeforeRepeatedGuards,
    'repeated save integrity guards reuse unchanged browser recovery records instead of reparsing full snapshots');

  const legacyMeshRecord = JSON.parse(firstAutoRaw); // Simulates a recovery checkpoint written before treasure meshes were excluded from save data.
  legacyMeshRecord.snapshot.meta.worlds[0].members.char_a.zoneTreasureState = {
    zone_test: { week: 0, placements: [{ col: 1, row: 1, found: false, loot: {}, _mesh: { payload: 'x'.repeat(20_000) } }] },
  };
  legacyMeshRecord.stats.bytes = JSON.stringify(legacyMeshRecord.snapshot).length; // Old builds persisted this inflated byte count in checkpoint stats.
  delete legacyMeshRecord.stats.canonicalBytes; // Old builds never marked their byte counts as mesh-free, so the guard must recompute them.
  store.set('hobunjiSaveCheckpoint.auto.v1', JSON.stringify(legacyMeshRecord));
  const meshCleanupGuard = api.evaluateSnapshotForFolderWrite(structuredClone(originalSnapshot), { recoveryKind: 'auto' }); // Clean candidate is materially smaller only because runtime mesh junk disappeared.
  assert.equal(meshCleanupGuard.ok, true, 'legacy treasure mesh bloat does not trigger the 40% save-shrink corruption guard');
  assert.ok(window.__hobunjiSaveCheckpointDebug.snapshot().checkpointLegacySizePasses>0,'legacy mesh exclusions still use compatibility sizing');
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().browserCheckpointParses, parsesBeforeRepeatedGuards + 1,
    'an external overwrite of browser recovery data invalidates its cached record');
  store.set('hobunjiSaveCheckpoint.auto.v1', firstAutoRaw);

  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory = {};
  currentSnapshot.meta.worlds[0].storage = {};
  currentSnapshot.meta.worlds[0].livestock = [];
  currentSnapshot.meta.characters[0].stable = [];
  now += 30_000;
  autoResult = await api.saveAuto({ reason: 'test-empty-reset' });
  assert.equal(autoResult.skipped, true);
  assert.equal(autoResult.reason, 'integrity');
  assert.equal(store.get('hobunjiSaveCheckpoint.auto.v1'), firstAutoRaw, 'bad browser autosave cannot replace last good checkpoint');

  currentSnapshot = structuredClone(originalSnapshot);
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 7;
  now += 30_000;
  autoResult = await api.saveAuto({ reason: 'test-second-auto' });
  assert.equal(autoResult.ok, true);
  assert.ok(store.has('hobunjiSaveCheckpoint.autoPrevious.v1'), 'earlier browser autosave is retained separately');

  currentSnapshot.meta.characters.push({ id: 'char_b', stable: [] });
  currentSnapshot.meta.worlds.push({ id: 'world_b', members: { char_b: { nonGearInventory: {} } }, storage: {}, livestock: [] });
  currentSnapshot.farmLayouts.world_b = { tiles: [] };
  window.__hobunjiPlayerProfile = { characterId: 'char_b', worldId: 'world_b' };
  now += 30_000;
  autoResult = await api.saveAuto({ reason: 'test-save-slot-switch' });
  assert.equal(autoResult.ok, true, 'different empty farmer/world is not mistaken for prior farm reset');

  // Folder-first autosync can arm before gameplay hydration. It must not serialize transient
  // loader/default state even though the folder's own 1-second change poll is already active.
  folderStatus.autoSyncArmed = true;
  folderStatus.state = 'ready';
  folderStatus.folderName = 'Test Primary Save';
  window.__hobunjiGameStarted = false;
  const preHydrationCandidate = structuredClone(folderPrimarySnapshot);
  preHydrationCandidate.meta.worlds[0].members.char_a.nonGearInventory.turnip = 6;
  const beforeHydrationSync = structuredClone(folderPrimarySnapshot);
  const hydrationStatus = await LocalSaveFolder.syncSnapshot(preHydrationCandidate, { automatic: true, recoveryKind: 'auto' });
  assert.match(hydrationStatus.lastError, /still hydrating/i, 'automatic folder save is deferred during gameplay hydration');
  assert.deepEqual(folderPrimarySnapshot, beforeHydrationSync, 'hydration-deferred autosave cannot touch canonical folder data');
  window.__hobunjiGameStarted = true;

  // Once a folder is armed, its recovery directory is authoritative. Browser history from a
  // previous fallback session/folder is cleared rather than silently imported into this folder.
  for (const listener of folderListeners) listener({ ...folderStatus });
  await api.syncRecoveryMirrorsFromFolder();
  assert.equal(folderRecovery.has('manual'), false, 'browser manual history is not auto-imported into a primary folder');
  assert.equal(folderRecovery.has('auto'), false, 'browser autosave history is not auto-imported into a primary folder');
  assert.equal(store.has('hobunjiSaveCheckpoint.manual.v1'), false, 'folder authority clears stale browser manual mirror when folder slot is absent');
  assert.equal(store.has('hobunjiSaveCheckpoint.auto.v1'), false, 'folder authority clears stale browser autosave mirror when folder slot is absent');

  // The selected char_b/world_b does not exist in Folder A, so baseline creation waits until
  // the actual selected farmer/world from that folder is ready.
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().folderBaselineSeeds, 0);
  window.__hobunjiPlayerProfile = { characterId: 'char_a', worldId: 'world_a' };
  currentSnapshot = structuredClone(folderPrimarySnapshot);
  await api.syncRecoveryMirrorsFromFolder();
  assert.ok(folderRecovery.has('auto'), 'old folder receives an autosave baseline from its own canonical state');
  assert.equal(folderRecovery.get('auto').reason, 'folder-baseline');
  assert.deepEqual(folderRecovery.get('auto').snapshot, folderPrimarySnapshot, 'baseline exactly matches canonical primary folder');
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().folderBaselineSeeds, 1);

  // Canonical inspection can put the folder into an error state while recovery files remain
  // perfectly readable. Recovery discovery must use the retained folder handle/history anyway.
  const errorStateRecovery = structuredClone(folderRecovery.get('auto'));
  errorStateRecovery.reason = 'error-state-recovery-visible';
  folderRecovery.set('manual', errorStateRecovery);
  store.delete('hobunjiSaveCheckpoint.manual.v1');
  folderStatus.state = 'error';
  folderStatus.lastError = 'simulated canonical inspection error';
  await api.syncRecoveryMirrorsFromFolder();
  assert.equal(JSON.parse(store.get('hobunjiSaveCheckpoint.manual.v1')).reason, 'error-state-recovery-visible', 'folder recovery remains discoverable when canonical folder state is error');
  folderStatus.state = 'ready';
  folderStatus.lastError = null;

  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory = {};
  currentSnapshot.meta.worlds[0].storage = {};
  currentSnapshot.meta.worlds[0].livestock = [];
  currentSnapshot.meta.characters[0].stable = [];
  const beforeFirstBadFolderWrite = structuredClone(folderPrimarySnapshot);
  const firstBadFolderStatus = await LocalSaveFolder.syncSnapshot(currentSnapshot, { automatic: true, recoveryKind: 'auto' });
  assert.ok(firstBadFolderStatus.lastError, 'first bad post-upgrade folder autosave is blocked by seeded baseline');
  assert.deepEqual(folderPrimarySnapshot, beforeFirstBadFolderWrite, 'first bad post-upgrade autosave leaves canonical folder untouched');

  // A safe canonical autosave advances latest recovery and rotates the seeded baseline.
  legacyRecoveryWriter = false; // The earlier baseline already covered legacy adapters.
  const committedBefore = window.__hobunjiSaveCheckpointDebug.snapshot().committedRecoveryMirrors;
  currentSnapshot = structuredClone(beforeFirstBadFolderWrite);
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 7;
  now += 30_000;
  const safeFolderStatus = await LocalSaveFolder.syncSnapshot(currentSnapshot, { automatic: true, recoveryKind: 'auto' });
  assert.equal(safeFolderStatus.lastError, null);
  assert.deepEqual(folderRecovery.get('auto').snapshot, currentSnapshot, 'successful canonical autosave advances latest folder recovery');
  assert.ok(folderRecovery.has('autoPrevious'), 'seeded baseline rotates into earlier autosave');
  assert.equal(store.get('hobunjiSaveCheckpoint.auto.v1'), JSON.stringify(folderRecovery.get('auto')));
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().committedRecoveryMirrors - committedBefore, 2);

  const readsAfterSave = recoverySlotReads; // Recovery rotation already performed the reads needed for this save.
  for (let i = 0; i < 60; i++) {
    for (const listener of folderListeners) listener({ ...folderStatus }, { refreshRecovery: false });
  }
  assert.equal(recoverySlotReads, readsAfterSave, 'routine status notifications never sweep recovery files');

  const externalCheckpoint = structuredClone(folderRecovery.get('auto')); // Simulates another device adding a recovery checkpoint.
  externalCheckpoint.reason = 'externally changed checkpoint';
  folderRecovery.set('manual', externalCheckpoint);
  await api.syncRecoveryMirrorsFromFolder();
  assert.equal(recoverySlotReads - readsAfterSave, 6, 'an explicit refresh still reads every recovery slot');
  assert.equal(api.getStatus().manual.reason, externalCheckpoint.reason, 'explicit refresh imports externally updated checkpoints');

  // Create one known-good manual checkpoint in folder-first mode.
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 5;
  now += 30_000;
  mutateRecoveryInput = true;
  manualResult = await api.saveManual();
  mutateRecoveryInput = false;
  assert.equal(manualResult.ok, true, 'manual save commits through folder-first path');
  assert.equal(store.get('hobunjiSaveCheckpoint.manual.v1'), JSON.stringify(folderRecovery.get('manual')), 'mirror is exact disk JSON even if input mutates');
  assert.equal(manualResult.record.reason, folderRecovery.get('manual').reason, 'cached record is the committed disk copy');
  assert.equal(manualResult.folder, true);
  assert.deepEqual(folderRecovery.get('manual').snapshot, folderPrimarySnapshot, 'folder manual checkpoint equals canonical manual snapshot');
  const goodManualFolderRaw = JSON.stringify(folderRecovery.get('manual'));
  const goodManualBrowserRaw = store.get('hobunjiSaveCheckpoint.manual.v1');

  // Campfire Save owns an independent checkpoint. It may advance the canonical save, but it
  // must never replace the pause-menu Manual Save recovery point.
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 4;
  now += 30_000;
  const campfireResult = await api.saveCampfire();
  assert.equal(campfireResult.ok, true, 'campfire save commits through the guarded folder-first path');
  assert.equal(campfireResult.folder, true);
  assert.equal(JSON.stringify(folderRecovery.get('manual')), goodManualFolderRaw, 'campfire save leaves the folder manual checkpoint untouched');
  assert.equal(store.get('hobunjiSaveCheckpoint.manual.v1'), goodManualBrowserRaw, 'campfire save leaves the browser manual checkpoint mirror untouched');
  assert.equal(folderRecovery.get('campfire').snapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip, 4, 'campfire save advances its own folder checkpoint');
  assert.ok(store.has('hobunjiSaveCheckpoint.campfire.v1'), 'campfire save has its own browser mirror key');
  assert.equal(api.getStatus().campfire.kind, 'campfire', 'public checkpoint status exposes campfire history separately');

  // A suspicious manual attempt must not destroy the previous good manual checkpoint before
  // the folder guard approves it. UI can explicitly force this only after confirmation.
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory = {};
  currentSnapshot.meta.worlds[0].storage = {};
  currentSnapshot.meta.worlds[0].livestock = [];
  currentSnapshot.meta.characters[0].stable = [];
  manualResult = await api.saveManual();
  assert.equal(manualResult.ok, false);
  assert.equal(manualResult.needsConfirmation, true, 'suspicious manual save requires explicit confirmation');
  assert.equal(JSON.stringify(folderRecovery.get('manual')), goodManualFolderRaw, 'rejected manual save preserves folder manual checkpoint');
  assert.equal(store.get('hobunjiSaveCheckpoint.manual.v1'), goodManualBrowserRaw, 'rejected manual save preserves browser manual mirror');

  // Successful restore preserves the current canonical state first, then installs manual.
  const legacyManualCheckpoint = JSON.parse(goodManualBrowserRaw); // Used to model a pre-fix checkpoint whose treasure placement still carries a runtime-only mesh payload.
  legacyManualCheckpoint.snapshot.meta.worlds[0].members.char_a.zoneTreasureState = {
    zone_test: { week: 0, placements: [{ col: 1, row: 1, found: false, loot: {}, _mesh: { legacy: true } }] },
  };
  store.set('hobunjiSaveCheckpoint.manual.v1', JSON.stringify(legacyManualCheckpoint));
  const expectedRestoredSnapshot = structuredClone(legacyManualCheckpoint.snapshot); // Used to verify the restore preserves gameplay data while sanitizing only the runtime mesh.
  delete expectedRestoredSnapshot.meta.worlds[0].members.char_a.zoneTreasureState.zone_test.placements[0]._mesh;
  currentSnapshot = structuredClone(folderPrimarySnapshot);
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 1;
  folderPrimarySnapshot = structuredClone(currentSnapshot);
  const olderTrustedFolderPreRestore = {
    checkpointVersion: 1,
    kind: 'pre-restore',
    savedAt: now - 120_000,
    reason: 'older-trusted-folder-copy',
    active: { characterId: 'char_a', worldId: 'world_a' },
    summary: window.HobunjiSaveSnapshot.summary(originalSnapshot),
    stats: { memberInventoryUnits: 15 },
    snapshot: structuredClone(originalSnapshot),
  }; // Existing folder recovery history must survive when the current canonical folder is unreadable.
  folderRecovery.set('preRestore', structuredClone(olderTrustedFolderPreRestore));
  folderRecovery.set('manual', structuredClone(legacyManualCheckpoint));
  store.delete('hobunjiSaveCheckpoint.manual.v1');
  folderStatus.autoSyncArmed = false; // Corruption deliberately stops autosync, but the connected folder must remain recoverable.
  failPrimarySnapshotRead = true;
  await api.syncRecoveryMirrorsFromFolder();
  assert.ok(store.has('hobunjiSaveCheckpoint.manual.v1'), 'disarmed corrupt folders still mirror their folder recovery checkpoints on demand');
  now += 60_000;
  let restoreResult = await api.restoreManual();
  failPrimarySnapshotRead = false;
  folderStatus.autoSyncArmed = true;
  assert.equal(restoreResult.ok, true, 'recovery can repair an unreadable canonical folder even while normal autosync is disarmed');
  assert.equal(appliedSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip, 5);
  assert.equal(Object.prototype.hasOwnProperty.call(appliedSnapshot.meta.worlds[0].members.char_a.zoneTreasureState.zone_test.placements[0], '_mesh'), false, 'recovery restore strips legacy runtime treasure meshes before applying browser state');
  assert.equal(api.getStatus().preRestore.reason, 'before-recovery-browser-fallback', 'corrupt canonical reads keep an emergency browser-side safety copy for this transaction');
  assert.equal(api.getStatus().preRestore.snapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip, 1);
  assert.equal(folderRecovery.get('preRestore').reason, 'older-trusted-folder-copy', 'corrupt canonical recovery does not overwrite an older trusted folder pre-restore checkpoint with browser fallback state');
  assert.deepEqual(folderPrimarySnapshot, expectedRestoredSnapshot, 'chosen recovery becomes canonical folder state without legacy treasure meshes');
  assert.equal(reloads, 1, 'successful recovery reloads once');

  // Simulate the next restore failing after the canonical folder has already changed. The
  // manager must force-write preRestore back to the folder, not merely fix browser storage.
  currentSnapshot = structuredClone(folderPrimarySnapshot);
  currentSnapshot.meta.worlds[0].members.char_a.nonGearInventory.turnip = 3;
  folderPrimarySnapshot = structuredClone(currentSnapshot);
  const beforeFailedRestore = structuredClone(folderPrimarySnapshot);
  now += 60_000;
  failNextFolderSyncAfterWrite = true;
  restoreResult = await api.restoreManual();
  assert.equal(restoreResult.ok, false, 'restore reports the simulated partial folder failure');
  assert.match(restoreResult.error, /original primary-folder save was restored/i, 'restore reports successful canonical rollback');
  assert.deepEqual(folderPrimarySnapshot, beforeFailedRestore, 'failed restore rolls canonical folder back to pre-restore state');
  assert.deepEqual(currentSnapshot, beforeFailedRestore, 'failed restore also rolls browser working state back');
  assert.equal(reloads, 1, 'failed restore does not reload as if recovery succeeded');
  assert.ok(api.getStatus().preRestore, 'pre-restore checkpoint remains available after rollback');
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().restoreRollbacks, 1, 'diagnostics record automatic folder rollback');
  assert.ok(folderSyncs >= 4, 'fixture exercised canonical autosave, manual save, restore, and rollback writes');

  // A never-settling recovery file must not keep "Reading recovery history…" alive forever.
  // Healthy slots from the same folder still mirror successfully while the bad slot times out.
  folderRecovery.set('auto', structuredClone(legacyManualCheckpoint));
  folderRecovery.set('manual', structuredClone(legacyManualCheckpoint));
  store.delete('hobunjiSaveCheckpoint.auto.v1');
  const emergencyBrowserManual = structuredClone(legacyManualCheckpoint);
  emergencyBrowserManual.reason = 'browser-emergency-copy';
  store.set('hobunjiSaveCheckpoint.manual.v1', JSON.stringify(emergencyBrowserManual));
  hungRecoverySlot = 'manual';
  const timeoutStartedAt = Date.now();
  await api.syncRecoveryMirrorsFromFolder();
  const timeoutElapsed = Date.now() - timeoutStartedAt;
  hungRecoverySlot = '';
  assert.ok(timeoutElapsed >= 2500 && timeoutElapsed < 5000, 'hung recovery read is bounded to the configured ~3 second fail-soft window');
  assert.ok(store.has('hobunjiSaveCheckpoint.auto.v1'), 'healthy recovery slot remains usable when a sibling recovery read hangs');
  assert.equal(JSON.parse(store.get('hobunjiSaveCheckpoint.manual.v1')).reason, 'browser-emergency-copy', 'timed-out folder read preserves a validated browser recovery copy instead of erasing it');
  assert.match(window.__hobunjiSaveCheckpointDebug.snapshot().lastError || '', /manual: Recovery "manual" read timed out after 3s.*showing browser fallback copy/, 'diagnostics expose the timeout and browser fallback provenance');
  assert.match(window.__hobunjiSaveCheckpointDebug.snapshot().recoveryReadErrors.manual || '', /timed out after 3s/, 'per-slot diagnostics distinguish unreadable history from an absent checkpoint');

  // Full browser storage must not interrupt disk-backed recovery or rolling history.
  const originalSetItem = localStorage.setItem; // Restored before browser-only import checks.
  window.HobunjiStorageQuota = { isQuotaError: error => error.name === 'QuotaExceededError' };
  localStorage.setItem = () => { const error = new Error('quota exceeded'); error.name = 'QuotaExceededError'; throw error; };
  for (const recoveryKind of ['manual', 'campfire', 'mapChange', 'auto']) {
    now += 400_000;
    await api.onFolderSnapshotWritten(structuredClone(originalSnapshot), { recoveryKind, savedAt: now, reason: 'quota regression' });
    assert.equal(folderRecovery.get(recoveryKind).savedAt, now, `${recoveryKind} reaches disk despite mirror quota`);
  }
  const previousDiskAuto = structuredClone(folderRecovery.get('auto')); // The next rotation must use the disk-backed record even without a browser mirror.
  now += 400_000;
  await api.onFolderSnapshotWritten(structuredClone(originalSnapshot), { savedAt: now });
  assert.equal(folderRecovery.get('autoPrevious').savedAt, previousDiskAuto.savedAt, 'rotation retains the prior folder-only autosave');
  await api.syncRecoveryMirrorsFromFolder();
  assert.ok(window.__hobunjiSaveCheckpointDebug.snapshot().browserMirrorsSkipped >= 5, 'quota skips are visible in diagnostics');
  assert.match(window.__hobunjiSaveCheckpointDebug.snapshot().lastBrowserMirrorWarning, /Primary Save Folder/);
  localStorage.setItem = originalSetItem;
  await api.syncRecoveryMirrorsFromFolder(); // Rehydrate browser mirrors after space becomes available.

  // Emergency recovery import bypasses File System Access entirely. This is the Opera fallback
  // when showDirectoryPicker is wedged in an already-active state.
  const importedManual = structuredClone(legacyManualCheckpoint);
  importedManual.reason = 'drag-import-manual';
  const importedAuto = structuredClone(legacyManualCheckpoint);
  importedAuto.reason = 'drag-import-auto';
  store.delete('hobunjiSaveCheckpoint.manual.v1');
  store.delete('hobunjiSaveCheckpoint.auto.v1');
  const importResult = await api.importRecoveryFiles([
    { name: 'manual.json', text: async () => JSON.stringify(importedManual) },
    { name: 'autosave-latest.json', text: async () => JSON.stringify(importedAuto) },
  ]);
  assert.equal(importResult.ok, true, 'picker-free recovery import accepts checkpoint JSON files');
  assert.equal(Array.from(importResult.imported).sort().join(','), 'auto,manual', 'picker-free recovery import maps canonical recovery filenames to the correct slots');
  assert.equal(JSON.parse(store.get('hobunjiSaveCheckpoint.manual.v1')).reason, 'drag-import-manual', 'imported Manual Save becomes available in browser recovery history');
  assert.equal(JSON.parse(store.get('hobunjiSaveCheckpoint.auto.v1')).reason, 'drag-import-auto', 'imported Latest Autosave becomes available in browser recovery history');
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().emergencyRecoveryImportActive, true, 'diagnostics expose picker-free emergency recovery mode');
  const emergencyRestore = await api.restoreManual(); // Browser-only restore from imported history forgets the wedged handle and reloads.
  assert.equal(emergencyRestore.ok, true, 'imported checkpoint restores to the browser');
  assert.equal(emergencyRestore.browserOnly, true, 'imported restore never writes through the stuck folder');
  assert.equal(window.__hobunjiSaveCheckpointDebug.snapshot().emergencyRecoveryImportActive, false, 'emergency import mode ends once its restore has forgotten the wedged handle, so a later folder is not bypassed/forgotten');

  folderStatus.state = 'ready';
  folderStatus.autoSyncArmed = true;
  window.__hobunjiGameStarted = true;
  const autoBeforeTravel = store.get('hobunjiSaveCheckpoint.auto.v1'); // Folder travel callbacks must keep regular recovery untouched.
  const folderTravel = await api.saveMapChange({ fromArea: 'town', toArea: 'map_i_temple' });
  assert.equal(folderTravel.ok, true);
  assert.equal(store.get('hobunjiSaveCheckpoint.auto.v1'), autoBeforeTravel);
  assert.match(folderRecovery.get('mapChange').reason, /town → map_i_temple/);

  const gameSource = fs.readFileSync(path.join(repoRoot, 'docs/game.js'), 'utf8'); // Run the real transition functions to verify the save wiring and loading boundary.
  assert.match(gameSource, /const elapsedFrameDt = Math\.max\(0, \(now - lastTime\) \/ 1000\)/, 'transition clock uses uncapped real frame time');
  assert.match(gameSource, /updateSceneTransition\(elapsedFrameDt\)/, 'slow rendering cannot strand a transition behind the simulation timestep cap');
  assert.match(gameSource, /const rawFrameDt = Math\.min\(window\.GameFeel\?\.maxFrameDt\?\.\(\) \?\? 0\.04, elapsedFrameDt\)/, 'gameplay physics retains its capped timestep');
  const transitionStart = gameSource.indexOf('      function startSceneTransition('); // Match the function regardless of optional parameters.
  const transitionEnd = gameSource.indexOf('      // ── Enter / exit the interior', transitionStart);
  assert.ok(transitionStart >= 0 && transitionEnd > transitionStart, 'transition source is available');
  const transitionSource = gameSource.slice(transitionStart, transitionEnd);
  const travelCalls = []; // Captures completed transitions without needing the WebGL game.
  const transitionContext = vm.createContext({ window: { HobunjiSaveCheckpoints: { saveMapChange: entry => travelCalls.push(entry) } }, travelCalls });
  vm.runInContext(`let sceneTransAlpha = 0, sceneTransDir = 0, sceneTransCb = null, sceneTransFromArea = null, currentArea = 'farm';
    let npcAreaLoaderGeneration = null, sceneTransEpoch = 0, sceneTransPending = false, sceneTransCatchupDone = false;
    function reconcileNpcAreaSchedules() { return true; }
    const _buildingScenes = new Map();
    const _isBuildingArea = area => area.startsWith('map_i_');
    function catchNpcsOnPlayerAreaTransition() {}
    function debugLog(message) { throw new Error(message); }
    ${transitionSource}
    startSceneTransition(() => { currentArea = 'map_i_barn'; _buildingScenes.set(currentArea, null); });
    updateSceneTransition(1);
    updateSceneTransition(1);`, transitionContext);
  assert.equal(travelCalls.length, 0, 'destination still loading: no checkpoint');
  vm.runInContext("_buildingScenes.set(currentArea, {}); updateSceneTransition(1); updateSceneTransition(1);", transitionContext);
  assert.equal(travelCalls.length, 1, 'one checkpoint after destination is ready');
  assert.equal(travelCalls[0].fromArea, 'farm');
  assert.equal(travelCalls[0].toArea, 'map_i_barn');

  // The timer must defer the live flush/capture itself, not only its final storage write.
  folderStatus.state = 'not-configured';
  folderStatus.autoSyncArmed = false;
  now += 45_000;
  const pendingIdleCallbacks = []; // Fake browser idle queue for verifying no gameplay capture occurs during a busy frame.
  window.requestIdleCallback = callback => pendingIdleCallbacks.push(callback);
  const flushesBeforeIdle = flushes;
  const idleSave = api.saveAuto({ reason: 'timer' });
  assert.equal(flushes, flushesBeforeIdle, 'the automatic timer does not flush gameplay before idle');
  assert.equal(pendingIdleCallbacks.length, 1, 'the timer requests an idle slice before capturing');
  currentSnapshot.meta.worlds[0].idleSaveTestMarker = now; // Captured only after the idle callback runs.
  pendingIdleCallbacks.shift()();
  const idleResult = await idleSave;
  assert.equal(idleResult.ok, true, 'the idle autosave writes its deferred live state');
  assert.equal(flushes, flushesBeforeIdle + 1, 'the live save is captured once in the idle callback');
  assert.equal(JSON.parse(store.get('hobunjiSaveCheckpoint.auto.v1')).snapshot.meta.worlds[0].idleSaveTestMarker, now,
    'idle autosave captures the latest state rather than a stale pre-idle snapshot');


  // Full localStorage quota must not evict recovery history or block a durable safety copy.
  async function indexedDbRecoveryRegression(source) {
    const legacy = new Map(), persisted = new Map();
    const key = slot => 'hobunjiSaveCheckpoint.' + slot + '.v1';
    const makeSnapshot = marker => ({ snapshotVersion: 1, meta: { characters: [{ id: 'farmer' }], worlds: [{ id: 'world', marker }] }, farmLayouts: {} });
    for (const slot of ['manual', 'campfire', 'auto', 'autoPrevious', 'mapChange', 'preRestore']) {
      legacy.set(key(slot), JSON.stringify({ checkpointVersion: 1, kind: slot, savedAt: 100, snapshot: makeSnapshot(slot) }));
    }
    let failCommit = true, current = makeSnapshot('current'), applied = 0, failApply = false;
    let migrationProtected = false, now = 1_000_000;
    class RecoveryDate extends Date { static now() { return now; } }
    const storage = {
      getItem: k => legacy.get(k) ?? null,
      setItem() { throw Object.assign(new Error('localStorage quota exceeded'), { name: 'QuotaExceededError' }); },
      removeItem: k => legacy.delete(k),
    };
    // Simulate request callbacks followed by an atomic IDB transaction commit or abort.
    const indexedDB = {
      open() {
        const request = {};
        queueMicrotask(() => {
          request.result = {
            objectStoreNames: { contains: () => true },
            close() {},
            transaction(_name, mode) {
              const tx = {}, draft = new Map(persisted), requests = [];
              let aborted = false;
              tx.abort = () => { aborted = true; };
              const store = {
                get(k) { const req = {}; requests.push(() => { req.result = draft.get(k); req.onsuccess?.(); }); return req; },
                put(value, k) { draft.set(k, value); },
                delete(k) { draft.delete(k); },
              };
              tx.objectStore = () => store;
              queueMicrotask(() => {
                requests.forEach(run => run());
                if (aborted || (failCommit && mode === 'readwrite')) { tx.error = new Error('simulated transaction abort'); tx.onabort?.(); return; }
                persisted.clear(); for (const [k, v] of draft) persisted.set(k, v);
                tx.oncomplete?.();
              });
              return tx;
            },
          };
          request.onsuccess?.();
        });
        return request;
      },
    };
    const boot = () => {
      const window = {
        __hobunjiGameStarted: true,
        __hobunjiPlayerProfile: { characterId: 'farmer', worldId: 'world' },
        HobunjiRuntimeSave: { isReady: () => true, flushNow: () => ({ ok: true }) },
        HobunjiStorageQuota: { protectRecoveryMigration() { migrationProtected = true; }, finishRecoveryMigration() { migrationProtected = false; } },
        HobunjiSaveSnapshot: {
          validate(snapshot) { if (!snapshot?.meta) throw new Error('invalid'); },
          summary: () => ({}),
          fingerprint: snapshot => JSON.stringify(snapshot),
          capture: () => JSON.parse(JSON.stringify(current)),
          apply(snapshot) { current = JSON.parse(JSON.stringify(snapshot)); applied++; if (failApply) { failApply = false; throw new Error('partial canonical apply'); } },
        },
      };
      const document = { addEventListener() {}, querySelector() { return null; } };
      const context = vm.createContext({ window, document, localStorage: storage, indexedDB, setTimeout, clearTimeout, Date: RecoveryDate,
        location: { reload() {} }, console });
      vm.runInContext(source, context);
      return window.HobunjiSaveCheckpoints;
    };
    let api = boot();
    let choices = await api.listRecoveryChoices();
    assert.equal(legacy.size, 6, 'failed migration retains all legacy checkpoints');
    assert.equal(migrationProtected, true, 'quota eviction stays disabled after failed migration');
    assert.equal(persisted.size, 0, 'aborted migration cannot publish partial records');
    assert.ok(choices.choices.some(choice => choice.slot === 'auto' && choice.available));
    assert.equal((await api.restoreLatestAuto()).ok, false, 'restore requires a durable safety copy');
    assert.equal(applied, 0);

    failCommit = false;
    api = boot();
    choices = await api.listRecoveryChoices();
    assert.equal(legacy.size, 0, 'legacy copies released only after successful transaction');
    assert.equal(migrationProtected, false, 'successful migration releases the quota protection');
    assert.equal(persisted.size, 6, 'all six history slots survive migration');
    assert.ok(choices.choices.some(choice => choice.slot === 'autoPrevious' && choice.available));

    failCommit = true;
    assert.equal((await api.restoreLatestAuto()).ok, false, 'failed safety checkpoint write blocks restore');
    assert.equal(applied, 0);
    assert.equal(JSON.parse(persisted.get(key('preRestore'))).snapshot.meta.worlds[0].marker, 'preRestore');

    failCommit = false;
    failApply = true;
    assert.equal((await api.restoreLatestAuto()).ok, false, 'partial browser apply reports failure');
    assert.equal(current.meta.worlds[0].marker, 'current', 'partial browser apply rolls back to its durable safety copy');
    const restored = await api.restoreLatestAuto();
    assert.equal(restored.ok, true, restored.error || 'recovery works despite full localStorage checkpoint quota');
    assert.equal(current.meta.worlds[0].marker, 'auto');
    assert.equal(JSON.parse(persisted.get(key('preRestore'))).snapshot.meta.worlds[0].marker, 'current');
    assert.equal(persisted.size, 6, 'restoring does not evict other history');
    api = boot();
    await api.listRecoveryChoices();
    assert.equal(api.getStatus().preRestore.snapshot.meta.worlds[0].marker, 'current', 'safety checkpoint survives page reload');
    assert.equal((await api.restorePreRestore()).ok, true);
    assert.equal(current.meta.worlds[0].marker, 'current');
    api = boot(); await api.listRecoveryChoices();
    await api.saveAuto({ reason: 'visibility-hidden' }); // Establish the hydration timestamp.
    now += 400_000;
    current = makeSnapshot('new auto');
    const beforeRotation = new Map(persisted);
    failCommit = true;
    assert.equal((await api.saveAuto({ reason: 'visibility-hidden' })).ok, false);
    assert.equal(persisted.get(key('auto')), beforeRotation.get(key('auto')));
    assert.equal(persisted.get(key('autoPrevious')), beforeRotation.get(key('autoPrevious')), 'rotation failure cannot partially update history');
    failCommit = false;
    assert.equal((await api.saveAuto({ reason: 'visibility-hidden' })).ok, true);
    assert.equal(JSON.parse(persisted.get(key('auto'))).snapshot.meta.worlds[0].marker, 'new auto');
    // A second loaded page sees the committed history when it opens recovery.
    const other = boot(); await other.listRecoveryChoices();
    now += 400_000; current = makeSnapshot('newer auto');
    assert.equal((await api.saveAuto({ reason: 'visibility-hidden' })).ok, true);
    await other.listRecoveryChoices();
    assert.equal(other.getStatus().auto.snapshot.meta.worlds[0].marker, 'newer auto');
    assert.equal(other.getStatus().autoPrevious.snapshot.meta.worlds[0].marker, 'new auto');
  }
  await indexedDbRecoveryRegression(source);

  console.log('save checkpoint manager folder-first regression: ok');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
