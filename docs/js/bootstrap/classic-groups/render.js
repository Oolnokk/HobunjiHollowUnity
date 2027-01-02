(() => {
  'use strict';
  // render: classic scripts in their original parser execution order. Add modules here, not in index.html.
  const scriptUrls = [
    "js/npc-view-frustum-cull.js?v=20261206h27533dd",
    "js/instanced-mesh-view-cull.js?v=20261125sceneRegistry1",
    "js/instanced-brick-lod.js?v=20261125sceneRegistry1", // Render scope: far default-brick meshes draw an octant-hull brick (world-render-pipeline.js).
    "js/grass-billboard-render-chunks.js?v=20261201coldmuckGround2",
    "js/occlusion-queries.js?v=20261206devloss1", // Renderer-neutral GPU occlusion queries for actor-render-occlusion.js and distant-scenery-view-cull.js.
    "js/actor-render-occlusion.js?v=20261206occlusion1",
    "js/outline-composite-material.js?v=20261225hcbce1a6",
    "js/sky-dome-node-materials.js?v=20261205skyTsl1", // TSL sky/cloud materials sky-dome.js uses under WebGPURenderer.
    "js/grass-billboard-node-materials.js?v=20261205nodeParity2", // TSL grass/weed billboards vegetation-crop-rendering.js uses under WebGPURenderer.
    "js/outline-node-materials.js?v=20261225ha80cb6f", // TSL shell/target/material-ID outline overrides under WebGPURenderer (world-render-pipeline.js, outline-render-performance.js).
    "js/character-visuals.js?v=20270101h2fd6f7b", // Character enumeration + visual capability table; game.js registers the provider.
    "js/portrait-backface-skip.js?v=20261213backface1", // Render scope: back-facing portrait/body cards are not submitted (world-render-pipeline.js).
    "js/character-held-tools.js?v=20270101h4a89bf0", // Held tool/weapon planes for any character; game.js calls init() in its tool section.
    "js/aux-pass-root-prune.js?v=20261229he596081", // Hides static scenery roots for the PNG-depth/outline passes only; called by world-render-pipeline.js.
    "js/world-render-pipeline.js?v=20270102h8ccc052", // Pass order, outline materials/targets and render scopes; game.js calls init() after its camera exists.
    "js/render-ab-benchmark.js?v=20261226h7369df1", // On-device A/B: frame-scoped render hooks on vs off (Settings → Dev Tools).
    "js/base-cost-ab.js?v=20261212hbc04fa7", // On-device base-cost A/B: one part of the frame off at a time (menu → Debug → ⏱ Base cost A/B).
    "js/shadow-map-refresh-throttle.js?v=20261124localReplay3",
    "js/farm-tile-render-batches.js?v=20261208hitchDeep2",
    "js/crop-billboard-batches.js?v=20261211h23958a1", // Frame render hook: crop billboard planes drawn as one InstancedMesh per texture/state.
    "js/zone-prop-render-batches.js?v=20270102h3a7c600",
    "js/engraving-render-batches.js?v=20270102engrave1", // Render scope: one pillar's engravings drawn as one mesh (world-render-pipeline.js).
    "js/wilderness-distance-cull.js?v=20261226h4b6a794", // Loaded before game.js; scope begins after static prop batching.
    "js/slush-distance-limit.js?v=20261209movementReconcile1", // Render scope: far Cloud Forest slush chunks are hidden for the world render (world-render-pipeline.js).
    "js/zone-tree-fade.js?v=20270102h5718c50",
    "js/zone-vegetation-cull.js?v=20261225hb13326d", // Wilderness vegetation corridor cull; game.js calls init() and tick(dt).
    "js/wilderness-tree-instancer.js?v=20270102ha22ebb7", // Render scope: drawn, non-fading procedural trees as InstancedMeshes (world-render-pipeline.js).
    "js/dense-forest-wall-batches.js?v=20261226hd67bd3f", // Render scope: Cloud Forest dense wall chunk parts merged across chunks (world-render-pipeline.js).
    "js/hidden-static-matrix-skip.js?v=20261227hf745d79", // Render hook: hidden static scenery subtrees skip the per-render matrix walk.
    "js/shoulder-pet-attachment-runtime.js?v=20261230h3068fa7", // Shared pin solver, before game.js starts.
    "js/stowed-torch-fire.js?v=20261128jugAudit2", // Shared layer-effects adapter owns stowed PNG, tint, wick and particles.
    "js/adventuring-torch-belt.js?v=20261129jarBeltParity2", // Stowed belt sprite and 30-second live torch timeout before game.js starts.
    "js/render-quality-governor.js?v=20261231h63974a8", // Lowers/restores eligible X-ray replays from the measured frame interval; never changes outlines; after the pipeline and held-replay owners it drives.
    "js/render-optimization-settings.js?v=20270102h32aa332" // Settings → Render optimizations: a persisted toggle per render switch; last, after every owner.
]; // Versioned game modules owned by this group.
  if (document.readyState !== 'loading') throw new Error('Classic script group must run during parsing');
  // A single write guarantees blocking, ordered execution before the next source index.html tag.
  document.write(scriptUrls.map(src => '<script src="' + src.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"><\/script>').join('\n'));
})();
