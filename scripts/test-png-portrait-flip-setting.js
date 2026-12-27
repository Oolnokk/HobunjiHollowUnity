#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const avatarSource = fs.readFileSync('docs/js/png-plane-avatar.js', 'utf8'); // Guards the shared front/back portrait texture implementation.
const paritySource = fs.readFileSync('docs/js/portrait-plane-outline-parity.js', 'utf8'); // Guards CPU source-pixel skinning parity with Three.js's rendered SkinnedMesh path.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards dev-only setting visibility and the shoulder-pet hat overlay.
const indexSource = fs.readFileSync('docs/index.html', 'utf8'); // Guards the player-facing checkbox and cache-busted runtime include.
const portraitSource = fs.readFileSync('docs/js/portrait-utils.js', 'utf8'); // Guards cosmetic metadata propagation into runtime profiles.
const attachmentRigSource = fs.readFileSync('docs/config/attachment-rig-profiles.js', 'utf8'); // Guards the authored shoulder-perch pixel handoff into gameplay anchors.
const basicHeadband = JSON.parse(fs.readFileSync('docs/config/cosmetics/basic_headband.json', 'utf8')); // Authored opt-out for the cloth headband.
const leatherHeadband = JSON.parse(fs.readFileSync('docs/config/cosmetics/leather_headband.json', 'utf8')); // Authored opt-out for the leather headband.

const defaultSandbox = { window: {}, localStorage: { getItem: () => null, setItem() {} } }; // Simulates a new player with no saved portrait preference or browser document.
vm.runInNewContext(avatarSource, defaultSandbox, { filename: 'png-plane-avatar.js' });
assert.equal(defaultSandbox.window.PNGPlaneAvatar.getPortraitsFlipped(), true,
  'a new player receives flipped character portraits without changing any setting');
const legacySandbox = { window: {}, localStorage: { getItem: () => '0', setItem() {} } }; // Simulates an explicit developer opt-out retained from an earlier session.
vm.runInNewContext(avatarSource, legacySandbox, { filename: 'png-plane-avatar.js' });
assert.equal(legacySandbox.window.PNGPlaneAvatar.getPortraitsFlipped(), false,
  'the hidden developer comparison remains reversible and persistent');
const nestedPortraitRoot = {
  userData: {
    neckRig: { available: true, skinnedPlane: { isSkinnedMesh: true, skeleton: { bones: [{}] } } },
    sourceCanvas: { width: 256, height: 256 },
    portraitModelWidth: 1,
    portraitModelHeight: 1,
  },
}; // Minimal live PNG-avatar node shape required by the authored source-pixel resolver.
const outerPlayerRoot = {
  userData: {},
  traverse(visitor) { visitor(this); visitor(nestedPortraitRoot); },
}; // Mirrors game.js passing the outer player object rather than the nested PNG avatar node.
assert.equal(legacySandbox.window.PNGPlaneAvatar.resolveSkinnedPortraitRoot(outerPlayerRoot), nestedPortraitRoot,
  'shoulder-pet source-pixel placement resolves the live PNG avatar beneath the outer player root');
const attachmentSandbox = { window: {} }; // Loads authored attachment data without game startup so runtime anchor shape can be verified directly.
vm.runInNewContext(attachmentRigSource, attachmentSandbox, { filename: 'attachment-rig-profiles.js' });
for (const profile of Object.values(attachmentSandbox.window.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters)) {
  const rulePixel = profile?.shoulderPerchRule?.sourcePixel;
  if (!rulePixel) continue;
  assert.deepEqual(profile?.anchors?.shoulderPerch?.sourcePixel, rulePixel,
    `${profile.species}/${profile.gender} shoulder-perch anchor exposes its authored portrait pixel to gameplay`);
}

assert.match(avatarSource, /let portraitsFlipped = true/,
  'horizontal flipping is the default PNG character presentation');
assert.match(avatarSource, /if \(savedPortraitFlip !== null\) portraitsFlipped = savedPortraitFlip !== '0'/,
  'a missing preference keeps the new default while an explicit dev choice remains reversible');

assert.match(avatarSource, /frontOriginal: trackPortraitTexture\([\s\S]{0,240}'front'\)/,
  'the authored front character portrait is registered for horizontal flipping');
assert.match(avatarSource, /backForOriginal: trackPortraitTexture\([\s\S]{0,360}'back'\)/,
  'the authored back character portrait is registered independently for horizontal flipping');
assert.match(avatarSource, /texture\.repeat\.x = portraitsFlipped \? -state\.baseRepeatX : state\.baseRepeatX/,
  'horizontal mirroring uses UVs instead of a negative mesh scale that could reverse face culling');
assert.match(avatarSource, /texture\.offset\.x = portraitsFlipped \? state\.baseOffsetX \+ state\.baseRepeatX : state\.baseOffsetX/,
  'mirrored UVs retain the full portrait rather than sampling outside its image');
