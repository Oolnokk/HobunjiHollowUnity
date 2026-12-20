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
const previewStart = author.indexOf('const RUNTIME_REGISTERED_STABLE_KINDS'); // Includes the Stable-obtainable pet pool.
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
  window: { CreatureGeneticsRender: { SPECIES: { grehlr: {}, drenkirra: {}, invalid: {} } },
    SCRATCHBONES_CONFIG: { game: { livestock: { itemKinds: { grehlrBaby: 'grehlr', fertileDrenkirraEgg: 'drenkirra', invalidEgg: 'invalid' } } } } },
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


// A temporary shoulder pet is an editable creature in rig mode, not a selection alias.
{
  const owner = { id: 'carrier', source: { type: 'npc' }, rigAnchors: {} };
  const pet = { id: 'preview', source: { type: 'creature', kind: 'grehlr' }, targetId: owner.id, randomRigShoulderPreview: true, rigAnchors: {} };
  const rigScene = { mode: 'rig', actors: [owner, pet], selectedActorId: owner.id, rig: { selectedAnchor: 'shoulderPerch' }, relationLines: new Map() };
  for (const actor of rigScene.actors) {
    actor.root = { removeFromParent() {} };
    for (const name of actor === owner ? ['posterior', 'shoulderPerch'] : ['saddle', 'shoulderGrip']) {
      const helper = { type: 'AxesHelper', scale: { setScalar(value) { this.value = value; } } };
      actor.rigAnchors[name] = { visible: true, children: [helper] };
    }
  }
  const slice = (start, end) => {
    const a = author.indexOf(start), b = author.indexOf(end, a);
    assert(a >= 0 && b > a);
    return author.slice(a, b);
  };
  const noop = () => {};
  const scope = {
    animationAuthor: rigScene, window: {}, state: { three: {} },
    resetBatchOffsetSession: noop, updateAnimationSelectionBox: noop,
    renderAnimationActorList: noop, renderAnimationInspector: noop, renderAnimationTimeline: noop,
    renderAllAnimationUi: noop, attachAnimationGizmo: noop, syncAuthorPortraitMeshControls: noop,
    setAnimationRecentChange: noop,
  };
  const api = vm.runInNewContext([
    slice('function actorById(id)', 'function actorIsDescendant('),
    slice('function selectAnimationActor(id)', 'function updateAnimationSelectionBox('),
    slice('function rigAnchorNamesForActor(actor)', 'function attachmentRigProfileForActor('),
    slice('function selectedRigAnchorName(', 'function applyAttachmentRigProfileToActor('),
    slice('function updateRigAnchorVisibility(actor)', 'function actorRigAnchorLocalMatrix('),
    slice('function removeAnimationActor(id)', 'function clearAnimationActors('),
    '({ selectAnimationActor, selectedRigAnchorName, updateRigAnchorVisibility, removeAnimationActor });',
  ].join('\n'), scope);
  api.selectAnimationActor(pet.id);
  assert.equal(rigScene.selectedActorId, pet.id, 'select the actual pet without detaching it');
  assert.equal(rigScene.rig.selectedAnchor, 'shoulderGrip');
  assert.equal(pet.targetId, owner.id);
  assert.equal(rigScene.actors.length, 2);
  api.updateRigAnchorVisibility(owner);
  api.updateRigAnchorVisibility(pet);
  assert.equal(rigScene.rig.selectedAnchor, 'shoulderGrip', 'background carrier refresh cannot steal the active coordinate');
  assert.equal(pet.rigAnchors.shoulderGrip.children[0].scale.value, 1.35);
  assert.equal(owner.rigAnchors.shoulderPerch.children[0].scale.value, .75);
  rigScene.rig.selectedAnchor = 'saddle';
  api.selectAnimationActor(pet.id);
  assert.equal(rigScene.rig.selectedAnchor, 'saddle', 'reselecting the same pet preserves its chosen coordinate');
  api.selectAnimationActor(owner.id);
  assert.equal(rigScene.rig.selectedAnchor, 'shoulderPerch');
  rigScene.mode = 'multi';
  api.selectAnimationActor(pet.id);
  assert.equal(rigScene.selectedActorId, owner.id, 'temporary pet selection stays rig-only');
  rigScene.mode = 'rig';
  api.selectAnimationActor(pet.id);
  api.removeAnimationActor(pet.id);
  assert.equal(rigScene.selectedActorId, owner.id);
  assert.equal(rigScene.rig.selectedAnchor, 'shoulderPerch');
  assert.equal(rigScene.actors.length, 1);
}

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


