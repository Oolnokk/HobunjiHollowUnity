'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const localDb = fs.readFileSync('docs/js/local-db-overrides.js', 'utf8');
const namedAnimal = fs.readFileSync('docs/js/named-animal-npc.js', 'utf8');
const nativeAppearance = fs.readFileSync('docs/js/character-studio-animal-appearance.js', 'utf8');
const feyExtras = fs.readFileSync('docs/js/character-studio-animal-fey-extras.js', 'utf8');
const headwear = fs.readFileSync('docs/js/animal-npc-headwear.js', 'utf8');
const repoPicker = fs.readFileSync('docs/js/repo-picker.js', 'utf8');
const studio = fs.readFileSync('docs/tools/character-studio/index.html', 'utf8');
const chathead = fs.readFileSync('docs/js/animal-chathead-frame.js', 'utf8');
const colorFill = fs.readFileSync('docs/js/color-fill.js', 'utf8'); // Canonical source-art color-fill math used by animals, weaving, tools, and item sprites.
const spriteRecolor = fs.readFileSync('docs/js/sprite-recolor.js', 'utf8');
const creatureRenderer = fs.readFileSync('docs/js/creature-genetics-render.js', 'utf8');
const overrides = JSON.parse(fs.readFileSync('docs/config/npcs/species-overrides.json', 'utf8'));
const game = fs.readFileSync('docs/game.js', 'utf8');

assert.match(creatureRenderer, /compositor\(clippedSource, patterns, dyeHex, cachePrefix, null, 'animal-surface-pattern', \{ \.\.\.\(compositorOptions \|\| \{\}\), fusedPrimaryCount(?:, pixelPriority: [\w$]+)? \}\)/,
  'animal Color Pools labels the shared two-pattern compositor pass separately from clothing weaving');
