(() => {
  'use strict';

  // Dev Tools: Testing Arena teleport + creature/bandit/foliage spawner
  // panel — an empty sandbox zone built for isolated combat/AI/rendering
  // testing without needing a real wilderness zone's terrain generation.
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as its sibling systems. currentArea/
  // _currentBuildingMapId are threaded as getter/setter pairs since
  // they're plain `let`s reassigned all over game.js's area-transition
  // code; farmEditMode/toggleFarmEditMode/isFarmOwner come in through deps
  // purely because _refreshEditorButtonVisibility shares one top-right UI
  // slot between the farm-editor pencil button and the dev-spawner paw
  // button and has to toggle both.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; window.DevArenaPondDummy?.init?.(injectedDeps); } // Pond + dummy NPC section now lives in js/dev-arena-pond-dummy.js.

  const DEV_ARENA_ZONE_ID = 'map_dev_arena';
  // Remembers where the player was standing before warping into the arena
  // so the same Settings button can toggle them back out again — unlike a
  // den-warp's target, the arena has no natural "return" spot of its own
  // (see EXTERIOR_ZONES.map_dev_arena's exitCol/Row comment for the
  // walk-out fallback).
  let _devArenaReturnAnchor = null;

  function _addPlayerToScene(toScene) {
    if (!toScene) return;
    toScene.add(deps.playerMesh); toScene.add(deps.playerGroundShadow);
    toScene.add(deps.toolHolder); toScene.add(deps.reticleMesh);
    toScene.add(deps.reticleCircleMesh); toScene.add(deps.reticleRingMesh);
    toScene.add(deps.reticleWavyGroup);
  }

  function teleportToDevArena() {
    if (deps.getCurrentArea() === DEV_ARENA_ZONE_ID) {
      const back = _devArenaReturnAnchor || { area: 'farm', x: (deps.COLS / 2) * deps.TILE, y: (deps.ROWS / 2) * deps.TILE };
      _devArenaReturnAnchor = null;
      window.WeatherFX?.clearDebugWeather?.('arena'); // Leaves a Dev Companion weather override alone.
      deps.startSceneTransition(() => {
        const fromScene = deps.getActiveScene();
        if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
        if (deps._isBuildingArea(deps.getCurrentArea())) deps.setCurrentBuildingMapId(null);
        deps.setCurrentArea(back.area);
        deps.player.x = back.x; deps.player.y = back.y;
        deps.player.vx = 0; deps.player.vy = 0;
        deps._snapCameraTarget();
        _addPlayerToScene(deps.getActiveScene());
        deps.refreshActionBar();
        deps.showToast('Left the Testing Arena.', true);
        deps.closeMenu();
      });
      return;
    }
    _devArenaReturnAnchor = { area: deps.getCurrentArea(), x: deps.player.x, y: deps.player.y };
    deps.startSceneTransition(() => {
      const fromScene = deps.getActiveScene();
      if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
      if (deps._isBuildingArea(deps.getCurrentArea())) deps.setCurrentBuildingMapId(null);
      deps.setCurrentArea(DEV_ARENA_ZONE_ID);
      const zdef = deps.EXTERIOR_ZONES[DEV_ARENA_ZONE_ID];
      deps.player.x = (zdef.entryCol + 0.5) * deps.TILE;
      deps.player.y = (zdef.entryRow + 0.5) * deps.TILE;
      deps.player.vx = 0; deps.player.vy = 0;
      deps._snapCameraTarget();
      _addPlayerToScene(deps.buildZoneScene(DEV_ARENA_ZONE_ID)?.scene);
      window.DevArenaPondDummy?.ensurePond?.(); // Arena pond for standing in front of / wading into (js/dev-arena-pond-dummy.js).
      deps.refreshActionBar();
      deps.showToast('Teleported to the Testing Arena — creature spawner unlocked.', true);
      deps.closeMenu();
      // Pays the mask-JSON + base/pattern sprite network fetch up front
      // instead of on the first Spawn click — a fully-patterned species
      // is over a megabyte of images, so without this the cold fetch
      // happens WHILE the first spawned creature is standing there
      // plain/undyed, which is what actually reads as "no colors" (the
      // recolor math itself is fast; the network round-trip isn't). Not
      // a blocking loading screen — just a toast so the wait is visible
      // instead of silent, since it can take a few seconds on a slow
      // connection/CDN.
      if (window.CreatureGeneticsRender) {
        deps.showToast('Warming up creature art…', true);
        window.CreatureGeneticsRender.prewarm()
          .then(() => deps.showToast('Creature art ready — spawn away.', true))
          .catch(() => {});
      }
    });
  }

  // Empty Test Room: a bare authored interior (docs/config/maps/map_i_dev_empty_room.json: a 10x10 floor, four walls, no
  // furniture, NPCs, vegetation or props). It exists to answer "can this machine reach 30 fps at all": every outdoor-only cost
  // (sky, terrain, grass, weather) is absent, so what the frame still costs is the renderer's fixed per-frame work.
  // Pressing the Settings button again warps back to where the player was.
  const EMPTY_ROOM_MAP_ID = 'map_i_dev_empty_room';
  let _emptyRoomReturnAnchor = null;
  function teleportToEmptyRoom() {
    if (deps.getCurrentArea() === EMPTY_ROOM_MAP_ID) {
      const back = _emptyRoomReturnAnchor || { area: 'farm', x: (deps.COLS / 2) * deps.TILE, y: (deps.ROWS / 2) * deps.TILE };
      _emptyRoomReturnAnchor = null;
      deps.startSceneTransition(() => {
        const fromScene = deps.getActiveScene();
        if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); fromScene.remove(deps.toolHolder); }
        deps.setCurrentBuildingMapId(deps._isBuildingArea(back.area) ? back.area : null);
        deps.setCurrentArea(back.area);
        deps.player.x = back.x; deps.player.y = back.y;
        deps.player.vx = 0; deps.player.vy = 0;
        deps._snapCameraTarget();
        _addPlayerToScene(deps.getActiveScene());
        deps.refreshActionBar();
        deps.showToast('Left the Empty Test Room.', true);
        deps.closeMenu();
      });
      return;
    }
    _emptyRoomReturnAnchor = { area: deps.getCurrentArea(), x: deps.player.x, y: deps.player.y };
    deps.startSceneTransition(() => {
      deps.enterBuilding(EMPTY_ROOM_MAP_ID, 5, 5); // Ordinary interior entry; the cached scene is kept for repeat visits.
      deps.refreshActionBar();
      deps.showToast('Empty Test Room: nothing in here. Check the frame rate; press the same Settings button to leave.', true);
      deps.closeMenu();
    });
  }

  // Wilderness Chunk Lab: a real (procedurally generated, chunk-streamed)
  // wilderness zone sized down to a few chunks instead of a full 200x200-tile
  // zone — see EXTERIOR_ZONES.map_wilderness_lab and game.js's
  // regenerateWildernessLab for why. Toggle in/out exactly like
  // teleportToDevArena above; regenerateWildernessLabInPlace additionally lets
  // it be rebuilt over and over without leaving, so the existing "Show Chunk
  // Grid"/"Audit Loaded Chunks" debug tools and the Performance Profiler's
  // live GPU geometry/texture counts have a cheap, repeatable way to check
  // whether anything fails to get released across a chunk unload/rebuild.
  const WILDERNESS_LAB_ZONE_ID = 'map_wilderness_lab';
  let _wildernessLabReturnAnchor = null;

  function _wildernessLabChunksPerSide() {
    const raw = Number(document.getElementById('devWildernessLabSize')?.value) || 1;
    return Math.max(1, Math.min(8, Math.round(Math.sqrt(raw))));
  }

  function teleportToWildernessLab() {
    if (deps.getCurrentArea() === WILDERNESS_LAB_ZONE_ID) {
      const back = _wildernessLabReturnAnchor || { area: 'farm', x: (deps.COLS / 2) * deps.TILE, y: (deps.ROWS / 2) * deps.TILE };
      _wildernessLabReturnAnchor = null;
      deps.startSceneTransition(() => {
        const fromScene = deps.getActiveScene();
        if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
        if (deps._isBuildingArea(deps.getCurrentArea())) deps.setCurrentBuildingMapId(null);
        deps.setCurrentArea(back.area);
        deps.player.x = back.x; deps.player.y = back.y;
        deps.player.vx = 0; deps.player.vy = 0;
        deps._snapCameraTarget();
        _addPlayerToScene(deps.getActiveScene());
        deps.refreshActionBar();
        deps.showToast('Left the Wilderness Chunk Lab.', true);
        deps.closeMenu();
      });
      return;
    }
    if (!deps.regenerateWildernessLab(_wildernessLabChunksPerSide())) {
      deps.showToast('Wilderness Chunk Lab failed to generate — see debug log.', true);
      return;
    }
    _wildernessLabReturnAnchor = { area: deps.getCurrentArea(), x: deps.player.x, y: deps.player.y };
    deps.startSceneTransition(() => {
      const fromScene = deps.getActiveScene();
      if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
      if (deps._isBuildingArea(deps.getCurrentArea())) deps.setCurrentBuildingMapId(null);
      deps.setCurrentArea(WILDERNESS_LAB_ZONE_ID);
      const zdef = deps.EXTERIOR_ZONES[WILDERNESS_LAB_ZONE_ID];
      deps.player.x = (zdef.entryCol + 0.5) * deps.TILE;
      deps.player.y = (zdef.entryRow + 0.5) * deps.TILE;
      deps.player.vx = 0; deps.player.vy = 0;
      deps._snapCameraTarget();
      _addPlayerToScene(deps.buildZoneScene(WILDERNESS_LAB_ZONE_ID)?.scene);
      deps.refreshActionBar();
      deps.showToast('Generated a fresh Wilderness Chunk Lab.', true);
      deps.closeMenu();
    });
  }

  function regenerateWildernessLabInPlace() {
    if (deps.getCurrentArea() !== WILDERNESS_LAB_ZONE_ID) {
      deps.showToast('Enter the Wilderness Chunk Lab first.', true);
      return;
    }
    if (!deps.regenerateWildernessLab(_wildernessLabChunksPerSide())) {
      deps.showToast('Regeneration failed — see debug log.', true);
      return;
    }
    deps.startSceneTransition(() => {
      const fromScene = deps.getActiveScene();
      if (fromScene) { fromScene.remove(deps.playerMesh); fromScene.remove(deps.playerGroundShadow); }
      const zdef = deps.EXTERIOR_ZONES[WILDERNESS_LAB_ZONE_ID];
      deps.player.x = (zdef.entryCol + 0.5) * deps.TILE;
      deps.player.y = (zdef.entryRow + 0.5) * deps.TILE;
      deps.player.vx = 0; deps.player.vy = 0;
      deps._snapCameraTarget();
      _addPlayerToScene(deps.buildZoneScene(WILDERNESS_LAB_ZONE_ID)?.scene);
      deps.refreshActionBar();
      deps.showToast('Regenerated in place — check Audit Loaded Chunks and the Performance Profiler\'s GPU geometry/texture counts for anything left over.', true);
    });
  }

  // Creatures the dev spawn menu has placed in the arena this session — a
  // separate tracking set from hostileObjects/companionObjects (which this
  // panel also adds its spawns to, so the normal AI/render tick loops pick
  // them up) purely so "Auto Kill All" only ever touches arena test
  // subjects, never a real wild pack or summoned companion.
  const _arenaSpawnedCreatures = new Set();
  let devSpawnSelectedKey = null; // set from deps.CREATURE_DB's first key on first render
  // Bandits aren't CREATURE_DB entries (see makeBanditEntity) and every
  // spawn is async (portrait render), so they're addressable in this same
  // species grid via a 'bandit:<rank>' key instead of a real CREATURE_DB
  // key — spawnDevArenaCreature/spawnDevArenaBandit branch on that prefix.
  // Camps never auto-place in the dev arena (see
  // ensureCurrentZoneBanditCamps's DEV_ARENA_ZONE_ID exclusion, same
  // reasoning as packSpecies/herbivoreSpecies being empty there) so this
  // panel is the only way to get a bandit into it.
  const DEV_SPAWN_BANDIT_RANKS = ['grunt', 'flasker', 'lieutenant', 'captain'];
  let devSpawnBanditTier = 0;

  // Porakaneki hunters aren't a CREATURE_DB entry either (see
  // porakaneki-camps-runtime.js's materializeHunter, which is the only other
  // place that builds one) — addressed via the same 'porakaneki:<rank>'
  // prefix trick the bandit buttons use. Only 'grunt' actually appears in a
  // real camp today, but reusing the existing rank/tier grid instead of a
  // bespoke single button gets tier variation for free.
  const DEV_SPAWN_PORAKANEKI_KEY = 'porakaneki:hunter';
  const DEV_SPAWN_OMGURKU_KEY = 'omgurku:hunter'; // Rival tribe hunter (compound rider + quadruped) through the same tribe spawn path.
  const DEV_SPAWN_AVENGER_KEY = 'porakaneki:avenger'; // Nazgraku-mounted Porakaneki Avenger through the same tribe spawn path.
  const DEV_SPAWN_HARLYAO_SKELETON_KEY = 'harlyao-skeleton:enemy'; // Used by the species grid and spawn dispatcher to route skeleton enemies through the dedicated Minion class instead of CREATURE_DB.
  const DEV_SPAWN_MASKBOUND_PREFIX = 'maskbound:'; // Arena-only buttons route all Maskbound guardian troop forms through MaskboundGuardianCombat.
  const DEV_SPAWN_HARLYAO_LICH_KEYS = Object.freeze({ // Testing Arena-only spellcaster buttons routed through HarlyaoLichCombat rather than CREATURE_DB.
    tothal: 'harlyao-lich:tothal',
    hronal: 'harlyao-lich:hronal',
    kanthic: 'harlyao-lich:kanthic',
  });

  // Same species FoliageGenerator builds for a real wilderness zone's
  // SHRUB tiles (see game.js's _buildZoneFloorMeshes) — spawning them here
  // lets a tree/stump's view-corridor culling and camera-occlusion fade
  // (see updateZoneVegetationCulling) get exercised and screenshotted
  // without needing an actual zone (Southern Cloud Forest's real terrain
  // alone takes a couple minutes to generate). skipOcclusionFade/scale2x
  // mirror that same switch's own per-species handling exactly, so a
  // spawned bush/shrub behaves (and doesn't fade) the same as a real one.
  const DEV_SPAWN_FOLIAGE_TYPES = {
    crownedPine: { label: 'Crowned Pine', build: (seed) => window.FoliageGenerator.buildCrownedPineMesh(seed, 0) },
    shadewood: { label: 'Shadewood', build: (seed) => window.FoliageGenerator.buildShadewoodMesh(seed, 0) },
    stump: { label: 'Old Stump', build: (seed) => window.FoliageGenerator.buildStumpMesh(seed, 0) },
    bush: { label: 'Wilderness Bush', build: (seed) => window.FoliageGenerator.buildWildernessBushMesh(seed, 0), skipOcclusionFade: true },
    shrub: { label: 'Generic Shrub', build: (seed) => window.FoliageGenerator.buildShrubMesh(seed, 0), skipOcclusionFade: true, scale2x: true },
  };
  let devSpawnFoliageSelectedKey = Object.keys(DEV_SPAWN_FOLIAGE_TYPES)[0];
  let _arenaFoliageSeedCounter = 0;
  // Separate from _arenaSpawnedCreatures — these are plain decorative
  // meshes, not AI entities, so "Clear Objects" just removes/disposes them
  // directly instead of going through damageCreature.
  const _arenaSpawnedFoliage = new Set();

  function renderDevSpawnPanel() {
    if (devSpawnSelectedKey === null) devSpawnSelectedKey = Object.keys(deps.CREATURE_DB)[0];
    const grid = document.getElementById('devSpawnSpeciesGrid');
    if (grid) {
      const creatureBtns = Object.keys(deps.CREATURE_DB).map(key => {
        const label = deps.CREATURE_DB[key].label || key;
        const active = key === devSpawnSelectedKey ? ' fed-active' : '';
        return `<button type="button" class="fed-btn${active}" data-species="${deps.esc(key)}">${deps.esc(label)}</button>`;
      });
      const banditBtns = DEV_SPAWN_BANDIT_RANKS.map(rank => {
        const key = 'bandit:' + rank;
        const label = window.BanditCombat.RANK_LABEL[rank] || rank;
        const active = key === devSpawnSelectedKey ? ' fed-active' : '';
        return `<button type="button" class="fed-btn${active}" data-species="${deps.esc(key)}">🗡️ ${deps.esc(label)}</button>`;
      });
      const porakanekiActive = DEV_SPAWN_PORAKANEKI_KEY === devSpawnSelectedKey ? ' fed-active' : '';
      const porakanekiBtn = `<button type="button" class="fed-btn${porakanekiActive}" data-species="${deps.esc(DEV_SPAWN_PORAKANEKI_KEY)}">🏹 Porakaneki Hunter</button>`;
      const omgurkuActive = DEV_SPAWN_OMGURKU_KEY === devSpawnSelectedKey ? ' fed-active' : '';
      const omgurkuBtn = `<button type="button" class="fed-btn${omgurkuActive}" data-species="${deps.esc(DEV_SPAWN_OMGURKU_KEY)}">🐎 Omgurku Hunter</button>`;
      const avengerActive = DEV_SPAWN_AVENGER_KEY === devSpawnSelectedKey ? ' fed-active' : '';
      const avengerBtn = `<button type="button" class="fed-btn${avengerActive}" data-species="${deps.esc(DEV_SPAWN_AVENGER_KEY)}">🐟 Porakaneki Avenger</button>`;
      const harlyaoSkeletonActive = DEV_SPAWN_HARLYAO_SKELETON_KEY === devSpawnSelectedKey ? ' fed-active' : ''; // Used to keep the skeleton button's selected state consistent with every other arena spawn option.
      const harlyaoSkeletonBtn = `<button type="button" class="fed-btn${harlyaoSkeletonActive}" data-species="${deps.esc(DEV_SPAWN_HARLYAO_SKELETON_KEY)}">☠️ Harlyao Skeleton</button>`; // Added to the same species grid so it works on mobile/controller through the existing panel.
      const maskboundBtns = Object.entries(window.MaskboundGuardianCombat?.troopTypes || {}).map(([type, troop]) => { // Each authored body silhouette can be tested from the same mobile species grid.
        const key = DEV_SPAWN_MASKBOUND_PREFIX + type;
        const active = key === devSpawnSelectedKey ? ' fed-active' : '';
        return `<button type="button" class="fed-btn${active}" data-species="${deps.esc(key)}">🪵 ${deps.esc(troop.label)}</button>`;
      });
      const lichBtns = Object.entries(DEV_SPAWN_HARLYAO_LICH_KEYS).map(([type, key]) => { // Three explicit arena buttons make each spell kit independently testable on mobile.
        const active = key === devSpawnSelectedKey ? ' fed-active' : ''; // Selected styling uses the existing species-grid convention.
        const label = type.charAt(0).toUpperCase() + type.slice(1); // Human-readable lich tradition shown on the button.
        return `<button type="button" class="fed-btn${active}" data-species="${deps.esc(key)}">🜏 ${deps.esc(label)} Lich</button>`;
      });
      grid.innerHTML = creatureBtns.concat(banditBtns).concat([porakanekiBtn, avengerBtn, omgurkuBtn, harlyaoSkeletonBtn], maskboundBtns, lichBtns).join('');
    }
    const tierGrid = document.getElementById('devSpawnBanditTierGrid');
    if (tierGrid) {
      tierGrid.innerHTML = Array.from({ length: (window.EnemyTierProgression?.MAX_TIER ?? 7) + 1 }, (_, index) => index).map(t => {
        const active = t === devSpawnBanditTier ? ' fed-active' : '';
        return `<button type="button" class="fed-btn${active}" data-tier="${t}">Tier ${t}</button>`;
      }).join('');
    }
    const countEl = document.getElementById('devArenaSpawnCount');
    if (countEl) countEl.textContent = String(_arenaSpawnedCreatures.size);
    const foliageGrid = document.getElementById('devSpawnFoliageGrid');
    if (foliageGrid) {
      foliageGrid.innerHTML = Object.entries(DEV_SPAWN_FOLIAGE_TYPES).map(([key, def]) => {
        const active = key === devSpawnFoliageSelectedKey ? ' fed-active' : '';
        return `<button type="button" class="fed-btn${active}" data-foliage="${deps.esc(key)}">${deps.esc(def.label)}</button>`;
      }).join('');
    }
    const foliageCountEl = document.getElementById('devArenaFoliageCount');
    if (foliageCountEl) foliageCountEl.textContent = String(_arenaSpawnedFoliage.size);
    const activeWeather = deps.getDebugWeather();
    document.querySelectorAll('#devArenaWeatherGrid [data-weather]').forEach(button => {
      button.classList.toggle('fed-active', button.dataset.weather === activeWeather);
    });
    const rainSettings = deps.getRainPlaneSettings();
    document.querySelectorAll('#devRainPlaneModeGrid [data-rain-mode]').forEach(button => {
      button.classList.toggle('fed-active', button.dataset.rainMode === rainSettings.mode);
    });
    document.querySelectorAll('#devRainPositionRuleGrid [data-rain-rule], #devRainRotationRuleGrid [data-rain-rule], #devRainScaleRuleGrid [data-rain-rule]').forEach(button => {
      button.classList.toggle('fed-active', Boolean(rainSettings[button.dataset.rainRule]));
    });
    const spacingInput = document.getElementById('devRainRowSpacing');
    const frontInput = document.getElementById('devRainFrontCount');
    const behindInput = document.getElementById('devRainBehindCount');
    const speedInput = document.getElementById('devRainSpeedMultiplier');
    if (spacingInput && document.activeElement !== spacingInput) spacingInput.value = String(rainSettings.rowSpacingTiles);
    if (frontInput && document.activeElement !== frontInput) frontInput.value = String(rainSettings.frontCount);
    if (behindInput && document.activeElement !== behindInput) behindInput.value = String(rainSettings.behindCount);
    if (speedInput && document.activeElement !== speedInput) speedInput.value = String(rainSettings.speedMultiplier);
  }

  function setArenaWeather(mode) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    if (!['clear', 'rain', 'storm'].includes(mode)) return;
    deps.setDebugWeather(mode);
    const label = mode === 'storm' ? 'Storm' : mode === 'rain' ? 'Rain' : 'Clear weather';
    deps.showToast(`${label} forced in the Testing Arena.`, true);
    renderDevSpawnPanel();
  }

  // Rolls the exact same cosmetic-gene odds a wild den pack (or a
  // farm-bought crate) gets — see makeDefaultGenotype — before placing the
  // creature, so this panel doubles as the place to confirm which
  // species' genes actually render (see CreatureGeneticsRender.SPECIES:
  // today only gar-wolf/dabinggi-hound have real cosmetic art; any other
  // species spawned here with a genotype will keep showing its plain
  // default sprite/tint instead — that's the "why don't my genes show up"
  // bug this whole panel exists to help chase down, not a spawner bug).
  function spawnDevArenaCreature(creatureKey) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    const def = deps.CREATURE_DB[creatureKey];
    if (!def) return;
    const angle = Math.random() * Math.PI * 2;
    const dist = deps.TILE * (1.5 + Math.random() * 2.5);
    const x = deps.player.x + Math.cos(angle) * dist;
    const y = deps.player.y + Math.sin(angle) * dist;
    // Roll against the "family" species (see window.CreatureGenetics.SPECIES_ALIAS) —
    // same normalization getOrMakeDenGenotype applies for wild packs — so
    // gar-wolf-alpha/den-mother variants get real pattern genes too,
    // instead of makeDefaultGenotype silently no-opping on an exact key
    // window.CreatureGenetics.PATTERN_DEFS never defines.
    const genotypeKind = window.CreatureGenetics.SPECIES_ALIAS[creatureKey] || creatureKey;
    const genotype = window.CreatureGenetics.makeDefaultGenotype(genotypeKind);
    const creature = deps.makeCreatureEntity(creatureKey, x, y, { homeX: x, homeY: y, state: 'idle', genotype });
    if (!creature) { throw new Error(`Could not spawn "${creatureKey}" — missing CREATURE_DB entry.`); }
    // The wilderness registers prey in this same combat/AI collection. Making
    // non-hostile arena animals companions excluded them from all weapon hits.
    creature.isCompanion = false;
    creature.master = null;
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const renderSupported = !!window.CreatureGeneticsRender?.SPECIES?.[genotypeKind];
    const msg = `[dev-arena] spawned ${creatureKey} #${creature.id} (aiSet=hostileObjects, genotypeKind=${genotypeKind}, renderSupported=${renderSupported}) genotype=${JSON.stringify(genotype)}`;
    window.__farmLog?.(msg, 'wildlife');
    console.log(msg);
    renderDevSpawnPanel();
  }

  // Bandit counterpart to spawnDevArenaCreature — async because building a
  // bandit's portrait avatar is (see buildBanditAvatar), and rolled
  // against devSpawnBanditTier instead of the zone-distance tier a real
  // camp would use, so every rank/tier combination in
  // bandit-gang-config.json can be spawned on demand for testing.
  async function spawnDevArenaBandit(rank, tier) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    const cfg = await window.BanditCombat.loadGangConfig();
    if (!cfg) { throw new Error('Could not spawn bandit — bandit-gang-config.json failed to load.'); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return; // player left mid-await
    const angle = Math.random() * Math.PI * 2;
    const dist = deps.TILE * (1.5 + Math.random() * 2.5);
    const x = deps.player.x + Math.cos(angle) * dist;
    const y = deps.player.y + Math.sin(angle) * dist;
    const creature = await window.BanditCombat.makeEntity(cfg, rank, tier, x, y, {
      zoneId: DEV_ARENA_ZONE_ID,
      extra: { homeX: x, homeY: y, state: 'idle' },
    });
    if (!creature) { throw new Error(`Could not spawn bandit "${rank}" — see console/log for details.`); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) { window.BanditCombat?.discardEntity?.(creature); return; } // Portrait build is async too; drop it if the player left meanwhile.
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const msg = `[dev-arena] spawned bandit ${rank} tier ${tier} #${creature.id} (species=${creature.rosterRecord?.appearance?.speciesId}, mastery=${creature.banditMastery}, maxHealth=${creature.maxHealth}, attackDamage=${creature.def.attackDamage}, metalPower=${creature.def.weaponMetalPowerMultiplier ?? 'n/a'})`; // In-game copyable tuning proof, no console needed.
    window.__farmLog?.(msg, 'wildlife');
    console.log(msg);
    renderDevSpawnPanel();
  }

  // Porakaneki counterpart to spawnDevArenaBandit. Real camp hunters start
  // neutral (see porakaneki-camps-runtime.js's makeNeutral) and only turn
  // hostile once provoked or Favor drops low enough — that transition logic
  // lives entirely in the camp runtime's own per-tick hunter bookkeeping, not
  // in BanditCombat itself, so a bare makeEntity() call here would otherwise
  // default to attacking on sight like an ordinary spawned bandit. Zeroing
  // aggroRangePx up front (the same field makeNeutral zeroes) reproduces the
  // "not immediately hostile" behavior for a quick look/test without needing
  // a real wilderness camp.
  // tribeId 'omgurku' spawns the rival tribe the same way (compound avatar, same neutral-until-provoked rule);
  // mountSpecies seats the hunter on a creature card, as camp Avengers ride Nazgraku.
  async function spawnDevArenaPorakaneki(tier, tribeId = 'porakaneki', mountSpecies = null) {
    const label = tribeId === 'omgurku' ? 'Omgurku' : 'Porakaneki';
    const title = `${label} ${mountSpecies ? 'Avenger' : 'Hunter'}`;
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    const cfg = await window.BanditCombat.loadGangConfig();
    if (!cfg) { throw new Error(`Could not spawn ${label} — bandit-gang-config.json failed to load.`); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return; // player left mid-await
    const angle = Math.random() * Math.PI * 2;
    const dist = deps.TILE * (1.5 + Math.random() * 2.5);
    const x = deps.player.x + Math.cos(angle) * dist;
    const y = deps.player.y + Math.sin(angle) * dist;
    const creature = await window.BanditCombat.makeEntity({
      ...cfg,
      speciesWeights: { [tribeId]: 1 },
      rangedWeaponChanceByRank: { grunt: 0, lieutenant: 0, captain: 0 },
    }, 'grunt', tier, x, y, {
      zoneId: DEV_ARENA_ZONE_ID,
      nameOverride: title,
      mountSpecies,
      bodyColorsOverride: tribeId === 'porakaneki' ? window.HobunjiPorakanekiSpecies?.bodyColorsForSeed?.(`dev-porakaneki:${x.toFixed(3)}:${y.toFixed(3)}`, 'male') || null : window.HobunjiOmgurkuSpecies?.bodyColorsForSeed?.(`dev-omgurku:${x.toFixed(3)}:${y.toFixed(3)}`) || null,
      extra: { homeX: x, homeY: y, state: 'idle', isTribeHunter: true, tribeId, isPorakanekiHunter: tribeId === 'porakaneki', isTribeAvenger: !!mountSpecies },
    });
    if (!creature) { throw new Error(`Could not spawn ${title} — see console/log for details.`); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) { window.BanditCombat?.discardEntity?.(creature); return; } // Portrait build is async too; drop it if the player left meanwhile.
    creature._porakanekiAggroRangePx = creature.def?.aggroRangePx ?? deps.TILE * 6;
    if (creature.def) creature.def.aggroRangePx = 0;
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const msg = `[dev-arena] spawned ${title} #${creature.id} (species=${creature.rosterRecord?.appearance?.speciesId}, maxHealth=${creature.maxHealth}) — neutral until provoked, attack it to test the hostile turn`;
    window.__farmLog?.(msg, 'wildlife');
    console.log(msg);
    renderDevSpawnPanel();
  }

  // Harlyao Skeletons are Minions, not bandits. MinionCombat owns their
  // clothing/dye/permanent-Footing rules while reusing the shared humanoid
  // combat executor underneath.
  async function spawnDevArenaHarlyaoSkeleton(tier) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    if (!window.MinionCombat?.makeEntity) { throw new Error('Could not spawn Harlyao Skeleton — Minion class is unavailable.'); }
    const angle = Math.random() * Math.PI * 2; // Used with dist to place the Minion near, but not directly on top of, the player.
    const dist = deps.TILE * (1.5 + Math.random() * 2.5); // Uses the same arena spawn ring as creatures/bandits.
    const x = deps.player.x + Math.cos(angle) * dist; // World X passed to the Minion constructor.
    const y = deps.player.y + Math.sin(angle) * dist; // World Y/Z-plane coordinate passed to the Minion constructor.
    const creature = await window.MinionCombat.makeEntity({
      speciesId: 'harlyao-skeleton',
      name: 'Harlyao Skeleton',
      tier,
      x, y,
      zoneId: DEV_ARENA_ZONE_ID,
      weaponMetalKey: 'nativeCopper',
      extra: { homeX: x, homeY: y, state: 'idle' },
    });
    if (!creature) { throw new Error('Could not spawn Harlyao Skeleton Minion — see Debug log.'); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) { window.BanditCombat?.discardEntity?.(creature); return; } // Drops a late async spawn if the player left the arena.
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const clothes = creature.rosterRecord?.equippedCosmetics?.join('+') || 'none'; // Copyable proof that the bandit headwear guarantee did not run.
    const dyes = Object.entries(creature.avatarRef?.resolvedRosterDyes || {}).map(([slot, rec]) => `${slot}=${rec?.dyeId || '?'}@${rec?.hex || '?'}`).join('+') || 'none'; // Confirms the world portrait actually resolved the same dye metadata later preserved by loot.
    const handRig = creature.avatarRef?.handRigAvatarRoot?.userData?.proceduralHandRig ? 'attached' : 'pending'; // Shared hostile hand-root state makes invisible-hand failures visible on mobile.
    const msg = `[dev-arena] spawned Harlyao Skeleton Minion #${creature.id} (class=${creature.enemyClass}, gender=${creature.rosterRecord?.appearance?.gender || '?'}, clothes=${clothes}, dyes=${dyes}, hands=${handRig}, weapon=${creature.def?.weaponKey || 'none'}, ranged=${creature.def?.rangedWeaponKey || 'none'}, shambling=${creature.afflictions?.shamblingFooting || 0}/${creature.maxFooting || 0}, footing=${creature.footing || 0})`; // Mobile/debug-readable Minion spawn audit.
    window.__farmLog?.(msg, 'wildlife');
    console.log(msg);
    renderDevSpawnPanel();
  }

  // Guardian troop shapes are independently available in the Arena so dramatic
  // body ratios, mask variants, hand placement and collisions can be verified on mobile.
  async function spawnDevArenaMaskboundGuardian(troopType, tier) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    if (!window.MaskboundGuardianCombat?.makeEntity) throw new Error('Maskbound guardian combat module is not loaded.');
    const angle = Math.random() * Math.PI * 2; // Random bearing for safe testing-ring placement.
    const dist = deps.TILE * (1.5 + Math.random() * 2.5); // Same spawn-ring policy as Minions.
    const x = deps.player.x + Math.cos(angle) * dist; // World X for BanditCombat's common entity builder.
    const y = deps.player.y + Math.sin(angle) * dist; // World Y/Z for the same builder.
    const creature = await window.MaskboundGuardianCombat.makeEntity({
      troopType, tier, x, y, zoneId: DEV_ARENA_ZONE_ID,
      extra: { homeX: x, homeY: y, state: 'idle' },
    });
    if (!creature) throw new Error('Could not spawn maskbound guardian; check the humanoid debug report.');
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) {
      window.BanditCombat?.discardEntity?.(creature);
      return;
    }
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const report = window.MaskboundGuardianCombat.formatDebug(creature); // Copyable, console-free diagnostics for mobile.
    window.__farmLog?.('[dev-arena] ' + report, 'wildlife');
    showSpawnStatus(report);
    renderDevSpawnPanel();
  }

  async function spawnDevArenaHarlyaoLich(type, tier) {
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) return;
    if (!window.HarlyaoLichCombat?.makeEntity) { throw new Error('Could not spawn Harlyao Lich — lich combat class is unavailable.'); }
    const angle = Math.random() * Math.PI * 2; // Used with dist to place the lich on the standard arena spawn ring.
    const dist = deps.TILE * (2.5 + Math.random() * 2); // Slightly farther than melee Minions so the ranged spell is immediately visible.
    const x = deps.player.x + Math.cos(angle) * dist; // World X supplied to the lich constructor.
    const y = deps.player.y + Math.sin(angle) * dist; // World Z-plane coordinate supplied to the lich constructor.
    const creature = await window.HarlyaoLichCombat.makeEntity({ type, tier, x, y }); // Dedicated class owns roster, dyes, spells, commands, puddles, and summoning.
    if (!creature) { throw new Error(`Could not spawn ${type} Harlyao Lich — see Debug log.`); }
    if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) { window.BanditCombat?.discardEntity?.(creature); return; } // Drops a late async spawn if the player left while its portrait rendered.
    deps.hostileObjects.add(creature);
    _arenaSpawnedCreatures.add(creature);
    const msg = `[dev-arena] spawned ${type} Harlyao Lich #${creature.id} (class=${creature.enemyClass}, dye=${creature.lichDyeId}, command=${creature._lichCommand}, hood=ragged_hood, overwear=tankan_bodywrap)`; // Mobile-copyable proof of type, class, matching dye, and forced outfit.
    window.__farmLog?.(msg, 'wildlife');
    console.log(msg);
    renderDevSpawnPanel();
  }

  function devArenaAutoKillAll() {
    const toKill = [..._arenaSpawnedCreatures];
    for (const c of toKill) {
      _arenaSpawnedCreatures.delete(c);
      if (c.health > 0) deps.damageCreature(c, c.health, undefined, undefined, 0, {});
    }
    deps.showToast(`Auto-killed ${toKill.length} arena creature${toKill.length === 1 ? '' : 's'}.`, true);
    renderDevSpawnPanel();
  }

  // Places a real FoliageGenerator tree/bush/stump near the player, wired
  // into the exact same view-corridor culling + camera-occlusion fade a
  // real zone's own trees get (see game.js's updateZoneVegetationCulling)
  // by computing the same cullSphere bounding-sphere tag
  // _buildZoneFloorMeshes does and pushing it onto this zone's own
  // cullables list — the only other place that list is ever built is
  // once, at zone-build time (see buildZoneScene), so a tree spawned
  // after that has to be added here by hand rather than picked up
  // automatically.
  function spawnDevArenaFoliage(key) {
    const currentArea = deps.getCurrentArea();
    if (currentArea !== DEV_ARENA_ZONE_ID) return;
    const typeDef = DEV_SPAWN_FOLIAGE_TYPES[key];
    if (!typeDef) return;
    if (!window.FoliageGenerator) { deps.showToast('Could not spawn — FoliageGenerator not loaded.', false); return; }
    const vegGroup = typeDef.build(_arenaFoliageSeedCounter++);
    if (typeDef.scale2x) vegGroup.scale.multiplyScalar(2);
    if (typeDef.skipOcclusionFade) vegGroup.userData.skipOcclusionFade = true;
    const angle = Math.random() * Math.PI * 2;
    const dist = deps.TILE * (1.5 + Math.random() * 2.5);
    const x = deps.player.x + Math.cos(angle) * dist;
    const y = deps.player.y + Math.sin(angle) * dist;
    const col = Math.floor(x / deps.TILE), row = Math.floor(y / deps.TILE);
    const targetGrid = deps.getActiveGrid();
    const surfY = targetGrid?.[row]?.[col] ? deps.tileSurfaceYInArea(targetGrid[row][col], currentArea) : 0;
    vegGroup.position.set(x / deps.TILE, surfY, y / deps.TILE);
    const box = new THREE.Box3().setFromObject(vegGroup);
    if (!box.isEmpty()) {
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const xzRadius = Math.hypot((box.max.x - box.min.x) / 2, (box.max.z - box.min.z) / 2);
      vegGroup.userData.cullSphere = { x: sphere.center.x, z: sphere.center.z, radius: sphere.radius, xzRadius };
    }
    deps.getActiveScene().add(vegGroup);
    deps.markOutline(vegGroup);
    const zi = deps.zoneScenes.get(DEV_ARENA_ZONE_ID);
    if (zi && vegGroup.userData.cullSphere) {
      zi.cullables = zi.cullables || [];
      zi.cullables.push(vegGroup);
    }
    _arenaSpawnedFoliage.add(vegGroup);
    renderDevSpawnPanel();
  }

  function devArenaClearFoliage() {
    const zi = deps.zoneScenes.get(DEV_ARENA_ZONE_ID);
    const toRemove = [..._arenaSpawnedFoliage];
    for (const vegGroup of toRemove) {
      _arenaSpawnedFoliage.delete(vegGroup);
      window.ZoneTreeFade.forget(vegGroup);
      vegGroup.parent?.remove(vegGroup);
      if (zi?.cullables) {
        const idx = zi.cullables.indexOf(vegGroup);
        if (idx !== -1) zi.cullables.splice(idx, 1);
      }
      vegGroup.traverse(o => {
        if (!o.isMesh) return;
        o.geometry?.dispose();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) { m?.map?.dispose(); m?.dispose(); }
      });
    }
    deps.showToast(`Cleared ${toRemove.length} arena object${toRemove.length === 1 ? '' : 's'}.`, true);
    renderDevSpawnPanel();
  }

  function toggle() {
    const panel = document.getElementById('devSpawnPanel');
    const btn = document.getElementById('devSpawnBtn');
    const open = panel?.style.display !== 'flex';
    if (panel) panel.style.display = open ? 'flex' : 'none';
    if (btn) btn.classList.toggle('fed-open', open);
    if (open) renderDevSpawnPanel();
  }

  // Pencil (farm editor) and 🐾 (dev spawner) toggle buttons share one
  // top-right UI slot and are mutually exclusive by area: farmEditBtn
  // previously had NO visibility gating at all and stayed on screen in
  // every area (town, wilderness, indoors) even though the editor itself
  // only ever does anything on the farm — this is what actually hides it
  // everywhere else, and reveals the spawner only inside the arena. Both
  // are unlimited free-spawn cheat tools (no inventory cost, no
  // permission/ownership nuance beyond isFarmOwner), so both are also
  // gated behind the player's own Dev Mode setting — a real player never
  // sees either button, regardless of area or farm ownership.
  function refreshEditorButtonVisibility() {
    const currentArea = deps.getCurrentArea();
    const devMode = deps.isDevMode();
    const showFarmEdit = devMode && currentArea === 'farm' && deps.isFarmOwner();
    const showDevSpawn = false; // The standalone 🐾 icon stays retired — Map Edit's own "Creature Spawner" button (mapEditArenaSpawnBtn) opens the panel now instead.
    // Whether the panel itself is allowed to be open right now. This used to
    // be tied to showDevSpawn, but that's permanently false now that the
    // icon is gone — which meant every subsequent call to this function
    // (refreshActionBar alone calls it on nearly every player action) force-
    // closed the panel again the instant Map Edit's button opened it via
    // DevSpawner.toggle(), making that button look completely broken.
    const spawnPanelAvailable = devMode && currentArea === DEV_ARENA_ZONE_ID;
    if (!spawnPanelAvailable) window.WeatherFX?.clearDebugWeather?.('arena'); // Only the arena's own forced weather; a Dev Companion override stays.
    const farmBtn = document.getElementById('farmEditBtn');
    const spawnBtn = document.getElementById('devSpawnBtn');
    const farmDisplay=showFarmEdit?'':'none', spawnDisplay=showDevSpawn?'':'none';
    if (farmBtn && farmBtn.style.display!==farmDisplay) farmBtn.style.display=farmDisplay;
    if (spawnBtn && spawnBtn.style.display!==spawnDisplay) spawnBtn.style.display=spawnDisplay;
    if (!showFarmEdit && deps.getFarmEditMode()) deps.toggleFarmEditMode();
    if (!spawnPanelAvailable) {
      const panel = document.getElementById('devSpawnPanel');
      if (panel && panel.style.display !== 'none') { panel.style.display = 'none'; spawnBtn?.classList.remove('fed-open'); }
    }
    window.MapLivePreviewRuntime?.refreshVisibility();
  }

  let spawnRequestSerial = 0; // Identifies the most recent button request in the persistent mobile report.
  let lastSpawnRequest = { phase: 'idle', selected: null, tier: null, error: null }; // Scalar status survives log scrolling and panel close/reopen.

  function spawnSnapshot() {
    return { latestChange: 'Maskbound sentinel/bulwark/reacher/headtaker spawn with copyable per-troop shape and wood-color diagnostics.', ...lastSpawnRequest,
      currentArea: deps?.getCurrentArea?.() ?? null, liveFromPanel: _arenaSpawnedCreatures.size,
      humanoidBuild: window.BanditCombat?.characterBuildSnapshot?.() ?? null };
  }

  function showSpawnStatus(message) {
    const button = document.getElementById('devSpawnBtnAction'); // Existing button owns pending state; no additional mobile controls needed.
    if (button) { button.disabled = lastSpawnRequest.phase === 'pending'; button.textContent = button.disabled ? 'Spawning…' : '➕ Spawn Selected'; }
    const status = document.getElementById('devSpawnStatus'); // Visible and copyable result under the arena controls.
    if (status) status.textContent = message;
  }

  async function spawnSelectedDevArenaCreature() {
    if (lastSpawnRequest.phase === 'pending') return false;
    const selected = devSpawnSelectedKey; // Capture selection before an async portrait build so later UI changes cannot alter the requested spawn.
    const tier = devSpawnBanditTier; // Same capture for difficulty.
    lastSpawnRequest = { serial: ++spawnRequestSerial, phase: 'pending', selected, tier, error: null };
    showSpawnStatus(`Spawning ${selected || 'selection'}…`);
    try {
      if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) throw new Error('Enter the Testing Arena before spawning.');
      const before = _arenaSpawnedCreatures.size; // Existing registration is the success authority for every creature class.
      if (selected?.startsWith('bandit:')) await spawnDevArenaBandit(selected.slice('bandit:'.length), tier);
      else if (selected === DEV_SPAWN_PORAKANEKI_KEY) await spawnDevArenaPorakaneki(tier);
      else if (selected === DEV_SPAWN_OMGURKU_KEY) await spawnDevArenaPorakaneki(tier, 'omgurku');
      else if (selected === DEV_SPAWN_AVENGER_KEY) await spawnDevArenaPorakaneki(tier, 'porakaneki', 'nazgraku');
      else if (selected === DEV_SPAWN_HARLYAO_SKELETON_KEY) await spawnDevArenaHarlyaoSkeleton(tier);
       else if (selected?.startsWith('maskbound:')) await spawnDevArenaMaskboundGuardian(selected.slice('maskbound:'.length), tier);
      else if (selected?.startsWith('harlyao-lich:')) await spawnDevArenaHarlyaoLich(selected.slice('harlyao-lich:'.length), tier);
      else await spawnDevArenaCreature(selected);
      if (deps.getCurrentArea() !== DEV_ARENA_ZONE_ID) throw new Error('Spawn canceled because you left the Testing Arena.');
      if (_arenaSpawnedCreatures.size <= before) throw new Error('Spawn did not create an entity; check the humanoid build stage in the debug report.');
      lastSpawnRequest.phase = 'complete';
      showSpawnStatus(`Spawned ${selected}.`);
      return true;
    } catch (error) {
      lastSpawnRequest.phase = 'failed';
      lastSpawnRequest.error = String(error?.stack || error);
      const message = `Arena spawn failed (${selected}): ${error?.message || error}`; // Mobile users get the failure without needing console access.
      window.__farmLog?.(`${message}\n${lastSpawnRequest.error}`, 'error');
      deps?.showToast?.(message, false);
      showSpawnStatus(message);
      return false;
    }
  }

  async function spawnDevArenaShattercask() {
    const button=document.getElementById('devSpawnShattercaskBtn');
    const status=document.getElementById('devShattercaskSpawnStatus');
    if(button?.disabled)return;
    if(button){button.disabled=true;button.textContent='Spawning Shattercask…';}
    if(status)status.textContent='Choosing a walkable tile…';
    try {
      if(deps.getCurrentArea()!==DEV_ARENA_ZONE_ID)throw new Error('Enter the Testing Arena first.');
      if(!window.Shattercasks?.spawnRandomInDevArena)throw new Error('Shattercask system is not loaded.');
      const result=await window.Shattercasks.spawnRandomInDevArena();
      const message='Spawned Shattercask at tile '+result.col+', '+result.row+'.';
      if(status)status.textContent=message;
      deps.showToast(message,true);
    }catch(error) {
      const message='Shattercask spawn failed: '+(error?.message||error);
      if(status)status.textContent=message;
      deps.showToast(message,false);
      window.__farmLog?.('[dev-arena] '+message,'error');
    }finally{
      if(button){button.disabled=false;button.textContent='💥 Spawn Random Shattercask';}
    }
  }
  function _bindListeners() {
    document.getElementById('devTeleportArenaBtn')?.addEventListener('click', teleportToDevArena);
    document.getElementById('devTeleportEmptyRoomBtn')?.addEventListener('click', teleportToEmptyRoom);
    document.getElementById('devTeleportWildernessLabBtn')?.addEventListener('click', teleportToWildernessLab);
    document.getElementById('devRegenerateWildernessLabBtn')?.addEventListener('click', regenerateWildernessLabInPlace);
    document.getElementById('devSpawnSpeciesGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.fed-btn');
      if (!btn) return;
      devSpawnSelectedKey = btn.dataset.species;
      renderDevSpawnPanel();
    });
    document.getElementById('devSpawnFoliageGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.fed-btn');
      if (!btn) return;
      devSpawnFoliageSelectedKey = btn.dataset.foliage;
      renderDevSpawnPanel();
    });
    document.getElementById('devSpawnBanditTierGrid')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.fed-btn');
      if (!btn) return;
      devSpawnBanditTier = deps.clamp(Math.round(Number(btn.dataset.tier)) || 0, 0, window.EnemyTierProgression?.MAX_TIER ?? 7);
      renderDevSpawnPanel();
    });
    document.getElementById('devSpawnBtnAction')?.addEventListener('click', spawnSelectedDevArenaCreature);
    document.getElementById('devKillAllBtn')?.addEventListener('click', devArenaAutoKillAll);
    document.getElementById('devSpawnFoliageBtnAction')?.addEventListener('click', () => {
      spawnDevArenaFoliage(devSpawnFoliageSelectedKey);
    });
    document.getElementById('devClearFoliageBtn')?.addEventListener('click', devArenaClearFoliage);
    document.getElementById('devSpawnShattercaskBtn')?.addEventListener('click', spawnDevArenaShattercask);
    document.getElementById('devArenaWeatherGrid')?.addEventListener('click', (e) => {
      const button = e.target.closest('[data-weather]');
      if (button) setArenaWeather(button.dataset.weather);
    });
    document.getElementById('devRainPlaneModeGrid')?.addEventListener('click', (e) => {
      const button = e.target.closest('[data-rain-mode]');
      if (!button) return;
      deps.setRainPlaneSettings({ mode: button.dataset.rainMode });
      renderDevSpawnPanel();
    });
    const bindRainRuleGrid = (id) => document.getElementById(id)?.addEventListener('click', (e) => {
      const button = e.target.closest('[data-rain-rule]');
      if (!button) return;
      const current = deps.getRainPlaneSettings();
      deps.setRainPlaneSettings({ [button.dataset.rainRule]: !current[button.dataset.rainRule] });
      renderDevSpawnPanel();
    });
    bindRainRuleGrid('devRainPositionRuleGrid');
    bindRainRuleGrid('devRainRotationRuleGrid');
    bindRainRuleGrid('devRainScaleRuleGrid');
    const bindRainNumber = (id, key) => document.getElementById(id)?.addEventListener('change', (e) => {
      deps.setRainPlaneSettings({ [key]: e.target.value });
      renderDevSpawnPanel();
    });
    bindRainNumber('devRainRowSpacing', 'rowSpacingTiles');
    bindRainNumber('devRainFrontCount', 'frontCount');
    bindRainNumber('devRainBehindCount', 'behindCount');
    bindRainNumber('devRainSpeedMultiplier', 'speedMultiplier');
  }

  function initWithBinding(injectedDeps) {
    init(injectedDeps);
    _bindListeners();
  }

  window.DevSpawner = {
    init: initWithBinding,
    spawnSnapshot,
    DEV_ARENA_ZONE_ID,
    WILDERNESS_LAB_ZONE_ID,
    getArenaSpawnedCreatures: () => _arenaSpawnedCreatures,
    teleportToDevArena,
    teleportToEmptyRoom,
    EMPTY_ROOM_MAP_ID,
    teleportToWildernessLab,
    regenerateWildernessLabInPlace,
    toggle,
    refreshEditorButtonVisibility,
    setArenaWeather,
  };
})();
