'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const read=path=>fs.readFileSync(path,'utf8');
const json=path=>JSON.parse(read(path));
const bomb=json('docs/config/furniture-authored/hronalWitchBomb.json');
const tube=json('docs/config/furniture-authored/witchBombCeilingTube.json');
const audioConfig=read('docs/config/scratchbones-config.js'); // Verifies the production cue mapping and shipped recording.
assert(fs.existsSync('docs/assets/audio/sfx/sfx_lowblast.mp3'),'Witch-bomb lowblast recording must ship with the game');
assert(/"witchBombBlast":\s*\{[^}]*"url":\s*"assets\/audio\/sfx\/sfx_lowblast\.mp3"[^}]*"preload":\s*true/s.test(audioConfig),'dedicated Witch-bomb cue must map to the preloaded lowblast recording');
assert(/"witchBombGroundHit":\s*\{[^}]*"url":\s*"assets\/audio\/sfx\/combat\/sfx_blunt_hit_large\.mp3"[^}]*"preload":\s*true/s.test(audioConfig),
 'the landing cue reuses the existing large blunt impact recording in the positional object mixer');
const index=json('docs/config/furniture-authored/index.json');

assert.equal(bomb.key,'hronalWitchBomb');
assert.equal(bomb.parts.length,1,'the Witch-bomb remains the authored single stone sphere');
const sphere=bomb.parts[0];
assert.equal(sphere.kind,'sphere');
assert.deepEqual([sphere.transform.sx,sphere.transform.sy,sphere.transform.sz],[.45,.45,.45]);
assert.equal(sphere.patternSurfaces.length,1);
const glyph=sphere.patternSurfaces[0];
assert.equal(glyph.mode,'engraving');
assert.equal(glyph.selector,'all','all sphere triangles must receive the Harlyao engraving');
assert.equal(glyph.patternId,'harlyao_glyph_entropy');
assert.equal(glyph.glowColor,'#ff7417');
assert(glyph.glowIntensity>0,'the rune has a non-zero orange emissive pass');
assert(glyph.glowPulseSpeed>0,'the glyph can pulse');
assert(bomb.carryable.enabled);
assert(bomb.carryable.handTargets.left&&bomb.carryable.handTargets.right,'player and enemy hands use the authored two-hand grip');
assert.equal(bomb.carryable.enemyHoldAnchor.scale,.82);

assert.equal(tube.puzzle.role,'mechanism');
assert.equal(tube.puzzle.behavior,'witchBombDispenser');
assert.equal(tube.puzzle.bombFuseSeconds,20);
assert(tube.bombTubeExit,'the bomb spawns at an authored point below the ceiling tube');
for(const key of ['hronalWitchBomb','witchBombCeilingTube'])
  assert(index.furniture.some(item=>item.key===key),key+' is in the canonical furniture index');

const window={};
vm.runInNewContext(read('docs/js/furniture-puzzle-properties.js'),{window});
const api=window.FurniturePuzzleProperties;
assert(api.MECHANISMS.includes('witchBombDispenser'));
const normalized=api.normalizePuzzle(tube.puzzle);
assert.equal(normalized.behavior,'witchBombDispenser');
assert.equal(normalized.bombFuseSeconds,20);
assert.equal(api.normalizePuzzle({...tube.puzzle,bombFuseSeconds:999}).bombFuseSeconds,120);
assert.equal(api.normalizePuzzle({...tube.puzzle,bombFuseSeconds:-3}).bombFuseSeconds,1);

const runtime=read('docs/js/furniture-puzzle-runtime.js');
assert(runtime.includes("puzzle.behavior === 'witchBombDispenser'"));
assert(runtime.includes('window.HronalWitchBombs?.dispenseFromMechanism?.(object)'));
assert(runtime.includes('witchBombDispenseRequested'),'each activation requests one dispense, not one per animation frame');

