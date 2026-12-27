#!/usr/bin/env node
// End-to-end source/VM checks for Longoran's inherited art, posture and population odds.
const assert = require('node:assert/strict'); // Used by every regression assertion below.
const fs = require('node:fs'); // Loads canonical repository assets.
const vm = require('node:vm'); // Runs browser modules with a small mock window.
const read = path => fs.readFileSync(path, 'utf8'); // Shared canonical fixture reader.
const near = (a, b) => Math.abs(a - b) < 1e-9; // Compares fractional species probabilities.

const definition = JSON.parse(read('docs/config/species/longoran.json'));
const index = JSON.parse(read('docs/config/species/index.json'));
assert.equal(definition.parentSpecies, 'tletingan');
assert.deepEqual(definition.genders, ['male', 'female']);
assert(index.entries.some(entry => entry.speciesId === 'longoran'));
const scaleWindow = { SCRATCHBONES_CONFIG: {} }; // Rig-scale defaults only need an optional config host.
vm.runInNewContext(read('docs/config/character-rig-scale-defaults.js'), { window: scaleWindow });
const defaults = scaleWindow.HobunjiCharacterRigScaleDefaults; // Uses actual gameplay scales, not duplicated editor-only values.
const v22Male = { x: 1.05, y: 2, head: 0.9647, offsetY: -0.055 }; // Previously shipped (v22) male default, now eligible for migration.
const v22Female = { x: 1.130294117647059, y: 2.0941176470588236, head: 1.0640073529411764, offsetY: -0.055 };
const male = defaults.scaleFor('longoran', 'male'); // Nov 22 lanky/thick-framed pass at the Mammakhbuur's height.
assert.deepEqual(JSON.parse(JSON.stringify(male)), { x: 1.015, y: 2.45, legLength: 2.45, head: 1, offsetY: -0.055 });
const female = defaults.scaleFor('longoran', 'female');
assert.deepEqual(JSON.parse(JSON.stringify(female)), { x: 1.1303, y: 2.78, legLength: 2.78, head: 1.064, offsetY: -0.055 });
assert.equal(defaults.scaleFor('tletingan', 'male').legLength, 0.85, 'Tletingan keeps its own short/stocky default, independent of Longoran');

// Execute the actual Full Character Scale save bridge: the old 200% cap used to turn a valid female height of 209.4% back into 200% after reload.
function restoreScaleBridge(savedScales, existingMigrationKeys = []) {
  const items = new Map([['hobunjiFullCharacterRigScales.v2', JSON.stringify(savedScales)]]); // Real localStorage key used by previous Animation Author sessions.
  for (const key of existingMigrationKeys) items.set(key, '1'); // Simulate returning users whose earlier migrations already ran.
  const localStorage = {
    getItem(key) { return items.has(key) ? items.get(key) : null; },
    setItem(key, value) { items.set(key, value); },
    removeItem(key) { items.delete(key); },
  }; // Exercises persistence and migration without modifying a browser or player profile.
  const authorWindow = {
    HobunjiCharacterRigScaleDefaults: defaults,
    HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: {
      'longoran::male': { species: 'longoran', gender: 'male', anatomy: {} },
      'longoran::female': { species: 'longoran', gender: 'female', anatomy: {} },
      'tletingan::male': { species: 'tletingan', gender: 'male', anatomy: {} },
      'nuhongan::male': { species: 'nuhongan', gender: 'male', anatomy: {} },
      'nuhongan::female': { species: 'nuhongan', gender: 'female', anatomy: {} },
    } },
  }; // Canonical shared profile records updated by setRigScale.
  const document = {
    documentElement: { dataset: {} },
    addEventListener() {},
    getElementById() { return null; },
  }; // No viewport is needed for the storage-only bridge tests.
  vm.runInNewContext(read('docs/js/character-scale-comparison-host-bridge.js'), {
    window: authorWindow, document, localStorage, location: { pathname: '/tools/animation-author/index.html' },
    setInterval() { return 1; }, clearInterval() {}, console,
  });
  return { host: authorWindow.HobunjiAnimationAuthorScaleHost, items, profiles: authorWindow.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters };
}

