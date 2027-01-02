// Wilderness tree batching for drawing only (window.WildernessTreeInstancer).
//
// Procedural wilderness trees/bushes (FoliageGenerator variants: shadewood,
// crowned pine, dead trees, bushes, stumps) are one group per tile with 3-5
// meshes each. Opaque ones share a few cached natural-surface materials
// (NaturalSurfaceMaterials), but not a few geometries. Drawn one by one they
// were the largest share of a Cloud Forest frame's draws, once in the main
// pass and again in the outline mask.
//
// This render scope (js/world-render-pipeline.js, order 250) draws them as one
// BatchedMesh per material and draw state (layers, renderOrder, shadow flags,
// vertex layout), whatever their shape or place. three.js then does its
// per-object work (bindings, node updates, pipeline state) once per batch and
// issues one bare draw command per tree part. The originals are hidden for the
// frame only and stay the authority for gameplay: corridor culling, felling,
// climbing, raycasts, hive prompts.
//
// Only what the main camera sees takes part, tested per part here, so a batch
// never adds triangles to the main pass. Everything else keeps drawing itself.
// The SHELL_OUTLINE layer is part of the batch key, so the corridor's outline
// budget still applies per tree. A tree with partial outline ink (one strength
// per tree) draws itself whole: batching only its colour puts colour and outline
// on different vertex paths, and their depths fight (dashes across the trunk).
// Held-gear replays, which draw only a small region, skip a batch none of whose
// members is in it.
//
// Fading trees (own transparent material clones, js/zone-tree-fade.js) get
// batches of their own, opacity per instance. Transparent draws need back to
// front order, so those batches are split into FADE_BAND-deep slices of view
// depth, each sorted like three.js sorts the separate meshes (by bounding-sphere
// centre) and placed mid-slice among the scene's other transparent objects.
// Only inside one slice can the order differ from drawing the parts one by one:
// all of one material before the next. Toggle: setFadingEnabled().
//
// Members hidden here are flagged userData.hobunjiDrawProxyHidden while
// hidden, so a pass that masks specific meshes (Perception Mode) can still
// draw them.
//
// History: the first version instanced identical (geometry, material) pairs
// over the whole corridor and lost ~6 ms on the user's GTX 1060 (off-screen
// trees drawn, every corridor tree regrouped each frame); a second one split
// that into 8x8-tile cells, where two identical trees almost never meet.
// Toggle: Settings -> Render optimizations; benchmark variant treeInstancingOff.
(() => {
  'use strict';

  if (window.WildernessTreeInstancer) return;

  const STORAGE_KEY = 'hobunjiTreeBatching'; // '0' = switched off by the player. The older opt-in keys belonged to the slower versions.
  const RETIRE_AFTER_FRAMES = 300; // A part unseen this long gives its place in the batch back.
  const FADING_STORAGE_KEY = 'hobunjiFadingTreeBatching'; // '0' = fading trees draw themselves.
  const FADE_BAND = 6; // Tiles of view depth per batch of fading parts.
  const FADE_RETIRE_AFTER_FRAMES = 1800; // Slices empty and refill as the camera turns; a new batch costs a shader build.
  const FADE_MIN_VERTICES = 8192, FADE_MIN_INDICES = 24576; // Room for the usual tree variants, so slices rarely rebuild.
  const MIN_INSTANCES = 64; // Smallest batch; it is rebuilt at twice the need when full.
  const keyCache = new WeakMap(); // Mesh -> its draw state and the batch that state belongs to.
  const PROXY_FLAG = 'hobunjiDrawProxyHidden';
  const stored = key => { try { return localStorage.getItem(key) !== '0'; } catch (_) { return true; } };
  let enabled = stored(STORAGE_KEY), fadingEnabled = stored(FADING_STORAGE_KEY);
  const records = new WeakMap(); // scene -> { holder, batches: Map<key, batch> }
  const treeRadius = new WeakMap(); // tree -> { scale, radius } reach of all its meshes from its origin, in world units.
  let lastScene = null;
  let frustum = null, projection = null, sphere = null; // Reused camera test.
  let view = null, tint = null, bandPoint = null; // Reused: world-to-camera elements (null without a camera), instance opacity, slice position.
  const stats = { frames: 0, trees: 0, offCamera: 0, members: 0, batches: 0, drawsSaved: 0, slots: 0, matrixWrites: 0,
    geometriesAdded: 0, rebuilds: 0, keyBuilds: 0, disposed: 0, skipped: {}, enabled,
    fadingMembers: 0, fadingBatches: 0, colorWrites: 0, adopted: 0, fadingEnabled };
  const prototypeHook = () => window.THREE?.Object3D?.prototype?.onBeforeRender;

  function skip(reason) { stats.skipped[reason] = (stats.skipped[reason] || 0) + 1; }

  // Drawn by the corridor cull (tree and every ancestor visible) and in this scene.
  function treeDrawn(tree, scene) {
    for (let node = tree; node; node = node.parent) {
      if (node.visible === false) return false;
      if (node === scene) return true;
    }
    return false;
  }

  // fading: mesh draws with a ZoneTreeFade clone, whose transparency the batch reproduces.
  function memberEligible(mesh, fading = false) {
    if (!mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh) return 'type';
    if (!mesh.geometry || !mesh.material || Array.isArray(mesh.material)) return 'material';
    if (mesh.material.transparent && !fading) return 'transparent';
    if (mesh.material.visible === false || (mesh.material.opacity !== 1 && !fading)) return 'material-visibility';
    if (mesh.frustumCulled === false) return 'uncullable';
    if (mesh.material.isShaderMaterial || mesh.material.isRawShaderMaterial || mesh.material.hobunjiNodePort // WebGPURenderer TSL twins too.
      || (mesh.material.isNodeMaterial && (mesh.material.positionNode || mesh.material.vertexNode || mesh.material.fragmentNode))
      || mesh.material.onBeforeCompile !== window.THREE?.Material?.prototype?.onBeforeCompile
      || mesh.material.customProgramCacheKey !== window.THREE?.Material?.prototype?.customProgramCacheKey) return 'shader-hook';
    if (mesh.children?.length) return 'children'; // Hiding a source must never hide independently drawn descendants.
    if (mesh.customDepthMaterial || mesh.customDistanceMaterial) return 'custom-depth';
    if (mesh.geometry.morphAttributes?.position?.length) return 'morph';
    const range = mesh.geometry.drawRange;
    if (range && (range.start > 0 || Number.isFinite(range.count))) return 'draw-range'; // A batch copies whole geometries.
    const e = mesh.matrixWorld.elements; // One batch cannot flip winding per negatively scaled member.
    const det = e[0]*(e[5]*e[10]-e[9]*e[6])-e[4]*(e[1]*e[10]-e[9]*e[2])+e[8]*(e[1]*e[6]-e[5]*e[2]);
    if (!(det > 0) || !Number.isFinite(det)) return 'mirrored-or-invalid';
    if (mesh.onBeforeRender !== prototypeHook()
      || mesh.onAfterRender !== window.THREE?.Object3D?.prototype?.onAfterRender) return 'draw-hook';
    return null;
  }

  // Visible meshes of one tree (any depth, every intermediate node visible).
  // fadingTree: only its fade clones; whatever else it holds keeps drawing itself.
  function collectMembers(tree, out, groupOrder = 0, fadingTree = false) {
    for (const child of tree.children) {
      if (child.visible === false) continue; // Authored-hidden or already owned by a prior render scope.
      const order = child.isGroup && child.renderOrder !== 0 ? child.renderOrder : groupOrder;
      if (child.isMesh) {
        const reason = order !== 0 ? 'group-order'
          : fadingTree && !window.ZoneTreeFade.originalOf?.(child.material) ? 'fading' : memberEligible(child, fadingTree);
        if (reason) skip(reason); else out.push(child);
      }
      if (child.children?.length) collectMembers(child, out, order, fadingTree);
    }
  }

  // Vertex layout a BatchedMesh can hold together; null for interleaved data.
  const layouts = new WeakMap(); // geometry -> layout string
  function layoutOf(geometry) {
    let layout = layouts.get(geometry);
    if (layout !== undefined) return layout;
    layout = geometry.index ? 'i' : 'n';
    for (const name of Object.keys(geometry.attributes).sort()) {
      const attribute = geometry.attributes[name];
      if (!attribute.isBufferAttribute || attribute.isInstancedBufferAttribute) { layout = null; break; }
      layout += `;${name}:${attribute.itemSize}:${+!!attribute.normalized}:${attribute.array.constructor.name}`;
    }
    layouts.set(geometry, layout);
    return layout;
  }

  // The batch this mesh belongs in. Cached until its draw state changes.
  // band: depth slice of a fading part, else null.
  function batchOf(mesh, record, band = null) {
    const data = mesh.userData;
    const mask = mesh.layers.mask, order = mesh.renderOrder || 0;
    const cast = !!mesh.castShadow, receive = !!mesh.receiveShadow;
    const noOutline = data.noOutline, billboard = data.isBillboard, surface = data.naturalSurface;
    let entry = keyCache.get(mesh);
    if (entry && !entry.batch.disposed && entry.geometry === mesh.geometry && entry.material === mesh.material
      && entry.mask === mask && entry.order === order && entry.cast === cast && entry.receive === receive
      && entry.noOutline === noOutline && entry.billboard === billboard && entry.surface === surface
      && entry.band === band && (band === null || (entry.depthWrite === mesh.material.depthWrite && entry.map === mesh.material.map
        && entry.version === mesh.material.version && entry.color === mesh.material.color.getHex()))) return entry.batch;
    const layout = layoutOf(mesh.geometry);
    if (!layout) return null;
    // Flags can be objects; their identity is kept, not their text.
    const material = mesh.material;
    const color = band === null ? 0 : material.color.getHex();
    const source = band === null ? material.uuid // Clones of one original differ only in what is listed here, and in opacity.
      : `fade|${window.ZoneTreeFade.originalOf(material).uuid}|${+material.depthWrite}|${material.map?.uuid}|${material.version}|${color}`;
    const look = `${source}|${mask}|${order}|${+cast}${+receive}|${flagId(noOutline)}|${flagId(billboard)}|${flagId(surface)}|${layout}`;
    const key = band === null ? look : `${band}|${look}`;
    let batch = record.batches.get(key);
    if (!batch) {
      batch = { key, look, mesh: null, slots: new Map(), geometryIds: new Map(), members: [], lastUsed: stats.frames, disposed: false,
        instances: 0, vertices: 0, indices: 0, usedVertices: 0, usedIndices: 0,
        band, order: band === null ? null : [], material: null };
      record.batches.set(key, batch);
    }
    entry = { batch, geometry: mesh.geometry, material, mask, order, cast, receive, noOutline, billboard, surface,
      band, depthWrite: material.depthWrite, map: material.map, version: material.version, color };
    keyCache.set(mesh, entry);
    stats.keyBuilds++;
    return batch;
  }
  const flagIds = new WeakMap(); // Object-valued source flags must not alias.
  let nextFlagId = 0;
  function flagId(value) {
    if (value && typeof value === 'object') {
      let id = flagIds.get(value);
      if (!id) { id = ++nextFlagId; flagIds.set(value,id); }
      return 'obj:' + id;
    }
    return typeof value + ':' + String(value);
  }

  function recordFor(scene) {
    let record = records.get(scene);
    if (!record) {
      const holder = new window.THREE.Group();
      holder.name = 'wilderness_tree_instances';
      holder.visible = false;
      Object.assign(holder.userData, { wildernessTreeInstances: true, vegetation: true, hobunjiNeverDistanceCull: true });
      scene.add(holder);
      record = { holder, batches: new Map() };
      records.set(scene, record);
    }
    return record;
  }

  function disposeRecord(scene) {
    const record = records.get(scene);
    if (!record) return;
    for (const batch of record.batches.values()) dropBatch(record, batch);
    record.holder.parent?.remove(record.holder);
    records.delete(scene);
  }

  // Frees the batch's own buffers; the trees' geometries and materials are only borrowed.
  function releaseMesh(record, batch) {
    if (!batch.mesh) return;
    record.holder.remove(batch.mesh);
    batch.mesh.dispose();
    batch.mesh = null;
    batch.slots.clear();
    batch.geometryIds.clear();
    if (batch.order) batch.order.length = 0;
    batch.usedVertices = batch.usedIndices = 0;
    stats.disposed++;
  }
  function dropBatch(record, batch) {
    releaseMesh(record, batch);
    batch.material?.dispose(); // Only fading batches own one.
    batch.members.length = 0;
    batch.disposed = true;
    record.batches.delete(batch.key);
  }

  function makeBatchMesh(THREE, sample, batch) {
    const mesh = new THREE.BatchedMesh(batch.instances, batch.vertices, batch.indices, batch.material || sample.material);
    mesh.name = 'wilderness_tree_batch';
    mesh.layers.mask = sample.layers.mask;
    mesh.renderOrder = sample.renderOrder || 0;
    mesh.castShadow = !!sample.castShadow;
    mesh.receiveShadow = !!sample.receiveShadow;
    mesh.frustumCulled = mesh.perObjectFrustumCulled = false; // Members are already tested against the main camera.
    mesh.sortObjects = false; // Opaque, or already in order; and a sort would re-upload the draw list in every pass.
    mesh.matrixAutoUpdate = false; // Identity: member matrices are world matrices.
    mesh.raycast = () => {}; // The hidden originals stay the raycast authority.
    const data = sample.userData || {};
    Object.assign(mesh.userData, { wildernessTreeInstances: true, vegetation: true, hobunjiNeverDistanceCull: true,
      hobunjiRenderProxy: true, geometryAutoLODExclude: true }); // Add-time surface and LOD passes must not touch the merged copy.
    for (const key of ['noOutline', 'isBillboard', 'naturalSurface']) if (data[key] !== undefined) mesh.userData[key] = data[key];
    return mesh;
  }

  // A slice coming into use takes over the mesh of an idle slice that draws the
  // same way: three.js builds a shader per BatchedMesh, so the meshes must not
  // come and go as the camera moves. Called once every member is collected.
  const MESH_FIELDS = ['mesh', 'material', 'order', 'geometryIds', 'instances', 'vertices', 'indices', 'usedVertices', 'usedIndices'];
  function adoptIdleMesh(record, batch) {
    for (const idle of record.batches.values()) {
      if (!idle.mesh || idle.look !== batch.look || idle.members.length > 1) continue;
      for (const field of MESH_FIELDS) [batch[field], idle[field]] = [idle[field], batch[field]];
      batch.mesh.userData.hobunjiBatchMembers = batch.members;
      stats.adopted++;
      return;
    }
  }

  // Makes room for this frame's members, rebuilding the batch when it is full.
  const incoming = new Set(); // Reused: geometries the batch does not hold yet.
  function ensureRoom(THREE, record, batch) {
    const members = batch.members;
    let vertices = 0, indices = 0, instances = batch.slots.size;
    incoming.clear();
    for (const mesh of members) {
      const slot = batch.slots.get(mesh);
      if (!slot) instances++;
      if (slot?.geometry === mesh.geometry || batch.geometryIds.has(mesh.geometry) || incoming.has(mesh.geometry)) continue;
      incoming.add(mesh.geometry);
      vertices += mesh.geometry.attributes.position.count;
      indices += mesh.geometry.index?.count || 0;
    }
    incoming.clear();
    if (batch.mesh && instances <= batch.instances && batch.usedVertices + vertices <= batch.vertices && batch.usedIndices + indices <= batch.indices) return;
    if (batch.mesh) { releaseMesh(record, batch); stats.rebuilds++; }
    vertices = indices = 0;
    for (const mesh of members) {
      if (incoming.has(mesh.geometry)) continue;
      incoming.add(mesh.geometry);
      vertices += mesh.geometry.attributes.position.count;
      indices += mesh.geometry.index?.count || 0;
    }
    incoming.clear();
    batch.instances = Math.max(MIN_INSTANCES, 1 << Math.ceil(Math.log2(members.length * 2)));
    batch.vertices = Math.max(vertices * 2, batch.order ? FADE_MIN_VERTICES : 0);
    batch.indices = Math.max(indices * 2, batch.order ? FADE_MIN_INDICES : 0);
    if (batch.order && !batch.material) { // Own copy of a fade clone: full opacity, each instance's alpha scales it.
      batch.material = members[0].material.clone();
      batch.material.opacity = 1;
    }
    batch.mesh = makeBatchMesh(THREE, members[0], batch);
    batch.mesh.userData.hobunjiBatchMembers = members; // The live list: held-gear replays cull the batch by its members (js/held-object-render-order.js).
    record.holder.add(batch.mesh);
  }

  function geometryId(batch, geometry) {
    let id = batch.geometryIds.get(geometry);
    if (id === undefined) {
      batch.geometryIds.set(geometry, id = batch.mesh.addGeometry(geometry));
      batch.usedVertices += geometry.attributes.position.count;
      batch.usedIndices += geometry.index?.count || 0;
      stats.geometriesAdded++;
    }
    return id;
  }

  // Shows exactly this frame's members at their world matrices; writes only what changed.
  function fillBatch(batch) {
    const target = batch.mesh;
    for (const mesh of batch.members) {
      let slot = batch.slots.get(mesh);
      if (slot && slot.geometry !== mesh.geometry) {
        target.setGeometryIdAt(slot.id, geometryId(batch, mesh.geometry));
        slot.geometry = mesh.geometry;
      }
      if (!slot) {
        slot = { id: target.addInstance(geometryId(batch, mesh.geometry)), geometry: mesh.geometry, matrix: null, stamp: 0 };
        batch.slots.set(mesh, slot);
      }
      if (!slot.matrix || !slot.matrix.equals(mesh.matrixWorld)) {
        if (slot.matrix) slot.matrix.copy(mesh.matrixWorld); else slot.matrix = mesh.matrixWorld.clone();
        target.setMatrixAt(slot.id, slot.matrix);
        stats.matrixWrites++;
      }
      slot.stamp = stats.frames;
      target.setVisibleAt(slot.id, true);
    }
    for (const [mesh, slot] of batch.slots) {
      if (slot.stamp === stats.frames) continue;
      if (stats.frames - slot.stamp > RETIRE_AFTER_FRAMES) { target.deleteInstance(slot.id); batch.slots.delete(mesh); } // Do not retain unloaded trees.
      else target.setVisibleAt(slot.id, false);
    }
  }

  // Fading parts: instance i is the i-th part from the back. Writes only what changed.
  const byDepth = (a, b) => keyCache.get(b).depth - keyCache.get(a).depth || a.id - b.id; // three.js's own transparent order.
  function fillFadingBatch(THREE, batch, camera) {
    const target = batch.mesh, { members, order } = batch;
    members.sort(byDepth);
    for (let i = 0; i < members.length; i++) {
      const mesh = members[i], alpha = mesh.material.opacity;
      let slot = order[i];
      if (!slot) {
        slot = order[i] = { id: target.addInstance(geometryId(batch, mesh.geometry)), geometry: mesh.geometry, matrix: null, alpha: -1 };
      } else if (slot.geometry !== mesh.geometry) {
        target.setGeometryIdAt(slot.id, geometryId(batch, mesh.geometry));
        slot.geometry = mesh.geometry;
      }
      if (!slot.matrix || !slot.matrix.equals(mesh.matrixWorld)) {
        if (slot.matrix) slot.matrix.copy(mesh.matrixWorld); else slot.matrix = mesh.matrixWorld.clone();
        target.setMatrixAt(slot.id, slot.matrix);
        stats.matrixWrites++;
      }
      if (slot.alpha !== alpha) {
        target.setColorAt(slot.id, (tint ||= new THREE.Vector4()).set(1, 1, 1, slot.alpha = alpha));
        stats.colorWrites++;
      }
      target.setVisibleAt(slot.id, true);
    }
    for (let i = members.length; i < order.length; i++) target.setVisibleAt(order[i].id, false);
    // three.js sorts a transparent object by its bounding-sphere centre: put it mid-slice.
    const spot = target.geometry.boundingSphere ||= new THREE.Sphere();
    target.boundingSphere = spot; // The WebGL renderer reads it here.
    spot.radius = 1e4;
    spot.center.set(0, 0, 0);
    if (camera) spot.center.copy(bandPoint.set(0, 0, -(batch.band + 0.5) * FADE_BAND).applyMatrix4(camera.matrixWorld));
  }

  function setCamera(THREE, camera) {
    view = null;
    if (!camera?.projectionMatrix) return false;
    frustum ||= new THREE.Frustum();
    projection ||= new THREE.Matrix4();
    sphere ||= new THREE.Sphere();
    camera.updateMatrixWorld?.();
    bandPoint ||= new THREE.Vector3();
    view = camera.matrixWorldInverse.elements;
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth);
    return true;
  }

  // False only when no mesh of the tree can be on camera. A tree seen for the
  // first time, or rescaled, is measured; a wrong answer only means it draws itself.
  function treeOnCamera(tree) {
    tree.updateWorldMatrix(true, false);
    const e = tree.matrixWorld.elements;
    const scale = Math.hypot(e[0], e[1], e[2]) + Math.hypot(e[4], e[5], e[6]) + Math.hypot(e[8], e[9], e[10]);
    let reach = treeRadius.get(tree);
    if (!reach || reach.scale !== scale) {
      tree.updateWorldMatrix(false, true);
      let radius = 0;
      tree.traverse(node => {
        if (!node.isMesh || !node.geometry) return;
        if (!node.geometry.boundingSphere) node.geometry.computeBoundingSphere();
        sphere.copy(node.geometry.boundingSphere).applyMatrix4(node.matrixWorld);
        const c = sphere.center;
        radius = Math.max(radius, Math.hypot(c.x - e[12], c.y - e[13], c.z - e[14]) + sphere.radius);
      });
      treeRadius.set(tree, reach = { scale, radius });
    }
    sphere.center.set(e[12], e[13], e[14]);
    sphere.radius = reach.radius;
    return frustum.intersectsSphere(sphere);
  }
  function meshOnCamera(mesh) {
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    return frustum.intersectsSphere(sphere.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld));
  }

  // Reused every frame.
  const scratch = [], hidden = [];
  const seen = new Set(); // Defensive: a residency rebuild may momentarily repeat an entry.

  // Render scope: returns a restore function, or null when nothing is batched.
  function suspendForRender(scene, { isZone = false, camera = null } = {}) {
    const THREE = window.THREE;
    if (lastScene && lastScene !== scene) { disposeRecord(lastScene); lastScene = null; }
    stats.trees = stats.offCamera = stats.members = stats.batches = stats.drawsSaved = stats.slots = stats.fadingMembers = stats.fadingBatches = 0;
    if (!enabled || !isZone || !scene?.isScene || !THREE?.BatchedMesh) {
      if (lastScene) { disposeRecord(lastScene); lastScene = null; }
      return null;
    }
    const cullables = window.ZoneVegetationCull?.currentCullables?.();
    if (!cullables?.length) {
      if (lastScene) { disposeRecord(lastScene); lastScene = null; }
      return null;
    }
    stats.frames++;
    stats.skipped = {};
    const fade = window.ZoneTreeFade;
    const cull = setCamera(THREE, camera);
    const record = recordFor(scene);
    lastScene = scene;
    for (const batch of record.batches.values()) batch.members.length = 0;
    hidden.length = 0;
    seen.clear();
    let trees = 0, batchesUsed = 0;
    let restored = false; // Idempotent restore also handles interrupted scope setup.
    const restore = () => {
      if (restored) return;
      restored = true;
      for (const mesh of hidden) {
        mesh.visible = true;
        delete mesh.userData[PROXY_FLAG];
      }
      hidden.length = 0;
      record.holder.visible = false;
    };
    try {
      for (const tree of cullables) {
        if (!tree || tree.userData?.isWildernessGrassChunk || seen.has(tree) || !treeDrawn(tree, scene)) continue;
        seen.add(tree);
        const fading = fade?.hasFade?.(tree) === true;
        if (fading && !fadingEnabled) { skip('fading'); continue; }
        // A shared batch has no per-tree ink strength.
        if (tree.userData?._outlineEnabled !== false && fade?.hasPartialInk?.(tree)) { skip('outline-fading'); continue; }
        if (cull && !treeOnCamera(tree)) { stats.offCamera++; continue; }
        // Scopes run before the renderer updates scene matrices. Refresh only these trees, not the whole scene.
        tree.updateWorldMatrix(!cull, true);
        scratch.length = 0;
        let groupOrder = 0;
        for (let node = tree; node && node !== scene; node = node.parent) {
          if (node.isGroup && node.renderOrder !== 0) { groupOrder = node.renderOrder; break; }
        }
        collectMembers(tree, scratch, groupOrder, fading);
        if (scratch.length) trees++;
        for (const mesh of scratch) {
          if (cull && !meshOnCamera(mesh)) continue;
          let depth = 0;
          if (fading && view) { // meshOnCamera left the part's world sphere in `sphere`.
            const c = sphere.center;
            depth = -(view[2] * c.x + view[6] * c.y + view[10] * c.z + view[14]);
          }
          const batch = batchOf(mesh, record, fading ? Math.max(0, Math.floor(depth / FADE_BAND)) : null);
          if (!batch) { skip('layout'); continue; }
          if (fading) keyCache.get(mesh).depth = depth;
          batch.members.push(mesh);
        }
      }
      for (const batch of record.batches.values()) {
        const members = batch.members;
        if (members.length < 2) { // A lone mesh gains nothing.
          if (batch.mesh) batch.mesh.visible = false;
          members.length = 0;
          if (stats.frames - batch.lastUsed > (batch.order ? FADE_RETIRE_AFTER_FRAMES : RETIRE_AFTER_FRAMES)) dropBatch(record, batch);
          continue;
        }
        if (batch.order && !batch.mesh) adoptIdleMesh(record, batch);
        ensureRoom(THREE, record, batch);
        if (batch.order) { fillFadingBatch(THREE, batch, cull ? camera : null); stats.fadingMembers += members.length; stats.fadingBatches++; }
        else fillBatch(batch);
        batch.mesh.visible = true;
        batch.lastUsed = stats.frames;
        batchesUsed++;
        stats.slots += batch.order ? batch.order.length : batch.slots.size;
        for (const mesh of members) {
          hidden.push(mesh); // Restore owns the source before mutating presentation state.
          mesh.visible = false;
          mesh.userData[PROXY_FLAG] = true;
        }
      }
      stats.trees = trees;
      stats.members = hidden.length;
      stats.batches = batchesUsed;
      stats.drawsSaved = hidden.length - batchesUsed;
      if (!hidden.length) return null;
      record.holder.visible = true;
      return restore;
    } catch (error) {
      restore(); // The pipeline cannot restore a scope whose setup threw before returning.
      disposeRecord(scene);
      lastScene = null;
      stats.trees = stats.members = stats.batches = stats.drawsSaved = stats.slots = 0;
      throw error;
    }
  }

  // persist: remember the choice (benchmark windows toggle without persisting).
  function setEnabled(value, { persist = false } = {}) {
    enabled = value !== false;
    stats.enabled = enabled;
    if (persist) { try { localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0'); } catch (_) {} }
    if (!enabled && lastScene) { disposeRecord(lastScene); lastScene = null; }
    return enabled;
  }

  function setFadingEnabled(value, { persist = false } = {}) {
    stats.fadingEnabled = fadingEnabled = value !== false;
    if (persist) { try { localStorage.setItem(FADING_STORAGE_KEY, fadingEnabled ? '1' : '0'); } catch (_) {} }
    return fadingEnabled;
  }

  window.WildernessTreeInstancer = Object.freeze({
    STORAGE_KEY,
    FADING_STORAGE_KEY,
    FADE_BAND,
    RETIRE_AFTER_FRAMES,
    PROXY_FLAG,
    suspendForRender,
    setEnabled,
    setFadingEnabled,
    enabled: () => enabled,
    fadingEnabled: () => fadingEnabled,
    snapshot: () => ({ ...stats, skipped: { ...stats.skipped } }),
  });
})();
