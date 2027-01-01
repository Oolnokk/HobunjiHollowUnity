// RuinLayerChallenges — self-contained gameplay mechanisms for stacked dungeon
// wings. All targets use SimplePuzzles' canonical ranged-projectile hook.
// A chamber only completes after a real player plate hold or real projectile hits.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RuinLayerChallenges=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  const MELODY_PLATE_RADIUS=0.46; // One-tile physical footprint, shared by the timed cave and ruin pressure-plate triggers.
  const TYPES=Object.freeze(['pressurePlate','glyphObelisk','ceilingRailTargets','melodyEcho','dungeonFire','ropeChain','statueDefense','findBlocks','timedMelody','fireSconces','cavePressurePlate']);
  const ropeGeometry=()=>root.RuinRopeGeometry||(typeof require==='function'?require('./ruin-rope-geometry.js'):null); // Resolve at compose time: RopeCore loads later in the browser.
  const boneTextures=new Map(); // Shared Scratchbone numeral textures for every generated melody decal.
  function scratchboneMaterial(THREE,texture,options,name){
    if(root.RuinMelodyGlyphDecal?.makeInkMaterial)
      return root.RuinMelodyGlyphDecal.makeInkMaterial(texture,options,name);
    const material=new THREE.MeshBasicMaterial({map:texture,...options});
    material.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
        #ifdef USE_MAP
          diffuseColor.a *= texture2D(map, vUv).a;
        #endif
      `); // Match the Witch-bomb engraving shader even if the standalone cave test omits the shared decal library.
    };
    root.HobunjiNodePorts?.mapAlphaOnly(material); // WebGPURenderer twin.
    return material;
  }
  function melodyFor(id){
    let seed=2166136261; // Deterministic FNV hash; the same generated chamber always has the same note sequence.
    for(const ch of String(id))seed=Math.imul(seed^ch.charCodeAt(0),16777619)>>>0;
    const size=4+(seed&1),notes=[];
    for(let i=0;i<size;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;notes.push(seed%8);}
    return notes;
  }
  const TARGET_COLORS=Object.freeze({idle:0xff9e42,hit:0x55e886,stone:0x777267});
  function ropePitForRoom(room,side){
    if(!room||!['N','E','S','W'].includes(side))return null;
    if(room.pitBank){ // Treasure side rooms: everything past the doorway bank is open pit.
      const f=room.entrySide,bank=room.pitBank;
      const bounds={minX:room.x+(f==='E'?bank:0),maxX:room.x+room.w-(f==='W'?bank:0),
        minZ:room.z+(f==='S'?bank:0),maxZ:room.z+room.d-(f==='N'?bank:0)};
      return {...bounds,axis:f==='E'||f==='W'?'x':'z',side:f,
        contains:(x,z)=>x>=bounds.minX&&x<bounds.maxX&&z>=bounds.minZ&&z<bounds.maxZ};
    }
    const alongX=side==='E'||side==='W';
    const length=alongX?room.w:room.d;
    const math=ropeGeometry();
    if(!math||length<math.ROOM_LENGTH||(alongX?room.d:room.w)<math.CROSS_WIDTH)return null; // Full derived swing and lateral clearances are required.
    const bank=math.BANK; // Physical ground left before/after the void, measured from the chamber's full exterior walls.
    const bounds={
      minX:room.x+(alongX?bank:0),maxX:room.x+room.w-(alongX?bank:0),
      minZ:room.z+(alongX?0:bank),maxZ:room.z+room.d-(alongX?0:bank),
    };
    return {
      ...bounds,axis:alongX?'x':'z',side,
      contains:(x,z)=>x>=bounds.minX&&x<bounds.maxX&&z>=bounds.minZ&&z<bounds.maxZ,
    };
  }

  function fireSconceOffsets(value) {
    const count = Math.max(2, Math.min(4, Math.floor(Number(value) || 2))); // Preserve the original two fixtures when no difficulty is supplied.
    return [[-2.55,-.15],[2.55,-.15],[-3,-1.7],[3,-1.7]].slice(0,count); // Ground cups occupy the reserved side-aisle tile centers; their entire .32-radius base fits on one floor tile.
  }

  const spatial=()=>root.RuinPuzzleSlots||(typeof require==='function'?require('./ruin-puzzle-slots.js'):null);
  function ignitionSite(room,seed,id,seal,clear=()=>true){
    const slots=spatial().create(room,{seed,id});
    return slots.pick({id:'ignition-source',hx:.52,filter:p=>Math.hypot(p.x-seal.x,p.z-seal.z)>=Math.min(8,Math.min(room.w,room.d)*.58)&&clear(p.x,p.z),
      score:p=>Math.hypot(p.x-seal.x,p.z-seal.z),preferFraction:.6});
  }
  // Plan independently movable hardware before allocating Three objects. The compound
  // puzzle already reserves the entire nested fixture envelope and its access paths.
  function planRoomSlots(room,kind,options={}){
    const api=spatial(),id=options.id??room.id,seed=options.ruinSeed??0;
    if(!api)throw new Error('Shared ruin puzzle slot planner is unavailable');
    const cx=room.x+room.w/2,cz=room.z+room.d/2;
    const cave=options.authoredCliffDoor===true,gateZ=room.z+room.d-2.8;
    const entry=options.slotStart||(cave?{x:cx,z:room.z+.8}:null);
    const walkable=p=>(!cave||p.z<gateZ-.3)&&(!options.slotWalkable||options.slotWalkable(p.x,p.z));
    const rng=api.randomFor(seed,id+':'+kind);
    // Cavern hardware sits on whole carved tiles; ordinary chambers can use half-tile sites.
    const make=()=>api.create(room,{seed,id,rng,walkable:cave||options.slotWalkable?walkable:undefined,start:entry,step:cave?1:.5,
      fits:options.slotFits,protectDoors:!cave});
    const need=(p,label)=>{if(!p)throw new Error('No reachable '+label+' slot in '+id);return p;};
    for(let attempt=0;attempt<12;attempt++){
      const alloc=make(),plan={version:1,kind,mode:'allocated',attempt:attempt+1};
      try{
        if(kind==='cavePressurePlate'||kind==='timedMelody'&&cave){
          // The authored two score posts/door stay paired and in the plate's viewing cone.
          plan.plate=need(alloc.pick({id:'plate',hx:.46,
            filter:p=>Math.abs(p.x-cx)<1.1&&p.z<gateZ-1.6&&p.z>room.z+1.25}),'cave plate');
        }else if(kind==='pressurePlate'||kind==='timedMelody'||kind==='melodyEcho'){
          plan.plate=need(alloc.pick({id:'plate',hx:kind==='pressurePlate'?1.1:.55,
            // Leave enough surrounding stone for the standing player and the inscription.
            margin:kind==='pressurePlate'?.45:1.0,allowDoor:kind==='pressurePlate'}),'pressure plate');
        }else if(kind==='dungeonFire'){
          plan.seal=need(alloc.pick({id:'ice-seal',hx:1.15,hz:.42,approach:'side',allowDoor:Math.min(room.w,room.d)<8,score:p=>Math.hypot(p.x-cx,p.z-cz),preferFraction:.5}),'ice seal');
          const minDistance=Math.min(8,Math.min(room.w,room.d)*.58);
          // Stairs are a role slot, not mandatory architecture. The four .30 rises
          // and top landing are reserved together, and only on a known flat wing.
          if(options.layeredWing&&Math.min(room.w,room.d)>=12&&rng()<.35){
            for(const [dx,dz] of api.shuffle(api.DIRECTIONS,rng)){
              const bowl=p=>({x:p.x+dx*2,z:p.z+dz*2});
              const r=alloc.pick({id:'raised-ignition',hx:dx?2.52:.52,hz:dz?2.52:.52,
                filter:p=>api.distance(bowl(p),plan.seal)>=minDistance&&alloc.isReached({x:p.x-dx*3,z:p.z-dz*3}),
                score:p=>api.distance(bowl(p),plan.seal),preferFraction:.5});
              if(r){plan.fire={...bowl(r),rise:1.2,steps:[-2,-1,0,1].map(t=>({x:r.x+dx*t,z:r.z+dz*t}))};break;}
            }
          }
          plan.fire??=need(alloc.pick({id:'ignition-source',hx:.52,allowDoor:Math.min(room.w,room.d)<8,filter:p=>api.distance(p,plan.seal)>=minDistance,
            score:p=>api.distance(p,plan.seal),preferFraction:.5}),'brazier');
        }else if(kind==='glyphObelisk'){
          const cols=Math.max(2,Math.floor((room.w-6.4)/2.8)+1),rows=Math.max(2,Math.floor((room.d-6.4)/2.8)+1);
          const count=cols*rows,hidden=Math.min(3,Math.max(1,count-1));
          plan.pillars=[];
          for(let i=0;i<count;i++){
            const dirs=[[0,1],[1,0],[0,-1],[-1,0]];
            const at=need(alloc.pick({id:'pillar-'+i,hx:.4,solid:true,gap:1.25,margin:.8,approachDistance:1.2,
              directions:api.shuffle(dirs,rng)}),'glyph pillar');
            const side=dirs.findIndex(([dx,dz])=>dx===at.approach.faceX&&dz===at.approach.faceZ);
            plan.pillars.push({...at,side,hidden:i<hidden});
          }
        }else if(kind==='ceilingRailTargets'){
          const axes=api.shuffle([true,false],rng);
          for(const alongX of axes){
            const span=alongX?room.w:room.d,distance=Math.min(Math.max(2,span*.34),(span-2.3)/2);
            if(distance<1.2)continue;
            const rail=alloc.pick({id:'rail-sweep',hx:alongX?distance+.5:.6,hz:alongX?.6:distance+.5,margin:.35,allowDoor:true});
            if(rail){plan.rail={...rail,alongX,distance};break;}
          }
          need(plan.rail,'ceiling rail');
        }else if(kind==='fireSconces'){
          const count=Math.max(2,Math.min(4,Math.floor(Number(options.sconceCount)||2)));
          plan.sconces=[];
          // Some temples keep their mounted pair; others scatter every required cup.
          const mounted=cave&&rng()<.45;
          if(mounted)for(const dx of [-2.55,2.55]){
            const p={x:cx+dx,z:gateZ-.15};
            // The wall-mounted pair is part of the gate surround. Reserve its approach
            // on the accessible bank, not the obstructed wall itself.
            const a=need(alloc.reserve({x:p.x,z:p.z-.85},{id:'mounted-sconce-approach-'+dx,hx:.45}), 'mounted sconce approach');
            plan.sconces.push({...p,mounted:true,approach:a.approach});
          }
          while(plan.sconces.length<count){
            const p=need(alloc.pick({id:'sconce-'+plan.sconces.length,hx:.34,margin:.6,gap:.65,
              filter:p=>Math.abs(p.x-cx)>=1.5&&(!cave||p.z<gateZ-1.25)}),'ground sconce');
            plan.sconces.push({...p,mounted:false});
          }
        }else return null; // Coupled traversal and encounters are planned by their authoritative solvers.
        if(!alloc.validate())continue;
        plan.reservations=alloc.snapshot();return plan;
      }catch(error){if(attempt===11)throw error;}
    }
    throw new Error('No valid '+kind+' slot layout for '+id);
  }
  function compose(options={}){
    const {THREE,parent,room,id,kind,y,isActive,onSolved,getPlayerPosition,getPlayerY}=options;
    if(kind==='findBlocks'){
      // A V50 push-block controller is available only after the generated ruin enters
      // the gameplay map. Delay installation instead of failing shaft construction.
      const bus=options.projectileBus||root.DevRandomRuinSimplePuzzles;
      const game=options.DevRandomRuin||root.DevRandomRuin;
      const DS=options.DynamicSurfaces||root.DynamicSurfaces;
      const scope='ruin-layer-find-blocks-'+id; // Each stage owns its own raised supports and can be disposed independently.
      const targets=[],disposers=[]; // Native projectile callbacks and their remover functions for this chamber only.
      let puzzle=null,failed=false;
      const rec={id,kind,solved:false,ready:false,linked:false,disposed:false,error:null};
      const seed=Number(options.ruinSeed??root.DevRandomRuin?.getSeed?.()??0)>>>0; // Actual dungeon seed; the planner independently hashes the stable room ID.
      const preplan=root.DevRuinFindBlocks?.planLayout?.(room,seed); // Validate the complete compound room before registering any late runtime geometry.
      if(root.DevRuinFindBlocks?.planLayout&&!preplan)throw new Error('No solvable compound room layout for '+id);
      let restored=false; // Completed saves still need their physical room mounted when revisited.
      function setup(){
        if(rec.disposed||puzzle||failed||(!isActive()&&!restored)
          ||bus?.hasActiveRuinState?.()!==true||!(game?.hasOccupancy?game.hasOccupancy():game?.getOccupancySnapshot?.()))return; // Presence check only: building the full snapshot sorts every floor cell and ran every frame.
        const player=getPlayerPosition?.(); // Deferred construction avoids eagerly mounting several heavy compound rooms on a story the player has just reached.
        if(!player||player.x<room.x-5||player.x>room.x+room.w+5
          ||player.z<room.z-5||player.z>room.z+room.d+5)return;
        try{
          const kit={
            state:{controls:[]},group:()=>parent,
            deps:{showToast:(message,ok)=>options.showToast?.(message,ok)},
            playerWorld:getPlayerPosition,playerY:getPlayerY,
            addControl:control=>options.addControl?.(control),
            removeControl:control=>options.removeControl?.(control),
            registerSurface:surface=>DS.registerSurface({...surface,scope}),
            registerBlocker:blocker=>DS.registerBlocker({...blocker,scope}), // Every pillar, blocker and closed gate collides only at its authored wing elevation.
            registerProjectileTarget:target=>{targets.push(target);return target;},
            disposeObject:object=>{
              object.parent?.remove(object);
              const geometries=new Set(),materials=new Set();
              object.traverse?.(node=>{
                if(node.geometry&&!node.geometry.userData?.devRuinSharedPrimitive)geometries.add(node.geometry);
                for(const mat of Array.isArray(node.material)?node.material:[node.material])if(mat)materials.add(mat);
              });
              geometries.forEach(geo=>geo.dispose?.());
              materials.forEach(mat=>mat.dispose?.());
            }
          }; // The same native cube/fire/music/bomb implementation receives a layered-wing lifecycle adapter.
          puzzle=root.DevRuinFindBlocks?.create?.({
            THREE,kit,context:{seed,ceilingY:y+4.5},room,y,layout:preplan,
            showGate:false,isActive,
            onSolved:()=>{if(!rec.disposed&&!rec.solved){rec.solved=true;onSolved(rec);}}
          });
          if(!puzzle)throw new Error('Find the Blocks module is unavailable.');
          rec.variant=puzzle.variant;rec.netVariant=puzzle.netVariant;rec.ready=true;rec.linked=targets.length===0;
          if(restored)puzzle.restoreSolved?.();
          options.onLink?.(rec);
        }catch(error){
          DS?.clearScope?.(scope); // Roll back raised platforms and blockers if any native submodule failed during construction.
          targets.length=0; // No external ranged callbacks are installed before the chamber finishes building.
          failed=true;rec.error=String(error?.message||error);
          options.onError?.(rec); // Show the failure in the mobile dungeon diagnostics instead of silently generating a fake plate.
        }
      }
      rec.tick=dt=>{
        if(rec.disposed||!isActive())return;
        setup();
        if(!puzzle)return;
        if(targets.length&&!rec.solved&&!rec.linked){
          const next=[];
          for(const target of targets){
            const release=bus?.registerExternalProjectileTarget?.(target);
            if(typeof release!=='function')break;
            next.push(release);
          }
          if(next.length===targets.length){disposers.push(...next);rec.linked=true;options.onLink?.(rec);}
          else for(const remove of next)remove();
        }
        puzzle.tick?.(dt);
      };
      rec.animate=dt=>{if(rec.disposed)return;setup();puzzle?.animate?.(dt);};
      rec.restorePuzzle=()=>{restored=true;rec.solved=true;puzzle?.restoreSolved?.();};
      rec.snapshot=()=>puzzle?.snapshot?.()||{id,kind,ready:false,error:rec.error,layout:preplan?{version:preplan.version,slots:preplan.blocks,fire:preplan.fire,bomb:preplan.bomb}:null};
      rec.dispose=()=>{
        if(rec.disposed)return;rec.disposed=true;
        for(const release of disposers)release();
        puzzle?.dispose?.();
        DS?.clearScope?.(scope);
      };
      return rec;
    }
    if(kind==='statueDefense'){
      const defense=options.RuinLayerDefense||root.RuinLayerDefense; // Delegates authored statue and combat rules instead of duplicating their puzzle state.
      if(!defense?.create)throw new Error('Native RuinLayerDefense module is not installed.');
      return defense.create(options);
    }
    if(!THREE?.Mesh||!THREE?.MeshBasicMaterial||!parent?.add||!room||!TYPES.includes(kind)
      ||typeof isActive!=='function'||typeof onSolved!=='function')
      throw new Error('Invalid layered ruin challenge '+id+' ('+kind+').');
    const cx=room.x+room.w/2,cz=room.z+room.d/2;
    // A seed opts the generated dungeon/cave into shared placement; explicitly authored/nested
    // fixtures retain their already-validated local coordinates and geometry.
    const layout=!options.compoundSlot&&options.ruinSeed!=null?planRoomSlots(room,kind,options):null;
    const cavePlateX=layout?.plate?.x??cx,cavePlateZ=layout?.plate?.z??cz-1.6; // Shared by the indoor melody and fallback plate.
    const cavePlateFloorY=options.sampleCaveFloorY?.(cavePlateX,cavePlateZ)??y; // Prepared once at scene build from the tile under the slab.
    const caveGateZ=room.z+room.d-2.8; // Leave a genuinely reachable treasure alcove behind the slab; the whole door remains inside the carved nine-tile room.
    const caveWallHeight=Math.max(9,Number(options.caveRoofHeight)||0); // Shared roof-height boundary for the permanent stone and its collision, not recomputed on every movement probe.
    const owned=[],materials=[],targets=[],authoredVisuals=[]; // Each challenge owns its geometry, authored fixture instances and their per-room materials.
    const rec={id,kind,slotLayout:layout,solved:false,elapsed:0,targetCount:0,hits:0,targets,plate:null,linked:false,disposed:false};
    const group=new THREE.Group(); // Visible mechanism geometry follows the wing floor's presentation culling.
    group.name='ruin-layer-challenge-'+id;parent.add(group);
    if(layout?.reservations)group.userData.ruinPlacementReservations=layout.reservations.flatMap(r=>{
      const box={minX:r.x-r.hx-.15,maxX:r.x+r.hx+.15,minZ:r.z-r.hz-.15,maxZ:r.z+r.hz+.15,minY:y,maxY:y+3.1};
      const a=r.approach;return a?[box,{minX:a.x-.45,maxX:a.x+.45,minZ:a.z-.45,maxZ:a.z+.45,minY:y,maxY:y+1.5}]:[box];
    }); // Optional furniture must not invade either reserved fixture space or shooting/standing approaches.
    const basic=color=>{const mat=new THREE.MeshBasicMaterial({color});materials.push(mat);return mat;};
    const authoredStone=root.ProceduralFurniture?.makePartMaterial?.({
      materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#777267'
    });
    if(authoredStone)materials.push(authoredStone); // Owned stone material uses the same texture treatment as the shaft and V50 walls.
    const stone=authoredStone||basic(TARGET_COLORS.stone),idle=basic(TARGET_COLORS.idle),hit=basic(TARGET_COLORS.hit);
    const plateMat=stone; // Interacting with the plate changes its rune, never the carved stone PNG.
    const bus=options.projectileBus||root.DevRandomRuinSimplePuzzles;
    const side=options.side||'E'; // Used by rope chambers to orient the traversal away from the shaft.
    const music=options.music||root.MusicMinigame; // Existing eight-note flute performance/puzzle bridge is authoritative.
    const fire=options.dungeonFire||root.DungeonFire; // Reuse real ranged-weapon ignition + projectile contact/heat checks.
    const events=options.events||root; // Reuses the standard hobunji-ruin-melody-result event, not a new music input bridge.
    let linkDisposers=[]; // Disposers are returned by the existing modular target hit registry.
    let timedNoteListener=null; // Every ruin/cave melody consumes only the player's real, plate-gated note events.
    let fireTargetId=null; // Registered only when the correct ruin's projectile runtime is live; removed on teardown.
    const caveFireTargetIds=[]; // The cave's two DungeonFire contact targets are released alongside its scene.
    let lightCaveSconce=null; // Shared ignition callback for ground-fire patches, swung torches and thrown torch projectiles.
    let deathPit=null; // Shared shaft basin and its permanent tradition hazard are owned by this room.
    let ropeChain=null; // Native V50 rope controller owns all rope physics and checkpoint updates after registration.
    let ropeSession=null; // Native runtime identity for invalidating a cached chain after controller teardown.
    let icePlacement=null; // The existing door-ice generator owns the visible stalagmites over the fire target.
    let flameVisuals=[]; // Authored particle emitters are ticked and disposed with their puzzle, never left running after a reroll.
    const body=(name,geometry,mat,x,py,z)=>{
      const mesh=new THREE.Mesh(geometry,mat);
      mesh.name=name;mesh.position.set(x,py,z);
      mesh.userData ||= {};
      mesh.userData.devRuinFootprintIgnore=true; // Mechanism geometry must not block floor navigation; only the physical stone gate does.
      group.add(mesh);owned.push(mesh);return mesh;
    };
    const authored=(key,x,py,z)=>{ // Existing Furniture Author pieces are placed as visuals; the challenge retains its own hit/collision authority.
      const furniture=root.DevRandomRuinFurniturePieces;
      const visual=furniture?.build?.(key);
      if(!visual)return null;
      visual.position.set(x,py,z);
      group.add(visual);authoredVisuals.push(visual);
      return visual;
    };
    const complete=()=>{
      if(rec.solved||rec.disposed||!isActive())return false;
      rec.solved=true;
      rec.plateSignal?.setActive(true); // One completion path illuminates the native pressure plate and melody plate alike.
      onSolved(rec);
      return true;
    };
    rec.acceptSolution=()=>{ // Solved by another co-op player in the same place (js/coop-indoors.js).
      if(rec.solved||rec.disposed)return false;
      for(const sconce of rec.sconces||[]){sconce.lit=true;if(sconce.flame)sconce.flame.visible=true;}
      return complete();
    };
    function installTimedSession(composer,song){
      rec.scoreComposer=composer; // Both cave and ruin melodies share the same tempo, judge, glow and debug state.
      rec.song=song;
      rec.notes=song.notes.map(note=>note.index); // Kept for mobile diagnostics and older authored module consumers.
      rec.session=composer.createSession(song,{
        lookaheadMs:root.AudioSystem?.metronomeLookaheadMs||0, // Uses the performance transport's 90 ms lookahead when the game's Web Audio adapter is installed.
      clockMs:typeof options.clockMs==='function'?options.clockMs:(root.AudioSystem?.metronomeLookaheadMs?()=>root.performance?.now?.()??Date.now():null), // Deterministic trial harnesses inject their own monotonic clock; gameplay shares the audio clock.
      onStop:()=>{root.RuinInteractionAudio?.metronomeStop?.();root.MusicMinigame?.clearPuzzleBeatClock?.();}, // Keep flute note-off and stonebeat in one lifecycle.
      onBeat:beat=>{if(beat.absoluteBeat===0)root.MusicMinigame?.setPuzzleBeatClock?.(song.bpm,beat.whenMs);root.RuinInteractionAudio?.metronomeTick?.(beat);},
       onNote:note=>root.RuinInteractionAudio?.melodyPercussionTick?.(note), // The same note transport drives the high stonebeat percussion; no note pitches are demonstrated.
        onSolved:()=>complete(), // The instrument remains equipped; only the owning mechanism unlocks.
        onChanged:snapshot=>{
          if(snapshot.mistakes>(rec.melodyState?.mistakes||0)){
            rec.flashRemaining=.4;
            rec.flashGlyphIndex=snapshot.activeIndex>=0?snapshot.activeIndex:
              Math.min(song.notes.length-1,rec.melodyState?.progress||0);
          }
          rec.melodyState=snapshot;
          rec.heardNotes=rec.notes.slice(0,snapshot.progress); // The debug view shows only notes accepted this beat cycle.
          if(rec.flashRemaining>0)for(let i=0;i<(rec.glyphs||[]).length;i++)
            if(i===rec.flashGlyphIndex)composer.advanceGlyphGlow?.(rec.glyphs[i],{rejected:true,dt:0});
        }
      });
      timedNoteListener=event=>{
        const area=options.area||options.mapId; // A different map, inactive floor or unoccupied plate cannot feed this score.
        if(rec.disposed||rec.solved||!isActive()||(area&&event?.detail?.area!==area))return;
        rec.session.note(event?.detail?.noteIndex,event?.detail?.pressedAtMs);
      };
      events?.addEventListener?.('hobunji-kurraya-puzzle-note',timedNoteListener);
    }
    // V50 square pillar (docs/tools/debris-ifier createPillarNicheShortObeliskActivator envelope): 0.78 x 1.75 with base, collar,
    // shaft, collar and capital. With `opening` the shaft is a hollow housing open on that side, so a glyph target sits in a niche.
    const squarePillar=(name,x,py0,z,opening=null,stoneBoxes=null)=>{
      const part=(w,h,d,ox,oy,oz,label)=>{
        const px=x+ox,py=py0+oy,pz=z+oz; // Shared centers for the visible stone and height-aware cover.
        stoneBoxes?.push({minX:px-w/2,maxX:px+w/2,minY:py-h/2,maxY:py+h/2,minZ:pz-d/2,maxZ:pz+d/2});
        return body(name+'-'+label,new THREE.BoxGeometry(w,h,d),stone,px,py,pz);
      };
      const first=part(.78,.11,.78,0,.055,0,'base');
      part(.64,.07,.64,0,.145,0,'collar');
      part(.58,.10,.58,0,1.56,0,'collar-top');
      part(.76,.14,.76,0,1.68,0,'capital');
      const SH=1.36,SY=.18+SH/2,W=.48,T=.055;
      if(!opening){part(W-.02,SH,W-.02,0,SY,0,'shaft');return first;}
      const dirs={north:[0,-1],south:[0,1],east:[1,0],west:[-1,0]};
      for(const [side,[dx,dz]] of Object.entries(dirs)){
        if(side===opening)continue; // The open face is the niche.
        part(dx?T:W,SH,dz?T:W,dx*(W/2-T/2),SY,dz*(W/2-T/2),'wall-'+side);
      }
      return first;
    };
    const SIDE_NAMES=['south','east','north','west']; // Matches the side index used by target(): 0:+z, 1:+x, 2:-z, 3:-x.
    const target=(name,x,py,z,ceiling=false,side=0)=>{
      const SIDE=[[0,1],[1,0],[0,-1],[-1,0]][side&3],yaw=[0,Math.PI/2,Math.PI,-Math.PI/2][side&3]; // Which pillar face holds the glyph: hidden pillars hide it around the back.
      const kit={ // Reuse the standalone V50 ceiling-sconce geometry and glyph art, not a second hand-built ceiling target.
        sharedBoxGeometry:(w,h,d)=>new THREE.BoxGeometry(w,h,d),
        makeBasic:basic,
        naturalizeStone:mesh=>{mesh.material=stone;return mesh;}
      };
      const hanging=ceiling?root.DevRandomRuinCeilingTargetVisuals?.create?.(kit,{
        parent:group,name,x,y:py+.6,z
      }):null;
      let base,rune,plaque=null,hitMesh,visualRoot=null;
      const stoneBoxes=[]; // The glyph hall sweeps shots against the solid housing pieces around the opening.
      if(hanging){
        visualRoot=hanging.object;base=visualRoot;rune=hanging.hitMesh;hitMesh=hanging.hitMesh;
        authoredVisuals.push(visualRoot); // Hanging fixture owns multiple meshes and a shared rune texture.
      }else{
        base=squarePillar(name,x,y,z,SIDE_NAMES[side&3],stoneBoxes); // Hollow square pillar, open on one face; the glyph sits inside the niche.
        rune=body(name+'-rune-hit',new THREE.BoxGeometry(.34,.4,.12),stone,x-SIDE[0]*.06,py,z-SIDE[1]*.06);
        rune.rotation.y=yaw;
        hitMesh=rune;
        plaque=authored('ruinGlyphTarget',x+SIDE[0]*.0,py,z+SIDE[1]*.0);
        if(plaque){plaque.rotation.y=yaw;plaque.position.set(x-SIDE[0]*.03+SIDE[0]*.0,py,z-SIDE[1]*.03);plaque.scale.multiplyScalar(.62);} // Sized to the niche.
        if(plaque){
          // The real rune decal is visible while the transparent box remains the canonical projectile target.
          const invisible=basic(0xffffff);
          invisible.transparent=true;invisible.opacity=0;invisible.depthWrite=false;
          rune.material=invisible;
        }
      }
      const signal=!plaque&&!hanging?root.FurniturePatternSurfaces?.attachStoneSignal?.(rune,{
        face:'front',width:.42,height:.39,idleColor:'#fbaa48',activeColor:'#65ffaf',
      }):null; // Keep the target plaque stone constant and light only its PNG rune.
      const state={
        id:name,object:visualRoot||rune,hitMesh,active:false,
        hittable:()=>!rec.disposed&&!rec.solved&&!state.active&&isActive()&&(visualRoot||rune).visible
          &&Number.isFinite(Number(getPlayerY?.()))&&Math.abs(Number(getPlayerY())-y)<.9,
        markActive:()=>{ // Same visuals for a real hit and a silent save restoration.
          if(state.active)return;
          state.active=true;rec.hits++;
          if(hanging)hanging.setActive(true);
          else if(!plaque)signal?.setActive(true);
        },
        onHit:()=>{
          if(state.active||rec.disposed||rec.solved||!isActive()
            ||!Number.isFinite(Number(getPlayerY?.()))||Math.abs(Number(getPlayerY())-y)>=.9)return;
          state.markActive();
          options.onHit?.(rec,state);
          if(rec.hits===rec.targetCount)complete();
        },
        base,rune,visualRoot,plaque,stoneBoxes,baseY:base.position.y,runeY:rune.position.y,origin:{x,z,y:visualRoot?py+.6:py},
      };
      if(plaque)root.DevRandomRuinFurniturePieces?.track?.(plaque,()=>state.active?1:0);
      targets.push(state);return state;
    };
    if(kind==='pressurePlate'){
      const surface=body('stone-pressure-plate-'+id,
        new THREE.BoxGeometry(2.2,.18,2.2),plateMat,layout?.plate?.x??cx,y+.05,layout?.plate?.z??cz);
      rec.plate=surface;
      rec.plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(surface,{width:.68,height:.68,idleColor:'#e8a957',activeColor:'#65ffaf'});
      rec.requiredSeconds=.8;
    }else if(kind==='ropeChain'){
      // A real open abyss occupies the entire width of this chamber. The
      // physical floor and DynamicSurfaces supports are omitted by
      // RuinLayerPlayable, while the V50 rope runtime handles player grabs,
      // release flights, mid-air rope catches and fatal checkpoint respawns.
      const pit=ropePitForRoom(room,side);
      if(!pit)throw new Error('Rope chamber cannot hold two safe banks: '+id);
      const centerX=(pit.minX+pit.maxX)/2,centerZ=(pit.minZ+pit.maxZ)/2;
      const pitLength=pit.axis==='x'?pit.maxX-pit.minX:pit.maxZ-pit.minZ;
      const positive=side==='E'||side==='S',from=positive?-1:1,to=-from;
      const alongX=pit.axis==='x';
      const start=alongX?(positive?pit.minX:pit.maxX):(positive?pit.minZ:pit.maxZ);
      const finish=alongX?(positive?pit.maxX:pit.minX):(positive?pit.maxZ:pit.minZ);
      const entry={x:alongX?start+from*.8:centerX,z:alongX?centerZ:start+from*.8,y};
      const exit={x:alongX?finish+to*.8:centerX,z:alongX?centerZ:finish+to*.8,y};
      const math=ropeGeometry(); // Shared geometry uses the baseline flight, never active potion multipliers.
      const anchors=math.anchors(pit,side,id,root.DevRandomRuin?.getSeed?.()??0)
        .map(site=>({...site,y:y+math.ANCHOR_RISE}));
      const count=anchors.length;
      for(const anchor of anchors){
        const mount=authored('ruinRopeMount',anchor.x,anchor.y-2.965,anchor.z); // The existing Rope Furniture mount's top anchor sits exactly on the actual physics rope pivot.
        if(mount)mount.userData.ruinLabRopeFixture=true;
      }
      const beam=body('ruin-abyss-ceiling-beam-'+id,
        new THREE.BoxGeometry(alongX?pitLength+1:0.5,.3,alongX?.5:pitLength+1),
        stone,centerX,y+3.4,centerZ);
      beam.userData.devRuinCeilingBeam=true;
      // The longitudinal spine alone is too narrow for offset rope mounts.
      // Each shifted anchor gets a short transverse stone rib linking it back to the spine.
      for(let i=0;i<anchors.length;i++){
        const anchor=anchors[i],sideways=alongX?anchor.z-centerZ:anchor.x-centerX;
        if(Math.abs(sideways)<=.2)continue;
        const rib=body('ruin-abyss-rope-rib-'+id+'-'+i,
          new THREE.BoxGeometry(alongX?.45:Math.abs(sideways)+.6,.3,alongX?Math.abs(sideways)+.6:.45),
          stone,alongX?anchor.x:centerX+sideways/2,y+3.4,alongX?centerZ+sideways/2:anchor.z);
        rib.userData.devRuinCeilingBeam=true; // Presentation-only support above the traversable swing envelope.
      }
      if(options.layeredWing){
        const shaft=root.RuinJumpShaft||(typeof require==='function'?require('./ruin-jump-shaft.js'):null);
        const depth=options.pitClearance?.depth??shaft.WING_DEATH_DEPTH, tradition=String(options.theme||'hronal').toLowerCase();
        deathPit=shaft.buildDeathPit({THREE,group,owned,materials,DS:options.DynamicSurfaces||root.DynamicSurfaces,
          scope:'ruin-layer-death-pits',id:'ruin-wing-pit-'+id,bounds:pit,topY:y,bottomY:y-depth,storyY:y,
          tradition,seed:root.DevRandomRuin?.getSeed?.()??0,name:'ruin-abyss-'+id,plasmLabel:'wing-pit-'+id});
        rec.pitDepth=depth;rec.pitTradition=tradition;
        rec.pitClearance=options.pitClearance?y-depth-shaft.PIT_UNDERSIDE-options.pitClearance.lowerRoof:null;
        rec.attachPitHazard=()=>deathPit.attachPlasm();
      }else{
        const fog=body('ruin-bottomless-abyss-'+id,
          new THREE.PlaneGeometry(pit.maxX-pit.minX,pit.maxZ-pit.minZ),
          basic(0x08090b),centerX,y-.15,centerZ);
        fog.rotation.x=-Math.PI/2;fog.userData.devRuinBottomlessFog=true;
        // Stone sides from the floor edge down past the hazard sheet: without them the 0.15 drop to the abyss plane
        // left a slit of black void under every wall and along both banks.
        const Faces=root.RuinWallFaces;
        if(Faces?.pitWallQuads&&THREE.BufferGeometry){
          const sides=body('ruin-abyss-walls-'+id,Faces.toGeometry(THREE,Faces.pitWallQuads({minX:pit.minX,minZ:pit.minZ,
            sizeX:pit.maxX-pit.minX,sizeZ:pit.maxZ-pit.minZ,bottom:y-2.45,top:y})),stone,0,0,0);
          sides.layers?.disable?.(1); // Stretched carved-stone patches carry their own ink: no generated outline.
        }
        // The abyss shows the ruin's own hazard: lava (Hronal), ice (Tothal) or plasm-dark oil (Kanthic) far below the ropes.
        const hazardColor={hronal:0xff4215,tothal:0xb7ecfa,kanthic:0x2a1a4a}[options.theme];
        if(hazardColor){
          const sheet=body('ruin-abyss-hazard-'+(options.theme||'')+'-'+id,
            new THREE.PlaneGeometry(pit.maxX-pit.minX,pit.maxZ-pit.minZ),basic(hazardColor),centerX,y-2.4,centerZ);
          sheet.rotation.x=-Math.PI/2;sheet.userData.devRuinAbyssHazard=options.theme;
        }
      }
      rec.pit=pit;rec.ropesRequested=count;
      rec.ropeGeometry={...math.snapshot(),pitDepth:rec.pitDepth??null,lowerRoofClearance:rec.pitClearance??null,pitTradition:rec.pitTradition??null,lateralOffsets:anchors.map(p=>alongX?p.z-centerZ:p.x-centerX)}; // Mobile diagnostics show the actual seeded zigzag.
      rec.ropeSpec={id,roomId:id,bounds:pit,entry,exit,floorY:y,anchors,
        yaw:Math.atan2(side==='S'?1:side==='N'?-1:0,side==='E'?1:side==='W'?-1:0),
        length:math.ROPE_LENGTH,maxLength:math.MAX_LENGTH,parent:group};
    }else if(kind==='dungeonFire'){
      // A short, permanent source brazier ignites the held torch on physical contact.
      // DungeonFire still owns thrown-lit-torch collision with the ice seal and its gate.
      const sourceSlot=layout?.fire||ignitionSite(room,options.ruinSeed??root.DevRandomRuin?.getSeed?.()??0,id,{x:cx+2.1,z:cz},options.ignitionClear);
      const sourceX=sourceSlot?.x??room.x+Math.min(1.5,room.w*.25),sourceZ=sourceSlot?.z??room.z+Math.min(1.5,room.d*.25); // Small authored chambers retain their known-safe fallback.
      const sourceRise=Number(sourceSlot?.rise)||0; // The ignition collider follows its actual support height.
      if(sourceRise>0){
        const DS=options.DynamicSurfaces||root.DynamicSurfaces,scope='layer-fire-steps-'+id;
        if(!DS?.registerSurface)throw new Error('Raised ignition requires the native surface registry');
        rec.fireStairScope=scope;
        const support=(p,h,index)=>{
          body('ruin-fire-stair-'+id+'-'+index,new THREE.BoxGeometry(1,h,1),stone,p.x,y+h/2,p.z);
          DS.registerSurface({id:scope+'-'+index,scope,priority:8,bounds:{minX:p.x-.5,maxX:p.x+.5,minZ:p.z-.5,maxZ:p.z+.5},topY:y+h});
        };
        sourceSlot.steps.forEach((p,i)=>support(p,sourceRise*(i+1)/sourceSlot.steps.length,i));
        support({x:sourceX,z:sourceZ},sourceRise,'landing');
      }
      const source=authored('ruinBlueBrazierBowl',sourceX,y+sourceRise,sourceZ)
        ||body('ruin-fire-source-'+id,new THREE.CylinderGeometry(.5,.35,.24,10),stone,sourceX,y+sourceRise+.12,sourceZ); // Low, wide stone bowl replaces the elevated station.
      source.userData.devRuinFootprintIgnore=true; // Decorative bowl and particles do not enlarge the fixed ignition hitbox.
      const contact=new THREE.Mesh(new THREE.CylinderGeometry(.52,.44,.84,10),
        new THREE.MeshBasicMaterial({visible:false})); // Flame-height contact reaches torch swings without blocking player movement.
      contact.position.y=.42;contact.userData.devRuinFootprintIgnore=true;
      contact.userData.fireHazard=true; // Torch ignition uses this flame-height collider, not a particle bounding box.
      source.add(contact);
      const flameRoot=new THREE.Group(); // Reuse the actual campfire emitter, not a separate solid-cone flame.
      flameRoot.name='ruin-fire-flame-'+id;
      flameRoot.position.set(sourceX,y+sourceRise+.26,sourceZ);group.add(flameRoot);
      const flameVisual=(options.puzzleFireVisuals||root.PersistentGroundFire)?.attachCampfireFlame?.(flameRoot,{
        scale:.94,rateScale:.8,kanthicPuzzleBrazier:true,
      }); // AuthoredFurniture loads campfire_fire from the exact campfire furniture JSON.
      if(flameVisual)flameVisuals.push(flameVisual); // Shared update/dispose lifecycle below remains authoritative.
      const frozen=basic(0x9fdaed);
      const ice=body('ruin-fire-ice-seal-'+id,
        new THREE.BoxGeometry(2.3,2.1,.75),frozen,layout?.seal?.x??cx+2.1,y+1.18,layout?.seal?.z??cz);
      icePlacement=root.DungeonDoorIceCoverage?.create?.({door:ice,parent:group,groundY:y,seed:id})||null;
      if(icePlacement){
        frozen.transparent=true;frozen.opacity=0;frozen.depthWrite=false;
        icePlacement.iceLayer.traverse?.(node=>{node.userData.devRuinFootprintIgnore=true;});
        authoredVisuals.push(icePlacement.iceLayer); // Exact same generated ice that melts from real Tothal doors.
      }
      rec.fireSource=source;rec.fireSeal=ice;
      rec.meltProgress=0;rec.melting=false;
      const setMeltProgress=progress=>{
        rec.meltProgress=progress;
        const t=progress*progress*(3-2*progress); // Reverse the ice growth over a smooth .85s lerp.
        ice.scale.y=Math.max(.02,1-t);
        ice.position.y=y+1.18-1.04*t; // Fallback target bounds contract as the ice disappears.
        if(icePlacement)root.DungeonDoorIceCoverage?.setGrowth?.(icePlacement,1-t);
        if(t>=1)ice.visible=false;
      };
      rec.animate=dt=>{
        if(!rec.melting||rec.disposed||rec.meltProgress>=1)return;
        setMeltProgress(Math.min(1,rec.meltProgress+Math.max(0,Math.min(.05,Number(dt)||0))/.85));
      };
      rec.restoreFireSeal=()=>{rec.fireRecord.active=false;rec.melting=false;setMeltProgress(1);};
      rec.fireRecord={
        id:'layer-fire-target-'+id,object:ice,active:true,contactPadding:.16,
        isActive:()=>!rec.disposed&&!rec.solved&&isActive()
          &&Number.isFinite(Number(getPlayerY?.()))&&Math.abs(Number(getPlayerY())-y)<.9,
        onBurn:()=>{
          if(!rec.fireRecord.isActive())return false;
          rec.fireRecord.active=false;
          rec.melting=true;
          if(!icePlacement)rec.fireSeal.material=hit;
          return complete();
        },
      };
    }else if(kind==='fireSconces'||kind==='cavePressurePlate'){
      // Both indoor puzzle types own the same full-size authored cliff gate.
      // The fallback plate avoids blocking progress if the music/fire runtime is unavailable.
      const gate=body('puzzle-cave-fire-door-'+id,
        new THREE.BoxGeometry(4.7,3.4,.32),stone,cx,y+1.75,caveGateZ);
      gate.userData.puzzleCaveDoor=true;
      rec.door=gate;rec.backdrop=null;rec.sconces=[];rec.doorRise=0; // The reward alcove is rendered through the actual opening.
      const gateY=gate.position.y; // Only the physical slab rises; the sconces remain on the stone wall.
      if(kind==='cavePressurePlate'){
        const plate=body('puzzle-cave-simple-plate-'+id,
          new THREE.CylinderGeometry(MELODY_PLATE_RADIUS,MELODY_PLATE_RADIUS,.15,24),plateMat,cavePlateX,cavePlateFloorY+.08,cavePlateZ);
        rec.plate=plate; // Used by the runtime occupancy check and the shared stepped-on SFX.
        rec.plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(plate,{
          width:.11,height:.11,idleColor:'#e5aa55',activeColor:'#65ffaf',
        });
        if(rec.plateSignal?.glyph)rec.plateSignal.glyph.position.x=.31;
        rec.plateArtStoneMesh=plate; // The authored Tankan surface owns its own material/dispose lifecycle.
        rec.plateArt=root.PuzzleCavePlateArt?.decorate?.(THREE,plate,{
          radius:MELODY_PLATE_RADIUS,thickness:.15,toward:{x:0,z:1},
        })||null;
      }else for(const [index,site] of (layout?.sconces||fireSconceOffsets(options.sconceCount).map(([dx,dz],i)=>({x:cx+dx,z:caveGateZ+dz,mounted:i<2}))).entries()){
        const px=site.x,pz=site.z; // Lit sconce vessels sit just in front of the shifted door and remain reachable by ground fire.
        const sampledFloorY=!site.mounted?options.sampleCaveFloorY?.(px,pz):null; // Only freestanding cups need a local floor sample at build time.
        const cupY=site.mounted?y+1.20:(Number.isFinite(sampledFloorY)?sampledFloorY:y)+.16; // Preserve mounted pair; seat each ground cup by its .32 cylinder height.
        const bracket=body('stone-sconce-'+id+'-'+index,
          new THREE.CylinderGeometry(.27,.32,.32,10),stone,px,cupY,pz);
        const flame=new THREE.Group(); // Real campfire particles replace the former opaque triangle/cone torch flame.
        flame.name='sconce-flame-'+id+'-'+index;
        flame.position.set(px,cupY+.22,pz); // Keep the emitter and outgoing torch contact aligned with the actual cup.
        flame.visible=false;
        group.add(flame);
        const visual=(options.puzzleFireVisuals||root.PersistentGroundFire)?.attachCampfireFlame?.(flame,{scale:.8,rateScale:.65,kanthicPuzzleBrazier:true}); // Shared campfire emitter palette, lifetime and rise speed.
        if(visual)flameVisuals.push(visual); // The cave's existing lifecycle ticks and disposes each torch's authored particles.
        bracket.userData.puzzleCaveSconce=true;
        flame.userData.torchIgnitionBounds=[-.32,-.28,-.32,.32,.52,.32]; // Visibility gates this fixed flame-height contact, even after save restoration; no helper mesh.
        rec.sconces.push({index,x:px,z:pz,mounted:site.mounted,bracket,flame,lit:false}); // The stone cup remains the incoming melee/projectile receiver.
      }
      lightCaveSconce=sconce=>{
        if(rec.disposed||rec.solved||!isActive()||sconce.lit)return false;
        sconce.lit=true;sconce.flame.visible=true; // One persistent solve state no matter which fire source touched the cup.
        root.RuinInteractionAudio?.igniteTorch?.();
        options.onSconceLit?.(rec,sconce);
        if(rec.sconces.every(entry=>entry.lit))complete();
        return true;
      };
      rec.animate=dt=>{
        if(!rec.solved||rec.disposed)return;
        rec.doorRise=Math.min(1,rec.doorRise+Math.max(0,Number(dt)||0)/.95);
        gate.position.y=gateY+3.5*rec.doorRise;
      };
    }else if(kind==='timedMelody'&&options.authoredCliffDoor){
      // Cliff-door score: visible Scratchbone notation on a stone gate, no audible example.
      // The generated score advances only while the player stays on its one-tile plate.
      const composer=options.puzzleCaveMelody||root.PuzzleCaveMelody; // One generator/judge for both exterior and interior puzzle cave doors.
      if(!composer?.generate||!composer?.createSession)throw new Error('PuzzleCaveMelody is not installed.');
      const song=composer.generate(id,options.songOptions||{}); // The cave's stable ID fixes the tune and reward tier on reload.
      const plate=body('puzzle-cave-music-plate-'+id,
        new THREE.CylinderGeometry(MELODY_PLATE_RADIUS,MELODY_PLATE_RADIUS,.15,32),plateMat,cavePlateX,cavePlateFloorY+.08,cavePlateZ);
      rec.plate=plate;rec.attempts=0;rec.lastDown=false;
      rec.melodyPlate={x:cavePlateX,y:cavePlateFloorY,z:cavePlateZ,radius:MELODY_PLATE_RADIUS}; // Collision and visible stone agree on the same one-tile radius.
      const plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(plate,{width:.11,height:.11,idleColor:'#e5aa55',activeColor:'#65ffaf'});
      if(plateSignal?.glyph)plateSignal.glyph.position.x=.31; // Small state rune sits outside the central Hao'uun ring.
      rec.plateSignal=plateSignal; // Both the musical session and an external result use the same glyph state.
      rec.plateArtStoneMesh=plate; // The cave's visible cylinder owns its authored stone material.
      rec.plateArt=root.PuzzleCavePlateArt?.decorate?.(THREE,plate,{
        radius:MELODY_PLATE_RADIUS,thickness:.15,toward:{x:0,z:1}
      })||null; // Furniture-textured stone, inscribed with hao'uun in the Tankan author font.
      const gate=body('puzzle-cave-stone-door-'+id,
        new THREE.BoxGeometry(4.7,3.4,.32),stone,cx,y+1.75,caveGateZ);
      gate.userData.puzzleCaveDoor=true;
      rec.door=gate;rec.backdrop=null;rec.glyphs=[];rec.scorePanel=null;rec.inscription=null; // Walk-through gate: no fake portal mesh.
      // The inscription is placed on an unmoving stone flank after its fused wall has been constructed.
      const baseY=gate.position.y; // Door opening lifts the slab and its inscriptions, exposing the real cave.
      rec.animate=dt=>{
        if(!rec.solved)return;
        rec.doorRise=Math.min(1,(rec.doorRise||0)+Math.max(0,Number(dt)||0)/.85);
        gate.position.y=baseY+3.6*rec.doorRise;
      };
      installTimedSession(composer,song);
    }else if(kind==='timedMelody'||kind==='melodyEcho'){
      // Read the inscription and play the ordinary equipped instrument; the plate never opens or claims input.
      const plateX=layout?.plate?.x??cx,plateZ=layout?.plate?.z??cz;
      const plate=body('ruin-melody-trigger-'+id,
        new THREE.BoxGeometry(1,.14,1),plateMat,plateX,y+.07,plateZ);
      const plateSkin=authored('ruinRewardPlate',plateX,y,plateZ);
      if(plateSkin){
        plateSkin.scale.set(1.24,1,1.24); // The authored .74-tile stone becomes .918 across, matching the .92 trigger diameter without crossing its single tile.
        const invisible=basic(0xffffff);
        invisible.transparent=true;invisible.opacity=0;invisible.depthWrite=false;
        plate.material=invisible;
      }
      rec.plate=plate;rec.plateSkin=plateSkin;
      const visiblePlate=plateSkin?.userData?.meshById?.get?.('plate')||plate; // Prefer the actual authored stone face when available.
      rec.plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(visiblePlate,{
        width:.10,height:.10,idleColor:'#82d8b7',activeColor:'#ffe18a',
      }); // Only the melody plate's glyph changes on completion; the carved stone remains neutral.
      if(rec.plateSignal?.glyph)rec.plateSignal.glyph.position.x=.30; // The centered circular lettering remains unobstructed.
      rec.plateArtStoneMesh=visiblePlate; // The textured visible mesh owns the ring and any replacement material, not the invisible trigger.
      rec.plateArt=root.PuzzleCavePlateArt?.decorate?.(THREE,visiblePlate,{
        radius:plateSkin?.userData?.meshById?.get?.('plate') ? .37 : MELODY_PLATE_RADIUS,
        thickness:plateSkin?.userData?.meshById?.get?.('plate') ? .07 : .14,
        toward:{x:0,z:1}
      })||null;
      const composer=options.puzzleCaveMelody||root.PuzzleCaveMelody; // Legacy echo placements now use the timed-score generator and judge.
      if(!composer?.generate||!composer?.createSession)throw new Error('PuzzleCaveMelody is not installed.');
      const song=composer.generate(id,{difficulty:composer.ruinDifficulty?.(options.ruinTier)??3,...options.songOptions}); // Use the owning ruin's rarity tier; explicit authored scores retain their override.
      rec.notes=song.notes.map(note=>note.index);
      rec.melodyPlate={x:plateX,z:plateZ,radius:MELODY_PLATE_RADIUS}; // The rhythm is gated only inside the one-tile footprint.
      rec.lastDown=false;rec.attempts=0;
      rec.heardNotes=[];rec.glyphs=[]; // Accepted notes and owned glyphs remain available in the mobile ruin diagnostics.
      rec.inscription=root.RuinMelodyGlyphDecal?.create?.({
        root:group,plate:{x:plateX,y,z:plateZ},notes:rec.notes,backingMode:'carved',
        bounds:{minX:room.x,maxX:room.x+room.w,minZ:room.z,maxZ:room.z+room.d},
        sampleSupport:()=>({y}),surfaces:options.melodySurfaces||[],surfaceRoot:options.surfaceRoot,
        seed:rec.notes.reduce((sum,n)=>sum*8+n,0),
      });
      if(!rec.inscription&&THREE.TextureLoader&&THREE.PlaneGeometry){
        // Standalone layered rooms may load without the random-ruin decal module.
        for(let i=0;i<rec.notes.length;i++){
          const number=rec.notes[i]+1;
          let texture=boneTextures.get(number); // Shared immutable textures, with per-challenge glowing sprite materials.
          if(!texture){
            texture=new THREE.TextureLoader().load('assets/hud/scratchbone'+number+'.png');
            root.HobunjiSpritePngSurface?.configureTexture?.(THREE,texture,'ruin-melody-'+number);
            boneTextures.set(number,texture);
          }
          const appearance={color:0xffda70,transparent:true,depthWrite:false,side:THREE.DoubleSide}; // Unlit glyphs stay luminous in dark ruins.
          const material=scratchboneMaterial(THREE,texture,appearance,'ruin-melody-'+number);
          materials.push(material);
          const decal=body('scratchbone-note-'+id+'-'+i,new THREE.PlaneGeometry(.65,.75),material,
            cx-(i-(rec.notes.length-1)/2)*.8,y+1.8,room.z+.55);
          decal.rotation.y=Math.PI;decal.visible=false; // Upright and facing south toward the plate, rather than a mirrored rear face.
          decal.userData.devRuinScratchboneMelodyNote=number;rec.glyphs.push(decal);
        }
      }
      if(rec.inscription)rec.glyphs=rec.inscription.group.children.filter(node=>
        node.userData?.melodyNoteIndex!==undefined); // Exact note order, with the same fixed-size glow planes as the timed cave.
      installTimedSession(composer,song);
    }else if(kind==='glyphObelisk'){
      // The old pillar hall: a field of stone pillars, most of them plain. Three hide a
      // glyph target in a niche on one face (a different face each, so you must walk
      // around them) and every unstruck target hums, louder the closer you get
      // (dev-random-ruin-target-hum). Pillars are solid. Each target is a real projectile
      // target that uses the existing ranged weapon's world-space hit sweep.
      const DS=options.DynamicSurfaces||root.DynamicSurfaces,scope='ruin-layer-glyph-'+id;
      let seed=Array.from(String(id)).reduce((h,ch)=>Math.imul(h^ch.charCodeAt(0),16777619)>>>0,2166136261);
      const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
      const margin=3.2,pitch=2.8; // Wide margin keeps the doorways and their approach clear.
      const cols=Math.max(2,Math.floor((room.w-margin*2)/pitch)+1),rows=Math.max(2,Math.floor((room.d-margin*2)/pitch)+1);
      const slots=[];
      if(layout?.pillars)slots.push(...layout.pillars);
      else for(let r=0;r<rows;r++)for(let c=0;c<cols;c++){
        const px=cx+(c-(cols-1)/2)*pitch+(rnd()-.5)*.5,pz=cz+(r-(rows-1)/2)*pitch+(rnd()-.5)*.5;
        slots.push({x:px,z:pz});
      }
      if(!layout?.pillars)for(let i=slots.length-1;i>0;i--){const j=Math.floor(rnd()*(i+1));[slots[i],slots[j]]=[slots[j],slots[i]];}
      const hidden=Math.min(3,Math.max(1,slots.length-1));
      const clearance=options.glyphClearance; // Compound chambers supply their real outer room and pre-existing solid columns.
      const solidActive=()=>!rec.disposed&&(!!clearance||rec.solved||isActive()); // Completed halls retain the same physical stone on their own story.
      const directions=[[0,1],[1,0],[0,-1],[-1,0]]; // Same cardinal order as target().
      const approachClear=(slot,side)=>{
        if(!clearance)return true;
        const [dx,dz]=directions[side],reach=1.2,pad=.15; // Shooter-sized corridor outside the .78-wide pillar.
        const endX=slot.x+dx*reach,endZ=slot.z+dz*reach;
        const minX=Math.min(slot.x,endX)-pad,maxX=Math.max(slot.x,endX)+pad;
        const minZ=Math.min(slot.z,endZ)-pad,maxZ=Math.max(slot.z,endZ)+pad;
        const outer=clearance.room;
        if(minX<outer.x||maxX>outer.x+outer.w||minZ<outer.z||maxZ>outer.z+outer.d)return false;
        return !clearance.obstacles.some(b=>maxX>=b.minX&&minX<=b.maxX&&maxZ>=b.minZ&&minZ<=b.maxZ);
      };
      const faces=slots.slice(0,hidden).map(slot=>{
        const preferred=slot.side??Math.floor(rnd()*4);
        for(let offset=0;offset<4;offset++){
          const side=(preferred+offset)%4;
          if(approachClear(slot,side))return side;
        }
        throw new Error('No exposed glyph approach in '+id);
      }); // Resolve every target before registering any colliders.
      if(clearance&&slots.some(slot=>clearance.obstacles.some(b=>
        slot.x+.4>b.minX&&slot.x-.4<b.maxX&&slot.z+.4>b.minZ&&slot.z-.4<b.maxZ)))
        throw new Error('Overlapping compound glyph pillar in '+id);
      const footprintBoxes=[]; // Same boxes for ground movement (AreaFootprintBlockers): walking, dodges and lunges query THAT registry, not DynamicSurfaces.
      let blockerSerial=0;
      const block=(px,pz,height,stoneBoxes)=>{footprintBoxes.push({minX:px-.4,maxX:px+.4,minZ:pz-.4,maxZ:pz+.4,top:y+height,stoneBoxes});return DS?.registerBlocker?.({id:scope+'-pillar-'+(blockerSerial++),scope,
        bounds:{minX:px-.4,maxX:px+.4,minZ:px-.4,maxZ:px+.4}, // DynamicSurfaces reads the footprint from `bounds`; bare minX/maxX meant an infinite, map-wide wall.
        enabled:solidActive,
        blocksAt:(_x,_z,_h,_r,_radius,query)=>{ // Solid only from the floor up to the pillar top, and only on this story.
          const elevation=Number(query?.y??query?.floorY??query?.worldY);
          return !Number.isFinite(elevation)||(elevation>=y-.4&&elevation<=y+height);
        }});};
      slots.forEach((slot,index)=>{
        if(index<hidden){
          const t=target(id+'-glyph'+index,slot.x,y+.95,slot.z,false,faces[index]);
          block(slot.x,slot.z,2.4,t.stoneBoxes);
          return;
        }
        const height=1.75;
        squarePillar(id+'-pillar'+index,slot.x,y,slot.z);
        block(slot.x,slot.z,height);
      });
      rec.pillarScope=DS?scope:null;
      const footprint=options.AreaFootprintBlockers||root.AreaFootprintBlockers;
      const footprintArea=options.area||options.mapId||'map_i_dev_random_ruin';
      rec.removePillarFootprints=footprint?.register?.(scope,{area:footprintArea,
        enabled:solidActive,
        blocksBox:(bx,bz,half,worldY)=>{
          const feet=Number(getPlayerY?.());
          for(const b of footprintBoxes){
            if(bx+half<=b.minX||bx-half>=b.maxX||bz+half<=b.minZ||bz-half>=b.maxZ)continue;
            if(worldY!=null){
              if(b.stoneBoxes){
                if(b.stoneBoxes.some(stone=>bx+half>stone.minX&&bx-half<stone.maxX
                  &&bz+half>stone.minZ&&bz-half<stone.maxZ
                  &&worldY+half>=stone.minY&&worldY-half<=stone.maxY))return true;
                continue;
              }
              if(worldY<y-.4||worldY>b.top+.05)continue;
            }else if(Number.isFinite(feet)&&Math.abs(feet-y)>2.5)continue; // A walker on another story is not on this floor's pillars.
            return true;
          }
          return false;
        }});
    }else if(kind==='ceilingRailTargets'){
      // Both targets physically traverse a rail beneath the room ceiling.
      // They must be aimed at while moving, like the existing V50 target rail.
      const alongX=layout?.rail?.alongX??room.w>=room.d;
      const distance=layout?.rail?.distance??Math.max(3,(alongX?room.w:room.d)*.34);
      const railX=layout?.rail?.x??cx,railZ=layout?.rail?.z??cz;
      const track=body('ruin-moving-target-track-'+id,
        new THREE.BoxGeometry(alongX?distance*2+.9:.18,.12,alongX?.18:distance*2+.9),
        stone,railX,y+2.72,railZ);
      track.userData.devRuinCeilingRail=true;
      for(let i=0;i<2;i++){
        const t=target(id+'-moving'+i,railX,y+2.15,railZ,true);
        t.alongX=alongX;t.distance=distance;
        t.phase=i*Math.PI;t.speed=1.2+i*.35;
      }
    }
    if(options.authoredCliffDoor&&(kind==='timedMelody'||kind==='fireSconces'||kind==='cavePressurePlate')){
      // The playable cave gate occupies a genuine rough-hewn hole in a single
      // roof-height rock wall. The slab rises independently; after opening the
      // exposed jambs/lintel remain stone, not clipped boulders or a black card.
      const surround=root.CavernOreRocks?.carveStoneGate?.(group,{
        x:cx,y,z:caveGateZ+.42,openingWidth:4.78,openingHeight:3.55,
        sideThickness:Math.max(.6,room.w-4.78),
        roofHeight:caveWallHeight,wallDepth:.30, // The permanent rock reaches the real puzzle vault, never stopping below its raised ceiling.
      }); // Slightly behind the slab so sconces and score glyphs remain visible in front.
      if(surround){owned.push(surround);rec.rockSurround=surround;}
    }
    if(options.authoredCliffDoor && kind==='timedMelody'){
      const notes=rec.song.notes.map(note=>note.index); // Musical timing and sequence remain authored by PuzzleCaveMelody.
      const rows=Math.ceil(notes.length/2),postHeight=rows*.35+.42; // One vertical glyph column per stone post.
      const offset=Math.min(room.w/2-.65,Math.max(2.75,4.78/2+.40)); // Mirrored beyond the actual 4.78-wide opening, never in the passage.
      const postZ=caveGateZ-.45; // Fixed freestanding posts slightly ahead of the irregular cave wall.
      const posts=[{x:cx+offset,z:postZ},{x:cx-offset,z:postZ}]; // Visual left then right when seen from the south-facing pressure plate.
      const scoreRoot=new THREE.Group();
      scoreRoot.name='puzzle-cave-symmetric-note-columns';
      group.add(scoreRoot);scoreRoot.visible=false; // Only glyphs are revealed by the plate; both stone pillars remain physically present.
      for(const [index,post] of posts.entries()){
        body('puzzle-cave-melody-pillar-'+index,
          new THREE.BoxGeometry(.52,postHeight,.45),stone,post.x,y+postHeight/2,post.z);
        for(const [part,width,height,depth,dy] of [
          ['base',.68,.10,.57,.05],
          ['cap',.66,.11,.55,postHeight-.055],
        ])body('puzzle-cave-melody-pillar-'+part+'-'+index,
          new THREE.BoxGeometry(width,height,depth),stone,post.x,y+dy,post.z);
      } // Matching plinths and capitals identify the paired columns as one deliberately built puzzle fixture.
      const inscriptions=posts.map((post,column)=>root.RuinMelodyGlyphDecal?.create?.({
        root:scoreRoot,plate:{x:cavePlateX,y:cavePlateFloorY,z:cavePlateZ},
        notes:notes.filter((_,index)=>index%2===column),maxColumns:1,
        surfaces:[{x:post.x,y:y+postHeight/2,z:post.z-.254,yaw:Math.PI}],
        sampleSupport:()=>({y}),
        makeStoneMaterial:()=>new THREE.MeshBasicMaterial({color:0x777267,transparent:true,opacity:0,depthWrite:false}),
      })||null); // Explicit faces on authored standing pillars, never a cave wall or the unpredictable floor.
      if(inscriptions.every(Boolean)){
        const columns=inscriptions.map(inscription=>inscription.group.children.filter(node=>
          node.userData?.melodyNoteIndex!==undefined));
        rec.glyphs=notes.map((_,index)=>columns[index%2][Math.floor(index/2)]);
        rec.inscription={
          group:scoreRoot,
          setVisible(visible){
            scoreRoot.visible=!!visible;
            inscriptions.forEach(inscription=>inscription.setVisible(visible));
          },
          dispose(){inscriptions.forEach(inscription=>inscription.dispose());scoreRoot.parent?.remove(scoreRoot);},
          diagnostics:()=>({kind:'pillarPair',posts:posts.map(post=>({...post})),
            columns:inscriptions.map(inscription=>inscription.diagnostics?.())}),
        }; // Keep the existing plate-gated, disposable inscription interface and chronological glyph indices.
      }else{
        inscriptions.forEach(inscription=>inscription?.dispose?.());
        // Minimal browser/headless fallback retains the *same paired pillar locations*, never a rock-face decal.
        const board=new THREE.Group();
        board.name='puzzle-cave-fallback-score';
        board.visible=false;group.add(board);rec.scorePanel=board;
        scoreRoot.parent?.remove(scoreRoot);
        notes.forEach((index,i)=>{
          const number=index+1;
          let texture=boneTextures.get(number);
          if(!texture&&THREE.TextureLoader){
            texture=new THREE.TextureLoader().load('assets/hud/scratchbone'+number+'.png');
            root.HobunjiSpritePngSurface?.configureTexture?.(THREE,texture,'puzzle-cave-note-'+number);
            boneTextures.set(number,texture);
          }
          const mat=scratchboneMaterial(THREE,texture||null,{color:0xffb35e,transparent:true,
            depthWrite:false,side:THREE.DoubleSide},'cave-note-'+number);
          materials.push(mat);
          const glyph=new THREE.Mesh(new THREE.PlaneGeometry(.25,.28),mat);
          const column=i%2,row=Math.floor(i/2);
          glyph.position.set(posts[column].x,y+postHeight/2+(rows-1)/2*.35-row*.35,postZ-.254);
          if(glyph.rotation)glyph.rotation.y=Math.PI; // The browser mesh always has Euler rotation; headless fixture may not.
          glyph.name='puzzle-cave-timed-note-'+i;glyph.userData.melodyNoteIndex=index;
          glyph.userData.puzzleCaveNote={index,duration:rec.song.notes[i].lengthTicks};
          board.add(glyph);owned.push(glyph);rec.glyphs.push(glyph);
        });
      }
    }
    if(options.authoredCliffDoor && (kind==='timedMelody'||kind==='fireSconces'||kind==='cavePressurePlate')){
      // Use the real authored, lightly rockified cliff gate (frame, stone slab,
      // and 0.95-second slab motion). No black backdrop or interactive puzzle metadata
      // is registered on this visual; only this encounter's judge can open it.
      const furniture=root.AuthoredFurniture;
      Promise.resolve(furniture?.load?.('cliffGate')).then(data=>{
        if(rec.disposed||!data||!furniture?.buildGroup||!rec.door?.parent)return;
        const cleanGate={...data,parts:(data.parts||[]).filter(part=>part.id!=='cliff_gate_darkness'),puzzle:null}; // No black backing even if a stale authored asset is cached.
        const model=furniture.buildGroup(cleanGate); // Disable direct-interaction bypass on the puzzle-locked gate.
        const slab=model.userData?.meshById?.get?.('cliff_gate_slab');
        const motion=data.puzzle?.motion?.parts?.cliff_gate_slab;
        if(!slab||!motion)return;
        const gateZ=caveGateZ; // Authored gate and all wall-mounted puzzle fixtures share one offset.
        model.position.set(cx,y,gateZ);
        model.scale.setScalar(3); // The wide authored gate becomes a legible multi-glyph puzzle-door rather than a tiny prop.
        group.add(model);
        rec.authoredGate=model;
        rec.door.visible=false; // The modeled slab/frame replace the placeholder when the JSON is ready.
        const off=motion.off,on=motion.on;
        const updateAuthoredDoor=()=>{
          const progress=Math.max(0,Math.min(1,Number(rec.doorRise)||0));
          const ease=progress*progress*(3-2*progress);
          slab.position.y=off.y+(on.y-off.y)*ease;
          slab.scale.z=off.sz+(on.sz-off.sz)*ease;
        };
        const priorAnimation=rec.animate;
        rec.animate=dt=>{priorAnimation?.(dt);updateAuthoredDoor();};
        updateAuthoredDoor(); // A solved save that loads the model late still shows a fully raised gate.
      }).catch(error=>root.__farmLog?.('[puzzle-cave] authored cliff gate unavailable: '+error.message,'warn'));
    }
    if((kind==='timedMelody'||kind==='fireSconces'||kind==='cavePressurePlate')&&options.area){
      const DS=options.DynamicSurfaces||root.DynamicSurfaces;
      const footprint=options.AreaFootprintBlockers||root.AreaFootprintBlockers; // game.js player movement and NPC pathing actually query this registry.
      const gateZ=caveGateZ; // Collider follows the shifted visual exactly; no invisible wall where the old slab stood.
      const bounds={minX:cx-2.35,maxX:cx+2.35,minZ:gateZ-.18,maxZ:gateZ+.18}; // One shared physical footprint for both collision APIs.
      const gateClosed=()=>!rec.disposed&&isActive()&&(!rec.solved||(Number(rec.doorRise)||0)<.98); // Both registries open together only after the animated slab rises.
      rec.colliderId='puzzle-cave-interior-gate:'+options.area+':'+id;
      if(options.authoredCliffDoor){
        const stoneWidth=room.w; // Physical, unbreakable rock shoulders match the carved surface spanning the nine-tile chamber.
        const passageHalfWidth=2.39; // Half the 4.78-tile sculpted opening; only this central opening may ever become walkable.
        const stoneBounds={minX:cx-stoneWidth/2,maxX:cx+stoneWidth/2,
          minZ:gateZ-.32,maxZ:gateZ+.75}; // Cover the sculpted wall at z=gateZ+.42, including its front/back rock faces.
        const flankAt=(px,pz,half,elevation)=>{
          if(Number.isFinite(elevation)&&(elevation<y-.5||elevation>y+caveWallHeight))return false;
          if(px+half<stoneBounds.minX||px-half>stoneBounds.maxX
            ||pz+half<stoneBounds.minZ||pz-half>stoneBounds.maxZ)return false;
          return px-half<cx-passageHalfWidth||px+half>cx+passageHalfWidth;
        }; // The stone remains solid after the slab rises; the player cannot walk around the door.
        rec.stoneColliderId=rec.colliderId+':permanent-rock';
        if(DS?.registerBlocker)DS.registerBlocker({
          id:rec.stoneColliderId,scope:'puzzle-cave-stone:'+options.area,
          bounds:stoneBounds,enabled:()=>!rec.disposed&&isActive(),
          blocksAt:(px,pz,_h,_record,radius,query)=>flankAt(px,pz,Math.max(0,Number(radius)||0),
            Number(query?.y??query?.floorY??query?.worldY)),
        });
        if(footprint?.register)rec.removeStoneFlanks=footprint.register(rec.stoneColliderId,{
          area:options.area,enabled:()=>!rec.disposed&&isActive(),
          blocksBox:flankAt,
        });
      }

      if(DS?.registerBlocker){
        DS.registerBlocker({
          id:rec.colliderId,scope:'puzzle-cave-interior:'+options.area,
          bounds,enabled:gateClosed,
          blocksAt:(_x,_z,_h,_r,_radius,query)=>{
            const elevation=Number(query?.y??query?.floorY??query?.worldY);
            return !Number.isFinite(elevation)||(elevation>=y-.4&&elevation<=y+3.55); // The locked 3.4-tile slab blocks airborne movement below its actual top, not just the first 1.4 tiles.
          },
        });
      }
      if(footprint?.register){
        rec.removeFootprintGate=footprint.register(rec.colliderId,{
          area:options.area,enabled:gateClosed,
          blocksBox:(x,z,half,worldY)=>{
            if(Number.isFinite(worldY)&&(worldY<y-.4||worldY>y+3.55))return false; // Airborne shots clear the slab only above its actual stone top.
            return x+half>=bounds.minX&&x-half<=bounds.maxX
              &&z+half>=bounds.minZ&&z-half<=bounds.maxZ; // The game queries square actor footprints, not point-only dynamic hits.
          },
        });
      }
    }
    const plateSurfaces=options.DynamicSurfaces||root.DynamicSurfaces; // These plates remain physical after their challenge is solved.
    const plateSupport=plateSurfaces?.pressurePlateSurface?.(rec.plateArtStoneMesh||rec.plate,{
      id:'layer-pressure-plate-'+group.id,scope:'layer-pressure-plate-'+id,
      plateArea:options.area||options.mapId,
    });
    if(plateSupport)plateSurfaces.registerSurface(plateSupport);
    if(rec.session&&rec.glyphs?.length){
      rec.releaseMelodyCamera=root.MelodyCameraFraming?.register?.({
        area:options.area||options.mapId,
        plate:{y,...rec.melodyPlate},glyphs:rec.glyphs,
        isActive:()=>!rec.disposed&&!rec.solved&&isActive()&&rec.lastDown,
      }); // One grouped view includes both of an interior cave's distant note columns.
    }
    rec.targetCount=targets.length;
    rec.restorePuzzle=()=>{
      if(rec.disposed||rec.solved)return;
      rec.solved=true;
      rec.plateSignal?.setActive(true);
      if(kind==='pressurePlate'){rec.elapsed=rec.requiredSeconds;rec.plate.material=hit;}
      for(const t of targets)t.markActive();
      rec.restoreFireSeal?.();
      for(const sconce of rec.sconces||[]){sconce.lit=true;sconce.flame.visible=true;}
      if(rec.door)rec.animate?.(1); // Snap the visual and physical open slab on the saved cave.
    };
    if(kind==='ropeChain')rec.ensureRopes=()=>{
      if(rec.disposed)return false;
      const session=bus?.externalRopeSession?.()??null; // Compare only identity; never scan rope meshes.
      if(ropeChain&&(!bus?.externalRopeSession||session===ropeSession))return true;
      ropeChain=null;rec.ropeLinked=false;ropeSession=session;
      if(bus?.hasActiveRuinState?.()!==true){rec.error='Native rope controller is not attached to this ruin scene';return false;}
      ropeChain=bus.registerExternalRopeChain?.(rec.ropeSpec)||null;
      rec.ropeLinked=!!ropeChain;
      rec.error=ropeChain?null:bus.lastExternalRopeError?.()||'Rope controller declined the room';
      if(ropeChain)options.onLink?.(rec);
      return !!ropeChain;
    }; // Permanent traversal hardware is independent of the current puzzle stage.
    rec.tick=(dt)=>{
      if(rec.disposed)return;
      if(rec.attachPitHazard?.())rec.attachPitHazard=null;
      for(const emitter of flameVisuals)emitter.update?.(Math.max(0,Math.min(.05,Number(dt)||0)),true); // Reuse the authored fire renderer's own particle lifecycle.
      const player=getPlayerPosition?.(),currentY=getPlayerY?.();
      if(kind==='pressurePlate'&&isActive()&&!rec.solved){
        const standing=player&&Number.isFinite(currentY)&&Math.abs(currentY-y)<.75
          &&Math.hypot(player.x-rec.plate.position.x,player.z-rec.plate.position.z)<1.15;
        root.RuinInteractionAudio?.watchPlate?.(rec.plate,!!standing); // Audible weight-on/weight-off without replaying during the hold timer.
        rec.elapsed=standing?rec.elapsed+Math.min(.05,Math.max(0,dt)):0;
        if(rec.elapsed>=rec.requiredSeconds){rec.plate.material=hit;complete();}
      }
      if(kind==='cavePressurePlate'&&!rec.solved&&isActive()){
        const standing=player&&Number.isFinite(currentY)&&Math.abs(currentY-cavePlateFloorY)<.75
          &&Math.hypot(player.x-cavePlateX,player.z-cavePlateZ)<=MELODY_PLATE_RADIUS;
        root.RuinInteractionAudio?.watchPlate?.(rec.plate,!!standing);
        if(standing)complete(); // One step permanently solves this cave instead of requiring a held timer or a second interaction.
      }
      if(kind==='fireSconces'&&!rec.solved&&isActive()){
        if(caveFireTargetIds.length&&typeof fire?.hasTarget==='function'){
          for(const targetId of caveFireTargetIds){
            if(fire.hasTarget(targetId))continue;
            caveFireTargetIds.length=0;rec.fireLinked=false; // Ruin teardown clears DungeonFire globally; cached caves must re-link on re-entry.
            break; // Avoid allocating a predicate callback in the puzzle's per-frame contact check.
          }
        }
        if(!caveFireTargetIds.length&&typeof fire?.registerTarget==='function'){
          const registered=[]; // Register in the first active frame, after the real cave scene and DungeonFire runtime exist.
          for(const sconce of rec.sconces){
            const targetId=fire.registerTarget({
              id:'puzzle-cave-fire-'+options.area+'-'+id+'-'+sconce.index,
              object:sconce.bracket,active:true,contactPadding:.12,
              isActive:()=>!rec.disposed&&!rec.solved&&!sconce.lit&&isActive(),
              onBurn:()=>lightCaveSconce(sconce), // DungeonFire already sweeps thrown torch flames and tests swung torch Box3 contacts.
            });
            if(!targetId)break;
            registered.push(targetId);
          }
          if(registered.length===rec.sconces.length){
            caveFireTargetIds.push(...registered);rec.fireLinked=true;
          }else for(const targetId of registered)fire.unregisterTarget?.(targetId);
        }
        const fireZones=options.groundFire||root.PersistentGroundFire;
        for(const sconce of rec.sconces){
          if(sconce.lit||!fireZones?.intersects?.(options.area,sconce.x,sconce.z,.16))continue;
          lightCaveSconce(sconce); // Ground fire retains its existing persistent-patch behavior.
        }
      }
      if(kind==='timedMelody'||kind==='melodyEcho'){
        const plate=rec.melodyPlate; // The cave and every former echo use their own existing plate footprint.
        const down=!rec.solved&&isActive()&&player&&Number.isFinite(currentY)&&Math.abs(currentY-(plate.y??y))<.75
          &&Math.hypot(player.x-plate.x,player.z-plate.z)<=plate.radius;
        rec.session.step(dt,down); // Only an occupied plate advances the timed score; wrong or late notes reset an attempt.
        rec.flashRemaining=Math.max(0,(rec.flashRemaining||0)-Math.max(0,Number(dt)||0));
        const glowState=rec.session.snapshot();
        for(let i=0;i<rec.glyphs.length;i++){
          const glyph=rec.glyphs[i],rejected=rec.flashRemaining>0&&i===rec.flashGlyphIndex;
          if(rec.scoreComposer?.advanceGlyphGlow)rec.scoreComposer.advanceGlyphGlow(glyph,{
            current:i===glowState.activeIndex,accepted:i<glowState.progress,rejected,dt,
          });
          else glyph.material?.color?.setHex?.(rejected?0xff6666:i<glowState.progress?0x80ffbb:
            i===glowState.activeIndex?0xffec64:0xeaf5ff);
          if(!rec.inscription&&!rec.scorePanel)glyph.visible=!!down; // Standalone fallback glyphs lack a shared group.
        }
        rec.inscription?.setVisible?.(down);
        if(rec.scorePanel)rec.scorePanel.visible=!!down;
        if(down&&!rec.lastDown)rec.attempts++;
        root.RuinInteractionAudio?.watchPlate?.(rec.plate,!!down);
        rec.lastDown=!!down;
      }
      if(kind==='ceilingRailTargets'&&!rec.solved){
        rec.elapsed+=Math.min(.05,Math.max(0,dt));
        for(const t of targets){
          if(t.active)continue;
          const offset=Math.sin(rec.elapsed*t.speed+t.phase)*t.distance;
          if(t.visualRoot){
            t.visualRoot.position.set(t.origin.x+(t.alongX?offset:0),t.origin.y,t.origin.z+(t.alongX?0:offset));
          }else{
            t.base.position.set(t.origin.x+(t.alongX?offset:0),t.baseY,t.origin.z+(t.alongX?0:offset));
            t.rune.position.set(t.base.position.x,t.runeY,t.base.position.z+.43);
            if(t.plaque)t.plaque.position.set(t.base.position.x,t.runeY,t.base.position.z+.55);
          }
        }
      }
      if(kind==='ropeChain'){
        rec.ensureRopes();
        if(ropeChain&&!rec.solved&&isActive()&&player&&Number.isFinite(currentY)
          &&Math.abs(currentY-y)<.9){
          const finish=rec.ropeSpec.exit;
          const along=rec.pit.axis==='x'?player.x:player.z;
          const gateAlong=rec.pit.axis==='x'?finish.x:finish.z;
          const beyond=(side==='E'||side==='S')?along>=gateAlong-.2:along<=gateAlong+.2;
          const cross=rec.pit.axis==='x'?Math.abs(player.z-finish.z):Math.abs(player.x-finish.x);
          if(beyond&&cross<1.6)complete(); // The ACTUAL opposite bank, not a decorative activator, opens the gate.
        }
      }
      if(kind==='dungeonFire'&&!rec.solved&&fireTargetId&&typeof fire?.hasTarget==='function'&&!fire.hasTarget(fireTargetId)){
        fireTargetId=null;rec.fireLinked=false; // Native ruin reset cleared the global contact registry.
      }
      if(kind==='dungeonFire'&&!rec.solved&&!fireTargetId
        &&bus?.hasActiveRuinState?.()===true){
        fireTargetId=fire?.registerTarget?.(rec.fireRecord)||null;
        rec.fireLinked=!!fireTargetId;
        if(rec.fireLinked)options.onLink?.(rec); // One-time mobile diagnostic update on a successful fire hook.
      }
      // External target registration may precede this module (the V50
      // puzzle runtime initializes on its first *in-map* frame). Retry until
      // the canonical projectile registry becomes available.
      if(targets.length&&!rec.solved&&!rec.linked){
        const registered=[];
        for(const t of targets){
          const disposer=bus?.registerExternalProjectileTarget?.(t);
          if(typeof disposer!=='function')break;
          registered.push(disposer);
        }
        if(registered.length===targets.length){
          linkDisposers=registered;rec.linked=true;
          options.onLink?.(rec); // The first active ranged challenge is now attached to the canonical hit loop.
        }
        else for(const remove of registered)remove();
      }
    };
    const animateCompleted=rec.animate; // Existing ice/gate completion motion continues unchanged.
    rec.animate=dt=>{
      if(rec.disposed)return;
      if(rec.attachPitHazard?.())rec.attachPitHazard=null;
      rec.ensureRopes?.(); // A previously solved room still needs traversable ropes after loading.
      animateCompleted?.(dt);
      if(rec.solved)for(const emitter of flameVisuals)
        emitter.update?.(Math.max(0,Math.min(.05,Number(dt)||0)),true); // Permanent bowls/sconces stay animated after the puzzle no longer ticks.
    };
    rec.dispose=()=>{
      if(rec.disposed)return;
      rec.disposed=true;
      rec.releaseMelodyCamera?.(); // Dispose the clue-camera source before its meshes and puzzle are removed.
      for(const remove of linkDisposers)remove();
      if(fireTargetId)fire?.unregisterTarget?.(fireTargetId);
      for(const targetId of caveFireTargetIds)fire?.unregisterTarget?.(targetId); // Cached caves must not leave fire targets in an old map.
      caveFireTargetIds.length=0;
      rec.removePillarFootprints?.();
      if(rec.fireStairScope)(options.DynamicSurfaces||root.DynamicSurfaces)?.clearScope?.(rec.fireStairScope);
      if(rec.pillarScope)(options.DynamicSurfaces||root.DynamicSurfaces)?.clearScope?.(rec.pillarScope); // The pillar hall's solid blockers.
      rec.removeStoneFlanks?.(); // Unregister permanent stone flanks along with their carved scene mesh.
      if(rec.stoneColliderId)(options.DynamicSurfaces||root.DynamicSurfaces)?.remove?.(rec.stoneColliderId);
      rec.removeFootprintGate?.(); // Release the real player/NPC occupancy blocker before this scene is reused.
      if(rec.colliderId)(options.DynamicSurfaces||root.DynamicSurfaces)?.remove?.(rec.colliderId); // One owner for both collision removal and room teardown.
      if(ropeChain)bus?.removeExternalRopeChain?.(ropeChain);
      deathPit?.dispose();
      rec.inscription?.dispose?.();
      if(timedNoteListener)events?.removeEventListener?.('hobunji-kurraya-puzzle-note',timedNoteListener);
      if(plateSupport)plateSurfaces.remove(plateSupport.id);
      rec.plateArt?.dispose?.(); // Retire async Tankan lettering without affecting the player's own instrument session.
      if(rec.plateArt)rec.plateArtStoneMesh?.material?.dispose?.(); // Only the decorated visible stone material belongs to this mechanism.
      for(const emitter of flameVisuals)emitter.dispose?.();
      flameVisuals=[];
      if(icePlacement)root.DungeonDoorIceCoverage?.clear?.(icePlacement);
      group.parent?.remove(group);
      if(rec.authoredGate){
        // Authored furniture is built asynchronously with fresh per-part meshes.
        // These are not in 'owned'; release their geometry/material on cave scene
        // retirement while keeping the globally cached shared PNG textures alive.
        rec.authoredGate.traverse?.(node=>{
          if(!node.isMesh)return;
          node.geometry?.dispose?.();
          for(const material of Array.isArray(node.material)?node.material:[node.material])
            material?.dispose?.();
        });
        rec.authoredGate=null;
      }
      for(const m of owned)m.geometry?.dispose?.();
      const seenMaterials=new Set(materials); // Authored fixtures have per-instance materials but share immutable cached textures.
      for(const visual of authoredVisuals){
        visual.parent?.remove(visual); // A detached group has no scene parent; FurniturePieces.track can now release its glow callback instead of retaining the entire discarded ruin.
        visual.traverse?.(node=>{
        if(!node.isMesh)return;
        if(!node.geometry?.userData?.devRuinSharedPrimitive)node.geometry?.dispose?.();
        const mats=Array.isArray(node.material)?node.material:[node.material];
        for(const mat of mats)if(mat&&!seenMaterials.has(mat)){seenMaterials.add(mat);mat.dispose?.();}
        });
      }
      for(const mat of materials)mat.dispose?.();
    };
    rec.simulateHit=(index)=>{
      // In-process tests may dispatch the SAME target callback that the
      // canonical projectile wrapper calls; never bypass isActive or gate logic.
      targets[index]?.onHit?.();
    };
    return rec;
  }
  return Object.freeze({TYPES,compose,melodyFor,ropePitForRoom,ignitionSite,planRoomSlots});
});

