// World generation sets flat ground aside for the camps and forts stamped at
// runtime; trees, rocks and statues go down afterwards, around it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const generator = require('../docs/js/wilderness-map-generator.js');
const terrain = require('../docs/js/terrain-preview.js');
const terrainLocales = require('../docs/js/locale-terrain-placement.js');
require('../docs/js/cloud-forest-runtime.js');
const karst = globalThis.CloudForestRuntimeV2.addCloudForestKarstPlateaus;

const index = JSON.parse(fs.readFileSync('docs/config/locales/index.json', 'utf8'));
const read = file => JSON.parse(fs.readFileSync('docs/' + file.split('?')[0], 'utf8'));
const locales = index.locales.map(entry => read(entry.file))
  .filter(locale => ['great_fey_shrine', 'story_poi', 'ruin_entrance', 'den_entrance', 'life_totem'].includes(locale.category));
const zones = read('config/porakaneki-camp.json').wildernessZones;

const seeds = (process.argv[2] || 'a,b').split(',');
const totals = {};
let rough = 0; // Patches a plateau edge face reaches into; the camp then looks elsewhere.
for (const zoneId of zones) for (const seed of seeds) {
  const workspace = generator.generateZoneWorkspace(zoneId, `clearing-${seed}`, locales);
  terrainLocales.placeTerrainAwareLocales(workspace, locales, { zoneMapId: zoneId });
  if (zoneId === 'map_southern_cloud_forest') karst(workspace); // Raised after generation, as in the game.
  // The merged grid the game builds, with the plateau layers folded in.
  const merged = terrain.buildMergedZoneGrid(workspace, workspace.maps[0].id);
  const clearings = workspace.runtimeClearings;
  assert.equal(clearings.filter(c => c.kind === 'chief').length, 1, `${zoneId} ${seed}: the chief camps share one site`);
  for (const c of clearings) {
    totals[c.kind] = (totals[c.kind] || 0) + 1;
    const heights = new Set();
    const bad = {};
    for (let y = c.y; y < c.y + c.h; y++) for (let x = c.x; x < c.x + c.w; x++) {
      const tile = merged.tiles.get(`${x},${y}`) || {};
      heights.add(tile.elevTier || 0);
      const what = tile.incline ? 'incline' : ['river', 'stream', 'waterfall', 'path', 'ramp', 'wall'].includes(tile.type) ? tile.type
        : ['shrub', 'rock'].includes(tile.type) ? `${tile.type}:${tile.generatedObjectType || tile.rockKind || ''}` : null;
      if (what) bad[what] = (bad[what] || 0) + 1;
    }
    const clean = !Object.keys(bad).length && heights.size === 1;
    if (c.kind === 'chief') assert(clean, `${zoneId} ${seed}: chief clearing is bare, level ground ${JSON.stringify(bad)}`);
    else {
      assert.deepEqual(Object.keys(bad).filter(key => key !== 'incline'), [], `${zoneId} ${seed}: nothing scattered on the ${c.kind} clearing`);
      if (!clean) rough++;
    }
  }
}
// Every zone but the flooded Mire gets all of its camps and forts.
assert.deepEqual([totals.chief, totals.fort >= 6 * seeds.length, totals.camp >= 3 * seeds.length, totals.tribe >= 6 * seeds.length],
  [4 * seeds.length, true, true, true], JSON.stringify(totals));
const patches = Object.values(totals).reduce((a, b) => a + b, 0);
assert(rough <= Math.ceil(patches * 0.03), `${rough}/${patches} patches have slope tiles`);
// Sharing that site is only safe while no season puts both chiefs in one zone.
const [first, second] = ['porakaneki', 'omgurku'].map(tribe => read(`config/${tribe}-camp.json`).chiefCamp.seasonZoneMap);
for (const season of Object.keys(first)) assert.notEqual(first[season], second[season], `${season}: chiefs in different zones`);
console.log('runtime clearings OK', `${rough}/${patches} rough,`, JSON.stringify(totals), `over ${zones.length * seeds.length} maps`);
