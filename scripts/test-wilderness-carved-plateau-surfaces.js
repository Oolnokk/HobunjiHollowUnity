'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const TP = require('../docs/js/terrain-preview.js');

const rootTiles = {}; // Synthetic authored root used to overlap every carved surface with one plateau footprint.
for (let r = 0; r < 5; r++) {
  for (let c = 0; c < 5; c++) rootTiles[`${c},${r}`] = { type: 'grass', crop: '', plateau: 'raised_island' };
}
const carvedByKey = new Map([
  ['1,1', 'river'],
  ['2,1', 'stream'],
  ['3,1', 'waterfall'],
  ['1,2', 'trench'],
  ['3,2', 'raised'],
]); // Used to verify all CARVED_TILE_TYPES survive plateau-mask merging.
for (const [key, type] of carvedByKey) rootTiles[key].type = type;

const workspace = {
  maps: [
    {
      id: 'plateau_surface_regression_root',
      category: 'exterior',
      cols: 5,
      rows: 5,
      tiles: rootTiles,
    },
    {
      id: 'plateau_surface_regression_child',
      isSubmap: true,
      parentMapId: 'plateau_surface_regression_root',
      plateauGroupId: 'raised_island',
      cols: 3,
      rows: 3,
      tiles: {
        '1,1': { type: 'grass' }, '0,2': { type: 'shrub' },
        '1,2': { type: 'weeds' }, '2,2': { type: 'path' },
      }, // Painted plateau children must keep their plants/paving without duplicating the mesa floor.
    },
  ],
  plateauGroups: [{ id: 'raised_island', elevation: 2 }],
};

const merged = TP.buildMergedZoneGrid(workspace, 'plateau_surface_regression_root');
for (const [key, type] of carvedByKey) {
  const tile = merged.tiles.get(key);
  assert.equal(tile?.type, type, `${type} at ${key} must not fold back into plateau grass`);
  assert.equal(tile?.skipFloor, true, `${type} at ${key} must retain plateau-lid ownership metadata`);
}

for (const [key, type] of [['2,2', 'grass'], ['1,3', 'shrub'], ['2,3', 'weeds'], ['3,3', 'path']]) {
  const tile = merged.tiles.get(key);
  assert.equal(tile?.type, type, `${type} child tile keeps its authored feature`);
  assert.equal(tile?.mesaGroundOwned, true, `${type} child tile reuses its parent mesa ground`);
  assert.equal(tile?.skipFloor, false, `${type} child keeps its own feature renderer available`);
  assert.equal(tile?.elevTier, 2, `${type} remains at the correct tier`);
}
const zGrid = TP.buildZGrid(merged.cols, merged.rows, merged.tiles);
assert.equal(zGrid[3][1].mesaGroundOwned, true, 'runtime grid carries the shrub floor ownership marker');
const mesa = merged.mesas[0];
assert(mesa, 'synthetic plateau should produce one mesa');
const geometry = TP.buildPlateauMesaGeometry(
  mesa,
  (mesa.toTier - mesa.fromTier) * TP.PLATEAU_UNIT,
  mesa.fromTier * TP.PLATEAU_UNIT,
  zGrid
);

const renderedMesaCells = new Set(); // Used to prove the grass lid has no triangles over carved cells.
const gridWidth = (mesa.maxC - mesa.minC + 1) * 2 + 1;
for (let i = 0; i < geometry.idx.length; i += 6) {
  const firstVertex = geometry.idx[i];
  const gi = firstVertex % gridWidth;
  const gj = Math.floor(firstVertex / gridWidth);
  renderedMesaCells.add(`${mesa.minC + Math.floor(gi / 2)},${mesa.minR + Math.floor(gj / 2)}`);
}
for (const key of carvedByKey.keys()) {
  assert(!renderedMesaCells.has(key), `mesa grass lid must leave ${key} open for carved terrain`);
}

const gameSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'game.js'), 'utf8');
const grassSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'zone-grass-billboards.js'), 'utf8');
const terrainChunkSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'terrain-render-chunks.js'), 'utf8');
const mesaSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'zone-plateau-mesa.js'), 'utf8');
const terrainGeometrySource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'terrain-geometry.js'), 'utf8'); // Route grass apron exclusion now lives here rather than inline in game.js.
const zoneRegrowthSource = fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'zone-regrowth.js'), 'utf8'); // Runtime route-apron refresh-on-edit call site now lives here rather than inline in game.js.
assert.match(gameSource, /isCarvedPlateauOverride[\s\S]{0,900}outTiles\.set\(key, \{ \.\.\.staked, type: t\.type \}\)/,
  'live workspace fold must mirror the preview carved-plateau preservation rule');
assert.match(terrainGeometrySource, /const EXCLUDED = new Set\(\[\.\.\.deps\.CARVED_TILE_TYPES,[^\n]+deps\.TileType\.RAMP, deps\.TileType\.PADDY\]\)/,
  'the route grass apron must not cover any carved surface, waterfall, ramp, or paddy');
assert.match(terrainGeometrySource, /const ownsMesaSurface[\s\S]{0,650}ownsMesaSurface\(cellAt\(ci \+ dc, cj \+ dr\)\)/,
  'the route grass apron must leave a complete one-cell seam around mesa and cliff geometry owners');
assert.match(gameSource, /const matKey = tile\.type === TileType\.PATH \? TileType\.GRASS/,
  'a route tile excluded at a cliff seam must fall back to ordinary flat grass beneath its paved bricks');
assert.match(gameSource, /const mesaGroundOwned = outTiles\.get\(key\)\?\.skipFloor === true && \['grass', 'weeds', 'shrub', 'path'\]\.includes\(type\)/,
  'live workspace fold must retain plateau ground ownership when a child paints plants or paving');
assert.match(gameSource, /zGrid\[r\]\[c\]\.mesaGroundOwned = !!mesaGroundOwned/,
  'runtime zone tiles must receive ground ownership rather than discarding it during grid construction');
assert.match(gameSource, /if \(!tile\.mesaGroundOwned\) _addToBucket\(TileType\.GRASS, window\.TerrainGeometry\.makeFloorGeo\(c, r, tile\.localeElevation(?:, true)?\)/,
  'an authored shrub on a mesa must retain its plant without drawing a duplicate grass floor');
assert.match(gameSource, /if \(tile\.mesaGroundOwned && \[TileType\.GRASS, TileType\.WEEDS, TileType\.PATH\]\.includes\(tile\.type\)\) continue/,
  'the floor builder must omit grass, weeds and bare path aprons already supplied by a mesa');
assert.match(terrainGeometrySource, /const ownsMesaSurface = tile =>[^\n]+mesaGroundOwned/,
  'the shared route network must also exclude child-painted mesa surfaces');

assert.match(gameSource, /terrainTileDebug[\s\S]{0,500}routeExcluded:/,
  'mobile Pixel Probe must receive live route exclusion metadata from the global path mesh');
assert.match(mesaSource, /if \(steep\)[\s\S]{0,360}ownerTile\.mesaCliffFace = true/,
  'the rendered mesa must tag every tile that actually emits a steep stone quad');
assert.match(mesaSource, /delete tile\.mesaCliffFace[\s\S]{0,700}buildPlateauMesa/,
  'mesa rebuilds must replace stale geometry-derived cliff ownership tags');
assert.match(terrainGeometrySource, /isExcludedTile: \(c, r\) => isExcludedCell\(c - minC, r - minR\)/,
  'load-time and runtime route-apron exclusions must share the complete-cell predicate');
assert.doesNotMatch(gameSource, /PATH_(?:MESA|Z_FIGHT)_LIFT/,
  'the route grass mesh must not use a vertical lift that can expose it through neighboring cliff faces');
assert.match(gameSource, /mesh\.name = 'zone_path_ground'/,
  'mobile Pixel Probe reports must identify the global path grass mesh directly');
assert.match(terrainGeometrySource, /bindRenderedGroundGeometry\(geometry\)[\s\S]{0,4200}refreshTile\(c, r\)[\s\S]{0,1000}indexAttr\.needsUpdate = true/,
  'the route grass apron must index the final rendered geometry for surgical runtime hole updates');
assert.doesNotMatch(gameSource, /if \(isExcluded\(tci, tcj\)\) continue/,
  'route geometry must reserve restorable triangles even for tiles carved when the zone first loads');
assert.match(terrainGeometrySource, /bindRenderedGroundGeometry\(geometry\)[\s\S]{0,1800}this\.isExcludedTile\(c, r\)\) this\.refreshTile\(c, r\)/,
  'initially carved route tiles must be collapsed before the first rendered frame');
