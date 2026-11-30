'use strict';
// The full-screen "Generating cavern/den…" label belongs to the player's own building entry. Background builds
// (NPC/creature transfers, cutscene preloads) run buildBuildingScene for a map the player is not entering and
// must not flash it over ordinary play.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'docs', 'game.js'), 'utf8');
const start = src.indexOf('const showGenerationLabel = _currentBuildingMapId === mapId;');
assert(start > 0, 'buildBuildingScene must derive showGenerationLabel from the player entry target');
const region = src.slice(start, start + 12000);
const toggles = region.match(/\b(mine|cave|den)LoadingLabel(\s*&&\s*showGenerationLabel)?\)\s*\1LoadingLabel\.style\.display = '(flex|none)'/g) || [];
assert(toggles.length >= 6, 'expected show+hide for mine, cave and den labels, found ' + toggles.length);
for (const t of toggles) assert(/&&\s*showGenerationLabel/.test(t), 'ungated label toggle: ' + t);
const fnStart = src.lastIndexOf('function buildBuildingScene', start);
assert(fnStart > 0 && !/\n  function /.test(src.slice(fnStart + 30, start)), 'gate must live inside buildBuildingScene');
console.log('generation label gate ok (' + toggles.length + ' gated toggles)');
