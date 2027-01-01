'use strict';
const assert = require('node:assert/strict'); // Verifies age-wide rig transforms, editor input contracts, and persisted defaults.
const fs = require('node:fs'); // Reads the shipped editor and family modules rather than test-only implementations.
const vm = require('node:vm'); // Runs browser-only stage logic without starting WebGL or the game.
const editorSource = fs.readFileSync('docs/js/character-scale-comparison.js', 'utf8'); // Production lineup implementation under test.
const cameraSource = fs.readFileSync('docs/js/character-scale-comparison-camera.js', 'utf8'); // Legacy camera must not restore click selection.
const inputSource = fs.readFileSync('docs/js/character-scale-comparison-body-input-guard.js', 'utf8'); // Body/head edits must preserve the active growth stage.
const presentationSource = fs.readFileSync('docs/js/character-scale-comparison-presentation.js', 'utf8'); // Raw PNG head edits must preserve the same stage.
const familySource = fs.readFileSync('docs/js/romance-family.js', 'utf8'); // Runtime family avatars consume the exported age-wide phase values.
const bootstrap = fs.readFileSync('docs/js/attachment-rig-latest-authored-snapshot.js', 'utf8'); // Confirms canonical family defaults load before the editor.

assert(!editorSource.includes('function pickAt('), 'viewport click selection must not exist in the primary comparison editor');
assert(!cameraSource.includes('function installPicking('), 'legacy camera helper cannot reinstall viewport click selection');
assert(editorSource.includes("querySelector('#maaFullScaleChoose').addEventListener('change'"), 'selection dropdown must be wired');
assert(editorSource.includes('visibility:visible!important'), 'editor panel must stay visible while the scale tab is selected');
assert(editorSource.includes('setAgeMode(event.target.value)'), 'all age stages must be selectable from the visible panel');
assert(editorSource.includes('retryLateAgeLimbs()'), 'late-loading GLBs must receive age-wide limb modifiers');
assert(inputSource.includes('comparisonApi().refreshSelectedPreview()'), 'guarded body inputs must reapply stage modifiers');
assert(presentationSource.includes('comparisonApi().refreshSelectedPreview()'), 'raw head controls must reapply stage modifiers');
assert(familySource.includes("phase === 'child' ? cfg().childLimbModifiers"), 'family child hands and feet must use shared runtime settings');
assert(bootstrap.indexOf('romance-config.js') < bootstrap.indexOf('character-scale-comparison.js'),
  'the editor must read age defaults from the same gameplay configuration used by family NPCs');

