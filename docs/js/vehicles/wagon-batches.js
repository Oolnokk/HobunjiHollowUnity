// Wagon draw batching (window.WagonBatches): one mesh per look for each rigid part of a wagon.
// A wagon is ~70 furniture parts, each with its own material, and every one was a separate draw. The bed, a wheel
// and the shafts are each rigid, so their parts are baked together (HousePieceGen.mergeStaticMeshes, the owner of
// static merging) and only the finished pieces move. Finished materials are shared by every wagon in the session:
// a second wagon with the same finish adds draws, not materials.
//
// Parts that something still needs are kept in place, undrawn (material.visible = false): chassis pieces the
// camera boom raycasts, and any part wearing painted patterns, whose overlays are its children and still draw.
(() => {
  'use strict';
  if (window.WagonBatches) return;

  const shared = new Map(); // look -> material, owned by the session like ProceduralFurniture's part textures.

  // Everything that can differ between two finished part materials (procedural-furniture.js partMaterial/applyPartTexture).
  const lookOf = m => [m.type, m.map?.uuid || '-', m.color?.getHexString?.() || '-', m.transparent, m.opacity, m.alphaTest,
    m.side, m.depthWrite, m.depthTest, m.colorWrite, m.blending].join('|');

  function sharedMaterial(material) {
    const look = lookOf(material);
    let kept = shared.get(look);
    if (!kept) {
      kept = material.clone();
      kept.name = 'wagon-part';
      kept.dispose = () => {}; // Other wagons draw with it.
      shared.set(look, kept);
    }
    return kept;
  }

  const plain = o => o.isMesh && o.visible !== false && o.geometry && o.material && !Array.isArray(o.material) && o.material.visible !== false;

  // Bakes the direct child meshes of `root`; child groups (wheels) are other rigid pieces and are left alone.
  // `keep(mesh)`: this part is still needed as an object. Returns whether anything was baked.
  function bake(root, keep = () => false) {
    const THREE = window.THREE, merge = window.HousePieceGen?.mergeStaticMeshes;
    const parts = root.children.filter(plain);
    if (!merge || parts.length < 2) return false;
    const stage = new THREE.Group(); // Undecorated stand-ins, so painted overlays are not merged with their boards.
    for (const part of parts) {
      const geometry = part.geometry.groups?.length ? part.geometry.clone() : part.geometry;
      if (geometry !== part.geometry) geometry.clearGroups(); // One material on every face.
      const copy = new THREE.Mesh(geometry, sharedMaterial(part.material));
      copy.position.copy(part.position); copy.quaternion.copy(part.quaternion); copy.scale.copy(part.scale);
      copy.castShadow = part.castShadow; copy.receiveShadow = part.receiveShadow;
      copy.renderOrder = part.renderOrder; copy.layers.mask = part.layers.mask;
      stage.add(copy);
    }
    const staged = stage.children.slice();
    const merged = merge(stage);
    staged.forEach((copy, i) => { if (copy.geometry !== parts[i].geometry) copy.geometry.dispose(); });
    if (!merged) return false; // Something unusual: the parts go on drawing themselves.
    for (const part of parts) {
      if (part.children.length || keep(part)) { part.material.visible = false; continue; }
      root.remove(part);
      part.geometry.dispose(); part.material.dispose();
    }
    for (const mesh of stage.children.slice()) {
      mesh.name = 'wagonBatch';
      mesh.userData.wagonBatch = true;
      root.add(mesh);
    }
    return true;
  }

  window.WagonBatches = { bake, debugSnapshot: () => ({ sharedMaterials: shared.size }) };
})();