assert.match(avatarSource, /(?:const|let) renderedPixelX = portraitsFlipped \? pixelWidth - pixelX : pixelX/,
  'authored portrait landmarks mirror horizontally with the rendered portrait');
assert.match(avatarSource, /-modelWidth \/ 2 \+ \(renderedPixelX \/ pixelWidth\) \* modelWidth/,
  'skinned source-pixel world placement uses the rendered portrait X coordinate');
assert.match(avatarSource, /avatarRoot\?\.traverse\?\.\(candidate =>/,
  'authored source-pixel placement searches below an outer player root for the live PNG portrait rig');
// Bind-space, weighted skinning, output reuse and world-transform behavior execute in test-skinned-pixel-output.js.
assert.match(attachmentRigSource, /shoulderPerch: \{ \.\.\.identityAnchor\(perch, CHARACTER_PERCH_YAW\), scale: \{ x: perch\[3\], y: perch\[3\], z: perch\[3\] \}, \.\.\.\(pixel \? \{ sourcePixel: \{ \.\.\.shoulderPerchRule\.sourcePixel \} \} : \{\}\) \}/,
  'the gameplay-facing shoulder-perch anchor carries the same authored pixel used by its rule');
assert.match(avatarSource, /for \(const texture of trackedPortraitTextures\) applyPortraitTextureFlip\(texture\)/,
  'changing the setting updates already-spawned PNG character portraits immediately');
assert.match(avatarSource, /localStorage\.setItem\(PORTRAIT_FLIP_STORAGE_KEY, portraitsFlipped \? '1' : '0'\)/,
  'the portrait flip preference persists across sessions');
assert.match(indexSource, /id="settingFlipPngPortraitsRow" hidden style="display:none"/,
  'the portrait comparison row is hidden before Dev Mode initialization');
assert.ok(indexSource.indexOf('id="settingDevMode"') < indexSource.indexOf('id="settingFlipPngPortraitsRow"'),
  'the portrait comparison setting lives behind the Dev Mode control');
assert.match(gameSource, /settingFlipPngPortraitsRow\.style\.display = s_devMode \? '' : 'none'/,
  'Dev Mode is the only UI path that reveals the portrait comparison setting');
assert.match(avatarSource, /checkbox\.checked = portraitsFlipped/,
  'the checkbox initializes from the persisted renderer state');
assert.match(avatarSource, /checkbox\.addEventListener\('change', event => setPortraitsFlipped\(event\.target\.checked\)\)/,
  'the checkbox applies its value through the shared PNG avatar renderer');
assert.match(avatarSource, /getPortraitFlipDebugState: \(\) => \(\{ enabled: portraitsFlipped, trackedTextureCount: trackedPortraitTextures\.size \}\)/,
  'the renderer exposes its current state and tracked texture count for in-file diagnostics');
assert.match(avatarSource, /if \(typeof document !== 'undefined'\)/,
  'headless avatar tools can load the shared renderer without a browser document');
assert.equal(basicHeadband.specialHeadwearRules, false,
  'the Basic Headband behaves like an ordinary baked head cosmetic');
assert.equal(leatherHeadband.specialHeadwearRules, false,
  'the Leather Headband behaves like an ordinary baked head cosmetic');
assert.match(portraitSource, /specialHeadwearRules = json\.specialHeadwearRules !== false/,
  'headwear special-rule metadata survives cosmetic loading');
assert.match(gameSource, /hat\.specialHeadwearRules === false/,
  'ordinary headbands bypass shoulder-pet xray extraction and remain in the normal portrait texture');
assert.match(gameSource, /trackPortraitTexture\?\.\(THREE, texture, facingBack \? 'back' : 'front'\)/,
  'special tall-hat xray overlays flip with their matching portrait face');


// Rear compositor coordinates must survive the canvas mirror, including asymmetric
// art and a padded/cropped sprite. Test the production transform and draw-rectangle
// functions with the live preset and arbitrary positive/negative author offsets.
function extractFunctionRange(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert(start >= 0 && end > start);
  return source.slice(start, end);
}
const rearMath = new Function('PORTRAIT_L', 'PORTRAIT_CW', 'PORTRAIT_CH', 'getPortraitXformPreset',
  extractFunctionRange(portraitSource, 'function _portraitLayerDrawRect(', 'function drawPortraitLayer(') +
  extractFunctionRange(portraitSource, 'function _behindPortraitXform(', 'function _isFurLinedHood(') +
  '\nreturn {_portraitLayerDrawRect, _behindPortraitXform, _behindFlippedLayer};'
)(80, 200, 200, () => ({ax: -.0983, ay: -.0809, sx: 2.49, sy: 2.49}));
for (const ay of [-.0809, 0, .137]) for (const sx of [2.49, -2.49]) {
  for (const frame of [null, {x:20, y:10, width:234, height:173}]) {
    const front = {ax:-.0983, ay, sx, sy:2.49, frame};
    const rear = rearMath._behindPortraitXform(front);
    const image = {naturalWidth:270, naturalHeight:190};
    const f = rearMath._portraitLayerDrawRect(image, front);
    const b = rearMath._portraitLayerDrawRect(image, rear);
    assert(Math.abs(f.x - (200 - b.x - b.w)) < 1e-9, 'rear rectangle returns to identical X after whole-canvas mirror');
    assert(Math.abs(f.y - b.y) < 1e-9 && Math.abs(f.w - b.w) < 1e-9 && Math.abs(f.h - b.h) < 1e-9, 'mirror preserves Y and scale');
    assert.equal(rear.sx, -front.sx);
    assert.equal(front.ay, ay, 'front authoring is not mutated');
  }
}
const rearLayer = rearMath._behindFlippedLayer({url:'torso.png', xformPreset:'B', ay:123});
assert.equal(rearLayer.ay, .0809, 'rear body and cosmetic layers use reflected live preset, not stale author offset');
assert.equal(rearLayer.xformPreset, null);
assert.equal(rearLayer.sx, -2.49);
assert.match(portraitSource, /renderBehindView \? _behindPortraitXform\(headPreset\) : headPreset/);
assert.equal((portraitSource.match(/_behindPortraitXform\(getPortraitXformPreset\('B'\)\)/g) || []).length, 2, 'rear skull and anatomical overlays share the same transform');


// Asymmetric authored/breathing deformations need the same reflection,
// including the triangle diagonal, not just a negated sprite offset.
// Production triangle drawing must compose the logical-to-device transform,
// not replace it: 400px canvases and padded previews otherwise clip/move the
// warped portrait differently from its unwarped source.
{
  const triangle = new Function(extractFunctionRange(portraitSource,
    'function _drawPortraitLayerTriangle(', '/**\n * Draw a portrait layer warped') +
    '\nreturn _drawPortraitLayerTriangle;')();
  const operations = [];
  const context = {
    save(){}, restore(){}, beginPath(){}, moveTo(){}, lineTo(){}, closePath(){}, clip(){},
    transform(...matrix){operations.push(matrix);},
    setTransform(){throw Error('warp must preserve the outer canvas transform');},
    drawImage(){},
  };
  triangle(context, {}, 0, 0, 200, 200, [0,0], [100,0], [0,100],
    [10,20], [110,20], [10,120]);
  assert.equal(operations.length, 1);
  assert(operations[0].every((n,i)=>Math.abs(n-[1,0,0,1,10,20][i])<1e-10));
}

const warpTriangles = [];
const warp = new Function('_drawPortraitLayerTriangle',
  extractFunctionRange(portraitSource, 'function _drawPortraitLayerWarped(', '// Memoised neutral grid cache') +
  '\nreturn _drawPortraitLayerWarped;'
)((_ctx, _img, _x, _y, _w, _h, ...points) => warpTriangles.push(points));
const neutralGrid = [[0,0],[1,0],[0,1],[1,1]];
const deformedGrid = [[.1,.05],[.95,-.07],[-.03,.94],[1.12,1.03]];
warp(null,null,20,30,120,80,neutralGrid,deformedGrid,2,2,false);
warp(null,null,60,30,120,80,neutralGrid,deformedGrid,2,2,true);
assert.equal(warpTriangles.length,4);
for (let i=0;i<2;i++) for (let j=0;j<6;j++) {
  assert(Math.abs(warpTriangles[i][j][0] + warpTriangles[i+2][j][0] - 200) < 1e-9);
  assert.equal(warpTriangles[i][j][1],warpTriangles[i+2][j][1]);
}

// The shared skinned back face and a 180-degree rotated rigid back face sample
// the same canonical pixels in world space under either global portrait setting.
const reverseU = legacySandbox.window.PNGPlaneAvatar.reversePortraitGeometryU;
const us = [0, .23, .61, 1];
const originalUs = [...us];
const uv = {count:us.length, getX:i=>us[i], setX:(i,x)=>{us[i]=x;}};
const geometry = {getAttribute:name=>name === 'uv' ? uv : null};
assert.equal(reverseU(geometry), geometry);
for (let i=0; i<us.length; i++) {
  assert(Math.abs(us[i] - (1-originalUs[i])) < 1e-12);
  for (const flip of [false,true]) {
    const sample = u => flip ? 1-u : u;
    assert(Math.abs(sample(us[i]) - sample(1-originalUs[i])) < 1e-12, 'rotated rear card retains canonical pixel with either global flip');
  }
}
assert.equal(uv.needsUpdate, true);
assert.match(avatarSource, /reversePortraitU: plane\.userData\?\.hobunjiPortraitReverseU === true/, 'split skin rebuild retains rear UV mapping');
assert.match(avatarSource, /backImage \? \{ flipX: true \} : \{ blackSilhouette: true \}/, 'front-source silhouette does not mirror twice');

console.log('PNG portrait flip setting tests passed.');
