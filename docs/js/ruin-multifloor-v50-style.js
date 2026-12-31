// RuinMultifloorV50Style — V50 stone panels and collectible engraving motifs for
// the shaft and hand-built puzzle wings. All physical walls remain on their
// existing voxel grids; these small, non-colliding reliefs are visual only.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RuinMultifloorV50Style=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';

  let activeKanthicLights=[]; // Only the currently mounted Kanthic shaft contributes to the shared darkness compositor.

  function chooseHubBrazierCell(hub,story) {
    const grid=hub.grid,o=hub.options,level=story*o.spacing; // The actual shaft's standing-support graph decides whether a brazier can exist.
    const lo=o.wall,hi=lo+o.shaft-1,mid=Math.floor((lo+hi)/2);
    const candidates=[[lo+3,mid-5],[mid+5,lo+3],[hi-3,mid+5],[mid-5,hi-3]]; // Gallery-side cells, never the central basin, door threshold, or narrow corridor.
    const ordered=candidates.slice(story%4).concat(candidates.slice(0,story%4));
    return ordered.find(([c,r])=>grid.canStand(c,r,level)&&!grid.isSolid(c,r,level+1))||null; // No invisible floating braziers on an unsupported floor.
  }

  const SANCTUM_DOOR_CLEARANCE=3.6; // Half the widest Great Door (4.5) plus its frame and half a giant sconce.
  function coversSanctumDoor(door,side,x,z) {
    if(!door||door.side!==side)return false;
    return Math.abs(side==='N'||side==='S'?x-door.x:z-door.z)<SANCTUM_DOOR_CLEARANCE;
  }

  function mountKanthicFixtures({accents,rec,ruin,hub,THREE,getPlayerY,showToast,onStateChange}){
    if(ruin.theme!=='kanthic')return null;
    const rootGroup=new THREE.Group(); // Session-owned, non-colliding fire furniture in the actual shaft.
    rootGroup.name='kanthic-shaft-fire-fixtures';rec.scene.add(rootGroup); // Keep fire furniture outside the engraved-masonry tree: its brackets must not acquire expensive wall-pattern atlases.
    const grid=hub.grid,o=hub.options,lights=[],flames=[],towerFixtures=[]; // Shared source list and cleanup handles for Kanthic sconces; checkpoint travel owns every shaft brazier.
    const stone=root.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#766b62'
    })||new THREE.MeshBasicMaterial({color:0x766b62}); // Use the same PNG stone as the ruin itself.
    const bronze=root.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillEnabled:true,
      materialFillColor:'#66442c',materialFillMode:'always',color:'#66442c'
    })||new THREE.MeshBasicMaterial({color:0x66442c}); // Warm metallic fittings remain stone-textured on unlit phones.
    const fire=new THREE.MeshBasicMaterial({color:0xff8b31}); // Emissive-looking geometry stays visible under the new firelight mask.
    const bracketGeo=new THREE.BoxGeometry(.95,.3,.65),armGeo=new THREE.BoxGeometry(.22,.8,.4); // Reused by every giant wall and moving-tower sconce.
    const sconceBowlGeo=new THREE.CylinderGeometry(.55,.39,.29,10),flameGeo=new THREE.ConeGeometry(.31,1.05,7); // Shared sconces keep draw and allocation counts bounded.
    const geometries=[bracketGeo,armGeo,sconceBowlGeo,flameGeo]; // The universal checkpoint system owns freestanding shaft brazier meshes.
    const materials=[stone,bronze,fire]; // No global material registry or extra WebGL PointLights.
    const worldPoint=new THREE.Vector3(); // Reused to track light emitters attached to rotating/elevating obelisk towers.
    const floorRoots=new Map(); // Hides decorative sconces above the current level, matching existing shaft-wing rendering.
    function floorRoot(story){
      if(!floorRoots.has(story)){
        const group=new THREE.Group(); // One visibility switch per story instead of per light.
        group.name='kanthic-fire-story-'+story;floorRoots.set(story,group);rootGroup.add(group);
      }
      return floorRoots.get(story);
    }
    function addMesh(parent,name,geo,mat,x,y,z){
      const mesh=new THREE.Mesh(geo,mat); // Visual-only mesh; never enters the ruin's interaction or projectile collision footprints.
      mesh.name=name;mesh.position.set(x,y,z);mesh.userData.devRuinFootprintIgnore=true;parent.add(mesh);
      return mesh;
    }
    function sconce(parent,x,y,z,dx,dz,story,tower=false){
      const group=new THREE.Group(); // Mounted against a real interior masonry face (or a moving obelisk holder).
      group.name=tower?'kanthic-tower-giant-sconce':'kanthic-wall-giant-sconce';
      group.position.set(x,y,z);group.rotation.y=Math.atan2(dx,dz);group.userData.devRuinFootprintIgnore=true;parent.add(group);
      addMesh(group,'sconce-wall-bracket',bracketGeo,stone,0,-.58,.17);
      addMesh(group,'sconce-protruding-arm',armGeo,bronze,0,-.23,.39);
      const bowl=addMesh(group,'sconce-fire-bowl',sconceBowlGeo,bronze,0,-.32,.67); // The rounded bowl needs generated ink; the flat masonry brackets and fire stay out.
      bowl.layers?.enable?.(root.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
      bowl.userData.shellOutline=true;
      const flameAnchor=new THREE.Group(); // Every large sconce reuses the player's authentic fire emitter at a reduced particle rate.
      flameAnchor.name='kanthic-sconce-fire';flameAnchor.position.set(0,.08,.69);group.add(flameAnchor);
      flameAnchor.userData.torchIgnitionBounds=[-.32,-.08,-.32,.32,.70,.32]; // Real wall flame, not rune glow or distant darkness mask.
      flameAnchor.userData.torchIgnitionCoverParent=true; // Its own bracket can be contacted; unrelated masonry still blocks.
      const effect=root.PersistentGroundFire?.attachCampfireFlame?.(flameAnchor,{scale:1.15,rateScale:.24});
      if(effect)flames.push(effect);
      else addMesh(flameAnchor,'sconce-flame-fallback',flameGeo,fire,0,.21,0); // Authoring previews without the particle module still show a flame.
      const source={x:0,y:0,z:0,anchor:group,flameAnchor,story,floorY:grid.levelToY(story*o.spacing),
        radius:tower?1.05:0.85,strength:tower?.32:.26,color:[255,121,41],active:true}; // The shared Kanthic compositor uses flameAnchor for depth-tested emission and near-player light.
      lights.push(source);return group;
    }
    const wallNormals=[{side:'N',dx:0,dz:1},{side:'E',dx:-1,dz:0},
      {side:'S',dx:0,dz:-1},{side:'W',dx:1,dz:0}]; // All normals point from the solid wall into the playable shaft.
    for(let story=0;story<o.floors;story++){
      const height=Math.max(0,Math.min(4,Math.max(2,Math.floor(o.spacing*.35)),grid.levels-3-story*o.spacing)); // Leave clearance for the flame itself beneath the shaft roof, not just its mounting bracket.
      const level=story*o.spacing+height;
      if(level>=grid.levels-1)continue;
      for(const normal of wallNormals){
        const slots=story%2===0?[.34,.66]:[.5]; // Alternating pairs make the immense vertical walls legible without a grid of hundreds of lights.
        for(const fraction of slots){
          const along=o.wall+Math.floor((o.shaft-1)*fraction);
          const cellC=normal.side==='E'?o.wall+o.shaft:normal.side==='W'?o.wall-1:along;
          const cellR=normal.side==='N'?o.wall-1:normal.side==='S'?o.wall+o.shaft:along; // Select the masonry cell outside the hollow shaft, then face its adjacent empty cell.
          const openC=cellC+normal.dx,openR=cellR+normal.dz;
          if(!grid.isSolid(cellC,cellR,level)||grid.isSolid(openC,openR,level))continue; // No fixture over a portal or on clipped octagon corners.
          const x=grid.colToX(cellC+.5+normal.dx*.53),z=grid.rowToZ(cellR+.5+normal.dz*.53);
          if(story===0&&coversSanctumDoor(ruin.shaftSanctumDoorSite,normal.side,x,z))continue; // The Great Door owns its stretch of ground-story wall.
          sconce(floorRoot(story),x,grid.levelToY(level+.5),z,normal.dx,normal.dz,story);
        }
      }
    }
    for(const floor of ruin.shaftHubPlan?.floors||[])for(const wing of floor.wings||[]){
      const room=wing.rooms?.[0]; // Place one modest sconce in each outer wing, leaving the shaft as the brightest architectural landmark.
      if(!room||room.w<5||room.d<5)continue;
      const x=room.x+Math.max(2,Math.floor(room.w*.3)),z=room.z+.13; // The northern interior face is inset from its corner and stays clear of the central doorway.
      sconce(floorRoot(floor.floor),x,floor.y+2.05,z,0,1,floor.floor);
    }
    for(const pillar of hub.obelisks?.pillars||[]){
      if(!['A','D'].includes(pillar.name))continue; // Two luminous tower sides per story are enough to mark the moving shaft mechanisms.
      const holder=rec.scene.getObjectByName?.(pillar.id); // The live obelisk holder owns the motion; lights follow its animated transform.
      if(!holder)continue;
      const front=pillar.name==='A'?1:-1;
      const fixture=sconce(holder,0,-1.65,front*2.08,0,front,pillar.story,true);
      towerFixtures.push(fixture); // Explicitly detach from a different runtime's owner before it is destroyed.
    }
    // Every story's freestanding brazier is now owned by RuinCheckpointTravel.
    // Kanthic retains its wall and tower sconces, without placing an overlapping orange bowl.
    const sconceCount=lights.filter(light=>!!light.anchor).length; // Fixture diagnostics count sconces only; goal braziers are a separate category.
    const requiredWingLights=ruin.shaftLayerRuntime?.lightSources?.()||[]; // Existing required wing brazier records, activated by their actual puzzle completion handlers.
    const nativeGoalLights=ruin.nativeV50Runtime?.lightSources?.()||[]; // Native upper-floor goals reveal stone using their actual support Y.
    lights.push(...requiredWingLights,...nativeGoalLights);
    activeKanthicLights=lights;
    let lastTick=0; // Particle emitters share the existing shaft-style render tick rather than starting an independent loop.
    const tick=()=>{
      const now=typeof performance!=='undefined'?performance.now():Date.now(),dt=lastTick?Math.min(.05,Math.max(0,(now-lastTick)/1000)):0;
      lastTick=now;
      for(const effect of flames)effect.update?.(dt);
      const playerY=Number(getPlayerY?.());
      if(Number.isFinite(playerY))for(const [story,group] of floorRoots)group.visible=grid.levelToY(story*o.spacing)<=playerY+.8;
      for(const source of lights)if(source.anchor?.getWorldPosition){
        (source.flameAnchor||source.anchor).getWorldPosition(worldPoint);
        source.x=worldPoint.x;source.y=worldPoint.y;source.z=worldPoint.z;
      }
    };
    tick(); // Populate moving-tower light positions on the very first draw.
    const dispose=()=>{
      for(const effect of flames)effect.dispose?.();
      for(const fixture of towerFixtures)fixture.parent?.remove(fixture);
      if(activeKanthicLights===lights)activeKanthicLights=[];
      for(const geo of geometries)geo.dispose();
      for(const mat of materials)mat.dispose();
      rootGroup.parent?.remove(rootGroup);
    };
    return {tick,dispose,lights,braziers:0,sconces:sconceCount,
      requiredBraziers:requiredWingLights.length+nativeGoalLights.length}; // Universal shaft checkpoints contribute their own white light list, without duplication.
  }
  function apply({rec,ruin,hub,seed,THREE,getPlayerY,routeTiles=[],showToast,onStateChange}={}){
    if(!rec?.scene||!ruin?.localeRoot||!hub?.grid||!THREE?.Mesh)
      throw new Error('V50 multifloor wall style needs a mounted scene and shaft grid.');
    const accents=new THREE.Group(); // Owns the V50-style wall reliefs for cleanup on dungeon reroll.
    accents.name='ruin-v50-engraved-masonry';rec.scene.add(accents);
    root.FurniturePatternSurfaces?.setRuinAwardTarget?.(accents,ruin.localeRoot); // Late motifs grant to the playable ruin without circular serialized scene data.
    const kanthicFire=mountKanthicFixtures({accents,rec,ruin,hub,THREE,getPlayerY,showToast,onStateChange}); // Adds Kanthic-only hub and moving-tower fire without changing wing progression.
    if(kanthicFire){ruin.shaftConnection.kanthicSconces=kanthicFire.sconces;ruin.shaftConnection.kanthicOptionalBraziers=kanthicFire.braziers;
      ruin.shaftConnection.kanthicRequiredBrazierLights=kanthicFire.requiredBraziers;} // Mobile debug counts the expected completion-linked light sources.
    const stone=root.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',
      materialFillMode:'never',color:'#7a746b',
    })||new THREE.MeshBasicMaterial({color:0x7a746b}); // Same shared material factory and stone texture as original V50 walls.
    const wallFace=new THREE.BoxGeometry(.89,1.64,.055); // Thin geometry supports the existing engraving projection, rather than a new shader.
    const pilaster=new THREE.BoxGeometry(.35,2.25,.22); // Repeats the V50 narrow pillar rhythm along otherwise featureless corridor walls.
    const matrix=new THREE.Matrix4(),world=new THREE.Matrix4(),point=new THREE.Vector3();
    const wingTiles=new Map(); // Resolve each authored wing's real story-specific floor, never the flattened cells shared with other elevations.
    for(const floor of ruin.shaftHubPlan?.floors||[])for(const wing of floor.wings||[])
      if(typeof root.RuinLayerPlayable?.collect==='function')
        wingTiles.set(wing.id,root.RuinLayerPlayable.collect(wing));
    const entryTiles=new Set([...(ruin.entryFloorSet||[]),...routeTiles.map(([x,z])=>x+','+z)]); // Ground-floor stone entrance/corridor only; upper stories must not flip engraving placement.
    const corridorTiles=entryTiles.size?entryTiles:rec.floorSet;
    const floorGroups=new Map(),floorCounts=new Map(); // Each story's visual accents follow the same elevation visibility as generated wing rooms.
    let faces=0,pillars=0; // Exposed in the mobile ruin badge to confirm themed wall pieces were built.
    const MAX_PANELS=96,MAX_PILASTERS=24; // Global material/atlas budget for one entire multi-story ruin.
    const PER_STORY_PANELS=28,PER_STORY_PILASTERS=8; // Avoid using every accent on floor zero and leaving higher stories bare.
    function panel(x,y,z,aroundY=0,isPillar=false,story=0){
      let counts=floorCounts.get(story);
      if(!counts){counts={panels:0,pilasters:0};floorCounts.set(story,counts);}
      if(isPillar?(pillars>=MAX_PILASTERS||counts.pilasters>=PER_STORY_PILASTERS)
        :(faces>=MAX_PANELS||counts.panels>=PER_STORY_PANELS))return;
      let group=floorGroups.get(story);
      if(!group){
        group=new THREE.Group();
        group.name='ruin-v50-masonry-floor-'+story;
        group.userData.ruinStoryGroup=true; // Its "floor" name must not make RuinPatternSurfaceRules treat every wall panel as a floor.
        floorGroups.set(story,group);
        accents.add(group);
      }
      const mesh=new THREE.Mesh(isPillar?pilaster:wallFace,stone);
      mesh.name=isPillar?'v50 ruin wall pillar':'v50 ruin wall panel';
      mesh.userData.interiorRuinRole=isPillar?'pillar':'wall';
      mesh.userData.devRuinFootprintIgnore=true;
      mesh.position.set(x,y,z);mesh.rotation.y=aroundY;
      group.add(mesh);
      if(isPillar){pillars++;counts.pilasters++;}else{faces++;counts.panels++;}
      return mesh; // Callers that turn a panel into a coffin lid animate this very mesh.
    }
    rec.scene.updateMatrixWorld?.(true);
    rec.scene.traverse(node=>{
      if(!node.isInstancedMesh)return;
      const name=String(node.name||'');
      const corridor=name==='ruin-corridor-north-south-walls'||name==='ruin-corridor-east-west-walls';
      const wing=/^floor\d+-[NESW]-wall-(ns|ew)$/.test(name);
      if(!corridor&&!wing)return;
      const alongX=name.endsWith('wall-ns')||name.includes('north-south-walls');
      const alongZ=name.endsWith('wall-ew')||name.includes('east-west-walls');
      if(!alongX&&!alongZ)return;
      node.updateWorldMatrix?.(true,false);
      const count=Number(node.count)||0;
      for(let i=3;i<count;i+=8){ // Sparse authored-looking pattern rhythm; no one-mesh-per-wall-cell explosion.
        node.getMatrixAt(i,matrix);
        world.multiplyMatrices(node.matrixWorld,matrix);
        point.setFromMatrixPosition(world);
        const yaw=alongZ?Math.PI/2:0;
        const cellX=Math.floor(point.x),cellZ=Math.floor(point.z);
        const wingMatch=/^(floor\d+-[NESW])-wall-(ns|ew)$/.exec(name);
        const floorSet=(wingMatch&&wingTiles.get(wingMatch[1]))||(!wingMatch&&corridorTiles)||rec.floorSet; // World-space wall decorations face their actual room, not a floor that happens to overlap in 2D.
        const onMinus=alongX?floorSet.has(cellX+','+(cellZ-1))
          :floorSet.has((cellX-1)+','+cellZ);
        const onPlus=alongX?floorSet.has(cellX+','+(cellZ+1))
          :floorSet.has((cellX+1)+','+cellZ);
        const direction=onMinus&&!onPlus?-1:1;
        const offset=direction*.095;
        const storyMatch=/^floor(\d+)-/.exec(name);
        const story=storyMatch?Number(storyMatch[1]):0; // Upper authored-wing walls must not remain visible through the ground-floor ceiling.
        panel(point.x+(alongZ?offset:0),point.y,point.z+(alongX?offset:0),yaw,false,story);
        if(i%32===3)panel(point.x+(alongZ?direction*.17:0),point.y,
          point.z+(alongX?direction*.17:0),yaw,true,story);
      }
    });
    const grid=hub.grid,coffinSites=[]; // Candidate wall spots for the upright coffins (root/ruin-wall-coffins.js).
    for(let story=0;story<hub.options.floors;story++){
      const level=story*hub.options.spacing;
      for(let r=1;r<grid.rows-1;r++)for(let c=1;c<grid.cols-1;c++){
        if(!grid.isSolid(c,r,level))continue;
        for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
          if(grid.isSolid(c+dx,r+dz,level))continue;
          if(((c*31+r*17+story*13+seed)>>>0)%9!==0)continue;
          const x=grid.colToX(c+.5+dx*.52),z=grid.rowToZ(r+.5+dz*.52);
          const y=grid.levelToY(level+1.1),yaw=dx?Math.PI/2:0;
          const wallPanel=panel(x,y,z,yaw,false,story);
          if(wallPanel&&grid.isSolid(c+dx,r+dz,level-1)&&!grid.isSolid(c+dx,r+dz,level+1)) // Only walls with real floor in front can hold a coffin.
            coffinSites.push({key:story+':'+c+','+r+','+dx+','+dz,story,x,z,dx,dz,floorY:grid.levelToY(level),panel:wallPanel});
          if(((c+r+story) % 4)===0)panel(x+dx*.055,y,z+dz*.055,yaw,true,story);
        }
      }
    }
    // Select coffin lids BEFORE engraving: they are actual wall panels that must remain bare stone.
    const selectedCoffins=root.RuinWallCoffins?.pick?.(coffinSites,{seed,tier:ruin.tier||'hole'})||[];
    for(const site of selectedCoffins)if(site.panel?.userData){
      site.panel.userData.ruinNoPattern=true; // Re-engravings and rule edits preserve the exclusion.
      site.panel.userData.ruinWallCoffin=true;
    }
    const traditionGlyph=root.SpecialHarlyaoLiches?.defFor?.(ruin.theme)?.glyph;
    const special=ruin.specialBoss?{
      specialBoss:true,
      patternId:ruin.specialGlyph,
      ink:ruin.specialBodyColor3,
    }:traditionGlyph?{tradition:true,patternId:traditionGlyph,ink:ruin.lichColor||null}:undefined; // Named-lich masonry shares the original wall-ink selection; every other ruin carries its own tradition's glyph.
    const ids=root.FurniturePatternSurfaces?.decorateRuin?.(accents,seed,special)||[];
    // Broad walls of the shaft and the puzzle wings: real flat faces (js/ruin-wall-faces.js), one mesh each in a group
    // flagged ruinFeatureWalls, engraved exactly like the older V50 rooms. Only those groups, never the plain strips or
    // climb markings beside them.
    const featureGroups=[];rec.scene.traverse?.(node=>{
      if(node.userData?.ruinFeatureWalls===true)featureGroups.push(node);
      // Actual structural undersides only; a ceiling rail, rope mount or floor never enters this set.
      if(ruin.theme==='kanthic'&&node.isMesh&&!node.isInstancedMesh&&/^(ruin-(?:room|wing-corridor|native-room)-ceiling-|ruin-corridor-ceiling$|shaft-hub-ledges$)/.test(node.name||'')){
        node.userData.ruinCeilingPattern=true;featureGroups.push(node);
      }
    });
    const wallIds=new Set();
    const decorateWalls=group=>{
      root.FurniturePatternSurfaces?.setRuinAwardTarget?.(group,ruin.localeRoot); // Broad wall groups are separate visual subtrees.
      for(const id of root.FurniturePatternSurfaces?.decorateRuin?.(group,seed,special)||[])wallIds.add(id);
    };
    const playerPoint=()=>{const d=root.Combat?.deps,t=Number(d?.TILE)||64;return d?.player?{x:d.player.x/t,z:d.player.y/t}:null;};
    // Walls are engraved room by room as the player moves (js/ruin-wall-engraving.js); ceilings are done up front.
    const wallEngraving=root.RuinWallEngraving?.create?.({THREE,plan:ruin.shaftHubPlan,groups:featureGroups,decorate:decorateWalls,
      getPosition:()=>{const p=playerPoint();return p&&{x:p.x,y:Number(getPlayerY?.()),z:p.z};}});
    for(const group of featureGroups)if(!wallEngraving||group.userData.ruinCeilingPattern)decorateWalls(group);
    wallEngraving?.tick();
    const original=ruin.localeRoot.userData||{};
    original.ruinPatternIds=[...new Set([...(original.ruinPatternIds||[]),...ids,...wallIds])];
    ruin.shaftConnection.patternedWallPanels=faces;
    ruin.shaftConnection.patternedPilasters=pillars;
    ruin.shaftConnection.patternIds=ids.length;
    ruin.shaftConnection.patternedFeatureWalls=wallIds.size; // Engraving motifs on the walls of the player's starting room.
    const coffins=root.RuinWallCoffins?.mount?.({THREE,sites:coffinSites,seed,tier:ruin.tier||'hole',
      getPlayerY,getPlayerPosition:playerPoint,isActive:()=>root.GridTileAccessors?.getCurrentArea?.()==='map_i_dev_random_ruin'});
    ruin.shaftConnection.wallCoffins=coffins?.coffins?.length||0;
    let lastCoffinMs=performance.now();
    const tick=()=>{
      const nowMs=performance.now(),coffinDt=Math.min(.1,(nowMs-lastCoffinMs)/1000);lastCoffinMs=nowMs;
      coffins?.update(coffinDt); // Lids open as you approach; one skeleton at a time.
      {const feet=Number(getPlayerY?.());if(coffins&&Number.isFinite(feet))for(const c of coffins.coffins){const show=c.site.floorY<=feet+.8;c.wall.visible=show&&c.state!=='closed';}}
      wallEngraving?.tick();
      kanthicFire?.tick(); // Update optional brazier particles and light positions on the existing shaft update cadence.
      const y=Number(getPlayerY?.()); // Match the existing shaft wing rule: floors above the player's feet cannot cover the camera.
      if(!Number.isFinite(y))return;
      for(const [story,group] of floorGroups)
        group.visible=story*hub.options.spacing<=y+.8;
    };
    tick(); // Hide upper-story decorations from the first displayed frame.
    const cleanup=()=>{
      coffins?.dispose();
      kanthicFire?.dispose(); // Remove Kanthic interaction controls, lights and tower fixtures before scene geometry teardown.
      const engravings=[];for(const group of featureGroups)group.traverse?.(node=>{if(node.userData?.furniturePattern)engravings.push(node);}); // Collected first: removing while traversing would skip siblings.
      for(const node of engravings){ // Engravings are overlay children of the shaft stone; release their own geometry and atlas textures.
        node.parent?.remove(node);node.geometry?.dispose?.();
        for(const mat of Array.isArray(node.material)?node.material:[node.material])if(mat){mat.map?.dispose?.();mat.dispose?.();}
      }
      accents.parent?.remove(accents);
      const geometries=new Set([wallFace,pilaster]),materials=new Set([stone]);
      accents.traverse(node=>{
        if(node.geometry)geometries.add(node.geometry);
        for(const mat of Array.isArray(node.material)?node.material:[node.material])
          if(mat)materials.add(mat);
      });
      geometries.forEach(geometry=>geometry.dispose?.());
      const textures=new Set(); // Each generated V50 engraving gets a PNG/atlas clone; material.dispose alone does not release GPU textures.
      materials.forEach(material=>{if(material.map)textures.add(material.map);material.dispose?.();});
      textures.forEach(texture=>texture.dispose?.());
      floorGroups.clear();floorCounts.clear();
    };
    cleanup.tick=tick; // Reused by the ruin's existing before-render client; never installs another frame loop.
    return cleanup;
  }
  return Object.freeze({apply,chooseHubBrazierCell,lightSources:()=>activeKanthicLights,
    lightDebug:()=>({total:activeKanthicLights.length,active:activeKanthicLights.filter(source=>source.active!==false).length,
      litBraziers:activeKanthicLights.filter(source=>!source.anchor&&source.active===true).length})}); // Mobile diagnostics confirm ignition reached the screen-mask data.
});