const priorSavedScales = { // Rounds previous canonical defaults as the Full Character Scale export does.
  'longoran::male': v22Male,
  'longoran::female': { x: 1.1438, y: 1.335, head: 0.8824, offsetY: 0 },
  'tletingan::male': { x: 0.91, y: 0.85, head: 0.8, offsetY: 0 },
};
const migratedBridge = restoreScaleBridge(priorSavedScales);
assert(near(migratedBridge.host.rigScaleFor('longoran', 'female').y, female.y), 'old default female save must migrate to the current default');
assert(near(restoreScaleBridge({ 'longoran::female': v22Female }).host.rigScaleFor('longoran', 'female').y, female.y), 'v22 female default migrates too');
assert(near(migratedBridge.profiles['longoran::female'].anatomy.rigScaleY, female.y), 'the live female rig must see the migrated height');
assert(near(migratedBridge.host.rigScaleFor('longoran', 'male').legLength, male.legLength) && near(migratedBridge.host.rigScaleFor('longoran', 'male').y, male.y), 'a stored copy of the old shipped (v22) male default migrates to the new lanky default');
assert.equal(migratedBridge.host.rigScaleFor('tletingan', 'male').x, 0.91, 'unrelated species saved scales must not be changed');
assert(near(JSON.parse(migratedBridge.items.get('hobunjiFullCharacterRigScales.v2'))['longoran::female'].y, female.y), 'migration must persist the full female height to storage');
const customBridge = restoreScaleBridge({ 'longoran::female': { x: 1.2, y: 3.25, head: 0.95, offsetY: 0.1 } });
assert.equal(customBridge.host.rigScaleFor('longoran', 'female').y, 3.25, 'genuinely customized female scales must not be migrated or capped');
assert.equal(customBridge.host.setRigScale('longoran', 'female', { x: 1.1303, y: 4, head: 1.064, offsetY: -0.055 }).y, 4, 'full 400% editor upper limit must survive save/restore');

