// Static, optional ruin seating. Clearance runs at generation, not every frame.
(function(root){
  'use strict';
  const KEY='ruinStoneBench', MAP='map_i_dev_random_ruin';
  const mounted=new Set(); // Live generation owners for debug snapshots.
  function candidates(room){
    if(room.w<4.5||room.d<3.7)return [];
    const left=room.x+1.55,right=room.x+room.w-1.55,north=room.z+.9,south=room.z+room.d-.9;
    return [{x:left,z:north,yaw:0},{x:right,z:south,yaw:Math.PI},{x:right,z:north,yaw:0},{x:left,z:south,yaw:Math.PI}];
  }
  function choose(room,clear,support,blocked,dimensions,doors=[],spawn=null){
    const half=dimensions.w/2+.27,depth=dimensions.d/2+.19; // Reserve space to stand in front of either seat.
    for(const site of candidates(room)){
      const facing=site.yaw===0?1:-1,y=support(site.x,site.z,room);
      if(!Number.isFinite(y))continue;
      const front=site.z+facing*(dimensions.d/2+1.05);
      const box={minX:site.x-half,maxX:site.x+half,minZ:Math.min(site.z-facing*depth,front),maxZ:Math.max(site.z-facing*depth,front),minY:y,maxY:y+1.25};
      if(spawn&&spawn.x>box.minX-.7&&spawn.x<box.maxX+.7&&spawn.z>box.minZ-.7&&spawn.z<box.maxZ+.7)continue;
      if(doors.some(door=>Math.abs(door.x-site.x)<(Number(door.width)||1)/2+half+.5&&Math.abs(door.z-site.z)<1.8))continue;
      if(!clear.box(box))continue;
      let grounded=true;
      for(const x of [box.minX+.08,site.x,box.maxX-.08])for(const z of [site.z-facing*depth*.75,site.z,front-.08*facing]){
        const h=support(x,z,room);
        if(!Number.isFinite(h)||Math.abs(h-y)>.10||blocked(x,z,y))grounded=false;
      }
      if(grounded)return {...site,y,box};
    }
    return null;
  }
  function mount({scene,parent,rooms,controls=[],addControl,removeControl,tag,limit=1,showToast,spawn=null}){
    const data=root.AuthoredFurniture?.peek?.(KEY),THREE=root.THREE,DS=root.DynamicSurfaces;
    const tables=root.FurnitureTableSystem,occupancy=root.DevRandomRuinTileOccupancy,reservations=root.RuinPlacementClearance;
    if(!data?.seatAnchors?.length||!THREE||!DS?.sampleSupport||!tables?.registerPlacement||!occupancy?.addSolidBox||!reservations?.reservations)return null;
    const seat=data.parts.find(p=>p.id==='seat')?.transform;
    if(!seat||!(seat.sx>0&&seat.sz>0))return null;
    const dimensions={w:seat.sx,d:seat.sz,h:seat.y+seat.sy/2}; // Collision follows the authored slab, not the two-tile placement grid.
    const owned=[],registered=[]; // Track exactly the scene objects, seat IDs and controls this owner creates.
    const owner={dispose(){
      for(const control of registered)removeControl?.(control);
      for(const entry of owned){
        tables.unregisterPlacement(MAP,entry.id);
        entry.group.parent?.remove(entry.group);
        entry.group.traverse(o=>{o.geometry?.dispose?.();if(o.material)for(const mat of Array.isArray(o.material)?o.material:[o.material])mat.dispose?.();});
      }
      occupancy.clearSolids?.(tag);
      owned.length=0;registered.length=0;mounted.delete(owner);
    },snapshot:()=>owned.map(e=>({id:e.id,x:e.site.x,y:e.site.y,z:e.site.z,yaw:e.site.yaw,seats:data.seatAnchors.length}))};
    const clear=reservations.reservations(scene,THREE,controls);
    const support=(x,z,room)=>{
      const expected=room.supportYAt?.(x,z)??room.y;
      if(!Number.isFinite(expected))return NaN;
      const sample=DS.sampleSupport(x,z,{minY:expected-.16,maxY:expected+.16,pad:.02});
      return Number.isFinite(sample?.y)?sample.y:NaN;
    };
    const blocked=(x,z,y)=>!!occupancy.solidAt?.(x,z,.12,y+.1)||!!DS.blockerAt?.(x,z,{radius:.12,y,actorHeight:1.25})||!!DS.pointInPit?.(x,z,.12,y);
    try{
      for(const room of rooms||[]){
        if(owned.length>=limit)break;
        const site=choose(room,clear,support,blocked,dimensions,room.doors,spawn);
        if(!site)continue;
        const group=root.AuthoredFurniture.buildGroup(data),id=tag+':'+room.id;
        group.name=id;group.userData.ruinFurnitureKey=KEY;
        group.position.set(site.x,site.y,site.z);group.rotation.y=site.yaw;parent.add(group);
        owned.push({id,group,site});
        // The standard ruin mesh scanner skips props shorter than .36; register the low bench explicitly.
        occupancy.addSolidBox(id,{cx:site.x,cz:site.z,halfX:dimensions.w/2,halfZ:dimensions.d/2,yaw:site.yaw,minY:site.y,maxY:site.y+dimensions.h},null,tag);
        const record={id,key:KEY,col:site.x-1,row:site.z-.5,rotYDeg:site.yaw*180/Math.PI,nonColliding:true};
        tables.registerPlacement(MAP,record,group,{sit:true,fw:2,fd:1,ruinSeatOnly:true}); // Normal named seat transforms; collision stays with ruin occupancy.
        for(let index=0;index<data.seatAnchors.length;index++){
          const control={kind:'ruinStoneBench',object:group,promptRoot:group,floorY:site.y,range:1.5,priority:12,touchIcon:'🪑',
            label:'Sit · seat '+(index+1),
            available:()=>!tables.isSeatTaken?.(MAP,{furnitureId:id,furnitureKey:KEY,seatIndex:index},'player'),
            onPress:()=>{
              const floor=root.DevRandomRuin?.getPlayerGroundSupportY?.();
              if(!Number.isFinite(floor)||Math.abs(floor-site.y)>.35||!group.parent)return;
              const result=root.FoliageFurnitureRuntime?.sitAtPlacement?.(KEY,record.col,record.row,2,1,record.rotYDeg,index,id);
              if(!result?.ok)showToast?.(result?.message||'Cannot sit right now.',false);
            }};
          registered.push(control);addControl?.(control);
        }
        clear.addBox(site.box); // Do not obstruct another seat's approach.
      }
    }catch(error){owner.dispose();throw error;}
    mounted.add(owner);return owner;
  }
  root.RuinStoneBenches=Object.freeze({mount,choose,snapshot:()=>({latestChange:'Altar-derived stone benches with two seats and floor-aware prompts.',benches:[...mounted].flatMap(o=>o.snapshot())})});
  const SP=root.DevRandomRuinSimplePuzzles;
  if(!SP?.registerComposer)return;
  let ground=null;
  const controls=[]; // Ground-level seats use the existing puzzle-composer interaction resolver.
  SP.registerComposer({id:'ruinStoneBenches',
    buildLate(kit,context,_rng,usedRooms){
      if(context.singleRoomTrial||context.hachutu||context.noLoot)return;
      const rooms=(context.meta?.rooms||[]).filter(r=>!usedRooms.has(r.id)).map(r=>{
        const b=kit.roomBounds(context.meta,r);
        return {id:r.id,x:b.minX,z:b.minZ,w:b.maxX-b.minX,d:b.maxZ-b.minZ,y:Number(context.meta.floorSurfaceY)||0,doors:kit.roomDoorways(context,r)};
      });
      ground=mount({scene:context.scene,parent:kit.group(),rooms,controls:[...kit.state.controls],addControl:c=>controls.push(c),removeControl:c=>{const i=controls.indexOf(c);if(i>=0)controls.splice(i,1);},tag:'ruin-benches-ground',limit:2,showToast:kit.deps?.showToast,spawn:context.spawn});
    },
    controls:()=>controls,
    clear(){ground?.dispose();ground=null;controls.length=0;},
    snapshot:()=>root.RuinStoneBenches.snapshot()
  });
})(typeof window!=='undefined'?window:globalThis);
