'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

function plainScale(value) {
  return { x: value.x, y: value.y, head: value.head, offsetY: value.offsetY };
}
function plainPosition(value) {
  return { x: value.x, y: value.y, z: value.z };
}

// 1) Current adult scale values are precisely the user-uploaded 26-profile source.
// Original 2026-09-05 attachment-rig authoring assertions below must remain isolated from current proportions.
const defaultsSource = fs.readFileSync('docs/config/character-rig-scale-defaults.js', 'utf8');
const approved = JSON.parse(fs.readFileSync('docs/config/hobunji_full_character_scales.json', 'utf8')); // One checked-in reference instead of historical Mao'ao percentage assumptions.
const defaultsWindow = {};
defaultsWindow.window = defaultsWindow;
vm.runInContext(defaultsSource, vm.createContext(defaultsWindow), { filename:'character-rig-scale-defaults.js' });
const canonical = defaultsWindow.HobunjiCharacterRigScaleDefaults;
const actual = canonical.values;
const close = (a,b,label) => assert(Math.abs(a-b) < 1e-9,label+': '+a+' != '+b);
assert(canonical.version >= 35,'latest uploaded adult baseline must be installed');
assert.strictEqual(Object.keys(actual).length,18,'the 18 canonical adult species/gender pairs stay in runtime defaults');
assert.strictEqual(Object.keys(canonical.uploadedScaleRestoreValues).length,26,'all auxiliary identities remain available for explicit authoring import');
// Dec 27: bodies re-authored by hand after head art got its own planes; limbs still derive from the upload.
const REAUTHORED = {
  'nuhongan::male': { x: 0.675, y: 0.4905, legLength: 0.5349, head: 0.6089, offsetY: 0 },
  'nuhongan::female': { x: 0.675, y: 0.379, legLength: 0.5951, head: 0.5824, offsetY: 0.04 },
  'kenkari::male': { x: 1, y: 1, legLength: 1, head: 0.9333, offsetY: 0 },
  'kenkari::female': { x: 1.1, y: 1.1155, legLength: 0.9527, head: 1, offsetY: 0 },
  'tletingan::male': { x: 0.75, y: 0.545, legLength: 0.9143, head: 0.6765, offsetY: 0 },
  'tletingan::female': { x: 0.75, y: 0.4211, legLength: 1.0173, head: 0.6471, offsetY: 0.04 },
  'mashtzarr::male': { x: 0.95, y: 0.7937, legLength: 1.3481, head: 0.9093, offsetY: 0 },
  'mashtzarr::female': { x: 0.968, y: 0.7147, legLength: 1.1726, head: 0.8716, offsetY: 0.02 },
  'mammakhbuur::male': { x: 1.045, y: 0.8731, legLength: 1.4829, head: 1.0002, offsetY: 0 },
  'mammakhbuur::female': { x: 1.0648, y: 0.7862, legLength: 1.2899, head: 0.9588, offsetY: 0.02 },
};
for (const [species,genders] of Object.entries(approved)) for (const [gender,imported] of Object.entries(genders)) {
  const key = species+'::'+gender;
  const saved = canonical.uploadedScaleRestoreValues[key];
  assert(saved,key+' is included in approved imported profiles');
  const body = REAUTHORED[key] || imported;
  for (const field of ['x','y','legLength','head','offsetY'])
    close(saved[field],body[field],key+' '+field+' matches uploaded source exactly');
  const extremityMultiplier = ['mao-ao', 'mao-ao-skeleton'].includes(species) ? 1.1 : 1; // Dec 12 explicitly enlarged Mao'ao and its transform-equivalent skeleton by 10%.
  if (!['nuhongan', 'mammakhbuur'].includes(species)) assert(Math.abs(saved.handScale - imported.handScale * (imported.x + imported.y) / 2 * extremityMultiplier) < 1e-8, key+' baked hand');
  if (!['nuhongan', 'mammakhbuur'].includes(species)) assert(Math.abs(saved.footScale - (species === 'engh-sho' ? saved.handScale * 1.1 : imported.footScale * (imported.x + imported.y) / 2 * extremityMultiplier)) < 1e-8, key+' baked foot');
  if (actual[key]) assert.deepStrictEqual(plainScale(canonical.scaleFor(species,gender)),plainScale(actual[key]),key+' runtime dimensions');
}

