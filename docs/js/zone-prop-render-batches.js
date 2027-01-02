// Render-time batches for the wilderness's static props.
//
// A wilderness zone spawns many small props that each draw as several separate
// meshes: bandit and Porakaneki tents (8 two-triangle panels each), root
// totems, reagent herbs (two blade quads each), wild berry bushes, camp
// furniture (campfires, crate stacks, pedestals), cliff-door puzzle caves and
// Tzatzul nests. A headless draw census of Northern Cliffs counted ~1,700 draws
// in one frame, several hundred of them these props, and the game is CPU-bound
// on draw submission on players' machines (GPU 8-17% busy; see
// docs/architecture/performance-investigation-log.md).
//
// Same contract as js/farm-tile-render-batches.js: the props stay the single
// authority for gameplay, picking, raycasts, editors and every other system.
// For the synchronous world render only (game.js renderWorldPasses), still,
// eligible prop meshes are hidden and drawn instead as one world-space merged
// mesh per 8x8-tile cell and identical render state (material, layers, shadow
// flags, render order, vertex layout, owner kind). Anything that cannot be
// reproduced exactly by a merged copy is left alone:
//   - moving meshes: a prop whose world matrix or geometry changed within the
//     last STILL_MS is drawn normally until it settles (flames, billboards that
//     turn to the camera, doors mid-swing, a harvest animation);
//   - transparent materials (a merged copy would lose per-object depth sort),
//     custom onBeforeRender hooks (except the plain terrain edge-ID hook of an
//     ore rock's grass rim, which a batch reproduces), morph/skinned/instanced meshes, partial
//     draw ranges, and material arrays with more than one distinct material
//     (an array that repeats ONE material over groups that cover the whole
//     geometry, like the natural rocks' ridge-isolated top/side slots, draws
//     the same as that material alone);
//   - meshes with children, except a part whose children are all engravings
//     (js/furniture-pattern-surfaces.js): only the part itself is hidden, by
//     clearing its layers, and the engravings keep drawing;
//   - ShaderMaterials and onBeforeCompile shaders, unless the material is
//     marked userData.hobunjiWorldBakeSafe (its vertex stage reads nothing
//     per-object from modelMatrix beyond the vertex position, so baking the
//     vertices into world space draws the same pixels), or its compile hook
//     declares itself bake-safe (onBeforeCompile.__hobunjiWorldBakeSafe; the
//     held-object x-ray elevation shader does when what it wraps is).
// Cells are chosen by each mesh's world-space geometry centre, not its origin:
// ore rocks (faceted-rocks.js) are built with world-space vertices under an
// identity transform, so their origins all sit at 0,0.
// A batch is rebuilt only when its member set, a member's world matrix or its
// geometry/attribute versions change. Dirty groups repair independently between timed discoveries. ZonePropRenderBatches.setEnabled(false)
// is the A/B switch; snapshot() reports counts and per-reason rejections.
(() => {
  'use strict';
  if (window.ZonePropRenderBatches) return;

  const CELL_TILES = 8;
  const STILL_MS = 1000; // A prop must hold still this long before it joins a batch.
  const ATTRIBUTE_NAMES = ['position', 'normal', 'uv', 'color'];
  // Owner tags: the nearest ancestor carrying one of these userData keys decides whether a mesh is a batchable prop, and its kind.
  const OWNER_TAGS = [
    ['projectileCoverKind', 'tent'], // bandit-camps.js / porakaneki-camps-runtime.js tents.
    ['berryKey', 'berry'], // wild-berries.js bushes.
    ['reagentKey', 'reagent'], // reagent-plants.js herbs.
    ['rootTotemWorldVisual', 'rootTotem'], // zone-den-totem-features.js world totems.
    ['authoredFurnitureKey', 'furniture'], // Authored camp/locale furniture placed in a zone.
    ['tzatzulNest', 'tzatzulNest'],
    ['facetedOreRock', 'oreRock'], // faceted-rocks.js ore rock groups (wilderness loose ore): stones and grass rims.
    ['komaRoadsideHedge', 'hedge'], // foliage-generator.js decorative Koma hedgerows: never felled, faded or animated, and not in the tree instancer's cullables.
  ];
  const OWNER_NAME_PREFIXES = [
    ['puzzle-cave-cliff-door-puzzle', 'cliffDoorPuzzle'],
    ['RuinedFortBanners', 'fortBanner'], // ruined-fort-banners.js rods and brackets; the swinging cloth keeps its own hook and draw.
  ];
  const RESCAN_MS = 1000; // Owner roots are found by a full scene walk at most this often; each frame walks only their subtrees.
  const STABLE_COLLECT_MS = 300; // Full owner/group discovery is spaced out only while existing batch members remain valid.
  // Discovery is a fixed cost, so a purely time-based cadence lands on most frames exactly when the game is slowest
  // (device probe, 30 Nov: 40 full collects in 77 frames at ~5 fps). Between STABLE_COLLECT_MS and STABLE_COLLECT_MAX_MS
  // it also waits for STABLE_COLLECT_MIN_FRAMES rendered frames; past the max it always runs. Above ~27 fps the frame
  // minimum is met within 300 ms, so ordinary play is unchanged. Undiscovered props simply draw as their own meshes.
  const STABLE_COLLECT_MIN_FRAMES = 8;
  const STABLE_COLLECT_MAX_MS = 1000;
  // Ancestor flags copied onto a batch so the held-object/x-ray classifiers treat it like its members.
  const CARRIED_FLAG_PATTERN = /^(hobunji|is|surface|ground|background|noOutline|skipOcclusionFade|terrain|cameraObstacle)/;

  let enabled = true;
  let stagedEnabled = true; // C.1 spreads independent groups across render invocations; the legacy path is an A/B rollback.
  const gpuUploadIdentities=new WeakMap(); // Cached failure records must not retain a discarded renderer or device.
  const GPU_UPLOAD_WAIT_MAX_MS=5000; // Never let an unresolved driver error scope monopolize the single build slot indefinitely.
  let reuseProxyEnabled=true; // Preserve native render objects on compatible published geometry expansions.
  let gpuUploadEnabled = true; // C.3 pre-upload large completed proxies one native attribute at a time.
  let slicedEnabled = true; // C.2 is independently reversible to C.1 group-at-a-time construction.
  const MERGE_SLICE_MS = 2, MERGE_SLICE_OPS = 8192, MERGE_BLOCK = 256; // Cooperative deadline plus deterministic work cap for each render invocation.
  const MERGE_MAX_BYTES = 32 * 1024 * 1024; // At most one incomplete batch; leave exceptional oversized groups as originals.
  const preparedBounds = new WeakMap(); // Exact full-geometry bounds certificates for the downstream distance culler.
  let activeMerge = null; // One partial CPU-only merge across all scenes, released on scene switch or toggle.
  let activeDiscovery = null; // One partial owner/group discovery across all scenes; native originals stay visible until validated publication.
  const DISCOVERY_SLICE_MS = 1.5, DISCOVERY_BLOCK = 128, DISCOVERY_MAX_BLOCKS = 16; // Limit both elapsed time and traversal nodes per render invocation.
  let stagingEpoch = 0; // Invalidates dormant scene queues on either toggle without retaining the scenes.
  const records = new WeakMap(); // scene -> { holder, batches: Map<key, batch> }
  const motion = new WeakMap(); // mesh -> last matrix, geometry/attribute references, versions and stillSince.
  const stats = { frames: 0, sources: 0, batches: 0, rebuilds: 0, moving: 0, drawsSaved: 0, fastReuseFrames: 0, fullCollects: 0, partialRepairFrames: 0, repairedGroups: 0, emptyReuseFrames: 0 };
  Object.assign(stats, { stagedFrames: 0, stagedPending: 0, stagedPendingPeak: 0, stagedBuilds: 0, stagedCancelled: 0, stagedErrors: 0, stagedBuildMsMax: 0, stagedBuildsPerFramePeak: 0 }); // Pixel Probe and hitch recorder read the same snapshot.
  Object.assign(stats, { slicedJobs:0, slicedSteps:0, slicedOps:0, slicedOpsPeak:0, slicedStepMsMax:0, slicedCompleted:0, slicedCancelled:0, slicedOversize:0, slicedOversizeSkips:0, slicedBytes:0, slicedBytesPeak:0,slicedBudgetDeferrals:0 }); // Existing mobile snapshot and hitch recording.
  Object.assign(stats,{gpuUploadJobs:0,gpuUploadSteps:0,gpuUploadBytes:0,gpuUploadStepBytesPeak:0,gpuUploadStepMsMax:0,gpuUploadCompleted:0,gpuUploadCancelled:0,gpuUploadErrors:0,gpuUploadWaitFrames:0,gpuUploadTimeouts:0,gpuUploadRejectedSkips:0,gpuUploadPendingBytes:0,gpuUploadBudgetDeferrals:0}); // Copyable Pixel Probe/hitch snapshot.
  Object.assign(stats,{proxyReuses:0,proxyRetires:0,proxyReleaseErrors:0,proxySceneReleases:0}); // Native render-object lifecycle diagnostics in Pixel Probe.
  Object.assign(stats, { discoverySlices:0, discoveryPeakMs:0, discoveryCancelled:0 }); // On-device hitch diagnosis for incremental owner/group discovery.
  const rejectReasons = {};
  const defaultBeforeRender = window.THREE?.Object3D?.prototype?.onBeforeRender;
  const defaultAfterRender = window.THREE?.Object3D?.prototype?.onAfterRender;
  const defaultBeforeCompile = window.THREE?.Material?.prototype?.onBeforeCompile;
  const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  let currentKind = '';
  function reject(reason) { const key = currentKind ? currentKind + ':' + reason : reason; rejectReasons[key] = (rejectReasons[key] || 0) + 1; return false; }
  function noRaycast() {}

  // Memoize nearest ownership for this collection only. Shared parents
  // (furniture and vegetation assemblies) no longer repeat tag/name scans
  // for every member. The next collection observes any reparent or tag edit.
  function ownerOf(mesh, owners) {
    if (!mesh || mesh.isScene) return null;
    if (owners.has(mesh)) return owners.get(mesh);
    const kind = ownerKindOf(mesh); // Nearest tagged ancestor still wins.
    const owner = kind ? { root: mesh, kind } : ownerOf(mesh.parent, owners);
    owners.set(mesh, owner);
    return owner;
  }

  // Combine the attachment and effective-visibility checks in a single
  // ancestor walk. This is called for every settled batch member each frame.
  function visibleInScene(object, scene) {
    for (let o = object; o; o = o.parent) {
      if (o.visible === false) return false;
      if (!o.parent) return o === scene;
    }
    return false;
  }

  // Children that a hidden source would take with it. Engravings do not count: hideSource() keeps them drawn.
  function hasOtherChildren(mesh) {
    const children = mesh.children;
    if (!children?.length) return false;
    for (let i = 0; i < children.length; i++) if (children[i].userData?.furniturePattern?.mode !== 'engraving') return true;
    return false;
  }
  const clearedLayers = new Map(); // Engraved source -> its own layer mask, only while the world renders.
  function hideSource(mesh) {
    if (!mesh.children?.length) { mesh.visible = false; return; }
    if (!clearedLayers.has(mesh)) clearedLayers.set(mesh, mesh.layers.mask);
    mesh.layers.mask = 0;
  }
  function showSource(mesh) {
    const mask = clearedLayers.size ? clearedLayers.get(mesh) : undefined;
    if (mask === undefined) { mesh.visible = true; return; }
    mesh.layers.mask = mask;
    clearedLayers.delete(mesh);
  }

  // The one material a mesh draws with: itself, or the single material an array repeats over groups that tile the whole
  // geometry (each group would be one more draw of the same program and state). Anything else: null.
  function drawnMaterial(mesh) {
    const material = mesh.material;
    if (!Array.isArray(material)) return material || null;
    const first = material[0];
    if (!first) return null;
    for (let i = 1; i < material.length; i++) if (material[i] !== first) return null;
    const geometry = mesh.geometry, groups = geometry?.groups;
    if (!groups?.length) return null; // three draws nothing for an array material without groups.
    const fullCount = geometry.index ? geometry.index.count : geometry.attributes?.position?.count;
    let end = 0;
    for (const group of groups) { // Contiguous, in order, every slot real: the merged draw covers exactly these triangles.
      if (group.start !== end || !(group.count > 0) || material[group.materialIndex] !== first) return null;
      end += group.count;
    }
    return end === fullCount ? first : null;
  }

  // WebGPURenderer's TSL twins of ShaderMaterials (js/node-material-ports.js) are whole custom programs too.
  function isNodeProgram(material) {
    return !!material.isNodeMaterial && !!(material.positionNode || material.vertexNode || material.fragmentNode);
  }

  function isCustomShader(material) {
    return material.isShaderMaterial || material.isRawShaderMaterial || isNodeProgram(material) || (!!defaultBeforeCompile && material.onBeforeCompile !== defaultBeforeCompile);
  }

  function bakeSafe(material) {
    if (material.userData?.hobunjiWorldBakeSafe === true) return true;
    if (material.isShaderMaterial || material.isRawShaderMaterial || isNodeProgram(material)) return false; // A whole custom program: only its owner can vouch for it.
    return material.onBeforeCompile?.__hobunjiWorldBakeSafe === true;
  }

  // Immutable shared authored images are tested once at native resolution.
  // Run small readback slices off the render path; unknown/tainted alpha
  // always leaves the original transparent material in place.
  const furnitureAlphaProof = new WeakMap(); // Image -> pending/opaque/transparent.
  const furnitureProofQueue = []; // Serial, bounded alpha-proof jobs.
  let furnitureProofScheduled = false;
  function queueFurnitureProof() {
    if (furnitureProofScheduled || !furnitureProofQueue.length) return;
    furnitureProofScheduled = true;
    setTimeout(runFurnitureProof, 16);
  }
  function runFurnitureProof() {
    furnitureProofScheduled = false;
    const job = furnitureProofQueue[0];
    if (!job) return;
    let done = false;
    try {
      const rows = Math.min(32, job.height - job.y);
      if (!job.canvas) {
        job.canvas = document.createElement('canvas');
        job.canvas.width = job.width;
        job.canvas.height = 32;
        job.ctx = job.canvas.getContext('2d', { willReadFrequently: true });
      }
      job.ctx.clearRect(0, 0, job.width, rows);
      job.ctx.drawImage(job.image, 0, job.y, job.width, rows, 0, 0, job.width, rows);
      const rgba = job.ctx.getImageData(0, 0, job.width, rows).data;
      for (let i = 3; i < rgba.length; i += 4) {
        if (rgba[i] !== 255) { done = true; break; }
      }
      if (done) furnitureAlphaProof.set(job.image, 'transparent');
      else {
        job.y += rows;
        if (job.y >= job.height) { furnitureAlphaProof.set(job.image, 'opaque'); done = true; }
      }
    } catch (_) { furnitureAlphaProof.set(job.image, 'transparent'); done = true; }
    if (done) {
      if (job.canvas) job.canvas.width = job.canvas.height = 0;
      furnitureProofQueue.shift();
    }
    queueFurnitureProof();
  }
  function furnitureTextureOpaque(texture) {
    if (!texture) return true;
    if (texture.userData?.furnitureShared !== true) return false;
    const image = texture.image;
    const width = Number(image?.naturalWidth || image?.width);
    const height = Number(image?.naturalHeight || image?.height);
    if (!image || !(width > 0 && height > 0) || image.complete === false) return false;
    const proof = furnitureAlphaProof.get(image);
    if (proof) return proof === 'opaque';
    if (typeof document === 'undefined' || furnitureProofQueue.length >= 24) return false;
    furnitureAlphaProof.set(image, 'pending');
    furnitureProofQueue.push({ image, width, height, y: 0 });
    queueFurnitureProof();
    return false;
  }

  // No source material sharing: puzzle emissions, liquids, and interactive
  // furniture retain independent materials. Only compatible leaf parts get
  // a render-only clone; live edits invalidate the material key immediately.
  const FURNITURE_STATE_FIELDS = ['type', 'emissiveIntensity', 'side', 'shadowSide',
    'depthFunc', 'alphaTest', 'fog', 'toneMapped', 'dithering', 'flatShading',
    'transparent', 'reflectivity', 'refractionRatio', 'combine']; // Used by full key and allocation-free fast matching.
  // A mesh whose look is fully described by FURNITURE_STATE_FIELDS, its colours and its map.
  function plainSurface(mesh, material) {
    const T = window.THREE;
    return !(hasOtherChildren(mesh)
      || mesh.customDepthMaterial || mesh.customDistanceMaterial
      || mesh.onAfterRender !== defaultAfterRender
      || (T.Material?.prototype?.customProgramCacheKey && material?.customProgramCacheKey !== T.Material.prototype.customProgramCacheKey)
      || !material || !(material.isMeshBasicMaterial || material.isMeshLambertMaterial)
      || isCustomShader(material) || material.visible === false
      || material.opacity !== 1 || !material.depthWrite || !material.depthTest || !material.colorWrite
      || material.blending !== T.NormalBlending || material.wireframe || material.vertexColors
      || material.premultipliedAlpha || material.stencilWrite || material.clippingPlanes?.length
      || material.alphaToCoverage || material.polygonOffset || material.alphaMap
      || material.lightMap || material.aoMap || material.envMap || material.emissiveMap
      || material.specularMap) && !!material.color;
  }
  function furnitureMaterialEligible(mesh, material = drawnMaterial(mesh)) {
    const part = mesh.userData?.authoredPart;
    return !!part && !!mesh.parent?.userData?.authoredFurnitureKey
      && part.kind !== 'liquidSurface' && part.kind !== 'banner' && part.kind !== 'transparentBillboardSurface'
      && plainSurface(mesh, material) && (!material.map || material.map.userData?.furnitureShared === true)
      && (!material.transparent || furnitureTextureOpaque(material.map));
  }

  // The terrain edge-ID colour a mesh stamps in the seam pass, when that is all its draw hook does
  // (WorldRenderPipeline.stampSeamIdColor with nothing chained); otherwise null.
  function seamColorOf(mesh) {
    const hook = mesh.onBeforeRender;
    return hook?.__hobunjiSeamIdHook === true && !hook.__hobunjiSeamChained && mesh.userData?.hobunjiTerrainEdgeIdColor || null;
  }
  // An ore rock's grass rim: its jigsaw bake gives every rim its own material clone, all of them
  // identical and sharing one leased chunk texture (terrain-render-chunks.js). Compare state, not identity.
  function rimEligible(mesh, material = drawnMaterial(mesh)) {
    return material?.userData?.terrainJigsawMaterial === true && !material.transparent
      && !!seamColorOf(mesh) && !!window.WorldRenderPipeline?.stampSeamIdColor && plainSurface(mesh, material);
  }
  function rimMaterialKey(mesh, material = drawnMaterial(mesh)) {
    if (!rimEligible(mesh, material)) return null;
    const seam = seamColorOf(mesh);
    return ['rim', seam.r, seam.g, seam.b, surfaceStateKey(material)].join('|');
  }
  // Key of the render-only material clone a batch of this mesh would own; null when it must share the source's material.
  function ownedMaterialKey(mesh, kind) {
    return kind === 'furniture' ? furnitureMaterialKey(mesh) : kind === 'oreRock' ? rimMaterialKey(mesh) : null;
  }
  function furnitureMaterialKey(mesh, material = drawnMaterial(mesh)) {
    return furnitureMaterialEligible(mesh, material) ? 'furniture|' + surfaceStateKey(material) : null;
  }
  function surfaceStateKey(material) {
    const color = material.color, emissive = material.emissive;
    return [material.map?.id ?? '-', material.map?.version ?? '-',
      color.r, color.g, color.b, emissive?.r, emissive?.g, emissive?.b,
      ...FURNITURE_STATE_FIELDS.map(field => material[field])].join('|');
  }
  function carriedLeafFlag(key, value) {
    return CARRIED_FLAG_PATTERN.test(key) && (value === true || typeof value === 'string' || typeof value === 'number');
  }
  function captureFurnitureState(mesh, material, kind) {
    const flags = Object.create(null); // Leaf flags affecting replay classifications.
    for (const key in mesh.userData) if (carriedLeafFlag(key, mesh.userData[key])) flags[key] = mesh.userData[key];
    return { rim: kind === 'oreRock', parent: mesh.parent, map: material.map, mapVersion: material.map?.version,
      color: [material.color.r, material.color.g, material.color.b],
      emissive: [material.emissive?.r, material.emissive?.g, material.emissive?.b],
      values: FURNITURE_STATE_FIELDS.map(field => material[field]), flags,
      flagCount: Object.keys(flags).length };
  }
  function furnitureStateMatches(mesh, state) {
    const material = drawnMaterial(mesh);
    if (!(state.rim ? rimEligible(mesh, material) : mesh.parent === state.parent && furnitureMaterialEligible(mesh, material))
      || material.map !== state.map || material.map?.version !== state.mapVersion
      || material.color.r !== state.color[0] || material.color.g !== state.color[1] || material.color.b !== state.color[2]
      || material.emissive?.r !== state.emissive[0] || material.emissive?.g !== state.emissive[1] || material.emissive?.b !== state.emissive[2]) return false;
    for (let i = 0; i < FURNITURE_STATE_FIELDS.length; i++) if (material[FURNITURE_STATE_FIELDS[i]] !== state.values[i]) return false;
    let count = 0;
    for (const key in mesh.userData) {
      const value = mesh.userData[key];
      if (!carriedLeafFlag(key, value)) continue;
      if (state.flags[key] !== value) return false;
      count++;
    }
    return count === state.flagCount;
  }

  function materialEligible(material) {
    if (!material) return reject('multiMaterial');
    if (material.transparent) return reject('transparent');
    if (isCustomShader(material) && !bakeSafe(material)) return reject('customShader');
    return true;
  }

  // A built-in material's shader reads only the standard attributes, so any other attribute (e.g. a rock's rockSourceFace
  // bookkeeping) is simply not carried into the batch. A custom (bake-safe) shader might read it, so it must not have one.
  function geometryEligible(geometry, builtInMaterial) {
    const a = geometry?.attributes;
    if (!a?.position) return reject('noPosition');
    for (const name of ATTRIBUTE_NAMES) if (a[name]?.isInterleavedBufferAttribute) return reject('interleaved');
    if (!builtInMaterial) for (const name of Object.keys(a)) if (!ATTRIBUTE_NAMES.includes(name)) return reject('attribute:' + name);
    if (a.position.itemSize !== 3 || (a.normal && a.normal.itemSize !== 3) || (a.uv && a.uv.itemSize !== 2) || (a.color && a.color.itemSize !== 3 && a.color.itemSize !== 4)) return reject('itemSize');
    if (Object.keys(geometry.morphAttributes || {}).length) return reject('morph');
    const fullCount = geometry.index ? geometry.index.count : a.position.count;
    if (geometry.drawRange && (geometry.drawRange.start !== 0 || (Number.isFinite(geometry.drawRange.count) && geometry.drawRange.count !== fullCount))) return reject('drawRange');
    return true;
  }

  function eligible(mesh) {
    if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh) return false;
    if (mesh.userData?.hobunjiZonePropBatch) return false;
    if (hasOtherChildren(mesh)) return reject('children'); // Hiding a source must not hide its independently drawn descendants.
    const material = drawnMaterial(mesh);
    if (mesh.onBeforeRender !== defaultBeforeRender && !(currentKind === 'oreRock' && rimEligible(mesh, material))) return reject('hook');
    if (!(currentKind === 'furniture' && furnitureMaterialKey(mesh, material)) && !materialEligible(material)) return false;
    return geometryEligible(mesh.geometry, !isCustomShader(material));
  }

  // Compare live references/versions and matrices directly. The old path
  // wrote 27 scratch slots and resolved five WeakMap attribute IDs on every
  // settled member, only to discover that none of those values changed.
  function sameMotion(entry, mesh) {
    const g = mesh.geometry, a = g?.attributes;
    if (!a?.position || entry.geometry !== g || entry.position !== a.position || entry.normal !== a.normal
      || entry.uv !== a.uv || entry.color !== a.color || entry.index !== g.index
      || entry.positionVersion !== a.position.version || entry.normalVersion !== a.normal?.version
      || entry.uvVersion !== a.uv?.version || entry.colorVersion !== a.color?.version
      || entry.indexVersion !== g.index?.version) return false;
    const buffers=entry.buffers; // Reuse the captured layout/storage slots in both settled and partial merges.
    for(let i=0;i<5;i++){
      const attr=i===0?a.position:i===1?a.normal:i===2?a.uv:i===3?a.color:g.index;
      const cert=buffers[i];
      if (attr && (!cert || attr.array!==cert.array || attr.count!==cert.count || attr.itemSize!==cert.itemSize || attr.normalized!==cert.normalized)) return false;
    }
    const e = mesh.matrixWorld.elements, previous = entry.matrix;
    for (let i = 0; i < 16; i++) if (previous[i] !== e[i]) return false;
    return true;
  }

  function captureMotion(entry, mesh, t) {
    const g = mesh.geometry, a = g.attributes;
    entry.geometry = g;
    entry.position = a.position; entry.positionVersion = a.position.version;
    entry.normal = a.normal; entry.normalVersion = a.normal?.version;
    entry.uv = a.uv; entry.uvVersion = a.uv?.version;
    entry.color = a.color; entry.colorVersion = a.color?.version;
    entry.index = g.index; entry.indexVersion = g.index?.version;
    entry.buffers=[a.position,a.normal,a.uv,a.color,g.index].map(attr=>attr ? {array:attr.array,count:attr.count,itemSize:attr.itemSize,normalized:attr.normalized} : null); // Allocated only on an actual motion/layout change.
    entry.matrix.set(mesh.matrixWorld.elements);
    entry.stillSince = t;
  }

  function isStill(mesh, t) {
    let entry = motion.get(mesh);
    if (!entry) {
      entry = { matrix: new Float64Array(16), stillSince: t }; // Used only by this source's motion/geometry invalidation.
      motion.set(mesh, entry);
      captureMotion(entry, mesh, t);
      return false;
    }
    if (!sameMotion(entry, mesh)) captureMotion(entry, mesh, t);
    return t - entry.stillSince >= STILL_MS;
  }

  function vertexLayoutKey(geometry) {
    const a = geometry.attributes;
    return (a.normal ? 'n' : '') + (a.uv ? 'u' : '') + (a.color ? 'c' + a.color.itemSize : '');
  }

  function groupKey(mesh, owner) {
    const e = mesh.matrixWorld.elements, geometry = mesh.geometry;
    if (!geometry.boundingSphere) geometry.computeBoundingSphere(); // Three computes it for frustum culling anyway.
    const c = geometry.boundingSphere.center;
    const wx = e[0] * c.x + e[4] * c.y + e[8] * c.z + e[12], wz = e[2] * c.x + e[6] * c.y + e[10] * c.z + e[14];
    const furnitureKey = ownedMaterialKey(mesh, owner.kind);
    // Parts of one placement only merge with each other: its own cell, so a cell border through it cannot split them.
    const place = furnitureKey && owner.kind === 'furniture' ? owner.root.matrixWorld.elements : null;
    const cx = Math.floor((place ? place[12] : wx) / CELL_TILES), cz = Math.floor((place ? place[14] : wz) / CELL_TILES);
    // Limit equivalent furniture materials to direct siblings of the same placement; rock rims merge across rocks.
    // All flags copied by the replay classifier must also agree.
    const materialKey = furnitureKey ? (owner.kind === 'furniture' ? owner.root.id : '') + '|' + furnitureKey + '|' +
      Object.keys(mesh.userData || {}).filter(k => carriedLeafFlag(k, mesh.userData[k])).sort()
        .map(k => k + ':' + String(mesh.userData[k])).join(',') : drawnMaterial(mesh).id;
    return cx + ',' + cz + '|' + owner.kind + '|' + materialKey + '|' + (mesh.layers.mask >>> 0) + '|' + (mesh.castShadow ? 1 : 0) + (mesh.receiveShadow ? 1 : 0)
      + '|' + mesh.renderOrder + '|' + vertexLayoutKey(mesh.geometry);
  }

  function isCurrent(batch, members) {
    if (!batch.mesh?.parent || !batch.mesh.visible || batch.members.length !== members.length) return false; // An externally detached/hidden proxy cannot replace its sources.
    for (let i = 0; i < members.length; i++) {
      const mesh = members[i];
      if (batch.members[i] !== mesh) return false;
      const entry = motion.get(mesh);
      if (!entry || entry.stillSince > batch.builtAt) return false;
    }
    return true;
  }

  function captureMergeCertificate(mesh,t) {
    const entry={matrix:new Float64Array(16)}; // Immutable job-only snapshot, never mutated by ordinary stillness tracking.
    captureMotion(entry,mesh,t);
    return entry;
  }

  function mergeSize(members) {
    const layout=members[0].geometry.attributes;
    let vertices=0,indices=0;
    for(const mesh of members){const g=mesh.geometry;vertices+=g.attributes.position.count;indices+=g.index?g.index.count:g.attributes.position.count;}
    return {vertices,indices,bytes:vertices*(3+(layout.normal?3:0)+(layout.uv?2:0)+(layout.color?.itemSize||0))*4+indices*(vertices>65535?4:2)};
  }

  // Both synchronous rollback and sliced jobs share exactly one merge implementation.
  // Yield at bounded vertex/triangle blocks, including the bounding-sphere pass.
  function* mergeWorldGeometrySteps(THREE, members, certificates, maxBytes = Infinity) {
    const layout = members[0].geometry.attributes;
    const hasNormal = !!layout.normal, hasUv = !!layout.uv, colorSize = layout.color ? layout.color.itemSize : 0;
    const {vertices:vertexCount,indices:indexCount,bytes}=mergeSize(members); // Actual CPU buffer footprint.
    if (bytes > maxBytes) return {oversize:true};
    const position = new Float32Array(vertexCount * 3);
    const normal = hasNormal ? new Float32Array(vertexCount * 3) : null;
    const uv = hasUv ? new Float32Array(vertexCount * 2) : null;
    const color = colorSize ? new Float32Array(vertexCount * colorSize) : null;
    const index = vertexCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    if (certificates) { stats.slicedBytes = bytes; stats.slicedBytesPeak = Math.max(stats.slicedBytesPeak, bytes); }
    const normalMatrix = new THREE.Matrix3();
    const box = new THREE.Box3(); // Accumulate bounds from the actual rounded float32 output, not source precision.
    let v = 0, ix = 0;
    for (let memberIndex = 0; memberIndex < members.length; memberIndex++) {
      const mesh = members[memberIndex];
      const valid = () => !certificates || sameMotion(certificates[memberIndex], mesh); // Check immediately before reading each resumed block.
      if (!valid()) return {cancelled:true};
      const g = mesh.geometry, a = g.attributes, e = mesh.matrixWorld.elements;
      const p = a.position;
      normalMatrix.getNormalMatrix(mesh.matrixWorld);
      const n3 = normalMatrix.elements;
      for (let from = 0; from < p.count; from += MERGE_BLOCK) {
        if (!valid()) return {cancelled:true};
        const to = Math.min(p.count, from + MERGE_BLOCK);
        for (let i = from; i < to; i++) {
          const x = p.getX(i), y = p.getY(i), z = p.getZ(i), o = (v + i) * 3;
          position[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
          position[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
          position[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
          box.min.x = Math.min(box.min.x, position[o]); box.max.x = Math.max(box.max.x, position[o]);
          box.min.y = Math.min(box.min.y, position[o+1]); box.max.y = Math.max(box.max.y, position[o+1]);
          box.min.z = Math.min(box.min.z, position[o+2]); box.max.z = Math.max(box.max.z, position[o+2]);
          if (normal) {
            const nx = a.normal.getX(i), ny = a.normal.getY(i), nz = a.normal.getZ(i);
            const wx = n3[0] * nx + n3[3] * ny + n3[6] * nz, wy = n3[1] * nx + n3[4] * ny + n3[7] * nz, wz = n3[2] * nx + n3[5] * ny + n3[8] * nz;
            const len = Math.hypot(wx, wy, wz) || 1;
            normal[o] = wx / len; normal[o + 1] = wy / len; normal[o + 2] = wz / len;
          }
          if (uv) { uv[(v + i) * 2] = a.uv.getX(i); uv[(v + i) * 2 + 1] = a.uv.getY(i); }
          if (color) for (let k = 0; k < colorSize; k++) color[(v + i) * colorSize + k] = a.color.array[i * colorSize + k];
        }
        yield to - from;
      }
      const det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
      const count = g.index ? g.index.count : p.count;
      const at = g.index ? (i => g.index.getX(i)) : (i => i);
      for (let from = 0; from + 2 < count; from += MERGE_BLOCK * 3) {
        if (!valid()) return {cancelled:true};
        const to = Math.min(count, from + MERGE_BLOCK * 3);
        for (let i = from; i + 2 < to; i += 3) {
          const i0 = at(i), i1 = at(i + 1), i2 = at(i + 2);
          index[ix++] = i0 + v;
          if (det < 0) { index[ix++] = i2 + v; index[ix++] = i1 + v; } else { index[ix++] = i1 + v; index[ix++] = i2 + v; }
        }
        yield Math.floor((to - from) / 3);
      }
      v += p.count;
    }
    const center = box.getCenter(new THREE.Vector3()); // Three's computeBoundingSphere uses the bounding-box center.
    let maxRadiusSq = 0;
    for (let from = 0; from < vertexCount; from += MERGE_BLOCK) {
      const to = Math.min(vertexCount, from + MERGE_BLOCK);
      for (let i = from; i < to; i++) {
        const o = i * 3, dx = position[o] - center.x, dy = position[o+1] - center.y, dz = position[o+2] - center.z;
        maxRadiusSq = Math.max(maxRadiusSq, dx*dx + dy*dy + dz*dz);
      }
      yield to - from;
    }
    const geometry = new THREE.BufferGeometry(); // No Three object, GPU upload or scene attachment until all CPU buffers are complete.
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    if (normal) geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    if (uv) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    if (color) geometry.setAttribute('color', new THREE.BufferAttribute(color, colorSize));
    geometry.setIndex(new THREE.BufferAttribute(index.subarray(0, ix), 1));
    geometry.boundingBox = box;
    geometry.boundingSphere = new THREE.Sphere(center, Math.sqrt(maxRadiusSq));
    const attr = geometry.attributes.position; // Certify only the actual completed position buffer and its exact full box.
    preparedBounds.set(geometry,{attr,array:attr.array,version:attr.version,count:attr.count,itemSize:attr.itemSize,normalized:attr.normalized,box});
    return {geometry};
  }

  function hasPreparedBounds(geometry) {
    const cert = preparedBounds.get(geometry), attr = geometry?.attributes?.position;
    return !!cert && !!attr && cert.attr===attr && cert.array===attr.array && cert.version===attr.version && cert.count===attr.count && cert.itemSize===attr.itemSize && cert.normalized===attr.normalized && cert.box===geometry.boundingBox && !geometry.morphAttributes?.position?.length;
  }

  function mergeWorldGeometry(THREE, members) {
    const steps = mergeWorldGeometrySteps(THREE, members); // Synchronous rollback consumes the identical algorithm.
    let result;
    do { result = steps.next(); } while (!result.done);
    return result.value.geometry;
  }

  function carriedUserData(members, owner) {
    const data = {};
    const copy = source => { for (const key of Object.keys(source || {})) { const value = source[key]; if (CARRIED_FLAG_PATTERN.test(key) && (value === true || typeof value === 'string' || typeof value === 'number')) data[key] = value; } };
    for (let o = owner.root; o && !o.isScene; o = o.parent) copy(o.userData); // Owner and its containers (e.g. backgroundScenery on a group).
    copy(members[0].userData);
    data.hobunjiZonePropBatch = true;
    data.hobunjiZonePropKind = owner.kind;
    data.geometryAutoLODExclude = true; // A merged copy must never be simplified independently of the original props.
    data.hobunjiRenderProxy = true; // A render-only copy of final member vertices: add-time surface passes must not re-unwrap it (natural-surface-stretch-runtime.js, natural-surface-runtime-fixes.js).
    return data;
  }

  function markBatchMembershipChanged(scene) {
    const data = scene.userData; // Consumed by WildernessDistanceCull before this frame's world render.
    data.hobunjiZonePropBatchRevision = (data.hobunjiZonePropBatchRevision || 0) + 1;
  }

  function buildBatch(THREE, record, batch, members, owner, t, preparedGeometry = null) {
    const first = members[0];
    const furnitureKey = ownedMaterialKey(first, owner.kind);
    const seamColor = seamColorOf(first);
    const geometry = preparedGeometry || mergeWorldGeometry(THREE, members);
    if (!batch.mesh) {
      let material; // Own the clone only until construction succeeds.
      try {
        material = furnitureKey ? drawnMaterial(first).clone() : drawnMaterial(first);
        if (furnitureKey) material.transparent = false; // Original source never changes.
        batch.furnitureKey = furnitureKey;
        batch.furnitureState = furnitureKey ? captureFurnitureState(first, drawnMaterial(first), owner.kind) : null;
        batch.mesh = new THREE.Mesh(geometry, material);
        batch.mesh.name = 'zone_prop_render_batch';
        batch.mesh.matrixAutoUpdate = false; // World-space geometry under an identity holder.
        batch.seamColor = seamColor;
        if (seamColor) window.WorldRenderPipeline.stampSeamIdColor(batch.mesh, seamColor); // Same hook as the sources; layers are copied below.
        batch.mesh.raycast = noRaycast; // The props themselves keep answering raycasts.
      } catch (error) {
        if (!preparedGeometry) geometry.dispose(); // Prepared geometry stays owned by the publication caller until attachment.
        if (furnitureKey) material?.dispose();
        throw error;
      }
    } else {
      batch.mesh.geometry.dispose();
      batch.mesh.geometry = geometry;
    }
    const mesh = batch.mesh;
    if (!batch.furnitureKey) mesh.material = drawnMaterial(first);
    mesh.layers.mask = first.layers.mask;
    mesh.castShadow = first.castShadow;
    mesh.receiveShadow = first.receiveShadow;
    mesh.renderOrder = first.renderOrder;
    mesh.userData = carriedUserData(members, owner); // All render state and the proxy marker are final before add-time classifiers run.
    batch.members = members.slice();
    batch.builtAt = t;
    mesh.visible = true;
    if (mesh.parent !== record.holder) record.holder.add(mesh);
    if (mesh.parent !== record.holder || !mesh.visible) throw new Error('Prop proxy attachment did not survive publication');
    markBatchMembershipChanged(record.holder.parent); // New/rebuilt mesh must enter distance culling immediately.
    stats.rebuilds++;
  }

  function recordFor(scene) {
    let record = records.get(scene);
    if (!record) {
      const holder = new window.THREE.Group();
      holder.name = 'zone_prop_render_batches';
      holder.visible = false; // Shown only inside renderWorldPasses.
      holder.matrixAutoUpdate = false;
      holder.userData.hobunjiZonePropBatchHolder = true;
      record = { holder, batches: new Map(), roots: null, scannedAt: 0, collectedAt: -Infinity, pending: new Map(), oversize: new Set(), gpuUploadFailed:new Map(), stagingEpoch }; // Pending groups own no geometry or GPU resources.
      records.set(scene, record);
    }
    if (record.holder.parent !== scene) scene.add(record.holder);
    return record;
  }

  function ownerKindOf(object) {
    const data = object.userData;
    if (data) for (const [tag, kind] of OWNER_TAGS) if (data[tag] !== undefined && data[tag] !== null && data[tag] !== false) return kind;
    const name = object.name;
    if (name) for (const [prefix, kind] of OWNER_NAME_PREFIXES) if (name.startsWith(prefix)) return kind;
    return null;
  }

  // Outermost owner roots in the scene (an owner nested inside another owner is walked as part of it).
  function* scanOwnerRootsSteps(scene, paced) {
    let work = 0; // Number of scene nodes examined between yields.
    const roots = [];
    const stack = scene.children.slice();
    while (stack.length) {
      const object = stack.pop();
      if (paced && ++work % DISCOVERY_BLOCK === 0) yield;
      if (object.userData?.hobunjiZonePropBatchHolder || object.isMesh && !object.children.length && !ownerKindOf(object)) continue;
      if (ownerKindOf(object)) { roots.push(object); continue; }
      const children = object.children;
      for (let i = 0; i < children.length; i++) stack.push(children[i]);
    }
    return roots;
  }

  function* collectSteps(scene, record, t, groups, paced) {
    let work = 0; // Owner descendants and root admission are sliced too, not just initial scene traversal.
    if (!record.roots || t - record.scannedAt >= RESCAN_MS) {
      record.roots = yield* scanOwnerRootsSteps(scene, paced);
      record.scannedAt = t;
    }
    let sources = 0;
    const owners = new Map(); // Shared nearest-owner lookups during this collection.
    const stack = [];
    const cachedRoots = new Set(record.roots); // Cached owner roots may become nested before the next timed root rescan.
    for (const root of record.roots) {
      if (paced && ++work % DISCOVERY_BLOCK === 0) yield;
      if (!visibleInScene(root, scene)) continue;
      let covered = false;
      for (let parent = root.parent; parent && parent !== scene; parent = parent.parent) {
        if (cachedRoots.has(parent)) { covered = true; break; }
      }
      if (!covered) stack.push(root);
    }
    const seen = paced ? new Set() : null; // A reparented mesh may appear in two snapshots; never duplicate it.
    while (stack.length) {
      const object = stack.pop();
      if (paced && ++work % DISCOVERY_BLOCK === 0) yield;
      if (seen) { if (seen.has(object)) continue; seen.add(object); }
      if (object.visible === false) continue; // A hidden subtree draws nothing.
      if (object.isMesh) {
        const owner = ownerOf(object, owners);
        if (owner) currentKind = owner.kind;
        if (owner && eligible(object)) {
          if (!isStill(object, t)) { stats.moving++; }
          else {
            const key = groupKey(object, owner);
            let group = groups.get(key);
            if (!group) { group = { owner, members: [] }; groups.set(key, group); }
            group.members.push(object);
            sources++;
          }
        }
      }
      const children = object.children;
      for (let i = 0; i < children.length; i++) stack.push(children[i]);
    }
    return sources;
  }

  function collect(scene, record, t, groups) {
    return collectSteps(scene, record, t, groups, false).next().value; // Legacy A/B path remains synchronous.
  }

  // A material or geometry can become unbatchable without changing its
  // matrix or buffer version (for example a drawRange edit or shader hook).
  // Recheck those small render contracts on the fast path, without constructing
  // owner groups or allocating attribute-name arrays per frame.
  function settledMemberEligible(mesh, material) {
    const geometry = mesh.geometry;
    if (!material || material.transparent || !geometry?.attributes?.position) return false;
    const custom = isCustomShader(material);
    if (custom && !bakeSafe(material)) return false;
    const fullCount = geometry.index ? geometry.index.count : geometry.attributes.position.count;
    const drawRange = geometry.drawRange;
    if (drawRange && (drawRange.start !== 0 || (Number.isFinite(drawRange.count) && drawRange.count !== fullCount))) return false;
    for (const name in geometry.morphAttributes) return false; // Any added morph channel makes the old bake invalid.
    if (custom) for (const name in geometry.attributes) if (!ATTRIBUTE_NAMES.includes(name)) return false;
    return true;
  }

  function settledMemberMatches(member, batch, scene, t) {
    const drawn = batch.mesh; // Fast comparison against the existing proxy's state.
    return visibleInScene(member, scene)
      && member.isMesh && !member.isInstancedMesh && !member.isSkinnedMesh && !hasOtherChildren(member)
      && (batch.seamColor ? seamColorOf(member)?.equals(batch.seamColor) === true : member.onBeforeRender === defaultBeforeRender)
      && (batch.furnitureState ? furnitureStateMatches(member, batch.furnitureState)
        : (Array.isArray(member.material) ? drawnMaterial(member) : member.material) === drawn.material)
      && member.layers.mask === drawn.layers.mask
      && member.castShadow === drawn.castShadow && member.receiveShadow === drawn.receiveShadow
      && member.renderOrder === drawn.renderOrder && settledMemberEligible(member, drawn.material)
      && isStill(member, t);
  }

  // A dirty cell/material group can be repaired from its own original members.
  // New members and migrations into other groups wait for normal discovery,
  // drawing as originals until then. Unrelated groups never need recollection.
  function repairSettledBatch(scene, record, key, batch, t, defer = false) {
    const owners = new Map(); // Nearest-owner cache scoped to this dirty group.
    const members = []; // Only still-eligible members with the original group key.
    let owner = null;
    for (const member of batch.members) {
      if (!visibleInScene(member, scene)) continue;
      const candidateOwner = ownerOf(member, owners);
      if (!candidateOwner) continue;
      currentKind = candidateOwner.kind;
      if (!eligible(member)) continue;
      if (!isStill(member, t)) { stats.moving++; continue; }
      if (groupKey(member, candidateOwner) !== key) continue;
      owner ||= candidateOwner;
      members.push(member);
    }
    retireStagedBatch(scene, record, key, batch);
    stats.repairedGroups++;
    if (defer) {
      if (members.length >= 2) record.pending.set(key, { owner, members });
      else if (record.pending.delete(key)) stats.stagedCancelled++;
      return null; // Invalid proxy is gone; its source meshes draw normally until a fresh batch is published.
    }
    if (members.length < 2) return null;
    const replacement = { mesh: null, members: [], builtAt: 0 }; // Fresh clone for any changed furniture state.
    buildBatch(window.THREE, record, replacement, members, owner, t);
    record.batches.set(key, replacement);
    return replacement;
  }

  // undefined requests a full timed collection; null means no draw swap.
  // Empty collections also observe the discovery cadence, avoiding repeated
  // traversal in scenes that currently have no eligible settled groups.
  function reuseSettledBatches(scene, record, t) {
    const sinceCollect = t - record.collectedAt;
    if (sinceCollect >= STABLE_COLLECT_MAX_MS
      || (sinceCollect >= STABLE_COLLECT_MS && (record.framesSinceCollect || 0) >= STABLE_COLLECT_MIN_FRAMES)) return undefined;
    if (!record.batches.size) { stats.emptyReuseFrames++; return null; }
    const hidden = []; // Validate/repair every group before hiding any originals.
    let repaired = false;
    // Snapshot only the keys requiring repair: replacing a Map entry during
    // iteration would otherwise revisit the replacement in the same frame.
    const dirty = [];
    for (const [key, batch] of record.batches) {
      let valid = batch.mesh?.parent === record.holder && batch.mesh.visible && batch.members.length >= 2;
      if (valid) for (const member of batch.members) {
        if (!settledMemberMatches(member, batch, scene, t)) { valid = false; break; }
      }
      if (!valid) dirty.push([key, batch]);
      else for (const member of batch.members) hidden.push(member);
    }
    for (const [key, batch] of dirty) {
      repaired = true;
      const replacement = repairSettledBatch(scene, record, key, batch, t);
      if (replacement) for (const member of replacement.members) hidden.push(member);
    }
    if (repaired) stats.partialRepairFrames++;
    else stats.fastReuseFrames++;
    if (!hidden.length) return null;
    for (const member of hidden) hideSource(member);
    record.holder.visible = true;
    stats.sources = hidden.length; stats.batches = record.batches.size;
    stats.drawsSaved = hidden.length - record.batches.size;
    return function restoreStableBatches() {
      for (const member of hidden) showSource(member);
      record.holder.visible = false;
    };
  }

  function disposeBatch(batch) {
    const mesh=batch.mesh;
    if(!mesh)return;
    // r187 RenderObject listens to object 'dispose'. Geometry disposal alone
    // only resets vertex state, leaving strong render-object/pipeline references.
    try { mesh.dispatchEvent({type:'dispose'}); }
    catch(error){stats.proxyReleaseErrors++;console.warn('[zone prop batches] proxy render-object release failed',error);}
    try { mesh.geometry.dispose(); }
    catch(error){stats.proxyReleaseErrors++;console.warn('[zone prop batches] proxy geometry release failed',error);}
    if (batch.furnitureKey) {
      try { mesh.material.dispose(); } // Only the proxy owns this clone.
      catch(error){stats.proxyReleaseErrors++;console.warn('[zone prop batches] proxy material release failed',error);}
    }
    stats.proxyRetires++;
  }

  function releaseScene(scene) {
    const record=records.get(scene); // Explicit zone eviction; never leave a partial GPU job or strong render-object owner behind.
    if(!record)return false;
    if(activeMerge?.record===record){cancelActiveMerge(false);stats.stagedPending=0;}
    if(activeDiscovery?.record===record)cancelDiscovery();
    records.delete(scene);
    record.pending.clear();record.oversize.clear();record.gpuUploadFailed.clear();
    for(const [key,batch] of record.batches)retireStagedBatch(scene,record,key,batch);
    record.holder.parent?.remove(record.holder);
    stats.proxySceneReleases++;
    return true;
  }

  function retireStagedBatch(scene, record, key, batch) {
    record.batches.delete(key); // A disposal callback must never leave a detached proxy authoritative.
    try {
      batch.mesh.parent?.remove(batch.mesh); // Also remove an externally reparented render-only proxy.
      disposeBatch(batch);
    } finally {
      markBatchMembershipChanged(scene);
    }
  }

  function cancelActiveMerge(recollect = true) {
    if (!activeMerge) return;
    const job = activeMerge;
    activeMerge = null; // Release references and partial typed arrays even if the scene is cached.
    job.steps?.return();
    if(job.geometry) {
      try { job.geometry.dispose(); } catch(error) { stats.gpuUploadErrors++; console.warn('[zone prop batches] partial upload cleanup failed',error); }
      stats.gpuUploadCancelled++;
    }
    stats.gpuUploadPendingBytes=0;
    stats.slicedBytes = 0;
    stats.slicedCancelled++;
    stats.stagedCancelled++;
    if (recollect) job.record.collectedAt = -Infinity;
  }

  function sameMembers(a,b) {
    return !!a && a.length === b.length && a.every((member,i)=>member===b[i]);
  }

  function cancelDiscovery() {
    if (!activeDiscovery) return;
    const job = activeDiscovery;
    activeDiscovery = null;
    job.steps.return(); // Discard unfinished membership and traversal state; published batches remain authoritative.
    job.record.collectedAt = -Infinity;
    stats.discoveryCancelled++;
  }

  function advanceDiscovery(scene, record, t) {
    if (!activeDiscovery) {
      const groups = new Map(); // Only the active traversal holds its provisional membership.
      activeDiscovery = { record, groups, steps: collectSteps(scene, record, t, groups, true) };
      stats.fullCollects++;
    }
    const job = activeDiscovery;
    const started = now(); // The existing renderer clock is also the merge budget clock.
    let blocks = 0;
    try {
      do {
        if (job.steps.next().done) {
          activeDiscovery = null;
          refreshStagedGroups(scene, record, t, job.groups);
          return true;
        }
      } while (++blocks < DISCOVERY_MAX_BLOCKS && now() - started < DISCOVERY_SLICE_MS);
      return false;
    } catch (error) {
      cancelDiscovery();
      record.collectedAt = -Infinity; // Retry after a failure during completed membership publication, too.
      console.warn('[zone prop batches] discovery failed; retaining originals', error);
      return false;
    } finally {
      stats.discoverySlices++;
      stats.discoveryPeakMs = Math.max(stats.discoveryPeakMs, now() - started);
    }
  }

  function refreshStagedGroups(scene, record, t, groups) {
    record.collectedAt = t;
    record.framesSinceCollect = 0;
    if (activeMerge?.record === record && !sameMembers(groups.get(activeMerge.key)?.members, activeMerge.members)) cancelActiveMerge(false); // Membership changed; never publish an obsolete group.
    for (const [key, batch] of record.batches) {
      const desired = groups.get(key)?.members;
      if (desired && isCurrent(batch, desired)) continue; // No set allocation for unchanged settled groups.
      // A valid old proxy may remain during expansion, but must never retain
      // sources that now belong to another group or no longer draw.
      const desiredSet = desired?.length >= 2 ? new Set(desired) : null;
      if (!desiredSet || batch.members.some(member => !desiredSet.has(member))) retireStagedBatch(scene, record, key, batch);
    }
    for(const key of record.gpuUploadFailed.keys())if((groups.get(key)?.members.length||0)<2)record.gpuUploadFailed.delete(key);
    for (const key of record.oversize) if ((groups.get(key)?.members.length||0)<2) record.oversize.delete(key);
    for (const key of record.pending.keys()) {
      if ((groups.get(key)?.members.length || 0) < 2) { record.pending.delete(key); stats.stagedCancelled++; }
    }
    for (const [key, group] of groups) {
      if (group.members.length < 2) continue;
      if (gpuUploadEnabled && slicedEnabled && rejectedGpuGroup(record,key,group.members)) {record.pending.delete(key);stats.gpuUploadRejectedSkips++;continue;}
      if (slicedEnabled && record.oversize.has(key)) {
        if (mergeSize(group.members).bytes>MERGE_MAX_BYTES) { record.pending.delete(key); stats.slicedOversizeSkips++; continue; }
        record.oversize.delete(key); // Membership/geometry shrank; eligible for a fresh job.
      }
      if (activeMerge?.record === record && activeMerge.key === key) { record.pending.delete(key); continue; }
      const batch = record.batches.get(key);
      if (batch && isCurrent(batch, group.members)) { record.pending.delete(key); continue; }
      record.pending.set(key, group); // Map.set preserves the waiting order when periodic discovery refreshes an existing key.
    }
  }

  function reusePublishedProxy(scene,record,previous,members,owner,t,preparedGeometry) {
    const mesh=previous?.mesh,first=members[0];
    // No furniture clones or material/state transitions: Three's native cache
    // key stays identical for these plain triangle-list meshes with the same layout.
    if(!reuseProxyEnabled || !mesh || previous.furnitureKey || owner.kind==='furniture'
      || isCustomShader(mesh.material) || mesh.material.wireframe // Custom programs and generated wireframe index state retain replacement semantics.
      || mesh.parent!==record.holder || !mesh.visible || mesh.material!==drawnMaterial(first)
      || mesh.layers.mask!==first.layers.mask || mesh.castShadow!==first.castShadow
      || mesh.receiveShadow!==first.receiveShadow || mesh.renderOrder!==first.renderOrder
      || vertexLayoutKey(mesh.geometry)!==vertexLayoutKey(first.geometry))return false;
    const nextMembers=new Set(members); // Linear membership proof, only during a candidate publication.
    if(!previous.members.every(member=>nextMembers.has(member)))return false;
    const oldData=mesh.userData,newData=carriedUserData(members,owner);
    if(Object.keys(oldData).some(key=>oldData[key]!==newData[key])||Object.keys(newData).some(key=>oldData[key]!==newData[key]))return false;
    const membership=members.slice(); // Allocate the new membership before transferring geometry ownership.
    const next=preparedGeometry||mergeWorldGeometry(window.THREE,members);
    const old=mesh.geometry; // Transfer ownership only after every fallible preparation succeeds.
    mesh.geometry=next;
    previous.members=membership;previous.builtAt=t;
    // The native RenderObject's geometry-dispose listener sees its old geometry,
    // clears attribute/vertex state and rebinds to next on the next draw.
    try {old.dispose();}
    catch(error){stats.proxyReleaseErrors++;console.warn('[zone prop batches] replaced geometry release failed',error);}
    markBatchMembershipChanged(scene);
    stats.proxyReuses++;stats.rebuilds++;stats.stagedBuilds++;
    return true;
  }

  function publishStagedGeometry(scene, record, key, members, owner, t, geometry = null) {
    const previous = record.batches.get(key);
    const replacement = { mesh:null, members:[], builtAt:0 }; // Existing valid proxy stays authoritative until attachment succeeds.
    try {
      if(reusePublishedProxy(scene,record,previous,members,owner,t,geometry))return true;
      buildBatch(window.THREE, record, replacement, members, owner, t, geometry);
      if (previous) retireStagedBatch(scene, record, key, previous);
      record.batches.set(key, replacement);
      stats.stagedBuilds++;
      return true;
    } catch (error) {
      if (replacement.mesh) { replacement.mesh.parent?.remove(replacement.mesh); disposeBatch(replacement); markBatchMembershipChanged(scene); }
      else if (geometry && previous?.mesh?.geometry !== geometry) {
        // A failure before construction or reuse transferred ownership must release the unpublished CPU/GPU buffers once.
        try { geometry.dispose(); } catch(disposalError) { stats.proxyReleaseErrors++; console.warn('[zone prop batches] unpublished geometry release failed',disposalError); }
      }
      stats.stagedErrors++;
      console.warn('[zone prop batches] staged group failed; originals or valid old proxy retained', error);
      return false;
    }
  }

  function validateCompletedMerge(job, scene, t) {
    const owners = new Map(); // Final exact revalidation of all source contracts before publication.
    const members = new Set(job.members);
    for (const [key,batch] of job.record.batches) {
      if (key !== job.key && batch.members.some(member=>members.has(member))) return null;
    }
    for (let i=0; i<job.members.length; i++) {
      const member=job.members[i];
      if (!visibleInScene(member,scene) || !sameMotion(job.certificates[i],member)) return null;
      const owner=ownerOf(member,owners);
      if (!owner) return null;
      currentKind=owner.kind;
      if (!eligible(member) || !isStill(member,t) || groupKey(member,owner)!==job.key) return null;
    }
    return ownerOf(job.members[0],owners);
  }

  function gpuUploadIdentity(object) {
    if(!object)return null;
    let token=gpuUploadIdentities.get(object);
    if(!token){token={};gpuUploadIdentities.set(object,token);}
    return token;
  }

  function rejectedGpuGroup(record,key,members) {
    const rejected=record.gpuUploadFailed.get(key); // Only a failed group, on the same live backend, is suppressed.
    if(!rejected)return false;
    const renderer=window.__hobunjiGameRenderer;
    if(rejected.renderer!==gpuUploadIdentity(renderer) || rejected.backend!==gpuUploadIdentity(renderer?.backend) || rejected.device!==gpuUploadIdentity(renderer?.backend?.device) || mergeSize(members).bytes<rejected.bytes){record.gpuUploadFailed.delete(key);return false;}
    return true;
  }

  function rejectGpuGroup(record,job) {
    const renderer=job.renderer||window.__hobunjiGameRenderer;
    record.gpuUploadFailed.set(job.key,{renderer:gpuUploadIdentity(renderer),backend:gpuUploadIdentity(renderer?.backend),device:gpuUploadIdentity(renderer?.backend?.device),bytes:job.upload?.bytes||mergeSize(job.members).bytes});
  }

  function advanceGpuUpload(scene,record,t) {
    const job=activeMerge; // Completed CPU geometry still belongs solely to this unpublished job.
    const started=now();
    try {
      // Device recreation and scene/source edits cannot publish an old GPU job.
      if (job.renderer!==window.__hobunjiGameRenderer || !job.upload.current()) { cancelActiveMerge(false); return; }
      const result=job.upload.step();
      if(result.cancelled){cancelActiveMerge(false);return;}
      if(result.deferred){stats.gpuUploadBudgetDeferrals++;job.uploadProgressAt=t;return;}
      if(result.waiting){
        stats.gpuUploadWaitFrames++;
        if(t-job.uploadProgressAt>=GPU_UPLOAD_WAIT_MAX_MS){stats.gpuUploadTimeouts++;rejectGpuGroup(record,job);cancelActiveMerge(false);}
        return;
      } // No repeated group validation while the GPU error scope is unresolved.
      job.uploadProgressAt=t;
      if(result.bytes>0)stats.gpuUploadSteps++;
      stats.gpuUploadBytes+=result.bytes;
      stats.gpuUploadStepBytesPeak=Math.max(stats.gpuUploadStepBytesPeak,result.bytes);
      if(!result.done)return;
      const owner=validateCompletedMerge(job,scene,t);
      if(!owner || job.renderer!==window.__hobunjiGameRenderer || !job.upload.current()){cancelActiveMerge(false);return;}
      const geometry=job.geometry;
      activeMerge=null;job.geometry=null;stats.gpuUploadPendingBytes=0;stats.slicedBytes=0;
      if(publishStagedGeometry(scene,record,job.key,job.members,owner,t,geometry)){stats.gpuUploadCompleted++;stats.slicedCompleted++;}
    }catch(error){
      stats.gpuUploadErrors++; rejectGpuGroup(record,job); // Do not repeat a failed large allocation in the first draw.
      cancelActiveMerge(false); // Dispose native GPU buffers via Three, originals remain visible.
      console.warn('[zone prop batches] staged GPU upload failed',error);
    }finally{stats.gpuUploadStepMsMax=Math.max(stats.gpuUploadStepMsMax,now()-started);}
  }

  function advanceMergeSlice(scene, record, t) {
    if(window.HobunjiRenderer?.claimRenderPreparation?.('prop')===false){stats.slicedBudgetDeferrals++;return;}
    const job = activeMerge; // Only one job can own temporary buffers.
    const started = now();
    let ops = 0, completedGeometry = null; // Owned here until the final validation transfers it to publication.
    try {
      let result;
      do {
        result = job.steps.next();
        if (!result.done) ops += result.value;
      } while (!result.done && ops <= MERGE_SLICE_OPS - MERGE_BLOCK && now()-started < MERGE_SLICE_MS);
      if (!result.done) return;
      const outcome = result.value;
      activeMerge = null; stats.slicedBytes = 0;
      if (outcome.oversize) { record.oversize.add(job.key); stats.slicedOversize++; stats.stagedCancelled++; return; }
      if (outcome.cancelled) { stats.slicedCancelled++; stats.stagedCancelled++; return; }
      completedGeometry = outcome.geometry;
      const owner = validateCompletedMerge(job, scene, t);
      if (!owner) { stats.slicedCancelled++; stats.stagedCancelled++; return; }
      let upload=null; // Unsupported renderer or small proxy keeps ordinary first-draw behavior.
      if(gpuUploadEnabled) {
        try { upload=window.HobunjiRenderer?.createPropUpload?.(window.__hobunjiGameRenderer,completedGeometry); }
        catch(error){rejectGpuGroup(record,job);stats.gpuUploadErrors++;console.warn('[zone prop batches] GPU preparation registration failed',error);stats.slicedCancelled++;stats.stagedCancelled++;return;}
      }
      if(upload) {
        job.geometry=completedGeometry;job.upload=upload;job.renderer=window.__hobunjiGameRenderer;job.uploadProgressAt=t;job.steps=null;
        activeMerge=job;completedGeometry=null;stats.gpuUploadJobs++;stats.gpuUploadPendingBytes=upload.bytes;stats.slicedBytes=upload.bytes;
        return; // No GPU upload in the frame that finished CPU construction.
      }
      const geometry = completedGeometry;
      completedGeometry = null; // Publication takes ownership, even if attachment fails.
      if (publishStagedGeometry(scene,record,job.key,job.members,owner,t,geometry)) stats.slicedCompleted++;
    } catch(error) {
      cancelActiveMerge(false);
      stats.stagedErrors++;
      console.warn('[zone prop batches] sliced merge failed; retaining originals',error);
    } finally {
      completedGeometry?.dispose();
      stats.slicedSteps++; stats.slicedOps += ops;
      stats.slicedOpsPeak = Math.max(stats.slicedOpsPeak, ops);
      const elapsed = now()-started;
      stats.slicedStepMsMax = Math.max(stats.slicedStepMsMax, elapsed);
      stats.stagedBuildMsMax = Math.max(stats.stagedBuildMsMax, elapsed);
    }
  }

  function advanceStagedGroup(scene, record, t) {
    if (activeMerge?.record === record) { if(activeMerge.upload)advanceGpuUpload(scene,record,t);else advanceMergeSlice(scene,record,t); return; }
    const next = record.pending.entries().next(); // A single group attempt per invocation, including cancellation.
    if (next.done) return;
    const [key, group] = next.value;
    record.pending.delete(key);
    const owners = new Map(); // Revalidate queued source ownership and current render state, not yesterday's group snapshot.
    const members = [];
    const seen = new Set(); // Defensively prevent duplicate triangles even from a stale queued membership list.
    let owner = null;
    for (const member of group.members) {
      if (seen.has(member) || !visibleInScene(member, scene)) continue;
      seen.add(member);
      const candidateOwner = ownerOf(member, owners);
      if (!candidateOwner) continue;
      currentKind = candidateOwner.kind;
      if (!eligible(member) || !isStill(member, t) || groupKey(member, candidateOwner) !== key) continue;
      owner ||= candidateOwner;
      members.push(member);
    }
    // Never publish overlapping proxies, even if a queued member migrated
    // between discovery ticks without changing its world matrix.
    const candidates = seen; // Reuse the membership set; only validated members are considered below.
    for (const [otherKey, other] of record.batches) {
      if (otherKey === key) continue;
      for (const member of other.members) candidates.delete(member);
    }
    const ready = members.filter(member => candidates.has(member));
    if (ready.length < 2) { stats.stagedCancelled++; return; }
    if(gpuUploadEnabled && slicedEnabled && rejectedGpuGroup(record,key,ready)){stats.gpuUploadRejectedSkips++;return;}
    owner = ownerOf(ready[0], owners); // Use the actual first surviving member's replay flags after overlap filtering.
    const previous = record.batches.get(key);
    if (previous && isCurrent(previous, ready)) return;
    const started = now();
    try {
      if (!slicedEnabled) { publishStagedGeometry(scene,record,key,ready,owner,t); return; }
      if (mergeSize(ready).bytes>MERGE_MAX_BYTES) { record.oversize.add(key); stats.slicedOversize++; stats.stagedCancelled++; return; } // Reject before copying any source certificates or allocating buffers.
      const certificates = ready.map(member=>captureMergeCertificate(member,t)); // Immutable buffer identities, versions and matrices for the lifetime of the job.
      activeMerge = {record,key,members:ready,certificates,steps:mergeWorldGeometrySteps(window.THREE,ready,certificates,MERGE_MAX_BYTES)};
      stats.slicedJobs++;
      advanceMergeSlice(scene,record,t);
    } finally {
      stats.stagedBuildMsMax = Math.max(stats.stagedBuildMsMax, now() - started);
    }
  }

  function suspendStaged(scene, record, t) {
    stats.stagedFrames++;
    const sinceCollect = t - record.collectedAt;
    const due = sinceCollect >= STABLE_COLLECT_MAX_MS ||
      (sinceCollect >= STABLE_COLLECT_MS && record.framesSinceCollect >= STABLE_COLLECT_MIN_FRAMES);
    let dirty = null; // Invalid proxies must be removed before publication or visibility swapping. Allocated only when one is found.
    record.batches.forEach((batch, key) => { // forEach, not for-of entries: no [key, batch] pair per batch per frame.
      let valid = batch.mesh?.parent === record.holder && batch.mesh.visible && batch.members.length >= 2;
      if (valid) {
        const members = batch.members;
        for (let i = 0; i < members.length; i++) {
          const member = members[i];
          if (!settledMemberMatches(member, batch, scene, t) || motion.get(member)?.stillSince > batch.builtAt) { valid = false; break; }
        }
      }
      if (!valid) (dirty || (dirty = [])).push(key, batch);
    });
    if (dirty) {
      for (let i = 0; i < dirty.length; i += 2) repairSettledBatch(scene, record, dirty[i], dirty[i + 1], t, true);
      stats.partialRepairFrames++;
    }
    const discoveryPending = (due || activeDiscovery?.record === record) && !advanceDiscovery(scene, record, t); // Spread scene scans over real render frames.
    if (!due && !discoveryPending && !dirty) { if (record.batches.size) stats.fastReuseFrames++; else stats.emptyReuseFrames++; }
    stats.stagedPendingPeak = Math.max(stats.stagedPendingPeak, record.pending.size + (activeMerge?.record===record ? 1 : 0));
    const buildsBefore = stats.rebuilds; // Measure actual successful constructions, rather than a configured allowance.
    if (!discoveryPending) advanceStagedGroup(scene, record, t); // Don't also spend the merge slice on a full discovery slice.
    stats.stagedBuildsPerFramePeak = Math.max(stats.stagedBuildsPerFramePeak, stats.rebuilds - buildsBefore);
    stats.stagedPending = record.pending.size + (activeMerge?.record===record ? 1 : 0);
    if (!record.batches.size) return null;
    // Only successfully published, still-valid batches replace source visibility.
    // The list and its restore function are reused every frame: a fresh array of
    // every batched prop (thousands in a dense forest) was steady per-frame garbage.
    const hidden = record.hiddenScratch || (record.hiddenScratch = []);
    let count = 0; // Written by index so the backing store keeps its capacity (length = 0 may release it).
    record.batches.forEach(batch => { const members = batch.members; for (let i = 0; i < members.length; i++) hidden[count++] = members[i]; });
    for (let i = count; i < (record.hiddenCount || 0); i++) hidden[i] = null; // Drop references from a larger previous frame.
    record.hiddenCount = count;
    for (let i = 0; i < count; i++) hideSource(hidden[i]);
    record.holder.visible = true;
    stats.sources = count; stats.batches = record.batches.size;
    stats.drawsSaved = count - record.batches.size;
    if (!record.restoreStaged) record.restoreStaged = function restoreStagedBatches() {
      const list = record.hiddenScratch;
      for (let i = 0; i < record.hiddenCount; i++) showSource(list[i]);
      record.holder.visible = false;
    };
    return record.restoreStaged;
  }

  // Returns a restore function, or null when nothing was swapped.
  function suspendForRender(scene, { isZone = false } = {}) {
    if (activeDiscovery && (!enabled || !stagedEnabled || !isZone || activeDiscovery.record.holder.parent !== scene)) cancelDiscovery();
    if (activeMerge && (!enabled || !stagedEnabled || !slicedEnabled || !isZone || activeMerge.record.holder.parent !== scene)) { cancelActiveMerge(); stats.stagedPending=0; } // Never retain partial geometry across a different active scene or disabled mode.
    if (!enabled || !isZone || !scene?.isScene || window.THREE == null) return null;
    stats.frames++;
    stats.moving = 0;
    stats.sources = stats.batches = stats.drawsSaved = 0;
    for (const key of Object.keys(rejectReasons)) delete rejectReasons[key];
    const t = now();
    // World matrices are last render's (no extra scene-wide update): a prop that starts moving this frame is drawn one frame
    // at its previous pose, then its changed matrix drops it out of the batch until it settles again.
    const record = recordFor(scene);
    record.framesSinceCollect = (record.framesSinceCollect || 0) + 1;
    if (record.stagingEpoch !== stagingEpoch) {
      stats.stagedCancelled += record.pending.size;
      record.gpuUploadFailed.clear(); // A/B change permits another attempt after a prior allocation failure.
      record.oversize.clear(); // Mode changes also reset size refusals.
      record.pending.clear(); // No queued work survives a disable/rollback, even in cached scenes.
      record.stagingEpoch = stagingEpoch;
      record.collectedAt = -Infinity;
    }
    if (stagedEnabled) return suspendStaged(scene, record, t);
    const fastRestore = reuseSettledBatches(scene, record, t); // Skips per-frame owner scans and grouping when unchanged.
    if (fastRestore !== undefined) return fastRestore;
    record.collectedAt = t;
    record.framesSinceCollect = 0;
    stats.fullCollects++;
    const groups = new Map();
    if (!collect(scene, record, t, groups)) {
      if (record.batches.size) markBatchMembershipChanged(scene); // Deleted candidate meshes must leave the culler list too.
      for (const batch of record.batches.values()) { record.holder.remove(batch.mesh); disposeBatch(batch); }
      record.batches.clear();
      return null;
    }
    const THREE = window.THREE;
    for (const [key, batch] of record.batches) {
      if ((groups.get(key)?.members.length || 0) >= 2) continue;
      record.holder.remove(batch.mesh);
      disposeBatch(batch); // Never dispose a source material or its shared texture.
      record.batches.delete(key);
      markBatchMembershipChanged(scene);
    }
    const hidden = [];
    for (const [key, group] of groups) {
      const members = group.members;
      if (members.length < 2) continue; // A lone mesh gains nothing; leave it as it is.
      let batch = record.batches.get(key);
      if (!batch) { batch = { mesh: null, members: [], builtAt: 0 }; record.batches.set(key, batch); }
      if (!isCurrent(batch, members)) buildBatch(THREE, record, batch, members, group.owner, t);
      batch.mesh.visible = true;
      for (const member of members) hidden.push(member);
    }
    if (!hidden.length) return null;
    for (const member of hidden) hideSource(member); // Commit visibility only after every proxy build succeeds.
    record.holder.visible = true;
    stats.sources = hidden.length;
    stats.batches = record.batches.size;
    stats.drawsSaved = hidden.length - record.batches.size;
    return function restoreZonePropBatches() {
      for (const mesh of hidden) showSource(mesh);
      record.holder.visible = false;
    };
  }

  function setEnabled(value) {
    const next = value !== false;
    if (next !== enabled) { cancelDiscovery(); cancelActiveMerge(); enabled = next; stagingEpoch++; stats.stagedPending = 0; }
    return enabled;
  }

  function setStagedEnabled(value) {
    const next = value !== false;
    if (next !== stagedEnabled) { cancelDiscovery(); cancelActiveMerge(); stagedEnabled = next; stagingEpoch++; stats.stagedPending = 0; }
    return stagedEnabled;
  }

  function setSlicedEnabled(value) {
    const next = value !== false;
    if (next !== slicedEnabled) { cancelActiveMerge(); slicedEnabled = next; stagingEpoch++; stats.stagedPending = 0; }
    return slicedEnabled;
  }

  function setGpuUploadEnabled(value) {
    const next=value!==false;
    if(next!==gpuUploadEnabled){cancelActiveMerge();gpuUploadEnabled=next;stagingEpoch++;stats.stagedPending=0;}
    return gpuUploadEnabled;
  }

  function setReuseProxyEnabled(value){reuseProxyEnabled=value!==false;return reuseProxyEnabled;}

  window.ZonePropRenderBatches = {
    suspendForRender,
    setEnabled,
    setStagedEnabled,
    setSlicedEnabled,
    setGpuUploadEnabled,
    setReuseProxyEnabled,
    releaseScene,
    hasPreparedBounds,
    drawsEngraved: mesh => clearedLayers.has(mesh), // During a world render: a batch draws this engraved part.
    snapshot: () => ({ enabled, stagedEnabled, slicedEnabled, gpuUploadEnabled, reuseProxyEnabled, mergeSliceMs:MERGE_SLICE_MS, mergeSliceOps:MERGE_SLICE_OPS, mergeMaxBytes:MERGE_MAX_BYTES, cellTiles: CELL_TILES, stillMs: STILL_MS, stableCollectMs: STABLE_COLLECT_MS, stableCollectMinFrames: STABLE_COLLECT_MIN_FRAMES, stableCollectMaxMs: STABLE_COLLECT_MAX_MS, ...stats, furnitureAlphaProofPending: furnitureProofQueue.length, rejectReasons: { ...rejectReasons } }),
  };
})();
