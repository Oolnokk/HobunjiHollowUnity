#!/usr/bin/env node
'use strict';

// Regression for the reusable four-way creature-eye mode, Nelk tail/cape overlay,
// Uumkao'ii shell migration, and intentionally normal mounted Nazgraku frames.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const zlib = require('node:zlib'); // Decodes the actual eye sprite RGBA for tint regression tests.
const read = file => fs.readFileSync(file, 'utf8');

const present = new Set([...fs.readdirSync('docs/assets/creaturesprites'),
  ...fs.readdirSync('docs/assets/creaturesprites/patterns')]); // Verifies authored sprite names without browser DevTools.
const required = [
  "uumkao'ii_idle.png", "uumkao'ii_run1.png", "uumkao'ii_run2.png",
  'uum_shell_idle.png', 'uum_shell_run1.png', 'uum_shell_run2.png',
  'nelk_eye-A.png', 'nelk_eye-B.png', 'nelk_eye-C.png', 'nelk_eye-D.png',
  'nelk_brushtail-caped_idle.png', 'nelk_brushtail-caped_run1.png', 'nelk_brushtail-caped_run2.png',
  'nazgraku_idle.png', 'nazgraku_run1.png', 'nazgraku_run2.png',
]; // Run all required PNG existence checks in the same test.
for (const name of required) assert(present.has(name), 'Missing uploaded creature PNG: ' + name);

const context = {
  document: { currentScript: null, readyState: 'complete' },
  window: {
    SCRATCHBONES_CONFIG: { game: { animalBlink: { minIntervalMs: 10, maxIntervalMs: 10, durationMs: 2 },
      creatureGenetics: { palettes: { default: [
        { id: 'light', name: 'Light', hex: '#aabbcc', weight: 1 },
        { id: 'dark', name: 'Dark', hex: '#445566', weight: 1 },
      ] } }, livestock: {}, wildlife: {} } },
    addEventListener() {},
    __farmLog() {},
  },
  localStorage: { getItem: () => null },
  performance: { now: () => 0 },
  Math: Object.create(Math),
};
context.Math.random = () => 0; // Deterministic next-eye direction for each simulated blink.
vm.createContext(context);
vm.runInContext(read('docs/js/color-fill.js'), context, { filename: 'color-fill.js' }); // Loads the exact tint math used by game canvases.
vm.runInContext(read('docs/js/creature-genetics-render.js'), context, { filename: 'creature-genetics-render.js' });
vm.runInContext(read('docs/js/creature-genetics.js'), context, { filename: 'creature-genetics.js' });
vm.runInContext(read('docs/js/creature-blink.js'), context, { filename: 'creature-blink.js' });

const render = context.window.CreatureGeneticsRender;
const genetics = context.window.CreatureGenetics;
const blink = context.window.CreatureBlink;

// Grehlr's user-authored 750x562 mint art replaces the old oversized gray frames.
// Every accessory uses the same canvas, so composited eyes and inherited patterns stay aligned.
const grehlrSpec = render.SPECIES.grehlr; // Runtime source-key config tested against the checked-in paintover.
assert.equal(grehlrSpec.baseShadeReferenceHex, '#99BF99');
assert.equal(grehlrSpec.baseRecolorKeyHex, '#99BF99');
assert.equal(grehlrSpec.preferSourceKeyRecolor, true);
assert.equal(grehlrSpec.baseRecolorMinValue, 0.12);
assert.deepEqual(Array.from(grehlrSpec.patterns), ['mitts', 'coloredstripe', 'beard', 'spectacles'],
  'Grehlr beard must draw over other patterns, but under spectacles');
assert.equal(grehlrSpec.patternRecolorKeys.beard.hex, '#99BF99',
  'Grehlr beard tint selects only green fur and preserves its black ink');
assert.deepEqual(Array.from(grehlrSpec.baseColorPatterns), ['beard'],
  'Grehlr beard is an inherited visibility trait that uses its body coat pigment');
