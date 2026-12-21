'use strict';
// Standalone no-browser regression for the four-piece Find the Blocks lab.
// Uses tiny Three.js-compatible stubs; actual projectile, flame, movement and rendering integration
// remains covered by scripts/audit-single-room-puzzles-browser.js.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

class Object3D{
  constructor(){
    this.isObject3D=true;this.children=[];this.userData={};this.visible=true;
    this.position={x:0,y:0,z:0,set(x,y,z){this.x=x;this.y=y;this.z=z}};
    this.scale={x:1,y:1,z:1};this.rotation={x:0,y:0,z:0};
  }
  add(child){child.parent=this;this.children.push(child);}
  remove(child){this.children=this.children.filter(item=>item!==child);child.parent=null;}
  traverse(callback){callback(this);for(const child of this.children)child.traverse(callback);}
}
class Mesh extends Object3D{
  constructor(geometry,material){super();this.geometry=geometry;this.material=material;this.isMesh=true;}
}
class Material{
  constructor(options={}){
    Object.assign(this,options);
    this.color={setHex(value){this.hex=value;}};
    this.emissive={setHex(value){this.hex=value;}};
  }
}
class Geometry{}
const THREE={
  Group:Object3D,Mesh,BoxGeometry:Geometry,CylinderGeometry:Geometry,ConeGeometry:Geometry,Vector3:class{},
  MeshBasicMaterial:Material,MeshStandardMaterial:Material
}; // Stand-ins only for construction, not graphics output.
const source=fs.readFileSync(path.join(__dirname,'../docs/js/dev-ruin-find-blocks.js'),'utf8');
new vm.Script(source,{filename:'dev-ruin-find-blocks.js'}); // Catch syntax errors before running any behavioral checks.
const collisionSource=fs.readFileSync(path.join(__dirname,'../docs/js/dev-random-ruin-tile-occupancy.js'),'utf8'); // Exercise the exact native sliding-block collision predicate.
const collisionBegin=collisionSource.indexOf('  function pushBlockBox(model, block)');
const collisionEnd=collisionSource.indexOf('  function mergedSources(model)',collisionBegin);
assert(collisionBegin>=0&&collisionEnd>collisionBegin,'native collision source seam exists');
const nativeBlocksBox=vm.runInNewContext(collisionSource.slice(collisionBegin,collisionEnd)+'\npushBlocksBox',{});
function nativeCollision(block,x,z,y=null,ignoreSource=''){
  const mesh=block.mesh,p=mesh.position; // Cached bounds match the actual block mesh position; the production predicate owns all collision decisions.
  mesh.userData.__devRuinOccupancySource='test:'+block.name;
  const pose={x:p.x,y:p.y,z:p.z,parent:mesh.parent,px:0,py:0,pz:0,
    box:{min:{x:p.x-.41,y:p.y-.41,z:p.z-.41},max:{x:p.x+.41,y:p.y+.41,z:p.z+.41}}};
  return nativeBlocksBox({slidingPushBlocks:new Map([[mesh,pose]])},x,z,.2,y,ignoreSource);
}

function fixedFixture(seed,room){
  const cx=Math.floor(room.x+room.w*.5)+.5,cz=Math.floor(room.z+room.d*.5)+.5,offset=Math.max(4,Math.min(5,Math.floor(Math.min(room.w,room.d)*.29)));
  const x=cx-offset,z=cz+offset,side=seed&2?-1:1;
  const variant=['melody','projectiles','witchBomb','ceilingRail'][seed%4],netVariant=['fire','glyphs','movingTargets','melody'][Math.floor(seed/4)%4];
  const pillar={kind:'pillar',name:'pillar',variant,x:cx+offset,z:cz+offset,challenge:{x:cx+1.5,z:cz-4.5,w:3,d:3},posts:[[cx+1,cz+3],[cx+3,cz+1],[cx+5,cz+1]].map(([px,pz])=>({x:px,z:pz,face:Math.abs(px-cx)>=Math.abs(pz-cz)?[Math.sign(cx-px),0]:[0,Math.sign(cz-pz)]}))};
  return {version:2,attempt:1,blocks:[{kind:'net',name:'net',variant:netVariant,x:cx-offset,z:cz-offset,challenge:{x:cx-offset-1.5-(netVariant==='glyphs'?1.25:0),z:cz-3.5,w:3,d:3}},
    {kind:'ice',name:'ice',x:cx+offset,z:cz-offset},{kind:'climb',name:'climb',x,z,stairs:[[x+4,z+side],[x+4,z],[x+3,z],[x+3,z-side],[x+2,z-side],[x+2,z],[x+1,z]]},pillar],
    plates:[[cx-1,cz-1],[cx+1,cz-1],[cx-1,cz+1],[cx+1,cz+1]],pillars:[[cx-3,cz-.5],[cx+3,cz-.5],[cx+.5,cz+4]],fire:{x:cx,z:cz-3,rise:0},
    bomb:variant==='witchBomb'?{x:pillar.x-5.6,z:pillar.z+1.5,switchX:pillar.x-5.6+1.25,switchZ:pillar.z+1.5-.65,face:[0,-1]}:null};
}

