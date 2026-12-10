(() => {
  'use strict';

  if (typeof window === 'undefined' || window.EnvironmentSurfaceMicroPlateau?.installed) return;

  // Resolved from this script's own URL (not the hosting page's) so the
  // texture still loads correctly when this module runs somewhere other
  // than the real game's docs/index.html — e.g. the Wilderness Generation
  // Lab, three directories deeper, which would otherwise 404 on a path
  // relative to its own page.
  const SNOW_TEXTURE_URL = (() => {
    try { return new URL('../assets/textures/canvas.png', document.currentScript.src).href; }
    catch (_) { return 'assets/textures/canvas.png'; }
  })();

  // v7 treats snow/slush as shallow micro-plateaus rooted on each
  // authored walkable surface. Where that surface ends, the raised cap
  // inclines back down INSIDE its own tile and meets the tile boundary at
  // the tile's own walkable elevation. A lower neighboring mesa tier is
  // never used as the bottom of this side, so environment surfaces cannot
  // leak down or bridge across real cliff faces. This still replaces
  // environment-surface-runtime.js's old triangle-scanning job-queue slush
  // system entirely, the same way v3 already replaced its snow job.
  const WESTERN_SLOPE_ID = 'map_western_slope';
  const PLATEAU_UNIT = 2.5;
  // How far the cap's top surface sits above the true tile height. Doubles
  // as the visual "sink" depth: the player and every creature are still
  // positioned at the real, unmodified ground height everywhere else in the
  // game (this module never touches collision/movement/pathing), so raising
  // this simply buries their feet/lower legs under the raised snow surface
  // by this same amount — a real person, and every animal, standing in deep
  // snow, rather than a thin coat of white paint on flat pavement.
  const SURFACE_DEPTH = 0.22;
  const SLUSH_DEPTH = SURFACE_DEPTH / 3; // Preserve the shallower Coldmuck cap.
  const SLUSH_MAX_DEPTH = SLUSH_DEPTH * 2; // Full sleet accumulation doubles the seasonal baseline.
  const SNOW_STEPS = 10; // Quantizes snow accumulation so height updates happen infrequently.
  const IDLE_POLL_INTERVAL_MS = 250; // Checks dormant surfaces at most four times per second.
  const EDGE_WIDTH = 0.22; // Horizontal run of a micro-plateau side; with 0.22 depth this is a clear ~45° incline.
  const EDGE_HEIGHT_EPS = 0.025; // Shared-edge height tolerance used to decide whether two covered tiles are one walkable surface.
  const CHUNK_TILES = 16; // Output mesh partitioning only (frustum culling), applied after the whole zone is stretch-mapped as one connected surface below — never affects texture continuity.
  const LAND_TYPES = new Set(['grass', 'path', 'tilled', 'raised', 'paddy', 'rock', 'shrub', 'cliff', 'ramp', 'weeds']);
  const WATER_TYPES = new Set(['water', 'river', 'stream', 'waterfall']);
  const LOGICAL_OFFSETS = Object.freeze({ raised: 0.5 });

  const MODE_PRESETS = Object.freeze({
    snow: Object.freeze({ color: 0xffffff, opacity: 1, transparent: false, textured: true, depthWrite: true }),
    slush: Object.freeze({ color: 0x817c70, opacity: 0.75, transparent: true, textured: true, depthWrite: false }),
  });

  let activeScene = null;
  let activeArea = null;
  let activeMode = 'none';
  let slushFragmentRevision = 0; // Invalidates the local shader atlas only on actual cap changes.
  let activeDepth = 0; // Actual snow/slush cap thickness in the latest built mesh; used by projections, camera and rebuild decisions.
  let root = null;
  const parkedSurfaces = new Map(); // Only fully resident wilderness maps retain their inactive seasonal cap; cleared with map disposal.
  let cameraSurfaceState = null; // Built tile vertex heights used only by the camera's terrain solver.
  let lastFrameAt = 0;
  let lastInactiveCheckAt = -Infinity; // Last dormant surface poll, allowing cheap in-between frames.
  let skippedInactiveTicks = 0; // Mobile diagnostics count scheduler frames that skip inactive work.
  let skippedDormantProjections = 0; // Counts render hooks avoiding unnecessary season and calendar checks with no surface.
  let slushUvMapRuns = 0; // Mobile profiling: connected UV solver executions for Coldmuck.
  let snowUvMapRuns = 0; // Mobile profiling: costly whole-zone harmonic UV solver executions.
  let snowDepthUpdates = 0; // Counts depth changes applied to the existing snow buffers.
  let lastDepthStartMs = null, lastDepthEndMs = null; // Real interval of latest depth work, for hitch correlation.
  let lastDepthArea = null; // Area at the last depth update, independent of subsequent transitions.
  let lastDepthVertices = 0, lastDepthFootprintCells = 0; // Actual work counts on the last depth step.
  let lastGrassStartMs = null, lastGrassEndMs = null, lastGrassArea = null, grassScans = 0; // Bounded timing of the existing periodic grass sweep.
  let lastBuildStartMs = null, lastBuildEndMs = null, lastBuildArea = null; // Surface construction interval.
  let lastSnowDepthUpdateMs = 0; // Mobile diagnostic for the last depth update.
  let textureState = 'not-requested';
  let snowTexture = null;
  let slushTexture = null; // Shared baked opaque color map for all Coldmuck chunks.
  let slushAlphaMask = null; // Shared linear-data opacity texture, sampled in absolute grid coordinates.
  let slushTextureState = 'not-requested'; // Pixel Probe: lazy bake success/failure.
  let surfaceSourceImage = null; // Retained only until the slush variant is baked.
  const SLUSH_ALPHA_RANGE = Object.freeze([MODE_PRESETS.slush.opacity, MODE_PRESETS.slush.opacity]); // Uniform physical opacity; derive from the single cap preset.
  const SLUSH_MUD_RGB = Object.freeze([0.10, 0.075, 0.05]); // Linear wet-mud color for cap and actor tint.
  const SLUSH_ICE_RGB = Object.freeze([0.55, 0.53, 0.50]); // Approximate authored ice grain for the actor atlas.
  const SLUSH_MASK_TILES = 48; // Repeat period in world-grid tiles; broad patches span several tiles.
  const SLUSH_MASK_SIZE = 128; // Small power-of-two texture, baked once on first Coldmuck use.
  const materials = {}; // mode -> THREE.Material, built lazily and reused.
  const snowMaterialConsumers = new Set(); // Background-only snow material clones waiting for the shared snow texture to finish loading.
  let builtTiles = 0;
  let compactTiles = 0; // Planar interior tiles using one quad rather than nine.
  let detailedTiles = 0; // Cliff/complex tiles retaining the rooted 4x4 surface.
  let triangleCount = 0; // Built GPU triangles reported in the mobile debug snapshot.
  let exposedEdges = 0;
  let chunkCount = 0;
  let buildCount = 0;
  let lastBuildMs = 0;
  let tileEditCount = 0; // Mobile QA: live coverage changes without a whole-zone UV solve.
  let lastTileEditChunks = 0; // Number of chunks touched by the latest local edit.
  let grassHiddenScene = null;
  let lastGrassHideCheckAt = 0;
  let lastReason = 'waiting for an active outdoor scene';

  const now = () => globalThis.performance?.now?.() ?? Date.now();

  function currentArea() {
    try { return String(window.GridTileAccessors?.getCurrentArea?.() || ''); }
    catch (_) { return ''; }
  }

  function currentScene() {
    try { return window.GridTileAccessors?.getActiveScene?.() || null; }
    catch (_) { return null; }
  }

  function currentGrid() {
    try { return window.GridTileAccessors?.getActiveGrid?.() || null; }
    catch (_) { return null; }
  }

  function currentMinCol(area) {
    try { return Number(window.GridTileAccessors?.getActiveMinCol?.(area) || 0); }
    catch (_) { return 0; }
  }

  function currentCols() {
    try { return Number(window.GridTileAccessors?.getActiveCols?.() || 0); }
    catch (_) { return 0; }
  }

  function currentRows() {
    try { return Number(window.GridTileAccessors?.getActiveRows?.() || 0); }
    catch (_) { return 0; }
  }

  function currentSeasonName() {
    try { return String(window.CalendarSystem?.currentSeason?.()?.name || ''); }
    catch (_) { return ''; }
  }

  // Every generated building/cavern map uses the map_i_ prefix; environment
  // snow/slush is an exterior surface and must never follow a parent zone's
  // name into one of those interiors (for example map_i_den_map_western_slope_*).
  function isInteriorArea(area) {
    return area.startsWith('map_i_');
  }

  function isWesternSlope(area) {
    return area === WESTERN_SLOPE_ID;
  }

  // Approximates the real game's own isOutdoorArea() (farm/town/any zone),
  // which isn't reachable from here — this module isn't part of the
  // RainPlanes dependency-injection chain that carries the real check.
  function isOutdoorArea(area) {
    return area === 'farm' || area === 'town' || (area.startsWith('map_') && !isInteriorArea(area));
  }

  function resolveMode(area = currentArea()) {
    if (isInteriorArea(area)) return 'none';
    if (isWesternSlope(area)) return 'snow';
    if (!isOutdoorArea(area)) return 'none';
    if (window.TothalBlizzard?.snowCoverageFor?.(area) > 0) return 'snow'; // The other three wilderness zones gain temporary snow, not Coldmuck slush.
    return currentSeasonName() === 'Coldmuck' ? 'slush' : 'none';
  }

  function depthForMode(mode, area = currentArea()) {
    if (mode === 'slush') {
      const fraction = Math.max(0, Math.min(1, Number(window.WeatherFX?.getSlushAccumulation?.()) || 0));
      return SLUSH_DEPTH + (SLUSH_MAX_DEPTH - SLUSH_DEPTH) * Math.round(fraction * SNOW_STEPS) / SNOW_STEPS;
    }
    if (mode !== 'snow') return 0;
    const snow = window.TothalBlizzard?.snowCoverageFor?.(area) || 0; // Shared clock-driven accumulation and morning melt.
    const step = Math.round(snow * SNOW_STEPS) / SNOW_STEPS; // Reuse the same low-frequency whole-zone mesh builder.
    return isWesternSlope(area) ? SURFACE_DEPTH * (1 + 0.5 * step) : SURFACE_DEPTH * Math.max(0.1, step);
  }

  // Contact audio uses the very same quantized depth as the rendered cap.
  function slushDepthFraction() {
    return depthForMode('slush') / SLUSH_MAX_DEPTH;
  }

  function tileCovered(tile) {
    if (!tile || tile.localeElevation?.excludeSnowSlush) return false; // Sacred/excluded footprints stay bare, including camera and projection sampling.
    const type = String(tile.type || 'grass').toLowerCase();
    return LAND_TYPES.has(type) && !WATER_TYPES.has(type);
  }

  // Audio and other contact consumers reuse the actual weather coverage policy at contact time.
  function surfaceModeForTile(area, tile) {
    if (!tileCovered(tile)) return 'none';
    return resolveMode(String(area || ''));
  }

  function logicalSurfaceY(tile) {
    const type = String(tile?.type || 'grass').toLowerCase();
    if (type === 'ramp') return (Number(tile?.rampElevation) || 0) * PLATEAU_UNIT;
    return (Number(tile?.elevTier) || 0) * PLATEAU_UNIT + Number(LOGICAL_OFFSETS[type] || 0);
  }

  function whiteShadeCanvas(image) {
    try {
      const width = image?.naturalWidth || image?.width;
      const height = image?.naturalHeight || image?.height;
      if (!width || !height) return null;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(image, 0, 0, width, height);
      const imageData = context.getImageData(0, 0, width, height);
      const data = imageData.data;
      for (let i = 0; i < data.length; i += 4) {
        if (!data[i + 3]) continue;
        const luminance = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
        const value = Math.round(255 * Math.max(0.7, Math.min(1, 0.78 + luminance * 0.25)));
        data[i] = value;
        data[i + 1] = value;
        data[i + 2] = value;
      }
      context.putImageData(imageData, 0, 0);
      return canvas;
    } catch (_) { return null; }
  }

  // Derive dirty, granular snow from the same canvas source as Western snow.
  // Keep the original grain in RGB only; coverage comes from a separate world-grid mask.
  function bakeSlushCanvas(image) {
    const width = image?.naturalWidth || image?.width;
    const height = image?.naturalHeight || image?.height;
    if (!width || !height) return null;
    const canvas = document.createElement('canvas'); // One reusable texture for the whole season.
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height);
    const data = pixels.data; // RGBA source, then baked slush colors and alpha.
    const luminance = i => (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722);
    let low = 255, high = 0; // Normalize the existing cloth grain, even for low-contrast art.
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const value = luminance(i);
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    const range = Math.max(12, high - low); // Avoid amplifying tiny source variations into harsh noise.
    const center = (low + high) * 0.5;
    for (let i = 0; i < data.length; i += 4) {
      const coverage = data[i + 3] / 255; // Transparent source areas become watery rather than holes.
      const grain = Math.max(0, Math.min(1, 0.5 + (luminance(i) - center) / range));
      const ice = coverage * grain; // Keep the authored color grain independent of macro opacity.
      data[i] = Math.round(88 + 120 * ice);
      data[i + 1] = Math.round(82 + 124 * ice);
      data[i + 2] = Math.round(72 + 133 * ice);
      data[i + 3] = 255; // Do not multiply the independent macro mask by fine-grained alpha.
    }
    context.putImageData(pixels, 0, 0);
    return canvas;
  }

  // Periodic smooth value noise, evaluated ONLY during the lazy texture bake.
  // Wrap lattice indices so bilinear filtering across the repeat seam stays continuous.
  function slushMaskNoise(u, v, cells, seed) {
    const x = u * cells, y = v * cells; // Lattice coordinates for this octave.
    const ix = Math.floor(x), iy = Math.floor(y); // Lower lattice corner.
    const smooth = t => t * t * (3 - 2 * t);
    const tx = smooth(x - ix), ty = smooth(y - iy); // Smooth interpolation weights.
    const hash = (a, b) => {
      const key = Math.imul((a % cells + cells) % cells + seed, 374761393)
        ^ Math.imul((b % cells + cells) % cells + seed, 668265263); // Wrapped deterministic lattice seed.
      const mixed = Math.imul(key ^ (key >>> 13), 1274126177); // Stable unsigned noise.
      return ((mixed ^ (mixed >>> 16)) >>> 0) / 4294967295;
    };
    const top = hash(ix, iy) * (1 - tx) + hash(ix + 1, iy) * tx;
    const bottom = hash(ix, iy + 1) * (1 - tx) + hash(ix + 1, iy + 1) * tx;
    return top * (1 - ty) + bottom * ty;
  }

  function bakeSlushAlphaMask(THREE) {
    const size = SLUSH_MASK_SIZE; // RGBA data texture keeps WebGL1/2 channel handling consistent.
    const pixels = new Uint8Array(size * size * 4);
    const value = Math.round(255 * SLUSH_ALPHA_RANGE[0]); // Same alpha for every texel, independent of ice.
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size; // Texel centers for seamless repeat.
      const noise = 0.75 * slushMaskNoise(u, v, 4, 17) + 0.25 * slushMaskNoise(u, v, 8, 31);
      const ice = Math.max(0, Math.min(1, (noise - 0.60) * 1.8 + 0.5)); // Broad soft mud-to-ice color patches.
      const i = (y * size + x) * 4; // Three.js reads the green channel of alphaMap.
      pixels[i] = Math.round(255 * ice); // Red stores mud-to-ice composition; green is uniform alpha.
      pixels[i + 1] = pixels[i + 2] = value;
      pixels[i + 3] = 255;
    }
    const texture = new THREE.DataTexture(pixels, size, size, THREE.RGBAFormat);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
  }

  function compileSlushMask(shader) {
    const opaque = this.userData?.hobunjiOpaqueSlush === true;
    // Preserve connected grain UVs; one world-grid lookup supplies composition and coverage.
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSlushMaskUv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSlushMaskUv = position.xz / ' + SLUSH_MASK_TILES.toFixed(1) + ';');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vSlushMaskUv;')
      .replace('#include <alphamap_fragment>', [
        '#ifdef USE_ALPHAMAP',
        ' vec4 slushMacro = texture2D(alphaMap, vSlushMaskUv);',
        ' diffuseColor.rgb = mix(vec3(' + SLUSH_MUD_RGB.join(',') + '), diffuseColor.rgb, slushMacro.r);',
        opaque ? '' : ' diffuseColor.a *= slushMacro.g;',
        '#endif'
      ].join('\n'));
  }

  function applySlushTexture(target) {
    if (!target || !slushTexture || !slushAlphaMask) return;
    target.map = slushTexture;
    target.alphaMap = slushAlphaMask;
    target.onBeforeCompile = compileSlushMask;
    target.customProgramCacheKey = function () { return 'slush-world-mask-v3:' + (this.userData?.hobunjiOpaqueSlush === true ? 'opaque' : 'masked'); };
    window.HobunjiNodePorts?.extend(target, 'setupDiffuseColor', 'slush-composition:' + SLUSH_MASK_TILES, function slushMaskNode(builder, base) {
      const ports = window.HobunjiNodePorts, { materialReference, positionGeometry, diffuseColor, vec3, mix } = window.THREE.TSL;
      const mask = ports.textureFromDrawn(({ material }) => material.alphaMap);
      const macro = mask.sample(positionGeometry.xz.div(SLUSH_MASK_TILES)).toVar(); // Share color and opacity sample.
      const opacity = materialReference('opacity', 'float');
      this.opacityNode = this.userData?.hobunjiOpaqueSlush === true ? opacity : opacity.mul(macro.g);
      const result = base();
      diffuseColor.rgb.assign(mix(vec3(...SLUSH_MUD_RGB), diffuseColor.rgb, macro.r));
      return result;
    });
    target.color.setHex(0xffffff); // Baked RGB is already tinted; don't multiply the fallback color.
    target.opacity = 1; // The separate alpha mask alone controls physical blending.
    target.needsUpdate = true;
  }

  function ensureSlushTexture() {
    if (slushTextureState === 'not-requested') slushTextureState = 'waiting';
    if (slushTextureState !== 'waiting' || !surfaceSourceImage) return;
    try {
      const canvas = bakeSlushCanvas(surfaceSourceImage);
      if (!canvas) throw new Error('missing source image dimensions');
      slushAlphaMask = bakeSlushAlphaMask(window.THREE);
      slushTexture = new window.THREE.CanvasTexture(canvas);
      slushTexture.wrapS = slushTexture.wrapT = window.THREE.RepeatWrapping;
      slushTexture.minFilter = slushTexture.magFilter = window.THREE.LinearFilter;
      slushTexture.generateMipmaps = false;
      slushTexture.needsUpdate = true;
      slushTextureState = 'baked-world-mask';
      applySlushTexture(materials.slush);
    } catch (error) {
      slushAlphaMask?.dispose?.();
      slushTexture?.dispose?.();
      slushAlphaMask = slushTexture = null;
      slushTextureState = `bake-failed:${String(error?.message || error)}`; // Keep the 75% muddy fallback.
    } finally {
      surfaceSourceImage = null;
    }
  }

  function ensureTexture() {
    const THREE = window.THREE;
    if (!THREE || textureState !== 'not-requested') return;
    textureState = 'loading';
    new THREE.TextureLoader().load(SNOW_TEXTURE_URL, texture => {
      surfaceSourceImage = texture.image || null; // Preserve untinted art for the lazy slush bake.
      if (slushTextureState === 'waiting') ensureSlushTexture();
      let finalTexture = texture;
      try {
        if (typeof window.getShadeFillCanvas === 'function' && texture.image) {
          const tinted = window.getShadeFillCanvas(texture.image, 'environment-snow-micro-plateau-v7|canvas.png|white', {
            mode: 'shadeFill', rgb: [255, 255, 255], options: window.getPortraitTintingConfig?.() || {},
          });
          if (tinted) finalTexture = new THREE.CanvasTexture(tinted);
        } else if (texture.image) {
          const tinted = whiteShadeCanvas(texture.image);
          if (tinted) finalTexture = new THREE.CanvasTexture(tinted);
        }
      } catch (_) {}
      finalTexture.wrapS = finalTexture.wrapT = THREE.RepeatWrapping;
      finalTexture.minFilter = THREE.LinearFilter;
      finalTexture.magFilter = THREE.LinearFilter;
      finalTexture.generateMipmaps = false;
      finalTexture.needsUpdate = true;
      snowTexture = finalTexture;
      textureState = finalTexture === texture ? 'raw-canvas-png' : 'shade-filled-white-canvas-png';
      if (materials.snow) {
        materials.snow.map = snowTexture;
        materials.snow.needsUpdate = true;
      }
      for (const consumer of snowMaterialConsumers) {
        consumer.map = snowTexture;
        consumer.needsUpdate = true;
      }
      snowMaterialConsumers.clear();
    }, undefined, error => {
      textureState = `load-failed:${String(error?.message || 'unknown')}`;
      if (slushTextureState === 'waiting') slushTextureState = textureState;
    });
  }

  function material(mode) {
    const THREE = window.THREE;
    if (materials[mode] || !THREE) return materials[mode];
    const preset = MODE_PRESETS[mode];
    if (!preset) return null;
    if (mode === 'slush') {
      ensureSlushTexture();
      if (textureState.startsWith('load-failed:')) slushTextureState = textureState;
    }
    if (preset.textured) ensureTexture();
    materials[mode] = new THREE.MeshBasicMaterial({
      color: preset.color,
      map: mode === 'snow' ? snowTexture : null, // Slush binds its own color and opacity textures below.
      side: THREE.DoubleSide,
      transparent: preset.transparent,
      opacity: preset.opacity,
      depthTest: true,
      depthWrite: preset.depthWrite,
      fog: true,
    });
    if (mode === 'slush') applySlushTexture(materials[mode]);
    materials[mode].userData.environmentSurfaceMicroPlateauMaterial = mode;
    return materials[mode];
  }

  // Wet-ground presentation belongs to the existing cap's exact tile coverage,
  // not seasonal vegetation or the actor tint. One byte per channel per tile,
  // updated on cap builds/edits only; no additional geometry or render passes.
  const TERRAIN_WET_DARKEN = 0.35, TERRAIN_WET_DESAT = 0.40;
  const terrainWetMaterials = new WeakSet(); // Shader enrollment follows the terrain material lifetime.
  const terrainWetActive = {value:0}, terrainWetMap = {value:null};
  const terrainWetOrigin = {value:null}, terrainWetSize = {value:null};
  let terrainWetState = null, terrainWetNodes = null;
  let terrainWetPatched = 0, terrainWetUploads = 0; // Mobile diagnostics; counts material enrollments and coverage changes.
  const terrainWetRendererUploads = new WeakMap(); // Explicit WebGPU upload only when texture identity/version changes.

  function refreshTerrainWetCoverage(state) {
    const THREE=window.THREE;
    if (!window.RenderHooks || !THREE?.DataTexture || !THREE?.Vector2 || state.width<=0 || state.rows<=0) return;
    let texture=terrainWetMap.value;
    if(!texture || texture.image.width!==state.width || texture.image.height!==state.rows){
      const old=texture;
      texture=new THREE.DataTexture(new Uint8Array(state.width*state.rows*4),state.width,state.rows,THREE.RGBAFormat);
      texture.minFilter=texture.magFilter=THREE.NearestFilter;
      texture.generateMipmaps=false;
      texture.flipY=false;
      terrainWetMap.value=texture;
      if(terrainWetNodes)terrainWetNodes.map.value=texture;
      old?.dispose?.();
    }
    if(!terrainWetOrigin.value){
      terrainWetOrigin.value=new THREE.Vector2();
      terrainWetSize.value=new THREE.Vector2();
    }
    terrainWetOrigin.value.set(state.minCol,0);
    terrainWetSize.value.set(state.width,state.rows);
    const pixels=texture.image.data;
    pixels.fill(0);
    for(let key=0;key<state.cameraHeights.length;key++)pixels[key*4]=state.cameraHeights[key]?255:0;
    texture.needsUpdate=true;
    terrainWetState=state;
    terrainWetUploads++;
  }

  function refreshTerrainWetTile(state,key) {
    if(terrainWetState!==state)return;
    const texture=terrainWetMap.value;
    const value=state.cameraHeights[key]?255:0;
    if(texture.image.data[key*4]===value)return; // Depth-only edits do not upload coverage.
    texture.image.data[key*4]=value;
    texture.needsUpdate=true;
    terrainWetUploads++;
  }

  function setTerrainWetActive(value) {
    terrainWetActive.value=value;
    if(terrainWetNodes)terrainWetNodes.active.value=value;
  }

  function terrainWetApplies(ctx) {
    return !!(terrainWetState && terrainWetState===cameraSurfaceState &&
      activeMode==='slush' && ctx.scene===activeScene && root?.parent===ctx.scene &&
      root.visible!==false && !ctx.scene.overrideMaterial &&
      window.HeldObjectRenderOrder?.getReplayMode?.()!=='opaque');
  }

  function beginTerrainWetDraw(ctx) {
    const previous=terrainWetActive.value;
    const on=terrainWetApplies(ctx);
    if(on && ctx.renderer?.isWebGPURenderer && ctx.renderer.hasInitialized?.()){
      const texture=terrainWetMap.value;
      const cached=terrainWetRendererUploads.get(ctx.renderer);
      if(!cached || cached.texture!==texture || cached.version!==texture.version){
        ctx.renderer.initTexture(texture);
        terrainWetRendererUploads.set(ctx.renderer,{texture,version:texture.version});
      }
    }
    setTerrainWetActive(on?1:0);
    return previous;
  }

  function terrainWetLightingNode(builder,base) {
    const {uniform,renderGroup,texture,positionWorld,floor,vec3,dot,mix,If}=window.THREE.TSL;
    if(!terrainWetNodes){
      terrainWetNodes={
        active:uniform(terrainWetActive.value).setGroup(renderGroup),
        origin:uniform(terrainWetOrigin.value).setGroup(renderGroup),
        size:uniform(terrainWetSize.value).setGroup(renderGroup),
        map:texture(terrainWetMap.value).setGroup(renderGroup)
      };
    }
    const n=terrainWetNodes,rgb=base().toVar(); // Includes Lambert lighting/emissive, before fog.
    const tile=floor(positionWorld.xz).sub(n.origin);
    If(n.active.greaterThan(.5).and(tile.x.greaterThanEqual(0)).and(tile.y.greaterThanEqual(0))
      .and(tile.x.lessThan(n.size.x)).and(tile.y.lessThan(n.size.y)),()=>{
      If(n.map.sample(tile.add(.5).div(n.size)).r.greaterThan(.5),()=>{
        const gray=dot(rgb,vec3(.2126,.7152,.0722));
        rgb.assign(mix(rgb,vec3(gray),TERRAIN_WET_DESAT).mul(1-TERRAIN_WET_DARKEN));
      });
    });
    return rgb;
  }

  function patchTerrainWetMaterial(material) {
    if(!terrainWetMap.value || !material || terrainWetMaterials.has(material) ||
      (!material.isMeshBasicMaterial && !material.isMeshLambertMaterial) ||
      material.transparent===true || material.depthWrite===false ||
      material.userData?.environmentSurfaceMicroPlateauMaterial)return false;
    const previous=material.onBeforeCompile, previousKey=material.customProgramCacheKey;
    const originalKey=previousKey?.call(material)||'';
    material.onBeforeCompile=function(shader,renderer){
      previous?.call(this,shader,renderer);
      shader.uniforms.hobunjiTerrainWetActive=terrainWetActive;
      shader.uniforms.hobunjiTerrainWetMap=terrainWetMap;
      shader.uniforms.hobunjiTerrainWetOrigin=terrainWetOrigin;
      shader.uniforms.hobunjiTerrainWetSize=terrainWetSize;
      shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\nvarying vec2 hobunjiTerrainWetXZ;')
        .replace('#include <project_vertex>',[
          'vec4 hobunjiTerrainWetPosition=vec4(transformed,1.0);',
          '#ifdef USE_INSTANCING',
          'hobunjiTerrainWetPosition=instanceMatrix*hobunjiTerrainWetPosition;',
          '#endif',
          'hobunjiTerrainWetXZ=(modelMatrix*hobunjiTerrainWetPosition).xz;',
          '#include <project_vertex>'
        ].join('\n'));
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>',[
        '#include <common>','varying vec2 hobunjiTerrainWetXZ;',
        'uniform float hobunjiTerrainWetActive;',
        'uniform sampler2D hobunjiTerrainWetMap;',
        'uniform vec2 hobunjiTerrainWetOrigin, hobunjiTerrainWetSize;'
      ].join('\n')).replace('#include <tonemapping_fragment>',[
        'if(hobunjiTerrainWetActive>0.5){',
        ' vec2 tile=floor(hobunjiTerrainWetXZ)-hobunjiTerrainWetOrigin;',
        ' if(all(greaterThanEqual(tile,vec2(0.0))) && all(lessThan(tile,hobunjiTerrainWetSize))){',
        '  if(texture2D(hobunjiTerrainWetMap,(tile+0.5)/hobunjiTerrainWetSize).r>0.5){',
        '   float gray=dot(gl_FragColor.rgb,vec3(0.2126,0.7152,0.0722));',
        '   gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(gray),'+TERRAIN_WET_DESAT+')*'+(1-TERRAIN_WET_DARKEN)+';',
        '  }',' }','}',
        '#include <tonemapping_fragment>'
      ].join('\n'));
    };
    material.customProgramCacheKey=function(){return originalKey+'|'+(previousKey?.call(this)||'')+'|slush-ground-wet-v1';};
    window.HobunjiNodePorts?.extend(material,'setupLighting','slush-ground-wet-v1',terrainWetLightingNode);
    material.needsUpdate=true;
    terrainWetMaterials.add(material);
    terrainWetPatched++;
    return true;
  }

  function enrollWetTerrain(node) {
    const data=node?.userData;
    const layer=window.HobunjiRenderLayers?.MATERIAL_SEAM_ID??3;
    if(!node?.isMesh || !(data?.hobunjiFarmTile || data?.hobunjiFarmTileBatch ||
      data?.terrainRenderChunk || (node.layers?.mask&(1<<layer))))return;
    // The slush cap and transparent props never become ground materials.
    if(data?.environmentSurfaceRuntime || data?.isBillboard || data?.hobunjiHeldObjectPlane)return;
    if(Array.isArray(node.material)){for(const material of node.material)patchTerrainWetMaterial(material);}
    else patchTerrainWetMaterial(node.material);
  }

  function disposeRoot() {
    cameraSurfaceState = null;
    terrainWetState = null;
    slushFragmentRevision++;
    if (!root) return;
    root.parent?.remove(root);
    root.traverse?.(node => node.geometry?.dispose?.());
    root = null;
  }

  // Snow/slush caps every walkable land tile, so the decorative grass-blade
  // billboards underneath (js/zone-grass-billboards.js's per-chunk groups)
  // would otherwise poke straight up through it. Hides/restores those
  // groups whole rather than per-tile — cheap, and neither environment
  // mixes with farmland in a way that would make a partial cover look wrong.
  function setGrassHidden(scene, hidden) {
    if (!scene?.traverse) return;
    const started = now(); // Diagnostic only when this existing rare traversal executes.
    scene.traverse(node => {
      const data = node?.userData;
      if(hidden && activeMode==='slush' && terrainWetState)enrollWetTerrain(node); // Reuse existing low-frequency surface sweep.
      if (!data?.isWildernessGrassChunkGroup && !data?.isRichFoliageBillboard) return;
      if (hidden) {
        if (data.environmentSurfaceMicroPlateauPrevVisible === undefined) data.environmentSurfaceMicroPlateauPrevVisible = node.visible;
        if (node.visible !== false) node.visible = false;
      } else if (data.environmentSurfaceMicroPlateauPrevVisible !== undefined) {
        node.visible = data.environmentSurfaceMicroPlateauPrevVisible;
        delete data.environmentSurfaceMicroPlateauPrevVisible;
      }
    });
    grassScans++;
    lastGrassStartMs = started; lastGrassEndMs = now(); lastGrassArea = activeArea;
  }

  function rampCornerY(grid, ci, cj, fallback) {
    let sum = 0, count = 0;
    for (const [dc, dr] of [[0,0],[-1,0],[0,-1],[-1,-1]]) {
      const tile = grid?.[cj + dr]?.[ci + dc];
      if (String(tile?.type || '').toLowerCase() !== 'ramp') continue;
      sum += (Number(tile.rampElevation) || 0) * PLATEAU_UNIT;
      count++;
    }
    return count ? sum / count : fallback;
  }

  // Every tile's base corners come straight from its authored walkable
  // height. The micro-plateau is then raised SURFACE_DEPTH above those
  // corners; cliff-side shaping never changes or borrows the base height.
  function tileSurfaceCorners(state, col, row) {
    if (col < state.minCol || row < 0 || col >= state.cols || row >= state.rows) return null;
    const cacheKey = row * state.width + col - state.minCol;
    if (state.surfaceCache[cacheKey] !== undefined) return state.surfaceCache[cacheKey];
    const tile = state.grid?.[row]?.[col];
    if (!tileCovered(tile)) {
      state.surfaceCache[cacheKey] = null;
      return null;
    }
    const type = String(tile?.type || 'grass').toLowerCase();
    let corners;
    if (type !== 'ramp') {
      const surface = logicalSurfaceY(tile);
      corners = [surface, surface, surface, surface];
    } else {
      const fallback = logicalSurfaceY(tile);
      corners = [
        rampCornerY(state.grid, col, row, fallback),
        rampCornerY(state.grid, col + 1, row, fallback),
        rampCornerY(state.grid, col, row + 1, fallback),
        rampCornerY(state.grid, col + 1, row + 1, fallback),
      ];
    }
    state.surfaceCache[cacheKey] = corners;
    return corners;
  }

  function edgeCorners(corners, side) {
    if (side === 'N') return [corners[0], corners[1]];
    if (side === 'E') return [corners[1], corners[3]];
    if (side === 'S') return [corners[3], corners[2]];
    return [corners[2], corners[0]];
  }

  function neighborEdgeCorners(corners, side) {
    if (side === 'N') return [corners[2], corners[3]];
    if (side === 'E') return [corners[0], corners[2]];
    if (side === 'S') return [corners[1], corners[0]];
    return [corners[3], corners[1]];
  }

  function walkableEdgeContinuous(state, col, row, side, dc, dr, baseCorners) {
    const neighbor = tileSurfaceCorners(state, col + dc, row + dr);
    if (!neighbor) return false;
    const ours = edgeCorners(baseCorners, side);
    const theirs = neighborEdgeCorners(neighbor, side);
    return Math.abs(ours[0] - theirs[0]) <= EDGE_HEIGHT_EPS && Math.abs(ours[1] - theirs[1]) <= EDGE_HEIGHT_EPS;
  }

  function addMicroPlateauTile(pos, idx, col, row, baseCorners, exposed, depthScale, lifted, cameraMasks, tileIndex, localeElevation) {
    const inset = Math.min(0.49, Math.max(0.001, EDGE_WIDTH));
    const follows = localeElevation?.weatherFollowsTerrain && localeElevation.height > 0;
    const axis = [0, inset, 1 - inset, 1];
    if (follows) axis.splice(2, 0, 0.5); // Only contour tiles pay for extra summit samples.
    const baseAt = (u, v) => {
      const [y00, y10, y01, y11] = baseCorners;
      const north = y00 * (1 - u) + y10 * u;
      const south = y01 * (1 - u) + y11 * u;
      const lift = follows ? (window.TerrainPreview?.sampleLocaleElevationTile(localeElevation, col+u, row+v) || 0) : 0;
      return north * (1 - v) + south * v + lift;
    };
    const heights = new Float32Array(axis.length * axis.length); // Camera samples mirror the actual contour resolution.
    const flatInterior = !follows && !exposed.N && !exposed.E && !exposed.S && !exposed.W
      && Math.abs(baseCorners[0] + baseCorners[3] - baseCorners[1] - baseCorners[2]) < 0.00001; // A planar tile with no exposed incline.
    const base = pos.length / 3;
    if (flatInterior) {
      const depth = SURFACE_DEPTH * depthScale; // Same raised height with no redundant interior triangles.
      pos.push(col, baseCorners[0] + depth, row,
        col + 1, baseCorners[1] + depth, row,
        col, baseCorners[2] + depth, row + 1,
        col + 1, baseCorners[3] + depth, row + 1);
      idx.push(base, base + 2, base + 3, base, base + 3, base + 1);
      if (lifted) {
        lifted.push(1, 1, 1, 1);
        cameraMasks[tileIndex] = 0xffff;
      }
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        heights[j * 4 + i] = baseAt(axis[i], axis[j]) + depth; // Camera collision remains identical across detail levels.
      }
      compactTiles++;
      triangleCount += 2;
      return heights;
    }

    // Retain the exact rooted 4x4 mesh for cliff edges, holes and non-planar ramps.
    const depth = SURFACE_DEPTH * depthScale; // Only the outer vertices on exposed edges stay at ground height.
    let mask = 0; // One bit per raised vertex in the camera's 4×4 tile.
    for (let j = 0; j < axis.length; j++) {
      const v = axis[j];
      for (let i = 0; i < axis.length; i++) {
        const u = axis[i];
        const rooted = (j === 0 && exposed.N) || (i === axis.length - 1 && exposed.E)
          || (j === axis.length - 1 && exposed.S) || (i === 0 && exposed.W);
        const y = baseAt(u, v) + (rooted ? 0 : depth); // Mesh and camera use the same vertex elevation.
        pos.push(col + u, y, row + v);
        heights[j * axis.length + i] = y;
        if (lifted) {
          lifted.push(rooted ? 0 : 1);
          if (!rooted) mask |= 1 << (j * axis.length + i);
        }
      }
    }
    if (cameraMasks) cameraMasks[tileIndex] = mask;
    const width = axis.length;
    for (let j = 0; j < width - 1; j++) for (let i = 0; i < width - 1; i++) {
      const v00 = base + j * width + i;
      const v10 = v00 + 1;
      const v01 = v00 + width;
      const v11 = v01 + 1;
      idx.push(v00, v01, v11, v00, v11, v10);
    }
    detailedTiles++;
    triangleCount += 2 * (width - 1) * (width - 1);
    return heights;
  }

  // Planar UV fallback for both materials if the connected mapper is unavailable.
  function planarFallbackUv(geometry) {
    const THREE = window.THREE;
    const position = geometry.getAttribute('position');
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const dx = Math.max(1e-5, box.max.x - box.min.x);
    const dz = Math.max(1e-5, box.max.z - box.min.z);
    const uv = new Float32Array(position.count * 2);
    for (let i = 0; i < position.count; i++) {
      uv[i * 2] = (position.getX(i) - box.min.x) / dx;
      uv[i * 2 + 1] = (position.getZ(i) - box.min.z) / dz;
    }
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return geometry;
  }

  // Wraps every generated chunk through the same connected-surface UV
  // unwrapper the real plateau mesa's cliff faces use (window.
  // HobunjiSurfaceStretchUV, patched onto buildPlateauMesa in
  // surface-stretch-uv-furniture.js) instead of tiling one texture square
  // per tile — the whole cap-and-lip island stretches across one texture
  // domain, with the interior relaxed and the outer boundary mapped along
  // the texture's perimeter, exactly like the farm's cliff texturing.
  function stretchMapSurfaceUv(geometry, label) {
    const mapper = window.HobunjiSurfaceStretchUV;
    if (typeof mapper?.mapGeometry === 'function') {
      try {
        const mapped = mapper.mapGeometry(geometry, {
          label: `environment-${label}-micro-plateau:zone`,
          angleToleranceDeg: 89, // Keep the flat cap and rooted micro-inclines in one connected stretch-to-fit UV mass.
        });
        if (mapped?.getAttribute?.('uv')) return mapped;
      } catch (_) {}
    }
    return planarFallbackUv(geometry);
  }

  // Appends one chunk's cap+lip triangles into the shared whole-zone pos/idx
  // buffers (not its own geometry) so the stretch mapper below sees every
  // chunk as part of one connected surface — a real, contiguous plateau
  // must get one continuous texture domain, not one per render-chunk.
  function appendChunkGeometry(state, chunk, pos, idx, lifted) {
    const rowEnd = Math.min(state.rows, chunk.row + CHUNK_TILES);
    const colEnd = Math.min(state.cols, chunk.col + CHUNK_TILES);
    const sides = [['N',0,-1], ['E',1,0], ['S',0,1], ['W',-1,0]];

    for (let row = chunk.row; row < rowEnd; row++) {
      for (let col = chunk.col; col < colEnd; col++) {
        const tileIndex = row * state.width + col - state.minCol; // Shared by camera heights and their depth mask.
        const baseCorners = tileSurfaceCorners(state, col, row);
        if (!baseCorners) {
          state.cameraHeights[tileIndex] = null;
          if (state.cameraMasks) state.cameraMasks[tileIndex] = 0;
          continue;
        }
        const exposed = { N:false, E:false, S:false, W:false }; // Marks only breaks in the authored walkable surface, never render-height gaps.
        for (const [side, dc, dr] of sides) {
          if (walkableEdgeContinuous(state, col, row, side, dc, dr, baseCorners)) continue;
          exposed[side] = true;
          exposedEdges++;
        }
        state.cameraHeights[tileIndex] = addMicroPlateauTile(pos, idx, col, row, baseCorners, exposed,
          state.depthScale, lifted, state.cameraMasks, tileIndex, state.grid[row][col].localeElevation);
        builtTiles++;
      }
    }
  }

  // Slices one chunk's already-mapped triangles (by triangle range,
  // matching the order they were appended in) out of the combined,
  // non-indexed whole-zone geometry into its own small render mesh — pure
  // culling/draw-call partitioning, applied AFTER UV mapping so it never
  // affects texture continuity (the same order real terrain uses: split
  // into GPU-friendly spatial chunks only once the source UVs are final).
  // Each tile's vertices belong to exactly two affine height families: rooted (h)
  // and raised (h + delta). Their four extrema are sufficient at every depth,
  // including contour summit tiles and edges where the winning family changes.
  function makeSlushTileFootprint(state, chunk) {
    const right = Math.min(state.cols, chunk.col + CHUNK_TILES);
    const bottom = Math.min(state.rows, chunk.row + CHUNK_TILES);
    const width = right - chunk.col;
    const slushTileHeights = new Float32Array(width * (bottom - chunk.row));
    slushTileHeights.fill(NaN); // Dry tile sentinel remains distinct from unknown wet height.
    const slushTileMinHeights = slushTileHeights.slice();
    const depthExtrema = new Float32Array(slushTileHeights.length * 4); // Immutable per-cell [root max,min,raised max,min].
    depthExtrema.fill(NaN); // Dry or invalid sample. Covered cells remain distinguishable by their public top.
    let covered = 0;
    for (let row = chunk.row; row < bottom; row++) {
      for (let col = chunk.col; col < right; col++) {
        const key = row * state.width + col - state.minCol;
        const heights = state.cameraHeights[key];
        if (!heights) continue;
        const mask = state.cameraMasks?.[key] || 0;
        let rootMax = -Infinity, rootMin = Infinity, raisedMax = -Infinity, raisedMin = Infinity;
        for (let i = 0; i < heights.length; i++) {
          const h = heights[i];
          if ((mask >>> i) & 1) { raisedMax = Math.max(raisedMax,h); raisedMin = Math.min(raisedMin,h); }
          else { rootMax = Math.max(rootMax,h); rootMin = Math.min(rootMin,h); }
        }
        const cell = (row - chunk.row) * width + col - chunk.col, offset = cell * 4;
        depthExtrema[offset] = rootMax; depthExtrema[offset+1] = rootMin;
        depthExtrema[offset+2] = raisedMax; depthExtrema[offset+3] = raisedMin;
        const top = Math.max(rootMax,raisedMax);
        slushTileHeights[cell] = Number.isFinite(top) ? top : Infinity;
        slushTileMinHeights[cell] = Math.min(rootMin,raisedMin);
        covered++;
      }
    }
    return { bounds: [chunk.col, chunk.row, right, bottom], slushTileHeights, slushTileMinHeights,
      slushFull: covered === slushTileHeights.length, staticSlush: true, depthExtrema };
  }

  function refreshSlushFootprint(state, mesh, depth) {
    const footprint = mesh.userData.hobunjiWaterTileFootprint;
    if (!footprint) return 0;
    const { slushTileHeights: tops, slushTileMinHeights: bottoms, depthExtrema: extrema } = footprint;
    const delta = depth - state.depth; // Always use original build depth; no accumulating Float32 error.
    if (!extrema) return 0; // All production footprints are built by the owner above.
    let updated = 0;
    for (let cell = 0, i = 0; cell < tops.length; cell++, i += 4) {
      if (Number.isNaN(tops[cell])) continue; // Dry holes never become covered from depth alone.
      const top = Math.max(extrema[i], extrema[i+2] + delta);
      tops[cell] = Number.isFinite(top) ? top : Infinity; // Invalid covered samples stay conservatively wet.
      bottoms[cell] = Math.min(extrema[i+1], extrema[i+3] + delta);
      updated++;
    }
    return updated;
  }

  function makeChunkMeshFromRange(combinedPosition, combinedUv, chunk, mode, state, indices, lifted) {
    const THREE = window.THREE;
    const vStart = chunk.triStart * 3, vCount = chunk.triCount * 3;
    const positions = new Float32Array(vCount * 3);
    const uvs = new Float32Array(vCount * 2);
    const raisedPositions = lifted ? [] : null; // Offsets of raised vertices in the chunk's XYZ buffer.
    const raisedHeights = lifted ? [] : null; // Reference heights avoid rounding drift over repeated steps.
    for (let i = 0; i < vCount; i++) {
      const src = vStart + i;
      positions[i * 3] = combinedPosition.getX(src);
      positions[i * 3 + 1] = combinedPosition.getY(src);
      positions[i * 3 + 2] = combinedPosition.getZ(src);
      if (lifted?.[indices[src]]) {
        raisedPositions.push(i * 3 + 1);
        raisedHeights.push(positions[i * 3 + 1]);
      }
      uvs[i * 2] = combinedUv.getX(src);
      uvs[i * 2 + 1] = combinedUv.getY(src);
    }
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.Float32BufferAttribute(positions, 3); // Retained and uploaded again on depth changes.
    geometry.setAttribute('position', position);
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    // Certify a single sheet before expanding the cull bounds for changing depth.
    // A mixture of rooted and lifted vertices can become nonplanar at the next depth step.
    if (mode === 'slush' && geometry.boundingBox.min.y === geometry.boundingBox.max.y &&
        (!raisedPositions?.length || raisedPositions.length === vCount)) {
      geometry.userData.hobunjiFlatSlushCap = true; // Lets the wet replay blend and write depth in one draw.
    }
    if (raisedPositions) {
      position.setUsage?.(THREE.DynamicDrawUsage);
      const maxDepth = mode === 'slush' ? SLUSH_MAX_DEPTH : isWesternSlope(activeArea) ? SURFACE_DEPTH * 1.5 : SURFACE_DEPTH; // Conservative culling bounds across all depth steps.
      geometry.boundingBox.min.y -= state.depth;
      geometry.boundingBox.max.y += maxDepth - state.depth;
      if (geometry.boundingSphere) geometry.boundingSphere.radius += Math.max(state.depth, maxDepth - state.depth);
      state.depthBuffers.push({
        position,
        offsets: positions.length > 65536 ? new Uint32Array(raisedPositions) : new Uint16Array(raisedPositions), // Detailed contour tiles can exceed the 16-bit offset limit.
        heights: new Float32Array(raisedHeights),
      });
    }
    const mesh = new THREE.Mesh(geometry, material(mode));
    mesh.name = `environment_surface_micro_plateau_${mode}_${chunk.col}_${chunk.row}`;
    mesh.userData.environmentSurfaceRuntime = true;
    mesh.userData.environmentSurfaceMicroPlateau = true;
    // Vertices use absolute world-grid coordinates; this static group stays at identity.
    if (mode === 'slush') mesh.userData.hobunjiWaterTileFootprint = makeSlushTileFootprint(state, chunk);
    // Keep base-pass slush behind portraits; shared wet replay handles foreground fragments.
    mesh.renderOrder = mode === 'snow' ? 2.2 : 0;
    mesh.receiveShadow = false;
    // XZ bounds stay fixed after construction; seasonal depth uploads change Y only.
    // Invalidate before publishing so the render scope cannot reuse the previous cohort.
    if (mode === 'slush') root.userData.slushXZRevision++;
    root.add(mesh);
    if (raisedPositions) state.depthBuffers[state.depthBuffers.length - 1].mesh = mesh; // Retire the buffer with its edited chunk.
    return mesh;
  }

  // One synchronous pass over the whole zone — the same way
  // buildZoneMesaMeshes/the ordinary floor mesh already build on entry
  // without a performance problem, because this only happens once, on
  // zone entry (or a season flip), not every frame. Height comes straight
  // from grid data (fast); the whole zone's cap+lip geometry is mapped in
  // one connected pass so either texture reads as one continuous surface
  // instead of tiling once per render chunk.
  function buildZoneSurface(scene, grid, minCol, cols, rows, mode, farmBounds) {
    const started = now();
    const depth = depthForMode(mode); // Shared accumulation-step height for every tile in this zone build.
    const width = cols - minCol; // Grid coordinates are signed; cols is the exclusive eastern bound.
    const state = {
      grid, minCol, cols, width, rows, farmBounds, depth, depthScale: depth / SURFACE_DEPTH,
      surfaceCache: new Array(width * rows),
      cameraHeights: new Array(width * rows),
      cameraMasks: new Uint32Array(width * rows), // Both seasonal caps can change height without remapping UVs.
      depthBuffers: [],
      chunks: new Map(), // Spatial lookup of live cap meshes and diagnostic counts.
      removedTileUvs: new Map(), // UV chart retained only for tiles dug during this surface's lifetime.
    }; // Retains the snow buffers and original camera samples across depth changes.
    root = new window.THREE.Group();
    root.name = `hobunji_environment_surface_micro_plateau_${mode}`;
    root.userData.environmentSurfaceRuntime = true;
    root.userData.environmentSurfaceMicroPlateau = true;
    root.userData.environmentSurfaceMode = mode;
    if (mode === 'slush') root.userData.slushXZRevision = 0; // Producer-owned XZ membership generation.
    scene.add(root);

    builtTiles = 0;
    compactTiles = 0;
    detailedTiles = 0;
    triangleCount = 0;
    exposedEdges = 0;
    chunkCount = 0;
    const THREE = window.THREE;
    const pos = [], idx = [];
    const lifted = []; // Raised vertices in source index order, before UV mapping expands triangles.
    const chunkRanges = [];
    for (let row = 0; row < rows; row += CHUNK_TILES) {
      for (let col = minCol; col < cols; col += CHUNK_TILES) {
        const triStart = idx.length / 3;
        const before = surfaceCounts(); // Isolates this chunk's contribution for local replacement.
        const chunk = { col, row, triStart, triCount: 0, mesh: null, counts: null };
        appendChunkGeometry(state, chunk, pos, idx, lifted);
        chunk.triCount = idx.length / 3 - triStart;
        chunk.counts = surfaceCounts().map((value, i) => value - before[i]);
        state.chunks.set(chunkKey(col, row), chunk);
        if (chunk.triCount > 0) chunkRanges.push(chunk);
        chunkCount++;
      }
    }

    if (idx.length) {
      let combined = new THREE.BufferGeometry();
      combined.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      combined.setIndex(new THREE.BufferAttribute(idx.length > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
      if (mode === 'snow') snowUvMapRuns++;
      else slushUvMapRuns++;
      combined = stretchMapSurfaceUv(combined, mode);
      if (combined.index) combined = combined.toNonIndexed();
      const combinedPosition = combined.getAttribute('position');
      const combinedUv = combined.getAttribute('uv');
      for (const chunk of chunkRanges) {
        chunk.mesh = makeChunkMeshFromRange(combinedPosition, combinedUv, chunk, mode, state, idx, lifted);
      }
    }

    activeDepth = state.depth;
    cameraSurfaceState = state;
    if(mode==='slush')refreshTerrainWetCoverage(state);
    slushFragmentRevision++;
    buildCount++;
    lastBuildStartMs = started; lastBuildEndMs = now(); lastBuildArea = activeArea;
    lastBuildMs = lastBuildEndMs - started;
    if (grassHiddenScene !== scene) {
      setGrassHidden(scene, true); // Existing covered tiles stay hidden across depth-only rebuilds.
      grassHiddenScene = scene;
    }
    lastReason = `built ${builtTiles} ${mode} tiles (${compactTiles} compact, ${detailedTiles} detailed, ${triangleCount} triangles) in ${chunkCount} chunk meshes; ${exposedEdges} rooted edges (${lastBuildMs.toFixed(1)}ms)`;
  }

  function chunkKey(col, row) { return col + ',' + row; }

  function surfaceCounts() { return [builtTiles, compactTiles, detailedTiles, triangleCount, exposedEdges]; }

  // Read only edited chunks; retain the original connected UV chart.
  function captureChunkUvs(state, chunk, tiles) {
    const position = chunk.mesh?.geometry.getAttribute('position');
    const uv = chunk.mesh?.geometry.getAttribute('uv');
    if (!position || !uv) return;
    for (let i = 0; i < position.count; i += 3) {
      const col = Math.floor((position.getX(i) + position.getX(i+1) + position.getX(i+2)) / 3);
      const row = Math.floor((position.getZ(i) + position.getZ(i+1) + position.getZ(i+2)) / 3);
      const key = row * state.width + col - state.minCol; // Triangle owner, not a shared boundary vertex.
      let triangles = tiles.get(key);
      if (!triangles) tiles.set(key, triangles = []);
      const triangle = []; // X/Z and U/V for each original vertex.
      for (let j = i; j < i+3; j++) triangle.push(position.getX(j), position.getZ(j), uv.getX(j), uv.getY(j));
      triangles.push(triangle);
    }
  }

  function sampleTileUv(triangles, x, z) {
    if (!triangles) return null;
    for (const t of triangles) {
      const dx1 = t[4]-t[0], dz1 = t[5]-t[1], dx2 = t[8]-t[0], dz2 = t[9]-t[1];
      const det = dx1*dz2-dx2*dz1;
      if (Math.abs(det) < 1e-9) continue;
      const a = ((x-t[0])*dz2-(z-t[1])*dx2)/det;
      const b = (dx1*(z-t[1])-dz1*(x-t[0]))/det;
      if (a < -0.0001 || b < -0.0001 || a+b > 1.0001) continue;
      return [t[2]+a*(t[6]-t[2])+b*(t[10]-t[2]), t[3]+a*(t[7]-t[3])+b*(t[11]-t[3])];
    }
    return null;
  }

  function editedTileUv(state, tiles, corners, col, row, x, z) {
    const key = row*state.width+col-state.minCol;
    const oldUv = sampleTileUv(tiles.get(key), x, z); // Interpolate the original chart when a flat tile acquires a rooted lip.
    if (oldUv) return oldUv;
    let quad = corners.get(key);
    if (!quad) {
      // A hole already present on entry had no UV triangles. Extend its surrounding chart on fill.
      quad = [[0,0],[1,0],[0,1],[1,1]].map(([u,v]) => {
        const cx = col+u, cz = row+v;
        for (const nc of [cx-1,cx]) for (const nr of [cz-1,cz]) {
          if (nc < state.minCol || nc >= state.cols || nr < 0 || nr >= state.rows || (nc === col && nr === row)) continue;
          const sample = sampleTileUv(tiles.get(nr*state.width+nc-state.minCol),cx,cz);
          if (sample) return sample;
        }
        return [(cx-state.minCol)/state.width,cz/state.rows]; // Isolated newly covered land has no neighboring chart.
      });
      corners.set(key,quad);
    }
    const u = x-col, v = z-row;
    return [0,1].map(i => (quad[0][i]*(1-u)+quad[1][i]*u)*(1-v)+(quad[2][i]*(1-u)+quad[3][i]*u)*v);
  }

  function rebuildEditedChunk(state, chunk, tiles, mode) {
    const oldMesh = chunk.mesh;
    if (oldMesh) {
      if (mode === 'slush') root.userData.slushXZRevision++;
      root.remove(oldMesh);
      oldMesh.geometry.dispose();
      const bufferIndex = state.depthBuffers.findIndex(entry => entry.mesh === oldMesh); // Snow-only upload buffer.
      if (bufferIndex >= 0) state.depthBuffers.splice(bufferIndex, 1);
    }
    const old = chunk.counts;
    builtTiles -= old[0]; compactTiles -= old[1]; detailedTiles -= old[2]; triangleCount -= old[3]; exposedEdges -= old[4];
    const before = surfaceCounts();
    const pos = [], idx = [], lifted = []; // Local source geometry and dynamic seasonal vertex mask.
    appendChunkGeometry(state, chunk, pos, idx, lifted);
    chunk.counts = surfaceCounts().map((value,i) => value-before[i]);
    chunk.triStart = 0;
    chunk.triCount = idx.length/3;
    chunk.mesh = null;
    if (!idx.length) return;
    const positions = new Float32Array(idx.length*3), uv = new Float32Array(idx.length*2);
    const corners = new Map(); // Lazily computed UV corners of newly covered tiles.
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]*3, b = idx[i+1]*3, c = idx[i+2]*3;
      const col = Math.floor((pos[a]+pos[b]+pos[c])/3), row = Math.floor((pos[a+2]+pos[b+2]+pos[c+2])/3);
      for (let j = i; j < i+3; j++) {
        const src = idx[j]*3;
        positions[j*3] = pos[src]; positions[j*3+1] = pos[src+1]; positions[j*3+2] = pos[src+2];
        const mapped = editedTileUv(state,tiles,corners,col,row,pos[src],pos[src+2]);
        uv[j*2] = mapped[0]; uv[j*2+1] = mapped[1];
      }
    }
    const THREE = window.THREE;
    chunk.mesh = makeChunkMeshFromRange(new THREE.Float32BufferAttribute(positions,3), new THREE.Float32BufferAttribute(uv,2), chunk, mode, state, idx, lifted);
    if (activeDepth !== state.depth) {
      applySnowDepthBuffer(state.depthBuffers[state.depthBuffers.length-1],activeDepth-state.depth);
      if (mode === 'slush') refreshSlushFootprint(state,chunk.mesh,activeDepth);
    }
  }

  // Called by both terrain-edit owners, never by the frame scheduler. A trench
  // has no seasonal cap at its bottom; its dirt terrain and real water stay visible.
  function notifyTileChanged(area, col, row) {
    if(area!==activeArea&&parkedSurfaces.has(area))dropParkedSurface(area); // A remote tile mutation invalidates only its cached cap.
    const state = cameraSurfaceState;
    if (!root || !state || area !== activeArea || area !== currentArea() || root.parent !== currentScene() || state.grid !== currentGrid() ||
        !Number.isInteger(col) || !Number.isInteger(row) || col < state.minCol || col >= state.cols || row < 0 || row >= state.rows) return false;
    const key = row*state.width+col-state.minCol;
    const tile = state.grid[row]?.[col]; // Authoritative edited terrain, including persistent trenches.
    const covered = tileCovered(tile);
    const oldCorners = state.surfaceCache[key]; // Previously emitted base elevation, independent of snow accumulation.
    const heightChanged = covered && oldCorners && tile.type !== 'ramp' &&
      oldCorners.some(y => y !== logicalSurfaceY(tile));
    if (covered === Boolean(state.cameraHeights[key]) && !heightChanged) return false; // Crop growth and watering do no cap work.
    const dirty = new Set(); // Owning chunk and any cardinal neighbor chunk whose rooted edge changes.
    for (const [dc,dr] of [[0,0],[-1,0],[1,0],[0,-1],[0,1]]) {
      const c = col+dc, r = row+dr;
      if (c < state.minCol || c >= state.cols || r < 0 || r >= state.rows) continue;
      const chunk = state.chunks.get(chunkKey(state.minCol+Math.floor((c-state.minCol)/CHUNK_TILES)*CHUNK_TILES,Math.floor(r/CHUNK_TILES)*CHUNK_TILES));
      if (chunk) dirty.add(chunk);
    }
    const tiles = new Map(); // Snapshot old UVs before replacing neighboring chunks.
    for (const chunk of dirty) captureChunkUvs(state,chunk,tiles);
    // A restored tile at a chunk corner may have only a diagonal UV donor.
    // Read that donor when needed, but do not rebuild its unaffected geometry.
    if (covered && !oldCorners && !state.removedTileUvs.has(key)) {
      const donors = new Set(); // At most one additional diagonal chunk.
      for (const [dc,dr] of [[-1,-1],[-1,1],[1,-1],[1,1]]) {
        const c = col+dc, r = row+dr;
        if (c < state.minCol || c >= state.cols || r < 0 || r >= state.rows) continue;
        const chunk = state.chunks.get(chunkKey(state.minCol+Math.floor((c-state.minCol)/CHUNK_TILES)*CHUNK_TILES,Math.floor(r/CHUNK_TILES)*CHUNK_TILES));
        if (chunk && !dirty.has(chunk)) donors.add(chunk);
      }
      for (const chunk of donors) captureChunkUvs(state,chunk,tiles);
    }
    if (!covered && tiles.has(key)) state.removedTileUvs.set(key,tiles.get(key));
    else if (covered && state.removedTileUvs.has(key)) {
      tiles.set(key,state.removedTileUvs.get(key));
      state.removedTileUvs.delete(key);
    }
    state.surfaceCache[key] = undefined;
    for (const chunk of dirty) rebuildEditedChunk(state,chunk,tiles,activeMode);
    refreshTerrainWetTile(state,key);
    tileEditCount++;
    slushFragmentRevision++;
    lastTileEditChunks = dirty.size;
    lastReason = `terrain edit c${col},r${row}: ${heightChanged ? 'repositioned' : covered ? 'restored' : 'cleared'} ${activeMode} cap in ${dirty.size} local chunk(s)`;
    return true;
  }

  // A full farm terrain rebuild can follow a saved-layout import that bypasses
  // individual dirty-tile calls. Scan only at that explicit lifecycle event;
  // the normal frame scheduler still does no additional work.
  function notifyFarmGridRebuilt() {
    const state = cameraSurfaceState;
    if (!root || !state || activeArea !== 'farm' || currentArea() !== 'farm' ||
        root.parent !== currentScene() || state.grid !== currentGrid() ||
        state.farmBounds !== window.FarmExpansion?.bounds || activeMode !== resolveMode()) return false;
    for (let row = 0; row < state.rows; row++) for (let col = state.minCol; col < state.cols; col++) {
      const tile = state.grid[row]?.[col]; // Compare live farm data with the rendered cache.
      const key = row*state.width+col-state.minCol;
      const covered = tileCovered(tile);
      const corners = state.surfaceCache[key];
      if (covered !== Boolean(state.cameraHeights[key]) ||
          (covered && corners && tile.type !== 'ramp' && corners.some(y => y !== logicalSurfaceY(tile)))) {
        forceRebuild(); // A bulk layout change may span many chunks; coalesce into one build.
        return true;
      }
    }
    return false;
  }

  function applySnowDepthBuffer({ position, offsets, heights }, delta) {
    const positions = position.array;
    for (let i = 0; i < offsets.length; i++) positions[offsets[i]] = heights[i] + delta;
    position.needsUpdate = true;
  }

  function updateSnowDepth(depth) {
    const started = now(); // Measures CPU cost for the mobile performance snapshot.
    const delta = depth - cameraSurfaceState.depth; // Relative to the original build, independent of earlier steps.
    let vertices = 0, cells = 0; // Counts work during an actual depth update, not on ordinary frames.
    for (const buffer of cameraSurfaceState.depthBuffers) {
      applySnowDepthBuffer(buffer, delta);
      vertices += buffer.offsets.length;
      if (activeMode === 'slush') cells += refreshSlushFootprint(cameraSurfaceState, buffer.mesh, depth);
    }
    activeDepth = depth;
    slushFragmentRevision++;
    snowDepthUpdates++;
    lastDepthStartMs = started; lastDepthEndMs = now(); lastDepthArea = activeArea;
    lastDepthVertices = vertices; lastDepthFootprintCells = cells;
    lastSnowDepthUpdateMs = lastDepthEndMs - started;
  }

  function dropParkedSurface(area) {
    const saved=parkedSurfaces.get(area);
    if(!saved)return;
    parkedSurfaces.delete(area);
    saved.root.parent?.remove(saved.root);
    saved.root.traverse?.(node=>node.geometry?.dispose?.());
    if(saved.grassScene)setGrassHidden(saved.grassScene,false);
  }
  function releaseScene(area,scene) {
    if(parkedSurfaces.get(area)?.scene===scene)dropParkedSurface(area);
    if(activeScene===scene&&activeArea===area){
      if(grassHiddenScene)setGrassHidden(grassHiddenScene,false);
      grassHiddenScene=null;disposeRoot();activeScene=null;activeArea=null;activeMode='none';
    }
  }
  function parkActiveSurface() {
    if(!root||!cameraSurfaceState||window.WildernessChunks?.isFullyResident?.(activeArea)!==true)return false;
    dropParkedSurface(activeArea);
    parkedSurfaces.set(activeArea,{scene:activeScene,mode:activeMode,depth:activeDepth,root,state:cameraSurfaceState,grassScene:grassHiddenScene,counts:[builtTiles,compactTiles,detailedTiles,triangleCount,exposedEdges,chunkCount]});
    root=null;cameraSurfaceState=null;grassHiddenScene=null;
    return true;
  }
  function restoreParkedSurface(scene,area,mode) {
    const saved=parkedSurfaces.get(area);
    if(!saved)return false;
    if(saved.scene!==scene||saved.mode!==mode||saved.state.grid!==currentGrid()||window.WildernessChunks?.isFullyResident?.(area)!==true){dropParkedSurface(area);return false;}
    parkedSurfaces.delete(area);
    root=saved.root;cameraSurfaceState=saved.state;activeDepth=saved.depth;grassHiddenScene=saved.grassScene;
    if(mode==='slush')refreshTerrainWetCoverage(cameraSurfaceState); // Rebind the shared wet-ground map to this resident zone.
    [builtTiles,compactTiles,detailedTiles,triangleCount,exposedEdges,chunkCount]=saved.counts;
    lastReason='reused resident seasonal surface';
    return true;
  }
  function resetForScene(scene, area, mode) {
    const sameSurface = scene === activeScene && area === activeArea && mode === activeMode
      && (!root || cameraSurfaceState?.grid === currentGrid()); // A replaced terrain grid may bring new grass groups that need immediate snow hiding.
    if(scene!==activeScene)parkActiveSurface(); // Do not retain a stale same-scene edit or a seasonal mode change.
    if (!sameSurface && grassHiddenScene) {
      setGrassHidden(grassHiddenScene, false);
      grassHiddenScene = null;
    }
    disposeRoot();
    activeScene = scene;
    activeArea = area;
    activeMode = mode;
    activeDepth = 0;
    builtTiles = 0;
    compactTiles = 0;
    detailedTiles = 0;
    triangleCount = 0;
    exposedEdges = 0;
    chunkCount = 0;
    lastReason = 'waiting for grid data';
    if(mode!=='none')restoreParkedSurface(scene,area,mode);
    else dropParkedSurface(area);
  }

  function tick(timestamp) {
    if (timestamp - lastFrameAt < 16) return;
    lastFrameAt = timestamp;
    const scene = currentScene();
    const area = currentArea();
    if (!scene || !window.THREE || !window.GridTileAccessors) return;
    if (!root && activeScene === scene && activeArea === area && activeMode === 'none'
        && timestamp - lastInactiveCheckAt < IDLE_POLL_INTERVAL_MS) {
      skippedInactiveTicks++;
      return; // Ordinary zones avoid all mesh, tile, season and snow computations between polls.
    }
    const mode = resolveMode();
    if (mode === 'none') {
      dropParkedSurface(area); // A season change while away must not reveal the former cap.
      if (root) resetForScene(scene, area, mode);
      else { activeScene = scene; activeArea = area; activeMode = mode; }
      lastInactiveCheckAt = timestamp;
      lastReason = 'inactive (indoors, or outdoor but not snow/slush season)';
      return;
    }
    const gridChanged = !!root && cameraSurfaceState?.grid !== currentGrid(); // A Tothal terrain regeneration may replace the grid without changing the scene identity.
    const farmBounds = area === 'farm' ? window.FarmExpansion?.bounds : undefined;
    const farmExpanded = !!root && cameraSurfaceState?.farmBounds !== farmBounds; // In-place population may not replace the grid or change its outer extent.
    if (scene !== activeScene || area !== activeArea || mode !== activeMode || gridChanged || farmExpanded) resetForScene(scene, area, mode);
    if (root) {
      const depth = depthForMode(mode, area); // Seasonal cap depth changes independently of terrain and UV topology.
      if (depth !== activeDepth) updateSnowDepth(depth);
      // Wilderness grass billboards can stream/build in after the surface's
      // own build already ran (zone decoration finishing later than
      // terrain), so a single hide-on-build call can miss them — cheaply
      // re-check every second or so rather than never, without traversing
      // the scene every single frame.
      if (timestamp - lastGrassHideCheckAt > 1000) {
        lastGrassHideCheckAt = timestamp;
        setGrassHidden(scene, true);
      }
      return;
    }
    const grid = currentGrid(), minCol = currentMinCol(area), cols = currentCols(), rows = currentRows();
    if (!grid || cols <= minCol || !rows) return;
    buildZoneSurface(scene, grid, minCol, cols, rows, mode, farmBounds);
  }

  let lastArrivalGrassGeneration = ''; // One final grass reconciliation after resident terrain publishes its last chunk.
  function prepareArrival(area, generation) {
    const scene = currentScene();
    if (!scene || area !== currentArea() || !window.THREE || !window.GridTileAccessors) return false;
    const mode = resolveMode(area);
    const stamp = Math.max(now(), lastFrameAt + 16);
    tick(stamp); // Reuse the canonical all-zone snow/slush owner, even while simulation is suspended.
    if (mode === 'none') return !root;
    if (!root || activeArea !== area || activeScene !== scene || activeMode !== mode || cameraSurfaceState?.grid !== currentGrid()) return false;
    const grassGeneration=generation+':'+area; // Each prebuilt area needs its own final reconciliation.
    if (lastArrivalGrassGeneration !== grassGeneration) {
      setGrassHidden(scene, true); // Includes grass/foliage built after the original cap.
      lastGrassHideCheckAt = stamp;
      lastArrivalGrassGeneration = grassGeneration;
    }
    if (!root.children.length) return true; // No covered tiles means no material or texture is needed.
    return textureState !== 'loading' && textureState !== 'not-requested' && (mode !== 'slush' || slushTextureState !== 'waiting');
  }

  function forceRebuild() {
    const scene = currentScene();
    const mode = resolveMode();
    if (!scene || mode === 'none') return debugSnapshot();
    resetForScene(scene, currentArea(), mode);
    return debugSnapshot();
  }

  // Flat overlays retain their authored ground clearance above the cap. Use
  // its full depth even at an exposed lip so a ring's wider footprint cannot
  // cut back through adjacent snow. This is visual only, never collision.
  function projectionLiftAt(x, z, scene = currentScene()) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || scene !== currentScene()) return 0;
    // A dormant surface installs no GPU overlay, but world-space shadows and
    // markers still call this during rendering. Reuse the scheduler's recent
    // no-snow result rather than looking up the season for every mesh draw.
    if (!root && activeScene === scene && activeMode === 'none' && activeArea === currentArea()) {
      const idleAge = now() - lastInactiveCheckAt; // Same monotonic clock as the shared frame scheduler.
      if (idleAge >= 0 && idleAge < IDLE_POLL_INTERVAL_MS) {
        skippedDormantProjections++;
        return 0;
      }
    }
    const mode = resolveMode(); // Still resolve immediately before the first surface tick or after an area change.
    if (mode === 'none') return 0;
    const tile = currentGrid()?.[Math.floor(z)]?.[Math.floor(x)]; // Coverage under the overlay's world-space anchor.
    if (!tileCovered(tile)) return 0;
    const depth = activeMode === mode && activeDepth ? activeDepth : depthForMode(mode);
    const locale = tile.localeElevation; // A level cap can be partly or entirely below the hill.
    if (!locale || locale.weatherFollowsTerrain) return depth;
    return Math.max(0, depth - (window.TerrainPreview?.sampleLocaleElevationTile(locale, x, z) || 0));
  }

  function hasCameraSurface() {
    return Boolean(root && root.visible && root.parent === currentScene() && activeArea === currentArea() && activeMode === resolveMode() && cameraSurfaceState);
  }

  // Interpolate the same two triangles as addMicroPlateauTile. This covers
  // caps, rooted lips and ramps exactly, without per-frame mesh raycasts or
  // changing the walkable surface used by players, creatures and pathing.
  function cameraSurfaceYAt(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !hasCameraSurface()) return null;
    const col = Math.floor(x), row = Math.floor(z); // Finds the built tile under the camera sample.
    const state = cameraSurfaceState; // Latest completed surface build, cleared on scene/season changes.
    if (col < state.minCol || row < 0 || col >= state.cols || row >= state.rows) return null;
    const tileIndex = row * state.width + col - state.minCol; // Shared by the tile's height samples and depth mask.
    const heights = state.cameraHeights[tileIndex]; // Water and uncovered tiles have no camera surface.
    if (!heights) return null;
    return interpolateCapHeight(heights, state.cameraMasks[tileIndex], activeDepth - state.depth, x-col, z-row);
  }

  // Also used by the local fragment atlas; samples the actual mesh triangles.
  function interpolateCapHeight(heights, mask, delta, u, v) {
    const inset = Math.min(0.49, Math.max(0.001, EDGE_WIDTH)); // Matches the geometry builder's axis spacing.
    const width = heights.length === 25 ? 5 : 4;
    const i = u < inset ? 0 : width === 5 && u < 0.5 ? 1 : u < 1-inset ? width-3 : width-2;
    const j = v < inset ? 0 : width === 5 && v < 0.5 ? 1 : v < 1-inset ? width-3 : width-2;
    // Ordinary camera samples retain the old allocation-free arithmetic.
    const cellX = i === 0 ? 0 : i === 1 ? inset : width === 5 && i === 2 ? 0.5 : 1-inset;
    const cellZ = j === 0 ? 0 : j === 1 ? inset : width === 5 && j === 2 ? 0.5 : 1-inset;
    const innerSpan = width === 5 ? 0.5-inset : 1-2*inset;
    const a = (u-cellX) / (i === 0 || i === width-2 ? inset : innerSpan);
    const b = (v-cellZ) / (j === 0 || j === width-2 ? inset : innerSpan);
    const base = j * width + i;
    const lower = b >= a;
    const side = base + (lower ? width : 1);
    const far = base + width + 1;
    const weightBase = 1 - Math.max(a, b);
    const weightFar = Math.min(a, b);
    const weightSide = Math.abs(a - b);
    const height = heights[base] * weightBase + heights[far] * weightFar + heights[side] * weightSide;
    if (delta === 0) return height; // Grounded lip vertices do not rise with the snow cap.
    if (mask === (width === 5 ? 0x1ffffff : 0xffff)) return height + delta;
    const extraHeight = delta * (((mask >> base) & 1) * weightBase
      + ((mask >> far) & 1) * weightFar + ((mask >> side) & 1) * weightSide);
    return height + extraHeight;
  }

  function sampleSlushFragmentTile(col, row, out) {
    const state = cameraSurfaceState;
    if (!state || col < state.minCol || row < 0 || col >= state.cols || row >= state.rows) return 0;
    const index = row * state.width + col - state.minCol;
    const heights = state.cameraHeights[index];
    if (!heights || (heights.length !== 16 && heights.length !== 25)) return 0;
    const delta = activeDepth - state.depth, mask = state.cameraMasks[index];
    for (let i=0; i<heights.length; i++) {
      out[i] = heights[i] + ((mask >> i) & 1) * delta;
      if (!Number.isFinite(out[i])) return 0;
    }
    return heights.length === 25 ? 5 : 4; // Preserve original triangle diagonals, including rooted lips and contour tiles.
  }
  // Once per experimental main draw, never from an individual fragment or limb.
  function slushFragmentSource(scene) {
    if (activeMode !== 'slush' || !root || root.parent !== scene || !hasCameraSurface()) return null;
    return { revision: slushFragmentRevision, sampleTile: sampleSlushFragmentTile, mask: slushAlphaMask, mudRGB: SLUSH_MUD_RGB, iceRGB: SLUSH_ICE_RGB };
  }

  function bindGroundProjection(object) {
    if (!object) return object;
    // Install once at creation, including each drawable child of HUD groups.
    // Render hooks run after parent transforms, covering NPC-local shadows
    // and scene-level indicators without changing their gameplay positions.
    object.traverse(node => {
      if ((!node.isMesh && !node.isLine && !node.isPoints) || node.userData.environmentGroundProjection) return;
      node.userData.environmentGroundProjection = true;
      node.renderOrder = Math.max(Number(node.renderOrder) || 0, 23); // Keep indicators above the transparent surface and actor art.
      const before = node.onBeforeRender; // Preserves the drawable's existing render callback.
      const after = node.onAfterRender; // Preserves cleanup after restoring the gameplay matrix.
      let lift = 0; // Temporary world-space translation, removed after each draw.
      node.onBeforeRender = function(renderer, scene, ...args) {
        before?.call(this, renderer, scene, ...args);
        const elements = this.matrixWorld.elements; // Final parent-composed transform used for this draw.
        lift = projectionLiftAt(elements[12], elements[14], scene);
        elements[13] += lift;
      };
      node.onAfterRender = function(...args) {
        this.matrixWorld.elements[13] -= lift;
        lift = 0;
        after?.apply(this, args);
      };
    });
    return object;
  }

  // Read-only, constant-size context. Do not recompute forecasts or traverse scenes from a hitch capture.
  function hitchContext() {
    return { area: activeArea, mode: activeMode, active: !!root, depth: activeDepth,
      depthUpdates: snowDepthUpdates, depthArea: lastDepthArea, depthStartMs: lastDepthStartMs, depthEndMs: lastDepthEndMs,
      depthCpuMs: lastSnowDepthUpdateMs, depthVertices: lastDepthVertices, depthFootprintCells: lastDepthFootprintCells,
      builds: buildCount, buildArea: lastBuildArea, buildStartMs: lastBuildStartMs, buildEndMs: lastBuildEndMs,
      buildCpuMs: lastBuildMs, tileEdits: tileEditCount, grassScans, grassArea: lastGrassArea,
      grassStartMs: lastGrassStartMs, grassEndMs: lastGrassEndMs };
  }

  function debugSnapshot() {
    const mode = resolveMode();
    return {
      installed: true,
      version: 14,
      active: Boolean(root),
      parkedSurfaces: [...parkedSurfaces.keys()],
      area: currentArea() || null,
      mode,
      thickness: activeMode === mode && activeDepth ? activeDepth : depthForMode(mode),
      groundProjectionLift: activeMode === mode && activeDepth ? activeDepth : depthForMode(mode),
      sleetStrength: window.WeatherFX?.getSleetStrength?.() || 0,
      slushAccumulation: mode === 'slush' ? (window.WeatherFX?.getSlushAccumulation?.() || 0) : 0,
      shiftSnowFraction: window.TothalBlizzard?.snowCoverageFor?.(currentArea()) || 0,
      cameraCollision: hasCameraSurface(),
      latestChange: 'Coldmuck sleet raises the slush cap; clear daylight melts it back to baseline. Depth steps reuse the existing UVs, rooted geometry and camera samples.',
      tileEditCount,
      lastTileEditChunks,
      edgeWidth: EDGE_WIDTH,
      opacity: MODE_PRESETS[mode]?.opacity ?? null, // Nominal fallback/readout; actual textured coverage is below.
      materialOpacity: materials[mode]?.opacity ?? null,
      slushOpacityRange: mode === 'slush' ? (slushAlphaMask ? SLUSH_ALPHA_RANGE : [MODE_PRESETS.slush.opacity, MODE_PRESETS.slush.opacity]) : null,
      slushMaskTiles: mode === 'slush' && slushAlphaMask ? SLUSH_MASK_TILES : null,
      wetGround: terrainWetState===cameraSurfaceState && !!terrainWetState && activeMode==='slush' && window.HeldObjectRenderOrder?.getReplayMode?.()!=='opaque',
      wetGroundMaterials: terrainWetPatched, wetGroundUploads: terrainWetUploads,
      slushTextureState,
      slushUvMapRuns,
      slushIndexedChunks: activeMode === 'slush' ? (root?.children?.length || 0) : 0, // Mobile QA: one footprint per emitted chunk.
      builtTiles,
      compactTiles,
      detailedTiles,
      triangleCount,
      exposedEdges,
      chunkCount,
      snowMeshCount: activeMode === 'snow' ? (root?.children?.length || 0) : 0, // Mobile QA: zero outside snowy areas.
      skippedInactiveTicks, // Mobile QA: inactive scheduler frames that skipped the work.
      skippedDormantProjections, // Mobile QA: render hooks that didn't look up snow/season while dormant.
      snowUvMapRuns, // Mobile QA: expensive whole-zone UV relaxations performed.
      snowDepthUpdates,
      depthFootprintCells: lastDepthFootprintCells,
      depthVertices: lastDepthVertices,
      grassScans,
      lastSnowDepthUpdateMs: Number(lastSnowDepthUpdateMs.toFixed(2)),
      buildCount,
      lastBuildMs: Number(lastBuildMs.toFixed(2)),
      textureState,
      lastReason,
    };
  }

  // Only the producer's current root owns this static XZ contract.
  function slushXZRevision(candidate) {
    return candidate === root && root?.userData?.environmentSurfaceMode === 'slush'
      ? root.userData.slushXZRevision : null;
  }
  window.EnvironmentSurfaceMicroPlateau = Object.freeze({ installed: true, prepareArrival, releaseScene, slushOpacity: MODE_PRESETS.slush.opacity, slushXZRevision, hitchContext, debugSnapshot, surfaceModeForTile, slushDepthFraction, getSnowMaterial: () => material('snow'), bindSnowTexture(target) { if (!target) return false; target.map = snowTexture; if (snowTexture) target.needsUpdate = true; else { snowMaterialConsumers.add(target); ensureTexture(); } return true; }, unbindSnowTexture(target) { return snowMaterialConsumers.delete(target); }, forceRebuild, notifyTileChanged, notifyFarmGridRebuilt, projectionLiftAt, bindGroundProjection, hasCameraSurface, cameraSurfaceYAt, slushFragmentSource }); // Decorative snow consumers opt into the lazy shared texture.
  // Scope shared terrain material uniforms to the current cap's scene, including nested/auxiliary draws.
  window.RenderHooks?.register({
    id:'slush-ground-wetness', owner:'EnvironmentSurfaceMicroPlateau',
    order:window.RenderHooks.ORDER.TERRAIN_SURFACE_PREPARATION+1, scope:'render',
    appliesTo:ctx=>terrainWetActive.value!==0 || terrainWetApplies(ctx),
    before:beginTerrainWetDraw, after:(_ctx,previous)=>setTerrainWetActive(previous)
  });
  // Zero snow texture requests until a snowy scene or an actual material consumer exists.

  // The shipped game always provides RuntimeFrameScheduler; the standalone
  // Wilderness Generation Lab and snow-runtime-test.html tool pages load
  // this module directly without it, so they keep the original self-scheduled
  // RAF loop.
  if (window.RuntimeFrameScheduler?.register) {
    window.RuntimeFrameScheduler.register('environment-surface-micro-plateau-tick', frameContext => {
      tick(Number(frameContext?.timestamp) || now());
    }, {
      owner: 'EnvironmentSurfaceMicroPlateau',
      description: 'Rebuilds/maintains the snow/slush micro-plateau surface mesh for the active outdoor zone.',
    });
  } else {
    const fallbackTick = timestamp => {
      requestAnimationFrame(fallbackTick);
      tick(timestamp);
    };
    requestAnimationFrame(fallbackTick);
  }
})();
