(() => {
  'use strict';

  // Held-object selective ground x-ray and translucent submersion contract.
  // Read docs/architecture/held-object-water-depth-compositing.md before
  // changing any pass, overlay, water cover, or renderer depth behavior.
  //
  // Normal world color renders without held planes/registered feet. In a
  // separate depth-reconstructed overlay, hands/weapons/feet ignore ONLY base
  // grass, authored paths and nearby walkable floors. The
  // subsequent water/slush tint uses the original translucent material and
  // only affects geometrically submerged pixels marked in stencil.
  //
  // REGRESSION INVARIANT (confirmed with two farm-flood Pixel Probes):
  // after overlay color is drawn, restore base grass/path DEPTH colorlessly
  // BEFORE water/slush tint. If tint runs first, the missing elevated grass
  // depth lets flood color leak through it in irregular teal patches, despite
  // BOTH materials individually having depthTest enabled. The user's
  // painterly on/off comparison ruled out the painterly postprocess.
  //
  // Do not re-render ground color; do not clear depth between restoring
  // ground depth and tinting. Material, viewport/scissor and camera state
  // are restored after each pass.
  const THREE = window.THREE;
  const rendererProto = THREE?.WebGLRenderer?.prototype;
  const objectProto = THREE?.Object3D?.prototype;
  const sceneProto = THREE?.Scene?.prototype;
  if (!THREE || !rendererProto || !objectProto || !sceneProto || typeof rendererProto.render !== 'function') return;

  const existing = window.HeldObjectRenderOrder;
  if (existing?.installed) return;

  const surfaceComposer = window.SurfaceOcclusionComposer || null;
  surfaceComposer?.registerConsumer?.('held-overlay');
  surfaceComposer?.registerConsumer?.('shell-outline');
  const surfaceClassificationHints = {
    topFaceGround: false,
    pathSurface: false,
    baseGround: false,
    walkableFloor: false,
  }; // Reused only inside the synchronous classifier to avoid one hint-object allocation per mesh.

  const LEGACY_HELD_RENDER_ORDER = 1.5;
  const DEFAULT_LAYER = globalThis.HobunjiRenderLayers?.WORLD ?? 0; // Named in js/render-layers.js.
  const SHELL_LAYER = globalThis.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1; // Existing inverted-hull outline pass; its x-ray replay shares the object's visibility exceptions.
  const SHELL_MASK = (1 << SHELL_LAYER) >>> 0;
  const MATERIAL_ID_LAYER = globalThis.HobunjiRenderLayers?.MATERIAL_SEAM_ID ?? 3; // Named in js/render-layers.js.
  const PNG_OCCLUDER_LAYER = globalThis.HobunjiRenderLayers?.PNG_OCCLUDER ?? 4; // Named in js/render-layers.js.
  const FRONT_PORTRAIT_MASK_LAYER = globalThis.HobunjiRenderLayers?.FRONT_PORTRAIT_MASK ?? 24; // Private stencil-only draw for player/NPC front art, separate from public appearance layers.
  const FRONT_PORTRAIT_STENCIL_MASK = 0xFC; // Bits 2..7 identify up to 63 distinct owners; bit 0 stays reserved for water tint.
  const FRONT_PORTRAIT_MAX_OWNERS = 63; // Stencil owner IDs share one draw without hiding weapons in front of unrelated NPCs.
  const FRONT_PORTRAIT_MASK = (1 << FRONT_PORTRAIT_MASK_LAYER) >>> 0; // The camera layer for the one front-portrait stamp pass.
  const PORTRAIT_WATER_MASK = 1 << (globalThis.HobunjiRenderLayers?.PORTRAIT_WATER_MASK ?? 25); // Temporary colorless silhouette for eligible front and rear actor art.
  const FOOT_WATER_MASK_LAYER = globalThis.HobunjiRenderLayers?.FOOT_WATER_MASK ?? 26; // Used only to stamp procedural feet that should remain subject to translucent water.
  const WATER_REPLAY_LAYER = globalThis.HobunjiRenderLayers?.WATER_REPLAY ?? 27; // Named in js/render-layers.js.
  const GROUND_REPLAY_LAYER = globalThis.HobunjiRenderLayers?.GROUND_REPLAY ?? 28; // Named in js/render-layers.js.
  const HELD_OVERLAY_LAYER = globalThis.HobunjiRenderLayers?.HELD_OVERLAY ?? 29; // Named in js/render-layers.js.
  const WATER_REPLAY_MASK = (1 << WATER_REPLAY_LAYER) >>> 0;
  const GROUND_REPLAY_MASK = (1 << GROUND_REPLAY_LAYER) >>> 0;
  const HELD_OVERLAY_MASK = (1 << HELD_OVERLAY_LAYER) >>> 0;
  const DEFAULT_LAYER_MASK = (1 << DEFAULT_LAYER) >>> 0;
  const MASK_ALL = 0xFFFFFFFF >>> 0;
  const FALLBACK_SCAN_INTERVAL_MS = 750;
  const CLASSIFICATION_PILOT_INTERVAL_MS = 3000; // Retain periodic repair for unregistered late writers.
  let slowClassificationFallbackEnabled = false; // Independent opt-in, until late semantic writers are audited.
  let classificationFullScans = 0, classificationForcedScans = 0, classificationExplicitInvalidations = 0; // Window deltas distinguish the discovery paths.
  let opaqueWaterNoReplays = false; // User-owned ordinary-depth performance mode.
  let opaqueNoReplayFrames = 0; // Base world draws that bypass all held/wet replays.
  const opaqueSurfaceMaterialStates = new Map(); // One saved state per changed material, not per mesh or frame.
  let auxiliarySceneBypassRenders = 0; // Pixel Probe counts auxiliary world-frame submissions diverted before held-object bookkeeping.

  // Registered meshes bucketed by the scene they were last found in. Ground
  // registries accumulate every floor mesh of every cached zone/interior
  // scene (15k+ after a tour of the wilds), and collectVisible runs for each
  // registry on every world render; walking only the rendering scene's bucket
  // keeps that per-frame cost proportional to the current map. Members are
  // re-queued whenever they are (re)added anywhere, which is how a held tool
  // that moves with the player into another scene gets re-bucketed.
  const retiredScenes = new WeakSet(); // A discarded scene may still render briefly while its replacement is generated.
  let registryDirectScenePlacements = 0; // Mobile diagnostics: registrations that skip a second root walk during full scene classification.
  class SceneRegistry {
    constructor() {
      this.all = new Set();
      this.pending = new Set(); // Members whose scene is unknown or may have changed.
      this.byScene = new Map(); // Scene -> Set of members last found under it.
      this.sceneOf = new Map(); // Member -> scene key in byScene.
    }
    add(object, knownScene = null) {
      this.all.add(object);
      if (knownScene?.isScene && !knownScene.parent) {
        // A full root-scene walk has already established ancestry. Place in
        // traversal order, just as the old pending flush did, without another
        // pending insertion or ancestor walk. Preserve ordering for tied draws.
        this.pending.delete(object);
        this.place(object, knownScene);
        registryDirectScenePlacements++;
        return this;
      }
      this.unplace(object);
      this.pending.add(object);
      return this;
    }
    has(object) { return this.all.has(object); }
    delete(object) {
      if (!this.all.delete(object)) return false;
      this.pending.delete(object);
      this.unplace(object);
      return true;
    }
    place(object, scene) {
      if (retiredScenes.has(scene)) {
        this.delete(object);
        return;
      }
      this.unplace(object);
      let bucket = this.byScene.get(scene);
      if (!bucket) this.byScene.set(scene, bucket = new Set());
      bucket.add(object);
      this.sceneOf.set(object, scene);
    }
    unplace(object) {
      const scene = this.sceneOf.get(object);
      if (!scene) return;
      this.sceneOf.delete(object);
      this.byScene.get(scene)?.delete(object);
    }
    [Symbol.iterator]() { return this.all.values(); }
  }

  const heldMeshes = new WeakSet();
  const groundMeshes = new WeakSet();
  const waterMeshes = new WeakSet(); // Used by classifyObject to count each canonical water surface once across fallback rescans.
  const waterOccludedMeshes = new WeakSet(); // Used to count each explicitly water-occluded mesh once; procedural feet register here.
  const heldRegistry = new SceneRegistry();
  const groundRegistry = new SceneRegistry();
  const topFaceGroundRegistry = new SceneRegistry(); // Used for meshes whose upward faces are ground but whose walls/ceiling still occlude (carved cavern shells).
  const horizontalWaterRegistry = new SceneRegistry(); // Only indexed horizontal water; swimming never walks slush chunks or the scene.
  const tintCoverRegistry = new SceneRegistry(); // Translucent water/slush to blend over submerged feet, hands and held gear (never opaque snow).
  const protectedCoverRegistry = new SceneRegistry(); // Snow/slush, water and billboard grass must write temporary depth in the held overlay.
  const waterOccludedRegistry = new SceneRegistry(); // Procedural foot meshes, drawn in the selective x-ray overlay with real water/snow/grass depth.
  const pngDepthRegistry = new SceneRegistry(); // Used by the colorless replay to repair only cutout depth materials instead of traversing every visible object.
  const waterPortraitRegistry = new SceneRegistry(); // Front and rear body PNGs that can receive translucent cover.
  const frontPortraitRegistry = new SceneRegistry(); // Visible player and NPC front portrait cutouts that cover their late-rendered weapons.
  const backgroundDepthRegistry = new SceneRegistry(); // Sky depth masks and visual-only distant scenery excluded from held overlay depth.
  const preparedLights = new WeakSet();
  let lastSceneScan = new WeakMap(); // Reset on leaving the disabled mode so enabled replays discover late semantic changes.

  let heldCount = 0;
  let groundCount = 0;
  let farmhouseFloorCount = 0; // Counts just player-farmhouse floor meshes in the shared interior floor replay.
  const countedFarmhouseFloors = new WeakSet(); // Ensures floor meshes counted before farmhouse registration are counted when they are later tagged.
  let interiorFloorCount = 0; // Counts all tagged walkable interior floors, including rebuilt and authored rooms.
  let grassCount = 0;
  let roadCount = 0;
  let terrainCount = 0;
  let topFaceGroundCount = 0; // Meshes registered via markTopFaceGroundMesh.
  let waterMeshCount = 0; // Exposed in debugState so mobile diagnostics can confirm water surfaces are eligible for translucent replay.
  let waterOccludedMeshCount = 0; // Used by mobile diagnostics to confirm feet and pants registered for water occlusion.
  let pantsXrayRegistrations = 0; // Counts once per pants mesh; surfaced to mobile diagnostics without extra per-frame scanning.
  let waterOnlyBranchPruneEnabled = true; // Private water-only passes, never a normal world/depth replay.
  let waterOnlyPrunedFrames = 0, waterOnlyPrunedBranches = 0, waterOnlyPruneFallbacks = 0; // Mobile counters.
  let mixedWaterBranchPruneEnabled = false; // Independent A/B pilot for frames with held gear.
  let slushSinglePassEnabled = true; // Default-on after device coverage and visual checks; retain the manual toggle.
  let slushSinglePassDraws = 0, slushSinglePassFallbacks = 0; // Pixel Probe counts submitted combined draws and rejected wet transactions.
  let slushSinglePassLastResult = 'idle'; // Diagnose why a sampled wet replay kept both draws.
  let slushEligibilityMs = 0; // Cumulative CPU time of the opt-in eligibility proof.
  const slushRejectionCounts = Object.create(null); // Cumulative reasons, copied only by diagnostic snapshots.
  let mixedWaterPrunedFrames = 0, mixedWaterPrunedBranches = 0, mixedWaterPruneFallbacks = 0, mixedWaterVisited = 0; // Device work counters.
  let mixedWaterBudgetFallbacks = 0, mixedWaterCooldownFallbacks = 0, mixedWaterAttempts = 0, mixedWaterPrepMs = 0; // Opt-in work and backoff counters.
  let replayRegistryMemoEnabled = false; // Independent A/B for synchronous visibility/classification reuse.
  let registryAncestorReads = 0, registryAncestorHits = 0, frontRegistryReuses = 0; // Shared ancestor checks and avoided front-list collections.
  let waterReplayCount = 0; // Counts depth-correct translucent water/slush tint passes over foot pixels.
  let lastNearbyTintCovers = 0; // Number of water/slush meshes eligible near any visible held/foot owner this frame.
  let lastDistantTintCovers = 0; // Distant water meshes rejected before they can tint character pixels.
  let lastRankedPortraitActors = 0; // Player and nearby NPCs in the same camera-ordered portrait draw.
  let lastWaterPortraits = 0; // Visible portrait planes eligible for water tint in the latest base world draw.
  let lastDryGearWaterSkips = 0; // Gear bounds that rejected nearby water during the latest world draw.
  let lastWaterClipScopes = 0; // Active owner tiles applied to merged-water fragment clipping in the latest replay.
  let lastWaterClipOverflow = 0; // Number of owners when a crowded frame exceeds the conservative shader capacity.
  let scissoredReplayCount = 0; // Replays whose passes were clipped to the held/foot screen rectangle.
  let fullscreenReplayCount = 0; // Replays that fell back to full-framebuffer passes (see replayScissorRect).
  // Reason for the last replay that actually ran, written only by replaySelectiveHeldOverlay. The
  // all-off fast path and empty frames rewrite lastHeldFullscreenReason several times a frame, so a
  // report would otherwise show their reason instead of what the held replay did.
  let lastReplayDecision = 'none';
  const fullscreenReasonCounts = Object.create(null); // reason -> fullscreen replays since load.
  let lastReplayScissorCoverage = 1; // Fraction of the framebuffer the last replay's passes touched.
  let lastScissorFailureReason = 'none'; // Reason the latest scissor attempt rejected an unsafe viewport or mesh.
  let lastHeldFullscreenReason = 'none'; // Held-pass fallback cause, captured before later bounds checks can overwrite it.
  let lastBaseReplayCandidates = 0; // Held and foot meshes considered after the last base render.
  let lastBaseOffscreenFiltered = 0; // Rigid offscreen meshes removed before grouping into expensive depth replays.
  let groupScissorCount = 0; // Elevation-group passes assigned their own tighter depth-replay screen rectangle.
  let missingStencilFootReplaySkipCount = 0; // Safety fallback for auxiliary/offscreen targets that cannot carry the two-bit mask.
  let lastBaseStencilBits = 0; // STENCIL_BITS of the framebuffer bound for the most recent real world pass.
  let baseWorldRenderCount = 0;
  let selectiveOverlayCount = 0;
  let nonGroundDepthReplayCount = 0;
  let frontPortraitMaskPassCount = 0; // Cumulative once-per-world-frame silhouette stencil draws, exposed to mobile diagnostics.
  let frontPortraitDepthFallbackPasses = 0; // Counts colorless owner-front depth stamps when no usable private stencil is available.
  let lastFrontPortraitMaskCount = 0; // Eligible portrait meshes in the latest held overlay, exposed to mobile diagnostics.
  let lastFrontPortraitGearCandidates = 0; // Gear parts requesting front-art masking in the latest held overlay.
  let lastFrontPortraitMaskedGear = 0; // Gear parts actually assigned a portrait stencil ID in the latest held overlay.
  let groundDepthRestoreCount = 0;
  let invariantRepairCount = 0;
  let heldOrderNormalizations = 0; // Counts registered held parts whose authored renderOrder is normalized before selective replay.
  let lastHeldOrderNormalization = null; // Shows which held mesh was most recently overridden in mobile X-ray diagnostics.
  let internalReplay = false;
  let lastDebugSignature = '';
  // Gameplay keeps this enabled in every camera mode so a low shoulder-surf
  // angle cannot bury weapon PNGs beneath terrain or grass planes.
  let enabled = true;

  function hasLayer(object, layer) {
    const mask = Number(object?.layers?.mask ?? 0) >>> 0;
    return !!(mask & ((1 << layer) >>> 0));
  }

  function hasAncestorFlag(object, key) {
    for (let node = object; node; node = node.parent) {
      if (node.userData?.[key] === true) return true;
    }
    return false;
  }

  function materialLooksLikeGrassBillboard(material) {
    const materials = Array.isArray(material) ? material : [material];
    return materials.some(entry => !!(
      (entry?.isShaderMaterial || entry?.isNodeMaterial)
      && entry.uniforms?.uGrassTex
      && entry.uniforms?.uDensity
      && entry.uniforms?.uStrength
    ));
  }

  function isGrassGroundCover(object) {
    if (!object?.isMesh) return false;
    const data = object.userData || {};
    // Preserve the authored grass tags, but do not require InstancedMesh.
    // Farm/town/wilderness grass currently uses InstancedMesh; other runtime
    // consumers can reuse the exact same grass ShaderMaterial on a plain Mesh.
    // Those meshes must also be absent from the held-object depth replay:
    // submerged grass is painted over by water in the base pass, so allowing
    // its hidden depth to survive would punch grass-shaped water holes through
    // an otherwise x-rayed weapon.
    if (data.isWildernessGrassChunk === true || data.isRichFoliageBillboard === true) return true;
    if (object.isInstancedMesh && data.isBillboard === true) return true;
    return materialLooksLikeGrassBillboard(object.material);
  }

  function isRoadSurface(object) {
    return !!object?.isMesh && hasAncestorFlag(object, 'hobunjiPathSurface');
  }

  function materialMarksInteriorFloor(material) {
    const materials = Array.isArray(material) ? material : [material]; // Used by isWalkableGroundSurface so multi-material floors receive the same held-object x-ray policy.
    return materials.some(entry => entry?.userData?.hobunjiInteriorFloorMaterial === true);
  }

  function materialMarksBaseGrass(material) {
    const materials = Array.isArray(material) ? material : [material]; // Used to recognize only the terrain TileType.GRASS material, including map texture overrides.
    return materials.some(entry => entry?.userData?.hobunjiBaseGrassTerrainMaterial === true);
  }

  function isFarmWalkableGroundSurface(object) {
    if (!object?.isMesh || object.isSkinnedMesh) return false;
    const data = object.userData || {}; // Real farm tile or its live render-batch copy; incidental props and plants never inherit this exception.
    if (data.hobunjiFarmTile !== true && data.hobunjiFarmTileBatch !== true) return false;
    if (!hasLayer(object, MATERIAL_ID_LAYER) || data.farmLooseRockMound === true) return false; // Only tile slabs are eligible, not farm rock, trees or loose vegetation.
    const material = object.material; // The farm terrain renderer shares/clones one material per tile type.
    return Array.isArray(material)
      ? material.length > 0 && material.every(entry => !!entry && entry.userData?.terrainKey !== 'rock')
      : !!material && material.userData?.terrainKey !== 'rock'; // No per-tile array allocation: ground includes trench/raised/paddy, not stone mounds.
  }

  function isWalkableGroundSurface(object) {
    if (!object?.isMesh || object.isSkinnedMesh) return false;
    const data = object.userData || {}; // Existing semantic floor tags are preferred over geometry/name heuristics.
    if (data.hobunjiGroundSurface === true || data.cavernWalkableFloor === true) return true;
    if (materialMarksInteriorFloor(object.material)) return true;

    // A V50 flat floor gets its identity from registerFloor; untagged
    // recipe-2 meshes are not automatically floors. Stepped floors also
    // expose their plateau map directly and retain the existing exception.
    if (data.hobunjiRuinFloorSurface === true || (data.wallBuilderRecipe === 'wallrecipe2.json' && data.plateauModel?.levelByCell)) return true;
    return false;
  }

  function isTerrainSurface(object) {
    if (!object?.isMesh || object.isSkinnedMesh) return false;
    if (object.userData?.environmentSurfaceMicroPlateau === true) return false; // Snow and slush are raised occluders, never the base grass.

    // Interior floors, generated ruin floors, and explicitly tagged walkable
    // terrain are ground regardless of hierarchy or elevation.
    if (isWalkableGroundSurface(object)) return true;

    // Spatial terrain chunks are generated only from whole-zone floor meshes.
    if (object.userData?.terrainRenderChunk === true || object.userData?.terrainRenderChunkSource === true) return true;

    // Map-editor floor buckets (farm/town/wilderness). Wilderness streams
    // them inside WildernessChunk_* groups, so the scene-parent test below
    // never saw them and weapons were buried under wilderness ground.
    if (object.userData?.mapEditorTerrain) return true;

    // Farm/town/wilderness floor meshes opt into the terrain material-ID layer
    // and are attached directly to the scene. Runtime-rebuilt farm tiles cast
    // shadows as well as receive them, so castShadow cannot distinguish them
    // from ordinary props. The scene-parent + material-ID signature mirrors
    // TerrainRenderChunks' own bounded terrain candidate test and excludes
    // nested hands/furniture that may share wavy_surface.png or layer 3.
    if (object.parent?.isScene && object.receiveShadow && hasLayer(object, MATERIAL_ID_LAYER)) return true;

    // Conservative legacy fallback for untagged floor meshes only.
    if (object.parent?.isScene && object.receiveShadow && !object.castShadow) {
      const name = String(object.name || '').toLowerCase();
      if (/(^|[_-])(ground|terrain|zone_floor|floor|path_network)([_-]|$)/.test(name)) return true;
    }
    return false;
  }

  // A carved cavern shell is floor, walls, and ceiling in one mesh, and its
  // upward floor faces sit a hair below the tagged walkable floor. Hiding the
  // whole shell would let weapons x-ray cave walls; keeping it would bury
  // weapons under the floor. Only its upward faces are treated as ground.
  function isTopFacesGroundSurface(object) {
    if (!object?.isMesh || object.isSkinnedMesh) return false;
    return object.userData?.hobunjiGroundTopFacesOnly === true;
  }

  function isWaterSurface(object) {
    if (!object?.isMesh || object.isSkinnedMesh) return false;
    const data = object.userData || {}; // Existing runtime water tags are preferred over broad name matching so props with "water" in their names are never replayed.
    if (data.mergedWaterStatKey || data.waterSurfaceRole) return true;
    if (data.waterfallSurfaceHeightMode || data.waterfallTexture) return true;
    return false;
  }

  function isSlushSurface(object) {
    if (!object?.isMesh || object.userData?.environmentSurfaceMicroPlateau !== true) return false;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    return materials.some(entry => entry?.userData?.environmentSurfaceMicroPlateauMaterial === 'slush');
  }

  function surfaceKindForObject(object) {
    const data = object?.userData || {};
    const walkableFloor = !!object?.isMesh && !object.isSkinnedMesh && (
      materialMarksInteriorFloor(object.material)
      || data.cavernWalkableFloor === true
      || data.hobunjiRuinFloorSurface === true
      || (data.wallBuilderRecipe === 'wallrecipe2.json' && !!data.plateauModel?.levelByCell)
      || (data.liveRootFloor === true && data.ruinPreviewRole === 'floor')
    );
    surfaceClassificationHints.topFaceGround = isTopFacesGroundSurface(object);
    surfaceClassificationHints.pathSurface = isRoadSurface(object);
    // Map-editor floor buckets carry their mesh ownership independently of their
    // materials. Grass, weeds, soil, riverbeds and texture-overridden variants
    // must all use the same held-object ground depth policy. The separate
    // ROCK material bucket holds solid mounds, so that one stays an occluder
    // along with untagged rock props and cave walls.
    surfaceClassificationHints.baseGround = isFarmWalkableGroundSurface(object) // Farm trench, raised soil and other ground materials need the same hand/color shell x-ray as grass.
      || data.hachutuGroundRoot === true
      || (data.hobunjiGroundSurface === true
        && (data.terrainRenderChunk === true || data.terrainRenderChunkSource === true || data.terrainJigsawBaked === true)
        && !(Array.isArray(object.material) ? object.material : [object.material]).some(material => material?.userData?.terrainKey === 'rock')) // Rendered floor only: rock material buckets are solid mounds even when a generic ground tag survives batching.
      || data.hobunjiGroundXray === true // Explicit mesa terrain retains ground identity when Jigsaw replaces its grass material slot.
      || (isTerrainSurface(object) && (
        (data.mapEditorTerrain != null && object.material?.userData?.terrainKey !== 'rock')
        || materialMarksBaseGrass(object?.material)
      ));
    surfaceClassificationHints.walkableFloor = walkableFloor;

    if (surfaceComposer?.classifySurface) return surfaceComposer.classifySurface(object, surfaceClassificationHints);

    // Safe fallback if the bootstrap cannot load the shared composer.
    if (surfaceClassificationHints.topFaceGround) return 'top-face-ground';
    if (isWaterSurface(object)) return 'water';
    if (isSlushSurface(object)) return 'slush';
    if (data.environmentSurfaceMicroPlateau === true) return 'snow';
    if (isGrassGroundCover(object)) return 'billboard-grass';
    if (surfaceClassificationHints.pathSurface) return 'path';
    if (data.hachutuGroundRoot === true || surfaceClassificationHints.baseGround) return 'base-ground';
    if (walkableFloor) return 'walkable-floor';
    return 'solid';
  }

  function surfacePolicyForObject(object, consumer = 'held-overlay', context = {}) {
    const kind = surfaceKindForObject(object);
    if (surfaceComposer?.resolvePolicy) return surfaceComposer.resolvePolicy(consumer, kind, context);

    const groundKind = kind === 'path' ? 'road'
      : kind === 'base-ground' ? 'terrain'
        : kind === 'walkable-floor' ? 'interior-floor' : null;
    const tintableCover = kind === 'water' || kind === 'slush';
    return {
      surface: kind,
      groundXrayKind: groundKind,
      protectedCover: tintableCover || kind === 'snow' || kind === 'billboard-grass',
      tintableCover,
      skipPreOverlayDepthWhenTinting: tintableCover && context.translucentTintActive === true,
      restoreDepthAfterTint: tintableCover,
    };
  }

  // The optional `kind` lets classifyObject() pass one surfaceKindForObject()
  // result to all three predicates; each full classification walks the
  // object's ancestors, and the periodic rescan runs it for every mesh.
  function groundKind(object, kind = surfaceKindForObject(object)) {
    return surfaceComposer?.getGroundXrayKind
      ? surfaceComposer.getGroundXrayKind(kind)
      : kind === 'path' ? 'road'
        : kind === 'base-ground' ? 'terrain'
          : kind === 'walkable-floor' ? 'interior-floor' : null;
  }

  function isTintCover(object, kind = undefined) {
    if (kind === undefined) kind = surfaceComposer?.classifyCover ? surfaceComposer.classifyCover(object) : surfaceKindForObject(object);
    return surfaceComposer?.isTintableCover
      ? surfaceComposer.isTintableCover(kind)
      : kind === 'water' || kind === 'slush';
  }

  function isProtectedCover(object, kind = undefined) {
    if (kind === undefined) kind = surfaceComposer?.classifyCover ? surfaceComposer.classifyCover(object) : surfaceKindForObject(object);
    return surfaceComposer?.isProtectedCover
      ? surfaceComposer.isProtectedCover(kind)
      : kind === 'water' || kind === 'slush' || kind === 'snow' || kind === 'billboard-grass';
  }

  function isFrontPortraitMesh(object) {
    if (!object?.isMesh) return false;
    if (object.userData?.hobunjiShoulderSplitOverlay === true
        && object.userData?.hobunjiShoulderPetStencilForeground !== true) return false; // Split halves join the private stencil only while actually in front of their player.
    const name = String(object.name || '');
    if (name === 'player_avatar_front_plane' || name === 'npc_avatar_front_plane') return true;
    // Neck-rigged portraits combine front and back triangles in one SkinnedMesh.
    return object.isSkinnedMesh === true && Array.isArray(object.material)
      && String(object.material[0]?.name || '').includes('avatar_skinned_front_material');
  }

  // Backdrop geometry uses projected far-plane shader depth, NOT physical world distance. The
  // ordinary world still needs its cloud masks, but a held-gear reconstruction must never
  // treat their irregular alpha shapes or distant landscape as foreground occluders.
  function isPresentationBackdrop(object) {
    if (!object || !(object.isMesh || object.isSprite || object.isLine || object.isPoints)) return false;
    const data = object.userData || {};
    if (data.backgroundScenery === true || data.northernCliffsDistantPlateau === true
        || /^hobunji_cloud_depth_mask_/.test(String(object.name || ''))) return true;
    if (data.hobunjiDepthReplayInert === true) return true; // Base sky/cloud shells: already depth-inert.
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    return materials.some(material => !!material?.userData &&
      (Number.isFinite(material.userData.skyLayerDepthNdc) || Number.isFinite(material.userData.backgroundMaxDepthNdc)));
  }

  // Central x-ray rules (js/xray-hierarchy.js). Defaults here only apply if that module is absent.
  const XRAY_RULE_FALLBACK = { 'actors.order': 'all', 'pants.sortWithActor': 'on', 'weapon.frontPlaneMask': 'off', 'hand.frontPlaneMask': 'off', 'portrait.waterTint': 'bounds', 'layers.manualOrder': 'off', 'background.gearDepth': 'ignore', 'airborne.rebuildDepth': 'on', 'weapon.followHandLayer': 'on', 'ground.heldPose': 'rotation', 'baby.carrierForeground': 'on' };
  function xrayRule(key) { return window.XrayHierarchy?.get?.(key) ?? XRAY_RULE_FALLBACK[key]; }

  const SHOULDER_PET_RENDER_ORDERS = Object.freeze({
    front: 2, back: 4, // Ordinary owner priorities, also the low and high ends of the attached stack.
    pet: 3, // Both sides of the animal sit between the owner sides. A turn can expose either animal card.
    stowedDepthPart: 3.25, // Draw depth-writing hands and feet before the baby portrait.
    stowedBurden: 3.5, // After both pet cards and their split overlays, before the carrier front.
  });
  const shoulderViewLocal = new THREE.Vector3(); // Tests the camera against the owner's front plane for the optional gear mask.
  const shoulderViewInverse = new THREE.Matrix4(); // Converts a world view ray to the owner portrait's local space.
  let shoulderPetPresentation = null; // Latest gameplay-owned pet and the owner's two portrait meshes.
  let previouslyPresentedPet = null; // Previous pet to restore when the stable slot changes.
  const pairedOwnerOverflowFaces=new Map(); // Exact owner auxiliary portrait identities, including overflow hats.
  const pairedOwnerOriginals=new Map(); // Owner material depth flags and mesh priorities to restore on rebuild/detach.
  const petForegroundStencilParts = new Set(); // The pet can mask held gear only in the view where it is foreground.
  let lastShoulderPetDecision = { active: false, mode: 'owner-portrait-stages' }; // Mobile-readable stage pairing.
  let lastFrontPortraitMaskReason = 'not-rendered'; // Explains 0/0 when no owner stencil was attempted.

  function setShoulderPartDepthWrite(material, depthWrite) {
    forEachMaterial(material, entry => {
      if (entry.depthWrite === depthWrite) return;
      entry.depthWrite = depthWrite; // Fixed-function depth state, not a shader/program change.
    });
  }

  function shoulderPetPortraitFace(mesh, avatar) {
    if (!mesh?.isMesh) return null;
    if (mesh === avatar?.frontPlane) return 'front';
    if (mesh === avatar?.backPlane) return 'back';
    const face = mesh.userData?.hobunjiPlaneFace; // Split overlays and skinned replacement halves inherit their authored face.
    return face === 'front' || face === 'back' ? face : null;
  }

  // Owner/pet face identity is derived from the actual render item (including skinned
  // material groups), not from the camera or a second animation-state machine.
  function shoulderPetDrawFace(item) {
    const state = shoulderPetPresentation;
    const avatar = previouslyPresentedPet?.avatarRef;
    const mesh = item?.object;
    if (!avatar || !mesh?.isMesh) return null;
    const petFace = shoulderPetPortraitFace(mesh, avatar);
    if (petFace && (mesh === avatar.frontPlane || mesh === avatar.backPlane
        || (mesh.userData?.hobunjiShoulderSplitOverlay === true && mesh.parent === avatar.group))) {
      return 'pet-' + petFace; // Pet split copies always remain in their source face stage.
    }
    if (mesh === state.frontMesh || mesh === state.backMesh) {
      if (state.frontMesh !== state.backMesh) return mesh === state.frontMesh ? 'owner-front' : 'owner-back';
      if (item.material === state.backMaterial) return 'owner-back';
      if (item.material === state.frontMaterial) return 'owner-front';
      // Fallback for a skinned material swapped after the gameplay update.
      return /(?:^|_)back(?:_|$)/i.test(item.material?.name || '') ? 'owner-back' : 'owner-front';
    }
    return pairedOwnerOverflowFaces.get(mesh)||null; // Only the bounded owner assembly discovered at sync, never a name match elsewhere.
  }

  // Three-stage portrait rank shared by every transparent-sort comparison.
  // No per-comparison closure: large towns sort thousands of transparent items.
  function shoulderPetFaceSortRank(face, inward) {
    switch (face) {
      case 'owner-front': return inward ? SHOULDER_PET_RENDER_ORDERS.front : SHOULDER_PET_RENDER_ORDERS.back;
      case 'owner-back': return inward ? SHOULDER_PET_RENDER_ORDERS.back : SHOULDER_PET_RENDER_ORDERS.front;
      case 'pet-front':
      case 'pet-back': return SHOULDER_PET_RENDER_ORDERS.pet;
      default: return null;
    }
  }

  function compareShoulderPetDrawFaces(a, b) {
    if (!a || !b) return 0;
    // Use one consistent order for BOTH portrait faces. Pair-only overrides
    // violated transitivity when a skinned owner, split pet and hat overlays
    // were sorted together, so Array.sort could leave the pet on the old side.
    const inward = previouslyPresentedPet?.__hobunjiShoulderFacingInward === true;
    const first = shoulderPetFaceSortRank(a, inward), second = shoulderPetFaceSortRank(b, inward);
    return first === null || second === null ? 0 : first - second;
  }


  const ownerOverlayMaterialDepths = new Map(); // Restores the real depthWrite setting of owner hat overlays on detachment.
  // Shared bounded owner-auxiliary discovery. Both base color sorting and
  // pre-render mist depth preparation must use the exact same live meshes.
  function visitShoulderOwnerAuxiliaries(state,visit) {
    const front=state?.frontMesh,back=state?.backMesh;
    const firstRoot=front && window.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(front);
    const secondRoot=back && back!==front && window.PNGPlaneAvatar?.resolveSkinnedPortraitRoot?.(back);
    for(const root of [firstRoot,secondRoot===firstRoot?null:secondRoot]){
      for(const mesh of root?.userData?.hatOverflowGroup?.children||[]){
        if(!mesh.isMesh || !mesh.userData?.hatOverflowPlane)continue;
        const face=/(?:^|_)(front|back)(?:_|$)/i.exec(mesh.name||'')?.[1];
        if(face)visit(mesh,'owner-'+face.toLowerCase());
      }
    }
    const firstParent=front?.parent,secondParent=back?.parent;
    for(const parent of [firstParent,secondParent===firstParent?null:secondParent]){
      for(const mesh of parent?.children||[]){
        if(!mesh?.isMesh || mesh===front || mesh===back)continue;
        const face=mesh.userData?.shattercaskRearOverlay===true?'back':
          /^player_avatar_(front|back)_.+(?:plane|overlay)$/i.exec(String(mesh.name||''))?.[1];
        if(face)visit(mesh,'owner-'+face.toLowerCase());
      }
    }
  }
  function syncShoulderOwnerOverlayDepth(state, active) {
    if(!active && !ownerOverlayMaterialDepths.size && !pairedOwnerOverflowFaces.size)return; // No allocations on ordinary detached frames.
    const desired = new Set(); // Only the owner's authored auxiliary PNG planes.
    pairedOwnerOverflowFaces.clear();
    if(active)visitShoulderOwnerAuxiliaries(state,(mesh,face)=>{
      pairedOwnerOverflowFaces.set(mesh,face);
      forEachMaterial(mesh.material,material=>desired.add(material));
    });
    for (const [material, originalDepthWrite] of ownerOverlayMaterialDepths) {
      if (desired.has(material)) continue;
      if (material.depthWrite !== originalDepthWrite) {
        material.depthWrite = originalDepthWrite; // The renderer reads this state on its next draw.
      }
      ownerOverlayMaterialDepths.delete(material);
    }
    for (const material of desired) {
      if (!ownerOverlayMaterialDepths.has(material)) ownerOverlayMaterialDepths.set(material, material.depthWrite);
      setShoulderPartDepthWrite(material, false); // Owner's hat must not leave stale depth that can hide its foreground pet.
    }
  }

  function syncPetForegroundStencil(pet, foreground) {
    const desired = new Set(); // Bounded to the active pet's two cards and optional split copies, not a scene traversal.
    const avatar = pet?.avatarRef;
    if (avatar && foreground) {
      if (avatar.frontPlane) desired.add(avatar.frontPlane);
      if (avatar.backPlane) desired.add(avatar.backPlane);
      for (const mesh of avatar.group?.children || []) {
        if (mesh.userData?.hobunjiShoulderSplitOverlay && shoulderPetPortraitFace(mesh, avatar)) desired.add(mesh);
      }
    }
    for (const mesh of petForegroundStencilParts) {
      if (desired.has(mesh)) continue;
      if (mesh.userData) delete mesh.userData.hobunjiShoulderPetStencilForeground;
      if (!isFrontPortraitMesh(mesh)) {
        frontPortraitRegistry.delete(mesh); // Back and split copies must never leak into another owner's stencil.
        mesh.layers?.disable?.(FRONT_PORTRAIT_MASK_LAYER);
      }
      petForegroundStencilParts.delete(mesh);
    }
    for (const mesh of desired) {
      mesh.userData = mesh.userData || {};
      mesh.userData.hobunjiShoulderPetStencilForeground = true;
      if (!hasLayer(mesh, FRONT_PORTRAIT_MASK_LAYER)) mesh.layers.enable(FRONT_PORTRAIT_MASK_LAYER);
      if (!frontPortraitRegistry.has(mesh)) frontPortraitRegistry.add(mesh);
      petForegroundStencilParts.add(mesh);
    }
  }

  function restoreShoulderPet(pet) {
    if (!pet) return;
    const avatar = pet.avatarRef;
    if (avatar?.group?.userData) delete avatar.group.userData.hobunjiShoulderPetLayering;
    for (const mesh of [avatar?.frontPlane, avatar?.backPlane]) {
      if (!mesh) continue;
      setShoulderPartDepthWrite(mesh.material, true);
      mesh.renderOrder = SHOULDER_PET_RENDER_ORDERS.front; // Normal creature render priority after leaving the owner's portrait.
    }
    for (const mesh of avatar?.group?.children || []) {
      if (mesh?.userData) delete mesh.userData.hobunjiShoulderPortraitFace; // No owner-stage priority survives a pet's detachment.
    }
    window.HobunjiShoulderSplitLayerParity?.syncAvatar?.(avatar);
  }

  function setShoulderPetLayering(pet, frontMesh, backMesh, frontMaterial, backMaterial, options = {}) {
    // World/gameplay chooses only which shoulder pet is active; the compositor owns occlusion.
    const previous=shoulderPetPresentation,pairedOnly=options.pairedDepth===true;
    if(previous && (previous.pet!==pet || previous.pairedDepth!==pairedOnly || previous.frontMesh!==frontMesh ||
      previous.backMesh!==backMesh || previous.frontMaterial!==frontMaterial || previous.backMaterial!==backMaterial)){
      releaseShoulderColorState(previous);
      if(previous.pet?.avatarRef?.group?.userData)delete previous.pet.avatarRef.group.userData.hobunjiShoulderPetLayering;
    }
    shoulderPetPresentation = { pet: pet || null, frontMesh, backMesh, frontMaterial, backMaterial, pairedDepth: pairedOnly };
    // The independent gameplay stack modifies materials only within a real
    // base-world draw. Preview/legacy callers retain immediate synchronization.
    if(!pairedOnly || !pet)syncShoulderPetLayering();
  }

  function shoulderViewIsFront(camera, ownerFront) {
    if (!ownerFront?.matrixWorld) return true;
    ownerFront.updateWorldMatrix(true, false);
    shoulderViewInverse.copy(ownerFront.matrixWorld).invert();
    if (camera.isOrthographicCamera) {
      return camera.getWorldDirection(shoulderViewLocal).transformDirection(shoulderViewInverse).z <= 0;
    }
    return camera.getWorldPosition(shoulderViewLocal).applyMatrix4(shoulderViewInverse).z >= 0;
  }

  function rememberPairedOwner(state) {
    for(const material of [state.frontMaterial,state.backMaterial])forEachMaterial(material,m=>{
      if(!pairedOwnerOriginals.has(m))pairedOwnerOriginals.set(m,{depthWrite:m.depthWrite});
    });
    for(const mesh of [state.frontMesh,state.backMesh])if(mesh && !pairedOwnerOriginals.has(mesh))
      pairedOwnerOriginals.set(mesh,{renderOrder:mesh.renderOrder});
  }
  function rememberPairedPet(avatar) {
    // The source cards and split copies may have nondefault authored flags.
    // Keep the exact originals, even if the pet rebuilds or a draw throws.
    for(const mesh of [avatar?.frontPlane,avatar?.backPlane,...(avatar?.group?.children||[]).filter(m=>m.userData?.hobunjiShoulderSplitOverlay)]){
      if(!mesh)continue;
      if(!pairedOwnerOriginals.has(mesh))pairedOwnerOriginals.set(mesh,{renderOrder:mesh.renderOrder});
      forEachMaterial(mesh.material,m=>{
        if(!pairedOwnerOriginals.has(m))pairedOwnerOriginals.set(m,{depthWrite:m.depthWrite});
      });
    }
  }
  function restorePairedOwner() {
    for(const [part,original] of pairedOwnerOriginals){
      if('depthWrite' in original)setShoulderPartDepthWrite(part,original.depthWrite);
      else part.renderOrder=original.renderOrder;
    }
    pairedOwnerOriginals.clear();
  }

  function releaseShoulderColorState(state,retainDiagnostic=false) {
    const pet=previouslyPresentedPet;
    if(pet){
      if(state?.pairedDepth){
        const avatar=pet.avatarRef;
        for(const mesh of avatar?.group?.children||[])if(mesh.userData)delete mesh.userData.hobunjiShoulderPortraitFace;
        if(!retainDiagnostic && avatar?.group?.userData)delete avatar.group.userData.hobunjiShoulderPetLayering;
      }else restoreShoulderPet(pet);
    }
    syncShoulderOwnerOverlayDepth(state,false);
    if(petForegroundStencilParts.size)syncPetForegroundStencil(null,false);
    restorePairedOwner();
    previouslyPresentedPet=null;
  }

  // Resolve live material slots again at draw time: clothing and texture
  // rebuilds may replace material objects after the gameplay pin ran.
  function refreshPairedOwnerMaterials(state) {
    if(state.frontMesh===state.backMesh){
      const materials=state.frontMesh?.material;
      if(Array.isArray(materials) && materials.length>=2){
        state.frontMaterial=materials[0];state.backMaterial=materials[1];
      }
    }else{
      if(state.frontMesh?.material)state.frontMaterial=state.frontMesh.material;
      if(state.backMesh?.material)state.backMaterial=state.backMesh.material;
    }
  }
  function visibleInPairedScene(root,scene) {
    if(!root)return false;
    for(let node=root;node;node=node.parent){
      if(node.visible===false)return false;
      if(node===scene)return true;
    }
    return !scene; // Legacy standalone fixture/preview has no scene supplied.
  }
  // Mist helpers are prepared before the scoped color draw. Enumerate the
  // same bounded set without mutating flags or touching other scene actors.
  function pairedShoulderDepthSources(scene, includeLegacy = false) {
    const state=shoulderPetPresentation,avatar=state?.pet?.avatarRef;
    if((!includeLegacy && !state?.pairedDepth) || !visibleInPairedScene(avatar?.group,scene) ||
      !(visibleInPairedScene(state.frontMesh,scene)||visibleInPairedScene(state.backMesh,scene)))return [];
    const parts=new Set([state.frontMesh,state.backMesh,avatar.frontPlane,avatar.backPlane]);
    visitShoulderOwnerAuxiliaries(state,mesh=>parts.add(mesh));
    for(const mesh of avatar.group.children||[])if(mesh.userData?.hobunjiShoulderSplitOverlay===true)parts.add(mesh);
    return [...parts].filter(mesh=>mesh && visibleInPairedScene(mesh,scene));
  }
  function syncShoulderPetLayering(camera,scene=null) {
    const state = shoulderPetPresentation;
    if (!state) return;
    // Gameplay pairs the two portraits in the base draw, independently
    // of actor X-ray and its terrain/held replays.
    const pairedOnly=state.pairedDepth;
    const avatarRoot=state.pet?.avatarRef?.group;
    const validPair=avatarRoot && visibleInPairedScene(avatarRoot,scene) &&
      (visibleInPairedScene(state.frontMesh,scene)||visibleInPairedScene(state.backMesh,scene));
    const pet = (pairedOnly || actorXrayEnabled.animals) && validPair ? state.pet : null;
    if (previouslyPresentedPet && previouslyPresentedPet !== pet)releaseShoulderColorState(state);
    if (!pet) {
      releaseShoulderColorState(state);
      if(state.pet?.avatarRef?.group?.userData)delete state.pet.avatarRef.group.userData.hobunjiShoulderPetLayering;
      lastShoulderPetDecision = { active: false, mode: pairedOnly ? 'paired-portrait-depth' : 'owner-portrait-stages', xrayEnabled: false };
      return;
    }
    previouslyPresentedPet = pet;
    if(pairedOnly)refreshPairedOwnerMaterials(state);
    rememberPairedOwner(state);
    const inward = pet.__hobunjiShoulderFacingInward === true; // The existing animation alone decides when the two stages swap.
    const ownerFrontOrder = shoulderPetFaceSortRank('owner-front', inward); // The front view sees the pet on top in the inward pose.
    const ownerBackOrder = shoulderPetFaceSortRank('owner-back', inward); // The reverse view sees the opposite layering.
    const petOrder = SHOULDER_PET_RENDER_ORDERS.pet; // Independent of which animal card survives backface culling.
    const avatar = pet.avatarRef;
    if(pairedOnly)rememberPairedPet(avatar);

    // Draw the owner/pet as one depth-tested, depth-write-free portrait stack.
    syncShoulderOwnerOverlayDepth(state, true);
    setShoulderPartDepthWrite(state.frontMaterial, false);
    setShoulderPartDepthWrite(state.backMaterial, false);
    if (state.frontMesh) state.frontMesh.renderOrder = ownerFrontOrder;
    if (state.backMesh && state.backMesh !== state.frontMesh) state.backMesh.renderOrder = ownerBackOrder;
    for (const [mesh, face] of [[avatar?.frontPlane, 'front'], [avatar?.backPlane, 'back']]) {
      if (!mesh) continue;
      setShoulderPartDepthWrite(mesh.material, false);
      mesh.renderOrder = petOrder;
      mesh.userData = mesh.userData || {};
      mesh.userData.hobunjiShoulderPortraitFace = face;
    }
    // Split and replacement skinned cards share the same portrait-stage rank as
    // their source face in the optional manual sorter; split-layer parity
    // supplies the actual source renderOrder and its small in-face epsilon.
    for (const mesh of avatar?.group?.children || []) {
      if (mesh?.userData?.hobunjiShoulderSplitOverlay !== true) continue;
      const face = shoulderPetPortraitFace(mesh, avatar);
      if (face) {
        mesh.userData.hobunjiShoulderPortraitFace = face;
        if(pairedOnly)setShoulderPartDepthWrite(mesh.material,false); // Parity need not invalidate a shader just for this depth toggle.
      }
    }
    // The owner front remains in its regular held-object stencil.
    if (!pairedOnly && state.frontMesh?.isMesh && isFrontPortraitMesh(state.frontMesh)) {
      if (!hasLayer(state.frontMesh, FRONT_PORTRAIT_MASK_LAYER)) state.frontMesh.layers.enable(FRONT_PORTRAIT_MASK_LAYER);
      if (!frontPortraitRegistry.has(state.frontMesh)) frontPortraitRegistry.add(state.frontMesh);
    }
    // The mask follows the same view as the color pass. Three culls the hidden pet card.
    if(pairedOnly && petForegroundStencilParts.size)syncPetForegroundStencil(null,false);
    if (camera && !pairedOnly) {
      const needsPetMask = xrayRule('weapon.frontPlaneMask') !== 'off' || xrayRule('hand.frontPlaneMask') !== 'off'; // The default color pass needs no camera-side solve.
      if (needsPetMask || petForegroundStencilParts.size) {
        syncPetForegroundStencil(pet, needsPetMask && shoulderViewIsFront(camera, state.frontMesh) === inward);
      }
    }
    window.HobunjiShoulderSplitLayerParity?.syncAvatar?.(avatar); // The split halves inherit face-specific render order, material and stencil in the same frame.
    lastShoulderPetDecision = {
      active: true, mode: pairedOnly ? 'paired-portrait-depth' : 'owner-portrait-stages', pairedOnly, xrayEnabled:true, inwardFrontPose: inward,
      frontForeground: inward, backForeground: !inward,
      petFrontOrder: petOrder, petBackOrder: petOrder,
      ownerFrontOrder, ownerBackOrder,
      ownerDepthWrite: false, petDepthWrite: false,
      ownerOverlayDepthWriteFree: ownerOverlayMaterialDepths.size,
      pairedFaceSort: true, // The private sorter places a pet above/below ALL owner sprites in its face stage.
    };
    if (avatar?.group) {
      avatar.group.userData = avatar.group.userData || {};
      avatar.group.userData.hobunjiShoulderPetLayering = {
        ...lastShoulderPetDecision, xrayEnabled: true,
        depthMode: pairedOnly ? 'depth-tested-paired-portrait-color' : 'depth-tested-owner-portrait-stage-xray',
        recentChange: 'From the owner’s front, the pet peeks out from behind in the outward pose and draws in front in the inward pose.',
      };
    }
  }

  const maskedHands = new Set(); // Procedural hands the front-plane rule masks in the current world frame.
  let lastHandsBehindFrontPlane = 0; // Diagnostics: hands hidden under their holder's front art this frame.
  let airborneDepthRebuilds = 0; // Counts raised-gear frames that rebuilt ordinary depth without horizon masks.
  let backgroundDepthMeshesExcluded = 0; // Counts background depth submissions suppressed from gear/shell depth replays.

  // The later held-overlay pass cannot be ordered in front of/behind an earlier
  // portrait using color-list ranks. Its owner-specific stencil is a DIRECT rule.
  function heldPriorityLayer() {
    return xrayRule('weapon.followHandLayer') === 'off' ? 'item.weapons' : 'actor.hands';
  }
  function isPortraitMaskedGear(object) {
    const data = object?.userData;
    if (data?.hobunjiHeldObjectPlane !== true || data.hobunjiProceduralFoot === true) return false;
    if (data.hobunjiProceduralHand === true) return maskedHands.has(object) && xrayRule('hand.frontPlaneMask') !== 'off';
    return xrayRule('weapon.frontPlaneMask') !== 'off'; // Held color order never overrides the owner's front-art stencil.
  }

  // Hands: a hand with a part behind its holder's front portrait plane (camera on the front side) must not
  // show through the front art, and neither may its shell outline (the loops around a gripping hand). The hand
  // joins the same stencil mask the weapons use and loses its shell layer while it is behind the plane.
  const handPlaneInverse = new THREE.Matrix4(); // Scratch: portrait plane's world->local transform.
  const handPlaneLocal = new THREE.Vector3(); // Scratch: hand origin in plane space (only when it has no geometry box).
  const handPlaneCamera = new THREE.Vector3(); // Scratch: camera in plane space.
  const HAND_BEHIND_PLANE_EPS = 0.01; // Camera must be at least this far in front of the plane for front art to be on screen.
  const handShellSuppressed = new WeakSet(); // Hands whose shell layer this rule switched off.
  const handWingHidden = new WeakSet(); // Wing-continuation sub-meshes this rule hid with their hand.
  const hiddenWingsByHand = new WeakMap(); // Track actual hidden wings even if a rig rebuild reparents them.

  function restoreFrontPlaneHand(mesh) {
    maskedHands.delete(mesh);
    if (handShellSuppressed.delete(mesh)) mesh.layers.enable(SHELL_LAYER);
    const wings = hiddenWingsByHand.get(mesh);
    if (wings) {
      for (const wing of wings) if (handWingHidden.delete(wing)) wing.visible = true;
      hiddenWingsByHand.delete(mesh);
    }
  }

  const handToPlane = new THREE.Matrix4(); // Scratch: hand local -> portrait plane space.
  const handCorner = new THREE.Vector3(); // Scratch: one corner of the hand geometry box in plane space.
  const handProbe = { cameraZ: NaN, handMinZ: NaN, handMaxZ: NaN, hands: 0 }; // Last evaluated plane-space numbers, for diagnostics.
  const HAND_PART_BEHIND_EPS = 0.03; // How far a part must reach behind the plane before the hand counts as behind it.

  // The furthest-behind point of the hand (lowest plane-space z). A gripping hand usually straddles the card, so
  // its centre alone says "in front" even while part of it, and its outline, sits behind the front art.
  function handBehindFrontPlane(hand, portrait, camera) {
    if (!hand.matrixWorld || !portrait.matrixWorld || !camera.matrixWorld) return false;
    handPlaneInverse.copy(portrait.matrixWorld).invert();
    handPlaneCamera.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(handPlaneInverse);
    handProbe.hands++;
    handProbe.cameraZ = handPlaneCamera.z;
    if (!(handPlaneCamera.z > HAND_BEHIND_PLANE_EPS)) return false; // Camera is not on the front side: no front art is on screen to hide under.
    const geometry = hand.geometry;
    if (geometry && !geometry.boundingBox) geometry.computeBoundingBox?.(); // Once per geometry.
    let minZ, maxZ;
    if (geometry?.boundingBox && handToPlane.multiplyMatrices) {
      handToPlane.multiplyMatrices(handPlaneInverse, hand.matrixWorld);
      const { min, max } = geometry.boundingBox;
      minZ = Infinity; maxZ = -Infinity;
      for (let i = 0; i < 8; i++) {
        const z = handCorner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(handToPlane).z;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    } else {
      handPlaneLocal.setFromMatrixPosition(hand.matrixWorld).applyMatrix4(handPlaneInverse); // No geometry box: the mesh origin alone.
      minZ = maxZ = handPlaneLocal.z;
    }
    handProbe.handMinZ = minZ; handProbe.handMaxZ = maxZ;
    return minZ < -HAND_PART_BEHIND_EPS; // +z is the front face of a portrait card.
  }

  function updateFrontPlaneHands(held, scene, camera, ruleOverride = null) {
    // Per-hand state rather than clear-and-rebuild: the world is rendered more than once per frame and a pass
    // that collects no hands must not un-mask the ones an earlier pass decided about.
    const rule = ruleOverride ?? xrayRule('hand.frontPlaneMask');
    let frontByOwner = null; // Owner -> front portrait, built once per call and only if a hand needs it.
    for (const mesh of held) {
      if (mesh.userData?.hobunjiProceduralHand !== true) continue;
      let masked = rule === 'always';
      if (rule === 'behind') {
        if (!frontByOwner) {
          frontByOwner = new Map();
          for (const portrait of collectVisible(frontPortraitRegistry, scene)) {
            const owner = portraitStencilOwner(portrait, scene);
            if (owner && !frontByOwner.has(owner)) frontByOwner.set(owner, portrait);
          }
        }
        const owner = portraitStencilOwner(mesh, scene);
        const portrait = owner ? frontByOwner.get(owner) : null;
        masked = !!portrait && handBehindFrontPlane(mesh, portrait, camera);
      }
      if (masked) {
        maskedHands.add(mesh);
        if (hasLayer(mesh, SHELL_LAYER)) { mesh.layers.disable(SHELL_LAYER); handShellSuppressed.add(mesh); }
      } else {
        restoreFrontPlaneHand(mesh);
      }
      // A parrot hand's wing continuation is a separate sub-mesh (portrait-occluded wing layer) that is not a held
      // plane; it follows the hand: hidden, outline included, while the hand is behind the front plane.
      const siblings = mesh.parent?.children;
      if (siblings) for (const sibling of siblings) {
        if (sibling === mesh || !sibling.isMesh || sibling.userData?.hobunjiPortraitOccludedWingLayer !== true) continue;
        if (masked) {
          if (sibling.visible) {
            sibling.visible = false; handWingHidden.add(sibling);
            let wings = hiddenWingsByHand.get(mesh); // Allocated only when the mask actually hides a wing.
            if (!wings) hiddenWingsByHand.set(mesh, wings = new Set());
            wings.add(sibling);
          }
        } else if (handWingHidden.has(sibling)) {
          sibling.visible = true;
          handWingHidden.delete(sibling);
        }
      }
    }
    if (maskedHands.size > 8) for (const mesh of maskedHands) if (!mesh.parent) restoreFrontPlaneHand(mesh); // Dropped rigs must not retain suppressed shell or wing state.
    lastHandsBehindFrontPlane = maskedHands.size;
  }

  function portraitStencilOwner(mesh, scene) {
    // Scene-sibling NPC/hostile holders cannot be resolved by ancestry alone.
    // Their creation-time owner tag connects them to the genuine portrait root.
    for (let node = mesh; node && node !== scene; node = node.parent) {
      // A shoulder pet drawn in FRONT is part of its carrier's composite silhouette:
      // its visible pixels must block that carrier's held tools in the later overlay.
      const shoulder = node.userData?.hobunjiShoulderPetLayering;
      if (shoulder?.active) {
        // External body roots are also classified as the player by actorRootForXrayMesh.
        // A background pet face must STOP owner resolution here or it would
        // inherit the player stencil anyway and hide the owner's held tool.
        if (!petForegroundStencilParts.has(mesh)) return null;
        return window.PlayerBodyTransformComposer?.getPlayerMesh?.() || null;
      }
      if (node.userData?.hobunjiHeldPortraitOwner) return node.userData.hobunjiHeldPortraitOwner;
    }
    // Resolve both portrait and equipment to the SAME actor, not whichever
    // nested hand/rig-scale pivot happens to hold this particular mesh.
    const actor = actorRootForXrayMesh(mesh, scene);
    if (actor?.isPlayer) return actor.root;
    let rigOwner = actor?.root || null; // Fall back for named animals and unusual NPC rigs.
    for (let node = mesh; node && node !== scene; node = node.parent) {
      if (node.userData?.hobunjiXrayActorRoot === true
          || String(node.name || '').startsWith('npc_walker_')
          || node.name === 'bandit_avatar_group') return node;
      if (!rigOwner && node.userData?.hobunjiCharacterRigScaleRoot === true) rigOwner = node;
    }
    return rigOwner;
  }

  const portraitSortPoint = new THREE.Vector3(); // Scratch projection of the standing actor, independent of its intersecting sprite angle.
  const PORTRAIT_SORT_DISTANCE = 2; // Tile radius for close player/NPC silhouettes that can cross each other.
  const PORTRAIT_SORT_ORDER = 2; // Common actor-body order; ordinary transparent items keep the existing Three.js sort keys.

  // User-editable draw order is purely a color-pass sort; front art is governed by its stencil switch.
  // Do not change material.depthTest, WebGL camera layer numbers or the protected depth replay sequence.
  function visualLayerFor(item) {
    const object = item?.object;
    const data = object?.userData || {};
    const material = item?.material || object?.material;
    const name = String(object?.name || '').toLowerCase();
    const materialName = String(material?.name || '').toLowerCase();
    if (isPresentationBackdrop(object)) return data.hobunjiDepthReplayInert === true
      || /^hobunji_cloud_/.test(name) || Number.isFinite(material?.userData?.skyLayerDepthNdc) ? 'sky' : 'distant';
    if (data.hobunjiShoulderPortraitFace === 'front') return 'actor.front';
    if (data.hobunjiShoulderPortraitFace === 'back') return 'actor.rear';
    if (data.hobunjiProceduralHand === true || data.hobunjiPortraitOccludedWingLayer === true) return 'actor.hands';
    if (data.hobunjiProceduralFoot === true) return 'actor.feet';
    if (data.hobunjiHeldObjectPlane === true || data.hobunjiWeaponAssemblyPart === true) return heldPriorityLayer(); // Shared hand priority by default, separable in Dev Companion.
    if (data.hobunjiPantsGarment === true) return 'garment.pants';
    if (/hat_xray|headwear|hat_plane/.test(name)) return 'garment.headwear';
    if (/skinned_front_material/.test(materialName) || /avatar_front_plane/.test(name)) return 'actor.front';
    if (/skinned_back_material/.test(materialName) || /avatar_back_plane/.test(name)) return 'actor.rear';
    if (/avatar|npc_walker|portrait|character/.test(name) || data.hobunjiXrayActorRoot === true) return 'actor.body';
    const kind = surfaceKindForObject(object);
    if (kind === 'base-ground' || kind === 'top-face-ground') return 'terrain';
    if (kind === 'path') return 'paths';
    if (kind === 'walkable-floor') return 'floors';
    if (kind === 'water' || kind === 'slush') return 'water';
    if (kind === 'billboard-grass') return 'foliage';
    if (Number(material?.alphaTest) > 0) return 'material.cutout';
    if (material?.transparent === true) return 'material.transparent';
    return 'material.opaque';
  }

  function protectedDrawPhase(item) {
    // Three's -100000 render-time pose sentinels must precede visible geometry;
    // >=900 overlay art and the 100000 cloud depth masks must retain their late
    // order. An editable visual category must never move these across a pass.
    const order = Number(item?.renderOrder) || 0;
    return order <= -10000 ? -1 : order >= 900 ? 1 : 0;
  }

  function withVisualSort(renderer, portraitOrder, draw, smoothCover = null) {
    const manual = xrayRule('layers.manualOrder') === 'on' && !!window.XrayHierarchy?.layerRank;
    const babyForegroundItem = item =>
      item?.object?.userData?.hobunjiFamilyBabyPhysicalCarry === true
      && Number(item.renderOrder) >= 30
      && window.XrayHierarchy?.get?.('baby.carrierForeground') !== 'off'; // Shared with both rank paths; stowed/dropped babies and opt-outs retain normal depth.
    if (!manual && !portraitOrder && !previouslyPresentedPet?.avatarRef && !smoothCover) return draw();
    if (!renderer.setTransparentSort) return draw();
    // Atlas mode draws wet covers before actor color; depth mode draws them after ordinary
    // transparent color so their real shaders test against existing actor/terrain depth.
    // Keep the regular comparator within each phase; no second scene submission.
    const installTransparentSort = compare => {
      if (!smoothCover) { renderer.setTransparentSort(compare); return; }
      const phaseCache = new Map(); // Once per transparent render item, not per comparison.
      const phase = item => {
        if (!phaseCache.has(item)) {
          const object = item.object, order = Number(item.renderOrder) || 0;
          const wetPhase = order > -10000 && order < 900 ? smoothCover(item) : false; // Early atlas or late physical-depth cover.
          phaseCache.set(item, order <= -10000 ? -2
            : wetPhase === 'depth-seal' ? 0.5 // Reuse an already scheduled colorless silhouette before late water.
            : object?.userData?.cloudForestAvatarDepthOccluder === true ? 2
            : object?.parent?.name === 'cloud_forest_mist_cylinders' && order >= 890 && order < 900 ? 3
            : order >= 900 ? 4 : wetPhase === 'overlay' ? 1.5 : wetPhase === 'late' ? 1 : wetPhase ? -1 : 0);
        }
        return phaseCache.get(item);
      };
      renderer.setTransparentSort((a, b) => phase(a) - phase(b) || compare(a, b));
    };
    if (smoothCover && !manual && !portraitOrder && !previouslyPresentedPet?.avatarRef) {
      // Native transparent sort keys when there is no existing actor sorter.
      installTransparentSort((a,b) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || b.z - a.z || a.id - b.id);
      try { return draw(); } finally { renderer.setTransparentSort(null); }
    }
    // The usual actor-only draw has neither manual categories nor shoulder
    // faces. Its rank and render order already live on the render item and
    // the portrait maps. Avoid four per-draw Maps and their per-comparison
    // lookups, without changing the actor depth or original tie-break rules.
    if (!manual && portraitOrder && !previouslyPresentedPet?.avatarRef) {
      const effectiveOrder = item => Number(item.renderOrder) || 0; // Same normalization as the full compositor.
      installTransparentSort((a, b) => comparePortraitDraws(
        a, b, portraitOrder.ranks, portraitOrder.extras, effectiveOrder));
      withVisualSort.ordinaryDraws = (withVisualSort.ordinaryDraws || 0) + 1; // Mobile diagnostics: lightweight actor sorts.
      try { return draw(); }
      finally { renderer.setTransparentSort(null); }
    }
    const rankCache = new Map(); // One classification per render item, not per sort comparison.
    const pairCache = new Map(); // Per-draw pet/owner face identity; no repeated ancestor scans inside sort comparisons.
    const orderCache = new Map(); // Whole-list effective render orders for pet/owner stages AND unrelated items.
    const inward = previouslyPresentedPet?.__hobunjiShoulderFacingInward === true; // Snapshot the observation pose for this draw.
    const activePetPortrait = !!previouslyPresentedPet?.avatarRef; // Enables the shared owner/pet actor-depth keys only when a pet is attached.
    const stowedCarry = activePetPortrait && window.Shattercasks?.backCarriedInfo?.(); // One lookup for this draw.
    const pairFace = item => {
      if (!pairCache.has(item)) {
        let face = shoulderPetDrawFace(item); // Normal owner/pet classification.
        if (stowedCarry && !face) {
          if (window.Shattercasks.isStowedSortMesh?.(item.object)) face = 'stowed-burden';
          else if (item.object?.userData?.shattercaskRearOverlay) face = 'owner-back'; // The carrier's replacement skinned rear card.
        }
        pairCache.set(item, face);
      }
      return pairCache.get(item);
    };
    const drawOrder = item => {
      if (!orderCache.has(item)) {
        const face = pairFace(item);
        // A stowed load uses the carrier's rear/burden/front sandwich even when the pet turns inward.
        let stage = null; // Local order of the carry, pet, or owner face inside the carrier's actor slot.
        if (face === 'stowed-burden') {
          stage = item.object.userData?.shattercaskKeepsOwnDepth
            ? SHOULDER_PET_RENDER_ORDERS.stowedDepthPart : SHOULDER_PET_RENDER_ORDERS.stowedBurden;
        } else if (face) stage = shoulderPetFaceSortRank(face, !stowedCarry && inward);
        let value = Number(item.renderOrder) || 0; // All unrelated transparent objects keep their ordinary order.
        if (stage !== null) {
          const mesh = item.object;
          const split = mesh?.userData?.hobunjiShoulderSplitOverlay === true;
          const owner = face === 'owner-front' || face === 'owner-back';
          const ownerBase = face === 'owner-front' ? shoulderPetPresentation?.frontMesh : shoulderPetPresentation?.backMesh;
          // Hat and auxiliary portrait layers follow their owner's stage before a foreground pet.
          value = stage + (split ? 0.01 : owner && mesh !== ownerBase ? 0.5 : 0);
        }
        orderCache.set(item, value);
      }
      return orderCache.get(item);
    };
    const petManualRankAnchor = manual ? Math.min(
      window.XrayHierarchy.layerRank('actor.front'), window.XrayHierarchy.layerRank('actor.rear')) : 0; // Reserve one manual-rank slot for the owner/pet composite.
    const rank = item => {
      if (!rankCache.has(item)) {
        const value = babyForegroundItem(item) ? 10000
          : pairFace(item) ? petManualRankAnchor + drawOrder(item) * 0.001
          : window.XrayHierarchy.layerRank(visualLayerFor(item));
        rankCache.set(item, value);
      }
      return rankCache.get(item);
    };
    const playerActorRank = portraitOrder?.ranks?.get(shoulderPetPresentation?.frontMesh)
      || portraitOrder?.ranks?.get(shoulderPetPresentation?.backMesh) || portraitOrder?.carrierRank || null; // All attached pet/owner portrait faces share the current player rank.
    const actorRankCache = new Map(); // Reuses actor lookup across pair comparisons without traversing the pet hierarchy.
    const actorRank = item => {
      if (!actorRankCache.has(item)) {
        const face = pairFace(item);
        actorRankCache.set(item, (activePetPortrait && face && playerActorRank ? playerActorRank : null)
          || portraitOrder?.ranks?.get(item.object) || portraitOrder?.extras?.get(item.object) || null);
      }
      return actorRankCache.get(item);
    };
    // Three's groupOrder comes from the closest ancestor Group, not the
    // mesh. A scene-sibling pet can inherit a different groupOrder than the
    // owner. Normalize only the paired entries to the owner's group key.
    let ownerGroupOrder=0;
    if(activePetPortrait)for(let node=shoulderPetPresentation?.frontMesh?.parent;node;node=node.parent){
      if(node.isGroup){ownerGroupOrder=Number(node.renderOrder)||0;break;}
    }
    const groupOrder=item=>activePetPortrait && pairFace(item)?ownerGroupOrder:item.groupOrder;
    // An owner/pet color stack defers depth. Its existing mist helper must
    // execute AFTER all ordinary color geometry and BEFORE native mist, even
    // if another Group or a manual visual rank would reverse these draws.
    // A uniform phase key (not a pairwise exception) preserves transitivity.
    const pairedPhaseCache = activePetPortrait ? new Map() : null;
    const pairedPhase = item => {
      if(!pairedPhaseCache)return 0;
      if(!pairedPhaseCache.has(item)){
        const object=item.object,order=Number(item.renderOrder)||0;
        const phase=order<=-10000?-1:
          object?.userData?.cloudForestAvatarDepthOccluder===true?1:
          object?.parent?.name==='cloud_forest_mist_cylinders' && order>=890 && order<900?2:
          order>=900?3:0;
        pairedPhaseCache.set(item,phase);
      }
      return pairedPhaseCache.get(item);
    };
    function pairedPhaseOrder(a,b){
      if(!pairedPhaseCache)return 0;
      const pa=pairedPhase(a),pb=pairedPhase(b);
      return pa-pb || (pa===1||pa===2 ? (Number(a.renderOrder)||0)-(Number(b.renderOrder)||0)||a.id-b.id : 0);
    }
    const legacyTransparent = (a, b) => pairedPhaseOrder(a,b) || (portraitOrder
      ? comparePortraitDraws(a, b, portraitOrder.ranks, portraitOrder.extras, drawOrder, actorRank)
      : groupOrder(a) - groupOrder(b) || drawOrder(a) - drawOrder(b) || b.z - a.z || a.id - b.id);
    const actorSortKeyCache = new Map(); // One stable key per transparent item while actor-depth sorting and manual layers coexist.
    const actorSortKey = item => {
      if (!actorSortKeyCache.has(item)) {
        const actor = actorRank(item);
        const face = pairFace(item);
        const category = babyForegroundItem(item) ? 10000 : window.XrayHierarchy.layerRank(visualLayerFor(item));
        actorSortKeyCache.set(item, actor && Number.isFinite(actor.depth)
          ? {
              primary: petManualRankAnchor, depth: -actor.depth,
              owner: Number(actor.owner?.id) || 0,
              stage: face ? drawOrder(item) : category,
            }
          : { primary: category, depth: 0, owner: 0, stage: drawOrder(item) });
      }
      return actorSortKeyCache.get(item);
    };
    const legacyOpaque = (a, b) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder
      || (a.material?.id || 0) - (b.material?.id || 0) || a.z - b.z || a.id - b.id;
    if (manual && renderer.setOpaqueSort) renderer.setOpaqueSort((a, b) => {
      const phaseA = protectedDrawPhase(a), phaseB = protectedDrawPhase(b);
      const boundary = a.groupOrder - b.groupOrder || phaseA - phaseB;
      if (boundary) return boundary; // Preserve group and reserved pre/post-render phases.
      return phaseA ? legacyOpaque(a, b) : rank(a) - rank(b) || legacyOpaque(a, b);
    });
    installTransparentSort(manual
      ? (a, b) => {
          const pairedBoundary=pairedPhaseOrder(a,b);
          if(pairedBoundary)return pairedBoundary;
          if(pairedPhase(a)===1 || pairedPhase(a)===2)return legacyTransparent(a,b);
          const phaseA = protectedDrawPhase(a), phaseB = protectedDrawPhase(b);
          const boundary = groupOrder(a) - groupOrder(b) || phaseA - phaseB;
          if (boundary) return boundary;
          if (phaseA) return legacyTransparent(a, b); // Depth masks, pose sentinels and final overlays cannot move by a UI rank.
          if (activePetPortrait && portraitOrder) {
            // The previous conditional actor-vs-actor override caused non-transitive
            // cycles with a shoulder pet, a nearby NPC and a third transparent item.
            // A shared tuple orders EVERY render item the same way: manual category,
            // then camera depth between actors, then the pet/owner's local face stage.
            const first = actorSortKey(a), second = actorSortKey(b);
            return first.primary - second.primary
              || first.depth - second.depth
              || first.owner - second.owner
              || first.stage - second.stage
              || a.id - b.id;
          }
          // Without a shoulder pet, retain the established actor-aware manual
          // category behavior; this patch must not globally reorder NPC gear.
          const actorA = portraitOrder?.ranks?.get(a.object) || portraitOrder?.extras?.get(a.object);
          const actorB = portraitOrder?.ranks?.get(b.object) || portraitOrder?.extras?.get(b.object);
          if (actorA && actorB && actorA.owner !== actorB.owner) return legacyTransparent(a, b);
          return rank(a) - rank(b) || legacyTransparent(a, b);
        }
      : legacyTransparent);
    try { return draw(); }
    finally {
      renderer.setTransparentSort(null);
      if (manual && renderer.setOpaqueSort) renderer.setOpaqueSort(null);
    }
  }

  function nearbyPortraitOrder(scene, camera, portraits) {
    const player = window.PlayerBodyTransformComposer?.getPlayerMesh?.();
    if (!player || !camera.projectionMatrix || !camera.matrixWorldInverse) return null;
    player.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    const playerWorld = player.matrixWorld.elements;
    const actors = new Map(); // A front/rear pair and any split materials share the same camera-depth key.
    const ranks = new Map();
    const orderAll = xrayRule('actors.order') !== 'near';
    for (const portrait of portraits) {
      if (portrait.renderOrder >= 900) continue; // A lying portrait keeps its bed overlay order.
      let owner = portraitStencilOwner(portrait, scene);
      for (let node = portrait; node && node !== scene; node = node.parent) {
        if (node.userData?.hobunjiShoulderPetLayering) { owner = player; break; }
      }
      if (!owner || (owner !== player && !String(owner.name).startsWith('npc_walker_'))) continue;
      if (!actors.has(owner)) {
        owner.updateWorldMatrix(true, false);
        const world = owner.matrixWorld.elements;
        // Every visible actor is ordered by its own camera depth, near or far, so the player never ends up
        // in front of a distant NPC's garment just because that NPC was outside the crossing radius.
        // Only actors close enough to cross planes with the player take part when actors.order is 'near'.
        const close = Math.hypot(world[12] - playerWorld[12], world[13] - playerWorld[13], world[14] - playerWorld[14]) <= PORTRAIT_SORT_DISTANCE;
        const depth = (close || orderAll) ? portraitSortPoint.set(world[12], world[13], world[14])
          .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix).z : NaN; // actors.order 'near' ranks only actors within the crossing radius.
        actors.set(owner, Number.isFinite(depth) ? { owner, depth, close } : null);
      }
      const rank = actors.get(owner);
      if (rank) ranks.set(portrait, rank);
    }
    if (!actors.get(player)) return null;
    let nearest = null;
    let count = 0;
    for (const rank of actors.values()) {
      if (!rank) continue;
      count++;
      if (!rank.close) continue; // The nearest-portrait protection is only about actors near the player.
      if (!nearest || rank.depth < nearest.depth
          || (rank.depth === nearest.depth && rank.owner.id > nearest.owner.id)) nearest = rank;
    }
    if (count < 2) return null;
    // Worn pants are separate meshes at renderOrder 28. They must sort alongside their wearer so a
    // more distant actor's pants never paint over a nearer actor's portrait; the portraits must ALSO
    // retain their normal depth writes so the owner's own front/back art can occlude its pants.
    const extras = new Map();
    if (xrayRule('pants.sortWithActor') !== 'off') for (const handle of window.PantsGarmentRenderer?.liveHandles?.() || []) {
      const mesh = handle?.mesh;
      if (!mesh?.parent || mesh.visible === false) continue; // Only an actually displayed cuff needs a solid-depth portrait.
      const rank = actors.get(portraitStencilOwner(mesh, scene));
      if (rank) extras.set(mesh, rank);
    }
    // A carried Burden (held baby at 30, stowed Burden at 2.15 between the 2.05 rear and 2.25 front
    // portrait passes) belongs to the player's actor slot. Unranked, it compared its raw renderOrder
    // against the ranked portrait's PORTRAIT_SORT_ORDER (2) and drew after the carrier's front face,
    // so a back-stowed baby showed through the parent's chest whenever another actor was nearby.
    const carrierRank = actors.get(player);
    for (const mesh of window.Shattercasks?.carrierSortMeshes?.() || [])
      if (mesh?.parent && mesh.visible !== false && !ranks.has(mesh)) extras.set(mesh, carrierRank);
    return { ranks, extras, nearest, count, carrierRank }; // Exact player rank even if a replacement portrait has not entered the registry.
  }

  function comparePortraitDraws(a, b, ranks, extras = null, effectiveOrder = null, resolveActorRank = null) {
    const actorA = resolveActorRank ? resolveActorRank(a) : ranks.get(a.object) || extras?.get(a.object);
    const actorB = resolveActorRank ? resolveActorRank(b) : ranks.get(b.object) || extras?.get(b.object);
    const aOrder = effectiveOrder ? effectiveOrder(a) : a.renderOrder;
    const bOrder = effectiveOrder ? effectiveOrder(b) : b.renderOrder;
    // Three r128 compares group, render order, projected Z, then object ID.
    // A ranked portrait substitutes the actor's depth and keeps the original
    // front/back/shoulder layer order within that one actor. Garments ranked
    // with their wearer draw right after that wearer's portrait (renderOrder).
    return (actorA ? 0 : a.groupOrder) - (actorB ? 0 : b.groupOrder)
      || (actorA ? PORTRAIT_SORT_ORDER : aOrder) - (actorB ? PORTRAIT_SORT_ORDER : bOrder)
      || (actorB?.depth ?? b.z) - (actorA?.depth ?? a.z)
      || (actorA?.owner.id ?? a.id) - (actorB?.owner.id ?? b.id)
      || aOrder - bOrder
      || a.id - b.id;
  }

  function withPortraitDrawOrder(renderer, order, draw, protectNearPortrait = false, smoothCover = null) {
    if ((!order && xrayRule('layers.manualOrder') !== 'on' && !previouslyPresentedPet?.avatarRef && !smoothCover) || !renderer.setTransparentSort) return draw();
    const changed = new Set(); // Depth-write states of pants-free distant portraits, restored even on an interrupted draw.
    if (protectNearPortrait && order) {
      const pantsRanks = new Set(order.extras?.values() || []); // A wearer needs its real portrait depth to stop the pants drawn immediately afterward.
      for (const [mesh, rank] of order.ranks) {
        if (rank === order.nearest || rank.close === false || pantsRanks.has(rank)) continue;
        // Without pants, preserve the original crossed-portrait protection: a distant actor's
        // forward-leaning PNG should not punch physical depth across the nearer actor's art.
        // Only pants wearers must keep their portrait's alpha-tested depth so their own cuffs,
        // and the cuffs of other actors, cannot x-ray through a solid portrait pixel.
        forEachMaterial(mesh.material, material => {
          if (!material.depthWrite) return; // Shoulder-pet compositor owns its own special depth-write-free portrait stack.
          material.depthWrite = false;
          changed.add(material);
        });
      }
    }
    let stowedDepthMaterials; // Restore limb materials before any subsequent depth or shell pass.
    try {
      if (protectNearPortrait && previouslyPresentedPet?.avatarRef) {
        for (const mesh of window.Shattercasks?.stowedDepthParts?.() || []) {
          forEachMaterial(mesh.material, material => {
            if (material.transparent) return;
            (stowedDepthMaterials ||= []).push(material);
            material.transparent = true; // Use the pet's color sort queue, retaining real depth tests and writes.
          });
        }
      }
      return withVisualSort(renderer, order, draw, smoothCover);
    } finally {
      for (const material of changed) material.depthWrite = true;
      if (stowedDepthMaterials) for (const material of stowedDepthMaterials) material.transparent = false;
    }
  }

  function rankedHeldOverlayOrder(portraitOrder, meshes, scene) {
    if (!portraitOrder?.ranks?.size) return null;
    // Pant garments moved from the world draw into the foot overlay. Preserve their
    // owner's cross-actor transparent sort even with the default manual sorter OFF.
    // Do not apply that sort to unrelated tools or feet outside explicit manual mode.
    if (xrayRule('layers.manualOrder') !== 'on') {
      if (xrayRule('pants.sortWithActor') === 'off') return null;
      return meshes.some(mesh => mesh.userData?.hobunjiPantsGarment === true && portraitOrder.extras?.has(mesh))
        ? portraitOrder : null;
    }
    const byOwner = new Map(); // Reuses the base portrait's actor-depth ranks for gear/hand draw entries.
    for (const rank of portraitOrder.ranks.values()) if (rank?.owner) byOwner.set(rank.owner, rank);
    const extras = new Map(portraitOrder.extras || []); // Existing pants continue to share their own actor's priority.
    for (const mesh of meshes) {
      const rank = byOwner.get(portraitStencilOwner(mesh, scene));
      if (rank) extras.set(mesh, rank);
    }
    return { ...portraitOrder, extras };
  }

  function assignPortraitStencilOwners(gearMeshes, portraits, scene) {
    const gearOwners = new Set(); // Only owners with a visible held weapon need a front-portrait stencil entry.
    for (const mesh of gearMeshes) {
      if (!isPortraitMaskedGear(mesh)) continue;
      const root = portraitStencilOwner(mesh, scene);
      if (root) gearOwners.add(root);
    }
    const ownerIds = new Map(); // Actor root -> unique 1..63 ID packed into stencil bits 2..7, per world frame.
    const maskedPortraits = []; // Registered front planes whose owner has weapon art in this frame's overlay.
    for (const portrait of portraits) {
      const owner = portraitStencilOwner(portrait, scene);
      if (!owner || !gearOwners.has(owner)) continue;
      let id = ownerIds.get(owner);
      if (!id) {
        if (ownerIds.size >= FRONT_PORTRAIT_MAX_OWNERS) continue; // Overflow fails open, never masks someone else's weapon.
        id = ownerIds.size + 1;
        ownerIds.set(owner, id);
      }
      maskedPortraits.push(portrait);
    }
    const gearIds = new Map(); // Held mesh -> owning stencil ID, reused across all elevation/water groups.
    for (const mesh of gearMeshes) {
      if (!isPortraitMaskedGear(mesh)) continue;
      const id = ownerIds.get(portraitStencilOwner(mesh, scene));
      if (id) gearIds.set(mesh, id);
    }
    return { portraits: maskedPortraits, ownerIds, gearIds };
  }

  function isLegacyHeldPlane(object) {
    if (!object?.isMesh || object.isInstancedMesh || object.isSkinnedMesh) return false;
    if (object.userData?.hobunjiFamilyBabyPhysicalCarry && xrayRule('baby.carrierForeground') === 'on') return false; // A held infant is physical PNG art, never a weapon-plane replay.
    if (object.userData?.hobunjiProceduralFoot === true || object.userData?.hobunjiPantsGarment === true) return false; // Lower-body parts belong to the water registry, not the legacy weapon-order heuristic.
    if (object.userData?.hobunjiHeldObjectPlane === true) return true;
    return Math.abs(Number(object.renderOrder) - LEGACY_HELD_RENDER_ORDER) < 1e-6;
  }

  function forEachMaterial(material, fn) {
    if (Array.isArray(material)) {
      for (const entry of material) if (entry) fn(entry);
      return;
    }
    if (material) fn(material);
  }

  // Change material state once on entry/discovery, never per replay/pass.
  function restoreOpaqueSurfaceMaterial(material) {
    const state = opaqueSurfaceMaterialStates.get(material);
    if (!state) return;
    opaqueSurfaceMaterialStates.delete(material);
    material.removeEventListener?.('dispose', state.onDispose);
    material.transparent = state.transparent;
    material.depthWrite = state.depthWrite;
    material.depthTest = state.depthTest;
    // The slush texture loader may have installed its mask while opaque.
    material.opacity = state.slush && material.alphaMap ? 1 : state.opacity;
    if (state.slush) {
      if (state.slushFlag === undefined) delete material.userData.hobunjiOpaqueSlush;
      else material.userData.hobunjiOpaqueSlush = state.slushFlag;
    }
    if (state.uniform) state.uniform.value = state.uniformValue;
    material.needsUpdate = true;
  }

  function applyOpaqueSurfaceMaterial(material, slush) {
    if (!material || opaqueSurfaceMaterialStates.has(material)) return;
    const uniform = material.uniforms?.uHobunjiOpaqueSurface
      || (material.name === 'persistent_textured_waterfall_material' ? material.uniforms?.uOpacity : null);
    const state = { transparent: material.transparent, depthWrite: material.depthWrite,
      depthTest: material.depthTest, opacity: material.opacity, slush, uniform,
      slushFlag: material.userData?.hobunjiOpaqueSlush,
      uniformValue: uniform?.value, onDispose: () => restoreOpaqueSurfaceMaterial(material) };
    opaqueSurfaceMaterialStates.set(material, state);
    material.addEventListener?.('dispose', state.onDispose);
    material.transparent = false;
    material.depthWrite = true;
    material.depthTest = true;
    material.opacity = 1;
    if (slush) material.userData.hobunjiOpaqueSlush = true;
    if (uniform) uniform.value = 1;
    material.needsUpdate = true;
  }

  function applyOpaqueSurface(mesh) {
    const water = isWaterSurface(mesh); // Never turn unrelated materials in mixed slush meshes opaque.
    const slush = isSlushSurface(mesh);
    if (!water && !slush) return;
    forEachMaterial(mesh.material, material => {
      if (water || material.userData?.environmentSurfaceMicroPlateauMaterial === 'slush')
        applyOpaqueSurfaceMaterial(material, !water && slush);
    });
  }

  function setOpaqueWaterNoReplays(value) {
    const next = value === true;
    if (next === opaqueWaterNoReplays) return next;
    opaqueWaterNoReplays = next;
    lastSceneScan = new WeakMap(); // Rediscover replacements and late tags at either transition.
    if (next) {
      if (classificationScheduled) flushClassification();
      for (const mesh of tintCoverRegistry.all) applyOpaqueSurface(mesh);
    } else {
      for (const material of opaqueSurfaceMaterialStates.keys()) restoreOpaqueSurfaceMaterial(material);
    }
    return next;
  }

  function prepareLight(light) {
    if (!light?.isLight || preparedLights.has(light)) return;
    // Held and replayed-water passes use private camera layers. Keep lights on
    // both so any future lit material behaves exactly like the normal base pass.
    light.layers.enable(HELD_OVERLAY_LAYER);
    light.layers.enable(WATER_REPLAY_LAYER);
    preparedLights.add(light);
  }

  function isAuthoredInkPlane(mesh) {
    // Only flat authored sprite/billboard art carries its outline in its PNG.
    // GLB hands/feet and genuinely volumetric held objects retain their
    // inverted shell and their independent ground/water depth treatment.
    if (mesh?.userData?.hobunjiProceduralHand === true || mesh?.userData?.hobunjiProceduralFoot === true) return false;
    const data = mesh?.userData || {}; // Mesh-authored art classification; never infer from a material shared with 3D props.
    // Pants are a deformable PNG-textured GRID (BufferGeometry), not PlaneGeometry;
    // their opaque art already includes ink and must never acquire shell outlines.
    return data.hobunjiPantsGarment === true || data.noOutline === true || data.isPngPlane === true
      || data.hobunjiWeaponAssemblyPart === true || data.isBillboard === true
      || data.isWildernessGrassChunk === true || data.isRichFoliageBillboard === true
      || mesh?.geometry?.type === 'PlaneGeometry';
  }

  function enforceHeldMesh(mesh) {
    if (!mesh?.isMesh) return false;
    let repaired = false;
    mesh.userData = mesh.userData || {};

    if (mesh.userData.hobunjiHeldObjectPlane !== true) {
      mesh.userData.hobunjiHeldObjectPlane = true;
      repaired = true;
    }
    mesh.userData.hobunjiLegacyRenderOrder = LEGACY_HELD_RENDER_ORDER;
    if (isAuthoredInkPlane(mesh)) {
      mesh.userData.noOutline = true; // Author-supplied ink must never acquire a synthetic black shell.
      if (hasLayer(mesh, SHELL_LAYER)) {
        mesh.layers.disable(SHELL_LAYER); // Retains default, held-overlay and water/x-ray depth layers.
        repaired = true;
      }
    }

    // Neutral renderOrder restores Three's ordinary positioning semantics in
    // any non-overlay/debug view. The selective depth replay supplies the one
    // exceptional ground-x-ray rule.
    if (mesh.renderOrder !== 0 && mesh.userData?.hobunjiWeaponAssemblyPart !== true) {
      lastHeldOrderNormalization = { mesh: String(mesh.name || mesh.type || 'held mesh').slice(0, 90),
        from: Number(mesh.renderOrder), to: 0 };
      heldOrderNormalizations++; // The authored value is not the live overlay layer; record when the renderer replaces it.
      mesh.renderOrder = 0;
      repaired = true;
    } // Ordered multi-sprite weapon children retain their deliberate back→fuel→fire→front draw order; the ordinary held haft still normalizes to 0.
    if (!hasLayer(mesh, DEFAULT_LAYER)) {
      mesh.layers.enable(DEFAULT_LAYER);
      repaired = true;
    }
    if (!hasLayer(mesh, HELD_OVERLAY_LAYER)) {
      mesh.layers.enable(HELD_OVERLAY_LAYER);
      repaired = true;
    }

    // Recolor/mastery refreshes can replace a material object. Repair the
    // CURRENT material instead of assuming the creation-time material survives.
    forEachMaterial(mesh.material, (material) => {
      if ('depthTest' in material && material.depthTest !== true) {
        material.depthTest = true;
        repaired = true;
      }
    });

    if (repaired) invariantRepairCount++;
    return repaired;
  }

  function markHeldPlane(mesh, knownScene = null) {
    if (!mesh?.isMesh) return false;
    const already = heldMeshes.has(mesh) || mesh.userData?.hobunjiHeldObjectPlane === true;
    heldMeshes.add(mesh);
    heldRegistry.add(mesh, knownScene);
    enforceHeldMesh(mesh);
    if (!already) heldCount++;
    return !already;
  }

  function markWaterOccludedMesh(mesh, knownScene = null) {
    if (!mesh?.isMesh) return false;
    mesh.userData = mesh.userData || {};
    const already = waterOccludedMeshes.has(mesh); // A preloaded semantic tag is not registration; count it on the first real compositor adoption.
    mesh.userData.hobunjiWaterOccludedBySurface = true;
    waterOccludedMeshes.add(mesh);
    waterOccludedRegistry.add(mesh, knownScene);
    if (!hasLayer(mesh, FOOT_WATER_MASK_LAYER)) mesh.layers.enable(FOOT_WATER_MASK_LAYER); // Retain compatibility for diagnostic/older foot consumers.
    if (!hasLayer(mesh, HELD_OVERLAY_LAYER)) mesh.layers.enable(HELD_OVERLAY_LAYER); // Submerged feet and pants may receive ordinary-depth water tint.
    if (!already) {
      waterOccludedMeshCount++;
      if (mesh.userData.hobunjiPantsGarment === true) pantsXrayRegistrations++;
    }
    return !already;
  }

  function enforceGroundMesh(mesh) {
    if (!mesh?.isMesh) return false;
    let repaired = false;
    mesh.userData = mesh.userData || {};
    if (mesh.userData.hobunjiHeldGroundReplay !== true) {
      mesh.userData.hobunjiHeldGroundReplay = true;
      repaired = true;
    }
    // Additive only: never remove the normal world/material-ID layers.
    if (!hasLayer(mesh, GROUND_REPLAY_LAYER)) {
      mesh.layers.enable(GROUND_REPLAY_LAYER);
      repaired = true;
    }
    return repaired;
  }

  function markGroundMesh(mesh, kind = groundKind(mesh), knownScene = null) {
    if (!mesh?.isMesh || !kind) return false;
    const already = groundMeshes.has(mesh) || mesh.userData?.hobunjiHeldGroundReplay === true;
    groundMeshes.add(mesh);
    groundRegistry.add(mesh, knownScene);
    enforceGroundMesh(mesh);
    if (kind === 'interior-floor' && hasAncestorFlag(mesh, 'hobunjiPlayerFarmhouseInterior') && !countedFarmhouseFloors.has(mesh)) {
      countedFarmhouseFloors.add(mesh);
      farmhouseFloorCount++; // Registration can happen after the generic interior floor was already scanned.
    }
    if (!already) {
      groundCount++;
      if (kind === 'grass') grassCount++;
      else if (kind === 'road') roadCount++;
      else if (kind === 'terrain') terrainCount++;
      else if (kind === 'interior-floor') interiorFloorCount++;
    }
    return !already;
  }

  function classifyObject(object, knownScene = null) {
    if (!object) return;
    if (object.isLight) prepareLight(object);
    if (!object.isMesh) return;
    // The normal shell pass uses layer membership directly, even for art that never joins held replay.
    if (hasLayer(object, SHELL_LAYER) && isAuthoredInkPlane(object)) object.layers.disable(SHELL_LAYER);
    if (isPresentationBackdrop(object)) backgroundDepthRegistry.add(object, knownScene); // Registered once, looked up only in the current scene.
    if (isLegacyHeldPlane(object)) markHeldPlane(object, knownScene);
    if (object.userData?.hobunjiWaterOccludedBySurface === true) markWaterOccludedMesh(object, knownScene);
    if (hasLayer(object, PNG_OCCLUDER_LAYER) || materialHasAlphaCutout(object.material)) pngDepthRegistry.add(object, knownScene);
    if (isFrontPortraitMesh(object)) {
      if (!hasLayer(object, FRONT_PORTRAIT_MASK_LAYER)) object.layers.enable(FRONT_PORTRAIT_MASK_LAYER);
      frontPortraitRegistry.add(object, knownScene);
      waterPortraitRegistry.add(object, knownScene);
    } else if (object.name === 'npc_avatar_back_plane' || object.name === 'player_avatar_back_plane'
      || (object.userData?.hobunjiShoulderSplitOverlay !== true
        && (object.userData?.hobunjiPlaneFace === 'front' || object.userData?.hobunjiPlaneFace === 'back'))) { // Standard animal cards (including rigged replacements); shoulder splits retain paired handling.
      waterPortraitRegistry.add(object, knownScene);
    }
    const surfaceKind = surfaceKindForObject(object); // Computed once for the three surface predicates below.
    if (isProtectedCover(object, surfaceKind)) protectedCoverRegistry.add(object, knownScene);
    if (isTintCover(object, surfaceKind)) {
      tintCoverRegistry.add(object, knownScene);
      if (opaqueWaterNoReplays) applyOpaqueSurface(object);
      if (!hasLayer(object, WATER_REPLAY_LAYER)) object.layers.enable(WATER_REPLAY_LAYER);
    }
    if (isWaterSurface(object)) {
      if (object.userData?.hobunjiWaterTileFootprint?.bounds) horizontalWaterRegistry.add(object, knownScene);
      if (!waterMeshes.has(object)) {
        waterMeshes.add(object);
        waterMeshCount++;
      }
    }
    const kind = groundKind(object, surfaceKind);
    if (kind) markGroundMesh(object, kind, knownScene);
    if (isTopFacesGroundSurface(object)) markTopFaceGroundMesh(object, knownScene); // Clip only upward cave-shell floor triangles in the depth rebuild, preserving walls and ceiling as real occluders.
  }

  function markTopFaceGroundMesh(mesh, knownScene = null) {
    const fresh = !topFaceGroundRegistry.has(mesh);
    topFaceGroundRegistry.add(mesh, knownScene);
    if (!fresh) return false;
    // The ground-depth restore pass draws the whole shell colorless. Its
    // walls already wrote identical depth in the rebuild pass, so only the
    // floor faces actually change anything there.
    if (!hasLayer(mesh, GROUND_REPLAY_LAYER)) mesh.layers.enable(GROUND_REPLAY_LAYER);
    topFaceGroundCount++;
    return true;
  }

  function materialHasAlphaCutout(material) {
    if (Array.isArray(material)) return material.some(entry => Number(entry?.alphaTest || 0) > 0);
    return Number(material?.alphaTest || 0) > 0;
  }

  function classifyTree(root) {
    if (!root) return;
    const knownScene = root.isScene && !root.parent ? root : null; // Only complete root walks prove every visited object's owning scene.
    classifyObject(root, knownScene);
    root.traverse?.((object) => {
      if (object !== root) classifyObject(object, knownScene);
    });
  }

  // Coalesced into a single flush per microtask turn rather than one
  // microtask per add() call: combat VFX (lunge trail stamps, swing-cone
  // ribbons) can call add() dozens of times within one frame, and each call
  // previously queued its own redundant full-tree classification pass.
  let pendingClassification = new Set();
  let classificationScheduled = false;

  // True when an ancestor of `object` is itself queued in `batch`: that
  // ancestor's classifyTree already visits `object`, so walking it again is
  // pure waste. A scene built bottom-up queues every nesting level, which
  // otherwise re-walked each descendant once per ancestor.
  function batchHasQueuedAncestor(batch, object) {
    for (let node = object.parent; node; node = node.parent) {
      if (batch.has(node)) return true;
    }
    return false;
  }

  function flushClassification() {
    classificationScheduled = false;
    if (!pendingClassification.size) return;
    const batch = pendingClassification;
    pendingClassification = new Set();
    const perf = window.PerfProfiler?.begin('held-overlay: pending classification');
    try {
      for (const object of batch) {
        if (batchHasQueuedAncestor(batch, object)) continue;
        classifyTree(object);
      }
    } finally { window.PerfProfiler?.end(perf); }
  }

  function queueClassification(objects) {
    for (const object of objects) pendingClassification.add(object);
    if (classificationScheduled) return;
    classificationScheduled = true;
    if (typeof queueMicrotask === 'function') queueMicrotask(flushClassification);
    else Promise.resolve().then(flushClassification);
  }

  // Scene.add has already been wrapped by natural-surface modules before this
  // file loads, so wrap BOTH the current Scene.add and Object3D.add. This catches
  // direct scene attachment as well as children created inside runtime groups.
  function wrapAdd(proto, marker) {
    const previousAdd = proto?.add;
    if (!proto || typeof previousAdd !== 'function' || previousAdd[marker]) return;
    function wrappedAdd(...objects) {
      const result = previousAdd.apply(this, objects);
      // Classification is deferred to one deduplicated flush (microtask, or
      // the start of the next render, whichever comes first). It previously
      // also ran synchronously here, walking every added subtree twice.
      queueClassification(objects); // also catches tags stamped just after add()
      return result;
    }
    wrappedAdd[marker] = true;
    wrappedAdd.__hobunjiHeldGroundXrayOriginal = previousAdd;
    proto.add = wrappedAdd;
  }

  wrapAdd(objectProto, '__hobunjiHeldGroundXrayObjectAdd');
  wrapAdd(sceneProto, '__hobunjiHeldGroundXraySceneAdd');

  // The periodic repair walk used to classify the whole scene in one go (~22 ms on a 9,000-node Cloud Forest, the
  // worst single stall in the frame). On a world frame it now runs as bounded slices of a snapshot of the same
  // nodes: identical per-node work and identical repair cadence (a walk is due 750 ms after the previous one
  // STARTED), just spread over a few frames. First scans, forced scans, and standalone due non-world scans
  // stay synchronous. Auxiliary draws do not interrupt a pending world job. Moved and detached subtrees
  // are skipped; additions are already covered by the add hooks.
  const SCAN_SLICE_BUDGET_MS = 3; // Per world frame; the clock is read every SCAN_SLICE_CHECK_NODES nodes.
  const SCAN_SLICE_CHECK_NODES = 48;
  const scanJobs = new WeakMap(); // scene -> { nodes, index } while a spread walk is in flight.
  let classificationScanSlices = 0;
  function advanceScanJob(scene, job) {
    const started = performance.now();
    const nodes = job.nodes;
    const perf = window.PerfProfiler?.begin('held-overlay: fallback classification');
    try {
      let sinceCheck = 0;
      while (job.index < nodes.length) {
        const object = nodes[job.index++];
        let root = object;
        while (root.parent) root = root.parent;
        if (root === scene) classifyObject(object, scene); // A moved subtree still has parents; validate its current root.
        // Charge every visited snapshot entry against the budget, even when its scene changed.
        if (++sinceCheck >= SCAN_SLICE_CHECK_NODES) {
          sinceCheck = 0;
          if (performance.now() - started >= SCAN_SLICE_BUDGET_MS) break;
        }
      }
    } finally { window.PerfProfiler?.end(perf); }
    classificationScanSlices++;
    if (job.index >= nodes.length) scanJobs.delete(scene);
  }

  function scanScene(scene, force = false, spread = false) {
    if (!scene?.isScene || retiredScenes.has(scene)) return;
    if (classificationScheduled) flushClassification(); // Registries must reflect every add() made before this scan/render.
    const job = scanJobs.get(scene);
    if (job && !force && (opaqueWaterNoReplays || allActorXrayDisabled || !lastSceneScan.has(scene))) {
      scanJobs.delete(scene); // A suspended or invalidated spread walk must not outlive the old selection mode.
      if (opaqueWaterNoReplays || allActorXrayDisabled) return;
    } else if (job) {
      if (!force && !opaqueWaterNoReplays) {
        if (spread) advanceScanJob(scene, job);
        return; // Auxiliary passes leave the pending job for the next base-world draw.
      }
      scanJobs.delete(scene); // A forced scan supersedes the in-flight job.
    }
    const now = performance.now();
    const previous = lastSceneScan.get(scene);
    // With every actor category off, seed an existing scene once and rely on the add hooks
    // and explicit registrations instead of repeatedly walking static terrain for x-ray casters.
    const interval = slowClassificationFallbackEnabled ? CLASSIFICATION_PILOT_INTERVAL_MS : FALLBACK_SCAN_INTERVAL_MS;
    if (!force && previous !== undefined && (opaqueWaterNoReplays || allActorXrayDisabled || now - previous < interval)) return;
    lastSceneScan.set(scene, now);
    classificationFullScans++;
    if (force) classificationForcedScans++;
    if (spread && !force && previous !== undefined && !scene.parent) {
      const nodes = [];
      scene.traverse(object => { nodes.push(object); }); // Same visit order as classifyTree: the root first, then every descendant.
      const spreadJob = { nodes, index: 0 };
      scanJobs.set(scene, spreadJob);
      advanceScanJob(scene, spreadJob);
      return;
    }
    const perf = window.PerfProfiler?.begin('held-overlay: fallback classification');
    const world = window.RenderHooks?.currentWorldFrame?.();
    const detail = world ? window.PerfProfiler?.begin(scene === world.scene ? 'held classification: active world' : 'held classification: auxiliary scene') : null;
    try { classifyTree(scene); }
    finally { window.PerfProfiler?.end(detail); window.PerfProfiler?.end(perf); }
  }

  // One upward walk finds both the owning root and whether any ancestor
  // (root included) is hidden.
  let walkVisible = true;
  function memoAncestor(node, memo) {
    let state = memo.get(node); // Cache shared ancestors only, not every registered leaf.
    if (state) { registryAncestorHits++; return state; }
    registryAncestorReads++;
    const parent = node.parent ? memoAncestor(node.parent,memo) : null;
    state = { root: parent ? parent.root : node, visible: node.visible !== false && (!parent || parent.visible) };
    memo.set(node,state);
    return state;
  }
  function walkToRoot(object, memo = null) {
    if (memo && object.parent) {
      const parent = memoAncestor(object.parent,memo);
      walkVisible = object.visible !== false && parent.visible; // Leaf state remains live.
      return parent.root;
    }
    let node = object;
    walkVisible = true;
    for (;;) {
      if (node.visible === false) walkVisible = false;
      if (!node.parent) return node;
      node = node.parent;
    }
  }

  // `others`, when given, receives the visible held/foot meshes that the
  // replay participant policy leaves to ordinary depth (see isReplayParticipant).
  function collectVisible(registry, scene, others = null, memo = null, filter = null) {
    const result = others ? collectVisible(registry, scene, null, memo, filter) : null;
    if (result) {
      const isFoot = registry === waterOccludedRegistry;
      return splitReplayParticipants(result, scene, others, isFoot, registry === heldRegistry); // Resolve owners once; nonparticipant held meshes still have their invariant repaired.
    }
    const perf = window.PerfProfiler?.begin('held-overlay: registry visibility');
    try {
      const visible = [];
      for (const object of registry.pending) {
        registry.pending.delete(object);
        if (!object?.isMesh) { registry.delete(object); continue; }
        const root = walkToRoot(object,memo);
        // Detached runtime meshes should not be kept alive by our registry.
        if (!root.isScene) registry.delete(object);
        else registry.place(object, root);
      }
      const bucket = registry.byScene.get(scene);
      if (!bucket) return visible;
      for (const object of bucket) {
        const root = walkToRoot(object,memo);
        if (root !== scene) {
          if (!root.isScene) registry.delete(object);
          else registry.place(object, root);
          continue;
        }
        if (walkVisible && (!filter || filter(object))) visible.push(object);
      }
      return visible;
    } finally { window.PerfProfiler?.end(perf); }
  }

  // gl.getParameter() is a synchronous GPU round-trip in Chrome: calling it
  // twice per world render stalled the CPU until every previously queued draw
  // had finished, defeating CPU/GPU pipelining (it was the single largest
  // self-time entry in a headless frame profile). A framebuffer's stencil
  // depth is fixed at allocation, so it is measured once per render target
  // (and once for the default canvas framebuffer) and reused afterwards.
  const stencilBitsByTarget = new WeakMap(); // Render target -> measured STENCIL_BITS.
  let defaultFramebufferStencilBits = null; // Measured STENCIL_BITS of the canvas framebuffer.
  let stencilBitsContext = null; // Invalidates the cache if the renderer's GL context is replaced.

  function currentFramebufferStencilBits(renderer) {
    try {
      if (renderer?.isWebGPURenderer === true) { // No GL context to ask; depth24plus-stencil8 when a stencil is attached.
        const target = renderer.getRenderTarget?.() || null, depthTexture = target?.depthTexture;
        // A depth texture without a stencil format replaces the stencil attachment, as on WebGL.
        const stencil = target ? target.stencilBuffer === true && (!depthTexture || depthTexture.format === THREE.DepthStencilFormat) : renderer.stencil !== false;
        return stencil ? 8 : 0;
      }
      const gl = renderer?.getContext?.();
      if (!gl) return 0;
      if (gl !== stencilBitsContext) {
        stencilBitsContext = gl;
        defaultFramebufferStencilBits = null;
      }
      const target = renderer.getRenderTarget?.() || null;
      if (!target) {
        if (defaultFramebufferStencilBits === null) defaultFramebufferStencilBits = Number(gl.getParameter(gl.STENCIL_BITS)) || 0;
        return defaultFramebufferStencilBits;
      }
      let bits = stencilBitsByTarget.get(target);
      if (bits === undefined) {
        bits = Number(gl.getParameter(gl.STENCIL_BITS)) || 0;
        stencilBitsByTarget.set(target, bits);
      }
      return bits;
    } catch (_) {
      return 0;
    }
  }

  function isBaseWorldPass(scene, camera) {
    if (!scene?.isScene || !camera?.isCamera || scene.overrideMaterial) return false;
    const mask = Number(camera.layers.mask) >>> 0; // Used to distinguish the ordinary world draw from dedicated replay/outline layers.
    // Outlines-on frames normally arrive with every layer enabled, while a
    // valid outlines-off world draw can use only Three's default layer. The
    // former MASK_ALL-only check silently bypassed the x-ray on those layer-0
    // frames. Requiring the default world bit accepts both forms but rejects
    // shell, material-ID, PNG-depth, held-overlay, and ground-replay passes.
    return mask === MASK_ALL || !!(mask & DEFAULT_LAYER_MASK);
  }

  function hideObjects(objects) {
    const states = new Map();
    for (const object of objects) {
      if (!object || states.has(object)) continue;
      states.set(object, object.visible);
      object.visible = false;
    }
    return states;
  }

  function restoreVisibility(states) {
    for (const [object, visible] of states) object.visible = visible;
  }

  function suppressDraws(objects, excludedMask = MASK_ALL) {
    const layers = new Map(); // Layer exclusion hides a draw without skipping its mesh children.
    for (const object of objects) {
      if (!object?.layers || layers.has(object)) continue;
      layers.set(object, object.layers.mask);
      object.layers.mask &= ~excludedMask;
    }
    return layers;
  }

  function restoreDraws(layers) {
    for (const [object, mask] of layers) object.layers.mask = mask;
  }

  function getSurfaceOcclusionDepthOnly(material) {
    const composerValue = surfaceComposer?.getDepthOnly?.(material);
    if (composerValue !== undefined) return composerValue;
    const uniform = material?.uniforms?.uHobunjiSurfaceOcclusionDepthOnly;
    return uniform && 'value' in uniform ? uniform.value : undefined;
  }

  function setSurfaceOcclusionDepthOnly(material, enabled) {
    const composerPrevious = surfaceComposer?.setDepthOnly?.(material, enabled);
    if (composerPrevious !== undefined) return composerPrevious;
    const uniform = material?.uniforms?.uHobunjiSurfaceOcclusionDepthOnly;
    if (!uniform || !('value' in uniform)) return undefined;
    const previous = uniform.value;
    uniform.value = enabled ? 1 : 0;
    return previous;
  }

  function saveMaterialState(states, material) {
    if (!material || states.has(material)) return;
    states.set(material, {
      colorWrite: material.colorWrite,
      depthWrite: material.depthWrite,
      depthTest: material.depthTest,
      depthFunc: material.depthFunc,
      alphaTest: material.alphaTest,
      stencilWrite: material.stencilWrite,
      stencilWriteMask: material.stencilWriteMask,
      stencilFunc: material.stencilFunc,
      stencilRef: material.stencilRef,
      stencilFuncMask: material.stencilFuncMask,
      stencilFail: material.stencilFail,
      stencilZFail: material.stencilZFail,
      stencilZPass: material.stencilZPass,
      surfaceOcclusionDepthOnly: getSurfaceOcclusionDepthOnly(material),
    });
  }

  function restoreMaterialStates(states) {
    for (const [material, state] of states) {
      material.colorWrite = state.colorWrite;
      material.depthWrite = state.depthWrite;
      material.depthTest = state.depthTest;
      material.depthFunc = state.depthFunc;
      if (state.alphaTest !== undefined) material.alphaTest = state.alphaTest;
      material.stencilWrite = state.stencilWrite;
      material.stencilWriteMask = state.stencilWriteMask;
      material.stencilFunc = state.stencilFunc;
      material.stencilRef = state.stencilRef;
      material.stencilFuncMask = state.stencilFuncMask;
      material.stencilFail = state.stencilFail;
      material.stencilZFail = state.stencilZFail;
      material.stencilZPass = state.stencilZPass;
      if (state.surfaceOcclusionDepthOnly !== undefined) {
        setSurfaceOcclusionDepthOnly(material, Number(state.surfaceOcclusionDepthOnly) > 0.5);
      }
    }
  }

  function useSpriteOcclusionCutout(object, material) {
    // Only tagged authored PNG planes use the stricter mask. Foliage, water,
    // and other protected covers keep their own alpha and depth rules.
    if (!hasLayer(object, PNG_OCCLUDER_LAYER) || !material.map || Number(material.alphaTest) <= 0) return;
    const maskCutoff = Number(window.HobunjiSpritePngSurface?.maskAlphaTest?.()) || 0.35; // The same minimum coverage used by the regular depth-writing sprite factory.
    material.alphaTest = Math.max(Number(material.alphaTest), maskCutoff);
  }

  function prepareNonGroundDepthMaterials(scene, visibleCandidates = null, colorMaskLocked = false) {
    const states = new Map();
    const processCandidate = (object) => {
      const isMesh = !!object?.isMesh;
      const isCelestialSprite = !!object?.isSprite && object.userData?.hobunjiNoOutline === true; // Used here to suppress only the sky-dome sun/moon sprites during this colorless replay.
      if (!isMesh && !isCelestialSprite) return;
      const forceCutoutDepth = isMesh && hasLayer(object, PNG_OCCLUDER_LAYER);
      const forceCoverDepth = isMesh && isProtectedCover(object); // Transparent water/slush and alpha-cutout grass must occlude held gear.
      // GPU color masking makes ordinary opaque materials safe to leave untouched.
      // Preserve colorWrite=false for custom callbacks in EITHER render hook:
      // a draw-end observer can distinguish a depth replay by material state too.
      const hasDrawHook = (object.onBeforeRender && object.onBeforeRender !== objectProto.onBeforeRender)
        || (object.onAfterRender && object.onAfterRender !== objectProto.onAfterRender);
      forEachMaterial(object.material, (material) => {
        const forceDepth = isMesh && (forceCutoutDepth || forceCoverDepth || Number(material?.alphaTest || 0) > 0);
        if (colorMaskLocked && !forceDepth && !hasDrawHook) return;
        saveMaterialState(states, material);
        material.colorWrite = false;
        if (forceCoverDepth) setSurfaceOcclusionDepthOnly(material, true);
        // PNG avatar planes intentionally disable normal depth writing for
        // avatar-vs-avatar ordering. For this temporary occlusion buffer only,
        // use the game's existing layer-4 convention and preserve the real
        // alpha-tested silhouette while making it capable of blocking a tool.
        // Celestial sprites keep their authored depthWrite=false; only their
        // accidental second color draw is suppressed during this replay.
        if (forceDepth) material.depthWrite = true;
        if (forceCutoutDepth) useSpriteOcclusionCutout(object, material);
      });
    };
    // The shell pass supplies a snapshot of its already-visible renderables;
    // other callers keep the original live traversal as a conservative fallback.
    if (visibleCandidates) {
      for (const object of visibleCandidates) {
        if (isStillVisibleInScene(object, scene)) processCandidate(object);
      }
    } else scene.traverseVisible(processCandidate);
    return states;
  }

  function prepareCutoutDepthMaterials(cutouts, protectedCover) {
    const states = new Map();
    for (const object of protectedCover) {
      forEachMaterial(object.material, material => {
        saveMaterialState(states, material);
        material.depthWrite = true; // Depth-only replay: keep visible base-pass cover pixels untouched.
        setSurfaceOcclusionDepthOnly(material, true);
      });
    }
    for (const object of cutouts) {
      forEachMaterial(object.material, (material) => {
        if (Number(material.alphaTest || 0) <= 0 && !hasLayer(object, PNG_OCCLUDER_LAYER)) return;
        saveMaterialState(states, material);
        material.depthWrite = true;
        useSpriteOcclusionCutout(object, material);
      });
    }
    return states;
  }

  function prepareFrontPortraitStencilMaterials(portraits, ownerIds, scene) {
    const states = new Map(); // Temporary state transaction: the visible portrait/material behavior is never changed permanently.
    for (const portrait of portraits) {
      const materials = Array.isArray(portrait.material) ? portrait.material : [portrait.material];
      const front = materials[0]; // Skinned portraits store front geometry in slot 0 and rear geometry in slot 1.
      const ownerId = ownerIds.get(portraitStencilOwner(portrait, scene)); // Match only this actor's held tools, not another NPC's weapon.
      if (!front || !ownerId) continue;
      for (const material of materials) {
        if (!material) continue;
        saveMaterialState(states, material);
        material.colorWrite = false;
        material.depthWrite = false; // Test against completed world depth; never overwrite walls, furniture, or the ground.
        const petForeground = portrait.userData?.hobunjiShoulderPetStencilForeground === true;
        material.stencilWrite = material === front || petForeground; // A foreground pet uses whichever front/back side is visible.
        if (!material.stencilWrite) continue;
        material.depthTest = true;
        material.depthFunc = THREE.LessEqualDepth; // Silhouette respects nearer world depth regardless of authored pet pose.
        material.stencilWriteMask = FRONT_PORTRAIT_STENCIL_MASK;
        material.stencilFunc = THREE.AlwaysStencilFunc;
        material.stencilRef = ownerId << 2;
        material.stencilFuncMask = FRONT_PORTRAIT_STENCIL_MASK;
        material.stencilFail = THREE.KeepStencilOp;
        material.stencilZFail = THREE.KeepStencilOp;
        material.stencilZPass = THREE.ReplaceStencilOp;
        if (material.map && Number(material.alphaTest) > 0) {
          const cutoff = Number(window.HobunjiSpritePngSurface?.maskAlphaTest?.()) || 0.35;
          material.alphaTest = Math.max(Number(material.alphaTest), cutoff);
        }
      } // Only solid pixels of the selected front portrait or foreground pet stamp owner bits.
    }
    return states;
  }

  function stampFrontPortraitStencil(renderer, scene, camera, portraits, ownerIds, portraitOrder, classifiedFronts = null) {
    if (!portraits.length) return false;
    const originalMask = camera.layers.mask; // Restores the caller's world mask even on an interrupted render.
    const selected = new Set(portraits); // The stencil camera layer is present on every registered front, not just current gear owners.
    if (classifiedFronts) frontRegistryReuses++;
    const unrelatedFronts = suppressDraws(
      (classifiedFronts || collectVisible(frontPortraitRegistry, scene)).filter(mesh => !selected.has(mesh)),
      FRONT_PORTRAIT_MASK,
    ); // Prevent unselected NPC/pet portraits from drawing full COLOR during a private owner-mask stamp.
    const states = prepareFrontPortraitStencilMaterials(portraits, ownerIds, scene);
    try {
      camera.layers.mask = FRONT_PORTRAIT_MASK;
      withPortraitDrawOrder(renderer, portraitOrder, () => rawRender.call(renderer, scene, camera)); // Only selected owner silhouettes may draw.
      frontPortraitMaskPassCount++;
      return true;
    } finally {
      camera.layers.mask = originalMask;
      restoreMaterialStates(states);
      restoreDraws(unrelatedFronts);
    }
  }

  // The attached owner/pet portrait is depth-write-free in its ordinary
  // color pass. On a stencil-less target this bounded fallback restores only
  // the owner's alpha-tested front silhouette into the completed world depth
  // immediately before held sprites. The pet's color-stage order is untouched.
  function stampFrontPortraitDepthFallback(renderer, scene, camera, portraits, ownerIds, portraitOrder) {
    if (!portraits.length) return false;
    const oldMask = camera.layers.mask;
    const selected = new Set(portraits); // One owner's front portrait plus whichever pet face belongs above that owner face.
    const unrelated = suppressDraws(
      collectVisible(frontPortraitRegistry, scene).filter(mesh => !selected.has(mesh)),
      FRONT_PORTRAIT_MASK,
    ); // Do not let other NPCs or the background pet write into this owner's private depth mask.
    const states = prepareFrontPortraitStencilMaterials(portraits, ownerIds, scene); // Exact alpha cutout, world depth and restored material states.
    try {
      for (const portrait of portraits) {
        const materials = Array.isArray(portrait.material) ? portrait.material : [portrait.material];
        const foregroundPet = portrait.userData?.hobunjiShoulderPetStencilForeground === true;
        for (const material of materials) {
          if (!material || (!foregroundPet && material !== materials[0]) || !material.stencilWrite) continue;
          material.stencilWrite = false; // A stencil-less framebuffer still needs a valid depth fallback.
          material.depthWrite = true; // Solid front portrait pixels hide weapons physically behind them.
        }
      }
      camera.layers.mask = FRONT_PORTRAIT_MASK;
      withPortraitDrawOrder(renderer, portraitOrder, () => rawRender.call(renderer, scene, camera));
      frontPortraitDepthFallbackPasses++;
      return true;
    } finally {
      camera.layers.mask = oldMask;
      restoreMaterialStates(states); // Never leave the owner or shoulder pet writing depth in its ordinary color pass.
      restoreDraws(unrelated);
    }
  }

  function preparePortraitGearStencilMaterials(overlayMeshes, gearIds) {
    const states = new Map(); // A dry weapon only tests its owner ID; it never writes a water-tint bit.
    for (const object of overlayMeshes) {
      const ownerId = gearIds.get(object);
      if (!ownerId) continue;
      forEachMaterial(object.material, material => {
        saveMaterialState(states, material);
        material.stencilWrite = true; // Three.js gates stencil testing on this flag.
        material.stencilWriteMask = 0x00;
        material.stencilFunc = THREE.NotEqualStencilFunc; // Unmasked pixels and OTHER characters are visible.
        material.stencilRef = ownerId << 2;
        material.stencilFuncMask = FRONT_PORTRAIT_STENCIL_MASK;
        material.stencilFail = THREE.KeepStencilOp;
        material.stencilZFail = THREE.KeepStencilOp;
        material.stencilZPass = THREE.KeepStencilOp;
      });
    }
    return states;
  }

  function prepareSubmergedOverlayStencilMaterials(overlayMeshes, stencilRef = 1, gearIds = null, depthOnly = false) {
    const states = new Map();
    for (const object of overlayMeshes) {
      forEachMaterial(object.material, material => {
        saveMaterialState(states, material);
        // Stamp only visible held/hand/foot fragments that pass solid
        // depth. Enforce depthWrite during the temporary draw so water
        // BEHIND a weapon/hand/foot fails the tint pass, even if that PNG's
        // normal alpha compositing material opts out of depth writes.
        // Keep the authored alphaTest to avoid opaque rectangle stamps.
        material.depthTest = true;
        material.depthWrite = true;
        material.stencilWrite = true;
        material.stencilWriteMask = depthOnly ? 0 : 0x01;
        const ownerId = gearIds?.get(object) || 0; // Only held weapon art with a registered matching portrait is shielded.
        material.stencilFunc = ownerId ? THREE.NotEqualStencilFunc : THREE.AlwaysStencilFunc;
        const meshTint = typeof stencilRef === 'number' ? stencilRef : (stencilRef.get(object) || 0); // Distinct flail parts share one depth draw where their materials allow it.
        material.stencilRef = (ownerId << 2) | meshTint; // Writes wet/dry bit 0 while comparing only the packed portrait owner ID.
        material.stencilFuncMask = ownerId ? FRONT_PORTRAIT_STENCIL_MASK : 0xFF;
        material.stencilFail = THREE.KeepStencilOp;
        material.stencilZFail = THREE.KeepStencilOp;
        material.stencilZPass = THREE.ReplaceStencilOp;
      });
    }
    return states;
  }

  // Three r128 traverses descendants even when a parent's layers do not
  // match. One live walk finds maximal irrelevant branches for all three
  // private water-only passes. Never cache this across world renders.
  // Mixed held+water frames use the same transaction only AFTER portrait
  // stamping and ground/gear depth restoration, for the two WATER_REPLAY draws.
  function pruneWaterOnlyBranches(scene, portraits, renderer, mixed = false) {
    if (!(mixed ? mixedWaterBranchPruneEnabled : waterOnlyBranchPruneEnabled) || !scene?.children?.length) return null;
    const fallback = () => { if (mixed) mixedWaterPruneFallbacks++; else waterOnlyPruneFallbacks++; return null; };
    if (mixed) {
      mixedWaterAttempts++;
      // This caches ONLY a decision to use the original path, never visibility
      // or layer membership. Scene edits cannot make a skipped optimization unsafe.
      const cooldowns = pruneWaterOnlyBranches.mixedCooldown ||= new WeakMap();
      const cooldown = cooldowns.get(scene) || 0;
      if (cooldown > 0) {
        cooldowns.set(scene, cooldown - 1);
        mixedWaterCooldownFallbacks++;
        return fallback();
      }
      if (scene.autoUpdate !== false) return fallback(); // Never hide a matrix-walk participant.
      if (scene.children.length > 512) {
        cooldowns.set(scene, 24);
        mixedWaterBudgetFallbacks++;
        return fallback(); // The old walk counts even hidden direct roots.
      }
    }
    const hasHook = object => {
      const parity = object.__hobunjiXrayBoundParity; // Exact local-only pose lock/restore pair from portrait-plane-outline-parity.
      if (parity?.localRestoreHook && parity.hook === object.onBeforeRender &&
          parity.localRestoreHook === object.onAfterRender) return false;
      // A hook flagged __hobunjiReplaySafeHook only updates its own material uniforms (e.g. a scroll clock): it cannot
      // change visibility, transforms or other objects, so it does not make the branch prune unsafe.
      const custom = hook => hook && hook !== objectProto.onBeforeRender && hook !== objectProto.onAfterRender && hook.__hobunjiReplaySafeHook !== true;
      return custom(object.onBeforeRender) || custom(object.onAfterRender);
    };
    // A pending manual shadow update can still render casters even with
    // shadowMap.autoUpdate disabled by the replay transaction.
    if (hasHook(scene) || (renderer?.shadowMap?.enabled && renderer.shadowMap.needsUpdate)) return fallback();
    const selected = new Set(portraits); // Stamp assigns its private bit later in the original water-only transaction.
    const mask = mixed ? WATER_REPLAY_MASK : WATER_REPLAY_MASK | PORTRAIT_WATER_MASK;
    const excluded = []; // Maximal disjoint branches, rather than every leaf.
    let unsafe = false;
    let remaining = 512; // Limit extra mixed-water traversal before the two native draws.
    function visit(object) {
      if (mixed) {
        if (remaining-- <= 0) {
          pruneWaterOnlyBranches.mixedCooldown.set(scene, 24);
          mixedWaterBudgetFallbacks++;
          unsafe = true;
          return true;
        }
        mixedWaterVisited++;
      }
      if (object.visible === false) return false;
      if (object.isLOD) { unsafe = true; return true; } // Native LOD may change visibility.
      const drawable = object.isMesh || object.isSprite || object.isLine || object.isPoints || object.isImmediateRenderObject;
      const matching = selected.has(object) || !!(Number(object.layers?.mask) & mask);
      const known = drawable || object.isGroup || object.isLight || object.isCamera || object.isBone || object.type === 'Object3D';
      if (!known || (matching && (hasHook(object) || (mixed && object.isImmediateRenderObject)))) { unsafe = true; return true; }
      const start = excluded.length;
      let keep = !!(object.isLight || object.isCamera || (drawable && matching));
      for (const child of object.children || []) {
        if (visit(child)) keep = true;
        if (unsafe) return true; // No visibility has changed; abandon immediately.
      }
      if (!keep) {
        excluded.length = start;
        excluded.push(object);
      }
      return keep;
    }
    for (const child of scene.children) {
      visit(child);
      if (unsafe) break;
    }
    if (unsafe) return fallback();
    if (!excluded.length) return null;
    const hidden = hideObjects(excluded);
    if (mixed) { mixedWaterPrunedFrames++; mixedWaterPrunedBranches += excluded.length; }
    else { waterOnlyPrunedFrames++; waterOnlyPrunedBranches += excluded.length; }
    return hidden;
  }

  function stampSubmergedPortraits(renderer, scene, camera, portraits, strict = false) {
    const oldMask = camera.layers.mask; // Keep other transparent art and non-submerged portraits out of the stamp.
    const layers = new Map(); // Temporary, so the private layer never participates in unrelated world passes.
    const states = prepareSubmergedOverlayStencilMaterials(portraits);
    try {
      for (const portrait of portraits) {
        layers.set(portrait, portrait.layers.mask);
        portrait.layers.mask |= PORTRAIT_WATER_MASK;
        if (strict) forEachMaterial(portrait.material, material => useSpriteOcclusionCutout(portrait, material));
      }
      for (const material of states.keys()) material.colorWrite = false;
      camera.layers.mask = PORTRAIT_WATER_MASK;
      rawRender.call(renderer, scene, camera);
    } finally {
      camera.layers.mask = oldMask;
      restoreDraws(layers);
      restoreMaterialStates(states);
    }
  }

  function slushSinglePassRejection(covers, camera, rect, targetWidth, targetHeight) {
    const first = covers[0]; // A generated root owns disjoint X/Z chunks of one cap.
    if (!first?.parent) return 'missing cover';
    let low = Infinity, high = -Infinity; // Conservative altitude slab for the scissored cover geometry.
    let allFlat = true;
    const planeY = first.geometry?.attributes?.position?.getY?.(0); // Follows depth updates.
    for (const cover of covers) {
      const material = cover.material;
      const box = cover.geometry?.boundingBox;
      if (material?.userData?.environmentSurfaceMicroPlateauMaterial !== 'slush') return 'non-slush cover';
      if (cover.parent !== first.parent || cover.userData?.environmentSurfaceRuntime !== true
          || cover.userData?.hobunjiWaterTileFootprint?.staticSlush !== true
          || !cover.matrixWorld?.equals(slushWorldGridMatrix) || !box
          || material?.isMeshBasicMaterial !== true
          || getSurfaceOcclusionDepthOnly(material) !== undefined) return 'unsupported slush cover';
      low = Math.min(low, box.min.y);
      high = Math.max(high, box.max.y);
      allFlat &&= cover.geometry.userData.hobunjiFlatSlushCap === true
        && cover.geometry.attributes.position.getY(0) === planeY;
    }
    if (allFlat && Number.isFinite(planeY)) return null;
    // A cap can have cliffs away from the scissor. Prove a single plane only
    // where these fragments could actually draw, with a fixed CPU work limit.
    // Without actual hardware clipping, use the whole finite camera frustum:
    // projected actor bounds alone cannot prove all stencil writes are contained.
    const bounds = slushReplayTileBounds(camera, rect, low, high, targetWidth, targetHeight);
    if (!bounds || ![bounds.min.x, bounds.min.z, bounds.max.x, bounds.max.z].every(Number.isFinite)) return 'unbounded camera: ' + (slushReplayTileBounds.reason || 'non-finite bounds');
    let remaining = 96; // Maximum tile checks before falling back to the existing passes.
    let height;
    for (const cover of covers) {
      const footprint = cover.userData.hobunjiWaterTileFootprint;
      if (!footprint.bounds || !footprint.slushTileMinHeights || !footprint.slushTileHeights) return 'missing tile bounds';
      const [left, top, right, bottom] = footprint.bounds;
      const size = (right - left) * (bottom - top); // Reject malformed or incomplete tile certificates.
      if (![left, top, right, bottom].every(Number.isSafeInteger) || right <= left || bottom <= top
          || footprint.slushTileHeights.length !== size || footprint.slushTileMinHeights.length !== size) return 'missing tile bounds';
      const minX = Math.max(left, bounds.min.x), maxX = Math.min(right, bounds.max.x);
      const minZ = Math.max(top, bounds.min.z), maxZ = Math.min(bottom, bounds.max.z);
      if (maxX <= minX || maxZ <= minZ) continue;
      // A fully covered, certified planar chunk needs no per-tile inspection.
      // Its current vertex height follows uniform depth updates. Keep the common
      // plane constraint across all intersecting chunks, including scanned ones.
      if (footprint.slushFull === true && cover.geometry.userData.hobunjiFlatSlushCap === true) {
        const y = cover.geometry.attributes.position.getY(0);
        if (!Number.isFinite(y) || (height !== undefined && y !== height)) return 'uneven slush';
        height = y;
        continue;
      }
      remaining -= (maxX - minX) * (maxZ - minZ);
      if (remaining < 0) return 'tile budget';
      for (let row = minZ; row < maxZ; row++) for (let col = minX; col < maxX; col++) {
        const cell = (row - top) * (right - left) + col - left;
        const topY = footprint.slushTileHeights[cell];
        if (Number.isNaN(topY)) continue; // Dry gap.
        if (!Number.isFinite(topY) || topY !== footprint.slushTileMinHeights[cell]
            || (height !== undefined && topY !== height)) return 'uneven slush';
        height = topY;
      }
    }
    return height === undefined ? 'empty scissor' : null;
  }

  function slushReplayTileBounds(camera, rect, low, high, width, height) {
    // Intersect the finite camera frustum with the cover altitude slab.
    // The clipped convex polytope has vertices only at original corners and
    // intersections of its 12 edges with either horizontal slab plane.
    // This also handles horizon-crossing views and slabs above the camera.
    slushReplayTileBounds.reason = 'invalid camera, rectangle or slab';
    if ((!camera?.isPerspectiveCamera && !camera?.isOrthographicCamera)
        || !Number.isFinite(low) || !Number.isFinite(high) || low > high) return null;
    let x0 = -1, x1 = 1, y0 = -1, y1 = 1; // Full viewport if hardware scissor is absent.
    if (rect) {
      if (![rect.x, rect.y, rect.z, rect.w, width, height].every(Number.isFinite)
          || !(width > 0 && height > 0 && rect.z > 0 && rect.w > 0)) return null;
      // WebGPU's adapter expands by a pixel per side, plus DPR rounding.
      const pad = 3;
      x0 = Math.max(-1, (rect.x - pad) / width * 2 - 1);
      x1 = Math.min(1, (rect.x + rect.z + pad) / width * 2 - 1);
      y0 = Math.max(-1, (rect.y - pad) / height * 2 - 1);
      y1 = Math.min(1, (rect.y + rect.w + pad) / height * 2 - 1);
      if (!(x0 < x1 && y0 < y1)) return null;
    }
    const system = camera.coordinateSystem;
    if (system !== undefined && system !== THREE.WebGLCoordinateSystem && system !== THREE.WebGPUCoordinateSystem) return null;
    const nearZ = THREE.WebGPUCoordinateSystem !== undefined && system === THREE.WebGPUCoordinateSystem ? 0 : -1;
    const corners = slushFrustumCorners; // Reused scratch; eight unprojections per opt-in proof.
    slushReplayBounds.makeEmpty();
    for (let i = 0; i < 8; i++) {
      const p = corners[i].set(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? 1 : nearZ).unproject(camera);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
        slushReplayTileBounds.reason = 'non-finite frustum';
        return null;
      }
      if (p.y >= low && p.y <= high) slushReplayBounds.expandByPoint(p);
    }
    for (let i = 0; i < 8; i++) for (let bit = 1; bit <= 4; bit <<= 1) {
      if (i & bit) continue;
      const a = corners[i], b = corners[i | bit];
      const dy = b.y - a.y;
      if (dy === 0) continue;
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      if (low >= lo && low <= hi) slushReplayBounds.expandByPoint(slushRayPoint.copy(a).lerp(b, (low - a.y) / dy));
      if (high !== low && high >= lo && high <= hi) slushReplayBounds.expandByPoint(slushRayPoint.copy(a).lerp(b, (high - a.y) / dy));
    }
    if (slushReplayBounds.isEmpty()) {
      slushReplayTileBounds.reason = 'slab outside frustum';
      return null;
    }
    // Expand before integer rounding to cover numerical boundary error.
    const { min, max } = slushReplayBounds;
    const pad = 1e-6 * Math.max(1, Math.abs(min.x), Math.abs(max.x), Math.abs(min.z), Math.abs(max.z));
    min.x = Math.floor(min.x - pad); min.z = Math.floor(min.z - pad);
    max.x = Math.ceil(max.x + pad); max.z = Math.ceil(max.z + pad);
    slushReplayTileBounds.reason = 'non-finite bounds';
    return slushReplayBounds;
  }

  function prepareOverlayCoverTintMaterials(covers, writeCoverDepth = false) {
    const states = new Map();
    for (const object of covers) {
      forEachMaterial(object.material, material => {
        saveMaterialState(states, material);
        // Blend authored water/slush color and alpha over visible foot,
        // hand and weapon pixels only when the surface is closer. Do NOT
        // force depthTest off: the user's flood probe measured raised opaque
        // grass in front of the flood (grass 0.341 > water 0.160) and an
        // unoccluded water overlay would create exactly those color splotches.
        // Preserve overlay depth until after the tint pass.
        material.depthTest = true;
        material.depthWrite = writeCoverDepth; // A certified single sheet can publish its depth during the tint.
        material.stencilWrite = true;
        material.stencilWriteMask = 0x00;
        material.stencilFunc = THREE.EqualStencilFunc;
        material.stencilRef = 1;
        material.stencilFuncMask = 0x01;
        material.stencilFail = THREE.KeepStencilOp;
        material.stencilZFail = THREE.KeepStencilOp;
        material.stencilZPass = THREE.KeepStencilOp;
      });
    }
    return states;
  }

  function prepareTintCoverDepthMaterials(covers) {
    // Use the exact same read-only actor stencil as the tint draw. Writing
    // cover depth across the entire replay scissor (or clipped wet tile ring)
    // creates a depth discontinuity at its artificial rectangular boundary.
    // Only pixels whose visible actor/gear was eligible for tint need new depth.
    const states = prepareOverlayCoverTintMaterials(covers);
    for (const material of states.keys()) {
      material.colorWrite = false;
      material.depthWrite = true;
      setSurfaceOcclusionDepthOnly(material, true);
    }
    return states;
  }

  function prepareGroundDepthMaterials(ground) {
    const states = new Map();
    for (const object of ground) {
      forEachMaterial(object.material, (material) => {
        saveMaterialState(states, material);
        material.colorWrite = false;
        // Preserve depthWrite exactly. Farm/town grass currently writes depth;
        // wilderness grass intentionally does not. Replaying each as authored
        // reconstructs the postprocess depth buffer without changing its color.
      });
    }
    return states;
  }

  function unwrapRendererRender(fn) {
    const seen = new Set();
    let current = fn;
    while (typeof current === 'function' && !seen.has(current)) {
      seen.add(current);
      const next = current.__hobunjiTerrainChunkOriginal
        || current.__hobunjiTerrainSurfaceOriginal
        || current.__hobunjiNaturalSurfacePostJigsawOriginal
        || current.__hobunjiOutlineRenderPerfOriginal
        || current.__hobunjiHeldRenderOrderOriginal
        || current.__hobunjiPlayerBodyComposerOriginal
        || current.__hobunjiDrunkProneCompositionOriginal
        || current.__hobunjiHeftrootBillboardOriginal
        || current.__hobunjiCropReadyPresentationOriginal
        || current.__hobunjiCropBillboardPresentationOriginal
        || current.__hobunjiCropSpriteArtOriginal
        || current.__hobunjiHeldSeedActionOriginal
        || current.__hobunjiPerfDebugOriginal
        || null;
      if (typeof next !== 'function' || next === current) break;
      current = next;
    }
    return current;
  }

  const originalRender = rendererProto.render;
  const rawRender = unwrapRendererRender(originalRender);

  // The replay passes below only change pixels where held planes (and, for
  // the foot-water composite, the registered feet) actually land on screen:
  // everywhere else they rebuild exactly the depth the base pass already
  // wrote. Clipping the depth clear and every replay draw to a scissor
  // rectangle around those meshes leaves the rest of the framebuffer's base
  // depth untouched and stops the GPU re-rasterizing the whole world 3-5
  // extra times per frame while a tool is held. Anything that can't be
  // bounded conservatively (instanced/morphed geometry, a corner behind the
  // camera, a partial viewport) falls back to the old full-screen passes.
  // Skinned meshes are bounded per bone (skinnedScissorBoxes below).
  const scissorBox = new THREE.Box3();
  const scissorCorner = new THREE.Vector3();
  // Skinned bodies (neck-rigged portraits, wings, pet overlays). r128 skins a
  // vertex p as bindMatrixInverse · Σ wᵢ·Bᵢ·bindMatrix·p with Σ wᵢ = 1: a convex
  // combination of p moved rigidly by each bone that influences it. So the
  // union of every bone's influenced-vertex box, moved by that bone, contains
  // the drawn body, and so does the screen rectangle around those corners.
  // Before this, any wet body portrait in the tint pass forced a full-screen
  // replay of the whole world (device report: held=skinned-mesh, ~700 extra
  // draws a frame). Both the bone matrices last uploaded to the GPU and the
  // current bone.matrixWorld are included, so a skeleton not yet updated this
  // frame is still covered. Weights summing below 1 pull vertices toward the
  // mesh origin, which is added then; anything not provably bounded (weights
  // above 1, out-of-range bone indices, morph targets, a per-draw hook that
  // can re-pose it) keeps the full-screen fallback.
  let skinnedScissorEnabled = true; // A/B switch: HeldObjectRenderOrder.setSkinnedScissorEnabled(false).
  let skinnedScissorBounds = 0; // Lifetime count of skinned meshes bounded instead of forcing full screen (snapshot()).
  const skinnedInfluenceCache = new WeakMap(); // geometry -> per-bone bind-space boxes, keyed by attribute versions.
  const skinnedBoneMatrix = new THREE.Matrix4();
  const skinnedChainMatrix = new THREE.Matrix4();
  const skinnedOriginBox = new THREE.Box3();
  function skinnedInfluenceBoxes(geometry, boneCount) {
    const { position, skinIndex, skinWeight } = geometry.attributes || {};
    if (!position || !skinIndex || !skinWeight || skinIndex.count < position.count || skinWeight.count < position.count) return { reason: 'skinned-missing-weights' };
    const key = `${position.version}:${skinIndex.version}:${skinWeight.version}:${position.count}:${boneCount}`;
    const cached = skinnedInfluenceCache.get(geometry);
    if (cached?.key === key) return cached;
    const boxes = new Map(); // bone index -> Box3 of the bind-pose vertices it moves.
    let reason = null, belowOne = false;
    for (let v = 0; v < position.count && !reason; v++) {
      const x = position.getX(v), y = position.getY(v), z = position.getZ(v);
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const w = k === 0 ? skinWeight.getX(v) : k === 1 ? skinWeight.getY(v) : k === 2 ? skinWeight.getZ(v) : skinWeight.getW(v);
        if (!(w > 0)) { if (w < 0 || Number.isNaN(w)) reason = 'skinned-weights-unbounded'; continue; }
        sum += w;
        const bone = k === 0 ? skinIndex.getX(v) : k === 1 ? skinIndex.getY(v) : k === 2 ? skinIndex.getZ(v) : skinIndex.getW(v);
        if (!(bone >= 0 && bone < boneCount)) { reason = 'skinned-bone-index'; break; }
        let box = boxes.get(bone);
        if (!box) boxes.set(bone, box = new THREE.Box3());
        box.expandByPoint(scissorCorner.set(x, y, z));
      }
      if (sum > 1 + 1e-4) reason = 'skinned-weights-unbounded';
      else if (sum < 1 - 1e-4) belowOne = true;
    }
    const entry = { key, boxes, belowOne, reason };
    skinnedInfluenceCache.set(geometry, entry);
    return entry;
  }
  // A draw hook flagged hobunjiRotatesAboutWorldOrigin (the shoulder-pet world
  // yaw) only replaces the mesh's world rotation, keeping its world position and
  // scale. Its bones are descendants, so every vertex stays inside a sphere
  // around that origin through the farthest bounded corner: includeLocalBox
  // widens each box to that sphere instead of forcing a full-screen replay.
  // A wrapper that only reads state (the shoulder-attachment captures, the
  // split-overlay material sync) names the hook it wraps as
  // hobunjiDrawHookWraps; bounds are decided by the innermost hook that moves.
  function effectiveDrawHook(mesh) {
    let hook = mesh?.onBeforeRender;
    for (let depth = 0; depth < 8 && typeof hook?.hobunjiDrawHookWraps === 'function'; depth++) hook = hook.hobunjiDrawHookWraps;
    return hook;
  }
  function rotatesAboutWorldOrigin(mesh) {
    return effectiveDrawHook(mesh)?.hobunjiRotatesAboutWorldOrigin === true;
  }
  function hasPerDrawHook(mesh) {
    const hook = effectiveDrawHook(mesh);
    return typeof hook === 'function' && hook !== THREE.Object3D.prototype.onBeforeRender
      && hook.hobunjiDrawHookWraps !== null // A passive wrapper around no hook at all.
      && !(mesh.__hobunjiXrayBoundParity && mesh.__hobunjiXrayBoundParity.hook === hook);
  }
  // Calls include(box, matrix) for each bone box and its skin matrix under one
  // model pose. Returns a failure reason, or null when every vertex is covered.
  function forEachSkinnedBox(mesh, poseMatrix, include) {
    const skeleton = mesh.skeleton, bones = skeleton?.bones;
    if (!bones?.length || !mesh.bindMatrix || !mesh.bindMatrixInverse) return 'skinned-missing-skeleton';
    if (hasPerDrawHook(mesh) && !rotatesAboutWorldOrigin(mesh)) return 'skinned-draw-hook'; // An unknown draw-time re-pose cannot be bounded; parity adapters are bounded above.
    const influence = skinnedInfluenceBoxes(mesh.geometry, bones.length);
    if (influence.reason) return influence.reason;
    const uploaded = skeleton.boneMatrices; // What the GPU drew with if the skeleton is not refreshed this frame.
    let towardOrigin = influence.belowOne;
    for (const [index, box] of influence.boxes) {
      for (let source = 0; source < (uploaded?.length >= (index + 1) * 16 ? 2 : 1); source++) {
        if (source === 0) {
          const bone = bones[index];
          if (bone) skinnedBoneMatrix.multiplyMatrices(bone.matrixWorld, skeleton.boneInverses[index]);
          else skinnedBoneMatrix.copy(skeleton.boneInverses[index]); // r128 uses identity for a missing bone.
        } else {
          const o = index * 16; // The shader skins with a vec4 and no divide: only affine or never-uploaded (all zero) matrices are boundable.
          if (uploaded[o + 3] !== 0 || uploaded[o + 7] !== 0 || uploaded[o + 11] !== 0) return 'skinned-bone-matrix';
          if (uploaded[o + 15] === 0) {
            for (let e = 0; e < 16; e++) if (uploaded[o + e] !== 0) return 'skinned-bone-matrix';
            towardOrigin = true; // A zero matrix drops that bone's share, pulling the vertex toward the mesh origin.
            continue;
          }
          if (uploaded[o + 15] !== 1) return 'skinned-bone-matrix';
          skinnedBoneMatrix.fromArray(uploaded, o);
        }
        skinnedChainMatrix.multiplyMatrices(poseMatrix, mesh.bindMatrixInverse).multiply(skinnedBoneMatrix).multiply(mesh.bindMatrix);
        const m = skinnedChainMatrix.elements;
        if (!Number.isFinite(m[0] + m[1] + m[2] + m[4] + m[5] + m[6] + m[8] + m[9] + m[10] + m[12] + m[13] + m[14])) return 'skinned-bone-matrix';
        if (!include(box, skinnedChainMatrix)) return lastScissorFailureReason;
      }
    }
    if (towardOrigin) {
      skinnedOriginBox.min.set(0, 0, 0); skinnedOriginBox.max.set(0, 0, 0);
      if (!include(skinnedOriginBox, poseMatrix)) return lastScissorFailureReason;
    }
    return null;
  }
  const scissorRect = new THREE.Vector4();
  const elevationScissorRect = new THREE.Vector4(); // Temporary screen bounds for one actor elevation.
  const participantFrustum = new THREE.Frustum(); // Conservative game-camera bounds for source meshes.
  const slushReplayBounds = new THREE.Box3(); // Ground-grid bounds of the slush scissor and its altitude range.
  const slushFrustumCorners = Array.from({ length: 8 }, () => new THREE.Vector3()); // Reused for the finite frustum proof.
  const slushRayPoint = new THREE.Vector3(); // Reused edge/slab intersection.
  const slushWorldGridMatrix = new THREE.Matrix4(); // Identity reference for the generated world-grid cap.
  const participantProjection = new THREE.Matrix4(); // Reused camera view-projection matrix for source-mesh culling.
  const scissorViewport = new THREE.Vector4();
  const scissorDrawingSize = new THREE.Vector2();
  const SCISSOR_MARGIN_PX = 4;
  let replayScissorEnabled = true; // Debug A/B switch: HeldObjectRenderOrder.setReplayScissorEnabled(false) restores full-screen replay passes.
  let scissorTargetWidth = 0; // Framebuffer size the last scissorRect was measured against; used to build the replay cull frustum.
  let scissorTargetHeight = 0;

  // Scissoring alone only saves fragment work: every replay pass still
  // submitted every on-screen draw call and transformed every on-screen
  // vertex, roughly doubling the world's vertex/draw load whenever a tool
  // was held (which, with NPCs carrying gear, is nearly every frame on every
  // map). Objects whose bounds project entirely outside the scissor
  // rectangle cannot touch a single pixel those passes are allowed to write,
  // so they are hidden for the duration of the replay. The test is the same
  // bounding-sphere frustum test three.js already applies, just against the
  // sub-frustum the scissor rectangle carves out of the camera frustum.
  const CULL_EXTRA_MARGIN_PX = 16; // Slack for vertex-shader sway beyond a mesh's static bounds (three's own culling has none).
  const replayCullFrustum = new THREE.Frustum();
  const replayCullMatrix = new THREE.Matrix4();
  let replayCullEnabled = true; // Debug A/B switch: HeldObjectRenderOrder.setReplayCullEnabled(false).
  let lastReplayCulledCount = 0; // Renderables hidden from the last scissored replay.
  let lastReplayKeptCount = 0; // Cullable renderables still drawn by the last scissored replay.
  let lastReplayInstancedCulled = 0, lastReplayInstancedKept = 0; // Instanced wall/path brick meshes hidden from, and kept in, the last scissored replay.
  let lastReplayInertCount = 0; // Sky shells skipped by the last scissored replay because they cannot write depth.

  function setReplayCullFrustum(camera, rect, width, height) {
    const x0 = Math.max(0, rect.x - CULL_EXTRA_MARGIN_PX), y0 = Math.max(0, rect.y - CULL_EXTRA_MARGIN_PX);
    const x1 = Math.min(width, rect.x + rect.z + CULL_EXTRA_MARGIN_PX), y1 = Math.min(height, rect.y + rect.w + CULL_EXTRA_MARGIN_PX);
    if (!(x1 > x0 && y1 > y0)) return false;
    // NDC-space rectangle of the scissor, then a clip-space remap that sends
    // it to [-1, 1] (x' = (x - c*w) / h), leaving z/w untouched.
    const cx = ((x0 + x1) / width) - 1, hx = (x1 - x0) / width;
    const cy = ((y0 + y1) / height) - 1, hy = (y1 - y0) / height;
    replayCullMatrix.set(
      1 / hx, 0, 0, -cx / hx,
      0, 1 / hy, 0, -cy / hy,
      0, 0, 1, 0,
      0, 0, 0, 1,
    );
    replayCullMatrix.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    replayCullFrustum.setFromProjectionMatrix(replayCullMatrix);
    return true;
  }

  function isReplayCullable(object) {
    if (object.frustumCulled === false || object.children.length) return false; // Hiding a parent would hide children that may be in view.
    if (object.isSprite && object.userData?.hobunjiHeldOverlayParticle === true) return false; // Moving enchantment motes inherit the held blade's expanded scissor but must not be hidden by the replay's extra object-frustum cull.
    if (object.isSprite) return true;
    if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh) return false; // r128 bounds these by the base geometry only.
    const geometry = object.geometry;
    return !!geometry && !geometry.morphAttributes?.position?.length;
  }

  let instancedReplaySphereReuses = 0; // Counts costly instanced-world-bounds queries reused by the frustum cull.

  function hasAlternateReplayPose(object) {
    // A fresh hand/foot parity snapshot can be the transform used by a later
    // draw even when matrixWorld currently projects outside this viewport.
    // It is unsafe to cull these meshes against the current matrix alone.
    const parity = object?.__hobunjiXrayBoundParity; // Existing trusted per-rig draw-hook registration.
    // An identical snapshot is no alternate pose: the cull test against matrixWorld already covers that
    // draw. Keeps every avatar portrait (they publish the contract too) cullable in the normal case.
    return !!parity && parity.hook === object?.onBeforeRender && !!parity.visibleMatrixWorld && parity.isFresh?.() === true
      && !(object.matrixWorld && parity.visibleMatrixWorld.equals?.(object.matrixWorld));
  }

  // InstancedMeshes cannot normally leave a replay: r128 bounds them by their
  // base geometry only. Two kinds can: meshes tagged by InstancedMeshBounds
  // (wall/path bricks, farm/town grass render chunks), whose sphere covers
  // every instance, and meshes whose authored geometry bounds already enclose
  // every instance (wilderness grass and rich-foliage chunks).
  let instancedReplaySphereScratch = null; // Created on first use; most scenes have few tagged meshes.
  function instancedReplaySphere(object) {
    if (!object.isInstancedMesh || object.children.length || object.userData?.hobunjiInstanceBounds !== true) return null;
    const bounds = window.InstancedMeshBounds;
    if (!bounds?.worldSphere) return null;
    if (!instancedReplaySphereScratch) instancedReplaySphereScratch = new THREE.Sphere();
    return bounds.worldSphere(object, instancedReplaySphereScratch) || null;
  }
  function hasAuthoredInstanceBounds(object) {
    return !!(object.isInstancedMesh && !object.children.length && object.frustumCulled !== false
      && object.userData?.hobunjiAuthoredInstanceBounds === true && object.geometry?.boundingSphere);
  }

  // Sky shells that neither test-and-write nor write depth cannot change a
  // colorless depth replay, and they sit on layer 0 only, so no layer-masked
  // color draw inside a replay can show them either. The material is checked
  // live so a later change to the sky's depth policy keeps it in the replay.
  function isDepthReplayInert(object) {
    const directMaterial = object.material; // Ordinary single-material depth writers cannot be inert.
    if (directMaterial && !Array.isArray(directMaterial) && directMaterial.depthWrite !== false) return false;
    if (object.isMesh && object.userData?.hobunjiDepthReplayInert === true && !object.children.length) {
      const material = object.material;
      return !!material && !Array.isArray(material) && material.depthWrite === false
        && !(Number(material.alphaTest) > 0) && object.layers.mask === 1;
    }
    return isAutoDepthReplayInert(object);
  }

  // Cloud depth masks (sky-dome.js setSkyLayerDepth) and distant backdrops
  // (western-slope-mountain-backdrops.js) pin their depth within a few 16-bit
  // steps of the far plane, so they can never cover a hand, foot or held item.
  // They still matter for the depth buffer itself, so they may only leave a
  // replay that never clears depth or restores it by copy (near replay).

  // The same reasoning applied to every untagged leaf that provably cannot
  // change a colorless replay: layer 0 only (no layer-masked color draw shows
  // it), every material leaves depth and stencil alone, and nothing in the
  // replay forces depth on: meshes that are protected covers (water, snow,
  // grass), PNG occluders or alpha-cutouts get depthWrite=true for the replay,
  // so they stay. Sprites never get forced depth. Objects with their own
  // onBeforeRender keep running in render order (pose-sync hooks rely on it).
  // Outdoors this drops the sun/moon/glow sprites and additive fire/smoke
  // emitters from every replay; they were resubmitted 5-6 times per frame.
  let autoInertReplayCount = 0; // Lifetime count of submissions skipped by the rule above (snapshot()).
  let autoInertReplayEnabled = true; // A/B switch: HeldObjectRenderOrder.setAutoInertReplayEnabled(false).
  function materialLeavesDepthAndStencil(material, ignoreAlphaTest = false) {
    return !!material && material.depthWrite === false && material.stencilWrite !== true
      && (ignoreAlphaTest || !(Number(material.alphaTest) > 0));
  }
  function isAutoDepthReplayInert(object) {
    if (!autoInertReplayEnabled) return false;
    if (!(object.isMesh || object.isSprite || object.isPoints) || object.children?.length || object.layers?.mask !== 1) return false;
    if (object.onBeforeRender && object.onBeforeRender !== objectProto.onBeforeRender) return false;
    if (object.isSprite && object.userData?.hobunjiHeldOverlayParticle === true) return false;
    const material = object.material;
    const ignoreAlphaTest = !object.isMesh; // Only meshes get depthWrite forced for alpha cutouts; sprites/points keep their authored depthWrite:false.
    if (Array.isArray(material) ? !material.length || !material.every(m => materialLeavesDepthAndStencil(m, ignoreAlphaTest)) : !materialLeavesDepthAndStencil(material, ignoreAlphaTest)) return false;
    if (object.isMesh && (pngDepthRegistry.has(object) || protectedCoverRegistry.has(object) || tintCoverRegistry.has(object)
      || hasLayer(object, PNG_OCCLUDER_LAYER) || isProtectedCover(object))) return false;
    autoInertReplayCount++;
    return true;
  }

  // Colour-only VFX in colourless depth submissions. Several replay draws run
  // with the colour mask locked off (held depth rebuild, gear-depth recovery,
  // x-ray shell depth). A visible descendant of held gear whose materials
  // write neither depth nor stencil cannot change a pixel there — weapon
  // enchantment motes (combat/weapon-enchantment-vfx.js, up to 24 per blade
  // plane) are the large case: with an enchanted dual-wield flail they were
  // hundreds of no-op draw calls a frame. Hidden for exactly those submissions;
  // every colour pass still draws them. The material state is read at draw
  // time, after the depth-material transactions, so anything those force to
  // write depth stays.
  let colorOnlyDepthSkipEnabled = true; // A/B switch: HeldObjectRenderOrder.setColorOnlyDepthSkipEnabled(false).
  let colorOnlyDepthSkips = 0; // Lifetime count of draws skipped by the rule above (snapshot()).
  const colorOnlyScratch = []; // Reused per colourless submission.
  function isColorOnlyHeldVfx(node) {
    if (!(node.isSprite || node.isMesh || node.isPoints) || node.children?.length) return false;
    if (heldRegistry.has(node) || waterOccludedRegistry.has(node)) return false; // Gear parts have their own depth rules.
    if (node.onBeforeRender && node.onBeforeRender !== objectProto.onBeforeRender) return false;
    const material = node.material;
    const ignoreAlphaTest = !node.isMesh; // Same cutout rule as isAutoDepthReplayInert.
    if (Array.isArray(material) ? !material.length || !material.every(m => materialLeavesDepthAndStencil(m, ignoreAlphaTest)) : !materialLeavesDepthAndStencil(material, ignoreAlphaTest)) return false;
    return !(node.isMesh && (pngDepthRegistry.has(node) || protectedCoverRegistry.has(node) || tintCoverRegistry.has(node)
      || hasLayer(node, PNG_OCCLUDER_LAYER) || isProtectedCover(node)));
  }
  // Call only while the colour mask is locked off; restore with restoreVisibility().
  function hideColorOnlyHeldVfx(scene) {
    if (!colorOnlyDepthSkipEnabled || !scene) return null;
    colorOnlyScratch.length = 0;
    for (const root of collectVisible(heldRegistry, scene)) {
      if (!root.children?.length) continue;
      root.traverseVisible(node => {
        if (node !== root && isColorOnlyHeldVfx(node)) colorOnlyScratch.push(node);
      });
    }
    if (!colorOnlyScratch.length) return null;
    colorOnlyDepthSkips += colorOnlyScratch.length;
    const hidden = hideObjects(colorOnlyScratch);
    colorOnlyScratch.length = 0;
    return hidden;
  }

  // ── Gear particles: drawn once, after their own gear ─────────────────────
  // Particles riding on held gear (enchantment motes, weapon-layer fire) sit on
  // the world layer AND the held-overlay layer so the overlay draws them after
  // the gear it redraws. That drew each one in the base pass (where the gear
  // itself is suppressed, so the overlay then paints the gear over it: wasted)
  // and again in EVERY group's overlay render, whichever group held its gear:
  // 76 + 152 draws a frame for an enchanted dual flail on the user's GTX 1060.
  // Now each is hidden for the base pass and the whole replay, and shown only
  // for the overlay render of the group holding its gear: one draw, still on
  // top of its gear. Particles of gear the replay culled as off-screen keep the
  // old behaviour. A/B: HeldObjectRenderOrder.setGearParticlesOnceEnabled(false).
  // Since they no longer draw in the unclipped base pass, each group's replay
  // scissor and far depth include its particles (replayScissorRect,
  // replayFarViewDepth); particles inside a padded aura are already covered.
  // VFX parented outside the gear (the dungeon-fire plume) joins through
  // linkGearParticle(particle, ownerMesh). Particles of gear that does not
  // x-ray (replayOthers) are kept out of every overlay render: they draw once,
  // with their gear, in the base pass.
  let gearParticlesOnceEnabled = true;
  let gearParticleSkips = 0; // Lifetime particle draws avoided (snapshot()).
  let lastGearParticles = 0; // Particles managed in the last wrapped render.
  let activeGearParticles = null; // owner mesh -> its particles, during one wrapped render.
  let pendingGearParticleRestore = null; // Safety net: restored at the next render if a frame threw.
  const linkedGearParticles = new Map(); // particle -> owner gear mesh, for VFX parented outside its gear.
  function isGearParticle(node) {
    return !node.children?.length && hasLayer(node, HELD_OVERLAY_LAYER) && isColorOnlyHeldVfx(node);
  }
  // Pass owner null to unlink (the owner disposes it).
  function linkGearParticle(particle, owner) {
    if (!particle) return false;
    if (owner) linkedGearParticles.set(particle, owner);
    else linkedGearParticles.delete(particle);
    return !!owner;
  }
  function shownInScene(node) {
    for (let n = node; n; n = n.parent) { if (n.visible === false) return false; if (n.isScene) return true; }
    return false;
  }
  function collectGearParticles(owners) {
    const ownerSet = new Set(owners);
    const byOwner = new Map();
    const add = (owner, particle) => { let list = byOwner.get(owner); if (!list) byOwner.set(owner, list = []); list.push(particle); };
    for (const owner of owners) {
      if (!owner?.children?.length) continue;
      owner.traverseVisible(node => {
        if (node === owner || !isGearParticle(node)) return;
        let nearest = null;
        for (let parent = node.parent; parent; parent = parent.parent) if (ownerSet.has(parent)) { nearest = parent; break; }
        if (nearest !== owner) return; // Each particle belongs to its nearest held ancestor only.
        add(owner, node);
      });
    }
    for (const [particle, owner] of linkedGearParticles) if (ownerSet.has(owner) && shownInScene(particle)) add(owner, particle);
    return byOwner;
  }
  // Flat list of the particles riding on these (non-participant) gear meshes.
  function gearParticlesOf(owners) {
    const out = [];
    for (const list of collectGearParticles(owners).values()) out.push(...list);
    return out;
  }
  // An enchantment mote is inside its plane's live aura padding already: weapon-enchantment-vfx.js measures that
  // padding over exactly these motes. Any other particle (weapon-layer fire on the same weapon) needs its own bounds.
  function insidePaddedAura(node, gear) {
    if (node.parent?.userData?.weaponEnchantmentVfx !== true) return false;
    for (let n = node.parent; n; n = n.parent) {
      if (Number(n.userData?.hobunjiHeldOverlayVfxPadding) > 0) return true;
      if (n === gear) return false;
    }
    return false;
  }
  // Gear particles the base pass no longer draws: their extent must join the group's scissor and far depth.
  function needsParticleBounds(node, gear) {
    return gearParticlesOnceEnabled && isGearParticle(node) && !insidePaddedAura(node, gear);
  }
  // World centre and conservative radius of a billboard sprite (any rotation, any centre within its quad).
  function spriteWorldExtent(sprite, outCenter) {
    const e = sprite.matrixWorld.elements;
    outCenter.set(e[12], e[13], e[14]);
    return Math.hypot(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]));
  }
  // Hides every gear particle of these participants; returns the restore record or null.
  function beginGearParticles(owners) {
    if (pendingGearParticleRestore) { restoreVisibility(pendingGearParticleRestore); pendingGearParticleRestore = null; }
    activeGearParticles = null;
    lastGearParticles = 0;
    if (!gearParticlesOnceEnabled) return null;
    const byOwner = collectGearParticles(owners);
    if (!byOwner.size) return null;
    const all = [];
    for (const list of byOwner.values()) all.push(...list);
    activeGearParticles = byOwner;
    lastGearParticles = all.length;
    gearParticleSkips += all.length; // The base pass no longer draws them.
    pendingGearParticleRestore = hideObjects(all);
    return pendingGearParticleRestore;
  }
  // Gear the replay will not redraw (culled off-screen) keeps the old behaviour.
  function releaseUnreplayedGearParticles(replayed) {
    if (!activeGearParticles) return;
    for (const [owner, list] of activeGearParticles) {
      if (replayed.has(owner)) continue;
      for (const particle of list) particle.visible = pendingGearParticleRestore?.get(particle) ?? true;
      activeGearParticles.delete(owner);
    }
  }
  function showGroupGearParticles(meshes) {
    if (!activeGearParticles) return null;
    let shown = null;
    for (const mesh of meshes) {
      const list = activeGearParticles.get(mesh);
      if (!list) continue;
      for (const particle of list) { particle.visible = true; (shown || (shown = [])).push(particle); }
    }
    let managed = 0;
    for (const list of activeGearParticles.values()) managed += list.length;
    gearParticleSkips += managed - (shown ? shown.length : 0);
    return shown;
  }
  function endGearParticles(hidden) {
    if (hidden) restoreVisibility(hidden);
    if (hidden === pendingGearParticleRestore) pendingGearParticleRestore = null;
    activeGearParticles = null;
  }

  function replayFrustumIntersects(object, instanceSphere = undefined) {
    if (object.isSprite) return replayCullFrustum.intersectsSprite(object);
    // The union cull may have already obtained this instanced world sphere.
    const sphere = instanceSphere === undefined ? instancedReplaySphere(object) : instanceSphere;
    return sphere ? replayCullFrustum.intersectsSphere(sphere) : replayCullFrustum.intersectsObject(object);
  }

  function collectReplayCulled(scene, keep, groupCandidates = null, ordinaryLeaves = null) {
    const culled = [];
    let kept = 0;
    // Record the drawable survivors of this same live scene walk for the ordinary-depth supplement,
    // retaining only meshes that will survive the temporary hideObjects step.
    const remember = ordinaryLeaves ? (object) => {
      if (object?.isMesh || object.isSprite || object.isLine || object.isPoints
          || object.isImmediateRenderObject || (!object.isObject3D && !object.isGroup && !object.isLight && object !== scene)) {
        ordinaryLeaves.push(object); // Only potential drawables; omit the many ordinary scene groups and lights.
      }
    } : null;
    lastReplayInstancedCulled = 0; lastReplayInstancedKept = 0; lastReplayInertCount = 0;
    scene.traverseVisible((object) => {
      // Groups/lights still have their descendants visited by Three, but
      // cannot be culled or enter any drawable snapshot themselves.
      if (object.isObject3D && !object.isMesh && !object.isSprite && !object.isLine && !object.isPoints && !object.isImmediateRenderObject) return;
      if (keep.has(object) || hasAlternateReplayPose(object)) { if (remember) remember(object); return; }
      if (isDepthReplayInert(object)) { culled.push(object); lastReplayInertCount++; return; }
      const instanceSphere = instancedReplaySphere(object); // Reused for the intersection test below.
      const instanced = !!instanceSphere || hasAuthoredInstanceBounds(object);
      if (!instanced && !isReplayCullable(object)) { if (remember) remember(object); return; }
      if (instanceSphere) instancedReplaySphereReuses++;
      const inside = replayFrustumIntersects(object, instanceSphere);
      if (instanced) { if (inside) lastReplayInstancedKept++; else lastReplayInstancedCulled++; }
      if (inside) {
        if (remember) remember(object);
        kept++;
        groupCandidates?.push(object);
      } else culled.push(object);
    });
    lastReplayCulledCount = culled.length;
    lastReplayKeptCount = kept;
    return culled;
  }

  // depthLimit: the farthest view depth of the group's own gear, hands and
  // feet (replayScissorRect.maxViewDepth). Only for a supplement replay, which
  // keeps the base depth: an occluder wholly beyond every pixel of the gear can
  // never cover it, and the base depth already holds it. Grass chunks were the
  // bulk of those draws: with the camera close the scissor spans most of the
  // screen, and every chunk in it was resubmitted.
  const DEPTH_CULL_MARGIN = 0.5; // World units: grass sway / shader nudges beyond the CPU bounds.
  let replayDepthCullEnabled = true;
  let replayDepthCulled = 0, lastReplayDepthCulled = 0, lastReplayDepthLimit = null, lastReplayDepthCandidates = 0;
  let depthCullSphere = null, depthCullCenter = null; // Created on first use.
  function beyondDepthLimit(object, camera, depthLimit) {
    if (object.isSprite) return false;
    if (!depthCullSphere) { depthCullSphere = new THREE.Sphere(); depthCullCenter = new THREE.Vector3(); }
    let sphere = instancedReplaySphere(object);
    if (!sphere) {
      if (object.isInstancedMesh && !hasAuthoredInstanceBounds(object)) return false; // Base-geometry bounds only: unknown extent.
      const geometry = object.geometry;
      if (!geometry) return false;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      if (!geometry.boundingSphere || !(geometry.boundingSphere.radius >= 0)) return false;
      sphere = depthCullSphere.copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
    }
    const viewDepth = -depthCullCenter.copy(sphere.center).applyMatrix4(camera.matrixWorldInverse).z;
    return Number.isFinite(viewDepth) && viewDepth - sphere.radius > depthLimit + DEPTH_CULL_MARGIN;
  }
  function cullReplayGroup(camera, candidates, depthLimit = Infinity) {
    if (!candidates.length || !setReplayCullFrustum(camera, elevationScissorRect, scissorTargetWidth, scissorTargetHeight)) return null;
    const hidden = new Map(); // Restored immediately after this group’s colorless depth draw.
    const depthCull = replayDepthCullEnabled && Number.isFinite(depthLimit);
    lastReplayDepthCulled = 0;
    lastReplayDepthLimit = Number.isFinite(depthLimit) ? Math.round(depthLimit * 100) / 100 : String(depthLimit);
    lastReplayDepthCandidates = candidates.length;
    for (const object of candidates) {
      if (!object.visible || hasAlternateReplayPose(object)) continue;
      const inside = replayFrustumIntersects(object);
      if (inside && !(depthCull && beyondDepthLimit(object, camera, depthLimit))) continue;
      if (inside) { replayDepthCulled++; lastReplayDepthCulled++; } // In the scissor, but wholly behind the gear.
      hidden.set(object, true);
      object.visible = false;
    }
    return hidden;
  }

  function filterOffscreenReplayMeshes(camera, meshes) {
    if (!camera?.projectionMatrix || !camera?.matrixWorldInverse) return meshes;
    participantProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    participantFrustum.setFromProjectionMatrix(participantProjection);
    return meshes.filter(mesh => {
      // Only rigid leaf bounds are trustworthy. Keep animated/instanced meshes,
      // child-bearing weapon assemblies and VFX with extra shader/particle extent.
      if (hasAlternateReplayPose(mesh) || !mesh?.isMesh || !mesh.geometry || !mesh.matrixWorld || mesh.frustumCulled === false
          || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.children?.length
          || mesh.geometry.morphAttributes?.position?.length
          || mesh.userData?.hobunjiReplayNeverCull === true
          || Number(mesh.userData?.hobunjiHeldOverlayVfxPadding) > 0
          || Number(mesh.userData?.hobunjiDungeonFireVfxPadding) > 0) return true;
      return participantFrustum.intersectsObject(mesh);
    });
  }

  function applyElevationScissor(renderer, camera, meshes, glState, paddingNdc = 0) {
    // An uncertain group always falls back to the proven union bounds; never clip unknown geometry.
    if (replayScissorRect(renderer, camera, meshes, elevationScissorRect, null, paddingNdc)
        && elevationScissorRect.z > 0 && elevationScissorRect.w > 0) {
      glState.scissor(elevationScissorRect);
      groupScissorCount++;
      return true;
    }
    glState.scissor(scissorRect);
    return false;
  }

  function replayScissorRect(renderer, camera, meshes, out, worldBox = null, paddingNdc = 0) {
    if (!camera?.isPerspectiveCamera && !camera?.isOrthographicCamera) {
      lastScissorFailureReason = 'unsupported-camera';
      return false;
    }
    const target = renderer.getRenderTarget?.() || null;
    let width, height;
    if (target) { width = target.width; height = target.height; }
    else { renderer.getDrawingBufferSize?.(scissorDrawingSize); width = scissorDrawingSize.x; height = scissorDrawingSize.y; }
    if (!(width > 0 && height > 0)) {
      lastScissorFailureReason = 'invalid-framebuffer';
      return false;
    }
    renderer.getCurrentViewport?.(scissorViewport);
    if (scissorViewport.x !== 0 || scissorViewport.y !== 0 || scissorViewport.z !== width || scissorViewport.w !== height) {
      lastScissorFailureReason = 'partial-viewport';
      return false;
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const near = Number(camera.near) || 0;
    replayScissorRect.maxViewDepth = -Infinity; // Farthest view depth of any projected box (see cullReplayGroup's depth limit).
    function includeBounds(mesh) {
      const geometry = mesh?.geometry; // Used to project one held mesh or one visible child with a live enchantment emitter.
      const skinned = !!mesh?.isSkinnedMesh && skinnedScissorEnabled; // Bounded per bone (forEachSkinnedBox).
      if (!geometry || (mesh.isSkinnedMesh && !skinned) || mesh.isInstancedMesh || geometry.morphAttributes?.position?.length) {
        lastScissorFailureReason = !geometry ? 'missing-geometry' : mesh.isSkinnedMesh && !skinned ? 'skinned-mesh' : mesh.isInstancedMesh ? 'instanced-mesh' : 'morphed-mesh';
        return false;
      }
      if (!skinned) {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) return true;
      }
      let drawHook = mesh.onBeforeRender; // Innermost moving hook under passive wrappers (see effectiveDrawHook).
      for (let depth = 0; depth < 8 && typeof drawHook?.hobunjiDrawHookWraps === 'function'; depth++) drawHook = drawHook.hobunjiDrawHookWraps;
      replayScissorRect.rotationOrigin = drawHook?.hobunjiRotatesAboutWorldOrigin === true // Rotation-only draw hook (see rotatesAboutWorldOrigin).
        ? (replayScissorRect.originScratch ||= new THREE.Vector3()).setFromMatrixPosition(mesh.matrixWorld) : null;
      const parity = mesh.__hobunjiXrayBoundParity;
      const capturedPose = parity && parity.hook === drawHook && parity.isFresh?.()
        ? parity.visibleMatrixWorld : null; // May be the alternative matrix in the real parity draw.
      // A fixed one- or two-pass loop avoids allocating a closure or array for
      // each tool, NPC hand and foot during every projected x-ray bounds test.
      for (let poseIndex = 0; poseIndex < (capturedPose ? 2 : 1); poseIndex++) {
        const matrix = poseIndex === 0 ? mesh.matrixWorld : capturedPose;
        if (skinned) {
          const failure = forEachSkinnedBox(mesh, matrix, (box, skinMatrix) => includeLocalBox(mesh, box, skinMatrix));
          if (failure) {
            lastScissorFailureReason = failure;
            const label = `${mesh.name || mesh.type}${failure === 'skinned-draw-hook' ? '@' + (mesh.onBeforeRender.name || 'anonymous') : ''}`;
            const counts = replayScissorRect.fullscreenMeshes ||= Object.create(null); // Mesh (and hook) -> fullscreen replays it forced.
            counts[label] = (counts[label] || 0) + 1;
            return false;
          }
        } else if (!includeLocalBox(mesh, geometry.boundingBox, matrix)) return false;
      }
      if (skinned) skinnedScissorBounds++;
      return true;
    }
    function includeLocalBox(mesh, localBox, matrix) {
      scissorBox.copy(localBox).applyMatrix4(matrix);
      const vfxPadding = Number(mesh.userData?.hobunjiHeldOverlayVfxPadding) || 0; // Preserve the original dynamic aura margin.
      if (vfxPadding > 0) scissorBox.expandByScalar(vfxPadding * matrix.getMaxScaleOnAxis());
      const garmentPadding = Number(mesh.userData?.hobunjiXrayDeformPadding) || 0; // CPU rest bounds miss GPU-skinned leg displacement; a conservative world-space margin prevents scissor clipping.
      if (garmentPadding > 0) scissorBox.expandByScalar(garmentPadding * matrix.getMaxScaleOnAxis());
      const dungeonRise = Number(mesh.userData?.hobunjiDungeonFireVfxPadding) || 0; // Preserve the fire plume's world-Y reach.
      if (dungeonRise > 0) {
        const lateral = .55;
        scissorBox.min.x -= lateral; scissorBox.max.x += lateral;
        scissorBox.min.z -= lateral; scissorBox.max.z += lateral;
        scissorBox.min.y -= lateral; scissorBox.max.y += dungeonRise;
      }
      const origin = replayScissorRect.rotationOrigin;
      if (origin) { // Any draw-time yaw about the origin stays inside this sphere's box.
        const dx = Math.max(Math.abs(scissorBox.min.x - origin.x), Math.abs(scissorBox.max.x - origin.x));
        const dy = Math.max(Math.abs(scissorBox.min.y - origin.y), Math.abs(scissorBox.max.y - origin.y));
        const dz = Math.max(Math.abs(scissorBox.min.z - origin.z), Math.abs(scissorBox.max.z - origin.z));
        const radius = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (!Number.isFinite(radius)) { lastScissorFailureReason = 'non-finite-projection'; return false; }
        scissorBox.min.set(origin.x - radius, origin.y - radius, origin.z - radius);
        scissorBox.max.set(origin.x + radius, origin.y + radius, origin.z + radius);
        replayScissorRect.rotationHookBounds = (replayScissorRect.rotationHookBounds || 0) + 1; // Boxes widened for a rotation-only draw hook.
      }
      return includeBox(scissorBox);
    }
    function includeParticleBounds(particle) {
      if (!particle.isSprite) return includeBounds(particle);
      const radius = spriteWorldExtent(particle, scissorCorner);
      if (!(radius >= 0 && radius < Infinity)) return false;
      scissorBox.min.set(scissorCorner.x - radius, scissorCorner.y - radius, scissorCorner.z - radius);
      scissorBox.max.set(scissorCorner.x + radius, scissorCorner.y + radius, scissorCorner.z + radius);
      return includeBox(scissorBox);
    }
    // View-space corners for near-plane clipping (x,y,z per corner; index bits x=1, y=2, z=4).
    const view = replayScissorRect.viewCorners || (replayScissorRect.viewCorners = new Float64Array(24));
    function includeProjected(x, y, z) {
      scissorCorner.set(x, y, z).applyMatrix4(camera.projectionMatrix);
      if (!Number.isFinite(scissorCorner.x) || !Number.isFinite(scissorCorner.y)) return false;
      if (scissorCorner.x < minX) minX = scissorCorner.x;
      if (scissorCorner.x > maxX) maxX = scissorCorner.x;
      if (scissorCorner.y < minY) minY = scissorCorner.y;
      if (scissorCorner.y > maxY) maxY = scissorCorner.y;
      return true;
    }
    function includeBox({ min, max }) {
      const perspective = !!camera.isPerspectiveCamera;
      let behind = 0;
      for (let corner = 0; corner < 8; corner++) {
        scissorCorner.set(corner & 1 ? max.x : min.x, corner & 2 ? max.y : min.y, corner & 4 ? max.z : min.z);
        scissorCorner.applyMatrix4(camera.matrixWorldInverse);
        view[corner * 3] = scissorCorner.x; view[corner * 3 + 1] = scissorCorner.y; view[corner * 3 + 2] = scissorCorner.z;
        if (-scissorCorner.z > replayScissorRect.maxViewDepth) replayScissorRect.maxViewDepth = -scissorCorner.z;
        if (perspective && scissorCorner.z > -near) behind++;
      }
      if (behind === 8) return true; // Wholly behind the near plane: the GPU clips every fragment of it.
      // A box crossing the near plane is clipped to it exactly as the GPU clips
      // its triangles: the visible part is the hull of the in-front corners and
      // the points where box edges cross z = -near, so their projections bound
      // every pixel it can draw. (This used to force a full-screen replay.)
      for (let corner = 0; corner < 8; corner++) {
        const z = view[corner * 3 + 2];
        if (behind && z > -near) continue;
        if (!includeProjected(view[corner * 3], view[corner * 3 + 1], z)) { lastScissorFailureReason = 'non-finite-projection'; return false; }
      }
      if (!behind) return true;
      for (let a = 0; a < 8; a++) {
        for (let bit = 1; bit < 8; bit <<= 1) {
          if (a & bit) continue; // Each of the 12 edges once: from the corner with this axis bit clear.
          const b = a | bit;
          const za = view[a * 3 + 2], zb = view[b * 3 + 2];
          if ((za > -near) === (zb > -near)) continue;
          const t = (-near - za) / (zb - za);
          if (!includeProjected(view[a * 3] + (view[b * 3] - view[a * 3]) * t,
            view[a * 3 + 1] + (view[b * 3 + 1] - view[a * 3 + 1]) * t, -near)) {
            lastScissorFailureReason = 'non-finite-projection';
            return false;
          }
        }
      }
      replayScissorRect.nearPlaneClippedBoxes = (replayScissorRect.nearPlaneClippedBoxes || 0) + 1;
      return true;
    }
    if (worldBox && !includeBox(worldBox)) return false;
    for (const mesh of meshes) {
      if (!includeBounds(mesh)) return false;
      // Dual wield copies live under an invisible source blade. Its registry
      // entry defines the normal scissor, but its transformed child blades
      // (and their emitters) can be far outside that source rectangle. Only
      // project descendants with *live* aura padding; ordinary children add
      // no replay work and hidden offhand copies must not enlarge the pass.
      if (!mesh.children?.length || !mesh.traverseVisible) continue;
      let valid = true; // Used to conservatively disable scissoring if a child emitter has unreliable bounds.
      mesh.traverseVisible(child => {
        if (!valid || child === mesh) return;
        if (Number(child.userData?.hobunjiHeldOverlayVfxPadding) > 0 || Number(child.userData?.hobunjiDungeonFireVfxPadding) > 0) {
          if (!includeBounds(child)) valid = false;
        } else if (needsParticleBounds(child, mesh) && !includeParticleBounds(child)) valid = false; // Drawn only inside this scissor now.
      });
      if (!valid) {
        lastScissorFailureReason = 'unbounded-child-emitter';
        return false;
      }
    }
    lastScissorFailureReason = 'none';
    scissorTargetWidth = width;
    scissorTargetHeight = height;
    if (minX === Infinity) { out.set(0, 0, 0, 0); return true; } // Nothing drawable: no replay pixel can change.
    const xPadding = SCISSOR_MARGIN_PX + Math.ceil(paddingNdc * width * 0.5); // Includes the shell shader's screen-space vertex extrusion.
    const yPadding = SCISSOR_MARGIN_PX + Math.ceil(paddingNdc * height * 0.5);
    const x0 = Math.max(0, Math.floor((minX * 0.5 + 0.5) * width) - xPadding);
    const y0 = Math.max(0, Math.floor((minY * 0.5 + 0.5) * height) - yPadding);
    const x1 = Math.min(width, Math.ceil((maxX * 0.5 + 0.5) * width) + xPadding);
    const y1 = Math.min(height, Math.ceil((maxY * 0.5 + 0.5) * height) + yPadding);
    out.set(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
    lastReplayScissorCoverage = (out.z * out.w) / (width * height);
    return true;
  }

  function restoreRendererScissor(renderer) {
    // setRenderTarget re-derives viewport/scissor/scissor-test for the current
    // target exactly as three.js itself would, undoing the clip above.
    renderer.setRenderTarget(renderer.getRenderTarget(), renderer.getActiveCubeFace?.() || 0, renderer.getActiveMipmapLevel?.() || 0);
  }

  const WATER_TINT_TILE_RADIUS = 3; // Permits long tools and adjacent banks while excluding remote waterways.
  const waterTintWorldBounds = new THREE.Box3(); // Reused for non-merged water/slush geometry without tile metadata.
  const waterActorTileNeighborhoods = new WeakMap(); // Cached 7×7 tile keys per actor root; updated only when its tile changes.

  function nearbyWaterTileKeys(scope) {
    const root = scope.root;
    const old = root && waterActorTileNeighborhoods.get(root);
    if (old && old.col === scope.col && old.row === scope.row) return old.keys;
    const keys = []; // Used only against wet-tile footprints, avoiding repeated string allocation per water mesh per frame.
    for (let row = scope.row - WATER_TINT_TILE_RADIUS; row <= scope.row + WATER_TINT_TILE_RADIUS; row++) {
      for (let col = scope.col - WATER_TINT_TILE_RADIUS; col <= scope.col + WATER_TINT_TILE_RADIUS; col++) {
        keys.push(col + ',' + row);
      }
    }
    if (root) waterActorTileNeighborhoods.set(root, { col: scope.col, row: scope.row, keys });
    return keys;
  }

  function waterCoverFootprint(cover) {
    const footprint = cover.userData?.hobunjiWaterTileFootprint;
    if (!footprint?.staticSlush) return footprint;
    // The generated cap uses absolute grid X/Z. If a caller transforms it, the
    // cached world-grid cells are invalid; use conservative world bounds instead.
    const m = cover.matrixWorld?.elements;
    return m && m[0] === 1 && m[2] === 0 && m[4] === 0 && m[6] === 0 &&
      m[8] === 0 && m[10] === 1 && m[12] === 0 && m[14] === 0 ? footprint : null;
  }

  function tintCoverNearActor(cover, scopes, boundsCache = null) {
    const footprint = waterCoverFootprint(cover);
    if (Array.isArray(footprint?.bounds)) {
      const [minCol, minRow, maxCol, maxRow] = footprint.bounds;
      for (const scope of scopes) {
        if (!Number.isFinite(scope.col) || !Number.isFinite(scope.row)) return true; // Unknown coordinates fail open to preserve real water coverage.
        if (scope.col + WATER_TINT_TILE_RADIUS + 1 < minCol
            || scope.col - WATER_TINT_TILE_RADIUS > maxCol
            || scope.row + WATER_TINT_TILE_RADIUS + 1 < minRow
            || scope.row - WATER_TINT_TILE_RADIUS > maxRow) continue;
        if (footprint.slushTileHeights) {
          if (footprint.slushFull) return true;
          // Include tiles touching the inclusive world bounds of the neighborhood,
          // matching the old chunk AABB broad phase at shared edges.
          const stride = maxCol - minCol;
          for (let row = Math.max(minRow, scope.row - WATER_TINT_TILE_RADIUS - 1);
              row < Math.min(maxRow, scope.row + WATER_TINT_TILE_RADIUS + 2); row++) {
            for (let col = Math.max(minCol, scope.col - WATER_TINT_TILE_RADIUS - 1);
                col < Math.min(maxCol, scope.col + WATER_TINT_TILE_RADIUS + 2); col++) {
              if (!Number.isNaN(footprint.slushTileHeights[(row - minRow) * stride + col - minCol])) return true;
            }
          }
          continue;
        }
        if (!footprint.tiles) return true; // A genuine map-wide flood occupies this entire rectangle.
        for (const key of nearbyWaterTileKeys(scope)) if (footprint.tiles.has(key)) return true;
      }
      return false;
    }
    // Untagged scenery or transformed slush falls back to world bounds.
    // Uncertain meshes stay eligible.
    const geometry = cover.geometry;
    if (!geometry?.boundingBox) geometry?.computeBoundingBox?.();
    if (!geometry?.boundingBox || !cover.matrixWorld) return true;
    let worldBounds = boundsCache?.get(cover);
    if (!worldBounds) {
      worldBounds = (boundsCache ? new THREE.Box3() : waterTintWorldBounds).copy(geometry.boundingBox).applyMatrix4(cover.matrixWorld);
      boundsCache?.set(cover, worldBounds);
    }
    const { min, max } = worldBounds;
    if (![min.x, min.z, max.x, max.z].every(Number.isFinite)) return true;
    for (const scope of scopes) {
      if (!Number.isFinite(scope.col) || !Number.isFinite(scope.row)) return true;
      if (max.x >= scope.col - WATER_TINT_TILE_RADIUS
          && min.x <= scope.col + WATER_TINT_TILE_RADIUS + 1
          && max.z >= scope.row - WATER_TINT_TILE_RADIUS
          && min.z <= scope.row + WATER_TINT_TILE_RADIUS + 1) return true;
    }
    return false;
  }


  const WATER_REPLAY_MAX_SCOPES = 12; // Six vec4 uniforms keep the additional water shader cost low on WebGL1 mobile.

  function beginWaterReplayClip(covers, scopes, hasUnknownOwner) {
    const states = new Map(); // Shared water uniforms restored in the outer replay finally block.
    lastWaterClipScopes = 0;
    lastWaterClipOverflow = 0;
    if (hasUnknownOwner || !covers.length) return states; // Unknown world positions must not erase legitimate submersion.
    // Basic-material slush cannot consume the merged-water shader's clip uniforms.
    // Collect capable materials first, avoiding the entire scope scan on slush-only frames.
    const clipMaterials = new Set(); // Deduplicate shared shader materials across cover meshes.
    for (const cover of covers) forEachMaterial(cover.material, material => {
      const uniforms = material?.uniforms;
      if (uniforms?.uHobunjiWaterReplayClipScopeCount && uniforms.uHobunjiWaterReplayClipRadius &&
          uniforms.uHobunjiWaterReplayClipScopes?.value instanceof Float32Array &&
          uniforms.uHobunjiWaterReplayClipScopes.value.length >= 24) clipMaterials.add(material);
    });
    if (!clipMaterials.size) return states;
    const tiles = new Map(); // One clip tile per distinct wet actor, not one per hand, foot, or weapon.
    for (const scope of scopes) {
      if (!Number.isFinite(scope?.col) || !Number.isFinite(scope?.row)) continue;
      const col = Math.floor(scope.col), row = Math.floor(scope.row); // The same owner tile used by ground-x-ray neighborhoods.
      const key = col + ',' + row; // A confirmed wet tile needs no repeated cover scan.
      if (tiles.has(key) || !covers.some(cover => tintCoverNearActor(cover, [scope]))) continue;
      tiles.set(key, { col, row });
    }
    if (!tiles.size) return states;
    if (tiles.size > WATER_REPLAY_MAX_SCOPES) {
      lastWaterClipOverflow = tiles.size; // Preserve all wet actors rather than truncate and erase their water tint.
      return states;
    }
    for (const material of clipMaterials) {
      const uniforms = material.uniforms;
      const count = uniforms.uHobunjiWaterReplayClipScopeCount;
      const radius = uniforms.uHobunjiWaterReplayClipRadius;
      const packed = uniforms.uHobunjiWaterReplayClipScopes;
      states.set(material, { count: count.value, radius: radius.value, packed: packed.value.slice() });
      packed.value.fill(0);
      let i = 0;
      for (const tile of tiles.values()) {
        packed.value[i * 2] = tile.col;
        packed.value[i * 2 + 1] = tile.row;
        i++;
      }
      radius.value = WATER_TINT_TILE_RADIUS + 0.5;
      count.value = tiles.size;
    }
    if (states.size) lastWaterClipScopes = tiles.size;
    return states;
  }

  function endWaterReplayClip(states) {
    for (const [material, previous] of states) {
      const uniforms = material.uniforms;
      uniforms.uHobunjiWaterReplayClipScopeCount.value = previous.count;
      uniforms.uHobunjiWaterReplayClipRadius.value = previous.radius;
      uniforms.uHobunjiWaterReplayClipScopes.value.set(previous.packed);
    }
  }

  const footTintScreenRect = new THREE.Vector4(); // Reused scratch: no per-frame allocation.
  function hasOverlappingHeldCover(renderer, camera, overlayMeshes, tintCovers) {
    if (!overlayMeshes.length || !tintCovers.length) return false;
    // The ordinary scene contains water far from the character even on dry
    // tiles. Do not pay for extra rendering passes when none of that
    // water/slush can overlap hands, held gear or feet. Match the existing
    // replay scissor's conservative projection, including near-plane clipping.
    if (!replayScissorRect(renderer, camera, overlayMeshes, footTintScreenRect)) return true;
    if (footTintScreenRect.z <= 0 || footTintScreenRect.w <= 0) return false;
    if (!setReplayCullFrustum(camera, footTintScreenRect, scissorTargetWidth, scissorTargetHeight)) return true;
    for (const cover of tintCovers) {
      // This frustum uses Three's regular bounding sphere. For instanced,
      // skinned, morphed or custom-frustum meshes keep the safe tint fallback.
      if (!cover.geometry || cover.isInstancedMesh || cover.isSkinnedMesh
        || cover.frustumCulled === false || cover.geometry.morphAttributes?.position?.length) return true;
      if (replayCullFrustum.intersectsObject(cover)) return true;
    }
    return false;
  }

  const XRAY_TILE_RADIUS = 1; // Player-centered participant ring: tiles around the player whose gear joins the replay.

  function isDescendantOf(object, ancestor) {
    for (let node = object; node; node = node.parent) if (node === ancestor) return true;
    return false;
  }

  function worldYOf(object) {
    const matrixY = Number(object?.matrixWorld?.elements?.[13]);
    if (Number.isFinite(matrixY)) return matrixY;
    const localY = Number(object?.position?.y);
    return Number.isFinite(localY) ? localY : NaN;
  }

  function actorRootForXrayMesh(mesh, scene, ownerDepth = 0) {
    const composer = window.PlayerBodyTransformComposer;
    const playerMesh = composer?.getPlayerMesh?.();
    if (playerMesh && isDescendantOf(mesh, playerMesh)) return { root: playerMesh, isPlayer: true };
    // Some player hand/foot rigs are composer-owned external roots rather
    // than children of playerMesh. They still share the player's floor.
    const playerVisualRoots = composer?.getVisualRoots?.() || [];
    if (playerMesh && playerVisualRoots.some(root => root && isDescendantOf(mesh, root))) return { root: playerMesh, isPlayer: true };
    const playerLegHandle = composer?.getPlayerLegHandle?.();
    if (playerMesh && playerLegHandle && isDescendantOf(mesh, playerLegHandle.group || playerLegHandle)) return { root: playerMesh, isPlayer: true };
    let namedAnimalRoot = null;
    for (let node = mesh; node && node !== scene; node = node.parent) {
      const data = node.userData || {};
      if (data.hobunjiXrayActorRoot === true
          || data.hobunjiCharacterRigScaleRoot === true
          || String(node.name || '').startsWith('npc_walker_')
          || (heldOwnerLinkEnabled && node.name === 'bandit_avatar_group')) { // Gated with the owner link: today these parts are unowned.
        return { root: node, isPlayer: false };
      }
      // Scene-sibling weapons (BanditCombat/captain/cultural tool holders,
      // walker watchman and station tools) name their bearer explicitly; the
      // portrait mask already follows this link. Without it a hostile's weapon
      // had no owner, took the fail-safe path and forced an extra "ordinary"
      // held replay group (3 scene renders, ~350 draws in the user's fight).
      const owner = data.hobunjiHeldPortraitOwner; // Player gear always needs its ground scope, even with the NPC weapon budget disabled.
      if (playerMesh && owner === playerMesh) return { root: playerMesh, isPlayer: true };
      if (heldOwnerLinkEnabled && owner?.isObject3D && owner !== node && ownerDepth < 2) {
        return actorRootForXrayMesh(owner, scene, ownerDepth + 1) || { root: owner, isPlayer: false };
      }
      if (!namedAnimalRoot && data.namedAnimalNpc === true) namedAnimalRoot = node;
    }
    return namedAnimalRoot ? { root: namedAnimalRoot, isPlayer: false } : null;
  }

  // Who gets the ground x-ray. Every replay redraws nearby scenery once per
  // actor elevation group; in town every visible NPC's hands and feet joined
  // in and replays became 60-75% of all draw calls. The x-ray exists so the
  // floor does not swallow parts that sit at or below it:
  //   - weapons and other held items: every character (a swing can dip into
  //     the ground whatever the holder's height);
  //   - hands: the player and short species only (SHORT_XRAY_SPECIES; taller
  //     species never hold their hands that low);
  // Feet and pants never open ground-exemption groups. Water tint still uses
  // the local player ring, or the camera-distance fallback when that ring is off.
  // Parts with no resolvable owner keep the old fail-safe x-ray. Everything
  // else draws with ordinary depth like the rest of its body.
  // HeldObjectRenderOrder.setReplayParticipants('all') restores the old set;
  // setShortXraySpecies([...]) and setFeetWaterTintDistance(units) tune the rule.
  let replayParticipantPolicy = 'rule';
  let localReplayRingEnabled = true; // Gameplay default: restrict extra actor draws to the player's tile and eight neighbors.
  let localReplayRingSkips = 0; // Lifetime base-pass counter; shell selection is not counted twice.

  function createLocalReplayFilter(scene) {
    if (!localReplayRingEnabled || replayParticipantPolicy === 'all') return null; // Explicit legacy A/B mode.
    const player = window.PlayerBodyTransformComposer?.getPlayerMesh?.();
    if (!player || !isDescendantOf(player, scene)) return null; // Editor/preview scenes have no active player.
    player.updateWorldMatrix?.(true, false);
    const p = player.matrixWorld?.elements;
    if (!Number.isFinite(p?.[12]) || !Number.isFinite(p?.[14])) return null;
    const col = Math.floor(p[12]), row = Math.floor(p[14]);
    const rootEligibility = new Map(); // One position check per actor, shared by parts in this partition.
    rootEligibility.set(player, true);
    return mesh => {
      const root = actorRootForXrayMesh(mesh, scene)?.root || mesh;
      if (rootEligibility.has(root)) return rootEligibility.get(root);
      root.updateWorldMatrix?.(true, false);
      const m = root.matrixWorld?.elements;
      const near = Number.isFinite(m?.[12]) && Number.isFinite(m?.[14])
        && Math.abs(Math.floor(m[12]) - col) <= XRAY_TILE_RADIUS && Math.abs(Math.floor(m[14]) - row) <= XRAY_TILE_RADIUS;
      rootEligibility.set(root, near);
      return near;
    };
  }
  const actorXrayDefaults = Object.freeze({ animals: true, enemies: false, player: true }); // Shared with Performance settings and reset.
  let replayMode = 'full'; // Live master quality setting; individual actor preferences remain intact.
  const actorXrayEnabled = { ...actorXrayDefaults }; // Settings gates shared by the main and shell passes.
  let hasDisabledActorXray = Object.values(actorXrayEnabled).includes(false); // All-on keeps the existing replay selection fast path.
  let allActorXrayDisabled = !Object.values(actorXrayEnabled).some(Boolean); // Master fast path shared by world, shell and participant selection.
  let actorXrayBypassFrames = 0, actorXrayWaterOnlyFrames = 0; // Mobile snapshot counts bypasses and independent water tint draws.
  const actorXrayRoots = new Map(); // Current frame's character roots, shared across color and shell selection.
  let actorXrayScene = null; // Scene whose actor roots the replay selector can reuse.

  function refreshActorXrayRoots(scene) {
    actorXrayRoots.clear();
    actorXrayScene = scene;
    const visuals = window.CharacterVisuals;
    const area = window.GridTileAccessors?.getCurrentArea?.();
    if (!visuals || area == null) return;
    const kinds = visuals.KINDS; // Use the same actor categories as the rest of character rendering.
    visuals.forEachCharacter(area, (kind, root, entity) => {
      let group = 'animals'; // Creature, companion, mount, shoulder pet, livestock or creature corpse.
      if (kind === kinds.PLAYER) group = 'player';
      else if (kind === kinds.ENEMY || (kind === kinds.CORPSE && entity?.isBandit)
          || (kind === kinds.NPC && root.userData?.namedAnimalNpc !== true
          && entity?.avatarGroup?.userData?.namedAnimalNpc !== true)) group = 'enemies';
      actorXrayRoots.set(root, group);
    });
  }

  function actorXrayGroup(mesh, scene, followOwner = true) {
    for (let node = mesh; node && node !== scene; node = node.parent) {
      const group = actorXrayRoots.get(node); // The nearest actor wins, including a pet attached to the player.
      if (group) return group;
      if (node.userData?.namedAnimalNpc === true) return 'animals';
      if (node.name === 'bandit_avatar_group' || node.name?.startsWith('npc_walker_')) return 'enemies';
      const owner = node.userData?.hobunjiHeldPortraitOwner; // Independent of the A/B weapon-budget owner link.
      if (followOwner && owner?.isObject3D && owner !== node) return actorXrayGroup(owner, scene, false);
    }
    return actorRootForXrayMesh(mesh, scene)?.isPlayer ? 'player' : null; // Includes composer-owned external tools and rig roots.
  }

  function setActorXrayEnabled(group, value) {
    if (!Object.hasOwn(actorXrayEnabled, group)) return null;
    const wasAllDisabled = allActorXrayDisabled;
    actorXrayEnabled[group] = value !== false;
    hasDisabledActorXray = Object.values(actorXrayEnabled).includes(false);
    allActorXrayDisabled = replayMode !== 'full' || !Object.values(actorXrayEnabled).some(Boolean);
    if (wasAllDisabled && !allActorXrayDisabled) lastSceneScan = new WeakMap(); // Re-enable discovery before the next actor replay.
    actorXrayRoots.clear();
    actorXrayScene = null;
    if (group === 'animals' && !shoulderPetPresentation?.pairedDepth) syncShoulderPetLayering();
    return actorXrayEnabled[group];
  }

  function setReplayMode(mode) {
    if (!['full', 'water', 'none', 'material', 'depth', 'opaque'].includes(mode)) return null;
    // A selected Opaque mode has a deterministic Full fallback for the
    // legacy binary benchmark. Direct temporary opaque toggles still restore
    // the previous translucent mode without changing persisted preferences.
    const opaque = mode === 'opaque';
    setOpaqueWaterNoReplays(opaque);
    if (opaque) mode = 'full';
    if (mode === replayMode) return opaque ? 'opaque' : replayMode;
    replayMode = mode;
    // Preserve the stored experimental setting key across the shader replacement.
    window.WetSurfaceFragmentTint?.setEnabled?.(mode === 'material');
    // Recompute effective selection without changing any saved category preference.
    setActorXrayEnabled('player', actorXrayEnabled.player);
    if (mode !== 'full' && maskedHands.size) {
      // Restore even hands outside the current scene/visibility set before the next draw.
      for (const mesh of maskedHands) restoreFrontPlaneHand(mesh);
      lastHandsBehindFrontPlane = 0;
    }
    return opaque ? 'opaque' : replayMode;
  }
  // Non-player weapon x-ray budget. An armed character whose gear can reach
  // the floor gets its own x-ray group whenever its screen rectangle overlaps
  // another holder's, and in a fight everyone crowds the player: in the user's
  // Cloud Forest save one bandit added 3 scene renders and ~350 draws (the
  // group's depth rebuild and colour overlay), the dominant cost of combat.
  // Only the otherWeaponXrayLimit armed non-player actors nearest the camera
  // keep weapon x-ray; the rest draw their weapon with ordinary depth, as
  // non-participant hands and feet already do. Player and short-species gear
  // are not limited. setOtherWeaponXrayLimit(Infinity) restores everyone.
  // Default 0 (with the owner link below): other characters' weapons draw in
  // the base pass with their bearer. On a GTX 1060 that measured ~11 ms a
  // frame faster near a camp (benchmark variant npcWeaponsBasePass); they
  // look slightly different (fogged by Cloud Forest mist like their bearer,
  // layered by plain depth against grass). Settings → Render optimizations →
  // "NPC and enemy weapons in the base pass" switches back (owner link off,
  // budget Infinity: the old fail-safe x-ray for every weapon).
  let otherWeaponXrayLimit = 0;
  // Scene-sibling weapons (BanditCombat / walker tool holders) name their
  // bearer in userData.hobunjiHeldPortraitOwner. Unresolved, each armed
  // hostile took the unowned fail-safe path and opened an extra held-replay
  // group; resolved under an unlimited budget it is far worse (6 bandits:
  // 2,216 -> 5,875 draws). Resolved with a budget of 0: -257 draws, -4 scene
  // renders vs the fail-safe path.
  let heldOwnerLinkEnabled = true;
  let otherWeaponXrayBudgetSkips = 0; // Weapon meshes left to ordinary depth by the budget (snapshot()).
  let lastOtherWeaponXrayActors = 0; // Armed non-player actors seen by the last held collection.
  const shortXraySpecies = new Set(['porakaneki']);
  let feetWaterTintDistance = 6; // Water-tint fallback when the local ring is unavailable.
  let replayCameraPosition = null; // Set by wrappedRender before it collects participants.
  let nonParticipantReplaySkips = 0; // Meshes left to ordinary depth by the policy (snapshot()).
  let participantCache = new WeakMap(); // mesh -> { at, parent, owner: 'player' | 'short' | 'other' | 'unknown' }
  const actorSpeciesCache = new WeakMap(); // actor root -> species id (or '')
  const PARTICIPANT_CACHE_MS = 250;
  function actorSpecies(root) {
    if (actorSpeciesCache.has(root)) return actorSpeciesCache.get(root);
    let species = root.userData?.speciesId || '';
    if (!species) {
      root.traverse?.(node => { if (!species && node.userData?.speciesId) species = node.userData.speciesId; });
    }
    species = String(species || '').toLowerCase();
    actorSpeciesCache.set(root, species);
    return species;
  }
  function participantOwner(mesh, scene) {
    const now = performance.now();
    const cached = participantCache.get(mesh);
    if (cached && cached.parent === mesh.parent && now - cached.at < PARTICIPANT_CACHE_MS) return cached.owner;
    const actor = actorRootForXrayMesh(mesh, scene);
    const owner = !actor ? 'unknown' : actor.isPlayer === true ? 'player' : shortXraySpecies.has(actorSpecies(actor.root)) ? 'short' : 'other';
    participantCache.set(mesh, { at: now, parent: mesh.parent, owner });
    return owner;
  }
  function withinFeetWaterTintDistance(mesh) {
    const cam = replayCameraPosition;
    const e = mesh.matrixWorld?.elements;
    if (!cam || !e) return true; // No camera context: keep the old behaviour.
    const dx = e[12] - cam.x, dy = e[13] - cam.y, dz = e[14] - cam.z;
    return dx * dx + dy * dy + dz * dz <= feetWaterTintDistance * feetWaterTintDistance;
  }
  function isReplayParticipant(mesh, scene, isFoot = false, useLegacyFeetDistance = true) {
    if (replayParticipantPolicy === 'all') return true;
    const isHand = mesh.userData?.hobunjiProceduralHand === true;
    if (!isFoot && !isHand) return true; // Weapons and other held items: every character.
    const owner = participantOwner(mesh, scene);
    if (owner === 'unknown') return true;
    if (owner === 'other') return false;
    return !isFoot || !useLegacyFeetDistance || withinFeetWaterTintDistance(mesh);
  }
  function splitReplayParticipants(meshes, scene, others, isFoot = false, repairHeld = false) {
    if (allActorXrayDisabled || isFoot) {
      // Feet and their pants share normal depth; neither base nor shell replay may punch the ground for them.
      for (const mesh of meshes) { if (repairHeld) enforceHeldMesh(mesh); others.push(mesh); }
      nonParticipantReplaySkips += meshes.length;
      return []; // Even orphaned parts and legacy 'all' policy cannot admit feet or pants.
    }
    if (replayParticipantPolicy === 'all' && !hasDisabledActorXray) return meshes;
    const keep = []; // Parts left to the existing replay after applying the Settings gates.
    const nearPlayer = createLocalReplayFilter(scene); // Null in previews and explicit full-replay A/B mode.
    for (const mesh of meshes) {
      const group = hasDisabledActorXray ? actorXrayGroup(mesh, scene) : null; // Resolve categories only when needed.
      const eligible = actorXrayEnabled[group] !== false && isReplayParticipant(mesh, scene);
      const inRing = eligible && (!nearPlayer || nearPlayer(mesh));
      if (inRing) keep.push(mesh);
      else {
        if (repairHeld) enforceHeldMesh(mesh); // Keep the regular-pass held invariant without a second owner lookup.
        others.push(mesh);
        nonParticipantReplaySkips++;
        if (eligible && !inRing) localReplayRingSkips++;
      }
    }
    return repairHeld && replayParticipantPolicy !== 'all' ? limitOtherWeaponParticipants(keep, scene, others) : keep;
  }
  // Keeps weapon x-ray for the otherWeaponXrayLimit nearest armed non-player
  // actors (by root distance to the camera); preserves the original order,
  // which the screen-space group batching depends on.
  const budgetActors = new Map(); // root -> { d2, meshes }; reused every collect (twice a frame).
  const budgetRanked = [];
  const budgetDropped = new Set();
  function limitOtherWeaponParticipants(keep, scene, others) {
    const cam = replayCameraPosition;
    const actors = budgetActors;
    actors.clear();
    for (const mesh of keep) {
      if (mesh.userData?.hobunjiProceduralHand === true || participantOwner(mesh, scene) !== 'other') continue;
      const root = actorRootForXrayMesh(mesh, scene)?.root;
      if (!root) continue;
      let entry = actors.get(root);
      if (!entry) {
        const e = root.matrixWorld?.elements;
        const d2 = cam && e ? (e[12] - cam.x) ** 2 + (e[13] - cam.y) ** 2 + (e[14] - cam.z) ** 2 : 0;
        actors.set(root, entry = { d2, meshes: [] });
      }
      entry.meshes.push(mesh);
    }
    lastOtherWeaponXrayActors = actors.size;
    if (!(actors.size > otherWeaponXrayLimit)) { actors.clear(); return keep; }
    const dropped = budgetDropped;
    dropped.clear();
    budgetRanked.length = 0;
    for (const entry of actors.values()) budgetRanked.push(entry);
    budgetRanked.sort((a, b) => a.d2 - b.d2);
    for (let rank = otherWeaponXrayLimit; rank < budgetRanked.length; rank++) for (const mesh of budgetRanked[rank].meshes) dropped.add(mesh);
    budgetRanked.length = 0;
    actors.clear(); // Holds no actor roots between frames.
    const kept = [];
    for (const mesh of keep) {
      if (!dropped.has(mesh)) { kept.push(mesh); continue; }
      enforceHeldMesh(mesh); // Same ordinary-depth path as any non-participant held mesh.
      others.push(mesh);
      nonParticipantReplaySkips++;
      otherWeaponXrayBudgetSkips++;
    }
    dropped.clear();
    return kept;
  }

  function actorXrayScope(mesh, scene, cache) {
    const actor = actorRootForXrayMesh(mesh, scene);
    if (!actor?.root) return null; // Unknown ownership fails closed: ordinary ground remains in front of the object.
    const root = actor.root;
    if (cache.has(root)) return cache.get(root);
    let elevation = worldYOf(root);
    const matrix = root.matrixWorld?.elements; // The holder root is already in the game's one-world-unit-per-tile coordinates.
    const x = Number.isFinite(matrix?.[12]) ? matrix[12] : Number(root.position?.x); // Actual actor X for the circular ground reveal.
    const z = Number.isFinite(matrix?.[14]) ? matrix[14] : Number(root.position?.z); // Actual actor Z, not a snapped tile corner.
    const col = Math.floor(x);
    const row = Math.floor(z);
    if (actor.isPlayer) {
      const ruinFloor = window.DevRandomRuin?.getPlayerGroundSupportY?.(); // The active ruin owns physical footing, independent of rig animation and plasm sink.
      if (Number.isFinite(ruinFloor)) {
        const scope = { elevation: ruinFloor, col, row, x, z, root }; // Keep the floor height and tile tied to the same holder.
        cache.set(root, scope);
        return scope;
      }
      // Read the exact elevation channel already used by the player composer.
      // The wrapper runs before the visible draw applies its temporary body
      // transforms, so root.worldY plus this channel is the standing surface.
      const parentY = root.parent ? worldYOf(root.parent) : 0;
      const localY = Number(root.position?.y);
      if (Number.isFinite(parentY) && Number.isFinite(localY)) elevation = parentY + localY;
      const channels = window.PlayerBodyTransformComposer?.getDebug?.()?.channels || [];
      for (const channel of channels) {
        if (channel.enabled === false || channel.includePlayer === false || channel.name !== 'townSubtleElevation') continue;
        elevation += Number(channel.translation?.y) || 0;
      }
    }
    const scope = { elevation, col, row, x, z, root }; // Reused by every weapon or rig part owned by this root.
    cache.set(root, scope);
    return scope;
  }



  // Resolves each visible held part's owner (standing tile and elevation) so water tint can be limited to nearby
  // covers and partitioned per owner. No held part is ever exempted from the floor, so every part is an
  // ordinary-depth part; an owner that cannot be resolved keeps the conservative world-tile tint fallback.
  function classifyReplayOwners(scene, meshes) {
    const actors = new Map(); // Resolve each actor's tile and standing floor only once per pass.
    const ordinary = [];
    const fallbackTintScopes = []; // Unknown holder roots can still gate distant water by the visible part's world tile.
    const tintScopeByMesh = new Map(); // Maps each visible held/foot mesh to its owner before tint groups are partitioned.
    let unboundedTintOwners = 0; // Unknown holders with no usable position retain conservative water tint.
    for (const mesh of meshes) {
      ordinary.push(mesh);
      const scope = actorXrayScope(mesh, scene, actors);
      if (scope && Number.isFinite(scope.elevation) && Number.isFinite(scope.col) && Number.isFinite(scope.row)) {
        tintScopeByMesh.set(mesh, scope);
        continue;
      }
      const matrix = mesh.matrixWorld?.elements; // The visible part supplies a fallback tint position, never an exemption from solid ground.
      const tintScope = Number.isFinite(matrix?.[12]) && Number.isFinite(matrix?.[14])
        ? { col: Math.floor(matrix[12]), row: Math.floor(matrix[14]), root: mesh }
        : null;
      if (tintScope) fallbackTintScopes.push(tintScope);
      else unboundedTintOwners++;
      tintScopeByMesh.set(mesh, tintScope);
    }
    return { ordinary, scopes: [...actors.values(), ...fallbackTintScopes], hasUnknownOwner: unboundedTintOwners > 0, tintScopeByMesh };
  }

  const gearWaterBounds = new THREE.Box3(); // Reused for the actual haft, rope and head, including either hand's pose.
  function meshOverlapsWaterVolume(mesh, cover, unknown = true, boundsCache = null) {
    if (!mesh.matrixWorld?.elements) return unknown;
    const geometry = mesh.geometry;
    if (!geometry?.boundingBox) geometry?.computeBoundingBox?.();
    if (!geometry?.boundingBox) return unknown;
    let meshBounds = boundsCache?.get(mesh);
    if (!meshBounds) {
      meshBounds = (boundsCache ? new THREE.Box3() : gearWaterBounds).copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      boundsCache?.set(mesh, meshBounds);
    }
    const { min, max } = meshBounds;
    if (![min.x, min.y, min.z, max.x, max.z].every(Number.isFinite)) return unknown;
    const footprint = waterCoverFootprint(cover);
    if (!cover.geometry?.boundingBox) cover.geometry?.computeBoundingBox?.();
    if (cover.geometry?.boundingBox && cover.matrixWorld?.elements) {
      let water = boundsCache?.get(cover); // Share the transformed cover box within this selection phase.
      if (!water) {
        water = (boundsCache ? new THREE.Box3() : waterTintWorldBounds).copy(cover.geometry.boundingBox).applyMatrix4(cover.matrixWorld);
        boundsCache?.set(cover, water);
      }
      if (min.y > water.max.y || min.x > water.max.x || max.x < water.min.x || min.z > water.max.z || max.z < water.min.z) return false;
    }
    if (!Array.isArray(footprint?.bounds)) return true;
    const [left, top, right, bottom] = footprint.bounds;
    const edgePadding = footprint.staticSlush ? 0.00001 : 0; // Rooted slush includes shared tile edges.
    if (max.x + edgePadding < left || min.x - edgePadding >= right || max.z + edgePadding < top || min.z - edgePadding >= bottom) return false;
    if (!footprint.tiles && !footprint.slushTileHeights) return true; // Flood rectangle without per-cell data.
    // Check the rendered height of the intersected water tiles. A tall waterfall
    // upstream must not make a weapon above the water here count as submerged.
    const matrix = cover.matrixWorld?.elements; // Merged tile metadata has world X/Z and mesh-local heights.
    const useTileHeight = matrix?.[1] === 0 && matrix[9] === 0 && matrix[5] > 0;
    for (let row = Math.max(top, Math.floor(min.z - edgePadding)); row < Math.min(bottom, Math.floor(max.z + edgePadding) + 1); row++) {
      for (let col = Math.max(left, Math.floor(min.x - edgePadding)); col < Math.min(right, Math.floor(max.x + edgePadding) + 1); col++) {
        let localTop; // Either dense static slush or sparse merged-water metadata.
        if (footprint.slushTileHeights) {
          localTop = footprint.slushTileHeights[(row - top) * (right - left) + col - left];
          if (Number.isNaN(localTop)) continue;
        } else {
          const key = col + ',' + row;
          if (!footprint.tiles.has(key)) continue;
          localTop = footprint.tileMaxY?.get(key) ?? footprint.baselineMaxY;
        }
        if (!useTileHeight || !Number.isFinite(localTop) || min.y <= localTop * matrix[5] + matrix[13]) return true;
      }
    }
    return false;
  }

  function isWaterBoundGear(mesh) {
    const flags = mesh?.userData; // Physical gear identity never depends on whether the front portrait masks it.
    return !!(flags?.hobunjiHeldObjectPlane === true || flags?.hobunjiWeaponAssemblyPart === true)
      && flags?.hobunjiProceduralHand !== true && flags?.hobunjiProceduralFoot !== true;
  }

  function gearOverlapsWaterVolume(mesh, cover, boundsCache = null) {
    return !isWaterBoundGear(mesh) || mesh.isSkinnedMesh || !!mesh.__hobunjiXrayBoundParity || meshOverlapsWaterVolume(mesh, cover, true, boundsCache); // Don't reject a potentially wet draw-time pose using rest bounds.
  }

  // The old standing-tile gate remains available as an explicit diagnostic override.
  // Normal rendering uses the actual posed art and cover depth, just as held equipment does.
  function actorStandsInWater(cover, scope) {
    const footprint = waterCoverFootprint(cover);
    if (!Array.isArray(footprint?.bounds)) return true;
    const [left, top, right, bottom] = footprint.bounds;
    if (scope.col < left || scope.col >= right || scope.row < top || scope.row >= bottom) return false;
    if (footprint.slushTileHeights) {
      if (!Number.isInteger(scope.col) || !Number.isInteger(scope.row)) return true; // Unknown scope stays conservative.
      return !Number.isNaN(footprint.slushTileHeights[(scope.row - top) * (right - left) + scope.col - left]);
    }
    return !footprint.tiles || footprint.tiles.has(scope.col + ',' + scope.row); // No tile set = map-wide flood rectangle.
  }

  // Keep shoulder ordering separate from water eligibility: the active pair's split/auxiliary
  // cards may not belong to the ordinary body registry, but their visible fragments need the same depth stamp.
  function waterPortraitSources(scene, portraits) {
    if (!previouslyPresentedPet?.avatarRef) return { sources: portraits, paired: null };
    const parts = pairedShoulderDepthSources(scene, true); // Same bounded live sources as the mist depth helper, including legacy color stacks.
    if (!parts.length) return { sources: portraits, paired: null };
    return { sources: [...new Set([...portraits, ...parts])], paired: new Set(parts) };
  }

  function submergedPortraits(camera, covers, visiblePortraits, scene = null) {
    const tintRule = xrayRule('portrait.waterTint');
    if (tintRule === 'off') return { portraits: [], scopes: [], touchingCovers: new Set() };
    const portraits = []; // Visible portrait meshes with a physically overlapping water/slush surface.
    const scopes = []; // Elected portrait world tiles join gear owners in the clipped water draw.
    const touchingCovers = new Set();
    const nearPlayer = scene ? createLocalReplayFilter(scene) : null; // Preserve humanoid replay budget; standard animal cards use their actual visible water bounds.
    const { sources, paired } = waterPortraitSources(scene, visiblePortraits); // Preserve the owner/pet color stack.
    const visible = filterOffscreenReplayMeshes(camera, nearPlayer
      ? sources.filter(mesh => paired?.has(mesh) || mesh.userData?.hobunjiPlaneFace === 'front'
        || mesh.userData?.hobunjiPlaneFace === 'back' || nearPlayer(mesh)) : sources); // Animal companions can roam outside the one-tile gear ring; physical cover and frustum still gate their stamp.
    const dryPair = paired ? [] : null; // A dry foreground card still protects the wet silhouette beneath it.
    let pairWet = false; // Only expand the stamp if one of the paired cards can actually touch a cover.
    const boundsCache = new WeakMap(); // Post-base portrait bounds, discarded before another native draw.
    const nearbyByTile = new Map(); // Cards on one tile share the candidate cover list.
    for (const portrait of visible) {
      const world = portrait.matrixWorld?.elements;
      if (!world) continue;
      const scope = { col: Math.floor(world[12]), row: Math.floor(world[14]), root: portrait }; // Cache tile neighborhoods for each live card.
      const deformed = portrait.isSkinnedMesh || !!portrait.__hobunjiXrayBoundParity; // Rest-pose AABBs cannot reject an animated neck, body or pet.
      let wet = false;
      const tileKey = scope.col + ',' + scope.row;
      if (!nearbyByTile.has(tileKey)) nearbyByTile.set(tileKey, covers.filter(cover => tintCoverNearActor(cover, [scope], boundsCache)));
      for (const cover of nearbyByTile.get(tileKey)) {
        if ((tintRule === 'wet-tile' && !actorStandsInWater(cover, scope))
            || (!deformed && !meshOverlapsWaterVolume(portrait, cover, true, boundsCache))) continue;
        touchingCovers.add(cover);
        wet = true;
      }
      if (wet) {
        portraits.push(portrait); scopes.push(scope);
        if (paired?.has(portrait)) pairWet = true;
      } else if (paired?.has(portrait)) dryPair.push({ portrait, scope });
    }
    if (pairWet) for (const { portrait, scope } of dryPair) {
      portraits.push(portrait); scopes.push(scope); // Preserve physical depth of the whole color-composited pair.
    }
    return { portraits, scopes, touchingCovers };
  }

  // Physical water selection is independent of actor X-ray settings. Promote
  // nearby ordinary parts before the base draw; the shared ordinary-depth
  // transaction draws each once, then applies foreground cover alpha once.
  function isWaterStampCandidate(mesh, camera = null) {
    if (camera && mesh?.layers && !(mesh.layers.mask & camera.layers.mask)) return false;
    // Opaque art already draws before translucent water. Stamping it again
    // would double-tint it. Reject mixed or invisible material groups too.
    const materials = Array.isArray(mesh?.material) ? mesh.material : [mesh?.material];
    let hasColor = false;
    for (const material of materials) {
      if (!material || material.visible === false) continue;
      if (Number(material.opacity) <= 0 || material.transparent !== true ||
          material.depthTest === false || material.colorWrite === false ||
          (material.blending !== undefined && material.blending !== THREE.NormalBlending) ||
          ((material.map || material.alphaMap) && !(Number(material.alphaTest) > 0))) return false;
      hasColor = true;
    }
    return hasColor;
  }

  function selectWaterOnlyFeet(scene, covers, others, feet, held = null, stampTargets = null) {
    if (!covers.length || !others.length) return;
    // The selection precedes the native world draw. On the first frame after
    // entering a scene, or a moving flood, cover matrices can still be stale.
    if (!stampTargets) for (const cover of covers) cover.updateWorldMatrix?.(true, false);
    const nearPlayer = createLocalReplayFilter(scene); // Keep the local physical-water replay budget.
    const scopes = new Map(); // Resolve each eligible owner's tile and elevation only once.
    const wetCovers = new Map(); // Share nearby cover candidates across each holder's limbs and gear.
    const boundsCache = new WeakMap(); // Pre-base bounds; discard before the native draw changes poses.
    let write = 0; // Compact the ordinary list in place; selected parts must not be suppressed from their own overlay.
    for (const mesh of others) {
      const data = mesh.userData;
      const lowerBody = data?.hobunjiProceduralFoot === true || data?.hobunjiPantsGarment === true || data?.hobunjiWaterOccludedBySurface === true;
      const gear = !!held && (data?.hobunjiHeldObjectPlane === true || data?.hobunjiProceduralHand === true || data?.hobunjiWeaponAssemblyPart === true);
      if ((!lowerBody && !gear) || (nearPlayer && !nearPlayer(mesh)) ||
          (stampTargets && !isWaterStampCandidate(mesh, stampTargets.camera))) { others[write++] = mesh; continue; }
      // The independent water stamp selects AFTER the base draw, which has
      // already resolved world matrices. Full's pre-base selection is unchanged.
      if (!stampTargets) mesh.updateWorldMatrix?.(true, false);
      const world = mesh.matrixWorld?.elements; // Ownerless parts can still use their own world tile.
      const scope = actorXrayScope(mesh, scene, scopes) || (Number.isFinite(world?.[12]) && Number.isFinite(world?.[14])
        ? { col: Math.floor(world[12]), row: Math.floor(world[14]), root: mesh } : null);
      if (!scope) { others[write++] = mesh; continue; }
      if (!wetCovers.has(scope)) wetCovers.set(scope, covers.filter(cover => tintCoverNearActor(cover, [scope], boundsCache)));
      const candidates = wetCovers.get(scope);
      const overlaps = cover => {
        // Post-base rigid pants/hands can use resolved bounds. Keep genuinely
        // uncertain alternate poses, skinning and morphing conservative.
        if (stampTargets ? (mesh.isSkinnedMesh || mesh.isInstancedMesh ||
            mesh.geometry?.morphAttributes?.position?.length || hasAlternateReplayPose(mesh))
          : (data.hobunjiPantsGarment === true || data.hobunjiProceduralHand === true || mesh.isSkinnedMesh || mesh.__hobunjiXrayBoundParity)) return true;
        return meshOverlapsWaterVolume(mesh, cover, true, boundsCache);
      };
      let wet = false;
      if (stampTargets) {
        for (const cover of candidates) if (overlaps(cover)) {
          wet = true; stampTargets.touchingCovers.add(cover);
        }
        if (wet) stampTargets.scopes.push(scope);
      } else wet = candidates.some(overlaps);
      if (wet) (lowerBody ? feet : held).push(mesh);
      else others[write++] = mesh;
    }
    others.length = write;
  }

  function splitXrayGroupsForTint(groups, tintScopeByMesh, nearbyTintCovers) {
    // Stencil is shared across the viewport, so a wet NPC must not cause
    // dry player/companion parts to receive that NPC's water color. Partition
    // already-compatible groups by owner proximity and the actual gear bounds.
    // Each partition draws once; this also handles shared sprite materials
    // without relying on per-object stencil flags in one material transaction.
    const coversByScope = new Map(); // Each holder shares its candidate cover list across hands, hafts, ropes and flail heads.
    const boundsCache = new WeakMap(); // Post-base gear bounds; no reuse across pose updates.
    const wetMeshes = new Set(); // Used only to assign the existing depth groups to wet/dry stencil passes.
    for (const group of groups) {
      for (const mesh of group.meshes) {
        const scope = tintScopeByMesh.get(mesh);
        if (!coversByScope.has(scope)) {
          coversByScope.set(scope, scope ? nearbyTintCovers.filter(cover => tintCoverNearActor(cover, [scope], boundsCache)) : nearbyTintCovers);
        }
        const covers = coversByScope.get(scope);
        if (covers.some(cover => gearOverlapsWaterVolume(mesh, cover, boundsCache))) wetMeshes.add(mesh);
        else if (covers.length && isWaterBoundGear(mesh)) lastDryGearWaterSkips++;
      }
    }
    const split = [];
    for (const group of groups) {
      const wetCount = group.meshes.reduce((n, mesh) => n + (wetMeshes.has(mesh) ? 1 : 0), 0);
      if (wetCount === 0 || wetCount === group.meshes.length) {
        group.tintStencilRef = wetCount ? 1 : 0;
        split.push(group);
        continue;
      }
      const refs = new Map(); // Keep wet and dry parts in one depth batch when they own distinct materials.
      const materialRefs = new Map();
      let conflict = false;
      for (const mesh of group.meshes) {
        const ref = wetMeshes.has(mesh) ? 1 : 0;
        refs.set(mesh, ref);
        forEachMaterial(mesh.material, material => {
          if (materialRefs.has(material) && materialRefs.get(material) !== ref) conflict = true;
          materialRefs.set(material, ref);
        });
      }
      if (!conflict) {
        group.tintStencilRef = refs;
        split.push(group);
        continue;
      }
      // Incompatible owners on a single shared-material group need separate
      // renders to avoid one material's stencilRef leaking to another owner.
      const wet = { meshes: [], tintStencilRef: 1 };
      const dry = { meshes: [], tintStencilRef: 0 };
      for (const mesh of group.meshes) (wetMeshes.has(mesh) ? wet : dry).meshes.push(mesh);
      if (wet.meshes.length) split.push(wet);
      if (dry.meshes.length) split.push(dry); // Dry visible pixels clear any prior wet actor stencil bit.
    }
    return split;
  }














  // Ordinary parts need repaired cutout/cover depth, but opaque world depth is
  // already present from the base draw. Keep ancestor meshes conservatively:
  // hiding one would also hide a required descendant.
  let ordinaryDepthLeavesSkipped = 0; // Pixel Probe reports redundant leaves excluded from ordinary-depth supplements.
  // Held-gear-only and water-only replay draws (HELD_OVERLAY / WATER_REPLAY camera masks) cannot draw static
  // scenery: three r128 still walks every scenery node to reject it by layer. js/aux-pass-root-prune.js keeps a
  // per-root layer union; roots whose union has no bit of the replay mask are hidden for that one draw. Held
  // gear only carries HELD_OVERLAY during its own draw and is never parented under static scenery; water
  // and tint covers carry WATER_REPLAY permanently, so the union sees them. Same pixels, fewer node visits.
  let replayStaticRootPruneEnabled = true;
  let replayStaticRootPrunes = 0, replayStaticRootsHidden = 0; // Device counters.
  function withReplayStaticRootPrune(scene, mask, draw) {
    const prune = window.AuxPassRootPrune;
    if (!replayStaticRootPruneEnabled || !prune?.beginPass || prune.passActive?.() !== false) return draw();
    const end = prune.beginPass(scene, mask);
    const roots = prune.snapshot?.().lastPassPrunedRoots || 0;
    if (roots) { replayStaticRootPrunes++; replayStaticRootsHidden += roots; }
    try { return draw(); }
    finally { end(); }
  }
  let ordinaryDepthClearsAvoided = 0; // Counts groups that retain the base depth instead of reconstructing the world.
  let ordinaryDepthSceneWalksAvoided = 0, emptyOrdinaryDepthPassesAvoided = 0, emptyHeldReplayTransactionsAvoided = 0; // Lifetime diagnostics for conservative replay rejection.
  let lastForcedGroundDepthMaterials = 0; // Mobile diagnostic: temporary ground depth writers in the latest held replay.

  function forceGroundDepthForHeldReplay(materials, savedStates) {
    // Ground selected by either the elevation or ordinary held-replay path
    // may be drawn without depth writes in the world pass. The caller gives
    // only registered ground materials; any missing depth gets reconstructed.
    // When the elevation shader is unavailable, ordinary physical occlusion
    // is the conservative fallback (even within the circle).
    let forced = 0; // Count material overrides within this colorless replay only.
    for (const material of materials || []) {
      if (material?.depthWrite !== false) continue;
      saveMaterialState(savedStates, material); // Use the existing material transaction to restore base-render state.
      material.depthWrite = true; // Mode 1 drops the near floor when supported; otherwise use real physical depth.
      forced++;
    }
    return forced;
  }
  function hideOrdinaryDepthRedraws(scene, cutouts, covers, missingGround = [], visibleCandidates = null, cameraMask = MASK_ALL) {
    const required = new Set([...cutouts, ...covers, ...missingGround]); // Also keep ground which failed to write depth in the base world pass.
    const redundant = []; // Restored before source color and every elevation replay.
    // Do not skip an empty submission if a scene hook may create drawables or perform work.
    let hasDrawables = !!((scene.onBeforeRender && scene.onBeforeRender !== objectProto.onBeforeRender) ||
      (scene.onAfterRender && scene.onAfterRender !== objectProto.onAfterRender));
    const visit = object => {
      if ((object.isMesh || object.isSprite) && !object.children?.length && !required.has(object)
          && !(object.onBeforeRender && object.onBeforeRender !== objectProto.onBeforeRender)) {
        redundant.push(object);
        return;
      }
      // Layers filter draws, not descendants. Unknown renderable types or layer state fail closed.
      if (object.isMesh || object.isSprite || object.isLine || object.isPoints || object.isImmediateRenderObject) {
        if (!object.layers || (object.layers.mask & cameraMask)) hasDrawables = true;
      } else if (object !== scene && !object.isLight && !object.isGroup && !object.isObject3D) hasDrawables = true;
    };
    if (visibleCandidates) {
      ordinaryDepthSceneWalksAvoided++;
      for (const object of visibleCandidates) if (isStillVisibleInScene(object, scene)) visit(object);
    } else scene.traverseVisible(visit);
    ordinaryDepthLeavesSkipped += redundant.length;
    return { hidden: hideObjects(redundant), hasDrawables };
  }







  function replaySelectiveHeldOverlay(renderer, scene, camera, held, feet, ground, topFaceGround, tintCovers, originalCameraMask, bodyTint = null, portraitOrder = null) {
    lastForcedGroundDepthMaterials = 0; // Clear the mobile counter even when this pass has no active gear.
    // Each actor elevation gets its own depth replay. The filter omits nearby
    // same-level floor faces, including slab edges, and retains solid cover.
    if (!held.length && !feet.length && !bodyTint?.portraits.length) {
      lastFrontPortraitMaskCount = 0;
      lastFrontPortraitGearCandidates = 0;
      lastFrontPortraitMaskedGear = 0;
      lastFrontPortraitMaskReason = 'no-visible-participants';
      lastHeldFullscreenReason = 'no-visible-participants';
      return;
    }

    const oldAutoClear = renderer.autoClear;
    const oldAutoClearColor = renderer.autoClearColor;
    const oldAutoClearDepth = renderer.autoClearDepth;
    const oldAutoClearStencil = renderer.autoClearStencil;
    const oldBackground = scene.background;
    const oldSceneAutoUpdate = scene.autoUpdate;
    const shadowMap = renderer.shadowMap;
    const oldShadowAutoUpdate = shadowMap?.autoUpdate;

    const glState = renderer.state;
    const stencilBuffer = glState?.buffers?.stencil; // Reset the write mask before clearing the held replay stencil.
    const preparation = window.PerfProfiler?.begin('held-overlay: participant preparation');
    const overlayMeshes = [...held, ...feet];
    const overlayDrawOrder = rankedHeldOverlayOrder(portraitOrder, overlayMeshes, scene); // Preserve near/far actor stacking while editing equipment ranks.
    const scissorMeshes = bodyTint?.portraits.length ? [...overlayMeshes, ...bodyTint.portraits] : overlayMeshes; // Cover both gear and wet portraits in the final tint pass.
    const groundMeshes = [...ground, ...topFaceGround];
    // Gameplay PlayerJump is the physical movement owner: never infer airborne state from
    // visual hand/weapon transforms. Raised ordinary gear otherwise reuses the base depth
    // containing far-plane clouds and distant decorative tiles.
    const flight = window.PlayerJump?.debug;
    const airborne = !!flight?.active && (flight.phase === 'air' || flight.phase === 'rope')
      && Number(flight.heightAboveGround) > 0.05;
    const backgroundMeshes = overlayMeshes.length && xrayRule('background.gearDepth') === 'ignore'
      ? collectVisible(backgroundDepthRegistry, scene) : [];
    const rebuildAirborne = airborne && overlayMeshes.length > 0 && backgroundMeshes.length > 0 && xrayRule('airborne.rebuildDepth') !== 'off';
    if (rebuildAirborne) airborneDepthRebuilds++; // Diagnostic counter, includes no-op frames with no ordinary group.
    const { ordinary, scopes, hasUnknownOwner, tintScopeByMesh } = classifyReplayOwners(scene, overlayMeshes);
    let groups = ordinary.length ? [{ meshes: ordinary }] : []; // One ordinary-depth group: no held part is ever exempted from the floor.
    // Screen-space overlap alone is insufficient: a long merged river can
    // project over the player's silhouette even when every wet tile is far away.
    // An unresolved owner falls back to the original conservative behavior.
    const nearbyTintCovers = bodyTint?.strictStamp
      ? tintCovers.filter(cover => bodyTint.touchingCovers.has(cover))
      : !hasUnknownOwner && (scopes.length || bodyTint?.portraits.length)
        ? tintCovers.filter(cover => bodyTint?.touchingCovers.has(cover) || tintCoverNearActor(cover, scopes))
        : tintCovers;
    lastNearbyTintCovers = nearbyTintCovers.length;
    lastDistantTintCovers = tintCovers.length - nearbyTintCovers.length;
    const distantTintCovers = lastDistantTintCovers ? (() => {
      const nearby = new Set(nearbyTintCovers); // Membership check once per cover, not a nested linear search for every distant water mesh.
      return tintCovers.filter(cover => !nearby.has(cover));
    })() : []; // No allocation or hide transaction for dry scenes and all-nearby water.
    const tintOverlay = lastBaseStencilBits >= 1
      && hasOverlappingHeldCover(renderer, camera, scissorMeshes, nearbyTintCovers);
    if (tintOverlay) groups = splitXrayGroupsForTint(groups, tintScopeByMesh, nearbyTintCovers);
    window.PerfProfiler?.end(preparation);
    if (!groups.length && !tintOverlay) { emptyHeldReplayTransactionsAvoided++; return; } // No gear color or intersecting water can change a pixel.
    const hasScissorApi = !!(glState?.scissor && glState?.setScissorTest); // Separates unavailable GL scissor support from unsafe geometry.
    // Airborne gear clears depth and rebuilds it; where clears ignore the scissor (WebGPU) that must cover the whole frame.
    const unclippedClear = rebuildAirborne && !!glState?.scissorClearsWholeTarget;
    let scissored = replayScissorEnabled && hasScissorApi && !unclippedClear && replayScissorRect(renderer, camera, scissorMeshes, scissorRect);
    lastHeldFullscreenReason = scissored ? 'none' : !replayScissorEnabled ? 'disabled'
      : !hasScissorApi ? 'scissor-api-unavailable' : unclippedClear ? 'airborne-unclipped-depth-clear' : lastScissorFailureReason;
    if (scissored && (scissorRect.z <= 0 || scissorRect.w <= 0)) { emptyHeldReplayTransactionsAvoided++; return; } // Valid empty union: no drawable pixel, stencil or depth change.
    const groupCullCandidates = groups.length > 1 || (groups.length && replayDepthCullEnabled) ? [] : null; // Reuse the union cull traversal for tighter group depth draws (and the per-group depth cull).
    const ordinaryCandidates = groups.length ? [] : null; // Filled only by a successful union cull.
    let ordinarySnapshot = null; // Same-frame visible snapshot, never retained across renders.
    let replayCulled = null;
    let suppressedOverlay = null; // A flail head or rope can draw independently of its held haft.
    let coversHidden = null;
    let distantTintHidden = null; // Far water is excluded before every depth rebuild, not only the last tint pass.
    let waterReplayClipStates = null; // Restores clipped water shader uniforms even after a failed render.
    const colorBuffer = renderer.state?.buffers?.color;
    const canLockColorMask = !!colorBuffer?.setMask && !!colorBuffer?.setLocked;
    const ordinaryGroundMeshes = ordinary.length ? groundMeshes.filter(mesh => {
      if (!mesh?.visible) return false;
      let missingDepth = false; // Registered ground leaves needed by the ordinary held depth supplement.
      forEachMaterial(mesh.material, material => { if (material?.depthWrite === false) missingDepth = true; });
      return missingDepth;
    }) : []; // No scan when all equipment already uses actual elevation-filtered groups.
    const ordinaryGroundMaterials = new Set(); // Reuse the ground material transaction without instantiating an elevation shader for ordinary tools.
    for (const mesh of ordinaryGroundMeshes) forEachMaterial(mesh.material, material => { if (material) ordinaryGroundMaterials.add(material); });
    let baseDepthTouched = false; // A group has already cleared or rebuilt depth this replay.
    let portraitGearIds = null; // Null without 8-bit stencil; otherwise maps held weapon art to its exact character owner.
    internalReplay = true;
    try {
      distantTintHidden = distantTintCovers.length ? hideObjects(distantTintCovers) : null;
      waterReplayClipStates = beginWaterReplayClip(nearbyTintCovers, bodyTint ? [...scopes, ...bodyTint.scopes] : scopes, hasUnknownOwner);
      if (scissored) {
        glState.scissor(scissorRect);
        glState.setScissorTest(true);
        scissoredReplayCount++;
        if (overlayMeshes.length && replayCullEnabled && setReplayCullFrustum(camera, scissorRect, scissorTargetWidth, scissorTargetHeight)) {
          const cullPerf = window.PerfProfiler?.begin('held-overlay: scissor cull');
          replayCulled = hideObjects(collectReplayCulled(scene, new Set(scissorMeshes), groupCullCandidates, ordinaryCandidates));
          ordinarySnapshot = ordinaryCandidates;
          window.PerfProfiler?.end(cullPerf);
        }
      } else {
        fullscreenReplayCount++;
        lastReplayScissorCoverage = 1;
        fullscreenReasonCounts[lastHeldFullscreenReason] = (fullscreenReasonCounts[lastHeldFullscreenReason] || 0) + 1;
      }
      lastReplayDecision = scissored ? 'scissored' : 'fullscreen:' + lastHeldFullscreenReason;
      renderer.autoClear = false;
      renderer.autoClearColor = false;
      renderer.autoClearDepth = false;
      renderer.autoClearStencil = false;
      scene.background = null;
      scene.autoUpdate = false;
      if (shadowMap) shadowMap.autoUpdate = false;

      // Keep ground in the depth replay. A compatible ground material discards
      // only fragments at this actor's actual standing elevation. Unknown actor
      // ownership and unsupported shaders deliberately retain full occlusion.
      suppressedOverlay = suppressDraws(overlayMeshes);
      coversHidden = tintOverlay ? hideObjects(nearbyTintCovers) : null;
      // Multiple actor-elevation groups use the same depth-occluder registries.
      // Resolve visible entries once after hiding overlay participants; their
      // visibility is restored between groups, but membership does not change.
      const indexTiming = window.PerfProfiler?.begin('held-overlay: depth registry selection');
      const replayMemo = replayRegistryMemoEnabled ? new Map() : null; // One synchronous read batch; never reused after a draw or visibility edit.
      const cutoutDepthMeshes = groups.length && canLockColorMask ? collectVisible(pngDepthRegistry, scene, null, replayMemo) : null;
      const protectedDepthMeshes = groups.length && canLockColorMask ? collectVisible(protectedCoverRegistry, scene, null, replayMemo) : null;
      // Stamp front silhouette against base world depth before clearing any
      // same-level ground. Transparent portrait pixels do not protect weapons.
      lastFrontPortraitGearCandidates = 0;
      for (const mesh of overlayMeshes) if (isPortraitMaskedGear(mesh)) lastFrontPortraitGearCandidates++;
      const classifiedFronts = lastFrontPortraitGearCandidates ? collectVisible(frontPortraitRegistry, scene, null, replayMemo) : null;
      window.PerfProfiler?.end(indexTiming);
      replayMemo?.clear(); // No ancestor state survives the next native submission.
      const portraitMask = lastFrontPortraitGearCandidates
        ? assignPortraitStencilOwners(overlayMeshes, classifiedFronts, scene)
        : null; // Match the owner even if only physical depth is available.
      lastFrontPortraitMaskCount = portraitMask?.portraits.length || 0;
      lastFrontPortraitMaskedGear = 0;
      lastFrontPortraitMaskReason = !lastFrontPortraitGearCandidates ? 'no-eligible-gear'
        : lastBaseStencilBits < 8 ? 'stencil-unavailable'
          : !portraitMask?.portraits.length ? 'no-owner-front-portrait' : 'mask-prepared';
      if (scissored) glState.setScissorTest(false);
      // WebGL clears only writable stencil bits. A previous tint draw can leave the mask at zero.
      stencilBuffer?.setMask?.(0xff);
      renderer.clearStencil?.(); // Clear the full stencil buffer before stamping this frame's masks.
      if (scissored) glState.setScissorTest(true);
      if (lastBaseStencilBits >= 8 && portraitMask?.portraits.length) ordinarySnapshot = null; // A draw hook in the stamp can change visibility; do not reuse pre-stamp candidates.
      if (lastBaseStencilBits >= 8 && portraitMask?.portraits.length
        && stampFrontPortraitStencil(renderer, scene, camera, portraitMask.portraits, portraitMask.ownerIds, portraitOrder,
          replayRegistryMemoEnabled ? classifiedFronts : null)) {
        portraitGearIds = portraitMask.gearIds;
        lastFrontPortraitMaskedGear = portraitGearIds.size; // A rank change is effective only if an owner stencil was stamped.
        lastFrontPortraitMaskReason = portraitGearIds.size === lastFrontPortraitGearCandidates ? 'stamped' : 'partially-stamped';
      }

      for (const group of groups) {
        const groupScissored = scissored && applyElevationScissor(renderer, camera, group.meshes, glState);
        const groupDepthLimit = groupScissored ? replayScissorRect.maxViewDepth : Infinity; // This group's farthest gear depth.
        const supplementDepth = canLockColorMask && !rebuildAirborne; // Airborne gear must not reuse base sky/backdrop depth.
        if (supplementDepth) ordinaryDepthClearsAvoided++;
        else {
          renderer.clearDepth();
          baseDepthTouched = true;
        }
        const prepPerf = window.PerfProfiler?.begin('held-overlay: depth material prep');
        const depthMaterialStates = canLockColorMask
          ? prepareCutoutDepthMaterials(cutoutDepthMeshes, protectedDepthMeshes)
          : prepareNonGroundDepthMaterials(scene);
        if (ordinaryGroundMaterials.size) lastForcedGroundDepthMaterials += forceGroundDepthForHeldReplay(ordinaryGroundMaterials, depthMaterialStates);
        // The ordinary supplement previously skipped ALL terrain: ground with depthWrite:false could never block gear outside the circle.
        if (canLockColorMask) {
          colorBuffer.setMask(false);
          colorBuffer.setLocked(true);
        }
        window.PerfProfiler?.end(prepPerf);
        let groupCulled = null; // Only depth needs the bounded world occluder list.
        let npcReplayRestore = null; // Remove off-scissor uncullable NPC rigs only during this depth submission.
        const redundantDepth = supplementDepth ? hideOrdinaryDepthRedraws(scene, cutoutDepthMeshes, protectedDepthMeshes, ordinaryGroundMeshes, ordinarySnapshot, originalCameraMask) : null; // Retain only depth-relevant sprites, cover, and missing-ground leaves.
        ordinarySnapshot = null; // Never carry the snapshot across another native draw or its callbacks.
        let backgroundHidden = null; // Only the colorless depth submission drops the visual horizon; the world and final depth restore retain it.
        let colorOnlyHidden = null; // Held-gear VFX with no depth/stencil writes: no-ops while the colour mask is locked.
        try {
          if (groupScissored && groupCullCandidates) groupCulled = cullReplayGroup(camera, groupCullCandidates, supplementDepth ? groupDepthLimit : Infinity);
          if (groupScissored) npcReplayRestore = window.NpcViewFrustumCull?.suspendOutsideReplayRect?.(
            scene, camera, elevationScissorRect, scissorTargetWidth, scissorTargetHeight, group.meshes);
          backgroundHidden = backgroundMeshes.length && !supplementDepth ? hideObjects(backgroundMeshes) : null;
          if (backgroundHidden) backgroundDepthMeshesExcluded += backgroundHidden.size;
          camera.layers.mask = originalCameraMask;
          if (canLockColorMask) colorOnlyHidden = hideColorOnlyHeldVfx(scene);
          const depthRebuildPerf = window.PerfProfiler?.begin('held-overlay: elevation depth rebuild');
          if (!redundantDepth || redundantDepth.hasDrawables || shadowMap?.needsUpdate === true) {
            rawRender.call(renderer, scene, camera);
            nonGroundDepthReplayCount++;
          } else emptyOrdinaryDepthPassesAvoided++;
          window.PerfProfiler?.end(depthRebuildPerf);
        } finally {
          if (colorOnlyHidden) restoreVisibility(colorOnlyHidden);
          npcReplayRestore?.(); // Restore NPC appearance before the held/stencil color draw.
          if (backgroundHidden) restoreVisibility(backgroundHidden);
          if (redundantDepth) restoreVisibility(redundantDepth.hidden);
          if (groupCulled) restoreVisibility(groupCulled);
          if (canLockColorMask) {
            colorBuffer.setLocked(false);
            colorBuffer.setMask(true);
          }
          restoreMaterialStates(depthMaterialStates);
        }

        // This depth must be reintroduced after every clearDepth()/rebuild,
        // not just once during the original base portrait draw.
        if (!portraitGearIds && portraitMask?.portraits.length
          && stampFrontPortraitDepthFallback(renderer, scene, camera, portraitMask.portraits, portraitMask.ownerIds, portraitOrder)) {
          lastFrontPortraitMaskedGear = portraitMask.gearIds.size;
          lastFrontPortraitMaskReason = 'depth-fallback-no-stencil';
        }
        for (const mesh of group.meshes) mesh.layers.mask = HELD_OVERLAY_MASK;
        // Keep this group's scissor for the held color/stencil draw. Drawing outside
        // the group's reconstructed depth rectangle can reveal weapons through
        // unrelated foreground terrain and stamp invalid water-tint stencil bits.
        const overlayStates = tintOverlay
          ? prepareSubmergedOverlayStencilMaterials(group.meshes, group.tintStencilRef, portraitGearIds)
          : portraitGearIds ? preparePortraitGearStencilMaterials(group.meshes, portraitGearIds) : null;
        const ownParticles = showGroupGearParticles(group.meshes); // Only this group's gear particles, once, after their gear.
        try {
          camera.layers.mask = HELD_OVERLAY_MASK;
          const overlayPerf = window.PerfProfiler?.begin('held-overlay: elevation overlay render');
          withReplayStaticRootPrune(scene, HELD_OVERLAY_MASK, () => withPortraitDrawOrder(renderer, overlayDrawOrder, () => rawRender.call(renderer, scene, camera))); // Preserve actor-to-actor depth, then apply editable intra-actor gear ranks.
          window.PerfProfiler?.end(overlayPerf);
          selectiveOverlayCount++;
        } finally {
          if (ownParticles) for (const particle of ownParticles) particle.visible = false;
          if (overlayStates) restoreMaterialStates(overlayStates);
          for (const mesh of group.meshes) mesh.layers.mask = 0;
        }
      }

      // The final ground and translucent-cover restores must cover every group's
      // original union, not only the final actor's smaller replay rectangle.
      if (scissored) {
        glState.scissor(scissorRect);
        lastReplayScissorCoverage = (scissorRect.z * scissorRect.w) / (scissorTargetWidth * scissorTargetHeight);
      }
      // Restore the original complete ground depth before water/slush tinting.
      restoreDraws(suppressedOverlay);
      suppressedOverlay = null;
      if (coversHidden) { restoreVisibility(coversHidden); coversHidden = null; }
      let depthRestored = false;
      // Recover gear depth lost by clearing depth for a later group. Only visible weapon pixels can
      // replace the portrait depth, and soft rope sprites must write depth here.
      if (canLockColorMask && tintOverlay && baseDepthTouched && groups.length > 1) {
        // A later group's depth rebuild discarded the earlier groups' held depth, and many normal
        // color materials intentionally set depthWrite:false. Force depth writes for ALL held
        // sources while keeping their owner portrait test.
        const gearDepthStates = prepareSubmergedOverlayStencilMaterials(overlayMeshes, 0, portraitGearIds, true);
        colorBuffer.setMask(false);
        colorBuffer.setLocked(true);
        let gearColorOnly = null; // Read after the forced-depth transaction above.
        try {
          camera.layers.mask = HELD_OVERLAY_MASK;
          gearColorOnly = hideColorOnlyHeldVfx(scene);
          withReplayStaticRootPrune(scene, HELD_OVERLAY_MASK, () => rawRender.call(renderer, scene, camera));
        } finally {
          if (gearColorOnly) restoreVisibility(gearColorOnly);
          colorBuffer.setLocked(false);
          colorBuffer.setMask(true);
          if (gearDepthStates) restoreMaterialStates(gearDepthStates);
        }
      }
      // No scissor-depth snapshot on WebGL1 or a lost render target: the airborne
      // ordinary group cleared the base buffer to eliminate sky/cloud silhouettes.
      // Restore the actual scene depth before water tint and later postprocessing,
      // then re-add held pixels with the same owner-specific portrait stencil.
      if (rebuildAirborne && !depthRestored) {
        const originalDepthSources = suppressDraws(overlayMeshes); // The original scene depth is world-only.
        const restoreStates = prepareNonGroundDepthMaterials(scene); // Alpha-tested characters and protected covers write depth.
        const waterHidden = tintOverlay ? hideObjects(nearbyTintCovers) : null; // Translucent water was not a base depth writer.
        if (canLockColorMask) { colorBuffer.setMask(false); colorBuffer.setLocked(true); }
        try {
          camera.layers.mask = originalCameraMask;
          renderer.clearDepth();
          rawRender.call(renderer, scene, camera);
        } finally {
          if (canLockColorMask) { colorBuffer.setLocked(false); colorBuffer.setMask(true); }
          if (waterHidden) restoreVisibility(waterHidden);
          restoreMaterialStates(restoreStates);
          restoreDraws(originalDepthSources);
        }
        const raisedGearStates = prepareSubmergedOverlayStencilMaterials(overlayMeshes, 0, portraitGearIds, true);
        for (const material of raisedGearStates.keys()) material.colorWrite = false; // Depth only; original gear color is already present.
        try {
          camera.layers.mask = HELD_OVERLAY_MASK;
          withReplayStaticRootPrune(scene, HELD_OVERLAY_MASK, () => rawRender.call(renderer, scene, camera));
        } finally {
          restoreMaterialStates(raisedGearStates);
        }
        depthRestored = true; // Skip the redundant floor-only restoration after a complete world rebuild.
      }
      const needsGroundRestore = groups.length > 0 && !depthRestored && !canLockColorMask; // An ordinary supplement never removes existing floor depth.
      const groundMaterialStates = needsGroundRestore ? prepareGroundDepthMaterials(topFaceGround.length ? groundMeshes : ground) : new Map();
      try {
        camera.layers.mask = GROUND_REPLAY_MASK;
        if (needsGroundRestore) {
          const groundRestorePerf = window.PerfProfiler?.begin('held-overlay: ground restore render');
          rawRender.call(renderer, scene, camera);
          window.PerfProfiler?.end(groundRestorePerf);
          groundDepthRestoreCount++;
        }
      } finally {
        restoreMaterialStates(groundMaterialStates);
      }

      if (tintOverlay) {
        // Only water-only replay has no other depth consumers inside this block.
        let waterOnlyHidden = null;
        if (!overlayMeshes.length && bodyTint?.portraits.length && scene.children?.length) {
          const timing = window.PerfProfiler?.begin('held-overlay: water-only traversal prep');
          try { waterOnlyHidden = pruneWaterOnlyBranches(scene, bodyTint.portraits, renderer); }
          finally { window.PerfProfiler?.end(timing); }
        }
        let mixedWaterHidden = null; // Restore after both private water submissions, even on a native error.
        try {
          if (bodyTint?.portraits.length) stampSubmergedPortraits(renderer, scene, camera, bodyTint.portraits, bodyTint.strictStamp === true);
          // Distant meshes remain hidden from ALL replay stages, and the merged
          // shader rejects distant fragments of any nearby mesh as well.
          let slushRejection = 'disabled'; // No timing or proof overhead on the default path.
          if (slushSinglePassEnabled) {
            const started = performance.now();
            slushRejection = slushSinglePassRejection(nearbyTintCovers, camera,
              scissored ? scissorRect : null, scissorTargetWidth, scissorTargetHeight);
            if (slushRejection && !scissored) slushRejection += ' (fullscreen: ' + lastHeldFullscreenReason + ')';
            slushEligibilityMs += performance.now() - started;
          }
          const combineSlush = slushRejection === null; // Scoped to the exact active cover set.
          if (slushSinglePassEnabled) {
            slushSinglePassLastResult = slushRejection ?? 'combined';
            // Count completed tint submissions below, consistently for both outcomes.
          }
          // One combined draw cannot amortize the extra mixed traversal.
          if (!combineSlush && overlayMeshes.length && mixedWaterBranchPruneEnabled && scene.children?.length) {
            const prunePerf = window.PerfProfiler?.begin('held-overlay: mixed water traversal prep');
            const started = performance.now();
            try { mixedWaterHidden = pruneWaterOnlyBranches(scene, [], renderer, true); }
            finally { mixedWaterPrepMs += performance.now() - started; window.PerfProfiler?.end(prunePerf); }
          }
          const tintStates = prepareOverlayCoverTintMaterials(nearbyTintCovers, combineSlush);
          try {
            camera.layers.mask = WATER_REPLAY_MASK;
            const tintPerf = window.PerfProfiler?.begin('held-overlay: submerged gear tint');
            if (waterOnlyHidden || mixedWaterHidden) rawRender.call(renderer, scene, camera); // Already pruned to water branches.
            else withReplayStaticRootPrune(scene, WATER_REPLAY_MASK, () => rawRender.call(renderer, scene, camera));
            window.PerfProfiler?.end(tintPerf);
            waterReplayCount++;
            if (combineSlush) slushSinglePassDraws++;
            else if (slushSinglePassEnabled) {
              slushSinglePassFallbacks++;
              slushRejectionCounts[slushRejection] = (slushRejectionCounts[slushRejection] || 0) + 1;
            }
          } finally {
            restoreMaterialStates(tintStates);
          }
          if (!combineSlush) {
            const coverDepthStates = prepareTintCoverDepthMaterials(nearbyTintCovers);
            try {
              camera.layers.mask = WATER_REPLAY_MASK;
              const depthPerf = window.PerfProfiler?.begin('held-overlay: translucent cover depth');
              if (waterOnlyHidden || mixedWaterHidden) rawRender.call(renderer, scene, camera);
              else withReplayStaticRootPrune(scene, WATER_REPLAY_MASK, () => rawRender.call(renderer, scene, camera));
              window.PerfProfiler?.end(depthPerf);
            } finally {
              restoreMaterialStates(coverDepthStates);
            }
          }
        } finally {
          if (mixedWaterHidden) restoreVisibility(mixedWaterHidden);
          if (waterOnlyHidden) restoreVisibility(waterOnlyHidden);
        }
      }

      if (scissored) { restoreRendererScissor(renderer); scissored = false; }
      stencilBuffer?.setMask?.(0xff); // The read-only water tint sets the write mask to zero.
      renderer.clearStencil?.();
    } finally {
      if (suppressedOverlay) restoreDraws(suppressedOverlay);
      if (coversHidden) restoreVisibility(coversHidden);
      if (replayCulled) restoreVisibility(replayCulled);
      if (waterReplayClipStates) endWaterReplayClip(waterReplayClipStates);
      if (distantTintHidden) restoreVisibility(distantTintHidden);
      if (scissored) restoreRendererScissor(renderer);
      camera.layers.mask = originalCameraMask;
      if (shadowMap) shadowMap.autoUpdate = oldShadowAutoUpdate;
      scene.autoUpdate = oldSceneAutoUpdate;
      scene.background = oldBackground;
      renderer.autoClear = oldAutoClear;
      renderer.autoClearColor = oldAutoClearColor;
      renderer.autoClearDepth = oldAutoClearDepth;
      renderer.autoClearStencil = oldAutoClearStencil;
      internalReplay = false;
    }
  }

  function isShellOutlinePass(scene, camera) {
    const material = scene?.overrideMaterial;
    return Number(camera?.layers?.mask ?? 0) >>> 0 === SHELL_MASK
      && (material?.isShaderMaterial || material?.isNodeMaterial)
      && material.side === THREE.BackSide
      && !!material.uniforms?.uThickness;
  }


  function isStillVisibleInScene(object, scene) {
    // An onBeforeRender hook may hide/detach a mesh (or its parent) after the
    // snapshot was taken. Mirror traverseVisible's live visibility test before
    // touching a candidate's visibility.
    let current = object; // Checked against its ancestors to preserve live scene visibility.
    while (current && current !== scene) {
      if (current.visible === false) return false;
      current = current.parent;
    }
    return current === scene && scene.visible !== false;
  }




  function resetBaseReplayDiagnostics() {
    // A normal-depth frame can return before replay setup. Clear the previous replay's readings here.
    lastBaseReplayCandidates = 0;
    lastBaseOffscreenFiltered = 0;
    lastHeldFullscreenReason = 'no-visible-participants';
    lastForcedGroundDepthMaterials = 0;
    lastNearbyTintCovers = 0;
    lastDistantTintCovers = 0;
    lastWaterClipScopes = 0;
    lastWaterClipOverflow = 0;
    lastFrontPortraitMaskCount = 0; // Reset per-base-pass diagnostics, including early return paths.
    lastFrontPortraitGearCandidates = 0;
    lastFrontPortraitMaskedGear = 0;
    lastFrontPortraitMaskReason = 'no-overlay';
  }

  function isFragmentWaterCover(mesh) {
    // Merged horizontal water is built in world-grid coordinates. Curtains
    // and independently transformed objects keep their ordinary presentation.
    return !!mesh.userData?.mergedWaterStatKey && !!mesh.userData.hobunjiWaterTileFootprint &&
      mesh.material?.transparent === true && mesh.material.depthWrite === false && mesh.material.depthTest !== false;
  }

  function isDepthWetCover(mesh) {
    const material = mesh.material; // Only horizontal physical covers, not curtains, snow, or particle effects.
    return isFragmentWaterCover(mesh) || (mesh.userData?.environmentSurfaceMicroPlateau === true &&
      material?.userData?.environmentSurfaceMicroPlateauMaterial === 'slush' &&
      material.transparent === true && material.depthWrite === false && material.depthTest !== false);
  }

  // The sprite PNG factory intentionally keeps decorative weapon layers, soft fringes
  // and effects depth-free. Do not promote them: shared materials and the coverage
  // cutoff make that unsafe, and the solid gear/pants already write ordinary depth.
  function lateWetSortPhase(item, covers) {
    // Existing mist silhouettes follow the skinned portraits. Advance their
    // depth-only draws, not the portrait color or its material.
    if (item.object?.userData?.cloudForestAvatarDepthOccluder === true) {
      return item.material?.colorWrite === false && item.material.depthWrite === true &&
        item.material.depthTest === true ? 'depth-seal' : false;
    }
    if (covers.has(item.object) && item.material?.transparent === true &&
        item.material.depthWrite === false && item.material.depthTest === true) return 'late';
    // Ground-projected indicators are explicitly authored above seasonal caps.
    // Depth-test-free overlays likewise must not be washed out by late water.
    if (item.object?.userData?.environmentGroundProjection === true ||
        item.material?.depthTest === false) return 'overlay';
    return false;
  }

  // Ordinary presentation is independent of actor ground x-ray. A dry frame with all categories
  // disabled never enumerates actor roots, ground/foot replay registries, or replay occluders.
  function renderWithoutActorXray(scene, camera, allowWater = true) {
    actorXrayBypassFrames++;
    resetBaseReplayDiagnostics();
    lastBaseStencilBits = currentFramebufferStencilBits(this);
    lastHeldFullscreenReason = allowWater ? 'all-actor-xray-disabled' : replayMode === 'material' ? 'held-replay-wet-surface-fragments'
      : replayMode === 'depth' ? 'held-replay-late-wet-depth' : 'held-replay-none';
    renderWithoutActorXray.depthWetCoverCount = 0; // Last base-world diagnostic, reset on dry frames and mode changes.
    renderWithoutActorXray.waterStampParts = 0; // Last independent water mask's gear/limb count.
    lastReplayCulledCount = lastReplayKeptCount = lastReplayInstancedCulled = lastReplayInstancedKept = lastReplayInertCount = 0;
    lastReplayScissorCoverage = 0;
    lastOtherWeaponXrayActors = lastWaterPortraits = lastDryGearWaterSkips = 0;
    lastFrontPortraitMaskReason = lastHeldFullscreenReason;
    // Retain ordinary weapon/material invariants without the ownership walk. Clear old hand
    // masking so a previous replay cannot hide a wing or shell after switching the feature off.
    const held = collectVisible(heldRegistry, scene);
    for (const mesh of held) enforceHeldMesh(mesh);
    if (maskedHands.size) updateFrontPlaneHands(held, scene, camera, 'off');
    const player = window.PlayerBodyTransformComposer?.getPlayerMesh?.();
    const covers = allowWater && lastBaseStencilBits >= 1 && tintCoverRegistry.all.size ? collectVisible(tintCoverRegistry, scene) : [];
    const stampOnly = replayMode === 'water'; // Separate water correction from the equipment compositor.
    // Keep ALL covers for the replay's exclusion transaction. Only horizontal
    // covers on the current camera layer can be selected for correction.
    const stampCoverList = stampOnly ? covers.filter(mesh =>
      isDepthWetCover(mesh) && (!mesh.layers || (mesh.layers.mask & camera.layers.mask) !== 0)) : [];
    const tintPossible = covers.length > 0 && xrayRule('portrait.waterTint') !== 'off'
      && (waterPortraitRegistry.all.size > 0 || !!previouslyPresentedPet?.avatarRef);
    const portraits = player || tintPossible ? collectVisible(waterPortraitRegistry, scene) : [];
    const portraitOrder = nearbyPortraitOrder(scene, camera, portraits);
    lastRankedPortraitActors = portraitOrder?.count || 0;
    // Reuse the scene registries without opening the corrective replay path.
    const fragmentScope = replayMode === 'material'
      ? window.WetSurfaceFragmentTint?.prepare?.(this, scene, player, portraits,
          () => [collectVisible(waterOccludedRegistry, scene), held],
          () => collectVisible(tintCoverRegistry, scene, null, null, mesh =>
            isDepthWetCover(mesh) && (!mesh.layers || (mesh.layers.mask & camera.layers.mask) !== 0))) : null;
    // Alternative to atlas shading: keep the real animated cover color and sort
    // only visible horizontal wet covers after ordinary color, before fog/late HUD.
    const depthCovers = replayMode === 'depth' && this?.setTransparentSort && tintCoverRegistry.all.size
      ? collectVisible(tintCoverRegistry, scene, null, null, mesh =>
          isDepthWetCover(mesh) && (!mesh.layers || (mesh.layers.mask & camera.layers.mask) !== 0)) : [];
    const depthCoverSet = depthCovers.length ? new Set(depthCovers) : null; // Membership is constant for this synchronous draw.
    renderWithoutActorXray.depthWetCoverCount = depthCovers.length;
    // No lower-body registry walk, material changes, extra shader variants or
    // added silhouette draws. Existing mist cutouts are advanced by the sort.
    const lateCover = depthCoverSet ? item => lateWetSortPhase(item, depthCoverSet) : null;
    // Early horizontal cover color avoids re-tinting transparent actor pixels
    // that were already colored by a late surface in the base draw.
    const stampCovers = stampCoverList.length && this?.setTransparentSort ? new Set(stampCoverList) : null;
    const stampFirst = stampCovers ? item => stampCovers.has(item.object) &&
      item.material?.transparent === true && item.material.depthWrite === false && item.material.depthTest !== false : null;
    const renderBase = () => {
      try {
        return withPortraitDrawOrder(this, portraitOrder, () => originalRender.call(this, scene, camera),
          true, fragmentScope?.surfaceFirst || lateCover || stampFirst);
      } finally { fragmentScope?.end(); }
    };
    if (stampOnly) {
      const result = renderBase();
      if (!stampCovers) return result; // No horizontal wet cover or sort support: no private draws.
      const baseRenderEndedAt = performance.now();
      const bodyTint = tintPossible ? submergedPortraits(camera, stampCoverList, portraits, scene)
        : { portraits: [], scopes: [], touchingCovers: new Set() };
      bodyTint.camera = camera; // Selection uses only parts that drew in this base camera.
      bodyTint.portraits = bodyTint.portraits.filter(mesh => isWaterStampCandidate(mesh, camera));
      lastWaterPortraits = bodyTint.portraits.length;
      const parts = [...new Set([...held, ...collectVisible(waterOccludedRegistry, scene)])];
      const wetFeet = [], wetHeld = [];
      selectWaterOnlyFeet(scene, stampCoverList, parts, wetFeet, wetHeld, bodyTint);
      const visibleParts = filterOffscreenReplayMeshes(camera, [...wetFeet, ...wetHeld]);
      const stampMeshes = [...new Set([...bodyTint.portraits, ...visibleParts])];
      renderWithoutActorXray.waterStampParts = visibleParts.length;
      if (!stampMeshes.length || !bodyTint.touchingCovers.size) return result;
      actorXrayWaterOnlyFrames++;
      // Reuse the silhouette-only branch. Empty gear and ground groups make
      // color overlays, ground rebuilds, and gear particle replays unreachable.
      // Pass all covers so excluded curtains/other surfaces are hidden by the
      // shared transaction rather than accidentally drawn on its private layer.
      bodyTint.portraits = stampMeshes;
      bodyTint.strictStamp = true; // Use stricter PNG cutout only for the independent mask.
      replaySelectiveHeldOverlay(this, scene, camera, [], [], [], [], covers,
        Number(camera.layers.mask) >>> 0, bodyTint, portraitOrder);
      window.OutlineRenderPerformance?.markSceneMatricesCurrent?.(this, scene, baseRenderEndedAt);
      return result;
    }
    if (covers.length) {
      replayCameraPosition = camera.matrixWorld?.elements ? { x: camera.matrixWorld.elements[12], y: camera.matrixWorld.elements[13], z: camera.matrixWorld.elements[14] } : null;
      const others = [...new Set([...held, ...collectVisible(waterOccludedRegistry, scene)])]; // Dry path never reads the lower-body registry.
      const wetHeld = [], wetFeet = []; // Physical water candidates, independent of disabled X-ray settings.
      selectWaterOnlyFeet(scene, covers, others, wetFeet, wetHeld);
      if (wetHeld.length || wetFeet.length) {
        actorXrayWaterOnlyFrames++;
        const ground = collectVisible(groundRegistry, scene); // Missing ordinary floor depth is needed only for actual wet-part replay.
        const topFaceGround = collectVisible(topFaceGroundRegistry, scene);
        return renderActorWorld.call(this, scene, camera, wetHeld, wetFeet, ground, topFaceGround, covers,
          others, tintPossible, portraits, portraitOrder, renderBase, Number(camera.layers.mask) >>> 0);
      }
    }
    const result = renderBase();
    if (!tintPossible) return result;
    // Portrait-only water retains the inexpensive path when no parts need a color replay.
    const bodyTint = submergedPortraits(camera, covers, portraits, scene);
    lastWaterPortraits = bodyTint.portraits.length;
    if (!lastWaterPortraits) return result;
    actorXrayWaterOnlyFrames++;
    const baseRenderEndedAt = performance.now();
    replaySelectiveHeldOverlay(this, scene, camera, [], [], [], [], covers, Number(camera.layers.mask) >>> 0, bodyTint, portraitOrder);
    window.OutlineRenderPerformance?.markSceneMatricesCurrent?.(this, scene, baseRenderEndedAt);
    return result;
  }

  // Independent of the replay mode. Read only the scene's indexed horizontal water.
  // Normal rendering retains its existing sliced classification cadence.
  function createWaterSurfaceSampler(scene) {
    if (!scene?.isScene || retiredScenes.has(scene)) return null;
    if (classificationScheduled) flushClassification();
    if (!lastSceneScan.has(scene)) scanScene(scene);
    if (!horizontalWaterRegistry.all.size) return null;
    const surfaces = []; // Visible, physically indexed water; excludes slush and waterfall curtains.
    for (const cover of collectVisible(horizontalWaterRegistry, scene)) {
      if (!isWaterSurface(cover)) continue;
      const footprint = cover.userData?.hobunjiWaterTileFootprint;
      if (!footprint?.bounds) continue;
      cover.updateWorldMatrix?.(true, false);
      const m = cover.matrixWorld?.elements;
      // Merged water is built in world-grid X/Z coordinates. Skip transformed previews.
      if (!m || m[0] !== 1 || m[2] !== 0 || m[4] !== 0 || m[6] !== 0 ||
          m[8] !== 0 || m[10] !== 1 || m[12] !== 0 || m[14] !== 0 ||
          m[1] !== 0 || m[9] !== 0 || !(m[5] > 0)) continue;
      surfaces.push({ footprint, scaleY: m[5], offsetY: m[13] });
    }
    if (!surfaces.length) return null;
    // Reject dry tiles once even when several character parts/actors share the same tile.
    const candidatesByTile = surfaces.length > 1 ? new Map() : null;
    return (x, z) => {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
      const col = Math.floor(x), row = Math.floor(z), key = col + ',' + row;
      let candidates = surfaces;
      if (candidatesByTile) {
        candidates = candidatesByTile.get(key);
        if (!candidates) {
          candidates = surfaces.filter(({ footprint: f }) => {
            const [left, north, right, south] = f.bounds;
            return col >= left && col < right && row >= north && row < south && (!f.tiles || f.tiles.has(key));
          });
          candidatesByTile.set(key, candidates);
        }
      }
      let top = -Infinity;
      for (const { footprint: f, scaleY, offsetY } of candidates) {
        const [left, north, right, south] = f.bounds;
        if (col < left || col >= right || row < north || row >= south) continue;
        if (f.tiles && !f.tiles.has(key)) continue;
        const tileY = f.tileMaxY?.get(key); // Local exception geometry wins over the flat baseline.
        if (!Number.isFinite(tileY) && f.rectangles && !f.rectangles.some(r =>
          x >= r.col && x < r.col + r.width && z >= r.row && z < r.row + r.height)) continue;
        let y = tileY ?? f.baselineMaxY;
        const slope = f.tileSlopeY?.get(key);
        if (slope) {
          const [a, b, c, d] = slope, u = x - col, v = z - row;
          // Same diagonal as appendCellQuad/appendGridCellQuad.
          y = v >= u ? a + (d - c) * u + (c - a) * v
            : a + (b - a) * u + (d - b) * v;
        }
        if (Number.isFinite(y)) top = Math.max(top, y * scaleY + offsetY);
      }
      return Number.isFinite(top) ? top : null;
    };
  }

  function renderOpaqueWithoutReplays(scene, camera) {
    opaqueNoReplayFrames++;
    baseWorldRenderCount++;
    resetBaseReplayDiagnostics();
    lastHeldFullscreenReason = 'opaque-water-no-replays';
    lastFrontPortraitMaskReason = 'opaque-water-no-replays';
    lastReplayCulledCount = lastReplayKeptCount = lastReplayInstancedCulled = lastReplayInstancedKept = lastReplayInertCount = 0;
    lastReplayScissorCoverage = 0;
    lastOtherWeaponXrayActors = lastWaterPortraits = lastDryGearWaterSkips = 0;
    // Discover fresh surfaces before the native draw, without collecting replay participants.
    for (const cover of collectVisible(tintCoverRegistry, scene)) applyOpaqueSurface(cover);
    const held = collectVisible(heldRegistry, scene); // Ordinary depth remains correct when a held material is replaced in place.
    for (const mesh of held) enforceHeldMesh(mesh);
    if (maskedHands.size) updateFrontPlaneHands(held, scene, camera, 'off');
    const portraits = window.PlayerBodyTransformComposer?.getPlayerMesh?.()
      ? collectVisible(waterPortraitRegistry, scene) : [];
    const order = nearbyPortraitOrder(scene, camera, portraits);
    lastRankedPortraitActors = order?.count || 0;
    return withPortraitDrawOrder(this, order, () => originalRender.call(this, scene, camera), true);
  }

  function wrappedRender(scene, camera) {
    if (internalReplay || !scene?.isScene || !camera?.isCamera || retiredScenes.has(scene)) {
      return originalRender.call(this, scene, camera);
    }
    const worldFrame = window.RenderHooks?.currentWorldFrame?.(); // Explicit scene and renderer for the gameplay frame.
    if (worldFrame?.renderer === this && worldFrame.scene && worldFrame.scene !== scene) {
      // Fullscreen composites, fog redraws and other private scenes need their native draw only.
      // Standalone tools and an independent preview renderer keep their existing presentation.
      auxiliarySceneBypassRenders++;
      return originalRender.call(this, scene, camera);
    }
    const baseWorldPass = isBaseWorldPass(scene, camera); // Shared by actor selection and the ordinary world draw.
    const pipelinePass = baseWorldPass && shoulderPetPresentation?.pairedDepth
      ? window.WorldRenderPipeline?.currentPass?.() : null; // Fullscreen composite also uses the default camera layer.
    const shoulderColorPass = baseWorldPass && (!pipelinePass || pipelinePass === 'main' || pipelinePass === 'idle');
    try {
    if (opaqueWaterNoReplays) {
      if (!baseWorldPass) return originalRender.call(this, scene, camera);
      scanScene(scene);
      if (shoulderColorPass) syncShoulderPetLayering(camera, scene);
      return renderOpaqueWithoutReplays.call(this, scene, camera);
    }
    if (allActorXrayDisabled) {
      if (!baseWorldPass) return originalRender.call(this, scene, camera); // No shell participant collection or replay.
      scanScene(scene); // One initial registration scan, plus pending additions only.
      if (shoulderColorPass) syncShoulderPetLayering(camera,scene);
      return renderWithoutActorXray.call(this, scene, camera, replayMode === 'water' || replayMode === 'full');
    }
    replayCameraPosition = camera.matrixWorld?.elements ? { x: camera.matrixWorld.elements[12], y: camera.matrixWorld.elements[13], z: camera.matrixWorld.elements[14] } : null; // Feet x-ray distance rule.
    if (baseWorldPass) {
      if (hasDisabledActorXray) refreshActorXrayRoots(scene);
      if (shoulderColorPass) syncShoulderPetLayering(camera,scene); // Reassert paired-sprite policy after other actor depth writers.
    }
    scanScene(scene, false, baseWorldPass); // A world frame spreads the periodic repair walk over several frames.
    if (isShellOutlinePass(scene, camera)) {
      if (hasDisabledActorXray && actorXrayScene !== scene) refreshActorXrayRoots(scene);
      const shellOthers = []; // Non-participant shells stay in the ordinary shell pass (normal depth).
      const skipsBefore = nonParticipantReplaySkips, budgetSkipsBefore = otherWeaponXrayBudgetSkips, ringSkipsBefore = localReplayRingSkips;
      const held = collectVisible(heldRegistry, scene, shellOthers);
      nonParticipantReplaySkips = skipsBefore; otherWeaponXrayBudgetSkips = budgetSkipsBefore; localReplayRingSkips = ringSkipsBefore; // Counted once a frame, by the base pass.
      const shellCandidates = held.filter(mesh => hasLayer(mesh, SHELL_LAYER)
        && mesh.userData?.hobunjiProceduralHand !== true && !isAuthoredInkPlane(mesh)); // Hands and feet keep their ordinary 3D shells, without a ground replay.
      window.HobunjiHandOutlineParity?.refreshHeldMatrices?.(shellCandidates); // Refresh live hand matrices before camera culling or shell scissor projections.
      // Every held part now draws with ordinary solid-world depth, so no shell is ever exempted from the floor:
      // the ordinary shell pass already draws them correctly and there is nothing to replay.
      return originalRender.call(this, scene, camera);
    }
    if (!enabled || !baseWorldPass) return originalRender.call(this, scene, camera);
    const originalCameraMask = Number(camera.layers.mask) >>> 0;
    lastBaseStencilBits = currentFramebufferStencilBits(this);
    resetBaseReplayDiagnostics();
    const replayOthers = []; // Non-participant hands/feet/held items: drawn in the base pass, hidden from the replays.
    const held = collectVisible(heldRegistry, scene, replayOthers);
    const tintCovers = collectVisible(tintCoverRegistry, scene); // Water/slush foreground alpha applies to gear, hands and feet; not opaque snow.
    const feet = collectVisible(waterOccludedRegistry, scene, replayOthers); // Dry feet and pants stay in the ordinary base pass.
    const canTintPortraits = !!(tintCovers.length && lastBaseStencilBits >= 1
      && (waterPortraitRegistry.all.size || previouslyPresentedPet?.avatarRef));
    const portraits = canTintPortraits || window.PlayerBodyTransformComposer?.getPlayerMesh?.()
      ? collectVisible(waterPortraitRegistry, scene) : [];
    if (maskedHands.size && replayOthers.length) updateFrontPlaneHands(replayOthers, scene, camera, 'off'); // Restore previously masked shells/wings when their owner leaves the ring.
    updateFrontPlaneHands(held, scene, camera);
    if (lastBaseStencilBits >= 1 && tintCovers.length)
      selectWaterOnlyFeet(scene, tintCovers, replayOthers, feet, held); // Physical water applies even to disabled actor categories.
    const portraitOrder = nearbyPortraitOrder(scene, camera, portraits);
    lastRankedPortraitActors = portraitOrder?.count || 0;
    const renderBase = () => withPortraitDrawOrder(this, portraitOrder, () => originalRender.call(this, scene, camera), true);
    lastWaterPortraits = 0;
    lastDryGearWaterSkips = 0;
    if (!held.length && !feet.length && !canTintPortraits) return renderBase();
    // Water-only frames need no floor registries. Ordinary dry frames with no gear already returned.
    const groundMemo = replayRegistryMemoEnabled && (held.length || feet.length) ? new Map() : null; // Adjacent pure registry reads only.
    const ground = held.length || feet.length ? collectVisible(groundRegistry, scene, null, groundMemo) : [];
    const topFaceGround = held.length || feet.length ? collectVisible(topFaceGroundRegistry, scene, null, groundMemo) : [];
    groundMemo?.clear();
    // Even without nearby grass, floor or water, held gear still needs its owner's front-portrait stencil.
    // The historical early return silently bypassed this on empty/auxiliary maps (especially visible with shoulder pets).
    if (!ground.length && !topFaceGround.length && !tintCovers.length) {
      const needsOwnerMask = held.some(isPortraitMaskedGear)
        && collectVisible(frontPortraitRegistry, scene).length > 0; // The mask can use physical depth when the private stencil is absent.
      if (!needsOwnerMask) {
        lastFrontPortraitMaskReason = 'no-ground-or-owner-mask';
        lastHeldFullscreenReason = 'no-cover-or-owner-mask';
        return renderBase();
      }
    }

    return renderActorWorld.call(this, scene, camera, held, feet, ground, topFaceGround, tintCovers,
      replayOthers, canTintPortraits, portraits, portraitOrder, renderBase, originalCameraMask);
    } finally {
      if(shoulderColorPass && shoulderPetPresentation?.pairedDepth && previouslyPresentedPet){
        releaseShoulderColorState(shoulderPetPresentation,true); // Later PNG depth, mist and shell passes see ordinary depth flags.
      }
    }
  }

  // Shared ordinary-depth transaction for both X-ray setting paths.
  function renderActorWorld(scene, camera, held, feet, ground, topFaceGround, tintCovers,
    replayOthers, canTintPortraits, portraits, portraitOrder, renderBase, originalCameraMask) {
    baseWorldRenderCount++;
    for (const mesh of held) enforceHeldMesh(mesh);
    for (const mesh of ground) enforceGroundMesh(mesh);

    // Draw held items and procedural feet exactly once, after reconstructed
    // cover depth. Normal water uses depthWrite=false, so feet left in this
    // base pass could otherwise render visibly over the water surface.
    const gearParticlesHidden = beginGearParticles([...held, ...feet]); // Drawn once, in their gear's group overlay.
    try { // Whatever throws below, the particles hidden above are shown again before this render returns.
      const heldDraws = suppressDraws([...held, ...feet]);
      let result;
      const basePerf = window.PerfProfiler?.begin('held-overlay: base render');
      try {
        result = renderBase();
      } finally {
        window.PerfProfiler?.end(basePerf);
        restoreDraws(heldDraws);
      }

      const baseRenderEndedAt = performance.now(); // The scene's matrices were last computed by the base render above.
      window.HobunjiHandOutlineParity?.refreshHeldMatrices?.(held); // Update procedural hand matrices BEFORE camera filtering and subsequent depth-scissor bounds.
      const visibleHeld = filterOffscreenReplayMeshes(camera, held); // Omit offscreen rigid items only after the base pass updates world matrices.
      const visibleFeet = filterOffscreenReplayMeshes(camera, feet); // Apply the same conservative test to procedural feet.
      const bodyTint = canTintPortraits ? submergedPortraits(camera, tintCovers, portraits, scene) : null;
      lastWaterPortraits = bodyTint?.portraits.length || 0;
      lastBaseReplayCandidates = held.length + feet.length;
      lastBaseOffscreenFiltered = lastBaseReplayCandidates - visibleHeld.length - visibleFeet.length;
      const replayPerf = window.PerfProfiler?.begin('held-overlay: total replay'); // Sum of the replay sub-passes, comparable with held-overlay: base render.
      // Non-participants were drawn normally above; keep them out of the replays,
      // whose overlay passes draw everything on the held-overlay layer.
      // Their particles (enchantment, weapon fire) too: they drew once with their gear in the base pass
      // and must not show through grass in an overlay their gear is not part of.
      const otherParticles = replayOthers.length ? gearParticlesOf(replayOthers) : null;
      const othersHidden = replayOthers.length
        ? suppressDraws(otherParticles?.length ? replayOthers.concat(otherParticles) : replayOthers, HELD_OVERLAY_MASK) : null;
      releaseUnreplayedGearParticles(new Set([...visibleHeld, ...visibleFeet]));
      try {
        if (visibleHeld.length || visibleFeet.length || bodyTint?.portraits.length)
          replaySelectiveHeldOverlay(this, scene, camera, visibleHeld, visibleFeet, ground, topFaceGround, tintCovers, originalCameraMask, bodyTint, portraitOrder);
        else emptyHeldReplayTransactionsAvoided++; // Do not enter the replay transaction when all participants were rejected.
      } finally {
        if (othersHidden) restoreDraws(othersHidden);
      }
      window.PerfProfiler?.end(replayPerf);
      // The replays are renders of their own that the outline wrapper sees after the base pass, and they
      // used to end its matrix-reuse sequence. They only toggle visibility/layers/materials, so the base
      // pass's matrices are still current: re-arm the sequence for the PNG-depth/shell/mist/text passes.
      window.OutlineRenderPerformance?.markSceneMatricesCurrent?.(this, scene, baseRenderEndedAt);
      return result;
    } finally {
      endGearParticles(gearParticlesHidden);
    }
  }

  wrappedRender.__hobunjiHeldRenderOrderWrapped = true;
  wrappedRender.__hobunjiHeldRenderOrderOriginal = originalRender;
  rendererProto.render = wrappedRender;

  function snapshot() {
    if (classificationScheduled) flushClassification(); // Diagnostics/tests read counts right after add().
    return {
      installed: true,
      enabled,
      opaqueWaterNoReplays, opaqueNoReplayFrames, opaqueSurfaceMaterials: opaqueSurfaceMaterialStates.size,
      replayMode: opaqueWaterNoReplays ? 'opaque' : replayMode, // Effective master mode, independent of per-category preferences.
      depthWetCovers: !opaqueWaterNoReplays && replayMode === 'depth' ? renderWithoutActorXray.depthWetCoverCount || 0 : 0,
      waterStampParts: !opaqueWaterNoReplays && replayMode === 'water' ? renderWithoutActorXray.waterStampParts || 0 : 0,
      actorXrayEnabled: { ...actorXrayEnabled }, // Included in the existing x-ray diagnostics.
      allActorXrayDisabled, actorXrayBypassFrames, actorXrayWaterOnlyFrames, // All-off fast-path counters for mobile diagnostics.
      waterOnlyBranchPruneEnabled, waterOnlyPrunedFrames, waterOnlyPrunedBranches, waterOnlyPruneFallbacks,
      mixedWaterBranchPruneEnabled, mixedWaterPrunedFrames, mixedWaterPrunedBranches, mixedWaterPruneFallbacks, mixedWaterVisited,
      mixedWaterBudgetFallbacks, mixedWaterCooldownFallbacks, mixedWaterAttempts, mixedWaterPrepMs,
      slushSinglePassEnabled, slushSinglePassDraws, slushSinglePassFallbacks, slushSinglePassLastResult,
      slushEligibilityMs, slushRejectionCounts: { ...slushRejectionCounts },
      replayStaticRootPruneEnabled, replayStaticRootPrunes, replayStaticRootsHidden,
      replayRegistryMemoEnabled, registryAncestorReads, registryAncestorHits, frontRegistryReuses,
      slowClassificationFallbackEnabled, classificationFullScans, classificationScanSlices, classificationForcedScans, classificationExplicitInvalidations, auxiliarySceneBypassRenders,
      mode: 'ordinary-depth-replay',
      legacyHeldRenderOrder: LEGACY_HELD_RENDER_ORDER,
      heldOverlayLayer: HELD_OVERLAY_LAYER,
      groundReplayLayer: GROUND_REPLAY_LAYER,
      heldMeshes: heldCount,
      groundMeshes: groundCount,
      grassMeshes: grassCount,
      roadMeshes: roadCount,
      terrainMeshes: terrainCount,
      farmhouseFloorMeshes: farmhouseFloorCount,
      interiorFloorMeshes: interiorFloorCount,
      topFaceGroundMeshes: topFaceGroundCount,
      waterReplayMeshes: waterMeshCount,
      translucentCoverMeshes: tintCoverRegistry.all.size,
      waterOccludedMeshes: waterOccludedMeshCount,
      pantsXrayRegistrations,
      waterReplays: waterReplayCount,
      nearbyTintCovers: lastNearbyTintCovers,
      distantTintCoversSkipped: lastDistantTintCovers,
      waterClipScopes: lastWaterClipScopes,
      registryDirectScenePlacements,
      rankedPortraitActors: lastRankedPortraitActors,
      ordinaryPortraitSortDraws: withVisualSort.ordinaryDraws || 0,
      handsBehindFrontPlane: lastHandsBehindFrontPlane,
      airborneDepthRebuilds,
      backgroundDepthMeshesExcluded,
      registeredBackgroundDepthMeshes: backgroundDepthRegistry.all.size,
      handPlaneProbe: { ...handProbe },
      waterPortraits: lastWaterPortraits,
      waterDepthMode: 'physical-cover-depth; complete paired-pet depth stamp', // Mobile Pixel Probe / debug snapshot.
      dryGearWaterSkips: lastDryGearWaterSkips,
      waterClipOverflow: lastWaterClipOverflow,
      stencilBits: lastBaseStencilBits,
      missingStencilFootReplaySkips: missingStencilFootReplaySkipCount,
      scissoredReplays: scissoredReplayCount,
      fullscreenReplays: fullscreenReplayCount,
      lastReplayDecision, // What the last held replay that actually ran did (not overwritten by the all-off fast path).
      fullscreenReasons: { ...fullscreenReasonCounts },
      fullscreenMeshes: { ...(replayScissorRect.fullscreenMeshes || {}) },
      rotationHookBounds: replayScissorRect.rotationHookBounds || 0,
      lastHeldFullscreenReason,
      baseReplayCandidates: lastBaseReplayCandidates,
      baseOffscreenFiltered: lastBaseOffscreenFiltered,
      ordinaryDepthLeavesSkipped,
      ordinaryDepthClearsAvoided,
      ordinaryDepthSceneWalksAvoided, emptyOrdinaryDepthPassesAvoided, emptyHeldReplayTransactionsAvoided,
      groupScissors: groupScissorCount,
      lastReplayScissorCoverage: Number(lastReplayScissorCoverage.toFixed(4)),
      replayCullEnabled,
      replayScissorEnabled, autoInertReplayEnabled, // Read by the Settings toggles (render-optimization-settings.js).
      lastReplayCulled: lastReplayCulledCount,
      lastReplayKept: lastReplayKeptCount,
      replayDepthCullEnabled, replayDepthCulled, lastReplayDepthCulled, lastReplayDepthLimit, lastReplayDepthCandidates,
      lastReplayInstancedCulled, lastReplayInstancedKept, lastReplayInert: lastReplayInertCount, autoInertReplaySkips: autoInertReplayCount, colorOnlyDepthSkipEnabled, colorOnlyDepthSkips, skinnedScissorEnabled, skinnedScissorBounds, nearPlaneClippedBoxes: replayScissorRect.nearPlaneClippedBoxes || 0, replayParticipants: replayParticipantPolicy, shortXraySpecies: [...shortXraySpecies], feetWaterTintDistance, localReplayRingEnabled, localReplayTileRadius: XRAY_TILE_RADIUS, localReplayRingSkips, nonParticipantReplaySkips, otherWeaponXrayLimit, otherWeaponXrayBudgetSkips, lastOtherWeaponXrayActors, heldOwnerLinkEnabled, gearParticlesOnceEnabled, gearParticleSkips, lastGearParticles,
      instancedReplaySphereReuses,
      baseWorldRenders: baseWorldRenderCount,
      selectiveOverlays: selectiveOverlayCount,
      nonGroundDepthReplays: nonGroundDepthReplayCount,
      frontPortraitMasks: lastFrontPortraitMaskCount,
      frontPortraitGearCandidates: lastFrontPortraitGearCandidates,
      frontPortraitMaskedGear: lastFrontPortraitMaskedGear,
      frontPortraitMaskReason: lastFrontPortraitMaskReason,
      shoulderPetCompositor: {
        ...lastShoulderPetDecision,
        stowedBurdenAbovePet: lastShoulderPetDecision.active && !!window.Shattercasks?.backCarriedInfo?.(),
      },
      frontPortraitMaskPasses: frontPortraitMaskPassCount,
      frontPortraitDepthFallbackPasses, // Visibility into fallback use without mobile devtools.
      groundDepthRestores: groundDepthRestoreCount,
      invariantRepairs: invariantRepairCount,
      heldOrderNormalizations,
      lastHeldOrderNormalization: lastHeldOrderNormalization ? { ...lastHeldOrderNormalization } : null,
      forcedGroundDepthMaterials: lastForcedGroundDepthMaterials, // Ground depth repaired for gear without changing the world pass.
      surfaceOcclusionComposer: surfaceComposer?.snapshot?.() || null,
    };
  }

  function debugLogSnapshot() {
    const state = snapshot();
    const signature = JSON.stringify(state);
    if (signature !== lastDebugSignature) {
      lastDebugSignature = signature;
      const message = `[held-depth] enabled=${state.enabled} mode=${state.replayMode} animals=${state.actorXrayEnabled.animals} enemies=${state.actorXrayEnabled.enemies} player=${state.actorXrayEnabled.player} held=${state.heldMeshes} ground=${state.groundMeshes} (grass=${state.grassMeshes} road=${state.roadMeshes} terrain=${state.terrainMeshes} interior=${state.interiorFloorMeshes} farmhouse=${state.farmhouseFloorMeshes}) footWater=${state.waterOccludedMeshes}/${state.waterReplayMeshes}/${state.waterReplays} stencil=${state.stencilBits} stencilSkips=${state.missingStencilFootReplaySkips} base=${state.baseWorldRenders} overlay=${state.selectiveOverlays} depth=${state.nonGroundDepthReplays}/${state.groundDepthRestores} portraitMask=${state.frontPortraitMasks}/${state.frontPortraitMaskPasses} repairs=${state.invariantRepairs} scissor=${state.scissoredReplays}/${state.fullscreenReplays} lastReplay=${state.lastReplayDecision} reason=${state.lastHeldFullscreenReason} coverage=${state.lastReplayScissorCoverage} offscreen=${state.baseOffscreenFiltered}/${state.baseReplayCandidates} groupScissors=${state.groupScissors}`;
      if (typeof window.__farmLog === 'function') window.__farmLog(message, 'render');
      else console.debug(message);
    }
    return state;
  }

  // Every registry keeps its members (and the scene they were found under) in
  // strong Sets and Maps, so a scene the game discards would stay reachable
  // with all of its meshes. The inactive zone cache calls this before it empties
  // an evicted zone's scene: placed members leave through their scene bucket,
  // members not yet placed through a traversal.
  function forgetScene(scene) {
    if (!scene) return 0;
    retiredScenes.add(scene);
    if (scene === actorXrayScene) {
      actorXrayRoots.clear();
      actorXrayScene = null;
    }
    const registries = [heldRegistry, groundRegistry, topFaceGroundRegistry, horizontalWaterRegistry, tintCoverRegistry, protectedCoverRegistry, waterOccludedRegistry, pngDepthRegistry, frontPortraitRegistry, waterPortraitRegistry, backgroundDepthRegistry];
    let removed = 0;
    for (const registry of registries) {
      const bucket = registry.byScene.get(scene);
      if (bucket) for (const object of [...bucket]) if (registry.delete(object)) removed++;
      registry.byScene.delete(scene);
    }
    scene.traverse?.(object => {
      if (maskedHands.has(object)) restoreFrontPlaneHand(object);
      pendingClassification.delete(object); // A queued add must not restore references after scene disposal.
      for (const registry of registries) if (registry.delete(object)) removed++;
    });
    lastSceneScan.delete(scene);
    scanJobs.delete(scene);
    return removed;
  }

  window.HeldObjectRenderOrder = {
    installed: true,
    forgetScene,
    mode: 'ordinary-depth-replay',
    LEGACY_HELD_RENDER_ORDER,
    FOOT_WATER_MASK_LAYER,
    HELD_OVERLAY_LAYER,
    GROUND_REPLAY_LAYER,
    markHeldPlane,
    markWaterOccludedMesh,
    markGroundMesh,
    SHOULDER_PET_RENDER_ORDERS,
    setShoulderPetLayering,
    pairedShoulderDepthSources, // Mist preflight only; no state mutation or additional scene pass.
    scanScene,
    // Existing add hooks cover topology; semantic writers can request a targeted
    // reclassification after in-place changes to tags, layers or materials.
    invalidateClassification(root) {
      if (!root || retiredScenes.has(root)) return false;
      classificationExplicitInvalidations++;
      queueClassification([root]);
      return true;
    },
    snapshot,
    performanceCounters: () => ({ // No classification flush; safe for capture start/end.
      waterOnlyBranchPruneEnabled, waterOnlyPrunedFrames, waterOnlyPrunedBranches, waterOnlyPruneFallbacks,
      mixedWaterBranchPruneEnabled, mixedWaterPrunedFrames, mixedWaterPrunedBranches, mixedWaterPruneFallbacks, mixedWaterVisited,
      mixedWaterBudgetFallbacks, mixedWaterCooldownFallbacks, mixedWaterAttempts, mixedWaterPrepMs,
      slushSinglePassEnabled, slushSinglePassDraws, slushSinglePassFallbacks, slushSinglePassLastResult,
      slushEligibilityMs, slushRejectionCounts: { ...slushRejectionCounts },
      replayStaticRootPruneEnabled, replayStaticRootPrunes, replayStaticRootsHidden,
      replayRegistryMemoEnabled, registryAncestorReads, registryAncestorHits, frontRegistryReuses,
      slowClassificationFallbackEnabled, classificationFullScans, classificationScanSlices, classificationForcedScans, classificationExplicitInvalidations, auxiliarySceneBypassRenders,
      baseWorldRenderCount, selectiveOverlayCount, nonGroundDepthReplayCount, groundDepthRestoreCount,
      waterReplayCount,
      opaqueWaterNoReplays, opaqueNoReplayFrames,
      ordinaryDepthSceneWalksAvoided, emptyOrdinaryDepthPassesAvoided, emptyHeldReplayTransactionsAvoided,
    }),
    debugLogSnapshot,
    setReplayScissorEnabled: value => { replayScissorEnabled = value !== false; return replayScissorEnabled; },
    setReplayCullEnabled: value => { replayCullEnabled = value !== false; return replayCullEnabled; },
    setReplayDepthCullEnabled: value => { replayDepthCullEnabled = value !== false; return replayDepthCullEnabled; }, // A/B: occluders behind the gear.
    setAutoInertReplayEnabled: value => { autoInertReplayEnabled = value !== false; return autoInertReplayEnabled; },
    setColorOnlyDepthSkipEnabled: value => { colorOnlyDepthSkipEnabled = value !== false; return colorOnlyDepthSkipEnabled; },
    setSkinnedScissorEnabled: value => { skinnedScissorEnabled = value !== false; return skinnedScissorEnabled; },
    actorXrayDefaults,
    getActorXrayEnabled: group => Object.hasOwn(actorXrayEnabled, group) ? actorXrayEnabled[group] : null,
    setActorXrayEnabled,
    getReplayMode: () => opaqueWaterNoReplays ? 'opaque' : replayMode,
    setReplayMode,
    setOpaqueWaterNoReplays,
    isOpaqueWaterNoReplays: () => opaqueWaterNoReplays,
    createWaterSurfaceSampler,
    setSlushSinglePassEnabled: value => { slushSinglePassEnabled = value === true; return slushSinglePassEnabled; },
    setWaterOnlyBranchPruneEnabled: value => { waterOnlyBranchPruneEnabled = value !== false; return waterOnlyBranchPruneEnabled; },
    setMixedWaterBranchPruneEnabled: value => {
      const next = value === true;
      if (next !== mixedWaterBranchPruneEnabled) pruneWaterOnlyBranches.mixedCooldown = new WeakMap();
      mixedWaterBranchPruneEnabled = next;
      return next;
    },
    setReplayStaticRootPruneEnabled: value => { replayStaticRootPruneEnabled = value !== false; return replayStaticRootPruneEnabled; },
    setReplayRegistryMemoEnabled: value => { replayRegistryMemoEnabled = value === true; return replayRegistryMemoEnabled; },
    setSlowClassificationFallbackEnabled(value) {
      const next = value === true; // Reseed on changes so switching back restores immediate discovery.
      if (next !== slowClassificationFallbackEnabled) lastSceneScan = new WeakMap();
      slowClassificationFallbackEnabled = next;
      return next;
    },
    setLocalReplayRingEnabled: value => { localReplayRingEnabled = value !== false; return localReplayRingEnabled; },
    setReplayParticipants: value => { replayParticipantPolicy = value === 'all' ? 'all' : 'rule'; return replayParticipantPolicy; },
    setShortXraySpecies: list => { shortXraySpecies.clear(); for (const id of list || []) shortXraySpecies.add(String(id).toLowerCase()); return [...shortXraySpecies]; },
    setFeetWaterTintDistance: units => { const n = Number(units); if (Number.isFinite(n) && n >= 0) feetWaterTintDistance = n; return feetWaterTintDistance; },
    setGearParticlesOnceEnabled: value => { gearParticlesOnceEnabled = value !== false; return gearParticlesOnceEnabled; },
    linkGearParticle, // (particle, ownerGearMesh | null): VFX parented outside its gear, drawn once after that gear (dungeon-fire.js).
    setHeldOwnerLinkEnabled: value => { heldOwnerLinkEnabled = value !== false; participantCache = new WeakMap(); return heldOwnerLinkEnabled; },
    setOtherWeaponXrayLimit: count => { const n = Number(count); if (n === Infinity || (Number.isInteger(n) && n >= 0)) otherWeaponXrayLimit = n; return otherWeaponXrayLimit; },
    get replayingDepth() { return internalReplay; }, // The outline compositor must not start a new frame from an internal held/shell replay.
    get enabled() { return enabled; },
    // Retained as a compatibility no-op for the former camera-mode toggle.
    // Ground/grass x-ray is now an invariant of held weapon presentation.
    setEnabled() { enabled = true; },
    // Base cost A/B only (js/base-cost-ab.js): true skips the held/character redraw so its share of the frame can be measured.
    setDiagnosticBypass(value) { enabled = value !== true; return !enabled; },
    enforceHeldInvariant() {
      if (classificationScheduled) flushClassification();
      for (const mesh of heldRegistry) enforceHeldMesh(mesh);
    },
    classify(object) {
      return {
        held: isLegacyHeldPlane(object),
        surface: surfaceKindForObject(object),
        surfacePolicy: surfacePolicyForObject(object),
        ground: !!groundKind(object),
        grass: isGrassGroundCover(object),
        road: isRoadSurface(object),
        terrain: isTerrainSurface(object),
        topFacesGround: isTopFacesGroundSurface(object),
        waterSurface: isWaterSurface(object),
      tintedCover: isTintCover(object),
        waterOccluded: object?.userData?.hobunjiWaterOccludedBySurface === true,
      };
    },
  };
})();