// Rig Coordinates must retain the actual gameplay skeleton and all its head/spine
// joints; only add editor gizmos/eye markers. No custom skin gets built here.
const nativeStart = author.indexOf('function bindGameplayNeckRig(');
const nativeEnd = author.indexOf('async function buildNpcNeckRig(', nativeStart);
assert(nativeStart > 0 && nativeEnd > nativeStart);
class NativeFixtureVector {
  constructor(x = 1, y = 1, z = 1) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  clone() { return new NativeFixtureVector(this.x, this.y, this.z); }
  multiplyScalar(n) { return this.set(this.x * n, this.y * n, this.z * n); }
}
class NativeFixtureNode {
  constructor() { this.children = []; this.position = new NativeFixtureVector(); }
  add(child) { this.children.push(child); }
}
const bindNative = vm.runInNewContext(author.slice(nativeStart, nativeEnd) + '\nbindGameplayNeckRig;', {
  detectNeckAndEyePixels: () => ({ eyePx: { x: 100, y: 60 }, boundsPx: {} }), log() {},
});
const nativeMesh = { skeleton: { bones: Array(10).fill({}) }, geometry: { userData: { segmentsX: 4, segmentsY: 5, blendHeight: .02 } } };
const nativeHead = new NativeFixtureNode();
const nativeNeck = new NativeFixtureNode();
const nativeRig = { available: true, skinnedPlane: nativeMesh, headScaleJoint: nativeHead, neckJoint: nativeNeck, pivotPx: { x: 100, y: 100 } };
const nativeModel = { name: 'native-fixture', userData: { neckRig: nativeRig, portraitModelWidth: 1, portraitModelHeight: 1 } };
const boundNative = bindNative(nativeModel, { front: { width: 200, height: 200 }, gameplayHeadCanvas: {} },
  { name: 'Mashtzarr' }, { Object3D: NativeFixtureNode, AxesHelper: NativeFixtureNode });
assert.strictEqual(boundNative, nativeRig);
assert.strictEqual(boundNative.skeleton, nativeMesh.skeleton, 'editor must retain the gameplay skin/skeleton');
assert.strictEqual(nativeHead.children[0], boundNative.eyeMarker, 'eye marker follows independent head scale');
assert.strictEqual(nativeNeck.children[0], boundNative.neckAxes);
assert.equal(boundNative.eyeMarker.position.y, .2);
const rigid = { available: false };
assert.strictEqual(bindNative({ userData: { neckRig: rigid } }, {}, {}, {}), rigid, 'no invented neck for rigid gameplay species');
assert.match(author, /if \(model\.userData\.rigGameplayNativePreview\) return bindGameplayNeckRig/);
assert.equal((author.match(/neckRig: useGameplayRig,/g) || []).length, 2, 'selected and reference NPCs build the gameplay skin');
assert.match(author, /carrier\?\.model\?\.userData\?\.rigGameplayNativePreview \|\| !rig\?\.available/, 'retired hat x-ray stays off for gameplay previews');