const grehlrLegacyColor = { base: { color: '#A47650' }, beard: { color: '#334455', copies: 1, enabled: true }, mitts: { color: '#889977', copies: 1, enabled: true } }; // Deliberately conflicting saved beard dye checks live tint selection.
assert.equal(render.patternTintColor('grehlr', 'beard', grehlrLegacyColor), grehlrLegacyColor.base.color);
assert.equal(render.patternTintColor('grehlr', 'mitts', grehlrLegacyColor), grehlrLegacyColor.mitts.color);
assert.equal(render.patternTintColor('grehlr', 'beard', { ...grehlrLegacyColor, beard: { copies: 1, enabled: true } }), grehlrLegacyColor.base.color,
  'Missing or legacy beard pigment cannot suppress base-colored beard fur');
assert.equal(render.genotypeSignature('grehlr', grehlrLegacyColor),
  render.genotypeSignature('grehlr', { ...grehlrLegacyColor, beard: { ...grehlrLegacyColor.beard, color: '#FF0000' } }),
  'Changing only the obsolete beard dye does not make a distinct render cache key');
const drenkirraSwapped = { base: { color: '#AABBCC' }, bodystripes: { color: '#334455', enabled: true, copies: 2 } }; // Swapped coat-color regression: body uses stripes pigment, stripes use base pigment.
assert.equal(render.patternTintColor('drenkirra', 'bodystripes', drenkirraSwapped), drenkirraSwapped.base.color);
assert.notEqual(render.genotypeSignature('drenkirra', drenkirraSwapped),
  render.genotypeSignature('drenkirra', { ...drenkirraSwapped, bodystripes: { ...drenkirraSwapped.bodystripes, color: '#DD8844' } }),
  'Visible B pigment invalidates an expressed stripe composite');
assert.notEqual(render.genotypeSignature('drenkirra', drenkirraSwapped),
  render.genotypeSignature('drenkirra', { ...drenkirraSwapped, bodystripes: { ...drenkirraSwapped.bodystripes, enabled: false } }),
  'Disabling Drenkirra stripes changes visible pattern expression');
assert.match(read('docs/js/creature-genetics-render.js'), /paintRegionId = patternUsesBaseCoat \? 'base' : patternId/,
  'Color Pools paint on Grehlr beard must follow the base rather than a second independent dye');
assert.deepEqual(Array.from(render.SPECIES.nelk.patterns), ['cape', 'brushtail', 'spectacles'],
  'Nelk brushtail must layer above cape, including the cape-aware brushtail variant');
for (const frame of ['idle', 'run1', 'run2']) {
  for (const path of [
    'docs/assets/creaturesprites/grehlr_' + frame + '.png',
    ...grehlrSpec.patterns.map(id => 'docs/assets/creaturesprites/patterns/grehlr_' + id + '_' + frame + '.png'),
  ]) {
    const data = fs.readFileSync(path); // PNG dimensions are read directly without resampling/decoding large images.
    assert.equal(data.readUInt32BE(16), 750, path + ' width');
    assert.equal(data.readUInt32BE(20), 562, path + ' height');
  }
}

const beardArt = fs.readFileSync('docs/assets/creaturesprites/patterns/grehlr_beard_idle.png'); // Authored fur overlay shared by all three animation poses.
for (const frame of ['run1', 'run2']) {
  assert.deepEqual(fs.readFileSync('docs/assets/creaturesprites/patterns/grehlr_beard_' + frame + '.png'), beardArt,
    'Grehlr beard is exactly the same pixel-aligned art in all three frames');
}
for (const eyeFile of [grehlrSpec.eyes.open, grehlrSpec.eyes.blink]) {
  const image = fs.readFileSync('docs/' + eyeFile); // Keeps blink and open-eye overlays pixel-aligned with each run pose.
  assert.equal(image.readUInt32BE(16), 750, eyeFile + ' width');
  assert.equal(image.readUInt32BE(20), 562, eyeFile + ' height');
}
for (const [frame, mask] of Object.entries(JSON.parse(read('docs/config/creature-base-masks.json')).grehlr)) {
  assert.deepEqual([mask.width, mask.height], [750, 562], 'Grehlr ' + frame + ' region mask canvas');
}
const grehlrSourceKey = { // Mirrors the renderer's keyed coat selection; used for actual tint regression below.
  hex: grehlrSpec.baseRecolorKeyHex,
  hueTolerance: grehlrSpec.baseRecolorHueTolerance,
  minSaturationRatio: grehlrSpec.baseRecolorMinSaturationRatio,
  minValue: grehlrSpec.baseRecolorMinValue,
};
const grehlrSourcePixels = new Uint8ClampedArray([
  153, 191, 153, 255, // Mint highlight should take the chosen base genotype.
  107, 134, 107, 255, // Darker mint fur must tint while remaining relatively darker.
  255, 255, 255, 255, // White mantle remains authored.
  179, 179, 179, 255, // Gray mantle shadow remains authored.
  216, 209, 192, 255, // Beige claws remain authored.
  0, 0, 0, 255,       // Black outline ink remains authored.
  120, 82, 90, 255,  // Mauve muzzle remains authored.
]); // Synthetic swatches test that source-key recoloring has no accidental non-fur reach.
const grehlrTintedPixels = new Uint8ClampedArray(grehlrSourcePixels); // Compared with original after the production shade fill runs.
render.recolorKeyedPixels(grehlrTintedPixels, render.hexToRgb('#A47650'),
  grehlrSourceKey, grehlrSpec.baseShadeReferenceHex);
