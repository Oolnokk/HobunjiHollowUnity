'use strict';

// Export → import must be an exact copy: what the editor shows is what the
// export writes, and importing that export changes nothing. Edits (a moved
// perch, a new perch scale) must survive the trip untouched.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const storageValues = new Map();
const localStorage = {
  getItem(key) { return storageValues.has(key) ? storageValues.get(key) : null; },
  setItem(key, value) { storageValues.set(key, String(value)); },
  removeItem(key) { storageValues.delete(key); },
};
const window = {
  localStorage,
  SCRATCHBONES_CONFIG: { game: { appearanceEditor: { species: {} }, assets: { pngPlaneAvatar: {
    behindView: { headUrls: {} }, portraitScaleBySpecies: {}, portraitVerticalPlacement: {}, proceduralFeet: { footScale: { default: 1 } },
  } } } },
};
const sandbox = { window, localStorage };
vm.createContext(sandbox);
vm.runInContext(read('docs/config/character-rig-scale-defaults.js'), sandbox, { filename: 'character-rig-scale-defaults.js' });
vm.runInContext(read('docs/config/attachment-rig-profiles.js'), sandbox, { filename: 'attachment-rig-profiles.js' });

const guard = window.HOBUNJI_ATTACHMENT_RIG_MASTER_GUARD;
const plain = value => JSON.parse(JSON.stringify(value));
const live = plain(window.HOBUNJI_ATTACHMENT_RIG_PROFILES);

// 1. Untouched profiles: export, then import the exported file.
const exported = plain(guard.reconcileRigExport({ profiles: live }));
const imported = plain(guard.reconcileProfiles(plain(exported.profiles)));
assert.deepStrictEqual(imported, exported.profiles, 'importing an export changes nothing');
assert.deepStrictEqual(plain(guard.reconcileRigExport(plain(exported)).profiles), exported.profiles, 'exporting an imported export changes nothing');
for (const [key, profile] of Object.entries(live.characters)) {
  assert.deepStrictEqual(exported.profiles.characters[key], profile, `export writes exactly what the editor shows for ${key}`);
}

// 2. Edited profiles: the edits come back exactly.
const edited = plain(live);
const eldress = Object.keys(edited.characters).find(key => /eldress/i.test(key)) || Object.keys(edited.characters)[0];
const perch = edited.characters[eldress].anchors.shoulderPerch;
perch.position.x = 0.123;
perch.scale = { x: 0.4, y: 0.4, z: 0.4 };
const mashMale = edited.characters['mashtzarr::male'];
mashMale.anchors.leftHandShoulder.position.y += 0.05;
const editedExport = plain(guard.reconcileRigExport({ profiles: edited }));
const editedImport = plain(guard.reconcileProfiles(plain(editedExport.profiles)));
assert.strictEqual(editedImport.characters[eldress].anchors.shoulderPerch.position.x, 0.123, 'moved perch X survives');
assert.strictEqual(editedImport.characters[eldress].anchors.shoulderPerch.scale.x, 0.4, 'perch scale survives');
assert.strictEqual(editedImport.characters['mashtzarr::male'].anchors.leftHandShoulder.position.y, mashMale.anchors.leftHandShoulder.position.y, 'moved hand target survives');
assert.deepStrictEqual(editedImport, editedExport.profiles, 'edited export re-imports unchanged');

console.log('Attachment rig export/import round trip passed.');
