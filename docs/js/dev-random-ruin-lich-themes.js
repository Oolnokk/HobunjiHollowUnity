// Environmental traditions in Harlyao ruins. A simple-puzzles composer owns
// generation, frame updates and teardown; CloudForestFog consumes lightSources().
(() => {
  'use strict';
  const SP = window.DevRandomRuinSimplePuzzles;
  const THREE = window.THREE;
  if (!SP?.registerComposer || !THREE) return;

  const MAP_ID = 'map_i_dev_random_ruin';
  const PULSE_SECONDS = 1; // Hronal pillar warning: three pulses at one-second spacing.
  const PILLAR_RADIUS = 3.1; // Hronal trigger and eruption radius, measured in tiles.
  const BOSS_PILLAR_RISE_SECONDS = .72; // Summoned pillars vertically scale from ground over the same animation.
  const BOSS_PILLAR_MAX_ACTIVE = 3; // Keep independently telegraphed overlapping boss columns bounded.
  // Minecraft-like ground friction (ice slipperiness .98 x normal drag .91 ≈ .892)
  // at a 20 Hz reference step. Normal movement's collision/swept handling stays
  // authoritative; no post-frame position override or accumulated hold timer.
  const ICE_PHYSICS=Object.freeze({accelerationFactor:.28,turningFactor:.22,retention20Hz:.892});
  const PLASM_DEPTH = 0.22; // Match Western Slope snow's visibly raised cap and .22-wide curved perimeter lip.
  const PLASM_PULL_TILES_S = 0.72; // Player drift toward the nearest patch's interior.
  const PLASM_COLOR = 0xffffff, PLASM_OPACITY = 1; // The authored oil PNG untinted: only the temporary kind is coloured, and only along its glowing outline.
  const PLASM_WORLD_UV_TILES = 3.2; // World tiles one repeat of the plasm PNG covers on explicit-tile patches (about the scale of a ground puddle).
  const PLASM_SINK_SECONDS = 2.8; // Time immersed in the pull before a full-body fatal sink.
  const BOMB_PLASM_SINK_SECONDS = 1.4; // Only temporary timed bomb patches demand a quick escape; permanent plasm keeps its 2.8 s grace.
  const ROCK_SFX = 'assets/audio/sfx/sfx_break_rock.mp3'; // Existing rock-break sample used for the three warning pulses.
  const OIL_TEXTURE = 'assets/textures/dark_oil.png.png'; // The authored plasm oil PNG: a rimmed puddle designed for the edge-preserving (nine-slice) mapping.
  const LIGHT_CAP = 120; // Bound per-frame 2D light-mask work on large generated sites.
  const BOSS_ICICLE_TRACK_SPEED = 9; // Ceiling emitter pursuit speed in tiles/sec during Nanahi's kneeling attack.
  let world = null; // Active composer state, invalidated on reroll/exit.
  let arenaWorld = null; // Lightweight Testing Arena host for the same rising Hronal pillar state machine; never replaces the generated ruin composer.
  let audioContext = null; // Hronal warning gain and independently pitched icicle-impact playback.
  let rockHitBuffer=null,rockHitLoading=null; // Once-per-session 1.5x-pitched, 1x-duration break-rock sample.
  let lastEvent = 'none'; // Shown in the mobile Dev Random Ruin diagnostic.
  let badgeClock = 0; // Throttles mobile-visible hazard counts to four updates a second.

  const between = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
  const tileKey = (x, z) => Math.floor(x) + ',' + Math.floor(z);
  const tileFromKey = key => key.split(',').map(Number);
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const alive = actor => !!actor && actor.health !== 0 && actor.dead !== true && actor.isDead !== true;
  const getActors = kit => {
    const all = [kit.deps?.player, ...(kit.deps?.hostileObjects || [])]; // Player and enemies share ice and icicle collision checks.
    return all.filter(actor => alive(actor) && (actor === kit.deps.player || (actor.areaId || actor.area || actor.mapId || MAP_ID) === MAP_ID)); // Never slide/hit a hostile cached in another area.
  };
  const pointOf = (actor, tile) => ({ x:(Number(actor.x) || 0) / tile, z:(Number(actor.y) || 0) / tile });
  const floorY = (kit, x, z) => Number(kit.sampleSupport(x, z)?.y) || Number(world?.context?.meta?.floorSurfaceY) || 0;
  const cellExists = (x, z) => !!world?.context?.floorSet?.has(tileKey(x, z));
  const clearAt = (x, z, y) => cellExists(x, z) && (world?.isTestingArena || !window.DevRandomRuinTileOccupancy?.solidAt?.(x, z, .27, y + .35))
    && (!world?.isTestingArena || world.kit.deps?.canOccupyAt?.(x*world.kit.deps.TILE,z*world.kit.deps.TILE,world.kit.deps.TILE*.32)!==false); // Arena consults native terrain, not the last generated ruin's occupancy.
  function roomAt(point) {
    if (!world) return null;
    for (const room of world.rooms) {
      const b = room.bounds;
      if (point.x >= b.minX && point.x < b.maxX && point.z >= b.minZ && point.z < b.maxZ) return room;
    }
    return null;
  }
  function seeded(key, salt = 0) {
    let n = (Number(world?.context?.seed) || 0) ^ Math.imul(key + 1, 0x45d9f3b) ^ salt;
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  function playRockPulse(gain,rate=1) {
    try {
      const settings = window.AudioSystem?.gameAudioConfig?.() || {}; // All three warning pulses respect the game's master SFX/mute setting.
      if (settings.enabled === false) return;
      const configuredVolume = Number(settings.sfxVolume);
      const volume = Number.isFinite(configuredVolume) ? between(configuredVolume, 0, 1) : 1;
      const audio = new Audio(ROCK_SFX); // Reused audio asset; each scheduled pulse has its own playback.
      audio.volume = Math.min(1, gain * volume);
      audio.playbackRate=rate; // Icicle release: double pitch AND double playback speed.
      audio.preservesPitch=false; // Modern browsers otherwise hold pitch constant while changing playback rate.
      if (gain > 1 && (window.AudioContext || window.webkitAudioContext)) {
        const Context = window.AudioContext || window.webkitAudioContext;
        audioContext ||= new Context();
        const source = audioContext.createMediaElementSource(audio);
        const amplifier = audioContext.createGain();
        amplifier.gain.value = gain; // WebAudio permits 150% volume without HTMLMediaElement's hard 1.0 ceiling.
        audio.volume = volume;
        source.connect(amplifier).connect(audioContext.destination);
      }
      audio.play().catch(() => {});
    } catch (_) {}
  }
  function pitchRockWithoutSpeedChange(source,context,factor=1.5) {
    // Offline granular overlap-add: each ~70ms grain is read at 1.5x pitch
    // but its *centres* advance at normal time. Output lasts exactly as long
    // as the source; this avoids playbackRate's unwanted impact-speed change.
    // Stone impacts are broadband, so the short crossfades hide the seams.
    const count=source.length,rate=source.sampleRate;
    const output=context.createBuffer(source.numberOfChannels,count,rate);
    const hop=Math.max(128,Math.round(rate*.017));
    const grain=hop*4;
    for(let channel=0;channel<source.numberOfChannels;channel++){
      const input=source.getChannelData(channel),dest=output.getChannelData(channel);
      const weights=new Float32Array(count);
      for(let center=0;center<count+grain/2;center+=hop){
        for(let j=0;j<grain;j++){
          const outputAt=center+j-grain/2;
          if(outputAt<0||outputAt>=count)continue;
          const sampleAt=center+(j-grain/2)*factor;
          const index=Math.floor(sampleAt);
          if(index<0||index+1>=count)continue;
          const weight=.5-.5*Math.cos((j+.5)*Math.PI*2/grain);
          const sample=input[index]+(input[index+1]-input[index])*(sampleAt-index);
          dest[outputAt]+=sample*weight;
          weights[outputAt]+=weight;
        }
      }
      for(let i=0;i<count;i++)if(weights[i]>.001)dest[i]/=weights[i];
    }
    return output;
  }
  function preloadRockImpact() {
    if(rockHitLoading||rockHitBuffer||!(window.AudioContext||window.webkitAudioContext)||!window.fetch)return;
    const Context=window.AudioContext||window.webkitAudioContext;
    try{
      audioContext||=new Context();
      rockHitLoading=window.fetch(ROCK_SFX).then(response=>{
        if(!response.ok)throw new Error('Rock impact sample unavailable');
        return response.arrayBuffer();
      }).then(data=>audioContext.decodeAudioData(data)).then(decoded=>{
        rockHitBuffer=pitchRockWithoutSpeedChange(decoded,audioContext,1.5);
      }).catch(()=>{rockHitLoading=null;}); // Standard sample remains available if decoding fails.
    }catch(_){}
  }
  function playRockImpact() {
    const config=window.AudioSystem?.gameAudioConfig?.()||{};
    if(config.enabled===false)return;
    const volume=Number.isFinite(Number(config.sfxVolume))?between(Number(config.sfxVolume),0,1):1;
    if(!rockHitBuffer){preloadRockImpact();playRockPulse(.8,1);return;}
    try{
      audioContext.resume?.().catch?.(()=>{});
      const source=audioContext.createBufferSource(),gain=audioContext.createGain();
      source.buffer=rockHitBuffer;source.playbackRate.value=1;
      gain.gain.value=.8*volume;
      source.connect(gain).connect(audioContext.destination);
      source.start(); // Same original duration, reconstructed at 1.5x source pitch.
    }catch(_){playRockPulse(.8,1);}
  }
  function addLight(x, y, z, radius, strength, color) {
    if (world.lights.length >= LIGHT_CAP) return null;
    const light = { x, y, z, radius, strength, color }; // Native Hronal cracked pillars mutate their own emitted glow during warning and eruption.
    world.lights.push(light);
    return light;
  }
  function makeRoomLights(kit) {
    for (const room of world.rooms) {
      const b = room.bounds, middleX = (b.minX + b.maxX) / 2, middleZ = (b.minZ + b.maxZ) / 2;
      if (world.theme === 'hronal') {
        for (let x = b.minX + 1; x < b.maxX - .4; x += 3.8) {
          addLight(x, floorY(kit, x, middleZ) + .08, middleZ, 3.2, .73, [255, 105, 28]); // Floor firelight falls sharply with distance.
          addLight(x, floorY(kit, x, b.minZ + .3) + 1.3, b.minZ + .3, 2.8, .68, [255, 87, 20]);
        }
        for (let z = b.minZ + 2; z < b.maxZ - 1; z += 4) addLight(b.maxX - .3, floorY(kit, b.maxX - .7, z) + 1.2, z, 2.8, .66, [255, 119, 44]);
      } else if (world.theme === 'tothal') {
        const radius = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) * .64 + 1.2; // Broad blue wash reaches even the room's far corners.
        addLight(middleX, world.ceilingY - .1, middleZ, radius, .58, [57, 107, 170]);
        for (let z = b.minZ + 1; z < b.maxZ - .5; z += 5.5) {
          addLight(b.minX + .25, world.ceilingY - 1, z, Math.max(5, radius * .7), .48, [38, 83, 157]);
          addLight(b.maxX - .25, world.ceilingY - 1, z, Math.max(5, radius * .7), .48, [42, 92, 170]);
        }
      }
    }
  }
  // Snow-style caps: adjacent tiles meet flush, but an exposed boundary drops
  // through a smooth curved shoulder to the original floor. 16 shared
  // neighbour-mask geometries avoid generating unique vertices for each tile.
  // N=1 E=2 S=4 W=8; mask selection also works for growing plasm patches.
  function surfaceMask(x,z,tiles) {
    return (tiles.has(x+','+(z-1))?1:0) |
      (tiles.has((x+1)+','+z)?2:0) |
      (tiles.has(x+','+(z+1))?4:0) |
      (tiles.has((x-1)+','+z)?8:0);
  }
  function curvedCapGeometry(mask,height) {
    const g=new THREE.BufferGeometry();
    const axis=[0,.17,.83,1],verts=[],uv=[],indices=[];
    const smooth=t=>{t=between(t,0,1);return t*t*(3-2*t);};
    for(let zi=0;zi<4;zi++)for(let xi=0;xi<4;xi++){
      const u=axis[xi],v=axis[zi];
      let factor=1;
      if(!(mask&1))factor=Math.min(factor,smooth(v/.25));
      if(!(mask&2))factor=Math.min(factor,smooth((1-u)/.25));
      if(!(mask&4))factor=Math.min(factor,smooth((1-v)/.25));
      if(!(mask&8))factor=Math.min(factor,smooth(u/.25));
      verts.push(u-.5,height*factor,v-.5);
      uv.push(u,v);
    }
    for(let z=0;z<3;z++)for(let x=0;x<3;x++){
      const i=z*4+x;indices.push(i,i+4,i+1,i+1,i+4,i+5);
    }
    g.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    g.setIndex(indices);
    return g;
  }
  function capGeometry(mask,height) {
    const key=(height>.05?'plasm':'ice')+mask;
    let geometry=world.surfaceGeometries.get(key);
    if(!geometry){geometry=curvedCapGeometry(mask,height);world.surfaceGeometries.set(key,geometry);}
    return geometry;
  }
  function addSurfaceInstance(mesh,index,x,y,z) {
    const dummy=world.dummy; // Shared instance transform avoids per-tile allocations.
    dummy.position.set(x,y,z);dummy.rotation.set(0,0,0);dummy.scale.set(1,1,1);
    dummy.updateMatrix();mesh.setMatrixAt(index,dummy.matrix);
  }
  function renderCurvedTiles(kit,tiles,material,height,label) {
    const byMask=Array.from({length:16},()=>[]);
    for(const key of tiles){
      const [x,z]=tileFromKey(key),mask=surfaceMask(x,z,tiles);
      byMask[mask].push({x:x+.5,z:z+.5,y:floorY(kit,x+.5,z+.5)});
    }
    const root=new THREE.Group();
    root.name=label;
    byMask.forEach((items,mask)=>{
      if(!items.length)return;
      const mesh=new THREE.InstancedMesh(capGeometry(mask,height),material,items.length);
      mesh.name=label+'_edge_'+mask;
      items.forEach((p,i)=>addSurfaceInstance(mesh,i,p.x,p.y+.006,p.z));
      mesh.instanceMatrix.needsUpdate=true;
      mesh.frustumCulled=false;
      root.add(mesh);
    });
    world.group.add(root);
    return root;
  }
  function makeIce(kit) {
    // Tothal's *entire* generated floor, including corridor links and room
    // thresholds, is iced. Do not randomly discard 30% of tiles or skip
    // tile skins underneath furniture: visuals and physics share floorSet.
    // Exception: the shaft's death pit. Its tiles are in floorSet (the octagon is projected onto the 2D map),
    // but there is no floor there — the sheet floated over the drop and stuck out from slab edges. Slabs carry
    // their own ice (RuinJumpShaft), so every tile over a registered pit stays bare for visuals and physics.
    const pitAt=window.DynamicSurfaces?.pointInPit;
    for(const key of world.context.floorSet || []){
      const [x,z]=tileFromKey(key);
      if(pitAt?.(x+.5,z+.5,0,floorY(kit,x+.5,z+.5)))continue;
      world.iceTiles.add(key);
    }
    if(!world.iceTiles.size)return;
    world.iceMaterial=new THREE.MeshBasicMaterial({color:0x8bcdf5,transparent:true,opacity:.31,depthWrite:false,side:THREE.DoubleSide});
    world.iceMesh=renderCurvedTiles(kit,world.iceTiles,world.iceMaterial,.025,'tothal_ice_sheen');
  }
  function clusterGeometry(variant, single = false) {
    // Ordinary room hazards keep their 5–8-needle batched clusters. Nanahi's
    // emitter uses the same builder in single-needle mode for individual drops.
    const vertices=[],spikes=single?1:5+variant%4; // One visible boss icicle per release, never a cluster.
    let deepest=0;
    for(let n=0;n<spikes;n++){
      const jitter=seeded(variant*43+n*11,0x8172),angle=n*2.399963+variant*.47;
      const radial=n===0?0:.11+seeded(variant*71+n,0x109b)*.23;
      const cx=Math.cos(angle)*radial,cz=Math.sin(angle)*radial;
      const radius=single ? .09+seeded(variant*19+n,0x222f)*.045 : .021+seeded(variant*19+n,0x222f)*.031;
      const height=single ? 1.05+seeded(variant*37+n,0x8891)*.55 : .56+seeded(variant*37+n,0x8891)*.86; // Single falling spikes are legible at gameplay distance.
      const top=-seeded(variant*27+n,0x331c)*.11;
      deepest=Math.max(deepest,height-top);
      for(let side=0;side<7;side++){
        const a=side*Math.PI*2/7,b=(side+1)*Math.PI*2/7;
        const pa=[cx+Math.cos(a)*radius,top,cz+Math.sin(a)*radius];
        const pb=[cx+Math.cos(b)*radius,top,cz+Math.sin(b)*radius];
        vertices.push(...pa,...pb,cx+jitter*.035,height*-1+top,cz+jitter*.03); // Outward-facing sides match the screen-depth mask.
      }
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    geo.computeVertexNormals?.(); // Also supports the legacy generated shell mode.
    return {geometry:geo,deepest};
  }
  function makeIcicleMesh(geometry) {
    const mesh=new THREE.Mesh(geometry,world.icicleMaterial); // Hanging and boss-dropped ice use the same outline enrollment.
    mesh.layers?.enable(window.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
    mesh.userData.shellOutline=true;
    return mesh;
  }
  function makeIcicles(kit) {
    const variants=Array.from({length:5},(_,i)=>clusterGeometry(i));
    world.icicleGeometries=variants.map(v=>v.geometry);
    world.bossIcicleVariants=Array.from({length:5},(_,i)=>clusterGeometry(i,true)); // Shared single-spike shapes and their exact impact depths.
    world.icicleMaterial=new THREE.MeshBasicMaterial({color:0xa0d7ef,transparent:true,opacity:.82,side:THREE.DoubleSide});
    for(const room of world.rooms){
      const b=room.bounds;
      // Expand the spacing for exceptionally large rooms instead of
      // clustering the first 48 icicles at one end of the ceiling.
      const availableW=Math.max(0,b.maxX-b.minX-2),availableD=Math.max(0,b.maxZ-b.minZ-2);
      let spacing=3;
      while(Math.ceil(availableW/spacing)*Math.ceil(availableD/spacing)>48)spacing++;
      let count=0;
      for(let z=Math.floor(b.minZ+1);z<b.maxZ-1;z+=spacing){
        for(let x=Math.floor(b.minX+1);x<b.maxX-1;x+=spacing){
          if(count>=48)break; // Stable per-room draw-call ceiling even in very large generated rooms.
          const candidates=[];
          for(let dz=0;dz<spacing;dz++)for(let dx=0;dx<spacing;dx++){
            const px=x+dx+.5,pz=z+dz+.5;
            if(px>=b.maxX-.75||pz>=b.maxZ-.75)continue;
            if(!clearAt(px,pz,floorY(kit,px,pz)))continue;
            candidates.push({x:px,z:pz,key:seeded((x+dx)*61+(z+dz)*97,room.index+0x49a2)});
          }
          if(!candidates.length)continue;
          candidates.sort((a,b)=>a.key-b.key);
          const p=candidates[0],ground=floorY(kit,p.x,p.z);
          if(world.ceilingY-ground<2.1)continue;
          const variant=Math.floor(seeded(x*17+z*29,room.index+0x1817)*variants.length);
          const shape=variants[variant];
          const mesh=makeIcicleMesh(shape.geometry);
          mesh.position.set(p.x,world.ceilingY-.04,p.z);
          mesh.name='tothal_falling_icicle';
          world.group.add(mesh);
          world.icicles.push({...p,ground,mesh,deepest:shape.deepest,phase:'hanging',speed:0,variant});
          count++;
        }
      }
    }
  }
  function trackBossBlizzard(boss, target, dt) {
    if (!world || world.theme !== 'tothal' || !boss?.isSpecialLich || boss.lichType !== 'tothal' || !target) return false;
    const arena = window.DevRandomRuinSanctum?.getState?.()?.layout?.arena; // Only Nanahi's actual sanctum supports this ceiling emitter.
    const tile = Number(world.kit?.deps?.TILE) || 64; // Convert the chosen actor's horizontal gameplay coordinates into ruin tiles.
    const px = Number(target.x), pz = Number(target.y);
    if (!arena || !Number.isFinite(px) || !Number.isFinite(pz)) return false;
    const minX = Number(arena.minX) + .75, maxX = Number(arena.maxX) - .75;
    const minZ = Number(arena.minZ) + .75, maxZ = Number(arena.maxZ) - .75; // Keep the emitter inside the sanctum walls.
    if (![minX,maxX,minZ,maxZ].every(Number.isFinite) || minX > maxX || minZ > maxZ) return false;
    const x = between(px / tile, minX, maxX), z = between(pz / tile, minZ, maxZ); // Follow Nanahi's currently chosen target, not the room.
    let emitter = world.bossIcicleEmitter; // One moving origin exists per active boss phase, never one per ceiling tile.
    if (!emitter || emitter.boss !== boss) {
      emitter = {boss,x,z,sequence:0}; // Retain spawn position and count so later drops pursue smoothly and vary their cluster shape.
      world.bossIcicleEmitter = emitter;
      return true;
    }
    const dx = x - emitter.x, dz = z - emitter.z, distanceToTarget = Math.hypot(dx,dz);
    const maxStep = BOSS_ICICLE_TRACK_SPEED * Math.max(0,Number(dt) || 0); // Speed cap makes the single spawn point move instead of teleporting each frame.
    if (distanceToTarget > 0 && maxStep > 0) {
      const fraction = Math.min(1,maxStep / distanceToTarget);
      emitter.x += dx * fraction; emitter.z += dz * fraction;
    }
    return true;
  }
  function stopBossBlizzard(boss) {
    if (world?.bossIcicleEmitter?.boss === boss) world.bossIcicleEmitter = null; // A finished or interrupted kneel leaves no stale emitter.
  }
  function triggerBossBlizzard(boss) {
    if (!world || world.theme !== 'tothal' || !boss?.isSpecialLich || boss.lichType !== 'tothal') return 0;
    const emitter = world.bossIcicleEmitter, kit = world.kit; // Nanahi's tracked ceiling location is the ONLY origin for this release.
    if (!emitter || emitter.boss !== boss || !world.bossIcicleVariants?.length || !world.icicleMaterial) return 0;
    const x = emitter.x, z = emitter.z, ground = floorY(kit,x,z);
    if (!clearAt(x,z,ground)) return 0; // Never conjure an icicle over a blocked/nonexistent floor cell.
    const shape = world.bossIcicleVariants[emitter.sequence % world.bossIcicleVariants.length]; // Each release is one tapered needle, with no runtime geometry rebuild.
    const mesh = makeIcicleMesh(shape.geometry);
    const ceiling = Math.max(world.ceilingY,(Number(world.context.meta?.floorSurfaceY)||0)+4.2);
    mesh.position.set(x,ceiling-.05,z);
    mesh.name = 'tothal_boss_falling_icicle';
    world.group.add(mesh);
    world.icicles.push({x,z,ground,mesh,deepest:shape.deepest,phase:'falling',speed:1.1+emitter.sequence%3*.2,owner:boss,temporary:true}); // Released icicles keep their original impact location as the emitter moves on.
    emitter.sequence++;
    playRockPulse(.8,2);
    lastEvent = 'tothal:boss-targeted-icicle-'+emitter.sequence;
    return 1;
  }
  const MAX_RETIRED_SHARDS_PER_STYLE=4; // Bound retained shard meshes for each color/count variant within one ruin.
  function disposeShardBurst(burst) {
    burst.mesh.dispose?.(); // Release the instancing buffer before the shared scene is torn down.
    burst.mesh.geometry.dispose();burst.mesh.material.dispose();
  }
  function emitShards(x, y, z, color, radius, count, pillarHeight = 0, pillarWidth = 0) {
    // Pillar and icicle explosions own their pool per scene; arena/ruin teardown frees it.
    const pool=world.shardPool||(world.shardPool=new Map());
    const key=color+':'+count; // Distinct GPU buffers for different material colors and instance counts.
    let retired=pool.get(key);
    let burst=retired?.pop();
    if(burst){world.shardPoolHits=(world.shardPoolHits||0)+1;}
    else {
      world.shardPoolMisses=(world.shardPoolMisses||0)+1;
      const group=new THREE.Group();
      const geo=new THREE.TetrahedronGeometry(.11);
      const mat=new THREE.MeshBasicMaterial({color});
      const mesh=new THREE.InstancedMesh(geo,mat,count); // One instanced GPU draw call per spray.
      group.add(mesh);
      const parts=Array.from({length:count},()=>({x:0,y:0,z:0,vx:0,vz:0,vy:0}));
      burst={group,mesh,parts,key,age:0,duration:1.25};
    }
    for(let i=0;i<count;i++){
      const a=i*2.399963,speed=radius*(.45+(i%8)/13),part=burst.parts[i];
      part.x=pillarWidth?(i%7/6-.5)*pillarWidth:0;
      part.y=pillarHeight?(i/Math.max(1,count-1)-.5)*pillarHeight:0;
      part.z=pillarWidth?(Math.floor(i/7)%7/6-.5)*pillarWidth:0;
      part.vx=Math.cos(a)*speed;part.vz=Math.sin(a)*speed;part.vy=2+(i%7)*.32;
    }
    burst.age=0;burst.group.position.set(x,y,z);
    // Pooled instance matrices otherwise briefly render shards at the old impact location.
    const dummy=world.dummy;
    for(let i=0;i<burst.parts.length;i++){
      const part=burst.parts[i];
      dummy.position.set(part.x,part.y,part.z);
      dummy.rotation.set(0,0,0);dummy.scale.setScalar(1);
      dummy.updateMatrix();
      burst.mesh.setMatrixAt(i,dummy.matrix);
    }
    burst.mesh.instanceMatrix.needsUpdate=true;
    burst.mesh.computeBoundingSphere?.();
    world.group.add(burst.group);world.bursts.push(burst);
  }
  function updateBursts(dt) {
    for (let i = world.bursts.length - 1; i >= 0; i--) {
      const burst = world.bursts[i];
      burst.age += dt;
      if (burst.age >= burst.duration) {
        burst.group.parent?.remove(burst.group);
        const pool=world.shardPool||(world.shardPool=new Map());
        let retired=pool.get(burst.key);
        if(!retired){retired=[];pool.set(burst.key,retired);}
        if(retired.length<MAX_RETIRED_SHARDS_PER_STYLE)retired.push(burst);
        else disposeShardBurst(burst);
        world.bursts.splice(i, 1);
        continue;
      }
      const dummy = world.dummy;
      for (let k = 0; k < burst.parts.length; k++) {
        const p = burst.parts[k];
        p.x += p.vx * dt; p.z += p.vz * dt; p.y += p.vy * dt; p.vy -= 7.5 * dt;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(burst.age * (k % 3 + 1), burst.age * 2, 0);
        dummy.scale.setScalar(Math.max(.001, 1 - burst.age / burst.duration));
        dummy.updateMatrix(); burst.mesh.setMatrixAt(k, dummy.matrix);
      }
      burst.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  function findMixedPillarRooms(context) {
    const result = new Map(); // Room -> original support pillars and active hollow glyph housings, discovered once from V50's source scene.
    const rooms = world.rooms; // Room bounds are already translated to the same world units as the generated locale root.
    for (const room of rooms) result.set(room.id, { room, targets:[], supports:[] });
    context.root?.updateWorldMatrix?.(true, true);
    context.root?.traverse?.(node => {
      const meta = node.userData || {};
      const isTarget = meta.squarePillarHousing === true && meta.hiddenActivatorMount === 'pillarNiche'
        && meta.activatorType === 'glyphObelisk' && !!meta.linkedMechanismId;
      const isSupport = meta.squarePillar === true && /ceiling support pillar/i.test(String(meta.interiorRuinRole || ''))
        && meta.usedAuthoredPillarSquare === true && node.visible !== false;
      if (!isTarget && !isSupport) return;
      const position = node.getWorldPosition?.(new THREE.Vector3()); // Cached at generation: source pillars are stationary.
      if (!position) return;
      const room = rooms.find(entry => position.x >= entry.bounds.minX && position.x < entry.bounds.maxX
        && position.z >= entry.bounds.minZ && position.z < entry.bounds.maxZ);
      if (!room) return;
      const record = result.get(room.id);
      if (isTarget) record.targets.push(node);
      else record.supports.push(node);
    });
    return result;
  }
  function pillarShaft(support) {
    let best = null, tallest = 0; // The authored square-pillar shaft is preferred over its plinth/collar/capital.
    support.traverse(mesh => {
      if (!mesh?.isMesh || !/square tapered shaft/i.test(String(mesh.name || '')) || !mesh.geometry) return;
      mesh.geometry.computeBoundingBox?.();
      const bounds = mesh.geometry.boundingBox;
      const h = Number(bounds?.max?.y) - Number(bounds?.min?.y);
      if (Number.isFinite(h) && h > tallest) { best = mesh; tallest = h; }
    });
    return best;
  }
  function crackSurfaceProfile(shaft) {
    const geometry = shaft.geometry; // Sample the actual tapered shaft's vertices; the source mesh itself is unchanged.
    geometry.computeBoundingBox?.();
    const bounds = geometry.boundingBox, positions = geometry.getAttribute?.('position') || geometry.attributes?.position;
    if (!bounds || !positions?.count) return null;
    const min = bounds.min, max = bounds.max, span = max.y - min.y;
    if (!(span > .1)) return null;
    const low = {x:0,z:0}, high = {x:0,z:0}; // Extreme lower/upper-face radii approximate the tapered/wonky authored sides.
    let lowCount = 0, highCount = 0;
    for (let i = 0; i < positions.count; i++) {
      const y = positions.getY(i), x = Math.abs(positions.getX(i)), z = Math.abs(positions.getZ(i));
      if (y < min.y + span * .14) { low.x = Math.max(low.x,x); low.z = Math.max(low.z,z); lowCount++; }
      if (y > max.y - span * .14) { high.x = Math.max(high.x,x); high.z = Math.max(high.z,z); highCount++; }
    }
    if (!lowCount || !highCount) return null;
    return {min,max,span,low,high};
  }
  function crackRibbon(shaft, profile, stage, salt) {
    const vertices = []; // Four tapered source faces batched into one mesh for each crack stage (three draw calls per converted pillar).
    const start = stage === 1 ? .11 : stage === 2 ? .28 : .41;
    const end = stage === 1 ? .85 : stage === 2 ? .75 : .93;
    const offset = stage === 1 ? 0 : stage === 2 ? -.20 : .23;
    const halfWidth = stage === 1 ? .010 : .008;
    for (let face = 0; face < 4; face++) {
      const positive = face % 2 === 0, axisX = face >= 2;
      const horizontalSpan = axisX ? Math.max(Math.abs(profile.min.z),Math.abs(profile.max.z))
        : Math.max(Math.abs(profile.min.x),Math.abs(profile.max.x));
      const pointAt = step => {
        const portion = step / 8, y = profile.min.y + profile.span * (start + (end - start) * portion);
        const t = (y - profile.min.y) / profile.span;
        const extent = THREE.MathUtils.lerp(axisX ? profile.low.x : profile.low.z,
          axisX ? profile.high.x : profile.high.z, t);
        const cross = (offset + Math.sin(step * 1.75 + salt + face) * .08
          + Math.sin(step * 3.2 + salt + face) * .04) * horizontalSpan * 2;
        const position = (positive ? 1 : -1) * (extent + .014); // Keep fracture triangles just above the original textured stone.
        return axisX ? {x:position,y,z:cross} : {x:cross,y,z:position};
      };
      for (let i = 0; i < 8; i++) {
        const a = pointAt(i), b = pointAt(i+1);
        const leftA = axisX ? {x:a.x,y:a.y,z:a.z-halfWidth} : {x:a.x-halfWidth,y:a.y,z:a.z};
        const rightA = axisX ? {x:a.x,y:a.y,z:a.z+halfWidth} : {x:a.x+halfWidth,y:a.y,z:a.z};
        const leftB = axisX ? {x:b.x,y:b.y,z:b.z-halfWidth} : {x:b.x-halfWidth,y:b.y,z:b.z};
        const rightB = axisX ? {x:b.x,y:b.y,z:b.z+halfWidth} : {x:b.x+halfWidth,y:b.y,z:b.z};
        for (const vertex of [leftA,rightA,leftB,rightA,rightB,leftB]) vertices.push(vertex.x,vertex.y,vertex.z);
      }
    }
    const geometry = new THREE.BufferGeometry(); // Draw once for all four jagged crack ribbons at this stage.
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    geometry.computeVertexNormals?.();
    const material = new THREE.MeshBasicMaterial({
      color:0xff8a21, transparent:true, opacity:stage === 1 ? .48 : 0,
      depthWrite:false, side:THREE.DoubleSide
    });
    const crack = new THREE.Mesh(geometry,material);
    crack.name = 'hronal_crack_decal';
    crack.userData.devRuinFootprintIgnore = true; // Crack art must never become a horizontal blocker.
    crack.userData.ruinCrackStage = stage; // Each pulse reveals one additional four-sided fissure layer.
    crack.visible = stage === 1;
    shaft.add(crack); // The original authored support's shaft/parent transform still determines the final silhouette.
    return crack;
  }
  function convertDecoyPillar(kit, room, support) {
    const shaft = pillarShaft(support), profile = shaft && crackSurfaceProfile(shaft);
    if (!profile) return false; // No mismatched fallback: only transform shapes whose original tapered shaft is readable.
    const box = new THREE.Box3().setFromObject(support);
    if (box.isEmpty?.()) return false;
    const size = box.getSize(new THREE.Vector3()), center = box.getCenter(new THREE.Vector3());
    if (!(size.y >= 1.7) || !(Math.max(size.x,size.z) > .1)) return false;
    const cracks = addPillarCracks(shaft, profile, room.index); // Native decals are separately owned and removed on a reroll.
    const light = addLight(center.x,center.y,center.z,2.2,.34,[255,109,28]); // Readable orange glow before the first pulse even under Hronal's heavy darkness.
    world.pillars.push({
      x:center.x,z:center.z,y:box.min.y,height:size.y,width:Math.max(size.x,size.z),
      group:support,sourcePillar:support,cracks,light,phase:'idle',elapsed:0,pulses:0,roomId:room.id,
    }); // The normal V50 mesh + static collision are reused without replacement or duplicate geometry.
    return true;
  }
  function releasePillarCameraOcclusion(pillar) {
    if (!pillar.sourcePillar) return;
    const occlusion = window.DevRandomRuin?.getOcclusionMeshes?.();
    if (!Array.isArray(occlusion)) return;
    const members = new Set();
    pillar.sourcePillar.traverse(node => { if (node.isMesh) members.add(node); });
    const removed = [];
    for (let i = occlusion.length - 1; i >= 0; i--) {
      if (members.has(occlusion[i])) removed.push(occlusion.splice(i, 1)[0]);
    }
    pillar.removedOccluders = removed; // Raycast cameras can still hit hidden THREE.Mesh objects; keep no invisible boom obstruction.
    pillar.occlusionList = occlusion;
  }
  function restorePillarCameraOcclusion(pillar) {
    if (!pillar.removedOccluders?.length) return;
    const current = window.DevRandomRuin?.getRuntimeContext?.();
    const occlusion = window.DevRandomRuin?.getOcclusionMeshes?.();
    if (current?.root !== world.context.root || occlusion !== pillar.occlusionList) return;
    for (const mesh of pillar.removedOccluders) if (!occlusion.includes(mesh)) occlusion.push(mesh);
    pillar.removedOccluders.length = 0; // Restored originals remain in the cache once, even across composer rebuilds.
  }
  function convertMixedRoomDecoys(kit, room, record) {
    if (!record?.targets.length || !record.supports.length) return 0;
    const candidates = record.supports.map((support,index) => {
      const p = support.getWorldPosition(new THREE.Vector3());
      return {support,sort:seeded(Math.round(p.x*61+p.z*109)+index, room.index^0x7b201)};
    }).sort((a,b) => a.sort-b.sort);
    const count = Math.max(1,Math.ceil(candidates.length * .4)); // Some false pillars become traps; others remain inert decoys.
    let converted = 0;
    for (const candidate of candidates) {
      if (converted >= count) break;
      if (convertDecoyPillar(kit,room,candidate.support)) converted++;
    }
    return converted;
  }
  function hashPillar(id) { // Stable crack-path seed makes neighbouring shaft pillars visibly distinct.
    let value=0;for(const ch of String(id))value=(Math.imul(value,31)+ch.charCodeAt(0))>>>0;
    return value%997;
  }
  function addPillarCracks(shaft, profile, salt) {
    return [1, 2, 3].map(stage => crackRibbon(shaft, profile, stage, salt));
  }
  function showPillarCracks(pillar) {
    const stageCount = Math.max(1, pillar.pulses); // Keep the first fissure visible before the warning starts.
    for (const crack of pillar.cracks) {
      crack.visible = crack.userData.ruinCrackStage <= stageCount;
      crack.material.opacity = crack.visible ? Math.min(.96, .48 + pillar.pulses * .16) : 0;
    }
  }
  let squarePillarParts = null; // Keep the authored recipe available after the first successful load.
  let squarePillarRequest = null; // Coalesce requests from the ruin, shaft and arena, including a delayed retry.
  const pendingDecoyUpgrades = new Map(); // Live placeholders wait for the next successful asset load.
  function loadSquarePillar() {
    const supports = window.RuinShaftSupportPillars;
    if (squarePillarParts || squarePillarRequest || !supports?.loadSquarePillar) return;
    squarePillarRequest = supports.loadSquarePillar().then(async source => {
      if (!source && pendingDecoyUpgrades.size) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (pendingDecoyUpgrades.size) return supports.loadSquarePillar();
      }
      return source;
    }).then(source => {
      if (!Array.isArray(source?.parts) || !source.parts.some(part => part.id === 'pillar_square_shaft')) return;
      squarePillarParts = source.parts;
      for (const upgrade of pendingDecoyUpgrades.values()) upgrade();
      pendingDecoyUpgrades.clear();
    }).finally(() => { squarePillarRequest = null; }); // A later spawn can try again if the asset is still unavailable.
  }
  function buildDecoyVisual(kit, height, salt) {
    const visual = new THREE.Group(); // Normalize the complete decoy, including the plinth, collar and capital.
    const furniture = window.ProceduralFurniture;
    let shaft;
    if (squarePillarParts && furniture?.buildPartMesh) {
      for (const part of squarePillarParts) {
        const mesh = furniture.buildPartMesh({ ...part, materialLighting:'unlit' }, 0x7b7466);
        window.RuinShaftSupportPillars.stretchStoneFaces(mesh);
        mesh.userData.devRuinFootprintIgnore = true; // The hazard record is the sole gameplay blocker.
        visual.add(mesh);
        if (part.id === 'pillar_square_shaft') shaft = mesh;
      }
      const bounds = new THREE.Box3().setFromObject(visual);
      const size = bounds.getSize(new THREE.Vector3()); // Stay inside the existing hazard footprint and vertical clearance.
      const center = bounds.getCenter(new THREE.Vector3());
      visual.scale.set(.62 / size.x, height / size.y, .62 / size.z);
      visual.position.set(-center.x * visual.scale.x, -bounds.min.y * visual.scale.y, -center.z * visual.scale.z);
      visual.userData.authoredDecoyPillar = true;
    } else {
      const geometry = new THREE.CylinderGeometry(.39, .44, height, 4); // Cracked tapered stone stays readable while the full model loads.
      geometry.rotateY(Math.PI / 4);
      geometry.translate(0, height / 2, 0);
      shaft = new THREE.Mesh(geometry, furniture?.makePartMaterial?.({
        materialTexture:'carved_smooth.png',materialLighting:'unlit',materialFillMode:'never',color:'#726d63',
      }) || kit.makeBasic(0x726d63));
      window.RuinShaftSupportPillars?.stretchStoneFaces?.(shaft);
      shaft.userData.devRuinFootprintIgnore = true;
      visual.add(shaft);
    }
    const profile = crackSurfaceProfile(shaft); // Native and spawned traps use the same surface-following warning art.
    return {visual, cracks:profile ? addPillarCracks(shaft, profile, salt) : []};
  }
  function disposePillarVisual(visual) {
    visual.traverse(node => {
      if (!node.isMesh) return;
      node.geometry?.dispose?.();
      node.material?.dispose?.();
    }); // Spawned parts own their geometry/materials. The furniture cache owns their shared texture.
  }
  function makeExplodingPillar(kit,x,z,y,height,id,{boss=null,external=false}={}) {
    const summoned = !!boss;
    const group = new THREE.Group();
    group.position.set(x,y,z);group.name='hronal_exploding_pillar';
    const salt = hashPillar(id); // Each pillar keeps the same crack pattern through the asset load.
    const {visual, cracks} = buildDecoyVisual(kit, height, salt);
    group.add(visual);
    group.scale.y=summoned?.001:1; // Group pivot stays at ground level so only the height rises visibly.
    world.group.add(group);
    const tag=summoned?'lich-theme-boss-'+id:'lich-theme-pillars'; // Separate tag allows single boss-pillar collision cleanup.
    const pillar={x,z,y,height,width:.62,group,cracks,phase:summoned?'emerging':'idle',elapsed:0,pulses:0,riseElapsed:0,temporary:summoned,owner:boss,tag,arena:!!world.isTestingArena,external}; // Only generated ruins own DevRandomRuinTileOccupancy registration; shaft-platform pillars (external) are non-colliding and height-gated.
    world.pillars.push(pillar);
    if(!pillar.arena&&!pillar.external)window.DevRandomRuinTileOccupancy?.addSolidBox?.(id,
      {cx:x,cz:z,halfX:.31,halfZ:.31},()=>pillar.phase!=='spent'&&pillar.phase!=='emerging',tag); // Fixed footprint; the arena instead uses a live AreaFootprintBlockers provider.
    if (!visual.userData.authoredDecoyPillar && window.ProceduralFurniture?.buildPartMesh) {
      pendingDecoyUpgrades.set(pillar, () => {
        if (!group.parent?.parent) return;
        const authored = buildDecoyVisual(kit, height, salt); // Keep the existing rise, collision and charge state.
        group.remove(visual);
        disposePillarVisual(visual);
        group.add(authored.visual);
        pillar.cracks = authored.cracks;
        showPillarCracks(pillar);
      });
      loadSquarePillar();
    }
    return pillar;
  }
  // A shaft jump platform's pillar (js/ruin-jump-shaft.js): same charge/pulse/blast
  // pipeline as every Hronal pillar, but it never blocks movement and only reacts to
  // the player standing near its own platform height (platforms of other stories can
  // share its X/Z).
  function addPlatformPillar({x,z,y,height=2.4,id='platform'}={}) {
    if(world?.theme!=='hronal'||!Number.isFinite(x)||!Number.isFinite(z)||!Number.isFinite(y))return null;
    return makeExplodingPillar(world.kit,x,z,y,height,'jump-'+id,{external:true});
  }
  function clearArenaBossPillars() {
    if(!arenaWorld)return;
    const active=arenaWorld; // Teardown acts on this one arena scene even if a generated ruin world has since become active.
    active.unregisterFootprint?.(); // Remove the Testing Arena's native player/NPC/projectile blocker before disposing its meshes.
    for(const pillar of active.pillars)releaseBossPillar(pillar);
    for(const burst of active.bursts)disposeShardBurst(burst);
    for(const retired of active.shardPool?.values()||[])for(const burst of retired)disposeShardBurst(burst);
    active.group.parent?.remove?.(active.group);
    arenaWorld=null;
  }
  function ensureArenaBossWorld(boss) {
    if(!boss?.scene?.add)return null;
    if(arenaWorld?.scene===boss.scene)return arenaWorld;
    clearArenaBossPillars();
    const deps=boss._specialToolDeps||{}; // Actual injected arena deps, not a second collision/height implementation.
    const tile=Number(deps.TILE)||64; // Sprite-grid-to-world conversion for the stand-alone demo arena.
    const grid=boss.areaGrid||[]; // Existing arena geometry establishes a safe extent when available.
    const centerX=Math.floor((Number(boss.x)||0)/tile),centerZ=Math.floor((Number(boss.y)||0)/tile);
    const minX=grid.length?0:centerX-9,minZ=grid.length?0:centerZ-9;
    const maxX=grid[0]?.length||centerX+10,maxZ=grid.length||centerZ+10;
    const floorSet=new Set(); // One arena-local walkable-grid cache, initialized once; the real terrain occupancy check still validates each placement.
    for(let z=minZ;z<maxZ;z++)for(let x=minX;x<maxX;x++)floorSet.add(tileKey(x,z));
    const group=new THREE.Group();group.name='azgarlu_arena_exploding_pillars';boss.scene.add(group);
    const kit={
      deps:{...deps,TILE:tile},
      makeBasic:color=>new THREE.MeshBasicMaterial({color}),
      sampleSupport:(x,z)=>({y:Number(deps.worldSurfaceY?.(x*tile,z*tile))||0}), // Same actual arena heightmap as creature movement.
    };
    const surface=Number(deps.worldSurfaceY?.(boss.x,boss.y))||0;
    arenaWorld={scene:boss.scene,isTestingArena:true,theme:'hronal',kit,group,context:{floorSet,root:group,meta:{floorSurfaceY:surface}},
      rooms:[{id:'arena',bounds:{minX,maxX,minZ,maxZ}}],ceilingY:surface+4.2,
      pillars:[],bossPillarSequence:0,bursts:[],lights:[],dummy:new THREE.Object3D(),unregisterFootprint:null}; // Same rising-pillar state machine, with an arena-local physical blocker.
    const arena=arenaWorld; // Stable provider identity; retired arenas cannot block later scenes.
    arena.unregisterFootprint=window.AreaFootprintBlockers?.register?.('azgarlu-arena-pillars',{
      area:'map_dev_arena',enabled:()=>arenaWorld===arena&&!!arena.group.parent,
      blocksBox:(x,z,half=0,worldY=null)=>arena.pillars.some(p=>p.phase!=='emerging'&&p.phase!=='spent'
        && Math.abs(x-p.x)<=half+.31&&Math.abs(z-p.z)<=half+.31
        && (worldY==null||(worldY>=p.y&&worldY<=p.y+p.height))), // Player, enemies and projectiles all use native area footprint collision.
    })||null;
    return arenaWorld;
  }
  function updateArenaBossPillars(dt) {
    if(!arenaWorld||!(dt>0))return;
    if(!arenaWorld.group.parent){clearArenaBossPillars();return;}
    const previous=world;world=arenaWorld; // Existing Hronal pillar update owns pulse timing, blast and debris in both arena and dungeon.
    try {
      const deps=arenaWorld.kit.deps;
      const actors=[deps.player,...(deps.hostileObjects||[])].filter(a=>a&&Number(a.health)>0&&(!a.areaId||a.areaId==='map_dev_arena'));
      updatePillars(arenaWorld.kit,dt,actors);
      updateBursts(dt);
    }finally{world=previous;}
  }
  function spawnBossPillar(boss,target) {
    const selected=boss?.areaId==='map_dev_arena'?ensureArenaBossWorld(boss):boss?.areaId===MAP_ID?world:null; // The named guardian works in the Testing Arena and the authored dungeon.
    if(!selected)return 0;
    const previous=world;world=selected;
    try{return spawnBossPillarInWorld(boss,target);}finally{world=previous;}
  }
  function spawnBossPillarInWorld(boss,target) {
    if(!world||world.theme!=='hronal'||!boss?.isSpecialLich||boss.specialLichId!=='azgarlu'||!target||Number(target.health)<=0)return 0;
    const arena=world.isTestingArena?world.rooms[0]?.bounds:window.DevRandomRuinSanctum?.getState?.()?.layout?.arena; // Generated ruin uses its sanctum walls; Testing Arena uses its own grid boundaries.
    const tile=Number(world.kit?.deps?.TILE)||64; // Convert game actor coordinates to authored room tiles.
    const x=Number(target.x)/tile,z=Number(target.y)/tile;
    if(!Number.isFinite(x)||!Number.isFinite(z))return 0;
    const chamber=arena||roomAt({x,z})?.bounds; // Test ruins without a sanctum still use their real authored room bounds.
    if(!chamber)return 0;
    if(world.pillars.filter(p=>p.temporary&&p.phase!=='spent').length>=BOSS_PILLAR_MAX_ACTIVE)return 0;
    const offsets=[[1.5,0],[-1.5,0],[0,1.5],[0,-1.5],[1.1,1.1],[-1.1,-1.1]]; // Explicit fixed-footprint placement slots avoid popping directly on the target.
    const sequence=world.bossPillarSequence++; // Rotate those safe placement slots between rare casts.
    for(let k=0;k<offsets.length;k++) {
      const o=offsets[(sequence+k)%offsets.length];
      const px=Math.floor(between(x+o[0],Number(chamber.minX)+.9,Number(chamber.maxX)-1.9))+.5;
      const pz=Math.floor(between(z+o[1],Number(chamber.minZ)+.9,Number(chamber.maxZ)-1.9))+.5;
      const ground=floorY(world.kit,px,pz);
      if(!clearAt(px,pz,ground)||world.pillars.some(p=>p.phase!=='spent'&&Math.hypot(p.x-px,p.z-pz)<1.2))continue;
      const height=Math.min(4.4,world.ceilingY-ground);
      if(height<1.7)continue;
      makeExplodingPillar(world.kit,px,pz,ground,height,'boss-'+sequence+'-'+k,{boss});
      window.DevRandomRuinTileOccupancy?.refresh?.();lastEvent='hronal:azgarlu-pillar-rising';
      return 1;
    }
    return 0; // No pillar is created without a clear, real piece of ruin floor.
  }
  function releaseBossPillar(pillar) {
    pendingDecoyUpgrades.delete(pillar);
    if(!pillar.arena)window.DevRandomRuinTileOccupancy?.clearSolids?.(pillar.tag); // Arena summons never touch the generated-ruin collision registry.
    pillar.group.parent?.remove?.(pillar.group);
    disposePillarVisual(pillar.group);
  }
  function makePillars(kit) {
    const mixedRooms = findMixedPillarRooms(world.context); // Hollow-target rooms reuse their original non-target square support meshes.
    for (const room of world.rooms) {
      const mixed = mixedRooms.get(room.id); // Only exact authored square-pillar geometry qualifies in a room with real niche targets.
      if (mixed?.targets.length) {
        if (mixed.supports.length) convertMixedRoomDecoys(kit,room,mixed);
        continue; // A room made entirely of real target housings must never gain an extra decoy trap.
      }
      if (room.index % 2 !== 0) continue; // Other Hronal rooms retain the earlier supplemental corner hazard.
      const b = room.bounds;
      const candidates = [
        { x:b.minX + 1.1, z:b.minZ + 1.1 }, { x:b.maxX - 1.1, z:b.maxZ - 1.1 },
        { x:b.minX + 1.1, z:b.maxZ - 1.1 }, { x:b.maxX - 1.1, z:b.minZ + 1.1 },
      ];
      const point = candidates.find(p => clearAt(p.x, p.z, floorY(kit, p.x, p.z)));
      if (!point) continue;
      const y = floorY(kit, point.x, point.z), height = world.ceilingY - y;
      if (height < 1.7) continue;
      makeExplodingPillar(kit,point.x,point.z,y,height,'hronal-pillar-'+room.id);
    }
  }
  function playerFeetY(kit) {
    const player=kit.deps?.player,feet=Number(player?.physicalFeetY);
    return Number.isFinite(feet)?feet:Number(window.DevRandomRuin?.getPlayerGroundSupportY?.());
  }
  function inBlast(kit,actor,pillar) { // Horizontal radius, plus a height gate for platform pillars.
    if(distance(pointOf(actor,kit.deps.TILE),pillar)>PILLAR_RADIUS)return false;
    if(!pillar.external)return true;
    if(actor!==kit.deps.player)return false;
    const feet=playerFeetY(kit);
    return !Number.isFinite(feet)||Math.abs(feet-pillar.y)<2.3;
  }
  function updatePillars(kit, dt, actors) {
    for (const pillar of world.pillars) {
      if (pillar.phase === 'spent') continue;
      if (pillar.phase === 'emerging') {
        pillar.riseElapsed=Math.min(BOSS_PILLAR_RISE_SECONDS,pillar.riseElapsed+dt);
        const t=pillar.riseElapsed/BOSS_PILLAR_RISE_SECONDS;
        pillar.group.scale.y=Math.max(.001,t*t*(3-2*t)); // Ease from the floor to full height; XZ shape and preset collision footprint stay constant.
        if(t>=1){pillar.phase='charging';pillar.elapsed=0;pillar.pulses=0;window.DevRandomRuinTileOccupancy?.refresh?.();}
        continue;
      }
      if (pillar.phase === 'idle') {
        if (!actors.some(a => inBlast(kit, a, pillar))) continue;
        pillar.phase = 'charging'; pillar.elapsed = 0; pillar.pulses = 0;
      }
      pillar.elapsed += dt;
      while (pillar.pulses < 3 && pillar.elapsed >= pillar.pulses * PULSE_SECONDS) {
        const gain = [.25, 1, 1.5][pillar.pulses]; // Author's exact three pulse gains.
        playRockPulse(gain);
        pillar.pulses++;
        showPillarCracks(pillar);
        if (pillar.light) pillar.light.strength = .34 + pillar.pulses * .20;
        lastEvent = 'hronal:pulse-' + pillar.pulses;
      }
      if (pillar.elapsed < 3) continue; // Blast one second after the third pulse.
      pillar.phase = 'spent';
      pendingDecoyUpgrades.delete(pillar);
      pillar.group.visible = false; // Existing V50 support footprints automatically become inactive when the ancestor is hidden.
      releasePillarCameraOcclusion(pillar); // Drop the matching source mesh from camera raycasting as well.
      if (pillar.light) pillar.light.strength = 0; // No ghost glow remains after the native pillar explodes.
      window.DevRandomRuinTileOccupancy?.refresh?.(); // Remove destroyed pillar collision on the same frame as the explosion.
      emitShards(pillar.x, pillar.y + pillar.height * .45, pillar.z, 0x726359, PILLAR_RADIUS, 64, pillar.height, pillar.width || .62);
      emitShards(pillar.x, pillar.y + pillar.height * .5, pillar.z, 0xff6419, PILLAR_RADIUS * .85, 24);
      for (const actor of actors) {
        if (inBlast(kit, actor, pillar)) {
          window.ResourceSystem?.addAffliction?.(actor, 'burningHealth', 25);
          window.ResourceSystem?.spendFooting?.(actor, 22, 'Hronal exploding pillar');
        }
      }
      lastEvent = 'hronal:pillar-burst';
    }
    for(let i=world.pillars.length-1;i>=0;i--) {
      const pillar=world.pillars[i];
      if(pillar.temporary&&pillar.phase==='spent'){releaseBossPillar(pillar);world.pillars.splice(i,1);} // No lingering spawned collision or geometry.
    }
  }
  function updateIcicles(kit, dt, actors) {
    for (const spike of world.icicles) {
      if (spike.phase === 'done') continue;
      if (spike.phase === 'hanging') {
        if (actors.some(a => distance(pointOf(a, kit.deps.TILE), spike) < 2)) {
          spike.phase = 'falling'; spike.speed = .5; playRockPulse(.8,2); lastEvent = 'tothal:icicle-fall';
        }
      } else {
        spike.speed = Math.min(3.4, spike.speed + dt * 2.3); // Enough fall time to step or dodge out.
        spike.mesh.position.y -= spike.speed * dt;
        if (spike.mesh.position.y - spike.deepest > spike.ground + .06) continue;
        spike.mesh.visible = false; spike.phase = 'done';
        playRockImpact();
        emitShards(spike.x, spike.ground + .1, spike.z, 0xaad9ff, 2, 28);
        for (const actor of actors) if (actor !== spike.owner && !(actor.isSpecialLich && actor.lichType === 'tothal') && distance(pointOf(actor, kit.deps.TILE), spike) < 2) { // Nanahi is immune to every icicle in her sanctum; her skeleton minions are not.
          window.ResourceSystem?.addAffliction?.(actor, 'shatteredStamina', 13);
          window.ResourceSystem?.spendFooting?.(actor, 10, 'falling icicle');
          const fromX=spike.x*kit.deps.TILE,fromZ=spike.z*kit.deps.TILE; // Impact center produces outward canonical knockback.
          const options={footingDamageMultiplier:0,attacker:null}; // Unowned icicle hazard cannot be mistaken for a legacy player attack.
          const sourceX=actor.x===fromX&&actor.y===fromZ?fromX-1:fromX; // Exact-center hits still have a defined outward direction.
          if(actor===kit.deps.player)kit.deps.damagePlayer?.(18,sourceX,fromZ,220,options);
          else kit.deps.damageCreature?.(actor,18,sourceX,fromZ,220,options);
        }
        lastEvent = 'tothal:icicle-shatter';
      }
    }
  }
  function initialPlasmCluster(kit,room) {
    const b=room.bounds;
    // Deterministically pick a 2x2, 3x3 or 4x4 contiguous puddle. A full
    // clear square is required: the seed can never be split around furniture
    // or through a wall. If the chosen size cannot fit, try smaller squares.
    const size=2+Math.floor(seeded(room.index,0x1919)*3);
    const candidates=[];
    for(let z=Math.ceil(b.minZ);z+1<b.maxZ;z++){
      for(let x=Math.ceil(b.minX);x+1<b.maxX;x++){
        candidates.push({x,z,sort:seeded(x*97+z*137,room.index+0x61b)});
      }
    }
    candidates.sort((a,b)=>a.sort-b.sort);
    for(let side=size;side>=2;side--){
      for(const origin of candidates){
        if(origin.x+side>b.maxX||origin.z+side>b.maxZ)continue;
        const cluster=[];
        let fits=true;
        for(let dz=0;dz<side&&fits;dz++)for(let dx=0;dx<side;dx++){
          const x=origin.x+dx,z=origin.z+dz,cx=x+.5,cz=z+.5;
          if(protectedPlasmTile(kit,x,z)||!clearAt(cx,cz,floorY(kit,cx,cz))){fits=false;break;}
          cluster.push(x+','+z);
        }
        if(fits)return new Set(cluster);
      }
    }
    return null; // No clear 2x2: do not plant a puddle through a solid or outside a room.
  }
  function makePlasm(kit) {
    for(const room of world.rooms){
      room.plasm=initialPlasmCluster(kit,room);
      room.plasmInitial=room.plasm ? new Set(room.plasm) : null; // Stable seed retained for diagnostics; active patches never grow, shrink or regenerate.
      room.plasmFloorY=new Map(); // Only the initial patch needs ground elevation; no room-wide floor scan per patch.
      for(const key of room.plasm||[]){
        const [x,z]=tileFromKey(key);
        room.plasmFloorY.set(key,floorY(kit,x+.5,z+.5));
      }
      room.plasmCap=room.plasm?.size||0; // Static occupancy is bounded exactly to its initial clear 2x2–4x4 cluster.
      room.plasmCulls=0;
    }
    const loader=new THREE.TextureLoader();
    const texture=loader.load(OIL_TEXTURE,t=>{t.wrapS=t.wrapT=THREE.RepeatWrapping;});
    world.ownedTexture=texture;
    // Snow-style curved edges; an individual patch is contiguous at birth and
    // remains in place until the entire ruin is left or regenerated.
    world.plasmMaterial=new THREE.MeshBasicMaterial({color:PLASM_COLOR,map:texture,transparent:true,opacity:PLASM_OPACITY,depthWrite:false}); // Shared dark oil base for ground patches, shaft platforms, the pit and bomb puddles.
    updatePlasmMesh(kit);
  }
  // Mirrors EnvironmentSurfaceMicroPlateau's snow: assemble the whole
  // connected patch, including its perimeter lip, BEFORE mapping the UVs.
  // The 9-slice mapper sees one real topological surface, not a copy of
  // canvas.png on each separate tile. Adjacent caps share their full-height
  // edge, while exposed edges slope down to ground.
  function plasmTextureCorners(patch,room) {
    // Build a deliberately low-detail connected quad lattice solely for
    // the shared snow nine-slice *UV solve*. Mapping thousands of curve
    // triangles every 500ms is prohibitively expensive; resolving two
    // triangles per cell and bilinearly transferring their mapped UVs
    // preserves one joined PNG and perimeter-aware border protection.
    const positions=[],indices=[];
    for(const key of patch){
      const [x,z]=tileFromKey(key),base=positions.length/3;
      positions.push(x,0,z,x+1,0,z,x,0,z+1,x+1,0,z+1);
      indices.push(base,base+2,base+3,base,base+3,base+1);
    }
    const source=new THREE.BufferGeometry();
    source.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    source.setIndex(indices);
    const corners=new Map();
    let mapping='continuous-planar-fallback';
    const mapper=window.HobunjiSurfaceStretchUV;
    if(typeof mapper?.mapGeometry==='function'){
      let mapped=null;
      try{
        mapped=mapper.mapGeometry(source,{
          label:'kanthic-plasm-room-'+room.index,
          angleToleranceDeg:89,edgeSourceFraction:.32,edgeReferenceWorldSize:6,
        });
        const p=mapped?.getAttribute?.('position'),uv=mapped?.getAttribute?.('uv');
        if(p&&uv?.count===p.count){
          for(let i=0;i<p.count;i++){
            const x=Math.round(p.getX(i)),z=Math.round(p.getZ(i));
            corners.set(x+','+z,[uv.getX(i),uv.getY(i)]);
          }
          mapping='edge-preserving-nine-slice';
        }
      }catch(error){console.warn?.('[kanthic-plasm] connected-surface UV mapping failed',error);}
      if(mapped&&mapped!==source)mapped.dispose?.();
    }
    source.dispose();
    return {corners,mapping};
  }
  function plasmHeightFactor(x,z,patch) {
    let nearest=.22; // Distance to the whole patch perimeter, shared by both sides of every tile seam.
    for(let tz=Math.floor(z-.22);tz<=Math.floor(z+.22);tz++){
      for(let tx=Math.floor(x-.22);tx<=Math.floor(x+.22);tx++){
        if(!patch.has(tx+','+tz))continue;
        const dx=Math.max(tx-x,0,x-tx-1),dz=Math.max(tz-z,0,z-tz-1); // Distance along an exposed unit edge, including its endpoints.
        if(!patch.has(tx+','+(tz-1)))nearest=Math.min(nearest,Math.hypot(dx,z-tz));
        if(!patch.has(tx+','+(tz+1)))nearest=Math.min(nearest,Math.hypot(dx,z-tz-1));
        if(!patch.has((tx-1)+','+tz))nearest=Math.min(nearest,Math.hypot(x-tx,dz));
        if(!patch.has((tx+1)+','+tz))nearest=Math.min(nearest,Math.hypot(x-tx-1,dz));
      }
    }
    const t=nearest/.22; // Smooth curved shoulder without independently tapering the adjoining tiles.
    return t*t*(3-2*t);
  }
  function makePlasmSurface(kit,room,withSeam=false,worldUv=false) {
    const patch=room.plasm;
    if(!patch?.size)return null;
    const axis=[0,.11,.22,.78,.89,1],width=axis.length;
    const pos=[],idx=[],uv=[],seam=[];
    const {corners,mapping}=worldUv?{corners:new Map(),mapping:'world-tiled'}:plasmTextureCorners(patch,room); // Explicit-tile patches (platforms, the pit, bomb puddles) tile the PNG at a fixed world scale: stretching one texture over a big patch looked nothing like the ground plasm.
    const coordBounds=[Infinity,Infinity,-Infinity,-Infinity];
    if(mapping!=='edge-preserving-nine-slice'){
      for(const key of patch){
        const [x,z]=tileFromKey(key);
        coordBounds[0]=Math.min(coordBounds[0],x);coordBounds[1]=Math.min(coordBounds[1],z);
        coordBounds[2]=Math.max(coordBounds[2],x+1);coordBounds[3]=Math.max(coordBounds[3],z+1);
      }
    }
    for(const key of patch){
      const [x,z]=tileFromKey(key);
      const a=corners.get(x+','+z),b=corners.get((x+1)+','+z);
      const c=corners.get(x+','+(z+1)),d=corners.get((x+1)+','+(z+1));
      const mapped=!!(a&&b&&c&&d&&mapping==='edge-preserving-nine-slice');
      const base=pos.length/3;
      for(let j=0;j<width;j++)for(let i=0;i<width;i++){
        const u=axis[i],v=axis[j];
        const factor=plasmHeightFactor(x+u,z+v,patch); // Concave corners use the same perimeter distance from either neighboring tile.
        pos.push(x+u,(room.plasmFloorY.get(key)??floorY(kit,x+.5,z+.5))+.006+PLASM_DEPTH*factor,z+v);
        if(withSeam){const rim=Math.pow(1-factor,2);seam.push(.85*rim,.3*rim,1.4*rim);} // Glow lives only on the sloped seam where the puddle meets the floor.
        if(mapped){
          uv.push(a[0]*(1-u)*(1-v)+b[0]*u*(1-v)+c[0]*(1-u)*v+d[0]*u*v,
            a[1]*(1-u)*(1-v)+b[1]*u*(1-v)+c[1]*(1-u)*v+d[1]*u*v);
        }else{
          if(worldUv)uv.push((x+u)/PLASM_WORLD_UV_TILES,(z+v)/PLASM_WORLD_UV_TILES);
          else uv.push((x+u-coordBounds[0])/Math.max(1,coordBounds[2]-coordBounds[0]),
            (z+v-coordBounds[1])/Math.max(1,coordBounds[3]-coordBounds[1]));
        }
      }
      for(let j=0;j<width-1;j++)for(let i=0;i<width-1;i++){
        const v00=base+j*width+i,v10=v00+1,v01=v00+width,v11=v01+1;
        idx.push(v00,v01,v11,v00,v11,v10);
      }
    }
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    if(withSeam)geometry.setAttribute('color',new THREE.Float32BufferAttribute(seam,3));
    geometry.setIndex(idx);
    const mesh=new THREE.Mesh(geometry,world.plasmMaterial);
    mesh.name='kanthic_plasm_connected_room_'+room.index;
    mesh.userData.plasmUvMapping=mapping;
    mesh.userData.plasmTileCount=patch.size;
    mesh.frustumCulled=false;
    return mesh;
  }
  function updatePlasmMesh(kit,changedRoom=null) {
    if(!world.plasmMesh){
      world.plasmMesh=new THREE.Group();
      world.plasmMesh.name='kanthic_plasm_connected_surfaces';
      world.group.add(world.plasmMesh);
    }
    const rooms=changedRoom?[changedRoom]:world.rooms;
    for(const room of rooms){
      const old=world.plasmRoomMeshes.get(room.index);
      if(old){old.parent?.remove(old);old.geometry?.dispose?.();}
      world.plasmRoomMeshes.delete(room.index);
      const mesh=makePlasmSurface(kit,room);
      if(mesh){world.plasmMesh.add(mesh);world.plasmRoomMeshes.set(room.index,mesh);}
    }
  }
  function obstructed(a,b,kit) {
    const count = Math.ceil(distance(a,b) * 3);
    for (let i = 1; i < count; i++) {
      const t = i / count, x = a.x + (b.x-a.x)*t, z = a.z + (b.z-a.z)*t;
      if (!clearAt(x,z,floorY(kit,x,z))) return true;
    }
    return false;
  }
  function protectedPlasmTile(kit,x,z) {
    const checkpoints=kit.state?.checkpoints; // Read the live checkpoint owner, including later activations.
    const points=[world.context.spawn,checkpoints?.active?.point]; // Entrance and any custom active respawn are always safe.
    for(const point of points)if(point&&Math.abs(x+.5-point.x)<=1.5&&Math.abs(z+.5-point.z)<=1.5)return true;
    for(const door of checkpoints?.doorways||[]){
      const normal=door.axis==='x'?Math.abs(x+.5-door.x):Math.abs(z+.5-door.z); // Protect both doorway landing sides before they become checkpoints.
      const across=door.axis==='x'?Math.abs(z+.5-door.z):Math.abs(x+.5-door.x);
      if(normal<=1.5&&across<=door.width*.5+.8)return true;
    }
    return false;
  }
  function resetPlasmOnDeath(kit) {
    if(!world)return;
    restorePlasmPresentation();
    // Stationary patches are immutable: deaths only reset immersion, never rebuild geometry or change walkable space.
    world.sink=0;
    lastEvent='kanthic:immersion-reset';
  }
  function createSpellPlasm(x,z) {
    if(world?.theme!=='kanthic'||!Number.isFinite(x)||!Number.isFinite(z))return null;
    const kit=world.kit,patch={index:'spell',plasm:new Set(),plasmFloorY:new Map()};
    const baseX=Math.floor(x-.5),baseZ=Math.floor(z-.5);
    // A finite tile patch uses the very same curved, textured surface as room plasm.
    for(let dz=0;dz<2;dz++)for(let dx=0;dx<2;dx++){
      const tx=baseX+dx,tz=baseZ+dz,y=floorY(kit,tx+.5,tz+.5);
      if(protectedPlasmTile(kit,tx,tz)||!clearAt(tx+.5,tz+.5,y)||window.AdventuringJug?.isConsecrated?.({area:'map_i_dev_random_ruin',x:tx,z:tz,y}))continue;
      const key=tileKey(tx,tz),existing=plasmPatchAt(tx+.5,tz+.5,y);
      if(existing&&Math.abs(existing.plasmFloorY.get(key)-y)<.01)continue; // Never stack translucent copies of the same floor tile.
      patch.plasm.add(key);patch.plasmFloorY.set(key,y);
    }
    if(!patch.plasm.size)return null;
    patch.mesh=makePlasmSurface(kit,patch);
    world.group.add(patch.mesh);
    const owner=world;
    owner.spellPlasm.add(patch);
    return {get mesh(){return patch.mesh;},isActive:()=>owner.spellPlasm.has(patch)&&patch.plasm.size>0,contains(x,z,y){
      const key=tileKey(x,z);
      return owner.spellPlasm.has(patch)&&patch.plasm.has(key)&&
        (!Number.isFinite(y)||Math.abs(patch.plasmFloorY.get(key)-y)<.01);
    },dispose(){
      if(!owner.spellPlasm.delete(patch))return;
      patch.mesh?.parent?.remove(patch.mesh);patch.mesh?.geometry?.dispose?.();
    }};
  }

  // Explicit-tile plasm: jump-shaft platform slabs (permanent) and Kanthic bomb puddles
  // (timed). Tiles carry their own surface height, so stacked floors and elevated
  // platforms work. ignoreClear skips the floor-set/solid/checkpoint filters (platform
  // slabs float over empty shaft air); timed patches fade out over their last second.
  function createPlasmPatch(tiles,opts={}) {
    if(world?.theme!=='kanthic'||!Array.isArray(tiles)||!tiles.length)return null;
    const kit=world.kit,patch={index:opts.label||'tiles',plasm:new Set(),plasmFloorY:new Map(),timed:false,parent:opts.parent||world.group};
    for(const t of tiles){
      const tx=Math.floor(Number(t.x)),tz=Math.floor(Number(t.z));
      if(!Number.isFinite(tx)||!Number.isFinite(tz))continue;
      const y=Number.isFinite(Number(t.y))?Number(t.y):floorY(kit,tx+.5,tz+.5);
      if(window.AdventuringJug?.isConsecrated?.({area:'map_i_dev_random_ruin',x:tx,z:tz,y}))continue; // Even ignoreClear platform/drip/bomb deposits respect consecration.
      if(!opts.ignoreClear&&(protectedPlasmTile(kit,tx,tz)||!clearAt(tx+.5,tz+.5,y)))continue;
      const key=tileKey(tx,tz),existing=plasmPatchAt(tx+.5,tz+.5,y);
      if(existing&&Math.abs(existing.plasmFloorY.get(key)-y)<.01)continue;
      patch.plasm.add(key);patch.plasmFloorY.set(key,y);
    }
    if(!patch.plasm.size)return null;
    const ttl=Number(opts.ttl);
    patch.mesh=makePlasmSurface(kit,patch,ttl>0); // Same edge-preserving mapping as ground plasm (the oil PNG has its own rim).
    if(!patch.mesh)return null;
    if(ttl>0){ // Temporary plasm is the SAME material as the permanent kind; only a faint violet glow along its seam tells them apart.
      patch.timed=true;patch.life=ttl;patch.ttl=ttl;
      patch.material=world.plasmMaterial.clone();
      patch.mesh.material=patch.material;
      patch.glowMaterial=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:1,blending:THREE.AdditiveBlending,depthWrite:false,toneMapped:false});
      const glow=new THREE.Mesh(patch.mesh.geometry,patch.glowMaterial);
      glow.position.y=.004;glow.frustumCulled=false;glow.name='kanthic_plasm_seam_glow';patch.mesh.add(glow);
      (world.timedPlasm||(world.timedPlasm=new Set())).add(patch);
    }
    patch.parent.add(patch.mesh); // Wing pit art follows its story's existing visibility root.
    const owner=world;owner.spellPlasm.add(patch);
    const dispose=()=>{
      if(!owner.spellPlasm.delete(patch))return;
      owner.timedPlasm?.delete(patch);
      patch.mesh?.parent?.remove(patch.mesh);patch.mesh?.geometry?.dispose?.();patch.material?.dispose?.();patch.glowMaterial?.dispose?.();
    };
    patch.dispose=dispose;
    return {get mesh(){return patch.mesh;},get tiles(){return patch.plasm.size;},isActive:()=>owner.spellPlasm.has(patch)&&patch.plasm.size>0,contains(x,z,y){
      const key=tileKey(x,z);
      return owner.spellPlasm.has(patch)&&patch.plasm.has(key)&&(!Number.isFinite(y)||Math.abs(patch.plasmFloorY.get(key)-y)<.01);
    },dispose};
  }
  // A circular puddle of temporary plasm (Kanthic witch-bomb blast). Each tile rests on
  // the support under the blast height (platform or floor), so a bomb that goes off on a
  // shaft platform paints that platform, not the ground story below it.
  function createPlasmPuddle(x,z,{radius=3.2,ttl=5,y=null}={}) {
    if(world?.theme!=='kanthic'||!Number.isFinite(x)||!Number.isFinite(z))return null;
    const DS=window.DynamicSurfaces,tiles=[],range=Math.max(.6,Number(radius)||3.2),phase=seeded(Math.floor(x*13+z*29),0x77)*6.283;
    for(let tz=Math.floor(z-range);tz<=Math.floor(z+range);tz++)for(let tx=Math.floor(x-range);tx<=Math.floor(x+range);tx++){
      const cx=tx+.5,cz=tz+.5;
      const dxp=cx-x,dzp=cz-z,dist=Math.hypot(dxp,dzp),theta=Math.atan2(dzp,dxp);
      const wobble=.74+.2*Math.sin(theta*3+phase)+.12*Math.sin(theta*5+phase*1.7)+.1*(seeded(tx*31+tz*17,0x9a5)-.5); // Ragged outline instead of a perfect disc.
      if(dist>range*Math.min(1,wobble*1.15)||protectedPlasmTile(world.kit,tx,tz))continue; // Entrance and checkpoint landings are never plasm.
      let tileY;
      if(Number.isFinite(y)){
        const support=DS?.sampleSupport?.(cx,cz,{minY:y-2.6,maxY:y+.35,pad:.02});
        if(!support)continue; // Nothing to pool on: no plasm hanging in shaft air.
        tileY=support.y;
      }
      tiles.push({x:tx,z:tz,y:tileY});
    }
    return createPlasmPatch(tiles,{ttl,label:'bomb-puddle',ignoreClear:true});
  }
  function createSkeletonPlasmTile(tx,tz,y) {
    if(world?.theme!=='kanthic'||![tx,tz,y].every(Number.isFinite)||protectedPlasmTile(world.kit,tx,tz))return null;
    if(window.DevRandomRuinTileOccupancy?.solidAt?.(tx+.5,tz+.5,.27,y+.35))return null;
    return createPlasmPatch([{x:tx,z:tz,y}],{ttl:5,label:'skeleton-drip',ignoreClear:true}); // Caller proved the support at this height; shaft platforms need not be in the floor-zero set.
  }
  function tickTimedPlasm(dt) {
    if(!world?.timedPlasm?.size)return;
    for(const patch of [...world.timedPlasm]){
      patch.life-=dt;
      if(patch.life<=0){patch.dispose?.();continue;}
      if(patch.material&&patch.life<1){const k=Math.max(0,patch.life);patch.material.opacity=PLASM_OPACITY*k;if(patch.glowMaterial)patch.glowMaterial.opacity=k;} // One-second fade, then gone.
    }
  }

  function plasmTileCenters() {
    if(world?.theme!=='kanthic')return [];
    const points=[];
    const seen=new Set();
    const append=patch=>{
      for(const key of patch?.plasm||[]){
        if(seen.has(key))continue;
        seen.add(key);
        const [x,z]=tileFromKey(key);
        points.push({x:x+.5,z:z+.5,y:patch.plasmFloorY?.get(key)??floorY(world.kit,x+.5,z+.5)});
      }
    };
    for(const room of world.rooms)append(room);
    for(const patch of world.spellPlasm)append(patch);
    return points;
  }

  function resetBossHazards(boss) {
    if (!world || !boss) return;
    if (world.bossIcicleEmitter?.boss === boss) world.bossIcicleEmitter = null;
    for (const icicle of world.icicles) {
      if (icicle.temporary && icicle.owner === boss) icicle.mesh.parent?.remove?.(icicle.mesh); // Shared icicle geometry remains owned by the room, not this attack.
    }
    world.icicles = world.icicles.filter(icicle => !(icicle.temporary && icicle.owner === boss));
    for (const pillar of world.pillars) if (pillar.temporary && pillar.owner === boss) releaseBossPillar(pillar);
    world.pillars = world.pillars.filter(pillar => !(pillar.temporary && pillar.owner === boss));
    window.DevRandomRuinTileOccupancy?.refresh?.(); // Removed Azgarlu pillars must stop blocking dodges and projectiles immediately.
  }

  function clearPlasmSources(sources) {
    if(world?.theme!=='kanthic'||!sources?.length)return 0;
    const kit=world.kit;let removed=0;
    function erase(patch){
      if(!patch.plasm?.size)return false;
      let changed=false;
      for(const source of sources){
        const {x,z,y}=source,range=Math.max(.1,Number(source.radius)||1.5),rangeSq=range*range;
        if(!Number.isFinite(x+z))continue;
        // Look up only the handful of tiles near each flame; never scan a giant shaft patch.
        for(let tz=Math.floor(z-range);tz<=Math.floor(z+range);tz++)for(let tx=Math.floor(x-range);tx<=Math.floor(x+range);tx++){
          const key=tileKey(tx,tz);
          if(!patch.plasm.has(key)||(tx+.5-x)**2+(tz+.5-z)**2>rangeSq)continue;
          if(Number.isFinite(y)&&(!Number.isFinite(patch.plasmFloorY.get(key))||Math.abs(patch.plasmFloorY.get(key)-y)>(source.floorTolerance??1.2)))continue;
          patch.plasm.delete(key);patch.plasmFloorY.delete(key);removed++;changed=true;
        }
      }
      return changed;
    }
    for(const room of world.rooms)if(erase(room)){
      updatePlasmMesh(kit,room);room.plasmCleansed=(room.plasmCleansed||0)+1;
    }
    for(const patch of world.spellPlasm){
      if(!erase(patch))continue;
      if(!patch.plasm.size){
        if(patch.dispose)patch.dispose();
        else{patch.mesh?.parent?.remove(patch.mesh);patch.mesh?.geometry?.dispose?.();world.spellPlasm.delete(patch);}
        continue;
      }
      const old=patch.mesh;
      const next=makePlasmSurface(kit,patch,patch.timed);
      if(next){
        if(patch.timed){
          next.material=patch.material;
          const glow=new THREE.Mesh(next.geometry,patch.glowMaterial);
          glow.position.y=.004;glow.frustumCulled=false;glow.name='kanthic_plasm_seam_glow';next.add(glow);
        }
        (patch.parent||world.group).add(next); // A partially cleansed pit retains its original story owner.
      }
      old?.parent?.remove(old);old?.geometry?.dispose?.();patch.mesh=next;
    }
    if(removed)lastEvent='kanthic:cleansed-'+removed;
    return removed;
  }
  function clearPlasmRadius(x,z,radius=2.4) {
    return clearPlasmSources([{x:Number(x),z:Number(z),radius}]); // Legacy puzzle cleanse retains its authored all-height behavior.
  }

  function plasmPatchAt(x,z,supportY) {
    if(!world)return null;
    const key=tileKey(x,z);
    let best=null,bestDistance=Infinity;
    for(const room of world.rooms){
      if(!room.plasm?.has(key))continue;
      if(!Number.isFinite(supportY))return room;
      const distance=Math.abs(room.plasmFloorY.get(key)-supportY);
      if(distance<bestDistance){best=room;bestDistance=distance;}
    }
    for(const patch of world.spellPlasm){
      if(!patch.plasm.has(key))continue;
      if(!Number.isFinite(supportY))return patch;
      const distance=Math.abs(patch.plasmFloorY.get(key)-supportY);
      if(distance<bestDistance){best=patch;bestDistance=distance;}
    }
    return best;
  }

  // Sinking publishes a lowered presentation height. Every way OUT of the plasm (stepping off, the bomb puddle expiring
  // under you, jumping out, dying) must hand the real support height back, or the ruin keeps believing you stand
  // below the floor and jumps/movement misbehave afterwards.
  function restorePlasmPresentation() {
    if(!world?.presentationSunk)return;
    world.presentationSunk=false;
    window.DevRandomRuin?.setPresentationSink?.(0);
  }
  function updatePlasm(kit,dt) {
    const player=kit.deps.player,tile=kit.deps.TILE;
    if(!player||!tile)return;
    const point=pointOf(player,tile);
    if(!alive(player)){
      if(world.playerWasAlive!==false)resetPlasmOnDeath(kit);
      world.playerWasAlive=false;
      restorePlasmPresentation();
      return;
    }
    world.playerWasAlive=true;
    const key=tileKey(point.x,point.z);
    const jumpSupportY=player._freeJump?.phase==='supported'?player.physicalFeetY:null; // PlayerJump updates raised support before the ruin reconciles it.
    const playerY=Number(jumpSupportY??window.DevRandomRuin?.getPlayerGroundSupportY?.()??kit.deps.playerMesh?.position?.y); // Physical support chooses the matching tier when two floors share a tile.
    const room=plasmPatchAt(point.x,point.z,playerY);
    // Newly activated checkpoints are always safe, without altering or re-uploading the authored surface.
    if(!room?.plasm?.has(key)||protectedPlasmTile(kit,Math.floor(point.x),Math.floor(point.z))){
      world.sink=0;
      restorePlasmPresentation();
      return;
    }
    const baseY=room.plasmFloorY.get(key)??floorY(kit,point.x,point.z); // Keep static puddles at the original floor, even if a bridge appears later.
    if(kit.ownsPlayerMotion?.()||player.climbing||player.onClimbSurface||player._freeJump?.phase==='air'||playerY>baseY+PLASM_DEPTH+.08||playerY<baseY-.3){ // Compare physical heights even if the player was already sinking on another level.
      world.sink=0;
      restorePlasmPresentation();
      return; // Ropes, flying and elevated supports take precedence.
    }
    let patch=null,best=Infinity; // Nearest seeded tile attracts the player; avoid allocating/sorting an array every frame.
    for(const tileName of room.plasm){
      const [x,z]=tileFromKey(tileName);
      const center={x:x+.5,z:z+.5};
      const squared=(center.x-point.x)**2+(center.z-point.z)**2;
      if(squared<best){best=squared;patch=center;}
    }
    world.sink=Math.min(1,world.sink+dt/(room.timed ? BOMB_PLASM_SINK_SECONDS : PLASM_SINK_SECONDS)); // Respect the contacted patch's own hazard speed.
    const pull=Math.min(distance(point,patch),PLASM_PULL_TILES_S*dt*(1+world.sink));
    if(pull>0){
      const dx=patch.x-point.x,dz=patch.z-point.z,d=Math.max(.001,Math.hypot(dx,dz));
      const nx=point.x+dx/d*pull,nz=point.z+dz/d*pull;
      // Judge the pull at the plasm's own surface height: a raised shaft platform floats above the ground story's floorY.
      if(clearAt(nx,nz,baseY)||room.plasm.has(tileKey(nx,nz))){player.x=nx*tile;player.y=nz*tile;}
    }
    const bodyHeight=Math.max(.9,Number(kit.deps.playerMesh?.userData?.portraitModelHeight)||1.8);
    world.presentationSunk=true;
    window.DevRandomRuin?.setPresentationSink?.(world.sink*bodyHeight); // Visible on EVERY plasm, shaft platforms included (they re-publish their own stand height each frame).
    if(world.sink>=1){
      world.sink=0;
      player.health=0;
      if(SP.respawnAtCheckpoint?.('kanthic-plasm'))return;
      resetPlasmOnDeath(kit);
      world.playerWasAlive=false;
      kit.deps.handlePlayerDeath?.('kanthic-plasm');
      lastEvent='kanthic:plasm-death-reset';
    }
  }
  function onPlayerDeath(kit) {
    if(world?.theme!=='kanthic')return;
    resetPlasmOnDeath(kit); // Runs synchronously before checkpoint recovery restores health, so no death can be missed between frames.
    world.playerWasAlive=false;
  }
  function buildRooms(kit,context) {
    clearArenaBossPillars(); // Moving from the Testing Arena into a ruin cannot strand an old boss pillar scene.
    clear();
    if (context.hachutu===true || !['hronal','tothal','kanthic'].includes(context.theme) || !context.floorSet?.size) return; // The Hachutu dev wing never inherits unrelated Harlyao lich hazards or wall lighting.
    const rooms = (context.meta?.rooms || []).map((entry,index)=>({id:entry.id,index,bounds:kit.roomBounds(context.meta,entry)}));
    world = {
      theme:context.theme,context,rooms,kit,group:new THREE.Group(),dummy:new THREE.Object3D(),
      ceilingY:Number(context.ceilingY) || (Number(context.meta?.floorSurfaceY)||0) + (Number(context.meta?.wallHeight)||3),
      lights:[],pillars:[],bossPillarSequence:0,iceTiles:new Set(),icicles:[],icicleGeometries:[],bossIcicleVariants:[],icicleMaterial:null,bossIcicleEmitter:null,bursts:[],surfaceGeometries:new Map(),iceMesh:null,iceMaterial:null, // The single boss emitter belongs to this ruin and is discarded on clear.
      spellPlasm:new Set(),plasmMesh:null,plasmRoomMeshes:new Map(),plasmGeometry:null,plasmMaterial:null,ownedTexture:null,sink:0,playerWasAlive:true,
    };
    world.group.name = 'dev_ruin_lich_theme_'+world.theme;
    kit.group().add(world.group);
    makeRoomLights(kit);
    if (world.theme === 'hronal') { loadSquarePillar(); makePillars(kit); window.DevRandomRuinTileOccupancy?.refresh?.(); }
    if (world.theme === 'tothal') { makeIce(kit); makeIcicles(kit); preloadRockImpact(); }
    if (world.theme === 'kanthic') makePlasm(kit);
    lastEvent = 'generated:'+world.theme;
  }
  function update(kit, now, dt) {
    if (!world || world.context.root !== kit.state?.context?.root || dt <= 0) return;
    const actors = getActors(kit);
    if (world.theme === 'hronal') updatePillars(kit,dt,actors);
    if (world.theme === 'tothal') {
      updateIcicles(kit,dt,actors); // Player ice physics run inside native game.js movement, before collision.
      for (const spike of world.icicles) if (spike.temporary && spike.phase === 'done') spike.mesh.parent?.remove?.(spike.mesh); // Shared geometry/material remain owned by the ruin.
      world.icicles = world.icicles.filter(spike => !spike.temporary || spike.phase !== 'done');
    }
    if (world.theme === 'kanthic') {
      if(world.spellPlasm.size||world.rooms.some(room=>room.plasm?.size)){
        const player=kit.deps.player;
        const feet=Number(player?.physicalFeetY??window.DevRandomRuin?.getPlayerGroundSupportY?.()??kit.deps.playerMesh?.position?.y);
        world.fireCleanseClock=(world.fireCleanseClock||0)+dt; // Batch remote fires at 10 Hz; a held/belt flame still protects the player before every immersion tick.
        if(world.fireCleanseClock>=.1||world.lastFireCleanseAt==null){
          world.fireCleanseClock=0;world.lastFireCleanseAt=now;
          clearPlasmSources(window.PersistentGroundFire?.plasmFireSources?.('map_i_dev_random_ruin',window.DevRandomRuin?.getRuntimeContext?.()?.scene||world.context.scene||world.group.parent,player,kit.deps.TILE,feet)||[]);
        }else if(player&&alive(player)&&window.AdventuringTools?.isLit?.()&&Number.isFinite(feet)){
          // Only recompute when the flame actually enters a new tile or a hazard appears underfoot.
          const tile=kit.deps.TILE,x=player.x/tile,z=player.y/tile;
          const previous=world.lastTorchCleanse;
          if(!previous||Math.hypot(x-previous.x,z-previous.z)>.20||Math.abs(feet-previous.y)>.2||plasmPatchAt(x,z,feet)?.plasm?.has(tileKey(x,z))){
            clearPlasmSources([{x,z,y:feet,radius:1.5}]);world.lastTorchCleanse={x,z,y:feet};
          }
        }
      }
      updatePlasm(kit,dt);tickTimedPlasm(dt);
    }
    updateBursts(dt);
    badgeClock += dt;
    if (badgeClock >= .25) { // The composer snapshot already feeds mobile Pixel Probe; echo a compact live state in the in-game badge.
      badgeClock = 0;
      const report = snapshot();
      const segment = ' · lich '+world.theme[0].toUpperCase()+' P'+report.burstPillars+'/'+report.totalPillars+
        ' I'+report.iceTiles+' C'+report.fallenIcicles+'/'+report.icicles+' B'+report.activeBossIcicles+' K'+report.plasmTiles+
        ' sink'+Math.round(report.sinking*100)+'% '+report.lastEvent;
      window.DevRandomRuin?.setDebugBadgePart?.('lich',segment); // A keyed segment cannot accumulate duplicate warnings over time.
    }
  }
  function clear() {
    if (!world) return;
    for(const spike of world.icicles)spike.mesh.parent?.remove(spike.mesh); // Each cluster is a shared-variant single-mesh draw.
    for(const geometry of world.icicleGeometries||[])geometry.dispose();
    for(const shape of world.bossIcicleVariants||[])shape.geometry.dispose(); // Release the distinct single-icicle variants at ruin teardown.
    world.icicleMaterial?.dispose();
    for (const burst of world.bursts)disposeShardBurst(burst);
    for (const retired of world.shardPool?.values()||[])for(const burst of retired)disposeShardBurst(burst);
    for (const pillar of world.pillars) {
      pendingDecoyUpgrades.delete(pillar);
      if(pillar.temporary){releaseBossPillar(pillar);continue;} // Reroll/exit clears even partially emerged boss pillars.
      if (!pillar.sourcePillar) continue;
      pillar.sourcePillar.visible = true; // A reused V50 generator root must never retain the previous run's exploded state.
      restorePillarCameraOcclusion(pillar);
      for (const crack of pillar.cracks) {
        crack.parent?.remove(crack);
        crack.geometry.dispose();
        crack.material.dispose();
      }
    }
    window.DevRandomRuinTileOccupancy?.clearSolids?.('lich-theme-pillars'); // Reroll/leave cannot strand invisible, still-colliding Hronal columns.
    window.DevRandomRuinTileOccupancy?.refresh?.();
    world.ownedTexture?.dispose();
    const ownedGeometries=new Set(world.surfaceGeometries.values());
    const ownedMaterials=new Set([world.iceMaterial,world.plasmMaterial].filter(Boolean));
    world.group.parent?.remove(world.group);
    const icicleMeshes=new Set(world.icicles.map(spike=>spike.mesh));
    const burstMeshes=new Set(world.bursts.map(b=>b.mesh));
    for(const patch of world.spellPlasm)if(patch.parent&&patch.parent!==world.group)patch.dispose?.(); // Externally parented wing pits are not traversed below.
    world.spellPlasm.clear(); // The traversal below owns all remaining spell geometry.
    world.group.traverse(obj=>{
      if(!obj.isMesh||icicleMeshes.has(obj)||burstMeshes.has(obj))return;
      if(obj.isInstancedMesh)obj.dispose?.(); // Release each surviving ice/plasm instance buffer.
      if(obj.geometry)ownedGeometries.add(obj.geometry);
      for(const material of Array.isArray(obj.material)?obj.material:[obj.material])if(material)ownedMaterials.add(material);
    });
    for(const geometry of ownedGeometries)geometry.dispose?.();
    for(const material of ownedMaterials)material.dispose?.();
    world = null;
    badgeClock = 0;
  }
  function snapshot() {
    return world ? {
      theme:world.theme,rooms:world.rooms.length,lightSources:world.lights.length,
      chargedPillars:world.pillars.filter(p=>p.phase==='charging').length,
      burstPillars:world.pillars.filter(p=>p.phase==='spent').length,
      totalPillars:world.pillars.length,reusedDecoyPillars:world.pillars.filter(p=>!!p.sourcePillar).length,
      iceTiles:world.iceTiles.size,
      icicles:world.icicles.length,fallenIcicles:world.icicles.filter(p=>p.phase==='done').length,
      activeBossIcicles:world.icicles.filter(p=>p.temporary && p.phase!=='done').length, // Mobile diagnostics expose simultaneous falling boss icicles.
      activeShardBursts:world.bursts.length,shardPoolHits:world.shardPoolHits||0,shardPoolMisses:world.shardPoolMisses||0,
      pooledShardBursts:[...(world.shardPool?.values()||[])].reduce((total,entries)=>total+entries.length,0), // Mobile diagnostics of retained effect buffers.
      bossIcicleEmitter:world.bossIcicleEmitter ? {x:world.bossIcicleEmitter.x,z:world.bossIcicleEmitter.z} : null, // Reports where Nanahi's sole spawn point is pursuing.
      plasmTiles:world.rooms.reduce((n,r)=>n+(r.plasm?.size||0),0),
      plasmCapacity:world.rooms.reduce((n,r)=>n+(r.plasmCap||0),0),
      plasmCulled:world.rooms.reduce((n,r)=>n+(r.plasmCulls||0),0),
      plasmCleansed:world.rooms.reduce((n,r)=>n+(r.plasmCleansed||0),0),
      plasmGrowthMs:0, plasmStatic:true, latestChange:'Hronal traps share the authored cracked decoy pillar, including Azgarlu summons and shaft platforms.',
      sinking:world.sink,lastEvent,
    } : {active:false,lastEvent};
  }
  SP.registerComposer({id:'lichThemes',buildRooms,update,clear,snapshot,onPlayerDeath});
  window.DevRandomRuinLichThemes = Object.freeze({
    lightSources:()=>world?.lights||[],
    activeTheme:()=>world?.theme||null,
    snapshot,
    isIceAt:(x,z)=>!!world?.iceTiles?.has(tileKey(x,z)), // Identical coverage for rendering and native locomotion.
    movementPhysicsAt:(x,z)=>world?.theme==='tothal'&&(world.iceTiles.has(tileKey(x,z))||window.RuinJumpShaft?.isIceAt?.(x,z,window.DevRandomRuin?.getPlayerGroundSupportY?.()))?ICE_PHYSICS:null, // No allocations per game frame; jump-shaft ice platforms answer for their own height.
    addPlatformPillar,createPlasmPatch,createPlasmPuddle,createSkeletonPlasmTile,
    createSpellPlasm, // Lich drops share tile rendering, immersion and checkpoint recovery.
    trackBossBlizzard,stopBossBlizzard,triggerBossBlizzard,resetBossHazards, // Nanahi tracks one spawn point and releases one icicle into the ordinary hit/shatter handlers each time.
    spawnBossPillar,updateArenaBossPillars,clearArenaBossPillars, // Testing Arena and the real ruin use the same preset-footprint pillar charge and explosion pipeline.
    plasmTexture:() => world?.plasmMaterial?.map || null, // Shared Kanthic material source for headless Imlao's temporary body retexture.
    isPlasmAt:(x,z)=>!!plasmPatchAt(x,z), // Exact stationary render/physics occupancy.
    clearPlasmTile:t=>t?.area==='map_i_dev_random_ruin'?clearPlasmSources([{x:Math.floor(t.x)+.5,z:Math.floor(t.z)+.5,y:t.y,radius:.1,floorTolerance:.2}]):0,
    clearPlasmRadius, // Dungeon Fire removes only live Kanthic tiles, rebuilding just the connected surfaces it actually changes.
    plasmTileCenters, // The cleansing-brazier composer chooses a reproducible location on real plasm rather than an arbitrary room floor.
    isProtectedPlasmAt:(x,z)=>!!(world?.theme==='kanthic'&&protectedPlasmTile(world.kit,Math.floor(x),Math.floor(z))), // Shared landing/doorway safety for both room and lich-spell plasm.
  });
})();