// Exact old Nuhongan editor defaults must update even when earlier limb migrations are marked complete.
const priorNuhongan = { x: .68, y: .6375, head: .8, offsetY: 0, legLength: .6375, handScale: .6258125, footScale: .6258125 };
const previousMigrationKeys = ['hobunjiIndependentExtremityAxes.v1','hobunjiAuthoredExtremityScalars.v1','hobunjiMaoaoExtremityScalars.v1'];
const resized = restoreScaleBridge({ 'nuhongan::male': priorNuhongan, 'nuhongan::female': { x: .732, y: .6675, head: .8824, offsetY: 0, legLength: .6675, handScale: .64726875, footScale: .71724375 } }, previousMigrationKeys);
for (const gender of ['male','female']) {
  const expected = defaults.uploadedScaleRestoreValues['nuhongan::'+gender];
  const saved = resized.host.rigScaleFor('nuhongan', gender);
  for (const field of ['x','y','head','legLength','handScale','footScale']) assert(near(saved[field], expected[field]), `${gender} saved ${field} must migrate`);
  assert(near(resized.profiles['nuhongan::'+gender].anatomy.handScale, expected.handScale), 'live limb gets the same authored value');
}
assert.equal(resized.items.get('hobunjiNuhonganExtremityScalars.v2'), '1');
const supersededNuhongan = restoreScaleBridge({
  'nuhongan::male': { x: .578, y: .541875, head: .68, offsetY: 0, legLength: .541875, handScale: .531940625, footScale: .531940625 },
  'nuhongan::female': { x: .6222, y: .567375, head: .75004, offsetY: 0, legLength: .567375, handScale: .5501784375, footScale: .6096571875 },
}, [...previousMigrationKeys, 'hobunjiNuhonganExtremityScalars.v1']); // A browser that already loaded the 85% build must upgrade to 90%.
for (const gender of ['male','female']) {
  const saved = supersededNuhongan.host.rigScaleFor('nuhongan', gender);
  const expected = defaults.uploadedScaleRestoreValues['nuhongan::'+gender];
  for (const field of ['x','y','head','legLength','handScale','footScale']) assert(near(saved[field], expected[field]), '85% saved '+gender+' '+field+' must migrate');
}
assert.equal(supersededNuhongan.items.get('hobunjiNuhonganExtremityScalars.v2'), '1');
const customNuhongan = restoreScaleBridge({ 'nuhongan::male': { ...priorNuhongan, legLength: .8, handScale: .7 } }, previousMigrationKeys).host.rigScaleFor('nuhongan','male');
assert.equal(customNuhongan.legLength, .8, 'independent leg edit survives old default body migration');
assert.equal(customNuhongan.handScale, .7, 'independent hand edit survives migration');
assert.equal(customNuhongan.x, .612, 'only old default dimensions update');
// The last shipped body scales (before adults were drawn 1:1) migrate; edited legs and limbs survive.
const shipped = restoreScaleBridge({ 'tletingan::male': { ...defaults.previousBodyScales['tletingan::male'], head: defaults.scaleFor('tletingan','male').head, offsetY: 0, legLength: 1.3, handScale: .7 } }).host.rigScaleFor('tletingan', 'male');
assert.deepEqual([shipped.x, shipped.y, shipped.legLength, shipped.handScale], [1, 1, 1.3, .7]);
const w = { // Minimum donor registries for the same browser inheritance bridge.
  HobunjiCharacterRigScaleDefaults: scaleWindow.HobunjiCharacterRigScaleDefaults,
  SCRATCHBONES_CONFIG: { game: {
    appearanceEditor: { species: { tletingan: { label: 'Tletingan', genders: ['male', 'female'], male: { slots: [{slot:'hairFront'}] } } }, bodyPalettes: { tletingan: { male: ['m'] } } },
    assets: { pngPlaneAvatar: { behindView: { headUrls: { tletingan: { male: 'back' } } }, proceduralFeet: { species: { tletingan: { glb: 'sloth.glb' } }, footScale: { tletingan: { male: 1 } } } } },
    portrait: { armOnlyOpacityMask: { profiles: {} } },
  } },
  HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: { 'tletingan::male': { species: 'tletingan', gender: 'male', anatomy: { rigScaleX: 2, legLengthScale: 0.5, handScale: .9, footScale: 1 } } } },
  HobunjiHandModelProfiles: { data: { speciesModels: { tletingan: 'sloth' } }, mutate(fn) { fn(this.data); } },
  ConditionRegistry: { PLAYER_SPECIES: ['tletingan'] },
  _getMouthSpriteUrl(_expression, id) { return id; },
};
vm.runInNewContext(read('docs/js/longoran-species-runtime.js'), { window: w, console });
const bridge = w.HobunjiLongoranSpecies;
assert(bridge, 'Longoran must install its own runtime identity');
assert.equal(bridge.parentSpecies, 'tletingan');
assert.equal(bridge.gaitProfile.lurchDegrees, 19);
assert.equal(bridge.spineProfile.hunch, .15);
assert.equal(bridge.spineProfile.kyphosis, 1);
for (const gender of ['male', 'female']) {
  const exported = JSON.parse(JSON.stringify(bridge.tuningFor(gender))); // Every gender must match the approved per-gender author export.
  assert.deepEqual(exported.spine, { hunch: 0.15, sway: 0, kyphosis: 1 }, gender + ' uses approved spine tuning');
  assert.deepEqual(exported.gait, {
    style: 'maskbound-lurch', dragSide: 'right', cadence: 0.66,
    stance: 0.74, dragLift: 0.09, lurchDegrees: 19,
  }, gender + ' uses approved gameplay gait tuning');
}

assert.equal(w.SCRATCHBONES_CONFIG.game.appearanceEditor.species.longoran.parentSpecies, 'tletingan');
assert.equal(w.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.behindView.headUrls.longoran.male, 'back');
assert.equal(w.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.proceduralFeet.species.longoran.glb, 'sloth.glb');
assert.equal(w.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['longoran::male'].anatomy.rigScaleX, undefined);
assert.equal(w.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['longoran::male'].anatomy.legLengthScale, undefined, 'a seeded Tletingan leg length must not override the lanky Longoran default');
assert.equal(w.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['longoran::male'].anatomy.handScaleAxes, undefined, 'Donor axes must yield to uniform Longoran defaults');
assert.equal(w.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['longoran::male'].anatomy.footScaleAxes, undefined, 'Donor axes must yield to uniform Longoran defaults');
assert(w.ConditionRegistry.PLAYER_SPECIES.includes('longoran'));
assert.equal(w._getMouthSpriteUrl('talk', 'longoran'), 'tletingan');
assert.equal(bridge.rollSubspecies(() => .0499), 'longoran');
assert.equal(bridge.rollSubspecies(() => .05), 'nuhongan');
assert.equal(bridge.rollSubspecies(() => .21), 'tletingan');

