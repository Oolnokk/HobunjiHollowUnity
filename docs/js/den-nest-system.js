(() => {
  'use strict';

  // Wilderness den teleport (Dev Tools + Wildlife panel) and Den-Mother
  // nest hold-to-take egg/baby interaction. Extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern as its
  // sibling js/dev-spawner.js, which does near-identical zone-teleport
  // work — same deps.playerMesh/toolHolder/reticle* scene-add bundle, same
  // getCurrentArea/setCurrentArea + setCurrentBuildingMapId getter/setter
  // pair for the `let`s reassigned all over game.js's area-transition code.
  //
  // Audited every reference before extracting: player/inventory/_zoneLayouts/
  // _buildingScenes/_denNests are all `const`s only ever mutated in place
  // (never reassigned), so they're passed by direct reference. currentArea
  // and _currentBuildingMapId are the only two `let`s this cluster itself
  // reassigns (inside a scene-transition callback) — threaded as the same
  // setCurrentArea/setCurrentBuildingMapId setters dev-spawner.js already
  // uses. s_showInteractionRaycast/activeAction/actionHeldDown are `let`s
  // reassigned elsewhere but only ever read here, so plain getters suffice.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    window.SkeeriLivestockRegistration?.init?.(injectedDeps); // The ordinary nest collector receives the live Pack and save/HUD callbacks.
  }

  function _addPlayerToScene(toScene) {
    if (!toScene) return;
    toScene.add(deps.playerMesh); toScene.add(deps.playerGroundShadow);
    toScene.add(deps.toolHolder); toScene.add(deps.reticleMesh);
    toScene.add(deps.reticleCircleMesh); toScene.add(deps.reticleRingMesh);
    toScene.add(deps.reticleWavyGroup);
  }

  // Cycles through a zone's dens in a shuffled, non-repeating order (per
  // zone) instead of an independent random pick every press — with only a
  // handful of dens per zone, plain Math.random() made it easy to land on
  // the same 1-2 dens over and over by chance. Reshuffles whenever the den
  // count changes (e.g. after a Tothal Shift), so a full lap always visits
  // every den on the map exactly once before any repeat.
  const _denTeleportCycle = new Map(); // zoneId -> { order: number[], idx: number, length: number }
  function _pickCycledDen(zoneId, dens) {
    let state = _denTeleportCycle.get(zoneId);
    if (!state || state.length !== dens.length) {
      const order = dens.map((_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(window.GameRandom.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      state = { order, idx: 0, length: dens.length };
      _denTeleportCycle.set(zoneId, state);
      window.__farmLog?.(`[wildlife] den teleport cycle rebuilt for ${zoneId}: ${dens.length} dens, order [${order.join(',')}]`, 'wildlife');
    }
    const den = dens[state.order[state.idx]];
    window.__farmLog?.(`[wildlife] den teleport ${zoneId}: picking cycle slot ${state.idx + 1}/${state.order.length} -> den ${den.id}`, 'wildlife');
    state.idx = (state.idx + 1) % state.order.length;
    return den;
  }

  // Dev Tools: warp to a den's mouth on the CURRENT map only — no
  // zone-switching, since the request is specifically "does this map have
  // one" (farm/town/buildings never do; a wilderness zone does once its
  // Tothal Shift has run — see _zoneLayouts' `dens` field).
  function teleportToRandomDen() {
    // Called from inside a den's own cavern (dark, no landmarks, and
    // "no dens on this map" made no sense there since a cavern's own
    // _zoneLayouts entry doesn't exist) — resolve the exterior zone this
    // cavern belongs to (see _denCavernZoneOf) and warp there, landing at a
    // den mouth like the zone-side path below instead of requiring a
    // separate exit step first.
    if (deps._isCavernBuildingArea(deps.getCurrentArea())) {
      const zoneId = window.WildlifeSpawn.denCavernZoneOf(deps.getCurrentArea());
      const dens = zoneId ? deps._zoneLayouts.get(zoneId)?.dens : null;
      if (!zoneId || !dens || !dens.length) {
        deps.showToast("No caves found for this cave's map.", false);
        return;
      }
      const den = _pickCycledDen(zoneId, dens);
      const anchor = den.mouthAnchor || { x: den.x + (den.w || 1) / 2, y: den.y + (den.h || 1) / 2 };
      deps.startSceneTransition(() => {
        const fromScene = deps._buildingScenes.get(deps.getCurrentArea())?.scene || null;
        if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
        deps.setCurrentBuildingMapId(null);
        deps.setCurrentArea(zoneId);
        deps.player.x = (anchor.x + 0.5) * deps.TILE;
        deps.player.y = (anchor.y + 0.5) * deps.TILE;
        deps.player.vx = 0; deps.player.vy = 0;
        deps._snapCameraTarget();
        _addPlayerToScene(deps.buildZoneScene(zoneId, anchor.x, anchor.y)?.scene);
        deps.refreshActionBar();
        deps.showToast(`Teleported to a cave (${dens.length} on this map).`, true);
        deps.closeMenu();
      });
      return;
    }
    const dens = deps._zoneLayouts.get(deps.getCurrentArea())?.dens;
    if (!dens || !dens.length) {
      deps.showToast('No caves on this map.', false);
      return;
    }
    const den = _pickCycledDen(deps.getCurrentArea(), dens);
    const anchor = den.mouthAnchor || { x: den.x + (den.w || 1) / 2, y: den.y + (den.h || 1) / 2 };
    deps.player.x = (anchor.x + 0.5) * deps.TILE;
    deps.player.y = (anchor.y + 0.5) * deps.TILE;
    deps.player.vx = 0; deps.player.vy = 0;
    deps._snapCameraTarget();
    window.WildernessChunks?.primeZone(deps.getCurrentArea(), anchor.x, anchor.y);
    deps.showToast(`Teleported to a cave (${dens.length} on this map).`, true);
    deps.closeMenu();
  }

  // Warps the player straight to a specific den's mouth on its own zone,
  // from anywhere (farm, town, another zone, or inside any
  // building/cavern) — used by the Wildlife panel's per-den Teleport
  // button. Unlike teleportToRandomDen (which only ever targets "whichever
  // map you're currently on"), this always resolves the exact zone the
  // picked den belongs to and does a full scene swap if that's not where
  // the player already is.
  function warpToDenAnchor(zoneId, den) {
    const anchor = den.mouthAnchor || { x: den.x + (den.w || 1) / 2, y: den.y + (den.h || 1) / 2 };
    const land = () => {
      deps.player.x = (anchor.x + 0.5) * deps.TILE;
      deps.player.y = (anchor.y + 0.5) * deps.TILE;
      deps.player.vx = 0; deps.player.vy = 0;
      deps._snapCameraTarget();
      window.WildernessChunks?.primeZone(zoneId, anchor.x, anchor.y);
    };
    if (deps.getCurrentArea() === zoneId) {
      land();
      deps.showToast(`Teleported to den ${den.id}.`, true);
      deps.closeMenu();
      return;
    }
    deps.startSceneTransition(() => {
      const fromScene = deps.getActiveScene();
      if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
      if (deps._isBuildingArea(deps.getCurrentArea())) deps.setCurrentBuildingMapId(null);
      deps.setCurrentArea(zoneId);
      land();
      _addPlayerToScene(deps.buildZoneScene(zoneId, anchor.x, anchor.y)?.scene);
      deps.refreshActionBar();
      deps.showToast(`Teleported to den ${den.id}.`, true);
      deps.closeMenu();
    });
  }

  // ── Den-Mother nests: visible individual eggs/babies ──────────────────
  // `remaining` stays the authoritative persistent clutch count so existing
  // saves, genotype queues, and companion-XP wrappers keep working. The
  // individual world objects below are session-only visual/interaction
  // children whose count mirrors that number.
  const NEST_TAKE_HOLD_S = 5;
  const NEST_CONTENT_ALPHA_THRESHOLD = 16;
  const NEST_CONTENT_MAX_RAY_DISTANCE = 24;
  const NEST_CONTENT_SPACING = 0.22;
  const NEST_EGG_HEIGHT = 0.34;
  const NEST_BABY_BASKET_LIFT = 0.10;
  const COMPACT_NEST_SCALE = 0.48; // Fits the authored 2×2 nest inside a single tile, including its woven rim.
  const NEST_CONTENT_OFFSETS = [
    [0, -0.10], [-0.22, 0.10], [0.22, 0.10], [0, 0.25],
  ];
  const _nestContentStates = new WeakMap(); // Nest -> session-only rendered clutch records used by per-item raycast interaction.
  const _externalNestStates = new Set(); // Room-owned nests provide their native rendered babies and share the normal hold controller.
  const _activeNestContentStates = new Set(); // Enumerable companion to the WeakMap, used to clean scene-local visuals on map/chunk changes.
  const _alphaCanvasCache = new WeakMap(); // Canvas -> cached ImageData used by opaque-pixel ray hits without repeated readback.
  let _nestContentSerial = 0; // Used to give every visible egg/baby a stable session id for hold-target tracking and debug output.
  let _nestTakeHudEl = null, _nestTakeLabelEl = null, _nestTakeFillEl = null;
  let _nestPress = null; // Exact routed world press owning collection progress.
  let _blockedNestPress = null; // Damage, invalid aim or completion cancels this gesture until release.
  let _activeNestContentHoldId = null; // Used to reset the hold if the reticle moves from one clutch member to another.
  let _lastFocusedNestContent = null; // Used by mobile-visible diagnostics and the interaction-ray overlay.
  const _nestContentDebug = {
    furnitureBuilds: 0,
    legacyMarkersReplaced: 0,
    lastChange: 'Individual nest contents ready.',
    renderedNests: 0,
    renderedContents: 0,
    eggContents: 0,
    babyContents: 0,
    pngEggs: 0,
    emojiEggs: 0,
    alphaAccepts: 0,
    alphaRejects: 0,
    babyBuildAttempts: 0,
    babyBuildFailures: 0,
    lastBabyBuildStage: null,
    lastBabyKind: null,
    lastBabyRecordId: null,
    lastFocusedId: null,
    lastFocusedType: null,
    lastFocusedAlpha: null,
    lastError: null,
    lastCollectionItemKey: null, // Last targeted inventory item; shown in Pixel Probe even when its catalog mapping is missing.
    lastCollectionSaveOk: null, // True only after both bag and inherited lineage have been durably committed.
    lastCollectionBagBefore: null, // Count before the last pickup attempt for mobile loss diagnostics.
    lastCollectionBagAfter: null, // Count after the last pickup attempt for mobile loss diagnostics.
  }; // Mobile-friendly summary exposed through DenNestSystem.debugSnapshot().

  function isLegacyCavernNestMarker(marker, nest) {
    const shape = marker?.geometry?.parameters; // Identifies the exact old box at this nest's centre, including cached mesh references.
    return !!marker?.isMesh && marker.material?.color?.getHex?.() === 0x3a2a1a
      && shape?.width === 2 && shape?.height === 0.12 && shape?.depth === 2
      && Math.abs(marker.position.x - nest.col - nest.w / 2) <= 0.01
      && Math.abs(marker.position.z - nest.row - nest.h / 2) <= 0.01;
  }

  function ensureCavernNestFurniture(nest, scene, buildFurniture = deps?.buildFurnitureVisual) {
    if (!nest || !scene) return null;
    if (nest.devArenaTestNest) return nest.mesh || null; // The arena spawner owns and disposes its own test furniture.
    if (nest.mesh?.parent === scene && !isLegacyCavernNestMarker(nest.mesh, nest)) return nest.mesh;
    if (!buildFurniture || performance.now() < (nest._furnitureRetryAt || 0)) return null;
    try {
      const mesh = buildFurniture('nest', 0xc9a227); // Uses the ordinary furniture pipeline, including its hollow-cup fallback and authored upgrade.
      if (!mesh) return null;
      const x = nest.col + nest.w / 2, z = nest.row + nest.h / 2; // Shared nest centre used to place the mesh and recognize old boxes.
      const y = Number.isFinite(nest.floorY) ? nest.floorY : (deps?.activeSurfaceYAtWorld?.(x, z) || 0); // Captured cave floor wins when the scene is being built off-screen.
      mesh.position.set(x, y, z);
      mesh.userData.denNestFurniture = true;
      scene.add(mesh);
      nest.mesh = mesh;
      _nestContentDebug.furnitureBuilds++;
      for (const marker of [...(scene.children || [])]) {
        if (!isLegacyCavernNestMarker(marker, nest)) continue;
        scene.remove(marker);
        marker.geometry?.dispose?.();
        marker.material?.dispose?.();
        _nestContentDebug.legacyMarkersReplaced++;
      }
      _nestContentDebug.lastChange = 'Real cavern nest built directly; existing brown markers are repaired without resetting the clutch.';
      return mesh;
    } catch (error) {
      nest._furnitureRetryAt = performance.now() + 1000;
      _nestContentDebug.lastError = `Nest furniture: ${String(error?.message || error)}`;
      return null;
    }
  }

  function createExteriorNestFurniture(scene, x, worldY, z) {
    if (!scene || typeof deps?.buildFurnitureVisual !== 'function') return null;
    try {
      const mesh = deps.buildFurnitureVisual('nest', 0xc9a227); // The same authored hollow-cup model as Drenkirra, reduced to one ground tile.
      if (!mesh) return null;
      mesh.scale?.multiplyScalar?.(COMPACT_NEST_SCALE);
      mesh.position?.set?.(x, worldY + .02, z);
      mesh.userData = mesh.userData || {};
      mesh.userData.pingdortNestFurniture = true;
      scene.add(mesh);
      return mesh;
    } catch (error) {
      _nestContentDebug.lastError = 'Exterior nest furniture: ' + String(error?.message || error);
      return null;
    }
  }

  function isPlayerNearDenNest(nest) {
    const exactExterior = nest?.exteriorCliffNest === true && Number.isFinite(nest.x) && Number.isFinite(nest.y); // Only displaced Pingdort cups use fractional pixel-space centres.
    const cx = exactExterior ? nest.x : (nest.col + nest.w / 2) * deps.TILE;
    const cy = exactExterior ? nest.y : (nest.row + nest.h / 2) * deps.TILE;
    return Math.hypot(deps.player.x - cx, deps.player.y - cy) <= deps.TILE * 1.6;
  }

  function _itemSpritePath(def) {
    const raw = def?.spritePath || def?.spriteIcon;
    if (!raw) return null;
    if (/^(?:https?:|data:|blob:|\/)/i.test(raw) || raw.includes('/')) return raw;
    return `assets/objectsprites/${raw}`;
  }

  function _makeEmojiCanvas(icon) {
    const canvas = document.createElement('canvas');
    canvas.width = 128; canvas.height = 128;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '96px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    ctx.fillText(icon || '🥚', canvas.width / 2, canvas.height / 2 + 2);
    return canvas;
  }

  function _loadImageCanvas(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        try {
          const width = Math.max(1, image.naturalWidth || image.width || 1);
          const height = Math.max(1, image.naturalHeight || image.height || 1);
          const canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = height;
          canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, width, height);
          resolve(canvas);
        } catch (error) { reject(error); }
      };
      image.onerror = () => reject(new Error(`Failed to load nest item sprite ${src}`));
      image.src = src;
    });
  }

  async function _itemCanvasForNest(nest) {
    const def = deps.ITEM_DEFS?.[nest.itemKey] || {};
    const spritePath = _itemSpritePath(def);
    if (spritePath) {
      try {
        if (Number.isFinite(Number(def.spriteColor)) && window.SpriteRecolor?.getRecoloredCanvas) {
          const recolored = await window.SpriteRecolor.getRecoloredCanvas(
            spritePath, Number(def.spriteColor), def.spriteMode || 'direct');
          if (recolored) return { canvas: recolored, source: 'png' };
        }
        return { canvas: await _loadImageCanvas(spritePath), source: 'png' };
      } catch (error) {
        _nestContentDebug.lastError = String(error?.message || error);
        window.__farmLog?.(`[nest-content] ${nest.itemKey} sprite failed; using emoji fallback: ${_nestContentDebug.lastError}`, 'warn');
      }
    }
    const fallbackIcon = def.icon || deps.itemIconForKey?.(nest.itemKey) || '🥚';
    return { canvas: _makeEmojiCanvas(fallbackIcon), source: 'emoji' };
  }

  function _canvasTexture(canvas) {
    const texture = new THREE.CanvasTexture(canvas);
    if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    else if (THREE.sRGBEncoding !== undefined) texture.encoding = THREE.sRGBEncoding;
    texture.needsUpdate = true;
    return texture;
  }

  function _tagAlphaPlane(mesh, canvas, mirrorX = false) {
    if (!mesh?.userData || !canvas) return;
    mesh.userData.nestContentAlphaCanvas = canvas;
    mesh.userData.nestContentAlphaMirrorX = !!mirrorX;
  }

  function _disposeTextureMaterial(material) {
    if (!material) return;
    const materials = Array.isArray(material) ? material : [material];
    for (const entry of materials) {
      entry?.map?.dispose?.();
      entry?.dispose?.();
    }
  }

  function _disposeContentRecord(record) {
    if (!record || record.disposed) return;
    record.disposed = true;
    record.root?.parent?.remove?.(record.root);
    if (record.avatarRef?.dispose) {
      try { record.avatarRef.dispose(); } catch (_) {}
    } else {
      record.root?.traverse?.(child => {
        child.geometry?.dispose?.();
        _disposeTextureMaterial(child.material);
      });
    }
    for (const texture of record.ownedBabyTextures || []) texture.dispose?.();
    record.ownedBabyTextures = null;
    record.avatarRef = null;
    record.root = null;
    record.hitPlanes = [];
    record.alphaReady = false;
  }

  function _disposeNestContentState(state) {
    if (!state) return;
    for (const record of state.records) _disposeContentRecord(record);
    state.records.length = 0;
    _activeNestContentStates.delete(state);
  }

  function _nestContentState(nest, scene, mode, branch = null) {
    let state = _nestContentStates.get(nest);
    if (!state) {
      state = { nest, scene, mode, branch, records: [] };
      _nestContentStates.set(nest, state);
    } else if (state.scene !== scene) {
      for (const record of state.records) _disposeContentRecord(record);
      state.records.length = 0;
      state.scene = scene;
    }
    _activeNestContentStates.add(state); // A previously disposed session state can be revisited on the same nest object.
    state.mode = mode;
    state.branch = branch;
    state.seen = true;
    return state;
  }

  function _nestBasePosition(state) {
    const nest = state.nest;
    if (state.mode === 'branch' || state.mode === 'exterior') {
      const branch = state.branch;
      const fallbackY = branch ? (Number(branch.baseWorldY || 0) + Number(branch.tipWorldY || 0)) / 2 : 0;
      const y = Number.isFinite(Number(nest.worldY)) ? Number(nest.worldY) : fallbackY;
      return { x: nest.x / deps.TILE, y, z: nest.y / deps.TILE };
    }
    const x = nest.col + nest.w / 2, z = nest.row + nest.h / 2;
    return { x, y: Number.isFinite(nest.floorY) ? nest.floorY : deps.activeSurfaceYAtWorld(x, z), z };
  }

  function _contentOffset(index, count) {
    if (count <= NEST_CONTENT_OFFSETS.length) return NEST_CONTENT_OFFSETS[index] || [0, 0];
    const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
    const radius = NEST_CONTENT_SPACING * Math.max(1, Math.ceil(count / 4));
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  function _layoutNestContent(state) {
    const base = _nestBasePosition(state);
    const count = state.records.length;
    for (let index = 0; index < count; index++) {
      const record = state.records[index];
      if (!record.root) continue;
      const [ox, oz] = _contentOffset(index, count);
      const lift = Number(record.groundLift) || 0.06;
      record.root.position.set(base.x + ox, base.y + lift, base.z + oz);
      if (record.type === 'egg') {
        const playerX = deps.player.x / deps.TILE, playerZ = deps.player.y / deps.TILE;
        record.root.rotation.y = Math.atan2(playerX - record.root.position.x, playerZ - record.root.position.z);
      }
    }
  }

  async function _buildEggContent(state, record) {
    const art = await _itemCanvasForNest(state.nest);
    if (record.disposed || state.scene !== record.scene || !art?.canvas) return;
    const aspect = Math.max(0.2, Math.min(3, art.canvas.width / Math.max(1, art.canvas.height)));
    const width = NEST_EGG_HEIGHT * aspect;
    const geometry = new THREE.PlaneGeometry(width, NEST_EGG_HEIGHT);
    const material = new THREE.MeshBasicMaterial({
      map: _canvasTexture(art.canvas), color: 0xffffff, transparent: true,
      alphaTest: NEST_CONTENT_ALPHA_THRESHOLD / 255, side: THREE.DoubleSide, depthWrite: true,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `nest_${record.id}_egg`;
    mesh.castShadow = false; mesh.receiveShadow = false;
    _tagAlphaPlane(mesh, art.canvas, false);
    record.root = mesh;
    record.hitPlanes = [mesh];
    record.alphaSource = art.canvas;
    record.artSource = art.source;
    record.groundLift = NEST_EGG_HEIGHT / 2 + 0.035;
    state.scene.add(mesh);
    if (art.source === 'png') _nestContentDebug.pngEggs++;
    else _nestContentDebug.emojiEggs++;
    _layoutNestContent(state);
  }

  function _babyKindForNest(nest) {
    const configuredKind = window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds?.[nest.itemKey]; // Preferred canonical item -> animal mapping shared with FarmAnimals.
    if (configuredKind) return configuredKind;
    const compactItemKey = String(nest.itemKey || '').toLowerCase().replace(/[^a-z0-9]/g, ''); // Used only as a forward-compatible fallback for newly authored live-birth item keys.
    return Object.keys(window.CreatureGeneticsRender?.SPECIES || {}).find(kind => {
      const compactKind = String(kind).toLowerCase().replace(/[^a-z0-9]/g, '');
      return compactKind.length >= 4 && compactItemKey.includes(compactKind);
    }) || null;
  }

  function _applyBabyGenotypeCanvas(record, canvas) {
    if (!record?.root || !canvas) return false;
    const front = _canvasTexture(canvas);
    const back = _canvasTexture(canvas);
    back.wrapS = THREE.RepeatWrapping; back.repeat.set(-1, 1); back.offset.set(1, 0);
    const hitPlanes = [];
    record.root.traverse(child => {
      if (!child?.material) return;
      const name = String(child.name || '');
      if (name.endsWith('_front_plane')) {
        // The avatar owns its shared source textures; never dispose them during a frame swap.
        child.material.map = front;
        child.material.needsUpdate = true;
        _tagAlphaPlane(child, canvas, false);
        hitPlanes.push(child);
      } else if (name.endsWith('_back_plane')) {
        child.material.map = window.PNGPlaneAvatar?.backMapFor?.(child.material, { front, back }) || back;
        child.material.needsUpdate = true;
        _tagAlphaPlane(child, canvas, true);
        hitPlanes.push(child);
      }
    });
    record.alphaSource = canvas;
    record.ownedBabyTextures = [front, back]; // Record-owned generated maps are released once at removal.
    record.hitPlanes = hitPlanes;
    record.alphaReady = hitPlanes.length > 0;
    if (record.alphaReady) record.avatarRef?.setAnimalSpriteWarp?.(window.BabyAnimalHeadWarp?.rigWarpForCanvas?.(canvas));
    if (!record.alphaReady) {
      front.dispose?.(); back.dispose?.(); record.ownedBabyTextures = null;
      _nestContentDebug.lastError = `Baby ${record.id} had no front/back sprite planes to target.`;
      return false;
    }
    return true;
  }

  function _babyBuildFailure(record, stage, error) {
    const message = String(error?.message || error || 'Unknown baby-render failure');
    record.building = false;
    record.retryAt = performance.now() + 750;
    record.buildStage = `failed:${stage}`;
    _nestContentDebug.babyBuildFailures++;
    _nestContentDebug.lastBabyBuildStage = record.buildStage;
    _nestContentDebug.lastBabyKind = record.kind || null;
    _nestContentDebug.lastBabyRecordId = record.id;
    _nestContentDebug.lastError = message;
    window.__farmLog?.(`[nest-content] baby build failed stage=${stage} id=${record.id} kind=${record.kind || 'unknown'}: ${message}`, 'error');
  }

  async function _buildBabyContent(state, record) {
    if (record.disposed || record.root || record.building) return;
    record.building = true;
    record.buildStage = 'resolve';
    _nestContentDebug.babyBuildAttempts++;
    _nestContentDebug.lastBabyBuildStage = record.buildStage;
    _nestContentDebug.lastBabyRecordId = record.id;
    let avatarRef = null;
    try {
      const nest = state.nest;
      const kind = _babyKindForNest(nest);
      record.kind = kind;
      _nestContentDebug.lastBabyKind = kind;
      const renderer = window.CreatureGeneticsRender;
      const avatarApi = window.PNGPlaneAvatar;
      const idleUrl = renderer?.SPECIES?.[kind]?.base?.idle;
      if (!kind || !renderer || !avatarApi?.buildAnimalPlaneAvatarModel || !idleUrl) {
        record.building = false;
        record.retryAt = performance.now() + 500;
        record.buildStage = 'waiting-metadata';
        _nestContentDebug.lastBabyBuildStage = record.buildStage;
        _nestContentDebug.lastError = `Waiting for nursery renderer metadata for ${nest.itemKey} (kind=${kind || 'unresolved'}).`;
        return;
      }

      const placementScale = Number(record.placement?.sizeMultiplier) || 1; // External compact nests scale the baby geometry and its targeting planes together.
      const babyScale = (Number(window.LivestockNursery?.constants?.BABY_SCALE)
        || Number(window.BARN_INCUBATOR_CONFIG?.visuals?.babyScale) || 0.3125) * placementScale;
      const external = !!state.layoutBaby; // External broods need identical permanent render and raycast transforms.
      const sleepScaleY = external ? (Number(window.AnimalSleepPresentation?.SLEEP_SCALE_Y) || .75)
        : (Number(window.BARN_INCUBATOR_CONFIG?.visuals?.sleepScaleY) || 0.5);
      const speciesDef = deps?.CREATURE_DB?.[kind] || {};
      const configuredWidths = window.SCRATCHBONES_CONFIG?.game?.livestock?.animalWidths || {};
      const adultWidth = kind === 'uumkaoii' ? 1.275 * (600 / 1375) / (451 / 641) : (Number(configuredWidths[kind]) || 1.7); // Match the corrected standing adult rather than using a wider baby.
      const spriteAspect = Number(speciesDef.spriteAspect) || (kind === 'uumkaoii' ? 451 / 641 : 600 / 1375);
      const sizeScale = window.CreatureGenetics?.creatureSizeScale?.(kind, nest.genotype) || { x: 1, y: 1 };
      const modelWidth = adultWidth * babyScale;
      const modelHeight = adultWidth * spriteAspect * babyScale;

      record.buildStage = 'avatar';
      _nestContentDebug.lastBabyBuildStage = record.buildStage;
      avatarRef = avatarApi.buildAnimalPlaneAvatarModel(THREE, idleUrl, {
        modelWidth, modelHeight, name: `${external ? 'external_nest_baby_' : 'nest_sleep_'}${record.id}`, creatureId: kind,
        headRig: renderer.headRigForKind?.(kind) || undefined,
      });
      if (!avatarRef?.group || record.disposed || state.scene !== record.scene) {
        record.building = false;
        record.retryAt = performance.now() + 500;
        record.buildStage = 'avatar-unavailable';
        _nestContentDebug.lastBabyBuildStage = record.buildStage;
        try { avatarRef?.dispose?.(); } catch (_) {}
        return;
      }

      record.buildStage = 'place';
      _nestContentDebug.lastBabyBuildStage = record.buildStage;
      window.CreatureGenetics?.applyCreatureBillboardScale?.(avatarRef.group, sizeScale);
      avatarRef.group.scale.y *= sleepScaleY;
      const authoredGroundOffset = window.CreatureGenetics?.creatureGroundOffset?.(kind, nest.genotype);
      const uprightGroundLift = Number.isFinite(authoredGroundOffset)
        ? Math.max(0.03, authoredGroundOffset * babyScale)
        : Math.max(0.03, modelHeight * (Number(sizeScale.y) || 1) / 2);
      record.root = avatarRef.group;
      record.avatarRef = avatarRef;
      record.groundLift = Math.max(0.02, uprightGroundLift * sleepScaleY) + NEST_BABY_BASKET_LIFT;
      record.root.rotation.y = (record.serial % 4) * Math.PI / 2;
      state.scene.add(record.root);
      if (state.layoutBaby) state.layoutBaby(record);
      else _layoutNestContent(state);

      record.buildStage = 'compose';
      _nestContentDebug.lastBabyBuildStage = record.buildStage;
      let canvas = null;
      try {
        const sleep = window.AnimalSleepPresentation; // Use the same authored sleeping frame as the incubator.
        if (external && kind === 'skeeri' && window.SkeeriRuins?.composeNestSleepFrame) {
          const frame = sleep?.frameDescriptor?.(kind, speciesDef, true)?.frame || 'run2';
          // Cache the exact brood palette's native artwork once per brood; no extra live rig or per-frame composition.
          state.sleepCanvasPromise ||= Promise.resolve(window.SkeeriRuins.composeNestSleepFrame(nest.palette, frame))
            .catch(error => { state.sleepCanvasPromise = null; throw error; });
          canvas = await state.sleepCanvasPromise;
        } else canvas = await (sleep?.composeStaticFrame?.(external ? null : record.root, kind, nest.genotype, true)
          || renderer.composeFrame(kind, 'idle', nest.genotype, false));
      } catch (composeError) {
        if (external) throw composeError; // Never mark an uncolored/eyeless external baby collectible; retry after assets load.
        _nestContentDebug.lastError = String(composeError?.message || composeError);
        window.__farmLog?.(`[nest-content] baby genotype compose failed for ${kind}; using raw idle art: ${_nestContentDebug.lastError}`, 'warn');
      }
      if (!canvas) {
        if (external) throw new Error('External sleeping baby artwork unavailable');
        record.buildStage = 'fallback-art';
        _nestContentDebug.lastBabyBuildStage = record.buildStage;
        canvas = await _loadImageCanvas(idleUrl);
      }
      if (record.disposed || state.scene !== record.scene) return;
      await window.BabyAnimalHeadWarp?.ensureIdleMask?.(kind, canvas); // Both composed and fallback art here were requested in idle pose.
      if (record.disposed || state.scene !== record.scene) return;
      canvas = window.BabyAnimalHeadWarp?.applyToCanvas(canvas, kind) || canvas; // Runs after closed-eye/run2 selection or fallback art, leaving adult textures untouched.

      record.buildStage = 'target-planes';
      _nestContentDebug.lastBabyBuildStage = record.buildStage;
      if (!_applyBabyGenotypeCanvas(record, canvas)) throw new Error(_nestContentDebug.lastError || 'Baby sprite planes were not targetable.');
      if (external) window.AnimalSleepPresentation?.forceHeadDown?.(avatarRef); // Permanent pose matches alpha rays; no pre-render map or transform swap.
      record.buildStage = 'ready';
      record.building = false;
      record.retryAt = 0;
      _nestContentDebug.lastBabyBuildStage = record.buildStage;
      _nestContentDebug.lastError = null;
    } catch (error) {
      if (record.disposed) return; // Async work may finish after a floor has been unloaded.
      if (record.root && record.avatarRef === avatarRef) {
        record.root.parent?.remove?.(record.root);
        try { avatarRef?.dispose?.(); } catch (_) {}
        for (const texture of record.ownedBabyTextures || []) texture.dispose?.();
        record.ownedBabyTextures = null;
        record.root = null;
        record.avatarRef = null;
        record.hitPlanes = [];
        record.alphaReady = false;
      }
      _babyBuildFailure(record, record.buildStage || 'unknown', error);
    }
  }

  // External brood owners supply only placements and genes; use the same sleeping
  // frame, head warp, scale and alpha-target builder as every other nest baby.
  function mountExternalSleepingBabies(nest, parent, placements, resolveGenotype) {
    let disposed = false, nextRetryAt = Infinity; // Only pending/failed builds need a retry tick.
    const state = { nest, scene: parent, mode: 'external', records: nest.records,
      layoutBaby(record) {
        record.root.position.set(...record.placement.position);
        record.root.rotation.y = record.placement.yaw;
      } };
    function tally() {
      nest.loaded = nest.records.filter(record => record.alphaReady && !record.disposed).length;
    }
    function build(record) {
      if (disposed || record.disposed || record.building || record.root) return;
      if (!nest.genotype && resolveGenotype) {
        try { nest.genotype = resolveGenotype(); }
        catch (error) { _babyBuildFailure(record, 'genotype', error); nextRetryAt = Math.min(nextRetryAt, record.retryAt); return; }
      }
      if (resolveGenotype && !nest.genotype) {
        record.retryAt = performance.now() + 500;
        nextRetryAt = Math.min(nextRetryAt, record.retryAt);
        return;
      }
      Promise.resolve(_buildBabyContent(state, record)).finally(() => {
        if (disposed || record.disposed) return;
        tally();
        if (!record.root) nextRetryAt = Math.min(nextRetryAt, record.retryAt || performance.now() + 500);
      });
    }
    for (const placement of placements) {
      const record = { id: placement.id, serial: ++_nestContentSerial, type: 'baby',
        scene: parent, placement, root: null, hitPlanes: [], disposed: false,
        alphaReady: false, building: false, buildStage: 'queued', retryAt: 0 };
      nest.records.push(record);
      build(record);
    }
    return {
      tick() {
        if (disposed || nextRetryAt === Infinity) return;
        const now = performance.now();
        if (now < nextRetryAt) return;
        nextRetryAt = Infinity;
        for (const record of nest.records) {
          if (record.disposed || record.root || record.building) continue;
          if (record.retryAt > now) nextRetryAt = Math.min(nextRetryAt, record.retryAt);
          else build(record);
        }
      },
      remove(record) { _disposeContentRecord(record); tally(); },
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const record of nest.records) _disposeContentRecord(record);
        tally();
      },
    };
  }

  function _queueBabyBuild(state, record) {
    Promise.resolve(_buildBabyContent(state, record)).catch(error => {
      _babyBuildFailure(record, record.buildStage || 'promise', error);
    });
  }

  function _createContentRecord(state) {
    const serial = ++_nestContentSerial;
    const type = state.nest.liveBirth ? 'baby' : 'egg';
    const record = {
      id: `${state.nest.id || deps.getCurrentArea()}:${type}:${serial}`,
      serial,
      type,
      scene: state.scene,
      root: null,
      hitPlanes: [],
      disposed: false,
      alphaReady: type === 'egg',
      building: false,
      buildStage: type === 'baby' ? 'queued' : 'egg',
      retryAt: 0,
      groundLift: 0.06,
    }; // Session object backing exactly one visible/collectible clutch member.
    state.records.push(record);
    if (type === 'baby') {
      _nestContentDebug.babyContents++;
      _queueBabyBuild(state, record);
    } else {
      _nestContentDebug.eggContents++;
      _buildEggContent(state, record);
    }
    return record;
  }

  function _removeContentRecord(state, record) {
    const index = state.records.indexOf(record);
    if (index >= 0) state.records.splice(index, 1);
    if(state.mode==='external'){state.nest.removeContent(record);return;}
    _disposeContentRecord(record);
    _layoutNestContent(state);
  }

  function _syncOneNest(nest, scene, mode, branch = null) {
    if (!nest || !scene) return null;
    const state = _nestContentState(nest, scene, mode, branch);
    const targetCount = Math.max(0, Math.floor(Number(nest.remaining) || 0));
    while (state.records.length > targetCount) _disposeContentRecord(state.records.pop());
    while (state.records.length < targetCount) _createContentRecord(state);
    for (const record of state.records) {
      if (record.type === 'baby' && !record.root && !record.disposed && !record.building
        && performance.now() >= (Number(record.retryAt) || 0)) _queueBabyBuild(state, record);
    }
    _layoutNestContent(state);
    return state;
  }

  function _syncCurrentNestContents() {
    const activeScene = deps.getActiveScene?.() || null;
    for (const state of _activeNestContentStates) state.seen = false;

    const area = deps.getCurrentArea();
    const cavernNest = deps._denNests.get(area);
    if (cavernNest && activeScene) {
      ensureCavernNestFurniture(cavernNest, activeScene);
      _syncOneNest(cavernNest, activeScene, 'cavern');
    }

    const branches = window.ClimbSystem?.debugBranchesFor?.(area) || [];
    for (const branch of branches) {
      const nest = branch?.nest;
      const nestScene = nest?.mesh?.parent || null;
      if (nest && nestScene) _syncOneNest(nest, nestScene, 'branch', branch);
    }

    // Surface nests use the same egg imagery, aiming and 5-second hold as cavern and branch nests.
    for (const nest of window.PingdortFlocks?.nestRecords?.(area) || []) {
      if (nest.mesh?.parent === activeScene) _syncOneNest(nest, activeScene, 'exterior');
    }
    for (const state of [..._activeNestContentStates]) {
      if (!state.seen || !state.scene || (state.mode !== 'branch' && state.scene !== activeScene)) _disposeNestContentState(state);
    }
  }

  // Only ever read via debugSnapshot() (which calls _syncCurrentNestContents
  // itself right before this), so this tally is computed on demand there
  // instead of every frame inside the per-frame sync above.
  function _tallyNestContentDebugCounts() {
    let renderedNests = 0, renderedContents = 0, eggContents = 0, babyContents = 0, pngEggs = 0, emojiEggs = 0;
    for (const state of [..._activeNestContentStates,..._externalNestStates]) {
      const live = state.records.filter(record => !record.disposed && record.root);
      if (live.length) renderedNests++;
      renderedContents += live.length;
      for (const record of live) {
        if (record.type === 'baby') babyContents++;
        else {
          eggContents++;
          if (record.artSource === 'png') pngEggs++;
          else if (record.artSource === 'emoji') emojiEggs++;
        }
      }
    }
    Object.assign(_nestContentDebug, { renderedNests, renderedContents, eggContents, babyContents, pngEggs, emojiEggs });
  }

  function _alphaDataForCanvas(canvas) {
    if (!canvas || typeof canvas !== 'object') return null;
    const cached = _alphaCanvasCache.get(canvas);
    if (cached && cached.width === canvas.width && cached.height === canvas.height) return cached;
    try {
      const ctx = canvas.getContext?.('2d', { willReadFrequently: true });
      if (!ctx) return null;
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const record = { width: canvas.width, height: canvas.height, data: image.data };
      _alphaCanvasCache.set(canvas, record);
      return record;
    } catch (error) {
      _nestContentDebug.lastError = String(error?.message || error);
      return null;
    }
  }

  function _alphaAtIntersection(hit) {
    const object = hit?.object;
    const canvas = object?.userData?.nestContentAlphaCanvas;
    const uv = hit?.uv;
    if (!canvas || !uv) return null;
    const image = _alphaDataForCanvas(canvas);
    if (!image?.data?.length) return null;
    let u = Math.max(0, Math.min(1, Number(uv.x) || 0));
    const v = Math.max(0, Math.min(1, Number(uv.y) || 0));
    if (object.userData.nestContentAlphaMirrorX) u = 1 - u;
    const x = Math.min(image.width - 1, Math.max(0, Math.floor(u * image.width)));
    const y = Math.min(image.height - 1, Math.max(0, Math.floor((1 - v) * image.height)));
    return image.data[(y * image.width + x) * 4 + 3];
  }

  let nestContentRaycaster = null; // Reuse a normalized camera ray across eligible individual nest contents.
  function _interactionRaycaster() {
    const ray = window.InteractionTargeting.geometryReady()
      ? window.InteractionTargeting.getRay()
      : (deps.currentPlayerInteractionRay?.() || deps.getPlayerInteractionRay?.() || deps.getPlayerAimRay?.());
    nestContentRaycaster = window.InteractionTargeting.raycasterFor(ray, NEST_CONTENT_MAX_RAY_DISTANCE, nestContentRaycaster);
    return nestContentRaycaster;
  }

  function _nearestOpaqueContent(state) {
    if (!state?.records?.length) return null;
    const raycaster = _interactionRaycaster();
    if (!raycaster) return null;
    const targeting = window.InteractionTargeting;
    const focused = targeting.nearestMeshHit(state.records, record => {
      if (!record.root || record.disposed || (record.type === 'baby' && !record.alphaReady)) return null;
      const hitPlanes = (record.hitPlanes || []).filter(plane => plane?.parent && plane.visible !== false);
      if (!hitPlanes.length) return null;
      record.root.updateWorldMatrix?.(true, true);
      try {
        return raycaster.intersectObjects(hitPlanes, false);
      } catch (error) {
        _nestContentDebug.lastError = `Nest ${record.type} raycast failed (${record.id}): ${String(error?.message || error)}`;
        window.__farmLog?.(`[nest-content] ${_nestContentDebug.lastError}`, 'error');
        return null;
      }
    }, hit => {
      const alpha = _alphaAtIntersection(hit);
      if (alpha == null) return false;
      if (alpha < NEST_CONTENT_ALPHA_THRESHOLD) {
        _nestContentDebug.alphaRejects++;
        return false;
      }
      _nestContentDebug.alphaAccepts++;
      hit.nestAlpha = alpha; // Preserve the accepted PNG pixel for the existing mobile debug snapshot.
      return true;
    });
    let best = focused ? {record:focused.candidate,hit:focused.hit,alpha:focused.hit.nestAlpha} : null;
    if (!best && state.mode === 'exterior' && raycaster.ray) {
      // Small Pingdort egg pixels can miss the reticle even while the player aims at the nest cup.
      // Only extend exterior egg aiming; nearby/same-elevation checks still run before this method.
      const origin=raycaster.ray.origin,direction=raycaster.ray.direction;
      for (const record of state.records) {
        if (record.type !== 'egg' || !record.root || record.disposed || !record.alphaReady) continue;
        const center=record.root.position;
        const dx=center.x-origin.x,dy=center.y-origin.y,dz=center.z-origin.z;
        const distance=dx*direction.x+dy*direction.y+dz*direction.z;
        if (distance<.5 || distance>NEST_CONTENT_MAX_RAY_DISTANCE) continue;
        const missSq=dx*dx+dy*dy+dz*dz-distance*distance;
        if (missSq>.42*.42) continue;
        if (!best || distance<best.hit.distance) best={record,hit:{distance,point:center},alpha:255,assisted:true};
      }
    }
    if (!best) return null;
    if (state.mode === 'external' && !targeting.meshSightClear(raycaster,best.hit,best.record.root)) return null;
    if (targeting.hostilePrecedes({distanceWorld:best.hit.distance},NEST_CONTENT_MAX_RAY_DISTANCE)) return null;
    return best;
  }

  function _focusNestState(state) {
    const opaque = _nearestOpaqueContent(state);
    if (!opaque) return null;
    const { record, hit, alpha } = opaque;
    const candidate = {
      type: 'nest-content', id: record.id, data: state.nest,
      box: new THREE.Box3().setFromObject(record.root),
    };
    const focus = { candidate, point: hit.point, distanceWorld: hit.distance };
    window.DebugHitboxes?.noteInteractionFocus?.(focus);
    _lastFocusedNestContent = { nest: state.nest, state, record, hit };
    _nestContentDebug.lastFocusedId = record.id;
    _nestContentDebug.lastFocusedType = record.type;
    _nestContentDebug.lastFocusedAlpha = alpha;
    _nestContentDebug.lastFocusedAssisted = !!opaque.assisted; // Existing mobile debug snapshot exposes fallback selections.
    return _lastFocusedNestContent;
  }

  function registerExternalNest(nest) {
    const state={nest,mode:'external',records:nest.records}; // The room owns placement, disposal and the persistent count.
    _externalNestStates.add(state);
    return ()=>_externalNestStates.delete(state);
  }

  function externalNestSnapshot() {
    return Array.from(_externalNestStates,({nest,records})=>({
      id:nest.id,areaId:nest.areaId,remaining:nest.remaining,liveBirth:nest.liveBirth,itemKey:nest.itemKey,
      available:nest.available(),ready:records.filter(r=>r.alphaReady&&!r.disposed&&r.root?.parent).length,
      holdSeconds:NEST_TAKE_HOLD_S,
    })); // Read-only mobile/CI diagnostic; no traversal or allocation in the movement loop.
  }

  function _currentAimedNestContent() {
    _syncCurrentNestContents();
    _lastFocusedNestContent = null;
    _nestContentDebug.lastFocusedId = null;
    _nestContentDebug.lastFocusedType = null;
    _nestContentDebug.lastFocusedAlpha = null;
    _nestContentDebug.lastFocusedAssisted = false;

    for(const state of _externalNestStates){
      if(state.nest.areaId!==deps.getCurrentArea()||state.nest.remaining<=0||!state.nest.available())continue;
      const focused=_focusNestState(state);
      if(focused)return focused;
    }

    const branch = deps.player?.onBranch;
    const branchNest = branch?.nest;
    if (branchNest && branchNest.remaining > 0 && branchNest.areaId === deps.getCurrentArea()
      && Math.hypot(deps.player.x - branchNest.x, deps.player.y - branchNest.y) <= deps.TILE * 1.6) {
      const branchState = _nestContentStates.get(branchNest);
      const focused = _focusNestState(branchState);
      if (focused) return focused;
    }

    const cavernNest = deps._denNests.get(deps.getCurrentArea());
    if (cavernNest && cavernNest.remaining > 0 && isPlayerNearDenNest(cavernNest)) {
      return _focusNestState(_nestContentStates.get(cavernNest));
    }
    const actualFeet = deps.player?.physicalFeetY; // May be null while not airborne; null must not be interpreted as ground elevation 0.
    const feetY = typeof actualFeet === 'number' && Number.isFinite(actualFeet) ? actualFeet
      : Number(deps.playerMesh?.position?.y); // Stable player rig elevation is the grounded fallback for elevated nests.
    for (const nest of window.PingdortFlocks?.nestRecords?.(deps.getCurrentArea()) || []) {
      if (nest.remaining <= 0 || !nest.mesh?.parent || !isPlayerNearDenNest(nest)) continue;
      if (Number.isFinite(feetY) && Math.abs(feetY - Number(nest.worldY)) > 1.25) continue;
      const focused = _focusNestState(_nestContentStates.get(nest));
      if (focused) return focused;
    }
    return null;
  }

  function aimedCavernNest(nest) {
    if (!nest || nest.remaining <= 0 || !isPlayerNearDenNest(nest)) return null;
    _syncCurrentNestContents();
    return _focusNestState(_nestContentStates.get(nest))?.nest || null;
  }

  function currentAimedNest() {
    return _currentAimedNestContent()?.nest || null;
  }

  function getFocusedContentId() { return _lastFocusedNestContent?.record?.id || null; } // The prompt already resolved the precise egg/baby; no second raycast.

  function interruptNestHold() {
    const press = window.GameplayInputRouter?.getWorldContextPress?.('nest_take');
    if (press) _blockedNestPress = press;
    if (deps) { deps.setNestHoldT(0); deps.player._nestTakeActive = false; }
  }

  function refreshInteractionFocusDebug() {
    if (!deps.getShowInteractionRaycast()) return;
    // Match computeActionButtons priority: an opaque egg/baby pixel owns the
    // shared input before branch climbing is considered. The decorative nest
    // itself is never an interaction target now.
    if (currentAimedNest()) return;
    if (deps._isZoneArea(deps.getCurrentArea()) && !deps.player.climbing) window.ClimbSystem?.getClimbTarget?.();
  }

  function updateNestInteraction(dt) {
    if (!_nestTakeHudEl) {
      _nestTakeHudEl = document.getElementById('nestTakeHud');
      _nestTakeLabelEl = document.getElementById('nestTakeLabel');
      _nestTakeFillEl = document.getElementById('nestTakeFill');
    }
    const focused = _currentAimedNestContent();
    const nest = focused?.nest || null;
    const content = focused?.record || null;
    const contentId = content?.id || null;
    const router = window.GameplayInputRouter; // The existing input authority owns the physical press independently of the arch.
    const routed = typeof router?.getWorldContextPress === 'function';
    const press = routed ? router.getWorldContextPress('nest_take') : null;
    if (routed && press !== _nestPress) {
      _nestPress = press; deps.setNestHoldT(0); _activeNestContentHoldId = null;
      if (_blockedNestPress !== press) _blockedNestPress = null;
    }
    if (press && (!press.holdTargetId || press.holdTargetId !== contentId || deps.canContinueNestHold?.() === false)) _blockedNestPress = press;
    const holdDown = routed ? !!press && _blockedNestPress !== press : deps.getActionHeldDown(); // Legacy standalone adapters use the original held-action contract.
    const holdAllowed = router?.canContinueHold?.('nest_take', holdDown) ?? holdDown;
    const taking = nest && content && (routed || deps.getActiveAction() === 'nest_take') && holdAllowed;
    deps.player._nestTakeActive = !!taking;

    if (!taking || (_activeNestContentHoldId && _activeNestContentHoldId !== contentId)) {
      if (deps.getNestHoldT() > 0) deps.setNestHoldT(0);
      if (_nestTakeHudEl?.classList.contains('visible')) _nestTakeHudEl.classList.remove('visible');
      _activeNestContentHoldId = taking ? contentId : null;
      if (!taking) return;
    }
    _activeNestContentHoldId = contentId;

    const nestHoldT = deps.getNestHoldT() + dt;
    deps.setNestHoldT(nestHoldT);
    if (_nestTakeLabelEl) _nestTakeLabelEl.textContent = nest.liveBirth ? 'Taking Baby...' : 'Taking Egg...';
    if (_nestTakeFillEl) _nestTakeFillEl.style.width = Math.min(100, (nestHoldT / NEST_TAKE_HOLD_S) * 100) + '%';
    _nestTakeHudEl?.classList.add('visible');
    if (nestHoldT >= NEST_TAKE_HOLD_S) {
      if (press) _blockedNestPress = press; // At most one collection attempt per captured physical press.
      deps.setNestHoldT(0);
      deps.player._nestTakeActive = false;
      _activeNestContentHoldId = null;
      _nestTakeHudEl?.classList.remove('visible');
      const itemKey = typeof nest.itemKey === 'string' ? nest.itemKey.trim() : ''; // The single validated item identity used by bag, save, lineage, and toast.
      const itemDef = itemKey ? deps.ITEM_DEFS?.[itemKey] : null; // A missing catalog item would otherwise be silently hidden by the Pack inventory filter.
      _nestContentDebug.lastCollectionItemKey = itemKey || null;
      _nestContentDebug.lastCollectionSaveOk = false;
      _nestContentDebug.lastCollectionBagBefore = null; // Clear a previous attempt's counts before validating this nest's item registration.
      _nestContentDebug.lastCollectionBagAfter = null;
      _nestContentDebug.lastError = null;
      if (!itemKey || !itemDef || typeof window.LivestockItemGenotypePersistence?.acquireNestItem !== 'function') {
        const reason = 'Unregistered nest reward: key=' + String(nest.itemKey) + ', species=' + String(nest.speciesKey || 'unknown') + ', registered=' + !!itemDef;
        _nestContentDebug.lastError = reason;
        _nestContentDebug.lastChange = 'Collection blocked; baby/egg remains in nest.';
        window.__farmLog?.('[nest-content] ' + reason, 'warn');
        deps.showToast('Cannot take this baby or egg: its inventory item is not registered. Nest contents are safe.', false);
        return;
      }
      const beforeCount = deps.inventory[itemKey] ?? 0; // Live Pack count passed to the atomic pickup writer.
      _nestContentDebug.lastCollectionBagBefore = beforeCount;
      if (beforeCount >= window.InventoryStacks.MAX_TOTAL) {
        _nestContentDebug.lastChange = 'Bag full; nest contents and inherited genotype kept in place.';
        deps.showToast('No room in your bag for this baby or egg.', false);
        return;
      }
      // Atomically commit the bag count, exact family genotype, and (for caverns) consumed clutch count.
      // Only ONE durable metadata write occurs; a rejected write cannot leave a saved phantom or missing baby.
      const areaId = deps.getCurrentArea(); // Used as the stable cave ID in world den-turnover metadata.
      const remainingAfterPickup = Math.max(0, Number(nest.remaining) - 1); // Target clutch count, staged without removing a visible baby.
      let committed = false; // A failed write leaves the bag, clutch count and visuals untouched.
      try {
        committed = typeof nest.acquire==='function' ? nest.acquire(remainingAfterPickup)===true
          : window.LivestockItemGenotypePersistence.acquireNestItem(itemKey, nest.genotype, deps.inventory, {
            areaId, liveBirth: !!nest.liveBirth, remaining: remainingAfterPickup,
          }) === true;
      } catch (error) {
        _nestContentDebug.lastError = 'Nest pickup threw: ' + String(error?.message || error);
        window.__farmLog?.('[nest-content] ' + _nestContentDebug.lastError, 'warn');
      }
      if (!committed) {
        _nestContentDebug.lastError ||= 'The inventory/lineage/cave transaction was not committed; check carried animal lineage diagnostics.';
        _nestContentDebug.lastChange = 'Collection aborted; nest contents left intact.';
        _nestContentDebug.lastCollectionBagAfter = beforeCount;
        window.__farmLog?.('[nest-content] pickup transaction failed key=' + itemKey + ': ' + _nestContentDebug.lastError, 'warn');
        deps.showToast('Could not save this baby or egg. It remains in the nest; check Pixel Probe.', false);
        return;
      }
      _nestContentDebug.lastCollectionSaveOk = true;
      _nestContentDebug.lastCollectionBagAfter = deps.inventory[itemKey];
      _nestContentDebug.lastError = null;
      const state = focused.state; // Visuals are destroyed only after the saved transaction succeeds.
      _removeContentRecord(state, content);
      nest.remaining = remainingAfterPickup;
      try {
        if (typeof nest.onCollected === 'function') nest.onCollected(nest);
        else if (typeof nest.onEggCollected === 'function') nest.onEggCollected(nest);
        else window.WildlifeSpawn?.updateDenClutchState?.(areaId, nest, { persist: false }); // Already saved atomically; only refresh the in-memory turnover owner.
      } catch (error) {
        _nestContentDebug.lastError = 'Pickup saved, but nest runtime sync failed: ' + String(error?.message || error);
        window.__farmLog?.('[nest-content] ' + _nestContentDebug.lastError, 'warn');
      }
      window.HobunjiActivityEvents?.emit('nest_stolen', {
        liveBirth: !!nest.liveBirth, itemKey,
        speciesKind: _babyKindForNest(nest), // Nearby wild adults are alerted only for their own stolen offspring.
        areaId: deps.getCurrentArea(),
        x: Number.isFinite(nest.worldX) ? nest.worldX*deps.TILE : Number.isFinite(nest.x) ? nest.x : (nest.col + nest.w / 2) * deps.TILE,
        y: Number.isFinite(nest.worldZ) ? nest.worldZ*deps.TILE : Number.isFinite(nest.y) ? nest.y : (nest.row + nest.h / 2) * deps.TILE,
      });
      deps.clampInventoryStack(itemKey);
      deps.buildInventoryGrid(); deps.refreshItemScroll(); deps.refreshActionBar();
      _nestContentDebug.lastChange = 'Took ' + content.type + ' ' + content.id + '; ' + nest.remaining + ' clutch members remain; bag/save verified.';
      deps.showToast(deps.itemIconForKey(itemKey) + ' Took ' + (itemDef.label || itemKey) + (nest.remaining > 0 ? ' (' + nest.remaining + ' left)' : ''), true);
    }
  }

  function debugSnapshot() {
    _syncCurrentNestContents();
    _tallyNestContentDebugCounts();
    const babyRecords = [];
    for (const state of [..._activeNestContentStates,..._externalNestStates]) {
      for (const record of state.records) {
        if (record.type !== 'baby') continue;
        babyRecords.push({
          id: record.id,
          kind: record.kind || null,
          stage: record.buildStage || null,
          building: !!record.building,
          hasRoot: !!record.root,
          alphaReady: !!record.alphaReady,
          hitPlanes: record.hitPlanes?.length || 0,
          groundLift: Number(record.groundLift) || 0,
          sizeMultiplier: Number(record.placement?.sizeMultiplier) || 1,
          retryInMs: Math.max(0, Math.round((Number(record.retryAt) || 0) - performance.now())),
        });
      }
    }
    return {
      ..._nestContentDebug,
      furnitureRevision: 'direct-cavern-nest-v1',
      wovenNestVisuals: [...new Set([
        deps?._denNests?.get?.(deps?.getCurrentArea?.()),
        ...Array.from(_activeNestContentStates, state => state.nest)
      ].filter(Boolean))].filter(nest => nest.mesh).map(nest => ({
        id: nest.id || null,
        woven: nest.mesh.userData?.wovenNest === true,
        branches: nest.mesh.userData?.wovenNestBranchCount || 0,
        triangles: nest.mesh.userData?.wovenNestTriangles || 0,
        error: nest.mesh.userData?.wovenNestError || null,
      })), // Mobile Pixel Probe can verify the actual rendered nest, not merely the loaded script.
      currentNest: (() => {
        const nest = deps?._denNests?.get?.(deps?.getCurrentArea?.()); // Reports the actual cached record instead of inferring offspring from a visible mesh.
        return nest ? { itemKey: nest.itemKey || null, itemRegistered: !!deps?.ITEM_DEFS?.[nest.itemKey], mappedSpecies: window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds?.[nest.itemKey] || null, remaining: nest.remaining, liveBirth: nest.liveBirth, hasGenotype: !!nest.genotype, mesh: nest.mesh?.name || null, meshAttached: !!nest.mesh?.parent } : null;
      })(),
      area: deps?.getCurrentArea?.() || null,
      alphaThreshold: NEST_CONTENT_ALPHA_THRESHOLD,
      holdSeconds: NEST_TAKE_HOLD_S,
      activeHoldContentId: _activeNestContentHoldId,
      capturedHoldContentId: _nestPress?.holdTargetId || null,
      holdInterrupted: !!_nestPress && _blockedNestPress === _nestPress,
      focusedContentId: _lastFocusedNestContent?.record?.id || null,
      focusedItemKey: _lastFocusedNestContent?.nest?.itemKey || null,
      babyRecords,
      nurseryBabyScale: Number(window.LivestockNursery?.constants?.BABY_SCALE)
        || Number(window.BARN_INCUBATOR_CONFIG?.visuals?.babyScale) || 0.3125,
      barnSleepScaleY: Number(window.BARN_INCUBATOR_CONFIG?.visuals?.sleepScaleY) || 0.5,
      nestBabyBasketLift: NEST_BABY_BASKET_LIFT,
    };
  }

  // Delegated so it keeps working across every re-render of the Wildlife
  // panel's den list (container.innerHTML replacement would otherwise drop
  // per-button listeners each time).
  function _bindListeners() {
    document.getElementById('devTeleportDenBtn')?.addEventListener('click', teleportToRandomDen);
    document.getElementById('wildlifeDenList')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.wildlife-den-teleport-btn');
      if (!btn) return;
      const zoneId = btn.dataset.zone, denId = btn.dataset.den;
      const den = deps._zoneLayouts.get(zoneId)?.dens?.find(d => d.id === denId);
      if (!den) { deps.showToast('That den no longer exists on the current map.', false); return; }
      warpToDenAnchor(zoneId, den);
    });
  }

  function senseTargets(scene) {
    if (!deps || !scene) return [];
    const area = deps.getCurrentArea?.(); // The player can only interact with clutches in the current cave/zone.
    const roots = []; // Rendered nest furniture, not phantom eggs or an entire tree/cavern.
    for(const {nest} of _externalNestStates)if(nest.areaId===area&&nest.remaining>0&&nest.mesh?.parent)roots.push(nest.mesh);
    const cavern = deps._denNests?.get?.(area);
    if (Number(cavern?.remaining) > 0 && cavern.mesh) roots.push(cavern.mesh);
    for (const branch of window.ClimbSystem?.debugBranchesFor?.(area) || []) {
      const nest = branch?.nest;
      if (Number(nest?.remaining) > 0 && nest.mesh) roots.push(nest.mesh);
    }
    for (const nest of window.PingdortFlocks?.nestRecords?.(area) || []) {
      if (Number(nest?.remaining) > 0 && nest.mesh?.parent === scene) roots.push(nest.mesh);
    }
    return roots;
  }

  window.DenNestSystem = {
    ensureCavernNestFurniture, createExteriorNestFurniture, senseTargets, registerExternalNest, externalNestSnapshot, mountExternalSleepingBabies,
    compactNestScale: COMPACT_NEST_SCALE,
    init: (injectedDeps) => { init(injectedDeps); _bindListeners(); },
    teleportToRandomDen, warpToDenAnchor,
    isPlayerNearDenNest, aimedCavernNest, currentAimedNest,
    refreshInteractionFocusDebug, updateNestInteraction, getFocusedContentId, interruptNestHold, debugSnapshot,
  };
  window.__denNestContentDebug = { snapshot: debugSnapshot };
})();