// Run the actual shared whole-rig scale module, not a replica of its formula.
// Verify a pre-scaled hand parent, repeated slider changes and neutral resets.
const parityWindow = { HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: {} }, PNGPlaneAvatar: { childScaleFor: () => null } };
const parityScope = { window: parityWindow, location: { pathname: '/game' }, setInterval: () => 0, clearInterval() {} };
vm.runInNewContext(fs.readFileSync(path.join(docs, 'config/character-rig-scale-defaults.js'), 'utf8'), parityScope);
vm.runInNewContext(fs.readFileSync(path.join(docs, 'js/character-rig-scale.js'), 'utf8'), parityScope);
const runtimeScale = parityWindow.HobunjiCharacterRigScale;
const previewScaleEnd = author.indexOf('function disposeRigReferenceNpcV1531(', bodyStart);
const runtimePreview = vm.runInNewContext(author.slice(bodyStart, previewScaleEnd) + '\n({ rememberRigActorBodyScaleV1531, previewRigActorBodyScaleV1531 });', {
  window: parityWindow, state: { npcs: [] }, animationAuthorAvatarBaseWidthV1536: () => .9,
  attachmentRigProfileForActor: () => null, $: () => null, positionRigReferenceNpcV1532() {}, updateAnimationSelectionBox() {},
  characterRigProfileKey: source => source.species + '::' + source.gender, log(message) { throw new Error(message); },
});
const nearScale = (actual, expected) => assert(Math.abs(actual - expected) < 1e-9, actual + ' != ' + expected);
for (const species of ['mashtzarr', 'mammakhbuur', 'longoran', 'nuhongan', 'mao-ao']) {
  for (const gender of ['male', 'female']) {
    const root = { isObject3D: true, userData: {}, scale: new NativeFixtureVector(), children: [] };
    const model = { userData: { portraitModelWidth: .9 * 1.18, portraitModelHeight: .9 * 1.18,
      portraitScaleMultiplier: 1.18, rigGameplayNativePreview: true } };
    root.children.push(model);
    const actor = { source: { type: 'npc', species, gender }, model, visualOffset: root };
    const expected = runtimeScale.scaleFor(species, gender);
    runtimeScale.applyToParent(root, species, gender); // Hands may already have scaled the character before the editor initializes.
    runtimePreview.rememberRigActorBodyScaleV1531(actor);
    for (const ratio of [1, 1.2, 1.2, .8, 1, 1]) {
      assert(runtimePreview.previewRigActorBodyScaleV1531(actor, 1.18 * ratio));
      nearScale(root.scale.x, expected.x * ratio);
      nearScale(root.scale.y, expected.y * ratio);
      nearScale(root.scale.z, expected.x * ratio);
    }
  }
}

// Wardrobe preview must use exactly the same resolver as an in-game NPC.
const pantsStart = author.indexOf('function attachGameplayRigPants(');
const pantsEnd = author.indexOf('function installRigPantsPreviewV1546(', pantsStart);
const pantsNpc = { id: 'mashtzarr-fixture', equippedCosmetics: ['pants_basic'], noPants: false };
const pantsProfile = { bodyColors: { PANTS: '#123456' } };
const pantsAppearance = { primaryHex: '#123456', cut: null };
const garment = { id: 'pants_basic' };
let pantsOptions;
const attachPants = vm.runInNewContext(author.slice(pantsStart, pantsEnd) + '\nattachGameplayRigPants;', {
  window: { PantsGarmentRenderer: {
    resolvePresentation(options) {
      assert.equal(options.speciesId, 'mashtzarr'); assert.equal(options.gender, 'female');
      assert.strictEqual(options.cosmetics, pantsNpc.equippedCosmetics); assert.strictEqual(options.bodyColors, pantsProfile.bodyColors);
      return { garmentId: 'pants_basic', appearance: pantsAppearance };
    },
    attachToLegs(THREE, legs, options) { pantsOptions = options; return garment; },
    buildOverlayMask() { return 'mask'; },
  } },
  rigPantsGarmentRecordV1546: () => garment,
});
assert.strictEqual(attachPants({}, {}, nativeModel, pantsNpc, pantsProfile, {}, { speciesId: 'mashtzarr', gender: 'female' }), garment);
assert.strictEqual(pantsOptions.appearance, pantsAppearance);
assert.equal(pantsOptions.overlayMask, 'mask');
assert.equal(pantsOptions.meshBudget, 'npc');


