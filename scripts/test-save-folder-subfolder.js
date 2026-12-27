'use strict';

// Picking a save folder through the real core creates a save subfolder for new players only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const SUBFOLDER = 'Hobunji Hollow Saves';
const missing = () => Object.assign(new Error('Not found'), { name: 'NotFoundError' });

function directory(name, { folders = [], files = [] } = {}) {
  const children = new Map(folders.map(entry => [entry.name, entry]));
  return {
    name, kind: 'directory', children,
    queryPermission: async () => 'granted',
    requestPermission: async () => 'granted',
    async getDirectoryHandle(key, { create = false } = {}) {
      if (!children.has(key)) {
        if (!create) throw missing();
        children.set(key, directory(key));
      }
      return children.get(key);
    },
    async getFileHandle(key) {
      if (!files.includes(key)) throw missing();
      return { getFile: async () => ({ text: async () => '{}', size: 2, lastModified: 1 }) };
    },
    async *entries() { yield* children; },
  };
}

async function main() {
  let picked = null;
  let stored = null;
  const db = { transaction: () => {
    const tx = { objectStore: () => ({
      get() { const read = {}; queueMicrotask(() => read.onsuccess?.()); return read; },
      put(value) { stored = value; queueMicrotask(() => tx.oncomplete?.()); },
    }) };
    return tx;
  } };
  const indexedDB = { open() { const request = {}; queueMicrotask(() => { request.result = db; request.onsuccess?.(); }); return request; } };
  const window = { addEventListener() {}, showDirectoryPicker: async () => picked };
  vm.runInNewContext(fs.readFileSync('docs/js/local-save-folder-core.js', 'utf8'),
    { window, indexedDB, console, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });
  await new Promise(resolve => setImmediate(resolve));
  const save = window.LocalSaveFolder;

  picked = directory('Documents');
  let status = await save.chooseFolder();
  assert.equal(status.folderName, SUBFOLDER, 'a new player gets a subfolder');
  assert.equal(stored, picked.children.get(SUBFOLDER), 'the subfolder, not its parent, is remembered');

  const parent = picked;
  await save.chooseFolder();
  assert.equal(stored, parent.children.get(SUBFOLDER), 'picking the parent again reuses the subfolder');

  picked = directory(SUBFOLDER);
  await save.chooseFolder();
  assert.equal(stored, picked, 'picking the subfolder itself does not nest another one');
  assert.equal(picked.children.size, 0);

  for (const existing of [directory('Old Save', { files: ['manifest.json'] }), directory('Old Save', { folders: [directory('characters')] })]) {
    picked = existing;
    await save.chooseFolder();
    assert.equal(stored, existing, 'an existing save folder is used as picked');
    assert.equal(existing.children.has(SUBFOLDER), false);
  }

  picked = directory('Recovery Pick');
  await save.chooseRecoveryFolder();
  assert.equal(stored, picked, 'recovery never creates a folder');
  assert.equal(picked.children.size, 0);
  console.log('Save folder subfolder selection OK');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
