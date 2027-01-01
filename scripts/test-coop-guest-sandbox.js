#!/usr/bin/env node
'use strict';
// A joined co-op tab works on a copy: nothing it writes may reach the real saves.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const source = read('docs/js/storage-isolation.js') + '\n' + read('docs/js/coop-guest-sandbox.js');

const storage = map => ({ get length() { return map.size; }, key: i => [...map.keys()][i] ?? null, getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k) });
const real = new Map([['hobunjiSaveMeta', 'real'], ['gone', 'x'], ['hobunjiSaveCheckpoint.auto.v1', 'huge']]);
const tab = new Map(); // This tab's sessionStorage, which survives reloads.
function load({ search = '?coop=join', type = 'navigate', blocked = false } = {}) {
  const opened = [], deleted = [], listeners = {}, dirs = [];
  const localStorage = storage(real);
  const db = { open: n => { opened.push(n); return {}; }, deleteDatabase: n => deleted.push(n), cmp() {}, databases: async () => [{ name: 'hobunjiSaves' }, { name: 'hobunji-coop-guest:1-old:cache' }, { name: 'hobunji-coop-guest:' + Date.now().toString(36) + '-live:cache' }] };
  const window = { localStorage, indexedDB: db, addEventListener: (t, fn) => { listeners[t] = fn; } };
  if (blocked) Object.defineProperty(window, 'localStorage', { value: localStorage, configurable: false });
  const navigator = { storage: { getDirectory: async () => ({ getDirectoryHandle: async n => { dirs.push(n); return n; } }) } };
  const ctx = { window, navigator, sessionStorage: storage(tab), location: { search }, URLSearchParams, console, document: { addEventListener: (t, fn) => { listeners[t] = fn; } }, performance: { getEntriesByType: () => [{ type }] } };
  let error = null;
  try { vm.runInNewContext(source, ctx); } catch (e) { error = e; }
  return { window, opened, deleted, listeners, localStorage, navigator, dirs, error };
}

(async () => {
  const normal = load({ search: '' });
  assert.equal(normal.window.HobunjiCoopGuest, undefined); assert.equal(normal.window.localStorage, normal.localStorage, 'an ordinary tab is untouched');
  assert.equal(load({ search: '?coop=host' }).window.HobunjiCoopGuest, undefined, 'the host plays on the real saves');

  const before = JSON.stringify([...real]);
  const guest = load();
  const ls = guest.window.localStorage;
  assert.equal(ls.getItem('hobunjiSaveMeta'), 'real', 'starts from a copy of the saves');
  assert.equal(ls.getItem('hobunjiSaveCheckpoint.auto.v1'), null);
  ls.setItem('hobunjiSaveMeta', 'guest'); ls.newKey = 'n'; ls.removeItem('gone');
  assert.equal(ls.getItem('hobunjiSaveMeta'), 'guest');
  guest.window.indexedDB.open('hobunjiSaves', 1);
  assert(guest.opened[0].startsWith('hobunji-coop-guest:'));
  await guest.navigator.storage.getDirectory(); assert.deepEqual(guest.dirs, ['coop-guest']);
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(guest.deleted, ['hobunji-coop-guest:1-old:cache'], 'only old guest databases are cleaned up');
  guest.listeners.pagehide();
  assert.equal(JSON.stringify([...real]), before, 'the real saves never changed');

  real.set('hostWrote', 'later');
  const reloaded = load({ type: 'reload' }).window;
  assert.equal(reloaded.localStorage.getItem('hobunjiSaveMeta'), 'guest', 'a reload keeps the guest farmer');
  assert.equal(reloaded.localStorage.getItem('newKey'), 'n'); assert.equal(reloaded.localStorage.getItem('gone'), null);
  assert.equal(reloaded.localStorage.getItem('hostWrote'), 'later');
  assert.equal(reloaded.HobunjiCoopGuest.tabId, guest.window.HobunjiCoopGuest.tabId);
  assert.equal(load().window.localStorage.getItem('hobunjiSaveMeta'), 'real', 'opening the link again starts fresh');

  const blocked = load({ blocked: true });
  assert(blocked.error && blocked.listeners.DOMContentLoaded, 'if storage cannot be redirected the page is covered, not run');

  const folder = read('docs/js/local-save-folder-core.js');
  const isSupported = vm.runInNewContext('(' + folder.slice(folder.indexOf('function isSupported()'), folder.indexOf('function openDb()')) + ')', { window: { HobunjiCoopGuest: {}, showDirectoryPicker() {} }, indexedDB: {} });
  assert.equal(isSupported(), false, 'a guest can never connect the real save folder');
  console.log('co-op guest sandbox: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
