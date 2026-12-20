// Coarse simulation of fixed herds in unoccupied exterior zones. No scene construction or player combat side effects.
(() => {
  'use strict';
  const MAX_NODES=4000, SEARCHES_PER_STEP=2, RETRY_S=12, MAX_STEP_S=1, MAX_ELAPSED_S=4; // Match native bounded A*; globally limit expensive detours per scheduled step.
  let terrainCache=new WeakMap(), routes=new WeakMap(), cursor=0;
  const clockMs=()=>typeof performance!=='undefined'?performance.now():Date.now(); // CPU timings sampled only at coarse steps or actual searches.
  const stats={steps:0,searches:0,blocked:0,strikes:0,deaths:0,directMoves:0,terrainBuilds:0,peakTerrainMs:0,peakSearchMs:0,lastPassMs:0,peakPassMs:0}; // Shared with the existing on-device herd census.
  function reset(){terrainCache=new WeakMap();routes=new WeakMap();cursor=0;for(const k of Object.keys(stats))stats[k]=0;}
  function invalidateTerrain(layout){if(layout)terrainCache.delete(layout);}
  function terrain(layout,types,edits=[]){
    if(!layout||!Number.isInteger(layout.cols)||!Number.isInteger(layout.rows)||layout.cols<1||layout.rows<1||layout.cols*layout.rows>4e6||!Array.isArray(layout.tiles))return null;
    const old=terrainCache.get(layout);if(old)return old;
    const started=clockMs(); // Report first-use terrain preparation separately.
    const cols=layout.cols,rows=layout.rows,cells=new Uint16Array(cols*rows);cells.fill(1); // Unspecified layout tiles use the native default grass.
    const water=new Uint8Array(cells.length),ramps=new Uint8Array(cells.length),height=new Float32Array(cells.length); // Compact terrain data, no scene tile grid.
    const rampCells=[]; // Only actual ramps need the native flush-side curtain rule.
    // Apply sparse authoritative edits before calculating ramp skirts and food patches.
    const overlays=new Map(); // Only modified tiles need an extra lookup/merge during navigation construction.
    for(const edit of (typeof edits==='function'?edits():edits)||[])if(Number.isInteger(edit?.c)&&Number.isInteger(edit?.r)){
      const key=edit.r*cols+edit.c;
      if(edit.c>=0&&edit.r>=0&&edit.c<cols&&edit.r<rows)overlays.set(key,{...overlays.get(key),...edit});
    }
    function writeTile(t){
      if(!Number.isInteger(t.c)||!Number.isInteger(t.r)||t.c<0||t.r<0||t.c>=cols||t.r>=rows)return;
      const idx=t.r*cols+t.c;
      cells[idx]=t.incline||t.mapBoundary||t.type===types.ROCK||t.type===types.SHRUB?0:1+Math.max(0,Math.min(65534,Math.floor(Number(t.elevTier)||0)));
      water[idx]=t.type===types.RIVER||t.type===types.STREAM||t.type===(types.WATERFALL||'waterfall')?1:0;
      const ramp=t.type===types.RAMP;ramps[idx]=ramp?1:0;
      height[idx]=ramp?Number(t.rampElevation)||0:Number(t.elevTier)||0; // Native elevation tiers use 2.5 world units.
      if(ramp&&cells[idx])rampCells.push([t.c,t.r]);
    }
    for(const tile of layout.tiles){
      const key=tile.r*cols+tile.c,edit=overlays.get(key);
      writeTile(edit?{...tile,...edit}:tile);
      if(edit)overlays.delete(key);
    }
    for(const edit of overlays.values())writeTile(edit);
    const index=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<cols&&y<rows?y*cols+x:-1;
    for(const [x,y] of rampCells){
      const at=index(x,y);
      for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){
        const other=index(x+dx,y+dy);if(other<0||ramps[other]||!cells[other])continue;
        if(Math.abs(height[at]-height[other])*2.5>=.5)cells[other]=0; // Native RAMP_FLUSH_EPS: side skirts are not traversable.
      }
    }
    const level=(x,y)=>cells[index(x,y)]||0;
    const walkableIndex=i=>i>=0&&cells[i]>0&&!water[i]; // Reuse resolved indexes across the coarse path search.
    const walkable=(x,y)=>walkableIndex(index(x,y));
    const canStep=(x,y,tx,ty)=>{
      const a=index(x,y),b=index(tx,ty);
      if(!walkableIndex(a)||!walkableIndex(b))return false;
      const delta=Math.abs(height[a]-height[b]);
      return ramps[a]||ramps[b]?delta<=1:delta*2.5<=.55; // Allow real ramps, never walk straight over plateau walls.
    };
    const result={cols,rows,level,walkable,canStep,waterAt:(x,y)=>water[index(x,y)]===1};
    const foliagePatches=(layout.foliagePatches||[]).map(p=>({...p,tiles:(p.tiles||[]).filter(t=>level(t.x,t.y)>0&&!result.waterAt(t.x,t.y))})).filter(p=>p.id!=null&&p.centroid&&p.tiles.length);
    result.layout={foliagePatches};terrainCache.set(layout,result);stats.terrainBuilds++;stats.peakTerrainMs=Math.max(stats.peakTerrainMs,clockMs()-started);return result;
  }
  function resolve(nav,tile,x,y,requiredLevel=0){
    if(!nav||!(tile>0)||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const col=Math.floor(x/tile),row=Math.floor(y/tile);
    const legal=(c,r)=>nav.level(c,r)>0&&(!requiredLevel||nav.level(c,r)===requiredLevel)&&!nav.waterAt(c,r);
    if(legal(col,row))return {x,y};
    let best=null,score=Infinity; // Same bounded nearby fallback as the live herd placement owner.
    for(let dy=-3;dy<=3;dy++)for(let dx=-3;dx<=3;dx++){
      if(!legal(col+dx,row+dy))continue;const px=(col+dx+.5)*tile,py=(row+dy+.5)*tile,d=(px-x)**2+(py-y)**2;
      if(d<score){score=d;best={x:px,y:py};}
    }
    return best;
  }
  function frozen(c){
    return c._denHidden||c._downed||c._tothalStormShelter||c.mountedBy||c.rider||c._cliffClimb||c._knockbackLedgeFall||
      window.BattleTactics?.hookOwnsMovement?.(c)||window.BattleTactics?.trapOwnsMovement?.(c,c.areaId);
  }
  function enterOffline(c){
    if(c._herdOffAreaActive)return;
    c._herdOffAreaActive=true; // A one-time ownership handoff, not a second avatar or per-frame cancellation.
    window.HipGrip?.releaseAll?.(c,'unobserved herd handoff'); // An attached non-herd predator must not remain on a coarse-simulated host.
    window.Combat?.animalAttacks?.cancel?.(c);window.Combat?.telegraph?.cancel?.(c);window.WildlifeFoodWeb?.cancelForage?.(c);
    c.targetCreature=null;c.targetPlayer=null;c._travelPath=null;c._travelPathTarget=null;c._travelPathFailure=null;c._travelStuckT=0;c._travelWaypointStuckT=0;
    c.vx=0;c.vy=0;c.knockbackT=0;c.knockbackVX=0;c.knockbackVY=0;c.prone=false;c._animalSleeping=false;c.scaleY=1;
    if(c.state!=='at-station-grazing')c.state='idle';
    routes.delete(c);
  }
  function leave(c){if(!c._herdOffAreaActive)return;c._herdOffAreaActive=false;routes.delete(c);c.vx=0;c.vy=0;}
  function move(c,tx,ty,nav,tile,dt,budget,speed){
    if(!(speed>0)||!Number.isFinite(tx)||!Number.isFinite(ty))return false;
    let fromC=Math.floor(c.x/tile),fromR=Math.floor(c.y/tile);
    if(!nav.walkable(fromC,fromR)){
      const safe=resolve(nav,tile,c.x,c.y); // Recover an observed knockback/terrain mismatch before requesting A*.
      if(!safe)return false;
      c.x=safe.x;c.y=safe.y;routes.delete(c);
      fromC=Math.floor(c.x/tile);fromR=Math.floor(c.y/tile);
    }
    const dest=resolve(nav,tile,tx,ty);if(!dest)return false; // Other elevation tiers are reachable through actual ramps.
    const col=Math.floor(dest.x/tile),row=Math.floor(dest.y/tile);
    const walkable=nav.walkable;
    if(Math.hypot(c.x-dest.x,c.y-dest.y)<=tile*.3)return true;
    const now=budget.time;
    let route=routes.get(c);
    const matchingRoute=route?.nav===nav&&route.col===col&&route.row===row; // Follow existing detours instead of oscillating toward their obstruction.
    const travel=Math.min(tile*12,speed*dt);
    if(!(travel>0))return false;
    if(!matchingRoute||!route.path){
      const dx=dest.x-c.x,dy=dest.y-c.y,d=Math.hypot(dx,dy),step=Math.min(d,travel);
      const endpoint={x:c.x+dx/d*step,y:c.y+dy/d*step}; // At most 12 tiles, with the same corner/cliff rules as strikes.
      if(contactClear(nav,tile,c,endpoint)){
        c.x=endpoint.x;c.y=endpoint.y;c.facing=Math.atan2(dy,dx);routes.delete(c);stats.directMoves++;
        return d-step<=tile*.3; // Open ground requires no A* allocation.
      }
    }
    if(!matchingRoute){
      // A moving combat target can invalidate the route; defer excess searches rather than allocate one for every distant animal.
      if(route?.retryAt>now||budget.searches<=0)return false;
      if(!window.TilePathfinding?.findPath)return false;
      budget.searches--;stats.searches++;
      const searchStart=clockMs(); // Time the bounded fallback, including failed searches.
      const path=window.TilePathfinding.findPath(fromC,fromR,col,row,walkable,{maxNodes:MAX_NODES,bounds:window.TilePathfinding.boxAround(fromC,fromR,col,row,12),cacheWalkability:true,canStep:nav.canStep});
      stats.peakSearchMs=Math.max(stats.peakSearchMs,clockMs()-searchStart);
      if(path?.length)path.unshift({col:fromC,row:fromR}); // Center the starting tile before a diagonal to avoid clipping a corner.
      route={nav,col,row,path:path||null,index:0,retryAt:now+(path?0:RETRY_S)};routes.set(c,route);
      if(!path){stats.blocked++;return false;}
    }else if(!route.path){
      if(route.retryAt<=now)routes.delete(c);
      return false;
    }
    let distance=travel; // Finite work per actor even after a slow frame.
    while(distance>0.001){
      const wp=route.path[route.index],x=wp?(wp.col+.5)*tile:dest.x,y=wp?(wp.row+.5)*tile:dest.y;
      if(wp&&!walkable(wp.col,wp.row)){routes.delete(c);return false;}
      const dx=x-c.x,dy=y-c.y,d=Math.hypot(dx,dy);
      if(d<.001){if(wp){route.index++;continue;}return true;}
      const step=Math.min(d,distance);c.x+=dx/d*step;c.y+=dy/d*step;c.facing=Math.atan2(dy,dx);distance-=step;
      if(step>=d-.001){if(wp){route.index++;continue;}return true;}
      break;
    }
    return Math.hypot(c.x-dest.x,c.y-dest.y)<=tile*.3;
  }
  function contactClear(nav,tile,c,target){
    const dx=target.x-c.x,dy=target.y-c.y,count=Math.max(1,Math.ceil(Math.hypot(dx,dy)/(tile*.25))); // A short strike segment must not hit through rock or cliff edges.
    let col=Math.floor(c.x/tile),row=Math.floor(c.y/tile);
    if(!nav.walkable(col,row))return false;
    for(let i=1;i<=count;i++){
      const x=Math.floor((c.x+dx*i/count)/tile),y=Math.floor((c.y+dy*i/count)/tile);
      if(!nav.walkable(x,y)||!nav.canStep(col,row,x,y))return false;
      if(x!==col&&y!==row&&(!nav.canStep(col,row,x,row)||!nav.canStep(col,row,col,y)||!nav.canStep(x,row,x,y)||!nav.canStep(col,y,x,y)))return false;
      col=x;row=y;
    }
    return true;
  }
  function step(area,actors,nav,tile,dt,identity,time,removeDead,options={}){
    if(!nav||!window.SharedHerdCombat||!Array.isArray(actors)||!actors.length||!Number.isFinite(dt)||dt<=0)return;
    const elapsed=Math.min(MAX_ELAPSED_S,dt); // Same bounded elapsed contract as the round-robin area scheduler.
    const budget={searches:SEARCHES_PER_STEP,time:time-elapsed}; // Shared across all substeps; no pathfinding burst from a larger area tick.
    let left=elapsed;
    while(left>1e-6){
      const slice=Math.min(MAX_STEP_S,left);left-=slice;budget.time+=slice;
      stepSlice(area,actors,nav,tile,slice,identity,budget,removeDead,options);
    }
  }
  function stepSlice(area,actors,nav,tile,dt,identity,budget,removeDead,options){
    const ready=actors.filter(c=>c.health>0&&!c._deathTransitionStarted&&!frozen(c)); // Never move a trapped, sheltered, mounted, or committed cliff-traversal actor.
    if(!ready.length)return;
    stats.steps++;
    for(const c of ready)enterOffline(c);
    const shared=window.SharedHerdCombat,livingCounts=new Map(); // A trapped, mounted or cliff-traversing adult is not a casualty.
    for(const c of actors)if(shared.eligible(c)&&c.health>0&&!c._deathTransitionStarted)livingCounts.set(c.herdKey,(livingCounts.get(c.herdKey)||0)+1);
    shared.tick(dt,ready,[],[],area,tile,nav.layout,identity,true,livingCounts,options.night===true);
    const start=cursor++%ready.length;
    for(let j=0;j<ready.length;j++){
      const c=ready[(start+j)%ready.length];if(!(c.health>0))continue;
      const def=c.def||{},speed=Math.max(0,Number(def.moveSpeed)||0);
      c.attackCooldownT=Math.max(0,(Number(c.attackCooldownT)||0)-dt);
      const controlled=shared.apply(c,[]),target=c.targetCreature;
      if(!options.night||controlled||c._herdMigrationGoal){c._animalSleeping=false;c.scaleY=1;}
      if(shared.fighting(c)&&target&&target.health>0&&shared.opposing(c,target)){
        const dist=Math.hypot(c.x-target.x,c.y-target.y),reach=Math.max(tile*.35,Number(def.attackRangePx)||tile*.85);
        if(dist<=reach&&contactClear(nav,tile,c,target)){
          if(c.attackCooldownT<=0){
            // Unobserved faction combat uses the native species' basic damage/cadence, without VFX, kill credit, loot, or simulated named animation hits.
            target.health=Math.max(0,target.health-Math.max(1,Number(def.attackDamage)||8));c.attackCooldownT=Math.max(.25,Number(def.attackCooldownS)||1);
            stats.strikes++;if(target.health<=0){stats.deaths++;shared.onUnobservedDeath?.(target,tile,nav.layout);removeDead(target);} // Resolve retreat before the rest of this coarse round can strike.
          }
        }else move(c,target.x,target.y,nav,tile,dt,budget,Number(def.chaseSpeed)||speed);
        continue;
      }
      const sleeping=options.night===true&&!controlled&&!c._herdMigrationGoal;
      const hour=options.hour,interval=options.drinkInterval,duration=options.drinkDuration;
      // Preserve the native drinking deadline across ownership handoffs. The coarse actor walks to a legal shore tile.
      if(!sleeping&&!controlled&&!c._herdMigrationGoal&&c.waterTile&&Number.isFinite(hour)&&interval>0&&duration>0){
        if(!Number.isFinite(c.nextDrinkHour)){
          let hash=0; // Stable per-member stagger, independent of visitation and random-call order.
          for(const ch of String(c.id))hash=(Math.imul(hash,31)+ch.charCodeAt(0))>>>0;
          c.nextDrinkHour=hour+(hash%1000)/1000*interval;
        }
        if(hour>=c.nextDrinkHour){
          const arrived=move(c,(c.waterTile.x+.5)*tile,(c.waterTile.y+.5)*tile,nav,tile,dt,budget,speed);
          c.state=arrived?'drinking':'traveling-to-drink';
          if(arrived){c._drinkT=(c._drinkT||0)+dt;if(c._drinkT>=duration){c._drinkT=0;c.nextDrinkHour=hour+interval;}}
          continue;
        }
      }
      const goal=sleeping?{x:(c.herdSleepX??c.homeX)+(c.herdSleepOffsetX||0),y:(c.herdSleepY??c.homeY)+(c.herdSleepOffsetY||0)}:
        !controlled&&c._herdMigrationGoal?c._herdMigrationGoal:{x:c.homeX,y:c.homeY};
      const arrived=move(c,goal.x,goal.y,nav,tile,dt,budget,speed);
      c._animalSleeping=sleeping&&arrived;
      if(c._animalSleeping)c.scaleY=.5;
      c.state=controlled?'return':c._herdMigrationGoal?'herd-migrating':sleeping?(arrived?'herd-sleeping':'herd-settling'):arrived?'at-station-grazing':'return';
    }
  }
  function recordPass(ms){stats.lastPassMs=Math.max(0,ms);stats.peakPassMs=Math.max(stats.peakPassMs,stats.lastPassMs);}
  window.HerdOffAreaSimulation=Object.freeze({terrain,invalidateTerrain,resolve,contactClear,step,leave,reset,frozen,recordPass,snapshot:()=>({...stats})});
})();
