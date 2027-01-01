// Ruin walls are engraved only while the player is in their room: every wall gets the ruin's glyph, but only the
// occupied room's (or corridor's, or the central shaft's) atlases exist at once, which keeps phone GPU memory low.
// js/ruin-multifloor-v50-style.js hands over its ruinFeatureWalls meshes; FurniturePatternSurfaces.decorateRuin()
// skips any mesh marked ruinEngraveDeferred.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.RuinWallEngraving=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
  'use strict';
  const HUB='hub'; // Everything outside the planned wing rooms and corridors: the shaft and its galleries.
  const DOORWAY=.75,BELOW=4,ABOVE=4; // Doorway overlap engraves both sides; pits and pillar tops stay in their room.

  function areasOf(plan){
    const areas=[];
    for(const floor of plan?.floors||[])for(const wing of floor.wings||[]){
      const add=(id,r)=>areas.push({id,x0:r.x,x1:r.x+r.w,z0:r.z,z1:r.z+r.d,y:floor.y});
      for(const room of [wing.anteroom,...(wing.rooms||[]),...(wing.sideRooms||[])])if(room)add(room.id,room);
      [...(wing.corridors||[]),...(wing.sideCorridors||[])].forEach((hall,i)=>hall.rects.forEach(rect=>add(wing.id+':hall'+i,rect)));
    }
    return areas;
  }
  function areasAt(areas,x,y,z){
    const ids=new Set(areas.filter(a=>x>=a.x0-DOORWAY&&x<=a.x1+DOORWAY&&z>=a.z0-DOORWAY&&z<=a.z1+DOORWAY
      &&y>=a.y-BELOW&&y<a.y+ABOVE).map(a=>a.id));
    if(!areas.some(a=>x>=a.x0&&x<=a.x1&&z>=a.z0&&z<=a.z1&&y>=a.y-BELOW&&y<a.y+ABOVE))ids.add(HUB);
    return ids;
  }
  function areasTouching(areas,box){
    const ids=areas.filter(a=>box.min.x<=a.x1+.2&&box.max.x>=a.x0-.2&&box.min.z<=a.z1+.2&&box.max.z>=a.z0-.2
      &&box.min.y<a.y+3&&box.max.y>a.y+.2).map(a=>a.id);
    return ids.length?ids:[HUB];
  }
  const engravings=mesh=>mesh.children.filter(child=>child.userData?.furniturePattern);

  function create({THREE,plan,groups,decorate,getPosition}){
    const areas=areasOf(plan),walls=[];
    for(const group of groups){
      group.updateWorldMatrix?.(true,true);
      group.traverse(node=>{
        if(!node.isMesh||node.userData?.furniturePattern||node.userData?.ruinCeilingPattern)return;
        node.userData.ruinEngraveDeferred=true;
        walls.push({mesh:node,group,areas:areasTouching(areas,new THREE.Box3().setFromObject(node))});
      });
    }
    let last='';
    function release(mesh){
      for(const overlay of engravings(mesh)){
        mesh.remove(overlay);overlay.geometry?.dispose?.();
        for(const material of [].concat(overlay.material||[]))material.dispose?.(); // Releases the shared atlas reference.
      }
    }
    function tick(){
      const at=getPosition();
      if(!at||![at.x,at.y,at.z].every(Number.isFinite))return;
      const here=areasAt(areas,at.x,at.y,at.z),key=[...here].sort().join('|');
      if(key===last)return;
      last=key;
      const added=new Map(); // group -> meshes to engrave now
      for(const wall of walls){
        if(wall.areas.some(id=>here.has(id))){
          if(engravings(wall.mesh).length)continue;
          wall.mesh.userData.ruinEngraveDeferred=false;
          if(!added.has(wall.group))added.set(wall.group,[]);
          added.get(wall.group).push(wall.mesh);
        }else{wall.mesh.userData.ruinEngraveDeferred=true;release(wall.mesh);}
      }
      for(const [group,meshes] of added){
        decorate(group);
        for(const mesh of meshes)if(engravings(mesh).length)mesh.userData.ruinEngraveDeferred=true; // Later passes leave it as it is.
      }
    }
    return {tick,walls,areas};
  }
  return Object.freeze({create,areasOf,areasAt,areasTouching});
});
