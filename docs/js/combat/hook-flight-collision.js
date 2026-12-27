// Continuous Hook body sweep. Uses live actor positions and native terrain/cover;
// no persistent spatial index, timer, or per-frame work when no body is thrown.
(() => {
  'use strict';
  function create(deps) {
    const tile=deps.TILE;
    const start=new deps.THREE.Vector3(),end=new deps.THREE.Vector3(); // Reused world vectors for the sole active flight.
    const checked=new Set(),ordinaryTiles=new Map(); // Scratch: deduplicate dual-roster actors and memoize height-independent tile checks within ONE sweep.
    let grid=null,stride=0,minCol=0;
    const counters={sweeps:0,actorsVisited:0,hitboxTests:0,occupancySamples:0,tileChecks:0,tileCacheHits:0}; // Mobile profiler: cumulative work, no history or frame allocations.
    const last={actorsVisited:0,hitboxTests:0,occupancySamples:0,tileChecks:0,tileCacheHits:0};
    function tileProbe(x,y,height,channel,occupancyChecked,liquidSourceTile) {
      const col=Math.floor(x/tile),row=Math.floor(y/tile),key=row*stride+col-minCol;
      // Only ordinary, height-independent tiles are cacheable. Displaced cliff
      // skins, solid cover and out-of-bounds still use exact native queries.
      const cacheableCoordinate=Number.isFinite(height)&&channel==='projectile'&&!liquidSourceTile&&stride>0&&col>=minCol&&col<minCol+stride&&row>=0;
      if(cacheableCoordinate){
        const cached=ordinaryTiles.get(key);
        if(cached!==undefined){last.tileCacheHits++;return cached;} // A cached blocked tile is null, not a cache miss.
      }
      last.tileChecks++;
      const value=deps.tileSpeedAt(x,y,height,channel,occupancyChecked,liquidSourceTile);
      if(cacheableCoordinate&&deps.isOrdinaryTile(grid?.[row]?.[col]))ordinaryTiles.set(key,value);
      return value;
    }
    function sweep(s,from,to,hostiles,companions) {
      const radius=s.stats.radius;
      start.set(from.x,from.y,from.z);end.set(to.x,to.y,to.z);
      const dx=to.x-from.x,dy=to.y-from.y,dz=to.z-from.z;
      const volume=deps.volumeHit?.(start,end,radius);
      const volumeT=volume&&Number.isFinite(volume.t)?volume.t:Infinity;
      // A known solid limits the broadphase; live exact hitboxes still determine the first body contact.
      const cap=Math.min(1,volumeT),capX=from.x+dx*cap,capZ=from.z+dz*cap;
      const minX=Math.min(from.x,capX),maxX=Math.max(from.x,capX),minZ=Math.min(from.z,capZ),maxZ=Math.max(from.z,capZ);
      let actor=null,actorT=Infinity;
      for(const name in last)last[name]=0;
      checked.clear();ordinaryTiles.clear();
      grid=deps.getGrid();minCol=deps.getMinCol();stride=deps.getCols()-minCol;
      try {
        // The area roster is already produced by native AI. For one query per
        // frame, a fresh linear broadphase is cheaper than rebuilding a grid;
        // unlike an old index it cannot miss actors that just moved/teleported.
        const visit=c=>{
          last.actorsVisited++;
          if(!c||c===s.target||c===deps.player||!(c.health>0)||c._deathTransitionStarted||c._downed||c._denHidden||c.stableRole==='shoulderPet'||c.areaId!==s.area)return;
          const pad=Math.max(Number(c.halfHeight)||.6,(Number(c.visualModelWidth)||0)*.5,(Number(c.avatarRef?.modelWidth)||0)*.5)+radius+1;
          const x=c.x/tile,z=c.y/tile;
          if(x<minX-pad||x>maxX+pad||z<minZ-pad||z>maxZ+pad||checked.has(c))return;
          checked.add(c);
          last.hitboxTests++;
          const hit=deps.actorInterval?.(start,end,c,radius);
          if(hit&&hit.enter<volumeT&&hit.enter<actorT){actor=c;actorT=hit.enter;}
        };
        for(const c of hostiles)visit(c);
        for(const c of companions)visit(c);
        // Preserve native sample spacing and previous-clear-sample contact.
        // Include the sample immediately following an actor hit: a blocking
        // sample can still report the earlier clear fraction (terrain wins ties).
        const steps=Math.max(1,Math.ceil(Math.hypot(dx,dy,dz)/.10));
        for(let n=1;n<=steps;n++){
          const t=n/steps,previous=(n-1)/steps;
          if(t>=volumeT||previous>actorT)break;
          const x=from.x+dx*t,y=from.y+dy*t,z=from.z+dz*t;
          last.occupancySamples++;
          if(!deps.canOccupy(x*tile,z*tile,radius*tile,y,tileProbe)){
            return {t:previous,descriptor:deps.describeBlock(x*tile,z*tile,radius*tile,s.dirX,s.dirY,y)};
          }
        }
        if(actor)return {t:actorT,actor,descriptor:{kind:'body',label:'Thrown enemy'}};
        if(volumeT!==Infinity)return {t:volumeT,descriptor:volume.impactDescriptor||deps.describeBlock((from.x+dx*volumeT)*tile,(from.z+dz*volumeT)*tile,radius*tile,s.dirX,s.dirY,from.y+dy*volumeT,volume)};
        return null;
      } finally {
        counters.sweeps++;
        for(const name in last)counters[name]+=last[name];
        checked.clear();ordinaryTiles.clear();grid=null; // Never retain a retired area's grid or actor references.
      }
    }
    return {sweep,debugSnapshot:()=>({totals:{...counters},last:{...last}})};
  }
  window.HookFlightCollision=Object.freeze({create});
})();
