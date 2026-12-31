// Simple, low-state puzzle/hazard runtime for the dev Random Test Ruin.
// V50 owns only the room graph + the proven projectile glyph activators. This
// module layers independent traversal/hazards on top so a broken puzzle can
// never strand the player behind a required mechanism.
(() => {
  'use strict';

  const RopeCore = window.RopeCore; // Rope swing/release arithmetic lives once in js/rope-core.js; this runtime keeps the player, collision, meshes and input.
  if (!RopeCore) { console.warn('[Random Test Ruin] RopeCore did not load; rope traversal is unavailable.'); return; }
  const MAP_ID = 'map_i_dev_random_ruin';
  const SCOPE = 'dev-random-ruin-simple-puzzles';
  const PAD = 2;
  const GRID_REVEAL_MS = 3600;
  const SARCOPHAGUS_WAKE_RADIUS = 4; // Distance in tiles from an individual wall coffin that wakes its skeleton in standalone encounters.
  const SARCOPHAGUS_WAKE_VERTICAL_GAP = 1.4; // Limits proximity to the same dungeon level so stacked rooms cannot wake one another.
  const GRID_BURNING = 24;
  const GRID_RETRIGGER_MS = 900;
  const PLATE_IDLE_COLOR = 0x9b8763; // Sandstone plates read as a distinct trap floor instead of blending into the grey flagstones.
  const PLATE_SAFE_REVEAL_COLOR = 0x7dff6a;
  const PLATE_UNSAFE_REVEAL_COLOR = 0xc2412c;
  const PLATE_PROVEN_COLOR = 0x5fae58; // Safe plates the player has already stood on stay marked, so the path is remembered after the reveal fades.
  const PLATE_SCORCHED_COLOR = 0x5a2a1e; // Wrong plates stay scorched after they fire.
  const PLATE_FIRING_COLOR = 0xff5b2b;
  const ROPE_DESTINATION_RISE = .78; // Keeps ordinary rope landings clearly above the 0.42u ruin step limit so the rope is visibly required.
  const ROPE_GRAB_ABOVE_LAUNCH = .86; // Places the idle grip at reachable head/hand height over the launch platform instead of inheriting the destination height.
  const AMBIENT_LIFT_SIZE = 2.2;
  const cfg = (path, fallback) => window.DevRandomRuinConfig?.get?.(path, fallback) ?? fallback; // docs/config/random-ruin/ruin-config.json // Standalone pit lift footprint; the rest of the pit floor stays open for its chest.
  const COMPOUND_ELEVATOR_TOP_RISE = .88; // Balcony→rope→elevator compositions begin as a visibly elevated landing before the glyph starts the descent cycle.
  const GRID_WALL_CLEARANCE = 0.52; // Used by safe-path grids so every plate center clears the ruin player's 0.28u collision radius plus the authored wall thickness.
  const CANOPY_MIN_HEADROOM = 1.6; // Clear height required under a canopy slab anywhere it overhangs.
  const ROPE_FALL_BURNING = 14;
  const ROPE_GRAB_RADIUS = RopeCore.GRAB_RADIUS;
  const ROPE_BODY_RADIUS = RopeCore.BODY_RADIUS; // Gives the traversal rope real world-space thickness instead of a screen-space one-pixel THREE.Line.
  const ROPE_COLLISION_RADIUS = RopeCore.COLLISION_RADIUS; // Player-sized horizontal clearance used to validate and sweep every rope arc/flight segment against normal interior solids.
  const ROPE_ROUTE_SAMPLES = 28; // Samples the full authored pendulum arc before accepting a generated route through the room.
  const ROPE_GRAVITY = RopeCore.GRAVITY;
  const ROPE_BODY_SAMPLE_OFFSETS = Object.freeze([.15, .75, 1.3]); // Feet, waist and head heights of a rope rider above its datum.
  const ROPE_MIN_LENGTH = RopeCore.MIN_LENGTH;
  const ROPE_PUMP = RopeCore.PUMP; // Pumping only adds swing in the direction of travel, so building height takes a few back-and-forth swings instead of one held push.
  const ROPE_MAX_ANGLE = RopeCore.MAX_ANGLE;
  const ROPE_AIR_CATCH_RADIUS = RopeCore.AIR_CATCH_RADIUS; // A flying player within this of another rope's lower length catches it (rope-to-rope traversal).
  const PLATFORM_SIDE_CLEARANCE = .2; // Flight below a rope platform's top by more than this hits its side instead of passing through it.
  const CHECKPOINT_INVULN_MS = 1200;
  const KURRAYA_NOTE_URL = 'assets/audio/music/instruments/sfx_kurraya_pluck.m4a'; // Shared authored pluck used by modular musical pressure plates until a dedicated ruin-note sample exists.
  const CHORD_PLATE_IDLE_COLOR = 0x3f7a78;
  const CHORD_PLATE_PLAYED_COLOR = 0x8ff3ea;
  const CHORD_PLATE_SOLVED_COLOR = 0xffd66a;
  const CHORD_PITCHES = Object.freeze([1, 1.259921, 1.498307, 1.887749]); // Legacy sample pitches remain available to external composer-kit clients; the new melody trigger uses KurrayaPuzzle's five scale pitches.

  const DS = window.DynamicSurfaces;
  const GridTileAccessors = window.GridTileAccessors;
  const DevSpawner = window.DevSpawner;
  if (!DS || !GridTileAccessors || !DevSpawner || !window.THREE) return;

  let deps = null;
  let state = null;
  let lastFrameMs = performance.now();
  const composers = []; // External puzzle composers (e.g. js/dev-random-ruin-rope-rewards.js) built from this runtime's kit of primitives.
  let lastBadgeAt = -Infinity; // Throttles the mobile diagnostic DOM write; the simple runtime otherwise touched layout every rendered frame.
  // Badge segments are deduplicated by DevRandomRuin.setDebugBadgePart rather than stale full-text caches.
  const sharedPrimitiveGeometry = new Map(); // Reuses immutable simple-puzzle primitives across plates, posts, coffins, emitters, and doors instead of allocating identical BufferGeometry repeatedly.
  const plateInstanceDummy = new THREE.Object3D(); // Reused to write pressure-plate instance transforms without allocating one Object3D per cell/frame.
  const plateInstanceColor = new THREE.Color(); // Reused to write per-instance pressure-plate state colors.
  const ropeAxis = new THREE.Vector3(0,1,0); // Canonical cylinder axis used to rotate the thick rope mesh between anchor and bob.
  const ropeDirection = new THREE.Vector3(); // Scratch vector reused while updating thick rope orientation.
  const ropeMidpoint = new THREE.Vector3(); // Scratch vector reused while centering the rope cylinder between its endpoints.

  function sharedPrimitive(key, factory) {
    let geometry = sharedPrimitiveGeometry.get(key);
    if (geometry) return geometry;
    geometry = factory();
    geometry.userData = Object.assign({}, geometry.userData, { devRuinSharedPrimitive:true });
    sharedPrimitiveGeometry.set(key, geometry);
    return geometry;
  }

  function sharedBoxGeometry(width, height, depth) {
    const key = ['box', width, height, depth].join(':');
    return sharedPrimitive(key, () => new THREE.BoxGeometry(width, height, depth));
  }

  function sharedCylinderGeometry(radiusTop, radiusBottom, height, segments) {
    const key = ['cylinder', radiusTop, radiusBottom, height, segments].join(':');
    return sharedPrimitive(key, () => new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments));
  }

  function sharedSphereGeometry(radius, widthSegments, heightSegments) {
    const key = ['sphere', radius, widthSegments, heightSegments].join(':');
    return sharedPrimitive(key, () => new THREE.SphereGeometry(radius, widthSegments, heightSegments));
  }

  function disposeOwnedGeometry(geometry) {
    if (!geometry?.userData?.devRuinSharedPrimitive) geometry?.dispose?.();
  }

  const nativeDevInit = DevSpawner.init;
  DevSpawner.init = function (injectedDeps) {
    deps = injectedDeps;
    return nativeDevInit.call(this, injectedDeps);
  };

  function currentArea() {
    return deps?.getCurrentArea?.() || GridTileAccessors.getCurrentArea?.() || null;
  }

  function inRuin() {
    return currentArea() === MAP_ID;
  }

  function clonePoint(point) {
    return point ? { x:Number(point.x) || 0, y:Number(point.y) || 0, z:Number(point.z) || 0 } : null;
  }

  function playerWorld() {
    if (!deps?.player || !deps?.TILE) return null;
    return {
      x:(Number(deps.player.x) || 0) / deps.TILE,
      z:(Number(deps.player.y) || 0) / deps.TILE,
      y:Number(deps.playerMesh?.position?.y) || 0,
    };
  }

  function setPlayerWorld(point, setHeight = true, grounded = false) {
    if (!point || !deps?.player || !deps?.TILE) return false;
    if (setHeight && typeof window.DevRandomRuin?.setPlayerWorldPoint === 'function') {
      return window.DevRandomRuin.setPlayerWorldPoint(point, { snapCamera:false, grounded });
    }
    deps.player.x = point.x * deps.TILE;
    deps.player.y = point.z * deps.TILE;
    deps.player.vx = 0;
    deps.player.vy = 0;
    if (setHeight && deps.playerMesh?.position) {
      deps.playerMesh.position.x = point.x;
      deps.playerMesh.position.z = point.z;
      deps.playerMesh.position.y = Number(point.y) || 0;
    }
    return true;
  }

  function worldCellSize(meta) {
    return (Number(meta?.cellSize) || 0.5) * 2;
  }

  function cellWorld(meta, col, row) {
    const cs = worldCellSize(meta);
    return { x:PAD + (Number(col) + 0.5) * cs, z:PAD + (Number(row) + 0.5) * cs };
  }

  function roomBounds(meta, room) {
    const cs = worldCellSize(meta);
    return {
      minX:PAD + Number(room.col) * cs,
      maxX:PAD + (Number(room.col) + Number(room.w)) * cs,
      minZ:PAD + Number(room.row) * cs,
      maxZ:PAD + (Number(room.row) + Number(room.h)) * cs,
    };
  }

  function doorwayWorld(meta, door, index) {
    const cs = worldCellSize(meta);
    const axis = door.axis === 'z' ? 'z' : 'x';
    const point = axis === 'x'
      ? { x:PAD + Number(door.boundary) * cs, z:PAD + Number(door.center) * cs }
      : { x:PAD + Number(door.center) * cs, z:PAD + Number(door.boundary) * cs };
    return {
      id:'doorway-' + index + '-' + String(door.from || '?') + '-' + String(door.to || '?'),
      axis,
      x:point.x,
      z:point.z,
      width:Math.max(cs, Number(door.widthCells || 1) * cs),
      from:door.from || null,
      to:door.to || null,
    };
  }

  function sampleSupport(x, z, maxY = 10) {
    return DS.sampleSupport?.(x, z, { minY:-6, maxY, pad:.02 }) || null;
  }

  // True when the lava strip would lie on open ruin floor. A moving dais,
  // bridge or other raised surface over the strip hides the lava entirely and
  // makes the rope look pointless (seen on seed 12345: rope over the core dais).
  function hazardAreaIsOpenFloor(cx, cz, hazardY, length, width, axis) {
    for (let i = -2; i <= 2; i++) for (let j = -1; j <= 1; j++) {
      const along = i / 2 * length * .42, cross = j * width * .42;
      const x = cx + (axis === 'x' ? along : cross), z = cz + (axis === 'x' ? cross : along);
      const support = sampleSupport(x, z);
      if (!support || !/^devruin-floor-/.test(String(support.id || ''))) return false;
      if (Number(support.y) > hazardY + .15) return false;
      if (window.DevRandomRuinTileOccupancy?.solidAt?.(x, z, 0)) return false; // A pillar standing in the lava reads as a bug, not a hazard.
    }
    return true;
  }

  function supportPoint(x, z, fallbackY = 0) {
    const support = sampleSupport(x, z);
    return { x, z, y:Number(support?.y ?? fallbackY) };
  }

  // y (the hanging/flying player's feet) makes the test height-aware: props
  // entirely below or above the player's body span no longer veto a rope arc,
  // so a rope can swing over a low obelisk in a pit. Walls/doors (tile
  // sources) block at every height.
  function ropeBlockedAt(x,z,radius=ROPE_COLLISION_RADIUS,y=null) {
    const occupancy=window.DevRandomRuinTileOccupancy;
    if(!Number.isFinite(Number(y)))return occupancy?.blocksAt?.(x,z,radius)===true; // Same occupancy is stamped into the ordinary map_i_* grid, so rope traversal cannot bypass walls/pillars/closed doors that walking and knockback respect.
    for(const offset of ROPE_BODY_SAMPLE_OFFSETS)if(occupancy?.blocksAt?.(x,z,radius,{worldY:Number(y)+offset})===true)return true;
    return false;
  }

  function sweptRopePoint(from,to,radius=ROPE_COLLISION_RADIUS,motion=null) {
    const dx=Number(to.x)-Number(from.x),dz=Number(to.z)-Number(from.z),distance=Math.hypot(dx,dz);
    const steps=Math.max(1,Math.ceil(distance/.18));
    let last={x:Number(from.x),y:Number(from.y),z:Number(from.z)};
    const shaftMotion=motion ? motion.shaftRopeId : state?.activeRope?.shaftRopeId||state?.flight?.shaftRopeId; // Shaft ropes sweep the same solid voxels as other player movement.
    const layeredMotion=motion ? motion.externalRopeChain||motion.layerRopeChain : state?.activeRope?.externalRopeChain||state?.flight?.layerRopeChain; // Layered wing ropes also sweep across narrow progression gates.
    const ruin=window.DevRandomRuin; // Voxel collision authority for both layered routes.
    for(let step=1;step<=steps;step++){
      const t=step/steps;
      const point={x:Number(from.x)+dx*t,y:Number(from.y)+(Number(to.y)-Number(from.y))*t,z:Number(from.z)+dz*t};
      // Ordinary V50 occupancy is one 2D slice. A rope traveller in a
      // stacked wing must also respect this floor's real SOLID voxel gates,
      // or ballistic release could bypass an unsolved challenge while
      // reconcilePlayer deliberately yields movement ownership to the rope.
      const shaftHit=layeredMotion?ruin?.shaftSegmentHit?.(
        {x:last.x,y:last.y+.8,z:last.z},{x:point.x,y:point.y+.8,z:point.z},
        radius,(start,end,hitbox,hitRadius)=>segmentBoxInterval(start,end,hitbox.box,hitRadius)):null;
      if(ropeBlockedAt(point.x,point.z,radius,point.y)||shaftHit!=null
        ||(shaftMotion&&ruin?.shaftBodyBlocksAtFeet?.(point.x,point.z,radius,point.y)))return{blocked:true,last,point};
      last=point;
    }
    return{blocked:false,last:to,point:null};
  }

  function seededRng(seed) {
    let value = (Number(seed) >>> 0) || 0x6d2b79f5;
    return () => {
      value += 0x6d2b79f5;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(array, rng) {
    const out = array.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function makeBasic(color, options = {}) {
    return new THREE.MeshBasicMaterial({
      color,
      transparent:options.transparent === true,
      opacity:Number.isFinite(Number(options.opacity)) ? Number(options.opacity) : 1,
      side:options.side ?? THREE.DoubleSide,
      depthWrite:options.depthWrite !== false,
    });
  }

  function naturalizeStone(mesh) {
    if (mesh?.isMesh && typeof window.ProceduralFurniture?.makePartMaterial === 'function') { // PNG stone does not depend on the unrelated natural-surface loader.
      mesh.material = window.ProceduralFurniture.makePartMaterial({ materialTexture:'carved_smooth.png', materialLighting:'unlit', materialFillMode:'never', color:'#7a746b' });
      window.HobunjiSurfaceStretchUV?.mapMesh?.(mesh, { label:'ruin-stone', maxPatchWorldSize:6 });
      mesh.userData.devRandomRuinDenMaterial = true;
      mesh.userData.devRandomRuinSimpleStone = true;
    }
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
  }

  let modularProjectileHookInstalled=false; // One wrapper handles every reusable canopy/glyph module without each puzzle installing its own ranged-weapon seam.
  let modularProjectileUpdateDepth=0; // Restricts modular segment tests to real ranged-projectile updates, matching the existing ruin glyph hook's authority.

  function segmentBoxInterval(start,end,rawBox,radius=0) {
    if(!rawBox)return null;
    const padding=Math.max(0,Number(radius)||0); // Voxel hitboxes are plain {min,max}; Three.Box3 projectile targets use the same arithmetic.
    let enter=0,exit=1;
    for(const axis of ['x','y','z']){
      const delta=end[axis]-start[axis],min=rawBox.min[axis]-padding,max=rawBox.max[axis]+padding;
      if(Math.abs(delta)<1e-9){if(start[axis]<min||start[axis]>max)return null;continue;}
      let a=(min-start[axis])/delta,b=(max-start[axis])/delta;if(a>b)[a,b]=[b,a];
      enter=Math.max(enter,a);exit=Math.min(exit,b);if(enter>exit)return null;
    }
    return exit>=0&&enter<=1?{enter:Math.max(0,Math.min(1,enter)),exit:Math.max(0,Math.min(1,exit))}:null;
  }

  function modularProjectileHit(start,end,radius) {
    if(!state||!inRuin())return null;
    let nearest=null;
    const consider=(object,kind,record)=>{
      if(!object?.visible)return;
      object.updateWorldMatrix?.(true,true);
      const box=new THREE.Box3().setFromObject(object);
      if(box.isEmpty())return;
      const interval=segmentBoxInterval(start,end,box,Math.max(.02,Number(radius)||0));
      if(!interval||(nearest&&interval.enter>=nearest.t))return;
      nearest={t:interval.enter,object,kind,record};
    };
    for(const canopy of state.canopies)consider(canopy.slab,'canopy',canopy);
    for(const glyph of state.ceilingGlyphs)if(!glyph.active)consider(glyph.hitMesh||glyph.mesh,'glyph',glyph); // Aim at the decaled block, not its ceiling sconce.
    for(const target of state.projectileTargets)if(!target.active&&target.hittable?.()!==false)consider(target.hitMesh||target.object,'target',target); // Rail support hardware is not an oversized projectile hitbox.
    return nearest;
  }

  function activateCeilingGlyph(glyph) {
    if(!glyph||glyph.active)return false;
    glyph.active=true;glyph.hitCount++;
    playStoneUnlockKchunk();
    glyph.visual?.setActive(true); // All four decaled block faces turn green together.
    deps?.showToast?.(glyph.message,true);
    try{glyph.onActivate?.(glyph);}catch(error){console.warn('[Random Test Ruin] ceiling glyph activation failed',error);}
    return true;
  }

  function installModularProjectileHook() {
    if(modularProjectileHookInstalled)return true;
    const ranged=window.RangedWeapons,cover=window.NearbyVolumeCollision;
    if(!ranged?.update||!cover?.segmentHit)return false;
    const nativeUpdate=ranged.update,nativeSegmentHit=cover.segmentHit;
    ranged.update=function(...args){
      modularProjectileUpdateDepth++;
      try{return nativeUpdate.apply(this,args);}finally{modularProjectileUpdateDepth--;}
    };
    cover.segmentHit=function(start,end,radiusWorld=0){
      const ordinary=nativeSegmentHit.call(this,start,end,radiusWorld);
      if(modularProjectileUpdateDepth<=0||!state||!inRuin())return ordinary;
      const modular=modularProjectileHit(start,end,radiusWorld);
      if(!modular||(ordinary&&Number.isFinite(Number(ordinary.t))&&Number(ordinary.t)<=modular.t))return ordinary;
      return {
        t:modular.t,
        distanceWorld:start.distanceTo?.(end)*modular.t||0,
        object:modular.object,
        kind:modular.kind==='glyph'?'ruinModularGlyph':modular.kind==='target'?'ruinProjectileTarget':'ruinStoneCanopy',
        key:modular.record?.id||null,
        onImpact:modular.record?()=>{
          if(modular.kind==='glyph')activateCeilingGlyph(modular.record);
          else{
            try{modular.record.onHit?.(modular.record);}
            catch(error){console.warn('[Random Test Ruin] projectile target hit failed',error);}
          }
        }:null, // Combat invokes this only if the target wins the sweep against physical cover.
        point:start.clone?.().lerp?start.clone().lerp(end,modular.t):null,
      };
    };
    modularProjectileHookInstalled=true;
    return true;
  }

  function recordModulePlacement(type, slotKind, slotId, extra = {}) {
    if(!state)return null;
    const record={type,slotKind,slotId:String(slotId||''),...extra}; // Runtime diagnostics use these records to prove compound puzzles are assembled from reusable pieces rather than one bespoke scene.
    state.modulePlacements.push(record);
    return record;
  }

  function playKurrayaPlateNote(index, tuning) {
    const midi=window.KurrayaPuzzle?.pitchFor?.(index,tuning); // The bronze plate uses the same currently selected scale as the eight-note puzzle instrument.
    if (!Number.isFinite(midi)) return;
    window.AudioSystem?.playObjectSfx?.({url:KURRAYA_NOTE_URL,volume:.58,pitchVarianceMul:0},1,Math.pow(2,(midi-72)/12));
  }

  function playStoneUnlockKchunk() {
    (window.RuinInteractionAudio?.puzzleComplete?.()||window.AudioSystem?.playObjectSfxKey?.('puzzleComplete'));
  }

  function disposeObject(root) {
    if (!root) return;
    const geometries = new Set(), materials = new Set();
    root.traverse?.(object => {
      if (object.geometry) geometries.add(object.geometry);
      const list = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
      for (const material of list) materials.add(material);
    });
    root.parent?.remove?.(root);
    // NaturalSurfaceMaterials can reuse cached carved_smooth textures across the
    // ruin. Dispose our material wrappers/geometry only; never dispose shared maps.
    for (const material of materials) material.dispose?.();
    for (const geometry of geometries) disposeOwnedGeometry(geometry);
  }

  function restoreRopeEquipment() {
    const snapshot=state?.ropeHeldToolSnapshot||null; // Exact drawn weapon/tool + action captured when the rope took movement/input ownership.
    if(!snapshot)return false;
    state.ropeHeldToolSnapshot=null;
    const restored=deps?.restoreHeldToolSnapshot?.(snapshot) === true;
    if(restored)state.ropeEquipmentRestoreCount++;
    return restored;
  }

  function holsterRopeEquipment() {
    if(!state||state.ropeHeldToolSnapshot||deps?.getHeldMode?.()!=='tool')return false;
    const snapshot={tool:deps.getActiveTool?.()||null,action:deps.getActiveAction?.()||'none'};
    if(!snapshot.tool||typeof deps?.putAwayHeldEquipment!=='function')return false;
    state.ropeHeldToolSnapshot=snapshot;
    deps.putAwayHeldEquipment({silent:true}); // Prevents attack buttons/input from competing with rope prompts while the player is hanging.
    state.ropeEquipmentHolsterCount++;
    return true;
  }

  function disposeSpawnedMinion(entity) {
    if(!entity)return;
    deps?.hostileObjects?.delete?.(entity);
    if (window.CreaturePresentationDisposal?.release(entity)) return;
    entity.avatarRef?.group?.parent?.remove?.(entity.avatarRef.group);
    entity.groundShadow?.parent?.remove?.(entity.groundShadow);
    entity._banditToolHolder?.parent?.remove?.(entity._banditToolHolder);
    entity._banditRangedToolHolder?.parent?.remove?.(entity._banditRangedToolHolder);
    entity.avatarRef?.dispose?.();
  }

  function clearState() {
    if (!state) return;
    if (deps?.player?._freeJump && deps.player._freeJump === state.flight) window.PlayerJump?.reset?.(); // Do not carry a rope flight into a rerolled map.
    for (const composer of composers) { try { composer.clear?.(); } catch (error) { console.warn('[Random Test Ruin] composer clear failed', error); } }
    state.singleRoomChallenge?.dispose?.(); // Release all projectile hooks, rope mounts, flute listeners and statue encounter state before disposing the room.
    restoreRopeEquipment();
    for (const rope of state.ropes) {
      window.HangingRopes?.removeRope?.(rope); // Release shared burden-hook registrations before a reroll destroys their scene.
      if(rope.externalRopeChain)disposeRopeObject(rope); // Wing ropes were reparented outside state.group; retire them explicitly.
      else window.RuinRopeTorch?.dispose?.(rope.torch); // Retire flames and cloned head textures before removing the whole scene.
    }
    for (const set of state.chordPlateSets) {
      set.releaseMelodyCamera?.(); // The retiring room cannot keep its note-focused shot active.
      set.inscription?.dispose?.(); // Every timed inscription retires with its room; no player instrument session is owned here.
    }
    for (const entity of state.spawnedMinions) disposeSpawnedMinion(entity); // Session/reroll ownership matches ordinary camp teardown; no sarcophagus enemy can leak into the next generated ruin.
    state.spawnedMinions.clear();
    for (const id of state.surfaceIds) DS.remove?.(id);
    if(inRuin()&&window.DevRandomRuin?.getRuntimeContext?.()?.root===state.root){
      for(const record of state.ropeChainDisabledSurfaces)DS.registerSurface(record); // Restore only while the owning map is still alive; never resurrect surfaces after the parent cleared its scope.
    }
    for (const {tile,original} of state.ropeChainPitTiles){if(original===undefined)delete tile.bottomless;else tile.bottomless=original;}
    window.DevRandomRuinTileOccupancy?.clearSolids?.(SCOPE); // Drops this build's prop footprints (lock door, sarcophagi, ossuary shell, canopy posts...).
    const lavaTexture=state.lavaMaterial?.uniforms?.uWaterTexture?.value; // Material owns its dedicated wibbly-water texture loader result for this session.
    lavaTexture?.dispose?.();
    disposeObject(state.group);
    state = null;
  }

  function usableRoomCandidates(context) {
    return (context.meta?.rooms || [])
      .filter(room => Number(room.w) >= 8 && Number(room.h) >= 8)
      .sort((a, b) => (Number(b.w) * Number(b.h)) - (Number(a.w) * Number(a.h)));
  }

  function roomPatch(context, room, width, depth, offsetX = 0, offsetZ = 0) {
    const bounds = roomBounds(context.meta, room);
    const centerX = (bounds.minX + bounds.maxX) * 0.5 + offsetX;
    const centerZ = (bounds.minZ + bounds.maxZ) * 0.5 + offsetZ;
    const points = [
      [centerX, centerZ],
      [centerX-width*.45, centerZ-depth*.45],
      [centerX+width*.45, centerZ-depth*.45],
      [centerX-width*.45, centerZ+depth*.45],
      [centerX+width*.45, centerZ+depth*.45],
    ].map(([x,z]) => sampleSupport(x,z));
    if (points.some(point => !point || !Number.isFinite(Number(point.y)))) return null;
    const ys = points.map(point => Number(point.y));
    return { centerX, centerZ, y:ys.reduce((sum,value) => sum + value, 0) / ys.length, bounds }; // Plates/platforms ground to their own support; authored plateau steps are valid, not a generation failure.
  }

  function safePathCells(cols, rows, rng) {
    const path = new Set();
    let col = Math.floor(rng() * cols);
    for (let row = 0; row < rows; row++) {
      path.add(col + ',' + row);
      if (row >= rows - 1) continue;
      const next = Math.max(0, Math.min(cols - 1, col + (Math.floor(rng() * 3) - 1)));
      if (next !== col) path.add(next + ',' + row);
      col = next;
    }
    return path;
  }

  function buildSafePathGrid(context, rng, usedHallways, hallways = context.meta?.hallways || []) {
    const cs = worldCellSize(context.meta);
    const candidates = shuffle(hallways.filter(hall => {
      const longCells = hall.axis === 'x' ? Number(hall.w) : Number(hall.h);
      const crossCells = hall.axis === 'x' ? Number(hall.h) : Number(hall.w);
      return longCells >= 5 && crossCells >= 5 && !usedHallways.has(hall.id);
    }), rng);

    for (const hall of candidates) {
      const axis = hall.axis === 'z' ? 'z' : 'x';
      const longStart = PAD + (axis === 'x' ? Number(hall.col) : Number(hall.row)) * cs;
      const longLength = (axis === 'x' ? Number(hall.w) : Number(hall.h)) * cs;
      const crossStart = PAD + (axis === 'x' ? Number(hall.row) : Number(hall.col)) * cs;
      const crossWidth = (axis === 'x' ? Number(hall.h) : Number(hall.w)) * cs;
      const cols = Math.max(5, Math.min(9, Math.ceil(crossWidth / .76)));
      const rows = Math.max(5, Math.min(8, Math.floor((longLength - 1.4) / .72) + 1));
      if (rows < 5) continue;

      const crossMargin = GRID_WALL_CLEARANCE;
      const alongMargin = .7;
      const crossSpacing = (crossWidth - crossMargin * 2) / Math.max(1, cols - 1);
      const alongSpan = Math.min(longLength - alongMargin * 2, .78 * (rows - 1));
      const alongSpacing = alongSpan / Math.max(1, rows - 1);
      const plateSize = Math.max(.52, Math.min(.72, crossSpacing * .94, alongSpacing * .94));
      const originAlong = longStart + (longLength - alongSpan) * .5;
      const originCross = crossStart + crossMargin;
      const safe = safePathCells(cols, rows, rng);

      const root = new THREE.Group();
      root.name = 'dev_ruin_safe_path_grid_' + hall.id;
      root.userData.devRandomRuinSimplePuzzle = 'safePath';
      root.userData.devRandomRuinMandatoryTraversal = true;
      state.group.add(root);

      const cells = [];
      const plateMaterial = window.ProceduralFurniture?.makePartMaterial?.({
        materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#7a746b',
      }) || makeBasic(0x7a746b); // One immutable stone PNG material for every safe-path plate.
      const plateBatch = new THREE.InstancedMesh(sharedBoxGeometry(plateSize,.055,plateSize), plateMaterial, cols * rows);
      plateBatch.name = 'dev_ruin_pressure_plate_batch_' + hall.id;
      plateBatch.userData.devRandomRuinPressurePlate = true;
      plateBatch.userData.devRandomRuinPressurePlateBatch = true;
      plateBatch.frustumCulled = false; // Three r128 culls InstancedMesh from the base geometry bounds, not these translated instances; one batch draw is cheaper than risking the distant grid disappearing.
      plateBatch.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cols * rows * 3), 3); // Allocate before count=0: r128's lazy setColorAt sizes this buffer from the *current* count, which left every plate black.
      plateBatch.count = 0;
      root.add(plateBatch);
      const runeBatch=window.FurniturePatternSurfaces?.createStoneSignalBatch?.(cols*rows,{
        width:plateSize*.64,height:plateSize*.64,
      })||null; // One instanced glow layer reports safe/unsafe/fired states, not plate material tints.
      if(runeBatch){runeBatch.name='dev_ruin_safe_path_glowing_glyphs_'+hall.id;root.add(runeBatch);}
      let invalidPatch = false;
      for (let row = 0; row < rows && !invalidPatch; row++) {
        for (let col = 0; col < cols; col++) {
          const key = col + ',' + row;
          const along = originAlong + row * alongSpacing;
          const cross = originCross + col * crossSpacing;
          const x = axis === 'x' ? along : cross;
          const z = axis === 'x' ? cross : along;
          const support = sampleSupport(x, z);
          if (!support) { invalidPatch = true; break; }
          const index = cells.length;
          plateInstanceDummy.position.set(x, Number(support.y)+.028, z);
          plateInstanceDummy.rotation.set(0,0,0);
          plateInstanceDummy.scale.set(1,1,1);
          plateInstanceDummy.updateMatrix();
          plateBatch.setMatrixAt(index, plateInstanceDummy.matrix);
          plateInstanceColor.setHex(0xffffff);
          plateBatch.setColorAt(index, plateInstanceColor); // White instances retain their authored stone PNG unchanged.
          plateBatch.count = index + 1;
          if(runeBatch){
            plateInstanceDummy.position.y=Number(support.y)+.068; // Just above the unpressed slab; later follows its motion.
            plateInstanceDummy.updateMatrix();
            runeBatch.setMatrixAt(index,plateInstanceDummy.matrix);
            plateInstanceColor.setHex(PLATE_IDLE_COLOR);
            runeBatch.setColorAt(index,plateInstanceColor);
            runeBatch.count=index+1;
          }
          cells.push({ key, col, row, x, z, y:Number(support.y), safe:safe.has(key), index, renderDown:false, renderColor:PLATE_IDLE_COLOR, lastTriggeredAt:-Infinity, proven:false });
        }
      }
      plateBatch.instanceMatrix.needsUpdate = true;
      if (plateBatch.instanceColor) plateBatch.instanceColor.needsUpdate = true;
      if (runeBatch) {
        runeBatch.instanceMatrix.needsUpdate=true;
        runeBatch.instanceColor.needsUpdate=true;
      }
      if (invalidPatch || cells.length !== cols * rows) {
        disposeObject(root);
        continue;
      }
      // A completed hallway grid has stable instance positions. Tag it for the existing
      // renderer-only InstancedMeshViewCull instead of enabling r128's incorrect geometry-only culling.
      // Both slabs and emissive runes share the same tight hallway bounds, not an entire ruin floor.
      window.InstancedMeshBounds?.tag?.(plateBatch);
      if (runeBatch) window.InstancedMeshBounds?.tag?.(runeBatch);

      const entryDoorRaw=(context.meta?.doorways||[]).find(door=>String(door?.to)===String(hall.id))
        ||(context.meta?.doorways||[]).find(door=>String(door?.from)===String(hall.id)||String(door?.to)===String(hall.id));
      const entryDoor=entryDoorRaw?doorwayWorld(context.meta,entryDoorRaw,(context.meta?.doorways||[]).indexOf(entryDoorRaw)):null;
      const minAlong=longStart,maxAlong=longStart+longLength;
      const entryAlong=entryDoor?(axis==='x'?entryDoor.x:entryDoor.z):minAlong;
      const approachAtMin=Math.abs(entryAlong-minAlong)<=Math.abs(entryAlong-maxAlong); // Hall generation's room→hall doorway is the player-approach side even when the hall extends toward decreasing coordinates.
      const fallbackInside=approachAtMin
        ? Math.max(minAlong+.18,originAlong-Math.max(.58,alongSpacing*.82))
        : Math.min(maxAlong-.18,originAlong+alongSpan+Math.max(.58,alongSpacing*.82));
      const preferredOutside=entryDoor?entryAlong+(approachAtMin?-.68:.68):fallbackInside; // Put the reveal pedestal just before the trapped hallway, in the room the player enters from.
      const buttonCross=entryDoor?(axis==='x'?entryDoor.z:entryDoor.x):(crossStart+crossWidth*.5);
      const preferredX=axis==='x'?preferredOutside:buttonCross,preferredZ=axis==='x'?buttonCross:preferredOutside;
      const preferredSupport=sampleSupport(preferredX,preferredZ);
      const buttonAlong=preferredSupport?preferredOutside:fallbackInside; // If unusual room geometry leaves no support outside the threshold, keep the control immediately inside the correct end.
      const buttonX = axis === 'x' ? buttonAlong : buttonCross;
      const buttonZ = axis === 'x' ? buttonCross : buttonAlong;
      const buttonSupport = preferredSupport || sampleSupport(buttonX, buttonZ) || { y:(approachAtMin?cells[0]:cells[cells.length-1])?.y || 0 };
      const button = new THREE.Group();
      button.name = 'dev_ruin_safe_path_button_' + hall.id;
      button.userData.devRuinInteractionType = 'safePathReveal';
      button.userData.interactive3D = true;
      const pedestal = naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.62,.35,.62), makeBasic(0x777777)));
      pedestal.position.y = .175;
      const cap = naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.42,.09,.42),makeBasic(0x7a746b)));
      const capMat = cap.material; // Retain the existing diagnostics reference without mutating the stone tint.
      cap.position.y = .395;
      const buttonSignal=window.FurniturePatternSurfaces?.attachStoneSignal?.(cap,{
        width:.31,height:.31,idleColor:'#c1e7a3',activeColor:'#88ffc7',
      }); // Only its emblem pulses; the PNG-textured stone remains the same color.
      button.add(pedestal,cap);
      button.position.set(buttonX, Number(buttonSupport.y), buttonZ);
      root.add(button);

      // A stone door in the hallway's entry doorway would otherwise only open
      // from glyphs that may not be near (or even on this side of) it; the
      // reveal pedestal is the obvious control at this threshold, so it
      // opens that door too.
      let entryMechanismId=null;
      if(entryDoor){
        for(const door of generatedStoneDoorMechanisms(context)){
          if(Math.hypot(door.x-entryDoor.x,door.z-entryDoor.z)<=Math.max(1.4,entryDoor.width*.6)){entryMechanismId=door.id;break;}
        }
      }
      const grid = {
        entryMechanismId,
        hallId:String(hall.id), axis, cols, rows, root, cells, safe, button, capMat, buttonSignal, plateBatch, runeBatch,
        approachAtMin,entryDoorId:entryDoor?.id||null,buttonPoint:{x:buttonX,z:buttonZ},
        revealUntil:0, lastPlayerKey:null, triggerCount:0,
      };
      plateBatch.userData.walkableElevation = true;
      const halfPlate = plateSize * .5; // One queryable footprint for the batch, with individual live slab heights.
      const supportId = 'safe-path-plates-'+hall.id;
      DS.registerSurface({
        id:supportId,scope:SCOPE,walkableElevation:true,priority:15,
        bounds:{
          minX:Math.min(cells[0].x,cells.at(-1).x)-halfPlate,maxX:Math.max(cells[0].x,cells.at(-1).x)+halfPlate,
          minZ:Math.min(cells[0].z,cells.at(-1).z)-halfPlate,maxZ:Math.max(cells[0].z,cells.at(-1).z)+halfPlate,
        },
        sampleTopY:(x,z)=>{
          const col=Math.round(((axis==='x'?z:x)-originCross)/crossSpacing);
          const row=Math.round(((axis==='x'?x:z)-originAlong)/alongSpacing);
          if(col<0||col>=cols||row<0||row>=rows)return null;
          const cell=cells[row*cols+col];
          if(Math.abs(x-cell.x)>halfPlate||Math.abs(z-cell.z)>halfPlate)return null;
          return cell.y+.028+.055*.5-(cell.renderDown?.032:0);
        },
      });
      state.surfaceIds.add(supportId);
      state.safeGrids.push(grid);
      state.controls.push({
        kind:'safePathReveal', object:button, promptRoot:button, range:1.9, priority:20, touchIcon:'✦',
        label:'Reveal Safe Path',
        onPress:() => {
          grid.revealUntil = performance.now() + GRID_REVEAL_MS;
          window.RuinInteractionAudio?.activator?.(button); // The stone reveal switch clicks only when deliberately pressed.
          if (grid.entryMechanismId) {
            if (window.DevRandomRuin?.mechanismInfo?.(grid.entryMechanismId)?.locked) window.DevRandomRuin.unlockMechanism?.(grid.entryMechanismId, true);
            else window.DevRandomRuin?.setMechanismTarget?.(grid.entryMechanismId, 1);
          }
          deps?.showToast?.(grid.entryMechanismId ? 'The hallway door grinds open. Green plates are safe, red plates burn; plates you step on safely stay green.' : 'Green plates are safe, red plates burn. Plates you step on safely stay green.', true);
        },
      });
      usedHallways.add(hall.id);
      return grid;
    }
    return null;
  }


  // An unobstructed safe-grid-width hallway can become a single abyss crossed
  // entirely by successive airborne rope catches. No artificial landing pads:
  // the generator uses the existing rooms on either side for its checkpoints.
  function buildRopeChainHallway(context,rng,hall,usedHallways) {
    const cs=worldCellSize(context.meta),axis=hall.axis==='z'?'z':'x';
    const longCells=axis==='x'?Number(hall.w):Number(hall.h);
    const crossCells=axis==='x'?Number(hall.h):Number(hall.w);
    if(longCells<5||crossCells<5||usedHallways.has(hall.id))return null; // Same minimum width as the safe-path grid.
    const start=PAD+(axis==='x'?Number(hall.col):Number(hall.row))*cs;
    const length=longCells*cs,finish=start+length;
    const crossStart=PAD+(axis==='x'?Number(hall.row):Number(hall.col))*cs;
    const crossWidth=crossCells*cs,cross=crossStart+crossWidth*.5;
    const ropeCount=Math.max(3,Math.min(5,Math.ceil((length-1)/1.7)+1));
    if((length-1)/(ropeCount-1)>2.15)return null; // A very long hallway needs more ropes than our bounded chain supports.
    const point=(along,crossAt=cross)=>axis==='x'?{x:along,z:crossAt}:{x:crossAt,z:along};
    const occupancy=window.DevRandomRuinTileOccupancy;
    function checkpointOutside(side){
      for(const distance of [.72,1.05,1.4,1.8]){
        for(const offset of [0,-.35,.35]){
          const candidate=point(side==='start'?start-distance:finish+distance,cross+offset);
          const support=sampleSupport(candidate.x,candidate.z);
          if(!support||!String(support.id).startsWith('devruin-floor-'))continue;
          if(DS.pointInPit?.(candidate.x,candidate.z,.12))continue;
          if(occupancy?.blocksAt?.(candidate.x,candidate.z,.28)||occupancy?.solidAt?.(candidate.x,candidate.z,.28))continue;
          return {...candidate,y:Number(support.y)};
        }
      }
      return null;
    }
    const entry=checkpointOutside('start'),exit=checkpointOutside('end');
    if(!entry||!exit)return null;
    const cells=[];let floorY=null;
    for(let col=Number(hall.col);col<Number(hall.col)+Number(hall.w);col++){
      for(let row=Number(hall.row);row<Number(hall.row)+Number(hall.h);row++){
        const x=PAD+(col+.5)*cs,z=PAD+(row+.5)*cs,key=col+','+row;
        const support=sampleSupport(x,z);
        if(!support||support.id!=='devruin-floor-'+key||!support.record)return null;
        if(floorY===null)floorY=Number(support.y);
        if(Math.abs(Number(support.y)-floorY)>.08)return null; // Never carve a tiered corridor or a bridge/dais support.
        if(occupancy?.blocksAt?.(x,z,.24)||occupancy?.solidAt?.(x,z,.24))return null;
        cells.push({support,record:support.record,col,row,x,z});
      }
    }
    if(floorY===null||Math.abs(entry.y-floorY)>.42||Math.abs(exit.y-floorY)>.42)return null;
    const anchorY=(Number(context.meta?.floorSurfaceY)||floorY)+(Number(context.meta?.wallHeight)||3)-.09;
    const ropeLength=anchorY-(floorY+.86);
    if(ropeLength<ROPE_MIN_LENGTH+.05)return null;
    const ropes=[],room={id:'rope_chain_hall_'+hall.id};
    const direction=axis==='x'?0:Math.PI*.5;
    for(let i=0;i<ropeCount;i++){
      const along=start+.5+(length-1)*i/(ropeCount-1);
      const anchor=point(along),isFirst=i===0;
      const rope=createRopeObject({
        room,idSuffix:String(i),anchor:{...anchor,y:anchorY},yaw:direction,length:ropeLength,
        maxLength:ropeLength,minBobY:floorY+.12,angle:isFirst?-.13:(i===ropeCount-1?.13:0),
        grabPoint:isFirst?{...point(start+.10),y:floorY+.86}:
          i===ropeCount-1?{...point(finish-.10),y:floorY+.86}:null, // Either bank can start the chain without an added ledge.
      });
      rope.ropeChainHallId=String(hall.id); // Used to distinguish the bottomless hallway ropes in diagnostics and death handling.
      rope.lastSafeBob=clonePoint(updateRopeVisual(rope));
      if(!ropeArcClear(rope,.95)){disposeRopeObject(rope);ropes.forEach(disposeRopeObject);return null;}
      ropes.push(rope);
    }
    // Use the production release-flight and air-catch predictor, not a second
    // distance heuristic. The final target is EXISTING floor, not a platform.
    const exitFloor={x:exit.x,z:exit.z,y:exit.y,topY:exit.y,width:axis==='x'?2.2:Math.min(2.4,crossWidth-1),
      depth:axis==='z'?2.2:Math.min(2.4,crossWidth-1)};
    const entryFloor={x:entry.x,z:entry.z,y:entry.y,topY:entry.y,width:exitFloor.width,depth:exitFloor.depth};
    const viableFlight={maxAmp:1.15,minAmp:.55,floorY:floorY-.4}; // Any route descending below the fatal plane is unsolvable.
    const forward=ropes.every((rope,i)=>ropeReachAmplitude(rope,i+1<ropes.length?{rope:ropes[i+1]}:{platform:exitFloor},viableFlight)!==null);
    const reverse=ropes.every((rope,i)=>ropeReachAmplitude({...rope,yaw:direction+Math.PI},
      i>0?{rope:ropes[i-1]}:{platform:entryFloor},viableFlight)!==null);
    if(!forward||!reverse){ropes.forEach(disposeRopeObject);return null;} // Both checkpoint sides must lead to a physically solvable crossing.

    const disabledSurfaces=[]; // Original floor records are restored when the ruin session or this module is cleared.
    for(const cell of cells){
      DS.registerSurface({...cell.record,enabled:false});
      disabledSurfaces.push(cell.record);
      const gridCol=Math.floor(cell.x),gridRow=Math.floor(cell.z),tile=context.grid?.[gridRow]?.[gridCol];
      if(tile){
        state.ropeChainPitTiles.push({tile,original:tile.bottomless});
        tile.bottomless=true; // Witch-bombs and other burden objects recognize this void without turning it into blocking ROCK.
      }
    }
    state.ropeChainDisabledSurfaces.push(...disabledSurfaces);
    const bounds=axis==='x'
      ? {minX:start,maxX:finish,minZ:crossStart,maxZ:crossStart+crossWidth}
      : {minX:crossStart,maxX:crossStart+crossWidth,minZ:start,maxZ:finish};
    const pitId='dev_ruin_rope_chain_abyss_'+hall.id;
    DS.registerPit({id:pitId,scope:SCOPE,bounds});
    state.surfaceIds.add(pitId);
    // An opaque, unlit void mask hides V50's retained decorative floor geometry.
    // It registers no support/collision and sits only over removed floor cells.
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ),
      makeBasic(0x08090b));
    mesh.name=pitId+'_fog';mesh.rotation.x=-Math.PI/2;
    mesh.position.set((bounds.minX+bounds.maxX)*.5,floorY+.16,(bounds.minZ+bounds.maxZ)*.5);
    mesh.userData.devRuinFootprintIgnore=true;mesh.userData.devRandomRuinBottomlessFog=true;
    state.group.add(mesh);
    ropes.forEach(registerRuinRope); // Generated hallway ropes are also legal burden hooks.
    const doorIds=new Set((context.meta?.doorways||[]).flatMap((door,index)=>
      String(door.from)===String(hall.id)||String(door.to)===String(hall.id)?[doorwayWorld(context.meta,door,index).id]:[]));
    const chain={id:String(hall.id),axis,bounds,entry,exit,ropes,doorIds,floorY,checkpointIds:{
      start:'rope-chain-'+hall.id+'-start',end:'rope-chain-'+hall.id+'-end'}};
    state.ropeChains.push(chain);
    usedHallways.add(hall.id);
    recordModulePlacement('ropeChainAbyss','hallway',hall.id,{ropeCount,checkpointIds:chain.checkpointIds,instantDeath:true});
    return chain;
  }

  function insideRopeChain(chain,x,z) {
    return x>=chain.bounds.minX&&x<=chain.bounds.maxX&&z>=chain.bounds.minZ&&z<=chain.bounds.maxZ;
  }

  function ropeChainPitAt(x,z,feetY=null) {
    // Ground ownership is story-specific even for native hallways.
    if(!inRuin()||!Number.isFinite(feetY))return null;
    return state?.ropeChains?.find(chain=>Math.abs(feetY-chain.floorY)<=.5&&insideRopeChain(chain,x,z))||null;
  }

  function crossedRopeChainDeathPlane(x,z,previousY,feetY,previousX=x,previousZ=z) {
    if(!inRuin()||!state||!Number.isFinite(previousY)||!Number.isFinite(feetY)||feetY>=previousY)return false;
    if(DS.crossedStoryPit?.(x,z,previousY,feetY,previousX,previousZ))return true;
    for(const chain of state.ropeChains){
      const plane=chain.floorY-.5; // Test each actual story rather than a first matching X/Z band.
      if(previousY<plane||feetY>=plane)continue;
      const t=(previousY-plane)/(previousY-feetY);
      if(insideRopeChain(chain,previousX+(x-previousX)*t,previousZ+(z-previousZ)*t))return true;
    }
    return false;
  }

  function instantRopeChainDeath() {
    if(!inRuin()||!state)return false;
    // PlayerDowned's direct death skips Second Wind, crawl and the downed HUD;
    // the game's normal die callback then restores the active ruin checkpoint.
    if(window.PlayerDowned?.dieImmediately?.('rope-chain-abyss')===true)return true;
    return respawnAtCheckpoint('rope-chain-abyss'); // Legacy fallback still never enters the downed state.
  }

  function updateRopeChainCheckpoints() {
    if(globalThis.RuinCheckpointTravel?.isActive?.())return; // White fire takes precedence; rope banks no longer silently overwrite a discovered checkpoint.
    if(!state?.ropeChains?.length||state.activeRope||state.flight||deps.player?._freeJump)return;
    const player=playerWorld();
    if(!player)return;
    player.y=window.DevRandomRuin?.getPlayerGroundSupportY?.()??player.y;
    for(const chain of state.ropeChains)for(const side of ['start','end']){
      if(Math.abs(player.y-chain.floorY)>.85)continue; // Different stacked story at the same X/Z must not overwrite this wing's fatal-void checkpoint.
      const point=side==='start'?chain.entry:chain.exit,id=chain.checkpointIds[side];
      if(state.checkpoints.active?.id===id)continue;
      const along=chain.axis==='x'?player.x:player.z,cross=chain.axis==='x'?player.z:player.x;
      const pointAlong=chain.axis==='x'?point.x:point.z;
      const minCross=chain.axis==='x'?chain.bounds.minZ:chain.bounds.minX;
      const maxCross=chain.axis==='x'?chain.bounds.maxZ:chain.bounds.maxX;
      const support=DS.sampleSupport?.(player.x,player.z,{
        minY:player.y-.32,maxY:player.y+.32,pad:.02,
      });
      if(Math.abs(along-pointAlong)>1.1||cross<minCross+.45||cross>maxCross-.45||!support)continue;
      if(activateCheckpoint(id,point,true,point.y))return; // Only a supported bank replaces the previous checkpoint.
    }
  }

  function createPlatform(id, x, z, baseY, width, depth, height = .28) {
    height=Math.max(.18,Number(height)||.28); // Taller destination columns remain solid from the local floor to their top instead of becoming floating slabs.
    const mesh = naturalizeStone(new THREE.Mesh(sharedBoxGeometry(width,height,depth), makeBasic(0x808080)));
    mesh.name = id;
    mesh.position.set(x,baseY+height*.5,z);
    mesh.userData.devRandomRuinRopePlatform = true;
    state.group.add(mesh);
    const surfaceId = id + '-surface';
    DS.registerSurface({
      id:surfaceId,
      scope:SCOPE,
      bounds:{ minX:x-width*.5, maxX:x+width*.5, minZ:z-depth*.5, maxZ:z+depth*.5 },
      topY:baseY+height,
      enabled:() => mesh.visible !== false,
      priority:18,
    });
    state.surfaceIds.add(surfaceId);
    state.noClimbSurfaceIds.add(surfaceId); // Rope-traversal platforms are reached by rope, never by the generic ledge climb (it skipped the vault's plate puzzle).
    const platform = { mesh, x, z, width, depth, baseY, topY:baseY+height };
    state.platforms.push(platform);
    return platform;
  }

  function removePlatform(platform) {
    if (!platform?.mesh) return;
    const surfaceId = platform.mesh.name + '-surface';
    DS.remove?.(surfaceId);
    state.surfaceIds.delete(surfaceId);
    const index = state.platforms.indexOf(platform);
    if (index >= 0) state.platforms.splice(index, 1);
    disposeObject(platform.mesh);
  }

  // A rope rider/flyer (feet at y) is inside a static rope platform's solid
  // body: within its footprint and clearly below its top.
  function platformBlocksAt(x, z, y, pad = 0) {
    for (const platform of state?.platforms || []) {
      if (platform.mesh?.visible === false) continue;
      if (Math.abs(x-platform.x) > platform.width*.5+pad || Math.abs(z-platform.z) > platform.depth*.5+pad) continue;
      if (y < platform.topY-PLATFORM_SIDE_CLEARANCE && y+1.3 > platform.baseY) return platform;
    }
    return null;
  }

  function pointInsidePlatform(point, platform, pad = 0) {
    return Math.abs(point.x-platform.x) <= platform.width*.5+pad &&
      Math.abs(point.z-platform.z) <= platform.depth*.5+pad;
  }

  function ropeBobAt(rope,angle=rope.angle) {
    return RopeCore.bobAt(rope,angle);
  }

  function updateRopeVisual(rope) {
    const bob=ropeBobAt(rope);
    rope.bob=bob;
    ropeDirection.set(bob.x-rope.anchor.x,bob.y-rope.anchor.y,bob.z-rope.anchor.z);
    const visibleLength=Math.max(.001,ropeDirection.length());
    ropeDirection.multiplyScalar(1/visibleLength);
    ropeMidpoint.set((rope.anchor.x+bob.x)*.5,(rope.anchor.y+bob.y)*.5,(rope.anchor.z+bob.z)*.5);
    if (window.DungeonRopeArt?.updateRopePlane && rope.mesh.userData?.dungeonRopeSprite)
      window.DungeonRopeArt.updateRopePlane(rope.mesh,rope.anchor,bob,deps?.getActiveCamera?.());
    else { rope.mesh.position.copy(ropeMidpoint);rope.mesh.quaternion.setFromUnitVectors(ropeAxis,ropeDirection);rope.mesh.scale.set(1,visibleLength,1); }
    rope.marker.position.set(bob.x,bob.y,bob.z);
    if(rope.torchEndOffset&&rope.torch?.root)
      rope.torch.root.position.copy(ropeDirection).multiplyScalar(rope.torchEndOffset);
    return bob;
  }

  // Rope entry has a single owner: PlayerJump and released-rope flights call
  // catchAirborneRope while physically airborne. No nearby Action 1 shortcut.

  function releaseRope(rope) {
    if (!rope?.attached) return false;
    updateRopeVisual(rope);
    const flight = { ...RopeCore.releaseFlight(rope,rope.bob), ropeId:rope.id,
      layerRopeChain:rope.externalRopeChain===true,shaftRopeId:rope.shaftRopeId }; // Preserve 3D gate collision authority after rope release.
    state.flight = window.PlayerJump?.beginFlight?.(flight, { external:true, source:'ruin rope swing', ropeId:rope.id }) || flight; // Shared physical airborne state; the ruin retains the layered collision integrator.
    rope.attached = false;
    rope.braking = false;
    state.activeRope = null;
    restoreRopeEquipment();
    return true;
  }

  // options.externalHazard: the caller owns the lava/fall hazard (e.g. a whole
  // lava basin), so no per-rope strip is created or validated.
  function createRopeTraversalBetween(context,room,pa,pb,idSuffix='',options={}) {
    const dx=pb.x-pa.x,dz=pb.z-pa.z;
    const axis=Math.abs(dx)>=Math.abs(dz)?'x':'z';
    const separation=axis==='x'?Math.abs(dx):Math.abs(dz);
    if(separation<4.4)return null;
    const dirX=dx/Math.max(.001,Math.hypot(dx,dz)),dirZ=dz/Math.max(.001,Math.hypot(dx,dz));
    const bounds=roomBounds(context.meta,room),roomWidth=bounds.maxX-bounds.minX,roomDepth=bounds.maxZ-bounds.minZ;
    const cx=(pa.x+pb.x)*.5,cz=(pa.z+pb.z)*.5;
    const sm=sampleSupport(cx,cz)||{y:Math.min(Number(pa.baseY)||0,Number(pb.baseY)||0)};
    const hazardLength=Math.max(1.5,separation-(axis==='x'?Math.min(pa.width,pb.width):Math.min(pa.depth,pb.depth)));
    const hazardWidth=Math.min(2.2,(axis==='x'?roomDepth:roomWidth)-2);
    const hazardY=Math.min(Number(sm.y)||0,Number(pa.baseY)||0,Number(pb.baseY)||0); // Logical fall/burn zone stays at/below the traversal floor; it is intentionally not rendered as a red debug slab in normal gameplay.
    if(!options.externalHazard&&!hazardAreaIsOpenFloor(cx,cz,hazardY,hazardLength,hazardWidth,axis))return null;

    const alongPlatformSize=axis==='x'?pa.width:pa.depth;
    const swingHorizontal=Math.max(.8,separation*.5-alongPlatformSize*.46);
    const launchTopY=Number(pa.topY)||0; // The rope's idle end belongs to the reachable launch side; destination elevation must never raise the grab point out of reach.
    const ceilingBase=Number(context.meta?.floorSurfaceY)||0;
    const wallHeight=Number(context.meta?.wallHeight)||3;
    const anchorY=ceilingBase+wallHeight-.035;
    const bobRestY=launchTopY+ROPE_GRAB_ABOVE_LAUNCH;
    const verticalDrop=anchorY-bobRestY;
    if(verticalDrop<=.6)return null;
    const minBobY=(Number.isFinite(Number(options.minBobY))?Number(options.minBobY):hazardY)+.12; // The grip/player datum may sweep low over the hazard, but it must never pass through the authored floor plane.
    const maxSafeLength=anchorY-minBobY;
    const length=Math.hypot(swingHorizontal,verticalDrop),startAngle=Math.atan2(swingHorizontal,verticalDrop);
    if(length>maxSafeLength-.02)return null; // Reject impossible low-ceiling spans instead of creating a pendulum whose bottom lives below the floor.

    const rope=createRopeObject({
      room,idSuffix,anchor:{x:cx,y:anchorY,z:cz},yaw:Math.atan2(dirZ,dirX),length,maxLength:Math.max(length,Math.min(length+.55,maxSafeLength)),minBobY,angle:-startAngle,
      startPlatform:pa,endPlatform:pb,grabPoint:{x:cx-dirX*swingHorizontal,z:cz-dirZ*swingHorizontal,y:bobRestY},
    });
    for(let sample=0;sample<=ROPE_ROUTE_SAMPLES;sample++){
      const angle=-startAngle+(startAngle*2)*(sample/ROPE_ROUTE_SAMPLES),point=ropeBobAt(rope,angle);
      if(ropeBlockedAt(point.x,point.z,ROPE_COLLISION_RADIUS,point.y)){disposeRopeObject(rope);return null;}
    }
    rope.hazard=options.externalHazard?null:createVisibleRopeLavaHazard(cx,cz,hazardY,hazardLength,hazardWidth,axis);
    rope.lastSafeBob=clonePoint(updateRopeVisual(rope));return registerRuinRope(rope);
  }

  // Ceiling mount, thick rope mesh and grip marker for one pendulum. Not yet
  // in state.ropes: callers validate the route first, then push it (or call
  // disposeRopeObject). grabPoint is retained as layout metadata; all ropes
  // are catchable only by a physical airborne player, not by a ground prompt.
  function createRopeObject({room,idSuffix='',anchor,yaw,length,maxLength=length,minBobY,angle=0,startPlatform=null,endPlatform=null,grabPoint=null,mountObject=null,shaftRopeId=null,launchPad=null}) {
    const suffix=idSuffix?'_'+idSuffix:'';
    let mount=mountObject; // A furniture rope hangs from its own authored mount, which this runtime must not create, move or dispose.
    if(!mount){
      mount=naturalizeStone(new THREE.Mesh(sharedCylinderGeometry(.15,.11,.10,10),makeBasic(0x808080)));
      mount.name='dev_ruin_swing_rope_ceiling_mount_'+room.id+suffix;
      mount.position.set(anchor.x,anchor.y-.025,anchor.z);
      mount.userData.devRandomRuinRopeCeilingMount=true;
      state.group.add(mount);
    }

    const ropeMesh=window.DungeonRopeArt?.createRopePlane?.('dev_ruin_swing_rope_'+room.id+suffix)
      || new THREE.Mesh(sharedCylinderGeometry(ROPE_BODY_RADIUS,ROPE_BODY_RADIUS,1,8),window.ProceduralFurniture.makePartMaterial({materialTexture:'boards.png',materialLighting:'unlit',color:'#c9ad77',materialFillEnabled:true,materialFillColor:'#c9ad77',materialFillMode:'always',materialRepeatU:4,surfaceOpacity:.98}));
    ropeMesh.name='dev_ruin_swing_rope_'+room.id+suffix;
    ropeMesh.frustumCulled=true;ropeMesh.userData.devRandomRuinSwingRope=true;state.group.add(ropeMesh);
    const gripRadius=(window.DungeonRopeArt?.ROPE_END_DIAMETER || .30)*.5; // The existing grip hitbox shares the new brush-tip plane's XY dimensions.
    const marker=new THREE.Mesh(sharedSphereGeometry(gripRadius,10,8),makeBasic(0xd1b682));
    marker.name='dev_ruin_swing_rope_grip_'+room.id+suffix;
    marker.material.colorWrite=false;marker.material.depthWrite=false; // Invisible raycast/prompt target: the PNG brush tip is the only visible rope end.
    marker.userData.interactive3D=false;state.group.add(marker); // Visible brush tip and attached brazier are not an Action 1 interaction target.
    const torch=window.RuinRopeTorch?.attach?.(marker)||null; // Keep the brazier as decoration on the moving rope.
    const torchEndOffset=shaftRopeId&&ropeMesh.ropeBrushTip?gripRadius:0; // Hang its chain contact at the brush tip's far edge, below the grip.
    return {
      id:'rope-'+room.id+(idSuffix?'-'+idSuffix:''),
      roomId:room.id,mesh:ropeMesh,line:ropeMesh,marker,mount,torch,torchEndOffset,anchor:{x:anchor.x,y:anchor.y,z:anchor.z},ceilingY:anchor.y, // line alias remains for older diagnostics, but it now references the thick cylindrical mesh.
      yaw,length,restYaw:yaw,restLength:length,maxLength:Math.max(length,maxLength),minBobY,angle,launchAngle:angle,omega:0, // Authored retry geometry.
      attached:false,braking:false,startPlatform,endPlatform,externalMount:!!mountObject,
      hazard:null,
      grabPoint,shaftRopeId,launchPad,bob:null,lastSafeBob:null,collisionStops:0,autoGrabCount:0,airCatchCount:0,
    };
  }

  function registerRuinRope(rope) {
    state.ropes.push(rope);
    window.HangingRopes?.adoptRope?.(rope,{mapId:MAP_ID,scene:state.context.scene}); // One rope instance serves player swings and Shattercask burden hooks.
    return rope;
  }

  function disposeRopeObject(rope) {
    window.RuinRopeTorch?.dispose?.(rope?.torch); // Removes live/pooled fire and cloned layer textures when a candidate rope is rejected.
    for(const mesh of [rope?.mesh,rope?.marker,rope?.externalMount?null:rope?.mount])disposeObject(mesh);
  }

  // Every bob position of a swing of amplitude `amp` stays clear of walls,
  // props and rope platform bodies.
  function ropeArcClear(rope,amp) {
    for(let sample=0;sample<=ROPE_ROUTE_SAMPLES;sample++){
      const point=ropeBobAt(rope,-amp+amp*2*(sample/ROPE_ROUTE_SAMPLES));
      if(ropeBlockedAt(point.x,point.z,ROPE_COLLISION_RADIUS,point.y)||platformBlocksAt(point.x,point.z,point.y))return false;
    }
    return true;
  }

  // Ballistic flight after letting go, with the same gravity, release kick,
  // collision and landing rules as releaseRope()/updateFlight().
  function simulateRopeFlight(start,target,floorY) {
    const f={...start},dt=1/60;
    for(let step=0;step<180;step++){
      f.vy-=ROPE_GRAVITY*dt;
      const next={x:f.x+f.vx*dt,z:f.z+f.vz*dt,y:f.y+f.vy*dt};
      if((step%2===0&&ropeBlockedAt(next.x,next.z,ROPE_COLLISION_RADIUS,next.y))||platformBlocksAt(next.x,next.z,next.y)){f.vx=0;f.vz=0;}
      else{f.x=next.x;f.z=next.z;}
      f.y=next.y;
      if(target.rope&&ropeCatchPoint(target.rope,f))return true;
      if(target.platform){
        const p=target.platform,top=Number(p.topY);
        if(f.vy<=0&&f.y<=top+.08&&f.y>=top-PLATFORM_SIDE_CLEARANCE&&Math.abs(f.x-p.x)<=p.width*.5-.15&&Math.abs(f.z-p.z)<=p.depth*.5-.15)return true;
      }
      if(f.y<floorY-.2)return false;
    }
    return false;
  }

  // Smallest swing amplitude (radians, up to maxAmp) from which some release
  // point on the forward swing reaches the target platform or catches the
  // target rope; null when none does. rope only needs anchor/yaw/length.
  function ropeReachAmplitude(rope,target,{maxAmp=1.2,minAmp=.6,floorY=0}={}) {
    return RopeCore.reachAmplitude(rope,start=>simulateRopeFlight(start,target,floorY),{maxAmp,minAmp});
  }

  // Where a flying player would take hold of `rope`: anywhere on its lower
  // hanging length, never above the shortest grip length or below its end.
  function ropeCatchPoint(rope,point) {
    return RopeCore.catchesAirborne(rope,point,{endOnly:!!rope.shaftRopeId}); // Shared collision rule; the shaft rope catches at its authored visible end.
  }

  // Mid-air catch: the rope takes the flyer at the grip height they reached,
  // with their velocity turned into swing so rope-to-rope chains keep momentum.
  function catchRopeInFlight(rope,f) {
    const contact=rope.shaftRopeId?{...f,...rope.bob}:f; // Keep the proven shaft rope at its full deployed length.
    if (!RopeCore.catchFromFlight(rope,contact)) return false;
    rope.attached=true;rope.braking=false;rope.airCatchCount++;
    rope.rideEpoch=(rope.rideEpoch||0)+1; // A fresh attachment invalidates brake presses from the previous ride.
    state.flight=null;
    window.PlayerJump?.reset?.(); // A successful catch transfers airborne movement ownership to the pendulum.
    state.activeRope=rope;
    holsterRopeEquipment();
    rope.lastSafeBob=clonePoint(updateRopeVisual(rope));
    setPlayerWorld(rope.bob,true,false);
    deps?.showToast?.('Caught the next rope!',true);
    return true;
  }

  // Ordinary jumps and unscripted falls may catch ANY free rope, not merely
  // the air-only chain ropes. Only airborne movement calls this; walking past
  // a rope still requires the existing interaction prompt.
  function catchAirborneRope(f, from = null) {
    if (!state || !inRuin() || (state.flight && state.flight !== f) || state.activeRope || !f) return false; // Accept the current rope-release flight as well as an ordinary PlayerJump approach.
    const distance = from ? Math.hypot(f.x - from.x, f.y - from.y, f.z - from.z) : 0;
    const samples = Math.max(1, Math.ceil(distance / 0.12)); // Fast rope-release arcs must not skip a grip between frames.
    for (let i = 1; i <= samples; i++) {
      const point = i === samples ? f : { ...f,
        x: from.x + (f.x - from.x) * i / samples,
        y: from.y + (f.y - from.y) * i / samples,
        z: from.z + (f.z - from.z) * i / samples };
      for (const rope of state.ropes) {
        if (!RopeCore.isFree(rope) || rope.id === f.ropeId || !ropeCatchPoint(rope, point)) continue;
        return catchRopeInFlight(rope, point);
      }
    }
    return false;
  }

  // Lava material and world-UV lava geometry now live in js/planar-surfaces.js (shared with Hronium mine streams).
  const createLavaMaterial = () => window.PlanarSurfaces.createLavaMaterial(THREE, () => makeBasic(0xe34b16,{transparent:true,opacity:.82,depthWrite:false}));
  const lavaSurfaceGeometry = (sizeX,sizeZ,cx,cz,flowX,flowZ) => window.PlanarSurfaces.lavaSurfaceGeometry(THREE,sizeX,sizeZ,cx,cz,flowX,flowZ);

  function createVisibleRopeLavaHazard(cx,cz,y,length,width,axis) {
    if (state?.context?.theme !== 'hronal') return null; // Rope crossings in Tothal/Kanthic ruins are dry: all lava is Hronal-only.
    if(!state.lavaMaterial)state.lavaMaterial=createLavaMaterial();
    const geometry=lavaSurfaceGeometry(axis==='x'?length:width,axis==='x'?width:length,cx,cz,axis==='x'?.18:0,axis==='z'?.18:0);
    const mesh=new THREE.Mesh(geometry,state.lavaMaterial);
    mesh.name='dev_ruin_rope_lava';
    mesh.rotation.x=-Math.PI*.5;
    mesh.position.set(cx,y+.018,cz);
    mesh.renderOrder=1;
    mesh.userData.devRandomRuinLava=true;
    state.group.add(mesh);
    return{mesh,cx,cz,y,length,width,axis,lastBurnAt:-Infinity};
  }

  const playLavaSizzle = () => window.PlanarSurfaces.playLavaSizzle(); // Shared lava-contact cue now lives in js/planar-surfaces.js.

  function startPlatformForTarget(context,room,target,rng) {
    const bounds=roomBounds(context.meta,room),margin=1.45;
    const candidateDistances=[6.0,5.4,4.7]; // Low ruin ceilings cannot support the former room-edge-length ropes; these spans stay physically above the floor at the pendulum bottom.
    const candidates=[];
    for(const distance of candidateDistances){
      for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
        const point={x:target.x+dx*distance,z:target.z+dz*distance};
        if(point.x<=bounds.minX+margin||point.x>=bounds.maxX-margin||point.z<=bounds.minZ+margin||point.z>=bounds.maxZ-margin)continue;
        const support=sampleSupport(point.x,point.z);
        if(support)candidates.push({...point,distance,support});
      }
    }
    if(!candidates.length)return null;
    candidates.sort((a,b)=>b.distance-a.distance);
    const pick=candidates[Math.min(candidates.length-1,Math.floor(rng()*Math.min(2,candidates.length)))];
    const axis=Math.abs(pick.x-target.x)>=Math.abs(pick.z-target.z)?'x':'z';
    return createPlatform('dev_ruin_rope_balcony_'+room.id,pick.x,pick.z,Number(pick.support.y),axis==='x'?2.1:2.5,axis==='x'?2.5:2.1);
  }

  function buildRopeSwing(context,rng,usedRooms,options={}) {
    const candidates=options.room?[options.room]:usableRoomCandidates(context).filter(room=>!usedRooms.has(room.id));
    for(const room of candidates){
      const bounds=roomBounds(context.meta,room);
      let pa=null,pb=null;
      if(options.endPlatform){
        pb=options.endPlatform;
        pa=startPlatformForTarget(context,room,pb,rng);
        if(!pa)continue;
      }else{
        const roomWidth=bounds.maxX-bounds.minX,roomDepth=bounds.maxZ-bounds.minZ;
        const axis=roomWidth>=roomDepth?'x':'z',longSpan=axis==='x'?roomWidth:roomDepth;
        const separation=Math.max(4.6,Math.min(6.4,longSpan-3.5));if(separation<4.4)continue;
        const cx=(bounds.minX+bounds.maxX)*.5,cz=(bounds.minZ+bounds.maxZ)*.5,dir=axis==='x'?{x:1,z:0}:{x:0,z:1};
        const a={x:cx-dir.x*separation*.5,z:cz-dir.z*separation*.5},b={x:cx+dir.x*separation*.5,z:cz+dir.z*separation*.5};
        const sa=sampleSupport(a.x,a.z),sb=sampleSupport(b.x,b.z);if(!sa||!sb)continue;
        if(Math.abs(Number(sa.y)-Number(sb.y))>.32)continue; // Standalone rope readability assumes one local floor tier; authored plateau changes get their own stairs/ladders.
        pa=createPlatform('dev_ruin_rope_platform_a_'+room.id,a.x,a.z,Number(sa.y),axis==='x'?2.1:2.5,axis==='x'?2.5:2.1);
        const destinationHeight=.28+ROPE_DESTINATION_RISE;
        pb=createPlatform('dev_ruin_rope_platform_b_'+room.id,b.x,b.z,Number(sb.y),axis==='x'?2.1:2.5,axis==='x'?2.5:2.1,destinationHeight); // Tall solid pedestal makes the far landing visibly unreachable by ordinary stepping while keeping the rope grip reachable from A.
      }
      const rope=createRopeTraversalBetween(context,room,pa,pb,options.idSuffix||'');
      if(!rope){ // Rejected spans must not leave their stone platforms behind as unexplained room clutter.
        removePlatform(pa);
        if(!options.endPlatform)removePlatform(pb);
        continue;
      }
      usedRooms.add(room.id);
      return rope;
    }
    return null;
  }

  // Trigger spots on fixed V50 floor cells at one height, clear of props:
  // never on a dais, bridge, lift or other surface that moves.
  function squareOnStaticFloor(points) {
    let y=null;
    for(const p of points){
      for(const [dx,dz] of [[0,0],[-.3,-.3],[.3,-.3],[-.3,.3],[.3,.3]]){
        const support=sampleSupport(p.x+dx,p.z+dz);
        if(!support||!String(support.id||'').startsWith('devruin-floor-'))return false;
        if(y==null)y=Number(support.y);else if(Math.abs(Number(support.y)-y)>.05)return false;
      }
      if(window.DevRandomRuinTileOccupancy?.blocksAt?.(p.x,p.z,.3)||window.DevRandomRuinTileOccupancy?.solidAt?.(p.x,p.z,.3))return false;
    }
    return true;
  }

  function buildChordPlateSet(context, rng, slot, usedHallways = null) {
    if(!slot)return null;
    const composer=window.PuzzleCaveMelody; // All room, hallway and compound melody plates use the exterior score's timed judge.
    if(!composer?.generate||!composer?.createSession){
      window.__farmLog?.('[Random Test Ruin] Timed melody module is unavailable.','warn');
      return null; // Never silently fall back to the untimed note-matching variant.
    }
    const isHallway=slot.kind==='hallway';
    const owner=slot.owner;
    const id=String(owner?.id||('slot-'+state.chordPlateSets.length));
    const points=[];
    if(isHallway){
      const hall=owner,axis=hall.axis==='z'?'z':'x',cs=worldCellSize(context.meta);
      const longStart=PAD+(axis==='x'?Number(hall.col):Number(hall.row))*cs;
      const longLength=(axis==='x'?Number(hall.w):Number(hall.h))*cs;
      const crossStart=PAD+(axis==='x'?Number(hall.row):Number(hall.col))*cs;
      const crossWidth=(axis==='x'?Number(hall.h):Number(hall.w))*cs;
      const centerCross=crossStart+crossWidth*.5;
      // A single bronze trigger replaces the old four notes. Keep it on supported, empty floor and away from other hallway mechanisms.
      const accepted = [];
      for (const fraction of [.5,.4,.6,.3,.7]) {
        for (const crossOffset of [0,-.15,.15]) {
          const along=longStart+longLength*fraction,cross=centerCross+crossOffset;
          const candidate=axis==='x'?{x:along,z:cross}:{x:cross,z:along};
          if (window.DevRandomRuinTileOccupancy?.blocksAt?.(candidate.x,candidate.z,.34) ||
              window.DevRandomRuinTileOccupancy?.solidAt?.(candidate.x,candidate.z,.34)) continue;
          const samples=[[0,0],[-.3,-.3],[.3,-.3],[-.3,.3],[.3,.3]]
            .map(([dx,dz])=>sampleSupport(candidate.x+dx,candidate.z+dz));
          if (samples.some(support=>!support)) continue;
          if (samples.some(support=>Math.abs(Number(support.y)-Number(samples[0].y))>.05)) continue;
          accepted.push(candidate);
          break;
        }
        if (accepted.length) break;
      }
      if (!accepted.length) {
        recordModulePlacement('melodyEchoRejected','hallway',id,{reason:'no supported, clear trigger surface'});
        return null;
      }
      points.push(accepted[0]);
    }else{
      const bounds=slot.bounds||roomBounds(context.meta,owner); // Explicit bounds let the same plate-set module live inside generated micro-rooms as well as ordinary V50 rooms.
      const centerX=(bounds.minX+bounds.maxX)*.5,centerZ=(bounds.minZ+bounds.maxZ)*.5;
      const w=bounds.maxX-bounds.minX,h=bounds.maxZ-bounds.minZ;
      const d=Math.min(1.15,Math.max(.62,Math.min(w,h)*.28));
      // The room centre is often V50's core dais or another moving surface;
      // plates there stayed floating when it lowered. Try the centre, then
      // quarter points, and keep the first square that is all static floor.
      const square=(cx,cz)=>[{x:cx,z:cz}]; // Reuse static-floor validation, but the new puzzle occupies just one cell.
      const centres=[];
      for(let cx=bounds.minX+d+.6;cx<=bounds.maxX-d-.6+1e-6;cx+=.5)for(let cz=bounds.minZ+d+.6;cz<=bounds.maxZ-d-.6+1e-6;cz+=.5)centres.push({cx,cz,dist:Math.hypot(cx-centerX,cz-centerZ)});
      // Select an independently seeded, connected and supported activation site. The underlying
      // static-floor check still protects against moving dais/hallway supports.
      const spatial=window.RuinPuzzleSlots;
      if(spatial){
        const alloc=spatial.create({bounds},{seed:state.buildSeed,id:'native-melody-'+id,
          start:roomDoorway(context,owner)||{x:centerX,z:centerZ},
          walkable:p=>!!sampleSupport(p.x,p.z)&&!window.DevRandomRuinTileOccupancy?.blocksAt?.(p.x,p.z,.1),protectDoors:true});
        const at=alloc.pick({id:'melody-plate',hx:.38,candidates:centres.map(p=>({x:p.cx,z:p.cz})),
          filter:p=>squareOnStaticFloor(square(p.x,p.z))});
        centres.length=0;if(at)centres.push({cx:at.x,cz:at.z});
      }else centres.sort((a,b)=>a.dist-b.dist); // Isolated legacy tool harnesses lack the shared allocator.
      let chosen=null;
      for(const {cx,cz} of centres){
        const candidate=square(cx,cz);
        if(squareOnStaticFloor(candidate)){chosen=candidate;break;}
      }
      if(!chosen){recordModulePlacement('melodyEchoRejected','room',id,{reason:'no static floor square'});return null;}
      points.push(...chosen);
    }
    const root=new THREE.Group();
    root.name='dev_ruin_melody_echo_'+id;
    root.userData.devRandomRuinSimplePuzzle='melodyEcho';
    state.group.add(root);
    const plates=[];
    for(let i=0;i<points.length;i++){
      const p=points[i],support=sampleSupport(p.x,p.z);
      if(!support){disposeObject(root);return null;}
      const material=window.ProceduralFurniture.makePartMaterial({materialTexture:'carved_smooth.png',materialLighting:'unlit',color:'#7a746b',materialFillMode:'never'}); // Standard ruin stone; the engraving conveys plate state.
      const mesh=new THREE.Mesh(sharedBoxGeometry(.68,.06,.68),material);
      mesh.name='dev_ruin_melody_trigger_'+id;
      mesh.position.set(p.x,Number(support.y)+.03,p.z);
      mesh.userData.devRandomRuinMelodyTrigger=true;
      root.add(mesh);
      const signal=window.FurniturePatternSurfaces?.attachStoneSignal?.(mesh,{
        width:.42,height:.42,idleColor:'#7de6c7',pressedColor:'#fff0a4',activeColor:'#ffe184',
      }); // Glowing glyph replaces all per-interaction stone recoloring.
      plates.push({index:i,x:p.x,z:p.z,y:Number(support.y),mesh,material,signal,down:false,played:false,pressCount:0});
    }
    for(const plate of plates){
      const support=DS.pressurePlateSurface?.(plate.mesh,{id:'chord-plate-'+plate.mesh.id,scope:SCOPE});
      if(support){DS.registerSurface(support);state.surfaceIds.add(support.id);}
    }
    const scoreId='ruin:'+String(state.buildSeed)+':'+id; // The world seed and module ID fix both difficulty and tune across reloads.
    const song=composer.generate(scoreId,{difficulty:composer.ruinDifficulty?.(state.context?.tier)??3}); // Stable cave-style score with difficulty determined by this ruin's rarity tier.
    const melody=song.notes.map(note=>note.index); // The existing Scratchbone decal displays the actual beat-ordered score.
    const inscription=window.RuinMelodyGlyphDecal?.create?.({
      root,plate:plates[0],notes:melody,backingMode:'carved',surfaceRoot:context.scene,seed:melody.reduce((sum,n)=>sum*8+n,0),
      bounds:slot.bounds||roomBounds(context.meta,owner),
      hallway:isHallway,hallAxis:owner?.axis,
      sampleSupport,
      blockedAt:(x,z,radius)=>Boolean(window.DevRandomRuinTileOccupancy?.blocksAt?.(x,z,radius) ||
        window.DevRandomRuinTileOccupancy?.solidAt?.(x,z,radius)),
      makeStoneMaterial:()=>window.ProceduralFurniture.makePartMaterial({
        materialTexture:'carved_smooth.png',materialLighting:'unlit',color:'#514b43',
        materialFillEnabled:true,materialFillColor:'#514b43',materialFillMode:'always',
      }),
    }); // Visible stone faces reveal the generated phrase only while its trigger is occupied.
    const glyphs=inscription?.group?.children?.filter(node=>node.userData?.melodyNoteIndex!==undefined)||[]; // Ordered ink planes drive the same white/yellow/green/red glows as cave scores.
    const set={id,slotKind:isHallway?'hallway':'room',root,plates,notes:melody,song,inscription,glyphs,
      session:null,melodyState:null,heardNotes:[],attempts:0,mistakes:0,solved:false,solveCount:0,
      flashRemaining:0,flashGlyphIndex:-1,onComplete:typeof slot.onComplete==='function'?slot.onComplete:null}; // Native room ownership and completion callback remain unchanged.
    set.session=composer.createSession(song,{
      lookaheadMs:window.AudioSystem?.metronomeLookaheadMs||0, // Uses the performance transport's 90 ms lookahead when the game's Web Audio adapter is installed.
      clockMs:window.AudioSystem?.metronomeLookaheadMs?()=>window.performance?.now?.()??Date.now():null, // Audio and score glyphs share the same monotonic clock.
      onStop:()=>{window.RuinInteractionAudio?.metronomeStop?.();window.MusicMinigame?.clearPuzzleBeatClock?.();}, // No stale flute clock after the score resets.
      onBeat:beat=>{if(beat.absoluteBeat===0)window.MusicMinigame?.setPuzzleBeatClock?.(song.bpm,beat.whenMs);window.RuinInteractionAudio?.metronomeTick?.(beat);},
       onNote:note=>window.RuinInteractionAudio?.melodyPercussionTick?.(note), // The same note transport drives the high stonebeat percussion; no note pitches are demonstrated.
      onSolved:()=>completeEchoSet(set),
      onChanged:snapshot=>{
        if(snapshot.mistakes>set.mistakes){
          set.flashRemaining=.4;
          set.flashGlyphIndex=snapshot.activeIndex>=0?snapshot.activeIndex:
            Math.min(song.notes.length-1,set.melodyState?.progress||0);
        }
        set.melodyState=snapshot;
        set.mistakes=snapshot.mistakes;
        set.heardNotes=melody.slice(0,snapshot.progress); // Mobile diagnostics show only notes accepted in the current timed cycle.
        if(set.flashRemaining>0&&set.glyphs[set.flashGlyphIndex])
          composer.advanceGlyphGlow?.(set.glyphs[set.flashGlyphIndex],{rejected:true,dt:0});
      }
    });
    set.releaseMelodyCamera=window.MelodyCameraFraming?.register?.({
      area:MAP_ID,plate:plates[0],glyphs,
      isActive:()=>!set.solved&&plates[0].down&&!!set.inscription?.group?.visible,
    }); // Native room, hallway and compound scores use their own live placed glyphs.
    state.chordPlateSets.push(set); // Retain the established composer reference while replacing its internal musical challenge.
    if(isHallway)usedHallways?.add?.(owner.id);
    recordModulePlacement('timedMelodyTrigger',set.slotKind,id,{triggerCount:1,noteCount:melody.length,bpm:song.bpm,hasGlyphDecal:!!inscription});
    return set;
  }

  function roomDoorways(context, room) {
    return (context.meta?.doorways||[]).map((door,index)=>({door,index})).filter(entry=>entry.door?.from===room.id||entry.door?.to===room.id); // Shared room-connectivity query keeps lock-room selection independent from any one compound recipe.
  }

  function roomDoorway(context, room) {
    const entry=roomDoorways(context,room)[0];
    return entry?doorwayWorld(context.meta,entry.door,entry.index):null;
  }

  function buildLockableDoorModule(context, room, options = {}) {
    const doorway=options.doorway||roomDoorway(context,room);
    if(!doorway)return null;
    const support=sampleSupport(doorway.x,doorway.z);
    if(!support)return null;
    const generatedMechanismId=options.standalone?null:nearestGeneratedStoneDoorMechanism(context,doorway); // Reuse the real threshold door outside the freestanding lab fixture.
    const thickness=.18,height=1.9,width=Math.max(.9,doorway.width*.82);
    let panel=null,blockerId=null;
    if(!generatedMechanismId){
      const geometry=doorway.axis==='x'
        ? sharedBoxGeometry(thickness,height,width)
        : sharedBoxGeometry(width,height,thickness);
      panel=naturalizeStone(new THREE.Mesh(geometry,makeBasic(0x808080)));
      panel.name='dev_ruin_modular_lock_door_'+room.id;
      panel.position.set(doorway.x,Number(support.y)+height*.5+(options.startOpen===false?0:height+.18),doorway.z);
      panel.userData.devRandomRuinModularDoor=true;
      state.group.add(panel);
      blockerId='devruin-modular-door-'+room.id;
    }
    const module={
      id:'lock-door-'+room.id,roomId:String(room.id),doorway,panel,baseY:Number(support.y)+height*.5,
      openY:Number(support.y)+height*.5+height+.18,progress:options.startOpen===false?0:1,targetOpen:options.startOpen!==false,
      blockerId,width,height,generatedMechanismId,
    };
    if(blockerId){
      panel.userData.devRuinFootprintManaged=true; // Moves vertically, so it gets an explicit enabled() footprint instead of the static mesh scan.
      window.DevRandomRuinTileOccupancy?.addSolidBox?.(blockerId,doorway.axis==='x'
        ? {cx:doorway.x,cz:doorway.z,halfX:thickness*.6,halfZ:width*.5}
        : {cx:doorway.x,cz:doorway.z,halfX:width*.5,halfZ:thickness*.6},
        ()=>module.progress<.72,SCOPE);
    }
    state.lockDoors.push(module);
    if(panel)window.DevRandomRuinFurniturePieces?.attachSeal?.(panel,()=>module.targetOpen||module.progress>.5?1:0); // ruinDoorSeal: red while the encounter holds it shut.
    setLockDoorOpen(module,options.startOpen!==false);
    recordModulePlacement('lockableStoneDoor','doorway',module.id,{roomId:String(room.id),reusesGeneratedDoor:!!generatedMechanismId,generatedMechanismId});
    return module;
  }

  function setLockDoorOpen(module, open) {
    if(!module)return false;
    module.targetOpen=open!==false;
    if(module.generatedMechanismId)window.DevRandomRuin?.setMechanismTarget?.(module.generatedMechanismId,module.targetOpen?1:0); // The encounter lock and the visible/generated doorway now share one authoritative door state.
    return true;
  }

  function buildStoneCanopyModule(context, room, anchor = null, options = {}) {
    const bounds=roomBounds(context.meta,room);
    const support=anchor?sampleSupport(anchor.x,anchor.z):roomPatch(context,room,3.4,2.8);
    const x=anchor?.x??support?.centerX,z=anchor?.z??support?.centerZ,baseY=Number(anchor?.topY??support?.y);
    if(!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(baseY))return null;
    const roofY=baseY+1.72;
    let width=Math.min(3.2,Math.max(2.2,(bounds.maxX-bounds.minX)*.35));
    let depth=Math.min(2.6,Math.max(1.8,(bounds.maxZ-bounds.minZ)*.28));
    const occlude=options.occludePoint; // Optional target makes this otherwise-generic canopy large enough to be a real line-of-fire blocker for a composed puzzle.
    if(occlude&&Number.isFinite(Number(occlude.x))&&Number.isFinite(Number(occlude.z))&&Number.isFinite(Number(occlude.y))){
      const eyeY=baseY+1.18,targetY=Number(occlude.y),denom=targetY-eyeY;
      if(Math.abs(denom)>.05){
        const t=Math.max(0,Math.min(1,(roofY-eyeY)/denom));
        const crossX=x+(Number(occlude.x)-x)*t,crossZ=z+(Number(occlude.z)-z)*t;
        const roomMaxW=Math.max(1.8,(bounds.maxX-bounds.minX)-.5),roomMaxD=Math.max(1.8,(bounds.maxZ-bounds.minZ)-.5);
        width=Math.min(roomMaxW,Math.max(width,Math.abs(crossX-x)*2+.8));
        depth=Math.min(roomMaxD,Math.max(depth,Math.abs(crossZ-z)*2+.8));
      }
    }
    // Canopies sit on whatever anchor they were given (often a raised rope
    // balcony); the slab must not hang into head height over any neighbouring
    // floor. Shrink toward the anchor until every covered point has headroom,
    // otherwise skip the canopy.
    const headroomOk=(w,d)=>{
      for(let i=0;i<=4;i++)for(let j=0;j<=4;j++){
        const support=sampleSupport(x+(i/4-.5)*w,z+(j/4-.5)*d);
        if(support&&Number(support.y)>roofY-.11-CANOPY_MIN_HEADROOM)return false;
      }
      return true;
    };
    let fit=[1,.85,.7].find(scale=>headroomOk(width*scale,depth*scale));
    if(fit==null)return null;
    width*=fit;depth*=fit;
    const root=new THREE.Group();
    root.name='dev_ruin_stone_canopy_'+room.id;
    const slab=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(width,.22,depth),makeBasic(0x808080)));
    slab.position.set(x,roofY,z);slab.userData.devRandomRuinStoneCanopy=true;slab.userData.cameraObstacle=true;root.add(slab);
    const postOffsets=[[-width*.42,-depth*.38],[width*.42,-depth*.38]];
    for(const [dx,dz] of postOffsets){
      const post=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.22,1.7,.22),makeBasic(0x808080)));
      post.position.set(x+dx,baseY+.85,z+dz);root.add(post);
    }
    state.group.add(root);
    const module={id:'canopy-'+room.id,roomId:String(room.id),root,slab,x,z,roofY,width,depth,occludesTarget:!!occlude};
    state.canopies.push(module);
    recordModulePlacement('stoneCanopy','room',module.id,{roomId:String(room.id)});
    return module;
  }

  function buildCeilingGlyphModule(context,room,anchor,options={}) {
    const ceilingBase=Number(context.meta?.floorSurfaceY)||0,wallHeight=Number(context.meta?.wallHeight)||3;
    const ceilingY=ceilingBase+wallHeight; // Actual textured-ceiling/wall-top datum; no -0.34 floating target translation.
    const x=Number(anchor?.x),z=Number(anchor?.z);
    if(!Number.isFinite(x)||!Number.isFinite(z))return null;
    const visual=window.DevRandomRuinCeilingTargetVisuals?.create?.(
      {sharedBoxGeometry,makeBasic,naturalizeStone},
      {parent:state.group,name:'dev_ruin_modular_ceiling_glyph_'+room.id+'_'+state.ceilingGlyphs.length,x,y:ceilingY,z}
    );
    if(!visual)return null;
    visual.object.userData.devRandomRuinModularGlyph=true;
    const glyph={id:'ceiling-glyph-'+room.id+'-'+state.ceilingGlyphs.length,roomId:String(room.id),mesh:visual.object,hitMesh:visual.hitMesh,visual,ceilingY,active:false,hitCount:0,onActivate:typeof options.onActivate==='function'?options.onActivate:null,message:options.message||'Ceiling glyph struck.'};
    state.ceilingGlyphs.push(glyph);
    recordModulePlacement('ceilingProjectileGlyph','ceiling',glyph.id,{roomId:String(room.id)});
    return glyph;
  }

  function buildBalconyRopeElevatorComposer(context,rng,usedRooms) {
    const candidates=shuffle(usableRoomCandidates(context).filter(room=>!usedRooms.has(room.id)&&deepestSunkenRegionForRoom(context,room)),rng);
    for(const room of candidates){
      const elevator=buildCyclingElevatorModule(context,room,{startActive:false,cycleSeconds:8,reserveAnnex:true,topRise:COMPOUND_ELEVATOR_TOP_RISE});
      if(!elevator)continue;
      const landing={mesh:elevator.mesh,x:elevator.x,z:elevator.z,width:elevator.width,depth:elevator.depth,baseY:elevator.topTopY-elevator.height,topY:elevator.topTopY};
      const rope=buildRopeSwing(context,rng,usedRooms,{room,endPlatform:landing,idSuffix:'elevator'});
      if(!rope){removeCyclingElevator(elevator);continue;} // Without its rope chain the lift has no purpose here; withdrawing it keeps the pit free (a leftover lift here once shared a pit with a later ambient one).
      const glyph=buildCeilingGlyphModule(context,room,{x:elevator.x,z:elevator.z},{onActivate:()=>activateCyclingElevator(elevator),message:'Ceiling glyph struck — the stone lift starts moving.'});
      if(!glyph){elevator.active=true;return rope;}
      const canopy=buildStoneCanopyModule(context,room,rope.startPlatform,{occludePoint:{x:glyph.mesh.position.x,y:glyph.mesh.position.y+glyph.visual.hitOffsetY,z:glyph.mesh.position.z}}); // Balcony roof is dimensioned from the actual target ray, so it physically prevents the shortcut shot before the rope crossing.

      let lowerShell=null,ossuary=null,nextDoorMechanismId=null;
      if(elevator.annexBounds&&elevator.annexDoorway){
        const annexOwner={...room,id:String(room.id)+'-sunken-annex'};
        lowerShell=buildSunkenRoomShell(context,annexOwner,elevator.annexBounds,elevator.annexDoorway,elevator.lowerFloorY);
        nextDoorMechanismId=onwardGeneratedStoneDoorMechanism(context,room,{x:rope.startPlatform.x,z:rope.startPlatform.z}); // Completion may only open a generated doorway belonging to this room; branched ruins can no longer unlock an unrelated distant door.
        if(lowerShell){
          ossuary=buildOssuaryChordComposer(context,rng,annexOwner,{
            roomId:annexOwner.id,
            bounds:elevator.annexBounds,
            doorway:elevator.annexDoorway,
            onComplete:()=>{if(nextDoorMechanismId)window.DevRandomRuin?.setMechanismTarget?.(nextDoorMechanismId,1);},
          });
        }
      }

      const module={id:'balcony-rope-elevator-'+room.id,roomId:String(room.id),rope,elevator,glyph,canopy,lowerShell,ossuary,nextDoorMechanismId};
      state.ropeElevatorComposers.push(module);
      recordModulePlacement('balconyRopeElevatorComposer','room',module.id,{
        roomId:String(room.id),
        wires:['ropeTraverse','stoneCanopy','ceilingProjectileGlyph','cyclingElevator'].concat(ossuary?['sunkenRoomShell','lockableStoneDoor','sarcophagusSpawner','melodyEchoTrigger']:[]),
        opensUpstairsMechanism:nextDoorMechanismId||null,
      });
      return rope;
    }
    return null;
  }

  function deepestSunkenRegionForRoom(context,room) {
    return (context.meta?.plateauModel?.regions||[])
      .filter(region=>region?.kind==='sunkenFloor'&&String(region.sourceRoomId)===String(room.id)&&Number(region.level)<0)
      .sort((a,b)=>Number(a.level)-Number(b.level))[0]||null; // Most-negative tier is preferred so a cycling platform can expose a genuinely deep lower stop.
  }

  function sunkenRegionHasMechanism(context,bounds) {
    let found=false;
    context.root?.traverse?.(object=>{
      if(found)return;
      const type=object.userData?.previewMotion?.type;
      if(!type||type==='stoneDoor')return;
      const box=new THREE.Box3().setFromObject(object);
      if(box.isEmpty())return;
      found=box.max.x>bounds.minX-.3&&box.min.x<bounds.maxX+.3&&box.max.z>bounds.minZ-.3&&box.min.z<bounds.maxZ+.3;
    });
    return found;
  }

  // The widest sunken region not nested inside another one: its rim is the
  // room's own floor, which is where a lift's top stop has to meet.
  function outermostSunkenRegionForRoom(context,room) {
    const regions=(context.meta?.plateauModel?.regions||[]).filter(region=>region?.kind==='sunkenFloor'&&String(region.sourceRoomId)===String(room.id)&&Number(region.level)<0);
    const inside=(a,b)=>a!==b&&Number(a.col)>=Number(b.col)&&Number(a.row)>=Number(b.row)&&Number(a.col)+Number(a.w)<=Number(b.col)+Number(b.w)&&Number(a.row)+Number(a.h)<=Number(b.row)+Number(b.h);
    return regions.filter(region=>!regions.some(other=>inside(region,other))).sort((a,b)=>Number(b.w)*Number(b.h)-Number(a.w)*Number(a.h))[0]||null;
  }

  function buildCyclingElevatorModule(context,room,options={}) {
    const region=options.region||deepestSunkenRegionForRoom(context,room);
    if(!region)return null;
    const cs=worldCellSize(context.meta),step=Math.abs(Number(context.meta?.plateauModel?.stepHeight)||.42);
    const topFloorY=Number(context.meta?.floorSurfaceY)||0,lowerFloorY=options.lowerFloorY??(topFloorY+Number(region.level)*step);
    const topRise=Math.max(.05,Number(options.topRise)||.05); // The lab can ride the same lift from a flat floor to an elevated stop.
    if(topFloorY+topRise-lowerFloorY<.65)return null;
    const regionBounds={
      minX:PAD+Number(region.col)*cs,maxX:PAD+(Number(region.col)+Number(region.w))*cs,
      minZ:PAD+Number(region.row)*cs,maxZ:PAD+(Number(region.row)+Number(region.h))*cs,
    };
    const regionWidth=regionBounds.maxX-regionBounds.minX,regionDepth=regionBounds.maxZ-regionBounds.minZ;
    // A pit V50 already furnished (treasure moat bridge, nested-puzzle
    // bridge, moving dais) gets no lift: a basin-wide platform there buried
    // or duplicated that machinery and served no purpose.
    const liftReject=reason=>{if(options.ambientLift===true)state.liftRejects.push(String(room.id)+': '+reason);return null;};
    if(String(region.purpose||'').startsWith('core_treasure'))return liftReject('treasure moat');
    if(sunkenRegionHasMechanism(context,regionBounds))return liftReject('V50 machinery in pit');
    let x=(regionBounds.minX+regionBounds.maxX)*.5,z=(regionBounds.minZ+regionBounds.maxZ)*.5;
    let width=Math.max(1.5,regionWidth-.16),depth=Math.max(1.5,regionDepth-.16),annexBounds=null,annexDoorway=null,liftEnd=null;
    if(options.ambientLift===true){
      // Standalone lift: a 2.2u platform at the end of the pit that meets
      // open rim floor, so it is the way back up from whatever waits below.
      const size=Math.min(cfg('ambientLift.size',AMBIENT_LIFT_SIZE),regionWidth-.2,regionDepth-.2);
      if(size<1.5||Math.max(regionWidth,regionDepth)<size+2.2)return liftReject('pit too small');
      const ends=[
        {axis:'x',sign:-1,x:regionBounds.minX+.1+size*.5,z,rimX:regionBounds.minX-.45,rimZ:z},
        {axis:'x',sign:1,x:regionBounds.maxX-.1-size*.5,z,rimX:regionBounds.maxX+.45,rimZ:z},
        {axis:'z',sign:-1,x,z:regionBounds.minZ+.1+size*.5,rimX:x,rimZ:regionBounds.minZ-.45},
        {axis:'z',sign:1,x,z:regionBounds.maxZ-.1-size*.5,rimX:x,rimZ:regionBounds.maxZ+.45},
      ].filter(end=>(end.axis==='x'?regionWidth:regionDepth)>=size+2.2);
      liftEnd=ends.find(end=>{const s=DS.sampleSupport(end.rimX,end.rimZ,{minY:topFloorY-.2,maxY:topFloorY+.2});return !!s&&Math.abs(Number(s.y)-topFloorY)<.15;})||null;
      if(!liftEnd)return liftReject('no open rim');
      x=liftEnd.x;z=liftEnd.z;width=depth=size;
    }
    if(options.reserveAnnex===true){
      const longAxis=regionWidth>=regionDepth?'x':'z';
      if((longAxis==='x'?regionWidth:regionDepth)<6.1||(longAxis==='x'?regionDepth:regionWidth)<3.8)return null;
      if(longAxis==='x'){
        width=Math.min(2.8,regionWidth*.40);depth=Math.min(regionDepth-.22,3.5);
        x=regionBounds.minX+.12+width*.5;
        const minX=x+width*.5+.28,maxX=regionBounds.maxX-.16;
        const roomDepth=Math.min(regionDepth-.26,4.3),centerZ=(regionBounds.minZ+regionBounds.maxZ)*.5;
        annexBounds={minX,maxX,minZ:centerZ-roomDepth*.5,maxZ:centerZ+roomDepth*.5};
        annexDoorway={id:'sunken-annex-door-'+room.id,axis:'x',x:minX,z:centerZ,width:1.05,from:'elevator',to:'ossuary'};
      }else{
        depth=Math.min(2.8,regionDepth*.40);width=Math.min(regionWidth-.22,3.5);
        z=regionBounds.minZ+.12+depth*.5;
        const minZ=z+depth*.5+.28,maxZ=regionBounds.maxZ-.16;
        const roomWidth=Math.min(regionWidth-.26,4.3),centerX=(regionBounds.minX+regionBounds.maxX)*.5;
        annexBounds={minX:centerX-roomWidth*.5,maxX:centerX+roomWidth*.5,minZ,maxZ};
        annexDoorway={id:'sunken-annex-door-'+room.id,axis:'z',x:centerX,z:minZ,width:1.05,from:'elevator',to:'ossuary'};
      }
      if(!annexBounds||annexBounds.maxX-annexBounds.minX<3.0||annexBounds.maxZ-annexBounds.minZ<3.0)return null;
    }
    const height=.26;
    const mesh=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(width,height,depth),makeBasic(0x808080)));
    mesh.name='dev_ruin_cycling_elevator_'+room.id;
    const topTopY=topFloorY+topRise,bottomTopY=lowerFloorY+.08; // Compound rope elevators can begin conspicuously above step height; standalone elevators retain floor-flush tops.
    mesh.position.set(x,topTopY-height*.5,z);state.group.add(mesh);
    const module={
      id:'cycling-elevator-'+room.id,roomId:String(room.id),mesh,x,z,width,depth,height,region,regionBounds,annexBounds,annexDoorway,
      topTopY,bottomTopY,lowerFloorY,progress:0,active:options.startActive===true,elapsed:0,cycleSeconds:Math.max(5,Number(options.cycleSeconds)||8),
      liftEnd,chest:null,
    };
    if(liftEnd){
      // The payoff below: a chest at the far end of the pit floor, facing the lift.
      const far=liftEnd.axis==='x'
        ?{x:liftEnd.sign<0?regionBounds.maxX-.7:regionBounds.minX+.7,z,yaw:liftEnd.sign<0?-Math.PI/2:Math.PI/2}
        :{x,z:liftEnd.sign<0?regionBounds.maxZ-.7:regionBounds.minZ+.7,yaw:liftEnd.sign<0?Math.PI:0};
      module.chest=window.DevRandomRuinDungeonChests?.create?.({id:module.id+'-chest',parent:state.group,x:far.x,y:lowerFloorY,z:far.z,tier:cfg('ambientLift.chestTier',1),yaw:far.yaw})||null;
      if(module.chest)state.elevatorChests.push(module.chest);
    }
    const surfaceId=module.id+'-surface';
    DS.registerSurface({
      id:surfaceId,scope:SCOPE,
      bounds:{minX:x-width*.5,maxX:x+width*.5,minZ:z-depth*.5,maxZ:z+depth*.5},
      topY:()=>module.topTopY+(module.bottomTopY-module.topTopY)*module.progress,
      enabled:()=>mesh.visible!==false,priority:24,
    });
    state.surfaceIds.add(surfaceId);
    state.cyclingElevators.push(module);
    recordModulePlacement('cyclingElevator','sunkenFloor',module.id,{roomId:String(room.id),depth:+(topFloorY-lowerFloorY).toFixed(3),reservesAnnex:!!annexBounds});
    return module;
  }

  function removeCyclingElevator(module) {
    if(!module)return;
    const index=state.cyclingElevators.indexOf(module);
    if(index>=0)state.cyclingElevators.splice(index,1);
    const surfaceId=module.id+'-surface';
    DS.remove?.(surfaceId);state.surfaceIds.delete(surfaceId);
    module.mesh?.parent?.remove?.(module.mesh);
    if(module.chest){module.chest.group?.parent?.remove?.(module.chest.group);const i=state.elevatorChests.indexOf(module.chest);if(i>=0)state.elevatorChests.splice(i,1);}
    state.modulePlacements=state.modulePlacements.filter(record=>record.slotId!==module.id);
  }

  function activateCyclingElevator(module) {
    if(!module)return false;
    module.active=true;module.elapsed=0;module.progress=0;
    return true;
  }

  function buildSunkenRoomShell(context,room,bounds,doorway,floorY) {
    if(!bounds||!doorway)return null;
    const root=new THREE.Group();
    root.name='dev_ruin_sunken_ossuary_shell_'+room.id;
    state.group.add(root);
    const thickness=.18,height=2.15,gap=Math.max(.9,doorway.width),centerX=(bounds.minX+bounds.maxX)*.5,centerZ=(bounds.minZ+bounds.maxZ)*.5;
    const wallRecords=[];
    const addWall=(name,x,z,w,d)=>{
      const wall=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(w,height,d),makeBasic(0x808080)));
      wall.name=name;wall.position.set(x,floorY+height*.5,z);root.add(wall);
      wallRecords.push({name,wall}); // Collision comes from the shared footprint scan of this visible wall mesh.
    };
    const xSpan=bounds.maxX-bounds.minX,zSpan=bounds.maxZ-bounds.minZ;
    addWall('modular_ossuary_north_'+room.id,centerX,bounds.minZ,xSpan,thickness);
    addWall('modular_ossuary_south_'+room.id,centerX,bounds.maxZ,xSpan,thickness);
    addWall('modular_ossuary_west_'+room.id,bounds.minX,centerZ,thickness,zSpan);
    addWall('modular_ossuary_east_'+room.id,bounds.maxX,centerZ,thickness,zSpan);
    const sideName=doorway.axis==='x'
      ? (Math.abs(doorway.x-bounds.minX)<Math.abs(doorway.x-bounds.maxX)?'west':'east')
      : (Math.abs(doorway.z-bounds.minZ)<Math.abs(doorway.z-bounds.maxZ)?'north':'south');
    const sideRecord=wallRecords.find(record=>record.name==='modular_ossuary_'+sideName+'_'+room.id);
    if(sideRecord){
      sideRecord.wall.parent?.remove?.(sideRecord.wall);
      disposeOwnedGeometry(sideRecord.wall.geometry);sideRecord.wall.material?.dispose?.();
    }
    if(doorway.axis==='x'){
      const lower=(doorway.z-gap*.5)-bounds.minZ,upper=bounds.maxZ-(doorway.z+gap*.5);
      if(lower>.2)addWall('modular_ossuary_'+sideName+'_a_'+room.id,doorway.x,bounds.minZ+lower*.5,thickness,lower);
      if(upper>.2)addWall('modular_ossuary_'+sideName+'_b_'+room.id,doorway.x,doorway.z+gap*.5+upper*.5,thickness,upper);
    }else{
      const lower=(doorway.x-gap*.5)-bounds.minX,upper=bounds.maxX-(doorway.x+gap*.5);
      if(lower>.2)addWall('modular_ossuary_'+sideName+'_a_'+room.id,bounds.minX+lower*.5,doorway.z,lower,thickness);
      if(upper>.2)addWall('modular_ossuary_'+sideName+'_b_'+room.id,doorway.x+gap*.5+upper*.5,doorway.z,upper,thickness);
    }
    const ceiling=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(xSpan,.18,zSpan),makeBasic(0x808080)));
    ceiling.name='dev_ruin_sunken_ossuary_ceiling_'+room.id;ceiling.position.set(centerX,floorY+height+.09,centerZ);root.add(ceiling);
    const module={id:'sunken-room-shell-'+room.id,roomId:String(room.id),root,bounds:{...bounds},doorway:{...doorway},floorY};
    state.sunkenRoomShells.push(module);
    recordModulePlacement('sunkenRoomShell','sunkenFloor',module.id,{roomId:String(room.id)});
    return module;
  }

  function generatedStoneDoorMechanisms(context) {
    const doors=[]; // Shared door inventory lets independent glyph gates use nearest-door semantics while compound traversal can deliberately choose an onward door.
    context.root?.traverse?.(object=>{
      if(object?.userData?.previewMotion?.type!=='stoneDoor'||!object.userData?.mechanismId)return;
      object.updateWorldMatrix?.(true,true);
      const box=new THREE.Box3().setFromObject(object);if(box.isEmpty())return;
      const center=box.getCenter(new THREE.Vector3());
      doors.push({id:String(object.userData.mechanismId),doorwayId:object.userData.doorwayId||null,x:center.x,z:center.z});
    });
    return doors;
  }

  function nearestGeneratedStoneDoorMechanism(context,point) {
    let best=null;
    for(const door of generatedStoneDoorMechanisms(context)){
      const distance=Math.hypot(door.x-point.x,door.z-point.z);
      if(!best||distance<best.distance)best={...door,distance};
    }
    return best?.id||null;
  }

  function onwardGeneratedStoneDoorMechanism(context,room,startPoint) {
    const generated=generatedStoneDoorMechanisms(context);
    const authoredDoorways=roomDoorways(context,room).map(entry=>doorwayWorld(context.meta,entry.door,entry.index));
    const localDoors=[];
    for(const doorway of authoredDoorways){
      let best=null;
      for(const door of generated){
        const matchDistance=Math.hypot(door.x-doorway.x,door.z-doorway.z);
        if(matchDistance>Math.max(1.25,Math.min(2.1,doorway.width*.4)))continue;
        if(!best||matchDistance<best.matchDistance)best={...door,matchDistance};
      }
      if(best&&!localDoors.some(door=>door.id===best.id))localDoors.push(best);
    }
    let onward=null;
    for(const door of localDoors){
      const distance=Math.hypot(door.x-startPoint.x,door.z-startPoint.z);
      if(distance<1.8)continue; // Exclude the entrance-side threshold, but never escape this room's actual doorway graph.
      if(!onward||distance>onward.distance)onward={...door,distance};
    }
    return onward?.id||null;
  }

  function sarcophagusPlacements(context, room, explicitBounds = null) {
    const b=explicitBounds||roomBounds(context.meta,room),cx=(b.minX+b.maxX)*.5,cz=(b.minZ+b.maxZ)*.5;
    const inset=Math.min(.7,Math.max(.42,Math.min(b.maxX-b.minX,b.maxZ-b.minZ)*.18));
    return [
      {x:b.minX+inset,z:cz-.9,yaw:Math.PI/2,spawnX:b.minX+inset,spawnZ:cz-.9},
      {x:b.minX+inset,z:cz+.9,yaw:Math.PI/2,spawnX:b.minX+inset,spawnZ:cz+.9},
      {x:b.maxX-inset,z:cz-.9,yaw:-Math.PI/2,spawnX:b.maxX-inset,spawnZ:cz-.9},
      {x:b.maxX-inset,z:cz+.9,yaw:-Math.PI/2,spawnX:b.maxX-inset,spawnZ:cz+.9},
    ];
  }

  function buildSarcophagusSpawnerModule(context,rng,room,options={}) {
    const root=new THREE.Group();root.name='dev_ruin_sarcophagus_set_'+room.id;state.group.add(root);
    const coffins=[];
    for(const [index,p] of sarcophagusPlacements(context,room,options.bounds||null).entries()){
      const support=sampleSupport(p.x,p.z);if(!support)continue;
      const body=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.72,1.75,.52),makeBasic(0x808080)));
      body.position.set(p.x,Number(support.y)+.875,p.z);body.rotation.y=p.yaw;body.name='dev_ruin_sarcophagus_body_'+room.id+'_'+index;root.add(body);
      const panel=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.58,1.55,.12),makeBasic(0x808080)));
      panel.position.set(0,0,.32);panel.userData.devRuinFootprintIgnore=true;body.add(panel); // Moving stone covers never leave a stationary ghost collider when they slide open.
      coffins.push({index,body,panel,closedY:0,openY:1.62,progress:0,spawnX:p.spawnX,spawnZ:p.spawnZ,emergeX:p.x+Math.sin(p.yaw)*.82,emergeZ:p.z+Math.cos(p.yaw)*.82,floorY:Number(support.y),spawnStarted:false,activated:false,spawned:false,creature:null,released:false,spawnError:null}); // Skeletons start inside stone, then step onto the clear room floor when the cover retracts.
    }
    if(coffins.length<2){disposeObject(root);return null;}
    const bounds=options.bounds||roomBounds(context.meta,room);
    const module={id:'sarcophagi-'+room.id,roomId:String(options.roomId||room.id),root,coffins,activated:false,spawnStarted:false,spawnCount:0,tier:Math.max(0,Number(options.tier)||1),autoActivateRadius:Math.max(0,Number(options.autoActivateRadius)||0),center:{x:(bounds.minX+bounds.maxX)*.5,z:(bounds.minZ+bounds.maxZ)*.5}};
    state.sarcophagusModules.push(module);
    recordModulePlacement('sarcophagusSpawner','room',module.id,{roomId:String(room.id),count:coffins.length});
    return module;
  }

  async function activateSarcophagusSpawner(module, targetCoffin = null) {
    if(!module||!state?.sarcophagusModules.includes(module))return false;
    const ownerState=state; // Retains session ownership across awaited character builds so rerolls cannot inherit old skeletons.
    const targets=targetCoffin?[targetCoffin]:module.coffins; // Standalone coffins wake independently; scripted ossuary encounters can still wake the entire set.
    let started=false;
    for(const coffin of targets){
      if(!module.coffins.includes(coffin)||coffin.spawnStarted)continue;
      coffin.spawnStarted=true;module.spawnStarted=true;started=true;
      const px=coffin.spawnX*(Number(deps?.TILE)||1),py=coffin.spawnZ*(Number(deps?.TILE)||1); // Spawn at the stone-box center first; AI waits for the panel to retract.
      try{
        const creature=await window.MinionCombat?.makeEntity?.({
          speciesId:'harlyao-skeleton',name:'Harlyao Skeleton',tier:module.tier,x:px,y:py,zoneId:MAP_ID,
          scene:ownerState?.context?.scene,grid:ownerState?.context?.grid,cols:ownerState?.context?.cols,rows:ownerState?.context?.rows,weaponMetalKey:'nativeCopper',
          extra:{homeX:px,homeY:py,state:'idle',devRandomRuinSarcophagus:true,ruinNoLoot:ownerState.context.noLoot===true},
        });
        if(creature&&state===ownerState&&inRuin()&&ownerState.sarcophagusModules.includes(module)){
          creature.surfaceYOverride=()=>{ // Keeps this reusable humanoid on the live DynamicSurfaces tier while it walks around a sunken/moving ruin instead of snapping to the flat building grid.
            const tile=Math.max(1e-6,Number(deps?.TILE)||1);
            const support=DS.sampleSupport?.(creature.x/tile,creature.y/tile,{minY:-8,maxY:12,pad:.02});
            return Number.isFinite(Number(support?.y))?Number(support.y):NaN;
          };
          const initialSurfaceY=Number(creature.surfaceYOverride());
          if(Number.isFinite(initialSurfaceY)){
            creature.avatarRef?.group?.position && (creature.avatarRef.group.position.y=initialSurfaceY+(Number(creature.halfHeight)||0));
            creature.groundShadow?.position && (creature.groundShadow.position.y=initialSurfaceY+(Number(deps?.characterGroundShadowSurfaceOffset?.())||0));
          }
          ownerState.spawnedMinions.add(creature);
          coffin.creature=creature;coffin.spawned=true;module.spawnCount++;
        }else{
          disposeSpawnedMinion(creature);
          if(state===ownerState)coffin.spawnError='Skeleton could not be created';
        }
      }catch(error){
        coffin.spawnError=String(error?.message||error);
        console.warn('[Random Test Ruin] sarcophagus skeleton spawn failed',error);
      }
      if(state!==ownerState||!ownerState.sarcophagusModules.includes(module))return false;
      coffin.activated=true; // Only this coffin opens, after its own asynchronous skeleton spawn has settled.
      module.activated=module.coffins.every(candidate=>candidate.activated);
    }
    return started;
  }

  function buildOssuaryChordComposer(context,rng,room,options={}) {
    const roomId=String(options.roomId||room.id),owner={...room,id:roomId};
    const bounds=options.bounds||roomBounds(context.meta,room);
    const lockDoor=buildLockableDoorModule(context,owner,{startOpen:true,doorway:options.doorway||null});
    const sarcophagi=buildSarcophagusSpawnerModule(context,rng,owner,{tier:1,bounds,roomId});
    const chord=buildChordPlateSet(context,rng,{kind:'room',owner,bounds,onComplete:()=>{
      setLockDoorOpen(lockDoor,true);
      try{options.onComplete?.();}catch(error){console.warn('[Random Test Ruin] ossuary completion signal failed',error);}
    }});
    if(!lockDoor||!sarcophagi||!chord)return null;
    const module={id:'ossuary-composer-'+roomId,roomId,bounds,lockDoor,sarcophagi,chord,entered:false,completed:false};
    state.ossuaryComposers.push(module);
    recordModulePlacement('ossuaryComposer','room',module.id,{roomId,wires:['lockableStoneDoor','sarcophagusSpawner','melodyEchoTrigger']});
    return module;
  }

  function buildHallwayGlyphGate(context,hall,usedHallways) {
    const axis=hall.axis==='z'?'z':'x',cs=worldCellSize(context.meta);
    const longStart=PAD+(axis==='x'?Number(hall.col):Number(hall.row))*cs;
    const longLength=(axis==='x'?Number(hall.w):Number(hall.h))*cs;
    const crossStart=PAD+(axis==='x'?Number(hall.row):Number(hall.col))*cs;
    const crossWidth=(axis==='x'?Number(hall.h):Number(hall.w))*cs;
    const point=axis==='x'
      ? {x:longStart+longLength*.58,z:crossStart+crossWidth*.5}
      : {x:crossStart+crossWidth*.5,z:longStart+longLength*.58};
    const mechanismId=nearestGeneratedStoneDoorMechanism(context,point);
    if(!mechanismId)return null;
    const owner={id:'hallway-'+hall.id};
    const glyph=buildCeilingGlyphModule(context,owner,point,{onActivate:()=>window.DevRandomRuin?.setMechanismTarget?.(mechanismId,1),message:'Ceiling glyph struck — a nearby stone door grinds open.'});
    if(!glyph)return null;
    usedHallways.add(hall.id);
    recordModulePlacement('hallwayGlyphGate','hallway',hall.id,{glyphId:glyph.id,opensMechanism:mechanismId});
    return glyph;
  }

  function buildSwappableHallwayModules(context,rng,usedHallways) {
    const allowChains=context.puzzleOptions?.ropeChain!==false; // Optional rope traversal stays available; removed wall-fire/poison courses cannot be selected.
    const candidates=shuffle((context.meta?.hallways||[]).filter(hall=>!usedHallways.has(hall.id)&&(hall.axis==='x'?Number(hall.w):Number(hall.h))>=5),rng);
    const selected=candidates.slice(0,Math.min(2,candidates.length)); // Keep two independent hallway module slots, but use only the existing rope, melody and glyph mechanics.
    for(const hall of selected){
      const roll=rng();
      const builders=allowChains&&roll<.33
        ? [()=>buildRopeChainHallway(context,rng,hall,usedHallways),()=>buildChordPlateSet(context,rng,{kind:'hallway',owner:hall},usedHallways),()=>buildHallwayGlyphGate(context,hall,usedHallways)]
        : roll<.65
          ? [()=>buildChordPlateSet(context,rng,{kind:'hallway',owner:hall},usedHallways),()=>buildHallwayGlyphGate(context,hall,usedHallways),...allowChains?[()=>buildRopeChainHallway(context,rng,hall,usedHallways)]:[]]
          : [()=>buildHallwayGlyphGate(context,hall,usedHallways),()=>buildChordPlateSet(context,rng,{kind:'hallway',owner:hall},usedHallways),...allowChains?[()=>buildRopeChainHallway(context,rng,hall,usedHallways)]:[]];
      for(const build of builders)if(build())break;
    }
  }

  function doorwayCrossing(door, from, to) {
    if (!from || !to) return null;
    if (door.axis === 'x') {
      const a=from.x-door.x,b=to.x-door.x;
      if (a===0 || b===0 || a*b>0 || Math.abs(to.x-from.x)<1e-6) return null;
      const t=(door.x-from.x)/(to.x-from.x);
      if(t<0||t>1)return null;
      const crossZ=from.z+(to.z-from.z)*t;
      if(Math.abs(crossZ-door.z)>door.width*.5+.3)return null;
      return {x:door.x,z:crossZ,side:Math.sign(b)||1};
    }
    const a=from.z-door.z,b=to.z-door.z;
    if(a===0||b===0||a*b>0||Math.abs(to.z-from.z)<1e-6)return null;
    const t=(door.z-from.z)/(to.z-from.z);
    if(t<0||t>1)return null;
    const crossX=from.x+(to.x-from.x)*t;
    if(Math.abs(crossX-door.x)>door.width*.5+.3)return null;
    return {x:crossX,z:door.z,side:Math.sign(b)||1};
  }

  function safeCheckpointPoint(point) {
    if(!point||![point.x,point.y,point.z].every(Number.isFinite))return null;
    for(const offset of [[0,0],[.35,0],[-.35,0],[0,.35],[0,-.35],[.7,0],[-.7,0],[0,.7],[0,-.7]]){
      const x=point.x+offset[0],z=point.z+offset[1];
      const support=DS.sampleSupport?.(x,z,{minY:point.y-.45,maxY:point.y+.45,pad:.02});
      if(support&&!ropeChainPitAt(x,z,support.y)&&!ropeBlockedAt(x,z,ROPE_COLLISION_RADIUS,support.y))return {x,z,y:support.y};
    }
    return null;
  }

  function activateCheckpoint(id, point, announce = true, fixedStoryY = null) {
    if (!state || !point) return false;
    const storyY=Number.isFinite(fixedStoryY)?fixedStoryY:point.y;
    const final=safeCheckpointPoint({...point,y:storyY})||(id==='ruin-entry'?clonePoint(point):null);
    if(!final)return false; // Never replace a good checkpoint with an unsupported doorway or another story.
    state.checkpoints.active={id,point:final,at:performance.now()};
    state.checkpoints.triggered.add(id);
    state.checkpoints.activationCount++;
    if(announce)deps?.showToast?.('Checkpoint',true);
    return true;
  }

  function doorwayProximity(door, point) {
    if (!door || !point) return null;
    const normalDistance = door.axis === 'x' ? Math.abs(point.x - door.x) : Math.abs(point.z - door.z);
    const crossDistance = door.axis === 'x' ? Math.abs(point.z - door.z) : Math.abs(point.x - door.x);
    if (normalDistance > 1.05 || crossDistance > door.width * .5 + .3) return null;
    const sideValue = door.axis === 'x' ? point.x - door.x : point.z - door.z;
    return { x:point.x, z:point.z, side:Math.sign(sideValue) || 1 };
  }

  function updateDoorwayCheckpoints() {
    if(globalThis.RuinCheckpointTravel?.isActive?.()){state.lastPlayerWorld=playerWorld();return;} // Legacy doorway saves cannot beat a white brazier.
    const nowPoint=playerWorld();
    if(!nowPoint||state.activeRope||state.flight||deps.player?._freeJump){state.lastPlayerWorld=null;return;}
    nowPoint.y=window.DevRandomRuin?.getPlayerGroundSupportY?.()??nowPoint.y;
    const previous=state.lastPlayerWorld;
    if(previous){
      const jumped=Math.hypot(nowPoint.x-previous.x,nowPoint.z-previous.z)>.75;
      for(const door of state.checkpoints.doorways){
        if(state.ropeChains.some(chain=>chain.doorIds?.has?.(door.id)))continue; // Externally authored chains have no V50 hallway doorway list. // A rope hallway's endpoints use its own mutually replacing checkpoints.
        const crossing=doorwayCrossing(door,previous,nowPoint);
        const proximity=!crossing&&jumped?doorwayProximity(door,nowPoint):null;
        const trigger=crossing||proximity;
        if(!trigger)continue;
        const side=trigger.side||1;
        const lastSide=state.checkpoints.lastDoorSide.get(door.id);
        if(!crossing&&lastSide===side)continue;
        const inset=.72;
        const point=door.axis==='x'
          ? {x:door.x+side*inset,z:trigger.z,y:nowPoint.y}
          : {x:trigger.x,z:door.z+side*inset,y:nowPoint.y};
        if(activateCheckpoint(door.id,point,true,nowPoint.y)){
          state.checkpoints.lastDoorSide.set(door.id,side);
          break;
        }
      }
    }
    state.lastPlayerWorld=nowPoint;
  }

  function clearPlayerAfflictions(player) {
    const rs=window.ResourceSystem;
    if(!player||!rs?.AFFLICTIONS||typeof rs.removeAffliction!=='function')return;
    for(const id of Object.keys(rs.AFFLICTIONS)){
      const amount=Number(rs.getAffliction?.(player,id))||0;
      if(amount>0)rs.removeAffliction(player,id,amount+1);
    }
    rs.enforceCaps?.(player);
  }

  function restorePlayerScene(context) {
    const scene=context?.scene;
    if(!scene)return;
    const objects=[deps?.playerMesh,deps?.playerGroundShadow,deps?.toolHolder,deps?.reticleMesh,deps?.reticleCircleMesh,deps?.reticleRingMesh,deps?.reticleWavyGroup].filter(Boolean);
    for(const object of objects){
      object.parent?.remove?.(object);
      scene.add(object);
    }
  }

  function respawnAtCheckpoint(reason='death') {
    if(!inRuin()||!state?.checkpoints?.active||!deps?.player)return false; // Canonical game respawn calls this for every death source; never hijack deaths after leaving the test ruin.
    const whitePoint=globalThis.RuinCheckpointTravel?.activeRespawnPoint?.();
    let checkpoint=whitePoint?{id:'white-fire',point:whitePoint}:state.checkpoints.active; // Death, rope falls and other resets use the same saved white flame.
    const context=state.context;
    for(const composer of composers){
      try{composer.onPlayerDeath?.(state.kit,reason);}catch(error){console.warn('[Random Test Ruin] composer death reset failed',error);}
    }
    deps.setCurrentArea?.(MAP_ID);
    deps.setCurrentBuildingMapId?.(MAP_ID);
    restorePlayerScene(context);
    clearPlayerAfflictions(deps.player);
    deps.player.health=Math.max(1,Math.round((Number(deps.player.maxHealth)||1)*.5));
    if(Number.isFinite(Number(deps.player.maxStamina)))deps.player.stamina=Number(deps.player.maxStamina);
    if(Number.isFinite(Number(deps.player.maxFooting)))deps.player.footing=Number(deps.player.maxFooting);
    if(deps.player.exhaustion){deps.player.exhaustion.active=false;deps.player.exhaustion.blackStamina=100;}
    deps.player.prone=false;
    if(deps.player.staggered)deps.player.staggered={active:false,direction:null,endsAt:0};
    deps.player.invulnUntil=performance.now()+CHECKPOINT_INVULN_MS;
    window.PlayerJump?.reset?.(); // A raised landing or rope flight must release its height before the checkpoint takes over.
    // Checkpoint activation and respawn use the same physical support validation.
    const landing=safeCheckpointPoint(checkpoint.point)||safeCheckpointPoint(state.checkpoints.active.point)||safeCheckpointPoint(state.entryCheckpointPoint);
    if(landing)checkpoint={...checkpoint,point:landing};
    if(!landing){
      state.flight=null;
      if(state.activeRope){state.activeRope.attached=false;state.activeRope.braking=false;}
      state.activeRope=null;
      for(const rope of state.ropes)restoreRopeGeometry(rope);
      restoreRopeEquipment();
      state.checkpoints.lastReason='no-supported-checkpoint';
      return false; // Let canonical recovery run rather than report an unsupported spawn as successful.
    }
    setPlayerWorld(checkpoint.point,true,true);
    window.CompanionDowned?.reviveAll?.({reason:'player-respawn',teleport:'deferred'}); // Plasm, obelisk and rope deaths call this directly, skipping respawnPlayer's revive.
    state.flight=null;
    if(state.activeRope){state.activeRope.attached=false;state.activeRope.braking=false;}
    state.activeRope=null;
    for(const rope of state.ropes)restoreRopeGeometry(rope); // Restore unoccupied traversal ropes on death.
    restoreRopeEquipment();
    state.lastPlayerWorld=clonePoint(checkpoint.point);
    deps._snapCameraTarget?.();
    deps.refreshActionBar?.();
    deps.showToast?.('Returned to the last ruin checkpoint.',true);
    state.checkpoints.respawnCount++;
    state.checkpoints.lastReason=String(reason||'death');
    return true;
  }

  function buildCheckpoints(context) {
    const entry=supportPoint(context.spawn.x,context.spawn.z,0);
    state.entryCheckpointPoint=clonePoint(entry); // Entrance fallback for invalid saved landings.
    state.checkpoints={
      active:null,
      doorwayCount:(context.meta?.doorways||[]).length,
      doorways:(context.meta?.doorways||[]).map((door,index)=>doorwayWorld(context.meta,door,index)),
      triggered:new Set(),
      activationCount:0,
      respawnCount:0,
      lastReason:null,
      lastDoorSide:new Map(), // Used only to suppress duplicate skipped-frame proximity activation on the same side of a doorway.
    };
    activateCheckpoint('ruin-entry',entry,false);
    state.lastPlayerWorld=playerWorld()||entry;
  }

  // Primitives handed to external composers; everything stays owned by this
  // runtime's state so clearState() disposes composer output too.
  function composerKit() {
    return {
      SCOPE, PAD, THREE,
      get state(){ return state; },
      get deps(){ return deps; },
      group:()=>state.group,
      sampleSupport, supportPoint, roomBounds, worldCellSize, doorwayWorld, roomDoorways, usableRoomCandidates,
      createPlatform, removePlatform, pointInsidePlatform,
      createRopeTraversalBetween, createRopeObject, disposeRopeObject, ropeArcClear, ropeReachAmplitude, platformBlocksAt, ropeBobAt, updateRopeVisual, clonePoint,
      registerProjectileTarget:target=>{state.projectileTargets.push(target);return target;},
      ropeLavaStrip:(cx,cz,y,length,width,axis)=>hazardAreaIsOpenFloor(cx,cz,y,length,width,axis)?createVisibleRopeLavaHazard(cx,cz,y,length,width,axis):null,
      ropeConstants:{ROPE_GRAB_ABOVE_LAUNCH,ROPE_DESTINATION_RISE,ROPE_MIN_LENGTH,ROPE_COLLISION_RADIUS,ROPE_MAX_ANGLE},
      naturalizeStone, makeBasic, sharedBoxGeometry, sharedCylinderGeometry, disposeObject,
      recordModulePlacement,
      playerWorld, setPlayerWorld,
      playKurrayaPlateNote, playStoneUnlockKchunk, playLavaSizzle,
      lavaMaterial:()=>state.lavaMaterial||(state.lavaMaterial=createLavaMaterial()),
      lavaSurfaceGeometry,
      registerSurface:definition=>{DS.registerSurface({scope:SCOPE,...definition});state.surfaceIds.add(definition.id);},
      generatedStoneDoorMechanisms, onwardGeneratedStoneDoorMechanism,
      ownsPlayerMotion:()=>!!(state?.activeRope||state?.flight),
      sunkenRegionsForRoom:(context,room)=>(context.meta?.plateauModel?.regions||[]).filter(region=>region?.kind==='sunkenFloor'&&String(region.sourceRoomId)===String(room.id)&&Number(region.level)<0),
    };
  }

  function registerComposer(composer) {
    if(!composer||composers.includes(composer))return false;
    composers.push(composer);
    return true;
  }

  function buildAuthoredLabMechanism(context,kind,center,switchSite=null) {
    const id='lab-'+kind; // Used for this fixture's registration and teardown.
    const key=window.DevRuinSingleRoomTrial.AUTHORED_MECHANISMS[kind];
    const puzzle=window.FurniturePuzzleRuntime;
    const group=window.AuthoredFurniture?.buildGroup?.(context.labFurniture,0x80766a);
    if(!group||!puzzle)return null;
    const bombTube=kind==='witchBombTube';
    const floor=Number(sampleSupport(center.x,center.z)?.y)||0;
    group.position.set(center.x,bombTube?context.ceilingY-.035:floor,center.z);
    group.userData.devRuinFootprintIgnore=true; // Animated collision and support are owned by the furniture runtime.
    state.group.add(group);
    if(!puzzle.registerNode(MAP_ID,{id,key},group))return null;
    if(bombTube&&!window.HronalWitchBombs?.registerDispenser?.(MAP_ID,id,group,group.userData.furniturePuzzle)){
      puzzle.unregisterNode(MAP_ID,id);
      return null;
    }
    if(bombTube){
      const stand=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.68,.92,.68),makeBasic(0x7a746b))); // A waist-high stone mount places the projectile switch where a player can aim.
      stand.name='lab-witch-bomb-target-pedestal';
      stand.position.set(switchSite?.x??center.x,floor+.46,switchSite?.z??center.z-1.35);
      if(switchSite)stand.rotation.y=Math.atan2(-switchSite.faceX,-switchSite.faceZ);
      stand.userData.devRuinFootprintIgnore=true;state.group.add(stand);
      const marker=naturalizeStone(new THREE.Mesh(sharedBoxGeometry(.56,.54,.12),makeBasic(0x7a746b)));
      marker.name='lab-witch-bomb-projectile-target';
      marker.position.set(0,.16,-.375);marker.userData.devRuinFootprintIgnore=true;stand.add(marker);
      window.FurniturePatternSurfaces?.attachStoneSignal?.(marker,{
        face:'front',width:.42,height:.42,idleColor:'#ffae62',activeColor:'#65ffaf',
      }); // The glyph stays recognizable as a repeatable ranged trigger.
      const owner=state; // A projectile from a previous lab generation cannot activate a later room's tube.
      state.projectileTargets.push({id:id+'-projectile-target',object:marker,hitMesh:marker,active:false,
        hittable:()=>state===owner&&inRuin(),
        onHit:()=>{if(state===owner&&inRuin())window.HronalWitchBombs?.dispenseFromMechanism?.(group);}
      });
    }else state.controls.push({
      kind:id,object:group,promptRoot:group,point:{...center,y:floor},range:2,priority:35,claimAction1:true,
      label:'Toggle Pillar Bridge',onPress:()=>puzzle.toggleMechanism(MAP_ID,id),
    });
    return {id,dispose:()=>puzzle.unregisterNode(MAP_ID,id)};
  }

  function buildSingleMechanism(context, source, kind, rng) {
    const bounds=roomBounds(context.meta,source); // Uses the V50 room's coordinates for placement and collision.
    let center={x:(bounds.minX+bounds.maxX)/2,z:(bounds.minZ+bounds.maxZ)/2}; // Anchor for mechanisms with no normal hallway or pit.
    let labLayout=null; // Mobile debug lists the exact standalone hardware sites.
    if(['ceilingGlyph','witchBombTube'].includes(kind)&&window.RuinPuzzleSlots){
      const S=window.RuinPuzzleSlots,alloc=S.create({bounds},{seed:context.seed,id:'lab-'+kind,
        walkable:p=>!!sampleSupport(p.x,p.z)&&!window.DevRandomRuinTileOccupancy?.blocksAt?.(p.x,p.z,.1)});
      const pick=alloc.pick({id:kind,hx:.52,filter:p=>kind!=='witchBombTube'||S.DIRECTIONS.some(([dx,dz])=>
        [1,1.35].every(d=>alloc.isReached({x:p.x+dx*d,z:p.z+dz*d})))});
      if(!pick)throw Error('No reachable standalone '+kind+' site');
      center={x:pick.x,z:pick.z};
      let switchSite=null;
      if(kind==='witchBombTube'){
        const dir=S.DIRECTIONS.find(([dx,dz])=>[1,1.35].every(d=>alloc.isReached({x:center.x+dx*d,z:center.z+dz*d})));
        switchSite={x:center.x+dir[0]*1.35,z:center.z+dir[1]*1.35,faceX:-dir[0],faceZ:-dir[1]};
      }
      labLayout={kind,site:center,switchSite};
    }
    const complete=()=>{state.singleRoomSolved=true;}; // Signal fixtures report completion through the same lab diagnostics.
    let fixture;
    switch(kind){
      case 'stoneDoor': {
        const doorway={x:center.x,z:center.z,axis:'x',width:2.2}; // Freestanding doorway leaves the arena exit clear.
        fixture=buildLockableDoorModule(context,source,{doorway,startOpen:false,standalone:true});
        if(fixture){
          fixture.panel.updateWorldMatrix?.(true,true);
          const focusBox=new THREE.Box3().setFromObject(fixture.panel); // Preserve the lab door's closed position even after opening.
          const control={kind:'labStoneDoor',object:fixture.panel,promptRoot:fixture.panel,focusBox,floorY:fixture.baseY-fixture.height*.5,point:{...center,y:Number(context.meta.floorSurfaceY)||0},range:2,priority:30,claimAction1:true,touchIcon:'🚪',
            label:'Toggle Stone Door',onPress:()=>{setLockDoorOpen(fixture,!fixture.targetOpen);complete();}};
          state.controls.push(control);
        }
        break;
      }
      case 'ceilingGlyph':
        fixture=buildCeilingGlyphModule(context,source,center,{onActivate:complete});
        break;
      case 'melodyPlate':
        fixture=buildChordPlateSet(context,rng,{kind:'room',owner:source,onComplete:complete});
        break;
      case 'safePathGrid': {
        const strip={...source,id:'lab-safe-path',axis:'x',row:source.row+2,h:source.h-4}; // The central strip substitutes for an ordinary corridor.
        fixture=buildSafePathGrid(context,rng,new Set(),[strip]);
        break;
      }
      case 'stoneCanopy':
        fixture=buildStoneCanopyModule(context,source);
        break;
      case 'cyclingLift': {
        const region={col:source.col+Math.floor(source.w/2)-2,row:source.row+Math.floor(source.h/2)-2,w:4,h:4}; // Four V50 cells give riders a bounded platform.
        fixture=buildCyclingElevatorModule(context,source,{region,lowerFloorY:Number(context.meta.floorSurfaceY)||0,topRise:1.65,startActive:true});
        break;
      }
      case 'sarcophagus':
        fixture=buildSarcophagusSpawnerModule(context,rng,source,{tier:1,autoActivateRadius:SARCOPHAGUS_WAKE_RADIUS});
        break;
      case 'ropeSwing':
        fixture=buildRopeSwing(context,rng,new Set(),{room:source});
        break;
      case 'ropePump':
      case 'ropeTransfer':
        fixture=window.DevRandomRuinRopeVariants?.buildStandalone?.(state.kit,context,rng,new Set(),kind==='ropePump'?'pump':'chain');
        break;
      case 'pillarBridge':
      case 'witchBombTube':
        fixture=buildAuthoredLabMechanism(context,kind,center,labLayout?.switchSite);
        break;
      default: {
        const composer=composers.find(candidate=>candidate.fixtureKinds?.includes(kind)); // Only the selected composer may run in this room.
        fixture=composer?.buildFixture?.(state.kit,context,kind);
        if(fixture)state.singleRoomComposer=composer;
      }
    }
    if(!fixture)throw new Error('Could not place '+kind+' in the lab chamber.');
    state.singleRoomChallenge={id:fixture.id||kind,kind,slotLayout:labLayout,ready:true,linked:true,dispose:fixture.dispose};
    window.DevRandomRuinTileOccupancy?.scanSolids?.(state.group,SCOPE);
  }

  // One real V50 room with exactly one playable dungeon challenge.
  function buildSingleRoomTrial(context,rng){
    const source=context.meta?.rooms?.[0],selection=context.singleRoomTrial; // Frozen generator choice, including across solvability retries.
    if(context.meta?.rooms?.length!==1||!source||!selection?.kind)throw new Error('Puzzle Lab requires exactly one V50 room.');
    if(selection.mode==='mechanism')return buildSingleMechanism(context,source,selection.kind,rng);
    const Challenge=window.RuinLayerChallenges; // Reuses the multi-floor game's actual puzzle implementation.
    const nativeKind=window.DevRuinSingleRoomTrial?.NATIVE_VARIANTS?.[selection.kind]||null; // Native V50 trial fixtures keep their own authoritative controls and mechanism state.
    if(!nativeKind&&selection.kind!=='findBlocks'&&!Challenge?.TYPES?.includes(selection.kind))throw new Error('Missing playable puzzle type '+selection.kind);
    if(nativeKind){
      const fixture=context.meta?.singleRoomNative,mechanism=window.DevRandomRuin?.mechanismInfo?.(fixture?.mechanismId);
      if(fixture?.kind!==nativeKind||!mechanism?.root||!mechanism.gated)
        throw new Error('Selected native V50 puzzle was not mounted: '+selection.kind+' · fixture '+(fixture?.kind||'missing')+' · mechanism '+(mechanism?'ungated':'missing')); // Mobile diagnostics distinguish wrong family, ungated mechanism and missing V50 fixture.
      const owner=state; // Native selection and completion belong to this one reroll's context.
      const trial={id:fixture.mechanismId,kind:selection.kind,ready:true,linked:true,solved:false,disposed:false,
        nativeFixture:fixture,
        tick(){
          if(trial.disposed||trial.solved||state!==owner||!inRuin())return;
          const active=window.DevRandomRuin?.mechanismInfo?.(fixture.mechanismId);
          if(active?.progress>=.98){
            trial.solved=true;owner.singleRoomSolved=true;
            deps?.showToast?.('Native V50 puzzle complete! The test room awards no loot.',true);
          }
        },
        dispose(){trial.disposed=true;},
      };
      state.singleRoomChallenge=trial;
      return; // No secondary RuinLayerChallenges construct; V50's original scene/hitboxes already own this puzzle.
    }
    const bounds=roomBounds(context.meta,source); // V50's exact scaled room footprint, without a second layout generator.
    const room={id:'single-room-lab',x:bounds.minX,z:bounds.minZ,w:bounds.maxX-bounds.minX,d:bounds.maxZ-bounds.minZ};
    const entry=String(context.meta?.entrance?.side||'west').toLowerCase();
    const side=({north:'S',south:'N',east:'W',west:'E'})[entry]||'E'; // The far bank / targets face away from the room entrance.
    const centerX=room.x+room.w*.5,centerZ=room.z+room.d*.5;
    const floorY=Number(sampleSupport(centerX,centerZ)?.y??context.meta?.floorSurfaceY??0);
    if(selection.kind==='findBlocks'){
      const owner=state; // The compound room must not write a solved result after a reroll.
      const challenge=window.DevRuinFindBlocks?.create?.({
        THREE,kit:state.kit,context,room,y:floorY,
        isActive:()=>state===owner&&inRuin(),
        onSolved:()=>{owner.singleRoomSolved=true;deps?.showToast?.('Find the Blocks complete! No loot awarded.',true);},
      });
      if(!challenge)throw new Error('Find the Blocks runtime was not loaded.');
      state.singleRoomChallenge=challenge;
      window.DevRandomRuinTileOccupancy?.scanSolids?.(state.group,SCOPE);
      return;
    }
    if(selection.kind==='statueDefense'&&(room.w<18||room.d<18))throw new Error('Key Statue defense needs an 18 x 18 room.');
    if(selection.kind==='ropeChain'){
      const pit=Challenge.ropePitForRoom(room,side); // The identical pit-bank sizing used by playable shaft wings.
      if(!pit)throw new Error('The generated chamber cannot fit a rope-chain crossing.');
      const cs=worldCellSize(context.meta);let count=0; // Tracks deactivated V50 supports so the abyss is genuinely floorless.
      for(const [col,row] of context.meta.floorCells||[]){
        const x=PAD+(Number(col)+.5)*cs,z=PAD+(Number(row)+.5)*cs;
        if(x<=pit.minX+.01||x>=pit.maxX-.01||z<=pit.minZ+.01||z>=pit.maxZ-.01)continue;
        const support=DS.sampleSupport?.(x,z,{scope:context.floorScope,minY:-6,maxY:10,pad:0});
        if(support?.id==='devruin-floor-'+col+','+row&&support.record){
          DS.registerSurface({...support.record,enabled:false});
          state.ropeChainDisabledSurfaces.push(support.record);count++;
        }
        const tile=context.grid?.[Math.floor(z)]?.[Math.floor(x)];
        if(tile){state.ropeChainPitTiles.push({tile,original:tile.bottomless});tile.bottomless=true;}
      }
      if(!count)throw new Error('The rope-chain puzzle did not expose floorless cells.');
      const pitId='dev_ruin_single_room_abyss'; // The same surface ledger cleans this up on reroll or leaving.
      DS.registerPit({id:pitId,scope:SCOPE,bounds:pit});state.surfaceIds.add(pitId);
      window.DevRandomRuin?.excludeFloorShellArea?.(pit); // The seam-repair mesh must not put stone under the authored rope abyss, even when viewed below its fog mask.
      const fog=new THREE.Mesh(new THREE.PlaneGeometry(pit.maxX-pit.minX,pit.maxZ-pit.minZ),makeBasic(0x08090b));
      fog.name=pitId+'_mask';fog.rotation.x=-Math.PI/2;
      fog.position.set((pit.minX+pit.maxX)*.5,floorY+.18,(pit.minZ+pit.maxZ)*.5);
      fog.userData.devRuinFootprintIgnore=true;fog.userData.devRandomRuinBottomlessFog=true;
      state.group.add(fog); // Opaque mask hides original V50 floor art; registered pit owns gameplay.
    }
    const owner=state; // A fast reroll cannot receive late puzzle callbacks from the old room.
    const removeControl=control=>{const i=owner.controls.indexOf(control);if(i>=0)owner.controls.splice(i,1);};
    state.singleRoomChallenge=Challenge.compose({
      THREE,parent:state.group,room,y:floorY,id:'single-room-'+context.seed,kind:selection.kind,side,
      mapId:MAP_ID,standaloneRoom:true,ruinSeed:context.seed,
      ...(selection.kind==='statueDefense'?{theme:context.theme||null,lichColor:context.lichColor||null}:{}), // Picks the arena's corner braziers or pools.
      slotStart:{x:side==='E'?room.x+.65:side==='W'?room.x+room.w-.65:centerX,z:side==='S'?room.z+.65:side==='N'?room.z+room.d-.65:centerZ},
      slotWalkable:(x,z)=>{const h=sampleSupport(x,z)?.y;return Number.isFinite(h)&&Math.abs(h-floorY)<.14&&!window.DevRandomRuinTileOccupancy?.blocksAt?.(x,z,.1,{worldY:floorY+.1});},
      noLoot:context.noLoot===true,ruinTier:context.tier??null, // Puzzle Lab uses its explicitly selected ruin tier when present.
      isActive:()=>state===owner&&inRuin(),
      onSolved:()=>{owner.singleRoomSolved=true;deps?.showToast?.('Puzzle complete! The test room awards no loot.',true);},
      getPlayerPosition:playerWorld,
      getPlayerY:()=>window.DevRandomRuin?.getPlayerGroundSupportY?.()??playerWorld()?.y??floorY,
      addControl:control=>owner.controls.push(control),removeControl,
      showToast:(message,ok)=>deps?.showToast?.(message,ok),
    });
    window.DevRandomRuinTileOccupancy?.scanSolids?.(state.group,SCOPE);
  }

  function buildForContext(context) {
    clearState();
    const group=new THREE.Group();
    group.name='dev_random_ruin_simple_puzzles';
    group.userData.devRandomRuinSimplePuzzles=true;
    context.scene.add(group);
    state={
      context,
      root:context.root,
      group,
      controls:[],
      safeGrids:[],
      ropeChains:[], // Hallway-wide bottomless gaps traversed exclusively by midair rope catches.
      ropeChainDisabledSurfaces:[], // Original V50 supports restored on clear so rerolls cannot strand floor state.
      ropeChainPitTiles:[], // Existing grid cell flags restored on clear while traversal uses actual DynamicSurfaces pits.
      ropes:[],
      platforms:[], // Static rope platforms (createPlatform); their bodies stop rope flight.
      trapHallways:[],
      chordPlateSets:[],
      lockDoors:[],
      canopies:[],
      ceilingGlyphs:[],
      projectileTargets:[], // Composer-registered projectile targets ({ object, active, onHit, hittable? }).
      cyclingElevators:[],
      elevatorChests:[],
      noClimbSurfaceIds:new Set(),
      liftRejects:[],
      sarcophagusModules:[],
      sunkenRoomShells:[],
      ossuaryComposers:[],
      ropeElevatorComposers:[],
      modulePlacements:[], // Every placed puzzle piece is recorded independently so compound sequences remain inspectable/recomposable.
      spawnedMinions:new Set(), // Owns Harlyao skeletons created by sarcophagus modules so reroll/leave cleanup is deterministic.
      projectiles:[],
      surfaceIds:new Set(),
      activeRope:null,
      ropeHeldToolSnapshot:null, // Restored immediately after release/fall/clear so rope traversal never permanently changes the player's loadout.
      lavaMaterial:null, // Shared animated water-shader material reused by every visible lava hazard in this generated ruin.
      ropeEquipmentHolsterCount:0,
      ropeEquipmentRestoreCount:0,
      flight:null,
      elapsed:0,
      lastPlayerWorld:null,
      checkpoints:null,
      buildSeed:Number(context.seed)||0,
      singleRoomChallenge:null,singleRoomSolved:false,singleRoomError:null, // Compact mobile diagnostics and the in-game runtime snapshot consume these fields.
    };
    buildCheckpoints(context);
    installModularProjectileHook(); // Reusable ceiling glyphs and stone canopies share one projectile seam no matter which procedural composer places them.
    const rng=seededRng((Number(context.seed)||0)^0x7f4a7c15);
    const usedRooms=new Set();
    const usedHallways=new Set(); // The mandatory safe-path crossing claims one hallway so repeating wall traps do not overlap it.
    const options=context.puzzleOptions||{};
    const kit=composerKit();
    state.kit=kit;
    if(context.singleRoomTrial){
      try{buildSingleRoomTrial(context,rng);}catch(error){state.singleRoomError=String(error?.message||error);console.warn('[Puzzle Lab] could not mount puzzle',error);deps?.showToast?.('Puzzle Lab: '+state.singleRoomError,false);}
      updateBadge(true);
      return; // Never run other composers: no additional rooms, chest payoffs, or ambient challenges.
    }
    for(const composer of composers){ // Room-claiming composers run first so standalone modules never take their rooms.
      if(context.hachutu===true&&composer.id!=='hachutuTemple')continue; // Exclusive developer-only content, never mixed with Harlyao composers.
      try{composer.buildRooms?.(kit,context,rng,usedRooms,options);}catch(error){console.warn('[Random Test Ruin] composer buildRooms failed',error);}
    }
    if(context.hachutu===true){
      // The Hachutu composer owns every encounter in its reserved wing. Do not
      // layer Harlyao safe paths, random braziers, or extra rope puzzles on top.
      window.DevRandomRuinTileOccupancy?.scanSolids?.(group,SCOPE);
      updateBadge(true);
      return;
    }
    if(options.safePath!==false){
      const grid=buildSafePathGrid(context,rng,usedHallways);
      if(grid)recordModulePlacement('safePathGrid','hallway',grid.hallId,{mandatoryTraversal:true});
    }
    if(options.ropeSwing!==false){
      let rope=rng()<cfg('moduleChances.balconyRopeElevator',.58)?buildBalconyRopeElevatorComposer(context,rng,usedRooms):null; // Full balcony→rope→glyph→elevator chain is one possible composition, not a dedicated puzzle type.
      if(!rope)rope=window.DevRandomRuinRopeVariants?.buildStandalone?.(kit,context,rng,usedRooms)||null; // Pump-to-height / rope-to-rope rooms (js/dev-random-ruin-rope-variants.js); classic swing otherwise.
      if(!rope)rope=buildRopeSwing(context,rng,usedRooms);
      if(rope){
        recordModulePlacement('ropeTraverse','room',rope.roomId,{ceilingMounted:true});
        const alreadyComposed=state.ropeElevatorComposers.some(module=>module.rope===rope);
        const ropeRoom=(context.meta?.rooms||[]).find(room=>String(room.id)===String(rope.roomId));
        if(!alreadyComposed&&ropeRoom&&rng()<cfg('moduleChances.ropeRoomCanopy',.65))buildStoneCanopyModule(context,ropeRoom,rope.startPlatform); // Standalone rope rooms may independently roll architectural canopy cover.
        if(!alreadyComposed&&ropeRoom){
          for(const composer of composers){ // A standalone rope's far platform gets a payoff (plate→door, chest, lift→balcony).
            try{composer.onStandaloneRope?.(kit,context,rope,ropeRoom,rng);}catch(error){console.warn('[Random Test Ruin] rope payoff failed',error);}
          }
        }
      }
    }
    const freeRooms=shuffle(usableRoomCandidates(context).filter(room=>!usedRooms.has(room.id)),rng);
    const ossuaryIndex=freeRooms.findIndex(room=>roomDoorways(context,room).length===1); // A lock-in composer only claims a cul-de-sac room; standalone modules remain valid in rooms with arbitrary connectivity.
    if(ossuaryIndex>=0&&rng()<cfg('moduleChances.ossuaryChord',.55)){
      const [room]=freeRooms.splice(ossuaryIndex,1);usedRooms.add(room.id);buildOssuaryChordComposer(context,rng,room); // Compound encounter is wiring only; door, sarcophagi and melody-echo trigger remains an independently recorded module.
    }else if(freeRooms.length&&rng()<cfg('moduleChances.chordPlates',.5)){
      const room=freeRooms.shift();usedRooms.add(room.id);buildChordPlateSet(context,rng,{kind:'room',owner:room}); // The same melody-echo module can appear by itself with no skeleton encounter at all.
    }
    if(freeRooms.length&&rng()<cfg('moduleChances.standaloneCanopy',.35)){
      const room=freeRooms.shift();usedRooms.add(room.id);buildStoneCanopyModule(context,room); // Canopies may also appear as standalone architectural cover, independent of ropes.
    }
    if(freeRooms.length&&rng()<cfg('moduleChances.sarcophagi',.3)){
      const room=freeRooms.shift();usedRooms.add(room.id);buildSarcophagusSpawnerModule(context,rng,room,{tier:1,autoActivateRadius:SARCOPHAGUS_WAKE_RADIUS}); // Each coffin wakes when approached; melody plates and locked doors are not required.
    }
    const liftRooms=freeRooms.filter(room=>outermostSunkenRegionForRoom(context,room)&&!state.cyclingElevators.some(elevator=>elevator.roomId===String(room.id))); // One lift per pit room.
    if(liftRooms.length&&(rng()<cfg('moduleChances.ambientLift',.38)||window.__devRuinForceAmbientLift===true)){ // The flag is a headless-test hook; rng() is still drawn first so seeds reproduce.
      const cycleMin=cfg('ambientLift.cycleSecondsMin',7),cycleSeconds=cycleMin+rng()*Math.max(0,cfg('ambientLift.cycleSecondsMax',10)-cycleMin);
      for(const room of liftRooms){
        // Same elevator primitive as ambient traversal: a rim-to-floor lift with a chest below.
        if(!buildCyclingElevatorModule(context,room,{region:outermostSunkenRegionForRoom(context,room),ambientLift:true,startActive:true,cycleSeconds}))continue;
        freeRooms.splice(freeRooms.indexOf(room),1);usedRooms.add(room.id);break;
      }
    }
    buildSwappableHallwayModules(context,rng,usedHallways); // Wall-projectile obstacle courses are retired; hallway slots now prefer useful puzzles.
    for(const composer of composers){ // Late composers take whatever rooms the standalone modules left free.
      try{composer.buildLate?.(kit,context,rng,usedRooms,options);}catch(error){console.warn('[Random Test Ruin] composer buildLate failed',error);}
    }
    window.DevRandomRuinTileOccupancy?.scanSolids?.(group,SCOPE); // Every visible solid this build placed (sarcophagi, ossuary shell, canopy posts, pedestals) collides exactly like V50 props.
    updateBadge(true);
  }

  function updateSafeGrids(now) {
    const player=playerWorld();
    if(!player)return;
    for(const grid of state.safeGrids){
      const revealing=now<grid.revealUntil;
      const idlePulse=grid.revealUntil===0?.5+.5*Math.sin(now*.005):0; // Pedestal throbs until it has been used once, pointing the player at the reveal.
      if(grid.buttonSignal){
        if(grid.buttonSignalActive!==revealing){
          grid.buttonSignal?.setActive(revealing);
          grid.buttonSignalActive=revealing;
        }
        grid.buttonSignal.glyph.material.opacity=revealing?1:.55+.3*idlePulse; // Pulse the rune, not the stone.
      }
      let occupied=null,matrixDirty=false,colorDirty=false,near=false;
      for(const cell of grid.cells){
        const on=Math.abs(player.x-cell.x)<=.34&&Math.abs(player.z-cell.z)<=.34;
        if(on)occupied=cell;
        if(on&&cell.safe)cell.proven=true;
        if(Math.abs(player.x-cell.x)<=1.2&&Math.abs(player.z-cell.z)<=1.2)near=true;
        if(cell.renderDown!==on){
          window.RuinInteractionAudio?.watchPlate?.(cell,on,{size:.65}); // Each individual safe-path stone plate clicks only when physically pressed or released.
          plateInstanceDummy.position.set(cell.x,cell.y+.028-(on?.032:0),cell.z);
          plateInstanceDummy.rotation.set(0,0,0);
          plateInstanceDummy.scale.set(1,1,1);
          plateInstanceDummy.updateMatrix();
          grid.plateBatch.setMatrixAt(cell.index,plateInstanceDummy.matrix);
          if(grid.runeBatch){
            plateInstanceDummy.position.y=cell.y+.068-(on?.032:0); // Glyph follows the real depressed slab.
            plateInstanceDummy.updateMatrix();
            grid.runeBatch.setMatrixAt(cell.index,plateInstanceDummy.matrix);
          }
          cell.renderDown=on;matrixDirty=true;
        }
        const color=now-cell.lastTriggeredAt<260?PLATE_FIRING_COLOR
          :revealing?(cell.safe?PLATE_SAFE_REVEAL_COLOR:PLATE_UNSAFE_REVEAL_COLOR)
          :cell.proven?PLATE_PROVEN_COLOR
          :Number.isFinite(cell.lastTriggeredAt)?PLATE_SCORCHED_COLOR
          :PLATE_IDLE_COLOR;
        if(cell.renderColor!==color){
          plateInstanceColor.setHex(color);
          (grid.runeBatch || grid.plateBatch).setColorAt(cell.index,plateInstanceColor);
          cell.renderColor=color;colorDirty=true; // In browsers the state color belongs to the overlaid glyph; fallback tests retain their old material.
        }
      }
      if(near&&!grid.hinted&&grid.revealUntil===0){
        grid.hinted=true;
        deps?.showToast?.('Trapped pressure plates ahead — use the glowing pedestal to reveal the safe path.',true);
      }
      if(matrixDirty){
        grid.plateBatch.instanceMatrix.needsUpdate=true;
        if(grid.runeBatch)grid.runeBatch.instanceMatrix.needsUpdate=true;
      }
      if(colorDirty){
        const target=grid.runeBatch||grid.plateBatch;
        if(target.instanceColor)target.instanceColor.needsUpdate=true;
      }
      const key=occupied?.key||null;
      if(occupied&&!occupied.safe&&grid.lastPlayerKey!==key&&now-occupied.lastTriggeredAt>=GRID_RETRIGGER_MS){
        occupied.lastTriggeredAt=now;
        grid.triggerCount++;
        window.ResourceSystem?.addAffliction?.(deps.player,'burningHealth',GRID_BURNING);
        deps.showToast?.('Wrong pressure plate — Burning Health!',false);
      }
      grid.lastPlayerKey=key;
    }
  }

  function updateCyclingElevators(dt) {
    const player=playerWorld();
    for(const elevator of state.cyclingElevators){
      const previousTopY=Number.isFinite(elevator.currentTopY)?elevator.currentTopY:elevator.topTopY; // Used to carry a player who was already standing on the platform before this frame's vertical movement.
      const wasRiding=!!(player&&Math.abs(player.x-elevator.x)<=elevator.width*.5-.08&&Math.abs(player.z-elevator.z)<=elevator.depth*.5-.08&&Math.abs(player.y-previousTopY)<=.24);
      if(elevator.active){
        elevator.elapsed+=dt;
        const phase=(elevator.elapsed/elevator.cycleSeconds)*Math.PI*2;
        elevator.progress=(1-Math.cos(phase))*.5; // Smooth top→bottom→top loop with zero velocity at each stop.
      }
      const topY=elevator.topTopY+(elevator.bottomTopY-elevator.topTopY)*elevator.progress;
      elevator.currentTopY=topY;
      elevator.mesh.position.y=topY-elevator.height*.5;
      if(elevator.active)window.RuinInteractionAudio?.watchMovement?.(elevator.mesh,elevator.progress); // Continuous stone lift sounds once per ascent/descent, not every frame.
      if(wasRiding&&Math.abs(topY-previousTopY)>.0001){
        window.DevRandomRuin?.syncPlayerPresentationHeight?.(topY); // Vertical-only rider transfer stays in the canonical ruin elevation authority while X/Z remain ordinary player movement.
      }
      elevator.playerRiding=wasRiding;
    }
  }

  function updateLockDoors(dt) {
    for(const door of state.lockDoors){
      const target=door.targetOpen?1:0;
      door.progress+=Math.max(-dt*1.7,Math.min(dt*1.7,target-door.progress));
      if(!door.panel)continue; // Generated V50 doors animate through the canonical mechanism runtime; only the fallback local panel needs manual transform updates.
      const t=door.progress*door.progress*(3-2*door.progress);
      door.panel.position.y=door.baseY+(door.openY-door.baseY)*t;
    }
  }

  function updateSarcophagusModules(dt) {
    const player=playerWorld();
    const supportY=window.DevRandomRuin?.getPlayerGroundSupportY?.(); // Actual floor elevation wins over animated player-mesh height in multi-storey ruins.
    const playerY=supportY!=null&&Number.isFinite(Number(supportY))?Number(supportY):player?.y;
    for(const module of state.sarcophagusModules){
      if(module.autoActivateRadius>0&&player){
        const radiusSquared=module.autoActivateRadius*module.autoActivateRadius; // Squared distance avoids a square root per dormant coffin per frame.
        for(const coffin of module.coffins){
          if(coffin.spawnStarted)continue;
          if(Number.isFinite(playerY)&&Math.abs(playerY-coffin.floorY)>SARCOPHAGUS_WAKE_VERTICAL_GAP)continue;
          const dx=player.x-coffin.spawnX,dz=player.z-coffin.spawnZ;
          if(dx*dx+dz*dz<=radiusSquared)activateSarcophagusSpawner(module,coffin);
        }
      }
      for(const coffin of module.coffins){
        const target=coffin.activated?1:0; // Approaching one wall coffin cannot open the others across the room.
        coffin.progress+=Math.max(-dt*1.45,Math.min(dt*1.45,target-coffin.progress));
        const t=coffin.progress*coffin.progress*(3-2*coffin.progress);
        coffin.panel.position.y=coffin.closedY+(coffin.openY-coffin.closedY)*t;
        if(coffin.creature&&!coffin.released&&coffin.progress>=.68){
          const tile=Math.max(1,Number(deps?.TILE)||1); // Entity positions are pixels; coffin and collision positions are measured in dungeon tiles.
          const emergeX=Number.isFinite(coffin.emergeX)?coffin.emergeX:coffin.spawnX;
          const emergeZ=Number.isFinite(coffin.emergeZ)?coffin.emergeZ:coffin.spawnZ;
          coffin.creature.x=emergeX*tile;coffin.creature.y=emergeZ*tile; // Clear the permanent solid coffin body before normal hostile collision/pathing begins.
          coffin.creature.homeX=coffin.creature.x;coffin.creature.homeY=coffin.creature.y;
          if(coffin.creature.avatarRef?.group?.position){coffin.creature.avatarRef.group.position.x=emergeX;coffin.creature.avatarRef.group.position.z=emergeZ;}
          if(coffin.creature.groundShadow?.position){coffin.creature.groundShadow.position.x=emergeX;coffin.creature.groundShadow.position.z=emergeZ;}
          deps?.hostileObjects?.add?.(coffin.creature); // Enemy AI begins after the sliding panel clears and the skeleton has a navigable landing.
          coffin.released=true;
        }
      }
    }
  }

  function updateOssuaryComposers() {
    const player=playerWorld();if(!player)return;
    for(const module of state.ossuaryComposers){
      const b=module.bounds;
      const inside=player.x>b.minX+.5&&player.x<b.maxX-.5&&player.z>b.minZ+.5&&player.z<b.maxZ-.5;
      if(inside&&!module.entered){
        module.entered=true;
        setLockDoorOpen(module.lockDoor,false);
        activateSarcophagusSpawner(module.sarcophagi);
        deps?.showToast?.('The stone door seals behind you.',false);
      }
      if(module.chord.solved&&!module.completed){
        module.completed=true;
        setLockDoorOpen(module.lockDoor,true);
      }
    }
  }

  function completeEchoSet(set) {
    if (!set || set.solved) return;
    set.solved = true; set.solveCount++;
    for (const plate of set.plates) plate.signal?.setActive(true); // The carved PNG remains the same stone tint after solving.
    playStoneUnlockKchunk(); // Success is communicated by the physical mechanism, not a text notification.
    try { set.onComplete?.(set); } catch (error) { console.warn('[Random Test Ruin] melody completion failed',error); }
  }

  window.addEventListener('hobunji-kurraya-puzzle-note', event => {
    if (!state || !inRuin() || event.detail?.area !== MAP_ID) return;
    const note=event.detail?.noteIndex; // Only player-entered single notes may advance a ruin melody; the plate's automatic example never emits them.
    if (!Number.isInteger(note) || note<0 || note>=(window.KurrayaPuzzle?.NOTE_CODES?.length ?? 8)) return;
    for (const set of state.chordPlateSets) {
      if(!set.solved)set.session?.note(note,event.detail.pressedAtMs); // Judge physical input time, not the next render frame.
    }
  });

  function updateChordPlateSets(dt) {
    const player=playerWorld();
    for(const set of state.chordPlateSets){
      const plate=set.plates[0];
      const down=!!player&&Math.abs(player.x-plate.x)<=.39&&Math.abs(player.z-plate.z)<=.39
        &&Math.abs(player.y-plate.y)<.75;
      plate.mesh.position.y=plate.y+.03-(down?.035:0);
      if(down&&!plate.down&&!set.solved){
        plate.pressCount++;
        set.attempts++;
        plate.signal?.setActive('pressed'); // The plate reveals its score and metronome, never an audible demonstration.
      }
      if(!set.solved&&!down)plate.signal?.setActive(false);
      plate.down=down;
      window.RuinInteractionAudio?.watchPlate?.(plate.mesh,down);
      set.session?.step(dt,down); // Every note window and missed beat comes from the real-time timed score.
      const snapshot=set.session?.snapshot();
      set.flashRemaining=Math.max(0,set.flashRemaining-Math.max(0,Number(dt)||0));
      for(let i=0;i<set.glyphs.length;i++)
        window.PuzzleCaveMelody?.advanceGlyphGlow?.(set.glyphs[i],{
          current:i===snapshot?.activeIndex,accepted:i<(snapshot?.progress||0),
          rejected:set.flashRemaining>0&&i===set.flashGlyphIndex,dt,
        }); // Keep glyph size fixed: only the soft white/yellow/green/red halo changes.
      set.inscription?.setVisible?.(down);
    }
  }

  function ropeIntent(rope, allowVelocityFallback = false) {
    const player=deps?.player;
    const tile=Math.max(1e-6,Number(deps?.TILE)||1);
    // Game-published, camera-resolved movement intent stays live while the rope runtime owns physical motion; the approach
    // velocity is only a fallback for the one frame an auto-grab happens before movement input has been published.
    return RopeCore.intent(rope,{strength:player?.inputStrength,x:player?.inputX,z:player?.inputY},
      allowVelocityFallback?{vx:(Number(player?.vx)||0)/tile,vz:(Number(player?.vy)||0)/tile}:null,true); // Include world-space stick for steering while preserving the legacy pumping components.
  }

  const fixedBrakeIntent=Object.freeze({forward:0,side:0}); // The shaft brake stops the swing without moving it out of the generated route.
  const ropeSweepBlocked=(from,to,rope)=>sweptRopePoint(from,to,ROPE_COLLISION_RADIUS,rope).blocked; // Each rope determines its story collisions, not another player flight.
  function adjustmentIntent(rope) {
    const camera=deps?.getActiveCamera?.()||window.Combat?.deps?.getActiveCamera?.();
    if(!camera?.getWorldDirection)return ropeIntent(rope);
    const dir=camera.getWorldDirection(ropeDirection); // Reuse visual scratch vector only during adjustment.
    if(!dir||Math.hypot(dir.x,dir.z)<1e-5)return ropeIntent(rope);
    const yaw=Math.atan2(dir.z,dir.x); // Camera forward in player.angle's world X/Z convention.
    deps.player.angle=yaw;
    const facing=deps.setFacingAngle?deps:window.Combat?.deps; // Drive the renderer's actual facing owner as well as the entity angle.
    facing?.setFacingAngle?.(yaw);
    if(rope.shaftRopeId)return fixedBrakeIntent;
    const move=RopeCore.intent({yaw},{strength:deps.player.inputStrength,x:deps.player.inputX,z:deps.player.inputY});
    move.cameraYaw=yaw;
    return move;
  }
  function updateAttachedRope(rope,dt) {
    const intent=rope.braking?adjustmentIntent(rope):ropeIntent(rope);
    if(!rope.braking && intent.strength>0.08 && Number.isFinite(intent.steerX)&&Number.isFinite(intent.steerZ)){
      const facingYaw=Math.atan2(intent.steerZ,intent.steerX); // Rotate the rider toward camera-relative left-stick intention independently of the slower rope swing plane.
      if(deps.player.angle!==facingYaw){
        deps.player.angle=facingYaw; // Only publish a changed facing direction; repeated stick samples do not dirty the portrait.
        const facing=deps.setFacingAngle?deps:window.Combat?.deps;
        facing?.setFacingAngle?.(facingYaw);
      }
    }
    const step=RopeCore.stepAttached(rope,rope.shaftRopeId&&rope.braking?fixedBrakeIntent:intent,dt,ropeSweepBlocked);
    const bob=updateRopeVisual(rope); // Blocked or not, the rider sits at the (safe) bob.
    rope.lastSafeBob=clonePoint(bob);
    setPlayerWorld(bob,true,false);
    deps.player.vx=0;deps.player.vy=0;
    return step;
  }

  function updateIdleRope(rope,dt) {
    if (!rope.burden || !window.HangingRopes?.stepAdoptedBurden?.(rope,dt,ropeSweepBlocked)) RopeCore.stepIdle(rope,dt,ropeSweepBlocked);
    const bob=updateRopeVisual(rope);
    rope.lastSafeBob=clonePoint(bob);
  }

  function updateFlight(dt) {
    const f=state.flight;
    if(!f)return;
    const previous={x:f.x,y:f.y,z:f.z}; // Start of the swept rope-to-rope catch path.
    f.vy-=ROPE_GRAVITY*(window.PlayerAirMotionConfig?.gravityMultiplier?.()??1)*dt; // Only live flight may use future slow-fall buffs; baseline generation retains RopeCore gravity.
    const control=window.PlayerJump?.airControl?.(0.6)||{x:0,z:0}; // Steering while falling never discards the original rope release momentum.
    const next={x:f.x+(f.vx+control.x)*dt,z:f.z+(f.vz+control.z)*dt,y:f.y+f.vy*dt};
    const sweep=sweptRopePoint(f,next);
    if(sweep.blocked){
      f.x=sweep.last.x;f.z=sweep.last.z;f.y=next.y;f.vx=0;f.vz=0; // Hit the same normal-interior solid that ordinary knockback/walking sees; stop horizontal flight and fall in place instead of tunnelling through it.
    }else if(platformBlocksAt(next.x,next.z,next.y)){
      f.y=next.y;f.vx=0;f.vz=0; // Hit a rope platform's side below its top: drop down its face instead of passing into it.
    }else{f.x=next.x;f.z=next.z;f.y=next.y;}
    if(!deps?.player?.prone&&catchAirborneRope(f,previous))return; // Prone victims cannot re-grab another rope while descending.
    const fatalCrossing=crossedRopeChainDeathPlane(f.x,f.z,previous.y,f.y,previous.x,previous.z);
    // The player must die BEFORE sampling floors lower down the same X/Z:
    // a missed upper-story catch could otherwise land on a lower deck and
    // evade the instant-death abyss. Likewise never mistake an overhead
    // support at another level for the intended landing bank.
    if(fatalCrossing){instantRopeChainDeath();return;}
    const support=f.shaftRopeId&&f.vy<=0
      ?DS.sampleSupport?.(f.x,f.z,{minY:f.y-.08,maxY:previous.y+.03,pad:.02}) // A fast fall can cross a full slab between two frames.
      :f.layerRopeChain
        ?DS.sampleSupport?.(f.x,f.z,{minY:f.y-.2,maxY:f.y+.25,pad:.02})
        :sampleSupport(f.x,f.z,f.y+.25);
    if(support&&f.vy<=0&&f.y<=Number(support.y)+.08){
      f.y=Number(support.y);
      setPlayerWorld(f,true,true);
      state.flight=null;
      if (deps?.player?._freeJump === f) {
        const dropWorld=Math.max(0,(f.proneFall?f.proneFallStartY:f.launchGround)-f.y);
        const cliffImpact=f.proneFall?window.HobunjiCliffFallImpact?.resolve?.(deps.player,{
          dropWorld,dropTiers:window.FallSystem?.dropTiers?.(dropWorld)??dropWorld/2.5,
          dirX:0,dirY:0,
        }):null; // Ruin rope flights own external gravity but share the same prone cliff-impact authority.
        if(!cliffImpact)window.FallSystem?.land?.(deps.player,{dropWorld,deliberate:!f.proneFall,source:'ruin rope landing'});
        window.PlayerJump?.reset?.();
        if(!cliffImpact?.lethal)window.DevRandomRuin?.acceptFreeJumpLanding?.(f.y);
      }
      state.lastPlayerWorld=clonePoint(f);
      return;
    }
    if(f.y<-2.5&&!DS.sampleSupport?.(f.x,f.z,{minY:-60,maxY:f.y+.25,pad:.02})){ // Only a fall out of the world returns to the checkpoint; deep pits and lava are fallen into, not teleported out of.
      if(!respawnAtCheckpoint('rope-fall'))window.PlayerDowned?.dieImmediately?.('rope-fall');
      return;
    }
    setPlayerWorld(f,true,false);
    window.PlayerJump?.syncExternalFlight?.(f); // Same physical foot height consumed by the normal jump renderer.
  }

  function updateRopeHazards(now) {
    if(state.activeRope||state.flight)return;
    const player=playerWorld();
    if(!player)return;
    for(const rope of state.ropes){
      const hazard=rope.hazard;
      if(!hazard)continue;
      const along=hazard.axis==='x'?Math.abs(player.x-hazard.cx):Math.abs(player.z-hazard.cz);
      const cross=hazard.axis==='x'?Math.abs(player.z-hazard.cz):Math.abs(player.x-hazard.cx);
      if(along<=hazard.length*.5&&cross<=hazard.width*.5&&
        !pointInsidePlatform(player,rope.startPlatform,.05)&&!pointInsidePlatform(player,rope.endPlatform,.05)&&
        now-hazard.lastBurnAt>1100){
        hazard.lastBurnAt=now;
        window.ResourceSystem?.addAffliction?.(deps.player,'burningHealth',ROPE_FALL_BURNING);
        playLavaSizzle();
      }
    }
  }

  function restoreRopeGeometry(rope) {
    if(rope.attached||rope.burden||!Number.isFinite(rope.restLength))return;
    rope.length=rope.restLength;rope.yaw=rope.restYaw;rope.angle=rope.launchAngle||0;rope.omega=0;rope.braking=false;
    rope.lastSafeBob=clonePoint(updateRopeVisual(rope)); // Synchronize the grip and collision origin.
  }
  function resetDepartedRopes() {
    if(state.activeRope||state.flight||deps.player?._freeJump)return;
    const p=playerWorld();
    if(!p)return;
    const meta=state.context.meta;
    for(const rope of state.ropes){
      if(rope.attached||rope.burden||!Number.isFinite(rope.restLength)||
        (rope.length===rope.restLength&&rope.yaw===rope.restYaw))continue;
      if(!rope.resetBounds){
        const chain=state.ropeChains.find(c=>c.id===rope.ropeChainHallId);
        const room=(meta?.rooms||[]).find(r=>String(r.id)===String(rope.roomId));
        const rooms=window.RuinRoomSystem; // Resolve upper-story furniture through its actual room owner.
        const region=rooms?.glyphRegionAt?.(rope.anchor.x,rope.anchor.y-rope.restLength,rope.anchor.z);
        const regionBounds=region&&region!=='shaft'?rooms.glyphRegionBounds?.(region):null;
        rope.resetBounds=chain?.bounds||regionBounds||(room?roomBounds(meta,room):null);
      }
      const b=rope.resetBounds;
      const y=window.DevRandomRuin?.getPlayerGroundSupportY?.()??p.y;
      if((b&&(p.x<b.minX-.15||p.x>b.maxX+.15||p.z<b.minZ-.15||p.z>b.maxZ+.15||
        (Number.isFinite(b.minY)&&y<b.minY)||(Number.isFinite(b.maxY)&&y>b.maxY)))||
        y>rope.anchor.y+.4||y<rope.anchor.y-rope.maxLength-2)restoreRopeGeometry(rope);
    }
  }
  function updateRopes(now,dt) {
    if(state.lavaMaterial?.uniforms?.uTime)state.lavaMaterial.uniforms.uTime.value=now/1000; // Same animated water shader as ordinary water, recolored for lava.
    updateFlight(dt);
    resetDepartedRopes();
    for(const rope of state.ropes){
      if(rope.attached)updateAttachedRope(rope,dt);
      else if(!state.flight || (rope.burden&&(rope.armed||Math.abs(rope.angle)>.001||Math.abs(rope.omega)>.001)))updateIdleRope(rope,dt); // A struck burden continues its own swing even during the player's airborne flight.
    }
    if(!state.flight)updateRopeHazards(now); // Ground proximity never grabs; only PlayerJump or a release flight calls catchAirborneRope.
    const ropeCamera=deps?.getActiveCamera?.()||null; // One camera lookup updates fire while airborne without affecting rope flight ownership.
    for(const rope of state.ropes)window.RuinRopeTorch?.tick?.(rope.torch,dt,ropeCamera);
  }

  function updateBadge(force=false) {
    if(!state)return;
    const now=performance.now();
    if(!force&&now-lastBadgeAt<250)return; // Diagnostics are human-readable, not simulation state; 4 Hz is plenty and avoids a layout-affecting DOM mutation every frame.
    lastBadgeAt=now;
    const cp=state.checkpoints;
    const torches=window.RuinRopeTorch?.debugSnapshot?.(); // In-game diagnostics expose loaded torch heads and any missing asset on mobile.
    const segment=' · simple G'+state.safeGrids.length+' R'+state.ropes.length+' CP '+cp.triggered.size+'/'+(cp.doorwayCount+1)+(torches?' T'+torches.ready+'/'+torches.total+(torches.lastError?' !torch':''):'');
    window.DevRandomRuin?.setDebugBadgePart?.('simple',segment); // Never compose from a previous badge string.
  }

  function update() {
    const now=performance.now();
    const melodyDt=Math.max(0,(now-lastFrameMs)/1000); // Real elapsed seconds keep beats synchronized on slow mobile frames.
    const dt=Math.min(.05,melodyDt);
    lastFrameMs=now;

    if(!inRuin()){
      if(state)clearState();
      return;
    }
    const context=window.DevRandomRuin?.getRuntimeContext?.()||null;
    if(!context?.root||!context?.scene)return;
    if(!state||state.root!==context.root)buildForContext(context);
    window.RopeFurniture?.flushPending?.(); // Resolve early-loaded authored mounts through this same ruin rope owner once its scene is live.

    updateSafeGrids(now);
    updateChordPlateSets(melodyDt);
    updateCyclingElevators(dt);
    updateLockDoors(dt);
    updateSarcophagusModules(dt);
    updateOssuaryComposers();
    updateRopes(now,dt);
    state.singleRoomChallenge?.tick?.(dt); // Live wing implementations handle inputs and completion, not fake test interactions.
    state.singleRoomChallenge?.animate?.(dt);
    state.singleRoomComposer?.update?.(state.kit,now,dt); // One production composer may own an isolated fixture.
    if(!context.singleRoomTrial)for(const composer of composers){if(context.hachutu===true&&composer.id!=='hachutuTemple')continue;try{composer.update?.(state.kit,now,dt);}catch(error){console.warn('[Random Test Ruin] composer update failed',error);}} // Solo never updates unrelated composers even when they retain internal autonomous timers.
    updateDoorwayCheckpoints();
    updateRopeChainCheckpoints(); // Side checkpoint claims override other doorway updates in the same frame.
    if(state.context?.singleRoomTrial){
      const choice=state.context.singleRoomTrial;
      const error=state.singleRoomError||state.singleRoomChallenge?.error||null; // Async statue asset/encounter failures must appear in the mobile debug badge.
      const phase=error?'ERR '+error:state.singleRoomSolved?'SOLVED':state.singleRoomChallenge?.ready===false?'loading':'active';
      window.DevRandomRuin?.setDebugBadgePart?.('challenge',' · '+choice.kind+' '+phase+' · drops OFF');
      window.DevRandomRuin?.setPuzzleLabStatus?.(error?'error':state.singleRoomSolved?'solved'
        :state.singleRoomChallenge?.ready===false?'loading':'ready',error);
    }else window.DevRandomRuin?.setDebugBadgePart?.('challenge','');
    updateBadge();
  }

  function getRidingRope() {
    return state?.activeRope?.attached && inRuin() ? state.activeRope : null; // Stable identity while the pendulum owns the player.
  }
  function setRiderBrake(rope, held, canceled = false) {
    if (getRidingRope()!==rope || !rope) return false;
    if (!held && !canceled && rope.braking && !rope.shaftRopeId) updateAttachedRope(rope,0); // Capture final aim between frames.
    rope.braking=!!held;
    return true;
  }

  function getInteractionControls() {
    if(!state||!inRuin())return [];
    const controls=state.controls.slice();
    for(const control of state.singleRoomComposer?.controls?.(state.kit)||[])controls.push(control);
    for(const control of (window.DevRandomRuinDungeonChests?.controlsFor?.(state.elevatorChests)||[]))controls.push(control);
    if(!state.context.singleRoomTrial)for(const composer of composers){if(state.context.hachutu===true&&composer.id!=='hachutuTemple')continue;for(const control of (composer.controls?.(state.kit)||[]))controls.push(control);} // No stale composer prompts in isolated mode.
    // Rider controls are projected exclusively through the gameplay action arch.
    return controls;
  }

  function snapshot() {
    if(!state)return {active:false};
    const now=performance.now();
    return {
      active:true,
      seed:state.buildSeed,
      singleRoomChallenge:state.context.singleRoomTrial?{...state.context.singleRoomTrial,solved:state.singleRoomSolved,ready:!!state.singleRoomChallenge&&state.singleRoomChallenge.ready!==false,error:state.singleRoomError||state.singleRoomChallenge?.error||null,ropeError:lastExternalRopeError,attempts:state.singleRoomChallenge?.attempts||0,linked:state.singleRoomChallenge?.linked??false,ropeLinked:state.singleRoomChallenge?.ropeLinked??false,fireLinked:state.singleRoomChallenge?.fireLinked??false,findBlocks:state.singleRoomChallenge?.kind==='findBlocks'?state.singleRoomChallenge.snapshot?.():null,slotLayout:state.singleRoomChallenge?.slotLayout??null,noteCount:state.singleRoomChallenge?.notes?.length||0,targetCount:state.singleRoomChallenge?.targetCount||0}:null, // Defense readiness/errors are asynchronous; don't claim it is ready before authored assets finish loading.
      safeGrids:state.safeGrids.map(grid=>({
        hallId:grid.hallId,
        axis:grid.axis,
        cols:grid.cols,
        rows:grid.rows,
        mandatoryTraversal:true,
        approachSide:grid.approachAtMin?'min':'max',
        entryDoorId:grid.entryDoorId,
        entryMechanismId:grid.entryMechanismId||null,
        buttonPoint:clonePoint(grid.buttonPoint),
        revealMs:Math.max(0,Math.round(grid.revealUntil-now)),
        triggerCount:grid.triggerCount,
        safe:grid.cells.filter(cell=>cell.safe).map(cell=>({key:cell.key,x:+cell.x.toFixed(3),z:+cell.z.toFixed(3)})),
        unsafe:grid.cells.filter(cell=>!cell.safe).map(cell=>({key:cell.key,x:+cell.x.toFixed(3),z:+cell.z.toFixed(3)})),
      })),
      ropes:state.ropes.map(rope=>({
        id:rope.id,roomId:rope.roomId,attached:rope.attached,braking:rope.braking,
        length:+rope.length.toFixed(3),restLength:rope.restLength,restYaw:rope.restYaw,angle:+rope.angle.toFixed(3),omega:+rope.omega.toFixed(3),yaw:+rope.yaw.toFixed(3), steerYawRate:+(rope.steerYawRate||0).toFixed(3), apexSteerDegrees:+((rope.steerApexUsed||0)*180/Math.PI).toFixed(1), // Mobile/browser diagnostics prove movement input changes the live pendulum rather than a canned traversal.
        ceilingY:+rope.ceilingY.toFixed(3),ceilingMounted:rope.mount?.parent===state.group,weaponStowed:!!state.ropeHeldToolSnapshot,
        anchor:clonePoint(rope.anchor),bob:clonePoint(rope.bob),grabPoint:clonePoint(rope.grabPoint),
        bottomY:+(rope.anchor.y-rope.length).toFixed(3),minBobY:+(rope.minBobY||0).toFixed(3),
        thickMesh:rope.mesh?.isMesh===true,brushEnd:!!rope.mesh?.ropeBrushTip,gripProxyInvisible:rope.marker?.material?.colorWrite===false, // Mobile debug snapshot confirms the replacement without a console.
        collisionStops:rope.collisionStops||0,autoGrabCount:rope.autoGrabCount||0,lavaVisible:rope.hazard?.mesh?.visible!==false,
        startTopY:+(rope.startPlatform?.topY||0).toFixed(3),endTopY:+(rope.endPlatform?.topY||0).toFixed(3),
      })),
      ropeChains:state.ropeChains.map(chain=>({hallId:chain.id,axis:chain.axis,bounds:chain.bounds,
        ropeCount:chain.ropes.length,checkpoints:chain.checkpointIds,instantDeath:true,optional:chain.optional===true})),
      flight:state.flight?clonePoint(state.flight):null,
      ropeEquipment:{holstered:state.ropeEquipmentHolsterCount,restored:state.ropeEquipmentRestoreCount,currentlyStowed:!!state.ropeHeldToolSnapshot},
      trapHallways:state.trapHallways.map(trap=>({id:trap.id,axis:trap.axis,stations:trap.stations.length})),
      chordPlateSets:state.chordPlateSets.map(set=>({id:set.id,slotKind:set.slotKind,kind:'timedMelody',notes:set.notes.slice(),bpm:set.song.bpm,activeGlyph:set.melodyState?.activeIndex??-1,progress:set.melodyState?.progress||0,inscription:set.inscription?.diagnostics?.()||null,heardNotes:set.heardNotes.slice(),attempts:set.attempts,mistakes:set.mistakes,solved:set.solved,solveCount:set.solveCount,pressCounts:set.plates.map(plate=>plate.pressCount)})),
      lockDoors:state.lockDoors.map(door=>({id:door.id,roomId:door.roomId,open:door.targetOpen,progress:+door.progress.toFixed(3),generatedMechanismId:door.generatedMechanismId||null,reusesGeneratedDoor:!!door.generatedMechanismId})),
      canopies:state.canopies.map(canopy=>({id:canopy.id,roomId:canopy.roomId,roofY:+canopy.roofY.toFixed(3),width:+canopy.width.toFixed(3),depth:+canopy.depth.toFixed(3),occludesTarget:canopy.occludesTarget})),
      ceilingGlyphs:state.ceilingGlyphs.map(glyph=>({id:glyph.id,roomId:glyph.roomId,active:glyph.active,hitCount:glyph.hitCount,ceilingMountGap:+glyph.visual.attachmentGap(glyph.ceilingY).toFixed(3),mountConnected:glyph.visual.attachmentGap(glyph.ceilingY)<=0})),
      liftRejects:state.liftRejects.slice(),
      cyclingElevators:state.cyclingElevators.map(elevator=>({id:elevator.id,ambientLift:!!elevator.liftEnd,width:+elevator.width.toFixed(3),depth:+elevator.depth.toFixed(3),chestId:elevator.chest?.id||null,roomId:elevator.roomId,active:elevator.active,progress:+elevator.progress.toFixed(3),topY:+elevator.topTopY.toFixed(3),bottomY:+elevator.bottomTopY.toFixed(3),currentY:+(elevator.currentTopY??elevator.topTopY).toFixed(3),playerRiding:!!elevator.playerRiding})),
      sarcophagi:state.sarcophagusModules.map(module=>({id:module.id,roomId:module.roomId,activated:module.activated,spawnCount:module.spawnCount,count:module.coffins.length,opened:module.coffins.filter(coffin=>coffin.activated).length,released:module.coffins.filter(coffin=>coffin.released).length,failed:module.coffins.filter(coffin=>coffin.spawnError).length,coffins:module.coffins.map(coffin=>({x:coffin.spawnX,z:coffin.spawnZ,spawnStarted:coffin.spawnStarted,opened:coffin.activated,released:coffin.released,error:coffin.spawnError}))})),
      sunkenRoomShells:state.sunkenRoomShells.map(module=>({id:module.id,roomId:module.roomId,floorY:+module.floorY.toFixed(3)})),
      ossuaryComposers:state.ossuaryComposers.map(module=>({id:module.id,roomId:module.roomId,entered:module.entered,completed:module.completed})),
      ropeElevatorComposers:state.ropeElevatorComposers.map(module=>({id:module.id,roomId:module.roomId,ropeId:module.rope.id,elevatorId:module.elevator.id,glyphId:module.glyph.id,canopyId:module.canopy?.id||null,lowerShellId:module.lowerShell?.id||null,ossuaryId:module.ossuary?.id||null,nextDoorMechanismId:module.nextDoorMechanismId||null})),
      modules:state.modulePlacements.map(module=>({...module})),
      composers:Object.fromEntries(composers.map(composer=>[composer.id||'composer',composer.snapshot?.(state.kit)||null])),
      spawnedMinions:state.spawnedMinions.size,
      liveProjectiles:state.projectiles.length,
      checkpoints:{
        activeId:globalThis.RuinCheckpointTravel?.isActive?.()?globalThis.RuinCheckpointTravel?.activeRespawnPoint?.()?'white-fire':'ruin-entry':state.checkpoints.active?.id||null,
        activePoint:globalThis.RuinCheckpointTravel?.activeRespawnPoint?.()||clonePoint(state.checkpoints.active?.point),
        whiteFireAuthority:globalThis.RuinCheckpointTravel?.isActive?.()===true, // Mobile snapshot distinguishes the saved brazier from legacy doorway/rope triggers.
        triggered:[...state.checkpoints.triggered],
        doorwayCount:state.checkpoints.doorwayCount,
        doorways:state.checkpoints.doorways.map(door=>({id:door.id,axis:door.axis,x:+door.x.toFixed(3),z:+door.z.toFixed(3),width:+door.width.toFixed(3)})),
        activationCount:state.checkpoints.activationCount,
        respawnCount:state.checkpoints.respawnCount,
        lastReason:state.checkpoints.lastReason,
      },
    };
  }

  DS.addBeforeRenderClient(update);

  // A rope built from placed furniture (see js/rope-furniture.js): the piece is the ceiling mount; the swinging rope,
  // grip, automatic mid-air catching, jump-off / brake controls, pumping, collision and release flight are this runtime's own, so
  // it rides exactly like a generated rope. spec: { id, anchor:{x,y,z}, yaw, length, maxLength?, angle? }.
  function addFurnitureRope(spec,mountObject) {
    if(!state||!inRuin()||!spec?.anchor)return null;
    const length=Math.max(ROPE_MIN_LENGTH,Number(spec.length)||3),maxLength=Math.max(length,Number(spec.maxLength)||length);
    const rope=createRopeObject({
      room:{id:'furniture_'+String(spec.id)},anchor:spec.anchor,yaw:Number(spec.yaw)||0,length,maxLength,
      minBobY:spec.anchor.y-maxLength-.05,angle:Number(spec.angle)||0,mountObject,
      shaftRopeId:spec.shaftRopeId,launchPad:spec.launchPad,
      grabPoint:{x:spec.anchor.x,z:spec.anchor.z,y:spec.anchor.y-length}, // Saved rest-end datum for geometry/diagnostics; grabbing is airborne-only.
    });
    rope.furnitureId=String(spec.id);
    rope.lastSafeBob=clonePoint(updateRopeVisual(rope));
    return registerRuinRope(rope);
  }
  function removeFurnitureRope(rope) {
    if(!state||!rope)return false;
    const index=state.ropes.indexOf(rope);
    if(index<0)return false;
    if(rope.attached)releaseRope(rope);
    state.ropes.splice(index,1);
    window.HangingRopes?.removeRope?.(rope);
    disposeRopeObject(rope);
    return true;
  }

  let lastExternalRopeError=null; // Exposed in mobile/browser diagnostics when a layered rope room cannot bind to native rope physics.
  function registerExternalRopeChain(spec){
    // Layered ruin rooms use the *same* ride, pump, release-flight, mid-air
    // catch and checkpoint machinery as the V50 abyss hallway. No second
    // player-motion implementation or teleports are introduced here.
    const active=window.DevRandomRuin?.getRuntimeContext?.(); // Prevent old sessions from claiming ropes during a fast generation reroll.
    lastExternalRopeError=null;
    if(!state||!inRuin()||state.root!==active?.root||!spec?.id
      ||!Array.isArray(spec.anchors)||spec.anchors.length<(spec.single?1:3)||!spec.bounds // single: one pumped rope (side rooms).
      ||!spec.entry||!spec.exit){
      lastExternalRopeError=!state?'puzzle state absent':!inRuin()?'not inside ruin':state.root!==active?.root?'stale puzzle scene':'invalid rope anchors or banks';
      return null;
    }
    const id=String(spec.id);
    if(state.ropeChains.some(c=>c.id===id)){lastExternalRopeError='chain id already registered: '+id;return null;}
    const ropes=[]; // Native rider ropes owned by this external floor; removed when the wing is destroyed.
    const room={id:'layer_'+id};
    const length=Math.max(ROPE_MIN_LENGTH,Number(spec.length)||2.43);
    const maxLength=Math.max(length,Number(spec.maxLength)||length);
    try{
      for(let i=0;i<spec.anchors.length;i++){
        const anchor=spec.anchors[i];
        if(![anchor.x,anchor.y,anchor.z].every(Number.isFinite))throw new Error('Invalid rope anchor');
        const bank=i===0?spec.entry:i===spec.anchors.length-1?spec.exit:null;
        const rope=createRopeObject({
          room,idSuffix:String(i),anchor,yaw:Number(spec.yaw)||0,
          length,maxLength,minBobY:Number(spec.floorY)+.12,
          angle:i===0?-.12:i===spec.anchors.length-1?.12:0,
          grabPoint:bank?{...bank,y:Number(spec.floorY)+.92}:null,
        });
        ropes.push(rope); // Own the candidate before visual updates or adoption can fail.
        rope.ropeChainHallId=id; // Enables both-way aerial catching through the canonical V50 release-flight loop.
        rope.externalRopeChain=true;
        rope.lastSafeBob=clonePoint(updateRopeVisual(rope));
        // Upper-story rope visuals disappear along with their owning story's
        // room meshes, instead of hanging visibly above the camera.
        for(const object of [rope.mesh,rope.marker,rope.mount])spec.parent?.add?.(object);
        registerRuinRope(rope);
      }
      const chain={id,external:true,optional:spec.single===true,scopeRoot:state.root,ropes,doorIds:new Set(), // optional: a lone side-room swing, not a required crossing.
        axis:spec.bounds.axis||'x',
        bounds:{minX:spec.bounds.minX,maxX:spec.bounds.maxX,minZ:spec.bounds.minZ,maxZ:spec.bounds.maxZ},
        entry:{...spec.entry},exit:{...spec.exit},floorY:Number(spec.floorY),
        checkpointIds:{start:'rope-chain-'+id+'-start',end:'rope-chain-'+id+'-end'}};
      state.ropeChains.push(chain);
      recordModulePlacement('layerRopeChainAbyss','layer',id,{
        ropeCount:ropes.length,instantDeath:true,checkpointIds:chain.checkpointIds});
      return chain;
    }catch(error){
      for(const rope of ropes){
        const index=state.ropes.indexOf(rope);
        if(index>=0)state.ropes.splice(index,1);
        window.HangingRopes?.removeRope?.(rope);
        disposeRopeObject(rope);
      }
      lastExternalRopeError=String(error?.stack||error?.message||error).slice(0,500); // Mobile badge and isolated browser checks expose the original rope constructor failure.
      console.warn('[Random Test Ruin] external rope chain creation failed:',id,error);
      return null;
    }
  }

  function removeExternalRopeChain(chain){
    if(!chain?.external||!state||state.root!==chain.scopeRoot)return false;
    const index=state.ropeChains.indexOf(chain);
    if(index<0)return false;
    state.ropeChains.splice(index,1);
    for(const rope of chain.ropes){
      if(rope.attached)releaseRope(rope);
      const n=state.ropes.indexOf(rope);
      if(n>=0)state.ropes.splice(n,1);
      window.HangingRopes?.removeRope?.(rope);
      disposeRopeObject(rope);
    }
    return true;
  }

  function registerExternalProjectileTarget(target){
    // Layered shaft chambers are composed before this V50 puzzle state is
    // initialized; they retry registration after entering the map. Reuse
    // exactly the same swept-projectile interception as native rail targets.
    const runtime=window.DevRandomRuin?.getRuntimeContext?.(); // A fast reroll may leave the previous map's composer state alive for one frame.
    if(!state||!inRuin()||state.root!==runtime?.root||!target?.object||typeof target.onHit!=='function')return null;
    if(state.projectileTargets.includes(target))return ()=>{};
    const records=state.projectileTargets; // Closure stays scoped to the owning build across rerolls.
    records.push(target);
    return ()=>{
      const index=records.indexOf(target);
      if(index>=0)records.splice(index,1);
    };
  }

  window.DevRandomRuinSimplePuzzles=Object.freeze({
    getInteractionControls,
    addFurnitureRope,removeFurnitureRope,registerExternalProjectileTarget,
    externalRopeSession:()=>state&&inRuin()?state.group:null, // Allocation-free identity; registration itself validates the active scene root.
    lastExternalRopeError:()=>lastExternalRopeError, // Dev-mobile diagnostic access for failed rope registrations.
    registerExternalRopeChain,removeExternalRopeChain,
    hasActiveRuinState:()=>!!state&&inRuin()&&state.root===window.DevRandomRuin?.getRuntimeContext?.()?.root, // External fire/ranged challenges must not bind to an old generation.
    isNoClimbSurface:id=>!!state?.noClimbSurfaceIds?.has(String(id)),
    ownsPlayerMotion:()=>!!(state?.activeRope||state?.flight),
    getRidingRope, setRiderBrake,
    isRidingRope:()=>!!state?.activeRope&&inRuin(), // Ground locomotion still publishes camera-resolved stick input before yielding to the swing.
    debugShaftRide:()=>{
      const rope=state?.activeRope;
      if(rope?.shaftRopeId)return {id:rope.shaftRopeId,bob:clonePoint(rope.bob),brazierOffset:clonePoint(rope.torch?.root?.position),angle:rope.angle,
        speed:rope.omega,braking:rope.braking,input:ropeIntent(rope),collisionStops:rope.collisionStops};
      const flight=state?.flight;
      return flight?.shaftRopeId?{id:flight.shaftRopeId,flight:clonePoint(flight),verticalSpeed:flight.vy}:null;
    },
    releaseActiveRope:()=>state?.activeRope?releaseRope(state.activeRope):window.HangingRopes?.releaseActiveRope?.()===true, // The native Dodge action also dismounts outdoor ropes.
    catchAirborneRope, // Called by PlayerJump after a physical airborne approach, including jumps into generated ruin ropes.
    respawnAtCheckpoint,
    getIlluminableRopes:()=>state&&inRuin()?state.ropes:[], // Kanthic lantern lighting can project onto the actual hanging rope endpoints without creating a light per mesh.
    isInstantDeathPit:(x,z)=>!!ropeChainPitAt(Number(x),Number(z),deps?.player?._freeJump?.feetY??window.DevRandomRuin?.getPlayerGroundSupportY?.()??playerWorld()?.y), // Consumed by the canonical ruin floor reconciliation before its ordinary footing-fall path.
    crossedRopeChainDeathPlane,instantRopeChainDeath,
    // Every unsolved projectile target this runtime owns (ceiling glyphs and
    // composer targets), for the proximity hum; [] outside the ruin.
    listProjectileTargets:()=>!state||!inRuin()?[]:[
      ...state.ceilingGlyphs.map(glyph=>({object:glyph.hitMesh||glyph.mesh,active:glyph.active})),
      ...state.projectileTargets.map(target=>({object:target.object,active:target.active||target.hittable?.()===false})),
    ],
    snapshot,
    clear:clearState,
    registerComposer,
  });
})();
