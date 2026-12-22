(() => {
  'use strict';

  // Local, input-led ground steering only. Collision still belongs to the
  // caller; this helper never moves actors or weakens their occupancy rules.
  // Mounts use real tile paths while forward is released. On foot, and on a
  // mount with forward held ('mountedForward'), only a physical-contact-like
  // probe permits a very short lateral slide; interaction and jump targets win.
  const PROFILES = Object.freeze({
    foot: { contactTiles: 0.055, lateralTiles: 0.20, maxTurn: Math.PI / 9 }, // Minimum imminent contact probe; widen only to match a real movement step.
    mounted: { lookTiles: 3.7, goalTiles: 4.6, maxSide: 3, maxTurn: Math.PI, maxNodes: 225 },
    mountedForward: { contactTiles: 0.055, lateralTiles: 0.20, maxTurn: Math.PI / 9 }, // Held forward reins get exactly the walking nudge.
  }); // Shared tuning for both player and rider steering.
  const states = {
    foot: makeState(),
    mounted: makeState(),
    mountedForward: makeState(),
  }; // Caches short local routes so neither movement loop runs A* every frame.
  const SCAN_INTERVAL_S = 0.12;
  const REPLAN_INTERVAL_S = 0.55;
  const CHUNK=12, HALO=6, WIDTH=CHUNK+2*HALO, FIELD_MAX_AGE_MS=1500, FIELD_LIMIT=24; // Lazy shared terrain cache.
  const SEARCH_RADIUS=7, SEARCH_WIDTH=2*SEARCH_RADIUS+1, SEARCH_SIZE=SEARCH_WIDTH*SEARCH_WIDTH; // Single local search budget.
  const npcStates=new WeakMap(); // Allocated only for actual NPC obstruction.
  const stats={fieldBuilds:0,fieldCellsScanned:0,fieldHits:0,rayProbesSaved:0,nativeRaySamples:0,nativeSegmentChecks:0,searches:0,nodes:0,npcSearches:0,npcBudgetSkips:0,gradientRoutes:0}; // Pixel Probe counters.
  const chunks=new Map(); // Active grid identity and bounded chunk residency.
  let fieldDeps=null,fieldGrid=null,fieldArea=null,nextFieldBuild=-Infinity,nextNpcSearch=-Infinity; // Build/search throttles.
  const nowMs=()=>fieldDeps?.now?.()??(typeof performance!=='undefined'?performance.now():Date.now());
  function init(deps){fieldDeps=deps;chunks.clear();fieldGrid=null;fieldArea=null;nextFieldBuild=-Infinity;nextNpcSearch=-Infinity;}
  function invalidate(area,col,row){
    if(area!=null&&fieldArea!==area)return;
    if(!Number.isFinite(col)||!Number.isFinite(row)){chunks.clear();return;}
    for(const [key,c] of chunks)if(col>=c.x&&col<c.x+WIDTH&&row>=c.y&&row<c.y+WIDTH)chunks.delete(key);
  }
  // Two-pass chessboard distance transform. D minus half a cell and the
  // sub-cell offset is a lower bound on L-infinity clearance to cached solid
  // terrain. It does NOT certify dynamic props or actor-specific geometry.
  function clearance(area,x,y,tile){
    if(!fieldDeps||!(tile>0)||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const grid=fieldDeps.getGrid(area);
    if(!grid)return null;
    if(grid!==fieldGrid||area!==fieldArea){chunks.clear();fieldGrid=grid;fieldArea=area;nextFieldBuild=-Infinity;}
    const px=x/tile,py=y/tile,col=Math.floor(px),row=Math.floor(py);
    const cx=Math.floor(col/CHUNK),cy=Math.floor(row/CHUNK),key=cx+','+cy,now=nowMs();
    let chunk=chunks.get(key);
    if(!chunk||now-chunk.at>FIELD_MAX_AGE_MS){
      if(now<nextFieldBuild)return null; // At most one cold build in a game frame.
      nextFieldBuild=now+35;
      const ox=cx*CHUNK-HALO,oy=cy*CHUNK-HALO,cells=new Uint8Array(WIDTH*WIDTH);
      for(let j=0;j<WIDTH;j++)for(let i=0;i<WIDTH;i++){
        const c=ox+i,r=oy+j,t=grid[r]?.[c];
        cells[j*WIDTH+i]=!t||fieldDeps.isBlocked(t,area,c,r)?0:HALO+1;
      }
      for(let j=0;j<WIDTH;j++)for(let i=0;i<WIDTH;i++){
        const k=j*WIDTH+i;let d=cells[k];
        if(i)d=Math.min(d,cells[k-1]+1);
        if(j){d=Math.min(d,cells[k-WIDTH]+1);if(i)d=Math.min(d,cells[k-WIDTH-1]+1);if(i+1<WIDTH)d=Math.min(d,cells[k-WIDTH+1]+1);}
        cells[k]=d;
      }
      for(let j=WIDTH-1;j>=0;j--)for(let i=WIDTH-1;i>=0;i--){
        const k=j*WIDTH+i;let d=cells[k];
        if(i+1<WIDTH)d=Math.min(d,cells[k+1]+1);
        if(j+1<WIDTH){d=Math.min(d,cells[k+WIDTH]+1);if(i)d=Math.min(d,cells[k+WIDTH-1]+1);if(i+1<WIDTH)d=Math.min(d,cells[k+WIDTH+1]+1);}
        cells[k]=d;
      }
      chunk={x:ox,y:oy,cells,at:now};
      if(chunks.size>=FIELD_LIMIT&&!chunks.has(key))chunks.delete(chunks.keys().next().value);
      chunks.set(key,chunk);stats.fieldBuilds++;stats.fieldCellsScanned+=WIDTH*WIDTH; // Expose the real cache-build work, not just saved rays.
    }else stats.fieldHits++;
    const k=(row-chunk.y)*WIDTH+col-chunk.x,a=chunk.cells;
    return {distance:Math.max(0,a[k]-.5-Math.max(Math.abs(px-col-.5),Math.abs(py-row-.5))),gx:(a[k+1]-a[k-1])*.5,gy:(a[k+WIDTH]-a[k-WIDTH])*.5};
  }

  function makeState() {
    return {
      area: null, lastX: NaN, lastY: NaN, dirX: 0, dirY: 0, planDirX: 0, planDirY: 0,
      scanAge: Infinity, routeAge: Infinity, blocked: false, clearScans: 0,
      path: null, index: 0, footSide: 0, footStepTiles: 0, footStallS: 0,
      stallS: 0, bestWaypointDist: Infinity, forceScan: false, contact: false, failures: 0, targetX: NaN, targetY: NaN, retryAt: -Infinity,
      probes: 0, plans: 0, contactTiles: 0, status: 'idle', // Recent physical travel and stalling close the low-FPS collision gap.
      output: { x: 0, y: 0, engaged: true, turnRad: 0 },
    };
  }

  function reset(mode) {
    if (!states[mode]) return;
    const st = states[mode];
    st.path = null;
    st.index = 0;
    st.stallS=0;st.bestWaypointDist=Infinity;st.forceScan=false;st.contact=false;st.failures=0;
    st.footSide = 0;
    if (mode !== 'mounted') {
      st.lastX = st.lastY = NaN; // Forget stale walking position after teleport or input release.
      st.dirX = st.dirY = 0; // Mounted turn history keeps its established reset behavior.
    }
    st.footStepTiles = 0;
    st.footStallS = 0;
    st.contactTiles = 0;
    st.blocked = false;
    st.planDirX = st.planDirY = 0; // Tracks the intentional direction at the last route plan.
    st.clearScans = 0;
    st.scanAge = Infinity;
    st.routeAge = Infinity;
    st.status = 'idle';
  }

  function rayIsClear(x, y, vx, vy, distance, tile, canOccupy) {
    const steps = Math.max(1, Math.ceil(distance / (tile * 0.32))); // Fractional-footprint samples between tile centers.
    for (let i = 1; i <= steps; i++) {
      const progress = distance * i / steps;
      stats.nativeRaySamples++;
      if (!canOccupy(x + vx * progress, y + vy * progress)) return false;
    }
    return true;
  }

  function segmentClear(x,y,nx,ny,tile,canOccupy,traverse){
    stats.nativeSegmentChecks++; // Includes actor-specific native sweeps outside rayIsClear.
    if(traverse)return traverse(x,y,nx,ny);
    const d=Math.hypot(nx-x,ny-y);
    return d<1e-8||rayIsClear(x,y,(nx-x)/d,(ny-y)/d,d,tile,canOccupy);
  }
  // One bounded multi-goal flood replaces up to 21 independent A* attempts.
  // Numeric indices, one center result per cell and a fixed queue; first
  // edges start at the real fractional position. Edges use native sweeps.
  function findRoute(st,profile,area,x,y,dx,dy,tile,canOccupy,traverse,targetX,targetY){
    const startCol=Math.floor(x/tile),startRow=Math.floor(y/tile),ox=startCol-SEARCH_RADIUS,oy=startRow-SEARCH_RADIUS;
    const start=SEARCH_RADIUS*SEARCH_WIDTH+SEARCH_RADIUS;
    const parents=new Int16Array(SEARCH_SIZE);parents.fill(-1);
    const occupancy=new Uint8Array(SEARCH_SIZE),goals=new Uint8Array(SEARCH_SIZE),queue=new Int16Array(SEARCH_SIZE);
    const targetDist=Number.isFinite(targetX)?Math.hypot(targetX-x,targetY-y)/tile:Infinity;
    const exactGoal=targetDist<=profile.goalTiles+1&&targetDist>.65;
    const indexOf=(c,r)=>c>=ox&&c<ox+SEARCH_WIDTH&&r>=oy&&r<oy+SEARCH_WIDTH?(r-oy)*SEARCH_WIDTH+c-ox:-1;
    const centerX=i=>(ox+i%SEARCH_WIDTH+.5)*tile,centerY=i=>(oy+Math.floor(i/SEARCH_WIDTH)+.5)*tile;
    const clear=i=>{if(i<0)return false;if(!occupancy[i])occupancy[i]=canOccupy(centerX(i),centerY(i))?1:2;return occupancy[i]===1;};
    if(exactGoal){
      // An exact target can be walkable even when its tile center is not.
      // Neighboring centers are accepted only after verifying the final segment.
      const targetCol=Math.floor(targetX/tile),targetRow=Math.floor(targetY/tile);
      for(let row=targetRow-1;row<=targetRow+1;row++)for(let col=targetCol-1;col<=targetCol+1;col++){
        const i=indexOf(col,row);
        if(i>=0&&i!==start)goals[i]=1;
      }
    }else for(const forward of [profile.goalTiles,profile.goalTiles-1,profile.goalTiles+1]){
      for(let side=-profile.maxSide;side<=profile.maxSide;side++){
        const i=indexOf(Math.floor(x/tile+dx*forward-dy*side),Math.floor(y/tile+dy*forward+dx*side));
        if(i>=0&&i!==start)goals[i]=1;
      }
    }
    st.plans++;stats.searches++;
    const hint=clearance(area,x+dx*tile,y+dy*tile,tile);
    const lateral=hint?-dy*hint.gx+dx*hint.gy:0,side=lateral<0?-1:1; // Favor increasing clearance.
    const dirs=[[1,0],[-1,0],[0,1],[0,-1]].sort((a,b)=>
      (b[0]*dx+b[1]*dy+.2*side*(-dy*b[0]+dx*b[1]))-(a[0]*dx+a[1]*dy+.2*side*(-dy*a[0]+dx*a[1])));
    // A flat gradient (e.g. a perfectly centered rock) still needs a stable
    // side. Try a few cheap tangent lanes before the bounded flood. Each
    // candidate is validated as TWO complete native segments, so a nook
    // that merely looks open cannot be accepted as an exit.
    const laneOffsets=[[2,1.4],[1.7,2.4],[1.1,3.1]]; // Near tangent, broad brush, wider turn.
    for(const [forward,width] of laneOffsets){
      if(exactGoal&&forward>targetDist*.8)continue;
      for(const sign of [side,-side]){
        const i=indexOf(Math.floor(x/tile+dx*forward-dy*sign*width),Math.floor(y/tile+dy*forward+dx*sign*width));
        if(i<0||i===start||!clear(i))continue;
        const wx=centerX(i),wy=centerY(i);
        if(!segmentClear(x,y,wx,wy,tile,canOccupy,traverse))continue;
        if(exactGoal?!segmentClear(wx,wy,targetX,targetY,tile,canOccupy,traverse):
          !segmentClear(wx,wy,wx+dx*profile.lookTiles*tile,wy+dy*profile.lookTiles*tile,tile,canOccupy,traverse))continue;
        stats.gradientRoutes++;return [{col:ox+i%SEARCH_WIDTH,row:oy+Math.floor(i/SEARCH_WIDTH)}];
      }
    }
    let head=0,tail=1;queue[0]=start;parents[start]=start;
    let expanded=0;
    while(head<tail&&expanded<profile.maxNodes){
      const cur=queue[head++];expanded++;stats.nodes++;
      const wx=cur===start?x:centerX(cur),wy=cur===start?y:centerY(cur);
      if(goals[cur]&&(exactGoal?segmentClear(wx,wy,targetX,targetY,tile,canOccupy,traverse)
          :segmentClear(wx,wy,wx+dx*tile*1.15,wy+dy*tile*1.15,tile,canOccupy,traverse))){
        const path=[];for(let i=cur;i!==start;i=parents[i])path.push({col:ox+i%SEARCH_WIDTH,row:oy+Math.floor(i/SEARCH_WIDTH)});
        path.reverse();
        // Collapse consecutive collinear cells; no new collision queries or
        // diagonal corner cuts, and fewer stop/turn decisions at tile centers.
        for(let i=path.length-2;i>0;i--){
          const a=path[i-1],b=path[i],c=path[i+1];
          if((b.col-a.col)*(c.row-b.row)===(b.row-a.row)*(c.col-b.col))path.splice(i,1);
        }
        return path;
      }
      const c=ox+cur%SEARCH_WIDTH,r=oy+Math.floor(cur/SEARCH_WIDTH);
      for(const [dc,dr] of dirs){
        const next=indexOf(c+dc,r+dr);
        if(next<0||parents[next]!==-1||!clear(next))continue;
        if(!segmentClear(wx,wy,centerX(next),centerY(next),tile,canOccupy,traverse))continue;
        parents[next]=cur;queue[tail++]=next;
      }
    }
    return null;
  }
  function followRoute(st,x,y,dx,dy,tile,dt,maxTurn=Math.PI){
    while(st.index<st.path.length){
      const wp=st.path[st.index];
      if(Math.hypot((wp.col+.5)*tile-x,(wp.row+.5)*tile-y)>tile*.16)break;
      st.index++;st.bestWaypointDist=Infinity;st.stallS=0;
    }
    if(st.index>=st.path.length){st.path=null;st.status='arrived';st.scanAge=Infinity;return null;}
    const wp=st.path[st.index],wx=(wp.col+.5)*tile,wy=(wp.row+.5)*tile,d=Math.hypot(wx-x,wy-y);
    if(d<st.bestWaypointDist-tile*.035){st.bestWaypointDist=d;st.stallS=0;}else st.stallS+=Math.max(0,dt||0);
    if(st.stallS>1.0){st.path=null;st.status='no-route';st.routeAge=0;st.retryAt=nowMs()+REPLAN_INTERVAL_S*1000;st.scanAge=Infinity;return null;}
    const desired=Math.atan2(wy-y,wx-x),requested=Math.atan2(dy,dx);
    const delta=Math.atan2(Math.sin(desired-requested),Math.cos(desired-requested));
    const turn=Math.max(-maxTurn,Math.min(maxTurn,delta)),result=st.output;
    result.x=Math.cos(requested+turn);result.y=Math.sin(requested+turn);result.turnRad=turn;result.waypointDistance=d;
    st.status='detouring';return result;
  }
  function hasNpcRoute(actor){return !!npcStates.get(actor)?.path;}
  function resetNpc(actor){npcStates.delete(actor);}
  // Called only on a collision or while a cached detour is active.
  function steerNpc(actor,area,x,y,tx,ty,tile,canOccupy,dt,blocked,traverse){
    if(!actor||!Number.isFinite(tx)||!Number.isFinite(ty)||!(tile>0))return null;
    const dx=tx-x,dy=ty-y,dist=Math.hypot(dx,dy);
    if(dist<tile*.65){resetNpc(actor);return null;}
    let st=npcStates.get(actor);
    if(st&&(st.area!==area||Math.hypot(tx-st.targetX,ty-st.targetY)>tile*.9||Math.hypot(x-st.lastX,y-st.lastY)>tile*1.8)){resetNpc(actor);st=null;}
    if(!st&&!blocked)return null;
    if(!st){st=makeState();st.targetX=tx;st.targetY=ty;npcStates.set(actor,st);}
    st.area=area;st.lastX=x;st.lastY=y;
    if(st.path){const result=followRoute(st,x,y,dx/dist,dy/dist,tile,dt);if(result)return result;}
    if(!blocked)return null;
    const now=nowMs();
    if(now<st.retryAt)return null;
    if(now<nextNpcSearch){stats.npcBudgetSkips++;return null;}
    nextNpcSearch=now+90;st.retryAt=now+700;stats.npcSearches++;st.targetX=tx;st.targetY=ty;
    st.path=findRoute(st,PROFILES.mounted,area,x,y,dx/dist,dy/dist,tile,canOccupy,traverse,tx,ty);
    st.index=0;st.bestWaypointDist=Infinity;st.stallS=0;
    return st.path?followRoute(st,x,y,dx/dist,dy/dist,tile,dt):null;
  }
  function noteMountCollision(){const st=states.mounted;st.contact=true;if(!st.blocked){st.forceScan=true;st.blocked=true;}}

  // The same facing-based action targets used by the game take precedence
  // over foot steering. Query these only after a genuine near-contact probe.
  function facingIntentionalStop(area, x, y, dx, dy, tile) {
    const player = window.__climbDebug?.getPlayer?.(); // The current live player, not a duplicated facing controller.
    if (!player || Math.hypot(player.x - x, player.y - y) > tile * 0.2) return false;
    const facing = Number(player.angle); // Intentional object focus follows facing, even while the left stick strafes.
    if (!Number.isFinite(facing)) return false;
    const faceX = Math.cos(facing), faceY = Math.sin(facing); // Only used for nearby interaction/jump priority.
    if (window.WorldPopupText?.debugSnapshot?.()?.interactionRows?.length) return true;
    if (window.ClimbSystem?.getClimbTarget?.() || window.ClimbSystem?.getWorldClimbTarget?.()) return true;
    const frontX = x / tile + faceX * 0.28, frontY = y / tile + faceY * 0.28; // Just inside the faced adjacent object.
    if (window.InteriorDoorTiles?.blocksBox?.(area, frontX, frontY, 0.12)) return true;
    return window.PlayerJump?.hasJumpableSupportAhead?.(x, y, faceX, faceY, 0.42) === true;
  }

  // On-foot behavior is intentionally NOT the mounted route follower. The
  // player must already be within ~0.055 tile of colliding before we act.
  // Once pressed against an obstacle, choose only a short free sideways lane
  // and bend velocity slightly toward it; native axis collision does the rest.
  function steerFoot(st, profile, area, x, y, dx, dy, tile, canOccupy, dt) {
    // A fixed 0.055-tile probe can miss genuine native collision at low FPS.
    // Use the last actual movement step, or a tiny fallback after stalled
    // input, so this tests the imminent collision instead of seeing ahead.
    const stalledFrameReach = st.footStallS >= 0.07
      ? Math.min(0.48, 4.8 * Math.max(0, Number(dt) || 0)) : 0; // Last-resort low-FPS collision recovery, less than half a tile.
    const contactTiles = Math.min(0.48, Math.max(profile.contactTiles, st.footStepTiles * 1.05,
      stalledFrameReach)); // At most one plausible ground-movement frame, never a planned route.
    st.contactTiles = contactTiles; // Diagnostic snapshot shows the actual probe, not a recomputed estimate.
    const contactX = x + dx * contactTiles * tile, contactY = y + dy * contactTiles * tile; // Native collision remains authoritative.
    if (canOccupy(contactX, contactY)) {
      st.blocked = false;
      st.footSide = 0;
      st.status = 'clear';
      return null; // No pre-emptive steering, and no lingering slide after clearing the edge.
    }
    st.blocked = true;
    if (st.scanAge >= SCAN_INTERVAL_S || st.status === 'idle' || st.status === 'clear' || st.status === 'yielding') {
      st.scanAge = 0;
      st.probes++;
      if (facingIntentionalStop(area, x, y, dx, dy, tile)) {
        st.footSide = 0;
        st.status = 'yielding';
        return null; // Facing a door, interaction, climb, or jump target is deliberate.
      }
      const sideX = -dy, sideY = dx; // Only the two directions perpendicular to the held input.
      const initial = st.footSide || 1; // Keep a stable side when both lanes are otherwise equivalent.
      let best = 0, bestScore = -1;
      for (const sign of [initial, -initial]) {
        const sx = sideX * sign, sy = sideY * sign;
        const nearX = x + sx * tile * 0.09, nearY = y + sy * tile * 0.09; // No sideways collision shortcut.
        const farX = x + sx * profile.lateralTiles * tile, farY = y + sy * profile.lateralTiles * tile; // Maximum local lateral foresight.
        if (!canOccupy(nearX, nearY) || !canOccupy(farX, farY)) continue;
        const score = canOccupy(farX + dx * tile * 0.22, farY + dy * tile * 0.22) ? 2 : 1; // One small forward tie-break probe, not a goal.
        if (score > bestScore) { bestScore = score; best = sign; }
      }
      st.footSide = best;
      st.status = best ? 'sliding' : 'no-lane';
    }
    if (st.status === 'yielding' || !st.footSide) return null;
    const angle = Math.atan2(dy, dx) + st.footSide * profile.maxTurn; // Keeps desired movement overwhelmingly forward.
    const result = st.output; // Reuse the same object as the mounted steering path.
    result.x = Math.cos(angle);
    result.y = Math.sin(angle);
    result.turnRad = st.footSide * profile.maxTurn;
    return result;
  }

  // Returns null for untouched direct movement, otherwise a unit direction.
  // mode: 'foot', 'mounted' or 'mountedForward'; area prevents routes surviving region changes.
  function steer(mode, area, x, y, inputX, inputY, tile, canOccupy, dt) {
    const profile = PROFILES[mode], st = states[mode];
    if (!profile || typeof canOccupy !== 'function' || !(tile > 0)) return null;
    const strength = Math.hypot(inputX, inputY);
    if (!(strength > 0.001) || !Number.isFinite(x) || !Number.isFinite(y)) {
      reset(mode);
      return null;
    }
    const dx = inputX / strength, dy = inputY / strength;
    const priorX = st.lastX, priorY = st.lastY; // Actual prior position, only for contact-distance estimation.
    const restarted = st.area !== area || Math.hypot(x - st.lastX, y - st.lastY) > tile * 1.8 ||
        dx * st.dirX + dy * st.dirY < 0.82 ||
        ((st.path || st.status === 'no-route') && dx * st.planDirX + dy * st.planDirY < 0.82);
    if (restarted) reset(mode); // New area, teleport, or deliberate turn cancels the previous detour.
    st.area = area;
    st.lastX = x; st.lastY = y;
    st.dirX = dx; st.dirY = dy;
    st.scanAge += Math.max(0, dt || 0);
    st.routeAge += Math.max(0, dt || 0);
    if (mode !== 'mounted') {
      if (!restarted && Number.isFinite(priorX) && Number.isFinite(priorY)) {
        const advance = (x - priorX) * dx + (y - priorY) * dy; // Real progress along the held movement direction.
        if (advance > tile * 0.007) {
          st.footStepTiles = Math.min(0.22, advance / tile);
          st.footStallS = 0;
        } else {
          st.footStallS += Math.max(0, dt || 0);
        }
      }
      return steerFoot(st, profile, area, x, y, dx, dy, tile, canOccupy, dt); // Walking never enters A*.
    }

    // Commit to a valid escape, especially when it temporarily goes
    // backward out of a U-shaped nook. No forward scans during this detour.
    const contact=st.contact;st.contact=false; // Consume collision evidence even if following a route this frame.
    if(st.path){
      const result=followRoute(st,x,y,dx,dy,tile,dt,profile.maxTurn);
      if(result)return result;
    }
    if(st.scanAge>=SCAN_INTERVAL_S||st.forceScan){
      st.probes++;
      const forced=st.forceScan;st.forceScan=false;
      const hint=clearance(area,x,y,tile);
      if(hint&&hint.distance>profile.lookTiles+.5&&!forced&&!contact){
        const mid=profile.lookTiles*tile*.5,end=profile.lookTiles*tile;
        st.blocked=!canOccupy(x+dx*mid,y+dy*mid)||!canOccupy(x+dx*end,y+dy*end);
        stats.rayProbesSaved+=Math.max(0,Math.ceil(profile.lookTiles/.32)-2);
      }else st.blocked=forced||contact||!rayIsClear(x,y,dx,dy,profile.lookTiles*tile,tile,canOccupy);
      st.clearScans=st.blocked?0:st.clearScans+1;st.scanAge=0;
    }
    if(!st.blocked){st.status='clear';st.failures=0;return null;}
    const retryDelay=Math.min(4.4,REPLAN_INTERVAL_S*2**Math.max(0,st.failures-1)); // A stationary fence must not repeatedly burn the entire local search budget.
    if(!st.path&&(st.routeAge>=retryDelay||st.status!=='no-route')){
      st.planDirX=dx;st.planDirY=dy;
      st.path=findRoute(st,profile,area,x,y,dx,dy,tile,canOccupy);
      st.index=0;st.routeAge=0;st.bestWaypointDist=Infinity;st.stallS=0;
      st.failures=st.path?0:st.failures+1;
    }
    if(!st.path){st.status='no-route';return null;}
    return followRoute(st,x,y,dx,dy,tile,dt,profile.maxTurn);
  }

  // Mobile-friendly diagnostics: inspect through the game's existing debug
  // console/pixel-probe integrations without relying on browser devtools.
  function debugSnapshot() {
    const out = {};
    for (const [mode, st] of Object.entries(states)) {
      out[mode] = {
        status: st.status, area: st.area, blocked: st.blocked,
        waypoint: st.path?.[st.index] || null, plans: st.plans, probes: st.probes,
        side: mode !== 'mounted' ? st.footSide : null,
        contactTiles: mode !== 'mounted' ? st.contactTiles : null,
      };
    }
    out.shared={...stats,cachedChunks:chunks.size,fieldScope:'terrain only; native collision retained',latestChange:'Shared terrain clearance; exact-target approaches verified; cache and sweep work counted.'};
    return out;
  }

  window.GroundObstacleAvoidance = Object.freeze({init,invalidate,clearance,steer,reset,noteMountCollision,hasNpcRoute,resetNpc,steerNpc,debugSnapshot});
})();
