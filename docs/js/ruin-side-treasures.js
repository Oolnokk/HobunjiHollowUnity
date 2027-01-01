// RuinSideTreasures — the optional Dungeon Chests of the layered tier ruins. None counts toward wing progression.
// Side rooms off a brazier chamber (room.variant):
//   cubes   — linked rotating-block pillars (V50 LinkedCubePuzzlePrototypeV2 rules); solving raises the chest.
//   obelisk — the V50 stacked rotating obelisk: turn its three rings until the symbols line up.
//   pump    — pump a rope over a death pit high enough to reach the chest ledge.
//   tower   — light the torch by the door, swing to a narrow pillar over the pit, and throw the torch back
//             at the brazier above the doorway; a second pillar rises from the pit carrying the chest.
// And in a wing's first room (the checkpoint brazier's room):
//   hungChest — a chest netted (ice in Tothal ruins) to the ceiling; any dungeon fire drops it.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RuinSideTreasures=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  // A→A,B,C  B→A,B,D  C→A,C,D  D→D: the same linkage as the V50 linked cube pair.
  const LINKS=Object.freeze([[0,1,2],[0,1,3],[0,2,3],[3]]);
  const LABELS=Object.freeze(['A','B','C','D']);
  const CUBE=.6,CAP=.08,PITCH=CUBE+CAP,HALF_SEPARATION=1.1,SYMBOL=.4;
  const ICON_BASE='assets/hud/generic_icons/';
  const ICONS=Object.freeze(['icon_horseshoe.png','icon_wheat.png','icon_tbu.png','icon_map.png']);
  const hash=value=>{let h=2166136261;for(const ch of String(value))h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;return h;};
  const mod4=value=>((value%4)+4)%4;
  const RING_LINKS=Object.freeze([[0],[1],[2]]); // The stacked obelisk's rings turn independently, as in V50.
  const applyMove=(states,control,direction=1,links=LINKS)=>{
    const next=states.slice();
    for(const cube of links[control])next[cube]=mod4(next[cube]+direction);
    return next;
  };
  const solvedStates=states=>states.every(state=>state===states[0]);
  // Scrambled by legal moves only, so every start is solvable and none starts solved.
  function scramble(seed,links=LINKS){
    let value=hash(seed)||1,states=new Array(links.length).fill(0);
    const roll=n=>{value=(Math.imul(value,1664525)+1013904223)>>>0;return Math.floor(value/4294967296*n);};
    for(let step=11+roll(8);step>0;step--)states=applyMove(states,roll(links.length),roll(2)?1:-1,links);
    if(solvedStates(states))states=applyMove(states,0,1,links);
    return states;
  }

  function stone(THREE,color){
    return root.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',color:color||'#777267',
      materialFillEnabled:!!color,materialFillColor:color||null,materialFillMode:color?'always':'never',
    })||new THREE.MeshBasicMaterial({color:color||'#777267'});
  }

  // Shared lifetime for both kinds: meshes, controls, colliders and fire targets.
  function owner(options,name){
    const {THREE,parent,addControl,removeControl}=options;
    const DS=options.DynamicSurfaces||root.DynamicSurfaces;
    const area=options.mapId||'map_i_dev_random_ruin';
    const group=new THREE.Group();group.name=name;parent.add(group);
    const controls=[],blockers=[],cleanups=[],materials=[],geometries=[];
    const rec={group,disposed:false,chest:null,babies:0};
    rec.mesh=(label,geometry,material,x,y,z,into=group)=>{
      const mesh=new THREE.Mesh(geometry,material);
      mesh.name=label;mesh.position.set(x,y,z);mesh.userData.devRuinFootprintIgnore=true;
      into.add(mesh);
      root.HobunjiSurfaceStretchUV?.mapMesh?.(mesh,{label:'ruin-side-treasure-stone',maxPatchWorldSize:6});
      geometries.push(mesh.geometry);
      return mesh;
    };
    rec.material=material=>{materials.push(material);return material;};
    rec.control=control=>{if(control){addControl?.(control);controls.push(control);}};
    rec.cleanup=fn=>cleanups.push(fn);
    rec.blocker=(label,x,z,w,d,minY,maxY,enabled=()=>true)=>{
      const record={id:name+':'+label,scope:'ruin-side-treasures',
        bounds:{minX:x-w/2,maxX:x+w/2,minZ:z-d/2,maxZ:z+d/2},minY,maxY,
        enabled:()=>!rec.disposed&&enabled(),
        blocksAt:(_x,_z,height,_record,radius,query)=>{
          const y=query?.worldY??query?.y??query?.floorY??options.getPlayerY?.();
          return Number.isFinite(y)&&y+Math.max(height,radius)>=minY&&y-radius<maxY;
        }};
      DS?.registerBlocker?.(record);blockers.push(record);
    };
    const removeFootprints=root.AreaFootprintBlockers?.register?.(name,{area,
      blocksBox:(x,z,half,worldY)=>{
        const y=worldY??options.getPlayerY?.();
        return blockers.some(r=>x+half>r.bounds.minX&&x-half<r.bounds.maxX&&z+half>r.bounds.minZ&&z-half<r.bounds.maxZ
          &&y+half>=r.minY&&y-half<r.maxY&&r.enabled());
      }});
    rec.makeChest=(id,x,y,z,tier,yaw=0)=>{
      const chest=root.DevRandomRuinDungeonChests?.create?.({id,parent:group,x,y,z,yaw,tier,theme:options.theme,secret:true});
      if(!chest)return null;
      chest.group.userData.devRuinFootprintManaged=true;
      rec.chest=chest;
      return chest;
    };
    rec.dispose=()=>{
      if(rec.disposed)return;
      rec.disposed=true;
      for(const fn of cleanups.splice(0))fn();
      for(const control of controls.splice(0))removeControl?.(control);
      for(const record of blockers)DS?.remove?.(record.id);
      if(typeof removeFootprints==='function')removeFootprints();
      else root.AreaFootprintBlockers?.unregister?.(name);
      parent.remove(group);
      for(const geometry of geometries)geometry.dispose?.();
      for(const material of materials)material.dispose?.();
    };
    return rec;
  }
  const nearFloor=(options,y)=>Math.abs(Number(options.getPlayerY?.())-y)<.9;
  // Side-room coordinates: u runs from the doorway wall into the room, v runs across it.
  function frame(room){
    const side=room.entrySide||'S';
    const forward={E:[1,0],W:[-1,0],S:[0,1],N:[0,-1]}[side],right=[forward[1],-forward[0]];
    const cx=room.x+room.w/2,cz=room.z+room.d/2,length=forward[0]?room.w:room.d,width=forward[0]?room.d:room.w;
    return {forward,right,length,width,axis:forward[0]?'x':'z',
      yaw:Math.atan2(-forward[0],-forward[1]),
      at:(u,v=0)=>({x:cx+forward[0]*(u-length/2)+right[0]*v,z:cz+forward[1]*(u-length/2)+right[1]*v}),
      along:p=>(p.x-cx)*forward[0]+(p.z-cz)*forward[1]+length/2,
      box:(u0,u1,v0,v1)=>{
        const a={x:cx+forward[0]*(u0-length/2)+right[0]*v0,z:cz+forward[1]*(u0-length/2)+right[1]*v0};
        const b={x:cx+forward[0]*(u1-length/2)+right[0]*v1,z:cz+forward[1]*(u1-length/2)+right[1]*v1};
        return {minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minZ:Math.min(a.z,b.z),maxZ:Math.max(a.z,b.z)};
      }};
  }
  // A chest that only becomes real once its puzzle is solved.
  function rewardChest(rec,options,id,x,y,z,yaw,solved){
    const chest=rec.makeChest(id,x,y,z,options.tier||2,yaw);
    if(!chest)return null;
    chest.group.visible=!!chest.opened;
    chest.control.floorY=y;
    chest.control.available=()=>!rec.disposed&&solved()&&!chest.opened&&nearFloor(options,y);
    rec.control(chest.control);
    return chest;
  }
  function announce(options,message){
    root.RuinInteractionAudio?.puzzleComplete?.();
    options.showToast?.(message,true);
    options.onStateChange?.();
  }

  function createTurningStones(options={}){
    const {THREE,room,parent}=options;
    if(!THREE?.Group||!room||!parent)return null;
    const obelisk=room.variant==='obelisk',links=obelisk?RING_LINKS:LINKS;
    const rec=owner(options,'ruin-turning-stones-'+room.id);
    const floor=Number(room.y)||0,{at,yaw}=frame(room); // The stones stand across the far end, facing the doorway.
    const stoneMaterial=rec.material(stone(THREE)),capMaterial=rec.material(stone(THREE,'#4d3831'));
    const icons=ICONS.map(file=>{
      const map=THREE.TextureLoader?new THREE.TextureLoader().load(ICON_BASE+file):null;
      if(map&&THREE.SRGBColorSpace)map.colorSpace=THREE.SRGBColorSpace;
      return rec.material(new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false}));
    });
    const state={states:scramble((options.seed??0)+':'+room.id,links),solved:false};
    const segments=[];
    const chestAt=at(8.1);
    const chest=rewardChest(rec,options,'side-stones:'+room.id,chestAt.x,floor,chestAt.z,yaw,()=>state.solved);
    const show=()=>segments.forEach((segment,index)=>{segment.rotation.y=yaw+state.states[index]*Math.PI/2;});
    function solve(quiet){
      state.solved=true;
      if(!chest)return;
      chest.group.visible=true;chest.secretRevealed=true;
      if(!quiet)announce(options,obelisk?'The rings align — something rises beyond the obelisk.':'The stones agree — something rises between them.');
    }
    function turn(index){
      if(rec.disposed||state.solved)return false;
      state.states=applyMove(state.states,index,1,links);show();
      root.RuinInteractionAudio?.mechanism?.(segments[index]);
      if(solvedStates(state.states))solve(false);
      return true;
    }
    function segmentAt(index,x,y,z,label,control){
      const segment=new THREE.Group();segment.name=label;segment.position.set(x,y,z);rec.group.add(segment);
      rec.mesh(label+'-cube',new THREE.BoxGeometry(CUBE,CUBE,CUBE),stoneMaterial,0,CUBE/2,0,segment);
      rec.mesh(label+'-cap',new THREE.BoxGeometry(CUBE*1.12,CAP,CUBE*1.12),capMaterial,0,CUBE+CAP/2,0,segment);
      icons.forEach((material,face)=>{
        const turnAngle=face*Math.PI/2,half=CUBE/2+.004;
        const plane=rec.mesh('turning-stone-symbol',new THREE.PlaneGeometry(SYMBOL,SYMBOL),material,
          Math.sin(turnAngle)*half,CUBE/2,Math.cos(turnAngle)*half,segment);
        plane.rotation.y=turnAngle;
        plane.userData.decalImagePath=ICON_BASE+ICONS[face]; // Lets the hit pulse light this sigil.
      });
      segments[index]=segment;
      rec.control({kind:'ruinTurningStone',object:segment,promptRoot:segment,floorY:floor,
        label:()=>control,available:()=>false, // Turned by shooting it (js/ruin-cube-targets.js).
        rangedHit:()=>turn(index)});
    }
    const pillars=obelisk?[0]:[-HALF_SEPARATION,HALF_SEPARATION];
    pillars.forEach((v,pillar)=>{
      const base=at(6.9,v);
      rec.blocker('pillar-'+pillar,base.x,base.z,CUBE+.1,CUBE+.1,floor,floor+PITCH*3);
      if(obelisk){
        for(let level=0;level<3;level++)segmentAt(level,base.x,floor+level*PITCH,base.z,'turning-obelisk-ring-'+level,
          'Turn Obelisk Ring '+(level+1));
        return;
      }
      rec.mesh('turning-stone-base-'+pillar,new THREE.BoxGeometry(CUBE,CUBE,CUBE),stoneMaterial,base.x,floor+CUBE/2,base.z).rotation.y=yaw;
      for(let level=1;level<3;level++){
        const index=pillar*2+(level===2?0:1);
        segmentAt(index,base.x,floor+level*PITCH,base.z,'turning-stone-'+LABELS[index],'Turn Stone '+LABELS[index]);
      }
    });
    show();
    if(chest){
      rec.blocker('chest',chestAt.x,chestAt.z,.8,.8,floor,floor+.42,()=>chest.group.visible);
      if(chest.opened){state.states.fill(0);show();solve(true);}
    }
    rec.roomId=room.id;rec.turn=turn;
    rec.tick=()=>{};
    rec.snapshot=()=>({kind:room.variant||'cubes',roomId:room.id,states:state.states.slice(),solved:state.solved,opened:!!chest?.opened});
    return rec;
  }

  // ---- rope rooms ------------------------------------------------------
  const ANCHOR_U=3.5,ANCHOR_RISE=3.35,PERCH_TOP=1.6; // The proven wing-rope pivot; a perch top above head height that needs a pumped swing.
  const perchFor=(variant,length)=>variant==='tower'?{u0:6.4,u1:7.9,v0:-.75,v1:.75}:{u0:6.5,u1:length,v0:-1.4,v1:1.4};

  // The death pit, the rope over it and the high perch both rope rooms share.
  function ropeRoom(options){
    const {THREE,room,pit}=options;
    const rec=owner(options,'ruin-rope-room-'+room.id);
    const floor=Number(room.y)||0,space=frame(room),DS=options.DynamicSurfaces||root.DynamicSurfaces;
    const depth=Number(options.pitDepth)||1.5,tradition=String(options.theme||'hronal').toLowerCase();
    const stoneMaterial=rec.material(stone(THREE));
    const owned=[],pitMaterials=[];
    const deathPit=root.RuinJumpShaft?.buildDeathPit?.({THREE,group:rec.group,owned,materials:pitMaterials,DS,
      scope:'ruin-layer-death-pits',id:'ruin-side-pit-'+room.id,bounds:pit,topY:floor,bottomY:floor-depth,storyY:floor,
      tradition,seed:options.seed??0,name:'ruin-side-pit-'+room.id,plasmLabel:'side-pit-'+room.id});
    rec.cleanup(()=>{
      deathPit?.dispose?.();
      for(const mesh of owned)mesh.geometry?.dispose?.();
      for(const material of pitMaterials)material.dispose?.();
    });
    const surfaces=[];
    function surface(id,box,topY){
      const record={id:'ruin-side-'+room.id+'-'+id,scope:'ruin-side-treasures',bounds:box,topY,priority:5};
      DS?.registerSurface?.(record);surfaces.push(record.id);
    }
    rec.cleanup(()=>{for(const id of surfaces)DS?.remove?.(id);});
    // A stone column standing on the pit bed. Its sides stop falls and swings; its top is real footing.
    function column(id,u0,u1,v0,v1,topY){
      const box=space.box(u0,u1,v0,v1),w=box.maxX-box.minX,d=box.maxZ-box.minZ,x=box.minX+w/2,z=box.minZ+d/2;
      const height=topY-(floor-depth);
      const mesh=rec.mesh('ruin-side-'+id,new THREE.BoxGeometry(w,height,d),stoneMaterial,x,topY-height/2,z);
      rec.blocker(id,x,z,w,d,floor-depth,topY-.3);
      surface(id,box,topY);
      return {box,x,z,mesh};
    }
    const perchSize=perchFor(room.variant,space.length);
    const perch=column('rope-perch',perchSize.u0,perchSize.u1,perchSize.v0,perchSize.v1,floor+PERCH_TOP);
    const anchor={...space.at(ANCHOR_U),y:floor+ANCHOR_RISE};
    const geometry=root.RuinRopeGeometry;
    const beam=rec.mesh('ruin-abyss-ceiling-beam-side-'+room.id, // The shared layered-rope beam name, by chain id.
      new THREE.BoxGeometry(space.axis==='x'?.4:space.width,.22,space.axis==='x'?space.width:.4),
      stoneMaterial,anchor.x,floor+ANCHOR_RISE+.1,anchor.z);
    beam.userData.interactionAimIgnore=true; // Overhead timber; a high lob aims past it.
    const entry={...space.at(2.2),y:floor},exit={...space.at((perchSize.u0+perchSize.u1)/2),y:floor+PERCH_TOP};
    const spec={id:'side-'+room.id,single:true,roomId:'side-'+room.id,bounds:{...pit},entry,exit,floorY:floor,anchors:[anchor],
      yaw:Math.atan2(space.forward[1],space.forward[0]),length:geometry?.ROPE_LENGTH||2.43,maxLength:geometry?.MAX_LENGTH||2.55,parent:rec.group};
    let chain=null,session=null;
    const bus=()=>options.ropes||root.DevRandomRuinSimplePuzzles;
    function ensureRope(){
      const runtime=bus(),current=runtime?.externalRopeSession?.()??null;
      if(chain&&session===current)return chain;
      chain=null;
      if(runtime?.hasActiveRuinState?.()!==true)return null;
      chain=runtime.registerExternalRopeChain?.(spec)||null;
      session=current;
      // The resting rope hangs across the line from the perch to the doorway; aim must pass through it.
      for(const rope of chain?.ropes||[])for(const object of [rope.mesh,rope.marker,rope.mount])if(object)object.userData.interactionAimIgnore=true;
      return chain;
    }
    rec.cleanup(()=>{if(chain)bus()?.removeExternalRopeChain?.(chain);});
    let pitReady=false;
    function tickRope(){
      if(!pitReady)pitReady=deathPit?.attachPlasm?.()!==false;
      ensureRope();
    }
    return {rec,space,floor,depth,stoneMaterial,perch,anchor,surface,tickRope,ensureRope,spec};
  }

  // Puzzle composers that finish after the wings can clear the whole fire registry
  // (rebuilding over a previous ruin), so fire targets re-register when missing.
  function fireTarget(target){
    return ()=>{if(root.DungeonFire?.hasTarget?.(target.id)!==true)root.DungeonFire?.registerTarget?.(target);};
  }

  function createPumpRoom(options){
    const set=ropeRoom(options),{rec,space,floor}=set,{room}=options;
    const chestAt=space.at(8.6);
    const chest=rewardChest(rec,options,'side-pump:'+room.id,chestAt.x,floor+PERCH_TOP,chestAt.z,space.yaw,()=>true);
    if(chest){
      chest.group.visible=true;
      rec.blocker('chest',chestAt.x,chestAt.z,.8,.8,floor+PERCH_TOP,floor+PERCH_TOP+.42);
    }
    rec.roomId=room.id;
    rec.tick=()=>set.tickRope();
    rec.snapshot=()=>({kind:'pump',roomId:room.id,perch:set.perch.box,linked:!!set.ensureRope(),opened:!!chest?.opened});
    return rec;
  }

  function createTowerRoom(options){
    const {THREE,room}=options;
    const set=ropeRoom(options),{rec,space,floor,depth}=set;
    const flames=[];
    const fireVisuals=options.puzzleFireVisuals||root.PersistentGroundFire;
    const bowlMaterial=rec.material(stone(THREE,'#4d3831'));
    function flame(x,y,z){
      const holder=new THREE.Group();holder.name='ruin-tower-flame';holder.position.set(x,y,z);rec.group.add(holder);
      const visual=fireVisuals?.attachCampfireFlame?.(holder,{scale:.8,rateScale:.8,kanthicPuzzleBrazier:true});
      if(visual)flames.push(visual);
    }
    rec.cleanup(()=>{for(const visual of flames)visual.dispose?.();});
    // Lit bowl beside the doorway: touching the torch to it lights it.
    const source=space.at(1.7,2.6);
    rec.mesh('ruin-tower-source-bowl',new THREE.CylinderGeometry(.5,.35,.3,10),bowlMaterial,source.x,floor+.15,source.z);
    const contact=rec.mesh('ruin-tower-source-contact',new THREE.CylinderGeometry(.52,.44,.84,10),
      rec.material(new THREE.MeshBasicMaterial({visible:false})),source.x,floor+.42,source.z);
    contact.userData.fireHazard=true;
    flame(source.x,floor+.32,source.z);
    rec.blocker('source',source.x,source.z,.8,.8,floor,floor+.3);
    // Unlit bowl on a side-walled balcony over the doorway. A throw from below climbs too
    // steeply to clear the lip and still come down to the bowl. The room's first tile is
    // solid wall (u<1), so the balcony starts at its face.
    const ledge=space.box(1,2,-1,1),lip=space.box(1.9,2,-1,1),bowl=space.at(1.35);
    const cheeks=[space.box(1,2,-1.12,-1),space.box(1,2,1,1.12)];
    const slab=(name,box,y0,y1)=>rec.mesh(name,new THREE.BoxGeometry(box.maxX-box.minX,y1-y0,box.maxZ-box.minZ),set.stoneMaterial,
      (box.minX+box.maxX)/2,(y0+y1)/2,(box.minZ+box.maxZ)/2);
    slab('ruin-tower-balcony',ledge,floor+2.45,floor+2.6);
    slab('ruin-tower-balcony-lip',lip,floor+2.6,floor+2.74);
    cheeks.forEach((box,index)=>slab('ruin-tower-balcony-wall-'+index,box,floor+2.45,floor+ANCHOR_RISE+.25));
    rec.mesh('ruin-tower-balcony-pedestal',new THREE.CylinderGeometry(.09,.12,.1,8),bowlMaterial,bowl.x,floor+2.65,bowl.z);
    rec.mesh('ruin-tower-balcony-bowl',new THREE.CylinderGeometry(.24,.16,.18,10),bowlMaterial,bowl.x,floor+2.79,bowl.z);
    const targetId='tower-brazier:'+room.id,WorldCollision=root.WorldCollision;
    const area=options.mapId||'map_i_dev_random_ruin';
    if(WorldCollision?.registerCollider){
      for(const [part,box,minY,maxY] of [['slab',ledge,2.45,2.6],['lip',lip,2.6,2.74],['wall-0',cheeks[0],2.45,3.6],['wall-1',cheeks[1],2.45,3.6]])
        rec.cleanup(WorldCollision.registerCollider({area,id:'ruin-tower-balcony-'+part+':'+room.id,role:'solid',
          bounds:{...box,minY:floor+minY,maxY:floor+maxY}}));
    }
    const hit=rec.mesh('ruin-tower-brazier-hit',new THREE.BoxGeometry(space.axis==='x'?.5:1.2,.65,space.axis==='x'?1.2:.5),
      rec.material(new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false,colorWrite:false})),bowl.x,floor+3.075,bowl.z);
    // The pillar waiting under the pit, between the doorway bank and the throwing perch.
    const rise=space.box(3,5.6,.6,2.8),rx=(rise.minX+rise.maxX)/2,rz=(rise.minZ+rise.maxZ)/2;
    const column=rec.mesh('ruin-tower-rising-pillar',new THREE.BoxGeometry(rise.maxX-rise.minX,1,rise.maxZ-rise.minZ),set.stoneMaterial,rx,floor-depth,rz);
    column.visible=false;
    const state={lit:false,height:0};
    const chestAt=space.at(4.6,1.9);
    const chest=rewardChest(rec,options,'side-tower:'+room.id,chestAt.x,floor,chestAt.z,space.yaw,()=>state.height>=depth);
    function place(){
      column.visible=state.height>0;
      column.scale.y=Math.max(.01,state.height);column.position.y=floor-depth+state.height/2;
      if(chest){chest.group.position.y=floor-depth+state.height;chest.group.visible=state.height>0;}
    }
    function arrive(){
      set.surface('rising-pillar',rise,floor);
      if(chest)rec.blocker('chest',chestAt.x,chestAt.z,.8,.8,floor,floor+.42);
    }
    function light(quiet){
      if(state.lit)return false;
      state.lit=true;hit.visible=false;
      root.DungeonFire?.unregisterTarget?.(targetId);
      flame(bowl.x,floor+2.9,bowl.z);
      if(quiet){state.height=depth;place();arrive();}
      else{
        root.RuinInteractionAudio?.mechanism?.(column,{size:3});
        announce(options,'The high brazier catches — stone grinds up out of the pit.');
      }
      return true;
    }
    const keepTarget=fireTarget({id:targetId,object:hit,active:true,contactPadding:.12,plume:false,
      isActive:()=>!rec.disposed&&!state.lit,onBurn:()=>light(false)});
    if(chest?.opened)light(true);
    else{keepTarget();rec.cleanup(()=>root.DungeonFire?.unregisterTarget?.(targetId));}
    rec.roomId=room.id;rec.light=light;
    rec.tick=dt=>{
      if(rec.disposed)return;
      const step=Math.max(0,Math.min(.05,Number(dt)||0));
      set.tickRope();
      if(!state.lit)keepTarget();
      for(const visual of flames)visual.update?.(step,true);
      if(!state.lit||state.height>=depth)return;
      state.height=Math.min(depth,state.height+step*depth/2.5);place();
      if(state.height>=depth)arrive();
    };
    rec.snapshot=()=>({kind:'tower',roomId:room.id,perch:set.perch.box,linked:!!set.ensureRope(),lit:state.lit,risen:state.height>=depth,opened:!!chest?.opened});
    return rec;
  }

  function createSideRoom(options={}){
    const {THREE,room,parent}=options;
    if(!THREE?.Group||!room||!parent)return null;
    if(!room.pitBank)return createTurningStones(options);
    if(!options.pit)return null;
    return room.variant==='tower'?createTowerRoom(options):createPumpRoom(options);
  }

  function createHungChest(options={}){
    const {THREE,room,parent,ceilingY}=options;
    if(!THREE?.Group||!room||!parent||!Number.isFinite(ceilingY))return null;
    const floor=Number(room.y)||0;
    // Tucked into an entry-side corner, above and behind someone walking in. The
    // checkpoint brazier favours the low-coordinate corner, so prefer the other.
    const side=options.entrySide||'S',inset=1.1;
    const nearX=side==='W'?room.x+room.w-inset:room.x+inset,farX=side==='W'?room.x+inset:room.x+room.w-inset;
    const nearZ=side==='N'?room.z+room.d-inset:room.z+inset,farZ=side==='N'?room.z+inset:room.z+room.d-inset;
    const corners=side==='E'||side==='W'
      ?[[nearX,room.z+room.d-inset],[nearX,room.z+inset],[farX,room.z+room.d-inset],[farX,room.z+inset]]
      :[[room.x+room.w-inset,nearZ],[room.x+inset,nearZ],[room.x+room.w-inset,farZ],[room.x+inset,farZ]];
    const spot=corners.find(([x,z])=>root.DevRandomRuinTileOccupancy?.solidAt?.(x,z,.45,floor+.3)!==true);
    if(!spot)return null;
    const [x,z]=spot;
    const iced=String(options.theme||'').toLowerCase()==='tothal';
    if(!iced&&!root.DungeonRopeArt?.createNetFrustum)return null; // Never a chest floating with nothing holding it.
    const rec=owner(options,'ruin-hung-chest-'+room.id);
    const hungY=ceilingY-1.2;
    const chest=rec.makeChest('frozen:'+room.id,x,hungY,z,options.tier||2,Math.atan2(room.x+room.w/2-x,room.z+room.d/2-z));
    if(!chest){rec.dispose();return null;}
    const binding=new THREE.Group();binding.name=iced?'ruin-hung-chest-ice':'ruin-hung-chest-net';
    binding.position.set(x,ceilingY-(iced?.1:.05),z);
    binding.userData.devRuinFootprintIgnore=true;rec.group.add(binding);
    const hitMaterial=rec.material(new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false,colorWrite:false}));
    const hit=rec.mesh('ruin-hung-chest-fire-hit',new THREE.BoxGeometry(1.1,1.2,1.1),hitMaterial,x,ceilingY-.65,z);
    const state={freed:!!chest.opened,y:hungY,speed:0};
    const targetId='hung-chest:'+room.id;
    function place(){chest.group.position.y=state.y;}
    const keepTarget=fireTarget({id:targetId,object:hit,active:true,isActive:()=>!rec.disposed&&!state.freed,onBurn:()=>free()});
    // Keeps the checkpoint brazier (placed afterwards) out of the landing spot.
    rec.group.userData.ruinPlacementReservations=[{minX:x-.55,maxX:x+.55,minY:floor,maxY:floor+.9,minZ:z-.55,maxZ:z+.55}];
    function free(){
      if(rec.disposed||state.freed)return false;
      state.freed=true;binding.visible=false;hit.visible=false;
      root.DungeonFire?.unregisterTarget?.(targetId);
      root.RuinInteractionAudio?.mechanism?.(chest.group,{size:2});
      options.onStateChange?.();
      return true;
    }
    if(state.freed){state.y=floor;place();binding.visible=false;}
    else{
      if(iced){
        const recipe=root.DungeonDoorIceCoverage?.scaledRecipe?.(1,targetId,{
          clusterCount:7,baseSpread:.5,growthHeight:.34,spikeRadius:.09});
        if(!root.IceStalagmiteCoverage?.buildCeiling?.(THREE,binding,{width:1.1,depth:1.1,height:.4,recipe})){
          rec.mesh('ruin-hung-chest-ice-fallback',new THREE.ConeGeometry(.6,.65,7),
            rec.material(new THREE.MeshBasicMaterial({color:'#bceeff',transparent:true,opacity:.6,depthWrite:false})),0,-.33,0,binding).rotation.x=Math.PI;
        }
      }else{
        const wood=rec.material(stone(THREE,'#59432d'));
        rec.mesh('ruin-hung-chest-beam',new THREE.BoxGeometry(1.15,.07,.09),wood,0,0,0,binding);
        rec.mesh('ruin-hung-chest-crossbeam',new THREE.BoxGeometry(.09,.06,.95),wood,0,0,0,binding);
        binding.add(root.DungeonRopeArt.createNetFrustum(1,.8,1.2,1)); // The authored treasure net: straight walls all round the chest.
      }
      keepTarget();
      rec.cleanup(()=>root.DungeonFire?.unregisterTarget?.(targetId));
    }
    rec.blocker('chest',x,z,.8,.8,floor,floor+.42,()=>state.freed&&state.y===floor);
    chest.control.floorY=floor;
    chest.control.available=()=>!rec.disposed&&state.freed&&state.y===floor&&!chest.opened&&nearFloor(options,floor);
    rec.control(chest.control);
    rec.roomId=room.id;rec.free=free;
    rec.tick=dt=>{
      if(!state.freed)keepTarget();
      if(!state.freed||state.y===floor)return;
      const step=Math.max(0,Math.min(.05,Number(dt)||0));
      state.speed+=14*step;state.y=Math.max(floor,state.y-state.speed*step);place();
      if(state.y===floor)root.RuinInteractionAudio?.mechanism?.(chest.group,{size:2});
    };
    rec.snapshot=()=>({kind:'hungChest',binding:iced?'ice':'net',roomId:room.id,x,z,freed:state.freed,landed:state.y===floor,opened:!!chest.opened});
    return rec;
  }

  return Object.freeze({LINKS,RING_LINKS,applyMove,scramble,solvedStates,frame,perchFor,ANCHOR_U,ANCHOR_RISE,PERCH_TOP,createSideRoom,createTurningStones,createHungChest});
});