const stored = new Map(); // Simulates the browser's authoring autosave without touching real preferences.
const fields = new Map(); // Provides observable mobile-friendly age UI controls.
const getField = id => {
  if (!fields.has(id)) fields.set(id, { value: '', hidden: false, textContent: '', style: {}, offsetParent: {}, setAttribute() {} });
  return fields.get(id);
};
const applied = []; // Captures complete age-and-species transforms passed to the real shared API.
const visuals = new Map(); // Four distinct GLB visual roots for one representative preview rig.
for (const side of ['left','right']) for (const kind of ['hand_visual','foot']) {
  visuals.set(side + '_' + kind, { scale: { x: 2, y: 3, z: 4, set(x,y,z) { this.x=x; this.y=y; this.z=z; } }, updateMatrix() {} });
}
const stageRoot = {
  isObject3D: true,
  getObjectByName(name) { return visuals.get(name) || null; },
};
const entry = { key: 'mao-ao::female', species: 'mao-ao', gender: 'female', group: stageRoot,
  profile: { anatomy: { rigScaleX: 1.2, rigScaleY: 1.5, headScale: 1.1, headOffsetY: .05 } },
  npc: { id: 'example' },
};
const window = {
  HobunjiRomanceConfig: { family: { phaseScales: {
    basket: { body: .32, head: .5, hand: 1.2, foot: 1.2 },
    toddler: { body: .4, head: .66, hand: 1, foot: 1 },
  } } },
  SCRATCHBONES_CONFIG: { game: { assets: { pngPlaneAvatar: {
    childScaleMultiplier: .5, childHeadScaleMultiplier: .72,
  } } } },
  HobunjiCharacterRigScale: {
    scaleFor() { return { x: 1.2, y: 1.5, head: 1.1, offsetY: .05 }; },
    applyToParent(root, species, gender, values) { applied.push({ root, species, gender, values }); },
  },
  ProceduralHandFrameDriver: { syncNow() {} },
  HobunjiAnimationAuthorScaleHost: { npcAgeFor() { return 0; } },
};
const context = vm.createContext({
  window, URL, console, location: { pathname: '/tools/animation-author/index.html', href: 'https://test.invalid/tools/animation-author/index.html' },
  document: { getElementById: getField },
  localStorage: {
    getItem(key) { return stored.get(key) || null; },
    setItem(key, value) { stored.set(key, value); },
    removeItem(key) { stored.delete(key); },
  },
  setTimeout() { return 1; }, clearTimeout() {},
  setInterval() { return 1; }, clearInterval() {},
});
const exposed = editorSource.replace('  install();\n})();', `
  window.__ageTest = {
    init() { loadAgeModifiers(); active = true; entries = [window.__ageEntry]; syncAgeControls(); },
    setAgeMode, applyAgeModifiers, ageValues, loadAgeModifiers, get ageMode() { return ageMode; },
    configure(next,chosen) { entries=next; selected=chosen; loadAgeModifiers(); syncAgeControls(); },
    choose(entry) { selected=entry; syncAgeControls(); },
    editIndividualAge, editSpeciesGenderAgeMultiplier, speciesGenderAgeMultipliers, editAgeStageOverall, ageStageOverall, editAgeIdentityOverall, ageIdentityOverall,
    bakeConvergence, previewOverall, bakeOverall, previewAgeValues, syncAgeControls,
    individualAgeValues, get overall() {return overallFactorFor();},
    get ageSpeciesGenderMultipliers() { return clone(ageSpeciesGenderMultipliers); },
    get ageProfiles() { return clone(ageProfiles); },
  };
})();`);
assert.notEqual(exposed, editorSource, 'the production editor exposes its private test seam');
window.__ageEntry = entry;
window.__ageFields = fields;
vm.runInContext(exposed, context);
const api = window.__ageTest;
api.init();
api.setAgeMode('baby');
assert.equal(applied.at(-1).values.x, 1.2 * .32, 'baby body width composes with species width');
assert.equal(applied.at(-1).values.y, 1.5 * .32, 'baby body height composes with species height');
assert.equal(applied.at(-1).values.head, 1.1 * .5, 'baby head multiplier composes independently from body');
assert.equal(visuals.get('left_hand_visual').scale.x, 2 * 1.2, 'baby hands match the family GLB scale');
assert.equal(visuals.get('right_foot').scale.y, 3 * 1.2, 'baby feet match the family GLB scale');

api.applyAgeModifiers('width', '36');
api.applyAgeModifiers('height', '44');
api.applyAgeModifiers('hand', '150');
assert.equal(applied.at(-1).values.x, 1.2 * .36, 'global width edit is independent of height');
assert.equal(applied.at(-1).values.y, 1.5 * .44, 'global height edit is independent of width');
assert.equal(applied.at(-1).values.legLength, 1.5 * .44, 'leg length follows stage Height instead of Width');
assert.equal(visuals.get('left_hand_visual').scale.x, 3, 'changing stage width and height cannot resize hand geometry');
assert.equal(JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1')).modifiers.baby.width, .36,
  'baby width persists separately');
assert.equal(JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1')).modifiers.baby.height, .44,
  'baby overrides persist in a dedicated key, not the species rig profile');
assert.equal(entry.profile.anatomy.rigScaleX, 1.2, 'age modifiers never mutate canonical species anatomy');

