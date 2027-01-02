// Shattercasks: physical two-necked explosive pottery. Authored mesh is in
// config/furniture-authored/shattercaskBlasting.json; effects reuse Hronal's
// single-draw-call instanced shrapnel simulation with a white (not fiery) flash.
(() => {
  'use strict';
  const RADIUS = 5; // Blast radius in logical tiles; also bounds environmental work to at most 121 cells.
  const DAMAGE = 34; // Direct blast damage before armor; existing resource afflictions represent flying shards and shock.
  const DEBRIS_COUNT = 72; // One instanced draw call for pottery shards.
  const POLL_S = .14; // Limits interaction/area scans on mobile.
  const records = new Map(); // Area -> {scene, vases:Map, piles:Map}, reused until its rendered scene is destroyed.
  const burstEffects = []; // Active shrapnel sprays; reused after their animation ends.
  const burstPool = {pottery:[],fruit:[]}; // Retired GPU instance buffers/materials reused by the next blast of each kind.
  const BURST_POOL_LIMIT = 6; // Bound retained effects per kind instead of retaining every historical chain blast.
  let burstPoolHits=0,burstPoolMisses=0; // Mobile debug counters for effect reuse versus GPU allocations.
  let explosionBatchDepth=0,explosionBatchDirty=false; // Coalesce persistence across recursively chained charges.
  const pendingRubbleVisuals=new Set(); // Scene records needing a single rubble instance-buffer rebuild after the chain.
  let blastPersistenceWrites=0,blastRubbleRebuilds=0; // Mobile debug counters for synchronous blast side effects.
  let sharedBurstArt = null; // Source textures/materials/geometries cached across all explosions to avoid GPU uploads during combat.
  let sharedPileArt = null; // Rock/wood pile geometry and material shared by per-area instanced render batches.
  const spawnPromises = new Set(); // Suppresses duplicate async furniture loads per area.
  let devArenaSpawnSerial = 0; // Explicit arena-only spawns; never part of static procedural placements.
  let devArenaSpawnPending = false; // Avoid overlapping model loads and accidental repeated taps.
  const placementCache = new Map(); // Area -> per-scene static placements; never regenerate the ruin's sorted occupancy on each frame.
  let resolvedWorldId = null; // World ID memoized after authoritative save metadata first becomes available.
  let campPlacementSearches=0,campPlacementSkips=0; // Lifetime counters for the recurring camp charge placement poll.
  let ruinSnapshotReads = 0; // Diagnostic count confirms that expensive ruin occupancy is sampled once per scene.
  let textureBatchesCreated = 0; // Diagnostic count of GPU-backed instanced debris effects allocated since boot.
  const persisted = new Set(); // Already shattered/looted IDs, saved per player world.
  const terrainHistory = new Map(); // Area -> Map(tile -> original resource kind), preserves blasted openings on reload.
  const pileHistory = new Map(); // Area -> Map(pile id -> unlooted debris), restores one-input collectible piles.
  const retiredWagonFruitIds = new Set(); // Prevent new fruit from reusing a source identity retired into cargo this cycle.
  const looseFruitHistory = new Map(); // Area -> Map(burden id -> intact safely dropped fruit); restores unthrown fruit after reload.
  const lastEquipment = { weapon:null, tool:null, item:null }; // Pickup-time equipment snapshot used to drop carried vases on selection changes.
  // All physical carryables share this record and Shattercask's pickup/drop/throw state machine.
  // 'kind' chooses the impact payload, not a different input or animation system.
  class Burden {
    constructor(props) {
      Object.assign(this, props);
      this.kind = props.kind || 'shattercask';
      if(isSolidShattercask(this)) prepareSolidShattercaskDepth(this);
    }
    get displayName() { return this.displayNameOverride || (this.kind === 'soursap' ? 'Soursap Fruit' : this.kind === 'shattercask' ? 'Shattercask' : this.kind === 'flameShattercask' ? 'Flame Shattercask' : String(this.kind).replace(/[-_]/g,' ').replace(/\b\w/g,letter=>letter.toUpperCase())); }
  }
  const fallingFruits = new Map(); // Active airborne tree fruit; separate from the player's one thrown burden.
  const downwardFalls = new Map(); // Ceiling-mechanism releases use a true vertical flight path and the same Burden impact resolver as throws.
  const BURDEN_IMPACT_HANDLERS = new Map(); // Future Burden types register their own impact result without changing hanging-net/icicle logic.
  const BURDEN_FACTORIES = new Map(); // Future Burden types provide their own authored model/group factory once; both nets and icicles consume it.
  const FRUIT_RADIUS = 2.6; // Soursap impact AOE, smaller than a Shattercask's destructive blast.
  const MOUNTED_BLAST_FOOTING = 2.5; // A saddle is easy to be blown out of: a near miss does what a direct hit does to someone on foot.
  const FRUIT_DAMAGE = 12; // Raw blunt icicle-style impact damage before defensive mitigation.
  let held = null; // The one intact Burden held in front of the local player.
  let backCarried = null; // The one back-mounted physical Burden, shared by the tool arch and damage reactions.
  let observedCarrier = null, observedAttackAt = null; // Tracks ResourceSystem's direct-hit timestamp without treating bleeding/burning ticks as physical hits.
  let aimingThrow=null,flight=null,throwRing=null;
  const MAX_THROW_RADIUS=14;
  const SHATTER_RELEASE_FALLBACK=.28;
  const throwAnimation=()=>window.HeldActionAnimations?.throwFlask||null;
  function authoredReleaseDelay(){
    const anim=throwAnimation();
    const duration=Number(anim?.durationS)||1.04;
    return Math.max(.01,duration*Math.max(0,(Number(anim?.strikeFrac)||.57)-(Number(anim?.windupFrac)||.49)));
  }
  function beginSharedThrowVisual(){
    const anim=throwAnimation(),ranged=window.RangedWeapons;
    if(!anim?.poses || !ranged?.triggerPlayerVisual)return false;
    // burdenCarry: the hands hold physical furniture, not the ranged tool,
    // so the pose owner must start/advance in the carry state (heldMode
    // 'none', activeTool whatever was last out) instead of refusing.
    const started=ranged.triggerPlayerVisual(Number(anim.durationS)||1.04,{
      sequence:'attack',pose:anim.poses,gripMode:anim.gripMode||'palm-parallel',
      held:true,alignToReticle:true,burdenCarry:true,animation:anim,
      windupFrac:anim.windupFrac,strikeFrac:anim.strikeFrac,holdFrac:anim.holdFrac,
    });
    return started===true; // Honest: only an explicit start is a shared pose; anything else falls back to SHATTER_RELEASE_FALLBACK timing.
  }
  function releaseSharedThrowVisual(){
    const ranged=window.RangedWeapons;
    if(!ranged?.releasePlayerHold)return false;
    // The throw is physical furniture, not ammunition; resume the existing
    // authored spin-throw pose without creating a fake weapon projectile.
    ranged.releasePlayerHold({poseProgress:Math.max(.01,Number(ranged.playerWindupPoseProgress?.())||1)});
    return true;
  }
  function cancelSharedThrowVisual(){
    window.RangedWeapons?.cancelPlayerHold?.();
  }
  const throwPoses=()=>window.HeldActionAnimations?.throwFlask?.poses||null;
  let audioDeps = null; // Captured DevSpawner.grantLoot so rubble uses ordinary inventory/loot handling.
  let gameDeps = null; // game.js-owned inventory, resource-visual and mine-descent helpers (see init()); Combat.deps carries none of them.
  let elapsed = 0, lastArea = '', lastEvent = 'not started';
  let lastBlastAttribution = null; // Latest player/root source for mobile burden damage and chain diagnostics.
  const flaskmasterFactor = key => Math.max(1, Number(window.TrinketSystem?.combatMultiplier?.(key)) || 1); // Player-only equipped bonus, captured at the physical hit or throw.
  // The player's whole blast bonus: equipment, plus Empower Flasks at half its flask strength (+7.5% power, +5% reach per rank).
  function playerBlastBonus() {
    const empower=Math.max(0,Number(window.PerkSystem?.rank?.('alchemy','empowerFlasks'))||0);
    return {power:flaskmasterFactor('shatterPower')*(1+.075*empower),radius:flaskmasterFactor('shatterRadius')*(1+.05*empower),empower};
  }
  let promptClaim = ''; // Stable current input claim; avoids rewriting global input policy every 140ms.
  let offeredPileId = null; // Sticky aimed rubble pile so the arch does not blink as the reticle crosses a tile edge.
  const PILE_REACH = 1.65; // Same reach as Shattercask pickup.
  // Blast rubble pays out more than breaking the same tile by hand (2-3 stone / 2-3 logs).
  const RUBBLE_YIELD = Object.freeze({ rockStone:[4,5], pebble:2, oreMultiplier:2, treeLogs:[4,5], mulch:2 });
  let storeIdentity = null; // Per-world persistence partition; regenerated sites have distinct vase IDs.
  let pileSaveQueued = false; // Coalesces collected rubble's pile-only save outside the pickup frame.
  let lastPilePickupMs = 0; // Measured rubble collection cost, shown in debugSnapshot().
  const THREE = window.THREE;
  if (!THREE) return;
  const emitterFrustum = THREE.Frustum && new THREE.Frustum();
  const emitterMatrix = THREE.Matrix4 && new THREE.Matrix4();
  const emitterSphere = THREE.Sphere && THREE.Vector3 && new THREE.Sphere(new THREE.Vector3(),1);
  const carriedWorldPosition = THREE.Vector3 && new THREE.Vector3();
  const heldAnchorOffset = THREE.Vector3 && new THREE.Vector3();
  const authoredAnchorQuat = THREE.Quaternion && new THREE.Quaternion(); // Reused each frame; no Quaternion allocation in carried update.
  const heldAnchorEuler = THREE.Euler && new THREE.Euler();
  const posteriorLocal = THREE.Vector3 && new THREE.Vector3();
  const posteriorOffset = THREE.Vector3 && new THREE.Vector3();
  const socketChain = []; // Reused holder->body chain for the per-frame throw-socket sample.
  const socketLive = { holder:null, position:THREE.Vector3 && new THREE.Vector3(), quaternion:THREE.Quaternion && new THREE.Quaternion() }; // Live socket scratch; the aim's captured base owns its copies.
  const socketDelta = THREE.Quaternion && new THREE.Quaternion(); // Reused socket-delta rotation while aiming.
  const socketBaseInverse = THREE.Quaternion && new THREE.Quaternion();
  const posteriorOpts = { speciesId:null, gender:null, modelHeight:null, handAttachY:null, liveY:null }; // Reused alignHeldVase argument; carrierPosteriorLocal retains nothing.
  const defaultPosteriorY = .42;
  function finite(v, defaultValue=0){const n=Number(v);return Number.isFinite(n)?n:defaultValue;}
  let emitterVisibilityElapsed = 0; // Cull only on the 140ms poll cadence, not every frame.

  function deps() { return window.Combat?.deps; }
  function init(injected) { gameDeps = injected || null; }
  // Town-mine floors are re-carved on every visit (TownMine.synthesizeFloorMapData),
  // so blast openings, rubble and the consumed floor charge must not be
  // replayed onto the next visit's unrelated layout.
  function isRegeneratedArea(mapId) { return String(mapId||'').startsWith('map_i_town_mine_f_'); }
  function area() { return String(deps()?.getCurrentArea?.() || window.GridTileAccessors?.getCurrentArea?.() || ''); }
  function scene() { return window.GridTileAccessors?.getActiveScene?.() || deps()?.getActiveScene?.(); }
  function grid() { return window.GridTileAccessors?.getActiveGrid?.(); }
  function tileSize() { return Number(deps()?.TILE) || 64; }
  function key(c,r) { return c+','+r; }
  function distance(a,b) { return Math.hypot(a.x-b.x,a.z-b.z); }
  function playerPosition() {
    const p=deps()?.player, t=tileSize();
    return p ? {x:p.x/t,z:p.y/t,angle:Number(p.angle ?? p.facing)||0} : null;
  }
  function worldId() {
    const profileId=window.__hobunjiPlayerProfile?.worldId;
    if (profileId) resolvedWorldId=String(profileId); // A live world switch cannot retain the old world's cargo ledger.
    if (!resolvedWorldId) {
      // FarmWorldSettings resolves the same selected-world id as the game's save system;
      // unlike __hobunjiPlayerProfile it is present on ordinary production saves.
      const selected=profileId || window.FarmWorldSettings?.read?.()?.world?.id;
      if (selected) resolvedWorldId=String(selected);
    }
    const id=resolvedWorldId || 'session';
    let cycle='1'; // A Tothal Shift regenerates cave partitions and loose charges.
    try{cycle=String(window.CalendarSystem?.tothalCycle?.()||1);}catch(_){/* Calendar may not be initialized during boot. */}
    return id+'|'+cycle;
  }
  function loadPersistence() {
    const identity=worldId();
    if (storeIdentity===identity) return;
    flushQueuedPileSave(); // Preserve old-world collections before replacing their persistence maps.
    // World/cycle identity changes retire both physical carries. Restore the
    // avatar's materials and detach their actual groups, not just the state
    // pointers, or a charge could remain visibly stuck on the next avatar.
    if(held||backCarried||backXray.size)setHeldRearXray(null);
    for(const burden of [held,backCarried])burden?.group?.parent?.remove?.(burden.group);
    storeIdentity=identity;persisted.clear();terrainHistory.clear();pileHistory.clear();looseFruitHistory.clear();retiredWagonFruitIds.clear();records.clear();placementCache.clear();
    held=null;backCarried=null;observedCarrier=null;observedAttackAt=null; // A different world must not inherit physical charges.
    window.WagonPrototype?.cargoRegistryReset?.(); // Like a zone eviction, a cycle change invalidates the wagon's registry entries.
    promptClaim='';
    if (identity.startsWith('session|')) return;
    try {
      for(const id of JSON.parse(localStorage.getItem('hobunji.shattercasks.v1:'+identity)||'[]')) persisted.add(id);
      const savedTerrain=JSON.parse(localStorage.getItem('hobunji.shattercasks.terrain.v1:'+identity)||'{}');
      for(const [area,tiles] of Object.entries(savedTerrain))terrainHistory.set(area,new Map(Object.entries(tiles)));
      const savedPiles=JSON.parse(localStorage.getItem('hobunji.shattercasks.piles.v1:'+identity)||'{}');
      for(const [area,piles] of Object.entries(savedPiles))pileHistory.set(area,new Map(Object.entries(piles)));
      const savedFruit=JSON.parse(localStorage.getItem('hobunji.burdens.looseFruit.v1:'+identity)||'{}');
      for(const [area,fruits] of Object.entries(savedFruit))looseFruitHistory.set(area,new Map(Object.entries(fruits)));
    }catch(error){window.__farmLog?.('[shattercask] partial persistence recovery: '+error.message,'warn');}
    // Cargo origins are committed in the same world metadata as the saved slots.
    // Merge them before any area spawns, even if the original area is entered first.
    const cycle = identity.slice(identity.lastIndexOf('|')+1);
    for (const source of window.WorldMetaStore?.loadWagonCargoOrigins?.(resolvedWorldId,cycle)||[]) retireWagonSource(source);
    window.WagonPrototype?.cargoRegistryReset?.();
  }
  function persistWorld() {
    if(explosionBatchDepth){explosionBatchDirty=true;return;} // Chained detonations write one complete snapshot on exit.
    if(!storeIdentity || storeIdentity.startsWith('session|'))return;
    blastPersistenceWrites++;
    try{
      localStorage.setItem('hobunji.shattercasks.v1:'+storeIdentity,JSON.stringify([...persisted]));
      localStorage.setItem('hobunji.shattercasks.terrain.v1:'+storeIdentity,
        JSON.stringify(Object.fromEntries([...terrainHistory].map(([area,tiles])=>[area,Object.fromEntries(tiles)]))));
      localStorage.setItem('hobunji.shattercasks.piles.v1:'+storeIdentity,
        JSON.stringify(Object.fromEntries([...pileHistory].map(([area,piles])=>[area,Object.fromEntries(piles)]))));
      localStorage.setItem('hobunji.burdens.looseFruit.v1:'+storeIdentity,
        JSON.stringify(Object.fromEntries([...looseFruitHistory].map(([area,fruits])=>[area,Object.fromEntries(fruits)]))));
      pileSaveQueued = false; // The full world write includes any waiting rubble changes.
    }catch(error){window.__farmLog?.('[shattercask] failed to persist blast/loot history: '+error.message,'warn');}
  }
  function flushQueuedPileSave() {
    if (!pileSaveQueued) return;
    pileSaveQueued = false;
    if (!storeIdentity || storeIdentity.startsWith('session|')) return;
    try {
      localStorage.setItem('hobunji.shattercasks.piles.v1:' + storeIdentity,
        JSON.stringify(Object.fromEntries([...pileHistory].map(([mapId,piles]) => [mapId,Object.fromEntries(piles)]))));
    } catch(error) { window.__farmLog?.('[shattercask] failed to save rubble: ' + error.message,'warn'); }
  }
  function queuePileSave() {
    if (pileSaveQueued || !storeIdentity || storeIdentity.startsWith('session|')) return;
    pileSaveQueued = true;
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(flushQueuedPileSave, { timeout: 1500 });
    else if (typeof setTimeout === 'function') setTimeout(flushQueuedPileSave, 100);
    else flushQueuedPileSave(); // Tests without a browser timer keep immediate persistence semantics.
  }
  window.addEventListener?.('pagehide', flushQueuedPileSave);
  if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
    if (document.hidden) flushQueuedPileSave();
  });
  function saveConsumed(id) {
    loadPersistence();persisted.add(id);persistWorld();
  }
  // The inactive zone cache calls this when it tears a zone's scene down. The record and the placement cache
  // both hold the old scene; recordFor rebuilds them (and restores unlooted rubble from the persisted history)
  // the next time the zone is entered, exactly as it does when a zone's scene changes.
  function releaseZone(mapId) {
    records.delete(mapId);
    placementCache.delete(mapId);
    window.WagonPrototype?.cargoRegistryReset?.(mapId);
  }
  function recordFor(mapId, targetScene) {
    const existing=records.get(mapId);
    if(existing?.scene===targetScene)return existing;
    placementCache.delete(mapId); // Generated geometry changed; only then may the expensive placements be sampled again.
    if(isRegeneratedArea(mapId)){
      terrainHistory.delete(mapId);pileHistory.delete(mapId);
      for(const id of [...persisted])if(id.startsWith(mapId+':'))persisted.delete(id);
      persistWorld();
    }
    const rec={scene:targetScene,vases:new Map(),piles:new Map(),pileVisuals:new Map()}; // At most two debris draw calls per area, no matter how many tiles blast.
    records.set(mapId,rec);
    restoreSceneHistory(mapId,rec); // Scene reconstruction must retain both opened cave barriers and unlooted rubble.
    return rec;
  }
  function validTile(g,c,r,mapId=null) {
    const t=g?.[r]?.[c], type=String(t?.type||'').toLowerCase();
    if(mapId==='map_i_dev_random_ruin'&&t){
      const ds=window.DynamicSurfaces,y=baseHeight(c,r); // Same height createVase uses; a 2D floorSet alone is not support.
      if(ds?.pointInPit?.(c+.5,r+.5,0,y))return false;
      if(ds?.sampleSupport&&!ds.sampleSupport(c+.5,r+.5,{minY:y-.5,maxY:y+.5,pad:0}))return false;
    }
    return !!t && type!=='rock' && type!=='tree' && type!=='river' && type!=='stream'
      && type!=='water' && !t.caveSeparator && !t.building;
  }
  function nearestOpen(g,col,row,radius=3,mapId=null) {
    let best=null,bestSq=Infinity;
    for(let dz=-radius;dz<=radius;dz++)for(let dx=-radius;dx<=radius;dx++) {
      const x=col+dx,z=row+dz,d=dx*dx+dz*dz;
      if(d>=bestSq || !validTile(g,x,z,mapId))continue;
      best={col:x,row:z}; bestSq=d;
    }
    return best;
  }
  function eligiblePlacements(mapId,g,targetScene,existing) {
    let cached=placementCache.get(mapId);
    if(cached?.scene!==targetScene) {
      cached={scene:targetScene,static:[],ready:false};
      placementCache.set(mapId,cached);
    }
    // Camps are dynamic: new camps may be generated after the zone scene loads,
    // so they are re-read on every poll instead of joining the static cache.
    const result=[];
    const camps=window.BanditCamps?.campInstances?.get?.(mapId)||[];
    camps.forEach((camp,index)=>{
      const id='bandit_'+(camp.discoveryKey||index); // Same persistent identity used by ensureArea's final eligibility filter.
      if(persisted.has(mapId+':'+id)||existing?.has(id)){campPlacementSkips++;return;}
      campPlacementSearches++;
      const x=Math.floor(Number(camp.homeX)/tileSize()),z=Math.floor(Number(camp.homeY)/tileSize());
      const spot=nearestOpen(g,x,z,4);
      if(spot)result.push({id,...spot});
    });
    if(!cached.ready) {
      const cave=window.CaveSiteSystem?.__test?.plansByMapId?.get?.(mapId);
      if(cave)for(const entry of cave.shattercasks||[]) cached.static.push({
        id:entry.id+'_'+entry.col+'_'+entry.row,col:entry.col,row:entry.row,kind:entry.kind||'shattercask' // Puzzle cave's flame charge is still a shared physical Burden.
      });
      // Generated ruin occupancy sorts every floor cell when snapshotted:
      // sample it once per generated scene, never once every 140ms.
      if(mapId==='map_i_dev_random_ruin') {
        ruinSnapshotReads++; // Visible on mobile without devtools; should remain constant while one ruin scene is active.
        const snapshot=window.DevRandomRuinTileOccupancy?.getSnapshot?.();
        const floor=Array.isArray(snapshot?.floor)?snapshot.floor:[];
        if(floor.length) {
          for(let i=0;i<Math.min(2,Math.floor(floor.length/24));i++) {
            const value=floor[Math.floor((i+.3)*floor.length/2)];
            const pair=Array.isArray(value)?value:String(value).split(',').map(Number);
            const spot=nearestOpen(g,Number(pair[0]),Number(pair[1]),2,mapId);
            if(spot)cached.static.push({id:'ruin_'+i,...spot});
          }
        } else return result; // Ruin still building; retry once layout is available.
      }
      if(mapId.startsWith('map_i_town_mine_f_')) {
        const p=playerPosition();
        if(p) {
          const spot=nearestOpen(g,Math.floor(p.x)+6,Math.floor(p.z)+3,5);
          if(spot)cached.static.push({id:'mine_charge',...spot});
        }
      }
      cached.ready=true;
    }
    result.push(...cached.static);
    return result;
  }
  // Authoring-space bounds, computed once per vase. Enlarged around tilted
  // necks rather than assuming an arbitrary .37-radius cylinder.
  // Collision reads the meshes built from the authored furniture parts, not a
  // broad cylinder or the enclosing art box. The box is only a cheap rejection
  // test before THREE.Mesh.raycast checks the actual triangles.
  const shatterRaycaster = THREE.Raycaster ? new THREE.Raycaster() : null;
  const shatterRayStart = THREE.Vector3 && new THREE.Vector3();
  const shatterRayDirection = THREE.Vector3 && new THREE.Vector3();
  const shatterRayOffset = THREE.Vector3 && new THREE.Vector3();
  const shatterRayAcross = THREE.Vector3 && new THREE.Vector3();
  const shatterRayUp = THREE.Vector3 && new THREE.Vector3();
  const shatterRayBox = THREE.Box3 && new THREE.Box3();
  const shatterRayBoxPoint = THREE.Vector3 && new THREE.Vector3();
  const shatterRayHits = [];
  let meshRaycastQueries = 0,meshRaycastBroadphaseRejects = 0,meshRaycastTriangleQueries=0;
  const RAY_SAMPLES = [[0,0],[1,0],[-1,0],[0,1],[0,-1],
    [.70710678,.70710678],[.70710678,-.70710678],[-.70710678,.70710678],[-.70710678,-.70710678]];
  function collectMeshColliders(group) {
    // Only real modeled parts are targets: do not raycast bubble particles,
    // item sprites, invisible anchor guides, or explosion effects.
    const authored = group.userData?.meshById;
    const meshes = authored?.values ? [...authored.values()] : [];
    if (!meshes.length) group.traverse?.(part => { if (part.isMesh) meshes.push(part); }); // Soursap spheres use ordinary geometry, not Furniture Author mesh IDs.
    return meshes.filter(mesh => mesh?.isMesh && mesh.visible !== false
      && mesh.material?.visible !== false && mesh.geometry?.attributes?.position?.count > 0);
  }
  const authoredHitboxWorld = THREE.Box3 && new THREE.Box3();
  const hitboxMin = THREE.Vector3 && new THREE.Vector3(), hitboxMax = THREE.Vector3 && new THREE.Vector3();
  function worldHitbox(vase) {
    if(vase===backCarried)return null; // Carrier collision, not the Burden's authored collider, owns stowed-hit detection.
    const h=vase?.data?.carryable?.hitbox;
    if(!h?.enabled || !authoredHitboxWorld || !hitboxMin || !hitboxMax)return null;
    const c=h.center||{},size=h.size||{};
    const cx=Number(c.x)||0,cy=Number(c.y)||0,cz=Number(c.z)||0;
    const hx=Math.max(.005,Number(size.x)||.43)/2,hy=Math.max(.005,Number(size.y)||.49)/2,hz=Math.max(.005,Number(size.z)||.31)/2;
    vase.group.updateWorldMatrix?.(true,true);
    return authoredHitboxWorld.set(hitboxMin.set(cx-hx,cy-hy,cz-hz),
      hitboxMax.set(cx+hx,cy+hy,cz+hz)).applyMatrix4(vase.group.matrixWorld);
  }
  function refreshMeshBounds(vase) {
    if(!vase?.meshBounds || !vase.meshColliders?.length)return;
    vase.group.updateWorldMatrix?.(true,true);
    vase.meshBounds.makeEmpty();
    // Bounds are refreshed once at spawn/drop, or for an actively moving charge.
    // The visible authored hitbox can supersede mesh triangles for impacts.
    for(const mesh of vase.meshColliders){
      if(!mesh.geometry.boundingBox)mesh.geometry.computeBoundingBox?.();
      if(mesh.geometry.boundingBox) {
        mesh.updateWorldMatrix?.(true,false);
        vase.meshBounds.union(shatterRayBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld));
      }
    }
    const hitbox=worldHitbox(vase);
    if(hitbox)vase.meshBounds.union(hitbox);
  }
  function disposeEmitters(vase) {
    for(const fx of vase.emitters||[])fx.dispose?.();
    vase.emitters=null;
  }
  const backXray=new Map(),heldRenderOrders=new Map();
  const stowedDepthMeshes=new Set(); // Modeled parts that keep depth even when sorted with the shoulder pet.
  const frontXray=new Map(); // Restores the rigid front PNG draw order when the back slot is emptied.
  const skinnedRearOverlays=new Map(); // One back-only skinned draw per currently held player's neck-rigged portrait.
  const rearHeadwearXray=new Map(); // Separate skinned rear HEAD and its headwear pass were missing from the vessel x-ray.
  const CARRIED_VESSEL_RENDER_ORDER=1.4; // Used by held parts; 1.5 is reserved for weapon/tool PNG overlay classification.
  const CARRIED_REAR_RENDER_ORDER=2.4; // Held-only rear PNG remains above the hand-carried Burden.
  const heldBabyLimbs=new Set(); // Child limb meshes, refreshed at existing carry-state polls.
  let lastHeldBabyRearView=false; // Existing mobile debug reports the rear-face exception.
  const STOWED_REAR_RENDER_ORDER=2.05; // Behind a back-stowed Burden while still above ordinary opaque world meshes.
  const STOWED_REAR_HAT_RENDER_ORDER=2.08; // Headwear belongs to the same back-PNG occlusion side while stowed.
  const STOWED_BURDEN_RENDER_ORDER=2.15; // The actual stowed furniture draws between the two portrait PNG faces.
  const STOWED_FRONT_RENDER_ORDER=2.25; // Front PNG occludes the stowed Burden; headwear x-ray keeps its later 2.5 layer.
  const CARRIED_REAR_HEAD_RENDER_ORDER=2.6; // Head's back-only hat/hair pass over the held vessel and hat-front pass.
  function restoreRearHeadwear() {
    for(const [mesh,stored] of rearHeadwearXray){
      mesh.renderOrder=stored.order;
      for(const [material,flags] of stored.materials)if(material){
        material.depthTest=flags.depthTest;
        material.depthWrite=flags.depthWrite;
        material.needsUpdate=true;
      }
    }
    rearHeadwearXray.clear();
  }
  function removeSkinnedRearOverlay(source) {
    const record=skinnedRearOverlays.get(source);
    if(!record)return;
    record.overlay.parent?.remove(record.overlay);
    for(const material of record.overlay.material)material?.dispose?.();
    // Only restore the material we disabled; a rebuilt avatar can replace its
    // material array without having an old overlay overwrite new state.
    if(source.material?.[1]===record.backMaterial)
      record.backMaterial.visible=record.wasVisible;
    source.renderOrder=record.order; // Restore the original front pass when the back Burden leaves or the avatar rebuilds.
    skinnedRearOverlays.delete(source);
  }
  function syncCarrierRearPortrait(body,stowed=false) {
    // PNGPlaneAvatar has TWO layouts: rigid front/back Mesh planes, or ONE
    // SkinnedMesh with separate front/back material groups. The latter has no
    // npc_avatar_back_plane at all, so a rigid-only x-ray silently did nothing
    // on the normal player neck rig.
    const rigidSeen=new Set(),frontSeen=new Set(),skinnedSeen=new Set(),headwearSeen=new Set();
    const liveAvatar=window.WorldPortraitLife?.getPlayerAvatar?.()?.group; // Restricts rear passes to the current portrait, not stale siblings kept during an avatar rebuild.
    const renderRoot=liveAvatar&&isUnderBody(liveAvatar,body)?liveAvatar:body;
    const liveSkinned=renderRoot===liveAvatar?liveAvatar?.userData?.neckRig?.skinnedPlane:null; // New rigs can replace their skinned plane without removing its predecessor yet.
    renderRoot?.traverse?.(mesh=>{
      if(!mesh?.isMesh||mesh.userData?.shattercaskRearOverlay)return;
      // Skinned rear headwear is an independent surface. A skinned torso-only
      // rear overlay never brings it forward through the held Shattercask.
      if(/player_avatar_back_hat_xray_plane$/i.test(String(mesh.name||''))){
        headwearSeen.add(mesh);
        if(!rearHeadwearXray.has(mesh)){
          const materials=(Array.isArray(mesh.material)?mesh.material:[mesh.material]).filter(Boolean);
          window.PngPlaneOutlineOccluder?.registerDepthMesh?.(mesh); // Rear headwear may disable visible depth writes during stow.
          window.HobunjiPortraitOutlineParity?.installMeshHook?.(mesh);
          rearHeadwearXray.set(mesh,{order:mesh.renderOrder,materials:materials.map(material=>
            [material,{depthTest:material.depthTest,depthWrite:material.depthWrite}])});
        }
        mesh.renderOrder=stowed?STOWED_REAR_HAT_RENDER_ORDER:CARRIED_REAR_HEAD_RENDER_ORDER;
        for(const material of (Array.isArray(mesh.material)?mesh.material:[mesh.material]))
          if(material){
            material.depthTest=true;
            material.depthWrite=!stowed; // Back headwear cannot obscure a Burden shown through the back portrait.
          }
        return;
      }
      if(mesh.name==='npc_avatar_front_plane'||mesh.name==='player_avatar_front_plane'){
        frontSeen.add(mesh);
        if(stowed&&!frontXray.has(mesh))frontXray.set(mesh,mesh.renderOrder);
        if(stowed)mesh.renderOrder=STOWED_FRONT_RENDER_ORDER;
        return;
      }
      if(mesh.name==='npc_avatar_back_plane'||mesh.name==='player_avatar_back_plane') {
        rigidSeen.add(mesh);
        const material=Array.isArray(mesh.material)?mesh.material[0]:mesh.material;
        if(!material)return;
        if(!backXray.has(mesh)){
          window.PngPlaneOutlineOccluder?.registerDepthMesh?.(mesh);
          window.HobunjiPortraitOutlineParity?.installMeshHook?.(mesh); // Idempotent for already registered rigid portraits.
          backXray.set(mesh,{material,depthTest:material.depthTest,depthWrite:material.depthWrite,order:mesh.renderOrder});
        }
        mesh.renderOrder=stowed?STOWED_REAR_RENDER_ORDER:CARRIED_REAR_RENDER_ORDER;
        // Keep world depth tests, but never let the rear PNG write depth over
        // a stowed Burden that must render in front of it.
        material.depthTest=true;
        material.depthWrite=stowed?false:backXray.get(mesh).depthWrite;
        return;
      }
      if(!mesh.isSkinnedMesh||!Array.isArray(mesh.material)
        ||mesh.material[1]?.name!=='npc_avatar_skinned_back_material'||!mesh.parent)return;
      if(stowed&&liveSkinned?.isSkinnedMesh&&isUnderBody(liveSkinned,renderRoot)
        &&mesh!==liveSkinned)return; // The old plane can linger in the same avatar root until its replacement is fully installed.
      skinnedSeen.add(mesh);
      if(skinnedRearOverlays.has(mesh)){
        const record=skinnedRearOverlays.get(mesh);
        record.overlay.renderOrder=stowed?STOWED_REAR_RENDER_ORDER:CARRIED_REAR_RENDER_ORDER;
        if(record.overlay.material[1].depthWrite===stowed){
          record.overlay.material[1].depthWrite=!stowed;
          record.overlay.material[1].needsUpdate=true; // Only recompile when switching between held and stowed depth modes.
        }
        mesh.renderOrder=stowed?STOWED_FRONT_RENDER_ORDER:record.order;
        return;
      }
      const backMaterial=mesh.material[1];
      const hiddenFront=new THREE.MeshBasicMaterial({visible:false}); // Back-only overlay: never re-render the opposite face.
      const rearMaterial=backMaterial.clone(); // Same PNG, alpha test, and skinning; independent depth/layer state.
      rearMaterial.visible=true;
      rearMaterial.depthTest=true;
      rearMaterial.depthWrite=!stowed; // Stowed Burdens require the rear pass not to mask their pixels; held keeps its original depth.
      rearMaterial.needsUpdate=true;
      const overlay=new THREE.SkinnedMesh(mesh.geometry,[hiddenFront,rearMaterial]);
      overlay.name='shattercask_carrier_rear_only_xray';
      overlay.userData.shattercaskRearOverlay=true;
      overlay.frustumCulled=false;
      overlay.renderOrder=stowed?STOWED_REAR_RENDER_ORDER:CARRIED_REAR_RENDER_ORDER;
      overlay.bindMode=mesh.bindMode;
      overlay.bind(mesh.skeleton,mesh.bindMatrix); // Share animated bones: no new skinning rig or geometry.
      overlay.matrixAutoUpdate=false;
      overlay.onBeforeRender=()=>{
        overlay.matrix.copy(mesh.matrix);
        overlay.matrixWorld.copy(mesh.matrixWorld); // Follow live body/neck motion, not a frozen pickup pose.
      };
      mesh.parent.add(overlay);
      // The visible rear-only replacement supplies depth at its actual color-pass pose, not the hidden original rear material.
      window.PngPlaneOutlineOccluder?.registerDepthMesh?.(overlay);
      window.HobunjiPortraitOutlineParity?.installMeshHook?.(overlay);
      // The copy above (and the parity lock wrapped around it) only ever draws the
      // overlay at its own matrixWorld or its source portrait's. Publish that pair
      // so the held replay can bound it (js/held-object-render-order.js) instead of
      // redrawing the whole screen on every held-item frame ("skinned-draw-hook").
      Object.defineProperty(overlay,'__hobunjiXrayBoundParity',{
        configurable:true,
        value:{hook:overlay.onBeforeRender,visibleMatrixWorld:mesh.matrixWorld,isFresh:()=>true},
      });
      skinnedRearOverlays.set(mesh,{overlay,backMaterial,wasVisible:backMaterial.visible,order:mesh.renderOrder});
      mesh.renderOrder=stowed?STOWED_FRONT_RENDER_ORDER:mesh.renderOrder;
      backMaterial.visible=false; // Original rear pass must not double-blend under the overlaid rear.
    });
    // The player can rebuild its portrait asynchronously while carrying.
    // Prune stale references and attach the newly generated rear every poll.
    for(const mesh of [...backXray.keys()])if(!rigidSeen.has(mesh)){
      const snapshot=backXray.get(mesh);
      mesh.renderOrder=snapshot.order;
      if(mesh.material===snapshot.material){
        snapshot.material.depthTest=snapshot.depthTest;
        snapshot.material.depthWrite=snapshot.depthWrite;
      }
      backXray.delete(mesh);
    }
    for(const source of [...skinnedRearOverlays.keys()])
      if(!skinnedSeen.has(source))removeSkinnedRearOverlay(source);
    for(const [mesh,order] of [...frontXray])
      if(!stowed||!frontSeen.has(mesh)){
        mesh.renderOrder=order;
        frontXray.delete(mesh);
      }
    // The avatar can also replace its head plane independently of the torso.
    for(const [mesh,original] of [...rearHeadwearXray])
      if(!headwearSeen.has(mesh)){
        mesh.renderOrder=original.order;
        for(const [material,flags] of original.materials)if(material){
          material.depthTest=flags.depthTest;material.depthWrite=flags.depthWrite;
          material.needsUpdate=true;
        }
        rearHeadwearXray.delete(mesh);
      }
  }
  function restoreCarriedMaterial(material,original){
    if(!material||!original)return;
    if(material.depthWrite===original.depthWrite&&material.depthTest===original.depthTest
      &&material.transparent===original.transparent)return;
    material.depthWrite=original.depthWrite;
    material.depthTest=original.depthTest;
    material.transparent=original.transparent;
    material.needsUpdate=true;
  }
  function restoreCarriedMesh(mesh,snapshot){
    mesh.renderOrder=snapshot.order;
    for(const [material,original] of snapshot.materials)restoreCarriedMaterial(material,original);
  }
  function carriedVisualMeshes(burden){
    const meshes=new Set(burden?.meshColliders||[]); // Physical colliders remain authoritative for hits, not for visual coverage.
    // Authored decals, loaded GLB detail meshes, and other children aren't
    // in meshColliders. They must cross the same back-PNG layer as their parent.
    // Points/Sprites/particle effects aren't part of the solid furniture pass.
    burden?.group?.traverse?.(node=>{
      if(!node?.isMesh||node.visible===false)return;
      const materials=Array.isArray(node.material)?node.material:[node.material];
      if(!materials.some(material=>material&&material.visible!==false))return;
      if(node.userData?.shattercaskKeepsOwnDepth){
        stowedDepthMeshes.add(node); // The compositor can order these parts without taking over their materials.
        meshes.delete(node);
      }else meshes.add(node);
    });
    return meshes;
  }
  function syncCarriedMaterials(mesh,snapshot){
    const current=(Array.isArray(mesh.material)?mesh.material:[mesh.material]).filter(Boolean); // Track material replacements on dynamically loaded furniture.
    for(const [material,original] of snapshot.materials)
      if(!current.includes(material))restoreCarriedMaterial(material,original);
    snapshot.materials=snapshot.materials.filter(([material])=>current.includes(material));
    for(const material of current)
      if(!snapshot.materials.some(([tracked])=>tracked===material))
        snapshot.materials.push([material,{
          depthWrite:material.depthWrite,depthTest:material.depthTest,transparent:material.transparent
        }]);
  }
  function isSolidShattercask(burden) {
    return burden?.kind==='shattercask'||burden?.kind==='flameShattercask';
  }
  function prepareSolidShattercaskDepth(burden) {
    // The authored barrel/cup textures use alpha blending despite full surface
    // opacity. Draw solid model parts in the opaque queue, preserving texture
    // cutouts, so a later PNG cannot paint through their unwritten pixels.
    // Only authored modeled parts are changed; decals, particles and truly
    // translucent surfaces keep their existing rules.
    const parts=burden.group?.userData?.meshById; // Construction-time model registry, not a frame traversal.
    if(!parts?.values)return;
    for(const mesh of parts.values()){
      const part=mesh.userData?.authoredPart;
      if(!mesh.isMesh||mesh.visible===false||part?.depthWrite===false
        ||(part&&Number(part.surfaceOpacity??1)<.999))continue;
      for(const material of (Array.isArray(mesh.material)?mesh.material:[mesh.material])){
        if(!material||material.visible===false||material.colorWrite===false
          ||Number(material.opacity??1)<.999||material.depthWrite===false)continue;
        if(material.transparent&&material.map)material.alphaTest=Math.max(Number(material.alphaTest)||0,.1);
        material.transparent=false;
        material.depthTest=true;
        material.depthWrite=true;
        material.needsUpdate=true;
      }
    }
  }
  function usesCarrierXray(burden) {
    // Keep the specialized portrait sandwich for other Burden types.
    return !!burden&&!isSolidShattercask(burden);
  }
  function setHeldRearXray(cask) {
    stowedDepthMeshes.clear();
    heldBabyLimbs.clear();
    const heldXray=cask&&usesCarrierXray(held); // Only legacy carryables enter the depthless hand layer.
    const backXrayActive=cask&&usesCarrierXray(backCarried); // Only legacy back burdens need split portrait ordering.
    if(!heldXray&&!backXrayActive) {
      for(const [mesh,v] of backXray) {
        mesh.renderOrder=v.order;
        if(mesh.material===v.material) {
          v.material.depthTest=v.depthTest;
          v.material.depthWrite=v.depthWrite;
          v.material.needsUpdate=true;
        }
      }
      backXray.clear();
      for(const [mesh,order] of frontXray)mesh.renderOrder=order;
      frontXray.clear();
      for(const source of [...skinnedRearOverlays.keys()])removeSkinnedRearOverlay(source);
      restoreRearHeadwear();
      for(const [mesh,snap] of heldRenderOrders)restoreCarriedMesh(mesh,snap);
      heldRenderOrders.clear();
      return;
    }
    // The hands and back can each hold a different real Burden. Reconcile both
    // every time, including after transitions, rather than leaving stale x-ray
    // state on whichever object was last selected.
    const activeMeshes=new Map(); // Associates each currently carried geometry with its held/back rendering rule.
    const heldBaby=held?.kind==='familyBaby'; // Infants and toddlers share the physical carry kind.
    if(heldXray)for(const mesh of held.meshColliders||[])activeMeshes.set(mesh,heldBaby?'heldBaby':'held');
    if(heldXray&&heldBaby)held.group?.traverse?.(node=>{
      if(node.isMesh&&node.userData?.familyBabyLimbPart)heldBabyLimbs.add(node);
    });
    // The render pass applies to every visible part of the back Burden,
    // including non-colliding decals and newly loaded furniture detail.
    if(backXrayActive)for(const mesh of carriedVisualMeshes(backCarried))activeMeshes.set(mesh,'stowed');
    for(const [mesh,snapshot] of [...heldRenderOrders])
      if(!activeMeshes.has(mesh)){
        restoreCarriedMesh(mesh,snapshot);
        heldRenderOrders.delete(mesh);
      }
    for(const [mesh,mode] of activeMeshes){
      if(!heldRenderOrders.has(mesh))heldRenderOrders.set(mesh,{
        order:mesh.renderOrder,
        materials:(Array.isArray(mesh.material)?mesh.material:[mesh.material]).filter(Boolean)
          .map(material=>[material,{depthWrite:material.depthWrite,depthTest:material.depthTest,transparent:material.transparent}])
      });
      const snapshot=heldRenderOrders.get(mesh);
      snapshot.mode=mode; // The portrait sorter reads the live carry mode independently of raw draw order.
      syncCarriedMaterials(mesh,snapshot);
      // 1.5 is reserved for the weapon replay. A stowed Burden instead enters
      // the PNG transparent draw queue so renderOrder can place it between the
      // owner's rear and front faces, even when the furniture is normally opaque.
      mesh.renderOrder=mode==='stowed'?STOWED_BURDEN_RENDER_ORDER:CARRIED_VESSEL_RENDER_ORDER;
      for(const [material,original] of snapshot.materials){
        const transparent=mode==='stowed'||mode==='heldBaby'?true:original.transparent;
        const depthTest=mode==='stowed'||mode==='heldBaby'?true:original.depthTest;
        const depthWrite=mode==='heldBaby'; // Physical child depth except during the scoped rear-facing color draw.
        if(material.depthWrite!==depthWrite||material.transparent!==transparent||material.depthTest!==depthTest){
          material.depthWrite=depthWrite;
          material.transparent=transparent;
          material.depthTest=depthTest;
          material.needsUpdate=true;
        }
      }
    }
    syncCarrierRearPortrait(backXrayActive?backCarryRoot():carryDeps()?.playerMesh,!!backXrayActive);
  }
  // The rear portrait exception is scoped to the live in-arms child's color
  // draw. World depth tests remain active and all material state is restored
  // before outline/depth replays. No new draw or scene traversal is required.
  function withHeldBabyDepth(camera,draw){
    lastHeldBabyRearView=false;
    const playerChild=held?.kind==='familyBaby'&&held.group?.visible?held:null; // Player's actual hand slot.
    const npcEntries=window.FamilyBabyBurdens?.heldNpcVisuals?.(); // Only active spouse-held entries, no scan of family or NPC registries.
    if((!playerChild&&!npcEntries)||!camera?.matrixWorld)return draw();
    if(camera.updateWorldMatrix)camera.updateWorldMatrix(true,false);
    else camera.updateMatrixWorld?.();
    const c=camera.matrixWorld.elements; // Shared current camera transform.
    let materials,orders; // Allocate only if at least one rear-facing carried child needs an override.
    function visible(node){
      for(;node;node=node.parent)if(node.visible===false)return false;
      return true;
    }
    function isRear(group,portrait){
      if(!group?.visible||!visible(group)||!portrait?.matrixWorld||!visible(portrait))return false;
      portrait.updateWorldMatrix?.(true,false);
      const p=portrait.matrixWorld.elements; // Actual portrait forward axis, not logical movement heading.
      return camera.isOrthographicCamera
        ? c[8]*p[8]+c[9]*p[9]+c[10]*p[10]<0
        : (c[12]-p[12])*p[8]+(c[13]-p[13])*p[9]+(c[14]-p[14])*p[10]<0;
    }
    function defer(mesh,order){
      if(!mesh?.parent||mesh.visible===false)return;
      if(order!==undefined){
        (orders||=new Map()).set(mesh,mesh.renderOrder);
        mesh.renderOrder=order;
      }
      for(const material of (Array.isArray(mesh.material)?mesh.material:[mesh.material])){
        if(!material)continue;
        materials||=new Map();
        if(materials.has(material))continue;
        materials.set(material,[material.depthWrite,material.depthTest,material.transparent]);
        material.depthTest=true;material.depthWrite=false;material.transparent=true;
      }
    }
    try{
      if(playerChild&&isRear(playerChild.group,backCarryPortrait(carryDeps()?.playerMesh))){
        lastHeldBabyRearView=true;
        for(const [mesh,snapshot] of heldRenderOrders)if(snapshot.mode==='heldBaby')defer(mesh);
        for(const mesh of heldBabyLimbs)defer(mesh,CARRIED_VESSEL_RENDER_ORDER-.01);
      }
      if(npcEntries)for(const entry of npcEntries){
        if(entry.child?.carryBy!=='spouse'||entry.child.carryPose!=='arms'||entry.burden?.flying)continue;
        const root=entry.npcGripRoot,group=entry.burden?.group; // Exact carrier avatar, not the player or child's hidden walker.
        const portrait=root?.userData?.neckRig?.skinnedPlane||root?.getObjectByName?.('npc_avatar_front_plane');
        if(!isRear(group,portrait))continue;
        for(const mesh of entry.npcHeldMeshes||[])
          defer(mesh,CARRIED_VESSEL_RENDER_ORDER-(mesh.userData?.familyBabyLimbPart ? .01 : 0));
      }
      return draw();
    }finally{
      if(orders)for(const [mesh,order] of orders)mesh.renderOrder=order;
      if(materials)for(const [material,[write,test,transparent]] of materials){
        material.depthWrite=write;material.depthTest=test;material.transparent=transparent;
      }
    }
  }
  function carryDeps() { return window.ProceduralHandAttachments?.gameDeps || deps() || {}; }
  // Held and stowed Burdens share the species/gender-adjusted posterior frame.
  // Ordinary stowed furniture follows the live portrait; family babies remain on the
  // carrier's body instead, preventing orbiting when the portrait turns independently.
  function backCarryRoot(){
    const composer=window.PlayerBodyTransformComposer; // Authoritative character root, used to locate the live portrait and resolve authored offsets.
    return typeof composer?.getPlayerMesh==='function'?composer.getPlayerMesh():carryDeps()?.playerMesh;
  }
  let backPortraitCache=null; // Cached {body,plane}; back-carry retargets itself after avatar/portrait rebuilds.
  function isUnderBody(node,body){
    for(let cursor=node;cursor;cursor=cursor.parent)if(cursor===body)return true;
    return false;
  }
  function backCarryPortrait(body){
    if(!body?.traverse)return null;
    const activeAvatar=window.WorldPortraitLife?.getPlayerAvatar?.()?.group||null; // Canonical current player portrait, even while the previous PNG still belongs to this rig.
    if(activeAvatar){
      if(!isUnderBody(activeAvatar,body)){backPortraitCache=null;return null;} // During a rebuild, never mount onto a stale sibling.
      const liveSkinned=activeAvatar.userData?.neckRig?.skinnedPlane; // A portrait plane can be rebuilt inside the SAME avatar root.
      if(liveSkinned?.isSkinnedMesh&&isUnderBody(liveSkinned,activeAvatar)){
        backPortraitCache={body,avatar:activeAvatar,plane:liveSkinned};
        return liveSkinned; // Prefer the rig's current plane over a cached predecessor that has not been detached yet.
      }
      if(backPortraitCache?.body===body&&backPortraitCache.avatar===activeAvatar
        &&backPortraitCache.plane?.parent&&isUnderBody(backPortraitCache.plane,activeAvatar))return backPortraitCache.plane;
    }else if(backPortraitCache?.body===body&&!backPortraitCache.avatar
      &&backPortraitCache.plane?.parent&&isUnderBody(backPortraitCache.plane,body))return backPortraitCache.plane;
    const searchRoot=activeAvatar||body; // When game.js has a live avatar, scope detection to it so an old visible portrait cannot win.
    let skinned=null,front=null;
    const directRig=activeAvatar?.userData?.neckRig;
    if(directRig?.skinnedPlane?.isSkinnedMesh&&isUnderBody(directRig.skinnedPlane,searchRoot))
      skinned=directRig.skinnedPlane;
    if(!skinned)searchRoot.traverse(node=>{
      if(!node?.isMesh||node.userData?.shattercaskRearOverlay)return;
      if(!skinned&&node.isSkinnedMesh&&node.material?.[1]?.name==='npc_avatar_skinned_back_material')
        skinned=node;
      if(!front&&(node.name==='npc_avatar_front_plane'||node.name==='player_avatar_front_plane'))
        front=node; // Legacy avatars need the forward-facing plane, never the reversed back plane.
    });
    const plane=skinned||front||null;
    backPortraitCache=plane?{body,avatar:activeAvatar,plane}:null;
    return plane;
  }
  function worldRigQuaternion(node){
    const chain=[],quaternion=new THREE.Quaternion(); // One-off portrait attachment calculation; avoid decomposing mirrored avatar matrices.
    for(let cursor=node;cursor;cursor=cursor.parent)chain.unshift(cursor);
    for(const part of chain)quaternion.multiply(part.quaternion);
    return quaternion;
  }
  // Re-parent ordinary stowed furniture onto the player's portrait so it follows the
  // portrait's own facing/deadzone yaw. Family babies deliberately skip this attachment.
  function mountCarryOnPortrait(group,body,portrait){
    body.updateWorldMatrix?.(true,false);
    portrait.updateWorldMatrix?.(true,false);
    const worldPosition=body.localToWorld(group.position.clone()); // Solve once at mount; repeated solving would cancel the portrait's own deadzone yaw.
    const worldRotation=worldRigQuaternion(body).multiply(group.quaternion);
    const bodyScale=body.getWorldScale(new THREE.Vector3());
    const portraitScale=portrait.getWorldScale(new THREE.Vector3());
    const localScale=new THREE.Vector3(
      group.scale.x*bodyScale.x/(portraitScale.x||1),
      group.scale.y*bodyScale.y/(portraitScale.y||1),
      group.scale.z*bodyScale.z/(portraitScale.z||1));
    const inversePortraitRotation=worldRigQuaternion(portrait).invert();
    portrait.add(group); // Real physical Burden is parented directly to the portrait mesh, not a proxy or the carrier root.
    group.position.copy(portrait.worldToLocal(worldPosition));
    group.quaternion.copy(inversePortraitRotation.multiply(worldRotation));
    group.scale.copy(localScale);
    // Preserve the posterior-based world pose calculated by solveCarryMount.
    // Replacing it with the portrait center floated Nuhongan Burdens at the
    // wrong height. One-time reparenting retains independent portrait yaw.
  }
  function moveBackBurdenToPortrait(vase,body,portrait){ mountCarryOnPortrait(vase.group,body,portrait); }
  // Carrier posterior in its body frame from the species/gender rig profile. A live value
  // (player composer, NPC leg rig) wins; the profile is the safe fallback while rigs load.
  function carrierPosteriorLocal(out,{speciesId,gender,modelHeight,handAttachY,liveY}={}){
    const key=`${String(speciesId||'mao-ao').toLowerCase()}::${String(gender||'male').toLowerCase()}`;
    const profile=window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[key]
      ||window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.['mao-ao::male'];
    const height=finite(modelHeight,.9);
    const computed=window.HOBUNJI_ATTACHMENT_RIG_MATH?.characterPosteriorY?.(
      profile?.posteriorRule,height,finite(handAttachY,height/2));
    const y=Number.isFinite(liveY)&&liveY!==0?liveY:Number.isFinite(computed)?computed:defaultPosteriorY;
    const origin=profile?.anchors?.posterior?.position||{};
    return out.set(finite(origin.x),y,finite(origin.z));
  }
  // THE carry pose: the authored anchor (held billboardAnchor or backCarry) is the point of the
  // carried object that sits at the carrier's posterior + posteriorOffset; the object turns by the
  // inverse anchor rotation and scales by 1/size. Player (alignHeldVase) and NPC carriers share it.
  function solveCarryMount(group,carryable={},isBack=false,posterior){
    const cfg=(isBack&&carryable.backCarry)||carryable.billboardAnchor||{},a=cfg.position||{},r=cfg.rotation||{},o=cfg.posteriorOffset||{};
    heldAnchorEuler.set(finite(r.x)*Math.PI/180,(finite(r.y)+(isBack&&!carryable.backCarry?180:0))*Math.PI/180,finite(r.z)*Math.PI/180);
    authoredAnchorQuat.setFromEuler(heldAnchorEuler).invert();
    group.quaternion.copy(authoredAnchorQuat);
    group.scale.setScalar(1/Math.max(.1,finite(cfg.size,1)));
    // Both poses share the anatomical posterior. Old backCarry.portraitAnchor
    // values are additive fine offsets in the same frame, never an absolute
    // portrait-center attachment that ignores species/gender dimensions.
    const fine=isBack?cfg.portraitAnchor||{}:{}; // Back-only compatibility adjustment for existing authored furniture.
    posteriorOffset.set(finite(o.x)+finite(fine.x),finite(o.y)+finite(fine.y),finite(o.z)+finite(fine.z));
    heldAnchorOffset.set(finite(a.x),finite(a.y),finite(a.z))
      .multiplyScalar(group.scale.x).applyQuaternion(group.quaternion);
    group.position.copy(posterior).add(posteriorOffset).sub(heldAnchorOffset);
    return group;
  }
  function heldItemHolder(){
    const d=carryDeps();
    return d?.heldItemHolder // The throw socket itself; getHeldItemHandTarget is null while carrying (no held plane).
      ||d?.getHeldItemHandTarget?.()?.holder
      ||d?.playerMesh?.children?.find(o=>o?.type==='Group'&&o.userData?.isPngPlane&&!String(o.name||'').trim())||null;
  }
  // "billboardAnchor.position" is the exact point on the authored furniture
  // which mounts to the character's posterior, plus optional posteriorOffset.
  // Solve in playerMesh-local coordinates: world placement of the dropped item
  // must never leak into X/Z while carrying. Both position and scale are
  // transformed before subtraction (old code omitted the scale).
  // Capture the actual held-item animation socket in player portrait space.
  // No hardcoded lateral/forward offsets or duplicated attack-pose samples:
  // the animation driver is the sole owner of the throw sweep.
  function currentThrowSocketPose(out=null){
    const body=carryDeps()?.playerMesh,holder=heldItemHolder();
    if(!body?.worldToLocal||!holder?.getWorldPosition||!holder?.quaternion)return null;
    let cursor=holder;
    socketChain.length=0;
    while(cursor&&cursor!==body){socketChain.unshift(cursor);cursor=cursor.parent;}
    if(cursor!==body){socketChain.length=0;return null;}
    body.updateWorldMatrix?.(true,false);
    holder.updateWorldMatrix?.(true,false);
    const pose=out||{holder:null,position:new THREE.Vector3(),quaternion:new THREE.Quaternion()}; // No out: the captured aim base, allocated once per throw.
    pose.holder=holder;
    body.worldToLocal(holder.getWorldPosition(pose.position));
    if(pose.quaternion.identity)pose.quaternion.identity();else pose.quaternion.yaw=0; // Reset the reused live scratch (the Node test rig models yaw only).
    for(const part of socketChain)pose.quaternion.multiply(part.quaternion);
    socketChain.length=0; // Do not retain the holder chain between frames.
    return pose;
  }
  function alignHeldVase(vase) {
    const isBack=backCarried===vase;
    const body=isBack?backCarryRoot():carryDeps()?.playerMesh;
    if(!body||!vase?.group?.quaternion||!posteriorLocal)return false;
    const bodyMountedBaby=isBack&&vase.kind==='familyBaby'; // Infant remains on the carrier's posterior, not the separately rotating head/portrait plane.
    const portrait=isBack&&!bodyMountedBaby?backCarryPortrait(body):null; // Ordinary back-stowed furniture keeps its established portrait-facing behavior.
    if(portrait&&vase.group.parent===portrait)return true; // Preserve the existing fast path: ordinary furniture never runs the baby-specific posture checks.
    const carryable=vase.data?.carryable||{}; // The back pose uses authored transforms, with an inverted held pose as its fallback.
    const livePosterior=window.PlayerBodyTransformComposer?.getPosteriorY?.(); // One cheap height read; dynamically standing/sitting babies remain at the real posterior.
    const liveY=Number.isFinite(livePosterior)?livePosterior:null;
    const ud=body.userData||{};
    const speciesId=ud.speciesId||ud.species,gender=ud.gender,modelHeight=ud.portraitModelHeight,handAttachY=ud.handAttachY;
    const revision=Number(carryable._backCarryRevision)||0; // FamilyBabyCarryPose only advances this when its authored back transform changes.
    const mounted=vase._backBodyMount; // Cached posterior mount inputs, avoiding expensive per-frame quaternion and species profile solves.
    if(bodyMountedBaby&&vase.group.parent===body&&mounted?.body===body&&mounted.revision===revision
      &&mounted.liveY===liveY&&mounted.modelHeight===modelHeight&&mounted.handAttachY===handAttachY
      &&mounted.speciesId===speciesId&&mounted.gender===gender)return true;
    if(vase.group.parent!==body)body.add(vase.group);
    // The playerMesh is the actual character/posterior frame. The renderer
    // already applies body yaw and camera deadzone to that whole hierarchy.
    // Never inherit the *generic held-item holder's* extra bottle/tool rotation
    // or its world position: doing so rotates authored Z clearance into a
    // different axis and makes authoring disagree with gameplay.
    posteriorOpts.speciesId=speciesId;posteriorOpts.gender=gender;posteriorOpts.modelHeight=modelHeight;
    posteriorOpts.handAttachY=handAttachY;posteriorOpts.liveY=liveY;
    carrierPosteriorLocal(posteriorLocal,posteriorOpts); // Live composer posterior is authoritative; changing it re-anchors the baby.
    solveCarryMount(vase.group,carryable,isBack,posteriorLocal);
    vase._backBodyMount=bodyMountedBaby?{body,revision,liveY,modelHeight,handAttachY,speciesId,gender}:null; // Retrieval and avatar changes invalidate the cached body pose.
    if(isBack&&portrait)moveBackBurdenToPortrait(vase,body,portrait);
    const base=aimingThrow?.socketBase;
    if(aimingThrow?.vase===vase&&base){
      const live=currentThrowSocketPose(socketLive);
      if(live?.holder===base.holder){
        // Rigidly carry the assembled furniture along the same animated tool
        // socket used by thrown weapons. Both authored hand targets now follow
        // the real windup/strike rotation right up to the projectile release.
        socketDelta.copy(live.quaternion).multiply(socketBaseInverse.copy(base.quaternion).invert());
        vase.group.position.sub(base.position).applyQuaternion(socketDelta).add(live.position);
        vase.group.quaternion.premultiply(socketDelta);
      }
    }
    return true;
  }
  function heldHandTarget(){
    return held?.group?.parent&&held.group.parent===carryDeps()?.playerMesh
      ?{holder:held.group,mode:'authored-world',handTargets:held.data?.carryable?.handTargets||{},itemKey:held.kind,groundPoseIdle:!aimingThrow&&held.kind!=='familyBaby'}:null; // Static burdens can lift with both grips; the living infant and committed throw own their own pose.
  }
  function createBurdenEmitters(vase) {
    const authored=window.AuthoredFurniture; // Existing renderer and per-emitter particle budget.
    let colors=null; // Flame charges alone borrow the canonical found-flask palette.
    if(vase.kind==='flameShattercask'){
      const alchemy=window.AlchemySystem; // Read standard recipe colors, never the player's current brewed stack.
      if(!alchemy?.standardRecipeFor||!alchemy?.throwingFlaskColors)return null; // Retry lazy creation if alchemy has not loaded yet.
      const palette=alchemy.throwingFlaskColors(alchemy.standardRecipeFor('fireFlask'));
      colors=[palette.primaryColor,palette.afflictColor].map(color=>'#'+color.toString(16).padStart(6,'0'));
      vase.flameBubbleColors=colors; // Mobile diagnostics report the exact two opening colors.
    }
    let bubbleIndex=0; // Each enabled bubble opening gets its own solid flask color.
    return (vase.data?.particleEmitters||[]).filter(e=>e.enabled!==false).map(e=>{
      const color=colors&&e.type==='bubbles'?colors[bubbleIndex++]:null; // Preserve other emitter types and any extra authored openings.
      return authored.createEmitterVisual(vase.group,color?{...e,colorA:color,colorB:color}:e,24);
    });
  }
  function updateEmitters(dt,mapId,targetScene){
    const rec=records.get(mapId);
    if(rec?.scene!==targetScene||!targetScene)return;
    const player=playerPosition(),cd=carryDeps();
    const cam=cd?.camera||cd?.getActiveCamera?.()||cd?.getCamera?.();
    // Visibility is sampled at 7 Hz, never doing a camera-matrix update,
    // distance calculation and culling for every Shattercask each frame.
    emitterVisibilityElapsed+=dt;
    const recull=emitterVisibilityElapsed>=POLL_S;
    if(recull) {
      emitterVisibilityElapsed=0;
      const frustum=cam?.projectionMatrix&&cam.matrixWorldInverse&&emitterFrustum&&emitterMatrix&&emitterSphere
        ?emitterFrustum.setFromProjectionMatrix(emitterMatrix.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse)):null;
      for(const vase of rec.vases.values()){
        const pos=vase.carried?player:vase.group.position;
        const near=player&&pos&&Math.hypot(pos.x-player.x,pos.z-player.z)<18;
        vase._emitterVisible=!!near&&(!frustum||frustum.intersectsSphere(
          emitterSphere.set(emitterSphere.center.set(pos.x,
            vase.carried ? 0.9 : vase.group.position.y+.55,pos.z),1)));
        if(!vase._emitterVisible)for(const fx of vase.emitters||[])fx.points.visible=false;
      }
    }
    for(const vase of rec.vases.values()){
      if(vase.exploded||!vase._emitterVisible)continue;
      if(!vase.emitters&&window.AuthoredFurniture?.createEmitterVisual)
        vase.emitters=createBurdenEmitters(vase);
      for(const fx of vase.emitters||[])fx.update(dt,true);
    }
  }
  const FRUIT_CARRY_FALLBACK = {
    // Matches the authored Shattercask body and carry rig until its actual furniture data loads.
    carryable: {
      billboardAnchor: { coordinateSpace:'posterior-relative',
        position:{x:-.004,y:-.0788,z:-.1535},rotation:{x:0,y:0,z:0},
        posteriorOffset:{x:0,y:0,z:0},size:.6 },
      handTargets: {
        left:{x:.1701,y:.123,z:.016,rotation:{x:-180,y:0,z:-90}},
        right:{x:-.1132,y:.12,z:.006,rotation:{x:0,y:0,z:90}},
      },
    },
    parts:[{kind:'barrel',transform:{x:.0156,y:.1274,z:.0002}}],
  }; // Startup carry pose for fruit; replaced with furniture-authored values when available.
  let fruitCarryTemplate = FRUIT_CARRY_FALLBACK; // Shared authored Shattercask attachment data for every fruit burden.
  let fruitCarryLoad = null; // One cached async model read, never one request per fruit.
  function fruitCarryableFromShattercask(model) {
    const carry=model?.carryable || FRUIT_CARRY_FALLBACK.carryable;
    const anchor=carry.billboardAnchor || FRUIT_CARRY_FALLBACK.carryable.billboardAnchor;
    const center=model?.parts?.find(part=>part.kind==='barrel')?.transform
      ||FRUIT_CARRY_FALLBACK.parts[0].transform; // Original Shattercask barrel center in furniture-local coordinates.
    const shift=point=>({x:finite(point?.x)-finite(center.x),
      y:finite(point?.y)-finite(center.y),z:finite(point?.z)-finite(center.z)});
    // Fruit geometry is centered at its Burden origin: subtract the barrel's
    // local center from the reference anchor AND grips to preserve identical
    // world-space barrel/fruit centers and hand poses, including throw motion.
    return {
      billboardAnchor:{...anchor,position:shift(anchor.position),
        rotation:{...anchor.rotation},posteriorOffset:{...anchor.posteriorOffset}},
      handTargets:Object.fromEntries(['left','right'].map(side=>[side,{
        ...carry.handTargets?.[side],...shift(carry.handTargets?.[side]),
        rotation:{...carry.handTargets?.[side]?.rotation},
      }])),
      hitbox:{enabled:true,center:{x:0,y:0,z:0},size:{x:.32,y:.32,z:.32}},
    };
  }
  function adoptFruitCarryTemplate(model) {
    if(model===fruitCarryTemplate || !model?.carryable?.billboardAnchor || !model?.parts?.some(part=>part.kind==='barrel'))return;
    fruitCarryTemplate=model; // Follow future edits to the authored Shattercask without another hardcoded fruit pose.
    for(const record of records.values())for(const burden of record.vases.values()){
      if(burden.kind!=='soursap'||burden.exploded)continue;
      burden.data.carryable=fruitCarryableFromShattercask(model);
      if(held===burden)alignHeldVase(burden);
    }
  }
  function ensureFruitCarryTemplate() {
    if(fruitCarryLoad || typeof window.AuthoredFurniture?.load!=='function')return;
    fruitCarryLoad=Promise.resolve().then(()=>window.AuthoredFurniture.load('shattercaskBlasting'))
      .then(adoptFruitCarryTemplate)
      .catch(error=>window.__farmLog?.('[soursap] Shattercask carry profile fallback: '+error.message,'warn'));
  }
  function createVase(rec,p,data) {
    adoptFruitCarryTemplate(data); // The real authored model owns the shared fruit carry pose.
    // Shared construction for procedural and dev-spawned charges: identical model,
    // hit detection, pickup/drop, blast, and cleanup behavior.
    const group=window.AuthoredFurniture.buildGroup(data);
    group.name='shattercask_'+p.id;
    group.position.set(p.col+.5,baseHeight(p.col,p.row),p.row+.5);
    group.userData.shattercaskId=p.id;
    group.userData.shattercaskMap=p.mapId;
    rec.scene.add(group);
    const vase=new Burden({...p,group,data,meshColliders:collectMeshColliders(group),
      meshBounds:THREE.Box3?new THREE.Box3():null,
      emitters:null,exploded:false,carried:false});
    if(vase.meshBounds)refreshMeshBounds(vase);
    rec.vases.set(p.id,vase);
    return vase;
  }
  // Branch fruit is the same physical Burden as pottery, with a different
  // impact strategy. The gameplay module owns its mesh after registration.
  function makeLooseFruitMesh() {
    return new THREE.Mesh(new THREE.SphereGeometry(.15,8,6),
      new THREE.MeshStandardMaterial({color:0xd9542b,roughness:.6,metalness:.05}));
  }
  registerBurdenFactory('soursap', () => {
    ensureFruitCarryTemplate();
    const group = new THREE.Group();
    group.add(makeLooseFruitMesh());
    return {group,data:{carryable:fruitCarryableFromShattercask(fruitCarryTemplate)},displayName:'Soursap Fruit'};
  });
  function registerFruit(mapId, branch, mesh) {
    if (!branch?.fruit?.available || !mesh || !mapId) return null;
    ensureFruitCarryTemplate(); // Can also hydrate the exact authored pose in zones without Shattercask spawns.
    const targetScene = mesh.parent || scene();
    if (!targetScene) return null;
    const rec = recordFor(mapId, targetScene);
    const stem = 'soursap_' + branch.col + '_' + branch.row; // Branch identity is stable; detached fruits need unique physical IDs.
    let id = stem, serial = 2; // Enables the same tree to regrow while its previous fruit is still intact nearby.
    while (retiredWagonFruitIds.has(mapId+':'+id) || (rec.vases.has(id) && !rec.vases.get(id).hanging)) id = stem + '_' + serial++;
    const existing = rec.vases.get(id);
    if (existing && !existing.exploded) {
      existing.fruitBranch = branch; // Chunk regeneration replaces branch objects while preserving coordinates.
      return existing.group;
    }
    const group = new THREE.Group();
    group.name = 'soursap_fruit_' + id;
    group.position.copy(mesh.position);
    mesh.position.set(0, 0, 0);
    group.add(mesh);
    targetScene.add(group);
    const carryable = fruitCarryableFromShattercask(fruitCarryTemplate); // Same posterior placement, hand grip and throw socket as the authored Shattercask.
    const burden = new Burden({
      id, mapId, col: Math.floor(group.position.x), row: Math.floor(group.position.z),
      group, data: { carryable }, kind: 'soursap', fruitBranch: branch, hanging: true,
      meshColliders: collectMeshColliders(group), meshBounds: new THREE.Box3(),
      emitters: null, exploded: false, carried: false, flying: false,
    });
    refreshMeshBounds(burden);
    rec.vases.set(id, burden);
    return group;
  }
  function fruitForBranch(branch, mapId=area()) {
    if (!branch) return null;
    const rec = records.get(mapId);
    for (const fruit of rec?.vases.values() || []) {
      if (fruit.kind === 'soursap' && fruit.hanging
        && fruit.fruitBranch?.col === branch.col && fruit.fruitBranch?.row === branch.row) return fruit;
    }
    return null;
  }
  function rebindFruitBranch(branch, mapId=area(), position=null) {
    const fruit=fruitForBranch(branch,mapId); // Chunk rebuilding can replace branch objects without replacing the fruit mesh.
    if (!fruit || fruit.exploded) return false;
    if (fruit.fruitBranch!==branch) {
      fruit.fruitBranch=branch;
      if (position && [position.x,position.y,position.z].every(Number.isFinite)) {
        fruit.group.position.set(position.x,position.y,position.z); // Keep fruit visually attached after a shifted/regenerated tree.
        fruit.col=Math.floor(position.x);fruit.row=Math.floor(position.z);
        refreshMeshBounds(fruit);
      }
    }
    return true;
  }
  function markFruitHarvested(burden) {
    if (!burden?.fruitBranch) return;
    const branch = burden.fruitBranch;
    if (window.HobunjiCloudForestWildlife?.markFruitHarvested)
      window.HobunjiCloudForestWildlife.markFruitHarvested(branch);
    else if (branch.fruit) {
      branch.fruit.available = false;
      branch.fruit.reserved = false;
      branch.fruit.eatenAtHours = Infinity; // Without the biome clock, never duplicate a detached fruit.
    }
    burden.fruitBranch = null;
    burden.hanging = false;
  }
  function discardFruit(branch, mapId=area()) {
    const fruit = fruitForBranch(branch, mapId);
    if (!fruit || !fruit.hanging) return false;
    records.get(mapId)?.vases.delete(fruit.id);
    fruit.group.parent?.remove(fruit.group);
    fruit.exploded = true;
    return true;
  }
  function pickUpFruit(branch, mapId=area()) {
    const fruit = fruitForBranch(branch, mapId);
    if (!fruit || !fruit.hanging || !branch?.fruit?.available) return false;
    if (!pickUp(fruit)) return false;
    markFruitHarvested(fruit); // A detached branch cannot grow a duplicate while one is carried.
    return true;
  }
  function registerBurdenImpactHandler(kind, handler) {
    const key=String(kind||'').trim();
    if(!key||typeof handler!=='function')return false;
    BURDEN_IMPACT_HANDLERS.set(key,handler); // One impact function owns every new item kind, regardless of which ceiling mechanism releases it.
    return true;
  }
  function registerHangingBurden(options={}) {
    const id=String(options.id||'').trim(),mapId=String(options.mapId||area());
    const targetScene=options.scene||scene(),group=options.group;
    if(!id||!mapId||!targetScene||!group?.isObject3D)return null;
    const rec=recordFor(mapId,targetScene);
    const existing=rec.vases.get(id);
    if(existing&&!existing.exploded)return existing;
    group.updateWorldMatrix?.(true,true);
    if(!group.parent)targetScene.add(group);
    const position=group.getWorldPosition(new THREE.Vector3());
    const burden=new Burden({
      id,mapId,kind:String(options.kind||'shattercask'),group,data:options.data||{},
      displayNameOverride:options.displayName||null,
      col:Math.floor(position.x),row:Math.floor(position.z),
      meshColliders:collectMeshColliders(group),meshBounds:THREE.Box3?new THREE.Box3():null,
      emitters:null,exploded:false,carried:false,hanging:options.hanging!==false,flying:false,
      impactHandler:typeof options.onImpact==='function'?options.onImpact:null,
      invulnerable:options.invulnerable===true, // Family babies never inherit pottery damage or destruction.
      payloadId:options.payloadId||null, // World-saved identity (js/persistent-burdens.js): survives cargo ids, map changes and rebuilt models.
      travels:options.travels===true, // Held burdens normally fall at a map change; these stay in the arms.
      primaryInteraction:options.primaryInteraction||null, // {icon,label,run}: replaces plain pickup on the Interact action.
      noHang:options.noHang===true, // Living carryables cannot be hung from puzzle ropes.
      onThrow:typeof options.onThrow==='function'?options.onThrow:null,
      onPickup:typeof options.onPickup==='function'?options.onPickup:null,
      onDrop:typeof options.onDrop==='function'?options.onDrop:null,
      onLost:typeof options.onLost==='function'?options.onLost:null,
      lostNotified:false,
      fuseSeconds:options.fuseSeconds!=null&&Number.isFinite(Number(options.fuseSeconds))?Math.max(.5,Number(options.fuseSeconds)):null,
      spawnedAtMs:performance.now(),
      fallGroundY:typeof options.fallGroundY==='function'?options.fallGroundY:null,
      hangingMechanismId:options.mechanismId||null,
    });
    group.userData.shattercaskId=id;
    group.userData.shattercaskMap=mapId;
    if(burden.meshBounds)refreshMeshBounds(burden);
    rec.vases.set(id,burden);
    lastEvent='registered ceiling Burden '+id+' ('+burden.kind+')';
    return burden;
  }
  function registerBurdenFactory(kind,factory) {
    const key=String(kind||'').trim();
    if(!key||typeof factory!=='function')return false;
    BURDEN_FACTORIES.set(key,factory);
    return true;
  }
  async function createHangingBurden(options={}) {
    const kind=String(options.kind||'shattercask');
    const mapId=String(options.mapId||area()),targetScene=options.scene||scene();
    if(!mapId||!targetScene)return null;
    const id=String(options.id||('dungeon_hanging_'+kind+'_'+(++devArenaSpawnSerial)));
    if(options.payloadId)loadPersistence(); // Saved payloads may spawn before the first ordinary poll; initialize before registering their visuals.
    const rec=recordFor(mapId,targetScene);
    const existing=rec.vases.get(id);
    if(existing&&!existing.exploded)return existing;
    let built=null,data=options.data||null;
    const factory=BURDEN_FACTORIES.get(kind);
    if(factory)built=await factory({...options,id,mapId,scene:targetScene});
    else if(typeof options.createGroup==='function')built=await options.createGroup({...options,id,mapId,scene:targetScene});
    else if(options.furnitureKey&&typeof window.AuthoredFurniture?.load==='function'
        &&typeof window.AuthoredFurniture?.buildGroup==='function'){
      data=await window.AuthoredFurniture.load(options.furnitureKey);
      if(data)built=window.AuthoredFurniture.buildGroup(data);
    }else if((kind==='shattercask'||kind==='flameShattercask')&&typeof window.AuthoredFurniture?.load==='function'
        &&typeof window.AuthoredFurniture?.buildGroup==='function'){
      data=await window.AuthoredFurniture.load('shattercaskBlasting');
      if(data)built=window.AuthoredFurniture.buildGroup(data);
    }
    const group=built?.group?.isObject3D?built.group:(built?.isObject3D?built:null);
    if(!group)return null;
    data=built?.data||data;
    if(records.get(mapId)!==rec||scene()!==targetScene||area()!==mapId||options.isCurrent?.()===false){
      group.parent?.remove(group);
      return null; // An asynchronous factory may never populate a stale ruin scene.
    }
    const concurrent = rec.vases.get(id);
    if (concurrent && !concurrent.exploded) return concurrent; // Another factory won while this one awaited its art.
    group.name=group.name||('burden_'+kind+'_'+id);
    if(options.anchor?.isObject3D){
      options.anchor.add(group);
      group.position.set(0,Number(options.localY??-.42),0);
    }else{
      targetScene.add(group);
      group.position.set(Number(options.x)||0,Number(options.y)||0,Number(options.z)||0);
    }
    group.updateWorldMatrix?.(true,true);
    const created=registerHangingBurden({
      id,mapId,scene:targetScene,group,data,kind,payloadId:options.payloadId||built?.payloadId,
      travels:options.travels??built?.travels,primaryInteraction:options.primaryInteraction||built?.primaryInteraction,
      displayName:built?.displayName||options.displayName||kind,
      mechanismId:options.mechanismId,
      onImpact:built?.onImpact||options.onImpact,
      invulnerable:options.invulnerable??built?.invulnerable,
      noHang:options.noHang??built?.noHang,
      onThrow:built?.onThrow||options.onThrow,
      onPickup:built?.onPickup||options.onPickup,
      onDrop:built?.onDrop||options.onDrop,
      onLost:built?.onLost||options.onLost,
      hanging:options.hanging!==false,
      fuseSeconds:options.fuseSeconds??built?.fuseSeconds,
      fallGroundY:options.fallGroundY||built?.fallGroundY,
    });
    if(created)try{built?.onCreated?.(created);}catch(error){console.warn('[burden] creation callback failed',error);}
    return created;
  }
  async function createHangingShattercask(options={}) {
    return createHangingBurden({...options,kind:'shattercask',furnitureKey:options.furnitureKey||'shattercaskBlasting',displayName:options.displayName||'Shattercask'});
  }
  function discardBurden(burdenOrId) {
    const burden=typeof burdenOrId==='string'
      ?[...records.values()].map(rec=>rec.vases.get(burdenOrId)).find(Boolean)
      :burdenOrId;
    if(!burden||burden.exploded)return false;
    if(held===burden){held=null;cancelShatterAim();setHeldRearXray(null);if(backCarried)setHeldRearXray(backCarried);prompt();deps()?.refreshActionBar?.();}
    if(backCarried===burden){backCarried=null;setHeldRearXray(null);if(held)setHeldRearXray(held);deps()?.refreshActionBar?.();}
    if(flight?.vase===burden)flight=null; // Growing/restored infants cannot leave a disposed proxy in the live flight integrator.
    downwardFalls.delete(burden.id);fallingFruits.delete(burden.id);
    const rec=records.get(burden.mapId);
    if(rec?.vases.get(burden.id)===burden)rec.vases.delete(burden.id);
    burden.exploded=true;burden.flying=false;burden.hanging=false;
    window.WagonPrototype?.cargoDestroyed?.(burden);
    for(const fx of burden.emitters||[])fx.dispose?.();
    burden.group.parent?.remove(burden.group);
    lastEvent='discarded ceiling Burden '+burden.id;
    if(!burden.lostNotified){burden.lostNotified=true;try{burden.onLost?.(burden,'discarded');}catch(error){console.warn('[burden] loss callback failed',error);}}
    return true;
  }
  function releaseBurdenDownward(burdenOrId,cause='dungeon-fire') {
    return releaseBurden(burdenOrId,cause,null);
  }
  // Releases a burden into the shared fall/impact flight. With a velocity ({x,y,z} world units/s) it
  // travels along an arc (a rope launching a bomb); without one it falls straight down exactly as before.
  function releaseBurdenWithVelocity(burdenOrId,velocity,cause='released') {
    return releaseBurden(burdenOrId,cause,velocity||null);
  }
  function releaseBurden(burdenOrId,cause,velocity) {
    const burden=typeof burdenOrId==='string'
      ?records.get(area())?.vases.get(burdenOrId)
      :burdenOrId;
    if(!burden||burden.exploded||burden.flying||burden.carried||burden===held||!burden.group?.isObject3D)return false;
    const rec=records.get(burden.mapId);
    if(!rec?.scene)return false;
    burden.group.updateWorldMatrix?.(true,true);
    const position=burden.group.getWorldPosition(new THREE.Vector3());
    const quaternion=burden.group.getWorldQuaternion(new THREE.Quaternion());
    const scale=burden.group.getWorldScale(new THREE.Vector3());
    rec.scene.add(burden.group);
    burden.group.position.copy(position);
    burden.group.quaternion.copy(quaternion);
    burden.group.scale.copy(scale);
    burden.group.updateMatrixWorld?.(true);
    burden.col=Math.floor(position.x);burden.row=Math.floor(position.z);
    burden.carried=false;burden.hanging=false;burden.flying=true;burden.hangingMechanismId=null;
    burden.plinthAttached=false;burden.plinthAnchor=null;burden.plinthSurfaceId=null;
    const resolvedGroundY=burden.fallGroundY?.({x:position.x,y:position.y,z:position.z,mapId:burden.mapId,cause}); // y lets multi-story ruins land a bomb on the platform/gallery under it, not the ground story.
    const groundY=Number.isFinite(Number(resolvedGroundY))?Number(resolvedGroundY):thrownGround(position.x,position.z)+.30; // Special Burdens can fall through void tiles; ordinary ceiling payloads keep the Shattercask landing height.
    const launched=!!velocity&&[velocity.x,velocity.y,velocity.z].every(v=>Number.isFinite(Number(v)));
    downwardFalls.set(burden.id,{burden,velocity:launched?Number(velocity.y):0,vx:launched?Number(velocity.x):0,vz:launched?Number(velocity.z):0,horizontal:launched,cause:String(cause||'dungeon-fire'),groundY});
    refreshMeshBounds(burden);
    lastEvent='ceiling Burden released vertically '+burden.id+' via '+cause;
    window.__farmLog?.('[burden] '+lastEvent,'world');
    return true;
  }
  function resolveDownwardImpact(burden,cause,groundY) {
    if(!burden||burden.exploded)return false;
    burden.hanging=false;
    if(Number.isFinite(groundY))burden.group.position.y=groundY;
    // Intact physical burdens must be interactable at the landing tile, not at their release/pickup tile.
    burden.col=Math.floor(burden.group.position.x);burden.row=Math.floor(burden.group.position.z);
    const handler=burden.impactHandler||BURDEN_IMPACT_HANDLERS.get(burden.kind)||burden.data?.carryable?.impactHandler;
    if(typeof handler==='function'){
      const accepted=handler(burden,cause); // Keep flying=true through the callback so existing impact resolvers use the live world-space collision height.
      if(accepted===false){burden.flying=false;refreshMeshBounds(burden);return false;}
      if(!burden.exploded){burden.flying=false;refreshMeshBounds(burden);} // An intact custom Burden remains a live collision target at its new landing position.
      return true;
    }
    if(burden.kind==='soursap')return detonateFruit(burden,cause);
    if(burden.kind==='shattercask'||burden.kind==='flameShattercask')return detonate(burden,cause);
    burden.flying=false;
    refreshMeshBounds(burden);
    lastEvent='ceiling Burden landed '+burden.id+' via '+cause;
    return true; // An unregistered future Burden safely lands intact until it supplies its own impact handler.
  }
  function updateBurdenFalls(dt) {
    const step=Math.max(0,Math.min(.1,Number(dt)||0));
    if(!step)return;
    for(const [id,state] of downwardFalls){
      const burden=state.burden;
      if(!burden||burden.exploded||burden.mapId!==area()||!burden.group?.parent){downwardFalls.delete(id);continue;}
      const from=burden.group.position.clone();
      state.velocity-=13*step;
      const nextY=from.y+state.velocity*step;
      const endX=from.x+(state.vx||0)*step,endZ=from.z+(state.vz||0)*step;
      if(state.horizontal){ // A launched burden crosses ground of varying height: re-resolve it under the new position each step.
        const resolved=burden.fallGroundY?.({x:endX,y:from.y,z:endZ,mapId:burden.mapId,cause:state.cause});
        state.groundY=Number.isFinite(Number(resolved))?Number(resolved):thrownGround(endX,endZ)+.30;
      }
      const end=new THREE.Vector3(endX,Math.max(state.groundY,nextY),endZ);
      const radius=Math.max(.08,Number(burden.impactRadius)||.2);
      const otherHit=state.settlingAfterWeaponImpact?null:projectileHit(from,end,radius,1,burden.mapId);
      const volumeHit=state.settlingAfterWeaponImpact?null:(window.NearbyVolumeCollision?.segmentHit?.(from,end,radius,false,burden.group)||null); // After a horizontal bomb impact, settle vertically at the last clear point using the support sampler.
      if(otherHit||volumeHit){
        const burdenHitFirst=!!otherHit&&(!volumeHit||otherHit.t<=volumeHit.t); // Never impact a farther Burden through a nearer environmental blocker.
        const t=Math.max(0,Math.min(1,burdenHitFirst?Number(otherHit.t):Number(volumeHit.t)));
        if(state.cause==='witch-bomb-weapon-knockback') {
          const segmentLength=Math.hypot(end.x-from.x,end.y-from.y,end.z-from.z); // Back away from the contact surface slightly before the vertical settle.
          burden.group.position.lerpVectors(from,end,Math.max(0,t-.02/Math.max(.02,segmentLength)));
          if(burdenHitFirst)hitProjectile(otherHit);
          state.vx=0;state.vz=0;state.velocity=Math.min(0,state.velocity);state.settlingAfterWeaponImpact=true;
          continue;
        }
        burden.group.position.lerpVectors(from,end,t);
        if(burdenHitFirst)hitProjectile(otherHit);
        downwardFalls.delete(id);
        resolveDownwardImpact(burden,state.cause+'-collision',burden.group.position.y);
        continue;
      }
      burden.group.position.copy(end);
      if(nextY<=state.groundY+.002){
        downwardFalls.delete(id);
        resolveDownwardImpact(burden,state.cause+'-ground-impact',state.groundY);
      }
    }
  }

  function startFruitFall(fruit, cause='shot') {
    if (!fruit || fruit.exploded || fruit.flying) return false;
    const rec = records.get(fruit.mapId);
    if (!rec) return false;
    fruit.group.updateWorldMatrix?.(true, true);
    const world = fruit.group.getWorldPosition(new THREE.Vector3());
    if (held === fruit) {
      cancelShatterAim(); setHeldRearXray(null); held = null;
      if(backCarried)setHeldRearXray(backCarried); // Dropping hand fruit must not hide the separate back burden.
      prompt(); deps()?.refreshActionBar?.();
    }
    rec.scene.add(fruit.group);
    fruit.group.position.copy(world);
    fruit.group.quaternion.identity();
    fruit.group.scale.setScalar(1);
    markFruitHarvested(fruit);
    fruit.carried = false;
    fruit.flying = true;
    fruit.hanging = false;
    fruit.col = Math.floor(world.x); fruit.row = Math.floor(world.z);
    fallingFruits.set(fruit.id, { fruit, velocity: 0, cause }); // Gravity and collision resolved once per frame in tick().
    lastEvent = 'falling Soursap Fruit ' + fruit.id + ' via ' + cause;
    return true;
  }
  function releaseFruitFromTree(mapId, col, row) {
    const rec = records.get(mapId);
    const fruit = [...(rec?.vases.values() || [])].find(obj => obj.kind === 'soursap'
      && obj.hanging && obj.fruitBranch?.col === col && obj.fruitBranch?.row === row);
    if (!fruit) return false;
    const spot = nearestOpen(grid(), col, row, 3) || { col, row };
    markFruitHarvested(fruit);
    fruit.col = spot.col; fruit.row = spot.row;
    fruit.group.position.set(spot.col + .5, baseHeight(spot.col, spot.row) + .16, spot.row + .5);
    fruit.hanging = false; fruit.flying = false;
    refreshMeshBounds(fruit);
    if(!looseFruitHistory.has(mapId))looseFruitHistory.set(mapId,new Map());
    looseFruitHistory.get(mapId).set(fruit.id,{col:spot.col,row:spot.row,treeCol:col,treeRow:row});
    persistWorld(); // Safe fruit survives departure/return without exploding or respawning in the tree.
    lastEvent = 'tree-felled safe Soursap Fruit ' + fruit.id;
    return true;
  }
  function updateFruitFalls(dt) {
    for (const [id, state] of fallingFruits) {
      const fruit = state.fruit;
      if (!fruit || fruit.exploded || fruit.mapId !== area()) { fallingFruits.delete(id); continue; }
      state.velocity -= 13 * dt;
      const y = thrownGround(fruit.group.position.x, fruit.group.position.z) + .15;
      fruit.group.position.y = Math.max(y, fruit.group.position.y + state.velocity * dt);
      fruit.group.rotation.z += dt * 5;
      if (fruit.group.position.y <= y + .002) {
        fallingFruits.delete(id);
        detonate(fruit, state.cause + '-ground-impact');
      }
    }
  }
  async function spawnRandomInDevArena() {
    const mapId='map_dev_arena';
    if(area()!==mapId)throw new Error('Enter the Testing Arena to spawn a Shattercask.');
    if(devArenaSpawnPending)throw new Error('A Shattercask is already being spawned.');
    loadPersistence();
    const targetScene=scene(),g=grid();
    if(!targetScene||!Array.isArray(g)||!g.length)throw new Error('Testing Arena grid is not ready.');
    const rec=recordFor(mapId,targetScene);
    const player=playerPosition();
    const occupied=new Set([...rec.vases.values()].filter(v=>!v.exploded&&!v.carried)
      .map(v=>key(v.col,v.row)));
    let spot=null,eligible=0;
    // One bounded arena-grid scan per button press; reservoir sampling yields
    // a uniform random tile without allocating/shuffling a tile list.
    for(let row=1;row<g.length-1;row++)for(let col=1;col<(g[row]?.length||0)-1;col++) {
      const tile=g[row][col],type=String(tile?.type||'').toLowerCase();
      if(!validTile(g,col,row)||tile.blocked||tile.solid||tile.walkable===false||Number(tile.water)>0
          ||['wall','cliff','lava','void','boundary','solid'].includes(type)
          ||window.GridTileAccessors?.isTownBuildingCollisionTile?.(col,row,mapId)
          ||occupied.has(key(col,row)))continue;
      // Don't spawn inside the player's standing/interaction footprint.
      if(player&&Math.abs(col+.5-player.x)<1.5&&Math.abs(row+.5-player.z)<1.5)continue;
      if(Math.random()<1/++eligible)spot={col,row};
    }
    if(!spot)throw new Error('No unoccupied walkable tile in the Testing Arena.');
    devArenaSpawnPending=true;
    try {
      const data=await window.AuthoredFurniture?.load?.('shattercaskBlasting');
      if(!data||typeof window.AuthoredFurniture?.buildGroup!=='function')
        throw new Error('Shattercask furniture art failed to load.');
      // Never add a late async spawn to an arena scene the player has left.
      if(area()!==mapId||scene()!==targetScene||records.get(mapId)!==rec)
        throw new Error('Shattercask spawn canceled after leaving the arena.');
      const id='dev_'+(++devArenaSpawnSerial);
      createVase(rec,{id,mapId,...spot},data);
      lastEvent='arena spawned '+id+' at '+spot.col+','+spot.row+' (from '+eligible+' open tiles)';
      window.__farmLog?.('[shattercask] '+lastEvent,'world');
      return {id,...spot,eligible};
    } finally {devArenaSpawnPending=false;}
  }
  async function ensureArea(mapId,targetScene,g) {
    if(!mapId||!targetScene||!g)return;
    const rec=recordFor(mapId,targetScene);
    if(spawnPromises.has(mapId))return; // The pending owner will revalidate its placements when the model resolves.
    const placements=eligiblePlacements(mapId,g,targetScene,rec.vases).filter(p=>Number.isInteger(p.col)&&Number.isInteger(p.row)
      &&!persisted.has(mapId+':'+p.id)&&!rec.vases.has(p.id)&&validTile(g,p.col,p.row,mapId));
    if(!placements.length)return;
    spawnPromises.add(mapId);
    try {
      const data=await window.AuthoredFurniture?.load?.('shattercaskBlasting');
      if(!data || records.get(mapId)!==rec || scene()!==targetScene)return; // No scene creation or history replay in a stale async load callback.
      for(const p of placements) {
        if(persisted.has(mapId+':'+p.id)||rec.vases.has(p.id)||!validTile(g,p.col,p.row,mapId))continue;
        createVase(rec,{...p,mapId},data);
      }
      lastEvent='placed '+placements.length+' in '+mapId;
    } catch(error) {lastEvent='model load failed: '+error.message;console.warn('[shattercask]',error);}
    finally{spawnPromises.delete(mapId);}
  }
  function allActive() {return records.get(area())?.vases || new Map();}
  function senseTargets(targetScene) {
    const out=[];
    for(const rec of records.values())if(rec.scene===targetScene)for(const cask of rec.vases.values())
      if(!cask.exploded&&cask!==backCarried)out.push(cask.group); // Stowed Burdens use their carrier's hitbox, never their own target mesh.
    return out;
  }
  function switchEquipment() {
    const d=deps();
    return {
      weapon:d?.getEquippedWeaponKey?.() ?? window.RangedWeapons?.equippedRangedKey?.() ?? null,
      tool:d?.getEquippedToolKey?.() ?? null,
      item:d?.getActiveInventoryItem?.()?.key ?? null,
    };
  }
  function stowEquipmentForCarry() {
    if (window.MusicMinigame?.state?.active) window.MusicMinigame.close?.(); // Release instrument grips and the music action lock before claiming both hands.
    window.ActionArcUI?.stowForCarry?.();
  }
  // Burdens no direct pickup may take: wagon cargo (the wagon unloads it) and a
  // Key Statue seated in a plinth, which stays there for good. Every direct
  // pickup path (Tool Select, contextual actions, scripts) goes through here.
  function pickupLocked(cask) {
    return !!cask.plinthAttached&&(cask.plinthSurfaceId==='wagon-bed'||cask.kind==='keyStatue');
  }
  function pickUp(cask) {
    if(!cask||cask.exploded||cask.flying||held||cask.mapId!==area()||pickupLocked(cask))return false;
    // The contextual Tool Select press stows whatever is held automatically.
    stowEquipmentForCarry();
    held=cask;cask.carried=true;
    alignHeldVase(cask);
    setHeldRearXray(cask);
    try{cask.onPickup?.(cask);}catch(error){console.warn('[burden] pickup callback failed',error);}
    Object.assign(lastEquipment,switchEquipment());
    lastEvent='picked up '+cask.id;
    if(cask.payloadId)window.PersistentBurdens?.captureCarryChange?.(cask);
    prompt(); // Claim Action 1/2 immediately after the Tool Select pickup.
    deps()?.refreshActionBar?.(); // Rebuild native tool/item slots on every input device.
    deps()?.showToast?.('Carrying ' + cask.displayName + ' — Action 1: hold and release to throw; Action 2: drop.',false);
    return true;
  }
  function backCarriedInfo(){
    return backCarried&&!backCarried.exploded
      ?{id:backCarried.id,kind:backCarried.kind,displayName:backCarried.displayName,payloadId:backCarried.payloadId}:null;
  }
  function backCarrierPosition(burden){
    if(!burden||backCarried!==burden)return null;
    const p=playerPosition();
    if(!p)return null;
    burden.group?.updateWorldMatrix?.(true,true);
    const world=burden.group?.getWorldPosition?.(carriedWorldPosition);
    return {x:p.x,z:p.z,y:world?.y??baseHeight(Math.floor(p.x),Math.floor(p.z))+.3};
  }
  // Restore an already registered saved payload without displacing the other carry slot.
  function restorePlayerCarry(burden,slot){
    if(!burden?.payloadId||burden.exploded||burden.flying||burden.carried||burden.mapId!==area()||pickupLocked(burden))return false;
    if(slot==='hands')return pickUp(burden);
    if(slot!=='back'||backCarried)return false;
    backCarried=burden;burden.carried=true;
    alignHeldVase(burden);
    setHeldRearXray(held||burden);
    observedCarrier=deps()?.player||null;
    observedAttackAt=Number.isFinite(Number(observedCarrier?.lastAttackReceivedAt))?Number(observedCarrier.lastAttackReceivedAt):null;
    lastEvent='restored '+burden.id+' on back';
    prompt();syncToolArchPickup();deps()?.refreshActionBar?.();
    return true;
  }
  function stowOnBack(){
    if(!held||backCarried||held.exploded||held.flying||held.mapId!==area())return false;
    const burden=held;
    cancelShatterAim();
    held=null;backCarried=burden;
    burden.carried=true;
    alignHeldVase(burden);
    setHeldRearXray(burden);
    observedCarrier=deps()?.player||null;
    observedAttackAt=Number.isFinite(Number(observedCarrier?.lastAttackReceivedAt))?Number(observedCarrier.lastAttackReceivedAt):null;
    lastEvent='stowed '+burden.id+' on back';
    if(burden.payloadId)window.PersistentBurdens?.captureCarryChange?.(burden);
    prompt();syncToolArchPickup();deps()?.refreshActionBar?.();
    deps()?.showToast?.(burden.displayName+' stowed on back — select it from the tool arch to take it out.',false);
    return true;
  }
  function takeFromBack(){
    if(held||!backCarried||backCarried.exploded||backCarried.mapId!==area())return false;
    stowEquipmentForCarry();
    const burden=backCarried;
    backCarried=null;held=burden;
    alignHeldVase(burden);
    setHeldRearXray(burden);
    Object.assign(lastEquipment,switchEquipment());
    lastEvent='retrieved '+burden.id+' from back';
    if(burden.payloadId)window.PersistentBurdens?.captureCarryChange?.(burden);
    prompt();syncToolArchPickup();deps()?.refreshActionBar?.();
    deps()?.showToast?.('Carrying '+burden.displayName+' — Action 1: throw; Action 2: drop.',false);
    return true;
  }
  function impactBackOnCarrierHit(cause='carrier-hit',actor=null){
    const burden=backCarried;
    if(!burden||burden.exploded)return false;
    const explosive=burden.kind==='shattercask'||burden.kind==='flameShattercask'||burden.kind==='soursap'
      ||burden.explodeOnCarrierHit===true||burden.data?.carryable?.explodeOnHit===true;
    if(!explosive)return false; // A witch-bomb's fuse continues, but an ordinary hit does not trigger it.
    return detonate(burden,cause,actor);
  }
  function trackCarrierDamage(){
    const player=deps()?.player||null,receivedAt=Number(player?.lastAttackReceivedAt);
    if(observedCarrier!==player){
      observedCarrier=player;
      observedAttackAt=Number.isFinite(receivedAt)?receivedAt:null;
      return;
    }
    // ResourceSystem.applyDamage writes this timestamp for a direct hit even
    // when enhanced Health absorbs the impact. Affliction ticks never write it.
    if(Number.isFinite(receivedAt)&&Number.isFinite(observedAttackAt)&&receivedAt>observedAttackAt){
      observedAttackAt=receivedAt;
      if(window.ResourceSystem?.isLastReceivedDirectImpact?.(player)!==false) impactBackOnCarrierHit('carrier-direct-hit',window.ResourceSystem?.getLastDirectImpactActor?.(player));
    }else if(Number.isFinite(receivedAt))observedAttackAt=receivedAt;
  }
  function transferBackToArea(mapId,burden=backCarried){
    const targetScene=scene(); // Both hand-carried and back-stowed babies share the ordinary burden migration.
    if(!burden||burden.mapId===mapId||!mapId||!targetScene)return;
    const oldMapId=burden.mapId,oldId=burden.id; // Used to retire the original static spawn before changing the physical object's identity.
    const oldRecord=records.get(oldMapId);
    const newRecord=recordFor(mapId,targetScene);
    if(oldRecord?.vases.get(oldId)===burden)oldRecord.vases.delete(oldId);
    // Shattercasks are normally regenerated from their stable area-local IDs.
    // Mark the ORIGINAL placement consumed on first departure, without
    // destroying the item in the player's possession.
    if((burden.kind==='shattercask'||burden.kind==='flameShattercask')&&!burden._backOriginalSpawnRetired){
      burden._backOriginalSpawnRetired=true;
      saveConsumed(oldMapId+':'+oldId);
      // Reserve a separate ID BEFORE the destination's async authored
      // furniture loads. Otherwise its unspawned static charge could be
      // silently suppressed by the traveling charge with the same local ID.
      burden._backTravelId='traveling_back_'+(++devArenaSpawnSerial)+'_'+oldId;
    }
    // Keep the traveling identity stable between rooms. Other Burden kinds
    // retain their authored IDs unless a populated destination collides.
    let nextId=burden._backTravelId||oldId,serial=1;
    while(newRecord.vases.has(nextId)&&newRecord.vases.get(nextId)!==burden)
      nextId=(burden._backTravelId||oldId)+'_back_'+serial++;
    if(burden._backTravelId)burden._backTravelId=nextId;
    burden.id=nextId;
    newRecord.vases.set(nextId,burden);
    burden.mapId=mapId;
    burden.group.userData.shattercaskId=nextId;
    burden.group.userData.shattercaskMap=mapId;
    try{burden.onTransfer?.(burden,oldMapId,mapId);}catch(error){console.warn('[burden] transfer callback failed',error);}
    lastEvent='carried '+nextId+' into '+mapId;
  }
  // Reuse the back-burden map migration for an NPC parent carrying a real infant burden.
  function transferCarriedBurdenToArea(mapId, burden) {
    if (!burden?.carried || !mapId || mapId !== area()) return false;
    transferBackToArea(mapId, burden);
    return burden.mapId === mapId;
  }
  // A zone scene may be rebuilt while a nonpersistent physical Burden lives on a family NPC.
  // Repair only the registry entry; never create a duplicate Burden, move a held object, or reset its grip.
  function isRegisteredBurden(burden, targetScene=null) {
    const rec=records.get(burden?.mapId); // Registry identity, not the presence of a visible model, proves interaction ownership.
    return !!burden&&!burden.exploded&&!!rec&&(!targetScene||rec.scene===targetScene)&&rec.vases.get(burden.id)===burden;
  }
  function rebindRegisteredBurden(burden) {
    const mapId=area(),targetScene=scene();
    if(!burden||burden.exploded||burden.mapId!==mapId||!targetScene)return false;
    const existing=records.get(mapId);
    if(existing?.scene===targetScene&&existing.vases.get(burden.id)===burden)return true;
    const rec=recordFor(mapId,targetScene); // Shared scene identity already handles old-zone record invalidation.
    const conflicting=rec.vases.get(burden.id);
    if(conflicting&&conflicting!==burden&&!conflicting.exploded)return false;
    rec.vases.set(burden.id,burden);
    lastEvent='rebound Burden '+burden.id+' after scene rebuild';
    return true;
  }
  // Owned wagon cargo is a detached physical item, not a second copy of a
  // procedural source or a serialized Three.js object. Factories rebuild its
  // native model and impact behavior; actor/puzzle-owned proxies are not cargo.
  function canPersistWagonBurden(burden) {
    return !!burden && !burden.invulnerable && (isSolidShattercask(burden)
      || BURDEN_FACTORIES.has(burden.kind));
  }
  function retireWagonSource(source) {
    if (!source?.mapId || !source.id) return;
    if (source.kind === 'charge') persisted.add(source.mapId+':'+source.id);
    else if (source.kind === 'fruit') {
      retiredWagonFruitIds.add(source.mapId+':'+source.id);
      looseFruitHistory.get(source.mapId)?.delete(source.id);
    }
  }
  function prepareWagonBurden(burden) {
    if (!canPersistWagonBurden(burden)) return null;
    loadPersistence();
    const snapshot = snapshotWagonBurden(burden);
    if (burden.id.startsWith('wagon_cargo_')) return {snapshot,source:null};
    // Prepare a serializable identity but leave the original object and
    // source alone until the same save commits both cargo and source receipt.
    snapshot.id = 'wagon_cargo_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2);
    const kind = isSolidShattercask(burden) && !burden._backOriginalSpawnRetired ? 'charge'
      : burden.kind === 'soursap' && looseFruitHistory.get(burden.mapId)?.has(burden.id) ? 'fruit' : null;
    const source = kind ? {mapId:burden.mapId,id:burden.id,kind,cycle:storeIdentity.slice(storeIdentity.lastIndexOf('|')+1)} : null;
    return {snapshot,source};
  }
  function commitWagonBurden(burden, prepared) {
    const {snapshot,source} = prepared;
    retireWagonSource(source); // Save already committed the receipt; no separate storage write can lose the item.
    const rec = recordFor(burden.mapId, scene());
    if (rec.vases.get(burden.id) === burden) rec.vases.delete(burden.id);
    burden.id = snapshot.id;
    burden._backOriginalSpawnRetired = true;
    burden._backTravelId = burden.id;
    burden.group.userData.shattercaskId = burden.id;
    rec.vases.set(burden.id, burden);
  }
  function snapshotWagonBurden(burden) {
    const snapshot = {id:burden.id,kind:burden.kind,displayName:burden.displayName,localY:burden.group.position.y};
    if (burden.payloadId) snapshot.payloadId = burden.payloadId;
    if (Number.isFinite(burden.fuseSeconds))
      snapshot.fuseSeconds = Math.max(.5, burden.fuseSeconds-(performance.now()-burden.spawnedAtMs)/1000);
    return snapshot;
  }
  async function restoreWagonBurden(snapshot, anchor, isCurrent) {
    if (typeof snapshot?.id !== 'string' || typeof snapshot.kind !== 'string' || !isCurrent()) return null;
    loadPersistence(); // Do not let the first ordinary burden poll erase new registrations.
    const burden = await createHangingBurden({
      ...snapshot, anchor, localY: Number.isFinite(snapshot.localY) ? snapshot.localY : .015,
      hanging:false, isCurrent,
    });
    if (!burden) return null;
    if (!isCurrent()) {
      if (burden.group.parent === anchor) suspendWagonBurden(burden);
      return null;
    }
    if (burden.group.parent !== anchor) return null; // Never claim a conflicting live ID.
    burden.plinthAttached = true;
    burden.plinthAnchor = anchor;
    burden.plinthSurfaceId = 'wagon-bed';
    burden._backOriginalSpawnRetired = true;
    burden._backTravelId = burden.id;
    refreshMeshBounds(burden);
    return burden;
  }
  // Suspend is terminal for the live object: every caller keeps only the
  // saved snapshot and restoreWagonBurden rebuilds through the factory, so
  // the detached group's GPU resources must be released here or each
  // wagon send-home/rehome leaks a full authored model. Producers mark
  // borrowed/shared art on the node (wall-torch cache, shared canvas
  // sprites, boulder art, shingles, foliage, tool geometry) and shared
  // part textures self-protect (furnitureShared/statueSharedTexture, with
  // no-op dispose in ProceduralFurniture); those are never disposed.
  // Only material.map is considered, matching FestivalProps/
  // FurnitureVesselRuntime teardown: other texture slots in this pipeline
  // are cache-owned. Suspend-time only; no per-frame cost.
  function disposeSuspendedBurdenVisual(burden) {
    const group = burden?.group;
    if (!group?.traverse) return;
    const geometries = new Set(), materials = new Set(), textures = new Set(); // Dedupe parts sharing one geometry/material within the group.
    const sharedGeometries = new Set(), sharedMaterials = new Set(), sharedTextures = new Set(); // A resource borrowed by any marked node survives, even if an unmarked sibling also uses it.
    const nodeMaterials = node => (Array.isArray(node.material) ? node.material : [node.material]).filter(Boolean);
    group.traverse(node => {
      const ud = node.userData || {};
      if (!(ud.hobunjiSharedWallTorchArt || ud.hobunjiSharedSurfaceSprite || ud.hobunjiSharedBurdenArt
        || ud.sharedShingle || ud.sharedToolGeometry || ud.festivalSharedFoliage)) return;
      if (node.geometry) sharedGeometries.add(node.geometry);
      for (const material of nodeMaterials(node)) { sharedMaterials.add(material); if (material.map) sharedTextures.add(material.map); }
    });
    group.traverse(node => {
      if (node.isInstancedMesh) node.dispose?.(); // Instance buffers are instance-owned even when geometry/material are shared.
      if (node.geometry && !sharedGeometries.has(node.geometry)
        && !node.geometry.userData?.devRuinSharedPrimitive) geometries.add(node.geometry);
      for (const material of nodeMaterials(node)) {
        if (sharedMaterials.has(material) || materials.has(material)) continue;
        materials.add(material);
        const map = material.map;
        if (map && !sharedTextures.has(map) && !map.userData?.furnitureShared && !map.userData?.statueSharedTexture) textures.add(map);
      }
    });
    for (const texture of textures) texture.dispose?.();
    for (const material of materials) material.dispose?.();
    for (const geometry of geometries) geometry.dispose?.();
    burden.meshColliders = []; // Drop references so the retired group can be collected with the burden.
  }
  function suspendWagonBurden(burden) {
    if (!burden) return;
    const rec = records.get(burden.mapId);
    if (rec?.vases.get(burden.id) === burden) rec.vases.delete(burden.id);
    disposeEmitters(burden);
    burden.group.parent?.remove(burden.group);
    disposeSuspendedBurdenVisual(burden);
  }
  function rehomeWagonBurden(burden, mapId) {
    if (!burden || burden.exploded || mapId !== area()) return false;
    loadPersistence();
    if (burden.mapId !== mapId) transferBackToArea(mapId, burden);
    return rebindRegisteredBurden(burden);
  }
  // Takes the carried burden out of the player's hands without placing it anywhere; the caller owns
  // positioning it next (hanging it on a rope). Mirrors the hand-off in placeHeldBurdenOnSurface.
  function detachHeldBurden() {
    if (!held || held.exploded || held.flying || held.mapId !== area()) return null;
    const burden = held;
    cancelShatterAim(); setHeldRearXray(null);
    burden.carried = false;
    held = null;
    if(backCarried)setHeldRearXray(backCarried);
    prompt();
    deps()?.refreshActionBar?.();
    lastEvent = 'released ' + burden.id + ' from the hands';
    return burden;
  }
  // Takes a burden off the local player (hands or back) for another carrier, who positions the group from here on.
  function claimFromPlayer(burden) {
    if(!burden||burden.exploded||(burden!==held&&burden!==backCarried))return false;
    if(burden===held)cancelShatterAim();
    setHeldRearXray(null);
    if(burden===held)held=null;else backCarried=null;
    if(held||backCarried)setHeldRearXray(held||backCarried);
    prompt();syncToolArchPickup();deps()?.refreshActionBar?.();
    return true;
  }
  // Gives a burden to a character other than the player: out of its anchor or the ground, into the scene, not pickable.
  function handToCarrier(burden,carrier) {
    const rec=records.get(burden?.mapId);
    if(!rec||burden.exploded||burden.flying)return false;
    const wasPlayer=isPlayerCarried(burden); // Persist the completed hand-off, not the intermediate detached state.
    if(wasPlayer)claimFromPlayer(burden);
    rec.scene.add(burden.group);
    burden.group.quaternion?.identity?.();burden.group.scale?.setScalar?.(1);
    burden.carried=true;burden.enemyCarrier=carrier||null;
    burden.plinthAttached=false;burden.plinthAnchor=null;burden.plinthSurfaceId='';
    prompt();
    if(wasPlayer&&burden.payloadId)window.PersistentBurdens?.captureCarryChange?.(burden);
    return true;
  }
  // Sets any burden down on open ground nearest (x, z) and makes it an ordinary loose burden again.
  function setDownAt(burden,x,z) {
    const rec=records.get(burden?.mapId);
    if(!rec||burden.exploded)return false;
    const wasPlayer=isPlayerCarried(burden); // Save the final ground position even if the next tick never runs.
    if(wasPlayer)claimFromPlayer(burden);
    const origin=nearestOpen(grid(),Math.floor(x),Math.floor(z),4)||{col:Math.floor(x),row:Math.floor(z)};
    downwardFalls.delete(burden.id);
    burden.col=origin.col;burden.row=origin.row;
    rec.scene.add(burden.group);
    burden.group.quaternion?.identity?.();burden.group.scale?.setScalar?.(1);
    burden.group.position.set(burden.col+.5,baseHeight(burden.col,burden.row),burden.row+.5);
    burden.carried=false;burden.flying=false;burden.hanging=false;burden.enemyCarrier=null;
    burden.plinthAttached=false;burden.plinthAnchor=null;burden.plinthSurfaceId='';
    refreshMeshBounds(burden);
    prompt();
    if(wasPlayer&&burden.payloadId)window.PersistentBurdens?.captureCarryChange?.(burden);
    return true;
  }
  // Is this scene group a burden in someone's arms or on their back (any carrier)?
  const isCarriedGroup=group=>!!records.get(group?.userData?.shattercaskMap)?.vases.get(group.userData.shattercaskId)?.carried;
  const isPlayerCarried=burden=>!!burden&&(burden===held||burden===backCarried);
  function refreshBurdenBounds(burden) { refreshMeshBounds(burden); } // For systems that move a burden each frame (a swinging rope).
  // Only the two personal slots count; a wagon's cargo is not a carried load.
  function tradeCargoSpeedMultiplier() {
    return (held?.kind === 'tradeBarrel' && !held.exploded ? 0.5 : 1)
      * (backCarried?.kind === 'tradeBarrel' && !backCarried.exploded ? 0.5 : 1);
  }
  function heldBurdenInfo() {
    return held && !held.exploded ? { id:held.id, kind:held.kind, displayName:held.displayName, payloadId:held.payloadId } : null;
  }
  function placeHeldBurdenOnSurface(anchor, surfaceId, persistent = false) {
    if (!held || held.exploded || held.flying || !anchor || typeof anchor.add !== 'function' || held.mapId !== area()) return null;
    if (persistent && !canPersistWagonBurden(held)) return null;
    const burden = held;
    cancelShatterAim(); setHeldRearXray(null);
    anchor.add(burden.group); // Reparent the real physical Burden; do not create an inventory copy or sprite proxy.
    burden.group.position.set(0, .015, 0);
    burden.group.quaternion?.identity?.();
    burden.group.scale?.setScalar?.(1);
    burden.group.updateWorldMatrix?.(true, true);
    const surfaceOrigin = anchor.getWorldPosition(new THREE.Vector3());
    const payloadBounds = new THREE.Box3().setFromObject(burden.group);
    const attachmentScale = anchor.getWorldScale(new THREE.Vector3());
    const localSeatOffset = (surfaceOrigin.y + .015 - payloadBounds.min.y) / Math.max(.001, Math.abs(attachmentScale.y));
    burden.group.position.y = Math.max(.015, .015 + localSeatOffset); // Convert the world-space bounds correction back through the scaled attachment surface for both base- and center-origin Burdens.
    burden.carried = false;
    burden.flying = false;
    burden.plinthAttached = true;
    burden.plinthAnchor = anchor;
    burden.plinthSurfaceId = String(surfaceId || anchor.userData?.payloadAttachmentSurfaceId || '');
    burden.group.updateWorldMatrix?.(true, true);
    const world = burden.group.getWorldPosition(carriedWorldPosition);
    burden.col = Math.floor(world.x); burden.row = Math.floor(world.z);
    held = null;
    if(backCarried)setHeldRearXray(backCarried);
    prompt();
    deps()?.refreshActionBar?.();
    lastEvent = 'placed ' + burden.id + ' on burden plinth ' + burden.plinthSurfaceId;
    window.__farmLog?.('[burden] ' + lastEvent, 'world');
    return burden;
  }
  function retrievePlacedBurden(burden, anchor, beforeRetrieve = null) {
    if (!burden || burden.exploded || !burden.plinthAttached || burden.group?.parent !== anchor || held || burden.mapId !== area()) return false;
    if (burden.kind === 'keyStatue' && burden.plinthSurfaceId !== 'wagon-bed') return false; // Seated for good.
    if (beforeRetrieve && !beforeRetrieve()) return false;
    stowEquipmentForCarry();
    held = burden;
    burden.carried = true;
    burden.plinthAttached = false;
    burden.plinthAnchor = null;
    burden.plinthSurfaceId = '';
    alignHeldVase(burden);
    setHeldRearXray(burden);
    Object.assign(lastEquipment, switchEquipment());
    lastEvent = 'retrieved ' + burden.id + ' from burden plinth';
    if(burden.payloadId)window.PersistentBurdens?.captureCarryChange?.(burden);
    prompt();
    deps()?.refreshActionBar?.();
    deps()?.showToast?.('Carrying ' + burden.displayName + ' — Action 1: hold and release to throw; Action 2: drop.', false);
    window.__farmLog?.('[burden] ' + lastEvent, 'world');
    return true;
  }
  // A wagon being sent home sets its cargo down where it stood.
  function unloadPlacedBurden(burden, anchor, x, z) {
    if (!burden || burden.exploded || burden.group?.parent !== anchor) return false;
    const origin = nearestOpen(grid(), Math.floor(x), Math.floor(z), 2);
    if (origin) { burden.col = origin.col; burden.row = origin.row; }
    records.get(burden.mapId)?.scene.add(burden.group);
    burden.group.quaternion?.identity?.();
    burden.group.scale?.setScalar?.(1);
    burden.group.position.set(burden.col + .5, baseHeight(burden.col, burden.row), burden.row + .5);
    refreshMeshBounds(burden);
    burden.plinthAttached = false; burden.plinthAnchor = null; burden.plinthSurfaceId = '';
    return true;
  }
  function drop() {
    if(!held)return false;
    if (window.WagonPrototype?.loadBurden?.()) return true; // Beside or aboard a wagon with room, it goes in the bed.
    if (held.kind === 'soursap') return startFruitFall(held, 'drop'); // Fruit bursts when physically dropped; chopping its tree is the safe release.
    cancelShatterAim();setHeldRearXray(null);
    const cask=held,p=playerPosition(),g=grid();
    const origin=p?nearestOpen(g,Math.round(p.x-.5),Math.round(p.z-.5),2):null;
    if(origin){cask.col=origin.col;cask.row=origin.row;}
    records.get(cask.mapId)?.scene.add(cask.group);
    cask.group.quaternion?.identity?.();
    cask.group.scale?.setScalar?.(1);
    cask.group.position.set(cask.col+.5,baseHeight(cask.col,cask.row),cask.row+.5);
    refreshMeshBounds(cask);
    cask.carried=false;held=null;
    if(backCarried)setHeldRearXray(backCarried);
    try{cask.onDrop?.(cask);}catch(error){console.warn('[burden] drop callback failed',error);}
    prompt(); // Immediately restore nearby normal world interactions.
    deps()?.refreshActionBar?.();
    lastEvent='dropped '+cask.id;
    if(cask.payloadId)window.PersistentBurdens?.captureCarryChange?.(cask);
    return true;
  }
  function nearInteraction() {
    const p=playerPosition(),rec=records.get(area());
    if(!p)return null; // Interactive crate piles need not have any Shattercask spawns in this area.
    let choice=null,smallest=1.65;
    for(const vase of rec?.vases.values()||[]) {
      if(vase.exploded||vase.carried||vase.flying||vase.hanging||vase.plinthAttached)continue;
      const d=distance(p,{x:vase.col+.5,z:vase.row+.5});
      if(d<smallest){smallest=d;choice={type:'vase',obj:vase};}
    }
    const crates=window.CratePiles?.nearestInteractable?.(area(),p.x,p.z);
    if(crates){const pos=crates.group.getWorldPosition(new THREE.Vector3());const d=distance(p,{x:pos.x,z:pos.z});
      if(d<smallest){smallest=d;choice={type:'cratePile',obj:crates};}}
    for(const pile of rec?.piles.values()||[]) {
      const d=distance(p,{x:pile.x??pile.col+.5,z:pile.z??pile.row+.5});
      if(d<smallest){smallest=d;choice={type:'pile',obj:pile};}
    }
    return choice;
  }
  // Shares AlchemyFlasks' camera-ground projection, maximum throw radius,
  // ballistic duration, and sinusoidal height. This is the *physical* furniture.
  function thrownGround(x,z){
    const d=deps(),t=tileSize();
    return Number(d?.getGroundYAtWorld?.(x,z)??d?.getGroundY?.(x*t,z*t)
      ??d?.worldSurfaceY?.(x*t,z*t))||0;
  }
  // Camera-aligned ground heading, in the same X/Z frame as AlchemyFlasks
  // and RangedCameraRayAuthority. Screen drag must never be assumed to be
  // fixed world +X/-Z: the camera rotates around the player.
  function throwHeading(){
    const p=playerPosition(),d=deps();
    const ray=d?.getPlayerInteractionRay?.()||carryDeps()?.getPlayerInteractionRay?.()
      ||window.__hitboxDebug?.interactionRay;
    const dx=Number(ray?.direction?.x),dz=Number(ray?.direction?.z);
    const len=Math.hypot(dx,dz);
    if(Number.isFinite(len)&&len>1e-5)return {x:dx/len,z:dz/len,source:'camera-ray'};
    const angle=Number(d?.getAimAngle?.()??p?.angle??0);
    return {x:Math.cos(angle),z:Math.sin(angle),source:'player-aim'};
  }
  // Where a committed burden throw leaves the hands: the carry position held
  // at aim start, faced along the throw. The windup swings the drawn burden
  // far to the side, so launching from the mesh made the flight depend on the
  // release frame (a held throw could clip cover and drop at the feet).
  function throwOrigin(){
    const local=aimingThrow?.vase===held?aimingThrow?.carryLocal:null,body=carryDeps()?.playerMesh;
    if(!local||!body?.getWorldPosition)return null;
    const p=body.getWorldPosition(new THREE.Vector3()),h=throwHeading();
    return new THREE.Vector3(p.x+h.x*local.z+h.z*local.x,p.y+local.y,p.z+h.z*local.z-h.x*local.x);
  }
  function throwSurfaceProfile(burden,fromY){
    const bombs=window.HronalWitchBombs; // All three traditions use the same physical sphere landing profile.
    if(!bombs?.isWitchBombKind?.(burden?.kind)||!burden.fallGroundY)return null;
    const centerHeight=bombs.LANDING_CENTER_HEIGHT; // Ground preview and trajectory endpoint intentionally differ by this amount.
    const landingAt=(x,z)=>{
      const y=burden.fallGroundY({x,y:fromY,z,mapId:burden.mapId,cause:'player-throw'});
      return Number.isFinite(y)?y:thrownGround(x,z)+centerHeight;
    };
    return {landingAt,groundAt:(x,z)=>landingAt(x,z)-centerHeight,centerHeight,radius:Number(burden.impactRadius)||.22};
  }
  function burdenThrowRadius(profile){return profile?.radius??.18;}
  // Launch for a requested aim point, shared by the preview and the release.
  function burdenThrow(requested,surfaceHit,hand,profile){
    const groundAt=profile?.groundAt||thrownGround,ground=groundAt(requested.x,requested.z);
    const radius=burdenThrowRadius(profile);
    // A ground aim is raised to where the swept Burden actually touches down.
    const y=surfaceHit&&requested.y-ground>radius+.1?requested.y:ground+radius+.08;
    const ray=deps()?.getPlayerInteractionRay?.()||carryDeps()?.getPlayerInteractionRay?.()||null;
    const direction=window.RangedWeapons?.thrownAimDirection?.(hand,{x:requested.x,y,z:requested.z},surfaceHit?ray:null);
    return direction&&{origin:hand,direction,owner:deps()?.player,team:'player',areaId:held?.mapId,radius,ignoreObject:held?.group};
  }
  // Where a throw would strike now; a live fuse bomb's ground contact keeps its authored center height.
  function burdenContact(launch,profile,actors){
    const hit=launch&&window.RangedWeapons?.predictThrownFlight?.(launch,{actors});
    if(!hit)return null;
    const point={...hit.point};
    if(profile&&(hit.kind==='ground'||hit.kind==='floor'))point.y=profile.landingAt(point.x,point.z);
    return {...point,kind:hit.kind};
  }
  function previewThrow(requested,surfaceHit=false,origin=null,profile=null){
    if(!requested)return null;
    const p=playerPosition();
    const hand=origin||held?.group?.getWorldPosition?.(new THREE.Vector3())
      ||(p?{x:p.x,y:thrownGround(p.x,p.z)+1.05,z:p.z}:null);
    profile=profile||throwSurfaceProfile(held,hand?.y);
    const hit=burdenContact(burdenThrow(requested,surfaceHit,hand,profile),profile,true);
    if(aimingThrow){aimingThrow.coverBlocked=!!hit&&hit.kind!=='ground';aimingThrow.coverKind=hit?.kind||null;}
    const fallback={x:requested.x,y:requested.y,z:requested.z};
    return {...(hit?{x:hit.x,y:hit.y,z:hit.z}:fallback),surfaceHit,requested:fallback};
  }
  function throwTarget(exact=false){
    const p=playerPosition(),d=deps();
    if(!p)return null;
    const hand=throwOrigin()||held?.group?.getWorldPosition?.(new THREE.Vector3())||{x:p.x,y:thrownGround(p.x,p.z)+1.05,z:p.z}; // One origin sample per aim update.
    const profile=throwSurfaceProfile(held,hand.y);
    const groundAt=profile?.groundAt||thrownGround;
    const heading=throwHeading();
    let x=p.x+heading.x*3,z=p.z+heading.z*3;
    const ray=d?.getPlayerInteractionRay?.()||carryDeps()?.getPlayerInteractionRay?.()
      ||window.__hitboxDebug?.interactionRay;
    const hit=window.ThrowCoverTrajectory?.surfaceTarget?.(ray,hand,MAX_THROW_RADIUS,exact)||null;
    if(hit)return previewThrow(hit,true,hand,profile);
    if(aimingThrow?.manualTarget)return previewThrow(aimingThrow.manualTarget,false,hand,profile);
    if(ray?.origin&&ray?.direction){
      let prev=null,found=false;
      for(let t=0;t<=36;t+=.22){
        const px=ray.origin.x+ray.direction.x*t,pz=ray.origin.z+ray.direction.z*t;
        const gap=ray.origin.y+ray.direction.y*t-groundAt(px,pz);
        if(gap<=.035&&prev?.gap>.035){
          const ratio=prev.gap/(prev.gap-gap||1);
          x=prev.x+(px-prev.x)*ratio;z=prev.z+(pz-prev.z)*ratio;
          found=true;break;
        }
        prev={x:px,z:pz,gap};
      }
      if(!found){ // No surface under the ray (level or above the horizon): lob along it.
        const h=Math.hypot(ray.direction.x,ray.direction.z)||1,reach=Math.min(36,MAX_THROW_RADIUS/h);
        const aim={x:ray.origin.x+ray.direction.x*reach,y:ray.origin.y+ray.direction.y*reach,z:ray.origin.z+ray.direction.z*reach};
        if((aim.x-p.x)*heading.x+(aim.z-p.z)*heading.z>=.5)return previewThrow(aim,true,hand,profile);
      }
    }
    let dx=x-p.x,dz=z-p.z,len=Math.hypot(dx,dz);
    // At a steep camera pitch the ray can hit terrain BETWEEN the camera and
    // player, i.e. BEHIND the hand. Reject that surface rather than launching
    // backward toward the camera (the old low-crosshair failure).
    if(dx*heading.x+dz*heading.z<.5){
      x=p.x+heading.x*3;z=p.z+heading.z*3;
      dx=x-p.x;dz=z-p.z;len=Math.hypot(dx,dz);
    }
    if(len>MAX_THROW_RADIUS){x=p.x+dx*MAX_THROW_RADIUS/len;z=p.z+dz*MAX_THROW_RADIUS/len;}
    return previewThrow({x,y:groundAt(x,z),z},false,hand,profile);
  }
  function showThrowRing(target){
    if(!target||!THREE.MeshBasicMaterial)return;
    if(!throwRing)throwRing=window.ThrowCoverTrajectory?.makeSpherePreview?.(THREE,0xffb45e);
    if(!throwRing){
      // Match the flask's filled, radially subdivided ground preview so the
      // entire blast footprint follows terrain rather than cutting into it.
      throwRing=new THREE.Mesh(new THREE.RingGeometry(0,1,48,6),
        new THREE.MeshBasicMaterial({color:0xffb45e,side:THREE.DoubleSide,transparent:true,
          opacity:.24,depthWrite:false}));
      window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(throwRing);
      throwRing.rotation.x=-Math.PI/2;
      throwRing.renderOrder=40;
      throwRing.name='shattercask_ground_projected_throw_reticle';
      window.ThrowCoverTrajectory?.attachOutline?.(throwRing,THREE); // Same black splash boundary as alchemy flasks.
    }
    const active=scene();if(!active)return;
    if(throwRing.parent!==active)active.add(throwRing);
    const isFuseBomb=window.HronalWitchBombs?.isWitchBombKind?.(held?.kind)&&held?.fallGroundY;
    const previewRadius=isFuseBomb?window.HronalWitchBombs.BLAST_RADIUS:held?.kind==='soursap'?FRUIT_RADIUS:held?.kind==='looseCrate'?1:RADIUS;
    if(throwRing.name==='throw_reticle_spherical_preview'){
      const factor=held?.kind==='shattercask'||held?.kind==='flameShattercask'?playerBlastBonus().radius:1;
      throwRing.position.set(target.x,target.y,target.z);throwRing.scale.setScalar(previewRadius*factor);throwRing.userData.radius=previewRadius*factor;throwRing.visible=true;return;
    }
    const profile=throwSurfaceProfile(held,held?.group?.getWorldPosition?.(new THREE.Vector3())?.y); // Legacy isolated preview fallback only.
    const groundAt=profile?.groundAt||thrownGround;
    const groundY=profile?target.y-profile.centerHeight:groundAt(target.x,target.z);
    const changed=throwRing.userData.targetX!==target.x||throwRing.userData.targetZ!==target.z
      ||throwRing.userData.groundY!==groundY
      ||throwRing.userData.radius!==previewRadius; // Resample only when the target or its terrain height changes.
    throwRing.position.set(target.x,groundY+.035,target.z);
    throwRing.scale.setScalar(previewRadius);
    if(changed){
      const positions=throwRing.geometry.attributes?.position; // Local Z becomes height after the ground-plane rotation.
      if(positions){
        for(let index=0;index<positions.count;index++){
          positions.setZ(index,(groundAt(target.x+positions.getX(index)*previewRadius,
            target.z-positions.getY(index)*previewRadius)-groundY)/previewRadius);
        }
        positions.needsUpdate=true;
        throwRing.geometry.computeBoundingSphere?.();
      }
      window.ThrowCoverTrajectory?.projectOutline?.(throwRing,previewRadius,groundY,groundAt); // Both rings drape over elevated terrain.
      Object.assign(throwRing.userData,{targetX:target.x,targetZ:target.z,groundY,radius:previewRadius});
    }
    throwRing.visible=true;
  }
  function cancelShatterAim(){
    if(aimingThrow?.phase==='aim'&&aimingThrow.sharedPose)cancelSharedThrowVisual();
    aimingThrow=null;
    if(throwRing)throwRing.visible=false;
  }
  function pointThrowFromDrag(dx,dy){
    if(aimingThrow?.phase!=='aim')return;
    const p=playerPosition(),mag=Math.hypot(dx,dy);
    if(!p||mag<7)return;
    const range=Math.min(MAX_THROW_RADIUS,mag/240*MAX_THROW_RADIUS);
    const forward=throwHeading(),right={x:-forward.z,z:forward.x};
    const vx=right.x*dx-forward.x*dy,vz=right.z*dx-forward.z*dy;
    const length=Math.hypot(vx,vz)||1;
    const x=p.x+vx/length*range,z=p.z+vz/length*range;
    aimingThrow.manualTarget={x,y:thrownGround(x,z),z}; // Store raw drag aim; cover can change before release.
    if (!aimingThrow.target?.surfaceHit) {
      aimingThrow.target=previewThrow(aimingThrow.manualTarget);
      showThrowRing(aimingThrow.target);
    } // Manual drag is only the no-surface fallback.
  }
  function startShatterAim(){
    if(!held||aimingThrow)return false;
    const carryLocal=held.group.parent&&held.group.parent===carryDeps()?.playerMesh?held.group.position.clone?.():null; // Read before the swing moves it.
    let sharedPose=beginSharedThrowVisual(); // Seats the socket at authored neutral first.
    const socketBase=sharedPose?currentThrowSocketPose():null; // Capture that neutral socket; the burden follows its delta.
    const socketMissing=sharedPose&&!socketBase;
    if(socketMissing){
      // The pose started but its socket is unreachable (holder not under the
      // player body), so the burden could never follow it. Cancel the visual
      // and report honestly: release uses fallback timing from the carry pose.
      cancelSharedThrowVisual();sharedPose=false;
      lastEvent='throw socket missing for '+held.id+'; shared pose cancelled, fallback timing';
    }
    aimingThrow={vase:held,phase:'aim',elapsed:0,target:throwTarget(),rayElapsed:0,sharedPose,socketMissing,
      socketBase:sharedPose?socketBase:null,carryLocal};
    aimingThrow.target=throwTarget()||aimingThrow.target; // Re-aim from the stable origin.
    showThrowRing(aimingThrow.target);
    if(!socketMissing)lastEvent='started ' + held.displayName + ' throw aim';
    return true;
  }
  function releaseShatterAim(){
    if(!held||aimingThrow?.phase!=='aim')return false;
    aimingThrow.target=throwTarget(true)||aimingThrow.target;
    showThrowRing(aimingThrow.target); // Release can land between the 75ms aim samples.
    if(aimingThrow.sharedPose)releaseSharedThrowVisual();
    aimingThrow.phase='releasing';aimingThrow.elapsed=0;
    return true;
  }
  function launchShattercask(){
    if(!held||!aimingThrow?.target)return false;
    const c=held;
    let target=aimingThrow.target;
    c.group.updateWorldMatrix?.(true,true);
    const origin=throwOrigin()||c.group.getWorldPosition?.(new THREE.Vector3())||c.group.position.clone();
    const quat=c.group.getWorldQuaternion?.(new THREE.Quaternion())||c.group.quaternion.clone();
    const scale=c.group.getWorldScale?.(new THREE.Vector3())||c.group.scale.clone();
    // The held mesh starts a little IN FRONT of the player's posterior. A
    // target just beyond the player's feet can thus be behind its actual
    // release point even if it was ahead of the player. Guarantee forward
    // travel from the physical release position, not only from player center.
    const heading=throwHeading();
    let requested=target.requested||target;
    const deltaX=requested.x-origin.x,deltaZ=requested.z-origin.z;
    if(!target.surfaceHit&&deltaX*heading.x+deltaZ*heading.z<.4){
      const distance=Math.min(MAX_THROW_RADIUS,Math.max(3,Math.hypot(deltaX,deltaZ)));
      requested={x:origin.x+heading.x*distance,z:origin.z+heading.z*distance};
      requested.y=thrownGround(requested.x,requested.z);
    }
    const profile=throwSurfaceProfile(c,origin.y); // Freeze the story reference at release.
    const launch=burdenThrow(requested,!!target.surfaceHit,origin,profile);
    const state=launch&&window.RangedWeapons?.createThrownFlight?.(launch);
    if(!state)return false;
    const landing=burdenContact(launch,profile,false);
    target={x:landing?.x??requested.x,y:landing?.y??requested.y,z:landing?.z??requested.z};
    const active=records.get(c.mapId)?.scene||scene();
    if(!active)return false;
    if(c.kind==='shattercask'||c.kind==='flameShattercask') c._flaskmasterSource = {...playerBlastBonus(),rootId:c.id,origin:'player-throw',responsibleActor:deps()?.player}; // Capture launch-time bonus before the equipment can change in flight.
    setHeldRearXray(null);
    active.add(c.group);c.group.position.copy(origin);
    c.group.quaternion.copy(quat);c.group.scale.copy(scale);
    c.carried=false;c.flying=true;held=null;cancelShatterAim();
    if(backCarried)setHeldRearXray(backCarried);
    prompt();deps()?.refreshActionBar?.(); // Return the ordinary actions when the thrown cask leaves the hand.
    flight={vase:c,origin,target,profile,state,t:0};
    try{c.onThrow?.(c,active);}catch(error){console.warn('[burden] throw callback failed',error);}
    lastEvent='launched ' + c.displayName + ' ' + c.id;
    if(c.payloadId)window.PersistentBurdens?.captureCarryChange?.(c);
    return true;
  }
  function updateShatterThrow(dt){
    dt=Math.min(.1,Math.max(0,Number(dt)||0));
    if(aimingThrow){
      aimingThrow.elapsed+=dt;
      if(aimingThrow.phase==='aim'){
        aimingThrow.rayElapsed+=dt;
        if(aimingThrow.rayElapsed>.075){
          aimingThrow.rayElapsed=0;aimingThrow.target=throwTarget()||aimingThrow.target;
          showThrowRing(aimingThrow.target);
        }
      }else if(aimingThrow.elapsed>=(aimingThrow.sharedPose?authoredReleaseDelay():SHATTER_RELEASE_FALLBACK))launchShattercask();
    }
    if(flight){
      const f=flight,c=f.vase;
      f.t+=dt;
      const contact=window.RangedWeapons.stepThrownFlight(f.state,dt); // Same swept collision as the preview, even after a long frame.
      c.group.position.set(f.state.x,f.state.y,f.state.z);
      c.group.rotation.set(f.t*8,0,f.t*5);
      // There is no heldHandTarget after launch: hands stay on the player.
      if(contact){flight=null;resolveThrowContact(f,contact);}
    }
  }
  // Breakables burst on whatever they strike. Everything else lands intact: struck
  // anything but the ground, it falls from the contact point and lands once.
  function resolveThrowContact(f,contact){
    const c=f.vase,point=contact.point,grounded=contact.kind==='ground'||(contact.kind==='floor'&&f.state.vy<0);
    const breakable=c.kind==='shattercask'||c.kind==='flameShattercask'||c.kind==='soursap'||c.kind==='looseCrate';
    const settle=()=>{c.col=Math.floor(c.group.position.x);c.row=Math.floor(c.group.position.z);refreshMeshBounds(c);};
    c.group.position.set(point.x,point.y,point.z);
    if(!grounded&&(f.profile||!breakable)){
      const dx=point.x-f.origin.x,dz=point.z-f.origin.z,distance=Math.hypot(dx,dz);
      const backoff=distance>1e-6?Math.min(1,(f.state.radius+.04)/distance):0;
      c.group.position.set(point.x-dx*backoff,point.y,point.z-dz*backoff);
      c.flying=false;
      if(!releaseBurdenDownward(c,'throw-cover'))resolveDownwardImpact(c,'throw-cover-impact',c.group.position.y);
      return;
    }
    if(f.profile){ // Intact fuse bombs use their normal landing sound and hazard checks.
      resolveDownwardImpact(c,'throw-ground-impact',f.profile.landingAt(point.x,point.z));
      return;
    }
    detonate(c,contact.kind==='ground'?'throw-impact':'throw-cover-impact');
    if(!c.exploded){c.flying=false;settle();}
  }
  // Existing tool/item Action 1 and 2 slots are the only carried controls.
  // The native action-bar renderer positions them, avoiding extra mobile buttons.
  const CARRIED_ACTION_BUTTONS=Object.freeze([
    Object.freeze({icon:'↗',label:'Throw Shattercask',action:'shattercask_throw',inputAction:'action1',style:'primary',allowed:true}),
    Object.freeze({icon:'⬇',label:'Drop Shattercask',action:'shattercask_drop',inputAction:'action2',style:'secondary',allowed:true}),
  ]); // Shared by computeActionButtonsImpl while carrying; no per-frame allocations.
  const CARRIED_CRATE_ACTION_BUTTONS=Object.freeze([
    Object.freeze({...CARRIED_ACTION_BUTTONS[0],label:'Throw Wooden Crate'}),
    Object.freeze({...CARRIED_ACTION_BUTTONS[1],label:'Drop Wooden Crate'}),
  ]);
  const CARRIED_FRUIT_ACTION_BUTTONS=Object.freeze([
    Object.freeze({icon:'↗',label:'Throw Soursap Fruit',action:'shattercask_throw',inputAction:'action1',style:'primary',allowed:true}),
    Object.freeze({icon:'⬇',label:'Drop Soursap Fruit',action:'shattercask_drop',inputAction:'action2',style:'secondary',allowed:true}),
  ]); // Shares action IDs; only burden-specific labels and impact payload change.
  const CARRIED_BABY_ACTION_BUTTONS=Object.freeze([
    Object.freeze({icon:'↗',label:'Throw Baby',action:'shattercask_throw',inputAction:'action1',style:'primary',allowed:true}),
    Object.freeze({icon:'⬇',label:'Put Baby Down',action:'shattercask_drop',inputAction:'action2',style:'secondary',allowed:true}),
  ]); // Baby-specific labels; the same burden input IDs and motions do all the work.
  const HANG_ACTION_BUTTON=Object.freeze({icon:'↟',label:'Hang on Rope',action:'shattercask_drop',inputAction:'action2',style:'secondary',allowed:true});
  const CARRIED_HANG_ACTION_BUTTONS=Object.freeze([CARRIED_ACTION_BUTTONS[0],HANG_ACTION_BUTTON]);
  const CARRIED_FRUIT_HANG_ACTION_BUTTONS=Object.freeze([CARRIED_FRUIT_ACTION_BUTTONS[0],HANG_ACTION_BUTTON]);
  const CARRIED_CRATE_HANG_ACTION_BUTTONS=Object.freeze([CARRIED_CRATE_ACTION_BUTTONS[0],HANG_ACTION_BUTTON]);
  // Every other kind says its own name. Cached on the burden: this runs every frame.
  function namedActionButtons(burden,canHang){
    const key=burden.displayName+(canHang?':hang':'');
    if(burden.actionButtonsKey!==key){
      burden.actionButtonsKey=key;
      burden.actionButtons=Object.freeze([Object.freeze({...CARRIED_ACTION_BUTTONS[0],label:'Throw '+burden.displayName}),
        canHang?HANG_ACTION_BUTTON:Object.freeze({...CARRIED_ACTION_BUTTONS[1],label:'Drop '+burden.displayName})]);
    }
    return burden.actionButtons;
  }
  function actionButtons(){
    if(!held)return null;
    const canHang=!held.noHang&&window.HangingRopes?.findHook?.(held); // Living burdens never become hanging puzzle payloads.
    if(held.kind==='familyBaby')return CARRIED_BABY_ACTION_BUTTONS;
    if(held.kind==='soursap')return canHang?CARRIED_FRUIT_HANG_ACTION_BUTTONS:CARRIED_FRUIT_ACTION_BUTTONS;
    if(held.kind==='looseCrate')return canHang?CARRIED_CRATE_HANG_ACTION_BUTTONS:CARRIED_CRATE_ACTION_BUTTONS;
    if(held.kind!=='shattercask'&&held.kind!=='flameShattercask')return namedActionButtons(held,canHang);
    return canHang?CARRIED_HANG_ACTION_BUTTONS:CARRIED_ACTION_BUTTONS;
  }
  function grantLoot(items) {
    if(typeof audioDeps?.grantLoot==='function')return audioDeps.grantLoot(items);
    const inv=gameDeps?.inventory||deps()?.inventory;
    if(!inv)return [];
    const gained=[];
    for(const [item,count] of Object.entries(items)) {
      if(!(count>0))continue;
      inv[item]=(Number(inv[item])||0)+count;
      gained.push(item+' x'+count);
    }
    return gained;
  }
  function rollRange([min,max]) { return min+Math.floor(Math.random()*(max-min+1)); }
  function rubbleLoot(pile) {
    if(pile.kind==='fruit')return {soursapFruitFlesh:1};
    if(pile.kind==='tree')return {[pile.woodKey||'pineLog']:rollRange(RUBBLE_YIELD.treeLogs),mulch:RUBBLE_YIELD.mulch};
    const items={stone:rollRange(RUBBLE_YIELD.rockStone),pebble:RUBBLE_YIELD.pebble};
    const oreItemKey=pile.oreKey?gameDeps?.oreItemKey?.(pile.oreKey):null;
    if(oreItemKey){
      const ore=Number(window.TownMine?.rollOreYield?.(Math.random,0))||1;
      items[oreItemKey]=ore*RUBBLE_YIELD.oreMultiplier;
      window.TownMine?.recordHeldOres?.([pile.oreKey]);
    }
    return items;
  }
  function collectPile(pile) {
    if(!pile||!records.get(pile.mapId)?.piles.has(pile.id))return false;
    const started=window.performance?.now?.() ?? Date.now(); // Used for the in-game pickup-duration diagnostic.
    const items=rubbleLoot(pile); // Canonical inventory keys, not descriptive stick/wood pseudo-items.
    grantLoot(items);
    records.get(pile.mapId).piles.delete(pile.id);
    pileHistory.get(pile.mapId)?.delete(pile.id);
    if(offeredPileId===pile.id)offeredPileId=null;
    queuePileSave(); // The items are already awarded; storage waits for browser idle.
    removePileVisual(records.get(pile.mapId),pile); // Touch four instance slots instead of the entire batch.
    lastEvent='looted '+pile.id;
    // Each blasted mine rock becomes exactly one rock pile, so collecting it
    // stands in for breaking that rock: it counts down the floor's remaining
    // rocks and rolls the (much higher) rubble descent chance.
    const revealed=pile.kind==='rock'&&!!gameDeps?.tryRevealMineDescent?.(pile.mapId,pile.col,pile.row,'rubble');
    const summary=Object.entries(items).map(([item,count])=>count+' '+(gameDeps?.itemLabel?.(item)||item)).join(', ');
    deps()?.showToast?.('Collected '+summary+'.'+(revealed?' A hole leading deeper has been revealed!':''),true);
    deps()?.refreshActionBar?.();
    lastPilePickupMs=Math.round((window.performance?.now?.() ?? Date.now())-started);
    return true;
  }
  // Aimed rubble is an ordinary action-arch context button (touch arch,
  // desktop Interact, controller Interact and the floating prompt all read
  // computeActionButtons), like an aimed corpse. Intact casks are not: an
  // arch button would replace the weapon slot that melee-detonates them, so
  // they keep Tool Select pickup plus the Interact claim in prompt().
  function aimedPile(reticle) {
    if(held||!reticle)return null;
    const p=playerPosition(),rec=records.get(area());
    if(!p||!rec?.piles.size)return null;
    let sticky=null;
    for(const pile of rec.piles.values()){
      if(distance(p,{x:pile.col+.5,z:pile.row+.5})>=PILE_REACH)continue;
      if(pile.col===reticle.col&&pile.row===reticle.row)return pile;
      if(pile.id===offeredPileId)sticky=pile;
    }
    return sticky;
  }
  function contextButtons(reticle) {
    const pile=aimedPile(reticle);
    offeredPileId=pile?.id||null;
    if(!pile)return primaryButtons();
    if(!pile.contextButtons){
      const anchor=pile.promptAnchor||(pile.promptAnchor=new THREE.Object3D());
      anchor.position.set(pile.x??pile.col+.5,pile.y+.25,pile.z??pile.row+.5);
      if(!anchor.parent)records.get(pile.mapId)?.scene.add(anchor);
      pile.contextButtons=Object.freeze([Object.freeze({
        icon:pile.kind==='fruit'?'🍈':pile.kind==='tree'?'🪵':'🪨',
        label:pile.kind==='fruit'?'Collect Soursap Fruit Flesh':pile.kind==='tree'?'Collect Sticks':'Collect Rubble',
        action:'shattercask_collect',style:'primary',allowed:true,worldInteraction:true,
        inputAction:'interact',promptRoot:anchor,
      })]); // Cached per pile: computeActionButtons runs every frame.
    }
    return pile.contextButtons;
  }
  // A burden with something better to do than being lifted also offers it on the action arch, for touch.
  function primaryButtons() {
    const burden=held?null:facedShattercask();
    if(!burden?.primaryInteraction)return null;
    return burden.primaryButtons||=Object.freeze([Object.freeze({icon:burden.primaryInteraction.icon,label:burden.primaryInteraction.label,
      action:'shattercask_collect',style:'primary',allowed:true,worldInteraction:true,inputAction:'interact',promptRoot:burden.group})]);
  }
  function collectAimedPile(reticle) {
    const pile=aimedPile(reticle);
    if(pile)return collectPile(pile);
    const burden=held?null:facedShattercask();
    return burden?.primaryInteraction?burden.primaryInteraction.run(burden)!==false:false;
  }
  function interact() {
    if(held)return (!held.noHang&&window.HangingRopes?.tryHang?.(held)===true)||drop(); // Near a rope with a free hook, the carry-release action hangs the burden on it.
    const target=nearInteraction();
    if(target?.type==='vase')return target.obj.primaryInteraction?target.obj.primaryInteraction.run(target.obj)!==false:pickUp(target.obj);
    if(target?.type==='cratePile')return !!window.CratePiles?.takeCrate?.(target.obj);
    if(target?.type==='pile')return collectPile(target.obj);
    return false;
  }
  // Choose a live physical Shattercask in the look cone; closer rubble
  // must not steal the context action from the object under the reticle.
  function facedShattercask() {
    const p=playerPosition(),rec=records.get(area());
    if(!p||!rec)return null;
    const ray=deps()?.getPlayerInteractionRay?.()||carryDeps()?.getPlayerInteractionRay?.();
    const forward=ray?.direction
      ?{x:Number(ray.direction.x)||0,z:Number(ray.direction.z)||0}
      :{x:Math.cos(p.angle),z:Math.sin(p.angle)};
    const origin=ray?.origin||{x:p.x,z:p.z};
    const mag=Math.hypot(forward.x,forward.z)||1;
    let result=null,closest=1.65;
    for(const cask of rec.vases.values()){
      if(cask.exploded||cask.carried||cask.flying||cask.hanging||pickupLocked(cask))continue;
      const dx=cask.col+.5-p.x,dz=cask.row+.5-p.z,d=Math.hypot(dx,dz);
      if(d>=closest)continue;
      const vx=cask.col+.5-origin.x,vz=cask.row+.5-origin.z;
      const toward=Math.hypot(vx,vz)||1;
      const cosine=(forward.x*vx+forward.z*vz)/(mag*toward);
      if(d>.3 && cosine < (ray?.direction?.x != null ? .75 : .25))continue;
      result=cask;closest=d;
    }
    return result;
  }
  // The existing gameplay controller dispatcher recognizes the literal 'pickup' claim.
  // Keep that claim for back-stow too, so pointer, key and pad all use one Tool Select owner.
  function toolArchAction(){return held&&!backCarried?'pickup':!held&&(facedShattercask()||window.WagonPrototype?.cargoInReach?.())?'pickup':null;}
  function toolArchTap(){return toolArchAction()==='pickup'&&(held?stowOnBack():facedShattercask()?pickUp(facedShattercask()):window.WagonPrototype.unloadCargo());}
  let lastToolArchAction=null;
  function syncToolArchPickup() {
    if(typeof document==='undefined')return;
    const btn=document.getElementById?.('toolBtn');
    if(!btn)return;
    const action=toolArchAction();
    const labelAction=action?(held?'stow':'pickup'):null; // Same controller claim, different contextual button label.
    if(labelAction===lastToolArchAction)return;
    lastToolArchAction=labelAction;
    btn.classList?.toggle?.('shattercask-context',!!action);
    if(action){
      btn.dataset.shattercaskIcon=held?'🎒':'✋';
      const label=held?'Store '+held.displayName+' on back':'Pick up '+(facedShattercask()?.displayName||'wagon cargo');
      btn.setAttribute?.('aria-label',label);
      btn.title=label;
    }else{
      btn.removeAttribute?.('data-shattercask-icon');
      btn.setAttribute?.('aria-label','Select tool, or dequip if a tool is already out');
      btn.title='';
    }
  }
  function nearVase() {
    const target=held?null:nearInteraction();
    return target?.type==='vase'?target.obj:null;
  }
  function prompt() {
    // Carried furniture uses normal press/release Action 1 and 2, not
    // Interact or the optional, normally unbound Action 4/5 inputs. A nearby
    // intact cask claims Interact; rubble is an ordinary arch button instead
    // (see contextButtons) so touch players can collect it too.
    // Prompt the same nearest object that interact() will actually operate on.
    const target=held?null:nearInteraction();
    const vase=target?.type==='vase'?target.obj:null;
    const crate=target?.type==='cratePile'?target.obj:null;
    const hang=held&&!held.noHang&&window.HangingRopes?.findHook?.(held); // Do not offer rope hooks for living carryables.
    const claim=held?'carried:'+held.id+(hang?':hang':''):vase?'vase:'+vase.id:crate?'crate:'+crate.id:'';
    if(claim!==promptClaim){
      if(held)window.WorldActionInputClaims?.setClaims?.('shattercask',[
        {actionId:'action1',label:'Throw ' + held.displayName,priority:810,
          onPress:startShatterAim,onRelease:detail=>detail?.canceled?cancelShatterAim():releaseShatterAim()},
        {actionId:'action2',label:hang?'Hang on Rope':'Drop ' + held.displayName,priority:810,onPress:interact},
      ]);
      else if(vase)window.WorldActionInputClaims?.setClaims?.('shattercask',
        [{actionId:'interact',label:vase.primaryInteraction?.label||'Pick up ' + vase.displayName,priority:410,onPress:interact}]);
      else if(crate)window.WorldActionInputClaims?.setClaims?.('shattercask',
        [{actionId:'interact',label:'Take Wooden Crate',priority:410,onPress:interact}]);
      else window.WorldActionInputClaims?.clearClaims?.('shattercask');
      promptClaim=claim;
      if(crate&&!crate.promptButtons)crate.promptButtons=Object.freeze([Object.freeze({
        icon:'📦',label:'Take Wooden Crate',action:'shattercask_pickup_prompt',allowed:true,
        worldInteraction:true,inputAction:'interact',promptRoot:crate.group,
      })]);
      if(vase&&!vase.promptButtons)vase.promptButtons=Object.freeze([Object.freeze({
        icon:vase.primaryInteraction?.icon||'✋',label:vase.primaryInteraction?.label||'Pick up ' + vase.displayName,action:'shattercask_pickup_prompt',allowed:true,
        worldInteraction:true,inputAction:'interact',promptRoot:vase.group,
      })]);
    }
  }
  // Prompt-only rows merged into game.js's single floating-prompt pass. The
  // module used to draw its own WorldPopupText list, which game.js's
  // per-frame sync cleared ~120ms later: the visible prompt flicker.
  function promptButtons() {
    if(held||!promptClaim)return null;
    const device=window.ActionPromptUI?.getLastInputDevice?.()||'desktop'; // The displayed Shattercask pickup binding follows the active keyboard, controller, or touch input.
    const toolSelectPickup=window.ActionPromptUI.requiresInteractFallback(device); // Shared controller Jump and touch input policy.
    if(!toolSelectPickup&&window.WorldActionInputClaims?.claimFor?.('interact')?.ownerId!=='shattercask')return null;
    if(promptClaim.startsWith('crate:')){
      const p=playerPosition(),crate=p&&window.CratePiles?.nearestInteractable?.(area(),p.x,p.z);
      return !toolSelectPickup&&crate?.id===promptClaim.slice(6)?crate.promptButtons||null:null; // Crate piles do not support Tool Select, so never suggest that nonexistent shortcut.
    }
    const vase=promptClaim.startsWith('vase:')?records.get(area())?.vases.get(promptClaim.slice(5)):null;
    if(!vase||vase.exploded||vase.carried)return null;
    if(!toolSelectPickup)return vase.promptButtons||null;
    if(device==='controller'&&!window.ActionPromptUI.controllerActionAvailable('toolSelect',true))return null; // Require real Tool Select dispatch, not just a labeled controller binding.
    if(facedShattercask()!==vase)return null; // The tool selector only picks up the faced target, not any nearby vase.
    if(!vase.toolSelectPromptButtons)vase.toolSelectPromptButtons=Object.freeze([Object.freeze({
      ...vase.promptButtons[0],icon:'✋',label:'Pick up ' + vase.displayName,inputAction:'toolSelect',touchInputLabel:'Tool Select',
    })]); // Cached real pickup hint for touch and for controllers whose Interact is reserved by Jump.
    return vase.toolSelectPromptButtons;
  }
  function baseHeight(col,row) {
    const d=deps(),t=tileSize();
    return Number(d?.worldSurfaceY?.((col+.5)*t,(row+.5)*t)) || 0;
  }
  function takeBurst(kind) {
    const fx=burstPool[kind].pop();
    if(fx)burstPoolHits++;else burstPoolMisses++;
    return fx||null;
  }
  function recycleBurst(fx) {
    fx.group.parent?.remove(fx.group);fx.flash.parent?.remove(fx.flash);
    const pool=burstPool[fx.kind];
    if(pool.length<BURST_POOL_LIMIT){pool.push(fx);return;}
    for(const mesh of fx.shardMeshes)mesh.dispose?.(); // Release retired instance buffers, never the shared source art.
    fx.flash.material.dispose();
  }
  function resetBurstMatrices(fx) {
    // Pool reuse must never display transforms from the previous blast on its first frame.
    for(const part of fx.parts) {
      fx.dummy.position.set(part.x,part.y,part.z);
      fx.dummy.rotation.set(0,0,0);
      fx.dummy.scale.setScalar(1);
      fx.dummy.updateMatrix();
      fx.shardMeshes[part.batch].setMatrixAt(part.index,fx.dummy.matrix);
    }
    for(const mesh of fx.shardMeshes) {
      mesh.instanceMatrix.needsUpdate=true;
      mesh.computeBoundingSphere?.(); // Reused instances may be attached at another world position.
    }
  }
  function shatterVisual(targetScene,x,z,y) {
    // Reuse the cached textures AND the actual GPU instance buffers between pottery explosions.
    const bodyCount=54,neckCount=DEBRIS_COUNT-bodyCount;
    if(!sharedBurstArt) {
      const loader=new THREE.TextureLoader(); // One texture upload per source material per page, never per explosion.
      const bodyTexture=loader.load('assets/textures/boards.png');
      const neckTexture=loader.load('assets/textures/carved_smooth.png');
      textureBatchesCreated++;
      sharedBurstArt={
        geometries:[new THREE.TetrahedronGeometry(.11),new THREE.TetrahedronGeometry(.08)],
        materials:[
          new THREE.MeshBasicMaterial({color:0x7a4924,map:bodyTexture,side:THREE.DoubleSide,transparent:true}),
          new THREE.MeshBasicMaterial({color:0x8a6a3a,map:neckTexture,side:THREE.DoubleSide,transparent:true}),
        ],
        flashGeometry:new THREE.SphereGeometry(1,16,12),
      }; // Shared textures, source geometry and materials are intentionally retained.
    }
    let fx=takeBurst('pottery');
    if(!fx){
      const shardMeshes=[
        new THREE.InstancedMesh(sharedBurstArt.geometries[0],sharedBurstArt.materials[0],bodyCount),
        new THREE.InstancedMesh(sharedBurstArt.geometries[1],sharedBurstArt.materials[1],neckCount),
      ];
      const group=new THREE.Group();
      for(const mesh of shardMeshes){mesh.frustumCulled=false;group.add(mesh);}
      const flash=new THREE.Mesh(sharedBurstArt.flashGeometry,
        new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:.82,depthWrite:false,blending:THREE.AdditiveBlending}));
      const parts=Array.from({length:DEBRIS_COUNT},(_,i)=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,
        batch:i<bodyCount?0:1,index:i<bodyCount?i:i-bodyCount}));
      fx={kind:'pottery',group,shardMeshes,parts,flash,age:0,duration:1.25,dummy:new THREE.Object3D()};
    }
    fx.group.position.set(x,y,z);fx.flash.position.set(x,y,z);
    fx.flash.scale.setScalar(.15);fx.flash.material.opacity=.82;fx.flash.visible=true;
    fx.age=0;
    for(let i=0;i<DEBRIS_COUNT;i++){
      const part=fx.parts[i],angle=i*2.399963,speed=RADIUS*(.45+(i%8)/13);
      part.x=(i%7/6-.5)*.68;part.y=((i%17)/17)*.6;part.z=(Math.floor(i/7)%7/6-.5)*.63;
      part.vx=Math.cos(angle)*speed;part.vz=Math.sin(angle)*speed;part.vy=2+(i%7)*.32;
    }
    resetBurstMatrices(fx); // Initial pose must be valid before the renderer sees a recycled mesh.
    targetScene.add(fx.group);targetScene.add(fx.flash);
    burstEffects.push(fx);
  }
  // Offsets and dimensions of the fragments, laid low around a larger central chunk.
  const ROCK_FRAGMENTS=[
    [0,0,.42,.24,.36],[-.19,-.12,.28,.15,.24],[.16,-.15,.23,.13,.21],[.12,.18,.31,.17,.25],
  ];
  function writePileInstances(mesh,index,pile,transform) {
    const x=pile.x??pile.col+.5,z=pile.z??pile.row+.5; // Preserve actual fruit impact positions.
    const yaw=(pile.col*1.7+pile.row*2.3)%(Math.PI*2); // Vary stone layout by tile through blasts and save restores.
    const cos=Math.cos(yaw),sin=Math.sin(yaw); // Rotate the whole rock pile as well as its individual pieces.
    for(let i=0;i<4;i++){
      if(pile.kind==='rock'){
        const [dx,dz,width,height,depth]=ROCK_FRAGMENTS[i]; // Scaled stone blanks always extend a little into the ground.
        transform.position.set(x+dx*cos-dz*sin,pile.y+height/2-.025,z+dx*sin+dz*cos);
        transform.rotation.set(0,-yaw+i*1.8,0);
        transform.scale.set(width,height,depth);
      }else{
        transform.position.set(x+Math.cos(i*1.8)*.15,pile.y+.09,z+Math.sin(i*1.8)*.15);
        transform.rotation.set(0,0,pile.kind==='tree'?1.2+i*.08:0);
        transform.scale.set(1,1,1);
      }
      transform.updateMatrix();
      mesh.setMatrixAt(index*4+i,transform.matrix);
    }
  }
  function syncPileVisuals(rec) {
    if(!rec)return;
    if(!sharedPileArt?.tree)sharedPileArt={...sharedPileArt,
      tree:{geometry:new THREE.CylinderGeometry(.045,.065,.55,5),
        material:new THREE.MeshLambertMaterial({color:0x7b5936})},
      fruit:{geometry:new THREE.DodecahedronGeometry(.10,0),
        material:new THREE.MeshLambertMaterial({color:0xd98e3b})},
    }; // Shared geometries/materials are never disposed with an individual pile.
    const transform=new THREE.Object3D(); // Reused scratch for the complete rebuild of the per-type instance buffers.
    for(const kind of ['rock','tree','fruit']){
      const piles=[];
      for(const pile of rec.piles.values())if(pile.kind===kind)piles.push(pile);
      const needed=piles.length*4;
      let state=rec.pileVisuals.get(kind);
      if(!state&&needed===0)continue;
      if(!state||needed>state.capacity){
        const capacity=Math.max(16,needed,state?.capacity*2||0); // Doubles only on rare high-count blasts.
        const art=kind==='rock'?window.OreRockTextures.smallStoneArt(THREE):sharedPileArt[kind]; // Use the same textured stone as wilderness cairns.
        const mesh=new THREE.InstancedMesh(art.geometry,art.material,capacity);
        mesh.frustumCulled=false; // Area-wide debris batches have world-space instance offsets; r128 compatibility bounds cover only the source geometry.
        if(kind==='rock')mesh.userData.terrainJigsawIgnore=true; // Keep the rock's own UVs.
        mesh.count=0;
        mesh.name='shattercask_'+kind+'_piles_instanced';
        if(state){
          state.mesh.parent?.remove(state.mesh);
          state.mesh.dispose?.();
        }
        rec.scene.add(mesh);
        state={mesh,capacity}; // One persistent mesh per debris type instead of four meshes per destroyed tile.
        rec.pileVisuals.set(kind,state);
      }
      for(let p=0;p<piles.length;p++)writePileInstances(state.mesh,p,piles[p],transform);
      state.mesh.count=needed;
      state.piles=piles; // Per-type dense visual order enables O(1) swap-removal.
      state.indices=new Map(piles.map((pile,index)=>[pile.id,index])); // Instance-block index lookup for a collected pile.
      state.mesh.instanceMatrix.needsUpdate=true;
    }
  }
  function removePileVisual(rec,pile) {
    const state=rec?.pileVisuals?.get(pile.kind);
    const index=state?.indices?.get(pile.id);
    if(index==null){syncPileVisuals(rec);return;} // Defensive compatibility with an older/reconstructed visual batch.
    const tail=state.piles.pop();
    state.indices.delete(pile.id);
    if(tail && tail.id!==pile.id){
      state.piles[index]=tail;
      state.indices.set(tail.id,index);
      writePileInstances(state.mesh,index,tail,new THREE.Object3D());
    }
    state.mesh.count=state.piles.length*4;
    state.mesh.instanceMatrix.needsUpdate=true;
    // Area-wide batches bypass frustum culling, so pickup needs no all-pile bounds scan.
  }
  function spawnPile(mapId,rec,col,row,kind,y,woodKey='pineLog',oreKey=null,sourceId=null,restoredId=null,impact=null) {
    const baseId=kind+'_'+col+'_'+row+(sourceId?'_'+sourceId:''); // Unique source keeps nearby fruit piles distinct.
    let id=restoredId||baseId;
    if(!restoredId && kind==='fruit'){
      let serial=2;
      while(rec.piles.has(id))id=baseId+'_'+serial++;
    } else if(rec.piles.has(id))return;
    const x=Number.isFinite(impact?.x)?impact.x:col+.5,z=Number.isFinite(impact?.z)?impact.z:row+.5; // Preserve the actual fruit impact within its terrain tile.
    rec.piles.set(id,{id,col,row,kind,woodKey,oreKey,y,mapId,x,z}); // Logical loot records are distinct from the pooled GPU instance geometry.
    if(!pileHistory.has(mapId))pileHistory.set(mapId,new Map());
    pileHistory.get(mapId).set(id,{col,row,kind,woodKey,oreKey,x,z}); // Persist once after the full blast, not once per pile.
  }
  function destroyTerrain(mapId,rec,x,z,height=null,radius=RADIUS) {
    // A blast may remove dozens of adjacent cave-wall tiles: regenerate their fused
    // geometry once after the complete destruction pass, not after every tile.
    const batch=window.CavernOreRocks?.withBatchedCuts;
    return batch ? batch(()=>destroyTerrainTiles(mapId,rec,x,z,height,radius)) : destroyTerrainTiles(mapId,rec,x,z,height,radius);
  }
  function destroyTerrainTiles(mapId,rec,x,z,height=null,radius=RADIUS) {
    const g=grid(),types=deps()?.TileType || {};
    if(!g||String(mapId)!==area()||rec?.scene!==scene())return 0; // Never mutate a new area's active grid after a lethal blast or transition.
    let count=0;
    const changedChunks=new Map(); // One zone visual refresh per affected 16x16 chunk rather than rebuilding 81 cells independently.
    for(let row=Math.floor(z-radius);row<=Math.ceil(z+radius);row++)
    for(let col=Math.floor(x-radius);col<=Math.ceil(x+radius);col++) {
      if(Math.hypot(col+.5-x,row+.5-z)>radius)continue;
      const tile=g[row]?.[col];
      if(!tile)continue;
      const kind=tile.rockKind==='diggableRockOre'||tile.caveSeparator||String(tile.type).toLowerCase()==='rock'
        ?'rock':String(tile.type).toLowerCase()==='tree'?'tree':null;
      if(!kind)continue;
      // Cave rim/solid cavern shell is immutable; only generated diggable ore
      // nodes, explodable separators, and harvestable trees may be destroyed.
      if(kind==='rock'&&tile.rockKind!=='diggableRockOre'&&!tile.caveSeparator)continue;
      const floor=baseHeight(col,row);
      const top=window.ProjectileTileCover?.coverTop?.(tile,col,row); // Test the terrain feature's vertical extent, not an infinite column.
      const dy=Number.isFinite(height)?Math.max(floor-height,height-(Number.isFinite(top)?Math.max(floor,top):floor+1),0):0;
      if(Math.hypot(col+.5-x,dy,row+.5-z)>radius)continue;
      const priorType=tile.type;
      window.CoopWorld?.noteZoneEdit?.(kind,mapId,col,row);
      if(kind==='rock')window.CoopIndoors?.noteRock?.(mapId,col,row);
      const oreKey=kind==='rock'?tile.oreKey||null:null; // Mine/zone ore nodes keep their ore in the rubble instead of vanishing.
      tile.type=types.GRASS||'grass';
      if(kind==='rock') {
        window.CavernOreRocks?.removeVisual?.(mapId,col,row); // O(1) tile-index removal, never a full THREE.Scene traversal per rock.
        gameDeps?.removeZoneMineableRockVisual?.(mapId,col,row); // Zone and town-mine rock mounds.
      } else {
        window.ZoneRegrowth?.updateClearedZoneVegetationVisual?.(mapId,col,row,priorType);
        gameDeps?.removeZoneVegetationVisual?.(mapId,col,row);
      }
      delete tile.rockKind;delete tile.oreKind;delete tile.oreKey;delete tile.caveSeparator;
      const woodKey=String(tile.treeKind||tile.generatedObjectType||'').toLowerCase().includes('shadewood')?'shadewoodLog':'pineLog';
      spawnPile(mapId,rec,col,row,kind,floor,woodKey,oreKey);
      if(!terrainHistory.has(mapId))terrainHistory.set(mapId,new Map());
      terrainHistory.get(mapId).set(key(col,row),{kind,woodKey});
      changedChunks.set(Math.floor(col/16)+','+Math.floor(row/16),{col,row});
      count++;
    }
    if(count&&!(mapId.startsWith('map_i_den_')||mapId.startsWith('map_i_town_mine_'))) {
      const chunked=!!window.WildernessChunks; // Chunk rebuild refreshes only one 16x16 region and its seam halo.
      if(chunked) for(const cell of changedChunks.values())window.ZoneRegrowth?.refreshZoneGroundVisuals?.(mapId,cell.col,cell.row);
      else window.ZoneRegrowth?.refreshZoneGroundVisuals?.(mapId,Math.floor(x),Math.floor(z));
    }
    if(count){
      if(explosionBatchDepth){pendingRubbleVisuals.add(rec);explosionBatchDirty=true;}
      else {syncPileVisuals(rec);persistWorld();}
    } // Rebuild the instance matrices once per full recursive explosion chain.
    return count;
  }
  function restoreLooseFruit(mapId, rec) {
    const history=looseFruitHistory.get(mapId);
    if(!history?.size)return;
    for(const [id,info] of history) {
      if(rec.vases.has(id)||!Number.isFinite(info?.col)||!Number.isFinite(info?.row))continue;
      const mesh=makeLooseFruitMesh();
      mesh.position.set(info.col+.5,baseHeight(info.col,info.row)+.16,info.row+.5);
      const branch={col:info.treeCol??info.col,row:info.treeRow??info.row,
        fruit:{available:true,reserved:false}}; // Constructor-only stand-in; never registered as a climbable branch.
      registerFruit(mapId,branch,mesh); // Reuse the same collider, Burden, world grip and throw setup.
      const fruit=fruitForBranch(branch,mapId);
      if(!fruit)continue;
      rec.vases.delete(fruit.id);
      fruit.id=id;fruit.group.name='soursap_fruit_'+id;
      fruit.fruitBranch=null;fruit.hanging=false;
      fruit.col=info.col;fruit.row=info.row;
      rec.vases.set(id,fruit);
    }
  }
  function restoreSceneHistory(mapId,rec) {
    // Restoring a saved rubble field must likewise avoid a full rock-wall re-mesh for every removed cell.
    const batch=window.CavernOreRocks?.withBatchedCuts;
    return batch ? batch(()=>restoreSceneHistoryTiles(mapId,rec)) : restoreSceneHistoryTiles(mapId,rec);
  }
  function restoreSceneHistoryTiles(mapId,rec) {
    const savedTerrain=terrainHistory.get(mapId),savedPiles=pileHistory.get(mapId),savedFruit=looseFruitHistory.get(mapId);
    if(!savedTerrain?.size&&!savedPiles?.size&&!savedFruit?.size)return;
    const g=grid(),types=deps()?.TileType||{},chunks=new Map();
    for(const [tileKey,info] of savedTerrain||[]) {
      const [col,row]=tileKey.split(',').map(Number),tile=g?.[row]?.[col];
      if(!tile)continue;
      const previousType=tile.type;
      tile.type=types.GRASS||'grass';
      if(info.kind==='rock'){
        window.CavernOreRocks?.removeVisual?.(mapId,col,row);
        deps()?.removeZoneMineableRockVisual?.(mapId,col,row);
      }else {
        window.ZoneRegrowth?.updateClearedZoneVegetationVisual?.(mapId,col,row,previousType);
        deps()?.removeZoneVegetationVisual?.(mapId,col,row);
      }
      delete tile.rockKind;delete tile.oreKind;delete tile.oreKey;delete tile.caveSeparator;
      chunks.set(Math.floor(col/16)+','+Math.floor(row/16),{col,row});
    }
    for(const [id,info] of savedPiles||[])if(!rec.piles.has(id))
      spawnPile(mapId,rec,info.col,info.row,info.kind,
        info.kind==='fruit'?thrownGround(info.x??info.col+.5,info.z??info.row+.5):baseHeight(info.col,info.row),
        info.woodKey,info.oreKey||null,null,id,
        Number.isFinite(info.x)&&Number.isFinite(info.z)?{x:info.x,z:info.z}:null);
    if(rec.piles.size)syncPileVisuals(rec);
    restoreLooseFruit(mapId,rec);
    if(chunks.size&&!(mapId.startsWith('map_i_den_')||mapId.startsWith('map_i_town_mine_'))) {
      if(window.WildernessChunks)for(const cell of chunks.values())
        window.ZoneRegrowth?.refreshZoneGroundVisuals?.(mapId,cell.col,cell.row);
      else window.ZoneRegrowth?.refreshZoneGroundVisuals?.(mapId);
    }
  }
  // Everyone a blast can hurt among the players: the local avatar and every co-op guest (ActorRegistry), or just
  // deps.player where the registry is not loaded. A guest in the radius takes the blast like the host does.
  function blastPlayers(d) {
    const registered=window.ActorRegistry?.getPlayers?.();
    return registered&&registered.length?registered:(d?.player?[d.player]:[]);
  }
  const isBlastPlayer=(d,actor)=>actor===d?.player||!!window.ActorRegistry?.isPlayer?.(actor);
  // The victim is hurt through DamageAuthority (a guest through the remote-player route, never the local damagePlayer).
  function hurtBlastPlayer(d,actor,damage,x,y,knockback,opts) {
    if(window.DamageAuthority?.hit&&window.ActorRegistry?.isPlayer?.(actor))return window.DamageAuthority.hit(actor,damage,x,y,knockback,opts);
    return d?.damagePlayer?.(damage,x,y,knockback,opts);
  }
  // `ownPlayerOnly`: set off in another co-op window, which has dealt with everything except our own player.
  function applyBlast(mapId,x,z,options={}) {
    const radius=Math.max(.1,Number(options.radius)||RADIUS);
    const shared=!options.ownPlayerOnly&&window.CoopCombat?.noteBlast(mapId,x,z,options)===true;
    if(!options.ownPlayerOnly)window.WorldEvents?.emit('blast',{scope:String(mapId),x,z,y:Number.isFinite(Number(options.y))?Number(options.y):undefined,radius,damage:Math.max(0,Number(options.damage??DAMAGE)||0),tag:options.tag||'blunt',sourceId:options.sourceId||null}); // Every explosion passes here, so subscribers (cracked props, mechanisms) see them all.
    const blastDamage=Math.max(0,Number(options.damage??DAMAGE)||0);
    const minimumDamage=Math.max(0,Number(options.minimumDamage??8)||0);
    const knockback=Math.max(0,Number(options.knockbackPxS??220)||0);
    const d=deps(),t=tileSize(),targets=[];
    if(options.ownPlayerOnly)targets.push(d?.player);
    else for(const player of blastPlayers(d))if(!shared||!player.coopOwner)targets.push(player);
    if(!options.ownPlayerOnly)for(const actor of d?.hostileObjects||[])targets.push(actor);
    if(!options.ownPlayerOnly)for(const actor of d?.npcWalkers||[])targets.push(actor);
    for(const actor of options.extraTargets||[])targets.push(actor); // Ordinary flask query also supplies nearby companions.
    const seen=new Set();
    const height=Number.isFinite(options.y)?options.y:thrownGround(x,z)+.3; // Compute the same blast center only once.
    let affected=0; // Number of eligible actors hit, returned to flask impact diagnostics.
    for(const actor of targets) {
      if(!actor||actor===options.excludeActor||seen.has(actor)||actor.health<=0||(options.flaskBlast&&actor._denHidden)||actor.areaId && actor.areaId!==mapId||actor.area&&actor.area!==mapId||window.ActorRegistry?.isElsewhere?.(actor,mapId))continue;
      seen.add(actor);
      const ax=Number(actor.x)/t, az=Number(actor.y)/t;
      if(!Number.isFinite(ax)||!Number.isFinite(az))continue;
      const dist=window.ThrowCoverTrajectory?.actorDistance?.(actor,{x,y:height,z},t,d)??Math.hypot(ax-x,az-z);
      if(!Number.isFinite(dist)||dist>radius)continue;
      affected++;
      const damage=Math.max(minimumDamage,blastDamage*(1-.55*dist/radius));
      const baseEffects=options.afflictionBonuses||{bleedingHealth:.24,bruisedHealth:.18,woundedStamina:.22,shatteredStamina:.20};
      const scale=Number(options.afflictionScale)||1; // Initial shard buildup follows blast power, never a periodic tick.
      const effects=scale===1?baseEffects:Object.fromEntries(Object.entries(baseEffects).map(([id,value])=>[id,value*scale]));
      const reason=String(options.reason||'Shattercask blast');
      const opts={tag:options.tag||'blunt',environmental:true,responsibleActor:Object.hasOwn(options,'responsibleActor')?options.responsibleActor:options.killCreditAttacker??null,damageSource:'blast',killCreditAttacker:options.killCreditAttacker||null,reason,afflictionBonuses:effects,footingDamageMultiplier:Number(options.footingDamageMultiplier??1.5),...(options.flaskBlast?{attacker:options.responsibleActor??null,ranged:true}: {})}; // Attribution is reward-only; blast combat modifiers stay environmental.
      if(isBlastPlayer(d,actor))hurtBlastPlayer(d,actor,damage,x*t,z*t,knockback,opts);
      else if(d?.hostileObjects?.has?.(actor)||(options.flaskBlast&&actor.isCompanion))d?.damageCreature?.(actor,damage,x*t,z*t,knockback,opts);
      else window.ResourceSystem?.applyDamage?.(actor,damage,opts);
      if(Number(options.burningHealth)>0){
        const added=window.ResourceSystem?.addAffliction?.(actor,'burningHealth',Number(options.burningHealth)); // Actual successful buildup, not requested fire strength.
        window.ResourceSystem?.recordCombatImpact?.(actor,opts,added);
        window.PlayerDowned?.recordDamageContribution?.(actor,opts,added);
      }
      const footingLoss=options.footingDamage!==undefined
        ?Math.max(0,Number(options.footingDamage)*(1-dist/radius))
        :Math.max(8,24*(1-dist/radius)); // Preserve Shattercask's original minimum Footing loss unless a new blast explicitly overrides it.
      const footingScale=Math.max(0,Number(options.footingDamageScale)||1); // Flaskmaster boosts combat Footing impacts, never terrain destruction.
      const mounted=(!!actor.avatarRef?.riderMount||!!window.Mounts?.isMountedActor?.(actor))
        &&!(actor.isBandit&&opts.responsibleActor?.isBandit); // A gang does not blow its own riders out of the saddle.
      const footingLost=window.ResourceSystem?.spendFooting?.(actor,footingLoss*footingScale*(mounted?MOUNTED_BLAST_FOOTING:1),reason); // Actual extra blast Footing loss after mitigation.
      if(mounted&&!(actor.footing>0))window.HobunjiKnockdown?.ifDepleted?.(actor,x*t,z*t); // Out of the saddle on this blast, not on the next hit.
      if(options.flaskBlast&&footingLost>0){
        const popup=window.WorldPopupText; // Reuse local combat ownership and target anchor; direct Health and attack afflictions already report themselves.
        if(popup?.isLocalCombatSource?.(opts.attacker))popup.showCombatEffect?.(actor,'footing',footingLost,true,'flask');
      }
    }
    return affected;
  }
  function finishExplosionBatch() {
    explosionBatchDepth--;
    if(explosionBatchDepth===0) {
      try {
        for(const record of pendingRubbleVisuals){syncPileVisuals(record);blastRubbleRebuilds++;}
      } finally {
        // Even an out-of-memory visual rebuild must not skip saving destroyed terrain.
        pendingRubbleVisuals.clear();
        if(explosionBatchDirty){explosionBatchDirty=false;persistWorld();}
      }
    }
  }

  function blastFromFlask(mapId,x,z,options={}) {
    // The active grid belongs to the current area only; never cut a departed map's tiles.
    if(String(mapId)!==area()||![x,z,options.y,options.radius,options.terrainRadius,options.damage].every(Number.isFinite)||options.radius<=0||options.terrainRadius<=0||options.damage<0)return 0;
    // The shared flask shatter cue has already fired; request the blast layer before terrain work.
    if(!options.silent){ // Shattershot brings its own quieter cue.
      if(window.AudioSystem?.playObjectSfxKeyAt)window.AudioSystem.playObjectSfxKeyAt('shattercaskBlast',x,z,mapId,options.y,{earshotTiles:12,volumeScale:.65,pitch:1.2});
      else window.AudioSystem?.playObjectSfxKey?.('shattercaskBlast',.65,1.2);
    }
    loadPersistence(); // A first impact can precede the ordinary 140ms area poll.
    const targetScene=scene(); // Never reuse an evicted scene's rubble record.
    const rec=targetScene?recordFor(String(mapId),targetScene):null;
    explosionBatchDepth++;
    try {
      const cleared=rec?destroyTerrain(String(mapId),rec,x,z,options.y,Math.min(RADIUS,options.terrainRadius)):0;
      // Clear and register terrain before damage can synchronously respawn the player in another area.
      const affected=applyBlast(mapId,x,z,{...options,flaskBlast:true});
      if(String(mapId)===area()&&scene()===targetScene)triggerBurdenBlastAt(mapId,x,z,options.radius,'',options.responsibleActor,options.y);
      lastEvent='Blasting Flask: terrain='+cleared+', actors='+affected;
      window.__farmLog?.('[shattercask] '+lastEvent,'world');
      return affected;
    } finally {finishExplosionBatch();}
  }

  function triggerBurdenBlastAt(mapId,x,z,radius,ignoreId='',source=null,height=null) { // Preserve the initial player-owned flask bonus along each physical Shattercask chain.
    const rec=records.get(String(mapId));
    if(!rec?.vases)return 0;
    const limit=Math.max(0,Number(radius)||0),hit=[];
    for(const burden of rec.vases.values()) {
      if(!burden||burden.id===ignoreId||burden.exploded||burden.carried||burden.flying||!burden.group?.parent)continue;
      burden.group.updateWorldMatrix?.(true,true);
      const world=burden.group.getWorldPosition?.(new THREE.Vector3())||burden.group.position; // Provisional Burdens without a stable world matrix still remain valid chain targets.
      if(world&&Math.hypot(world.x-x,Number.isFinite(height)?world.y-height:0,world.z-z)<=limit)hit.push(burden);
    }
    let count=0;
    for(const burden of hit) {
      if(burden.kind==='shattercask'||burden.kind==='flameShattercask'){if(detonate(burden,'chain-blast',source))count++;} // Witch-bomb and other non-Shattercask secondary effects never inherit the trinket.
      // Witch-bombs are fuse-only; neighboring blasts do not trigger them.
    }
    return count;
  }

  // The same, called when another co-op window reports a blast.
  function blastOwnPlayer(mapId,x,z,options,fruit) {
    if(deps()?.player?._away)return; // Looking at another browser tab: out of harm’s way.
    if(fruit)applyFruitBlast(mapId,x,z,options.y,true);else applyBlast(mapId,x,z,{...options,ownPlayerOnly:true});
  }
  function showBlast(kind,mapId,x,z,y) {
    if(String(mapId)!==area())return;
    if(kind==='fruit'){fruitBurstVisual(scene(),x,z,y);window.AudioSystem?.playSoursapBurstSfx?.(x*tileSize(),z*tileSize(),mapId,y);return;}
    shatterVisual(scene(),x,z,y);
    window.AudioSystem?.playObjectSfxKeyAt?.('shattercaskBlast',x,z,mapId,y,{earshotTiles:18});
  }
  function applyFruitBlast(mapId,x,z,y,ownPlayerOnly=false) {
    const shared=!ownPlayerOnly&&window.CoopCombat?.noteBlast(mapId,x,z,{y},true)===true;
    if(!ownPlayerOnly)window.WorldEvents?.emit('blast',{scope:String(mapId),x,z,y,radius:FRUIT_RADIUS,damage:FRUIT_DAMAGE,tag:'blunt',sourceId:'soursap-fruit'});
    const d=deps(),tile=tileSize();
    const targets=ownPlayerOnly?[d?.player]:[...blastPlayers(d).filter(player=>!shared||!player.coopOwner),...(d?.hostileObjects||[]),...(d?.npcWalkers||[])];
    const seen=new Set();
    for(const actor of targets) {
      if(!actor||seen.has(actor)||actor.health<=0||(actor.areaId&&actor.areaId!==mapId)||(actor.area&&actor.area!==mapId)||window.ActorRegistry?.isElsewhere?.(actor,mapId))continue;
      seen.add(actor);
      const dist=window.ThrowCoverTrajectory?.actorDistance?.(actor,{x,y,z},tile,d)??Math.hypot(Number(actor.x)/tile-x,Number(actor.y)/tile-z);
      if(!Number.isFinite(dist)||dist>FRUIT_RADIUS)continue;
      const damage=Math.max(2,FRUIT_DAMAGE*(1-.65*dist/FRUIT_RADIUS));
      const opts={tag:'blunt',environmental:true,reason:'Soursap Fruit impact'};
      if(isBlastPlayer(d,actor))hurtBlastPlayer(d,actor,damage,x*tile,z*tile,125,opts);
      else if(d?.hostileObjects?.has?.(actor))d?.damageCreature?.(actor,damage,x*tile,z*tile,125,opts);
      else window.ResourceSystem?.applyDamage?.(actor,damage,opts);
      window.ResourceSystem?.spendFooting?.(actor,Math.max(5,15*(1-dist/FRUIT_RADIUS)),'Soursap impact');
      window.RangedWeapons?.applySpecialAmmoDebuff?.(actor,'concussive'); // Reuse exact reversed-input Disorient effect.
      window.RangedWeapons?.applySticky?.(actor,2200); // Sticky: 20% movement for 2.2 seconds.
    }
  }
  function fruitBurstVisual(targetScene,x,z,y) {
    if(!targetScene)return;
    // Fruit uses the same bounded effect pool as pottery, with its own material and smaller spray.
    if(!sharedPileArt)sharedPileArt={};
    if(!sharedPileArt.fruitBurst)sharedPileArt.fruitBurst={
      geometry:new THREE.DodecahedronGeometry(.10,0),
      material:new THREE.MeshLambertMaterial({color:0xd98e3b}),
      flashGeometry:new THREE.SphereGeometry(1,12,8),
    };
    let fx=takeBurst('fruit');
    if(!fx){
      const art=sharedPileArt.fruitBurst,count=24;
      const spray=new THREE.InstancedMesh(art.geometry,art.material,count);
      const group=new THREE.Group();group.add(spray);
      const flash=new THREE.Mesh(art.flashGeometry,new THREE.MeshBasicMaterial({
        color:0xd4d96b,transparent:true,opacity:.7,depthWrite:false,blending:THREE.AdditiveBlending}));
      const parts=Array.from({length:count},(_,i)=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,batch:0,index:i}));
      fx={kind:'fruit',group,shardMeshes:[spray],parts,flash,age:0,duration:.90,radius:FRUIT_RADIUS,
        dummy:new THREE.Object3D()};
    }
    fx.group.position.set(x,y,z);fx.flash.position.set(x,y,z);
    fx.flash.scale.setScalar(.15);fx.flash.material.opacity=.7;fx.flash.visible=true;
    fx.age=0;
    for(let i=0;i<fx.parts.length;i++){
      const part=fx.parts[i],angle=i*2.399963,speed=1.5+(i%5)*.28;
      part.x=0;part.y=0;part.z=0;
      part.vx=Math.cos(angle)*speed;part.vz=Math.sin(angle)*speed;part.vy=1.4+(i%7)*.18;
    }
    resetBurstMatrices(fx);
    targetScene.add(fx.group);targetScene.add(fx.flash);
    burstEffects.push(fx);
  }
  function detonateFruit(fruit,cause) {
    if(!fruit||fruit.exploded)return false;
    fruit.group.updateWorldMatrix?.(true,true);
    const world=fruit.group.getWorldPosition(new THREE.Vector3());
    const carrierImpact=backCarrierPosition(fruit);
    if(carrierImpact){world.x=carrierImpact.x;world.y=carrierImpact.y;world.z=carrierImpact.z;backCarried=null;setHeldRearXray(null);if(held)setHeldRearXray(held);deps()?.refreshActionBar?.();}
    if(held===fruit){held=null;cancelShatterAim();setHeldRearXray(null);if(backCarried)setHeldRearXray(backCarried);prompt();deps()?.refreshActionBar?.();}
    fallingFruits.delete(fruit.id);
    looseFruitHistory.get(fruit.mapId)?.delete(fruit.id);
    const rec=records.get(fruit.mapId);
    fruit.exploded=true;fruit.flying=false;
    window.WagonPrototype?.cargoDestroyed?.(fruit);
    markFruitHarvested(fruit);
    fruit.group.parent?.remove(fruit.group);
    rec?.vases.delete(fruit.id);
    const x=world.x,z=world.z,y=world.y;
    window.CoopCombat?.noteLook('fruit',fruit.mapId,x,z,y);
    fruitBurstVisual(rec?.scene||scene(),x,z,y);
    window.AudioSystem?.playSoursapBurstSfx?.(x*tileSize(),z*tileSize(),fruit.mapId,y); // Every explosion, including off-scene visual fallback, uses the actual fruit's area for positional audio.
    applyFruitBlast(fruit.mapId,x,z,y);
    if(rec){
      const col=Math.floor(x),row=Math.floor(z);
      spawnPile(fruit.mapId,rec,col,row,'fruit',thrownGround(x,z),'pineLog',null,fruit.id,null,{x,z});
      syncPileVisuals(rec);persistWorld();
    }
    lastEvent='Soursap burst ' + fruit.id + ' via ' + cause;
    window.__farmLog?.('[burden] '+lastEvent,'world');
    return true;
  }
  function detonate(cask,cause='weapon',attacker=null) {
    if(!cask||cask.exploded)return false;
    if(cask.invulnerable && !String(cause).startsWith('throw-')) return false; // Impacts may land, but attacks and chain blasts never hurt a baby.
    if(cask.kind!=='soursap'&&cask.kind!=='shattercask'&&cask.kind!=='flameShattercask') {
      const handler=cask.impactHandler||BURDEN_IMPACT_HANDLERS.get(cask.kind)||cask.data?.carryable?.impactHandler;
      return typeof handler==='function'?handler(cask,cause,attacker)!==false:false; // Future physical Burdens own their impact; they are never mistaken for explosive pottery.
    }
    if(cask.kind==='soursap')return detonateFruit(cask,cause);
    const incomingRoot=attacker&&typeof attacker==='object'&&attacker.rootId&&Number.isFinite(attacker.power)&&Number.isFinite(attacker.radius)?attacker:null; // A chain carries the root snapshot unchanged.
    const throwRoot=String(cause).startsWith('throw-')?cask._flaskmasterSource:null; // Ground, cover and area-exit impacts share launch ownership.
    const attribution=incomingRoot||throwRoot||(attacker?{rootId:cask.id,origin:cause,responsibleActor:attacker,
      ...(attacker===deps()?.player?playerBlastBonus():{
        power:window.TrinketSystem?.statMultiplier?.(attacker,'shatterPower')||1,
        radius:window.TrinketSystem?.statMultiplier?.(attacker,'shatterRadius')||1})}:null); // NPCs use only their own cached stats.
    const flaskmasterPower=Math.max(1,Number(attribution?.power)||1); // Composed once at the root and snapshotted for a blast chain.
    const flaskmasterRadius=Math.max(1,Number(attribution?.radius)||1); // A subsequent gear swap cannot boost or weaken a fired Shattercask.
    const empower=Number(attribution?.empower)||0; // Also widens the flame patch and strengthens knockback, which gear does not.
    cask.exploded=true;
    window.WagonPrototype?.cargoDestroyed?.(cask);
    explosionBatchDepth++; // Includes recursive chain reactions until the outermost charge returns.
    try {
    if(held===cask){cancelShatterAim();held=null;setHeldRearXray(null);if(backCarried)setHeldRearXray(backCarried);prompt();deps()?.refreshActionBar?.();}
    if(flight?.vase===cask)flight=null;
    const rec=records.get(cask.mapId);
    const carrierImpact=backCarrierPosition(cask); // Hit-triggered charges explode at the carrier's exact tile position.
    const impact={x:cask.group.position.x,y:cask.group.position.y,z:cask.group.position.z};
    if((cask.carried||cask.flying||cask.plinthAttached||cask.hanging)&&cask.group.getWorldPosition&&carriedWorldPosition){
      cask.group.updateWorldMatrix?.(true,false);
      const world=cask.group.getWorldPosition(carriedWorldPosition);
      impact.x=world.x;impact.y=world.y;impact.z=world.z;
    }
    if(carrierImpact){impact.x=carrierImpact.x;impact.y=carrierImpact.y;impact.z=carrierImpact.z;
      backCarried=null;setHeldRearXray(null);if(held)setHeldRearXray(held);deps()?.refreshActionBar?.();}
    const x=impact.x,z=impact.z;
    const y=(carrierImpact||cask.carried||cask.flying||cask.plinthAttached||cask.hanging)?impact.y:baseHeight(cask.col,cask.row)+.30; // An attached charge explodes at its live surface position.
    // Only genuine thrown contacts share the flask's initial shatter cue; weapon, chain and area-exit detonations retain their own sound.
    if(cause==='throw-impact'||cause==='throw-cover-impact') {
      if(window.AudioSystem?.playObjectSfxKeyAt) window.AudioSystem.playObjectSfxKeyAt('flaskImpact',x,z,cask.mapId,y,{earshotTiles:18});
      else window.AudioSystem?.playObjectSfxKey?.('flaskImpact');
    }
    if (window.AudioSystem?.playObjectSfxKeyAt) window.AudioSystem.playObjectSfxKeyAt('shattercaskBlast',x,z,cask.mapId,y,{earshotTiles:18}); // Shared positional HRTF and environmental wet bus, with no extra echo copy.
    else window.AudioSystem?.playObjectSfxKey?.('shattercaskBlast'); // Mock/old-audio fallback keeps one blast cue.
    window.AudioSystem?.playWeaponHitSfx?.('blunt',x*tileSize(),z*tileSize(),cask.mapId,undefined,'medium',false,y); // The actual blast owns the impact cue, not the visible area's renderer.
    cask.group.parent?.remove(cask.group);
    disposeEmitters(cask);
    rec?.vases.delete(cask.id);
    saveConsumed(cask.mapId+':'+cask.id);
    window.CoopCombat?.noteLook('cask',cask.mapId,x,z,y);
    shatterVisual(rec?.scene||scene(),x,z,y);
    const isFlame=cask.kind==='flameShattercask'; // Same blast/throw/pickup lifecycle; only the payload changes.
    const responsibleActor=attribution&&Object.hasOwn(attribution,'responsibleActor')?attribution.responsibleActor:attribution?.rootId&&String(attribution.origin).startsWith('player-')?deps()?.player:attacker&&!incomingRoot?attacker:null; // Legacy player snapshots remain compatible.
    const killCreditAttacker=responsibleActor; // Reward authority determines eligibility; no enemy is converted into the local player.
    applyBlast(cask.mapId,x,z,{y,radius:RADIUS*flaskmasterRadius,damage:DAMAGE*flaskmasterPower,
      minimumDamage:8*flaskmasterPower,footingDamageScale:flaskmasterPower,knockbackPxS:220*(1+.075*empower),
      killCreditAttacker,responsibleActor,sourceId:cask.id,afflictionScale:flaskmasterPower,
      ...(isFlame?{tag:'fire',reason:'Flame Shattercask',burningHealth:26*flaskmasterPower}:{})});
    if(isFlame)window.PersistentGroundFire?.ignite?.({area:cask.mapId,x,z,y,
      radius:2.3*(1+.05*empower),ignitionRadius:RADIUS*flaskmasterRadius,seconds:12,projectDown:true,source:'flameShattercask',killCreditAttacker});
    lastBlastAttribution={id:cask.id,cause,rootId:attribution?.rootId||null,origin:attribution?.origin||'unattributed',actorId:responsibleActor?.id||null,power:flaskmasterPower,radius:flaskmasterRadius}; // Exposes player-only chain origin in the game's mobile diagnostics.
    const cleared=destroyTerrain(cask.mapId,rec,x,z,y); // The environmental terrain-clearing radius remains at its unmodified setting.
    triggerBurdenBlastAt(cask.mapId,x,z,RADIUS*flaskmasterRadius,cask.id,attribution||killCreditAttacker,y); // A marked-exploded root cannot recursively detonate twice.
    lastEvent='blast '+cask.id+' via '+cause+', terrain='+cleared;
    window.__farmLog?.('[shattercask] '+lastEvent,'world');
    return true;
    } finally {
      finishExplosionBatch();
    }
  }
  function sweepMelee(opts={}) {
    if(!opts.actor||!(opts.rangePx>0))return;
    if(held && opts.actor===deps()?.player)drop();
    const collider=window.Combat?.meleeColliderVolume?.(opts.actor,opts);
    if(!collider)return;
    window.CratePiles?.sweepMelee?.(collider,opts);
    window.BattleBarricades?.sweepMelee(opts);
    const stamp=Number(opts.actor?.lungeOriginMs); // Shared attack identity for suppressing a repeated lunge/strike on the same burden.
    for(const vase of allActive().values()) {
      // Hanging Soursap must be plucked from its branch or knocked down by a
      // ranged projectile; a melee swing through the canopy cannot bypass the fall.
      if(vase.exploded||vase.carried||vase.invulnerable||(vase.hanging&&vase.kind==='soursap'))continue; // Rope and ceiling burdens are strikeable; hanging Soursap still requires a fall.
      if(Number.isFinite(stamp) && stamp>0
        && vase.lastLungeContactStamp===stamp
        && typeof performance!=='undefined' && performance.now()-stamp<800)continue;
      const directLungeContact=!!(opts.lungeContact && opts.targetBurden===vase); // Exact Targetables collision takes precedence over the older radius approximation.
      const box=worldHitbox(vase);
      const cx=box?(box.min.x+box.max.x)/2:vase.col+.5;
      const cz=box?(box.min.z+box.max.z)/2:vase.row+.5;
      const centerY=box?(box.min.y+box.max.y)/2:baseHeight(vase.col,vase.row)+.35;
      if(!directLungeContact && opts.lungeContact && typeof window.Combat?.meleeHit==='function'
        && typeof window.Targetables?.makeActor==='function') {
        const candidate=targetableFor(vase).toActor(); // Cached actor uses the same Box3 melee test as the lunge-stop probe.
        if(!window.Combat.meleeHit(opts.actor,candidate,{...opts,debug:false}))continue;
      } else if(!directLungeContact && collider.shape==='oblate-spheroid') {
        const bounds=box||{min:{x:cx-.3,y:centerY-.40,z:cz-.3},max:{x:cx+.3,y:centerY+.40,z:cz+.3}};
        if(!window.Combat.oblateIntersectsBox(collider,bounds))continue;
      } else if(!directLungeContact) {
        const radius=box?Math.hypot(box.max.x-box.min.x,box.max.z-box.min.z)/2:.3;
        const height=box?(box.max.y-box.min.y)/2:.40;
        const dx=cx-collider.origin.x,dz=cz-collider.origin.z;
        const radial=Math.hypot(dx,dz);
        if(radial>collider.horizontalRangeWorld+radius)continue;
        const delta=Math.abs(Math.atan2(Math.sin(Math.atan2(dz,dx)-collider.yaw),Math.cos(Math.atan2(dz,dx)-collider.yaw)));
        if(delta>(collider.halfConeRad||.5)+.10)continue;
        const expectedY=collider.origin.y+collider.verticalRiseWorld*radial/Math.max(.1,collider.horizontalRangeWorld);
        if(Math.abs(expectedY-centerY)>collider.halfHeightWorld+height)continue;
      }
      const witchBomb=window.HronalWitchBombs?.isWitchBombKind?.(vase.kind); // Loose bombs halt the lunge, but only the committed strike applies its actual knockback.
      if(witchBomb&&!vase.hanging&&(vase.flying||vase.plinthAttached||opts.lungeContact||opts.skipWitchBombs))continue;
      if(opts.lungeContact && Number.isFinite(stamp) && stamp>0)vase.lastLungeContactStamp=stamp;
      window.WorldEvents?.emit('struck',{scope:vase.mapId,targetId:vase.id,targetKind:'burden',burdenKind:vase.kind,source:'melee',attackerId:opts.actor?.id||null,x:cx,y:centerY,z:cz});
      if(typeof vase.strikeHandler==='function') { // A burden that handles its own strikes (hanging on a rope: it swings) is not detonated by them.
        let handled=false;
        try{handled=vase.strikeHandler(vase,{attacker:opts.actor,source:'melee'})===true;}catch(error){console.warn('[burden] strike handler failed',error);}
        if(handled){if(!opts.lungeContact)break;continue;} // One lunge AOE can swing more than one rope burden.
      }
      if(witchBomb) {
        // Golf-ball rule: combo steps carry tiny knockback (to keep enemies in reach), which barely nudged a bomb.
        // Every strike launches it at least as hard as the weapon's base swing; heavier strikes still send it farther.
        const base=opts.actor===deps()?.player?deps()?.weaponAbility?.('cut')?.knockbackPxS:opts.actor?.def?.knockbackPxS;
        const strength=Math.max(Number(opts.knockbackPxS)||0,Number(base)||0);
        const moved=window.HronalWitchBombs.knockFromWeapon?.(vase,strength,collider.direction||{x:Math.cos(collider.yaw),z:Math.sin(collider.yaw)});
        if(moved&&!opts.lungeContact)break;
        continue;
      }
      const source=opts.actor===deps()?.player?{...playerBlastBonus(),rootId:vase.id,origin:'player-melee',responsibleActor:opts.actor}:opts.actor; // Existing non-player strike ownership is passed through without equipment bonuses.
      detonate(vase,'melee',source);
      if(!opts.lungeContact)break; // Ordinary melee still strikes one burden; lunge contact is a multi-target AOE.
    }
  }
  function projectileHit(start,end,radius,limit,mapId,ignoreObject=null) {
    const rec=records.get(mapId);
    if(!rec?.vases.size || !shatterRaycaster || !shatterRayStart)return null;
    const fraction=Number(limit),cap=Number.isFinite(fraction)?Math.max(0,Math.min(1,fraction)):1;
    if(cap<=0)return null;
    shatterRayStart.set(start.x,start.y,start.z);
    shatterRayDirection.set(end.x-start.x,end.y-start.y,end.z-start.z);
    const length=shatterRayDirection.length();
    if(length<=1e-7)return null;
    shatterRayDirection.multiplyScalar(1/length);
    const pad=Math.max(0,Number(radius)||0),maxDistance=length*cap;
    // Perpendicular offsets approximate the finite projectile radius while
    // every accepted contact still intersects real mesh triangles.
    shatterRayAcross.set(-shatterRayDirection.z,0,shatterRayDirection.x);
    if(shatterRayAcross.lengthSq()<1e-8)shatterRayAcross.set(1,0,0);
    shatterRayAcross.normalize();
    shatterRayUp.crossVectors(shatterRayDirection,shatterRayAcross).normalize();
    shatterRaycaster.near=0;
    shatterRaycaster.far=maxDistance;
    shatterRaycaster.ray.direction.copy(shatterRayDirection);
    let result=null;
    meshRaycastQueries++;
    for(const vase of rec.vases.values()){
      if(vase.exploded || vase.invulnerable || vase.group===ignoreObject || vase===backCarried || vase.flying || (vase.hanging&&vase.hangingMechanismId) || !vase.meshColliders?.length)continue; // A back-stowed Burden is hit only when its carrier is hit, not via its own projectile mesh.
      if(vase.carried)refreshMeshBounds(vase);
      else vase.group.updateWorldMatrix?.(true,true);
      if(vase.meshBounds && shatterRayBox && shatterRayBoxPoint) {
        shatterRayBox.copy(vase.meshBounds).expandByScalar(pad);
        shatterRaycaster.ray.origin.copy(shatterRayStart);
        const broadHit=shatterRaycaster.ray.intersectBox(shatterRayBox,shatterRayBoxPoint);
        if(!broadHit || shatterRayStart.distanceTo(broadHit)>maxDistance+pad) {
          meshRaycastBroadphaseRejects++;continue;
        }
      }
      // Explicit authored collision is decisive when enabled; the old exact
      // triangle raycast remains available for legacy furniture without a box.
      const hitbox=worldHitbox(vase);
      if(hitbox && shatterRayBoxPoint){
        for(const [sx,sy] of (pad>0?RAY_SAMPLES:[RAY_SAMPLES[0]])){
          shatterRayOffset.copy(shatterRayAcross).multiplyScalar(sx*pad).addScaledVector(shatterRayUp,sy*pad);
          shatterRaycaster.ray.origin.copy(shatterRayStart).add(shatterRayOffset);
          const hit=shatterRaycaster.ray.intersectBox(hitbox,shatterRayBoxPoint);
          if(hit){
            const d=shatterRaycaster.ray.origin.distanceTo(hit);
            if(d<=maxDistance && (!result||d<result.t*length))result={t:d/length,vase};
          }
        }
        continue;
      }
      for(const [sx,sy] of (pad>0?RAY_SAMPLES:[RAY_SAMPLES[0]])) {
        shatterRayOffset.copy(shatterRayAcross).multiplyScalar(sx*pad)
          .addScaledVector(shatterRayUp,sy*pad);
        shatterRaycaster.ray.origin.copy(shatterRayStart).add(shatterRayOffset);
        shatterRayHits.length=0;
        meshRaycastTriangleQueries++;
        shatterRaycaster.intersectObjects(vase.meshColliders,false,shatterRayHits);
        if(shatterRayHits.length) {
          const distance=shatterRayHits[0].distance;
          if(Number.isFinite(distance)&&distance<=maxDistance
            &&(!result||distance<result.t*length))
              result={t:distance/length,vase};
        }
      }
    }
    return result;
  }
  function hitProjectile(candidate,playerProjectile=false,sourceActor=null,weaponImpact=null) { // RangedWeapons reports real projectile ownership after its own collision routing.
    if(!candidate?.vase||candidate.vase===backCarried||candidate.vase.invulnerable)return false; // An old raycast result must not independently hit a Burden after it is stowed.
    const burden=candidate.vase;
    if(window.HronalWitchBombs?.isWitchBombKind?.(burden.kind)) {
      return window.HronalWitchBombs.detonateFromProjectile?.(burden,sourceActor||null)===true; // The projectile sweep already chose this physical bomb ahead of actors/cover.
    }
    if(burden.kind==='soursap'&&burden.hanging)return startFruitFall(burden,'projectile'); // Shot branch fruit falls before exploding at terrain contact.
    const handler=burden.impactHandler||BURDEN_IMPACT_HANDLERS.get(burden.kind)||burden.data?.carryable?.impactHandler;
    if(typeof handler==='function')return handler(burden,'projectile')!==false; // New Burden types keep their own throw-impact effect, regardless of the source mechanism.
    const source=playerProjectile?{...playerBlastBonus(),rootId:burden.id,origin:'player-projectile',responsibleActor:sourceActor||deps()?.player}:sourceActor; // Neutral for wild, enemy and environmental projectiles.
    return detonate(burden,'projectile',source);
  }
  function updateBursts(dt) {
    for(let i=burstEffects.length-1;i>=0;i--) {
      const fx=burstEffects[i];fx.age+=dt;
      if(fx.age>=fx.duration) {
        recycleBurst(fx);burstEffects.splice(i,1);continue;
      }
      const f=fx.age/fx.duration;
      fx.flash.scale.setScalar(.15+(fx.radius||RADIUS)*Math.min(1,fx.age/.16));
      fx.flash.material.opacity=.82*Math.max(0,1-fx.age/.22);
      fx.flash.visible=fx.age<.22;
      for(let j=0;j<fx.parts.length;j++) {
        const part=fx.parts[j];
        part.x+=part.vx*dt;part.z+=part.vz*dt;part.y+=part.vy*dt;part.vy-=7.5*dt;
        fx.dummy.position.set(part.x,part.y,part.z);
        fx.dummy.rotation.set(f*(j%3+1)*6,f*10,0);
        fx.dummy.scale.setScalar(Math.max(.001,1-f));
        fx.dummy.updateMatrix();
        fx.shardMeshes[part.batch].setMatrixAt(part.index,fx.dummy.matrix);
      }
      for(const mesh of fx.shardMeshes)mesh.instanceMatrix.needsUpdate=true;
    }
  }
  function tick(dt=0) {
    const mapId=area();
    // Babies can visit the four wilderness zones; unsupported maps retain the safe basket fallback.
    for(const baby of [held,backCarried]){
      if(baby?.kind==='familyBaby' && baby.mapId!==mapId
          && !window.FamilyBabyBurdens?.isAllowedArea?.(mapId)){
        discardBurden(baby); // onLost returns the real family child safely to their basket.
        deps()?.showToast?.('The baby cannot enter this area. You leave them safely in their basket.',false);
      }
    }
    if(held && held.mapId!==mapId){
      if(held.kind==='familyBaby'||held.travels)transferBackToArea(mapId,held); // Allow farm ↔ town ↔ farmhouse without dropping the child.
      else drop();
    }
    if(backCarried&&backCarried.mapId!==mapId)transferBackToArea(mapId);
    if(backCarried)alignHeldVase(backCarried); // Reattach after avatar and area rebuilds.
    if(flight&&flight.vase.mapId!==mapId){
      const interrupted=flight;flight=null;interrupted.vase.flying=false;
      if(interrupted.vase.kind==='familyBaby'){
        // Resolve the infant's original-map landing even when the player crosses a portal mid-throw.
        interrupted.vase.group.position.copy(interrupted.origin);
        detonate(interrupted.vase,'throw-area-exit'); // Use the registered impactHandler, not the constructor option name.
      }
    }
    const perf=window.PerfProfiler; // Reuse the opt-in hitch/probe timing owner, independent of the live overlay.
    const flightTiming=perf?.begin?.('combat: burden flight and physics');
    updateShatterThrow(dt);
    updateFruitFalls(Math.min(.1,Math.max(0,Number(dt)||0)));
    updateBurdenFalls(dt); // Net/icicle payloads share the same timed tick and live collision helpers as player-thrown Burdens.
    perf?.end?.(flightTiming);
    const objectTiming=perf?.begin?.('combat: burden world objects');
    window.CratePiles?.tick?.(dt); // Wood shards and walk-over supply drops share the Burden combat frame.
    window.HronalWitchBombs?.tick?.(dt); // Spawn-time fuse and carrier-drop state share the normal Burden combat frame.
    trackCarrierDamage(); // Catches direct game.js health hits as well as Combat delegates.
    window.KeyStatues?.tick?.(dt); // Detached Key Statues are restored through their original dispenser.
    window.HangingRopes?.tick?.(dt); // Ropes carrying burdens swing and release them (js/hanging-ropes.js).
    perf?.end?.(objectTiming);
    const visualTiming=perf?.begin?.('combat: burden presentation');
    updateBursts(Math.min(.1,Math.max(0,Number(dt)||0)));
    // Held objects must track the player every rendered frame, not every 140ms.
    if(held&&!alignHeldVase(held)) {
      const p=playerPosition();
      if(p)held.group.position.set(p.x+Math.cos(p.angle)*.60,
        baseHeight(Math.floor(p.x),Math.floor(p.z))+.75,p.z+Math.sin(p.angle)*.60);
    }
    updateEmitters(Math.min(.1,Math.max(0,Number(dt)||0)),mapId,records.get(mapId)?.scene);
    perf?.end?.(visualTiming);
    elapsed+=Math.min(.2,Math.max(0,Number(dt)||0));
    if(elapsed<POLL_S)return;
    elapsed=0;
    const pollTiming=perf?.begin?.('combat: burden placement and prompts');
    loadPersistence();
    const targetScene=scene(); // Resolve lazy zone scenes at most 7 times/second, not every rendered frame.
    if(mapId!==lastArea) {
      lastArea=mapId;
      window.WorldActionInputClaims?.clearClaims?.('shattercask');
      promptClaim='';
    }
    if(targetScene)ensureArea(mapId,targetScene,grid());
    if(backCarried&&!held)setHeldRearXray(backCarried); // Restore back-render depth after an asynchronous avatar rebuild.
    if(held) {
      setHeldRearXray(held); // Recheck both rigid/skinned rear portraits after async avatar rebuilds (7 Hz).
      const p=playerPosition(),equipment=switchEquipment();
      if(aimingThrow)Object.assign(lastEquipment,equipment); // A selection change mid-aim must not drop the burden out of a held throw; absorbing it into the snapshot forgives that change permanently (it stays forgiven after the aim ends; the next change while not aiming still drops).
      else if(equipment.weapon!==lastEquipment.weapon||equipment.tool!==lastEquipment.tool||equipment.item!==lastEquipment.item)drop();
      // The held visual already follows the player at full frame rate above.
    }
    prompt();
    syncToolArchPickup();
    perf?.end?.(pollTiming);

  }
  let committedBurdenStrikeDepth=0; // Suppress duplicate bomb impulses from vegetation/trail hooks inside the same staged strike.
  function attachRuntime() {
    const combat=window.Combat;
    if(combat?.init&&!combat.init.__shattercaskMeleeSetup) {
      const original=combat.init.bind(combat);
      const wrapped=function shattercaskCombatInit(injected) {
        if(typeof injected?.damagePlayer==='function'&&!injected.damagePlayer.__backBurdenDamage){
          const originalDamage=injected.damagePlayer; // Shared Combat damage callback also notifies carried explosives.
          const wrappedDamage=function(...args){
            const player=injected.player,before=Number(player?.health);
            const result=originalDamage(...args);
            const after=Number(player?.health);
            if(Number.isFinite(before)&&Number.isFinite(after)&&after<before){
              observedCarrier=player;
              observedAttackAt=Number.isFinite(Number(player?.lastAttackReceivedAt))?Number(player.lastAttackReceivedAt):null;
              const opts=args[4]||{}; // Direct hit options win over older timestamp-based attribution.
              if(opts.source!=='afflictionTick'&&opts.attachTick!==true&&window.ResourceSystem?.isLastReceivedDirectImpact?.(player)!==false){
                const actor=opts.environmentalImpact?null:Object.hasOwn(opts,'responsibleActor')?opts.responsibleActor:Object.hasOwn(opts,'attacker')?opts.attacker:window.ResourceSystem?.getLastDirectImpactActor?.(player);
                impactBackOnCarrierHit('carrier-combat-hit',actor);
              }
            }
            return result;
          };
          wrappedDamage.__backBurdenDamage=true;
          injected.damagePlayer=wrappedDamage;
        }
        const result=original(injected);
        if(typeof injected?.clearVegetationInAttackCone==='function'
          &&!injected.clearVegetationInAttackCone.__shattercaskStrike) {
          const clear= injected.clearVegetationInAttackCone;
          const strike=function shattercaskVegetationStrike(x,y,yaw,rangePx,halfConeRad,...rest) {
            // Every real player melee strike, including ordinary swings, combos,
            // quick attacks, and charged breakers, calls this shared vegetation
            // hit pass even when there are no enemies in the cone.
            sweepMelee({actor:injected.player,yaw,rangePx,halfConeRad,
              pitch:injected.getPlayerMeleeAimPitch?.()||0,skipWitchBombs:committedBurdenStrikeDepth>0});
            return clear(x,y,yaw,rangePx,halfConeRad,...rest);
          };
          strike.__shattercaskStrike=true;
          injected.clearVegetationInAttackCone=strike;
        }
        return result;
      };
      wrapped.__shattercaskMeleeSetup=true;combat.init=wrapped;
    }
    if(combat?.update&&!combat.update.__shattercaskTick) {
      const original=combat.update.bind(combat);
      const wrapped=function shattercaskUpdate(dt){const result=original(dt);tick(dt);return result;};
      wrapped.__shattercaskTick=true;combat.update=wrapped;
    }
    if(combat?.beginStagedAction&&!combat.beginStagedAction.__shattercaskStrike) {
      const original=combat.beginStagedAction.bind(combat);
      const wrapped=function shattercaskStagedStrike(options) {
        const threat=options?.data?.meleeThreat; // Real authored combo/quick/charged attacks publish the same active hit cone.
        if(!threat||options.data?.isBandit)return original(options);
        const onStrike=options.onStrike;
        return original({...options,onStrike:function shattercaskCommittedStrike(...args){
          const actor=deps()?.player;
          const context=options.attackContext; // Prepared attack payload already contains combo/charged/flurry knockback.
          const strength=Number.isFinite(context?.knockbackPxS)?context.knockbackPxS*(context.modifiers?.knockback??1)*(threat.burdenKnockbackMultiplier??1):undefined;
          if(actor)sweepMelee({actor,rangePx:threat.rangePx,halfConeRad:threat.halfConeRad,
            yaw:threat.yaw??actor.angle,pitch:deps()?.getPlayerMeleeAimPitch?.()||0,knockbackPxS:strength});
          committedBurdenStrikeDepth++;
          try{return onStrike?.(...args);}finally{committedBurdenStrikeDepth--;}
        }});
      };
      wrapped.__shattercaskStrike=true;combat.beginStagedAction=wrapped;
    }
    if(combat?.spawnMeleeTrail&&!combat.spawnMeleeTrail.__shattercaskStrike) {
      const original=combat.spawnMeleeTrail.bind(combat);
      const wrapped=function shattercaskStrike(opts){const result=original(opts);if(!opts?.showOnly)sweepMelee(committedBurdenStrikeDepth?{...opts,skipWitchBombs:true}:opts);return result;};
      wrapped.__shattercaskStrike=true;combat.spawnMeleeTrail=wrapped;
    }
    const spawner=window.DevSpawner;
    if(spawner?.init&&!spawner.init.__shattercaskLoot) {
      const original=spawner.init.bind(spawner);
      const wrapped=function shattercaskSpawnerInit(injected){audioDeps=injected;return original(injected);};
      wrapped.__shattercaskLoot=true;spawner.init=wrapped;
    }
  }
  if(typeof window.addEventListener==='function') {
    const throwPointers=new Map(); // Drag origins only; the router owns the physical lifetime.
    const actionButton=event=>event.target?.closest?.('button')?.id||'';
    // Native action-arch buttons are also targeted by desktop synthetic input
    // and controller bridges. Capture them before ordinary held-item handlers.
    window.addEventListener('pointerdown',event=>{
      if(!held)return;
      const id=actionButton(event);
      if(id!=='btnAction1'&&id!=='btnAction2')return;
      event.preventDefault?.();event.stopImmediatePropagation?.();
      const router=window.GameplayInputRouter,source='shattercask-pointer:'+event.pointerId;
      const actionId=id==='btnAction2'?'action2':'action1';
      prompt(); // Ensure the held burden's claims are current even between simulation ticks.
      router.routePhysical(actionId,'press',{source,event},(action,phase,detail)=>{
        if(phase==='press'&&action==='action1')throwPointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
        if(phase!=='press')throwPointers.delete(event.pointerId);
        const handled=router.route(action,phase,detail);
        if(!handled)throwPointers.delete(event.pointerId);
        return handled;
      });
    },true);
    window.addEventListener('pointermove',event=>{
      const origin=throwPointers.get(event.pointerId);
      if(!origin)return;
      pointThrowFromDrag(event.clientX-origin.x,event.clientY-origin.y);
      event.preventDefault?.();event.stopImmediatePropagation?.();
    },true);
    const finishPointer=(event,phase)=>{
      if(!window.GameplayInputRouter.routePhysical(null,phase,{source:'shattercask-pointer:'+event.pointerId,event}))return;
      event.preventDefault?.();event.stopImmediatePropagation?.();
    };
    window.addEventListener('pointerup',event=>finishPointer(event,'release'),true);
    window.addEventListener('pointercancel',event=>finishPointer(event,'cancel'),true);
    // Tool Select pickup is handled by game.js's existing semantic action path.
    window.addEventListener('blur',()=>{throwPointers.clear();cancelShatterAim();});
    window.addEventListener('pointerdown',event=>{
      if(!held||aimingThrow)return; // Mid-aim (arch/second pointer) an equipment tap must not drop the burden out of a held throw, matching the equipment poll.
      const id=event.target?.closest?.('button')?.id||'';
      // Do not intercept existing Tool Select or native carried-action buttons;
      // equipment changes elsewhere can still release the carried vase.
      if(id==='toolBtn'||id==='btnAction1'||id==='btnAction2')return;
      if(/(?:weapon|tool|item|dequip|swap)/i.test(id))drop();
    },true);
  }
  // Tool Select pickup is processed by game.js's canonical controller
  // dispatcher, while ControllerSelectionUI suppresses the entire held
  // selector gesture. A separate frame subscriber here would race that
  // dispatcher and accidentally recall equipment after pickup.
  // Burdens as Targetables (js/targetables.js). The registry reads our records on demand, so burdens
  // are not tracked twice. Capabilities are derived from live burden state; 'lungeStop' is opt-in
  // (burden.lungeStop === true), hanging non-fruit burdens or loose Witch-bombs, so a strike cannot overshoot them.
  const TARGETABLE_EXPLOSIVE_KINDS=new Set(['shattercask','hronalWitchBomb','tothalWitchBomb','kanthicWitchBomb']);
  const targetableEntries=new WeakMap(),targetableCenter=THREE.Vector3&&new THREE.Vector3();
  function targetableFor(burden) {
    let entry=targetableEntries.get(burden);
    if(entry)return entry;
    entry={
      id:burden.id,scope:burden.mapId,owner:burden,_actor:null,
      position:()=>({x:burden.col+.5,z:burden.row+.5}),
      hasCap:cap=>cap==='burden'||(cap==='hangable'&&!!burden.hanging)||(cap==='explosive'&&TARGETABLE_EXPLOSIVE_KINDS.has(burden.kind))||(cap==='lungeStop'&&(!burden.flying&&(burden.lungeStop===true||(burden.hanging&&burden.kind!=='soursap')||(!burden.plinthAttached&&window.HronalWitchBombs?.isWitchBombKind?.(burden.kind))))),
      hitbox:()=>{
        if(burden===backCarried)return null; // Invalidate even previously cached Targetables wrappers while stowed.
        const box=worldHitbox(burden)||(burden.meshBounds&&!burden.meshBounds.isEmpty()?burden.meshBounds:null);
        if(!box||!targetableCenter)return null;
        box.getCenter(targetableCenter);
        return {box,center:targetableCenter};
      },
      toActor(){return this._actor||(this._actor=window.Targetables.makeActor(this));},
    };
    targetableEntries.set(burden,entry);
    return entry;
  }
  window.Targetables?.addSource?.('shattercasks',scope=>{
    const out=[];
    for(const burden of records.get(String(scope))?.vases?.values()||[]){
      if(!burden||burden.exploded||burden.invulnerable||burden.carried||!burden.group?.parent)continue; // Babies are not combat targets.
      out.push(targetableFor(burden));
    }
    return out;
  });

  window.Shattercasks=Object.freeze({
    init,releaseZone,RADIUS,FRUIT_RADIUS,Burden,registerFruit,rebindFruitBranch,pickUpFruit,discardFruit,releaseFruitFromTree,
    backCarriedInfo,backCarrierPosition,
    hasBackBurden:()=>!!backCarried&&!backCarried.exploded, // Allocation-free per-frame form of backCarriedInfo.
    stowOnBack,takeFromBack,restorePlayerCarry,impactBackOnCarrierHit,transferCarriedBurdenToArea,rebindRegisteredBurden,isRegisteredBurden,
    spawn:ensureArea,spawnRandomInDevArena,pickUp,drop,interact,toolArchAction,toolArchTap,actionButtons,
    claimFromPlayer,handToCarrier,setDownAt,isPlayerCarried,isCarriedGroup,
    tradeCargoSpeedMultiplier,heldBurdenInfo,placeHeldBurdenOnSurface,retrievePlacedBurden,unloadPlacedBurden,
    prepareWagonBurden,commitWagonBurden,snapshotWagonBurden,restoreWagonBurden,suspendWagonBurden,rehomeWagonBurden,
    // The player's held/stowed Burden meshes and the rear-portrait passes that sandwich them.
    // The actor-depth sorter ranks these WITH the carrier so their renderOrder stays meaningful
    // (otherwise every portrait sorts at order 2 and a stowed Burden at 2.15 paints over the front face).
    // Shared carry pose for non-player carriers (FamilyBabyBurdens.spouseCarry): same math as the player.
    solveCarryMount,carrierPosteriorLocal,mountCarryOnPortrait,
    withHeldBabyDepth,
    refreshFamilyCarryRendering:burden=>{if(burden&&(held===burden||backCarried===burden))setHeldRearXray(burden);}, // Immediate proxy rebuild reconciliation, not a render-loop scan.
    isHeldBabySortMesh:mesh=>heldRenderOrders.get(mesh)?.mode==='heldBaby'||heldBabyLimbs.has(mesh), // Only the live hand slot.
    isStowedSortMesh:mesh=>stowedDepthMeshes.has(mesh)||heldRenderOrders.get(mesh)?.mode==='stowed',
    stowedDepthParts:()=>stowedDepthMeshes.values(),
    carrierSortMeshes:()=>[...heldRenderOrders.keys(),...heldBabyLimbs,...[...skinnedRearOverlays.values()].map(record=>record.overlay),...rearHeadwearXray.keys()],
    registerHangingBurden,registerBurden:registerHangingBurden,createHangingBurden,createHangingShattercask,releaseBurdenDownward,releaseBurdenWithVelocity,detachHeldBurden,refreshBurdenBounds,discardBurden,registerBurdenFactory,registerBurdenImpactHandler,
    getBurden:(id,mapId=area())=>records.get(String(mapId))?.vases.get(String(id))||null,
    activeBurdenRecords:(mapId=area())=>[...(records.get(String(mapId))?.vases.values()||[])],
    applyBlast,blastOwnPlayer,showBlast,blastFromFlask,triggerBurdenBlastAt,grantBurdenLoot:grantLoot,
    contextButtons,collectAimedPile,promptButtons,RUBBLE_YIELD,
    startShatterAim,releaseShatterAim,cancelShatterAim,detonate,heldHandTarget,
    projectileHit,hitProjectile,senseTargets,sweepMelee,tick,attachRuntime,
    debugSnapshot:()=>({lastEvent,lastBlastAttribution,latestChange:'Personal trade cargo halves movement per occupied slot.',tradeCargoSpeedMultiplier:tradeCargoSpeedMultiplier(),backCarryMount:backCarried?{parent:backCarried.group?.parent?.name||backCarried.group?.parent?.type||null,portraitAttached:backCarried.kind==='familyBaby'?false:!!backCarryPortrait(backCarryRoot())&&backCarried.group?.parent===backCarryPortrait(backCarryRoot()),rootFallback:backCarried.kind==='familyBaby'?false:backCarried.group?.parent===backCarryRoot(),bodyAttached:backCarried.kind==='familyBaby'&&backCarried.group?.parent===backCarryRoot(),frame:backCarried.kind==='familyBaby'?'carrier-posterior':'portrait-facing',collision:'carrier-hitbox'}:null,crates:window.CratePiles?.debugSnapshot?.()||null,backCarried:backCarriedInfo(),fruitCarryProfile:fruitCarryTemplate===FRUIT_CARRY_FALLBACK?'fallback':'authored',area:area(),held:held?.id||null,heldBabyDepth:{active:held?.kind==='familyBaby',rearView:lastHeldBabyRearView,limbs:heldBabyLimbs.size,renderOrder:held?.kind==='familyBaby'?CARRIED_VESSEL_RENDER_ORDER:null},heldBabyMount:held?.kind==='familyBaby'?{carrierPosteriorY:window.PlayerBodyTransformComposer?.getPosteriorY?.(),bodyHeight:carryDeps()?.playerMesh?.userData?.portraitModelHeight,position:held.group?.position?.toArray?.()||null,anchor:held.data?.carryable?.billboardAnchor}:null,emittingVases:[...allActive().values()].filter(v=>v.emitters?.length).length,
      vases:[...allActive().values()].map(v=>({id:v.id,kind:v.kind,col:v.col,row:v.row,carried:v.carried,hanging:!!v.hanging,flying:!!v.flying,plinthAttached:!!v.plinthAttached,hangingMechanismId:v.hangingMechanismId||null,flameBubbleColors:v.flameBubbleColors||null})),
      fruitFalls:[...fallingFruits.values()].map(f=>({id:f.fruit.id,y:f.fruit.group.position.y,cause:f.cause})),
      downwardBurdenFalls:[...downwardFalls.values()].map(f=>({id:f.burden.id,y:f.burden.group.position.y,velocity:+f.velocity.toFixed(2),cause:f.cause})),
      savedLooseFruit:[...(looseFruitHistory.get(area())?.keys()||[])],
      rubble:[...(records.get(area())?.piles.values()||[])].map(p=>({id:p.id,col:p.col,row:p.row})),
      effects:burstEffects.length,loadedWorld:storeIdentity,devArenaSpawnPending,
      rearPortraitXray:{rigidPlanes:backXray.size,frontOverlays:frontXray.size,skinnedBackOnlyPasses:skinnedRearOverlays.size,
        rearHeadwearOverlays:rearHeadwearXray.size,
        heldPartsWithoutDepthWrite:[...heldRenderOrders.keys()].filter(mesh=>(Array.isArray(mesh.material)?mesh.material:[mesh.material]).some(material=>material?.depthWrite===false)).length,
        solidShattercaskHands:!!held&&!usesCarrierXray(held),
        solidShattercaskBack:!!backCarried&&!usesCarrierXray(backCarried),
        stowedParts:[...heldRenderOrders.keys()].filter(mesh=>mesh.renderOrder===STOWED_BURDEN_RENDER_ORDER).length,
        heldPartsInWeaponReplay:[...heldRenderOrders.keys()].filter(mesh=>mesh.userData?.hobunjiHeldObjectPlane===true).length,
        skinnedNames:[...skinnedRearOverlays.keys()].map(mesh=>mesh.name)},
      performance:{ruinSnapshotReads,campPlacementSearches,campPlacementSkips,textureBatchesCreated,lastPilePickupMs,pileSaveQueued,
        burstPoolHits,burstPoolMisses,pooledPotteryBursts:burstPool.pottery.length,pooledFruitBursts:burstPool.fruit.length,
        activeBursts:burstEffects.length,explosionBatchDepth,blastPersistenceWrites,blastRubbleRebuilds,
        meshRaycastQueries,meshRaycastBroadphaseRejects,meshRaycastTriangleQueries,
        activePileDrawCalls:records.get(area())?.pileVisuals.size||0,
        activeDebrisInstances:[...(records.get(area())?.pileVisuals.values()||[])].reduce((sum,state)=>sum+state.mesh.count,0),
        cachedPlacementAreas:placementCache.size},
      throwPreview:{visible:!!throwRing?.visible,spherical:throwRing?.name==='throw_reticle_spherical_preview',radius:throwRing?.userData?.radius??RADIUS,terrainProjected:!!throwRing?.userData.environmentGroundProjection,blackOutline:!!throwRing?.userData?.throwCoverOutline},
      throwAim:aimingThrow?{phase:aimingThrow.phase,target:aimingThrow.target,manual:!!aimingThrow.manualTarget,
        heading:throwHeading(),sharedPose:aimingThrow.sharedPose,socketMissing:!!aimingThrow.socketMissing,coverBlocked:!!aimingThrow.coverBlocked,coverKind:aimingThrow.coverKind||null}:null,
      throwFlight:flight?{origin:{x:flight.origin.x,y:flight.origin.y,z:flight.origin.z},target:flight.target,
        progress:flight.t/flight.duration,distance:flight.distanceTiles}:null,
      interactionClaim:window.WorldActionInputClaims?.claimFor?.('interact')?.ownerId||null}),
  });
  attachRuntime();
})();
