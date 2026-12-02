// Canonical world collision queries. Existing providers retain geometry ownership;
// render meshes are never scanned here. Coordinates are world/tile units.
(function(root,factory){
  'use strict';
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.WorldCollision=api;
})(typeof window!=='undefined'?window:globalThis,function(root){
  'use strict';
  const areas=new Map(); // Area-local authored collider indices, allocated only when a collider is declared.
  const CELL=4; // Static broad-phase bucket width in world units.
  const roles=new Set(['solid','support','trigger','visual']); // Explicit intent; visual and trigger records do not block movement.
  const stats={queries:0,staticCandidates:0,registrations:0}; // Mobile diagnostics, not a separate update loop.
  const key=(x,z)=>x+','+z;
  function validBox(x,z,half){return Number.isFinite(x)&&Number.isFinite(z)&&Number.isFinite(half)&&half>=0;}
  function areaIndex(area){
    let index=areas.get(area);
    if(!index){index={records:new Map(),buckets:new Map()};areas.set(area,index);}
    return index;
  }
  function visitKeys(box,fn){
    for(let z=Math.floor(box.minZ/CELL);z<=Math.floor(box.maxZ/CELL);z++)
      for(let x=Math.floor(box.minX/CELL);x<=Math.floor(box.maxX/CELL);x++)fn(key(x,z));
  }
  function unregister(area,id,expected){
    const index=areas.get(area),record=index?.records.get(id);
    if(!record||(expected&&record!==expected))return false;
    for(const k of record.keys){const bucket=index.buckets.get(k);bucket.delete(record);if(!bucket.size)index.buckets.delete(k);}
    index.records.delete(id);
    if(!index.records.size)areas.delete(area);
    return true;
  }
  // Register only semantic objects, not individual render triangles. Re-register on
  // geometry/state change; the returned disposer cannot remove a newer replacement.
  function registerCollider(def){
    if(!def||typeof def.id!=='string'||!def.id||typeof def.area!=='string'||!def.area)
      throw new Error('WorldCollision requires a stable area and id');
    if(!roles.has(def.role))throw new Error('WorldCollision requires an explicit collision role');
    const physical=def.role==='solid'||def.role==='support';
    const b=def.bounds; // Closed AABB, including finite vertical extent for physical objects.
    if(physical&&(!b||!['minX','maxX','minY','maxY','minZ','maxZ'].every(k=>Number.isFinite(b[k]))
      ||b.minX>b.maxX||b.minY>b.maxY||b.minZ>b.maxZ))
      throw new Error('WorldCollision physical collider requires valid finite bounds');
    if(physical&&((Math.floor(b.maxX/CELL)-Math.floor(b.minX/CELL)+1)*(Math.floor(b.maxZ/CELL)-Math.floor(b.minZ/CELL)+1)>4096))
      throw new Error('WorldCollision collider exceeds static bucket budget; use a native terrain provider');
    unregister(def.area,def.id);
    const index=areaIndex(def.area);
    const record={id:def.id,area:def.area,role:def.role,bounds:physical?{...b}:null,
      standable:def.role==='support'||def.standable===true,blocksProjectiles:def.blocksProjectiles!==false,keys:[]};
    index.records.set(record.id,record);
    if(physical)visitKeys(record.bounds,k=>{
      let bucket=index.buckets.get(k);if(!bucket){bucket=new Set();index.buckets.set(k,bucket);}
      bucket.add(record);record.keys.push(k);
    });
    stats.registrations++;
    return ()=>unregister(record.area,record.id,record);
  }
  function clearArea(area){return areas.delete(area);}
  function staticHit(area,x,z,half,worldY,channel){
    const index=areas.get(area);if(!index)return null;
    for(let bz=Math.floor((z-half)/CELL);bz<=Math.floor((z+half)/CELL);bz++){
      for(let bx=Math.floor((x-half)/CELL);bx<=Math.floor((x+half)/CELL);bx++){
        const bucket=index.buckets.get(key(bx,bz));if(!bucket)continue;
        for(const record of bucket){
          stats.staticCandidates++;
          if(record.role!=='solid'||(channel==='projectile'&&!record.blocksProjectiles))continue;
          const b=record.bounds;
          if(x+half<=b.minX||x-half>=b.maxX||z+half<=b.minZ||z-half>=b.maxZ)continue;
          if(Number.isFinite(worldY)&&(worldY+half<=b.minY||worldY-half>=b.maxY))continue;
          return record;
        }
      }
    }
    return null;
  }
  function declaredSupportAt(area,x,z,maxY=Infinity){
    const bucket=areas.get(area)?.buckets.get(key(Math.floor(x/CELL),Math.floor(z/CELL)));
    if(!bucket)return null;
    let best=null;
    for(const record of bucket){
      const b=record.bounds;
      if(!record.standable||b.maxY>maxY||x<b.minX||x>b.maxX||z<b.minZ||z>b.maxZ)continue;
      if(!best||b.maxY>best.y)best={id:record.id,y:b.maxY,kind:'declared'};
    }
    return best;
  }
  function supportAt(area,x,z,maxY=Infinity){
    const native=root.AreaFootprintBlockers?.supportAt?.(area,x,z,maxY)||null;
    const declared=declaredSupportAt(area,x,z,maxY);
    return declared&&(!native||declared.y>native.y)?declared:native;
  }
  // Keep the legacy point/sphere convention for the existing height-aware providers.
  // A finite sample is NOT automatically a projectile (raised actors also use it).
  function blocksBox(area,x,z,half=0,worldY=null,channel='body'){
    if(!validBox(x,z,half))return true;
    stats.queries++;
    return !!(staticHit(area,x,z,half,worldY,channel)
      ||root.AreaFootprintBlockers?.blocksBox?.(area,x,z,half,worldY)
      ||root.FurnitureTableSystem?.blocksBox?.(area,x,z,half,worldY));
  }
  function dynamicBlockerAt(area,x,z,half,feetY,actorHeight){
    if(!validBox(x,z,half)||!Number.isFinite(feetY))return null;
    return root.DynamicSurfaces?.blockerAt?.(x,z,{area,worldY:feetY,radius:half,actorHeight})||null;
  }
  function explain(area,x,z,half=0,worldY=null){
    if(!validBox(x,z,half))return ['invalid footprint'];
    const hits=[];
    const declared=staticHit(area,x,z,half,worldY,'body');if(declared)hits.push('declared:'+declared.id);
    for(const id of root.AreaFootprintBlockers?.explain?.(area,x,z,half,worldY)||[])hits.push('footprint:'+id);
    if(root.FurnitureTableSystem?.blocksBox?.(area,x,z,half,worldY))hits.push('furniture table');
    return hits;
  }
  function debugSnapshot(area){
    const records=[];
    for(const [id,index] of areas){if(area!=null&&id!==area)continue;
      for(const record of index.records.values())records.push({id:record.id,area:id,role:record.role,bounds:record.bounds?{...record.bounds}:null,standable:record.standable});
    }
    return {records,stats:{...stats},nativeProviders:root.AreaFootprintBlockers?.providerIds?.()||[],
      latestChange:'WorldCollision foundation: shared native obstacle queries and explicit static collision declarations.'};
  }
  return Object.freeze({registerCollider,clearArea,blocksBox,supportAt,dynamicBlockerAt,explain,debugSnapshot});
});