api.setAgeMode('toddler');
assert.equal(applied.at(-1).values.head, 1.1 * .66, 'toddler uses canonical gameplay phase defaults');
assert.equal(visuals.get('left_hand_visual').scale.x, 2, 'toddler restores the original hand scale');
api.setAgeMode('child');
assert.equal(applied.at(-1).values.x, 1.2 * .5, 'child body is the standard PNGPlaneAvatar size');
assert.equal(applied.at(-1).values.head, 1.1 * .72, 'child head is the standard PNGPlaneAvatar size');
api.setAgeMode('adult');
assert.equal(applied.at(-1).values.x, 1.2, 'returning to adult restores canonical authored width');
assert.equal(visuals.get('right_foot').scale.z, 4, 'returning to adult restores original foot geometry size');
assert(editorSource.includes('maaFullScaleAgeRange${name}'), 'rendered stage UI retains the dynamic species+gender age-control IDs');
assert(editorSource.includes('maaFullScaleAgeGlobalRange${name}'), 'global age-stage multipliers render their own controls for every stage');
assert(editorSource.includes('maaFullScaleAgeEffective${name}'), 'species+gender rows show the effective global x ratio readout');
assert(editorSource.includes('multipliers on top of global'), 'global and species+gender multipliers are clearly separated in the tab');
// Old v1 body-only autosaves must hydrate both new axes, not erase established presets.
stored.set('hobunjiFullCharacterScale.ageModes.v1', JSON.stringify({ schema: 'hobunji.character-age-rig-modifiers.v1', modifiers: { baby: { body: .37, head: .55, hand: 1.6, foot: 1.1 } } }));
api.loadAgeModifiers();
assert.equal(api.ageValues().width, 1, 'adult remains unmodified after legacy migration');
api.setAgeMode('baby');
assert.equal(api.ageValues().width, .37, 'legacy baby body initializes width');
assert.equal(api.ageValues().height, .37, 'legacy baby body initializes height');
assert.equal(api.ageValues().head, .55, 'legacy head authoring survives migration');
api.setAgeMode('adult');
api.setAgeMode('nonexistent');
assert.equal(api.ageMode, 'adult', 'unexpected saved/UI stage names are rejected');
// Exercise the real shared per-profile implementation and actual private editor handlers.
stored.delete('hobunjiFullCharacterScale.ageModes.v1');
vm.runInContext(fs.readFileSync('docs/js/character-age-rig-config.js','utf8'),context);
const other = {...entry,key:'mashtzarr::female',species:'mashtzarr',group:{...stageRoot},profile:{anatomy:{}}};
const liveAdult = new Map(); // Mock only host persistence and geometry, not stage composition or bake math.
window.HobunjiCharacterRigScale.scaleFor = (species,gender)=>liveAdult.get(species+'::'+gender)||{x:1.2,y:1.5,legLength:1.5,head:1.1,offsetY:0};
window.HobunjiAnimationAuthorScaleHost.setRigScale=(species,gender,scale)=>{liveAdult.set(species+'::'+gender,scale);return scale;};
window.HobunjiCharacterRigScaleDefaults={uploadedScaleRestoreValues:{[entry.key]:{},[other.key]:{}}};
window.HobunjiCharacterDimensions={dimensionsFor(species){return {body:{width:species==='mashtzarr'?2:1},height:species==='mashtzarr'?1.6:1,factors:{modelHeight:1}};}};
api.configure([entry,other],entry);
api.setAgeMode('baby');
assert.equal(api.individualAgeValues(other).head,.5802200000000001*.9*.6,'baby head derives from the exported toddler head');
api.setAgeMode('toddler');
assert.equal(api.individualAgeValues(other).head,.5802200000000001*.7,'the editor uses the exported toddler head preset');
api.setAgeMode('baby');
const otherBefore=api.individualAgeValues(other).width;
api.editIndividualAge('width','123.4');
assert.equal(api.individualAgeValues(entry).width,1.234,'selected identity has its own width');
assert.equal(api.individualAgeValues(other).width,otherBefore,'another species/gender retains its own width');
api.choose(other);
api.editIndividualAge('head','52');
assert.equal(api.individualAgeValues(other).head,.52);
assert.equal(api.individualAgeValues(entry).head,.866*.9*.6,'editing one identity leaves the derived baby head of another intact');
api.applyAgeModifiers('widthConvergence','45');
api.applyAgeModifiers('heightConvergence','30');
const beforeBake=[entry,other].map(e=>api.previewAgeValues(e));
api.bakeConvergence();
assert.equal(api.ageValues().widthConvergence,0);assert.equal(api.ageValues().heightConvergence,0);
for(const [i,e] of [entry,other].entries()) for(const axis of ['width','height','head','hand','foot']) assert.ok(Math.abs(api.previewAgeValues(e)[axis]-beforeBake[i][axis])<1e-10,'convergence bake preserves preview '+axis);
api.applyAgeModifiers('widthConvergence','35');
const unscaled = [entry,other].map(e=>api.previewAgeValues(e)); // Convergence remains active while testing Overall Scale.
const passesBefore = applied.length; // An overall drag should only recompose its target rig.
api.previewOverall('75');
assert.equal(applied.length, passesBefore + 1);
assert.equal(applied.at(-1).species, other.species);
assert.deepEqual(api.previewAgeValues(entry), unscaled[0], 'overall preview leaves the other identity alone');
assert.ok(Math.abs(api.previewAgeValues(other).width - unscaled[1].width * .75) < 1e-10);
api.choose(entry);
assert.equal(api.overall, 1, 'selecting a different identity does not inherit its draft');
api.choose(other);
assert.equal(api.overall, .75, 'returning to the same identity restores its draft');
const scaledBefore=[entry,other].map(e=>api.previewAgeValues(e));
api.bakeOverall();
assert.equal(api.overall,1);
for(const [i,e] of [entry,other].entries()) for(const axis of ['width','height','head','hand','foot']) assert.ok(Math.abs(api.previewAgeValues(e)[axis]-scaledBefore[i][axis])<1e-10,'overall bake preserves preview '+axis);
api.bakeConvergence();
const savedBaby=api.individualAgeValues(entry).width;
api.choose(entry);
api.setAgeMode('toddler');
const toddlerWidth=window.HobunjiCharacterAgeRigConfig.repositoryProfiles().toddler[entry.key].width;
assert.equal(api.individualAgeValues(entry).width,toddlerWidth,'baby bake leaves toddler proportions alone');
assert.equal(api.individualAgeValues(entry).height,window.HobunjiCharacterAgeRigConfig.repositoryProfiles().toddler[entry.key].height,'baby bakes leave the exported toddler height alone');
assert.ok(Math.abs(window.HobunjiCharacterAgeRigConfig.repositoryProfiles().baby[entry.key].height/window.HobunjiCharacterAgeRigConfig.repositoryProfiles().toddler[entry.key].height-.8*.6/.7)<1e-12,'repository baby height is 80% of toddler height at the baby stage size');
const otherToddler = api.individualAgeValues(other);
api.previewOverall('125');api.bakeOverall();
assert.deepEqual(api.individualAgeValues(other), otherToddler, 'toddler bake preserves other identities');
assert.equal(api.individualAgeValues(entry).width,toddlerWidth*1.25);
api.setAgeMode('child');
assert.equal(api.individualAgeValues(entry).width,.5,'toddler bake leaves child proportions alone');
// Mao'ao (the selected entry) is the child standard: unchanged child values
// and a species+gender multiplier of exactly 1 on every axis; every other
// identity's child row sits at mao'ao's gender-matched fraction between its
// toddler and adult rigs, and global x ratio recomposes the bake.
{
  const repository = window.HobunjiCharacterAgeRigConfig.repositoryProfiles();
  assert.deepEqual({width:api.individualAgeValues(entry).width,height:api.individualAgeValues(entry).height,
    head:api.individualAgeValues(entry).head,hand:api.individualAgeValues(entry).hand,foot:api.individualAgeValues(entry).foot},
    {width:.5,height:.5,head:.72,hand:1,foot:1},'mao-ao child values are unchanged in the editor');
  for (const axis of ['width','height','head','hand','foot'])
    assert.equal(api.speciesGenderAgeMultipliers(entry)[axis],1,'mao-ao child '+axis+' species+gender multiplier is exactly 1');
  const otherChild = api.individualAgeValues(other);
  assert.deepEqual({width:otherChild.width,height:otherChild.height,head:otherChild.head,hand:otherChild.hand,foot:otherChild.foot},
    {width:.473369258932557,height:.4769844357372115,head:.4824,hand:.9,foot:.9},
    'other child row is the toddler-to-adult interpolation at the mao-ao female fraction');
  for (const axis of ['width','height','head','hand','foot']) {
    assert.equal(otherChild[axis], repository.child[other.key][axis],
      'other child '+axis+' matches the baked repository profile');
    assert.ok(Math.abs(api.ageValues()[axis] * api.speciesGenderAgeMultipliers(other)[axis] - otherChild[axis]) < 1e-12,
      'other child '+axis+' global x species+gender multiplier equals the baked profile');
  }
  const savedChild = JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1'));
  assert.equal(Object.keys(savedChild.profiles.child).length,26,'child preset persists in the age autosave');
  assert.equal(Object.keys(savedChild.speciesGenderMultipliers.child).length,26,'child species+gender multipliers persist in the age autosave');
  assert.ok(Math.abs(savedChild.speciesGenderMultipliers.child[other.key].height
    - api.speciesGenderAgeMultipliers(other).height) < 1e-12,'persisted child ratio matches the editor ratio');
}
api.previewOverall('115');
assert.equal(api.overall, 1.15);
api.setAgeMode('adult');
assert.equal(api.overall, 1, 'drafts are independent by stage');
const otherAdult = applied.filter(item=>item.species===other.species).at(-1).values;
api.previewOverall('80');
assert.deepEqual(applied.filter(item=>item.species===other.species).at(-1).values, otherAdult);
const adultPreview=applied.filter(item=>item.species===entry.species).at(-1).values;
api.bakeOverall();
assert.equal(api.overall,1);
assert.deepEqual([...liveAdult.keys()], [entry.key], 'adult bake writes only the selected species and gender');
const adultBaked=applied.filter(item=>item.species===entry.species).at(-1).values;
for(const axis of ['x','y','legLength','head'])assert.ok(Math.abs(adultPreview[axis]-adultBaked[axis])<1e-10,'adult bake preserves preview '+axis);
api.setAgeMode('baby');
assert.ok(Math.abs(api.previewAgeValues(entry).width*liveAdult.get(entry.key).x-savedBaby*1.2)<1e-10,'adult overall bake does not change young world width');
api.setAgeMode('child');
assert.equal(api.overall, 1.15, 'adult bake preserves the separate child draft');
api.bakeOverall();
assert.equal(api.individualAgeValues(entry).width * liveAdult.get(entry.key).x, .5 * 1.15 * 1.2, 'child bake applies the selected draft at the current adult reference');
api.setAgeMode('baby');
api.loadAgeModifiers();
assert.equal(api.ageValues().widthConvergence,0,'pending convergence resets on reload');
assert.ok(Math.abs(api.previewAgeValues(entry).width*liveAdult.get(entry.key).x-savedBaby*1.2)<1e-10,'baked age profile reloads without drift');
// Global multipliers and species+gender multipliers compose: effective = global x ratio.
api.choose(entry);
api.setAgeMode('baby');
api.syncAgeControls();
for (const name of ['Width','Height','Head','Hands','Feet']) {
  assert.notEqual(window.__ageFields.get('maaFullScaleAgeGlobalRange' + name)?.value, undefined, 'global ' + name + ' control renders');
  assert.notEqual(window.__ageFields.get('maaFullScaleAgeRange' + name)?.value, undefined, 'species+gender ' + name + ' control renders');
  assert.match(window.__ageFields.get('maaFullScaleAgeEffective' + name)?.textContent || '', /effective$/, 'effective ' + name + ' readout renders');
}
assert.equal(window.__ageFields.get('maaFullScaleAgeIdentityTitle').textContent, 'Mao-Ao female', 'species+gender section names the selected identity');
const globalBefore = { ...api.ageValues() };
const entryBefore = api.individualAgeValues(entry);
const otherBeforeGlobal = api.individualAgeValues(other);
api.applyAgeModifiers('width', String(globalBefore.width * 100 * 1.25)); // +25% global width.
assert.ok(Math.abs(api.individualAgeValues(entry).width - entryBefore.width * 1.25) < 1e-10, 'global edit moves the selected identity effective width');
assert.ok(Math.abs(api.individualAgeValues(other).width - otherBeforeGlobal.width * 1.25) < 1e-10, 'global edit moves every identity effective width');
assert.ok(Math.abs(api.speciesGenderAgeMultipliers(entry).width - entryBefore.width / globalBefore.width) < 1e-10, 'global edit preserves the species+gender ratio');
const otherBeforeRatio = api.individualAgeValues(other);
api.editSpeciesGenderAgeMultiplier('width', '150');
assert.ok(Math.abs(api.individualAgeValues(entry).width - api.ageValues().width * 1.5) < 1e-10, 'species+gender multiplier composes on top of global');
assert.deepEqual(api.individualAgeValues(other), otherBeforeRatio, 'species+gender edit does not leak to other identities');
const savedAge = JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1'));
assert.ok(Math.abs(savedAge.speciesGenderMultipliers.baby[entry.key].width - 1.5) < 1e-10, 'ratio layer persists in the age autosave');
assert.ok(Math.abs(savedAge.profiles.baby[entry.key].width - api.ageValues().width * 1.5) < 1e-10, 'baked profile stays global x ratio for export/gameplay');
// Every stage exposes global controls, not just baby.
for (const stage of ['toddler', 'child']) {
  api.setAgeMode(stage);
  api.syncAgeControls();
  assert.equal(window.__ageFields.get('maaFullScaleAgeGlobalNumWidth').value, String(Math.round(api.ageValues().width * 1000) / 10), stage + ' global width control shows the stage global');
  assert.equal(window.__ageFields.get('maaFullScaleAgeTitle').textContent, stage, stage + ' global section is titled for the stage');
}
// Old saves (absolute profiles, no ratio field) load with identical effective values.
api.setAgeMode('baby');
const effectiveBeforeOldSave = api.individualAgeValues(entry);
const oldSave = JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1'));
delete oldSave.speciesGenderMultipliers;
stored.set('hobunjiFullCharacterScale.ageModes.v1', JSON.stringify(oldSave));
api.loadAgeModifiers();
assert.deepEqual(api.individualAgeValues(entry), effectiveBeforeOldSave, 'old save without ratios loads with identical effective values');
assert.ok(Math.abs(api.speciesGenderAgeMultipliers(entry).width - 1.5) < 1e-10, 'ratios are derived from baked profiles on old-save load');
// Additive overall sliders: effective = global x ratio + stage overall + identity overall.
assert.equal(api.ageStageOverall(), 0, 'old save without stage overall defaults to 0 points');
assert.equal(api.ageIdentityOverall(entry), 0, 'old save without identity overall defaults to 0 points');
assert.notEqual(window.__ageFields.get('maaFullScaleAgeOverallRange')?.value, undefined, 'stage overall control renders');
assert.notEqual(window.__ageFields.get('maaFullScaleAgeIdentityOverallRange')?.value, undefined, 'identity overall control renders');
const beforeOverall = api.individualAgeValues(entry);
const otherBeforeOverall = api.individualAgeValues(other);
api.editAgeStageOverall('20'); // +20 percentage points, all species+genders.
assert.equal(api.ageStageOverall(), .2, 'stage overall edits the current stage');
for (const axis of ['width','height','head','hand','foot']) {
  assert.ok(Math.abs(api.individualAgeValues(entry)[axis] - (beforeOverall[axis] + .2)) < 1e-10, 'stage overall adds points to selected ' + axis);
  assert.ok(Math.abs(api.individualAgeValues(other)[axis] - (otherBeforeOverall[axis] + .2)) < 1e-10, 'stage overall adds points to every identity ' + axis);
}
api.editAgeIdentityOverall('10'); // +10 points, selected species+gender only.
assert.equal(api.ageIdentityOverall(entry), .1, 'identity overall edits selected identity');
assert.equal(api.ageIdentityOverall(other), 0, 'identity overall does not leak to other identities');
for (const axis of ['width','height','head','hand','foot']) {
  assert.ok(Math.abs(api.individualAgeValues(entry)[axis] - (beforeOverall[axis] + .3)) < 1e-10, 'both additive layers compose on ' + axis);
  assert.ok(Math.abs(api.individualAgeValues(other)[axis] - (otherBeforeOverall[axis] + .2)) < 1e-10, 'other identity keeps only stage layer on ' + axis);
}
assert.ok(Math.abs(api.speciesGenderAgeMultipliers(entry).width - 1.5) < 1e-10, 'additive overalls preserve species+gender ratio');
const savedOverall = JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1'));
assert.equal(savedOverall.ageStageOverallAdditives.baby, .2, 'stage overall persists in autosave');
assert.equal(savedOverall.ageIdentityOverallAdditives.baby[entry.key], .1, 'identity overall persists in autosave');
assert.ok(Math.abs(savedOverall.profiles.baby[entry.key].width - (api.ageValues().width * 1.5 + .3)) < 1e-10, 'baked profile is global x ratio + both additives');
api.setAgeMode('toddler');
assert.equal(api.ageStageOverall(), 0, 'stage overall is per-stage');
assert.equal(api.ageIdentityOverall(entry), 0, 'identity overall is per-stage');
api.setAgeMode('baby');
api.loadAgeModifiers();
assert.equal(api.ageStageOverall(), .2, 'stage overall reloads from autosave');
assert.equal(api.ageIdentityOverall(entry), .1, 'identity overall reloads from autosave');
assert.ok(Math.abs(api.individualAgeValues(entry).width - (beforeOverall.width + .3)) < 1e-10, 'reload does not double-apply additive overalls');
api.editAgeStageOverall('9999');
assert.equal(api.ageStageOverall(), 1, 'stage overall clamps to +100 points');
api.editAgeIdentityOverall('-9999');
assert.equal(api.ageIdentityOverall(entry), -.5, 'identity overall clamps to -50 points');
api.editAgeStageOverall('0');
api.editAgeIdentityOverall('0');
assert.ok(Math.abs(api.individualAgeValues(entry).width - beforeOverall.width) < 1e-10, 'returning overalls to 0 restores authored effective values');
// Negative additive excursion that clamps baked values must not destroy ratios.
const beforeNegative = api.individualAgeValues(entry);
api.editAgeStageOverall('-50');
api.editAgeIdentityOverall('-50');
api.editAgeStageOverall('0');
api.editAgeIdentityOverall('0');
assert.deepEqual(api.individualAgeValues(entry), beforeNegative, 'clamped negative additive excursion restores authored values at 0');
assert.ok(Math.abs(api.speciesGenderAgeMultipliers(entry).width - 1.5) < 1e-10, 'ratio survives clamped negative excursion');

// Audit: fallback identity preview clamps like export/apply; donor identity jump not absorbed.
{
  const fallback = {...entry,key:'unknown-species::male',species:'unknown-species',gender:'male'};
  api.editAgeStageOverall('-50');
  const fb = api.individualAgeValues(fallback);
  assert.ok(fb.height >= .1 && fb.hand >= .5, 'fallback preview clamped to gameplay bounds at -50pts');
  api.editAgeStageOverall('100');
  assert.ok(api.individualAgeValues(fallback).hand <= 2, 'fallback preview clamped at +100pts');
  api.editAgeStageOverall('0');
  // Corrupt additive types sanitize to 0, not +100.
  const corrupt = JSON.parse(stored.get('hobunjiFullCharacterScale.ageModes.v1'));
  corrupt.ageStageOverallAdditives.baby = true;
  stored.set('hobunjiFullCharacterScale.ageModes.v1', JSON.stringify(corrupt));
  api.loadAgeModifiers();
  assert.equal(api.ageStageOverall(), 0, 'boolean additive sanitizes to 0');
}

console.log('Animation Author age-wide lineup, dropdown selection, runtime sharing, and autosave checks passed.');
