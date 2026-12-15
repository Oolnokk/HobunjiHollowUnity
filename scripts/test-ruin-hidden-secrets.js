'use strict';
// Optional dungeon secrets use their own RNG, room state and collision registry.
const assert=require('node:assert/strict');
const api=require('../docs/js/ruin-hidden-secrets.js');
global.window=global;
require('../docs/js/area-footprint-blockers.js'); // Test the registry normal player movement actually uses.
const area='map_i_dev_random_ruin';
const room={id:'floor1-E-room2',kind:'challenge-room',challenge:'pressurePlate',x:40,z:50,w:16,d:15,y:12};
assert.equal(api.planForRoom({...room,challenge:'ropeChain'},0,'tothal'),null);
assert.equal(api.planForRoom({...room,w:8},0,'tothal'),null);
const found={};
for(let seed=0;seed<30000;seed++){
 const spec=api.planForRoom(room,seed,'kanthic');
 if(!spec)continue;
 assert.deepEqual(api.planForRoom(room,seed,'kanthic'),spec,'same seed, same secret');
 assert(spec.corner>=0&&spec.corner<=3);
 assert(spec.tier===1||spec.tier===2);
 assert(spec.babies>=0&&spec.babies<=3);
 const category=spec.kind==='closet'?'closet:'+spec.trigger:spec.kind==='suspended'?'suspended:'+spec.suspension:spec.kind||'nest';
 found[category]??=seed;
 if(spec.babies>0)found.babies??=seed;
}
for(const key of ['pillar','closet:projectile','closet:fire','closet:melody','suspended:ice','suspended:net','nest','babies'])
 assert(Number.isInteger(found[key]),'missing deterministic '+key);
