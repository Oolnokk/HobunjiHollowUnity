// Hronal refill furniture. Static, low priority, no independent frame loop.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;else root.RuinWaterBasins=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  const RADIUS=.38,CLEARANCE=.42,MAP_ID='map_i_dev_random_ruin'; // Basin fits within one floor tile.
  const enabled=ruin=>ruin?.theme==='hronal'&&ruin.hachutu!==true&&ruin.storyVault!==true;
  function hash(seed,id){let h=(Number(seed)||0)^0x6bc3a91;for(const c of String(id))h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;}
  function cornerCandidates(b,seed,id){
    if(!b||![b.minX,b.maxX,b.minZ,b.maxZ].every(Number.isFinite)||b.maxX-b.minX<2.5||b.maxZ-b.minZ<2.5)return [];
    const x0=Math.ceil(b.minX)+.5,x1=Math.floor(b.maxX)-.5,z0=Math.ceil(b.minZ)+.5,z1=Math.floor(b.maxZ)-.5;
    const corners=[[x0,z0],[x1,z0],[x1,z1],[x0,z1]],out=[],seen=new Set(),start=hash(seed,id)%4;
    // Try every corner before trying adjacent wall tiles; never relocate an existing prop.
    for(const inset of [0,1])for(let i=0;i<4;i++){
      const [x,z]=corners[(start+i)%4],dx=x===x0?1:-1,dz=z===z0?1:-1;
      for(const [px,pz] of inset?[[x+dx,z],[x,z+dz]]:[[x,z]]){
        if(px<x0||px>x1||pz<z0||pz>z1)continue;
        const k=px+','+pz;if(seen.has(k))continue;seen.add(k);out.push({x:px,z:pz});
      }
    }
    return out;
  }
  function selectRoomPoint({bounds,seed,id,supportY,clear,force=false}){
    if(!force&&hash(seed,id+'-water')%100>=67)return null; // Roughly two thirds of eligible chambers.
    for(const at of cornerCandidates(bounds,seed,id)){
      const y=supportY?.(at.x,at.z);
      if(Number.isFinite(y)&&supportedFootprint(at.x,at.z,y,supportY)&&clear?.(at.x,at.z,y)!==false)return {...at,y};
    }
    return null;
  }
  function oppositeDoorPoint(site,width,sign,clear){
    if(!site?.normal||!site?.tangent||!Number.isFinite(site.floorY))return null;
    // Try the mirror of the real checkpoint, then nearby supported positions on that same flank.
    for(const extra of [0,.55,1.1,-.35,1.65,2.2])for(const depth of [1.35,.85,1.9,2.45,3]){
      const d=width/2+.8+extra,n=site.normal,t=site.tangent;
      const p={x:site.x-t.x*sign*d+n.x*depth,z:site.z-t.z*sign*d+n.z*depth,y:site.floorY};
      if(clear(p.x,p.z,p.y))return p;
    }
    return null;
  }
  // Snapshot small existing meshes, INCLUDING hidden/retracted props and low
  // puzzle plates that the movement footprint authority intentionally ignores.
  // Large structural batches are handled by the floor/solid queries instead.
  function reservations(scene,THREE,controls=[]){
    const cells=new Map(); // Generation-only spatial index, bounded by each small prop's actual footprint.
    function insert(b){
      for(let z=Math.floor(b.minZ-.5);z<=Math.floor(b.maxZ+.5);z++)for(let x=Math.floor(b.minX-.5);x<=Math.floor(b.maxX+.5);x++){
        const k=x+','+z;let list=cells.get(k);if(!list)cells.set(k,list=[]);list.push(b);
      }
    }
    // Explicit swept volumes reserve future mechanism travel as well as current geometry.
    function addBox(b){
      if(!b||![b.minX,b.maxX,b.minY,b.maxY,b.minZ,b.maxZ].every(Number.isFinite)
        ||b.minX>=b.maxX||b.minY>=b.maxY||b.minZ>=b.maxZ)return false;
      insert({...b,semantic:true});return true;
    }
    scene?.updateMatrixWorld?.(true);
    scene?.traverse?.(mesh=>{
      for(const box of mesh.userData?.ruinPlacementReservations||[])addBox(box);
      if(!mesh.isMesh||!mesh.geometry||!THREE?.Box3)return;
      let semantic=false;
      for(let o=mesh;o&&o!==scene;o=o.parent){
        if(/chest|coffin|sarcophag|brazier|pillar|statue|pedestal|plinth|secret|activator|pushblock|push_block|switch|pressure.?plate|chord.?plate|socket|ladder|door|lever|vessel|basin/i.test([o.name,o.userData?.key,o.userData?.furnitureKey,o.userData?.interiorRuinRole].filter(Boolean).join(' ')))semantic=true;
      }
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox?.();
      const source=mesh.geometry.boundingBox;if(!source||!mesh.matrixWorld)return;
      if(mesh.isInstancedMesh){
        // Only semantic furniture instances; never enumerate batched masonry or floor tiles.
        if(!semantic||!THREE.Matrix4||typeof mesh.getMatrixAt!=='function')return;
        const matrix=new THREE.Matrix4(),world=new THREE.Matrix4();
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,matrix);world.multiplyMatrices(mesh.matrixWorld,matrix);
          reserve(source.clone().applyMatrix4(world),mesh,semantic);
        }
        return;
      }
      reserve(source.clone().applyMatrix4(mesh.matrixWorld),mesh,semantic);
    });
    function reserve(b,mesh,semantic){
      const w=b.max.x-b.min.x,d=b.max.z-b.min.z,h=b.max.y-b.min.y;
      if(![w,d,h,b.min.y].every(Number.isFinite)||w<.035||d<.035) return;
      const name=String(mesh.name||'');
      if(/(?:^|[-_ ])(?:floor|ceiling|walkway|ground|roof|slab)(?:$|[-_ ])/i.test(name)&&!/(plate|glyph|socket|secret)/i.test(name))return; // Do not reserve the actual supporting surface even inside a named puzzle root.
      if(w>8||d>8||(!semantic&&h<.045))return;
      insert({minX:b.min.x,maxX:b.max.x,minY:b.min.y,maxY:b.max.y,minZ:b.min.z,maxZ:b.max.z,semantic});
    }
    for(const c of controls||[]){
      const o=c?.object;if(!o)continue;
      const p=o.getWorldPosition&&THREE.Vector3?o.getWorldPosition(new THREE.Vector3()):o.position;
      if(!p||![p.x,p.y,p.z].every(Number.isFinite))continue;
      const y=Number.isFinite(c.floorY)?c.floorY:p.y;
      insert({minX:p.x-.6,maxX:p.x+.6,minZ:p.z-.6,maxZ:p.z+.6,minY:y-.1,maxY:y+.8,semantic:true});
    }
    function clearBox(q){
      // Test the entire volume, including props lying between point samples.
      if(!q||![q.minX,q.maxX,q.minY,q.maxY,q.minZ,q.maxZ].every(Number.isFinite))return false;
      for(let z=Math.floor(q.minZ);z<=Math.floor(q.maxZ);z++)for(let x=Math.floor(q.minX);x<=Math.floor(q.maxX);x++){
        if((cells.get(x+','+z)||[]).some(b=>b.maxY>q.minY+(b.semantic?-.015:.045)&&b.minY<q.maxY&&
          q.maxX>b.minX&&q.minX<b.maxX&&q.maxZ>b.minZ&&q.minZ<b.maxZ))return false;
      }
      return true;
    }
    const clear=(x,z,y,half=CLEARANCE,height=.85)=>clearBox({
      minX:x-half,maxX:x+half,minZ:z-half,maxZ:z+half,minY:y,maxY:y+height
    }); // Legacy basin callers and other fixtures share the same height-aware spatial index.
    clear.box=clearBox;clear.addBox=addBox;
    return clear;
  }
  // All four feet of the footprint must have the same static floor support.
  // The center alone cannot distinguish a ledge from a safe bowl position.
  function supportedFootprint(x,z,y,support){
    if(!Number.isFinite(y)||typeof support!=='function')return false;
    for(const [dx,dz] of [[0,0],[-.28,-.28],[-.28,.28],[.28,-.28],[.28,.28]]){
      const h=support(x+dx,z+dz,y);
      if(!Number.isFinite(h)||Math.abs(h-y)>.09)return false;
    }
    return true;
  }
  function createOwner(THREE){
    if(!THREE?.CylinderGeometry||!THREE?.RingGeometry||!THREE?.CircleGeometry||!THREE?.MeshBasicMaterial)return null;
    const records=[];let assets=null; // Shared geometry/material per owner, allocated only when a basin is placed.
    function ensure(){
      if(assets)return assets;
      const stone=root.ProceduralFurniture?.makePartMaterial?.({materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'always',materialFillEnabled:true,materialFillColor:'#81796d',color:'#81796d'})||new THREE.MeshBasicMaterial({color:0x81796d});
      const water=new THREE.MeshBasicMaterial({color:0x4babc6,side:THREE.DoubleSide});
      assets={stone,water,body:new THREE.CylinderGeometry(RADIUS,.30,.30,10,1,true),rim:new THREE.RingGeometry(.29,RADIUS,10),
        bottom:new THREE.CylinderGeometry(.32,.30,.07,10),surface:new THREE.CircleGeometry(.295,10)};
      return assets;
    }
    function clear(x,z,y){return !records.some(r=>Math.abs(r.y-y)<.4&&Math.hypot(r.x-x,r.z-z)<1);}
    function add(parent,at,id){
      if(!parent?.add||![at?.x,at?.y,at?.z].every(Number.isFinite)||!clear(at.x,at.z,at.y))return null;
      const a=ensure(),holder=new THREE.Group();holder.name='hronal_water_basin_'+String(id).replace(/[^a-z0-9_-]/gi,'_');
      holder.position.set(at.x,at.y,at.z);holder.userData.devRuinFootprintIgnore=true; // Decorative low bowl: no new route blocker.
      function part(name,geometry,material,y,flat=false){
        const mesh=new THREE.Mesh(geometry,material);mesh.name=name;mesh.position.y=y;if(flat)mesh.rotation.x=-Math.PI/2;
        if(!flat){mesh.layers?.enable?.(root.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);mesh.userData.shellOutline=true;} // Rounded stone body/base only; planar rim and water remain uninked by the depth pass.
        mesh.userData.devRuinFootprintIgnore=true;holder.add(mesh);return mesh;
      }
      part('water_basin_base',a.bottom,a.stone,.035);part('water_basin_wall',a.body,a.stone,.18);part('water_basin_rim',a.rim,a.stone,.33,true);
      const surface=part('water_basin_water',a.surface,a.water,.275,true);
      surface.userData.adventuringLiquidSource='water'; // Only the actual blue water surface refills a jug.
      parent.add(holder);holder.updateWorldMatrix?.(true,true);
      records.push({id,x:at.x,y:at.y,z:at.z,holder});return holder;
    }
    function room(parent,options){
      const at=selectRoomPoint({...options,clear:(x,z,y)=>clear(x,z,y)&&options.clear?.(x,z,y)!==false});
      return at?add(parent,at,options.id):null;
    }
    function dispose(){
      for(const r of records)r.holder.parent?.remove(r.holder);
      records.length=0;if(assets){for(const asset of Object.values(assets))asset.dispose?.();assets=null;}
    }
    return {add,room,dispose,clear,snapshot:()=>records.map(({id,x,y,z})=>({id,x,y,z})),visibility:y=>{for(const r of records){const show=r.y<=y+.8;if(r.holder.visible!==show)r.holder.visible=show;}}};
  }
  const roomBounds=r=>({minX:r.x,maxX:r.x+r.w,minZ:r.z,maxZ:r.z+r.d});
  return Object.freeze({enabled,cornerCandidates,selectRoomPoint,oppositeDoorPoint,reservations,createOwner,roomBounds,supportedFootprint,MAP_ID,RADIUS});
});
