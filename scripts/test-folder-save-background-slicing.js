'use strict';

// Background autosaves serialize and fingerprint multi-MB entities in idle-callback slices: the digests and bytes must
// equal a straight-through save, and only automatic timer/change saves may yield.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function missing() {
  return Object.assign(new Error('Not found'), { name: 'NotFoundError' });
}

function directory(name, counters) {
  const files = new Map(); // Files accessible by the test when simulating an outside editor or a deleted save.
  const folders = new Map(); // Nested character/world/farm/recovery directories for real persistence calls.
  return {
    name, kind: 'directory', files, folders,
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
    async getDirectoryHandle(key, { create = false } = {}) {
      if (!folders.has(key)) {
        if (!create) throw missing();
        folders.set(key, directory(key, counters));
      }
      return folders.get(key);
    },
    async getFileHandle(key, { create = false } = {}) {
      if (!files.has(key)) {
        if (!create) throw missing();
        let raw = ''; // Durable bytes change only after close, just like createWritable.
        let modified = ++counters.clock; // Used by the incremental writer's external-edit protection.
        files.set(key, {
          kind: 'file',
          replaceBytesPreservingMetadata(next) { raw = String(next); }, // Models an external restore that preserves file size and modification time.
          getFile: async () => {
            counters.reads.push(name + '/' + key); // Verifies a fast lock save does not even inspect large farm/recovery files.
            if (counters.onFileRead) {
              const listener = counters.onFileRead; // Single injected in-flight edit for no-op race regression.
              counters.onFileRead = null;
              listener(name, key);
            }
            return { text: async () => raw, size: raw.length, lastModified: modified };
          },
          async createWritable() {
            if (counters.fail) throw new Error('Simulated disk failure');
            let pending = ''; // Staged data never appears as committed until close succeeds.
            return {
              async write(value) { pending = String(value); },
              async close() { raw = pending; modified = ++counters.clock; counters.writes.push(name + '/' + key); },
            };
          },
        });
      }
      return files.get(key);
    },
    async removeEntry(key) {
      if (!files.delete(key) && !folders.delete(key)) throw missing();
    },
    async *entries() {
      yield* files;
      yield* folders;
    },
  };
}


// A picked folder that already holds a save, so the core uses it as picked instead of adding a subfolder.
function saveDirectory(name, counters) {
  const folder = directory(name, counters);
  folder.folders.set('characters', directory('characters', counters));
  return folder;
}

