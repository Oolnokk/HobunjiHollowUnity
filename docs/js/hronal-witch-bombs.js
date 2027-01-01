// Witch-bombs — timer-driven physical Burdens with reusable ceiling-tube dispensers.
//
// Three variants share one fuse/dispenser/carry pipeline; a bomb's variant follows the
// tradition of the ruin it appears in (every other area stays Hronal):
//   hronal   fire burst, burning Health                                       (original)
//   tothal   icy burst, enormous knockback, the existing Frostbitten Stamina  (frost)
//   kanthic  violet burst, leaves ~5 s of temporary plasm, and explodeable props
//            are covered in plasm and shrunk away instead of detonating; the
//            blast recording plays reversed.
// (The module and global keep their original Hronal names for existing callers.)
(() => {
  'use strict';
  if (window.HronalWitchBombs?.installed || !window.Shattercasks || !window.THREE) return;

  const THREE = window.THREE;
  const KIND = 'hronalWitchBomb'; // Original/default kind; see VARIANTS below.
  const DEFAULT_FUSE_SECONDS = 20;
  const ENEMY_FUSE_SECONDS = 28; // Shared live fuse for Skeeri and plinth demolitionists.
  const BLAST_RADIUS = 2.4; // Shared damage, prop destruction, statue vulnerability and throw-preview radius in tiles.
  const LANDING_CENTER_HEIGHT = .225; // The sphere's radius (authored 0.45 across), so a resting bomb touches the floor; shared by ceiling drops, plants and player throws.
  const BLAST_SFX_KEY = 'witchBombBlast'; // Used once for every successful Witch-bomb detonation.
  const PULSE_BASE_HZ=220; // The projectile-target hum's middle tone; each fuse pulse climbs from here.
  const pulsePoint=new THREE.Vector3(); // Reused by the per-pulse sound emitter.
  const GROUND_HIT_SFX_KEY = 'witchBombGroundHit'; // Landing thud for any tradition's physical bomb, separate from the fuse blast.
  const GROUND_HIT_PITCH = Math.pow(2, -9 / 12); // Nine semitones below the recorded large blunt impact.
  const RUIN_MAP_ID = 'map_i_dev_random_ruin';
  const VARIANTS = Object.freeze({
    hronal: Object.freeze({ id:'hronal', kind:'hronalWitchBomb', furnitureKey:'hronalWitchBomb', displayName:'Hronal Witch-bomb', glow:'#ff7417',
      tag:'fire', damage:42, minimumDamage:5, knockbackPxS:860, footingDamage:38, burningHealth:6.5, afflictionBonuses:{bruisedHealth:.25,bleedingHealth:.18},
      effect:{ flash:0xff6b17, tongue:0xff7a1b, gravity:2.3, name:'fire' } }),
    tothal: Object.freeze({ id:'tothal', kind:'tothalWitchBomb', furnitureKey:'tothalWitchBomb', displayName:'Tothal Witch-bomb', glow:'#7fd8ff',
      tag:'ice', damage:20, minimumDamage:4, knockbackPxS:4400, footingDamage:60, frostbittenStamina:58, afflictionBonuses:{bruisedHealth:.3,woundedStamina:.2},
      effect:{ flash:0xaee6ff, tongue:0xdff6ff, gravity:3.4, name:'ice' } }),
    kanthic: Object.freeze({ id:'kanthic', kind:'kanthicWitchBomb', furnitureKey:'kanthicWitchBomb', displayName:'Kanthic Witch-bomb', glow:'#b07dff',
      tag:'plasm', damage:12, minimumDamage:3, knockbackPxS:320, footingDamage:30, afflictionBonuses:{bruisedHealth:.1}, plasm:{ radius:BLAST_RADIUS-1, ttl:5 }, reverseSfx:true,
      effect:{ flash:0x8a55d6, tongue:0xb98cff, gravity:1.4, name:'plasm' } }),
  });
  const KINDS = new Set(Object.values(VARIANTS).map(variant => variant.kind));
  const variantOfKind = kind => Object.values(VARIANTS).find(variant => variant.kind === kind) || VARIANTS.hronal;
  function ruinVariantId(mapId) {
    if (String(mapId) !== RUIN_MAP_ID) return 'hronal'; // Tradition bombs exist only in their own ruins.
    const theme = window.DevRandomRuin?.getRuntimeContext?.()?.theme;
    return VARIANTS[theme] ? theme : 'hronal';
  }
  const dispensers = new Map(); // Stable furniture id -> one live bomb slot.
  const breakables = new Map(); // Explicitly registered destructible props; ordinary furniture is never implicitly removed.
  const bursts = []; // Active instanced explosion effects, retired into their variant pools after fading.
  const burstPools = new Map(); // Palette name -> reusable meshes and GPU instance buffers.
  const BURST_POOL_LIMIT = 6; // Bounds retained effects for each tradition after chain reactions.
  let burstPoolHits=0,burstPoolMisses=0; // Mobile diagnostics for reused versus newly allocated effects.
  let spawnSerial = 0;
  let breakableSerial = 0;

  const clamp = (value,min,max) => Math.max(min,Math.min(max,Number(value)||0));
  const now = () => performance.now();
  const currentArea = () => String(window.GridTileAccessors?.getCurrentArea?.() || window.Combat?.deps?.getCurrentArea?.() || '');
  const currentScene = () => window.GridTileAccessors?.getActiveScene?.() || window.Combat?.deps?.getActiveScene?.() || null;
  const currentGrid = () => window.GridTileAccessors?.getActiveGrid?.() || null;
  const tileAt = (mapId,x,z) => {
    if (String(mapId)!==currentArea()) return null;
    const grid=currentGrid(),col=Math.floor(x),row=Math.floor(z);
    return grid?.[row]?.[col] || null;
  };
  function tileHazard(tile) {
    if (!currentGrid()) return ''; // Scene entry can precede the active tile-grid handoff; do not misclassify that brief gap as a bottomless pit.
    if (!tile) return 'void';
    const type=String(tile.type||'').toLowerCase();
    if (type==='lava'||Number(tile.lava)>0) return 'lava';
    if (['water','river','stream','lake','pond'].includes(type)||Number(tile.water)>0) return 'water';
    if (['void','boundary','bottomless','pit'].includes(type)||tile.bottomless===true) return 'void';
    return '';
  }
  function groundY({x,z,mapId,y:fromY}) {
    if (String(mapId)===RUIN_MAP_ID && Number.isFinite(Number(fromY))) { // Ruin stories and shaft platforms are dynamic supports, not tile heights.
      const support=window.DynamicSurfaces?.sampleSupport?.(x,z,{minY:Number(fromY)-40,maxY:Number(fromY)+.3,pad:.02});
      if (support) return support.y+LANDING_CENTER_HEIGHT;
    }
    const tile=tileAt(mapId,x,z),hazard=tileHazard(tile);
    if (hazard==='void') return -8; // Keep falling visibly through a bottomless tile before retiring the burden.
    if (hazard) {
      const deps=window.Combat?.deps,TILE=Number(deps?.TILE)||64;
      const y=Number(deps?.getGroundYAtWorld?.(x,z) ?? deps?.getGroundY?.(x*TILE,z*TILE));
      return (Number.isFinite(y)?y:0)+LANDING_CENTER_HEIGHT;
    }
    const deps=window.Combat?.deps,TILE=Number(deps?.TILE)||64;
    const y=Number(deps?.getGroundYAtWorld?.(x,z) ?? deps?.getGroundY?.(x*TILE,z*TILE));
    return (Number.isFinite(y)?y:0)+LANDING_CENTER_HEIGHT; // Sphere center rests one radius above the sampled support.
  }
  function clearDispenserSlot(dispenserId,bomb) {
    const dispenser=dispensers.get(String(dispenserId));
    if (!dispenser || (bomb && dispenser.activeBombId!==bomb.id)) return false;
    dispenser.activeBombId=null;
    dispenser.dispensing=false;
    dispenser.lastReleasedAt=now();
    return true;
  }
  function clearEnemyGrip(bomb) {
    const enemy=bomb?.enemyCarrier;
    if(!enemy)return false;
    const handRoot=enemy.avatarRef?.handRigAvatarRoot;
    if(handRoot?.userData?.proceduralHeldItemTarget?.holder===bomb.group)
      handRoot.userData.proceduralHeldItemTarget=null;
    bomb.enemyCarrier=null;
    return true;
  }
  function landingHazard(bomb,world) {
    let hazard=world?tileHazard(tileAt(bomb.mapId,world.x,world.z)):'void';
    if (hazard==='void' && bomb.mapId===RUIN_MAP_ID && world &&
        window.DynamicSurfaces?.sampleSupport?.(world.x,world.z,{minY:world.y-1.2,maxY:world.y+.15,pad:.02}))
      hazard=''; // A shaft platform is solid even if the shared 2D ruin tile directly beneath it is void.
    return hazard;
  }
  function playGroundHit(bomb,point,centerHeight=LANDING_CENTER_HEIGHT) {
    if(!point || !Number.isFinite(point.x) || !Number.isFinite(point.z) || landingHazard(bomb,point)) return;
    playStoneLandingAt(point.x,point.z,bomb.mapId,point.y-centerHeight);
  }
  // Shared physical stone landing cue; callers provide the actual contact point, not an object's center.
  function playStoneLandingAt(x,z,mapId,y){
    if(![x,z,y].every(Number.isFinite))return;
    const audio=window.AudioSystem; // Use the normal world-positioned mixer, including 3D bearing, floor elevation and cavern reverb.
    if(audio?.playObjectSfxKeyAt) audio.playObjectSfxKeyAt(GROUND_HIT_SFX_KEY,x,z,mapId,y,{pitch:GROUND_HIT_PITCH,earshotTiles:14});
    else audio?.playObjectSfxKey?.(GROUND_HIT_SFX_KEY,1,GROUND_HIT_PITCH);
  }
  function impact(bomb,cause='impact') {
    if (!bomb || bomb.exploded) return false;
    if (['witch-bomb-chain','melee','weapon','carrier-hit'].includes(String(cause))) return false; // Only projectiles can prematurely detonate a live fuse; melee still knocks loose bombs away.
    const world=bomb.group?.getWorldPosition?.(new THREE.Vector3()) || bomb.group?.position;
    if (landingHazard(bomb,world)) {
      window.Shattercasks?.discardBurden?.(bomb);
      return true;
    }
    if(String(cause).includes('ground-impact')) playGroundHit(bomb,world); // One physical landing sound; water, lava and unsupported voids make no stone thud.
    return false; // Solid ordinary surfaces catch the bomb intact; its spawn-time fuse keeps running.
  }
  function detonateFromProjectile(bomb,attacker=null) {
    if (!bomb || !KINDS.has(bomb.kind) || bomb.exploded) return false;
    const carrier=bomb.enemyCarrier; // Used only for a direct hit on an exposed enemy-held bomb, not a ground bomb.
    const detonated=explode(bomb,'projectile');
    if (detonated && carrier && Number(carrier.health)>0) {
      const damage=Number(carrier.health)+Math.max(1000,Number(carrier.maxHealth)||0)*10;
      const fromX=Number.isFinite(attacker?.x)?attacker.x:carrier.x;
      const fromY=Number.isFinite(attacker?.y)?attacker.y:carrier.y; // Environmental projectiles may have no actor; normal creature knockback/death code still needs finite source coordinates.
      window.Combat?.deps?.damageCreature?.(carrier,damage,fromX,fromY,0,{
        attacker:attacker||null,tag:'blast',damageSource:'skeeriBombProjectile',ignoreArmor:true,
      }); // Route the guaranteed carrier kill through normal creature death/loot/kill credit.
      if(Number(carrier.health)>0)carrier.health=0; // Last-resort for immune/absent damage authority; never leave a living carrier after the counter.
    }
    return detonated;
  }
  function knockFromWeapon(bomb,knockbackPxS,direction) {
    if (!bomb || !KINDS.has(bomb.kind) || bomb.exploded || bomb.carried || bomb.flying || bomb.hanging || bomb.plinthAttached) return false;
    const speed=Number(knockbackPxS)/(Number(window.Combat?.deps?.TILE)||64); // Convert combat knockback into world tiles/sec for Burden ballistics.
    const dx=Number(direction?.x),dz=Number(direction?.z),length=Math.hypot(dx,dz); // Use the committed attack bearing, not the vector from attacker to bomb.
    if (!Number.isFinite(speed)||speed<=0||!Number.isFinite(length)||length<1e-6) return false;
    const launch={x:dx/length*speed,y:4.5,z:dz/length*speed}; // Brief hop keeps the bomb clear of the floor while its horizontal impulse carries it away.
    return window.Shattercasks?.releaseBurdenWithVelocity?.(bomb,launch,'witch-bomb-weapon-knockback')===true; // Existing swept collision, landing/hazard, and unchanged fuse.
  }
  function buildEffect(targetScene,x,y,z,variant=VARIANTS.hronal) {
    if (!targetScene) return;
    const palette=variant.effect;
    let pool=burstPools.get(palette.name);
    if(!pool){pool=[];burstPools.set(palette.name,pool);}
    let state=pool.pop();
    if(state)burstPoolHits++;
    else {
      burstPoolMisses++;
      const group=new THREE.Group(); // Root, flash and GPU instance buffers persist between bursts.
      group.name='witch_bomb_'+palette.name+'_burst';
      const flash=new THREE.Mesh(
        new THREE.SphereGeometry(.22,12,8),
        new THREE.MeshBasicMaterial({color:palette.flash,transparent:true,opacity:.92,depthWrite:false,blending:THREE.AdditiveBlending})
      );
      flash.name='witch_bomb_'+palette.name+'_flash';
      flash.renderOrder=12;
      group.add(flash);
      // Preserve the original variant-specific shapes and blending.
      const count=palette.name==='ice'?44:32;
      const geometry=palette.name==='ice'?new THREE.ConeGeometry(.055,.42,4,1):palette.name==='plasm'?new THREE.SphereGeometry(.11,8,6):new THREE.ConeGeometry(.075,.34,5,1);
      const material=new THREE.MeshBasicMaterial({color:palette.tongue,transparent:true,opacity:.94,depthWrite:false,blending:palette.name==='ice'?THREE.NormalBlending:THREE.AdditiveBlending,side:THREE.DoubleSide});
      const flames=new THREE.InstancedMesh(geometry,material,count);
      flames.name='witch_bomb_'+palette.name+'_particles';
      flames.frustumCulled=false;
      group.add(flames);
      const parts=Array.from({length:count},()=>({x:0,y:0,z:0,vx:0,vz:0,vy:0}));
      state={variantName:palette.name,group,flash,flames,geometry,material,parts,
        dummy:new THREE.Object3D(),up:new THREE.Vector3(0,1,0),direction:new THREE.Vector3(),
        age:0,duration:.72,gravity:palette.gravity};
    }
    state.group.position.set(x,y,z);
    state.age=0;state.gravity=palette.gravity;
    state.flash.scale.setScalar(1);state.flash.material.opacity=.92;
    state.material.opacity=.94;
    for(let i=0;i<state.parts.length;i++){
      const part=state.parts[i],angle=i*2.399963229728653,speed=1.15+(i%6)*.28;
      part.x=0;part.y=0;part.z=0;
      part.vx=Math.cos(angle)*speed;part.vz=Math.sin(angle)*speed;part.vy=1.0+(i%5)*.34;
      state.direction.set(part.vx,part.vy,part.vz).normalize();
      state.dummy.position.set(0,0,0);
      state.dummy.quaternion.setFromUnitVectors(state.up,state.direction);
      state.dummy.scale.setScalar(.72+(i%4)*.12);
      state.dummy.updateMatrix();
      state.flames.setMatrixAt(i,state.dummy.matrix);
    }
    state.flames.instanceMatrix.needsUpdate=true;
    targetScene.add(state.group);
    bursts.push(state);
  }
  // Kanthic: instead of detonating, an explodeable is wrapped in plasm (SubstanceCoverShell,
  // the shared outline-layer covering) and shrunk to nothing; `done` then runs the removal /
  // break callback exactly as a normal detonation would have.
  const dissolving=new Set();
  function dissolveWithPlasm(object,done,coverMs=450,shrinkMs=800) {
    if (!object?.isObject3D || object.userData?.witchBombDissolving) {done?.();return false;}
    object.userData.witchBombDissolving=true;
    let cover=null;
    try {
      const shell=window.SubstanceCoverShell;
      if (shell?.available) {
        const map=window.DevRandomRuinLichThemes?.plasmTexture?.()||null;
        cover=shell.create(object,{thickness:.05,opacity:0,map,color:map?0x6a3fa8:0x4b2f78});
      }
    } catch(error) {console.warn('[WitchBombs] plasm cover failed',error);}
    dissolving.add({object,cover,done,age:0,coverMs,shrinkMs,base:object.scale.clone()});
    return true;
  }
  function tickDissolve(step) {
    for (const entry of [...dissolving]) {
      entry.age+=step*1000;
      if (!entry.object.parent && entry.age<entry.coverMs+entry.shrinkMs) {entry.cover?.dispose?.();dissolving.delete(entry);continue;} // Removed by something else mid-fade.
      if (entry.age<entry.coverMs) entry.cover?.setOpacity?.(.95*entry.age/entry.coverMs);
      else {
        entry.cover?.setOpacity?.(.95);
        const t=clamp((entry.age-entry.coverMs)/entry.shrinkMs,0,1);
        entry.object.scale.copy(entry.base).multiplyScalar(Math.max(.001,1-t*t*(3-2*t)));
      }
      if (entry.age>=entry.coverMs+entry.shrinkMs) {
        entry.cover?.dispose?.();
        dissolving.delete(entry);
        try {entry.done?.();} catch(error) {console.warn('[WitchBombs] dissolve completion failed',error);}
      }
    }
  }
  let legacyScanScene=null,legacyScanEntries=null,explodeDepth=0; // Cache markers only while a nested blast call stack is active.
  let legacySceneScans=0,legacyScanReuses=0; // Debug evidence of avoided full-scene traversal on chain reactions.
  function markedBreakables(scene) {
    if(!scene?.traverse)return [];
    if(legacyScanScene===scene&&legacyScanEntries){
      legacyScanReuses++;
      return legacyScanEntries;
    }
    const found=[];
    scene.traverse(node=>{if(node.userData?.hronalBombBreakable===true)found.push(node);});
    legacySceneScans++;
    // Registered breakables use the fast Map path. Nested chain reactions share a
    // snapshot until the outermost explosion completes. Two independent explosions
    // in one tick must rescan: the first could have spawned new breakable props.
    legacyScanScene=scene;legacyScanEntries=found;
    return found;
  }
  function invalidateLegacyBreakableScan() {
    // A break callback can author a replacement prop before the outermost chain blast.
    legacyScanScene=null;legacyScanEntries=null;
  }
  function breakNearby(mapId,x,z,radius,variant=VARIANTS.hronal,height=null) {
    const point=new THREE.Vector3(),radiusSq=radius*radius; // One world-position scratch for this blast.
    for (const [id,record] of [...breakables]) {
      if (record.mapId!==mapId || !record.object?.parent) continue;
      record.object.updateWorldMatrix?.(true,true);
      point.set(0,0,0); // Some authored groups and test stubs add into the target rather than overwrite it.
      const p=record.object.getWorldPosition?.(point) || record.object.position;
      const limit=Math.min(radius,Number(record.radius)||radius);
      if (!p || (p.x-x)**2+(p.z-z)**2+(Number.isFinite(height)?(p.y-height)**2:0)>limit*limit) continue;
      const impactY=p.y; // Capture before the scratch vector is reused or Kanthic defers completion.
      const finish=()=>{
        invalidateLegacyBreakableScan(); // onBreak may mount new userData-marked destructibles.
        let removed=true;
        try { if (typeof record.onBreak==='function') removed=record.onBreak(record.object,{mapId,x,y:impactY,z,radius})!==false; }
        catch(error){removed=false;console.warn('[HronalWitchBombs] breakable callback failed',error);}
        if (removed) {record.object.parent?.remove(record.object);breakables.delete(id);}
        else record.object.scale.set(1,1,1);
      };
      if (variant.plasm) {breakables.delete(id);dissolveWithPlasm(record.object,()=>{record.object.scale.set(1,1,1);finish();breakables.delete(id);});continue;}
      finish();
    }
    const markedProps=[];
    for(const node of markedBreakables(currentScene())){
      if(!node.parent||node.userData?.hronalBombBreakQueued)continue;
      node.updateWorldMatrix?.(true,false);
      point.set(0,0,0); // Each candidate must be measured from the origin, not the previous candidate.
      const p=node.getWorldPosition?.(point);
      if (!p || (p.x-x)**2+(p.z-z)**2+(Number.isFinite(height)?(p.y-height)**2:0)>radiusSq) continue;
      markedProps.push({node,y:p.y});
    }
    for (const {node,y} of markedProps) {
      if (!node.parent || node.userData.hronalBombBreakQueued) continue;
      node.userData.hronalBombBreakQueued=true;
      const finish=()=>{
        invalidateLegacyBreakableScan(); // Newly spawned marked props must be visible to the parent blast.
        try { node.userData.onHronalBombBreak?.({mapId,x,y,z,radius}); }
        catch(error){console.warn('[HronalWitchBombs] breakable callback failed',error);}
        finally { node.parent?.remove(node); }
      };
      if (variant.plasm) dissolveWithPlasm(node,finish); else finish();
    }
  }
  function actorsWithin(mapId,x,z,radius,y) {
    const deps=window.Combat?.deps,TILE=Number(deps?.TILE)||64,list=[],seen=new Set();
    const consider=actor=>{
      if (!actor||actor.health<=0||seen.has(actor)||window.ActorRegistry?.isElsewhere?.(actor,mapId)) return;
      seen.add(actor);
      if ((actor.areaId&&actor.areaId!==mapId)||(actor.area&&actor.area!==mapId)) return;
      if ((window.ThrowCoverTrajectory?.actorDistance?.(actor,{x,y,z},TILE,deps)??Math.hypot(Number(actor.x)/TILE-x,Number(actor.y)/TILE-z))<=radius) list.push(actor);
    };
    const players=window.ActorRegistry?.getPlayers?.();
    if(players?.length)for(const actor of players)consider(actor);else consider(deps?.player);
    for (const actor of deps?.hostileObjects||[]) consider(actor);
    return list;
  }
  function dissolveNearbyExplosives(mapId,x,z,radius,sourceId,height=null) { // Kanthic: casks and the like are removed, not detonated.
    let count=0;
    const point=new THREE.Vector3(),radiusSq=radius*radius; // Reuse the same world-position scratch for nearby Burdens.
    for (const burden of window.Shattercasks?.activeBurdenRecords?.(mapId)||[]) {
      if (!burden||burden.id===sourceId||burden.exploded||burden.carried||burden.flying||!burden.group?.parent||KINDS.has(burden.kind)) continue;
      if (burden.kind!=='shattercask'&&burden.kind!=='flameShattercask'&&burden.kind!=='soursap') continue;
      burden.group.updateWorldMatrix?.(true,true);
      point.set(0,0,0); // Reset shared scratch for additive world-position helpers.
      const world=burden.group.getWorldPosition?.(point)||burden.group.position;
      if (!world||(world.x-x)**2+(world.z-z)**2+(Number.isFinite(height)?(world.y-height)**2:0)>radiusSq) continue;
      burden.exploded=true; // Never detonate while it dissolves (a later hit must not pop it).
      if (dissolveWithPlasm(burden.group,()=>window.Shattercasks?.discardBurden?.(burden))) count++;
    }
    return count;
  }
  function explode(bomb,cause='fuse') {
    if (!bomb || bomb.exploded || bomb._witchBombExploding) return false;
    bomb._witchBombExploding=true;
    explodeDepth++; // Brackets recursive bomb-to-bomb chains; unrelated same-tick blasts must not share stale props.
    try {
    const variant=variantOfKind(bomb.kind);
    bomb.group?.updateWorldMatrix?.(true,true);
    const position=bomb.group?.getWorldPosition?.(new THREE.Vector3()) || bomb.group?.position;
    if (!position) {window.Shattercasks?.discardBurden?.(bomb);return false;}
    const carrier=window.Shattercasks?.backCarrierPosition?.(bomb); // An expired back-carried fuse explodes exactly at the carrier, not the art offset.
    const x=carrier?.x??position.x,z=carrier?.z??position.z,y=carrier?.y??position.y,mapId=bomb.mapId;
    const scene=bomb.group.parent?.isScene?bomb.group.parent:currentScene();
    const outcome=bomb.combatAttackOutcome, responsibleActor=bomb.combatResponsibleActor||null; // Optional authored bomber responsibility, not ambient bombs or dispenser traps.
    const applyInitialBlast=()=>{window.Shattercasks?.applyBlast?.(mapId,x,z,{
      y,sourceId:bomb.id,responsibleActor,
      radius:BLAST_RADIUS,damage:variant.damage,minimumDamage:variant.minimumDamage,
      knockbackPxS:variant.knockbackPxS,tag:variant.tag,
      reason:variant.displayName,burningHealth:variant.burningHealth||0,
      footingDamage:variant.footingDamage,footingDamageMultiplier:1.5,
      afflictionBonuses:variant.afflictionBonuses,
    });
    if (variant.frostbittenStamina) for (const actor of actorsWithin(mapId,x,z,BLAST_RADIUS,y)) {
      const added=window.ResourceSystem?.addAffliction?.(actor,'frostbittenStamina',variant.frostbittenStamina); // Original Tothal frost amount.
      if(responsibleActor)window.ResourceSystem?.recordCombatImpact?.(actor,{responsibleActor,damageSource:'skeeriBomb'},added);
    }};
    const rs=window.ResourceSystem;
    if(outcome&&rs?.withAttackOutcome)rs.withAttackOutcome(outcome,applyInitialBlast);else applyInitialBlast();
    rs?.finishAttackOutcome?.(outcome);
    if (variant.plasm) {
      dissolveNearbyExplosives(mapId,x,z,BLAST_RADIUS,bomb.id,y);
      window.DevRandomRuinLichThemes?.createPlasmPuddle?.(x,z,{radius:variant.plasm.radius,ttl:variant.plasm.ttl,y});
    } else window.Shattercasks?.triggerBurdenBlastAt?.(mapId,x,z,BLAST_RADIUS,bomb.id,null,y);
    breakNearby(mapId,x,z,BLAST_RADIUS,variant,y);
    buildEffect(scene,x,y,z,variant);
    window.CoopCombat?.noteLook('bomb',mapId,x,z,y,variant.id);
    if (window.AudioSystem?.playObjectSfxKeyAt) window.AudioSystem.playObjectSfxKeyAt(BLAST_SFX_KEY,x,z,mapId,y,{reverse:!!variant.reverseSfx,earshotTiles:18}); // Real 3D blast origin and the ruin's shared echo space; Kanthic retains reversed playback.
    else window.AudioSystem?.playObjectSfxKey?.(BLAST_SFX_KEY); // Headless/legacy fallback preserves the semantic cue.
    clearEnemyGrip(bomb); // An explosion must release the carrier's procedural two-hand target before its mesh is removed.
    window.Shattercasks?.discardBurden?.(bomb);
    window.__farmLog?.('[witch-bomb:'+variant.id+'] '+bomb.id+' exploded via '+cause,'world');
    return true;
    } finally {
      if(--explodeDepth===0){legacyScanScene=null;legacyScanEntries=null;}
    }
  }
  function showBlast(mapId,x,z,y,variantId) { // Exploded in another co-op window.
    const variant=Object.hasOwn(VARIANTS,variantId)?VARIANTS[variantId]:VARIANTS.hronal;
    buildEffect(currentScene(),x,y,z,variant);
    window.AudioSystem?.playObjectSfxKeyAt?.(BLAST_SFX_KEY,x,z,mapId,y,{reverse:!!variant.reverseSfx,earshotTiles:18});
  }
  function dropBurdenOnGround(record) {
    if(record.group?.position){record.group.position.y+=LANDING_CENTER_HEIGHT;window.Shattercasks.refreshBurdenBounds?.(record);}
    const position=record.group?.getWorldPosition?.(new THREE.Vector3())||record.group?.position;
    playGroundHit(record,position);
  }
  function createGroupFactory() {
    for (const variant of Object.values(VARIANTS)) window.Shattercasks.registerBurdenFactory(variant.kind,async options=>{
      const data=await window.AuthoredFurniture?.load?.(variant.furnitureKey);
      if (!data || !window.AuthoredFurniture?.buildGroup) throw new Error(variant.displayName+' authored sphere failed to load.');
      return {group:window.AuthoredFurniture.buildGroup(data),data,displayName:variant.displayName,onImpact:impact,fallGroundY:groundY,onDrop:options.onDrop||dropBurdenOnGround};
    });
  }
  async function spawn(options={}) {
    const mapId=String(options.mapId||currentArea()),scene=options.scene||currentScene();
    if (!mapId||!scene) return null;
    const variant=VARIANTS[options.variant]||VARIANTS[ruinVariantId(mapId)]; // A bomb's tradition follows the ruin it appears in.
    const id=String(options.id||(variant.kind+'_'+(++spawnSerial)));
    const bomb=await window.Shattercasks.createHangingBurden({
      ...options,id,mapId,scene,kind:variant.kind,displayName:variant.displayName,
      furnitureKey:variant.furnitureKey,hanging:options.hanging===true,
      fuseSeconds:clamp(options.fuseSeconds??DEFAULT_FUSE_SECONDS,1,120),
      fallGroundY:groundY,onImpact:impact,
      onDrop:record=>{try{options.onDrop?.(record);}finally{dropBurdenOnGround(record);}},
    });
    if (!bomb) return null;
    bomb.fuseSeconds=clamp(options.fuseSeconds??DEFAULT_FUSE_SECONDS,1,120);
    bomb.spawnedAtMs=now(); // Fuse starts when the physical sphere is first registered in the world.
    bomb.impactRadius=.22;
    return bomb; // createHangingBurden already installed the exact onLost callback; wrapping it again would release a tube twice.
  }
  function registerDispenser(mapId,id,root,puzzle={}) {
    if (!root?.isObject3D) return false;
    const key=String(id||root.userData?.puzzleInstanceId||root.id);
    const old=dispensers.get(key);
    if (old?.root===root) {
      old.mapId=String(mapId||old.mapId);
      old.fuseSeconds=clamp(puzzle.bombFuseSeconds??old.fuseSeconds,1,120);
      return true;
    }
    dispensers.set(key,{
      id:key,mapId:String(mapId||currentArea()),root,
      fuseSeconds:clamp(puzzle.bombFuseSeconds??DEFAULT_FUSE_SECONDS,1,120),
      activeBombId:null,dispensing:false,lastReleasedAt:0,
    });
    return true;
  }
  function unregisterDispenser(mapId,id) {
    const dispenser=dispensers.get(String(id));
    if(!dispenser||dispenser.mapId!==String(mapId))return false;
    dispensers.delete(String(id));
    return true; // A released bomb remains independent after its ceiling tube is removed.
  }
  async function dispenseFromMechanism(root) {
    if (!root?.isObject3D) return false;
    const key=String(root.userData?.puzzleInstanceId||root.userData?.authoredFurnitureKey||root.id);
    const dispenser=dispensers.get(key);
    if (!dispenser || dispenser.dispensing) return false;
    const active=dispenser.activeBombId&&window.Shattercasks.getBurden?.(dispenser.activeBombId,dispenser.mapId);
    if (active&&!active.exploded) return false; // One active sphere per ceiling tube, regardless of repeated activator signals.
    dispenser.activeBombId=null;
    dispenser.dispensing=true;
    const data=root.userData?.authoredFurnitureData||{};
    const exit=data.bombTubeExit||{x:0,y:-.88,z:0};
    root.updateWorldMatrix?.(true,true);
    const point=new THREE.Vector3(Number(exit.x)||0,Number(exit.y)||-.88,Number(exit.z)||0);
    if (root.localToWorld) root.localToWorld(point);
    else {const p=root.getWorldPosition(new THREE.Vector3());point.copy(p).add(new THREE.Vector3(0,-.88,0));}
    const id='witch_bomb_dispenser_'+key+'_'+(++spawnSerial);
    const bomb=await spawn({
      id,mapId:dispenser.mapId,scene:root.parent?.isScene?root.parent:currentScene(),
      x:point.x,y:point.y,z:point.z,fuseSeconds:dispenser.fuseSeconds,hanging:false,
      onLost:record=>clearDispenserSlot(key,record),
    });
    if (!bomb) {dispenser.dispensing=false;return false;}
    if (dispensers.get(key)!==dispenser) {
      window.Shattercasks.discardBurden?.(bomb); // The room or dispenser was removed while its payload loaded.
      return false;
    }
    dispenser.activeBombId=bomb.id;
    if (!window.Shattercasks.releaseBurdenDownward(bomb,'ceiling-witch-bomb')) {
      window.Shattercasks.discardBurden(bomb);
      clearDispenserSlot(key,bomb);
      return false;
    }
    dispenser.dispensing=false;
    return bomb;
  }
  async function spawnCarriedByEnemy(enemy,options={}) {
    const body=enemy?.avatarRef?.group||enemy?.group;
    const handRoot=enemy?.avatarRef?.handRigAvatarRoot;
    const scene=enemy?.scene||body?.parent||currentScene();
    const mapId=String(options.mapId||enemy?.areaId||currentArea());
    if (!body?.isObject3D||!handRoot?.userData||!scene || options.canAttach?.() === false) return null;
    const bomb=await spawn({
      mapId,scene,id:options.id||('hronal_witch_bomb_carrier_'+(++spawnSerial)),
      x:0,y:0,z:0,fuseSeconds:options.fuseSeconds??DEFAULT_FUSE_SECONDS,hanging:false,
      onLost:options.onLost,onPickup:options.onPickup,
    });
    if (!bomb) return null;
    if (!body.parent || (Number(enemy.health)||0)<=0 || options.canAttach?.() === false) {
      window.Shattercasks?.discardBurden?.(bomb); // A late asset load cannot attach to an invalid, displaced or dead carrier.
      return null;
    }
    const previousPickup=bomb.onPickup,previousLost=bomb.onLost;
    bomb.onPickup=record=>{try{previousPickup?.(record);}finally{clearEnemyGrip(record);}}; // Player pickup transfers ownership away from the enemy hand rig.
    bomb.onLost=(record,cause)=>{try{previousLost?.(record,cause);}finally{clearEnemyGrip(record);}}; // Hazard loss/disposal also releases the hand target.
    const profile=bomb.data?.carryable?.enemyHoldAnchor||{};
    const anchor=profile.position||{};
    body.add(bomb.group);
    bomb.group.position.set(Number(anchor.x)||0,Number(anchor.y)||.02,Number(anchor.z)||-.18);
    bomb.group.quaternion.identity();
    bomb.group.scale.setScalar(clamp(profile.scale??.82,.3,1.5));
    bomb.group.updateWorldMatrix?.(true,true);
    bomb.carried=true;
    bomb.enemyCarrier=enemy;
    handRoot.userData.proceduralHeldItemTarget={
      holder:bomb.group,mode:'authored-world',
      handTargets:bomb.data?.carryable?.handTargets||{},
    };
    return bomb;
  }
  function dropEnemyBomb(bomb) {
    const enemy=bomb?.enemyCarrier;
    if (!enemy || !bomb.group?.parent) return false;
    const scene=enemy.scene||currentScene();
    if (!scene) return false;
    clearEnemyGrip(bomb);
    bomb.group.updateWorldMatrix?.(true,true);
    const p=bomb.group.getWorldPosition(new THREE.Vector3());
    scene.add(bomb.group);
    bomb.group.position.copy(p);
    bomb.group.quaternion.identity();
    bomb.group.scale.setScalar(1); // Restore the normal world scale after detaching from the enemy's scaled body rig.
    const deps=window.Combat?.deps,TILE=Number(deps?.TILE)||64;
    const storyY=enemy.surfaceYOverride?.(); // A stacked defense chamber already supplies the carrier's actual floor.
    const y=Number.isFinite(storyY)?storyY:Number(deps?.getGroundYAtWorld?.(p.x,p.z)??deps?.getGroundY?.(p.x*TILE,p.z*TILE));
    bomb.group.position.y=(Number.isFinite(y)?y:0)+LANDING_CENTER_HEIGHT;
    bomb.carried=false;bomb.enemyCarrier=null;
    bomb.col=Math.floor(p.x);bomb.row=Math.floor(p.z);
    window.Shattercasks?.refreshBurdenBounds?.(bomb); // The dropped bomb is immediately targetable at its new world position.
    playGroundHit(bomb,bomb.group.position); // Enemy-held bombs are placed straight onto the ground instead of passing through Burden flight.
    return true;
  }
  function registerBreakable(object,options={}) {
    if (!object?.isObject3D) return null;
    const id=String(options.id||('hronal_breakable_'+(++breakableSerial)));
    breakables.set(id,{id,object,mapId:String(options.mapId||currentArea()),radius:options.radius,onBreak:options.onBreak});
    return ()=>breakables.delete(id);
  }
  // Kanthic glyphs show through the black mist like the wall engravings: hand the glow meshes to the fog's glyph replay
  // once their atlas has built them (CloudForestFog otherwise only rescans every few seconds).
  function registerPiercingGlyphs(bomb) {
    bomb.group.traverse?.(node=>{
      if(node.name!=='engraving-glyph-glow')return;
      (node.userData||={}).kanthicMovingGlyph=true;
      bomb.kanthicGlyphsPierce=true;
    });
    if (bomb.kanthicGlyphsPierce) window.CloudForestFog?.invalidateKanthicGlyphs?.();
  }
  function playPulse(bomb,urgency) {
    const p=window.Shattercasks?.backCarrierPosition?.(bomb)||bomb.group.getWorldPosition(pulsePoint);
    window.DevRandomRuinTargetHum?.pulse?.(p,PULSE_BASE_HZ*Math.pow(2,urgency)); // One octave up across the fuse.
  }
  function tick(dt=0) {
    const step=clamp(dt,0,.1),mapId=currentArea(),records=window.Shattercasks.activeBurdenRecords?.(mapId)||[];
    for (const bomb of records) {
      if (!KINDS.has(bomb.kind)||bomb.exploded) continue;
      if (bomb.carried && bomb.enemyCarrier) {
        const carrier=bomb.enemyCarrier;
        if ((Number(carrier.health)||0)<=0 || !carrier.avatarRef?.group?.parent) dropEnemyBomb(bomb);
      }
      if (!bomb.group?.parent) {window.Shattercasks.discardBurden(bomb);continue;}
      if (!bomb.carried && !bomb.flying) {
        const position=bomb.group.getWorldPosition(new THREE.Vector3());
        if (landingHazard(bomb,position)) {
          window.Shattercasks.discardBurden(bomb); // A dropped bomb is destroyed by water/lava/void even when it did not arrive through a ceiling fall.
          continue;
        }
      }
      const fuse=Math.max(1,Number(bomb.fuseSeconds)||DEFAULT_FUSE_SECONDS);
      const elapsed=Math.max(0,(now()-bomb.spawnedAtMs)/1000); // Absolute fuse age keeps the pulse synchronized after dropped frames.
      const remaining=Math.max(0,fuse-elapsed);
      const urgency=clamp(elapsed/fuse,0,1);
      const phase=2*Math.PI*(.9*elapsed+6.6*fuse*Math.pow(urgency,4)/4); // Integral of the accelerating frequency, so the glow never jumps phase.
      window.FurniturePatternSurfaces?.setGlowState?.(bomb.group,{
        intensity:1.05+.65*urgency,
        pulseSpeed:.9+6.6*Math.pow(urgency,3),
        pulseDepth:.68+.24*urgency,
        phase,
        color:variantOfKind(bomb.kind).glow,
      });
      if (!bomb.kanthicGlyphsPierce && bomb.kind===VARIANTS.kanthic.kind) registerPiercingGlyphs(bomb);
      bomb.group.userData.hronalFuse={remainingSeconds:remaining,totalSeconds:fuse,progress:1-remaining/fuse};
      if (remaining<=0) {explode(bomb,'fuse');continue;}
      const pulse=Math.floor((phase-Math.PI/2)/(2*Math.PI)); // Advances exactly at each glow peak; a long frame still beeps only once.
      if (pulse>(bomb.hronalPulse??-1)) {bomb.hronalPulse=pulse;playPulse(bomb,urgency);}
    }
    tickDissolve(step);
    for(let i=bursts.length-1;i>=0;i--) {
      const state=bursts[i];state.age+=step;
      const t=clamp(state.age/state.duration,0,1);
      state.flash.scale.setScalar(.22+BLAST_RADIUS*.22*Math.min(1,t/.35));
      state.flash.material.opacity=.92*Math.max(0,1-t/.34);
      for(let j=0;j<state.parts.length;j++){
        const part=state.parts[j];
        part.x+=part.vx*step;part.y+=part.vy*step;part.z+=part.vz*step;
        part.vy-=(state.gravity??2.3)*step;
        state.dummy.position.set(part.x,part.y,part.z);
        state.direction.set(part.vx,part.vy,part.vz).normalize();
        state.dummy.quaternion.setFromUnitVectors(state.up,state.direction);
        state.dummy.scale.setScalar(Math.max(.001,(1-t)*(.72+(j%4)*.12)));
        state.dummy.updateMatrix();
        state.flames.setMatrixAt(j,state.dummy.matrix);
      }
      state.flames.instanceMatrix.needsUpdate=true;
      state.material.opacity=.94*(1-t);
      if(t>=1){
        state.group.parent?.remove(state.group);
        let pool=burstPools.get(state.variantName);
        if(!pool){pool=[];burstPools.set(state.variantName,pool);}
        if(pool.length<BURST_POOL_LIMIT)pool.push(state);
        else {
          state.flames.dispose?.(); // Release surplus instance buffers; never grow the retained effect pool without bound.
          state.geometry.dispose();state.material.dispose();
          state.flash.geometry.dispose();state.flash.material.dispose();
        }
        bursts.splice(i,1);
      }
    }
  }
  function debugSnapshot() {
    return {
      latestChange:'Witch-bombs detonate early on projectile hits (including carried bombs); loose melee hits still knock them away.',
      blastRadius:BLAST_RADIUS,plasmRadius:VARIANTS.kanthic.plasm.radius, // Current area-effect tuning for mobile inspection.
      blastSfxKey:BLAST_SFX_KEY,groundHitSfxKey:GROUND_HIT_SFX_KEY,groundHitPitchSemitones:-9,
      dispensers:[...dispensers.values()].map(item=>({id:item.id,mapId:item.mapId,activeBombId:item.activeBombId,dispensing:item.dispensing,fuseSeconds:item.fuseSeconds})),
      variants:Object.keys(VARIANTS),ruinVariant:ruinVariantId(currentArea()),dissolving:dissolving.size,
      activeBombs:(window.Shattercasks.activeBurdenRecords?.(currentArea())||[]).filter(item=>KINDS.has(item.kind)).map(item=>({
        kind:item.kind,
        id:item.id,remainingSeconds:Math.max(0,(Number(item.fuseSeconds)||DEFAULT_FUSE_SECONDS)-(now()-Number(item.spawnedAtMs||now()))/1000),
        carrier:item.enemyCarrier?.id||null,hanging:!!item.hanging,flying:!!item.flying,
      })),
      breakables:breakables.size,activeFlashes:bursts.length,
      burstPoolHits,burstPoolMisses,pooledFlashes:Object.fromEntries([...burstPools].map(([name,pool])=>[name,pool.length])),
      legacySceneScans,legacyScanReuses,
    };
  }
  createGroupFactory();
  window.HronalWitchBombs=Object.freeze({
    installed:true,KIND,KINDS,VARIANTS,DEFAULT_FUSE_SECONDS,ENEMY_FUSE_SECONDS,BLAST_RADIUS,LANDING_CENTER_HEIGHT,isWitchBombKind:kind=>KINDS.has(kind),variantFor:ruinVariantId,dissolveWithPlasm,
    spawn,registerDispenser,unregisterDispenser,dispenseFromMechanism,spawnCarriedByEnemy,
    registerBreakable,dropEnemyBomb,detonateFromProjectile,knockFromWeapon,playStoneLandingAt,tick,showBlast,debugSnapshot,
  });
})();
