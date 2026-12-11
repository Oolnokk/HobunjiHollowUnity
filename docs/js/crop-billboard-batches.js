// Crop billboards drawn as one InstancedMesh per texture and render state.
//
// Every planted crop is an anchor with three camera-facing PNG planes
// (js/crop-sprite-art.js cluster plants; js/heftroot-billboard-bridge.js
// heftroot planes), each its own draw in every pass that draws the field:
// 57 planes looking at the town's NPC plots drew 114 of ~470 main-pass draws
// (color plus the held-object depth replay). The farm has far more.
//
// The planes stay the authority (growth, harvest, raycasts, editors, every
// other renderer). For the world frame only, a 'frame' render hook ordered
// after the hooks that face, anchor and sway them (js/render-hooks.js ORDER:
// CROP_READY, CROP_BILLBOARD, HEFTROOT_BILLBOARD, CROP_SPRITE_ART) reads each
// visible plane's final world matrix, hides the plane and fills one instance
// of a unit-plane InstancedMesh for its group (same texture, colour, alpha
// state, side, depth state, layers and render order). Transparent groups are
// written back to front. The 'after' phase shows the planes again when the
// world frame ends. CropBillboardBatches.setEnabled(false) is the A/B switch;
// snapshot() reports counts.
(() => {
  'use strict';
  if (window.CropBillboardBatches) return;

  let enabled = true;
  const MIN_BATCH = 2; // A lone plane gains nothing; leave it as it is.
  const stats = { frames: 0, sources: 0, batches: 0, drawsSaved: 0, rebuilds: 0, rejected: {} };
  const records = new WeakMap(); // scene -> { holder, batches: Map<key, batch> }
  let unitGeometry = null;
  const defaultBeforeRender = () => window.THREE?.Object3D?.prototype?.onBeforeRender;

  function noRaycast() {}

  function reject(reason) { stats.rejected[reason] = (stats.rejected[reason] || 0) + 1; return false; }

  // A plain one-quad PlaneGeometry whose size folds into the instance matrix.
  function eligible(plane, scene) {
    if (!plane?.isMesh || plane.isInstancedMesh || plane.isSkinnedMesh) return reject('type');
    if (plane.visible === false) return false; // Hidden by its owner: draw nothing, as before.
    const material = plane.material;
    if (!material || Array.isArray(material) || material.visible === false) return reject('material');
    if (!material.isMeshBasicMaterial || !material.map) return reject('materialType');
    const geometry = plane.geometry, params = geometry?.parameters;
    if (geometry?.type !== 'PlaneGeometry' || !params || (params.widthSegments || 1) !== 1 || (params.heightSegments || 1) !== 1) return reject('geometry');
    if (plane.onBeforeRender !== defaultBeforeRender()) return reject('drawHook');
    if (plane.children.length) return reject('children');
    let node = plane.parent;
    while (node && node !== scene) {
      if (node.visible === false) return false; // An ancestor hides it.
      node = node.parent;
    }
    return node === scene || reject('detached');
  }

  // Crop planes share a handful of materials, so one frame builds the same batch key hundreds of times. Memoise it per
  // (material, layer mask, render order) for the duration of one prepare(); cleared at its start because material fields may change between frames.
  const keyMemo = new Map(); // material -> [{ mask, order, key }]
  function keyOf(plane) {
    const m = plane.material, mask = plane.layers.mask >>> 0, order = plane.renderOrder;
    let entries = keyMemo.get(m);
    if (entries) for (let i = 0; i < entries.length; i++) if (entries[i].mask === mask && entries[i].order === order) return entries[i].key;
    const key = buildKey(plane);
    if (!entries) keyMemo.set(m, entries = []);
    entries.push({ mask, order, key });
    return key;
  }

  function buildKey(plane) {
    const m = plane.material;
    return m.map.id + '|' + m.color.getHex() + '|' + (m.transparent ? 1 : 0) + '|' + m.opacity + '|' + m.alphaTest + '|' + m.side
      + '|' + (m.depthWrite ? 1 : 0) + (m.depthTest ? 1 : 0) + (m.fog ? 1 : 0) + (m.toneMapped ? 1 : 0)
      + '|' + (plane.layers.mask >>> 0) + '|' + plane.renderOrder;
  }

  function recordFor(scene) {
    let record = records.get(scene);
    if (!record) {
      const holder = new window.THREE.Group();
      holder.name = 'crop_billboard_batches';
      holder.visible = false; // Shown only inside a world frame.
      holder.matrixAutoUpdate = false;
      holder.userData.noOutline = true;
      record = { holder, batches: new Map() };
      records.set(scene, record);
    }
    if (record.holder.parent !== scene) scene.add(record.holder);
    return record;
  }

  function ensureBatch(THREE, record, key, first, count) {
    let batch = record.batches.get(key);
    if (batch && batch.capacity >= count) return batch;
    const capacity = Math.max(16, 2 ** Math.ceil(Math.log2(count)));
    unitGeometry ||= new THREE.PlaneGeometry(1, 1);
    const material = batch?.mesh.material || first.material.clone(); // Owned copy: a source plane's material dies with its crop.
    if (batch) { record.holder.remove(batch.mesh); batch.mesh.dispose?.(); }
    const mesh = new THREE.InstancedMesh(unitGeometry, material, capacity);
    mesh.name = 'crop_billboard_batch';
    mesh.matrixAutoUpdate = false; // Instances carry world matrices under an identity holder.
    mesh.raycast = noRaycast; // The source planes keep answering raycasts.
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.layers.mask = first.layers.mask;
    mesh.renderOrder = first.renderOrder;
    mesh.userData = { noOutline: true, hobunjiRenderProxy: true, hobunjiCropBillboardBatch: true, hobunjiCropSpriteKey: first.userData?.hobunjiCropSpriteKey || null };
    // The r128 compatibility layer bounds an InstancedMesh by its base geometry
    // (one unit plane at the origin), so Three culled the whole batch. Tagged,
    // Three's frustum test and the held replay cull see every instance.
    window.InstancedMeshBounds?.tag?.(mesh, { track: false });
    record.holder.add(mesh);
    batch = { mesh, capacity };
    record.batches.set(key, batch);
    stats.rebuilds++;
    return batch;
  }

  function forEachSourcePlane(fn) {
    window.HobunjiCropSpriteArt?.forEachBillboardPlane?.(fn);
    window.HobunjiHeftrootBillboardBridge?.forEachPlane?.(fn);
  }

  const camPos = { x: 0, y: 0, z: 0 };
  function writeInstances(batch, planes, camera) {
    const mesh = batch.mesh, out = mesh.instanceMatrix.array;
    if (mesh.material.transparent && camera) { // One draw has no per-object sort: order its instances back to front instead.
      const e = camera.matrixWorld.elements;
      camPos.x = e[12]; camPos.y = e[13]; camPos.z = e[14];
      for (const plane of planes) {
        const w = plane.matrixWorld.elements;
        plane.userData.__cropBatchDist = (w[12] - camPos.x) ** 2 + (w[13] - camPos.y) ** 2 + (w[14] - camPos.z) ** 2;
      }
      planes.sort((a, b) => b.userData.__cropBatchDist - a.userData.__cropBatchDist);
    }
    for (let i = 0; i < planes.length; i++) {
      const plane = planes[i], e = plane.matrixWorld.elements, p = plane.geometry.parameters, o = i * 16;
      const sx = Number(p.width) || 1, sy = Number(p.height) || 1; // Unit plane -> this plane's authored size.
      for (let c = 0; c < 4; c++) out[o + c] = e[c] * sx;
      for (let c = 4; c < 8; c++) out[o + c] = e[c] * sy;
      for (let c = 8; c < 16; c++) out[o + c] = e[c];
    }
    mesh.count = planes.length;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceMatrix.clearUpdateRanges?.();
    if (mesh.userData.hobunjiInstanceBounds !== true) writeBounds(mesh, planes); // InstancedMeshBounds absent.
  }

  // Fallback bounds when js/instanced-mesh-bounds.js is not loaded.
  function writeBounds(mesh, planes) {
    const THREE = window.THREE;
    const box = mesh.boundingBox || (mesh.boundingBox = new THREE.Box3());
    box.makeEmpty();
    let reach = 0;
    for (const plane of planes) {
      const e = plane.matrixWorld.elements, p = plane.geometry.parameters;
      box.expandByPoint({ x: e[12], y: e[13], z: e[14] });
      const half = 0.5 * Math.hypot((Number(p.width) || 1) * Math.hypot(e[0], e[1], e[2]), (Number(p.height) || 1) * Math.hypot(e[4], e[5], e[6]));
      if (half > reach) reach = half;
    }
    box.expandByScalar(reach);
    const sphere = mesh.boundingSphere || (mesh.boundingSphere = new THREE.Sphere());
    box.getBoundingSphere(sphere);
  }

  function prepare(ctx) {
    const scene = ctx?.scene, THREE = window.THREE;
    if (!enabled || !scene?.isScene || !THREE?.InstancedMesh) return null;
    for (const key in stats.rejected) delete stats.rejected[key]; // for-in: no per-frame key array.
    const groups = new Map();
    keyMemo.clear();
    let sources = 0;
    forEachSourcePlane(plane => {
      if (!eligible(plane, scene)) return;
      const key = keyOf(plane);
      let list = groups.get(key);
      if (!list) { list = []; groups.set(key, list); }
      list.push(plane);
      sources++;
    });
    if (!sources) return null;
    const record = recordFor(scene);
    const hidden = [];
    const used = new Set();
    for (const [key, planes] of groups) {
      if (planes.length < MIN_BATCH) continue;
      for (const plane of planes) plane.updateWorldMatrix(true, false); // Faced/anchored this frame; three has not refreshed it yet.
      const batch = ensureBatch(THREE, record, key, planes[0], planes.length);
      writeInstances(batch, planes, ctx.camera);
      batch.mesh.visible = true;
      used.add(key);
      for (const plane of planes) { plane.visible = false; hidden.push(plane); }
    }
    for (const [key, batch] of record.batches) {
      if (used.has(key)) continue;
      batch.mesh.visible = false;
      if (!groups.has(key)) { // Its crops are gone: release the copy.
        record.holder.remove(batch.mesh);
        batch.mesh.material.dispose?.();
        batch.mesh.dispose?.();
        record.batches.delete(key);
      }
    }
    if (!hidden.length) return null;
    record.holder.visible = true;
    stats.frames++;
    stats.sources = hidden.length;
    stats.batches = used.size;
    stats.drawsSaved = hidden.length - used.size;
    return { hidden, holder: record.holder };
  }

  function restore(_ctx, state) {
    if (!state) return;
    for (const plane of state.hidden) plane.visible = true;
    state.holder.visible = false;
  }

  function install() {
    const hooks = window.RenderHooks;
    if (!hooks?.register) return false;
    hooks.register({
      id: 'crop-billboard-batches',
      owner: 'crop-billboard-batches.js',
      order: hooks.ORDER.CROP_BILLBOARD_BATCHES ?? 750,
      scope: 'frame', // World frames only: previews and captures keep drawing the planes themselves.
      before: prepare,
      after: restore,
    });
    return true;
  }
  install();

  window.CropBillboardBatches = {
    prepare, restore, // Exposed for tests.
    setEnabled(value) { enabled = value !== false; return enabled; },
    snapshot: () => ({ enabled, ...stats, rejected: { ...stats.rejected } }),
  };
})();
