'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8'); // Reads the shipping registry modules, not duplicate species fixtures.
const window = {HobunjiHandModelProfiles: {data: {speciesModels: {mashtzarr: 'mashtzarr'}}, mutate(fn) {fn(this.data);}}}; // Models the shared hand registry used by the authored rig bootstrap.
const context = {window, console, setInterval() {return 0;}, clearInterval() {}}; // All anatomy/placement corrections below execute against the actual configured profiles.
for (const file of ['docs/config/scratchbones-config.js', 'docs/config/attachment-rig-profiles.js', 'docs/config/character-rig-scale-defaults.js']) vm.runInNewContext(read(file), context, {filename: file});
const donors = JSON.parse(JSON.stringify(window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters)); // Proves installing Mammakhbuur never changes existing Mashtzarr anatomy.
const mashtzarrAppearanceBefore = JSON.parse(JSON.stringify(window.SCRATCHBONES_CONFIG.game.appearanceEditor.species.mashtzarr)); // Front-hair removal must stay isolated to Mammakhbuur.
vm.runInNewContext(read('docs/js/mammakhbuur-species-runtime.js'), context);
const expectedScale = {
  male: { x: 1.045, y: 0.8731, legLength: 1.4829, head: 1.0002, offsetY: 0 },
  female: { x: 1.0648, y: 0.7862, legLength: 1.2899, head: 0.9588, offsetY: 0.02 },
};
for (const gender of ['male','female']) {
  const donor = donors['mashtzarr::' + gender]; // Compares against the fully authored donor.
  const mamm = window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mammakhbuur::' + gender];
  assert(mamm, gender + ' rig is installed');
  assert.equal(mamm.anatomy.portraitVerticalPlacementRatio, donor.anatomy.portraitVerticalPlacementRatio);
  assert.equal(window.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitVerticalPlacement.mammakhbuur[gender], donor.anatomy.portraitVerticalPlacementRatio);
  assert.deepEqual(JSON.parse(JSON.stringify(window.HobunjiCharacterRigScaleDefaults.scaleFor('mammakhbuur',gender))), expectedScale[gender]);
  const defaults = window.HobunjiCharacterRigScaleDefaults, mashtzarr = defaults.scaleFor('mashtzarr', gender); // Mammakhbuur are Mashtzarr at 110% overall scale.
  for (const field of ['x', 'y', 'legLength', 'head']) assert(Math.abs(expectedScale[gender][field] - mashtzarr[field] * 1.1) < 1e-4, gender + ' ' + field);
  for (const part of ['hand', 'foot']) assert(Math.abs(defaults.partAxesFor('mammakhbuur', gender, part).x - defaults.partAxesFor('mashtzarr', gender, part).x * 1.1) < 1e-4, gender + ' ' + part + ' axes');
  for (const size of ['handScale', 'footScale']) assert.equal(defaults.uploadedScaleRestoreValues['mammakhbuur::' + gender][size], defaults.uploadedScaleRestoreValues['mashtzarr::' + gender][size], gender + ' ' + size);
  assert.equal(mamm.anchors.rightHandShoulder.position.y, donor.anchors.rightHandShoulder.position.y);
  assert.equal(mamm.anchors.posterior.position.y, donor.anchors.posterior.position.y, 'floor-relative posterior remains on the floor');
  assert.deepEqual(JSON.parse(JSON.stringify(window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mashtzarr::' + gender])), donor);

  const appearance = window.SCRATCHBONES_CONFIG.game.appearanceEditor.species.mammakhbuur[gender];
  assert(appearance, gender + ' Mammakhbuur appearance data is installed');
  assert(!appearance.slots.some(slot => slot.slot === 'hairFront'), gender + ' Mammakhbuur must not expose a front-hair slot');
  assert.equal(appearance.forcedCosmetics.hairFront, null, gender + ' Mammakhbuur must suppress stale saved front hair');
}
assert.deepEqual(JSON.parse(JSON.stringify(window.SCRATCHBONES_CONFIG.game.appearanceEditor.species.mashtzarr)), mashtzarrAppearanceBefore, 'Mashtzarr appearance choices must remain untouched');
assert.equal(window.HobunjiHandModelProfiles.data.speciesModels.mammakhbuur, 'mashtzarr');
assert.equal(window.SCRATCHBONES_CONFIG.game.appearanceEditor.species.mammakhbuur.label, 'Mammakhbuur');
const species = JSON.parse(read('docs/config/species/mammakhbuur.json')); // Mammakhbuur keep Mashtzarr anatomy while using their authored species-specific heads.
assert.equal(species.parentSpecies, 'mashtzarr');
for (const gender of ['male','female']) {
  assert.match(species[gender].headSprite, new RegExp(`fightersprites/mammakhbuur-${gender[0]}/head\\.png$`));
  assert(fs.existsSync('docs/assets/' + species[gender].headSprite));
  for (const fallback of species[gender].headFallbackUrls || []) assert(fs.existsSync('docs/assets/' + fallback));
  const expectedAnchors = JSON.parse(JSON.stringify(donors['mashtzarr::' + gender].anchors)); // Preserve every donor anchor except the independently authored perch size.
  const expectedPerchScale = 0.8; // Fixed world-space portrait-plane authoring, uniform across X/Y/Z.
  expectedAnchors.shoulderPerch.scale = { x: expectedPerchScale, y: expectedPerchScale, z: expectedPerchScale };
  assert.deepEqual(JSON.parse(JSON.stringify(window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters['mammakhbuur::' + gender].anchors)), expectedAnchors);
}
// Execute the actual portrait image-load branch to prove a configured fallback still fills a missing primary image without changing composition identity.
const portrait = read('docs/js/portrait-utils.js'); // Isolates only loading, before canvas composition.
const start = portrait.indexOf('  let imgMap;\n');
const end = portrait.indexOf('  // Mouth expression sprite is optional', start);
const image = {}; // Donor image identity must be registered under the requested primary URL for composition.
const cache = new Map();
// Supply the renderer-local mask options for the ordinary composite loading path in this VM fixture.
const loader = {onlyOverwear:false,overwearLayers:[],onlyTorsoSprite:false,baseTorsoLayers:[],onlyHeadSprite: false, hatOnly: false, hatOnlyUrls: null, optionalBehindUrls: new Set(), neededUrls: new Set(['future-head']), layerImageOverrides:null, IMG_CACHE: cache, Image: class {}, headUrl:'future-head', resolvedFighter: {headFallbackUrls:['mashtz-head']}, fighter:{}, console, _knownMissingPortraitAsset: () => false, _portraitOptionalNegatives: new Map(), PORTRAIT_OPTIONAL_LOAD: Object.freeze({optional:true}), blinkUrls: new Set(), headFallbackUrls: ['mashtz-head'], renderOptions: {}, loadImg: async url => {if(url==='future-head') throw Error('404'); return image;}}; // No per-render override: verify ordinary NPC fallback unchanged.
vm.runInNewContext('(async () => {' + portrait.slice(start,end) + '\nreturn imgMap;})()',loader).then(images => {
  assert.equal(images.get('future-head'), image);
  assert.equal(cache.get('future-head'), image);
  console.log('Mammakhbuur rigs, authored scales, no-front-hair policy, and head assets passed.');
}).then(async()=>{
  // Fit-only material canvases must override a single render without polluting the global image cache.
  const overrideImage={preview:true},overrideCache=new Map();
  const overrideFixture={...loader,layerImageOverrides:new Map([['future-head',overrideImage]]),
    IMG_CACHE:overrideCache,loadImg:async()=>{throw Error('Temporary fitting art must not request an image or fallback.');}};
  const results=await vm.runInNewContext('(async () => {' + portrait.slice(start,end) + '\nreturn imgMap;})()',overrideFixture);
  assert.equal(results.get('future-head'),overrideImage,'runtime portrait uses the transient material canvas');
  assert.equal(overrideCache.size,0,'fit preview images never enter global IMG_CACHE');
}).catch(error => {console.error(error);process.exitCode=1;});
