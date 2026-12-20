#!/usr/bin/env node
// Animation Author Rig Coordinates: shoulder-pet randomization and the combo cycle use
// only Stable-obtainable species; the cycle can pause; the editor-wide repo reset clears
// editor drafts/overrides but never game saves.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const docs = path.join(ROOT, 'docs');
const html = fs.readFileSync(path.join(docs, 'tools/animation-author/index.html'), 'utf8');

// 1. The editor mirror of runtime-registered Stable species matches every docs/js itemKinds write.
const mirror = html.match(/RUNTIME_REGISTERED_STABLE_KINDS = Object\.freeze\(\[([^\]]*)\]\)/);
assert(mirror, 'editor declares RUNTIME_REGISTERED_STABLE_KINDS');
const mirrored = new Set([...mirror[1].matchAll(/'([^']+)'/g)].map(m => m[1]));
const runtimeKinds = new Set();
for (const file of fs.readdirSync(path.join(docs, 'js')).filter(name => name.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(docs, 'js', file), 'utf8');
  const constants = new Map([...src.matchAll(/const\s+([A-Za-z_][\w]*)\s*=\s*['"]([^'"]+)['"]/g)].map(m => [m[1], m[2]]));
  const resolve = token => /^['"]/.test(token) ? token.slice(1, -1) : constants.get(token);
  for (const m of src.matchAll(/itemKinds(?:\s*\|\|\s*\([^)]*\)\))?\s*\)?\s*\[\s*([\w'"-]+)\s*\]\s*=\s*([\w'"-]+)/g)) {
    const kind = resolve(m[2]);
    if (kind) runtimeKinds.add(kind);
  }
}
const configBlock = fs.readFileSync(path.join(docs, 'config/scratchbones-config.js'), 'utf8').match(/"itemKinds": \{([^}]*)\}/)[1];
const configKinds = new Set([...configBlock.matchAll(/:\s*"([^"]+)"/g)].map(m => m[1]));
assert(configKinds.has('nelk') && configKinds.has('drenkirra'), 'config itemKinds parsed');
for (const kind of runtimeKinds) assert(mirrored.has(kind) || configKinds.has(kind), `runtime itemKinds species ${kind} is mirrored in the editor`);
for (const kind of ['pingdort', 'moot', 'puktuk', 'skeeri']) assert(runtimeKinds.has(kind), `${kind} registration was found`);

// 2. The pool function intersects authored grips with that Stable set, minus House-only species.
const fnSrc = html.match(/function stableObtainableCreatureKinds\(\) \{[\s\S]*?\n\}\nfunction rigShoulderPetPool\(\) \{[\s\S]*?\n\}/)[0];
const ctx = { window: {}, animationAuthor: {}, Object, Set };
ctx.window.SCRATCHBONES_CONFIG = { game: { livestock: { itemKinds: { a: 'nelk', b: 'gar-wolf' }, housing: { honeyfuzzle: 'house' } } } };
ctx.window.CreatureGeneticsRender = { SPECIES: { nelk: {}, 'gar-wolf': {}, moot: {}, tzatzul: {}, 'skeeri-small': {}, honeyfuzzle: {}, 'omgurku-lower': {} } };
const grip = { anchors: { shoulderGrip: [0, 0, 0] } };
ctx.animationAuthor.attachmentRigProfiles = { creatures: { nelk: grip, 'gar-wolf': { anchors: {} }, moot: grip, tzatzul: grip, 'skeeri-small': grip, honeyfuzzle: grip, 'omgurku-lower': grip } };
vm.runInNewContext(mirror[0].replace('const ', 'var ') + '\n' + fnSrc + '\nresult = rigShoulderPetPool();', ctx);
assert.deepStrictEqual([...ctx.result].sort(), ['moot', 'nelk'], 'only Stable-obtainable species with an authored grip');
assert(/const eligible = rigShoulderPetPool\(\)/.test(html), 'random shoulder preview uses the Stable pool');
assert(/const pets = rigShoulderPetPool\(\)/.test(html), 'combo cycle uses the Stable pool');

// 3. Cycle pause controls are offered on the carrier and the pet, and waiting honours pause.
assert(/id="maaPauseRigCombos"/.test(html) && /toggleRigComboCyclePause/.test(html), 'pause button is wired');
assert(/character \|\| actor\.randomRigShoulderPreview \|\| rigComboCycle\.running \? rigComboCycleControlsMarkup\(\)/.test(html), 'cycle controls render for the pet too');
assert(/await rigComboCycleWait\(1000, live\)/.test(html), 'step delay is pause-aware');

// 4. Stray Garanki guards.
assert(/animationAuthor\.workspaceMasterRoot\) return; \/\/ The authoring workspace owns the scene/.test(html), 'base viewer never adds a model over the workspace');
assert(/discardSupersededRigActor\(actor, rigGeneration\)/.test(html), 'superseded rig builds discard themselves');
assert(/purgeStrayRigPreviewModels\(\);/.test(html), 'cycle purges stray models');

// 5. Editor-wide repo reset.
assert(/id="maaResetToRepoBtn"/.test(html) && /editor-repo-reset\.js/.test(html), 'reset button and module are loaded');
const resetCtx = { window: {}, URL, Object, String, Date, Promise };
resetCtx.globalThis = resetCtx.window;
vm.runInNewContext(fs.readFileSync(path.join(docs, 'js/editor-repo-reset.js'), 'utf8'), resetCtx);
const reset = resetCtx.window.HobunjiEditorRepoReset;
const store = new Map(Object.entries({
  'hobunjiMultiAvatarAnimationAuthor.project.v1': '1', 'hobunjiSingleAvatarAnimationAuthor.project.v1': '1',
  'hobunjiAttachmentRigProfiles.v2': '1', 'hobunjiAttachmentRigProfiles.master.hobunji-attachment-rig-master-2026-09-03-v2': '1',
  'hobunji.attachment-rig-profiles.v10': '1', 'hobunjiFullCharacterRigScales.v2': '1', 'hobunjiAuthoredExtremityScalars.v1': '1',
  hobunji_animal_head_rigs_v1: '1', 'hobunji_local_db_override_v1_npcs': '1',
  // Never touched:
  hobunjiSaveMeta: '1', hobunjiPlayerProfile: '1', 'hobunji.shattercasks.v1:farm': '1', 'hobunji.audioMix.v1': '1',
  'scratchbones.inputBindings.v1': '1',
}));
const storage = { get length() { return store.size; }, key: i => [...store.keys()][i], removeItem: k => store.delete(k) };
const keys = reset.matchingKeys(storage);
assert.strictEqual(keys.length, 9, 'every editor draft/override key matches: ' + keys.join(','));
reset.reset({ reload: false, storages: [storage] }).then(result => {
  assert.strictEqual(result.removed.length, 9);
  assert.deepStrictEqual([...store.keys()].sort(), ['hobunji.audioMix.v1', 'hobunji.shattercasks.v1:farm', 'hobunjiPlayerProfile', 'hobunjiSaveMeta', 'scratchbones.inputBindings.v1']);
  console.log('rig shoulder-pet pool, cycle pause and editor repo reset: ok');
}).catch(error => { console.error(error); process.exit(1); });
