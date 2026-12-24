// Key Statue sculpture: a frozen, carved Harlyao Ghost Army soldier.
// Only the sculpture changes. KeyStatues and Shattercasks still own the authored
// prop's existing grip points, hitbox, carry/retrieval, plinth and respawn rules.
(() => {
  'use strict';
  const TARGET_HEIGHT = 1.12; // Matches keyStatue.json's 1.12-high authored carryable hitbox.
  const TARGET_WIDTH = 0.56; // Keep sword, shoulders and head inside a compact statuette silhouette.
  const TARGET_DEPTH = 0.42; // The portrait and blade remain close to the original pedestal footprint.
  const entries = new Set(); // One record per live key-statue prop; asynchronous work can be canceled.
  let ready = 0, failed = 0, lastError = ''; // Mobile-visible counters for portrait and weapon asset failures.
  const random = () => window.GameRandom?.random?.() ?? Math.random();

  // Only statue rosters omit headwear. Live marchers and skeletons keep their original gear.
  const HEADWEAR_SLOTS=new Set(['hat','hood','mask','headwear']); // Canonical equipped and metal armor slots.
  function withoutHeadwear(roster) {
    const slots={...roster.cosmeticSlots};
    const headIds=new Set(Object.keys(slots).filter(id=>HEADWEAR_SLOTS.has(slots[id])));
    const metalArmorItems=(roster.metalArmorItems||[]).filter(item=>{
      if(!HEADWEAR_SLOTS.has(item?.slot))return true;
      for(const id of [item.baseCosmeticId,item.cosmeticId])if(id)headIds.add(id);
      return false;
    });
    for(const id of headIds)delete slots[id];
    const appliedDyes={...roster.appliedDyes};
    for(const tint of ['HAT','HOOD','MASK'])delete appliedDyes[tint];
    return {...roster,cosmeticSlots:slots,metalArmorItems,appliedDyes,
      equippedCosmetics:(roster.equippedCosmetics||[]).filter(id=>!headIds.has(id))};
  }

  // Both pools are exactly those used by HarlyaoNightMarch: a living Harlyao
  // portrait wearing the skeleton minions' same armor/overwear/bandolier pool,
  // and a native-copper melee weapon from MinionCombat.defaultWeaponShapes.
  function rollSoldier(id) {
    const minions = window.MinionCombat;
    if (!minions?.rollRoster || !minions?.defaultWeaponShapes?.length) return null;
    const roster = withoutHeadwear(minions.rollRoster('harlyao', 'Harlyao Ghost Army Soldier', {
      gender: 'male', equipmentSpeciesId: 'harlyao-skeleton',
    }));
    roster.appearance={...roster.appearance,randomSeed:'key-statue:'+id}; // Distinct portrait per dispenser, stable across recall.
    window.BanditCombat?.ensureEnemyPants?.(roster); // The actual Ghost Army's hostile-avatar builder provides matching pants from its ordinary garment pool.
    const shapes = minions.defaultWeaponShapes;
    const shapeKey = shapes[Math.min(shapes.length - 1,Math.floor(Math.max(0,random()) * shapes.length))];
    const metalKey = 'nativeCopper'; // Same metal selection as the marching army's configuration.
    const weaponKey = shapeKey + '_' + metalKey; // game.js craftedToolItemKey: the generated per-metal entry is the one with a world sprite (base modular shapes have none).
    return {id:String(id),roster,shapeKey,metalKey,weaponKey};
  }

  function disposeEntry(entry) {
    if (!entry || entry.disposed) return;
    entry.disposed = true;
    entries.delete(entry);
    entry.figure && window.FestivalAncestorFigures?.disposeFigure?.(entry.figure);
    entry.visual?.parent?.remove?.(entry.visual);
    for(const [mesh,visible] of entry.legacy || []) mesh.visible = visible;
    if(entry.group?.userData?.ghostArmyKeyStatue===entry){
      delete entry.group.userData.ghostArmyKeyStatue;
      delete entry.group.userData.ghostArmyStatueInfo; // An abandoned Burden must not report the old soldier as visually present.
    }
    entry.figure=null;entry.visual=null;
  }
  function dispose(group) {
    const entry=group?.userData?.ghostArmyKeyStatue;
    if(entry)disposeEntry(entry);
  }

  // Resolve the real equipped weapon sprite; the shared static furniture baker
  // owns its silhouette, hand attachment, stone finish and disposal.
  async function weaponMask(spec) {
    const tools = window.CharacterHeldTools;
    const tool=tools?.makeToolPlaneMesh?.(spec.weaponKey,{holder:{weaponMasteryLevel:0}});
    const livePlane=tool?.userData?.toolPlane;
    try {
    const definition=window.Combat?.deps?.TOOL_ITEM_DEFS?.[spec.weaponKey]
      ||window.Combat?.deps?.TOOL_ITEM_DEFS?.[spec.shapeKey];
    const isReady=image=>Number(image?.naturalWidth||image?.width)>0
      &&Number(image?.naturalHeight||image?.height)>0&&image?.complete!==false; // Reject a still-loading HTMLImageElement even if its width attribute is set.
    let image=definition?.modular ? null : livePlane?.material?.map?.image; // A modular weapon's blank initial composition canvas is not final authored art.
    const path=definition?.sprite||spec.shapeKey+'.png'; // Source identity used by the frozen weapon piece.
    const tryMask=candidate=>{
      if(!isReady(candidate))return null;
      try{return window.HobunjiStatueCarving.weaponMask(candidate,path);}
      catch(error){
        // A shared texture may not be canvas-readable (e.g. a CDN redirect).
        lastError='Weapon silhouette: '+String(error?.message||error);
        return null;
      }
    };
    const existing=tryMask(image);
    if(existing)return existing;
    if(!definition?.sprite)return null;
    image=await new Promise(resolve=>{
      const candidate=new Image();
      candidate.crossOrigin='anonymous'; // Set before src for redirected GitHack assets.
      candidate.onload=()=>resolve(candidate);
      candidate.onerror=()=>resolve(null);
      candidate.src=definition.sprite;
    });
    return tryMask(image);
    } finally {
      tool?.traverse?.(node=>{ // Temporary held-tool meshes are never part of the static world sculpture.
        if(!node.isMesh)return;
        if(!node.userData?.sharedToolGeometry)node.geometry?.dispose?.();
        for(const mat of Array.isArray(node.material)?node.material:[node.material])mat?.dispose?.();
      }); // Preserve CharacterHeldTools' shared source textures and modular geometries.
    }
  }

  function fitSculpture(THREE,root) {
    root.updateMatrixWorld?.(true);
    const all=new THREE.Box3().setFromObject(root),body=new THREE.Box3();let measured=false;
    root.traverse?.(node=>{ // Size the soldier, not the stance: a long spear or an outstretched hand must not shrink its owner.
      const ownPiece=node.userData?.statuePieceId||node.parent?.userData?.statuePieceId||''; // GLB meshes and rear faces sit under their piece.
      if(!node.isMesh||!ownPiece||/^statue_(weapon_|right_hand|left_hand)/.test(ownPiece))return;
      node.geometry.computeBoundingBox();body.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));measured=true;
    });
    const bounds=measured?body:all;
    const size=new THREE.Vector3();bounds.getSize(size);
    if(!Number.isFinite(size.y)||size.y<=0)return false;
    const ratio=Math.min(TARGET_HEIGHT/size.y,TARGET_WIDTH/Math.max(0.01,size.x),
      TARGET_DEPTH/Math.max(0.01,size.z));
    root.scale.setScalar(ratio);
    root.position.set(-(bounds.min.x+bounds.max.x)*0.5*ratio,-all.min.y*ratio,
      -(bounds.min.z+bounds.max.z)*0.5*ratio); // Ground the feet on the old pedestal, never below the physics hitbox.
    root.userData.ghostArmyCarvingSize={height:+(size.y*ratio).toFixed(3),
      width:+(size.x*ratio).toFixed(3),depth:+(size.z*ratio).toFixed(3),scale:ratio};
    return true;
  }

  async function decorate(group,spec) {
    if(!group?.isObject3D||!spec?.roster?.appearance)return false;
    dispose(group);
    const entry={group,spec,legacy:group.children.map(mesh=>[mesh,mesh.visible]),visual:null,figure:null,disposed:false};
    entries.add(entry);
    group.userData ||= {};
    group.userData.ghostArmyKeyStatue=entry;
    try{
      const artist=window.FestivalAncestorFigures,THREE=window.THREE;
      if(!artist?.createCarvedFigure||!THREE?.Box3)
        throw new Error('Tzizkhanash portrait/stone renderer is unavailable');
      await window.ProceduralMaskPatterns?.ready; // Match BanditCombat's final portrait dependencies, without a live enemy or update loop.
      if(entry.disposed)return false;
      const dressed=window.MetalArmorSystem?.decorateAvatarDataWithMetalArmor?.(
        spec.roster,spec.roster.metalArmorItems||[]) || spec.roster; // The actual army's metal-and-Temper treatment, not plain sprite cosmetics.
      const weapon=await weaponMask(spec);
      if(entry.disposed)return false;
      const figure=await artist.createCarvedFigure(dressed,{
        id:'key-statue-'+spec.id,
        pose:{x:0,z:0,scale:1,tilt:0,head:0.07,handRise:0.11},
        prepareProfile:profile=>window.BanditCombat?.applyRosterDyesToProfile?.(profile,spec.roster),
        weapons:weapon?[{...weapon,centerAtGrip:true}]:[],stoneMode:'ruin',isCanceled:()=>entry.disposed,armorPrepared:true,weaponKey:weapon?spec.weaponKey:null,
      });
      if(entry.disposed){artist.disposeFigure?.(figure);return false;}
      entry.figure=figure;
      const display=new THREE.Group();display.name='key_statue_harlyao_ghost_army_soldier';
      display.add(figure.model);
      if(!fitSculpture(THREE,display))throw new Error('Could not measure Harlyao soldier portrait bounds');
      if(entry.disposed)return false;
      group.add(display);entry.visual=display;
      for(const [original] of entry.legacy)original.visible=false; // No abstract primitive statue shows through the carved soldier.
      group.userData.ghostArmyStatueInfo={
        species:spec.roster.appearance.speciesId,weaponShape:spec.shapeKey,
        clothing:[...(spec.roster.equippedCosmetics||[])],size:display.userData.ghostArmyCarvingSize,
        weaponVisible:!!weapon,carvingSource:figure.model.userData.statueCarvingSource,stoneMode:'ruin',
      }; // Mobile inspection follows the moving Burden into hands or onto the defended plinth.
      ready++;
      return true;
    }catch(error){
      lastError=String(error?.message||error);failed++;
      console.warn('[KeyStatueFigures] could not carve Harlyao soldier',error);
      disposeEntry(entry); // Retain the authored emergency fallback so a missing cosmetic cannot block the puzzle.
      return false;
    }
  }
  function debugSnapshot() {
    return {active:entries.size,ready,failed,lastError,
      soldiers:[...entries].map(e=>({id:e.spec.id,shape:e.spec.shapeKey,ready:!!e.visual,
        size:e.visual?.userData?.ghostArmyCarvingSize||null}))};
  }
  window.KeyStatueFigures=Object.freeze({rollSoldier,decorate,dispose,debugSnapshot,
    targetSize:Object.freeze({height:TARGET_HEIGHT,width:TARGET_WIDTH,depth:TARGET_DEPTH})});
  window.DevCompanion?.registerStateProvider?.('keyStatueFigures',debugSnapshot); // Mobile companion shows actual active carvers, chosen weapons, measured size and asset errors.
  window.__keyStatueFiguresDebug=debugSnapshot; // Also callable by Pixel Probe and game-side diagnostics.
})();
