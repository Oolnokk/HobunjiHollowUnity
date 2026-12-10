// Optional ruin secrets: hidden low-tier chests and planebent Skeeri broods.
// All positions and clues derive from the room ID; no call consumes the main puzzle RNG.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.RuinHiddenSecrets=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  const placement=typeof module==='object'&&module.exports?require('./ruin-placement-clearance.js'):root.RuinPlacementClearance; // Shared late/early fixture checks.
  const MAP_ID='map_i_dev_random_ruin'; // Same area as the live shaft rooms and their projectile/fire registries.
  const BROOD_BLOCK_SIZE=.82; // Native Find the Blocks cube height/width; the tall stone doubles only its height.
  const BROOD_WALL_MARGIN=1.25; // Minimum center-to-room-edge distance leaves space for a player behind a stone.
  const BROOD_PUSH_STEP=.5; // Shared with the native sliding-block registration.
  const BROOD_PUSH_RADIUS=BROOD_BLOCK_SIZE*.5-.035; // Matches the native push sweep.
  const BROOD_PLAYER_RADIUS=.28; // Native ruin body radius; used to validate the actual standing approach.
  const BROOD_PUSH_REACH=.72; // Center-to-center push stance, leaving .31u face gap within the .36u manual reach.
  const SAFE_CHALLENGES=new Set(['pressurePlate','timedMelody','melodyEcho','ceilingRailTargets','dungeonFire','cavePressurePlate']);
  const hash=value=>{let h=2166136261;for(const ch of String(value))h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;return h;};
  const unit=value=>hash(value)/4294967296; // Independent deterministic roll for each placement decision.
  const nearFloor=(getPlayerY,y)=>Math.abs(Number(getPlayerY?.())-y)<0.9;
  function planForRoom(room,seed,theme,forceBrood=false){
    // Mandatory fallback has no chest puzzle and may use smaller, flat goal rooms.
    if(forceBrood){
      if(!room||room.w<6||room.d<6||!(room.kind==='brazier-chamber'||room.kind==='challenge-room'&&SAFE_CHALLENGES.has(room.challenge)))return null;
      const id=String(seed)+':'+String(room.id);
      return {id:'secret-brood-'+room.id,roomId:String(room.id),theme:theme||'hronal',
        corner:hash(id+':corner')%4,kind:null,trigger:null,suspension:null,tier:1,babies:1+hash(id+':babies')%3};
    }
    if(!room||room.kind!=='challenge-room'||room.w<12||room.d<12||!SAFE_CHALLENGES.has(room.challenge))return null;
    const id=String(seed)+':'+String(room.id);
    const kindRoll=unit(id+':kind'),nestRoll=unit(id+':nest');
    if(kindRoll>=.38&&nestRoll>=.16)return null;
    const kinds=['pillar','closet','suspended'];
    const kind=kindRoll<.38?kinds[hash(id+':style')%kinds.length]:null;
    if(kind==='closet'&&(room.w<14||room.d<14))return null; // A main puzzle's central footprint must be clear of the optional alcove trigger.
    return {id:'secret-'+room.id,roomId:String(room.id),theme:theme||'hronal',
      corner:hash(id+':corner')%4,kind,trigger:['projectile','fire','melody'][hash(id+':trigger')%3],
      suspension:hash(id+':cover')%2?'ice':'net',tier:unit(id+':tier')<.77?1:2,
      babies:nestRoll<.16?1+hash(id+':babies')%3:0};
  }
  function create(options={}){
    const {room,seed,theme,parent,THREE,getPlayerPosition,getPlayerY,addControl,removeControl}=options;
    const spec=planForRoom(room,seed,theme,options.forceBrood===true);
    if(!spec||!parent||!THREE?.Group)return null;
    if(options.allowBrood===false){ // Large ruins use a bounded number of GPU-heavy individual flying rigs.
      spec.babies=0;
      if(!spec.kind)return null; // A nest-only roll is empty once the brood budget is exhausted.
    }
    const chests=root.DevRandomRuinDungeonChests; // Canonical chest locks, world-save open flags and loot ownership.
    const DS=options.DynamicSurfaces||root.DynamicSurfaces; // Ordinary room collision, not a new pathing layer.
    const bus=root.DevRandomRuinSimplePuzzles; // Canonical swept projectile intersections and target hum.
    const fire=root.DungeonFire; // Lit torch melee and flaming projectile contact share this one receiver.
    const area=options.mapId||MAP_ID; // Scope collision and ignition to the owning ruin.
    const floor=Number(room.y)||0; // The real stone floor anchors every bonus switch, chest, cover and hatchling plinth.
    const supportedSite=(corner,dx,dz,radius=.22,margin=.55)=>{
      const left=(corner&1)===0,top=(corner&2)===0;
      const x=(left?room.x:room.x+room.w)+(left?dx:-dx);
      const z=(top?room.z:room.z+room.d)+(top?dz:-dz);
      if(x<room.x+margin||x>room.x+room.w-margin||z<room.z+margin||z>room.z+room.d-margin)return false;
      const sample=DS?.sampleSupport?.(x,z,{minY:floor-.16,maxY:floor+.16,pad:.025});
      if(typeof DS?.sampleSupport==='function'&&(!sample||Math.abs(Number(sample.y)-floor)>.12))return false;
      return root.DevRandomRuinTileOccupancy?.solidAt?.(x,z,radius,floor)!==true;
    }; // Existing physical support and collision, not visual mesh height, decide whether a reward puzzle can spawn.
    const requiredSites=spec.kind==='closet'
      ?[[1.55,1.55],[2.6,2.55],[3.3,1.95],[4.6,3.4]]
      :spec.kind==='suspended'?[[1.55,1.55],[2.6,2.55],[2.50,2.35]]
      :[[1.55,1.55],[2.6,2.55]];
    let chosenCorner=-1; // Try all four authored corner orientations before giving up rather than leaving a floating plate.
    for(let offset=0;offset<4;offset++){
      const corner=(spec.corner+offset)%4;
      if(requiredSites.every(([x,z])=>supportedSite(corner,x,z))){chosenCorner=corner;break;}
    }
    if(spec.kind&&chosenCorner<0)return null;
    if(chosenCorner>=0)spec.corner=chosenCorner;
    // Validate a specific two-stone staircase, not just a collection of empty spawn points.
    const worldAt=(corner,dx,dz)=>({x:(corner&1)===0?room.x+dx:room.x+room.w-dx,
      z:(corner&2)===0?room.z+dz:room.z+room.d-dz}); // Shared reflected local lattice for homes, paths and diagnostics.
    const broodVolume=(corner,start,maxX)=>{
      const a=worldAt(corner,.23,.675),b=worldAt(corner,maxX+1.02,start+1.02);
      return {minX:Math.min(a.x,b.x),maxX:Math.max(a.x,b.x),minZ:Math.min(a.z,b.z),maxZ:Math.max(a.z,b.z),
        minY:floor,maxY:floor+2.2};
    }; // Conservative reservation preserves all push approaches, the launch floor and the plinth for later furniture.
    const courseClear=(corner,homes,routes,memo)=>{
      const positions=homes.map(p=>p.slice()); // Mutated only during generation to check the other stone at its current simulated location.
      const clear=(x,z,radius,height)=>{
        const key=[x.toFixed(4),z.toFixed(4),radius,height].join(',');
        if(memo.has(key))return memo.get(key);
        const p=worldAt(corner,x,z);
        const ok=[[0,0],[-radius,-radius],[-radius,radius],[radius,-radius],[radius,radius]]
          .every(([dx,dz])=>supportedSite(corner,x+dx,z+dz,0,.08))
          &&supportedSite(corner,x,z,radius,.08)
          &&!DS?.blockerAt?.(p.x,p.z,{radius,actorHeight:height,y:floor,worldY:floor+.1})
          &&!root.DevRandomRuin?.shaftBodyBlocksAtFeet?.(p.x,p.z,radius,floor);
        memo.set(key,ok);return ok;
      };
      const overlapsStone=(x,z,radius,other)=>Math.abs(x-other[0])<radius+BROOD_BLOCK_SIZE*.5
        &&Math.abs(z-other[1])<radius+BROOD_BLOCK_SIZE*.5; // Same square footprint as the native push-block collision.
      for(const [index,[x,z]] of homes.entries()){
        // The closest wall-facing approach must be usable at spawn, even if the optimal solution doesn't use that face.
        const wallFaces=[[x,-1,0],[room.w-x,1,0],[z,0,-1],[room.d-z,0,1]].sort((a,b)=>a[0]-b[0]);
        const [,sx,sz]=wallFaces[0],px=x+sx*BROOD_PUSH_REACH,pz=z+sz*BROOD_PUSH_REACH;
        if(!clear(px,pz,BROOD_PLAYER_RADIUS,1.25)||overlapsStone(px,pz,BROOD_PLAYER_RADIUS,homes[1-index]))return false;
      }
      for(const [index,route] of routes.entries()){
        const height=BROOD_BLOCK_SIZE*(index+1),other=positions[1-index]; // The short stone is assembled first, then the tall stone.
        if(!clear(...positions[index],BROOD_PUSH_RADIUS,height))return false;
        for(const [tx,tz] of route){
          let [x,z]=positions[index];
          const dx=Math.sign(tx-x)*BROOD_PUSH_STEP,dz=Math.sign(tz-z)*BROOD_PUSH_STEP;
          if(dx&&dz)return false; // Only native cardinal pushes are legal.
          const steps=Math.round((Math.abs(tx-x)+Math.abs(tz-z))/BROOD_PUSH_STEP);
          for(let step=0;step<steps;step++){
            const px=x-Math.sign(dx)*BROOD_PUSH_REACH,pz=z-Math.sign(dz)*BROOD_PUSH_REACH;
            if(!clear(px,pz,BROOD_PLAYER_RADIUS,1.25)||overlapsStone(px,pz,BROOD_PLAYER_RADIUS,other))return false;
            for(let i=1;i<=3;i++){ // Native .18u sweep subdivides each half-tile slide into three probes.
              const nx=x+dx*i/3,nz=z+dz*i/3;
              if(!clear(nx,nz,BROOD_PUSH_RADIUS,height)||overlapsStone(nx,nz,BROOD_PUSH_RADIUS,other))return false;
            }
            x+=dx;z+=dz;
          }
          positions[index]=[x,z];
        }
      }
      return clear(1.25,3.35,BROOD_PLAYER_RADIUS,1.25); // Open floor to launch onto the completed short stone.
    };
    let broodCorner=-1,broodHomes=null,broodRoutes=null,broodReservation=null; // Generation-only course and mobile diagnostics.
    if(spec.babies>0){
      let placementClear=null; // Lazily snapshot the story only once, after a supported plinth is found.
      for(let offset=0;offset<4;offset++){
        const corner=((spec.corner^3)+offset)%4;
        if(spec.kind&&(corner&1)===(spec.corner&1))continue; // Keep the course away from the cache's side.
        const fits=[[1.75,1.2],[.675,.675],[2.825,.675],[.675,1.725],[2.825,1.725],[1.75,2.3]]
          .every(([dx,dz])=>supportedSite(corner,dx,dz));
        if(!fits)continue;
        const farMax=2.25+BROOD_PUSH_STEP*Math.floor((room.d-4)/BROOD_PUSH_STEP); // Retain at least 1.75u behind the distant stone.
        if(farMax<4.25)continue;
        const placementRoot=options.placementRoot||(parent.parent?.isScene?parent.parent:parent);
        placementClear??=placement?.reservations?.(placementRoot,THREE,[],{bounds:room});
        // Vary longitudinal homes by room/seed and try shorter courses when a brazier or other fixture obstructs the ideal.
        const farChoices=Array.from(new Set([farMax-.5*(hash(seed+':'+room.id+':brood-depth')%3),farMax,farMax-1,farMax-2,4.25]))
          .filter(v=>v>=4.25);
        const memo=new Map(); // Support and static blocker probes are shared across all courses for this corner.
        const wideSpread=Math.max(1.5,Math.min(4,Math.floor((room.w-4.5)*2)/2)); // Use more of a wide room when its fixtures permit.
        const spreads=[...new Set([wideSpread,2.5,1.5,1,0])];
        for(const far of farChoices){
          for(const spread of spreads){
            const shortX=1.25+Math.min(1.5,Math.floor(spread*.5*2)/2),tallX=2.25+spread;
            if(tallX>room.w-BROOD_WALL_MARGIN)continue;
            const near=Math.max(2.25,Math.min(far-2,2.25+BROOD_PUSH_STEP*Math.floor((far-2.25)*.45/BROOD_PUSH_STEP)));
            const homes=[[shortX,near],[tallX,far]];
            const routes=[[[1.25,near],[1.25,2.25]],[[2.25,far],[2.25,2.25]]]; // Final .82/1.64/2.2u staircase uses the proven 1u and 1.05u jump spacing.
            const volume=broodVolume(corner,far,tallX);
            if(placementClear?.box(volume)===false||!courseClear(corner,homes,routes,memo))continue;
            broodCorner=corner;broodHomes=homes;broodRoutes=routes;broodReservation=volume;break;
          }
          if(broodHomes)break;
        }
        if(broodHomes)break;
      }
      if(broodCorner<0)spec.babies=0;
    }
    if(!spec.kind&&!spec.babies)return null;
    const group=new THREE.Group();
    group.name='ruin-hidden-discoveries-'+room.id;parent.add(group);
    if(broodReservation)group.userData.ruinPlacementReservations=[broodReservation]; // Geometry-independent reservation also covers empty space needed for pushing.
    const left=(spec.corner&1)===0,top=(spec.corner&2)===0;
    const sx=left?1:-1,sz=top?1:-1;
    const edgeX=left?room.x:room.x+room.w,edgeZ=top?room.z:room.z+room.d;
    const at=(dx,dz)=>({x:edgeX+sx*dx,z:edgeZ+sz*dz});
    const center=at(1.55,1.55),mouth=at(3.3,1.95);
    const stoneFinish=(color,filled=true,opacity=1)=>{
      const finish=root.ProceduralFurniture?.makePartMaterial?.({
        materialTexture:'carved_smooth.png',materialLighting:'unlit',
        materialFillEnabled:filled,materialFillColor:filled?color:null,
        materialFillMode:filled?'always':'never',color,
        surfaceOpacity:opacity,textureTransparent:opacity<1,
      }); // Reuse V50's authored stone texture and its actual color-fill workflow, not flat basic-material boxes.
      return finish||new THREE.MeshBasicMaterial({
        color,transparent:opacity<1,opacity,depthWrite:opacity>=1,
      }); // Headless fixture fallback: production has the real furniture texture factory.
    };
    const mat=stoneFinish('#777267',false); // Main room masonry and puzzle plinths use untouched carved_smooth.png.
    const dark=stoneFinish('#4d3831'); // Native V50 door slab tint on the same carved-stone texture.
    const accent=stoneFinish('#b08d57'); // The main treasure/glyph mechanisms' bronze-coloured stone.
    const ice=stoneFinish('#bcecff',true,.72); // Texture-backed translucent fallback if the authored ice growth system is absent.
    const materials=[mat,dark,accent,ice]; // Only these per-secret authored finishes belong to the optional room puzzle.
    const colliders=[]; // Shared volume records for the movement and dynamic-surface queries.
    const surfaces=[]; // Pressure-plate support is removed independently of the solid props.
    const removeFootprints=root.AreaFootprintBlockers?.register?.(spec.id,{
      area,
      blocksBox:(x,z,half,worldY)=>{
        const probeY=worldY??getPlayerY?.()??NaN; // Walking uses ground support. Projectiles pass their actual height.
        for(const record of colliders){
          const {bounds,minY,maxY}=record; // Skip distant props before reading their animated state.
          if(x+half>bounds.minX&&x-half<bounds.maxX&&z+half>bounds.minZ&&z-half<bounds.maxZ
            &&probeY+half>=minY&&(record.id.endsWith(':brood-plinth')?probeY<maxY-.04:probeY-half<maxY)&&record.enabled())return true;
        }
        return false;
      },
    });
    const controls=[]; // Interactions participate in the existing ruin resolver and its teardown.
    const links=[]; // Projectile and fire target disposers, tied to this room's lifetime.
    const art=[]; // Asynchronously loaded baby rigs and audio emitters that have their own dispose().
    const rec={...spec,group,unlocked:!spec.kind,linked:false,disposed:false,discovered:false,
      gateProgress:0,chest:null,nest:null,targets:[],fireId:null,melody:null,notes:[],
      x:center.x,z:center.z,y:floor};
    const box=(name,w,h,d,x,y,z,material=mat)=>{
      const mesh=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),material);
      mesh.name=name;mesh.position.set(x,y,z);
      mesh.userData.devRuinFootprintIgnore=true;
      mesh.userData.ruinSecretTexturedStone=true; // Pixel Probe/scene inspection can distinguish authored PNG stone from geometry-only placeholders.
      group.add(mesh);
      const initialGeometry=mesh.geometry; // Dispose a replaced primitive if the shared surface mapper rebuilds its UV mesh.
      root.HobunjiSurfaceStretchUV?.mapMesh?.(mesh,{
        label:'ruin-side-treasure-stone',maxPatchWorldSize:6,
      }); // Match the main puzzle's connected-face UV mapping even on tall columns and narrow gates.
      if(mesh.geometry!==initialGeometry)initialGeometry.dispose?.();
      return mesh;
    };
    const registerControl=control=>{if(!control)return;addControl?.(control);controls.push(control);};
    function blocker(name,x,z,w,d,height,enabled=()=>true){
      const record={
        id:rec.id+':'+name,scope:'ruin-hidden-secrets',
        bounds:{minX:x-w/2,maxX:x+w/2,minZ:z-d/2,maxZ:z+d/2},
        minY:floor,maxY:floor+height,
        enabled:()=>!rec.disposed&&enabled(),
        blocksAt:(_x,_z,actorHeight,_record,radius,query)=>{
          const y=query?.worldY??query?.y??query?.floorY??getPlayerY?.(); // Dynamic queries can include the pusher's height.
          return Number.isFinite(y)&&y+Math.max(actorHeight,radius)>=floor&&(name==='brood-plinth'?y<floor+height-.04:y-radius<floor+height);
        },
      };
      DS?.registerBlocker?.(record);
      colliders.push(record);
    }
    function unlock(){
      if(rec.unlocked||rec.disposed)return false;
      rec.unlocked=true;
      if(rec.chest)rec.chest.secretRevealed=true;
      if(rec.kind!=='closet')rec.gateProgress=1; // Freestanding mechanisms reveal a grounded chest immediately; only a real stone door animates.
      if(rec.kind==='suspended'&&rec.cover)rec.cover.visible=false; // Grounded cage or ice cover breaks open without suspending the reward.
      root.RuinInteractionAudio?.mechanism?.(rec.gate||rec.cover||rec.group,{size:2});
      options.onStateChange?.();
      return true; // Do not touch wing objective/gate state: this is always optional.
    }
    function chestAt(x,z,y){
      if(!chests?.create)return null;
      const chest=chests.create({id:rec.id+':chest',parent:group,x,z,y,tier:spec.tier,theme:spec.theme,secret:true});
      if(chest){
        rec.chest=chest;
        chest.group.userData.devRuinFootprintManaged=true; // The chest keeps one stable body collider while its lid opens.
        blocker('chest',x,z,.8,.54,.42);
        const control=chest.control;
        control.available=()=>!rec.disposed&&!chest.opened&&rec.unlocked&&rec.gateProgress>=.98&&nearFloor(getPlayerY,floor);
        control.floorY=floor;
        registerControl(control);
      }
      return chest;
    }
    function targetAt(x,y,z,onHit){
      const targetMesh=box('secret-projectile-target-'+rec.id,.35,.42,.24,x,y,z,accent);
      targetMesh.userData.ruinProjectileTarget=true;
      const signal=root.FurniturePatternSurfaces?.attachStoneSignal?.(targetMesh,{
        face:'front',width:.32,height:.36,idleColor:'#a18b68',activeColor:'#8fffbd'
      });
      const target={id:rec.id+':target:'+rec.targets.length,object:targetMesh,hitMesh:targetMesh,active:false,
        hittable:()=>!rec.disposed&&!rec.unlocked&&nearFloor(getPlayerY,floor),
        onHit:()=>{if(rec.disposed||rec.unlocked)return;target.active=true;signal?.setActive(true);onHit();}};
      rec.targets.push(target);
      return target;
    }
    function fireAt(x,z,source){
      const sourceBase=box('secret-lit-brazier-base-'+rec.id,.66,.42,.66,source.x,floor+.21,source.z);
      box('secret-lit-brazier-bowl-'+rec.id,.70,.18,.70,source.x,floor+.51,source.z,dark);
      const flame=new THREE.Group(); // Same authored campfire particles as the main ruin fire challenge.
      flame.position.set(source.x,floor+.61,source.z);group.add(flame);
      const contact=new THREE.Mesh(new THREE.BoxGeometry(.72,.94,.72),new THREE.MeshBasicMaterial({visible:false}));
      contact.name='Secret alcove fire source';
      contact.position.set(0,.33,0);contact.userData.fireHazard=true;
      contact.userData.devRuinFootprintIgnore=true;sourceBase.add(contact);
      rec.ignitionSource=source; // Pixel Probe reports the available flame's coordinates.
      rec.sourceFlame=root.PersistentGroundFire?.attachCampfireFlame?.(flame,{scale:.9,rateScale:.8,kanthicPuzzleBrazier:true})||null;
      blocker('fire-source',source.x,source.z,.70,.70,.60);
      blocker('brazier',x,z,.82,.82,.90);
      box('secret-brazier-grounded-base-'+rec.id,.82,.54,.82,x,floor+.27,z);
      const vessel=box('secret-unlit-brazier-'+rec.id,.6,.32,.6,x,floor+.69,z,accent);
      const ember=box('secret-brazier-ember-'+rec.id,.4,.08,.4,x,floor+.89,z,dark);
      rec.fireVessel=vessel;rec.ember=ember;
      rec.fireRecord={id:rec.id+':fire',object:vessel,active:true,
        isActive:()=>!rec.disposed&&!rec.unlocked&&nearFloor(getPlayerY,floor),
        onBurn:()=>{if(!rec.fireRecord.isActive())return false;ember.material=accent;unlock();return true;}};
      rec.firePoint={x,z}; // PersistentGroundFire supplies flask and placed-fire overlap.
    }
    function melodyAt(x,z,onSolved){
      const composer=root.PuzzleCaveMelody;
      if(!composer?.generate||!composer?.createSession)return false;
      const plate=new THREE.Mesh(new THREE.CylinderGeometry(.46,.46,.14,32),mat);
      plate.name='secret-Haouun-melody-pressure-stone-'+rec.id;
      plate.position.set(x,floor+.07,z);
      plate.userData.devRuinFootprintIgnore=true;group.add(plate);
      const support=DS?.pressurePlateSurface?.(plate,{
        id:rec.id+':plate',scope:options.scope||options.mapId||MAP_ID,plateArea:options.mapId||MAP_ID,
      }); // Supports the stone in either the native ruin or a stacked wing.
      if(support){DS.registerSurface(support);surfaces.push(support.id);}
      rec.plate=plate;rec.platePoint={x,z}; // Same one-tile grounded circular trigger as the main timed melody puzzles.
      rec.plateSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(plate,{
        width:.12,height:.12,idleColor:'#e5aa55',activeColor:'#65ffaf'
      })||null;
      rec.plateArt=root.PuzzleCavePlateArt?.decorate?.(THREE,plate,{
        radius:.46,thickness:.14,toward:{x:0,z:1}
      })||null; // Shared Hao'uun inscription, not a tiny floating unmarked plate.
      const song=composer.generate(rec.id+':melody',{difficulty:composer.ruinDifficulty?.(options.ruinTier)??3});
      rec.notes=song.notes.map(note=>note.index);
      const glyphs=root.RuinMelodyGlyphDecal?.create?.({
        root:group,plate:{x,y:floor,z},notes:rec.notes,backingMode:'carved',
        bounds:{minX:room.x,maxX:room.x+room.w,minZ:room.z,maxZ:room.z+room.d},
        sampleSupport:(px,pz)=>{const sample=DS?.sampleSupport?.(px,pz,{minY:floor-.5,maxY:floor+.5,pad:.02});
          return typeof DS?.sampleSupport==='function'?sample||null:{y:floor};},seed:hash(rec.id+':melody-art') // Only actual supported room floor may hold a clue.
      });
      if(glyphs)art.push(glyphs);
      rec.glyphs=glyphs;rec.scoreComposer=composer; // Scratchbone notes are hidden until the almost invisible floor stone is stepped on.
      rec.melody=composer.createSession(song,{
        lookaheadMs:root.AudioSystem?.metronomeLookaheadMs||0,
        clockMs:root.AudioSystem?.metronomeLookaheadMs?()=>root.performance?.now?.()??Date.now():undefined,
        onStop:()=>{root.RuinInteractionAudio?.metronomeStop?.();root.MusicMinigame?.clearPuzzleBeatClock?.();},
        onBeat:beat=>{if(beat.absoluteBeat===0)root.MusicMinigame?.setPuzzleBeatClock?.(song.bpm,beat.whenMs);root.RuinInteractionAudio?.metronomeTick?.(beat);},
        onNote:note=>root.RuinInteractionAudio?.melodyPercussionTick?.(note),
        onSolved
      });
      rec.melodyListener=event=>{
        if(rec.disposed||rec.unlocked||event?.detail?.area!==(options.mapId||MAP_ID))return;
        const player=getPlayerPosition?.();
        if(!player||!nearFloor(getPlayerY,floor)
          ||Math.hypot(player.x-rec.platePoint.x,player.z-rec.platePoint.z)>.48)return; // Other hidden plates in the same ruin never hear this performance.
        rec.melody?.note?.(event.detail.noteIndex,event.detail.pressedAtMs);
      };
      root.addEventListener?.('hobunji-kurraya-puzzle-note',rec.melodyListener);
      return true;
    }
    if(spec.kind==='pillar'){
      const pillar=at(2.6,2.55);
      box('secret-sightline-pillar-'+rec.id,.85,2.55,.85,pillar.x,floor+1.275,pillar.z);
      blocker('pillar',pillar.x,pillar.z,.85,.85,2.55);
      chestAt(center.x,center.z,floor);
      targetAt(pillar.x+sx*.44,floor+1.28,pillar.z+sz*.44,unlock); // The hidden target is built onto the stone pillar's room-facing corner.
      rec.gateProgress=0; // The loot is optional but must still be earned with the shared projectile mechanism.
    }else if(spec.kind==='closet'){
      // L-shaped partition occupies existing floor cells: no new doorway, dead tile, or
      // exterior mesh leak. Its only opening faces the room and has an actual blocker.
      const xWall=edgeX+sx*3.3,zWall=edgeZ+sz*3.3;
      const wallZ1=edgeZ+sz*.765,wallZ2=edgeZ+sz*2.85; // The first wall meets the room perimeter.
      const wallX=edgeX+sx*1.70; // Close the seam between the back wall and the room perimeter.
      for(const [name,x,z,w,d] of [
        ['narrow-wall-a',xWall,wallZ1,.2,1.53],
        ['narrow-wall-b',xWall,wallZ2,.2,.7],
        ['back-wall',wallX,zWall,3.4,.2]
      ]){
        box(rec.id+':'+name,w,2.8,d,x,floor+1.4,z);
        blocker(name,x,z,w,d,2.8);
      }
      const gate=box('secret-closet-stone-door-'+rec.id,.21,2.8,1.2,mouth.x,floor+1.4,mouth.z,dark);
      blocker('gate',mouth.x,mouth.z,.21,1.2,2.8,()=>rec.gateProgress<.92);
      rec.gate=gate;rec.gateY=gate.position.y;
      chestAt(center.x,center.z,floor);
      const switchAt=at(4.6,3.4);
      let source=null; // A fire clue must require exploring the room, not just turning around at the switch.
      if(spec.trigger==='fire'){
        const minDistance=Math.max(5,Math.min(room.w,room.d)*.4); // Scale the minimum with the room, measured center to center.
        const placementRoot=options.placementRoot||(parent.parent?.isScene?parent.parent:parent);
        const clear=placement?.reservations?.(placementRoot,THREE,[],{bounds:room}); // Include the existing challenge, the cache and the reserved brood course.
        const candidates=[]; // Coarse interior grid; no per-frame search or shared RNG consumption.
        for(let dz=1.5;dz<=room.d-1.5;dz+=2)for(let dx=1.5;dx<=room.w-1.5;dx+=2){
          const point=at(dx,dz),distance=Math.hypot(point.x-switchAt.x,point.z-switchAt.z);
          if(distance>=minDistance)candidates.push({dx,dz,point,distance});
        }
        candidates.sort((a,b)=>b.distance-a.distance||hash(rec.id+':fire:'+a.dx+':'+a.dz)-hash(rec.id+':fire:'+b.dx+':'+b.dz));
        for(const {dx,dz,point} of candidates){
          if(broodReservation&&point.x+.8>broodReservation.minX&&point.x-.8<broodReservation.maxX&&point.z+.8>broodReservation.minZ&&point.z-.8<broodReservation.maxZ)continue;
          if(clear?.(point.x,point.z,floor,.8,1.15)===false)continue;
          if(![[0,0],[-.65,0],[.65,0],[0,-.65],[0,.65]].every(([x,z])=>supportedSite(spec.corner,dx+x,dz+z)))continue;
          if(DS?.blockerAt?.(point.x,point.z,{radius:.8,actorHeight:1.15,y:floor,worldY:floor+.1}))continue;
          group.userData.ruinPlacementReservations??=[];
          group.userData.ruinPlacementReservations.push({minX:point.x-.8,maxX:point.x+.8,minZ:point.z-.8,maxZ:point.z+.8,minY:floor,maxY:floor+1.15}); // Later room furniture must leave the ignition approach open.
          source=point;break;
        }
      }
      if(source)fireAt(switchAt.x,switchAt.z,source);
      else if(spec.trigger!=='melody'||!melodyAt(switchAt.x,switchAt.z,unlock)){
        rec.trigger='projectile';
        targetAt(switchAt.x,floor+1.5,switchAt.z,unlock);
      }
    }else if(spec.kind==='suspended'){
      chestAt(center.x,center.z,floor);
      box('secret-clasp-grounded-plinth-'+rec.id,.65,.9,.65,center.x+sx*.95,floor+.45,center.z+sz*.35);
      rec.cover=new THREE.Group(); // The reward sits on its real floor; only the visible enclosing cover is destroyed on solve.
      rec.cover.name='secret-grounded-'+spec.suspension+'-cover-'+rec.id;
      group.add(rec.cover);
      if(spec.suspension==='ice'){
        const iceSeed=box('secret-ice-growth-seed-'+rec.id,1.3,1.75,1.3,center.x,floor+.875,center.z,ice);
        group.remove(iceSeed);rec.cover.add(iceSeed); // Fallback remains a carved-textured icy solid attached to the removable cover.
        const placement=root.DungeonDoorIceCoverage?.create?.({
          door:iceSeed,parent:rec.cover,groundY:floor,seed:rec.id+':ice-cover',
        }); // Same Furniture Author stalagmite coverage as Tothal dungeon doors, not a translucent rectangular placeholder.
        if(placement?.iceLayer){
          iceSeed.visible=false; // Real authored ice alone forms the cover; the physical chest remains available after it breaks.
          rec.icePlacement=placement;
        }
      }else{
        rec.cover.position.set(center.x,floor+1.75,center.z); // Its entire net descends to the same real floor as the chest.
        const coverStone=(name,w,h,d,dx,dy,dz,material=mat)=>{
          const stone=box(name,w,h,d,center.x+dx,floor+1.75+dy,center.z+dz,material);
          group.remove(stone);rec.cover.add(stone);
          stone.position.set(dx,dy,dz); // Reparent from world space to the net's shared local support frame.
          return stone;
        }; // Stone props use the same PNG and UV pipeline as the main dungeon's pillars and gates.
        for(const dx of [-.65,.65])for(const dz of [-.65,.65])
          coverStone('secret-net-grounded-column-'+rec.id,.15,1.75,.15,dx,-.875,dz);
        for(const dz of [-.65,.65])
          coverStone('secret-net-top-crossbeam-'+rec.id,1.45,.14,.14,0,-.035,dz,dark);
        const netSkin=root.DungeonRopeArt?.createNetFrustum?.(1.36,1.36,1.75,1); // Straight-sided rope_long.png net fully encloses the ground-level chest; hanging nets retain their original taper.
        if(netSkin){
          netSkin.name='secret-rope-long-net-cover-'+rec.id;
          netSkin.userData.devRuinFootprintIgnore=true;
          rec.cover.add(netSkin);
          rec.netSkin=netSkin; // The real rope_long.png atlas hangs from four solid carved-stone columns.
        } // Without the sprite module, the supported stone enclosure remains visible, never a floating bare net.
      }
      blocker('cache-cover',center.x,center.z,1.3,1.3,1.75,()=>!rec.unlocked);
      // A visible ice/net enclosure also physically blocks approach until the shared projectile clasp is struck.
      targetAt(center.x+sx*.95,floor+1.11,center.z+sz*.35,unlock); // Clasp rests on the stone plinth, not unsupported air.
    }
    const cameraForBrood=()=>root.DevRandomRuinInteractions?.activeCamera?.()
      ||root.Combat?.deps?.getActiveCamera?.()||null; // Shared camera for the entire active-room hatchling rig update.
    if(spec.babies){
      // A separate opposite corner shelf preserves the chest's hidden sightline and does
      // not overlap the main objective. These are real planebent flying rigs, not eggs.
      const bx=(broodCorner&1)===0?room.x+1.75:room.x+room.w-1.75;
      const bz=(broodCorner&2)===0?room.z+1.2:room.z+room.d-1.2;
      const palette=options.skeeriPalette||root.SkeeriRuins?.dungeonPalette?.(spec.theme,seed)
        ||root.SkeeriRuins?.paletteFor?.(spec.theme,String(Number(seed)>>>0)+':dungeon-skeeri'); // Shared by every size and egg in this dungeon.
      const shelf=box('secret-skeeri-grounded-plinth-'+rec.id,2.15,2.2,1.05,bx,floor+1.1,bz);
      blocker('brood-plinth',bx,bz,2.15,1.05,2.2); // A real solid column under the nest, not a floating slab in a narrow corner.
      const shelfY=floor+2.2; // Physical landing shared by interaction and the climb system.
      const shelfBounds={minX:bx-1.075,maxX:bx+1.075,minZ:bz-.525,maxZ:bz+.525};
      const shelfId=rec.id+':brood-surface';
      DS?.registerSurface?.({id:shelfId,scope:'ruin-brood-climb',bounds:shelfBounds,topY:shelfY,priority:8,noClimb:true});
      surfaces.push(shelfId);
      const broodBounds={minX:room.x+BROOD_WALL_MARGIN,maxX:room.x+room.w-BROOD_WALL_MARGIN,minZ:room.z+BROOD_WALL_MARGIN,maxZ:room.z+room.d-BROOD_WALL_MARGIN}; // Native push runtime keeps a usable approach at every perimeter.
      rec.broodBlocks=[];
      for(const [index,height] of [BROOD_BLOCK_SIZE,2*BROOD_BLOCK_SIZE].entries()){
        const [dx,dz]=broodHomes[index]; // Reflect the separately validated home positions into world coordinates.
        const homeX=(broodCorner&1)===0?room.x+dx:room.x+room.w-dx;
        const homeZ=(broodCorner&2)===0?room.z+dz:room.z+room.d-dz;
        const block=box('secret-skeeri-push-block-'+rec.id+'-'+index,BROOD_BLOCK_SIZE,height,BROOD_BLOCK_SIZE,homeX,floor+height*.5,homeZ);
        block.userData.pushable=true;block.userData.broodStep=true;
        block.userData.broodPushBounds=broodBounds; // Only these nest stones get the room-edge restriction.
        const blockId=rec.id+':brood-block-surface-'+index;
        const half=BROOD_BLOCK_SIZE*.5; // The live top follows the native slide; collision uses the same mesh dimensions.
        DS?.registerSurface?.({id:blockId,scope:'ruin-brood-climb',priority:8,topY:floor+height,noClimb:true,jumpStepBoost:1.22, // Standard .82 rise needs apex clearance in the discrete jump solver.
          bounds:()=>({minX:block.position.x-half,maxX:block.position.x+half,minZ:block.position.z-half,maxZ:block.position.z+half})});
        surfaces.push(blockId);
        const registered=root.DevRandomRuin?.registerLabPushBlock?.(block,BROOD_PUSH_STEP)===true;
        if(!registered&&root.DevRandomRuin?.registerLabPushBlock)root.__farmLog?.('[ruin-secrets] Skeeri push block registration failed: '+blockId,'warn');
        rec.broodBlocks.push({block,height,registered,homeX:block.position.x,homeZ:block.position.z}); // Home coordinates also drive the recovery prompt and mobile diagnostics.
      }
      rec.broodBlock=rec.broodBlocks[0].block; // Retain the original mobile diagnostic field for older probes.
      rec.broodBlockRegistered=rec.broodBlocks[0].registered;
      const resetReach=1; // Local recovery remains reachable even when the trapped player's camera is inside a stone.
      const displaced=b=>Math.abs(b.block.position.x-b.homeX)>.001||Math.abs(b.block.position.z-b.homeZ)>.001;
      const resetDistance=()=>{
        const p=getPlayerPosition?.(),y=getPlayerY?.(),actor=root.Combat?.deps?.player;
        if(rec.disposed||!p||!Number.isFinite(p.x)||!Number.isFinite(p.z)||!Number.isFinite(y)||Math.abs(y-floor)>.18
          ||actor?.climbing||actor?.onClimbSurface||actor?._freeJump?.phase==='air')return Infinity;
        if(root.GridTileAccessors?.getCurrentArea?.()&&root.GridTileAccessors.getCurrentArea()!==area)return Infinity;
        if(p.x<room.x||p.x>room.x+room.w||p.z<room.z||p.z>room.z+room.d)return Infinity;
        const distance=(minX,maxX,minZ,maxZ)=>Math.hypot(Math.max(minX-p.x,0,p.x-maxX),Math.max(minZ-p.z,0,p.z-maxZ)); // Tiny scalar AABB checks, no scene traversal.
        let best=distance(shelfBounds.minX,shelfBounds.maxX,shelfBounds.minZ,shelfBounds.maxZ);
        for(const b of rec.broodBlocks){
          if(!displaced(b))continue;
          const {x,z}=b.block.position,half=BROOD_BLOCK_SIZE*.5;
          best=Math.min(best,distance(x-half,x+half,z-half,z+half));
        }
        return best;
      };
      const canResetStones=()=>!rec.disposed&&!!root.DevRandomRuin?.resetBroodPushBlocks
        &&rec.broodBlocks.every(b=>b.registered)&&rec.broodBlocks.some(displaced)&&resetDistance()<=resetReach;
      registerControl({kind:'skeeriNestReset',object:shelf,label:'Reset Nest Stones',touchIcon:'↻',floorY:floor,range:resetReach,
        priority:-10,inputAction:'itemAction2',resetDistance,available:canResetStones,
        onPress:()=>canResetStones()&&root.DevRandomRuin.resetBroodPushBlocks(rec.broodBlocks.map(b=>b.block))}); // Explicit proximity recovery only; no auto-climb, weapon-action override or reward interaction.
      const nest=root.ProceduralFurniture?.buildFurnitureGroup?.('nest',0x756044)
        ||box('secret-skeeri-nest-'+rec.id,1.45,.14,.85,bx,floor+2.27,bz,accent);
      if(!nest.parent){nest.name='secret-skeeri-nest-'+rec.id;nest.position.set(bx,floor+2.19,bz);
        nest.scale.setScalar(.67);nest.userData.devRuinFootprintIgnore=true;group.add(nest);}
      const pickup={seed,roomId:String(room.id),count:spec.babies,theme:spec.theme,palette}; // One brood identity for every individual baby.
      const livestock=root.SkeeriLivestockRegistration;
      const remaining=livestock?.remainingBabies?.(pickup)??spec.babies;
      const canReachNest=()=>{ // Physical grounded feet and a real shelf are mandatory for the shared hold.
        if(rec.disposed||root.GridTileAccessors?.getCurrentArea?.()&&root.GridTileAccessors.getCurrentArea()!==area)return false;
        const p=getPlayerPosition?.(),y=getPlayerY?.();
        const actor=root.Combat?.deps?.player;
        if(actor?.climbing||actor?.onClimbSurface||actor?._freeJump?.phase==='air')return false;
        return !rec.disposed&&Number.isFinite(y)&&Math.abs(y-shelfY)<.18&&!!p
          &&p.x>=shelfBounds.minX-.08&&p.x<=shelfBounds.maxX+.08&&p.z>=shelfBounds.minZ-.08&&p.z<=shelfBounds.maxZ+.08;
      };
      rec.nest={x:bx,z:bz,worldX:bx,worldZ:bz,areaId:area,id:rec.id,palette,babies:spec.babies,
        loaded:0,shelf,nest,mesh:nest,anim:[],records:[],elapsed:0,remaining,liveBirth:true,
        itemKey:livestock?.BABY_ITEM||'fertileSkeeriEgg',speciesKey:'skeeri',available:canReachNest,
        acquire:next=>canReachNest()&&rec.nest.remaining===next+1&&livestock?.collectNestBaby?.({...pickup,expectedRemaining:next+1})?.ok===true,
        onCollected:()=>{rec.discovered=true;},
        removeContent:record=>{
          record.disposed=true; // The focused baby alone is removed, just like the Grehlr nest.
          const index=rec.nest.anim.indexOf(record);
          if(index>=0)rec.nest.anim.splice(index,1);
          record.rig?.dispose?.();
          rec.nest.loaded=rec.nest.records.length;
        }};
      const unregisterNest=root.DenNestSystem?.registerExternalNest?.(rec.nest);
      if(unregisterNest)links.push(unregisterNest);
      for(let i=0;i<remaining;i++){
        const identity=String(seed)+':'+room.id+':baby:'+i;
        Promise.resolve(root.SkeeriRuins?.createRig?.({skeeriPalette:palette})).then(rig=>{
          if(!rig?.root)return;
          if(rec.disposed){rig.dispose?.();return;}
          rig.root.scale.setScalar(.27+(hash(identity)%4)*.025);
          rig.root.scale.y*=Number(root.BARN_INCUBATOR_CONFIG?.visuals?.sleepScaleY)||.5; // Same resting baby flattening as the Grehlr nest.
          const offsets=[[0,-.10],[-.22,.10],[.22,.10]];
          rig.root.position.set(bx+offsets[i][0],floor+2.32,bz+offsets[i][1]);
          rig.root.rotation.y=(hash(identity+':yaw')%5-2)*.2;
          group.add(rig.root);
          const plane=rig.perched,canvas=plane?.material?.map?.image; // Baked opaque colored card, not its glow or rig helpers.
          if(plane&&canvas){
            plane.userData.nestContentAlphaCanvas=canvas;
            plane.userData.nestContentAlphaMirrorX=false;
          }
          const baby={id:identity,type:'baby',kind:'skeeri',buildStage:'ready',rig,root:rig.root,hitPlanes:plane&&canvas?[plane]:[],
            alphaReady:!!(plane&&canvas),baseY:rig.root.position.y,baseYaw:rig.root.rotation.y,
            phase:(hash(identity+':phase')%628)/100};
          rec.nest.records.push(baby);rec.nest.anim.push(baby);rec.nest.loaded++;
          const camera=cameraForBrood();
          if(camera?.getWorldPosition)rig.update?.(camera,'hatchling',rec.nest.elapsed);
        }).catch(error=>root.__farmLog?.('[ruin-secrets] Baby Skeeri rig: '+error.message,'warn'));
      }
    }
    rec.tick=dt=>{
      if(rec.disposed)return;
      const t=Math.min(.05,Math.max(0,Number(dt)||0));
      rec.sourceFlame?.update?.(t);
      if(rec.nest?.anim.length){
        rec.nest.elapsed+=t;
        const camera=cameraForBrood(); // One camera lookup per active-room tick, not one per hatchling.
        for(const baby of rec.nest.anim){
          baby.root.position.y=baby.baseY+.016*Math.sin(rec.nest.elapsed*2.4+baby.phase);
          baby.root.rotation.y=baby.baseYaw+.09*Math.sin(rec.nest.elapsed*1.1+baby.phase);
          if(camera?.getWorldPosition)baby.rig.update?.(camera,'hatchling',rec.nest.elapsed); // Reuses folded-wing rig presentation and character-facing logic.
        }
      }
      if(rec.gate&&rec.unlocked&&rec.gateProgress<1){
        rec.gateProgress=Math.min(1,rec.gateProgress+t*1.7);
        rec.gate.position.y=rec.gateY+rec.gateProgress*3;
      }
      if(rec.fireRecord&&!rec.unlocked&&rec.firePoint&&nearFloor(getPlayerY,floor)
        &&root.PersistentGroundFire?.intersects?.(area,rec.firePoint.x,rec.firePoint.z,.38,floor))rec.fireRecord.onBurn(); // Only fire on the switch's floor can light it.
      if(rec.melody&&!rec.unlocked){
        const p=getPlayerPosition?.(),standing=p&&nearFloor(getPlayerY,floor)
          &&Math.hypot(p.x-rec.platePoint.x,p.z-rec.platePoint.z)<.48;
        rec.melody.step(t,!!standing);
        rec.glyphs?.setVisible?.(!!standing); // The clue is disclosed by the hidden plate, never a conspicuous room-wide marker.
        const glow=rec.melody.snapshot?.();
        if(glow&&rec.scoreComposer?.advanceGlyphGlow){
          const notes=rec.glyphs?.group?.children?.filter?.(node=>node.userData?.melodyNoteIndex!==undefined)||[];
          for(let i=0;i<notes.length;i++)rec.scoreComposer.advanceGlyphGlow(notes[i],{
            current:i===glow.activeIndex,accepted:i<glow.progress,dt:t});
        }
        root.RuinInteractionAudio?.watchPlate?.(rec.plate,!!standing);
      }
      if(rec.targets.length&&!rec.linked&&bus?.hasActiveRuinState?.()===true){
        const disposers=rec.targets.map(target=>bus.registerExternalProjectileTarget?.(target));
        if(disposers.every(x=>typeof x==='function')){links.push(...disposers);rec.linked=true;}
        else disposers.forEach(dispose=>dispose?.());
      }
      if(rec.fireRecord&&!rec.fireId&&bus?.hasActiveRuinState?.()===true)
        rec.fireId=fire?.registerTarget?.(rec.fireRecord)||null;
    };
    if(rec.chest?.opened){ // Opened caches remain visible and accessible after site restoration, without replaying the secret switch.
      rec.unlocked=true;rec.gateProgress=1;
      if(rec.gate)rec.gate.position.y=rec.gateY+3;
      if(spec.kind==='suspended'&&rec.cover)rec.cover.visible=false;
    }
    rec.snapshot=()=>({id:rec.id,roomId:rec.roomId,floorY:floor,kind:rec.kind,trigger:rec.kind==='closet'?rec.trigger:rec.suspension,
      tier:rec.tier,unlocked:rec.unlocked,gateProgress:rec.gateProgress,ignitionSource:rec.ignitionSource||null,projectileLinked:rec.linked,fireLinked:!!rec.fireId,
      art:{stone:'carved_smooth.png',mapped:!!root.HobunjiSurfaceStretchUV?.mapMesh,
        cover:rec.icePlacement?.iceLayer?'authored-ice-growth'
          :rec.netSkin?.userData?.dungeonNetAtlas|| (spec.kind==='suspended'?'textured-stone-fallback':null)},
      // Mobile Pixel Probe can identify texture-fallback cases without opening browser developer tools.
      chestOpened:rec.chest?.opened??null,babies:rec.babies,nestLoaded:rec.nest?.loaded||0,
      babiesRemaining:rec.nest?.remaining??0,
      nestDiscovered:rec.discovered,nestPosition:rec.nest?{x:rec.nest.x,y:floor+2.2,z:rec.nest.z}:null,
      nestPalette:rec.nest?.palette||null,broodBlock:rec.broodBlock?{x:rec.broodBlock.position.x,y:floor+BROOD_BLOCK_SIZE,z:rec.broodBlock.position.z,registered:rec.broodBlockRegistered}:null,
       broodReservation:broodReservation?{...broodReservation}:null, // Mobile inspection can compare the reserved course against nearby fixtures.
       broodRoutes:broodRoutes?.map(route=>route.map(([x,z])=>worldAt(broodCorner,x,z)))||null, // Diagnostic-only validated native push waypoints.
       broodBlocks:(rec.broodBlocks||[]).map(({block,height,registered,homeX,homeZ})=>({x:block.position.x,y:floor+height,z:block.position.z,height,registered,noClimb:true,homeX,homeZ})),guaranteedBrood:options.forceBrood===true});
    group.userData.ruinSecretSnapshot=rec.snapshot; // Pixel Probe resolves any clicked secret prop back to this room.
    rec.dispose=()=>{
      if(rec.disposed)return;rec.disposed=true;
      for(const {block,registered} of rec.broodBlocks||[])if(registered)root.DevRandomRuin?.unregisterLabPushBlock?.(block);
      for(const control of controls)removeControl?.(control);
      for(const dispose of links)dispose();
      if(rec.fireId)fire?.unregisterTarget?.(rec.fireId);
      if(rec.melodyListener)root.removeEventListener?.('hobunji-kurraya-puzzle-note',rec.melodyListener);
      rec.melody?.stop?.();
      rec.plateArt?.dispose?.(); // Hao'uun plate decoration follows the same lifecycle as the main melody plates.
      rec.plateSignal?.dispose?.();
      for(const baby of rec.nest?.records||[])baby.rig?.dispose?.(); // Room-owned native rigs are not shared den-avatar allocations.
      for(const a of art)a.dispose?.();
      removeFootprints?.();
      rec.sourceFlame?.dispose?.();
      for(const record of colliders)DS?.remove?.(record.id);
      for(const id of surfaces)DS?.remove?.(id);
      const geometries=new Set(); // Destroy detached secret meshes in both layer and V50 sessions; neither owner traverses them after removal.
      const ownMaterials=new Set(materials);
      group.traverse?.(node=>{
        if(node.geometry&&!node.geometry.userData?.devRuinSharedPrimitive)geometries.add(node.geometry);
        for(const material of Array.isArray(node.material)?node.material:[node.material])if(material)ownMaterials.add(material);
      });
      group.parent?.remove?.(group);
      for(const geometry of geometries)geometry.dispose?.();
      for(const material of ownMaterials)material.dispose?.(); // Cached source textures are owned by their original author, never disposed here.
      // The owner disposes all scene geometry after its puzzles; do not release
      // a shared authored chest texture or remove the group before that sweep.
    };
    if(root.DevRandomRuin?.registerLabPushBlock&&rec.broodBlocks?.some(entry=>!entry.registered)){rec.dispose();return null;}
    return rec;
  }
  function ensureBrood(secrets,candidates,options={}){
    const existing=secrets.find(entry=>entry.babies>0); // Natural broods satisfy the guarantee without adding another rig.
    if(existing)return existing;
    const occupied=new Set(secrets.map(entry=>entry.roomId)); // Keep the existing optional cache and puzzle layouts intact.
    const eligible=candidates.filter(entry=>!occupied.has(String(entry.room.id)))
      .sort((a,b)=>Number(a.room.kind==='brazier-chamber')-Number(b.room.kind==='brazier-chamber')
        ||hash(options.seed+':'+a.room.id+':mandatory-brood')-hash(options.seed+':'+b.room.id+':mandatory-brood'));
    for(const {room,parent} of eligible){
      const brood=create({...options,room,parent,forceBrood:true,allowBrood:true});
      if(brood?.babies>0){secrets.push(brood);return brood;}
    }
    return null; // The full dungeon generator rejects this candidate and retries, never accepting a nestless ruin.
  }
  return Object.freeze({planForRoom,create,ensureBrood});
});