(() => {
  'use strict';

  // Seasonal vegetation bridge. Loaded before game.js so materials/textures can
  // be classified once at construction time without later scene traversal.
  if (typeof window === 'undefined' || typeof THREE === 'undefined') return;
  if (window.SeasonalVegetationTint?.__sourceTaggedV6) return;

  // Materials are tracked weakly. A zone that is evicted drops its materials without every one of them being disposed
  // (disposeSceneResources only disposes what it can prove no live scene uses), and a strong Set kept each of those
  // materials, with its textures and uniforms, alive for the rest of the session. Heap snapshots showed about 13 MB of
  // that per four wilderness visits. Disposal still removes entries eagerly; this only stops a missed dispose from leaking.
  class WeakMaterialSet {
    constructor() { this.refs = new Set(); this.byMaterial = new WeakMap(); }
    add(material) {
      if (this.byMaterial.has(material)) return this;
      const ref = new WeakRef(material);
      this.byMaterial.set(material, ref);
      this.refs.add(ref);
      return this;
    }
    has(material) { return this.byMaterial.has(material); }
    delete(material) {
      const ref = this.byMaterial.get(material);
      if (!ref) return false;
      this.byMaterial.delete(material);
      return this.refs.delete(ref);
    }
    get size() { this._prune(); return this.refs.size; }
    _prune() { for (const ref of this.refs) if (!ref.deref()) this.refs.delete(ref); }
    *[Symbol.iterator]() {
      for (const ref of this.refs) {
        const material = ref.deref();
        if (material) yield material; else this.refs.delete(ref);
      }
    }
  }

  const trackedMaterials = new WeakMaterialSet();
  const grassSurfaceMaterials = new WeakMaterialSet();
  const plainGrassFloorMaterials = new WeakMaterialSet();
  const grassBillboardMaterials = new WeakMaterialSet();
  const weedFloorMaterials = new WeakMaterialSet();
  const proceduralWeedMaterials = new WeakMaterialSet();
  const seasonalLeafCardMaterials = new WeakMaterialSet();
  const proceduralShrubLeafMaterials = new WeakMaterialSet();
  // Authored leaf colours, keyed by the Color OBJECT rather than the material. WebGPURenderer converts a legacy
  // material to a node material that shares its properties by reference, Color included, so two registered
  // materials can write one colour. When each kept its own base (the twin captured the original's already
  // tinted colour) they overwrote each other with results one level apart and every drift scan "found"
  // drift again, re-syncing every tracked material once a second. One base per Color keeps them identical.
  const leafBaseColors = new WeakMap();
  const grassTextureNames = new Set(['wavy_surface.png']);

  // Leaf textures already contain authored green pixels, so a modest material
  // tint still reads evergreen after texture multiplication. Keep only a tiny
  // authored contribution and let the current season dominate the final card.
  const LEAF_SEASON_BLEND = 0.96;
  const LAMBERT_EMISSIVE_FLOOR = 0.3;
  const LEGACY_WEED_FLOOR_HEX = 0x247c3c;
  const DEFAULT_GRASS_GREEN_HEX = new THREE.Color().setHSL(108 / 360, 0.58, 0.28).getHex();
  const GENERIC_SHRUB_LEAF_HEX = new THREE.Color().setHSL(125 / 360, 0.55, 0.26).getHex();

  let activeTextureUrl = '';
  let lastAppliedTintHex = null;
  let lastAppliedGroundHex = null; // Detects a change to the separate seasonal substrate tint.
  let lastAppliedDensity = null;
  let lastAppliedGrassHidden = null; // Tracks decorative grass visibility independently of weed density.
  let lastLoggedSignature = '';
  let syncQueued = false;

  function normalizeUrl(value) {
    return String(value || '').replace(/\\/g, '/').toLowerCase();
  }

  function fileNameFromUrl(value) {
    const src = normalizeUrl(value).split(/[?#]/, 1)[0];
    const slash = src.lastIndexOf('/');
    return slash >= 0 ? src.slice(slash + 1) : src;
  }

  function stampSource(target, url) {
    if (!target || !url) return target;
    try {
      target.userData = target.userData || {};
      target.userData.hobunjiSourceUrl = String(url);
    } catch (_) {}
    try {
      const image = target.image || target.source?.data;
      if (image && typeof image === 'object') image.__hobunjiSourceUrl = String(url);
    } catch (_) {}
    return target;
  }

  function textureSourceUrl(texture) {
    if (!texture) return '';
    const image = texture.image || texture.source?.data;
    return String(
      texture.userData?.hobunjiSourceUrl ||
      image?.__hobunjiSourceUrl ||
      image?.currentSrc ||
      image?.src ||
      ''
    );
  }

  function currentSeason() {
    try {
      return window.CalendarSystem?.currentSeason?.() || null;
    } catch (_) {
      return null;
    }
  }

  function currentSeasonTint(season = currentSeason()) {
    const color = season?.grassColor;
    return color?.isColor ? color : null;
  }

  function currentGrassSurfaceTint(fallback, season = currentSeason()) {
    const color = season?.grassSurfaceColor; // Optional ground-only override; leaves retain the ordinary seasonal tint.
    return color?.isColor ? color : fallback;
  }

  function currentSeasonDensity(season = currentSeason()) {
    const density = Number(season?.grassDensity);
    return Number.isFinite(density) ? density : 1;
  }

  function looksLikeGrassSurfaceMaterial(material) {
    if (!(material?.isMeshBasicMaterial || material?.isMeshLambertMaterial) || !material.map) return false;
    if (material.map.userData?.furnitureTexture) return false; // Furniture shares wavy_surface.png (window panes); it is never grass.
    const src = normalizeUrl(textureSourceUrl(material.map));
    return !!src && /(^|\/)assets\/textures\//.test(src) && grassTextureNames.has(fileNameFromUrl(src));
  }

  function looksLikePlainGrassFloorMaterial(material) {
    // game.js creates tileMats.grass and vegFloorMat as untextured unlit
    // MeshBasicMaterials using this exact authored green. Capture them before
    // seasonal recoloring changes the signature.
    return !!(
      material?.isMeshBasicMaterial
      && !material.map
      && material.color?.isColor
      && material.color.getHex() === DEFAULT_GRASS_GREEN_HEX
    );
  }

  function looksLikeGrassBillboardMaterial(material) {
    if (!material?.isShaderMaterial && !material?.isNodeMaterial) return false; // Node: js/grass-billboard-node-materials.js.
    const uniforms = material.uniforms;
    const tex = uniforms?.uGrassTex?.value;
    if (!tex || !uniforms?.uTint?.value?.isColor || !uniforms?.uDensity) return false;
    const src = normalizeUrl(textureSourceUrl(tex));
    return /(^|\/)assets\/leaves\/grass_1\.png(?:[?#].*)?$/.test(src);
  }

  function looksLikeWeedFloorMaterial(material) {
    return !!(
      material?.isMeshLambertMaterial
      && !material.map
      && material.color?.isColor
      && material.color.getHex() === LEGACY_WEED_FLOOR_HEX
    );
  }

  function looksLikeProceduralWeedMaterial(material) {
    return !!(
      material?.isMeshLambertMaterial
      && !material.map
      && material.color?.isColor
      && material.color.getHex() === DEFAULT_GRASS_GREEN_HEX
    );
  }

  function looksLikeSeasonalLeafCardMaterial(material) {
    if (material?.userData?.hobunjiFixedBlossomColor) return false; // The Five Blossoms temple-window swatches are decorative and must survive seasonal tint/repair passes.
    if (!material?.isMeshBasicMaterial || !material.map) return false;
    const src = normalizeUrl(textureSourceUrl(material.map));
    if (!/(^|\/)assets\/leaves\//.test(src)) return false;
    const filename = fileNameFromUrl(src);
    // grass_1.png owns a separate shader path. All foliage-generator leaf
    // cards are seasonal: leaf_1.png is the wilderness bush, while leaves_*
    // are authored tree cards such as crowned pine and shadewood.
    return filename !== 'grass_1.png';
  }

  function looksLikeProceduralShrubLeafMaterial(material) {
    // buildShrubGroup() uses solid procedural leaf geometry rather than PNG
    // cards. Its foliage has one exact authored HSL, distinct from its bark.
    return !!(
      material?.isMeshLambertMaterial
      && !material.map
      && material.color?.isColor
      && material.color.getHex() === GENERIC_SHRUB_LEAF_HEX
    );
  }

  function registerTargets(material) {
    if (!material) return;
    if (looksLikeGrassSurfaceMaterial(material)) grassSurfaceMaterials.add(material);
    if (looksLikePlainGrassFloorMaterial(material)) plainGrassFloorMaterials.add(material);
    if (looksLikeGrassBillboardMaterial(material)) grassBillboardMaterials.add(material);
    if (looksLikeWeedFloorMaterial(material)) weedFloorMaterials.add(material);
    if (looksLikeProceduralWeedMaterial(material)) proceduralWeedMaterials.add(material);
    if (looksLikeSeasonalLeafCardMaterial(material)) seasonalLeafCardMaterials.add(material);
    if (looksLikeProceduralShrubLeafMaterial(material)) proceduralShrubLeafMaterials.add(material);
  }

  function applyBasicSeasonTint(material, tint) {
    if (!material?.color?.isColor || !tint?.isColor) return;
    material.color.copy(tint);
    material.needsUpdate = true;
  }

  function applyLambertSeasonTint(material, tint) {
    if (!material?.color?.isColor || !tint?.isColor) return;
    material.color.copy(tint);
    if (material.emissive?.isColor) material.emissive.copy(tint).multiplyScalar(LAMBERT_EMISSIVE_FLOOR);
    material.needsUpdate = true;
  }

  function seasonalLeafColor(material, tint) {
    let base = leafBaseColors.get(material.color);
    if (!base) {
      base = material.color.clone();
      leafBaseColors.set(material.color, base);
    }
    return base.clone().lerp(tint, LEAF_SEASON_BLEND);
  }

  function applySeasonalLeafTint(material, tint) {
    if (!material?.color?.isColor || !tint?.isColor) return;
    const finalColor = seasonalLeafColor(material, tint);
    material.color.copy(finalColor);
    if (material.emissive?.isColor) material.emissive.copy(finalColor).multiplyScalar(LAMBERT_EMISSIVE_FLOOR);
    material.needsUpdate = true;
  }

  function applyTintToMaterial(material, tint, density, groundTint = currentGrassSurfaceTint(tint), hideGrass = currentSeason()?.hideGrassBillboards === true) {
    if (!material || !tint?.isColor) return null;
    registerTargets(material);

    if (grassSurfaceMaterials.has(material)) {
      applyBasicSeasonTint(material, groundTint);
      return 'grassSurface';
    }
    if (plainGrassFloorMaterials.has(material)) {
      applyBasicSeasonTint(material, groundTint);
      return 'plainGrassFloor';
    }
    if (grassBillboardMaterials.has(material)) {
      const uniforms = material.uniforms;
      if (uniforms?.uTint?.value?.isColor) uniforms.uTint.value.copy(tint);
      if (uniforms?.uDensity) uniforms.uDensity.value = density;
      if (material.name === 'hobunjiSeasonalGrassBillboard') material.visible = !hideGrass; // Only decorative grass; weeds share uniforms but have their own draw material.
      return 'grassBillboard';
    }
    if (weedFloorMaterials.has(material)) {
      applyLambertSeasonTint(material, tint);
      return 'weedFloor';
    }
    if (proceduralWeedMaterials.has(material)) {
      applyLambertSeasonTint(material, tint);
      return 'weedFoliage';
    }
    if (seasonalLeafCardMaterials.has(material)) {
      applySeasonalLeafTint(material, tint);
      return 'leafCard';
    }
    if (proceduralShrubLeafMaterials.has(material)) {
      applySeasonalLeafTint(material, tint);
      return 'shrubLeaf';
    }
    return null;
  }

  function syncAll(force = false, reason = 'season') {
    const season = currentSeason(); // Resolve all appearance properties from one calendar snapshot.
    const tint = currentSeasonTint(season);
    if (!tint) return { tint: null };
    const density = currentSeasonDensity(season);
    const hideGrass = season?.hideGrassBillboards === true;
    const tintHex = tint.getHex();
    const groundTint = currentGrassSurfaceTint(tint, season); // Resolved once for this material sync.
    const groundHex = groundTint.getHex();

    if (!force && tintHex === lastAppliedTintHex && groundHex === lastAppliedGroundHex && density === lastAppliedDensity && hideGrass === lastAppliedGrassHidden) {
      return { tint: `#${tint.getHexString()}` };
    }
    lastAppliedTintHex = tintHex;
    lastAppliedGroundHex = groundHex;
    lastAppliedDensity = density;
    lastAppliedGrassHidden = hideGrass;

    const counts = {
      grassSurface: 0,
      plainGrassFloor: 0,
      grassBillboard: 0,
      weedFloor: 0,
      weedFoliage: 0,
      leafCard: 0,
      shrubLeaf: 0,
    };

    for (const material of trackedMaterials) {
      const kind = applyTintToMaterial(material, tint, density, groundTint, hideGrass);
      if (kind && Object.prototype.hasOwnProperty.call(counts, kind)) counts[kind]++;
    }

    const signature = [
      tintHex, groundHex, density, hideGrass,
      counts.grassSurface, counts.plainGrassFloor, counts.grassBillboard,
      counts.weedFloor, counts.weedFoliage, counts.leafCard, counts.shrubLeaf,
    ].join(':');

    if (signature !== lastLoggedSignature) {
      lastLoggedSignature = signature;
      window.__farmLog?.(
        `[seasonal vegetation] ${reason}: #${tint.getHexString()} ground=#${groundTint.getHexString()} density=${density.toFixed(2)} grassHidden=${hideGrass} -> `
          + `${counts.grassSurface} grass surface, ${counts.plainGrassFloor} plain grass/vegetation floor, `
          + `${counts.grassBillboard} grass billboard, ${counts.weedFloor} weed floor, `
          + `${counts.weedFoliage} weed foliage, ${counts.leafCard} leaf card, `
          + `${counts.shrubLeaf} procedural shrub leaf material(s)`,
        'info',
        'foliage'
      );
    }

    return { ...counts, tint: `#${tint.getHexString()}`, density };
  }

  function queueSync(reason) {
    if (syncQueued) return;
    syncQueued = true;
    const schedule = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (fn => setTimeout(fn, 0));
    schedule(() => {
      syncQueued = false;
      syncAll(true, reason);
    });
  }

  // Preserve TextureLoader source identity through derived CanvasTextures.
  const textureLoaderProto = THREE.TextureLoader?.prototype;
  if (textureLoaderProto && !textureLoaderProto.__hobunjiSeasonalSourceTagV6) {
    const originalLoad = textureLoaderProto.load;
    textureLoaderProto.load = function (url, onLoad, onProgress, onError) {
      const sourceUrl = String(url || '');
      const wrappedOnLoad = texture => {
        stampSource(texture, sourceUrl);
        const previous = activeTextureUrl;
        activeTextureUrl = sourceUrl;
        try {
          if (typeof onLoad === 'function') onLoad(texture);
        } finally {
          activeTextureUrl = previous;
        }
        const normalized = normalizeUrl(sourceUrl);
        if (/(^|\/)assets\/(textures|leaves)\//.test(normalized)) queueSync('target texture loaded');
      };
      const texture = originalLoad.call(this, url, wrappedOnLoad, onProgress, onError);
      return stampSource(texture, sourceUrl);
    };
    textureLoaderProto.__hobunjiSeasonalSourceTagV6 = true;
  }

  const BaseCanvasTexture = THREE.CanvasTexture;
  if (BaseCanvasTexture && !BaseCanvasTexture.__hobunjiSeasonalSourceTagV6) {
    function SourceTaggedCanvasTexture(...args) {
      const texture = new BaseCanvasTexture(...args);
      if (activeTextureUrl) {
        stampSource(texture, activeTextureUrl);
        const canvas = args[0];
        if (canvas && typeof canvas === 'object') {
          try { canvas.__hobunjiSourceUrl = activeTextureUrl; } catch (_) {}
        }
      }
      return texture;
    }
    SourceTaggedCanvasTexture.prototype = BaseCanvasTexture.prototype;
    Object.setPrototypeOf(SourceTaggedCanvasTexture, BaseCanvasTexture);
    SourceTaggedCanvasTexture.__hobunjiSeasonalSourceTagV6 = true;
    THREE.CanvasTexture = SourceTaggedCanvasTexture;
  }

  // Register each material once at construction and remove it on dispose.
  const materialProto = THREE.Material?.prototype;
  if (materialProto && !materialProto.__hobunjiSeasonalSourceTagV6) {
    const originalSetValues = materialProto.setValues;
    const originalDispose = materialProto.dispose;

    materialProto.setValues = function (values) {
      const result = originalSetValues.call(this, values);
      trackedMaterials.add(this);
      registerTargets(this);
      const tint = currentSeasonTint();
      if (tint) applyTintToMaterial(this, tint, currentSeasonDensity());
      return result;
    };

    materialProto.dispose = function (...args) {
      trackedMaterials.delete(this);
      grassSurfaceMaterials.delete(this);
      plainGrassFloorMaterials.delete(this);
      grassBillboardMaterials.delete(this);
      weedFloorMaterials.delete(this);
      proceduralWeedMaterials.delete(this);
      seasonalLeafCardMaterials.delete(this);
      proceduralShrubLeafMaterials.delete(this);
      // leafBaseColors is keyed by the Color object (possibly shared with a live material) and weak: it leaves with its Color.
      return originalDispose.apply(this, args);
    };

    materialProto.__hobunjiSeasonalSourceTagV6 = true;
  }

  // Follow future authored grass texture replacements in terrain config.
  if (typeof window.fetch === 'function') {
    window.fetch('config/maps/terrain-materials.json')
      .then(response => response.ok ? response.json() : null)
      .then(config => {
        for (const mapConfig of Object.values(config?.byMap || {})) {
          const texture = mapConfig?.grass?.texture;
          if (typeof texture === 'string' && texture.trim()) grassTextureNames.add(fileNameFromUrl(texture.trim()));
        }
        queueSync('terrain material config loaded');
      })
      .catch(() => {});
  }

  const leafDriftScratch = new THREE.Color(); // Drift checks compare without allocating two Colors per leaf material.
  function leafMaterialDrifted(material, tint) {
    if (!material?.color?.isColor) return false;
    const base = leafBaseColors.get(material.color);
    if (!base) return true; // Never tinted through applySeasonalLeafTint: sync records its base.
    return material.color.getHex() !== leafDriftScratch.copy(base).lerp(tint, LEAF_SEASON_BLEND).getHex();
  }

  // Per-frame work touches only the tiny registered target sets. There is no
  // scene traversal and no scan of the full tracked-material registry.
  // Returns why the first drifted target drifted (null: nothing did), with a
  // sample of the offending material in lastDriftSample, so a repeating
  // correction can be traced to whoever keeps overwriting it instead of being
  // an anonymous 27 ms re-sync once a second.
  let lastDriftSample = null;
  let lastDriftRef = null; // Weak: lets diagnoseLastDrift() inspect the offender without keeping it alive.
  function drift(category, material, actual, expected) {
    // `tracked` says whether syncAll() can reach this material at all: a
    // registered target that is missing from trackedMaterials can never be
    // repaired by a correction pass.
    lastDriftSample = { category, name: material?.name || '', type: material?.type || '', actual, expected, tracked: trackedMaterials.has(material) };
    lastDriftRef = material && typeof WeakRef === 'function' ? new WeakRef(material) : null;
    return category;
  }
  const targetSets = { grassSurface: grassSurfaceMaterials, plainGrassFloor: plainGrassFloorMaterials, grassBillboard: grassBillboardMaterials, weedFloor: weedFloorMaterials, weedFoliage: proceduralWeedMaterials, leafCard: seasonalLeafCardMaterials, shrubLeaf: proceduralShrubLeafMaterials };
  const setsOf = material => Object.keys(targetSets).filter(name => targetSets[name].has(material));
  // Off the frame path (it walks every tracked material): why does the last drifting material keep drifting?
  // `memberOf` lists every target set that owns it (applyTintToMaterial paints the first one in
  // grassSurface, plainGrassFloor, grassBillboard, weedFloor, weedFoliage, leafCard, shrubLeaf order), and
  // `sharesColorWith` lists tracked materials that hold the very same Color object, which no per-material
  // tint can keep correct.
  function diagnoseLastDrift() {
    const material = lastDriftRef?.deref?.();
    if (!material) return null;
    const sharesColorWith = [];
    if (material.color) for (const other of trackedMaterials) if (other !== material && other.color === material.color) sharesColorWith.push({ name: other.name || '', type: other.type || '', memberOf: setsOf(other) });
    const base = leafBaseColors.get(material.color);
    return {
      name: material.name || '', type: material.type || '', memberOf: setsOf(material), tracked: trackedMaterials.has(material),
      color: material.color?.isColor ? hex6(material.color.getHex()) : null, base: base ? hex6(base.getHex()) : null,
      mapSource: material.map ? textureSourceUrl(material.map) : null, sharesColorWith,
    };
  }
  const hex6 = value => (typeof value === 'number' ? '#' + value.toString(16).padStart(6, '0') : String(value));
  function registeredTargetDrifted(tint, density, groundHex, hideGrass) {
    const tintHex = tint.getHex();
    for (const material of grassSurfaceMaterials) {
      if (material?.color?.isColor && material.color.getHex() !== groundHex) return drift('grassSurface', material, hex6(material.color.getHex()), hex6(groundHex));
    }
    for (const material of plainGrassFloorMaterials) {
      if (material?.color?.isColor && material.color.getHex() !== groundHex) return drift('plainGrassFloor', material, hex6(material.color.getHex()), hex6(groundHex));
    }
    for (const material of weedFloorMaterials) {
      if (material?.color?.isColor && material.color.getHex() !== tintHex) return drift('weedFloor', material, hex6(material.color.getHex()), hex6(tintHex));
    }
    for (const material of proceduralWeedMaterials) {
      if (material?.color?.isColor && material.color.getHex() !== tintHex) return drift('weedFoliage', material, hex6(material.color.getHex()), hex6(tintHex));
    }
    for (const material of seasonalLeafCardMaterials) {
      if (leafMaterialDrifted(material, tint)) return drift('leafCard', material, hex6(material.color?.getHex?.()), leafBaseColors.has(material.color) ? hex6(leafDriftScratch.getHex()) : 'no recorded base');
    }
    for (const material of proceduralShrubLeafMaterials) {
      if (leafMaterialDrifted(material, tint)) return drift('shrubLeaf', material, hex6(material.color?.getHex?.()), leafBaseColors.has(material.color) ? hex6(leafDriftScratch.getHex()) : 'no recorded base');
    }
    for (const material of grassBillboardMaterials) {
      const uniforms = material?.uniforms;
      const liveTint = uniforms?.uTint?.value;
      if (!liveTint?.isColor || liveTint.getHex() !== tintHex) return drift('grassBillboard.uTint', material, liveTint?.isColor ? hex6(liveTint.getHex()) : 'no uTint uniform', hex6(tintHex));
      if (uniforms?.uDensity && Number(uniforms.uDensity.value) !== density) return drift('grassBillboard.uDensity', material, Number(uniforms.uDensity.value), density);
      if (material.name === 'hobunjiSeasonalGrassBillboard' && material.visible !== !hideGrass) return drift('grassBillboard.visible', material, material.visible, !hideGrass);
    }
    return null;
  }

  // A season change is checked every frame (a handful of comparisons). The
  // drift scan walks every registered grass/leaf/weed material, which is
  // thousands in a busy town, so it runs at most once per DRIFT_CHECK_MS;
  // new materials are tinted as they are created (setValues), so the scan only
  // repairs colours some other code overwrote.
  //
  // A correction that does not hold must not repeat once a second: the scan that follows a correction
  // finding drift again means something keeps rewriting the colour (a shared Color object was one such
  // cause), and each correction re-syncs and flags every tracked material (about 27 ms for 4,000). In that
  // case the interval doubles up to DRIFT_BACKOFF_MAX_MS, and returns to DRIFT_CHECK_MS as soon as a scan
  // is clean or the season changes. `driftUnresolved` counts the back-offs.
  const DRIFT_CHECK_MS = 1000;
  const DRIFT_BACKOFF_MAX_MS = 32000;
  const clockNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  let lastDriftCheckAt = -Infinity;
  let driftIntervalMs = DRIFT_CHECK_MS;
  let correctedAtLastCheck = false;
  const watchStats = { seasonSyncs: 0, driftChecks: 0, driftCorrections: 0, driftUnresolved: 0, lastDriftCheckMs: 0, driftReasons: {}, lastDriftReason: null };
  function watchSeasonTint() {
    const season = currentSeason(); // Existing watchdog; one calendar lookup for all appearance properties.
    const tint = currentSeasonTint(season);
    if (tint) {
      const density = currentSeasonDensity(season);
      const hideGrass = season?.hideGrassBillboards === true;
      const groundHex = currentGrassSurfaceTint(tint, season).getHex();
      if (tint.getHex() !== lastAppliedTintHex || groundHex !== lastAppliedGroundHex || density !== lastAppliedDensity || hideGrass !== lastAppliedGrassHidden) {
        watchStats.seasonSyncs++;
        syncAll(true, 'season changed');
        lastDriftCheckAt = clockNow();
        driftIntervalMs = DRIFT_CHECK_MS;
        correctedAtLastCheck = false;
        return;
      }
      const now = clockNow();
      if (now - lastDriftCheckAt < driftIntervalMs) return;
      lastDriftCheckAt = now;
      watchStats.driftChecks++;
      const drifted = registeredTargetDrifted(tint, density, groundHex, hideGrass);
      watchStats.lastDriftCheckMs = Math.round((clockNow() - now) * 100) / 100;
      if (!drifted) {
        driftIntervalMs = DRIFT_CHECK_MS;
        correctedAtLastCheck = false;
        return;
      }
      if (correctedAtLastCheck) { // Drift again right after a correction: it did not hold, so stop paying for it every second.
        watchStats.driftUnresolved++;
        driftIntervalMs = Math.min(DRIFT_BACKOFF_MAX_MS, driftIntervalMs * 2);
      }
      correctedAtLastCheck = true;
      watchStats.driftCorrections++;
      watchStats.lastDriftReason = drifted;
      watchStats.driftReasons[drifted] = (watchStats.driftReasons[drifted] || 0) + 1;
      syncAll(true, 'registered target drift corrected');
    }
  }

  const SCHEDULER_ID = 'seasonal-vegetation-tint'; // Stable scheduler identity for RuntimeFrameScheduler ownership, disposal, and diagnostics.
  window.RuntimeFrameScheduler.register(SCHEDULER_ID, watchSeasonTint, {
    phase: 'post-game',
    owner: 'SeasonalVegetationTint',
    description: 'Watches season tint/density for drift against grass/leaf/weed materials and re-syncs them.',
  });

  window.SeasonalVegetationTint = {
    __sourceTaggedV6: true,
    reapply: () => syncAll(true, 'manual reapply'),
    diagnoseLastDrift,
    tintMaterial: material => { // Called for a freshly attached cached terrain PNG; avoids rewalking all seasonal materials just to tint one.
      const tint = currentSeasonTint();
      return tint ? applyTintToMaterial(material, tint, currentSeasonDensity()) : null;
    },
    status: () => ({
      source: currentSeasonTint() ? 'CalendarSystem.currentSeason().grassColor' : null,
      tint: currentSeasonTint()?.getHexString?.() ? `#${currentSeasonTint().getHexString()}` : null,
      grassSurfaceTint: lastAppliedGroundHex == null ? null : `#${lastAppliedGroundHex.toString(16).padStart(6, '0')}`,
      grassBillboardsHidden: lastAppliedGrassHidden,
      density: currentSeasonDensity(),
      trackedMaterials: trackedMaterials.size,
      targets: {
        grassSurface: grassSurfaceMaterials.size,
        plainGrassFloor: plainGrassFloorMaterials.size,
        grassBillboard: grassBillboardMaterials.size,
        weedFloor: weedFloorMaterials.size,
        weedFoliage: proceduralWeedMaterials.size,
        leafCards: seasonalLeafCardMaterials.size,
        shrubLeaves: proceduralShrubLeafMaterials.size,
      },
      grassTextures: [...grassTextureNames],
      lastAppliedTint: lastAppliedTintHex == null ? null : `#${lastAppliedTintHex.toString(16).padStart(6, '0')}`,
      lastAppliedDensity,
      watch: { ...watchStats, driftReasons: { ...watchStats.driftReasons }, lastDriftSample: lastDriftSample ? { ...lastDriftSample } : null, driftCheckIntervalMs: driftIntervalMs },
    }),
  };
})();