function test(seed,size=24,procedural=false){
  const center=Math.floor(size*.5)+.5,offset=Math.max(4,Math.min(5,Math.floor(size*.29))); // Exercise both generous lab rooms and minimum-sized 18x18 shaft rooms.
  const fireTargets=[],projectileTargets=[],breakablePillars=[],registeredBlocks=[],unregisteredBlocks=[],surfaces=[],cleared=[],barriers=[]; // Retain native registration and cleanup records along with authored obstruction centers.
  const soloGroup=new Object3D(); // Parent scene has the same lifetime as one Puzzle Lab reroll.
  const subpuzzles=[]; // Every nested melody/glyph/rail challenge must be solved and disposed through its real callback seam.
  let solved=0,playerFloor=16,dispenseCount=0; // Count external glyph activations separately from legacy Action 1 prompts. // Simulates transitions between independently stacked dungeon stories for height-aware blockers.
  let soloSolids; // The actual entry footprint set, not just a captured registration, is exercised below.
  let playerPosition={x:0,y:0,z:0}; // Mutable player location used to reproduce an occupied block landing.
  const landingSounds=[]; // Each physical stone contact requests the shared positional witch-bomb thud once.
  let flameUpdates=0,flameDisposals=0; // Verifies the permanent bowl emitter advances in revisited completed rooms and is released on teardown.
  const env={
    THREE,
    DevRandomRuin:{
      registerLabPushBlock(mesh){registeredBlocks.push(mesh);return true;},
      unregisterLabPushBlock(mesh){unregisteredBlocks.push(mesh);return true;},
      getPlayerGroundSupportY(){return playerFloor;},
      isSlidingPushBlock(){return false;}
    },
    DevRandomRuinTileOccupancy:{
      addSolidBox(id,box,enabled,tag){barriers.push({id,box,enabled});return soloSolids.addBox(id,box,enabled,tag);},
      clearSolids(tag){cleared.push(tag);soloSolids.removeTag(tag);}
    },
    DynamicSurfaces:{
      sampleSupport(x,z){
        // The elevated source support follows the same per-room offset as the real winding dais.
        return x>=center-offset-.3&&x<=center-offset+1.1&&z>=center+offset-1.5&&z<=center+offset+1.5?{y:2.52}:null;
      }
    },
    DevRandomRuinFurniturePieces:{build(){return null;}},
    PersistentGroundFire:{attachCampfireFlame(){return {
      update(){flameUpdates++;},dispose(){flameDisposals++;}
    };}}, // The attached emitter is room-owned, not an unbounded global campfire.
    DungeonRopeArt:{
      createNetFrustum(){const net=new Object3D();net.userData.ropeAtlas='rope_long.png';return net;}
    }, // Test uses the shared rope atlas instead of a primitive net fallback.
    DungeonDoorIceCoverage:{scaledRecipe(){return {kind:'iceStalagmites',count:16,density:1};}},
    IceStalagmiteCoverage:{
      buildCeiling(_THREE,parent){
        const layer=new Object3D();parent.add(layer);return {layer};
      }, // The authored ceiling builder already inverts its own spikes.
      setGrowth(layer,growth){layer.userData.growth=growth;}
    },
    DungeonFire:{
      registerTarget(target){fireTargets.push(target);return target.id;},
      unregisterTarget(id){cleared.push(id);},
      armNextProjectile(){return true;}
    },
    HronalWitchBombs:{
      playStoneLandingAt(x,z,mapId,y){landingSounds.push({x,z,mapId,y});},
      registerBreakable(_stone,options){breakablePillars.push(options);return ()=>cleared.push('breakable');},
      registerDispenser(){return true;},
      unregisterDispenser(){cleared.push('dispenser');},
      dispenseFromMechanism(){dispenseCount++;return true;}
    },
    ProceduralFurniture:{
      makePartMaterial(spec){
        assert.equal(spec.materialTexture,'carved_smooth.png','Every requested authored stone material uses the dungeon texture');
        assert.equal(spec.materialLighting,'unlit','Stone follows the native ruin wall lighting');
        const textured=new Material();
        textured.userData={materialTexture:spec.materialTexture}; // Inspectable marker for geometry-specific texture coverage assertions.
        return textured;
      }
    },
    RuinLayerChallenges:{
      compose(options){
        if(options.id.endsWith('-pillar-unlock')&&options.kind==='timedMelody'){
          assert.equal(options.mapId,'map_i_dev_random_ruin','manual notes stay scoped to the owning ruin');
          assert.equal(options.melodySurfaces?.length,2,'pillar notes can use either upright stone face');
          const plateX=options.room.x+options.room.w/2,plateZ=options.room.z+options.room.d/2; // The note faces must point back toward this authored plate.
          for(const surface of options.melodySurfaces)
            assert(Math.sin(surface.yaw)*(plateX-surface.x)+Math.cos(surface.yaw)*(plateZ-surface.z)>0,'inscription face should look toward the plate');
        }
        const challenge={kind:options.kind,id:options.id,tick(){},animate(){},dispose(){cleared.push('challenge:'+options.id);},solve:options.onSolved};
        subpuzzles.push(challenge);
        return challenge;
      }
    }
  }; // Each seed gets fresh services, so a previous variant cannot leak state into the next one.
  env.window=env;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js/area-footprint-blockers.js'),'utf8'),env);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../docs/js/dev-random-ruin-solid-footprints.js'),'utf8'),env);
  soloSolids=env.DevRandomRuinSolidFootprints.createSet();
  env.RuinPuzzleSlots=require('../docs/js/ruin-puzzle-slots.js');
  vm.runInNewContext(source,env,{filename:'dev-ruin-find-blocks.js'});
  const state={controls:[]}; // The test ensures controls are removed rather than accumulating between lab rerolls.
  const kit={
    state,group:()=>soloGroup,
    disposeObject:object=>object.parent?.remove(object), // Mimics the real SimplePuzzles mesh teardown after its GPU resources are disposed.
    registerSurface:surface=>surfaces.push(surface),
    registerProjectileTarget:target=>projectileTargets.push(target),
    playerWorld:()=>playerPosition,deps:{showToast(){}}
  };
  const room=env.DevRuinFindBlocks.create({
    THREE,kit,context:{seed,ceilingY:5},room:{x:0,z:0,w:size,d:size},layout:procedural?undefined:fixedFixture(seed,{x:0,z:0,w:size,d:size}),y:0,
    isActive:()=>true,onSolved:()=>solved++
  });
  assert.equal(room.blocks.length,4);
  assert.equal(room.plates.length,4);
  if(procedural){
    const plan=room.layout;
    assert(plan?.proof?.length===4,'Production slot plan contains a verified sequential push route');
    assert.equal(new Set(registeredBlocks).size,4);
    const unique=items=>new Set(items.map(t=>t.id)).size===items.length;
    assert(unique(fireTargets)&&unique(projectileTargets)&&unique(breakablePillars),'Repeated methods own unique registrations');
    assert.equal(fireTargets.length,plan.blocks.filter(b=>b.kind==='ice'||b.kind==='net'&&b.variant==='fire').length);
    assert.equal(breakablePillars.length,plan.blocks.filter(b=>b.variant==='witchBomb').length);
    const switchTarget=projectileTargets.find(t=>t.id.endsWith('-dispenser-projectile-target'));
    if(plan.bomb){assert(switchTarget);switchTarget.onHit();assert.equal(dispenseCount,1);}else assert(!switchTarget);
    for(const t of fireTargets)assert.notEqual(t.onBurn(),false);
    for(const t of projectileTargets)if(t!==switchTarget)t.onHit();
    for(const c of subpuzzles)c.solve();
    for(const t of breakablePillars)assert.notEqual(t.onBreak(),false);
    for(let i=0;i<room.blocks.length;i++)if(plan.blocks[i].drop){const b=room.blocks[i],drop=plan.blocks[i].drop;b.mesh.position.x=drop[0];b.mesh.position.z=drop[1];}
    // Treat every released ledge as unsupported at its plan's intended drop position.
    env.DynamicSurfaces.sampleSupport=()=>null;
    for(let i=0;i<150;i++)room.tick(.05);
    for(const b of room.blocks)assert.equal(b.phase,'ready','All independent releases must settle: '+b.name);
    assert.equal(solved,0);
    for(const route of plan.proof){const b=room.blocks[route.block];for(const move of route.steps){
      assert.equal(b.mesh.position.x,move.from[0]);assert.equal(b.mesh.position.z,move.from[1]);
      b.mesh.position.x=move.to[0];b.mesh.position.z=move.to[1];room.tick(.05);
    }}
    assert.equal(room.solved,true);assert.equal(solved,1);
    if(switchTarget){assert.equal(switchTarget.hittable(),false);switchTarget.onHit();assert.equal(dispenseCount,1);}
    const snap=room.snapshot();assert.equal(snap.weighted,4);assert.equal(snap.layout.slots.length,4);
    room.dispose();assert.equal(unregisteredBlocks.length,4);assert.equal(soloSolids.count(),0);assert.equal(state.controls.length,0);
    // Reconstruct a completed saved chamber without replaying the victory callback or leaving live targets.
    const restored=env.DevRuinFindBlocks.create({THREE,kit,context:{seed,ceilingY:5},room:{x:0,z:0,w:size,d:size},layout:plan,y:0,isActive:()=>false,onSolved:()=>solved++});
    restored.restoreSolved();assert.equal(restored.solved,true);assert.equal(restored.snapshot().weighted,4);assert.equal(solved,1);
    restored.animate(.05);restored.dispose();assert.equal(unregisteredBlocks.length,8);assert.equal(soloSolids.count(),0);
    return plan;
  }
  const fireBowls=[]; // All native low-bowl fire sources are inspectable without a console or interaction prompt.
  soloGroup.traverse(object=>{if(object?.userData?.fireHazard===true)fireBowls.push(object);});
  assert.equal(fireBowls.length,1,'Find the Blocks provides exactly one reusable torch-lighting hazard');
  assert.equal(fireBowls[0].name,'find-blocks-brazier-fire-contact','only the compact flame collider is an ignition hazard');
  assert.equal(fireBowls[0].parent.name,'find-blocks-low-bowl-brazier','the flame collider remains attached to its bowl');
  assert(!state.controls.some(control=>control.kind==='findBlocksBrazier'),'low fire sources never capture Action 1 to arm ammunition');
  assert.equal(room.snapshot().sourceFireHazard,true,'mobile debug reports the physical fire source');
  const named=new Map();
  soloGroup.traverse(object=>{if(object?.isMesh&&object?.name)named.set(object.name,object);});
  for(const name of ['find-block-net','find-block-inset-net','find-blocks-pressure-plate-0',
    'find-blocks-plate-frame-0','find-blocks-winding-step-climb-0','find-blocks-high-platform',
    'find-blocks-tall-pillar','find-blocks-blocker-0','find-blocks-gate']){
    const mesh=named.get(name);
    assert(mesh,'Required gameplay mesh exists: '+name);
    assert.equal(mesh.material?.userData?.materialTexture,'carved_smooth.png',
      'All major Find the Blocks stone surfaces, plates, trim and marks must be carved smooth: '+name);
  }
  assert.notEqual(named.get('find-blocks-ice-fire-hit')?.material?.userData?.materialTexture,
    'carved_smooth.png','The invisible ice contact target must retain ice behavior rather than stone texture');
  assert.equal(registeredBlocks.length,4);
  // Native block pushes are whole world-unit steps. Every plate must lie on that same lattice.
  for(const plate of room.plates){
    assert(Number.isInteger(plate.x-room.blocks[0].mesh.position.x),'Plate X matches the native sliding grid');
    assert(Number.isInteger(plate.z-room.blocks[0].mesh.position.z),'Plate Z matches the native sliding grid');
  }
  assert.equal(room.blocks[2].phase,'ready','Elevated block is pushable at spawn');
  assert.equal(room.blocks[2].mesh.userData.findBlocksCanDrop,true);
  assert.equal(surfaces.length,9,'Seven stairs, their dais and tower support are registered');
  assert.equal(room.solved,false);
  const column=named.get('find-blocks-blocker-0').position,tower=named.get('find-blocks-tall-pillar').position;
  assert(soloSolids.blocksBox(column.x,column.z,.2),'solo lab has physical stone cover');
  assert(soloSolids.blocksBox(column.x,column.z,.1,1),'solo lab blocks shots through the visible column');
  assert(!soloSolids.blocksBox(column.x,column.z,.1,2.3),'solo shots clear the actual column top');
  assert(soloSolids.blocksBox(tower.x,tower.z,.1,room.snapshot().initialPillarHeight-.2),'tower blocks shots below its live top');

  const net=fireTargets.find(item=>item.id.endsWith('-net'));
  if(room.netVariant==='fire'){
    assert(net,'Burnable ceiling net uses the native DungeonFire target');
    assert.notEqual(net.onBurn(),false,'Fire must sever the ceiling net');
  }else{
    assert.equal(net,undefined,'Non-fire net variant must not expose a fake burn target');
    const netUnlock=subpuzzles.find(challenge=>challenge.id.endsWith('-net-challenge'));
    assert(netUnlock,'The ceiling net must be linked to a real reusable subpuzzle');
    assert.equal(netUnlock.kind,room.netVariant==='glyphs'?'glyphObelisk':room.netVariant==='movingTargets'?'ceilingRailTargets':'timedMelody');
    netUnlock.solve();
  }
  const netBlock=room.blocks[0]; // Occupied ceiling-block landing uses the same escape behavior as the ledge.
  playerPosition={x:netBlock.mesh.position.x,y:0,z:netBlock.mesh.position.z};playerFloor=0;
  for(let i=0;i<100;i++)room.tick(.05);
  assert.equal(netBlock.phase,'falling','Net stone cannot solidify around the player');
  assert.equal(landingSounds.length,1,'Occupied ceiling landing sounds once on contact, not on collision enable');
  assert.equal(landingSounds[0].x,netBlock.mesh.position.x);assert.equal(landingSounds[0].z,netBlock.mesh.position.z);assert.equal(landingSounds[0].mapId,'map_i_dev_random_ruin');assert.equal(landingSounds[0].y,0);
  assert.equal(nativeCollision(netBlock,playerPosition.x,playerPosition.z),false,'Actual movement collision permits escape');
  playerPosition.x+=.8;room.tick(.05);
  assert.equal(netBlock.phase,'ready','Net stone settles once clear');
  assert.equal(landingSounds.length,1,'Clearing the occupied landing must not replay its thud');
  const ice=fireTargets.find(item=>item.id.endsWith('-ice'));
  assert(ice,'Ceiling icicles always use the existing DungeonFire system');
  assert.notEqual(ice.onBurn(),false);
  playerPosition={x:room.blocks[1].mesh.position.x,y:16,z:room.blocks[1].mesh.position.z};playerFloor=16; // Same horizontal footprint on a different story is not an occupied landing.
  for(let i=0;i<100;i++)room.tick(.05);
  assert.equal(room.blocks[1].mesh.userData.findBlocksLandingOccupied,false,'Another story cannot hold the ice block open');
  assert.equal(room.blocks[0].phase,'ready','Net block lands after fire');
  assert.equal(room.blocks[1].phase,'ready','Ice block lands after melting');
  assert.equal(landingSounds.length,2,'Ice release produces its own physical contact');

  const ledge=room.blocks[2];
  assert.equal(ledge.phase,'ready','On the elevated dais the block must remain pushable');
  ledge.mesh.position.x+=2; // The real V50 pusher handles this horizontal move; this tests drop resolution.
  room.tick(.05);
  assert.equal(ledge.phase,'falling','Block leaves elevated support and begins falling');
  assert.equal(landingSounds.length,2,'Leaving the ledge does not sound before ground impact');
  playerPosition={x:ledge.mesh.position.x,y:0,z:ledge.mesh.position.z};
  playerFloor=0; // The player reaches the lower floor before the ledge block does.
  for(let i=0;i<100;i++)room.tick(.05);
  assert.equal(ledge.phase,'falling','An occupied landing cannot activate the solid block');
  assert.equal(ledge.mesh.position.y,.41,'The stone still reaches its intended floor');
  assert.equal(landingSounds.length,3,'Occupied ledge landing sounds exactly once');
  assert.equal(ledge.mesh.userData.findBlocksLandingOccupied,true,'Native occupancy receives the escape grace flag');
  assert.equal(ledge.mesh.userData.findBlocksAvailable,false,'An occupied block cannot be pushed or score a plate');
  assert.equal(nativeCollision(ledge,playerPosition.x,playerPosition.z),false,'Actual heightless movement allows escape');
  assert.equal(nativeCollision(ledge,playerPosition.x,playerPosition.z,0),false,'Height-aware movement allows escape too');
  assert.equal(nativeCollision(ledge,playerPosition.x,playerPosition.z,0,'other-push-block'),true,'Other pushing stones still cannot overlap the occupied stone');
  playerPosition.x+=.8; // Walk clear without changing the block lattice.
  room.tick(.05);
  assert.equal(ledge.mesh.userData.findBlocksLandingOccupied,false,'Collision is restored as soon as the player clears the footprint');
  assert.equal(ledge.phase,'ready','Block settles and re-enters the native pusher');
  assert.equal(landingSounds.length,3,'Clearing the ledge block does not replay its impact');
  assert.equal(nativeCollision(ledge,ledge.mesh.position.x,ledge.mesh.position.z),true,'Actual native collision returns after escape');
  assert.equal(nativeCollision(ledge,playerPosition.x,playerPosition.z),false,'Player remains outside the restored block');
  assert.equal(nativeCollision(ledge,ledge.mesh.position.x,ledge.mesh.position.z,16),false,'Other-story explicit-height probes clear the settled stone');
  playerPosition={x:room.blocks[3].mesh.position.x,y:0,z:room.blocks[3].mesh.position.z};playerFloor=0;
  assert.equal(ledge.mesh.userData.findBlocksCanDrop,false,'Grounded blocks must not keep the ledge exception');

  if(room.variant==='melody'||room.variant==='ceilingRail'){
    const pillarUnlock=subpuzzles.find(challenge=>challenge.id.endsWith('-pillar-unlock'));
    assert(pillarUnlock,'Tall pillar must use a real native melody or moving-target challenge');
    assert.equal(pillarUnlock.kind,room.variant==='melody'?'timedMelody':'ceilingRailTargets');
    pillarUnlock.solve();for(let i=0;i<100;i++)room.tick(.05);
    assert(room.snapshot().pillarHeight<.1,'Solving the native pillar challenge sinks the stone');
  }else if(room.variant==='projectiles'){
    assert.equal(projectileTargets.length,3,'Projectile variant registers three ranged targets');
    const posts=[[center+1,center+3],[center+3,center+1],[center+5,center+1]]; // The three solid blocker pillars frame the central room.
    projectileTargets.forEach((target,i)=>{
      const [px,pz]=posts[i],glyph=target.hitMesh.position;
      assert(Math.max(Math.abs(glyph.x-px),Math.abs(glyph.z-pz))>.475,
        'Projectile glyph needs a visible exposed face, not a buried stone hitbox');
      target.onHit();
    });
    for(let i=0;i<100;i++)room.tick(.05);
    assert(room.snapshot().pillarHeight<.1,'All projectile glyphs sink the pillar');
  }else if(room.variant==='witchBomb'){
    assert.equal(breakablePillars.length,1,'Cracked pillar must register with actual bomb explosions');
    const target=projectileTargets.find(t=>t.id.endsWith('-dispenser-projectile-target')); // A ranged glyph is the only player-operated source for the tube.
    assert(target&&target.hittable()&&target.hitMesh===named.get('find-blocks-bomb-projectile-target'));
    assert.equal(target.hitMesh.material?.userData?.materialTexture,'carved_smooth.png','the bomb switch uses carved ruin stone');
    assert(!state.controls.some(c=>c.kind==='findBlocksBombTube'),'the dispenser never claims Action 1');
    target.onHit();target.onHit();
    assert.equal(dispenseCount,2,'repeated ranged hits reach the bomb factory; its live-bomb lock owns refusal');
    breakablePillars[0].onBreak();
    for(let i=0;i<100;i++)room.tick(.05);
    assert.equal(room.blocks[3].phase,'falling','An occupied bomb-released block waits for clearance');
  }
  assert.equal(room.blocks[3].phase,'falling','Every pillar variant, including sinking, waits for the player to clear');
  const expectedLandings=room.variant==='witchBomb'?4:3; // A broken pillar drops its block; lowering a pillar gently does not.
  assert.equal(landingSounds.length,expectedLandings,'Only a physical pillar fall sounds');
  assert.equal(nativeCollision(room.blocks[3],playerPosition.x,playerPosition.z),false,'The fourth block has the same escape grace');
  playerPosition.x+=.8;room.tick(.05);
  assert.equal(room.blocks[3].phase,'ready','The fourth stone becomes pushable after escape');
  assert.equal(landingSounds.length,expectedLandings,'Pillar escape must not replay the impact');
  assert.equal(nativeCollision(room.blocks[3],tower.x,tower.z),true,'The fourth stone restores collision');
  playerPosition={x:0,y:0,z:0};playerFloor=16;
  assert(!soloSolids.blocksBox(tower.x,tower.z,.1,1),'lowered or destroyed tower no longer blocks the released block');
  assert.equal(room.solved,false,'Release subpuzzles never bypass the final four plates');
  const free=(x,z)=>{
    if(x<.5||x>size-.5||z<.5||z>size-.5)return false;
    return !barriers.some(barrier=>{
      if(barrier.enabled?.()===false)return false;
      return Math.abs(x-barrier.box.cx)<barrier.box.halfX+.41
        &&Math.abs(z-barrier.box.cz)<barrier.box.halfZ+.41;
    });
  }; // Mirrors square push-block bounds and the authored pillar footprints.
  const route=(block,plate)=>{
    const start=block.mesh.position;
    const pending=[[start.x,start.z]],seen=new Set();
    while(pending.length){
      const [x,z]=pending.shift(),key=x+','+z;
      if(seen.has(key))continue;
      seen.add(key);
      if(Math.abs(x-plate.x)<.01&&Math.abs(z-plate.z)<.01)return true;
      for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
        // A push needs BOTH the target square and a free square behind the block for the player.
        if(free(x+dx,z+dz)&&free(x-dx,z-dz))pending.push([x+dx,z+dz]);
      }
    }
    return false;
  };
  const matches=(i,used)=>i===4||room.plates.some((plate,j)=>
    !(used&(1<<j))&&route(room.blocks[i],plate)&&matches(i+1,used|(1<<j)));
  assert(matches(0,0),'All four released blocks must have distinct push-reachable plate destinations');
  for(let i=0;i<4;i++){
    const b=room.blocks[i],p=room.plates[i];
    b.phase='ready';b.mesh.userData.findBlocksCanDrop=false;
    b.mesh.position.set(p.x,.41,p.z); // Place using actual grid coordinates; no synthetic solved flags.
    if(i===2){room.tick(.05);assert.equal(room.solved,false,'Three plates cannot open the gate');}
  }
  room.tick(.05);
  assert.equal(room.solved,true);
  const sourceFlameBeforeRevisit=flameUpdates; // Solved room tick is stopped by the real owner; only animate runs on revisit.
  room.animate(.016);
  assert.equal(flameUpdates,sourceFlameBeforeRevisit+1,'completed room animates its low fire bowl on revisit');
  if(room.variant==='witchBomb'){
    const target=projectileTargets.find(t=>t.id.endsWith('-dispenser-projectile-target'));
    const requested=dispenseCount; // Requests at completion establish the baseline for checking disabled post-solve activations.
    assert.equal(target.hittable(),false,'the bomb trigger stops accepting projectiles after the puzzle is solved');
    target.onHit();
    assert.equal(dispenseCount,requested,'stale projectile hits cannot dispense bombs after the gate opens');
    assert.equal(room.snapshot().bombTarget.hittable,false,'mobile diagnostics show that the trigger is retired');
  }
  assert.equal(state.controls.length,0,'After four plates settle, no completed controls claim Action 1');
  assert.equal(solved,1,'The completion event fires only once');
  room.tick(.05);
  assert.equal(solved,1);
  room.dispose();
  assert.equal(flameDisposals,1,'teardown disposes the permanent bowl emitter exactly once');
  assert.equal(soloSolids.count(),0,'solo static footprints are removed from the actual registry');
  assert.equal(unregisteredBlocks.length,4,'Every movable block unregisters from the native pusher and V50 occupancy');
  assert.equal(state.controls.length,0,'No ghost interaction controls remain after reroll');
  assert(cleared.some(id=>id.startsWith('find-the-blocks:')),'The specific chamber-owned blocker footprints are released');
  assert.equal(cleared.filter(id=>id.endsWith('-ice')||id.endsWith('-net')).length,room.netVariant==='fire'?2:1,
    'Every registered flame target is unregistered, without inventing a target for other net variants');
  assert.equal(cleared.filter(id=>id.startsWith('challenge:')).length,subpuzzles.length,'All native subpuzzle hooks are disposed');
  // V50 ceiling heights vary with generated wall profiles; none of the four blocks may breach a short roof.
  const lowRoof=3.05;
  const tight=env.DevRuinFindBlocks.create({
    THREE,kit,context:{seed,ceilingY:lowRoof},room:{x:0,z:0,w:size,d:size},layout:fixedFixture(seed,{x:0,z:0,w:size,d:size}),y:0,
    isActive:()=>true,onSolved:()=>{}
  });
  assert(tight.snapshot().stairRise<.36,'The climbing route compresses safely when the ceiling is low');
  for(const block of tight.blocks)
    assert(block.mesh.position.y+.41<=lowRoof-.17,'No block may clip through a real V50 ceiling: '+block.name);
  tight.dispose();
  assert.equal(unregisteredBlocks.length,8,'A short-roof reroll releases its own four native push blocks');
  assert.equal(state.controls.length,0,'A short-roof reroll must also release every control');
  {
    const elevated=[]; // Test both collision authorities used by layered dungeon stories.
    let wingActive=true; // Completed/inactive rooms must retain their permanent stone.
    const footprint=env.AreaFootprintBlockers,area='map_i_dev_random_ruin';
    const wingKit={...kit,registerBlocker:blocker=>elevated.push(blocker)};
    const upper=env.DevRuinFindBlocks.create({
      THREE,kit:wingKit,context:{seed,ceilingY:20.5},room:{id:'floor1-N-room1',x:0,z:0,w:18,d:18},layout:fixedFixture(seed,{x:0,z:0,w:18,d:18}),y:16,
      showGate:false,isActive:()=>wingActive,onSolved:()=>{}
    });
    assert(elevated.length>=3,'Pillars and block obstacles use height-aware collision in upper stories');
    const permanent=elevated.find(item=>item.id.endsWith('normal-pillar-0')); // Must remain solid even after the external progress gate opens.
    assert(permanent&&permanent.enabled(),'The current story has physical stone columns');
    for(const obstacle of elevated){
      const mx=(obstacle.bounds.minX+obstacle.bounds.maxX)/2;
      const mz=(obstacle.bounds.minZ+obstacle.bounds.maxZ)/2;
      assert.equal(obstacle.blocksAt(mx,mz,1,null,0,{worldY:16}),true,
        'Raised stone obstacles block movement and pushes on their own story');
      assert.equal(obstacle.blocksAt(mx,mz,1,null,0,{worldY:0}),false,
        'Raised stone obstacles never produce invisible blockers at ground level');
    }
    const b=permanent.bounds,mx=(b.minX+b.maxX)/2,mz=(b.minZ+b.maxZ)/2;
    assert.equal(upper.snapshot().stoneCover.wingRegistered,true);
    assert.equal(footprint.blocksBox(area,mx,mz,.2),true,'ordinary movement cannot walk inside the column');
    assert.equal(footprint.blocksBox(area,mx,mz,.1,17),true,'projectiles collide with stone at glyph height');
    assert.equal(footprint.blocksBox(area,mx,mz,.1,18.5),false,'projectiles clear the actual column top');
    assert.equal(footprint.blocksBox(area,mx+1,mz,.2),false,'adjacent walkable space remains open');
    playerFloor=0;
    assert.equal(footprint.blocksBox(area,mx,mz,.2),false,'lower-story movement is unaffected');
    assert.equal(footprint.blocksBox(area,mx,mz,.1,17),true,'explicit shot height is independent of player story');
    assert.equal(footprint.blocksBox(area,mx,mz,.1,1),false,'lower-story shots are unaffected');
    assert.equal(permanent.blocksAt(mx,mz,1,null,.2,{}),false,'unqualified dynamic probes use the lower story');
    assert.equal(permanent.blocksAt(mx,mz,1,null,.2,{worldY:16}),true,'explicit dynamic height is independent of player story');
    assert.equal(permanent.blocksAt(mx,mz,1,null,.2,{worldY:18.05}),false,'a walker at the top is not blocked by its own support');
    playerFloor=16;
    const upperLandingCount=landingSounds.length;
    const upperLedge=upper.blocks[2];
    upperLedge.mesh.position.x+=2; // An actual ledge drop in the elevated wing, not a flattened test fixture.
    for(let i=0;i<100;i++)upper.tick(.05);
    assert.equal(landingSounds.length,upperLandingCount+1,'Elevated ledge falls sound once');
    assert.equal(landingSounds.at(-1).y,16,'Audio originates on the actual upper story rather than the base grid');
    assert.equal(landingSounds.at(-1).x,upperLedge.mesh.position.x);
    upper.blocks.forEach((block,i)=>{
      block.phase='ready';block.mesh.position.set(upper.plates[i].x,16+.41,upper.plates[i].z);
    });
    upper.tick(.05);
    assert.equal(upper.solved,true,'Four filled plates can complete an elevated chamber');
    assert.equal(permanent.enabled(),true,'Visible permanent stone remains solid after the wing progression gate opens');
    wingActive=false;
    assert.equal(footprint.blocksBox(area,mx,mz,.2),true,'inactive completed room retains solid stone');
    const stair=surfaces.find(surface=>surface.id.includes('floor1-N-room1-climb-winding-step-0'));
    assert(stair?.enabled(),'completed wing retains its walkable stone stairs');
    upper.dispose();
    assert.equal(footprint.providerIds().length,0,'wing footprint unregisters on disposal');
    assert.equal(unregisteredBlocks.length,12,'An elevated chamber unregisters its four native push blocks');
    assert.equal(state.controls.length,0,'Elevated chamber cleanup removes all interactive controls');
    if(seed!==0)return room.variant+'/'+room.netVariant; // The injected late failure is identical for every variant.
    const partialBefore=unregisteredBlocks.length; // A construction failure must roll back partially attached blocks and controls.
    assert.throws(()=>env.DevRuinFindBlocks.create({
      THREE,kit:{...kit,registerSurface(){throw new Error('injected-surface-failure');}},
      context:{seed,ceilingY:5},room:{id:'partial',x:0,z:0,w:18,d:18},layout:fixedFixture(seed,{x:0,z:0,w:18,d:18}),y:0,
      isActive:()=>true,onSolved:()=>{}
    }),/injected-surface-failure/);
    assert.equal(unregisteredBlocks.length-partialBefore,3,'Three registered source blocks are released when a late climbing support fails');
    assert.equal(state.controls.length,0,'A half-built puzzle cannot leave an interactable brazier or dispenser');
  }
  return room.variant+'/'+room.netVariant;
}
const combinations=new Set(Array.from({length:16},(_,seed)=>test(seed,24)));
assert.equal(combinations.size,16,'Four independent pillar triggers and four independent net triggers must generate sixteen stable combinations');
for(let seed=0;seed<16;seed++)test(seed,18); // Minimum-sized production rooms must preserve four distinct pushable paths.
console.log('PASS Find the Blocks: 16 native mechanism combinations, 4 blocks/plates, real fire/ice/ledge, reachable push paths, scoped cleanup');
const generated=[];for(let seed=0;seed<60;seed++)generated.push(test(seed,18,true));
assert(generated.some(p=>new Set(p.blocks.map(b=>b.kind)).size<4),'release types can repeat');
assert(generated.some(p=>!p.blocks.some(b=>b.kind==='climb')&&!p.fire?.steps),'stair-free rooms occur');
assert(generated.some(p=>p.fire?.steps),'a dedicated elevated fire slot occurs');
assert(generated.some(p=>p.blocks.filter(b=>b.variant==='witchBomb').length>1),'one reusable dispenser supports several bomb targets');
console.log('PASS 60 generated compound chambers: repeated sources, four distinct push routes, saved completion and scoped cleanup');


// The integrated ruin workflow already executes this file; exercise all shared slot families too.
require('./test-ruin-puzzle-slots.js');
