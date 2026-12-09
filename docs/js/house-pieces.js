(() => {
  'use strict';

  // Parser-time entrypoint for the modular-house feature. The stable house
  // architecture core stays separate from optional terrain/elevation glue,
  // while the farm-buildings manifest owns this bootstrap's cache versions.
  const current = document.currentScript;
  const baseUrl = current?.src ? new URL('.', current.src) : new URL('js/', document.baseURI);
  const naturalSurfaceUvVersion = current?.src ? (new URL(current.src).searchParams.get('surfaceUv') || '20261209terrainOwnerReport1') : '20261209terrainOwnerReport1'; // Used by the natural rock/cliff UV stack below; decoupled from this bootstrap's own v= cache key so unrelated loader changes cannot invalidate the tightly-coupled surface generation.
  window.HobunjiNaturalSurfaceUvLoaderVersion = naturalSurfaceUvVersion; // Used by Pixel Probe diagnostics to show which coherent natural-surface script generation actually loaded on-device.
  const naturalSurfaceScript = (file) => `${file}?v=${encodeURIComponent(naturalSurfaceUvVersion)}`; // Used only by the tightly-coupled natural-surface UV modules so stale child scripts cannot mix generations.
  const scripts = [
    ['SurfaceTint', 'surface-tint.js?v=20261205he084ea6'],
    ['NaturalSurfaceMaterialConfig', '../config/natural-surface-materials.js?v=20261027h1fb8ced'],
    ['NaturalSurfaceTextureReady', 'natural-surface-texture-ready.js?v=20260915perf1'],
    ['NaturalSurfaceMaterials', 'natural-surface-materials.js?v=20261027h1fb8ced'],
    ['WildernessTerrainCleanupConfig', '../config/wilderness-terrain-cleanup.js?v=20260812a'],
    ['WildernessTerrainCleanup', 'wilderness-terrain-cleanup.js?v=20261203h8970581'],
    ['NaturalSurfaceRuntimeFixes', 'natural-surface-runtime-fixes.js?v=20261120h703e565'],
    // Uses the Furniture + Avatar Author's shared-edge/adjacent-normal surface recognition before mapping one complete PNG square onto each detected natural terrain surface.
    ['HobunjiSurfaceStretchUV', naturalSurfaceScript('surface-stretch-uv-furniture.js')],
    // Adds a black-only protected-band sampler to wilderness waterways and the permanent town river; waterfall curtains unfold as surface tiles in the same wilderness mapping domain.
    ['WaterBodyOutlineOverlay', 'water-body-outline-overlay.js?v=20261205hc15fcbd'],
    // A gradual 24° face chain may walk over a rounded ridge, so split upward terrain from cliff-facing triangles before the final side-only unwrap.
    ['NaturalSurfaceCliffRidgeIsolation', naturalSurfaceScript('natural-surface-cliff-ridge-isolation.js')],
    // Used after every older natural-surface/runtime wrapper so flat fallback textures self-heal and legacy cliff UV repair cannot remain authoritative.
    ['NaturalSurfaceStretchRuntime', naturalSurfaceScript('natural-surface-stretch-runtime.js')],
    // Natural rocks/cliffs have their own authoritative UV mapper now; keep Terrain Jigsaw from cloning/reinterpreting those finished UVs.
    ['NaturalSurfaceJigsawExclusion', naturalSurfaceScript('natural-surface-jigsaw-exclusion.js')],
    // Faceted masonry keeps its authored texture-edge treatment and skips the general shell-outline pass; rounded meshes remain eligible for shells.
    ['FacetedStructureShellReduction', 'faceted-structure-shell-reduction.js?v=20260905a'],
    ['StructurePreload', 'structure-preload.js?v=20260812a'],
    // Shared distance-hysteresis/tick-rate-accumulator math reused by the two LOD modules below and by game.js's NPC walker distance LOD -- must load before both.
    ['EntityDistanceLod', 'entity-distance-lod.js?v=20260919b'],
    // View-direction counterpart: hostile leg/hand procedural animation pauses while the actor is behind or beside the camera.
    ['OffscreenRigLod', 'offscreen-rig-lod.js?v=20261114h5c6d7be'],
    // Whole-NPC camera broad-phase: temporarily hides off-view visual rigs
    // across every color/depth/outline pass without pausing walker simulation.
    ['NpcViewFrustumCull', 'npc-view-frustum-cull.js?v=20261206h27533dd'],
    ['WildernessSimulationLOD', 'wilderness-simulation-lod.js?v=20261206h50a57ad'],
    // Wildlife's own visibility/render-cost LOD (distance-hidden avatar/shadow/ring HUD), sibling to the bandit-sleep LOD just above.
    ['WildlifeVisualLod', 'wildlife-visual-lod.js?v=20261206hbd1bbbc'],
    // Adds the Harlyao-zone second darkness pass, then re-clears lantern/furniture-light masks. Terror later supplies the cached stack darkness/radius modifiers read by this adapter.
    ['HarlyaoNightMarchAtmosphere', 'harlyao-night-march-atmosphere.js?v=20261127lightContinuity'],
    // Reusable solid-color translucent/emissive character treatment plus one cheap WeatherFX lantern-style glow provider per formation/object group.
    ['Ghostify', 'ghostify.js?v=20261205heb565f7'],
    // Commander-led Harlyao simulation: persistent offscreen positions, regrouping followers, and individual distance-based promotion to native humanoid travel.
    ['HarlyaoNightMarch', 'harlyao-night-march-runtime.js?v=20261204marchAudit3'],
    // Porakaneki temporary locales can clear ordinary procedural shrub/rock clutter and relax only their own placement margins when dense wilderness would otherwise prevent any camp from existing.
    ['PorakanekiCampPlacementPolicy', 'porakaneki-camp-placement-policy.js?v=20261122boulderFootprints1'],
    // Porakaneki camp network: distance/hysteresis LOD, shared den-to-den hunting parties, planner-owned destinations, shared hostile-loop locomotion/rendering, and seasonal chief migration.
    ['PorakanekiCamps', 'porakaneki-camps-runtime.js?v=20261208expeditions5'],
    // Keeps neutral Porakaneki off companion target lists, classifies self-defense vs initiated kills, applies Omgurku rivalry favor, and composes the faction rename into NPC database loads.
    ['PorakanekiFactionRules', 'porakaneki-faction-rules.js?v=20261203startupLifecycle4'],
    // Map-only locale proxies: chief camp is always known; each little camp gets its own independent discovery identity through the existing wilderness-map fog/discovery system.
    ['PorakanekiMapMarkers', 'porakaneki-map-markers.js?v=20261022h909ded2'],
    // A world-space spectral column follows the exact commander's bearing, settling onto the actor as the player approaches.
    ['HarlyaoNightMarchBeacon', 'harlyao-night-march-beacon.js?v=20261204marchShelter1'],
    // Makes the Ghoul mine-floor track the Music scheduler's exclusive looping BGM owner; chunk-distance checks are cached/throttled while gain interpolation remains smooth.
    ['HarlyaoNightMarchMusic', 'harlyao-night-march-music.js?v=20261203startupLifecycle3'],
    // Maps the cached music distance stage to Terror stacks, composes movement slowing into on-foot/mounted speed hooks, and exposes darkness/lantern multipliers.
    ['HarlyaoTerror', 'harlyao-terror.js?v=20261203startupLifecycle3'],
    // Decorates Calendar day cells with the nightly route and reveals zone/direction details when a marked date is clicked.
    ['HarlyaoNightMarchCalendar', 'harlyao-night-march-calendar.js?v=20260909b'],
    // Appends route/chunk/build/placement/provocation state to the copyable Pixel Probe report on mobile without requiring console access.
    ['HarlyaoNightMarchPixelProbe', 'harlyao-night-march-pixel-probe.js?v=20261204he4b1eab'],
    // Keep Cloud Forest mist in the ordinary scene render. The retired soft-depth
    // post-composite pass disabled depth testing and could wash mist over the player
    // and nearby world geometry even when every cylinder surface was behind them.
    // Shoulder-pet layering intentionally disables the player's visible portrait
    // depth writes, so provide a colorless order-889 depth copy before mist 890-892
    // without changing the visible player/pet ordering that relies on depthWrite=false.
    ['CloudForestAvatarDepthOccluder', 'cloud-forest-avatar-depth-occluder.js?v=20261129perchedAudit1'],
    ['OutlineRenderPerformance', 'outline-render-performance.js?v=20261209smoothstride02a2'],
    // Faceted cliffs and rock geometry use PNG edges; explicitly tagged rounded wilderness stones retain the 3D silhouette shell.
    ['FacetedNaturalSurfaceShellReduction', 'faceted-natural-surface-shell-reduction.js?v=20261119hde95252'],
    ['FarmCliffRockOutline', 'farm-cliff-rock-outline.js?v=20261119h8753fc3'],
    // Wilderness cliff builders can alter geometry after the generic natural-surface pass; rerun the farm-style material + connected-surface stretch once the full builder stack has finished.
    ['WildernessCliffSurfaceParity', naturalSurfaceScript('wilderness-cliff-surface-parity.js')],
    ['TerrainRenderChunks', 'terrain-render-chunks.js?v=20261209smoothstride02a2'],
    // Terrain Jigsaw still exists for other opaque terrain. This final wrapper remains as a safety net for old/untagged natural surfaces before spatial chunking and drawing.
    ['NaturalSurfaceStretchPostJigsaw', naturalSurfaceScript('natural-surface-stretch-post-jigsaw.js')],
    ['BuildingSubtleElevation', 'building-subtle-elevation.js?v=20260811a'],
    ['BuildingGrassSuppression', 'building-grass-suppression.js?v=20261031farmworkGrass1'],
    ['PlayerHouseElevation', 'player-house-elevation.js?v=20261119h9edbc5e'],
    ['FarmBuildingElevationParity', 'farm-building-elevation-parity.js?v=20260920furniture1'],
    ['HousePieces', 'house-pieces-core.js?v=20261107ha23d22f'],
    [null, 'house-pieces-registry-stability.js?v=20261022he201668'],
    [null, 'house-pieces-elevation-bootstrap.js?v=20261207barnrot2'],
  ];

  function scriptUrl(file) { return new URL(file, baseUrl).href; }
  function needs(globalName) { return !globalName || !window[globalName]; }

  if (document.readyState === 'loading' && typeof document.write === 'function') {
    for (const [globalName, file] of scripts) {
      if (!needs(globalName)) continue;
      document.write(`<script src="${scriptUrl(file)}"><\/script>`);
    }
    return;
  }

  // Non-parser fallback for dev tools that load this entrypoint dynamically.
  // Main gameplay always takes the synchronous parser path above so game.js
  // cannot initialize HousePieces before its core/elevation adapter exist.
  let chain = Promise.resolve();
  for (const [globalName, file] of scripts) {
    chain = chain.then(() => {
      if (!needs(globalName)) return;
      return new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = scriptUrl(file);
        script.onload = resolve;
        script.onerror = () => reject(new Error(`Failed to load ${file}`));
        document.head.appendChild(script);
      });
    });
  }
  chain.catch(error => console.warn('[HousePieces loader]', error));
})();
