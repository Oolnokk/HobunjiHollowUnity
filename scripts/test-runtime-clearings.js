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
let swappable = 0, maps = 0; // Maps with a second near pad for the next tent camp.
let fortPads = 0; // The two extra forts' pads, over the maps that can hold any.
let rough = 0; // Patches a plateau edge face reaches into; the camp then looks elsewhere.
for (const zoneId of zones) for (const seed of seeds) {
  const workspace = generator.generateZoneWorkspace(zoneId, `clearing-${seed}`, locales);
  terrainLocales.placeTerrainAwareLocales(workspace, locales, { zoneMapId: zoneId });
  if (zoneId === 'map_southern_cloud_forest') karst(workspace); // Raised after generation, as in the game.
  // The merged grid the game builds, with the plateau layers folded in.
  const merged = terrain.buildMergedZoneGrid(workspace, workspace.maps[0].id);
  const clearings = workspace.runtimeClearings;
  if (zoneId !== 'map_eastern_mire') { maps++; if (clearings.filter(c => c.use === 'near').length > 1) swappable++; }
  const uses = use => clearings.filter(c => c.use === use).length;
  assert.equal(uses('big'), 1, `${zoneId} ${seed}: the chief camps share one pad`);
  if (zoneId !== 'map_eastern_mire') assert(uses('far') === 2 && uses('open') === 2 && uses('near') >= 1,
    `${zoneId} ${seed}: forts, hunting camps and a moving tent camp have pads ${JSON.stringify(clearings.map(c => c.use))}`);
  assert(uses('fort') <= 2, `${zoneId} ${seed}: at most two extra fort pads`);
  if (zoneId !== 'map_eastern_mire') fortPads += uses('fort');
  for (const c of clearings) {
    totals[c.use] = (totals[c.use] || 0) + 1;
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
    if (c.use === 'big') assert(clean, `${zoneId} ${seed}: big pad is bare, level ground ${JSON.stringify(bad)}`);
    else {
      assert.deepEqual(Object.keys(bad).filter(key => key !== 'incline'), [], `${zoneId} ${seed}: nothing scattered on the ${c.use} clearing`);
      if (!clean) rough++;
    }
  }
}
assert(fortPads >= maps * 1.5, `${fortPads} extra fort pads over ${maps} maps`);
assert(swappable >= maps * 0.8, `${swappable}/${maps} maps can move the tent camp between near pads`);
const patches = Object.values(totals).reduce((a, b) => a + b, 0);
assert(rough <= Math.ceil(patches * 0.03), `${rough}/${patches} patches have slope tiles`);
// The same camp stamped again with its last pad ruled out lands on another one.
const vm = require('node:vm');
const sandbox = { WildernessPlacementRules: require('../docs/js/wilderness-placement-rules.js') };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync('docs/js/temporary-locales.js', 'utf8'), sandbox);
const pads = [{ use: 'near', x: 2, y: 2, w: 18, h: 18 }, { use: 'near', x: 40, y: 2, w: 18, h: 18 }, { use: 'open', x: 2, y: 40, w: 18, h: 18 }];
const camp = read('config/locales/locale_bandit_camp_small.json');
const ground = () => ({ cols: 64, rows: 64, objects: [], runtimeClearings: pads,
  tiles: Array.from({ length: 64 }, () => Array.from({ length: 64 }, () => ({ height: 0, occupiedBy: null }))) });
const padOf = site => pads.findIndex(p => site.x >= p.x - 1 && site.y >= p.y - 1 && site.x + site.w <= p.x + p.w + 1 && site.y + site.h <= p.y + p.h + 1);
const first = sandbox.TemporaryLocales.stamp(ground(), camp, { padUses: ['near', 'open'] }).site;
const next = sandbox.TemporaryLocales.stamp(ground(), camp, { padUses: ['near', 'open'],
  acceptSite: site => padOf(site) !== padOf(first) }).site;
assert(pads[padOf(first)].use === 'near' && pads[padOf(next)].use === 'near' && padOf(first) !== padOf(next), 'the replacement moves to the other near pad');
// Both chiefs stamp the one big pad, whichever goes first, even where their
// spacing rules would turn open ground down.
{
  sandbox.WildernessObjectFootprints = require('../docs/js/wilderness-object-footprints.js');
  const chief = read('config/locales/locale_porakaneki_camp_chief.json');
  const layout = { runtimeClearings: [{ use: 'big', x: 4, y: 4, w: 28, h: 28 }] };
  const view = () => ({ ...ground(), runtimeClearings: undefined, sourceLayout: layout });
  const options = { sharedPad: 'big', clearanceTiles: 3, avoidPoints: [{ col: 18, row: 18, minDistance: 30 }] };
  const one = sandbox.TemporaryLocales.stamp(view(), chief, { ...options, instanceId: 'one' });
  const two = sandbox.TemporaryLocales.stamp(view(), chief, { ...options, instanceId: 'two', shareWith: one });
  assert(one && two, 'both chief camps are placed');
  assert.deepEqual([two.site.x, two.site.y], [one.site.x, one.site.y], 'on the same ground');
  sandbox.WildernessObjectFootprints.releaseTemporaryLocale(view(), one);
  const again = sandbox.TemporaryLocales.stamp(view(), chief, { ...options, instanceId: 'one', shareWith: two });
  assert.deepEqual([again?.site.x, again?.site.y], [two.site.x, two.site.y], 'and again when one is rebuilt');
}
// Sharing that site is only safe while no season puts both chiefs in one zone.
const [porakanekiSeasons, omgurkuSeasons] = ['porakaneki', 'omgurku'].map(tribe => read(`config/${tribe}-camp.json`).chiefCamp.seasonZoneMap);
for (const season of Object.keys(porakanekiSeasons)) assert.notEqual(porakanekiSeasons[season], omgurkuSeasons[season], `${season}: chiefs in different zones`);
console.log('runtime clearings OK', `${rough}/${patches} rough,`, JSON.stringify(totals), `over ${zones.length * seeds.length} maps`);
