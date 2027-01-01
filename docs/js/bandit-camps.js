(() => {
  'use strict';

  // Bandit camps — temporary-locale zone adapter, props, lifecycle,
  // companion perception, tent interaction, and corpse loot.
  let deps = null;
  const BANDIT_TENT_PIECE_URL = 'config/pieces/bandit-tent.json'; // Garanki's authored tent, resized to the existing bandit-camp footprint.
  let _banditTentPiece = null; // Cached authored tent piece consumed by buildBanditTentMesh().
  let _banditTentPiecePromise = null; // Shared in-flight fetch so repeated camp setup never duplicates the piece request.

  function _loadBanditTentPiece() {
    if (_banditTentPiece) return Promise.resolve(_banditTentPiece);
    if (_banditTentPiecePromise) return _banditTentPiecePromise;
    _banditTentPiecePromise = fetch(BANDIT_TENT_PIECE_URL)
      .then(response => {
        if (!response.ok) throw new Error(`bandit tent HTTP ${response.status}`);
        return response.json();
      })
      .then(piece => {
        _banditTentPiece = piece;
        return piece;
      })
      .catch(error => {
        _banditTentPiecePromise = null;
        deps?.debugLog?.(`Bandits: authored tent failed to load (${error.message}).`, 'warn');
        return null;
      });
    return _banditTentPiecePromise;
  }

  function init(injectedDeps) {
    clearPreparedCamp(); // Never retain prepared portraits across dependency/world reinitialization.
    nextPreparationAt = 0;
    deps = injectedDeps;
    Promise.all([window.AuthoredFurniture?.load?.('crateStack'),window.AuthoredFurniture?.load?.('looseCrate')]).then(() => {
      for (const zoneId of _banditCampInstances.keys()) ensureBanditCampMeshes(zoneId);
    });
    _loadBanditTentPiece().then(piece => {
      if (!piece) return;
      for (const zoneId of _banditCampInstances.keys()) ensureBanditCampMeshes(zoneId);
    });
  }

  const _BANDIT_CLEARABLE_TYPES = new Set(['shrub']);
  const _banditZoneViews = new Map();

  function _banditZoneView(zoneId) {
    if (_banditZoneViews.has(zoneId)) return _banditZoneViews.get(zoneId);
    const layout = deps.zoneLayouts.get(zoneId);
    if (!layout?.cols || !layout?.rows) return null;
    const cols = layout.cols, rows = layout.rows;
    const tiles = Array.from({ length: rows }, () => new Array(cols).fill(null));
    const objects = [];
    const srcByKey = new Map();
    for (const t of (layout.tiles || [])) {
      if (!(t.r >= 0 && t.r < rows && t.c >= 0 && t.c < cols)) continue;
      const view = {
        height: t.elevTier || 0,
        water: deps.WATERWAY_TYPES.has(t.type),
        path: t.type === deps.TileType.PATH,
        ramp: t.type === deps.TileType.RAMP || !!t.incline,
        waterfall: t.type === deps.TileType.WATERFALL,
        terrain: t.type,
        occupiedBy: null,
        borderEscarpment: !!t.mapBoundary, // Camps never stamp onto map-boundary escarpments (js/map-boundary-guard.js).
      };
      tiles[t.r][t.c] = view;
      srcByKey.set(`${t.c},${t.r}`, t);
      if (t.type === deps.TileType.SHRUB) {
        const id = `zclutter_${t.c}_${t.r}`; // Only flora is safely removable without rewriting a rock formation's full collider.
        objects.push({
          id, type: 'shrub', x: t.c, y: t.r, w: 1, h: 1,
          srcType: t.type, floraKind: t.floraKind || null,
        });
        view.occupiedBy = id;
      } else if (t.type === deps.TileType.ROCK) {
        const id = `zsolidrock_${t.c}_${t.r}`; // Includes undiggable boulders, ore rocks, and natural cliff faces; no camp may leave an orphaned rock.
        objects.push({ id, type: 'unique', x: t.c, y: t.r, w: 1, h: 1, localeMeta: true });
        view.occupiedBy = id;
      }
    }
    window.WildernessPlacementRules.stampCampAuthoredReservations(layout,tiles,objects,'banditCamp',window.WildernessObjectFootprints,'zunique_');
    const zdef = deps.EXTERIOR_ZONES[zoneId];
    const entry = layout.toTownExit
      ? { x: layout.toTownExit.col, y: layout.toTownExit.row }
      : (Number.isFinite(zdef?.entryCol) ? { x: zdef.entryCol, y: zdef.entryRow } : null);
    const view = { zoneId, cols, rows, tiles, objects, entry, _srcByKey: srcByKey, sourceLayout: layout }; // Shared scenery/camp reservation ownership uses the original wilderness layout, not this synthetic tile view.
    _banditZoneViews.set(zoneId, view);
    return view;
  }

  function _syncBanditFlora(zoneId, snapshots, restore) {
    const view = _banditZoneViews.get(zoneId);
    const zi = deps.zoneScenes.get(zoneId);
    let changed = 0;
    for (const snap of (snapshots || [])) {
      if (snap.type !== 'shrub') continue;
      const nextType = restore ? (snap.srcType || deps.TileType.SHRUB) : deps.TileType.GRASS;
      const src = view?._srcByKey.get(`${snap.x},${snap.y}`);
      if (src) {
        src.type = nextType;
        if (restore) src.floraKind = snap.floraKind || null;
      }
      const gridTile = zi?.grid?.[snap.y]?.[snap.x];
      if (gridTile) {
        gridTile.type = nextType;
        if (restore) gridTile.floraKind = snap.floraKind || null;
      }
      changed++;
    }
    if (changed && !restore) window.WildlifeSpawn?.onFloraCleared?.(zoneId, snapshots.filter(snap => snap.type === 'shrub')); // A cleared nest tree must not leave its nest floating.
    if (changed && zi) deps.refreshZoneGroundVisuals(zoneId);
    return changed;
  }

  // ── Tent props ────────────────────────────────────────────────────

  let _banditCanvasTexture = null;
    const _banditFireEffects = new Set();
    const BANDIT_TENT_BURN_S = 8;
  
    function banditCanvasTexture() {
      if (_banditCanvasTexture) return _banditCanvasTexture;
      _banditCanvasTexture = new THREE.TextureLoader().load(
        'assets/textures/canvas.png',
        tex => {
          tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.needsUpdate = true;
        },
        undefined,
        () => deps?.debugLog?.('Bandits: canvas.png failed to load; tents are using the canvas-color fallback.', 'warn'),
      );
      _banditCanvasTexture.wrapS = _banditCanvasTexture.wrapT = THREE.ClampToEdgeWrapping;
      if ('colorSpace' in _banditCanvasTexture && THREE.SRGBColorSpace) _banditCanvasTexture.colorSpace = THREE.SRGBColorSpace;
      return _banditCanvasTexture;
    }
  
    function buildBanditFireEffect(scale = 1) {
      const group = new THREE.Group();
      const flames = [];
      const colors = [0xff5a16, 0xff9d20, 0xffdf66];
      for (let i = 0; i < 7; i++) {
        const height = 0.34 + (i % 3) * 0.12;
        const material = new THREE.MeshBasicMaterial({
          color: colors[i % colors.length],
          transparent: true,
          opacity: 0.72,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const flame = new THREE.Mesh(new THREE.ConeGeometry(0.11 + (i % 2) * 0.035, height, 5), material);
        const angle = i * 2.399963229728653;
        const radius = 0.05 + (i % 3) * 0.055;
        flame.position.set(Math.cos(angle) * radius, height * 0.5, Math.sin(angle) * radius);
        flame.userData.banditFlame = {
          phase: i * 1.73,
          baseY: flame.position.y,
          baseScale: 0.82 + (i % 4) * 0.09,
        };
        flames.push(flame);
        group.add(flame);
      }
      group.scale.setScalar(scale);
      group.name='bandit fire';
      group.userData.torchIgnitionBounds=[-.30,0,-.30,.30,.70,.30]; // Fixed local flame extent follows campfire or burning tent scale.
      group.userData.torchIgnitionCoverParent=true; // A burning tent's own canvas is not unrelated cover.
      group.userData.banditFireEffect = { flames, elapsed: deps?.rnd?.() * 10 || 0 };
      _banditFireEffects.add(group);
      return group;
    }
  
    function updateBanditFireEffects(dt) {
      for (const effect of [..._banditFireEffects]) {
        if (!effect.parent) { _banditFireEffects.delete(effect); continue; }
        const state = effect.userData.banditFireEffect;
        state.elapsed += dt;
        for (const flame of state.flames) {
          const f = flame.userData.banditFlame;
          const wave = Math.sin(state.elapsed * 10.5 + f.phase);
          flame.scale.set(
            f.baseScale * (1 + wave * 0.18),
            f.baseScale * (1 - wave * 0.12),
            f.baseScale * (1 + wave * 0.10),
          );
          flame.position.y = f.baseY + Math.sin(state.elapsed * 7.2 + f.phase) * 0.035;
          flame.rotation.y += dt * (1.5 + (f.phase % 1));
          flame.material.opacity = 0.62 + Math.sin(state.elapsed * 13 + f.phase) * 0.13;
        }
      }
    }
  
    
  function buildBanditTentMesh(obj, elevationY, burning = false) {
    if (!_banditTentPiece || !obj || !window.HousePieceGen?.buildGroupFromPiece) return null;
    const centerCol = obj.x + (obj.w || 1) * 0.5; // Used to keep authored House Editor transforms aligned while the runtime wrapper stays interaction-centered.
    const centerRow = obj.y + (obj.h || 1) * 0.5; // Used with centerCol for tent effects, outline, and prop positioning.
    const authored = window.HousePieceGen.buildGroupFromPiece(THREE, _banditTentPiece, obj.x, obj.y, {
      elevationY,
      rotationDeg: obj.rot || 0,
      matCanvas: new THREE.MeshLambertMaterial({ color: 0xc8b58b, map: banditCanvasTexture(), side: THREE.DoubleSide }),
      matDoorOpening: new THREE.MeshBasicMaterial({ color: 0x1a1410, side: THREE.DoubleSide }),
    });
    authored.position.set(-centerCol, -elevationY, -centerRow);
    const group = new THREE.Group();
    authored.userData.banditTentAimSurface = true; // Only the authored canvas/door surfaces count for loot/burn aim; flames and outlines do not.
    group.add(authored);
    group.userData.projectileCoverHeightTiles = 1.7;
    group.userData.projectileCoverRadiusTiles = 1.5;
    group.userData.projectileCoverKind = 'bandit-tent';
    group.userData.banditTent = true;
    if (burning) group.add(buildBanditFireEffect(3.4));
    return group;
  }

  function buildBanditCampfireMesh() {
    const group = window.ProceduralFurniture?.buildFurnitureGroup?.('campfire', 0x6b4a28) || new THREE.Group();
    group.userData.fireHazard = true; // This camp-owned fire may use a procedural or unloaded furniture visual.
    group.add(buildBanditFireEffect(1.15));
    return group;
  }

  const _banditCampMeshes = new Map();
  const _banditChestsByZone = new Map(); // Tile-indexed replacement chests; ordinary world-object probes avoid camp/hostile scans.

  function banditTentCenterPx(obj) {
    return { x: (obj.x + (obj.w || 1) / 2) * deps.TILE, y: (obj.y + (obj.h || 1) / 2) * deps.TILE };
  }

  // Stamp a non-rendering tile marker as the cheap runtime collision mask for
  // a standing tent. game.js's tileSpeedAt reads this marker directly; using
  // TileType.ROCK here also made the terrain renderer grow one rock mound on
  // every footprint tile.
  function _applyBanditTentGridCollision(zoneId, obj) {
    const zi = deps.zoneScenes.get(zoneId);
    if (!zi?.grid || !obj) return [];
    const snapshots = [];
    for (let r = obj.y; r < obj.y + (obj.h || 1); r++) {
      for (let c = obj.x; c < obj.x + (obj.w || 1); c++) {
        const tile = zi.grid?.[r]?.[c];
        if (!tile || (tile._banditTentCollisionId && tile._banditTentCollisionId !== obj.id)) continue;
        if (tile._banditTentCollisionId === obj.id) continue;
        snapshots.push({ c, r });
        tile._banditTentCollisionId = obj.id;
      }
    }
    return snapshots;
  }

  function _restoreBanditTentGridCollision(zoneId, entry) {
    const zi = deps.zoneScenes.get(zoneId);
    if (!zi?.grid || !entry?.collisionTiles?.length) return;
    for (const snap of entry.collisionTiles) {
      const tile = zi.grid?.[snap.r]?.[snap.c];
      if (!tile || tile._banditTentCollisionId !== entry.propId) continue;
      delete tile._banditTentCollisionId;
    }
  }

  function _banditZoneTents(zoneId) {
    const out = [];
    for (const rec of (_banditCampInstances.get(zoneId) || [])) {
      for (const prop of rec.props) if (prop.type === 'tent') out.push(prop);
    }
    return out;
  }

  function _disposeBanditProp(zoneId, entry) {
    entry.disposeCollision?.(); // Revealed treasure chest is retired with its tent record.
    if (entry.chestTileKey) _banditChestsByZone.get(zoneId)?.delete(entry.chestTileKey);
    _restoreBanditTentGridCollision(zoneId, entry);
    if(entry.propId)window.CratePiles?.unregisterPile?.(zoneId,entry.propId);
    const zScene = deps.zoneScenes.get(zoneId)?.scene;
    if (zScene) {
      zScene.remove(entry.mesh);
      if (entry.light) zScene.remove(entry.light);
    }
    entry.mesh.traverse?.(o => { if (o.userData?.banditFireEffect) _banditFireEffects.delete(o); if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose?.(); });
    if (entry.sfxSource) window.Music?.unregisterFurnitureSfxSource(entry.sfxSource);
    window.NearbyVolumeCollision?.invalidate?.();
  }

  function ensureBanditCampMeshes(zoneId) {
    const zi = deps?.zoneScenes?.get?.(zoneId); // The async authored-crate/tent load may finish before a zone scene is registered.
    if (!zi) return;
    let meshes = _banditCampMeshes.get(zoneId);
    if (!meshes) { meshes = new Map(); _banditCampMeshes.set(zoneId, meshes); }
    const live = new Set();
    for (const rec of (_banditCampInstances.get(zoneId) || [])) {
      for (const obj of rec.props) {
        if (obj.destroyed) {
          if (obj.type === 'tent' && obj.chestRevealed && !obj.chestOpened) {
            live.add(obj.id);
            ensureBanditChestMesh(zoneId, rec, obj, zi, meshes);
          }
          continue;
        }
        live.add(obj.id);
        const existing = meshes.get(obj.id);
        if (existing && existing.mesh.parent === zi.scene) continue;
        if (existing) { _disposeBanditProp(zoneId, existing); meshes.delete(obj.id); }
        const gridTile = zi.grid?.[obj.y]?.[obj.x];
        const y = gridTile ? deps.tileSurfaceYInArea(gridTile, zoneId) : deps.NORMAL_TOP;
        if (obj.type === 'tent') {
          const mesh = buildBanditTentMesh(obj, y, !!obj.burning);
          if (!mesh) continue;
          const center = banditTentCenterPx(obj);
          mesh.position.set(center.x / deps.TILE, y, center.y / deps.TILE);
          deps.markOutline(mesh);
          zi.scene.add(mesh);
          const collisionTiles = _applyBanditTentGridCollision(zoneId, obj); // Stored on this prop entry so burn/re-roll restores the exact prior tile data.
          meshes.set(obj.id, { mesh, light: null, sfxSource: null, collisionTiles, propId: obj.id });
          window.NearbyVolumeCollision?.invalidate?.();
        } else if (obj.key === 'campfire' && window.ProceduralFurniture) {
          const mesh = buildBanditCampfireMesh();
          const center = banditTentCenterPx(obj);
          mesh.position.set(center.x / deps.TILE, y, center.y / deps.TILE);
          deps.markOutline(mesh);
          zi.scene.add(mesh);
          const light = new THREE.PointLight(0xff7722, 1.4, 3.5);
          light.position.set(center.x / deps.TILE, y + 0.45, center.y / deps.TILE);
          light.userData.furnitureLightMask = true;
          window.FurnitureLightRegistry?.register(light);
          zi.scene.add(light);
          const sfxDef = window.Music?.resolveFurnitureSfx?.({ sfxKey: 'fireplace' });
          const sfxSource = window.Music?.registerFurnitureSfxSource?.(zoneId, center.x / deps.TILE, center.y / deps.TILE, sfxDef);
          meshes.set(obj.id, { mesh, light, sfxSource, collisionTiles: [], propId: obj.id });
        } else if (obj.key === 'crateStack') {
          // Do not create a non-interactive placeholder while the authored recipe loads.
          // init() invokes ensureBanditCampMeshes again after that promise resolves.
          const recipe=window.AuthoredFurniture?.peek?.('crateStack');
          if(!recipe)continue;
          const mesh=window.AuthoredFurniture.buildGroup(recipe);
          mesh.position.set(obj.x+.5,y,obj.y+.5);
          deps.markOutline(mesh);zi.scene.add(mesh);
          meshes.set(obj.id,{mesh,light:null,sfxSource:null,collisionTiles:[],propId:obj.id});
          window.CratePiles?.registerPile?.({id:obj.id,mapId:zoneId,scene:zi.scene,group:mesh,
            count:obj.crateCount??3,lootable:true,onChange:count=>{obj.crateCount=count;rememberRetirement(rec);}});
        } else if (obj.key && window.ProceduralFurniture) {
          const result = deps.makeDecorativeFurnitureMesh(obj.x, obj.y, obj.key, zi.scene, zoneId);
          if (!result) continue;
          result.mesh.position.y += y;
          if (result.light) result.light.position.y += y;
          meshes.set(obj.id, result);
        }
      }
    }
    for (const [id, entry] of [...meshes]) {
      if (live.has(id)) continue;
      _disposeBanditProp(zoneId, entry);
      meshes.delete(id);
    }
  }

  function senseTargets(scene) {
    if (!scene || !deps?.getCurrentArea) return [];
    const zoneId = deps.getCurrentArea(); // Limits collection to the active camp registry, never cached off-zone props.
    const meshes = _banditCampMeshes.get(zoneId); // Existing prop mesh owners; no scene-wide traversal or duplicate geometry.
    if (!meshes) return [];
    const roots = []; // Living camp tents and fires that Perception can tint as a recognizable landmark.
    for (const record of _banditCampInstances.get(zoneId) || []) {
      const site = record.instance?.site; // Exact temporary-locale camp footprint; every tent shares its center for the 24-tile visibility boundary.
      const anchor = site && Number.isFinite(Number(site.x)) && Number.isFinite(Number(site.y))
        ? { x: Number(site.x) + (Number(site.w) || 1) / 2, z: Number(site.y) + (Number(site.h) || 1) / 2 } : null;
      for (const prop of record.props || []) {
        if (prop.destroyed || (prop.type !== 'tent' && prop.key !== 'campfire')) continue;
        const root = meshes.get(prop.id)?.mesh;
        if (root?.parent === scene && root.visible !== false) roots.push(anchor ? { root, anchor } : root);
      }
    }
    return roots;
  }

  function removeBanditCampProp(zoneId, propId) {
    const meshes = _banditCampMeshes.get(zoneId);
    const entry = meshes?.get(propId);
    if (!entry) return;
    _disposeBanditProp(zoneId, entry);
    meshes.delete(propId);
  }

  // ── Camp lifecycle ────────────────────────────────────────────────

  const _banditCampInstances = new Map();
  const _banditZoneEntryPending = new Set();
  const _banditZoneWorkInFlight = new Set();
  const _seededBanditZones = new Set(); // Hideout-only registrations must not suppress later exterior seeding.
  const _pendingCampCollapseZones = new Set(); // Only zones with a confirmed outdoor captain death need turnover checks.
  const lastClearedSites = new Map(); // Zone -> footprint of its last cleared outdoor camp.
  const retirementLedger = new Map(); // World/cycle-scoped receipts for defeated outdoor camps, including unloaded ones.
  let retirementIdentity = null; // Read world metadata once per world/terrain cycle, never on each camp tick.
  let retirementWorld = null, retirementCycle = null, retirementDirty = false, nextRetirementWrite = 0;
  let retirementRevision = 0; // Deferred member writes can acknowledge only the retirement state captured before worker serialization.
  let retirementNeedsMemberSave = false; // Tent rewards and their consumption must be captured together. // Retry a failed save at the existing camp cadence.

  function loadRetirements() {
    const world = window.__hobunjiPlayerProfile?.worldId;
    const clock = window.CalendarSystem;
    if (!world || !window.WorldMetaStore?.loadBanditRetirements || clock?.isInitialized?.() === false) return false;
    const cycle = Number(clock?.tothalCycle?.() ?? 1);
    const identity = world + '|' + cycle;
    if (identity === retirementIdentity) return true;
    retirementIdentity = identity; retirementWorld = world; retirementCycle = cycle;
    retirementLedger.clear(); lastClearedSites.clear(); retirementRevision++; retirementDirty = false; retirementNeedsMemberSave = false; nextRetirementWrite = 0;
    const saved = window.WorldMetaStore.loadBanditRetirements(world);
    if (saved?.version === 1 && saved.cycle === cycle && Array.isArray(saved.camps)) {
      for (const [zoneId, site] of Object.entries(saved.lastSites || {})) lastClearedSites.set(zoneId, site);
      for (const entry of saved.camps) {
        const site = entry?.site;
        if (typeof entry?.id !== 'string' || typeof entry.zoneId !== 'string' || typeof entry.localeId !== 'string' ||
            !Number.isFinite(entry.due) || !site || ![site.x, site.y, site.w, site.h].every(Number.isInteger) ||
            site.x < 0 || site.y < 0 || site.w <= 0 || site.h <= 0) continue;
        retirementLedger.set(entry.id, entry);
      }
    }
    // A crash between the world receipt and the member quest save must not strand an accepted bounty.
    for (const entry of retirementLedger.values()) {
      const pin = deps?.activeBountyForZone?.(entry.zoneId);
      if (pin?.captainName === entry.captainName) window.BountyBoard?.recordCaptainDeath?.(entry.zoneId, entry.captainName);
    }
    return true;
  }

  function retirementSnapshot() {
    return { version: 1, cycle: retirementCycle, camps: [...retirementLedger.values()], lastSites: Object.fromEntries(lastClearedSites) };
  }

  // The ordinary member serializer (including direct folder snapshots) joins
  // a pending receipt to the reward it represents without an extra frame scan.
  function captureRetirements(world) {
    if (!retirementDirty || world?.id !== retirementWorld) return false;
    world.banditRetirements = retirementSnapshot();
    const clock = window.CalendarSystem;
    if (clock?.getClockAuthority?.() !== 'guest') {
      const day = clock?.getRawDay?.(), time01 = clock?.getRawTime01?.();
      if (Number.isFinite(day) && Number.isFinite(time01)) world.calendar = { ...world.calendar, day, time01 };
    }
    return true;
  }

  function memberSaveCommitted(worldId, expectedRevision = retirementRevision) {
    if (worldId !== retirementWorld || !retirementDirty || expectedRevision !== retirementRevision) return;
    retirementDirty = false;
    retirementNeedsMemberSave = false;
    nextRetirementWrite = 0;
  }

  function flushRetirements(force = false) {
    if (!retirementDirty) return true;
    const now = Date.now();
    if (!force && now < nextRetirementWrite) return false;
    const captureMember = retirementNeedsMemberSave ? deps?.captureMemberWorldData : null;
    const ok = window.WorldMetaStore?.saveBanditRetirements?.(retirementWorld, retirementSnapshot(), captureMember) === true;
    if (ok) memberSaveCommitted(retirementWorld);
    else {
      nextRetirementWrite = now + 5000;
      window.__farmLog?.('[bandits] camp retirement save failed; retrying.', 'warn');
    }
    return ok;
  }

  function rememberRetirement(rec, includeMember = false) {
    if (!rec || rec.hideoutMapId || !rec.captainDefeated || !Number.isFinite(rec.collapseCivilDay) ||
        !rec.instance?.site || !rec.instance.localeId || !loadRetirements()) return;
    const ranks = { grunt: 0, flasker: 0, lieutenant: 0 }; // Restore only remaining non-captain slots, never a fresh gang.
    for (const rank of Object.keys(ranks)) ranks[rank] = Math.max(0, Number(rec.reserveByRank?.[rank]) || 0)
      + (rec.pendingRankClaims?.[rank] || 0);
    for (const actor of deps.hostileObjects || []) {
      if (actor.banditCampInstanceId !== rec.instance.id || !(actor.health > 0)) continue;
      const rank = rec.activeRanksById?.get(actor.id);
      if (Object.hasOwn(ranks, rank)) ranks[rank]++;
    }
    retirementLedger.set(rec.instance.id, {
      id: rec.instance.id, zoneId: rec.zoneId, localeId: rec.instance.localeId, site: { ...rec.instance.site },
      due: rec.collapseCivilDay, discoverySlot: rec.discoverySlot, discoveryKey: rec.discoveryKey,
      tier: rec.tier, captainName: rec.captainName, captainSpeciesId: rec.captainSpeciesId,
      captainGender: rec.captainGender, captainNameSeed: rec.captainNameSeed, ranks,
      props: (rec.props || []).map(prop => ({
        id: prop.id, destroyed: !!prop.destroyed, burning: !!prop.burning,
        lootable: prop.interactable?.lootable, burnable: prop.interactable?.burnable, crateCount: prop.crateCount, chestRevealed: !!prop.chestRevealed, chestOpened: !!prop.chestOpened,
      })),
    });
    retirementRevision++; retirementDirty = true;
    retirementNeedsMemberSave ||= includeMember;
    if (!includeMember || !deps?.captureMemberWorldData) flushRetirements(true); // Reward events use the existing deferred member save; the half-second tick is a fallback.
  }

  function commitRetirementRemoval(ids) {
    // Write the removal before releasing the physical slot. If persistence is unavailable,
    // keep the receipt and camp intact rather than spawning a replacement that a reload can undo.
    const removed = [];
    for (const id of ids) {
      const receipt = retirementLedger.get(id);
      if (receipt) removed.push(receipt);
    }
    if (!removed.length) return true; // Legacy isolated runtime tests and unsaved camps still retire normally.
    if (Date.now() < nextRetirementWrite) return false;
    for (const receipt of removed) {
      retirementLedger.delete(receipt.id);
      lastClearedSites.set(receipt.zoneId, { ...receipt.site }); // Saved in the same write as the removal.
    }
    retirementRevision++; retirementDirty = true;
    if (flushRetirements()) return true;
    for (const receipt of removed) retirementLedger.set(receipt.id, receipt);
    retirementRevision++; retirementDirty = true; // A subsequent retry can persist the current receipts before attempting removal again.
    return false;
  }

  function pendingRetirementsForZone(zoneId) {
    if (!loadRetirements()) return [];
    return [...retirementLedger.values()].filter(entry => entry.zoneId === zoneId);
  }


  function campCivilDay() {
    const clock = window.CalendarSystem;
    const raw = Number(clock?.getRawDay?.() ?? deps?.calendar?.day ?? 1);
    const time = Number(clock?.getRawTime01?.() ?? deps?.calendar?.time01 ?? 0);
    return Number(clock?.civilDayForRawDay?.(raw, time) ?? (raw + (time >= .75 ? 1 : 0)));
  }

  function campZoneOccupied(zoneId) {
    const inZone = area => area === zoneId || window.WildlifeSpawn?.denCavernZoneOf?.(area) === zoneId
      || window.CaveSiteSystem?.profileForMapId?.(area)?.zoneId === zoneId;
    if (inZone(deps.getCurrentArea()) || window.CaveSiteSystem?.isZoneOccupied?.(zoneId)) return true;
    for (const area of window.ActorRegistry?.occupiedAreas?.() || []) if (inZone(area)) return true;
    return false;
  }

  function hasPendingCampCollapse(zoneId) { return _pendingCampCollapseZones.has(zoneId); }

  function campCollapseDue(rec, day) {
    return !rec.hideoutMapId && rec.captainDefeated === true && Number.isFinite(rec.collapseCivilDay) && day >= rec.collapseCivilDay;
  }

  function campWorkInFlight(rec) {
    return rec.fireEscapeInFlight || rec.captainSpawnInFlight || rec.reinforcementSpawnInFlight || rec.initialGuardSpawnInFlight || rec.ambushSpawnInFlight;
  }

  function _campDiscoveryKey(zoneId, slot) { return `camp:${zoneId}:slot:${slot}`; }

  function _nextCampDiscoverySlot(zoneId, tracked) {
    const used = new Set((tracked || []).map(rec => rec.discoverySlot).filter(Number.isInteger));
    for (const entry of retirementLedger.values()) if (entry.zoneId === zoneId && Number.isInteger(entry.discoverySlot)) used.add(entry.discoverySlot); // An unsafe-to-restore footprint still owns its map marker until retired.
    let slot = 0;
    while (used.has(slot)) slot++;
    return slot;
  }

  function _reconcileRememberedCamps(zoneId) {
    const active = (_banditCampInstances.get(zoneId) || [])
      .filter(rec => !isBanditCampCleared(rec))
      .map(rec => ({
        discoveryKey: rec.discoveryKey,
        kind: 'camp', zoneId, label: rec.hideoutMapId ? 'Bandit Hideout' : 'Bandit Camp',
        col: rec.instance.site.x + rec.instance.site.w / 2,
        row: rec.instance.site.y + rec.instance.site.h / 2,
      }));
    window.WildernessMap?.reconcileDiscoveredCamps?.(zoneId, active);
  }

  function banditTierForSite(cfg, view, site) {
    const per = Number(cfg?.difficultyTiers?.tierDistanceTiles || 12);
    const maxTier = Number(cfg?.difficultyTiers?.maxTier ?? 7);
    if (!view?.entry || !(per > 0)) return 0;
    const cx = site.x + site.w / 2, cy = site.y + site.h / 2;
    const dist = Math.hypot(cx - view.entry.x, cy - view.entry.y);
    const geographicTier = deps.clamp(Math.floor(dist / per), 0, maxTier); // Existing distance-based risk remains a strong influence.
    return window.EnemyTierProgression?.rollDangerTier?.(geographicTier, deps.rnd) ?? geographicTier;
  }

  // Only the confirmed death transition can mark a captain dead. Sleeping,
  // captured, unspawned or evicted actors never count as defeated.
  function recordBanditDeath(actor) {
    if (!actor?.banditCampInstanceId || actor.isTribeHunter || actor.isPorakanekiHunter) return false;
    const zoneId = actor.banditCampZoneId || actor.areaId;
    const rec = (_banditCampInstances.get(zoneId) || []).find(r => r.instance.id === actor.banditCampInstanceId);
    if (!rec && !actor.caveSiteMapId && !actor.fortMapId) return false; // A late event from a retired/evicted outdoor roster cannot complete a new bounty.
    if (actor.caveSiteMapId && window.CaveSiteSystem?.recordHideoutDeath?.(actor) !== true) return false; // A retired cave's late or duplicate death cannot complete a new encounter.
    if (actor.fortMapId && window.RuinedForts?.recordDeath?.(actor) !== true) return false;
    const rank = actor.banditCampRank || rec?.activeRanksById?.get(actor.id) || actor.banditRank;
    syncGang(rec); // Succession happens as soon as the fallen bandit leaves the gang.
    if (rank !== 'captain') {
      if (rec?.captainDefeated) rememberRetirement(rec); // Persist surviving roster counts when a remaining resident dies.
      return false;
    }
    if (rec?.captainDefeated) return false;
    if (rec) {
      rec.captainDefeated = true;
      if (!rec.hideoutMapId) {
        rec.collapseCivilDay = campCivilDay() + 1; // First civil midnight strictly after the confirmed death.
        _pendingCampCollapseZones.add(zoneId);
        rec.captainSpawned = true; // A confirmed captain death must never release another captain from reserve.
        if (rec.reserveByRank) rec.reserveByRank.captain = 0;
        rememberRetirement(rec);
        window.__farmLog?.(`[bandits] ${rec.captainName}: camp collapse due civil day ${rec.collapseCivilDay}, once zone is empty.`, 'wildlife');
      }
    }
    window.BountyBoard?.recordCaptainDeath?.(zoneId, rec?.captainName || actor.name);
    return true;
  }

  function isBanditCampCleared(rec) {
    if (rec.hideoutMapId) return !!rec.hideoutState?.occupantsCleared;
    if (rec.fireEscapeQueue?.length || rec.fireEscapeInFlight || rec.captainSpawnInFlight || rec.reinforcementSpawnInFlight || rec.initialGuardSpawnInFlight) return false;
    if (rec.reserveByRank && Object.values(rec.reserveByRank).some(n => n > 0)) return false;
    const view = _banditZoneViews.get(rec.zoneId);
    if (!view) return false;
    if (window.TemporaryLocales.livingTents(view, rec.instance).length) return false;
    for (const c of deps.hostileObjects) {
      if (c.banditCampInstanceId === rec.instance.id && c.health > 0) return false;
    }
    return true;
  }

  const BANDIT_CAMP_BANNER_RADIUS_TILES = 10;
  const BANDIT_CAMP_BANNER_CHECK_INTERVAL_S = 0.5;
  // Each camp's living gang as a fixed group (js/social-groups.js): the captain
  // leads, and a lieutenant takes over when they fall. Road ambushes can reuse it.
  const GANG_RANKS = ['grunt', 'flasker', 'lieutenant', 'captain'];
  const gangGroupId = campId => `bandit-gang:${campId}`;
  function syncGang(rec) {
    if (!window.SocialGroups || !rec) return null;
    const rankOf = new Map();
    for (const c of deps.hostileObjects || []) {
      if (c.banditCampInstanceId !== rec.instance.id || c.banditCompanion || !(c.health > 0)) continue; // The beastmaster's hound already follows its own master.
      rankOf.set(c.id, GANG_RANKS.indexOf(c.banditCampRank || rec.activeRanksById?.get(c.id) || c.banditRank));
    }
    return window.SocialGroups.sync(gangGroupId(rec.instance.id), { kind: 'bandit-gang', members: [...rankOf.keys()],
      chooseLeader: (ids, previous) => ids.reduce((best, id) => rankOf.get(id) > rankOf.get(best) ? id : best, ids.includes(previous) ? previous : ids[0]) });
  }

  let _banditCampBannerAccum = 0;
  const _banditCampBannerInside = new Map();
  function updateBanditCampBanners(dt) {
    _banditCampBannerAccum += dt;
    if (_banditCampBannerAccum < BANDIT_CAMP_BANNER_CHECK_INTERVAL_S) return;
    _banditCampBannerAccum = 0;
    processPendingCampCollapses(); // Existing half-second local tick, including town/interiors; no ordinary-camp scan.
    updatePreparedCamp(); // Reuse the existing half-second cadence; no additional frame loop.
    if (!deps.isZoneArea(deps.getCurrentArea())) return;
    const live = new Set();
    for (const rec of (_banditCampInstances.get(deps.getCurrentArea()) || [])) {
      syncGang(rec);
      if (isBanditCampCleared(rec)) {
        window.WildernessMap?.forgetDiscoveredThreat?.(rec.discoveryKey);
        continue;
      }
      live.add(rec.instance.id);
      const col = rec.instance.site.x + rec.instance.site.w / 2;
      const row = rec.instance.site.y + rec.instance.site.h / 2;
      const distTiles = Math.hypot(col - deps.player.x / deps.TILE, row - deps.player.y / deps.TILE);
      const inside = distTiles <= BANDIT_CAMP_BANNER_RADIUS_TILES;
      if (inside && !_banditCampBannerInside.get(rec.instance.id)) {
        const label = rec.hideoutMapId ? 'Bandit Hideout' : 'Bandit Camp'; // Distinguish entrances from exterior camps.
        deps.showZoneBanner(rec.captainName ? `${rec.captainName}'s ${label}` : label);
      }
      _banditCampBannerInside.set(rec.instance.id, inside);
    }
    for (const id of _banditCampBannerInside.keys()) {
      if (!live.has(id)) _banditCampBannerInside.delete(id);
    }
  }

  const PERCEPTION_CHECK_INTERVAL_S = 0.6;
  let _perceptionCheckAccum = 0;
  const DEFAULT_PERCEPTION_TILES = 6;
  const PERCEPTION_TILES_MULTIPLIER = 4;
  const _perceivedThreats = new Map();

  function forgetDenPerception(denKey) {
    if (!denKey) return false;
    const key = 'den:' + denKey; // Same discovery key updateCompanionPerception uses when a companion first marks this den.
    const removed = _perceivedThreats.delete(key);
    window.WildernessMap?.forgetDiscoveredThreat?.(key); // Also clears any saved waypoint that still points at the den's old physical site.
    return removed;
  }

  function _companionPerceptionRangePx(c) {
    return (c.def?.perceptionTiles ?? DEFAULT_PERCEPTION_TILES) * PERCEPTION_TILES_MULTIPLIER * deps.TILE;
  }

  function updateCompanionPerception(dt) {
    _perceptionCheckAccum += dt;
    if (_perceptionCheckAccum < PERCEPTION_CHECK_INTERVAL_S) return;
    _perceptionCheckAccum = 0;

    for (const [key, info] of _perceivedThreats) {
      if (info.kind === 'camp') {
        const rec = (_banditCampInstances.get(info.zoneId) || []).find(r => r.instance.id === info.instanceId);
        if (!rec || isBanditCampCleared(rec)) {
          _perceivedThreats.delete(key);
          window.WildernessMap?.forgetDiscoveredThreat?.(info.discoveryKey || key);
        }
      } else if (info.kind === 'den') {
        if (!deps.isDenPackAlive(info.denKey)) {
          _perceivedThreats.delete(key);
        }
      }
    }

    if (!deps.isZoneArea(deps.getCurrentArea())) return;
    const layout = deps.zoneLayouts.get(deps.getCurrentArea());
    for (const c of deps.companionObjects) {
      if (c.health <= 0 || c.areaId !== deps.getCurrentArea()) continue;
      if ((c.master || deps.player) !== deps.player) continue;
      const rangePx = _companionPerceptionRangePx(c);
      const label = c.name || c.def?.label || 'Your companion';

      for (const den of (layout?.dens || [])) {
        const denKey = deps.denKeyFor(deps.getCurrentArea(), den);
        const key = 'den:' + denKey;
        if (_perceivedThreats.has(key) || !deps.isDenPackAlive(denKey)) continue;
        const col = den.x + (den.w || 1) / 2, row = den.y + (den.h || 1) / 2;
        if (Math.hypot(col * deps.TILE - c.x, row * deps.TILE - c.y) > rangePx) continue;
        const info = { discoveryKey: key, kind: 'den', zoneId: deps.getCurrentArea(), denKey, col, row, label: 'Animal Den' };
        _perceivedThreats.set(key, info);
        window.WildernessMap?.rememberDiscoveredThreat?.(key, info);
        deps.requestCompanionDiscovery?.(c, 'animal-den');
        deps.showToast(`${label} senses an animal den nearby — marked on the map!`, false);
      }
    }
  }

  const ENCOUNTER_CHECK_INTERVAL_S = 5;
  const ENCOUNTER_CHANCE_PER_CHECK = 0.05;
  const ENCOUNTER_COOLDOWN_S = 100;
  const ENCOUNTER_MOVE_SPEED_MIN_PXS = 5;
  const ENCOUNTER_MIN_SPAWN_TILES = 4;
  const ENCOUNTER_MAX_SPAWN_TILES = 6;
  const ENCOUNTER_NEARBY_HOSTILE_TILES = 16;
  const ENCOUNTER_MAX_ACTIVE_S = 180;

  let _encounterCheckAccum = 0;
  let _encounterCooldownRemaining = 0;
  let _activeAmbush = null;

  function _ambushSourceCamp(zoneId) {
    const candidates = (_banditCampInstances.get(zoneId) || [])
      .filter(rec => !rec.hideoutMapId && !isBanditCampCleared(rec) && !_perceivedThreats.has('camp:' + rec.instance.id));
    if (!candidates.length) return null;
    return candidates[Math.floor(deps.rnd() * candidates.length)];
  }

  function _bestAlertCompanion() {
    for (const c of deps.companionObjects) {
      if (c.health <= 0 || c.areaId !== deps.getCurrentArea()) continue;
      if ((c.master || deps.player) !== deps.player) continue;
      return c;
    }
    return null;
  }

  function revealCampFromTracking(rec, companion) {
    const key = 'camp:' + rec.instance.id;
    if (!rec || isBanditCampCleared(rec) || _perceivedThreats.has(key)) return false;
    const col = rec.instance.site.x + rec.instance.site.w / 2, row = rec.instance.site.y + rec.instance.site.h / 2;
    const info = { discoveryKey: rec.discoveryKey, kind: 'camp', zoneId: rec.zoneId, instanceId: rec.instance.id, col, row, label: 'Bandit Camp' };
    _perceivedThreats.set(key, info);
    window.WildernessMap?.rememberDiscoveredThreat?.(rec.discoveryKey, info);
    const label = companion?.name || companion?.def?.label || 'Your companion';
    deps.requestCompanionDiscovery?.(companion, 'bandit-camp-tracks');
    deps.showToast(`${label} found tracks leading to a bandit camp — marked on the map!`, false);
    return true;
  }

  async function _spawnAmbushBandit(rec, x, y) {
    const c = await spawnConfiguredBandit(rec, 'grunt', x, y, {
      zoneId: rec.zoneId,
      extra: { state: 'idle', isAmbushBandit: true, banditAmbushSourceId: rec.instance.id }, // Retire surviving ambushers with their source camp.
    });
    if (!c) return null;
    deps.hostileObjects.add(c);
    return c;
  }

  async function _tryStartRoadAmbush(zoneId) {
    const rec = _ambushSourceCamp(zoneId);
    if (!rec) return;
    rec.ambushSpawnInFlight = true; // Prevent camp retirement during an asynchronous ambush build.
    try {
    const angle = deps.rnd() * Math.PI * 2;
    const dist = deps.TILE * (ENCOUNTER_MIN_SPAWN_TILES + deps.rnd() * (ENCOUNTER_MAX_SPAWN_TILES - ENCOUNTER_MIN_SPAWN_TILES));
    const originX = deps.player.x + Math.cos(angle) * dist;
    const originY = deps.player.y + Math.sin(angle) * dist;
    const spacing = deps.TILE * 0.9;
    const sideAngle = angle + Math.PI / 2;
    const banditIds = new Set();
    for (const side of [-1, 1]) {
      const x = originX + Math.cos(sideAngle) * spacing * side * 0.5;
      const y = originY + Math.sin(sideAngle) * spacing * side * 0.5;
      const c = await _spawnAmbushBandit(rec, x, y);
      if (c) banditIds.add(c.id);
    }
    if (!banditIds.size) return;
    _activeAmbush = { campRec: rec, banditIds, elapsedS: 0 };
    deps.showToast('Bandits ambush you!', true);
    window.__farmLog?.('[bandits] road ambush: 2 grunts sprung near the player, tied to camp ' + rec.instance.id + '.', 'wildlife');
    } finally { rec.ambushSpawnInFlight = false; }
  }

  // A bandit wagon instead, once the town is worth the trouble (js/vehicles/enemy-wagons.js). It roams, so it needs no
  // camp here; beating it can still give one away.
  let _wagonEncounterPending = false;
  async function _tryStartWagonEncounter(zoneId) {
    if (_wagonEncounterPending) return;
    _wagonEncounterPending = true;
    try {
      const rec = _ambushSourceCamp(zoneId), T = deps.TILE;
      const cfg = rec?.cfg || await window.BanditCombat.loadGangConfig();
      const tier = rec?.tier ?? banditTierForSite(cfg, _banditZoneViews.get(zoneId), { x: deps.player.x / T, y: deps.player.y / T, w: 0, h: 0 });
      const started = await window.EnemyWagons.startEncounter(tier);
      if (!started) { // No room, or one is about already: they come on foot.
        if (deps.getCurrentArea() === zoneId && !window.BarrelRaiders?.raid) await _tryStartRoadAmbush(zoneId);
        return;
      }
      _activeAmbush = { campRec: rec, banditIds: new Set(started.members.map(c => c.id)), members: started.members, elapsedS: 0 };
      window.__farmLog?.('[bandits] random encounter: a wagon, tier ' + tier + '.', 'wildlife');
    } finally { _wagonEncounterPending = false; }
  }

  function _resolveAmbushVictory(ambush) {
    const rec = ambush.campRec;
    if (!rec || ambush.members?.some(c => c.health > 0)) return; // No camp to track to, or they left with the map instead of dying.
    const companion = _bestAlertCompanion();
    if (!companion) return;
    revealCampFromTracking(rec, companion);
  }

  function updateRandomEncounters(dt) {
    const zoneId = deps.getCurrentArea();
    if (!deps.isZoneArea(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId)) { _encounterCheckAccum = 0; return; }

    if (_activeAmbush) {
      let anyAlive = false;
      for (const c of deps.hostileObjects) {
        if (_activeAmbush.banditIds.has(c.id) && c.health > 0) { anyAlive = true; break; }
      }
      _activeAmbush.elapsedS += dt;
      if (!anyAlive) _resolveAmbushVictory(_activeAmbush);
      if (!anyAlive || _activeAmbush.elapsedS >= ENCOUNTER_MAX_ACTIVE_S) {
        _activeAmbush = null;
        _encounterCooldownRemaining = ENCOUNTER_COOLDOWN_S;
      }
      return;
    }

    if (_encounterCooldownRemaining > 0) {
      _encounterCooldownRemaining -= dt;
      return;
    }

    if ((window.TothalBlizzard?.isShelteringFor?.(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId))) {
      _encounterCheckAccum = 0; // Road ambushes must not start while every camp is sheltering; existing active fights still resolve normally.
      return;
    }

    if (Math.hypot(deps.player.vx || 0, deps.player.vy || 0) < ENCOUNTER_MOVE_SPEED_MIN_PXS) {
      _encounterCheckAccum = 0;
      return;
    }

    _encounterCheckAccum += dt;
    if (_encounterCheckAccum < ENCOUNTER_CHECK_INTERVAL_S) return;
    _encounterCheckAccum = 0;

    const nearbyHostileRangePx = deps.TILE * ENCOUNTER_NEARBY_HOSTILE_TILES;
    for (const c of deps.hostileObjects) {
      if (c.health <= 0) continue;
      if (Math.hypot(c.x - deps.player.x, c.y - deps.player.y) <= nearbyHostileRangePx) return;
    }

    if (_wagonEncounterPending || deps.rnd() > ENCOUNTER_CHANCE_PER_CHECK) return;
    const wagonShare = window.EnemyWagons?.encounterShare?.() || 0;
    if (wagonShare > 0 && deps.rnd() < wagonShare) { _tryStartWagonEncounter(zoneId).catch(error => console.error('[bandits] wagon encounter failed:', error)); return; }
    _tryStartRoadAmbush(zoneId);
  }

  const SIMPLE_HYDRA_DELAY_S = 5;
  const SIMPLE_HYDRA_DEFAULT_BURN_S = 8;
  const SIMPLE_HYDRA_REINFORCEMENT_RANKS = ['grunt', 'flasker', 'lieutenant'];

  // Use a free tile immediately outside the burning footprint; the tent remains
  // solid until the burn finishes. Resolve once per ignition, not per actor/frame.
  function tentEscapePoint(rec, tent) {
    const view = _banditZoneViews.get(rec.zoneId);
    const center = banditTentCenterPx(tent);
    if (!view) return [{ x: rec.homeX ?? center.x, y: rec.homeY ?? center.y }]; // Headless fixtures and pre-geometry compatibility.
    const grid = deps.zoneScenes?.get(rec.zoneId)?.grid;
    const right = tent.x + (tent.w || 1), bottom = tent.y + (tent.h || 1);
    const baseHeight = view.tiles[tent.y]?.[tent.x]?.height;
    const candidates = []; // Reuse one list for expanding the perimeter if the first ring is obstructed.
    for (let radius = 1; radius <= 4 && !candidates.length; radius++) {
      for (let y = tent.y - radius; y < bottom + radius; y++) {
        for (let x = tent.x - radius; x < right + radius; x++) {
          if (x >= tent.x && x < right && y >= tent.y && y < bottom && !tent.destroyed) continue;
          const tile = view.tiles[y]?.[x];
          const runtimeTile = grid?.[y]?.[x];
          if (!window.WildernessPlacementRules.tentEscapeTerrainAllowed(tile,runtimeTile,baseHeight,rec.instance.id)) continue;
          const px = (x + .5) * deps.TILE, py = (y + .5) * deps.TILE;
          candidates.push({ x: px, y: py, distance: Math.hypot(px - rec.homeX, py - rec.homeY) });
        }
      }
    }
    candidates.sort((a, b) => a.distance - b.distance);
    return candidates; // Never put an escapee on a solid tile just to satisfy the quota.
  }

  // A reinforcement walks down the tent's own outward centerline. The
  // stamped footprint remains solid to everyone else, including this actor
  // after it has crossed the threshold. No extra collision-provider scan.
  function tentExitPlan(rec, tent) {
    const center = banditTentCenterPx(tent);
    const front = ((Math.round((Number(tent.rot) || 0) / 90) % 4) + 4) % 4;
    const [dx, dy] = [[0, 1], [1, 0], [0, -1], [-1, 0]][front]; // Same +row convention as hunting camps.
    const edge = (dx ? tent.w : tent.h) * deps.TILE / 2; // Distance from center to front footprint edge.
    const halfDoor = (dx ? tent.h : tent.w) * deps.TILE * 0.38; // Garanki's doorway spans 80% of the resized canvas width.
    const distance = edge + deps.TILE * 0.65; // Clear the entire ground collider before restoring normal AI.
    return { tentId: tent.id, campId: rec.instance.id, zoneId: rec.zoneId,
      startX: center.x, startY: center.y, dx, dy, edge, halfDoor,
      exitX: center.x + dx * distance, exitY: center.y + dy * distance };
  }

  function allowsTentExitStep(actor, area, tentId, x, y, fromX, fromY, half = 0) {
    const p = actor?._banditTentExit;
    if (!actor?.isBandit || !p || p.tentId !== tentId || p.zoneId !== area || actor.areaId !== area ||
        actor.banditCampInstanceId !== p.campId || ![x,y,fromX,fromY].every(Number.isFinite)) return false;
    const progress = (fromX-p.startX)*p.dx + (fromY-p.startY)*p.dy;
    const next = (x-p.startX)*p.dx + (y-p.startY)*p.dy;
    const side = (x-p.startX)*p.dy - (y-p.startY)*p.dx;
    const actualProgress = (actor.x-p.startX)*p.dx + (actor.y-p.startY)*p.dy;
    // Pure predicate: speculative path probes cannot consume permission, walk
    // backwards, cross another tent, or reopen the door from outside.
    const bodyClear = p.edge + Math.max(0,half) * deps.TILE; // A center outside the tent may still have its back foot inside.
    return Number.isFinite(actualProgress) && actualProgress >= -0.001 && actualProgress <= bodyClear &&
      progress >= -0.001 && progress <= bodyClear && next >= Math.max(progress,actualProgress) - 0.001 &&
      Math.abs(side) + half * deps.TILE <= p.halfDoor;
  }

  function advanceTentExit(actor, dt, moveToward) {
    const p = actor._banditTentExit; // Only the staged camp reinforcement owns this short route.
    if (!p) return { moving:false, aimAngle:actor.facing || 0 };
    const aimAngle = Math.atan2(p.dy, p.dx);
    if (actor.banditCampInstanceId !== p.campId || actor.areaId !== p.zoneId ||
        !actor.isBandit || !Number.isFinite(actor.x) || !Number.isFinite(actor.y)) {
      delete actor._banditTentExit;
      return { moving:false, aimAngle };
    }
    const clear = () => (actor.x-p.startX)*p.dx + (actor.y-p.startY)*p.dy >= p.edge + deps.TILE*0.5;
    if (clear()) {
      delete actor._banditTentExit;
      return { moving:false, aimAngle };
    }
    const moving = moveToward(actor,p.exitX,p.exitY,actor.def?.moveSpeed || deps.TILE,dt,{pursuit:false,tentExit:true});
    if (clear()) {
      delete actor._banditTentExit;
      window.__farmLog?.('[bandits] ' + actor.id + ' cleared the one-way tent doorway.', 'wildlife');
    }
    return { moving, aimAngle };
  }

  // Test all corners of the destination against the existing camp placement
  // view. A blocked entrance is not a reason to spend a reserve slot.
  function validCampExteriorPoint(rec, x, y, baseHeight, ownTentId = null) {
    const view = _banditZoneViews.get(rec.zoneId);
    if (!view) return true; // Headless lifecycle fixtures have no stamped view.
    const grid = deps.zoneScenes?.get(rec.zoneId)?.grid;
    const half = deps.TILE * 0.45;
    for (const [ox,oy] of [[0,0],[-half,-half],[half,-half],[-half,half],[half,half]]) {
      const col = Math.floor((x+ox)/deps.TILE), row = Math.floor((y+oy)/deps.TILE);
      const tile = view.tiles[row]?.[col], runtime = grid?.[row]?.[col]; // Separate authored occupancy from live terrain.
      const ownTile = ownTentId != null && tile?.occupiedBy === ownTentId;
      if (runtime?.incline || runtime?.mapBoundary || (runtime && deps.TileType &&
          (runtime.type === deps.TileType.ROCK || runtime.type === deps.TileType.SHRUB))) return false;
      if (!window.WildernessPlacementRules.tentEscapeTerrainAllowed(tile,
          ownTile && runtime?._banditTentCollisionId === ownTentId ? null : runtime,
          baseHeight,ownTile ? ownTentId : rec.instance.id)) return false;
    }
    return !window.WorldCollision?.blocksBox?.(rec.zoneId,x/deps.TILE,y/deps.TILE,0.45);
  }

  function validTentExitRoute(rec,tent,plan,baseHeight) {
    // Check the whole straight route with a conservative body radius, not just
    // the destination. This runs once per reinforcement, not every frame.
    const length = plan.edge + deps.TILE*.65;
    const steps = Math.ceil(length/(deps.TILE*.2));
    for (let i=0;i<=steps;i++) {
      const distance=length*i/steps;
      if (!validCampExteriorPoint(rec,plan.startX+plan.dx*distance,plan.startY+plan.dy*distance,
          baseHeight,tent.id)) return false;
    }
    return true;
  }

  function simpleHydraPoint(rec, exterior = false) {
    const view = _banditZoneViews.get(rec.zoneId);
    const tents = rec.props.filter(o => o.type === 'tent');
    if (!exterior) {
      const intact = tents.filter(t => !t.destroyed && !t.burning);
      const plans = intact.map(t => ({ tent:t, plan:tentExitPlan(rec,t) })).filter(({tent,plan}) =>
        validTentExitRoute(rec,tent,plan,view?.tiles[tent.y]?.[tent.x]?.height));
      if (plans.length) {
        const plan = plans[Math.floor(deps.rnd()*plans.length)].plan;
        return { x:plan.startX, y:plan.startY, tentExit:plan };
      }
      if (intact.length) return null; // Retry instead of spawning inside a sealed tent.
    }
    const homeHeight = view?.tiles[Math.floor(rec.homeY/deps.TILE)]?.[Math.floor(rec.homeX/deps.TILE)]?.height;
    if (exterior || view) {
      for (let i=0;i<12;i++) {
        const angle = deps.rnd() * Math.PI * 2;
        const distance = deps.TILE * (1.0 + deps.rnd() * 2.6);
        const x = rec.homeX + Math.cos(angle)*distance, y = rec.homeY + Math.sin(angle)*distance;
        if (validCampExteriorPoint(rec,x,y,homeHeight)) return { x,y };
      }
      for (const tent of tents) {
        const point = tentEscapePoint(rec,tent).find(p => validCampExteriorPoint(rec,p.x,p.y,homeHeight));
        if (point) return point;
      }
    }
    return validCampExteriorPoint(rec,rec.homeX,rec.homeY,homeHeight) ? { x:rec.homeX,y:rec.homeY } : null;
  }

  // Reinforcement ranks are drawn in proportion to what is left in the camp's reserve, so a
  // camp refills with the same mix it was staged with (a lone Flasker is not as likely as
  // the dozen grunts beside it).
  function simpleHydraRank(rec) {
    let total = 0;
    for (const rank of SIMPLE_HYDRA_REINFORCEMENT_RANKS) total += Math.max(0, rec.reserveByRank[rank] || 0);
    if (!(total > 0)) return null;
    let roll = deps.rnd() * total;
    for (const rank of SIMPLE_HYDRA_REINFORCEMENT_RANKS) {
      roll -= Math.max(0, rec.reserveByRank[rank] || 0);
      if (roll < 0) return rank;
    }
    return SIMPLE_HYDRA_REINFORCEMENT_RANKS.find(rank => (rec.reserveByRank[rank] || 0) > 0) || null;
  }

  // One Flasker per `regularBanditsPerFlasker` grunts (the plain "Bandit" rank).
  function flaskerCountForGrunts(comp, grunts) {
    const perFlasker = Math.max(1, Math.floor(Number(comp?.regularBanditsPerFlasker) || 4));
    return Math.floor(Math.max(0, grunts) / perFlasker);
  }

  function rollGangComposition(cfg) {
    const comp = cfg?.gangComposition || {};
    const grunts = (comp.gruntsMin ?? 3) + Math.floor(deps.rnd() * Math.max(1, (comp.gruntsMax ?? 6) - (comp.gruntsMin ?? 3) + 1));
    const lieutenants = (comp.lieutenantsMin ?? 1) + Math.floor(deps.rnd() * Math.max(1, (comp.lieutenantsMax ?? 2) - (comp.lieutenantsMin ?? 1) + 1));
    const flaskers = flaskerCountForGrunts(comp, grunts); // One Flasker per four regular bandits (gangComposition.regularBanditsPerFlasker).
    return { grunt: grunts, flasker: flaskers, lieutenant: lieutenants, captain: Math.max(1, Number(comp.captains ?? 1)) };
  }

  // Hideouts share the outdoor camp registry but never stamp exterior props
  // or run the tent reinforcement loop. Their population is owned by cave state.
  function registerHideout(profile, state, site, cfg) {
    if (!deps || !profile || !state || !site || !cfg) return null;
    const zoneId = profile.zoneId;
    const tracked = _banditCampInstances.get(zoneId) || [];
    const id = 'hideout:' + profile.signature; // Stable identity across cave unloads.
    const existing = tracked.find(r => r.instance.id === id);
    if (existing && existing.hideoutState === state) return existing;
    if (existing) tracked.splice(tracked.indexOf(existing), 1);
    if (!state.hideoutGang) {
      const pin = deps.activeBountyForZone?.(zoneId), minTier = profile.minTier || 0; // Ruined forts hold only high-star gangs.
      const usePin = pin && pin.tier >= minTier && !tracked.some(r => r.captainName === pin.captainName);
      const identity = usePin ? pin : window.BountyBoard?.createCaptainIdentity?.(cfg); // Choose full identity before posting or spawning.
      const composition = rollGangComposition(cfg);
      const ranks = ['captain', ...Array(composition.lieutenant).fill('lieutenant'), ...Array(composition.flasker).fill('flasker'), ...Array(composition.grunt).fill('grunt')]; // Captain always gets a safe tile even in cramped caves.
      state.hideoutGang = {
        captainName: identity?.captainName || window.BanditCombat.randomName?.('captain') || 'Bandit Captain',
        captainSpeciesId: identity?.captainSpeciesId || null, captainGender: identity?.captainGender || null,
        captainNameSeed: identity?.captainNameSeed || null,
        tier: usePin ? pin.tier : Math.max(minTier, banditTierForSite(cfg, _banditZoneView(zoneId), site)),
        ranks, deadSlots: [], captainDefeated: false,
      };
      state.occupantsCleared = false; // Migrate old shallow encounters exactly once.
      window.CaveSiteSystem?.saveHideoutState?.();
    }
    const gang = state.hideoutGang;
    const rec = {
      zoneId, cfg, hideoutMapId: profile.mapId, hideoutState: state,
      instance: { id, site, localeId: 'cave_bandit_hideout', stampedObjectIds: [], removedObjectSnapshots: [] },
      discoveryKey: 'camp:' + id, props: [], gangIds: new Set(),
      tier: gang.tier, captainName: gang.captainName, captainSpeciesId: gang.captainSpeciesId,
      captainGender: gang.captainGender, captainNameSeed: gang.captainNameSeed, captainDefeated: !!gang.captainDefeated,
    };
    tracked.push(rec);
    _banditCampInstances.set(zoneId, tracked);
    return rec;
  }

  function forgetHideout(mapId) {
    for (const tracked of _banditCampInstances.values()) {
      const index = tracked.findIndex(r => r.hideoutMapId === mapId); // Remove only this cave's registration.
      if (index >= 0) {
        window.WildernessMap?.forgetDiscoveredThreat?.(tracked[index].discoveryKey);
        tracked.splice(index, 1);
      }
    }
  }

  function invalidateHideoutRegistrations() {
    // A restored cave save owns new state objects. Never keep registry
    // references to the retired objects or their old captain-death flags.
    for (const [zoneId, tracked] of _banditCampInstances) {
      for (let i = tracked.length - 1; i >= 0; i--) {
        if (!tracked[i].hideoutMapId) continue;
        tracked.splice(i, 1);
        _seededBanditZones.delete(zoneId);
      }
    }
  }

  // Ruined forts pass `fortMapId` (their casualty ledger) and the area being staged.
  function spawnHideoutMember(rec, slot, x, y, { areaId = rec.hideoutMapId, fortMapId = null, rank = rec.hideoutState.hideoutGang.ranks[slot], defOverride, extra } = {}) {
    return window.BanditCombat.makeEntity(rec.cfg, rank, rec.tier, x, y, {
      zoneId: areaId, nameOverride: rank === 'captain' ? rec.captainName : undefined,
      captainIdentity: rank === 'captain' ? rec : null, ...(defOverride ? { defOverride } : {}),
      extra: { homeX: x, homeY: y, state: 'idle', ...(fortMapId ? { fortMapId } : { caveSiteMapId: rec.hideoutMapId }), hideoutSlot: slot,
        banditCampInstanceId: rec.instance.id, banditCampZoneId: rec.zoneId, banditCampRank: rank, ...extra },
    });
  }

  // Only one nearby camp retains prepared reserve portrait canvases. They never enter the
  // scene, hostile registry, gang IDs or reserve claims until the normal spawn.
  const PREPARE_RADIUS_TILES = 48, RELEASE_RADIUS_TILES = 64; // Distance hysteresis bounds retained portraits.
  const MAX_PREPARED_RESERVES = 10; // Covers the normal maximum gang; corrupt/legacy inflated reserves cannot exhaust memory.
  const MAX_PREPARED_CANVAS_BYTES = 8 * 1024 * 1024; // Bound unique RGBA backing-store bytes, not total process memory.
  const MIN_PREP_INTERVAL_MS = 1500; // Avoid a steady stream of expensive portrait baking while exploring.
  let nextPreparationAt = 0; // Global real-time cooldown, including when switching camps.
  let idlePreparation = null; // At most one browser idle callback; never force a bake into a busy frame.
  const PREPARE_RANKS = ['grunt', 'lieutenant', 'flasker', 'captain']; // Ordinary support first, captain included.
  let preparedCamp = null, preparingSlot = null; // One background build at a time across all camps.
  const prepareStats = { ready: 0, reused: 0, coldEscapes: 0, pendingEscapes: 0, warmEscapes: 0, cancelled: 0, failed: 0, lastBuildMs: 0 }; // Mobile diagnostic counters.

  function clearPreparedCamp(rec = preparedCamp) {
    if (!rec) return;
    for (const slot of rec.preparedReserve || []) {
      slot.cancelled = true;
      slot.release(null); // Cancellation also releases a build that has not reached the gate yet.
      prepareStats.cancelled++;
    }
    rec.preparedReserve = [];
    rec.reservePrepBudgetFull = false;
    if (preparedCamp === rec) {
      preparedCamp = null;
      if (idlePreparation) { window.cancelIdleCallback?.(idlePreparation.id); idlePreparation = null; }
    }
  }

  function prepareReserveSlot(rec, rank) {
    let release;
    const gate = new Promise(resolve => { release = resolve; }); // Resolved exactly once by spawn or eviction.
    const slot = { rank, release, ready: false, started: window.performance?.now?.() ?? Date.now() };
    (rec.preparedReserve ||= []).push(slot);
    preparingSlot = slot;
    slot.promise = spawnConfiguredBandit(rec, rank, rec.homeX, rec.homeY, {
      zoneId: rec.zoneId, nameOverride: rank === 'captain' ? rec.captainName : undefined,
      captainIdentity: rank === 'captain' ? rec : null,
      extra: { banditCampInstanceId: rec.instance.id, banditCampZoneId: rec.zoneId, banditCampRank: rank }, // Name and loadout adapters see the same camp identity before release.
      prepareCampSpawn: async (metrics = {}) => {
        slot.canvasBytes = Math.max(0, Number(metrics.canvasBytes) || 0); // Backing store estimate for the retained canvases.
        const retainedBytes = (rec.preparedReserve || []).reduce((sum, entry) => sum + (entry.canvasBytes || 0), 0);
        if (retainedBytes > MAX_PREPARED_CANVAS_BYTES && (rec.preparedReserve || []).includes(slot)) {
          slot.cancelled = true;
          slot.release(null);
          rec.reservePrepBudgetFull = true; // Stop trying the same oversized slot every half-second.
        }
        if (!slot.cancelled) {
          slot.ready = true;
          prepareStats.ready++;
          prepareStats.lastBuildMs = Math.round((window.performance?.now?.() ?? Date.now()) - slot.started);
        }
        if (preparingSlot === slot) preparingSlot = null;
        const point = await gate;
        const valid = () => rec.zoneId === deps.getCurrentArea() &&
          (_banditCampInstances.get(rec.zoneId) || []).includes(rec) &&
          !window.TothalBlizzard?.isShelteringFor?.(rec.zoneId) &&
          !window.HarlyaoNightMarch?.suppressesExterior?.(rec.zoneId);
        return point && valid() ? { ...point, valid } : null;
      },
    }).then(actor => {
      if (!actor && !slot.cancelled && !slot.ready) {
        prepareStats.failed++;
        rec.nextReservePrepAt = (window.performance?.now?.() ?? Date.now()) + 2000; // Bound repeated failed portrait requests.
      }
      return actor;
    }).catch(error => {
      prepareStats.failed++;
      rec.nextReservePrepAt = (window.performance?.now?.() ?? Date.now()) + 2000;
      deps.debugLog?.('Bandit reserve preparation failed: ' + error.message, 'warn');
      return null;
    }).finally(() => {
      if (preparingSlot === slot) preparingSlot = null;
      const index = rec.preparedReserve?.indexOf(slot) ?? -1;
      if (index >= 0) rec.preparedReserve.splice(index, 1);
    });
    return slot;
  }

  function updatePreparedCamp(inIdleBudget = false) {
    if (!deps || !campsEnabled || !window.BanditCombat?.supportsPreparedCampSpawn) {
      clearPreparedCamp();
      return;
    }
    const zone = deps.getCurrentArea();
    const distance = rec => Math.hypot(rec.homeX - deps.player.x, rec.homeY - deps.player.y) / deps.TILE;
    const eligible = rec => !rec.hideoutMapId && rec.reserveByRank && rec.activeRanksById &&
      PREPARE_RANKS.some(rank => (rec.reserveByRank[rank] || 0) > 0);
    if (!deps.isZoneArea(zone) || window.TothalBlizzard?.isShelteringFor?.(zone) ||
        window.HarlyaoNightMarch?.suppressesExterior?.(zone)) {
      clearPreparedCamp();
      return;
    }
    const recs = _banditCampInstances.get(zone) || [];
    if (preparedCamp && (preparedCamp.zoneId !== zone || !recs.includes(preparedCamp) ||
        !eligible(preparedCamp) || distance(preparedCamp) > RELEASE_RADIUS_TILES)) clearPreparedCamp();
    let closest = null, closestDistance = PREPARE_RADIUS_TILES;
    for (const rec of recs) {
      if (!eligible(rec)) continue;
      const d = distance(rec);
      if (d <= closestDistance) { closest = rec; closestDistance = d; }
    }
    if (closest && (!preparedCamp || (closest !== preparedCamp && closestDistance + 8 < distance(preparedCamp)))) {
      clearPreparedCamp();
      preparedCamp = closest;
    }
    const rec = preparedCamp;
    if (!rec || preparingSlot || idlePreparation || rec.reservePrepBudgetFull || rec.initialGuardsPending || rec.initialGuardSpawnInFlight ||
        rec.fireEscapeQueue?.length || rec.fireEscapeInFlight ||
        (rec.preparedReserve?.length || 0) >= MAX_PREPARED_RESERVES ||
        (window.performance?.now?.() ?? Date.now()) < (rec.nextReservePrepAt || 0)) return;
    const now = window.performance?.now?.() ?? Date.now();
    if (now < nextPreparationAt) return; // One paced bake, never a burst of queued speculative work.
    const rank = PREPARE_RANKS.find(r => (rec.reserveByRank[r] || 0) >
      (rec.preparedReserve || []).filter(slot => slot.rank === r).length);
    if (!rank) return; // Fully prepared camps never query combat or request an idle callback.
    // Do not compete with existing live character builds or active combat.
    if (window.BanditCombat.hasPendingCharacterBuild?.() || window.GameplayInputRouter?.isInCombat?.() ||
        window.MobileRenderBudget?.shouldSuspend?.() || window.__climbDebug?.isPaused?.()) return;
    if (!inIdleBudget && typeof window.requestIdleCallback === 'function') {
      const ticket = { id: null }; // Identity rejects an obsolete callback even if cancellation is unavailable.
      idlePreparation = ticket;
      ticket.id = window.requestIdleCallback(deadline => {
        if (idlePreparation !== ticket) return;
        idlePreparation = null;
        if (deadline.timeRemaining() >= 6) updatePreparedCamp(true); // Recheck all eligibility after waiting; no timeout override.
      });
      return;
    }
    nextPreparationAt = now + MIN_PREP_INTERVAL_MS;
    prepareReserveSlot(rec, rank);
  }

  function takePreparedReserve(rec, rank, point, extra, escape) {
    const slots = rec.preparedReserve;
    const index = slots?.findIndex(slot => slot.rank === rank) ?? -1;
    if (index < 0) return null;
    const [slot] = slots.splice(index, 1); // A reserve slot is consumed only by the existing rank claim.
    rec.reservePrepBudgetFull = false; // Consuming a slot frees capacity for a subsequent bake.
    prepareStats.reused++;
    if (escape) prepareStats[slot.ready ? 'warmEscapes' : 'pendingEscapes']++;
    slot.release({ x: point.x, y: point.y, extra });
    return slot.promise;
  }

  function preparedReserveSnapshot() {
    return { ...prepareStats, camp: preparedCamp?.instance?.id || null,
      preparing: preparingSlot?.rank || null, idleCallbackPending: !!idlePreparation,
      retainedCanvasBytes: (preparedCamp?.preparedReserve || []).reduce((sum, slot) => sum + (slot.canvasBytes || 0), 0),
      canvasBudgetBytes: MAX_PREPARED_CANVAS_BYTES,
      prepared: (preparedCamp?.preparedReserve || []).map(slot => ({ rank: slot.rank, ready: slot.ready })) };
  }

  function rollGruntVariant(rec, rank) {
    const variant = rec.cfg?.gruntVariants?.slagothimBeastmaster;
    if (rank !== 'grunt' || !variant) return null;
    const maxPerCamp = Math.max(0, Number(variant.maxPerCamp ?? 1));
    if ((rec.beastmastersSpawned || 0) + (rec.preparedBeastmasters || 0) >= maxPerCamp) return null;
    const chance = deps.clamp(Number(variant.chancePerGrunt) || 0, 0, 1);
    return deps.rnd() < chance ? variant : null;
  }

  async function spawnBeastmasterCompanion(rec, beastmaster, variant) {
    const creatureKey = String(variant?.companionCreatureKey || 'dabinggi-hound');
    const angle = deps.rnd() * Math.PI * 2;
    const distance = deps.TILE * 0.8;
    const emergence = beastmaster._banditTentExit; // Companions are not bandits: spawn beside the exit, never inside the solid tent.
    const spawnX = emergence?.exitX ?? beastmaster.x + Math.cos(angle) * distance;
    const spawnY = emergence?.exitY ?? beastmaster.y + Math.sin(angle) * distance;
    const genotypeKind = window.CreatureGenetics?.SPECIES_ALIAS?.[creatureKey] || creatureKey; // Resolves coat aliases for the standard genetics roll.
    const genotype = window.CreatureGenetics?.makeDefaultGenotype?.(genotypeKind) || null; // The factory uses this to paint the hound's coat, patterns, and eyes.
    const hound = deps.makeCreatureEntity(creatureKey, spawnX, spawnY, {
      genotype,
      scene: beastmaster.scene,
      grid: beastmaster.areaGrid,
      cols: beastmaster.areaCols,
      rows: beastmaster.areaRows,
      master: beastmaster,
      banditCompanion: true,
      banditCampInstanceId: rec.instance.id,
      homeX: rec.homeX,
      homeY: rec.homeY,
      state: 'idle',
    });
    if (!hound) {
      window.__farmLog?.(`[bandits] ${beastmaster.name || 'Beastmaster'} could not spawn companion "${creatureKey}".`, 'warn');
      return null;
    }

    const healthMultiplier = Math.max(0.05, Number(variant.companionHealthMultiplier) || 0.6);
    const staminaMultiplier = Math.max(0.05, Number(variant.companionStaminaMultiplier) || 0.7);
    const damageMultiplier = Math.max(0, Number(variant.companionDamageMultiplier) || 0.4);
    const cooldownMultiplier = Math.max(0.1, Number(variant.companionAttackCooldownMultiplier) || 1.35);
    const tunedDef = {
      ...hound.def,
      hostile: true,
      maxHealth: Math.max(1, Math.round(hound.def.maxHealth * healthMultiplier)),
      maxStamina: Math.max(1, Math.round(hound.def.maxStamina * staminaMultiplier)),
      attackDamage: Math.max(1, Math.round(hound.def.attackDamage * damageMultiplier)),
      attackCooldownS: hound.def.attackCooldownS * cooldownMultiplier,
    };
    hound.def = tunedDef;
    hound.health = hound.maxHealth = tunedDef.maxHealth;
    hound.stamina = hound.maxStamina = tunedDef.maxStamina;
    hound.name = `${beastmaster.name || 'Beastmaster'}'s ${tunedDef.label}`;
    beastmaster.banditCompanionId = hound.id;
    deps.hostileObjects.add(hound);
    deps.companionObjects.add(hound);
    rec.gangIds.add(hound.id);
    window.__farmLog?.(
      `[bandits] Slagothim Beastmaster spawned ${creatureKey} companion ${hound.id} (${hound.maxHealth} HP, ${tunedDef.attackDamage} damage; coat ${hound.genotype?.base?.color || 'missing'}).`,
      'wildlife',
    );
    return hound;
  }

  async function spawnConfiguredBandit(rec, rank, x, y, options = {}) {
    const variant = rollGruntVariant(rec, rank);
    const variantSpecies = variant?.speciesWeights || (variant?.speciesId ? { [variant.speciesId]: 1 } : null); // Beastmaster subspecies use the same 5% Longoran / 1:5 Nuhongan:Tletingan split.
    const entityCfg = variantSpecies ? { ...rec.cfg, speciesWeights: variantSpecies } : rec.cfg;
    const reservedVariant = !!(variant && options.prepareCampSpawn); // Respect per-camp cap before a prepared beastmaster is live.
    if (reservedVariant) rec.preparedBeastmasters = (rec.preparedBeastmasters || 0) + 1;
    let c;
    try {
      c = await window.BanditCombat.makeEntity(entityCfg, rank, rec.tier, x, y, {
        ...options,
        defOverride: variant ? { ...(options.defOverride || {}), label: variant.label || 'Slagothim Beastmaster' } : options.defOverride,
        extra: {
          ...(options.extra || {}),
          banditVariant: variant ? 'slagothimBeastmaster' : null,
        },
      });
    } finally {
      if (reservedVariant) rec.preparedBeastmasters--;
    }
    if (!c || !variant) return c;
    rec.beastmastersSpawned = (rec.beastmastersSpawned || 0) + 1;
    await spawnBeastmasterCompanion(rec, c, variant);
    return c;
  }

  async function spawnSimpleHydraBandit(rec, rank, nameOverride, exterior = false, escape = null) {
    if (rec.zoneId !== deps.getCurrentArea() || (window.TothalBlizzard?.isShelteringFor?.(rec.zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(rec.zoneId))) return null; // Keep unspawned ranks inside intact tents during the shift storm.
    if ((rec.reserveByRank[rank] || 0) <= 0) return null;
    if (escape && !escape.points.length) escape.points = tentEscapePoint(rec, escape.tent);
    if (escape && !escape.points.length) return null; // Retry after the tent footprint opens rather than claiming an impossible position.
    const point = escape ? escape.points[escape.spawned % escape.points.length] : simpleHydraPoint(rec, exterior); // Distribute escapees outside the actual tent.
    if (!point) return null; // No viable doorway or exterior ground; keep the reserve for retry.
    rec.reserveByRank[rank]--; // Claimed before the async avatar build: concurrent callers can never spawn past the camp's reserve.
    const claims = rec.pendingRankClaims ||= {}; // Death/save during an awaited avatar build must include this claimed slot.
    claims[rank] = (claims[rank] || 0) + 1;
    let c = null;
    try {
      const extra = {
        homeX: rec.homeX,
        homeY: rec.homeY,
        banditCampInstanceId: rec.instance.id,
        banditCampZoneId: rec.zoneId, banditCampRank: rank, // Exact encounter identity for the death event.
        ...(point.tentExit ? { _banditTentExit: point.tentExit } : {}), // Only ordinary inside-tent reinforcements get an exit permit.
        state: 'idle',
      };
      const prepared = takePreparedReserve(rec, rank, point, extra, escape);
      if (escape && !prepared) prepareStats.coldEscapes++;
      c = await (prepared || spawnConfiguredBandit(rec, rank, point.x, point.y, {
        zoneId: rec.zoneId, extra, nameOverride, captainIdentity: rank === 'captain' ? rec : null,
      }));
    } finally {
      claims[rank]--;
      if (!c) rec.reserveByRank[rank]++; // Failed or thrown builds give the slot back.
    }
    if (!c) return null;
    if (escape) {
      escape.spawned++; // Advance only after a real actor has been created.
      const fraction = Math.max(0, Math.min(1, Number(rec.cfg?.campLifecycle?.tentEscapeBurningFraction ?? .35))); // Share of maximum Health affected by fire.
      const amount = (Number(c.maxHealth) || Number(c.health) || 0) * fraction;
      const added = window.ResourceSystem?.addAffliction?.(c, 'burningHealth', amount) || 0;
      window.PlayerDowned?.recordDamageContribution?.(c, { environmental: true, killCreditAttacker: escape.attacker }, added);
    }
    deps.hostileObjects.add(c);
    rec.gangIds.add(c.id);
    rec.activeRanksById.set(c.id, rank);
    if (rank === 'captain') rec.captainName = c.name || rec.captainName;
    return c;
  }

  // Each ignition reserves its own escape quota, including across travel or
  // failed builds. Only successful spawns consume that quota.
  function queueTentEscape(rec, tent) {
    if (!rec?.reserveByRank) return;
    const final = simpleHydraAllTentsBurning(rec);
    const remaining = SIMPLE_HYDRA_REINFORCEMENT_RANKS.reduce((sum, rank) => sum + Math.max(0, rec.reserveByRank[rank] || 0), 0);
    const queued = (rec.fireEscapeQueue || []).reduce((sum, event) => sum + Math.max(0, event.remaining - (event.claimInFlight ? 1 : 0)), 0); // A claimed slot is already absent from reserve.
    const fraction = Math.max(0, Math.min(1, Number(rec.cfg?.campLifecycle?.tentEscapeReserveFraction ?? .5)));
    const quota = Math.max(0, remaining - queued);
    (rec.fireEscapeQueue ||= []).push({ tent, attacker: window.ActorRegistry?.getLocalPlayer?.() || deps.player,
      final, remaining: final ? quota : Math.ceil(quota * fraction), points: tentEscapePoint(rec, tent), spawned: 0 });
    if (final) rec.initialGuardsPending = 0;
    return drainTentEscapes(rec);
  }

  async function drainTentEscapes(rec) {
    if (rec.fireEscapeInFlight || rec.initialGuardSpawnInFlight || rec.reinforcementSpawnInFlight || rec.captainSpawnInFlight || !rec.fireEscapeQueue?.length || rec.zoneId !== deps.getCurrentArea() ||
        (window.TothalBlizzard?.isShelteringFor?.(rec.zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(rec.zoneId))) return;
    const now = window.performance?.now?.() ?? Date.now();
    if (now < (rec.fireEscapeRetryAt || 0)) return; // Throttle a failed avatar build, without losing its quota.
    rec.fireEscapeInFlight = true;
    try {
      while (rec.fireEscapeQueue.length && rec.zoneId === deps.getCurrentArea()) {
        const event = rec.fireEscapeQueue[0];
        while (event.remaining > 0 || event.final) {
          const rank = simpleHydraRank(rec);
          if (!rank) { event.remaining = 0; break; }
          event.claimInFlight = true;
          try {
            if (!await spawnSimpleHydraBandit(rec, rank, undefined, false, event)) return;
            event.remaining = Math.max(0, event.remaining - 1);
          } finally { event.claimInFlight = false; }
        }
        if (event.final && (rec.reserveByRank.captain || 0) > 0) {
          if (rec.captainSpawnInFlight) return;
          rec.captainSpawnInFlight = true;
          try {
            if (!await spawnSimpleHydraBandit(rec, 'captain', rec.captainName, false, event)) return;
            rec.captainSpawned = true;
          } finally { rec.captainSpawnInFlight = false; }
        }
        rec.fireEscapeQueue.shift();
      }
    } catch (error) {
      deps.debugLog?.('Bandit tent escape failed: ' + error.message, 'warn');
    } finally {
      rec.fireEscapeInFlight = false;
      rec.fireEscapeRetryAt = rec.fireEscapeQueue.length ? (window.performance?.now?.() ?? Date.now()) + 500 : 0; // A new ignition need not wait after a successful burst.
    }
  }

  function simpleHydraAllTentsBurning(rec) {
    const tents = rec.props.filter(o => o.type === 'tent');
    return tents.length > 0 && tents.every(o => o.burning || o.destroyed);
  }

  const tothalShelteredCampZones = new Set(); // Zones whose camp residents are sheltering; clearing the event restores their saved states.
  const TOTHAL_SHELTER_RECHECK_MS = 2000; // During a storm, recheck same-size roster replacements no more than once every two seconds.
  const tothalShelterSweeps = new Map(); // Zone -> last roster/camp identities and counts; avoids a full hostile scan every update frame.

  function restoreTothalBanditResident(c, camp = null) {
    const prior = c?._tothalTentShelter; // Exact pre-storm draw visibility, position and area for this bandit.
    if (!prior) return;
    delete c._tothalTentShelter;
    if (c.health <= 0 || c.tzatzulCapturedBy || c.areaId !== 'map_i_tothal_storm_tent_' + prior.zoneId) {
      delete c._banditTentExit; // Never keep a permit when a different owner has relocated the actor.
      return;
    }
    c.areaId = prior.areaId;
    const exit = c._banditTentExit; // Preserve the precise in-progress doorway location only for its still-live original tent.
    const tent = exit && camp?.instance?.id === exit.campId && camp.props?.find(p=>p.id===exit.tentId && !p.destroyed && !p.burning);
    if (tent) { c.x=prior.x; c.y=prior.y; }
    else {
      delete c._banditTentExit;
      c.x = camp?.homeX ?? prior.x; c.y = camp?.homeY ?? prior.y;
    }
    c.state = 'idle';
    const visibility = prior.visibility || {};
    const objects = [c.avatarRef?.group, c.groundShadow, c._banditToolHolder, c._banditRangedToolHolder];
    const before = [visibility.avatar, visibility.shadow, visibility.melee, visibility.ranged];
    for (let i = 0; i < objects.length; i++) if (objects[i] && typeof before[i] === 'boolean') objects[i].visible = before[i];
  }

  function syncTothalBanditTentShelter(zoneId) {
    const storm = !!(window.TothalBlizzard?.isShelteringFor?.(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId));
    const protectedZone = tothalShelteredCampZones.has(zoneId);
    if (!storm && !protectedZone) return false; // Ordinary weather adds no hostile scan, timer or map allocation.
    const camps = _banditCampInstances.get(zoneId) || null;
    const roster = deps.hostileObjects;
    const rosterCount = roster?.length ?? roster?.size ?? 0;
    const nowMs = window.performance?.now?.() ?? Date.now(); // Monotonic decision clock, not an additional scheduler.
    const previous = tothalShelterSweeps.get(zoneId);
    if (storm && protectedZone && previous?.roster === roster && previous?.rosterCount === rosterCount
        && previous?.camps === camps && previous?.campCount === (camps?.length || 0)
        && nowMs >= previous.checkedAt && nowMs - previous.checkedAt < TOTHAL_SHELTER_RECHECK_MS) return true;
    const campById = new Map((camps || []).map(rec => [rec.instance.id, rec])); // Built only on storm start, roster changes or a throttled refresh.
    for (const c of roster || []) {
      const camp = campById.get(c.banditCampInstanceId);
      if (!storm && c._tothalTentShelter?.zoneId === zoneId) {
        restoreTothalBanditResident(c, camp); // Restore even when its former camp no longer exists.
        continue;
      }
      if (!camp || c.areaId !== zoneId || c.health <= 0 || c.tzatzulCapturedBy) continue; // Only shelter living exterior residents of this zone, not relocated or captured actors.
      if (storm && !c._tothalTentShelter) {
        c._tothalTentShelter = {
          zoneId, areaId: c.areaId, x: c.x, y: c.y, state: c.state,
          visibility: {
            avatar: c.avatarRef?.group?.visible, shadow: c.groundShadow?.visible,
            melee: c._banditToolHolder?.visible, ranged: c._banditRangedToolHolder?.visible,
          },
        }; // Each drawable keeps its own prior visibility; unequipped weapons stay hidden after the storm.
        c.areaId = 'map_i_tothal_storm_tent_' + zoneId;
        c.x = camp.homeX; c.y = camp.homeY;
        c.state = 'idle'; c.targetCreature = null; c.targetPlayer = false; c._chunkCombatTarget = null;
        if (c.avatarRef?.group) c.avatarRef.group.visible = false;
        if (c.groundShadow) c.groundShadow.visible = false;
        if (c._banditToolHolder) c._banditToolHolder.visible = false;
        if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = false;
      }
    }
    if (storm) {
      tothalShelteredCampZones.add(zoneId);
      tothalShelterSweeps.set(zoneId, { roster, rosterCount, camps, campCount: camps?.length || 0, checkedAt: nowMs });
    } else {
      tothalShelteredCampZones.delete(zoneId);
      tothalShelterSweeps.delete(zoneId);
    }
    return storm;
  }

  function restoreTothalBanditZonesAfterTravel() {
    if (!tothalShelteredCampZones.size) return; // Ordinary weather has no per-frame roster scan or allocation.
    for (const shelteredZone of tothalShelteredCampZones) { // Clear distant tent assignments after the storm, even when the player is indoors or in another map.
      if (!(window.TothalBlizzard?.isShelteringFor?.(shelteredZone) || window.HarlyaoNightMarch?.suppressesExterior?.(shelteredZone))) syncTothalBanditTentShelter(shelteredZone);
    }
  }

  function hasLivingNonCaptain(activeRanksById) {
    for (const rank of activeRanksById.values()) if (rank !== 'captain') return true;
    return false;
  }

  async function updateSimpleHydra(dt) {
    restoreTothalBanditZonesAfterTravel(); // Before the active-zone early return, so fake tent interiors cannot persist off-map.
    const zoneId = deps.getCurrentArea();
    if (!deps.isZoneArea(zoneId)) return;
    const recs = _banditCampInstances.get(zoneId);
    if (syncTothalBanditTentShelter(zoneId)) return; // Do not emerge from tents or refill reserves while the event lasts.
    if (!recs?.length) return;
    let liveIds = null; // Shared lazy roster snapshot, rebuilt after any awaited spawn that can change membership.

    for (const rec of recs) {
      if (!rec.activeRanksById) continue;
      if (rec.fireEscapeQueue?.length) { void drainTentEscapes(rec); continue; }
      if (rec.fireEscapeInFlight) continue;
      if (rec.initialGuardsPending > 0 && !rec.initialGuardSpawnInFlight) {
        if (simpleHydraAllTentsBurning(rec) || (rec.reserveByRank.grunt || 0) <= 0) rec.initialGuardsPending = 0; // Never release guards from destroyed tents or exhausted reserves.
        else {
          const nowMs = window.performance?.now?.() ?? Date.now(); // Recovery uses the existing update clock, not a second scheduler.
          if (nowMs >= (rec.initialGuardNextAtMs || 0)) {
            rec.initialGuardSpawnInFlight = true;
            rec.initialGuardNextAtMs = nowMs + 850; // Stagger delayed avatar builds instead of spawning a storm-sized burst in one frame.
            try {
              const guard = await spawnSimpleHydraBandit(rec, 'grunt', undefined, true); // Reuse the ordinary reserve, variant, and camp membership owner.
              if (guard) rec.initialGuardsPending = Math.max(0, rec.initialGuardsPending - 1);
            } finally { rec.initialGuardSpawnInFlight = false; liveIds = null; }
          }
        }
      }
      if (rec.fireEscapeInFlight || rec.fireEscapeQueue?.length) continue; // An ignition may have started during an awaited guard build.
      let nonCaptainDeaths = 0;
      if (rec.activeRanksById.size) {
        if (!liveIds) {
          liveIds = new Set();
          for (const c of deps.hostileObjects) {
            if (c.banditCampInstanceId && c.health > 0) liveIds.add(c.id);
          }
        }
        // Deleting the current Map entry is safe during native iteration; no temporary entries array is needed.
        for (const [id, rank] of rec.activeRanksById) {
          if (liveIds.has(id)) continue;
          rec.activeRanksById.delete(id);
          if (rank !== 'captain') nonCaptainDeaths++;
        }
      }
      if ((nonCaptainDeaths || (simpleHydraAllTentsBurning(rec) && !rec.activeRanksById.size)) && !rec.reinforcementPending
          && simpleHydraRank(rec)) {
        rec.reinforcementPending = true;
        rec.reinforcementTimer = Math.max(
          0,
          Number(rec.cfg?.campLifecycle?.simpleHydraDelaySeconds ?? SIMPLE_HYDRA_DELAY_S),
        );
        window.__farmLog?.(
          '[bandits] simple hydra: ' + nonCaptainDeaths
            + ' non-captain death(s); one tent replacement queued.',
          'wildlife',
        );
      }

      if (rec.reinforcementPending && !rec.reinforcementSpawnInFlight) { // This runs every frame while the avatar build below is awaited; without the flag each frame launched another replacement.
        rec.reinforcementTimer -= dt;
        if (rec.reinforcementTimer <= 0) {
          const rank = simpleHydraRank(rec);
          if (rank) {
            rec.reinforcementSpawnInFlight = true;
            let c = null;
            try { c = await spawnSimpleHydraBandit(rec, rank); }
            finally { rec.reinforcementSpawnInFlight = false; liveIds = null; }
            if (c) {
              rec.reinforcementPending = false;
              window.__farmLog?.(
                '[bandits] simple hydra: ' + rank + ' emerged from a tent.',
                'wildlife',
              );
            } else {
              rec.reinforcementTimer = 1;
            }
          } else {
            rec.reinforcementPending = false;
          }
        }
      }

      const captainReady = !rec.fireEscapeInFlight && !rec.fireEscapeQueue?.length && !rec.captainSpawned
        && !rec.captainSpawnInFlight
        && (rec.reserveByRank.captain || 0) > 0
        && !rec.reinforcementPending
        && !rec.reinforcementSpawnInFlight
        && (simpleHydraAllTentsBurning(rec)
          || ((rec.reserveByRank.grunt || 0) === 0
            && (rec.reserveByRank.lieutenant || 0) === 0
            && (rec.reserveByRank.flasker || 0) === 0
            && !hasLivingNonCaptain(rec.activeRanksById)));
      if (captainReady) {
        rec.captainSpawnInFlight = true;
        let c; // Spawn result used to mark the captain as successfully staged.
        try { c = await spawnSimpleHydraBandit(rec, 'captain', rec.captainName); }
        finally { rec.captainSpawnInFlight = false; liveIds = null; }
        if (c) {
          rec.captainSpawned = true;
          window.__farmLog?.(
            '[bandits] simple hydra: captain emerged from the camp.',
            'wildlife',
          );
        }
      }
    }
  }

  // Porakaneki camps are placed eagerly for every wilderness zone at world
  // boot (see PorakanekiCamps.ensureWorldCamps), long before a bandit camp
  // for that same zone gets seeded here (lazily, only once the player
  // actually enters it) -- so by the time this runs, any Porakaneki sites
  // already there are real and worth staying away from. TemporaryLocales'
  // own overlap check already refuses to stamp literally on top of one
  // (it's just another locale's carrier object), but with no minimum
  // separation a bandit camp could still land right next door, sharing a
  // chunk with a whole camp's worth of Porakaneki residents the moment
  // either side draws the player into combat.
  function porakanekiAvoidPoints(zoneId, minDistance) {
    if (!(minDistance > 0)) return [];
    const tribes = window.TribeCamps?.list?.() || (window.PorakanekiCamps ? [window.PorakanekiCamps] : []); // Porakaneki and Omgurku camps get the same spacing.
    const camps = tribes.flatMap(tribe => tribe.campCenters?.()?.zones?.[zoneId]?.camps || []);
    if (!camps.length) return [];
    return camps.filter(camp => camp?.center).map(camp => ({ col: camp.center.col, row: camp.center.row, minDistance }));
  }
  function porakanekiAvoidChunks(zoneId) {
    return window.TribeCamps?.reservedCampChunks?.(zoneId) || window.PorakanekiCamps?.reservedCampChunks?.(zoneId) || [];
  } // Hard 16x16 stream-chunk reservation; includes the future chief-camp site.
  function wildernessChunkSizeTiles() {
    return Math.max(1, Math.floor(Number(window.WildernessChunks?.constants?.CHUNK_TILES) || 16));
  } // Canonical chunk size shared with the streamed wilderness renderer.
  const BANDIT_MIN_ENTRY_DISTANCE_FLOOR = 6; // Last-resort entry buffer when the authored distance leaves no site.
  // `lastSite` is where the zone's last cleared camp stood: its replacement
  // goes anywhere else, and only returns there if nothing else fits.
  function tryStampBanditCamp(view, localeDef, placement, avoidPoints, avoidChunks, lastSite = null) {
    const authoredEntryDistance = Math.max(0, Number(placement.minDistanceFromEntry) || 0);
    const entryDistances = [...new Set([authoredEntryDistance, Math.round(authoredEntryDistance / 2), Math.min(authoredEntryDistance, BANDIT_MIN_ENTRY_DISTANCE_FLOOR)])];
    for (const awayFrom of lastSite ? [lastSite, null] : [null]) for (const nearEntry of [true, false]) for (const minDistanceFromEntry of entryDistances) {
      const instance = tryStampBanditCampAt(view, localeDef, placement, avoidPoints, avoidChunks, minDistanceFromEntry, nearEntry, awayFrom);
      if (instance) return instance;
    }
    return null;
  } // Keeps camps well away from the arrival road, relaxing only when the zone has no farther site.
  function tryStampBanditCampAt(view, localeDef, placement, avoidPoints, avoidChunks, minDistanceFromEntry, nearEntry, awayFrom) {
    let instance = null;
    for (const clearance of [placement.clearanceTiles ?? 2, 1, 0]) {
      instance = window.TemporaryLocales.stamp(view, localeDef, {
        clearanceTiles: clearance,
        requiresFlatGround: placement.requiresFlatGround !== false,
        minDistanceFromEntry,
        spread: true,
        padUses: ['near', 'open'],
        // Never relaxed: a camp under a fort's walls joins its sentries' fight.
        acceptSite: site => clearOfForts(view, CAMP_TO_FORT_TILES)(site)
          && !(awayFrom && site.x < awayFrom.x + awayFrom.w && site.x + site.w > awayFrom.x && site.y < awayFrom.y + awayFrom.h && site.y + site.h > awayFrom.y)
          && (!nearEntry || !view.entry || Math.hypot(site.x + site.w / 2 - view.entry.x, site.y + site.h / 2 - view.entry.y) <= CAMP_MAX_ENTRY_TILES),
        clearableTypes: _BANDIT_CLEARABLE_TYPES,
        rng: deps.rnd,
        avoidPoints,
        avoidChunks,
        chunkSizeTiles: wildernessChunkSizeTiles(),
      });
      if (instance) break;
    }
    return instance;
  } // Centralizes all retries so the hard chunk exclusion can never be omitted by a fallback.

  async function spawnBanditCamp(zoneId, localeDef, cfg, saved = null) {
    const view = _banditZoneView(zoneId);
    if (!view) return null;
    const placement = localeDef.placement || {};
    const caveAvoid = (window.LocaleTerrainPlacement?.isolatedLocaleAvoidPoints?.(deps.zoneLayouts?.get?.(zoneId)) || []) // Reuse the shared live Banubu cave site, not a duplicate hardcoded location.
      .concat(window.WildlifeSpawn?.nestTreeAvoidPoints?.(zoneId, placement.minDistanceFromNestTree ?? 12) || []); // Chosen Drenkirra nest trees are never cleared for a camp.
    let avoidPoints = porakanekiAvoidPoints(zoneId, placement.minDistanceFromPorakanekiCamp ?? 12).concat(caveAvoid);
    let avoidChunks = porakanekiAvoidChunks(zoneId);
    let instance = null;
    if (saved) {
      const bbox = window.TemporaryLocales.footprintBBox(localeDef);
      const clearance = bbox && (saved.site.w - bbox.w) / 2; // Recover the original padded footprint, not a new random location.
      if (Number.isInteger(clearance) && clearance >= 0 && bbox.h + clearance * 2 === saved.site.h) {
        instance = window.TemporaryLocales.stamp(view, localeDef, {
          instanceId: saved.id, clearanceTiles: clearance,
          requiresFlatGround: placement.requiresFlatGround !== false, minDistanceFromEntry: 0,
          clearableTypes: _BANDIT_CLEARABLE_TYPES, rng: deps.rnd, avoidChunks,
          chunkSizeTiles: wildernessChunkSizeTiles(), searchRadiusTiles: 0,
          preferredPoint: { col: saved.site.x + saved.site.w / 2, row: saved.site.y + saved.site.h / 2 },
        });
      }
      if (!instance) {
        window.__farmLog?.('[bandits] saved defeated camp footprint unavailable; holding its slot until turnover.', 'warn');
        return null; // Never invent a replacement captain because an old footprint is no longer safe.
      }
    } else instance = tryStampBanditCamp(view, localeDef, placement, avoidPoints, avoidChunks, lastClearedSites.get(zoneId));

    // The authored distance buffer is cosmetic spacing. It may relax, but the
    // same-chunk rule never does: every retry still carries avoidChunks.
    if (!instance && avoidPoints.length) instance = tryStampBanditCamp(view, localeDef, placement, caveAvoid, avoidChunks, lastClearedSites.get(zoneId)); // Relax tribe spacing before relaxing Banubu's secluded cave.
    if (!instance && caveAvoid.length) instance = tryStampBanditCamp(view, localeDef, placement, [], avoidChunks, lastClearedSites.get(zoneId)); // Never sacrifice a valid bandit camp just because the optional cave buffer is too large.

    // Bandit placement may consume *surplus* Porakaneki hunting camps when chunk
    // space is constrained, but PorakanekiCamps enforces a hard one-camp floor per
    // tribe and zone, and since every tribe now gets exactly one hunting camp there
    // is no surplus: reduceHuntingCampsForBandit() returns null and this loop is a
    // no-op. It stays so a future config with several camps per tribe keeps working.
    // The seasonal chief reservation is never sacrificed either, so a constrained
    // seed places fewer bandit camps rather than erasing Porakaneki from the zone
    // or violating the hard chunk rule.
    while (!instance && (window.TribeCamps || window.PorakanekiCamps)?.reduceHuntingCampsForBandit?.(zoneId)) {
      avoidPoints = porakanekiAvoidPoints(zoneId, placement.minDistanceFromPorakanekiCamp ?? 12).concat(caveAvoid);
      avoidChunks = porakanekiAvoidChunks(zoneId);
      instance = tryStampBanditCamp(view, localeDef, placement, avoidPoints, avoidChunks)
        || tryStampBanditCamp(view, localeDef, placement, caveAvoid, avoidChunks)
        || tryStampBanditCamp(view, localeDef, placement, [], avoidChunks);
    }
    if (!instance) {
      window.__farmLog?.(`[bandits] zone "${zoneId}": no site fits ${localeDef.id} (fallback: no camp placed here).`, 'wildlife');
      return null;
    }
    _syncBanditFlora(zoneId, instance.removedObjectSnapshots, false);

    const bountyPin = deps.activeBountyForZone(zoneId);
    const alreadyHasPinnedCaptain = bountyPin
      && (_banditCampInstances.get(zoneId) || []).some(r => r.captainName === bountyPin.captainName);
    const pinThisCamp = !saved && bountyPin && !alreadyHasPinnedCaptain;
    const tier = saved ? saved.tier : pinThisCamp ? bountyPin.tier : banditTierForSite(cfg, view, instance.site);
    const tracked = _banditCampInstances.get(zoneId) || [];
    const discoverySlot = saved && Number.isInteger(saved.discoverySlot) ? saved.discoverySlot : _nextCampDiscoverySlot(zoneId, tracked);
    const rec = {
      zoneId, instance, tier, cfg, discoverySlot, discoveryKey: _campDiscoveryKey(zoneId, discoverySlot), gangIds: new Set(),
      props: view.objects.filter(o => o.temporaryLocaleInstanceId === instance.id),
      homeX: (instance.site.x + instance.site.w / 2) * deps.TILE,
      homeY: (instance.site.y + instance.site.h / 2) * deps.TILE,
      reserveByRank: { grunt: 0, flasker: 0, lieutenant: 0, captain: 0 },
      activeRanksById: new Map(),
      reinforcementPending: false,
      reinforcementSpawnInFlight: false,
      reinforcementTimer: 0,
      initialGuardsPending: 0, // Number of initial exterior guards delayed by storm shelter at camp generation.
      initialGuardSpawnInFlight: false, // Ensures asynchronous resume never spawns duplicate guards.
      initialGuardNextAtMs: 0, // Spreads recovery over several existing update ticks.
      captainSpawned: false,
      captainSpawnInFlight: false,
      beastmastersSpawned: 0,
    };
    tracked.push(rec);
    _banditCampInstances.set(zoneId, tracked);
    if (saved) {
      rec.captainDefeated = true;
      rec.captainSpawned = true;
      rec.collapseCivilDay = saved.due;
      _pendingCampCollapseZones.add(zoneId);
      const states = new Map((Array.isArray(saved.props) ? saved.props : []).filter(prop => typeof prop?.id === 'string').map(prop => [prop.id, prop]));
      for (const obj of rec.props) {
        const state = states.get(obj.id);
        if (!state) continue;
        if (Number.isFinite(state.crateCount)) obj.crateCount = Math.max(0, state.crateCount);
        if (obj.interactable) {
          if (typeof state.lootable === 'boolean') obj.interactable.lootable = state.lootable;
          if (typeof state.burnable === 'boolean') obj.interactable.burnable = state.burnable;
        }
        if (state.destroyed) {
          obj.destroyed = true;
          obj.chestRevealed = state.chestRevealed === true;
          obj.chestOpened = state.chestOpened === true;
          removeBurnedTentFootprint(view, obj);
        } else if (state.burning && obj.type === 'tent') {
          obj.burning = true;
          obj.burnEndsAt = (window.performance?.now?.() ?? Date.now()) + 1000; // Finish the already-started burn once after reload.
        }
      }
    }
    const composition = saved ? Object.fromEntries(['grunt', 'flasker', 'lieutenant', 'captain'].map(rank =>
      [rank, rank === 'captain' ? 0 : Math.min(64, Math.max(0, Math.floor(Number(saved.ranks?.[rank]) || 0)))]))
      : rollGangComposition(cfg); // Same ranks and proportions as cave hideouts.
    Object.assign(rec.reserveByRank, composition);
    const { grunt: grunts, flasker: flaskers, lieutenant: lieutenants } = composition;
    const identity = saved || (pinThisCamp ? bountyPin : window.BountyBoard?.createCaptainIdentity?.(cfg)); // Pin the actual roster before a bounty may adopt this camp.
    rec.captainName = identity?.captainName || window.BanditCombat.randomName?.('captain') || 'Bandit Captain';
    rec.captainSpeciesId = identity?.captainSpeciesId || null;
    rec.captainGender = identity?.captainGender || null;
    rec.captainNameSeed = identity?.captainNameSeed || null;
    ensureBanditCampMeshes(zoneId); // Crate rehydration may write a receipt synchronously; the restored roster and identity must already be complete.
    const initialGuardCount = Math.min(3, rec.reserveByRank.grunt);
    if (saved && !initialGuardCount && simpleHydraRank(rec)) rec.reinforcementPending = true; // Restage a surviving specialist even when all grunts were killed.
    let initialGuards = 0;
    for (let i = 0; i < initialGuardCount; i++) {
      if ((window.TothalBlizzard?.isShelteringFor?.(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId))) {
        rec.initialGuardsPending = initialGuardCount - i; // Late-generated camps wait for clear weather, then release the usual exterior guard quota.
        break;
      }
      if (rec.fireEscapeQueue?.length || rec.fireEscapeInFlight) { rec.initialGuardsPending = 0; break; }
      rec.initialGuardSpawnInFlight = true;
      let guard;
      try { guard = await spawnSimpleHydraBandit(rec, 'grunt', undefined, true); }
      finally { rec.initialGuardSpawnInFlight = false; }
      if (guard) initialGuards++;
      else {
        rec.initialGuardsPending = rec.fireEscapeQueue?.length ? 0 : initialGuardCount - i; // Retry failed or interrupted startup builds on the next valid tick.
        break;
      }
    }
    if (!initialGuards && !(window.TothalBlizzard?.isShelteringFor?.(zoneId) || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId))) {
      window.__farmLog?.('[bandits] simple hydra: initial guards could not spawn.', 'warn');
    }
    if (saved && !initialGuards && !rec.initialGuardsPending && simpleHydraRank(rec)) rec.reinforcementPending = true;
    if (saved) for (const obj of rec.props) if (obj.burning && !obj.destroyed) await queueTentEscape(rec, obj);
    const total = grunts + flaskers + lieutenants + rec.reserveByRank.captain;
    window.__farmLog?.(
      '[bandits] zone "' + zoneId + '": camp ' + instance.id
        + ' staged with ' + initialGuards + ' exterior guard(s); ' + Math.max(0, total - initialGuards)
        + ' supporting bandit(s) remain in the simple tent sequence.',
      'wildlife',
    );
    if (initialGuards && zoneId === deps.getCurrentArea()) {
      deps.showToast('Smoke on the wind — a bandit camp is nearby.', false);
    }
    return instance;
  }

  // Open ground kept around a ruined fort. Idle bandits are simulated until the
  // player is 18 tiles away (js/wilderness-simulation-lod.js), so two forts must
  // be more than twice that apart for only one garrison to be awake; the rest is
  // slack for a guard chasing toward the other. A camp only has to sit outside
  // the reach of the wall sentries, who shoot about 14 tiles.
  const FORT_TO_FORT_TILES = 48, CAMP_TO_FORT_TILES = 24;
  // Danger rises with distance from the entrance and forts only hold high-star
  // gangs, so the tent camp is the low-level one and stays this close to it.
  const CAMP_MAX_ENTRY_TILES = 47;
  function clearOfForts(view, gapTiles) {
    return site => [...(view.ruinedForts?.values() || [])].every(({ site: fort }) => Math.hypot(
      Math.max(0, fort.x - (site.x + site.w), site.x - (fort.x + fort.w)),
      Math.max(0, fort.y - (site.y + site.h), site.y - (fort.y + fort.h))) >= gapTiles);
  }

  // Reserves a ruined fort's ground (js/ruined-forts.js) like a camp footprint.
  // `crowded === true` skips the spacing, for a saved fort that has nowhere else to
  // go; a number is a smaller gap, for a second ragged fort.
  function stampFortSite(zoneId, locale, rng, savedSite, key, crowded = false) {
    const view = _banditZoneView(zoneId);
    if (!view) return null;
    const reserved = (view.ruinedForts ||= new Map()); // One reservation per fort in this zone.
    if (reserved.has(key)) return reserved.get(key); // A re-seed keeps the reservation already made.
    const placement = locale.placement;
    const options = { clearanceTiles: placement.clearanceTiles, requiresFlatGround: true, clearableTypes: _BANDIT_CLEARABLE_TYPES,
      rng, chunkSizeTiles: wildernessChunkSizeTiles(), minDistanceFromEntry: placement.minDistanceFromEntry,
      spread: true, padUses: savedSite ? null : ['far', 'fort', 'open'], acceptSite: crowded === true ? null : clearOfForts(view, crowded || FORT_TO_FORT_TILES) };
    if (savedSite) Object.assign(options, { minDistanceFromEntry: 0, searchRadiusTiles: 0,
      preferredPoint: { col: savedSite.x + savedSite.w / 2, row: savedSite.y + savedSite.h / 2 } });
    const instance = window.TemporaryLocales.stamp(view, locale, options);
    if (!instance) return null;
    _syncBanditFlora(zoneId, instance.removedObjectSnapshots, false);
    reserved.set(key, instance);
    return instance;
  }

  async function seedBanditCampsForZone(zoneId) {
    const [cfg, loadedLocaleDefs] = await Promise.all([window.BanditCombat.loadGangConfig(), window.BanditCombat.loadCampLocaleDefs(),window.BanditCombat.prepareAppearanceSources?.()]);
    const localeDefs = loadedLocaleDefs || [];
    if (!cfg) return; // No configuration: do not replace existing registered hideouts.
    if (!_banditCampInstances.has(zoneId)) _banditCampInstances.set(zoneId, []);
    const maxCamps = Math.max(0, Number(cfg.campLifecycle?.maxCampsPerZone ?? 1));
    loadRetirements(); // Reconcile any saved captain death before a fresh gang can adopt the old bounty.
    const sites = window.CaveSiteSystem?.hideoutSitesForZone?.(zoneId) || []; // Existing cave inhabitant selection, not new exterior stamps.
    // Restore all saved identities before assigning an outstanding bounty to a new site.
    for (const { profile, state, site } of sites) if (state.hideoutGang) registerHideout(profile, state, site, cfg);
    for (const { profile, state, site } of sites) if (!state.hideoutGang) registerHideout(profile, state, site, cfg);
    const fraction = Math.max(0, Math.min(1, Number(cfg.campLifecycle?.caveReplacementFraction ?? .5)));
    const forts = maxCamps > 0 ? window.RuinedForts?.sitesForZone?.(zoneId, Math.max(0, Math.floor(Number(cfg.campLifecycle?.fortsPerZone ?? 0))),
      (...site) => stampFortSite(zoneId, ...site)) || [] : []; // On top of the camps: forts take no camp slot.
    for (const fort of forts) registerHideout(fort.profile, fort.state, fort.site, cfg);
    const outdoorBudget = maxCamps - Math.min(sites.length, Math.round(maxCamps * fraction));
    const retirements = pendingRetirementsForZone(zoneId);
    let unrestored = 0;
    for (const entry of retirements) {
      if (_banditCampInstances.get(zoneId).some(rec => rec.instance.id === entry.id)) continue;
      const locale = localeDefs.find(def => def.id === entry.localeId);
      if (!locale || !await spawnBanditCamp(zoneId, locale, cfg, entry)) unrestored++;
    }
    const existingOutdoor = _banditCampInstances.get(zoneId).filter(r => !r.hideoutMapId).length;
    for (let i = existingOutdoor + unrestored; localeDefs.length && i < outdoorBudget; i++) {
      const localeDef = localeDefs[Math.floor(deps.rnd() * localeDefs.length)];
      const maxInstances = Number(localeDef.placement?.maxInstances ?? maxCamps);
      const already = _banditCampInstances.get(zoneId).filter(r => r.instance.localeId === localeDef.id).length;
      if (already >= maxInstances) continue;
      await spawnBanditCamp(zoneId, localeDef, cfg);
    }
    _reconcileRememberedCamps(zoneId);
  }

  // An invented bounty is only safe where a new captain can still be placed.
  function canSeedBounty(zoneId) {
    if (retirementDirty && Date.now() < nextRetirementWrite) return false; // A failed retirement transaction cannot promise a replacement bounty.
    if (!_seededBanditZones.has(zoneId)) return !pendingRetirementsForZone(zoneId).length; // A saved defeated slot must turn over before an invented bounty can claim it.
    // A due camp is not an available slot until its zone is vacant and async residents have settled.
    return !campZoneOccupied(zoneId) && !_banditZoneWorkInFlight.has(zoneId)
      && (_banditCampInstances.get(zoneId) || []).some(r => campCollapseDue(r, campCivilDay()) && !campWorkInFlight(r));
  }

  function releaseCollapsedBanditCamps(zoneId, clearedRecs) {
    const view = _banditZoneView(zoneId);
    if (!view) return false;
    const tracked = _banditCampInstances.get(zoneId) || [];
    const retiringIds = new Set(clearedRecs.map(rec => rec.instance.id)); // One roster pass for all retiring camps in the zone.
    if (!commitRetirementRemoval(retiringIds)) return false; // Do not release/reseed a saved slot until retirement reaches disk.
    const residents = new Set();
    for (const roster of [deps.hostileObjects, deps.corpseObjects, deps.companionObjects]) {
      for (const actor of roster || []) {
        if (retiringIds.has(actor.banditCampInstanceId) || retiringIds.has(actor.banditAmbushSourceId)) residents.add(actor);
      }
    }
    for (const actor of residents) {
      deps.hostileObjects?.delete(actor);
      deps.corpseObjects?.delete(actor);
      deps.companionObjects?.delete(actor);
      deps.despawnCreature?.(actor);
      window.BanditCaptainArmaments?.discard?.(actor);
    }
    for (const rec of clearedRecs) {
      if (rec.instance.site) lastClearedSites.set(zoneId, { ...rec.instance.site });
      clearPreparedCamp(rec);
      _perceivedThreats.delete('camp:' + rec.instance.id);
      _banditCampBannerInside.delete(rec.instance.id);
      if (_activeAmbush?.campRec === rec) _activeAmbush = null;
      window.WildernessMap?.forgetDiscoveredThreat?.(rec.discoveryKey);
      for(const obj of rec.props||[])if(obj.key==='crateStack')window.CratePiles?.forgetPile?.(zoneId,obj.id);
      for (const id of rec.instance.stampedObjectIds) removeBanditCampProp(zoneId, id);
      window.TemporaryLocales.release(view, rec.instance);
      _syncBanditFlora(zoneId, rec.instance.removedObjectSnapshots, true);
      const idx = tracked.indexOf(rec);
      if (idx >= 0) tracked.splice(idx, 1);
    }
    _banditCampInstances.set(zoneId, tracked);
    _seededBanditZones.delete(zoneId); // Refill the outdoor budget lazily on the next local visit.
    window.__farmLog?.(`[bandits] ${clearedRecs.length} camp(s) collapsed in ${zoneId}; sites released.`, 'wildlife');
    return true;
  }

  function processPendingCampCollapses() {
    loadRetirements();
    if (!_pendingCampCollapseZones.size && !retirementLedger.size) { flushRetirements(); return; }
    const day = campCivilDay();
    for (const zoneId of _pendingCampCollapseZones) {
      if (_banditZoneWorkInFlight.has(zoneId) || campZoneOccupied(zoneId)) continue;
      const tracked = _banditCampInstances.get(zoneId) || [];
      const ready = tracked.filter(rec => campCollapseDue(rec, day) && !campWorkInFlight(rec));
      if (ready.length) releaseCollapsedBanditCamps(zoneId, ready);
      if (!tracked.some(rec => !rec.hideoutMapId && Number.isFinite(rec.collapseCivilDay))) _pendingCampCollapseZones.delete(zoneId);
    }
    const unloadedReady = [];
    for (const [id, entry] of retirementLedger) {
      if (day < entry.due || _banditZoneWorkInFlight.has(entry.zoneId) || campZoneOccupied(entry.zoneId)) continue;
      if ((_banditCampInstances.get(entry.zoneId) || []).some(rec => rec.instance.id === id)) continue;
      unloadedReady.push(entry);
    }
    // Reloaded while away: there is no physical scene to release. Persist the removal before making the slots available.
    if (unloadedReady.length && commitRetirementRemoval(unloadedReady.map(entry => entry.id))) {
      for (const entry of unloadedReady) {
        window.WildernessMap?.forgetDiscoveredThreat?.(entry.discoveryKey);
        _seededBanditZones.delete(entry.zoneId);
      }
    }
    flushRetirements();
  }

  function forgetZoneBanditState(zoneId) {
    window.CaveSiteSystem?.invalidateHideoutPopulation?.(zoneId); // Zone-cache eviction removes rigs, not saved cave casualties.
    const view = _banditZoneViews.get(zoneId); // Eviction must free the same layout's footprint before a restored camp stamps again.
    for(const rec of _banditCampInstances.get(zoneId)||[]){
      clearPreparedCamp(rec);
      window.SocialGroups?.disband(gangGroupId(rec.instance.id));
      if(view&&!rec.hideoutMapId)window.WildernessObjectFootprints?.releaseTemporaryLocale?.(view,rec.instance);
      for(const obj of rec.props||[])if(obj.key==='crateStack')window.CratePiles?.unregisterPile?.(zoneId,obj.id);
    }
    _banditCampMeshes.delete(zoneId);
    _banditChestsByZone.delete(zoneId);
    _banditCampInstances.delete(zoneId);
    _seededBanditZones.delete(zoneId);
    _pendingCampCollapseZones.delete(zoneId); // Drop physical records; same-cycle saved receipts can still restore, unlike a new Tothal cycle.
    _banditZoneViews.delete(zoneId);
    _banditZoneEntryPending.delete(zoneId);
    if (tothalShelteredCampZones.has(zoneId)) {
      for (const c of deps?.hostileObjects || []) if (c._tothalTentShelter?.zoneId === zoneId) restoreTothalBanditResident(c); // A forced terrain regeneration must not leave residents stranded in non-existent tent areas.
    }
    tothalShelteredCampZones.delete(zoneId);
    tothalShelterSweeps.delete(zoneId); // The new camp roster will be checked afresh on its next active tick.
    for (const [key, info] of _perceivedThreats) {
      if (info.zoneId !== zoneId) continue;
      _perceivedThreats.delete(key);
    }
    if (_activeAmbush?.campRec.zoneId === zoneId) _activeAmbush = null;
  }

  let campsEnabled = true;
  function arrivalGuardPending(zoneId){
    if(window.TothalBlizzard?.isShelteringFor?.(zoneId)||window.HarlyaoNightMarch?.suppressesExterior?.(zoneId))return false;
    return (_banditCampInstances.get(zoneId)||[]).some(rec=>rec.initialGuardSpawnInFlight||
      (rec.initialGuardsPending>0&&(rec.reserveByRank?.grunt||0)>0&&!simpleHydraAllTentsBurning(rec)&&!rec.fireEscapeQueue?.length&&!rec.fireEscapeInFlight));
  }
  function prepareArrivalGuards(){
    if(!campsEnabled||!deps)return;
    const zoneId=deps.getCurrentArea();
    if(_banditZoneWorkInFlight.has(zoneId)||!arrivalGuardPending(zoneId))return;
    const rec=(_banditCampInstances.get(zoneId)||[]).find(rec=>rec.initialGuardsPending>0&&!rec.initialGuardSpawnInFlight&&(rec.reserveByRank?.grunt||0)>0&&!simpleHydraAllTentsBurning(rec)&&!rec.fireEscapeQueue?.length&&!rec.fireEscapeInFlight);
    if(!rec)return;
    const now=window.performance?.now?.()??Date.now();
    if(now<(rec.initialGuardNextAtMs||0))return;
    rec.initialGuardNextAtMs=now+850;rec.initialGuardSpawnInFlight=true;
    void spawnSimpleHydraBandit(rec,'grunt',undefined,true).then(guard=>{
      if(guard)rec.initialGuardsPending=Math.max(0,rec.initialGuardsPending-1);
    }).catch(e=>deps.debugLog('Bandits: arrival guard failed: '+e.message,'warn')).finally(()=>{rec.initialGuardSpawnInFlight=false;});
  }

  function ensureCurrentZoneBanditCamps() {
    if (!campsEnabled) return;
    const zoneId = deps.getCurrentArea();
    if (!deps.isZoneArea(zoneId) || zoneId === deps.DEV_ARENA_ZONE_ID) return;
    if (!window.TemporaryLocales) return;
    if (_banditZoneWorkInFlight.has(zoneId)) return;
    const reentered = _banditZoneEntryPending.delete(zoneId);
    if (!_seededBanditZones.has(zoneId)) {
      _banditZoneWorkInFlight.add(zoneId);
      seedBanditCampsForZone(zoneId)
        .then(() => _seededBanditZones.add(zoneId))
        .catch(e => deps.debugLog('Bandits: camp seed failed: ' + e.message, 'warn'))
        .finally(() => _banditZoneWorkInFlight.delete(zoneId));
      return;
    }
    ensureBanditCampMeshes(zoneId);
    if (!reentered) return;
    const pin = deps.activeBountyForZone?.(zoneId);
    const missingPin = pin && !(_banditCampInstances.get(zoneId) || []).some(r => r.captainName === pin.captainName && !r.captainDefeated);
    if (!missingPin) return;
    _banditZoneWorkInFlight.add(zoneId);
    seedBanditCampsForZone(zoneId)
      .catch(e => deps.debugLog('Bandits: camp seed failed: ' + e.message, 'warn'))
      .finally(() => _banditZoneWorkInFlight.delete(zoneId));
  }

  function banditTentNearPx() { return deps.TILE * 1.7; }
  let _lastTentFocus = { result: 'not-checked', nearby: 0, hasRay: false, hasFocusApi: false }; // Mobile-readable torch targeting.

  const BANDIT_TENT_AIM_MAX_WORLD = 24; // Camera-ray intersection budget for the visible tent surface, matching the shared world-focus range.
  let _banditTentRaycaster = null; // Reused by aimedBanditTent so checking the target every frame does not allocate a Raycaster.

  function banditTentRayHit(zoneId, obj, raycaster) {
    const root = _banditCampMeshes.get(zoneId)?.get(obj.id)?.mesh; // Registered tent render group, never a proximity-only proxy.
    const surface = root?.children?.find(child => child.userData?.banditTentAimSurface); // The authored canvas mesh, excluding burn flames/outline children.
    if (!root?.visible || !surface?.visible) return null;
    root.updateWorldMatrix?.(true, true);
    return raycaster.intersectObject(surface, true); // The shared picker chooses the nearest real surface intersection.
  }

  function aimedBanditTent(zoneId) {
    const nearby = _banditZoneTents(zoneId).filter(obj => {
      if (obj.destroyed) return false;
      const center = banditTentCenterPx(obj);
      return Math.hypot(deps.player.x - center.x, deps.player.y - center.y) <= banditTentNearPx();
    });
    if (!nearby.length) {
      _lastTentFocus = { result: 'none-nearby', nearby: 0, hasRay: false, hasFocusApi: !!window.InteractionTargeting?.focusCandidates };
      return null;
    }
    const targeting = window.InteractionTargeting;
    const ray = targeting.geometryReady() ? targeting.getRay() : (deps.getPlayerInteractionRay?.() || deps.getPlayerAimRay?.());
    const raycaster = _banditTentRaycaster = targeting.raycasterFor(ray,BANDIT_TENT_AIM_MAX_WORLD,_banditTentRaycaster);
    if (!raycaster) {
      _lastTentFocus = { result: ray ? 'invalid-ray' : 'missing-ray', nearby: nearby.length, hasRay: !!ray, hasFocusApi: true };
      return null;
    }
    const selected = targeting.nearestMeshHit(nearby, obj => banditTentRayHit(zoneId,obj,raycaster));
    const focus = selected ? {candidate:{type:'bandit-tent',id:selected.candidate.id,data:selected.candidate},
      point:selected.point,distanceWorld:selected.distanceWorld} : null; // Real canvas, never a broad tent AABB.
    if (!focus) {
      _lastTentFocus = { result: 'ray-missed', nearby: nearby.length, hasRay: true, hasFocusApi: true };
      return null;
    }
    if (focus.candidate.data.burning || !(focus.candidate.data.interactable?.lootable || focus.candidate.data.interactable?.burnable)) {
      _lastTentFocus = { result: 'not-actionable', nearby: nearby.length, hasRay: true, hasFocusApi: true, tentId: focus.candidate.data.id };
      return null; // A burning/empty tent physically blocks a tent behind it; never aim through its canvas.
    }
    const owner = _banditCampMeshes.get(zoneId)?.get(focus.candidate.data.id)?.mesh; // Do not treat the hit tent's own canvas as an occluder.
    if (!targeting.meshSightClear(raycaster,selected.hit,owner)) {
      _lastTentFocus = { result:'occluded',nearby:nearby.length,hasRay:true,hasFocusApi:true,tentId:focus.candidate.data.id };
      return null;
    }
    if (targeting.hostilePrecedes(focus,BANDIT_TENT_AIM_MAX_WORLD)) {
      _lastTentFocus = { result: 'nearer-hostile', nearby: nearby.length, hasRay: true, hasFocusApi: true };
      return null;
    }
    window.DebugHitboxes?.noteInteractionFocus?.(focus);
    _lastTentFocus = { result: 'focused', nearby: nearby.length, hasRay: true, hasFocusApi: true, tentId: focus.candidate.data.id };
    return focus.candidate.data;
  }

  // The destroyed tent owns the revealed chest until the camp retires.
  function banditChestTile(obj) {
    const center = banditTentCenterPx(obj);
    return { col: Math.floor(center.x / deps.TILE), row: Math.floor(center.y / deps.TILE) };
  }

  function ensureBanditChestMesh(zoneId, rec, obj, zi, meshes) {
    if (meshes.get(obj.id)?.mesh?.parent === zi.scene) return;
    const old = meshes.get(obj.id);
    if (old) { _disposeBanditProp(zoneId, old); meshes.delete(obj.id); }
    const mesh = window.WildTreasure?.buildChestMesh?.(1); // Reuse the normal wooden chest geometry.
    if (!mesh) return;
    const {col, row} = banditChestTile(obj);
    const tile = zi.grid?.[row]?.[col];
    mesh.position.set(col + .5, tile ? deps.tileSurfaceYInArea(tile, zoneId) : deps.NORMAL_TOP, row + .5);
    deps.markOutline(mesh);
    zi.scene.add(mesh);
    const chestTileKey = col + ',' + row; // Stored on the mesh entry for exact removal on claim or camp collapse.
    let lookup = _banditChestsByZone.get(zoneId);
    if (!lookup) { lookup = new Map(); _banditChestsByZone.set(zoneId, lookup); }
    lookup.set(chestTileKey, { rec, obj, mesh });
    const disposeCollision=window.WildTreasure.registerChestCollision?.(zoneId,'bandit-chest:'+obj.id,mesh); // Same physical envelope as its shared chest model.
    meshes.set(obj.id, { mesh, light: null, sfxSource: null, collisionTiles: [], propId: obj.id, chestTileKey, disposeCollision });
  }

  // Rolls and grants a bandit chest's contents (camp tents and ruined fort vaults).
  // `upgradeOre` ({ ore_<metal>: count }) replaces the usual chance of lower-tier
  // ore: a ruined fort's vault pays like a ruin's final vault. `extra` ({ key: count }) comes on top.
  function awardChest({zoneId, tier, award, rolls = 1, label = 'Bandit Chest', upgradeOre = null, extra = null, blueprintChance = 0}) {
    const parts = [];
    const manuals = window.TechniqueScrolls; // Existing Combo Manual authority shared by fort vaults and outdoor bandit chests.
    const excludedManualKeys = new Set((manuals?.allComboManeuverManuals?.() || [])
      .filter(manual => (Number(deps.inventory?.[manual.key]) || 0) > 0).map(manual => manual.key)); // Unread Pack copies must not be awarded a second time.
    const random = () => window.GameRandom?.random?.() ?? deps.rnd?.() ?? Math.random(); // Existing bandit loot RNG, sampled only when a chest is claimed.
    const awardComboManual = (bonus = false) => {
      if (random() >= 0.15) return false; // One normal 15% opportunity per chest, and an independent opportunity per lockpick bonus.
      const key = manuals?.rollComboManeuverManualKey?.({ source: 'banditChest', random, excludeKeys: excludedManualKeys });
      if (!key || (Number(deps.inventory?.[key]) || 0) >= window.InventoryStacks.MAX_TOTAL) return false;
      const grant = () => {
        const labels = grantBanditLoot({ [key]: 1 }); // Use the same Pack grant path as other bandit treasure.
        parts.push(...(bonus ? labels.map(text => '✨ ' + text) : labels));
      };
      if (bonus && window.WorldPopupText?.withBonusReward) window.WorldPopupText.withBonusReward(grant); else grant();
      excludedManualKeys.add(key); // Keep subsequent earned bonus rolls distinct from the manual just granted.
      return true;
    };
    for (let roll=0; roll<rolls; roll++) {
      const gained = deps.rollLootPool('banditChest', {zoneId, encounterTier: tier});
      for (const [key, qty] of Object.entries((roll === 0 && extra) || {})) gained[key] = (gained[key] || 0) + qty;
      for (const [key, qty] of Object.entries((roll === 0 && upgradeOre) || {})) {
        gained[key] = (gained[key] || 0) + qty;
        window.TownMine?.recordHeldOres?.([key.slice(4)]);
      }
      const ore = roll === 0 && !upgradeOre && window.MetalReinforcement?.rollLowerTierOreDrop?.('banditChest', deps.rnd); // Once per chest; extra rolls and lockpick bonuses don't repeat it.
      if (ore) {
        gained[ore.itemKey] = (gained[ore.itemKey] || 0) + ore.quantity;
        window.TownMine?.recordHeldOres?.([ore.oreKey]);
      }
      parts.push(...(window.TrinketSystem?.claimLoot?.(gained, 'bandit-chest') || []));
      parts.push(...grantBanditLoot(gained));
    }
    if (blueprintChance > 0 && random() < blueprintChance) { // Wagon blueprint, prefer unowned of this tier.
      const item = window.WagonGarage?.rollBlueprintItem?.(tier, random);
      if (item) parts.push(...grantBanditLoot(item));
    }
    awardComboManual(); // Base chest chance is independent of its ordinary loot and the number of fort vault rolls.
    const bonusCount = Math.min(4, Math.max(0, Math.floor(Number(award?.bonusDrops)||0))); // Match the lockpicking award cap.
    for (let i=0; i<bonusCount; i++) {
      if (awardComboManual(true)) continue; // An earned Combo Manual replaces exactly one lockpick bonus, never the base chest reward.
      const extraPool = deps.rollLootPool('banditChest', {zoneId, encounterTier: tier, bonusReward:true});
      const candidates = Object.entries(extraPool).filter(([key,qty]) => qty > 0 && (!key.startsWith('trinket_') || window.TrinketSystem?.DEFINITIONS?.[key.slice(8)]));
      const trinketSystem = window.TrinketSystem; // Shared collection authority for fort and bandit chest bonus rewards.
      const trinkets = candidates.filter(([key]) => {
        if (!key.startsWith('trinket_')) return false;
        const status = trinketSystem?.collectionStatus?.(key.slice(8)); // Count registered and Pack copies before granting another bonus.
        return status && status.remaining > status.packed;
      });
      const nonTrinkets = candidates.filter(([key]) => !key.startsWith('trinket_')); // A capped trinket cannot consume a flawless lock bonus.
      const options = trinkets.length ? trinkets : nonTrinkets;
      const random = () => window.GameRandom?.random?.() ?? Math.random(); // Existing single bonus draw.
      const preferred = trinkets.length ? trinketSystem?.pickWeighted?.(trinkets, entry => entry[0].slice(8), () => 1, random) : null;
      const choice = preferred || options[Math.min(options.length-1, Math.floor(random() * options.length))] || ['gold', 4]; // Each earned bonus stays one actual reward, even after the collection is full.
      const extra = {[choice[0]]: choice[1]};
      const grant = () => {
        const labels = window.TrinketSystem?.claimLoot?.(extra, 'bandit-chest') || [];
        labels.push(...grantBanditLoot(extra));
        parts.push(...labels.map(text => '✨ ' + text));
      };
      if (window.WorldPopupText?.withBonusReward) window.WorldPopupText.withBonusReward(grant); else grant();
    }
    deps.refreshItemScroll(); deps.buildInventoryGrid(); deps.buildPackClothingSection?.(); deps.refreshActionBar();
    (deps.scheduleLootMemberSave || deps.saveMemberWorldData)?.();
    deps.showToast('Opened ' + label + ': ' + parts.join(', '), true);
  }

  function chestObjectAt(zoneId, col, row) {
    const entry = _banditChestsByZone.get(zoneId)?.get(col + ',' + row); // Cheap miss for every ordinary tile.
    if (!entry) return null;
    const { rec, obj, mesh } = entry;
    const valid = () => deps.getCurrentArea() === zoneId && (_banditCampInstances.get(zoneId) || []).includes(rec)
      && obj.chestRevealed && !obj.chestOpened && !!mesh?.parent
      && Math.hypot(deps.player.x - (col+.5)*deps.TILE, deps.player.y - (row+.5)*deps.TILE) <= banditTentNearPx();
    if (!valid()) return null;
    const id = 'bandit-chest:' + zoneId + ':' + obj.id; // Stable lock progress for this camp instance.
    return {
      id, col, row, mesh, type: 'treasure_chest', label: 'Bandit Chest',
      getButtons: () => [{ icon:'🗝️', label:'Pick Bandit Chest Lock', action:'obj_pick_bandit_chest', allowed:true, style:'primary', worldInteraction:true, promptRoot:mesh }],
      onAction(action) {
        if (action !== 'obj_pick_bandit_chest' || !valid()) return {ok:false,message:'Chest unavailable.'};
        const started = window.ChestLockpicking?.open?.({
          id, title:'Bandit Chest', tier:1, valid,
          onSuccess(award) {
            if (!valid()) return;
            obj.chestOpened = true; // Consume before reward callbacks can reenter the chest.
            removeBanditCampProp(zoneId, obj.id);
            rememberRetirement(rec, true);
            awardChest({zoneId, tier: rec.tier, award, blueprintChance: 0.33}); // Tent chests: 33% wagon blueprint of their tier.
          },
        });
        return {ok:false, deferMemberSave:true, message:started?'':'Lockpicking unavailable.'};
      },
    };
  }

  function removeBurnedTentFootprint(view, obj) {
    if (!view) return;
    const idx = view.objects.indexOf(obj);
    if (idx >= 0) view.objects.splice(idx, 1);
    for (let r = obj.y; r < obj.y + (obj.h || 1); r++) {
      for (let c = obj.x; c < obj.x + (obj.w || 1); c++) {
        if (view.tiles[r]?.[c]?.occupiedBy === obj.id) view.tiles[r][c].occupiedBy = obj.temporaryLocaleInstanceId;
      }
    }
  }

  function finishBurnBanditTent(zoneId, obj) {
    if (obj.destroyed) return;
    const rec = (_banditCampInstances.get(zoneId) || []).find(r => r.instance.id === obj.temporaryLocaleInstanceId);
    const amount = rec ? Math.max(0, Number(rec.cfg?.campLifecycle?.tentBurnRapport ?? 10)) : 0; // No reward from a retired camp's stale mesh.
    obj.burning = false;
    obj.destroyed = true;
    removeBurnedTentFootprint(_banditZoneViews.get(zoneId), obj);
    removeBanditCampProp(zoneId, obj.id);
    if (rec) { obj.chestRevealed = true; ensureBanditCampMeshes(zoneId); }
    if (amount > 0) {
      for (const id of ['spearhead_unumanuk', 'porakaneki_chief', 'omgurku_chief']) window.NpcRapport?.adjust?.(id, amount, 'bandit_tent_burned');
      window.SlagothimTraders?.awardBanditTentRapport?.(amount);
    }
    rememberRetirement(rec, amount > 0); // Snapshot the consumed tent only after applying its reward.
    if (amount > 0) (deps.scheduleLootMemberSave || deps.saveMemberWorldData)?.();
  }

  function burnBanditTent(zoneId, obj) {
    if (obj.burning || obj.destroyed) return;
    obj.burning = true;
    const rec = (_banditCampInstances.get(zoneId) || []).find(r => r.instance.id === obj.temporaryLocaleInstanceId);
    const burnS = Math.max(0.1, Number(rec?.cfg?.campLifecycle?.tentBurnSeconds ?? BANDIT_TENT_BURN_S));
    obj.burnEndsAt = performance.now() + burnS * 1000;
    if (obj.interactable) { obj.interactable.lootable = false; obj.interactable.burnable = false; }
    const entry = _banditCampMeshes.get(zoneId)?.get(obj.id);
    if (entry?.mesh && !entry.mesh.children.some(child => child.userData?.banditFireEffect)) {
      entry.mesh.add(buildBanditFireEffect(3.4));
    }
    rememberRetirement(rec);
    const ready = (rec?.preparedReserve || []).filter(slot => slot.ready).length;
    window.__farmLog?.('[bandits] tent ignition: ' + ready + ' prepared reserve(s); ' + (rec?.preparedReserve?.length || 0) + ' total pending/ready.', 'wildlife');
    queueTentEscape(rec, obj);
    deps.showToast('🔥 The bandit tent is ablaze.', true);
    window.__farmLog?.('[bandits] tent ' + obj.id + ' ignited; it will burn down in ' + burnS + 's.', 'wildlife');
  }

  function igniteAimedTentWithTorch() {
    const zoneId=deps?.getCurrentArea?.(); // Current zone is the only eligible fire-action authority.
    if (!zoneId || !deps.isZoneArea(zoneId)) return false;
    const tent=aimedBanditTent(zoneId); // Uses the existing physical canvas ray and close-range check.
    if (!tent || tent.burning || tent.destroyed) return false;
    burnBanditTent(zoneId,tent);
    return true;
  }

  function igniteTorchMelee(zoneId, matches, all = false) {
    if (!deps?.isZoneArea(zoneId) || zoneId !== deps.getCurrentArea()) return false;
    const meshes = _banditCampMeshes.get(zoneId);
    let ignited = false; // Area flames may catch several tents at once.
    for (const tent of _banditZoneTents(zoneId)) {
      if (tent.destroyed || tent.burning || !matches(meshes?.get(tent.id)?.mesh)) continue;
      burnBanditTent(zoneId, tent);
      ignited = true;
      if (!all) break;
    }
    return ignited;
  }

  function igniteTorchSegment(zoneId,start,end,maxT=1,radius=0) {
    if (!deps || zoneId !== deps.getCurrentArea() || !deps.isZoneArea(zoneId) || !start || !end) return false;
    const limit=Math.max(0,Math.min(1,Number(maxT) || 0));
    const finish=start.clone().lerp(end,limit); // Cannot ignite a tent behind a projectile-blocking wall.
    const delta=finish.clone().sub(start);
    const box=new THREE.Box3(); // Reused for each tent rather than allocating per camp prop.
    const meshMap=_banditCampMeshes.get(zoneId);
    let first=null;
    for (const tent of _banditZoneTents(zoneId)) {
      if (tent.burning || tent.destroyed) continue;
      const mesh=meshMap?.get(tent.id)?.mesh;
      if (!mesh?.visible) continue;
      mesh.updateWorldMatrix?.(true,true);
      box.setFromObject(mesh).expandByScalar(Math.max(.04,Number(radius)||0));
      if (box.isEmpty()) continue;
      let enter=0, exit=1; // Slab intersection on the real world-space tent bounds.
      for (const axis of ['x','y','z']) {
        const d=delta[axis];
        if (Math.abs(d)<1e-8) { if (start[axis]<box.min[axis] || start[axis]>box.max[axis]) {enter=2;break;} continue; }
        const t0=(box.min[axis]-start[axis])/d, t1=(box.max[axis]-start[axis])/d;
        enter=Math.max(enter,Math.min(t0,t1));
        exit=Math.min(exit,Math.max(t0,t1));
        if (enter>exit) break;
      }
      if (enter<=exit && enter>=0 && enter<=1 && (!first || enter<first.t)) first={tent,t:enter};
    }
    if (!first) return false;
    burnBanditTent(zoneId,first.tent);
    return true;
  }

  function updateBanditTentInteraction(dt) {
    updateBanditFireEffects(dt);
    updateSimpleHydra(dt);
    const zoneIdForBurn = deps.getCurrentArea();
    if (deps.isZoneArea(zoneIdForBurn)) {
      for (const tent of _banditZoneTents(zoneIdForBurn)) {
        if (tent.burning && performance.now() >= (tent.burnEndsAt || 0)) finishBurnBanditTent(zoneIdForBurn, tent);
      }
    }
  }

  function grantBanditLoot(gained) {
    const parts = [];
    for (const [key, qty] of Object.entries(gained || {})) {
      if (key === 'gold') {
        deps.inventory.gold = (deps.inventory.gold || 0) + qty;
        parts.push('💰' + qty + 'g');
        continue;
      }
      deps.inventory[key] = Math.min(window.InventoryStacks.MAX_TOTAL, (deps.inventory[key] || 0) + qty);
      deps.clampInventoryStack(key);
      parts.push(deps.itemIconForKey(key) + '×' + qty);
    }
    return parts;
  }

  function _banditClothingPiece(cosmeticId, rolledSlot) {
    const store = deps.getStoreClothingPieces().find(p => p.id === cosmeticId);
    if (store) return store;
    const shop = (window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || []).find(i => i.id === cosmeticId);
    if (shop) return { id: cosmeticId, label: shop.label, category: shop.category || rolledSlot, usesB: false, price: shop.price ?? 40 };
    const pretty = cosmeticId.split('::').pop().replace(/[_-]+/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
    return { id: cosmeticId, label: pretty, category: rolledSlot, usesB: false, price: 40 };
  }

  function grantFlaskerLoadoutLoot(c, parts) {
    if (c?.banditRank !== 'flasker') return parts;
    const recipeIds = [...new Set(c.def?.banditFlaskLoadout || [])]; // Exact two combat loadout types become the guaranteed corpse drops.
    const tuning = c.def?.banditFlaskerTuning || {}; // Spawn-time tuning keeps quantity stable even if config hot-reloads before looting.
    const minQty = Math.max(1, Math.floor(Number(tuning.lootMinPerType) || 2)); // Used to make every loadout type drop several flasks.
    const maxQty = Math.max(minQty, Math.floor(Number(tuning.lootMaxPerType) || 4)); // Upper bound for each of the two guaranteed stacks.
    for (const recipeId of recipeIds) {
      const key = window.AlchemySystem?.ensureRecipeItemDef?.(recipeId, c.def?.banditFlaskPotencyTier || 0); // Registers the ordinary inventory item before granting it.
      if (!key) continue;
      const qty = minQty + Math.floor(deps.rnd() * (maxQty - minQty + 1));
      const maxStack = Number(window.InventoryStacks?.MAX_TOTAL) || 999999;
      deps.inventory[key] = Math.min(maxStack, (Number(deps.inventory[key]) || 0) + qty);
      const label = window.AlchemySystem?.RECIPE_DEFS?.[recipeId]?.label || 'Flask';
      parts.push(`🧪 ${label}×${qty}`);
    }
    return parts;
  }

  // `source` (optional, the dead entity) lets a Maskbound's mask keep the exact random procedural pattern it was generated with.
  function banditWornClothingItems(roster, source = null) {
    roster = window.ClothingDyeGroups?.normalizeRoster?.(roster) || roster; // Legacy saved rosters retain the visible material shade as loot.
    const catalog = deps.getDyeCatalog();
    const items = [];
    const forcedBySlot = roster?.clothingPatterns?.forcedOverpassBySlot || {};
    for (const cosmeticId of (roster?.equippedCosmetics || [])) {
      const armor = roster.metalArmorItems?.find(item => window.MetalArmorSystem?.baseCosmeticId?.(item) === cosmeticId); // Preserve alloy, maximum Temper, and article identity instead of converting armor into dyed cloth.
      if (armor) { items.push(applyLootCurse(JSON.parse(JSON.stringify(armor)), lootCurseFor(roster, cosmeticId, armor.slot))); continue; }
      const slot = roster.cosmeticSlots?.[cosmeticId] || 'torso';
      const piece = _banditClothingPiece(cosmeticId, slot);
      const tintSlot = window.BanditCombat.TINT_SLOT_BY_SLOT[piece.category]; // Loot uses the same clothing channel as the deceased humanoid's portrait.
      const dyeId = roster.appliedDyes?.[tintSlot] || null;
      const dyeBId = tintSlot ? roster.appliedDyes?.[`${tintSlot}_B`] : null; // Preserves ghoul silver trims and draped-pants secondary color in actual looted items.
      const dye = dyeId ? catalog.find(d => d.id === dyeId) : null;
      const dyeB = dyeBId ? catalog.find(d => d.id === dyeBId) : null;
      const lootItem = {
        uid: 'citem_bandit_' + Date.now().toString(36) + '_' + Math.floor(deps.rnd() * 1e6),
        cosmeticId: piece.id,
        slot: piece.category,
        label: (dye ? dye.label + ' ' : '') + piece.label,
        baseLabel: piece.label,
        colorA: deps.dyeToClothingColor(dye),
        colorB: dyeB ? deps.dyeToClothingColor(dyeB) : null,
        price: piece.price,
        sellPrice: Math.floor(piece.price * 0.4),
        sprite: deps.clothingSpriteForCosmetic(piece.id),
      };
      const wool=window.ClothingWeavingSystem?.rosterWoolProperties?.(roster,lootItem);
      if (wool?.weaveMaterial) {
        Object.assign(lootItem,wool); // The garment's actual material and weight survive looting and re-equipping.
        lootItem.label=(wool.weaveMaterial==='heavy'?'Heavy Wool ':'Light Wool ')+lootItem.label;
      }
      applyLootPattern(lootItem, forcedBySlot[slot], slot);
      const maskPattern = slot === 'mask' ? (source?.avatarRef?.profile?.bodyColors?.__hobunjiWovenClothing || []).find(descriptor => descriptor?.slot === 'mask' && descriptor?.weaving) : null;
      if (maskPattern) lootItem.weaving = JSON.parse(JSON.stringify(maskPattern.weaving)); // The worn mask's own generated primary + overpass patterns and ink colors.
      items.push(applyLootCurse(lootItem, lootCurseFor(roster, cosmeticId, slot)));
    }
    return items;
  }

  // Cursed on loot (cannot be worn until dispelled), like enchanted relic weapons looted bound: a lich's tanged circlet (Garanki dispels it) and a
  // Maskbound's mask (Father Hunundi, later). A lich's other garments, including face wraps, are ordinary.
  function lootCurseFor(roster, cosmeticId, slot) {
    if ((roster?.lichType || roster?.specialLichId) && /circlet/i.test(cosmeticId)) return { kind: 'circlet', dispelBy: 'garanki' };
    if (roster?.maskboundTroop && (slot === 'mask' || window.isPortraitMaskCosmeticId?.(cosmeticId))) return { kind: 'mask', dispelBy: 'hunundi' };
    return null;
  }
  function applyLootCurse(item, curse) {
    if (!item || !curse) return item;
    item.cursed = { ...curse, originalLabel: item.label }; // Dispelling restores the label and clears the flag.
    item.label = 'Cursed ' + item.label;
    return item;
  }
  // A forced woven pattern (including its per-spawn random frame and pattern color) travels with the looted piece as real weaving data.
  function applyLootPattern(item, forced, slot) {
    if (!item || !forced?.pattern) return item;
    const pattern = window.NpcWardrobe?.forcedPatternForRender?.({}, slot, forced) || JSON.parse(JSON.stringify(forced.pattern)); // No body scale: the wearer's own rig differs.
    item.weaving = { ...(item.weaving || {}), forcedOverpassPattern: pattern, ...(Array.isArray(forced.roles) && forced.roles.length ? { forcedOverpassRoles: [...forced.roles] } : {}) };
    const patternHex = forced.fallbackColorC?.hex;
    if (/^#[0-9a-f]{6}$/i.test(patternHex || '')) {
      item.colorC = { hex: patternHex, label: 'Pattern' };
      if (forced.baseUsesPatternColor) { // Draped pants: the base layer is the pattern color, the drape keeps the main color.
        const main = item.colorA;
        item.colorA = { hex: patternHex, label: 'Pattern' };
        item.colorB = main || item.colorB;
      }
    }
    return item;
  }

  let lastEnemyLootMs = 0; // Latest corpse-loot input time for mobile diagnostics.
  function makeBanditCorpseWorldObject(c) {
    const trophyKey = c.isTribeHunter === true
      ? ({ omgurku: 'omgurkuHorn', porakaneki: 'porakanekiQuill' })[c.tribeId] || null
      : c.isPorakanekiHunter === true ? 'porakanekiQuill' : null; // Existing tribal humanoid corpses drop their own trophy, never bandit treasure.
    const holdSeconds = trophyKey ? 0 : (Number(c.lootHoldSeconds) || 0); // Tribal corpses use the ordinary pickup action, not the optional catacomb hold search.
    const canSearch=()=>!c.caveBodyId||window.CaveSiteSystem?.canSearchBody?.(c)===true; // Stale corpse objects cannot survive a cave reset or area change.
    return {
      id: 'corpse_' + c.id,
      type: 'bandit_corpse',
      promptRoot: c.avatarRef?.group || null,
      holdSeconds,
      holdLabel: 'Searching ' + (c.name || c.def.label) + '...',
      getButtons() {
        if (c.ruinNoLoot===true)return []; // Preserve the authored ruin no-loot contract and its existing regression guard.
        if (!canSearch())return []; // Closed, rising, spent, and stale catacomb bodies cannot be searched.
        if (trophyKey && c.corpseLooted === true)return []; // A claimed trophy must not leave a Collect prompt on a preserved corpse.
        if (holdSeconds > 0) return [{ icon: c.lootIcon || '🦴', label: 'Hold to Search', action: 'corpse_hold_loot', style: 'primary', allowed: true, worldInteraction: true, requiresHold: true, holdTargetId: 'corpse_' + c.id, promptRoot: c.avatarRef?.group || null }];
        return [{ icon: trophyKey === 'omgurkuHorn' ? '📯' : trophyKey === 'porakanekiQuill' ? '🪶' : '🪙',
          label: trophyKey ? 'Collect ' + (trophyKey === 'omgurkuHorn' ? 'Omgurku Horn' : 'Porakaneki Quill') : 'Loot ' + (c.name || c.def.label),
          action: 'obj_loot_corpse', style: 'primary', allowed: true }];
      },
      onAction(action) {
        if (action !== 'obj_loot_corpse') return { ok: false, message: 'Unknown action.' };
        if(c.ruinNoLoot===true)return {ok:false,message:'This test-room opponent carries no loot.'}; // Also protects against calling the corpse action directly.
        if (!canSearch())return {ok:false,message:'This body cannot be searched.'}; // Validate again at commit, not only when the hold prompt appears.
        if (trophyKey && c.corpseLooted === true) return { ok: false, message: 'This trophy has already been collected.' }; // Repeated mobile presses cannot mint another tribal currency token.
        if (trophyKey && (Number(deps.inventory[trophyKey]) || 0) >= (Number(window.InventoryStacks?.MAX_TOTAL) || 999)) {
          return { ok: false, message: 'Make room in your pack to collect this trophy.' }; // Never consume the body when its one guaranteed token cannot fit.
        }
        const lootStarted=window.performance?.now?.() ?? Date.now(); // Measure only the active loot input.
        if (trophyKey) window.NpcGifting?.registerTribalTrophyItems?.(deps.ITEM_DEFS, deps.inventoryItems); // Defensive registration when a corpse is opened before NPC gifting initialized.
        // Save the unique bound weapon before consuming the corpse or awarding repeatable ordinary loot.
        const captainWeapon = !trophyKey && c._banditCaptainArmament ? window.BanditCaptainArmaments?.grantCorpseWeapon?.(c) : null;
        if (!trophyKey && c._banditCaptainArmament && !captainWeapon) return { ok: false, message: 'Could not collect the bound weapon. Try again.' };
        const coffinRelic=c.ruinWallCoffin?window.GhoulSpecialVariants?.lootEnchantedWeapon?.(c):null;
        if(c.ruinWallCoffin&&!coffinRelic)return {ok:false,message:'Could not collect the bound weapon; try again.'}; // Preserve corpse if grant fails.
        let lichRelic=null; // A carried ancient armament is separate from the unarmed lich casting socket.
        if(!trophyKey&&c.enemyClass==='harlyao-lich'&&!c.ruinNoLoot&&c.areaId!=='map_dev_arena'&&window.HarlyaoRelics?.makeRelic){
          if(c._lichFormulaRelic===undefined)c._lichFormulaRelic=(window.GameRandom?.random?.()??Math.random())<.5?window.HarlyaoRelics.makeRelic(undefined,'Harlyao','final'):null;
          if(c._lichFormulaRelic&&!c._lichFormulaKey){c._lichFormulaKey=window.HarlyaoRelics.grantBoundRelic(c._lichFormulaRelic);if(!c._lichFormulaKey)return {ok:false,message:'Could not collect the lich relic; try again.'};}
          lichRelic=c._lichFormulaKey;
        }
        const parts = grantBanditLoot(trophyKey ? { [trophyKey]: 1 } : deps.rollLootPool(c.def.lootPool, { entity: c }));
        if (trophyKey) c.corpseLooted = true; // Mark the actual source before despawn, not only the temporary interaction object.
        if (!trophyKey) { // Ordinary bandits, ghouls and liches retain every existing corpse bonus; tribe hunters receive their trophy only.
          const specialAmmo = window.RangedWeapons?.rollSpecialAmmoLoot?.() || 0;
          if (specialAmmo) parts.push(`🏹 Special Ammo×${specialAmmo}`);
          grantFlaskerLoadoutLoot(c, parts); // Flaskers always surrender several of both infinite combat loadout types on death.
          const relic = coffinRelic||window.GhoulSpecialVariants?.lootEnchantedWeapon?.(c); // A Shadowknight's enchanted weapon comes off the body, still bound.
          if (relic) parts.push('🗡️ Bound ' + relic.label);
          if(lichRelic)parts.push('🗡️ Bound lich relic weapon');
          if (captainWeapon) parts.push('⚒️ ' + captainWeapon);
          for (const item of banditWornClothingItems(c.rosterRecord, c)) {
            deps.getPackClothing().push(item);
            window.MetalArmorSystem?.learnBlueprints?.([item]); // Unlock at acquisition even if the player sells the loot before visiting the smith.
            parts.push('👘 ' + item.label);
          }
        }
        // keepCorpseAfterLoot: the body stays where it fell (e.g. a lich's
        // skeletons it can raise again); it just stops being lootable.
        if (c.keepCorpseAfterLoot) {
          c.corpseLooted = true;
          if(c.caveBodyId)window.CaveSiteSystem?.recordBodyLooted?.(c);
        }
        else { deps.corpseObjects.delete(c); deps.despawnCreature(c); if (captainWeapon) window.BanditCaptainArmaments?.discard?.(c); }
        deps.refreshItemScroll();
        deps.buildInventoryGrid(); // This is a no-op when the Pack is closed.
        if (deps.isMenuOpen?.() !== false) deps.buildPackClothingSection();
        (deps.scheduleLootMemberSave || deps.saveMemberWorldData)();
        lastEnemyLootMs=Math.round((window.performance?.now?.() ?? Date.now())-lootStarted);
        return {
          ok: true, deferMemberSave: true, // Avoid useActiveAction doing an immediate save after we already queued a deferred one.
          message: parts.length
            ? `Looted the ${c.name || c.def.label}: ${parts.join(' ')}`
            : `The ${c.name || c.def.label} carried nothing.`, // Minions/liches share this path; their own name, not the base 'Bandit' def label.
        };
      },
    };
  }

  window.BanditCamps = {
    init, captureRetirements, memberSaveCommitted, getRetirementRevision: () => retirementRevision,
    campMemberCapture: () => deps?.captureMemberWorldData || null, // Shared camp destruction/reward transaction serializer.
    allowsTentExitStep, advanceTentExit, // Shared native creature movement, not a separate teleport or AI scheduler.
    _simpleHydra: { campInstances: _banditCampInstances, update: updateSimpleHydra, spawnBandit: spawnSimpleHydraBandit, rankFor: simpleHydraRank, flaskerCountForGrunts, queueTentEscape, drainTentEscapes, finishBurnBanditTent, zoneViews: _banditZoneViews, tentExitPlan, simpleHydraPoint, updatePreparedCamp, clearPreparedCamp },
    tothalShelterSnapshot: () => ({ storm: window.TothalBlizzard?.currentState?.()?.storm || 0,
      shelteredZones: [...tothalShelteredCampZones],
      residentCount: [...deps.hostileObjects].filter(c => !!c._tothalTentShelter).length }), // Mobile-copyable garrison audit. // Test seam: executes the camp reinforcement lifecycle without a full zone.
    isCampCleared: isBanditCampCleared,
    regionalPressure: zoneId => campsEnabled?(_banditCampInstances.get(zoneId)||[]).filter(rec=>!rec.hideoutMapId&&!rec.captainDefeated&&!Number.isFinite(rec.collapseCivilDay)&&!isBanditCampCleared(rec)).length:0, // Established camps only, no captain/bounty simulation.
    recordDeath: recordBanditDeath,
    gang: campId => window.SocialGroups?.get(gangGroupId(campId)) || null, // { members, leaderId } for future ambush/morale systems.
    campCivilDay, campZoneOccupied, registerHideout, forgetHideout, invalidateHideoutRegistrations, spawnHideoutMember, canSeedBounty,
    updateCampBanners: updateBanditCampBanners,
    senseTargets, // Active bandit-camp tents/fires for the Perception landmark glow.
    companionPerceptionRangePx: _companionPerceptionRangePx,
    updateCompanionPerception,
    forgetDenPerception,
    updateRandomEncounters,
    forgetZoneState: forgetZoneBanditState,
    hasPendingCampCollapse, // Cache-release guard; do not re-seed a defeated captain before midnight.
    campCollapseDebug: () => [..._pendingCampCollapseZones].flatMap(zoneId => (_banditCampInstances.get(zoneId) || []).filter(r => Number.isFinite(r.collapseCivilDay)).map(r => ({ zoneId, captain: r.captainName, due: r.collapseCivilDay, occupied: campZoneOccupied(zoneId) }))).concat([...retirementLedger.values()].filter(entry => !(_banditCampInstances.get(entry.zoneId) || []).some(rec => rec.instance.id === entry.id)).map(entry => ({ zoneId: entry.zoneId, captain: entry.captainName, due: entry.due, occupied: campZoneOccupied(entry.zoneId), unloaded: true }))),
    ensureCurrentZoneCamps: ensureCurrentZoneBanditCamps,
    updateTentInteraction: updateBanditTentInteraction,
    igniteAimedTentWithTorch, igniteTorchMelee, igniteTorchSegment, // Shared instant ignition for held and thrown lit torches.
    chestObjectAt,
    awardChest,
    makeCorpseWorldObject: makeBanditCorpseWorldObject,
    markZoneEntered: (zoneId) => _banditZoneEntryPending.add(zoneId),
    prepareArrivalGuards,
    isZonePreparing: zoneId => _banditZoneWorkInFlight.has(zoneId)||arrivalGuardPending(zoneId), // Includes awaited initial guard portrait work.
    get tentInteractionDebug() { return { focus: { ..._lastTentFocus } }; },
    get lastEnemyLootMs() { return lastEnemyLootMs; }, // Exposed for mobile performance reports.
    get campInstances() { return _banditCampInstances; },
    get perceivedThreats() { return _perceivedThreats; },
    get campsEnabled() { return campsEnabled; },
    set campsEnabled(v) { campsEnabled = !!v; if (!campsEnabled) clearPreparedCamp(); },
    preparedReserveSnapshot, // Available to the existing mobile state/debug tooling.
  };
  window.DevCompanion?.registerStateProvider?.('banditReserves', preparedReserveSnapshot);
})();