const bombs=read('docs/js/hronal-witch-bombs.js');
assert(bombs.includes('function registerDispenser('));
assert(bombs.includes('function unregisterDispenser('));
assert(bombs.includes('if (active&&!active.exploded) return false'),'each ceiling tube must reject a second live payload');
assert(bombs.includes('dispenser.dispensing=true'),'concurrent activator signals cannot start overlapping async spawns');
assert(bombs.includes('fuseSeconds:clamp(options.fuseSeconds??DEFAULT_FUSE_SECONDS,1,120)'));
assert(bombs.includes('bomb.spawnedAtMs=now()'),'the fuse begins at physical spawn time');
assert(bombs.includes('knockbackPxS'),'each variant carries its own blast knockback');
assert(bombs.includes('burningHealth'),'the Hronal variant keeps its burning Health');
assert(bombs.includes('triggerBurdenBlastAt'),'non-Witch explosive burdens still participate in chain reactions');
assert(bombs.includes('registerBreakable'),'breakable props have an explicit, opt-in destruction registration');
assert(bombs.includes('spawnCarriedByEnemy'));
const bandit=read('docs/js/combat/combat-bandit.js');
assert(!bandit.includes('|| !!c.mineWyrmWitchType'),'mine Wyrm-witches never receive ruin-specific Witch-bombs by default');
const demolitionist=read('docs/js/combat/combat-minion.js');
assert(demolitionist.includes('async function makeDemolitionist(options = {})'),'Harlyao Demolitionist is a separate explicit Minion archetype');
assert(demolitionist.includes("if (options.ruinEncounter !== true)"),'Demolitionists cannot be spawned through the normal non-ruin Minion path');
assert(demolitionist.includes("enemyClass:'harlyao-demolitionist'"));
assert(demolitionist.includes('carriesHronalWitchBomb:true'),'the Demolitionist receives the real authored Witch-bomb');
assert(demolitionist.includes('weaponKey:null, rangedWeaponKey:null'),'the Demolitionist has no competing weapon while carrying the bomb');
assert(demolitionist.includes('makeDemolitionist,'));
const sourceData=read('docs/tools/enemy-loadout-editor/source-data.js');
assert(sourceData.includes("['harlyao-demolitionist', 'Harlyao Demolitionist', 'Undead']"));
assert(bandit.includes('opts.carriesHronalWitchBomb === true'),'a ruin-specific Harlyao skeleton spawner can explicitly opt into the carrier path');
assert(bandit.includes('opts.extra?.witchBombFuseSeconds'),'spawn-specific fuse duration is forwarded to the carrier');
assert(bandit.includes("c.carriesHronalWitchBomb === true"));
assert(bandit.includes('spawnCarriedByEnemy?.(c'));
assert(bombs.includes('function clearEnemyGrip('),'enemy hand ownership has an explicit cleanup helper');
assert(bombs.includes('bomb.onPickup=record=>{try{previousPickup?.(record);}finally{clearEnemyGrip(record);}}'),'player pickup clears the previous carrier hand target');
assert(bombs.includes('bomb.onLost=(record,cause)=>{try{previousLost?.(record,cause);}finally{clearEnemyGrip(record);}}'),'burden loss clears the previous carrier hand target');
assert(bombs.includes("clearEnemyGrip(bomb); // An explosion must release the carrier's procedural two-hand target"),'detonation clears enemy hand state before removing the mesh');
assert(bombs.includes('landingHazard(bomb,position)'),'settled bombs use the same height-aware hazard policy as falling bombs');
assert(bombs.includes("glow:'#ff7417'"),'the Hronal glyph glow colour is unchanged');

const carry=read('docs/js/shattercasks.js');
assert(carry.includes('onPickup:typeof options.onPickup'));
assert(carry.includes('onDrop:typeof options.onDrop'));
assert(carry.includes('onLost:typeof options.onLost'));
assert(carry.includes('fallGroundY:typeof options.fallGroundY'));
assert(carry.includes('function triggerBurdenBlastAt'));
assert(carry.includes('function activeBurdenRecords')===false,'the existing Burden registry API is exposed without introducing a duplicate implementation');
assert(carry.includes('activeBurdenRecords:(mapId=area())=>'));
const blast=carry.slice(carry.indexOf('  function applyBlast('),carry.indexOf('  function triggerBurdenBlastAt('));
assert(blast.includes('options.burningHealth'));
assert(blast.includes('options.knockbackPxS'));
assert(blast.includes('Math.max(8,24*(1-dist/radius))'),'ordinary Shattercask Footing loss keeps its old minimum');

const hands=read('docs/js/procedural-hand-frame-driver.js');
assert(hands.includes('proceduralHeldItemTarget'));
const html=read('docs/index.html');
assert(html.includes('js/hronal-witch-bombs.js?v='));
assert(html.includes('js/key-statues.js?v='));
assert(/furniture-pattern-surfaces\.js\?v=[A-Za-z0-9_-]+/.test(html));

