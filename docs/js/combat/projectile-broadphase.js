// Conservative sweep candidate grid for a synchronous multi-projectile update.
// Index actual world-space actor bounds (including rider unions), never a
// guessed body radius. The ranged owner discards it before any mutating callback.
(() => {
  'use strict';
  const CELL = 3; // World tiles per bucket; typical per-frame projectile sweeps visit one or two.
  const MAX_CELLS = 64; // Large hitboxes and exceptionally long sweeps use the exact linear fallback.
  const stats = { builds: 0, indexedActors: 0, queries: 0, candidates: 0, linearCandidates: 0, wideFallbacks: 0, invalidations: 0 };
  function extent(minX, minZ, maxX, maxZ) {
    if (![minX,minZ,maxX,maxZ].every(Number.isFinite) || maxX < minX || maxZ < minZ) return null;
    const x0 = Math.floor(minX/CELL), z0 = Math.floor(minZ/CELL), x1 = Math.floor(maxX/CELL), z1 = Math.floor(maxZ/CELL);
    if (![x0,z0,x1,z1].every(Number.isSafeInteger)) return null;
    return { x0,z0,x1,z1, count: (x1-x0+1)*(z1-z0+1) }; // Inclusive boundaries preserve tangent hits.
  }
  function create(roster, eligible, hitbox) {
    const all = [], overflow = [], buckets = new Map(); // Short-lived references released before the frame ends.
    for (const actor of roster) {
      if (!eligible(actor)) continue;
      const entry = { actor, order: all.length, seen: 0 }; // Preserve roster order for equal-time impacts.
      all.push(entry);
      const box = hitbox(actor)?.box;
      const grid = box && extent(box.min.x,box.min.z,box.max.x,box.max.z);
      if (!grid || grid.count > MAX_CELLS) { overflow.push(entry); continue; }
      for(let z=grid.z0;z<=grid.z1;z++)for(let x=grid.x0;x<=grid.x1;x++){
        const key = x + ',' + z;
        let bucket = buckets.get(key);
        if (!bucket) buckets.set(key,bucket=[]);
        bucket.push(entry);
      }
    }
    stats.builds++; stats.indexedActors += all.length;
    const found = [], output = []; // Query scratch belongs to this one index.
    let serial = 0;
    function query(start,end,radius) {
      serial++; found.length=0; output.length=0;
      stats.queries++; stats.linearCandidates+=all.length;
      const r = Math.max(0,Number(radius)||0);
      const grid=extent(Math.min(start.x,end.x)-r,Math.min(start.z,end.z)-r,Math.max(start.x,end.x)+r,Math.max(start.z,end.z)+r);
      if(!grid || grid.count>MAX_CELLS){
        stats.wideFallbacks++;
        for(const entry of all) output.push(entry.actor);
      }else{
        for(const entry of overflow){entry.seen=serial;found.push(entry);}
        for(let z=grid.z0;z<=grid.z1;z++)for(let x=grid.x0;x<=grid.x1;x++) {
          const bucket=buckets.get(x+','+z);
          if(!bucket)continue;
          for(const entry of bucket) {
            if(entry.seen===serial)continue;
            entry.seen=serial;found.push(entry);
          }
        }
        found.sort((a,b)=>a.order-b.order);
        for(const entry of found)output.push(entry.actor);
      }
      stats.candidates+=output.length;
      return output;
    }
    return { query };
  }
  window.CombatProjectileBroadphase = Object.freeze({create, invalidate:()=>{stats.invalidations++;}, debugSnapshot:()=>({...stats})});
})();
