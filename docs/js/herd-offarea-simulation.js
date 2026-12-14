// Coarse simulation of fixed herds in unoccupied exterior zones. No scene construction or player combat side effects.
(() => {
  'use strict';
  const MAX_NODES=4000, SEARCHES_PER_STEP=2, RETRY_S=12; // Match native bounded A*; globally limit expensive detours per scheduled step.
  let terrainCache=new WeakMap(), routes=new WeakMap(), cursor=0;
  const stats={steps:0,searches:0,blocked:0,strikes:0,deaths:0}; // Shared with the existing on-device herd census.
  function reset(){terrainCache=new WeakMap();routes=new WeakMap();cursor=0;for(const k of Object.keys(stats))stats[k]=0;}
  function terrain(layout,types){
    if(!layout||!Number.isInteger(layout.cols)||!Number.isInteger(layout.rows)||layout.cols<1||layout.rows<1||layout.cols*layout.rows>4e6||!Array.isArray(layout.tiles))return null;
    const old=terrainCache.get(layout);if(old)return old;
    const cols=layout.cols,rows=layout.rows,cells=new Uint16Array(cols*rows);cells.fill(1); // Unspecified layout tiles use the native default grass.
    const water=new Uint8Array(cells.length); // Used for coarse swimming lockout and travel pace.
    for(const t of layout.tiles){
      if(!Number.isInteger(t.c)||!Number.isInteger(t.r)||t.c<0||t.r<0||t.c>=cols||t.r>=rows)continue;
      const idx=t.r*cols+t.c;
      cells[idx]=t.incline||t.mapBoundary||t.type===types.ROCK||t.type===types.SHRUB||t.type===types.RAMP?0:1+Math.max(0,Math.min(65534,Math.floor(Number(t.elevTier)||0)));
      water[idx]=t.type===types.RIVER||t.type===types.STREAM?1:0;
    }
    const index=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x<cols&&y<rows?y*cols+x:-1;
    const level=(x,y)=>cells[index(x,y)]||0;
    const result={cols,rows,level,waterAt:(x,y)=>water[index(x,y)]===1}; // Conservative same-elevation routes; full ramp/cliff and dynamic collision return on materialization.
    const foliagePatches=(layout.foliagePatches||[]).map(p=>({...p,tiles:(p.tiles||[]).filter(t=>level(t.x,t.y)>0&&!result.waterAt(t.x,t.y))})).filter(p=>p.id!=null&&p.centroid&&p.tiles.length);
    result.layout={foliagePatches};terrainCache.set(layout,result);return result;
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
    window.Combat?.animalAttacks?.cancel?.(c);window.Combat?.telegraph?.cancel?.(c);window.WildlifeFoodWeb?.cancelForage?.(c);
    c.targetCreature=null;c.targetPlayer=null;c._travelPath=null;c._travelPathTarget=null;c._travelPathFailure=null;c._travelStuckT=0;c._travelWaypointStuckT=0;
    c.vx=0;c.vy=0;c.knockbackT=0;c.knockbackVX=0;c.knockbackVY=0;c.prone=false;c._animalSleeping=false;c.scaleY=1;
    if(c.state!=='at-station-grazing')c.state='idle';
    routes.delete(c);
  }
  function leave(c){if(!c._herdOffAreaActive)return;c._herdOffAreaActive=false;routes.delete(c);c.vx=0;c.vy=0;}
  function move(c,tx,ty,nav,tile,dt,budget,speed){
    const fromC=Math.floor(c.x/tile),fromR=Math.floor(c.y/tile),level=nav.level(fromC,fromR);
    if(!level||!(speed>0)||!Number.isFinite(tx)||!Number.isFinite(ty))return false;
    const dest=resolve(nav,tile,tx,ty,level);if(!dest)return false;
    const col=Math.floor(dest.x/tile),row=Math.floor(dest.y/tile);
    const walkable=(x,y)=>nav.level(x,y)===level&&!nav.waterAt(x,y);
    if(Math.hypot(c.x-dest.x,c.y-dest.y)<=tile*.3)return true;
    const now=budget.time;
    let route=routes.get(c);
    if(!route||route.nav!==nav||route.col!==col||route.row!==row){
      // A moving combat target can invalidate the route; defer excess searches rather than allocate one for every distant animal.
      if(route?.retryAt>now||budget.searches<=0)return false;
      if(!window.TilePathfinding?.findPath)return false;
      budget.searches--;stats.searches++;
      const path=window.TilePathfinding.findPath(fromC,fromR,col,row,walkable,{maxNodes:MAX_NODES,bounds:window.TilePathfinding.boxAround(fromC,fromR,col,row,12),cacheWalkability:true});
      route={nav,col,row,path:path||null,index:0,retryAt:now+(path?0:RETRY_S)};routes.set(c,route);
      if(!path){stats.blocked++;return false;}
    }else if(!route.path){
      if(route.retryAt<=now)routes.delete(c);
      return false;
    }
    let distance=Math.min(tile*12,speed*dt); // Finite work per actor even after a slow frame.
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
  function step(area,actors,nav,tile,dt,identity,time,removeDead){
    if(!nav||!window.SharedHerdCombat||!Array.isArray(actors)||!actors.length)return;
    const ready=actors.filter(c=>c.health>0&&!c._deathTransitionStarted&&!frozen(c)); // Never move a trapped, sheltered, mounted, or committed cliff-traversal actor.
    if(!ready.length)return;
    stats.steps++;
    for(const c of ready)enterOffline(c);
    const shared=window.SharedHerdCombat;shared.tick(dt,ready,[],[],area,tile,nav.layout,identity,true);
    const budget={searches:SEARCHES_PER_STEP,time}; // Rotating iteration distributes the bounded path budget across all adults.
    const start=cursor++%ready.length;
    for(let j=0;j<ready.length;j++){
      const c=ready[(start+j)%ready.length];if(!(c.health>0))continue;
      const def=c.def||{},speed=Math.max(0,Number(def.moveSpeed)||0);
      c.attackCooldownT=Math.max(0,(Number(c.attackCooldownT)||0)-dt);
      const controlled=shared.apply(c,[]),target=c.targetCreature;
      if(shared.fighting(c)&&target&&target.health>0&&shared.opposing(c,target)){
        const dist=Math.hypot(c.x-target.x,c.y-target.y),reach=Math.max(tile*.35,Number(def.attackRangePx)||tile*.85);
        const cCol=Math.floor(c.x/tile),cRow=Math.floor(c.y/tile),tCol=Math.floor(target.x/tile),tRow=Math.floor(target.y/tile);
        const sameGround=nav.level(cCol,cRow)>0&&nav.level(cCol,cRow)===nav.level(tCol,tRow)&&!nav.waterAt(cCol,cRow)&&!nav.waterAt(tCol,tRow);
        if(dist<=reach&&sameGround){
          if(c.attackCooldownT<=0){
            // Unobserved faction combat uses the native species' basic damage/cadence, without VFX, kill credit, loot, or simulated named animation hits.
            target.health=Math.max(0,target.health-Math.max(1,Number(def.attackDamage)||8));c.attackCooldownT=Math.max(.25,Number(def.attackCooldownS)||1);
            stats.strikes++;if(target.health<=0){stats.deaths++;removeDead(target);}
          }
        }else move(c,target.x,target.y,nav,tile,dt,budget,Number(def.chaseSpeed)||speed);
        continue;
      }
      const goal=!controlled&&c._herdMigrationGoal?c._herdMigrationGoal:{x:c.homeX,y:c.homeY};
      const arrived=move(c,goal.x,goal.y,nav,tile,dt,budget,speed);
      c.state=controlled?'return':c._herdMigrationGoal?'herd-migrating':arrived?'at-station-grazing':'return';
    }
  }
  window.HerdOffAreaSimulation=Object.freeze({terrain,resolve,step,leave,reset,frozen,snapshot:()=>({...stats})});
})();