assert(grehlrTintedPixels[0] !== 153 && grehlrTintedPixels[4] !== 107,
  'Both Grehlr mint swatches must be affected by coat genotypes');
assert(grehlrTintedPixels[0] > grehlrTintedPixels[4],
  'Shaded fur must remain darker than its painted highlights');
assert.deepEqual(Array.from(grehlrTintedPixels.slice(8)), Array.from(grehlrSourcePixels.slice(8)),
  'White mantle, gray mantle, claws, outlines and muzzle cannot change with fur genetics');
assert.equal(render.SPECIES.nelk.eyes.mode, 'cycle');
assert.equal(render.SPECIES.uumkaoii.patterns.join(','), 'shell');
assert.equal(render.SPECIES.uumkaoii.base.run1, "assets/creaturesprites/uumkao'ii_run1.png");
assert.equal(render.SPECIES.nazgraku.base.run2, 'assets/creaturesprites/nazgraku_run2.png');
assert.equal(render.eyeStateKey('C'), 'eye-C');
assert.equal(render.eyeStateKey(true), 'b');
assert.equal(render.eyeStateKey(false), 'o');
assert.equal(render.eyeStatesForKind('nelk').join(','), 'A,B,C,D');
const nelkBodyColor = '#446688'; // Baseline skin color used to test spectacles overrides without modifying genetic data.
const nelkSpectaclesColor = '#E07090'; // Visibly different inherited pattern color, used for the eye-skin override regression.
const expressedSpectacles = { base: { color: nelkBodyColor },
  spectacles: { color: nelkSpectaclesColor, copies: 2, enabled: true } }; // Matches active pattern-layer eligibility.
assert.equal(render.SPECIES.nelk.eyes.skinColorPattern, 'spectacles', 'Nelk eye skin follows the spectacles layer');
assert.equal(render.eyeSkinTintColor('nelk', expressedSpectacles, nelkBodyColor), nelkSpectaclesColor,
  'expressed Nelk spectacles pigment overrides the body tint');
assert.equal(render.eyeSkinTintColor('nelk', { ...expressedSpectacles,
  spectacles: { ...expressedSpectacles.spectacles, copies: 1 } }, nelkBodyColor), nelkSpectaclesColor,
  'one expressed pattern copy also changes the eye-skin color');
assert.equal(render.eyeSkinTintColor('nelk', { ...expressedSpectacles,
  spectacles: { color: nelkSpectaclesColor, copies: 1 } }, nelkBodyColor), nelkSpectaclesColor,
  'legacy patterns without an enabled flag are rendered when they have a copy');
for (const spectacles of [
  null,
  { color: nelkSpectaclesColor, copies: 0, enabled: true },
  { color: nelkSpectaclesColor, copies: 1, enabled: false },
  { copies: 2, enabled: true },
  { color: nelkSpectaclesColor, copies: 0, carrier: true },
]) {
  assert.equal(render.eyeSkinTintColor('nelk', { base: { color: nelkBodyColor }, spectacles }, nelkBodyColor),
    nelkBodyColor, 'unexpressed, disabled, or colorless spectacles retain the body tint');
}
assert.equal(render.eyeSkinTintColor('nelk', expressedSpectacles, null), nelkSpectaclesColor,
  'expressed spectacles can tint eyes even if a legacy genotype lacks a base coat color');
