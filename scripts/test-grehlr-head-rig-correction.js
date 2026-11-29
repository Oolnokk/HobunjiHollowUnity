'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const correctionSource = fs.readFileSync('docs/js/grehlr-head-rig-correction.js', 'utf8');
const splineSource = fs.readFileSync('docs/js/animal-shoulder-spline.js', 'utf8');
const sharedRig = { legacy: true };
const context = {
  window: {
    CreatureGeneticsRender: { ANIMAL_HEAD_RIGS: { grehlr: sharedRig } },
    __farmLog() {},
  },
  console,
  Math,
  JSON,
  Float32Array,
};
vm.createContext(context);
vm.runInContext(correctionSource, context, { filename: 'grehlr-head-rig-correction.js' });
vm.runInContext(splineSource, context, { filename: 'animal-shoulder-spline.js' });

const api = context.window.HobunjiGrehlrHeadRigCorrection;
assert(api, 'Grehlr correction module should expose a debug-visible API');
assert.equal(api.version, 10);
assert.equal(context.window.CreatureGeneticsRender.ANIMAL_HEAD_RIGS.grehlr, sharedRig,
  'correction mutates the shared rig object in place');
assert.equal(sharedRig.legacy, undefined, 'obsolete shared-rig keys are cleared before applying the authored correction');
assert.equal(sharedRig.pivot.x, 0.3615050095996143);
assert.equal(sharedRig.pivot.y, 0.4662322932868983);

const rest = sharedRig.shoulderRest;
assert(rest?.enabled, 'Grehlr carries the authored shoulder presentation');
assert.equal(rest.useSpline, true);
assert.equal(rest.useRun1, true);
assert.equal(rest.splitFrame, false);
assert.equal(rest.splitRightUsesIdle, false);
assert.equal(rest.frameShiftX, 0.52);
assert.equal(rest.separatorRotationDeg, 0);
assert.equal(rest.separatorAspect, 1.3345195729537367);
assert.equal(rest.beforePoints.length, 7);
assert.equal(rest.afterPoints.length, 7);
assert.deepEqual(JSON.parse(JSON.stringify(rest.afterPoints)), [{"x":0.49257949302956894,"y":0.5463868424105978},{"x":0.5501603471588488,"y":0.7162198882616824},{"x":0.5988499434983796,"y":0.8736538651650594},{"x":0.6304648695335021,"y":1.0221406559458586},{"x":0.6380537670371584,"y":1.1674792628594781},{"x":0.6164203057860888,"y":1.3172527859108771},{"x":0.5624992730187898,"y":1.4800949835439379}], 'All seven refined after-points match the latest authored export');
assert.deepEqual(JSON.parse(JSON.stringify(rest.beforePoints)), [{"x":0.49257949302956894,"y":0.5463868424105978},{"x":0.583816188635752,"y":0.5507710342403657},{"x":0.6750528842419348,"y":0.5551552260701335},{"x":0.7662895798481173,"y":0.5595394178999014},{"x":0.8575262754543005,"y":0.5639236097296693},{"x":0.9487629710604835,"y":0.568307801559437},{"x":1.0399996666666664,"y":0.572691993389205}], 'All seven bind points match the latest authored export');
assert.equal(sharedRig.babyHeadScale, 1.28);
assert.equal(sharedRig.babyHeadShortening, .06);
assert.equal(sharedRig.babyHeadUsePaintedFrame, false);
assert.equal(sharedRig.babyHeadUseCustomFrame, true);
assert.equal(sharedRig.babyAbdomenEnabled, true);

const bestiary = JSON.parse(fs.readFileSync('docs/config/creatures/hobunji-creature-bestiary.json', 'utf8'));
const currentGrehlr = bestiary.creatures.find(creature => creature.id === 'grehlr')?.headRig; // Bestiary is the source imported by the painter.
assert(currentGrehlr, 'Grehlr must remain registered in the bestiary');
assert.notDeepEqual(JSON.parse(JSON.stringify(rest)), bestiary.creatures.find(creature => creature.id === 'puktuk').headRig.shoulderRest,
  'Grehlr retains its own refined shoulder pose');
assert.deepEqual(JSON.parse(JSON.stringify(api.authored)), currentGrehlr,
  'the compatibility correction must never drift from the current Grehlr export');
const runtimeLoader = fs.readFileSync('docs/js/player-body-attachment-bridge.js', 'utf8'); // Game load version must invalidate stale browser scripts.
const painterHtml = fs.readFileSync('docs/tools/animal-head-rig/index.html', 'utf8'); // Mobile author reload must use the same corrected export.
assert.match(runtimeLoader, /GrehlrHeadRigCorrection\.version\) < 10/);
assert.match(runtimeLoader, /grehlr-head-rig-correction\.js\?v=[A-Za-z0-9_-]+/, 'runtime Grehlr correction stays cache-busted');
assert.match(painterHtml, /grehlr-head-rig-correction\.js\?v=[A-Za-z0-9_-]+/, 'mobile painter Grehlr correction stays cache-busted');
assert.equal(rest.followFrameShiftX, false);

// The uploaded Grehlr shoulder pose is already authored as explicit BEFORE/AFTER curves;
// normalization must not fall back to the obsolete legacy rest-guide migration.
const normalizedRest = context.window.AnimalShoulderSpline.normalizeRest({ shoulderRest: rest });
assert.equal(normalizedRest.beforePoints.length, 7);
assert.equal(normalizedRest.afterPoints.length, 7);
assert.equal(normalizedRest.migratedFromLegacy, false);
assert.deepEqual(JSON.parse(JSON.stringify(normalizedRest.beforePoints)), JSON.parse(JSON.stringify(rest.beforePoints)));
assert.deepEqual(JSON.parse(JSON.stringify(normalizedRest.afterPoints)), JSON.parse(JSON.stringify(rest.afterPoints)));

function decodedCellCount(map) {
  assert.equal(map?.width, 128);
  assert.equal(map?.height, 96);
  assert.equal(map?.encoding, 'rle-u9');
  assert(Array.isArray(map?.data) && map.data.length % 2 === 0, 'RLE payload must be run/value pairs');
  let total = 0;
  for (let i = 0; i < map.data.length; i += 2) {
    const run = Number(map.data[i]);
    const value = Number(map.data[i + 1]);
    assert(Number.isInteger(run) && run > 0, `invalid RLE run at pair ${i / 2}`);
    assert(Number.isInteger(value) && value >= 0 && value <= 256, `invalid RLE value at pair ${i / 2}`);
    total += run;
  }
  return total;
}

const expectedCells = 128 * 96;
assert.equal(decodedCellCount(sharedRig.weightMap), expectedCells, 'Influence map decodes to the full authored grid');
assert.equal(decodedCellCount(sharedRig.compressibilityMap), expectedCells, 'Compressibility map decodes to the full authored grid');
assert.equal(decodedCellCount(sharedRig.stretchabilityMap), expectedCells, 'Stretchability map decodes to the full authored grid');

console.log('grehlr-head-rig-correction: v10 uploaded Grehlr neck, shoulder and baby-growth parity passed');