const spineWindow = { HobunjiLongoranSpecies: bridge }; // Explicit per-character overrides must still be supported.
vm.runInNewContext(read('docs/js/character-spine.js'), { window: spineWindow });
assert.equal(spineWindow.HobunjiCharacterSpine.resolve({ speciesId: 'longoran' }).hunch, .15);
assert.equal(spineWindow.HobunjiCharacterSpine.resolve({ speciesId: 'tletingan' }).hunch, 0);
assert.equal(spineWindow.HobunjiCharacterSpine.resolve({ speciesId: 'longoran', spine: { hunch: .2 } }).hunch, .2);
const maskbound = read('docs/js/combat/combat-maskbound-guardian.js'); // Existing strongest lurch value is authoritative.
const maskboundMax = Math.max(...Array.from(maskbound.matchAll(/lurchDegrees:\s*([0-9.]+)/g), match => Number(match[1])));
assert.equal(bridge.gaitProfile.lurchDegrees, maskboundMax);

const bands = JSON.parse(read('docs/config/bandits/bandit-gang-config.json'));
const totals = bands.speciesWeights;
const total = Object.values(totals).reduce((sum, value) => sum + value, 0);
const slagothim = totals.tletingan + totals.nuhongan + totals.longoran;
assert(near(total, 100));
assert(near(slagothim, 5)); // Overall Slagothim bandit frequency is unchanged.
assert(near(totals.longoran / slagothim, .05));
assert(near(totals.nuhongan / totals.tletingan, .2));
assert(near(bands.gruntVariants.slagothimBeastmaster.speciesWeights.longoran, 5));
assert(read('docs/js/bandit-camps.js').includes('variant?.speciesWeights'), 'Beastmasters must roll derived Slagothim');
assert(read('docs/js/combat/combat-bandit.js').includes('await loadBanditSpeciesDef(parentId)'), 'Inherited bandit clothing must be usable');
const traderWindow = {};
vm.runInNewContext(read('docs/js/slagothim-traders.js'), { window: traderWindow, console });
const rollTrader = traderWindow.SlagothimTraders.__test.rollTraderSpecies;
const traderCounts = { tletingan: 0, nuhongan: 0, longoran: 0 };
for (let i = 0; i < 1000; i++) traderCounts[rollTrader(() => (i + .5) / 1000)]++;
assert.deepEqual(traderCounts, { tletingan: 600, nuhongan: 300, longoran: 100 });
assert(read('docs/js/onboarding-character-creation-redesign.js').includes('data-ob-subspecies="longoran"'), 'Creator must expose the subspecies');
assert.match(read('docs/js/procedural-leg-animation.js'), /speciesId === 'longoran'[^\n]+HobunjiLongoranSpecies\?\.gaitFor/, 'Normal Longoran walkers need the authored gender-specific Maskbound gait');
assert(read('docs/js/attachment-rig-latest-authored-snapshot.js').includes('longoran-species-runtime.js?v='), 'Runtime must load before avatar creation');

