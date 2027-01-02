// Settings → "Render optimizations (perf testing)" (window.RenderOptimizationSettings).
//
// One menu toggle for every render optimisation and A/B switch the render
// modules expose from the console, so they can be compared on a device
// without typing anything: prop/tile batching, tree instancing, culls, the
// held-object x-ray replay savings, frame-scoped render hooks, and a few
// costly looks (faceted ore rocks, rain sheets, sky clouds). Each toggle
// calls its owner's own setter; nothing here changes how a switch behaves.
//
// Choices persist per device in localStorage (STORAGE_KEY, only values that
// differ from the default) and are re-applied when this module loads (after
// every owner: it is the last script of the 'render' classic group) and
// again on window 'load'. Owners that already persist their own choice
// (WildernessTreeInstancer, FacetedRocks) keep doing so instead.
// The NPC/actor culls stay in performance-debug.js's "Performance &
// diagnostics" box; outlines, painterly, resolution and the Cloud Forest
// radius/mist already have their own Settings rows.
(() => {
  'use strict';
  if (window.RenderOptimizationSettings) return;

  const STORAGE_KEY = 'hobunjiRenderOptimizations';
  const SECTION_ID = 'settingsSectionRenderOptimizations';
  const held = () => window.HeldObjectRenderOrder;
  let heldMemo = null, heldMemoAt = -Infinity;
  const heldSnap = () => { // One snapshot serves every held toggle read in the same refresh.
    const now = performance.now();
    if (!heldMemo || now - heldMemoAt > 100) { heldMemo = held()?.snapshot?.() || {}; heldMemoAt = now; }
    return heldMemo;
  };
  const hooks = () => window.RenderHooks;

  // Hide a named world group for the world render only (frame scope), as the
  // benchmark's mistOff/rainOff/cloudsOff windows do. The object is looked up
  // by name at most once a second per scene, not every frame.
  function drawHider(id, groupName) {
    let off = null, cache = { scene: null, object: null, at: -Infinity };
    const find = () => {
      const scene = window.GridTileAccessors?.getActiveScene?.();
      if (!scene) return null;
      const now = performance.now();
      let attached = false;
      for (let o = cache.object; o; o = o.parent) if (o === scene) { attached = true; break; }
      if (cache.scene !== scene || (!attached && now - cache.at >= 1000)) {
        cache = { scene, object: scene.getObjectByName?.(groupName) || null, at: now };
      }
      return cache.scene === scene ? cache.object : null;
    };
    return {
      read: () => !off,
      write(on) {
        if (on) { off?.(); off = null; return; }
        if (off || typeof hooks()?.register !== 'function') return;
        off = hooks().register({
          id: 'render-optimization-settings-' + id, owner: 'render-optimization-settings.js', order: 1, scope: 'frame',
          before: () => { const target = find(); const was = target?.visible; if (target) target.visible = false; return { target, was }; },
          after: (_ctx, state) => { if (state?.target) state.target.visible = state.was; },
        });
      },
    };
  }
  const rainHider = drawHider('rain', 'world_rain_planes');
  const cloudHider = drawHider('clouds', 'hobunji_cloud_domes');

  // group, id, name, desc, default (on = the shipped optimisation), available(), read(), write(on), ownsPersistence.
  const TOGGLES = [
    { group: 'Experimental depth outlines', id: 'depthOutlineDistanceTaper', name: 'Thinner distant depth outlines', on: false,
      desc: 'Screen-space depth mode only. Near ink retains its original width; distant ink becomes thinner. No extra render passes or depth samples.',
      available: () => typeof window.WorldRenderPipeline?.setDepthOutlineDistanceTaper === 'function',
      read: () => window.WorldRenderPipeline.getDepthOutlineDistanceTaper(),
      write: on => window.WorldRenderPipeline.setDepthOutlineDistanceTaper(on) },
    { group: 'Experimental depth outlines', id: 'depthOutlineWobble', name: 'Wobbly depth outlines', on: false,
      desc: 'Screen-space depth mode only. Stable world-space variation in inward ink thickness mimics hand-drawn lines; fades with distance. Independent of distance thinning.',
      available: () => typeof window.WorldRenderPipeline?.setDepthOutlineWobble === 'function',
      read: () => window.WorldRenderPipeline.getDepthOutlineWobble(),
      write: on => window.WorldRenderPipeline.setDepthOutlineWobble(on) },
    { group: 'Character rendering', id: 'frozenPortraits', name: 'Frozen NPC and animal portraits', on: false, // Off by default: per-frame geometry/material swaps cost more than the few triangles saved (see png-plane-avatar.js).
      desc: 'Use rigid portrait geometry for neutral, hunched and weapon-ready poses. Independent head motion uses the live rig.',
      available: () => !!window.PNGPlaneAvatar?.meshBudget?.frozenSnapshot,
      read: () => window.PNGPlaneAvatar.meshBudget.frozenSnapshot().enabled,
      write: on => window.PNGPlaneAvatar.meshBudget.setFrozenEnabled(on) },
    ...[ // Walking-portrait breathing (js/world-portrait-life.js); defaults come from game.portrait.worldLife.
      { id: 'portraitPlayerBreathing', key: 'playerBreathing', name: 'Player portrait breathes', on: true,
        desc: 'Off: your portrait still blinks and changes expression, but stops redrawing several times a second to breathe.' },
      { id: 'portraitBreathFrames', key: 'breathFrames', name: 'Reuse player breathing frames', on: true,
        desc: 'Keep each finished step of your portrait\'s breath and show it again on later breaths. Off: the whole portrait is redrawn for every step.' },
      { id: 'portraitNpcBreathRange', key: 'limitNpcBreathRange', name: 'Only nearby NPCs breathe', on: true,
        desc: 'NPCs farther than the slider (in tiles) keep blinking and changing expression but do not breathe. Off: every NPC within 5 tiles breathes.',
        slider: { key: 'breathTiles', min: 0.5, max: 5, step: 0.5, unit: ' tiles', default: 2 } },
      { id: 'portraitNpcBreathCone', key: 'limitNpcBreathCone', name: 'Only NPCs in front of you breathe', on: true,
        desc: 'NPCs outside the slider\'s angle around your facing do not breathe. Off: nearby NPCs breathe in any direction.',
        slider: { key: 'breathConeDeg', min: 30, max: 360, step: 10, unit: '°', default: 120 } },
      { id: 'portraitGpuBreathing', key: 'gpuBreathing', name: 'GPU portrait breathing', on: false,
        desc: 'Breathe by moving the portrait mesh on the GPU instead of redrawing it. Every portrait that breathes stops recompositing; faces are redrawn only for blinks and expressions.' },
    ].map(entry => {
      const life = () => window.WorldPortraitLife;
      const authored = key => window.SCRATCHBONES_CONFIG?.game?.portrait?.worldLife?.[key]; // The config file's value is the default.
      const toggle = { group: 'Character rendering', id: entry.id, name: entry.name, get on() { return typeof authored(entry.key) === 'boolean' ? authored(entry.key) : entry.on; }, desc: entry.desc,
        available: () => typeof life()?.setOption === 'function' && (entry.key !== 'gpuBreathing' || !!window.PortraitGpuBreathing),
        read: () => life().config()[entry.key], write: on => life().setOption(entry.key, on) };
      if (entry.slider) toggle.slider = { min: entry.slider.min, max: entry.slider.max, step: entry.slider.step, unit: entry.slider.unit,
        get default() { return Number.isFinite(authored(entry.slider.key)) ? authored(entry.slider.key) : entry.slider.default; },
        read: () => life().config()[entry.slider.key], write: value => life().setOption(entry.slider.key, value) };
      return toggle;
    }),

    { group: 'Batching (fewer draw calls)', id: 'propBatches', name: 'Merge still wilderness props', on: true,
      desc: 'Tents, camp furniture, berry bushes, herbs, totems, nests and ore-rock stones that stand still are drawn as one merged mesh per 8×8 tiles.',
      available: () => typeof window.ZonePropRenderBatches?.setEnabled === 'function',
      read: () => window.ZonePropRenderBatches.snapshot?.().enabled, write: on => window.ZonePropRenderBatches.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'engravingBatches', name: 'Merge pillar engravings', on: true,
      desc: 'The carvings on the stones of a marked broken pillar are drawn as one mesh instead of one per stone.',
      available: () => typeof window.EngravingRenderBatches?.setEnabled === 'function',
      read: () => window.EngravingRenderBatches.snapshot().enabled, write: on => window.EngravingRenderBatches.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'stagedPropBatches', name: 'Stage wilderness prop batch rebuilds', on: true, benchmarkDefaultOn: true,
      desc: 'Construct at most one merged prop group per world render. Pending or invalid groups draw their original meshes; switch off to compare the previous synchronous rebuild path.',
      available: () => typeof window.ZonePropRenderBatches?.setStagedEnabled === 'function',
      read: () => window.ZonePropRenderBatches.snapshot().stagedEnabled, write: on => window.ZonePropRenderBatches.setStagedEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'slicedPropBatches', name: 'Slice large prop geometry merges', on: true, benchmarkDefaultOn: true,
      desc: 'Split world-space vertex copying, triangle remapping and bounds across renders (requires staged prop batches). Off keeps one complete group merge per render.',
      available: () => typeof window.ZonePropRenderBatches?.setSlicedEnabled === 'function',
      read: () => window.ZonePropRenderBatches.snapshot().slicedEnabled, write: on => window.ZonePropRenderBatches.setSlicedEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'stagedPropGpuUpload', name: 'Stage large prop GPU uploads', on: true, benchmarkDefaultOn: true,
      desc: 'On native WebGPU, upload one complete geometry attribute per render before publishing large sliced batches. Requires staged and sliced prop batching; other backends use ordinary first-draw uploads.',
      available: () => typeof window.ZonePropRenderBatches?.setGpuUploadEnabled === 'function',
      read: () => window.ZonePropRenderBatches.snapshot().gpuUploadEnabled, write: on => window.ZonePropRenderBatches.setGpuUploadEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'stagedTerrainGpuUpload', name: 'Stage streamed terrain GPU uploads', on: true, benchmarkDefaultOn: true,
      desc: 'Upload detached large streamed UV geometry one native WebGPU attribute per scheduler invocation. Urgent chunks, WebGL and small geometry keep ordinary uploads. Requires streamed UV slicing.',
      available: () => typeof window.TerrainJigsawUV?.setStagedGpuUploadEnabled === 'function',
      read: () => window.TerrainJigsawUV.snapshot().stagedUvGpuUploadEnabled,
      write: on => window.TerrainJigsawUV.setStagedGpuUploadEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'sliceTerrainFinalization', name: 'Slice terrain geometry finalization', on: true, benchmarkDefaultOn: true,
      desc: 'Pace large UV output buffer fills, bounds scans and detached spatial chunk construction. Off restores immediate finalization; publication stays atomic either way.',
      available: () => typeof window.TerrainRenderChunks?.setFinalizationSlicingEnabled === 'function',
      read: () => window.TerrainRenderChunks.preparationSnapshot().finalizationSlicingEnabled,
      write: on => window.TerrainRenderChunks.setFinalizationSlicingEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'sliceStreamedUv', name: 'Slice streamed terrain UV baking', on: true, benchmarkDefaultOn: true,
      desc: 'Spread ready ordinary grass UV graph construction and remapping over the existing wilderness chunk build budget. Off restores the immediate manual bake.',
      available: () => typeof window.TerrainJigsawUV?.setStagedEnabled === 'function',
      read: () => window.TerrainJigsawUV.snapshot().stagedUvEnabled,
      write: on => window.TerrainJigsawUV.setStagedEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'sliceRuntimeTerrain', name: 'Slice runtime terrain spatial planning', on: true, benchmarkDefaultOn: true,
      desc: 'Spread eligible runtime terrain triangle partitioning across frames. Initial scene, collision-owner and editor preparation stay immediate. Off restores synchronous planning.',
      available: () => typeof window.TerrainRenderChunks?.setRuntimeSlicingEnabled === 'function',
      read: () => window.TerrainRenderChunks.preparationSnapshot().runtimeSlicingEnabled,
      write: on => window.TerrainRenderChunks.setRuntimeSlicingEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'reusePropProxy', name: 'Reuse compatible prop render objects', on: true, benchmarkDefaultOn: true,
      desc: 'Keep the existing proxy and renderer cache identity when a valid ordinary-material group expands. Off replaces the proxy as before; retirement cleanup remains enabled.',
      available: () => typeof window.ZonePropRenderBatches?.setReuseProxyEnabled === 'function',
      read: () => window.ZonePropRenderBatches.snapshot().reuseProxyEnabled, write: on => window.ZonePropRenderBatches.setReuseProxyEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'denseWallBatches', name: 'Merge the Cloud Forest dense tree wall', on: true,
      desc: 'Shadewood wall chunks that are not fading are drawn as one instanced mesh per tree part instead of one per chunk.',
      available: () => typeof window.DenseForestWallBatches?.setEnabled === 'function',
      read: () => window.DenseForestWallBatches.snapshot?.().enabled, write: on => window.DenseForestWallBatches.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'staticWallMatrices', name: 'Cache static Cloud Forest wall matrix subtrees', on: false,
      desc: 'Experimental: skip the native child matrix walk for unchanged, producer-owned wall chunks. Independent of batching, visibility and outline settings.',
      available: () => typeof window.DenseForestWallBatches?.setStaticMatrixEnabled === 'function',
      read: () => window.DenseForestWallBatches.staticMatrixSnapshot().enabled,
      write: on => window.DenseForestWallBatches.setStaticMatrixEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'hiddenStaticMatrices', name: 'Skip matrix work for hidden static scenery', on: true,
      desc: 'Hidden wilderness chunk vegetation, wall chunks, path bricks and mesa tiers are not re-walked each frame (a full walk still runs every 30 frames).',
      available: () => typeof window.HiddenStaticMatrixSkip?.setEnabled === 'function',
      read: () => window.HiddenStaticMatrixSkip.snapshot().enabled, write: on => window.HiddenStaticMatrixSkip.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'denseWallLod', name: 'Lighter far Cloud Forest wall trees', on: true,
      desc: 'Wall trees 12+ tiles from the camera draw their roots, branches and vines with fewer rings and sides (same shapes, trunks and leaves). Needs the dense wall merge above.',
      available: () => typeof window.DenseForestWallBatches?.setLodEnabled === 'function',
      read: () => window.DenseForestWallBatches.snapshot?.().lodEnabled, write: on => window.DenseForestWallBatches.setLodEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'cropBillboardBatches', name: 'Instance crop billboards', on: true,
      desc: 'Planted crop sprites (farm fields and NPC plots) are drawn as one instanced mesh per crop texture instead of one draw per plant.',
      available: () => typeof window.CropBillboardBatches?.setEnabled === 'function',
      read: () => window.CropBillboardBatches.snapshot?.().enabled, write: on => window.CropBillboardBatches.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'farmTileBatches', name: 'Merge farm ground tiles', on: true,
      desc: 'Farm ground tiles, town NPC farm plots and the wall/roof/porch faces of authored houses are drawn as merged 8×8 batches.',
      available: () => typeof window.FarmTileRenderBatches?.setEnabled === 'function',
      read: () => window.FarmTileRenderBatches.snapshot?.().enabled, write: on => window.FarmTileRenderBatches.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'grassChunks', name: 'Chunk farm and town grass', on: true,
      desc: 'Grass billboards on the farm and in town are drawn as spatial chunks instead of one sprite group per tile.',
      available: () => typeof window.GrassBillboardRenderChunks?.setEnabled === 'function',
      read: () => window.GrassBillboardRenderChunks.enabled, write: on => window.GrassBillboardRenderChunks.setEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'identityTreeMatrices', name: 'Fast static tree matrices', on: true,
      desc: 'Copies the parent world matrix for identity-local generated tree leaves. Moved or animated parts use normal Three.js updates.',
      available: () => typeof window.FoliageGenerator?.setIdentityTreeMatrixFastPath === 'function',
      read: () => window.FoliageGenerator.identityTreeMatrixStats().enabled,
      write: on => window.FoliageGenerator.setIdentityTreeMatrixFastPath(on) },
    { group: 'Batching (fewer draw calls)', id: 'rainSheetMerge', name: 'Merge rain sheets', on: true,
      desc: 'All rain (or sleet) sheets are drawn as one object instead of up to 17. Blizzard snow is not merged.',
      available: () => typeof window.RainPlanes?.setMergeEnabled === 'function',
      read: () => window.RainPlanes.mergeEnabled(), write: on => window.RainPlanes.setMergeEnabled(on) },
    { group: 'Batching (fewer draw calls)', id: 'treeInstancing', name: 'Batch wilderness trees', on: true, ownsPersistence: true,
      desc: 'Procedural trees and bushes on camera are drawn as one batch per material instead of 3 to 5 separate objects per tree.',
      available: () => typeof window.WildernessTreeInstancer?.setEnabled === 'function',
      read: () => window.WildernessTreeInstancer.enabled?.(), write: (on, { persist = true } = {}) => window.WildernessTreeInstancer.setEnabled(on, { persist }) },
    { group: 'Batching (fewer draw calls)', id: 'fadingTreeBatching', name: 'Batch fading trees too', on: true, ownsPersistence: true,
      desc: 'With "Batch wilderness trees" on: half-faded trees are drawn in slices by distance instead of one object per part. Where two faded trees overlap, the blend can differ slightly.',
      available: () => typeof window.WildernessTreeInstancer?.setFadingEnabled === 'function',
      read: () => window.WildernessTreeInstancer.fadingEnabled(), write: (on, { persist = true } = {}) => window.WildernessTreeInstancer.setFadingEnabled(on, { persist }) },

    { group: 'Culling (skip what cannot be seen)', id: 'auxPassRootPrune', name: 'Skip static scenery in depth and outline passes', on: true,
      desc: 'The PNG-depth and outline passes skip terrain, wilderness chunks, the dense wall and batched scenery that hold nothing those passes draw, instead of walking them. Same pixels; fewer scene-graph visits.',
      available: () => typeof window.AuxPassRootPrune?.setEnabled === 'function',
      read: () => window.AuxPassRootPrune.isEnabled(), write: on => window.AuxPassRootPrune.setEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'portraitBackfaceSkip', name: 'Skip back-facing portrait cards', on: false, // Off pending device A/B: the exact skinned check cost about what it saved headless.
      desc: 'Each character\'s portrait card that faces away from the camera draws nothing (it is single-sided), so it is not sent to the GPU at all: about one draw per character per pass, same pixels. Skinned cards are proven back-facing triangle by triangle on the CPU, which costs about what it saves; A/B it here.',
      available: () => typeof window.PortraitBackfaceSkip?.setEnabled === 'function',
      read: () => window.PortraitBackfaceSkip.enabled, write: on => window.PortraitBackfaceSkip.setEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'brickLod', name: 'Lighter far brick walls and paths', on: true,
      desc: 'Brick walls and path chunks whose nearest brick is 14+ tiles away draw each brick as a 12-triangle block of the same size instead of 70 triangles.',
      available: () => typeof window.InstancedBrickLod?.setEnabled === 'function',
      read: () => window.InstancedBrickLod.enabled(), write: on => window.InstancedBrickLod.setEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'sceneScopedInstances', name: 'Index instanced geometry by active map', on: true,
      desc: 'Avoid scanning inactive maps during the instanced frustum cull and brick LOD. Live attachment and visibility remain authoritative.',
      available: () => typeof window.InstancedMeshBounds?.setSceneScopedEnabled === 'function',
      read: () => window.InstancedMeshBounds.snapshot().sceneScopedEnabled, write: on => window.InstancedMeshBounds.setSceneScopedEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'instancedViewCull', name: 'Cull off-camera instanced walls and grass', on: true,
      desc: 'Instanced walls, path bricks and grass outside the camera view are skipped.',
      available: () => typeof window.InstancedMeshViewCull?.setEnabled === 'function',
      read: () => window.InstancedMeshViewCull.enabled, write: on => window.InstancedMeshViewCull.setEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'wildernessDistanceCull', name: 'Cull far wilderness geometry', on: true,
      desc: 'Static wilderness geometry beyond the draw distance is skipped.',
      available: () => typeof window.WildernessDistanceCull?.setEnabled === 'function',
      read: () => window.WildernessDistanceCull.snapshot?.().enabled, write: on => window.WildernessDistanceCull.setEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'slushDistanceLimit', name: 'Limit Cloud Forest slush draw distance', on: true,
      desc: 'Coldmuck slush chunks farther than the slider (in tiles) from you and the camera are not drawn in the Cloud Forest, only while mist is active. Other zones and snow are unchanged.',
      available: () => typeof window.SlushDistanceLimit?.setEnabled === 'function',
      read: () => window.SlushDistanceLimit.isEnabled(), write: on => window.SlushDistanceLimit.setEnabled(on),
      slider: { min: 48, max: 128, step: 1, unit: ' tiles', get default() { return window.SlushDistanceLimit?.DEFAULT_DISTANCE_TILES ?? 64; },
        read: () => window.SlushDistanceLimit.getDistanceTiles(), write: value => window.SlushDistanceLimit.setDistanceTiles(value) } },
    { group: 'Culling (skip what cannot be seen)', id: 'predictiveSlushDistance', name: 'Predict static slush distance decisions', on: false,
      desc: 'Reuse a proven distance decision until actual player or camera movement expires it. Static slush only; unknown roots fall back.',
      available: () => typeof window.SlushDistanceLimit?.setPredictiveEnabled === 'function',
      read: () => window.SlushDistanceLimit.snapshot().predictiveEnabled, write: on => window.SlushDistanceLimit.setPredictiveEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'lungeChunkPriority', name: 'Prioritize chunks along attack movement', on: true, benchmarkDefaultOn: true,
      desc: 'Reorder already queued terrain work using the current character\'s actual remaining lunge. No extra chunks or build budget.',
      available: () => typeof window.WildernessChunks?.setLungePriorityEnabled === 'function',
      read: () => window.WildernessChunks.isLungePriorityEnabled(), write: on => window.WildernessChunks.setLungePriorityEnabled(on) },
    { group: 'Culling (skip what cannot be seen)', id: 'hideFadedTrees', name: 'Skip fully faded trees', on: true,
      desc: 'Trees the corridor-edge fade has taken to invisible are not drawn (they only drew depth ghosts).',
      available: () => typeof window.ZoneVegetationCull?.setHideFadedOut === 'function',
      read: () => window.ZoneVegetationCull.snapshot?.().hideFadedOut, write: on => window.ZoneVegetationCull.setHideFadedOut(on) },

    { group: 'Held items and x-ray replays', id: 'opaqueWaterNoReplays', name: 'Disable water / slush replays', on: true,
      applyDefaultAtStartup: true, benchmarkDefaultOn: true, // Game settings own the startup default; standalone replay tests keep the original renderer contract.
      desc: 'Performance mode: no held-item, actor X-ray or wet tint replays. Water and slush are opaque unless "Clear water / slush without replays" is on. Swimming height is independent of this switch. Restores your other replay settings when off.',
      available: () => typeof held()?.setOpaqueWaterNoReplays === 'function',
      read: () => held()?.isOpaqueWaterNoReplays(), write: on => held().setOpaqueWaterNoReplays(on) },
    { group: 'Held items and x-ray replays', id: 'clearWaterNoReplays', name: 'Clear water / slush without replays', on: true,
      applyDefaultAtStartup: true, benchmarkDefaultOn: true,
      desc: 'Only acts while "Disable water / slush replays" is on: see-through water and slush drawn after the characters. Off makes them opaque.',
      available: () => typeof held()?.setClearWaterNoReplays === 'function',
      read: () => held()?.isClearWaterNoReplays(), write: on => held().setClearWaterNoReplays(on) },
    { group: 'Held items and x-ray replays', id: 'waterOnlyBranchPrune', name: 'Skip unrelated branches in water-only replays', on: true,
      desc: 'Reduces scene traversal during portrait-only water tint. Keeps all water depth passes; complex custom render hooks fall back automatically.',
      available: () => typeof held()?.setWaterOnlyBranchPruneEnabled === 'function',
      read: () => heldSnap().waterOnlyBranchPruneEnabled, write: on => held().setWaterOnlyBranchPruneEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'portraitWaterTint', name: 'Submerged portrait tint', on: true,
      desc: 'Off skips the separate water-color replay for submerged portraits; normal water and held-gear tint remain. Uses the existing X-ray hierarchy rule.', ownsPersistence: true,
      available: () => typeof window.XrayHierarchy?.set === 'function',
      read: () => window.XrayHierarchy.get('portrait.waterTint') !== 'off',
      write: on => window.XrayHierarchy.set('portrait.waterTint', on ? 'wet-tile' : 'off') },
    { group: 'Held items and x-ray replays', id: 'replayStaticRootPrune', name: 'Skip static scenery in held-gear and water redraws', on: true,
      desc: 'The redraws that only draw held gear or water skip terrain, wilderness chunks, the dense wall and batched scenery instead of walking them. Same pixels; fewer scene-graph visits.',
      available: () => typeof held()?.setReplayStaticRootPruneEnabled === 'function',
      read: () => heldSnap().replayStaticRootPruneEnabled, write: on => held().setReplayStaticRootPruneEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'slushSinglePass', name: 'Combine flat slush tint and depth', on: true, benchmarkDefaultOn: true, // Retain A/B coverage after promotion.
      desc: 'Draw level Coldmuck slush once where the renderer can prove eligibility. Slopes, mixed water and uncertain geometry use the original passes. Disable to compare with legacy rendering.',
      available: () => typeof held()?.setSlushSinglePassEnabled === 'function',
      read: () => heldSnap().slushSinglePassEnabled, write: on => held().setSlushSinglePassEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'mixedWaterPrune', name: 'Skip unrelated branches in mixed water replays', on: false,
      desc: 'Experimental: reuse one selective visibility transaction for the final two water submissions when gear is also replayed.',
      available: () => typeof held()?.setMixedWaterBranchPruneEnabled === 'function',
      read: () => heldSnap().mixedWaterBranchPruneEnabled, write: on => held().setMixedWaterBranchPruneEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'replayRegistryMemo', name: 'Share held replay registry ancestry checks', on: false,
      desc: 'Experimental: reuse ancestor visibility and front portrait classification between adjacent registry reads, never across native draws.',
      available: () => typeof held()?.setReplayRegistryMemoEnabled === 'function',
      read: () => heldSnap().replayRegistryMemoEnabled, write: on => held().setReplayRegistryMemoEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'slowClassificationFallback', name: 'Less frequent held-object classification scans', on: false,
      desc: 'Experimental: full repair scans every 3 seconds instead of 750 ms. Newly attached and explicitly invalidated objects still classify immediately before rendering.',
      available: () => typeof held()?.setSlowClassificationFallbackEnabled === 'function',
      read: () => heldSnap().slowClassificationFallbackEnabled, write: on => held().setSlowClassificationFallbackEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'localReplayRing', name: 'X-ray only around the player', on: true,
      desc: 'Only actors on your tile or its eight neighbors receive selective X-ray and water tint replays. Off restores the old range.',
      available: () => typeof held()?.setLocalReplayRingEnabled === 'function',
      read: () => heldSnap().localReplayRingEnabled, write: on => held().setLocalReplayRingEnabled(on) },
    { group: 'Look (costly effects)', id: 'realTimeShadows', name: 'Real-time cast shadows', on: false,
      desc: 'Off skips all shadow-map rendering. Ordinary lighting and authored shadow art remain.',
      available: () => typeof window.ShadowMapRefreshThrottle?.setShadowRenderingEnabled === 'function',
      read: () => window.ShadowMapRefreshThrottle.snapshot().shadowRenderingEnabled,
      write: on => window.ShadowMapRefreshThrottle.setShadowRenderingEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'replayScissor', name: 'Scissor the x-ray replays', on: true,
      desc: 'Held-item and x-ray redraws are clipped to the screen area around the characters instead of the whole screen.',
      available: () => typeof held()?.setReplayScissorEnabled === 'function',
      read: () => heldSnap().replayScissorEnabled, write: on => held().setReplayScissorEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'replayCull', name: 'Cull outside the replay scissor', on: true,
      desc: 'Objects that cannot touch the clipped replay area are not resubmitted.',
      available: () => typeof held()?.setReplayCullEnabled === 'function',
      read: () => heldSnap().replayCullEnabled, write: on => held().setReplayCullEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'skinnedScissor', name: 'Bound skinned bodies', on: true,
      desc: 'Neck-rigged character bodies get a real scissor box instead of forcing a full-screen replay.',
      available: () => typeof held()?.setSkinnedScissorEnabled === 'function',
      read: () => heldSnap().skinnedScissorEnabled, write: on => held().setSkinnedScissorEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'autoInertReplay', name: 'Skip depth-inert effects in replays', on: true,
      desc: 'Sun, moon and glow sprites and additive fire or smoke are not resubmitted to the colourless replays.',
      available: () => typeof held()?.setAutoInertReplayEnabled === 'function',
      read: () => heldSnap().autoInertReplayEnabled, write: on => held().setAutoInertReplayEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'colorOnlyDepthSkip', name: 'Skip colour-only gear effects in depth passes', on: true,
      desc: 'Weapon glows that write neither depth nor stencil are left out of depth-only replay draws.',
      available: () => typeof held()?.setColorOnlyDepthSkipEnabled === 'function',
      read: () => heldSnap().colorOnlyDepthSkipEnabled, write: on => held().setColorOnlyDepthSkipEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'gearParticlesOnce', name: 'Draw gear particles once', on: true,
      desc: 'Enchantment motes and weapon fire are drawn once, with their gear, instead of in the base pass and every replay group.',
      available: () => typeof held()?.setGearParticlesOnceEnabled === 'function',
      read: () => heldSnap().gearParticlesOnceEnabled, write: on => held().setGearParticlesOnceEnabled(on) },
    { group: 'Held items and x-ray replays', id: 'npcWeaponsBasePass', name: 'NPC and enemy weapons in the base pass', on: true,
      desc: 'Other characters\' weapons and tools are drawn with their bearer instead of in an extra x-ray redraw (about 11 ms faster near a camp on a GTX 1060). They are fogged by mist like their bearer and no longer show through grass. Off: every weapon x-rays, as before.',
      available: () => typeof held()?.setHeldOwnerLinkEnabled === 'function' && typeof held()?.setOtherWeaponXrayLimit === 'function',
      read: () => heldSnap().heldOwnerLinkEnabled === true && heldSnap().otherWeaponXrayLimit === 0,
      write: on => { held().setHeldOwnerLinkEnabled(on); held().setOtherWeaponXrayLimit(on ? 0 : Infinity); } },

    { group: 'Characters', id: 'leanDualWieldSync', name: 'Lean dual-wield weapon sync', on: true,
      desc: 'Weapon copies held for dual wield (and the invisible offhand copy armed NPCs hold at idle) are re-posed once per hand solve and recomputed once, instead of three times per hand. Off: the old full sync.',
      available: () => typeof window.HobunjiDualWieldWeaponVisuals?.setLeanSyncEnabled === 'function',
      read: () => window.HobunjiDualWieldWeaponVisuals.leanSyncEnabled?.(), write: on => window.HobunjiDualWieldWeaponVisuals.setLeanSyncEnabled(on) },

    { group: 'Game loop', id: 'wheelListCrossFrame', name: 'Reuse the item wheel list across frames', on: true,
      desc: 'The item wheel\'s list of usable stacks is rebuilt only when the inventory, held item or item data change (and at least twice a second), instead of every frame. Off: rebuilt every frame.',
      available: () => typeof window.InventoryWheelList?.setCrossFrameEnabled === 'function',
      read: () => window.InventoryWheelList.crossFrameEnabled?.(), write: on => window.InventoryWheelList.setCrossFrameEnabled(on) },

    { group: 'Game loop', id: 'denStateMemo', name: 'Reuse den collision within a game-loop tick', on: true,
      desc: 'Creature pathfinding looks up each animal den\'s collision shape once per game-loop tick (one burst of tile checks) instead of once per tile it checks. Moving or editing a den still applies immediately. Off: looked up for every tile.',
      available: () => typeof window.GridTileAccessors?.setDenStateMemoEnabled === 'function',
      read: () => window.GridTileAccessors.denStateMemoEnabled?.(), write: on => window.GridTileAccessors.setDenStateMemoEnabled(on) },

    { group: 'Game loop', id: 'denIndex', name: 'Index animal dens for collision', on: true,
      desc: 'Collision checks (player movement, creature pathfinding) only test dens near the tile instead of every den in the zone. Off: every den is tested.',
      available: () => typeof window.GridTileAccessors?.setDenIndexEnabled === 'function',
      read: () => window.GridTileAccessors.denIndexEnabled?.(), write: on => window.GridTileAccessors.setDenIndexEnabled(on) },

    { group: 'Frame', id: 'adaptiveRenderQuality', name: 'Adaptive render quality', on: true,
      desc: 'While the frame rate stays under about 24 fps, temporarily turns off animal X-ray replays, then the player\'s X-ray, and brings them back when there is headroom. Depth outlines are never changed. An ineffective reduction is reverted at once. Your own Settings choices are never overwritten.',
      available: () => typeof window.RenderQualityGovernor?.setEnabled === 'function',
      read: () => window.RenderQualityGovernor.isEnabled(), write: on => window.RenderQualityGovernor.setEnabled(on) },
    { group: 'Frame', id: 'frameScopedHooks', name: 'Frame-scoped render hooks', on: true,
      desc: 'Per-frame visual fix-ups apply once per frame instead of around every render call.',
      available: () => typeof hooks()?.setFrameScopeEnabled === 'function',
      read: () => hooks().getDebug?.()?.frameScopeEnabled, write: on => hooks().setFrameScopeEnabled(on) },

    { group: 'Look (costly effects)', id: 'facetedRocks', name: 'Faceted ore rocks', on: true, ownsPersistence: true,
      desc: 'Low-poly ore rocks with the stretched rock PNG on each face. Off restores the older round mounds in areas built after the change.',
      available: () => typeof window.FacetedRocks?.setEnabled === 'function',
      read: () => window.FacetedRocks.enabled?.(), write: on => window.FacetedRocks.setEnabled(on) },
    { group: 'Look (costly effects)', id: 'rainSheets', name: 'Rain and snow sheets', on: true,
      desc: 'Off hides the falling rain or blizzard planes while drawing (weather itself is unchanged).',
      available: () => typeof hooks()?.register === 'function', read: rainHider.read, write: rainHider.write },
    { group: 'Look (costly effects)', id: 'skyClouds', name: 'Sky cloud layers', on: true,
      desc: 'Off hides the sky dome\'s cloud layers while drawing.',
      available: () => typeof hooks()?.register === 'function', read: cloudHider.read, write: cloudHider.write },
  ];
  // These switches share render preferences but appear in the regular Performance section.
  const actorXrayToggles = ['animals', 'enemies', 'player'].map(group => ({
    id: 'xray-' + group,
    group: 'Performance',
    name: 'X-ray for ' + (group === 'player' ? 'the player' : group === 'enemies' ? 'NPCs and enemies' : group),
    get on() { return held()?.actorXrayDefaults?.[group] ?? (group !== 'enemies'); },
    input: 'settingActorXray-' + group,
    available: () => typeof held()?.setActorXrayEnabled === 'function',
    read: () => held().getActorXrayEnabled(group),
    write: on => held().setActorXrayEnabled(group, on),
  }));
  const settingsToggles = [...TOGGLES, ...actorXrayToggles]; // Shared persistence, live updates and defaults.
  const byId = new Map(settingsToggles.map(t => [t.id, t]));

  // Benchmark the same runtime owners as Settings, without writing preferences.
  // A strict live read (not the stored fallback) catches rejected/no-op switches.
  function benchmarkOptIns() {
    return settingsToggles.filter(t => t.on === false || t.benchmarkDefaultOn === true).map(t => ({
      id: t.id, name: t.name, available: t.available,
      read() { heldMemo = null; return t.read(); },
      write(on) { t.write(on, { persist: false }); heldMemo = null; },
    }));
  }

  function loadStored() {
    try { const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; }
    catch (_) { return {}; }
  }
  function saveStored(stored) {
    try {
      if (Object.keys(stored).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
      else localStorage.removeItem(STORAGE_KEY);
    } catch (_) { /* Private mode / blocked storage: the choice lasts for this session. */ }
  }

  function get(id) {
    const toggle = byId.get(id);
    if (!toggle || !toggle.available()) return null;
    let value;
    try { value = toggle.read(); } catch (_) { value = undefined; }
    if (typeof value === 'boolean') return value;
    const stored = loadStored();
    return typeof stored[id] === 'boolean' ? stored[id] : toggle.on;
  }

  function set(id, on) {
    const toggle = byId.get(id);
    if (!toggle || !toggle.available()) return null;
    on = on !== false;
    toggle.write(on);
    heldMemo = null; // Read back the value the owner actually kept.
    if (!toggle.ownsPersistence) {
      const stored = loadStored();
      if (on === toggle.on) delete stored[id]; else stored[id] = on; // Defaults are not pinned: a later default change still reaches this device.
      saveStored(stored);
    }
    const input = document.getElementById(inputId(id));
    if (input) input.checked = get(id) === true;
    return get(id);
  }

  // Optional numeric companion of a toggle (toggle.slider), stored as '<id>:value'.
  function getSliderValue(id) {
    const slider = byId.get(id)?.slider;
    if (!slider || !byId.get(id).available()) return null;
    try { const value = Number(slider.read()); if (Number.isFinite(value)) return value; } catch (_) {}
    return slider.default;
  }
  function setSliderValue(id, value) {
    const toggle = byId.get(id), slider = toggle?.slider;
    if (!slider || !toggle.available() || !Number.isFinite(Number(value))) return null;
    slider.write(Number(value));
    const actual = getSliderValue(id);
    const stored = loadStored();
    if (actual === slider.default) delete stored[id + ':value']; else stored[id + ':value'] = actual;
    saveStored(stored);
    refreshInputs();
    return actual;
  }

  function setGeneratedOutlineMode(mode) {
    const owner = window.WorldRenderPipeline;
    if (!owner?.setGeneratedOutlineMode || !['shell','screen','none'].includes(mode)) return null;
    const actual = owner.setGeneratedOutlineMode(mode);
    const stored = loadStored();
    if (actual === (owner.defaultGeneratedOutlineMode || 'screen')) delete stored.generatedOutlineMode; else stored.generatedOutlineMode = actual;
    saveStored(stored);
    refreshInputs();
    return actual;
  }

  function applyStored() {
    const stored = loadStored();
    for (const toggle of settingsToggles) {
      if (!toggle.applyDefaultAtStartup || typeof stored[toggle.id] === 'boolean' || !toggle.available()) continue;
      try { toggle.write(toggle.on); } catch (error) { window.__farmLog?.(`[RenderOptimizationSettings] ${toggle.id}: ${error?.message || error}`, 'warn'); }
    }
    if (['shell','screen','none'].includes(stored.generatedOutlineMode)) window.WorldRenderPipeline?.setGeneratedOutlineMode?.(stored.generatedOutlineMode);
    for (const [key, value] of Object.entries(stored)) {
      const slider = key.endsWith(':value') ? byId.get(key.slice(0, -6)) : null;
      if (!slider?.slider || !Number.isFinite(value) || !slider.available()) continue;
      try { slider.slider.write(value); } catch (error) { window.__farmLog?.(`[RenderOptimizationSettings] ${key}: ${error?.message || error}`, 'warn'); }
    }
    for (const [id, on] of Object.entries(stored)) {
      const toggle = byId.get(id);
      if (!toggle || toggle.ownsPersistence || typeof on !== 'boolean' || !toggle.available()) continue;
      try { toggle.write(on); } catch (error) { window.__farmLog?.(`[RenderOptimizationSettings] ${id}: ${error?.message || error}`, 'warn'); }
    }
    refreshInputs();
  }

  function reset() {
    window.WorldRenderPipeline?.setGeneratedOutlineMode?.(window.WorldRenderPipeline.defaultGeneratedOutlineMode || 'screen');
    for (const toggle of settingsToggles) if (toggle.available() && get(toggle.id) !== toggle.on) set(toggle.id, toggle.on);
    for (const toggle of settingsToggles) if (toggle.slider && toggle.available()) toggle.slider.write(toggle.slider.default);
    saveStored({});
    refreshInputs();
  }

  const inputId = id => byId.get(id)?.input || 'settingRenderOpt_' + id;
  function refreshInputs() {
    const outlineSelect = document.getElementById('settingRenderOpt_generatedOutlineMode');
    const outlineMode = window.WorldRenderPipeline?.getGeneratedOutlineMode?.();
    if (outlineSelect && outlineMode && outlineSelect.value !== outlineMode) outlineSelect.value = outlineMode;
    for (const toggle of settingsToggles) {
      const input = document.getElementById(inputId(toggle.id));
      if (input) input.checked = get(toggle.id) === true;
      if (!toggle.slider) continue;
      const range = document.getElementById(inputId(toggle.id) + '_value');
      const value = getSliderValue(toggle.id);
      if (range && value != null && document.activeElement !== range) range.value = String(value);
      const label = document.getElementById(inputId(toggle.id) + '_valueText');
      if (label && value != null) label.textContent = value + (toggle.slider.unit || '');
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function installSection() {
    if (document.getElementById(SECTION_ID)) return true;
    const after = document.getElementById('settingsSection8'); // Performance.
    const pane = after?.parentElement || document.querySelector('.settings-pane');
    if (!pane) return false;
    const section = el('div');
    section.id = SECTION_ID;
    section.setAttribute('data-ctrl-subtab', '');
    section.setAttribute('data-dev-only', '');
    section.setAttribute('aria-label', 'Render optimizations (perf testing) Set to Defaults');
    const title = el('div', 'settings-section-title');
    title.style.cssText = 'margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:8px';
    const resetButton = el('button', null, 'Set to Defaults');
    resetButton.type = 'button';
    resetButton.id = 'settingRenderOptResetDefaults';
    resetButton.style.cssText = 'font-size:11px;padding:3px 9px;background:rgba(106,167,255,.14);border:1px solid rgba(106,167,255,.35);border-radius:6px;color:#9bc2ff;cursor:pointer;white-space:nowrap';
    resetButton.addEventListener('click', event => { event.preventDefault(); reset(); });
    title.append(el('span', null, 'Render optimizations (perf testing)'), resetButton);
    section.appendChild(title);
    const intro = el('div', 'settings-desc', 'Every render optimisation, switchable for A/B testing on this device. On is how the game ships unless noted; choices are remembered on this device. The Render A/B benchmark (Dev Tools) times the main ones against each other.');
    intro.style.margin = '0 0 6px';
    section.appendChild(intro);
    if (window.WorldRenderPipeline?.setGeneratedOutlineMode) {
      const row = el('label', 'settings-row');
      const label = el('div', 'settings-label');
      label.append(el('div','settings-name','Generated outlines'), el('div','settings-desc','Keep master Outlines on. Screen-space uses visible curved-object depth; None keeps the composite and painterly without generated shell ink.'));
      const select = el('select');
      select.id = 'settingRenderOpt_generatedOutlineMode';
      select.style.cssText = 'max-width:45%;background:rgba(255,255,255,.06);border:1px solid var(--border-bright);color:var(--text);align-self:center';
      for (const [value, name] of [['shell','Shell (original)'],['screen','Screen-space depth (default)'],['none','None']]) {
        const option = el('option',null,name); option.value = value; select.appendChild(option);
      }
      select.value = window.WorldRenderPipeline.getGeneratedOutlineMode();
      select.addEventListener('change', () => setGeneratedOutlineMode(select.value));
      row.append(label,select); section.appendChild(row);
    }
    let group = null;
    for (const toggle of TOGGLES) {
      if (!toggle.available()) continue;
      if (toggle.group !== group) {
        group = toggle.group;
        const heading = el('div', 'settings-desc', group);
        heading.style.cssText = 'margin:10px 0 2px;font-weight:700;text-transform:uppercase;letter-spacing:.3px;opacity:.75';
        section.appendChild(heading);
      }
      const row = el('label', 'settings-row');
      const label = el('div', 'settings-label');
      label.append(el('div', 'settings-name', toggle.name + (toggle.on ? '' : ' (off by default)')), el('div', 'settings-desc', toggle.desc));
      const switchWrap = el('span', 'settings-toggle');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.id = inputId(toggle.id);
      input.checked = get(toggle.id) === true;
      input.addEventListener('change', () => set(toggle.id, input.checked));
      switchWrap.append(input, el('span', 'toggle-slider'));
      row.append(label, switchWrap);
      section.appendChild(row);
      if (toggle.slider) {
        const sliderRow = el('label', 'settings-row');
        const sliderLabel = el('div', 'settings-label');
        sliderLabel.append(el('div', 'settings-name', 'Distance'), el('div', 'settings-desc', 'Default ' + toggle.slider.default + (toggle.slider.unit || '') + '.'));
        const wrap = el('div');
        wrap.style.cssText = 'display:flex;align-items:center;gap:8px';
        const range = document.createElement('input');
        range.type = 'range';
        range.id = inputId(toggle.id) + '_value';
        range.min = String(toggle.slider.min); range.max = String(toggle.slider.max); range.step = String(toggle.slider.step || 1);
        range.style.alignSelf = 'center';
        const value = getSliderValue(toggle.id);
        range.value = String(value);
        const valueText = el('span', 'settings-slider-value', value + (toggle.slider.unit || ''));
        valueText.id = inputId(toggle.id) + '_valueText';
        range.addEventListener('input', () => { valueText.textContent = range.value + (toggle.slider.unit || ''); toggle.slider.write(Number(range.value)); });
        range.addEventListener('change', () => setSliderValue(toggle.id, Number(range.value)));
        wrap.append(range, valueText);
        sliderRow.append(sliderLabel, wrap);
        section.appendChild(sliderRow);
      }
    }
    if (after) after.insertAdjacentElement('afterend', section);
    else pane.appendChild(section);
    return true;
  }

  function installActorXrayInputs() {
    for (const toggle of actorXrayToggles) {
      const input = document.getElementById(toggle.input); // Existing Settings checkbox markup supports controller navigation.
      if (!input || !toggle.available()) continue;
      input.checked = get(toggle.id) === true;
      input.addEventListener('change', () => set(toggle.id, input.checked));
    }
  }

  applyStored();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installActorXrayInputs, { once: true });
  else installActorXrayInputs();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installSection, { once: true });
  else installSection();
  window.addEventListener?.('load', applyStored, { once: true }); // Again after game.js and its init() calls.
  // The benchmark and console calls change the same switches: show live values whenever Settings is looked at.
  let refreshedAt = -Infinity;
  const refreshSoon = event => {
    if (!event.target?.closest?.('#' + SECTION_ID) || performance.now() - refreshedAt < 500) return;
    refreshedAt = performance.now();
    heldMemo = null;
    refreshInputs();
  };
  document.addEventListener?.('focusin', refreshSoon);
  document.addEventListener?.('pointerover', refreshSoon, { passive: true });

  window.RenderOptimizationSettings = Object.freeze({
    STORAGE_KEY,
    list: () => settingsToggles.filter(t => t.available()).map(t => ({ id: t.id, group: t.group, name: t.name, default: t.on, value: get(t.id) })),
    get,
    set,
    benchmarkOptIns,
    getSliderValue,
    setSliderValue,
    reset,
    setGeneratedOutlineMode,
    applyStored,
    refresh: refreshInputs,
  });
})();
