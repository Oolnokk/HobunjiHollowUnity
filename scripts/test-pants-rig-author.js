#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const coreSource = read('docs/js/pants-rig-core.js');
const appLoaderSource = read('docs/tools/pants-rig-author/app.js');
const portraitBootstrapSource = read('docs/tools/pants-rig-author/portrait-runtime-bootstrap.js');
const appBaseSource = read('docs/tools/pants-rig-author/app-base.js');
const enhancementsSource = read('docs/tools/pants-rig-author/enhancements.js');
const hostBridgeSource = read('docs/tools/pants-rig-author/host-bridge.js');
const htmlSource = read('docs/tools/pants-rig-author/index.html');
const configSource = read('docs/config/pants-rigs.js');
const runtimeSource = read('docs/js/pants-rig-runtime.js');
const proceduralLoaderSource = read('docs/js/procedural-impact-tabs.js');
const proceduralPantsSource = read('docs/js/procedural-pants-rig-author.js');

const context = { globalThis: {} };
context.globalThis.globalThis = context.globalThis;
vm.createContext(context.globalThis);
vm.runInContext(coreSource, context.globalThis);
const Core = context.globalThis.HobunjiPantsRig;
assert(Core, 'pants rig core should install a public API');

assert.strictEqual(Core.SCHEMA, 'hobunji.pants-rigs.v1');
assert.deepStrictEqual(Array.from(Core.WEIGHT_CHANNELS), ['belt', 'leftThigh', 'leftCalf', 'rightThigh', 'rightCalf']);

const five = [
  { x: .1, y: .2 }, { x: .3, y: .2 }, { x: .5, y: .2 }, { x: .7, y: .2 }, { x: .9, y: .2 },
];
assert(Core.validateFivePointSpline(five), 'exactly five normalized points should validate');
assert(!Core.validateFivePointSpline(five.slice(0, 4)), 'four points must not validate');

const garment = {
  pantsBeltSpline: five,
  legOpenings: {
    left: five.map(point => ({ x: point.x * .4, y: point.y + .5 })),
    right: five.map(point => ({ x: .6 + point.x * .4, y: point.y + .5 })),
  },
};
const fit = Core.buildLegOpeningFitControls(garment, .75);
assert.strictEqual(fit.source.length, 15, 'fit should include 5 pinned belt + 10 opening controls');
for (let index = 0; index < 5; index++) {
  assert.deepStrictEqual(fit.source[index], fit.target[index], 'pants belt controls must stay pinned during static thickness fit');
}
const leftSourceCenter = Core.centroid(garment.legOpenings.left);
const leftTargetCenter = Core.centroid(fit.leftTarget);
assert(Math.abs(leftSourceCenter.x - leftTargetCenter.x) < 1e-9, 'opening scaling should preserve centroid x');
assert(Math.abs(leftSourceCenter.y - leftTargetCenter.y) < 1e-9, 'opening scaling should preserve centroid y');

const affine = Core.solveAffine(five, five.map(point => ({ x: point.x * .5 + .2, y: point.y * .75 + .1 })));
assert(affine, 'five belt pairs should solve a least-squares affine transform');
const mapped = Core.applyAffine(affine, { x: .4, y: .2 });
assert(Math.abs(mapped.x - .4) < 1e-8);
assert(Math.abs(mapped.y - .25) < 1e-8);

const channels = Array.from(Core.WEIGHT_CHANNELS);
const dense = new Uint8Array(4 * 3 * channels.length);
for (let cell = 0; cell < 12; cell++) {
  dense[cell * channels.length] = cell % 2 ? 128 : 255;
  dense[cell * channels.length + 1] = cell % 2 ? 127 : 0;
}
const encoded = Core.encodeWeightGridRle({ width: 4, height: 3, channels, data: dense });
const decoded = Core.decodeWeightGridRle(encoded);
assert.deepStrictEqual(Array.from(decoded.data), Array.from(dense), 'RLE weight map should round-trip exactly');

