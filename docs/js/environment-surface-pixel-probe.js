(() => {
  'use strict';

  const LINE_PREFIX = 'Environment surface:';

  function formatLine() {
    const legacy = window.EnvironmentSurfaceRuntime?.debugSnapshot?.();
    const micro = window.EnvironmentSurfaceMicroPlateau?.debugSnapshot?.();
    const microStatus = !micro ? 'unavailable' : micro.mode === 'none' ? 'none' : !micro.active ? 'waiting' : (micro.mode || 'active'); // Idle mode must be distinguishable from a missing in-progress surface.
    const microText = micro
      ? ` micro=${microStatus}/v${micro.version ?? '-'}/thick${micro.thickness ?? '-'}/opacity${micro.opacity ?? '-'}/tiles${micro.builtTiles ?? 0}/compact${micro.compactTiles ?? 0}/detailed${micro.detailedTiles ?? 0}/triangles${micro.triangleCount ?? 0}/snowMeshes${micro.snowMeshCount ?? 0}/idleSkipped${micro.skippedInactiveTicks ?? 0}/projectionSkips${micro.skippedDormantProjections ?? 0}/uvMaps${micro.snowUvMapRuns ?? 0}/slushUV${micro.slushUvMapRuns ?? 0}/slushIndexed${micro.slushIndexedChunks ?? 0}/slushTex${micro.slushTextureState || '-'}/slushAlpha${micro.slushOpacityRange?.join('-') || '-'}/slushMaskTiles${micro.slushMaskTiles ?? '-'}/coverageMode=${micro.materialCoverage ? 'on' : 'off'}/sleet${micro.sleetStrength ?? 0}/slushAccum${micro.slushAccumulation?.toFixed(2) ?? '-'}/depthUpdates${micro.snowDepthUpdates ?? 0}/lastDepthUpdate${micro.lastSnowDepthUpdateMs ?? '-'}ms/chunks${micro.chunkCount ?? 0}/edges${micro.exposedEdges ?? 0}/builds${micro.buildCount ?? 0}/lastBuild${micro.lastBuildMs ?? '-'}ms/tex${micro.textureState || '-'}/cameraCollision=${micro.cameraCollision ? 'yes' : 'no'}`
      : ' micro=unavailable';
    const legacyText = legacy
      ? ` legacy=${legacy.mode || 'disabled'}/pending${legacy.pendingJobs ?? 0}/owners${legacy.ownerSurfaces ?? 0}`
      : ' legacy=absent';
    const water = window.MergedWaterRenderer?.materialCoverageSnapshot?.(); // Report-time only; no additional gameplay traversal.
    const waterText = water ? ` mergedWaterCoverage=${water.enabled ? 'on' : 'off'}(${water.active}/${water.live})` : '';
    return `${LINE_PREFIX}${microText}${legacyText}${waterText} reason=${micro?.lastReason || legacy?.lastReason || '-'} latestChange=${micro?.latestChange || '-'}`;
  }

  window.EnvironmentSurfacePixelProbe = Object.freeze({ formatLine });
  window.PixelProbeReports?.register('Environment surface', formatLine);
})();
