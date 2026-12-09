// Rootledoot fey locales. Only the current chunk can materialize a bait root;
// ordinary terrain and inactive locales require no meshes, NPCs or frame scans.
(() => {
  'use strict';
  const ZONES = new Set(['map_northern_cliffs','map_southern_cloud_forest']); // Only these wilderness zones contain Rootledoot sites.
  const BASE_CHANCE = 0.005; // Per eligible chunk per in-game day; tune without touching spawn/AI.
  const CHECK_SECONDS = 0.5; // Dormant work is throttled; active wave completion uses owned actors only.
  const ENTRY_TILES = 10; // Euclidean distance from the outer edge of the 3x3 footprint.
  const EXIT_TILES = 12; // Two-tile hysteresis prevents boundary flicker.
  const SPROUT_SECONDS = .65; // Quick cartoon overshoot, then settle at the authored root position.
  const WAVE_DELAY = 1.5; // Breathing room between waves.
  const WAVES = Object.freeze([['grunt','grunt'],['grunt','lieutenant','grunt'],['captain']]); // Final wave has exactly one Big Rootledoot.
  const ROOT_COLOR = '#AAA07C'; // Sampled ingredient color shared by ordinary Heftroot and extremities.
  const ROOT_ASSET = 'assets/objectsprites/heftroot.png'; // Same sprite as the farm's ready crop.
  const ROOT_SCALE = .5625 * .68 * .96; // Farm billboard × per-plant cluster scale × mature crop scale.
  const runtime=window.WildernessEncounterRuntime; // Shared terrain, scheduling, reward and portrait helpers.
  let deps = null; // Narrow game-owned adapters; no independent AI, combat or save loop.
  let active = null; // The one live locale, from bait through reward; each has its own async generation identity.
  const siteCache = new Map(); // Only successful/failed footprint lookups for nearby chunks during the current day.
  let siteCacheStamp = null; // Invalidates bounded lookup cache on zone/day/world changes.
  let lastZone=null; // Reset partial decision time on direct exterior transitions too.
  const clock=runtime.createInterval(CHECK_SECONDS); // Throttles only this encounter's own decisions.
  const journal=runtime.createJournal({getStamp:stamp,validReward:reward=>ZONES.has(reward?.zone)&&Number.isInteger(reward.site?.c)&&Number.isInteger(reward.site?.r)&&
    Number.isFinite(reward.height)&&reward.height>0&&reward.armament?.origin==='Fey'&&typeof reward.armament?.key==='string'});
  const {ledger,pendingRewards}=journal; // Preserve the existing on-disk ledger and pending-reward format.
  const loadArt=runtime.createSpriteSource(ROOT_ASSET); // Shared alpha crop, cached lazily for the root source.
  const rootTextures = new Map(); // One full authored farm image and one cropped boss image, shared by all locales.
  const defeat=runtime.createDefeatTracker(attacker=>!!(active?.phase==='combat'&&attacker?.rootledoot&&active.actors.has(attacker))); // Only this locale's attackers contribute to its defeat.
  let lastEvent = 'idle'; // In-game diagnostic snapshot and mobile farm log.

  const rand = () => deps?.rnd?.() ?? Math.random();
  function log(msg) { lastEvent=msg; window.__farmLog?.('[rootledoot] '+msg,'info'); }
  function init(injected) { if(deps)reset('reinitialized'); deps=injected; clock.reset(); }
  function area() { return deps?.getArea?.(); }
  function ownsScene(rec) { return active===rec&&runtime.sceneMatches(rec,area(),deps.getScene?.()); } // Scene identity also detects a same-zone rebuild.
  function stamp() { return String(deps?.worldId?.() || '')+':'+String(deps?.cycle?.() ?? 0); }
  function chunkSize() { return Math.max(4,Math.floor(Number(deps?.chunkSize?.())||16)); }
  function chunkOf(c,r) { return runtime.chunkOf(c,r,chunkSize()); }
  function keyFor(zone,c,r) { return zone+':'+c+','+r; }
  function sameChunk(x,y,chunk) { return runtime.sameChunk(x,y,chunk,chunkSize()); }
  function playerTile(p=deps.player) { return {c:Math.floor(p.x/deps.TILE),r:Math.floor(p.y/deps.TILE)}; }
  // Participants: every player in this zone (the local avatar always counts; a remote one only when ActorRegistry
  // places it here). Single-player: exactly [deps.player], so every check below reduces to the old local-player test.
  function playersHere() {
    const reg=window.ActorRegistry;
    if(active?.instance)return window.FeyPhenomenonInstances.participants(active.instance);
    if(!reg||reg.playerCount()<2)return [deps.player];
    const zone=area();
    return reg.getPlayers().filter(p=>p===deps.player||reg.areaOf(p)===zone);
  }
  function downed(p) { return p===deps.player?window.PlayerDowned?.isDowned?.()===true:p._downed===true; }
  function standing(p) { return p.health>0&&!downed(p); }
  function allDown() { return playersHere().every(downed); }
  function anyInChunk(chunk) { return playersHere().some(p=>sameChunk(p.x/deps.TILE,p.y/deps.TILE,chunk)); } // Presence, not health: matches the old dormancy rule.
  function anyStandingInChunk(chunk) { return playersHere().some(p=>standing(p)&&sameChunk(p.x/deps.TILE,p.y/deps.TILE,chunk)); }
  function tileAt(c,r) { return deps?.getGrid?.()?.[r]?.[c]; }
  function tileEligible(c,r,terrainOnly=false) {
    const tile=tileAt(c,r);
    if(!window.WildernessPlacementRules.groundEnemyAllowed(tile)||!deps.walkable(c,r))return false;
    return !terrainOnly||deps.isBareGround(tile);
  }
  function flatFootprint(c,r) {
    return runtime.flatFootprint(c,r,{tileAt,eligible:(x,y)=>tileEligible(x,y,true)});
  }
  function siteInChunk(zone,chunk) {
    const grid=deps.getGrid();
    return runtime.siteInChunk({chunk,size:chunkSize(),cols:grid?.[0]?.length||0,rows:grid?.length||0,
      seed:journal.stamp+':'+keyFor(zone,chunk.c,chunk.r),eligible:flatFootprint});
  }
  function footprintDistance(site,x,z) {
    return Math.hypot(Math.max(0,Math.abs(x-site.c-.5)-1.5),Math.max(0,Math.abs(z-site.r-.5)-1.5));
  }
  function isAccompanyingChild(actor) {
    return !!window.RomanceFamily?.feyFollowingPlayer?.(actor);
  }
  function humanoidNear(zone,centerX,centerZ,radius,site=null) {
    const registry=window.ActorRegistry;
    for(const p of runtime.peopleInArea({zone,walkers:deps.getNpcWalkers?.(),actors:[deps.hostiles,deps.companions],tileSize:deps.TILE,exclude:c=>!!c.rootledoot||registry?.isPlayer?.(c)||isAccompanyingChild(c)})){
      if(registry&&registry.instanceOf(p.actor)!==registry.WORLD_INSTANCE)continue;
      if((site?footprintDistance(site,p.x,p.z):Math.hypot(p.x-centerX,p.z-centerZ))<=radius)return true;
    }
    return false;
  }
  function withinEntry(site,p) {return footprintDistance(site,p.x/deps.TILE,p.y/deps.TILE)<=ENTRY_TILES;}
  function canEnter(site,p,zone) {
    return standing(p)&&withinEntry(site,p)&&!humanoidNear(zone,0,0,ENTRY_TILES,site)&&!humanoidNear(zone,p.x/deps.TILE,p.y/deps.TILE,ENTRY_TILES);
  }
  function canExit(site,p,zone) {
    return standing(p)&&footprintDistance(site,p.x/deps.TILE,p.y/deps.TILE)>EXIT_TILES&&!humanoidNear(zone,p.x/deps.TILE,p.y/deps.TILE,ENTRY_TILES);
  }
  function sproutCue(rec) {
    window.AudioSystem?.playObjectSfxKeyAt?.('cartoonySprout',rec.site.c+.5,rec.site.r+.5,rec.zone,deps.surfaceY(rec.site.c+.5,rec.site.r+.5),{earshotTiles:32});
  }
  function sproutPose(t) {
    const x=Math.max(0,Math.min(1,t)); // Back-out easing creates a brief overshoot before settling.
    const a=x-1, rise=1+2.70158*a*a*a+1.70158*a*a;
    return {rise,squash:1+.20*Math.sin(Math.PI*x)*Math.sin(Math.PI*2*x)};
  }
  function updateSprout(rec,dt) {
    if(!rec?.sprout||!rec.mesh)return;
    const a=rec.sprout;
    a.elapsed=Math.min(SPROUT_SECONDS,a.elapsed+Math.max(0,Number(dt)||0));
    const t=a.elapsed/SPROUT_SECONDS,pose=sproutPose(t);
    rec.mesh.position.y=a.y-(1-pose.rise)*a.h*1.3;
    rec.mesh.scale.set(a.w/pose.squash,a.h*pose.squash,1);
    if(t>=1){rec.mesh.position.y=a.y;rec.mesh.scale.set(a.w,a.h,1);rec.sprout=null;}
  }
  function npcInChunk(zone,chunk) {
    for(const p of runtime.peopleInArea({zone,walkers:deps.getNpcWalkers?.(),actors:[deps.hostiles,deps.companions],tileSize:deps.TILE,exclude:c=>!!c.rootledoot})){
      if(sameChunk(p.x,p.z,chunk))return true;
    }
    return false;
  }
  async function paintPortrait(canvas,behind=false) {
    const {crop}=await loadArt();
    canvas.rootledootOpaqueHeightFraction=runtime.paintPortrait(canvas,crop,{mirror:behind}); // Boss reward uses actual visible height.
  }
  function removeRoot(rec) {
    if(!rec?.mesh)return;rec.sprout=null;if(rec.instance)window.FeyPhenomenonInstances.untrackRoot(rec.instance,rec.mesh);rec.mesh.parent?.remove(rec.mesh);rec.mesh.material?.dispose();rec.mesh=null;
  }
  async function showRoot(rec,large=false) {
    const {raw,crop}=await loadArt();
    if(!ownsScene(rec))return false;
    if(!large&&(rec.instance?(!playersHere().length||!flatFootprint(rec.site.c,rec.site.r)):(deps.canActivate?.()===false||!anyInChunk(rec.chunk)||!flatFootprint(rec.site.c,rec.site.r)||npcInChunk(rec.zone,rec.chunk)))){reset('bait suppressed during artwork load');return false;} // Recheck asynchronous activation without spending the successful daily roll.
    const THREE=window.THREE;if(!THREE)return false;
    const art=large?crop:raw; // The bait preserves the farm PNG's authored padding; only NPC portraits and the boss reward use the opaque crop.
    if(!rootTextures.has(art)){const texture=new THREE.CanvasTexture(art);texture.magFilter=THREE.NearestFilter;texture.minFilter=THREE.NearestFilter;if(THREE.sRGBEncoding!==undefined)texture.encoding=THREE.sRGBEncoding;rootTextures.set(art,texture);}
    removeRoot(rec);
    const root=new THREE.Sprite(new THREE.SpriteMaterial({map:rootTextures.get(art),transparent:true,alphaTest:.04,depthWrite:true}));
    const height=large?(rec.bossRootHeight||1.2):ROOT_SCALE;
    root.scale.set(height*art.width/art.height,height,1);
    // A centered sprite at soil level is half buried, like a ripe farm Heftroot.
    root.position.set(rec.site.c+.5,deps.surfaceY(rec.site.c+.5,rec.site.r+.5)+.01,rec.site.r+.5);
    root.userData.noOutline=true;root.name=large?'fey_heftroot_reward':'heftroot_bait';
    rec.scene.add(root);rec.mesh=root;if(rec.instance)window.FeyPhenomenonInstances.trackRoot(rec.instance,root);
    if(rec.instance&&!large){
      rec.sprout={elapsed:0,y:root.position.y,h:height,w:height*art.width/art.height};
      updateSprout(rec,0);
      if(window.ActorRegistry?.instanceOf(deps.player)===rec.instance.id)sproutCue(rec);
    }
    return true;
  }
  function disposeActor(c) {
    const live = deps.hostiles.has(c) || deps.corpses?.has(c) || c.avatarRef?.group?.parent; // World teardown may already have disposed this actor.
    deps.hostiles.delete(c);deps.corpses?.delete(c);deps.companions?.delete(c);
    window.Combat?.cancelStagedForAttacker?.(c);window.Combat?.telegraph?.cancel?.(c);
    window.RangedWeapons?.cancelBanditAction?.(c);window.RangedWeapons?.retireOwnerProjectiles?.(c);window.BanditCombat?.cancelLunge?.(c);
    window.EnemyDodge?.cancel?.(c);window.Combat?.animalAttacks?.cancel?.(c);
    c.health=0;c._deathTransitionStarted=true;c._banditAction=null; // Prevent stale staged callbacks from treating a removed actor as alive.
    if(live)deps.despawn(c);
    window.BanditCaptainArmaments?.discard?.(c); // Release a unique weapon texture only after its holder has been disposed.
  }
  function reset(reason='reset') {
    const rec=active;active=null;defeat.reset();
    if(!rec)return;removeRoot(rec);
    for(const c of rec.actors)disposeActor(c);
    rec.actors.clear();if(rec.instance)window.FeyPhenomenonInstances.close(rec.instance,reason);if(rec.boss)window.BanditCaptainArmaments?.discard?.(rec.boss);
    log(reason);
  }
  function syncWorld() { journal.sync(()=>reset('world/shift changed')); }
  function activate(zone,chunk,site,key,entrant=null) {
    const scene=deps.getScene?.();if(!scene)return;
    const rec={zone,chunk,site,key,scene,phase:'bait',actors:new Set(),wave:0,delay:0,mesh:null,boss:null,building:false};
    if(entrant){
      const instances=window.FeyPhenomenonInstances;
      const occurrence=instances.open('rootledoot',zone);
      if(!occurrence||!instances.join(occurrence,entrant)){if(occurrence)instances.close(occurrence,'entry rejected');return false;}
      rec.instance=occurrence;rec.entrySite={...site}; // Boss harvest relocation must not move the phase boundary.
    }
    active=rec;
    void showRoot(rec).then(ok=>{if(!ok&&active===rec)failBait(rec,'bait unavailable');}).catch(error=>{if(active===rec)failBait(rec,'bait failed: '+error.message);});
    log('bait activated at '+zone+' '+site.c+','+site.r);
    return true;
  }
  function failBait(rec,reason){
    ledger.set(rec.key,{day:Math.floor(Number(deps.day?.())||0),cleared:false,ready:false}); // Missing art or invalidated terrain must not create a retry storm every half-second.
    reset(reason);
  }
  function tryProximity(who) {
    const zone=area(),size=chunkSize(),p=playerTile(who),day=Math.floor(Number(deps.day?.())||0);
    const cacheStamp=journal.stamp+':'+zone+':'+day;
    if(cacheStamp!==siteCacheStamp){siteCache.clear();siteCacheStamp=cacheStamp;}
    const reach=ENTRY_TILES+2; // Conservative chunk range includes the footprint across chunk boundaries.
    const minC=Math.max(0,Math.floor((p.c-reach)/size)),maxC=Math.floor((p.c+reach)/size);
    const minR=Math.max(0,Math.floor((p.r-reach)/size)),maxR=Math.floor((p.r+reach)/size);
    const candidates=[]; // At most the few chunks intersecting the ten-tile search disk.
    for(let r=minR;r<=maxR;r++)for(let c=minC;c<=maxC;c++){
      const chunk={c,r},key=keyFor(zone,c,r);
      if(journal.blocked(key,day))continue;
      if(!siteCache.has(key)){
        if(siteCache.size>=128)siteCache.clear();
        siteCache.set(key,siteInChunk(zone,chunk));
      }
      let site=siteCache.get(key);
      if(site&&withinEntry(site,who))candidates.push({chunk,key,site,d:footprintDistance(site,who.x/deps.TILE,who.y/deps.TILE)});
    }
    candidates.sort((a,b)=>a.d-b.d||a.chunk.r-b.chunk.r||a.chunk.c-b.chunk.c);
    for(const {chunk,key,site} of candidates){
      if(deps.canActivate?.()===false||!canEnter(site,who,zone))continue;
      if(!flatFootprint(site.c,site.r)){siteCache.delete(key);continue;}
      const previous=ledger.get(key);
      if(previous?.day!==day){
        ledger.set(key,{day,cleared:false,ready:false});
        if(rand()>=(window.CookingSystem?.feyEncounterChance?.(BASE_CHANCE)??BASE_CHANCE))continue;
        ledger.set(key,{day,cleared:false,ready:true});
      }
      if(ledger.get(key)?.ready&&activate(zone,chunk,site,key,who))return true;
    }
    return false;
  }
  function tryActivate(who=deps.player) {
    const zone=area(),p=playerTile(who),chunk=chunkOf(p.c,p.r),key=keyFor(zone,chunk.c,chunk.r);
    const day=Math.floor(Number(deps.day?.())||0),previous=ledger.get(key);
    if(journal.blocked(key,day))return; // Failed/used daily rolls perform no NPC scans on later ticks.
    if(deps.canActivate?.()===false||npcInChunk(zone,chunk))return; // Check combat and population only after cheap daily ledger rejection.
    if(previous?.day===day){
      if(previous.ready){const site=siteInChunk(zone,chunk);if(site)activate(zone,chunk,site,key);else ledger.set(key,{day,cleared:false,ready:false});}
      return;
    }
    // Each eligible chunk rolls once per day, not every frame or every boundary crossing.
    ledger.set(key,{day,cleared:false});
    const chance=window.CookingSystem?.feyEncounterChance?.(BASE_CHANCE)??BASE_CHANCE;
    if(rand()>=chance)return;
    const site=siteInChunk(zone,chunk);if(site){ledger.set(key,{day,cleared:false,ready:true});activate(zone,chunk,site,key);}
  }
  function resumeReward(zone,chunk,who=null) {
    if(!pendingRewards.size)return false;
    for(const [key,saved] of pendingRewards) {
      if(saved.zone!==zone||!journal.canRetry(key)||(who?!canEnter(saved.site,who,zone):!sameChunk(saved.site.c,saved.site.r,chunk)))continue;
      if(deps.canActivate?.()===false)return false; // Avoid scanning combat for rewards in distant chunks.
      if(!tileEligible(saved.site.c,saved.site.r))continue; // Keep the reward data if the scene is not yet available.
      const scene=deps.getScene?.();if(!scene)return false;
      const rec={zone,chunk,site:{...saved.site},key,scene,phase:'reward',actors:new Set(),wave:WAVES.length,delay:0,mesh:null,
        boss:{_banditCaptainArmament:saved.armament},bossRootHeight:saved.height,building:false};
      if(who){
        const instances=window.FeyPhenomenonInstances;
        const occurrence=instances.open('rootledoot',zone);
        if(!occurrence||!instances.join(occurrence,who)){if(occurrence)instances.close(occurrence,'reward entry rejected');continue;}
        rec.instance=occurrence;rec.entrySite={...saved.site};
      }
      active=rec;
      revealReward(rec);
      log('unclaimed boss harvest restored');
      return true;
    }
    return false;
  }
  function revealReward(rec) {
    const fail=reason=>{if(active===rec){journal.delayRetry(rec.key);reset(reason);}};
    void showRoot(rec,true).then(ok=>{if(!ok)fail('reward unavailable');else journal.clearRetry(rec.key);}).catch(error=>fail('reward failed: '+error.message));
  }
  function settleVictory(rec) {
    if(active!==rec||rec.phase!=='combat'||rec.actors.size||!rec.boss||rec.building||rec.wave<WAVES.length||allDown())return false;
    rec.phase='reward';
    pendingRewards.set(rec.key,{zone:rec.zone,site:{...rec.site},height:rec.bossRootHeight,armament:rec.boss._banditCaptainArmament});
    deps.save?.(); // Victory is a meaningful checkpoint; no per-tick save.
    revealReward(rec);
    return true;
  }
  function connectedSpawnTiles(rec) {
    const anchor=playersHere().find(q=>standing(q)&&sameChunk(q.x/deps.TILE,q.y/deps.TILE,rec.chunk))||deps.player; // The participant who is actually in the chunk anchors spawns.
    const p=playerTile(anchor),origin=sameChunk(p.c,p.r,rec.chunk)&&tileEligible(p.c,p.r)?p:rec.site;
    const elevation=Number(tileAt(origin.c,origin.r)?.elevTier)||0;
    return runtime.connectedSpawnTiles({origin,reference:p,contains:(c,r)=>sameChunk(c,r,rec.chunk),
      eligible:(c,r)=>tileEligible(c,r)&&(Number(tileAt(c,r)?.elevTier)||0)===elevation});
  }
  function makeCombatant(cfg,rank,tier,x,y,opts={}) {
    const big=rank==='captain',name=big?'Grand Rootledoot':rank==='lieutenant'?'Mighty Rootledoot':'Rootledoot'; // Canonical rank names for live waves and Workshop replays.
    const roster={...opts.rosterOverride,name,appearance:{...opts.rosterOverride?.appearance,speciesId:'mao-ao',gender:'male',cosmetics:{},bodyColors:Object.fromEntries(['A','B','C'].map(k=>[k,{hex:ROOT_COLOR}]))},equippedCosmetics:[],cosmeticSlots:{},appliedDyes:{},rootledoot:true}; // Restore the original Mao-ao humanoid anatomy with the Heftroot sprite and matching extremity colors.
    delete roster.nameForge; // Old Workshop history may contain a generated bandit identity.
    const scale=big?1.35:rank==='lieutenant'?.82:.65;
    return window.BanditCombat.makeEntity({...cfg,_rootledootWeaponPool:true},rank,tier,x,y,{...opts,enemyClass:'rootledoot',rosterOverride:roster,preserveRoster:true,
      avatarRigScale:opts.avatarRigScale||{x:scale,y:scale,head:1,offsetY:0},defOverride:{...opts.defOverride,label:name,rangedWeaponKey:null},
      extra:{...opts.extra,rootledoot:true,rootledootBig:big,homeX:x,homeY:y,state:'chase'}});
  }
  async function spawnWave(rec) {
    if(!ownsScene(rec)||rec.building)return;
    rec.phase='combat';
    return runtime.runWave(rec,{
      owns:()=>ownsScene(rec),
      async prepare(){
        const cfg=await window.BanditCombat?.loadGangConfig?.();
        if(!cfg)throw Error('bandit config unavailable');
        if(!ownsScene(rec))return null;
        const zoneDef=deps.getZoneDef?.(rec.zone)||{};
        const distance=Math.hypot(rec.site.c+.5-(zoneDef.entryCol||0),rec.site.r+.5-(zoneDef.entryRow||0));
        const per=Number(cfg.difficultyTiers?.tierDistanceTiles)||12;
        const rawTier=per>0?Math.min(Math.floor(distance/per),Number(cfg.difficultyTiers?.maxTier??7)):0;
        const tier=rec.encounterTier ?? (rec.encounterTier=window.EnemyTierProgression?.rollDangerTier?.(rawTier,()=>window.GameRandom?.random?.()??Math.random())??window.EnemyTierProgression?.clampTier?.(rawTier)??0); // All waves share the same generation-time danger.
        return {cfg,tier,pool:connectedSpawnTiles(rec),members:WAVES[rec.wave]};
      },
      canBegin:()=>canBeginAmbush(rec),
      create(rank,point,{cfg,tier}){
        const x=(point.c+.5)*deps.TILE,y=(point.r+.5)*deps.TILE;
        return makeCombatant(cfg,rank,tier,x,y,{zoneId:rec.zone});
      },
      validate:(actor,rank,point)=>tileEligible(point.c,point.r)&&(rank!=='captain'||!!actor._banditCaptainArmament),
      adopt(actor){if(rec.instance)window.FeyPhenomenonInstances.adopt(rec.instance,actor);rec.actors.add(actor);deps.hostiles.add(actor);},
      onAdopted:(_actor,_rank,point)=>deps.dirt?.(point.c,point.r),
      dispose:disposeActor,random:rand,
      onSuppressed:()=>cancelInitialAmbush(rec),
      onFailure:error=>reset('wave failed: '+error.message),
      onComplete:count=>log('wave '+rec.wave+' spawned '+count),
    });
  }
  function canBeginAmbush(rec){
    if(rec.instance)return playersHere().some(p=>standing(p)&&withinEntry(rec.entrySite||rec.site,p));
    return anyStandingInChunk(rec.chunk)&&deps.canActivate?.()!==false&&!npcInChunk(rec.zone,rec.chunk); // Ordinary inhabitants cannot suppress an already phased fight.
  }
  function cancelInitialAmbush(rec){
    ledger.set(rec.key,{day:Math.floor(Number(deps.day?.())||0),cleared:false,ready:true}); // No actor was adopted; the ambush may reappear after the NPC leaves.
    reset('initial ambush suppressed before first actor adoption');
  }
  function onDeath(c) {
    const rec=active;
    if(!c?.rootledoot||!rec||!rec.actors.has(c))return false;
    rec.actors.delete(c);if(rec.instance)window.FeyPhenomenonInstances.releaseActor(rec.instance,c);
    if(c.rootledootBig) {
      // Retain only the weapon record; the real combat avatar is removed immediately.
      rec.boss={_banditCaptainArmament:c._banditCaptainArmament};
      const col=Math.floor(c.x/deps.TILE),row=Math.floor(c.y/deps.TILE); // The Big Rootledoot becomes the root where it actually fell.
      if(tileEligible(col,row))rec.site={c:col,r:row};
      rec.bossRootHeight=Math.max(.1,Number(c.avatarRef?.modelHeight||.9)*(Number(c.avatarRef?.frontCanvas?.rootledootOpaqueHeightFraction)||1));
      c._banditCaptainArmament=null;c._captainEnchantmentFx?.dispose?.();c._captainEnchantmentFx=null;
    }
    disposeActor(c);
    if(c.rootledootBig)settleVictory(rec); // Record an earned harvest before any immediate zone departure or save capture.
    return true;
  }
  function eligibleTarget(c,r) {
    const rec=active;if(!rec?.mesh||!ownsScene(rec)||!['bait','reward'].includes(rec.phase)||window.HarlyaoNightMarch?.suppressesExterior?.(area()))return false;
    if(rec.instance&&(window.ActorRegistry?.instanceOf(deps.player)!==rec.instance.id||rec.sprout))return false;
    if(c!==rec.site.c||r!==rec.site.r||Math.hypot(deps.player.x/deps.TILE-c-.5,deps.player.y/deps.TILE-r-.5)>2.5)return false;
    return deps.player.health>0&&!window.PlayerDowned?.isDowned?.()&&deps.canActivate?.()!==false&&!deps.isInCombat?.(); // Combat scans only for a genuinely aimed and reachable root.
  }
  function action(c,r) {
    if(!eligibleTarget(c,r))return null;
    // The throttled locale tick and pick() check chunk occupancy; action-bar refreshes never scan the NPC population.
    return {icon:'🌱',label:'Pick Heftroot',action:'rootledoot_pick',style:'primary',allowed:true,worldInteraction:true,promptRoot:active.mesh};
  }
  function pick(c,r) {
    if(!eligibleTarget(c,r))return false;
    const rec=active;
    if(rec.phase==='bait'){
      if(!canBeginAmbush(rec)||!flatFootprint(rec.site.c,rec.site.r)){reset('bait suppressed before interaction');return false;}
      ledger.set(rec.key,{day:Math.floor(Number(deps.day?.())||0),cleared:false,ready:false}); // A triggered ambush is not rerolled again today after defeat or escape.
      removeRoot(rec);rec.phase='combat';rec.delay=0;void spawnWave(rec);return true;
    }
    if(!rec.boss||!deps.canReceiveRoot?.()){deps.toast?.('No room for Fey Heftroot.',false);return false;}
    const previous=journal.capture(rec.key); // Transaction rolls back the locale, pending harvest and buff alongside gear and bag.
    const cooking=window.CookingSystem, stacks=cooking?.getFoodEffectStacks?.('feySight')||0;
    const boundKey=window.BanditCaptainArmaments?.boundKeyFor?.(rec.boss); // Roll back the unique bound reward along with the root.
    const transaction=window.GearMemberTransaction?.run?.({inventoryKeys:['feyHeftroot',boundKey].filter(Boolean),mutate(){
      const weapon=window.BanditCaptainArmaments?.grantCorpseWeapon?.(rec.boss,{deferSave:true});
      if(!weapon)return {ok:false,reason:'weapon'};
      deps.giveRoot();cooking?.consumeFeySight?.();
      ledger.set(rec.key,{day:Math.floor(Number(deps.day?.())||0),cleared:true});
      pendingRewards.delete(rec.key); // Do not serialize an already-claimed reward in the same atomic save.
      return {ok:true,weapon};
    }});
    if(!transaction?.ok){
      journal.rollback(rec.key,previous);
      cooking?.consumeFeySight?.();if(stacks>0)cooking?.grantFeySight?.(stacks);
      deps.toast?.('Could not save the Fey reward. Try again.',false);return false;
    }
    journal.clearRetry(rec.key);
    reset('Fey Heftroot and weapon collected'); // Clears the unlooted enchantment state only after the durable transaction.
    deps.refreshRewards?.();window.FeyArmamentQuest?.maybeStart?.();deps.toast?.('Fey Heftroot and '+transaction.weapon+' collected!',true);return true;
  }
  function noteDown(attacker,damageBeyondHealth){defeat.noteDown(attacker,damageBeyondHealth);}
  function noteDownedHit(attacker,damage){defeat.noteHit(attacker,damage);}
  function handleDefeat() {
    const rec=active;if(!rec||rec.phase!=='combat'||(rec.instance&&window.ActorRegistry?.instanceOf(deps.player)!==rec.instance.id))return false;
    const {attributed:rootDefeat,deficit}=defeat.snapshot(); // Preserve before reset invalidates all actor and wave state.
    ledger.set(rec.key,{day:Math.floor(Number(deps.day?.())||0),cleared:false,ready:false}); // A fight crossing midnight still cannot reroll on its actual defeat day.
    if(rec.instance)window.FeyPhenomenonInstances.leave(rec.instance,deps.player);
    if(!playersHere().some(p=>p!==deps.player&&standing(p)))reset('defeat: locale reset, all actors despawned'); // Another standing participant keeps the fight going.
    window.CookingSystem?.grantFeySight?.(1);
    if(rootDefeat&&window.HobunjiAlcohol?.triggerFeyBlackout){
      const max=window.ResourceSystem?.getEffectiveMax?.(deps.player,'health')||deps.player.maxHealth||100;
      runtime.recoverNonlethal({player:deps.player,maxHealth:max,deficit,blackout:percent=>window.HobunjiAlcohol.triggerFeyBlackout(percent)});
      deps.save?.();return true;
    }
    deps.save?.();return false;
  }
  function tick(dt) {
    const zone=area();
    if(!deps)return;
    if(active&&ownsScene(active))updateSprout(active,dt);
    if(window.HarlyaoNightMarch?.suppressesExterior?.(zone)){if(active)reset('spectral march');clock.reset();return;}
    if(lastZone!==zone){lastZone=zone;clock.reset();}
    if(!active&&!ZONES.has(zone)){clock.reset();return;}
    if(active&&!ownsScene(active))reset('left or rebuilt encounter scene');
    if(!ZONES.has(zone)){clock.reset();return;}
    const elapsed=clock.advance(dt);if(!elapsed)return;
    syncWorld(); // World/cycle strings and ledger maintenance are throttled too.
    const rec=active;
    if(!rec){
      for(const who of playersHere()){
        if(!standing(who))continue;
        const p=playerTile(who),phased=window.FeyPhenomenonInstances?.isExperimentalEnabled()===true;
        if(resumeReward(zone,chunkOf(p.c,p.r),phased?who:null))break;
        if(phased)tryProximity(who);else tryActivate(who);
        if(active)break;
      }
      return;
    }
    if(rec.instance){
      const instances=window.FeyPhenomenonInstances;
      instances.pruneDeparted(rec.instance);
      for(const p of playersHere())if(canExit(rec.entrySite||rec.site,p,zone))instances.leave(rec.instance,p);
      if(!playersHere().length){reset('all participants left the Fey instance');return;}
      const registry=window.ActorRegistry; // Each eligible ordinary player may cross independently; already phased players are ignored.
      for(const p of registry.playersInArea(zone,{instanceId:registry.WORLD_INSTANCE})){
        if(!canEnter(rec.entrySite||rec.site,p,zone))continue;
        if(instances.join(rec.instance,p)&&p===deps.player&&rec.mesh&&rec.phase==='bait')sproutCue(rec);
      }
    }
    if(!rec.instance&&rec.phase==='combat'&&!allDown()&&playersHere().every(p=>Math.hypot(p.x/deps.TILE-rec.site.c-.5,p.y/deps.TILE-rec.site.r-.5)>chunkSize()*2)){reset('player escaped locale');return;} // Abandoned only when every participant has left.
    if(rec.phase==='bait'){
      if(!rec.instance&&(!anyInChunk(rec.chunk)||npcInChunk(zone,rec.chunk)||!flatFootprint(rec.site.c,rec.site.r)))reset('bait dormant');
      return;
    }
    if(rec.phase==='reward'){
      if(!rec.instance&&!anyInChunk(chunkOf(rec.site.c,rec.site.r)))reset('unclaimed harvest dormant');
      return;
    }
    if(rec.phase!=='combat'||rec.building||allDown())return;
    for(const actor of rec.actors)if(!deps.hostiles.has(actor)){reset('encounter actor removed by zone teardown');return;}
    if(rec.actors.size)return;
    if(rec.wave>=WAVES.length){
      if(!rec.boss){reset('missing boss reward');return;}
      settleVictory(rec);return;
    }
    rec.delay+=elapsed;
    if(rec.delay>=WAVE_DELAY){rec.delay=0;void spawnWave(rec);}
  }
  function serialize(){return journal.serialize();}
  function restore(raw){reset('restore');siteCache.clear();siteCacheStamp=null;journal.restore(raw);clock.reset();}
  window.Rootledoots=Object.freeze({init,tick,action,pick,onDeath,noteDown,noteDownedHit,handleDefeat,paintPortrait,makeCombatant,serialize,restore,reset,
    debugSnapshot:()=>({lastEvent,worldStamp:journal.stamp,checkedChunks:ledger.size,pendingRewards:pendingRewards.size,active:active&&{zone:active.zone,site:active.site,phase:active.phase,wave:active.wave,actors:active.actors.size,instanceId:active.instance?.id||null,entrySite:active.entrySite||null,sprouting:!!active.sprout},downedByRoot:defeat.snapshot().attributed,overkill:defeat.snapshot().deficit}),
    __test:Object.freeze({chunkOf,siteInChunk,npcInChunk,connectedSpawnTiles,footprintDistance,sproutPose,ENTRY_TILES,EXIT_TILES,BASE_CHANCE,WAVES})});
  window.DevCompanion?.registerStateProvider?.('rootledoots',window.Rootledoots.debugSnapshot);
})();