const validProject = {
  schema: Core.SCHEMA,
  garments: {
    pants_basic: {
      pantsBeltSpline: five,
      legOpenings: { left: five, right: five },
      legBones: {
        left: { hip: { x: .3, y: .3 }, knee: { x: .25, y: .5 }, ankle: { x: .2, y: .7 } },
        right: { hip: { x: .7, y: .3 }, knee: { x: .75, y: .5 }, ankle: { x: .8, y: .7 } },
      },
    },
  },
  characters: {
    'mao-ao::male': { portraitBeltSpline: five, legThickness: 1 },
  },
};
assert(Core.validateProject(validProject).ok, 'complete authoring project should validate');

assert.match(htmlSource, /Pants Rig Author/);
assert.match(htmlSource, /workspace guides only/i);
assert.match(htmlSource, /id="pantsCanvas"/);
assert.match(htmlSource, /id="portraitCanvas"/);
assert.match(htmlSource, /id="weightChannel"/);
assert.match(htmlSource, /id="legThickness"/);

assert.match(appLoaderSource, /portrait-runtime-bootstrap\.js/);
assert.match(appLoaderSource, /PantsRigPortraitBootstrap\?\.ready/);
assert.ok(appLoaderSource.indexOf('portrait-runtime-bootstrap.js') < appLoaderSource.indexOf('app-base.js'), 'portrait runtime must initialize before app-base boots');
assert.match(appLoaderSource, /app-base\.js/);
assert.match(appLoaderSource, /enhancements\.js/);
assert.match(appLoaderSource, /host-bridge\.js/);
assert.match(portraitBootstrapSource, /ensurePortraitCosmetics/);
assert.match(portraitBootstrapSource, /loadPortraitCosmetics/);
assert.match(portraitBootstrapSource, /\.\.\/\.\.\/config\//);
assert.match(portraitBootstrapSource, /\.\.\/\.\.\/assets\//);
assert.match(portraitBootstrapSource, /getPortraitFighters/);
assert.match(portraitBootstrapSource, /fighterKeys/);
assert.match(appBaseSource, /window\.getPortraitFighters/);
assert.match(appBaseSource, /NpcAvatarPreview\.renderProfileToCanvas/);
const scriptPaths = Array.from(htmlSource.matchAll(/<script src="([^"?]+)(?:\?[^"]*)?"/g), match => match[1]); // Browser script order for the shared mask wrapper.
const maskIndex = scriptPaths.indexOf('../../js/portrait-arm-cloud-mask.js');
assert(maskIndex > scriptPaths.indexOf('../../js/npc-avatar-preview-utils.js') && scriptPaths.includes('../../js/npc-avatar-preview-utils.js'), 'arm mask must load after the canonical preview API');
assert(maskIndex < scriptPaths.indexOf('app.js'), 'arm mask must be installed before the editor boots');
assert(scriptPaths.indexOf('../../js/beard-hood-cutout.js') >= 0 && scriptPaths.indexOf('../../js/beard-hood-cutout.js') < scriptPaths.indexOf('../../js/portrait-utils.js'), 'shared portrait prerequisites must load in gameplay order');
assert.doesNotMatch(appBaseSource, /onlyTorsoSprite:\s*true/, 'waistband preview must retain head and shoulder artwork');
assert.match(read('docs/tools/pants-rig-author/belt-transform-tools.js'), /getElementById\('portraitSource'\)/, 'shrinkwrap must sample the same arm-masked portrait');
assert.match(appBaseSource, /PortraitArmCloudMask\?\.mode/, 'mobile author log should identify the installed gameplay mask');
assert.match(appBaseSource, /Core\.buildLegOpeningFitControls/);
assert.match(appBaseSource, /Core\.encodeWeightGridRle/);
assert.match(appBaseSource, /window\.__pantsRigAuthorDebug/);
assert.match(enhancementsSource, /pants_basic\.png/);
assert.match(enhancementsSource, /assets\/cosmetics\/clothes\/legs\/pants_basic\.png/);
assert.match(enhancementsSource, /pantsWeightPaintOverlay/);
assert.match(enhancementsSource, /setCharacter/);
assert.match(enhancementsSource, /weight >= 16 \? Math\.max\(42/);
assert.match(hostBridgeSource, /hobunji-pants-rig-changed/);
assert.match(hostBridgeSource, /pointerup/);
assert(fs.existsSync(path.join(root, 'docs/assets/cosmetics/clothes/legs/pants_basic.png')), 'repository pants_basic.png should exist on this branch');

assert.match(configSource, /HOBUNJI_PANTS_RIGS/);
assert.match(runtimeSource, /resolveSkinnedPixelWorldPosition/);
assert.match(runtimeSource, /leftThigh/);
assert.match(runtimeSource, /staticFitImageData/);
assert.match(runtimeSource, /__pantsRigRuntimeDebug/);

assert.match(proceduralLoaderSource, /procedural-pants-rig-author\.js/);
assert.match(proceduralLoaderSource, /procedural-pants-rig-apply\.js/);
assert.match(proceduralLoaderSource, /installEditorLegBoneGuideBridge/);
assert.match(proceduralPantsSource, /HobunjiGameplayBackdrop/);
assert.match(proceduralPantsSource, /getAvatarModel/);
assert.match(proceduralPantsSource, /left_thigh/);
assert.match(proceduralPantsSource, /right_calf/);
assert.match(proceduralPantsSource, /Live 3D/);
assert.match(proceduralPantsSource, /authorApi\(\)\?\.setCharacter/);
assert.match(proceduralPantsSource, /Renderer\.attach\(THREE/, 'the live preview is drawn by the shared in-game garment renderer');
assert.match(proceduralPantsSource, /getThree\?\.\(\)/, 'the editor hands its module-scoped three namespace to the preview');
const garmentRendererSource = read('docs/js/pants-garment-renderer.js');
assert.match(garmentRendererSource, /Core\.sampleWeights/);
assert.match(garmentRendererSource, /Core\.buildLegOpeningFitControls/);
assert.match(garmentRendererSource, /Core\.skinWeightedPositions/);
assert.match(proceduralPantsSource, /globalThreeRequired: false/);
assert.doesNotMatch(proceduralPantsSource, /const THREE = window\.THREE/);
assert.match(proceduralPantsSource, /hobunji-pants-rig-changed/);
assert.match(proceduralPantsSource, /ProceduralPantsRigAuthor/);

assert.doesNotMatch(proceduralPantsSource, /<header\b/, 'the editor stylesheet hides every <header> with display:none !important; the Pants host header must be a div');
assert.doesNotMatch(proceduralPantsSource, /removeFromParent/, 'three r128 (the editor) has no Object3D.removeFromParent(); use parent.remove(mesh)');
assert.doesNotMatch(read('docs/js/procedural-pants-rig-apply.js'), /removeFromParent/, 'three r128 (the editor) has no Object3D.removeFromParent(); use parent.remove(mesh)');
assert.match(proceduralPantsSource, /getPortraitsFlipped/, 'portraits are UV-mirrored by default; the pants mesh and left/right leg channels must mirror with them');
assert.match(read('docs/js/procedural-pants-rig-apply.js'), /getPortraitsFlipped/, 'static Apply fallback must mirror with the UV-flipped portrait');
const editorSource = read('docs/tools/procedural-animation-editor/index.html');
assert.match(editorSource, /name = `\$\{side\}_thigh`/, 'the editor must create named left/right thigh nodes for Pants Rig and other adapters');
assert.match(proceduralPantsSource, /function legSearchRoot/, 'Pants must search for leg nodes from the avatar root, not just the model');

console.log('Pants rig author regression: PASS');
