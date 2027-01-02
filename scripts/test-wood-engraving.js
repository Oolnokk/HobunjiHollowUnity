#!/usr/bin/env node
'use strict';
// Carved masses darken toward their middles and keep a solid black outline.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/tool-material-keys.js'), 'utf8'), { window });
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/wood-engraving.js'), 'utf8'), { window, Uint8Array, Float32Array });

const width = 30, height = 30;
const data = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < data.length; i += 4) data.set([160, 120, 80, 255], i);
const wood = new Uint8Array(width * height).fill(1);
const carved = new Uint8Array(width * height);
for (let y = 5; y < 25; y++) for (let x = 5; x < 25; x++) carved[y * width + x] = 1;
const outline = new Uint8Array(width * height);
outline[5 * width + 15] = 1;

const red = (x, y) => data[(y * width + x) * 4];
assert.strictEqual(window.WoodEngraving.cutPixels(data, wood, carved, width, height, { outline}), 400);
assert.strictEqual(red(15, 5), 0, 'outline pixels are black');
assert(red(15, 15) < red(23, 15), 'the middle of a mass is darker than its edge');
assert(red(15, 15) < 160, 'the middle stays darker than the wood');

const darkArt = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < darkArt.length; i += 4) darkArt.set([60, 50, 40, 255], i);
window.WoodEngraving.cutPixels(darkArt, wood, carved, width, height, {});
assert(darkArt[(15 * width + 15) * 4] < 60, 'dark wood is darkened too, never brightened');
assert.strictEqual(red(1, 1), 160, 'untouched wood is unchanged');
// Across a wide mass the mid-dark band covers more than the darkest core.
const flat = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(flat, wood, carved, width, height);
const values = Array.from(carved.keys()).filter(p => carved[p]).map(p => flat[p * 4]);
const dark = values.filter(v => v < 180).length; // Same zone threshold, shifted by the new standard's 10-level reduction in lift.
assert(dark > 0 && values.length - dark > dark, `band ${values.length - dark} vs core ${dark}`);

// A generated line runs on through the sprite's soft ink edge, not into wood or air.
const ink = new Uint8ClampedArray([0, 0, 0, 255, 40, 36, 30, 255, 40, 36, 30, 255, 120, 100, 80, 255]);
assert.deepStrictEqual(Array.from(window.WoodEngraving.bridgeInk(Uint8Array.from([0, 0, 1, 0]), ink, new Uint8Array(4), 4, 3)), [1, 1, 1, 0]);