// 2) The 2026-09-05 Mao-ao shoulder authoring (once a separate overlay, retired 2026-12-21)
// now lives in the master rig rows.
const masterWindow = { SCRATCHBONES_CONFIG: { game: { assets: { pngPlaneAvatar: { portraitScaleBySpecies: {}, portraitVerticalPlacement: {}, proceduralFeet: {} } } } } };
vm.runInNewContext(fs.readFileSync('docs/config/attachment-rig-profiles.js', 'utf8'), { window: masterWindow, console });
const masterCharacters = masterWindow.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters;
assert.deepStrictEqual(plainPosition(masterCharacters['mao-ao::male'].anchors.leftHandShoulder.position), { x: 0.1525554542608865, y: 0.6292184955362587, z: 0 });
assert.deepStrictEqual(plainPosition(masterCharacters['mao-ao::male'].anchors.rightHandShoulder.position), { x: -0.22929652083051758, y: 0.6455541403639915, z: 0 });
assert.strictEqual(masterCharacters['mao-ao::male'].anatomy.armLengthHeightPercentOffset, 0);
assert.deepStrictEqual(plainPosition(masterCharacters['mao-ao::female'].anchors.leftHandShoulder.position), { x: 0.1771042396564939, y: 0.6511546407522855, z: 0 });
assert.deepStrictEqual(plainPosition(masterCharacters['mao-ao::female'].anchors.rightHandShoulder.position), { x: -0.23898599170593354, y: 0.646996571654354, z: 0 });
assert.strictEqual(masterCharacters['mao-ao::female'].anatomy.armLengthHeightPercentOffset, 5);

// 3) Width/height/head-Y edits preserve headScale; raw-PNG Head still converts
// correctly and every guarded field is persisted directly through host.setRigScale.
const guardSource = fs.readFileSync('docs/js/character-scale-comparison-body-input-guard.js', 'utf8');
const guardWindow = { addEventListener() {} };
guardWindow.window = guardWindow;
const guardDocument = { body: { dataset: {} }, getElementById() { return null; } };
const guardContext = vm.createContext({
  window: guardWindow, document: guardDocument,
  location: { pathname: '/tools/animation-author/index.html' },
  setInterval() { return 1; }, clearInterval() {}, clearTimeout() {}, setTimeout() { return 1; },
  localStorage: { setItem() {} }, console, Number, Math, Object, String, JSON,
});
vm.runInContext(guardSource, guardContext, { filename: 'character-scale-comparison-body-input-guard.js' });
const guard = guardWindow.HobunjiFullScaleBodyInputGuard;
assert(guard, 'guarded full-scale input API must install');
const starting = { x: 1.125, y: 1.125, head: 1.0813, offsetY: 0 };
for (const [field, percent, expectedValue] of [['x', 130, 1.3], ['y', 90, 0.9], ['offsetY', -12.5, -0.125]]) {
  const next = guard.nextScalePreservingHead(starting, field, percent);
  assert.strictEqual(next.head, 1.0813, `${field} edit must preserve headScale exactly`);
  assert.strictEqual(next[field], expectedValue, `${field} edit should still apply requested value`);
}
const convertedHead = guard.nextScale(starting, 'head', 80, 0.8);
assert.strictEqual(convertedHead.head, 1, '80% raw-PNG Head with an 80% portrait plane must persist runtime headScale 1.0');
assert.match(guardSource, /maaFullScaleRangeHead/, 'guard must own Head as well as body controls');
assert.match(guardSource, /setRigScale/, 'guard must update the host round-trip override map directly');
assert.match(guardSource, /stopImmediatePropagation\(\)/, 'guard must block the legacy all-fields input handler');

console.log('latest full-character scale + Mao-ao rig allowlist tests passed');
