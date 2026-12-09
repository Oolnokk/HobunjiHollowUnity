#!/usr/bin/env node
'use strict';
// How game.js wires the stepped zone build (buildZoneSceneStages + js/zone-build-driver.js). The behaviour is verified live (see
// docs/architecture/performance-investigation-log.md, 30 Nov 2026); these checks pin the structural rules that behaviour relies on:
//  * buildZoneScene stays the synchronous entry every caller uses, and delegates to the driver;
//  * the build is only ever suspended BEFORE _zoneScenes.set, so a zone is never visible half-built (trim, hasScene, ticks, NPC drop-in);
//  * every suspension goes through phaseBreak (it closes one phase's registry collection and opens the next);
//  * a one-task build keeps the original whole-scene registry traversals; only a stepped build uses per-phase collection;
//  * AreaScope offers stepScene and the stepped flag reaches the generator;
//  * the driver script loads before game.js and RemoteAreaTick.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const game = read('docs/game.js');
const index = read('docs/index.html');

// ── The synchronous entry delegates; the driver is built lazily (no temporal dead zone during early load) ───────
assert.match(game, /function buildZoneScene\(mapId, focusCol = null, focusRow = null\) \{\s*return _zoneBuildDriver\(\)\.run\(mapId, focusCol, focusRow\);\s*\}/,
  'buildZoneScene must stay the synchronous entry and run the build to completion through the driver');
assert.match(game, /function _zoneBuildDriver\(\) \{[\s\S]{0,200}if \(!_zoneBuildDriver\.instance\)/, 'the driver is created on first use from a hoisted function');
assert.match(game, /makeStages: \(mapId, focusCol, focusRow, stepped\) => buildZoneSceneStages\(mapId, focusCol, focusRow, stepped === true\)/,
  'only an explicit true marks a build as stepped');

// ── The generator body ───────────────────────────────────────────────────────────────────────────────────────────
const start = game.indexOf('function* buildZoneSceneStages(');
assert.ok(start > 0, 'buildZoneSceneStages exists');
const endMarker = '        return info;\n      }';
const end = game.indexOf(endMarker, start);
assert.ok(end > start, 'found the end of buildZoneSceneStages');
const body = game.slice(start, end + endMarker.length);

const setAt = body.indexOf('_zoneScenes.set(mapId, info);');
assert.ok(setAt > 0 && body.indexOf('_zoneScenes.set(mapId, info);', setAt + 1) === -1, 'the scene is registered exactly once');

// Remove the two generators that legitimately contain yields of their own.
const stripGenerator = (text, header, until) => {
  const from = text.indexOf(header);
  if (from < 0) return text;
  const to = text.indexOf(until, from);
  assert.ok(to > from, `end marker for ${header}`);
  return text.slice(0, from) + text.slice(to);
};
let scrubbed = stripGenerator(body, 'function* buildRuntimeChunkStages(ctx, paced = true) {', 'const buildRuntimeChunk = ctx =>'); // The streamed-chunk stages (their own scheduler).
scrubbed = stripGenerator(scrubbed, 'function* disposeRuntimeChunkStages(record) {', 'const disposeRuntimeChunk = '); // The streamed-chunk disposal stages (same scheduler as the build stages).
scrubbed = stripGenerator(scrubbed, 'function* phaseBreak()', 'beginPhase();\n'); // The one suspension point itself.
const yieldTokens = [...scrubbed.matchAll(/\byield\b\*?(?: phaseBreak\(\))?/g)].map(match => ({ at: match.index, text: match[0] }));
const comments = line => line.replace(/\/\/.*$/, '');
const codeOnly = scrubbed.split('\n').map(comments).join('\n');
const codeYields = [...codeOnly.matchAll(/\byield\b\*?(?: phaseBreak\(\))?/g)].map(match => match[0]);
assert.ok(codeYields.length >= 4, 'the build has several phase boundaries: ' + codeYields.length);
assert.ok(codeYields.every(token => token === 'yield* phaseBreak()'), 'every suspension goes through phaseBreak, found: ' + [...new Set(codeYields)].join(' | '));
void yieldTokens;

const setAtScrubbed = codeOnly.indexOf('_zoneScenes.set(mapId, info);');
const afterSet = codeOnly.slice(setAtScrubbed);
assert.ok(!/\byield\b/.test(afterSet), 'nothing may suspend after _zoneScenes.set: a registered zone must never be visible half-built');

// ── A one-task build keeps the original whole-scene traversals; a stepped build uses the per-phase results ───────
for (const [list, key, found] of [['occlusionMeshes', 'cameraObstacle', 'occlusion'], ['cullables', 'cullSphere', 'cull']]) {
  assert.ok(body.includes(`else zScene.traverse(o => { if (o.userData?.${key}) ${list}.push(o); });`), `the original ${list} traversal is kept for one-task builds`);
  assert.ok(body.includes(`if (stepped) ${list}.push(...phases.found.${found});`), `${list} uses the per-phase collection when stepped`);
}
assert.ok(body.includes('if (stepped) canopyZones.push(...phases.found.canopy);') && body.includes('else zScene.traverse(o => { if (o.userData?.canopyClamp) canopyZones.push(o.userData.canopyClamp); });'));
assert.ok(body.includes('window.ZoneBuildDriver.createPhaseCollector(zScene,'), 'the collection helper lives in the driver module');

// ── AreaScope: the all-at-once and the stepped entry points share one build ───────────────────────────────────────
assert.match(game, /ensureScene\(areaId\) \{[\s\S]{0,400}if \(!buildZoneScene\(areaId\)\) return false;/, 'ensureScene finishes any part-built zone through buildZoneScene');
assert.match(game, /stepScene\(areaId\) \{[\s\S]{0,500}_zoneBuildDriver\(\)\.step\(areaId, null, null, true\)/, 'stepScene advances the same driver and marks the build as stepped');

// ── Load order ────────────────────────────────────────────────────────────────────────────────────────────────────
const driverAt = index.indexOf('js/zone-build-driver.js?v=');
assert.ok(driverAt > 0, 'index.html loads the driver with a cache token');
assert.ok(driverAt < index.indexOf('js/remote-area-tick.js?v='), 'the driver loads before RemoteAreaTick');
assert.ok(driverAt < index.indexOf('src="game.js?v='), 'the driver loads before game.js');

const entry=game.slice(game.indexOf('async function enterZone('),game.indexOf('// Town/zone building mesh spawning',game.indexOf('async function enterZone('))); // Local entry must own the producer before scene activation.
const prepareAt=entry.indexOf('window.TerrainRenderChunks?.prepareZoneGround?.(zi.scene, zi.pathNet?.globalGroundMesh)');
assert(prepareAt>entry.indexOf("ensureZoneFeature('treasure'") && prepareAt<entry.indexOf('currentArea = mapId;'), 'local terrain preparation follows zone construction/features and precedes activation');
assert(!body.includes('prepareZoneGround'), 'remote-only zone builds do not perform local ground preparation');
console.log('zone build wiring checks passed');
