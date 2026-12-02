'use strict';
// The full-screen "Generating…" label explains a freeze. Mine floors and locale caverns carve synchronously, so every
// build (player entry, NPC/creature transfer, cutscene preload) shows it. Den floors carve on a Web Worker, so a
// background den build must not flash it over ordinary play unless the worker is unavailable (synchronous fallback).
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'docs', 'game.js'), 'utf8');
const cavern = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'cavern-generator.js'), 'utf8');

const fnStart = src.indexOf('async function buildBuildingScene(mapId, ticket) {');
assert(fnStart > 0, 'buildBuildingScene not found');
const gateStart = src.indexOf('const playerEntry = _currentBuildingMapId === mapId;', fnStart);
assert(gateStart > fnStart && gateStart - fnStart < 4000, 'label gate must live near the top of buildBuildingScene');
const branchEnd = src.indexOf("} else if (mapId.startsWith('map_i_barn_')) {", gateStart);
assert(branchEnd > gateStart, 'generation branches not found');
const region = src.slice(gateStart, branchEnd);

// No raw display toggles may bypass the shared, reference-counted helper.
assert(!/LoadingLabel\.style\.display/.test(region), 'label toggled outside setGenerationLabel');
const mine = region.slice(region.indexOf('TownMine?.floorFromMapId'), region.indexOf('localeCavernDefinition) {'));
const cave = region.slice(region.indexOf('localeCavernDefinition) {'), region.indexOf("startsWith('map_i_den_')"));
const den = region.slice(region.indexOf("startsWith('map_i_den_')"));
for (const [name, body] of [['mine', mine], ['locale cavern', cave]]) {
  assert(/\n\s*setGenerationLabel\(true\);/.test(body), name + ' must show the label unconditionally (synchronous carve)');
  assert(/finally \{ setGenerationLabel\(false\); \}/.test(body), name + ' must hide the label in finally');
}
assert(/const showDenLabel = playerEntry \|\| denCarveBlocks;/.test(den), 'den label must be player entry or blocking fallback');
assert(/if \(showDenLabel\) setGenerationLabel\(true\);/.test(den) && /if \(showDenLabel\) setGenerationLabel\(false\);/.test(den), 'den show/hide must be symmetric');
assert(/denCarveBlocks = !window\.CavernGenerator\?\.canCarveOffThread\?\.\(\)/.test(region), 'den blocking must come from the worker check');
assert(/canCarveOffThread: \(\) => !_cavernWorkerUnavailable && typeof Worker === 'function'/.test(cavern), 'CavernGenerator.canCarveOffThread missing');

// Execute the helper: overlapping builds keep the overlay until the last one finishes.
const helper = region.slice(region.indexOf('const setGenerationLabel'), region.indexOf('};', region.indexOf('const setGenerationLabel')) + 2);
const label = { style: { display: 'none' } };
const run = new Function('document', 'state', helper.replace(/_generationLabelHolds/g, 'state.holds') + '\nreturn setGenerationLabel;');
const state = { holds: 0 };
const set = run({ getElementById: () => label }, state);
set(true); set(true); assert.strictEqual(label.style.display, 'flex');
set(false); assert.strictEqual(label.style.display, 'flex', 'a finishing background build must not hide the player entry overlay');
set(false); assert.strictEqual(label.style.display, 'none');
set(false); assert.strictEqual(state.holds, 0, 'hold count never goes negative');
console.log('generation label gate ok');
