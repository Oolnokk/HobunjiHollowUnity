// Co-op guest sandbox: `index.html?coop=join` runs on a PRIVATE COPY of this browser's saves.
//
// Two tabs on one computer share localStorage, IndexedDB and the private file system, so a second
// running game would overwrite the first one's save. Some 70 modules write storage; rather than
// teach each of them about co-op, the joined tab swaps the storage APIs before any of them load:
//   localStorage       an in-memory copy of the real one. Nothing is ever written back.
//   indexedDB          separate databases under a per-tab prefix (recovery saves, caches, and the
//                      Primary Save Folder handle, so the guest has no folder to save into).
//   private files      a subfolder of its own (painted patterns).
// LocalSaveFolder.isSupported() also reports false here, so no folder can be connected.
//
// The guest's changes survive a RELOAD of the tab (character creation reloads once) through this
// tab's own sessionStorage; opening the join link again starts from a fresh copy of the saves.
// Same-origin iframes (tools, the lyre game) still see the real storage; they hold no farmer saves.
(() => {
  'use strict';
  const params = new URLSearchParams(location.search);
  if (params.get('coop') !== 'join' || params.get('previewArena') === '1' || window.HobunjiCoopGuest) return;

  const CARRY_KEY = 'hobunjiCoopGuestCarry.v1';      // sessionStorage: { tabId, changes: { key: value|null } }
  const DB_ROOT = 'hobunji-coop-guest:';             // + <created ms, base 36>-<random>: + real database name
  const DB_MAX_AGE_MS = 24 * 60 * 60 * 1000;         // Leftover guest databases older than this are deleted.
  const SKIP_PREFIX = 'hobunjiSaveCheckpoint';       // Recovery copies: large, and never the guest's to restore.
  const isolation = window.HobunjiStorageIsolation;
  const original = new Map();                        // Real values when this page loaded; what "changed" is measured against.
  const shadow = new Map();
  let tabId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  let carryError = '';

  // Online: coop.html frames this page. Another origin's frame throws here and is not ours.
  function framedByJoinPage() { try { return window.parent !== window ? window.parent.HobunjiOnlineJoin || null : null; } catch (_) { return null; } }

  const isReload = () => {
    const type = performance.getEntriesByType?.('navigation')?.[0]?.type;
    return type === 'reload' || type === 'back_forward';
  };

  function readCarry() {
    try {
      if (!isReload()) { sessionStorage.removeItem(CARRY_KEY); return null; }
      return JSON.parse(sessionStorage.getItem(CARRY_KEY) || 'null');
    } catch (_) { return null; }
  }

  function writeCarry() {
    const changes = {};
    for (const [key, value] of shadow) if (original.get(key) !== value) changes[key] = value;
    for (const key of original.keys()) if (!shadow.has(key)) changes[key] = null;
    try { sessionStorage.setItem(CARRY_KEY, JSON.stringify({ tabId, changes })); carryError = ''; }
    catch (error) { carryError = String(error?.message || error); console.warn('[coop-guest] changes will not survive a reload:', carryError); }
  }

  function deleteOldDatabases(factory) {
    factory.databases?.().then(list => {
      for (const { name } of list) {
        if (!name?.startsWith(DB_ROOT)) continue;
        const created = parseInt(name.slice(DB_ROOT.length).split('-')[0], 36);
        if (!(Date.now() - created < DB_MAX_AGE_MS)) factory.deleteDatabase(name);
      }
    }).catch(() => {});
  }

  try {
    isolation.assertRedirectable(['localStorage', 'indexedDB']);
    const real = window.localStorage, realDb = window.indexedDB;
    for (let i = 0; i < real.length; i++) {
      const key = real.key(i);
      if (!key.startsWith(SKIP_PREFIX)) original.set(key, real.getItem(key));
    }
    const online = framedByJoinPage();
    online?.install(original); // Somebody else's world: theirs replaces ours in this copy.
    for (const [key, value] of original) shadow.set(key, value);
    const carry = readCarry();
    if (carry) {
      tabId = carry.tabId || tabId;
      for (const [key, value] of Object.entries(carry.changes || {})) { if (value === null) shadow.delete(key); else shadow.set(key, value); }
    }
    isolation.redirect('localStorage', isolation.makeStorage(shadow));
    if (realDb) {
      deleteOldDatabases(realDb);
      isolation.redirect('indexedDB', isolation.makeIndexedDb(realDb, DB_ROOT + tabId + ':'));
    }
    const files = navigator.storage;
    if (typeof files?.getDirectory === 'function') {
      const getRealRoot = files.getDirectory.bind(files);
      Object.defineProperty(files, 'getDirectory', { configurable: true, value: async () => (await getRealRoot()).getDirectoryHandle('coop-guest', { create: true }) });
    }
  } catch (error) {
    // Never fall through to a second game running on the real saves.
    isolation?.showBlocked('Co-op join blocked to protect your saves: ' + String(error?.message || error) + '.', 'Open the game normally');
    throw error;
  }

  window.addEventListener('pagehide', writeCarry);
  window.HobunjiCoopGuest = { // Presence of this object means "this tab must never write real saves".
    tabId,
    online: !!framedByJoinPage(), // The world came from another computer (js/coop-join-page.js).
    debug: () => ({ tabId, keys: shadow.size, changedKeys: [...shadow.keys()].filter(key => original.get(key) !== shadow.get(key)), carryError }),
  };
})();
