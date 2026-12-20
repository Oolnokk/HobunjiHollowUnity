// Find the Blocks — four-stage compound chamber shared by Puzzle Lab and generated dungeon wings.
// The ordinary V50 pusher/occupancy owns every block's horizontal motion;
// DungeonFire, KurrayaPuzzle and HronalWitchBombs own their existing triggers.
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.DevRuinFindBlocks=api;
})(typeof self!=='undefined'?self:globalThis,function(root){
  'use strict';
  const MAP_ID='map_i_dev_random_ruin';
  const BLOCK_SIZE=.82; // Used for the native push face and four pressure-plate landing checks.
  const FALL_ACCEL=14; // Shared vertical acceleration for freed ceiling and ledge blocks.
  const LANDING_CLEARANCE=.28; // Matches the native player footprint with margin for the collision sweep.
  const PLATE_REACH=.29; // Requires the block's center to settle on the actual plate tile.
  const STAIR_RISE=.36; // Individual winding-tile steps remain within ordinary ruin step-up height.
  const COLOR={stone:0x77736b,block:0x8c8880,plate:0xb79b56,solved:0x56cb8b,
    fire:0xff8e20,ice:0xbceeff,rope:0x6e4b30,mark:0xf3d78c}; // Shared visual palette for this room only.

  // Generation-only room plan. Slots are positions, not baked-in mechanism roles.
  const DIRECTIONS=[[1,0],[-1,0],[0,1],[0,-1]];
  const cellKey=(x,z)=>x+','+z;
  function randomFor(seed,id){
    let h=(Number(seed)>>>0)^2166136261;
    for(const c of String(id))h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
    return ()=>{h=(h+0x6D2B79F5)>>>0;let t=Math.imul(h^(h>>>15),h|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};
  }
  function shuffle(list,rng){
    const a=list.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;
  }
  function stairsFor(x,z,dx,side){ // Inward-facing winding stair, reflected in each quadrant.
    return [[4,side],[4,0],[3,0],[3,-side],[2,-side],[2,0],[1,0]].map(([u,v])=>[x+u*dx,z+v]);
  }
  function planLayout(room,seed,options={}){
    if(!room||room.w<18||room.d<18||![room.x,room.z,room.w,room.d].every(Number.isFinite))return null;
    const cx=Math.floor(room.x+room.w*.5)+.5,cz=Math.floor(room.z+room.d*.5)+.5;
    const rng=randomFor(seed,room.id||room.x+'-'+room.z);
    const inside=(x,z)=>x>=room.x+.5&&x<=room.x+room.w-.5&&z>=room.z+.5&&z<=room.z+room.d-.5;
    const cells=[];for(let z=cz-Math.ceil(room.d/2);z<=cz+Math.ceil(room.d/2);z++)for(let x=cx-Math.ceil(room.w/2);x<=cx+Math.ceil(room.w/2);x++)if(inside(x,z))cells.push([x,z]);
    const points=cells.filter(([x,z])=>options.blocked?.(x,z)!==true);
    const allowed=new Set(points.map(([x,z])=>cellKey(x,z)));
    const valid=(x,z)=>allowed.has(cellKey(x,z));
    const keyAt=p=>cellKey(p[0],p[1]);
    const distance=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
    const boxes=(set,x,z,hx,hz,pad=.42)=>{for(const [px,pz] of cells)if(Math.abs(px-x)<hx+pad&&Math.abs(pz-z)<hz+pad)set.add(cellKey(px,pz));};
    function flood(start,blocked){ // A tile graph is used only while planning, never during simulation.
      const seen=new Map(),q=[];if(valid(...start)&&!blocked.has(keyAt(start))){seen.set(keyAt(start),0);q.push(start);}
      for(let i=0;i<q.length;i++){const [x,z]=q[i],d=seen.get(keyAt(q[i]));for(const [dx,dz] of DIRECTIONS){const next=[x+dx,z+dz],k=keyAt(next);if(valid(...next)&&!blocked.has(k)&&!seen.has(k)){seen.set(k,d+1);q.push(next);}}}return seen;
    }
    function prove(layout,staticCells){ // Replay a constructive solution with all four blocks simultaneously occupying their real cells.
      const at=layout.blocks.map(b=>b.drop||[b.x,b.z]),goals=layout.plates;
      let actor=[cx,cz];const initial=new Set([...staticCells,...at.map(keyAt)]);
      if(!valid(...actor)||initial.has(keyAt(actor)))return null;
      const initialReach=flood(actor,initial); // Every edge approach must remain in the same component as the center.
      if(!DIRECTIONS.every(([dx,dz])=>points.some(([x,z])=>Math.abs(dx?x-cx:z-cz)>Math.min(room.w,room.d)/2-2&&Math.sign(dx?x-cx:z-cz)===(dx||dz)&&Math.abs(dx?z-cz:x-cx)<=1&&initialReach.has(cellKey(x,z)))))return null;
      const moves=[];
      // Each block is assigned its own quadrant's plate. Try both axis orders; require a reachable standing position for every actual push.
      for(let i=0;i<at.length;i++){
        let found=null;
        for(const first of shuffle([0,1],rng)){
          let current=at[i].slice(),player=actor.slice(),steps=[],ok=true;
          for(const axis of [first,1-first])while(current[axis]!==goals[i][axis]){
            const delta=Math.sign(goals[i][axis]-current[axis]),next=current.slice(),stand=current.slice();next[axis]+=delta;stand[axis]-=delta;
            const blocked=new Set([...staticCells,...at.filter((_,j)=>j!==i).map(keyAt)]);
            if(!valid(...next)||!valid(...stand)||blocked.has(keyAt(next))||blocked.has(keyAt(stand))){ok=false;break;}
            blocked.add(keyAt(current));
            if(keyAt(player)!==keyAt(stand)&&!flood(player,blocked).has(keyAt(stand))){ok=false;break;}
            steps.push({from:current,to:next,stand});player=current;current=next;
          }
          if(ok){found={steps,player};break;}
        }
        if(!found)return null;
        at[i]=goals[i];actor=found.player;moves.push({block:i,steps:found.steps});
      }
      return {moves,reachable:initialReach};
    }
    const kinds=['ice','net','climb','pillar'];
    const netKinds=['fire','glyphs','movingTargets','melody'],pillarKinds=['witchBomb','projectiles','melody','ceilingRail'];
    for(let attempt=0;attempt<72;attempt++){
      const layout={version:2,attempt:attempt+1,blocks:[],plates:[],pillars:[],fire:null,bomb:null};
      const fixed=new Set(),reserved=new Set(); // fixed is ground movement; reserved includes overhead fixtures and approach space.
      let failed=false;
      const reserve=(x,z,hx,hz,solid=true)=>{
        if(x-hx<room.x+.3||x+hx>room.x+room.w-.3||z-hz<room.z+.3||z+hz>room.z+room.d-.3)return false;
        const footprint=new Set();boxes(footprint,x,z,hx,hz);
        if([...footprint].some(k=>reserved.has(k))||cells.some(([px,pz])=>footprint.has(cellKey(px,pz))&&!valid(px,pz)))return false;
        for(const k of footprint){reserved.add(k);if(solid)fixed.add(k);}return true;
      };
      const quadrants=[[-1,-1],[1,-1],[-1,1],[1,1]];
      for(let i=0;i<4;i++){
        const [sx,sz]=quadrants[i],kind=options.kinds?.[i]||kinds[Math.floor(rng()*kinds.length)];
        const variant=kind==='net'?(options.netVariant||netKinds[Math.floor(rng()*netKinds.length)]):kind==='pillar'?(options.pillarVariant||pillarKinds[Math.floor(rng()*pillarKinds.length)]):null;
        const min=kind==='climb'?5:4; // Stairs need their full four-tile approach; other fixtures can occupy inner or outer slots.
        const x=cx+sx*(min+Math.floor(rng()*(7-min))),z=cz+sz*(min+Math.floor(rng()*(7-min)));
        const b={kind,variant,x,z,name:kind+'-'+i};
        layout.plates.push([cx+sx*(1+(rng()<.35?1:0)),cz+sz*(1+(rng()<.35?1:0))]);layout.blocks.push(b);
        if(kind==='climb'){
          const side=rng()<.5?1:-1;b.stairs=stairsFor(x,z,-sx,side);b.drop=[x,z-sz*2];
          // The intended drop side is perpendicular to the stairs, onto ordinary ground.
          const previous=new Set(reserved);
          if(!reserve(x,z,1.1,1.1)) {failed=true;break;}
          for(const [px,pz] of b.stairs){ // Consecutive stairs may share the dais's clearance; not another mechanism.
            if(!valid(px,pz)||previous.has(cellKey(px,pz))){failed=true;break;}fixed.add(cellKey(px,pz));reserved.add(cellKey(px,pz));
          }
          if(failed||!valid(...b.drop)||fixed.has(keyAt(b.drop))){failed=true;break;}
        }else if(!reserve(x,z,kind==='pillar'?.95:.48,kind==='pillar'?.95:.48,false)){failed=true;break;}
        if(!valid(x,z)){failed=true;break;}
      }
      if(failed)continue;
      // Keep central socket and doorway lanes clear. Final block footprints are not permanent obstacles.
      const baseForbidden=new Set(layout.plates.map(keyAt));baseForbidden.add(cellKey(cx,cz));
      for(const b of layout.blocks)baseForbidden.add(keyAt(b.drop||[b.x,b.z]));
      const available=([x,z])=>!baseForbidden.has(cellKey(x,z))&&!reserved.has(cellKey(x,z))&&Math.abs(x-cx)>1&&Math.abs(z-cz)>1;
      const pick=(predicate)=>shuffle(points.filter(available).filter(predicate),rng)[0];
      // Subchallenges have a real reserved footprint; their positions need not be beside their linked burden.
      for(const b of layout.blocks){
        if(!b.variant||b.variant==='fire'||b.variant==='witchBomb')continue;
        if(b.variant==='projectiles'){
          b.posts=[];
          for(let n=0;n<3;n++){
            const at=pick(([x,z])=>Math.abs(x-cx)>=3&&Math.abs(z-cz)>=2&&DIRECTIONS.some(([dx,dz])=>valid(x+dx,z+dz)&&!reserved.has(cellKey(x+dx,z+dz))));
            if(!at||!reserve(...at,.48,.48)){failed=true;break;}
            b.posts.push(at);
          }
          if(failed)break;
          continue;
        }
        const glyph=b.variant==='glyphs',rail=['movingTargets','ceilingRail'].includes(b.variant);
        const hx=glyph?2.2:rail?3.5:1.4,hz=glyph?2.2:1.4;
        const candidates=shuffle(points.filter(available),rng);let at=null;
        for(const p of candidates){
          const trial=new Set();boxes(trial,...p,hx,hz);
          if([...trial].some(k=>baseForbidden.has(k)))continue;
          if(reserve(...p,hx,hz,false)){at=p;if(glyph)for(const dx of [-1.4,1.4])for(const dz of [-1.4,1.4])boxes(fixed,p[0]+dx,p[1]+dz,.65,.65);break;}
        }
        if(!at){failed=true;break;}
        b.challenge={x:at[0]-1.5,z:at[1]-1.5,w:3,d:3};
      }
      if(failed)continue;
      // Optional stone pillars create genuine cover, not a fixed three-column pattern.
      for(let n=0;n<3;n++){
        const at=pick(([x,z])=>Math.abs(x-cx)>=3&&Math.abs(z-cz)>=2);
        if(at&&reserve(...at,.47,.47))layout.pillars.push(at);
      }
      const fireBlocks=layout.blocks.filter(b=>b.kind==='ice'||b.kind==='net'&&b.variant==='fire');
      const bombBlocks=layout.blocks.filter(b=>b.variant==='witchBomb');
      const farScore=(p,bs)=>Math.min(...bs.map(b=>distance(p,[b.x,b.z])));
      if(fireBlocks.length){
        const candidates=shuffle(points.filter(available),rng).filter(p=>farScore(p,fireBlocks)>=4);
        candidates.sort((a,b)=>farScore(b,fireBlocks)-farScore(a,fireBlocks));
        const top=candidates.slice(0,Math.max(1,Math.ceil(candidates.length*.4)));
        const at=top[Math.floor(rng()*top.length)];
        if(!at||!reserve(...at,.52,.52,false))continue;
        layout.fire={x:at[0],z:at[1],rise:0};
        // An existing stair is not required: on some layouts a dedicated raised ignition site occupies an otherwise unused bay.
        if(rng()<.35){
          for(const [dx,dz] of shuffle(DIRECTIONS,rng)){
            const s=[[at[0]+dx*4,at[1]+dz*4],[at[0]+dx*3,at[1]+dz*3],[at[0]+dx*2,at[1]+dz*2],[at[0]+dx,at[1]+dz]];
            if(s.every(p=>valid(...p)&&available(p))){
              layout.fire.steps=s;layout.fire.rise=1.2;
              fixed.add(keyAt(at));for(const p of s){fixed.add(keyAt(p));reserved.add(keyAt(p));}break;
            }
          }
        }
      }
      if(bombBlocks.length){
        const candidates=shuffle(points.filter(available),rng).filter(p=>farScore(p,bombBlocks)>=5);
        candidates.sort((a,b)=>farScore(b,bombBlocks)-farScore(a,bombBlocks));
        const at=candidates[Math.floor(rng()*Math.max(1,Math.ceil(candidates.length*.5)))];
        if(!at||!reserve(...at,.52,.52,false))continue;
        let sw=null;
        for(const [dx,dz] of shuffle(DIRECTIONS,rng)){
          const p=[at[0]+dx*2,at[1]+dz*2];if(available(p)&&reserve(...p,.33,.33)){sw=p;break;}
        }
        if(!sw)continue;
        layout.bomb={x:at[0],z:at[1],switchX:sw[0],switchZ:sw[1]};
      }
      const proof=prove(layout,fixed);if(!proof)continue;
      // Validate the initial activation phase separately from the all-released push proof. Tall pillars
      // still occupy a wider footprint and stairs are solid obstacles until the player climbs them.
      const initialSolids=new Set(fixed);
      for(const b of layout.blocks){if(b.kind==='pillar')boxes(initialSolids,b.x,b.z,.95,.95);else if(b.kind==='climb')initialSolids.add(cellKey(b.x,b.z));}
      const before=flood([cx,cz],initialSolids),reached=p=>before.has(keyAt(p));
      const near=p=>DIRECTIONS.some(([dx,dz])=>reached([p[0]+dx,p[1]+dz]));
      if(layout.fire&&!(layout.fire.steps?near(layout.fire.steps[0]):reached([layout.fire.x,layout.fire.z])||near([layout.fire.x,layout.fire.z])))continue;
      if(layout.bomb){
        const p=[layout.bomb.x,layout.bomb.z],sw=[layout.bomb.switchX,layout.bomb.switchZ];
        if(!reached(p)||!near(sw))continue;
        const route=flood(p,initialSolids);
        // 18-second reusable fuse; budget 10 seconds of walking at a conservative 2 tiles/s, leaving 8s for pickup, aim and retreat.
        if(bombBlocks.some(b=>!DIRECTIONS.some(([dx,dz])=>(route.get(cellKey(b.x+2*dx,b.z+2*dz))??Infinity)<=20)))continue;
      }
      if(layout.blocks.some(b=>b.posts?.some(p=>!near(p))||b.challenge&&!reached([b.challenge.x+1.5,b.challenge.z+1.5])||b.stairs&&!near(b.stairs[0])||['ice','net'].includes(b.kind)&&!near([b.x,b.z])))continue;
      for(const b of layout.blocks)if(b.posts)b.posts=b.posts.map(p=>({x:p[0],z:p[1],face:shuffle(DIRECTIONS,rng).find(([dx,dz])=>reached([p[0]+dx,p[1]+dz]))}));
      if(layout.bomb){const {switchX,switchZ}=layout.bomb;layout.bomb.face=shuffle(DIRECTIONS,rng).find(([dx,dz])=>reached([switchX+dx,switchZ+dz]));}
      layout.proof=proof.moves;return layout;
    }
    return null;
  }

  function create(options={}){
    const {THREE,kit,context,room,y:floorY,onSolved,isActive}=options;
    if(!THREE||!kit||!context||!room||typeof onSolved!=='function'||typeof isActive!=='function')
      throw new Error('Find the Blocks requires an active ruin and native puzzle services.');
    if(room.w<18||room.d<18)throw new Error('Find the Blocks needs a very-large (18 x 18 or larger) room.');
    const occupancy=root.DevRandomRuinTileOccupancy,game=root.DevRandomRuin;
    if(!occupancy?.addSolidBox||!game?.registerLabPushBlock)
      throw new Error('The native sliding-block collision adapter is unavailable.');
    const id='find-blocks-'+String(context.seed)+'-'+String(room.id||room.x+'-'+room.z);
    const solidOwner='find-the-blocks:'+id; // Each generated chamber releases only its own live obstacle footprints.
    const cx=Math.floor(room.x+room.w*.5)+.5,cz=Math.floor(room.z+room.d*.5)+.5; // Grid-centered origin shared by the four stages and plates.
    const roof=Number(context.ceilingY); // The actual V50 ceiling, not a raised artificial anchor that could hide a hanging target above the stone.
    const ceiling=context.ceilingY!=null&&Number.isFinite(roof)?roof:floorY+3.5;
    if(ceiling-floorY<2.65)throw new Error('Find the Blocks needs at least 2.65 units of ceiling clearance.');
    const stairRise=Math.min(STAIR_RISE,(ceiling-floorY-BLOCK_SIZE-.22)/7); // Seven actual walkable steps end below the ceiling with space for the block.
    const initialPillarHeight=Math.min(3.35,ceiling-floorY-BLOCK_SIZE-.22); // The pillar is as tall as the chamber permits without clipping its carried block.
    const layout=options.layout||planLayout(room,context.seed,{blocked:options.blocked||(!kit.registerBlocker&&occupancy.blocksAt?((x,z)=>occupancy.blocksAt(x,z,.42,{worldY:floorY+.1})||!!kit.sampleSupport&&![[0,0],[-.37,-.37],[.37,.37],[-.37,.37],[.37,-.37]].every(([dx,dz])=>{const h=kit.sampleSupport(x+dx,z+dz)?.y;return Number.isFinite(h)&&Math.abs(h-floorY)<.13;})):null)}); // Plain bounded generation plan; wing preflight may supply the same accepted plan.
    if(!layout)throw new Error('Find the Blocks has no valid slot arrangement.');
    const variant=layout.blocks.find(b=>b.kind==='pillar')?.variant??null; // Compatibility diagnostics only; the per-block records own every release.
    const netVariant=layout.blocks.find(b=>b.kind==='net')?.variant??null;
    const group=new THREE.Group();group.name='dev_ruin_find_the_blocks';kit.group().add(group); // Do not allocate a scene root until the slot plan is accepted.
    const blocks=[],plates=[],targets=[],controls=[],disposers=[],burnIds=[],chips=[],subChallenges=[]; // Session-local ownership; no world save or drops.
    let disposed=false,solved=false;
    let bombTube=null; // Driven by tick, never by artificial completion switches.
    let bombTargetSignal=null,bombTargetFlash=0; // The reusable projectile switch briefly glows when it requests a bomb.
    let sourceFlameVisual=null,sourceBowl=null,sourceFireContact=null; // The emitter, bowl and collision-only ignition target are scoped to this room.
    const fire=root.DungeonFire,bombs=root.HronalWitchBombs;
    const solidRecords=[]; // Shared authored stone dimensions for wing movement, projectile cover and glyph placement.
    let removeWingCover=null; // Chamber-owned AreaFootprintBlockers registration, removed on every teardown.
    const alive=()=>!disposed&&!solved&&isActive();
    const mat=(color,emissive=0,surface='carved')=>{
      // All block bodies, pressure plates, stairs, stone pillars, gates and rune insets use the same carved_smooth.png material as the rest of the dungeon.
      const carved=surface==='carved'?root.ProceduralFurniture?.makePartMaterial?.({
        materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',
        color:'#7a746b'
      }):null;
      if(carved){
        return carved; // Interactive feedback lives in the separate glowing PNG glyphs, not the stone tint.
      }
      return new THREE.MeshBasicMaterial({color:surface==='carved'?0x7a746b:color}); // Headless fallback uses the same inert stone tint.
    };
    const newMesh=(name,geo,material,x,cy,z,parent=group)=>{
      const mesh=new THREE.Mesh(geo,material);
      mesh.name=name;mesh.position.set(x,cy,z);
      mesh.userData.devRuinFootprintIgnore=true; // The registered dynamic support/blocker owns collision, not a stale mesh scan.
      parent.add(mesh);return mesh;
    };
    const cube=(name,x,z,bottom,w,h,d,color=COLOR.stone,emissive=0,parent=group,surface='carved')=>
      newMesh(name,new THREE.BoxGeometry(w,h,d),mat(color,emissive,surface),x,bottom+h*.5,z,parent);
    const cylinder=(name,x,z,bottom,rad,h,color)=>
      newMesh(name,new THREE.CylinderGeometry(rad,rad,h,12),mat(color),x,bottom+h*.5,z);
    const playerFeet=()=>{
      const height=game.getPlayerGroundSupportY?.();
      if(Number.isFinite(height))return height;
      const y=kit.playerY?.()??kit.playerWorld?.()?.y;
      return Number.isFinite(y)?y:null;
    }; // Unqualified movement probes use the current actor's story, never another stacked floor.
    const overlapsStone=(stone,x,z,pad)=>Math.abs(x-stone.x)<=stone.halfX+pad&&Math.abs(z-stone.z)<=stone.halfZ+pad;
    const stoneTop=stone=>floorY+(typeof stone.height==='function'?stone.height():stone.height);
    const solid=(name,x,z,halfX,halfZ,height,enabled=()=>!disposed)=>{
      const stone={name,x,z,halfX,halfZ,height,enabled}; // Single authored bounds record; the sinking tower supplies its live height.
      solidRecords.push(stone);
      if(kit.registerBlocker){
        // DynamicSurfaces still owns sliding-block and support-related queries in the wing.
        kit.registerBlocker({
          id:id+'-'+name,
          bounds:{minX:x-halfX,maxX:x+halfX,minZ:z-halfZ,maxZ:z+halfZ},
          enabled,
          blocksAt:(px,pz,_actorHeight,_record,radius,query)=>{
            const worldY=query?.worldY??query?.y??query?.floorY??playerFeet();
            const pad=Math.max(0,Number(radius)||0);
            if(!Number.isFinite(worldY)||worldY<floorY-.35||worldY>=stoneTop(stone)-.05)return false; // Foot-height queries clear a tower's walkable top and never depend on another actor's story.
            return overlapsStone(stone,px,pz,pad);
          }
        });
        return true;
      }
      return occupancy.addSolidBox(id+'-'+name,{cx:x,cz:z,halfX,halfZ,minY:floorY,
        maxY:typeof height==='function'?()=>stoneTop(stone):floorY+height},enabled,solidOwner);
    };
    function registerWingCover(){
      if(!kit.registerBlocker)return; // The standalone lab already uses the entry occupancy's footprint provider.
      const footprint=root.AreaFootprintBlockers;
      if(!footprint?.register)throw new Error('Find the Blocks wing requires physical area footprints.');
      const minX=Math.min(...solidRecords.map(s=>s.x-s.halfX)),maxX=Math.max(...solidRecords.map(s=>s.x+s.halfX));
      const minZ=Math.min(...solidRecords.map(s=>s.z-s.halfZ)),maxZ=Math.max(...solidRecords.map(s=>s.z+s.halfZ)); // Bake a chamber broad phase; distant probes do not inspect any stone or sample player height.
      removeWingCover=footprint.register(solidOwner,{area:MAP_ID,enabled:()=>!disposed,
        blocksBox:(x,z,half,worldY)=>{
          if(x+half<minX||x-half>maxX||z+half<minZ||z-half>maxZ)return false;
          const shot=Number.isFinite(worldY);
          const feet=shot?worldY:playerFeet(); // Explicit projectile heights must not depend on the player's current floor.
          if(!Number.isFinite(feet))return false;
          for(const stone of solidRecords){
            if(!stone.enabled()||!overlapsStone(stone,x,z,half))continue;
            const top=stoneTop(stone);
            if(shot?feet+half>=floorY-.01&&feet-half<=top:feet>=floorY-.35&&feet<top-.05)return true;
          }
          return false;
        }});
    } // Ordinary player movement, dodges and ranged sweeps all consult this exact, height-aware provider.
    const control=record=>{controls.push(record);if(kit.addControl)kit.addControl(record);else kit.state.controls.push(record);return record;};
    const support=(name,x,z,w,d,topY,enabled=()=>alive())=>kit.registerSurface({
      id:id+'-'+name,bounds:{minX:x-w*.5,maxX:x+w*.5,minZ:z-d*.5,maxZ:z+d*.5},
      topY,enabled,priority:23
    }); // Native DynamicSurfaces is authoritative for climbable tile and pillar tops.

    function makeBlock(name,x,z,bottom,available=false){
      const mesh=cube('find-block-'+name,x,z,bottom,BLOCK_SIZE,BLOCK_SIZE,BLOCK_SIZE,COLOR.block);
      const rune=cube('find-block-inset-'+name,0,0,BLOCK_SIZE*.5-.02,.32,.035,.32,COLOR.mark,0,mesh);
      rune.position.set(0,BLOCK_SIZE*.5+.008,0); // Slightly raised square top mark follows the moving block.
      root.FurniturePatternSurfaces?.attachStoneSignal?.(rune,{width:.26,height:.26,idleColor:'#d6b77e'}); // The top mark glows without repainting the block.
      mesh.userData.findBlocksAvailable=available;
      mesh.userData.findBlocksFalling=false;
      mesh.userData.findBlocksCanDrop=false;
      mesh.userData.findBlocksFloorY=floorY;
      if(!game.registerLabPushBlock(mesh,1))throw new Error('Could not register native sliding block '+name+'.');
      const record={name,mesh,phase:available?'ready':'locked',fallSpeed:0,landed:available};
      blocks.push(record);return record;
    }
    function startFall(block){
      if(!alive()||block.phase==='falling'||(block.phase==='ready'&&!block.mesh.userData.findBlocksCanDrop))return false;
      block.phase='falling';block.fallSpeed=0;
      block.landingSoundPending=block.mesh.position.y>floorY+BLOCK_SIZE*.5+.0001; // Only an actual fall sounds; a lowered pillar already at floor height does not.
      block.mesh.userData.findBlocksFalling=true;
      block.mesh.userData.findBlocksAvailable=false;
      return true;
    }
    function landingOccupied(block){
      const p=kit.playerWorld?.(); // Query the current player only while a block is falling.
      const pos=block.mesh.position;
      const reach=BLOCK_SIZE*.5+LANDING_CLEARANCE;
      if(!Number.isFinite(p?.x)||!Number.isFinite(p?.z)
        ||Math.abs(p.x-pos.x)>=reach||Math.abs(p.z-pos.z)>=reach)return false;
      const actor=kit.deps?.player||root.Combat?.deps?.player; // Free jumps can have a different physical foot height from the last supported story.
      const feet=actor?._freeJump&&Number.isFinite(actor.physicalFeetY)?actor.physicalFeetY:playerFeet();
      return Number.isFinite(feet)&&feet>=floorY-.35&&feet<=floorY+BLOCK_SIZE+.35;
    }
    function finishFall(block){
      block.mesh.position.y=floorY+BLOCK_SIZE*.5;
      block.mesh.userData.findBlocksFalling=false;
      block.mesh.userData.findBlocksLandingOccupied=false;
      block.mesh.userData.findBlocksCanDrop=false;
      block.mesh.userData.findBlocksAvailable=true;
      block.phase='ready';block.landed=true;
    }
    function fireSource(slot){
      const {x,z}=slot;
      const rise=Math.min(slot.rise||0,Math.max(0,ceiling-floorY-1.55)); // Preserve head and torch-swing clearance under a short ceiling.
      if(slot.steps&&rise>0){
        slot.steps.forEach(([sx,sz],i)=>{const h=rise*(i+1)/slot.steps.length;cube('find-blocks-fire-step-'+i,sx,sz,floorY,.92,h,.92);support('fire-step-'+i,sx,sz,.92,.92,floorY+h,()=>!disposed);});
        cube('find-blocks-fire-platform',x,z,floorY,.98,rise,.98);support('fire-platform',x,z,.98,.98,floorY+rise,()=>!disposed);
      }
      const source=new THREE.Group(); // Permanent low fire hazard, not an Action 1 ammo-arming station.
      source.name='find-blocks-low-bowl-brazier';
      source.position.set(x,floorY+rise,z);
      source.userData.devRuinFootprintIgnore=true; // Decorative bowl/flame geometry must not widen the ignition hitbox.
      group.add(source);
      const bowl=root.DevRandomRuinFurniturePieces?.build?.('ruinBlueBrazierBowl')
        ||new THREE.Mesh(new THREE.CylinderGeometry(.5,.35,.24,10),mat(COLOR.stone)); // Fallback remains an actual low stone bowl.
      bowl.name=bowl.name||'find-blocks-brazier';
      bowl.position.y=.16;source.add(bowl);
      const contact=new THREE.Mesh(new THREE.CylinderGeometry(.52,.44,.84,10),
        new THREE.MeshBasicMaterial({visible:false})); // Low bowl's flame-height contact is reachable by the normal torch forehand.
      contact.name='find-blocks-brazier-fire-contact';
      contact.position.y=.42;
      contact.userData.devRuinFootprintIgnore=true;
      contact.userData.fireHazard=true; // Only this fixed flame-height collider counts, never particle extents.
      source.add(contact);sourceFireContact=contact;
      const flameRoot=new THREE.Group(); // Campfire emitter replaces the old solid flame cone.
      flameRoot.name='find-blocks-brazier-campfire';
      flameRoot.position.y=.32;source.add(flameRoot);
      sourceFlameVisual=root.PersistentGroundFire?.attachCampfireFlame?.(flameRoot,{scale:.84,rateScale:.68,kanthicPuzzleBrazier:true})||null;
      sourceBowl=source;
      return {bowl:source,flame:flameRoot};
    }
    function registerBurn(idSuffix,object,onBurn){
      const targetId=id+'-'+idSuffix; // Unregistered when the lab is rerolled or left.
      const target=fire?.registerTarget?.({
        id:targetId,object,active:true,contactPadding:.24,
        isActive:alive,
        onBurn:()=>{
          if(!alive())return false;
          return onBurn()!==false;
        }
      });
      if(!target)throw new Error('Could not register Dungeon Fire target '+idSuffix+'.');
      burnIds.push(targetId);
    }
    function netSource(slot){
      const {x,z,name,variant:netVariant}=slot;
      const block=makeBlock(name,x,z,ceiling-1.66);block.kind='net';block.variant=netVariant;
      const net=new THREE.Group();net.name='find-blocks-burnable-net';
      net.position.set(x,ceiling-.12,z);net.userData.devRuinFootprintIgnore=true;group.add(net);
      const skin=root.DungeonRopeArt?.createNetFrustum?.(.98,.98,1.0);
      if(skin){skin.userData.devRuinFootprintIgnore=true;net.add(skin);}
      else{
        const rope=mat(COLOR.rope,0,'rope');
        for(const dx of [-.45,.45])for(const dz of [-.45,.45])
          newMesh('net-cord',new THREE.CylinderGeometry(.026,.026,1.08,5),rope,dx,-.56,dz,net);
        cube('find-blocks-net-beam',0,0,-.12,1.1,.12,.12,COLOR.rope,0,net,'rope');
      }
      const hit=cube('find-blocks-net-fire-hit',x,z,ceiling-1.18,.95,1.12,.95,0x8c7551,0,group,'rope');
      hit.material.transparent=true;hit.material.opacity=0;hit.material.depthWrite=false;
      block.restore=()=>{net.visible=false;hit.visible=false;};
      const release=()=>{block.restore();return startFall(block);}; // Every net trigger releases the same physical falling block.
      if(netVariant==='fire')registerBurn(name,hit,release);
      else{
        const netChallenge=root.RuinLayerChallenges?.compose?.({
          THREE,parent:group,room:slot.challenge,y:floorY,
          glyphClearance:netVariant==='glyphs'?{
            room,obstacles:solidRecords.map(stone=>({minX:stone.x-stone.halfX,maxX:stone.x+stone.halfX,
              minZ:stone.z-stone.halfZ,maxZ:stone.z+stone.halfZ}))
          }:null, // Reserve a clear shooting approach around the nested niche pillars, outside ordinary stone columns.
          id:id+'-'+name+'-challenge',kind:netVariant==='glyphs'?'glyphObelisk'
            :netVariant==='movingTargets'?'ceilingRailTargets':'timedMelody',
          mapId:MAP_ID,isActive:alive,onSolved:release,
          getPlayerPosition:kit.playerWorld,
          getPlayerY:()=>game.getPlayerGroundSupportY?.()??kit.playerWorld()?.y??floorY,
          music:root.MusicMinigame
        });
        if(!netChallenge)throw new Error('Could not mount the native net-release challenge '+netVariant+'.');
        subChallenges.push(netChallenge);
      }
      return block;
    }
    function iceSource(slot){
      const {x,z,name}=slot;
      const block=makeBlock(name,x,z,ceiling-1.85);block.kind='ice';block.iceMelt=0;let iceLayer=null;
      const iceRoot=new THREE.Group();
      iceRoot.name='find-blocks-ceiling-icicles';iceRoot.position.set(x,ceiling-.1,z);
      iceRoot.userData.devRuinFootprintIgnore=true;group.add(iceRoot);
      const builder=root.IceStalagmiteCoverage,recipe=root.DungeonDoorIceCoverage?.scaledRecipe?.(2.2,id+'-'+name+'-ceiling',{
        count:16,density:1,iceHeightMin:1.15,iceHeightMax:1.7,radius:.25,iceFootprintPadding:.08
      });
      const ceilingIce=builder?.buildCeiling?.(THREE,iceRoot,{width:.96,depth:.96,height:1.65,recipe})||null; // Prefer the shared inverted furniture-ice authoring path used by ruin doors.
      if(ceilingIce?.layer)iceLayer=ceilingIce.layer; // Subsequent melt animation operates on the authored spikes, not their parent.
      if(!iceLayer&&builder?.build&&recipe){
        iceRoot.rotation.x=Math.PI; // Compatibility path for test doubles and older authoring exports without buildCeiling.
        const source=new THREE.Group(); // The furniture-editor ice builder receives the same invisible source geometry as its normal door treatment.
        const proxy=new THREE.Mesh(new THREE.BoxGeometry(.96,1.65,.96),new THREE.MeshBasicMaterial());
        proxy.userData.authoredPartId='find_blocks_ceiling_ice_source';proxy.position.y=.83;source.add(proxy);
        try{iceLayer=builder.build(THREE,source,recipe);}
        finally{proxy.geometry.dispose();proxy.material.dispose();}
        if(iceLayer?.userData?.surfaceGrowthStats?.spikes){
          iceLayer.traverse(node=>{node.userData.devRuinFootprintIgnore=true;});
          iceRoot.add(iceLayer);
        }else iceLayer=null;
      }
      if(!iceLayer){
        const fallback=newMesh('fallback-icicle',new THREE.ConeGeometry(.55,1.65,7),mat(COLOR.ice,0,'ice'),0,.9,0,iceRoot);
        fallback.layers?.enable(root.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1); // Only the visible fallback ice, never its fire-contact proxy.
        fallback.userData.shellOutline=true;
      }
      const hit=cube('find-blocks-ice-fire-hit',x,z,ceiling-1.92,1.05,1.65,1.05,COLOR.ice,0,group,'ice');
      hit.material.transparent=true;hit.material.opacity=0;hit.material.depthWrite=false;
      registerBurn(name,hit,()=>{
        hit.visible=false;block.iceMelt=.001; // Retraction starts on real flaming-projectile contact.
        return true;
      });
      block.iceRoot=iceRoot;block.iceLayer=iceLayer;block.restore=()=>{iceRoot.visible=false;hit.visible=false;block.iceMelt=1;};return block;
    }
    function climbingSource(slot){
      const {x,z,name}=slot,top=floorY+stairRise*7;
      const block=makeBlock(name,x,z,top,true);block.kind='climb';
      block.mesh.userData.findBlocksCanDrop=true; // Allows one supported block to be pushed off a ledge without bypassing other V50 courses.
      // A narrow winding walkable route, not invisible stairs or an interaction that teleports the player.
      // Each tile is separated by at most the normal step-up threshold.
      const path=slot.stairs; // Generated approach, reserved in the slot plan.
      path.forEach(([sx,sz],i)=>{
        const topY=floorY+stairRise*(i+1);
        cube('find-blocks-winding-step-'+name+'-'+i,sx,sz,floorY,.92,topY-floorY,.92,COLOR.stone);
        support(name+'-winding-step-'+i,sx,sz,.92,.92,topY,()=>!disposed);
      });
      cube('find-blocks-high-platform',x,z,floorY,2.2,top-floorY,2.2,COLOR.stone);
      support(name+'-climb-dais',x,z,2.2,2.2,top,()=>!disposed);
      return block;
    }
    function pillarSource(slot){
      const {x,z,name,variant}=slot;
      let pillarHeight=initialPillarHeight,sinking=false,pillarBroken=false,pillarLowered=false,hitCount=0; // Only this burden owns these mechanism states.
      const block=makeBlock(name,x,z,floorY+pillarHeight);block.kind='pillar';block.variant=variant;
      block.mesh.userData.findBlocksCanDrop=false;
      const stone=cube('find-blocks-tall-pillar',x,z,floorY,1.9,pillarHeight,1.9,
        variant==='witchBomb'?0x5f554c:COLOR.stone,variant==='witchBomb'?0x622600:0);
      solid(name+'-tower',x,z,.95,.95,()=>pillarHeight,()=>!disposed&&!pillarBroken&&pillarHeight>.16);
      support(name+'-tower-top',x,z,1.9,1.9,()=>floorY+pillarHeight,()=>!disposed&&!pillarBroken&&pillarHeight>.1);
      const triggerSink=()=>{
        if(!alive()||sinking||pillarLowered||pillarBroken)return false;
        sinking=true;
        root.RuinInteractionAudio?.mechanism?.(stone,{size:Math.max(1.9,pillarHeight)}); // The true tall stone pillar starts sinking, one cue per puzzle activation.
        kit.deps?.showToast?.('The tall stone pillar is sinking!',true);return true;
      };
      if(variant==='melody'||variant==='ceilingRail'){
        const challenge=root.RuinLayerChallenges?.compose?.({
          THREE,parent:group,room:slot.challenge,y:floorY, // Away from all four block plates and their pushing approaches.
          id:id+'-'+name+'-unlock',kind:variant==='melody'?'timedMelody':'ceilingRailTargets',mapId:MAP_ID,
          isActive:alive,onSolved:triggerSink,
          getPlayerPosition:kit.playerWorld,
          getPlayerY:()=>game.getPlayerGroundSupportY?.()??kit.playerWorld()?.y??floorY,
          music:root.MusicMinigame,
          melodySurfaces:[
            {x,y:floorY+1.6,z:z+Math.sign(slot.challenge.z+1.5-z)*.976,yaw:slot.challenge.z+1.5<z?Math.PI:0},
            {x:x+Math.sign(slot.challenge.x+1.5-x)*.976,y:floorY+1.6,z,yaw:slot.challenge.x+1.5<x?-Math.PI/2:Math.PI/2}
          ].filter(p=>p.x!==x||p.z!==z) // Two exposed pillar faces give manual musicians a glowing note clue in the plate's line of sight.
        });
        if(!challenge)throw new Error('Could not compose the native '+variant+' challenge for the tall pillar.');
        subChallenges.push(challenge); // Native challenge handles real instrument/ranged input, registration and cleanup.
      }else if(variant==='projectiles'){
        slot.posts.forEach(({x:px,z:pz,face:[dx,dz]},index)=>{
          const column=cube('find-blocks-target-pillar-'+index,px,pz,floorY,.95,1.75,.95,COLOR.stone);
          solid(name+'-target-pillar-'+index,px,pz,.475,.475,1.75);
          const alongX=dx!==0; // Aimable face points toward the central floor, not into the opaque stone column.
          const faceX=px+dx*.535,faceZ=pz+dz*.535;
          const marker=cube('find-blocks-projectile-glyph-'+index,faceX,faceZ,floorY+.86,
            alongX?.15:.56,.57,alongX?.56:.15,COLOR.fire,0x452300); // Thin exposed wall plaque hits before the pillar in the actual ranged sweep.
          const signal=root.FurniturePatternSurfaces?.attachStoneSignal?.(marker,{
            face:alongX?(dx>0?'right':'left'):(dz>0?'front':'back'),
            width:.39,height:.4,idleColor:'#ffa64a',activeColor:'#65ffaf',
          }); // Projectile marks switch glow only, retaining the same stone PNG underneath.
          const target={id:id+'-'+name+'-target-'+index,object:marker,hitMesh:marker,active:false,
            hittable:()=>alive()&&!target.active,
            onHit:()=>{
              if(!alive()||target.active)return;
              target.active=true;hitCount++;signal?.setActive(true);
              if(hitCount===3)triggerSink();
            }};
          targets.push(target);kit.registerProjectileTarget(target);
        });
      }else{
        // No timed self-detonation: only a real Hronal witch-bomb explosion calls the native breakable callback.
        const crackMaterial=new THREE.MeshBasicMaterial({color:0xff7a17,depthTest:true});
        for(const n of [-1,0,1]){
          const crack=newMesh('find-blocks-orange-crack-'+n,new THREE.BoxGeometry(.045,1.28,.056),
            crackMaterial,(n*.2),0,.96,stone);
          crack.rotation.z=n*.27;
        }
        const unregister=bombs?.registerBreakable?.(stone,{
          id:id+'-'+name+'-cracked-pillar',mapId:MAP_ID,radius:3.7,
          onBreak:()=>{
            if(!alive()||pillarBroken)return false;
            pillarBroken=true;pillarHeight=0;stone.visible=false;startFall(block);
            // Small falling stone chips mark the blast; only the real bomb damages actors or the pillar.
            for(let i=0;i<12;i++){
              const a=i*Math.PI*2/12;
              const chip=cube('find-blocks-shattered-stone-'+i,x,z,floorY+1,
                .22,.16,.23,COLOR.stone);
              chips.push({mesh:chip,vx:Math.cos(a)*(1.8+i%3*.28),vz:Math.sin(a)*(1.8+i%2*.3),
                vy:1.7+(i%4)*.3,life:1.3});
            }
            kit.deps?.showToast?.('The cracked pillar shattered. Push its block to a plate!',true);
            return true;
          }
        });
        if(typeof unregister!=='function')throw new Error('Hronal witch-bomb breakable runtime is unavailable.');
        disposers.push(unregister);
      }
      block.pillar=stone;block.pillarHeight=()=>pillarHeight;
      block.restore=()=>{sinking=false;pillarLowered=true;pillarHeight=0;stone.visible=false;};
      block.advance=step=>{
        if(!sinking)return;
        pillarHeight=Math.max(0,pillarHeight-step*1.45);
        stone.scale.y=Math.max(.001,pillarHeight/initialPillarHeight);stone.position.y=floorY+pillarHeight*.5;
        block.mesh.position.y=floorY+pillarHeight+BLOCK_SIZE*.5;
        if(pillarHeight<=.08){sinking=false;pillarLowered=true;pillarHeight=0;block.mesh.position.y=floorY+BLOCK_SIZE*.5;startFall(block);}
      };
      return block;
    }
    function bombSource(slot){
        const tubeId=id+'-dispenser';
        const {x:bx,z:bz,switchX:targetX,switchZ:targetZ,face:[dx,dz]}=slot; // Outside the actual blast radius: the player must pick up and throw a real witch-bomb.
        bombTube=new THREE.Group();bombTube.position.set(bx,ceiling-.08,bz);
        bombTube.name='find-blocks-witch-bomb-tube';
        bombTube.userData={devRuinFootprintIgnore:true,puzzleInstanceId:tubeId,
          authoredFurnitureData:{bombTubeExit:{x:0,y:-.9,z:0}}};
        group.add(bombTube);
        newMesh('find-blocks-tube-body',new THREE.CylinderGeometry(.46,.46,.85,12),
          mat(0x5b4d46),0,-.42,0,bombTube);
        const registered=bombs?.registerDispenser?.(MAP_ID,tubeId,bombTube,{bombFuseSeconds:18});
        if(!registered)throw new Error('Could not register the native Hronal witch-bomb dispenser.');
        disposers.push(()=>bombs.unregisterDispenser(MAP_ID,tubeId));
        cube('find-blocks-bomb-target-pedestal',targetX,targetZ,floorY,.66,.95,.66,COLOR.stone);
        solid('bomb-target-pedestal',targetX,targetZ,.33,.33,.95);
        const marker=cube('find-blocks-bomb-projectile-target',targetX+dx*.375,targetZ+dz*.375,floorY+.61,
          dx?.12:.56,.56,dx?.56:.12,COLOR.stone);
        bombTargetSignal=root.FurniturePatternSurfaces?.attachStoneSignal?.(marker,{
          face:dx?(dx>0?'right':'left'):(dz>0?'front':'back'),width:.44,height:.44,idleColor:'#ffae62',activeColor:'#65ffaf',
        }); // The glowing glyph is applied to carved-smooth stone, never to the tube itself.
        const target={id:tubeId+'-projectile-target',object:marker,hitMesh:marker,active:false,
          hittable:()=>alive()&&!solved,onHit:()=>{
            if(!alive()||solved)return;
            bombTargetFlash=.3;bombTargetSignal?.setActive(true);
            bombs.dispenseFromMechanism(bombTube); // Factory still rejects repeats while its previous bomb is live.
          }};
        targets.push(target);kit.registerProjectileTarget(target); // No direct Action 1 interaction on the dispenser.
    }
    function createPlates(){
      const positions=layout.plates; // Plate centers share the blocks' 1-unit slide lattice; half-tile offsets make a plate impossible to fill.
      positions.forEach(([x,z],index)=>{
        const mesh=cube('find-blocks-pressure-plate-'+index,x,z,floorY-.025,.91,.06,.91,COLOR.stone);
        const line=cube('find-blocks-plate-frame-'+index,x,z,floorY+.04,.64,.04,.64,COLOR.stone);
        const signal=root.FurniturePatternSurfaces?.attachStoneSignal?.(line,{
          width:.48,height:.48,idleColor:'#e2ad62',activeColor:'#65ffaf',
        }); // A seated block lights the inset glyph; neither slab changes texture/color.
        mesh.userData.findBlocksPressurePlate=index;line.userData.devRuinFootprintIgnore=true;
        for(const part of [mesh,line]){
          const support=root.DynamicSurfaces?.pressurePlateSurface?.(part,{
            id:id+'-plate-'+part.id,plateArea:'map_i_dev_random_ruin',enabled:()=>!disposed,
          }); // Both stone levels are physical, including the raised inset.
          if(support){kit.registerSurface(support);disposers.push(()=>root.DynamicSurfaces?.remove?.(support.id));}
        }
        plates.push({mesh,signal,x,z,filled:false,lastVisualFilled:false,block:null});
      });
    }
    // Fixed sparse columns make real, visible obstructions rather than hard-coded block lanes.
    function ordinaryPillars(){
      for(const [n,[x,z]] of layout.pillars.entries()){
        cube('find-blocks-blocker-'+n,x,z,floorY,.94,2.05,.94,COLOR.stone);
        solid('normal-pillar-'+n,x,z,.47,.47,2.05);
      }
    }
    function releaseControls(){
      for(const item of controls){
        if(kit.removeControl)kit.removeControl(item);
        else{const i=kit.state.controls.indexOf(item);if(i>=0)kit.state.controls.splice(i,1);}
      }
      controls.length=0; // Solved rooms must not keep inactive brazier/bomb prompts that claim the player's attack action.
    }
    function openGate(){
      if(solved)return;
      solved=true;
      releaseControls();
      onSolved();
    }
    const gateX=cx,gateZ=room.z+room.d-1.1; // The far-side sealed doorway visibly rises on completion.
    const gate=options.showGate===false?null:cube('find-blocks-gate',gateX,gateZ,floorY,2.2,2.9,.3,COLOR.stone);
    const gateStart=gate?.position.y??0; // Layered wings already own a progression gate; never add a duplicate slab.
    if(gate)solid('gate',gateX,gateZ,1.1,.18,2.9,()=>alive()&&!solved);

    function teardown(){
      if(disposed)return;
      disposed=true;
      for(const challenge of subChallenges)challenge.dispose?.();
      for(const burn of burnIds)fire?.unregisterTarget?.(burn);
      for(const stop of disposers)stop();
      sourceFlameVisual?.dispose?.();sourceFlameVisual=null;sourceBowl=null;sourceFireContact=null; // Release every owned source reference on exit or partial failure.
      releaseControls();
      for(const block of blocks)game.unregisterLabPushBlock?.(block.mesh); // Release native V50 block collision and interactions, including partially installed rooms.
      removeWingCover?.();removeWingCover=null;
      occupancy?.clearSolids?.(solidOwner);
      kit.disposeObject(group);
    }
    try{
      createPlates();
      ordinaryPillars();
      // Build architecture and the complete set of block bodies before any shared activator.
      for(const slot of layout.blocks){
        if(slot.kind==='net')netSource(slot);else if(slot.kind==='ice')iceSource(slot);else if(slot.kind==='climb')climbingSource(slot);else if(slot.kind==='pillar')pillarSource(slot);
        else throw new Error('Unknown block slot '+slot.kind);
      }
      if(layout.fire)fireSource(layout.fire);if(layout.bomb)bombSource(layout.bomb);
      registerWingCover();
    }catch(error){
      try{teardown();}catch(cleanupError){root.console?.warn?.('[Find the Blocks] partial setup cleanup failed',cleanupError);}
      throw error; // Never leave a half-generated chamber registered as a playable stage.
    }

    const result={id,kind:'findBlocks',ready:true,linked:true,variant,netVariant,layout,blocks,plates,
      get solved(){return solved;},
      restoreSolved(){ // Restore the saved completed state without dispatching unlock/reward callbacks.
        if(disposed||solved)return;
        for(let i=0;i<blocks.length;i++){const b=blocks[i],p=plates[i];b.restore?.();b.mesh.position.set(p.x,floorY+BLOCK_SIZE*.5,p.z);finishFall(b);p.block=b.name;p.filled=p.lastVisualFilled=true;p.signal?.setActive(true);}
        for(const challenge of subChallenges)challenge.solved=true;
        solved=true;releaseControls();if(gate)gate.position.y=gateStart+3.2;
      },
      tick(dt){
        if(!alive())return;
        const step=Math.max(0,Math.min(.05,Number(dt)||0));
        sourceFlameVisual?.update?.(step); // Reuse authored campfire particles instead of custom cone animation.
        for(const challenge of subChallenges){challenge.tick?.(step);challenge.animate?.(step);}
        if(bombTargetFlash>0){
          bombTargetFlash=Math.max(0,bombTargetFlash-step);
          if(bombTargetFlash===0)bombTargetSignal?.setActive(false);
        }
        for(const b of blocks){
          b.advance?.(step);
          if(b.iceMelt>0&&b.iceMelt<1){
            b.iceMelt=Math.min(1,b.iceMelt+step/.85);
            if(b.iceLayer)root.IceStalagmiteCoverage?.setGrowth?.(b.iceLayer,1-b.iceMelt);
            if(b.iceMelt>=1){b.iceRoot.visible=false;startFall(b);}
          }
          if(b.phase==='ready'&&b.mesh.userData.findBlocksCanDrop&&!game.isSlidingPushBlock?.(b.mesh)){
            const high=Number(b.mesh.userData.findBlocksFloorY)+.55;
            const supportAtHeight=root.DynamicSurfaces?.sampleSupport?.(b.mesh.position.x,b.mesh.position.z,{
              minY:high,maxY:b.mesh.position.y+.05,pad:.01});
            if(!supportAtHeight)startFall(b);
          }
          if(b.phase!=='falling')continue;
          const occupied=landingOccupied(b); // Never latch a new solid around the player on this story.
          b.mesh.userData.findBlocksLandingOccupied=occupied;
          b.fallSpeed+=FALL_ACCEL*step;
          b.mesh.position.y=Math.max(floorY+BLOCK_SIZE*.5,b.mesh.position.y-b.fallSpeed*step);
          if(b.mesh.position.y<=floorY+BLOCK_SIZE*.5+.0001){
            if(b.landingSoundPending){
              b.landingSoundPending=false; // Physical impact happens once, even while an occupied landing waits to become solid.
              root.HronalWitchBombs?.playStoneLandingAt?.(b.mesh.position.x,b.mesh.position.z,MAP_ID,floorY);
            }
            if(!occupied)finishFall(b);
            else{
              b.fallSpeed=0; // Do not accumulate velocity or enable pushing while the landed block is occupied.
              if(!b.landingWarned){
                b.landingWarned=true;
                kit.deps?.showToast?.('Move clear of the fallen stone.',false);
              }
            }
          }
        }
        for(const chip of chips){
          if(chip.life<=0)continue;
          chip.life-=step;chip.vy-=FALL_ACCEL*step;
          chip.mesh.position.x+=chip.vx*step;chip.mesh.position.z+=chip.vz*step;
          chip.mesh.position.y=Math.max(floorY+.07,chip.mesh.position.y+chip.vy*step);
          if(chip.life<=0)chip.mesh.visible=false;
        }
        let weighted=0; // Plate state is recalculated from live block positions, not latched when a block merely passes across.
        for(const plate of plates){
          const found=blocks.find(b=>b.phase==='ready'&&!game.isSlidingPushBlock?.(b.mesh)
            &&Math.abs(b.mesh.position.y-BLOCK_SIZE*.5-floorY)<.12
            &&Math.abs(b.mesh.position.x-plate.x)<PLATE_REACH
            &&Math.abs(b.mesh.position.z-plate.z)<PLATE_REACH);
          plate.block=found?.name||null;
          plate.filled=!!found;
          root.RuinInteractionAudio?.watchPlate?.(plate.mesh,plate.filled); // A pushed block seating on or leaving a stone socket clicks once.
          if (plate.filled !== plate.lastVisualFilled) {
            plate.signal?.setActive(plate.filled);
            plate.lastVisualFilled=plate.filled;
          } // Only occupancy transitions update glyphs; no per-frame stone tint writes.
          if(found)weighted++;
        }
        if(weighted===4)openGate();

      },
      animate(dt) {
        if(disposed||!solved)return;
        const step=Math.max(0,Math.min(.05,Number(dt)||0));
        sourceFlameVisual?.update?.(step); // A revisited completed room animates its permanent fire without ticking puzzle logic.
        if(gate&&gate.position.y<gateStart+3.2){gate.position.y=Math.min(gateStart+3.2,gate.position.y+step*3.6);root.RuinInteractionAudio?.watchMovement?.(gate,(gate.position.y-gateStart)/3.2);}
      },
      snapshot(){return {id,variant,netVariant,solved,layout: {version:layout.version,attempt:layout.attempt,slots:layout.blocks,plates:layout.plates,pillars:layout.pillars,fire:layout.fire,bomb:layout.bomb,verifiedPushes:layout.proof?.reduce((n,p)=>n+p.steps.length,0)||0},ceilingY:ceiling,stairRise,initialPillarHeight,weighted:plates.filter(p=>p.filled).length,
        blocks:blocks.map(b=>({name:b.name,kind:b.kind,variant:b.variant??null,phase:b.phase,x:b.mesh.position.x,z:b.mesh.position.z,
          y:b.mesh.position.y,available:b.mesh.userData.findBlocksAvailable,
          landingOccupied:b.mesh.userData.findBlocksLandingOccupied===true})),
        targets:targets.map(t=>({id:t.id,hit:t.active})),pillarHeight:blocks.find(b=>b.kind==='pillar')?.pillarHeight?.()??0,
        stoneCover:{count:solidRecords.length,wingRegistered:!!removeWingCover}, // Copyable mobile diagnostics for the actual collision registration.
        melody:subChallenges.filter(c=>c.notes).map(c=>({notes:c.notes.slice(),attempts:c.attempts,heardNotes:c.heardNotes?.slice(),inscription:c.inscription?.diagnostics?.()})), // Mobile snapshot reveals manual input and plate-visible carved notes.
        iceMelt:Math.max(0,...blocks.map(b=>b.iceMelt||0)),fireReady:!!fire,sourceFireHazard:sourceFireContact?.userData?.fireHazard===true,witchBombReady:!!bombs,
         bombTarget:{present:!!bombTube,hittable:!!bombTube&&alive()&&!solved,flashing:bombTargetFlash>0}};},
      dispose:teardown, // Both normal teardown and failed initialization use identical scoped cleanup.
    };
    return result;
  }

  return Object.freeze({create,planLayout});
});

