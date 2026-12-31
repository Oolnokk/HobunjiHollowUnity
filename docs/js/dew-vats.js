(() => {
  'use strict';

  // Uumkao'ii dew piles + livestock-to-vat assignment (farm-only). A dew
  // pile is tile data (grid[r][c].dewPile = a color string like 'blue'),
  // the same way a crop is tile data — not a worldObjects entry — because
  // it needs to participate in the shovel dig/fill/raise gate exactly like
  // WEEDS/SHRUB/ROCK already do. dewPileMeshes tracks the purely-visual
  // billboard per tile in parallel, the same "tile data now, mesh
  // separately" split game.js's saveFarmLayout/applyFarmLayoutObjects use
  // for crops vs. their procedural meshes. Assigning a housed uumkao'ii to
  // a placed squeezing vat redirects its dew straight into squeezed
  // milk/curds every cooldown cycle instead of dropping a pile that has to
  // be dug up — see assignToVat/autoSqueezeAtVat.
  //
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern already used by js/bounty-board.js and
  // js/alchemy-system.js. `grid` is reassigned wholesale on zone/farm
  // transitions (see game.js's own `let grid`), so it's threaded through
  // as a getter rather than a captured reference, same reasoning as
  // js/dye-system.js's gearInventory getter. The rest of the farm-animal
  // system (barn/wander AI, the animal factories, breeding) stays in
  // game.js for now and calls into this module for dew/vat behavior.
  // COLS/ROWS/TileType are static level-geometry constants, not per-farm
  // state, so (unlike grid) they're captured once at init() rather than
  // read through a getter every call.
  let deps = null, COLS, ROWS, TileType;
  const DEW_SHOVEL_SFX_URL = 'assets/audio/sfx/sfx_shovel_dew.mp3'; // Used instead of the ordinary dirt-dig cue while the live shovel reticle is on Uumkao'ii dew.
  let dewShovelSfxPreload = null; // Retains one eagerly loaded element so repeated held-action thrusts start immediately.
  let lastDewShovelSfxDebug = null; // Mobile-readable diagnostic exported below.

  function init(injectedDeps) {
    deps = injectedDeps;
    COLS = deps.COLS; ROWS = deps.ROWS; TileType = deps.TileType;
    _preloadDewShovelSfx();
    _installDewShovelSfxOverride();
    _pruneInvalidVatAssignments();
    _installSqueezingVatStartGuards();
  }

  function _preloadDewShovelSfx() {
    if (dewShovelSfxPreload || typeof Audio !== 'function') return;
    const snd = new Audio();
    snd.preload = 'auto';
    snd.src = DEW_SHOVEL_SFX_URL;
    snd.load?.();
    dewShovelSfxPreload = snd;
  }

  function _targetedDewPile() {
    const debug = window.__hobunjiFurnitureDebug; // Existing always-on game-state bridge; keeps this module from duplicating game.js's private targeting state.
    if (!debug || debug.getCurrentArea?.() !== 'farm') return null;
    const playerState = debug.playerState; // Used to reproduce getReticleTile's authored 0.62-tile ground probe.
    const angleDeg = Number(debug.targetAimAngleDeg); // Uses the same targetAimAngle that desktop mouse, controller look, and mobile action drag update.
    if (![playerState?.x, playerState?.y, angleDeg].every(Number.isFinite)) return null;
    const orbitRadiusTiles = Number(window.SCRATCHBONES_CONFIG?.game?.input?.targeting?.orbitRadiusTiles);
    const orbit = Number.isFinite(orbitRadiusTiles) ? orbitRadiusTiles : 0.62;
    const angle = angleDeg * Math.PI / 180;
    const tileSize = 64; // Player positions in this bridge are world pixels; farm tile size is the game's canonical 64 px.
    const { minCol = 0, cols = COLS, rows = ROWS } = window.FarmExpansion?.bounds || {};
    const col = Math.max(minCol, Math.min(cols - 1, Math.floor((playerState.x + Math.cos(angle) * tileSize * orbit) / tileSize)));
    const row = Math.max(0, Math.min(rows - 1, Math.floor((playerState.y + Math.sin(angle) * tileSize * orbit) / tileSize)));
    const tile = debug.farmGridTileAt?.(col, row);
    return tile?.dewPile ? { col, row, colorKey: tile.dewPile } : null;
  }

  function _playDewShovelSfx(volumeScale = 1, pitch = 1) {
    const audioCfg = window.AudioSystem?.gameAudioConfig?.() || {};
    if (audioCfg.enabled === false) return false;
    const target = _targetedDewPile(); // The farm reticle identifies the dew pile before its digging mutation.
    const audio = window.AudioSystem; // Shared object renderer preserves HRTF, distance and the farm's acoustic reverb.
    const source = target ? audio?.objectSfxSourceAt?.(target.col + .5, target.row + .5, 'farm') : null;
    if (audio?.playObjectSfx) audio.playObjectSfx({ url: DEW_SHOVEL_SFX_URL, volume: .9 }, volumeScale, pitch, null, source);
    else {
      const snd = dewShovelSfxPreload?.cloneNode?.(true) || (typeof Audio === 'function' ? new Audio(DEW_SHOVEL_SFX_URL) : null);
      if (!snd) return false;
      snd.volume = Math.max(0, Math.min(1, .9 * Math.max(0, Number(audioCfg.sfxVolume ?? 1)) * Math.max(0, Number(volumeScale) || 0)));
      snd.playbackRate = Math.max(.3, Number(pitch) || 1);
      snd.play().catch(() => {});
    } // Older diagnostics and headless harnesses still work without the decoupled AudioSystem.
    lastDewShovelSfxDebug = {
      atMs: Math.round(performance.now()),
      target,
      url: DEW_SHOVEL_SFX_URL,
      readyState: dewShovelSfxPreload?.readyState ?? null,
    };
    window.__farmLog?.(`[dew-sfx] shovelDew at ${target ? `${target.col},${target.row}` : '?'} ready=${lastDewShovelSfxDebug.readyState ?? '?'}`, 'audio');
    return true;
  }

  function _installDewShovelSfxOverride() {
    const audio = window.AudioSystem;
    if (!audio?.playObjectSfxKey || audio.__hobunjiDewShovelSfxOverride) return false;
    const originalPlayObjectSfxKey = audio.playObjectSfxKey.bind(audio); // Preserves every existing keyed cue unchanged outside dew digging.
    audio.playObjectSfxKey = function dewAwareObjectSfxKey(key, volumeScale = 1, pitch = 1, source = null) {
      if (key === 'dig' && _targetedDewPile()) return _playDewShovelSfx(volumeScale, pitch);
      return originalPlayObjectSfxKey(key, volumeScale, pitch, source); // Never drop a caller's world emitter while passing through this optional override.
    };
    audio.__hobunjiDewShovelSfxOverride = true;
    return true;
  }

  function dewShovelSfxDebugSnapshot() {
    return lastDewShovelSfxDebug ? { ...lastDewShovelSfxDebug } : null;
  }

  // ── Dew piles ──────────────────────────────────────────────────────
  const dewPileMeshes = new Map(); // "col,row" -> THREE.Group

  function canPlaceAt(col, row) {
    const grid = deps.getGrid();
    const tile = grid[row]?.[col];
    if (!tile || tile.dewPile || tile.crop) return false;
    if (![TileType.GRASS, TileType.TILLED, TileType.RAISED].includes(tile.type)) return false;
    if (deps.getWorldObjectAt(col, row)) return false;
    if (deps.isHouseFootprint(col, row)) return false;
    return true;
  }

  // Tinted-and-faded cheese.png canvas for a given dew color, cached by
  // color so multiple piles sharing a color (the common case — every
  // uumkao'ii on a farm today drops the same UUMKAOII_DEFAULT_DEW_COLOR)
  // only pay the load/recolor cost once. Recolored via
  // CreatureGeneticsRender's own shade-fill tint (the same technique
  // that colors gar-wolf/dabinggi-hound fur patterns), not
  // SpriteRecolor's HSV replace, per spec — then every non-outline
  // pixel is faded to 20% opacity (80% transparency) so it reads as a
  // glassy dew droplet rather than a flat opaque sticker, while the
  // outline ink itself (recolorPixels' own near-black protection
  // threshold) stays fully opaque so the shape still reads clearly.
  const _dewSpriteTintCache = new Map(); // colorHex(number) -> Promise<{canvas, bottomRatio}>
  function _tintedDewSpriteCanvas(colorHex) {
    if (_dewSpriteTintCache.has(colorHex)) return _dewSpriteTintCache.get(colorHex);
    const promise = new Promise((resolve, reject) => {
      if (!window.CreatureGeneticsRender) { reject(new Error('CreatureGeneticsRender unavailable')); return; }
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, c.width, c.height);
        const px = imgData.data;
        const rgb = window.CreatureGeneticsRender.hexToRgb('#' + colorHex.toString(16).padStart(6, '0'));
        window.CreatureGeneticsRender.recolorPixels(px, rgb, null);
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] === 0) continue;
          const lum = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
          if (lum <= 0.08) continue; // outline ink stays fully opaque
          px[i + 3] = Math.round(px[i + 3] * 0.2);
        }
        ctx.putImageData(imgData, 0, 0);
        const bounds = window.PNGPlaneAvatar?.scanOpaqueVerticalBoundsOfImage?.(img);
        const bottomRatio = bounds ? (bounds.bottom + 1) / img.naturalHeight : 1;
        resolve({ canvas: c, bottomRatio });
      };
      img.onerror = () => reject(new Error('Failed to load cheese.png'));
      img.src = 'assets/objectsprites/cheese.png';
    });
    _dewSpriteTintCache.set(colorHex, promise);
    return promise;
  }

  // Rendered as a single upright plane (front-facing convention, like a
  // character/NPC — cheese.png is a single icon-style sprite, not a
  // side-view creature profile) rather than the animal system's crossed
  // front/back planes, camera-relative dead-zone rotated the same way
  // (perpClamp/cameraRelativePerps) since it's static — never moving, so
  // there's no "oscillate while moving" case to handle, just settle
  // broadside and freeze like an idle character. Grounded so the
  // sprite's own lowest opaque pixel (not the raw image rectangle's
  // bottom edge) sits exactly on the tile surface, the same
  // opaque-bounds-scan technique creature planes use.
  function spawnMesh(col, row, colorKey) {
    const grid = deps.getGrid();
    const key = col + ',' + row;
    removeMesh(col, row);
    const group = new THREE.Group();
    group.position.set(col + 0.5, deps.tileSurfaceY(grid[row][col].type), row + 0.5);
    group.userData.perpState = {};
    deps.getScene().add(group);
    dewPileMeshes.set(key, group);
    const colorHex = deps.ITEM_DEFS[deps.dewItemKey(colorKey)]?.spriteColor ?? 0x3F8FE0;
    _tintedDewSpriteCanvas(colorHex).then(({ canvas, bottomRatio }) => {
      if (dewPileMeshes.get(key) !== group) return; // tile changed/pile dug up while this was loading
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const targetH = 0.7; // large enough to read clearly on a tile
      const targetW = targetH * (canvas.width / canvas.height);
      const geo = new THREE.PlaneGeometry(targetW, targetH);
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.02, side: THREE.DoubleSide, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = targetH / 2 + deps.creaturePlaneGroundOffset(targetH, bottomRatio);
      group.add(mesh);
    }).catch(() => {});
  }

  // Called every frame (farm only — dew piles only ever exist there) to
  // keep every standing dew sprite broadside to the camera within its
  // own dead-zone-freeze state, exactly like an idle character.
  function updateMeshRotations(dt) {
    for (const group of dewPileMeshes.values()) {
      const lookTarget = deps.nearestAngleAmong(group.rotation.y, deps.cameraRelativePerps());
      const { effectiveTarget, snapTo } = deps.perpClamp(group.userData.perpState, lookTarget, deps.cameraRelativePerps());
      if (snapTo !== null) group.rotation.y = effectiveTarget;
      else group.rotation.y += deps.angleDiff(effectiveTarget, group.rotation.y) * 0.18;
    }
  }

  function removeMesh(col, row) {
    const key = col + ',' + row;
    const group = dewPileMeshes.get(key);
    if (!group) return;
    deps.getScene().remove(group);
    group.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) { if (child.material.map) child.material.map.dispose(); child.material.dispose(); }
    });
    dewPileMeshes.delete(key);
  }

  function rebuildMeshesFromGrid() {
    const grid = deps.getGrid();
    [...dewPileMeshes.keys()].forEach(key => {
      const [c, r] = key.split(',').map(Number);
      removeMesh(c, r);
    });
    const { minCol = 0, cols = COLS, rows = ROWS } = window.FarmExpansion?.bounds || {};
    for (let r = 0; r < rows; r++) {
      for (let c = minCol; c < cols; c++) {
        if (grid[r]?.[c]?.dewPile) spawnMesh(c, r, grid[r][c].dewPile);
      }
    }
  }

  // Places a persistent dew pile on an open tile — see game.js's
  // makeUumkaoiiAnimal's tick(), which calls this on the tile a farm
  // uumkao'ii just vacated once its dew cooldown is ready. Returns false
  // (no state change) if the tile isn't a valid spot, so the caller can
  // leave dewReady set and simply retry on a later successful move.
  function drop(col, row, colorKey) {
    if (!canPlaceAt(col, row)) return false;
    const grid = deps.getGrid();
    grid[row][col].dewPile = colorKey;
    spawnMesh(col, row, colorKey);
    deps.saveFarmLayout();
    return true;
  }

  // Scans the whole farm grid for dropped-but-uncollected dew piles — the
  // Farm tab's Dew section uses this to show the player where to go dig,
  // instead of them having to spot a tiny sprite while wandering the farm.
  function listPiles() {
    const grid = deps.getGrid();
    const piles = [];
    const { minCol = 0, cols = COLS, rows = ROWS } = window.FarmExpansion?.bounds || {};
    for (let r = 0; r < rows; r++) {
      for (let c = minCol; c < cols; c++) {
        const colorKey = grid[r]?.[c]?.dewPile;
        if (colorKey) piles.push({ col: c, row: r, colorKey });
      }
    }
    return piles;
  }

  // Used when a dew cooldown lands while the player isn't on the farm to
  // see the animal wander and drop it naturally (see game.js's
  // tickLivestockResources) — picks blindly rather than tracking actual
  // open tiles since the farm grid is small and open ground is the common
  // case; a few missed rolls on a crowded farm just cost a handful of
  // cheap canPlaceAt checks.
  function dropOnRandomOpenTile(colorKey, maxAttempts = 60) {
    const { minCol = 0, cols = COLS, rows = ROWS } = window.FarmExpansion?.bounds || {};
    for (let i = 0; i < maxAttempts; i++) {
      const col = minCol + Math.floor(deps.rnd() * (cols - minCol));
      const row = Math.floor(deps.rnd() * rows);
      if (drop(col, row, colorKey)) return true;
    }
    return false;
  }

  // ── Livestock-to-vat assignment (Small livestock working a squeezing vat) ──
  function vatCanAccept(kind, genotype) {
    return window.CreatureGenetics?.creatureSizeClass?.(kind, genotype) === 'small';
  }
  function _workerCanOperate(rec) {
    return !!rec?.barnId && vatCanAccept(rec.kind, rec.genotype); // Used to keep stasis/unhoused livestock from satisfying the live squeezing-vat worker requirement.
  }
  function _pruneInvalidVatAssignments() {
    const list = deps.loadWorldLivestock(); // Used to migrate stale non-Small or unhoused vat assignments from older saves.
    let changed = false; // Used to avoid unnecessary save writes when every assignment is already valid.
    for (const rec of list) {
      if (!rec.assignedVatId || _workerCanOperate(rec)) continue;
      rec.assignedVatId = null;
      changed = true;
    }
    if (changed) {
      deps.saveWorldLivestock(list);
      window.__farmLog?.('[squeezing-vat] cleared stale non-Small/unhoused livestock assignments', 'livestock');
    }
  }
  // Non-livestock workers (children from js/romance-family.js) stand in for
  // a Small animal at a vat: { id, name, efficacy }. They have no dew of
  // their own, so they squeeze dew piles from the farm instead (see
  // squeezePileWithExternalWorker), at `efficacy`× the yield.
  const externalWorkers = new Map(); // vatId → worker
  function clearFamilyWorkers() { // Family assignments are save-scoped; remove ghosts when changing characters/worlds.
    for (const [vatId, worker] of externalWorkers) if (worker.familyWorker) {
      window.RomanceFamily?.clearVatWorkerPose?.(vatId);
      externalWorkers.delete(vatId);
    }
  }
  function setExternalWorker(vatId, worker) {
    if (!vatId) return false;
    const previous = externalWorkers.get(vatId); // Releasing/replacing a worker also releases their render attachment.
    if (previous?.familyWorker && (!worker?.familyWorker || previous.id !== worker.id)) window.RomanceFamily?.clearVatWorkerPose?.(vatId);
    if (worker) externalWorkers.set(vatId, { ...worker, external: true });
    else externalWorkers.delete(vatId);
    return true;
  }
  function assignedWorkerForVat(vatId, list = deps.loadWorldLivestock()) {
    return list.find(rec => rec.assignedVatId === vatId && _workerCanOperate(rec)) || externalWorkers.get(vatId) || null;
  }
  function reservedInactiveVatWorker(vatId) {
    for (const { homeId, romance } of window.FarmAccess?.otherHouseholds?.() || []) {
      if (homeId && !window.HousePieces?.cabinForHome?.(homeId)) continue;
      const child = romance.family?.children?.find(entry => entry?.vatId === vatId);
      if (child) return child;
    }
    return null;
  }
  function hasSavedVatWorker(world, activeId, vatId, day) {
    // The inactive chore may load a vat only if its regular stomper requirement is satisfied.
    const worker = assignedWorkerForVat(vatId, world.livestock || []);
    if (worker && (!worker.familyWorker || !window.RomanceFamily?.isFamilyWorkUnavailable?.(worker.id))) return true;
    for (const { homeId, romance } of window.FarmMembership.otherHouseholds(world, activeId)) {
      if (homeId && !window.HousePieces?.cabinForHome?.(homeId)) continue;
      const child = romance.family?.children?.find(entry => entry?.vatId === vatId && !entry.carryBy && !entry.followPlayer);
      if (child && !window.NpcFollowing?.isCompanion?.(child.id)
        && window.RomanceFamily?.savedMealEaters?.(romance, day).some(eater => eater.id === child.id)) return true;
    }
    return false;
  }
  function findVatById(vatId) {
    for (const obj of deps.processingFurnitureObjects) if (obj.id === vatId) return obj;
    return null;
  }
  // Single-record lookup for the active family pose/schedule path; no temporary list of all vats.
  function findSqueezingVatById(vatId) {
    for (const obj of deps?.processingFurnitureObjects || []) {
      if (obj.id === vatId && deps.PROCESSING_FURNITURE_DEFS[obj.furnitureKey]?.method === 'squeezing') return obj;
    }
    return null;
  }
  function _workerRequiredResult() {
    return { ok: false, workerRequired: true, message: 'Assign housed Small livestock to this squeezing vat before starting it.' };
  }
  function availableVatWorker(vatId) {
    const worker = assignedWorkerForVat(vatId);
    return worker && (!worker.familyWorker || !window.RomanceFamily?.isFamilyWorkUnavailable?.(worker.id)) ? worker : null;
  }
  function _guardSqueezingVatStart(vat) {
    if (!vat || vat.__smallWorkerStartGuard) return;
    if (deps.PROCESSING_FURNITURE_DEFS[vat.furnitureKey]?.method !== 'squeezing') return;
    const originalOnAction = vat.onAction; // Used to block manual inputs before game.js consumes the selected ingredient.
    if (typeof originalOnAction === 'function') {
      vat.onAction = function guardedSqueezingAction(action) {
        if (action === 'obj_process_' + vat.furnitureKey && !vat.getJob?.() && !availableVatWorker(vat.id)) {
          window.__farmLog?.(`[squeezing-vat] blocked manual start without housed Small livestock worker vat=${vat.id}`, 'livestock');
          return _workerRequiredResult();
        }
        return originalOnAction.call(vat, action);
      };
    }
    const originalStartTimedJob = vat.startTimedJob; // Used to protect livestock/other programmatic starts through the public processor API.
    if (typeof originalStartTimedJob === 'function') {
      vat.startTimedJob = function guardedTimedSqueezingStart(options) {
        if (!vat.getJob?.() && !availableVatWorker(vat.id)) {
          window.__farmLog?.(`[squeezing-vat] blocked timed start without housed Small livestock worker vat=${vat.id}`, 'livestock');
          return _workerRequiredResult();
        }
        return originalStartTimedJob.call(vat, options);
      };
    }
    vat.__smallWorkerStartGuard = true;
  }
  function _installSqueezingVatStartGuards() {
    const processors = deps.processingFurnitureObjects; // Shared Set used to guard existing and newly placed squeezing vats without coupling the rule back into game.js.
    if (!processors) return;
    for (const obj of processors) _guardSqueezingVatStart(obj);
    if (processors.__smallWorkerAddGuard || typeof processors.add !== 'function') return;
    const originalAdd = processors.add; // Used to install the same start gate on processors restored/placed after DewVats.init().
    processors.add = function guardedProcessorAdd(obj) {
      _guardSqueezingVatStart(obj);
      return originalAdd.call(this, obj);
    };
    processors.__smallWorkerAddGuard = true;
  }
  function assignToVat(livestockId, vatId) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec) return { ok: false, message: 'Livestock not found.' };
    if (!rec.barnId) return { ok: false, message: `${rec.name} must be housed in a barn first.` };
    if (!vatCanAccept(rec.kind, rec.genotype)) return { ok: false, message: `${rec.name} is not Small; only Small livestock can work a squeezing vat.` };
    const vat = findVatById(vatId);
    if (!vat || deps.PROCESSING_FURNITURE_DEFS[vat.furnitureKey]?.method !== 'squeezing') return { ok: false, message: 'That is not a squeezing vat.' };
    const worker = assignedWorkerForVat(vatId, list); // Same authority as processing and animated worker dispatch.
    if (reservedInactiveVatWorker(vatId) || worker && (worker.external || worker.id !== livestockId)) return { ok: false, message: 'That vat already has a worker assigned to it.' };
    const oldVatId = rec.assignedVatId; // Used to release a live pose when transferring a worker between vats.
    rec.assignedVatId = vatId;
    deps.saveWorldLivestock(list);
    _guardSqueezingVatStart(vat);
    if (oldVatId && oldVatId !== vatId) window.FarmAnimals?.clearVatWorkerPose?.(oldVatId);
    return { ok: true, message: `${rec.name} assigned to ${vat.label}.` };
  }
  function unassignFromVat(livestockId) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    const list = deps.loadWorldLivestock();
    const rec = list.find(l => l.id === livestockId);
    if (!rec) return { ok: false, message: 'Livestock not found.' };
    const oldVatId = rec.assignedVatId; // Used to release a live stomp pose if this worker is unassigned mid-process.
    rec.assignedVatId = null;
    deps.saveWorldLivestock(list);
    if (oldVatId) window.FarmAnimals?.clearVatWorkerPose?.(oldVatId);
    return { ok: true, message: `${rec.name} unassigned from its vat.` };
  }
  function retargetAssignments(oldVatId, newVatId = null) {
    if (!oldVatId || oldVatId === newVatId) return 0;
    const list = deps.loadWorldLivestock();
    let changed = 0;
    for (const rec of list) {
      if (rec.assignedVatId !== oldVatId) continue;
      rec.assignedVatId = newVatId;
      changed++;
    }
    if (changed) deps.saveWorldLivestock(list);
    const external = externalWorkers.get(oldVatId); // Keep the live external assignment in sync with the moved processor.
    if (external) {
      externalWorkers.delete(oldVatId);
      if (newVatId) externalWorkers.set(newVatId, external);
    }
    const familyChanged = window.RomanceFamily?.retargetVatAssignments?.(oldVatId, newVatId) || 0;
    if (changed || external || familyChanged) window.FarmAnimals?.clearVatWorkerPose?.(oldVatId);
    return changed + (familyChanged || (external ? 1 : 0));
  }
  // Starts the vat's real authored squeezing job for raw dew (bypassing the
  // dig-up-a-pile step). Returns 'started', 'busy', or false when the vat no
  // longer exists; the farm-animal day tick uses that distinction so a busy
  // vat never accidentally clears its valid livestock assignment.
  function autoSqueezeAtVat(vatId, colorKey) {
    const vat = findVatById(vatId);
    const worker = assignedWorkerForVat(vatId);
    if (!vat || !worker || (worker.familyWorker && window.RomanceFamily?.isFamilyWorkUnavailable?.(worker.id))) return false;
    _guardSqueezingVatStart(vat);
    const outputs = deps.getProcessingOutputs('squeezing', deps.dewItemKey(colorKey));
    if (!outputs) return false;
    const familyWorker = !!(worker.external && worker.familyWorker); // Family output always uses that worker's usefulness, independent of player perks.
    const baseStars = familyWorker ? (window.RomanceFamily?.rollWorkQuality?.(worker.id) ?? 1) : deps.rollItemStars('farming');
    // Working Animals (Farming perk): without it, an assigned vat worker is
    // just an anonymous machine — only with the perk does that specific
    // animal's own hearts start nudging the vat's output, mirroring the
    // direct-collection heart bonus in farm-animals.js's collectResource.
    const workingAnimalsRank = window.PerkSystem?.rank('farming', 'workingAnimals') || 0; // 0-3
    let stars = baseStars;
    if (!familyWorker && workingAnimalsRank > 0) {
      const hearts = Number.isFinite(worker.heartLevel) ? worker.heartLevel : (window.FarmAnimals?.HEART_DEFAULT ?? 2);
      const heartMax = window.FarmAnimals?.HEART_MAX ?? 5;
      const heartStars = Math.round((hearts - 2.5) / (heartMax / 2) * (workingAnimalsRank / 3));
      stars = Math.max(1, Math.min(5, baseStars + heartStars));
    }
    const yieldMultiplier = worker.external ? Math.max(1, Number(worker.efficacy) || 1) : 1; // Used so an external worker's efficacy multiplies each output unit.
    const familyVat = familyWorker ? { characterId: window.__hobunjiPlayerProfile?.characterId, workerId: worker.id, colorKey } : null; // Preserve the loading household for detached collection.
    const result = vat.startTimedJob?.({ outputs, inputStars: stars, inputLabel: `${colorKey} dew`, source: familyWorker ? 'family' : worker.external ? 'worker' : 'livestock', yieldMultiplier, familyVat });
    if (result?.busy) return 'busy';
    return result?.ok ? 'started' : false;
  }

  // Lets an external worker pull one dug-up-able dew pile off the farm into
  // its vat. Returns the autoSqueezeAtVat status, or 'no-dew'.
  function squeezePileWithExternalWorker(vatId) {
    const external = externalWorkers.get(vatId); // Legacy conflicting assignments must not consume dew using another worker's job.
    if (!external || assignedWorkerForVat(vatId) !== external) return false;
    const pile = listPiles()[0];
    if (!pile) return 'no-dew';
    const status = autoSqueezeAtVat(vatId, pile.colorKey);
    if (status === 'started') {
      const grid = deps.getGrid();
      if (grid[pile.row]?.[pile.col]) grid[pile.row][pile.col].dewPile = null;
      removeMesh(pile.col, pile.row);
      deps.saveFarmLayout();
    }
    return status;
  }

  // Hour-edge preflight uses the cached roster, not a metadata read for
  // worlds whose absent households have no dedicated vat assignments/batches.
  function hasInactiveVatWork() {
    const residents = window.FarmAccess?.otherHouseholds?.() || [];
    if (!residents.length) return false;
    const assigned = new Set(); // Only the small set of saved assignment IDs is needed.
    for (const { romance } of residents) for (const child of romance.family?.children || []) if (child?.vatId) assigned.add(child.vatId);
    for (const vat of deps?.processingFurnitureObjects || []) {
      if (vat.method !== 'squeezing') continue;
      const owner = vat.getJob?.()?.familyVatOwnerId;
      if (assigned.has(vat.id) || owner && residents.some(resident => resident.characterId === owner)) return true;
    }
    return false;
  }

  // This runs on represented clock edges only. A paid batch and its dew pile share
  // one durable layout receipt, so neither a failed save nor a character switch
  // can replay the ingredient or the child's usefulness/log award.
  function stageInactiveVatJobs(world, activeId, info) {
    const day = Number(info?.day), hour = Number(info?.hour);
    const family = window.RomanceFamily, B = window.WorkBudget;
    if (!deps || !Number.isSafeInteger(day) || !Number.isSafeInteger(hour) || world.pendingInactivePlotJob) return [];
    const residents = window.FarmMembership.otherHouseholds(world, activeId).filter(({ characterId, homeId }) =>
      window.FarmMembership.permissions(world, characterId).storage && (!homeId || window.HousePieces?.cabinForHome?.(homeId)));
    const changes = [], processors = [], tiles = [], taken = new Set();
    const vats = [...deps.processingFurnitureObjects].filter(station => station.method === 'squeezing');
    const patchFor = (vat, after) => ({ id: vat.id, kind: 'furniture', key: vat.furnitureKey, c: vat.col, r: vat.row, after });
    // Collect already paid dedicated batches first, even outside work hours.
    // Legacy batches may be attributed to an unambiguous saved assignment.
    for (const vat of vats) {
      const job = vat.getJob?.();
      if (job?.source !== 'family' || job.sharedDelivery || vat.inactiveFamilyJobKind?.() !== 'processingCollect') continue;
      const owners = residents.filter(({ characterId, romance }) => job.familyVatOwnerId
        ? job.familyVatOwnerId === characterId : romance.family?.children?.some(child => child?.vatId === vat.id));
      if (owners.length !== 1 || (!job.familyVatOwnerId && assignedWorkerForVat(vat.id, world.livestock || []))) continue;
      const ready = vat.planInactiveFamilyCollection?.();
      const stock = { ...world.storage }; // Only publish a complete collection.
      if (!ready?.length || !ready.every(output => window.CookingSystem?.stageStorageOutput?.(stock, output.key, output.stars, output.count))) continue;
      world.storage = stock;
      processors.push(patchFor(vat, null));
      changes.push({ characterId: owners[0].characterId, worker: job.familyVatWorkerId, job: 'vatCollect', stationId: vat.id });
    }
    if (processors.length) return window.WorldMetaStore.stageInactiveLayoutPatch(world, { processors }) ? changes : [];
    if (!B?.inWorkDay?.(hour) || window.FamilyMeals?.MEALS?.some(meal => meal.hour === hour)) return [];
    let piles = null; // Scan the farm only when at least one available child has an unworked, idle vat.
    for (const household of residents) {
      const { characterId, romance } = household;
      const member = world.members[characterId], eaters = family?.savedMealEaters?.(romance, day) || [];
      for (const child of romance.family?.children || []) {
        if (!child?.vatId || child.lastVatWorkDay >= day || child.carryBy || child.followPlayer || taken.has(child.vatId)
          || window.NpcFollowing?.isCompanion?.(child.id) || window.FamilyAgenda?.savedEventBusy?.(household, child.id)
          || assignedWorkerForVat(child.vatId, world.livestock || [])) continue;
        const eater = eaters.find(entry => entry.id === child.id), vat = vats.find(entry => entry.id === child.vatId);
        if (!eater || !vat || vat.getJob?.() || window.NpcFarmPlots?.hasFamilyChoreClaim?.('processing:' + vat.id)) continue;
        piles ||= listPiles();
        const pile = piles[0];
        if (!pile) break;
        const after = vat.planInactiveVatJob?.(deps.dewItemKey(pile.colorKey), pile.colorKey, family.rollWorkQualityForLevel(eater.level),
          family.vatEfficacy(), characterId, child.id);
        const tile = window.FarmEditor?.planInactiveDewRemoval?.(pile.col, pile.row, pile.colorKey);
        if (!after || !tile) continue;
        piles.shift(); taken.add(vat.id);
        child.lastVatWorkDay = day;
        family.awardSavedWork(romance, child.id, 'squeeze', day);
        B.recordSaved(member, child.id, 'Squeezed dew at the vat', day);
        tiles.push({ ...tile, vatId: vat.id });
        processors.push(patchFor(vat, after));
        changes.push({ characterId, worker: child.id, job: 'vatSqueeze', stationId: vat.id });
      }
    }
    return processors.length && window.WorldMetaStore.stageInactiveLayoutPatch(world, { kind: 'vat-dew', tiles, processors }) ? changes : [];
  }

  window.DewVats = {
    init,
    canPlaceAt,
    spawnMesh,
    updateMeshRotations,
    removeMesh,
    rebuildMeshesFromGrid,
    listPiles,
    drop,
    dropOnRandomOpenTile,
    vatCanAccept,
    assignedWorkerForVat, hasSavedVatWorker, reservedInactiveVatWorker, hasInactiveVatWork, stageInactiveVatJobs,
    findVatById,
    findSqueezingVatById,
    assignToVat,
    unassignFromVat,
    retargetAssignments,
    autoSqueezeAtVat,
    setExternalWorker,
    clearFamilyWorkers,
    squeezePileWithExternalWorker,
    listSqueezingVats: () => [...(deps?.processingFurnitureObjects || [])].filter(obj => deps.PROCESSING_FURNITURE_DEFS[obj.furnitureKey]?.method === 'squeezing'),
    dewShovelSfxDebugSnapshot,
  };
})();