'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const pngAvatar = read('docs/js/png-plane-avatar.js');
const author = read('docs/tools/animation-author/index.html');
const authorFix = read('docs/js/animation-author-preview-grounding-fix.js');
const transformDumpBootstrap = read('docs/js/transform-dump-utils.js');

assert.match(pngAvatar, /const assemblyY = \(placementRatio - 0\.5\) \* modelHeight/,
  'PNG avatar builder must retain its authored portrait placement inside the avatar model');

// Ordinary portraits retain the half-height presentation lift; gameplay-native
// compound rigs can instead own an authored floor origin (including exact zero).
// Execute both production functions rather than requiring the retired unconditional formula.
const metricsStart = author.indexOf('function finiteNumber(value, fallback = 0) {');
const metricsEnd = author.indexOf('function portraitPixelToFloorPoint(', metricsStart);
const liftStart = author.indexOf('function installCharacterRuntimePreviewLift(');
const liftEnd = author.indexOf('function characterRightArmTopMetrics(', liftStart);
assert(metricsStart >= 0 && metricsEnd > metricsStart && liftStart >= 0 && liftEnd > liftStart);
const applyLift = new Function('animationAuthor', author.slice(metricsStart, metricsEnd)
  + author.slice(liftStart, liftEnd) + '\nreturn installCharacterRuntimePreviewLift;')({ mode: 'rig' });
for (const [native, authored, expected] of [
  [false, undefined, .6], [false, 0, .6], [false, .2, .6],
  [true, undefined, .6], [true, NaN, .6], [true, Infinity, .6],
  [true, 0, 0], [true, .2, .2], [true, -.15, -.15],
]) {
  const actor = {
    source: { type: 'npc' },
    visualOffset: { position: { y: 0 } }, // The floor-relative rig origin must not move.
    model: { position: { y: .08 }, userData: { portraitModelHeight: 1.2,
      portraitModelWidth: .9, portraitVerticalPlacementRatio: .5,
      rigGameplayNativePreview: native, avatarGroundLift: authored } },
    avatarPresentation: { position: { y: -99 } }, // Existing RepositoryAvatarBox; no Three.js allocation needed.
    rigPreviewBox: { position: { set(x, y, z) { Object.assign(this, { x, y, z }); } } },
  };
  applyLift(actor);
  assert.strictEqual(actor.avatarPresentation.position.y, expected, 'presentation lift follows gameplay origin');
  assert.strictEqual(actor.model.userData.rigAvatarBox.groundLiftY, expected, 'diagnostics report actual lift');
  assert.strictEqual(actor.visualOffset.position.y, 0, 'floor-relative attachment origin stays fixed');
  assert.strictEqual(actor.model.position.y, .08, 'native model adjustment is preserved');
  assert.strictEqual(actor.rigPreviewBox.position.y, .6 + .08, 'canvas guide includes native model adjustment');
}

// The old experimental A/B repair remains available only to its dedicated test
// wrapper. It is based on the opposite grounding assumption and must never be
// injected into production Animation Author boot.
assert.match(authorFix, /groundLiftY: 0/,
  'experimental grounding A/B patch remains identifiable by its zero-lift behavior');
assert.doesNotMatch(transformDumpBootstrap, /animation-author-preview-grounding-fix\.js/,
  'production shared transform utility must not inject the experimental zero-lift patch');

console.log('Animation Author portrait presentation grounding contract guards passed');