assert.equal(render.eyeSkinTintColor('nazgraku', expressedSpectacles, nelkBodyColor), nelkBodyColor,
  'other species with spectacles do not inherit Nelk-specific eye tint behavior');
assert.notEqual(render.genotypeSignature('nelk', expressedSpectacles),
  render.genotypeSignature('nelk', { ...expressedSpectacles,
    spectacles: { ...expressedSpectacles.spectacles, color: nelkBodyColor } }),
  'the frame-texture cache must distinguish expressed spectacles pigments');

const eyeKey = render.SPECIES.nelk.eyes.skinRecolorKey; // Used to verify the exact color-key predicate installed for all four eye poses.
assert(eyeKey && render.SPECIES.nelk.eyes.variants.length === 4, 'Every Nelk eye pose uses one skin recolor rule');
const eyePixels = new Uint8ClampedArray([
  163, 200, 159, 255, // Mint skin highlight should track the inherited base tint.
  112, 146, 111, 255, // Darker mint skin shadow should preserve shading.
  173, 224, 225, 255, // Cyan iris detail must remain blue.
  0, 0, 0, 255,       // Solid black outline must remain black.
  5, 9, 4, 255,       // Near-black green outline noise must also stay black.
]); // Simulates the authored mint/iris colors without needing browser canvas APIs.
// Decode the checked-in RGBA PNGs directly so each authored eye variant is tested, not only a synthetic pixel.
function rgbaPng(filename) {
  const bytes = fs.readFileSync(filename); // Uses the source file from the creature sprite directory.
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20); // Native raster dimensions for PNG row filters.
  assert.equal(bytes[24], 8); assert.equal(bytes[25], 6); assert.equal(bytes[28], 0); // RGBA8, non-interlaced.
  const chunks = []; // Accumulates PNG IDAT chunks for a single inflate.
  for (let pos = 8; pos < bytes.length;) {
    const n = bytes.readUInt32BE(pos), type = bytes.toString('ascii', pos + 4, pos + 8);
    if (type === 'IDAT') chunks.push(bytes.subarray(pos + 8, pos + 8 + n));
    pos += n + 12;
  }
  const inflated = zlib.inflateSync(Buffer.concat(chunks)); // One filter byte before each image row.
  const stride = width * 4, rgba = new Uint8ClampedArray(stride * height); // Decoded channels fed into production's tint function.
  let offset = 0; // Advances through the inflated scanlines.
  for (let y = 0; y < height; y++) {
    const filter = inflated[offset++]; // PNG predictor filter for this scanline.
    assert(filter <= 4);
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= 4 ? rgba[index - 4] : 0, up = y ? rgba[index - stride] : 0;
      const corner = y && x >= 4 ? rgba[index - stride - 4] : 0;
      let prediction = 0; // Inverse PNG None/Sub/Up/Average/Paeth filtering.
      if (filter === 1) prediction = left;
      else if (filter === 2) prediction = up;
      else if (filter === 3) prediction = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        prediction = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      rgba[index] = (inflated[offset++] + prediction) & 255;
    }
  }
  assert.equal(offset, inflated.length, 'PNG scanlines must decode exactly');
  return rgba;
}

// Decode each real base PNG to confirm the declared canvas and valid RGBA scanlines.
// Art composition is authored, not a test requirement: no minimum fur/shadow/ink color counts.
for (const pose of ['idle', 'run1', 'run2']) {
  const pixels = rgbaPng('docs/assets/creaturesprites/grehlr_' + pose + '.png');
  assert.equal(pixels.length, 750 * 562 * 4, 'Grehlr ' + pose + ' RGBA canvas');
}

