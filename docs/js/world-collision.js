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
  const PLAYER_FOOTING_STEP=.35; // World units a flying player's feet may be under a climbable surface and still scramble onto it.
  let ignored=null; // Collider ids the running shot sweep flies past (see ignoring()).
  let segmentSerial=0; // One visit stamp per swept query; no candidate Set in projectile/sight hot paths.
  const stats={queries:0,staticQueries:0,staticCandidates:0,registrations:0,gridSegments:0,gridCells:0,bodySweeps:0,segmentBuckets:0,segmentCandidates:0,groundRays:0,groundFallbacks:0,groundCells:0}; // Mobile diagnostics, not a separate update loop.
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
      standable:def.role==='support'||def.standable===true,blocksProjectiles:def.blocksProjectiles!==false,owner:def.owner||null,
      impactDescriptor:def.impactDescriptor||null, // Producer-owned material and confirmed impact callback, not a movement query side effect.
      playerFooting:typeof def.playerFooting==='function'?def.playerFooting:null, // (x,z) -> surface height: solid to everyone but the player, who climbs it.
      overhead:def.overhead===true, // Hangs above walking height (door lintels): a query that names no height ignores it.
      segmentVisit:0,keys:[]};
    index.records.set(record.id,record);
    if(physical)visitKeys(record.bounds,k=>{
      let bucket=index.buckets.get(k);if(!bucket){bucket=new Set();index.buckets.set(k,bucket);}
      bucket.add(record);record.keys.push(k);
    });
    stats.registrations++;
    return ()=>unregister(record.area,record.id,record);
  }
  // Explicit static prop adapter. Call only at spawn or on geometry/state change.
  // Producers retain geometry selection, transform updates and disposal ownership.
  function registerPhysicalProp({area,id,owner,mesh,bounds,standable=true,blocksProjectiles=true,managedCover=false,playerFooting=null,impactDescriptor=null}){
    if(bounds==null){
      if(!mesh||!root.THREE?.Box3)return null;
      const box=new root.THREE.Box3().setFromObject(mesh); // Authored geometry, not a per-frame scene scan.
      if(box.isEmpty())return null;
      bounds={minX:box.min.x,maxX:box.max.x,minY:box.min.y,maxY:box.max.y,minZ:box.min.z,maxZ:box.max.z};
    }
    if(!['minX','maxX','minY','maxY','minZ','maxZ'].every(k=>Number.isFinite(bounds[k]))||bounds.minX>bounds.maxX||bounds.minY>bounds.maxY||bounds.minZ>bounds.maxZ)return null;
    const dispose=registerCollider({area,id,role:'solid',standable,blocksProjectiles,owner,bounds,playerFooting,impactDescriptor}); // Same identity-safe registry.
    if(managedCover)markManagedCover(owner);
    return {dispose,bounds:{...bounds}};
  }
  function markManagedCover(owner){
    if(owner?.userData)owner.userData.worldCollisionManagedCover=true;
    root.NearbyVolumeCollision?.invalidate?.(); // Also needed when a destructible prop becomes empty.
  }
  function clearArea(area){return areas.delete(area);}
  function staticHitCore(area,x,z,half,worldY,channel,verticalHalf=half,playerFeetY=null){
    stats.staticQueries++;
    const index=areas.get(area);if(!index)return null;
    for(let bz=Math.floor((z-half)/CELL);bz<=Math.floor((z+half)/CELL);bz++){
      for(let bx=Math.floor((x-half)/CELL);bx<=Math.floor((x+half)/CELL);bx++){
        const bucket=index.buckets.get(key(bx,bz));if(!bucket)continue;
        for(const record of bucket){
          stats.staticCandidates++;
          if(record.role!=='solid'||(channel==='projectile'&&!record.blocksProjectiles)||ignored?.has(record.id))continue;
          if(record.overhead&&!Number.isFinite(worldY))continue;
          if(channel==='player'&&record.playerFooting&&!(Number.isFinite(playerFeetY)&&playerFeetY<record.playerFooting(x,z)-PLAYER_FOOTING_STEP))continue; // Climbable by the player, unless airborne below its surface.
          const b=record.bounds;
          if(x+half<=b.minX||x-half>=b.maxX||z+half<=b.minZ||z-half>=b.maxZ)continue;
          if(Number.isFinite(worldY)&&(worldY+verticalHalf<=b.minY||worldY-verticalHalf>=b.maxY))continue;
          return record;
        }
      }
    }
    return null;
  }
  // Swap the function only for the existing opt-in diagnostic capture; ordinary queries never read a timer or allocate a timing record.
  let staticHit=staticHitCore;
  function startStaticQueryTiming(clock){
    if(typeof clock!=='function')return null;
    let calls=0,totalMs=0,maxMs=0; // Bounded aggregate for this capture only.
    const timed=function(area,x,z,half,worldY,channel,verticalHalf,playerFeetY){
      const start=clock();
      try{return staticHitCore(area,x,z,half,worldY,channel,verticalHalf,playerFeetY);}
      finally{const elapsed=Math.max(0,clock()-start);calls++;totalMs+=elapsed;maxMs=Math.max(maxMs,elapsed);}
    };
    staticHit=timed;
    return {stop(){if(staticHit===timed)staticHit=staticHitCore;return {calls,totalMs,maxMs};}};
  }
  // DDA visits each occupied half-open cell in ray order. A callback returns
  // the hit fraction or null; true corner-only side cells are not occupied.
  function gridSegmentFirst(ax,az,bx,bz,visit){
    if(![ax,az,bx,bz].every(Number.isFinite)||typeof visit!=='function')return null;
    let x=Math.floor(ax),z=Math.floor(az); // Current cell.
    const endX=Math.floor(bx),endZ=Math.floor(bz); // Endpoint ownership.
    if(![x,z,endX,endZ].every(Number.isSafeInteger))return null;
    const dx=bx-ax,dz=bz-az,sx=Math.sign(dx),sz=Math.sign(dz); // Direction and stride.
    let enter=0; // Entry fraction of the current cell.
    stats.gridSegments++;
    for(;;){
      const tx=sx===0?Infinity:((sx>0?x+1:x)-ax)/dx; // Next column boundary.
      const tz=sz===0?Infinity:((sz>0?z+1:z)-az)/dz; // Next row boundary.
      const exit=Math.min(1,tx,tz); // Departure fraction.
      if(exit>enter){
        stats.gridCells++;
        const hit=visit(x,z,enter,exit); // Native geometry decides if this cell blocks.
        if(hit!=null)return hit;
      }
      if(exit>=1){
        if(x!==endX||z!==endZ){stats.gridCells++;return visit(endX,endZ,1,1)??null;}
        return null;
      }
      // Recalculate boundary fractions to avoid accumulated rounding drift.
      if(tx<=tz)x+=sx;
      if(tz<=tx)z+=sz;
      enter=exit;
    }
  }
  // Clip a ray to a vertical height band within an occupied grid interval.
  function heightBandEntry(y,dy,lo,hi,enter,exit){
    if(!(lo<=hi))return null;
    if(dy===0)return y>=lo&&y<=hi?enter:null;
    const a=(lo-y)/dy,b=(hi-y)/dy; // Fractions at the height boundaries.
    const first=Math.max(enter,Math.min(a,b)); // First overlap in this cell.
    return first<=Math.min(exit,Math.max(a,b))?first:null;
  }
  // Exact ground contact for the explicitly opted-in combat tile adapter.
  // undefined = retain native sampling; null = certified clear.
  function gridGroundSegmentHit(start,end,radius,groundAt,tile,area){
    if(!start||!end||![start.x,start.y,start.z,end.x,end.y,end.z,radius,tile].every(Number.isFinite)
      ||radius<0||tile<=0||typeof groundAt!=='function'
      ||typeof root.AreaFootprintBlockers?.hasSurfaceProvider!=='function'
      ||root.AreaFootprintBlockers.hasSurfaceProvider(area)
      ||![start.x,start.z,end.x,end.z].every(v=>Number.isSafeInteger(Math.floor(v)))){
      stats.groundFallbacks++;return undefined;
    }
    const dy=end.y-start.y; // Ray vertical displacement.
    let unsupported=false; // Nonfinite height cannot certify a clear tile.
    stats.groundRays++;
    const t=gridSegmentFirst(start.x,start.z,end.x,end.z,(c,r,enter,exit)=>{
      stats.groundCells++;
      const ground=groundAt((c+.5)*tile,(r+.5)*tile); // Exactly one ground query per crossed tile.
      if(!Number.isFinite(ground)){unsupported=true;return enter;}
      return heightBandEntry(start.y,dy,-Infinity,ground+radius+.08,enter,exit);
    });
    if(unsupported){stats.groundFallbacks++;return undefined;}
    return t;
  }

  // Exact segment/AABB intersection over the same static buckets as walking.
  // Owners are optional; passing a group preserves existing interaction sight
  // exclusions for a ray aimed at the collider's own interactable object.
  function belongsToOwner(object,owner){
    if(!owner)return false;
    for(let node=object;node;node=node.parent)if(node===owner)return true;
    return false;
  }
  // Runs one synchronous query pass as if the listed colliders were absent.
  function ignoring(ids,run){
    const before=ignored;ignored=ids;
    try{return run();}finally{ignored=before;}
  }
  function segmentHit(area,start,end,radius=0,ignoreOwner=null){
    return declaredSegmentHit(area,start,end,radius,radius,ignoreOwner,false);
  }
  // Exact slab math shared by sight/projectiles and finite flying bodies.
  // Bodies use open overlap like staticHitCore: touching alone is allowed.
  function declaredSegmentHit(area,start,end,radius,verticalRadius,ignoreOwner,body){
    const index=areas.get(area);if(!index||!index.buckets.size)return null;
    if(!start||!end||![start.x,start.y,start.z,end.x,end.y,end.z,radius,verticalRadius].every(Number.isFinite)||radius<0||verticalRadius<0)return null;
    const stamp=++segmentSerial, dx=end.x-start.x,dy=end.y-start.y,dz=end.z-start.z; // Fixed ray displacement for all candidate boxes.
    const minBX=Math.floor((Math.min(start.x,end.x)-radius)/CELL),maxBX=Math.floor((Math.max(start.x,end.x)+radius)/CELL);
    const minBZ=Math.floor((Math.min(start.z,end.z)-radius)/CELL),maxBZ=Math.floor((Math.max(start.z,end.z)+radius)/CELL);
    if(body)stats.bodySweeps++;
    let nearest=null,best=Infinity;
    for(let bz=minBZ;bz<=maxBZ;bz++){
      let firstBX=minBX,lastBX=maxBX; // Existing ray traversal preserves tie ordering.
      if(body&&dz!==0){
        // Clip the swept body to this expanded bucket row before computing its X span.
        const a=(bz*CELL-radius-start.z)/dz,b=((bz+1)*CELL+radius-start.z)/dz; // Row boundary fractions.
        const enter=Math.max(0,Math.min(a,b)),exit=Math.min(1,Math.max(a,b)); // Row's reachable interval.
        if(enter>exit)continue;
        const x0=start.x+dx*enter,x1=start.x+dx*exit; // Row-local swept extent.
        firstBX=Math.max(minBX,Math.floor((Math.min(x0,x1)-radius-1e-9)/CELL));
        lastBX=Math.min(maxBX,Math.floor((Math.max(x0,x1)+radius+1e-9)/CELL));
      }
      for(let bx=firstBX;bx<=lastBX;bx++){
      stats.segmentBuckets++;
      const bucket=index.buckets.get(key(bx,bz));if(!bucket)continue;
      for(const record of bucket){
        if(record.segmentVisit===stamp)continue;record.segmentVisit=stamp;
        if(record.role!=='solid'||(!body&&!record.blocksProjectiles)||belongsToOwner(record.owner,ignoreOwner)||ignored?.has(record.id))continue;
        stats.segmentCandidates++;
        const b=record.bounds;
        let enter=0,exit=Math.min(1,best);
        for(let axis=0;axis<3;axis++){
          const from=axis===0?start.x:axis===1?start.y:start.z;
          const delta=axis===0?dx:axis===1?dy:dz;
          const pad=axis===1?verticalRadius:radius; // Independent flight height.
          const lo=(axis===0?b.minX:axis===1?b.minY:b.minZ)-pad,hi=(axis===0?b.maxX:axis===1?b.maxY:b.maxZ)+pad;
          if(body?delta===0:Math.abs(delta)<1e-10){
            if(body?(from<=lo||from>=hi):(from<lo||from>hi)){enter=2;break;}
            continue;
          }
          let a=(lo-from)/delta,c=(hi-from)/delta;
          if(a>c){const swap=a;a=c;c=swap;}
          enter=Math.max(enter,a);exit=Math.min(exit,c);
          if(enter>exit)break;
        }
        if(body?enter<exit:enter<=exit&&enter<best){
          if(body)return record; // Clearance needs only the first overlapping body.
          best=enter;nearest=record;
        }
      }
      }
    }
    return nearest?{t:best,id:nearest.id,object:nearest.owner,bounds:nearest.bounds,impactDescriptor:nearest.impactDescriptor}:null;
  }
  function declaredSupportAt(area,x,z,maxY=Infinity,minY=-Infinity){
    const bucket=areas.get(area)?.buckets.get(key(Math.floor(x/CELL),Math.floor(z/CELL)));
    if(!bucket)return null;
    let best=null;
    for(const record of bucket){
      const b=record.bounds;
      if(!record.standable||ignored?.has(record.id)||b.maxY>maxY||b.maxY<minY||x<b.minX||x>b.maxX||z<b.minZ||z>b.maxZ)continue;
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
  // Read the first declared solid at an already-rejected movement sample.
  // No callbacks here: collision classification may be probed repeatedly.
  function impactDescriptorAt(area,x,z,half,worldY=null,channel='body',feetY=null,verticalHalf=half){
    if(!validBox(x,z,half))return null;
    return staticHit(area,x,z,half,worldY,channel,verticalHalf,feetY)?.impactDescriptor||null;
  }
  // Only the local player opts into authored per-part collision. Shared native providers keep their existing semantics.
  function playerBlocksBox(area,x,z,half=0,feetY=null,worldY=null){
    if(!validBox(x,z,half))return true;
    stats.queries++;
    return !!(staticHit(area,x,z,half,worldY,'player',half,feetY)||root.AreaFootprintBlockers?.blocksBox?.(area,x,z,half,worldY)
      ||(root.FurnitureTableSystem?.blocksPlayerBox ? root.FurnitureTableSystem.blocksPlayerBox(area,x,z,half,feetY,worldY) : root.FurnitureTableSystem?.blocksBox?.(area,x,z,half,worldY)));
  }
  // A raised actor occupies its entire vertical body interval, not just a
  // sphere around its feet. The native adapters retain their legacy samples.
  function declaredBodyBlocks(area,x,z,half,feetY,actorHeight=1.25,channel='body'){
    if(!validBox(x,z,half)||!Number.isFinite(feetY)||!Number.isFinite(actorHeight)||actorHeight<=0)return true;
    const bottom=feetY+.055; // Contact tolerance above the standing surface.
    const top=feetY+actorHeight;
    if(top<=bottom)return false;
    return !!staticHit(area,x,z,half,(top+bottom)*.5,channel,(top-bottom)*.5,feetY);
  }
  function dynamicBlockerAt(area,x,z,half,feetY,actorHeight){
    if(!validBox(x,z,half)||!Number.isFinite(feetY))return null;
    return root.DynamicSurfaces?.blockerAt?.(x,z,{area,worldY:feetY,radius:half,actorHeight})||null;
  }
  // Share the native height-aware dynamic support API with projectiles and flight.
  // Keep its options/scope contract; never sample supports from unrelated stories.
  function sampleSupport(x,z,options={}){
    const native=root.DynamicSurfaces?.sampleSupport?.(x,z,options)||null;
    const area=options.area??root.GridTileAccessors?.getCurrentArea?.(); // Declared colliders are indexed by area.
    const declared=options.scope==null?declaredSupportAt(area,x,z,options.maxY??Infinity,options.minY??-Infinity):null;
    return declared&&(!native||declared.y>native.y)?declared:native;
  }
  function groundSurfaceAt(area,x,z){
    return root.AreaFootprintBlockers?.surfaceYAt?.(area,x,z)??null;
  }
  function doorBlocks(area,x,z,half,worldY=null){
    return !!root.InteriorDoorTiles?.blocksBox?.(area,x,z,half,worldY);
  }
  function shaftSegmentHit(start,end,radius,intersect){
    return root.DevRandomRuin?.shaftSegmentHit?.(start,end,radius,intersect)??null;
  }
  // Native shaft flight already sweeps voxels, thin wall props, floor and ceiling.
  // Add only declared solids, not a second traversal of the native shaft geometry.
  function flightClear(area,ax,ay,az,bx,by,bz,radius,verticalRadius=radius){
    if(![ax,ay,az,bx,by,bz,radius,verticalRadius].every(Number.isFinite)||radius<=0||verticalRadius<=0)return false;
    if(area==='map_i_dev_random_ruin'){
      const native=root.DevRandomRuin?.flightClear;
      if(typeof native!=='function'||!native(ax,ay,az,bx,by,bz,radius,verticalRadius))return false;
    }
    // One exact declared-volume sweep instead of repeated static point queries.
    if(declaredSegmentHit(area,{x:ax,y:ay,z:az},{x:bx,y:by,z:bz},radius,verticalRadius,null,true))return false;
    if(area==='map_i_dev_random_ruin')return true; // Native shaft sweep already ran.
    // Keep opaque native collision providers authoritative until they expose
    // continuous geometry; no guessed terrain, furniture or dynamic surfaces.
    const dx=bx-ax,dy=by-ay,dz=bz-az; // Finite sweep between body centers.
    const steps=Math.max(1,Math.ceil(Math.hypot(dx,dy,dz)/Math.min(.2,radius,verticalRadius)));
    for(let i=1;i<=steps;i++){
      const t=i/steps,x=ax+dx*t,y=ay+dy*t,z=az+dz*t;
      if(root.AreaFootprintBlockers?.blocksBox?.(area,x,z,radius,y)
        ||root.FurnitureTableSystem?.blocksBox?.(area,x,z,radius,y)||doorBlocks(area,x,z,radius,y)
        ||dynamicBlockerAt(area,x,z,radius,y-verticalRadius,verticalRadius*2))return false;
    }
    return true;
  }
  function explain(area,x,z,half=0,worldY=null,channel='body',feetY=null){
    if(!validBox(x,z,half))return ['invalid footprint'];
    const hits=[];
    const declared=staticHit(area,x,z,half,worldY,'body');if(declared)hits.push('declared:'+declared.id);
    for(const id of root.AreaFootprintBlockers?.explain?.(area,x,z,half,worldY)||[])hits.push('footprint:'+id);
    if(channel==='player'&&root.FurnitureTableSystem?.blocksPlayerBox){
      if(root.FurnitureTableSystem.blocksPlayerBox(area,x,z,half,feetY,worldY))hits.push('player furniture part');
    }else if(root.FurnitureTableSystem?.blocksBox?.(area,x,z,half,worldY))hits.push('furniture table');
    return hits;
  }
  // Read only on demand or during the existing opt-in performance capture.
  function performanceCounters(){return {...stats};}
  function debugReportLines(area,staticWindow){
    const snapshot=debugSnapshot(area),counts=snapshot.stats; // Copy only when requested.
    const average=counts.staticQueries?(counts.staticCandidates/counts.staticQueries).toFixed(2):'n/a';
    const lines=[`World collision: queries=${counts.queries} staticQueries=${counts.staticQueries} staticCandidates=${counts.staticCandidates} candidates/staticQuery=${average} declared=${snapshot.records.length} providers=${snapshot.nativeProviders.join(',')||'none'}`];
    lines.push(`Analytical collision: grid rays=${counts.gridSegments} cells=${counts.gridCells} body sweeps=${counts.bodySweeps} segment buckets=${counts.segmentBuckets} unique candidates=${counts.segmentCandidates} ground rays=${counts.groundRays} ground cells=${counts.groundCells} ground fallbacks=${counts.groundFallbacks}`); // Existing mobile report, no separate loop.
    if(staticWindow){
      const timing=staticWindow.staticQueryTiming; // This timing is sampled only during the armed Pixel Probe capture.
      const timingText=timing?.calls?`${timing.totalMs} ms total / ${timing.maxMs} ms worst`:'no timed queries'; // Distinguishes unsampled from a measured zero.
      lines.push(`Static collision capture: ${staticWindow.staticQueries} queries, ${staticWindow.staticCandidates} visits, `
        +`${staticWindow.candidatesPerStaticQuery??'n/a'} visits/query, peak ${staticWindow.maxStaticCandidatesPerSchedulerFrame??'n/a'} visits/frame, ${timingText}`);
    }
    for(const record of snapshot.records.slice(0,24))lines.push(`  collision ${record.id}: ${record.role} ${JSON.stringify(record.bounds)}`);
    if(snapshot.records.length>24)lines.push(`  ... ${snapshot.records.length-24} more collision declarations`);
    lines.push(snapshot.latestChange);
    return lines;
  }
  function debugSnapshot(area){
    const records=[];
    for(const [id,index] of areas){if(area!=null&&id!==area)continue;
      for(const record of index.records.values())records.push({id:record.id,area:id,role:record.role,bounds:record.bounds?{...record.bounds}:null,standable:record.standable});
    }
    return {records,stats:{...stats},nativeProviders:root.AreaFootprintBlockers?.providerIds?.()||[],
      latestChange:'WorldCollision: exact camera/shot ground traversal and declared-volume flight sweeps; native collision retained.'};
  }
  return Object.freeze({ignoring,gridSegmentFirst,heightBandEntry,gridGroundSegmentHit,registerCollider,registerPhysicalProp,markManagedCover,performanceCounters,startStaticQueryTiming,debugReportLines,clearArea,blocksBox,impactDescriptorAt,playerBlocksBox,declaredBodyBlocks,segmentHit,supportAt,sampleSupport,groundSurfaceAt,doorBlocks,shaftSegmentHit,flightClear,dynamicBlockerAt,explain,debugSnapshot});
});