assert.match(zoneRegrowthSource, /zi\.pathNet\?\.refreshTileAndSeam\?\.\(col, row\)/,
  'runtime wilderness edits must toggle the edited route-apron tile and its one-cell cliff seam');
assert.doesNotMatch(gameSource, /zi\.pathNet = buildPathNetworkGeo\(zi\.grid, zi\.cols, zi\.rows\)/,
  'runtime edits must not regenerate the whole route heightfield');
assert.match(gameSource, /buildTerrainTileGeo\(c, r, tile\.type, zGrid, \{ includeCutWalls: true \}\)/,
  'wilderness trench meshes must request their own visible cut walls');
assert.match(terrainGeometrySource, /const wallIdx = \[\][\s\S]{0,4000}dirtIdx\.push\(\.\.\.wallIdx\)/,
  'trench cut walls must be included in the dirt geometry');
assert.match(terrainGeometrySource, /const isCutWaterBasin = options\.includeCutWalls && deps\.WATERWAY_TYPES\.has\(type\)[\s\S]{0,4200}if \(isDepression && options\.includeCutWalls\)/,
  'wilderness waterways must use the trench-style full-depth basin and cut walls');
assert.match(grassSource, /\[deps\.TileType\.GRASS, deps\.TileType\.SHRUB, deps\.TileType\.WEEDS\]\.includes\(liveTile\.type\)/,
  'rich grass patches must reject trenches and other carved runtime tiles');

// Execute the real buildPathNetworkGeo implementation against a minimal THREE
// buffer shim, then reorder its merged triangle index as TerrainRenderChunks
// does. This proves dig -> fill -> redig mutates the final rendered order,
// rather than merely matching source text that never affects the live mesh.
class BufferAttribute {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; this.needsUpdate = false; }
  getX(i) { return this.array[i * this.itemSize]; }
  getZ(i) { return this.array[i * this.itemSize + 2]; }
}
class BufferGeometry {
  constructor() { this.attributes = {}; this.index = null; }
  setAttribute(name, attr) { this.attributes[name] = attr; return this; }
  getAttribute(name) { return this.attributes[name]; }
  setIndex(attr) { this.index = attr; return this; }
  computeVertexNormals() { return this; }
}
const THREE = { BufferAttribute, Float32BufferAttribute: BufferAttribute, BufferGeometry };

// Execute the terrain hook with a tiny non-WebGL scene to prove the
// post-transform handoff callback runs before the underlying render call.
class FakeMesh {}
class FakeRenderer { render() { assert.strictEqual(handedOffGeometry, hookGeometry, 'the native draw sees the owner updated'); } }
const hookThree = { BufferAttribute, BufferGeometry, Mesh: FakeMesh, WebGLRenderer: FakeRenderer };
const hookWindow = { THREE: hookThree };
const hookContext = vm.createContext({ window: hookWindow, performance, console }); // Both modules share the same prototype and hook registry.
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'docs', 'js', 'render-hooks.js'), 'utf8'), hookContext);
vm.runInContext(terrainChunkSource, hookContext);
const hookGeometry = new BufferGeometry()
  .setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]), 3))
  .setIndex(new BufferAttribute(new Uint16Array([0, 1, 2]), 1));