// Reopening the editor must restore the actual installed coordinates, even
// if an old editor normalizer changes them. A marked draft is field-local.
const canonicalStart = author.indexOf('function canonicalCharacterRigProfilesV1537(');
const canonicalEnd = author.indexOf('installCanonicalCharacterRigProfilesV1537(animationAuthor.attachmentRigProfiles);', canonicalStart);
assert(canonicalStart > 0 && canonicalEnd > canonicalStart);
const canonicalClone = value => JSON.parse(JSON.stringify(value));
const rigTransform = (x, y, z) => ({ position: { x, y, z }, rotationDeg: { x: 1, y: 2, z: 3 }, scale: { x: 1.2, y: 1.2, z: 1.2 } });
const speciesKey = 'mashtzarr::male';
const repositoryProfiles = { [speciesKey]: {
  species: 'mashtzarr', gender: 'male', anchors: {
    posterior: rigTransform(0, 0, 0), shoulderPerch: rigTransform(.13, .51, .08),
    leftHandShoulder: rigTransform(.22, .44, .12), rightHandShoulder: rigTransform(-.22, .44, -.12),
  },
  posteriorRule: { heightPercentFromFloor: 34, heightPercentOffset: -20 },
  anatomy: { portraitScale: 1.18, rigScaleX: .65, rigScaleY: 1.255, handScaleAxes: { x: .7, y: .8, z: .9 } },
} };
const mutableRuntime = canonicalClone(repositoryProfiles);
const nativeScope = {
  window: { HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: mutableRuntime } },
  nativeCharacterRepositoryProfiles: repositoryProfiles,
  CHARACTER_ATTACH_Z_DEFAULT_VERSION_V1514: 1,
  structuredCloneSafe: canonicalClone,
  normalizedRigProfileLibrary(input) {
    input.characters[speciesKey].anchors.shoulderPerch.position.z = 0; // Retired migration.
    input.characters[speciesKey].anchors.leftHandShoulder.position.x = 999;
    input.characters[speciesKey].anatomy.rigScaleX = 1;
    return input;
  },
  preserveFixedPerchScale() {},
};
const nativeDraftApi = vm.runInNewContext(author.slice(canonicalStart, canonicalEnd) + '\n({ canonicalCharacterRigProfilesV1537, markNativeCharacterRigDraft, restoreNativeCharacterRigDraft, installCanonicalCharacterRigProfilesV1537 });', nativeScope);
const fresh = nativeDraftApi.canonicalCharacterRigProfilesV1537()[speciesKey];
assert.equal(fresh.anchors.shoulderPerch.position.z, .08);
assert.equal(fresh.anchors.leftHandShoulder.position.x, .22);
assert.equal(fresh.anatomy.rigScaleX, .65);
fresh.anchors.shoulderPerch.position.z = .19;
fresh.anatomy.portraitScale = 1.3;
fresh.anatomy.rigScaleX = 9; // Unmarked stale field must not overwrite current gameplay.
nativeDraftApi.markNativeCharacterRigDraft(fresh, 'anchors', 'shoulderPerch');
nativeDraftApi.markNativeCharacterRigDraft(fresh, 'anatomy', 'portraitScale');
mutableRuntime[speciesKey].anchors.shoulderPerch.position.z = .77; // Live draft, not reset authority.
const target = { characters: {} };
nativeDraftApi.installCanonicalCharacterRigProfilesV1537(target, { [speciesKey]: fresh });
assert.equal(target.characters[speciesKey].anchors.shoulderPerch.position.z, .19);
assert.equal(target.characters[speciesKey].anatomy.portraitScale, 1.3);
assert.equal(target.characters[speciesKey].anatomy.rigScaleX, .65);
assert.equal(nativeDraftApi.canonicalCharacterRigProfilesV1537()[speciesKey].anchors.shoulderPerch.position.z, .08);
assert.equal(repositoryProfiles[speciesKey].anchors.shoulderPerch.position.z, .08, 'repository snapshot is not mutated');
const badDraft = canonicalClone(fresh);
badDraft.anchors.shoulderPerch.scale.x = -2;
badDraft.anatomy.portraitScale = Infinity;
const validated = nativeDraftApi.canonicalCharacterRigProfilesV1537()[speciesKey];
nativeDraftApi.restoreNativeCharacterRigDraft(validated, badDraft);
assert.equal(validated.anchors.shoulderPerch.scale.x, 1.2);
assert.equal(validated.anatomy.portraitScale, 1.18);
assert.match(author, /if \(useGameplayRig\) prepareGameplayRigProfile\(avatar\.exportNpc\.appearance\)/);


