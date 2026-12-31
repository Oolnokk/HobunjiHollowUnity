// Loads and renders the rich per-piece furniture data authored by
// docs/tools/furniture-avatar-author/index.html (docs/config/furniture-authored/
// <furnitureKey>.json — schema hobunji_furniture_authored_runtime.v1), as
// opposed to docs/js/procedural-furniture.js's own small hardcoded CATALOG
// recipes. Both share the same part schema (buildPartMesh), so this module
// is a thin loader/cache + group builder on top of that, plus accessors for
// the interaction metadata (seat anchors, particle emitters, processing
// warps/timelines, livestock stomp attach points) the authoring tool now
// exports alongside geometry.
//
// Intentionally data-driven rather than tied to any specific furniture kind
// (chair/station/etc.) — any key with a docs/config/furniture-authored/*.json
// file works the same way, so decorative pieces (tables, beds, ...) can opt
// into real authored geometry and interactables later without a rewrite.
(function () {
  'use strict';

  const CONFIG_BASE = window.__hobunjiFurnitureConfigBase || 'config/furniture-authored/';
  const AUTHORED_ASSET_REVISIONS = Object.freeze({ festivalSweets:'20261224grounded1', festivalMasks:'20261224grounded1', festivalGifts:'20261224grounded1', festivalFeast:'20261224grounded1', festivalAncestors:'20261224grounded1', beastTrap:'20261213trapPatinaFlasks1', colorPoolRed:'20261210exitAudit3', colorPoolGreen:'20261210exitAudit3', colorPoolBlue:'20261210exitAudit3', festivalDuelArena:'20261206duelBoard1', traderSack:'20261208portraitSack1', festivalBlossoms:'20261224grounded1', bedroll:'20261129bedrollPlacement2', wallTorch:'20261130wallTorchGrip2', shattercaskBlasting:'20261128unlit1', ruinDefensePlinth:'20261128compositorMaterials1', burdenPlinth:'20261128compositorMaterials1', looseCrate:'20261128compositorMaterials1', crateStack:'20261130caveMaterials1', lifeTotem:'20261128compositorMaterials1', mineLadder:'20261128compositorMaterials1', campfire:'20261128compositorMaterials1' }); // Returning players must receive the new petal-free authored vase, not a cached rigid-flower JSON. // Editor previews resolve the same repository assets from their own document root.
  let surfaceBuildAncestors = []; // Scoped synchronous construction context survives existing two-argument furniture/VFX wrappers.
  const _cache = new Map(); // furnitureKey -> Promise<data|null>, .__value set once resolved

  // Synchronous accessor for already-resolved data — callers that build
  // meshes on demand (placement, respawn-on-load) should `await load(key)`
  // once up front, then use this for the rest of that object's lifetime.
  function peek(furnitureKey) {
    const cached = _cache.get(furnitureKey);
    return cached && cached.__value !== undefined ? cached.__value : null;
  }

  function load(furnitureKey) {
    if (_cache.has(furnitureKey)) return _cache.get(furnitureKey);
    const revision = AUTHORED_ASSET_REVISIONS[furnitureKey]; // Only changed assets use a revisioned URL; the ordinary furniture cache stays untouched.
    const promise = fetch(CONFIG_BASE + furnitureKey + '.json' + (revision ? '?v=' + revision : ''))
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null)
      .then((data) => { promise.__value = data; return data; });
    _cache.set(furnitureKey, promise);
    return promise;
  }


  const wallTorchSpriteUrl = typeof document !== 'undefined' && document.currentScript?.src
    ? new URL('../assets/toolsprites/torch_wall.png', document.currentScript.src).href
    : 'assets/toolsprites/torch_wall.png'; // Offline copy of torch.png with the held torch's off-white fuel tint; raw markers remain in the handheld source.
  const wallTorchArtCaches = new WeakMap(); // One torch texture and mesh/material pair per Three.js instance, not per fixture.
  function getWallTorchArt(Three) {
    if (wallTorchArtCaches.has(Three)) return wallTorchArtCaches.get(Three);
    if (!Three?.TextureLoader || !Three?.PlaneGeometry || !Three?.MeshBasicMaterial) return null;
    const texture = new Three.TextureLoader().load(wallTorchSpriteUrl, undefined, undefined,
      error => window.__farmLog?.('[wall torch] torch.png: ' + String(error?.message || error), 'warn'));
    if (Three.SRGBColorSpace) texture.colorSpace = Three.SRGBColorSpace;
    if (Three.NearestFilter) texture.magFilter = Three.NearestFilter; // Preserve pixel edges.
    const art = {
      texture,
      geometry: new Three.PlaneGeometry(.26,.70),
      material: new Three.MeshBasicMaterial({
        map:texture,color:0xffffff,transparent:true,alphaTest:.1,
        depthTest:true,depthWrite:true,side:Three.DoubleSide,toneMapped:false
      }),
    }; // Shared geometry and material keep multiple torches cheap.
    wallTorchArtCaches.set(Three,art);
    return art;
  }

  function attachWallTorchSprite(group, Three = window.THREE, options = {}) {
    if (!group?.add || !Three?.Group || !Three?.Mesh) return null;
    const previous = group.getObjectByName?.('wall_torch_handheld_sprite');
    if (previous) return previous; // Avoid duplicate decorative lights on reattachment.
    const shared = getWallTorchArt(Three);
    if (!shared) return null;
    const origin = options.position || [0,.865,.34]; // Baked grip pivot at the unchanged wall_torch_rest box centroid.
    const scale = Number.isFinite(Number(options.scale)) ? Math.min(3,Math.max(.2,Number(options.scale))) : 1;
    const pivot = new Three.Group(); // Parent transform follows arbitrary wall yaw and support adjustment.
    pivot.name = 'wall_torch_handheld_sprite';
    pivot.position.set(Number(origin[0])||0,Number(origin[1])||0,Number(origin[2])||0);
    pivot.rotation.x = Math.PI / 6; // 30° outward from vertical; the wooden socket below uses the same X-axis tilt.
    pivot.scale.setScalar(scale);
    const png = new Three.Mesh(shared.geometry,shared.material);
    png.name = 'wall_torch_actual_handheld_png';
    png.rotation.z = Math.PI; // torch.png's business end is image -Y: DOWN on the artwork is UP when mounted.
    // Baked from the authored hand grip (-.08, 0, -.05), its .5 x (1204/900) plane,
    // the .26 x .70 furniture plane and PI sprite flip. The grip is now exactly the pivot.
    png.position.set(-.0416,.0261627907,0);
    png.userData.nonInteractive = true;
    png.raycast = () => {}; // Pixel art never blocks fixture selection or game interactions.
    png.userData.noOutline = true; // The authored torch PNG already has its own black silhouette ink.
    png.userData.hobunjiSharedWallTorchArt = true; // FurnitureVesselRuntime preserves this cached geometry/material when discarding a temporary fallback.
    png.layers?.disable?.(1); // A billboard must never inherit the 3D generated-shell outline pass.
    pivot.add(png);
    const flameAnchor = new Three.Group(); // World/player-campfire particles follow the torch's existing tilted grip.
    flameAnchor.name = 'wall_torch_campfire_flame_anchor';
    flameAnchor.position.set(-.0337484383,.2692937755,.021); // Baked original purple-mask centroid, relative to the grip; retain the front-of-art depth.
    pivot.add(flameAnchor);
    group.userData = group.userData || {};
    group.userData.wallTorchFireAnchor = flameAnchor; // InteriorFireFloorRuntime uses this anchor for the canonical emitter.
    if (Three.PointLight && options.light !== false) {
      const light = new Three.PointLight(0xffa04a,.85,5,2); // Preserve existing wall-torch light mask behavior.
      light.name = 'WallTorchLight';
      light.position.set(-.0337484383,.2692937755,.043); // Move the existing light with the corrected wick; no extra light.
      light.userData.intentionalFakeLightSource = true;
      light.userData.furnitureLightMask = true;
      window.FurnitureLightRegistry?.register?.(light);
      pivot.add(light);
    }
    pivot.userData.wallTorchSpriteUrl = wallTorchSpriteUrl; // Mobile-visible inspection of loaded sprite provenance.
    group.add(pivot);
    group.addEventListener?.('added', () => {
      // Only a mounted host owns ambient fire. FurnitureVesselRuntime may create an
      // unattached temporary authored group and move its children into the live one.
      // Registering on that temporary group used to allocate an orphan emitter.
      window.InteriorFireFloorRuntime?.onAuthoredFurnitureReady?.(group, null, 'wallTorch');
    }); // House-mounted torches bypass the normal furniture builder but still join the shared ambient scheduler.
    return pivot;
  }

  // Builds a full-fidelity THREE.Group from authored `parts`. Each child
  // mesh is tagged with its authored part id in userData so particle/warp/
  // stomp playback (see docs/game.js's processing-station VFX) can find its
  // target part later without re-walking the parts array. Also stashes each
  // mesh's authored (rest-pose) local matrix — applyWarp/resetWarp recompose
  // from this every frame instead of mutating position/rotation/scale in
  // place, so repeated warp playback never drifts from the authored pose.
  function buildGroup(data, baseColor, ancestors = surfaceBuildAncestors) {
    const group = new THREE.Group();
    if (!data || !Array.isArray(data.parts)) return group;
    if (ancestors.includes(data.key) || ancestors.length >= 8) return group; // Reject recursive furniture containment without affecting unrelated placements.
    group.userData.surfaceAncestry = [...ancestors, data.key]; // Passed to nested authored furniture builds, including asynchronous loads.
    group.name = `authored_furniture_${data.key || 'unknown'}`;
    group.userData.authoredFurnitureKey = data.key || null; // Used by Pixel Probe/runtime diagnostics to identify authored furniture instances.
    if (data.fireHazard === true) group.userData.fireHazard = true; // Keep authored contact behavior on the live furniture root.
    group.userData.authoredFurnitureData = data; // Recognized-surface definitions drive live payload attachment anchors.
    if (data.puzzle) window.FurniturePuzzleProperties?.applyToObject3D?.(group, data.puzzle, data.key); // Authored activators/mechanisms carry the same metadata into gameplay that the editors wire per instance.
    const meshById = new Map();
    const partById = new Map(); // Used by timeline liquid geometry, linked-container warps, and stomp anchors.
    for (const part of data.parts) partById.set(part.id, part);
    for (const part of data.parts) {
      const mesh = window.ProceduralFurniture.buildPartMesh(part, baseColor);
      if (part.kind === 'liquidSurface'&&!part.rockShape?.enabled) {
        const liquidGeometry = _liquidSurfaceGeometry(part, partById, Number(part.liquidLevel) || 0);
        if (liquidGeometry) { mesh.geometry?.dispose?.(); mesh.geometry = liquidGeometry; }
        _setLiquidMaterial(mesh, part, {
          color: part.color,
          opacity: part.surfaceOpacity,
          substanceColor: part.substanceColor,
          fillOpacity: part.substanceFillOpacity,
        });
      }
      window.FurnitureSurfacePngRuntime?.applyToPart?.(mesh, data, part); // Only v2 opted-in per-face PNGs; unchanged furniture retains its original material pipeline.
      mesh.name = `authored_${data.key || 'furniture'}_${part.name || part.id}`;
      mesh.userData.authoredPartId = part.id;
      mesh.userData.authoredPart = part;
      mesh.userData.authoredMatrix = new THREE.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale);
      group.add(mesh);
      meshById.set(part.id, mesh);
    }
    // Parent links are opt-in and local-space. Only the authored statue pieces
    // use them today; legacy furniture remains the same flat group.
    for (const part of data.parts) {
      if (!part.parentPartId || part.parentPartId === part.id) continue;
      const child = meshById.get(part.id), parent = meshById.get(part.parentPartId);
      if (!child || !parent) continue;
      let cursor = parent, cyclic = false;
      while (cursor && cursor !== group) {
        if (cursor === child) { cyclic = true; break; }
        cursor = cursor.parent;
      }
      if (!cyclic) parent.add(child); // Imported transforms are relative to the parent piece.
    }
    if (data.key === 'wallTorch') attachWallTorchSprite(group, THREE); // Author and game share the handheld torch artwork.
    group.userData.meshById = meshById;
    group.userData.partById = partById;
    if(data.tileSpan?.axis==='y'&&data.tileSpan.verticalTarget==='ceiling')
      group.addEventListener?.('added',()=>{window.InteriorEnvironmentRuntime?.fitCeilingFurniture?.(group);}); // Match the final owning room after placement.
    setTileSpan(group); // Apply rigid end offsets and surface-rooted center deformation before downstream attachments.
    if(data.parts.some(part=>part.rockShape?.enabled)&&window.ProceduralFurniture.applyRockContacts){
      const refreshRockContacts=()=>{group.userData.rockContactReport=window.ProceduralFurniture.applyRockContacts(meshById,data.parts);}; // Recompute the authored contact interfaces without modifying cached furniture definitions.
      for(const part of data.parts)if(part.kind==='glb')meshById.get(part.id).userData.onRockSourceReady=refreshRockContacts;
      refreshRockContacts();
    }
    if ((data.surfaceGrowth || []).some(recipe => (recipe.kind === 'iceStalagmites' || recipe.kind === 'stoneStalagmites'))) {
      for (const part of data.parts) if (part.kind === 'glb') {
        const driver = meshById.get(part.id); // GLB parts begin as invisible placeholder geometry; only actual loaded children can anchor ice.
        if (!driver) continue;
        const previousReady = driver.userData.onRockSourceReady; // Preserve the pre-existing rock-joint completion callback.
        driver.userData.onRockSourceReady = () => {
          previousReady?.();
          if (driver.parent !== group) return; // A removed/replaced model must not regenerate a stale furniture instance.
          window.FoliageGenerator?.applySurfaceGrowth(group, data.surfaceGrowth); // Re-sample all real lower meshes once each GLB finishes loading.
        };
      }
    }
    group.userData.authoredParticleEmitters = (data.particleEmitters || []).map(record => JSON.parse(JSON.stringify(record))); // Puzzle state controls moving effect rates.
    group.userData.staticGlowEmitterVisuals = group.userData.authoredParticleEmitters
      .filter(record => record.type === 'glowingSphere')
      .map(record => createEmitterVisual(group, record)); // Ordinary furniture displays glows even outside a puzzle, without a new frame loop.
    group.userData.timelineLiquidStates = new Map(); // Used by the live stomp anchor to follow the animated surface level.
    setItemPlacements(group, data, data.itemPlacements || []);
    // Gameplay shares the named, detected authoring surfaces (IDs + face memberships).
    // A carved chair/table must not use incidental triangles from its render mesh as navigation seams.
    if ((data.surfaceGrowth || []).some(recipe=>recipe.style==='cornerFill'||recipe.style==='wrap')) {
      window.FoliageGenerator?.replaceSemanticSurfaceGuides(group,(data.recognizedSurfaces||[]).map(surface=>({
        sourceMesh:meshById.get(surface.partId),faceIndices:surface.faceIndices,
        role:'furniture',id:surface.id,partId:surface.partId,label:surface.label||surface.recognizedType
      })));
    }
    window.FoliageGenerator?.applySurfaceGrowth(group, data.surfaceGrowth);
    setRuntimeValues(group, { [data.runtimeVariants?.valueKey]: data.runtimeVariants?.defaultValue });
    return group;
  }


  function createSurfaceAnchor(group, surfaceId, normalOffset = .012) {
    if (!group || !window.THREE || !surfaceId) return null;
    const surfaces = group.userData.authoredFurnitureData?.recognizedSurfaces || [];
    const surface = surfaces.find(entry => entry.id === String(surfaceId));
    const partMesh = surface && group.userData.meshById?.get?.(surface.partId);
    if (!surface || !partMesh || !Array.isArray(surface.localCentroid)
      || !Array.isArray(surface.localNormal) || !Array.isArray(surface.basisU)) return null;
    const anchors = group.userData.payloadAttachmentAnchors ||= new Map();
    const existing = anchors.get(String(surfaceId));
    if (existing?.parent !== partMesh) existing?.parent?.remove?.(existing);
    const center = new THREE.Vector3().fromArray(surface.localCentroid);
    window.FurnitureTileSpan?.mapLocalPoint?.(partMesh, center);
    const normal = new THREE.Vector3().fromArray(surface.localNormal).normalize();
    const u = new THREE.Vector3().fromArray(surface.basisU).normalize();
    window.FurnitureTileSpan?.mapLocalDirection?.(partMesh, normal, true);
    window.FurnitureTileSpan?.mapLocalDirection?.(partMesh, u);
    const z = new THREE.Vector3().crossVectors(u, normal).normalize(); // Right-handed local frame: payload Y points out of the recognized face.
    if (z.lengthSq() < .5 || normal.lengthSq() < .5) return null;
    const anchor = existing?.parent === partMesh ? existing : new THREE.Group();
    anchor.name = 'payload_attachment_' + String(surfaceId).replace(/[^a-z0-9_-]/gi,'_');
    anchor.position.copy(center).addScaledVector(normal, Math.max(0, Number(normalOffset) || 0));
    anchor.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, normal, z));
    anchor.scale.set(
      1 / Math.max(.001, Math.abs(partMesh.scale.x)),
      1 / Math.max(.001, Math.abs(partMesh.scale.y)),
      1 / Math.max(.001, Math.abs(partMesh.scale.z))); // Follow the surface position/orientation without inheriting the host part's animated compression.
    anchor.userData.payloadAttachmentSurfaceId = String(surfaceId);
    anchor.userData.surfaceNormalOffset = Math.max(0, Number(normalOffset) || 0); // Resize preserves the caller's surface clearance.
    if (anchor.parent !== partMesh) partMesh.add(anchor); // A child of the detected part, so animated mechanisms carry the inserted burden with the surface.
    anchors.set(String(surfaceId), anchor);
    return anchor;
  }

  const sharedSprites = new WeakMap(); // Canvas -> { geometry, material }; heaps repeat one item many times.
  function sharedCanvasSprite(png, canvas) {
    let shared = sharedSprites.get(canvas);
    if (!shared) sharedSprites.set(canvas, shared = {
      geometry: new THREE.PlaneGeometry(canvas.width / canvas.height, 1),
      material: png.makeMaterial(THREE, png.makeCanvasTexture(THREE, canvas, 'furniture-item'), 'furniture-item', { side: THREE.DoubleSide }),
    });
    return shared;
  }

  // Furniture Author's recognizedSurfaces + itemPlacements are the authority
  // for display positions, including Tall/Flat presets. No world-grid offsets.
  function setItemPlacements(group, data, records) {
    const previous = group.userData.authoredItemPlacements; // Disposed only on donation/rebuild, never per frame.
    if (previous) {
      group.remove(previous);
      previous.traverse(node => { if (node.userData?.hobunjiSharedSurfaceSprite) return; node.geometry?.dispose?.(); if (node.userData?.isSurfaceItemSprite) node.material?.map?.dispose?.(); node.material?.dispose?.(); }); // Shared canvas sprites keep their cached geometry/material/texture for other heaps.
    }
    const layer = new THREE.Group(); // Separate from authored parts so displays cannot alter their collision geometry.
    layer.name = 'authored_surface_items';
    group.userData.authoredItemPlacements = layer;
    group.add(layer);
    for (const record of records || []) {
      if ((!record.itemKey && !record.furnitureKey) || record.visible === false) continue;
      const surface = data.recognizedSurfaces?.find(entry => entry.id === record.surfaceId); // Same part-local face frame exported by Furniture Author.
      let partMesh = group.userData.meshById?.get?.(surface?.partId);
      if (!partMesh && surface) group.traverse(node => { if (node.userData?.authoredPartId === surface.partId) partMesh = node; });
      const png = window.HobunjiSpritePngSurface || window.HobunjiPngPlaneUnlit; // Shared appearance/CORS-safe canvas pipeline.
      if (!surface || !partMesh || (!record.furnitureKey && !png)) continue;
      group.updateWorldMatrix(true, true);
      const relative = new THREE.Matrix4().copy(group.matrixWorld).invert().multiply(partMesh.matrixWorld); // Resolve fallback-upgraded child parts into furniture-root space.
      const center = new THREE.Vector3().fromArray(surface.localCentroid);
      const u = new THREE.Vector3().fromArray(surface.basisU);
      const v = new THREE.Vector3().fromArray(surface.basisV);
      const normal = new THREE.Vector3().fromArray(surface.localNormal);
      window.FurnitureTileSpan?.mapLocalPoint?.(partMesh, center); // Surface metadata is authored at minimum span; live geometry may be longer.
      window.FurnitureTileSpan?.mapLocalDirection?.(partMesh, u);
      window.FurnitureTileSpan?.mapLocalDirection?.(partMesh, v);
      window.FurnitureTileSpan?.mapLocalDirection?.(partMesh, normal, true);
      center.applyMatrix4(relative);
      u.transformDirection(relative);v.transformDirection(relative);normal.transformDirection(relative);
      const holder = new THREE.Group(); // Keeps normal/u/v placement separate from the item plane's alpha-bottom grounding.
      holder.position.copy(center).addScaledVector(u, Number(record.position?.u) || 0).addScaledVector(v, Number(record.position?.v) || 0).addScaledVector(normal, Number(record.position?.normal) || 0);
      const scale = Math.max(.001, Number(record.scale) || .25); // Authored sprite height in furniture-local units.
      holder.userData.surfacePlacement = record; // Direct world actions target the actual attached object, not an activity radius.
      holder.scale.setScalar(scale);
      holder.rotation.set((record.rotation?.x || 0) * Math.PI / 180, (record.rotation?.y || 0) * Math.PI / 180, (record.rotation?.z || 0) * Math.PI / 180);
      if (record.furnitureKey) {
        layer.add(holder);
        addFurniturePlacement(holder, record, group.userData.surfaceAncestry || [], () => group.userData.authoredItemPlacements === layer);
        continue;
      }
      if (record.canvas) { // Ready-made art (already cut to its painted pixels): every copy of it shares one plane and texture.
        const shared = sharedCanvasSprite(png, record.canvas);
        const sprite = new THREE.Mesh(shared.geometry, shared.material);
        if (record.placementPreset === 'tall') sprite.position.y = .5;
        Object.assign(sprite.userData, { isSurfaceItemSprite: true, hobunjiSharedSurfaceSprite: true, itemKey: record.itemKey, itemName: record.itemName }); // Geometry/material/texture are the sharedCanvasSprite cache's; instance teardown must not dispose them.
        holder.add(sprite); layer.add(holder);
        continue;
      }
      const canvas = document.createElement('canvas'); // Icon placeholder remains readable until an authored imageUrl is supplied.
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.font = '190px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(record.icon || '🏺', 128, 128);
      const material = png.makeMaterial(THREE, png.makeCanvasTexture(THREE, canvas, 'furniture-item'), 'furniture-item', { side: THREE.DoubleSide });
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material); // Same independent PNG plane as the editor preview.
      plane.userData.isSurfaceItemSprite = true;
      plane.userData.itemKey = record.itemKey;
      plane.userData.itemName = record.itemName;
      holder.add(plane); layer.add(holder);
      function groundImage(image) {
        canvas.width = image.naturalWidth || image.width;
        canvas.height = image.naturalHeight || image.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        updatePlane();
      }
      function updatePlane() {
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data; // Tall placement rests its lowest opaque pixel on the surface.
        let bottom = canvas.height - 1;
        outer: for (; bottom >= 0; bottom--) for (let x = 0; x < canvas.width; x++) if (pixels[(bottom * canvas.width + x) * 4 + 3] >= 8) break outer;
        plane.geometry.dispose(); plane.geometry = new THREE.PlaneGeometry(canvas.width / canvas.height, 1);
        if (record.placementPreset === 'tall') plane.position.y = (Math.max(0, bottom) + 1) / canvas.height - .5;
        material.map?.dispose?.(); material.map = png.makeCanvasTexture(THREE, canvas, 'furniture-item'); material.needsUpdate = true;
      }
      updatePlane();
      if (record.imageUrl) {
        const image = new Image(); // CORS precedes src because alpha scanning and WebGL both need an origin-clean canvas.
        image.crossOrigin = 'anonymous';
        image.onload = () => { if (group.userData.authoredItemPlacements !== layer) return; try { groundImage(image); } catch (error) { console.warn('[furniture-item] image unavailable', record.itemKey, error); } };
        image.src = record.imageUrl;
      }
      if (record.cameraRelativeDeadzone) {
        const cameraPosition = new THREE.Vector3(); // Reused during the existing render pass; no frame callback or per-frame allocation.
        let yaw = null; // Last snapped camera yaw, using the editor's default deadzone.
        plane.onBeforeRender = (_renderer, _scene, camera) => {
          camera.getWorldPosition(cameraPosition); group.worldToLocal(cameraPosition); cameraPosition.sub(holder.position);
          const desired = Math.atan2(cameraPosition.x, cameraPosition.z) + (record.rotation?.y || 0) * Math.PI / 180;
          const delta = yaw == null ? Infinity : Math.abs(Math.atan2(Math.sin(desired - yaw), Math.cos(desired - yaw)));
          if (delta > (Number(data.globalCharacterDeadzoneDeg) || 15) * Math.PI / 180) { yaw = desired; holder.rotation.y = yaw; holder.updateMatrixWorld(true); }
        };
      }
    }
    return layer;
  }

  function setTileSpan(group, totalTiles) {
    const data = group?.userData?.authoredFurnitureData;
    const spec = window.FurnitureTileSpan?.normalize(data?.tileSpan);
    if (spec?.enabled && spec.axis === 'y') {
      const height=Math.max(.1,Math.min(128,Number.isFinite(Number(totalTiles)) ? Number(totalTiles) : spec.targetHeight)); // Height in local world units, not a tile count.
      if(group.userData.activeHeightSpan===height && !(group.userData.tileSpanDiagnostics?.errors?.length))
        return {enabled:true,targetHeight:height,delta:height-spec.baseHeight,errors:[]};
      totalTiles=height; // Forward the owning ceiling height into the shared surface-rooted solver.
    }
    if (spec?.enabled && spec.axis !== 'y' && group?.userData?.activeTileSpanTiles != null) {
      const target = Math.max(spec.baseTiles, Math.min(512, Math.floor(Number.isFinite(Number(totalTiles)) ? Number(totalTiles) : spec.totalTiles)));
      if (group.userData.activeTileSpanTiles === target && !(group.userData.tileSpanDiagnostics?.errors?.length))
        return { enabled: true, totalTiles: target, delta: (target - spec.baseTiles) * spec.tileSize, errors: [] }; // Avoid rebuilding surface items on an unchanged placement size.
    }
    const result = window.FurnitureTileSpan?.apply(group, data, totalTiles) || { enabled: false };
    if (group?.userData?.authoredItemPlacements && Array.isArray(data?.itemPlacements))
      setItemPlacements(group, data, data.itemPlacements); // Move displayed objects to their newly stretched surface positions.
    for (const [surfaceId, anchor] of group?.userData?.payloadAttachmentAnchors || [])
      createSurfaceAnchor(group, surfaceId, anchor.userData?.surfaceNormalOffset ?? .012); // Existing children keep following their relocated anchors.
    window.FurnitureTableSystem?.refreshPlayerGeometry?.(group); // Spanning parts may move beyond their previous envelope.
    return result;
  }

  function addFurniturePlacement(holder, record, ancestors = [], isCurrent = () => true) {
    const key = String(record.furnitureKey || ''); // Same authored furniture key used by ordinary placed furniture and editor exports.
    if (!key || ancestors.includes(key) || ancestors.length >= 8) return Promise.resolve(null);
    return load(key).then(data => {
      if (!data || !isCurrent()) return null;
      let child;
      const previousAncestors = surfaceBuildAncestors;
      surfaceBuildAncestors = ancestors; // load(key) has completed, so canonical construction is synchronous even through legacy VFX wrappers.
      try {
        child = window.FurnitureVesselRuntime?.installed
          ? window.ProceduralFurniture.buildFurnitureGroup(key, record.color ?? 0x8b6540)
          : buildGroup(data, record.color ?? 0x8b6540);
      } finally { surfaceBuildAncestors = previousAncestors; }
      child.userData.surfaceFurnitureKey = key;
      if (record.tileSpanTiles != null) setTileSpan(child, record.tileSpanTiles); // Saved placement chooses how many middle tiles to add.
      if (record.liquidColor) child.traverse(node => { if (node.userData?.authoredPart?.kind === 'liquidSurface') node.material?.color?.set?.(record.liquidColor); });
      holder.add(child);
      window.FurnitureTableSystem?.refreshServices?.();
      return child;
    }).catch(error => { window.__farmLog?.(`[furniture surface] ${key}: ${error.message}`, 'warn'); return null; });
  }

  const _clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0));

  function _vesselPointMapper(part) {
    const t = part.transform || {};
    const sx = Math.max(.001, Number(t.sx) || .001), sy = Math.max(.001, Number(t.sy) || .001), sz = Math.max(.001, Number(t.sz) || .001);
    const axis = part.taperAxis || 'y';
    return (x, y, z) => axis === 'x' ? new THREE.Vector3(y * sx, x * sy, z * sz) : axis === 'z' ? new THREE.Vector3(x * sx, z * sy, y * sz) : new THREE.Vector3(x * sx, y * sy, z * sz);
  }

  function _cupProfileAtLevel(cup, level) {
    const basin = Math.max(.03, Math.min(.8, Number(cup?.basinDepth ?? .18)));
    const fill = _clamp01(level), fullT = basin + (1 - basin) * fill;
    const outerX = THREE.MathUtils.lerp(Math.max(.01, cup.bottomScaleX ?? 1), Math.max(.01, cup.topScaleX ?? 1), fullT);
    const outerZ = THREE.MathUtils.lerp(Math.max(.01, cup.bottomScaleZ ?? 1), Math.max(.01, cup.topScaleZ ?? 1), fullT);
    const inner = Math.max(.05, Math.min(.95, Number(cup.innerScale) || .78));
    return { fill, fullT, y: -.5 + fullT, centerX: (cup.topSkewX || 0) * fullT, centerZ: (cup.topSkewZ || 0) * fullT, radiusX: .5 * outerX * inner, radiusZ: .5 * outerZ * inner };
  }

  // Runtime port of the furniture editor's linked liquid disc. Keeping the
  // vertices in the cup's local frame lets the surface inherit the exact same
  // stomp matrix as its container instead of approximating level with Y scale.
  function _liquidSurfaceGeometry(part, partById, level) {
    const cup = partById?.get(part.liquidContainerId);
    if (!cup || cup.kind !== 'cup') return null;
    const segments = Math.max(3, Math.min(64, Math.round(cup.segments || 20)));
    const profile = _cupProfileAtLevel(cup, level), at = _vesselPointMapper(cup);
    const center = at(profile.centerX, profile.y, profile.centerZ), positions = [], uvs = [];
    for (let i = 0; i < segments; i++) {
      const a = i / segments * Math.PI * 2, b = (i + 1) / segments * Math.PI * 2;
      const p1 = at(profile.centerX + Math.cos(a) * profile.radiusX, profile.y, profile.centerZ + Math.sin(a) * profile.radiusZ);
      const p2 = at(profile.centerX + Math.cos(b) * profile.radiusX, profile.y, profile.centerZ + Math.sin(b) * profile.radiusZ);
      positions.push(center.x, center.y, center.z, p2.x, p2.y, p2.z, p1.x, p1.y, p1.z);
      uvs.push(.5, .5, .5 + Math.cos(b) * .5, .5 + Math.sin(b) * .5, .5 + Math.cos(a) * .5, .5 + Math.sin(a) * .5);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    return geometry;
  }

  function _setLiquidMaterial(mesh, part, state) {
    const opacity = state.opacity == null ? Number(part.surfaceOpacity ?? .78) : _clamp01(state.opacity);
    const substanceColor = state.substanceColor || part.substanceColor || part.color || '#4aa9dd';
    const fillOpacity = state.fillOpacity == null ? Number(part.substanceFillOpacity) || 0 : _clamp01(state.fillOpacity);
    for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean)) {
      if (material.map) material.color.copy(new THREE.Color('#ffffff').lerp(new THREE.Color(substanceColor), fillOpacity));
      else material.color.set(state.color || part.color || '#4aa9dd');
      material.opacity = opacity;
      material.transparent = opacity < .999 || !!material.map;
      material.depthWrite = opacity >= .999;
      material.side = THREE.DoubleSide;
      material.needsUpdate = true;
    }
  }

  // ── Processing warp playback (particleEmitters/processingWarps) ────────
  // Faithful port of the authoring tool's own applyProcessingWarps/
  // stompWarpMotion (docs/tools/furniture-avatar-author/index.html), so a
  // station's in-game animation matches what the tool previews. Kept here
  // rather than duplicated per-caller since both the ordinary player-click
  // processing burst and the livestock stomp animation drive the same warp
  // data.
  const _DEG = Math.PI / 180;

  function stompWarpMotion(warp, nowSeconds) {
    if (!warp || warp.enabled === false || warp.style !== 'stomp') return { impact: 0, rock: 0 };
    const downSpeed = Math.max(0.05, Number(warp.downSpeed) || 10);
    const upSpeed = Math.max(0.05, Number(warp.upSpeed) || 2.85);
    const downDuration = 1 / downSpeed, upDuration = 1 / upSpeed, cycleDuration = downDuration + upDuration;
    const phaseSeconds = ((Number(warp.phaseDeg) || 0) / 360) * cycleDuration;
    const absoluteTime = nowSeconds + phaseSeconds;
    const cycleTime = ((absoluteTime % cycleDuration) + cycleDuration) % cycleDuration;
    const stompIndex = Math.floor(absoluteTime / cycleDuration);
    const sharpness = Math.max(0, Math.min(1, Number(warp.impact ?? 0.82)));
    let impact;
    if (cycleTime < downDuration) {
      const p = cycleTime / Math.max(0.0001, downDuration);
      impact = Math.pow(p, 2.2 + sharpness * 5.8);
    } else {
      const p = (cycleTime - downDuration) / Math.max(0.0001, upDuration);
      impact = Math.pow(Math.max(0, 1 - p), 0.85 + sharpness * 0.55);
    }
    const side = stompIndex % 2 === 0 ? 1 : -1;
    const rock = (Number(warp.rockDeg) || 0) * _DEG * side * Math.pow(impact, 0.72);
    return { impact, rock };
  }

  // Volume-weighted centroid of the warped furniture pieces themselves.
  // IMPORTANT: do not use Box3.setFromObject(mesh) here. Runtime emitter
  // Points are parented to furniture meshes so they follow warps, and unused
  // particle vertices are parked at y=-9999. setFromObject recursively
  // includes those descendants, which can push the warp pivot thousands of
  // units away and make the entire vat sweep across the screen. The editor's
  // centroid is based on the authored pieces, so transform each target mesh's
  // own geometry bounding box into world space and deliberately ignore VFX.
  function _warpCentroid(meshes, group) {
    let total = 0;
    const sum = new THREE.Vector3();
    const box = new THREE.Box3(), size = new THREE.Vector3(), center = new THREE.Vector3();
    for (const mesh of meshes) {
      const geometry = mesh.geometry;
      if (!geometry) continue;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!geometry.boundingBox) continue;
      box.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      box.getSize(size);
      box.getCenter(center);
      if (group) group.worldToLocal(center);
      const weight = Math.max(1e-6, size.x * size.y * size.z);
      sum.addScaledVector(center, weight);
      total += weight;
    }
    return total ? sum.multiplyScalar(1 / total) : new THREE.Vector3();
  }

  const _warpMat = new THREE.Matrix4(), _rotMat = new THREE.Matrix4(), _scaleMat = new THREE.Matrix4();
  const _t1 = new THREE.Matrix4(), _t2 = new THREE.Matrix4();
  const _pos = new THREE.Vector3(), _quat = new THREE.Quaternion(), _scl = new THREE.Vector3();

  // Applies one processingWarp record to its target parts within `group`
  // (built by buildGroup) at time `nowSeconds`. No-op if the warp is
  // disabled or none of its partIds resolve to meshes in this group.
  function applyWarp(group, warp, nowSeconds) {
    if (!warp || warp.enabled === false || !Array.isArray(warp.partIds) || !warp.partIds.length) return;
    const meshById = group.userData.meshById;
    if (!meshById) return;
    const targetMeshes = warp.partIds.map((id) => meshById.get(id)).filter(Boolean);
    if (!targetMeshes.length) return;
    const linkedLiquids = [];
    for (const [id, part] of group.userData.partById || []) {
      if (part.kind === 'liquidSurface' && warp.partIds.includes(part.liquidContainerId)) {
        const liquidMesh = meshById.get(id);
        if (liquidMesh) linkedLiquids.push(liquidMesh);
      }
    }
    const meshes = [...targetMeshes, ...linkedLiquids];
    // The editor performs this reset for every affected part before deriving
    // the centroid and warp matrix. Do the same here so live playback uses
    // the authored frame as its input instead of feeding the previous warped
    // frame back into the next one.
    resetWarp(group, warp);
    group.updateMatrixWorld(true);
    const center = _warpCentroid(targetMeshes, group);
    const phase = (warp.phaseDeg || 0) * _DEG;
    const t = nowSeconds * (warp.speed || 0) + phase;
    const pulse = Math.sin(t), secondary = Math.sin(t * 1.73 + 0.8);
    const strength = warp.strength || 0;
    const style = warp.style === 'wobble' || warp.style === 'stomp' ? warp.style : 'breathing';
    let scale, rotation, drop = 0;
    if (style === 'stomp') {
      const motion = stompWarpMotion(warp, nowSeconds);
      const impact = motion.impact;
      scale = new THREE.Vector3(1 + strength * 0.34 * impact, 1 - strength * (warp.depth ?? 0.82) * impact, 1 + strength * 0.34 * impact);
      rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, motion.rock, 'XYZ'));
      drop = strength * 0.34 * impact;
    } else if (style === 'breathing') {
      const radial = 1 + strength * pulse, vertical = 1 - strength * (warp.depth ?? 0.7) * 0.38 * pulse;
      const drift = Math.sin(t * 0.5) * ((warp.swayDeg || 0) * _DEG * 0.18), roll = Math.sin(t * 0.4 + 0.7) * ((warp.twistDeg || 0) * _DEG * 0.1);
      scale = new THREE.Vector3(radial, vertical, radial);
      rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(drift * 0.6, roll, drift, 'XYZ'));
    } else {
      scale = new THREE.Vector3(1 - strength * 0.58 * pulse, 1 + strength * pulse, 1 - strength * (warp.depth ?? 0.45) * 0.58 * pulse);
      rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(secondary * (warp.twistDeg || 0) * _DEG, pulse * (warp.twistDeg || 0) * _DEG * 0.35, Math.sin(t * 0.77) * (warp.swayDeg || 0) * _DEG, 'XYZ'));
    }
    _rotMat.makeRotationFromQuaternion(rotation);
    _scaleMat.makeScale(scale.x, scale.y, scale.z);
    _t1.makeTranslation(center.x, center.y - drop, center.z);
    _t2.makeTranslation(-center.x, -center.y, -center.z);
    _warpMat.copy(_t1).multiply(_rotMat).multiply(_scaleMat).multiply(_t2);
    for (const mesh of meshes) {
      const authored = mesh.userData.authoredMatrix;
      if (!authored) continue;
      _warpMat.clone().multiply(authored).decompose(_pos, _quat, _scl);
      mesh.position.copy(_pos);
      mesh.quaternion.copy(_quat);
      mesh.scale.copy(_scl);
    }
  }

  // Restores every mesh a warp targets back to its authored rest pose —
  // call once when a station stops actively processing/aging.
  function resetWarp(group, warp) {
    if (!warp || !Array.isArray(warp.partIds)) return;
    const meshById = group.userData.meshById;
    if (!meshById) return;
    const ids = [...warp.partIds];
    for (const [id, part] of group.userData.partById || []) if (part.kind === 'liquidSurface' && warp.partIds.includes(part.liquidContainerId)) ids.push(id);
    for (const id of ids) {
      const mesh = meshById.get(id);
      if (!mesh || !mesh.userData.authoredMatrix) continue;
      mesh.userData.authoredMatrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
    }
  }

  let stationaryGlowTexture = null; // One shared GPU mask serves every furniture glow.
  function stationaryGlowMap() {
    if (stationaryGlowTexture) return stationaryGlowTexture;
    const canvas = document.createElement('canvas'); // Generated once, never during frame updates.
    canvas.width = canvas.height = 64;
    const context = canvas.getContext('2d'); // A smooth white alpha falloff tinted by each emitter.
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(.23, 'rgba(255,255,255,.92)');
    gradient.addColorStop(.55, 'rgba(255,255,255,.43)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
    stationaryGlowTexture = new THREE.CanvasTexture(canvas);
    return stationaryGlowTexture;
  }

  function createStationaryGlow(group, emitter) {
    const parent = group.userData?.meshById?.get?.(emitter.attachedPartId) || group; // Attached glow follows its authored part.
    const anchor = new THREE.Group(); // Emitter-local origin never spawns moving particles.
    anchor.position.set(Number(emitter.position?.x) || 0, Number(emitter.position?.y) || 0, Number(emitter.position?.z) || 0);
    anchor.name = 'authored_furniture_glow_' + (emitter.id || 'unnamed');
    anchor.userData.authoredEmitterId = emitter.id || null;
    const options = { map: stationaryGlowMap(), transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending };
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ ...options, color: emitter.colorB || '#4a9fff', opacity: .55 })); // Soft outer radial falloff.
    const core = new THREE.Sprite(new THREE.SpriteMaterial({ ...options, color: emitter.colorA || '#ffffff', opacity: .96 })); // Bright inner sphere.
    halo.raycast = () => {}; core.raycast = () => {}; // Decorations never capture object or gameplay picks.
    anchor.add(halo, core);parent.add(anchor);
    function update(_dt, active = true, override = null) {
      const live = override || emitter; // Optional timeline values reuse the same materials and sprites.
      const diameter = Math.max(.01, Number(live.size ?? emitter.size) || .65);
      anchor.visible = !!active && live.enabled !== false;
      halo.scale.set(diameter, diameter, 1);
      core.scale.set(diameter * .37, diameter * .37, 1);
      halo.material.color.set(live.colorB || emitter.colorB || '#4a9fff');
      core.material.color.set(live.colorA || emitter.colorA || '#ffffff');
    }
    update(0, true);
    function dispose() {
      anchor.parent?.remove(anchor);
      halo.material.dispose();core.material.dispose();
    }
    return { points: halo, update, dispose };
  }

  // Flame particles are soft round puffs, not the square a bare point draws.
  // Size and motion stay exactly as authored; only the edge fades.
  const SOFT_FLAME_CORE = 0.2; // Core radius, in particle widths, drawn at full strength.
  function softenFlame(material, useNode) {
    if (useNode) {
      const { materialOpacity, positionGeometry, smoothstep, float } = THREE.TSL;
      if (!materialOpacity || !positionGeometry || !smoothstep) return; // A renderer stand-in without the shader vocabulary keeps plain points.
      // The sprite quad's own corners span -0.5..0.5, so no extra vertex attribute is needed.
      material.opacityNode = materialOpacity.mul(float(1).sub(smoothstep(float(SOFT_FLAME_CORE), float(.5), positionGeometry.xy.length())));
      return;
    }
    const patch = material.onBeforeCompile, key = material.customProgramCacheKey?.() || '';
    material.onBeforeCompile = (shader, renderer) => {
      patch?.call(material, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>',
        `diffuseColor.a *= 1.0 - smoothstep(${SOFT_FLAME_CORE}, 0.5, length(gl_PointCoord - 0.5));\n#include <alphatest_fragment>`);
    };
    material.customProgramCacheKey = () => 'softFlame|' + key;
  }

  // The same authored emitter as createEmitterVisual, moved entirely on the GPU
  // for fires too large to simulate per particle: each particle's path is a
  // function of one clock, so a frame costs one uniform write. `origins` are
  // local points; every one carries `perOrigin` particles in a single draw call.
  const gpuFireMaterials = new Map(); // emitter settings -> { material, clock }: one build for every field alike.
  function gpuFireMaterial(emitter, useInstanced) {
    const life = Math.max(.05, emitter.lifetime || .6), gravity = emitter.gravity || 0;
    const colorA = new THREE.Color(emitter.colorA || '#ffffff'), colorB = new THREE.Color(emitter.colorB || '#ffffff');
    const settings = { size: Math.max(.01, emitter.size || .05), transparent: true, opacity: .85, depthWrite: false, sizeAttenuation: true };
    const key = [useInstanced, life, gravity, settings.size, colorA.getHexString(), colorB.getHexString()].join('|');
    let shared = gpuFireMaterials.get(key);
    if (shared) return shared;
    let material, clock;
    if (useInstanced) {
      const { attribute, uniform, varying, vec3, float, mix, fract } = THREE.TSL;
      clock = uniform(0);
      const age = fract(clock.div(float(life)).add(attribute('firePhase', 'float'))).mul(float(life));
      material = new THREE.PointsNodeMaterial({ ...settings, alphaToCoverage: false,
        positionNode: attribute('fireOrigin', 'vec3').add(attribute('fireVelocity', 'vec3').mul(age))
          .sub(vec3(float(0), age.mul(age).mul(float(gravity * .5)), float(0))),
        colorNode: varying(mix(vec3(colorA.r, colorA.g, colorA.b), vec3(colorB.r, colorB.g, colorB.b), age.div(float(life)))) });
    } else {
      clock = { value: 0 };
      material = new THREE.PointsMaterial({ ...settings, vertexColors: true });
      const glsl = v => Number(v).toFixed(6);
      material.onBeforeCompile = shader => {
        shader.uniforms.fireClock = clock;
        shader.vertexShader = 'uniform float fireClock;\nattribute vec3 fireVelocity;\nattribute float firePhase;\n' + shader.vertexShader
          .replace('#include <begin_vertex>', `#include <begin_vertex>
          float fireAge = fract(fireClock / ${glsl(life)} + firePhase) * ${glsl(life)};
          transformed += fireVelocity * fireAge;
          transformed.y -= ${glsl(gravity * .5)} * fireAge * fireAge;
          vColor.rgb = mix(vec3(${[colorA.r, colorA.g, colorA.b].map(glsl)}), vec3(${[colorB.r, colorB.g, colorB.b].map(glsl)}), fireAge / ${glsl(life)});`);
      };
      material.customProgramCacheKey = () => 'gpuFire|' + key;
    }
    softenFlame(material, useInstanced); // Every field is fire.
    shared = { material, clock, life };
    gpuFireMaterials.set(key, shared);
    return shared;
  }

  function createGpuEmitterField(parent, emitter, origins, perOrigin) {
    const useInstanced = !!(window.HobunjiRenderer?.nodeMaterials && THREE.PointsNodeMaterial && THREE.TSL?.attribute);
    const count = origins.length * perOrigin;
    const origin = new Float32Array(count * 3), velocity = new Float32Array(count * 3), phase = new Float32Array(count);
    const radius = emitter.radius || 0, speed = emitter.speed || .5, spread = emitter.spread || .05;
    for (let i = 0; i < count; i++) {
      const at = origins[Math.floor(i / perOrigin)], jr = Math.random() * radius, ja = Math.random() * Math.PI * 2;
      origin.set([at.x + Math.cos(ja) * jr, at.y, at.z + Math.sin(ja) * jr], i * 3);
      velocity.set([(Math.random() - .5) * spread, speed + (Math.random() - .5) * spread, (Math.random() - .5) * spread], i * 3);
      phase[i] = (i % perOrigin + Math.random()) / perOrigin; // Evenly fed, so no origin ever gutters.
    }
    const shared = gpuFireMaterial(emitter, useInstanced);
    const Attribute = useInstanced ? THREE.InstancedBufferAttribute : THREE.BufferAttribute;
    let points, geo;
    if (useInstanced) {
      points = new THREE.Sprite(shared.material);
      geo = points.geometry.clone();
      geo.setAttribute('fireOrigin', new Attribute(origin, 3));
      points.geometry = geo;
      points.count = count;
    } else {
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new Attribute(origin, 3));
      geo.setAttribute('color', new Attribute(new Float32Array(count * 3).fill(1), 3));
      points = new THREE.Points(geo, shared.material);
    }
    geo.setAttribute('fireVelocity', new Attribute(velocity, 3));
    geo.setAttribute('firePhase', new Attribute(phase, 1));
    points.name = 'authored_furniture_emitter_' + (emitter.id || 'gpu_fire');
    points.userData.hobunjiEmitterBackend = useInstanced ? 'instanced-sprite' : 'points';
    points.userData.authoredEmitterId = emitter.id || null;
    points.frustumCulled = false; // The particles leave the shared sprite quad's bounds.
    parent.add(points);
    return {
      points, count,
      // Wrapped on a whole number of lifetimes, so the clock never loses precision.
      tick(seconds) { shared.clock.value = seconds % (shared.life * 1000); },
      dispose() { parent.remove(points); geo.dispose(); }, // The material is shared and kept.
    };
  }

  // ── Particle emitter playback ───────────────────────────────────────
  // Lightweight sprite-burst version of the authoring tool's emitter
  // preview — a single THREE.Points draw call per emitter, parented to its
  // attachedPartId mesh so it automatically follows that part's warp
  // animation (e.g. the squeezer nozzle's pour tracks the stomp bounce).
  // Simplified from the tool's own particle system (no per-type shaping
  // beyond a rotated emission cone) — enough for "something is happening
  // here" station feedback, not a full VFX authoring surface.
  function createEmitterVisual(group, emitter, maxParticles) {
    if (emitter?.type === 'glowingSphere') return createStationaryGlow(group, emitter);
    const meshById = group.userData.meshById;
    const parent = (emitter.attachedPartId && meshById && meshById.get(emitter.attachedPartId)) || group;
    const cap = maxParticles || 40;
    const useInstanced = !!(window.HobunjiRenderer?.nodeMaterials && THREE.PointsNodeMaterial && THREE.TSL?.instancedBufferAttribute);
    const Attribute = useInstanced ? THREE.InstancedBufferAttribute : THREE.BufferAttribute; // Both backends consume the same particle positions and colors.
    const posAttr = new Attribute(new Float32Array(cap * 3), 3);
    const colorAttr = new Attribute(new Float32Array(cap * 3), 3);
    const flame = emitter.type === 'fire'; // Smoke, drips and sparks keep their plain points.
    const settings = { size: Math.max(0.01, emitter.size || 0.05), transparent: true, opacity: 0.85, depthWrite: false, sizeAttenuation: true };
    let mat, points, geo; // One drawable per emitter on either backend.
    if (useInstanced) {
      // Native WebGPU point primitives are one pixel. Three's instanced sprite
      // path preserves PointsMaterial's perspective-size formula and one draw.
      const { instancedBufferAttribute } = THREE.TSL;
      mat = new THREE.PointsNodeMaterial({ ...settings, alphaToCoverage: false,
        positionNode: instancedBufferAttribute(posAttr), colorNode: instancedBufferAttribute(colorAttr) });
      points = new THREE.Sprite(mat);
      geo = points.geometry.clone(); // Own the instance attributes; never dispose Three's shared sprite quad.
      geo.setAttribute('emitterPosition', posAttr);
      geo.setAttribute('emitterColor', colorAttr);
      points.geometry = geo;
      points.count = 0;
    } else {
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', posAttr);
      geo.setAttribute('color', colorAttr);
      mat = new THREE.PointsMaterial({ ...settings, vertexColors: true });
      points = new THREE.Points(geo, mat);
    }
    if (flame) softenFlame(mat, useInstanced);
    points.name = `authored_furniture_emitter_${emitter.name || emitter.id || 'unnamed'}`;
    points.userData.hobunjiEmitterBackend = useInstanced ? 'instanced-sprite' : 'points'; // Mobile probe can distinguish the backend.
    points.userData.authoredEmitterId = emitter.id || null; // Used by Pixel Probe/runtime diagnostics to distinguish VFX from furniture geometry.
    points.position.set((emitter.position && emitter.position.x) || 0, (emitter.position && emitter.position.y) || 0, (emitter.position && emitter.position.z) || 0);
    points.frustumCulled = false;
    points.visible = false;
    parent.add(points);

    const emitQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      ((emitter.rotation && emitter.rotation.x) || 0) * _DEG,
      ((emitter.rotation && emitter.rotation.y) || 0) * _DEG,
      ((emitter.rotation && emitter.rotation.z) || 0) * _DEG, 'XYZ'));
    const baseDir = new THREE.Vector3(0, 1, 0).applyQuaternion(emitQuat);
    const colorA = new THREE.Color(emitter.colorA || '#ffffff');
    const colorB = new THREE.Color(emitter.colorB || '#ffffff');
    const particles = [];
    const emissionOrigins = Array.isArray(emitter.emissionOrigins) && emitter.emissionOrigins.length
      ? emitter.emissionOrigins.filter(origin => Number.isFinite(origin?.x) && Number.isFinite(origin?.y) && Number.isFinite(origin?.z))
      : null; // Optional multiple wick origins share ONE canonical authored Points emitter/draw call.
    let nextEmissionOrigin = 0; // Round-robin spawn distribution prevents the first few candles monopolizing a frame.
    let spawnAccum = 0;

    function update(dt, active, override) {
      const live = override ? { ...emitter, ...override } : emitter; // Most ambient campfire emitters have no per-frame override; avoid allocating a copy every tick.
      const rate = active && live.enabled !== false ? (live.rate || 0) : 0;
      mat.size = Math.max(.01, live.size || .05);
      colorA.set(live.colorA || '#ffffff'); colorB.set(live.colorB || '#ffffff');
      if (rate > 0 && particles.length < cap) {
        spawnAccum += dt * rate;
        while (spawnAccum >= 1 && particles.length < cap) {
          spawnAccum -= 1;
          const spread = live.spread || 0.05, radius = live.radius || 0, speed = live.speed || 0.5;
          const jr = Math.random() * radius, ja = Math.random() * Math.PI * 2;
          const origin = emissionOrigins?.length ? emissionOrigins[nextEmissionOrigin++ % emissionOrigins.length] : null; // Selected once per spawned particle; single-origin effects behave exactly as before.
          particles.push({
            age: 0, life: Math.max(0.05, live.lifetime || 0.6),
            x: (origin?.x || 0) + Math.cos(ja) * jr, y: origin?.y || 0, z: (origin?.z || 0) + Math.sin(ja) * jr,
            vx: baseDir.x * speed + (Math.random() - 0.5) * spread,
            vy: baseDir.y * speed + (Math.random() - 0.5) * spread,
            vz: baseDir.z * speed + (Math.random() - 0.5) * spread,
          });
        }
      } else {
        spawnAccum = 0;
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.age += dt;
        if (p.age >= p.life) { particles.splice(i, 1); continue; }
        p.vy -= (live.gravity || 0) * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      }
      const drawCount = particles.length; // The node renderer draws only live instances; classic Points retains its original buffer contract.
      if (useInstanced) points.count = drawCount;
      for (let i = 0; i < (useInstanced ? drawCount : cap); i++) {
        if (i < particles.length) {
          const p = particles[i];
          posAttr.setXYZ(i, p.x, p.y, p.z);
          const fade = p.age / p.life; // Reuse the authored campfire gradient without allocating a THREE.Color per particle per frame.
          colorAttr.setXYZ(i,
            colorA.r + (colorB.r - colorA.r) * fade,
            colorA.g + (colorB.g - colorA.g) * fade,
            colorA.b + (colorB.b - colorA.b) * fade);
        } else {
          posAttr.setXYZ(i, 0, -9999, 0);
        }
      }
      posAttr.needsUpdate = true;
      colorAttr.needsUpdate = true;
      points.visible = particles.length > 0;
    }
    function dispose() {
      parent.remove(points);
      geo.dispose();
      mat.dispose();
    }
    return { points, update, dispose };
  }

  function _colorLerp(a, b, t) {
    return '#' + new THREE.Color(a || '#ffffff').lerp(new THREE.Color(b || a || '#ffffff'), _clamp01(t)).getHexString();
  }

  function _interpolateTimelineValue(a, b, t) {
    const out = {};
    for (const key of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
      const av = a?.[key], bv = b?.[key];
      if (typeof av === 'number' && typeof bv === 'number') out[key] = av + (bv - av) * t;
      else if (typeof av === 'string' && typeof bv === 'string' && /^#[0-9a-f]{6}$/i.test(av) && /^#[0-9a-f]{6}$/i.test(bv)) out[key] = _colorLerp(av, bv, t);
      else out[key] = t < .5 ? (av ?? bv) : (bv ?? av);
    }
    return out;
  }

  function sampleTimelineTrack(track, progress) {
    const frames = (track?.keyframes || []).slice().sort((a, b) => a.time - b.time);
    if (!frames.length) return {};
    if (progress <= frames[0].time) return Object.assign({}, frames[0].value);
    if (progress >= frames[frames.length - 1].time) return Object.assign({}, frames[frames.length - 1].value);
    for (let i = 0; i < frames.length - 1; i++) {
      const a = frames[i], b = frames[i + 1];
      if (progress < a.time || progress > b.time) continue;
      return _interpolateTimelineValue(a.value, b.value, (progress - a.time) / Math.max(.000001, b.time - a.time));
    }
    return Object.assign({}, frames[frames.length - 1].value);
  }

  function primaryProcessTimeline(data) {
    return (data?.processTimelines || []).find(timeline => timeline.enabled !== false) || null;
  }

  // Applies the editor-authored emitter/warp/liquid keyframes at one normalized
  // process position. The returned maps feed the existing lightweight runtime
  // emitters and warps without making game.js understand timeline internals.
  function applyProcessTimeline(group, data, timeline, progress) {
    const p = _clamp01(progress), substance = timeline?.substanceColor || '#7b1f3d';
    const emitterOverrides = new Map(), warpOverrides = new Map(), liquidStates = group.userData.timelineLiquidStates || new Map();
    for (const track of timeline?.emitterTracks || []) {
      const value = sampleTimelineTrack(track, p);
      if (track.useSubstanceColor) { value.colorA = substance; value.colorB = _colorLerp('#000000', substance, .62); }
      emitterOverrides.set(track.emitterId, value);
    }
    for (const track of timeline?.warpTracks || []) warpOverrides.set(track.warpId, sampleTimelineTrack(track, p));
    for (const track of timeline?.liquidTracks || []) {
      const part = group.userData.partById?.get(track.partId), mesh = group.userData.meshById?.get(track.partId);
      if (!part || !mesh || part.rockShape?.enabled) continue; // A converted stone keeps its rocky geometry/finish while the existing rigid and processing animations still move its owner.
      const value = sampleTimelineTrack(track, p);
      if (track.useSubstanceColor) value.substanceColor = substance;
      if (track.colorFromSubstance) value.color = substance;
      liquidStates.set(track.partId, value);
      const levelSignature = _clamp01(value.level).toFixed(3);
      if (mesh.userData.timelineLiquidLevel !== levelSignature) {
        const geometry = _liquidSurfaceGeometry(part, group.userData.partById, value.level);
        if (geometry) { mesh.geometry?.dispose?.(); mesh.geometry = geometry; }
        mesh.userData.timelineLiquidLevel = levelSignature;
      }
      _setLiquidMaterial(mesh, part, value);
    }
    group.userData.timelineLiquidStates = liquidStates;
    return { emitterOverrides, warpOverrides };
  }

  // Resolves the authored livestock point after liquid-level and stomp-warp
  // changes, in world space, so the assigned animal can align its shoulderGrip
  // exactly as the furniture editor preview does.
  function stompAttachWorldMatrix(group, data, record, nowSeconds) {
    if (!record || record.enabled === false) return null;
    const parent = group.userData.meshById?.get(record.parentPartId), part = group.userData.partById?.get(record.parentPartId);
    if (!parent || !part) return null;
    group.updateMatrixWorld(true);
    const position = new THREE.Vector3(record.position?.x || 0, record.position?.y || 0, record.position?.z || 0);
    if (part.kind === 'liquidSurface') {
      const cup = group.userData.partById?.get(part.liquidContainerId);
      if (cup) {
        const state = group.userData.timelineLiquidStates?.get(part.id) || { level: part.liquidLevel };
        const profile = _cupProfileAtLevel(cup, state.level);
        position.add(_vesselPointMapper(cup)(profile.centerX, profile.y, profile.centerZ));
      }
    }
    const rotation = record.rotation || {};
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler((rotation.x || 0) * _DEG, (rotation.y || 0) * _DEG, (rotation.z || 0) * _DEG, 'XYZ'));
    const local = new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1));
    const world = parent.matrixWorld.clone().multiply(local);
    const warp = (data?.processingWarps || []).find(item => item.id === record.warpId);
    const lift = (record.bounceHeight || 0) * (1 - stompWarpMotion(warp, nowSeconds).impact);
    return world.multiply(new THREE.Matrix4().makeTranslation(0, lift, 0));
  }

  // index defaults to 0 (single-seat pieces like chairs/stools); bench-like
  // pieces carry one anchor per seat column, in authoring order. position/
  // rotationDeg are already resolved to the piece's own local footprint-
  // center-relative space (matching every part's transform convention) —
  // see docs/tools/furniture-avatar-author's seatAnchorWorldTransform,
  // which this data was extracted from at the piece's authoring origin.
  function seatAnchorFor(data, index) {
    const anchor = data && data.seatAnchors && data.seatAnchors[index || 0];
    if (!anchor) return null;
    return { position: Object.assign({}, anchor.position), rotationDeg: Object.assign({}, anchor.rotationDeg) };
  }

  // Seat collision is measured against the upholstered/wooden SEAT, not the whole furniture tile.
  // A half-tile reach made calves extend through a chair instead of bending at its front edge.
  function seatedKneeReach(data) {
    const seat = (data?.parts || []).find(part => /seat|cushion/i.test(part.name || '') && Number(part.transform?.sz) > 0);
    const seatDepth = Number(seat?.transform?.sz) || 0.45; // Forward span used only by the seated procedural-leg solver.
    return Math.max(0.035, Math.min(0.13, seatDepth * 0.24));
  }

  // Bed surfaces are authored as horizontal boxes. Prefer the largest fabric surface:
  // double-bed headboards can be wide enough to pass the old size filter but are not mattresses.
  // The resulting local height is transformed by the placed bed root, including its live Y scale.
  function sleepSurfacePart(data) {
    const horizontal = (data?.parts || []).filter(part => part.kind === 'box' && Number.isFinite(Number(part.transform?.y))
      && Number(part.transform?.sx) >= 0.4 && Number(part.transform?.sz) >= 0.4);
    if (!horizontal.length) return null;
    const fabric = horizontal.filter(part => part.materialRole === 'fabric');
    const candidates = fabric.length ? fabric : horizontal;
    return candidates.reduce((best, part) => {
      const area = Math.abs(Number(part.transform.sx) * Number(part.transform.sz));
      return !best || area > best.area ? { part, area } : best;
    }, null)?.part || null;
  }

  function sleepSurfaceHeight(data) {
    const mattress = sleepSurfacePart(data);
    return mattress
      ? Number(mattress.transform.y) + Math.max(0, Number(mattress.transform.sy) || 0) / 2
      : 0.12;
  }

  // Authored furniture can declare named runtime values and per-value part visibility.
  // State belongs to each instance, never to the cached canonical furniture recipe.
  function setRuntimeValues(group, values = {}) {
    const data = group?.userData?.authoredFurnitureData;
    const spec = data?.runtimeVariants;
    if (!spec?.valueKey || !Array.isArray(spec.states)) return null;
    const previous = group.userData.authoredRuntimeValues || {};
    const update = values && typeof values === 'object' ? values : { [spec.valueKey]: values };
    const next = { ...previous, ...update };
    const value = next[spec.valueKey] ?? spec.defaultValue;
    const state = spec.states.find(entry => String(entry.value) === String(value))
      || spec.states.find(entry => String(entry.value) === String(spec.defaultValue));
    if (!state) return null;
    const hidden = new Set((state.hiddenPartIds || []).map(String));
    for (const [id, mesh] of group.userData.meshById || []) {
      mesh.visible = !hidden.has(String(id));
    }
    group.userData.authoredRuntimeValues = { ...next, [spec.valueKey]: state.value };
    group.userData.authoredRuntimeVariant = state.label || String(state.value);
    return state;
  }

  function seatCount(data) {
    return data && Array.isArray(data.seatAnchors) ? data.seatAnchors.length : 0;
  }

  window.AuthoredFurniture = {
    load,
    peek,
    buildGroup,
    attachWallTorchSprite,
    setTileSpan,
    setRuntimeValues,
    setItemPlacements,
    addFurniturePlacement,
    createSurfaceAnchor,
    seatAnchorFor,
    seatCount,
    seatedKneeReach,
    sleepSurfaceHeight,
    sleepSurfacePart,
    applyWarp,
    resetWarp,
    stompWarpMotion,
    createEmitterVisual,
    createGpuEmitterField,
    sampleTimelineTrack,
    primaryProcessTimeline,
    applyProcessTimeline,
    stompAttachWorldMatrix,
  };
})();