async function main() {
  const counters = { clock: 0, writes: [], reads: [], fail: false };
  const folder = saveDirectory('primary', counters);
  const native = new Map();
  let saveRevision = 0; // Canonical metadata writes invalidate pinned snapshots, even with identical bytes.
  const localStorage = {
    getItem: key => native.get(key) ?? null,
    setItem: (key, value) => { native.set(key, String(value)); if (key === 'hobunjiSaveMeta') saveRevision++; },
    removeItem: key => native.delete(key),
  };
  const indexedDB = {
    open() {
      const request = {};
      request.result = { transaction() {
        const tx = { objectStore() { return { get() { const read = { result: null }; queueMicrotask(() => read.onsuccess?.()); return read; }, put() {}, delete() {} }; } };
        queueMicrotask(() => tx.oncomplete?.());
        return tx;
      } };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  };
  let idleCalls = 0;
  const window = {
    addEventListener() {},
    __hobunjiPlayerProfile: { characterId: 'char', worldId: 'world' },
    showDirectoryPicker: async () => folder,
    FolderSaveDeviceProvenance: { getDeviceId: () => 'slice-test-device' },
    HobunjiStorageQuota: { getSaveMetaRevision: () => saveRevision },
    HobunjiSaveSnapshot: {
      browserCacheParts: () => [localStorage.getItem('hobunjiSaveMeta'), 'world', localStorage.getItem('hobunji_farm_layout_v3:world')],
      apply() {},
    },
    requestIdleCallback(callback) { idleCalls++; setImmediate(() => callback({ timeRemaining: () => 10, didTimeout: false })); return idleCalls; },
  };
  let now = 0;
  const performance = { now: () => (now += 4) }; // Every check sees time pass, so a sliced save yields often.
  const source = fs.readFileSync('docs/js/local-save-folder-core.js', 'utf8');
  const context = vm.createContext({
    window, localStorage, indexedDB, console, JSON, performance,
    setInterval: () => 1, clearInterval() {},
    setTimeout: () => 1, clearTimeout() {},
  });
  vm.runInContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await window.LocalSaveFolder.chooseFolder()).state, 'ready');

  const art = 'data:image/png;base64,' + 'A'.repeat(1_200_000); // Embedded clothing art: several hash slices.
  const meta = { version: 1, characters: [{ id: 'char', nickname: 'Farmer', art, bag: { coins: 10 } }], worlds: [{ id: 'world', label: 'Farm', day: 1 }] };
  const layout = { version: 3, tiles: [{ c: 1, r: 2 }] };
  localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
  localStorage.setItem('hobunji_farm_layout_v3:world', JSON.stringify(layout));

  const manual = await window.LocalSaveFolder.syncNow({ automatic: false });
  assert.equal(manual.lastError, null);
  assert.equal(idleCalls, 0, 'a manual save runs straight through');
  const characterFile = () => folder.folders.get('characters').files.get('farmer-char.json').getFile().then(file => file.text());
  const manualBytes = await characterFile();

  const idle = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' });
  assert.equal(idle.lastAction, 'autosync-skipped-unchanged', 'sliced digests equal the straight-through digests of the same bytes');
  assert.ok(idleCalls > 3, `the background autosave yielded between slices (${idleCalls})`);
  assert.equal(idle.backgroundSaveYields, idleCalls);

  meta.characters[0].bag.coins = 11;
  localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
  const before = idleCalls;
  const changed = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-change' });
  assert.equal(changed.lastError, null, 'sliced background write commits');
  assert.equal(changed.lastAction, 'autosaved-browser-to-folder');
  assert.ok(idleCalls > before, 'the changed-entity write also yields');
  const written = JSON.parse(await characterFile());
  assert.equal(written.bag.coins, 11);
  assert.equal(written.art, art);
  assert.notEqual(await characterFile(), manualBytes);
  const again = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' });
  assert.equal(again.lastAction, 'autosync-skipped-unchanged', 'the committed sliced digest matches the next sliced prepare');

  const unloadBefore = idleCalls;
  meta.characters[0].bag.coins = 12;
  localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
  const unload = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-unload' });
  assert.equal(unload.lastError, null);
  assert.equal(idleCalls, unloadBefore, 'the unload save never waits for an idle callback');
  // Exercise the production integration with a controllable idle gate and actual worker hash.
  let schedulerWaits = 0, workerCalls = 0, cancelled = 0, blockIdle = false, notifyWaiting;
  const workerSource = fs.readFileSync('docs/js/autosave-hash-worker.js', 'utf8');
  window.AbortController = AbortController;
  window.HobunjiAutosaveScheduler = {
    wait(timeout, signal) {
      schedulerWaits++;
      if (!blockIdle || signal?.aborted) return Promise.resolve(1);
      return new Promise(resolve => {
        signal.addEventListener('abort', () => { cancelled++; resolve(1); }, { once: true });
        notifyWaiting?.();
      });
    },
    async hash(raw) {
      workerCalls++;
      let digest;
      const self = { postMessage(data) { digest = data.digest; } };
      vm.runInNewContext(workerSource, { self });
      self.onmessage({ data: { id: 1, raw } });
      return digest;
    },
  };
  const workerParity = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' });
  assert.equal(workerParity.lastAction, 'autosync-skipped-unchanged');
  assert.ok(workerCalls > 0, 'production folder core uses worker for large immutable strings');
  const waitsBeforeTravel = schedulerWaits, hashesBeforeTravel = workerCalls;
  const travel = await window.LocalSaveFolder.syncNow({ automatic: true, recoveryKind: 'mapChange' });
  assert.equal(travel.lastError, null);
  assert.equal(schedulerWaits, waitsBeforeTravel, 'travel does not idle-wait');
  assert.equal(workerCalls, hashesBeforeTravel, 'travel does not wait for a worker');

  blockIdle = true;
  const waiting = new Promise(resolve => { notifyWaiting = resolve; });
  const background = window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' });
  await waiting;
  meta.characters[0].bag.coins = 13;
  localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
  const hidden = window.LocalSaveFolder.syncNow({ automatic: true, reason: 'visibility-hidden' });
  const pagehide = window.LocalSaveFolder.syncNow({ automatic: true, reason: 'pagehide' });
  await Promise.all([background, hidden, pagehide]);
  assert.equal(cancelled, 1, 'urgent save cancels older idle wait without discarding its transaction');
  assert.equal(JSON.parse(await characterFile()).bag.coins, 13, 'lifecycle save captures newer state after older writer');
  assert.equal(schedulerWaits, waitsBeforeTravel + 1, 'urgent draining and lifecycle save do not introduce more idle waits');
  blockIdle = false;
  await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' }); // Establish a no-op status before the changed save.
  meta.characters[0].bag.coins = 14;
  localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
  let editDuringMirrorWait = false, mirrorWrites = 0;
  window.HobunjiSaveSnapshot.apply = () => { mirrorWrites++; };
  const ordinaryWait = window.HobunjiAutosaveScheduler.wait;
  window.HobunjiAutosaveScheduler.wait = (timeout, signal) => {
    if (!editDuringMirrorWait && window.LocalSaveFolder.getStatus().lastAction === 'autosaved-browser-to-folder') {
      editDuringMirrorWait = true; // The canonical commit succeeded but the browser mirror has not yet been updated.
      meta.characters[0].bag.coins = 15;
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    }
    return ordinaryWait(timeout, signal);
  };
  const race = await window.LocalSaveFolder.syncNow({ automatic: true, reason: 'folder-timer' });
  assert.ok(editDuringMirrorWait, 'fixture reached the post-commit idle wait');
  assert.equal(race.lastError, null);
  assert.equal(mirrorWrites, 0, 'never replace a browser edit made during the mirror idle wait');
  assert.equal(JSON.parse(localStorage.getItem('hobunjiSaveMeta')).characters[0].bag.coins, 15);
  assert.equal(JSON.parse(await characterFile()).bag.coins, 14, 'disk describes exactly the captured snapshot');
  assert.equal(race.changeSyncPending, true, 'newer browser edit remains queued for the next save');
  // Same-byte explicit write in the post-publication yield must not be overtaken by a pinned snapshot.
  window.HobunjiAutosaveScheduler.wait = ordinaryWait;
  await window.LocalSaveFolder.syncNow({automatic:true,reason:'folder-timer'});
  const noOp=await window.LocalSaveFolder.syncNow({automatic:true,reason:'folder-timer'});
  assert.equal(noOp.lastAction,'autosync-skipped-unchanged','start from a known no-op status');
  meta.characters[0].bag.coins=16;
  localStorage.setItem('hobunjiSaveMeta',JSON.stringify(meta));
  let sameByteWrite=false;
  const beforeMirrorWrites=mirrorWrites;
  window.HobunjiAutosaveScheduler.wait=(timeout,signal)=>{
    if (!sameByteWrite && window.LocalSaveFolder.getStatus().lastAction==='autosaved-browser-to-folder') {
      sameByteWrite=true;
      localStorage.setItem('hobunjiSaveMeta',localStorage.getItem('hobunjiSaveMeta'));
    }
    return ordinaryWait(timeout,signal);
  };
  const sameByteRace=await window.LocalSaveFolder.syncNow({automatic:true,reason:'folder-timer'});
  assert.equal(sameByteRace.lastError,null);
  assert.equal(JSON.parse(await characterFile()).bag.coins,16);
  assert(sameByteWrite,'same-byte mirror race injected');
  assert.equal(mirrorWrites,beforeMirrorWrites,'same-byte write revision supersedes the pinned mirror');
  console.log('folder save background slicing: ok');
}

main().catch(error => { console.error(error); process.exit(1); });