// Detect an accidental run-frame interchange by comparing the actual painted regions.
// Ignore faint antialiasing and black outlines; these thresholds allow normal edge noise.
const grehlrMasks = JSON.parse(read('docs/config/creature-base-masks.json')).grehlr;
for (const pose of ['run1', 'run2']) {
  const body = rgbaPng('docs/assets/creaturesprites/grehlr_' + pose + '.png');
  const mitts = rgbaPng('docs/assets/creaturesprites/patterns/grehlr_mitts_' + pose + '.png');
  let paint = 0, covered = 0; // Counts meaningful mitt pigment against the matching opaque body.
  for (let i = 0; i < mitts.length; i += 4) {
    if (mitts[i + 3] <= 128 || mitts[i] + mitts[i+1] + mitts[i+2] < 60) continue;
    paint++;
    if (body[i + 3] > 128) covered++;
  }
  assert(paint > 0 && covered / paint >= 0.99, pose + ' mitts must match its body silhouette');
  let maskPixels = 0, opaquePixels = 0; // Counts authored mask pixels against the same frame's alpha.
  const runs = grehlrMasks[pose].runs;
  for (let i = 0; i < runs.length; i += 2) {
    for (let k = runs[i]; k < runs[i] + runs[i+1]; k++) {
      maskPixels++;
      if (body[k * 4 + 3] > 128) opaquePixels++;
    }
  }
  assert.equal(maskPixels, grehlrMasks[pose].selectedPixels, pose + ' mask run count');
  assert(maskPixels > 0 && opaquePixels / maskPixels >= 0.99, pose + ' fur mask must match its body silhouette');
}

const keyHsv = context.window.ColorFill.rgbToHsv(...render.hexToRgb(eyeKey.hex)); // Authored mint skin hue.
const minSaturation = Math.max(0.04, keyHsv.s * eyeKey.minSaturationRatio); // Shared source-key selection rule.
for (const pose of ['A','B','C','D']) {
  const original = rgbaPng(`docs/assets/creaturesprites/nelk_eye-${pose}.png`);
  const recolored = new Uint8ClampedArray(original); // Checks a distinct full-raster tint for each pose.
  render.recolorKeyedPixels(recolored, render.hexToRgb('#E07090'), eyeKey);
  // Validate recoloring boundaries for whatever colors the artist chose, without requiring a palette quota.
  for (let i = 0; i < original.length; i += 4) {
    if (!original[i + 3]) continue;
    const hsv = context.window.ColorFill.rgbToHsv(original[i], original[i+1], original[i+2]);
    const isMint = hsv.v >= eyeKey.minValue && hsv.s >= minSaturation && context.window.ColorFill.hueDistance(hsv.h, keyHsv.h) <= eyeKey.hueTolerance;
    const isChanged = original[i] !== recolored[i] || original[i+1] !== recolored[i+1] || original[i+2] !== recolored[i+2];
    if (isChanged) assert(isMint, `Eye ${pose}: changed non-mint pixel`);
    if (hsv.h >= 165 && hsv.h <= 205 && hsv.s > .08 && original[i] > 40)
      assert(!isChanged, `Eye ${pose}: iris recolored`);
    if (original[i] < 10 && original[i+1] < 10 && original[i+2] < 10)
      assert(!isChanged, `Eye ${pose}: black outlines recolored`);
  }
}
const irisBefore = Array.from(eyePixels.slice(8, 12)); // Ensures the eye detail is unchanged after recoloring.
render.recolorKeyedPixels(eyePixels, render.hexToRgb('#E07090'), eyeKey);
assert(eyePixels[0] > eyePixels[1], 'Mint skin highlight should take the red genotype hue');
assert(eyePixels[4] > eyePixels[5], 'Mint skin shadow should take the red genotype hue');
assert(eyePixels[0] > eyePixels[4], 'The brighter skin pixel should remain brighter after tinting');
assert.deepEqual(Array.from(eyePixels.slice(8, 12)), irisBefore, 'Cyan iris must remain intact');
assert.deepEqual(Array.from(eyePixels.slice(12, 16)), [0, 0, 0, 255], 'Black eye outlines must remain intact');
assert.deepEqual(Array.from(eyePixels.slice(16, 20)), [5, 9, 4, 255], 'Near-black green anti-alias outlines must stay intact');


const patterns = { brushtail: { enabled: true, copies: 2, color: '#445566' },
  cape: { enabled: true, copies: 1, color: '#aabbcc' } };
assert.equal(render.patternUrl('nelk', 'brushtail', 'run2', patterns),
  'assets/creaturesprites/nelk_brushtail-caped_run2.png');
assert.equal(render.patternUrl('nelk', 'cape', 'run2', patterns),
  'assets/creaturesprites/nelk_cape_run2.png');
assert.equal(render.patternUrl('nelk', 'brushtail', 'run2', { ...patterns, cape: { ...patterns.cape, enabled: false } }),
  'assets/creaturesprites/nelk_brushtail_run2.png');

