'use strict';
const fs = require('fs');
const path = require('path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const shared = read('docs/js/path-brick-builder.js');
const border = read('docs/js/border-terrain.js');
const runtime = read('docs/js/cloud-forest-runtime.js');
for (const expected of ['wallrecipe2.json', 'buildProjectedChunks', "tint: '#545039'"]) {
  if (!shared.includes(expected)) throw new Error(`missing shared path-brick contract: ${expected}`);
}
for (const expected of ['AuthoredCloudForestTownPathBricks', 'PathBrickBuilder.buildProjectedChunks', 'lift:heightAt', 'function addAuthoredRoadRibbon']) {
  if (!border.includes(expected)) throw new Error(`missing Cloud Forest road contract: ${expected}`);
}
// The flat ribbon is a failure fallback only: it must not be added before the bricks resolve.
const pave = border.slice(border.indexOf('function paveAuthoredRoad'), border.indexOf('function buildAuthoredWildernessScenery'));
if (pave.indexOf('addAuthoredRoadRibbon') < 0 || pave.indexOf('addAuthoredRoadRibbon') > pave.indexOf('const fallback')+400) throw new Error('ribbon must only be built inside the fallback');
for (const expected of ['mesh.layers?.enable?.(OUTLINE_LAYER)', 'DENSITY_KEEP = 0.25']) {
  if (!runtime.includes(expected)) throw new Error(`missing Cloud Forest scenery contract: ${expected}`);
}
for (const file of ['docs/js/cloud-forest-runtime.js', 'docs/js/border-terrain.js', 'docs/js/farm-path-bricks.js', 'docs/game.js']) {
  if (/new\s+(WallBuilder|WB|Builder)\(/.test(read(file).replace(/houseWallBuilder = new WallBuilder/g, ''))) throw new Error(`${file} creates its own path WallBuilder; use js/path-brick-builder.js`);
}
console.log('PASS Cloud Forest scenery contract: shared path bricks follow incline, ribbon is fallback only; 25% outlined tree wall.');