(async()=>{
 class RuntimeVector3 {
  constructor(x=0,y=0,z=0){this.set(x,y,z);}
  set(x,y,z){Object.assign(this,{x,y,z});return this;}
  add(other){this.x+=other.x;this.y+=other.y;this.z+=other.z;return this;}
  copy(other){return this.set(other.x,other.y,other.z);}
  normalize(){return this;}
 }
 class RuntimeGroup {
  constructor(geometry,material){
   this.isObject3D=true;this.position=new RuntimeVector3();this.userData={};this.parent=null;this.children=[];
   this.scale={setScalar(){}};this.quaternion={setFromUnitVectors(){},identity(){}};
   this.geometry=geometry;this.material=material;this.instanceMatrix={};
  }
  add(child){child.parent=this;this.children.push(child);}
  remove(child){this.children.splice(this.children.indexOf(child),1);child.parent=null;}
  traverse(visit){
   visit(this);
   // Like Three.js r128, traversal captures the child count before visiting children.
   for(let i=0,count=this.children.length;i<count;i++)this.children[i].traverse(visit);
  }
  getWorldPosition(target){return target.add(this.position);}
  updateMatrix(){}
  setMatrixAt(){}
 }
 class RuntimeDisposable {
  constructor(options){Object.assign(this,options);}
  dispose(){}
 }
 const scene=new RuntimeGroup();
 scene.isScene=true;
 const burdens=new Map(),factories=new Map(),glowStates=[];
 let clock=1000,spawns=0,releases=0;
 let testArea='map_witch_bomb_runtime',testGrid=null,supportAt=null; // Mutable terrain/area fixtures exercise actual void and elevated-support decisions.
const pulses=[];
 const playedSfx=[]; // Captures the exact cue emitted when the runtime blast occurs.
 const appliedBlasts=[]; // Runtime blast payloads, not just the exported balance constant.
 const positionedSfx=[]; // Captures the actual world-space blast for dispenser, fuse and chain-reaction regression.
 const tube={isObject3D:true,id:'tube-fixture',parent:scene,
  userData:{puzzleInstanceId:'tube-fixture',authoredFurnitureData:{bombTubeExit:{x:0,y:-.88,z:0}}},
  updateWorldMatrix(){},localToWorld(point){return point.add(new RuntimeVector3(2,3,4));}};
 const runtimeWindow={
  THREE:{
   Vector3:RuntimeVector3,Group:RuntimeGroup,Mesh:RuntimeGroup,
   InstancedMesh:RuntimeGroup,Object3D:RuntimeGroup,
   SphereGeometry:RuntimeDisposable,ConeGeometry:RuntimeDisposable,MeshBasicMaterial:RuntimeDisposable,
  },
  GridTileAccessors:{getCurrentArea:()=>testArea,getActiveScene:()=>scene,getActiveGrid:()=>testGrid},
  DynamicSurfaces:{sampleSupport(...args){return supportAt?.(...args)||null;}}, // A shaft platform can exist above a bottomless base-grid tile.
  Shattercasks:{
   registerBurdenFactory(kind,factory){factories.set(kind,factory);return true;},
   async createHangingBurden(options){
    spawns++;
    const group=new RuntimeGroup();group.position.set(options.x,options.y,options.z);scene.add(group);
    const burden={...options,group,data:{carryable:{}},exploded:false,carried:false,flying:false};
    burdens.set(burden.id,burden);return burden;
   },
   releaseBurdenDownward(burden){releases++;burden.flying=true;return true;},
   releaseBurdenWithVelocity(burden,velocity,cause){burden.flying=true;burden.testLaunch={velocity,cause};return true;},
   getBurden(id){return burdens.get(id)||null;},
   discardBurden(burden){burden.exploded=true;burden.group.parent?.remove(burden.group);burden.onLost?.(burden,'discarded');return true;},
   activeBurdenRecords:(mapId=testArea)=>[...burdens.values()].filter(bomb=>bomb.mapId===mapId),
   applyBlast(mapId,x,z,options){appliedBlasts.push({mapId,x,z,...options});},triggerBurdenBlastAt(){},
  },
  DevRandomRuinTargetHum:{pulse(_point,frequency){pulses.push(frequency);}},
  FurniturePatternSurfaces:{setGlowState(_root,state){glowStates.push(state);}},
  AudioSystem:{playObjectSfxKey(key){playedSfx.push(key);},playObjectSfxKeyAt(key,x,z,mapId,y,opts){
    playedSfx.push(key);positionedSfx.push({x,z,mapId,y,reverse:!!opts?.reverse,pitch:opts?.pitch??1});
   }},
 };
 runtimeWindow.window=runtimeWindow;
 vm.runInNewContext(read('docs/js/hronal-witch-bombs.js'),{
  window:runtimeWindow,performance:{now:()=>clock},console:{warn(){}},queueMicrotask,
 });
 // A carrier on a stacked ruin floor must plant at its own support, not the global ground.
 const bombGroup=new RuntimeGroup();
 scene.add(bombGroup);bombGroup.position.set(2,13,4);
 const handRoot={userData:{proceduralHeldItemTarget:{holder:bombGroup}}};
 const carrier={scene,surfaceYOverride:()=>12,avatarRef:{handRigAvatarRoot:handRoot}};
 const carried={group:bombGroup,enemyCarrier:carrier,carried:true,mapId:testArea};
 runtimeWindow.Combat={deps:{TILE:64,getGroundYAtWorld:()=>0}};
 assert(runtimeWindow.HronalWitchBombs.dropEnemyBomb(carried));
 assert.equal(bombGroup.position.y,12.225,'planted bomb remains on the demolitionist’s actual ruin floor');
 assert.equal(carried.carried,false);
 assert.equal(handRoot.userData.proceduralHeldItemTarget,null);
 delete runtimeWindow.Combat;
 playedSfx.length=0;positionedSfx.length=0; // Independent existing tube/audio cases begin with fresh diagnostics.
 runtimeWindow.HronalWitchBombs.registerDispenser('map_witch_bomb_runtime','tube-fixture',tube,{bombFuseSeconds:7});
 const first=await runtimeWindow.HronalWitchBombs.dispenseFromMechanism(tube);
 assert(first,'ceiling tube releases a physical Witch-bomb');
 assert.deepEqual([first.group.position.x,first.group.position.y,first.group.position.z],[2,2.12,4],
  'tube exit transform is converted from local furniture space into world space');
 assert.equal(first.fuseSeconds,7,'per-dispenser fuse duration reaches the live Burden');
 const blocked=await runtimeWindow.HronalWitchBombs.dispenseFromMechanism(tube);
 assert.equal(blocked,false,'one live bomb locks its ceiling tube');
 runtimeWindow.HronalWitchBombs.tick(.016);
 const initialPulse=glowStates.at(-1);
 assert.equal(initialPulse.color,'#ff7417');
 assert(initialPulse.intensity>1&&initialPulse.pulseDepth>.6,'the fuse gives a visible warning from spawn');
 clock=7000;runtimeWindow.HronalWitchBombs.tick(.016);
 assert(glowStates.at(-1).pulseSpeed>initialPulse.pulseSpeed,'the glyph pulse accelerates as the spawn-time fuse runs down');
 assert(first.group.userData.hronalFuse.remainingSeconds<2,'live fuse debug data tracks elapsed spawn time');
 const broken=[];
 for(const name of ['throwing callback','adjacent prop']){
  const prop=new RuntimeGroup();
  prop.position.set(2,0,4);
  prop.userData.hronalBombBreakable=true;
  prop.userData.onHronalBombBreak=()=>{
   broken.push(name);
   if(name==='throwing callback')throw new Error('fixture callback failed');
  };
  scene.add(prop);
 }
 assert.equal(pulses.length,1,'a long frame that skips several glow pulses beeps only once');
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(pulses.length,1,'a tick inside the same pulse stays silent');
 clock=7300;runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(pulses.length,2,'the next glow pulse beeps again');
 assert(pulses[1]>pulses[0],'the beep climbs in pitch pulse by pulse');
 clock=8100;runtimeWindow.HronalWitchBombs.tick(.016);
 assert.deepEqual(broken,['throwing callback','adjacent prop'],'detonation processes neighboring marked props even if a callback fails');
 assert(first.exploded&&!first.group.parent,'detonation retires the physical burden');
 assert.equal(appliedBlasts[0].radius,2.4,'the actual damage and statue blast event use the tuned radius');
 assert.deepEqual(playedSfx,['witchBombBlast'],'each Witch-bomb explosion plays lowblast exactly once, never the Shattercask cue');
 assert.deepEqual(positionedSfx[0],{x:2,z:4,mapId:'map_witch_bomb_runtime',y:2.12,reverse:false,pitch:1},
   "a ceiling bomb's real height and impact position reach the shared spatial renderer");
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().blastSfxKey,'witchBombBlast','mobile debugging reports the explosion cue');
 assert(scene.children.every(child=>!child.userData.hronalBombBreakable),'all hit props are removed');
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().dispensers[0].activeBombId,null,'detonation frees the ceiling tube');
 const replacement=await runtimeWindow.HronalWitchBombs.dispenseFromMechanism(tube);
 assert(replacement&&replacement.id!==first.id,'detonating the first payload releases the dispenser for a replacement');
 assert.equal(spawns,2);assert.equal(releases,2,'each successful dispense begins a vertical downward release');
 assert.equal(replacement.onImpact(replacement,'witch-bomb-chain'),false,'a neighboring blast cannot trigger a live fuse');
 assert.equal(replacement.exploded,false);
 assert.deepEqual(playedSfx,['witchBombBlast']);
 clock+=7001;runtimeWindow.HronalWitchBombs.tick(.016);
 assert.deepEqual(playedSfx,['witchBombBlast','witchBombBlast'],'each independent fuse emits the cue once');
 assert.equal(positionedSfx.length,2,'independent fuse blasts remain separately positioned');
 assert.equal(replacement.onImpact(replacement,'witch-bomb-chain'),false,'an already exploded Witch-bomb cannot replay the sound');
 assert.equal(playedSfx.length,2,'duplicate impacts do not duplicate explosion audio');
 for(let frame=0;frame<9;frame++)runtimeWindow.HronalWitchBombs.tick(.1);
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().pooledFlashes.fire,2,
   'expired effects retain their own GPU instance buffers');
 const third=await runtimeWindow.HronalWitchBombs.dispenseFromMechanism(tube);
 assert(third,'recycled visual effects do not block physical dispenser');
 clock+=7001;runtimeWindow.HronalWitchBombs.tick(.016);
 assert(third.exploded);
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().burstPoolHits,1,
   'the next detonation reuses a retired Hronal effect');
 const fourth=await runtimeWindow.HronalWitchBombs.spawn({mapId:'map_witch_bomb_runtime',scene,x:2,y:0,z:4,fuseSeconds:1});
 const fifth=await runtimeWindow.HronalWitchBombs.spawn({mapId:'map_witch_bomb_runtime',scene,x:2,y:0,z:4,fuseSeconds:1});
 assert(fourth&&fifth,'two independent physical bombs can share one blast frame');
 const newlyBroken=[];
 const firstMarked=new RuntimeGroup();firstMarked.position.set(2,0,4);
 firstMarked.userData.hronalBombBreakable=true;
 firstMarked.userData.onHronalBombBreak=()=>{
   newlyBroken.push('old');
   const added=new RuntimeGroup();added.position.set(2,0,4);
   added.userData.hronalBombBreakable=true;
   added.userData.onHronalBombBreak=()=>newlyBroken.push('new');
   scene.add(added); // First blast can add a new breakable before the next fuse expires in the same tick.
 };
 scene.add(firstMarked);
 const scansBeforeIndependent=runtimeWindow.HronalWitchBombs.debugSnapshot().legacySceneScans;
 clock+=1001;
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.deepEqual(newlyBroken,['old','new'],
   'independent same-tick blasts discover props created by the previous blast');
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().legacySceneScans-scansBeforeIndependent,2,
   'unrelated detonations do not share a potentially stale candidate snapshot');
 assert.equal(runtimeWindow.HronalWitchBombs.BLAST_RADIUS,2.4,'all Witch-bombs share the reduced blast radius');
 assert(Math.abs(runtimeWindow.HronalWitchBombs.VARIANTS.kanthic.plasm.radius-1.4)<1e-9,'Kanthic lingering plasm shrinks with its blast');
 // Different traditions are all protected from external hits and chain blasts.
 for(const variant of ['hronal','tothal','kanthic']){
   const loose=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:2,y:.45,z:4,fuseSeconds:10,variant});
   const born=loose.spawnedAtMs;
   for(const cause of ['witch-bomb-chain','melee','weapon','projectile','carrier-hit']) assert.equal(loose.onImpact(loose,cause),false);
   assert.equal(loose.exploded,false);
   assert.equal(runtimeWindow.HronalWitchBombs.knockFromWeapon(loose,0,{x:3,z:4}),false);
   assert.equal(runtimeWindow.HronalWitchBombs.knockFromWeapon(loose,320,{x:3,z:4}),true);
   assert.equal(loose.testLaunch.velocity.x,3);
   assert.equal(loose.testLaunch.velocity.z,4);
   assert(loose.testLaunch.velocity.y>0);
   assert.equal(loose.spawnedAtMs,born);
   assert.equal(loose.fuseSeconds,10);
   assert.equal(runtimeWindow.HronalWitchBombs.knockFromWeapon(loose,640,{x:1,z:0}),false,'no double impulse while already flying');
   runtimeWindow.Shattercasks.discardBurden(loose);
 }
 // A live carried Witch-bomb must be separately targetable: the projectile detonates it
 // immediately and guarantees the carrier's death, regardless of ordinary blast armor.
 const projectileKills=[]; // Real damage adapter calls, distinct from the normal area-blast fixture.
 runtimeWindow.Combat={deps:{damageCreature(actor,amount,x,y,knockback,opts){
   projectileKills.push({actor,amount,x,y,opts});actor.health=Math.max(0,actor.health-amount);return {applied:amount};
 }}};
 const shotBomb=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:3,y:1,z:4,fuseSeconds:14,variant:'kanthic'});
 const shooter={id:'test-archer',x:3*64,y:4*64},shotCarrier={id:'live-skeeri',health:125,maxHealth:125};
 shotBomb.carried=true;shotBomb.enemyCarrier=shotCarrier;
 const blastsBeforeShot=appliedBlasts.length,soundsBeforeShot=playedSfx.length;
 assert(runtimeWindow.HronalWitchBombs.detonateFromProjectile(shotBomb,shooter),'shooting the exposed carried bomb immediately detonates it');
 assert(shotBomb.exploded,'direct projectile impact consumes the held physical sphere');
 assert.equal(shotCarrier.health,0,'a direct carried-bomb hit kills even a large armored carrier');
 assert.equal(projectileKills.length,1,'only one direct carrier-kill transaction is dispatched');
 assert.equal(projectileKills[0].opts.attacker,shooter,'the actual shooter receives projectile kill attribution');
 assert.equal(appliedBlasts.length,blastsBeforeShot+1,'the ordinary blast still damages targets around the shot bomb');
 assert.equal(playedSfx.length,soundsBeforeShot+1,'the physical detonation plays its dedicated effect once');
 assert.equal(runtimeWindow.HronalWitchBombs.detonateFromProjectile(shotBomb,shooter),false,'spent bombs cannot be shot or killed twice');
 const looseShot=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:4,y:1,z:5,fuseSeconds:14,variant:'tothal'});
 assert(runtimeWindow.HronalWitchBombs.detonateFromProjectile(looseShot,shooter),'projectiles prematurely detonate loose Witch-bombs too');
 assert.equal(projectileKills.length,1,'shooting a ground bomb never kills an unrelated bird');
 const unowned=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:1,z:3,fuseSeconds:14});
 const unownedCarrier={id:'environmental-victim',x:320,y:192,health:80,maxHealth:80}; // A neutral turret may have no owning actor.
 unowned.enemyCarrier=unownedCarrier;unowned.carried=true;
 assert(runtimeWindow.HronalWitchBombs.detonateFromProjectile(unowned,null),'unowned projectiles still detonate a carried bomb');
 assert.equal(unownedCarrier.health,0,'environmental projectile kills the bomb carrier');
 assert.equal(projectileKills.at(-1).x,320,'the fallback uses finite carrier X when no shooter exists');
 assert.equal(projectileKills.at(-1).y,192,'the fallback uses finite carrier Y when no shooter exists');
 const sixth=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:2,y:.45,z:4,fuseSeconds:1});
 const seventh=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:2,y:.45,z:4,fuseSeconds:3});
 runtimeWindow.Shattercasks.triggerBurdenBlastAt=(_map,_x,_z,_radius,sourceId)=>{
   if(sourceId===sixth.id)seventh.onImpact(seventh,'witch-bomb-chain');
 };
 clock+=1001;runtimeWindow.HronalWitchBombs.tick(.016);
 assert(sixth.exploded&&!seventh.exploded,'neighboring blast does not change the later fuse');
 clock+=2000;runtimeWindow.HronalWitchBombs.tick(.016);
 assert(seventh.exploded,'the later fuse still detonates independently');
 const landed=await runtimeWindow.HronalWitchBombs.spawn({mapId:'map_witch_bomb_runtime',scene,x:5,y:.225,z:6,fuseSeconds:120});
 assert.equal(landed.onImpact(landed,'ceiling-witch-bomb-ground-impact'),false,'an intact landing does not detonate the bomb');
 assert.equal(playedSfx.at(-1),'witchBombGroundHit','ground contact uses the named large blunt-impact cue');
 const groundEvent=positionedSfx.at(-1);
 assert.equal(groundEvent.x,5);assert.equal(groundEvent.z,6);
 assert.equal(groundEvent.y,0,'the origin is the floor beneath the bomb sphere');
 assert.equal(groundEvent.mapId,'map_witch_bomb_runtime');
 assert.ok(Math.abs(groundEvent.pitch-Math.pow(2,-9/12))<1e-12,'the landing sample is pitched down exactly nine semitones');
 runtimeWindow.HronalWitchBombs.playStoneLandingAt(5,6,'map_witch_bomb_runtime',0);
 assert.deepEqual(positionedSfx.at(-1),groundEvent,'Puzzle block and bomb share exactly the same recording, pitch and spatial origin');
 assert.equal(playedSfx.at(-1),'witchBombGroundHit');
 const groundSounds=playedSfx.length;
 assert.equal(landed.onImpact(landed,'ceiling-witch-bomb-collision'),false,'non-ground collision does not detonate');
 assert.equal(playedSfx.length,groundSounds,'a bomb colliding with another object does not play a false ground hit');
 assert.equal(runtimeWindow.HronalWitchBombs.debugSnapshot().groundHitPitchSemitones,-9,'mobile diagnostics identify the intended landing pitch');
 let dropCallbacks=0; // Existing authored onDrop handlers must survive the positional impact wrapper.
 const playerBomb=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:0,z:6,
  onDrop:()=>dropCallbacks++,fuseSeconds:120});
 playerBomb.onDrop(playerBomb);
 assert.equal(dropCallbacks,1,'the player’s direct-drop audio preserves the prior onDrop callback');
 assert.deepEqual(positionedSfx.at(-1),{x:5,z:6,mapId:testArea,y:0,reverse:false,pitch:Math.pow(2,-9/12)},
  'Action 2 floor placement also plays the same lowered, spatial ground impact');
 const hazardousGrid=Array.from({length:8},()=>Array.from({length:8},()=>({type:'void'}))); // Void tiles reject a false stone impact.
 testGrid=hazardousGrid;
 const water=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:.45,z:6,fuseSeconds:120});
 hazardousGrid[6][5]={type:'water'};
 const beforeWater=playedSfx.length;
 assert.equal(water.onImpact(water,'released-ground-impact'),true,'water contact discards the bomb');
 assert.equal(playedSfx.length,beforeWater,'water does not sound like a stone floor');
 const directWater=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:0,z:6,fuseSeconds:120});
 directWater.onDrop(directWater); // The player's direct floor placement must obey the same hazard guard as a falling Burden.
 assert.equal(playedSfx.length,beforeWater,'Action 2 in water cannot manufacture a stone-impact sound');
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(directWater.exploded,true,'a settled bomb in water is discarded on its fuse tick');
 hazardousGrid[6][5]={type:'lava'};
 const directLava=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:.45,z:6,fuseSeconds:120});
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(directLava.exploded,true,'a settled bomb in lava is discarded on its fuse tick');
 hazardousGrid[6][5]={type:'void'};
 testArea='map_i_dev_random_ruin';supportAt=()=>({y:4});
 const elevated=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:4.225,z:6,fuseSeconds:120});
 assert.equal(elevated.onImpact(elevated,'ceiling-witch-bomb-ground-impact'),false,
  'a solid elevated ruin platform catches a falling bomb even above a void base-grid tile');
 assert.deepEqual({...positionedSfx.at(-1),y:Math.round(positionedSfx.at(-1).y*1000)/1000},{x:5,z:6,mapId:testArea,y:4,reverse:false,pitch:Math.pow(2,-9/12)},
  'the 3D impact comes from the shaft platform height rather than from the pit below');
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(elevated.exploded,false,'settled elevated bombs survive the subsequent fuse tick above base-grid void');
 for(const variant of ['hronal','tothal','kanthic']){
  const thrown=await runtimeWindow.HronalWitchBombs.spawn({variant,mapId:testArea,scene,x:5,y:4.225,z:6,fuseSeconds:120});
  const spawnTime=thrown.spawnedAtMs,sounds=playedSfx.length; // A successful throw lands without resetting its live fuse.
  assert.equal(thrown.onImpact(thrown,'throw-ground-impact'),false);
  assert.equal(playedSfx.length,sounds+1,'every thrown tradition has exactly one landing thud');
  assert.equal(thrown.spawnedAtMs,spawnTime);
  assert.equal(thrown.fallGroundY({x:5,y:5,z:6,mapId:testArea}),4.225);
  assert.equal(runtimeWindow.HronalWitchBombs.LANDING_CENTER_HEIGHT,sphere.transform.sy/2,'a resting bomb sits on the floor, not above it');
 }
 supportAt=null;
 const fallingIntoVoid=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:4.225,z:6,fuseSeconds:120});
 const beforeVoid=playedSfx.length;
 assert.equal(fallingIntoVoid.onImpact(fallingIntoVoid,'ceiling-witch-bomb-ground-impact'),true,
  'a genuinely unsupported ruin void disposes of the burden');
 assert.equal(playedSfx.length,beforeVoid,'a bottomless pit makes no artificial stone thud');
 const directVoid=await runtimeWindow.HronalWitchBombs.spawn({mapId:testArea,scene,x:5,y:.45,z:6,fuseSeconds:120});
 runtimeWindow.HronalWitchBombs.tick(.016);
 assert.equal(directVoid.exploded,true,'unsupported settled bombs are discarded by the same hazard check');
 // Production carried-bomb API: physical creation, planting, expiration and hand cleanup.
 testArea='map_enemy_fuse_runtime';testGrid=null;
 const body=new RuntimeGroup();scene.add(body);
 const hands={userData:{}};
 const bomber={health:10,scene,avatarRef:{group:body,handRigAvatarRoot:hands},surfaceYOverride:()=>0};
 const enemyBombApi=runtimeWindow.HronalWitchBombs; // Production implementation rather than encounter mock.
 assert.equal(enemyBombApi.ENEMY_FUSE_SECONDS,28);
 const live=await enemyBombApi.spawnCarriedByEnemy(bomber,{mapId:testArea,fuseSeconds:enemyBombApi.ENEMY_FUSE_SECONDS});
 const born=live.spawnedAtMs;
 assert.equal(live.enemyCarrier,bomber);
 assert.equal(hands.userData.proceduralHeldItemTarget.holder,live.group);
 clock+=5000;enemyBombApi.tick(.016);
 assert.equal(live.group.userData.hronalFuse.remainingSeconds,23);
 assert(enemyBombApi.dropEnemyBomb(live));
 assert.equal(live.spawnedAtMs,born);
 assert.equal(live.fuseSeconds,28);
 assert.equal(hands.userData.proceduralHeldItemTarget,null);
 clock+=22999;enemyBombApi.tick(.016);assert(!live.exploded);
 clock+=1;enemyBombApi.tick(.016);assert(live.exploded,'planted sphere detonates exactly 28s from physical creation');
 const next=await enemyBombApi.spawnCarriedByEnemy(bomber,{mapId:testArea,fuseSeconds:enemyBombApi.ENEMY_FUSE_SECONDS});
 assert(next && next!==live && next.spawnedAtMs===clock);
 clock+=28000;enemyBombApi.tick(.016);
 assert(next.exploded,'carrier can lose bomb to live fuse before planting');
 assert.equal(hands.userData.proceduralHeldItemTarget,null,'held detonation releases hand target');
 let attachChecks=0; // Asset resolution must revalidate the carrier.
 assert.equal(await enemyBombApi.spawnCarriedByEnemy(bomber,{mapId:testArea,canAttach:()=>++attachChecks===1}),null);
 assert.equal(hands.userData.proceduralHeldItemTarget,null);
 console.log('Hronal Witch-bomb runtime: tube world transform, configured fuse, single-payload lock, accelerating glyph pulse and blast cleanup/unlock/re-dispense PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});

console.log('Hronal Witch-bomb: authored whole-sphere glyph/glow, fuse, ceiling dispenser lock, carrier grip, hazard loss, fire blast and breakable hooks passed.');
