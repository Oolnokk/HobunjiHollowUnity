// Node: node scripts/test-animation-author-pet-scale-and-rig-species.js
// The Rig Coordinates author is browser-driven; these tests cover its shared data contract and source-integrity guards.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const docs = path.resolve(__dirname, '../docs'); // Local repository assets checked against every new sprite reference.
const authorPath = path.join(docs, 'tools/animation-author/index.html'); // Existing author UI and transform/export contract.
const libraryPath = path.join(docs, 'tools/animation-author/rig-preview-species.js'); // New tool-only species metadata.
const author = fs.readFileSync(authorPath, 'utf8');
const library = fs.readFileSync(libraryPath, 'utf8');
const sandbox = { window: {} }; // A browser-like global without altering the actual game registry.
vm.runInNewContext(library, sandbox, { filename: libraryPath });

const api = sandbox.window.HobunjiRigPreviewSpecies;
assert.ok(api, 'preview species registry should initialize');
const originalGarWolf = { prefix: 'gw', base: { idle: 'canonical wolf' }, patterns: ['canonical'] }; // Checks that author registration never overwrites existing game entries.
const registry = { 'gar-wolf': originalGarWolf, grehlr: { base: { idle: 'grehlr' }, patterns: [] }, drenkirra: { base: { idle: 'drenkirra' }, patterns: [] } };
const newCount = api.install(registry);
assert.equal(newCount, 14, 'new and variant species should all register in the rig editor');
assert.strictEqual(registry['gar-wolf'], originalGarWolf, 'pre-existing renderers remain authoritative');
assert.equal(api.install(registry), 0, 'registration must be idempotent');
assert.equal(registry['voorg-ass'].baseRecolorKeyHex, '#99BF99', 'Voorg-ass coat must keep gameplay keyed recolor');
assert.equal(registry.moot.baseRecolorKeyHex, '#9CBD9E', 'Moot coat must keep gameplay keyed recolor');
assert.equal(api.baseSpecies('moot-herd-mother'), 'moot', 'Moot Herd-Mother preview must reuse the real Moot genotype and authored sprite');
assert.equal(api.speciesInfo('moot').modelWidth, 1.7 * (1295 / 1617), 'Moot preview preserves the original pixel scale');
assert.equal(api.speciesInfo('moot-herd-mother').modelWidth, api.speciesInfo('moot').modelWidth, 'Moot mother preview inherits the Moot body width');
assert.deepEqual(Array.from(registry.puktuk.patterns), ['belly', 'foxtail'], 'Puktuk keeps both inherited coat overlays');
assert.equal(api.genotypeDefaults('puktuk').base.toLowerCase(), '#99bf99', 'Puktuk defaults to its authored source coat');
assert.equal(api.speciesInfo('pingdort').modelWidth, 0.48, 'small bird size must match gameplay registration');

for (const kind of ['tzatzul', 'pingdort', 'skeeri-small', 'skeeri-medium', 'skeeri-large']) {
  assert.equal(api.defaultFrame(kind), 'perched', kind + ' should open on its perched frame');
  assert.match(registry[kind].base.perched, /perched\.png$/, kind + ' must select actual perched art');
}
assert.equal(registry['tzatzul-hatchling'].base.run1, registry['tzatzul-hatchling'].base.perched, 'hatchlings do not switch to adult flight art');
assert.equal(registry['skeeri-small'].base.perched, registry['skeeri-large'].base.perched, 'skeeri sizes share authored sprite, not unrelated art');
for (const kind of ['skeeri-small', 'skeeri-large']) assert.match(String(registry[kind].eyes?.open || ''), /skeeri_planebent_eye\.png$/, kind + ' previews draw the separate authored eye layer over the eyeless body');
assert.equal(api.defaultFrame('puktuk'), null, 'ordinary walking creatures remain on idle');
assert.equal(api.baseSpecies('gar-wolf-alpha'), 'gar-wolf', 'Alpha preview must inherit Gar-wolf coat defaults');
assert.equal(api.baseSpecies('grehlr-den-mother'), 'grehlr', 'Den-Mothers should retain their parent coat family');