// History is driven by authored values, not selection, camera or derived diagnostics.
// Exercise the actual editor history capture/step helpers rather than a duplicate model.
const historyStart = author.indexOf('function rigHistoryFieldsV1515(');
const historyEnd = author.indexOf('function queueUndoSnapshotV1515(', historyStart);
const stepStart = author.indexOf('async function stepAnimationHistoryV1515(');
const stepEnd = author.indexOf('const baseAnimationUiTemplateV1515', stepStart);
assert(historyStart > 0 && historyEnd > historyStart && stepStart > 0 && stepEnd > stepStart);
const historyAnchor = x => ({ position: { x, y: .5, z: .03 }, rotationDeg: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
const historySpecies = 'mashtzarr::male';
const historyScene = {
  mode: 'rig', attachmentRigSchema: 'rig-fixture', selectedActorId: 'one',
  undoHistory: { byMode: { rig: [], multi: [], single: [] }, redoByMode: { rig: [], multi: [], single: [] }, limit: 12, byteLimit: 8 * 1024 * 1024 },
  attachmentRigProfiles: { characters: { [historySpecies]: { anchors: { shoulderPerch: historyAnchor(.1) }, anatomy: { portraitScale: 1.18, version: 2 }, posteriorRule: { heightPercentFromFloor: 34, heightPercentOffset: -20 } } }, creatures: {} },
};
const historyProfile = () => historyScene.attachmentRigProfiles.characters[historySpecies];
let restoreShouldFail = false;
const historyButtons = Object.fromEntries(['maaUndoBtn', 'maaRedoBtn'].map(id => [id, { detail: {}, setAttribute() {}, querySelector() { return this.detail; } }]));
const historyScope = {
  animationAuthor: historyScene, state: { three: { ready: true } },
  structuredCloneSafe: value => JSON.parse(JSON.stringify(value)),
  $: id => historyButtons[id], clearTimeout() {}, log() {}, setStatus() {},
  async restoreUndoSnapshotV1515(entry) {
    if (restoreShouldFail) throw new Error('fixture restore failure');
    historyScene.attachmentRigProfiles = JSON.parse(entry.text).profiles;
  },
};
const historyApi = vm.runInNewContext(author.slice(historyStart, historyEnd) + '\n' + author.slice(stepStart, stepEnd)
  + '\n({ captureUndoSnapshotV1515, undoAnimationAuthorV1515, redoAnimationAuthorV1515, rigHistoryFieldsV1515 });', historyScope);
(async () => {
  assert(historyApi.captureUndoSnapshotV1515());
  assert.equal(historyButtons.maaUndoBtn.disabled, true);
  historyProfile().anchors.shoulderPerch.position.x = .2;
  assert(historyApi.captureUndoSnapshotV1515());
  assert.match(historyButtons.maaUndoBtn.detail.textContent, /0\.2 → 0\.1/);
  historyProfile().posteriorRule.heightPercentOffset = -25; // Derived from floor percentage, not independently authored.
  historyScene.selectedActorId = 'another-preview';
  assert.equal(historyApi.captureUndoSnapshotV1515(), false);
  assert.equal(historyScene.undoHistory.byMode.rig.length, 2);
  assert(await historyApi.undoAnimationAuthorV1515());
  assert.equal(historyProfile().anchors.shoulderPerch.position.x, .1);
  assert.match(historyButtons.maaRedoBtn.detail.textContent, /0\.1 → 0\.2/);
  assert.equal(historyScene.selectedActorId, 'another-preview');
  assert(await historyApi.redoAnimationAuthorV1515());
  assert.equal(historyProfile().anchors.shoulderPerch.position.x, .2);
  assert(await historyApi.undoAnimationAuthorV1515());
  // A no-op metadata/selection change does not discard Redo.
  historyProfile().posteriorRule.heightPercentOffset = -30;
  historyApi.captureUndoSnapshotV1515();
  assert.equal(historyScene.undoHistory.redoByMode.rig.length, 1);
  assert(await historyApi.redoAnimationAuthorV1515());
  restoreShouldFail = true;
  assert.equal(await historyApi.undoAnimationAuthorV1515(), false);
  assert.equal(historyScene.undoHistory.byMode.rig.length, 2);
  assert.equal(historyScene.undoHistory.redoByMode.rig.length, 0);
  restoreShouldFail = false;
  assert(await historyApi.undoAnimationAuthorV1515());
  historyProfile().anchors.shoulderPerch.position.x = .3;
  historyApi.captureUndoSnapshotV1515();
  assert.equal(historyScene.undoHistory.redoByMode.rig.length, 0, 'new edits discard the old future');
  historyProfile().anchors.shoulderPerch.position.x = .4; // Pending edit not yet captured.
  assert(await historyApi.undoAnimationAuthorV1515());
  assert.equal(historyProfile().anchors.shoulderPerch.position.x, .3, 'shortcut flushes pending numeric edits');
  assert(await historyApi.redoAnimationAuthorV1515());
  assert.equal(historyProfile().anchors.shoulderPerch.position.x, .4);
  assert.equal(historyScene.undoHistory.byMode.multi.length, 0);
  assert.equal(historyScene.undoHistory.redoByMode.single.length, 0);
})().catch(error => { console.error(error); process.exitCode = 1; });

const rigRestoreStart = author.indexOf('async function restoreRigHistoryV1515(');
const rigRestoreEnd = author.indexOf('async function restoreUndoSnapshotV1515(', rigRestoreStart);
assert(rigRestoreStart > 0 && rigRestoreEnd > rigRestoreStart);
const rigRestoreScene = {
  attachmentRigProfiles: { characters: { [historySpecies]: { anatomy: { portraitScale: 1 } } }, creatures: {} },
  rig: { selectedAnchor: 'leftHandShoulder' },
  actors: [{ id: 'npc', source: { type: 'npc', appearance: { speciesId: 'mashtzarr', gender: 'male' } } },
    { id: 'pet', randomRigShoulderPreview: true, targetId: 'npc', source: { type: 'creature', kind: 'grehlr' }, creatureSizeClass: 'small' }],
};
let historyRebuilds = 0, historyPet, historySelectedId = 'npc'; // Simulates the currently selected actor, including a rebuilt pet.
const rigRestoreApi = vm.runInNewContext(author.slice(rigRestoreStart, rigRestoreEnd) + '\nrestoreRigHistoryV1515;', {
  animationAuthor: rigRestoreScene, selectedAnimationActor: () => rigRestoreScene.actors.find(actor => actor.id === historySelectedId),
  selectAnimationActor: id => { historySelectedId = id; },
  characterRigProfileKey: () => historySpecies, structuredCloneSafe: value => JSON.parse(JSON.stringify(value)),
  applyAttachmentRigAnatomyLibraryV1530() {}, syncCreatureTransformGroundOffsetsFromRigV1544() {},
  prepareGameplayRigProfile() {}, applyAttachmentRigProfileToActor() {}, applyCreatureSizeClass() {},
  async rebuildRigNpcForBodyScaleV1531(actor) { historyRebuilds++; assert.equal(actor.source.type, 'npc'); return actor; },
  async previewRandomRigShoulderPet(actor, kind) {
    historyPet = kind;
    const pet = {id:'rebuilt-pet',randomRigShoulderPreview:true,targetId:actor.id,source:{type:'creature',kind},creatureSizeClass:'small'};
    rigRestoreScene.actors = [actor,pet]; historySelectedId = actor.id; return pet;
  },
  syncShoulderPetPreviewFacingV1548() {}, window: {},
  // Deliberately no importAttachmentRigLibrary: historical import migrations are not history restoration.
});
(async () => {
  const exact = { characters: { [historySpecies]: { anatomy: { portraitScale: 1 }, anchors: { shoulderPerch: historyAnchor(.13) } } }, creatures: {} };
  await rigRestoreApi({ profiles: exact });
  assert.equal(historyRebuilds, 0, 'anchor-only undo must not rebuild the NPC');
  assert.equal(rigRestoreScene.attachmentRigProfiles.characters[historySpecies].anchors.shoulderPerch.position.x, .13);
  exact.characters[historySpecies].anatomy.portraitScale = 1.2;
  await rigRestoreApi({ profiles: exact });
  assert.equal(historyRebuilds, 1, 'anatomy undo must await the native rebuild');
  assert.equal(historyPet, 'grehlr');
  assert.equal(rigRestoreScene.rig.selectedAnchor, 'leftHandShoulder');
  assert.notStrictEqual(rigRestoreScene.attachmentRigProfiles, exact);
  historySelectedId = 'rebuilt-pet';
  rigRestoreScene.rig.selectedAnchor = 'shoulderGrip';
  rigRestoreScene.actors[1].shoulderGripPoseChoiceV1549 = 'source';
  rigRestoreScene.actors[1].previewShoulderFacingInward = true;
  exact.characters[historySpecies].anatomy.portraitScale = .9;
  await rigRestoreApi({profiles:exact});
  assert.equal(historyRebuilds, 2, 'undo with a selected pet still rebuilds changed carrier anatomy');
  assert.equal(historySelectedId, 'rebuilt-pet', 'reselect the comparison pet, not the carrier');
  assert.equal(rigRestoreScene.rig.selectedAnchor, 'shoulderGrip');
  assert.equal(rigRestoreScene.actors[1].shoulderGripPoseChoiceV1549, 'source');
  assert.equal(rigRestoreScene.actors[1].previewShoulderFacingInward, true);
})().catch(error => { console.error(error); process.exitCode = 1; });

assert.match(author, /id="maaRedoBtn"/);
assert.match(author, /if \(key === 'y' \|\| event.shiftKey\) redoAnimationAuthorV1515\(\)/);
assert.match(author, /else undoAnimationAuthorV1515\(\)/);

console.log('PASS: 14 new rig species/variants, native art, default perch selection, validated persisted shoulder multiplier and author JS syntax (' + present.size + ' PNGs).');