// The sprite's own lines are not carving edges: a fully cut cell beside ink has
// one even floor, with no lip or band along the ink.
const inked = new Uint8Array(width * height).fill(1);
for (let y = 0; y < height; y++) inked[y * width + 15] = 0;
const even = new Uint8ClampedArray(width * height * 4).fill(200);
window.WoodEngraving.cutPixels(even, inked, inked, width, height, {});
assert.strictEqual(new Set(Array.from(inked.keys()).filter(p => inked[p]).map(p => even[p * 4])).size, 1);
// Tool wood is any shade of the wood key; grip leather and metal are not. Recolouring keeps the shading.
const keyed = new Uint8ClampedArray(10 * 10 * 4);
for (let i = 0; i < keyed.length; i += 4) keyed.set([0x5c, 0x43, 0x30, 255], i);
keyed.set([46, 34, 24, 255], 55 * 4); // Half-bright wood.
keyed.set([0x58, 0x30, 0x32, 255], 56 * 4);
keyed.set([0x5a, 0x84, 0x80, 255], 57 * 4);
assert.deepStrictEqual([55, 56, 57].map(p => window.WoodEngraving.toolWoodMask(keyed, 10)[p]), [1, 0, 0]);
window.ToolMaterials.recolor(keyed, '', { woodHex: '#c86432', gripHex: '#204080' });
assert.deepStrictEqual(Array.from(keyed.slice(55 * 4, 55 * 4 + 3)), [100, 50, 25]);
assert.deepStrictEqual(Array.from(keyed.slice(56 * 4, 56 * 4 + 3)), [32, 64, 128]);
assert.deepStrictEqual(Array.from(keyed.slice(57 * 4, 57 * 4 + 3)), [0x5a, 0x84, 0x80]);
assert(window.WoodEngraving.toolHasWood({ sprite: 'assets/toolsprites/hoe_bronzehoe.png' }));
assert(!window.WoodEngraving.toolHasWood({ sprite: 'assets/toolsprites/dagger.png' }), 'a wrapped metal dagger has no wood');
window.MODULAR_WEAPON_CONFIG = { shafts: { d: { sprite: 'modular_pieces/weaponshaft_dagger.png' } }, heads: { d: { sprite: 'modular_pieces/weaponhead_dagger.png' } } };
window.ModularWeapons = { decode: key => key === 'modular:d:d:tin' ? { shaft: 'd', head: 'd' } : null };
assert(!window.WoodEngraving.toolHasWood({ sprite: 'modular:d:d:tin', modular: true }), 'a Foundry weapon needs a wooden part');
const sliver = new Uint8Array(100); sliver[11] = 1;
assert.strictEqual(window.WoodEngraving.tidyCarving(sliver, new Uint8Array(100).fill(1), 10, 9)[11], 0);
// The step between band and core is feathered, not a hard edge.
assert(new Set(values).size > 4, 'no in-between tones');
// Painted shadows carry into a cut; painted highlights don't.
const art2 = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < art2.length; i += 4) art2.set([160, 120, 80, 255], i);
for (const [x, value] of [[2, 240], [14, 100], [16, 240]]) art2[(15 * width + x) * 4] = value;
window.WoodEngraving.cutPixels(art2, wood, carved, width, height);
const r2 = x => art2[(15 * width + x) * 4];
assert.strictEqual(r2(2), 240, 'uncarved wood is untouched');
assert(r2(15) - r2(14) >= 50, 'the 60-step shadow survives');
assert(Math.abs(r2(16) - r2(15)) <= 3, 'the highlight is planed away');
// Carve depth is a saved per-carving choice: deeper is darker, and it re-keys caches.
const { liftFor, depthOf, cacheKey, scaleOf, carvingPattern } = window.WoodEngraving;
assert.strictEqual(depthOf({ depth: 10 }), 70);
assert.strictEqual(depthOf({ depth: 50 }), 70);
assert.strictEqual(depthOf(null), 70);
assert.strictEqual(liftFor({}), 14, 'matches the old 70% lift');
assert(liftFor({ depth: 100 }) < liftFor({ depth: 80 }) && liftFor({ depth: 80 }) < liftFor({ depth: 70 }));
assert.strictEqual(depthOf({ depth: 999 }), 100);
assert.strictEqual(depthOf({ depth: 'x' }), depthOf(null));
assert.notStrictEqual(cacheKey({ patternLibraryId: 'a', depth: 20 }), cacheKey({ patternLibraryId: 'a', depth: 80 }));
assert.strictEqual(cacheKey({ patternLibraryId: 'a', depth: 20 }), cacheKey({ patternLibraryId: 'a', depth: 70 }));
const authored = Object.freeze({ motifThinPx: -3, meshScale: 1.5, motifUrl: 'test.png' });
window.PatternLibrary = { getById: () => authored };
const saved = { patternLibraryId: 'a', meshScale: .4 };
assert.strictEqual(scaleOf({ patternLibraryId: 'a' }), 1.5, 'older saves retain authored scale');
assert.strictEqual(scaleOf({ ...saved, meshScale: 99 }), 3.2);
assert.strictEqual(scaleOf({ ...saved, meshScale: 'bad' }), 1);
const garmentPattern = carvingPattern(saved, 'clothing');
assert.strictEqual(garmentPattern.motifThinPx, 5, 'hidden thinning adds to authored signed adjustment');
assert.strictEqual(garmentPattern.meshScale, .4, 'minimum visible scale stays valid');
assert.strictEqual(garmentPattern.usageScaleMultiplier, .6, 'hidden scale is applied after the visible clamp');
assert(Math.abs(carvingPattern(saved, 'tool').usageScaleMultiplier - 1.8) < 1e-9, 'tool compensation is retained');
assert.strictEqual(carvingPattern({ pattern: {} }, 'clothing').motifThinPx, 8);
assert.strictEqual(authored.motifThinPx, -3, 'library motif remains unchanged');
assert.strictEqual(authored.meshScale, 1.5);
assert.notStrictEqual(cacheKey(saved), cacheKey({ ...saved, meshScale: 2 }), 'scale is part of the visual cache key');
// Outer frame edits use an instance override and the shared randomizer, never editing the reusable motif.
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/pattern-authoring.js'), 'utf8'), { window });
const { frameOf, effectivePattern, updateFrame, randomizeCarvingFrame } = window.WoodEngraving;
const legacy = Object.freeze({ motifUrl: 'legacy.png', repeatMode: 'grid', patternScale: 2, patternRotationDeg: 30, translateX: 5, translateY: -4 });
window.PatternLibrary = { getById: () => legacy };
const unframed = { patternLibraryId: 'old', depth: 80, meshScale: 1.2 };
assert.strictEqual(frameOf(unframed).frameShape, 'square');
assert.strictEqual(frameOf(unframed).frameScale, 2);
assert.strictEqual(frameOf(unframed).frameX, 5);
const adjusted = updateFrame(unframed, { frameShape: 'diamond', frameY: 12 });
assert.strictEqual(adjusted.patternLibraryId, 'old');
assert.strictEqual(carvingPattern(adjusted, 'clothing').frameShape, 'diamond');
assert.strictEqual(carvingPattern(adjusted, 'tool').frameY, 12);
assert.strictEqual(effectivePattern(adjusted).meshScale, 1.2);
assert.strictEqual(effectivePattern(adjusted).motifThinPx, undefined, 'editor never sees hidden raster offsets');
assert.strictEqual(legacy.translateY, -4);
assert.notStrictEqual(cacheKey(unframed), cacheKey(adjusted));
const firstRoll = randomizeCarvingFrame(adjusted, () => .5);
assert.strictEqual(firstRoll.frame.frameScale, 1.4);
assert.strictEqual(firstRoll.frame.frameRotationDeg, 180);
assert.strictEqual(firstRoll.frame.frameRandomBaseScale, 2);
assert.strictEqual(firstRoll.frame.frameShape, 'diamond');
assert.strictEqual(firstRoll.frame.frameY, 12);
assert.strictEqual(firstRoll.meshScale, 1.2);
assert.strictEqual(firstRoll.depth, 80);
const reopenedRoll = randomizeCarvingFrame(JSON.parse(JSON.stringify(firstRoll)), () => .5);
assert.strictEqual(reopenedRoll.frame.frameScale, 1.4, 'rerolls never compound shrinkage after save/reopen');
const manualScale = updateFrame(reopenedRoll, { frameScale: 3 });
assert.strictEqual(manualScale.frame.frameRandomBaseScale, null);
assert.strictEqual(randomizeCarvingFrame(manualScale, () => .5).frame.frameScale, 2.1);
assert.strictEqual(randomizeCarvingFrame(null), null);
console.log('wood engraving: ok');

