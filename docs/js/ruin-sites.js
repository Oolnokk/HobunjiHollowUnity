// Wilderness ruin sites: the ways into generated ruins.
//
//   Cliff entrances  locale_ruin_entrance copies (js/ruin-site-locales.js),
//                    placed against plateau cliffs every Tothal Shift. A
//                    tunnel runs from the courtyard's cliff edge back into the
//                    rock to a sealed stone door; striking every glyph on the
//                    courtyard's target pillars opens it. Once someone climbs
//                    out of that ruin's exit ladder the door collapses into
//                    rubble until the next Shift.
//   Burrow holes     a rare buried treasure turns out to be a shaft into a
//                    ruin. The hole stays open, and marked on the map, until
//                    that ruin is cleared or the next Shift, then fills in.
//
// Every visible piece is authored furniture (docs/config/furniture-authored/
// ruinEntranceTunnel, ruinEntranceDoor, ruinEntranceDoorRubble,
// ruinTargetPillar, ruinPillarBroken, ruinPillarStump, ruinRubblePile,
// ruinBurrowHole), editable in the Furniture Author. This module places them,
// gives them collision, projectile hits and prompts, and keeps each site's
// state for the current Tothal cycle.
//
// Entering a site generates the ruin with js/dev-random-ruin-interior-map.js
// (window.DevRandomRuin), seeded from the site so the same door always leads
// to the same layout this cycle.
(() => {
  'use strict';

  const RL = window.RuinSiteLocales;
  const A = window.AuthoredFurniture;
  if (!window.THREE || !RL || !A?.load) return;

  const PIECES = ['ruinEntranceTunnel', 'ruinEntranceDoor', 'ruinEntranceDoorRubble', 'ruinTargetPillar', 'ruinPillarBroken', 'ruinPillarStump', 'ruinRubblePile', 'ruinBurrowHole'];
  const STORE_KEY = 'hobunjiRuinSites.v1';
  const DEFAULT_HOLE_CHANCE = .06;
  const STORY_VAULT_ZONE = 'map_western_slope'; // The one moving, world-persistent quest burrow is independent of normal Tothal-cycle hole state.
  const STORY_VAULT_ID = 'garanki_story_vault'; // Stable identity for the unique talisman vault and its eventual map marker.
  const FACING_VECTORS = { north:{ x:0, z:-1 }, east:{ x:1, z:0 }, south:{ x:0, z:1 }, west:{ x:-1, z:0 } }; // Outward (approach) direction per authored facing.
  const DOOR_INSET = .3; // Original cliff-relative anchor, retained for terrain probes and the courtyard approach.
  const CLIFF_DOOR_EXTENSION = 1; // Outdoor housing and seal project one world tile farther out.
  const TUNNEL_HALF_WIDTH = 1.95; // Authored brow is the widest part of the outdoor housing.
  const TUNNEL_FRONT_LIP = .94; // Authored brow extends this far outward from the door.
  const SIDE_SLOT_CLEARANCE = 2.75; // Side pillar/debris centers stay outside the extended housing, including at 1x locale density.
  const PILLAR_HALF = .43;
  const TUNNEL_HEIGHT = 3.57; // ruinEntranceTunnel roof top in its authored units.
  const BLOCKER_CELL_SIZE = 4; // Broad-phase cell size in world tiles for static entrance pieces.

  let deps = null;
  let piecesReady = null;
  const sitesByZone = new Map(); // zoneId -> [site]
  const rendered = new Map(); // zoneId -> { group, sites:[runtime] }
  const buildSerials = new Map(); // Each zone's latest async mesh build wins; reload/dig/shift callbacks cannot attach duplicate stale burrows.
  let activeVisit = null; // { kind:'entrance'|'hole', id, zoneId }
  let pendingVisit = null; // Holds the entrance lock during asynchronous generation, including while the player is still outside.
  let rangedHookInstalled = false;
  const vaultFailedSearch = new WeakMap(); // Throttle failed searches without retaining an evicted wilderness grid.
  const workspaceEpochs = new Map(); // Zone -> latest published world/cycle, preventing old scenes from driving placement during a Shift.
  const obsoleteGrids = new WeakSet(); // Registration precedes replacement of the previously loaded scene.
  const debug = { registered:0, rendered:0, lastEnter:null, lastExit:null, lastHit:null, holeRolls:0 };

  // ── Persistent per-world, per-cycle state ─────────────────────────────────
  function worldId() { return deps?.tothalWorldId?.() || 'default'; }
  function cycle() { return Number(deps?.currentTothalYear?.()) || 1; }
  function loadStore() {
    let all = {};
    try { all = JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (_) { all = {}; }
    const key = worldId();
    let entry = all[key];
    if (!entry || entry.cycle !== cycle()) entry = { cycle:cycle(), entrances:{}, holes:{}, bossSites:{} }; // Three named graves are reselected each Tothal Shift; completed quest keys persist separately. // A Tothal Shift wipes every site: new ruins, holes filled.
    return { all, key, entry };
  }
  function state() { return loadStore().entry; }
  function saveState(entry) {
    const store = loadStore();
    store.all[store.key] = entry;
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store.all)); } catch (_) {}
  }
  function progressStore() {
    const saved=window.WorldMetaStore?.loadRuinProgress?.(worldId()); // Canonical world metadata travels with folder/recovery saves.
    const authored=saved?.version===1&&saved.authored&&typeof saved.authored==='object' ? saved.authored : {}; // Three named tombs outlive Tothal cycles.
    return saved?.version===1&&saved.cycle===cycle()&&saved.sites&&typeof saved.sites==='object'
      ?{...saved,authored}:{version:1,cycle:cycle(),sites:{},authored}; // Only ordinary procedural ruins expire on a shift.
  }
  function migrateLegacyAuthoredSites() {
    const original=window.WorldMetaStore?.loadRuinProgress?.(worldId()); // Migrates active pre-update boss assignments without dropping their checkpoint data.
    let prior=null;
    try{prior=JSON.parse(localStorage.getItem(STORE_KEY)||'{}')?.[worldId()]||null;}catch(_){}
    if(!prior?.bossSites)return false;
    const store=progressStore();
    let changed=false;
    for(const [theme,siteId] of Object.entries(prior.bossSites)){
      if(!['hronal','tothal','kanthic'].includes(theme)||!siteId||store.authored[theme])continue;
      const zoneFromHole=prior.holes?.[siteId]?.zoneId; // Existing ordinary buried holes already know their zone.
      const zoneFromSites=[...sitesByZone].find(([,sites])=>sites.some(site=>site.id===siteId))?.[0];
      const zoneIndex=String(siteId).match(/_c\d+_(\d+)_\d+(?:_|$)/)?.[1]; // Legacy cliff copies encode a stable zone ordinal.
      const zoneFromIndex=zoneIndex ? window.WildernessMapGenerator?.zoneMapIds?.()[Number(zoneIndex)-1] : null;
      const zoneId=zoneFromHole||zoneFromSites||zoneFromIndex;
      if(!zoneId)continue; // Defer migration until enough of the old world is available; never guess another zone.
      const snapshot=original?.version===1 ? original.sites?.[siteId] : null;
      const oldCycle=Number(prior.cycle)||cycle();
      const completed=prior.entrances?.[siteId]?.spent===true||prior.holes?.[siteId]?.state==='cleared';
      store.authored[theme]={siteId,zoneId,seed:Number(snapshot?.seed) || (RL.hashString(`${worldId()}|${oldCycle}|${siteId}`)>>>0),
        cycle:oldCycle,buried:false,dug:false,completed,...(!completed&&snapshot?{progress:snapshot}:{})};
      if(original?.sites?.[siteId])delete store.sites[siteId]; // A named tomb now owns this snapshot instead of the expiring regular site pool.
      changed=true;
    }
    if(changed&&!window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)){
      debug.progressSaveError='Legacy named tomb migration could not be saved';return false;
    }
    return changed;
  }
  function needsNamedHeart(theme) {
    const relics=window.LichHeartSystem; // The character's Key Items, not world completion, decide whether a retired tomb must offer its missing heart.
    return !!relics?.forType?.(theme)&&relics.has?.(theme)===false;
  }
  function authoredRecordForVisit(visit,store=progressStore()) {
    const record=store.authored?.[visit?.theme]; // Named guardians keep their original seed and completion even when revisited for a character's missing relic.
    return record?.siteId===visit?.id&&(!record.completed||visit?.specialBoss===true) ? record : null;
  }
  function activeRuinProgress() {
    if(!activeVisit||activeVisit.kind==='story-vault')return null;
    const store=progressStore();
    const authored=authoredRecordForVisit(activeVisit,store);
    if(authored?.completed)return {version:1,seed:authored.seed,bossDefeated:true,completed:true}; // A retired tomb can be revisited for its heart, but its defeated guardian must never respawn.
    return authored?.progress || store.sites[activeVisit.id] || null;
  }
  function saveActiveRuinProgress(snapshot) {
    if(!activeVisit||activeVisit.kind==='story-vault'||!snapshot||snapshot.version!==1)return false;
    const store=progressStore(); // Do not store scene meshes, mechanisms or player coordinates in world metadata.
    const authored=authoredRecordForVisit(activeVisit,store);
    if(authored?.completed)return true; // A relic-only return is read-only: no checkpoint or loot state may overwrite the world-completed tomb.
    const previous=authored?.progress || store.sites[activeVisit.id];
    const next=previous?.version===1&&Number(previous.seed)===Number(snapshot.seed)
      ?{...previous,...snapshot}:snapshot; // Preserve opened chests when a puzzle/waystone writes its next snapshot.
    if(authored) authored.progress=next;
    else store.sites[activeVisit.id]=next;
    const ok=window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)===true;
    if(!ok)debug.progressSaveError='World metadata could not be updated';
    return ok;
  }
  function isActiveRuinChestOpened(id,seed){
    const authored=activeVisit&&authoredRecordForVisit(activeVisit); // Previously cleared tombs can be revisited for hearts, never their old treasure.
    if(authored?.completed&&Number(authored.seed)===Number(seed))return true;
    const snapshot=activeRuinProgress(); // Stable chest IDs never carry between sites or changed generated seeds.
    return !!id&&snapshot?.version===1&&Number(snapshot.seed)===Number(seed)
      &&Array.isArray(snapshot.openedChests)&&snapshot.openedChests.includes(String(id));
  }
  function markActiveRuinChestOpened(id,seed){
    if(!activeVisit||activeVisit.kind==='story-vault'||!id||!Number.isFinite(seed))return false;
    const store=progressStore(),authored=authoredRecordForVisit(activeVisit,store);
    if(authored?.completed)return false; // Failed/accidental chest interactions cannot mint loot from a completed tomb.
    const previous=authored?.progress || store.sites[activeVisit.id];
    const snapshot=previous?.version===1&&Number(previous.seed)===Number(seed)?previous:{version:1,seed};
    const opened=new Set(Array.isArray(snapshot.openedChests)?snapshot.openedChests:[]); // Stable chest IDs, not reward contents, stop re-looting after re-entry.
    opened.add(String(id));
    if(authored) authored.progress={...snapshot,openedChests:[...opened]};
    else store.sites[activeVisit.id]={...snapshot,openedChests:[...opened]};
    const saved=window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)===true;
    if(!saved)debug.progressSaveError='Opened chest state could not be saved';
    return saved;
  }
  function isActiveRuinBossDefeated(seed){
    const snapshot=activeRuinProgress(); // A dead lich stays defeated while its specific site and seed still exist.
    return snapshot?.version===1&&snapshot.bossDefeated===true
      &&Number(snapshot.seed)===Number(seed);
  }
  function markActiveRuinBossDefeated(seed){
    if(!activeVisit||activeVisit.kind==='story-vault'||!Number.isFinite(Number(seed)))return false;
    const store=progressStore(),authored=authoredRecordForVisit(activeVisit,store);
    if(authored?.completed)return true; // Already defeated; do not create a second progress snapshot for the relic-only visit.
    const previous=authored?.progress || store.sites[activeVisit.id];
    const snapshot=previous?.version===1&&Number(previous.seed)===Number(seed)?previous:{version:1,seed};
    if(authored) authored.progress={...snapshot,bossDefeated:true};
    else store.sites[activeVisit.id]={...snapshot,bossDefeated:true};
    const saved=window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)===true;
    if(!saved)debug.progressSaveError='Defeated boss state could not be saved';
    return saved;
  }
  function completeActiveRuinProgress(visit) {
    const store=progressStore(),authored=authoredRecordForVisit(visit,store); // All completion state goes into one canonical world-save write.
    if(authored?.completed)return true; // Character returned for a heart; completed world ruin remains retired, without an unnecessary save write.
    if(visit.specialBoss&&!authored)return false; // Never drop a named tomb's checkpoint if its unique assignment cannot be found.
    if(authored&&!visit.specialBoss)return false; // A generic ruin exit cannot mark an unfinished named boss tomb completed.
    if(authored){authored.completed=true;delete authored.progress;}
    if(visit.kind==='cave-interior')store.sites[visit.id]={version:1,seed:visit.seed,completed:true}; // A tiny retirement record protects the same cave incarnation.
    else delete store.sites[visit.id]; // Outdoor ruins release their checkpoint on completion.
    const saved=window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)===true;
    if(!saved)debug.progressSaveError='Ruin completion could not be saved';
    return saved;
  }
  function normalizeEntrance(saved = {}) {
    return { open:false, spent:false, ...saved, struck:Array.isArray(saved.struck) ? saved.struck : [] };
  }
  function entranceState(id) { return normalizeEntrance(state().entrances[id]); }
  function updateEntrance(id, patch) {
    const entry = state();
    entry.entrances[id] = { ...normalizeEntrance(entry.entrances[id]), ...patch };
    saveState(entry);
    return entry.entrances[id];
  }

  function workspaceCurrent(zoneId) {
    const epoch=workspaceEpochs.get(zoneId); // No epoch is expected in isolated fixtures and unregistered preview zones.
    return !epoch||(epoch.world===worldId()&&epoch.cycle===cycle());
  }

  function currentZoneInfo(zoneId) {
    const zi=deps?._zoneScenes?.get?.(zoneId); // The active zone can retain its previous grid until the new scene is built.
    return workspaceCurrent(zoneId)&&(!zi?.grid||!obsoleteGrids.has(zi.grid))?zi:null;
  }

  function treasureReservations(zoneId) {
    // RuinSites' actual game.js dependency injection does not include _zoneTreasurePersist.
    return window.WildTreasure?.placementReservations?.(zoneId) ?? deps?._zoneTreasurePersist?.get?.(zoneId)?.placements ?? [];
  }

  function storyVaultSite(zoneId = STORY_VAULT_ZONE) {
    const guild = window.DelversGuild;
    if (zoneId !== STORY_VAULT_ZONE || !['search','report'].includes(guild?.vaultPhase?.()) || !guild?.hasTalisman?.()) return null;
    if (!workspaceCurrent(zoneId)) return null;
    const saved = guild.vaultSite?.();
    const zi = currentZoneInfo(zoneId); // Choose only after the genuine generated Western Slope grid is available.
    const layout = deps?._zoneLayouts?.get?.(zoneId); // Shared footprint identity survives scene eviction.
    const rules = window.WildernessPlacementRules;
    const footprints = window.WildernessObjectFootprints;
    const currentSaved = saved?.zoneId === zoneId && Number(saved.cycle) === cycle() && Number.isInteger(saved.col) && Number.isInteger(saved.row); // Validate existing saves only when terrain is available.
    if (currentSaved) {
      const occupied = rules.runtimePlacementReserved(layout,saved.col,saved.row,footprints);
      if (!zi?.grid) return occupied?null:saved;
      const savedTile = zi.grid[saved.row]?.[saved.col]; // Keep a freshly dug trench until the normal post-dig callback reveals the vault.
      if (!occupied&&rules.canKeepBuried(savedTile,deps.TileType)) return saved;
    }
    if (!zi?.grid) return null;
    const searchWorld = worldId(), searchCycle = cycle(), now = Date.now(); // Scope a failed search to this exact world/grid incarnation.
    const failed=vaultFailedSearch.get(zi.grid); // One weakly held retry record per loaded grid.
    if (failed?.world === searchWorld && failed.cycle === searchCycle && now < failed.retryAt) return null;
    const retryLater = () => { vaultFailedSearch.set(zi.grid,{world:searchWorld,cycle:searchCycle,retryAt:now+1000}); }; // Recover promptly if the terrain or save becomes available.
    const rng = rngFor('story-vault-position'); // Deterministic for a world/Tothal cycle without consuming normal treasure streams.
    const avoid = [...(layout?.dens || []), ...(layout?.buildings || []), ...(layout?.localeInstances || [])].map(o => ({
      col:Number(o.col ?? o.x ?? o.gridX), row:Number(o.row ?? o.y ?? o.gridZ),
    })).filter(p => Number.isFinite(p.col) && Number.isFinite(p.row)); // Avoid landmarks/den mouths, not every bush and forage resource across a dense wilderness.
    const previous = saved?.zoneId === zoneId ? saved : null; // A revealed hole remains revealed if the terrain moves on a Shift.
    const namedBurrows=Object.values(progressStore().authored).filter(record=>record?.zoneId===zoneId&&record?.cycle===cycle()
      &&record.buried); // Reserve completed relic-recovery tombs too; their entrance can still be needed.
    const treasure = treasureReservations(zoneId); // Cache occupied positions once per placement or repair.
    const openHoles = Object.values(state().holes || {}).filter(hole => hole.zoneId === zoneId && hole.state === 'open'); // Avoid existing open entrances.
    const pickerAvoid = [...avoid,...treasure,...openHoles,...namedBurrows,...rules.blockedBuriedTiles(zi,deps.TileType)]; // Exclude invalid tiles before sampling instead of exhausting the sample on roads.
    let picks = deps?.findZoneFlatEmptyTiles?.(zoneId, 48, rng, pickerAvoid) || [];
    const viableFrom = candidates => candidates.filter(({col,row}) => {
      if (!rules.inside(col,row,zi.cols,zi.rows,8)) return false;
      if (!rules.canPlaceBuried(zi.grid[row]?.[col],deps.TileType)||rules.runtimePlacementReserved(layout,col,row,footprints)) return false;
      if (!rules.clearOf(col,row,avoid,6)) return false;
      if (treasure.some(p => p.col === col && p.row === row)) return false;
      if (openHoles.some(hole => hole.col === col && hole.row === row)) return false;
      if(namedBurrows.some(record=>record.col===col&&record.row===row))return false; // Story and named Lich burrows must never share a buried entrance tile.
      return true;
    });
    let viable = viableFrom(picks);
    if (!viable.length) {
      picks = deps?.findZoneFlatEmptyTiles?.(zoneId, 160, rng, pickerAvoid) || []; // Retry a wider standard flat-tile sample before declaring a dense/cliff-heavy map impossible.
      viable = viableFrom(picks);
    }
    const selected = viable[0];
    if (!selected) { debug.storyVaultError = 'No safe Western Slope dig tile was selected'; retryLater(); return null; }
    const site = { zoneId, col:selected.col, row:selected.row, cycle:cycle(), revealed:previous?.revealed === true };
    if (!guild.saveVaultSite?.(site)) { debug.storyVaultError = 'World-scoped vault position save failed'; retryLater(); return null; }
    vaultFailedSearch.delete(zi.grid);
    if (currentSaved) debug.storyVaultRepair = { from:{col:saved.col,row:saved.row}, to:{col:site.col,row:site.row}, cycle:site.cycle }; // Visible in the existing mobile diagnostic.
    if (site.revealed) {
      const tile = zi.grid[site.row]?.[site.col]; // A previously unearthed vault stays a visible open shaft after the burrow relocates with Tothal.
      if (tile && tile.type !== deps.TileType?.TRENCH) {
        tile.type = deps.TileType.TRENCH;
        tile.depth = 1;
        deps.recordWildernessChunkTileDelta?.(zoneId,site.col,site.row);
        if (zi.scene) setTimeout(() => window.ZoneRegrowth?.refreshZoneGroundVisuals?.(zoneId,site.col,site.row),0);
      }
      if (zi.scene) setTimeout(() => buildZoneMeshes(zi.scene,zi.grid,zoneId),0); // A relocated, already-open shaft must appear even if the zone's first mesh pass ran before _zoneScenes registered it.
    }
    debug.storyVaultError = null;
    return site;
  }

  function storyVaultDigCheck(zoneId) {
    if (zoneId !== STORY_VAULT_ZONE) return false;
    const site = storyVaultSite(zoneId);
    if (!site || site.revealed) return false;
    const zi = currentZoneInfo(zoneId);
    if (zi?.grid?.[site.row]?.[site.col]?.type !== deps.TileType?.TRENCH) return false;
    if (!window.DelversGuild?.uncoverVault?.()) return false;
    deps?.showToast?.('The talisman flashes! Beneath the earth is an ancient stone shaft.', true);
    if (zi?.scene) buildZoneMeshes(zi.scene, zi.grid, zoneId);
    syncMapMarkers();
    return true;
  }

  function seedFor(id) { return RL.hashString(`${worldId()}|${cycle()}|${id}`) >>> 0; }
  function authoredName(theme) {
    return window.HarlyaoLiches?.DATA?.[theme]?.tomb || ({hronal:"Azgarlu's Tomb",tothal:"Nanahi's Tomb",kanthic:"Imlao's Tomb"})[theme] || 'Named Lich Tomb';
  }
  function layoutBurrowCandidates(layout,rng) {
    if(!Array.isArray(layout?.tiles)||!layout.tiles.length)return []; // The shift publishes this compact data before any zone's THREE scene is built.
    const used=new Set(); // Occupied footprints from the same generated layout keep hidden shafts outside authored buildings and camp objects.
    const mark=(x,y,w=1,h=1)=>{
      if(!Number.isFinite(Number(x))||!Number.isFinite(Number(y)))return;
      for(let row=Math.floor(y);row<Number(y)+Math.max(1,Number(h)||1);row++)
        for(let col=Math.floor(x);col<Number(x)+Math.max(1,Number(w)||1);col++)used.add(`${col},${row}`);
    };
    for(const b of layout.buildings||[])mark(b.gridX??b.x,b.gridZ??b.y,b.footprintW??b.w,b.footprintD??b.h);
    for(const d of layout.dens||[])mark(d.x,d.y,d.w,d.h);
    for(const p of [...(layout.decor||[]),...(layout.furniture||[])])mark(p.col,p.row,p.w,p.h);
    for(const p of layout.wildernessFoliageFurniture||[])mark(p.col,p.row,p.footprintW,p.footprintD);
    for(const locale of layout.localeInstances||[])for(const obj of locale.objects||[])mark(obj.x,obj.y,obj.w,obj.h);
    window.WildernessObjectFootprints?.visitPlacementReservations?.(layout,mark);
    const candidates=[]; // Shuffled once at relocation, not at every Map-tab render or active companion frame.
    for(const tile of layout.tiles){
      const col=Number(tile.c),row=Number(tile.r);
      if(!window.WildernessPlacementRules.inside(col,row,layout.cols,layout.rows,4))continue;
      if(used.has(`${col},${row}`)||!window.WildernessPlacementRules.canPlaceBuried(tile,deps.TileType))continue;
      candidates.push({col,row});
    }
    for(let i=candidates.length-1;i>0;i--){
      const j=Math.floor(rng()*(i+1));[candidates[i],candidates[j]]=[candidates[j],candidates[i]];
    }
    return candidates.slice(0,160);
  }
  function authoredBuriedSites(zoneId, includeActiveRelic = false) { // An active relic-recovery visit also needs its relocated exit after the player picks up the heart.
    if(!workspaceCurrent(zoneId))return [];
    const store=progressStore(),zi=currentZoneInfo(zoneId);
    const layout=deps?._zoneLayouts?.get?.(zoneId);
    let changed=false;
    const unavailable=new Set(); // Do not publish a known-invalid tomb when repair cannot find a replacement.
    const rules=window.WildernessPlacementRules; // Use the same live terrain check as treasure and the story vault.
    const accessible=(theme,record)=>!record.completed||needsNamedHeart(theme)
      ||(includeActiveRelic&&activeVisit?.relicReturn===true&&activeVisit.theme===theme&&activeVisit.id===record.siteId); // A just-claimed heart cannot invalidate a mid-shift escape from inside its tomb.
    for(const [theme,record] of Object.entries(store.authored)) {
      if(!record||record.zoneId!==zoneId||!accessible(theme,record)||(!zi?.grid&&!layout?.tiles?.length))continue;
      const sameCycle=record.cycle===cycle(); // Current-cycle buried records can need the same save repair as the story vault.
      const repair=sameCycle&&record.buried&&((zi?.grid&&!rules.canKeepBuried(zi.grid[record.row]?.[record.col],deps.TileType))
        ||rules.runtimePlacementReserved(layout,record.col,record.row,window.WildernessObjectFootprints));
      if(sameCycle&&(record.buried||!record.completed)&&!repair)continue;
      const avoided=[...(layout?.dens||[]),...(layout?.buildings||[]),...(layout?.localeInstances||[]),
        ...treasureReservations(zoneId),
        ...Object.values(state().holes||{}).filter(hole=>hole.zoneId===zoneId),
        ...Object.values(store.authored).filter(other=>other?.cycle===cycle()&&other.zoneId===zoneId&&other!==record),
        ...[window.DelversGuild?.vaultSite?.()].filter(other=>other?.cycle===cycle()&&other.zoneId===zoneId)];
      const avoid=avoided.map(o=>({col:Number(o.col??o.x??o.gridX),row:Number(o.row??o.y??o.gridZ)}))
        .filter(o=>Number.isFinite(o.col)&&Number.isFinite(o.row));
      if(Number.isInteger(record.col)&&Number.isInteger(record.row))avoid.push({col:record.col,row:record.row}); // Relocation never repeats the previous entrance.
      const rng=rngFor(`authored-burrow|${theme}`); // Location seed changes with Tothal, dungeon seed stays fixed.
      const layoutCandidates=(!repair||!zi?.grid)&&layout?.tiles?.length?layoutBurrowCandidates(layout,rng):null; // New-cycle generation uses the published layout; same-cycle repair uses the actual live terrain.
      const pickerAvoid=layoutCandidates?avoid:[...avoid,...rules.blockedBuriedTiles(zi,deps.TileType)]; // Reserve invalid surfaces before sampling.
      const rawTileByPos=layoutCandidates?new Map(layout.tiles.map(tile=>[`${tile.c},${tile.r}`,tile])):null;
      let selected=null;
      for(const count of [48,160]) {
        const picks=layoutCandidates?layoutCandidates.slice(0,count):deps?.findZoneFlatEmptyTiles?.(zoneId,count,rng,pickerAvoid)||[];
        selected=picks.find(({col,row})=>{
          const cols=layoutCandidates?layout.cols:zi?.cols,rows=layoutCandidates?layout.rows:zi?.rows; // Dimensions must belong to the same terrain incarnation as the sampled tiles.
          if(!rules.inside(col,row,cols,rows,4))return false;
          const tile=rawTileByPos?.get(`${col},${row}`)||zi?.grid?.[row]?.[col]; // Scene data may lag one shift behind the published map layout.
          return rules.canPlaceBuried(tile,deps.TileType)&&rules.clearOf(col,row,avoid,5)
            &&!rules.runtimePlacementReserved(layout,col,row,window.WildernessObjectFootprints);
        });
        if(selected)break;
      }
      if(!selected){debug.authoredRelocationError=`No diggable site for ${theme} in ${zoneId}`;unavailable.add(theme);continue;}
      Object.assign(record,{col:selected.col,row:selected.row,cycle:cycle(),buried:true,dug:!!repair&&record.dug===true}); // A repaired same-cycle open tomb stays open; a shifted tomb starts buried.
      changed=true;
    }
    if(changed&&!window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)){
      debug.authoredRelocationError='Named tomb relocation could not be saved';
      return []; // Never show a relocated marker that the canonical world save failed to retain.
    }
    return Object.entries(store.authored).filter(([theme,record])=>!unavailable.has(theme)&&record&&accessible(theme,record)&&record.zoneId===zoneId&&record.cycle===cycle()&&record.buried)
      .map(([theme,record])=>({...record,theme}));
  }
  function authoredDigSpots(zoneId) {
    return authoredBuriedSites(String(zoneId)).filter(record=>!record.dug)
      .map(record=>({col:record.col,row:record.row,theme:record.theme})); // Shared treasure hints and scatter exclusion.
  }
  // Camp placement must not create or relocate a ruin as a side effect.
  // Read only current-world/cycle positions, even when no scene is resident.
  function knownBuriedReservations(zoneId) {
    if(!deps||!workspaceCurrent(zoneId))return [];
    const current=cycle(),guild=window.DelversGuild;
    const story=['search','report'].includes(guild?.vaultPhase?.())&&guild?.hasTalisman?.()?guild.vaultSite?.():null;
    const belongs=record=>record?.zoneId===zoneId&&Number(record.cycle)===current
      &&Number.isInteger(record.col)&&Number.isInteger(record.row);
    const named=Object.values(progressStore().authored).filter(record=>record?.buried&&belongs(record));
    const holes=Object.values(state().holes||{}).filter(hole=>hole.zoneId===zoneId);
    return [...(belongs(story)?[story]:[]),...named,...holes];
  }
  function buriedReservations(zoneId) {
    const zone=String(zoneId); // All buried and exposed entrances are reservations, not just companion dig hints.
    const story=storyVaultSite(zone);
    const named=authoredBuriedSites(zone);
    const holes=Object.values(state().holes||{}).filter(hole=>hole.zoneId===zone);
    return [...(story?[story]:[]),...named,...holes];
  }
  function authoredDigCheck(zoneId) {
    const zi=currentZoneInfo(zoneId);
    if(!zi?.grid)return false;
    const ready=authoredBuriedSites(zoneId).filter(record=>!record.dug&&zi.grid[record.row]?.[record.col]?.type===deps.TileType?.TRENCH);
    if(!ready.length)return false;
    const store=progressStore();
    for(const record of ready)if(store.authored[record.theme]?.cycle===cycle())store.authored[record.theme].dug=true;
    if(!window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)){debug.authoredDigError='Could not save excavated tomb';return false;}
    deps?.showToast?.(`You uncover the burrow ladder to ${authoredName(ready[0].theme)}!`,true);
    const scene=zi.scene;
    if(scene)buildZoneMeshes(scene,zi.grid,zoneId);
    syncMapMarkers();
    return true;
  }
  function rngFor(id) {
    let s = seedFor(id) || 1;
    return () => { s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return (s >>> 8) / 16777216; };
  }
  function config(path, fallback) { return window.DevRandomRuinConfig?.get?.(path, fallback) ?? fallback; }

  function ensurePieces() {
    if (!piecesReady) piecesReady = Promise.all(PIECES.map(key => A.load(key)));
    return piecesReady;
  }
  function prepareStaticPieceCulling(group) {
    group.traverse?.(node => {
      if (!node.isMesh || node.isSkinnedMesh || node.isInstancedMesh || !node.geometry?.getAttribute?.('position')) return;
      if (node.frustumCulled === false) return; // Billboards, camera-facing decals and shader-displaced effects opt out intentionally.
      node.frustumCulled = true; // Ordinary static ruin parts use the actual local bounds in the Three.js camera pass.
      node.userData.hobunjiWildernessDistanceCull = true; // Only normal static geometry enters the existing render-only distance pass.
      if (!node.geometry.boundingSphere) node.geometry.computeBoundingSphere?.(); // Calculate once at build time instead of on the first frame in view.
    });
  }

  function build(key) {
    const data = A.peek(key);
    if (!data) return null;
    // Extend only outdoor masonry; cave interiors share the same authored asset.
    const outdoorData = key === 'ruinEntranceTunnel' && Array.isArray(data.parts) ? {
      ...data,
      parts: data.parts.map(part => ['wall_left', 'wall_right', 'roof', 'floor'].includes(part.id) ? {
        ...part, transform:{ ...part.transform, z:part.transform.z - CLIFF_DOOR_EXTENSION / 2, sz:part.transform.sz + CLIFF_DOOR_EXTENSION },
      } : part), // Keep the rear edge fixed in world space after moving the door; the brow moves with the front.
    } : data;
    const group = A.buildGroup(outdoorData);
    if (!group) return null;
    group.userData.ruinSiteKey = key;
    prepareStaticPieceCulling(group); // Doors, tunnels, pillars, rubble and burrow meshes share the same per-part frustum policy.
    return group;
  }

  // ── Locale registration (called from performTothalShift per zone) ────────
  function registerWorkspace(zoneId, workspace) {
    if(deps){
      const previous=deps._zoneScenes?.get?.(zoneId)?.grid; // The generator calls this immediately before publishing the new layout.
      if(previous)obsoleteGrids.add(previous);
      workspaceEpochs.set(zoneId,{world:worldId(),cycle:cycle()});
    }
    const sites = [];
    for (const instance of workspace?.localeInstances || []) {
      if (instance?.category !== RL.CATEGORY) continue;
      const door = (instance.objects || []).find(object => object.kind === 'ruinDoor');
      if (!door) continue;
      const facing = door.visual?.facing || 'north';
      sites.push({
        id:instance.localeId, zoneId, name:instance.name || 'Sealed Ruin', facing,
        floorTier:Number.isFinite(Number(instance.floorTier)) ? Number(instance.floorTier) : null,
        door:{ x:Number(door.x) + Number(door.w || 1) / 2, z:Number(door.y) + Number(door.h || 1) / 2, w:Number(door.w || 1), h:Number(door.h || 1), rubbleKey:door.visual?.rubbleKey || 'ruinEntranceDoorRubble' },
        slots:(instance.objects || []).filter(object => object.kind === 'ruinSlot').map(object => ({ id:object.id, x:Number(object.x) + Number(object.w || 1) / 2, z:Number(object.y) + Number(object.h || 1) / 2 })),
      });
    }
    sitesByZone.set(String(zoneId), sites);
    migrateLegacyAuthoredSites(); // Legacy named sites may only become identifiable when their zone registers.
    debug.registered = [...sitesByZone.values()].reduce((sum, list) => sum + list.length, 0);
    return sites;
  }

  function expandLocaleDefs(defs, tothalCycle, zoneIds) {
    return RL.expandLocaleDefs(defs, tothalCycle, zoneIds, worldId());
  }

  // Site layout: door line, pillar roles. Deterministic per site id + cycle.
  function layoutFor(site) {
    const out = FACING_VECTORS[site.facing] || FACING_VECTORS.north;
    const depth = site.facing === 'north' || site.facing === 'south' ? site.door.h : site.door.w;
    const cliffAnchor = { x:site.door.x - out.x * (depth / 2 + DOOR_INSET), z:site.door.z - out.z * (depth / 2 + DOOR_INSET) }; // Stable pre-extension placement reference.
    const doorPoint = { x:cliffAnchor.x + out.x * CLIFF_DOOR_EXTENSION, z:cliffAnchor.z + out.z * CLIFF_DOOR_EXTENSION };
    const approach = { x:cliffAnchor.x + out.x * 3.2, z:cliffAnchor.z + out.z * 3.2 }; // Preserve the existing courtyard return point and pillar aim.
    const rng = rngFor(site.id);
    const slots = site.slots.map(slot => {
      if (!['obj_slot_5', 'obj_slot_6'].includes(slot.id)) return slot;
      const across = (slot.x - doorPoint.x) * -out.z + (slot.z - doorPoint.z) * out.x; // Signed cross-door offset of the two authored cliff-side slots.
      const shift = Math.sign(across) * Math.max(0, SIDE_SLOT_CLEARANCE - Math.abs(across)); // Normal 2x layouts already have sufficient lateral room.
      return { ...slot, x:slot.x - out.z * shift, z:slot.z + out.x * shift };
    });
    for (let i = slots.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [slots[i], slots[j]] = [slots[j], slots[i]]; }
    const targetCount = Math.max(1, Math.round(config('sites.targetPillars', 3)));
    const debrisKeys = ['ruinPillarBroken', 'ruinPillarStump', 'ruinRubblePile'];
    const debrisChance = config('sites.debrisChance', .75);
    const roles = slots.map((slot, index) => {
      if (index < targetCount) return { ...slot, role:'target', key:'ruinTargetPillar', id:`target_${slot.id}` };
      if (rng() < debrisChance) {
        let key = debrisKeys[Math.floor(rng() * debrisKeys.length)];
        const rotation = rng() * Math.PI * 2; // Consume the original seeded draws even when a large debris piece needs substitution.
        const across = Math.abs((slot.x - doorPoint.x) * -out.z + (slot.z - doorPoint.z) * out.x); // Local horizontal distance from the seal center.
        const along = (slot.x - doorPoint.x) * out.x + (slot.z - doorPoint.z) * out.z; // Positive toward the courtyard.
        const clearance = Math.hypot(Math.max(0, across - TUNNEL_HALF_WIDTH), Math.max(0, along - TUNNEL_FRONT_LIP)); // Conservative distance to the front/side housing envelope.
        const radius = key === 'ruinPillarBroken' ? 1.8 : key === 'ruinPillarStump' ? 1 : .75; // Conservative rotated authored debris radii.
        if (clearance < radius) key = 'ruinRubblePile'; // Keep debris in tight slots without a fallen column or loose chip crossing the masonry.
        return { ...slot, role:'debris', key, rotation };
      }
      return { ...slot, role:'empty' };
    });
    return { out, cliffAnchor, doorPoint, approach, roles, rotation:Math.atan2(out.x, out.z) };
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  function groundY(zGrid, x, z, tier) {
    const sampled = Number(zGrid?.[Math.floor(z)]?.[Math.floor(x)]?.elevTier) || 0;
    return deps.NORMAL_TOP + (Number.isFinite(tier) ? tier : sampled) * deps.PLATEAU_UNIT;
  }

  function worldBox(object) {
    object.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(object);
  }

  function blockerFromBox(box, shrink = 0) {
    return { minX:box.min.x + shrink, maxX:box.max.x - shrink, minZ:box.min.z + shrink, maxZ:box.max.z - shrink, minY:box.min.y, maxY:box.max.y };
  }

  function indexBlockers(blockers) {
    const columns = new Map(); // Numeric spatial keys avoid building strings on every collision probe.
    for (const box of blockers) {
      const minC = Math.floor(Math.min(box.minX, box.maxX) / BLOCKER_CELL_SIZE); // Normalize the index bounds even if a shrunken piece has inverted bounds.
      const maxC = Math.floor(Math.max(box.minX, box.maxX) / BLOCKER_CELL_SIZE);
      const minR = Math.floor(Math.min(box.minZ, box.maxZ) / BLOCKER_CELL_SIZE);
      const maxR = Math.floor(Math.max(box.minZ, box.maxZ) / BLOCKER_CELL_SIZE);
      if (![minC, maxC, minR, maxR].every(Number.isSafeInteger)) return null;
      for (let c = minC; c <= maxC; c++) {
        if (!columns.has(c)) columns.set(c, new Map());
        const column = columns.get(c); // Contains the blocker lists for this world column.
        for (let r = minR; r <= maxR; r++) {
          if (!column.has(r)) column.set(r, []);
          column.get(r).push(box);
        }
      }
    }
    return columns;
  }

  function buildZoneMeshes(zScene, zGrid, mapId) {
    const zoneId = String(mapId || '');
    const serial = (buildSerials.get(zoneId) || 0) + 1; // Invalidates an older in-flight ensurePieces() completion for this zone.
    buildSerials.set(zoneId,serial);
    const previous = rendered.get(zoneId);
    if (previous?.group?.parent) previous.group.parent.remove(previous.group);
    rendered.delete(zoneId);
    const sites = sitesByZone.get(zoneId) || [];
    const holes = Object.entries(state().holes || {}).filter(([, hole]) => hole.zoneId === zoneId);
    const authored = authoredBuriedSites(zoneId); // Missing entrance tiles are reselected on the new Tothal terrain.
    if(authored.some(record=>!record.dug&&zGrid?.[record.row]?.[record.col]?.type===deps.TileType?.TRENCH)) {
      if(authoredDigCheck(zoneId))return; // Digging converts the tracked spot into a usable burrow.
    }
    for(const record of authored.filter(record=>record.dug)) {
      const tile=zGrid?.[record.row]?.[record.col];
      if(tile&&tile.type!==deps.TileType?.TRENCH&&window.WildernessPlacementRules.canKeepBuried(tile,deps.TileType)){ // Restore only diggable soil, never overwrite roads or other invalid terrain.
        tile.type=deps.TileType.TRENCH;tile.depth=1;
        deps.recordWildernessChunkTileDelta?.(zoneId,record.col,record.row);
        setTimeout(()=>window.ZoneRegrowth?.refreshZoneGroundVisuals?.(zoneId,record.col,record.row),0); // Restore the visible open shaft after reloading a dug tomb.
      }
    }
    const storySite = storyVaultSite(zoneId);
    const storyTile = storySite?.revealed ? zGrid?.[storySite.row]?.[storySite.col] : null; // Restore an already revealed excavation on a rebuilt scene, but never dig a road.
    if (storyTile && storyTile.type !== deps.TileType?.TRENCH && window.WildernessPlacementRules.canKeepBuried(storyTile,deps.TileType)) {
      storyTile.type=deps.TileType.TRENCH;storyTile.depth=1;
      deps.recordWildernessChunkTileDelta?.(zoneId,storySite.col,storySite.row);
      setTimeout(()=>window.ZoneRegrowth?.refreshZoneGroundVisuals?.(zoneId,storySite.col,storySite.row),0);
    }
    if (storySite && !storySite.revealed && zGrid?.[storySite.row]?.[storySite.col]?.type === deps.TileType?.TRENCH) {
      if(storyVaultDigCheck(zoneId))return; // A previously dug tile reveals the shaft once its scene is registered.
    }
    if (!zScene || (!sites.length && !holes.length && !storySite?.revealed && !authored.some(record=>record.dug))) return;
    ensurePieces().then(() => {
      const registeredScene=deps?._zoneScenes?.get?.(zoneId)?.scene; // A newly built zone may not yet be registered when its first scene callback is scheduled.
      if (buildSerials.get(zoneId) !== serial || (registeredScene && registeredScene !== zScene)) return; // Never attach stale burrow meshes after a scene replacement.
      if (!zScene.parent && zScene.type !== 'Scene') return;
      const group = new THREE.Group();
      group.name = 'ruinSites';
      const runtime = { group, zoneId, sites:[], holes:[], blockers:[], cells:new Map() };
      for (const site of sites) runtime.sites.push(buildEntrance(site, group, zGrid, runtime));
      for (const [id, hole] of holes) {
        const built = buildHole(id, hole, group, zGrid, runtime);
        if (built) runtime.holes.push(built);
      }
      for(const record of authored.filter(record=>record.dug)){
        const built=buildHole(record.siteId,{...record,zoneId,authoredTheme:record.theme,state:'open'},group,zGrid,runtime);
        if(built)runtime.holes.push(built); // The original tomb seed survives the move.
      }
      if (storySite?.revealed) {
        const built = buildHole(STORY_VAULT_ID, { ...storySite, story:true, state:'open' }, group, zGrid, runtime);
        if (built) runtime.holes.push(built); // Unlike ordinary holes, this persists through Tothal and relocates with the world story.
      }
      runtime.blockerColumns = indexBlockers(runtime.blockers); // Rebuilt with the static boxes on every mesh refresh.
      zScene.add(group);
      rendered.set(zoneId, runtime);
      debug.rendered = runtime.sites.length;
      window.FurniturePuzzleRuntime && runtime.sites.forEach(registerPuzzle);
      deps?.refreshActionBar?.();
    });
  }

  function place(group, parent, x, y, z, rotation) {
    group.position.set(x, y, z);
    group.rotation.y = rotation;
    parent.add(group);
    return group;
  }

  function buildEntrance(site, parent, zGrid, runtime) {
    const saved = entranceState(site.id);
    const layout = layoutFor(site);
    const y = groundY(zGrid, layout.approach.x, layout.approach.z, site.floorTier);
    const record = { site, layout, y, pillars:[], door:null, tunnel:null, rubble:null };
    // Fit the tunnel's height to the host cliff so its roof meets the cliff
    // lip instead of standing proud of a one-tier (2.5 unit) step.
    let cliffTop = y;
    for (const inward of [1.2, 2, 2.8]) {
      const px = layout.cliffAnchor.x - layout.out.x * inward, pz = layout.cliffAnchor.z - layout.out.z * inward; // Probe the same host rock despite the outward door shift.
      cliffTop = Math.max(cliffTop, groundY(zGrid, px, pz, null));
    }
    const heightScale = Math.max(.78, Math.min(1.45, (cliffTop - y + .15) / TUNNEL_HEIGHT));
    record.heightScale = heightScale;
    record.tunnel = build('ruinEntranceTunnel');
    if (record.tunnel) {
      place(record.tunnel, parent, layout.doorPoint.x, y, layout.doorPoint.z, layout.rotation);
      record.tunnel.scale.y = heightScale;
      record.tunnel.traverse(node => { if (node.isMesh) node.userData.cameraObstacle = true; });
      for (const id of ['wall_left', 'wall_right']) {
        const mesh = record.tunnel.userData.meshById?.get?.(id);
        if (mesh) runtime.blockers.push(blockerFromBox(worldBox(mesh)));
      }
    }
    if (saved.spent) {
      record.rubble = build(site.door.rubbleKey);
      if (record.rubble) {
        place(record.rubble, parent, layout.doorPoint.x, y, layout.doorPoint.z, layout.rotation);
        record.rubble.scale.y = Math.min(1.2, heightScale / .92);
        runtime.blockers.push(blockerFromBox(worldBox(record.rubble), .05));
      }
    } else {
      record.door = build('ruinEntranceDoor');
      if (record.door) {
        place(record.door, parent, layout.doorPoint.x, y, layout.doorPoint.z, layout.rotation);
        record.door.scale.y = Math.min(1.2, heightScale / .92); // Door keeps its proportions inside a squatter or taller tunnel.
        runtime.blockers.push(blockerFromBox(worldBox(record.door)));
      }
    }
    for (const slot of layout.roles) {
      if (slot.role === 'empty') continue;
      const piece = build(slot.key);
      if (!piece) continue;
      const py = groundY(zGrid, slot.x, slot.z, site.floorTier);
      const facingApproach = Math.atan2(layout.approach.x - slot.x, layout.approach.z - slot.z); // Glyph faces the courtyard's approach point.
      place(piece, parent, slot.x, py, slot.z, slot.role === 'target' ? facingApproach : slot.rotation);
      piece.traverse(node => { if (node.isMesh) node.userData.cameraObstacle = true; });
      if (slot.role === 'target') {
        const struck = saved.struck.includes(slot.id) || saved.open || saved.spent;
        const entry = { slot, object:piece, struck, box:worldBox(piece).expandByScalar(.06) };
        piece.userData.ruinSiteTargetId = slot.id;
        window.FurnitureDecalRuntime?.setGlowState?.(piece, struck ? 1 : 0);
        record.pillars.push(entry);
        runtime.blockers.push({ minX:slot.x - PILLAR_HALF, maxX:slot.x + PILLAR_HALF, minZ:slot.z - PILLAR_HALF, maxZ:slot.z + PILLAR_HALF, minY:py, maxY:py + 2.6 });
      } else {
        runtime.blockers.push(blockerFromBox(worldBox(piece), .12));
      }
    }
    const doorObject = makeDoorObject(record);
    const span = 1.6;
    for (let dz = -2.5; dz <= 3.5; dz += .5) { // Retain the existing interaction footprint, which includes the new seal and unchanged approach.
      for (let dx = -span; dx <= span; dx += .5) {
        const along = { x:layout.out.x * dz, z:layout.out.z * dz }; // dz > 0 is out toward the approach.
        const across = { x:layout.out.z * dx, z:-layout.out.x * dx };
        const cx = Math.floor(layout.cliffAnchor.x + along.x + across.x), cz = Math.floor(layout.cliffAnchor.z + along.z + across.z);
        runtime.cells.set(`${cx},${cz}`, doorObject);
      }
    }
    return record;
  }

  function registerPuzzle(record) {
    const mapId = `ruinSite:${record.site.id}`;
    const objectById = new Map();
    const records = [];
    if (record.door) { objectById.set('door', record.door); records.push({ id:'door', key:'ruinEntranceDoor' }); }
    for (const pillar of record.pillars) { objectById.set(pillar.slot.id, pillar.object); records.push({ id:pillar.slot.id, key:'ruinTargetPillar' }); }
    window.FurniturePuzzleRuntime.registerMap(mapId, records, objectById, []);
    for (const pillar of record.pillars) window.FurnitureDecalRuntime?.setGlowState?.(pillar.object, pillar.struck ? 1 : 0);
    if (record.door && entranceState(record.site.id).open) window.FurniturePuzzleRuntime.applyMechanism(record.door, 1);
  }

  function makeDoorObject(record) {
    const site = record.site;
    const approach = record.layout.approach;
    return {
      id:`ruinsite_${site.id}`, type:'ruin_door', col:Math.floor(approach.x), row:Math.floor(approach.z), mesh:record.door || record.rubble,
      label:'🏛️ Sealed Ruin',
      promptRoot:record.tunnel || record.door || record.rubble, // Stable prompt anchor even after the movable seal sinks.
      getButtons() {
        const saved = entranceState(site.id);
        if (saved.spent) return [{ icon:'🪨', label:'Collapsed — the passage is choked with rubble', action:'obj_ruin_site_door', style:'secondary', allowed:false }];
        if (!window.DelversGuild?.hasStone?.()) return [{ icon:'🔒', label:"A licensed Delver's Stone is required", action:'obj_ruin_site_door', style:'secondary', allowed:false }];
        if (!saved.open) return [{ icon:'🔴', label:"Unlock with Delver's Stone", action:'obj_ruin_site_door', style:'primary', allowed:true }];
        return [{ icon:'🚪', label:'Enter the ruin', action:'obj_ruin_site_door', style:'primary', allowed:true }];
      },
      onAction(action) {
        if (action !== 'obj_ruin_site_door') return { ok:false, message:'Unknown action.' };
        const saved = entranceState(site.id);
        if (saved.spent) return { ok:false, message:'The way in has collapsed.' };
        if (!window.DelversGuild?.hasStone?.()) return { ok:false, message:"Only licensed Delvers with a Delver's Stone may enter a Harlyao ruin." };
        if (!saved.open) openDoor(record); // The Guild stone bypasses the former glyph puzzle and opens the seal directly.
        if (!enterSite({ kind:'entrance', id:site.id, zoneId:site.zoneId, name:site.name, returnAt:approach })) return { ok:false, message:'The ruin cannot be entered yet.' };
        return { ok:true, message:'You step through into the dark.' };
      },
    };
  }

  function takeEntranceOpen(id) { // Co-op: another player opened it.
    const saved = entranceState(id);
    if (saved.open || saved.spent) return false;
    for (const runtime of rendered.values()) for (const record of runtime.sites) if (record.site.id === id) { openDoor(record); return true; }
    updateEntrance(id, { open:true });
    return true;
  }
  function openDoor(record) {
    updateEntrance(record.site.id, { open:true, struck:record.pillars.map(pillar => pillar.slot.id) });
    window.CoopIndoors?.noteDoor('ruin', record.site.id);
    if (record.door) {
      const animated=window.FurniturePuzzleRuntime?.setMechanism?.(`ruinSite:${record.site.id}`, 'door', true); // The furniture runtime owns its own stone sound when it can animate the door.
      if(!animated){
        window.FurniturePuzzleRuntime?.applyMechanism?.(record.door, 1);
        window.RuinInteractionAudio?.mechanism?.(record.door,{size:4}); // Only the direct-placement fallback needs its own door cue.
      }
    }
    deps?.showToast?.('The ruin door grinds open.', true);
  }

  function strike(record, pillar) {
    if (pillar.struck) return false;
    pillar.struck = true;
    window.FurnitureDecalRuntime?.setGlowState?.(pillar.object, 1);
    const saved = entranceState(record.site.id);
    const struck = [...new Set([...(saved.struck || []), pillar.slot.id])];
    updateEntrance(record.site.id, { struck });
    const done = record.pillars.filter(entry => entry.struck).length;
    debug.lastHit = { site:record.site.id, target:pillar.slot.id, done, total:record.pillars.length };
    if (done >= record.pillars.length && !saved.open) openDoor(record);
    else deps?.showToast?.(`Glyph struck (${done}/${record.pillars.length}).`, true);
    return true;
  }

  // ── Burrow holes ──────────────────────────────────────────────────────────
  function holeId(zoneId, col, row) { return `hole:${zoneId}:${col},${row}`; }

  function buildHole(id, hole, parent, zGrid, runtime) {
    const isStoryVault = hole.story === true; // Reuse the existing authored burrow hole, interaction footprint and ladder prompt.
    const isAuthored = !!hole.authoredTheme; // Shifted named tombs use the ordinary ladder model, not an extra entrance type.
    if (hole.state === 'cleared') { fillHole(id, hole); return null; }
    const piece = build('ruinBurrowHole');
    if (!piece) return null;
    const tile = zGrid?.[hole.row]?.[hole.col];
    const y = groundY(zGrid, hole.col + .5, hole.row + .5, null) + (tile?.type === deps.TileType?.TRENCH ? deps.TRENCH_TOP : 0);
    place(piece, parent, hole.col + .5, y, hole.row + .5, 0);
    const object = {
      id:`ruinhole_${hole.zoneId}_${hole.col}_${hole.row}`, type:'ruin_hole', col:hole.col, row:hole.row, mesh:piece,
      label:isStoryVault ? '🕳️ Harlyao Vault Burrow' : isAuthored ? `🕳️ ${authoredName(hole.authoredTheme)}` : '🕳️ Ruin Burrow',
      getButtons() {
        const allowed = isStoryVault ? !!window.DelversGuild?.hasTalisman?.() : !!window.DelversGuild?.hasStone?.();
        return [{ icon:'🪜', label:allowed ? (isStoryVault ? 'Descend into the hidden vault' : 'Climb down into the ruin') : (isStoryVault ? 'Requires the Harlyao Key Talisman' : "Requires a Delver's Stone"), action:'obj_ruin_hole', style:'primary', allowed }];
      },
      onAction(action) {
        if (action !== 'obj_ruin_hole') return { ok:false, message:'Unknown action.' };
        const visit = { kind:isStoryVault ? 'story-vault' : isAuthored ? 'authored' : 'hole', id, zoneId:hole.zoneId,
          theme:hole.authoredTheme,name:isStoryVault ? 'Forgotten Harlyao Vault' : isAuthored ? authoredName(hole.authoredTheme) : 'Ruin Burrow',
          returnAt:{ x:hole.col + .5, z:hole.row + 1.5 } };
        if (!enterSite(visit)) return { ok:false, message:isStoryVault ? 'The Harlyao Key Talisman is required.' : "A Delver's Stone is required." };
        return { ok:true, message:'You climb down the shaft.' };
      },
    };
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (!dx || !dz) runtime.cells.set(`${hole.col + dx},${hole.row + dz}`, object);
    return { id, piece, object };
  }

  // Called by js/wild-treasure.js when a flagged placement's trench is dug.
  function openHole(mapId, col, row) {
    const entry = state();
    const id = holeId(mapId, col, row);
    if (entry.holes[id]) return false;
    entry.holes[id] = { zoneId:String(mapId), col, row, state:'open', openedDay:deps?.calendar?.day ?? null };
    saveState(entry);
    deps?.showToast?.('The treasure gives way — it was the roof of a buried ruin!', true);
    const zi = deps?._zoneScenes?.get?.(mapId);
    if (zi) buildZoneMeshes(zi.scene, zi.grid, mapId);
    syncMapMarkers();
    return true;
  }

  function fillHole(id, hole) {
    if (hole.filled) return;
    const zi = deps?._zoneScenes?.get?.(hole.zoneId);
    const tile = zi?.grid?.[hole.row]?.[hole.col];
    if (!tile) return;
    if (tile.type === deps.TileType?.TRENCH) {
      tile.type = deps.TileType.GRASS;
      tile.depth = 0;
      deps.recordWildernessChunkTileDelta?.(hole.zoneId, hole.col, hole.row);
      setTimeout(() => window.ZoneRegrowth?.refreshZoneGroundVisuals?.(hole.zoneId, hole.col, hole.row), 0);
    }
    const entry = state();
    if (entry.holes[id]) { entry.holes[id].filled = true; saveState(entry); }
  }

  // ── Map markers (same localeInstances proxy approach as porakaneki camps) ─
  const MARKER_FLAG = '__ruinSiteMarker';
  function trackNearby(actor, master, dt) {
    if (actor.stableRole !== 'companion') return;
    const progression = window.StableAnimalProgression; // Uses the existing active companion training authority.
    if (!progression?.perkRank(progression.activeEntryForRole('companion'), 'ruinTracking')) return;
    actor._ruinTrackTimer = Math.max(0, (actor._ruinTrackTimer || 0) - dt);
    if (actor._ruinTrackTimer > 0) return;
    actor._ruinTrackTimer = 1;
    const zoneId = String(deps?.getCurrentArea?.()); // Site coordinates are in tiles; the companion master uses pixels.
    const tile = Number(deps?.TILE) || 32; // Shared game tile size supplied by RuinSites.init.
    const entry = state(); // Discovery persists for this world's current Tothal cycle.
    for (const site of sitesByZone.get(zoneId) || []) {
      if (entry.entrances[site.id]?.spent || entry.entrances[site.id]?.tracked) continue;
      if (Math.hypot(site.door.x - master.x / tile, site.door.z - master.y / tile) > 18) continue;
      entry.entrances[site.id] = { ...normalizeEntrance(entry.entrances[site.id]), tracked:true };
      saveState(entry);
      syncMapMarkers();
      deps?.showToast?.(`${actor.def?.label || 'Your companion'} found a ruin!`, true, true);
    }
  }

  let stoneSenseTimer = 0; // Existing cave/wilderness interval drives sensing; no scene traversal or frame-rate scan.
  let lastStoneSignal = ''; // Suppress duplicate alerts until the target or area changes.
  let stoneReminder = 0; // Refresh the directional cue at most once every eight seconds.
  function stoneTargets(area) {
    const targets = [];
    const themes = ['tothal','hronal','kanthic']; // Same seed-to-tradition mapping used by enterSite.
    const themeFor = id => themes[seedFor(id)%themes.length];
    const progress=progressStore(); // One snapshot for all completion and relocation checks; sensing itself never writes saves.
    if (deps?._zoneLayouts?.has?.(area) || sitesByZone.has(area)) {
      const saved = state();
      const relocated=new Set(Object.values(progress.authored).filter(record=>record?.buried).map(record=>record.siteId));
      for (const site of sitesByZone.get(area) || []) {
        if (!saved.entrances[site.id]?.spent && !relocated.has(site.id)) targets.push({id:site.id,theme:themeFor(site.id),x:site.door.x,z:site.door.z,kind:'sealed ruin'});
      }
      for (const [id,hole] of Object.entries(saved.holes || {})) {
        if (hole.zoneId===area && hole.state==='open' && !hole.story && !hole.authoredTheme && !relocated.has(id))
          targets.push({id,theme:themeFor(id),x:hole.col+.5,z:hole.row+.5,kind:'ruin burrow'});
      }
      for (const [theme,record] of Object.entries(progress.authored)) {
        if (!record || record.zoneId!==area || record.cycle!==cycle() || !record.buried || (record.completed&&!needsNamedHeart(theme))) continue;
        targets.push({id:record.siteId,theme,x:record.col+.5,z:record.row+.5,kind:record.dug?'ruin burrow':'buried ruin'});
      }
      const guild=window.DelversGuild; // Do not bypass the story talisman gate or generate a new dig spot from a sensing tick.
      const vault=area===STORY_VAULT_ZONE&&guild?.hasTalisman?.()&&['search','report'].includes(guild?.vaultPhase?.())&&guild?.vaultSite?.();
      if (vault?.zoneId===area&&vault.cycle===cycle()) targets.push({id:STORY_VAULT_ID,theme:'hronal',x:vault.col+.5,z:vault.row+.5,kind:vault.revealed?'vault burrow':'buried vault'});
      for (const placement of deps?._zoneTreasurePersist?.get?.(area)?.placements || []) {
        if (!placement.ruinHole || placement.found) continue;
        const id=holeId(area,placement.col,placement.row);
        if (!saved.holes[id] && !relocated.has(id)) targets.push({id,theme:themeFor(id),x:placement.col+.5,z:placement.row+.5,kind:'buried ruin'});
      }
    }
    return targets.concat(window.CaveSiteSystem?.stoneRuinTargets?.(area,(signature,seed)=>isCaveRuinCompleted(signature,seed,progress)) || []);
  }
  function updateStoneSensing(dt,area,player) {
    stoneSenseTimer -= Math.max(0,Number(dt)||0);
    if (stoneSenseTimer>0) return;
    stoneSenseTimer=1;
    stoneReminder=Math.max(0,stoneReminder-1);
    const service=window.HarlyaoRelics; // Character progression is shared with Garanki's upgrade panel.
    const radii=Object.fromEntries(['tothal','hronal','kanthic'].map(theme=>[theme,service?.stoneRadius?.(theme)||0]));
    if (!player || !Object.values(radii).some(Boolean) || !window.DelversGuild?.hasStone?.()) {
      lastStoneSignal='';debug.stoneSense=null;debug.stoneSignals=[];return;
    }
    const tile=Number(deps?.TILE)||32;
    const px=player.x/tile,pz=player.y/tile;
    const byTheme={}; // Nearest signal per unlocked tradition; a closer Hronal ruin must not mask a Kanthic one.
    for (const target of stoneTargets(String(area))) {
      const radius=radii[target.theme];
      if (!radius) continue;
      const dx=target.x-px,dz=target.z-pz,dist2=dx*dx+dz*dz;
      if (!Number.isFinite(dist2)||dist2>radius*radius||(byTheme[target.theme]&&dist2>=byTheme[target.theme].dist2)) continue;
      byTheme[target.theme]={...target,dx,dz,dist2};
    }
    const signals=Object.values(byTheme).sort((a,b)=>a.dist2-b.dist2).map(target=>({...target,distance:Math.sqrt(target.dist2)})); // At most three small records.
    debug.stoneSignals=signals;debug.stoneSense=signals[0]||null;
    if (!signals.length) {lastStoneSignal='';return;}
    const key=String(area)+'|'+signals.map(target=>target.theme+':'+target.id).sort().join('|');
    if (key===lastStoneSignal && stoneReminder>0) return;
    lastStoneSignal=key;stoneReminder=8;
    const directions=['east','southeast','south','southwest','west','northwest','north','northeast'];
    const describe=target=>{
      const direction=target.dist2<1?'here':directions[(Math.round(Math.atan2(target.dz,target.dx)/(Math.PI/4))+8)%8];
      return `${target.theme} resonance ${direction} (${target.kind})`;
    };
    deps?.showToast?.(`Delver’s Stone: ${signals.map(describe).join('; ')}.`,true,true);
  }

  function syncMapMarkers() {
    const layouts = deps?._zoneLayouts;
    if (!layouts) return;
    const byZone = new Map();
    const entrances = state().entrances; // Saved tracking discoveries become ordinary visible locale markers.
    for (const [zoneId, sites] of sitesByZone) {
      const layout = layouts.get(zoneId); // Existing locale instances own map positioning and discovery presentation.
      for (const instance of layout?.localeInstances || []) {
        if (sites.some(site => site.id === instance.localeId && entrances[site.id]?.tracked)) instance.alwaysVisible = true;
      }
    }
    for (const [id, hole] of Object.entries(state().holes || {})) {
      if (hole.state !== 'open') continue;
      if (!byZone.has(hole.zoneId)) byZone.set(hole.zoneId, []);
      byZone.get(hole.zoneId).push({ localeId:`ruin_hole_${hole.zoneId}_${hole.col}_${hole.row}`, name:'Ruin Burrow', category:'ruin_hole', x:hole.col - .5, y:hole.row - .5, alwaysVisible:true, objects:[], connectors:[], [MARKER_FLAG]:true, ruinHoleId:id });
    }
    for(const zoneId of layouts.keys())for(const record of authoredBuriedSites(zoneId)){
      if(!byZone.has(zoneId))byZone.set(zoneId,[]);
      byZone.get(zoneId).push({localeId:`authored_tomb_${record.theme}`,name:`${authoredName(record.theme)} — ${record.dug?'Burrow Ladder':'Buried Entrance'}`,
        category:'ruin_hole',x:record.col,y:record.row,alwaysVisible:true,objects:[],connectors:[],
        [MARKER_FLAG]:true}); // The player's map always follows the one unfinished tomb's new dig tile.
    }
    const story = storyVaultSite(STORY_VAULT_ZONE);
    if (story?.revealed) {
      if (!byZone.has(STORY_VAULT_ZONE)) byZone.set(STORY_VAULT_ZONE, []);
      byZone.get(STORY_VAULT_ZONE).push({ localeId:STORY_VAULT_ID, name:'Forgotten Harlyao Vault', category:'story_poi', x:story.col, y:story.row, alwaysVisible:true, objects:[], connectors:[], [MARKER_FLAG]:true });
    }
    for (const [zoneId, layout] of layouts) {
      if (!layout || !Array.isArray(layout.localeInstances)) continue;
      const kept = layout.localeInstances.filter(instance => !instance?.[MARKER_FLAG]);
      const added = byZone.get(zoneId) || [];
      if (kept.length === layout.localeInstances.length && !added.length) continue;
      layout.localeInstances = [...kept, ...added];
    }
  }

  // ── Entering / leaving ────────────────────────────────────────────────────
  function isCaveRuinCompleted(signature,seed,store=progressStore()) {
    const saved=store.sites['cave-interior:'+signature];
    return saved?.completed===true&&Number(saved.seed)===Number(seed);
  }
  function visitBlocksEntry() {
    if(pendingVisit)return true; // Never release a live generation just because the player is still in the source area.
    if(!activeVisit)return false;
    const area=deps?.getCurrentArea?.(); // A settled visit is stale if a nonstandard exit already moved the player outside the ruin.
    if(area&&area!=='map_i_dev_random_ruin'){
      debug.lastStaleVisit={id:activeVisit.id,area,at:Date.now()};
      activeVisit=null; // Retain all persisted progress, including unlocked sanctum and checkpoint state.
      return false;
    }
    return true;
  }
  async function enterCaveRuin({signature,seed,caveMapId,zoneId,returnAnchor,canEnter}={}) {
    delete debug.caveEnterError; // Clear the previous failed attempt before checking this entrance.
    const decline=reason=>{debug.caveEnterError=reason;return false;};
    if(visitBlocksEntry())return decline('Another ruin visit is active: '+(pendingVisit||activeVisit).id);
    if(!signature||!caveMapId||!Number.isFinite(seed))return decline('Invalid cave ruin identity or seed');
    if(canEnter&&!canEnter())return decline('The player left the cave entrance');
    if(!window.DelversGuild?.hasStone?.())return decline('Delver’s Stone missing');
    if(isCaveRuinCompleted(signature,seed))return decline('This exact cave ruin is completed');
    const R=window.DevRandomRuin;
    if(!R?.generate)return decline('Ruin generator unavailable');
    const visit={kind:'cave-interior',id:'cave-interior:'+signature,seed,caveMapId,zoneId}; // Same progress owner, no named lich assignment.
    activeVisit=pendingVisit=visit;
    debug.lastEnter={...visit,at:Date.now()};
    try{
      const ok=await R.generate(seed,{site:true,tier:'cave',label:'Ancient Ruin',returnAnchor,canEnter:()=>activeVisit===visit&&(!canEnter||canEnter())});
      if(!ok){
        if(activeVisit===visit)activeVisit=null;
        const phase=R.getGenerationProgress?.()?.phase; // Existing generation diagnostics distinguish a failed layout from a busy generator.
        return decline(typeof phase==='string'&&phase.startsWith('failed-')?phase.slice(7):'Ruin generator declined the cave layout');
      }
      return true;
    }catch(error){
      if(activeVisit===visit)activeVisit=null;
      debug.caveEnterError=String(error?.message||error);
      return false;
    }finally{
      if(pendingVisit===visit)pendingVisit=null;
    }
  }
  function enterSite(visit) {
    if(visitBlocksEntry()) return false; // A second interaction while generation is in flight must not steal the first ruin's checkpoint/save owner.
    if (visit.kind === 'story-vault') {
      if (!window.DelversGuild?.hasTalisman?.()) return false;
      const R = window.DevRandomRuin;
      if (!R?.generateStoryVault) { deps?.showToast?.('The hidden vault is not ready.', false); return false; }
      const owner=activeVisit=pendingVisit={...visit}; // Exact owner of this asynchronous vault entry.
      const returnAnchor = { area:visit.zoneId, x:visit.returnAt.x * deps.TILE, y:visit.returnAt.z * deps.TILE };
      Promise.resolve(R.generateStoryVault({returnAnchor})).then(ok => {
        if(pendingVisit===owner)pendingVisit=null;
        if(!ok&&activeVisit===owner)activeVisit=null;
      }).catch(error => {
        if(pendingVisit===owner)pendingVisit=null;
        if(activeVisit===owner)activeVisit=null;
        debug.storyVaultError = String(error?.message || error);
      });
      return true;
    }
    if (!window.DelversGuild?.hasStone?.()) {
      deps?.showToast?.("A Delver's Stone is required to enter Harlyao ruins.", false);
      return false;
    }
    const R = window.DevRandomRuin;
    if (!R?.generate) { deps?.showToast?.('The ruin is not ready yet — try again in a moment.', false); return false; }
    const types=['tothal','hronal','kanthic']; // Matches existing HarlyaoLichCombat tradition IDs.
    const regularSeed=seedFor(visit.id);
    const theme=visit.kind==='authored' ? visit.theme : types[regularSeed%types.length];
    const store=progressStore(),record=store.authored?.[theme];
    const priorOwner=state().bossSites?.[theme];
    const relicReturn=visit.kind==='authored'&&record?.completed===true&&record.siteId===visit.id&&needsNamedHeart(theme); // Restores defeated sanctum and its unclaimed relic, not the boss or treasure.
    const specialBoss=visit.kind==='authored'
      ? !!record&&record.siteId===visit.id&&(!record.completed||relicReturn)
      : record ? !record.completed&&record.siteId===visit.id
        : !priorOwner||priorOwner===visit.id; // Original named entrance stays authored on re-entry; every other site stays generic.
    if(visit.kind==='authored'&&!specialBoss)return false;
    const siteSeed=specialBoss&&record ? record.seed : regularSeed; // Original lich rooms, rewards and checkpoints keep the original seed.
    const provisional=specialBoss&&!record;
    if(provisional){
      store.authored[theme]={siteId:visit.id,seed:siteSeed,zoneId:visit.zoneId,cycle:cycle(),buried:false,dug:false,completed:false};
      if(!window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)){
        debug.progressSaveError='Named tomb reservation could not be saved';return false;
      }
    }
    const owner=activeVisit=pendingVisit={...visit,theme,specialBoss,relicReturn}; // Exact visit owns generation and any rollback.
    debug.lastEnter = { ...visit, theme, specialBoss, relicReturn, at:Date.now() };
    const returnAnchor = { area:visit.zoneId, x:visit.returnAt.x * deps.TILE, y:visit.returnAt.z * deps.TILE };
    const tier = specialBoss ? 'lich' : visit.kind === 'cave' ? 'cave' : 'hole'; // Rarity sets size (RuinLayerPlan.TIERS): named lich tombs largest; cliff-entrance ruins and dug-hole ruins share the middle tier; CaveSiteSystem supplies the smallest tier when entering from inside a cave.
    const rollback=()=>{
      if(provisional){
        const current=progressStore();
        if(current.authored[theme]?.siteId===visit.id){delete current.authored[theme];window.WorldMetaStore?.saveRuinProgress?.(worldId(),current);}
      }
      if(pendingVisit===owner)pendingVisit=null;
      if(activeVisit===owner)activeVisit=null;
    };
    Promise.resolve(R.generate(siteSeed, { site:true, theme, specialBoss, tier,
      label:specialBoss ? authoredName(theme) : visit.kind==='hole' ? 'Buried Ruin' : 'Ancient Ruin',returnAnchor }))
      .then(ok => {
        if(!ok){rollback();return;}
        if(pendingVisit===owner)pendingVisit=null;
        if(activeVisit!==owner)return;
        if(specialBoss){
          const next=state();
          next.bossSites ||= {};
          if(!next.bossSites[theme]){next.bossSites[theme]=visit.id;saveState(next);}
        }
      })
      .catch(rollback);
    return true;
  }

  function randomExit(excludeZone) {
    const zones = (window.WildernessMapGenerator?.zoneMapIds?.() || []).filter(zoneId => deps?._zoneLayouts?.has?.(zoneId));
    const rng = rngFor(`exit|${Date.now()}`);
    const ordered = zones.slice().sort(() => rng() - .5);
    for (const zoneId of ordered) {
      const zi = deps.buildZoneScene?.(zoneId);
      if (!zi?.grid) continue;
      const tiles = deps.findZoneFlatEmptyTiles?.(zoneId, 24, rng, []) || [];
      const pick = tiles[Math.floor(rng() * tiles.length)];
      if (pick) return { zoneId, col:pick.col, row:pick.row };
    }
    return excludeZone ? { zoneId:excludeZone, col:null, row:null } : null;
  }

  // Sanctum exit ladder. Returns true when this module handled the exit.
  function completeActiveRuin() {
    const visit=activeVisit,R=window.DevRandomRuin;
    if(!visit||!R?.exitTo)return false;
    const exit=randomExit(visit.zoneId); // A failed exit lookup must not consume a checkpoint or complete a named tomb.
    if(!exit)return false;
    const unclaimedHeart = visit.specialBoss === true && !!window.LichHeartSystem?.forType?.(visit.theme) && !window.LichHeartSystem.has(visit.theme); // Leaving a named tomb must not forfeit the relic.
    if(!unclaimedHeart&&!completeActiveRuinProgress(visit))return false; // Only seal a tomb when its character-bound pickup has been claimed.
    if(!unclaimedHeart&&visit.kind==='cave-interior')window.CaveSiteSystem?.markRuinCompleted?.(visit.caveMapId,visit.seed);
    if(!unclaimedHeart&&visit.kind==='entrance')updateEntrance(visit.id,{spent:true,open:true});
    else if(!unclaimedHeart&&visit.kind==='hole'){
      const entry=state();
      if(entry.holes[visit.id]){entry.holes[visit.id].state='cleared';saveState(entry);}
    }
    if(!unclaimedHeart&&visit.specialBoss&&visit.kind==='authored'){
      const record=progressStore().authored?.[visit.theme];
      if(record?.siteId===visit.id&&record.dug){
        const tile=deps?._zoneScenes?.get?.(record.zoneId)?.grid?.[record.row]?.[record.col];
        if(tile?.type===deps.TileType?.TRENCH){
          tile.type=deps.TileType.GRASS;tile.depth=0;
          deps.recordWildernessChunkTileDelta?.(record.zoneId,record.col,record.row);
          setTimeout(()=>window.ZoneRegrowth?.refreshZoneGroundVisuals?.(record.zoneId,record.col,record.row),0);
        }
      } // The completed tomb's excavated entrance seals; the unique guardian never respawns.
    }
    syncMapMarkers();
    debug.lastExit={visit,exit,unclaimedHeart,at:Date.now()};
    activeVisit=null;
    window.FurniturePatternSurfaces?.unlockRuin?.(R.getRuntimeContext?.()?.root);
    R.exitTo(()=>Promise.resolve(deps.enterZone(exit.zoneId,exit.col??undefined,exit.row??undefined)).then(()=>{
      const zi=deps._zoneScenes?.get?.(visit.zoneId);
      if(zi)buildZoneMeshes(zi.scene,zi.grid,visit.zoneId); // Completed hole or cliff doorway disappears.
    }));
    deps?.showToast?.(unclaimedHeart ? 'You left the Lich-heart behind. Its tomb remains accessible until you claim it.' : 'You climb out into daylight somewhere unfamiliar.',true);
    return true;
  }

  // Called by the ordinary entrance exit when Tothal shifts the landscape while the player is underground.
  function relocatedReturnAnchor() {
    const visit=activeVisit;
    if(!visit?.specialBoss)return null;
    let record=progressStore().authored?.[visit.theme];
    if(!record||(record.completed&&!visit.relicReturn)||record.siteId!==visit.id)return null;
    if(record.cycle!==cycle()&&!deps?._zoneScenes?.get?.(record.zoneId)?.grid){
      deps?.buildZoneScene?.(record.zoneId); // Relocation needs actual current-cycle diggable terrain, not guessed map pixels.
    }
    const site=authoredBuriedSites(record.zoneId,visit.relicReturn===true).find(other=>other.theme===visit.theme&&other.siteId===visit.id);
    if(!site)return null;
    if(!site.dug){
      const store=progressStore();
      record=store.authored[visit.theme];
      if(!record||record.siteId!==visit.id||record.cycle!==cycle())return null;
      record.dug=true; // Emerging through the moved shaft exposes the same ladder from below.
      if(!window.WorldMetaStore?.saveRuinProgress?.(worldId(),store)){
        debug.progressSaveError='Relocated ruin exit could not be saved';return null;
      }
    }
    const zi=deps?._zoneScenes?.get?.(record.zoneId);
    const tile=zi?.grid?.[site.row]?.[site.col];
    if(tile&&tile.type!==deps.TileType?.TRENCH){
      tile.type=deps.TileType.TRENCH;tile.depth=1;
      deps.recordWildernessChunkTileDelta?.(record.zoneId,site.col,site.row);
      setTimeout(()=>window.ZoneRegrowth?.refreshZoneGroundVisuals?.(record.zoneId,site.col,site.row),0);
    }
    syncMapMarkers();
    if(zi?.scene)buildZoneMeshes(zi.scene,zi.grid,record.zoneId);
    return {area:record.zoneId,x:(site.col+.5)*deps.TILE,y:(site.row+1.5)*deps.TILE};
  }

  // The ruin's ordinary entrance exit just steps back outside.
  function onRuinLeft() { activeVisit = null; }

  // ── Game integration ──────────────────────────────────────────────────────
  function objectAt(area, col, row) {
    return rendered.get(String(area))?.cells.get(`${col},${row}`) || null;
  }

  function overlapsBlockers(blockers, minX, maxX, minZ, maxZ, worldY) {
    for (const box of blockers) {
      if (maxX <= box.minX || minX >= box.maxX || maxZ <= box.minZ || minZ >= box.maxZ) continue;
      if (worldY != null && (worldY < box.minY - .05 || worldY > box.maxY + .05)) continue;
      return true;
    }
    return false;
  }

  function blocksBox(area, x, z, half, worldY) {
    const runtime = rendered.get(String(area));
    if (!runtime?.blockers.length) return false;
    const minX = x - half, maxX = x + half, minZ = z - half, maxZ = z + half; // Reused by the broad phase and exact overlap tests.
    const minC = Math.floor(minX / BLOCKER_CELL_SIZE), maxC = Math.floor(maxX / BLOCKER_CELL_SIZE);
    const minR = Math.floor(minZ / BLOCKER_CELL_SIZE), maxR = Math.floor(maxZ / BLOCKER_CELL_SIZE);
    const cells = (maxC - minC + 1) * (maxR - minR + 1); // A wide box is cheaper to check directly than to enumerate empty cells.
    if (!runtime.blockerColumns || !(cells > 0 && cells < runtime.blockers.length)
        || !Number.isSafeInteger(minC) || !Number.isSafeInteger(maxC)
        || !Number.isSafeInteger(minR) || !Number.isSafeInteger(maxR)) {
      return overlapsBlockers(runtime.blockers, minX, maxX, minZ, maxZ, worldY);
    }
    for (let c = minC; c <= maxC; c++) {
      const column = runtime.blockerColumns.get(c); // Empty terrain skips all exact ruin-piece checks.
      if (!column) continue;
      for (let r = minR; r <= maxR; r++) {
        const bucket = column.get(r);
        if (bucket && overlapsBlockers(bucket, minX, maxX, minZ, maxZ, worldY)) return true;
      }
    }
    return false;
  }

  function segmentBoxEnter(start, end, box) {
    let enter = 0, exit = 1;
    for (const axis of ['x', 'y', 'z']) {
      const d = end[axis] - start[axis];
      if (Math.abs(d) < 1e-9) { if (start[axis] < box.min[axis] || start[axis] > box.max[axis]) return null; continue; }
      let t0 = (box.min[axis] - start[axis]) / d, t1 = (box.max[axis] - start[axis]) / d;
      if (t0 > t1) [t0, t1] = [t1, t0];
      enter = Math.max(enter, t0); exit = Math.min(exit, t1);
      if (enter > exit) return null;
    }
    return enter;
  }

  function projectileHit(start, end) {
    const runtime = rendered.get(String(deps?.getCurrentArea?.()));
    if (!runtime) return null;
    let best = null;
    for (const record of runtime.sites) {
      for (const pillar of record.pillars) {
        const t = segmentBoxEnter(start, end, pillar.box);
        if (t == null || (best && t >= best.t)) continue;
        best = { t, record, pillar };
      }
    }
    return best;
  }

  function installRangedHook() {
    if (rangedHookInstalled || !window.RangedWeapons?.update || !window.NearbyVolumeCollision?.segmentHit) return false;
    const ranged = window.RangedWeapons, cover = window.NearbyVolumeCollision;
    const nativeUpdate = ranged.update, nativeSegmentHit = cover.segmentHit;
    let depth = 0;
    ranged.update = function (...args) { depth++; try { return nativeUpdate.apply(this, args); } finally { depth--; } };
    cover.segmentHit = function (start, end, radiusWorld = 0) {
      const ordinary = nativeSegmentHit.call(this, start, end, radiusWorld);
      if (depth <= 0 || !rendered.size) return ordinary;
      const hit = projectileHit(start, end);
      if (!hit || (ordinary && Number(ordinary.t) <= hit.t)) return ordinary;
      strike(hit.record, hit.pillar);
      return { t:hit.t, distanceWorld:(start.distanceTo?.(end) || 0) * hit.t, object:hit.pillar.object, kind:'ruinSiteTarget', key:hit.pillar.slot.id, point:start.clone?.().lerp ? start.clone().lerp(end, hit.t) : null };
    };
    rangedHookInstalled = true;
    return true;
  }

  // Rare-hole roll used by js/wild-treasure.js when it scatters a zone's chests.
  function treasureHoleChance() { return Math.max(0, Math.min(1, Number(config('sites.treasureHoleChance', DEFAULT_HOLE_CHANCE)) || 0)); }
  function holeAt(mapId, col, row) { return state().holes[holeId(mapId, col, row)] || null; }

  function refreshStoryVault() {
    const zi = deps?._zoneScenes?.get?.(STORY_VAULT_ZONE); // PlayerReady inventory hydration can occur after the first zone's scene pass.
    if (!zi?.scene || !zi.grid) return false;
    buildZoneMeshes(zi.scene,zi.grid,STORY_VAULT_ZONE);
    syncMapMarkers();
    return true;
  }

  function init(injected) {
    deps = injected;
    migrateLegacyAuthoredSites(); // Upgrade already-entered Lich ruins before the next Tothal Shift drops ordinary progress.
    const wild = window.WildTreasure; // Shares the exact post-dig refresh seam already used to uncover ordinary treasure shafts.
    if (wild?.syncZoneInteractivity && !wild.__storyVaultDigWrapped) {
      const previous = wild.syncZoneInteractivity;
      wild.syncZoneInteractivity = function (...args) {
        const result = previous.apply(this, args);
        storyVaultDigCheck(String(args[0] || ''));
        authoredDigCheck(String(args[0] || ''));
        return result;
      };
      wild.__storyVaultDigWrapped = true;
    }
    window.AreaFootprintBlockers?.register?.('ruin-sites', { area:null, blocksBox:(x, z, half, worldY) => blocksBox(deps?.getCurrentArea?.(), x, z, half, worldY) });
    installRangedHook();
    ensurePieces();
    syncMapMarkers();
    const map = window.WildernessMap;
    if (map?.renderMapPanel && !map.renderMapPanel.__ruinSitesWrapped) {
      const original = map.renderMapPanel.bind(map);
      const wrapped = function ruinSitesMapRender(...args) { syncMapMarkers(); return original(...args); }; // A Tothal Shift replaces every layout, so re-add hole markers before each draw.
      wrapped.__ruinSitesWrapped = true;
      try { map.renderMapPanel = wrapped; } catch (_) {}
    }
  }

  function sourceCensus(zoneId = null) {
    const saved = state();
    const authoredOwners=progressStore().authored; // One world-metadata read, rather than cloning the whole world per registered site.
    const themes = ['tothal','hronal','kanthic'];
    const byTheme = {tothal:0,hronal:0,kanthic:0};
    const unspentByTheme = {tothal:0,hronal:0,kanthic:0}; // Separate access to remaining entrances from their original world-generation frequencies.
    const byTier = {hole:0,lich:0,undetermined:0};
    const sites = [];
    for (const [area,roster] of sitesByZone) {
      if (zoneId != null && String(zoneId) !== area) continue;
      for (const site of roster) {
        const theme = themes[seedFor(site.id) % themes.length];
        const owner = authoredOwners?.[theme]?.siteId || saved.bossSites?.[theme] || null;
        const tier = owner == null ? 'undetermined' : owner === site.id ? 'lich' : 'hole';
        byTheme[theme]++;
        byTier[tier]++;
        const spent = !!saved.entrances?.[site.id]?.spent;
        if (!spent) unspentByTheme[theme]++;
        sites.push({id:site.id,zoneId:area,theme,tier,guardianOwner:owner,
          firstEntryCouldBecomeGuardian:owner==null,spent});
      }
    }
    const holes = Object.entries(saved.holes || {}).filter(([,h])=>zoneId==null || String(zoneId)===h.zoneId)
      .map(([id,h])=>({id,zoneId:h.zoneId,theme:themes[seedFor(id)%themes.length],state:h.state}));
    return {cycle:cycle(),zoneId,registeredZoneCount:zoneId==null?sitesByZone.size:Number(sitesByZone.has(String(zoneId))),
      registeredCliffSites:sites.length,unspentCliffSites:sites.filter(site=>!site.spent).length,
      byTheme,unspentByTheme,byTier,sites,holes,
      openBuriedHoles:holes.filter(h=>h.state==='open').length,
      buriedHoleChancePerTreasureLocation:treasureHoleChance(),
      themeSharePerRegisteredSite:sites.length ? Object.fromEntries(themes.map(theme=>[theme,byTheme[theme]/sites.length])) : null,
      themeSharePerUnspentSite:sites.some(site=>!site.spent)
        ? Object.fromEntries(themes.map(theme=>[theme,unspentByTheme[theme]/sites.filter(site=>!site.spent).length])) : null,
      certainty:'exact registered sites; guardian assignment before first entry is undetermined',
      caution:'not a probability per unexplored wilderness tile'};
  }

  window.RuinSites = Object.freeze({
    init, registerWorkspace, sourceCensus, expandLocaleDefs, buildZoneMeshes, objectAt,
    releaseZone: mapId => { const zoneId = String(mapId || ''); buildSerials.set(zoneId, (buildSerials.get(zoneId) || 0) + 1); return rendered.delete(zoneId); }, // Zone eviction: the old ruin group and its meshes must not outlive their scene; the next entry rebuilds them.
 completeActiveRuin, onRuinLeft, relocatedReturnAnchor,
    takeEntranceOpen, openHole, holeAt, treasureHoleChance, syncMapMarkers, installRangedHook, trackNearby,
    authoredBuriedSites,authoredDigSpots,buriedReservations,knownBuriedReservations,authoredDigCheck,updateStoneSensing,stoneTargets,
    storyVaultSite, storyVaultDigCheck, refreshStoryVault,
    activeRuinProgress,saveActiveRuinProgress,isActiveRuinChestOpened,markActiveRuinChestOpened,enterCaveRuin,isCaveRuinCompleted,
    isActiveRuinBossDefeated,markActiveRuinBossDefeated, // World-scoped boss outcome survives re-entry until the site expires.
    isInSite:() => !!activeVisit,
    caveEnterError:()=>debug.caveEnterError||null, // Lightweight failure reason for the cave-door interaction.
    debugSnapshot:() => ({
      ...debug, cycle:cycle(), active:activeVisit, pending:pendingVisit?.id||null, rangedHookInstalled,
      zones:Object.fromEntries([...sitesByZone].map(([zoneId, sites]) => [zoneId, sites.map(site => ({ id:site.id, facing:site.facing, door:site.door, state:entranceState(site.id) }))])),
      rendered:Object.fromEntries([...rendered].map(([zoneId, runtime]) => [zoneId, { sites:runtime.sites.map(record => ({ id:record.site.id, doorPoint:record.layout.doorPoint, cliffAnchor:record.layout.cliffAnchor, approach:record.layout.approach, heightScale:record.heightScale, y:record.y, pillars:record.pillars.map(p => ({ id:p.slot.id, x:p.slot.x, z:p.slot.z, struck:p.struck })), spent:!!record.rubble })), holes:runtime.holes.map(h => h.id), blockers:runtime.blockers.length, cells:runtime.cells.size }])),
      holes:state().holes, bossSites:state().bossSites||{},
      authored:progressStore().authored, // In-game debug snapshot shows original seeds, completion and current buried coordinates.
      progress:activeRuinProgress()?{seed:activeRuinProgress().seed,checkpoint:activeRuinProgress().travel?.activeCheckpoint}:null, // Mobile-readable evidence of the three unique key-guardian graves.
      storyVault: { phase:window.DelversGuild?.vaultPhase?.(), site:window.DelversGuild?.vaultSite?.(), error:debug.storyVaultError || null, repair:debug.storyVaultRepair || null },
      mapMarkers:[...(deps?._zoneLayouts?.values?.() || [])].reduce((sum, layout) => sum + (layout?.localeInstances || []).filter(instance => instance?.[MARKER_FLAG]).length, 0),
    }),
    debugStrikeAll(zoneId) {
      const runtime = rendered.get(String(zoneId || deps?.getCurrentArea?.()));
      for (const record of runtime?.sites || []) for (const pillar of record.pillars) strike(record, pillar);
      return !!runtime;
    },
    debugEnterVisit(visit) { return enterSite(visit); }, // Mobile/test diagnostic for a specific site without locating its mesh.
    debugEnter(siteId) {
      for (const runtime of rendered.values()) {
        const record = runtime.sites.find(entry => !siteId || entry.site.id === siteId);
        if (record) return makeDoorObject(record).onAction('obj_ruin_site_door');
      }
      return null;
    },
  });
})();