// The Animation Author writes the same Longoran values that game avatars read at construction.
const savedTuning = new Map(); // Simulates same-origin localStorage shared by authoring and gameplay.
w.localStorage = {
  getItem: key => savedTuning.get(key) || null,
  setItem: (key, value) => { savedTuning.set(key, value); },
  removeItem: key => { savedTuning.delete(key); },
};
const initial = bridge.tuningSnapshot(); // Checks independent species-wide spine and walking-gait defaults.
assert.equal(initial.spineProfile.hunch, 0.15);
assert.equal(initial.gaitProfile.lurchDegrees, 19);
assert.equal(bridge.applyTuning({
  spineProfile: { hunch: .6, kyphosis: .92, sway: 'not-a-number' },
  gaitProfile: { lurchDegrees: 28, cadence: .55, stance: .68, dragLift: .12, dragSide: 'left' },
}, { persist: false }), true);
assert.equal(bridge.spineProfile.hunch, .6);
assert.equal(bridge.spineProfile.kyphosis, .92);
assert.equal(bridge.gaitProfile.lurchDegrees, 25, 'lurch input must clamp to the procedural-leg solver maximum');
assert.equal(bridge.gaitProfile.dragSide, 'left');
assert.equal(bridge.gaitProfile.cadence, .55);
assert.equal(bridge.spineProfile.sway, 0, 'invalid input cannot write NaN into the spine');
assert.equal(savedTuning.size, 0, 'dragging the slider should not write to storage on every frame');
assert.equal(bridge.persistTuning(), true);
assert.equal(JSON.parse(savedTuning.get(bridge.tuningStorageKey)).gaitProfile.dragSide, 'left');
assert.equal(JSON.parse(savedTuning.get(bridge.tuningStorageKey)).spineProfile.hunch, .6);
bridge.resetTuning();
assert.equal(bridge.spineProfile.hunch, initial.spineProfile.hunch);
assert.equal(bridge.gaitProfile.lurchDegrees, initial.gaitProfile.lurchDegrees);
assert.equal(bridge.gaitProfile.dragSide, initial.gaitProfile.dragSide);
assert.equal(savedTuning.size, 0, 'reset discards persisted species-wide authoring edits');

// The head-scale runtime must not undo a Longoran's permanent spine drop when a
// later hand attachment reapplies whole-rig scale with per-NPC age=0.
const compensatedWindow = {
  HobunjiCharacterRigScaleDefaults: scaleWindow.HobunjiCharacterRigScaleDefaults,
  HobunjiCharacterSpine: spineWindow.HobunjiCharacterSpine,
  HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: {} },
};
vm.runInNewContext(read('docs/js/character-rig-scale.js'), {
  window: compensatedWindow,
  location: { pathname: '/game/' }, // The shared scale module checks the tool route before installing Animation Author handlers.
  setInterval: () => 1,
  clearInterval: () => {},
  console,
});
const bone = () => ({
  scale: { x: 1, y: 1, z: 1, set(x, y, z) { Object.assign(this, { x, y, z }); } },
  position: { x: 0, y: 0, z: 0 },
  userData: {},
  updateMatrix() {},
}); // Supplies exactly the native bone contract consumed by HeadCompensation.
const headBone = bone(); // Separate head-only bone receives the effective vertical offset.
const neck = bone(); // Required for the existing findNeckRig predicate.
const root = {
  userData: {
    portraitModelHeight: 1,
    hobunjiSpine: { hunch: .75 },
    neckRig: { neckJoint: neck, headScaleJoint: headBone, splineNodes: [{}] },
  },
};
assert.equal(compensatedWindow.HobunjiCharacterRigScale.applyHeadCompensation(root, 'longoran', 'male', {}, 0), true);
const authoredHeadOffset = scaleWindow.HobunjiCharacterRigScaleDefaults.scaleFor('longoran', 'male').offsetY; // The new approved -5.5% head nudge composes with, rather than replacing, the permanent hunch drop.
const expectedOffset = authoredHeadOffset + compensatedWindow.HobunjiCharacterRigScale.ageHunchFraction(.75)
  + spineWindow.HobunjiCharacterSpine.profileFor(.75).shoulderDrop;
assert(near(headBone.position.y, expectedOffset), 'Longoran portrait must keep bound spine drop after age=0 scale reapplication');
root.userData.hobunjiSpine = { hunch: .2 }; // Explicit actor spine beats the species' default in the same runtime.
compensatedWindow.HobunjiCharacterRigScale.applyHeadCompensation(root, 'longoran', 'male', {}, 0);
const newOffset = authoredHeadOffset + compensatedWindow.HobunjiCharacterRigScale.ageHunchFraction(.2)
  + spineWindow.HobunjiCharacterSpine.profileFor(.2).shoulderDrop;
assert(near(headBone.position.y, newOffset), 'Explicit spine edits must not accumulate or retain the earlier larger drop');

console.log('Longoran inheritance, posture, runtime head compensation, editable gait and spawn weighting checks passed.');
