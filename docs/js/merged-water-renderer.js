(() => {
  'use strict';

  const DEFAULT_JOIN_THRESHOLD = 0.275;
  const DEFAULT_TEXTURE_TILE_SIZE = 4; // Used to repeat the water PNG across world X/Z coordinates.
  const DEFAULT_EXCEPTION_SURFACE_THRESHOLD = 0.01; // Used by inversion to decide when local surface height needs exception geometry.
  const DEFAULT_EXCEPTION_DEPTH_THRESHOLD = 0.04; // Used by inversion when color depth differs despite a near-identical surface height.
  const DEFAULT_EXCEPTION_COVERAGE_THRESHOLD = 0.04; // Used by inversion when opacity differs despite a near-identical surface height.
  const DEFAULT_WATER_DEPTH_ALPHA_THRESHOLD = 0.12; // Shared fallback for material rendering and mesh diagnostics.
  const TEXTURE_SCROLL_U = 0.012; // Used by the shared shader to drift the tiled PNG sideways.
  const TEXTURE_SCROLL_V = 0.035; // Used by the shared shader to move the tiled PNG along world Z.
  const stats = Object.create(null); // Used by the in-game Debug panel and mobile bug reports.
  const lastLoggedCounts = new Map(); // Used to suppress duplicate rebuild log messages.

  function cellKey(col, row) { return `${col},${row}`; }

  function normalizeCells(cells) {
    const byKey = new Map(); // Used by classic corner smoothing below.
    for (const source of cells || []) {
      if (!source || !Number.isFinite(source.col) || !Number.isFinite(source.row) || !Number.isFinite(source.surfaceY)) continue;
      const cell = {
        col: source.col,
        row: source.row,
        surfaceY: source.surfaceY,
        depth: Math.max(0, Math.min(1, Number.isFinite(source.depth) ? source.depth : 1)),
        coverage: Math.max(0, Math.min(1, Number.isFinite(source.coverage)
          ? source.coverage
          : (Number.isFinite(source.depth) ? source.depth : 1))),
        flowX: Number.isFinite(source.flowX) ? source.flowX : 0,
        flowZ: Number.isFinite(source.flowZ) ? source.flowZ : 0,
        visible: source.visible !== false,
      };
      byKey.set(cellKey(cell.col, cell.row), cell);
    }
    return byKey;
  }

  function touchingCells(byKey, vertexX, vertexZ) {
    return [
      byKey.get(cellKey(vertexX, vertexZ)),
      byKey.get(cellKey(vertexX - 1, vertexZ)),
      byKey.get(cellKey(vertexX, vertexZ - 1)),
      byKey.get(cellKey(vertexX - 1, vertexZ - 1)),
    ].filter(cell => cell && cell.visible !== false);
  }

  function areEdgeNeighbors(a, b) {
    return Math.abs(a.col - b.col) + Math.abs(a.row - b.row) === 1;
  }

  // Returns the surface height for one tile at one of its corners. Tiles only
  // share a corner component when they also share an edge and their water
  // surfaces are close enough to represent one continuous body. This makes
  // small simulation head differences slope cleanly while preserving real
  // steps between raised ground, ordinary ground, and dug trenches.
  function cornerHeightFor(cell, touching, joinThreshold) {
    const component = new Set([cell]); // Used to gather mutually connected water cells at this corner.
    let changed = true; // Used to continue expanding the local connected component until stable.
    while (changed) {
      changed = false;
      for (const candidate of touching) {
        if (component.has(candidate)) continue;
        for (const member of component) {
          if (areEdgeNeighbors(candidate, member)
              && Math.abs(candidate.surfaceY - member.surfaceY) <= joinThreshold) {
            component.add(candidate);
            changed = true;
            break;
          }
        }
      }
    }
    let sum = 0; // Used to average the connected component into one shared corner height.
    for (const member of component) sum += member.surfaceY;
    return sum / component.size;
  }

  function emptySurfaceData(tileCount = 0) {
    return {
      positions: [],
      tileSlopeY: new Map(), // Non-flat cells retain the four rendered heights for swimming.
      tileMaxY: new Map(), // Rendered tops for local quads. Flat flood rectangles share one baseline top.
      uvs: [],
      depths: [],
      coverages: [],
      flows: [],
      indices: [],
      tileCount,
      representation: 'tile-merged',
      baselineVisible: false,
      baselineDepth: null,
      baselineCoverage: null,
      baselineSurfaceY: null,
      baselineRectangles: 0,
      baselineFootprint: null, // Exact emitted rectangles for map-wide and inverted water.
      exceptionCount: 0,
      maskedCellCount: 0,
      inversionFallback: false,
    };
  }

  function appendCellQuad(data, cell, touchingByKey, joinThreshold, yOffset, textureTileSize) {
    const corners = [ // Used to emit this classic tile's four world-space water corners.
      [cell.col, cell.row],
      [cell.col + 1, cell.row],
      [cell.col, cell.row + 1],
      [cell.col + 1, cell.row + 1],
    ];
    const vertexIndex = data.positions.length / 3; // Used by the two triangles appended after the four vertices.
    let maxY = -Infinity; // Highest rendered corner of this wet tile.
    for (const [x, z] of corners) {
      const touching = touchingCells(touchingByKey, x, z); // Used to keep gentle water heads continuous across shared corners.
      const y = cornerHeightFor(cell, touching, joinThreshold) + yOffset; // Used as the rendered surface height for this corner.
      maxY = Math.max(maxY, y);
      data.positions.push(x, y, z);
      data.uvs.push(x / textureTileSize, z / textureTileSize);
      data.depths.push(cell.depth);
      data.coverages.push(cell.coverage);
      data.flows.push(cell.flowX, cell.flowZ);
    }
    const key = cellKey(cell.col, cell.row); // Same tile identity as the existing water-depth metadata.
    data.tileMaxY.set(key, maxY);
    const y0 = data.positions[vertexIndex * 3 + 1], y1 = data.positions[vertexIndex * 3 + 4];
    const y2 = data.positions[vertexIndex * 3 + 7], y3 = data.positions[vertexIndex * 3 + 10];
    if (y0 !== y1 || y0 !== y2 || y0 !== y3) data.tileSlopeY.set(key, [y0, y1, y2, y3]);
    data.indices.push(
      vertexIndex, vertexIndex + 2, vertexIndex + 3,
      vertexIndex, vertexIndex + 3, vertexIndex + 1,
    );
  }

  function appendFlatRectangle(data, rectangle, baseline, yOffset, textureTileSize) {
    const x0 = rectangle.col; // Used as the rectangle's west edge in world-tile coordinates.
    const z0 = rectangle.row; // Used as the rectangle's north edge in world-tile coordinates.
    const x1 = x0 + rectangle.width; // Used as the rectangle's east edge after greedy merging.
    const z1 = z0 + rectangle.height; // Used as the rectangle's south edge after greedy merging.
    const vertexIndex = data.positions.length / 3; // Used by the baseline rectangle's two triangles.
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
      data.positions.push(x, baseline.surfaceY + yOffset, z);
      data.uvs.push(x / textureTileSize, z / textureTileSize);
      data.depths.push(baseline.depth);
      data.coverages.push(baseline.coverage);
      data.flows.push(baseline.flowX, baseline.flowZ);
    }
    data.indices.push(
      vertexIndex, vertexIndex + 2, vertexIndex + 3,
      vertexIndex, vertexIndex + 3, vertexIndex + 1,
    );
  }

  function buildSurfaceData(cells, options = {}) {
    const byKey = normalizeCells(cells); // Used by classic tile geometry and corner smoothing.
    const joinThreshold = Number.isFinite(options.joinThreshold)
      ? Math.max(0, options.joinThreshold)
      : DEFAULT_JOIN_THRESHOLD;
    const yOffset = Number.isFinite(options.yOffset) ? options.yOffset : 0.015; // Used to prevent water/ground z-fighting.
    const textureTileSize = Math.max(0.001, Number.isFinite(options.textureTileSize)
      ? options.textureTileSize
      : DEFAULT_TEXTURE_TILE_SIZE); // Converts world coordinates into repeating texture-space units.
    let visibleCount = 0; // Used by stats for classic/fallback geometry.
    for (const cell of byKey.values()) if (cell.visible !== false) visibleCount++;
    const data = emptySurfaceData(visibleCount); // Receives the classic per-wet-tile merged geometry.
    for (const cell of byKey.values()) {
      if (cell.visible === false) continue;
      appendCellQuad(data, cell, byKey, joinThreshold, yOffset, textureTileSize);
    }
    return data;
  }

  function normalizeBaseline(options) {
    const source = options.baseline || {}; // Used to normalize WaterSystem's common weather-driven map level.
    const simulationDepth = Math.max(0, Math.min(1, Number.isFinite(source.depth) ? source.depth : 0)); // Used to retain the actual simulated flood amount independently of its appearance.
    const simulationCoverage = Math.max(0, Math.min(1, Number.isFinite(source.coverage) ? source.coverage : simulationDepth)); // Used to decide whether the simulated baseline is genuinely visible.
    const renderDepth = Math.max(0, Math.min(1, Number.isFinite(source.renderDepth) ? source.renderDepth : simulationDepth)); // Used by the shader when a broad surface should visually match authored stable water instead of changing color with simulated depth.
    const renderCoverage = Math.max(0, Math.min(1, Number.isFinite(source.renderCoverage) ? source.renderCoverage : simulationCoverage)); // Used by the shader when visual opacity must be independent of simulated flood depth.
    const renderFlowX = Number.isFinite(source.renderFlowX) ? source.renderFlowX : source.flowX; // Used by the shared sheen shader without mutating the simulation's physical flow vector.
    const renderFlowZ = Number.isFinite(source.renderFlowZ) ? source.renderFlowZ : source.flowZ; // Used with renderFlowX to match stable-water sheen strength where requested.
    return {
      visible: source.visible !== false && Number.isFinite(source.surfaceY) && simulationCoverage > 0,
      surfaceY: Number.isFinite(source.surfaceY) ? source.surfaceY : 0,
      depth: renderDepth,
      coverage: renderCoverage,
      flowX: Number.isFinite(renderFlowX) ? renderFlowX : 0,
      flowZ: Number.isFinite(renderFlowZ) ? renderFlowZ : 0,
    };
  }

  function buildMapWidePlaneSurfaceData(options = {}) {
    const cols = Math.max(0, Number(options.cols) || 0); // Used as the flood plane's full map width in world-tile units.
    const rows = Math.max(0, Number(options.rows) || 0); // Used as the flood plane's full map depth in world-tile units.
    const baseline = normalizeBaseline(options); // Used as the single authoritative flood surface height/color/coverage.
    const data = emptySurfaceData(Math.ceil(cols) * Math.ceil(rows)); // Used by diagnostics to report how much map area this one quad covers.
    data.representation = 'map-wide-plane';
    data.baselineVisible = baseline.visible;
    data.baselineDepth = baseline.depth;
    data.baselineCoverage = baseline.coverage;
    data.baselineSurfaceY = baseline.surfaceY;
    if (!cols || !rows || !baseline.visible) return data;

    const yOffset = Number.isFinite(options.yOffset) ? options.yOffset : 0.015; // Used to prevent the flood sheet from z-fighting with equal-height terrain.
    const textureTileSize = Math.max(0.001, Number.isFinite(options.textureTileSize)
      ? options.textureTileSize
      : DEFAULT_TEXTURE_TILE_SIZE); // Used to preserve the same world-space water texture scale across the whole map.
    const rectangles = options.rectangles || [{ col: 0, row: 0, width: cols, height: rows }];
    for (const rectangle of rectangles) appendFlatRectangle(data, rectangle, baseline, yOffset, textureTileSize);
    data.baselineRectangles = rectangles.length;
    data.baselineFootprint = rectangles;
    data.tileCount = rectangles.reduce((total, rect) => total + rect.width * rect.height, 0);
    return data;
  }

  function normalizeGrid(cells, cols, rows) {
    const grid = new Array(cols * rows); // Used by inversion for numeric O(1) lookup instead of string-key Maps.
    for (const source of cells || []) {
      if (!source || !Number.isFinite(source.col) || !Number.isFinite(source.row) || !Number.isFinite(source.surfaceY)) continue;
      const col = Math.floor(source.col); // Used to address this source cell in the dense inversion grid.
      const row = Math.floor(source.row); // Used to address this source cell in the dense inversion grid.
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      const depth = Math.max(0, Math.min(1, Number.isFinite(source.depth) ? source.depth : 1)); // Used for local exception color and baseline comparison.
      grid[row * cols + col] = {
        col,
        row,
        surfaceY: source.surfaceY,
        depth,
        coverage: Math.max(0, Math.min(1, Number.isFinite(source.coverage) ? source.coverage : depth)),
        flowX: Number.isFinite(source.flowX) ? source.flowX : 0,
        flowZ: Number.isFinite(source.flowZ) ? source.flowZ : 0,
        visible: source.visible !== false,
      };
    }
    return grid;
  }

  function gridCell(grid, cols, rows, col, row) {
    if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
    return grid[row * cols + col] || null;
  }

  function touchingGridCells(grid, cols, rows, vertexX, vertexZ) {
    return [
      gridCell(grid, cols, rows, vertexX, vertexZ),
      gridCell(grid, cols, rows, vertexX - 1, vertexZ),
      gridCell(grid, cols, rows, vertexX, vertexZ - 1),
      gridCell(grid, cols, rows, vertexX - 1, vertexZ - 1),
    ].filter(cell => cell && cell.visible !== false);
  }

  function appendGridCellQuad(data, cell, grid, cols, rows, joinThreshold, yOffset, textureTileSize) {
    const corners = [ // Used to emit a wet exception while sampling only nearby dense-grid neighbors.
      [cell.col, cell.row],
      [cell.col + 1, cell.row],
      [cell.col, cell.row + 1],
      [cell.col + 1, cell.row + 1],
    ];
    const vertexIndex = data.positions.length / 3; // Used by this exception tile's two triangles.
    let maxY = -Infinity; // Highest rendered corner of this wet tile.
    for (const [x, z] of corners) {
      const touching = touchingGridCells(grid, cols, rows, x, z); // Used to preserve old shared-corner slopes without string-key lookups.
      const y = cornerHeightFor(cell, touching, joinThreshold) + yOffset; // Used as the rendered exception-corner height.
      maxY = Math.max(maxY, y);
      data.positions.push(x, y, z);
      data.uvs.push(x / textureTileSize, z / textureTileSize);
      data.depths.push(cell.depth);
      data.coverages.push(cell.coverage);
      data.flows.push(cell.flowX, cell.flowZ);
    }
    const key = cellKey(cell.col, cell.row); // Same tile identity as the existing water-depth metadata.
    data.tileMaxY.set(key, maxY);
    const y0 = data.positions[vertexIndex * 3 + 1], y1 = data.positions[vertexIndex * 3 + 4];
    const y2 = data.positions[vertexIndex * 3 + 7], y3 = data.positions[vertexIndex * 3 + 10];
    if (y0 !== y1 || y0 !== y2 || y0 !== y3) data.tileSlopeY.set(key, [y0, y1, y2, y3]);
    data.indices.push(
      vertexIndex, vertexIndex + 2, vertexIndex + 3,
      vertexIndex, vertexIndex + 3, vertexIndex + 1,
    );
  }

  function collectBaselineRectangles(coverage, cols, rows) {
    const used = new Uint8Array(coverage.length); // Used to ensure each baseline-compatible tile belongs to exactly one rectangle.
    const rectangles = []; // Used by inversion to emit large baseline quads around holes.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const start = row * cols + col; // Used to address this candidate baseline cell.
        if (!coverage[start] || used[start]) continue;
        let width = 1; // Used to extend the rectangle east while cells remain baseline-compatible.
        while (col + width < cols) {
          const idx = row * cols + col + width; // Used to test the next eastward cell.
          if (!coverage[idx] || used[idx]) break;
          width++;
        }
        let height = 1; // Used to extend the full rectangle south while every cell across its width stays compatible.
        outer: while (row + height < rows) {
          for (let x = 0; x < width; x++) {
            const idx = (row + height) * cols + col + x; // Used to test the next candidate row.
            if (!coverage[idx] || used[idx]) break outer;
          }
          height++;
        }
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) used[(row + y) * cols + col + x] = 1;
        }
        rectangles.push({ col, row, width, height });
      }
    }
    return rectangles;
  }

  // Inverted representation: cells matching the common weather-driven level
  // become greedily merged flat rectangles in the same BufferGeometry.
  // Dry/solid/different cells are literal geometry holes, so there is no
  // fragment mask texture, discard branch, or extra texture sample. Wet
  // exceptions are appended as local smoothed quads. Every baseline rectangle
  // replaces at least one old tile quad, so this representation can never
  // exceed the classic visible-water quad count while a baseline is active.
  function buildInvertedSurfaceData(cells, options = {}) {
    const cols = Math.max(0, Math.floor(Number(options.cols) || 0)); // Used as the inversion coverage-grid width.
    const rows = Math.max(0, Math.floor(Number(options.rows) || 0)); // Used as the inversion coverage-grid height.
    if (!cols || !rows) return buildSurfaceData(cells, options);

    const baseline = normalizeBaseline(options); // Used to classify common cells versus local exceptions.
    if (!baseline.visible) {
      const classic = buildSurfaceData(cells, options); // Used directly during dry weather because inversion has no baseline to compress.
      classic.inversionFallback = true;
      return classic;
    }

    const grid = normalizeGrid(cells, cols, rows); // Used for numeric classification and exception corner smoothing.
    const joinThreshold = Number.isFinite(options.joinThreshold)
      ? Math.max(0, options.joinThreshold)
      : DEFAULT_JOIN_THRESHOLD;
    const surfaceThreshold = Number.isFinite(options.exceptionSurfaceThreshold)
      ? Math.max(0, options.exceptionSurfaceThreshold)
      : DEFAULT_EXCEPTION_SURFACE_THRESHOLD;
    const depthThreshold = Number.isFinite(options.exceptionDepthThreshold)
      ? Math.max(0, options.exceptionDepthThreshold)
      : DEFAULT_EXCEPTION_DEPTH_THRESHOLD;
    const coverageThreshold = Number.isFinite(options.exceptionCoverageThreshold)
      ? Math.max(0, options.exceptionCoverageThreshold)
      : DEFAULT_EXCEPTION_COVERAGE_THRESHOLD;
    const yOffset = Number.isFinite(options.yOffset) ? options.yOffset : 0.015; // Used to prevent water/ground z-fighting.
    const textureTileSize = Math.max(0.001, Number.isFinite(options.textureTileSize)
      ? options.textureTileSize
      : DEFAULT_TEXTURE_TILE_SIZE); // Used for the same continuous world-space UVs as the classic path.
    const baselineCoverage = new Uint8Array(cols * rows); // Marks cells that the greedily merged weather baseline may cover.
    const wetExceptionIndices = []; // Used to append only locally different wet tiles after baseline rectangles.
    let visibleCount = 0; // Used by stats and the defensive quad-count invariant below.
    let maskedCellCount = 0; // Used by diagnostics to report cells geometrically omitted from the baseline.

    for (let index = 0; index < grid.length; index++) {
      const cell = grid[index]; // Used to compare this actual simulation cell against the weather baseline.
      const cellVisible = !!cell && cell.visible !== false; // Used to distinguish dry/solid holes from wet local exceptions.
      if (cellVisible) visibleCount++;
      let differs = cellVisible !== baseline.visible; // Used as the first exception test for dry/solid versus wet baseline state.
      if (!differs && cellVisible) {
        differs = Math.abs(cell.surfaceY - baseline.surfaceY) > surfaceThreshold
          || Math.abs(cell.depth - baseline.depth) > depthThreshold
          || Math.abs(cell.coverage - baseline.coverage) > coverageThreshold;
      }
      if (differs) {
        maskedCellCount++;
        if (cellVisible) wetExceptionIndices.push(index);
      } else if (cellVisible) {
        baselineCoverage[index] = 1;
        cell.surfaceY = baseline.surfaceY; // Used so neighboring exception corners meet the flat baseline exactly.
      }
    }

    const rectangles = collectBaselineRectangles(baselineCoverage, cols, rows); // Used to replace baseline tile quads with large rectangle quads.
    const invertedQuadCount = rectangles.length + wetExceptionIndices.length; // Used to enforce the structural geometry-cost invariant.
    if (invertedQuadCount > visibleCount) {
      const classic = buildSurfaceData(cells, options); // Defensive fallback for an invariant violation; should be unreachable.
      classic.representation = 'tile-merged-fallback';
      classic.inversionFallback = true;
      return classic;
    }

    const data = emptySurfaceData(visibleCount); // Receives the rectangle-compressed baseline plus wet exception quads.
    data.representation = 'baseline-geometry-exceptions';
    data.baselineVisible = true;
    data.baselineDepth = baseline.depth;
    data.baselineCoverage = baseline.coverage;
    data.baselineSurfaceY = baseline.surfaceY;
    data.baselineRectangles = rectangles.length;
    data.baselineFootprint = rectangles;
    data.exceptionCount = wetExceptionIndices.length;
    data.maskedCellCount = maskedCellCount;
    for (const rectangle of rectangles) appendFlatRectangle(data, rectangle, baseline, yOffset, textureTileSize);
    for (const index of wetExceptionIndices) {
      const cell = grid[index]; // Used to append this one wet tile whose local level differs from the baseline.
      if (cell) appendGridCellQuad(data, cell, grid, cols, rows, joinThreshold, yOffset, textureTileSize);
    }
    return data;
  }

  function createMaterial(THREE, options = {}) {
    const fallbackPixel = new Uint8Array([172, 190, 184, 255]);
    const fallbackTexture = new THREE.DataTexture(fallbackPixel, 1, 1, THREE.RGBAFormat);
    fallbackTexture.needsUpdate = true;
    const composerThreshold = typeof window !== 'undefined'
      ? window.SurfaceOcclusionComposer?.WATER_DEPTH_ALPHA_THRESHOLD
      : null; // Shared with every other x-ray surface consumer when the composer is loaded.
    const depthAlphaThreshold = Math.max(0, Math.min(1,
      Number(composerThreshold) || DEFAULT_WATER_DEPTH_ALPHA_THRESHOLD)); // Faint water fringe remains visible but does not become a full-strength depth occluder.
    const uniforms = {
      uTime: { value: 0 },
      uWaterTexture: { value: fallbackTexture },
      uDeepColor: { value: new THREE.Color(options.deepColor ?? 0x14658e) },
      uShallowColor: { value: new THREE.Color(options.shallowColor ?? 0x75d5df) },
      uOpacity: { value: Math.max(0, Math.min(1, options.opacity ?? 0.8)) },
      uHobunjiOpaqueSurface: { value: 0 }, // Replay-free mode forces full fragment alpha.
      uHobunjiSurfaceOcclusionDepthOnly: { value: 0 },
      uHobunjiSurfaceOcclusionDepthAlphaThreshold: { value: depthAlphaThreshold },
      uHobunjiWaterReplayClipScopeCount: { value: 0 }, // Zero disables physical clipping during normal water rendering.
      uHobunjiWaterReplayClipRadius: { value: 0 }, // The held renderer supplies the same tile radius used by its CPU guard.
      uHobunjiWaterReplayClipScopes: { value: new Float32Array(24) }, // Six vec4 pairs cover twelve owner tiles with modest WebGL1 uniforms.
    };
    const material = typeof window !== 'undefined' && window.HobunjiRenderer?.nodeMaterials && THREE.TSL
      ? createNodeMaterial(THREE, uniforms)
      : new THREE.ShaderMaterial({
      name: 'merged_textured_water_material',
      uniforms,
      vertexShader: `
        attribute float aDepth;
        attribute float aCoverage;
        attribute vec2 aFlow;
        varying vec2 vUv;
        varying float vDepth;
        varying float vCoverage;
        varying vec2 vFlow;
        varying vec2 vWaterWorldXZ;
        void main() {
          vWaterWorldXZ = (modelMatrix * vec4(position, 1.0)).xz; // Per-fragment world position, never the merged river's huge bounds.
          vUv = uv;
          vDepth = aDepth;
          vCoverage = aCoverage;
          vFlow = aFlow;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform sampler2D uWaterTexture;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform float uOpacity;
         uniform float uHobunjiOpaqueSurface;
        uniform float uHobunjiSurfaceOcclusionDepthOnly;
        uniform float uHobunjiSurfaceOcclusionDepthAlphaThreshold;
        uniform float uHobunjiWaterReplayClipScopeCount;
        uniform float uHobunjiWaterReplayClipRadius;
        uniform vec4 uHobunjiWaterReplayClipScopes[6];
        varying vec2 vWaterWorldXZ;
        varying vec2 vUv;
        varying float vDepth;
        varying float vCoverage;
        varying vec2 vFlow;
        void main() {
          // The selective held/foot replay clips physical water fragments to
          // nearby owner tiles, even when one merged river spans the whole zone.
          // Scope count stays zero in the ordinary world color pass.
          if (uHobunjiWaterReplayClipScopeCount > 0.5) {
            bool nearOwner = false;
            for (int i = 0; i < 6; i++) {
              float first = float(i * 2);
              vec4 pair = uHobunjiWaterReplayClipScopes[i];
              if (first < uHobunjiWaterReplayClipScopeCount
                  && all(lessThanEqual(abs(vWaterWorldXZ - (pair.xy + vec2(0.5))), vec2(uHobunjiWaterReplayClipRadius)))) nearOwner = true;
              if (first + 1.0 < uHobunjiWaterReplayClipScopeCount
                  && all(lessThanEqual(abs(vWaterWorldXZ - (pair.zw + vec2(0.5))), vec2(uHobunjiWaterReplayClipRadius)))) nearOwner = true;
            }
            if (!nearOwner) discard;
          }
          vec2 textureOffset = vec2(uTime * ${TEXTURE_SCROLL_U.toFixed(3)}, uTime * ${TEXTURE_SCROLL_V.toFixed(3)});
          vec2 textureUv = fract(vUv + textureOffset);
          vec3 textureColor = texture2D(uWaterTexture, textureUv).rgb;
          float pattern = dot(textureColor, vec3(0.299, 0.587, 0.114));
          vec3 baseColor = mix(uShallowColor, uDeepColor, clamp(vDepth, 0.0, 1.0));
          vec3 surfaceColor = mix(baseColor * 0.72, baseColor * 1.22, pattern);
          float flowSheen = min(1.0, length(vFlow)) * 0.045
            * (sin((vUv.x + vUv.y) * 28.0 - uTime * 2.0) * 0.5 + 0.5);
          surfaceColor += flowSheen;
          float alpha = uOpacity * mix(0.075, 1.0, smoothstep(0.0, 1.0, vCoverage));
          // Transparent color rendering remains unchanged. During the
          // compositor's colorless depth replay, discard fragments whose
          // authored water alpha is below the shared visibility threshold so
          // broad merged planes cannot turn nearly invisible fringe into a
          // full-strength depth occluder.
          if (uHobunjiSurfaceOcclusionDepthOnly > 0.5
              && alpha < uHobunjiSurfaceOcclusionDepthAlphaThreshold) discard;
          gl_FragColor = vec4(surfaceColor, mix(alpha, 1.0, uHobunjiOpaqueSurface));
        }
      `,
      transparent: true,
      depthTest: true, // Floodwater physically behind raised grass MUST fail the opaque ground depth test.
      depthWrite: false, // Keep translucent water over objects that are genuinely below the surface.
      side: THREE.FrontSide,
    });

    if (options.textureUrl) {
      new THREE.TextureLoader().load(options.textureUrl, texture => {
        const uniforms = material.uniforms; // The node material's uniforms replace the plain ones above.
        texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
        texture.colorSpace = THREE.SRGBColorSpace;
        uniforms.uWaterTexture.value = texture;
        material.needsUpdate = true;
        fallbackTexture.dispose();
      }, undefined, error => {
        options.log?.(`[water-render] texture load failed (${options.textureUrl}): ${error?.message || error}`, 'warn');
      });
    }
    return material;
  }

  // WebGPURenderer runs only node materials: TSL version of the water shader in
  // createMaterial(), with the same uniforms object (held-object-render-order.js
  // writes the replay-clip and depth-only slots). Keep the two in step.
  // uHobunjiWaterReplayClipScopes stays a plain Float32Array that callers fill
  // in place; six vec4 uniforms copy it before each render.
  function createNodeMaterial(THREE, plain) {
    const {
      Fn, If, Discard, uniform, texture, attribute, uv, positionWorld, vec2, vec3, vec4, float,
      fract, dot, mix, clamp, min, length, sin, smoothstep, abs, max,
    } = THREE.TSL;
    const material = new THREE.NodeMaterial();
    Object.assign(material, {
      name: 'merged_textured_water_material', transparent: true, depthTest: true, depthWrite: false,
      side: THREE.FrontSide, fog: false, lights: false,
    });
    const u = material.uniforms = {
      uTime: uniform(plain.uTime.value),
      uWaterTexture: texture(plain.uWaterTexture.value),
      uDeepColor: uniform(plain.uDeepColor.value),
      uShallowColor: uniform(plain.uShallowColor.value),
      uOpacity: uniform(plain.uOpacity.value),
      uHobunjiOpaqueSurface: uniform(plain.uHobunjiOpaqueSurface.value),
      uHobunjiSurfaceOcclusionDepthOnly: uniform(0),
      uHobunjiSurfaceOcclusionDepthAlphaThreshold: uniform(plain.uHobunjiSurfaceOcclusionDepthAlphaThreshold.value),
      uHobunjiWaterReplayClipScopeCount: uniform(0),
      uHobunjiWaterReplayClipRadius: uniform(0),
      uHobunjiWaterReplayClipScopes: plain.uHobunjiWaterReplayClipScopes,
    };
    const packed = u.uHobunjiWaterReplayClipScopes.value;
    const scopePairs = Array.from({ length: 6 }, (_, i) => {
      const value = new THREE.Vector4();
      return uniform(value).onRenderUpdate(() => value.fromArray(packed, i * 4));
    });
    material.fragmentNode = Fn(() => {
      const worldXZ = positionWorld.xz;
      If(u.uHobunjiWaterReplayClipScopeCount.greaterThan(0.5), () => {
        const nearOwner = float(0).toVar();
        const near = (center, index) => float(index).lessThan(u.uHobunjiWaterReplayClipScopeCount)
          .and(max(abs(worldXZ.x.sub(center.x.add(0.5))), abs(worldXZ.y.sub(center.y.add(0.5)))).lessThanEqual(u.uHobunjiWaterReplayClipRadius));
        scopePairs.forEach((pair, i) => {
          If(near(pair.xy, i * 2).or(near(pair.zw, i * 2 + 1)), () => { nearOwner.assign(1); });
        });
        If(nearOwner.lessThan(0.5), () => { Discard(); });
      });
      const vUv = uv();
      const depth = attribute('aDepth', 'float');
      const coverage = attribute('aCoverage', 'float');
      const flow = attribute('aFlow', 'vec2');
      const textureUv = fract(vUv.add(vec2(u.uTime.mul(TEXTURE_SCROLL_U), u.uTime.mul(TEXTURE_SCROLL_V))));
      const pattern = dot(u.uWaterTexture.sample(textureUv).rgb, vec3(0.299, 0.587, 0.114));
      const baseColor = mix(u.uShallowColor, u.uDeepColor, clamp(depth, 0, 1));
      const flowSheen = min(1, length(flow)).mul(0.045)
        .mul(sin(vUv.x.add(vUv.y).mul(28).sub(u.uTime.mul(2))).mul(0.5).add(0.5));
      const surfaceColor = mix(baseColor.mul(0.72), baseColor.mul(1.22), pattern).add(flowSheen);
      const alpha = u.uOpacity.mul(mix(0.075, 1, smoothstep(0, 1, coverage))).toVar();
      // Colorless depth replay: faint fringe must not become a full-strength depth occluder.
      If(u.uHobunjiSurfaceOcclusionDepthOnly.greaterThan(0.5).and(alpha.lessThan(u.uHobunjiSurfaceOcclusionDepthAlphaThreshold)), () => { Discard(); });
      // Later passes (js/water-body-outline-overlay.js) add colour steps here, as the GLSL patches splice in after flowSheen.
      const color = (material.hobunjiSurfaceColorHooks || []).reduce((c, hook) => hook(c), surfaceColor);
      return vec4(color, mix(alpha, 1, u.uHobunjiOpaqueSurface));
    })();
    return material;
  }

  function createMesh(THREE, material, cells, options = {}) {
    const data = options.mapWidePlane
      ? buildMapWidePlaneSurfaceData(options)
      : options.inverted
        ? buildInvertedSurfaceData(cells, options)
        : buildSurfaceData(cells, options); // Used to construct one BufferGeometry for map-wide flood, inverted, or classic local water.
    if (!data.indices.length) return null;
    const geometry = new THREE.BufferGeometry(); // Used by the one water Mesh/draw call.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
    geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(data.depths, 1));
    geometry.setAttribute('aCoverage', new THREE.Float32BufferAttribute(data.coverages, 1));
    geometry.setAttribute('aFlow', new THREE.Float32BufferAttribute(data.flows, 2));
    const IndexArray = data.indices.length > 65535 ? Uint32Array : Uint16Array; // Used to keep small maps on the narrower index format.
    geometry.setIndex(new THREE.BufferAttribute(new IndexArray(data.indices), 1));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material); // Used as the single runtime water object for this area.
    mesh.name = options.name || 'merged_water_surface';
    mesh.receiveShadow = false;

    const statKey = options.statKey || mesh.name; // Used to expose this area's representation cost to mobile/in-game diagnostics.
    mesh.userData.mergedWaterStatKey = statKey;
    // The held/foot tint compositor must use actual wet tiles, not this merged
    // mesh's often enormous projected bounding sphere (a distant river can
    // cover the character on screen without touching the character's tiles).
    // Full-map floods use one rectangle instead of allocating a tile Set.
    const waterTileFootprint = options.mapWidePlane
      ? { bounds: [0, 0, Number(options.cols) || 0, Number(options.rows) || 0], tiles: null }
      : { bounds: [Infinity, Infinity, -Infinity, -Infinity], tiles: new Set() };
    if (!options.mapWidePlane) {
      for (const cell of cells || []) {
        if (!cell || cell.visible === false || !Number.isFinite(cell.col)
            || !Number.isFinite(cell.row) || !Number.isFinite(cell.surfaceY)) continue;
        const col = Math.floor(cell.col), row = Math.floor(cell.row); // Exact tile identity used by the player's water-tint replay.
        waterTileFootprint.tiles.add(col + ',' + row);
        waterTileFootprint.bounds[0] = Math.min(waterTileFootprint.bounds[0], col);
        waterTileFootprint.bounds[1] = Math.min(waterTileFootprint.bounds[1], row);
        waterTileFootprint.bounds[2] = Math.max(waterTileFootprint.bounds[2], col + 1);
        waterTileFootprint.bounds[3] = Math.max(waterTileFootprint.bounds[3], row + 1);
      }
    }
    if (options.mapWidePlane && options.rectangles?.length) {
      waterTileFootprint.bounds = [
        Math.min(...options.rectangles.map(rect => rect.col)), 0,
        Math.max(...options.rectangles.map(rect => rect.col + rect.width)), Number(options.rows) || 0,
      ];
    }
    waterTileFootprint.tileMaxY = data.tileMaxY;
    waterTileFootprint.tileSlopeY = data.tileSlopeY;
    if (data.baselineFootprint) waterTileFootprint.rectangles = data.baselineFootprint.map(r => ({ ...r }));
    const yOffset = Number.isFinite(options.yOffset) ? options.yOffset : 0.015; // Same vertical offset used by flat baseline vertices.
    if (data.baselineVisible) waterTileFootprint.baselineMaxY = data.baselineSurfaceY + yOffset;
    mesh.userData.hobunjiWaterTileFootprint = waterTileFootprint;
    stats[statKey] = {
      tiles: data.tileCount,
      vertices: data.positions.length / 3,
      triangles: data.indices.length / 3,
      drawCalls: 1,
      representation: data.representation,
      baselineVisible: !!data.baselineVisible,
      baselineDepth: Number.isFinite(data.baselineDepth) ? data.baselineDepth : null,
      baselineCoverage: Number.isFinite(data.baselineCoverage) ? data.baselineCoverage : null,
      baselineRectangles: data.baselineRectangles || 0,
      exceptionTiles: data.exceptionCount || 0,
      maskedCells: data.maskedCellCount || 0,
      inversionFallback: !!data.inversionFallback,
      textureTileSize: Number.isFinite(options.textureTileSize)
        ? options.textureTileSize
        : DEFAULT_TEXTURE_TILE_SIZE,
      textureScrollUvPerSecond: [TEXTURE_SCROLL_U, TEXTURE_SCROLL_V],
      depthAlphaThreshold: Number.isFinite(material?.uniforms?.uHobunjiSurfaceOcclusionDepthAlphaThreshold?.value)
        ? material.uniforms.uHobunjiSurfaceOcclusionDepthAlphaThreshold.value
        : DEFAULT_WATER_DEPTH_ALPHA_THRESHOLD,
    };
    const logCount = `${data.representation}/${data.baselineRectangles || 0}/${data.exceptionCount || 0}/${data.maskedCellCount || 0}`; // Used to suppress unchanged representation logs.
    if (lastLoggedCounts.get(statKey) !== logCount) {
      lastLoggedCounts.set(statKey, logCount);
      if (options.inverted) {
        options.log?.(`[water-render] ${statKey}: ${data.representation}; ${data.baselineRectangles || 0} baseline rectangle(s), ${data.maskedCellCount || 0} omitted cell(s), ${data.exceptionCount || 0} wet exception tile(s), ${data.positions.length / 3} vertices -> 1 draw call`, 'info');
      } else {
        options.log?.(`[water-render] ${statKey}: ${data.tileCount} tile(s) -> 1 merged draw call`, 'info');
      }
    }
    return mesh;
  }

  // This index is built only when fragment submersion first needs a water
  // mesh. Ordinary water builders and replay modes pay no indexing cost.
  const fragmentIndices = new WeakMap(); // Geometry -> explicit quad offsets and compressed baseline count.
  function visitFragmentTiles(mesh, minCol, minRow, width, height, visit) {
    const geometry = mesh.geometry;
    const footprint = mesh.userData.hobunjiWaterTileFootprint;
    const positions = geometry.getAttribute('position');
    const depth = geometry.getAttribute('aDepth');
    const coverage = geometry.getAttribute('aCoverage');
    const uniforms = mesh.material.uniforms;
    const opacity = uniforms.uOpacity.value;
    const shallow = uniforms.uShallowColor.value;
    const deep = uniforms.uDeepColor.value;
    let index = fragmentIndices.get(geometry);
    if (!index) {
      const baseCount = positions.count / 4 - footprint.tileMaxY.size;
      const quads = new Map();
      let vertex = baseCount * 4;
      for (const key of footprint.tileMaxY.keys()) {
        quads.set(key, vertex);
        vertex += 4;
      }
      fragmentIndices.set(geometry, index = { baseCount, quads });
    }
    const emit = (col, row, vertex) => {
      const amount = coverage.getX(vertex);
      const alpha = opacity * (0.075 + 0.925 * amount * amount * (3 - 2 * amount));
      const d = depth.getX(vertex);
      visit(col, row, positions.getY(vertex), positions.getY(vertex + 1),
        positions.getY(vertex + 2), positions.getY(vertex + 3), alpha,
        shallow.r + (deep.r - shallow.r) * d, shallow.g + (deep.g - shallow.g) * d,
        shallow.b + (deep.b - shallow.b) * d);
    };
    const maxCol = minCol + width, maxRow = minRow + height; // Exclusive atlas edges.
    for (let vertex = 0; vertex < index.baseCount * 4; vertex += 4) {
      const right = Math.min(maxCol, positions.getX(vertex + 3));
      const bottom = Math.min(maxRow, positions.getZ(vertex + 3));
      const left = Math.max(minCol, positions.getX(vertex));
      for (let row = Math.max(minRow, positions.getZ(vertex)); row < bottom; row++) {
        for (let col = left; col < right; col++) emit(col, row, vertex);
      }
    }
    if (index.quads.size === 0) return;
    for (let row = minRow; row < maxRow; row++) {
      for (let col = minCol; col < maxCol; col++) {
        const vertex = index.quads.get(cellKey(col, row));
        if (vertex !== undefined) emit(col, row, vertex);
      }
    }
  }

  function clearStats(statKey) {
    if (statKey) delete stats[statKey];
  }

  const api = {
    DEFAULT_JOIN_THRESHOLD,
    DEFAULT_TEXTURE_TILE_SIZE,
    DEFAULT_EXCEPTION_SURFACE_THRESHOLD,
    DEFAULT_EXCEPTION_DEPTH_THRESHOLD,
    DEFAULT_EXCEPTION_COVERAGE_THRESHOLD,
    TEXTURE_SCROLL_U,
    TEXTURE_SCROLL_V,
    WATER_DEPTH_ALPHA_THRESHOLD: DEFAULT_WATER_DEPTH_ALPHA_THRESHOLD,
    buildSurfaceData,
    buildMapWidePlaneSurfaceData,
    buildInvertedSurfaceData,
    collectBaselineRectangles,
    createMaterial,
    createMesh,
    clearStats,
    visitFragmentTiles,
    stats,
  };
  if (typeof window !== 'undefined') {
    window.MergedWaterRenderer = api;
    window.__waterRenderStats = stats;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
