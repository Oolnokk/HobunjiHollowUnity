'use strict';
// Verify fixed shoulder-pet scales against world-space portrait-plane width/height, without runtime auto-scaling.
const assert = require('node:assert/strict'); // Validates runtime profiles and authoring ratios.
const fs = require('node:fs'); // Reads the shipped modules used by this regression.
const vm = require('node:vm'); // Executes species installers against a minimal browser host.
const read = path => fs.readFileSync(path, 'utf8'); // Loads actual sources without test-specific duplicates.
const host = { // In-memory profile and appearance registries consumed by every installer.
  HOBUNJI_ATTACHMENT_RIG_PROFILES: { characters: {} },
  SCRATCHBONES_CONFIG: { game: {
    appearanceEditor: { species: {}, bodyPalettes: {} },
    assets: { pngPlaneAvatar: { behindView: { headUrls: {} }, proceduralFeet: { models: {}, species: {}, footScale: {} } } },
    portrait: { armOnlyOpacityMask: { profiles: {} } },
  } },
  HobunjiHandModelProfiles: { data: { speciesModels: {} }, mutate(fn) { fn(this.data); } },
  HobunjiSpeciesPoseScale: { resolveScale() { return 1; }, setScale() { return true; } },
  getPortraitFighters() { return []; },
};
const donorPerches = { // Donor fixture values plus the Mao-ao reference, all authored independent of pose-orbit scale.
  'tletingan::male': 0.957582, 'tletingan::female': 1.016629,
  'engh-sho::male': 0.896974, 'engh-sho::female': 0.950541,
  'mashtzarr::male': 1.412534, 'mashtzarr::female': 1.617147,
  'mao-ao::male': 1, 'mao-ao::female': 0.972531,
};
const donorPortraitScales = { tletingan: 0.85, 'engh-sho': 0.95, mashtzarr: 1.18, 'mao-ao': 0.8 }; // Latest authored portraitScale, consumed when constructing each donor fixture.
for (const [id, size] of Object.entries(donorPerches)) {
  const [species, gender] = id.split('::'); // Builds exact donor fixtures for the same-gender inheritance paths.
  host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[id] = { species, gender, anatomy: { portraitScale: donorPortraitScales[species] },
    anchors: { shoulderPerch: { position: { x: -0.25, y: 0.6, z: 0 }, scale: { x: size, y: size, z: size } },
      rightHandShoulder: { position: { x: -0.25, y: 0.6, z: 0 } } } };
  host.SCRATCHBONES_CONFIG.game.appearanceEditor.species[species] = { label: species, genders: ['male', 'female'] };
}
const donorSnapshot = JSON.stringify(host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters); // Regression guard for donated anchors.
const context = vm.createContext({ window: host, console, location: { pathname: '/game' },
  document: { getElementById() { return null; }, addEventListener() {}, body: { dataset: {} } } }); // Supplies the existing browser-oriented installers' optional globals.
const run = path => vm.runInContext(read(path), context, { filename: path }); // Applies real species registration modules exactly once.
run('docs/config/character-rig-scale-defaults.js');
for (const path of ['docs/js/nuhongan-species-runtime.js', 'docs/js/longoran-species-runtime.js',
  'docs/js/harlyao-species-runtime.js', 'docs/js/mammakhbuur-species-runtime.js',
  'docs/js/skeleton-species-runtime.js', 'docs/js/harlyao-skeleton-species-runtime.js']) run(path);
