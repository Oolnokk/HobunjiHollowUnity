(() => {
  'use strict';

  // Wildlife schedule AI's den layer: ambient pack/herd spawning at a
  // wilderness zone's den anchors, per-den shared "family" genotype
  // rolls (reused by a den's exterior pack, its Den-Mother, and any nest
  // eggs/babies), and the non-lethal wildlife-vs-wildlife skirmish damage
  // path. Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as its sibling systems.
  //
  // This one has more external touchpoints than most: game.js's Tothal
  // Shift, zone-entry, den/cavern building-entry, and day-advance code all
  // reach into this system directly (not just through updateHostileSpawning's
  // own tick), and window.BanditCamps reads isDenPackAlive/denKeyFor too.
  // Everything those call sites need is exposed below; anything genuinely
  // shared with the (much larger, still-in-game.js) updateHostiles AI loop
  // — DEN_PACK_WANDER_RADIUS_PX, DEN_SETTLE_RADIUS_PX,
  // WILDLIFE_FLEE_REAGGRO_COOLDOWN_MS, PATROL_SIGHT_RANGE_PX,
  // WILDLIFE_DRINK_INTERVAL_HOURS, WILDLIFE_DRINK_DURATION_S — stays
  // declared in game.js instead of moving here, since this module's own
  // functions never actually read them.
  let deps = null;

  // CreatureGenetics loads before this module, but its species bootstrap used
  // to wait for DOMContentLoaded before wrapping WildlifeSpawn.init. game.js
  // can initialize WildlifeSpawn before that event, so a real Western Slope
  // session could keep the legacy Drenkirra/Uumkao'ii pools even though the
  // isolated regression (which fired DOMContentLoaded first) passed. Keep an
  // idempotent registration at the owning system's init boundary so runtime
  // correctness no longer depends on document-event ordering.
  function ensurePuktukRuntimeRegistration(injectedDeps) {
    window.PuktukDenNestRegistration?.registerDenNestConfig?.(); // Restores the real hatchable-baby reward before a den can be inhabited.
    window.PuktukDenNestRegistration?.registerDenBabyItems?.(injectedDeps?.ITEM_DEFS); // The same inventory item used by nursery and stable.
    const creatureDb = injectedDeps?.CREATURE_DB;
    const garWolf = creatureDb?.['gar-wolf'];
    const predatorBaseline = garWolf || creatureDb?.grehlr || creatureDb?.drenkirra || {};
    if (creatureDb) {
      const existing = creatureDb.puktuk || {};
      creatureDb.puktuk = {
        ...predatorBaseline,
        ...existing,
        label: 'Puktuk',
        knockbackResistance: 0.2, // Natural species resistance. Must be set here too, or the Gar-wolf baseline's value is inherited.
        hostile: false,
        diet: 'herbivore', // Puktuk digs for underground food; Nelk hunts Puktuk, not vice versa.
        defaultSizeClass: 'medium',
        modelWidth: 2.1,
        spriteAspect: 0.43636,
        lootPool: 'creature_puktuk',
        sprites: {
          idle: 'assets/creaturesprites/puktuk_idle.png',
          run: ['assets/creaturesprites/puktuk_run1.png', 'assets/creaturesprites/puktuk_run2.png'],
        },
      };
    }

    const westernZone = injectedDeps?.EXTERIOR_ZONES?.map_western_slope;
    const herbivores = westernZone?.herbivoreSpecies;
    let legacyDrenkirraRemoved = 0;
    if (Array.isArray(herbivores)) {
      for (let i = herbivores.length - 1; i >= 0; i--) {
        if (herbivores[i] !== 'drenkirra') continue;
        herbivores.splice(i, 1);
        legacyDrenkirraRemoved++;
      }
    }
    if (Array.isArray(herbivores) && !herbivores.includes('puktuk')) herbivores.push('puktuk'); // Defensive diggers occupy grazer ecology rather than predator patrols.
    const packs = westernZone
      ? (Array.isArray(westernZone.packSpecies) ? westernZone.packSpecies : (westernZone.packSpecies = []))
      : null;
    if (Array.isArray(packs)) {
      for (let i = packs.length - 1; i >= 0; i--) if (packs[i] === 'puktuk') packs.splice(i, 1); // Migrates any old pack config idempotently.
      if (creatureDb?.nelk && !packs.includes('nelk')) packs.push('nelk');
    }
    const denSpecies = westernZone
      ? (Array.isArray(westernZone.denSpecies) ? westernZone.denSpecies : (westernZone.denSpecies = []))
      : null;
    if (Array.isArray(denSpecies)) {
      if (!denSpecies.includes('puktuk')) denSpecies.push('puktuk');
      if (creatureDb?.nelk && !denSpecies.includes('nelk')) denSpecies.push('nelk');
    }

    const denMotherDefs = injectedDeps?.DEN_MOTHER_DEFS;
    if (denMotherDefs) {
      const existingMother = denMotherDefs.puktuk || {};
      denMotherDefs.puktuk = {
        ...existingMother,
        creatureKey: existingMother.creatureKey || 'puktuk',
        nestItemKey: existingMother.nestItemKey || 'puktukBaby', // A Puktuk nesting family must never silently have a zero-content clutch.
      };
    }

    if (denMotherDefs && creatureDb?.nelk && !denMotherDefs.nelk) denMotherDefs.nelk = { creatureKey: 'nelk', nestItemKey: 'nelkBaby', liveBirth: true }; // A Nelk den must have a real collectible baby, not a null placeholder.
    const ready = !!creatureDb?.puktuk
      && Array.isArray(denSpecies) && denSpecies.includes('puktuk')
      && Array.isArray(herbivores) && herbivores.includes('puktuk')
      && (!creatureDb?.nelk || (packs?.includes('nelk') && denSpecies.includes('nelk')));
    window.__farmLog?.(`[puktuk] WildlifeSpawn.init fallback: ready=${ready ? 1 : 0} legacyDrenkirraRemoved=${legacyDrenkirraRemoved} dens=[${Array.isArray(denSpecies) ? denSpecies.join(',') : 'missing'}] packs=[${Array.isArray(packs) ? packs.join(',') : 'missing'}] herbivores=[${Array.isArray(herbivores) ? herbivores.join(',') : 'missing'}]`, ready ? 'wildlife' : 'warn');
    return ready;
  }

  // Same parser-time race as Puktuk above, but more severe for roaming herds:
  // makeCreatureEntity returns null for an unknown CREATURE_DB key, so the
  // authored herd slots can look configured while spawning zero animals.
  // Register the live creature defs + renderer/zone hooks synchronously at
  // WildlifeSpawn.init instead of relying on CreatureGenetics' later
  // DOMContentLoaded wrapper.
  function ensureVoorgAssRuntimeRegistration(injectedDeps) {
    // Creature defs, renderer species, and Northern Cliffs herd config are all
    // shared with creature-genetics.js / puktuk-den-nest-registration.js via
    // js/voorg-ass-registration.js; this call just closes the parser-time race.
    const registration = window.VoorgAssRegistration;
    if (!registration) {
      window.__farmLog?.('[voorg-ass] WildlifeSpawn.init fallback: VoorgAssRegistration missing (voorg-ass-registration.js not loaded)', 'warn');
      return false;
    }
    const creatureDb = injectedDeps?.CREATURE_DB;
    registration.ensureCreatureDefs(creatureDb, injectedDeps?.TILE);
    const rendererSpecies = window.CreatureGeneticsRender?.SPECIES;
    if (rendererSpecies && !rendererSpecies[registration.KIND]) registration.ensureRendererSpecies(rendererSpecies);
    const herds = registration.ensureNorthernCliffsHerds(injectedDeps);
    const ready = !!creatureDb?.[registration.KIND] && !!creatureDb?.[registration.HERD_MOTHER_KIND] && herds.ready;
    window.__farmLog?.(`[voorg-ass] WildlifeSpawn.init fallback: ready=${ready ? 1 : 0} creature=${creatureDb?.[registration.KIND] ? 1 : 0} mother=${creatureDb?.[registration.HERD_MOTHER_KIND] ? 1 : 0} renderer=${rendererSpecies?.[registration.KIND] ? 1 : 0} roaming=[${herds.zone ? herds.roaming.join(',') : 'missing'}] herdCount=${herds.zone?.roamingHerdCount || 0}`, ready ? 'wildlife' : 'warn');
    return ready;
  }

  function init(injectedDeps) {
    ensurePuktukRuntimeRegistration(injectedDeps);
    ensureVoorgAssRuntimeRegistration(injectedDeps);
    window.MootRegistration?.register?.(injectedDeps); // Independent Northern Cliffs grazing groups and usable Ranch starter; no den insertion.
    window.TzatzulRegistration?.register?.(injectedDeps); // Species registration is synchronous, like Voorg-Ass; actual nesting is separate.
    window.SkeeriRuins?.register?.(injectedDeps); // The shared wildlife creature factory also recognizes ruin-only Skeeri species.
    window.SkeeriLivestockRegistration?.register?.(injectedDeps); // Independent tame Skeeri and their fertile egg inventory items.
    window.PingdortRegistration?.register?.(injectedDeps); // Native Pingdort sprites, fertile eggs, farm livestock and companion sizes.
    window.TzatzulLiveVisuals?.init?.(injectedDeps);
    window.TzatzulRegistration?.registerPeck?.(); // Ensure the authored hatchling attack exists after Combat initialization.
    window.TzatzulFlightRuntime?.init?.(injectedDeps); // Shared wildlife population and movement owner.
    window.SkeeriRuins?.init?.(injectedDeps); // No extra RAF: the existing wildlife tick owns Skeeri flight.
    window.SkeeriLivestockRegistration?.init?.(injectedDeps); // Reuse the wildlife inventory/save seam for ruin nest eggs.
    window.PingdortFlocks?.init?.(injectedDeps); // Native wild flock and companion attack owners use the shared combat/world clock.
    window.TzatzulNestEncounter?.init?.(injectedDeps); // Indoor boss encounter uses the same hostile roster and wildlife tick. // The canonical wildlife update tick will own bird-rig promotion, animation and disposal.
    deps = injectedDeps;
    regional = deps.regionalEcologyEnabled ? window.RegionalEcology?.create() : null; regionalIdentity = null; regionalLayouts.clear();
    if(deps.herdMigrationEnabled)window.HerdMigration?.init({...deps,isRegionOccupied:regionalOccupied}); // Production opts into the fixed population; isolated legacy tools retain their explicit fixtures.
    installDenTurnoverDeathHook();
  }

  // Once a den's whole pack/herd is wiped, it stays empty — no ambient
  // scatter-spawning — until the next in-game day, when a fresh pack
  // (species re-rolled from the zone's packSpecies pool, not necessarily
  // the one that died) moves in. See game.js's advanceDay().
  const DEN_PACK_SIZE_MIN = 2;
  const DEN_PACK_SIZE_MAX = 4;
  // Grehlr stay in much smaller groups than every other pack species, and
  // (see GREHLR_DAY_SPREAD_TILES_MIN/MAX below) scatter apart from each
  // other by day rather than roaming the den together — see spawnPackAtDen.
  const GREHLR_SPECIES = 'grehlr';
  const GREHLR_PACK_SIZE_MIN = 1;
  const GREHLR_PACK_SIZE_MAX = 2;
  // Each grehlr's own day "home" point (its idle-wander/patrol anchor —
  // DEN_PACK_WANDER_RADIUS_PX in game.js's updateHostiles) is rolled
  // independently in a random direction this far from the den, instead of
  // every pack member sharing the den's own footprint center like every
  // other species — spreads littermates across genuinely separate ground
  // during the day. denEntranceX/Y (the shared doorway, unaffected by this)
  // still brings them back together at night.
  const GREHLR_DAY_SPREAD_TILES_MIN = 5;
  const GREHLR_DAY_SPREAD_TILES_MAX = 12;
  const VOORG_ASS_SPECIES = 'voorg-ass'; // Exterior-only herd species; deliberately excluded from cavern den population selection.
  const VOORG_ASS_HERD_MOTHER_SPECIES = 'voorg-ass-herd-mother'; // Uses Voorg-Ass art/genetics but carries the herd's recoverable babies.
  const VOORG_ASS_BABY_ITEM_KEY = 'voorgAssBaby'; // Added to the Herd-Mother corpse only after she has been killed.
  const MOOT_SPECIES = 'moot'; // Shares the Northern Cliffs' daily rotating herd slots with Voorg-Ass.
  const MOOT_HERD_MOTHER_SPECIES = 'moot-herd-mother'; // Exterior mother variant with Moot art, genes, and corpse products.
  const MOOT_BABY_ITEM_KEY = 'mootBaby'; // The same deployable farm baby item already registered by MootRegistration.
  const ROAMING_HERD_MOTHERS = Object.freeze({ // Single species-specific mapping used by wild mothers, their carried babies, and the nursery audit.
    [VOORG_ASS_SPECIES]: Object.freeze({ kind: VOORG_ASS_HERD_MOTHER_SPECIES, babyItemKey: VOORG_ASS_BABY_ITEM_KEY }),
    [MOOT_SPECIES]: Object.freeze({ kind: MOOT_HERD_MOTHER_SPECIES, babyItemKey: MOOT_BABY_ITEM_KEY }),
    puktuk: Object.freeze({kind:'puktuk',babyItemKey:'puktukBaby'}),
    'uumkaoii-wild': Object.freeze({kind:'uumkaoii-wild-den-mother',babyItemKey:'uumkaoiiEgg'}), // Reuse the authored mother rig and fertile egg type.
  });
  function roamingSpeciesFor(creature) { // Normalizes the variant only for renderer/rig lookup and herd census; keeps its corpse identity intact.
    const kind = creature?.creatureKey;
    if(kind==='uumkaoii-wild-den-mother')return 'uumkaoii-wild';
    return kind === VOORG_ASS_HERD_MOTHER_SPECIES ? VOORG_ASS_SPECIES : kind === MOOT_HERD_MOTHER_SPECIES ? MOOT_SPECIES : kind;
  }
  const ROAMING_HERD_SIZE_MIN = 8;
  const ROAMING_HERD_SIZE_MAX = 12;
  const ROAMING_HERD_WANDER_TILES = 7; // Passed onto each member so game.js's ordinary wanderTick keeps the herd mobile over a broad cliff territory.
  const ROAMING_HERD_SLEEP_RADIUS_TILES = 1.35; // Night positions form one visible bedded-down group instead of disappearing into a cave.
  const DEN_CHECK_INTERVAL_S = 2;
  let denCheckTimer = 0;

  // Wildlife schedule AI (den = home, foliage patches = feeding/patrol
  // grounds) — see applyWildlifeSkirmishDamage/assignWildlifeStation and
  // game.js's updateHostiles' 'fleeing-low-health'/'patrol-chase'/
  // 'at-station-grazing'/'patrolling' states.
  const WILDLIFE_FLEE_HP_THRESHOLD = 0.3; // health ratio that forces a losing animal to disengage and run home
  const WILDLIFE_HP_FLOOR_FRACTION = 0.12; // wildlife-vs-wildlife skirmishes can never reduce health below this fraction — nothing dies from them

  // Non-lethal analogue of game.js's damageCreature, used only for
  // predator-vs-prey wildlife skirmishes (see the 'patrol-chase' state) —
  // player and companion combat still go through damageCreature directly
  // and stay lethal. Clamps damage so health can never drop below
  // WILDLIFE_HP_FLOOR_FRACTION, and forces the target into
  // 'fleeing-low-health' once it's hurt enough, even if it was already
  // below threshold before this hit.
  function isLethalWildlifeEncounter(attacker,target) {
    return !!target && !target.isNpcWalker && (
      target.isCompanion && !target.banditCompanion ||
      window.SharedHerdCombat?.opposing(attacker,target) ||
      window.SharedHerdCombat?.fighting(attacker) && window.SharedHerdCombat?.eligible(attacker) ||
      target.isBandit === true || target.isTribeHunter === true || target.isPorakanekiHunter === true || target.banditCompanion === true
    );
  }

  function skirmishHealthFloor(target){return Math.max(0,Number(target?.maxHealth)||0)*WILDLIFE_HP_FLOOR_FRACTION;} // One authored floor for bite, grip and release damage.

  function applyWildlifeSkirmishDamage(attacker, target, amount, impact = null) {
    const damage = impact?.damageCreature || deps.damageCreature; // Native special may provide its actor-local Hyped damage owner.
    const knockback = impact?.knockback ?? deps.HOSTILE_BITE_KNOCKBACK_PX_S;
    const sourceX=impact?.sourceX??attacker.x,sourceY=impact?.sourceY??attacker.y; // Projectile and burrow impacts preserve their actual knockback origin.
    const opts = { ...impact?.options, tag: impact?.options?.tag || attacker.def?.attackTag || 'sharp', attacker }; // Named hit retains its authored type and buildup.
    if (target?.isNpcWalker) return window.WildlifeFoodWeb?.npcWalkerStrike?.(attacker, target) || false; // Named scheduling walkers lack Combat Health; defend/scare without inflicting fabricated damage.
    // Player-owned animal companions are real hostile targets of predator bites, not wildlife sparring prey.
    if (target?.isCompanion && !target.banditCompanion) {
      damage(target, Math.max(0, amount), sourceX, sourceY, knockback, opts);
      return;
    }
    if (isLethalWildlifeEncounter(attacker,target)) {
      // Real herd/faction combat uses ordinary death authority, not the skirmish floor.
      damage(target,Math.max(0,amount),sourceX,sourceY,knockback,{...opts,friendlyFire:true,factionCombat:true});
      return;
    }
    const floor = skirmishHealthFloor(target);
    const clamped = Math.max(0, Math.min(amount, target.health - floor));
    if (clamped > 0) damage(target, clamped, sourceX, sourceY, knockback, {...opts, wildlifeSkirmishFloor: floor }); // Scent damage obeys the existing nonlethal wildlife floor.
    if (window.SharedHerdCombat?.controlled(target)) return; // A group decision cannot be overridden by an individual skirmish.
    if (target.health > 0 && target.health / target.maxHealth <= WILDLIFE_FLEE_HP_THRESHOLD) {
      if (target.state === 'herd-panic' || window.WildlifeThreatResponse?.fleeAttacker?.(target, attacker)) return;
      target.state = 'fleeing-low-health';
      target.targetCreature = null;
    } else {
      window.WildlifeFoodWeb?.onSkirmishHit?.(attacker, target); // Passive Puktuk flees its Nelk hunter instead of starting a counterattack.
    }
  }

  // The foliage patch (see workspace.foliagePatches) nearest a den's home
  // point — geographic proximity, not zone-wide random pick, so a pack
  // doesn't get assigned a patrol route clear across the map. preferRich
  // only matters for predators (see assignWildlifeStation): a predator
  // needs a *rich* patch (the only ones with a nearby-cover point set —
  // see workspace.ambushStations — to patrol), a herbivore will graze at
  // any patch.
  function nearestFoliagePatch(zoneData, homeX, homeY, { preferRich = false } = {}) {
    const patches = zoneData?.foliagePatches;
    if (!patches || !patches.length) return null;
    const homeCol = homeX / deps.TILE, homeRow = homeY / deps.TILE;
    let best = null, bestD = Infinity; // Linear minimum; preserves authored order for equal distances.
    for (const patch of patches) {
      if (preferRich && !patch.rich) continue;
      const d = (patch.centroid.x-homeCol)**2 + (patch.centroid.y-homeRow)**2;
      if (d < bestD) { best = patch; bestD = d; }
    }
    return best;
  }

  // Nearest river/stream tile to a home point, scanning the zone's own
  // exported tile list (zoneData.tiles — the same data buildZoneScene
  // folds into zGrid) rather than requiring a live 2D grid, since this
  // runs once at spawn time (see assignWildlifeStation) before the
  // creature necessarily has one. Null if the zone has no water at all.
  function nearestWaterTile(zoneData, homeX, homeY) {
    const tiles = zoneData?.tiles;
    if (!tiles || !tiles.length) return null;
    const homeCol = homeX / deps.TILE, homeRow = homeY / deps.TILE;
    let best = null, bestD = Infinity;
    for (const t of tiles) {
      if (t.type !== deps.TileType.RIVER && t.type !== deps.TileType.STREAM) continue;
      const d = Math.hypot(t.c - homeCol, t.r - homeRow);
      if (d < bestD) { bestD = d; best = { x: t.c, y: t.r }; }
    }
    return best;
  }

  // Assigns a herbivore's grazing tile or a predator's patrol route,
  // mutating the opts object makeCreatureEntity is about to be called
  // with (see spawnPackAtDen) — a creature with neither field set just
  // falls back to plain wandering (legacy zones without generator data,
  // or no rich patch found).
  function assignWildlifeStation(opts, zoneData, homeX, homeY, isHerbivore) {
    if (isHerbivore) {
      // Assigned independently of grazing-patch availability — a
      // herbivore still needs to know where to drink even if (rarely) no
      // foliage patch was found nearby (see game.js's updateHostiles'
      // drink check).
      const water = nearestWaterTile(zoneData, homeX, homeY);
      if (water) opts.waterTile = water;
      const patch = nearestFoliagePatch(zoneData, homeX, homeY, { preferRich: false });
      if (!patch) return;
      const tile = patch.tiles[Math.floor(deps.rnd() * patch.tiles.length)];
      opts.grazingTile = { x: tile.x, y: tile.y };
      opts.grazingPatchId = patch.id;
    } else {
      const patch = nearestFoliagePatch(zoneData, homeX, homeY, { preferRich: true });
      if (!patch) return;
      // The full nearby-cover point set (see workspace.ambushStations —
      // wilderness-map-generator.js still names it after the stationary
      // "ambush" behavior this used to drive) becomes the patrol route,
      // walked in a loop rather than camped at as one fixed spot.
      const group = (zoneData.ambushStations || []).find(g => g.patchId === patch.id);
      if (!group?.points?.length) return;
      opts.patrolPoints = group.points.map(pt => ({ x: pt.x, y: pt.y }));
      opts.patrolIndex = Math.floor(deps.rnd() * opts.patrolPoints.length);
      opts.linkedPatchId = patch.id;
    }
  }

  // Set on entering a wilderness zone (see onZoneEntered, called from
  // game.js's enterZone); cleared the next time updateHostileSpawning's
  // den-check actually runs for that same zone, at which point it logs
  // the living-animal count so entering a zone reliably reports whether
  // wildlife is actually spawning there — logging immediately in
  // enterZone itself would usually just show 0, since den spawning is
  // lazy/timer-gated rather than synchronous.
  let _zoneEntryAnimalLogPending = null;

  // denKey → true once that den has ever had a pack spawned (so a fresh
  // zone's dens seed immediately, while a den that's merely between packs
  // waits for pendingDenRespawn to clear on the next day instead).
  const denEverSpawned = new Set();
  // denKey → alive/dead as of the last check — lets ensureCurrentZoneDenPacks
  // tell "just now wiped" (alive → dead transition: start waiting for the
  // next day) apart from "already known empty and the day has since
  // turned over" (spawn a fresh pack right now).
  const denLastKnownAlive = new Map();
  // denKey → true while a den is empty and deliberately waiting for the
  // next day (game.js's advanceDay/sleepInBed clear these) rather than
  // instantly refilling.
  const pendingDenRespawn = new Set();
  const DEN_RELOCATION_DELAY_DAYS = 2; // Full days of cave life after the first midnight following entry.
  const DEN_RELOCATION_MIN_DISTANCE_TILES = 12; // Used by relocation candidate filtering so a replacement den visibly moves instead of shifting a few tiles.
  const DEN_RELOCATION_PLAYER_CLEARANCE_TILES = 18; // Used while the player is in the same zone so a replacement cave never pops into view nearby.
  const denTurnoverByKey = new Map(); // denKey -> persistent discovery, individual midnight deadline, and relocation state.
  const processedDenMotherDeaths = new WeakSet(); // Used by the CreatureDeath wrapper to make begin/recover handoffs idempotent.
  let lastTurnoverArea = null; // Area changes release queued cave renewals on the first gameplay frame after wilderness exit.
  let denTurnoverIdentity = null; // Used to detect world/year changes before reading or writing persisted den turnover state.
  let creatureDeathHookInstalled = false; // Used to avoid stacking CreatureDeath wrappers if WildlifeSpawn.init runs more than once.
  const roamingHerdEverSpawned = new Set(); // Used to avoid refilling a partially/wiped herd immediately during the same day.
  const roamingHerdLastKnownAlive = new Map(); // Herd-key -> prior alive state, mirroring denLastKnownAlive.
  const pendingRoamingHerdRespawn = new Set(); // Cleared with the other wildlife respawn gates when a new day begins.
  const herdSpeciesBySlot = new Map(); // Keeps each herd slot's species stable within a single day, even if a herd is defeated.
  const deferredHerdTurnover = new Map(); // Herd key -> zone id for herds too close to the player to vanish at midnight.
  const ROAMING_HERD_VISIBILITY_TILES = 24; // Midnight preserves a whole herd if any living member is within this conservative player radius.
  let lastRoamingHerdMidnight = null; // World-aware civil-midnight identity; ignores repeated midnight-review callbacks.

  function denKeyFor(zoneId, den) { return `${zoneId}:${den.id}`; }

  let regional=null, regionalIdentity=null; // One logical cohort planner, owned by the existing WildlifeSpawn lifecycle.
  const regionalLayouts=new Map(); // Last registered logical layout, refreshed on arrival/day/relocation.
  function regionalReady(){
    return !!regional && deps.herdWorldReady?.() && window.CalendarSystem?.getClockAuthority?.()!=='guest';
  }
  function syncRegional(){
    if(!regionalReady())return false;
    const id=currentDenTurnoverIdentity();
    if(regionalIdentity!==id.key){
      regional.sync(id.key,id.year,id.worldId==='session'?null:window.WorldMetaStore?.loadRegionalEcology?.(id.worldId));
      regionalIdentity=id.key;regionalLayouts.clear();
      const roster=cohortRoster(); // Seed even never-visited generated regions, without constructing any scene.
      for(const zone of Object.keys(deps.EXTERIOR_ZONES))registerRegional(zone,roster);
    }
    return true;
  }
  function regionalDay(){return Math.max(1,Math.floor(Number(deps.calendar?.day)||1));} // Raw morning rollover, same clock as ordinary pack respawns.
  function cohortKey(c){
    return c.veteranSourceDenKey||c.denKey||c.veteranSourceHerdKey||c.herdKey;
  }
  function cohortRoster(){
    const counts=new Map(),members=new Map(); // One scan of actual living wildlife at day/arrival/save, never one per logical cohort.
    for(const c of deps.hostileObjects){
      if(!(c.health>0)||c._deathTransitionStarted||c.isCompanion&&!c.banditCompanion)continue;
      const k=cohortKey(c)||(!c.isDenMother&&!c.isNestMother&&!c.isBandit&&!c.isTribeHunter&&_denCavernZoneOf.has(c.areaId)?denKeyForCavern(c.areaId):null);
      if(!k)continue;
      counts.set(k,(counts.get(k)||0)+1);
      let list=members.get(k);if(!list)members.set(k,list=[]);list.push(c);
    }
    return {live:k=>counts.get(k)||0,members,removed:k=>counts.set(k,Math.max(0,(counts.get(k)||0)-1))};
  }
  function animalDenActive(den){
    return !!den && (den.caveSite?.inhabitant ? den.caveSite.inhabitant==='animal_den' : den.isAnimalDen!==false) &&
      !den.collapsed && !['collapsed','ready','cleared'].includes(den.turnoverStage);
  }
  function regionalSpecs(zone,layout) {
    const config=deps.EXTERIOR_ZONES[zone],specs=[]; // Use the same authored population keys, species and count ranges as the native spawners.
    const pool=[...new Set(config.denSpecies||[])],allocation=pool.length?denSpeciesAllocation(zone,pool):null; // One native den allocation for all slots, not repeated sort/allocation per den.
    for(const den of layout.dens||[]){
      if(!animalDenActive(den))continue;
      const kind=denResidentSpeciesFor(zone,denCavernMapId(zone,den.id),allocation),key=denKeyFor(zone,den);
      if(!kind||!deps.CREATURE_DB[kind])continue;
      const prey=config.herbivoreSpecies?.includes(kind)||deps.CREATURE_DB[kind]?.diet==='herbivore';
      specs.push({key,kind,prey,min:kind===GREHLR_SPECIES?GREHLR_PACK_SIZE_MIN:DEN_PACK_SIZE_MIN,max:kind===GREHLR_SPECIES?GREHLR_PACK_SIZE_MAX:DEN_PACK_SIZE_MAX,previouslySeeded:denEverSpawned.has(key)});
    }
    const foragers=config.roamingForagerSpecies||[],count=foragers.length?Math.max(1,Math.floor(Number(config.roamingForagerCount)||1)):0;
    for(let i=0;i<count;i++){
      const kind=foragers[i%foragers.length],key=`${zone}:roaming-forager:${kind}:${i}`;
      if(deps.CREATURE_DB[kind])specs.push({key,kind,prey:true,min:3,max:5,previouslySeeded:roamingHerdEverSpawned.has(key)});
    }
    return specs;
  }
  function regionalOccupied(zone){
    if(caveZoneOccupied(zone))return true;
    for(const p of window.ActorRegistry?.getPlayers?.()||[]){
      const area=window.ActorRegistry.areaOf(p);
      if(!area||area===zone||String(area).startsWith('map_i_den_'+zone+'_')||_denCavernZoneOf.get(area)===zone)return true;
    }
    return false;
  }
  function regionalSheltered(zone){
    return !!deps.isZoneLayoutPending?.(zone)||!!window.HarlyaoNightMarch?.suppressesExterior?.(zone)||!!window.TothalBlizzard?.isShelteringFor?.(zone);
  }
  function removeRegionalAdult(zone,key,roster){
    // Only an ordinary, uncommitted adult in an entirely empty region.
    // Preserve mothers, veterans, mounts, injured/engaged actors, loot and quests.
    const c=(roster.members.get(key)||[]).find(c=>c.areaId===zone&&!c.veteran&&!c.isDenMother&&!c.isHerdMother&&!c.isNestMother&&!c.isCompanion&&!c.banditCompanion&&
      !c.isBandit&&!c.isTribeHunter&&!c._denHidden&&!c._animalSleeping&&!c._deathTransitionStarted&&!c.targetCreature&&!c.targetPlayer&&!c._foodWeb?.guardTarget&&
      !c._chunkCombatTarget&&!c._chunkFactionEcologyTarget&&!c.prone&&!(c.knockbackT>0)&&!c._attachment&&!c._hookCaptured&&!c._hookFlight&&!c._inCutscene&&
      !c.combatTutorialTarget&&!c.combatTutorialPreview&&!c._festivalDuel&&!c._nestDefense&&!c.veteranSourceDenKey&&!c.veteranSourceHerdKey&&
      !window.HerdOffAreaSimulation?.frozen(c)&&!window.Combat?.animalAttacks?.isBusy?.(c)&&!window.Combat?.telegraph?.isBusy?.(c)&&
      Number.isFinite(c.maxHealth)&&c.health>=c.maxHealth*.95&&['idle','wander','return','at-station-grazing','patrolling'].includes(c.state));
    if(!c||regionalOccupied(zone)||regionalSheltered(zone))return false;
    window.WildlifeFoodWeb?.abandon?.(c);c.health=0;deps.hostileObjects.delete(c);deps.despawnCreature?.(c);roster.removed(key);
    return true; // Invalidate any stale predator target without a corpse/loot/XP or reputation event.
  }
  function registerRegional(zone,roster,refresh=false){
    const layout=deps.zoneLayouts.get(zone);
    if(!layout||!deps.EXTERIOR_ZONES[zone]||deps.isZoneLayoutPending?.(zone))return false;
    if(refresh||regionalLayouts.get(zone)!==layout){
      regional.register(zone,regionalSpecs(zone,layout),regionalDay(),roster.live);regionalLayouts.set(zone,layout);
    }else regional.refreshLive(zone,roster.live);
    return true;
  }
  function advanceRegionalDay(){
    if(!syncRegional()||window.DevTestingSwitchbox?.flags?.noNpcBehavior||window.DevInspectTools?.enemiesFrozen?.()===true)return false;
    const roster=cohortRoster(),day=regionalDay(); // Once per native morning; no independent frame-driven clock.
    const herdCounts=new Map();
    for(const h of window.HerdMigration?.snapshot?.()||[])if(!h.parked)herdCounts.set(h.zone,(herdCounts.get(h.zone)||0)+h.living);
    for(const zone of Object.keys(deps.EXTERIOR_ZONES)){
      if(!registerRegional(zone,roster,true))continue;
      const layout=deps.zoneLayouts.get(zone),observed=regionalOccupied(zone),sheltered=regionalSheltered(zone);
      const pressure=!observed&&!sheltered?window.TribeCamps?.regionalHuntPressure?.(zone,day-1)||{}:{};
      const bandits=!observed&&!sheltered?(window.BanditCamps?.regionalPressure?.(zone)||0):0;
      const nextWindows=(pressure.rivals>0||bandits>0)?window.TribeCamps?.regionalHuntPressure?.(zone,day)?.windows||[]:[];
      regional.advance(zone,day,{live:roster.live,observed,sheltered,herdAdults:herdCounts.get(zone)||0,
        browseCapacity:Math.max(8,Math.min(48,(layout.foliagePatches?.length||0)*2)),rain:deps.calendar?.isRaining===true,
        huntWindows:pressure.hunts||0,rivalWindows:pressure.rivals||0,banditCamps:bandits,nextWindows,
        removeOrdinary:key=>removeRegionalAdult(zone,key,roster)});
    }
    window.HerdMigration?.advancePopulation?.(day,zone=>regional.food(zone),regionalOccupied,regionalSheltered);
    return true;
  }
  // Materialization can be delayed until a real arrival. An occupied zone's
  // periodic spawn checks never add recruits beside an already-living pack.
  function regionalPopulation(zone,arrival=false){
    if(!syncRegional())return null;
    const roster=cohortRoster();
    if(!registerRegional(zone,roster,arrival))return null;
    let allowRecruits=arrival; // A second player arriving must not cause supplemental adults to pop beside the first.
    if(arrival){
      let observers=0;
      for(const p of window.ActorRegistry?.getPlayers?.()||[]){
        const area=window.ActorRegistry.areaOf(p);
        if(!area||String(area).startsWith('map_i_den_'+zone+'_')||_denCavernZoneOf.get(area)===zone){allowRecruits=false;break;}
        if(area===zone&&++observers>1){allowRecruits=false;break;}
      }
    }
    return {count(key){
      const reserve=regional.reserve(zone,key);
      return reserve===null?null:(!allowRecruits&&roster.live(key)>0?0:reserve);
    },inside:key=>(roster.members.get(key)||[]).some(c=>_denCavernZoneOf.get(c.areaId)===zone),
      consume:(key,count)=>regional.consume(zone,key,count)};
  }
  function captureRegionalEcology(world){
    if(!world?.id||!syncRegional()||regionalIdentity!==String(world.id)+'|'+currentDenTurnoverIdentity().year)return false;
    world.regionalEcology=regional.snapshot(cohortRoster().live);return true;
  }
  function regionalClockRestore(){
    // An initial load must not overwrite saved cohort age; only rebase an already-loaded planner.
    if(regionalIdentity===currentDenTurnoverIdentity().key)regional?.rebase(regionalDay());
    window.HerdMigration?.rebasePopulationDay?.(regionalDay());
  }


  function currentDenTurnoverIdentity() {
    const worldId = String(window.__hobunjiPlayerProfile?.worldId || window.__hobunjiPlayerProfile?.playerId || 'session'); // Used to isolate den ecology state between worlds/preview sessions.
    const year = Number(window.CalendarSystem?.tothalCycle?.() || 1); // Used so a new Tothal generation naturally discards last year's relocated den coordinates.
    return { worldId, year, key: `${worldId}|${year}` };
  }

  function ensureDenTurnoverLoaded() {
    const identity = currentDenTurnoverIdentity();
    if (denTurnoverIdentity === identity.key) return;
    denTurnoverIdentity = identity.key;
    denTurnoverByKey.clear();
    if (identity.worldId === 'session') return;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(entry => entry.id === identity.worldId);
      const saved = world?.denTurnover;
      if (!saved || Number(saved.year) !== identity.year || !Array.isArray(saved.records)) {
        // A startup/debug read can precede restoration of the saved calendar.
        // Ignore other cycles in memory without deleting their saved entrance
        // coordinates and genotypes. Real ecology writes replace obsolete state.
        return;
      }
      for (const record of saved.records) {
        if (!record?.denKey || !record?.zoneId || record.denId == null) continue;
        if (Number(saved.version) < 2) {
          record.motherDefeated = record.stage !== 'active'; // Migrate old killed mothers without restoring the obsolete collapse-on-exit behavior.
          if (record.motherDefeated) record.clutch = { remaining:record.stage === 'cleared' ? Math.max(0, Number(record.collapseEscapeVisual?.count) || 0) : 0 }; // Do not regenerate already-collected or previously-lost clutches on migration.
          record.stage = 'active';
          record.daysRemaining = null;
          delete record.collapseEscapeVisual;
        }
        denTurnoverByKey.set(String(record.denKey), record);
      }
    } catch (error) {
      window.__farmLog?.(`[den-turnover] failed to load world save state: ${error.message}`, 'warn');
    }
  }

  function persistDenTurnover() {
    ensureDenTurnoverLoaded();
    const identity = currentDenTurnoverIdentity();
    if (identity.worldId === 'session') return;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
      const world = (meta?.worlds || []).find(entry => entry.id === identity.worldId);
      if (!world) return;
      world.denTurnover = {
        version: 2,
        year: identity.year,
        records: [...denTurnoverByKey.values()],
      }; // Stored inside the portable world metadata captured by local-folder/cloud save snapshots.
      localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
    } catch (error) {
      window.__farmLog?.(`[den-turnover] failed to persist world save state: ${error.message}`, 'warn');
    }
  }

  function turnoverRecordForCavern(cavernMapId) {
    ensureDenTurnoverLoaded();
    const direct = [...denTurnoverByKey.values()].find(record => String(record?.cavernMapId || '') === String(cavernMapId || '')); // Survives cold-load ordering before denCavernMapId has repopulated its side tables.
    if (direct) return direct;
    const denKey = denKeyForCavern(cavernMapId);
    return denKey ? (denTurnoverByKey.get(denKey) || null) : null;
  }

  function denTurnoverStateForCavern(cavernMapId) {
    const record = turnoverRecordForCavern(cavernMapId);
    return record ? { stage:record.stage, daysRemaining:record.daysRemaining, generation:Number(record.generation)||0, motherDefeated:!!record.motherDefeated, name:record.name || null, clutch:record.clutch ? JSON.parse(JSON.stringify(record.clutch)) : null } : null;
  }

  function updateDenClutchState(cavernMapId, nest, { persist = true } = {}) {
    const record = ensureActiveDenTurnoverRecord(cavernMapId, { persist: false }); // Clutch contents survive revisits/reloads until this cave expires.
    if (!record || !nest) return false;
    record.clutch = { remaining:Math.max(0, Math.floor(Number(nest.remaining) || 0)), itemKey:String(nest.itemKey || ''), liveBirth:!!nest.liveBirth, genotype:nest.genotype || null };
    if (persist) persistDenTurnover(); // Transactional nest pickups already wrote this clutch together with bag and genes; other callers retain immediate persistence.
    return true;
  }

  function caveCivilDay() {
    const day = Number(deps.calendar?.day) || 1; // Raw days roll at 06:00; cave deadlines follow actual civil midnight.
    const hour = Number(window.CalendarSystem?.getHour?.()); // Wrapped display hour distinguishes the midnight-to-morning part of a raw day.
    return day + (Number.isFinite(hour) && ((hour % 24) + 24) % 24 < 6 ? 1 : 0);
  }

  function enterCave(cavernMapId, name) {
    const record = ensureActiveDenTurnoverRecord(cavernMapId, { persist: false }); // Only actual entry arms a timer; ecology/genotype lookup never does.
    if (!record) return null;
    if (record.enteredCivilDay == null) {
      record.enteredCivilDay = caveCivilDay();
      record.firstMidnight = record.enteredCivilDay + 1;
      record.collapseMidnight = record.firstMidnight + DEN_RELOCATION_DELAY_DAYS;
      record.name = String(name || 'Unnamed Cave');
      record.daysRemaining = DEN_RELOCATION_DELAY_DAYS;
      persistDenTurnover();
    }
    return denTurnoverStateForCavern(cavernMapId);
  }

  function caveZoneOccupied(zoneId) {
    const area = deps.getCurrentArea(); // Protect the entire exterior and all its caves, including cold-load identities.
    return area === zoneId || _denCavernZoneOf.get(area) === zoneId
      || [...denTurnoverByKey.values()].some(record => record.zoneId === zoneId && record.cavernMapId === area)
      || window.CaveSiteSystem?.isZoneOccupied?.(zoneId) === true;
  }

  function ensureActiveDenTurnoverRecord(cavernMapId, { persist = true } = {}) {
    const existing = turnoverRecordForCavern(cavernMapId);
    if (existing) return existing;
    const zoneId = _denCavernZoneOf.get(cavernMapId);
    const denId = _denCavernDenIdOf.get(cavernMapId);
    const den = zoneId != null && denId != null
      ? (deps.zoneLayouts.get(zoneId)?.caveAnchors || deps.zoneLayouts.get(zoneId)?.dens)?.find(candidate => String(candidate.id) === String(denId))
      : null; // Generation-zero persistence needs the live den identity/site; ordinary cavern setup populates both side tables before genotype resolution.
    if (!den) return null;
    const key = denKeyFor(zoneId, den);
    const record = {
      denKey:key, zoneId, denId:String(den.id), cavernMapId,
      stage:'active', daysRemaining:null, generation:0, genotypes:{}, motherDefeated:false,
      x:Number(den.x), y:Number(den.y),
      w:Math.max(1, Number(den.w)||1), h:Math.max(1, Number(den.h)||1),
      mouthAnchor:den.mouthAnchor ? { ...den.mouthAnchor } : null,
    }; // Stored immediately so an untouched den cannot silently change bloodline on a page reload.
    denTurnoverByKey.set(key, record);
    if (persist) persistDenTurnover();
    return record;
  }

  function layoutTileMap(layout) {
    const byKey = new Map(); // Used by collapse/relocation terrain edits without rebuilding a 2D grid for every tile lookup.
    for (const tile of (layout?.tiles || [])) byKey.set(`${tile.c},${tile.r}`, tile);
    return byKey;
  }

  function layoutGrid(layout) {
    const rows = Math.max(0, Number(layout?.rows) || 0); // Used by the den visual synchronizer to resample elevation at a relocated site.
    const cols = Math.max(0, Number(layout?.cols) || 0); // Used with rows to preserve ZoneDenTotemFeatures' ordinary zGrid contract.
    const grid = Array.from({ length: rows }, () => Array(cols));
    for (const tile of (layout?.tiles || [])) if (grid[tile.r]) grid[tile.r][tile.c] = tile;
    return grid;
  }

  function denTransitionId(denId) { return `den_${denId}_enter`; }

  function takeDenTransition(layout, cavernMapId, denId) {
    if (!Array.isArray(layout?.transitions)) return null;
    const index = layout.transitions.findIndex(t => t?.targetMapId === cavernMapId || t?.id === denTransitionId(denId));
    if (index < 0) return null;
    return layout.transitions.splice(index, 1)[0] || null;
  }

  function ensureDenTransition(layout, den, cavernMapId, saved = null) {
    if (!layout || !den?.mouthAnchor) return null;
    if (!Array.isArray(layout.transitions)) layout.transitions = [];
    let transition = layout.transitions.find(t => t?.targetMapId === cavernMapId || t?.id === denTransitionId(den.id));
    if (!transition) {
      transition = {
        ...(saved || {}),
        id: denTransitionId(den.id),
        label: saved?.label || 'Cave', // Exterior label for every cave; contents are revealed inside (js/cave-site-system.js).
        target: 'building',
        targetMapId: cavernMapId,
      };
      layout.transitions.push(transition);
    }
    transition.col = den.mouthAnchor.x;
    transition.row = den.mouthAnchor.y;
    return transition;
  }

  // game.js's buildZoneScene copies layout.transitions into its own
  // zoneScenes.get(zoneId).transitions (the pool checkTransitionSpots reads)
  // and drops a gold ring marker per spot. Scenes are cached across visits,
  // so editing only the layout left a collapsed den enterable (and a
  // relocated one unenterable) until the scene happened to be rebuilt.
  function syncSceneDenTransition(zoneId, den, cavernMapId, transition) {
    const info = deps.zoneScenes?.get(zoneId);
    if (!info || !den) return;
    const id = denTransitionId(den.id);
    const matches = t => !!t && (t.targetMapId === cavernMapId || t.id === id);
    if (Array.isArray(info.transitions)) {
      for (let i = info.transitions.length - 1; i >= 0; i--) if (matches(info.transitions[i])) info.transitions.splice(i, 1);
      if (transition) info.transitions.push(transition);
    }
    const rings = (info.scene?.children || []).filter(o => o.userData?.mapEditorRef?.kind === 'spot' && o.userData.mapEditorRef.id === id); // Ring markers are direct zScene children.
    if (!transition) { for (const ring of rings) ring.visible = false; return; }
    let ring = rings[0];
    if (!ring && window.THREE && info.scene) {
      ring = new THREE.Mesh(
        new THREE.RingGeometry(0.22, 0.36, 24),
        new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })
      ); // Same look as buildZoneScene's markers, for a den whose scene was built while it was collapsed.
      window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(ring);
      ring.rotation.x = -Math.PI / 2;
      info.scene.add(ring);
    }
    if (!ring) return;
    const tile = info.grid?.[transition.row]?.[transition.col];
    const surfaceY = Number(deps.tileSurfaceYInArea?.(tile, zoneId));
    ring.position.set(transition.col + 0.5, Number.isFinite(surfaceY) ? surfaceY + 0.02 : ring.position.y, transition.row + 0.5);
    ring.userData.mapEditorRef = { mapId: zoneId, kind: 'spot', id, col: transition.col, row: transition.row };
    ring.visible = true;
  }

  // Cliff dens (js/den-cliff-placement.js) keep their entry inside the
  // footprint, under the arch: that column, entry tile to front row, stays
  // walkable ground instead of den rock.
  function denEntryColumnKeys(den) {
    const locale = den?.entranceTemplateId ? window.ZoneDenTotemFeatures?.denEntranceLocaleFor?.(den) : null; // A free-standing legacy den uses its original doorway even though it borrows the shared cave visual.
    const authored = window.DenCliffPlacement?.authoredWalkableTiles?.(den, locale); // Reopening a cave must not restore rock over its Locale Editor-cleared side columns.
    if (authored) return authored;
    const keys = new Set();
    const mouth = den?.mouthAnchor;
    const bottom = Number(den?.y) + Math.max(1, Number(den?.h) || 1);
    if (!mouth || !(Number(mouth.y) < bottom)) return keys;
    for (let row = Number(mouth.y); row < bottom; row++) for (let col = Math.max(Number(den.x), Number(mouth.x) - 1); col <= Math.min(Number(den.x) + Math.max(1, Number(den.w) || 1) - 1, Number(mouth.x) + 1); col++) keys.add(`${col},${row}`); // Center route and flanking columns match DenCliffPlacement.entryPath.
    return keys;
  }

  function setDenFootprintOverlay(layout, den, present) {
    if (!layout || !den) return;
    const tiles = layoutTileMap(layout); // Used to restore the old generated rock overlay or stamp it at the relocated site.
    const w = Math.max(1, Number(den.w) || 1);
    const h = Math.max(1, Number(den.h) || 1);
    const entryColumn = present ? denEntryColumnKeys(den) : new Set();
    for (let row = Number(den.y); row < Number(den.y) + h; row++) {
      for (let col = Number(den.x); col < Number(den.x) + w; col++) {
        const tile = tiles.get(`${col},${row}`);
        if (!tile) continue;
        if (present && entryColumn.has(`${col},${row}`)) {
          tile.type = 'grass';
          delete tile.generatedObjectId;
          delete tile.generatedObjectType;
          delete tile.incline;
          continue;
        }
        if (present) {
          tile.type = 'rock';
          tile.generatedObjectId = den.id;
          tile.generatedObjectType = 'animalDen';
        } else if (tile.generatedObjectType === 'animalDen' && (!tile.generatedObjectId || String(tile.generatedObjectId) === String(den.id))) {
          tile.type = 'grass';
          delete tile.generatedObjectId;
          delete tile.generatedObjectType;
        }
      }
    }
    window.HerdOffAreaSimulation?.invalidateTerrain?.(layout);
  }

  function rectsOverlap(a,b,margin=0) {
    return window.WildernessPlacementRules.rectsOverlap(a,b,margin);
  }

  function largestWalkableDenComponent(layout, tileMap) {
    const walkable = new Set(); // Runtime movement-equivalent terrain used to reject isolated relocation pockets without rebuilding generator navigation.
    for (const [key, tile] of tileMap) {
      if (!window.WildernessPlacementRules.denConnectivityAllowed(tile)) continue;
      walkable.add(key);
    }
    let largest = new Set();
    const unvisited = new Set(walkable);
    while (unvisited.size) {
      const first = unvisited.values().next().value;
      const component = new Set([first]);
      const queue = [first];
      unvisited.delete(first);
      for (let index = 0; index < queue.length; index++) {
        const [col, row] = queue[index].split(',').map(Number);
        for (const [dc, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
          const next = `${col + dc},${row + dr}`;
          if (!unvisited.has(next)) continue;
          unvisited.delete(next);
          component.add(next);
          queue.push(next);
        }
      }
      if (component.size > largest.size) largest = component;
    }
    return largest;
  }

  function runtimeDenRelocationBlockers(zoneId) {
    const blockers = []; // Runtime-only footprints are absent from the generator-owned layout arrays used by ordinary relocation validation.
    const add = (site, margin = 3) => {
      if (!site) return;
      const x = Number(site.x), y = Number(site.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      blockers.push({ x, y, w:Math.max(1, Number(site.w)||1), h:Math.max(1, Number(site.h)||1), margin });
    };
    for (const rec of (window.BanditCamps?.campInstances?.get?.(zoneId) || [])) add(rec?.instance?.site, 3);
    for (const site of (window.TribeCamps?.occupiedSites?.(zoneId) || window.PorakanekiCamps?.occupiedSites?.(zoneId) || [])) add(site, 3);
    const campfire = window.WildernessCampfire?.serialize?.();
    if (campfire?.mapId === zoneId) add({ x:Math.floor(Number(campfire.x)), y:Math.floor(Number(campfire.z)), w:1, h:1 }, 4);
    return blockers;
  }

  // Placement rules every relocated den obeys whatever its terrain: bounds,
  // a reachable approach tile, distance from its old site and the player, and
  // clearance from other caves, totems, locales, buildings, transitions and
  // runtime camps. `approach` is the walkable tile in front of the entrance.
  function denSiteClearOfNeighbors(zoneId, layout, reachableTiles, runtimeBlockers, den, x, y, w, h, approach, oldDen, activeZone) {
    const cols = Math.max(1, Number(layout?.cols) || 1);
    const rows = Math.max(1, Number(layout?.rows) || 1);
    if (x < 2 || y < 2 || x + w >= cols - 2 || approach.y >= rows - 2) return false;
    if (reachableTiles?.size && !reachableTiles.has(`${approach.x},${approach.y}`)) return false; // Replacement mouths must stay on the zone's main traversable terrain network.
    if (Math.hypot(x - Number(oldDen.x), y - Number(oldDen.y)) < DEN_RELOCATION_MIN_DISTANCE_TILES) return false;
    if (activeZone && deps.player && Math.hypot((x + w * .5) - deps.player.x / deps.TILE, (y + h * .5) - deps.player.y / deps.TILE) < DEN_RELOCATION_PLAYER_CLEARANCE_TILES) return false;
    const candidate = { x, y, w, h: h + 1 };
    const cliffRoutes = window.CliffRouteNetwork; // A relocated cave must also clear the existing climbable cliff mesh.
    if (cliffRoutes?.overlapsClimb(cliffRoutes.forArea(zoneId), { x: x - 0.75, y: y - 0.75, w: w + 1.5, h: h + 2.5 })) return false;
    for (const other of (layout.caveAnchors || layout.dens || [])) { // caveAnchors: every cave (js/cave-site-system.js), not just the animal dens this tick sees.
      if (!other || String(other.id) === String(den.id)) continue;
      if (rectsOverlap(candidate, { x:Number(other.x), y:Number(other.y), w:Math.max(1,Number(other.w)||1), h:Math.max(1,Number(other.h)||1)+1 }, 4)) return false;
    }
    for (const totem of (layout.rootTotems || [])) {
      if (Math.hypot((x + w * .5) - Number(totem.x), (y + h * .5) - Number(totem.y)) < 12) return false;
    }
    for (const locale of (layout.localeInstances || [])) {
      if (rectsOverlap(candidate, { x:Number(locale.x)||0, y:Number(locale.y)||0, w:Math.max(1,Number(locale.w)||1), h:Math.max(1,Number(locale.h)||1) }, 3)) return false;
    }
    for (const building of (layout.buildings || [])) {
      const bx = Number(building.gridX ?? building.col ?? building.x);
      const by = Number(building.gridZ ?? building.row ?? building.y);
      if (!Number.isFinite(bx) || !Number.isFinite(by)) continue;
      if (rectsOverlap(candidate, { x:bx, y:by, w:Math.max(1,Number(building.footprintW ?? building.w)||1), h:Math.max(1,Number(building.footprintD ?? building.h)||1) }, 3)) return false;
    }
    for (const transition of (layout.transitions || [])) {
      if (transition?.targetMapId === denCavernMapId(zoneId, den.id)) continue;
      const tx = Number(transition?.col), ty = Number(transition?.row);
      if (Number.isFinite(tx) && Number.isFinite(ty) && tx >= x - 2 && tx <= x + w + 2 && ty >= y - 2 && ty <= approach.y + 2) return false;
    }
    for (const blocker of (runtimeBlockers || [])) {
      if (rectsOverlap(candidate, blocker, Math.max(0, Number(blocker.margin)||0))) return false;
    }
    return true;
  }

  function denCandidateIsSafe(zoneId, layout, tileMap, reachableTiles, runtimeBlockers, den, x, y, oldDen, activeZone) {
    const w = Math.max(1, Number(den.w) || 1);
    const h = Math.max(1, Number(den.h) || 1);
    const mouth = { x: x + Math.floor(w / 2), y: y + h };
    if (!denSiteClearOfNeighbors(zoneId, layout, reachableTiles, runtimeBlockers, den, x, y, w, h, mouth, oldDen, activeZone)) return false;

    const tiles = tileMap; // Reused for every candidate in one relocation search; rebuilding the full-zone lookup hundreds of times caused avoidable hitches.
    let minElev = Infinity, maxElev = -Infinity;
    const cells = [];
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) cells.push({ col, row });
    cells.push({ col: mouth.x, row: mouth.y });
    for (const cell of cells) {
      const tile = tiles.get(`${cell.col},${cell.row}`);
      if (!window.WildernessPlacementRules.runtimeDenTerrainAllowed(tile)) return false;
      const elev = Number(tile.elevTier ?? tile.elevation ?? tile.height ?? 0);
      minElev = Math.min(minElev, elev);
      maxElev = Math.max(maxElev, elev);
    }
    return maxElev - minElev <= 1;
  }

  // Source-scale view of the zone's density-scaled layout tiles, so the
  // den-entrance templates' cliff rules (js/den-cliff-placement.js, written
  // for the generator's source grid) can judge relocation sites. Each
  // scale x scale block of final tiles becomes one source tile.
  // The merge folds a plateau's edge ring down to the lower tier as incline
  // tiles; read them back as the plateau they belong to (the highest
  // neighbouring tier, at least one step above the fold).
  function inclinePlateauTier(tileMap, t) {
    const base = Number(t.elevTier ?? t.elevation ?? 0) || 0;
    let best = base + 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const n = tileMap.get(`${t.c + dx},${t.r + dy}`);
      if (n && !n.incline) best = Math.max(best, Number(n.elevTier ?? n.elevation ?? 0) || 0);
    }
    return best;
  }

  function sourceScaleTileView(tileMap, scale) {
    const cache = new Map();
    return (sx, sy) => {
      const key = `${sx},${sy}`;
      if (cache.has(key)) return cache.get(key);
      const tiers = new Set();
      const tile = { x: sx, y: sy, elevation: 0 };
      let present = 0;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        const t = tileMap.get(`${sx * scale + dx},${sy * scale + dy}`);
        if (!t) continue;
        present++;
        const type = String(t.type || '').toLowerCase();
        tiers.add(t.incline ? inclinePlateauTier(tileMap, t) : (Number(t.elevTier ?? t.elevation ?? 0) || 0));
        if (t.water || t.waterfall || type === 'river' || type === 'stream' || type === 'water') tile.water = true;
        if (t.ramp || type === 'ramp') tile.ramp = true;
        // Merged layout tiles mark generated rocks (dens, ore, boulders,
        // statues, totems) with rockKind; runtime den overlays add a
        // generatedObjectId. Any other unwalkable ground is a cliff face.
        if (t.generatedObjectId || t.rockKind || t.boulderId || t._banditTentCollisionId || type === 'shrub') tile.occupiedBy = t.generatedObjectId || t.rockKind || 'blocked';
        else if (type === 'rock' || t.incline) tile.cliffSkirt = true;
        if (t.borderEscarpment || t.mapBoundary) tile.borderEscarpment = true;
        if (t.distantBoundaryLandscape) tile.distantBoundaryLandscape = true;
      }
      // Highest tier in the block: a source cliff-top block can be mostly
      // folded ring.
      const best = Math.max(...tiers.keys());
      const result = present === scale * scale ? { ...tile, elevation: best } : null;
      cache.set(key, result);
      return result;
    };
  }

  // Cliff-backed dens relocate into another cliff with the same den-entrance
  // template (same footprint, so the cave mesh and collision stay valid).
  function findCliffDenRelocationSite(zoneId, den, oldDen, layout, tileMap, reachableTiles, runtimeBlockers, activeZone) {
    const api = window.DenCliffPlacement;
    const template = den?.cliffBacked ? window.ZoneDenTotemFeatures?.denEntranceLocaleFor?.(den) : null;
    const compiled = template && api?.compileTemplate?.(template);
    if (!compiled) return null;
    const w = Math.max(1, Number(den.w) || 1), h = Math.max(1, Number(den.h) || 1);
    const scale = Math.round(w / compiled.w);
    if (scale < 1 || compiled.w * scale !== w || compiled.h * scale !== h) return null;
    const cols = Math.floor((Number(layout.cols) || 0) / scale), rows = Math.floor((Number(layout.rows) || 0) / scale);
    const sites = api.findSites([compiled], sourceScaleTileView(tileMap, scale), cols, rows);
    for (let i = sites.length - 1; i > 0; i--) { const j = Math.floor(deps.rnd() * (i + 1)); [sites[i], sites[j]] = [sites[j], sites[i]]; }
    for (const site of sites) {
      const x = site.x * scale, y = site.y * scale;
      const entryInside = site.mouth.y < site.y + compiled.h;
      const mouthAnchor = { x: site.mouth.x * scale, y: Math.max(y, site.mouth.y * scale - (entryInside ? compiled.entryInsetTiles || 0 : 0)) };
      const approachAnchor = entryInside ? { x: mouthAnchor.x, y: y + h } : { ...mouthAnchor };
      if (!denSiteClearOfNeighbors(zoneId, layout, reachableTiles, runtimeBlockers, den, x, y, w, h, approachAnchor, oldDen, activeZone)) continue;
      return { x, y, mouthAnchor, approachAnchor: entryInside ? approachAnchor : null, cliff: true };
    }
    return null;
  }

  function findDenRelocationSite(zoneId, den, oldDen) {
    const layout = deps.zoneLayouts.get(zoneId);
    if (!layout) return null;
    const w = Math.max(1, Number(den.w) || 1);
    const h = Math.max(1, Number(den.h) || 1);
    const maxX = Math.max(2, Number(layout.cols) - w - 3);
    const maxY = Math.max(2, Number(layout.rows) - h - 4);
    const activeZone = deps.getCurrentArea() === zoneId ? zoneId : null;
    const tileMap = layoutTileMap(layout); // Shared by random sampling and fallback scanning for this single relocation attempt.
    const reachableTiles = largestWalkableDenComponent(layout, tileMap); // Computed once; prevents a locally-flat but cliff-isolated grass pocket from becoming a new den site.
    const runtimeBlockers = runtimeDenRelocationBlockers(zoneId); // Snapshots active camps/campfire once so candidate tests stay cheap and internally consistent.
    const cliffSite = findCliffDenRelocationSite(zoneId, den, oldDen, layout, tileMap, reachableTiles, runtimeBlockers, activeZone); // Cliff dens move to another cliff first; open ground is the fallback.
    if (cliffSite) return cliffSite;
    for (let attempt = 0; attempt < 700; attempt++) {
      const x = 2 + Math.floor(deps.rnd() * Math.max(1, maxX - 1));
      const y = 2 + Math.floor(deps.rnd() * Math.max(1, maxY - 1));
      if (denCandidateIsSafe(zoneId, layout, tileMap, reachableTiles, runtimeBlockers, den, x, y, oldDen, activeZone)) return { x, y, mouthAnchor:{ x:x + Math.floor(w / 2), y:y + h } };
    }
    const start = Math.floor(deps.rnd() * Math.max(1, (maxX - 1) * (maxY - 1))); // Used to vary the deterministic fallback scan instead of always biasing the northwest.
    const width = Math.max(1, maxX - 1);
    const total = width * Math.max(1, maxY - 1);
    for (let offset = 0; offset < total; offset++) {
      const linear = (start + offset) % total;
      const x = 2 + (linear % width);
      const y = 2 + Math.floor(linear / width);
      if (denCandidateIsSafe(zoneId, layout, tileMap, reachableTiles, runtimeBlockers, den, x, y, oldDen, activeZone)) return { x, y, mouthAnchor:{ x:x + Math.floor(w / 2), y:y + h } };
    }
    return null;
  }

  function syncDenVisual(zoneId, den) {
    const scene = deps.zoneScenes?.get(zoneId)?.scene;
    const layout = deps.zoneLayouts.get(zoneId);
    if (!scene || !layout) return false;
    return !!window.ZoneDenTotemFeatures?.syncAnimalDenVisual?.(scene, layoutGrid(layout), den, zoneId);
  }

  function rebuildDenTerrainChunks(zoneId, oldDen, den) {
    const chunks = window.WildernessChunks;
    if (typeof chunks?.rebuildZoneTiles === 'function') {
      const tiles = []; // Union the entire old and new edited footprints, not just their centers.
      for (const site of [oldDen, den]) {
        if (!site) continue;
        const x = Number(site.x), y = Number(site.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const w = Math.max(1, Number(site.w)||1), h = Math.max(1, Number(site.h)||1);
        for (let row = y; row < y+h; row++) for (let col = x; col < x+w; col++) tiles.push({ col, row });
      }
      chunks.rebuildZoneTiles(zoneId, tiles, 'den-relocation');
      return;
    }
    // Compatibility with older cached streaming modules.
    const rebuild = chunks?.rebuildZone;
    if (typeof rebuild !== 'function') return;
    if (oldDen) rebuild(zoneId, Number(oldDen.x) + (Number(oldDen.w)||1) * .5, Number(oldDen.y) + (Number(oldDen.h)||1) * .5);
    if (den) rebuild(zoneId, Number(den.x) + (Number(den.w)||1) * .5, Number(den.y) + (Number(den.h)||1) * .5);
  }

  function resetDenPopulationCaches(zoneId, denId, cavernMapId) {
    const key = denKeyFor(zoneId, { id: denId });
    regional?.forgetGroup(zoneId,key);regionalLayouts.delete(zoneId); // Relocated den is a genuinely new family.
    denEverSpawned.delete(key);
    pendingDenRespawn.delete(key);
    denLastKnownAlive.delete(key);
    for (const genotypeKey of [..._denGenotypes.keys()]) if (genotypeKey.startsWith(cavernMapId + '|')) _denGenotypes.delete(genotypeKey);
    deps.denNests.delete(cavernMapId);
    deps.buildingScenes.delete(cavernMapId);
  }

  function purgeClearedDenCavernResidents(cavernMapId, denKey) {
    let removed = 0; // Reported in the mobile-readable wildlife log so stale interior populations are diagnosable without devtools.
    for (const creature of new Set([...deps.hostileObjects, ...(deps.corpseObjects || [])])) {
      if (!creature || (creature.areaId !== cavernMapId && creature.denKey !== denKey)) continue;
      deps.hostileObjects.delete(creature);
      deps.corpseObjects?.delete?.(creature);
      if (deps.despawnCreature) deps.despawnCreature(creature);
      else { creature.avatarRef?.group?.parent?.remove?.(creature.avatarRef.group); creature.avatarRef?.dispose?.(); }
      removed++;
    }
    if (removed) window.__farmLog?.(`[den-turnover] purged ${removed} stale cavern resident(s) for ${denKey} before discarding the cleared interior.`, 'wildlife');
    return removed;
  }

  function relocateDenRecord(record) {
    if (!record || record.stage !== 'ready' || caveZoneOccupied(record.zoneId)) return false;
    const layout = deps.zoneLayouts.get(record.zoneId);
    const den = (layout?.caveAnchors || layout?.dens)?.find(candidate => String(candidate.id) === String(record.denId));
    if (!layout || !den) return false;
    const oldDen = {
      id:den.id, x:Number(den.x), y:Number(den.y),
      w:Math.max(1,Number(den.w)||1), h:Math.max(1,Number(den.h)||1),
      mouthAnchor: den.mouthAnchor ? { ...den.mouthAnchor } : null,
    }; // Used to restore the old rock overlay and selectively rebuild the old streamed terrain chunk.
    const site = findDenRelocationSite(record.zoneId, den, oldDen);
    if (!site) {
      window.__farmLog?.(`[den-turnover] no safe relocation site found for ${record.denKey}; will retry when ecology ticks again.`, 'warn');
      return false;
    }
    record.collapsedName = record.name; // Retain the expired name for the next day review after the slot is reused.
    record.collapseReportPending = true;
    window.BanditCamps?.forgetDenPerception?.(record.denKey);
    purgeClearedDenCavernResidents(record.cavernMapId, record.denKey);
    window.CaveSiteSystem?.resetCave?.(record.cavernMapId);
    setDenFootprintOverlay(layout, oldDen, false);
    den.x = site.x; den.y = site.y; den.mouthAnchor = site.mouthAnchor;
    if (site.approachAnchor) den.approachAnchor = { ...site.approachAnchor };
    else delete den.approachAnchor; // Open-ground site: the mouth tile itself is the approach.
    den.collapsed = false; den.turnoverStage = 'active';
    delete den._collapseEscapeVisual;
    delete den._collapsePresentationPending;
    setDenFootprintOverlay(layout, den, true);
    const cavernMapId = denCavernMapId(record.zoneId, den.id);
    syncSceneDenTransition(record.zoneId, den, cavernMapId, ensureDenTransition(layout, den, cavernMapId, record.transition));
    resetDenPopulationCaches(record.zoneId, den.id, cavernMapId);
    record.stage = 'active';
    record.daysRemaining = null;
    record.motherDefeated = false;
    record.clutch = null;
    record.name = null;
    record.enteredCivilDay = null;
    record.firstMidnight = null;
    record.collapseMidnight = null;
    record.generation = Math.max(0, Number(record.generation)||0) + 1;
    record.genotypes = {};
    delete record.wildlifeTier; // A relocated bloodline rolls its own danger at the next generation.
    delete record.collapseEscapeVisual; // Removes legacy collapse presentation metadata from migrated saves.
    record.x = Number(den.x); record.y = Number(den.y);
    record.mouthAnchor = { ...den.mouthAnchor };
    record.approachAnchor = den.approachAnchor ? { ...den.approachAnchor } : null;
    delete den.caveSite; // Relocated contents/profile are rerolled from the new anchor instead of keeping stale loot ownership.
    window.CaveSiteSystem?.applyWorkspaceProfiles?.(record.zoneId, { dens:layout.caveAnchors || layout.dens });
    syncDenVisual(record.zoneId, den);
    rebuildDenTerrainChunks(record.zoneId, oldDen, den);
    persistDenTurnover();
    window.__farmLog?.(`[den-turnover] relocated ${record.denKey} generation=${record.generation} from (${oldDen.x},${oldDen.y}) to (${den.x},${den.y}).`, 'wildlife');
    return true;
  }

  function processDueCaves() {
    ensureDenTurnoverLoaded();
    for (const record of denTurnoverByKey.values()) {
      if (record.stage === 'ready') relocateDenRecord(record); // The relocation owner checks whole-zone occupancy before changing anything.
    }
  }

  function caveReviewStatuses(midnight = null) {
    ensureDenTurnoverLoaded();
    return [...denTurnoverByKey.values()].flatMap(record => {
      if (midnight != null && record.reviewMidnight === midnight) return [record.reviewText];
      if (record.collapseReportPending && record.collapsedName) return [`${record.collapsedName} has collapsed`];
      if (record.enteredCivilDay == null) return [];
      return [record.stage === 'ready' ? `${record.name} is about to collapse` : `${record.name} will collapse in ${record.daysRemaining} days`];
    });
  }

  function advanceCaveMidnight(midnight) {
    ensureDenTurnoverLoaded();
    const ordinal = Math.floor(Number(midnight)); // Civil midnight ordinal supplied by the shared day-review clock for natural and sleep/wait passage.
    if (!Number.isFinite(ordinal)) return [];
    if(deps.herdMigrationEnabled&&window.HerdMigration)window.HerdMigration.sync(currentDenTurnoverIdentity().key,ordinal);
    else rotateRoamingHerdsAtMidnight(ordinal); // Daily herd species reroll is driven by real civil midnight, not the 06:00 den replenishment gate.
    for (const record of denTurnoverByKey.values()) {
      if (record.reviewMidnight === ordinal) continue; // Repeated gate calls and reloads cannot charge another day.
      if (record.enteredCivilDay != null && ordinal >= record.firstMidnight) {
        record.daysRemaining = Math.max(0, record.collapseMidnight - ordinal);
        if (record.daysRemaining === 0) record.stage = 'ready';
      }
    }
    processDueCaves();
    for (const record of denTurnoverByKey.values()) {
      if (record.reviewMidnight === ordinal) continue;
      const text = record.collapseReportPending && record.collapsedName ? `${record.collapsedName} has collapsed`
        : record.enteredCivilDay != null ? (record.stage === 'ready' ? `${record.name} is about to collapse` : `${record.name} will collapse in ${record.daysRemaining} days`) : null; // One stable row per entered cave for this review, even after relocation clears its timer.
      if (!text) continue;
      record.reviewMidnight = ordinal;
      record.reviewText = text;
      record.collapseReportPending = false;
    }
    persistDenTurnover();
    return caveReviewStatuses(ordinal);
  }

  function reapplyPersistedDenTurnover(zoneId) {
    ensureDenTurnoverLoaded();
    const layout = deps.zoneLayouts.get(zoneId);
    const anchors = layout?.caveAnchors || layout?.dens; // Restore every cave even while wildlife temporarily filters non-animal anchors.
    if (!anchors?.length) return;
    const discoveries = window.WildernessMap?.getDiscoveredThreats?.() || {}; // Surviving entered-cave records repair missing/stale markers once per zone restore.
    for (const record of denTurnoverByKey.values()) {
      if (record.zoneId !== zoneId) continue;
      const den = anchors.find(candidate => String(candidate.id) === String(record.denId));
      if (!den) continue;
      const generatedDen = { id:den.id, x:Number(den.x), y:Number(den.y), w:Math.max(1,Number(den.w)||1), h:Math.max(1,Number(den.h)||1), mouthAnchor:den.mouthAnchor ? {...den.mouthAnchor}:null }; // Used to remove the same-year generator's original den overlay before restoring saved relocation coordinates.
      if (Number.isFinite(Number(record.x)) && Number.isFinite(Number(record.y)) && (Number(record.x) !== generatedDen.x || Number(record.y) !== generatedDen.y)) {
        setDenFootprintOverlay(layout, generatedDen, false);
        den.x = Number(record.x); den.y = Number(record.y);
        delete den.caveSite; // Saved relocation coordinates also determine the regenerated contents signature.
        den.mouthAnchor = record.mouthAnchor ? { ...record.mouthAnchor } : { x:den.x + Math.floor((Number(den.w)||1)/2), y:den.y + (Number(den.h)||1) };
        if (record.approachAnchor) den.approachAnchor = { ...record.approachAnchor };
        else delete den.approachAnchor;
        setDenFootprintOverlay(layout, den, true);
      }
      const cavernMapId = denCavernMapId(zoneId, den.id);
      den.collapsed = false;
      den.turnoverStage = record.motherDefeated ? 'cleared' : 'active';
      delete den._collapsePresentationPending;
      delete den._collapseEscapeVisual;
      syncSceneDenTransition(zoneId, den, cavernMapId, ensureDenTransition(layout, den, cavernMapId, record.transition));
      syncDenVisual(zoneId, den);
      if (record.enteredCivilDay != null && record.name) {
        const discoveryKey = `den:${record.denKey}`; // Matches physical-entry and companion-perception marker identities.
        const col = Number(den.mouthAnchor?.x ?? den.x) + 0.5; // Recovered marker uses the restored entrance, including relocations.
        const row = Number(den.mouthAnchor?.y ?? den.y) + 0.5; // Map coordinates share the entrance's tile-center convention.
        const marker = discoveries[discoveryKey]; // Existing marker avoids redundant metadata writes on repeated restore.
        if (!marker || marker.kind !== 'den' || marker.zoneId !== zoneId || marker.col !== col || marker.row !== row || marker.label !== record.name) {
          window.WildernessMap?.rememberDiscoveredThreat?.(discoveryKey, { kind:'den', zoneId, denKey:record.denKey, col, row, label:record.name });
        }
      }
    }
  }

  function markDenSurvivorsAsPrey(cavernMapId, denKey, mother) {
    let changed = 0; // Count of valid residents converted into ordinary passive wildlife.
    let discardedInvalid = 0; // Count of malformed stale entities removed instead of allowing an "undefined" creature into exterior AI.
    for (const survivor of [...deps.hostileObjects]) {
      if (!survivor || survivor === mother || survivor.health <= 0 || survivor.isDenMother) continue;
      if (survivor.areaId !== cavernMapId && survivor.denKey !== denKey) continue;
      const baseDef = deps.CREATURE_DB?.[survivor.creatureKey]; // Canonical species definition used to repair incomplete per-instance overlays before displacement.
      if (!survivor.creatureKey || !baseDef) {
        deps.hostileObjects.delete(survivor);
        if (deps.despawnCreature) deps.despawnCreature(survivor);
        else { survivor.avatarRef?.group?.parent?.remove?.(survivor.avatarRef.group); survivor.avatarRef?.dispose?.(); }
        discardedInvalid++;
        continue;
      }
      const liveDef = survivor.def && typeof survivor.def === 'object' ? survivor.def : {}; // Preserves legitimate per-instance tuning while restoring any missing canonical fields.
      survivor.def = {
        ...baseDef,
        ...liveDef,
        label: liveDef.label || baseDef.label || survivor.creatureKey,
        hostile:false,
        diet:'herbivore',
        behaviorType:'passive',
      };
      const genotypeFamily = denGenotypeFamily(survivor.creatureKey); // Used to guarantee displaced residents retain a drawable family genotype.
      if (!survivor.genotype && genotypeFamily) survivor.genotype = getOrMakeDenGenotype(cavernMapId, genotypeFamily);
      survivor.denTurnoverOriginKey = denKey;
      survivor.denKey = null;
      survivor.denEntranceX = null;
      survivor.denEntranceY = null;
      survivor.wildlifeRole = 'prey';
      survivor.denDisplacedPrey = true;
      survivor.state = 'idle';
      survivor.homeX = Number.isFinite(Number(survivor.x)) ? Number(survivor.x) : 0;
      survivor.homeY = Number.isFinite(Number(survivor.y)) ? Number(survivor.y) : 0;
      survivor.wanderTarget = null;
      survivor.patrolPoints = null;
      survivor.patrolIndex = 0;
      survivor.targetCreature = null;
      survivor.targetPlayer = null;
      survivor._territorialBehavior = null;
      survivor._animalSleeping = false;
      survivor._denHidden = false;
      survivor.scaleY = 1;
      if (survivor.avatarRef?.group) survivor.avatarRef.group.visible = true;
      survivor._fleeCooldownUntil = Infinity;
      changed++;
    }
    if (discardedInvalid) window.__farmLog?.(`[den-turnover] discarded ${discardedInvalid} malformed survivor(s) for ${denKey}; invalid creature identity cannot enter displaced-prey AI.`, 'wildlife');
    return changed;
  }

  function onDenMotherDeath(mother) {
    if (!mother?.isDenMother || processedDenMotherDeaths.has(mother)) return false;
    const cavernMapId = String(mother.areaId || '');
    const zoneId = _denCavernZoneOf.get(cavernMapId);
    const denId = _denCavernDenIdOf.get(cavernMapId);
    if (!zoneId || denId == null) return false; // Nestmothers/story-cave bosses are not ordinary relocatable dens.
    processedDenMotherDeaths.add(mother);
    ensureDenTurnoverLoaded();
    const key = denKeyFor(zoneId, { id: denId });
    const record = ensureActiveDenTurnoverRecord(cavernMapId, { persist:false }); // Killing a mother never arms/restarts the cave's discovery timer.
    if (!record) return false;
    const displaced = markDenSurvivorsAsPrey(cavernMapId, key, mother);
    record.motherDefeated = true;
    const nest = deps.denNests.get(cavernMapId); // Remaining eggs/babies remain collectible after leaving and re-entering.
    if (nest) updateDenClutchState(cavernMapId, nest);
    const den = (deps.zoneLayouts.get(zoneId)?.caveAnchors || deps.zoneLayouts.get(zoneId)?.dens)?.find(candidate => String(candidate.id) === String(denId));
    if (den) den.turnoverStage = 'cleared';
    regional?.forgetGroup(zoneId,key);regionalLayouts.delete(zoneId);
    persistDenTurnover();
    deps.showZoneBanner?.('DEN CLEARED');
    deps.showToast('The Den-Mother is dead. The cave remains open until its scheduled collapse.', false);
    window.__farmLog?.(`[den-turnover] mother defeated ${key}; displacedSurvivors=${displaced}; discovery deadline unchanged.`, 'wildlife');
    return true;
  }

  function installDenTurnoverDeathHook() {
    if (creatureDeathHookInstalled || !window.CreatureDeath?.begin) return;
    creatureDeathHookInstalled = true;
    const originalBegin = window.CreatureDeath.begin.bind(window.CreatureDeath); // Used so ordinary corpse/death handling remains authoritative before turnover side effects run.
    window.CreatureDeath.begin = function denTurnoverDeathBegin(creature, ...args) {
      const result = originalBegin(creature, ...args);
      if (creature?.isDenMother) onDenMotherDeath(creature);
      return result;
    };
    if (typeof window.CreatureDeath.recover === 'function') {
      const originalRecover = window.CreatureDeath.recover.bind(window.CreatureDeath); // Used to catch direct death recovery paths without double-processing normal begin calls.
      window.CreatureDeath.recover = function denTurnoverDeathRecover(creature, ...args) {
        const result = originalRecover(creature, ...args);
        if (creature?.isDenMother) onDenMotherDeath(creature);
        return result;
      };
    }
  }

  function denTurnoverDebug(zoneId = null) {
    ensureDenTurnoverLoaded();
    return [...denTurnoverByKey.values()]
      .filter(record => !zoneId || record.zoneId === zoneId)
      .map(record => ({
        denKey:record.denKey, zoneId:record.zoneId, denId:record.denId,
        stage:record.stage, daysRemaining:record.daysRemaining,
        generation:Number(record.generation)||0, wildlifeTier:record.wildlifeTier ?? null, x:record.x, y:record.y,
        name:record.name || 'Unexplored cave', entered:record.enteredCivilDay != null, motherDefeated:!!record.motherDefeated, collapseMidnight:record.collapseMidnight ?? null, queued:record.stage === 'ready', protected:caveZoneOccupied(record.zoneId), latestChange:'Cave timers begin at the first midnight after entry; collapse and relocation wait until the entire wilderness zone is unoccupied.',
      }));
  }
  function roamingHerdKeyFor(zoneId, index) { return `${zoneId}:roaming-herd:${index}`; } // Stable per-zone slot, independent of cave/den ids.
  // cavernMapId -> the zone it belongs to — zoneId/denId can't be
  // reliably parsed back out of "map_i_den_<zoneId>_<denId>" (both
  // halves can themselves contain underscores), so this side table is
  // populated wherever a cavern id is minted (denCavernMapId) instead.
  // Used by game.js's teleportToRandomDen to work from inside a den too.
  const _denCavernZoneOf = new Map();
  // Sibling to _denCavernZoneOf, same reasoning — recovers the other half
  // (denId) a cavernMapId's own string can't be reliably split back into,
  // needed by denKeyForCavern to reconstruct the exact denKeyFor(zoneId, den)
  // key the exterior pack (spawnPackAtDen/isDenPackAlive) is tracked under.
  const _denCavernDenIdOf = new Map();
  // Same id shape game.js's performTothalShift's denTransitions and
  // synthesizeCavernMapData both already use for the den's cavern —
  // reused as the shared lookup key so a den's exterior pack, its
  // Den-Mother, and its nest rewards all resolve the same genotype
  // without needing to parse zoneId/denId back out of the mapId string.
  function denCavernMapId(zoneId, denId) {
    const id = `map_i_den_${zoneId}_${denId}`;
    _denCavernZoneOf.set(id, zoneId);
    _denCavernDenIdOf.set(id, denId);
    return id;
  }
  // The exterior-pack denKey (denKeyFor's zoneId:denId shape) a den's
  // cavern mapId belongs to — lets game.js's interior creatureSpawns check
  // isDenPackAlive for the SAME den its exterior pack is tracked under,
  // without either side needing to know the other's id shape. Null until
  // this den's cavernMapId has actually been minted at least once (see
  // denCavernMapId's callers — game.js's denTransitions setup runs for
  // every den in a zone as soon as that zone builds, well before a player
  // could ever reach this den's interior).
  function denKeyForCavern(cavernMapId) {
    const zoneId = _denCavernZoneOf.get(cavernMapId);
    const denId = _denCavernDenIdOf.get(cavernMapId);
    return (zoneId != null && denId != null) ? denKeyFor(zoneId, { id: denId }) : null;
  }
  // Which shared-genotype "family" a CREATURE_DB key rolls/renders as —
  // gar-wolf/gar-wolf-alpha/gar-wolf-den-mother all share one gar-wolf-
  // shaped genotype (base+pattern layers), uumkaoii-wild/uumkaoii-wild-
  // den-mother share a uumkaoii-shaped one (fur+plates). Derived from
  // window.CreatureGenetics.SPECIES_ALIAS + CreatureGeneticsRender.SPECIES
  // — the exact same "which real species does this variant's genotype
  // render against" resolution game.js's updateCreatureAnimFrame/
  // spawnDevArenaCreature already do — rather than a second, separate
  // hardcoded name-prefix check that has to be kept in sync by hand and
  // silently doesn't recognize any future species until someone
  // remembers to add its prefix here too. Returns null for any species
  // with no gene system.
  function denGenotypeFamily(kind) {
    const resolved = window.CreatureGenetics.SPECIES_ALIAS[kind] || kind;
    return window.CreatureGeneticsRender?.SPECIES?.[resolved] ? resolved : null;
  }
  // (cavernMapId, family) -> shared genotype — one roll per den PER
  // FAMILY, reused by every same-family pack member, the Den-Mother, and
  // any eggs/babies taken from its nest, using the exact same odds as a
  // farm-bought crate (see makeDefaultGenotype). Keyed by family, not
  // just cavernMapId: a den's exterior population (predator pack vs.
  // herbivore herd, re-rolled each cycle) and its Den-Mother species
  // (pickDenMotherKind, a separate deterministic-per-den roll, game.js)
  // are chosen independently, so the SAME den can have a gar-wolf-family
  // occupant and a uumkaoii-family occupant at once — sharing one plain
  // cavernMapId key would mean whichever family asked first clobbers the
  // cache with its own shape, and the other family's genotype reads
  // would silently come back with none of the fields it expects.
  const _denGenotypes = new Map(); // key: `${cavernMapId}|${family}`
  window.HobunjiCacheAudit?.register('WildlifeSpawn.denGenotypes', () => _denGenotypes.size);
  function getOrMakeDenGenotype(cavernMapId, family) {
    const key = `${cavernMapId}|${family}`;
    if (!_denGenotypes.has(key)) {
      const turnover = turnoverRecordForCavern(cavernMapId) || ensureActiveDenTurnoverRecord(cavernMapId, { persist: false }); // Generation zero and every relocated generation persist the same way across reloads; the single write below covers a newly created record.
      const persisted = turnover?.genotypes?.[family] || null;
      const genotype = persisted ? JSON.parse(JSON.stringify(persisted)) : window.CreatureGenetics.makeDefaultGenotype(family);
      _denGenotypes.set(key, genotype);
      if (turnover && !persisted) {
        turnover.genotypes = turnover.genotypes || {};
        turnover.genotypes[family] = JSON.parse(JSON.stringify(genotype));
        persistDenTurnover();
      }
      window.__farmLog?.(`[genotype] ${persisted ? 'restored' : 'rolled new'} ${family} family genotype for den ${cavernMapId} (cache size now ${_denGenotypes.size})`, 'wildlife');
    } else {
      window.__farmLog?.(`[genotype] reused cached ${family} family genotype for den ${cavernMapId}`, 'wildlife');
    }
    return _denGenotypes.get(key);
  }

  function wildlifeTierAt(zoneId, x, y, kind, genotype, random) {
    const layout = deps?.zoneLayouts?.get?.(zoneId), zdef = deps?.EXTERIOR_ZONES?.[zoneId];
    const entryX = layout?.toTownExit?.col ?? zdef?.entryCol;
    const entryY = layout?.toTownExit?.row ?? zdef?.entryRow;
    const geographicTier = Number.isFinite(entryX) && Number.isFinite(entryY) && Number.isFinite(x) && Number.isFinite(y)
      ? Math.floor(Math.hypot(x - entryX, y - entryY) / 12) : 0; // Same distance step as bandit camps.
    return window.EnemyTierProgression?.wildlifeTier?.(kind, genotype, geographicTier, random) ?? 0;
  }
  function getOrMakeDenDangerTier(cavernMapId, kind, genotype, zoneId, x, y) {
    const record = turnoverRecordForCavern(cavernMapId) || ensureActiveDenTurnoverRecord(cavernMapId, { persist: false });
    if (Number.isInteger(record?.wildlifeTier)) return window.EnemyTierProgression?.clampTier?.(record.wildlifeTier) ?? record.wildlifeTier;
    const rng = window.WildernessMapGenerator?.makeRng?.(cavernMapId + '|danger|' + (record?.generation || 0)) || deps.rnd;
    const resolvedZone = record?.zoneId ?? zoneId ?? _denCavernZoneOf.get(cavernMapId); // Interior-first entry still uses its exterior distance.
    const denId = _denCavernDenIdOf.get(cavernMapId);
    const layout = deps?.zoneLayouts?.get?.(resolvedZone);
    const site = record || (layout?.caveAnchors || layout?.dens)?.find(d => String(d.id) === String(denId));
    const siteX = site ? Number(site.x) + (Number(site.w) || 1) * .5 : x;
    const siteY = site ? Number(site.y) + (Number(site.h) || 1) * .5 : y;
    const tier = wildlifeTierAt(resolvedZone, siteX, siteY, kind, genotype, rng);
    if (record) {
      record.wildlifeTier = tier; // Stored alongside family genotype; exterior and interior share one immutable level.
      persistDenTurnover();
    }
    return tier;
  }

  // Forgets all pack/respawn bookkeeping for a zone whose terrain (and
  // therefore den ids) just got regenerated (see game.js's
  // performTothalShift) — otherwise stale keys from the previous
  // layout's dens would linger forever and any of this zone's dens that
  // happen to reuse an id could resume mid-"waiting for next day"
  // instead of seeding fresh.
  function forgetZoneDenState(zoneId) {
    const prefix = `${zoneId}:`;
    for (const key of denEverSpawned) if (key.startsWith(prefix)) denEverSpawned.delete(key);
    for (const key of pendingDenRespawn) if (key.startsWith(prefix)) pendingDenRespawn.delete(key);
    for (const key of [...denLastKnownAlive.keys()]) if (key.startsWith(prefix)) denLastKnownAlive.delete(key);
    _denSpeciesAllocationCache.delete(zoneId);
    // Terrain regen also reshuffles which tiles have a shadewood tree with a
    // climbable branch — old nest-tree bookkeeping keyed by col,row would
    // otherwise wrongly apply to whatever unrelated tree ends up there now.
    for (const key of nestTreeEverSpawned) if (key.startsWith(prefix)) nestTreeEverSpawned.delete(key);
    for (const key of pendingNestTreeRespawn) if (key.startsWith(prefix)) pendingNestTreeRespawn.delete(key);
    for (const key of [...nestTreeLastKnownAlive.keys()]) if (key.startsWith(prefix)) nestTreeLastKnownAlive.delete(key);
    _nestTreeSelectionCache.delete(zoneId);
    const herdPrefix = `${zoneId}:roaming-herd:`; // Terrain regeneration also invalidates the open-air herd anchors derived from this zone's foliage layout.
    for (const key of roamingHerdEverSpawned) if (key.startsWith(herdPrefix)) roamingHerdEverSpawned.delete(key);
    for (const key of pendingRoamingHerdRespawn) if (key.startsWith(herdPrefix)) pendingRoamingHerdRespawn.delete(key);
    for (const key of [...roamingHerdLastKnownAlive.keys()]) if (key.startsWith(herdPrefix)) roamingHerdLastKnownAlive.delete(key);
    for (const key of [...herdSpeciesBySlot.keys()]) if (key.startsWith(herdPrefix)) herdSpeciesBySlot.delete(key);
    for (const key of [...deferredHerdTurnover.keys()]) if (key.startsWith(herdPrefix)) deferredHerdTurnover.delete(key);
    // Den ids (e.g. "animalDen_3") are assigned sequentially per zone
    // generation, so a fresh Tothal Shift very likely reuses an old
    // den's exact id — without this, that den's cavern would keep
    // returning its stale cached scene/nest/genotype from before the
    // shift (see game.js's loadBuildingScene's _buildingScenes.has()
    // early-return and getOrMakeDenGenotype's cache-forever lookup)
    // instead of rolling a fresh one for the new pack that just spawned
    // there.
    const cavernPrefix = `map_i_den_${zoneId}_`;
    for (const key of [..._denGenotypes.keys()]) if (key.startsWith(cavernPrefix)) _denGenotypes.delete(key);
    for (const key of [...deps.denNests.keys()]) if (key.startsWith(cavernPrefix)) deps.denNests.delete(key);
    for (const key of [...deps.buildingScenes.keys()]) if (key.startsWith(cavernPrefix)) deps.buildingScenes.delete(key);
    reapplyPersistedDenTurnover(zoneId);
  }

  function isDenPackAlive(denKey) {
    if (window.HarlyaoNightMarch?.hasShelteredNativePack?.(denKey)) return true;
    for (const c of deps.hostileObjects) if ((c.denKey === denKey || c.veteranSourceDenKey === denKey) && c.health > 0) return true;
    return false;
  }


  function removeRoamingHerdSlot(herdKey) {
    let removed = 0; // Count used by midnight diagnostics; not required for the ordinary spawn loop.
    for (const creature of [...deps.hostileObjects]) {
      if (creature.herdKey !== herdKey || creature.health <= 0) continue; // Solitary veterans and lootable corpses survive herd rotation.
      deps.hostileObjects.delete(creature);
      deps.despawnCreature?.(creature); // Use the existing full scene/rig cleanup, never only remove an actor from the Set.
      removed++;
    }
    roamingHerdEverSpawned.delete(herdKey);
    roamingHerdLastKnownAlive.delete(herdKey);
    pendingRoamingHerdRespawn.delete(herdKey);
    herdSpeciesBySlot.delete(herdKey);
    return removed;
  }

  function finishDeferredHerdTurnovers(activeZone) {
    for (const [key, zoneId] of deferredHerdTurnover) {
      if (zoneId === activeZone || window.HarlyaoNightMarch?.suppressesExterior?.(zoneId)) continue; // A sheltered herd must not be deleted when the player enters its den.
      removeRoamingHerdSlot(key);
      deferredHerdTurnover.delete(key);
    }
  }

  function rotateRoamingHerdsAtMidnight(ordinal) {
    if (!deps?.EXTERIOR_ZONES || !Number.isFinite(ordinal)) return;
    const midnightKey = `${currentDenTurnoverIdentity().key}:${ordinal}`; // Includes save identity so switching worlds never inherits an old day's turnover gate.
    if (lastRoamingHerdMidnight === midnightKey) return;
    lastRoamingHerdMidnight = midnightKey;
    let distant = 0, nearby = 0; // Mobile debug log summarizes the two different turnover outcomes without exposing every actor.
    const activeZone = deps.getCurrentArea?.(); // Map where proximity can protect living herds from instant removal.
    const player = deps.player; // World-space player position provided by the existing WildlifeSpawn init dependencies.
    const limitSq = (deps.TILE * ROAMING_HERD_VISIBILITY_TILES) ** 2; // Squared threshold avoids unnecessary square roots.
    for (const [zoneId, zone] of Object.entries(deps.EXTERIOR_ZONES)) {
      if (!zone?.roamingHerdSpecies?.length) continue;
      const herdCount = Math.max(1, Math.floor(Number(zone.roamingHerdCount) || 1)); // Matches the real slot allocation, for all authored herd maps.
      for (let i = 0; i < herdCount; i++) {
        const key = roamingHerdKeyFor(zoneId, i); // Identifies only the rotating herd, never Nazgraku's reserved forager group.
        let close = false; // Any living herd member close to the player preserves the entire herd.
        if (zoneId === activeZone && player && Number.isFinite(player.x) && Number.isFinite(player.y)) {
          for (const creature of deps.hostileObjects) {
            if (creature.herdKey !== key || creature.health <= 0) continue;
            const dx = creature.x - player.x, dy = creature.y - player.y; // Actor's actual position matters more than its original foliage anchor.
            if (dx * dx + dy * dy <= limitSq) { close = true; break; }
          }
        } else if (zoneId === activeZone && (!player || !Number.isFinite(player.x) || !Number.isFinite(player.y))) {
          close = isRoamingHerdAlive(key); // Missing player coordinates should never cause visible despawns in a partially initialized scene.
        }
        if (close) { deferredHerdTurnover.set(key, zoneId); nearby++; }
        else { removeRoamingHerdSlot(key); deferredHerdTurnover.delete(key); distant++; }
      }
    }
    window.__farmLog?.(`[herds] midnight=${ordinal} distantSlots=${distant} deferredNearby=${nearby} (nearby herds rotate on map exit)`, 'wildlife');
  }

  function isRoamingHerdAlive(herdKey) {
    for (const c of deps.hostileObjects) if ((c.herdKey === herdKey || c.veteranSourceHerdKey === herdKey) && c.health > 0) return true;
    return false;
  }

  function roamingHerdAnchor(zoneId, herdIndex, herdCount) {
    const zoneData = deps.zoneLayouts.get(zoneId); // Generated foliage patches give the herd a naturally walkable/grazable outdoor anchor.
    const patches = (zoneData?.foliagePatches || []).filter(patch => Array.isArray(patch?.tiles) && patch.tiles.length);
    if (patches.length) {
      const slot = Math.min(patches.length - 1, Math.floor(((herdIndex + 0.5) / Math.max(1, herdCount)) * patches.length));
      const patch = patches[slot];
      const centroid = patch.centroid || patch.tiles[Math.floor(patch.tiles.length / 2)] || { x: 0, y: 0 };
      return {
        x: (Number(centroid.x) + 0.5) * deps.TILE,
        y: (Number(centroid.y) + 0.5) * deps.TILE,
        tiles: patch.tiles,
        patchId: patch.id, // Stable grazing footprint identity for shared herd encounters.
      };
    }
    const zdef = deps.EXTERIOR_ZONES?.[zoneId] || {};
    const cols = Number(zoneData?.cols) || Number(zdef.cols) || 22;
    const rows = Number(zoneData?.rows) || Number(zdef.rows) || 16;
    return {
      x: ((herdIndex + 1) / (Math.max(1, herdCount) + 1) * cols + 0.5) * deps.TILE,
      y: (rows * 0.5 + 0.5) * deps.TILE,
      tiles: [],
    };
  }

  function attachRoamingHerdBabiesToMother(mother, babyCount) {
    const speciesKey = roamingSpeciesFor(mother); // Controls the carrier's own saddle position, size ratios and genotype-tinted artwork.
    if (!ROAMING_HERD_MOTHERS[speciesKey]) return 0;
    for (const prior of mother?._carriedBabyVisuals || []) prior?.parent?.remove?.(prior); // Prevent duplicate babies on stream-out/stream-in or repeated visual promotion.
    const parent = mother?.avatarRef?.group;
    const front = mother?.avatarRef?.frontPlane;
    const back = mother?.avatarRef?.backPlane;
    const THREE_NS = window.THREE;
    if (!parent || !front || !back || !THREE_NS?.Group) return 0;

    const saddle = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.creatures?.[speciesKey]?.anchors?.saddle?.position || { x: 0, y: 0.12, z: 0 };
    const largeScale = window.CreatureGenetics?.creatureSizeScale?.(speciesKey, 'large') || { x: 1, y: 1 };
    const smallScale = window.CreatureGenetics?.creatureSizeScale?.(speciesKey, 'small') || { x: 0.28, y: 0.28 };
    const ratioX = (Number(smallScale.x) || 0.28) / Math.max(0.001, Number(largeScale.x) || 1); // Converts the adult parent scale into the authored small-class visual size.
    const ratioY = (Number(smallScale.y) || 0.28) / Math.max(0.001, Number(largeScale.y) || 1); // Used independently because creature size profiles can be non-uniform.
    const offsets = [
      [-0.085, 0.035, -0.045, -0.16],
      [ 0.080, 0.025,  0.035,  0.12],
      [-0.010, 0.090,  0.060, -0.04],
      [ 0.025, 0.075, -0.090,  0.20],
    ]; // Local offsets around the existing saddle attach point; no new per-species anchor is required.

    const visuals = []; // Stored on the mother for diagnostics and automatic scene-graph cleanup with the corpse.
    for (let i = 0; i < Math.max(0, Math.min(offsets.length, babyCount)); i++) {
      const [ox, oy, oz, yaw] = offsets[i];
      const baby = new THREE_NS.Group();
      baby.name = `${speciesKey.replace(/-/g, '_')}_carried_baby_${i + 1}`;
      baby.userData.herdCarriedBaby = true; // Both herd species use this generic marker for inspection.
      if (speciesKey === VOORG_ASS_SPECIES) baby.userData.voorgAssCarriedBaby = true; // Preserve the original Voorg-Ass diagnostic marker.
      baby.add(front.clone(), back.clone()); // Shares the mother's geometry/material maps, so genotype tint/animation updates cost no new texture composites.
      baby.position.set((Number(saddle.x) || 0) + ox, (Number(saddle.y) || 0.12) + oy, (Number(saddle.z) || 0) + oz);
      baby.rotation.y = yaw;
      baby.scale.set(ratioX, ratioY, ratioX);
      parent.add(baby);
      visuals.push(baby);
    }
    mother._carriedBabyVisuals = visuals;
    // The initial idle-sprite opacity scan may finish *after* the babies are cloned.
    // Match the parent's corrected plane offsets without starting another image scan
    // (CreatureGroundAnchor shares the cached ratio and queued callbacks by URL).
    const syncBabyGroundAnchors = () => { // Runs when the mother's plane offsets are ready; guards against retired/replaced rigs.
      if (mother.avatarRef?.group !== parent || mother._carriedBabyVisuals !== visuals) return;
      for (const baby of visuals) {
        if (front.position && baby.children[0]?.position) baby.children[0].position.y = front.position.y;
        if (back.position && baby.children[1]?.position) baby.children[1].position.y = back.position.y;
      }
    };
    if (mother.def?.sprites?.idle && window.CreatureGroundAnchor?.resolveRatio) {
      window.CreatureGroundAnchor.resolveRatio(mother.def.sprites.idle, syncBabyGroundAnchors);
    }
    return visuals.length;
  }

  // Shared ground-wildlife placement: use the same terrain and actual mesa-shell
  // footprint check as grounded creature knockback. The default covers the largest
  // ordinary ground collision half-width; elevated nest owners bypass this helper.
  function herdSpawnPosition(x, y, radius = deps.TILE * 0.45) {
    const tile = deps.TILE; // Used for the bounded nearest-tile fallback.
    if (!Number.isFinite(x) || !Number.isFinite(y) || !(tile > 0)) return null;
    const grid = window.GridTileAccessors?.getActiveGrid?.(); // Native boundary escape is for the player, never new wildlife.
    const valid = (sx, sy) => {
      const t = grid?.[Math.floor(sy/tile)]?.[Math.floor(sx/tile)];
      return (!grid || (t && !t.incline && !t.mapBoundary)) && (!deps.canSpawnHerdAt || deps.canSpawnHerdAt(sx, sy, radius));
    };
    if (valid(x, y)) return { x, y };
    const col = Math.floor(x / tile), row = Math.floor(y / tile);
    let best = null, bestDistance = Infinity; // Compare actual distances, not the iteration order of square rings.
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const sx = (col + dx + 0.5) * tile, sy = (row + dy + 0.5) * tile;
      const distance = (sx - x) ** 2 + (sy - y) ** 2;
      if (distance >= bestDistance || !valid(sx, sy)) continue;
      best = {x:sx,y:sy}; bestDistance = distance;
    }
    return best;
  }

  // Shared classification for ordinary ground wildlife movement and recovery.
  // Ignore legitimate plateau caps: their gameplay ground is at the shell height.
  function isEmbeddedPlateauCenter(zoneId, wx, wy, grid) {
    if (!deps || !Number.isFinite(wx) || !Number.isFinite(wy)) return false;
    const x = wx / deps.TILE, z = wy / deps.TILE; // Spatial index coordinates, not pixels.
    const here = grid?.[Math.floor(z)]?.[Math.floor(x)];
    if (!here) return false;
    if (here.incline || here.mapBoundary) return true;
    const shellY = window.ZonePlateauMesa?.surfaceYAt?.(zoneId, x, z);
    const groundY = Number.isFinite(shellY) ? deps.worldSurfaceY?.(wx, wy) : null;
    return Number.isFinite(groundY) && shellY > groundY + 0.08;
  }

  function isOrdinaryGroundWildlife(c) {
    return !!c && !c.isBandit && !c.isCompanion && !c.banditCompanion && !c.def?.isFlyingSpecies &&
      !!(c.denKey || c.herdKey || c.nestTreeKey || c.festivalReleased || c.veteran); // Denless veterans still need the same embedded-terrain recovery.
  }

  // Recover only confirmed embedded ordinary ground animals, at the existing
  // two-second wildlife population cadence. No new frame loop or mesh raycasts.
  function recoverEmbeddedGroundWildlife(zoneId) {
    const grid = window.GridTileAccessors?.getActiveGrid?.();
    if (!deps.canSpawnHerdAt || !grid || zoneId !== deps.getCurrentArea()) return 0;
    let recovered = 0;
    for (const c of deps.hostileObjects) {
      if (c.areaId !== zoneId || !(c.health > 0) || !isOrdinaryGroundWildlife(c) ||
          c._denHidden || c.onBranch || c.onPerch || c._cliffClimb || c._cliffRouteTravel || c._climbLeap ||
          c._grehlrBurrowProtected || c.tzatzulCapturedBy || c.prone || c.dodging || c._enemyDodge ||
          c._knockbackLedgeFall || c._knockbackLedgeAir || c.knockbackT > 0 || c._downed || c._deathTransitionStarted ||
          !Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
      if (!isEmbeddedPlateauCenter(zoneId,c.x,c.y,grid)) continue;
      if (window.Combat?.telegraph?.isBusy?.(c) || window.Combat?.animalAttacks?.isBusy?.(c)) continue; // Let committed attacks finish before repairing a position.
      const position = herdSpawnPosition(c.x, c.y);
      if (!position || (position.x === c.x && position.y === c.y)) continue;
      c.x = position.x; c.y = position.y; c.vx = 0; c.vy = 0;
      c._travelPath = null; c._travelPathFailure = null; c._travelStuckT = 0; c._travelWaypointStuckT = 0;
      c._cliffEntryPath = null; c._cliffEntryKey = null; c.wanderTarget = null;
      c._wildlifeVisualLodJustWoke = true; // Snap the existing rig to the validated landing on its next presentation tick.
      c._collisionRepositionDebug = {active:true,mode:'wildlife-plateau-recovery',atMs:performance.now()};
      window.__farmLog?.(`[wildlife] Recovered ${c.creatureKey} from embedded plateau in ${zoneId}`, 'wildlife');
      recovered++;
    }
    return recovered;
  }

  function fixedHerdDefinition(speciesKey,isMother,creatureKey) {
    const def=deps.CREATURE_DB[creatureKey]; // One definition owner for fresh and restored herd actors.
    if(!def)return null;
    if(isMother)return {...def,label:'Herd-Mother',hostile:false};
    if(speciesKey==='uumkaoii-wild')return {...def,attackDamage:8,attackRangePx:deps.TILE*.85,attackStaminaCost:6,attackCooldownS:1.1,attackTag:'blunt',attackHalfConeRad:Math.PI/4,aggroRangePx:deps.TILE*6,leashRangePx:deps.TILE*9};
    return def;
  }
  function offlineHerdOptions(zoneId){
    const info=deps.zoneScenes?.get(zoneId),layout=deps.zoneLayouts.get(zoneId); // Bind a cached scene only if one already exists.
    return {logicalOffArea:true,areaId:zoneId,scene:info?.scene||null,grid:info?.grid||null,cols:layout?.cols,rows:layout?.rows};
  }
  function restoreRoamingHerdMember(zoneId,herdKey,speciesKey,saved,position,offline=false) {
    const isMother=saved.isHerdMother===true,motherConfig=ROAMING_HERD_MOTHERS[speciesKey]; // Use authored mother/offspring mapping instead of trusting an arbitrary saved item key.
    const creatureKey=isMother?motherConfig?.kind:speciesKey;
    if(creatureKey!==saved.creatureKey)return null;
    const def=fixedHerdDefinition(speciesKey,isMother,creatureKey);if(!def)return null;
    const num=(key,fallback)=>Number.isFinite(saved[key])?saved[key]:fallback;
    const point=value=>Number.isFinite(value?.x)&&Number.isFinite(value?.y)?{x:value.x,y:value.y}:null;
    const x=position.x,y=position.y,homeX=num('homeX',x),homeY=num('homeY',y);
    const opts={id:saved.id,def,areaId:zoneId,streamVisuals:true,wildlifeRole:'prey',herdKey,state:'idle',
      genotype:saved.genotype&&typeof saved.genotype==='object'&&!Array.isArray(saved.genotype)?JSON.parse(JSON.stringify(saved.genotype)):null,
      wildlifeTier:Math.max(0,Math.min(7,Math.floor(num('wildlifeTier',0)))),facing:num('facing',0),
      homeX,homeY,herdHomeX:num('herdHomeX',homeX),herdHomeY:num('herdHomeY',homeY),herdSleepX:num('herdSleepX',homeX),herdSleepY:num('herdSleepY',homeY),
      herdSleepOffsetX:num('herdSleepOffsetX',0),herdSleepOffsetY:num('herdSleepOffsetY',0),wanderRadiusPx:deps.TILE*ROAMING_HERD_WANDER_TILES,
      grazingTile:point(saved.grazingTile),grazingPatchId:typeof saved.grazingPatchId==='string'||Number.isFinite(saved.grazingPatchId)?saved.grazingPatchId:null,waterTile:point(saved.waterTile),
      ...(isMother?{isHerdMother:true,herdMotherLabel:'Herd-Mother',carriedBabyItemKey:motherConfig.babyItemKey,carriedBabyCount:Math.max(0,Math.min(4,Math.floor(num('carriedBabyCount',0))))}:{}),
      ...(Number.isInteger(saved.masteryRank)&&saved.masteryRank>=0&&saved.masteryRank<=3?{_restoreHerdMasteries:true,_animalMasteryRank:saved.masteryRank,_animalMasteries:saved.masteries&&typeof saved.masteries==='object'?JSON.parse(JSON.stringify(saved.masteries)):{} }:{})};
    const c=deps.makeCreatureEntity(creatureKey,x,y,offline?{...opts,...offlineHerdOptions(zoneId)}:opts);if(!c)return null;
    c.health=Math.min(c.maxHealth,Math.max(.001,num('health',c.maxHealth))); // Restore after resource initialization, respecting current authored caps.
    c.stamina=Math.min(c.maxStamina,Math.max(0,num('stamina',c.maxStamina)));
    if(Number.isFinite(saved.nextDrinkHour))c.nextDrinkHour=saved.nextDrinkHour;
    if(Number.isFinite(saved._drinkT))c._drinkT=Math.max(0,saved._drinkT);
    return c; // HerdMigration inserts all restored members atomically.
  }

  function spawnRoamingHerd(zoneId, herdIndex, herdKey, speciesOverride = null, totalSlotsOverride = null, fixedHerd = false, offlineResolve=null, countOverride=null) {
    const zdef = deps.EXTERIOR_ZONES?.[zoneId];
    const pool = zdef?.roamingHerdSpecies || [];
    if (!pool.length && !speciesOverride) return 0; // Explicit Moot/Nazgraku forager slots need not depend on an unrelated herd pool.
    const speciesKey = speciesOverride || herdSpeciesBySlot.get(herdKey) || pool[Math.floor(deps.rnd() * pool.length)]; // One species per day/slot; foragers retain fixed authored identities.
    if (!speciesOverride) herdSpeciesBySlot.set(herdKey, speciesKey); // A wiped herd never silently changes species before the next midnight.
    const herdCount = Math.max(1, Math.floor(Number(totalSlotsOverride ?? zdef.roamingHerdCount) || 1));
    const anchor = roamingHerdAnchor(zoneId, herdIndex, herdCount);
    const count = countOverride ?? (speciesOverride && !fixedHerd ? (3 + Math.floor(deps.rnd() * 3)) : (ROAMING_HERD_SIZE_MIN + Math.floor(deps.rnd() * (ROAMING_HERD_SIZE_MAX - ROAMING_HERD_SIZE_MIN + 1)))); // Large Moot/Voorg-Ass herds; only dedicated foragers (Nazgraku) use 3-5 actors.
    const zoneData = deps.zoneLayouts.get(zoneId);
    const waterTile = nearestWaterTile(zoneData, anchor.x, anchor.y);
    // Allocate nearby drinking slots once per herd. Keep the original nearest water body/locality rather than sending animals to distant rivers.
    const drinkSlots = waterTile ? (zoneData?.tiles || []).filter(t =>
      (t.type === deps.TileType.RIVER || t.type === deps.TileType.STREAM) &&
      (t.c - waterTile.x) ** 2 + (t.r - waterTile.y) ** 2 <= 25
    ).sort((a, b) => ((a.c - waterTile.x) ** 2 + (a.r - waterTile.y) ** 2) -
      ((b.c - waterTile.x) ** 2 + (b.r - waterTile.y) ** 2)) : []; // Reused for every adult; no runtime neighbor scans.
    const motherConfig = ROAMING_HERD_MOTHERS[speciesKey] || null; // Only supported large roaming species receive a carrier.
    const motherIndex = motherConfig ? Math.floor(deps.rnd() * count) : -1; // Exactly one Herd-Mother per Moot or Voorg-Ass herd.
    const motherBabyCount = motherIndex >= 0 ? 2 + Math.floor(deps.rnd() * 3) : 0;
    const herdGenotype = window.CreatureGenetics?.makeDefaultGenotype?.(speciesKey) || null; // One random bloodline per herd also shares the renderer's genotype/frame cache.
    if (herdGenotype) herdGenotype.sizeClass = 'large'; // Wild herd adults retain their authored Large size.
    const wildlifeTier = wildlifeTierAt(zoneId, anchor.x / deps.TILE, anchor.y / deps.TILE, speciesKey, herdGenotype, deps.rnd); // One roll for the entire roaming herd.
    let spawned = 0;

    for (let i = 0; i < count; i++) {
      const formationAngle = (i / Math.max(1, count)) * Math.PI * 2 + herdIndex * 0.47;
      const formationRadius = deps.TILE * (0.55 + (i % 3) * 0.35);
      const patchSize = anchor.tiles?.length || 0; // Spread spawn indices across the patch rather than cycling with a stride that can hit the same tile.
      const tile = patchSize ? anchor.tiles[(Math.floor(i * patchSize / count) + herdIndex * 3) % patchSize] : null;
      const subTileOffset = patchSize < count ? 0.22 : 0; // If there are fewer foliage tiles than adults, offset repeated positions within the tile.
      const x = tile ? (tile.x + 0.5 + Math.cos(formationAngle) * subTileOffset) * deps.TILE : anchor.x + Math.cos(formationAngle) * formationRadius;
      const y = tile ? (tile.y + 0.5 + Math.sin(formationAngle) * subTileOffset) * deps.TILE : anchor.y + Math.sin(formationAngle) * formationRadius;
      const position = offlineResolve?offlineResolve(x,y):herdSpawnPosition(x, y);
      if (!position) continue;
      const drinkSlot = drinkSlots.length ? drinkSlots[i % drinkSlots.length] : null; // Adjacent members use different nearby water tiles when available.
      const homeOffset = deps.TILE * (0.4 + (i % 4) * 0.18);
      const sleepAngle = formationAngle + 0.31;
      const sleepRadius = deps.TILE * (0.25 + (i % 4) / 4 * ROAMING_HERD_SLEEP_RADIUS_TILES);
      const genotype = herdGenotype ? JSON.parse(JSON.stringify(herdGenotype)) : null; // Independent instance data preserves the shared genes without cross-animal mutation.
      const isMother = i === motherIndex;
      const creatureKey = isMother ? motherConfig.kind : speciesKey;
      const opts = {
        ...(fixedHerd?{def:fixedHerdDefinition(speciesKey,isMother,creatureKey)}:{}), // Shared by the restore factory.
        homeX: anchor.x + Math.cos(formationAngle) * homeOffset,
        homeY: anchor.y + Math.sin(formationAngle) * homeOffset,
        state: 'idle',
        streamVisuals: true, // Logical herd adults are promoted by distance instead of allocating every rig at zone entry.
        wildlifeRole: 'prey', // Used by chunk-local faction ecology; roaming herds are valid Porakaneki hunting targets.
        herdKey,
        ...(tile && anchor.patchId != null && (speciesKey === MOOT_SPECIES || speciesKey === VOORG_ASS_SPECIES || speciesKey === 'puktuk' || speciesKey === 'uumkaoii-wild') ? { grazingTile:{x:tile.x,y:tile.y}, grazingPatchId:anchor.patchId } : {}), // Real station pathing, not just a random wander radius.
        wildlifeTier, // Shared by ordinary members and the Herd-Mother.
        herdHomeX: anchor.x,
        herdHomeY: anchor.y,
        herdSleepX: anchor.x,
        herdSleepY: anchor.y,
        herdSleepOffsetX: Math.cos(sleepAngle) * sleepRadius,
        herdSleepOffsetY: Math.sin(sleepAngle) * sleepRadius,
        wanderRadiusPx: deps.TILE * ROAMING_HERD_WANDER_TILES,
        genotype,
        ...(drinkSlot ? { waterTile: { x: drinkSlot.c, y: drinkSlot.r } } : waterTile ? { waterTile } : {}),
        ...(isMother ? {
          isHerdMother: true,
          herdMotherLabel: 'Herd-Mother',
          carriedBabyItemKey: motherConfig.babyItemKey,
          carriedBabyCount: motherBabyCount,
        } : {}),
      };
      if(offlineResolve)Object.assign(opts,offlineHerdOptions(zoneId)); // Same factory/genetics/tier/masteries, no remote scene construction.
      const creature = deps.makeCreatureEntity(creatureKey, position.x, position.y, window.VeteranWildlife?.spawnOptions(creatureKey,opts,deps.CREATURE_DB,deps.rnd) || opts);
      if (!creature) continue;
      if (isMother && speciesKey!=='uumkaoii-wild') attachRoamingHerdBabiesToMother(creature, motherBabyCount); // Egg-bearing Uumkao'ii do not display miniature adults as eggs.
      deps.hostileObjects.add(creature);
      spawned++;
    }

    if (spawned > 0) {
      window.__farmLog?.(`[${speciesKey}] spawned roaming herd key=${herdKey} size=${spawned} mother=${motherIndex >= 0 ? 1 : 0} babies=${motherBabyCount} anchor=(${Math.round(anchor.x / deps.TILE)},${Math.round(anchor.y / deps.TILE)})`, 'wildlife');
      if (isLocalListenerZone(zoneId) && speciesKey === VOORG_ASS_SPECIES && !window.HarlyaoNightMarch?.suppressesExterior?.(zoneId)) deps.showToast('A large Voorg-Ass herd is roaming the cliffs.', false);
    }
    return spawned;
  }

  const deliveredFestivalReleaseIds=new Set(); // Same-session duplicate defense when a save acknowledgement fails and is retried.
  let lastFestivalRelease=null; // Mobile wildlife debugging can report the actual recipient creature and its new biome.
  function deliverFestivalAnimalReleases(zoneId) {
    const authority=window.FestivalSystem;
    if(!authority?.hasPendingAnimalReleases?.()||!deps?.makeCreatureEntity||!deps?.hostileObjects?.add
       ||!deps.zoneLayouts?.has?.(zoneId)||!deps.EXTERIOR_ZONES?.[zoneId])return 0;
    const itemKinds=window.SCRATCHBONES_CONFIG?.game?.livestock?.itemKinds || {}; // The same hatchable/baby item registry used by farm adoption.
    const pending=authority.pendingAnimalReleases();
    let completed=0;
    for(const offer of pending.slice(0,4)) {
      if(!offer?.id||!offer.key||itemKinds[offer.key]!==offer.species)continue;
      if(deliveredFestivalReleaseIds.has(offer.id)){authority.acknowledgeAnimalRelease?.(offer.id);continue;}
      const native=Object.entries(deps.EXTERIOR_ZONES).filter(([,area])=>
        ['denSpecies','packSpecies','herbivoreSpecies','roamingHerdSpecies','roamingForagerSpecies'].some(field=>
          Array.isArray(area?.[field])&&area[field].includes(offer.species))).map(([id])=>id);
      if(offer.species===window.PingdortRegistration?.KIND)for(const id of window.PingdortRegistration.ZONES||[])
        if(!native.includes(id))native.push(id); // Flying Pingdort habitat does not rely on the ground-herd roster.
      if(!native.length||!native.includes(zoneId))continue; // Missing native habitat must defer release, never spawn the animal in an arbitrary zone.
      if(!deps.CREATURE_DB?.[offer.species])continue;
      const hash=[...offer.id].reduce((n,ch)=>(n*33+ch.charCodeAt(0))>>>0,5381);
      const anchor=roamingHerdAnchor(zoneId,hash%7,7); // Existing generated safe forage anchors, never a guessed town tile.
      const genotype=offer.genotype && typeof offer.genotype==='object'
        ? JSON.parse(JSON.stringify(offer.genotype)) : window.CreatureGenetics?.makeDefaultGenotype?.(offer.species)||null; // Release the actually chosen bloodline, not a new random animal.
      if(genotype && !offer.genotype)genotype.sizeClass='small'; // Generic untracked babies keep the prior juvenile presentation; inherited size genes are never rewritten.
      const position=herdSpawnPosition(anchor.x,anchor.y); // A failed placement leaves the offer pending instead of releasing into stone.
      if(!position)continue;
      const creature=deps.makeCreatureEntity(offer.species,position.x,position.y,{
        genotype,streamVisuals:true,wildlifeRole:'prey',homeX:position.x,homeY:position.y,
        wanderRadiusPx:deps.TILE*6,festivalReleased:true,festivalReleaseId:offer.id,
      }); // Normal wildlife AI, combat, pathfinding and cleanup own the animal after liberation.
      if(!creature)continue;
      creature.festivalReleased=true;
      creature.festivalReleaseId=offer.id;
      deps.hostileObjects.add(creature);
      deliveredFestivalReleaseIds.add(offer.id);
      authority.acknowledgeAnimalRelease?.(offer.id);
      lastFestivalRelease={id:offer.id,item:offer.key,species:offer.species,zoneId};
      completed++;
      window.__farmLog?.('[festival] Released '+offer.species+' alive into '+zoneId,'wildlife');
    }
    return completed;
  }

  function ensureCurrentZoneRoamingHerds(shelterOnly = false, arrival = false, population = regionalPopulation(deps.getCurrentArea(),arrival)) {
    const zoneId = deps.getCurrentArea(); // Used to keep exterior roaming populations tied to the active zone.
    const zdef = deps.EXTERIOR_ZONES?.[zoneId];
    if (!zdef) return;
    if (!shelterOnly) deliverFestivalAnimalReleases(zoneId); // No festival release event during the march.
    const migration=deps.herdMigrationEnabled?window.HerdMigration:null;
    if(migration && migration.sync(currentDenTurnoverIdentity().key,caveCivilDay())!==false){migration.tick(zoneId,spawnRoamingHerd,herdSpawnPosition,shelterOnly,restoreRoamingHerdMember);}
    const normalSpecies = migration?[]:(zdef.roamingHerdSpecies || []); // Moots and Voorg-Asses use the same daily rotating slots.
    const normalCount = normalSpecies.length ? Math.max(1, Math.floor(Number(zdef.roamingHerdCount) || 1)) : 0;
    const foragers = Array.isArray(zdef.roamingForagerSpecies) ? zdef.roamingForagerSpecies : []; // Separate authored slots so Nazgraku never crowds out Voorg-Ass.
    const foragerCount = foragers.length ? Math.max(1, Math.floor(Number(zdef.roamingForagerCount) || 1)) : 0;
    const totalSlots = normalCount + foragerCount;
    function ensureSlot(key, index, species = null) {
      const alive = isRoamingHerdAlive(key); // Existing day-scoped dead-herd handling applies equally to food gatherers.
      if (alive) { roamingHerdLastKnownAlive.set(key, true); return; }
      if (deferredHerdTurnover.has(key)) return; // A protected herd that died after midnight still waits until map exit to rotate.
      if (!roamingHerdEverSpawned.has(key)) {
        roamingHerdEverSpawned.add(key);
        roamingHerdLastKnownAlive.set(key, false);
        spawnRoamingHerd(zoneId, index, key, species, totalSlots);
        return;
      }
      if (roamingHerdLastKnownAlive.get(key) !== false) {
        roamingHerdLastKnownAlive.set(key, false);
        pendingRoamingHerdRespawn.add(key);
        return;
      }
      if (pendingRoamingHerdRespawn.has(key)) return;
      spawnRoamingHerd(zoneId, index, key, species, totalSlots);
    }
    for (let index = 0; index < normalCount; index++) ensureSlot(roamingHerdKeyFor(zoneId, index), index);
    for (let index = 0; index < foragerCount; index++) {
      const kind = foragers[index % foragers.length]; // Future species can use the same authored extra-slot system.
      const key=`${zoneId}:roaming-forager:${kind}:${index}`;
      const count=population?.count(key);
      if(count==null)ensureSlot(key,normalCount+index,kind);
      else if(count>0){
        const placed=spawnRoamingHerd(zoneId,normalCount+index,key,kind,totalSlots,false,null,count);
        population.consume(key,placed);if(placed>0)roamingHerdEverSpawned.add(key);
      }
    }
  }

  // Tie-break priority when a zone's dens don't divide evenly between its
  // denSpecies (missing = 1): leftover dens go to higher values first, so
  // Nazgraku end up at most one den behind the other species.
  const DEN_SPECIES_WEIGHTS = Object.freeze({ nazgraku: 0.8 });
  const _denSpeciesAllocationCache = new Map(); // zoneId -> { signature, byDenId }

  // Splits a zone's dens across its denSpecies pool as evenly as possible
  // (counts differ by at most one), so every species gets at least one den
  // whenever there are enough dens. Which den gets which species is a seeded
  // shuffle, stable per zone (den ids survive relocation) and shared with
  // CavernGenerator through denSpeciesFor.
  function denSpeciesAllocation(zoneId, pool) {
    const layout = deps.zoneLayouts?.get(zoneId); // CaveSiteSystem temporarily filters layout.dens during the wildlife tick.
    const anchors = layout?.caveAnchors || layout?.dens || []; // Use the original cave roster when the ecology wrapper has replaced its view.
    const denIds = anchors.filter(den => den?.caveSite?.inhabitant ? den.caveSite.inhabitant === 'animal_den' : den?.isAnimalDen !== false)
      .map(den => String(den.id)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })); // One stable animal-only distribution indoors and out.
    if (!denIds.length) return null;
    const signature = `${pool.join(',')}|${denIds.join(',')}`;
    const cached = _denSpeciesAllocationCache.get(zoneId);
    if (cached?.signature === signature) return cached.byDenId;
    const base = Math.floor(denIds.length / pool.length);
    const counts = pool.map(() => base);
    const byPriority = pool.map((kind, i) => i).sort((a, b) => ((Number(DEN_SPECIES_WEIGHTS[pool[b]]) || 1) - (Number(DEN_SPECIES_WEIGHTS[pool[a]]) || 1)) || a - b);
    for (let i = 0; i < denIds.length - base * pool.length; i++) counts[byPriority[i]]++;
    const slots = [];
    pool.forEach((kind, i) => { for (let n = 0; n < counts[i]; n++) slots.push(kind); });
    const rng = window.WildernessMapGenerator.makeRng(`${zoneId}_denspecies_balance_${denIds.join(',')}`);
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [slots[i], slots[j]] = [slots[j], slots[i]];
    }
    const byDenId = new Map(denIds.map((id, i) => [id, slots[i] || null]));
    _denSpeciesAllocationCache.set(zoneId, { signature, byDenId });
    return byDenId;
  }

  function denSpeciesFor(zoneId, cavernMapId, allocation = null) {
    const pool = [...new Set(deps.EXTERIOR_ZONES[zoneId]?.denSpecies || [])];
    if (!pool.length) return null;
    const idPrefix = `map_i_den_${zoneId}_`; // denCavernMapId's shape; zoneId is known here, so the den id suffix parses cleanly.
    const denId = _denCavernDenIdOf.get(cavernMapId) ?? (String(cavernMapId).startsWith(idPrefix) ? String(cavernMapId).slice(idPrefix.length) : null);
    const allocated = denId != null ? (allocation||denSpeciesAllocation(zoneId, pool))?.get(String(denId)) : null;
    if (allocated) return allocated;
    const rng = window.WildernessMapGenerator.makeRng(cavernMapId + '_denspecies'); // Fallback for a den not in the zone layout: one stable roll per den.
    return pool[Math.floor(rng() * pool.length)] || null;
  }

  // One den identity for exterior home-point residents, interior regular
  // occupants, the guarding mother and its clutch. Legacy multi-species
  // pack/herd pools use the same seeded decision on both sides of the door.
  function denResidentSpeciesFor(zoneId, cavernMapId, allocation = null) {
    const exact = denSpeciesFor(zoneId, cavernMapId, allocation);
    if (exact) return exact;
    const zone = deps.EXTERIOR_ZONES?.[zoneId] || {};
    const pack = zone.packSpecies || [], herd = zone.herbivoreSpecies || [];
    if (!pack.length && !herd.length) return null;
    const rng = window.WildernessMapGenerator.makeRng(cavernMapId + '_denpop'); // Existing den-scoped identity seed; never a spawn-cycle roll.
    const useHerd = herd.length && (!pack.length || rng() < 0.5);
    const pool = useHerd ? herd : pack;
    return pool[Math.floor(rng() * pool.length)] || null;
  }

  // Mobile-readable registration audit: every den/branch/minicliff nesting
  // species must exist as a live creature and have correctly typed offspring.
  // Tzatzul (nonfertile valuables) and Skeeri (no livestock) are exempt.
  function nestingSpeciesAudit() {
    const cfg = window.SCRATCHBONES_CONFIG?.game || {};
    const mothers = deps?.DEN_MOTHER_DEFS || cfg.wildlife?.denMothers || {};
    const itemKinds = cfg.livestock?.itemKinds || {};
    const otherOffspring = { // Surface nests, hive swarms and open-air herds use their own existing fertility owners.
      pingdort: 'fertilePingdortEgg', honeyfuzzle: 'honeyfuzzleQueen',
      moot: 'mootBaby', 'voorg-ass': 'voorgAssBaby',
    };
    const nesting = new Set([...Object.keys(mothers), ...Object.keys(otherOffspring), 'drenkirra',
      'tzatzul', 'skeeri-small', 'skeeri-medium', 'skeeri-large']); // All ruin Skeeri sizes are real, but not hatchable.
    for (const zone of Object.values(deps?.EXTERIOR_ZONES || {})) {
      for (const field of ['denSpecies', 'packSpecies', 'herbivoreSpecies', 'roamingHerdSpecies', 'roamingForagerSpecies'])
        for (const kind of zone?.[field] || []) nesting.add(kind);
    }
    return [...nesting].sort().map(kind => {
      const exempt = kind === 'tzatzul' || kind.startsWith('skeeri');
      const family = window.CreatureGenetics?.SPECIES_ALIAS?.[kind] || kind;
      const mother = mothers[kind];
      const guardianKey = mother?.creatureKey || ROAMING_HERD_MOTHERS[kind]?.kind
        || ((otherOffspring[kind] || exempt) ? kind : null); // Both roaming-herd species audit their real mother variant; den/nest guardians remain unchanged.
      const itemKey = otherOffspring[kind] || mother?.nestItemKey || null;
      const registered = !!deps?.CREATURE_DB?.[kind];
      const guardianRegistered = exempt ? true : !!(guardianKey && deps?.CREATURE_DB?.[guardianKey]);
      const itemDef = itemKey && deps?.ITEM_DEFS?.[itemKey]; // A stale itemKinds mapping alone cannot create a usable egg or baby.
      const tags = Array.isArray(itemDef?.tags) ? itemDef.tags : []; // Authored fertility tags distinguish hatchable eggs from ordinary food eggs.
      const hatchable = kind === 'honeyfuzzle'
        ? tags.includes('Queen') // A fertile egg alone cannot masquerade as a captured queen.
        : tags.includes('Baby') || (tags.includes('Egg') && tags.includes('Fertile')); // Other species still require real offspring.
      const offspringMapped = exempt || !!(itemDef?.cat === 'livestock' && hatchable
        && (kind === 'honeyfuzzle' || itemKinds[itemKey] === family)); // Honeyfuzzle queens found colonies in a House instead of a Stable.
      const hasGenetics = exempt || !!window.CreatureGeneticsRender?.SPECIES?.[family];
      const ok = registered && guardianRegistered && offspringMapped && hasGenetics;
      return { kind, family, guardianKey, itemKey, registered, guardianRegistered,
        offspringMapped, hasGenetics, exempt, ok }; // Read directly by the Wildlife developer tab.
    });
  }

  // Per-den status for the active (or given) zone: species, turnover stage,
  // and how many live pack members are registered. Read by the AI snapshot.
  function denCensus(zoneId = deps.getCurrentArea()) {
    const dens = deps.zoneLayouts?.get(zoneId)?.dens || [];
    const aliveByKey = new Map();
    for (const c of deps.hostileObjects) {
      if (!c.denKey || c.health <= 0) continue;
      aliveByKey.set(c.denKey, (aliveByKey.get(c.denKey) || 0) + 1);
    }
    return dens.map(den => {
      const denKey = denKeyFor(zoneId, den);
      const cavernMapId = denCavernMapId(zoneId, den.id);
      return {
        denId: String(den.id), denKey,
        col: Number(den.x), row: Number(den.y),
        species: denResidentSpeciesFor(zoneId, cavernMapId),
        stage: den.collapsed ? 'collapsed' : (den.turnoverStage || 'active'),
        alive: aliveByKey.get(denKey) || 0,
        everSpawned: denEverSpawned.has(denKey),
        pendingRespawn: pendingDenRespawn.has(denKey),
      };
    });
  }

  function spawnPackAtDen(zoneId, den, denKey, countOverride = null) {
    const zdef = deps.EXTERIOR_ZONES[zoneId];
    const cavernMapId = denCavernMapId(zoneId, den.id);
    const speciesKey = denResidentSpeciesFor(zoneId, cavernMapId); // Same permanent species as the entrance, cavern guard and offspring.
    if (!speciesKey || !deps.CREATURE_DB?.[speciesKey]) {
      window.__farmLog?.(`[wildlife] ${denKey}: missing registered den species "${speciesKey || 'none'}" — cannot spawn a mismatched family.`, 'warn');
      return 0;
    }
    const speciesIsHerbivore = !!zdef?.herbivoreSpecies?.includes(speciesKey)
      || deps.CREATURE_DB[speciesKey]?.diet === 'herbivore'; // Den-only foragers retain their prey role.
    // Every same-family member of this pack (e.g. gar-wolf + alpha, or
    // the whole uumkaoii-wild herd) shares one rolled-once "family"
    // genotype — see getOrMakeDenGenotype.
    const denFamily = denGenotypeFamily(speciesKey);
    const denGenotype = denFamily ? getOrMakeDenGenotype(cavernMapId, denFamily) : null;
    const wildPackGenotype = denGenotype; // Never alter inherited Size (or any other allele) between this den's guardians and clutch.
    const wildlifeTier = getOrMakeDenDangerTier(cavernMapId, denFamily || speciesKey, denGenotype, zoneId, den.x + (den.w || 1) * .5, den.y + (den.h || 1) * .5);
    // den.x/den.y are the footprint's top-left tile (see workspace.animalDens
    // in wilderness-map-generator.js) — spawn/home anchor is the footprint center.
    const homeX = (den.x + (den.w || 1) * 0.5) * deps.TILE, homeY = (den.y + (den.h || 1) * 0.5) * deps.TILE;
    // Where an off-shift/overnight pack member actually walks to and
    // disappears from (see game.js's updateHostiles denKey settle branch)
    // — the den's own doorway tile, not its footprint center, so it reads
    // as "went inside" instead of "stopped in the open near the den."
    // Falls back to the footprint center for the rare den with no
    // generated mouthAnchor, same fallback the dev teleport tools use.
    const denEntranceX = den.mouthAnchor ? (den.mouthAnchor.x + 0.5) * deps.TILE : homeX;
    const denEntranceY = den.mouthAnchor ? (den.mouthAnchor.y + 0.5) * deps.TILE : homeY;
    const isGrehlrPack = speciesKey === GREHLR_SPECIES;
    const count = countOverride ?? (isGrehlrPack
      ? GREHLR_PACK_SIZE_MIN + Math.floor(deps.rnd() * (GREHLR_PACK_SIZE_MAX - GREHLR_PACK_SIZE_MIN + 1))
      : DEN_PACK_SIZE_MIN + Math.floor(deps.rnd() * (DEN_PACK_SIZE_MAX - DEN_PACK_SIZE_MIN + 1)));
    const zoneData = deps.zoneLayouts.get(zoneId);
    let spawned = 0;
    // Scatter radius must clear the footprint's own half-diagonal (den.x/y
    // is the top-left tile, footprint is den.w x den.h) or a spawn angle
    // pointed at a corner lands the creature inside the den's solid rock
    // volume (see isAnimalDenCollisionTile) with every neighboring tile
    // blocked too — stuck on the footprint with nowhere to step.
    const footprintClearance = deps.TILE * Math.hypot((den.w || 1) * 0.5, (den.h || 1) * 0.5) + deps.TILE * 0.3;
    for (let i = 0; i < count; i++) {
      const angle = deps.rnd() * Math.PI * 2;
      const dist = footprintClearance + deps.rnd() * deps.TILE * 1.6;
      const x = homeX + Math.cos(angle) * dist, y = homeY + Math.sin(angle) * dist;
      // Every other pack species shares one literal home point (the den's
      // own footprint center) — a grehlr instead gets its own, rolled
      // independently per member so they go their separate ways by day
      // (see GREHLR_DAY_SPREAD_TILES_MIN/MAX above).
      let memberHomeX = homeX, memberHomeY = homeY;
      if (isGrehlrPack) {
        const spreadAngle = deps.rnd() * Math.PI * 2;
        const spreadDist = deps.TILE * (GREHLR_DAY_SPREAD_TILES_MIN + deps.rnd() * (GREHLR_DAY_SPREAD_TILES_MAX - GREHLR_DAY_SPREAD_TILES_MIN));
        memberHomeX = homeX + Math.cos(spreadAngle) * spreadDist;
        memberHomeY = homeY + Math.sin(spreadAngle) * spreadDist;
      }
      const opts = { streamVisuals: true, homeX: memberHomeX, homeY: memberHomeY, denEntranceX, denEntranceY, state: 'idle', denKey, genotype: wildPackGenotype, visualSizeClass: speciesKey === 'nelk' ? 'large' : null, wildlifeRole: speciesIsHerbivore ? 'prey' : 'predator', wildlifeTier }; // Physical adult size is presentation-only: eggs, mother and exterior retain identical inheritable Size. // Explicit ecology role avoids guessing from hostility/diet overlays later.
      assignWildlifeStation(opts, zoneData, memberHomeX, memberHomeY, speciesIsHerbivore);
      const position = herdSpawnPosition(x, y) || herdSpawnPosition(denEntranceX, denEntranceY); // Scatter can cross a cliff-backed den's actual mesa shell.
      if (!position) { window.__farmLog?.(`[wildlife] ${denKey}: no clear ground for ${speciesKey} member ${i + 1}/${count}`, 'wildlife'); continue; }
      const creature = deps.makeCreatureEntity(speciesKey, position.x, position.y, window.VeteranWildlife?.spawnOptions(speciesKey,opts,deps.CREATURE_DB,deps.rnd) || opts);
      if (creature) { deps.hostileObjects.add(creature); spawned++; }
      else window.__farmLog?.(`[wildlife] ${denKey}: makeCreatureEntity("${speciesKey}") returned null (attempt ${i + 1}/${count}) — bad/missing CREATURE_DB entry?`, 'wildlife');
    }
    if (spawned > 0 && isLocalListenerZone(zoneId) && !window.HarlyaoNightMarch?.suppressesExterior?.(zoneId)) {
      deps.showToast(`${deps.CREATURE_DB[speciesKey]?.label || speciesKey} pack moved into a den nearby.`, false);
    } else if (spawned === 0) {
      window.__farmLog?.(`[wildlife] ${denKey}: pack spawn for "${speciesKey}" placed 0/${count} creatures (fallback: den left empty).`, 'wildlife');
    }
    return spawned;
  }

  // Spawning only positions/heights correctly for the currently active
  // area (makeCreatureEntity resolves ground height against `currentArea`
  // regardless of which scene it's told to target), so dens in a zone
  // the player isn't currently in just wait — a wipe there still marks
  // pendingDenRespawn immediately, and the very next visit (or the rest
  // of this visit, once the day turns over) lazily seeds it correctly.
  const _loggedMissingDenZones = new Set();
  function ensureCurrentZoneDenPacks(arrival = false, population = regionalPopulation(deps.getCurrentArea(),arrival)) {
    const currentArea = deps.getCurrentArea();
    const layout = deps.zoneLayouts.get(currentArea);
    const dens = layout?.dens;
    if (!dens || !dens.length) {
      // A zone configured with a packSpecies pool is expected to have
      // den data (see game.js's performTothalShift's `dens:
      // workspace.animalDens`) — if it doesn't, something upstream
      // (generation, or a stale/authored-only layout — see the other
      // _zoneLayouts.set call site) silently produced none. Only log
      // once per zone per session so this doesn't spam every
      // DEN_CHECK_INTERVAL_S.
      const zdef = deps.EXTERIOR_ZONES[currentArea];
      if ((zdef?.denSpecies?.length || zdef?.packSpecies?.length || zdef?.herbivoreSpecies?.length) && !_loggedMissingDenZones.has(currentArea)) {
        _loggedMissingDenZones.add(currentArea);
        window.__farmLog?.(`[wildlife] zone "${currentArea}" has a denSpecies/packSpecies/herbivoreSpecies pool but no den anchors in _zoneLayouts (fallback: no wild packs will spawn here this session).`, 'wildlife');
      }
      return;
    }
    for (const den of dens) {
      const key = denKeyFor(currentArea, den);
      if(den.caveSite?.inhabitant?den.caveSite.inhabitant!=='animal_den':den.isAnimalDen===false)continue;
      if (den.collapsed || den.turnoverStage === 'collapsed' || den.turnoverStage === 'ready' || den.turnoverStage === 'cleared') {
        denLastKnownAlive.set(key, false);
        pendingDenRespawn.delete(key);
        continue;
      }
      const count=population?.count(key);
      if(count!=null){
        // Sheltered native packs and active cavern defenders must never get an extra exterior copy.
        if(count>0&&!window.HarlyaoNightMarch?.hasShelteredNativePack?.(key)){
          if(!population.inside(key)){const placed=spawnPackAtDen(currentArea,den,key,count);population.consume(key,placed);if(placed>0)denEverSpawned.add(key);}
        }
        continue;
      }
      const alive = isDenPackAlive(key);

      if (alive) { denLastKnownAlive.set(key, true); continue; }

      if (!denEverSpawned.has(key)) {
        // Never populated (fresh zone/den) — seed immediately, no wait.
        denEverSpawned.add(key);
        denLastKnownAlive.set(key, false);
        spawnPackAtDen(currentArea, den, key);
        continue;
      }

      if (denLastKnownAlive.get(key) !== false) {
        // Alive as of the last check (or never checked while alive) and
        // empty now — just got wiped. Start waiting for the next day
        // instead of refilling on the spot.
        denLastKnownAlive.set(key, false);
        pendingDenRespawn.add(key);
        continue;
      }

      if (pendingDenRespawn.has(key)) continue; // still waiting for the next day

      // Already known empty, and no longer pending — the day turned
      // over since this den was wiped (see game.js's advanceDay()).
      // Move in a fresh pack now, species re-rolled from the zone's pool.
      spawnPackAtDen(currentArea, den, key);
    }
  }

  // Drenkirra nest trees: drenkirra no longer den underground (see
  // EXTERIOR_ZONES.map_southern_cloud_forest's now-empty herbivoreSpecies
  // pool) — instead a ground pack gathers at the base of a shadewood tree
  // that rolled a climbable branch (see climb-system.js's branch registry,
  // populated by game.js as each tree instance is placed), with the
  // Nestmother stationed directly on the branch itself. Mirrors
  // ensureCurrentZoneDenPacks' wipe/respawn-next-day bookkeeping, keyed by
  // tree tile instead of den id since there's no den anchor here.
  const nestTreeEverSpawned = new Set();
  const pendingNestTreeRespawn = new Set();
  const nestTreeLastKnownAlive = new Map();
  const NEST_TREE_ZONE_ID = 'map_southern_cloud_forest';
  // The UPPER BOUND on how many nest trees a zone can ever have, not a
  // fraction of however many climbable branches happen to exist — a dense
  // shadewood forest can easily carry hundreds of registered branches (see
  // foliage-generator.js's climbBranchChance, rolled per shared tree shape,
  // so it's common for most trees in the zone to have one), and spawning a
  // full pack + Nestmother at every one of them independently blew up
  // hostileObjects into the hundreds the moment the zone loaded — the cause
  // of the severe slowdown entering this zone. eligibleNestBranches further
  // clamps this down to the zone's own actual den count so nests end up
  // about as common as gar-wolf dens, not just nominally capped at the
  // same number.
  const NEST_TREE_MAX_PER_ZONE = 5;
  const NEST_TREE_MIN_SEPARATION_TILES = 72; // Used to keep different Drenkirra families in distinct forest regions instead of filling the arrival chunk with every nest.
  const NEST_PACK_SIZE_MIN = 2;
  const NEST_PACK_SIZE_MAX = 4;
  // Cache stable tile keys, not branch object identities: chunk streaming
  // destroys and recreates branch objects as chunks unload/reload.
  const _nestTreeSelectionCache = new Map(); // zoneId -> [{ key, col, row, branch }], incrementally filled as distant chunks stream in.

  function branchTileKey(branch) { return `${branch.col},${branch.row}`; }
  function nestTreeKeyFor(zoneId, branch) { return `${zoneId}:nesttree:${branchTileKey(branch)}`; }

  function nestTreeTargetCount(zoneId) {
    const denCount = deps.zoneLayouts.get(zoneId)?.dens?.length || 0; // Used to keep the final nest population comparable to this generated zone's real den population.
    return Math.max(1, Math.min(NEST_TREE_MAX_PER_ZONE, denCount || NEST_TREE_MAX_PER_ZONE));
  }

  function nestBranchDistanceTiles(a, b) {
    return Math.hypot(Number(a?.col) - Number(b?.col), Number(a?.row) - Number(b?.row));
  }

  function nestBranchScore(zoneId, branch) {
    const rng = window.WildernessMapGenerator?.makeRng?.(`${zoneId}_nesttree_${branch.col}_${branch.row}`); // Used to make the winning tree within each newly explored region stable for this generated map.
    return rng ? rng() : deps.rnd();
  }

  function extendScatteredNestSelection(zoneId, branches, selected, targetCount) {
    if (selected.length >= targetCount) return selected;
    const selectedKeys = new Set(selected.map(entry => entry.key)); // Used to reject already-selected trees when their streamed branch objects are rebuilt.
    const candidates = branches
      .filter(branch => !selectedKeys.has(branchTileKey(branch)))
      .map(branch => ({ branch, key: branchTileKey(branch), score: nestBranchScore(zoneId, branch) }))
      .sort((a, b) => a.score - b.score || a.key.localeCompare(b.key));

    for (const candidate of candidates) {
      if (selected.length >= targetCount) break;
      if (selected.some(entry => nestBranchDistanceTiles(entry, candidate.branch) < NEST_TREE_MIN_SEPARATION_TILES)) continue;
      const entry = {
        key: candidate.key,
        col: candidate.branch.col,
        row: candidate.branch.row,
        branch: candidate.branch,
      }; // Retains tile coordinates after this chunk unloads so later selections still respect the same world-space spacing.
      selected.push(entry);
      selectedKeys.add(entry.key);
      window.__farmLog?.(`[wildlife] scattered Drenkirra nest selected at (${entry.col},${entry.row}) (${selected.length}/${targetCount}; min separation ${NEST_TREE_MIN_SEPARATION_TILES} tiles).`, 'wildlife');
    }
    return selected;
  }

  function isNestTreeAlive(key) {
    for (const c of deps.hostileObjects) if (c.nestTreeKey === key && c.health > 0) return true;
    return false;
  }

  // Deterministic per-tree scores keep each streamed region's choice stable.
  // Selection is extended instead of finalized on the first call because the
  // wilderness streamer initially builds only the player's 16x16 arrival
  // chunk. A fixed separation prevents that first local branch registry (or
  // any later resident 3x3/5x5 chunk neighborhood) from claiming every nest.
  function rebindStreamedNestBranch(zoneId, entry, liveBranch) {
    const prior = entry.branch;
    if (!prior || prior === liveBranch) return;
    if (prior.felled) liveBranch.felled = true;
    if (prior.nest && (!liveBranch.nest || prior.nest.fallen)) liveBranch.nest = prior.nest;
    const key = nestTreeKeyFor(zoneId, liveBranch);
    for (const creature of deps.hostileObjects) {
      if (creature.nestTreeKey !== key || creature.onBranch !== prior) continue;
      creature.onBranch = liveBranch;
      const t = Math.max(0, Math.min(1, Number(creature.branchT) || 0));
      creature.x = liveBranch.baseX + (liveBranch.tipX - liveBranch.baseX) * t;
      creature.y = liveBranch.baseY + (liveBranch.tipY - liveBranch.baseY) * t;
      creature.branchSurfaceY = liveBranch.baseWorldY + (liveBranch.tipWorldY - liveBranch.baseWorldY) * t;
    }
    entry.branch = liveBranch;
  }

  function eligibleNestBranches(zoneId) {
    const branches = (window.ClimbSystem?.debugBranchesFor?.(zoneId) || []).filter(branch => !branch.felled);
    let selected = _nestTreeSelectionCache.get(zoneId);
    if (!selected) {
      selected = [];
      _nestTreeSelectionCache.set(zoneId, selected);
    }
    extendScatteredNestSelection(zoneId, branches, selected, nestTreeTargetCount(zoneId));

    const liveByKey = new Map(branches.map(branch => [branchTileKey(branch), branch]));
    const liveSelected = [];
    for (const entry of selected) {
      const liveBranch = liveByKey.get(entry.key);
      if (!liveBranch) continue;
      rebindStreamedNestBranch(zoneId, entry, liveBranch);
      liveSelected.push(liveBranch);
    }
    return liveSelected;
  }

  function spawnNestAtBranch(zoneId, branch, key) {
    const nestMotherConfig = deps.DEN_MOTHER_DEFS?.drenkirra;
    const motherKey = nestMotherConfig?.creatureKey;
    const motherDef = motherKey ? deps.CREATURE_DB[motherKey] : null;
    if (!motherDef) {
      window.__farmLog?.(`[wildlife] ${key}: no drenkirra Nestmother configured (DEN_MOTHER_DEFS.drenkirra missing) — nest tree left empty.`, 'warn');
      return;
    }
    const midX = (branch.baseX + branch.tipX) / 2, midY = (branch.baseY + branch.tipY) / 2;
    const midWorldY = (branch.baseWorldY + branch.tipWorldY) / 2;
    const midT = 0.5;
    const motherFamily = denGenotypeFamily(motherKey);
    const nestGenotype = motherFamily ? getOrMakeDenGenotype(key, motherFamily) : null;
    const wildlifeTier = getOrMakeDenDangerTier(key, motherFamily || motherKey, nestGenotype, zoneId, branch.baseX / deps.TILE, branch.baseY / deps.TILE);
    const nestRng = window.WildernessMapGenerator?.makeRng?.(key + '_nestcount') || deps.rnd;
    const clutchCfg = window.SCRATCHBONES_CONFIG?.game?.wildlife?.nestClutch || {};
    const clutchMin = Math.max(1, Math.floor(Number(clutchCfg.min) || 1));
    const clutchMax = Math.max(clutchMin, Math.floor(Number(clutchCfg.max) || clutchMin));
    const itemKey = deps.DEN_MOTHER_ITEM_KEYS?.[motherKey];
    const remaining = clutchMin + Math.floor(nestRng() * (clutchMax - clutchMin + 1));

    // Nestmother — stationed directly on the branch (skips the scripted
    // climb animation; she's simply placed there), ready to fire her
    // caustic pellet down at anyone approaching the tree. onBranch/branchT
    // plug her into the same 1D-movement/fall-to-ground-knockback rules a
    // climbed-up player gets (see climb-system.js/game.js's applyKnockback).
    const mother = deps.makeCreatureEntity(motherKey, midX, midY, {
      homeX: midX, homeY: midY, state: 'idle', isDenMother: true, nestTreeKey: key, wildlifeTier,
      genotype: nestGenotype,
      wildlifeRole: 'prey', // Drenkirra Nestmothers remain prey ecology even though they defend their nest.
    });
    if (!mother) {
      window.__farmLog?.(`[wildlife] ${key}: makeCreatureEntity("${motherKey}") returned null — nest tree left empty.`, 'wildlife');
      return;
    }
    // updateCreatureMesh reads onBranch/branchSurfaceY every frame (mirrors
    // the player's climbSurfaceY/branchSurfaceY override) to place her at
    // the branch's height instead of terrain-follow.
    mother.onBranch = branch;
    mother.branchT = midT;
    mother.branchSurfaceY = midWorldY;
    deps.hostileObjects.add(mother);

    // Ground pack — same size range as a den's exterior pack, scattered
    // around the tree's base instead of a den footprint's center.
    const zoneData = deps.zoneLayouts.get(zoneId);
    const count = NEST_PACK_SIZE_MIN + Math.floor(deps.rnd() * (NEST_PACK_SIZE_MAX - NEST_PACK_SIZE_MIN + 1));
    let spawned = 0;
    for (let i = 0; i < count; i++) {
      const angle = deps.rnd() * Math.PI * 2;
      const dist = deps.TILE * (0.8 + deps.rnd() * 1.6);
      const x = branch.baseX + Math.cos(angle) * dist, y = branch.baseY + Math.sin(angle) * dist;
      // Same nestGenotype the Nestmother above got — guards should carry
      // her colors/patterns, not spawn plain (makeCreatureEntity only
      // recolors a creature when opts.genotype is present).
      const opts = { homeX: branch.baseX, homeY: branch.baseY, state: 'idle', nestTreeKey: key, wildlifeTier, genotype: nestGenotype, wildlifeRole: 'prey' };
      assignWildlifeStation(opts, zoneData, branch.baseX, branch.baseY, true);
      const position = herdSpawnPosition(x, y); // Ground guards cannot inherit the Nestmother's elevated placement exemption.
      if (!position) continue;
      const creature = deps.makeCreatureEntity('drenkirra', position.x, position.y, opts);
      if (creature) { deps.hostileObjects.add(creature); spawned++; }
    }

    // Store the branch objective on the registered branch itself so the
    // climb system can resolve its 3D focus box without a second registry.
    branch.nest = itemKey ? {
      id: key, areaId: zoneId, x: midX, y: midY, worldY: midWorldY,
      itemKey, liveBirth: !!nestMotherConfig?.liveBirth, remaining,
      genotype: nestGenotype, mesh: null,
      interactionCollider: { halfWidth: 0.55, bottomOffset: -0.15, topOffset: 0.65 },
    } : null;
    if (!itemKey) {
      window.__farmLog?.(`[wildlife] Nestmother "${motherKey}" has no configured nest reward; branch collection is disabled.`, 'warn');
    }

    // Branch-nest furniture, centered where the Nestmother sits.
    const zi = deps.zoneScenes?.get(zoneId);
    if (zi?.scene && window.ProceduralFurniture) {
      const col = midX / deps.TILE - 0.5, row = midY / deps.TILE - 0.5;
      const rotYDeg = Math.atan2(branch.tipY - branch.baseY, branch.tipX - branch.baseX) * 180 / Math.PI;
      const result = deps.makeDecorativeFurnitureMesh?.(col, row, 'nestBranch', zi.scene, zoneId, rotYDeg);
      if (result) {
        result.mesh.position.y += midWorldY;
        if (branch.nest) branch.nest.mesh = result.mesh;
      }
    }

    if (isLocalListenerZone(zoneId)) deps.showToast(`${motherDef.label || 'A drenkirra Nestmother'} is nesting nearby.`, false);
  }

  // Nest trees are chosen on the zone's first frame; bandit camps stamp later and clear the trees under their
  // footprint. Camps stay clear of chosen nest trees (nestTreeAvoidPoints), and a camp that still clears one, such as
  // a saved camp restamped on its old footprint, retires the nest and its family here so nothing is left hanging in
  // the air; the next nest pass picks a standing tree and spawns a new family there.
  function nestTreeAvoidPoints(zoneId, minDistance) {
    if (!(minDistance > 0)) return [];
    return (_nestTreeSelectionCache.get(zoneId) || []).map(entry => ({ col: entry.col + 0.5, row: entry.row + 0.5, minDistance }));
  }
  function onFloraCleared(zoneId, tiles) {
    const selected = _nestTreeSelectionCache.get(zoneId);
    if (!selected?.length || !tiles?.length) return 0;
    const cleared = new Set(tiles.map(t => `${t.x},${t.y}`));
    let retired = 0;
    for (let i = selected.length - 1; i >= 0; i--) {
      const entry = selected[i];
      if (!cleared.has(entry.key)) continue;
      selected.splice(i, 1); // The next ensureCurrentZoneNestTrees pass selects a standing tree in its place.
      const key = `${zoneId}:nesttree:${entry.key}`;
      const nest = entry.branch?.nest;
      if (nest?.mesh) { nest.mesh.parent?.remove(nest.mesh); nest.mesh = null; }
      if (entry.branch) entry.branch.nest = null;
      for (const creature of [...deps.hostileObjects]) {
        if (creature.nestTreeKey !== key || creature.health <= 0) continue; // Corpses stay lootable.
        deps.hostileObjects.delete(creature);
        deps.despawnCreature?.(creature); // The replacement nest brings its own family; never two packs for one nest slot.
      }
      nestTreeEverSpawned.delete(key); pendingNestTreeRespawn.delete(key); nestTreeLastKnownAlive.delete(key);
      retired++;
      window.__farmLog?.(`[wildlife] Drenkirra nest at (${entry.col},${entry.row}) retired: its tree was cleared for a camp.`, 'wildlife');
    }
    return retired;
  }

  function ensureCurrentZoneNestTrees() {
    const currentArea = deps.getCurrentArea();
    if (currentArea !== NEST_TREE_ZONE_ID) return;
    for (const branch of eligibleNestBranches(currentArea)) {
      const key = nestTreeKeyFor(currentArea, branch);
      const alive = isNestTreeAlive(key);

      if (alive) { nestTreeLastKnownAlive.set(key, true); continue; }

      if (!nestTreeEverSpawned.has(key)) {
        nestTreeEverSpawned.add(key);
        nestTreeLastKnownAlive.set(key, false);
        spawnNestAtBranch(currentArea, branch, key);
        continue;
      }

      if (nestTreeLastKnownAlive.get(key) !== false) {
        nestTreeLastKnownAlive.set(key, false);
        pendingNestTreeRespawn.add(key);
        continue;
      }

      if (pendingNestTreeRespawn.has(key)) continue; // still waiting for the next day

      spawnNestAtBranch(currentArea, branch, key);
    }
  }

  // Player-facing toasts are for the zone the LOCAL player is in. During a co-op remote-area tick `getCurrentArea()` is
  // swapped to the guest's zone, so compare with the listener's real area instead (js/remote-area-tick.js).
  const isLocalListenerZone = zoneId => zoneId === (window.AreaScope?.listenerArea?.() ?? deps.getCurrentArea());

  const tothalWildlifeShelterZones = new Set(); // Wilderness zones holding temporary roaming-animal shelter assignments.
  function updateTothalWildlifeShelter(zoneId) {
    if (!deps._isZoneArea(zoneId)) return false; // Only the four generated wilderness zones participate.
    const storm = !!window.TothalBlizzard?.isShelteringFor?.(zoneId);
    if (!storm && !tothalWildlifeShelterZones.has(zoneId)) return false; // No actor scan during the other 27 days of ordinary weather.
    let dens = null; // Resolve viable den entrances only when a roaming animal needs a new shelter.
    for (const c of deps.hostileObjects) {
      const prior = c?._tothalStormShelter; // Temporary den metadata belongs to the specific zone and only this storm.
      if (!storm) {
        if (!prior || prior.zoneId !== zoneId) continue;
        // Only undo a den key that still belongs to our temporary blizzard assignment.
        // A moved animal may legitimately acquire another zone's native den while away.
        if (c.denKey === prior.temporaryDenKey) {
          c.denKey = prior.denKey; c.denEntranceX = prior.denEntranceX; c.denEntranceY = prior.denEntranceY;
        }
        if (c.areaId === zoneId) {
          if (c.health > 0) {
            if (c.state === 'return' || c.state === 'idle') c.state = prior.state || 'idle';
            if (c._denHidden) {
              c._denHidden = !!prior.denHidden; // Don't undo pre-existing den visibility or force a distant LOD portrait on-screen.
              if (c.avatarRef?.group) c.avatarRef.group.visible = prior.avatarVisible ?? true;
              if (c.groundShadow && typeof prior.shadowVisible === 'boolean') c.groundShadow.visible = prior.shadowVisible;
            }
          }
        }
        delete c._tothalStormShelter; // Dead and moved animals must not retain an orphaned snapshot after the one-time clear pass.
        continue;
      }
      if (c.areaId !== zoneId || c.health <= 0 || c.isCompanion || c.isBandit || c.banditCompanion
        || c.isTribeHunter || c.isPorakanekiHunter || c.tzatzulCapturedBy
        || c.isWildPingdort || c.tzatzulRoostId || c.hiveKey) continue; // Native nest/hive owners handle flyers; do not steal their perch state with a temporary den.
      if (prior) {
        if (!c._denHidden && c.state !== 'return') { // Ordinary daytime AI must not resume a hunt before the blizzard subsides.
          c.targetCreature = null; c.targetPlayer = false; c.state = 'return';
        }
        continue;
      }
      if (c.denKey) {
        if (c._denHidden) continue; // Already indoors; do not disturb an existing den resident.
        c._tothalStormShelter = {
          zoneId, nativeDen: true, temporaryDenKey: c.denKey, denKey: c.denKey,
          denEntranceX: c.denEntranceX, denEntranceY: c.denEntranceY, state: c.state,
          denHidden: !!c._denHidden, avatarVisible: c.avatarRef?.group?.visible,
          shadowVisible: c.groundShadow?.visible,
        }; // Native residents already have the correct cave: issue a return order without borrowing another den.
        tothalWildlifeShelterZones.add(zoneId);
        c.targetCreature = null; c.targetPlayer = false; c.state = 'return';
        continue;
      }
      if (dens === null) {
        // Cache entrance coordinates for this scan, not across map regeneration or den collapse.
        dens = [];
        for (const den of deps.zoneLayouts.get(zoneId)?.dens || []) {
          if (den.collapsed || den.turnoverStage === 'collapsed') continue;
          const x = den.mouthAnchor ? (den.mouthAnchor.x + 0.5) * deps.TILE : (den.x + (den.w || 1) * 0.5) * deps.TILE;
          const y = den.mouthAnchor ? (den.mouthAnchor.y + 0.5) * deps.TILE : (den.y + (den.h || 1) * 0.5) * deps.TILE;
          dens.push({ den, x, y });
        }
      }
      if (!dens.length) continue; // Roaming animals need a real den entrance; never invent a map transition.
      let nearest = null, best = Infinity;
      for (const entrance of dens) {
        const dx = c.x - entrance.x, dy = c.y - entrance.y; // Squared world-space distance preserves nearest-den ordering.
        const distance = dx * dx + dy * dy;
        if (distance < best) { best = distance; nearest = entrance; }
      }
      if (!nearest) continue;
      const temporaryDenKey = denKeyFor(zoneId, nearest.den); // Distinguishes this storm's borrowed den from a later legitimate reassignment.
      c._tothalStormShelter = {
        zoneId, denKey: c.denKey, denEntranceX: c.denEntranceX, denEntranceY: c.denEntranceY, state: c.state,
        temporaryDenKey, denHidden: !!c._denHidden, avatarVisible: c.avatarRef?.group?.visible,
        shadowVisible: c.groundShadow?.visible,
      }; // A one-time snapshot restores genuine actor/LOD visibility instead of overriding the existing renderer.
      tothalWildlifeShelterZones.add(zoneId);
      c.denKey = temporaryDenKey;
      c.denEntranceX = nearest.x;
      c.denEntranceY = nearest.y;
      c.targetCreature = null; c.targetPlayer = false;
      c.state = 'return'; // Ordinary den-return path handles terrain, obstacles and the final doorway disappear.
    }
    if (!storm) tothalWildlifeShelterZones.delete(zoneId); // Restore once and retire the off-storm scan.
    return storm; // Reuse the same event decision to gate outdoor population spawning below.
  }

  function restoreTothalSheltersAfterTravel() {
    if (!tothalWildlifeShelterZones.size) return; // No allocation, scan, or calendar query on ordinary days.
    for (const shelteredZone of tothalWildlifeShelterZones) { // Prior wilderness zones must recover even when the player ends the storm elsewhere.
      if (!window.TothalBlizzard?.isShelteringFor?.(shelteredZone)) updateTothalWildlifeShelter(shelteredZone);
    }
  }

  let lastMarchSeedArea = null, lastMarchSeedLayout = null; // Cold-load population seeding runs once per loaded march region, not per frame.
  function herdWorldClock(){return {key:currentDenTurnoverIdentity().key,day:caveCivilDay()};} // The scheduler reads this only when advancing.
  function updateUnloadedHerds(dt){
    if(!deps?.herdOffAreaEnabled||!deps.herdWorldReady?.()||deps.getCutscenePreviewActive?.()||window.DevInspectTools?.enemiesFrozen?.()===true||window.CalendarSystem?.getClockAuthority?.()==='guest')return;
    window.HerdMigration?.tickUnloaded(dt,herdWorldClock,null,spawnRoamingHerd,restoreRoamingHerdMember);
  }
  function updateHostileSpawning(dt, arrivalOnly = false) {
    // Ambient wildlife spawning has no business intruding on an
    // authored cutscene once this scene finally lives on a real
    // wilderness zone map — the combat card's own wolves are added to
    // hostileObjects explicitly (see game.js's runCombat).
    const currentArea = deps.getCurrentArea();
    const pendingGeneration=deps.isZoneLayoutPending?.(currentArea); // Keep existing presentation running, suppress only new population.
    if (!pendingGeneration && currentArea !== lastTurnoverArea) { lastTurnoverArea = currentArea; finishDeferredHerdTurnovers(currentArea); processDueCaves(); }
    if (deps.getCutscenePreviewActive()) return;
    if (!pendingGeneration && window.HarlyaoNightMarch?.suppressesExterior?.(currentArea)) {
      // On a cold first visit only, establish the usual logical packs/herds; no rigs or exterior AI run.
      // The march immediately parks them so entering a den can expose its real sheltering population.
      if (lastMarchSeedArea !== currentArea || lastMarchSeedLayout !== deps.zoneLayouts.get(currentArea)) {
        if (deps.buildZoneScene(currentArea)) {
          lastMarchSeedArea = currentArea; lastMarchSeedLayout = deps.zoneLayouts.get(currentArea);
          const population=regionalPopulation(currentArea,true);
          ensureCurrentZoneDenPacks(true,population); ensureCurrentZoneRoamingHerds(true,true,population);
          window.HarlyaoNightMarch.syncExteriorPopulation();
        }
      }
      return;
    }
    lastMarchSeedArea = null; lastMarchSeedLayout = null;
    if (!arrivalOnly) {
    window.SkeeriRuins?.update?.(dt); // Advance ruin flight before its shared pose/audio tick so stops and starts use this frame's flight state.
    window.TzatzulLiveVisuals?.tick?.(dt, currentArea);
    window.PingdortFlocks?.update?.(dt); // Wild Pingdorts use the existing updateHostileSpawning step.
    window.TzatzulFlightRuntime?.update?.(dt); // Reuses the same tick, not an additional RAF or scan.
    window.TzatzulNestEncounter?.update?.(dt); // Only the active authored nest cave is evaluated; no second RAF. // Actual dev-spawned Tzatzul get their authored body/wing rig in the existing update loop, even outside wilderness zones.
    }
    if (pendingGeneration) return;
    denCheckTimer -= dt;
    if (denCheckTimer > 0) return;
    denCheckTimer = DEN_CHECK_INTERVAL_S;
    processDueCaves();
    restoreTothalSheltersAfterTravel(); // One-time storm-end cleanup of any previous wilderness regions, not just the active map.
    const blizzardShelter = updateTothalWildlifeShelter(currentArea); // Reuse the existing two-second storm/shelter decision instead of checking the calendar twice.
    if (!deps._isZoneArea(currentArea)) return;
    if (!deps.buildZoneScene(currentArea)) return;
    if (!blizzardShelter) {
      const arrival=_zoneEntryAnimalLogPending===currentArea;
      const population=regionalPopulation(currentArea,arrival);
      ensureCurrentZoneDenPacks(arrival,population);
      ensureCurrentZoneRoamingHerds(false,arrival,population);
      ensureCurrentZoneNestTrees();
      recoverEmbeddedGroundWildlife(currentArea); // Same cadence as population, never during storm shelter.
      window.TzatzulFlightRuntime?.ensureZone?.(currentArea); // Cliff birds spawn only where elevated natural ledge geometry exists.
      window.PingdortFlocks?.ensureZone?.(currentArea); // Exactly three birds per fertile nest in Cloud Forest and Eastern Mire.
      window.HoneyfuzzleHives?.ensureCurrentZone(); // Swarms come out of their hive stumps by day (js/honeyfuzzle-hives.js).
    } // Existing animals can reach shelter; no new exterior populations appear after that pass while it is snowing.
    window.BanditCamps.ensureCurrentZoneCamps(); // Still stamp tent camps; their initial guards now emerge after the storm.
    if (_zoneEntryAnimalLogPending === currentArea) {
      _zoneEntryAnimalLogPending = null;
      window.MobileRenderBudget?.checkpoint?.('zone-populated'); // Captures the entry spike before a later page-process crash can discard diagnostics.
      let alive = 0;
      for (const c of deps.hostileObjects) if (c.health > 0 && c.areaId === currentArea) alive++;
      window.__farmLog?.(`[wildlife] entered "${currentArea}": ${alive} living animal${alive === 1 ? '' : 's'} present.`, 'wildlife');
    }
  }

  // Leaving a protected wilderness region releases already-queued cave renewals; entry alone never starts a timer.
  function onZoneEntered(mapId) {
    finishDeferredHerdTurnovers(mapId); // Handles zone exits even when entry happens before the next wildlife update.
    processDueCaves();
    denCheckTimer = 0;
    _zoneEntryAnimalLogPending = mapId;
  }

  // Debug/verification readout for "nest trees should be about as common
  // as gar-wolf dens" (see eligibleNestBranches' den-count clamp above) —
  // surfaced in the 🧬 Wildlife dev tab (js/wildlife-debug-panel.js) so
  // that claim is checkable against a live zone/seed instead of taken on
  // faith. nestTreeCap is the already-den-clamped resolved count for this
  // zone this session (<= NEST_TREE_MAX_PER_ZONE), not the flat constant.
  function denNestCensus(zoneId) {
    const denCount = deps.zoneLayouts.get(zoneId)?.dens?.length || 0;
    const selectedNestBranches = eligibleNestBranches(zoneId);
    const selectedNestTrees = _nestTreeSelectionCache.get(zoneId) || []; // Used to distinguish the generation-wide selection from only the branches resident in streamed chunks right now.
    let nestTreesAlive = 0;
    for (const branch of selectedNestBranches) {
      if (isNestTreeAlive(nestTreeKeyFor(zoneId, branch))) nestTreesAlive++;
    }
    return {
      denCount,
      nestTreeCap: nestTreeTargetCount(zoneId),
      nestTreesSelected: selectedNestTrees.length,
      nestTreesResident: selectedNestBranches.length,
      nestTreesAlive,
      minimumSeparationTiles: NEST_TREE_MIN_SEPARATION_TILES,
      selectedNestTiles: selectedNestTrees.map(entry => ({ col: entry.col, row: entry.row })),
    };
  }

  function ecologyCensus(zoneId = deps?.getCurrentArea?.()) {
    const layout = deps?.zoneLayouts?.get?.(zoneId);
    if (!layout) return {zoneId,known:false,reason:'wilderness zone has not generated an animal den layout'};
    const animalDenIds = new Set((layout.caveAnchors || layout.dens || [])
      .filter(den=>den?.caveSite?.inhabitant ? den.caveSite.inhabitant === 'animal_den' : den?.isAnimalDen !== false)
      .map(den=>String(den.id))); // Match denSpeciesAllocation's animal-only filter; inhabited cave sites aren't animal nests.
    const dens = denCensus(zoneId).filter(den=>animalDenIds.has(den.denId));
    const bySpecies = {};
    for (const den of dens) {
      const kind = den.species || 'unassigned';
      const row = bySpecies[kind] ||= {total:0,available:0,aliveDenResidents:0};
      row.total++;
      if (den.stage !== 'collapsed') row.available++;
      row.aliveDenResidents += den.alive;
    }
    const config = deps.EXTERIOR_ZONES?.[zoneId] || {};
    const herdSpecies = Array.isArray(config.roamingHerdSpecies) ? config.roamingHerdSpecies : []; // Preserve duplicate configured species as authored selection weights.
    const herdSlots = herdSpecies.length ? Math.max(1,Math.floor(Number(config.roamingHerdCount)||1)) : 0; // ensureCurrentZoneRoamingHerds always allocates at least one normal slot for a nonempty pool.
    const foragerSpecies = Array.isArray(config.roamingForagerSpecies) ? config.roamingForagerSpecies : []; // Extra forager slots are guaranteed, rather than random draws from the normal herd pool.
    const foragerSlots = foragerSpecies.length ? Math.max(1,Math.floor(Number(config.roamingForagerCount)||1)) : 0;
    const foragerSpeciesSlots = {}; // Count the exact repeating index % pool.length distribution used during extra-slot spawning.
    for (let index=0;index<foragerSlots;index++) {
      const kind = foragerSpecies[index%foragerSpecies.length];
      foragerSpeciesSlots[kind] = (foragerSpeciesSlots[kind] || 0) + 1;
    }
    const herdSpeciesChance = {};
    for (const species of herdSpecies) herdSpeciesChance[species] = (herdSpeciesChance[species]||0) + 1/herdSpecies.length;
    const treeSelection = _nestTreeSelectionCache.get(zoneId); // Actual Drenkirra branch decisions; don't force eligibleNestBranches and accidentally change stream-time nest placement.
    const treeNestSites = treeSelection ? {known:true,selected:treeSelection.length,
      alive:treeSelection.filter(tree=>isNestTreeAlive(nestTreeKeyFor(zoneId,tree))).length} : {known:false,selected:null,alive:null};
    const pingdort = window.PingdortFlocks?.debugSnapshot?.()?.habitats?.find(h=>h.area===zoneId);
    const pingdortNests = pingdort ? {known:true,sites:pingdort.nests?.length || 0,
      remainingEggs:(pingdort.nests || []).reduce((sum,n)=>sum+Math.max(0,Number(n.remaining)||0),0)} : {known:false,sites:null,remainingEggs:null};
    const roost = window.TzatzulCliffSites?.snapshot?.()?.areas?.find(a=>a.area===zoneId);
    const tzatzulRoosts = roost ? {known:true,sites:roost.count} : {known:false,sites:null};
    const hiveData = zoneId === deps.getCurrentArea?.() ? window.HoneyfuzzleHives?.census?.() : null;
    const honeyfuzzleHives = hiveData?.zoneId === zoneId ? {known:true,sites:hiveData.hives.length,
      standing:hiveData.hives.filter(h=>h.standing).length} : {known:false,sites:null,standing:null};
    const surfaceNestSources = {drenkirraTreeNests:treeNestSites,pingdortNests,tzatzulRoosts,honeyfuzzleHives}; // Different nest owners publish independent real counts; unloaded types remain unknown.
    const mapTiles = Number(layout.cols)*Number(layout.rows); // Per generated-zone tile density, not a per-encounter probability.
    return {zoneId,known:true,animalDens:dens.length,bySpecies,
      mapTiles:Number.isFinite(mapTiles) && mapTiles > 0 ? mapTiles : null,
      densPerMapTile:Number.isFinite(mapTiles) && mapTiles > 0 ? dens.length/mapTiles : null,
      denSpeciesChance:Object.fromEntries(Object.entries(bySpecies).map(([kind,row])=>[kind,dens.length?row.total/dens.length:null])),
      roamingHerdSlots:herdSlots,roamingSpeciesChancePerSlot:herdSpeciesChance,
      roamingForagerSlots:foragerSlots,roamingForagerSpeciesSlots:foragerSpeciesSlots, // These are deterministic authored slots, not independent random selection chances.
      nestTreeTarget:Math.max(1,Math.min(NEST_TREE_MAX_PER_ZONE,dens.length || NEST_TREE_MAX_PER_ZONE)),
      surfaceNestSources,
      certainty:'real generated den roster; surface-herd species odds conditioned on each spawn slot',
      caution:'Wildlife population alive right now is not the same as world-wide encounter or capture success'};
  }

  // Co-op remote-area tick (js/remote-area-tick.js): populate `currentArea` (an AreaScope-swapped guest zone) the way the
  // den check does, minus camps/ticking UI. Callers must already have the zone's scene built.
  function populateZone(arrival = false) {
    const currentArea = deps.getCurrentArea();
    if (window.HarlyaoNightMarch?.suppressesExterior?.(currentArea)) return false; // Remote co-op population uses the same policy.
    if (!deps._isZoneArea(currentArea) || !deps.buildZoneScene(currentArea)) return false;
    if(deps.isZoneLayoutPending?.(currentArea)||window.TothalBlizzard?.isShelteringFor?.(currentArea))return false;
    const population=regionalPopulation(currentArea,arrival);
    ensureCurrentZoneDenPacks(arrival,population);
    ensureCurrentZoneRoamingHerds(false,arrival,population);
    ensureCurrentZoneNestTrees();
    if (!window.TothalBlizzard?.isShelteringFor?.(currentArea)) recoverEmbeddedGroundWildlife(currentArea); // Arrival population also runs in a guest's scoped area.
    window.TzatzulFlightRuntime?.ensureZone?.(currentArea);
    window.PingdortFlocks?.ensureZone?.(currentArea);
    return true;
  }

  window.WildlifeSpawn = {
    init,
    populateZone,
    applyWildlifeSkirmishDamage,
    isLethalWildlifeEncounter,
    skirmishHealthFloor,
    denKeyFor,
    denCavernMapId,
    denCavernZoneOf: (mapId) => _denCavernZoneOf.get(mapId),
    denSpeciesFor,
    denResidentSpeciesFor,
    nestingSpeciesAudit,
    denCensus,
    ecologyCensus,
    advanceRegionalDay, captureRegionalEcology, regionalClockRestore,
    invalidateRegionalEcology:()=>{regional?.reset();regionalIdentity=null;regionalLayouts.clear();},
    regionalCensus:()=>regionalIdentity===currentDenTurnoverIdentity().key?(regional?.census(cohortRoster().live)||[]):[],
    regionalFood:zone=>regionalIdentity===currentDenTurnoverIdentity().key?(regional?.food(zone)??null):null,
    regionalExpeditionBlocked:(zone,tribe,day,slot)=>!!regional&&regionalIdentity===currentDenTurnoverIdentity().key&&(regional?.expeditionBlocked(zone,tribe,day,slot)||false),
    regionalDenPopulation:(zone,denId)=>{
      if(regionalIdentity!==currentDenTurnoverIdentity().key)return null;
      const g=regional?.group(zone,denKeyFor(zone,{id:denId}));
      return g?g.reserve+(g.lastLive||0):null;
    },
    deliverFestivalAnimalReleases, // Explicitly callable from on-device wildlife debug/tests.
    get lastFestivalRelease() { return lastFestivalRelease && {...lastFestivalRelease}; },
    denKeyForCavern,
    marchShelterScene: area => denKeyForCavern(area) ? deps?.buildingScenes?.get(area) : null, // Published, fully built den only.
    denGenotypeFamily,
    getOrMakeDenGenotype,
    getOrMakeDenDangerTier,
    getDenGenotypes: () => _denGenotypes,
    denTurnoverDebug,
    denTurnoverStateForCavern,
    updateDenClutchState,
    enterCave,
    advanceCaveMidnight,
    caveReviewStatuses,
    onDenMotherDeath,
    forgetZoneDenState,
    isDenPackAlive,
    updateHostileSpawning,
    updateUnloadedHerds, // Called from the existing authoritative world simulation loop.
    prepareArrival: () => { if (_zoneEntryAnimalLogPending === deps.getCurrentArea()) updateHostileSpawning(0,true); }, // Due entry population, no flight simulation or extra clock.
    onZoneEntered,
    isEmbeddedPlateauCenter,
    isOrdinaryGroundWildlife,
    resolveGroundSpawnPosition: herdSpawnPosition, // Used by den emergence and exceptional ground recovery, not airborne wildlife.
    updateTothalWildlifeShelter, // Mobile/manual diagnostic and regression hook for the shared return-to-den policy.
    restoreHerdMotherVisuals: c => c?.isHerdMother && roamingSpeciesFor(c)!=='uumkaoii-wild' ? attachRoamingHerdBabiesToMother(c, c.carriedBabyCount) : 0, // Rebuilds either species' babies after streamed visual promotion.
    denNestCensus,
    roamingHerdCensus: (zoneId = deps.getCurrentArea()) => {
      if(deps.herdMigrationEnabled&&window.HerdMigration)return window.HerdMigration.census(zoneId);
      const zdef = deps.EXTERIOR_ZONES?.[zoneId] || {};
      const herdCount = Math.max(0, Math.floor(Number(zdef.roamingHerdCount) || 0));
      const herds = [];
      for (let index = 0; index < herdCount; index++) {
        const herdKey = roamingHerdKeyFor(zoneId, index);
        let adults = 0, mothers = 0, babies = 0, sleeping = 0, wildlifeTier = null; // Exposed in the on-device census.
        const liveSpecies = new Set(); // Makes the mobile debug census show whether a slot actually contains Moots or Voorg-Asses.
        for (const c of deps.hostileObjects) {
          if (c.herdKey !== herdKey || c.health <= 0) continue;
          adults++;
          wildlifeTier = c.wildlifeTier ?? wildlifeTier;
          liveSpecies.add(roamingSpeciesFor(c)); // Moot Herd-Mothers count as Moots, not as Voorg-Asses.
          if (c.isHerdMother) { mothers++; babies += Math.max(0, Number(c.carriedBabyCount) || 0); }
          if (c._animalSleeping) sleeping++;
        }
        herds.push({ herdKey, adults, mothers, carriedBabies: babies, sleeping, wildlifeTier,
          species: [...liveSpecies].join(', ') || herdSpeciesBySlot.get(herdKey) || 'not yet spawned',
          pendingTurnover: deferredHerdTurnover.has(herdKey) });
      }
      return { zoneId, configuredHerds: herdCount, species: [...(zdef.roamingHerdSpecies || [])], herds };
    },
    nestTreeAvoidPoints, // Bandit camps keep their footprints off chosen Drenkirra nest trees.
    onFloraCleared, // Camps report the tree tiles they clear; nests on them are retired and re-picked.
    __test: Object.freeze({
      findCliffDenRelocationSite,
      recoverEmbeddedGroundWildlife,
      sourceScaleTileView,
      setDenFootprintOverlay,
      extendScatteredNestSelection,
      minimumNestSeparationTiles: NEST_TREE_MIN_SEPARATION_TILES,
    }),
    // Also clears pendingNestTreeRespawn — a wiped nest tree waits for the
    // next day exactly like a wiped den (see ensureCurrentZoneNestTrees),
    // so it rides the same day-advance call sites as den respawn instead of
    // needing its own.
    clearPendingDenRespawn: () => {
      pendingDenRespawn.clear();
      pendingNestTreeRespawn.clear();
      pendingRoamingHerdRespawn.clear();
      window.TzatzulFlightRuntime?.onDayAdvance?.(); // Failed/dead roosts turn over on the normal in-game day.
      processDueCaves(); // 06:00 raw-day rollover never advances the civil-midnight cave countdown.
    },
  };
})();