let handedOffGeometry = null;
const hookScene = { isScene: true, userData: {}, children: [{
  isMesh: true,
  parent: null,
  geometry: hookGeometry,
  material: {},
  layers: { mask: 0 },
  userData: { onTerrainGeometryReady: geometry => { handedOffGeometry = geometry; } },
}] };
hookScene.children[0].parent = hookScene;
new hookThree.WebGLRenderer().render(hookScene, {});
assert.strictEqual(handedOffGeometry, hookGeometry,
  'the installed terrain hook must hand the final geometry back before drawing');

const TileType = {
  GRASS: 'grass', PATH: 'path', TRENCH: 'trench', RAISED: 'raised',
  RIVER: 'river', STREAM: 'stream', WATERFALL: 'waterfall', SHRUB: 'shrub',
  ROCK: 'rock', TILLED: 'tilled', RAMP: 'ramp', PADDY: 'paddy',
};
const CARVED_TILE_TYPES = new Set([TileType.RIVER, TileType.STREAM, TileType.WATERFALL, TileType.TRENCH, TileType.RAISED]);
const PLATEAU_UNIT = 2.5;
const deps = { TileType, CARVED_TILE_TYPES, PLATEAU_UNIT }; // buildPathNetworkGeo's own captured deps, extracted from js/terrain-geometry.js's init(deps) pattern.
const _sharedSplitNormals = (_positions, vertCount) => new Float32Array(vertCount * 3);
global.window = { TerrainRenderChunks: { installed: true } };
const pathFunctionMatch = terrainGeometrySource.match(/(function buildPathNetworkGeo\(srcGrid, gcols, grows\) \{[\s\S]*?\n  \})\n\n  \/\/ ── Path:/);
assert(pathFunctionMatch, 'must be able to execute the live path-network builder in this regression');
const buildPathNetworkGeo = eval(`(${pathFunctionMatch[1]})`); // Executes repository code only.
const liveGrid = Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => ({ type: TileType.GRASS, elevTier: 0 })));
liveGrid[4][4].type = TileType.PATH;
liveGrid[2][2].type = TileType.TRENCH;
liveGrid[2][4].incline = true;
liveGrid[2][4].skipFloor = true;
liveGrid[2][6].mesaCliffFace = true;
liveGrid[2][6].skipFloor = true;
liveGrid[6][6].skipFloor = true;
const pathNetwork = buildPathNetworkGeo(liveGrid, 9, 9);
const mergedPosition = [];
const mergedIndex = [];
let vertexBase = 0;
for (const geometryPart of [pathNetwork.pathGeo, pathNetwork.grassGeo].filter(Boolean)) {
  mergedPosition.push(...geometryPart.getAttribute('position').array);
  for (const vertexIndex of geometryPart.index.array) mergedIndex.push(vertexIndex + vertexBase);
  vertexBase += geometryPart.getAttribute('position').count;
}
const reorderedTriangles = [];
for (let i = mergedIndex.length - 3; i >= 0; i -= 3) reorderedTriangles.push(mergedIndex[i], mergedIndex[i + 1], mergedIndex[i + 2]);
const renderedGeometry = new BufferGeometry()
  .setAttribute('position', new BufferAttribute(new Float32Array(mergedPosition), 3))
  .setIndex(new BufferAttribute(new Uint32Array(reorderedTriangles), 1));