const present = new Set(); // Avoids double-checking frames that intentionally share a perched or flying PNG.
for (const spec of Object.values(registry)) {
  for (const asset of Object.values(spec.base || {})) {
    if (!String(asset).startsWith('assets/')) continue; // Built-in placeholder entries in this test are not file paths.
    present.add(asset);
  }
  for (const asset of Object.values(spec.eyes || {})) if (String(asset).startsWith('assets/')) present.add(asset);
}
for (const asset of present) assert.ok(fs.existsSync(path.join(docs, asset)), 'missing authored rig sprite: ' + asset);

const scriptStart = author.indexOf('(() => {', author.indexOf('rig-preview-species.js')); // Finds the main author IIFE following the new dependency script.
const scriptEnd = author.indexOf('</script>', scriptStart);
assert.ok(scriptStart > 0 && scriptEnd > scriptStart, 'main animation author script should be present');
new vm.Script(author.slice(scriptStart, scriptEnd), { filename: authorPath }); // Catch HTML template-string syntax regressions.
assert.match(author, /HobunjiRigPreviewSpecies\?\.install\(window\.CreatureGeneticsRender\.SPECIES/);
assert.match(author, /animationAuthor\.mode === 'rig' \? window\.HobunjiRigPreviewSpecies\?\.defaultFrame\(kind\)/);
assert.match(author, /id="maaShoulderPetScale"/, 'character shoulder-perch inspector needs a visible multiplier');
assert.match(author, /shoulder\.scale\.setScalar\(multiplier\)/, 'X/Y/Z must scale uniformly');
assert.match(author, /multiplier < 0\.05 \|\| multiplier > 4/, 'bad scale inputs must be rejected');
// Exercise the real save handler and base rig serializer, rather than pinning the
// exact assignment expression. The edit must be captured before any default getter.
const editStart = author.indexOf('handleAnimationTransformChanged = function(source, changedTarget = animationAuthor.editTarget) {');
const editEnd = author.indexOf('\nsyncAnimationTransformFields = function()', editStart);
const serializeStart = author.indexOf('function serializeAttachmentRigLibrary() {');
const serializeEnd = author.indexOf('\nconst COMPATIBLE_ATTACHMENT_RIG_SCHEMAS', serializeStart);
assert.ok(editStart >= 0 && editEnd > editStart && serializeStart >= 0 && serializeEnd > serializeStart);
for (const [type, name, key] of [['npc', 'shoulderPerch', 'mao-ao::male'], ['creature', 'shoulderGrip', 'grehlr']]) {
  const edited = { position: { x: .06, y: -.258, z: .091 }, rotationDeg: { x: 0, y: -61, z: 0 }, scale: { x: .65, y: .65, z: .65 } }; // Authored numeric/gizmo result.
  const actor = { source: { type, kind: key }, rigAnchors: { [name]: edited } };
  const previous = { position: { x: .01, y: -.258, z: .091 }, rotationDeg: { x: 0, y: -61, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  const profile = { anchors: { [name]: previous }, shoulderGripRule: { authoredDefaultVersion: 7 } };
  const profiles = { characters: {}, creatures: {} };
  const family = type === 'npc' ? 'characters' : 'creatures';
  profiles[family][key] = profile;
  const clone = value => JSON.parse(JSON.stringify(value));
  const scope = {
    animationAuthor: { mode: 'rig', editTarget: 'rigAnchor', attachmentRigProfiles: profiles, actors: [actor], attachmentRigSchema: 'hobunji.attachment-rig-profiles.v10' },
    selectedAnimationActor: () => actor,
    selectedRigAnchorName: () => name,
    characterRigProfileKey: () => key,
    transformSnapshot: clone,
    normalizeTransformSnapshot: clone,
    structuredCloneSafe: clone,
    attachmentRigProfileForActor: () => {
      assert.equal(type, 'npc', 'existing creature edits must bypass legacy default getters');
      return profile;
    },
    ATTACHMENT_DEFAULT_RULE_VERSION: 5,
    APPROVED_RIG_DEFAULT_VERSION_V1524: 6,
    updateActorAttachmentAlignment() {},
    syncAnimationTransformFields() {},
    scheduleAnimationProjectSave() {},
    setAnimationRecentChange() {},
  };
  const exported = vm.runInNewContext('let handleAnimationTransformChanged;\n' + author.slice(editStart, editEnd) + '\n' +
    author.slice(serializeStart, serializeEnd) + '\nhandleAnimationTransformChanged("test edit", "rigAnchor");\nserializeAttachmentRigLibrary();', scope);
  assert.deepEqual(clone(exported.profiles[family][key].anchors[name]), edited, type + ' complete XYZ/rotation/scale survives export');
  assert.notStrictEqual(profile.anchors[name], edited, 'saved transform must be a separate snapshot');
  if (type === 'creature') {
    assert.equal(profile.shoulderGripRule.authoredFixed, true);
    assert.equal(profile.shoulderGripRule.recalculateOnPreview, false);
    assert.equal(profile.shoulderGripRule.authoredDefaultVersion, 7, 'newer authored rules must never be downgraded');
  }
}
assert.match(author, /const authoredScale = target\.characters\[key\]\?\.anchors\?\.shoulderPerch\?\.scale/, 'rig autosave migrations must preserve custom grip multipliers');
assert.match(author, /CREATURE_DEFAULTS\[baseKind\]/, 'alpha animal previews must inherit the source species color instead of gray');
const colorStart = author.indexOf('function syncCreatureInversionColors(');
const colorEnd = author.indexOf('function loadCreatureProfiles()', colorStart);
assert(colorStart > 0 && colorEnd > colorStart);
const colorScope = {
  creatureSpeciesConfig: () => registry.moot,
  defaultCreatureGenotype: () => ({ base: { color: '#112233' }, overcoat: { color: '#445566' }, mitts: { color: '#778899' } }),
  normalizeHexColor: (color, fallback) => /^#[0-9a-f]{6}$/i.test(color || '') ? color.toLowerCase() : fallback,
};
const colorResult = vm.runInNewContext(author.slice(colorStart, colorEnd) + `
  const modern = normalizeCreatureGenotype('moot', { base: { color: '#112233' }, secondary: { color: '#aabbcc' }, overcoat: { color: '#112233', enabled: true, copies: 2 }, mitts: { color: '#aabbcc' } });
  const legacy = normalizeCreatureGenotype('moot', { base: { color: '#112233' }, coloredneck: { color: '#aabbcc', enabled: true, copies: 2 } });
  const carrier = normalizeCreatureGenotype('moot', { base: { color: '#112233' }, overcoat: { color: '#aabbcc', enabled: true, copies: 0 } });
  modern.secondary.color = '#ff5500';
  syncCreatureInversionColors('moot', modern);
  ({ modern, legacy, carrier });
`, colorScope);
assert.equal(colorResult.modern.secondary.color, '#ff5500', 'Preview preserves and edits explicit B independently');
assert.equal(colorResult.modern.overcoat.color, '#112233', 'Primary overlay retains A');
assert.equal(colorResult.modern.mitts.color, '#ff5500', 'Secondary marking follows edited B');
assert.equal(colorResult.legacy.secondary.color, '#aabbcc', 'Legacy coloredneck retains B');
assert.equal(colorResult.legacy.overcoat.enabled, true, 'Legacy marking remains active');
assert.equal(colorResult.carrier.overcoat.enabled, false, 'Zero-copy marking cannot activate inversion');

const resetStart = author.indexOf('function resetCanonicalCharacterShoulderPerchV1524(actor) {'); // Extracts the actual on-page reset implementation, not a separately replicated formula.
const resetEnd = author.indexOf('const baseResetAttachmentRigAnchorToRepositoryDefaultV1524', resetStart);
assert.ok(resetStart > 0 && resetEnd > resetStart, 'author should expose the canonical reset implementation');
const master = {
  anchors: { shoulderPerch: { position: { x: -0.2, y: 0.6, z: 0 }, rotationDeg: { x: 0, y: 0, z: 0 }, scale: { x: 1.25, y: 1.25, z: 1.25 } } },
  shoulderPerchRule: { authoredFixed: true, source: 'latest-master' },
}; // Deliberately differs from the superseded V15.23 fallback value.
const live = {
  anchors: { shoulderPerch: { position: { x: -0.2965, y: 0.6947, z: 0 }, rotationDeg: { x: 0, y: 0, z: 0 }, scale: { x: 0.65, y: 0.65, z: 0.65 } } },
  shoulderPerchRule: { authoredFixed: true, source: 'previous-preview' },
}; // Represents an edited Small-size multiplier and an outdated coordinate.
const resetActor = { source: { type: 'npc' }, rigAnchors: { shoulderPerch: {} } };
const resetScope = {
  window: {
    HOBUNJI_ATTACHMENT_RIG_MASTER: { profiles: { characters: { 'mao-ao::male': master } } },
    HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: { 'mao-ao::male': live } },
  },
  actor: resetActor,
  characterRigProfileKey: () => 'mao-ao::male',
  attachmentRigProfileForActor: () => live,
  normalizeTransformSnapshot: snapshot => JSON.parse(JSON.stringify(snapshot)),
  applyTransformSnapshot: (target, snapshot) => { target.applied = JSON.parse(JSON.stringify(snapshot)); },
  approvedRigLibraryCloneV1524: () => ({ characters: { 'mao-ao::male': live } }),
}; // The immutable current master must win over preview-local and legacy stored values.
const didReset = vm.runInNewContext(author.slice(resetStart, resetEnd) + '\nresetCanonicalCharacterShoulderPerchV1524(actor);', resetScope);
assert.equal(didReset, true, 'character shoulder reset should succeed');
assert.equal(live.anchors.shoulderPerch.position.x, -0.2, 'reset must use current canonical master X, not the stale pre-master X');
assert.equal(live.anchors.shoulderPerch.position.y, 0.6, 'reset must restore the current canonical Y');
assert.equal(live.anchors.shoulderPerch.scale.x, 1.25, 'reset must restore the repository-authored pet scale');
assert.equal(live.anchors.shoulderPerch.scale.y, 1.25, 'reset must restore uniform Y scale');
assert.equal(live.anchors.shoulderPerch.scale.z, 1.25, 'reset must restore uniform Z scale');
assert.equal(resetActor.rigAnchors.shoulderPerch.applied.position.x, -0.2, 'live preview pivot should match saved reset anchor');
assert.equal(master.anchors.shoulderPerch.scale.x, 1.25, 'the shared canonical master must never be mutated');
assert.equal(live.shoulderPerchRule.recalculateOnPreview, false, 'legacy auto placement must not overwrite reset');

assert.match(author, /applyCreatureSizeClass\(creature, 'small'/, 'pet size genetics remain intact');
assert.match(author, /setActorAttachment\(creature, character, 'shoulderPerch', 'shoulderGrip'/, 'pet root remains parented to species-level perch');
assert.match(author, /carrier\.add\(actor\.root\)/, 'THREE parent transform composes grip scale with Small size scale');

const inheritedScale = 0.6 * 0.35; // Example: a 0.6x species shoulder grip multiplies a 0.35x small animal without replacing its genotype scale.
assert.ok(Math.abs(inheritedScale - 0.21) < 1e-12);
// Run the actual random preview workflow against small mock actors: no WebGL necessary.
const previewStart = author.indexOf('let randomRigShoulderPreviewBusy = false;');
const previewEnd = author.indexOf('function renderAttachmentRigInspector()', previewStart);
assert(previewStart > 0 && previewEnd > previewStart);
assert.match(author, /id="maaRandomRigShoulderPet"/);
assert.match(author, /actors: animationAuthor\.actors\.filter\(actor => !actor\.randomRigShoulderPreview\)/);
const npc = { id: 'owner', source: { type: 'npc' } };
const scene = { mode: 'rig', rig: {}, actors: [npc], attachmentRigProfiles: { creatures: {
  grehlr: { anchors: { shoulderGrip: {} } }, drenkirra: { anchors: { shoulderGrip: {} } },
  invalid: { anchors: {} },
} } };
const previewScope = {
  animationAuthor: scene,
  window: { CreatureGeneticsRender: { SPECIES: { grehlr: {}, drenkirra: {}, invalid: {} } } },
  $: () => null, setStatus() {}, setAnimationRecentChange() {}, frameAllAnimationActors() {},
  addCreatureAnimationActor: async (kind, frame, options) => {
    assert.equal(options.randomRigShoulderPreview, true);
    const pet = { id: kind, source: { type: 'creature', kind }, randomRigShoulderPreview: true, label: kind };
    scene.actors.push(pet);
    return pet;
  },
  applyCreatureSizeClass: (pet, size) => { pet.size = size; },
  setActorAttachment: (pet, owner, carrier, grip) => {
    assert.equal(carrier, 'shoulderPerch'); assert.equal(grip, 'shoulderGrip');
    pet.targetId = owner.id; return true;
  },
  removeAnimationActor: id => { scene.actors = scene.actors.filter(actor => actor.id !== id); },
  shoulderGripPosePreviewForActorV1549: () => null,
  syncShoulderPetPreviewFacingV1548() {},
  selectAnimationActor: id => { scene.selected = id; },
};
const previewRandom = vm.runInNewContext(author.slice(previewStart, previewEnd) + '\npreviewRandomRigShoulderPet;', previewScope);
(async () => {
  const first = await previewRandom(npc);
  const second = await previewRandom(npc);
  assert(first && second && first.source.kind !== second.source.kind, 'randomize should select another eligible species');
  assert.equal(second.size, 'small');
  assert.equal(scene.actors.length, 2, 'replace the old preview; preserve the selected NPC');
  assert.strictEqual(scene.actors[0], npc);
  assert.equal(scene.selected, npc.id);
  assert.equal(scene.rig.selectedAnchor, 'shoulderPerch');
  assert.equal(await previewRandom({ id: 'removed', source: { type: 'npc' } }), null, 'detached owner cannot start another preview');
})().catch(error => { console.error(error); process.exitCode = 1; });


// Exercise the actual scale adapter with independent child width/height and explicit
// individual growth stages; a fully built actor must not receive a second scale.
const bodyStart = author.indexOf('function rememberRigActorBodyScaleV1531(');
const bodyEnd = author.indexOf('function updateRigBodyScaleDiagnosticV1533(', bodyStart);
assert(bodyStart > 0 && bodyEnd > bodyStart);
const ageRecord = { id: 'child', childBodyHeightScale: .42, childBodyWidthScale: .61 };
const scaleScope = {
  animationAuthorAvatarBaseWidthV1536: () => .9,
  state: { npcs: [ageRecord] },
  window: { PNGPlaneAvatar: {
    childScaleFor: ({ npcRecord, speciesId, gender }) => {
      assert.equal(speciesId, 'mashtzarr'); assert.equal(gender, 'female');
      return npcRecord ? { body: npcRecord.childBodyHeightScale, width: npcRecord.childBodyWidthScale } : null;
    }
  } },
};
const scaleApi = vm.runInNewContext(author.slice(bodyStart, bodyEnd) + '\n({ rememberRigActorBodyScaleV1531, requestedRigActorAvatarScaleV1534 });', scaleScope);
for (const [id, age] of [['adult', 1], ['child', .42]]) {
  const authored = 1.18;
  const actual = authored * age;
  const model = { userData: { portraitScaleMultiplier: actual, portraitModelHeight: .9 * actual,
    portraitModelWidth: .9 * authored * (id === 'child' ? .61 : 1) } };
  const actor = { source: { type: 'npc', id, species: 'mashtzarr', gender: 'female' }, model };
  scaleApi.rememberRigActorBodyScaleV1531(actor);
  assert.equal(actor.rigBuiltAvatarScaleV1533, actual, 'shared builder scale must not be inferred from width');
  assert.equal(scaleApi.requestedRigActorAvatarScaleV1534(actor, authored), actual, 'rebuilt actor needs no carrier correction');
  assert.equal(scaleApi.requestedRigActorAvatarScaleV1534(actor, 1.4), 1.4 * age, 'live body scale preserves individual age');
  delete model.userData.portraitScaleMultiplier;
  scaleApi.rememberRigActorBodyScaleV1531(actor);
  assert(Math.abs(actor.rigBuiltAvatarScaleV1533 - actual) < 1e-10, 'legacy builder fallback uses height, not width');
}
assert(author.indexOf("'config/romance-config.js'") < author.indexOf("'js/character-age-rig-config.js'"));
assert(author.indexOf("'js/character-age-rig-config.js'") < author.indexOf("'js/png-plane-avatar.js',"));
assert.equal((author.match(/speciesId: avatar\.exportNpc\.appearance\.speciesId, \/\/ Keep the builder/g) || []).length, 2, 'both editable and reference NPC builders use explicit species identity');

console.log('PASS: 14 new rig species/variants, native art, default perch selection, validated persisted shoulder multiplier and author JS syntax (' + present.size + ' PNGs).');
