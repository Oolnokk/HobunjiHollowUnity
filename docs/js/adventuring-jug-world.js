// Runtime bridge: the isolated jug rules own liquid units; this owns world traces and temporary presentation.
(() => {
  'use strict';
  const ACTIONS=Object.freeze(['jug_pour','jug_splash','jug_empty']); // Stable physical action IDs.
  const MAX_FLIGHTS=4, GRAVITY=9.8, STEP=.05, MAX_STEPS=48; // Bounded trace work per release.
  let deps=null,rules=null,area=null,scene=null,lastTrace=null; // Injected game authority and active-scene lifetime.
  const flights=[], receivers=new Set(), surfaces=new Map(); // Temporary flight visuals, authored puzzle receivers, and consecrated decals.
  // Angles are holder-relative degrees: +90 pitch makes the canonical -90° PNG plane upright.
  const idlePose=Object.freeze({x:0,y:.08,z:.16,pitch:90,yaw:0,roll:0});
  const pose=(x,y,z,pitch,yaw=0,roll=0)=>Object.freeze({x,y,z,pitch,yaw,roll});
  const gestures=Object.freeze({
    jug_pour:{duration:.84,strike:.34,keys:[[0,idlePose],[.16,pose(0,.18,.23,105)],[.34,pose(0,.16,.34,205)],[.53,pose(0,.12,.33,215)],[.84,idlePose]]},
    jug_splash:{duration:.62,strike:.29,keys:[[0,idlePose],[.17,pose(.10,.16,.10,108,-42,-12)],[.29,pose(0,.19,.38,158,0,0)],[.39,pose(-.12,.12,.25,173,44,12)],[.62,idlePose]]},
    jug_empty:{duration:1.16,strike:.46,keys:[[0,idlePose],[.22,pose(0,.26,.20,125)],[.46,pose(0,.28,.36,265)],[.76,pose(0,.21,.37,270)],[1.16,idlePose]]},
  }); // Three distinct smooth windup, release and recovery gestures; no generic weapon swing state.
  const sampledPose={...idlePose}; // Reused for all pose samples, including idle frames.
  let gesture=null,lastGesture=null; // One pending action; release only after the game writes its strike transform.
  let simulationMs=0; // Advances only with gameplay dt; menus do not consume consecration duration.
  let surfaceGeometry=null,surfaceMaterial=null; // Shared by every consecrated tile, never cloned per tick.
  const key=t=>t.x+','+t.z+','+t.y;
  const local=()=>window.ActorRegistry?.getLocalPlayer?.()||deps?.getPlayer?.();
  const getArea=()=>deps?.getArea?.();
  const getScene=()=>deps?.getScene?.();
  const finite=p=>p&&[p.x,p.y,p.z].every(Number.isFinite);
  const isUndead=a=>!!(a?.isHarlyaoLich||a?.isMinion||a?.isHarlyaoDemolitionist||a?.ruinSkeletonTheme||a?.isUndead||a?.def?.undead||a?.def?.isUndead||/skeleton|ghoul|lich|undead|revenant/i.test(String(a?.creatureKey||a?.enemyClass||a?.def?.id||'')));
  function held(){return !!deps?.isHolding?.();}
  function showSurface(t){
    const THREE=window.THREE, active=getScene();
    if(!THREE||!active||t.area!==getArea())return;
    const k=key(t);
    if(surfaces.has(k))return;
    surfaceGeometry ||= new THREE.PlaneGeometry(.96,.96);
    surfaceMaterial ||= new THREE.MeshBasicMaterial({color:0x7df4ae,transparent:true,opacity:.28,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
    const mesh=new THREE.Mesh(surfaceGeometry,surfaceMaterial);
    mesh.name='life_water_consecrated_tile';mesh.rotation.x=-Math.PI/2;mesh.position.set(t.x+.5,t.y+.035,t.z+.5);
    active.add(mesh);surfaces.set(k,mesh);
  }
  function removeSurface(t){const mesh=surfaces.get(key(t));if(mesh){mesh.parent?.remove(mesh);surfaces.delete(key(t));}}
  function disposeFlight(f){f.points?.parent?.remove(f.points);f.points?.geometry?.dispose();f.points?.material?.dispose();}
  function clear(){
    cancelGesture('area-or-character-change');
    if(area)rules?.clearArea(area);
    for(const f of flights){rules?.cancelImpact(f.ticket);disposeFlight(f);}
    flights.length=0;
    for(const mesh of surfaces.values())mesh.parent?.remove(mesh);
    surfaces.clear();rules?.endDodge(local());
  }
  function init(injected){
    clear();deps=injected;area=getArea();scene=getScene();simulationMs=0;
    rules=window.HobunjiCreateJugRuntime({
      nowMs:()=>simulationMs,
      onStateChanged:(actor,state)=>{
        if(actor!==local())return;
        updateHeldLiquid(state);
        deps.saveState?.(state);
        deps.refresh?.();
      },
      extinguishTile:(t,owner)=>window.PersistentGroundFire?.extinguishTile?.(t),
      clearPlasmTile:t=>{
        if(t.area==='map_i_dev_random_ruin')window.DevRandomRuinLichThemes?.clearPlasmTile?.(t);
        else if(window.UndergroundEnvironment?.isPlanarMine?.(t.area))window.MinePlanarEnvironment?.clearPlasmTile?.(t); // Kanthium floors share holy-water cleansing.
        window.HarlyaoLichCombat?.clearPlasmTile?.(t); // Also clears the independent fallback if the ruin composer was unavailable.
      },
      fillReceptacle:(receiver,liquid,units,owner)=>visibleInScene(receiver.root)&&receiver.available?.()!==false?receiver.accept(liquid,units,owner):0,
      onConsecrated:showSurface,onConsecrationExpired:removeSurface,
      actorsInArea:deps.actorsInArea,actorTile:deps.actorTile,
      isAlive:a=>Number(a?.health)>0&&!a._downed&&!a._deathTransitionStarted&&!a._denHidden&&!a._timeKnockedOut,
      isUndead,
      healLiving:a=>window.ResourceSystem?.applyHealthRecovery?.(a,Math.max(1,(window.ResourceSystem?.getEffectiveMax?.(a,'health')||100)*.01)),
      damageUndead:a=>window.DamageAuthority?.hit?.(a,Math.max(1,(window.ResourceSystem?.getEffectiveMax?.(a,'health')||100)*.01),a.x,a.y,0,{tag:'life-water',environmentalImpact:true,ignoreDodge:true,noStagger:true,friendlyFire:true,afflictionBonuses:{}}),
    });
  }
  function updateHeldLiquid(state){
    window.CharacterHeldTools?.setJugLiquidColor?.(rules.LIQUIDS[state.liquid]?.color ?? null);
  }
  function ensureArea(){
    const a=getArea(),s=getScene();
    if(a!==area||s!==scene){clear();area=a;scene=s;}
  }
  // Puzzle composers register the physical receiving opening and their existing progress authority.
  function registerReceptacle(receiver){
    if(!receiver?.root||typeof receiver.accept!=='function')return ()=>{};
    receivers.add(receiver);return ()=>receivers.delete(receiver);
  }
  function visibleInScene(root){
    for(let node=root;node;node=node.parent){if(node.visible===false)return false;if(node===scene)return true;}
    return false;
  }
  function targetCandidates(includeSources){
    const result=[];
    const registered=window.FurniturePuzzleRuntime?.liquidReceivers?.(area)||[];
    for(const receiver of [...receivers,...registered]){
      if(receiver.area!==area||!visibleInScene(receiver.root)||receiver.available?.()===false)continue;
      result.push({root:receiver.root,receiver:registered.includes(receiver)?receiver:{...receiver,available:()=>receivers.has(receiver)&&receiver.available?.()!==false}});
    }
    // Only on a release, never in HUD refresh or idle frames. Use the authored liquid surface, not the whole tree/basin.
    if(includeSources)scene?.traverse?.(root=>{
      const liquid=root.userData?.lifeTotemAuthoritativeLiquidMaterial?'lifeWater':root.userData?.adventuringLiquidSource;
      if((liquid==='water'||liquid==='lifeWater')&&visibleInScene(root)){
        root.updateWorldMatrix?.(true,false); // Freshly attached or re-grounded authored liquid uses its actual world transform.
        let sourceTile=root.userData?.liquidBasinTile||null; // A Life Sapling's bowl hangs over its own blocked furniture tile; a world Root Totem has a synthetic checkpoint collision tile.
        if(liquid==='lifeWater')for(let node=root;node&&node!==scene;node=node.parent){
          const loc=node.userData?.rootTotemLocation;
          if(loc?.mapId===area&&Number.isInteger(loc.x)&&Number.isInteger(loc.y)){sourceTile={x:loc.x,z:loc.y};break;}
        }
        result.push({root,liquid,sourceTile});
      }
    });
    return result;
  }
  function trace(origin,direction,speed,candidates,gravity=GRAVITY,sourceTile=null){
    const THREE=window.THREE;
    const points=[{x:origin.x,y:origin.y,z:origin.z}]; // Physical trajectory used for both droplets and first-hit resolution.
    const from=new THREE.Vector3(origin.x,origin.y,origin.z),to=new THREE.Vector3(),delta=new THREE.Vector3();
    const raycaster=new THREE.Raycaster();
    let vy=direction.y*speed;
    const vx=direction.x*speed,vz=direction.z*speed;
    const steps=sourceTile?Math.ceil(2.7/(speed*STEP)):MAX_STEPS; // Refill-only straight sweep stops at jug reach instead of crossing the zone.
    for(let i=0;i<steps;i++){
      to.set(from.x+vx*STEP,from.y+vy*STEP-.5*gravity*STEP*STEP,from.z+vz*STEP);
      vy-=gravity*STEP;
      const ground=window.RangedWeapons?.traceLiquidSegment?.(from,to,sourceTile);
      let fraction=ground?.t??Infinity,hit=ground?{kind:ground.kind,y:ground.y}:null;
      delta.copy(to).sub(from);const distance=delta.length();
      if(distance>1e-7&&candidates.length){
        raycaster.set(from,delta.multiplyScalar(1/distance));raycaster.near=0;raycaster.far=distance;
        for(const candidate of candidates){
          const intersection=raycaster.intersectObject(candidate.root,true)[0];
          const t=intersection?intersection.distance/distance:Infinity;
          // The lip of a vessel and its opening can be nearly coplanar; do not accept a receiver behind a wall.
          if(t<=fraction+1e-5&&t<=1){fraction=t;hit={kind:candidate.receiver?'receptacle':'source',...candidate};}
        }
      }
      if(hit){
        from.lerp(to,Math.max(0,Math.min(1,fraction)));
        points.push({x:from.x,y:from.y,z:from.z});
        const tile=(hit.kind==='ground'||hit.kind==='floor')&&Number.isFinite(hit.y)?{area,x:Math.floor(from.x),z:Math.floor(from.z),y:hit.y}:null;
        return {points,duration:(i+Math.max(.05,Math.min(1,fraction)))*STEP,tile,receiver:hit.receiver,liquid:hit.liquid||(tile&&deps.isWaterTile?.(tile)?'water':null),sourceRoot:hit.liquid?hit.root:null,kind:hit.kind};
      }
      from.copy(to);points.push({x:from.x,y:from.y,z:from.z});
    }
    return {points,duration:steps*STEP,tile:null,kind:'miss'};
  }
  // A nearby reticle-aligned surface is a target, not just a launch direction.
  // Solve the initial velocity for a short gravity arc that reaches that surface,
  // then re-run the physical sweep: an intervening obstacle still wins.
  function aimedPour(origin,direction,candidates){
    const sight=trace(origin,direction,6,candidates,0);
    if(sight.tile||sight.receiver||sight.liquid){
      const target=sight.points.at(-1),dx=target.x-origin.x,dy=target.y-origin.y,dz=target.z-origin.z;
      const horizontal=Math.hypot(dx,dz);
      if(horizontal<=4&&dy<=1.5&&dy>=-12){
        // Extend slightly through the selected surface; collision, not an artificial endpoint, resolves the impact.
        const distance=Math.hypot(dx,dy,dz),extra=distance>.01?.06/distance:0;
        const t=Math.max(.22,Math.min(1.8,Math.max(horizontal/4.5,Math.sqrt(Math.max(0,-dy)/GRAVITY))));
        const v={x:dx*(1+extra)/t,y:dy*(1+extra)/t+.5*GRAVITY*t,z:dz*(1+extra)/t};
        return trace(origin,v,1,candidates);
      }
    }
    return trace(origin,direction,3,candidates);
  }
  // Screen-space selection must resolve the actual small opening instead of a
  // fixed-distance camera convergence point. The subsequent physical sweep
  // still rejects walls or floors between the animated mouth and the target.
  function openingDirection(origin,fallback,candidates){
    if(!candidates.length)return {direction:fallback,candidate:null};
    const ray=deps.getAimRay?.(),THREE=window.THREE;
    if(!finite(ray?.origin)||!finite(ray?.direction))return {direction:fallback,candidate:null};
    const length=Math.hypot(ray.direction.x,ray.direction.y,ray.direction.z);
    if(length<1e-7)return {direction:fallback,candidate:null};
    const start=new THREE.Vector3(ray.origin.x,ray.origin.y,ray.origin.z);
    const dir=new THREE.Vector3(ray.direction.x/length,ray.direction.y/length,ray.direction.z/length);
    const caster=new THREE.Raycaster();caster.set(start,dir);caster.near=0;caster.far=Math.hypot(start.x-origin.x,start.y-origin.y,start.z-origin.z)+5;
    let nearest=null,dist=Infinity;
    for(const c of candidates){
      const aimRoot=c.root.userData?.liquidAimRoot; // A vessel whose whole body selects its liquid.
      const hit=caster.intersectObject(aimRoot||c.root,true)[0];if(!hit||hit.distance>=dist)continue;
      const p=aimRoot?c.root.getWorldPosition(new THREE.Vector3()):hit.point||{x:start.x+dir.x*hit.distance,y:start.y+dir.y*hit.distance,z:start.z+dir.z*hit.distance};
      const dx=p.x-origin.x,dy=p.y-origin.y,dz=p.z-origin.z,d=Math.hypot(dx,dy,dz);
      if(d<1e-6||d>(c.liquid?2.7:4))continue;
      nearest={direction:{x:dx/d,y:dy/d,z:dz/d},candidate:c};dist=hit.distance;
    }
    return nearest||{direction:fallback,candidate:null};
  }
  function makeFlight(ticket,paths){
    const THREE=window.THREE;
    const count=paths.length*5; // Five small motes per stream, one GPU draw per action.
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(count*3),3));
    const material=new THREE.PointsMaterial({color:rules.LIQUIDS[ticket.liquid].color,size:.075,transparent:true,opacity:.85,depthWrite:false});
    const points=new THREE.Points(geometry,material);points.name='adventuring_jug_droplets';points.frustumCulled=false;
    scene.add(points);
    const f={ticket,paths,points,age:0,duration:Math.max(...paths.map(p=>p.duration))};
    flights.push(f);animate(f);return f;
  }
  function animate(f){
    const attr=f.points.geometry.attributes.position;let index=0;
    for(const path of f.paths)for(let n=0;n<5;n++){
      const age=f.age-n*.025;
      if(age<0||age>path.duration){attr.setXYZ(index++,0,-10000,0);continue;}
      const frame=Math.min(path.points.length-1,age/STEP),i=Math.floor(frame),a=path.points[i],b=path.points[Math.min(i+1,path.points.length-1)],t=frame-i;
      attr.setXYZ(index++,a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t);
    }
    attr.needsUpdate=true;
  }
  function finish(f){
    const primary=f.paths[0];
    const impact={area:f.ticket.area,tile:primary.tile,tiles:f.paths.map(p=>p.tile).filter(Boolean),receptacle:f.ticket.action!=='splash'?primary.receiver:null};
    const result=rules.resolveImpact(f.ticket,impact);lastTrace={action:f.ticket.action,kind:primary.kind,point:primary.points.at(-1),...result};
  }
  function canAnimate(){
    const actor=local();
    return held()&&!!actor&&Number(actor.health)>0&&!actor.dodging&&!actor.prone&&!actor._downed&&deps?.canAnimate?.()!==false;
  }
  function cancelGesture(reason){
    if(!gesture)return;
    lastGesture={action:gesture.action,phase:'cancelled',reason,released:gesture.released};
    gesture=null;
  }
  function use(action){
    if(!rules||!ACTIONS.includes(action)||!canAnimate())return false;
    ensureArea();
    if(gesture||flights.length>=MAX_FLIGHTS||!scene)return false;
    if(action!=='jug_pour'&&!rules.getState(local()).units)return false;
    window.BandageSystem?.cancel?.('action', {action}); // An accepted jug gesture owns the hands, even on direct calls.
    gesture={action,elapsed:0,released:false,releaseDue:false,area,actor:local()};
    lastGesture={action,phase:'windup',released:false};return true;
  }
  function sampleGesture(def,elapsed){
    const keys=def.keys;
    let i=1;
    while(i<keys.length-1&&elapsed>keys[i][0])i++;
    const [a,from]=keys[i-1],[b,to]=keys[i];
    const t=Math.max(0,Math.min(1,(elapsed-a)/(b-a))),smooth=t*t*(3-2*t);
    sampledPose.x=from.x+(to.x-from.x)*smooth;sampledPose.y=from.y+(to.y-from.y)*smooth;sampledPose.z=from.z+(to.z-from.z)*smooth;
    sampledPose.pitch=from.pitch+(to.pitch-from.pitch)*smooth;sampledPose.yaw=from.yaw+(to.yaw-from.yaw)*smooth;sampledPose.roll=from.roll+(to.roll-from.roll)*smooth;
    return sampledPose;
  }
  function advancePose(dt){
    if(!gesture)return idlePose;
    if(!canAnimate()||gesture.area!==getArea()||gesture.actor!==local()||scene!==getScene()){
      cancelGesture('lost-action-ownership');return idlePose;
    }
    const def=gestures[gesture.action];
    const next=gesture.elapsed+(Number.isFinite(dt)?Math.max(0,dt):0);
    // Pin the strike frame even if a slow frame overshoots it. The mouth must
    // be sampled from the tipped jar, never a recovery or stale idle transform.
    gesture.elapsed=Math.min(next,gesture.released?def.duration:def.strike);
    if(!gesture.released&&gesture.elapsed>=def.strike)gesture.releaseDue=true;
    if(gesture.elapsed>=def.duration){
      lastGesture={action:gesture.action,phase:'complete',released:gesture.released,result:gesture.result};
      gesture=null;return idlePose;
    }
    return sampleGesture(def,gesture.elapsed);
  }
  function releasePose(){
    if(!gesture?.releaseDue||gesture.released)return false;
    if(!canAnimate()||gesture.area!==getArea()||gesture.actor!==local()||scene!==getScene()){
      cancelGesture('lost-before-release');return false;
    }
    const active=gesture; // Save/HUD callbacks may cancel the active gesture synchronously.
    active.releaseDue=false;active.released=true;
    active.result=release(active.action);
    if(gesture===active)lastGesture={action:active.action,phase:'released',released:true,result:active.result};
    return active.result;
  }
  function release(action){
    if(!rules||!held()||!ACTIONS.includes(action))return false;
    ensureArea();
    if(flights.length>=MAX_FLIGHTS)return false;
    const actor=local(),origin=deps.getMouth?.(),direction=deps.getAim?.(origin);
    if(!actor||!scene||!finite(origin)||!finite(direction)||!window.RangedWeapons?.traceLiquidSegment)return false;
    const state=rules.getState(actor), candidates=action==='jug_splash'?[]:targetCandidates(action==='jug_pour');
    const opening=openingDirection(origin,direction,candidates); // Only this exact reticle source may opt into its own marker exception.
    let primary=null;
    if(action==='jug_pour'&&opening.candidate?.sourceTile){
      const selected=opening.candidate;
      // Filling is an immediate reach interaction, not a thrown projectile. Validate a straight mouth-to-liquid path.
      const source=trace(origin,opening.direction,6,candidates,0,selected.sourceTile);
      const point=source.points.at(-1); // Shared debug reports the first actual obstruction or the selected liquid surface.
      if(source.sourceRoot===selected.root&&source.liquid==='lifeWater'&&Math.hypot(point.x-origin.x,point.y-origin.y,point.z-origin.z)<=2.7)primary=source;
      else {
        lastTrace={action:'fill',kind:source.kind,point,sourceTile:selected.sourceTile,accepted:false};
        deps.toast?.('Cannot reach the Life Totem basin from here.',false);
        return false; // An intentional but obstructed refill must never accidentally empty the jug.
      }
    }
    // Never carry the marker exception into a pour or splash.
    if(!primary&&action!=='jug_splash')primary=aimedPour(origin,opening.direction,candidates);
    // Action 1 doubles as fill when the first hit is a liquid source in reach; no charge is spent.
    if(action==='jug_pour'&&primary?.liquid){
      const p=primary.points.at(-1);
      if(Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z)<=2.7){
        const filled=rules.fill(actor,primary.liquid);
        lastTrace={action:'fill',kind:primary.kind,liquid:primary.liquid,point:p,accepted:filled}; // Existing mobile jug debug records accepted and refused fills.
        if(filled){
          deps.toast?.(primary.liquid==='lifeWater'?'Filled with Life Water (6/6).':'Filled with Water (12/12).',true);return true;
        }
        deps.toast?.(state.liquid===primary.liquid?'The jug is already full.':'Empty the jug before changing liquids.',false);
        return false; // A failed refill never releases liquid accidentally.
      }
    }
    if(!state.units){deps.toast?.('Aim at water or a Life Totem basin to fill the jug.',false);return false;}
    let paths;
    if(action==='jug_pour'||action==='jug_empty'&&primary?.receiver)paths=[primary];
    else{
      const ring=action==='jug_empty',angle=Math.atan2(direction.z,direction.x),count=ring?12:9;
      paths=[];
      for(let i=0;i<count;i++){
        const yaw=angle+(ring?i*Math.PI*2/count:(i/(count-1)-.5)*Math.PI/2);
        // An outer ring or a forward fan, never a perfect continuous damaging disc.
        const speed=ring?3.4:(i%2?2.5:4);
        paths.push(trace(origin,{x:Math.cos(yaw)*.96,y:.28,z:Math.sin(yaw)*.96},speed,[]));
      }
    }
    const ticket=rules.beginAction(actor,area,action.slice(4));
    if(!ticket)return false;
    makeFlight(ticket,paths);return true;
  }
  function buttons(){
    const s=rules?.getState(local())||{units:0},name=s.liquid==='lifeWater'?'Life Water':'Water';
    return [
      {action:ACTIONS[0],icon:'💧',label:s.units?'Pour / Fill ('+s.units+' '+name+')':'Fill Jug',inputAction:'action1',style:'primary',allowed:true},
      {action:ACTIONS[1],icon:'💦',label:'Splash',inputAction:'action2',style:'secondary',allowed:s.units>0},
      {action:ACTIONS[2],icon:'🏺',label:'Empty ('+s.units+')',inputAction:'action3',style:'secondary',allowed:s.units>0},
    ];
  }
  function beginDodge(actor){
    ensureArea();
    if(!rules?.beginDodge(actor,area,!held()))return false;
    window.KnockbackCollisionImpact?.extinguishInWater?.(actor); // Belt water also clears existing Burning and Kindling at roll start.
    return true; // Duplicate start notifications cannot spend another unit.
  }
  function dodgeStep(actor,x0,z0,x1,z1){
    if(!rules?.dodgeProtected(actor,area))return;
    const tile=deps.tileSize,steps=Math.max(1,Math.ceil(Math.hypot(x1-x0,z1-z0)/(tile*.2))),cells=[];
    for(let i=0;i<=steps;i++){
      const x=(x0+(x1-x0)*i/steps)/tile,z=(z0+(z1-z0)*i/steps)/tile;
      const y=deps.dodgeSupportY?.(actor,x,z);
      if(Number.isFinite(y))cells.push({area,x,z,y});
    }
    rules.dodgeTiles(actor,area,cells);
  }
  function update(dt){
    if(!rules)return;
    ensureArea();
    const elapsed=Number.isFinite(dt)?Math.max(0,dt):0;
    simulationMs+=elapsed*1000;
    const actor=local();
    if(gesture&&!canAnimate())cancelGesture('interrupted');
    if(!actor?.dodging||actor.health<=0||actor._downed||actor.prone)rules.endDodge(actor);
    for(let i=flights.length-1;i>=0;i--){
      const f=flights[i];f.age+=elapsed;
      if(!f.resolved&&f.age>=f.duration){finish(f);f.resolved=true;} // Apply liquid as soon as the first-impact trajectory arrives, not after its visual tail.
      if(f.age>=f.duration+.12){disposeFlight(f);flights.splice(i,1);}
      else animate(f);
    }
    if(elapsed>0)rules.update();
  }
  function escapeTarget(actor){
    if(!rules?.hasArea(area)||!isUndead(actor)||deps.actorArea?.(actor)!==area)return null; // Idle undead do no surface sampling.
    const t=deps.actorTile(actor,area);
    if(!t||!rules.isConsecrated(t))return null;
    const tile=deps.tileSize;
    // Find the nearest reachable dry tile; deterministic tie-breaking, no searches when not consecrated.
    for(let radius=1;radius<=3;radius++)for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++){
      if(Math.max(Math.abs(dx),Math.abs(dz))!==radius)continue;
      const x=Math.floor(t.x)+dx+.5,z=Math.floor(t.z)+dz+.5;
      if(rules.isConsecrated({area,x,z,y:t.y})||!deps.canEscape?.(actor,x*tile,z*tile,t.y))continue;
      return {x:x*tile,y:z*tile};
    }
    return null;
  }
  window.AdventuringJug=Object.freeze({
    init,held,buttons,use,advancePose,releasePose,cancelGesture,registerReceptacle,beginDodge,dodgeStep,update,escapeTarget,isUndead,
    isGestureActive:()=>!!gesture, // Read-only ownership for low-priority actions.
    onBelt:()=>!held()&&!!rules?.hasLiquid(local()),
    contents:()=>{ // Local player's jug for the screen HUD; null before init.
      if(!rules)return null;
      const state=rules.getState(local()),def=rules.LIQUIDS[state.liquid];
      return {...state,capacity:def?.capacity||0,color:def?.color??null,label:state.liquid==='lifeWater'?'Life water jug':'Water jug'};
    },
    restore:(actor,state)=>{
      clear();
      if(!rules?.restore(actor,state))return false;
      if(actor===local())updateHeldLiquid(rules.getState(actor));
      return true;
    },
    isConsecrated:t=>rules?.isConsecrated(t)||false,
    dodgeProtected:(actor,a)=>rules?.dodgeProtected(actor,a)||false,
    debug:()=>({...rules?.debug(local()),held:held(),flights:flights.length,lastTrace,animation:gesture?{action:gesture.action,elapsed:gesture.elapsed,strike:gestures[gesture.action].strike,released:gesture.released,pose:{...sampledPose}}:null,lastGesture}),
  });
})();
