#!/usr/bin/env node
'use strict';

// Guards the authored shoulder-pose leg squish and full-run2 stance: the shared
// math, the moot and voorg-ass run2 data and grips, and the game/tool/editor wiring.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sandbox = { window: {}, console };
vm.runInNewContext(fs.readFileSync('docs/js/animal-shoulder-spline.js', 'utf8'), sandbox, { filename: 'animal-shoulder-spline.js' });
const api = sandbox.window.AnimalShoulderSpline;
assert.ok(api && typeof api.normalizeLegSquish === 'function' && typeof api.applyLegSquishToCanvas === 'function');

assert.equal(api.normalizeLegSquish(null), null);
assert.equal(api.normalizeLegSquish({ enabled: false, top: .6, factor: .5 }), null, 'a disabled box is ignored');
assert.equal(api.normalizeLegSquish({ top: .6, factor: 1 }), null, '100% height is no squish');
assert.equal(api.normalizeLegSquish({ top: 1.4, factor: .5 }), null, 'a box starting at the bottom edge squishes nothing');
assert.equal(api.normalizeLegSquish({ top: .5, factor: .01 }).factor, .05, 'the squish height is clamped to 5%');
const squish = { enabled: true, top: .6, factor: .5 };
assert.equal(api.legSquishY(squish, .3), .3, 'rows above the box are unchanged');
assert.equal(api.legSquishY(squish, 1), .8, 'the bottom edge moves up to top + height * factor');
assert.ok(Math.abs(api.legSquishY(squish, .8) - .7) < 1e-12);

const authoredSandbox = { window: { CreatureGeneticsRender: {} }, console };
vm.runInNewContext(fs.readFileSync('docs/js/animal-head-rig-authored.js', 'utf8'), authoredSandbox, { filename: 'animal-head-rig-authored.js' });
const rigs = authoredSandbox.window.CreatureGeneticsRender.headRigForKind;
assert.equal(typeof rigs, 'function');
const restFor = kind => rigs(kind)?.shoulderRest;
for (const kind of ['moot', 'voorg-ass']) {
  assert.equal(restFor(kind).useRun2, true, kind + ' perches on its whole run2 frame (legs gathered under the belly)');
  assert.equal(restFor(kind).legSquish, undefined, kind + ' run2 needs no leg squish');
  assert.equal(!!restFor(kind).splitFrame, false, kind + ' is not a split frame');
}
for (const kind of ['puktuk', 'nelk', 'nazgraku', 'uumkaoii', 'gar-wolf', 'dabinggi-hound', 'grehlr']) {
  assert.equal(restFor(kind)?.legSquish, undefined, kind + ' has no leg squish');
  assert.equal(!!restFor(kind)?.useRun2, false, kind + ' keeps its authored frame');
}

const profiles = fs.readFileSync('docs/config/attachment-rig-profiles.js', 'utf8');
assert.match(profiles, /\['voorg-ass',[^\n]*null,\[-0\.03,-0\.2557,0\.051543592657975104\]/, 'voorg-ass grip sits where the run2 hooves meet');
assert.match(profiles, /\['moot',[^\n]*null,\[0\.0068,-0\.2902,0\.0024621607195501813\]/, 'moot grip sits where the run2 hooves meet');

const bridge = fs.readFileSync('docs/js/player-body-attachment-bridge.js', 'utf8');
assert.match(bridge, /applyLegSquishToCanvas\(toCanvas\(enlarged\), legSquish\)/, 'gameplay squishes the perch texture');
assert.match(bridge, /'\|squish:'/, 'the squish is part of the perch texture cache key');
const preview = fs.readFileSync('docs/js/animation-author-shoulder-pose-preview.js', 'utf8');
assert.match(preview, /applyLegSquishToCanvas\(posedCanvas, legSquish\)/, 'Animation Author perched preview matches gameplay');
assert.match(preview, /rest\?\.useRun2 \? await compose\('run2'\)/, 'Animation Author perches on run2 when authored');
assert.match(bridge, /rest\.useRun2 \? 'run2'/, 'gameplay perches on run2 when authored');
const rigger = fs.readFileSync('docs/tools/animal-head-rig/index.html', 'utf8');
assert.match(rigger, /author-part12\.js\?v=/, 'head rigger loads the squish box');
const part12 = fs.readFileSync('docs/tools/animal-head-rig/author-part12.js', 'utf8');
for (const name of ['currentShoulderRest', 'normalizeShoulderRest', 'applyShoulderRestConfig', 'captureHistoryState', 'historySignature', 'restoreHistoryState', 'drawShoulderLayer', 'drawGuides'])
  assert.match(part12, new RegExp('\\b' + name + ' = function'), 'head rigger wraps ' + name);
assert.match(part12, /id="shoulderRestUseRun2"/, 'head rigger offers the run2 stance');
console.log('animal shoulder leg squish: ok');