const handPlacedPerches = {
  'nuhongan::male': { x: 0.21299553516188824, y: 0.38774130569742155, z: -0.04904755668457925 },
  'nuhongan::female': { x: 0.1440962635181909, y: 0.34293283412973796, z: -0.05460055330129362 },
  'longoran::male': { x: 0.17336209596738314, y: 0.3466814658838975, z: 0.00029091118441779834 },
  'mammakhbuur::male': { x: 0.32194209257565054, y: 0.49431561773995825, z: -0.0262008863433445 },
};
const expected = { // Constant values supplied by species installers, not derived by gameplay.
  'nuhongan': ['tletingan', 0.54, 0.54], // 0.8 × Nuhongan/Tletingan body height (0.675).
  'longoran': ['tletingan', 0.8, 0.8],
  'harlyao': ['engh-sho', 0.8, 0.8],
  'mammakhbuur': ['mashtzarr', 0.8, 0.8],
  'harlyao-skeleton': ['engh-sho', 0.8, 0.8],
};
for (const [species, [donorSpecies, male, female]] of Object.entries(expected)) {
  for (const [gender, size] of [['male', male], ['female', female]]) {
    const profile = host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[`${species}::${gender}`]; // Resolved authored attachment profile.
    const donor = host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[`${donorSpecies}::${gender}`]; // Independent same-gender donor position.
    assert(profile && donor, `Missing profile for ${species}::${gender}`);
    const authoredPosition = handPlacedPerches[`${species}::${gender}`]; // Rig export (41): literal hand-placed perches replace the donor's.
    assert.deepEqual(JSON.parse(JSON.stringify(profile.anchors.shoulderPerch.position)),
      authoredPosition || JSON.parse(JSON.stringify(donor.anchors.shoulderPerch.position)), 'Perch position is the donor\'s unless hand-placed');
    if (authoredPosition) assert.strictEqual(profile.shoulderPerchRule.positionAuthored, true);
    for (const axis of ['x', 'y', 'z']) assert.equal(profile.anchors.shoulderPerch.scale[axis], size);

  }
}
assert.equal(JSON.stringify(Object.fromEntries(
  Object.keys(donorPerches).map(key => [key, host.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[key]]))),
donorSnapshot, 'Derived species installers may not modify the donor profiles');

const gameSource = read('docs/game.js');
const attachmentSource = read('docs/js/shoulder-pet-attachment-runtime.js'); // Actual final grip solver now owns rendered scale and fallback. // Verify the live game, not only editor rig profiles, actually consumes authored size.
const anchorStart = gameSource.indexOf('function _computePlayerAttachmentAnchor(anchorName) {'); // Private gameplay resolver extracted without starting WebGL.
const anchorEnd = gameSource.indexOf('function creatureAttachmentAnchor(', anchorStart); // Delimits only this function and its return shape.
assert(anchorStart > 0 && anchorEnd > anchorStart, 'Game must expose an authored player attachment resolver');
const anchorResolver = new Function('window', '_playerData', 'playerAvatarModelHeight', 'playerToolBaseY',
  gameSource.slice(anchorStart, anchorEnd) + '; return _computePlayerAttachmentAnchor("shoulderPerch");'); // Exercises exact production scale propagation.
for (const [species, [, male, female]] of Object.entries(expected)) {
  for (const [gender, scale] of [['male', male], ['female', female]]) {
    const anchor = anchorResolver(host, { appearance: { speciesId: species, gender } }, 0.9, 0.45); // Uses the actual saved species/gender key.
    assert.equal(anchor.scale.x, scale, species + ' ' + gender + ' X scale must reach gameplay');
    assert.equal(anchor.scale.y, scale, species + ' ' + gender + ' Y scale must reach gameplay');
    assert.equal(anchor.scale.z, scale, species + ' ' + gender + ' Z scale must reach gameplay');
  }
}
assert.match(gameSource, /const authoredPetPerchScale = c\.stableRole === 'shoulderPet'/,
  'Only a shoulder pet should adopt the authored carrier perch size during creature rendering');
assert.match(gameSource, /x: c\.visualScaleX \* petScaleX, y: c\.visualScaleY \* petScaleY/,
  'Runtime size must multiply existing genotype size without overwriting it or accumulating each frame');
assert.match(attachmentSource, /useRenderedGrip \? rawGrip\.y \* renderedScale\.y : \(grip\.y \|\| 0\) \* perchScaleY/,
  'The final foot-grip offset uses actual rendered root scale and retains the authored legacy fallback');
assert.match(attachmentSource, /const renderedScale = pet\?\.avatarRef\?\.group\?\.scale;/,
  'The live rendered size is sampled from the actual pet root, not inferred from the owner');
assert.match(gameSource, /perch\.y - grip\.y \* gripScaleY/,
  'The initial shoulder pet location must honor the scaled grip until final pose positioning');

console.log('Fixed world-portrait shoulder-perch scale tests passed.');