const renderedMesh = { geometry: renderedGeometry, userData: {} };
pathNetwork.bindGlobalGroundMesh(renderedMesh);
renderedMesh.userData.onTerrainGeometryReady(renderedGeometry);
// Tiles the worn groove never reaches keep only a flat 2x2 grid (8 tris);
// groove tiles use 4x4 (32 tris) — was 6x6 (72) on every tile of the apron.
const FLAT_APRON_TILE_TRIANGLES = 8;
assert.equal(pathNetwork.renderedTileIndexRanges.get('4,4')?.length, 32, 'a path tile keeps the 4x4 grid its worn groove needs');
const trenchStarts = pathNetwork.renderedTileIndexRanges.get('2,2');
assert.equal(trenchStarts?.length, FLAT_APRON_TILE_TRIANGLES, 'one final rendered route-apron tile must retain all of its triangles');
const tileIsCollapsed = starts => starts.every(offset => {
  const a = renderedGeometry.index.array[offset];
  return renderedGeometry.index.array[offset + 1] === a && renderedGeometry.index.array[offset + 2] === a;
});
assert(tileIsCollapsed(trenchStarts), 'an initially carved tile must be absent after the final geometry handoff');
const inclineStarts = pathNetwork.renderedTileIndexRanges.get('4,2');
assert.equal(inclineStarts?.length, FLAT_APRON_TILE_TRIANGLES, 'one plateau incline tile must retain all of its restorable apron triangles');
assert(tileIsCollapsed(inclineStarts), 'a plateau incline must have no flat grass apron intersecting its cliff skin');
const renderedCliffStarts = pathNetwork.renderedTileIndexRanges.get('6,2');
assert.equal(renderedCliffStarts?.length, FLAT_APRON_TILE_TRIANGLES, 'one geometry-confirmed cliff tile must retain all of its restorable apron triangles');
assert(tileIsCollapsed(renderedCliffStarts), 'a rendered steep mesa tile must have no path grass intersecting its cliff skin');
const mesaTopStarts = pathNetwork.renderedTileIndexRanges.get('6,6');
assert.equal(mesaTopStarts?.length, FLAT_APRON_TILE_TRIANGLES, 'one flat mesa-top tile must retain all of its restorable apron triangles');
assert(tileIsCollapsed(mesaTopStarts), 'a flat mesa top must use its own lid instead of a duplicate route-grass sheet');
const mesaSeamStarts = pathNetwork.renderedTileIndexRanges.get('5,6');
assert.equal(mesaSeamStarts?.length, FLAT_APRON_TILE_TRIANGLES, 'one low tile beside a mesa must retain all of its restorable apron triangles');
assert(tileIsCollapsed(mesaSeamStarts), 'a low neighboring tile must not share raised route vertices with the mesa edge');
liveGrid[2][2].type = TileType.GRASS;
assert(pathNetwork.refreshTile(2, 2), 'filling must find the final rendered tile ranges');
assert(!tileIsCollapsed(trenchStarts), 'filling must restore the route-apron surface');
liveGrid[2][2].type = TileType.TRENCH;
assert(pathNetwork.refreshTile(2, 2), 'redigging must find the final rendered tile ranges');
assert(tileIsCollapsed(trenchStarts), 'redigging must remove the restored surface again');
liveGrid[2][4].incline = false;
assert(pathNetwork.refreshTile(4, 2), 'removing only the incline flag must find the final rendered tile ranges');
assert(tileIsCollapsed(inclineStarts), 'a mesa-owned tile must stay clear after only its incline flag is removed');
liveGrid[2][4].skipFloor = false;
assert(pathNetwork.refreshTile(4, 2), 'removing the incline mesa ownership must find the final rendered tile ranges');
assert(!tileIsCollapsed(inclineStarts), 'removing all incline mesa ownership must restore its route-apron surface');
delete liveGrid[2][6].mesaCliffFace;
assert(pathNetwork.refreshTile(6, 2), 'removing stale rendered-cliff ownership must find the final tile ranges');
assert(tileIsCollapsed(renderedCliffStarts), 'a mesa-owned tile must remain clear even when its steep-face tag is removed');
liveGrid[2][6].skipFloor = false;
assert(pathNetwork.refreshTile(6, 2), 'removing mesa ownership must find the final tile ranges');
assert(!tileIsCollapsed(renderedCliffStarts), 'a mesa rebuild that removes all ownership must restore its route-apron surface');
liveGrid[6][6].skipFloor = false;
assert(pathNetwork.refreshTileAndSeam(6, 6), 'flattening a former mesa top must find its final tile and seam ranges');
assert(!tileIsCollapsed(mesaTopStarts), 'a former mesa top must restore its route-apron surface');
assert(!tileIsCollapsed(mesaSeamStarts), 'a former mesa seam must restore its route-apron surface');

