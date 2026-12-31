// Shared interior furniture/fire/floor extensions.
// Loaded immediately after FurnitureVesselRuntime so the normal game and the
// Building Interior Editor use one data path for campfires, bonfires, candle
// flames, and authored per-map floor surfaces.
(() => {
  'use strict';

  if (window.InteriorFireFloorRuntime?.installed) return;

  const THREE = window.THREE; // Used by ambient particle playback and floor material overrides.
  const furniture = window.ProceduralFurniture; // Used to expose campfire/bonfire on the normal furniture visual path.
  const authored = window.AuthoredFurniture; // Used to derive bonfire data and attach authored particle emitters.
  if (!THREE || !furniture?.buildFurnitureGroup || !authored?.load || !authored?.buildGroup) {
    window.InteriorFireFloorRuntime = { installed: false, reason: 'missing THREE/ProceduralFurniture/AuthoredFurniture' };
    return;
  }

  const AMBIENT_FIRE_KEYS = new Set(['campfire', 'bonfire', 'candleTable', 'candleCluster', 'standingLamp', 'hearth', 'wallTorch']); // Used to limit always-on VFX to intentional flame-bearing furniture.
  const FIRE_HAZARD_KEYS = new Set(['campfire', 'bonfire', 'candleTable', 'hearth']); // These fixtures remain ignition sources across procedural and authored builds.
  const AMBIENT_UNATTACHED_TTL_MS = 5000; // Used to discard preview groups that were built but never added to a scene.
  const FIRE_FURNITURE_DEFS = Object.freeze({ // Used to register real placeable decorative furniture definitions before game init.
    campfireFurniture: Object.freeze({
      name: 'Campfire', icon: '🔥', fw: 1, fd: 1, procKey: 'campfire', fireHazard: true, color: 0x6d3e20,
      desc: 'A compact stone-ring campfire using the authored campfire furniture preset.',
    }),
    candleCluster: Object.freeze({
      name: 'Candle Cluster', icon: '🕯️', fw: 1, fd: 1, procKey: 'candleCluster', color: 0xb08d57,
      desc: 'Sixteen candles, tallest at the center, from the candle-table wax and tray.',
    }), // Authored Map Editor decorative key as distinct from placeable furniture item.
    candleClusterFurniture: Object.freeze({
      name: 'Candle Cluster', icon: '🕯️', fw: 1, fd: 1, procKey: 'candleCluster', color: 0xb08d57,
      desc: 'A bundled 1×1 arrangement of sixteen candles, tallest in the center, made from the candle-table candle.',
    }),
    bonfireFurniture: Object.freeze({
      name: 'Bonfire', icon: '🔥', fw: 2, fd: 2, procKey: 'bonfire', fireHazard: true, color: 0x6d3e20,
      desc: 'A two-by-two bonfire derived exactly from the campfire preset at double scale.',
    }),
  });
  const floorConfigCache = new Map(); // mapId -> Promise<floorStyle|null>, used by loaded building scenes.
  const ambientRecords = new Set(); // Holds live always-on emitter controllers so one RAF can update all of them.
  const ambientRecordByGroup = new WeakMap(); // Prevents duplicate emitter controllers when an authored fallback upgrades in place.
  const decoratedData = new WeakSet(); // Prevents duplicate candle emitters when load()/peek() return the same authored object repeatedly.
  const originalAuthoredLoad = authored.load.bind(authored); // Used underneath the bonfire alias and candle emitter augmentation.
  const originalAuthoredPeek = authored.peek?.bind(authored); // Used underneath the synchronous bonfire/candle lookup wrapper.
  const originalFurnitureBuilder = furniture.buildFurnitureGroup; // Used underneath the always-on ambient VFX wrapper.
  let bonfirePromise = null; // Caches the one campfire->bonfire derivation request shared by all bonfire instances.
  let bonfireData = null; // Stores the resolved derived bonfire object for synchronous peek() calls.
  let ambientLastNow = 0; // Stores the previous scheduler timestamp for frame-rate-independent particle updates.
  let ambientSubscriberRegistered = false; // Defers registration only on standalone editor pages where the game scheduler is not installed.
  const AMBIENT_SCHEDULER_ID = 'interior-ambient-vfx'; // Stable scheduler identity for RuntimeFrameScheduler ownership, disposal, and diagnostics.
  let buildingSceneMap = null; // Stores the live game building-scene Map once GridTileAccessors exposes it.
  let lastFloorMapId = null; // Included in the mobile-friendly debug snapshot after a floor style is applied.
  let lastFloorMaterialCount = 0; // Included in debug output so a map can prove its floor meshes were found.
  let lastFloorStretchMeshCount = 0; // Included in debug output so mobile tests can verify one-PNG floor UV stretching actually reached the scene meshes.
  let lastFloorError = null; // Captures the most recent per-map floor config/texture failure without requiring devtools.
  let suppressedFestivalFlames = 0; // Exposed to mobile diagnostics when rain extinguishes outdoor festival fire.
  let lastAmbientKey = null; // Captures the most recently attached ambient-fire furniture key for diagnostics.
  let registeredDefinitions = false; // Reports whether the real campfire/bonfire decorative definitions reached game deps.

  // Empty procedural recipes are intentional: they make the two new keys legal
  // on every existing furniture call site while FurnitureVesselRuntime supplies
  // the authored visual immediately (or upgrades it when the JSON cache resolves).
  if (!Object.prototype.hasOwnProperty.call(furniture.CATALOG || {}, 'campfire')) furniture.CATALOG.campfire = [];
  if (!Object.prototype.hasOwnProperty.call(furniture.CATALOG || {}, 'bonfire')) furniture.CATALOG.bonfire = [];
  if (!Object.prototype.hasOwnProperty.call(furniture.CATALOG || {}, 'candleCluster')) furniture.CATALOG.candleCluster = []; // Legal during authored PNG load; FurnitureVesselRuntime upgrades this placeholder.

  function deepCloneJson(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value)); // Used only for JSON-shaped authored furniture data.
  }

  function scaleFiniteField(target, field, scale) {
    if (Number.isFinite(Number(target?.[field]))) target[field] = Number(target[field]) * scale; // Used by makeBonfireData for spatial fields only.
  }

  function makeBonfireData(campfireData) {
    if (!campfireData) return null;
    const scale = 2; // Used to make the bonfire a true doubled campfire, including its particle trajectories.
    const data = deepCloneJson(campfireData); // Used as the independent authored record returned for the bonfire key.
    data.key = 'bonfire';
    data.derivedFrom = 'campfire';
    data.sourceScale = scale;
    data.footprint = { w: 2, d: 2 };
    for (const part of (data.parts || [])) {
      const transform = part.transform || {}; // Used to double every authored part around the unchanged furniture origin.
      for (const field of ['x', 'y', 'z', 'sx', 'sy', 'sz']) scaleFiniteField(transform, field, scale);
    }
    for (const emitter of (data.particleEmitters || [])) {
      const position = emitter.position || {}; // Used to keep flame/smoke origins proportional to the doubled geometry.
      for (const field of ['x', 'y', 'z']) scaleFiniteField(position, field, scale);
      for (const field of ['radius', 'size', 'speed', 'spread', 'gravity']) scaleFiniteField(emitter, field, scale);
      if (emitter.id) emitter.id = String(emitter.id).replace(/^campfire_/, 'bonfire_');
      if (emitter.name) emitter.name = String(emitter.name).replace(/Campfire/g, 'Bonfire');
    }
    return data;
  }

  function ensureCandleFlame(data) {
    if (!data || decoratedData.has(data)) return data;
    const parts = Array.isArray(data.parts) ? data.parts : []; // Used to find the authored candle body without relying only on one generated part id.
    const candlePart = parts.find(part => part?.id === 'part_msc118d7_7u8jl')
      || parts.find(part => /candle/i.test(String(part?.name || '')) && part?.kind === 'cylinder'); // Used as the parent so the flame follows any table transform.
    if (candlePart) {
      if (!Array.isArray(data.particleEmitters)) data.particleEmitters = [];
      const alreadyHasFlame = data.particleEmitters.some(emitter => emitter?.id === 'candle_table_fire'); // Used to keep the augmentation idempotent.
      if (!alreadyHasFlame) {
        data.particleEmitters.push({
          id: 'candle_table_fire', name: 'Candle Flame', type: 'fire', enabled: true,
          attachedPartId: candlePart.id,
          position: { x: 0, y: 0.14, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
          radius: 0.018, size: 0.055, rate: 16, lifetime: 0.45,
          speed: 0.22, spread: 0.055, gravity: -0.02,
          colorA: '#ffd45a', colorB: '#ff3d12',
        });
      }
    }
    decoratedData.add(data);
    return data;
  }

  function decorateAuthoredData(key, data) {
    if (!data) return null;
    if (key === 'candleTable') return ensureCandleFlame(data);
    return data;
  }

  authored.load = function loadInteriorFireFurniture(key) {
    const normalizedKey = String(key || '').trim(); // Used as the canonical lookup key for aliases and decorators.
    if (normalizedKey === 'bonfire') {
      if (!bonfirePromise) {
        bonfirePromise = Promise.resolve(originalAuthoredLoad('campfire')).then(source => {
          bonfireData = makeBonfireData(source); // Used by the synchronous bonfire peek path after the first load.
          return bonfireData;
        });
      }
      return bonfirePromise;
    }
    return Promise.resolve(originalAuthoredLoad(normalizedKey)).then(data => decorateAuthoredData(normalizedKey, data));
  };

  authored.peek = function peekInteriorFireFurniture(key) {
    const normalizedKey = String(key || '').trim(); // Used as the canonical synchronous lookup key.
    if (normalizedKey === 'bonfire') {
      if (bonfireData) return bonfireData;
      const source = originalAuthoredPeek?.('campfire'); // Used to derive a synchronous bonfire when campfire was already cached before this module loaded.
      if (source) bonfireData = makeBonfireData(source);
      return bonfireData;
    }
    return decorateAuthoredData(normalizedKey, originalAuthoredPeek?.(normalizedKey) || null);
  };

  function disposeAmbientRecord(record) {
    if (!record) return;
    for (const visual of record.visuals || []) visual?.dispose?.();
    ambientRecords.delete(record);
    ambientRecordByGroup.delete(record.group);
  }

  function ambientTick({ timestamp: now }) {
    const dt = Math.min(0.05, Math.max(0, ambientLastNow ? (now - ambientLastNow) / 1000 : 1 / 60)); // Used to keep particle motion stable after tab stalls.
    ambientLastNow = now;
    suppressedFestivalFlames = 0;
    for (const record of [...ambientRecords]) {
      const attached = !!record.group?.parent; // Used to begin playback only after the caller actually places the furniture in a scene.
      if (attached) record.wasAttached = true;
      if (!attached) {
        if (record.wasAttached || now - record.createdAt > AMBIENT_UNATTACHED_TTL_MS) disposeAmbientRecord(record);
        continue;
      }
      // The festival marker is on the placed decor root; actual authored emitter groups may be descendants.
      let weatherOwner = record.group;
      while (weatherOwner && !weatherOwner.userData?.festivalWeatherFire) weatherOwner = weatherOwner.parent;
      const extinguished = !!weatherOwner && window.WeatherFX?.isRaining?.() === true; // The real rain-window state, including developer weather overrides.
      if (extinguished) suppressedFestivalFlames += 1;
      if (weatherOwner?.userData?.mapEditorAux?.light) {
        const light = weatherOwner.userData.mapEditorAux.light; // Restore the authored intensity instead of inventing a different brightness after rain.
        if (!Number.isFinite(weatherOwner.userData.festivalFireLightIntensity)) weatherOwner.userData.festivalFireLightIntensity = light.intensity;
        light.intensity = extinguished ? 0 : weatherOwner.userData.festivalFireLightIntensity;
      }
      for (const visual of record.visuals) visual?.update?.(dt, !extinguished);
    }
    if (!ambientRecords.size) {
      ambientLastNow = 0;
      if (window.RuntimeFrameScheduler?.setEnabled) window.RuntimeFrameScheduler.setEnabled(AMBIENT_SCHEDULER_ID, false); // No live emitters left; tolerate standalone editors without a scheduler.
    }
  }

  function registerAmbientSubscriber() {
    if (ambientSubscriberRegistered) return true;
    if (typeof window.RuntimeFrameScheduler?.register !== 'function') return false; // Interior Editor doesn't always load the game scheduler.
    window.RuntimeFrameScheduler.register(AMBIENT_SCHEDULER_ID, ambientTick, {
      phase: 'post-game',
      owner: 'InteriorFireFloorRuntime',
      description: 'Updates ambient fire/candle particle emitters attached to placed furniture.',
      enabled: false,
    });
    ambientSubscriberRegistered = true;
    return true;
  }

  function ensureAmbientLoop() {
    if (ambientRecords.size && registerAmbientSubscriber()) window.RuntimeFrameScheduler.setEnabled(AMBIENT_SCHEDULER_ID, true);
  }

  registerAmbientSubscriber(); // Regular game script order registers once, unchanged.
  if (!ambientSubscriberRegistered && typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => {
      if (ambientRecords.size) ensureAmbientLoop(); // Recovery when the scheduler becomes available after the furniture module.
      else registerAmbientSubscriber();
    }, { once: true });
  }

  function ambientEmitterTargetsReady(group, emitters) {
    const meshById = group?.userData?.meshById; // Authored part map is installed only after FurnitureVesselRuntime finishes replacing a procedural fallback.
    return emitters.every(emitter => !emitter?.attachedPartId || !!meshById?.get?.(emitter.attachedPartId));
  }

  function instanceCandleClusterBodies(group, parts) {
    // The authored source remains separate/editable in Furniture Author, but gameplay batches matching
    // wax/tin geometries into a handful of static instanced draws instead of 32 draws per 1x1 cluster.
    if (!THREE.InstancedMesh || !group?.userData?.meshById || group.userData.hobunjiCandleClusterInstanced) return false;
    const buckets = new Map(); // Each tint family keeps the actual PNG material from the authored candle-table part.
    for (const part of parts || []) {
      if (!/^cluster_(wax|socket)_\d+$/.test(part.id || '')) continue;
      const mesh = group.userData.meshById.get(part.id);
      if (!mesh?.isMesh || !mesh.geometry || !mesh.material || Array.isArray(mesh.material) || mesh.parent !== group) return false;
      const key = part.id.startsWith('cluster_wax_') ? 'wax:'+(part.materialFillColor || part.color || '') : 'socket';
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(mesh);
    }
    if (!buckets.size) return false;
    const batches = []; // Instance meshes are retained by group disposal; invisible source meshes remain as map/editor part anchors.
    for (const [kind,meshes] of buckets) {
      const first = meshes[0], batch = new THREE.InstancedMesh(first.geometry, first.material, meshes.length);
      batch.name='festival_candle_cluster_'+kind.replace(':','_');
      batch.userData.hobunjiCandleClusterBatch=true;
      for (let index=0;index<meshes.length;index++) {
        meshes[index].updateMatrix?.();
        batch.setMatrixAt(index,meshes[index].matrix);
      }
      batch.instanceMatrix.needsUpdate=true;
      group.add(batch);
      batches.push(batch);
    }
    for (const meshes of buckets.values()) for (const mesh of meshes) mesh.visible=false;
    group.userData.hobunjiCandleClusterInstanced=batches.length; // Copyable Pixel Probe clue: usually four static draws per cluster.
    return true;
  }

  function makeCandleClusterFlames(group, emitters, parts) {
    // Keep the sixteen editable authored wick anchors, but use ONE actual campfire
    // emitter draw call instead of maintaining a second custom candle-flame renderer.
    const sources = new Map((parts || []).map(part => [part.id, part]));
    const tips = emitters.map(emitter => {
      const part = sources.get(emitter.attachedPartId);
      if (!part?.transform) return null;
      const t = part.transform;
      return { x: Number(t.x) || 0, y: (Number(t.y) || 0) + (Number(t.sy) || 0) * .5 + .02, z: Number(t.z) || 0 };
    }).filter(Boolean); // Authored candle geometry remains the single authority for wick placement.
    if (!tips.length) return null;
    const state = { visual: null, disposed: false, source: 'loading-campfire' }; // Async emitter loading must not revive a removed festival cluster.
    Promise.resolve(authored.load('campfire')).then(data => {
      if (state.disposed) return;
      const source = data?.particleEmitters?.find(emitter => emitter?.enabled !== false && emitter.type === 'fire');
      if (!source) {
        state.source = 'missing-campfire-fire';
        window.__farmLog?.('[ambient-fire] canonical campfire emitter not available for candle cluster', 'warn');
        return;
      }
      const candle = emitters.find(emitter => emitter?.enabled !== false && emitter.type === 'fire') || {};
      const flame = deepCloneJson(source); // Never modify the shared authored campfire JSON.
      delete flame.attachedPartId;
      flame.id = 'candle_cluster_campfire_fire';
      flame.name = 'Candle Cluster Campfire Flames';
      flame.position = { x: 0, y: 0, z: 0 };
      flame.emissionOrigins = tips; // AuthoredFurniture samples one of the 16 wicks each spawn with one draw call.
      const scale = Math.max(.12, Math.min(.5, Number(candle.size || .047) / Math.max(.01, Number(source.size) || .19))); // Small candle: resize the same flame, not invent a new particle behavior.
      flame.size = (Number(source.size) || .19) * scale;
      flame.radius = (Number(source.radius) || .13) * scale;
      flame.speed = (Number(source.speed) || .7) * scale;
      flame.spread = (Number(source.spread) || .3) * scale;
      flame.gravity = (Number(source.gravity) || -.05) * scale;
      flame.lifetime = Math.max(.2, (Number(source.lifetime) || .72) * .7);
      flame.rate = Math.max(16, Math.round(tips.length * 3 / flame.lifetime)); // Roughly three live canonical particles per wick, preserving the old cluster's GPU/CPU budget.
      const capacity = Math.ceil(flame.rate * flame.lifetime) + 3; // One draw/particle buffer per cluster, not sixteen per-wick draw calls.
      state.visual = authored.createEmitterVisual(group, flame, capacity);
      state.source = state.visual ? 'authored-campfire' : 'emitter-unavailable';
    }).catch(error => {
      if (state.disposed) return;
      state.source = 'campfire-load-failed';
      window.__farmLog?.('[ambient-fire] candle cluster campfire load failed: ' + String(error?.message || error), 'warn');
    });
    return {
      update(dt, lit) { if (!state.disposed) state.visual?.update?.(dt, lit); },
      dispose() { state.disposed = true; state.visual?.dispose?.(); state.visual = null; },
      debugSnapshot() { return { source: state.source, candleTips: tips.length, batched: true }; },
    };
  }

  function attachWallTorchFlame(anchor) {
    if (!anchor?.add) return null;
    const shared = window.PersistentGroundFire?.attachCampfireFlame; // Game areas already have the canonical campfire-based VFX helper.
    if (typeof shared === 'function') return shared(anchor, { scale: .5, rateScale: .55 });

    // Standalone furniture/interior editors don't load PersistentGroundFire.
    // Build the exact same campfire emitter through AuthoredFurniture instead
    // of silently losing torch flames or resurrecting the old gradient sprite.
    const state = { visual: null, disposed: false, source: 'loading-campfire' }; // Owned by the shared ambient scheduler; disposal invalidates late loads.
    Promise.resolve(authored.load('campfire')).then(data => {
      if (state.disposed) return;
      const source = data?.particleEmitters?.find(emitter => emitter?.type === 'fire' && emitter.enabled !== false);
      if (!source) { state.source = 'missing-campfire-fire'; return; }
      const flame = deepCloneJson(source); // The player's campfire asset is immutable even in editor previews.
      delete flame.attachedPartId;
      flame.id = 'wall_torch_campfire_fire';
      flame.name = 'Wall Torch Campfire Flames';
      flame.position = { x: 0, y: 0, z: 0 };
      for (const field of ['radius', 'size', 'speed', 'spread', 'gravity']) {
        if (Number.isFinite(flame[field])) flame[field] *= .5; // Scaled campfire plume follows the slender handheld torch.
      }
      flame.rate = Math.max(3, Math.round((Number(source.rate) || 38) * .55));
      const capacity = Math.max(8, Math.ceil(flame.rate * (Number(source.lifetime) || .72)) + 3);
      state.visual = authored.createEmitterVisual(anchor, flame, capacity);
      state.visual?.update?.(Math.min(.05, 1 / flame.rate), true); // Standalone editor previews get visible fire even before a scheduler attaches.
      state.source = state.visual ? 'authored-campfire' : 'renderer-unavailable';
    }).catch(error => {
      if (state.disposed) return;
      state.source = 'campfire-load-failed';
      window.__farmLog?.('[ambient-fire] wall torch campfire VFX failed: ' + String(error?.message || error), 'warn');
    });
    return {
      update(dt, lit) { if (!state.disposed) state.visual?.update?.(dt, lit); },
      dispose() { state.disposed = true; state.visual?.dispose?.(); state.visual = null; },
      debugSnapshot() { return { source: state.source, canonicalCampfire: true }; },
    };
  }

  function attachAmbientEmitters(group, data, key) {
    if (!group || !AMBIENT_FIRE_KEYS.has(key) || !authored.createEmitterVisual) return group;
    group.userData = group.userData || {};
    const isWallTorch = key === 'wallTorch'; // Real wall torches own a tilted flame anchor, not a custom gradient sprite.
    const previousRecord = ambientRecordByGroup.get(group); // A furniture upgrade may replace the entire torch sprite/anchor within its live root.
    if (previousRecord) {
      if (!isWallTorch || previousRecord.fireAnchor === group.userData.wallTorchFireAnchor) return group;
      disposeAmbientRecord(previousRecord); // Retire particles on the removed fallback sprite before rebinding to the authored mount.
    }
    const emitters = Array.isArray(data?.particleEmitters)
      ? data.particleEmitters.filter(emitter => emitter?.enabled !== false)
      : []; // Existing authored emitters continue unchanged for every other fixture.
    if (!isWallTorch && !emitters.length) return group;
    if (!isWallTorch && !ambientEmitterTargetsReady(group, emitters)) {
      group.userData.hobunjiAmbientFurnitureVfxPendingKey = key; // Used by the authored-upgrade callback to retry only after attachedPartId meshes exist.
      return group;
    }
    if (key === 'candleCluster') instanceCandleClusterBodies(group, data.parts); // Optimization is limited to these static authored candle parts.
    const wallTorchAnchor = isWallTorch ? group.userData.wallTorchFireAnchor : null; // Set by the shared handheld-torch sprite builder, including house fixtures.
    const visuals = isWallTorch
      ? [wallTorchAnchor && attachWallTorchFlame(wallTorchAnchor)].filter(Boolean)
      : key === 'candleCluster'
        ? [makeCandleClusterFlames(group, emitters, data.parts)].filter(Boolean)
        : emitters.map(emitter => authored.createEmitterVisual(group, emitter)).filter(Boolean); // Every flame now uses the authored campfire emitter rather than a synthetic sprite or a separate point simulator.
    if (isWallTorch && !visuals.length) {
      group.userData.hobunjiAmbientFurnitureVfxPendingKey = key; // Recover on the authored furniture-ready callback if this page loaded the shared fire helper late.
      return group;
    }
    if (!visuals.length) return group;
    const record = { group, visuals, key, fireAnchor: wallTorchAnchor || null, createdAt: performance.now(), wasAttached: false }; // Tracks the actual torch tip so an in-place furniture upgrade cannot keep emitting from a removed anchor.
    ambientRecords.add(record);
    ambientRecordByGroup.set(group, record);
    delete group.userData.hobunjiAmbientFurnitureVfxPendingKey;
    group.userData.hobunjiAmbientFurnitureVfx = true;
    group.userData.hobunjiAmbientFurnitureVfxKey = key;
    lastAmbientKey = key;
    ensureAmbientLoop();
    return group;
  }

  function onAuthoredFurnitureReady(group, data, key) {
    const normalizedKey = String(key || data?.key || '').trim(); // FurnitureVesselRuntime calls this only after replacement meshById has been installed on the live group.
    if (!normalizedKey || !AMBIENT_FIRE_KEYS.has(normalizedKey)) return group;
    return attachAmbientEmitters(group, data, normalizedKey);
  }

  function buildFurnitureWithAmbientVfx(key, baseColor) {
    const normalizedKey = String(key || '').trim(); // Used to decide whether this furniture needs always-on authored VFX.
    const group = originalFurnitureBuilder.call(this, normalizedKey, baseColor); // Used to preserve FurnitureVesselRuntime's normal authored/fallback upgrade path.
    if (!AMBIENT_FIRE_KEYS.has(normalizedKey) || !group) return group;
    if (FIRE_HAZARD_KEYS.has(normalizedKey)) group.userData.fireHazard = true;
    const readyData = authored.peek?.(normalizedKey); // Used to attach immediately when the authored data was already cached.
    if (readyData) attachAmbientEmitters(group, readyData, normalizedKey);
    else Promise.resolve(authored.load(normalizedKey)).then(data => {
      if (data) attachAmbientEmitters(group, data, normalizedKey); // The inner runtime registered its fallback-upgrade callback first, so meshById is ready before this callback runs.
    }).catch(() => {});
    return group;
  }

  if (!originalFurnitureBuilder.__hobunjiAmbientFireWrapped) {
    Object.assign(buildFurnitureWithAmbientVfx, originalFurnitureBuilder);
    buildFurnitureWithAmbientVfx.__hobunjiAmbientFireWrapped = true;
    buildFurnitureWithAmbientVfx.__hobunjiAmbientFireOriginal = originalFurnitureBuilder;
    furniture.buildFurnitureGroup = buildFurnitureWithAmbientVfx;
  }

  function registerFireFurnitureDefinitions(injectedDeps) {
    const defs = injectedDeps?.DECORATIVE_FURNITURE_DEFS; // Used by interior map loading/placement to resolve itemKey footprint and procKey.
    if (!defs) return false;
    for (const [itemKey, definition] of Object.entries(FIRE_FURNITURE_DEFS)) {
      if (!defs[itemKey]) defs[itemKey] = { ...definition };
    }
    const itemDefs = injectedDeps?.ITEM_DEFS; // Used to make the new furniture keys readable/placeable anywhere a furniture inventory item is granted.
    if (itemDefs) {
      for (const [itemKey, definition] of Object.entries(FIRE_FURNITURE_DEFS)) {
        if (!itemKey.endsWith('Furniture') || itemDefs[itemKey]) continue; // Decor-only candleCluster is not a duplicate inventory item.
        itemDefs[itemKey] = {
          icon: definition.icon,
          label: definition.name,
          cat: 'furniture',
          sellPrice: 20 * definition.fw, // Spare placeable fire furniture can be shipped or sold.
          tags: ['Furniture'],
          desc: definition.desc,
        };
      }
    }
    registeredDefinitions = true;
    return true;
  }

  function wrapInitForDefinitions(namespaceName) {
    const namespace = window[namespaceName]; // Used to intercept the normal game dependency injection without reaching into game.js closures.
    if (!namespace?.init || namespace.__hobunjiFireFurnitureDefinitionHook) return false;
    const originalInit = namespace.init; // Used beneath the additive definition registration wrapper.
    namespace.init = function initWithFireFurnitureDefinitions(injectedDeps) {
      registerFireFurnitureDefinitions(injectedDeps);
      return originalInit.call(this, injectedDeps);
    };
    namespace.__hobunjiFireFurnitureDefinitionHook = true;
    return true;
  }

  function normalizeTextureFilename(value) {
    const leaf = String(value || '').trim().replace(/\\/g, '/').split('/').pop(); // Used to keep map-authored floor textures inside assets/textures.
    return leaf && /^[A-Za-z0-9_.-]+\.png$/i.test(leaf) ? leaf : '';
  }

  function normalizeFloorStyle(style) {
    if (!style || typeof style !== 'object') return null;
    const texture = normalizeTextureFilename(style.texture || style.textureFile || style.png); // Used as the safe repo texture filename.
    const tint = /^#[0-9a-f]{6}$/i.test(String(style.tint || '')) ? String(style.tint) : '#ffffff'; // Used as the material color multiplied over the PNG.
    const tilesPerTile = Math.max(0.05, Math.min(64, Number(style.tilesPerTile ?? style.repeat ?? 1) || 1)); // Used as the UV repeat on every 1x1 floor tile when stretchToSurface is false.
    const stretchToSurface = style.stretchToSurface === true; // Used by tent floors to map one PNG across the complete connected floor footprint instead of repeating per tile.
    return { texture, tint, tilesPerTile, stretchToSurface };
  }

  function defaultFloorStyleForWallStyle(wallStyle) {
    if (wallStyle === 'cavern') return { texture: '', tint: '#4a463f', tilesPerTile: 1 };
    if (wallStyle === 'mine') return { texture: 'carved_smooth.png', tint: '#8a8d91', tilesPerTile: 0.42 };
    if (wallStyle === 'canvas') return { texture: 'canvas.png', tint: '#ffffff', tilesPerTile: 1, stretchToSurface: true };
    return { texture: 'boards.png', tint: '#ffffff', tilesPerTile: 1 };
  }

  function textureBase(basePath) {
    const base = String(basePath || 'assets/'); // Used to resolve both game-root and nested-editor texture paths.
    return base.endsWith('/') ? base : base + '/';
  }

  function applyFloorStyleToMaterial(material, style, basePath) {
    if (!material) return material;
    const normalized = normalizeFloorStyle(style); // Used to compare/apply one stable surface signature.
    if (!normalized) return material;
    material.userData = material.userData || {};
    material.userData.hobunjiInteriorFloorMaterial = true;
    const signature = JSON.stringify(normalized); // Used to avoid restarting the same asynchronous texture request every render frame.
    if (material.userData.hobunjiFloorStyleSignature === signature) return material;
    material.userData.hobunjiFloorStyleSignature = signature;
    material.userData.hobunjiFloorStyleRequest = (material.userData.hobunjiFloorStyleRequest || 0) + 1;
    const requestId = material.userData.hobunjiFloorStyleRequest; // Used to reject a stale texture callback after the user changes the floor again.
    material.color?.set?.(normalized.tint);
    if (!normalized.texture) {
      material.map = null;
      material.needsUpdate = true;
      return material;
    }
    const url = textureBase(basePath) + 'textures/' + normalized.texture; // Used as the final safe PNG request path.
    new THREE.TextureLoader().load(url, texture => {
      if (material.userData?.hobunjiFloorStyleRequest !== requestId) {
        texture.dispose?.();
        return;
      }
      texture.wrapS = texture.wrapT = normalized.stretchToSurface ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
      texture.repeat.set(normalized.stretchToSurface ? 1 : normalized.tilesPerTile, normalized.stretchToSurface ? 1 : normalized.tilesPerTile);
      if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
      material.map = texture;
      material.color?.set?.(normalized.tint);
      material.needsUpdate = true;
      material.userData.hobunjiFloorTextureUrl = url;
    }, undefined, error => {
      lastFloorError = `${url}: ${String(error?.message || error || 'texture load failed')}`;
    });
    return material;
  }

  function installFloorMaterialBuilderHook() {
    const builder = window.InteriorSceneBuilder; // Used to tag every future interior floor material for per-map restyling.
    const existingBuilder = builder?.buildFloorMaterial; // Used beneath the additive floorStyle-aware wrapper.
    if (!existingBuilder || existingBuilder.__hobunjiFloorStyleWrapped) return !!existingBuilder;
    function buildFloorMaterialWithStyle(threeArg, wallStyle, basePath, floorStyle, farmNaturalColors) {
      const material = existingBuilder.call(builder, threeArg, wallStyle, basePath, floorStyle, farmNaturalColors); // Preserves all legacy brick/cavern/mine/canvas defaults.
      material.userData = material.userData || {};
      material.userData.hobunjiInteriorFloorMaterial = true;
      material.userData.hobunjiInteriorWallStyle = wallStyle || '';
      const override = floorStyle || window.__hobunjiInteriorFloorStyleOverride; // Used by the Interior Editor before a map is committed to disk.
      if (override) applyFloorStyleToMaterial(material, override, basePath);
      return material;
    }
    Object.assign(buildFloorMaterialWithStyle, existingBuilder);
    buildFloorMaterialWithStyle.__hobunjiFloorStyleWrapped = true;
    buildFloorMaterialWithStyle.__hobunjiFloorStyleOriginal = existingBuilder;
    builder.buildFloorMaterial = buildFloorMaterialWithStyle;
    return true;
  }

  function loadFloorStyleForMap(mapId) {
    const key = String(mapId || '').trim(); // Used as the canonical map filename/cache key.
    if (!/^map_i_[A-Za-z0-9_-]+$/.test(key)) return Promise.resolve(null);
    // Procedural town-mine floors have no authored config/maps file (only the
    // authored map_i_town_mine_safe does); resolve null — the same procedural
    // fallback a 404 produced — without a doomed fetch per floor.
    if (key.startsWith('map_i_town_mine_f_')) return Promise.resolve(null);
    if (floorConfigCache.has(key)) return floorConfigCache.get(key);
    const promise = fetch(`config/maps/${encodeURIComponent(key)}.json`, { cache: 'no-store' }) // Used only after a building scene is created, so it cannot delay scene loading.
      .then(response => response.ok ? response.json() : null)
      .then(map => normalizeFloorStyle(map?.floorStyle))
      .catch(error => {
        lastFloorError = `${key}: ${String(error?.message || error || 'floor config fetch failed')}`;
        return null;
      });
    floorConfigCache.set(key, promise);
    return promise;
  }

  function stretchFloorMeshesToSharedBounds(meshes) {
    const list = Array.from(meshes || []).filter(mesh => mesh?.geometry?.getAttribute?.('position')); // Used as the complete authored floor surface whose tiles must share one 0..1 PNG field.
    if (!list.length) return 0;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity; // Shared surface bounds used to keep neighboring floor tiles in one continuous texture instead of restarting at each tile.
    const point = new THREE.Vector3(); // Reused while reading local geometry vertices in scene/world coordinates.
    for (const mesh of list) {
      mesh.updateMatrixWorld?.(true);
      const position = mesh.geometry.getAttribute('position'); // Source vertices used both for bounds and rewritten UVs.
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
        minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
      }
    }
    const spanX = Math.max(1e-6, maxX - minX); // Prevents division by zero on a one-column floor.
    const spanZ = Math.max(1e-6, maxZ - minZ); // Prevents division by zero on a one-row floor.
    for (const mesh of list) {
      const position = mesh.geometry.getAttribute('position'); // Re-read after bounds are known so each tile receives UVs in the same global floor coordinate system.
      const uv = new Float32Array(position.count * 2); // Replaces BoxGeometry's per-face 0..1 UVs, which were what caused canvas.png to restart on every tile.
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        uv[i * 2] = (point.x - minX) / spanX;
        uv[i * 2 + 1] = (point.z - minZ) / spanZ;
      }
      mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      mesh.geometry.attributes.uv.needsUpdate = true;
      mesh.userData = Object.assign({}, mesh.userData, { hobunjiInteriorFloorSurfaceStretch: 'shared-xz-bounds' });
    }
    return list.length;
  }

  function applyFloorStyleToScene(mapId, sceneRecord) {
    if (!sceneRecord?.scene?.traverse) return Promise.resolve(0);
    return loadFloorStyleForMap(mapId).then(style => {
      if (!style) return 0;
      const materials = new Set(); // Used to apply the texture once even though every floor tile shares the same material.
      const floorMeshes = new Set(); // Used by stretchToSurface floors to place all tile geometries in one shared UV field.
      sceneRecord.scene.traverse(object => {
        let ownsFloorMaterial = false; // Used to avoid treating furniture meshes as part of the floor stretch bounds.
        for (const material of (Array.isArray(object?.material) ? object.material : [object?.material]).filter(Boolean)) {
          if (material.userData?.hobunjiInteriorFloorMaterial) {
            materials.add(material);
            ownsFloorMaterial = true;
          }
        }
        if (ownsFloorMaterial && object?.isMesh && object.geometry) floorMeshes.add(object);
      });
      lastFloorStretchMeshCount = style.stretchToSurface ? stretchFloorMeshesToSharedBounds(floorMeshes) : 0;
      for (const material of materials) applyFloorStyleToMaterial(material, style, 'assets/');
      lastFloorMapId = mapId;
      lastFloorMaterialCount = materials.size;
      window.__farmLog?.(`[interior-floor] ${mapId} texture=${style.texture || 'flat'} tint=${style.tint} repeat=${style.tilesPerTile} stretch=${style.stretchToSurface ? 'surface' : 'tile'} meshes=${lastFloorStretchMeshCount} materials=${materials.size}`);
      return materials.size;
    });
  }

  function hookBuildingSceneMap(map) {
    if (!map?.set || map.__hobunjiFloorStyleSetHook) return false;
    buildingSceneMap = map;
    const originalSet = map.set.bind(map); // Used beneath the per-map floorStyle notification wrapper.
    map.set = function setBuildingSceneWithFloorStyle(mapId, sceneRecord) {
      const result = originalSet(mapId, sceneRecord); // Preserves native Map.set chaining and storage semantics.
      queueMicrotask(() => { applyFloorStyleToScene(mapId, sceneRecord); });
      return result;
    };
    Object.defineProperty(map, '__hobunjiFloorStyleSetHook', { value: true, configurable: true });
    for (const [mapId, sceneRecord] of map.entries()) queueMicrotask(() => { applyFloorStyleToScene(mapId, sceneRecord); });
    return true;
  }

  function wrapGridTileAccessorsInit() {
    const namespace = window.GridTileAccessors; // Used because its existing dependency object exposes the real private _buildingScenes Map by reference.
    if (!namespace?.init || namespace.__hobunjiFloorStyleInitHook) return false;
    const originalInit = namespace.init; // Used beneath the building-scene Map hook.
    namespace.init = function initWithInteriorFloorStyles(injectedDeps) {
      hookBuildingSceneMap(injectedDeps?._buildingScenes);
      return originalInit.call(this, injectedDeps);
    };
    namespace.__hobunjiFloorStyleInitHook = true;
    return true;
  }

  installFloorMaterialBuilderHook();
  wrapInitForDefinitions('FarmPanel');
  wrapInitForDefinitions('FarmEditor');
  wrapGridTileAccessorsInit();

  // The game normally loads every namespace before this companion, but these
  // one-shot retries keep alternate dev pages/load orders from silently missing
  // the additive init hooks without installing a permanent polling loop.
  setTimeout(() => {
    wrapInitForDefinitions('FarmPanel');
    wrapInitForDefinitions('FarmEditor');
    wrapGridTileAccessorsInit();
    installFloorMaterialBuilderHook();
  }, 0);

  function debugSnapshot() {
    return {
      installed: true,
      registeredDefinitions,
      campfireCatalog: Object.prototype.hasOwnProperty.call(furniture.CATALOG || {}, 'campfire'),
      bonfireCatalog: Object.prototype.hasOwnProperty.call(furniture.CATALOG || {}, 'bonfire'),
      bonfireReady: !!bonfireData,
      ambientGroups: ambientRecords.size,
      suppressedFestivalFlames,
      ambientVisuals: [...ambientRecords].reduce((sum, record) => sum + record.visuals.length, 0),
      lastAmbientKey,
      floorBuilderWrapped: !!window.InteriorSceneBuilder?.buildFloorMaterial?.__hobunjiFloorStyleWrapped,
      buildingSceneMapHooked: !!buildingSceneMap?.__hobunjiFloorStyleSetHook,
      floorConfigCacheKeys: [...floorConfigCache.keys()],
      lastFloorMapId,
      lastFloorMaterialCount,
      lastFloorStretchMeshCount,
      lastFloorError,
    };
  }

  window.InteriorFireFloorRuntime = Object.freeze({
    installed: true,
    makeBonfireData,
    ensureCandleFlame,
    onAuthoredFurnitureReady,
    registerFireFurnitureDefinitions,
    normalizeFloorStyle,
    defaultFloorStyleForWallStyle,
    applyFloorStyleToMaterial,
    stretchFloorMeshesToSharedBounds,
    applyFloorStyleToScene,
    debugSnapshot,
  });
  window.__interiorFireFloorDebug = debugSnapshot;
})();