assert.match(creatureRenderer, /overpass: overpass \? \{ clearanceMultiplier: Math\.max\(3, Math\.min\(12/,
  'animal surface-paint diagnostics report clearance only for the separate overpass, never for fused motifs');

assert.equal(overrides.npcs.banubu.species, 'grehlr', 'Banubu must be authored as Grehlr');
assert.equal(overrides.npcs.banubu.kind, 'animal', 'Banubu must use the animal NPC route');
assert.equal(overrides.npcs.hiki_hiki.species, 'drenkirra', 'Hiki-hiki must be authored as Drenkirra');
assert.equal(overrides.npcs.hiki_hiki.kind, 'animal', 'Hiki-hiki must use the animal NPC route');
assert.equal(overrides.npcs.banubu.avatarExport.appearance.creatureColorOverrides.base, '#4F757D', 'Banubu repo default must retain the authored blue-gray custom base');
assert.equal(overrides.npcs.banubu.avatarExport.appearance.creatureColorOverrides.mitts, '#c3e3e9', 'Banubu repo default must retain the authored pale-cyan custom mitts');
assert.equal(overrides.npcs.banubu.avatarExport.appearance.creatureGenotype.sizeClass, 'large', 'Banubu must use Large Grehlr genetics scale before any Fey-only boost');
assert.equal(overrides.npcs.banubu.avatarExport.appearance.creatureScaleMultiplier, 3.0, 'Banubu must apply the later-authored 3.0x named-animal size multiplier on top of Large Grehlr scale');
assert.equal(overrides.npcs.banubu.avatarExport.appearance.creatureGenotype.coloredstripe.enabled, true, 'Banubu colored stripe must remain expressed');
assert.equal(overrides.npcs.hiki_hiki.avatarExport.appearance.creatureGenotype.base.color, '#ff7a18', 'Hiki-hiki repo default must retain the authored orange base');
assert.equal(overrides.npcs.hiki_hiki.avatarExport.appearance.creatureGenotype.bodystripes.color, '#19c7c1', 'Hiki-hiki bodystripes must retain the authored cyan color');
assert.equal(overrides.npcs.hiki_hiki.avatarExport.appearance.creatureGenotype.spectacles.enabled, true, 'Hiki-hiki spectacles must remain expressed');
assert.equal(overrides.npcs.hiki_hiki.avatarExport.appearance.animalHatId, 'kenk_riverlandskasa_wide', 'Hiki-hiki must retain the authored Riverlands kasa');

assert.match(localDb, /function applyNpcSpeciesOverrides\(/, 'NPC database loads must compose reviewed species overrides');
assert.match(localDb, /avatarExport/, 'reviewed named-animal overrides must be able to carry a Character Studio avatar export');
assert.match(localDb, /rawExport:\s*JSON\.parse\(JSON\.stringify\(avatarExport\)\)/, 'composed NPC records must replace stale raw avatar-editor exports');
assert.match(localDb, /CREATURE_BESTIARY_PATH/, 'animal species choices must come from the shared creature bestiary');
assert.match(localDb, /HobunjiNpcSpeciesRegistry/, 'runtime/editor must share one creature species registry');
assert.match(localDb, /document\.write\([\s\S]*named-animal-npc/, 'normal parser-time boot must install the generalized bridge before avatar APIs');

assert.match(studio, /id="npcSpecies"/, 'Character Studio must retain the ordinary Species field');
assert.match(namedAnimal, /npcSpeciesChoices/, 'the ordinary Species field must retain person + animal bestiary choices');
assert.match(namedAnimal, /syncSpeciesFromAppearance/, 'native animal form edits must synchronize back to authoritative npc.species');
assert.match(namedAnimal, /appearance\.creatureKind = speciesId/, 'species selection must synchronize creature identity into appearance data');
assert.match(namedAnimal, /appearance\.avatarType = 'animal'/, 'animal species must explicitly select the animal avatar route');
assert.match(namedAnimal, /creatureColorOverrides/, 'runtime bridge must apply native editor custom-hex overrides');
assert.match(namedAnimal, /creatureKindForProfile\(profile, options\) === 'grehlr' && genotype\.beard && genotype\.base\?\.color/,
  'Named Grehlr NPCs must derive beard tint from the effective custom base coat, ignoring obsolete beard-only overrides');
assert.match(namedAnimal, /animalOpacity/, 'runtime bridge must carry native editor opacity');
assert.match(namedAnimal, /animalHatId/, 'runtime bridge must carry native editor animal headwear');
assert.match(namedAnimal, /AnimalNpcHeadwear\.composeWithHat/, 'runtime render must reuse the restored animal headwear compositor');
assert.match(namedAnimal, /canvas\.toDataURL\('image\/png'\)/, 'world animal planes must use the composed authored appearance rather than a plain base sprite when possible');
assert.match(namedAnimal, /buildAnimalPlaneAvatarModel/, 'world models must retain the existing side-view animal plane builder');
assert.match(namedAnimal, /sourceUrl\(sourceCanvas\.__hobunjiAnimalNpcSource\)/, 'world animal planes must prefer the native creature/genotype source instead of the 200x200 NPC portrait canvas');
assert.match(namedAnimal, /async function worldFrameUrls/, 'named animals must expose native-resolution idle/run frames for in-world locomotion');
assert.match(namedAnimal, /dialogueEyesClosed = chathead && profile\?\.npcRecord\?\._animalDialogueEyesOpen === false/, 'sleeping animal dialogue portraits must retain closed eyes until their dialogue controller explicitly wakes them');
assert.match(namedAnimal, /blinkShut: options\.blinkShut === true \|\| dialogueEyesClosed/, 'closed-eye animal dialogue portraits must use the canonical species blink overlay');
assert.match(namedAnimal, /function creatureScaleMultiplierFor/, 'named animals must read a generic appearance-authored world scale multiplier');
assert.match(namedAnimal, /avatarEditor\?\.rawExport\?\.appearance/, 'named-animal runtime must retain the canonical Character Studio appearance as a fallback');
assert.match(namedAnimal, /return \{ \.\.\.rawAppearance, \.\.\.liveAppearance \}/, 'live NPC appearance overlays the authored raw export without erasing omitted Banubu scale/genotype fields');
assert.match(namedAnimal, /const appearance = appearanceFor\(profile, options\);[\s\S]*?appearance\?\.creatureGenotype/, 'named-animal genotype resolution must consume the merged authored/live appearance');
assert.match(namedAnimal, /const appearance = appearanceFor\(profile, options\);[\s\S]*?appearance\?\.creatureScaleMultiplier/, 'named-animal scale resolution must consume the same merged authored/live appearance');
assert.match(game, /namedAnimalBaseSizeScale = namedAnimalDef \? window\.CreatureGenetics\.creatureSizeScale/, 'named animal scaling must resolve normal creature size class before any custom multiplier');
assert.match(game, /namedAnimalBaseSizeScale\.x \* namedAnimalScaleMultiplier/, 'named animal custom scale must multiply normal creature X scale rather than replace it');
assert.match(game, /namedAnimalBaseSizeScale\.y \* namedAnimalScaleMultiplier/, 'named animal custom scale must multiply normal creature Y scale rather than replace it');
assert.match(game, /namedAnimalBaseGroundOffset \* namedAnimalScaleMultiplier/, 'named animal custom scale must proportionally scale ground lift so feet remain on the floor');
assert.match(game, /const namedAnimalDef = namedAnimalKind \? CREATURE_DB\[namedAnimalKind\]/, 'NPC walker construction must resolve animal physics from the normal creature database');
assert.match(game, /CreatureGenetics\.creatureSizeScale\(namedAnimalKind, namedAnimalGenotype\)/, 'named animal world scale must use the same genetics size-class path as normal creatures');
assert.match(game, /const legs = namedAnimalDef \? null : window\.ProceduralLegAnimation/, 'animal NPCs must never receive humanoid procedural feet');
assert.match(game, /speciesSpeedTiles = this\.animalDef \? .*this\.animalDef\.moveSpeed.*devGlobalSpeedMul \/ TILE/, 'animal NPC schedule movement must derive from native creature movement speed');
assert.match(game, /animalRunFrameDistPx \+= moveDistTiles \* TILE/, 'animal NPC movement must cycle native run frames from actual distance traveled');
assert.match(game, /resolveCreatureGroundAnchorRatio\(namedAnimalDef\.sprites\?\.idle/, 'animal NPC artwork must use the same opaque-bottom grounding correction as ordinary creatures');
assert.match(namedAnimal, /watchGlobalAssignment\('NpcAvatarPreview'\)/, 'profile bridge must install before late avatar API assignment');
assert.match(namedAnimal, /watchGlobalAssignment\('PNGPlaneAvatar'\)/, 'world-plane bridge must install before late PNG-plane API assignment');
assert.doesNotMatch(namedAnimal, /namedAnimalAppearancePanel/, 'the generalized bridge must not inject the discarded simplified appearance panel');
assert.doesNotMatch(namedAnimal, /creatureBaseControl/, 'the generalized bridge must not rebuild animal authoring controls itself');
assert.match(namedAnimal, /__namedAnimalNpcDebug/, 'mobile/dev diagnostics must remain available');
assert.doesNotMatch(namedAnimal, /banubu\s*:/i, 'general named-animal bridge must not hardcode Banubu');
assert.doesNotMatch(namedAnimal, /hiki_hiki\s*:/i, 'general named-animal bridge must not hardcode Hiki-hiki');

// Exact native Character Studio extension recovered from feature/animal-npc-appearance.
assert.match(nativeAppearance, /id = 'animalNpcAppearanceCard'|id='animalNpcAppearanceCard'|card\.id = 'animalNpcAppearanceCard'/, 'native editor must inject the Character form card');
assert.match(nativeAppearance, />Person<\/button>/, 'native Character form must retain Person mode');
assert.match(nativeAppearance, />Animal<\/button>/, 'native Character form must retain Animal mode');
assert.match(nativeAppearance, /Animal NPCs use the same creature genotype colors and pattern layers as breeding/, 'native editor must retain the breeding/genetics workflow');
assert.match(nativeAppearance, /findHumanCards\(\)/, 'native animal mode must extend the regular Appearance pane rather than creating a separate editor');
assert.match(nativeAppearance, /humanCard\.style\.display = animal \? 'none' : ''/, 'person-only regular Appearance cards must swap cleanly in animal mode');
assert.match(nativeAppearance, /creatureGenotype/, 'native editor must persist breeding-compatible genotype data');
assert.match(nativeAppearance, /class=\"colorSwatch animalNpcColor/, 'native editor must retain its original coat/pattern swatches');
assert.match(nativeAppearance, /animalNpcPatternToggle/, 'native editor must retain per-pattern expression toggles');
assert.match(nativeAppearance, /Uses body color/, 'Character Studio labels the Grehlr beard as base-colored rather than offering a dead swatch');
assert.match(nativeAppearance, /animalNpcRepoPatternScale/, 'native animal editor must expose normalized surface-pattern scale per painted region');
assert.match(nativeAppearance, /min="7" max="14"/, 'animal pattern scale cannot drop below the 7× minimum and leaves headroom beyond 10×');
assert.match(nativeAppearance, /patternScale/, 'normalized animal pattern scale must persist in colorPoolPaint data rather than mutating the reusable repo pattern');
assert.match(nativeAppearance, /refreshSurfacePatternStatuses/, 'animal appearance editor must visibly confirm whether a selected repo pattern rendered');
assert.match(nativeAppearance, /noteCanonicalRender/, 'base animal diagnostics can be synchronized when the Fey extras wrapper owns the outer preview call');
assert.match(creatureRenderer, /getLastPatternPaintDebug/, 'runtime animal compositor must expose surface-pattern application status for the editor');
assert.match(feyExtras, /await renderer\.composeFrame\(kind, 'idle', genotype, (?:false|eyeState)\)/, 'Fey/custom-color preview must source its pixels from the canonical runtime creature compositor so repo surface patterns are not skipped');
assert.match(feyExtras, /canonical\+fey:/, 'Fey preview debug explicitly reports that the canonical compositor supplied the animal frame');
assert.doesNotMatch(feyExtras.slice(feyExtras.indexOf('async function composeAnimal'), feyExtras.indexOf('function fitToCanvas')), /recoloredSource\(/, 'Fey preview compose path must not use its obsolete private recolor/pattern compositor');
assert.match(nativeAppearance, /renderStudioAnimal/, 'native editor must retain the regular Character Studio live preview integration');
assert.match(spriteRecolor, /function directShadeFillPixels\(data, targetRgb, predicateOrOptions = null\)/, 'SpriteRecolor retains its public direct-tint compatibility seam');
assert.match(spriteRecolor, /colorFillApi\(\)\.shadeFillPixels/, 'SpriteRecolor direct tint delegates to the canonical ColorFill module');
assert.match(colorFill, /isAuthoredWhite\(sourceData\[i\], sourceData\[i \+ 1\], sourceData\[i \+ 2\]\)/, 'white sprite pixels are excluded from the common recolor reference');
assert.match(creatureRenderer, /window\.ColorFill\?\.shadeFillPixels/, 'Banubu and other animals tint through the same canonical ColorFill implementation used by weaving');
assert.match(nativeAppearance, /waitForCanonicalCreatureRenderer/, 'animal previews must wait for the shared runtime creature compositor instead of racing into an editor-only tint path');
assert.match(nativeAppearance, /await renderer\.composeFrame\(kind, 'idle', genotype, (?:false|eyeState)\)/, 'Character Studio animal tint/pattern preview must call the exact runtime composeFrame implementation');
assert.doesNotMatch(nativeAppearance.slice(nativeAppearance.indexOf('async function renderStudioAnimal'), nativeAppearance.indexOf('function installPreviewHooks')), /composeEditorAnimal/, 'authoritative Character Studio animal preview must never fall back to the approximate editor-only compositor');
assert.match(nativeAppearance, /canonical-failed/, 'renderer failure must surface as a canonical preview failure rather than silently changing tint algorithms');
assert.ok(studio.indexOf('scratchbones-config.js') < studio.indexOf('repo-picker.js'), 'Character Studio must load shared tint configuration before booting its animal runtime modules');
assert.match(studio, /repo-picker\.js\?v=[A-Za-z0-9_.-]+/, 'Character Studio must cache-bust the canonical animal runtime loader after dual-pattern compositor changes');
assert.ok(repoPicker.indexOf("color-fill.js") < repoPicker.indexOf("sprite-recolor.js"), 'Character Studio loads ColorFill before dependent sprite/animal renderers');

assert.match(feyExtras, /class=\"animalNpcCustomHex\"/, 'native extension must retain independent #RRGGBB fields for animal layers');
assert.match(feyExtras, /id=\"animalNpcScaleMultiplier\"/, 'Fey/custom appearance controls must expose the named-animal in-game size multiplier next to the other non-genetic overrides');
assert.match(feyExtras, /creatureScaleMultiplier/, 'Fey/custom appearance must persist the generic scale multiplier on the appearance record');
assert.match(feyExtras, /Body colors A and B each accept an exact #RRGGBB override/, 'Fey/custom colors must not pretend the Grehlr beard has an independently selectable pigment');
assert.match(feyExtras, /id=\"animalNpcOpacity\" type=\"range\"/, 'native extension must retain animal opacity control');
assert.match(feyExtras, /id=\"animalNpcHatSelect\"/, 'native extension must retain animal hat selection');
assert.match(feyExtras, /controlsSignature/, 'native extension must avoid rebuilding focused hex/select controls during polling');
assert.match(headwear, /window\.AnimalNpcHeadwear/, 'restored headwear module must expose its shared compositor');
assert.match(headwear, /composeWithHat/, 'restored headwear module must composite existing portrait hats onto animal sprites');

assert.match(repoPicker, /character-studio-animal-appearance\.js/, 'Character Studio must load the recovered native animal appearance extension');
assert.match(repoPicker, /character-studio-animal-fey-extras\.js/, 'Character Studio must load the recovered hex/opacity/headwear controls');
assert.match(repoPicker, /animal-npc-headwear\.js/, 'Character Studio must load animal headwear before the fey extras');
assert.match(chathead, /banubu: 'grehlr'/, 'legacy Banubu chathead mapping remains backward compatibility only');
assert.match(chathead, /hiki_hiki: 'drenkirra'/, 'legacy Hiki-hiki chathead mapping remains backward compatibility only');

const editorSandbox = { // Directly executes both Character Studio animal modules without opening a DOM or starting polling loops.
  console,
  document: { readyState: 'loading', currentScript: null, addEventListener() {} },
  location: { pathname: '/tools/character-studio/index.html' },
  URL,
  setInterval() {},
  setTimeout() {},
  SCRATCHBONES_CONFIG: { game: { creatureGenetics: { palettes: { default: [
    { id: 'light', name: 'Light', hex: '#AABBCC', weight: 1 },
    { id: 'dark', name: 'Dark', hex: '#445566', weight: 1 },
  ] } } } },
};
editorSandbox.window = editorSandbox;
vm.createContext(editorSandbox);
vm.runInContext(nativeAppearance, editorSandbox, { filename: 'character-studio-animal-appearance.js' });
vm.runInContext(feyExtras, editorSandbox, { filename: 'character-studio-animal-fey-extras.js' });
const animalEditor = editorSandbox.CharacterStudioAnimalAppearance;
const animalFey = editorSandbox.CharacterStudioAnimalFeyExtras;
assert.deepEqual(Array.from(animalEditor.patternIdsFor('grehlr')), ['mitts', 'coloredstripe', 'beard', 'spectacles'],
  'Character Studio fallback includes Grehlr beard in the correct painter/compositor order');
assert.deepEqual(Array.from(animalEditor.patternIdsFor('nelk')), ['cape', 'brushtail', 'spectacles'],
  'Character Studio Nelk fallback places brushtail above cape');
const freshEditorGrehlr = animalEditor.defaultAnimalGenotype('grehlr'); // No separate beard pigment is created even if its expression is disabled.
assert.equal(freshEditorGrehlr.beard.color, freshEditorGrehlr.base.color);
const oldEditorGrehlr = animalEditor.normalizeGenotype('grehlr', {
  base: { color: '#778899' }, beard: { color: '#FF0000', copies: 1, enabled: true },
});
assert.equal(oldEditorGrehlr.beard.color, oldEditorGrehlr.base.color,
  'Character Studio normalizes a stale or independently imported Grehlr beard to its base coat');
const customEditorGrehlr = animalFey.genotypeWithOverrides({
  creatureKind: 'grehlr', creatureGenotype: oldEditorGrehlr,
  creatureColorOverrides: { base: '#223344', beard: '#FFFFFF', secondary: '#554433' },
});
assert.equal(customEditorGrehlr.base.color, '#223344');
assert.equal(customEditorGrehlr.beard.color, customEditorGrehlr.base.color,
  'Fey exact-hex override on the base coat must also recolor the beard, ignoring old beard-only hex overrides');
assert.equal(customEditorGrehlr.spectacles.color, '#554433',
  'All secondary markings share the exact B override');
assert.match(feyExtras, /return \['base', 'secondary'\]/,
  'Character Studio Fey hex controls exclude the Grehlr beard');
assert(!animalEditor.paintableSurfaceRegions('grehlr', oldEditorGrehlr).some(region => region.id === 'beard'),
  'Character Studio Color Pools UI excludes redundant Grehlr beard paint regions');
for (const [kind, pattern] of [['moot', 'overcoat'], ['drenkirra', 'bodystripes']]) {
  const genes = animalEditor.normalizeGenotype(kind, { base: { color: '#112233' }, secondary: { color: '#aabbcc' }, [pattern]: { copies: 2, enabled: true } });
  const regions = animalEditor.paintableSurfaceRegions(kind, genes);
  assert.equal(regions.find(region => region.id === 'base').color, '#aabbcc', 'Inverted base paint swatch uses B');
  assert.equal(regions.find(region => region.id === pattern).color, '#112233', 'Primary overlay is independently paintable using A');
  genes[pattern].enabled = false;
  assert.equal(animalEditor.paintableSurfaceRegions(kind, genes).find(region => region.id === 'base').color, '#112233', 'Inactive inversion leaves base paint swatch on A');
}

const bridgeSandbox = { // Exercises the actual named-NPC effective-genotype renderer bridge without scheduling browser polling.
  console, location: { pathname: '/docs/index.html' },
  document: { currentScript: null, readyState: 'loading', addEventListener() {},
    querySelector() { return null; }, createElement() { return {}; }, head: { appendChild() {} } },
  setTimeout() {}, setInterval() {}, clearInterval() {},
};
bridgeSandbox.window = bridgeSandbox;
vm.createContext(bridgeSandbox);
vm.runInContext(namedAnimal, bridgeSandbox, { filename: 'named-animal-npc.js' });
const bridgeInput = { base: { color: '#445566' },
  beard: { copies: 2, enabled: true, color: '#111111' },
  spectacles: { copies: 1, enabled: true, color: '#222222' } }; // Old named-NPC beard pigment must be ignored after custom color overrides.
const bridgeOutput = bridgeSandbox.NamedAnimalNpc.effectiveGenotype({ creatureKind: 'grehlr', appearance: {
  creatureKind: 'grehlr', creatureGenotype: bridgeInput,
  creatureColorOverrides: { base: '#AABBCC', beard: '#FFFFFF', secondary: '#00FF00' },
} });
assert.equal(bridgeOutput.beard.color, bridgeOutput.base.color,
  'Named Grehlr NPC effective genetics use their exact-hex base override for the beard as well');
assert.equal(bridgeOutput.spectacles.color, '#00FF00', 'Other named-animal custom markings share B');
assert.equal(bridgeInput.beard.color, '#111111', 'Runtime overrides never mutate the underlying authored NPC record');
const oldMoot = { base: { color: '#112233' }, mitts: { color: '#ff5500', copies: 1, enabled: true }, coloredneck: { color: '#aabbcc', copies: 2, enabled: true } }; // Deliberately out-of-order legacy keys without loaded registries.
const mootOutput = bridgeSandbox.NamedAnimalNpc.effectiveGenotype({ creatureKind: 'moot', appearance: { creatureKind: 'moot', creatureGenotype: oldMoot } });
assert.equal(mootOutput.secondary.color, '#aabbcc', 'Canonical overcoat order supplies legacy B independently of object insertion order');
assert.equal(mootOutput.overcoat.color, '#112233');
assert.equal(mootOutput.mitts.color, '#aabbcc');
assert.equal(oldMoot.coloredneck.color, '#aabbcc');

const storage = new Map();
const sandbox = {
  console,
  Promise,
  URL,
  setTimeout,
  clearTimeout,
  localStorage: {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  },
  window: { fetch: undefined },
};
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(localDb, sandbox, { filename: 'local-db-overrides.js' });

const sample = {
  npcs: [
    {
      id: 'banubu',
      species: 'mashtzarr',
      gender: 'female',
      appearance: { speciesId: 'mashtzarr', cosmetics: { hairFront: 'legacy' } },
      equippedCosmetics: ['legacy_hat'],
      appliedDyes: { HAT: 'legacy_dye' },
      avatarEditor: { sourceFormat: 'npc_avatar_editor_export', rawExport: { name: 'Stale Banubu', equippedCosmetics: ['legacy_hat'] } },
    },
    {
      id: 'hiki_hiki',
      species: 'mashtzarr',
      appearance: { speciesId: 'mashtzarr', animalHatId: 'legacy_hat' },
      equippedCosmetics: ['legacy_cosmetic'],
      appliedDyes: { CLOTH: 'legacy_dye' },
    },
    { id: 'ordinary', species: 'mao-ao', appearance: { speciesId: 'mao-ao' } },
  ],
};
const composed = sandbox.window.LocalDBOverrides.applyNpcSpeciesOverrides(sample, overrides);
const banubu = composed.npcs.find(npc => npc.id === 'banubu');
const hikiHiki = composed.npcs.find(npc => npc.id === 'hiki_hiki');
const ordinary = composed.npcs.find(npc => npc.id === 'ordinary');

assert.equal(banubu.name, 'Lord Banubu', 'reviewed named-NPC override must migrate stale local player-facing names');
assert.equal(banubu.species, 'grehlr');
assert.equal(banubu.gender, 'male');
assert.equal(banubu.creatureKind, 'grehlr');
assert.equal(banubu.appearance.speciesId, 'grehlr');
assert.equal(banubu.appearance.creatureKind, 'grehlr');
assert.equal(banubu.appearance.avatarType, 'animal');
assert.equal(banubu.appearance.creatureColorOverrides.base, '#4F757D');
assert.equal(banubu.appearance.creatureColorOverrides.mitts, '#c3e3e9');
assert.equal(banubu.appearance.creatureColorOverrides.spectacles, '#c3e3e9');
assert.equal(banubu.appearance.creatureColorOverrides.coloredstripe, '#c3e3e9');
assert.equal(banubu.appearance.creatureGenotype.sizeClass, 'large');
assert.equal(banubu.appearance.creatureScaleMultiplier, 3.0);
assert.equal(banubu.appearance.creatureGenotype.base.color, '#4F757D');
assert.equal(banubu.appearance.creatureGenotype.mitts.color, '#c3e3e9');
assert.equal(banubu.appearance.creatureGenotype.spectacles.color, '#c3e3e9');
assert.equal(banubu.appearance.creatureGenotype.coloredstripe.color, '#c3e3e9');
assert.equal(banubu.appearance.creatureGenotype.mitts.enabled, true);
assert.equal(banubu.appearance.creatureGenotype.coloredstripe.enabled, true);
assert.equal(banubu.appearance.creatureGenotype.colorPoolPaint.layers.base.repoPatternId, 'fey_thorns');
assert.equal(banubu.appearance.creatureGenotype.colorPoolPaint.layers.base.dyeHex, '#c3e3e9');
assert.equal(banubu.appearance.creatureGenotype.colorPoolPaint.layers.base.patternScale, 8.6);
assert.equal(banubu.appearance.creatureGenotype.colorPoolPaint.layers.base.pattern.repoPatternId, 'fey_thorns');
assert.deepEqual(banubu.appearance.cosmetics, {}, 'authored Banubu export must replace stale humanoid appearance cosmetics');
assert.deepEqual(banubu.equippedCosmetics, [], 'authored Banubu export must clear stale equipped humanoid cosmetics');
assert.deepEqual(banubu.appliedDyes, {}, 'authored Banubu export must clear stale humanoid dyes');
assert.equal(banubu.avatarEditor.rawExport.name, 'Lord Banubu', 'Character Studio raw bridge must use the authored Lord Banubu export');
assert.equal(banubu.avatarEditor.rawExport.appearance.creatureColorOverrides.coloredstripe, '#c3e3e9');
assert.equal(banubu.avatarEditor.rawExport.appearance.creatureGenotype.colorPoolPaint.layers.base.patternScale, 8.6);

assert.equal(hikiHiki.species, 'drenkirra');
assert.equal(hikiHiki.gender, 'male');
assert.equal(hikiHiki.creatureKind, 'drenkirra');
assert.equal(hikiHiki.appearance.speciesId, 'drenkirra');
assert.equal(hikiHiki.appearance.creatureGenotype.base.color, '#ff7a18');
assert.equal(hikiHiki.appearance.creatureGenotype.bodystripes.color, '#19c7c1');
assert.equal(hikiHiki.appearance.creatureGenotype.bodystripes.enabled, true);
assert.equal(hikiHiki.appearance.creatureGenotype.spectacles.enabled, true);
assert.equal(hikiHiki.appearance.animalHatId, 'kenk_riverlandskasa_wide');
assert.deepEqual(hikiHiki.equippedCosmetics, []);
assert.deepEqual(hikiHiki.appliedDyes, {});
assert.equal(hikiHiki.avatarEditor.rawExport.name, 'Hiki-hiki');
assert.equal(hikiHiki.avatarEditor.rawExport.appearance.animalHatId, 'kenk_riverlandskasa_wide');

assert.equal(ordinary.species, 'mao-ao', 'unlisted NPCs must remain unchanged');
assert.equal(sample.npcs[0].species, 'mashtzarr', 'composition must not mutate the imported/source database object');
assert.deepEqual(sample.npcs[0].equippedCosmetics, ['legacy_hat'], 'composition must not mutate stale source avatar fields in place');

console.log('named animal NPC + restored native appearance integration: ok');