const creature = {};
assert.equal(blink.getVisualState(creature, 'nelk', 0), 'A');
assert.equal(blink.getVisualState(creature, 'nelk', 9), 'A');
assert.equal(blink.getVisualState(creature, 'nelk', 10), 'B');
assert.equal(blink.getVisualState(creature, 'nelk', 11), 'B');
assert.equal(blink.getVisualState(creature, 'nelk', 22), 'C');
assert.equal(blink.getVisualState(creature, 'nelk', 34), 'D');
assert.equal(typeof blink.getVisualState({}, 'gar-wolf', 0), 'boolean',
  'ordinary open/shut blinking must remain a boolean');

genetics.init({ CREATURE_DB: { uumkaoii: { defaultSizeClass: 'large' },
  nelk: { defaultSizeClass: 'medium' }, nazgraku: { defaultSizeClass: 'large' } },
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)) });
// Shared colors are inherited once, independent of pattern visibility.
for (const [kind, ids] of Object.entries(genetics.PATTERN_DEFS)) {
  const a = genetics.makeDefaultGenotype(kind), b = genetics.makeDefaultGenotype(kind);
  for (const genes of [a, b, genetics.crossOffspring(a, b, kind, 0), genetics.crossOffspring(a, b, kind, 1), genetics.makeRareGiftGenotype(kind, 3)]) {
    assert(genes.base?.color && genes.secondary?.color, kind + ' has both body pigments');
    for (const id of ids) {
      const primary = (kind === 'grehlr' && id === 'beard') || (kind === 'drenkirra' && id === 'bodystripes') || (kind === 'moot' && id === 'overcoat');
      assert.equal(genes[id].color, primary ? genes.base.color : genes.secondary.color, kind + ':' + id + ' shares its assigned body color');
    }
  }
}
const oldColors = { base: { color: '#112233' }, mitts: { color: '#445566', copies: 0, enabled: false }, spectacles: { color: '#778899', copies: 1, enabled: true } };
const shared = genetics.normalizeLegacyGenotype('dabinggi-hound', oldColors);
assert.equal(shared.secondary.color, '#445566', 'First pattern supplies B even when disabled');
assert.equal(shared.spectacles.color, '#445566');
assert.equal(oldColors.spectacles.color, '#778899', 'Read-time normalization never mutates source');
const fresh = genetics.makeDefaultGenotype('uumkaoii');
assert(fresh.base?.color);
assert(fresh.shell?.color);
assert.equal(fresh.shell.enabled, true);
assert.equal(fresh.shell.copies, 2);
assert.equal('fur' in fresh, false);
assert.equal('plates' in fresh, false);
const former = { fur: { color: '#aabbcc', copies: 2 }, plates: { color: '#445566', copies: 2 } };
assert.equal(genetics.normalizeLegacyGenotype('uumkaoii', former).shell.color, '#445566');
assert.equal(genetics.genotypeTraits('uumkaoii', former).patterns.length, 1);
assert.equal(genetics.crossOffspring(former, former, 'uumkaoii', 0).shell.enabled, true);
assert.equal(genetics.makeDefaultGenotype('nelk').base != null, true);
const grehlrFresh = genetics.makeDefaultGenotype('grehlr'); // Used to check fresh Grehlr beard presence and hue are independent concerns.
assert(grehlrFresh.beard, 'Grehlr still inherits the optional beard locus');
assert.equal(grehlrFresh.beard.color, grehlrFresh.base.color,
  'New Grehlr beard genes derive color from the primary coat, whether or not expressed');
const grehlrGift = genetics.makeRareGiftGenotype('grehlr', 3); // Rare-gift base recoloring must propagate to beard pigment.
assert.equal(grehlrGift.beard.color, grehlrGift.base.color);
const grehlrChild = genetics.crossOffspring(
  { base: { color: '#AABBCC' }, beard: { color: '#000000', copies: 2, enabled: true, inheritance: 'dominant' } },
  { base: { color: '#445566' }, beard: { color: '#FFFFFF', copies: 2, enabled: true, inheritance: 'dominant' } },
  'grehlr', 0); // Two parents with mismatched old beard pigments must produce an offspring with the blended base color.
