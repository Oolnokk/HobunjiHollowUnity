'use strict';

const fs = require('fs');
const assert = require('assert');

const source = fs.readFileSync('docs/js/environment-surface-micro-plateau.js', 'utf8');

assert.doesNotMatch(source, /const SURFACE_THICKNESS = /, 'micro plateaus must never extrude a deep independent wall below their supporting walkable surface');
assert.match(source, /const SURFACE_DEPTH = /, 'cap depth must stay a single shallow tunable shared by snow and slush');
assert.match(source, /const EDGE_WIDTH = /, 'inclined micro-plateau sides need a horizontal run inside the owning tile');
assert.match(source, /return LAND_TYPES\.has\(type\) && !WATER_TYPES\.has\(type\)/, 'plateau-owned skipFloor tiles must still receive coverage');
assert.doesNotMatch(source, /!tile\?\.skipFloor/, 'skipFloor must never suppress plateau/ramp coverage');
assert.doesNotMatch(source, /sourceCandidates|prepareSource|sampleTriangle|processScanSlice|SCAN_BUDGET_MS|SCAN_TRIANGLES_PER_SLICE/, 'must not scan rendered terrain mesh triangles at all — height comes directly from grid data');
assert.match(source, /CHUNK_TILES = 16/, 'output must still be partitioned into chunk meshes for frustum culling');
assert.match(source, /chunkTiles: mode === 'snow' && activeArea\?\.startsWith\('map_'\) \? WILDERNESS_SNOW_CHUNK_TILES : CHUNK_TILES/, 'only wilderness snow uses the larger sheets');
assert.doesNotMatch(source, /BUILD_CHUNKS_PER_FRAME/, 'the whole zone must build in one synchronous pass, not spread across frames');
assert.match(source, /function buildZoneSurface\(/, 'must build the whole zone synchronously on entry');
assert.doesNotMatch(source, /setLegacyVisibility/, 'the micro renderer must never traverse the whole scene each frame to hide legacy snow');
assert.match(source, /function tileSurfaceCorners\(/, 'micro plateaus must preserve the authored walkable surface as their immutable base');
assert.match(source, /corners = \[surface, surface, surface, surface\]/, 'ordinary tile bases must stay flat at their own authored walkable elevation');
assert.match(source, /logicalSurfaceY\(tile\)/, 'flat tile height must come from tile.elevTier, not sampled mesh geometry');
assert.match(source, /rampCornerY/, 'ramps must preserve authored sloped base corners');
assert.match(source, /function walkableEdgeContinuous\(/, 'covered neighbors may join only when their authored edge heights match');
assert.match(source, /function addMicroPlateauTile\(/, 'each tile must build a rooted micro plateau rather than a hanging wall');
assert.match(source, /const axis = \[0, inset, 1 - inset, 1\]/, 'inclined perimeter must live inside the tile and terminate exactly at its edge');
assert.doesNotMatch(source, /addRoundedLip|oursMid|theirsMid/, 'surface geometry must not extrude toward a neighboring lower mesa');
assert.match(source, /MeshBasicMaterial/, 'surface material must avoid an expensive whole-zone normal solve');
assert.match(source, /isWildernessGrassChunkGroup|isRichFoliageBillboard/, 'grass-blade billboards under the surface cap must be hidden');
assert.match(source, /setGrassHidden\(grassHiddenScene, false\)/, 'grass visibility must be restored when leaving the surface zone');
assert.doesNotMatch(source, /HobunjiSurfaceStretchUV\??\./, 'caps must not be perimeter-fitted: that collapsed whole lobes onto the PNG black border');
assert.match(source, /function capCoordinate\(/, 'snow and slush share one zone-wide nine-slice stretch');
assert.doesNotMatch(source, /uv\.push\(0,0, 1,0, 0,1, 1,1\)/, 'must not fall back to one naive 0-1 UV square per tile');

assert.match(source, /MODE_PRESETS/, 'snow and slush must share one mode-driven preset table');
assert.match(source, /slush:\s*Object\.freeze\(\{[^}]*color:\s*0x817c70/, 'slush uses a muddy fallback while its texture loads');
assert.match(source, /slush:\s*Object\.freeze\(\{[^}]*textured:\s*true/, 'slush must use its own baked snow-derived texture');
assert.match(source, /slush:\s*Object\.freeze\(\{[^}]*transparent:\s*true/, 'slush must be semi-transparent');
assert.match(source, /currentSeasonName\(\)\s*===\s*'Coldmuck'/, 'slush must only appear during Coldmuck');
assert.match(source, /function isOutdoorArea\(/, 'slush must be able to appear on any outdoor zone');
assert.match(source, /function isInteriorArea\(area\)\s*\{\s*return area\.startsWith\('map_i_'\);\s*\}/, 'generated building and cavern map_i_ maps must be classified as interiors');
assert.match(source, /if \(isInteriorArea\(area\)\) return 'none';/, 'interiors must resolve to no environment surface before zone-name checks');
assert.match(source, /return area === WESTERN_SLOPE_ID;/, 'only the exterior Western Slope map itself may resolve as the permanent snow zone');
assert.doesNotMatch(source, /area\.includes\('western_slope'\)/, 'a den cavern id containing its parent western_slope name must never inherit outdoor snow');
assert.match(source, /area\.startsWith\('map_'\) && !isInteriorArea\(area\)/, 'seasonal slush must also exclude every map_i_ interior');
assert.match(source, /isWesternSlope\(area\)\)\s*return\s*'snow'/, 'Western Slope exterior must always resolve to permanent snow');

const runtime = fs.readFileSync('docs/js/environment-surface-runtime.js', 'utf8');
assert.match(runtime, /retired/i, 'the old job-queue runtime must remain retired');
assert.doesNotMatch(runtime, /processTopWorkSlice|processShellWorkSlice|queueTerrainMesh/, 'the old triangle-scanning machinery must stay gone');

console.log('Environment surface micro-plateau source checks passed.');

 // Execute the actual footprint builder against signed coordinates, a dry hole and a high contour.
const footprintStart = source.indexOf('  function makeSlushTileFootprint(');
const footprintEnd = source.indexOf('  function makeChunkMeshFromRange(', footprintStart);
const makeFootprint = new Function('CHUNK_TILES', source.slice(footprintStart, footprintEnd) + '\nreturn makeSlushTileFootprint;')(16);
const footprint = makeFootprint({ minCol: -2, cols: 1, rows: 1, width: 3,
  cameraHeights: [new Float32Array([0, .073, .05]), null, new Float32Array([1.2, 1.4, 1.3])] }, { col: -2, row: 0 });
assert.deepStrictEqual(footprint.bounds, [-2, 0, 1, 1]);
assert(footprint.slushTileHeights instanceof Float32Array);
assert.strictEqual(footprint.slushTileHeights.byteLength, 12, 'four bytes per tile, without string keys');
assert(Math.abs(footprint.slushTileHeights[0] - .073) < 1e-6);
assert(Number.isNaN(footprint.slushTileHeights[1]));
assert(Math.abs(footprint.slushTileHeights[2] - 1.4) < 1e-6);
assert.strictEqual(footprint.slushFull, false);
const fullFootprint = makeFootprint({ minCol: 0, cols: 1, rows: 1, width: 1, cameraHeights: [new Float32Array([NaN])] }, { col: 0, row: 0 });
assert.strictEqual(fullFootprint.slushFull, true);
assert.strictEqual(fullFootprint.slushTileHeights[0], Infinity, 'invalid wet height remains conservative');
assert.match(source, /if \(mode === 'slush'\) mesh.userData.hobunjiWaterTileFootprint = makeSlushTileFootprint/);
console.log('Static slush footprint checks passed.');


// Execute production extrema builder and updater against brute-force vertex scans.
{
  const {makeSlushTileFootprint: make,refreshSlushFootprint: refresh} =
    new Function('CHUNK_TILES',source.slice(footprintStart,footprintEnd)+'\nreturn {makeSlushTileFootprint,refreshSlushFootprint};')(16);
  const state={minCol:-3,cols:13,rows:16,width:16,depth:.073333333333,
    cameraHeights:[],cameraMasks:new Uint32Array(256)};
  let seed=12345;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let cell=0;cell<256;cell++){
    if(cell%13===0){state.cameraHeights.push(null);continue;}
    const count=cell%2?25:16;
    const samples=new Float32Array(count);
    let mask=0;
    for(let i=0;i<count;i++){
      samples[i]=(rand()-.5)*10;
      if(cell%7===0||cell%5!==0&&rand()>.5)mask|=1<<i;
    }
    state.cameraMasks[cell]=mask;state.cameraHeights.push(samples);
  }
  const f=make(state,{col:-3,row:0});
  const mesh={userData:{hobunjiWaterTileFootprint:f}};
  for(const delta of [0,.073333333333,-.05,.01,-.073333333333,.073333333333,0]){
    const depth=state.depth+delta;
    const applied=depth-state.depth;
    refresh(state,mesh,depth);
    for(let cell=0;cell<256;cell++){
      const h=state.cameraHeights[cell];
      if(!h){assert(Number.isNaN(f.slushTileHeights[cell]));assert(Number.isNaN(f.slushTileMinHeights[cell]));continue;}
      const values=Array.from(h,(y,i)=>y+((state.cameraMasks[cell]>>>i)&1)*applied);
      assert.strictEqual(f.slushTileHeights[cell],Math.fround(Math.max(...values)),'exact upper extrema');
      assert.strictEqual(f.slushTileMinHeights[cell],Math.fround(Math.min(...values)),'exact lower extrema');
    }
  }
  const bad=make({minCol:0,cols:1,rows:1,width:1,depth:0,cameraHeights:[new Float32Array([NaN])],cameraMasks:new Uint32Array([1])},{col:0,row:0});
  refresh({depth:0},{userData:{hobunjiWaterTileFootprint:bad}},.1);
  assert.strictEqual(bad.slushTileHeights[0],Infinity,'unknown wet tile does not become dry on melt');
}

// Cap UVs: nine-sliced and monotonic over the zone, with ink only on the real rooted perimeter.
{
  const start = source.indexOf('  function capCoordinate('), end = source.indexOf('  function addMicroPlateauTile(', start);
  const push = new Function('PNG_EDGE_FRACTION', 'PNG_NATIVE_TILES', 'INK_UV', source.slice(start, end) + '\nreturn pushCapUv;')(0.32, 6, 0.08);
  const state = { minCol: 0, width: 190, rows: 190 };
  let last = -1;
  for (let x = 2; x <= 188; x++) {
    const uv = [];
    push(state, uv, x, 95);
    assert(uv[0] > last && uv[0] >= 0.32 && uv[0] <= 0.68, 'interior snow never samples the inked border');
    last = uv[0];
  }
  const lip = [];
  push(state, lip, 95, 95, true, false, false, true);
  assert.deepStrictEqual(lip, [-0.08, 1.08], 'rooted lips sample the ink border on their own side');
}
console.log('Cap UV checks passed.');
