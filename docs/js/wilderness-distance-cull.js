(() => {
  'use strict';

  // Render-only distance culling for wilderness geometry that the vegetation
  // corridor culler does not own. Called AFTER prop batching, before any world
  // colour/depth/outline pass; gameplay visibility is restored in finally.
  if (window.WildernessDistanceCull) return;

  const DEFAULT_DISTANCE_TILES = 112; // Objects outside this distance from both player and camera may be hidden.
  const HYSTERESIS_TILES = 12; // A previously hidden mesh reappears this many tiles before the hide threshold.
  const RESCAN_MS = 750; // Fallback cadence when no chunk-residency version is available.
  const RESCAN_MIN_MS = 250; // With a residency version, a chunk load/unload rescans at most this often.
  const SCAN_NODES_PER_SLICE = 512; // Fallback scene traversal progresses over render frames rather than walking the whole forest at once.
  const SCAN_SLICE_MS = 2; // Cooperative wall-time limit; one node operation can exceed it.
  const pendingScans = new WeakMap(); // In-progress fallback scans are scoped to their scene.
  let scanSlices = 0, scanSliceMaxMs = 0, scanNodes = 0; // Mobile hitch diagnostics for actual discovery work.
  const RESCAN_IDLE_MS = 5000; // Safety net for non-chunk scenery attached without a residency change; missing one only means it is not culled.
  const VEGETATION_NAME = /(?:^|[_\s-])(tree|trees|grass|shrub|bush|berry|berries|reagent|herb|foliage|plant|vine|leaf|leaves|weed|moss)(?:[_\s-]|$)/i;
  const ACTOR_NAME = /^(npc[_-]|player(?:[_-]|$)|animal[_-]|creature[_-]|hostile[_-]|companion[_-]|mount[_-]|portrait[_-]|shoulder[_-]|held[_-])/i;
  const WORLD_NAME = /(?:^|[_\s-])(mesa|cliff|ruin|terrain|rock|floor|campfire|crate|tent|totem)(?:[_\s-]|$)/i;
  const EFFECT_NAME = /(?:^|[_\s-])(water|river|rain|sky|cloud|fog|mist|weather|particle|effect|vfx)(?:[_\s-]|$)/i;
  const EXCLUDED_BATCH_KINDS = new Set(['berry', 'reagent']); // Those batches belong to the existing vegetation system.
  const records = new WeakMap(); // Per-scene candidate lists, never retained across a disposed scene's lifetime.
  const propCandidates = new WeakMap(); // Per-scene holder-only candidates, refreshed independently of terrain discovery.
  let propBatchRefreshes = 0, propBatchRefreshMs = 0; // Actual holder refresh work, exposed to hitch diagnostics.
  const chunkCandidates=new WeakMap(); // Producer chunk roots with topology notifications, refreshed by the full idle scan.
  let rootScans=0,rootReuses=0,revalidatedCandidates=0,fullScans=0;
  const worldBoxes = new WeakMap(); // Last known local geometry and world-matrix bounds for static candidate meshes.
  const geometryBoxes=new WeakMap(); // One ordinary shared geometry bounds calculation per position identity/version, not once per mesh.
  let geometryBoxBuilds=0,geometryBoxReuses=0,propPreparedBoxReuses=0; // Never undo a staged merge by rescanning its just-published vertices.
  let instanceSphere = null; // Reused target for the existing authoritative InstancedMeshBounds registry.
  let hiddenHistory = new WeakMap(); // Per-mesh hysteresis, independent of logical Object3D.visible.
  const SETTLED_MS = 750, SETTLED_SPREAD = 16; // A near mesh is re-tested at least this often, spread over up to 750 ms more so they never all fall due together.
  let decisionEpoch = 0, settledSkips = 0; // Bumped when the threshold or switch changes; settledSkips counts meshes passed over.
  let enabled = true; // Mobile A/B setting through setEnabled; defaults on in outdoor wilderness.
  let distanceTiles = DEFAULT_DISTANCE_TILES; // Editable threshold via setDistanceTiles for device-specific comparisons.
  let activeRestore = null; // Recovery if the previous render scope was interrupted.
  const stats = {
    frames: 0, scans: 0, candidates: 0, tested: 0, hidden: 0,
    hiddenChunk: 0, hiddenBatch: 0, hiddenScenery: 0, hiddenInstanced: 0,
    skippedUnknownBounds: 0, scanMs: 0, enabled: true, distanceTiles,
  }; // Counts render-suppressed meshes, NOT verified GPU draw-call savings.

  const measured = {
    profiledFrames: 0, candidates: 0, ancestorRejected: 0, unknownBounds: 0,
    scans: 0, scanMs: 0, ancestorMs: 0, boundsMs: 0, distanceMs: 0, decisionMs: 0,
    hideMs: 0, restoreMs: 0, hideWrites: 0, restoreWrites: 0, staticCandidates: 0,
    fallbackCandidates: 0, hiddenSamples: 0, hiddenMarginTiles: 0, visibleSamples: 0,
    visibleMarginTiles: 0, groupSamples: 0, groupTravelBudgetTiles: 0,
    playerBudgetSamples: 0, playerBudgetTiles: 0, cameraBudgetSamples: 0, cameraBudgetTiles: 0,
  };
  let measureRestore = false;

  function prohibited(node) {
    const d = node.userData || {};
    const name = String(node.name || '');
    return d.hobunjiNeverDistanceCull === true
      || d.hobunjiDistanceCullNever === true
      || d.isBillboard === true
      || d.waterSurfaceRole != null
      || d.isCharacter === true
      || d.isActor === true
      || d.hobunjiHeldObjectPlane === true
      || d.hobunjiShoulderRest != null
      || VEGETATION_NAME.test(name) || ACTOR_NAME.test(name) || EFFECT_NAME.test(name)
      || d.vegetation === true || d.isVegetation === true
      || d.hobunjiZonePropKind === 'berry' || d.hobunjiZonePropKind === 'reagent';
  }

  function meshEligible(mesh, ownedByChunk, taggedWorld) {
    if (!ownedByChunk && !taggedWorld && mesh.userData?.hobunjiInstanceBounds !== true) return false;
    if (!mesh.isMesh || mesh.isSkinnedMesh) return false;
    // TerrainRenderChunks splits direct scene-level sources in its first
    // renderer.render() wrapper. Hiding one before that split would copy
    // visible=false into every new child permanently; cull the finished
    // terrainRenderChunk children instead, after the next candidate scan.
    if (mesh.userData?.terrainRenderChunkSource === true) return false;
    if (mesh.parent?.isScene && mesh.userData?.terrainRenderChunk !== true
      && (mesh.userData?.terrainRenderChunkEligible === true
        || mesh.userData?.hobunjiTerrainEdgeIdColor != null)) return false;
    // An InstancedMesh's base geometry box is NOT the bounds of its instances.
    if (mesh.isInstancedMesh) return mesh.userData?.hobunjiInstanceBounds === true
      && !!window.InstancedMeshBounds?.worldSphere && !!window.THREE?.Sphere;
    if (mesh.frustumCulled === false || !mesh.geometry?.attributes?.position) return false;
    if (mesh.userData?.hobunjiZonePropBatchHolder) return false;
    const originalBeforeRender = window.THREE?.Object3D?.prototype?.onBeforeRender;
    // _markTerrainEdgeId installs a render hook on world floors; the
    // TerrainRenderChunks splitter copies it to every spatial bucket.
    // Its only purpose is setting the edge-ID color when that bucket DRAWs,
    // so omitting a distant draw needs no hook. Other custom hooks remain
    // excluded because they may change geometry/matrices or game state.
    const knownTerrainEdgeHook = mesh.userData?.terrainRenderChunk === true
      && mesh.userData?.hobunjiTerrainEdgeIdColor != null;
    if (typeof mesh.onBeforeRender === 'function' && mesh.onBeforeRender !== originalBeforeRender
      && !knownTerrainEdgeHook) return false;
    return true;
  }

  function traversal(root,candidates,includePropHolder=false) {
    return {nodeStack:[root],chunkStack:[false],parentStack:[root.parent],candidates,visited:0,includePropHolder}; // Parallel stacks avoid allocating one record per scene node.
  }
  function advanceTraversal(scene,job,limit=Infinity,deadline=Infinity) {
    const {nodeStack,chunkStack,parentStack,candidates}=job;
    let visited=0;
    while (nodeStack.length && visited<limit) {
      if (deadline!==Infinity && visited && visited%64===0 && performance.now()>=deadline) break;
      const node = nodeStack.pop(), chunk = chunkStack.pop(), expectedParent=parentStack.pop();visited++;job.visited++;
      if(node.parent!==expectedParent)continue; // A queued node may have been removed/reparented between slices.
      const data = node.userData || {};
      if (!job.includePropHolder && node.parent === scene && data.hobunjiZonePropBatchHolder === true) continue; // Holder has its own revision-driven list.
      const isChunk = chunk || data.wildernessChunk === true;
      const isBatch = data.hobunjiZonePropBatch === true && !EXCLUDED_BATCH_KINDS.has(data.hobunjiZonePropKind);
      const taggedWorld = isBatch || data.terrainRenderChunk === true
        || data.hobunjiInstanceBounds === true
        || data.hobunjiWildernessDistanceCull === true
        || (!isChunk && WORLD_NAME.test(String(node.name || '')));
      // Scene/chunk/source names often contain map IDs such as "Cloud Forest"
      // or "River". They are structural wilderness owners, not effect/plant
      // subtrees; only explicit no-cull flags may prune their descendants.
      const isStructuralOwner = node === scene || data.wildernessChunk === true
        || data.terrainRenderChunkSource === true;
      const skip = data.hobunjiNeverDistanceCull === true
        || data.hobunjiDistanceCullNever === true
        || (!isStructuralOwner && prohibited(node));
      if (skip) continue; // Prune complete tree/actor/weather subtrees instead of walking their many meshes on every scan.
      if (meshEligible(node, isChunk, taggedWorld)) {
        candidates.push({ mesh: node, kind: isBatch ? 'batch' : isChunk ? 'chunk' : 'scenery' });
      }
      const kids = node.children;
      if (kids) for (let i = 0; i < kids.length; i++) { nodeStack.push(kids[i]); chunkStack.push(isChunk); parentStack.push(node); }
    }
    return visited;
  }
  function collectCandidates(scene,root,candidates) {
    const job=traversal(root,candidates);
    advanceTraversal(scene,job);
    return job.visited;
  }

  function propCandidatesFor(scene, now) {
    const version = Number(scene.userData?.hobunjiZonePropBatchRevision || 0); // Published synchronously by the earlier prop render scope.
    const previous = propCandidates.get(scene);
    if (previous?.version === version && now - previous.checkedAt < RESCAN_IDLE_MS && (!previous.holder || previous.holder.parent === scene)) return previous; // Keep the ordinary idle safety net for external topology/flag changes.
    const started = performance.now();
    const holder = scene.children.find(root => root.userData?.hobunjiZonePropBatchHolder === true); // The producer owns one direct holder.
    const candidates = [];
    if (holder && !scene.userData?.hobunjiNeverDistanceCull && !scene.userData?.hobunjiDistanceCullNever) {
      advanceTraversal(scene, traversal(holder,candidates,true));
    }
    const record = {version,holder,candidates,checkedAt:now}; // Holder presence also distinguishes legacy direct-root publishers.
    propCandidates.set(scene,record);
    propBatchRefreshes++;
    propBatchRefreshMs += Math.max(0,performance.now()-started);
    return record;
  }

  function noteSceneTopology(scene,parent,method,args){
    // Detached roots can be modified without a scene notification; discard their prior candidates on every attachment/removal.
    if(parent===scene && (method==='clear' || (args||[]).some(root=>root?.userData?.hobunjiZonePropBatchHolder===true))) propCandidates.delete(scene);
    if(!records.has(scene)&&!pendingScans.has(scene))return;
    if(parent===scene){
      if(method==='clear'){records.delete(scene);pendingScans.delete(scene);return;}
      for(const root of args||[])if(root&&typeof root==='object')chunkCandidates.delete(root);
      return;
    }
    let root=parent;
    while(root?.parent&&root.parent!==scene)root=root.parent;
    if(root?.parent===scene&&root.userData?.wildernessChunk===true)chunkCandidates.delete(root);
  }

  function revalidateChunk(scene,root,entries,out){
    for(const entry of entries){
      const mesh=entry.mesh;
      let node=mesh,valid=true;
      for(;node&&node!==scene;node=node.parent){
        const data=node.userData||{};
        if(data.hobunjiNeverDistanceCull===true||data.hobunjiDistanceCullNever===true||
          (data.wildernessChunk!==true&&data.terrainRenderChunkSource!==true&&prohibited(node))){valid=false;break;}
        if(node===root)break;
      }
      revalidatedCandidates++;
      if(!valid||node!==root||root.parent!==scene||!meshEligible(mesh,true,true))continue;
      const data=mesh.userData||{};
      const isBatch=data.hobunjiZonePropBatch===true&&!EXCLUDED_BATCH_KINDS.has(data.hobunjiZonePropKind);
      out.push({mesh,kind:isBatch?'batch':'chunk'});
    }
  }

  function scan(scene,now){
    const previous=records.get(scene);
    const candidates=[];
    const observer=window.OutlineRenderPerformance?.wildernessChunkTopologyNotifications===true;
    const proto=window.THREE?.Object3D?.prototype;
    const cacheAllowed=observer&&['add','remove','clear'].every(method=>proto?.[method]?.__hobunjiStructureEpochWrapped===true)
      &&scene.userData?.hobunjiNeverDistanceCull!==true&&scene.userData?.hobunjiDistanceCullNever!==true&&scene.userData?.wildernessChunk!==true;
    const full=!cacheAllowed||!previous?.cachedTopology||now-previous.lastFullScanAt>=RESCAN_IDLE_MS;
    if(!cacheAllowed){
      // Keep the last complete candidate list during a refresh. New/unknown
      // geometry remains visible until discovered; distance decisions for known
      // meshes still use the current player/camera each frame.
      const job=traversal(scene,candidates);
      job.version=residencyVersion(scene);
      job.batchVersion=Number(scene.userData?.hobunjiZonePropBatchRevision||0); // Legacy direct-root publisher fallback.
      pendingScans.set(scene,job);
      return continueFallbackScan(scene,now,previous);
    }else{
      if(full)fullScans++;
      const kids=scene.children||[];
      for(let i=kids.length-1;i>=0;i--){
        const root=kids[i];
        if(root.userData?.hobunjiZonePropBatchHolder===true)continue;
        if(root.userData?.wildernessChunk!==true){collectCandidates(scene,root,candidates);continue;}
        const cached=chunkCandidates.get(root);
        if(!full&&cached?.scene===scene){
          rootReuses++;
          revalidateChunk(scene,root,cached.entries,candidates);
        }else{
          rootScans++;
          const entries=[];
          const visited=collectCandidates(scene,root,entries);
          // Only retain a list when it actually skips a substantial traversal.
          if(visited>entries.length*3+16)chunkCandidates.set(root,{scene,entries});
          else chunkCandidates.delete(root);
          for(const entry of entries)candidates.push(entry);
        }
      }
    }
    stats.scans++;
    stats.scanMs=Math.max(0,(typeof performance!=='undefined'?performance.now():now)-now);
    records.set(scene,{candidates,cachedTopology:cacheAllowed,lastScanAt:now,lastFullScanAt:full?now:previous.lastFullScanAt,
      version:residencyVersion(scene),batchVersion:Number(scene.userData?.hobunjiZonePropBatchRevision||0)});
    return candidates;
  }

  function continueFallbackScan(scene,now,previous) {
    const job=pendingScans.get(scene);
    if(!job)return previous?.candidates||[];
    const started=performance.now();
    const visited=advanceTraversal(scene,job,SCAN_NODES_PER_SLICE,started+SCAN_SLICE_MS);
    const elapsed=Math.max(0,performance.now()-started);
    scanSlices++;scanNodes+=visited;scanSliceMaxMs=Math.max(scanSliceMaxMs,elapsed);
    stats.scanMs=elapsed;
    if(job.nodeStack.length) return previous?.candidates||job.candidates;
    pendingScans.delete(scene);
    fullScans++;stats.scans++;
    records.set(scene,{candidates:job.candidates,cachedTopology:false,lastScanAt:now,lastFullScanAt:now,
      version:job.version,batchVersion:job.batchVersion});
    return job.candidates;
  }

  function boundsFor(mesh) {
    const geometry = mesh.geometry;
    const matrix = mesh.matrixWorld?.elements;
    const position = geometry?.attributes?.position;
    if (!matrix || matrix.length !== 16 || !position) return null;
    let record = worldBoxes.get(mesh);
    const version = Number(position.isInterleavedBufferAttribute?position.data?.version:position.version) || 0;
    const positionStorage=position.isInterleavedBufferAttribute?position.data:position;
    const positionArray=positionStorage.array; // Backing-array replacement can occur without an attribute version increment.
    const changedGeometry = !record || record.geometry !== geometry || record.position !== position || record.positionStorage!==positionStorage || record.positionArray!==positionArray || record.positionCount!==position.count || record.positionItemSize!==position.itemSize || record.positionNormalized!==position.normalized || record.version !== version;
    // TerrainRenderChunks deliberately assigns each draw-range a tight bucket
    // box. Their position attributes span the entire shared source buffer:
    // computeBoundingBox() reads ALL vertices and would inflate every bucket
    // back to whole-zone bounds, making distant terrain impossible to cull.
    const preserveSpatialBucket = mesh.userData?.terrainRenderChunk === true
      && !!geometry.boundingBox && !record;
    const preservePropBox = changedGeometry && mesh.userData?.hobunjiZonePropBatch===true && window.ZonePropRenderBatches?.hasPreparedBounds?.(geometry); // Exact certificate checks identity/version/box.
    if (preservePropBox) propPreparedBoxReuses++;
    if (changedGeometry && !preserveSpatialBucket && !preservePropBox && typeof geometry.computeBoundingBox === 'function') {
      // A later buffer version change invalidates even a spatial bucket's
      // authored bounds; fall back to the full conservative box until rebuilt.
      const spatialBucket=mesh.userData?.terrainRenderChunk===true;
      const previous=geometryBoxes.get(geometry);
      // Never reuse authored spatial-bucket bounds as ordinary full-geometry bounds.
      const shareable=!spatialBucket&&!geometry.morphAttributes?.position?.length&&geometry.computeBoundingBox===window.THREE?.BufferGeometry?.prototype?.computeBoundingBox;
      if(shareable&&previous?.position===position&&previous.positionStorage===positionStorage&&previous.positionArray===positionArray&&previous.count===position.count&&previous.itemSize===position.itemSize&&previous.normalized===position.normalized&&previous.version===version&&previous.box===geometry.boundingBox){geometryBoxReuses++;}
      else{geometry.computeBoundingBox();geometryBoxBuilds++;if(shareable)geometryBoxes.set(geometry,{position,positionStorage,positionArray,count:position.count,itemSize:position.itemSize,normalized:position.normalized,version,box:geometry.boundingBox});else geometryBoxes.delete(geometry);}
    }
    if (!geometry.boundingBox || geometry.boundingBox.isEmpty?.()) return null;
    if (!record) {
      const Box3 = window.THREE?.Box3;
      if (!Box3) return null;
      record = { geometry: null, position: null, version: -1, localBox:null, matrix: new Float64Array(16), box: new Box3() };
      worldBoxes.set(mesh, record);
    }
    let moved = changedGeometry || record.localBox!==geometry.boundingBox;
    if (!moved) for (let i = 0; i < 16; i++) if (record.matrix[i] !== matrix[i]) { moved = true; break; }
    if (moved) {
      record.box.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
      record.matrix.set(matrix);
      record.geometry = geometry;
      record.position = position;
      record.positionStorage=positionStorage;
      record.positionArray=positionArray; record.positionCount=position.count; record.positionItemSize=position.itemSize; record.positionNormalized=position.normalized;
      record.localBox = geometry.boundingBox;
      record.version = version;
    }
    return record.box;
  }

  function instancedBoundsFor(mesh) {
    if (!instanceSphere) instanceSphere = new window.THREE.Sphere();
    return window.InstancedMeshBounds?.worldSphere?.(mesh, instanceSphere) || null;
  }

  function nearestInstancedXZ(sphere, x, z) {
    // Sphere union is conservative for every instance, including rotated bricks.
    return Math.max(0, Math.hypot(sphere.center.x - x, sphere.center.z - z) - sphere.radius);
  }

  function actuallyVisibleInScene(mesh, scene) {
    // Another render system may have hidden a parent; such meshes cost no draw calls.
    for (let node = mesh; node; node = node.parent) {
      if (node.visible === false) return false;
      if (node === scene) return true;
    }
    return false;
  }

  // Only distant meshes about to be hidden need this extra protection against
  // a reparent or eligibility edit between incremental discovery slices.
  function stillCullable(mesh,scene) {
    let chunk=false;
    for(let node=mesh;node&&node!==scene;node=node.parent){
      const data=node.userData||{};
      if(data.hobunjiNeverDistanceCull===true||data.hobunjiDistanceCullNever===true)return false;
      const structural=data.wildernessChunk===true||data.terrainRenderChunkSource===true;
      if(!structural&&prohibited(node))return false;
      if(data.wildernessChunk===true)chunk=true;
    }
    const data=mesh.userData||{};
    const batch=data.hobunjiZonePropBatch===true&&!EXCLUDED_BATCH_KINDS.has(data.hobunjiZonePropKind);
    const tagged=batch||data.terrainRenderChunk===true||data.hobunjiInstanceBounds===true||data.hobunjiWildernessDistanceCull===true||(!chunk&&WORLD_NAME.test(String(mesh.name||'')));
    return scene.userData?.hobunjiNeverDistanceCull!==true&&scene.userData?.hobunjiDistanceCullNever!==true&&meshEligible(mesh,chunk,tagged);
  }

  function nearestXZ(box, x, z) {
    const dx = Math.max(box.min.x - x, 0, x - box.max.x);
    const dz = Math.max(box.min.z - z, 0, z - box.max.z);
    return Math.hypot(dx, dz);
  }

  function residencyVersion(scene) {
    const chunks=window.WildernessChunks;
    const v = chunks?.sceneResidencyVersion?.(scene) ?? chunks?.residencyVersion?.(); // Old standalone tools keep the global fallback.
    return Number.isFinite(v) ? v : null;
  }

  function needsRescan(record, now, scene, props) {
    if (!record) return true;
    // Standalone/legacy publishers without the authoritative holder may add a
    // direct scene root. Preserve the previous immediate discovery contract.
    if (!props.holder && record.batchVersion !== props.version) return true;
    const age = now - record.lastScanAt;
    const version = residencyVersion(scene);
    if (version === null) return age >= RESCAN_MS;
    return (version !== record.version && age >= RESCAN_MIN_MS) || now-record.lastFullScanAt>=RESCAN_IDLE_MS;
  }

  const frameChanged = []; // Reused every frame; emptied by release().
  function release() {
    const start = measureRestore ? performance.now() : 0;
    for (let i = 0; i < frameChanged.length; i++) frameChanged[i].visible = true;
    if (measureRestore) {
      measured.restoreMs += performance.now() - start;
      measured.restoreWrites += frameChanged.length;
      measureRestore = false;
    }
    frameChanged.length = 0;
    if (activeRestore === release) activeRestore = null;
  } // Restores exactly the render-only changes in the caller's finally.

  function restore() {
    const closure = activeRestore;
    if (closure) closure();
  }

  function suspendForRender(scene, camera, playerPosition, { isZone = false } = {}) {
    restore(); // A renderer exception cannot leave visual objects hidden for gameplay.
    stats.hidden = stats.hiddenChunk = stats.hiddenBatch = stats.hiddenScenery = stats.hiddenInstanced = 0;
    stats.tested = stats.skippedUnknownBounds = 0;
    stats.candidates = 0;
    if (!isZone && scene?.isScene) { records.delete(scene); pendingScans.delete(scene); propCandidates.delete(scene); } // Do not retain unloaded chunk meshes while outside the zone.
    if (!enabled || !isZone || !scene?.isScene || !camera?.isCamera
      || !Number.isFinite(playerPosition?.x) || !Number.isFinite(playerPosition?.z)) return null;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const profile = window.ProbePerformanceCapture?.active || window.PerfProfiler?.isEnabled?.();
    let candidates, props, cameraX, cameraZ; // Scan and camera sampling must fail open before any earlier culler can leak visibility.
    try {
      const record = records.get(scene);
      const oldSlices=scanSlices,oldScans=stats.scans,oldPropRefreshes=propBatchRefreshes,oldPropMs=propBatchRefreshMs; // Count partial discovery slices as real profiling work.
      const propRecord = propCandidatesFor(scene, now); // New proxies enter culling even while unrelated fallback traversal is incomplete.
      props = propRecord.candidates;
      candidates = pendingScans.has(scene) ? continueFallbackScan(scene,now,record) : needsRescan(record, now, scene, propRecord) ? scan(scene, now) : record.candidates;
      if (profile && (scanSlices!==oldSlices||stats.scans!==oldScans)) { measured.scans++; measured.scanMs += stats.scanMs; }
      if (profile && propBatchRefreshes!==oldPropRefreshes) { measured.scans++; measured.scanMs += propBatchRefreshMs-oldPropMs; }
      stats.frames++;
      stats.candidates = candidates.length + props.length;
      camera.updateMatrixWorld?.(true); // The view may be a cutscene camera unrelated to the player's tile.
      const elements = camera.matrixWorld?.elements;
      cameraX = elements?.[12] ?? camera.position?.x;
      cameraZ = elements?.[14] ?? camera.position?.z;
    } catch (error) {
      pendingScans.delete(scene); // A broken node cannot strand a partial traversal.
      window.__farmLog?.('Wilderness distance cull scan failed open: ' + String(error), 'warn', 'performance');
      return null;
    }
    if (!Number.isFinite(cameraX) || !Number.isFinite(cameraZ)) return null;
    const changed = frameChanged; // Only logical-true meshes; never unhide something another system intentionally hid.
    if (profile) { measured.profiledFrames++; measured.candidates += candidates.length + props.length; }
    const budgets = profile ? new Map() : null;
    measureRestore = !!profile;
    try {
      const playerX = playerPosition.x, playerZ = playerPosition.z;
      let serial = 0;
      for (const list of [candidates,props]) for (const entry of list) {
        serial++;
        // A mesh this far inside the player's distance cannot be hidden until the player has walked the difference.
        // If it moves meanwhile it is only drawn a little longer than needed; nothing is ever hidden on an old decision.
        if (entry.settledUntil > now && entry.settledEpoch === decisionEpoch && !profile) {
          const dx = playerX - entry.settledX, dz = playerZ - entry.settledZ;
          if (dx * dx + dz * dz < entry.settledSlack * entry.settledSlack) { settledSkips++; continue; }
        }
        const { mesh, kind } = entry;
        let start = profile ? performance.now() : 0;
        const visible = actuallyVisibleInScene(mesh, scene);
        if (profile) measured.ancestorMs += performance.now() - start;
        if (!visible) { if (profile) measured.ancestorRejected++; continue; }
        if (profile) start = performance.now();
        const isInstance = mesh.isInstancedMesh === true;
        const bounds = isInstance ? instancedBoundsFor(mesh) : boundsFor(mesh);
        if (profile) measured.boundsMs += performance.now() - start;
        if (!bounds) { stats.skippedUnknownBounds++; if (profile) measured.unknownBounds++; continue; }
        stats.tested++;
        const distance = isInstance ? nearestInstancedXZ : nearestXZ;
        if (profile) start = performance.now();
        const limit = distanceTiles - (hiddenHistory.get(mesh) ? HYSTERESIS_TILES : 0);
        const playerDistance = distance(bounds, playerPosition.x, playerPosition.z);
        // A visible player-side candidate cannot be hidden by the camera distance.
        // Retain both exact distances for the detailed measurement cohort.
        const cameraDistance = profile || playerDistance > limit ? distance(bounds,cameraX,cameraZ) : 0;
        if (profile) { measured.distanceMs += performance.now() - start; start = performance.now(); }
        const hide = playerDistance > limit && cameraDistance > limit;
        hiddenHistory.set(mesh, hide);
        if (playerDistance < limit) {
          entry.settledSlack = limit - playerDistance;
          entry.settledX = playerX; entry.settledZ = playerZ;
          entry.settledUntil = now + SETTLED_MS + (serial % SETTLED_SPREAD) * (SETTLED_MS / SETTLED_SPREAD);
          entry.settledEpoch = decisionEpoch;
        } else entry.settledUntil = 0;
        if (profile) {
          measured.decisionMs += performance.now() - start;
          // Next evaluation uses the threshold selected by the new history.
          const nearest = Math.min(playerDistance, cameraDistance);
          const margin = hide ? nearest - (distanceTiles - HYSTERESIS_TILES) : distanceTiles - nearest;
          if (hide) { measured.hiddenSamples++; measured.hiddenMarginTiles += margin; }
          else { measured.visibleSamples++; measured.visibleMarginTiles += margin; }
          // Producer-tagged, fixed local transform is a prospective cohort only.
          if (!isInstance && mesh.matrixAutoUpdate === false &&
              (kind === 'batch' || mesh.userData?.terrainRenderChunk === true)) {
            measured.staticCandidates++;
            let group = budgets.get(mesh.parent);
            if (!group) { group = { player: Infinity, camera: Infinity }; budgets.set(mesh.parent, group); }
            if (hide) {
              group.player = Math.min(group.player, playerDistance - distanceTiles + HYSTERESIS_TILES);
              group.camera = Math.min(group.camera, cameraDistance - distanceTiles + HYSTERESIS_TILES);
            } else if (playerDistance <= cameraDistance) group.player = Math.min(group.player, margin);
            else group.camera = Math.min(group.camera, margin);
          } else measured.fallbackCandidates++;
        }
        if (!hide || !stillCullable(mesh,scene)) continue;
        if (profile) start = performance.now();
        mesh.visible = false;
        changed.push(mesh);
        if (profile) { measured.hideMs += performance.now() - start; measured.hideWrites++; }
        stats.hidden++;
        if (isInstance) stats.hiddenInstanced++;
        if (kind === 'batch') stats.hiddenBatch++;
        else if (kind === 'chunk') stats.hiddenChunk++;
        else stats.hiddenScenery++;
      }
    } catch (error) {
      release();
      stats.hidden = 0;
      window.__farmLog?.('Wilderness distance cull failed open: ' + String(error), 'warn', 'performance');
      return null;
    }
    if (budgets) for (const group of budgets.values()) {
      measured.groupSamples++;
      measured.groupTravelBudgetTiles += Math.min(group.player, group.camera);
      if (Number.isFinite(group.player)) { measured.playerBudgetSamples++; measured.playerBudgetTiles += group.player; }
      if (Number.isFinite(group.camera)) { measured.cameraBudgetSamples++; measured.cameraBudgetTiles += group.camera; }
    }
    if (!changed.length) { measureRestore = false; return null; }
    activeRestore = release;
    return release;
  }

  function setEnabled(value) {
    restore();
    enabled = value !== false;
    stats.enabled = enabled;
    decisionEpoch++;
    hiddenHistory = new WeakMap(); // Reset hysteresis when toggling the comparison baseline.
    return enabled;
  }

  function setDistanceTiles(value) {
    const distance = Number(value);
    if (!Number.isFinite(distance) || distance < 32 || distance > 250) return distanceTiles;
    distanceTiles = distance;
    stats.distanceTiles = distance;
    decisionEpoch++;
    hiddenHistory = new WeakMap(); // Changing the threshold must not inherit stale hide decisions.
    return distanceTiles;
  }

  window.WildernessDistanceCull = Object.freeze({
    measurementCounters: () => ({ ...measured }),
    suspendForRender, setEnabled, setDistanceTiles, reset: restore,noteSceneTopology,
    snapshot: () => ({ ...stats, settledSkips, geometryBoxBuilds,geometryBoxReuses,propPreparedBoxReuses,rootScans,rootReuses,revalidatedCandidates,fullScans,scanSlices,scanSliceMaxMs,scanNodes,propBatchRefreshes,propBatchRefreshMs, enabled, distanceTiles, hysteresisTiles: HYSTERESIS_TILES,
      scanIntervalMs: RESCAN_MS, renderOnly: true }),
  });
  window.__wildernessDistanceCullDebug = window.WildernessDistanceCull.snapshot; // Copyable from mobile in-game debug panels.
})();