assert.equal(grehlrChild.beard.enabled, true);
assert.equal(grehlrChild.beard.copies, 2);
assert.equal(grehlrChild.beard.color, grehlrChild.base.color);
const grehlrNormalized = genetics.normalizeLegacyGenotype('grehlr', grehlrLegacyColor); // Legacy saved pigment should be displayed consistently, without mutating its original data.
assert.equal(grehlrNormalized.beard.color, grehlrLegacyColor.base.color);
assert.equal(grehlrLegacyColor.beard.color, '#334455');
assert.equal(genetics.genotypeTraits('grehlr', grehlrLegacyColor).patterns.find(p => p.id === 'beard').color,
  grehlrLegacyColor.base.color, 'Farm/Stable trait color chips must match actual beard tint');
assert.equal(genetics.sellValueFor({ base: grehlrLegacyColor.base, beard: grehlrLegacyColor.beard }, 'grehlr').contrastScore, 0,
  'Beard alone has no base-versus-pattern color contrast bonus');
const markedGrehlr = { base: { color: '#445566' }, beard: { copies: 2, enabled: true, color: '#FF0000' },
  spectacles: { copies: 2, enabled: true, color: '#aabbcc' } }; // Exact contrasting test-palette entries avoid misleading nearest-palette matches for neutral grays. // Beard is the first expressed pattern, but spectacles still add real visible contrast.
assert(genetics.sellValueFor(markedGrehlr, 'grehlr').contrastScore > 0,
  'A base-colored beard must not conceal the real contrast of later independent markings when computing sell value');
assert.equal(genetics.sellValueFor(markedGrehlr, 'grehlr').contrastScore,
  genetics.sellValueFor({ ...markedGrehlr, beard: { ...markedGrehlr.beard, enabled: false } }, 'grehlr').contrastScore,
  'Beard presence adds rarity but never changes the calculated pigment contrast of other markings');
assert.deepEqual(Array.from(genetics.PATTERN_DEFS.grehlr), Array.from(render.SPECIES.grehlr.patterns),
  'Grehlr authoring/breeding and rendering must agree on which pattern overlays are on top');
assert.deepEqual(Array.from(genetics.PATTERN_DEFS.nelk), Array.from(render.SPECIES.nelk.patterns),
  'Nelk authoring/breeding must keep brushtail above cape, as in the actual compositor');

assert.equal(genetics.makeDefaultGenotype('nazgraku').base != null, true);

// The game's normal portrait URLs are retained for Nazgraku riding, not the
// separate mounted sprite files that lack whiskers.
const game = read('docs/game.js') + read('docs/js/creature-zone-data.js');
assert(game.includes("sprites: { idle: 'assets/creaturesprites/nazgraku_idle.png'"),
  'Nazgraku mounted source must stay on the regular whiskered portrait');
assert(game.includes("typeof blinkShut === 'string' ? ':eye-'"),
  'wild creature readiness keys include four-way eye pose');
assert(game.includes('window.CreatureGeneticsRender.eyeStatesForKind(kind)'),
  'cutscene preloader enumerates every supported eye state');

// The real game parser loads this authored layer after the renderer; reproduce that step in this VM.
vm.runInContext(read('docs/js/animal-head-rig-authored.js'), context, { filename: 'animal-head-rig-authored.js' });
// The bestiary/editor and active composed renderer must share the same Nazgraku rig.
const nazgrakuRig = JSON.parse(read('docs/config/creatures/hobunji-creature-bestiary.json'))
  .creatures.find(creature => creature.id === 'nazgraku')?.headRig; // Authored head rig shared by gameplay and editor.
assert(nazgrakuRig?.enabled, 'Nazgraku must have its authored head rig enabled');
assert.deepEqual(JSON.parse(JSON.stringify(render.ANIMAL_HEAD_RIGS.nazgraku)), nazgrakuRig,
  'Nazgraku runtime head rig must match its bestiary authoring data');
assert.equal(nazgrakuRig.pivot.x, 0.421875);
assert.equal(nazgrakuRig.pivot.y, 0.42592592592592593);
for (const channel of ['weightMap', 'compressibilityMap', 'stretchabilityMap']) {
  const grid = nazgrakuRig[channel]; // Checks each author-painted channel covers its declared grid.
  assert.equal(grid.encoding, 'rle-u9');
  assert.equal(grid.data.length % 2, 0, channel + ': runs must have paired count/value entries');
  assert.equal(grid.data.filter((_, index) => !(index % 2)).reduce((sum, count) => sum + count, 0),
    grid.width * grid.height, channel + ': RLE data must fill the complete grid');
  assert(grid.data.every((value, index) => Number.isInteger(value) && value >= 0
    && (index % 2 === 0 ? value > 0 : value <= 256)), channel + ': invalid RLE values');
}

