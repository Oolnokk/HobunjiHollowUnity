// Render scope 'engraving-batches': the carvings of a marked wilderness pillar as one draw.
//
// Every stone of a marked broken pillar wears its own engraving overlay with its
// own small atlas texture (js/furniture-pattern-surfaces.js), so a five-stone
// landmark costs five transparent draws on top of its stones. Once all overlays
// of a tracked root are finished, FurniturePatternSurfaces.mergeEngravings() copies
// them into one mesh and atlas, and for the world render only that mesh is drawn.
// The overlays stay the authority: when one changes its atlas or place, is
// hidden, or draws differently, they draw themselves again until a new copy is
// made. Stones have transparent materials until the prop batcher draws them
// opaque; a single mesh cannot sort among such stones, so the copy is used only
// while ZonePropRenderBatches draws every stone of the pillar. Runs after the distance cull, so a stone hidden by it takes its carving along.
//
// Owners call track(root) after placing it and release(root) before disposing
// the overlays. setEnabled(false) is the A/B switch.
(() => {
  'use strict';
  if (window.EngravingRenderBatches) return;

  const tracked = new Map(); // root -> { overlays, merged, maps, backing, matrices, refused }
  const stats = { roots: 0, merged: 0, drawsSaved: 0, builds: 0, refused: 0 };
  const hidden = []; // Overlays hidden for the current render. Reused.
  const shown = [];
  let enabled = true;

  function track(root) {
    release(root);
    const overlays = [];
    root?.traverse?.(node => { if (node.isMesh && node.userData?.furniturePattern?.mode === 'engraving') overlays.push(node); });
    if (overlays.length > 1) tracked.set(root, { overlays, merged: null, maps: [], backing: [], matrices: overlays.map(() => new window.THREE.Matrix4()), refused: false });
    return overlays.length;
  }
  function release(root) {
    const entry = tracked.get(root);
    if (!entry) return;
    entry.merged?.dispose();
    tracked.delete(root);
  }

  function drawnInScene(object, scene) {
    for (let node = object; node; node = node.parent) {
      if (node === scene) return true;
      if (node.visible === false) return false;
    }
    return false;
  }

  const drawnFirst = stone => !stone.material.transparent || window.ZonePropRenderBatches?.drawsEngraved?.(stone) === true;

  // True while the merged copy still equals its overlays; otherwise notes their state now.
  function unchanged(entry) {
    let same = true;
    for (let i = 0; i < entry.overlays.length; i++) {
      const overlay = entry.overlays[i], map = overlay.material.map, backing = overlay.parent?.material?.map;
      if (entry.maps[i] === map && entry.backing[i] === backing && entry.matrices[i].equals(overlay.matrixWorld)) continue;
      entry.maps[i] = map; entry.backing[i] = backing; entry.matrices[i].copy(overlay.matrixWorld);
      same = false;
    }
    return same;
  }

  // Returns a restore function, or null when nothing was swapped.
  function suspendForRender(scene) {
    stats.roots = tracked.size; stats.merged = stats.drawsSaved = 0;
    if (!enabled || !tracked.size) return null;
    hidden.length = shown.length = 0;
    let mayBuild = true; // At most one copy per frame.
    for (const [root, entry] of tracked) {
      if (!drawnInScene(root, scene)) continue;
      let ready = true;
      for (const overlay of entry.overlays) if (!overlay.parent || !overlay.material.map || !drawnInScene(overlay, scene) || !drawnFirst(overlay.parent)) { ready = false; break; }
      if (!ready) continue; // Still loading, partly hidden or beside unbatched stones: the overlays know how to draw that.
      if (!unchanged(entry)) { // Wait one settled frame before copying.
        entry.merged?.dispose(); entry.merged = null; entry.refused = false;
        continue;
      }
      if (!entry.merged) {
        if (entry.refused || !mayBuild) continue;
        mayBuild = false;
        entry.merged = window.FurniturePatternSurfaces?.mergeEngravings?.(root, entry.overlays) || null;
        if (!entry.merged) { entry.refused = true; stats.refused++; continue; }
        entry.merged.mesh.visible = false;
        root.add(entry.merged.mesh);
        entry.merged.mesh.matrixWorld.copy(root.matrixWorld); // A moved root moves its overlays too, which retires this copy.
        stats.builds++;
      }
      entry.merged.mesh.visible = true;
      shown.push(entry.merged.mesh);
      for (const overlay of entry.overlays) { overlay.visible = false; hidden.push(overlay); }
      stats.merged++; stats.drawsSaved += entry.overlays.length - 1;
    }
    return shown.length ? restore : null;
  }
  function restore() {
    for (const overlay of hidden) overlay.visible = true;
    for (const mesh of shown) mesh.visible = false;
    hidden.length = shown.length = 0;
  }

  function setEnabled(value) { enabled = value !== false; return enabled; }

  window.EngravingRenderBatches = Object.freeze({ track, release, suspendForRender, setEnabled, snapshot: () => ({ enabled, ...stats }) });
})();