// Black ink is left out of the cell stencil, so it walls cells off from each other.
const art = new Uint8ClampedArray([90, 70, 50, 255, 0, 0, 0, 255, 40, 160, 170, 255, 90, 70, 50, 0]);
assert.deepStrictEqual(Array.from(window.WoodEngraving.cellStencil(art)).filter((_, i) => i % 4 === 3), [255, 0, 255, 0]);
console.log('wood engraving cells: ok');

// Material policy: Hachutukara's wooden A layer is not always named "base".
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/config/scratchbones-config.js'), 'utf8'), { window, console });
const { clothingLayerHasWood, toolGroup, cutPixels } = window.WoodEngraving;
for (const name of ['grehlr', 'gar-wolf', "uumkao'ii", 'voorg-ass']) {
  const id = 'festivalmask_' + name;
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/config/cosmetics/clothes/masks/' + id + '.json'), 'utf8'));
  for (const [role, paletteKey] of Object.entries(config.palette.layers)) {
    assert.strictEqual(clothingLayerHasWood(id, config, { role, paletteKey }), paletteKey === 'A', id + ':' + role);
  }
}
assert(clothingLayerHasWood('ordinary_wood', {material:'wood'}, {paletteKey:null}), 'whole wooden legacy clothing remains eligible');
assert(!clothingLayerHasWood('ordinary_wood', {material:'wood'}, {materialKind:'cloth',paletteKey:'B'}), 'explicit cloth layer overrides wood garment');
assert(clothingLayerHasWood('mixed', {material:'cloth'}, {materialKind:'wood',paletteKey:'B'}), 'explicit wooden component works even outside channel A');
assert(!clothingLayerHasWood('normal_cloth', {material:'cloth'}, {paletteKey:'A'}));
assert(!clothingLayerHasWood('festivalmask_grehlr', {material:'cloth'}, {paletteKey:'A',materialKind:'metal'}));
assert.strictEqual(toolGroup({slots:['instrument']}),'Instruments');
assert.strictEqual(toolGroup({isInstrument:true}),'Instruments');
assert.strictEqual(toolGroup({slots:['weapon']}),'Weapons / Tools');

const dyed = new Uint8ClampedArray(width * height * 4), rawShade = new Uint8ClampedArray(dyed.length);
for (let i=0;i<dyed.length;i+=4) { dyed.set([80,65,50,255],i);rawShade.set([160,160,160,255],i); }
cutPixels(dyed, wood, carved, width, height, { outline, shadingData:rawShade, lift:0 });
assert(rawShade[(15*width+15)*4] < rawShade[(1*width+1)*4], 'weaving shade source receives the cut');
assert.strictEqual(rawShade[(1*width+1)*4],160,'uncarved raw shading stays exactly unchanged');
assert.strictEqual(rawShade[(5*width+15)*4],0,'both surfaces share an engraved outline');
assert.strictEqual(dyed[(5*width+15)*4],0);
console.log('wood engraving material layers and shared shading: ok');
