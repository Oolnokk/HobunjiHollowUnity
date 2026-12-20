(() => {
  'use strict';

  // Terrain surface UV baking + large-mesh spatial chunking.
  //
  // Jigsaw UVs are generated once, from the final triangle topology. Triangles
  // using the same material join only when they share a real geometric edge,
  // so grass separated by a path/water/rock strip naturally becomes separate
  // texture islands. Each island gets one 0..1 source-image domain; its outer
  // source-image band is pulled onto the island's literal boundary. Steep,
  // wall-like islands use a single wrapped domain around the whole face.
  // Rendering remains a normal single texture sample — the extra work is only
  // at terrain-build time.
  const THREE = window.THREE;
  if (!THREE?.BufferGeometry || !THREE?.Mesh || window.TerrainRenderChunks?.installed) return;

  const MATERIAL_ID_LAYER = globalThis.HobunjiRenderLayers?.MATERIAL_SEAM_ID ?? 3; // Named in js/render-layers.js.
  // 24, not 12: the wilderness follow camera sees most of a 200x200 zone, so
  // 12-tile cells meant ~110 floor + ~85 path draws per render pass. A
  // 24-tile floor cell is still only a few thousand triangles, so the lost
  // culling precision costs far less than the draw calls it saves.
  const CHUNK_TILES = 24;
  const CHUNK_WORLD = CHUNK_TILES;
  // About one full 24x24 cell of subdivided floor. This was 60000, sized for
  // 200x200 wilderness zones, which left the town's ground meshes (48k, 32k
  // and 17k triangles, each spanning the whole map) as single draws that no
  // camera or depth-replay cull could ever drop. A mesh must still span at
  // least two cells to be split (see spatialPlan).
  const MIN_SOURCE_TRIANGLES = 12000;
  const SCAN_INTERVAL_MS = 500;
  const GEOMETRY_NOTICE_INTERVAL_MS = 16; // Coalesces standalone auxiliary draws within the same scene.
  const lastGeometryNoticeAt = new WeakMap(); // Tracks when a scene last published terrain geometry to its owners.
  const geometryOwners = new WeakMap(); // Scene-local callback roots; populated by discovery and maintained by the existing topology observer.
  const pendingSceneRepair = new WeakSet(); // Preserve the compatibility scene-wide repair after an early producer bake.
  const preparationStats = {
    renderPasses: 0, geometryNoticeScans: 0, geometryNoticeScansAvoided: 0,
    jigsawMutations: 0, chunkMutations: 0, terrainGeometryNotifications: 0, manualJigsawCalls: 0,
    geometryOwnerRootScans: 0, geometryOwnerRootsVisited: 0, geometryOwnerChecks: 0,
    geometryOwnerCacheHits: 0, geometryOwnerTopologyUpdates: 0,
    spatialCentroidRecomputationsAvoided: 0, spatialBucketScratchBytesPeak: 0, spatialBucketScratchAllocations: 0,
    spatialPlanAttempts: 0, spatialPlanRejectedCacheHits: 0, spatialPlanRejectedCached: 0, spatialPlanRejectedInvalidations: 0,
    producerGroundAttempts: 0, producerGroundBakes: 0, producerGroundChunks: 0, producerGroundNotifications: 0, producerGroundDeferred: 0, producerGroundErrors: 0,
    producerBorderAttempts: 0, producerBorderBakes: 0, producerBorderChunks: 0, producerBorderNotifications: 0, producerBorderDeferred: 0, producerBorderErrors: 0,
  }; // Exposed through the terrain preparation snapshot and Pixel Probe.
  let runtimeSlicingEnabled = true; // Independent rollback for runtime-only spatial planning.
  let finalizationSlicingEnabled = true; // Independent rollback for detached geometry construction.
  const STALE_RUNTIME_PUBLICATION=Symbol('stale terrain publication'); // Input changes during attachment are cancellations, not persistent failures.
  const WRAPPER_BLOCK=4, WRAPPERS_PER_FRAME=16; // Limit detached mesh allocations per world frame.
  let runtimeJob = null; // One unpublished plan, never changes a live geometry until completion.
  let lastRuntimeFrameId = -1; // Independent budget guard even when frame-scope A/B is off.
  let failedRuntimePlans = new WeakMap(); // Suppress repeated publication exceptions for the same certified inputs.
  const RUNTIME_BLOCK = 256, RUNTIME_TRIANGLES_PER_FRAME = 2048, RUNTIME_MS_PER_FRAME = 2; // Cooperative CPU deadline and deterministic triangle cap.
  Object.assign(preparationStats,{runtimeJobs:0,runtimeSteps:0,runtimeTriangles:0,runtimeTrianglesPeak:0,runtimeStepMsMax:0,runtimeCompleted:0,runtimeCancelled:0,runtimeErrors:0,runtimeDeferred:0,runtimeWrappers:0,runtimeWrappersPeak:0,runtimePublishMsMax:0,runtimeBudgetDeferrals:0});
  const MAX_SPATIAL_BUCKETS = 400;
  const POS_QUANT = 10000;
  const DEFAULT_EDGE_PX = 16;
  const DEFAULT_EDGE_WORLD = 0.5;
  const DEFAULT_SOURCE_SIZE = 256;

  const rejectedSpatialPlans = new WeakMap(); // Geometry-local certificates; obsolete geometry and its buffers can be collected.
  const lastChunkScanAt = new WeakMap();
  const chunkScannedScenes = new WeakSet(); // Cancellation forces rediscovery without treating gameplay as a first-ever draw.
  const lastJigsawScanAt = new WeakMap();
  let sourceMeshesChunked = 0;
  let chunksCreated = 0;
  let sourceTrianglesChunked = 0;
  let rejectedTooFewBuckets = 0;
  let rejectedTooManyBuckets = 0;
  let jigsawMeshesBaked = 0;
  let jigsawIslandsBaked = 0;
  let jigsawTrianglesBaked = 0;

  function triangleCount(geometry) {
    if (!geometry) return 0;
    const count = geometry.index?.count ?? geometry.attributes?.position?.count ?? 0;
    return Math.floor(Number(count) / 3) || 0;
  }

  function hasLayer(object, layer) {
    const mask = Number(object?.layers?.mask ?? 0) >>> 0;
    return !!(mask & ((1 << layer) >>> 0));
  }

  function sourceIndexAt(indexAttribute, element) {
    return indexAttribute ? indexAttribute.array[element] : element;
  }

  function materialAt(mesh, materialIndex) {
    return Array.isArray(mesh.material) ? mesh.material[materialIndex] : mesh.material;
  }

  function materialEligible(mat) {
    return !!(mat?.map && !mat.transparent && Number(mat.opacity ?? 1) >= 0.99);
  }

  function positionKey(position, vi) {
    const a = position.array, s = position.itemSize;
    const x = Math.round(a[vi*s] * POS_QUANT);
    const y = Math.round(a[vi*s+1] * POS_QUANT);
    const z = Math.round(a[vi*s+2] * POS_QUANT);
    return `${x},${y},${z}`;
  }


  function groupMaterialForElement(groups, element) {
    if (!groups?.length) return 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (element >= g.start && element < g.start + g.count) return Number(g.materialIndex) || 0;
    }
    return 0;
  }

  function smooth01(t) { t = Math.max(0, Math.min(1, t)); return t*t*(3-2*t); }
  function lerp(a,b,t) { return a + (b-a)*t; }

  function imageSize(texture) {
    const image = texture?.image || texture?.source?.data;
    const width = Number(image?.naturalWidth || image?.videoWidth || image?.width) || DEFAULT_SOURCE_SIZE;
    const height = Number(image?.naturalHeight || image?.videoHeight || image?.height) || DEFAULT_SOURCE_SIZE;
    return { width, height };
  }

  const chunkJigsawTextures = new WeakMap(); // Source map -> the two possible sampler variants owned by live chunk materials.
  let chunkJigsawTextureCount = 0, chunkJigsawTextureRefs = 0; // Scalar allocation diagnostics for crash checkpoints.
  function retainChunkJigsawTexture(source, wallLike) {
    let variants = chunkJigsawTextures.get(source); // Keep shared sources weakly owned by the existing terrain material cache.
    if (!variants) { variants = new Map(); chunkJigsawTextures.set(source, variants); }
    let entry = variants.get(wallLike); // Wall and floor wrapping intentionally remain distinct.
    if (!entry) {
      const texture = source.clone(); // One normalized native-resolution clone for every identical chunk sampler.
      texture.wrapS = wallLike ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.repeat.set(1, 1); texture.offset.set(0, 0);
      if (texture.center) texture.center.set(0, 0);
      texture.rotation = 0; texture.matrixAutoUpdate = true;
      texture.userData = Object.assign({}, source.userData, { chunkJigsawShared: true }); // r128 Texture.clone drops custom metadata, including authored furniture texture identity.
      texture.needsUpdate = true;
      entry = { texture, refs: 0 };
      variants.set(wallLike, entry);
      chunkJigsawTextureCount++;
    }
    entry.refs++; chunkJigsawTextureRefs++;
    return { texture: entry.texture, release() {
      entry.refs--; chunkJigsawTextureRefs--;
      if (entry.refs > 0) return;
      variants.delete(wallLike);
      if (!variants.size) chunkJigsawTextures.delete(source);
      entry.texture.dispose();
      chunkJigsawTextureCount--;
    } };
  }

  // Every jigsaw-baked mesh used to get its own material AND texture clone.
  // On the farm that is every tile (~430 of them): 430 copies of the same
  // grass texture on the GPU, a texture bind per tile draw, and no two tiles
  // that could ever be batched (js/farm-tile-render-batches.js groups by
  // material). The clone is fully determined by its source material and the
  // wall flag (UVs live in the baked geometry; the texture transform is reset
  // to identity), so for farm tiles (userData.hobunjiFarmTile: their materials
  // are never disposed on replacement, only removed from the scene) one clone
  // per (source, wall) is shared while the source is unchanged (same material
  // version and map). Plateau mesa tiers opt in the same way
  // (userData.terrainJigsawShareMaterial, set by zone-plateau-mesa.js): their
  // rebuilds only release owned clones, and sharing lets the mesa batcher merge
  // them. Every other caller keeps independent ownership, because
  // wilderness chunk cleanup disposes the materials it owns.
  const ownedJigsawClones = new WeakSet();
  const jigsawMaterialCache = new WeakMap(); // source material -> { wall, flat } of { version, map, clone }
  let jigsawMaterialReuses = 0;
  function cloneJigsawMaterial(mat, wallLike, shareChunkTexture = false, shareMaterial = false) {
    if (!mat) return mat;
    if (shareMaterial && !shareChunkTexture) {
      const slot = wallLike ? 'wall' : 'flat';
      const entry = jigsawMaterialCache.get(mat)?.[slot];
      if (entry && entry.version === mat.version && entry.map === mat.map && entry.clone) { jigsawMaterialReuses++; return entry.clone; }
      const clone = cloneJigsawMaterialUncached(mat, wallLike, false);
      ownedJigsawClones.delete(clone); // Shared by every farm tile with this source; never released per mesh.
      const bySlot = jigsawMaterialCache.get(mat) || {};
      bySlot[slot] = { version: mat.version, map: mat.map, clone };
      jigsawMaterialCache.set(mat, bySlot);
      return clone;
    }
    return cloneJigsawMaterialUncached(mat, wallLike, shareChunkTexture);
  }
  function cloneJigsawMaterialUncached(mat, wallLike, shareChunkTexture) {
    const out = mat.clone();
    ownedJigsawClones.add(out); // Only these per-mesh clones may be released by releaseBakedMaterials; copies made from them may be shared.
    out.userData = Object.assign({}, mat.userData, { terrainJigsawMaterial: true });
    if (mat.map && shareChunkTexture) {
      const lease = retainChunkJigsawTexture(mat.map, wallLike); // This material owns exactly one texture reference until disposal.
      let released = false; // Three.js may emit dispose more than once during defensive teardown.
      out.map = lease.texture;
      out.addEventListener('dispose', () => { if (!released) { released = true; lease.release(); } });
    } else if (mat.map) {
      const tex = mat.map.clone();
      tex.userData = Object.assign({}, mat.map.userData);
      tex.wrapS = wallLike ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.repeat.set(1, 1);
      tex.offset.set(0, 0);
      if (tex.center) tex.center.set(0, 0);
      tex.rotation = 0;
      tex.matrixAutoUpdate = true;
      tex.needsUpdate = true;
      out.map = tex;
      out.addEventListener('dispose', () => tex.dispose()); // The clone is private to this material, so its GPU copy must go with it.
    }
    out.needsUpdate = true;
    return out;
  }

  class MinHeap {
    constructor(){ this.a=[]; }
    push(item){
      const a=this.a; a.push(item); let i=a.length-1;
      while(i){ const p=(i-1)>>1; if(a[p][0] <= item[0]) break; a[i]=a[p]; i=p; }
      a[i]=item;
    }
    pop(){
      const a=this.a; if(!a.length) return null;
      const root=a[0], last=a.pop(); if(!a.length) return root;
      let i=0;
      while(true){
        let l=i*2+1,r=l+1;if(l>=a.length)break;let c=(r<a.length&&a[r][0]<a[l][0])?r:l;
        if(a[c][0]>=last[0])break;a[i]=a[c];i=c;
      }
      a[i]=last; return root;
    }
    get length(){ return this.a.length; }
  }

  function remapProtectedCoord(t, sourceFrac, targetFrac) {
    t = Math.max(0, Math.min(1, t));
    sourceFrac = Math.max(0, Math.min(0.49, sourceFrac));
    targetFrac = Math.max(0, Math.min(0.49, targetFrac));
    if (sourceFrac < 1e-6 || targetFrac < 1e-6) return sourceFrac + t * (1 - 2*sourceFrac);
    if (t < targetFrac) return (t / targetFrac) * sourceFrac;
    if (t > 1-targetFrac) return 1 - ((1-t)/targetFrac)*sourceFrac;
    return sourceFrac + ((t-targetFrac)/(1-2*targetFrac))*(1-2*sourceFrac);
  }

  const UV_SLICE_OPS=256; // Scheduler checkpoints in the expensive UV loops, not a second frame budget.
  let stagedUvEnabled=true; // Independent streamed UV A/B control.
  let stagedUvGpuUploadEnabled=true; // Independent native GPU upload rollback for detached streamed output.
  const UV_GPU_WAIT_MAX_MS=5000; // Bound unresolved error-scope waits without delaying urgent terrain.
  const uvStageStats={started:0,completed:0,cancelled:0,restarted:0,checkpoints:0,immediateFallbacks:0,ownershipChanges:0,outputValues:0,boundsVisits:0,gpuUploadJobs:0,gpuUploadSteps:0,gpuUploadBytes:0,gpuUploadStepBytesPeak:0,gpuUploadStepMsMax:0,gpuUploadCompleted:0,gpuUploadCancelled:0,gpuUploadFallbacks:0,gpuUploadWaitFrames:0,gpuUploadTimeouts:0,gpuUploadErrors:0,gpuUploadCleanupErrors:0,gpuUploadBudgetDeferrals:0}; // Mobile and benchmark diagnostics.
  function* analyzeGeometry(mesh,paced) {
    let work=0;
    const geometry = mesh.geometry;
    const position = geometry?.attributes?.position;
    const uv = geometry?.attributes?.uv;
    if (!position?.array || position.isInterleavedBufferAttribute || !uv?.array || uv.isInterleavedBufferAttribute) return null;
    const index = geometry.index || null;
    const elementCount = Math.floor((index?.count ?? position.count) / 3) * 3;
    if (!elementCount) return null;

    // Each vertex's quantized position string is interned to a small integer
    // id once, and every later map key (edges, logical vertices, UV lookups)
    // is built from those ids instead of concatenated strings. Equal ids <=>
    // equal position keys, and every Map below sees the same insertion
    // sequence as the old string keys, so topology and iteration order are
    // unchanged -- this just runs once per streamed-in terrain chunk mesh.
    const pKeys = new Int32Array(position.count);
    const positionIds = new Map();
    for (let vi=0;vi<position.count;vi++) {
      const key=positionKey(position,vi);
      let id=positionIds.get(key);
      if(id===undefined){id=positionIds.size;positionIds.set(key,id);}
      pKeys[vi]=id;
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: intern vertices';
    }
    const positionIdCount=Math.max(1,positionIds.size);
    positionIds.clear(); // Only the integer IDs survive vertex interning.

    const triangles=[];
    const edgeOwners=new Map();
    const addEdgeOwner=(mi,a,b,ti)=>{
      const k=(mi*positionIdCount+(a<b?a:b))*positionIdCount+(a<b?b:a);
      let owners=edgeOwners.get(k);if(!owners){owners=[];edgeOwners.set(k,owners);}owners.push(ti);
    };
    for(let e=0;e<elementCount;e+=3){
      const ia=sourceIndexAt(index,e),ib=sourceIndexAt(index,e+1),ic=sourceIndexAt(index,e+2);
      const mi=groupMaterialForElement(geometry.groups,e);
      const eligible=materialEligible(materialAt(mesh,mi));
      const tri={e,ia,ib,ic,mi,eligible,component:-1};
      const ti=triangles.length;triangles.push(tri);
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: triangle topology';
      if(!eligible)continue;
      const ka=pKeys[ia],kb=pKeys[ib],kc=pKeys[ic];
      addEdgeOwner(mi,ka,kb,ti);addEdgeOwner(mi,kb,kc,ti);addEdgeOwner(mi,kc,ka,ti);
    }

    const neighbors=[];
    for(let i=0;i<triangles.length;i++){
      neighbors.push([]);
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: adjacency allocation';
    }
    for(const owners of edgeOwners.values()){
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: adjacency edges';
      for(let i=0;i<owners.length;i++)for(let j=i+1;j<owners.length;j++){
        neighbors[owners[i]].push(owners[j]);neighbors[owners[j]].push(owners[i]);
        if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: adjacency pairs';
      }
    }
    edgeOwners.clear(); // The adjacency roster now owns connectivity; do not retain edge maps across island traversal.
    const components=[];
    for(let ti=0;ti<triangles.length;ti++){
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: island discovery';
      if(!triangles[ti].eligible||triangles[ti].component>=0)continue;
      const id=components.length, stack=[ti], list=[];triangles[ti].component=id;
      while(stack.length){
        const q=stack.pop();list.push(q);
        if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: island traversal';
        for(const n of neighbors[q]){
          if(triangles[n].component<0){triangles[n].component=id;stack.push(n);}
          if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: island adjacency';
        }
      }
      components.push({id,triangles:list,materialIndex:triangles[ti].mi});
    }
    return { geometry, position, uv, index, elementCount, pKeys, positionIdCount, triangles, components };
  }

  function* componentData(analysis, comp, settings,paced) {
    let work=0;
    const {position,pKeys,triangles,positionIdCount}=analysis;
    const pa=position.array,ps=position.itemSize;
    const logical=new Map();
    const edgeCounts=new Map();
    let normalAbsY=0, normalWeight=0;
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minZ=Infinity,maxZ=-Infinity;

    function ensure(vi){
      const key=pKeys[vi];let v=logical.get(key);if(v)return v;
      const x=pa[vi*ps],y=pa[vi*ps+1],z=pa[vi*ps+2];
      v={key,x,y,z,adj:new Map(),boundary:false,dist:Infinity,anchor:null,baseU:0,baseV:0,u:0,v:0};
      logical.set(key,v);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);minZ=Math.min(minZ,z);maxZ=Math.max(maxZ,z);return v;
    }
    function countEdge(a,b){
      const lo=a.key<b.key?a.key:b.key,hi=a.key<b.key?b.key:a.key,k=lo*positionIdCount+hi;
      let rec=edgeCounts.get(k);if(!rec){rec={count:0,a,b};edgeCounts.set(k,rec);}rec.count++;
    }
    function connect(a,b){
      const dx=a.x-b.x,dy=a.y-b.y,dz=a.z-b.z,w=Math.hypot(dx,dy,dz)||1e-6;
      const old=a.adj.get(b.key);if(old===undefined||w<old){a.adj.set(b.key,w);b.adj.set(a.key,w);}
    }

    for(const ti of comp.triangles){
      const t=triangles[ti], vs=[ensure(t.ia),ensure(t.ib),ensure(t.ic)];
      connect(vs[0],vs[1]);connect(vs[1],vs[2]);connect(vs[2],vs[0]);
      countEdge(vs[0],vs[1]);countEdge(vs[1],vs[2]);countEdge(vs[2],vs[0]);
      const ax=vs[1].x-vs[0].x,ay=vs[1].y-vs[0].y,az=vs[1].z-vs[0].z;
      const bx=vs[2].x-vs[0].x,by=vs[2].y-vs[0].y,bz=vs[2].z-vs[0].z;
      const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx,w=Math.hypot(nx,ny,nz);
      if(w>1e-9){normalAbsY+=Math.abs(ny);normalWeight+=w;}
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: island geometry';
    }
    const wallLike = normalWeight>0 ? (normalAbsY/normalWeight)<0.55 : false;
    const vertices=[];
    for(const v of logical.values()){vertices.push(v);if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: logical vertices';}
    for(const rec of edgeCounts.values()){
      if(rec.count===1){rec.a.boundary=true;rec.b.boundary=true;}
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: boundary edges';
    }
    return {logical,vertices,wallLike,minX,maxX,minY,maxY,minZ,maxZ,settings};
  }

  function* planarUvs(data, sourceFracU, sourceFracV,paced) {
    let work=0;
    const {vertices,minX,maxX,minZ,maxZ,settings}=data;
    const sx=Math.max(1e-6,maxX-minX), sz=Math.max(1e-6,maxZ-minZ);
    for(const v of vertices){v.baseU=(v.x-minX)/sx;v.baseV=(v.z-minZ)/sz;if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: planar coordinates';}

    const heap=new MinHeap();
    for(const v of vertices){
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: boundary seeds';
      if(!v.boundary)continue;
      v.dist=0;v.anchor=v;heap.push([0,v.key]);
    }
    while(heap.length){
      const item=heap.pop();if(!item)break;const[d,key]=item,v=data.logical.get(key);
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: boundary distance';
      if(!v||d!==v.dist)continue;
      for(const[nk,w]of v.adj){
        const n=data.logical.get(nk),nd=d+w;if(nd+1e-8<n.dist){n.dist=nd;n.anchor=v.anchor;heap.push([nd,nk]);}
        if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: boundary relaxation';
      }
    }

    const edgeWorld=Math.max(1e-6,Number(settings.edgeWorldWidth)||DEFAULT_EDGE_WORLD);
    for(const v of vertices){
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: protected planar UVs';
      const centerU=sourceFracU+v.baseU*(1-2*sourceFracU);
      const centerV=sourceFracV+v.baseV*(1-2*sourceFracV);
      if(!v.anchor||v.dist>=edgeWorld){v.u=centerU;v.v=centerV;continue;}
      const a=v.anchor;let bu=a.baseU,bv=a.baseV;
      const choices=[[bu,'L'],[1-bu,'R'],[bv,'B'],[1-bv,'T']].sort((x,y)=>x[0]-y[0]);
      const side=choices[0][1];let ou=bu,ov=bv;
      if(side==='L')ou=0;else if(side==='R')ou=1;else if(side==='B')ov=0;else ov=1;
      const t=smooth01(v.dist/edgeWorld);
      v.u=lerp(ou,centerU,t);v.v=lerp(ov,centerV,t);
    }
  }

  function* wallUvs(data, sourceFracU, sourceFracV, paced) {
    let work=0; // Use the same cooperative budget as planar UV work.
    const {vertices,minY,maxY,settings}=data;
    let cx=0,cz=0;for(const v of vertices){cx+=v.x;cz+=v.z;if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall centroid";}cx/=Math.max(1,vertices.length);cz/=Math.max(1,vertices.length);
    let xx=0,xz=0,zz=0;for(const v of vertices){const x=v.x-cx,z=v.z-cz;xx+=x*x;xz+=x*z;zz+=z*z;if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall axes";}
    const tr=xx+zz,det=xx*zz-xz*xz,disc=Math.sqrt(Math.max(0,tr*tr/4-det));
    const l1=tr/2+disc,l2=tr/2-disc,roundish=l1>1e-8&&(l2/l1)>0.22;
    const h=Math.max(1e-6,maxY-minY);
    let worldU=1;
    if(roundish){
      const angles=[];for(const v of vertices){let a=Math.atan2(v.z-cz,v.x-cx);if(a<0)a+=Math.PI*2;angles.push(a);if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall angles";}angles.sort((a,b)=>a-b);
      let gap=-1,seam=0;for(let i=0;i<angles.length;i++){const a=angles[i],b=i+1<angles.length?angles[i+1]:angles[0]+Math.PI*2,g=b-a;if(g>gap){gap=g;seam=(a+b)*0.5;}if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall seam";}
      seam%=Math.PI*2;
      let radius=0;for(const v of vertices){radius+=Math.hypot(v.x-cx,v.z-cz);if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall radius";}radius/=Math.max(1,vertices.length);worldU=Math.max(1e-6,2*Math.PI*radius);
      for(const v of vertices){let a=Math.atan2(v.z-cz,v.x-cx);if(a<0)a+=Math.PI*2;let d=a-seam;if(d<0)d+=Math.PI*2;v.baseU=d/(Math.PI*2);v.baseV=(v.y-minY)/h;if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall coordinates";}
    }else{
      let vx, vz;
      if(Math.abs(xz)>1e-9){vx=l1-zz;vz=xz;const len=Math.hypot(vx,vz)||1;vx/=len;vz/=len;}else if(xx>=zz){vx=1;vz=0;}else{vx=0;vz=1;}
      let minP=Infinity,maxP=-Infinity;for(const v of vertices){const p=(v.x-cx)*vx+(v.z-cz)*vz;v._p=p;minP=Math.min(minP,p);maxP=Math.max(maxP,p);if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall projection";}worldU=Math.max(1e-6,maxP-minP);
      for(const v of vertices){v.baseU=(v._p-minP)/worldU;v.baseV=(v.y-minY)/h;delete v._p;if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: wall coordinates";}
    }
    const tu=Math.min(0.49,(Number(settings.edgeWorldWidth)||DEFAULT_EDGE_WORLD)/worldU);
    const tv=Math.min(0.49,(Number(settings.edgeWorldWidth)||DEFAULT_EDGE_WORLD)/h);
    for(const v of vertices){v.u=remapProtectedCoord(v.baseU,sourceFracU,tu);v.v=remapProtectedCoord(v.baseV,sourceFracV,tv);if(paced&&++work%UV_SLICE_OPS===0)yield "jigsaw: protected wall UVs";}
    data.wrapU=roundish;
  }

  const OUTPUT_BLOCK=4096, BOUNDS_BLOCK=512; // Scalar copies and vertex visits between wilderness scheduler checkpoints.
  function* fillOutputArray(Ctor,values,paced) {
    if(!paced||values.length<=OUTPUT_BLOCK)return new Ctor(values); // Retain native fast path for small/immediate builds.
    const result=new Ctor(values.length);
    for(let start=0;start<values.length;start+=OUTPUT_BLOCK){
      const end=Math.min(start+OUTPUT_BLOCK,values.length);
      for(let i=start;i<end;i++)result[i]=values[i];
      uvStageStats.outputValues+=end-start;
      yield 'jigsaw: fill typed buffer';
    }
    return result;
  }

  function* computeOutputBounds(geometry,paced) {
    const p=geometry.attributes.position;
    if(!paced||!p||p.count<=BOUNDS_BLOCK||geometry.morphAttributes.position){
      geometry.computeBoundingBox();geometry.computeBoundingSphere();return;
    }
    // Identical Three Box3/Vector3 operations, using the stored (possibly rounded or normalized) position attribute.
    // The freshly constructed geometry has no morph targets. Reuse its exact box rather than scanning again for the sphere center.
    const box=new THREE.Box3(),point=new THREE.Vector3();
    for(let start=0;start<p.count;start+=BOUNDS_BLOCK){
      const end=Math.min(start+BOUNDS_BLOCK,p.count);
      for(let i=start;i<end;i++)box.expandByPoint(point.fromBufferAttribute(p,i));
      uvStageStats.boundsVisits+=end-start;
      yield 'jigsaw: accumulate bounding box';
    }
    if(!Number.isFinite(box.min.x)||!Number.isFinite(box.min.y)||!Number.isFinite(box.min.z)||!Number.isFinite(box.max.x)||!Number.isFinite(box.max.y)||!Number.isFinite(box.max.z)){
      geometry.computeBoundingBox();geometry.computeBoundingSphere();return; // Preserve native diagnostics for malformed geometry.
    }
    const sphere=new THREE.Sphere();box.getCenter(sphere.center);
    let radiusSq=0;
    for(let start=0;start<p.count;start+=BOUNDS_BLOCK){
      const end=Math.min(start+BOUNDS_BLOCK,p.count);
      for(let i=start;i<end;i++)radiusSq=Math.max(radiusSq,sphere.center.distanceToSquared(point.fromBufferAttribute(p,i)));
      uvStageStats.boundsVisits+=end-start;
      yield 'jigsaw: accumulate bounding sphere';
    }
    sphere.radius=Math.sqrt(radiusSq);
    geometry.boundingBox=box;geometry.boundingSphere=sphere;
  }

  // Only the streamed baker's independently owned output may use this adapter.
  // Spatial partition wrappers share live source attributes; never upload/dispose those here.
  function* prepareStreamedUvUpload(mesh,geometry) {
    const group=mesh.parent,renderer=window.__hobunjiGameRenderer; // Bind this job to the exact chunk and renderer generation.
    const canWait=()=>stagedUvGpuUploadEnabled&&mesh.material?.userData?.hobunjiTerrainTextureStatus==='ready'&&mesh.material?.userData?.hobunjiBaseGrassTerrainMaterial&&window.WildernessChunks?.canWaitForGpu?.(group)===true; // CPU pacing can cover other surfaces without expanding the certified GPU upload path.
    const createUpload=window.HobunjiRenderer?.createPropUpload; // Reuse the audited native r187 geometry/attribute manager adapter.
    if(!canWait()||typeof createUpload!=='function')return 'ordinary';
    let registered=false,outcome='cancelled'; // A detached geometry owns its own GPU buffers until publication.
    try {
      registered=true; // Registration may throw after installing a native dispose listener.
      const upload=createUpload(renderer,geometry,'terrain');
      if(!upload){registered=false;return 'ordinary';}
      uvStageStats.gpuUploadJobs++;
      let progressAt=performance.now(); // Timeout is measured since the last completed upload submission.
      for(;;){
        if(!canWait()||window.__hobunjiGameRenderer!==renderer||!upload.current()){
          const failure=upload.failure?.(); // Promotion must not retry a known resolved native error.
          if(failure)throw failure;
          uvStageStats.gpuUploadFallbacks++;outcome='ordinary';break;
        }
        const start=performance.now(); // Measure only the native manager call, not asynchronous waiting.
        let result;
        try{result=upload.step();}
        finally{uvStageStats.gpuUploadStepMsMax=Math.max(uvStageStats.gpuUploadStepMsMax,performance.now()-start);}
        if(result.cancelled){uvStageStats.gpuUploadFallbacks++;outcome='ordinary';break;}
        if(result.deferred){
          uvStageStats.gpuUploadBudgetDeferrals++;
          progressAt=performance.now(); // No pending driver scope; never count admission as a timeout.
          yield {checkpoint:'jigsaw: shared GPU budget',nextFrame:true};
          continue;
        }
        if(result.waiting){
          uvStageStats.gpuUploadWaitFrames++;
          if(performance.now()-progressAt>=UV_GPU_WAIT_MAX_MS){
            uvStageStats.gpuUploadTimeouts++;outcome='rejected';break;
          }
        }else{
          progressAt=performance.now();
          if(result.bytes>0){
            uvStageStats.gpuUploadSteps++;uvStageStats.gpuUploadBytes+=result.bytes;
            uvStageStats.gpuUploadStepBytesPeak=Math.max(uvStageStats.gpuUploadStepBytesPeak,result.bytes);
          }
          if(result.done){uvStageStats.gpuUploadCompleted++;outcome='ready';break;}
        }
        yield {checkpoint:result.waiting?'jigsaw: GPU error scope':'jigsaw: GPU attribute upload',nextFrame:true};
      }
    }catch(error){
      uvStageStats.gpuUploadErrors++;outcome='rejected';
      console.warn('[terrain jigsaw] staged GPU upload failed',error);
    }finally{
      if(registered&&outcome!=='ready'){
        if(outcome==='cancelled')uvStageStats.gpuUploadCancelled++;
        try{geometry.dispose();} // Release detached native registration before any CPU fallback publication.
        catch(error){
          uvStageStats.gpuUploadCleanupErrors++;
          if(outcome==='ordinary')outcome='rejected'; // Unknown native ownership: keep the drawable original instead.
          console.warn('[terrain jigsaw] detached GPU cleanup failed',error);
        }
      }
    }
    return outcome;
  }

  function* bakeMeshSteps(mesh,options={},paced=false) {
    let work=0;
    if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || !mesh.geometry) return null;
    if (mesh.userData?.terrainJigsawBaked && !options.force) return mesh.userData.terrainJigsawStats || null;
    const analysis=yield* analyzeGeometry(mesh,paced);if(!analysis||!analysis.components.length)return null;
    const edgePx=Math.max(0,Number(options.edgePx ?? DEFAULT_EDGE_PX));
    const edgeWorldWidth=Math.max(0.01,Number(options.edgeWorldWidth ?? DEFAULT_EDGE_WORLD));
    const componentUv=new Map();
    const wallByMaterial=new Map();

    for(const comp of analysis.components){
      const data=yield* componentData(analysis,comp,{edgeWorldWidth},paced);
      const mat=materialAt(mesh,comp.materialIndex),size=imageSize(mat?.map);
      const fracU=Math.min(0.24,edgePx/Math.max(1,size.width));
      const fracV=Math.min(0.24,edgePx/Math.max(1,size.height));
      if(data.wallLike){if(paced)yield 'jigsaw: wall solve boundary';yield* wallUvs(data,fracU,fracV,paced);}
      else yield* planarUvs(data,fracU,fracV,paced);
      const byKey=new Map();for(const v of data.vertices){byKey.set(v.key,[v.u,v.v]);if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: UV lookup';}
      componentUv.set(comp.id,{wrapU:!!data.wrapU,byKey}); // Retain final coordinates only, not the entire solved adjacency graph.
      if(data.wallLike)wallByMaterial.set(comp.materialIndex,true);
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: islands finished';
    }

    const source=analysis.geometry;
    const attrs=source.attributes;
    const attrEntries=Object.entries(attrs); // Hoisted: the per-vertex loop below used to rebuild this list for every emitted vertex.
    const outAttrs={};for(const [name]of attrEntries)outAttrs[name]=[];
    const outIndex=[];const remap=new Map();const vertexCount=analysis.position.count;
    let eligibleTriangles=0; // Avoid a final full-array filter after output construction.
    for(const tri of analysis.triangles){
      if(tri.component>=0)eligibleTriangles++;
      let wrapShift=[0,0,0];
      if(tri.component>=0){
        const cu=componentUv.get(tri.component),vals=[tri.ia,tri.ib,tri.ic].map(vi=>cu.byKey.get(analysis.pKeys[vi])?.[0]??0);
        if(cu.wrapU&&Math.max(...vals)-Math.min(...vals)>0.5)wrapShift=vals.map(u=>u<0.5?1:0);
      }
      const vis=[tri.ia,tri.ib,tri.ic];
      for(let k=0;k<3;k++){
        // Numeric form of the old `${cid}:${vi}:${wrapShift}` key (cid >= -1,
        // vi < vertexCount, wrapShift is 0/1), so it stays one-to-one.
        const vi=vis[k], cid=tri.component, key=((cid+1)*vertexCount+vi)*2+wrapShift[k];
        let ni=remap.get(key);
        if(ni===undefined){
          ni=remap.size;remap.set(key,ni);
          for(const [name,a]of attrEntries){
            const out=outAttrs[name],src=a.array,size=a.itemSize,base=vi*size;
            for(let c=0;c<size;c++)out.push(src[base+c]);
          }
          if(cid>=0){
            const cu=componentUv.get(cid),pair=cu.byKey.get(analysis.pKeys[vi]);
            const arr=outAttrs.uv,base=ni*2;arr[base]=(pair?.[0]??0)+wrapShift[k];arr[base+1]=pair?.[1]??0;
          }
        }
        outIndex.push(ni);
      }
      if(paced&&++work%UV_SLICE_OPS===0)yield 'jigsaw: remap triangle attributes';
    }

    const verticesAfter=remap.size,islands=analysis.components.length,verticesBefore=analysis.position.count; // Scalar statistics survive after scratch is released.
    remap.clear();componentUv.clear();analysis.triangles.length=0;analysis.components.length=0;analysis.pKeys=null;
    if(paced)yield 'jigsaw: output buffer allocation';
    const next=new THREE.BufferGeometry(),sliceOutput=paced&&finalizationSlicingEnabled; // A/B selection is fixed for this output phase.
    for(const [name,a]of Object.entries(attrs)){
      const Ctor=a.array.constructor,arr=yield* fillOutputArray(Ctor,outAttrs[name],sliceOutput);
      next.setAttribute(name,new THREE.BufferAttribute(arr,a.itemSize,a.normalized));
      delete outAttrs[name]; // Release JS-array scratch after its typed buffer is constructed.
      if(paced)yield 'jigsaw: output attribute';
    }
    const IndexCtor=verticesAfter>65535?Uint32Array:Uint16Array;
    const indices=yield* fillOutputArray(IndexCtor,outIndex,sliceOutput);next.setIndex(new THREE.BufferAttribute(indices,1));
    outIndex.length=0; // No remapping scratch is needed during bounds/publication checkpoints.
    for(const g of source.groups||[])next.addGroup(g.start,g.count,g.materialIndex);
    next.setDrawRange(source.drawRange?.start??0,source.drawRange?.count??Infinity);
    next.userData=Object.assign({},source.userData,{terrainJigsawBaked:true});
    if(paced)yield 'jigsaw: output bounds';
    yield* computeOutputBounds(next,sliceOutput);
    if(paced)yield 'jigsaw: publish buffers';

    const uploadResult=paced?yield* prepareStreamedUvUpload(mesh,next):'ordinary'; // Arrival/editor/synchronous rebuilds never wait.
    if(uploadResult==='rejected')return null; // Source stays visible and retains its original material and geometry.
    try {
      const mats=Array.isArray(mesh.material)?mesh.material.slice():[mesh.material];
      for(let i=0;i<mats.length;i++)if(materialEligible(mats[i]))mats[i]=cloneJigsawMaterial(mats[i],!!wallByMaterial.get(i), options.shareChunkTexture === true, mesh.userData?.hobunjiFarmTile === true || mesh.userData?.terrainJigsawShareMaterial === true);
      const oldGeo=mesh.geometry;mesh.geometry=next;mesh.material=Array.isArray(mesh.material)?mats:mats[0];
      mesh.userData.terrainGeometryRevision=(Number(mesh.userData.terrainGeometryRevision)||0)+1;
      if(options.disposeSource!==false){try{oldGeo.dispose?.();}catch(_){}}
      const stats={islands,triangles:eligibleTriangles,verticesBefore,verticesAfter,edgePx,edgeWorldWidth};
      mesh.userData=Object.assign({},mesh.userData,{terrainJigsawBaked:true,terrainJigsawStats:stats});
      jigsawMeshesBaked++;jigsawIslandsBaked+=stats.islands;jigsawTrianglesBaked+=stats.triangles;
      return stats;
    }finally{
      if(uploadResult==='ready'&&mesh.geometry!==next)next.dispose(); // Release completed GPU output if publication throws before ownership transfer.
    }
  }

  function bakeMesh(mesh,options={}) {
    const steps=bakeMeshSteps(mesh,options); // Same implementation, no cooperative yields for immediate callers.
    let result;do{result=steps.next();}while(!result.done);
    return result.value;
  }

  function captureUvInputs(mesh) {
    const geometry=mesh?.geometry,material=mesh?.material,map=material?.map,parent=mesh?.parent;
    const size=imageSize(map),image=map?.image||map?.source?.data; // The existing solver also supports pending textures and ordinary non-grass mapped chunk surfaces.
    if(!stagedUvEnabled||!parent?.userData?.wildernessChunk||!parent.parent?.isScene||!mesh.userData?.wildernessChunkOwnsGeometry||
      mesh.userData.terrainJigsawBaked||mesh.userData.terrainJigsawIgnore||mesh.userData.naturalSurface||mesh.userData.naturalSurfaceCliffSlot!=null||
      mesh.userData.cameraObstacle||isGeometryOwner(mesh)||Array.isArray(material)||!materialEligible(material)||material.userData?.naturalSurface||
      triangleCount(geometry)<UV_SLICE_OPS||!geometry?.attributes?.position||!geometry.attributes.uv)return null;
    const entries=Object.entries(geometry.attributes); // Certify every copied input, not just position.
    if(entries.some(([,a])=>!a.array||a.isInterleavedBufferAttribute||!Number.isSafeInteger(a.version)))return null;
    const index=geometry.index;
    if(index&&!Number.isSafeInteger(index.version))return null;
    const fields=a=>[a,a.array,a.version,a.count,a.itemSize,a.normalized]; // Captures buffer identity and mutation epochs.
    return {geometry,material,map,parent,scene:parent.parent,attrs:entries.map(([k,a])=>[k,fields(a)]),index:index?fields(index):null,
      groups:geometry.groups.map(g=>[g.start,g.count,g.materialIndex]),start:geometry.drawRange.start,count:geometry.drawRange.count,version:material.version,mapVersion:map.version,
      source:map.source,sourceVersion:map.source?.version,image,width:size.width,height:size.height,textureStatus:material.userData?.hobunjiTerrainTextureStatus,revision:mesh.userData.terrainGeometryRevision};
  }

  function uvInputsMatch(mesh,c) {
    const g=mesh.geometry,m=mesh.material,size=imageSize(m?.map);
    const same=(a,v)=>!!a&&a===v[0]&&a.array===v[1]&&a.version===v[2]&&a.count===v[3]&&a.itemSize===v[4]&&a.normalized===v[5]; // No per-attribute allocation at checkpoints.
    return stagedUvEnabled&&mesh.parent===c.parent&&c.parent.parent===c.scene&&c.parent.userData?.wildernessChunk&&mesh.userData?.wildernessChunkOwnsGeometry&&g===c.geometry&&m===c.material&&m.map===c.map&&m.version===c.version&&
      m.map.version===c.mapVersion&&m.map.source===c.source&&m.map.source?.version===c.sourceVersion&&(m.map.image||m.map.source?.data)===c.image&&size.width===c.width&&size.height===c.height&&materialEligible(m)&&
      m.userData?.hobunjiTerrainTextureStatus===c.textureStatus&&!m.userData?.naturalSurface&&!mesh.userData?.naturalSurface&&
      !mesh.userData?.terrainJigsawIgnore&&!mesh.userData?.terrainJigsawBaked&&!mesh.userData?.cameraObstacle&&!isGeometryOwner(mesh)&&
      mesh.userData?.naturalSurfaceCliffSlot==null&&mesh.userData.terrainGeometryRevision===c.revision&&
      Object.keys(g.attributes).length===c.attrs.length&&c.attrs.every(([k,a])=>same(g.attributes[k],a))&&
      (c.index?same(g.index,c.index):!g.index)&&g.groups.length===c.groups.length&&c.groups.every((v,i)=>{const x=g.groups[i];return x.start===v[0]&&x.count===v[1]&&x.materialIndex===v[2];})&&g.drawRange.start===c.start&&g.drawRange.count===c.count;
  }

  function* bakeMeshStaged(mesh,options={}) {
    let c=captureUvInputs(mesh);
    if(!c||options.force){
      uvStageStats.immediateFallbacks++; // Include initial admission failures, not just unstable in-flight jobs.
      return bakeMeshManually(mesh,options);
    }
    preparationStats.manualJigsawCalls++;
    uvStageStats.started++;
    let steps=null,finished=false,retries=0; // Bounded retries preserve eventual progress for continuously changing sources.
    const initialParent=c.parent,initialScene=c.scene; // Reparenting never transfers a job to another chunk/scene.
    let disposed=false,detached=false;
    const onDispose=()=>{disposed=true;};
    const onDetach=()=>{detached=true;};
    mesh.addEventListener('removed',onDetach);initialParent.addEventListener('removed',onDetach);
    try{
      for(;;){
        disposed=false;c.geometry.addEventListener('dispose',onDispose);
        steps=bakeMeshSteps(mesh,options,true);
        try{
          for(;;){
            if(disposed||detached||mesh.parent!==initialParent||initialParent.parent!==initialScene)return null;
            if(!uvInputsMatch(mesh,c))break;
            const step=steps.next();
            if(step.done){
              finished=true;uvStageStats.completed++;
              if(step.value)window.NaturalSurfaceStretchPostJigsaw?.inspectMesh(mesh);
              return step.value;
            }
            uvStageStats.checkpoints++;
            yield step.value; // Existing streaming scheduler owns the frame budget.
          }
        }finally{
          c.geometry.removeEventListener('dispose',onDispose);
          steps.return();steps=null;
        }
        if(mesh.userData.terrainJigsawBaked){finished=true;return mesh.userData.terrainJigsawStats||null;}
        if(mesh.userData.terrainJigsawIgnore||mesh.userData.naturalSurface||mesh.material?.userData?.naturalSurface||mesh.userData.naturalSurfaceCliffSlot!=null||mesh.userData.cameraObstacle||!mesh.userData.wildernessChunkOwnsGeometry){
          // A newly authoritative surface must not be overwritten or marked chunk-owned by a stale grass job.
          uvStageStats.ownershipChanges++;finished=true;return null;
        }
        uvStageStats.restarted++;
        const next=captureUvInputs(mesh); // Late geometry owners now take the immediate path.
        if(next&&retries++<2){c=next;continue;} // Next generator checkpoint returns to the existing budget.
        // Preserve the immediate compatibility path for unsupported inputs, explicit A/B off,
        // or repeatedly changing inputs. Never publish the abandoned scratch.
        uvStageStats.immediateFallbacks++;finished=true;
        const result=bakeMesh(mesh,options);
        if(result)window.NaturalSurfaceStretchPostJigsaw?.inspectMesh(mesh);
        return result;
      }
    }finally{
      mesh.removeEventListener('removed',onDetach);initialParent.removeEventListener('removed',onDetach);
      if(!finished)uvStageStats.cancelled++;
    }
  }

  function isLikelyTerrainMesh(mesh) {
    if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh) return false;
    if (mesh.userData?.terrainJigsawBaked || mesh.userData?.terrainJigsawIgnore || mesh.userData?.terrainRenderChunkSource || mesh.userData?.terrainRenderChunk) return false;
    if (!mesh.parent?.isScene) return false;
    const g=mesh.geometry;if(!g?.attributes?.position||!g?.attributes?.uv||triangleCount(g)<2)return false;
    const mats=Array.isArray(mesh.material)?mesh.material:[mesh.material];if(!mats.some(materialEligible))return false;
    const name=String(mesh.name||'').toLowerCase();
    if(/water|billboard|sprite|avatar|player|npc|creature|foliage|tree|shrub|building|house|furniture/.test(name))return false;
    if(hasLayer(mesh,MATERIAL_ID_LAYER)||Array.isArray(mesh.material)||mesh.userData?.cameraObstacle||/terrain|ground|floor|border|cliff|mesa|ramp|rock/.test(name))return true;
    if(!g.boundingBox)g.computeBoundingBox();const b=g.boundingBox;if(!b)return false;
    const sx=b.max.x-b.min.x,sz=b.max.z-b.min.z;
    return Math.max(sx,sz)>=6 && triangleCount(g)>=16;
  }

  function scanJigsawScene(scene, now=performance.now()) {
    if(!scene?.isScene||scene.userData?.terrainJigsawDisableAuto)return 0;
    const last=lastJigsawScanAt.get(scene)??-Infinity;if(now-last<SCAN_INTERVAL_MS)return 0;lastJigsawScanAt.set(scene,now);
    let made=0;for(const mesh of scene.children.slice())if(isLikelyTerrainMesh(mesh)){const s=bakeMesh(mesh);if(s)made++;}
    if(made){const msg=`[terrain-jigsaw] baked ${made} terrain mesh(es), ${jigsawIslandsBaked} connected surface island(s) total`;if(typeof window.__farmLog==='function')window.__farmLog(msg,'render');else console.debug(msg);}
    return made;
  }

  function isEligibleTerrainMesh(mesh) {
    if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh) return false;
    if (mesh.userData?.terrainRenderChunkSource || mesh.userData?.terrainRenderChunk) return false;
    const explicit = mesh.userData?.terrainRenderChunkEligible === true;
    if (!mesh.parent?.isScene || (!mesh.receiveShadow && !explicit)) return false; // An explicit opt-in (bedrock) need not receive shadows.
    // Floors opt in via the terrain material-ID layer; huge single-material
    // meshes outside it (border terrain, wilderness bedrock) opt in explicitly.
    if (!hasLayer(mesh, MATERIAL_ID_LAYER) && !explicit) return false;
    const position = mesh.geometry?.attributes?.position;
    if (!position || position.isInterleavedBufferAttribute || !position.array) return false;
    if (Array.isArray(mesh.material) || mesh.geometry.groups?.length > 1) return false;
    return triangleCount(mesh.geometry) >= MIN_SOURCE_TRIANGLES;
  }

  function bucketKey(gx,gz){return`${gx},${gz}`;}
  function getOrCreateBucket(buckets,gx,gz){const key=bucketKey(gx,gz);let b=buckets.get(key);if(b)return b;b={key,gx,gz,count:0,start:0,write:0,minX:Infinity,minY:Infinity,minZ:Infinity,maxX:-Infinity,maxY:-Infinity,maxZ:-Infinity};buckets.set(key,b);return b;}
  function expandBounds(b,x,y,z){if(x<b.minX)b.minX=x;if(x>b.maxX)b.maxX=x;if(y<b.minY)b.minY=y;if(y>b.maxY)b.maxY=y;if(z<b.minZ)b.minZ=z;if(z>b.maxZ)b.maxZ=z;}

  function* spatialPlanSteps(geometry) {
    const position=geometry.attributes.position,p=position.array,stride=position.itemSize,sourceIndex=geometry.index||null;
    const elementCount=Math.floor((sourceIndex?.count??position.count)/3)*3,buckets=new Map();
    const byId=[]; // Stable discovery order, independent of the final spatial sort.
    let triangleBuckets=null; // Allocate only on the second distinct cell; all first-cell IDs are implicitly zero.
    const vertex=(vi,c)=>p[vi*stride+c];
    for(let i=0;i<elementCount;i+=3){
      const ia=sourceIndexAt(sourceIndex,i),ib=sourceIndexAt(sourceIndex,i+1),ic=sourceIndexAt(sourceIndex,i+2);
      const ax=vertex(ia,0),ay=vertex(ia,1),az=vertex(ia,2),bx=vertex(ib,0),by=vertex(ib,1),bz=vertex(ib,2),cx=vertex(ic,0),cy=vertex(ic,1),cz=vertex(ic,2);
      const b=getOrCreateBucket(buckets,Math.floor(((ax+bx+cx)/3)/CHUNK_WORLD),Math.floor(((az+bz+cz)/3)/CHUNK_WORLD));
      if(b.id===undefined){
        if(byId.length>=MAX_SPATIAL_BUCKETS){rejectedTooManyBuckets++;yield ((i/3)%RUNTIME_BLOCK)+1;return null;}
        b.id=byId.length;byId.push(b);
        if(b.id===1){
          triangleBuckets=new Uint16Array(elementCount/3);
          preparationStats.spatialBucketScratchAllocations++;
          preparationStats.spatialBucketScratchBytesPeak=Math.max(preparationStats.spatialBucketScratchBytesPeak,triangleBuckets.byteLength);
        }
      }
      if(b.id!==0)triangleBuckets[i/3]=b.id; // Fresh typed arrays already contain every first-cell assignment.
      b.count+=3;expandBounds(b,ax,ay,az);expandBounds(b,bx,by,bz);expandBounds(b,cx,cy,cz);
      if ((i/3+1)%RUNTIME_BLOCK===0 || i+3===elementCount) yield ((i/3)%RUNTIME_BLOCK)+1; // Bound centroid and bounds work.
    }
    if(byId.length<2){rejectedTooFewBuckets++;return null;}
    const ordered=byId.slice().sort((a,b)=>(a.gz-b.gz)||(a.gx-b.gx));
    let cursor=0;for(const b of ordered){b.start=cursor;b.write=cursor;cursor+=b.count;}
    const SourceArray=sourceIndex?.array?.constructor||(position.count>65535?Uint32Array:Uint16Array),reordered=new SourceArray(elementCount);
    for(let i=0;i<elementCount;i+=3){
      const b=byId[triangleBuckets[i/3]]; // Reuse exactly the first-pass assignment, including negative cell boundaries.
      let w=b.write;reordered[w++]=sourceIndexAt(sourceIndex,i);reordered[w++]=sourceIndexAt(sourceIndex,i+1);reordered[w++]=sourceIndexAt(sourceIndex,i+2);b.write=w;
      if ((i/3+1)%RUNTIME_BLOCK===0 || i+3===elementCount) yield ((i/3)%RUNTIME_BLOCK)+1; // Bound index reorder work too.
    }
    preparationStats.spatialCentroidRecomputationsAvoided+=elementCount/3;
    return{buckets:ordered,reordered,sourceIndex};
  }

  function spatialPlan(geometry) {
    const steps=spatialPlanSteps(geometry); // Entry, owner and editor paths use exactly the same algorithm synchronously.
    let result;
    do { result=steps.next(); } while(!result.done);
    return result.value;
  }

  // Failed plans depend only on local triangle positions and topology, not on
  // the camera, world transform, UVs or material. Real Three BufferAttributes
  // increment version on needsUpdate; producers with raw unversioned edits
  // must invalidate explicitly. Legacy unversioned attributes never cache.
  function captureSpatialInputs(mesh) {
    const geometry=mesh.geometry, position=geometry.attributes.position,index=geometry.index||null;
    if(!Number.isSafeInteger(position.version)||index&&!Number.isSafeInteger(index.version))return null;
    return {geometry,revision:Number(mesh.userData?.terrainGeometryRevision)||0,
      position,positionArray:position.array,positionVersion:position.version,positionCount:position.count,positionStride:position.itemSize,
      index,indexArray:index?.array,indexVersion:index?.version,indexCount:index?.count}; // Shared rejection and in-flight input certificate.
  }

  function spatialInputsMatch(mesh,c) {
    const geometry=mesh.geometry,p=geometry?.attributes?.position,i=geometry?.index||null;
    return !!c && geometry===c.geometry && p===c.position && p.array===c.positionArray &&
      p.version===c.positionVersion && p.count===c.positionCount && p.itemSize===c.positionStride &&
      i===c.index && i?.array===c.indexArray && i?.version===c.indexVersion && i?.count===c.indexCount &&
      (Number(mesh.userData?.terrainGeometryRevision)||0)===c.revision;
  }

  function rejectedPlanStillValid(mesh) {
    const previous=rejectedSpatialPlans.get(mesh.geometry);
    if(!previous)return false;
    if(spatialInputsMatch(mesh,previous)){
      preparationStats.spatialPlanRejectedCacheHits++;return true;
    }
    rejectedSpatialPlans.delete(mesh.geometry);
    preparationStats.spatialPlanRejectedInvalidations++;
    return false;
  }

  function rememberRejectedPlan(mesh,certificate) {
    if(certificate&&spatialInputsMatch(mesh,certificate)){
      rejectedSpatialPlans.set(mesh.geometry,certificate);
      preparationStats.spatialPlanRejectedCached++;
    }
  }

  function spatialPlanForMesh(mesh) {
    if(rejectedPlanStillValid(mesh))return null;
    const certificate=captureSpatialInputs(mesh);
    preparationStats.spatialPlanAttempts++;
    const plan=spatialPlan(mesh.geometry);
    if(!plan)rememberRejectedPlan(mesh,certificate);
    return plan;
  }

  function detachRuntimeJob(job) {
    if(runtimeJob===job)runtimeJob=null;
    job.mesh.removeEventListener('removed',job.cancel);
    job.certificate.geometry.removeEventListener('dispose',job.cancel);
  }

  function cancelRuntimeJob() {
    const job=runtimeJob; // Release partial buffers and the scene reference immediately.
    if(!job)return;
    detachRuntimeJob(job);
    job.steps.return();
    lastChunkScanAt.delete(job.scene); // The next render can reconsider changed inputs or a cancelled scene.
    preparationStats.runtimeCancelled++;
  }

  function invalidateSpatialPlan(mesh) {
    if(runtimeJob?.mesh===mesh)cancelRuntimeJob();
    if(mesh?.geometry){failedRuntimePlans.delete(mesh.geometry);if(rejectedSpatialPlans.delete(mesh.geometry))preparationStats.spatialPlanRejectedInvalidations++;}
  }

  function runtimeEligible(mesh) {
    // Explicitly opted-in render roots only; callback owners, unbaked textured
    // surfaces and unversioned extensions keep their immediate legacy path.
    return isEligibleTerrainMesh(mesh) && mesh.userData?.terrainRenderChunkEligible===true &&
      !isGeometryOwner(mesh) && (mesh.userData.terrainJigsawIgnore || mesh.userData.terrainJigsawBaked || !mesh.material?.map) &&
      !mesh.userData.naturalSurface && !mesh.material?.userData?.naturalSurface &&
      !mesh.userData.cameraObstacle && mesh.userData.naturalSurfaceCliffSlot==null && !mesh.geometry.attributes.position.isInterleavedBufferAttribute;
  }

  function startRuntimeJob(scene,mesh) {
    if(rejectedPlanStillValid(mesh))return;
    const certificate=captureSpatialInputs(mesh);
    if(!certificate)return;
    const failed=failedRuntimePlans.get(mesh.geometry);
    if(failed&&spatialInputsMatch(mesh,failed))return;
    const job={scene,mesh,certificate,steps:null,cancel:null,wrapperAttributes:null}; // Listeners release the job even if there is no next render.
    job.steps=runtimePlanSteps(job);
    job.cancel=()=>{if(runtimeJob===job)cancelRuntimeJob();};
    runtimeJob=job;
    mesh.addEventListener('removed',job.cancel);
    mesh.geometry.addEventListener('dispose',job.cancel);
    preparationStats.runtimeJobs++;
    preparationStats.spatialPlanAttempts++;
  }

  function runtimeJobValid(scene) {
    const job=runtimeJob;
    return !!job && job.scene===scene && job.mesh.parent===scene &&
      runtimeEligible(job.mesh) && spatialInputsMatch(job.mesh,job.certificate)&&wrapperInputsMatch(job);
  }

  function advanceRuntimeJob(scene) {
    if(!runtimeJob)return 0;
    if(!runtimeJobValid(scene)){cancelRuntimeJob();return 0;}
    if(window.HobunjiRenderer?.claimRenderPreparation?.('terrain')===false){preparationStats.runtimeBudgetDeferrals++;return 0;}
    const job=runtimeJob,started=performance.now(); // Same clock used by the render scanner.
    let work=0,wrappers=0;
    try {
      let result;
      do {
        result=job.steps.next();
        if(!result.done){if(result.value<0)wrappers-=result.value;else work+=result.value;}
      } while(!result.done && work<=RUNTIME_TRIANGLES_PER_FRAME-RUNTIME_BLOCK && wrappers<=WRAPPERS_PER_FRAME-WRAPPER_BLOCK && performance.now()-started<RUNTIME_MS_PER_FRAME);
      if(!result.done)return 0;
      if(!runtimeJobValid(scene)){cancelRuntimeJob();return 0;}
      if(!result.value){detachRuntimeJob(job);rememberRejectedPlan(job.mesh,job.certificate);return 0;}
      const publishStart=performance.now();
      const count=publishRuntimePlan(job,result.value.plan,result.value.prepared); // Keep cancellation listeners armed until the atomic commit succeeds.
      detachRuntimeJob(job);
      preparationStats.runtimePublishMsMax=Math.max(preparationStats.runtimePublishMsMax,performance.now()-publishStart);
      preparationStats.runtimeCompleted++;
      return count;
    } catch(error) {
      const stale=error===STALE_RUNTIME_PUBLICATION;
      if(runtimeJob===job)cancelRuntimeJob();
      if(stale)return 0; // A newer source must be reconsidered, not cached as a failed spatial plan.
      if(spatialInputsMatch(job.mesh,job.certificate))failedRuntimePlans.set(job.mesh.geometry,job.certificate);
      preparationStats.runtimeErrors++;
      console.warn('[terrain runtime] spatial preparation failed',error);
      return 0;
    } finally {
      preparationStats.runtimeSteps++;
      preparationStats.runtimeTriangles+=work;
      preparationStats.runtimeWrappers+=wrappers;
      preparationStats.runtimeWrappersPeak=Math.max(preparationStats.runtimeWrappersPeak,wrappers);
      preparationStats.runtimeTrianglesPeak=Math.max(preparationStats.runtimeTrianglesPeak,work);
      preparationStats.runtimeStepMsMax=Math.max(preparationStats.runtimeStepMsMax,performance.now()-started);
    }
  }

  function setRuntimeSlicingEnabled(value) {
    const next=value!==false;
    if(next!==runtimeSlicingEnabled){cancelRuntimeJob();failedRuntimePlans=new WeakMap();runtimeSlicingEnabled=next;}
    return runtimeSlicingEnabled;
  }

  function setFinalizationSlicingEnabled(value) {
    const next=value!==false;
    if(next!==finalizationSlicingEnabled){cancelRuntimeJob();failedRuntimePlans=new WeakMap();finalizationSlicingEnabled=next;}
    return finalizationSlicingEnabled;
  }

  function wrapperInputsMatch(job) {
    const a=job.wrapperAttributes,g=job.mesh.geometry;
    if(!a)return true;
    return Object.keys(g.attributes).length===a.length&&a.every(([k,v])=>g.attributes[k]===v)&&
      g.morphTargetsRelative===job.wrapperMorphRelative&&Object.keys(g.morphAttributes||{}).length===0; // Staged wrappers share the source attributes; a replaced attribute cancels the job.
  }

  function* runtimePlanSteps(job) {
    const plan=yield* spatialPlanSteps(job.certificate.geometry);
    if(!plan)return null;
    const mesh=job.mesh,source=job.certificate.geometry;
    if(!finalizationSlicingEnabled||Object.keys(source.morphAttributes||{}).length)return {plan,prepared:null};
    job.wrapperAttributes=Object.entries(source.attributes); // Immutable attribute identities, not duplicated vertex data.
    job.wrapperMorphRelative=source.morphTargetsRelative;
    const index=plan.sourceIndex||new THREE.BufferAttribute(plan.reordered,1),chunks=[];
    for(let i=0;i<plan.buckets.length;i++){
      chunks.push(new THREE.Mesh(wrapperGeometry(source,index,plan.buckets[i],false),mesh.material));
      if((i+1)%WRAPPER_BLOCK===0||i+1===plan.buckets.length)yield -(i%WRAPPER_BLOCK+1); // Negative work units count detached wrappers, not triangles.
    }
    return {plan,prepared:{index,chunks}};
  }

  function boundsForBucket(b){const box=new THREE.Box3(new THREE.Vector3(b.minX,b.minY,b.minZ),new THREE.Vector3(b.maxX,b.maxY,b.maxZ)),center=box.getCenter(new THREE.Vector3()),dx=b.maxX-b.minX,dy=b.maxY-b.minY,dz=b.maxZ-b.minZ;return{box,sphere:new THREE.Sphere(center,.5*Math.sqrt(dx*dx+dy*dy+dz*dz))};}
  function wrapperGeometry(source,sharedIndex,bucket,reuse){const g=reuse?source:new THREE.BufferGeometry();if(!reuse){for(const[name,a]of Object.entries(source.attributes||{}))g.setAttribute(name,a);for(const[name,a]of Object.entries(source.morphAttributes||{}))g.morphAttributes[name]=a;g.morphTargetsRelative=!!source.morphTargetsRelative;}g.setIndex(sharedIndex);g.setDrawRange(bucket.start,bucket.count);const b=boundsForBucket(bucket);g.boundingBox=b.box;g.boundingSphere=b.sphere;return g;}
  function configureChunkMesh(c,source,b,index){c.material=source.material;c.name=`${source.name||'zone_floor'}__spatial_chunk_${b.gx}_${b.gz}`;c.matrixAutoUpdate=false; // Identity local transform: source parent owns every terrain movement.
    c.layers.mask=source.layers.mask;c.castShadow=source.castShadow;c.receiveShadow=source.receiveShadow;c.frustumCulled=true;c.renderOrder=source.renderOrder;c.visible=source.visible;c.onBeforeRender=source.onBeforeRender;c.onAfterRender=source.onAfterRender;c.customDepthMaterial=source.customDepthMaterial;c.customDistanceMaterial=source.customDistanceMaterial;c.userData=Object.assign({},source.userData,{terrainRenderChunk:true,terrainRenderChunkIndex:index,terrainRenderChunkCellX:b.gx,terrainRenderChunkCellZ:b.gz});return c;}
  function makeChunkMesh(source,g,b,index){return configureChunkMesh(new THREE.Mesh(g,source.material),source,b,index);}
  function chunkMesh(mesh){const plan=spatialPlanForMesh(mesh);return plan?publishSpatialPlan(mesh,plan):0;}
  function publishSpatialPlan(mesh,plan){const source=mesh.geometry,total=triangleCount(source);let sharedIndex;if(plan.sourceIndex){plan.sourceIndex.array.set(plan.reordered);plan.sourceIndex.needsUpdate=true;sharedIndex=plan.sourceIndex;}else sharedIndex=new THREE.BufferAttribute(plan.reordered,1);const chunks=[];for(let i=0;i<plan.buckets.length;i++)chunks.push(makeChunkMesh(mesh,wrapperGeometry(source,sharedIndex,plan.buckets[i],i===0),plan.buckets[i],i));mesh.geometry=new THREE.BufferGeometry();mesh.userData=Object.assign({},mesh.userData,{terrainRenderChunkSource:true,terrainRenderChunkCount:chunks.length,terrainRenderChunkTriangles:total,terrainRenderChunkWorldSize:CHUNK_WORLD,terrainRenderChunkCoordinateUnits:'tiles',terrainGeometryRevision:(Number(mesh.userData.terrainGeometryRevision)||0)+1});for(const c of chunks)mesh.add(c);sourceMeshesChunked++;chunksCreated+=chunks.length;sourceTrianglesChunked+=total;return chunks.length;}
  function publishRuntimePlan(job,plan,prepared) {
    const mesh=job.mesh,source=job.certificate.geometry,total=triangleCount(source);
    const index=prepared?.index||plan.sourceIndex||new THREE.BufferAttribute(plan.reordered,1);
    const chunks=prepared?.chunks||plan.buckets.map((b,i)=>makeChunkMesh(mesh,wrapperGeometry(source,index,b,false),b,i));
    // Render properties can change while detached construction spans frames. Capture the current root properties at commit.
    if(prepared)for(let i=0;i<chunks.length;i++)configureChunkMesh(chunks[i],mesh,plan.buckets[i],i);
    const empty=new THREE.BufferGeometry();
    const data=Object.assign({},mesh.userData,{terrainRenderChunkSource:true,terrainRenderChunkCount:chunks.length,terrainRenderChunkTriangles:total,terrainRenderChunkWorldSize:CHUNK_WORLD,terrainRenderChunkCoordinateUnits:'tiles',terrainGeometryRevision:(Number(mesh.userData.terrainGeometryRevision)||0)+1});
    try {
      // All attachment hooks run before the shared index, original bounds or root are changed.
      // Capture all shared attributes even for the immediate-wrapper fallback.
      const attributes=Object.entries(source.attributes),morphs=Object.entries(source.morphAttributes||{}),relative=source.morphTargetsRelative;
      const sameAttributes=g=>Object.keys(g.attributes).length===attributes.length&&attributes.every(([k,a])=>g.attributes[k]===a)&&Object.keys(g.morphAttributes||{}).length===morphs.length&&morphs.every(([k,a])=>g.morphAttributes[k]===a)&&g.morphTargetsRelative===relative;
      const material=mesh.material,order=mesh.renderOrder,visible=mesh.visible,layers=mesh.layers.mask,cast=mesh.castShadow,receive=mesh.receiveShadow,before=mesh.onBeforeRender,after=mesh.onAfterRender,depth=mesh.customDepthMaterial,distance=mesh.customDistanceMaterial;
      for(const c of chunks){
        if(runtimeJob!==job)throw STALE_RUNTIME_PUBLICATION;
        mesh.add(c);
      }
      if(runtimeJob!==job||!runtimeJobValid(job.scene)||!sameAttributes(source)||mesh.material!==material||mesh.renderOrder!==order||mesh.visible!==visible||mesh.layers.mask!==layers||mesh.castShadow!==cast||mesh.receiveShadow!==receive||mesh.onBeforeRender!==before||mesh.onAfterRender!==after||mesh.customDepthMaterial!==depth||mesh.customDistanceMaterial!==distance)throw STALE_RUNTIME_PUBLICATION;
      if(chunks.some(c=>c.parent!==mesh||c.geometry.index!==index||!sameAttributes(c.geometry)||c.material!==material))throw Error('Runtime terrain child changed during publication');
    }catch(error){
      for(const c of chunks)if(c.parent===mesh)mesh.remove(c);
      // Unrendered wrappers share source attributes; do not dispose those shared buffers.
      throw error;
    }
    const first=chunks[0].geometry;
    if(plan.sourceIndex){index.array.set(plan.reordered);index.needsUpdate=true;}
    else source.setIndex(index);
    source.setDrawRange(first.drawRange.start,first.drawRange.count);
    source.boundingBox=first.boundingBox;source.boundingSphere=first.boundingSphere;
    chunks[0].geometry=source; // Keep the existing first geometry identity and all shared attributes.
    mesh.geometry=empty;mesh.userData=data;
    sourceMeshesChunked++;chunksCreated+=chunks.length;sourceTrianglesChunked+=total;
    return chunks.length;
  }

  function compactNumber(v){if(v>=1e6)return`${(v/1e6).toFixed(v>=1e7?0:1)}m`;if(v>=1e3)return`${(v/1e3).toFixed(v>=1e4?0:1)}k`;return String(Math.round(v));}

  function scanChunkScene(scene,now=performance.now(),allowRuntime=false,preservePending=false){
    if(!scene?.isScene)return 0;
    const previous=lastChunkScanAt.get(scene);
    if(now-(previous??-Infinity)<SCAN_INTERVAL_MS)return 0;
    lastChunkScanAt.set(scene,now);
    const runtime=allowRuntime&&runtimeSlicingEnabled&&chunkScannedScenes.has(scene);
    chunkScannedScenes.add(scene);
    const candidates=scene.children.filter(isEligibleTerrainMesh);
    let made=0,tris=0,sources=0;
    for(const mesh of candidates){
      if(runtime&&runtimeEligible(mesh)&&captureSpatialInputs(mesh)){
        if(!runtimeJob)startRuntimeJob(scene,mesh);
        else if(runtimeJob.mesh!==mesh)preparationStats.runtimeDeferred++;
        continue;
      }
      if(runtimeJob?.mesh===mesh){if(preservePending&&runtimeJobValid(scene))continue;cancelRuntimeJob();}
      const st=triangleCount(mesh.geometry),count=chunkMesh(mesh);
      if(!count)continue;
      made+=count;tris+=st;sources++;
    }
    if(made){const msg=`[terrain-perf] spatial split ${sources} whole-zone seam mesh(es), ${compactNumber(tris)} tri into ${made} real ${CHUNK_TILES}x${CHUNK_TILES}-tile cell(s) (tile-space)`;if(typeof window.__farmLog==='function')window.__farmLog(msg,'render');else console.debug(msg);}return made;
  }

  function isGeometryOwner(mesh) {
    return typeof mesh?.userData?.onTerrainGeometryReady === 'function';
  }

  function noteGeometryOwner(mesh) {
    const scene = mesh?.parent; // Producer callbacks can be assigned after the mesh is attached.
    if (!scene?.isScene) return;
    const record = geometryOwners.get(scene);
    if (!record) return; // First preparation discovers all existing roots.
    if (isGeometryOwner(mesh)) {
      record.owners.add(mesh);
      record.dirty = true;
    } else {
      record.owners.delete(mesh);
    }
  }

  function noteSceneTopology(scene, parent, method, objects, previousRootCount) {
    if (parent !== scene) return; // Nested mesh/chunk edits do not change the root owner roster.
    if(runtimeJob?.scene===scene&&runtimeJob.mesh.parent!==scene)cancelRuntimeJob(); // Removal or clear invalidates unpublished work even without an owner roster.
    const record = geometryOwners.get(scene);
    if (!record) return;
    if (method === 'add') {
      for (const mesh of objects) if (mesh?.parent === scene && isGeometryOwner(mesh)) {
        record.owners.add(mesh);
        record.dirty = true;
      }
    } else if (method === 'remove') {
      for (const mesh of objects) if (mesh?.parent !== scene) record.owners.delete(mesh);
    } else if (method === 'clear') {
      // Preserve roots added by a synchronous removal listener during clear().
      for (const mesh of record.owners) if (mesh.parent !== scene) record.owners.delete(mesh);
    }
    // An unobserved edit before this ordinary operation must not be hidden by updating the count.
    if (previousRootCount != null && record.rootCount !== previousRootCount) record.needsReconcile = true;
    record.rootCount = scene.children.length;
    preparationStats.geometryOwnerTopologyUpdates++;
  }

  function ownerCandidates(scene, now, forceReconcile) {
    const observed = window.OutlineRenderPerformance?.terrainOwnerTopologyNotifications?.() === true;
    let record = geometryOwners.get(scene);
    // Legacy/editor hosts retain the original full notification scan cadence.
    // Periodic reconciliation also finds unregistered callbacks assigned in place by extensions.
    if (!observed) {
      geometryOwners.delete(scene);
      preparationStats.geometryOwnerRootScans++;
      preparationStats.geometryOwnerRootsVisited += scene.children.length;
      return scene.children;
    }
    if (forceReconcile || !record || record.needsReconcile || record.rootCount !== scene.children.length || now - record.scannedAt >= SCAN_INTERVAL_MS) {
      const owners = new Set(); // Rebuilt only on first use, missed topology, or compatibility reconciliation.
      for (const mesh of scene.children) if (isGeometryOwner(mesh)) owners.add(mesh);
      record = { owners, rootCount: scene.children.length, scannedAt: now, dirty: false };
      geometryOwners.set(scene, record);
      preparationStats.geometryOwnerRootScans++;
      preparationStats.geometryOwnerRootsVisited += scene.children.length;
    } else {
      preparationStats.geometryOwnerCacheHits++;
    }
    record.dirty = false;
    return record.owners;
  }

  function notifyTerrainGeometryReady(scene, now, forceReconcile){
    if(!scene?.isScene)return 0;
    let notified=0;
    const candidates = ownerCandidates(scene, now, forceReconcile);
    for(const mesh of candidates){
      preparationStats.geometryOwnerChecks++;
      if (candidates instanceof Set && mesh.parent !== scene) {
        candidates.delete(mesh); // Fail safe if an extension bypasses the normal attachment API.
        continue;
      }
      const callback=mesh?.userData?.onTerrainGeometryReady;
      if(typeof callback!=='function') {
        if (candidates instanceof Set) candidates.delete(mesh);
        continue;
      }
      notified += publishGeometryOwner(mesh, callback);
    }
    return notified;
  }

  function publishGeometryOwner(mesh, callback) {
    if(typeof callback!=='function')return 0;
    const revision=Number(mesh.userData.terrainGeometryRevision)||0; // Same revision contract for producer and render fallback.
    if(mesh.userData.terrainGeometryReadyRevision===revision)return 0;
    const renderedChunk=mesh.children?.find?.(child=>child.userData?.terrainRenderChunk);
    const geometry=renderedChunk?.geometry || mesh.geometry; // The GPU-facing shared index is authoritative for route apron edits.
    if(!geometry?.index)return 0;
    callback(geometry);
    mesh.userData.terrainGeometryReadyRevision=revision;
    return 1;
  }

  // The local entry runs after all synchronous zone-builder wrappers. Only the
  // explicitly identified route and exterior grass roots are safe here.
  // Natural cliff, streamed, late-textured and remote-only work stays render-owned.
  function prepareGroundRoot(scene, mesh, border = false) {
    const tag = border ? 'hobunjiZoneBorderGrass' : 'wildernessGlobalPathGround'; // Authoritative producer identity.
    if(!scene?.isScene || mesh?.parent!==scene || mesh.userData?.[tag]!==true
      || mesh.userData?.terrainRenderChunkSource || mesh.userData?.terrainRenderChunk) return 0;
    const stat = border ? 'producerBorder' : 'producerGround'; // Separate mobile counters without duplicating preparation logic.
    preparationStats[stat+'Attempts']++;
    const material=mesh.material; // A ready ordinary grass material cannot be awaiting the natural cliff UV microtasks.
    const image=material?.map?.image || material?.map?.source?.data;
    if(scene.userData?.terrainJigsawDisableAuto || !isEligibleTerrainMesh(mesh)
      || Array.isArray(material) || material?.userData?.hobunjiBaseGrassTerrainMaterial!==true
      || material.userData.terrainKey!=='grass' || material.userData.naturalSurface || mesh.userData.naturalSurface
      || mesh.userData.naturalSurfaceCliffSlot!=null || mesh.userData.cameraObstacle
      || (material.userData.hobunjiTerrainTextureStatus && material.userData.hobunjiTerrainTextureStatus!=='ready')
      || !materialEligible(material) || !(Number(image?.naturalWidth || image?.videoWidth || image?.width)>0)
      || !(Number(image?.naturalHeight || image?.videoHeight || image?.height)>0)) {
      preparationStats[stat+'Deferred']++;
      return 0;
    }
    const perf=window.PerfProfiler?.begin(border ? 'terrain producer: zone border grass' : 'terrain producer: zone route ground'); // Outside world-render timing, visible in hitch recordings.
    try {
      if(isLikelyTerrainMesh(mesh)) {
        if(!bakeMesh(mesh)) { preparationStats[stat+'Deferred']++; return 0; }
        preparationStats.jigsawMutations++;
        preparationStats[stat+'Bakes']++;
        pendingSceneRepair.add(scene); // Preserve the old full-scene safety net after all remaining roots have baked.
        window.NaturalSurfaceStretchPostJigsaw?.inspectMesh(mesh);
      }
      const chunks=isEligibleTerrainMesh(mesh)?chunkMesh(mesh):0; // Recheck after the UV repair may have replaced buffers.
      if(!chunks) { preparationStats[stat+'Deferred']++; return 0; }
      preparationStats.chunkMutations+=chunks;
      preparationStats[stat+'Chunks']+=chunks;
      const notices=publishGeometryOwner(mesh,mesh.userData.onTerrainGeometryReady);
      preparationStats[stat+'Notifications']+=notices;
      preparationStats.terrainGeometryNotifications+=notices;
      return chunks;
    } catch(error) {
      preparationStats[stat+'Errors']++;
      console.warn('[terrain producer] '+(border?'border grass':'route ground')+' preparation failed; retaining render fallback',error);
      return 0;
    } finally {
      window.PerfProfiler?.end(perf);
    }
  }

  // Existing local enterZone hook. Enumerate roots only at entry, never on
  // movement frames; no long-lived reference to a removed border is retained.
  function prepareZoneGround(scene, mesh) {
    if (!scene?.isScene) return 0;
    let chunks = prepareGroundRoot(scene, mesh); // Preserve route handoff even if no exterior grass root exists.
    for (const root of scene.children.slice()) {
      if (root !== mesh && root.userData?.hobunjiZoneBorderGrass === true) chunks += prepareGroundRoot(scene, root, true);
    }
    return chunks;
  }

  function bakeMeshManually(mesh, options) {
    preparationStats.manualJigsawCalls++;
    const result = bakeMesh(mesh, options); // Manual callers use the same baker as the automatic scene scan.
    if (result) window.NaturalSurfaceStretchPostJigsaw?.inspectMesh(mesh);
    return result;
  }

  function prepareScene(scene,frame=null) {
    const allowRuntime=!!frame; // Standalone captures never advance a gameplay slice.
    const advance=allowRuntime&&frame.id!==lastRuntimeFrameId;
    if(advance)lastRuntimeFrameId=frame.id;
    const now = performance.now(); // All terrain preparation stages share the same timestamp.
    preparationStats.renderPasses++;
    const jigsawPerf = window.PerfProfiler?.begin('terrain prep: Jigsaw UV scan');
    const baked = scanJigsawScene(scene, now); // Repair authored surfaces before chunks adopt the final buffers.
    window.PerfProfiler?.end(jigsawPerf);
    if (baked || pendingSceneRepair.has(scene)) {
      preparationStats.jigsawMutations += baked;
      const repairPerf = window.PerfProfiler?.begin('terrain prep: natural surface repair');
      window.NaturalSurfaceStretchPostJigsaw?.inspectSceneTerrain(scene);
      pendingSceneRepair.delete(scene);
      window.PerfProfiler?.end(repairPerf);
    }
    const splitPerf = window.PerfProfiler?.begin('terrain prep: spatial split');
    if(runtimeJob&&(allowRuntime||runtimeJob.scene===scene)&&!runtimeJobValid(scene))cancelRuntimeJob(); // Foreign standalone renders must not cancel gameplay work.
    const chunks = scanChunkScene(scene, now, allowRuntime, !allowRuntime) + (advance&&runtimeSlicingEnabled?advanceRuntimeJob(scene):0); // Geometry notifications must see the shared chunk index.
    window.PerfProfiler?.end(splitPerf);
    preparationStats.chunkMutations += chunks;
    const last = lastGeometryNoticeAt.get(scene); // A mutation bypasses the ordinary notification interval.
    const roster = geometryOwners.get(scene); // A missed direct attachment must reconcile before geometry is drawn.
    if (baked || chunks || roster?.dirty || roster?.needsReconcile || (roster && roster.rootCount !== scene.children.length) || last == null || now - last >= GEOMETRY_NOTICE_INTERVAL_MS) {
      lastGeometryNoticeAt.set(scene, now);
      preparationStats.geometryNoticeScans++;
      const ownerPerf = window.PerfProfiler?.begin('terrain prep: geometry-owner notifications');
      preparationStats.terrainGeometryNotifications += notifyTerrainGeometryReady(scene, now, !!(baked || chunks)); // Reconcile on actual geometry changes, including callbacks added by legacy producers.
      window.PerfProfiler?.end(ownerPerf);
    } else {
      preparationStats.geometryNoticeScansAvoided++;
    }
  }

  // True when the render-time scan would bake this mesh on a later frame; lets a background owner (the mesa batcher) bake it early, with the same baker.
  function isAutoBakeCandidate(mesh){return !!mesh?.parent?.isScene&&mesh.parent.userData?.terrainJigsawDisableAuto!==true&&isLikelyTerrainMesh(mesh);}
  const jigsawApi={installed:true,bakeMesh:bakeMeshManually,bakeMeshStaged,isAutoBakeCandidate, setStagedEnabled(on){stagedUvEnabled=on!==false;return stagedUvEnabled;},setStagedGpuUploadEnabled(on){stagedUvGpuUploadEnabled=on!==false;return stagedUvGpuUploadEnabled;},scanScene:scanJigsawScene,defaults:{edgePx:DEFAULT_EDGE_PX,edgeWorldWidth:DEFAULT_EDGE_WORLD},snapshot(){return{meshesBaked:jigsawMeshesBaked,islandsBaked:jigsawIslandsBaked,trianglesBaked:jigsawTrianglesBaked,sharedChunkTextures:chunkJigsawTextureCount,sharedChunkTextureRefs:chunkJigsawTextureRefs,sharedJigsawMaterialReuses:jigsawMaterialReuses,stagedUvEnabled,stagedUvGpuUploadEnabled,stagedUv:{...uvStageStats},edgePx:DEFAULT_EDGE_PX,edgeWorldWidth:DEFAULT_EDGE_WORLD};}};
  const chunkApi={installed:true,scanScene:scanChunkScene,snapshot(){return{sourceMeshesChunked,chunksCreated,sourceTrianglesChunked,chunkTiles:CHUNK_TILES,chunkWorldSize:CHUNK_WORLD,chunkCoordinateUnits:'tiles',rejectedTooFewBuckets,rejectedTooManyBuckets};}};

  window.TerrainRenderChunks = chunkApi;
  window.TerrainJigsawUV = jigsawApi;
  chunkApi.preparationSnapshot = () => ({ ...preparationStats,runtimeSlicingEnabled,runtimePending:runtimeJob?1:0,runtimeTriangleBudget:RUNTIME_TRIANGLES_PER_FRAME,runtimeTimeBudgetMs:RUNTIME_MS_PER_FRAME,finalizationSlicingEnabled,runtimeWrapperBudget:WRAPPERS_PER_FRAME });
  chunkApi.setRuntimeSlicingEnabled=setRuntimeSlicingEnabled;
  chunkApi.setFinalizationSlicingEnabled=setFinalizationSlicingEnabled;
  chunkApi.noteGeometryOwner = noteGeometryOwner;
  chunkApi.noteSceneTopology = noteSceneTopology;
  chunkApi.prepareZoneGround = prepareZoneGround;
  // A caller that replaces or drops a baked mesh's material for good frees the per-mesh clone the bake made, and with it
  // the private map clone. Shared clones (farm tiles' cached per-source clone, chunk texture leases) are never released here.
  chunkApi.releaseBakedMaterial = material => {
    if (!ownedJigsawClones.has(material)) return 0;
    ownedJigsawClones.delete(material);
    material.dispose();
    return 1;
  };
  chunkApi.releaseBakedMaterials = mesh => {
    let released = 0;
    for (const m of Array.isArray(mesh?.material) ? mesh.material : [mesh?.material]) released += chunkApi.releaseBakedMaterial(m);
    return released;
  };
  chunkApi.invalidateSpatialPlan = invalidateSpatialPlan;

  window.RenderHooks?.register({
    id: 'terrain-surface-preparation',
    owner: 'TerrainRenderChunks',
    order: window.RenderHooks.ORDER.TERRAIN_SURFACE_PREPARATION,
    scope: 'frame',
    appliesTo: ctx => ctx.scene?.isScene && (!ctx.frame || ctx.worldScene) && !window.HeldObjectRenderOrder?.replayingDepth,
    before: ctx => prepareScene(ctx.scene,ctx.frame),
  });
})();
