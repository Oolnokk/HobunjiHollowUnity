(() => {
  'use strict';

  const LINE_PREFIX = 'Environment surface:';

  function formatLine() {
    const legacy = window.EnvironmentSurfaceRuntime?.debugSnapshot?.();
    const micro = window.EnvironmentSurfaceMicroPlateau?.debugSnapshot?.();
    const microStatus = !micro ? 'unavailable' : micro.mode === 'none' ? 'none' : !micro.active ? 'waiting' : (micro.mode || 'active'); // Idle mode must be distinguishable from a missing in-progress surface.
    const microText = micro
      ? ` micro=${microStatus}/v${micro.version ?? '-'}/thick${micro.thickness ?? '-'}/opacity${micro.opacity ?? '-'}/tiles${micro.builtTiles ?? 0}/compact${micro.compactTiles ?? 0}/detailed${micro.detailedTiles ?? 0}/triangles${micro.triangleCount ?? 0}/snowMeshes${micro.snowMeshCount ?? 0}/idleSkipped${micro.skippedInactiveTicks ?? 0}/projectionSkips${micro.skippedDormantProjections ?? 0}/uvMaps${micro.snowUvMapRuns ?? 0}/slushUV${micro.slushUvMapRuns ?? 0}/slushIndexed${micro.slushIndexedChunks ?? 0}/slushTex${micro.slushTextureState || '-'}/slushAlpha${micro.slushOpacityRange?.join('-') || '-'}/slushMaskTiles${micro.slushMaskTiles ?? '-'}/wetGround${micro.wetGround?'on':'off'}/wetGroundMats${micro.wetGroundMaterials??0}/wetGroundUploads${micro.wetGroundUploads??0}/sleet${micro.sleetStrength ?? 0}/slushAccum${micro.slushAccumulation?.toFixed(2) ?? '-'}/depthUpdates${micro.snowDepthUpdates ?? 0}/lastDepthUpdate${micro.lastSnowDepthUpdateMs ?? '-'}ms/chunks${micro.chunkCount ?? 0}/edges${micro.exposedEdges ?? 0}/builds${micro.buildCount ?? 0}/lastBuild${micro.lastBuildMs ?? '-'}ms/tex${micro.textureState || '-'}/cameraCollision=${micro.cameraCollision ? 'yes' : 'no'}`
      : ' micro=unavailable';
    const legacyText = legacy
      ? ` legacy=${legacy.mode || 'disabled'}/pending${legacy.pendingJobs ?? 0}/owners${legacy.ownerSurfaces ?? 0}`
      : ' legacy=absent';
    return `${LINE_PREFIX}${microText}${legacyText} reason=${micro?.lastReason || legacy?.lastReason || '-'} latestChange=${micro?.latestChange || '-'}`;
  }

  function formatWetLine() {
    const tint = window.WetSurfaceFragmentTint?.snapshot?.(); // Read before isolation redraws change the atlas.
    if (!tint) return [];
    return `Wet surface fragments: wetSurfaceFragments=${tint.enabled?'on':'off'}/uploads${tint.uploads}/frames${tint.frames}/materials${tint.lastMaterials}/portraits${tint.portraitPatched??0}of${tint.portraitTargets??0}/earlyCovers${tint.earlyCovers??0}/waterTiles${tint.waterTiles}/slushTiles${tint.slushTiles}/origin${tint.origin.join(',')}/status=${tint.reason}`;
  }

  window.EnvironmentSurfacePixelProbe = Object.freeze({ formatLine, formatWetLine });
  window.PixelProbeReports?.register('Environment surface', formatLine); // Preserve publication-time snow/build progress.
  window.PixelProbeReports?.register('Wet surface fragments', formatWetLine, {atClick:true}); // Isolation draws change the atlas and its counters.
})();