// All three Uumkao'ii frames really are 641x451; do not silently fall back to the 1375x600 legacy billboard ratio.
const uumSize = { width: 641, height: 451 }; // Used to check native sprite headers and source/preview aspect consistency.
for (const frame of ['idle','run1','run2']) {
  const bytes = fs.readFileSync(`docs/assets/creaturesprites/uumkao'ii_${frame}.png`);
  assert.equal(bytes.readUInt32BE(16),uumSize.width,`Uumkaoii ${frame} native width`);
  assert.equal(bytes.readUInt32BE(20),uumSize.height,`Uumkaoii ${frame} native height`);
}
const nativeAspect = uumSize.height / uumSize.width; // Used by all three Uumkao'ii game definitions and the mirrored bestiary.
const defs = JSON.parse(read('docs/config/creatures/hobunji-creature-bestiary.json')).creatures;
assert(Math.abs(defs.find(entry=>entry.id==='uumkaoii').spriteAspect-nativeAspect)<1e-12,'tool bestiary must use the native Uumkaoii art ratio');
assert.equal((game.match(/spriteAspect:\s*451\s*\/\s*641/g)||[]).length>=3,true,'game applies native Uumkaoii aspect to domestic, wild, and den-mother models');
const farm = read('docs/js/farm-animals.js'); // Owned adults must use the corrected species aspect, not an independent old literal.
assert.match(farm,/ANIMAL_H = ANIMAL_W \* \(deps\.CREATURE_DB\.uumkaoii\?\.spriteAspect/);
const troughs = read('docs/js/farm-troughs.js'); // Sleep/barn models were already using the correct 451x641 source.
assert.match(troughs,/kind === 'uumkaoii' \? modelWidth \* \(451 \/ 641\)/);
// Every ordinary, unsquashed Uumkao'ii billboard must reproduce the source width:height ratio,
// regardless of overall adult width, genotype size class, or which stable/baby renderer built it.
const nativeWidthHeight = uumSize.width / uumSize.height; // 641 / 451, not the legacy 1375 / 600.
const standardFarmWidth = 1.275 * (600 / 1375) / nativeAspect; // Preserve the pre-fix standing height without stretching the texture.
assert(Math.abs(standardFarmWidth * nativeAspect - 1.275 * (600 / 1375)) < 1e-12,
  'correcting the adult model width preserves the existing height and ground-frame basis');
for (const sizeScale of [0.2, 1, 1.5]) {
  assert(Math.abs((standardFarmWidth * sizeScale) / (standardFarmWidth * nativeAspect * sizeScale) - nativeWidthHeight) < 1e-12,
    'Small, Medium, and Large must keep the exact native sprite aspect ratio');
}
const farmSource = read('docs/js/farm-animals.js');
assert.match(farmSource, /ANIMAL_W = 1\.275 \* \(600 \/ 1375\) \/ \(451 \/ 641\)/,
  'standing Uumkao\'ii uses the corrected visual width');
assert.match(farmSource, /CREATURE_DB\.uumkaoii\?\.spriteAspect \|\| \(451 \/ 641\)/,
  'standing Uumkao\'ii falls back to its own native aspect if the creature definition is unavailable');
for (const path of ['docs/js/livestock-nursery.js','docs/js/barn-incubator.js','docs/js/den-nest-system.js']) {
  const code = read(path);
  assert(code.includes('1.275 * (600 / 1375) / (451 / 641)'), path + ' uses the same adult width baseline as standing animals');
  assert(code.includes('451 / 641 : 600 / 1375'), path + ' preserves native Uumkao\'ii aspect when the bestiary is absent');
}
assert(read('docs/js/farm-troughs.js').includes('1.275 * (600 / 1375) / (451 / 641)'),
  'sleeping Uumkao\'ii uses the corrected width baseline too');
console.log('creature new sprite integration: all regression checks passed');
