(() => {
  'use strict';

  const THREE = window.THREE; // Used to batch touching plateau geometry and preserve terrain renderer ordering below.
  if (!THREE || window.NaturalSurfaceStretchPostJigsaw?.installed) return;

  const FRAME_DEBUG_HISTORY_LIMIT = 16; // Used to keep mobile-visible cross-mesh diagnostics bounded.
  const CROSS_MESH_UV_OWNER = 'plateau-cliff-cross-mesh-v1'; // Used by the central mapper to preserve a batch-solved plateau cliff during runtime repair.
  const PLATEAU_CLIFF_MATERIAL_SLOT = 1; // Used by ZonePlateauMesa: slot 0 is the walkable top and slot 1 is the steep cliff surface.
  const crossMeshStats = {
    batches: 0,
    meshes: 0,
    uvVertices: 0,
    failures: 0,
    perMeshFallbacks: 0,
    recent: [],
  }; // Used by Pixel Probe and snapshot() to verify the remaining cross-mesh adapter without duplicating stretch policy.

  function debugLog(message, level = 'info') {
    const text = `[surface-stretch-post-jigsaw] ${message}`; // Used as the final terrain-UV ordering/cross-mesh diagnostic prefix.
    if (typeof window.__farmLog === 'function') window.__farmLog(text, level, 'render');
    else if (level === 'warn') console.warn(text);
    else console.debug(text);
  }

  function selectedUvRanges(geometry, materialIndex, uvCount) {
    if (materialIndex == null) return [[0, uvCount]];
    const groups = Array.isArray(geometry?.groups) ? geometry.groups : []; // Used to preserve grass/top UVs while selecting only the plateau cliff material slot.
    if (!groups.length) return Number(materialIndex) === 0 ? [[0, uvCount]] : [];
    const ranges = []; // Used as non-indexed vertex spans belonging only to the requested material slot.
    for (const group of groups) {
      if (Number(group.materialIndex || 0) !== Number(materialIndex)) continue;
      const start = Math.max(0, Math.min(uvCount, Number(group.start) || 0)); // Used as the first target UV vertex after the central mapper non-indexes geometry.
      const end = Math.max(start, Math.min(uvCount, start + Math.max(0, Number(group.count) || 0))); // Used as the exclusive target UV vertex bound.
      if (end > start) ranges.push([start, end]);
    }
    return ranges;
  }

  function ensureIndependentPlateauGeometry(mesh) {
    const source = mesh?.geometry; // Used as the current per-mesh wilderness result after the normal final surface pass.
    if (!source?.getAttribute?.('position')) return null;
    const geometry = source.index ? source.toNonIndexed() : source.clone(); // Used so cliff-slot corners can receive cross-mesh UVs without changing grass corners that shared indexed vertices.
    const position = geometry.getAttribute('position'); // Used as the final per-corner position buffer for this plateau mesh.
    let uv = geometry.getAttribute('uv'); // Used as the writable per-corner UV buffer; existing grass UVs are preserved when present.
    if (!uv || uv.count !== position.count || Number(uv.itemSize || 0) < 2) {
      const seed = new Float32Array(position.count * 2); // Used to restore ZonePlateauMesa's original world-X/Z grass UV convention before cliff-only values overwrite slot 1.
      for (let index = 0; index < position.count; index++) {
        seed[index * 2] = position.getX(index);
        seed[index * 2 + 1] = position.getZ(index);
      }
      uv = new THREE.Float32BufferAttribute(seed, 2); // Used to repair a missing UV state without collapsing the plateau-top texture.
      geometry.setAttribute('uv', uv);
    }
    geometry.userData = Object.assign({}, source.userData || {}, geometry.userData || {});
    delete geometry.userData.hobunjiSurfaceStretchSignature;
    delete geometry.userData.hobunjiSurfacePerimeterFrameSignature;
    return geometry; // The caller adopts this temporary clone only after every cliff in the combined batch maps successfully.
  }

  function mapTouchingPlateauCliffBatch(meshes, label = 'plateau-cross-mesh') {
    const mapper = window.HobunjiSurfaceStretchUV; // Used as the single authoritative surface recognition, fit, and edge-preservation implementation.
    if (typeof mapper?.mapGeometry !== 'function') return false;
    const candidates = (meshes || []).filter(mesh => mesh?.isMesh && Array.isArray(mesh.material) && mesh.material[PLATEAU_CLIFF_MATERIAL_SLOT] && mesh.geometry); // Used to exclude unrelated meshes captured during a zone rebuild.
    if (candidates.length < 2) return false;

    const positions = []; // Used as one temporary world-space triangle soup spanning every plateau cliff-slot mesh in this batch.
    const targets = []; // Used to copy each solved combined UV back to its exact source mesh vertex afterward.
    const touched = new Map(); // Used to mark each source UV attribute once after all copied writes finish.
    const prepared = []; // Used to release uncommitted per-mesh geometry clones if this combined solve cannot finish.
    const point = new THREE.Vector3(); // Used repeatedly while transforming local plateau vertices into common world space.

    for (const mesh of candidates) {
      const geometry = ensureIndependentPlateauGeometry(mesh); // Used to make grass and cliff corners independently writable before cross-mesh solving.
      if (geometry) prepared.push(geometry);
      const position = geometry?.getAttribute?.('position');
      const uv = geometry?.getAttribute?.('uv');
      if (!position || !uv) continue;
      mesh.updateMatrixWorld?.(true);
      const ranges = selectedUvRanges(geometry, PLATEAU_CLIFF_MATERIAL_SLOT, position.count); // Used to include only the actual cliff-side material slot.
      const selectedCorners = ranges.reduce((total, [start, end]) => total + end - start, 0); // Used to avoid stitching partial triangles from different mesas into one false batch.
      if (selectedCorners < 3 || selectedCorners % 3 !== 0 || ranges.some(([start, end]) => start % 3 !== 0 || (end - start) % 3 !== 0)) {
        for (const geometry of prepared) geometry.dispose?.(); // Failed selection must not leak clones or change existing visible terrain.
        return false;
      }
      for (const [start, end] of ranges) {
        for (let index = start; index < end; index++) {
          point.set(position.getX(index), position.getY(index), position.getZ(index));
          if (mesh.matrixWorld) point.applyMatrix4(mesh.matrixWorld);
          positions.push(point.x, point.y, point.z);
          targets.push({ mesh, geometry, uv, index });
        }
      }
      if (ranges.length) touched.set(mesh, { geometry, uv });
    }
    // A partial batch can produce a plausible combined UV buffer while silently
    // leaving a second deferred mesa unmapped. Fall back for the whole batch
    // unless every intended cliff contributes complete triangles.
    if (touched.size !== candidates.length || touched.size < 2 || targets.length < 6 || targets.length % 3 !== 0) {
      for (const geometry of prepared) geometry.dispose?.();
      return false;
    }

    const combined = new THREE.BufferGeometry(); // Used only as a temporary common-topology carrier; it never enters the scene.
    combined.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    let mapped; // Used to dispose a failed or completed central-mapper result independently of the temporary combined geometry.
    try {
      mapped = mapper.mapGeometry(combined, { label: `${label}:touching-mesh-batch` }); // The central mapper now owns both continuous fitting and no-perpendicular-stretch edge behavior.
    } catch (error) {
      for (const geometry of prepared) geometry.dispose?.();
      combined.dispose?.();
      throw error; // The scheduled caller logs the error and applies the original per-mesh fallback.
    }
    const mappedUv = mapped?.getAttribute?.('uv');
    const report = mapped?.userData?.hobunjiSurfaceStretch || null;
    if (!mappedUv || mappedUv.count !== targets.length || !report) {
      crossMeshStats.failures++;
      for (const geometry of prepared) geometry.dispose?.();
      if (mapped && mapped !== combined) mapped.dispose?.();
      combined.dispose?.();
      return false;
    }

    for (let i = 0; i < targets.length; i++) {
      const target = targets[i];
      target.uv.setXY(target.index, mappedUv.getX(i), mappedUv.getY(i));
    }
    const batchSignature = `cross-mesh-surface-v2|meshes=${touched.size}|surfaces=${report.patchCount}|uvs=${targets.length}|mapping=${report.mapping || 'unknown'}`; // Used by runtime repair/debugging to identify this exact shared solve.
    for (const [mesh, state] of touched) {
      mesh.geometry = state.geometry; // Commit only once all cliff UVs are solved, leaving the original mesh intact on failure.
      state.uv.needsUpdate = true;
      state.geometry.userData = Object.assign({}, state.geometry.userData || {}, {
        hobunjiSurfaceStretchSignature: batchSignature,
        hobunjiSurfaceStretch: Object.assign({}, report, {
          materialIndex: PLATEAU_CLIFF_MATERIAL_SLOT,
          crossMeshBatch: true,
          crossMeshCount: touched.size,
        }),
        hobunjiSurfacePerimeterFrame: Object.assign({}, mapped.userData?.hobunjiSurfacePerimeterFrame || report.perimeterFrame || {}, {
          mapping: 'edge-preserving-nine-slice-cross-mesh',
          materialIndex: PLATEAU_CLIFF_MATERIAL_SLOT,
        }),
      });
      delete state.geometry.userData.hobunjiSurfacePerimeterFrameSignature; // The temporary combined geometry owns the central signature; source meshes use the cross-mesh owner marker instead.
      mesh.userData = Object.assign({}, mesh.userData || {}, {
        naturalSurfaceCrossMeshUvOwner: CROSS_MESH_UV_OWNER,
        naturalSurfaceCrossMeshUvBatch: batchSignature,
        naturalSurfaceUvOwner: 'HobunjiSurfaceStretchUV', // Used by runtime repair to recognize a completed authoritative solve.
        wildernessCliffSurfaceParity: true, // Used to preserve parity's established completed-cliff marker on deferred solves.
        wildernessCliffUvPatchWorldSize: window.WildernessCliffSurfaceParity?.uvPatchWorldSize || 6, // Used by Pixel Probe to retain the established cliff texture scale diagnostic.
        terrainJigsawIgnore: true,
      });
    }

    crossMeshStats.batches++;
    crossMeshStats.meshes += touched.size;
    crossMeshStats.uvVertices += targets.length;
    crossMeshStats.recent.push({ label: `${label}:cross-mesh`, patchCount: report.patchCount, materialIndex: PLATEAU_CLIFF_MATERIAL_SLOT, uvVertices: targets.length, edgeWorldSize: report.edgeWorldSize ?? null });
    while (crossMeshStats.recent.length > FRAME_DEBUG_HISTORY_LIMIT) crossMeshStats.recent.shift();
    debugLog(`${label}: solved ${touched.size} touching plateau mesh(es) through the central mapper; ${report.patchCount} connected surface(s), ${targets.length} cliff UV corners written.`);

    if (mapped && mapped !== combined) mapped.dispose?.();
    combined.dispose?.();
    return true;
  }

  function captureSceneMeshes(callback) {
    const scenePrototype = THREE.Scene?.prototype; // Used to capture rebuilt plateau meshes from rebuildZoneMesaMeshes, whose public method returns no mesh list.
    const previousAdd = scenePrototype?.add;
    if (!scenePrototype || typeof previousAdd !== 'function') return { result: callback(), meshes: [] };
    const meshes = []; // Used as direct Scene.add mesh captures from this exact synchronous rebuild call.
    function capturingAdd(...objects) {
      for (const object of objects) if (object?.isMesh) meshes.push(object);
      return previousAdd.apply(this, objects);
    }
    scenePrototype.add = capturingAdd;
    let result;
    try { result = callback(); }
    finally { if (scenePrototype.add === capturingAdd) scenePrototype.add = previousAdd; }
    return { result, meshes };
  }

  function schedulePlateauCrossMeshBatch(meshes, label) {
    const candidates = (meshes || []).filter(mesh => mesh?.isMesh); // Used to freeze the builder result before later unrelated scene additions occur.
    if (candidates.length < 2) return;
    const run = () => {
      let mapped = false; // Used to select the ordinary per-mesh mapper when the shared solve cannot complete.
      try {
        mapped = mapTouchingPlateauCliffBatch(candidates, label); // Runs after the parity material-only microtask so each cliff gets one combined UV solve.
      } catch (error) {
        crossMeshStats.failures++;
        debugLog(label + ': cross-mesh solve failed (' + String(error?.message || error) + '); using individual UV mapping.', 'warn');
      }
      if (mapped) return;
      const fallback = window.WildernessCliffSurfaceParity?.applyFinalSurfacePass; // Used to preserve textured cliff UVs when a combined solve fails or becomes ineligible.
      if (typeof fallback !== 'function') {
        debugLog(label + ': cross-mesh solve unavailable and no cliff fallback was installed.', 'warn');
        return;
      }
      for (const [index, mesh] of candidates.entries()) {
        if (!mesh?.isMesh || !Array.isArray(mesh.material) || !mesh.material[PLATEAU_CLIFF_MATERIAL_SLOT]) continue;
        if (fallback(mesh, label + ':fallback:' + (mesh.name || index), { materialSlot: PLATEAU_CLIFF_MATERIAL_SLOT })) crossMeshStats.perMeshFallbacks++;
      }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(run);
    else Promise.resolve().then(run);
  }

  function installPlateauCrossMeshBatching() {
    const api = window.ZonePlateauMesa; // Used as the existing plateau builder after wilderness material/final-pass wrappers are already installed.
    if (!api || api.__hobunjiCrossMeshCliffUvWrapped) return !!api;

    const previousBuildZoneMesas = api.buildZoneMesaMeshes; // Used to receive the complete initial plateau mesh batch for one zone.
    if (typeof previousBuildZoneMesas === 'function') {
      api.buildZoneMesaMeshes = function (...args) {
        const meshes = previousBuildZoneMesas.apply(this, args) || [];
        schedulePlateauCrossMeshBatch(meshes, `plateau-zone:${String(args[1] || 'wilderness')}`);
        return meshes;
      };
      api.buildZoneMesaMeshes.__hobunjiCrossMeshCliffUvOriginal = previousBuildZoneMesas;
    }

    const previousRebuildZoneMesas = api.rebuildZoneMesaMeshes; // Used to keep runtime dig/fill/raise plateau rebuilds on the same cross-mesh UV policy.
    if (typeof previousRebuildZoneMesas === 'function') {
      api.rebuildZoneMesaMeshes = function (...args) {
        const capture = captureSceneMeshes(() => previousRebuildZoneMesas.apply(this, args));
        schedulePlateauCrossMeshBatch(capture.meshes, `plateau-rebuild:${String(args[0] || 'wilderness')}`);
        return capture.result;
      };
      api.rebuildZoneMesaMeshes.__hobunjiCrossMeshCliffUvOriginal = previousRebuildZoneMesas;
    }

    api.__hobunjiCrossMeshCliffUvWrapped = true;
    debugLog('plateau cross-mesh batching installed; UV fitting and protected-edge scale remain owned exclusively by HobunjiSurfaceStretchUV.');
    return true;
  }

  if (!installPlateauCrossMeshBatching()) {
    const retryPlateauInstall = () => installPlateauCrossMeshBatching(); // Used only for unusual dynamic-load ordering; no recurring frame work.
    if (typeof queueMicrotask === 'function') queueMicrotask(retryPlateauInstall);
    window.addEventListener?.('DOMContentLoaded', retryPlateauInstall, { once: true });
  }

  function formatPixelProbePerimeterDiagnostics() {
    const surface = window.HobunjiSurfaceStretchUV?.snapshot?.(); // Used as the authoritative live mapping state for mobile-visible verification.
    if (!surface) return [];
    const parity = window.WildernessCliffSurfaceParity?.snapshot?.() || {}; // Used to display individual solves avoided and material factory reuse on mobile.
    const repair = window.NaturalSurfaceStretchRuntime?.snapshot?.() || {}; // Used to display how often valid UV islands skip expensive repair.
    const post = window.NaturalSurfaceStretchPostJigsaw?.snapshot?.() || {}; // Used to display geometry-owner notifications avoided across auxiliary render passes.
    const lines = [
      '',
      '=== Natural surface edge-preserving stretch diagnostics ===',
      `Installed=${!!window.HobunjiSurfaceStretchUV?.installed} loaderGeneration=${window.HobunjiNaturalSurfaceUvLoaderVersion || '-'} mapping=${surface.mapping || '-'} sourcePNGEdge=${((surface.edgeSourceFraction || 0) * 100).toFixed(1)}% nativePNGWorldSize=${Number(surface.edgeReferenceWorldSize || 0).toFixed(2)} protectedEdgeWorld=${Number(surface.edgeWorldSize || 0).toFixed(3)}`,
      `Central mapper: geometries=${surface.mappedGeometries || 0} meshes=${surface.mappedMeshes || 0} surfaces=${surface.patches || 0} fallbacks=${surface.fallbacks || 0}`,
      `Cross-mesh plateau adapter: batches=${crossMeshStats.batches} meshes=${crossMeshStats.meshes} UVvertices=${crossMeshStats.uvVertices} failures=${crossMeshStats.failures} fallbackMeshes=${crossMeshStats.perMeshFallbacks}`,
      `Terrain pass savings: deferredUV=${parity.crossMeshUvsDeferred || 0} materialCacheHits=${parity.farmMaterialCacheHits || 0} validUVSkips=${repair.validUvFastPaths || 0} sceneDuplicateSkips=${repair.sceneAddDuplicateInspectionsAvoided || 0}`,
      `Render notice scans: performed=${post.geometryNoticeScans || 0} avoided=${post.geometryNoticeScansAvoided || 0} terrainNotifications=${post.terrainGeometryNotifications || 0}`,
      `Terrain owner registry: rootScans=${post.geometryOwnerRootScans || 0} rootsVisited=${post.geometryOwnerRootsVisited || 0} ownerChecks=${post.geometryOwnerChecks || 0} cacheHits=${post.geometryOwnerCacheHits || 0} topologyUpdates=${post.geometryOwnerTopologyUpdates || 0}`,
      `Terrain partition: centroidsAvoided=${post.spatialCentroidRecomputationsAvoided || 0} scratchAllocations=${post.spatialBucketScratchAllocations || 0} peakScratchBytes=${post.spatialBucketScratchBytesPeak || 0}`,
      `Terrain runtime slicing: jobs=${post.runtimeJobs || 0} steps=${post.runtimeSteps || 0} triangles=${post.runtimeTriangles || 0} peak=${post.runtimeTrianglesPeak || 0} maxMs=${Number(post.runtimeStepMsMax || 0).toFixed(2)} completed=${post.runtimeCompleted || 0} cancelled=${post.runtimeCancelled || 0} pending=${post.runtimePending || 0} errors=${post.runtimeErrors || 0}`,
      `Terrain finalization: enabled=${post.finalizationSlicingEnabled !== false} wrappers=${post.runtimeWrappers || 0} peakPerFrame=${post.runtimeWrappersPeak || 0}/${post.runtimeWrapperBudget || 0} publishMaxMs=${Number(post.runtimePublishMsMax || 0).toFixed(2)} typedValues=${post.jigsaw?.stagedUv?.outputValues || 0} boundsVisits=${post.jigsaw?.stagedUv?.boundsVisits || 0}`,
      `Terrain GPU staging: enabled=${post.jigsaw?.terrainGpuUploadEnabled !== false} jobs=${post.jigsaw?.terrainGpu?.jobs || 0} uploads=${post.jigsaw?.terrainGpu?.steps || 0} bytes=${post.jigsaw?.terrainGpu?.bytes || 0} peakBytes=${post.jigsaw?.terrainGpu?.peakBytes || 0} pendingBytes=${post.jigsaw?.terrainGpu?.pendingBytes || 0} completed=${post.jigsaw?.terrainGpu?.completed || 0} cancelled=${post.jigsaw?.terrainGpu?.cancelled || 0} waitFrames=${post.jigsaw?.terrainGpu?.waitFrames || 0} timeouts=${post.jigsaw?.terrainGpu?.timeouts || 0} errors=${post.jigsaw?.terrainGpu?.errors || 0} urgent=${post.jigsaw?.terrainGpu?.urgentFallbacks || 0} maxMs=${Number(post.jigsaw?.terrainGpu?.maxStepMs || 0).toFixed(2)}`,
      `Terrain rejected plans: attempts=${post.spatialPlanAttempts || 0} cached=${post.spatialPlanRejectedCached || 0} cacheHits=${post.spatialPlanRejectedCacheHits || 0} invalidations=${post.spatialPlanRejectedInvalidations || 0}`,
      `Terrain border producer: attempts=${post.producerBorderAttempts || 0} bakes=${post.producerBorderBakes || 0} chunks=${post.producerBorderChunks || 0} notices=${post.producerBorderNotifications || 0} deferred=${post.producerBorderDeferred || 0} errors=${post.producerBorderErrors || 0}`,
      `Terrain zone-entry producer: attempts=${post.producerGroundAttempts || 0} bakes=${post.producerGroundBakes || 0} chunks=${post.producerGroundChunks || 0} notices=${post.producerGroundNotifications || 0} deferred=${post.producerGroundDeferred || 0} errors=${post.producerGroundErrors || 0}`,
    ]; // Used as a compact self-contained readout that can be pasted back without DevTools.
    const recent = Array.isArray(surface.recent) ? surface.recent.slice(-6) : []; // Used to show which natural surfaces most recently passed through the central mapper.
    if (!recent.length) {
      lines.push('Recent mapped surfaces: none yet — this scene has not sent a rock/cliff surface through the central mapper since load.');
    } else {
      lines.push('Recent mapped surfaces:');
      for (const entry of recent) {
        lines.push(`  ${entry.label || '(surface)'} surfaces=${entry.patchCount ?? '-'} materialSlot=${entry.materialIndex ?? '*'} edgeWorld=${entry.edgeWorldSize == null ? '-' : Number(entry.edgeWorldSize).toFixed(3)}`);
      }
    }
    return lines;
  }

  let postJigsawInspections = 0; // Exposed in the mobile report for automatic and manual surface repair.

  function inspectMesh(mesh) {
    const runtime = window.NaturalSurfaceStretchRuntime; // The runtime owns natural texture and UV repair.
    if (!mesh || !runtime?.inspectObject) return false;
    runtime.inspectObject(mesh);
    postJigsawInspections++;
    return true;
  }

  function inspectSceneTerrain(scene) {
    if (!scene?.isScene) return 0;
    let inspected = 0; // Counts the roots the runtime inspected after the bake.
    for (const object of scene.children.slice()) {
      if (inspectMesh(object)) inspected++;
    }
    return inspected;
  }

  window.NaturalSurfaceStretchPostJigsaw = {
    installed: true,
    inspectMesh,
    inspectSceneTerrain,
    formatReportLines: formatPixelProbePerimeterDiagnostics,
    snapshot() {
      return {
        ...window.TerrainRenderChunks?.preparationSnapshot?.(),
        postJigsawInspections,
        surfaceMapper: window.HobunjiSurfaceStretchUV?.snapshot?.() || null,
        perimeterFrame: window.HobunjiSurfacePerimeterFrame?.snapshot?.() || null,
        crossMesh: Object.assign({}, crossMeshStats, { recent: crossMeshStats.recent.slice() }),
        runtime: window.NaturalSurfaceStretchRuntime?.snapshot?.() || null,
        jigsaw: window.TerrainJigsawUV?.snapshot?.() || null,
        chunks: window.TerrainRenderChunks?.snapshot?.() || null,
      };
    },
  };

  debugLog('installed: cross-mesh plateau batching and terrain surface repair use HobunjiSurfaceStretchUV.');
})();
