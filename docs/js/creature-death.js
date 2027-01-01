(() => {
  'use strict';

  // Grounded recorded knockdown -> persistent lootable corpse. The authored
  // breakThrow bank is shared with zero-Footing prone hits; its last frame
  // remains posed on a corpse instead of launching it into the sky.

  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern already used by js/farm-buildings.js and
  // js/farm-animals.js. currentArea/grid are reassigned wholesale on
  // zone transitions, so they're threaded through as getters rather than
  // captured references.
  const DEATH_TUMBLE_TILES_MIN = 0.35; // Short grounded slide: the fatal hit must not send corpses several tiles away.
  const DEATH_TUMBLE_TILES_MAX = 1.15; // Upper bound for a walkable, wall-checked resting tile.
  const DEATH_AIM_CONE_RAD = 35 * Math.PI / 180; // Varies the horizontal knockback angle without steering through obstacles.
  const DEATH_FALLBACK_DURATION_S = 0.7; // Simple local tip-over when the recorded clip or rig is unavailable.
  const PIT_FALL_GRAVITY = 18; // World units/s², matching the existing airborne corpse descent.
  const PIT_LOOT_BAG_SCALE = 0.65 * 0.8; // Reuse the authored pouch at 80% of its former size.
  const PIT_LOOT_BAG_TINT = 0xe6a368; // Warm multiplier converts the green pouch art to brown while retaining its ink and shading.
  const DEATH_BLOOD_PARTICLES = 24; // Reused in a single lightweight Points emitter only when a colored spray is called for.
  const activeSprays = new Set(); // Updated and disposed by updateCorpses; never left attached to a looted or unloaded body.
  const activeDyingCorpses = new Set(); // Tracks unfinished falls, avoiding a full scan of permanently lootable bodies per frame.
  let deps = null;

  const deathDebug = { lastBegin: null, lastRecovery: null, lastPitLoot: null }; // Used by mobile diagnostics to expose chosen cause/clip and interrupted transitions.
  function init(injectedDeps) { deps = injectedDeps; }

  function _deathCause(c) {
    const raw = String(c._lethalDamageCause || c._lastDamageCause || c.lastDamageTag || '').toLowerCase();
    if (/poison|venom|toxin|infected/.test(raw)) return 'poison';
    if (/burn|fire|flame|kindling|heat|lava/.test(raw)) return 'fire';
    if (/bleed|sharp|slash|pierc|cut|blade|shrapnel/.test(raw)) return 'sharp';
    if (/blunt|impact|collision|crush|hammer|punch|club|fall/.test(raw)) return 'blunt';
    if (/frost|cold|ice/.test(raw)) return 'frost';
    if (/shock|lightning|electric/.test(raw)) return 'shock';
    if (/acid|corros|corrod/.test(raw)) return 'acid';
    return 'other';
  }

  function _impactDirection(c, fromX, fromY) {
    if (!Number.isFinite(fromX) || !Number.isFinite(fromY)) return 'front';
    const angle = Math.atan2(fromY - c.y, fromX - c.x) - (Number(c.facing) || 0);
    const x = Math.cos(angle), y = Math.sin(angle);
    return Math.abs(x) > Math.abs(y) ? (x > 0 ? 'front' : 'back') : (y > 0 ? 'right' : 'left');
  }

  function _colorForCause(cause) {
    const colors = window.HOBUNJI_CONFIG?.resourceRings?.afflictionColors || {};
    if (cause === 'sharp') return colors.bleedingHealth || '#d11832';
    if (cause === 'poison') return colors.poisonedHealth || '#17a44b';
    if (cause === 'frost') return colors.frostbittenStamina || '#89ecfa';
    if (cause === 'shock') return '#b989f5';
    if (cause === 'acid') return '#bfde36';
    if (cause === 'other') return '#b6a49b'; // An untyped fall/impact gives a little earth-toned dust, not invented blood.
    return null;
  }

  function _spawnSpray(c) {
    const color = _colorForCause(c.deathCause);
    const THREE = window.THREE;
    const grp = c.avatarRef?.group;
    if (!color || !THREE?.Points || !grp?.parent?.add || !THREE.BufferGeometry) return;
    if (window.Combat?.shouldPresentCombatVfx?.(c) === false) return; // Cosmetic spray only; corpse logic still runs.
    const positions = new Float32Array(DEATH_BLOOD_PARTICLES * 3); // Local emitter positions animated in _updateSprays each frame.
    const velocities = new Float32Array(DEATH_BLOOD_PARTICLES * 3); // Single-use initial radial velocities for the same emitter.
    const away = Number(c.deathAwayAngle) || 0;
    for (let i = 0; i < DEATH_BLOOD_PARTICLES; i++) {
      const j = i * 3;
      const a = away + (Math.random() - 0.5) * 2.1;
      const speed = 0.6 + Math.random() * 1.45;
      positions[j] = (Math.random() - 0.5) * 0.12;
      positions[j + 1] = (Math.random() - 0.5) * 0.3;
      positions[j + 2] = (Math.random() - 0.5) * 0.12;
      velocities[j] = Math.cos(a) * speed;
      velocities[j + 1] = 0.6 + Math.random() * 1.6;
      velocities[j + 2] = Math.sin(a) * speed;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.PointsMaterial({
      color, size: 0.065, sizeAttenuation: true, transparent: true,
      depthWrite: false, depthTest: true, fog: true, opacity: 0.98,
    });
    const points = new THREE.Points(geometry, material);
    points.position.copy(grp.position);
    points.position.y += (Number(c.halfHeight) || 0.3) * 0.25;
    grp.parent.add(points);
    activeSprays.add({ points, positions, velocities, age: 0, duration: 0.65 });
  }

  function _updateSprays(dt) {
    for (const effect of activeSprays) {
      const step = Math.max(0, Math.min(0.1, dt));
      effect.age += step;
      for (let i = 0; i < effect.positions.length; i += 3) {
        effect.positions[i] += effect.velocities[i] * step;
        effect.positions[i + 1] += effect.velocities[i + 1] * step;
        effect.positions[i + 2] += effect.velocities[i + 2] * step;
        effect.velocities[i + 1] -= 5 * step;
      }
      effect.points.geometry.attributes.position.needsUpdate = true;
      effect.points.material.opacity = Math.max(0, 1 - effect.age / effect.duration);
      if (effect.age >= effect.duration) {
        effect.points.parent?.remove(effect.points);
        effect.points.geometry.dispose();
        effect.points.material.dispose();
        activeSprays.delete(effect);
      }
    }
  }

  function _prepareScorch(c) {
    if (c.deathCause !== 'fire') return;
    window.TzatzulLiveVisuals?.restoreDeathTint?.(c); // Snapshot the coat instead of a transient combat flash.
    const clonedMaterials = []; // Disposed alongside the owning avatar instead of leaking when the corpse is looted.
    const ownedWingMaterials = new Set(); // The flying rig already owns its materials; shared pose meshes must be charred only once.
    c._deathScorch = clonedMaterials; // Per-corpse tint records preserve the unmodified material color across animation frames.
    c.avatarRef?.group?.traverse?.(object => {
      if (!object.isMesh || !object.material) return;
      const clone = material => {
        if (!material?.color?.clone || !material.clone) return material;
        if (window.TzatzulLiveVisuals?.ownsRigMesh?.(c, object)) {
          if (!ownedWingMaterials.has(material)) {
            ownedWingMaterials.add(material);
            clonedMaterials.push({ material, color: material.color.clone(), emissive: material.emissive?.clone?.() || null, rigOwned: true });
          }
          return material; // Preserve the rig's own disposal, shared grip material and tint references.
        }
        const individual = material.clone();
        individual.onBeforeCompile = material.onBeforeCompile; // Keep pants occlusion/depth shaders when fire creates a corpse-local material.
        individual.customProgramCacheKey = material.customProgramCacheKey;
        window.HobunjiNodePorts?.copy(material, individual); // WebGPURenderer: carry the TSL twins of those patches too.
        clonedMaterials.push({
          material: individual, color: individual.color.clone(),
          emissive: individual.emissive?.clone?.() || null,
        });
        return individual;
      };
      object.material = Array.isArray(object.material) ? object.material.map(clone) : clone(object.material);
    });
    const priorDispose = c.avatarRef?.dispose; // Original avatar teardown still owns textures, meshes and original materials.
    if (typeof priorDispose === 'function') {
      c.avatarRef.dispose = function disposeScorchedAvatar(...args) {
        for (const entry of clonedMaterials) if (!entry.rigOwned) entry.material.dispose?.();
        clonedMaterials.length = 0;
        return priorDispose.apply(this, args);
      };
    }
  }

  function applyFlyingRigScorch(c, root) {
    if (!Array.isArray(c._deathScorch) || !root?.traverse) return;
    const known = new Set(c._deathScorch.map(entry => entry.material)); // Only allocated during a late rig mount.
    root.traverse(object => {
      if (!object.isMesh) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!material?.color?.clone || known.has(material)) continue;
        known.add(material);
        c._deathScorch.push({ material, color: material.color.clone(), emissive: material.emissive?.clone?.() || null, rigOwned: true });
      }
    });
    _updateScorch(c); // Match the existing death clock, including settled corpses.
  }

  function releaseFlyingRigScorch(c, root) {
    if (!Array.isArray(c._deathScorch) || !root?.traverse) return;
    const materials = new Set(); // Only disposal touches this set, never the frame loop.
    root.traverse(object => {
      if (!object.isMesh) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) if (material) materials.add(material);
    });
    for (let i=c._deathScorch.length-1;i>=0;i--) {
      const entry=c._deathScorch[i];
      if (entry.rigOwned && materials.has(entry.material)) c._deathScorch.splice(i,1);
    }
  }

  function _updateScorch(c) {
    if (!c._deathScorch) return;
    const brightness = 1 - 0.94 * Math.min(1, (Number(c.deathT) || 0) / 0.32); // Lerp across the first 320 ms, then hold the char on the corpse.
    for (const entry of c._deathScorch) {
      entry.material.color.copy(entry.color).multiplyScalar(brightness);
      if (entry.emissive) entry.material.emissive.copy(entry.emissive).multiplyScalar(brightness);
    }
  }

  // Walks outward from the creature's own tile within a cone around
  // awayAngle (the direction the killing blow traveled), looking for a
  // tile the corpse can actually rest on — falls back to its own tile
  // if nothing nearby is valid (map edge, water, cliff face, ...).
  // The tumble must not hop a wall: every point along the flight line has
  // to be open ground too, or a body could land in the next room/vault
  // (or inside rock) where it can never be reached or looted.
  function _pathClear(c, fromX, fromY, toX, toY) {
    const TILE = deps.TILE;
    const steps = Math.max(1, Math.ceil(Math.hypot(toX - fromX, toY - fromY) / (TILE * 0.2)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (!canRestAt(c, fromX + (toX - fromX) * t, fromY + (toY - fromY) * t, TILE * 0.2)) return false;
    }
    return true;
  }

  function _findRestTile(c, awayAngle) {
    const TILE = deps.TILE;
    const startCol = Math.floor(c.x / TILE), startRow = Math.floor(c.y / TILE);
    for (let attempt = 0; attempt < 12; attempt++) {
      const ang = awayAngle + (Math.random() * 2 - 1) * DEATH_AIM_CONE_RAD;
      const distTiles = DEATH_TUMBLE_TILES_MIN + Math.random() * (DEATH_TUMBLE_TILES_MAX - DEATH_TUMBLE_TILES_MIN);
      const col = deps.clamp(Math.round(startCol + Math.cos(ang) * distTiles), 0, (c.areaCols || deps.COLS) - 1);
      const row = deps.clamp(Math.round(startRow + Math.sin(ang) * distTiles), 0, (c.areaRows || deps.ROWS) - 1);
      const cx = (col + 0.5) * TILE, cy = (row + 0.5) * TILE;
      if (!isUnsupportedPit(c,cx,cy) && canRestAt(c, cx, cy, TILE * 0.3) && _pathClear(c,c.x, c.y, cx, cy)) return { x: cx, y: cy, col, row };
    }
    if (Number.isFinite(c.deathSurfaceY)) return {x:c.x,y:c.y,col:startCol,row:startRow}; // Never center-snap off a narrow upper platform.
    return { x: (startCol + 0.5) * TILE, y: (startRow + 0.5) * TILE, col: startCol, row: startRow };
  }

  // Recover the ordinary loot entitlement, not a second independent loot roll.
  function actorFloor(c) {
    if (Number.isFinite(c?.shaftSupportY)) return c.shaftSupportY;
    const y=c?.surfaceYOverride?.(); // Ignore a non-finite override rather than discarding valid physical feet.
    if (Number.isFinite(y)) return y;
    if (Number.isFinite(c?.physicalFeetY)) return c.physicalFeetY;
    return (c?.avatarRef?.group?.position?.y || 0)-(Number(c?.halfHeight)||0.3);
  }
  const CORPSE_FLOOR_TOLERANCE = 0.35; // Bounds same-story support checks during the short death slide.
  function captureRuinFloor(c) {
    if(c.areaId!=='map_i_dev_random_ruin')return undefined; // Preserve ordinary terrain and authored catacomb placement.
    const floor=actorFloor(c); // Capture before the death pose changes the visual root.
    return Number.isFinite(floor)?floor:undefined;
  }
  function tileFloor(c,col,row) {
    const g=c.areaGrid||deps.getGrid();
    return g?.[row]?.[col]?deps.tileSurfaceYInArea(g[row][col],c.areaId):0;
  }
  function sameStorySupport(c,x,y) {
    const floor=c.deathSurfaceY,tile=deps.TILE,ds=window.DynamicSurfaces; // Never sample a lower or overhead story.
    const support=ds?.sampleSupport?.(x/tile,y/tile,{minY:floor-CORPSE_FLOOR_TOLERANCE,maxY:floor+CORPSE_FLOOR_TOLERANCE,pad:0});
    if(Number.isFinite(support?.y))return support.y;
    if(ds?.pointInPit?.(x/tile,y/tile,0,floor))return null;
    const g=c.areaGrid||deps.getGrid(),col=Math.floor(x/tile),row=Math.floor(y/tile);
    if(!g?.[row]?.[col])return null;
    const flat=tileFloor(c,col,row); // Ordinary ground may be grid-owned.
    return Math.abs(flat-floor)<=CORPSE_FLOOR_TOLERANCE?flat:null;
  }
  function canRestAt(c,x,y,radius) {
    if(!Number.isFinite(c.deathSurfaceY))return deps.canOccupyAt(x,y,radius);
    const support=sameStorySupport(c,x,y); // No slide into a void with only lower-story support.
    if(!Number.isFinite(support))return false;
    if(window.DevRandomRuin?.shaftCreatureCanEnter?.(c,x,y,true)===false)return false;
    if(window.DevRandomRuin?.shaftBodyBlocksAtFeet?.(x/deps.TILE,y/deps.TILE,radius/deps.TILE,support))return false;
    return deps.canOccupyAt(x,y,radius,support+0.25);
  }
  function corpseFloor(c,col,row) {
    if(Number.isFinite(c.deathSurfaceY))return c.deathSurfaceY;
    // Ruined fort floors tilt above the flat tile grid; rest on the bricks, not in them.
    return tileFloor(c,col,row)+(window.RuinedForts?.floorHeightAt?.(c.areaId,c.x/deps.TILE,c.y/deps.TILE)||0);
  }
  function correctSettledCard(c, floor) {
    const avatar = c.avatarRef; // Live portrait carriers, not weapons or physical actors.
    const root = avatar?.group;
    const pose = window.ImpactRagdollPlayback;
    if (!root || !pose?.correctCardClearance || !Number.isFinite(floor)) return;
    const faces = [avatar.frontPortraitMesh || avatar.frontPlane, avatar.backPortraitMesh || avatar.backPlane];
    const area = c.areaId || deps.getCurrentArea?.();
    const x=root.position.x,z=root.position.z; // Scene units, not movement pixels.
    const lateLift = (!c.isBandit || c.isAmphibiousFishCorpse)
      ? Number(window.HobunjiAnimalSubtleElevation?.totalLiftAt?.(x,z,area)) || 0 : 0;
    const terrainAt = (wx,wz) => {
      if(deps.cardTerrainYAt) return deps.cardTerrainYAt(area,wx,wz);
      const tile=(c.areaGrid || deps.getGrid?.())?.[Math.floor(wz)]?.[Math.floor(wx)];
      return tile ? deps.tileSurfaceYInArea(tile,area) : NaN;
    };
    const sample = Number.isFinite(c.deathSurfaceY)
      ? (wx,wz) => (sameStorySupport(c, wx*deps.TILE, wz*deps.TILE) ?? floor)-lateLift
      : pose.cardSurfaceSampler(x,z,floor,terrainAt,lateLift);
    pose.correctCardClearance(root, faces, sample);
  }

  function commitCorpseFloor(c) {
    if(!Number.isFinite(c.deathSurfaceY))return;
    c.shaftSupportY=c.deathSurfaceY;
    c.physicalFeetY=c.deathSurfaceY; // Interaction and hazard consumers see the same floor as the corpse rig.
  }
  function localFloor() {
    const y=window.DevRandomRuin?.getPlayerGroundSupportY?.(); // Avoid sinking/airborne presentation height.
    return Number.isFinite(y)?y:actorFloor(deps.getPlayer?.());
  }
  function findPitLootRest(c,prevX,prevY) {
    const tile=deps.TILE,grid=deps.getActiveGrid?.()||deps.getGrid(),ds=window.DynamicSurfaces; // Actual active ruin grid.
    const player=deps.getPlayer?.(),floor=localFloor(); // The interacting player's story.
    const queue=[],visited=new Set(); // Flood-fill once per lethal fall; no ongoing scan.
    const plasm=new Set((window.DevRandomRuinLichThemes?.plasmTileCenters?.()||[])
      .filter(p=>Math.abs(p.y-floor)<=0.35).map(p=>Math.floor(p.x)+','+Math.floor(p.z)));
    function enqueue(col,row,seed=false) {
      const key=col+','+row; // Cache rejected tiles as well as reachable tiles.
      if(visited.has(key))return;
      visited.add(key);
      const cell=grid?.[row]?.[col],x=col+0.5,z=row+0.5;
      if(!cell||cell.incline||cell.mapBoundary||(!seed&&plasm.has(key)))return;
      const support=ds.sampleSupport(x,z,{minY:floor-0.35,maxY:floor+0.35,pad:0});
      if(!support||!Number.isFinite(support.y))return;
      if(window.DevRandomRuin?.shaftBodyBlocksAtFeet?.(x,z,0.2,support.y)||
         window.DevRandomRuinTileOccupancy?.solidAt?.(x,z,0.2,support.y+0.35)||
         ds.blockerAt?.(x,z,{radius:0.2,actorHeight:1.25,worldY:support.y,y:support.y})||
         window.InteriorDoorTiles?.blocksBox?.(c.areaId,x,z,0.2)||
         !deps.canOccupyAt(x*tile,z*tile,tile*0.2,support.y+0.25))return;
      queue.push({x:x*tile,y:z*tile,col,row,surfaceY:support.y});
    }
    if(player)enqueue(Math.floor(player.x/tile),Math.floor(player.y/tile),true);
    if(!queue.length&&Number.isFinite(prevX)&&Number.isFinite(prevY))enqueue(Math.floor(prevX/tile),Math.floor(prevY/tile),true);
    if(!queue.length&&Number.isFinite(c.homeX)&&Number.isFinite(c.homeY))enqueue(Math.floor(c.homeX/tile),Math.floor(c.homeY/tile),true);
    let best=null,bestDist=Infinity; // Closest Euclidean tile among connected, supported safe tiles.
    for(let i=0;i<queue.length;i++){
      const p=queue[i],dist=(p.x-c.x)**2+(p.y-c.y)**2;
      if(!plasm.has(p.col+','+p.row)&&dist<bestDist){best=p;bestDist=dist;}
      enqueue(p.col-1,p.row);enqueue(p.col+1,p.row);enqueue(p.col,p.row-1);enqueue(p.col,p.row+1);
    }
    return best;
  }
  function isUnsupportedPit(c,px=c?.x,py=c?.y) {
    if(!deps||c?.isCompanion||c?.areaId!=='map_i_dev_random_ruin'||deps.getCurrentArea()!==c.areaId)return false;
    const ds=window.DynamicSurfaces,x=px/deps.TILE,z=py/deps.TILE;
    return !!ds?.pointInPit?.(x,z,0,actorFloor(c))&&!ds.sampleSupport(x,z,{maxY:actorFloor(c)+0.15,pad:0}); // Lower real platforms are not lethal.
  }
  function preparePitLoot(c,prevX,prevY) {
    if(c?._pitLootRest)return true;
    if(!isUnsupportedPit(c))return false;
    const x=c.x/deps.TILE,z=c.y/deps.TILE; // Diagnostic fall point.
    const rest=findPitLootRest(c,prevX,prevY);
    deathDebug.lastPitLoot={creature:c.id,fallX:x,fallZ:z,rest:rest||null};
    if(!rest)return false;
    c._pitLootRest=rest;
    const floor=actorFloor(c),pit=window.DynamicSurfaces?.pointInPit?.(x,z,0,floor); // Capture the basin before the hostile movement owner clears support.
    c._pitLootBottomY=Number.isFinite(pit?.record?.bottomY)?pit.record.bottomY:floor-8;
    c._pitLootOriginX=prevX;c._pitLootOriginY=prevY; // The last supported point supplies the authored fall direction.
    deathDebug.lastPitLoot.phase='prepared';
    return true;
  }
  function showPitLootBag(c) {
    const rest=c._pitLootRest,avatar=c.avatarRef,THREE=window.THREE; // Existing corpse registry owns marker lifetime.
    if(!rest)return false;
    if(avatar?.isPitLootBag)return true;
    const parent=avatar?.group?.parent||c.scene||deps.getDefaultScene?.(); // Preserve scene ownership.
    if(!parent?.add||!THREE?.Group||!THREE?.Sprite||!THREE?.TextureLoader||!deps.disposeCreaturePresentation)return false;
    const texture=new THREE.TextureLoader().load('assets/objectsprites/pouch.png'); // Authored seed pouch.
    const png=window.HobunjiSpritePngSurface;
    png?.configureTexture?.(THREE,texture,'pit-loot-bag');
    const mat=new THREE.SpriteMaterial({map:texture,color:PIT_LOOT_BAG_TINT,transparent:true,alphaTest:png?.maskAlphaTest?.()??0.35,depthWrite:true,toneMapped:false});
    const sprite=new THREE.Sprite(mat),group=new THREE.Group(); // No retained humanoid rig.
    group.name='pit-loot-bag';group.userData.noOutline=true;group.userData.corpseNoSecondaryPasses=true;
    sprite.name='pit-loot-pouch';sprite.userData.noOutline=true;sprite.layers?.set?.(0);
    sprite.center.set(0.5,0);sprite.scale.set(PIT_LOOT_BAG_SCALE,PIT_LOOT_BAG_SCALE,1);
    group.add(sprite);group.position.set(rest.x/deps.TILE,rest.surfaceY+0.02,rest.y/deps.TILE);
    deps.disposeCreaturePresentation(c); // Canonical rig, shadow, weapon and effects teardown.
    c.groundShadow=null;c._impactRagdollPlayback=null;c._deathRecordedThrow=null;c._deathScorch=null;c._carriedBabyVisuals=null;
    parent.add(group);
    let disposed=false; // Looting and ruin cleanup may both request teardown.
    c.avatarRef={group,frontPlane:null,backPlane:null,isCorpseMarker:true,isPitLootBag:true,dispose(){
      if(disposed)return;disposed=true;group.parent?.remove?.(group);mat.dispose();texture.dispose();
    }};
    c._banditCorpseRetired=true;c._corpseVisualRetired=true;c._wildlifeVisualsReleased=false;c._wildlifeVisualLodHidden=false;
    return true;
  }
  function beginPitFall(c) {
    const grp=c.avatarRef?.group;
    if(!grp?.position||!grp?.rotation)return settlePitLoot(c); // A missing presentation must never strand loot.
    const halfHeight=Number(c.halfHeight)||0.3; // Root-to-feet offset used by the ordinary corpse animator.
    const floor=actorFloor(c);
    const startY=Number.isFinite(grp.position.y)?grp.position.y:floor+halfHeight;
    const bottom=Number.isFinite(c._pitLootBottomY)?c._pitLootBottomY:floor-8;
    const endY=Math.min(startY-0.5,bottom+halfHeight*0.12); // Fall to the actual hazard bed, never upward.
    c._pitDeathFall={startY,endY,rotX:Number(grp.rotation.x)||0,rotY:Number(grp.rotation.y)||0,rotZ:Number(grp.rotation.z)||0}; // Transient presentation only.
    c.state='dying';c.health=0;c.deathRecorded=false;c.deathHadImpulse=true;c.deathT=0;
    // Transfer from the living reaction owner before its render-rescue hook can animate this dead actor.
    window.ImpactRagdollPlayback?.stopCreature?.(c);
    window.ImpactRagdollPlayback?.clearCreatureHookPose?.(c);
    window.TzatzulFlightRuntime?.settleDeadFlight?.(c);
    c.deathDirection=_impactDirection(c,c._pitLootOriginX,c._pitLootOriginY);
    c.deathRecorded=(window.ImpactRagdollPlayback?.startCreatureDeath?.(c,c.deathDirection)||0)>0;
    c.deathDurationS=Math.sqrt(2*(startY-endY)/PIT_FALL_GRAVITY);
    grp.position.set(c.x/deps.TILE,startY,c.y/deps.TILE); // The hostile has already crossed the platform edge.
    if(c.groundShadow)c.groundShadow.visible=false; // Do not leave a shadow floating at the old platform.
    deps.corpseObjects.add(c);activeDyingCorpses.add(c);
    if(deathDebug.lastPitLoot?.creature===c.id)Object.assign(deathDebug.lastPitLoot,{phase:'falling',startY,endY,durationS:c.deathDurationS});
    return true;
  }
  function updatePitFall(c,t) {
    const fall=c._pitDeathFall,grp=c.avatarRef?.group; // Reuse the live rig; no per-frame allocation or support scan.
    if(!grp)return settlePitLoot(c);
    grp.position.set(c.x/deps.TILE,fall.startY+(fall.endY-fall.startY)*t*t,c.y/deps.TILE);
    if(c.deathRecorded&&window.ImpactRagdollPlayback.sampleCreatureDeath(c,t)===false){
      c.deathRecorded=false; // A lost pose session falls back to the root tumble without losing the fall clock.
      window.ImpactRagdollPlayback?.stopCreatureDeath?.(c);
    }
    if(!c.deathRecorded)grp.rotation.set(fall.rotX,fall.rotY,fall.rotZ+Math.PI*0.5*t);
    if(t>=1)return settlePitLoot(c);
  }
  function settlePitLoot(c) {
    const p=c._pitLootRest;
    c._pitDeathFall=null;c._pitLootBottomY=undefined;c._pitLootOriginX=undefined;c._pitLootOriginY=undefined;
    if(deathDebug.lastPitLoot?.creature===c.id)deathDebug.lastPitLoot.phase='settled';
    c.x=p.x;c.y=p.y;c.corpseCol=p.col;c.corpseRow=p.row;
    c.state='corpse';c.health=0;c.deathRecorded=false;c.keepCorpseAfterLoot=false;c.deathHadImpulse=false;
    c.deathSurfaceY=p.surfaceY;commitCorpseFloor(c); // The loot bag retains its actual recovery floor.
    activeDyingCorpses.delete(c);deps.corpseObjects.add(c);
    // Retire all pose owners before disposing their rig, even after a partial animation failure.
    try{window.ImpactRagdollPlayback?.stopCreature?.(c);window.ImpactRagdollPlayback?.stopCreatureDeath?.(c);}
    catch(error){console.warn('[CreatureDeath] pit pose release failed',error);}
    try{if(showPitLootBag(c))return true;}
    catch(error){console.warn('[CreatureDeath] pit loot bag visual failed',error);}
    const grp=c.avatarRef?.group; // Keep the loot visible and reachable if the bag's renderer is unavailable.
    if(grp){
      grp.position.set(p.x/deps.TILE,p.surfaceY+(Number(c.halfHeight)||0.3)*0.12,p.y/deps.TILE);
      grp.rotation.set(0,Number(c.groupRot)||0,Math.PI/2);grp.visible=true;
    }
    return true;
  }
  function canInteractWithLootBag(c) {
    return !c?._pitLootRest||(c.state==='corpse'&&Math.abs(c._pitLootRest.surfaceY-localFloor())<=0.75);
  }
  function decorateLootBag(c,obj) {
    if(!c?._pitLootRest||!obj)return obj;
    const buttons=obj.getButtons.bind(obj),action=obj.onAction.bind(obj); // Preserve the canonical loot transaction.
    obj.getButtons=()=>buttons().map(b=>({...b,icon:'👜',label:'Loot bag'}));
    obj.onAction=(key,...args)=>{
      if(!deps.corpseObjects.has(c)||c.corpseLooted||c.areaId!==deps.getCurrentArea()||!canInteractWithLootBag(c))return {ok:false,message:'Loot bag unavailable.'};
      return action(key,...args);
    };
    return obj;
  }

  function beginInternal(c, fromX, fromY) {
    const flyingStartY = c.def?.isFlyingSpecies && !c._wildlifeVisualsReleased
      ? c.avatarRef?.group?.position?.y : undefined; // Snapshot visible flight height before releasing perch support.
    if(c.isRuinSkeeri&&c.onBranch&&Number.isFinite(c.branchSurfaceY)){
      const landing=window.SkeeriRuins?.flightLandingY?.(c.x/deps.TILE,c.y/deps.TILE,c.branchSurfaceY); // Ruin deck/pit or mine flock floor: the corpse stays reachable.
      c.shaftSupportY=Number.isFinite(landing)?landing:c.branchSurfaceY; // Capture the deck or real pit height before releasing the synthetic perch.
    }
    window.PerchSupport?.release?.(c, 'died on perch'); // Bodies lose support immediately instead of freezing above the ground.
    window.MaskboundHeadtaker?.cancel?.(c, 'attacker-died'); // Death immediately releases a puppet's grapple, grips, foot IK and temporary head art.
    // A corpse doesn't get further updateCreatureMesh() calls to keep
    // its resource ring synced/rebuilt, so drop it now rather than
    // leaving a stale 0-health ring hovering over the corpse forever.
    window.ResourceRings?.disposeRingHud(c);
    // A bandit's weapon lives in its own world-space toolHolder (see
    // updateBanditToolMesh), not parented under the avatar the tumble
    // below animates -- hide it now rather than leaving it floating in
    // place, disconnected from the corpse, once the fall starts.
    if (c._banditToolHolder) c._banditToolHolder.visible = false;
    if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = false;
    if (c._banditFlaskToolHolder) c._banditFlaskToolHolder.visible = false;
    if (c._banditTrailMesh) c._banditTrailMesh.visible = false;
    c.deathCause = _deathCause(c); // The genuinely lethal Health transaction wins over earlier afflictions or weapon hits.
    c.deathSurfaceY=captureRuinFloor(c); // Persistent floor for the death, restore and retirement paths.
    if (preparePitLoot(c)) return beginPitFall(c);
    const sourceIsDistant = Number.isFinite(fromX) && Number.isFinite(fromY)
      && Math.hypot(c.x - fromX, c.y - fromY) > 1e-4; // A lethal DoT normally passes the victim's own coordinates; it has no impulse.
    const isDamageOverTime = /^(bleedingHealth|poisonedHealth|burningHealth|kindlingHealth)$/.test(String(c._lethalDamageCause || ''));
    const hasImpactImpulse = sourceIsDistant && !isDamageOverTime; // Used to prevent ambient/DoT deaths from skidding across a tile arbitrarily.
    const awayAngle = hasImpactImpulse ? Math.atan2(c.y - fromY, c.x - fromX) : (Number(c.facing) || 0);
    const still = c.deathRestAt || c; // deathRestAt: where the co-op window that ran it has the body (js/coop-creatures.js).
    const rest = hasImpactImpulse && !c.deathRestAt ? _findRestTile(c, awayAngle) : {
      x: still.x, y: still.y,
      col: deps.clamp(Math.floor(still.x / deps.TILE), 0, (c.areaCols || deps.COLS) - 1),
      row: deps.clamp(Math.floor(still.y / deps.TILE), 0, (c.areaRows || deps.ROWS) - 1),
    }; // Bleeding, poison, burning and unforced deaths collapse where they stood.
    c.deathTargetSurfaceY=Number.isFinite(c.deathSurfaceY)&&(hasImpactImpulse||c.deathRestAt)?(sameStorySupport(c,rest.x,rest.y)??c.deathSurfaceY):c.deathSurfaceY; // Sample once, not every animation frame.
    c.deathDirection = _impactDirection(c, fromX, fromY);
    c.deathAwayAngle = awayAngle;
    c.deathHadImpulse = hasImpactImpulse; // Mobile-readable proof of whether the corpse actually received a horizontal hit.
    c.state = 'dying';
    window.BurningEntityHazards?.beginCorpse?.(c); // A fire death keeps an actual flame hazard after resource ticks stop.
    window.BurningAfflictionVfx?.syncEntity?.(c, c.avatarRef?.group); // The corpse flame shares the live actor's authored campfire emitter.
    c.deathT = 0;
    const clipSeconds = window.ImpactRagdollPlayback?.startCreatureDeath?.(c, c.deathDirection) || 0;
    c.deathRecorded = clipSeconds > 0;
    c.deathDurationS = c.deathRecorded ? clipSeconds * (c.deathCause === 'blunt' ? 0.78 : 1) : DEATH_FALLBACK_DURATION_S;
    const floorAtStart = Number.isFinite(flyingStartY) ? corpseFloor(c, Math.floor(c.x / deps.TILE), Math.floor(c.y / deps.TILE)) : undefined;
    c.deathAirLift = Number.isFinite(floorAtStart)
      ? Math.max(0, flyingStartY - floorAtStart - (Number(c.halfHeight) || 0.3)) : 0; // Only flyers inherit positive height; grounded death timing remains unchanged.
    if (c.deathAirLift > 0.05) c.deathDurationS = Math.max(c.deathDurationS, Math.sqrt(2 * c.deathAirLift / 18)); // Approximate gravity-driven minimum time for a high fall; reuse the corpse clock.

    c.deathStartX = c.x; c.deathStartY = c.y;
    c.deathTargetX = rest.x; c.deathTargetY = rest.y;
    c.corpseCol = rest.col; c.corpseRow = rest.row;
    // Recorded root Y stays near the ground. No airborne hop, full flips, or
    // long-distance throw; the last authored frame is the corpse's pose.
    c.deathRestRotZ = Math.PI / 2; // Used only by the missing-clip fallback and pre-placed bodies.
    c.deathRestRotX = 0;
    c.deathRestRotY = Number(c.groupRot) || 0;
    c.scaleY = 1;
    c.avatarRef.group.scale.y = c.isBandit && Number(c.visualScaleY) > 0 ? c.visualScaleY : 1; // Humanoid hostiles keep their species body height on the corpse; animals keep the existing reset.
    // Snap the cutout's two planes back to the exact pose they were
    // built with, undoing any camera-relative deadzone drift
    // (updateCreatureMesh's pngRot/perpState smoothing) frozen in at the
    // moment of death — otherwise the corpse lands a few degrees off
    // "flat" instead of showing its clean flat face.
    if (c.avatarRef.frontPlane) c.avatarRef.frontPlane.rotation.y = Math.PI / 2;
    if (c.avatarRef.backPlane)  c.avatarRef.backPlane.rotation.y  = -Math.PI / 2;
    // legsPivot carries no extra ±PI/2 twist (see updateCreatureMesh), so
    // its own matching "rest" value is plain 0, not PI/2 -- planeDelta 0
    // means pngRot === groupRot, the same nominal-facing convention the
    // planes' own PI/2 rest implicitly encodes once combined with their
    // baked mesh orientation.
    if (c.avatarRef.legsPivot) { c.avatarRef.legsPivot.rotation.y = 0; c.avatarRef.syncHandFrame?.(); }
    deps.corpseObjects.add(c);
    activeDyingCorpses.add(c); // The newly dying entity needs short-lived animation updates.
    _prepareScorch(c);
    window.TzatzulLiveVisuals?.trackTzatzulCorpse?.(c); // Early deaths can mount even before the first ordinary scan.
    window.TzatzulFlightRuntime?.settleDeadFlight?.(c); // The settled body must not remain pinned by its last airborne phase.
    _spawnSpray(c);
  }

  // A lethal hit must never strand an entity after game.js removes it from
  // hostileObjects. If a secondary visual/path calculation throws during
  // beginInternal(), settle it on its current tile as a lootable corpse and
  // record the original error for the in-game diagnostics.
  function recover(c, fromX, fromY, error) {
    if (!c || !deps) return false;
    if(c._pitLootRest){ // Preserve the already selected safe destination even if fall presentation fails.
      deathDebug.lastRecovery={at:Date.now(),creature:c.id,areaId:c.areaId,col:c._pitLootRest.col,row:c._pitLootRest.row,reason:String(error?.stack||error)};
      return settlePitLoot(c);
    }
    activeDyingCorpses.delete(c); // This recovery path settles the body immediately.
    const TILE = deps.TILE;
    const col = deps.clamp(Math.floor((Number(c.x) || 0) / TILE), 0, (c.areaCols || deps.COLS) - 1); // Used as the guaranteed fallback corpse column.
    const row = deps.clamp(Math.floor((Number(c.y) || 0) / TILE), 0, (c.areaRows || deps.ROWS) - 1); // Used as the guaranteed fallback corpse row.
    const errors = [error]; // Preserve each secondary recovery error for the existing Pixel Probe.
    const attempt = fn => { try { return fn(); } catch (caught) { errors.push(caught); } };
    c.health = 0;
    c.state = 'corpse';
    c.deathRecorded = false;
    c.corpseCol = col; c.corpseRow = row;
    c.vx = 0; c.vy = 0;
    c.knockbackT = 0;
    c.hitFlashT = 0;
    c.telegraphState = null;
    deps.corpseObjects.add(c); // Authoritative ownership precedes fallible pose, fire and terrain work.
    attempt(() => window.ResourceRings?.disposeRingHud(c));
    if (c._banditToolHolder) c._banditToolHolder.visible = false;
    if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = false;
    if (c._banditFlaskToolHolder) c._banditFlaskToolHolder.visible = false;
    if (c._banditTrailMesh) c._banditTrailMesh.visible = false;
    attempt(() => window.ImpactRagdollPlayback?.stopCreatureDeath?.(c)); // Release partial recorded pose ownership.
    attempt(() => window.BurningEntityHazards?.beginCorpse?.(c)); // Fire deaths retain their hazard.
    attempt(() => window.BurningAfflictionVfx?.syncEntity?.(c, c.avatarRef?.group));
    attempt(() => {
      if(!Number.isFinite(c.deathSurfaceY))c.deathSurfaceY=captureRuinFloor(c);
      if(!Number.isFinite(c.deathSurfaceY)){c.x=(col+0.5)*TILE;c.y=(row+0.5)*TILE;}
      commitCorpseFloor(c);
    });
    const grp = c.avatarRef?.group; // Used to force the fallback corpse into a visible lying pose.
    attempt(() => {
      if (grp) {
        const surfY = corpseFloor(c,col,row);
        const restHeight = (Number(c.halfHeight) || 0) * 0.12;
        grp.position.set(c.x / TILE, surfY + restHeight, c.y / TILE);
        grp.rotation.set(0, Number(c.groupRot) || 0, Math.PI / 2);
        if (c.avatarRef.frontPlane) c.avatarRef.frontPlane.rotation.y = Math.PI / 2;
        if (c.avatarRef.backPlane) c.avatarRef.backPlane.rotation.y = -Math.PI / 2;
        if (c.avatarRef.legsPivot) { c.avatarRef.legsPivot.rotation.y = 0; c.avatarRef.syncHandFrame?.(); }
        if (c.avatarRef.legs) c.avatarRef.legs.update(0, 0, true);
        correctSettledCard(c, surfY); // Emergency fallback uses the same clearance.
      }
    });
    attempt(() => window.TzatzulFlightRuntime?.settleDeadFlight?.(c));
    attempt(() => window.TzatzulLiveVisuals?.trackTzatzulCorpse?.(c));
    const reason = errors.filter(Boolean).map(value => value?.stack || value?.message || String(value)).join(' | ') || 'unknown death-transition interruption'; // Used in the copyable mobile debug record.
    deathDebug.lastRecovery = { at: Date.now(), creature: c.id || c.def?.label || 'creature', areaId: c.areaId || '', col, row, reason };
    try { window.__farmLog?.(`[creature-death] recovered ${deathDebug.lastRecovery.creature} as a corpse after: ${reason}`, 'combat'); } catch (_) {}
    return true;
  }

  function begin(c, fromX, fromY) {
    // A low obstacle hop may be over an otherwise solid rock. Release its
    // travel owner before corpse support/loot coordinates are captured.
    window.CreatureCliffClimb?.settleObstacleHop?.(c);
    window.Mounts?.settleRockHopOnDeath?.(c);
    if(c?._ruinWallCoffinKey!=null)window.RuinWallCoffins?.recordDefeat?.(c); // Persist before a player can exit or loot.
    deathDebug.lastBegin = { at: Date.now(), creature: c?.id || c?.def?.label || 'creature', areaId: c?.areaId || '', cause: _deathCause(c), recording: false };
    c.deathSurfaceY=undefined; // A resurrected actor captures a fresh floor on its next death.
    c.deathTargetSurfaceY=undefined;
    try {
      beginInternal(c, fromX, fromY);
      deathDebug.lastBegin.recording = !!c.deathRecorded;
      deathDebug.lastBegin.hadImpulse = !!c.deathHadImpulse;
      deathDebug.lastBegin.surfaceY=c.deathSurfaceY;
      deathDebug.lastBegin.targetSurfaceY=c.deathTargetSurfaceY;
      deathDebug.lastBegin.airLift=c.deathAirLift || 0;
      return true;
    } catch (error) {
      return recover(c, fromX, fromY, error);
    }
  }

  // Uses the authored throw all the way to its prone tail. Blunt kills play
  // faster and briefly rewind only the last 18% of the recorded fall before
  // returning to that same tail (a small impact recoil). No recoil on blades,
  // DoTs, fire, or other elemental causes.
  function _recordedPhase(c, t) {
    if (c.deathCause !== 'blunt') return t;
    if (t < 0.78) return t / 0.78;
    if (t < 0.89) return 1 - 0.18 * ((t - 0.78) / 0.11);
    return 0.82 + 0.18 * ((t - 0.89) / 0.11);
  }

  function updateCorpses(dt) {
    if (!activeDyingCorpses.size && !activeSprays.size) return; // Zero work after all animations and effects end.
    if (activeSprays.size) _updateSprays(dt); // Particle effects may outlast the final dying creature.
    if (!activeDyingCorpses.size) return;
    const TILE = deps.TILE;
    const currentArea = deps.getCurrentArea();
    for (const c of activeDyingCorpses) {
      if (c?.state !== 'dying' || !deps.corpseObjects.has(c)) {
        activeDyingCorpses.delete(c); // An external cleanup or settle operation has already finished it.
        continue;
      }
      try {
        if (!(Number.isFinite(c.deathDurationS) && c.deathDurationS > 0 && Number.isFinite(c.deathT))) throw new Error('Invalid death animation clock');
        const outsideArea = c.areaId !== currentArea; // Finish offscreen falls at their final pose instead of retaining them forever.
        const step=Math.max(0,Number(dt)||0); // A long frame must not skip the entire visible pit fall.
        c.deathT = outsideArea ? c.deathDurationS : Math.min(c.deathDurationS, c.deathT + (c._pitDeathFall?Math.min(step,0.1):step));
        const t = Math.min(1, c.deathT / c.deathDurationS);
        if(c._pitDeathFall){updatePitFall(c,t);continue;} // Only pending pit deaths use the vertical fall path.
        const eased = 1 - Math.pow(1 - t, 2); // Short grounded slide; no ballistic arc.
        c.x = c.deathStartX + (c.deathTargetX - c.deathStartX) * eased;
        c.y = c.deathStartY + (c.deathTargetY - c.deathStartY) * eased;
  
        const grp = c.avatarRef.group;
        const col = deps.clamp(Math.floor(c.x / TILE), 0, (c.areaCols || deps.COLS) - 1);
        const row = deps.clamp(Math.floor(c.y / TILE), 0, (c.areaRows || deps.ROWS) - 1);
        const surfY = Number.isFinite(c.deathTargetSurfaceY)&&Number.isFinite(c.deathSurfaceY)
          ? c.deathSurfaceY+(c.deathTargetSurfaceY-c.deathSurfaceY)*eased : corpseFloor(c,col,row);
        const halfHeight = Number(c.halfHeight) || 0.3;
        const bodyHeightFraction = c.deathRecorded ? 1 - 0.18 * eased : 1 - 0.88 * eased; // Keeps recorded root offsets aligned, but lets fallback corpses descend continuously instead of snapping downward at the last frame.
        grp.position.set(c.x / TILE, surfY + halfHeight * bodyHeightFraction
          + (c.deathAirLift || 0) * (1 - t * t), c.y / TILE); // Descend from the actual aerial pose; no teleport or separate death physics owner.
        if (c.groundShadow) c.groundShadow.position.set(grp.position.x, surfY + deps.characterGroundShadowSurfaceOffset(), grp.position.z);
  
        if (c.deathRecorded) {
          window.ImpactRagdollPlayback.sampleCreatureDeath(c, _recordedPhase(c, t));
        } else {
          // Missing/unloaded recording: simply fall in place and lie flat,
          // rather than restoring the obsolete multi-flip sky-launch.
          grp.rotation.set(0, c.deathRestRotY, c.deathRestRotZ * eased);
          c.avatarRef.legs?.update?.(dt, 0, true);
        }
        _updateScorch(c);
        if (t >= 1) {
          c.state = 'corpse';
          c.x = c.deathTargetX; c.y = c.deathTargetY;
          if(Number.isFinite(c.deathTargetSurfaceY))c.deathSurfaceY=c.deathTargetSurfaceY;
          commitCorpseFloor(c);
          grp.position.set(c.x / TILE, surfY + halfHeight * (c.deathRecorded ? 0.82 : 0.12), c.y / TILE);
          if (!c.deathRecorded) grp.rotation.set(c.deathRestRotX, c.deathRestRotY, c.deathRestRotZ);
          correctSettledCard(c, surfY); // Once, after the final pose.
          activeDyingCorpses.delete(c); // Settled corpses no longer require any simulation tick.
        }
      } catch (error) {
        recover(c, c.x, c.y, error); // One broken pose cannot stall this corpse or other dying actors.
      }
    }
  }

  // Places an entity straight into the settled, flat corpse pose on its
  // current tile, with no tumble — for bodies that are already dead when the
  // player arrives (cave catacomb skeletons). They join corpseObjects and loot
  // exactly like any other settled corpse.
  function settleAsCorpse(c, opts = {}) {
    if (!c?.avatarRef?.group) return false;
    activeDyingCorpses.delete(c); // An explicit pre-settle supersedes any previous death animation.
    const TILE = deps.TILE;
    window.ResourceRings?.disposeRingHud(c);
    if (c._banditToolHolder) c._banditToolHolder.visible = false;
    if (c._banditRangedToolHolder) c._banditRangedToolHolder.visible = false;
    if (c._banditFlaskToolHolder) c._banditFlaskToolHolder.visible = false;
    if (c._banditTrailMesh) c._banditTrailMesh.visible = false;
    const col = deps.clamp(Math.floor(c.x / TILE), 0, (c.areaCols || deps.COLS) - 1);
    const row = deps.clamp(Math.floor(c.y / TILE), 0, (c.areaRows || deps.ROWS) - 1);
    c.deathSurfaceY=captureRuinFloor(c);
    commitCorpseFloor(c);
    c.health = 0;
    c.state = 'corpse';
    c.corpseCol = col; c.corpseRow = row;
    c.deathTargetX = c.x; c.deathTargetY = c.y;
    c.deathRestRotZ = Math.PI / 2;
    c.deathRestRotX = Number.isFinite(opts.roll) ? opts.roll : (Math.random() * 2 - 1) * 0.22;
    c.deathRestRotY = Number.isFinite(opts.yaw) ? opts.yaw : Math.random() * Math.PI * 2;
    c.scaleY = 1;
    const grp = c.avatarRef.group;
    grp.scale.y = 1;
    if (c.avatarRef.frontPlane) c.avatarRef.frontPlane.rotation.y = Math.PI / 2; // Same clean flat face as a settled ragdoll (see beginInternal).
    if (c.avatarRef.backPlane) c.avatarRef.backPlane.rotation.y = -Math.PI / 2;
    if (c.avatarRef.legsPivot) { c.avatarRef.legsPivot.rotation.y = 0; c.avatarRef.syncHandFrame?.(); }
    if (c.avatarRef.legs) c.avatarRef.legs.update(0, 0, true);
    const surfY = corpseFloor(c,col,row);
    grp.position.set(c.x / TILE, surfY + c.halfHeight * 0.12, c.y / TILE);
    grp.rotation.set(c.deathRestRotX, c.deathRestRotY, c.deathRestRotZ);
    correctSettledCard(c, surfY); // Pre-placed bodies have no death tick.
    if (c.groundShadow) c.groundShadow.position.set(grp.position.x, surfY + deps.characterGroundShadowSurfaceOffset(), grp.position.z);
    deps.corpseObjects.add(c);
    if (window.BurningEntityHazards?.beginCorpse?.(c)) window.BurningAfflictionVfx?.syncEntity?.(c, grp); // Pre-settled bodies only burn when a real fire state exists.
    return true;
  }

  // A settled wildlife corpse whose rig was released while far away (it is
  // plain data then) gets a brand-new rig when the player returns. This puts
  // that rig back into the exact resting pose updateCorpses left it in: the
  // last frame of the recorded fall when there was one, otherwise the flat
  // fallback, plus the fire char and the ground shadow position.
  function restoreSettledPose(c) {
    if (!deps || c?.state !== 'corpse' || !c.avatarRef?.group) return false;
    if (c._pitLootRest) return showPitLootBag(c);
    const TILE = deps.TILE, grp = c.avatarRef.group;
    const col = deps.clamp(Math.floor(c.x / TILE), 0, (c.areaCols || deps.COLS) - 1);
    const row = deps.clamp(Math.floor(c.y / TILE), 0, (c.areaRows || deps.ROWS) - 1);
    const surfY = corpseFloor(c,col,row);
    const halfHeight = Number(c.halfHeight) || 0.3;
    c.scaleY = 1;
    grp.scale.y = c.isBandit && Number(c.visualScaleY) > 0 ? c.visualScaleY : 1;
    if (c.avatarRef.frontPlane) c.avatarRef.frontPlane.rotation.y = Math.PI / 2; // Same clean flat face as a settled ragdoll (see beginInternal).
    if (c.avatarRef.backPlane) c.avatarRef.backPlane.rotation.y = -Math.PI / 2;
    if (c.avatarRef.legsPivot) { c.avatarRef.legsPivot.rotation.y = 0; c.avatarRef.syncHandFrame?.(); }
    grp.rotation.set(0, Number(c.deathRestRotY) || 0, 0); // The group keeps the facing it had when it fell (deathRestRotY); the recorded pose below is applied on the pivot beneath it.
    let recorded = false;
    if (c.deathRecorded && window.ImpactRagdollPlayback?.startCreatureDeath) {
      recorded = (window.ImpactRagdollPlayback.startCreatureDeath(c, c.deathDirection || 'front') || 0) > 0; // Rebuilds the pivot on the new rig.
      if (recorded) window.ImpactRagdollPlayback.sampleCreatureDeath(c, 1); // Phase 1 is the settled tail for every cause (see _recordedPhase).
    }
    grp.position.set(c.x / TILE, surfY + halfHeight * (recorded ? 0.82 : 0.12), c.y / TILE);
    if (!recorded) grp.rotation.set(Number(c.deathRestRotX) || 0, Number(c.deathRestRotY) || 0, Number.isFinite(c.deathRestRotZ) ? c.deathRestRotZ : Math.PI / 2);
    correctSettledCard(c, surfY); // Recompute after a streamed-in rig is restored.
    if (c.groundShadow) c.groundShadow.position.set(grp.position.x, surfY + deps.characterGroundShadowSurfaceOffset(), grp.position.z);
    if (c.deathCause === 'fire') { _prepareScorch(c); c.deathT = Number(c.deathDurationS) || 1; _updateScorch(c); }
    window.TzatzulLiveVisuals?.trackTzatzulCorpse?.(c); // Reattach cached appearance on the promotion frame, after the settled pose/scorch is ready.
    if (window.BurningEntityHazards?.isBurning?.(c)) window.BurningAfflictionVfx?.syncEntity?.(c, grp); // Rebuilt corpse rig regains any unexpired flame.
    return true;
  }

  window.CreatureDeath = {
    init,
    getCorpseObjects: () => deps?.corpseObjects || null, // Render-only consumers reuse the canonical registry without taking ownership.
    begin,
    preparePitLoot,
    isUnsupportedPit,
    decorateLootBag,
    canInteractWithLootBag,
    restoreSettledPose,
    applyFlyingRigScorch,
    releaseFlyingRigScorch,
    settleAsCorpse,
    recover,
    updateCorpses,
    getDebug: () => ({ lastBegin: deathDebug.lastBegin && { ...deathDebug.lastBegin }, lastRecovery: deathDebug.lastRecovery && { ...deathDebug.lastRecovery }, lastPitLoot: deathDebug.lastPitLoot, activeDying: activeDyingCorpses.size, activeSprays: activeSprays.size }),
    formatDebug: () => deathDebug.lastPitLoot?.rest ? 'Pit loot: '+deathDebug.lastPitLoot.creature+' → '+deathDebug.lastPitLoot.rest.col+','+deathDebug.lastPitLoot.rest.row+' floor '+deathDebug.lastPitLoot.rest.surfaceY+' ('+deathDebug.lastPitLoot.phase+')' : deathDebug.lastRecovery
      ? `Creature death recovery: ${deathDebug.lastRecovery.creature} at ${deathDebug.lastRecovery.areaId}:${deathDebug.lastRecovery.col},${deathDebug.lastRecovery.row} | ${deathDebug.lastRecovery.reason}`
      : `Creature death: last begin ${deathDebug.lastBegin?.creature || 'none'} (${deathDebug.lastBegin?.cause || 'unknown'}, recorded=${!!deathDebug.lastBegin?.recording}, floor=${deathDebug.lastBegin?.surfaceY ?? 'grid'}, target=${deathDebug.lastBegin?.targetSurfaceY ?? 'grid'}); no recovery needed`,
  };
})();
