// Reusable festival dressings on ordinary editable furniture. No collision or exit changes.
(() => {
  'use strict';
  const dressingKeys = Object.freeze({
    'road-arch': 'festivalArch', bandstand: 'festivalStage', dancefloor: 'festivalDanceFloor',
    gifts: 'festivalGifts', ancestors: 'festivalAncestors', blossoms: 'festivalBlossoms',
    feast: 'festivalFeast', sweets: 'festivalSweets', masks: 'festivalMasks', bunting: 'festivalBunting',
  }); // Maps event dressings to the same editable JSON files used by ordinary furniture.
  const BLOSSOM_WINDOW_SWATCHES = Object.freeze([ // Third palette entries in the authored temple's stained-glass overpass windows.
    Object.freeze({ pattern:'blessed_blossom_balance', window:'first Balance', color:'#00ffff' }),
    Object.freeze({ pattern:'blessed_blossom_potential', window:'Potential', color:'#ff8000' }),
    Object.freeze({ pattern:'blessed_blossom_windswept', window:'Windswept', color:'#ffffff' }),
    Object.freeze({ pattern:'blessed_blossom_rebirth', window:'Rebirth', color:'#ffbf00' }),
    Object.freeze({ pattern:'blessed_blossom_balance', window:'second Balance', color:'#ffb3b3' }),
  ]); // Five distinct real temple colors; the Balance motif appears with cyan and pale-pink accents.
  const structureDressings = Object.freeze({festivalArch:'road-arch',festivalStage:'bandstand',festivalDanceFloor:'dancefloor',festivalDuelArena:'duel-arena'}); // Fresh editor placements have no explicit event dressing field.
  function refreshFeast() { window.FurnitureTableSystem?.refreshServices?.(); }
  function alignBlossomVaseToTable(root) {
    const placement = root?.userData?.festivalBlossomPlacement; // A host may start as a full-height fallback then acquire the real authored table.
    if (!placement || placement.group.userData.festivalDisposed || root.userData.authoredFurnitureDisposed) return;
    const table = root.userData.authoredFurnitureData; // The ACTUAL transformed runtime recipe; FurnitureVesselRuntime halves tableSmall's height.
    const slabs = (table?.parts || []).filter(part => part.kind === 'box' && Math.abs(Number(part.transform?.sx) || 0) >= 0.4
      && Math.abs(Number(part.transform?.sz) || 0) >= 0.4 && Math.abs(Number(part.transform?.sy) || 0) <= 0.2); // Exclude legs/accessories.
    if (!slabs.length) return; // Procedural fallback remains aligned to its own full-height surface until authored upgrade.
    const tabletopY = Math.max(...slabs.map(part => Number(part.transform.y) + Math.abs(Number(part.transform.sy)) * 0.5)); // Height used by rendered table.
    const cup = placement.vasePart.transform; // Independent pot size from the authored furniture file.
    const vaseBottomY = Number(cup.y) - Math.abs(Number(cup.sy)) * 0.5;
    if (!Number.isFinite(tabletopY) || !Number.isFinite(vaseBottomY)) return;
    placement.group.position.y = tabletopY - vaseBottomY; // Move pot and flower TOGETHER to make actual contact.
    if (root.userData.festivalBlossomVase) Object.assign(root.userData.festivalBlossomVase, {
      tabletopY, vaseBottomY: vaseBottomY + placement.group.position.y, tabletopGap: 0, alignment: 'runtime-tabletop'
    }); // In-game diagnostics for mobile players and regression testing.
  }
  function syncTownAuthoredRails(root) {
    const data=root?.userData, elevation=window.HobunjiWalkableElevation;
    if(!data?.townAuthoredRailCollision||!root.parent||data.authoredFurnitureDisposed||!data.meshById?.size)return;
    // Register the final authored narrow colliders and the deck from its explicitly walkable part, never its fence.
    elevation?.registerFurnitureRails?.(root);
    if(data.townFestivalDeckId && [...data.meshById.values()].some(mesh=>mesh.userData?.authoredPart?.walkableElevation===true)){
      elevation?.registerObject?.(root,{id:data.townFestivalDeckId,kind:'festival-deck',area:'town',sourceKey:'festivalDuelArena'});
    }
  }
  function onAuthoredFurnitureReady(root) {
    if (!root || root.userData?.authoredFurnitureDisposed) return;
    alignBlossomVaseToTable(root); // Re-align after asynchronous temporary-table replacement.
    syncTownAuthoredRails(root); // The ordinary town placement already set the final transform.
    const span = root.userData?.festivalArchSpan; // The arch still reparents its meshes after cold upgrade.
    if (!span) return;
    for (const mesh of root.userData.meshById?.values?.() || []) if (mesh.parent !== span) span.add(mesh);
    root.updateMatrixWorld?.(true);
  }
  function decorate(root, record) {
    const THREE = window.THREE; // Same renderer used by game and editor preview.
    if (record.festivalWeatherFire) { root.userData ||= {}; root.userData.festivalWeatherFire = true; } // Identifies only festival outdoor fires for rain suppression.
    const dressing = record.festivalDecoration || structureDressings[record.key]; // Standalone structural furniture also participates in festival setup/disposal without event-only metadata.
    if (!THREE || (!dressing && !record.activity)) return;
    const group = new THREE.Group(); // Owned by the prop; rebuilding/disposal follows its normal lifecycle.
    group.name = 'festival-dressing';
    if (structureDressings[record.key]) root.userData.festivalStructure = true; // Structural materials/geometries are instance-owned and follow the same festival disposal lifecycle.
    if (record.key === 'festivalArch') {
      const span = new THREE.Group(); // Intrinsic clear-span scaling stays separate from the editor's placement/gizmo scale.
      span.name = 'festival-arch-span';
      span.scale.x = Math.max(2, Math.min(9, Number(record.festivalArchWidth) || 4)) / 4;
      root.add(span);
      root.userData.festivalArchSpan = span; // Retained across an in-place authored upgrade; root placement transforms remain unchanged.
      onAuthoredFurnitureReady(root);
    }
    const color = record.festivalColor || '#caa45c'; // Used by the optional activity sign.
    const furnitureKey = dressingKeys[dressing]; // Shared authored assembly, also listed in the furniture editor.
    if (furnitureKey && !structureDressings[record.key]) {
      const addDressing = data => {
        if (!data || group.userData.festivalDisposed) return;
        const visual = window.AuthoredFurniture.buildGroup(data, color); // Uses permanent furniture's PNG/stretch material and geometry pipeline.
        group.add(visual);
        if (dressing === 'blossoms') {
          const rawIndex=Number(record.blossomVariant);
          const index=Number.isInteger(rawIndex) ? ((rawIndex % BLOSSOM_WINDOW_SWATCHES.length) + BLOSSOM_WINDOW_SWATCHES.length) % BLOSSOM_WINDOW_SWATCHES.length : 0; // Use authored variant so moving tables preserves their colors.
          const swatch=BLOSSOM_WINDOW_SWATCHES[index];
          const vasePart=data.parts?.find(part=>part.id==='blossom-vase'); // Pottery placement is independent of whether the optional foliage generator succeeds.
          root.userData.festivalBlossomVase={variant:index,color:swatch.color,templePattern:swatch.pattern,source:'temple-window-overpass',flowerScale:0.25,foliageReady:false};
          if (vasePart) {
            root.userData.festivalBlossomPlacement={group,vasePart}; // The pot and plant share one shift even across late authored table upgrades.
            alignBlossomVaseToTable(root);
          } else {
            window.__farmLog?.('Five Blossoms authored pottery is missing blossom-vase.', 'warn'); // Mobile log catches a malformed furniture export.
          }
          const tree=window.FoliageGenerator?.buildPottedBlossomTreeMesh?.(record.id || 'blossom-vase',swatch.color);
          if (tree) {
            tree.name='festival-blossom-sapling';
            const cupHeight=Math.abs(Number(vasePart?.transform?.sy)||0.2); // Quarter-sized stalk's planting depth follows the full-size pottery height.
            const cupMidY=Number(vasePart?.transform?.y)||0.63; // Plant the smaller bloom just inside the vase rim, not entirely below it.
            tree.position.y=cupMidY+cupHeight*0.32; // Stem emerges visibly above the upper cup.
            tree.traverse?.(child=>{
              if (child.geometry) child.userData.festivalSharedFoliage=true; // Skip shared foliage-cache GPU disposal when this festival prop is removed.
            });
            group.add(tree);
            root.userData.festivalBlossomVase.foliageReady=true;
          } else {
            window.__farmLog?.('Five Blossoms vase is missing FoliageGenerator.buildPottedBlossomTreeMesh.', 'warn'); // Visible in-game diagnostics on mobile.
          }
        }
        if (dressing === 'ancestors') void window.FestivalAncestorFigures?.decorate?.(group,record,visual); // Swap old primitives only after a real NPC statue successfully bakes.
        window.FurnitureTableSystem?.refreshServices?.();
      }; // Only dressing assemblies are appended; structural furniture already comes through the normal furniture builder.
      const data = window.AuthoredFurniture?.peek?.(furnitureKey); // Avoids asynchronous work when preload has completed.
      if (data) addDressing(data);
      else window.AuthoredFurniture?.load?.(furnitureKey).then(addDressing);
    }
    group.userData.festivalMaterials = []; // Sign materials are owned here; authored dressing materials are disposed below.
    if (record.activity && record.showActivitySign !== false && !['road-arch', 'bandstand', 'dancefloor', 'six-pot-feast'].includes(dressing) && window.HobunjiSpritePngSurface) {
      const canvas = document.createElement('canvas'); // Text is generated locally, so no external texture/CORS request is needed.
      canvas.width = 512; canvas.height = 96;
      const context = canvas.getContext('2d');
      const activityLabel = record.activity.label || window.FestivalCalendar?.activityLabels[record.activity.type] || record.activity.type; // Reused when the game font finishes loading.
      const paintActivitySign = () => { // Repaints the same canvas used by the existing GPU texture.
        context.clearRect(0, 0, 512, 96);
        context.fillStyle = '#17241fed'; context.fillRect(0, 0, 512, 96);
        context.strokeStyle = color; context.lineWidth = 6; context.strokeRect(3, 3, 506, 90);
        context.fillStyle = '#fff5dc';
        context.font = 'bold 28px ' + getComputedStyle(document.body).fontFamily;
        context.textAlign = 'center'; context.textBaseline = 'middle';
        context.fillText(activityLabel, 256, 48, 480);
      };
      paintActivitySign();
      const texture = window.HobunjiSpritePngSurface.makeCanvasTexture(THREE, canvas, 'festival-sign');
      const surface = window.HobunjiSpritePngSurface.makeMaterial(THREE, texture, 'festival-sign', { side: THREE.DoubleSide });
      group.userData.festivalMaterials.push(surface);
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.8, .34), surface);
      sign.position.set(0, 1.45, .06);
      const parentRotation = new THREE.Quaternion(); // Reused at render time to keep the sign readable despite authored prop rotation.
      sign.onBeforeRender = (_renderer, _scene, camera) => { group.getWorldQuaternion(parentRotation); sign.quaternion.copy(parentRotation.invert()).multiply(camera.quaternion); };
      group.add(sign);
      group.userData.festivalTexture = texture;
      // Canvas textures do not automatically repaint after a late web-font load.
      const fontReady = document.fonts?.load?.('bold 28px "KhymeryyanRomanLetters+Numbers"'); // Resolves the real gameplay font before refreshing any cached sign.
      fontReady?.then(() => {
        if (group.userData.festivalDisposed) return; // Never revive GPU resources after a removed festival layout.
        paintActivitySign();
        texture.needsUpdate = true;
      }).catch(() => { /* Keep the initial readable fallback if the font cannot load. */ });
    }
    root.add(group);
  }
  function dispose(root) {
    if (root?.userData?.townFestivalDeckId) window.HobunjiWalkableElevation?.unregister?.(root.userData.townFestivalDeckId); // Never leave a phantom deck after layout teardown.
    if (root?.userData) root.userData.festivalBlossomPlacement=null; // Prevent stale table upgrade callbacks from moving a removed vase.
    window.FestivalAncestorFigures?.dispose?.(root); // Cancel pending statue bakes and clean up owned NPC rigs.
    const materials = new Set(), textures = new Set(), geometries = new Set(); // Prevents duplicate disposal when structural roots also contain a dressing/sign group.
    root?.traverse?.(object => {
      if (!object.userData?.festivalStructure && object.name !== 'festival-dressing') return;
      if (object.userData.festivalDisposed) return;
      object.userData.festivalDisposed = true; // Cancels pending dressing loads when a scene/layout is replaced.
      if (object.userData.festivalStructure) object.userData.authoredFurnitureDisposed = true; // Prevents the normal async furniture upgrade from rebuilding a removed structure.
      object.traverse(child => {
        if (child.userData?.festivalSharedFoliage) return; // These cached variants are still used by other vases and later festival rebuilds.
        if (child.geometry && !geometries.has(child.geometry)) { geometries.add(child.geometry); child.geometry.dispose?.(); }
        const childMaterials = Array.isArray(child.material) ? child.material : child.material ? [child.material] : []; // Only these festival-owned assemblies are traversed; host tables keep their own lifecycle.
        for (const material of childMaterials) {
          if (materials.has(material)) continue;
          materials.add(material);
          if (material.map && !textures.has(material.map)) { textures.add(material.map); material.map.dispose?.(); }
          material.dispose?.();
        }
      });
      object.userData.festivalMaterials = null;
      object.userData.festivalTexture = null;
    });
  }
  window.FestivalProps = { decorate, dispose, refreshFeast, dressingKeys, blossomWindowSwatches:BLOSSOM_WINDOW_SWATCHES, onAuthoredFurnitureReady }; // Palette is inspectable in game/debug tooling.
})();