class Group{
 constructor(){this.children=[];this.parent=null;this.position={set(x,y,z){Object.assign(this,{x,y,z})},y:0};
 this.rotation={};this.scale={y:1,setScalar(n){this.y=n;}};this.userData={};this.visible=true;}
 add(child){child.parent?.remove(child);this.children.push(child);child.parent=this;}
 remove(child){this.children=this.children.filter(v=>v!==child);child.parent=null;}
 traverse(fn){fn(this);for(const child of this.children)child.traverse(fn);}
}
class Mesh extends Group{constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
class Geometry{dispose(){}}
class Material{constructor(opts){Object.assign(this,opts);}dispose(){}}
global.THREE={Group,Mesh,BoxGeometry:Geometry,CylinderGeometry:Geometry,MeshBasicMaterial:Material};
const materialSpecs=[]; // Verify actual authored stone texture/color-fill settings, not only color literals.
global.ProceduralFurniture={makePartMaterial:spec=>{
  materialSpecs.push(spec);
  return new Material({sourceTexture:spec.materialTexture,fillMode:spec.materialFillMode,
    fillColor:spec.materialFillColor,opacity:spec.surfaceOpacity??1});
}};
global.HobunjiSurfaceStretchUV={mapMesh(mesh,settings){
  assert.equal(settings.label,'ruin-side-treasure-stone');
  mesh.userData.uvMapped=true;return {ok:true};
}}; // Each generated box must use the main puzzle's connected-surface UV mapping.
let authoredIceCount=0,ropeNetCount=0; // Confirm secret covers reuse existing ice growth and rope_long atlas modules.
global.DungeonDoorIceCoverage={create({parent,groundY,seed}){
  authoredIceCount++;
  assert.equal(groundY,room.y);assert(seed.includes('ice-cover'));
  const authoredLayer=new Mesh(new Geometry(),new Material({artSource:'IceStalagmiteCoverage'}));
  parent.add(authoredLayer);return {iceLayer:authoredLayer,ownsLayer:true};
}};
global.DungeonRopeArt={createNetFrustum(w,d,drop,bottomScale){
  ropeNetCount++;
  assert(w>1&&d>1&&Math.abs(drop-1.75)<1e-8);
  assert.equal(bottomScale,1,'a floor-standing net must not taper through its treasure chest');
  const net=new Mesh(new Geometry(),new Material({artSource:'assets/objectsprites/rope_long.png'}));
  net.userData.dungeonNetAtlas='assets/objectsprites/rope_long.png';
  net.userData.dungeonNetBottomScale=bottomScale;
  return net;
}};
global.DynamicSurfaces={
 registerSurface(x){this.ids.add(x.id);this.surfaces.set(x.id,x);},
 registerBlocker(x){this.ids.add(x.id);this.blockers.set(x.id,x);},
 remove(id){this.ids.delete(id);this.blockers.delete(id);this.surfaces.delete(id);},
 sampleSupport:()=>({y:room.y}),ids:new Set(),blockers:new Map(),surfaces:new Map(),
}; // The real walkable floor and scoped blockers share one placement authority.
global.DevRandomRuinDungeonChests={create(o){
 const group=new Group();group.position.set(o.x,o.y,o.z);o.parent.add(group);
 return {group,opened:false,control:{kind:'dungeonChest'}};}};
const projectiles=new Set();
global.DevRandomRuinSimplePuzzles={hasActiveRuinState:()=>true,
 registerExternalProjectileTarget(t){projectiles.add(t);return()=>projectiles.delete(t);}};
const fire=new Map();
global.DungeonFire={registerTarget(t){fire.set(t.id,t);return t.id;},unregisterTarget(id){fire.delete(id)}};
let feetY=12,player={x:43,z:53}; // Scenario controls simulate stacked floor fire and remote instrument input.
let flames=0,flameUpdates=0; // Source flame participates in the room lifecycle.
require('../docs/js/persistent-ground-fire.js');
const groundFire=global.PersistentGroundFire; // Run the production height query and patch deduplication.
const fireActors=[12,17,22].map(shaftSupportY=>({x:0,y:0,health:10,shaftSupportY})); // Three actors stand at the same test tile on distinct floors.
const burned=[]; // Check that adding overlapping patches does not multiply damage across floors.
const pushBlocks=new Set();
let resetRequests=0; // Verify the room's explicit aimed recovery delegates only its own stones.
global.DevRandomRuin={resetBroodPushBlocks(blocks){assert.equal(blocks.length,2);assert(blocks.every(b=>pushBlocks.has(b)));resetRequests++;return true;},registerLabPushBlock(block,step){assert.equal(step,.5);pushBlocks.add(block);return true;},unregisterLabPushBlock(block){pushBlocks.delete(block);}};
global.ResourceSystem={addAffliction:actor=>burned.push(actor)};
groundFire.init({TILE:1,getCurrentArea:()=>area,getSplashEntities:()=>fireActors});
global.PersistentGroundFire={...groundFire,attachCampfireFlame(anchor){
  assert(anchor.parent,'permanent fire is mounted with the puzzle');
  flames++;
  return {update(){flameUpdates++;},dispose(){flames--;}};
}};
global.RuinInteractionAudio={watchPlate(){}};
let notesReceived=0,melodyListener=null; // Confirms one secret score cannot receive a different plate's notes.
global.PuzzleCaveMelody={ruinDifficulty:()=>3,generate:()=>({notes:[{index:1}],bpm:90}),
 createSession:(_song,cbs)=>({step(){},note(){notesReceived++;},stop(){},solve:()=>cbs.onSolved()})};
global.RuinMelodyGlyphDecal={create:()=>({dispose(){}})};
global.PuzzleCavePlateArt={decorate:(_THREE,plate,settings)=>{
  assert.equal(plate.material.sourceTexture,'carved_smooth.png','Hao\'uun stone plate uses the real ruin texture');
  assert.equal(settings.radius,.46);
  return {dispose(){}};
}};
global.addEventListener=(_type,callback)=>{melodyListener=callback;};
global.removeEventListener=(_type,callback)=>{if(melodyListener===callback)melodyListener=null;};
const sleepMounts=[]; // Track shared sleep controller delegation, not the removed flying-rig animation.
global.SkeeriRuins={paletteFor:theme=>({theme})};
global.SkeeriLivestockRegistration={genotypeForNestBaby:pickup=>pickup.palette};
const controls=new Set();
const externalNests=new Set(); // The shared hold API registers/disposes with the room.
global.DenNestSystem={
 compactNestScale:.48,
 registerExternalNest(nest){externalNests.add(nest);return()=>externalNests.delete(nest);},
 mountExternalSleepingBabies(nest,parent,placements,genes){
   sleepMounts.push({nest,placements,genes:genes()});
   for(const placement of placements){
     const root=new Group();root.position.set(...placement.position);parent.add(root);
     nest.records.push({id:placement.id,root,alphaReady:true});
   }
   nest.loaded=nest.records.length;
   return {tick(){},remove(record){record.root.parent?.remove(record.root);record.disposed=true;},
     dispose(){for(const record of nest.records){record.root.parent?.remove(record.root);record.disposed=true;}nest.loaded=0;}};
 }
};
const forcedRoom={...room,id:'guaranteed-small-room',w:9,d:11};
assert.equal(api.planForRoom(forcedRoom,0,'kanthic'),null);
for(let seed=0;seed<100;seed++){
  const plan=api.planForRoom(forcedRoom,seed,'kanthic',true);
  assert(plan&&plan.babies>=1&&plan.babies<=3&&!plan.kind,'guaranteed brood ignores chance and optional chest dimensions');
}
const forcedSecrets=[];
const sharedPalette=Object.freeze({body:'#56506b',pattern:'#555c83',eyes:'#8b35ff'}); // Shared runtime appearance passed unchanged to all hatchling rigs.
const forcedOptions={seed:0,theme:'kanthic',skeeriPalette:sharedPalette,THREE,getPlayerY:()=>feetY,getPlayerPosition:()=>player,
  addControl:c=>controls.add(c),removeControl:c=>controls.delete(c)}; // Exercise the actual generation fallback with the real secret builder.
const forced=api.ensureBrood(forcedSecrets,[{room:forcedRoom,parent:new Group()}],forcedOptions);
assert(forced?.nest&&forced.snapshot().guaranteedBrood);
assert.equal(forced.nest.palette,sharedPalette);
assert.equal(forced.snapshot().roomId,forcedRoom.id);
assert.equal(forced.snapshot().floorY,room.y);
assert.equal(forced.snapshot().broodBlock.registered,true);
assert(pushBlocks.has(forced.broodBlock));
const nestControl=forced.nest;
assert(nestControl.liveBirth,'the ordinary live-birth nest contract owns the take action');
assert.equal(forced.broodBlocks.length,2);
assert.deepEqual(forced.broodBlocks.map(b=>b.height),[.82,1.64]);
assert(forced.broodBlocks.every(b=>pushBlocks.has(b.block)));
const [shortStone,tallStone]=forced.broodBlocks;
assert(Math.abs(shortStone.homeZ-tallStone.homeZ)>=2,'nest stones never spawn side by side');
assert(Math.hypot(shortStone.homeX-tallStone.homeX,shortStone.homeZ-tallStone.homeZ)>=Math.sqrt(5),'nest stones have separate homes');
for(const stone of forced.broodBlocks){
  const bounds=stone.block.userData.broodPushBounds;
  assert.deepEqual(bounds,{minX:forcedRoom.x+1.25,maxX:forcedRoom.x+forcedRoom.w-1.25,minZ:forcedRoom.z+1.25,maxZ:forcedRoom.z+forcedRoom.d-1.25});
  assert(stone.homeX>=bounds.minX&&stone.homeX<=bounds.maxX&&stone.homeZ>=bounds.minZ&&stone.homeZ<=bounds.maxZ,'stone starts inside its recoverable wall margin');
}
const [reservedCourse]=forced.group.userData.ruinPlacementReservations;
assert(reservedCourse,'the live brood scene publishes its future push course');
for(const b of forced.broodBlocks){
  assert(b.homeX-.41>=reservedCourse.minX&&b.homeX+.41<=reservedCourse.maxX);
  assert(b.homeZ-.41>=reservedCourse.minZ&&b.homeZ+.41<=reservedCourse.maxZ);
}
assert(reservedCourse.minY===room.y&&reservedCourse.maxY===room.y+2.2,'reservation is floor-specific and includes the plinth height');
assert(reservedCourse.maxZ-reservedCourse.minZ>1.64,'reserve more than the two blocks’ current footprint');
const resetControl=[...controls].find(c=>c.kind==='skeeriNestReset');
assert(resetControl,'a real pedestal interaction provides recovery');
player={x:forced.nest.x,z:forced.nest.z+.7};feetY=room.y;
assert.equal(resetControl.available(),false,'unmoved stones do not need reset');
const movedStone=forced.broodBlocks[1];
movedStone.block.position.z=movedStone.homeZ-.5;
assert.equal(resetControl.available(),true,'ground-level approach can reset displaced stones');
assert.equal(resetControl.onPress(),true);assert.equal(resetRequests,1);
feetY=room.y+1.64;assert.equal(resetControl.onPress(),false,'cannot reset while standing on a stone');
feetY=room.y;player={x:movedStone.block.position.x,z:movedStone.block.position.z};
assert.equal(resetControl.available(),true,'a displaced stone also supplies a local escape prompt');
assert.equal(resetControl.inputAction,'itemAction2','recovery does not reserve a weapon or navigation button');
player={x:forcedRoom.x+forcedRoom.w+1,z:forced.nest.z};assert.equal(resetControl.onPress(),false,'stale remote input is rejected');
global.Combat={deps:{player:{_freeJump:{phase:'air'}}}};player={x:forced.nest.x,z:forced.nest.z+.7};
assert.equal(resetControl.available(),false,'airborne recovery is hidden');delete global.Combat;
movedStone.block.position.z=movedStone.homeZ;
assert([...DynamicSurfaces.surfaces.values()].every(s=>s.noClimb===true),'all three surfaces reject auto-mantling');
player={x:forced.nest.x,z:forced.nest.z};feetY=room.y;
assert.equal(nestControl.available(),false,'nest cannot be reached through the platform');
assert.equal(nestControl.acquire(0),false,'direct/stale input cannot take a baby through stone');
feetY=room.y+1.64;assert.equal(nestControl.available(),false,'standing on the taller block is not enough');
feetY=room.y+2.2;assert.equal(nestControl.available(),true,'standing on the shelf permits normal aimed collection');
global.Combat={deps:{player:{climbing:true}}};
assert.equal(nestControl.available(),false,'an unfinished mantle cannot collect a nest');
delete global.Combat;
assert.equal(AreaFootprintBlockers.blocksBox(area,forced.nest.x,forced.nest.z,.15,room.y),true,'plinth blocks below its top');
assert.equal(AreaFootprintBlockers.blocksBox(area,forced.nest.x,forced.nest.z,.15,room.y+2.2),false,'the top itself is standable');
assert([...DynamicSurfaces.surfaces.values()].every(s=>s.scope==='ruin-brood-climb'),'brood surfaces have an explicit layered-room support scope');
player={x:forced.nest.x+3,z:forced.nest.z};assert.equal(nestControl.available(),false);
feetY=room.y;
assert([...DynamicSurfaces.surfaces.values()].some(s=>s.topY===room.y+2.2));
assert([...DynamicSurfaces.surfaces.values()].some(s=>s.topY===room.y+.82));
assert([...DynamicSurfaces.surfaces.values()].some(s=>s.topY===room.y+1.64));
assert.equal(forcedSecrets.length,1);
assert.equal(api.ensureBrood(forcedSecrets,[],forcedOptions),forced,'existing broods are not duplicated');
const goalRoom={...forcedRoom,id:'fallback-goal',kind:'brazier-chamber',challenge:null,x:80};
const occupiedRoom={roomId:forcedRoom.id,babies:0}; // The only safe challenge already has a cache.
const occupiedSecrets=[occupiedRoom];
const goal=api.ensureBrood(occupiedSecrets,[{room:forcedRoom,parent:new Group()},{room:goalRoom,parent:new Group()}],forcedOptions);
assert.equal(goal.roomId,goalRoom.id,'a brazier room supplies the brood when every challenge room is occupied');
goal.dispose();
assert.equal([...global.DynamicSurfaces.blockers.values()].find(b=>b.id.endsWith(':brood-plinth')).maxY,room.y+2.2);
forced.dispose();
assert.equal(resetControl.onPress(),false,'disposed reset cannot act');
assert(!controls.has(resetControl),'reset control is removed with the room');
assert.equal(pushBlocks.size,0,'room disposal unregisters both sliding stones');
assert.equal(externalNests.size,0,'room disposal removes both external nest hold targets');
const retryRoom={...forcedRoom,id:'retry-corner'};
const nominal=api.planForRoom(retryRoom,0,'kanthic',true).corner^3; // Block the first choice and require a different corner.
global.DevRandomRuinTileOccupancy={solidAt:(x,z)=>((x<retryRoom.x+retryRoom.w/2?0:1)|(z<retryRoom.z+retryRoom.d/2?0:2))===nominal};
const retry=api.ensureBrood([],[{room:retryRoom,parent:new Group()}],forcedOptions);
assert(retry?.nest,'a blocked preferred corner must not eliminate a guaranteed brood');
assert.notEqual(((retry.nest.x<retryRoom.x+retryRoom.w/2?0:1)|(retry.nest.z<retryRoom.z+retryRoom.d/2?0:2)),nominal);
retry.dispose();
delete global.DevRandomRuinTileOccupancy;
// Reverse the construction order: a real unregistered furniture mesh occupies the preferred lane.
const occupiedParent=new Group(),existing=new Group(),nativeScene=new Group();
nativeScene.isScene=true;nativeScene.add(occupiedParent); // The actual native composer is a sibling of the checkpoint root.
const nearX=(nominal&1)===0?retryRoom.x+1.5:retryRoom.x+retryRoom.w-1.5; // Reflected lane midpoint.
const nearZ=retryRoom.z+retryRoom.d/2;
existing.name='checkpoint-brazier';existing.isMesh=true;existing.matrixWorld={};
existing.geometry={boundingBox:{clone:()=>({min:{x:nearX-.29,y:room.y,z:nearZ-.29},max:{x:nearX+.29,y:room.y+.6,z:nearZ+.29},applyMatrix4(){return this;}})}};
nativeScene.add(existing);THREE.Box3=function(){};
const relocated=api.ensureBrood([],[{room:retryRoom,parent:occupiedParent}],forcedOptions);
assert(relocated?.nest,'another course must be found rather than obstructed');
const actual=relocated.snapshot().broodReservation;
assert(nearX+.29<=actual.minX||nearX-.29>=actual.maxX||nearZ+.29<=actual.minZ||nearZ-.29>=actual.maxZ,
  'actual existing furniture geometry must not intersect the planned swept course');
relocated.dispose();delete THREE.Box3;
const priorSupport=global.DynamicSurfaces.sampleSupport;
global.DynamicSurfaces.sampleSupport=()=>null;
assert.equal(api.ensureBrood([],[{room:retryRoom,parent:new Group()}],forcedOptions),null,'a genuinely unsupported map must be rejected rather than mounting a floating brood');
global.DynamicSurfaces.sampleSupport=priorSupport;
assert.equal(controls.size,0);
assert.equal(global.DynamicSurfaces.blockers.size,0);
// Exercise deterministic generation over the minimum supported dimensions and normal wing sizes.
const observedHomes=new Set();
for(const [w,d] of [[6,6],[9,9],[9,15],[15,9],[19,15]]){
  for(let seed=0;seed<16;seed++){
    const testRoom={...forcedRoom,id:'course-'+w+'-'+d,w,d};
    const owner=api.create({...forcedOptions,room:testRoom,parent:new Group(),seed,forceBrood:true});
    assert(owner?.nest,'flat supported room has a valid course: '+w+'x'+d+' seed '+seed);
    const snap=owner.snapshot(),stones=snap.broodBlocks.map(b=>({x:b.homeX,z:b.homeZ}));
    const routes=snap.broodRoutes;
    observedHomes.add(JSON.stringify(stones));
    assert(Math.abs(stones[0].z-stones[1].z)>=2);
    assert(Math.hypot(stones[0].x-stones[1].x,stones[0].z-stones[1].z)>=Math.sqrt(5));
    for(let i=0;i<2;i++){
      for(const waypoint of routes[i]){
        const dx=waypoint.x-stones[i].x,dz=waypoint.z-stones[i].z;
        assert(!dx||!dz,'all waypoints follow the native cardinal lattice');
        assert.equal((Math.abs(dx)+Math.abs(dz))%.5,0);
        const sx=Math.sign(dx),sz=Math.sign(dz);
        for(let n=0;n<(Math.abs(dx)+Math.abs(dz))/.5;n++){
          // A real player-sized stance must fit behind the face and not intersect the other stone.
          const px=stones[i].x-sx*.72,pz=stones[i].z-sz*.72;
          assert(px>=testRoom.x+.28&&px<=testRoom.x+w-.28&&pz>=testRoom.z+.28&&pz<=testRoom.z+d-.28);
          assert(Math.abs(px-stones[1-i].x)>=.69||Math.abs(pz-stones[1-i].z)>=.69);
          stones[i].x+=sx*.5;stones[i].z+=sz*.5;
          assert(stones[i].x>=testRoom.x+1.25&&stones[i].x<=testRoom.x+w-1.25);
          assert(stones[i].z>=testRoom.z+1.25&&stones[i].z<=testRoom.z+d-1.25);
        }
      }
    }
    assert.equal(Math.abs(stones[0].x-stones[1].x),1);
    assert.equal(stones[0].z,stones[1].z);
    assert(Math.abs(Math.abs(stones[1].z-snap.nestPosition.z)-1.05)<1e-8,'matches physically tested final jump geometry');
    owner.dispose();
  }
}
assert(observedHomes.size>8,'different dimensions and seeds produce varied homes');
assert.equal(pushBlocks.size,0,'all multi-seed test courses release their native push registrations');
const noFloorSeed=found['closet:melody']; // A moving/raised, unreachable plate must be rejected, never painted into the air.
global.DynamicSurfaces.sampleSupport=()=>({y:room.y+2});
assert.equal(api.create({room,seed:noFloorSeed,theme:'kanthic',parent:new Group(),THREE}),null,
  'optional melody puzzles never spawn on a platform raised above the advertised floor');
global.DynamicSurfaces.sampleSupport=()=>({y:room.y});
for(const [key,seed] of Object.entries(found)){
 feetY=12;player={x:43,z:53};
 const owner=api.create({room,seed,theme:'kanthic',parent:new Group(),THREE,
  getPlayerY:()=>feetY,getPlayerPosition:()=>player,
  addControl:c=>controls.add(c),removeControl:c=>controls.delete(c)});
 assert(owner);
 const secretStone=[];
 owner.group.traverse(node=>{
   if(node.userData?.ruinSecretTexturedStone){
     secretStone.push(node);
     assert.equal(node.material?.sourceTexture,'carved_smooth.png',
       'every secondary mechanism, seal, pillar and nest column uses the authored stone PNG');
     assert.equal(node.userData.uvMapped,true,'every authored stone has its connected-surface UV mapping');
   }
 });
 assert(secretStone.length>=1,'every optional secret has visible textured masonry');
 if(key.startsWith('suspended:')){
   const cover=[...global.DynamicSurfaces.blockers.values()].find(b=>b.id.endsWith(':cache-cover'));
   assert(cover?.enabled(),'the visible loot cover must physically block the unopened cache');
 }
 if(key==='suspended:ice'){
   assert(owner.icePlacement?.iceLayer,'ice reward cover uses authored Tothal ice growth');
   assert.equal(owner.cover.children.find(child=>child.name?.includes('secret-ice-growth-seed'))?.visible,false,
     'authored faceted ice replaces the placeholder ice box instead of rendering both');
 }
 if(key==='suspended:net'){
   assert(owner.cover.children.some(node=>node.userData?.dungeonNetAtlas==='assets/objectsprites/rope_long.png'),
     'net reward cover uses the same original rope_long atlas as the main dungeon ropes');
   assert.equal(owner.cover.children.filter(node=>node.name?.includes('grounded-column')).length,4,
     'four stone columns actually support the rope net rather than leaving floating strands');
 }
 owner.tick(.05);
 if(key==='pillar'||key==='closet:projectile'||key==='suspended:net'||key==='suspended:ice'){
   assert.equal(owner.targets.length,1);owner.targets[0].onHit();assert(owner.unlocked);
 }
 if(key==='closet:fire'){
   const gate=owner.gate.position;
   const source=owner.ignitionSource;
   const blocked=(point,y=undefined,scope=area)=>AreaFootprintBlockers.blocksBox(scope,point.x,point.z,.15,y);
   assert(source&&Math.hypot(source.x-owner.firePoint.x,source.z-owner.firePoint.z)>=Math.max(5,Math.min(room.w,room.d)*.4),'fire source requires a room-scale trip');
   assert.equal(flames,1);
   assert(flameUpdates>0);
   assert(owner.group.children.some(node=>node.children.some(part=>part.userData.fireHazard)),
     'the permanent flame exposes a torch-strike ignition hitbox');
   assert(blocked(gate)&&blocked(owner.firePoint)&&blocked(owner.chest.group.position)&&blocked(source));
   assert(!blocked(gate,room.y+5)&&!blocked(gate,room.y-5)&&!blocked(gate,room.y,'other-area'));
   assert.equal(owner.chest.control.available(),false);
   const patch={...owner.firePoint,area,y:room.y+5}; // Same X/Z one story above the fire switch.
   assert(groundFire.ignite(patch));
   feetY=30;owner.tick(.05);
   assert(!blocked(gate)&&!owner.unlocked,'the alcove collider does not extend to a different story');
   feetY=room.y;owner.tick(.05);
   assert(!owner.unlocked,'a patch on a different story cannot light the brazier even while the player is on the correct floor');
   assert(groundFire.ignite({...patch,y:room.y}));
   assert.equal(groundFire.debugSnapshot().count,2,'stacked fire patches at the same X/Z coexist');
   for(const actor of fireActors){actor.x=patch.x;actor.y=patch.z;}
   groundFire.update(.36);
   assert.deepEqual(burned.map(actor=>actor.shaftSupportY).sort((a,b)=>a-b),[12,17],'ground fire burns each actor only on its patch floor');
   owner.tick(.05);
   assert(owner.unlocked,'ground fire on the correct floor unlocks the brazier');
   assert.equal(owner.ember.material,owner.fireVessel.material,'ground fire lights the same ember as a torch');
   assert(blocked(gate),'the door remains solid until it clears the opening');
   for(let i=0;i<12;i++)owner.tick(.05);
   assert(!blocked(gate)&&blocked(owner.chest.group.position));
   assert(owner.chest.control.available());
   groundFire.clear();
 }
 if(key==='closet:melody'){
   assert(owner.melody&&melodyListener,'native timed score and note event listener are present');
   const noteEvent={detail:{area:'map_i_dev_random_ruin',noteIndex:1,pressedAtMs:100}};
   melodyListener(noteEvent);assert.equal(notesReceived,0,'distant music cannot feed a hidden score');
   player={x:owner.platePoint.x,z:owner.platePoint.z};
   feetY=30;melodyListener(noteEvent);assert.equal(notesReceived,0,'other story cannot feed a hidden score');
   feetY=12;melodyListener(noteEvent);assert.equal(notesReceived,1,'notes at the correct plate reach the judge');
   owner.melody.solve();assert(owner.unlocked);
 }
 if(key==='suspended:net')assert.equal(owner.cover.position.y,room.y+1.75,
   'net spans from its four grounded supporting columns down to the floor');
 if(key.startsWith('suspended:')){
   const cover=[...global.DynamicSurfaces.blockers.values()].find(b=>b.id.endsWith(':cache-cover'));
   assert.equal(cover?.enabled(),false,'solving a cache unregisters its effective ice/net collision immediately');
   assert.equal(owner.chest.group.position.y,room.y,'an optional prize chest starts on the physical room floor');
   assert.equal(owner.cover.visible,false,'the struck ice/net cover gives way without any floating reward animation');
   assert(Math.abs(owner.targets[0].object.position.x-owner.chest.group.position.x)>.6,
     'projectile clasp must be outside the grounded ice/net cover rather than embedded inside');
 }
 if(owner.chest&&key!=='nest'&&key!=='babies')assert.equal(owner.chest.control.available(),owner.unlocked&&owner.gateProgress>=.98,
   'optional chest cannot be opened until its real switch is solved and its gate has opened');
 if(owner.plate)assert.equal(owner.plate.position.y,room.y+.07,'melody trigger is flush on the room floor');
 assert.equal(owner.snapshot().art.stone,'carved_smooth.png','mobile debug identifies the shared authored masonry texture');
 if(key==='suspended:ice')assert.equal(owner.snapshot().art.cover,'authored-ice-growth');
 if(key==='suspended:net')assert.equal(owner.snapshot().art.cover,'assets/objectsprites/rope_long.png');
 assert.equal(owner.snapshot().babies,owner.babies);
 assert([...controls].filter(c=>c.kind==='ruinSkeeriNest').every(c=>c.claimAction1!==true),
   'inspecting the hidden brood must not steal weapon Action 1');
 owner.dispose();
 assert.equal(global.DynamicSurfaces.ids.size,0);
 assert.equal(global.DynamicSurfaces.blockers.size,0,'no hidden cache leaves collision behind after unloading');
 assert.equal(AreaFootprintBlockers.providerIds().length,0);
 assert.equal(flames,0);
 assert.equal(projectiles.size,0);
 assert.equal(fire.size,0);
 assert.equal(controls.size,0);
}
assert(authoredIceCount>0,'optional Tothal secrets invoke the real ice growth adapter');
assert(ropeNetCount>0,'optional net secrets invoke the shared sprite atlas');
assert(materialSpecs.every(spec=>spec.materialTexture==='carved_smooth.png'),
  'all per-secret authored material instances use the same ruin texture');
assert(materialSpecs.some(spec=>spec.materialFillMode==='always'&&spec.materialFillColor==='#b08d57'),
  'accent fittings recolor the PNG itself rather than being flat bronze rectangles');
assert(materialSpecs.some(spec=>spec.materialFillMode==='never'),
  'structural masonry retains the original unfilled carved stone texture');
// Check delegation and the actual placement of the compact sleeping brood.
const seed=found.babies,brood=api.create({room,seed,theme:'kanthic',parent:new Group(),THREE,
  getPlayerY:()=>12,getPlayerPosition:()=>({x:43,z:53}),
  addControl:c=>controls.add(c),removeControl:c=>controls.delete(c)});
Promise.resolve().then(()=>Promise.resolve()).then(()=>{
  assert.equal(brood.nest.loaded,brood.babies,'all sleeping babies resolve into their grounded plinth');
  assert.equal(brood.nest.records.length,brood.babies,'one visible record per live baby');
  assert.equal(brood.nest.shelf.position.y,room.y+1.1,'the physical nest pedestal is built up from ground level');
  brood.tick(.05);
  const mounted=sleepMounts.find(entry=>entry.nest===brood.nest);
  assert(mounted,'brood delegates to shared sleeping baby controller');
  assert.equal(mounted.genes,brood.nest.palette);
  assert.equal(brood.nest.mesh.scale.y,.48,'one-tile nest scale');
  assert(mounted.placements.every(p=>(p.sizeMultiplier??1)===1),'compact ruin nests retain standard baby proportions');
  assert(mounted.placements.every(p=>Math.abs(p.position[1]-(room.y+2.2+.12*(.48/.67)))<1e-9),'babies sit above the shelf');
  const records=brood.nest.records.slice();
  brood.dispose();
  assert(records.every(r=>r.disposed&&!r.root.parent),'room unload releases sleeping avatars');
  assert.equal(controls.size,0);
  assert.equal(global.DynamicSurfaces.ids.size,0);
  console.log('Hidden ruin secrets: deterministic generation, reachable switches, folded Skeeri, and cleanup PASS');
}).catch(error=>{console.error(error);process.exitCode=1;});
