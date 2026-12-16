(() => {
  'use strict';

  // Wilderness-zone landmark meshes tied to authored placement data rather
  // than the tile grid itself: animal den cave entrances, locale cave mouths,
  // and composed living Root Totems. Farm and wilderness Root Totems share
  // this renderer.
  function ensureCompanionScript(globalName, fileName) {
    if (window[globalName] || typeof document === 'undefined') return;
    if (document.readyState !== 'loading') {
      console.warn(`[zone root totem] ${globalName} is not loaded; expected ${fileName} before first root-totem build.`);
      return;
    }
    const currentSrc = document.currentScript?.src;
    const src = currentSrc ? new URL(fileName, currentSrc).href : `js/${fileName}`;
    document.write(`<script src="${src}"><\/script>`);
  }

  // Root Totem config first; shared natural-surface config stays authoritative
  // for Shadewood PNG textures/shading.
  ensureCompanionScript('HOBUNJI_ROOT_TOTEM_CONFIG', '../config/root-totem-config.js?v=20261204rootTotemHill4');
  ensureCompanionScript('NaturalSurfaceMaterialConfig', '../config/natural-surface-materials.js');
  ensureCompanionScript('NaturalSurfaceMaterials', 'natural-surface-materials.js');
  ensureCompanionScript('LiveRootGrowth', 'live-root-growth.js?v=20261130wovenNests2');
  ensureCompanionScript('FurnitureVesselRuntime', 'furniture-vessel-runtime.js?v=20261207arenaLighting1');
  ensureCompanionScript('FurnitureDecalInk', 'furniture-decal-ink.js?v=20261206h62071f9');
  ensureCompanionScript('FurnitureDecalRuntime', 'furniture-decal-runtime.js?v=20261216mineRunicChord1');
  ensureCompanionScript('StructuralWrap', 'structural-wrap.js');
  ensureCompanionScript('DeadzoneBillboard', 'deadzone-billboard.js?v=20261205h9d15550');
  ensureCompanionScript('LocaleCaveRuntime', 'locale-cave-runtime.js');
  // Generic rigid piece animation reuses the Root Totem wind helpers and
  // patches AuthoredFurniture.buildGroup before any live furniture is built.
  ensureCompanionScript('FurniturePieceAnimationRuntime', 'furniture-piece-animation-runtime.js?v=20260923texready1');
  ensureCompanionScript('FoliageGenerator', 'foliage-generator.js');
  ensureCompanionScript('RootTotemSurfaceStyle', 'root-totem-surface-style.js');
  ensureCompanionScript('RootTotemPlants', 'root-totem-plants.js');
  ensureCompanionScript('LifeTotemFurniture', 'life-totem-furniture.js');

  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    loadAnimalDenEntranceLocaleObject(); // Preload the shared den facade/collider so movement can use it as soon as the zone is interactive.
    loadAllAnimalDenEntranceLocales(); // Small-den template too: den relocation (js/wildlife-spawn.js) can run for a zone whose meshes were never built this session.
  }
  function canonicalRootTotemRecipe() {
    return window.HOBUNJI_ROOT_TOTEM_CONFIG?.canonicalRecipe || null;
  }

  // Animal den / authored locale cave entrance prop: cave_small.glb, shared by
  // every den and cave locale in the game. Dens can recolor it per den family;
  // locale caves default to the ordinary carved-stone surface unless their
  // authored visual metadata asks for the grehlr soil variant.
  const ZONE_FEATURE_SCRIPT_SRC = typeof document !== 'undefined' ? (document.currentScript?.src || '') : ''; // Resolves cave assets correctly from docs/index.html and nested preview tools.
  function zoneFeatureAssetUrl(path) {
    if (!ZONE_FEATURE_SCRIPT_SRC || typeof URL === 'undefined') return path;
    try { return new URL('../' + String(path || '').replace(/^\/+/, ''), ZONE_FEATURE_SCRIPT_SRC).href; }
    catch (_) { return path; }
  }
  const CAVE_SMALL_GLB_PATH = zoneFeatureAssetUrl('assets/models/cave_small.glb');
  const BANUBU_LOCALE_ID = 'locale_banubu_shrine'; // Selects only Banubu's authored cave facade for twilight fading.
  const _banubuCaveMeshes = new Map(); // Map id -> live scene mesh, used by the existing Banubu audio frame task to fade night-only entrances.

  function banubuCaveAlpha(hour = window.CalendarSystem?.getHour?.()) {
    const h = hour == null ? NaN : Number(hour); // Shared calendar hour drives smooth 3-hour dawn/dusk transitions, independent of fishing's broad time bands.
    if (!Number.isFinite(h)) return window.Fishing?.timeOfDay?.() === 'night' ? 1 : 0;
    const t = ((h % 24) + 24) % 24; // Wrapped game hour avoids a visible jump at midnight.
    if (t >= 20 || t < 5) return 1;
    if (t < 8) return (8 - t) / 3;
    if (t < 17) return 0;
    return (t - 17) / 3;
  }

  function updateBanubuVisibility(hour) {
    const alpha = banubuCaveAlpha(hour); // One shared opacity for every mounted instance; no mesh searches or new materials per frame.
    for (const mesh of _banubuCaveMeshes.values()) {
      if (!mesh?.parent) continue;
      mesh.visible = alpha > 0.001;
      mesh.castShadow = alpha >= 0.999;
      mesh.userData.cameraObstacle = alpha > 0.05;
      if (Math.abs((mesh.userData.banubuOpacity ?? -1) - alpha) < 0.001) continue;
      mesh.userData.banubuOpacity = alpha;
      for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) {
        if (!material) continue;
        material.opacity = alpha;
        const fadeTransparent = alpha < 0.999; // Avoid needless shader recompilation while an existing twilight fade is progressing.
        if (material.transparent !== fadeTransparent || material.depthWrite === fadeTransparent) {
          material.transparent = fadeTransparent;
          material.depthWrite = !fadeTransparent;
          material.needsUpdate = true;
        }
      }
    }
    return alpha;
  }
  const ANIMAL_DEN_ENTRANCE_LOCALE_ID = 'locale_animal_den_entrance'; // Shared Locale Editor document cloned by every procedural den.
  // Cliff-backed dens record which den_entrance template the generator fitted
  // them with (den.entranceTemplateId, see js/den-cliff-placement.js); the
  // small template renders the same cave_small.glb scaled to a 2x2 footprint.
  const ANIMAL_DEN_ENTRANCE_SMALL_LOCALE_ID = 'locale_animal_den_entrance_small';
  const ANIMAL_DEN_ENTRANCE_LOCALE_IDS = [ANIMAL_DEN_ENTRANCE_LOCALE_ID, ANIMAL_DEN_ENTRANCE_SMALL_LOCALE_ID];
  const _animalDenEntranceLocalePromises = new Map(); // Template id -> repo-backed request shared across all zone builds.
  const _animalDenEntranceLocales = new Map(); // Template id -> synchronous full template used by den rendering and movement collision after loading.
  const _denFurnitureDataCache = new Map(); // Furniture key -> authored JSON promise reused by every generated den instance.
  const _denEntranceCollisionCache = new WeakMap(); // Den identity -> translated rectangles, reused by tile queries and rebuilt when geometry/template changes.
  const _denCollisionStats = { hits: 0, builds: 0, invalidations: 0 }; // On-demand Pixel Probe counters, not per-frame formatting.
  // Bumped whenever a den's collision state is (re)computed; grid-tile-accessors.js keeps its per-task memo of
  // den states only while this is unchanged, so any recompute (locale edit, source switch) reaches movement at once.

  function denEntranceLocaleId(den) {
    const id = String(den?.entranceTemplateId || ''); // Generator-chosen template; unknown/legacy ids fall back to the shared full-size template.
    return ANIMAL_DEN_ENTRANCE_LOCALE_IDS.includes(id) ? id : ANIMAL_DEN_ENTRANCE_LOCALE_ID;
  }

  function localAnimalDenEntranceLocale(id = ANIMAL_DEN_ENTRANCE_LOCALE_ID) {
    try {
      if (window.LocalDBOverrides?.getSourceMode?.() !== 'local') return null;
      const database = window.LocalDBOverrides; // Runtime cached read avoids JSON.parse for every animal-den collision test.
      const override = database.getRuntimeOverride ? database.getRuntimeOverride('locales') : database.getOverride?.('locales');
      const locales = Array.isArray(override) ? override : override?.locales;
      return Array.isArray(locales) ? locales.find(locale => locale?.id === id) || null : null;
    } catch (_) { return null; }
  }

  function denEntranceObjectFromLocale(locale) {
    return (locale?.objects || []).find(object => object?.key === 'cave_small' || object?.visual?.renderer === 'cave_small') || null;
  }

  function activeAnimalDenEntranceLocale(den = null) {
    const id = denEntranceLocaleId(den);
    // Local editor override wins immediately; repo data is the stable fallback;
    // a small den whose template is unavailable borrows the full-size one.
    return localAnimalDenEntranceLocale(id) || _animalDenEntranceLocales.get(id)
      || (id !== ANIMAL_DEN_ENTRANCE_LOCALE_ID ? activeAnimalDenEntranceLocale() : null);
  }

  function loadAnimalDenEntranceLocale(id = ANIMAL_DEN_ENTRANCE_LOCALE_ID) {
    const local = localAnimalDenEntranceLocale(id); // Live editor data must not replace the repository fallback cache.
    if (_animalDenEntranceLocalePromises.has(id)) return local ? Promise.resolve(local) : _animalDenEntranceLocalePromises.get(id);
    if (typeof fetch !== 'function') return Promise.resolve(local); // Headless tests can still read local overrides.
    // Always preload the repo fallback, including in local mode, so a source
    // switch cannot accidentally reuse the editor's colliders as repo data.
    const promise = fetch(zoneFeatureAssetUrl(`config/locales/${id}.json`), { cache:'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(locale => {
        if (locale) _animalDenEntranceLocales.set(id, locale);
        return locale;
      })
      .catch(error => {
        console.warn(`[den entrance locale] ${id} failed to load; keeping legacy den facade:`, error);
        return null;
      });
    _animalDenEntranceLocalePromises.set(id, promise);
    return local ? Promise.resolve(local) : promise;
  }

  function loadAllAnimalDenEntranceLocales() {
    return Promise.all(ANIMAL_DEN_ENTRANCE_LOCALE_IDS.map(id => loadAnimalDenEntranceLocale(id)));
  }

  // Cliff-backed dens put their back row inside the higher plateau, so the
  // footprint centre can sample the wrong tier; the mouth tile in front is
  // always on the den's floor (legacy flat dens read the same tier there).
  function denFloorTier(zGrid, den) {
    const mouth = den?.mouthAnchor;
    const mouthTier = mouth ? zGrid?.[Math.floor(Number(mouth.y))]?.[Math.floor(Number(mouth.x))]?.elevTier : null;
    if (Number.isFinite(Number(mouthTier))) return Number(mouthTier);
    const w = Math.max(1, Number(den?.w) || 1), h = Math.max(1, Number(den?.h) || 1);
    return zGrid?.[Math.floor(Number(den?.y) + h / 2)]?.[Math.floor(Number(den?.x) + w / 2)]?.elevTier || 0;
  }

  // Cliff-backed dens centre the cave on their entry tile so the walkable
  // entry (and its transition ring) sits in the middle of the arch opening;
  // the footprint is always an even number of tiles wide, so its own centre
  // would leave the entry half a tile off.
  function denCenterCol(den) {
    const w = Math.max(1, Number(den?.w) || 1);
    const mouthX = Number(den?.mouthAnchor?.x);
    return den?.cliffBacked && Number.isFinite(mouthX) ? mouthX + 0.5 : Number(den?.x) + w / 2;
  }

  // The cliff templates' depth offset sinks the facade into the cliff over an
  // entry inside the footprint. A den that turnover relocated onto open
  // ground has its entry back outside, so it drops that offset.
  function denVisualOffsetZ(den, authoredOffsetZ) {
    const mouthY = Number(den?.mouthAnchor?.y);
    const entryInside = Number.isFinite(mouthY) && mouthY < Number(den?.y) + Math.max(1, Number(den?.h) || 1);
    return den?.cliffBacked && !entryInside ? 0 : (Number(authoredOffsetZ) || 0);
  }

  function loadAnimalDenEntranceLocaleObject() {
    return loadAnimalDenEntranceLocale().then(denEntranceObjectFromLocale); // Compatibility helper retained for diagnostics/tests that only need the cave object.
  }

  function denTemplateTransform(den, locale = activeAnimalDenEntranceLocale(den)) {
    const cave = denEntranceObjectFromLocale(locale); // Cave object is the template-space origin mapped onto the generated den footprint.
    if (!cave) return null;
    const denW = Math.max(.1, Number(den?.w) || 1); // Generated den width establishes template-to-world X scale.
    const denH = Math.max(.1, Number(den?.h) || 1); // Generated den height establishes template-to-world Z scale.
    const caveW = Math.max(.1, Number(cave.w) || 1); // Authored cave width is the reference span for X scaling.
    const caveH = Math.max(.1, Number(cave.h) || 1); // Authored cave height is the reference span for Z scaling.
    return {
      cave,
      scaleX: denW / caveW,
      scaleY: denH / caveH,
      originX: Number(den?.x) || 0,
      originY: Number(den?.y) || 0,
    };
  }

  function denTemplateRect(den, object, collision, transform) {
    if (!object || !collision || !transform) return null;
    const custom = collision.mode === 'custom'; // Custom collider offsets/dimensions are interpreted in authored locale tile space.
    const colOffset = custom ? (Number(collision.colOffset) || 0) : 0; // Relative X shift from the object's authored top-left.
    const rowOffset = custom ? (Number(collision.rowOffset) || 0) : 0; // Relative Z shift from the object's authored top-left.
    const width = custom ? Math.max(.1, Number(collision.w) || Number(object.w) || 1) : Math.max(.1, Number(object.w) || 1); // Authored collider width.
    const height = custom ? Math.max(.1, Number(collision.h) || Number(object.h) || 1) : Math.max(.1, Number(object.h) || 1); // Authored collider height.
    const localX = (Number(object.col) || 0) - (Number(transform.cave.col) || 0) + colOffset; // Object/collider X relative to the cave anchor.
    const localY = (Number(object.row) || 0) - (Number(transform.cave.row) || 0) + rowOffset; // Object/collider Z relative to the cave anchor.
    return {
      mode:'rect',
      x:transform.originX + localX * transform.scaleX,
      y:transform.originY + localY * transform.scaleY,
      w:width * transform.scaleX,
      h:height * transform.scaleY,
      sourceObjectId:object.id || null,
    };
  }

  function denEntranceCollisionState(den) {
    if (!den || typeof den !== 'object') return null;
    const locale = activeAnimalDenEntranceLocale(den); // Runtime override identity changes only after a saved locale edit or source-mode switch.
    if (!locale) return null;
    const x = Number(den.x) || 0; // Cache key: den position; relocation must recompute world-space rectangles.
    const y = Number(den.y) || 0; // Cache key: row position used by denTemplateTransform.
    const w = Math.max(.1, Number(den.w) || 1); // Cache key: final footprint width affects collider scale.
    const h = Math.max(.1, Number(den.h) || 1); // Cache key: final footprint height affects collider scale.
    const templateId = den.entranceTemplateId || null; // Cache key: distinguishes legacy cave shells from authored entrance templates.
    const mouthX = den.mouthAnchor?.x ?? null; // Cache key: relocation can update the entrance anchor independently of the den footprint.
    const mouthY = den.mouthAnchor?.y ?? null; // Cache key: same for the entrance row.
    const cached = _denEntranceCollisionCache.get(den); // Weak ownership means removed zone dens do not remain resident.
    if (cached && cached.locale === locale && cached.x === x && cached.y === y && cached.w === w && cached.h === h
      && cached.templateId === templateId && cached.mouthX === mouthX && cached.mouthY === mouthY) {
      _denCollisionStats.hits++;
      return cached.state;
    }

    const transform = denTemplateTransform(den, locale); // Expensive locale-object translation runs only on a cache miss.
    if (!transform) return null;
    const rects = []; // Explicit authored cave and furniture colliders, translated to world tiles once per den revision.
    let useLegacyCave = true; // Historical doorway-gap rock collision is retained for unassigned/auto caves.
    let minX = x, minY = y, maxX = x + w, maxY = y + h; // Union covers the legacy footprint AND authored furniture outside it.
    for (const object of (locale.objects || [])) {
      const collision = object?.collision;
      const isCave = object === transform.cave;
      if (isCave) {
        if (!den.entranceTemplateId || !collision || collision.mode === 'auto') continue;
        useLegacyCave = false;
      }
      if (!collision || collision.mode === 'auto' || collision.mode === 'none') continue;
      if (collision.mode !== 'footprint' && collision.mode !== 'custom') continue;
      const rect = denTemplateRect(den, object, collision, transform); // Uses the same authored shapes as the uncached path.
      if (rect) {
        rects.push(rect);
        minX = Math.min(minX, rect.x);
        minY = Math.min(minY, rect.y);
        maxX = Math.max(maxX, rect.x + rect.w);
        maxY = Math.max(maxY, rect.y + rect.h);
      }
    }
    const state = { useLegacyCave, rects, bounds: { x:minX, y:minY, w:maxX-minX, h:maxY-minY } }; // Conservative broad-phase for GridTileAccessors.
    _denEntranceCollisionCache.set(den, { locale, x, y, w, h, templateId, mouthX, mouthY, state });
    _denCollisionStats.builds++;
    _denCollisionGeneration++;
    if (cached) _denCollisionStats.invalidations++;
    return state;
  }

  let _denCollisionGeneration = 0;
  function denCollisionGeneration() { return _denCollisionGeneration; }

  function denCollisionDebugSnapshot() {
    return { ..._denCollisionStats }; // Requested only by Pixel Probe, never allocated during steady-state collision checks.
  }

  function denEntranceCollisionFor(den) {
    const state = denEntranceCollisionState(den); // Legacy single-rect helper remains available for callers outside GridTileAccessors.
    return state?.rects?.[0] || (state && !state.useLegacyCave ? { mode:'none', x:0, y:0, w:0, h:0 } : null);
  }

  function loadDenFurnitureData(key) {
    const id = String(key || '').trim(); // Authored furniture key selects config/furniture-authored/<key>.json.
    if (!id || typeof fetch !== 'function') return Promise.resolve(null);
    if (_denFurnitureDataCache.has(id)) return _denFurnitureDataCache.get(id);
    const promise = fetch(zoneFeatureAssetUrl('config/furniture-authored/' + encodeURIComponent(id) + '.json'), { cache:'no-store' })
      .then(response => response.ok ? response.json() : null)
      .catch(() => null);
    _denFurnitureDataCache.set(id, promise);
    return promise;
  }

  function renderDenTemplateFurniture(group, den, zGrid, locale, mapId) {
    if (!window.AuthoredFurniture?.buildGroup || !locale) return;
    const initialTransform = denTemplateTransform(den, locale); // Used only to identify the cave object before asynchronous furniture data resolves.
    if (!initialTransform) return;
    for (const object of (locale.objects || [])) {
      if (object === initialTransform.cave) continue;
      if (!['furniture','decor','bench','processor','prop'].includes(object.kind)) continue;
      loadDenFurnitureData(object.key).then(data => {
        if (!data) return;
        const transform = denTemplateTransform(den, locale); // Recomputed after async load so a den that relocated while its furniture asset loaded uses the new site.
        if (!transform) return;
        const localCenterX = (Number(object.col) || 0) - (Number(transform.cave.col) || 0) + Math.max(.1, Number(object.w) || 1) / 2; // Authored center relative to cave.
        const localCenterY = (Number(object.row) || 0) - (Number(transform.cave.row) || 0) + Math.max(.1, Number(object.h) || 1) / 2; // Authored Z center relative to cave.
        const worldX = transform.originX + localCenterX * transform.scaleX; // Final den-local furniture X in wilderness tiles.
        const worldZ = transform.originY + localCenterY * transform.scaleY; // Final den-local furniture Z in wilderness tiles.
        const sampleRow = Math.max(0, Math.min((zGrid?.length || 1) - 1, Math.floor(worldZ))); // Terrain sample row under this furniture.
        const sampleCol = Math.max(0, Math.min((zGrid?.[sampleRow]?.length || 1) - 1, Math.floor(worldX))); // Terrain sample column under this furniture.
        const elevTier = zGrid?.[sampleRow]?.[sampleCol]?.elevTier || 0; // Furniture follows its own local terrain height instead of the cave center.
        const groundY = deps.NORMAL_TOP + elevTier * deps.PLATEAU_UNIT; // World Y used by authored furniture root placement.
        const model = window.AuthoredFurniture.buildGroup(data, 0x9a754b); // Gameplay's canonical authored furniture builder preserves authored parts/material behavior.
        model.name = `denEntranceLocaleObject_${object.id || object.key}`;
        model.position.set(worldX, groundY, worldZ);
        model.rotation.y = (Number(object.rot) || 0) * Math.PI / 180;
        model.userData.denEntranceLocaleId = locale?.id || ANIMAL_DEN_ENTRANCE_LOCALE_ID;
        model.userData.denEntranceLocaleObjectId = object.id || null;
        model.userData.denId = den.id || null;
        model.userData.denFurnitureRoot = true;
        model.userData.denOffsetX = worldX - Number(den.x); // Used by syncAnimalDenVisual when the same den slot migrates to a new exterior site.
        model.userData.denOffsetZ = worldZ - Number(den.y); // Used with denOffsetX to move authored entrance props without rebuilding them.
        model.traverse(node => {
          if (!node?.isMesh) return;
          node.castShadow = true;
          node.receiveShadow = true;
          deps.markOutline(node);
        });
        group.add(model);
      }).catch(error => console.warn(`[zone:${mapId}] den-template furniture ${object.key} failed`, error));
    }
  }

  // Halves a normal den's visual footprint (see buildAnimalDenMeshes). Locale
  // caves multiply this by visual.scale, so visual.scale:2 fills the complete
  // authored footprint while still using the exact den-rendering geometry path.
  const DEN_SIZE_SCALE = 0.5;
  // Shared by exterior animal dens and the interior exit's full-size den reference.
  function denFacadeScale(w, h, templateSpan, visual = {}) {
    const base = (Math.min(w, h) / templateSpan) * DEN_SIZE_SCALE * Math.max(.05, Number(visual.scale) || 1);
    return ['scaleX','scaleY','scaleZ'].map(key => base * Math.max(.05, Number(visual[key]) || 1));
  }
  const DEN_SINK = 0.35; // Settles the model's base slightly below ground level so it doesn't look like it's floating on top of the terrain.
  const DEN_CAVE_VARIANTS = {
    grehlr: { textureUrl: zoneFeatureAssetUrl('assets/textures/canvas.png'), color: 0x423d35 },
    default: { textureUrl: zoneFeatureAssetUrl('assets/textures/carved_smooth.png'), color: 0x808080 },
  };
  function denCaveVariantFor(denMotherKind) {
    return (typeof denMotherKind === 'string' && denMotherKind.startsWith('grehlr')) ? DEN_CAVE_VARIANTS.grehlr : DEN_CAVE_VARIANTS.default;
  }

  const _caveTextureCache = new Map(); // textureUrl -> THREE.Texture
  function caveTextureFor(url) {
    let tex = _caveTextureCache.get(url);
    if (tex) return tex;
    tex = new THREE.TextureLoader().load(url);
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(1, 1);
    tex.offset.set(0, 0);
    // TextureLoader marks the texture dirty after assigning its decoded image.
    // Do not set needsUpdate here while image is still undefined.
    if ('colorSpace' in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    _caveTextureCache.set(url, tex);
    return tex;
  }

  const _caveMaterialCache = new Map(); // color -> THREE.Material, shared by every den/locale cave of that family
  function caveMaterialFor(variant) {
    let mat = _caveMaterialCache.get(variant.color);
    if (mat) return mat;
    mat = new THREE.MeshLambertMaterial({ color: variant.color, map: caveTextureFor(variant.textureUrl), side: THREE.DoubleSide });
    _caveMaterialCache.set(variant.color, mat);
    return mat;
  }

  // visual.surface 'cliff': the cave wears the same natural-surface cliff
  // material as the wilderness plateau walls it is set into. Uses a private
  // geometry copy so the shared template's UVs stay intact for other caves.
  let _cliffCaveGeometry = null;
  function applyCaveSurface(mesh, template, surface, variant) {
    mesh.material = caveMaterialFor(variant);
    if (surface !== 'cliff' || !window.NaturalSurfaceMaterials?.naturalizeMesh) return mesh;
    if (!_cliffCaveGeometry) _cliffCaveGeometry = template.geometry.clone();
    mesh.geometry = _cliffCaveGeometry;
    window.NaturalSurfaceMaterials.naturalizeMesh(mesh, 'cliffs', 'source-uv'); // Keeps the fitted 0..1 cave UVs: one cliff panel stretched over the arch.
    return mesh;
  }

  function fitCaveUvToTexture(geometry) {
    const pos = geometry.getAttribute('position');
    let sourceUv = geometry.getAttribute('uv');
    if (!sourceUv) {
      if (!pos) return;
      const generated = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) { generated[i * 2] = pos.getX(i); generated[i * 2 + 1] = pos.getZ(i); }
      sourceUv = new THREE.BufferAttribute(generated, 2);
    }
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (let i = 0; i < sourceUv.count; i++) {
      const u = sourceUv.getX(i), v = sourceUv.getY(i);
      minU = Math.min(minU, u); maxU = Math.max(maxU, u);
      minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const spanU = Math.max(1e-6, maxU - minU);
    const spanV = Math.max(1e-6, maxV - minV);
    const fitted = new Float32Array(sourceUv.count * 2);
    for (let i = 0; i < sourceUv.count; i++) {
      fitted[i * 2] = (sourceUv.getX(i) - minU) / spanU;
      fitted[i * 2 + 1] = (sourceUv.getY(i) - minV) / spanV;
    }
    geometry.setAttribute('uv', new THREE.BufferAttribute(fitted, 2));
  }

  let _caveTemplate = null, _caveTemplatePromise = null;
  function loadCaveSmallTemplate() {
    if (_caveTemplate) return Promise.resolve(_caveTemplate);
    if (_caveTemplatePromise) return _caveTemplatePromise;
    const Loader = THREE.GLTFLoader;
    if (!Loader) {
      console.warn('[zone den] THREE.GLTFLoader unavailable; cave entrances cannot load.');
      return Promise.resolve(null);
    }
    _caveTemplatePromise = new Promise(resolve => {
      new Loader().load(CAVE_SMALL_GLB_PATH, gltf => {
        const scene = gltf.scene || gltf.scenes?.[0];
        const mesh = scene?.isMesh ? scene : scene?.children?.find(child => child.isMesh);
        if (!mesh) {
          console.warn(`[zone den] ${CAVE_SMALL_GLB_PATH} contained no mesh.`);
          resolve(null);
          return;
        }
        fitCaveUvToTexture(mesh.geometry);
        mesh.geometry.computeBoundingBox();
        _caveTemplate = mesh;
        resolve(mesh);
      }, undefined, error => {
        console.warn(`[zone den] ${CAVE_SMALL_GLB_PATH} failed to load`, error);
        resolve(null);
      });
    });
    return _caveTemplatePromise;
  }

  function caveFacingRotation(facing, rotDegrees) {
    if (Number.isFinite(Number(rotDegrees))) return Number(rotDegrees) * Math.PI / 180;
    switch (String(facing || 'south').toLowerCase()) {
      case 'north': return Math.PI;
      case 'east': return -Math.PI / 2;
      case 'west': return Math.PI / 2;
      default: return 0;
    }
  }

  function buildAnimalDenMeshes(zScene, zGrid, dens, mapId) {
    const denList = Array.isArray(dens) ? dens : [];
    const localeCaves = window.LocaleCaveRuntime?.cavesForZone?.(mapId) || []; // Authored caves are registered from placed localeInstances after wilderness generation.
    if (!denList.length && !localeCaves.length) return;
    Promise.all([loadCaveSmallTemplate(), loadAllAnimalDenEntranceLocales()]).then(([template]) => {
      if (!template) return;
      const box = template.geometry.boundingBox;
      const templateWidth = Math.max(1e-4, box.max.x - box.min.x);
      const templateDepth = Math.max(1e-4, box.max.z - box.min.z);
      const templateSpan = Math.max(templateWidth, templateDepth);
      const group = new THREE.Group();
      group.name = 'animalDenEntrances';
      for (const den of denList) {
        if(window.PuzzleCaveEntrances?.hasPortal?.(mapId,den.id))continue; // Mini-cliff Puzzle Caves use their real authored cliffDoor instead of duplicating the old ground-level den facade.
        const denEntranceLocale = activeAnimalDenEntranceLocale(den); // Full-size or small cliff template this den was placed with.
        const denEntranceObject = denEntranceObjectFromLocale(denEntranceLocale); // Cave-specific visual settings come from that den locale.
        const w = den.w || 1, h = den.h || 1;
        const centerCol = denCenterCol(den), centerRow = den.y + h / 2;
        const elevTier = denFloorTier(zGrid, den);
        const groundY = deps.NORMAL_TOP + elevTier * deps.PLATEAU_UNIT;
        const cavernMapId = window.WildlifeSpawn?.denCavernMapId?.(mapId, den.id) || null;
        const denMotherKind = cavernMapId ? window.CavernGenerator?.pickDenMotherKind?.(cavernMapId) : null;
        const visual = denEntranceObject?.visual || {};
        const familyVariant = denCaveVariantFor(denMotherKind);
        const variant = visual.surface === 'grehlr' ? DEN_CAVE_VARIANTS.grehlr
          : visual.surface === 'default' ? DEN_CAVE_VARIANTS.default
          : familyVariant;
        const [scaleX, scaleY, scaleZ] = denFacadeScale(w, h, templateSpan, visual);
        const sink = Number.isFinite(Number(visual.sink)) ? Number(visual.sink) : DEN_SINK;
        const mesh = template.clone();
        applyCaveSurface(mesh, template, visual.surface, variant);
        mesh.scale.set(scaleX, scaleY, scaleZ);
        mesh.rotation.y = caveFacingRotation(visual.facing, Number.isFinite(Number(denEntranceObject?.rot)) ? denEntranceObject.rot : null);
        mesh.position.set(
          centerCol + (Number(visual.offsetX) || 0),
          groundY + (Number(visual.offsetY) || 0) - sink - box.min.y * scaleY,
          centerRow + denVisualOffsetZ(den, visual.offsetZ)
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.cameraObstacle = true;
        mesh.userData.denEntranceLocaleId = denEntranceLocale?.id || ANIMAL_DEN_ENTRANCE_LOCALE_ID;
        mesh.userData.denEntranceLocaleObjectId = denEntranceObject?.id || null;
        mesh.userData.denId = den.id || null;
        mesh.userData.denCaveEntrance = true;
        mesh.userData.denBaseScaleX = scaleX; // Used by relocation sync to restore the original footprint width.
        mesh.userData.denBaseScaleY = scaleY; // Used by relocation sync to restore the original facade height.
        mesh.userData.denBaseScaleZ = scaleZ; // Used by relocation sync to restore the original footprint depth.
        mesh.userData.denBoxMinY = box.min.y; // Used to keep the cave base grounded while its Y scale changes.
        mesh.userData.denGroundOffsetY = (Number(visual.offsetY) || 0) - sink; // Used to recompute grounded Y at a relocated elevation.
        mesh.userData.denOffsetX = Number(visual.offsetX) || 0; // Used to move this exact cave mesh with the den record.
        mesh.userData.denOffsetZ = Number(visual.offsetZ) || 0; // Used with denOffsetX when the exterior site changes.
        deps.markOutline(mesh);
        group.add(mesh);
        renderDenTemplateFurniture(group, den, zGrid, denEntranceLocale, mapId);
      }
      for (const cave of localeCaves) {
        const w = Math.max(1, Number(cave.w) || 1), h = Math.max(1, Number(cave.h) || 1);
        const centerCol = Number(cave.x) + w / 2, centerRow = Number(cave.y) + h / 2;
        const sampledTier = zGrid?.[Math.floor(centerRow)]?.[Math.floor(centerCol)]?.elevTier || 0; // Center sampling is only a fallback for old/non-terrain-aware cave records.
        const elevTier = cave.floorTier != null && Number.isFinite(Number(cave.floorTier)) ? Number(cave.floorTier) : sampledTier; // Terrain-aware caves sit on their locale floor, not a higher embedded plateau cell under the model center.
        const groundY = deps.NORMAL_TOP + elevTier * deps.PLATEAU_UNIT;
        const visual = cave.visual || {}; // Authored scale/facing controls modify the same normal den cave prop rather than creating a second renderer.
        const variant = visual.surface === 'grehlr' ? DEN_CAVE_VARIANTS.grehlr : DEN_CAVE_VARIANTS.default;
        const authoredScale = Math.max(0.1, Number(visual.scale) || 1); // Legacy uniform cave scale still multiplies all authored axes.
        const baseScale = (Math.min(w, h) / templateSpan) * DEN_SIZE_SCALE * authoredScale; // Shared footprint fit used before facade-only axis overrides.
        const scaleX = baseScale * Math.max(0.1, Number(visual.scaleX) || 1); // Used to widen authored cave mouths without pushing them deeper into cliffs.
        const scaleY = baseScale * Math.max(0.1, Number(visual.scaleY) || 1); // Used to raise authored cave mouths while preserving their ground contact.
        const scaleZ = baseScale * Math.max(0.1, Number(visual.scaleZ) || 1); // Used to keep or independently tune cave depth into the host cliff.
        const mesh = template.clone();
        applyCaveSurface(mesh, template, visual.surface, variant);
        mesh.scale.set(scaleX, scaleY, scaleZ);
        mesh.rotation.y = caveFacingRotation(visual.facing, Number.isFinite(Number(cave.rot)) ? cave.rot : null);
        const sink = Number.isFinite(Number(visual.sink)) ? Number(visual.sink) : DEN_SINK;
        mesh.position.set(
          centerCol + (Number(visual.offsetX) || 0),
          groundY + (Number(visual.offsetY) || 0) - sink - box.min.y * scaleY,
          centerRow + (Number(visual.offsetZ) || 0)
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.cameraObstacle = true;
        mesh.userData.localeCave = true;
        mesh.userData.localeId = cave.localeId || null;
        mesh.userData.localeObjectId = cave.sourceObjectId || cave.id || null;
        if (cave.localeId === BANUBU_LOCALE_ID) {
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map(material => material.clone()) : mesh.material.clone(); // Banubu's alpha must never affect shared den or locale materials.
          _banubuCaveMeshes.set(mapId, mesh); // Rebuilding the same zone replaces its stale facade reference.
        }
        deps.markOutline(mesh);
        group.add(mesh);
      }
      zScene.add(group);
      updateBanubuVisibility(); // Apply daytime invisibility before the first visible frame, not after the next audio tick.
      console.log(`%c[zone:${mapId}] cave entrances built: ${denList.length} animal dens + ${localeCaves.length} locale caves`, 'color:#22c55e;font-weight:bold');
    });
  }

  function syncAnimalDenVisual(zScene, zGrid, den, mapId) {
    if (!zScene || !den) return false;
    const group = zScene.getObjectByName?.('animalDenEntrances');
    if (!group) return false;
    const w = Math.max(1, Number(den.w) || 1); // Used to recenter the cave mesh after relocation.
    const h = Math.max(1, Number(den.h) || 1); // Used with w to sample the relocated footprint's elevation.
    const centerCol = denCenterCol(den);
    const centerRow = Number(den.y) + h / 2;
    const centerTier = denFloorTier(zGrid, den); // Relocated ground tier at the cave's mouth.
    const caveGroundY = deps.NORMAL_TOP + centerTier * deps.PLATEAU_UNIT;
    let changed = false;
    for (const child of group.children || []) {
      if (String(child?.userData?.denId ?? '') !== String(den.id ?? '')) continue;
      if (child.userData.denCaveEntrance) {
        child.position.x = centerCol + (Number(child.userData.denOffsetX) || 0);
        child.position.z = centerRow + denVisualOffsetZ(den, child.userData.denOffsetZ);
        const scaleY = Number(child.userData.denBaseScaleY) || 1; // Restore the authored facade scale and ground height at its new site.
        child.scale.set(Number(child.userData.denBaseScaleX) || 1, scaleY, Number(child.userData.denBaseScaleZ) || 1);
        child.position.y = caveGroundY + (Number(child.userData.denGroundOffsetY) || 0) - (Number(child.userData.denBoxMinY) || 0) * scaleY;
        changed = true;
        continue;
      }
      if (child.userData.denFurnitureRoot) {
        const worldX = Number(den.x) + (Number(child.userData.denOffsetX) || 0); // Preserves each authored entrance prop's den-local X offset.
        const worldZ = Number(den.y) + (Number(child.userData.denOffsetZ) || 0); // Preserves each authored entrance prop's den-local Z offset.
        const row = Math.max(0, Math.min((zGrid?.length || 1) - 1, Math.floor(worldZ)));
        const col = Math.max(0, Math.min((zGrid?.[row]?.length || 1) - 1, Math.floor(worldX)));
        const tier = zGrid?.[row]?.[col]?.elevTier || 0;
        child.position.x = worldX;
        child.position.z = worldZ;
        child.position.y = deps.NORMAL_TOP + tier * deps.PLATEAU_UNIT;
        changed = true;
      }
    }
    if (changed) window.__farmLog?.(`[zone:${mapId}] synced den ${den.id} visual site=(${den.x},${den.y})`, 'wildlife');
    return changed;
  }

  function buildRootTotemMeshes(zScene, zGrid, totems, mapId) {
    if (!totems || !totems.length) return;
    const canonicalRecipe = canonicalRootTotemRecipe();
    if (!window.HOBUNJI_ROOT_TOTEM_CONFIG || !window.RootTotemPlants || !canonicalRecipe || !window.StructuralWrap || !window.FoliageGenerator || !window.DeadzoneBillboard || !window.RootTotemSurfaceStyle || !window.NaturalSurfaceMaterials || !window.LifeTotemFurniture?.build) {
      const missing = [
        !window.HOBUNJI_ROOT_TOTEM_CONFIG && 'HOBUNJI_ROOT_TOTEM_CONFIG',
        !window.NaturalSurfaceMaterials && 'NaturalSurfaceMaterials',
        !window.StructuralWrap && 'StructuralWrap',
        !window.FoliageGenerator && 'FoliageGenerator',
        !window.RootTotemSurfaceStyle && 'RootTotemSurfaceStyle',
        !window.DeadzoneBillboard && 'DeadzoneBillboard',
        !window.RootTotemPlants && 'RootTotemPlants',
        !canonicalRecipe && 'rootTotemConfig.canonicalRecipe',
        !window.LifeTotemFurniture?.build && 'LifeTotemFurniture.build',
      ].filter(Boolean).join(', ');
      console.error(`[zone:${mapId}] root-totem visual dependencies missing: ${missing}; checkpoint data remains valid.`);
      return;
    }

    window.RootTotemPlants.clearDiagnostics();
    const group = new THREE.Group();
    group.name = 'rootTotemWorldVisuals';
    for (const totem of totems) {
      const elevTier = zGrid?.[totem.y]?.[totem.x]?.elevTier || 0;
      const cx = totem.x + 0.5, cz = totem.y + 0.5;
      const hill = window.TerrainPreview?.sampleLocaleElevationTile(zGrid?.[totem.y]?.[totem.x]?.localeElevation, cx, cz) || 0; // Same contour as the terrain and physical support.
      const groundY = deps.surfaceYAtWorld && mapId !== 'farm-mine-respawn' ? deps.surfaceYAtWorld(mapId, cx, cz, zGrid) : deps.NORMAL_TOP + elevTier * deps.PLATEAU_UNIT + hill;
      const worldTotem = window.LifeTotemFurniture.build({ rootTotemPlant: canonicalRecipe, worldRootTotem: true });
      worldTotem.name = 'rootTotemWorldVisual';
      worldTotem.position.set(cx, groundY, cz);
      worldTotem.userData.rootTotemWorldVisual = true;
      worldTotem.userData.rootTotemLocation = { mapId, x: totem.x, y: totem.y };
      worldTotem.userData.canonicalRootTotemRecipe = true;
      group.add(worldTotem);
      const plant = worldTotem.getObjectByName?.('lifeTotemFurniturePlant') || worldTotem;
      window.RootTotemPlants.recordPlacedTotem({ mapId, x: totem.x, y: totem.y, seedU32: canonicalRecipe.seedU32, plant });
    }
    zScene.add(group);
    const message = `root-totem world visuals built: ${totems.length} (configured authored basin + canonical ${canonicalRecipe.sourceTree} recipe)`;
    if (typeof window.__farmLog === 'function') window.__farmLog(`[zone:${mapId}] ${message}`, 'info');
    else console.log(`%c[zone:${mapId}] ${message}`, 'color:#22c55e;font-weight:bold');
    return group;
  }

  // Reuse the exterior GLB and natural cliff finish, but give the room its own
  // geometry because building teardown disposes every geometry it owns.
  async function buildInteriorCaveFacade(plan, locale) {
    const [template, denLocale] = await Promise.all([loadCaveSmallTemplate(), loadAnimalDenEntranceLocale()]);
    if (!template) return null;
    const reference = denEntranceObjectFromLocale(denLocale); // Standard full-size Gar-wolf den, not the smaller cliff fallback.
    if (!reference) return null;
    const visual = reference.visual || {};
    const exitVisual = locale?.objects?.find(o => o.key === 'cave_small')?.visual || {};
    const box = template.geometry.boundingBox;
    if (!box) return null;
    const templateSpan = Math.max(.0001, box.max.x-box.min.x, box.max.z-box.min.z);
    const density = Number(window.WildernessMapGenerator?.generationTileScale) || 2; // Authored source tiles expand before the exterior den is rendered.
    const [sx,sy,sz] = denFacadeScale((Number(reference.w)||3)*density, (Number(reference.h)||3)*density, templateSpan, visual);
    const mesh = template.clone();
    applyCaveSurface(mesh, template, exitVisual.surface || visual.surface || 'cliff', denCaveVariantFor('gar-wolf'));
    mesh.geometry = mesh.geometry.clone();
    mesh.scale.set(sx,sy,sz);
    mesh.rotation.set(0,plan.yaw,0);
    const x = (box.min.x+box.max.x)*.5*sx, z = box.max.z*sz; // Align the inward-facing front, burying all extra depth behind it.
    const cos = Math.cos(plan.yaw), sin = Math.sin(plan.yaw);
    mesh.position.set(plan.frontX-cos*x-sin*z, plan.floor-box.min.y*sy-(Number(exitVisual.sink)||.08), plan.frontZ+sin*x-cos*z);
    mesh.name = 'CavernExitFacade';
    mesh.userData = { cavernExitFacade: true, localeId: 'locale_cavern_exit' };
    mesh.raycast = () => {}; // No new collision or interaction authority.
    return mesh;
  }

  const api = { init, canonicalRootTotemRecipe, loadCavernExitLocale: () => loadAnimalDenEntranceLocale('locale_cavern_exit'), buildInteriorCaveFacade, denFacadeScale, denEntranceLocaleFor: den => activeAnimalDenEntranceLocale(den), denCaveVariantFor, denEntranceCollisionFor, denEntranceCollisionState, denCollisionGeneration, denCollisionDebugSnapshot, loadAnimalDenEntranceLocale, loadAnimalDenEntranceLocaleObject, buildAnimalDenMeshes, syncAnimalDenVisual, buildRootTotemMeshes, updateBanubuVisibility, banubuCaveAlpha };
  Object.defineProperty(api, 'CANONICAL_ROOT_TOTEM_RECIPE', { enumerable: true, get: canonicalRootTotemRecipe });
  window.ZoneDenTotemFeatures = api;
  window.WildernessTerrainCleanup?.install?.(); // The terrain provider already loaded, so cleanup can compose both published APIs now.
})();
