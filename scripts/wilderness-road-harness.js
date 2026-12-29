'use strict';
// Builds real wilderness zones in Node (generator -> plateau fold -> road pass)
// and walks them with the game's movement rules. Used by
// test-wilderness-roads.js and render-wilderness-overview.js.
const fs = require('node:fs');
const path = require('node:path');

globalThis.window = globalThis;
const docs = path.resolve(__dirname, '../docs');
const generator = require(docs + '/js/wilderness-map-generator.js');
globalThis.WildernessMapGenerator = generator;
require(docs + '/js/map-boundary-guard.js');
require(docs + '/js/wilderness-entry-corridor.js');
const roads = require(docs + '/js/wilderness-roads.js');
const terrain = require(docs + '/js/terrain-preview.js');
const localeDir = docs + '/config/locales/';
const locales = fs.readdirSync(localeDir).filter(f => f.startsWith('locale_')).map(f => JSON.parse(fs.readFileSync(localeDir + f)));

const tileHeight = t => (t.type === 'ramp' ? t.rampElevation || 0 : t.elevTier || 0);

function build(zoneId, seed) {
  const log = console.log;
  console.log = () => {}; // The entrance repair logs every build.
  try {
    const workspace = generator.generateZoneWorkspace(zoneId, seed, locales);
    return { workspace, merged: terrain.buildMergedZoneGrid(workspace, workspace.maps[0].id) };
  } finally { console.log = log; }
}

// Flood fill from a tile: cliff faces, boundary and rock are solid, and a step
// of more than 0.55 world units is only allowed onto or off a ramp.
function reachable(merged, from) {
  const grid = terrain.buildZGrid(merged.cols, merged.rows, merged.tiles);
  for (const t of merged.tiles.values()) grid[t.r][t.c].mapBoundary = !!t.mapBoundary;
  terrain.applyRampCurtainFlags(grid, merged.cols, merged.rows);
  const open = t => t && !t.mapBoundary && !t.incline && t.type !== 'rock';
  const seen = new Set([from.row * merged.cols + from.col]), queue = [[from.col, from.row]];
  for (let i = 0; i < queue.length; i++) {
    const [c, r] = queue[i], here = grid[r][c];
    for (const [nc, nr] of [[c + 1, r], [c - 1, r], [c, r + 1], [c, r - 1]]) {
      const next = grid[nr]?.[nc], key = nr * merged.cols + nc;
      if (!open(next) || seen.has(key)) continue;
      if (here.type !== 'ramp' && next.type !== 'ramp' && Math.abs(tileHeight(here) - tileHeight(next)) * 2.5 > 0.55) continue;
      seen.add(key); queue.push([nc, nr]);
    }
  }
  return (c, r) => seen.has(r * merged.cols + c);
}

// What is wrong with a zone's road network; an empty list means nothing.
function check(merged, workspace) {
  const zoneId = workspace.zoneMapId, info = merged.roads;
  if (!info) return ['no road pass ran'];
  const problems = info.warnings.slice();
  const wanted = ['hollow', 'chiefCamp'];
  if (zoneId === 'map_southern_cloud_forest') wanted.push('tradeExit');
  if (zoneId === 'map_northern_cliffs') wanted.push('northGate');
  const can = reachable(merged, info.anchors.hollow);
  for (const name of wanted) {
    const at = info.anchors[name];
    if (!at) { problems.push(`${name}: missing`); continue; }
    if (!can(at.col, at.row)) problems.push(`${name}: not walkable from the Hollow gate`);
    if (!roads.route(merged, 'hollow', name)) problems.push(`${name}: no road route`);
  }
  const camp = workspace.runtimeClearings.find(c => c.use === 'big');
  if (camp && !can(camp.x + (camp.w >> 1), camp.y + (camp.h >> 1))) problems.push('chief camp ground is cut off');
  return problems;
}

module.exports = { build, check, reachable, roads, tileHeight, zoneIds: generator.zoneMapIds() };
