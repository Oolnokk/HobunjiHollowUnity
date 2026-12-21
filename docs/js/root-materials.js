// Shared root materials. Each preset is ONE unlit material (wibbly_surface.png through the same body-sprite-tint
// path NaturalSurfaceMaterials gives every root strand), shared by every mesh that uses it:
//
//   window.CorruptedRoots — Hachutu corruption: the Hachutu temple's bark colour. The Harlyao story vault's
//                           torn Great Door uses it.
//   window.BlessedRoots   — the Life Temple's own roots (config/pieces/temple.json, config/maps/map_i_temple.json).
//   window.RootMaterials  — { corrupted, blessed, get(name) } registry.
//
// Each preset exposes COLOR / TEXTURE / FINISH (a LiveRootGrowth `rootFinish`), material(), recipes(list) and
// adopt(object3d). A surface-growth recipe opts in with `"rootMaterial": "blessed" | "corrupted"`; FoliageGenerator
// then puts that layer on the shared material. The shared materials are permanent: dispose() is a no-op (the same
// convention as the shared furniture textures in procedural-furniture.js), so owners may keep disposing subtrees.
(() => {
  'use strict';
  const TEXTURE = 'assets/textures/wibbly_surface.png';

  function preset(name, COLOR) {
    const FINISH = Object.freeze({ color: COLOR, texture: TEXTURE });
    let shared = null;
    function material() {
      if (shared) return shared;
      const THREE = window.THREE, natural = window.NaturalSurfaceMaterials;
      if (!THREE) return null;
      if (natural?.naturalizeMesh) {
        // Built through the exact strand path FoliageGenerator uses, so the shared material is pixel-identical.
        const probe = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3)),
          new THREE.MeshBasicMaterial({ color: COLOR }));
        natural.naturalizeMesh(probe, 'trunks', 'strand-stretch', { texture: TEXTURE, tint: COLOR, tintTreatment: 'body-sprite-tint' });
        shared = probe.material.clone(); // Own instance: never the NaturalSurfaceMaterials cache entry.
        probe.geometry.dispose();
      } else {
        shared = new THREE.MeshBasicMaterial({ color: COLOR });
      }
      shared.name = name + '_roots_shared';
      shared.userData = Object.assign({}, shared.userData, { sharedRootMaterial: name });
      shared.dispose = () => {}; // Shared by every mesh on this preset; no single owner may free it.
      return shared;
    }
    function recipes(list) {
      return (list || []).map(item => item?.kind === 'roots' ? { ...item, color: COLOR, rootMaterial: name } : item);
    }
    function adopt(object) {
      const mat = material();
      let meshes = 0;
      if (!mat || !object?.traverse) return meshes;
      object.traverse(node => {
        if (!node.isMesh || node.material === mat) return;
        const old = node.material;
        node.material = mat;
        for (const m of Array.isArray(old) ? old : [old]) m?.dispose?.(); // Frees per-growth clones; shared ones no-op.
        node.userData.sharedRootMaterial = name;
        meshes++;
      });
      return meshes;
    }
    return Object.freeze({ name, COLOR, TEXTURE, FINISH, material, recipes, adopt });
  }

  const corrupted = preset('corrupted', '#24211d'); // Hachutu temple root colour.
  const blessed = preset('blessed', '#24211d'); // The Life Temple's authored root colour, unchanged; tune here.
  window.CorruptedRoots = corrupted;
  window.BlessedRoots = blessed;
  window.RootMaterials = Object.freeze({ corrupted, blessed, get: name => ({ corrupted, blessed })[name] || null });
})();
