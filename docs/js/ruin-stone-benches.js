// Static, optional ruin seating. Clearance runs at generation, not every frame.
(function(root){
  'use strict';
  const KEY='ruinStoneBench', MAP='map_i_dev_random_ruin';
  const mounted=new Set(); // Live generation owners for debug snapshots.
  let deps=null; // Shared DevSpawner injection supplies the live player and normal seated-state authority.
  const init=root.DevSpawner?.init;
  if(init)root.DevSpawner.init=function(value){deps=value;return init.call(this,value);};
  function projectRooms(meta,origin,cs,storyY=0,eligible=null){
    const rawRooms=meta?.rooms||[]; // Match original room IDs, including the native room system's prefixed IDs.
    const allowed=eligible&&new Map(eligible.map(r=>[r.id.slice(r.id.indexOf(':')+1),r]));
    const doorPoint=door=>({axis:door.axis==='x'?'x':'z',x:origin.x+(door.axis==='x'?door.boundary:door.center)*cs,z:origin.z+(door.axis==='x'?door.center:door.boundary)*cs,width:Math.max(cs,(Number(door.widthCells)||1)*cs)});
    return rawRooms.flatMap(raw=>{
      const existing=allowed?.get(String(raw.id));if(allowed&&!existing)return [];
      const doors=(meta.doorways||[]).filter(d=>d.from===raw.id||d.to===raw.id).map(doorPoint);
      const entrance=meta.entrance;if(entrance&&String(raw.id)===String(meta.dungeonProgression?.entranceRoomId||'room_1'))doors.push(doorPoint(entrance));
      return [{id:existing?.id||raw.id,x:origin.x+raw.col*cs,z:origin.z+raw.row*cs,w:raw.w*cs,d:raw.h*cs,y:storyY+(Number(meta.floorSurfaceY)||0),supportYAt:existing?.supportYAt,doors}];
    });
  }
  function candidates(room){
    if(room.w<4.5||room.d<3.7)return [];
    const left=room.x+1.55,right=room.x+room.w-1.55,north=room.z+.9,south=room.z+room.d-.9;
    const center=room.x+room.w/2; // Additional wall positions help when both corners contain hardware.
    return [{x:left,z:north,yaw:0},{x:right,z:south,yaw:Math.PI},{x:right,z:north,yaw:0},{x:left,z:south,yaw:Math.PI},{x:center,z:north,yaw:0},{x:center,z:south,yaw:Math.PI}];
  }
  function choose(room,clear,support,blocked,dimensions,doors=[],spawn=null){
    const half=dimensions.w/2+.27,depth=dimensions.d/2+.19; // Reserve space to stand in front of either seat.
    for(const site of candidates(room)){
      const facing=site.yaw===0?1:-1,y=support(site.x,site.z,room);
      if(!Number.isFinite(y))continue;
      const front=site.z+facing*(dimensions.d/2+1.05);
      const box={minX:site.x-half,maxX:site.x+half,minZ:Math.min(site.z-facing*depth,front),maxZ:Math.max(site.z-facing*depth,front),minY:y,maxY:y+1.25};
      if(spawn&&spawn.x>box.minX-.7&&spawn.x<box.maxX+.7&&spawn.z>box.minZ-.7&&spawn.z<box.maxZ+.7)continue;
      if(doors.some(door=>{ // Reserve the full aperture and an inward crossing lane, for either wall orientation.
        const span=(Number(door.width)||1)/2+.45,reach=1.65;
        const dx=door.axis==='x'?reach:span,dz=door.axis==='x'?span:reach;
        return box.minX<door.x+dx&&box.maxX>door.x-dx&&box.minZ<door.z+dz&&box.maxZ>door.z-dz;
      }))continue;
      if(!clear.box(box))continue;
      let grounded=true;
      // Sample the entire footprint/approach at sub-tile spacing, not just nine isolated points.
      for(let ix=0;grounded&&ix<=Math.ceil((box.maxX-box.minX)/.45);ix++)for(let iz=0;iz<=Math.ceil((box.maxZ-box.minZ)/.45);iz++){
        const x=box.minX+.06+(box.maxX-box.minX-.12)*ix/Math.ceil((box.maxX-box.minX)/.45),z=box.minZ+.06+(box.maxZ-box.minZ-.12)*iz/Math.ceil((box.maxZ-box.minZ)/.45);
        const h=support(x,z,room);
        if(!Number.isFinite(h)||Math.abs(h-y)>.10||blocked(x,z,y)){grounded=false;break;}
      }
      if(grounded)return {...site,y,box};
    }
    return null;
  }
  function mount({scene,clearanceRoot=scene,parent,rooms,scope,controls=[],addControl,removeControl,tag,limit=1,showToast,spawn=null}){
    const data=root.AuthoredFurniture?.peek?.(KEY),THREE=root.THREE,DS=root.DynamicSurfaces;
    const tables=root.FurnitureTableSystem,occupancy=root.DevRandomRuinTileOccupancy,reservations=root.RuinPlacementClearance;
    if(!rooms?.length||!data?.seatAnchors?.length||!THREE||!DS?.sampleSupport||!tables?.registerPlacement||!occupancy?.addSolidBox||!reservations?.reservations)return null;
    const seat=data.parts.find(p=>p.id==='seat')?.transform;
    if(!seat||!(seat.sx>0&&seat.sz>0))return null;
    const dimensions={w:seat.sx,d:seat.sz,h:seat.y+seat.sy/2}; // Collision follows the authored slab, not the two-tile placement grid.
    const owned=[],registered=[],rejected=[]; // Track exactly the scene objects, seat IDs and controls this owner creates.
    let disposed=false; // Idempotent teardown: an old composer cannot clear the new generation's colliders.
    const owner={scene,dispose(){
      if(disposed)return;disposed=true;
      for(const control of registered)removeControl?.(control);
      for(const entry of owned){
        tables.unregisterPlacement(MAP,entry.id);
        entry.group.parent?.remove(entry.group);
        entry.group.traverse(o=>{o.geometry?.dispose?.();if(o.material)for(const mat of Array.isArray(o.material)?o.material:[o.material])mat.dispose?.();});
      }
      occupancy.clearSolids?.(tag);
      owned.length=0;registered.length=0;mounted.delete(owner);
    },snapshot:()=>owned.map(e=>({id:e.id,x:e.site.x,y:e.site.y,z:e.site.z,yaw:e.site.yaw,seats:data.seatAnchors.length})),rejected};
    const clear=reservations.reservations(clearanceRoot,THREE,controls); // Upper stories scan only their own scene subtree, never previously generated stories.
    const support=(x,z,room)=>{
      const expected=room.supportYAt?.(x,z)??room.y;
      if(!Number.isFinite(expected))return NaN;
      const sample=DS.sampleSupport(x,z,{scope,minY:expected-.16,maxY:expected+.16,pad:.02});
      return Number.isFinite(sample?.y)?sample.y:NaN;
    };
    const blocked=(x,z,y)=>!!occupancy.solidAt?.(x,z,.12,y+.1)||!!DS.blockerAt?.(x,z,{radius:.12,y,actorHeight:1.25})||!!(scope==='dev-random-ruin-interior'&&DS.pointInPit?.(x,z,.12,y)); // Native stories use exact supported cells; legacy floor-zero voids are height-independent.
    try{
      for(const room of rooms||[]){
        if(owned.length>=limit)break;
        const site=choose(room,clear,support,blocked,dimensions,room.doors,spawn);
        if(!site){rejected.push(String(room.id));continue;}
        const group=root.AuthoredFurniture.buildGroup(data),id=tag+':'+room.id;
        group.name=id;group.userData.ruinFurnitureKey=KEY;
        group.position.set(site.x,site.y,site.z);group.rotation.y=site.yaw;parent.add(group);
        owned.push({id,group,site});
        // The standard ruin mesh scanner skips props shorter than .36; register the low bench explicitly.
        const collider=occupancy.addSolidBox(id,{cx:site.x,cz:site.z,halfX:dimensions.w/2,halfZ:dimensions.d/2,yaw:site.yaw,minY:site.y,maxY:site.y+dimensions.h},null,tag);
        if(!collider){owner.dispose();return null;} // Optional furnishings never invalidate the dungeon's generation.
        const record={id,key:KEY,col:site.x-1,row:site.z-.5,rotYDeg:site.yaw*180/Math.PI,nonColliding:true};
        tables.registerPlacement(MAP,record,group,{sit:true,fw:2,fd:1,ruinSeatOnly:true}); // Normal named seat transforms; collision stays with ruin occupancy.
        const reachBlock=()=>{ // Cheap story/range rejection before the shared seat-reservation lookup or prompt geometry work.
          const floor=root.DevRandomRuin?.getPlayerGroundSupportY?.(),p=deps?.player,tile=deps?.TILE;
          if(!p||!(tile>0))return 'player-not-ready';
          if(disposed||!group.parent)return 'disposed';
          if(!Number.isFinite(floor)||Math.abs(floor-site.y)>.15)return 'different-floor';
          const dx=p.x/tile-site.x,dz=(p.y/tile-site.z)*(site.yaw===0?1:-1);
          if(!(dz>=dimensions.d/2+.02&&dz<=dimensions.d/2+1.05&&Math.abs(dx)<=dimensions.w/2+.27))return 'outside-front-approach';
          return deps?.canSitInRuin?.()===false?'player-state':null; // Enter from the reserved front approach, never through the back or neighboring wall.
        };
        for(let index=0;index<data.seatAnchors.length;index++){
          const target={furnitureId:id,furnitureKey:KEY,seatIndex:index}; // Stable named-seat identity for the prompt and press-time reservation check.
          const blockReason=()=>reachBlock()||(tables.isSeatTaken?.(MAP,target,'player')?'occupied':null);
          const control={kind:'ruinStoneBench',object:group,promptRoot:group,floorY:site.y,range:1.5,priority:12,touchIcon:'🪑',
            label:'Sit · seat '+(index+1),
            available:()=>blockReason()===null,
            seatDebug:()=>({reason:blockReason(),floor:root.DevRandomRuin?.getPlayerGroundSupportY?.(),navigation:deps?.areaNavigationDebug?.(),jump:deps?.player?._freeJump?.phase||null,climbing:!!deps?.player?.climbing,onClimbSurface:!!deps?.player?.onClimbSurface,lunging:!!deps?.player?.lunging,player:deps?.player&&{x:deps.player.x/deps.TILE,z:deps.player.y/deps.TILE}}), // On-demand browser/mobile diagnostics, not part of the per-frame probe.
            onPress:()=>{
              if(blockReason()!==null)return;
              const result=deps?.beginSitInteraction?.(KEY,record.col,record.row,2,1,record.rotYDeg,index,id);
              if(!result?.ok)showToast?.(result?.message||'Cannot sit right now.',false);
            }};
          registered.push(control);addControl?.(control);
        }
        clear.addBox(site.box); // Do not obstruct another seat's approach.
      }
    }catch(error){owner.dispose();throw error;}
    mounted.add(owner);return owner;
  }
  root.RuinStoneBenches=Object.freeze({mount,choose,projectRooms,clearScene:scene=>{for(const owner of mounted)if(owner.scene===scene)owner.dispose();},snapshot:()=>({latestChange:'Altar-derived seats with story-correct height, approach clearance, press-time reservation checks and safe teardown.',benches:[...mounted].flatMap(o=>o.snapshot()),rejected:[...mounted].flatMap(o=>o.rejected)})});
  const SP=root.DevRandomRuinSimplePuzzles;
  if(!SP?.registerComposer)return;
  let ground=null;
  const controls=[]; // Ground-level seats use the existing puzzle-composer interaction resolver.
  SP.registerComposer({id:'ruinStoneBenches',
    buildLate(kit,context,_rng,usedRooms){
      if(context.singleRoomTrial||context.hachutu||context.noLoot)return;
      const rooms=projectRooms(context.meta,context.floorOrigin||{x:kit.PAD,z:kit.PAD},(Number(context.meta?.cellSize)||.5)*(context.tileScale||2)).filter(r=>!usedRooms.has(r.id));
      ground=mount({scene:context.scene,parent:kit.group(),rooms,scope:context.floorScope,controls:[...kit.state.controls,...(root.DevRandomRuin?.getInteractionControls?.()||[])],addControl:c=>controls.push(c),removeControl:c=>{const i=controls.indexOf(c);if(i>=0)controls.splice(i,1);},tag:'ruin-benches-ground',limit:2,showToast:kit.deps?.showToast,spawn:context.spawn});
    },
    controls:()=>controls,
    clear(){ground?.dispose();ground=null;controls.length=0;},
    snapshot:()=>root.RuinStoneBenches.snapshot()
  });
})(typeof window!=='undefined'?window:globalThis);