// Execute the real basin builder too. Wilderness water must be full depth at
// its shoreline and must add vertical wall triangles, while the town call
// (without includeCutWalls) retains its existing softly tapered bank.
const TRENCH_TOP = -0.5, NORMAL_TOP = 0, RAISED_TOP = 0.5, RIVER_TOP = -0.55, STREAM_TOP = -0.55;
const WATERWAY_TYPES = new Set([TileType.RIVER, TileType.STREAM, TileType.WATERFALL]);
const sameWaterway = (a, b) => a === b || (WATERWAY_TYPES.has(a) && WATERWAY_TYPES.has(b));
const DEPRESSION_TOP = {
  [TileType.TRENCH]: TRENCH_TOP,
  [TileType.RIVER]: RIVER_TOP,
  [TileType.STREAM]: STREAM_TOP,
  [TileType.WATERFALL]: RIVER_TOP,
};
Object.assign(deps, { NORMAL_TOP, RAISED_TOP, WATERWAY_TYPES, sameWaterway, DEPRESSION_TOP, getGrid: () => basinGrid });
const basinFunctionMatch = terrainGeometrySource.match(/(function buildTerrainTileGeo\(col, row, type, srcGrid = deps\.getGrid\(\), options = \{\}\) \{[\s\S]*?\n  \})\n\n  window\.TerrainGeometry = \{/);
assert(basinFunctionMatch, 'must be able to execute the live terrain-basin builder in this regression');
const buildTerrainTileGeo = eval(`(${basinFunctionMatch[1]})`); // Executes repository code only.
const basinGrid = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({ type: TileType.GRASS })));
basinGrid[1][1].type = TileType.RIVER;
const wildernessBasin = buildTerrainTileGeo(1, 1, TileType.RIVER, basinGrid, { includeCutWalls: true }).dirtGeo;
const townBasin = buildTerrainTileGeo(1, 1, TileType.RIVER, basinGrid).dirtGeo;
assert(wildernessBasin.getAttribute('position').count > townBasin.getAttribute('position').count,
  'wilderness water must add shoreline wall vertices beyond the town tapered-bed vertices');
assert(wildernessBasin.index.count > townBasin.index.count,
  'wilderness water must add visible shoreline wall triangles');
const wildernessPositions = wildernessBasin.getAttribute('position');
const northwestBedY = wildernessPositions.array[1];
assert(northwestBedY < -0.45, 'the wilderness water basin must remain full-depth at its outer corner');
const wallIndexCount = 4 * 6 * 2 * 3; // Four banks, six segments per bank, two triangles per segment.
const wallIndexStart = wildernessBasin.index.count - wallIndexCount;
for (let offset = wallIndexStart; offset < wildernessBasin.index.count; offset += 3) {
  const ia = wildernessBasin.index.array[offset] * 3;
  const ib = wildernessBasin.index.array[offset + 1] * 3;
  const ic = wildernessBasin.index.array[offset + 2] * 3;
  const ax = wildernessPositions.array[ia], ay = wildernessPositions.array[ia + 1], az = wildernessPositions.array[ia + 2];
  const abx = wildernessPositions.array[ib] - ax, aby = wildernessPositions.array[ib + 1] - ay, abz = wildernessPositions.array[ib + 2] - az;
  const acx = wildernessPositions.array[ic] - ax, acy = wildernessPositions.array[ic + 1] - ay, acz = wildernessPositions.array[ic + 2] - az;
  const normalX = aby * acz - abz * acy;
  const normalZ = abx * acy - aby * acx;
  const centerX = (ax + wildernessPositions.array[ib] + wildernessPositions.array[ic]) / 3;
  const centerZ = (az + wildernessPositions.array[ib + 2] + wildernessPositions.array[ic + 2]) / 3;
  assert(normalX * -centerX + normalZ * -centerZ > 0,
    'every cut-wall triangle must face the basin interior so backface culling does not hide it');
}
delete global.window;

console.log('wilderness carved plateau surface regression checks passed');
