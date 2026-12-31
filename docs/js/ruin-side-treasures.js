// RuinSideTreasures — the optional Dungeon Chests of the layered tier ruins.
// Two kinds, neither counting toward wing progression:
//   turningStones — a side room off a brazier chamber holding the linked rotating-block pillars
//                   (V50 LinkedCubePuzzlePrototypeV2 rules); solving raises the chest.
//   frozenChest   — a chest iced to the ceiling of a wing's first room (the room with the
//                   checkpoint brazier); any dungeon fire frees it.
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
  const applyMove=(states,control,direction=1)=>{
    const next=states.slice();
    for(const cube of LINKS[control])next[cube]=mod4(next[cube]+direction);
    return next;
  };
  const solvedStates=states=>states.every(state=>state===states[0]);
  // Scrambled by legal moves only, so every start is solvable and none starts solved.
  function scramble(seed){
    let value=hash(seed)||1,states=[0,0,0,0];
    const roll=n=>{value=(Math.imul(value,1664525)+1013904223)>>>0;return Math.floor(value/4294967296*n);};
    for(let step=11+roll(8);step>0;step--)states=applyMove(states,roll(4),roll(2)?1:-1);
    if(solvedStates(states))states=applyMove(states,0);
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

  function createTurningStones(options={}){
    const {THREE,room,parent}=options;
    if(!THREE?.Group||!room||!parent)return null;
    const rec=owner(options,'ruin-turning-stones-'+room.id);
    const floor=Number(room.y)||0,cx=room.x+room.w/2,cz=room.z+room.d/2;
    // The pillars stand across the far end, facing the doorway the player came through.
    const side=room.entrySide||'S';
    const forward={E:[1,0],W:[-1,0],S:[0,1],N:[0,-1]}[side],right=[forward[1],-forward[0]];
    const yaw=Math.atan2(-forward[0],-forward[1]);
    const at=(across,deep)=>({x:cx+right[0]*across+forward[0]*deep,z:cz+right[1]*across+forward[1]*deep});
    const stoneMaterial=rec.material(stone(THREE)),capMaterial=rec.material(stone(THREE,'#4d3831'));
    const icons=ICONS.map(file=>{
      const map=THREE.TextureLoader?new THREE.TextureLoader().load(ICON_BASE+file):null;
      if(map&&THREE.SRGBColorSpace)map.colorSpace=THREE.SRGBColorSpace;
      return rec.material(new THREE.MeshBasicMaterial({map,transparent:true,depthWrite:false}));
    });
    const state={states:scramble((options.seed??0)+':'+room.id),solved:false};
    const segments=[],reached=[];
    const chestAt=at(0,2.4);
    const chest=rec.makeChest('side-stones:'+room.id,chestAt.x,floor,chestAt.z,options.tier||2,yaw);
    const show=()=>segments.forEach((segment,index)=>{reached[index]=state.states[index]*Math.PI/2;segment.rotation.y=yaw+reached[index];});
    function solve(quiet){
      state.solved=true;
      if(!chest)return;
      chest.group.visible=true;chest.secretRevealed=true;
      if(!quiet){
        root.RuinInteractionAudio?.puzzleComplete?.();
        options.showToast?.('The stones agree — something rises between them.',true);
        options.onStateChange?.();
      }
    }
    function turn(index){
      if(rec.disposed||state.solved||!nearFloor(options,floor))return false;
      state.states=applyMove(state.states,index);show();
      root.RuinInteractionAudio?.mechanism?.(segments[index]);
      if(solvedStates(state.states))solve(false);
      return true;
    }
    for(let pillar=0;pillar<2;pillar++){
      const base=at((pillar?1:-1)*HALF_SEPARATION,1.2);
      rec.mesh('turning-stone-base-'+pillar,new THREE.BoxGeometry(CUBE,CUBE,CUBE),stoneMaterial,base.x,floor+CUBE/2,base.z).rotation.y=yaw;
      rec.blocker('pillar-'+pillar,base.x,base.z,CUBE+.1,CUBE+.1,floor,floor+PITCH*3);
      for(let level=1;level<3;level++){
        const index=pillar*2+(level===2?0:1);
        const segment=new THREE.Group();segment.name='turning-stone-'+LABELS[index];
        segment.position.set(base.x,floor+level*PITCH,base.z);rec.group.add(segment);
        rec.mesh('turning-stone-cube-'+index,new THREE.BoxGeometry(CUBE,CUBE,CUBE),stoneMaterial,0,CUBE/2,0,segment);
        rec.mesh('turning-stone-cap-'+index,new THREE.BoxGeometry(CUBE*1.12,CAP,CUBE*1.12),capMaterial,0,CUBE+CAP/2,0,segment);
        icons.forEach((material,face)=>{
          const turnAngle=face*Math.PI/2,half=CUBE/2+.004;
          const plane=rec.mesh('turning-stone-symbol',new THREE.PlaneGeometry(SYMBOL,SYMBOL),material,
            Math.sin(turnAngle)*half,CUBE/2,Math.cos(turnAngle)*half,segment);
          plane.rotation.y=turnAngle;
        });
        segments[index]=segment;
        rec.control({kind:'ruinTurningStone',object:segment,promptRoot:segment,floorY:floor,range:2.05,priority:26,touchIcon:'↻',
          label:()=>'Turn Stone '+LABELS[index],available:()=>!rec.disposed&&!state.solved,onPress:()=>turn(index)});
      }
    }
    show();
    if(chest){
      chest.group.visible=!!chest.opened;
      rec.blocker('chest',chestAt.x,chestAt.z,.8,.8,floor,floor+.42,()=>chest.group.visible);
      chest.control.floorY=floor;
      chest.control.available=()=>!rec.disposed&&state.solved&&!chest.opened&&nearFloor(options,floor);
      rec.control(chest.control);
      if(chest.opened){state.states=[0,0,0,0];show();solve(true);}
    }
    rec.roomId=room.id;rec.turn=turn;
    rec.tick=()=>{};
    rec.snapshot=()=>({kind:'turningStones',roomId:room.id,states:state.states.slice(),solved:state.solved,opened:!!chest?.opened});
    return rec;
  }

  function createFrozenChest(options={}){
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
    const rec=owner(options,'ruin-frozen-chest-'+room.id);
    const hungY=ceilingY-1.2;
    const chest=rec.makeChest('frozen:'+room.id,x,hungY,z,options.tier||2,Math.atan2(room.x+room.w/2-x,room.z+room.d/2-z));
    if(!chest){rec.dispose();return null;}
    const ice=new THREE.Group();ice.name='ruin-frozen-chest-ice';ice.position.set(x,ceilingY-.1,z);
    ice.userData.devRuinFootprintIgnore=true;rec.group.add(ice);
    const hitMaterial=rec.material(new THREE.MeshBasicMaterial({transparent:true,opacity:0,depthWrite:false,colorWrite:false}));
    const hit=rec.mesh('ruin-frozen-chest-fire-hit',new THREE.BoxGeometry(1.1,1.2,1.1),hitMaterial,x,ceilingY-.65,z);
    const state={freed:!!chest.opened,y:hungY,speed:0};
    const targetId='frozen-chest:'+room.id;
    function place(){chest.group.position.y=state.y;}
    // Keeps the checkpoint brazier (placed afterwards) out of the landing spot.
    rec.group.userData.ruinPlacementReservations=[{minX:x-.55,maxX:x+.55,minY:floor,maxY:floor+.9,minZ:z-.55,maxZ:z+.55}];
    function free(){
      if(rec.disposed||state.freed)return false;
      state.freed=true;ice.visible=false;hit.visible=false;
      root.DungeonFire?.unregisterTarget?.(targetId);
      root.RuinInteractionAudio?.mechanism?.(chest.group,{size:2});
      options.onStateChange?.();
      return true;
    }
    if(state.freed){state.y=floor;place();}
    else{
      const recipe=root.DungeonDoorIceCoverage?.scaledRecipe?.(1,targetId,{
        clusterCount:7,baseSpread:.5,growthHeight:.34,spikeRadius:.09});
      if(!root.IceStalagmiteCoverage?.buildCeiling?.(THREE,ice,{width:1.1,depth:1.1,height:.4,recipe})){
        rec.mesh('ruin-frozen-chest-ice-fallback',new THREE.ConeGeometry(.6,.65,7),
          rec.material(new THREE.MeshBasicMaterial({color:'#bceeff',transparent:true,opacity:.6,depthWrite:false})),0,-.33,0,ice).rotation.x=Math.PI;
      }
      root.DungeonFire?.registerTarget?.({id:targetId,object:hit,active:true,
        isActive:()=>!rec.disposed&&!state.freed,onBurn:()=>free()});
      rec.cleanup(()=>root.DungeonFire?.unregisterTarget?.(targetId));
    }
    rec.blocker('chest',x,z,.8,.8,floor,floor+.42,()=>state.freed&&state.y===floor);
    chest.control.floorY=floor;
    chest.control.available=()=>!rec.disposed&&state.freed&&state.y===floor&&!chest.opened&&nearFloor(options,floor);
    rec.control(chest.control);
    rec.roomId=room.id;rec.free=free;
    rec.tick=dt=>{
      if(!state.freed||state.y===floor)return;
      const step=Math.max(0,Math.min(.05,Number(dt)||0));
      state.speed+=14*step;state.y=Math.max(floor,state.y-state.speed*step);place();
      if(state.y===floor)root.RuinInteractionAudio?.mechanism?.(chest.group,{size:2});
    };
    rec.snapshot=()=>({kind:'frozenChest',roomId:room.id,x,z,freed:state.freed,landed:state.y===floor,opened:!!chest.opened});
    return rec;
  }

  return Object.freeze({LINKS,applyMove,scramble,solvedStates,createTurningStones,createFrozenChest});
});
